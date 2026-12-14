import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { SKIP_DIRS } from "./util.js";

/**
 * Heuristic red flags. This is NOT a security guarantee: it points you at code worth reading
 * before you give it access to your Discord account.
 */
const RULES = [
  { level: "high", id: "native", why: "runs Node.js code in Discord's main process (files, shell, network)", file: /(^|[\\/])native(\.ts|[\\/]index\.ts)$/ },
  { level: "high", id: "token", why: "reads your Discord auth token", re: /\bgetToken\s*\(|AuthenticationStore|["'`]token["'`]\s*\)|\btokens?\s*:\s*\w+\.getToken/ },
  { level: "high", id: "eval", why: "runs dynamically built code", re: /\beval\s*\(|new\s+Function\s*\(|setTimeout\s*\(\s*["'`]/ },
  { level: "high", id: "proc", why: "spawns processes or touches the filesystem", re: /child_process|\brequire\s*\(\s*["'`](fs|os|path)["'`]|from\s+["'`](node:)?(fs|child_process)["'`]/ },
  { level: "medium", id: "obfuscated", why: "looks obfuscated (long encoded strings)", re: /(\\x[0-9a-f]{2}){12,}|["'`][A-Za-z0-9+/=]{300,}["'`]|_0x[0-9a-f]{4,}/i },
  { level: "medium", id: "network", why: "sends network requests", re: /\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket\s*\(|navigator\.sendBeacon/ },
  { level: "low", id: "storage", why: "reads or writes browser storage", re: /\blocalStorage\b|\bDataStore\b|indexedDB/ }
];

const CODE = /\.(m?[tj]sx?|cjs)$/;

function* files(path) {
  const st = statSync(path);
  if (st.isFile()) { yield path; return; }
  for (const e of readdirSync(path, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = join(path, e.name);
    if (e.isDirectory()) yield* files(full);
    else if (e.isFile()) yield full;
  }
}

export function scanPlugin(pluginPath) {
  const hits = new Map(); // id -> { rule, where: [] }
  let fileCount = 0;
  let lineCount = 0;
  const base = statSync(pluginPath).isFile() ? join(pluginPath, "..") : pluginPath;

  for (const f of files(pluginPath)) {
    fileCount++;
    const rel = relative(base, f);
    for (const rule of RULES.filter(r => r.file?.test(rel))) add(hits, rule, rel);
    if (!CODE.test(f)) continue;
    const text = readFileSync(f, "utf8");
    const lines = text.split(/\r?\n/);
    lineCount += lines.length;
    for (const rule of RULES) {
      if (!rule.re) continue;
      lines.forEach((line, i) => { if (rule.re.test(line)) add(hits, rule, `${rel}:${i + 1}`); });
    }
  }
  const findings = [...hits.values()].sort((a, b) => rank(a.rule.level) - rank(b.rule.level));
  return { fileCount, lineCount, findings };
}

function add(hits, rule, where) {
  if (!hits.has(rule.id)) hits.set(rule.id, { rule, where: [] });
  hits.get(rule.id).where.push(where);
}

const rank = l => ({ high: 0, medium: 1, low: 2 })[l];
