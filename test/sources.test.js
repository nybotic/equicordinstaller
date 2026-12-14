import assert from "node:assert/strict";
import test from "node:test";
import { parseSource } from "../src/sources.js";

test("owner/repo shorthand", () => {
  const s = parseSource("someone/myPlugin");
  assert.equal(s.url, "https://github.com/someone/myPlugin.git");
  assert.equal(s.ref, undefined);
  assert.equal(s.name, "myPlugin");
});

test("shorthand with subfolder and ref", () => {
  const s = parseSource("someone/pack/plugins/fooBar@v1.2");
  assert.equal(s.subdir, "plugins/fooBar");
  assert.equal(s.ref, "v1.2");
  assert.equal(s.name, "fooBar");
});

test("GitHub tree URL", () => {
  const s = parseSource("https://github.com/o/r/tree/main/src/userplugins/thing.desktop");
  assert.equal(s.url, "https://github.com/o/r.git");
  assert.equal(s.ref, "main");
  assert.equal(s.subdir, "src/userplugins/thing.desktop");
  assert.equal(s.name, "thing.desktop");
});

test("GitHub blob URL to a single file", () => {
  const s = parseSource("https://github.com/o/r/blob/abc123/foo.tsx");
  assert.equal(s.subdir, "foo.tsx");
  assert.equal(s.name, "foo");
});

test("plain repo URLs", () => {
  assert.equal(parseSource("https://github.com/o/r.git").url, "https://github.com/o/r.git");
  const g = parseSource("https://gitlab.com/a/b.git#dev");
  assert.equal(g.kind, "git");
  assert.equal(g.ref, "dev");
  assert.equal(g.name, "b");
});

test("rejects junk", () => {
  assert.throws(() => parseSource("not a source"), /Don't know how/);
  assert.throws(() => parseSource("./definitely/missing"), /not found/);
});
