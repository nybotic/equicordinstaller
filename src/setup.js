// One-click setup: make sure Git, Node.js and pnpm exist, then clone + build Equicord.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { nextFreeFolder } from "./detect.js";
import { build, ensureDeps, EQUICORD_REPO, isEquicord, readConfig, writeConfig } from "./equicord.js";
import { hasCommand, log, run, UserError } from "./util.js";

const WINGET_IDS = { git: "Git.Git", node: "OpenJS.NodeJS.LTS" };
const MANUAL = {
  git: "Install Git from https://git-scm.com/download/win",
  node: "Install Node.js LTS from https://nodejs.org",
  pnpm: "Run: npm install -g pnpm"
};

/** After an installer runs, our process still has the old PATH. Re-read it from the registry. */
export function refreshWindowsPath() {
  if (process.platform !== "win32") return;
  try {
    const ps = "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')";
    const fresh = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, encoding: "utf8" }).trim();
    const extra = [join(process.env.APPDATA || "", "npm"), join(process.env.ProgramFiles || "C:\\Program Files", "nodejs")];
    const merged = [...new Set([...fresh.split(";"), ...extra, ...(process.env.PATH || "").split(";")].filter(Boolean))];
    process.env.PATH = merged.join(";");
  } catch {}
}

export async function ensureTool(name) {
  if (await hasCommand(name)) { log(`✓ ${name} is installed`); return; }
  if (name === "pnpm") {
    if (!(await hasCommand("npm"))) throw new UserError("Node.js (which includes npm) is missing. Install Node.js first, then pnpm.");
    log("Installing pnpm…");
    await run("npm", ["install", "-g", "pnpm"]);
    // make sure npm's global bin folder is on our PATH right now, wherever it is configured
    try {
      const prefix = await run("npm", ["prefix", "-g"], { capture: true });
      const bin = process.platform === "win32" ? prefix : join(prefix, "bin");
      const sep = process.platform === "win32" ? ";" : ":";
      if (prefix && !(process.env.PATH || "").split(sep).includes(bin)) process.env.PATH = `${bin}${sep}${process.env.PATH || ""}`;
    } catch {}
  } else if (process.platform === "win32" && WINGET_IDS[name] && (await hasCommand("winget"))) {
    log(`Installing ${name} with winget (Windows may ask for permission)…`);
    await run("winget", ["install", "--id", WINGET_IDS[name], "-e", "--silent", "--accept-source-agreements", "--accept-package-agreements"]);
  } else {
    throw new UserError(`${name} is missing. ${MANUAL[name]}, then try again.`);
  }
  refreshWindowsPath();
  if (!(await hasCommand(name))) throw new UserError(`${name} was installed but can't be found yet. Restart the app and try again.`);
  log(`✓ ${name} installed`);
}

/**
 * Get a working Equicord checkout from nothing. Uses `existing` if given, else clones into ~/Equicord
 * (or ~/Equicord-2 if that folder is taken). Does NOT patch Discord: the UI asks first.
 */
export async function setupEquicord({ existing, target } = {}) {
  log("Step 1/4: checking tools");
  await ensureTool("git");
  await ensureTool("node");
  await ensureTool("pnpm");

  let eq = existing && isEquicord(existing) ? existing : null;
  if (!eq) {
    eq = target || nextFreeFolder(join(homedir(), "Equicord"));
    log(`Step 2/4: downloading Equicord into ${eq}`);
    await run("git", ["clone", "--depth", "1", "--", EQUICORD_REPO, eq]);
  } else {
    log(`Step 2/4: using your Equicord at ${eq}`);
  }
  writeConfig({ ...readConfig(), equicordPath: eq });

  log("Step 3/4: installing Equicord's dependencies (a few minutes the first time)");
  await ensureDeps(eq);
  log("Step 4/4: building Equicord");
  await build(eq);
  return eq;
}
