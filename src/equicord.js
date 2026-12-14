import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readPluginName } from "./discover.js";
import { run, UserError } from "./util.js";

export const EQUICORD_REPO = "https://github.com/Equicord/Equicord.git";

// ---------- config ----------
export function configPath() {
  const base = process.env.EQUIPLUG_CONFIG_DIR
    || (process.platform === "win32" ? join(process.env.APPDATA || homedir(), "equiplug")
      : process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "equiplug")
        : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "equiplug"));
  return join(base, "config.json");
}

export function readConfig() {
  try { return JSON.parse(readFileSync(configPath(), "utf8")); } catch { return {}; }
}

export function writeConfig(cfg) {
  const p = configPath();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");
}

// ---------- locating the checkout ----------
export function isEquicord(dir) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    return /equicord/i.test(pkg.name) && existsSync(join(dir, "src", "plugins"));
  } catch {
    return false;
  }
}

export function defaultClonePath() {
  return join(homedir(), "Equicord");
}

/** --equicord flag > EQUICORD_PATH > saved config > current folder (or a parent). */
export function locateEquicord(flag) {
  const tried = [];
  const candidates = [flag, process.env.EQUICORD_PATH, readConfig().equicordPath];
  for (const cand of candidates) {
    if (!cand) continue;
    const p = resolve(cand);
    if (isEquicord(p)) return p;
    tried.push(p);
  }
  let dir = process.cwd();
  for (;;) {
    if (isEquicord(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const hint = tried.length ? `\nNot an Equicord checkout: ${tried.join(", ")}` : "";
  throw new UserError(`Couldn't find your Equicord source folder.${hint}\nRun \`equiplug init\` to clone or register one.`);
}

export const userpluginsDir = eq => join(eq, "src", "userplugins");

// ---------- built-in plugin names (for clash detection) ----------
export function builtinPluginNames(eq) {
  const names = new Map();
  const dirs = ["plugins", "plugins/_api", "plugins/_core", "equicordplugins", "equicordplugins/_api", "equicordplugins/_core"];
  for (const d of dirs) {
    const full = join(eq, "src", d);
    if (!existsSync(full)) continue;
    for (const e of readdirSync(full, { withFileTypes: true })) {
      const files = e.isDirectory()
        ? ["index.ts", "index.tsx"].map(f => join(full, e.name, f))
        : /\.tsx?$/.test(e.name) ? [join(full, e.name)] : [];
      for (const f of files) {
        try {
          const n = readPluginName(readFileSync(f, "utf8"));
          if (n) names.set(n.toLowerCase(), `src/${d}/${e.name}`);
          break;
        } catch {}
      }
    }
  }
  return names;
}

// ---------- lockfile (dot-prefixed so Equicord's build ignores it) ----------
const lockPath = eq => join(userpluginsDir(eq), ".equiplug.json");

export function readLock(eq) {
  try {
    const lock = JSON.parse(readFileSync(lockPath(eq), "utf8"));
    lock.plugins ??= {};
    return lock;
  } catch {
    return { version: 1, injected: false, plugins: {} };
  }
}

export function writeLock(eq, lock) {
  mkdirSync(userpluginsDir(eq), { recursive: true });
  writeFileSync(lockPath(eq), JSON.stringify(lock, null, 2) + "\n");
}

// ---------- pnpm steps ----------
export async function ensureDeps(eq, force = false) {
  if (force || !existsSync(join(eq, "node_modules"))) {
    await run("pnpm", ["install", "--frozen-lockfile"], { cwd: eq });
  }
}

export async function build(eq, { dev = false } = {}) {
  await run("pnpm", ["build", ...(dev ? ["--dev"] : [])], { cwd: eq });
}

/**
 * Patch Discord with the Equicord installer (Equilotl).
 * With a branch (auto|stable|ptb|canary) it runs without prompts; without one it asks in the terminal.
 * runInstaller.mjs swallows failures and exits 0, so we also look at its output.
 */
export async function inject(eq, { branch } = {}) {
  if (!branch) return run("pnpm", ["inject"], { cwd: eq, inherit: true });
  if (!["auto", "stable", "ptb", "canary"].includes(branch)) throw new UserError(`Unknown Discord branch: ${branch}`);
  const out = await run("node", ["scripts/runInstaller.mjs", "--", "-install", "-branch", branch], { cwd: eq });
  if (/Something went wrong|not found|No Discord install/i.test(out)) {
    throw new UserError("The Equicord installer couldn't patch Discord. See the log for details.");
  }
}

/** Discord installs we can see (Windows only; elsewhere the installer finds them). */
export function detectDiscordInstalls() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) return [];
  return [["stable", "Discord"], ["ptb", "DiscordPTB"], ["canary", "DiscordCanary"]]
    .map(([branch, folder]) => ({ branch, path: join(process.env.LOCALAPPDATA, folder) }))
    .filter(d => existsSync(d.path));
}
