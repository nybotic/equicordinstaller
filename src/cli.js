import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { discoverPlugins } from "./discover.js";
import {
  build, builtinPluginNames, defaultClonePath, ensureDeps, EQUICORD_REPO, inject, isEquicord,
  locateEquicord, readConfig, readLock, userpluginsDir, writeConfig, writeLock
} from "./equicord.js";
import { applyChanges, maybeInject } from "./install.js";
import { scanPlugin } from "./scan.js";
import { fetchSource, parseSource } from "./sources.js";
import { c, confirm, hasCommand, run, UserError, withTempDir } from "./util.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const HELP = `${c.bold("equiplug")} ${VERSION} - install Equicord user plugins safely

${c.bold("Usage")}
  equiplug init [folder]          Clone Equicord (default ~/Equicord) or register an existing checkout
  equiplug add <source...>        Install plugins, build, and patch Discord
  equiplug list                   Show installed user plugins
  equiplug update [plugin...]     Update plugins installed from git (all if none named)
  equiplug remove <plugin...>     Uninstall plugins and rebuild
  equiplug sync                   Pull the latest Equicord and rebuild
  equiplug build | inject         Run just that step
  equiplug doctor                 Check your setup

${c.bold("Sources")}
  owner/repo                      GitHub repo (single plugin or plugin pack)
  owner/repo/path/to/plugin@ref   A folder inside a repo, pinned to a branch, tag or commit
  https://github.com/o/r/tree/main/plugins/foo
  https://gitlab.com/x/y.git#v2   Any git URL, optional #ref
  ./myPlugin   ~/plugins/foo.tsx  Local folder or single file

${c.bold("Options")}
  -e, --equicord <path>   Equicord checkout to use (saved by init)
  -y, --yes               Don't ask for confirmation
      --only <a,b>        From a plugin pack, install only these folders
      --force             Replace plugins not installed by equiplug / reinstall same commit
      --dev               Build with --dev (enables dev-only plugins)
      --no-build          Only copy files
      --inject            Always run the Discord installer after building
      --no-inject         Never run the Discord installer
`;

function parseArgs(argv) {
  const o = { _: [], yes: false, force: false, dev: false, build: true, inject: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new UserError(`${a} needs a value.`);
      return v;
    };
    switch (a) {
      case "-e": case "--equicord": o.equicord = val(); break;
      case "-y": case "--yes": o.yes = true; break;
      case "--only": o.only = val().split(",").map(s => s.trim()).filter(Boolean); break;
      case "--force": o.force = true; break;
      case "--dev": o.dev = true; break;
      case "--no-build": o.build = false; break;
      case "--inject": o.inject = true; break;
      case "--no-inject": o.inject = false; break;
      case "-h": case "--help": o.help = true; break;
      case "-v": case "--version": o.version = true; break;
      default:
        if (a.startsWith("-") && a.length > 1) throw new UserError(`Unknown option ${a}. See equiplug --help.`);
        o._.push(a);
    }
  }
  return o;
}

export async function main(argv) {
  const o = parseArgs(argv);
  if (o.version) return console.log(VERSION);
  const [cmd, ...rest] = o._;
  if (o.help || !cmd) return console.log(HELP);
  o.args = rest;
  const commands = { init, add, install: add, list, ls: list, update, remove, rm: remove, uninstall: remove, sync, build: buildCmd, inject: injectCmd, doctor };
  const fn = commands[cmd];
  if (!fn) throw new UserError(`Unknown command "${cmd}". See equiplug --help.`);
  return fn(o);
}

// ---------------------------------------------------------------- init
async function init(o) {
  const target = resolve(o.args[0] || o.equicord || defaultClonePath());
  if (isEquicord(target)) {
    console.log(`Found Equicord at ${target}`);
  } else {
    if (existsSync(target) && readdirSync(target).length) {
      throw new UserError(`${target} exists but isn't an Equicord checkout. Pick an empty or new folder.`);
    }
    console.log(`Cloning Equicord into ${target}`);
    await run("git", ["clone", "--", EQUICORD_REPO, target]);
  }
  await ensureDeps(target);
  writeConfig({ ...readConfig(), equicordPath: target });
  console.log(c.green(`Saved. equiplug will use ${target} from now on.`));
}

