import { createHash } from "node:crypto";

const STATUS_LABELS = {
  upgrade: "待升级 4K",
  missing: "未入库",
  owned4k: "已有 4K",
  unknown: "待核对",
};

const LOCAL_FILTERS = [
  ["all", "全部"],
  ["present", "本地有视频"],
  ["upgrade", "本地有视频 · 非 4K"],
  ["owned4k", "本地有视频 · 4K 及以上"],
  ["marked", "文件已标 LTX"],
  ["ltx-local", "LTX 本地"],
  ["unmarked-non4k", "本地有视频 · 非 4K · 文件未标 LTX"],
  ["unmarked-4k", "本地有视频 · 4K 及以上 · 文件未标 LTX"],
  ["missing", "当前未发现视频"],
  ["unknown", "本地状态待核对"],
];

const HTML_ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);
}

function safeLink(value, protocols) {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(2)} GiB`;
}

function formatSnapshotTime(value) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    dateStyle: "short",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(timestamp);
}

function releaseTag(candidate) {
  return typeof candidate.releaseTag === "string" ? candidate.releaseTag.trim().replace(/^@/, "") : "";
}

function formatFileSummary(file) {
  const location = { library: "馆藏", download: "下载盘" }[file.source];
  const dimensions = file.width > 0 && file.height > 0 ? `${file.width}×${file.height}` : "";
  const resolution = dimensions || file.resolution || "分辨率未知";
  return [location, resolution, formatBytes(file.sizeBytes ?? file.size)].filter(Boolean).join(" · ");
}

function renderFile(file) {
  const ltx = file.ltxLocal ? "LTX 本地" : file.marked ? "LTX" : file.folderMarked ? "目录标 LTX" : "";
  const subtitle = file.hasChineseSidecar ? "外挂中字" : file.hasSidecar ? "外挂字幕" : "";
  return `<li><span>${escapeHtml(formatFileSummary(file))}</span>
    ${ltx ? `<span class="file-tag">${ltx}</span>` : ""}
    ${subtitle ? `<span class="file-tag subtitle">${subtitle}</span>` : ""}
    ${file.name ? `<span class="file-name">${escapeHtml(file.name)}</span>` : ""}</li>`;
}

function workStatus({ code, status, unresolved }) {
  if (unresolved || !code) return "unknown";
  if (status === "4k") return "owned4k";
  return Object.hasOwn(STATUS_LABELS, status) ? status : "unknown";
}

function renderCandidate(candidate, scopeAll) {
  const magnet = safeLink(candidate.magnet, ["magnet:"]);
  const detail = safeLink(candidate.detailUrl, ["https:", "http:"]);
  const size = candidate.sizeText || formatBytes(candidate.sizeBytes);
  const metadata = [size, candidate.createdAt].filter(Boolean).join(" · ");
  const release = releaseTag(candidate);
  const tags = [
    release && `@${release}`,
    scopeAll && candidate.is4k && "4K",
    Number.isFinite(candidate.frameRate) && candidate.frameRate > 0 && `${candidate.frameRate} fps`,
  ].filter(Boolean);
  return `<li class="candidate" data-release="${escapeHtml(release)}">
    <div class="candidate-content">
      ${magnet ? `<label class="select-candidate"><input type="checkbox" value="${escapeHtml(magnet.href)}">
        <strong>${escapeHtml(candidate.title || "磁力")}</strong></label>` : `<strong>${escapeHtml(candidate.title)}</strong>`}
      ${tags.length || metadata ? `<div class="candidate-meta">
        ${tags.map((tag) => `<span class="file-tag">${escapeHtml(tag)}</span>`).join("")}
        ${metadata ? `<span class="muted">${escapeHtml(metadata)}</span>` : ""}
      </div>` : ""}
    </div>
    <div class="actions">
      ${magnet ? `<button type="button" data-magnet="${escapeHtml(magnet.href)}">复制磁力</button>
        <a class="button" href="${escapeHtml(magnet.href)}">打开磁力</a>` : '<span class="muted">未取得磁力</span>'}
      ${detail ? `<a class="source-link" href="${escapeHtml(detail.href)}" target="_blank" rel="noopener noreferrer">来源详情 ↗</a>` : ""}
    </div>
  </li>`;
}

function workAnchor(work) {
  const { code, unresolved, candidates = [] } = work;
  const seed = candidates[0] ?? {};
  const seedKey = [seed.id, seed.infoHash, seed.hash, seed.magnet, seed.detailUrl, seed.title]
    .find((value) => value != null && value !== "");
  const identity = code && !unresolved ? `work:${code}` : `seed:${seedKey ?? ""}`;
  return `work-${createHash("sha256").update(identity).digest("hex").slice(0, 20)}`;
}

function renderWork(work, libraryOrigin, initialFilter, scopeAll) {
  const { code, files = [], candidates = [] } = work;
  const unresolved = work.unresolved || !code;
  const label = unresolved ? "番号待核对" : code;
  const rowId = workAnchor(work);
  const status = workStatus(work);
  const library = libraryOrigin && !unresolved ? new URL("/fanhao", libraryOrigin) : null;
  library?.searchParams.set("q", code);
  const marked = files.some((file) => file.marked);
  const hasMagnet = candidates.some((candidate) => safeLink(candidate.magnet, ["magnet:"]));
  const filterTags = ["all", status];
  if (files.length) filterTags.push("present");
  if (marked) filterTags.push("marked");
  if (files.some((file) => file.ltxLocal)) filterTags.push("ltx-local");
  if (files.length && !marked && status === "upgrade") filterTags.push("unmarked-non4k");
  if (files.length && !marked && status === "owned4k") filterTags.push("unmarked-4k");
  return `<article class="work" id="${rowId}" aria-labelledby="${rowId}-heading" data-code="${escapeHtml(label)}"
    data-local="${files.length > 0}" data-ltx="${marked}" data-unresolved="${unresolved}"
    data-filters="${filterTags.join(" ")}"${filterTags.includes(initialFilter) ? "" : " hidden"}>
    <header class="work-header">
      <h2 id="${rowId}-heading">${escapeHtml(label)}</h2>
      ${unresolved ? "" : `<span class="status" data-kind="${status}">${scopeAll && status === "upgrade" ? "本地非 4K" : STATUS_LABELS[status]}</span>`}
      ${library ? `<a class="library" href="${escapeHtml(library.href)}" target="_blank" rel="noopener noreferrer">查馆藏 ↗</a>` : ""}
    </header>
    ${unresolved ? "" : `<div class="inventory">
      <h3>本地${files.length ? ` · ${files.length} 个文件` : ""}</h3>
      ${files.length ? `<ul class="files">${files.map(renderFile).join("")}</ul>` :
        `<p class="muted">${status === "missing" ? "索引中未匹配到文件" : "暂无可核对的文件信息"}</p>`}
    </div>`}
    <div class="resources">
      <div class="resources-header">
        <h3>${scopeAll ? "抓取资源" : "4K 资源"} · <span class="resource-count">${candidates.length}</span></h3>
        ${hasMagnet ? `<label class="select-work"><input type="checkbox" aria-label="选择 ${escapeHtml(label)}"> 选取资源</label>` : ""}
      </div>
      <ul class="candidates">${candidates.map((candidate) => renderCandidate(candidate, scopeAll)).join("")}</ul>
    </div>
  </article>`;
}

export function renderClmReport(snapshot) {
  const { works = [], warnings = [] } = snapshot;
  const scopeAll = snapshot.qualityScope === "all";
  const title = scopeAll ? "资源盘点" : "4K 资源盘点";
  const counts = { all: works.length, upgrade: 0, missing: 0, owned4k: 0, unknown: 0 };
  const releaseTags = new Set();
  let candidateCount = 0;
  let magnetCount = 0;
  for (const work of works) {
    const { candidates = [] } = work;
    counts[workStatus(work)] += 1;
    candidateCount += candidates.length;
    for (const candidate of candidates) {
      if (safeLink(candidate.magnet, ["magnet:"])) magnetCount += 1;
      const tag = releaseTag(candidate);
      if (tag) releaseTags.add(tag);
    }
  }
  const source = safeLink(snapshot.sourceUrl, ["https:", "http:"]);
  const library = safeLink(snapshot.librarySourceUrl ?? snapshot.libraryUrl, ["https:", "http:"]);
  const libraryOrigin = library && ["localhost", "127.0.0.1", "[::1]"].includes(library.hostname) ? library.origin : null;
  const snapshotTime = formatSnapshotTime(snapshot.generatedAt);
  const fetchedTime = formatSnapshotTime(snapshot.fetchedAt);
  const storedInfo = [
    Number.isSafeInteger(snapshot.totalStoredWorks) && `${snapshot.totalStoredWorks} 部`,
    Number.isSafeInteger(snapshot.totalStored) && `${snapshot.totalStored} 条磁力`,
  ].filter(Boolean).join(" / ");
  const coverage = [
    snapshotTime && `本地快照 · ${snapshotTime}`,
    fetchedTime && `抓取时间 · ${fetchedTime}`,
    snapshot.sourceMode,
    Number.isSafeInteger(snapshot.pagesFetched) && `已读取 ${snapshot.pagesFetched} 页`,
    Number.isSafeInteger(snapshot.reportedTotal) && `来源显示 ${snapshot.reportedTotal} 条`,
    storedInfo && `种子库 ${storedInfo}`,
  ].filter(Boolean).map(escapeHtml);
  const initialFilter = counts.upgrade ? "upgrade" : counts.missing ? "missing" : "all";
  const filters = Object.entries({ all: "全部", ...STATUS_LABELS, ...(scopeAll ? { upgrade: "本地非 4K" } : {}) });
  const tabs = filters.map(([kind, label]) =>
    `<button type="button" data-filter="${kind}" aria-pressed="${kind === initialFilter}">${label} <strong>${counts[kind]}</strong></button>`);
  const localOptions = LOCAL_FILTERS.map(([kind, label]) =>
    `<option value="${kind}"${kind === initialFilter ? " selected" : ""}>${label}</option>`);
  const releaseOptions = [...releaseTags].sort((left, right) => left.localeCompare(right)).map((tag) =>
    `<option value="${escapeHtml(tag)}">@${escapeHtml(tag)}</option>`);
  const sortedWorks = Object.keys(STATUS_LABELS).flatMap((status) =>
    works.filter((work) => workStatus(work) === status));
  const initialWorks = initialFilter === "all" ? sortedWorks : sortedWorks.filter((work) => workStatus(work) === initialFilter);
  const localWorks = initialWorks.filter(({ files }) => files?.length).length;
  const ltxWorks = initialWorks.filter(({ files }) => files?.some((file) => file.marked)).length;
  const unresolvedWorks = initialWorks.filter(({ code, unresolved }) => unresolved || !code).length;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CLM ${title} · FanHao</title>
<style>${STYLES}</style>
</head>
<body>
<header class="topbar">
  <div class="shell topbar-content">
    <h1><span class="brand">CLM</span> ${title}</h1>
    <input id="search" type="search" aria-label="搜索番号、资源标题或发布标签" placeholder="搜索番号 / 资源标题 / 发布标签" autocomplete="off">
    <div class="header-links">
      ${libraryOrigin ? `<a class="button" href="${escapeHtml(new URL("/fanhao/ltx", libraryOrigin).href)}">LTX 资源库</a>` : ""}
      ${source ? `<a class="button" href="${escapeHtml(source.href)}" target="_blank" rel="noopener noreferrer">来源搜索 ↗</a>` : ""}
    </div>
  </div>
</header>
<main class="shell">
  <div class="toolbar">
    <div class="filter-controls">
      <div class="filters" role="group" aria-label="馆藏状态统计">${tabs.join("")}</div>
      <label class="local-filter"><span>本地状态</span>
        <select id="local-filter" aria-label="本地状态">${localOptions.join("")}</select>
      </label>
      ${releaseOptions.length ? `<label class="local-filter"><span>发布标签</span>
        <select id="release-filter" aria-label="发布标签"><option value="">全部</option>${releaseOptions.join("")}</select>
      </label>` : ""}
    </div>
    <div class="snapshot">
      <p><span id="visible-count" role="status">${initialWorks.length - unresolvedWorks} 部 · 本地 ${localWorks} · LTX ${ltxWorks}${unresolvedWorks ? ` · ${unresolvedWorks} 条番号待核对` : ""}</span>
        · 快照 ${candidateCount} 条${scopeAll ? "资源" : " 4K 资源"} / 已抓 ${magnetCount} 条磁力</p>
      ${coverage.length ? `<p>${coverage.join(" · ")}</p>` : ""}
    </div>
  </div>
  ${warnings.length ? `<ul class="warnings">${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")}</ul>` : ""}
  ${magnetCount ? `<div class="bulk-actions" role="group" aria-label="批量操作">
    <button type="button" id="select-visible">选择当前结果</button>
    <button type="button" id="copy-selection" class="primary" disabled>复制所选磁力</button>
    <a class="button" href="https://115.com/?tab=offline&amp;mode=wangpan" target="_blank" rel="noopener noreferrer">打开 115 云下载 ↗</a>
    <button type="button" id="clear-selection" disabled>清空选择</button>
    <span id="selection-count" class="muted" role="status">已选 0 项 · 0 条磁力</span>
  </div>` : ""}
  <p id="empty" class="empty"${works.length ? " hidden" : ""}>${works.length ? "没有符合当前筛选的番号" : "本次快照暂无可核对的番号"}</p>
  <div id="works" class="works">${sortedWorks.map((work) => renderWork(work, libraryOrigin, initialFilter, scopeAll)).join("")}</div>
  <p id="feedback" class="feedback" role="status"></p>
  <dialog id="copy-dialog" aria-label="手动复制磁力">
    <form method="dialog"><button type="submit">关闭</button></form>
    <label for="manual-copy">按 Ctrl+C 复制磁力</label>
    <textarea id="manual-copy" readonly rows="5"></textarea>
  </dialog>
</main>
<script>${INTERACTION}</script>
</body>
</html>
`;
}

const STYLES = `
:root {
  color-scheme: dark;
  --bg: #0f1013;
  --panel: #17181d;
  --card: #1c1d23;
  --line: #30323b;
  --text: #e8e8ec;
  --muted: #a8aab5;
  --accent: #ff7590;
  --accent-soft: #ff5c7a24;
  --blue: #9abaff;
  --warn: #ffb879;
  --success: #58dda1;
  font: 14px/1.5 system-ui, "Microsoft YaHei", sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); }
