// Find an existing Equicord source checkout without asking the user, and see what Discord is patched with.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isEquicord, readConfig } from "./equicord.js";

const BRANCHES = [["stable", "Discord"], ["ptb", "DiscordPTB"], ["canary", "DiscordCanary"], ["development", "DiscordDevelopment"]];

function versionKey(name) {
  return (name.match(/\d+/g) || []).map(n => n.padStart(8, "0")).join(".");
}

/** Every Discord resources folder we can find: [{ branch, resources }] */
export function discordResourceDirs() {
  const found = [];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (!local) return found;
    for (const [branch, folder] of BRANCHES) {
      const base = join(local, folder);
      let apps = [];
      try { apps = readdirSync(base).filter(n => /^app-\d/.test(n)); } catch { continue; }
      apps.sort((a, b) => versionKey(b).localeCompare(versionKey(a)));
      if (apps[0]) found.push({ branch, path: base, resources: join(base, apps[0], "resources") });
    }
  } else if (process.platform === "darwin") {
    for (const [branch, app] of [["stable", "Discord"], ["ptb", "Discord PTB"], ["canary", "Discord Canary"]]) {
      for (const root of ["/Applications", join(homedir(), "Applications")]) {
        const res = join(root, `${app}.app`, "Contents", "Resources");
        if (existsSync(res)) found.push({ branch, path: join(root, `${app}.app`), resources: res });
      }
    }
  } else {
    const candidates = [
      ["stable", "/usr/share/discord/resources"], ["stable", "/opt/discord/resources"], ["stable", "/usr/lib/discord/resources"],
      ["ptb", "/usr/share/discord-ptb/resources"], ["ptb", "/opt/discord-ptb/resources"],
      ["canary", "/usr/share/discord-canary/resources"], ["canary", "/opt/discord-canary/resources"],
      ["stable", "/var/lib/flatpak/app/com.discordapp.Discord/current/active/files/discord/resources"],
      ["stable", join(homedir(), ".local/share/flatpak/app/com.discordapp.Discord/current/active/files/discord/resources")]
    ];
    for (const [branch, res] of candidates) if (existsSync(res)) found.push({ branch, path: dirname(res), resources: res });
  }
  return found;
}

/**
 * What a Discord install is patched with. Equicord's installer replaces resources/app.asar with a tiny
 * asar whose index.js is `require("<path>")`. For a source build that path is <checkout>/dist/desktop.
 */
export function readPatch(resources) {
  const asar = join(resources, "app.asar");
  let st;
  try { st = statSync(asar); } catch { return { patched: false }; }
  if (st.isDirectory() || st.size > 64 * 1024) {
    // a real Discord app.asar is many MB; a patched one is a few hundred bytes (or a folder on some installs)
    const idx = join(asar, "index.js");
    if (!existsSync(idx)) return { patched: false };
    return parseRequire(readFileSync(idx, "utf8"));
  }
  return parseRequire(readFileSync(asar, "latin1"));
}

function parseRequire(text) {
  const m = text.match(/require\(("(?:[^"\\]|\\.)*")\)/);
  if (!m) return { patched: false };
  let target;
  try { target = JSON.parse(m[1]); } catch { return { patched: false }; }
  const norm = target.replace(/\\/g, "/");
  const src = /\/dist\/desktop\/?$/.test(norm) ? resolve(target, "..", "..") : null;
  return { patched: true, target, checkout: src && isEquicord(src) ? src : null, kind: src ? "source" : /equicord\.asar$/i.test(norm) ? "release" : /vencord/i.test(norm) ? "vencord" : "other" };
}

export function discordStatus() {
  return discordResourceDirs().map(d => ({ branch: d.branch, path: d.path, ...readPatch(d.resources) }));
}

/** Likely places people keep a checkout (incl. UserPluginInjector's default). */
function commonFolders() {
  const h = homedir();
  const names = ["Equicord", "equicord"];
  const parents = [h, join(h, "Documents"), join(h, "Desktop"), join(h, "Downloads"), join(h, "source", "repos"),
    join(h, "Documents", "GitHub"), join(h, "GitHub"), join(h, "Projects"), join(h, "projects"), join(h, "dev"), join(h, "code"), join(h, "src"),
    join(h, "OneDrive", "Documents"), join(h, "OneDrive", "Desktop")];
  if (process.platform === "win32") parents.push("C:\\Documents", "C:\\", "D:\\");
  return parents.flatMap(p => names.map(n => join(p, n)));
}

/** Short, bounded scan of the home folder (depth 3) for a folder that is an Equicord checkout. */
function scanHome(limit = 4000) {
  const skip = /^(\.|node_modules$|AppData$|Library$|Application Data$|Local Settings$|\$Recycle|Windows$|Program Files)/i;
  const hits = [];
  let visited = 0;
  const walk = (dir, depth) => {
    if (visited++ > limit || hits.length) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || skip.test(e.name)) continue;
      const full = join(dir, e.name);
      if (/equicord/i.test(e.name) && isEquicord(full)) { hits.push(full); return; }
      if (depth < 3) walk(full, depth + 1);
    }
  };
  walk(homedir(), 0);
  return hits;
}

/**
 * Best guess at the user's Equicord checkout.
 * Returns { path, how } or null. `how` explains the pick in plain words for the UI.
 */
export function detectEquicord({ deep = true } = {}) {
  const tried = new Set();
  const ok = (p, how) => {
    if (!p) return null;
    const r = resolve(p);
    if (tried.has(r.toLowerCase())) return null;
    tried.add(r.toLowerCase());
    return isEquicord(r) ? { path: r, how } : null;
  };
  return ok(process.env.EQUICORD_PATH, "from EQUICORD_PATH")
    || ok(readConfig().equicordPath, "saved earlier")
    || discordStatus().map(d => ok(d.checkout, `Discord ${d.branch} is already running it`)).find(Boolean)
    || commonFolders().map(p => ok(p, "found on your computer")).find(Boolean)
    || (deep ? scanHome().map(p => ok(p, "found on your computer")).find(Boolean) : null)
    || null;
}

export function nextFreeFolder(base) {
  if (!existsSync(base) || !readdirSync(base).length) return base;
  for (let i = 2; ; i++) {
    const p = join(dirname(base), `${basename(base)}-${i}`);
    if (!existsSync(p)) return p;
  }
}