// ---------------------------------------------------------------- add
async function add(o) {
  if (!o.args.length) throw new UserError("Tell me what to install, e.g. equiplug add owner/repo");
  const eq = locateEquicord(o.equicord);
  const lock = readLock(eq);
  const builtins = builtinPluginNames(eq);

  return withTempDir("equiplug-", async tmp => {
    const plan = [];
    let n = 0;
    for (const spec of o.args) {
      const src = parseSource(spec);
      const { root, commit } = await fetchSource(src, join(tmp, String(n++)));
      let plugins = discoverPlugins(root, src.name);
      if (o.only) plugins = plugins.filter(p => o.only.includes(p.folder) || o.only.includes(p.pluginName));
      if (!plugins.length) throw new UserError(`No plugins found in ${src.display}${o.only ? " matching --only" : ""}. A plugin is a folder with index.ts(x) that calls definePlugin().`);
      for (const p of plugins) {
        plan.push({
          folder: p.folder,
          plugin: p,
          lockEntry: {
            pluginName: p.pluginName,
            source: src.kind === "local" ? { kind: "local", path: src.path } : { kind: "git", url: src.url, ref: src.ref, subdir: src.subdir },
            subpath: relative(root, p.path).split("\\").join("/"),
            commit,
            installedAt: new Date().toISOString()
          }
        });
      }
    }

    checkConflicts(eq, plan, lock, builtins, o);
    if (!(await review(plan, o))) return 1;
    await applyChanges(eq, plan, o);
    console.log(c.green(`Installed: ${plan.map(p => p.lockEntry.pluginName).join(", ")}`));
  });
}

function checkConflicts(eq, plan, lock, builtins, o) {
  const seen = new Map();
  for (const ch of plan) {
    const { folder } = ch;
    const name = ch.lockEntry.pluginName;
    if (seen.has(folder.toLowerCase())) throw new UserError(`Two plugins want the folder "${folder}". Use --only to pick one.`);
    seen.set(folder.toLowerCase(), true);

    const builtin = builtins.get(name.toLowerCase());
    if (builtin) throw new UserError(`"${name}" has the same name as a built-in Equicord plugin (${builtin}). Equicord can't load both.`);

    for (const [f, entry] of Object.entries(lock.plugins)) {
      if (f !== folder && entry.pluginName?.toLowerCase() === name.toLowerCase()) {
        throw new UserError(`"${name}" is already installed in folder "${f}". Remove it first: equiplug remove ${f}`);
      }
    }

    const exists = existsSync(join(userpluginsDir(eq), folder));
    if (exists && !lock.plugins[folder] && !o.force) {
      throw new UserError(`src/userplugins/${folder} already exists and wasn't installed by equiplug. Re-run with --force to replace it.`);
    }
    ch.replacing = exists;
  }
}

async function review(plan, o) {
  console.log(c.bold("\nAbout to install:"));
  let high = false;
  for (const ch of plan) {
    const { fileCount, lineCount, findings } = scanPlugin(ch.plugin.path);
    const commit = ch.lockEntry.commit ? c.dim(` @ ${ch.lockEntry.commit.slice(0, 7)}`) : "";
    console.log(`\n  ${c.bold(ch.lockEntry.pluginName)} ${c.dim("->")} src/userplugins/${ch.folder}${commit}${ch.replacing ? c.yellow(" (replaces existing)") : ""}`);
    console.log(c.dim(`    ${fileCount} files, ${lineCount} lines of code`));
    for (const { rule, where } of findings) {
      const color = rule.level === "high" ? c.red : rule.level === "medium" ? c.yellow : c.dim;
      if (rule.level === "high") high = true;
      const shown = where.slice(0, 3).join(", ") + (where.length > 3 ? ` +${where.length - 3} more` : "");
      console.log(color(`    ! ${rule.level.toUpperCase()}: ${rule.why}`) + c.dim(`  (${shown})`));
    }
    if (!findings.length) console.log(c.green("    No red flags found by the quick scan."));
  }
  console.log(c.dim("\nPlugins run inside Discord with full access to your account. Only install code you trust."));
  if (high) console.log(c.red("Some plugins use high-risk APIs. Read the flagged lines before continuing."));
  return confirm("\nInstall?", { assumeYes: o.yes });
}

