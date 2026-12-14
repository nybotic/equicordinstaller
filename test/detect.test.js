import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { detectEquicord, nextFreeFolder, readPatch } from "../src/detect.js";
import { fakeEquicord, tmp } from "./helpers.js";

test("reads which checkout a patched Discord loads", () => {
  const eq = fakeEquicord();
  const res = tmp();
  writeFileSync(join(res, "app.asar"), `\u0004\u0000junkheader{"files":{}}require(${JSON.stringify(join(eq, "dist", "desktop"))})`, "latin1");
  const p = readPatch(res);
  assert.equal(p.patched, true);
  assert.equal(p.kind, "source");
  assert.equal(p.checkout, eq);
});

test("recognises the regular (release) Equicord and unpatched Discord", () => {
  const res = tmp();
  writeFileSync(join(res, "app.asar"), `xx require("C:\\\\Users\\\\a\\\\AppData\\\\Roaming\\\\Equicord\\\\equicord.asar")`, "latin1");
  assert.equal(readPatch(res).kind, "release");
  const clean = tmp();
  writeFileSync(join(clean, "app.asar"), Buffer.alloc(100_000));
  assert.equal(readPatch(clean).patched, false);
  assert.equal(readPatch(tmp()).patched, false);
});

test("detects a saved checkout and picks a free folder for new ones", () => {
  const eq = fakeEquicord();
  const cfg = tmp();
  process.env.EQUIPLUG_CONFIG_DIR = cfg;
  delete process.env.EQUICORD_PATH;
  writeFileSync(join(cfg, "config.json"), JSON.stringify({ equicordPath: eq }));
  assert.deepEqual(detectEquicord({ deep: false }), { path: eq, how: "saved earlier" });

  const base = tmp();
  assert.equal(nextFreeFolder(join(base, "Equicord")), join(base, "Equicord"));
  mkdirSync(join(base, "Equicord"));
  writeFileSync(join(base, "Equicord", "x"), "");
  assert.equal(nextFreeFolder(join(base, "Equicord")), join(base, "Equicord-2"));
});
