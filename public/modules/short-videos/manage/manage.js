import { createApiClient } from "../../../js/api.js";
import { createIcon } from "../icons.js";
import { routeUrl } from "../router.js";
import { announceCatalogImport } from "../catalog-updates.js";
import { createDownloadIntake } from "./intake.js";

const api = createApiClient();
const find = selector => document.querySelector(selector);
const buttons = [...document.querySelectorAll("[data-status]")];
const num = value => Number(value || 0).toLocaleString("zh-CN");
const clock = (value, options = {}) => new Date(value).toLocaleString("zh-CN", {
  hour: "2-digit", minute: "2-digit", hour12: false, ...options
});
const stamp = date => date ? clock(date, { month: "2-digit", day: "2-digit" }) : "—";
const labels = { pending: "待下载", downloading: "下载中", downloaded: "已下载", failed: "下载失败", unknown: "未知" };
const tones = { pending: "wait", downloading: "busy", downloaded: "good", failed: "bad" };
const kinds = { article: "文章", gallery: "图文", video: "视频" };
const query = find("#query");
const rows = find("#rows");
const results = find("#results");
const workspace = find("#workspace");
const restricted = find("#restricted");
const servicesToggle = find("#services-toggle");
let authorized = false;
let closed = false;
let statusRead = null;
let pageRead = null;
let syncing = false;
let runtime = null;
let current = { q: "", status: "", cursor: "", previous: [] };
let accepted = null;
let displayed = null;
let lastFullRead = 0;
let observedImport;
let timer = null;
const retrying = new Set();
const playbackUrl = id => routeUrl({ view: "shortVideos", shortVideoId: id, shortVideoSource: "all" },
  { initialParams: new URLSearchParams(), hash: "" });

function node(tag, content, className = "") {
  const el = document.createElement(tag);
  el.textContent = content;
  if (className) el.className = className;
  return el;
}

function notify(message, error = false) {
  const box = find("#message");
  delete box.dataset.source;
  box.textContent = message;
  box.classList.toggle("error", error);
  box.hidden = !message;
}

function deny(message) {
  authorized = false;
  closed = true;
  pause();
  rows.replaceChildren();
  for (const button of buttons) button.querySelector("strong").textContent = "—";
  intake.close();
  notify("");
  find("#add").disabled = find("#refresh").disabled = true;
  workspace.hidden = true;
  restricted.hidden = false;
  restricted.querySelector("p").textContent = message;
}