// ---------------------------------------------------------------- list
async function list(o) {
  const eq = locateEquicord(o.equicord);
  const lock = readLock(eq);
  const up = userpluginsDir(eq);
  const folders = existsSync(up) ? readdirSync(up).filter(f => !f.startsWith(".") && !f.startsWith("_")) : [];
  console.log(c.dim(`Equicord: ${eq}${lock.injected ? "" : "  (Discord not patched yet: run equiplug inject)"}\n`));
  if (!folders.length) return console.log("No user plugins installed.");
  for (const f of folders.sort()) {
    const e = lock.plugins[f];
    if (!e) { console.log(`  ${c.bold(f)}  ${c.dim("(manually added)")}`); continue; }
    const src = e.source.kind === "local" ? e.source.path : `${e.source.url.replace(/^https:\/\/github\.com\/|\.git$/g, "")}${e.source.subdir ? "/" + e.source.subdir : ""}${e.source.ref ? "@" + e.source.ref : ""}`;
    console.log(`  ${c.bold(e.pluginName)}${e.pluginName !== f ? c.dim(` [${f}]`) : ""}  ${c.dim(src)}${e.commit ? c.dim(" @ " + e.commit.slice(0, 7)) : ""}`);
  }
  for (const f of Object.keys(lock.plugins)) if (!folders.includes(f)) console.log(c.yellow(`  ${f}: in lockfile but folder is missing (equiplug remove ${f} to clean up)`));
}

// ---------------------------------------------------------------- update
async function update(o) {
  const eq = locateEquicord(o.equicord);
  const lock = readLock(eq);
  const names = o.args.length ? o.args.map(a => resolveFolder(lock, a)) : Object.keys(lock.plugins);
  if (!names.length) return console.log("Nothing installed by equiplug yet.");

  return withTempDir("equiplug-", async tmp => {
    const plan = [];
    let n = 0;
    for (const folder of names) {
      const e = lock.plugins[folder];
      const src = e.source.kind === "local"
        ? { kind: "local", path: e.source.path, name: folder, display: e.source.path }
        : { kind: "git", ...e.source, name: folder, display: e.source.url + (e.source.subdir ? ` (${e.source.subdir})` : "") };
      if (src.kind === "local" && !existsSync(src.path)) { console.log(c.yellow(`  ${folder}: source ${src.path} is gone, skipping`)); continue; }
      const { root, commit } = await fetchSource(src, join(tmp, String(n++)));
      if (commit && commit === e.commit && !o.force) { console.log(c.dim(`  ${e.pluginName}: up to date`)); continue; }
      const plugins = discoverPlugins(root, folder);
      const p = plugins.find(x => x.folder === folder) || plugins.find(x => x.pluginName === e.pluginName)
        || (plugins.length === 1 ? plugins[0] : null);
      if (!p) { console.log(c.yellow(`  ${folder}: plugin no longer found in its source, skipping`)); continue; }
      p.folder = folder;
      if (commit && e.commit && /github\.com/.test(e.source.url)) {
        console.log(c.dim(`  ${e.pluginName}: ${e.commit.slice(0, 7)} -> ${commit.slice(0, 7)}  ${e.source.url.replace(/\.git$/, "")}/compare/${e.commit.slice(0, 12)}...${commit.slice(0, 12)}`));
      }
      plan.push({ folder, plugin: p, replacing: true, lockEntry: { ...e, pluginName: p.pluginName, commit, installedAt: new Date().toISOString() } });
    }
    if (!plan.length) return console.log(c.green("Everything is up to date."));
    if (!(await review(plan, o))) return 1;
    await applyChanges(eq, plan, o);
    console.log(c.green(`Updated: ${plan.map(p => p.lockEntry.pluginName).join(", ")}`));
  });
}

