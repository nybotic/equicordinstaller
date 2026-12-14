// Shared logic for the CLI and the GUI. Nothing here prompts or prints results:
// functions return data, and the caller decides how to show it.
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { discoverPlugins } from "./discover.js";
import { builtinPluginNames, locateEquicord, readLock, userpluginsDir } from "./equicord.js";
import { discordStatus } from "./detect.js";
import { scanPlugin } from "./scan.js";
import { fetchSource, parseSource } from "./sources.js";
import { hasCommand, UserError } from "./util.js";

export function sourceLabel(s) {
  if (s.kind === "local") return s.path;
  const base = s.url.replace(/^https:\/\/github\.com\/|\.git$/g, "");
  return `${base}${s.subdir ? "/" + s.subdir : ""}${s.ref ? "@" + s.ref : ""}`;
}

function toItem(p, src, root, commit) {
  return {
    folder: p.folder,
    plugin: p,
    scan: scanPlugin(p.path),
    lockEntry: {
      pluginName: p.pluginName,
      source: src.kind === "local" ? { kind: "local", path: src.path } : { kind: "git", url: src.url, ref: src.ref, subdir: src.subdir },
      subpath: relative(root, p.path).split("\\").join("/"),
      commit,
      installedAt: new Date().toISOString()
    }
  };
}

/** Fetch + discover + scan. Each item gets `problem` (blocks install) and `needsForce`. */
export async function planInstall(eq, specs, { only, force = false } = {}, tmp) {
  const items = [];
  let n = 0;
  for (const spec of specs) {
    const src = parseSource(spec);
    const { root, commit } = await fetchSource(src, join(tmp, String(n++)));
    let plugins = discoverPlugins(root, src.name);
    if (only?.length) plugins = plugins.filter(p => only.includes(p.folder) || only.includes(p.pluginName));
    if (!plugins.length) {
      throw new UserError(`No plugins found in ${src.display}${only?.length ? " matching --only" : ""}. A plugin is a folder with index.ts(x) that calls definePlugin().`);
    }
    for (const p of plugins) items.push({ ...toItem(p, src, root, commit), source: src.display });
  }
  markConflicts(eq, items, force);
  return items;
}

export function markConflicts(eq, items, force) {
  const lock = readLock(eq);
  const builtins = builtinPluginNames(eq);
  const seen = new Set();
  for (const it of items) {
    const name = it.lockEntry.pluginName;
    const key = it.folder.toLowerCase();
    it.problem = null;
    it.needsForce = false;
    it.replacing = existsSync(join(userpluginsDir(eq), it.folder));

    const builtin = builtins.get(name.toLowerCase());
    const other = Object.entries(lock.plugins).find(([f, e]) => f !== it.folder && e.pluginName?.toLowerCase() === name.toLowerCase());
    if (seen.has(key)) it.problem = `Another selected plugin also uses the folder "${it.folder}".`;
    else if (builtin) it.problem = `Same name as the built-in Equicord plugin in ${builtin}. Equicord can't load both.`;
    else if (other) it.problem = `Already installed in folder "${other[0]}". Remove that one first.`;
    else if (it.replacing && !lock.plugins[it.folder]) {
      it.needsForce = true;
      if (!force) it.problem = `src/userplugins/${it.folder} already exists and wasn't installed by equiplug.`;
    }
    seen.add(key);
  }
  return items;
}

