import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { SKIP_DIRS, UserError } from "./util.js";

const ENTRY_NAMES = ["index.ts", "index.tsx", "index.js", "index.jsx"];
const CODE_FILE = /\.(t|j)sx?$/;
const MAX_DEPTH = 3;

/** Read `name: "..."` out of definePlugin({...}). Returns null if not found. */
export function readPluginName(code) {
  const m = code.match(/definePlugin\s*(?:<[^>]*>)?\s*\(\s*\{[\s\S]*?\bname\s*:\s*(["'`])((?:(?!\1).)+)\1/);
  return m ? m[2] : null;
}

/** Folder name Equicord will accept. Keeps dots so suffixes like `.desktop` still work. */
export function safeFolderName(name) {
  const cleaned = name.replace(/[^\w.-]+/g, "-").replace(/^[._-]+/, "").replace(/\.(t|j)sx?$/, "");
  return cleaned || "userPlugin";
}

function entryOf(dir) {
  for (const n of ENTRY_NAMES) {
    try {
      if (statSync(join(dir, n)).isFile()) return join(dir, n);
    } catch {}
  }
  return null;
}

function describe(path, entry, folder, single) {
  const code = readFileSync(entry, "utf8");
  if (!/definePlugin/.test(code)) return null;
  return {
    folder: safeFolderName(folder),
    path,
    entry,
    single,
    pluginName: readPluginName(code) ?? folder
  };
}

/**
 * Find every plugin under `root`.
 * - root is a .ts/.tsx file             -> single-file plugin
 * - root has index.ts(x)                 -> that folder is the plugin
 * - otherwise walk subfolders (depth 3) -> plugin pack
 */
export function discoverPlugins(root, fallbackName) {
  const st = statSync(root);
  if (st.isFile()) {
    if (!CODE_FILE.test(root)) throw new UserError(`${root} isn't a .ts/.tsx/.js plugin file.`);
    const p = describe(root, root, fallbackName || basename(root), true);
    if (!p) throw new UserError(`${root} doesn't call definePlugin(), so it isn't a plugin.`);
    return [p];
  }

  const rootEntry = entryOf(root);
  if (rootEntry) {
    const p = describe(root, rootEntry, fallbackName || basename(root), false);
    if (p) return [p];
  }

  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        const entry = entryOf(full);
        const p = entry && describe(full, entry, e.name, false);
        if (p) found.push(p);
        else if (depth < MAX_DEPTH) walk(full, depth + 1);
      } else if (e.isFile() && CODE_FILE.test(e.name) && !e.name.endsWith(".d.ts")) {
        // single-file plugins inside a pack folder (e.g. src/userplugins/foo.ts)
        const p = describe(full, full, e.name, true);
        if (p) found.push(p);
      }
    }
  };
  walk(root, 0);
  return found;
}
