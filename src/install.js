import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { cp } from "node:fs/promises";
import { extname, join } from "node:path";
import { build, inject, readLock, userpluginsDir, writeLock, ensureDeps } from "./equicord.js";
import { isPatchedWith } from "./core.js";
import { c, copyPluginDir, log } from "./util.js";

/**
 * Apply a set of plugin changes atomically:
 *   1. move current folders aside into a dot-folder (ignored by Equicord's build)
 *   2. copy new plugins in
 *   3. pnpm build
 *   4. build failed -> put everything back; build ok -> commit lockfile, drop backup
 *
 * change = { folder, plugin?: {path, entry, single}, lockEntry?: object }  (no plugin = remove)
 */
export async function applyChanges(eq, changes, opts = {}) {
  const up = userpluginsDir(eq);
  mkdirSync(up, { recursive: true });
  const backup = join(up, `.equiplug-backup-${Date.now()}`);
  mkdirSync(backup);
  const moved = [];
  const added = [];

  const rollback = () => {
    for (const f of added) rmSync(join(up, f), { recursive: true, force: true });
    for (const f of moved) renameSync(join(backup, f), join(up, f));
    rmSync(backup, { recursive: true, force: true });
  };

  try {
    for (const ch of changes) {
      const dest = join(up, ch.folder);
      if (existsSync(dest)) {
        renameSync(dest, join(backup, ch.folder));
        moved.push(ch.folder);
      }
      if (ch.plugin) {
        added.push(ch.folder);
        if (ch.plugin.single) {
          mkdirSync(dest, { recursive: true });
          await cp(ch.plugin.path, join(dest, `index${extname(ch.plugin.path)}`));
        } else {
          await copyPluginDir(ch.plugin.path, dest);
        }
      }
    }
  } catch (e) {
    rollback();
    throw e;
  }

  if (opts.build !== false) {
    try {
      await ensureDeps(eq);
      await build(eq, { dev: opts.dev });
    } catch (e) {
      log(c.yellow("\nBuild failed, so I restored your previous plugins. Nothing was changed."));
      rollback();
      // rebuild so dist/ matches the restored source again
      if (opts.rebuildOnFail !== false) await build(eq, { dev: opts.dev }).catch(() => {});
      throw e;
    }
  }

  rmSync(backup, { recursive: true, force: true });
  const lock = readLock(eq);
  for (const ch of changes) {
    if (ch.lockEntry) lock.plugins[ch.folder] = ch.lockEntry;
    else delete lock.plugins[ch.folder];
  }
  writeLock(eq, lock);

  if (opts.build !== false) await maybeInject(eq, opts);
  return lock;
}

export async function maybeInject(eq, opts) {
  const lock = readLock(eq);
  if (opts.inject === false) return;
  if (opts.inject || !isPatchedWith(eq)) {
    log(c.cyan("\nRunning the Equicord installer to patch Discord..."));
    await inject(eq, { branch: opts.branch });
    lock.injected = true;
    writeLock(eq, lock);
  }
  log(c.green("\nDone. Fully restart Discord (Ctrl+R or quit from the tray) to load the changes."));
}
