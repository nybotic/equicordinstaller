import { spawn } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

export class UserError extends Error {
  constructor(message) {
    super(message);
    this.userFacing = true;
  }
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = code => s => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = {
  bold: paint(1), dim: paint(2), red: paint(31), green: paint(32),
  yellow: paint(33), cyan: paint(36)
};

const IS_WIN = process.platform === "win32";

// All output goes through one sink so the GUI can capture it.
let sink = text => process.stdout.write(text);
export function setLogSink(fn) { sink = fn; }
export function log(...parts) { sink(parts.join(" ") + "\n"); }
export function logRaw(text) { sink(text); }

/** Quote one argument for cmd.exe. Only used on Windows for .cmd shims like pnpm. */
function winQuote(arg) {
  // We only ever pass fixed flags to pnpm/npm, so refuse anything cmd.exe could interpret.
  if (!/^[\w.:=@/-]+$/.test(arg)) throw new UserError(`Refusing unsafe pnpm argument: ${arg}`);
  return arg;
}

/**
 * Run a command. pnpm is a .cmd shim on Windows, which Node only runs through a shell,
 * so we route it via cmd.exe with quoted args. Everything else runs without a shell.
 * Env overrides (EQUIPLUG_PNPM / EQUIPLUG_GIT) let tests swap in fakes.
 */
export function run(cmd, args, { cwd, quiet = !!process.env.EQUIPLUG_SILENT, inherit = false, capture = false, env } = {}) {
  const override = process.env[`EQUIPLUG_${cmd.toUpperCase()}`];
  let file = override || cmd;
  let argv = args;
  let viaNode = false;
  if (override && override.endsWith(".js")) {
    argv = [override, ...args];
    file = process.execPath;
    viaNode = true;
  }
  if (IS_WIN && !viaNode && (cmd === "pnpm" || cmd === "npm")) {
    argv = ["/d", "/s", "/c", [cmd, ...args].map(winQuote).join(" ")];
    file = "cmd.exe";
  }
  if (!quiet && !capture) log(c.dim(`$ ${cmd} ${args.join(" ")}`));

  return new Promise((resolve, reject) => {
    const child = spawn(file, argv, {
      cwd,
      stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
      env: env ? { ...process.env, ...env } : process.env,
      windowsHide: true,
      windowsVerbatimArguments: IS_WIN && file === "cmd.exe"
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", d => { out += d; if (!quiet && !capture) logRaw(c.dim(String(d))); });
    child.stderr?.on("data", d => { err += d; if (!quiet && !capture) logRaw(c.dim(String(d))); });
    child.on("error", e => reject(e.code === "ENOENT" ? new UserError(`'${cmd}' was not found on your PATH.`) : e));
    child.on("close", code => {
      if (code === 0) resolve(capture ? out.trim() : out + err);
      else {
        const e = new UserError(`${cmd} ${args[0] ?? ""} failed (exit ${code}).${capture && err ? "\n" + err.trim() : ""}`);
        e.exitCode = code;
        reject(e);
      }
    });
  });
}

export async function hasCommand(cmd) {
  try {
    await run(cmd, ["--version"], { quiet: true });
    return true;
  } catch {
    return false;
  }
}

export async function confirm(question, { assumeYes = false } = {}) {
  if (assumeYes) return true;
  if (!process.stdin.isTTY) {
    throw new UserError("Confirmation needed but no terminal is attached. Re-run with --yes to accept.");
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} ${c.dim("[y/N]")} `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

const SKIP = new Set([".git", "node_modules", "dist", ".github", ".vscode"]);
export function copyPluginDir(from, to) {
  return cp(from, to, {
    recursive: true,
    filter: src => !src.split(/[\\/]/).some(part => SKIP.has(part))
  });
}

export async function withTempDir(prefix, fn) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const SKIP_DIRS = SKIP;