h1, h2, h3, p, ul { margin: 0; }
a { color: var(--blue); text-underline-offset: .23em; }
button, input { font: inherit; color: inherit; }
button { cursor: pointer; }
button, .button, input {
  border: 1px solid var(--line); background: var(--panel); border-radius: 999px;
}
button, .button { padding: .43rem .85rem; white-space: nowrap; }
.button { color: inherit; text-decoration: none; display: inline-block; }
button:hover, .button:hover { border-color: var(--accent); color: var(--accent); }
button:disabled { opacity: .5; cursor: default; }
button:disabled:hover { color: inherit; border-color: var(--line); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
[hidden] { display: none !important; }
.shell { width: min(1580px, 100%); padding-inline: clamp(16px, 3vw, 40px); margin-inline: auto; }
.topbar { border-bottom: 1px solid var(--line); }
.topbar-content {
  display: flex; flex-wrap: wrap; align-items: center; gap: 12px 24px; padding-block: 16px;
}
h1 { font-size: 1.23rem; white-space: nowrap; }
.brand {
  display: inline-block; padding: .24rem .6rem; margin-right: .35rem; border-radius: 8px;
  color: #210c12; background: linear-gradient(100deg, #ff5c7a, #ff9576); letter-spacing: .05em;
}
#search { flex: 1 1 240px; max-width: 620px; min-width: 0; min-height: 42px; padding-inline: 16px; }
#search::placeholder, .muted { color: var(--muted); }
.header-links { display: flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
main { padding-block: 24px 48px; }
.toolbar { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: center; justify-content: space-between; margin-bottom: 18px; }
.filters { display: flex; flex-wrap: wrap; gap: 6px; }
.filter-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-width: 0; }
.local-filter {
  min-width: 0; display: flex; align-items: center; gap: 8px; padding: .43rem .85rem;
  border: 1px solid var(--line); background: var(--panel); border-radius: 999px;
}
.local-filter span { color: var(--muted); white-space: nowrap; }
.local-filter select { border: none; min-width: 0; font: inherit; color: inherit; background: var(--panel); }
.filters button[aria-pressed="true"] { color: var(--accent); background: var(--accent-soft); border-color: var(--accent); }
.filters strong { margin-left: .28rem; font-variant-numeric: tabular-nums; }
.snapshot { color: var(--muted); font-size: .9rem; text-align: right; }
.works { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 430px), 1fr)); gap: 14px; align-items: start; }
.work { min-width: 0; background: var(--card); border: 1px solid var(--line); border-radius: 14px; }
.work-header { display: flex; gap: 8px 12px; flex-wrap: wrap; align-items: center; padding: 14px 16px; border-bottom: 1px solid var(--line); }
h2 { font-size: 1.2rem; overflow-wrap: anywhere; }
h3 { font-size: .92rem; font-weight: 600; margin-bottom: 6px; }
.status { padding: 2px .55rem; border-radius: 6px; color: var(--muted); background: #ffffff0c; font-size: .85rem; }
.status[data-kind="upgrade"] { color: var(--warn); background: #ffa95c20; }
.status[data-kind="owned4k"] { color: var(--success); background: #3ecf8e1f; }
.status[data-kind="missing"] { color: var(--blue); background: #7aa7ff1f; }
.library { margin-left: auto; }
.inventory, .resources { padding: 12px 16px; }
.inventory { border-bottom: 1px solid var(--line); }
.files, .candidates { list-style: none; padding: 0; }
.files li { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 9px; font-variant-numeric: tabular-nums; }
.file-tag { padding-inline: 5px; border-radius: 5px; background: #ffffff0d; font-size: .85rem; }
.file-tag.subtitle { color: var(--success); }
.file-name { color: var(--muted); overflow-wrap: anywhere; }
.candidate {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
  gap: 7px 12px; padding-block: 8px;
}
.candidate + .candidate { border-top: 1px solid var(--line); }
.candidate-content { display: grid; min-width: 0; overflow-wrap: anywhere; }
.candidate-content strong { font-weight: 500; }
.candidate-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: .9rem; }
.actions .source-link { padding-inline: .3rem; white-space: nowrap; }
.bulk-actions, .resources-header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.bulk-actions {
  position: sticky; top: 0; z-index: 1; margin-bottom: 16px; padding: 8px;
  background: var(--bg); border: 1px solid var(--line); border-radius: 11px;
}
.primary { background: #3a66c8; color: #fff; }
.primary:hover { color: #fff; border-color: var(--blue); }
.primary:disabled { background: var(--panel); }
.resources-header { justify-content: space-between; }
.resources-header h3 { margin: 0; }
.select-work, .select-candidate { display: inline-flex; align-items: baseline; gap: 6px; cursor: pointer; }
.select-work { white-space: nowrap; color: var(--muted); font-size: .9rem; }
.select-candidate strong { overflow-wrap: anywhere; }
.select-work input, .select-candidate input { accent-color: var(--accent); margin: 0; }
.empty, .warnings { padding: 12px 16px; border: 1px solid var(--line); border-radius: 12px; color: var(--muted); background: var(--panel); }
.warnings { border-color: #664a31; color: var(--warn); padding-inline-start: 34px; margin-bottom: 16px; }
.feedback:not(:empty) {
  background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
  padding: 10px 16px; position: fixed; bottom: 16px; right: 16px; box-shadow: 0 8px 24px #0007;
}
.copy-fallback { position: fixed; top: 0; left: 0; opacity: 0; }
dialog { width: min(calc(100% - 32px), 540px); background: var(--card); color: var(--text); border: 1px solid var(--line); border-radius: 12px; }
dialog::backdrop { background: #0009; }
dialog form { float: right; margin: 0 0 8px 12px; }
dialog label { line-height: 2; }
dialog textarea { width: 100%; overflow-wrap: anywhere; }
@media (max-width: 660px) {
  .header-links, .snapshot { margin-left: 0; text-align: left; }
  #search { order: 1; flex-basis: 100%; }
}
`;

const INTERACTION = `
const search = document.getElementById("search");
const works = Array.from(document.querySelectorAll(".work"), (node) => ({
  node,
  facets: node.dataset.filters.split(" "),
  code: node.dataset.code.toLowerCase(),
  local: node.dataset.local === "true",
  ltx: node.dataset.ltx === "true",
  unresolved: node.dataset.unresolved === "true",
  checkbox: node.querySelector(".select-work input"),
  resourceCount: node.querySelector(".resource-count"),
  candidates: Array.from(node.querySelectorAll(".candidate"), (candidate) => ({
    node: candidate,
    release: candidate.dataset.release,
    checkbox: candidate.querySelector(".select-candidate input"),
    searchable: [candidate.dataset.release, candidate.querySelector(".candidate-content").textContent].join(" ").toLowerCase(),
  })),
}));
const filters = [...document.querySelectorAll("button[data-filter]")];
const localFilter = document.getElementById("local-filter");
const releaseFilter = document.getElementById("release-filter");
const feedback = document.getElementById("feedback");
const selectVisible = document.getElementById("select-visible");
const copySelection = document.getElementById("copy-selection");
const clearSelection = document.getElementById("clear-selection");
const selectionCount = document.getElementById("selection-count");
const selectable = works.filter(({ checkbox }) => checkbox);
const workByNode = new Map(selectable.map((work) => [work.node, work]));
let feedbackTimer;

function checkedCandidates(work) {
  return work.candidates.filter(({ checkbox }) => checkbox?.checked);
}

function availableCandidate({ checkbox }) {
  return checkbox && !checkbox.disabled;
}

function changeWorkSelection(work, select) {
  if (!select) {
    for (const { checkbox } of checkedCandidates(work)) checkbox.checked = false;
  } else if (!checkedCandidates(work).length) {
    const first = work.candidates.find(availableCandidate);
    if (first) first.checkbox.checked = true;
  }
}

function selectedMagnets() {
  return [...new Set(selectable.flatMap((work) => checkedCandidates(work).map(({ checkbox }) => checkbox.value)))];
}

function showSelection() {
  if (!selectVisible) return;
  const visible = selectable.filter(({ node, checkbox }) => !node.hidden && !checkbox.disabled);
  for (const work of selectable) {
    work.checkbox.checked = checkedCandidates(work).length > 0;
  }
  const selected = selectable.filter(({ checkbox }) => checkbox.checked);
  const hidden = selected.filter(({ node }) => node.hidden).length;
  const allVisibleSelected = visible.length > 0 && visible.every(({ checkbox }) => checkbox.checked);
  selectVisible.textContent = allVisibleSelected ? "取消选择当前结果" : "选择当前结果";
  selectVisible.disabled = visible.length === 0;
  copySelection.disabled = selected.length === 0;
  clearSelection.disabled = selected.length === 0;
  selectionCount.textContent = "已选 " + selected.length + " 项 · " + selectedMagnets().length + " 条磁力" +
    (hidden ? " · 当前筛选隐藏 " + hidden + " 项" : "");
}

function showFeedback(message) {
  clearTimeout(feedbackTimer);
  feedback.textContent = message;
  feedbackTimer = setTimeout(() => { feedback.textContent = ""; }, 2600);
}

function filterReleases() {
  const release = releaseFilter?.value;
  let deselected = 0;
  for (const { candidates, checkbox, resourceCount } of works) {
    let visibleCount = 0;
    for (const candidate of candidates) {
      candidate.node.hidden = Boolean(release && candidate.release !== release);
      if (!candidate.node.hidden) visibleCount += 1;
      if (!candidate.checkbox) continue;
      candidate.checkbox.disabled = candidate.node.hidden;
      if (candidate.checkbox.disabled && candidate.checkbox.checked) {
        deselected += 1;
        candidate.checkbox.checked = false;
      }
    }
    resourceCount.textContent = visibleCount;
    if (checkbox) checkbox.disabled = !candidates.some(availableCandidate);
  }
  if (deselected) showFeedback("已取消 " + deselected + " 条磁力的选择");
}

function applyFilters() {
  const selectedFilter = localFilter.value;
  const query = search.value.trim().toLowerCase();
  const visible = [];
  for (const button of filters) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === selectedFilter));
  }
  for (const work of works) {
    const { node, facets, code, candidates } = work;
    const matchingCandidates = candidates.filter((candidate) => !candidate.node.hidden);
    const matchingRelease = !releaseFilter?.value || matchingCandidates.length > 0;
    const matchingSearch = code.includes(query) || matchingCandidates.some(({ searchable }) => searchable.includes(query));
    node.hidden = !facets.includes(selectedFilter) || !matchingRelease || !matchingSearch;
    if (!node.hidden) visible.push(work);
  }
  const local = visible.filter((work) => work.local).length;
  const ltx = visible.filter((work) => work.ltx).length;
  const unresolved = visible.filter((work) => work.unresolved).length;
  document.getElementById("visible-count").textContent = (visible.length - unresolved) + " 部 · 本地 " + local +
    " · LTX " + ltx + (unresolved ? " · " + unresolved + " 条番号待核对" : "");
  document.getElementById("empty").hidden = visible.length > 0;
  showSelection();
}

for (const filter of filters) {
  filter.addEventListener("click", () => {
    localFilter.value = filter.dataset.filter;
    applyFilters();
  });
}
localFilter.addEventListener("change", applyFilters);
releaseFilter?.addEventListener("change", () => {
  filterReleases();
  applyFilters();
});
search.addEventListener("input", applyFilters);

async function copyText(value, button) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.className = "copy-fallback";
    field.value = value;
    field.readOnly = true;
    document.body.append(field);
    field.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
      button.focus();
    }
  }
}

async function copyMagnets(magnets, button) {
  const value = magnets.join("\\n");
  const copied = await copyText(value, button);
  if (!copied) {
    const dialog = document.getElementById("copy-dialog");
    const field = document.getElementById("manual-copy");
    field.value = value;
    if (!dialog.open) dialog.showModal();
    field.focus();
    field.select();
  }
  showFeedback(copied ? "已复制 " + magnets.length + " 条磁力" : "");
}

document.getElementById("works").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-magnet]");
  if (button) copyMagnets([button.dataset.magnet], button);
});
document.getElementById("works").addEventListener("change", (event) => {
  const work = workByNode.get(event.target.closest(".work"));
  if (work?.checkbox === event.target) changeWorkSelection(work, work.checkbox.checked);
  showSelection();
});
selectVisible?.addEventListener("click", () => {
  const visible = selectable.filter(({ node, checkbox }) => !node.hidden && !checkbox.disabled);
  const shouldSelect = visible.some(({ checkbox }) => !checkbox.checked);
  for (const work of visible) changeWorkSelection(work, shouldSelect);
  showSelection();
});
clearSelection?.addEventListener("click", () => {
  for (const work of selectable) changeWorkSelection(work, false);
  showSelection();
});
copySelection?.addEventListener("click", () => {
  const magnets = selectedMagnets();
  if (magnets.length) copyMagnets(magnets, copySelection);
});
filterReleases();
applyFilters();
`;
