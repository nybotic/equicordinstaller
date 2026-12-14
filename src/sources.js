import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { run, UserError } from "./util.js";

const NAME = /^[\w.-]+$/;

function expandHome(p) {
  return p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? join(homedir(), p.slice(1)) : p;
}

function looksLocal(spec) {
  return /^(\.{1,2}[\\/]|[\\/]|~|[a-zA-Z]:[\\/])/.test(spec) || existsSync(spec);
}

function splitRef(s) {
  const at = s.lastIndexOf("@");
  return at > 0 ? [s.slice(0, at), s.slice(at + 1)] : [s, undefined];
}

/**
 * Turn what the user typed into a normalized source.
 *   ./myPlugin | C:\plugins\x | ~/x.ts            -> local
 *   owner/repo[/sub/dir][@ref]                    -> GitHub
 *   https://github.com/o/r[/tree|blob/<ref>/<path>] -> GitHub
 *   any other git URL, optional #ref              -> git
 */
export function parseSource(spec) {
  spec = spec.trim();
  if (!spec) throw new UserError("Empty source.");

  if (looksLocal(spec)) {
    const path = resolve(expandHome(spec));
    if (!existsSync(path)) throw new UserError(`Local path not found: ${path}`);
    return { kind: "local", path, name: basename(path).replace(/\.(t|j)sx?$/, ""), display: path };
  }

  const gh = spec.match(/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)(?:\/(.+?))?)?\/?(?:[?#].*)?$/);
  if (gh) {
    const [, owner, repo, ref, subdir] = gh;
    return github(owner, repo, ref, subdir && decodeURIComponent(subdir));
  }

  const short = spec.match(/^([\w.-]+)\/([\w.-]+)((?:\/[^@\s]+)?)(?:@(\S+))?$/);
  if (short) {
    const [, owner, repo, sub, ref] = short;
    return github(owner, repo.replace(/\.git$/, ""), ref, sub ? sub.slice(1) : undefined);
  }

  if (/^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/.test(spec)) {
    const [url, ref] = spec.includes("#") ? spec.split("#", 2) : [spec, undefined];
    const name = url.replace(/[\\/]+$/, "").split(/[/:]/).pop().replace(/\.git$/, "");
    return { kind: "git", url, ref: ref || undefined, name, display: spec };
  }

  throw new UserError(`Don't know how to install "${spec}". Use owner/repo, a git URL, or a local path.`);
}

function github(owner, repo, ref, subdir) {
  if (!NAME.test(owner) || !NAME.test(repo)) throw new UserError(`Bad GitHub name: ${owner}/${repo}`);
  subdir = subdir?.replace(/^\/+|\/+$/g, "") || undefined;
  const name = subdir ? basename(subdir).replace(/\.(t|j)sx?$/, "") : repo;
  return {
    kind: "git",
    url: `https://github.com/${owner}/${repo}.git`,
    ref,
    subdir,
    name,
    display: `${owner}/${repo}${subdir ? "/" + subdir : ""}${ref ? "@" + ref : ""}`
  };
}

/** Fetch a source into `tmp`. Returns { root, commit } where root is the folder/file to scan. */
export async function fetchSource(src, tmp) {
  if (src.kind === "local") return { root: src.path, commit: null };

  const dir = join(tmp, "repo");
  console.log(`Fetching ${src.display}`);
  if (!src.ref) {
    await run("git", ["clone", "--depth", "1", "--", src.url, dir], { quiet: true });
  } else {
    try {
      await run("git", ["clone", "--depth", "1", "--branch", src.ref, "--", src.url, dir], { quiet: true });
    } catch {
      // ref is probably a commit SHA: clone without blobs, then check it out
      await run("git", ["clone", "--filter=blob:none", "--no-checkout", "--", src.url, dir], { quiet: true });
      await run("git", ["-C", dir, "checkout", "--quiet", src.ref], { quiet: true });
    }
  }
  const commit = await run("git", ["-C", dir, "rev-parse", "HEAD"], { capture: true });

  let root = dir;
  if (src.subdir) {
    root = resolve(dir, src.subdir);
    const rel = relative(dir, root);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new UserError(`Subfolder escapes the repo: ${src.subdir}`);
    if (!existsSync(root)) throw new UserError(`"${src.subdir}" doesn't exist in ${src.url}`);
  }
  return { root, commit };
}
