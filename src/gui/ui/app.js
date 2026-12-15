"use strict";
// Plugin names, paths and scan results come from untrusted repos: only ever render them with textContent.

const TOKEN = new URLSearchParams(location.search).get("t");
history.replaceState(null, "", "/"); // keep the token out of the address bar
const $ = id => document.getElementById(id);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

async function call(name, body = {}) {
  const res = await fetch(`/api/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Equiplug-Token": TOKEN },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- status, log, toast ----------
let logNext = 0;
let busy = false;
function setBusy(on, text) {
  busy = on;
  $("spinner").hidden = !on;
  $("status").textContent = text || (on ? "Working…" : "Ready");
  document.querySelectorAll("button[data-job]").forEach(b => { b.disabled = on; });
}
function toast(msg, error = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = error ? "toast error" : "toast";
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, error ? 12000 : 6000);
}
$("toast").onclick = () => { $("toast").hidden = true; };
$("toggleLog").onclick = () => {
  const out = $("logOut");
  out.hidden = !out.hidden;
  $("toggleLog").textContent = out.hidden ? "Show log" : "Hide log";
  out.scrollTop = out.scrollHeight;
};
function appendLog(lines) {
  if (!lines.length) return;
  const out = $("logOut");
  const atBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
  out.textContent += lines.join("\n") + "\n";
  if (out.textContent.length > 300000) out.textContent = out.textContent.slice(-200000);
  if (atBottom) out.scrollTop = out.scrollHeight;
  const last = lines.filter(l => l.trim()).pop();
  if (busy && last) $("status").textContent = last.slice(0, 140);
}

/** Start a server job and resolve with its result once it finishes. */
async function runJob(name, body, label) {
  setBusy(true, label);
  try {
    const { jobId } = await call(name, body);
    for (;;) {
      const p = await call("poll", { since: logNext, jobId });
      logNext = p.next;
      appendLog(p.lines);
      if (p.done) {
        if (p.done.error) throw new Error(p.done.error);
        return p.done.result;
      }
      await new Promise(r => setTimeout(r, 400));
    }
  } catch (e) {
    toast(e.message, true);
    $("logOut").hidden = false;
    $("toggleLog").textContent = "Hide log";
    throw e;
  } finally {
    setBusy(false);
  }
}

// keep-alive + background log
setInterval(async () => {
  if (busy) return;
  try { const p = await call("poll", { since: logNext }); logNext = p.next; appendLog(p.lines); } catch {}
}, 5000);

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
}
document.querySelectorAll("#tabs button").forEach(b => { b.onclick = () => showTab(b.dataset.tab); });

// ---------- state ----------
let state = null;
const branchName = b => ({ stable: "Discord", ptb: "Discord PTB", canary: "Discord Canary", development: "Discord Development" })[b] || b;

async function refresh() {
  state = await call("state");
  const eq = state.equicord;
  document.body.classList.toggle("no-eq", !eq);
  $("eqPath").textContent = eq ? `Equicord: ${eq}${state.how ? `  (${state.how})` : ""}` : "Equicord not set up yet";
  $("eqPath2").textContent = eq || "none";
  $("setupTarget").textContent = state.setupTarget;

  // first run: no checkout anywhere
  $("welcome").hidden = !!eq;
  const release = state.discord.find(d => d.patched && d.kind === "release");
  $("welcomeNote").hidden = !release;
  if (release) $("welcomeNote").textContent = `${branchName(release.branch)} has the regular Equicord. User plugins need your own build, so I'll switch Discord to it when you patch.`;

  // health checks, only when something needs attention
  const bad = eq ? state.checks.filter(c => !c.ok) : [];
  $("setup").hidden = bad.length === 0;
  $("checks").replaceChildren(...bad.map(c => h("li", { class: "bad" }, c.label,
    c.fix ? h("span", { class: "fix" }, `- ${c.fix}`, fixButton(c)) : null)));

  const pill = $("patchPill");
  pill.hidden = !eq;
  const ours = state.discord.some(d => d.ours) || state.installed?.injected;
  pill.textContent = ours ? "Discord patched" : "Discord not patched";
  pill.className = `pill ${ours ? "ok" : "warn"}`;

  $("discordList").replaceChildren(...(state.discord.length ? state.discord.map(d => h("li", { class: d.ours ? "" : d.patched ? "warn" : "bad" },
    `${branchName(d.branch)}: `,
    d.ours ? "running your Equicord" : d.patched ? (d.kind === "release" ? "regular Equicord (patching switches it to your build)" : `patched with something else (${d.kind})`) : "not patched"))
    : [h("li", { class: "warn" }, state.platform === "win32" ? "No Discord install found. Install Discord first." : "Discord installs are detected by the patcher.")]));

  $("branch").replaceChildren(
    h("option", { value: "auto" }, "Auto-detect Discord"),
    ...["stable", "ptb", "canary"].map(b => h("option", { value: b, selected: state.discord.length === 1 && state.discord[0].branch === b }, branchName(b)))
  );
  if (state.discord.length === 1) $("branch").value = state.discord[0].branch;
  renderInstalled();
}

function fixButton(check) {
  const tool = check.label === "pnpm" ? ["pnpm", "pnpm"] : check.label === "Git" ? ["git", "Git"] : /^Node\.js/.test(check.label) ? ["node", "Node.js"] : null;
  if (tool) return h("button", { class: "small", "data-job": "", onclick: () => installTool(...tool) }, `Install ${tool[1]}`);
  if (/dependencies|built/.test(check.label)) return h("button", { class: "small", "data-job": "", onclick: () => doBuild() }, "Build now");
  if (/Discord/i.test(check.label)) return h("button", { class: "small", "data-job": "", onclick: () => patchDiscord() }, "Patch Discord");
  return null;
}

async function installTool(name, label) {
  try {
    await runJob("installTool", { name }, `Installing ${label}…`);
    toast(`${label} is installed.`);
  } catch {}
  await refresh();
}

// ---------- first-run setup ----------
$("setupBtn").onclick = async () => {
  try {
    await runJob("setup", {}, "Setting up Equicord…");
  } catch { await refresh(); return; }
  await refresh();
  if (confirm("Equicord is downloaded and built.\n\nPatch Discord now so it loads Equicord? Close Discord completely first (including the tray icon), then press OK.")) {
    await patchDiscord({ skipConfirm: true });
  } else {
    toast("Setup finished. Patch Discord from the “Discord & Equicord” tab when you're ready.");
  }
};

async function useFolder(input) {
  try {
    await call("setEquicord", { path: input.value.trim() });
    input.value = "";
    toast("Equicord folder saved.");
    await refresh();
  } catch (e) { toast(e.message, true); }
}
async function browseInto(input) {
  try { const { path } = await call("browse"); if (path) input.value = path; } catch (e) { toast(e.message, true); }
}
$("browseEq").onclick = () => browseInto($("eqInput"));
$("useEq").onclick = () => useFolder($("eqInput"));
$("browseEq2").onclick = () => browseInto($("eqInput2"));
$("useEq2").onclick = () => useFolder($("eqInput2"));

// ---------- add plugins ----------
$("browseSrc").onclick = async () => {
  try {
    const { path } = await call("browse");
    if (path) $("sources").value = ($("sources").value.trim() ? $("sources").value.trim() + "\n" : "") + path;
  } catch (e) { toast(e.message, true); }
};
$("findBtn").setAttribute("data-job", "");
$("findBtn").onclick = async () => {
  const specs = $("sources").value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!specs.length) return toast("Paste a GitHub link, owner/repo, or folder first.", true);
  try {
    const r = await runJob("preview", { kind: "install", specs }, "Fetching plugins…");
    renderPreview($("previewBox"), r);
  } catch {}
};

