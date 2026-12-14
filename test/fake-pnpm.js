// Stand-in for pnpm in tests. `build` fails if any userplugin contains BREAK_BUILD.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
const [cmd] = process.argv.slice(2);
const cwd = process.cwd();
appendFileSync(join(cwd, "pnpm.log"), process.argv.slice(2).join(" ") + "\n");
if (cmd === "install") mkdirSync(join(cwd, "node_modules"), { recursive: true });
if (cmd === "build") {
  const walk = d => readdirSync(d, { withFileTypes: true }).some(e =>
    e.name.startsWith(".") ? false : e.isDirectory() ? walk(join(d, e.name)) : readFileSync(join(d, e.name), "utf8").includes("BREAK_BUILD"));
  const up = join(cwd, "src", "userplugins");
  if (statSync(up, { throwIfNoEntry: false }) && walk(up)) { console.error("build error"); process.exit(1); }
  mkdirSync(join(cwd, "dist"), { recursive: true });
}