async function request(path, { body, signal } = {}) {
  const timeout = AbortSignal.timeout(path === "sync" ? 130000 : path === "submit" ? 30000 : 20000);
  try {
    return await api(`/api/short-videos/manage/${path}`, {
      method: body ? "POST" : "GET", body, cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
  } catch (error) {
    if ([401, 403].includes(error.status)) deny("需要在本机或局域网使用管理员账号。");
    if (error.status === 404 && path === "status") deny("当前主服务尚未加载下载管理接口，请更新并重启主服务。");
    if (timeout.aborted || error instanceof TypeError) {
      throw new Error(body && path !== "inspect" ? "未收到回执，请先刷新核对状态。" : "连接超时或服务不可用，请稍后刷新。");
    }
    throw error;
  }
}

const intake = createDownloadIntake({
  request, notify, refresh, playbackUrl, isAllowed: () => authorized && !closed,
  showWork: id => { query.value = id; filter("", id); }
});

function badge(selector, content, tone = "") {
  const el = find(selector);
  el.className = `badge ${tone}`;
  el.textContent = content;
}

function updateTransfers() {
  const items = new Map((runtime?.manager?.transfers || []).map(item => [String(item.linkId), item]));
  for (const progress of rows.querySelectorAll("progress")) {
    const item = items.get(progress.dataset.id);
    progress.hidden = !item?.size;
    const label = progress.parentElement.querySelector(".badge");
    label.textContent = labels.downloading;
    if (item?.size) {
      progress.max = item.size;
      progress.value = item.received;
      label.textContent += ` ${Math.min(100, Math.floor(item.received * 100 / item.size))}%`;
    }
  }
}

function displayStatus({ manager, sync, followSync }) {
  badge("#online", manager.online ? "在线" : "离线", manager.online ? "good" : "bad");
  const queued = manager.queued ? ` · 排队 ${num(manager.queued)}` : "";
  find("#collect").textContent = !manager.online ? "—" : (manager.collecting ? "采集中" : "空闲") + queued;
  find("#download").textContent = !manager.online ? "—" : manager.protected ? "保护暂停"
    : manager.inflight ? `${num(manager.inflight)} 项进行中`
      : manager.downloading ? manager.watching ? "监听中" : "运行中" : "未运行";
  const speed = manager.bytesPerSecond;
  find("#speed").textContent = !manager.online ? "—"
    : speed >= 1048576 ? `${(speed / 1048576).toFixed(1)} MB/s` : `${Math.round(speed / 1024)} KB/s`;
  const note = find("#manager-note");
  note.textContent = !manager.online ? "未连接到下载器，本地观看不受影响。"
    : manager.protected ? `已暂停自动下载，约 ${Math.ceil(manager.retryAfter / 60)} 分钟后再试。`
      : !manager.downloading ? "下载器未开始工作。新任务会保留在队列里，请在采集管理中启动下载。" : "";
  if (followSync?.pending) {
    note.textContent += `有 ${num(followSync.pending)} 个作者的关注状态待同步。`
      + (followSync.upgradeRequired ? "请升级下载器，升级后将自动重试。" : "系统会自动重试。");
  }
  if (followSync?.attention) {
    note.textContent += `有 ${num(followSync.attention)} 个关注状态未被接受，请检查下载器配置后重新提交。`;
  }
  note.hidden = !note.textContent;
  const last = sync.lastRun;
  if (observedImport !== undefined && sync.lastImportAt && sync.lastImportAt !== observedImport) {
    announceCatalogImport();
  }
  observedImport = sync.lastImportAt || "";
  const trouble = { error: "上次同步未完成，请检查下载服务。", upgrade: "请先升级下载器再同步。", missing: "未找到下载数据库。" }[last?.state];
  badge("#sync-state", sync.running ? "同步中" : !sync.configured ? "未配置" : trouble ? "需检查" : "空闲",
    sync.running ? "busy" : trouble ? "bad" : "");
  find("#services-summary").textContent = `下载器${find("#online").textContent} · 入库${find("#sync-state").textContent}`;
  find("#interval").textContent = sync.intervalMs ? `每 ${num(sync.intervalMs / 60000)} 分钟` : "未开启";
  find("#last").textContent = last ? stamp(last.at) : "本次启动后暂无";
  find("#sync-note").textContent = trouble || (last
    ? `上次新增 ${num(last.imported)} 条，更新 ${num(last.updated)} 条。${last.hasMore ? "还有后续批次。" : ""}`
    : "下载完成后，同步到本地库即可播放。");
  find("#sync").disabled = !sync.configured || sync.running || syncing;
  find("#freshness").textContent = `状态更新于 ${clock(Date.now(), { second: "2-digit" })}`;
  updateTransfers();
}

async function loadStatus() {
  if (statusRead || closed) return;
  const controller = statusRead = new AbortController();
  try {
    const result = await request("status", { signal: controller.signal });
    if (statusRead !== controller || closed) return;
    runtime = result;
    displayStatus(runtime);
    if (!authorized) {
      authorized = true;
      workspace.hidden = false;
      if (find("#message").dataset.source === "status") notify("");
      find("#add").disabled = false;
      if (location.hash === "#add") intake.open();
    }
  } catch (error) {
    if (statusRead !== controller || closed) return;
    find("#freshness").textContent = "状态更新失败";
    runtime = null;
    updateTransfers();
    for (const id of ["collect", "download", "speed", "interval", "last"]) find(`#${id}`).textContent = "—";
    find("#sync-note").textContent = "";
    badge("#online", "未知", "bad");
    badge("#sync-state", "未知", "bad");
    find("#services-summary").textContent = "状态更新失败";
    find("#sync").disabled = true;
    find("#manager-note").textContent = error.message;
    find("#manager-note").hidden = false;
    if (!authorized) {
      notify(error.message, true);
      find("#message").dataset.source = "status";
    }
  } finally {
    if (statusRead === controller) statusRead = null;
  }
}

function renderRow(item) {
  const tr = document.createElement("tr");
  const work = tr.insertCell();
  const title = node("strong", item.title || item.workId || "未命名作品", "title");
  title.title = title.textContent;
  const details = [item.author, kinds[item.kind], item.workId, item.upgrade ? "画质升级" : ""].filter(Boolean).join(" · ");
  const subline = node("small", details);
  subline.title = details;
  work.append(title, subline);
  const status = tr.insertCell();
  status.append(node("span", labels[item.status], `badge ${tones[item.status] || ""}`));
  status.append(node("small", item.status === "failed"
    ? `${item.reason} · ${num(item.attempts)} 次` : stamp(item.updatedAt)));
  if (item.status === "downloading") {
    const progress = document.createElement("progress");
    progress.setAttribute("aria-label", "下载进度");
    progress.dataset.id = item.id;
    progress.hidden = true;
    status.append(progress);
  }
  tr.insertCell().textContent = item.kind === "article" ? "文章归档" : item.localId ? "已入库"
    : item.status === "downloaded" ? "未入库" : "—";
  const action = tr.insertCell();
  if (item.status === "failed" && item.id) {
    const button = node("button", retrying.has(item.id) ? "提交中" : "重试");
    button.dataset.retry = item.id;
    button.disabled = retrying.has(item.id);
    button.title = "仅将这一条失败记录重新加入下载队列";
    button.setAttribute("aria-label", `重试 ${item.title || item.workId}`);
    button.addEventListener("click", () => retry(item, button));
    action.append(button);
  }
  if (item.localId) {
    const link = node("a", "播放", "action");
    link.href = playbackUrl(item.localId);
    link.target = "_blank";
    link.rel = "noopener";
    link.setAttribute("aria-label", `播放 ${item.title || item.workId}`);
    action.append(link);
  }
  if (!action.children.length) action.textContent = "—";
  return tr;
}

function controls() {
  const busy = Boolean(pageRead);
  results.setAttribute("aria-busy", String(busy));
  find("#prev").disabled = busy || !current.previous.length;
  find("#next").disabled = busy || !accepted?.nextCursor;
  find("#refresh").disabled = busy || closed;
  for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.status === current.status));
}

