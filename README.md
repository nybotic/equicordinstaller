# equiplug

Install, update and remove [Equicord](https://github.com/Equicord/Equicord) user plugins with one command.
Works on Windows, macOS and Linux. No dependencies beyond Node.js, Git and pnpm.

```mermaid
flowchart LR
  A[owner/repo, URL,<br/>folder or .ts file] --> B[Fetch + pin commit]
  B --> C[Find plugins]
  C --> D[Check name clashes<br/>+ scan for risky code]
  D --> E{You confirm}
  E --> F[Copy into src/userplugins]
  F --> G[pnpm build]
  G -- fails --> H[Restore previous plugins]
  G -- ok --> I[Save .equiplug.json]
  I --> J[pnpm inject<br/>first time only]
```

## Windows app (easiest)

Download `EquicordPluginInstaller.exe` from the latest [release](../../releases) (or the
**Build Windows app** run under Actions) and double-click it. It opens a window where you can:

- paste GitHub links / pick folders, see every plugin found with its risk scan, and tick the ones to install
- see installed plugins and update or remove them
- patch Discord, rebuild, and pull the latest Equicord

It works whether or not you already have Equicord:

```mermaid
flowchart TD
  S[Start app] --> D{Find Equicord?}
  D -- saved / Discord already runs it / common folders --> U[Ready to add plugins]
  D -- nothing found --> B[Set up Equicord for me]
  B --> T[Install missing Git, Node.js, pnpm via winget/npm]
  T --> C[Clone to ~/Equicord, install, build]
  C --> P{Patch Discord now?}
  P -- yes --> U
```

A different folder can still be chosen under **Discord & Equicord → Advanced**. Windows SmartScreen may warn because the .exe isn't
code-signed: click **More info → Run anyway**.

```mermaid
flowchart LR
  W[App window<br/>Edge app mode] -- token header --> S[127.0.0.1 random port]
  S --> C[same engine as the CLI]
  X[Any website] -. no token, wrong origin .-x S
```

The window talks to a local server that only accepts requests carrying a random per-launch token
in a custom header, from its own origin and host, so other websites can't drive it.
The server exits when you close the window.

Build the .exe yourself (works on any OS): `npm ci && npm run build:exe`.

## Command line setup

You need [Node.js](https://nodejs.org) 18.17+, [Git](https://git-scm.com) and pnpm (`npm i -g pnpm`).

```sh
git clone https://github.com/nybotic/equicordinstaller equiplug
cd equiplug
npm link            # puts `equiplug` on your PATH

equiplug init       # clones Equicord into ~/Equicord (or: equiplug init path/to/existing/Equicord)
equiplug doctor     # checks everything is ready
```

## Use

```sh
equiplug add someone/coolPlugin                      # GitHub repo
equiplug add someone/pluginPack --only fooBar,baz    # pick from a pack
equiplug add someone/repo/plugins/foo@v1.2           # subfolder, pinned to a tag/branch/commit
equiplug add https://github.com/o/r/tree/main/src/userplugins/foo
equiplug add ./myPlugin ~/Downloads/thing.tsx        # local folder or single file

equiplug list
equiplug update             # update everything installed from git
equiplug update coolPlugin  # or just one
equiplug remove coolPlugin
equiplug sync               # pull latest Equicord and rebuild
```

After any change, fully restart Discord. The Discord installer (`pnpm inject`) runs automatically the first
time only, because later builds are picked up by Discord on restart. Use `--inject` to force it
(for example after a Discord update removed Equicord).

### Options

| Flag | What it does |
| --- | --- |
| `-e, --equicord <path>` | Use this Equicord checkout (otherwise: `EQUICORD_PATH`, the folder saved by `init`, or the current folder) |
| `-y, --yes` | Skip the confirmation prompt |
| `--only a,b` | Only install these plugins from a pack |
| `--force` | Replace a folder equiplug didn't install, or reinstall the same commit |
| `--dev` | Build with `--dev` |
| `--no-build` | Only copy files |
| `--inject` / `--no-inject` | Always / never run the Discord installer |

## Safety

Plugins run inside Discord with full access to your account. Before installing, equiplug shows each
plugin's size and flags code that reads your token, runs a `native.ts` (Node.js in Discord's main
process), uses `eval`, spawns processes, talks to the network or looks obfuscated. It's a quick
heuristic, not a guarantee, so read flagged lines before you say yes.

Other guards:

- Refuses plugins whose name matches a built-in Equicord plugin, or one already installed.
- Won't overwrite a folder you added by hand unless you pass `--force`.
- If the build fails, your previous plugins are put back so Equicord keeps working.
- There's no local web server, so websites you visit can't trigger installs.

## How it tracks plugins

`src/userplugins/.equiplug.json` records each plugin's source, ref and exact commit. Equicord's build
ignores dot-files, so it's safe there. Plugins you copied in by hand still show up in `equiplug list`.

## Development

```sh
npm test
```
