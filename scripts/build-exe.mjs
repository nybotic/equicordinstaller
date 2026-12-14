// Build dist/EquicordPluginInstaller.exe: a Node single-executable app (SEA) that opens the GUI.
// Works from Windows, macOS or Linux. Steps:
//   bundle (esbuild, assets inlined) -> SEA blob -> copy official node.exe -> postject blob -> mark as GUI app
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const cache = join(root, ".cache");
mkdirSync(dist, { recursive: true });
mkdirSync(cache, { recursive: true });

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const ui = n => readFileSync(join(root, "src/gui/ui", n), "utf8");
const assets = { "index.html": ui("index.html"), "app.js": ui("app.js"), "style.css": ui("style.css") };

// 1. bundle
const bundle = join(dist, "equiplug-gui.cjs");
await build({
  entryPoints: [join(root, "src/gui/main.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  outfile: bundle,
  logLevel: "warning",
  logOverride: { "empty-import-meta": "silent" },
  define: {
    __EQUIPLUG_VERSION__: JSON.stringify(pkg.version),
    __EQUIPLUG_ASSETS__: JSON.stringify(assets)
  }
});

// 2. SEA blob (built with this Node, so the downloaded node.exe must be the same version)
const blob = join(dist, "sea-prep.blob");
const seaConfig = join(dist, "sea-config.json");
writeFileSync(seaConfig, JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }));
execFileSync(process.execPath, ["--experimental-sea-config", seaConfig], { stdio: "inherit" });

// 3. official Windows node.exe for this exact version, checked against nodejs.org's SHASUMS
const v = process.version;
const nodeExe = join(cache, `node-${v}-win-x64.exe`);
if (!existsSync(nodeExe)) {
  const base = `https://nodejs.org/dist/${v}`;
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const want = sums.split("\n").find(l => l.endsWith(" win-x64/node.exe"))?.split(/\s+/)[0];
  if (!want) throw new Error(`No win-x64/node.exe listed for ${v}`);
  console.log(`Downloading node.exe ${v}…`);
  const buf = Buffer.from(await (await fetch(`${base}/win-x64/node.exe`)).arrayBuffer());
  const got = createHash("sha256").update(buf).digest("hex");
  if (got !== want) throw new Error(`node.exe checksum mismatch (${got} != ${want})`);
  writeFileSync(nodeExe, buf);
}

// 4. inject the blob
const out = join(dist, "EquicordPluginInstaller.exe");
copyFileSync(nodeExe, out);
execFileSync(process.execPath, [join(root, "node_modules/postject/dist/cli.js"), out, "NODE_SEA_BLOB", blob,
  "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2", "--overwrite"], { stdio: "inherit" });

// 5. GUI subsystem: no black console window behind the app
const exe = readFileSync(out);
const pe = exe.readUInt32LE(0x3c);
if (exe.toString("latin1", pe, pe + 4) !== "PE\0\0") throw new Error("Not a PE file");
exe.writeUInt16LE(2, pe + 24 + 68); // OptionalHeader.Subsystem = IMAGE_SUBSYSTEM_WINDOWS_GUI
writeFileSync(out, exe);

console.log(`Built ${out} (${(exe.length / 1e6).toFixed(1)} MB)`);
