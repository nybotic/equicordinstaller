import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { main } from "../src/cli.js";
import { readLock } from "../src/equicord.js";
import { setLogSink } from "../src/util.js";

setLogSink(() => {});
import { env, fakeEquicord, plugin, tmp, write } from "./helpers.js";

const quiet = async fn => {
  const log = console.log; console.log = () => {};
  process.env.EQUIPLUG_SILENT = "1";
  try { return await fn(); } finally { console.log = log; }
};

test("add -> list -> update -> remove, with rollback on a broken build", async () => {
  const eq = fakeEquicord();
  env(eq);
  const src = write(tmp(), { "myCool/index.ts": plugin("MyCool"), "other/index.tsx": plugin("Other") });

  await quiet(() => main(["add", src, "--yes", "--no-inject"]));
  const up = join(eq, "src/userplugins");
  assert.ok(existsSync(join(up, "myCool/index.ts")));
  assert.ok(existsSync(join(up, "other/index.tsx")));
  const lock = readLock(eq);
  assert.equal(lock.plugins.myCool.pluginName, "MyCool");
  assert.equal(lock.plugins.myCool.source.kind, "local");
  assert.match(readFileSync(join(eq, "pnpm.log"), "utf8"), /^build$/m);

  // broken update rolls back to the working version
  writeFileSync(join(src, "myCool/index.ts"), plugin("MyCool", "// BREAK_BUILD"));
  await assert.rejects(quiet(() => main(["update", "MyCool", "--yes", "--no-inject"])), /build/);
  assert.doesNotMatch(readFileSync(join(up, "myCool/index.ts"), "utf8"), /BREAK_BUILD/);
  assert.ok(!readdirSync(up).some(f => f.startsWith(".equiplug-backup")));

  // good update goes through
  writeFileSync(join(src, "myCool/index.ts"), plugin("MyCool", "// v2"));
  await quiet(() => main(["update", "myCool", "--yes", "--no-inject"]));
  assert.match(readFileSync(join(up, "myCool/index.ts"), "utf8"), /v2/);

  await quiet(() => main(["remove", "other", "--yes"]));
  assert.ok(!existsSync(join(up, "other")));
  assert.equal(readLock(eq).plugins.other, undefined);
});

test("refuses clashes with built-in plugins and unmanaged folders", async () => {
  const eq = fakeEquicord();
  env(eq);
  const clash = write(tmp(), { "index.ts": plugin("BetterFolders") });
  await assert.rejects(quiet(() => main(["add", clash, "--yes", "--no-build"])), /built-in Equicord plugin/);

  write(eq, { "src/userplugins/mine/index.ts": plugin("Mine") });
  const dupe = write(tmp(), { "mine/index.ts": plugin("Mine2") });
  await assert.rejects(quiet(() => main(["add", dupe, "--yes", "--no-build"])), /--force/);
  await quiet(() => main(["add", dupe, "--yes", "--no-build", "--force"]));
  assert.match(readFileSync(join(eq, "src/userplugins/mine/index.ts"), "utf8"), /Mine2/);
});

test("--only picks plugins from a pack; first install runs inject", async () => {
  const eq = fakeEquicord();
  env(eq);
  const src = write(tmp(), { "a/index.ts": plugin("A"), "b/index.ts": plugin("B") });
  await quiet(() => main(["add", src, "--only", "b", "--yes"]));
  assert.deepEqual(readdirSync(join(eq, "src/userplugins")).filter(f => !f.startsWith(".")), ["b"]);
  assert.match(readFileSync(join(eq, "pnpm.log"), "utf8"), /^inject$/m);
  assert.equal(readLock(eq).injected, true);
});
