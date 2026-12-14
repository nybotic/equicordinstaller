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

## Setup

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
