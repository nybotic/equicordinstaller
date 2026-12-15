// Local GUI: a tiny HTTP server on 127.0.0.1 that only this app's window can talk to.
//
//   window (Edge app mode) --X-Equiplug-Token--> 127.0.0.1:<random port> --> core.js
//
// Hardening vs. a plain localhost server:
//  - random port, random 256-bit token; every API call must send it in a custom header,
//    which a cross-site page can't do without a CORS preflight (we never answer those)
//  - Host header must be exactly 127.0.0.1:<port> (blocks DNS rebinding)
//  - Origin, when present, must be our own; POST bodies must be application/json
//  - strict CSP, no-referrer, no framing; one job at a time; server exits with the window
import { execFile, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { doctorChecks, isPatchedWith, listInstalled, markConflicts, planInstall, planUpdate } from "../core.js";
import {
  build, configPath, defaultClonePath, ensureDeps, inject,
  isEquicord, locateEquicord, readConfig, readLock, userpluginsDir, writeConfig, writeLock
} from "../equicord.js";
import { detectEquicord, discordStatus, nextFreeFolder } from "../detect.js";
import { ensureTool, refreshWindowsPath, setupEquicord } from "../setup.js";
import { applyChanges } from "../install.js";
import { hasCommand, run, setLogSink, UserError } from "../util.js";
import { readFileSync } from "node:fs";

// The .exe build inlines these via esbuild `define`; from source we read the files.
const asset = name => (typeof __EQUIPLUG_ASSETS__ === "object" ? __EQUIPLUG_ASSETS__[name]
  : readFileSync(new URL(`./ui/${name}`, import.meta.url), "utf8"));
const INDEX_HTML = asset("index.html");
const APP_JS = asset("app.js");
const STYLE_CSS = asset("style.css");

const VERSION = typeof __EQUIPLUG_VERSION__ === "string" ? __EQUIPLUG_VERSION__ : "dev";
const TOKEN = randomBytes(32).toString("hex");
const logFile = join(dirname(configPath()), "equiplug.log");

// ---------- log buffer ----------
const lines = [];
let partial = "";
let lineBase = 0;
setLogSink(text => {
  try { mkdirSync(dirname(logFile), { recursive: true }); appendFileSync(logFile, text); } catch {}
  // eslint-disable-next-line no-control-regex
  const clean = (partial + text).replace(/\x1b\[[0-9;]*m/g, "").replace(/\r(?!\n)/g, "\n");
  const parts = clean.split(/\r?\n/);
  partial = parts.pop();
  lines.push(...parts);
  if (lines.length > 4000) { lineBase += lines.length - 3000; lines.splice(0, lines.length - 3000); }
});
function appendLine(s) { lines.push(String(s)); try { appendFileSync(logFile, s + "\n"); } catch {} }

// ---------- jobs (one at a time) ----------
let job = null; // { id, name, running, result, error }
let jobSeq = 0;
function startJob(name, fn) {
  if (job?.running) throw new UserError(`Busy: ${job.name} is still running.`);
  job = { id: ++jobSeq, name, running: true };
  appendLine(`\n▶ ${name}`);
  const current = job;
  fn().then(
    result => { current.result = result ?? null; appendLine(`✔ ${name} finished`); },
    err => { current.error = err.userFacing ? err.message : String(err.stack || err); appendLine(`✖ ${current.error}`); }
  ).finally(() => { current.running = false; });
  return { jobId: job.id };
}

// ---------- previews (fetched sources waiting for the user to pick) ----------
const previews = new Map(); // id -> { tmp, items, kind }
async function dropPreview(id) {
  const p = previews.get(id);
  if (!p) return;
  previews.delete(id);
  await rm(p.tmp, { recursive: true, force: true }).catch(() => {});
}

const publicItem = (it, i) => ({
  id: i,
  folder: it.folder,
  name: it.lockEntry.pluginName,
  source: it.source,
  commit: it.lockEntry.commit,
  fromCommit: it.fromCommit ?? null,
  compare: it.compare ?? null,
  replacing: !!it.replacing,
  problem: it.problem,
  needsForce: !!it.needsForce,
  files: it.scan.fileCount,
  lines: it.scan.lineCount,
  findings: it.scan.findings.map(f => ({ level: f.rule.level, why: f.rule.why, where: f.where.slice(0, 8), more: Math.max(0, f.where.length - 8) }))
});

function eqOrThrow() {
  return locateEquicord();
}

/** Fail fast with a clear message instead of a cryptic "'pnpm' is not recognized" mid-build. */
async function requireBuildTools() {
  refreshWindowsPath();
  for (const [tool, label] of [["node", "Node.js"], ["pnpm", "pnpm"]]) {
    if (!(await hasCommand(tool))) throw new UserError(`${label} isn't installed, so Equicord can't be built. Click “Install ${label}” at the top of the window, then try again.`);
  }
}

// ---------- API ----------
const api = {
  async state() {
    const found = detectEquicord();
    const doctor = await doctorChecks();
    const eq = doctor.eq;
    const discord = discordStatus();
    return {
      version: VERSION,
      platform: process.platform,
      equicord: eq,
      how: found && eq && found.path === eq ? found.how : null,
      setupTarget: nextFreeFolder(defaultClonePath()),
      checks: doctor.checks,
      installed: eq ? listInstalled(eq) : null,
      discord: discord.map(d => ({
        branch: d.branch, path: d.path, patched: d.patched, kind: d.kind ?? null,
        ours: !!(eq && d.checkout && d.checkout.toLowerCase() === eq.toLowerCase())
      })),
      busy: !!job?.running
    };
  },

  poll({ since = 0, jobId }) {
    const from = Math.max(0, since - lineBase);
    const out = { lines: lines.slice(from), next: lineBase + lines.length, busy: !!job?.running };
    if (jobId && job?.id === jobId && !job.running) out.done = { result: job.result, error: job.error };
    return out;
  },

  setEquicord({ path }) {
    const p = resolve(String(path || ""));
    if (!isEquicord(p)) throw new UserError(`${p} isn't an Equicord source folder (it needs package.json and src/plugins).`);
    writeConfig({ ...readConfig(), equicordPath: p });
    return { equicord: p };
  },

  async browse() {
    if (process.platform !== "win32") throw new UserError("Folder picker is only available on Windows. Paste the path instead.");
    const script = "Add-Type -AssemblyName System.Windows.Forms;" +
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.ShowNewFolderButton = $true;" +
      "$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true;" +
      "if ($d.ShowDialog($f) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $d.SelectedPath }";
    const path = await new Promise((res, rej) => execFile("powershell.exe", ["-NoProfile", "-STA", "-NonInteractive", "-Command", script],
      { windowsHide: true }, (e, out) => (e ? rej(e) : res(out.trim()))));
    return { path };
  },

  setup({ path }) {
    return startJob("Set up Equicord", async () => {
      const target = path ? resolve(String(path)) : undefined;
      if (target && existsSync(target) && !isEquicord(target) && readdirSync(target).length) {
        throw new UserError(`${target} isn't empty. Pick a new folder.`);
      }
      const eq = await setupEquicord({ target });
      return { equicord: eq };
    });
  },

  preview({ specs, kind = "install", folders }) {
    const eq = eqOrThrow();
    if (kind === "install") {
      specs = (Array.isArray(specs) ? specs : String(specs || "").split(/\r?\n/)).map(s => s.trim()).filter(Boolean);
      if (!specs.length) throw new UserError("Paste at least one GitHub link, owner/repo, or folder.");
    }
    return startJob(kind === "install" ? "Find plugins" : "Check for updates", async () => {
      const tmp = await mkdtemp(join(tmpdir(), "equiplug-gui-"));
      try {
        let items, skipped = [];
        if (kind === "install") items = await planInstall(eq, specs, {}, tmp);
        else ({ items, skipped } = await planUpdate(eq, folders, {}, tmp));
        const id = randomBytes(8).toString("hex");
        previews.set(id, { tmp, items, kind });
        return { previewId: id, kind, items: items.map(publicItem), skipped };
      } catch (e) {
        await rm(tmp, { recursive: true, force: true }).catch(() => {});
        throw e;
      }
    });
  },

  apply({ previewId, selected = [], replace = [], dev = false }) {
    const eq = eqOrThrow();
    const p = previews.get(previewId);
    if (!p) throw new UserError("That preview expired. Search again.");
    const chosen = selected.map(Number).filter(i => p.items[i]).map(i => p.items[i]);
    if (!chosen.length) throw new UserError("Nothing selected.");
    if (p.kind === "install") {
      markConflicts(eq, chosen, false);
      for (const it of chosen) if (it.needsForce && replace.map(Number).includes(p.items.indexOf(it))) it.problem = null;
      const bad = chosen.find(it => it.problem);
      if (bad) throw new UserError(`${bad.lockEntry.pluginName}: ${bad.problem}`);
    }
    return startJob(p.kind === "install" ? "Install plugins" : "Update plugins", async () => {
      await requireBuildTools();
      try {
        await applyChanges(eq, chosen, { dev, inject: false });
      } finally {
        await dropPreview(previewId);
      }
      return { names: chosen.map(c => c.lockEntry.pluginName), needsInject: !isPatchedWith(eq) };
    });
  },

  async cancelPreview({ previewId }) {
    await dropPreview(previewId);
    return {};
  },

  remove({ folders = [] }) {
    const eq = eqOrThrow();
    const lock = readLock(eq);
    const up = userpluginsDir(eq);
    folders = folders.map(String);
    for (const f of folders) {
      if (!lock.plugins[f] && !existsSync(join(up, f))) throw new UserError(`${f} isn't installed.`);
      if (/[\\/]|^\.\.?$/.test(f)) throw new UserError(`Bad folder name: ${f}`);
    }
    return startJob("Remove plugins", async () => {
      await requireBuildTools();
      await applyChanges(eq, folders.map(folder => ({ folder })), { inject: false });
      return { names: folders };
    });
  },

  build({ dev = false }) {
    const eq = eqOrThrow();
    return startJob("Build Equicord", async () => { await requireBuildTools(); await ensureDeps(eq); await build(eq, { dev }); });
  },

  inject({ branch = "auto" }) {
    const eq = eqOrThrow();
    return startJob("Patch Discord", async () => {
      // Only patch Discord with a build that just succeeded, never a stale or half-built dist/.
      await requireBuildTools();
      await ensureDeps(eq);
      await build(eq);
      if (!existsSync(join(eq, "dist", "desktop"))) throw new UserError("The build didn't produce dist/desktop, so I didn't patch Discord.");
      await inject(eq, { branch: String(branch) });
      const lock = readLock(eq);
      lock.injected = true;
      writeLock(eq, lock);
    });
  },

  sync() {
    const eq = eqOrThrow();
    return startJob("Update Equicord", async () => {
      await requireBuildTools();
      await run("git", ["-C", eq, "pull", "--ff-only"]);
      await ensureDeps(eq, true);
      await build(eq);
    });
  },

  installTool({ name }) {
    if (!["git", "node", "pnpm"].includes(name)) throw new UserError(`Unknown tool: ${name}`);
    return startJob(`Install ${name === "node" ? "Node.js" : name}`, async () => {
      await ensureTool(name);
      if (name === "node") await ensureTool("pnpm");
    });
  },

  openLogFolder() {
    if (process.platform === "win32") spawn("explorer.exe", [dirname(logFile)], { detached: true, stdio: "ignore" }).unref();
    return { path: logFile };
  },

  quit() {
    setTimeout(shutdown, 100);
    return {};
  }
};

// ---------- HTTP ----------
const SEC_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store"
};

let port = 0;
let lastSeen = Date.now();

function tokenOk(given) {
  if (typeof given !== "string" || given.length !== TOKEN.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(TOKEN));
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { ...SEC_HEADERS, "Content-Type": type });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const ch of req) {
    size += ch.length;
    if (size > 1_000_000) throw new UserError("Request too large.");
    chunks.push(ch);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 421, { error: "Wrong host" });
    const origin = req.headers.origin;
    if (origin && origin !== `http://127.0.0.1:${port}`) return send(res, 403, { error: "Forbidden" });
    const url = new URL(req.url, `http://127.0.0.1:${port}`);

    if (req.method === "GET") {
      if (url.pathname === "/") {
        if (!tokenOk(url.searchParams.get("t"))) return send(res, 403, "Open equiplug from its own window.", "text/plain");
        return send(res, 200, INDEX_HTML, "text/html; charset=utf-8");
      }
      if (url.pathname === "/app.js") return send(res, 200, APP_JS, "text/javascript; charset=utf-8");
      if (url.pathname === "/favicon.ico") { res.writeHead(204, SEC_HEADERS); return res.end(); }
      if (url.pathname === "/style.css") return send(res, 200, STYLE_CSS, "text/css; charset=utf-8");
      return send(res, 404, { error: "Not found" });
    }

    const m = url.pathname.match(/^\/api\/(\w+)$/);
    if (req.method !== "POST" || !m || !Object.hasOwn(api, m[1])) return send(res, 404, { error: "Not found" });
    if (!tokenOk(req.headers["x-equiplug-token"])) return send(res, 403, { error: "Forbidden" });
    if (!String(req.headers["content-type"] || "").startsWith("application/json")) return send(res, 415, { error: "JSON only" });
    if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return send(res, 403, { error: "Forbidden" });

    lastSeen = Date.now();
    const body = await readJson(req);
    const result = await api[m[1]](body && typeof body === "object" ? body : {});
    send(res, 200, result ?? {});
  } catch (e) {
    send(res, e.userFacing ? 400 : 500, { error: e.userFacing ? e.message : String(e.message || e) });
  }
});

