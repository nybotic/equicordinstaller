import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { doctorChecks, listInstalled, planInstall, planUpdate, resolveFolder } from "./core.js";
import {
  build, defaultClonePath, ensureDeps, EQUICORD_REPO, inject, isEquicord,
  locateEquicord, readConfig, readLock, userpluginsDir, writeConfig, writeLock
} from "./equicord.js";
import { applyChanges, maybeInject } from "./install.js";
import { c, confirm, log, run, UserError, withTempDir } from "./util.js";

// eslint-disable-next-line no-undef
const VERSION = typeof __EQUIPLUG_VERSION__ === "string" ? __EQUIPLUG_VERSION__ : JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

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
  if (o.version) return log(VERSION);
  const [cmd, ...rest] = o._;
  if (o.help || !cmd) return log(HELP);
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
    log(`Found Equicord at ${target}`);
  } else {
    if (existsSync(target) && readdirSync(target).length) {
      throw new UserError(`${target} exists but isn't an Equicord checkout. Pick an empty or new folder.`);
    }
    log(`Cloning Equicord into ${target}`);
    await run("git", ["clone", "--", EQUICORD_REPO, target]);
  }
  await ensureDeps(target);
  writeConfig({ ...readConfig(), equicordPath: target });
  log(c.green(`Saved. equiplug will use ${target} from now on.`));
}

// ---------------------------------------------------------------- add
async function add(o) {
  if (!o.args.length) throw new UserError("Tell me what to install, e.g. equiplug add owner/repo");
  const eq = locateEquicord(o.equicord);
  return withTempDir("equiplug-", async tmp => {
    const items = await planInstall(eq, o.args, o, tmp);
    const bad = items.find(i => i.problem);
    if (bad) throw new UserError(`${bad.lockEntry.pluginName}: ${bad.problem}${bad.needsForce ? " Re-run with --force to replace it." : ""}`);
    if (!(await review(items, o))) return 1;
    await applyChanges(eq, items, o);
    log(c.green(`Installed: ${items.map(p => p.lockEntry.pluginName).join(", ")}`));
  });
}

async function review(items, o) {
  log(c.bold("\nAbout to install:"));
  let high = false;
  for (const it of items) {
    const { fileCount, lineCount, findings } = it.scan;
    const commit = it.lockEntry.commit ? c.dim(` @ ${it.lockEntry.commit.slice(0, 7)}`) : "";
    log(`\n  ${c.bold(it.lockEntry.pluginName)} ${c.dim("->")} src/userplugins/${it.folder}${commit}${it.replacing ? c.yellow(" (replaces existing)") : ""}`);
    if (it.compare) log(c.dim(`    changes: ${it.compare}`));
    log(c.dim(`    ${fileCount} files, ${lineCount} lines of code`));
    for (const { rule, where } of findings) {
      const color = rule.level === "high" ? c.red : rule.level === "medium" ? c.yellow : c.dim;
      if (rule.level === "high") high = true;
      const shown = where.slice(0, 3).join(", ") + (where.length > 3 ? ` +${where.length - 3} more` : "");
      log(color(`    ! ${rule.level.toUpperCase()}: ${rule.why}`) + c.dim(`  (${shown})`));
    }
    if (!findings.length) log(c.green("    No red flags found by the quick scan."));
  }
  log(c.dim("\nPlugins run inside Discord with full access to your account. Only install code you trust."));
  if (high) log(c.red("Some plugins use high-risk APIs. Read the flagged lines before continuing."));
  return confirm("\nInstall?", { assumeYes: o.yes });
}

// ---------------------------------------------------------------- list
async function list(o) {
  const eq = locateEquicord(o.equicord);
  const { injected, plugins } = listInstalled(eq);
  log(c.dim(`Equicord: ${eq}${injected ? "" : "  (Discord not patched yet: run equiplug inject)"}\n`));
  if (!plugins.length) return log("No user plugins installed.");
  for (const p of plugins) {
    if (p.missing) log(c.yellow(`  ${p.folder}: in lockfile but folder is missing (equiplug remove ${p.folder} to clean up)`));
    else if (!p.managed) log(`  ${c.bold(p.folder)}  ${c.dim("(manually added)")}`);
    else log(`  ${c.bold(p.name)}${p.name !== p.folder ? c.dim(` [${p.folder}]`) : ""}  ${c.dim(p.source)}${p.commit ? c.dim(" @ " + p.commit.slice(0, 7)) : ""}`);
  }
}

// ---------------------------------------------------------------- update
async function update(o) {
  const eq = locateEquicord(o.equicord);
  if (!Object.keys(readLock(eq).plugins).length) return log("Nothing installed by equiplug yet.");
  return withTempDir("equiplug-", async tmp => {
    const { items, skipped } = await planUpdate(eq, o.args, o, tmp);
    for (const s of skipped) log(c.dim(`  ${s.name}: ${s.reason}`));
    if (!items.length) return log(c.green("Everything is up to date."));
    if (!(await review(items, o))) return 1;
    await applyChanges(eq, items, o);
    log(c.green(`Updated: ${items.map(p => p.lockEntry.pluginName).join(", ")}`));
  });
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
  log(c.green(`Removed: ${folders.join(", ")}`));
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
  const { checks, ok } = await doctorChecks(o.equicord);
  for (const ch of checks) log(`${ch.ok ? c.green("✓") : c.red("✗")} ${ch.label}${ch.fix ? c.dim(`  -> ${ch.fix}`) : ""}`);
  return ok ? 0 : 1;
}