function badgeList(findings) {
  if (!findings.length) return [h("span", { class: "badge clean" }, "No red flags")];
  const levels = ["high", "medium", "low"].filter(l => findings.some(f => f.level === l));
  return levels.map(l => h("span", { class: `badge ${l}` }, `${findings.filter(f => f.level === l).length} ${l} risk`));
}

function renderPreview(box, r) {
  const isUpdate = r.kind === "update";
  const checks = new Map();
  const replaces = new Map();
  const count = () => [...checks.values()].filter(c => c.checked).length;
  const applyBtn = h("button", { "data-job": "" });
  const devBox = h("input", { type: "checkbox" });
  const updateCount = () => {
    const n = count();
    applyBtn.textContent = `${isUpdate ? "Update" : "Install"} ${n} plugin${n === 1 ? "" : "s"}`;
    applyBtn.disabled = n === 0 || busy;
  };

  const cards = r.items.map(it => {
    const blocked = !!it.problem && !it.needsForce;
    // high-risk plugins start unticked so installing them is a deliberate choice
    const risky = it.findings.some(f => f.level === "high");
    const cb = h("input", { type: "checkbox", checked: !blocked && !it.needsForce && !risky, disabled: blocked, onchange: updateCount });
    checks.set(it.id, cb);
    let replaceRow = null;
    if (it.needsForce) {
      const rb = h("input", { type: "checkbox", onchange: () => { cb.checked = rb.checked; updateCount(); } });
      replaces.set(it.id, rb);
      cb.disabled = true;
      replaceRow = h("label", { class: "replace" }, rb, `A folder named "${it.folder}" already exists. Replace it?`);
    }
    const commit = it.commit ? ` @ ${it.commit.slice(0, 7)}` : "";
    const from = it.fromCommit ? ` (was ${it.fromCommit.slice(0, 7)})` : "";
    return h("div", { class: `plugin${blocked ? " blocked" : ""}` },
      cb,
      h("div", {},
        h("div", { class: "name" }, it.name),
        h("div", { class: "meta" }, `${it.source}${commit}${from}`),
        h("div", { class: "meta" }, `→ src/userplugins/${it.folder}  ·  ${it.files} files, ${it.lines} lines${it.replacing && !it.needsForce ? "  ·  replaces current version" : ""}`),
        it.compare ? h("div", { class: "meta" }, h("a", { href: it.compare, target: "_blank", rel: "noreferrer noopener" }, "See what changed")) : null,
        blocked ? h("div", { class: "problem" }, it.problem) : null,
        replaceRow
      ),
      h("div", { class: "badges" }, badgeList(it.findings)),
      it.findings.length ? h("details", { class: "findings" },
        h("summary", {}, "What did the scan find?"),
        h("ul", {}, it.findings.map(f => h("li", {},
          h("span", { class: `lvl-${f.level}` }, `${f.level.toUpperCase()}: ${f.why}`), " ",
          h("div", { class: "where" }, f.where.join(", ") + (f.more ? ` +${f.more} more` : "")))))
      ) : null
    );
  });

  applyBtn.onclick = async () => {
    const selected = [...checks].filter(([, c]) => c.checked).map(([id]) => id);
    const high = r.items.filter(it => selected.includes(it.id) && it.findings.some(f => f.level === "high"));
    if (high.length && !confirm(`${high.map(i => i.name).join(", ")} use${high.length === 1 ? "s" : ""} high-risk code (see the scan details). Plugins get full access to your Discord account.\n\nContinue?`)) return;
    try {
      const res = await runJob("apply", { previewId: r.previewId, selected, replace: [...replaces].filter(([, c]) => c.checked).map(([id]) => id), dev: devBox.checked },
        `${isUpdate ? "Updating" : "Installing"} and building…`);
      box.replaceChildren();
      if (!isUpdate) $("sources").value = "";
      toast(`${isUpdate ? "Updated" : "Installed"}: ${res.names.join(", ")}\n${res.needsInject ? "Next: open “Discord & Equicord” and click Patch Discord." : "Fully restart Discord to load the changes."}`);
      if (res.needsInject) showTab("discord"); else showTab("installed");
    } catch {
      // preview is gone after a failed apply; make the user search again
      box.replaceChildren(h("p", { class: "hint" }, "Nothing was changed. Fix the problem and try again."));
    }
    await refresh();
  };

  const cancel = h("button", { class: "ghost", onclick: async () => { await call("cancelPreview", { previewId: r.previewId }).catch(() => {}); box.replaceChildren(); } }, "Cancel");
  box.replaceChildren(...[
    h("div", { class: "preview-head" }, h("h2", {}, isUpdate ? "Updates available" : `Found ${r.items.length} plugin${r.items.length === 1 ? "" : "s"}`)),
    r.skipped?.length ? h("p", { class: "skipped" }, r.skipped.map(s => `${s.name}: ${s.reason}`).join(" · ")) : null,
    r.items.length ? h("div", { class: "preview-list" }, cards) : h("p", { class: "hint" }, "Everything is up to date."),
    r.items.length ? h("div", { class: "preview-foot" },
      h("label", {}, devBox, "Dev build"),
      h("span", { class: "warning grow" }, "Plugins run with full access to your Discord account. Only install code you trust."),
      cancel, applyBtn) : null
  ].filter(Boolean));
  updateCount();
}