function renderPage(data, page) {
  current = page;
  accepted = data;
  lastFullRead = Date.now();
  if (data.summary) for (const button of buttons) {
    button.querySelector("strong").textContent = num(data.summary[button.dataset.status || "all"]);
  }
  const context = find("#filter-summary");
  context.textContent = page.q ? `“${page.q}” 的匹配记录，以上数量随搜索变化。` : "每条记录对应一个下载任务，同一作品可能有多个来源。";
  if (page.q) {
    const clear = node("button", "清除搜索");
    clear.addEventListener("click", () => { query.value = ""; filter(page.status, ""); });
    context.append(clear);
  }
  const fingerprint = JSON.stringify(data.links);
  if (displayed !== fingerprint) {
    rows.replaceChildren(...data.links.map(renderRow));
    displayed = fingerprint;
  }
  find("table").hidden = !data.links.length;
  find("#empty").hidden = Boolean(data.links.length);
  find("#empty").textContent = page.q ? "没有匹配的下载记录" : "暂无此类下载记录";
  find("#page").textContent = `第 ${page.previous.length + 1} 页 · ${num(data.total)} 条`;
  updateTransfers();
}

async function loadPage(page = current, { auto = false, scroll = false } = {}) {
  if (closed || (auto && (pageRead || retrying.size || current.cursor || query.value.trim() !== current.q
    || results.contains(document.activeElement) || find("#intake").open))) return;
  pageRead?.abort();
  const controller = pageRead = new AbortController();
  const params = new URLSearchParams({ status: page.status, q: page.q, cursor: page.cursor });
  controls();
  try {
    const data = await request(`links?${params}`, { signal: controller.signal });
    if (pageRead !== controller || closed) return;
    if (auto && results.contains(document.activeElement)) return;
    renderPage(data, page);
    if (scroll) find(".records").scrollIntoView({ block: "start" });
    if (find("#message").dataset.source === "list") {
      notify("");
    }
  } catch (error) {
    if (pageRead !== controller || closed) return;
    if (!accepted) find("#empty").textContent = "暂无可用的下载记录，请检查下载器后刷新。";
    notify(error.message + (accepted ? "，当前保留上次结果。" : ""), true);
    find("#message").dataset.source = "list";
  } finally {
    if (pageRead === controller) { pageRead = null; controls(); }
  }
}