// ---------- window ----------
function findAppBrowser() {
  if (process.platform !== "win32") return null;
  const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const rels = ["Microsoft\\Edge\\Application\\msedge.exe", "Google\\Chrome\\Application\\chrome.exe", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"];
  for (const rel of rels) for (const root of roots) {
    const p = join(root, rel);
    if (existsSync(p)) return p;
  }
  return null;
}

function openWindow(url) {
  if (process.env.EQUIPLUG_NO_WINDOW) { console.log(url); return; }
  const browser = findAppBrowser();
  if (browser) {
    const profile = join(dirname(configPath()), "window");
    const child = spawn(browser, [
      `--app=${url}`, `--user-data-dir=${profile}`, "--window-size=1180,860",
      "--no-first-run", "--no-default-browser-check", "--disable-features=Translate,msEdgeSidebarV2"
    ], { stdio: "ignore", windowsHide: false });
    // our own profile means this process lives exactly as long as the window
    child.on("exit", () => setTimeout(() => { if (Date.now() - lastSeen > 4000) shutdown(); }, 5000));
    child.on("error", () => fallbackOpen(url));
    return;
  }
  fallbackOpen(url);
}

function fallbackOpen(url) {
  const [cmd, args] = process.platform === "win32" ? ["explorer.exe", [url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

// No window open and nothing running for a while -> exit (covers the plain-browser fallback).
setInterval(() => {
  if (!job?.running && Date.now() - lastSeen > 3 * 60_000) shutdown();
}, 30_000).unref();

async function shutdown() {
  for (const id of [...previews.keys()]) await dropPreview(id);
  server.close();
  process.exit(0);
}

export function startGui() {
  process.env.EQUIPLUG_GUI = "1";
  refreshWindowsPath(); // pick up tools installed since the user last logged in
  appendLine(`equiplug ${VERSION} started ${new Date().toISOString()}`);
  server.listen(0, "127.0.0.1", () => {
    port = server.address().port;
    openWindow(`http://127.0.0.1:${port}/?t=${TOKEN}`);
  });
  process.on("uncaughtException", e => appendLine(`uncaught: ${e.stack || e}`));
  process.on("unhandledRejection", e => appendLine(`unhandled: ${e?.stack || e}`));
}

export const _test = { api, server, get port() { return port; }, TOKEN, homedir };