// ---------- installed ----------
function renderInstalled() {
  const list = $("installedList");
  const rows = state.installed?.plugins ?? [];
  $("installedCount").textContent = rows.length || "";
  $("checkUpdates").disabled = !rows.some(r => r.managed && !r.missing);
  if (!rows.length) return list.replaceChildren(h("div", { class: "empty" }, "No user plugins yet. Add some from the “Add plugins” tab."));
  list.replaceChildren(...rows.map(p => h("div", { class: "item" },
    h("div", {}, h("span", { class: "name" }, p.name),
      p.name.toLowerCase() !== p.folder.toLowerCase() ? h("span", { class: "tag" }, p.folder) : null,
      !p.managed ? h("span", { class: "tag" }, "added by hand") : null,
      p.missing ? h("span", { class: "tag" }, "folder missing") : null),
    h("div", { class: "meta" }, p.managed ? `${p.source}${p.commit ? " @ " + p.commit.slice(0, 7) : ""}` : `src/userplugins/${p.folder}`),
    h("div", { class: "actions" },
      p.managed && !p.missing ? h("button", { class: "ghost small", "data-job": "", onclick: () => checkUpdates([p.folder]) }, "Update") : null,
      h("button", { class: "danger small", "data-job": "", onclick: () => removePlugin(p) }, "Remove"))
  )));
}

