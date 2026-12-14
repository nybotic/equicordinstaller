import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const here = dirname(fileURLToPath(import.meta.url));

export function write(root, files) {
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), content);
  }
  return root;
}

export const plugin = (name, extra = "") =>
  `import definePlugin from "@utils/types";\n${extra}\nexport default definePlugin({\n  name: "${name}",\n  description: "test",\n  authors: [],\n});\n`;

export function tmp(prefix = "eqp-test-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function fakeEquicord() {
  const root = tmp("eqp-equicord-");
  write(root, {
    "package.json": JSON.stringify({ name: "equicord" }),
    "src/plugins/betterFolders/index.tsx": plugin("BetterFolders"),
    "src/equicordplugins/coolThing.ts": plugin("CoolThing")
  });
  mkdirSync(join(root, "node_modules"));
  return root;
}

export function env(eq) {
  process.env.EQUIPLUG_PNPM = join(here, "fake-pnpm.js");
  process.env.EQUIPLUG_CONFIG_DIR = tmp("eqp-cfg-");
  process.env.EQUICORD_PATH = eq;
}