function resolveFolder(lock, nameOrFolder) {
  if (lock.plugins[nameOrFolder]) return nameOrFolder;
  const hit = Object.entries(lock.plugins).find(([, e]) => e.pluginName?.toLowerCase() === nameOrFolder.toLowerCase());
  if (hit) return hit[0];
  throw new UserError(`"${nameOrFolder}" isn't installed by equiplug. See equiplug list.`);
}

// ---------------------------------------------------------------- remove
async function remove(o) {
  if (!o.args.length) throw new UserError("Which plugin? e.g. equiplug remove myPlugin");
  const eq = locateEquicord(o.equicord);
  const lock = readLock(eq);
  const up = userpluginsDir(eq);
  const folders = o.args.map(a => {
    try { return resolveFolder(lock, a); } catch (err) {
      if (o.force && existsSync(join(up, a))) return a;
      throw err.message.includes("isn't installed") && existsSync(join(up, a))
        ? new UserError(`${a} was added manually. Use --force to remove it anyway.`) : err;
    }
  });
  if (!(await confirm(`Remove ${folders.join(", ")}?`, { assumeYes: o.yes }))) return 1;
  await applyChanges(eq, folders.map(folder => ({ folder })), { ...o, inject: o.inject ?? false });
  console.log(c.green(`Removed: ${folders.join(", ")}`));
}

// ---------------------------------------------------------------- misc
async function sync(o) {
  const eq = locateEquicord(o.equicord);
  await run("git", ["-C", eq, "pull", "--ff-only"]);
  await ensureDeps(eq, true);
  await build(eq, { dev: o.dev });
  await maybeInject(eq, { inject: o.inject ?? false });
}

async function buildCmd(o) {
  const eq = locateEquicord(o.equicord);
  await ensureDeps(eq);
  await build(eq, { dev: o.dev });
}

async function injectCmd(o) {
  const eq = locateEquicord(o.equicord);
  await inject(eq);
  const lock = readLock(eq);
  lock.injected = true;
  writeLock(eq, lock);
}

async function doctor(o) {
  let ok = true;
  const check = (good, label, fix) => {
    console.log(`${good ? c.green("✓") : c.red("✗")} ${label}${good || !fix ? "" : c.dim(`  -> ${fix}`)}`);
    ok &&= good;
  };
  const [major, minor] = process.versions.node.split(".").map(Number);
  check(major > 18 || (major === 18 && minor >= 17), `Node.js ${process.versions.node}`, "install Node.js 18.17+ (20+ recommended)");
  check(await hasCommand("git"), "git", "install Git from https://git-scm.com");
  check(await hasCommand("pnpm"), "pnpm", "run: npm i -g pnpm   (or: corepack enable)");
  let eq;
  try { eq = locateEquicord(o.equicord); check(true, `Equicord checkout: ${eq}`); } catch (e) { check(false, "Equicord checkout", "run: equiplug init"); }
  if (eq) {
    check(existsSync(join(eq, "node_modules")), "Equicord dependencies installed", "run: equiplug build");
    check(existsSync(join(eq, "dist")), "Equicord has been built", "run: equiplug build");
    const lock = readLock(eq);
    check(lock.injected, "Discord patched by equiplug", "run: equiplug inject");
    const up = userpluginsDir(eq);
    check(!existsSync(up) || !readdirSync(up, { withFileTypes: true }).some(d => d.name.startsWith(".equiplug-backup-")),
      "No leftover backups from an interrupted install", `delete src/userplugins/.equiplug-backup-* in ${eq}`);
  }
  return ok ? 0 : 1;
}