function filter(status, q) {
  loadPage({ status, q, cursor: "", previous: [] });
}

async function retry(item, button) {
  if (closed || !authorized || retrying.has(item.id) || pageRead || !rows.contains(button)) return;
  retrying.add(item.id);
  button.disabled = true;
  button.textContent = "提交中";
  try {
    await request("retry", { body: { id: item.id } });
    if (closed) return;
    notify(`作品 ${item.workId} 已重新排队。`);
    if (button.isConnected && !pageRead) refresh();
  } catch (error) {
    if (!closed) notify(error.message, true);
  } finally {
    retrying.delete(item.id);
    for (const currentButton of rows.querySelectorAll(`[data-retry="${item.id}"]`)) {
      currentButton.disabled = false;
      currentButton.textContent = "重试";
    }
  }
}

async function syncNow() {
  if (closed || !authorized || syncing) return;
  syncing = true;
  find("#sync").disabled = true;
  notify("正在同步下载记录…");
  try {
    const result = await request("sync", { body: {} });
    if (result.imported) {
      observedImport = result.lastImportAt;
      announceCatalogImport();
    }
    if (!closed) notify(`本批同步新增 ${num(result.imported)} 条，更新 ${num(result.updated)} 条。${result.hasMore ? "正在处理后续批次。" : ""}`);
  } catch (error) {
    if (!closed) notify(error.message, true);
  } finally {
    syncing = false;
    if (!closed) refresh();
  }
}

function refresh() {
  statusRead?.abort();
  statusRead = null;
  loadStatus();
  loadPage();
}

function pause() {
  clearInterval(timer);
  timer = null;
  statusRead?.abort();
  pageRead?.abort();
  pageRead = statusRead = null;
  controls();
}

function resume() {
  if (document.hidden || closed || timer) return;
  loadStatus();
  if (!accepted || Date.now() - lastFullRead >= 30000) loadPage(current, { auto: Boolean(accepted) });
  timer = setInterval(() => {
    loadStatus();
    if (Date.now() - lastFullRead >= 30000) loadPage(current, { auto: true });
  }, 10000);
}

for (const placeholder of document.querySelectorAll("[data-icon]")) placeholder.replaceWith(createIcon(placeholder.dataset.icon));
if (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
  for (const link of document.querySelectorAll("[data-manager]")) {
    link.href = `http://127.0.0.1:8765/#${link.dataset.manager}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.append(createIcon("external"));
  }
  find("#external").hidden = false;
}
find("#refresh").addEventListener("click", refresh);
servicesToggle.addEventListener("click", () => {
  const expanded = find("#services").classList.toggle("is-open");
  servicesToggle.setAttribute("aria-expanded", String(expanded));
});
find("#sync").addEventListener("click", syncNow);
find("#add").addEventListener("click", intake.open);
find("#search").addEventListener("submit", event => {
  event.preventDefault();
  filter(current.status, query.value.trim());
});
for (const button of buttons) button.addEventListener("click", () => filter(button.dataset.status, query.value.trim()));
find("#prev").addEventListener("click", () => {
  if (!current.previous.length || pageRead) return;
  loadPage({ ...current, cursor: current.previous.at(-1), previous: current.previous.slice(0, -1) }, { scroll: true });
});
find("#next").addEventListener("click", () => {
  if (!accepted?.nextCursor || pageRead) return;
  loadPage({ ...current, cursor: accepted.nextCursor, previous: [...current.previous, current.cursor] }, { scroll: true });
});
document.addEventListener("visibilitychange", () => document.hidden ? pause() : resume());
window.addEventListener("pagehide", pause);
window.addEventListener("pageshow", resume);
window.addEventListener("fanhao:account-invalidated", () => deny("账号已切换，正在刷新。"));
resume();