/** Re-fetch installed git/local plugins. Returns { items, skipped }. */
export async function planUpdate(eq, folders, { force = false } = {}, tmp) {
  const lock = readLock(eq);
  folders = folders?.length ? folders.map(f => resolveFolder(lock, f)) : Object.keys(lock.plugins);
  const items = [];
  const skipped = [];
  let n = 0;
  for (const folder of folders) {
    const e = lock.plugins[folder];
    const src = e.source.kind === "local"
      ? { kind: "local", path: e.source.path, name: folder, display: e.source.path }
      : { kind: "git", ...e.source, name: folder, display: sourceLabel(e.source) };
    if (src.kind === "local" && !existsSync(src.path)) { skipped.push({ folder, name: e.pluginName, reason: `source ${src.path} is gone` }); continue; }
    const { root, commit } = await fetchSource(src, join(tmp, String(n++)));
    if (commit && commit === e.commit && !force) { skipped.push({ folder, name: e.pluginName, reason: "up to date" }); continue; }
    const plugins = discoverPlugins(root, folder);
    const p = (e.subpath !== undefined && plugins.find(x => relative(root, x.path).split("\\").join("/") === e.subpath))
      || plugins.find(x => x.folder === folder) || plugins.find(x => x.pluginName === e.pluginName)
      || (plugins.length === 1 ? plugins[0] : null);
    if (!p) { skipped.push({ folder, name: e.pluginName, reason: "plugin no longer found in its source" }); continue; }
    p.folder = folder;
    const compare = commit && e.commit && /github\.com/.test(e.source.url ?? "")
      ? `${e.source.url.replace(/\.git$/, "")}/compare/${e.commit.slice(0, 12)}...${commit.slice(0, 12)}` : null;
    items.push({
      folder, plugin: p, scan: scanPlugin(p.path), replacing: true, source: src.display,
      fromCommit: e.commit, compare, problem: null,
      lockEntry: { ...e, pluginName: p.pluginName, commit, installedAt: new Date().toISOString() }
    });
  }
  return { items, skipped };
}

export function resolveFolder(lock, nameOrFolder) {
  if (lock.plugins[nameOrFolder]) return nameOrFolder;
  const hit = Object.entries(lock.plugins).find(([, e]) => e.pluginName?.toLowerCase() === nameOrFolder.toLowerCase());
  if (hit) return hit[0];
  throw new UserError(`"${nameOrFolder}" isn't installed by equiplug.`);
}

export function listInstalled(eq) {
  const lock = readLock(eq);
  const up = userpluginsDir(eq);
  const folders = existsSync(up) ? readdirSync(up).filter(f => !f.startsWith(".") && !f.startsWith("_")) : [];
  const rows = folders.sort().map(folder => {
    const e = lock.plugins[folder];
    return e
      ? { folder, name: e.pluginName, managed: true, source: sourceLabel(e.source), sourceKind: e.source.kind, commit: e.commit, installedAt: e.installedAt }
      : { folder, name: folder, managed: false };
  });
  for (const folder of Object.keys(lock.plugins)) {
    if (!folders.includes(folder)) rows.push({ folder, name: lock.plugins[folder].pluginName, managed: true, missing: true, source: sourceLabel(lock.plugins[folder].source) });
  }
  return { injected: isPatchedWith(eq), plugins: rows };
}

export async function doctorChecks(equicordFlag) {
  const checks = [];
  const check = (ok, label, fix) => checks.push({ ok, label, fix: ok ? null : fix });
  const [major, minor] = process.versions.node.split(".").map(Number);
  // When running as the packaged .exe, process.versions is the bundled Node; builds use the one on PATH.
  check(await hasCommand("node"), "Node.js on PATH", "Install Node.js 20+ from nodejs.org");
  if (!process.env.EQUIPLUG_GUI) check(major > 18 || (major === 18 && minor >= 17), `Node.js ${process.versions.node}`, "Install Node.js 18.17+");
  check(await hasCommand("git"), "Git", "Install Git from git-scm.com");
  check(await hasCommand("pnpm"), "pnpm", "Run: npm i -g pnpm");
  let eq = null;
  try {
    eq = locateEquicord(equicordFlag);
    check(true, `Equicord folder: ${eq}`);
  } catch {
    check(false, "Equicord folder", "Pick your Equicord folder, or clone a fresh one");
  }
  if (eq) {
    check(existsSync(join(eq, "node_modules")), "Equicord dependencies installed", "Build once (installs them)");
    check(existsSync(join(eq, "dist")), "Equicord has been built", "Build once");
    check(isPatchedWith(eq), "Discord patched", "Patch Discord");
    const up = userpluginsDir(eq);
    check(!existsSync(up) || !readdirSync(up).some(d => d.startsWith(".equiplug-backup-")),
      "No leftover backups from an interrupted install", `Delete src/userplugins/.equiplug-backup-* in ${eq}`);
  }
  return { eq, checks, ok: checks.every(c => c.ok) };
}

/** True if any Discord install loads this checkout (falls back to our own record on unknown layouts). */
export function isPatchedWith(eq) {
  const status = discordStatus();
  if (status.some(d => d.checkout && d.checkout.toLowerCase() === eq.toLowerCase())) return true;
  return !status.length && !!readLock(eq).injected;
}
