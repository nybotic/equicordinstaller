import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { fakeEquicord, here, tmp } from "./helpers.js";

function req(port, { method = "POST", path = "/api/state", headers = {}, body = "{}" } = {}) {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, res => {
      let data = "";
      res.on("data", d => (data += d));
      res.on("end", () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    });
    r.on("error", reject);
    if (method !== "GET") r.end(body); else r.end();
  });
}

test("GUI server only answers its own window", async t => {
  const child = spawn(process.execPath, [join(here, "../bin/equiplug-gui.js")], {
    env: { ...process.env, EQUIPLUG_NO_WINDOW: "1", EQUIPLUG_CONFIG_DIR: tmp(), EQUICORD_PATH: fakeEquicord() }
  });
  t.after(() => child.kill());
  const url = await new Promise(res => child.stdout.on("data", d => res(String(d).trim())));
  const { port, searchParams } = new URL(url);
  const token = searchParams.get("t");
  const ok = { "content-type": "application/json", "x-equiplug-token": token };

  assert.equal((await req(port, { headers: ok })).status, 200);
  assert.equal((await req(port, { method: "GET", path: "/" })).status, 403, "page needs token");
  assert.equal((await req(port, { method: "GET", path: `/?t=${token}` })).status, 200);
  assert.equal((await req(port, { headers: { "content-type": "application/json" } })).status, 403, "api needs token");
  assert.equal((await req(port, { headers: { ...ok, "x-equiplug-token": "0".repeat(64) } })).status, 403);
  assert.equal((await req(port, { headers: { ...ok, "content-type": "text/plain" } })).status, 415, "no simple CSRF posts");
  assert.equal((await req(port, { headers: { ...ok, host: `evil.test:${port}` } })).status, 421, "DNS rebinding");
  assert.equal((await req(port, { headers: { ...ok, origin: "https://evil.test" } })).status, 403);
  assert.equal((await req(port, { headers: { ...ok, "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await req(port, { method: "OPTIONS" })).status, 404, "no CORS preflight");
  assert.equal((await req(port, { path: "/api/constructor", headers: ok })).status, 404);
  const page = await req(port, { method: "GET", path: `/?t=${token}` });
  assert.match(page.headers["content-security-policy"], /default-src 'none'/);
  assert.equal(page.headers["referrer-policy"], "no-referrer");
});