async function checkUpdates(folders) {
  try {
    const r = await runJob("preview", { kind: "update", folders }, "Checking for updates…");
    renderPreview($("updateBox"), r);
  } catch {}
}
$("checkUpdates").setAttribute("data-job", "");
$("checkUpdates").onclick = () => checkUpdates();

async function removePlugin(p) {
  if (!confirm(`Remove ${p.name}${p.managed ? "" : " (added by hand, its folder will be deleted)"} and rebuild?`)) return;
  try { await runJob("remove", { folders: [p.folder] }, `Removing ${p.name}…`); toast(`Removed ${p.name}. Restart Discord.`); } catch {}
  await refresh();
}

async function doBuild() {
  try { await runJob("build", {}, "Building Equicord…"); toast("Build finished. Restart Discord."); } catch {}
  await refresh();
}
$("rebuild").setAttribute("data-job", "");
$("rebuild").onclick = doBuild;

// ---------- discord ----------
async function patchDiscord({ skipConfirm = false } = {}) {
  if (!skipConfirm && !confirm("Close Discord completely (including the tray icon), then press OK to patch it.")) return;
  try { await runJob("inject", { branch: $("branch").value }, "Patching Discord…"); toast("Discord is patched. Open Discord and check Settings → Equicord."); } catch {}
  await refresh();
}
$("injectBtn").setAttribute("data-job", "");
$("injectBtn").onclick = () => patchDiscord();
$("syncBtn").setAttribute("data-job", "");
$("syncBtn").onclick = async () => {
  try { await runJob("sync", {}, "Updating Equicord…"); toast("Equicord updated and rebuilt. Restart Discord."); } catch {}
  await refresh();
};
$("openLogs").onclick = async () => {
  try { const { path } = await call("openLogFolder"); toast(`Log file: ${path}`); } catch (e) { toast(e.message, true); }
};

refresh().catch(e => toast(e.message, true));
