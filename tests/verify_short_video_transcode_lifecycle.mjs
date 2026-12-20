import assert from "node:assert/strict";
import { createShortVideoTranscodeStatusView } from "../public/modules/short-videos/transcode-status-view.js";

// Real status-view factory, native event targets, controlled DOM/requests and
// timers. No service, FFmpeg, database, media or real cache cleanup is used.
class Hub extends EventTarget {
  constructor() { super(); this.handlers = new Map(); }
  addEventListener(name, callback, options) {
    super.addEventListener(name, callback, options);
    const handlers = this.handlers.get(name) || new Set(); handlers.add(callback); this.handlers.set(name, handlers);
  }
  removeEventListener(name, callback, options) {
    super.removeEventListener(name, callback, options); this.handlers.get(name)?.delete(callback);
  }
  listenerCount() { return [...this.handlers.values()].reduce((sum, handlers) => sum + handlers.size, 0); }
}
class Element extends Hub {
  constructor(tag, metrics) {
    super(); this.tagName = tag.toUpperCase(); this.metrics = metrics; this.children = []; this.parentElement = null;
    this.className = ""; this.ownText = ""; this.attributes = new Map(); this.style = {}; this.dataset = {};
    this.classList = { contains: name => this.className.split(/\s+/).includes(name), toggle: (name, active) => {
      metrics.writes++; const names = new Set(this.className.split(/\s+/).filter(Boolean));
      active ??= !names.has(name); if (active) names.add(name); else names.delete(name); this.className = [...names].join(" ");
    } };
  }
  get isConnected() { return this.connected || Boolean(this.parentElement?.isConnected); }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(""); }
  set textContent(value) { this.metrics.writes++; this.children.forEach(child => { child.parentElement = null; }); this.children = []; this.ownText = String(value); }
  setAttribute(name, value) { this.metrics.writes++; this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node); this.metrics.writes++; } }
  prepend(...nodes) { for (const node of [...nodes].reverse()) { node.remove(); node.parentElement = this; this.children.unshift(node); this.metrics.writes++; } }
  replaceChildren(...nodes) { this.children.slice().forEach(child => child.remove()); this.ownText = ""; this.append(...nodes); }
  remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; this.metrics.writes++; } }
  replaceWith(next) {
    const parent = this.parentElement; if (!parent) return; const index = parent.children.indexOf(this);
    next.remove(); parent.children[index] = next; next.parentElement = parent; this.parentElement = null; this.metrics.writes++;
  }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  querySelectorAll(selector) {
    const matches = node => selector.startsWith(".") ? node.classList.contains(selector.slice(1))
      : selector === "details[open]" ? node.tagName === "DETAILS" && node.open
        : node.tagName.toLowerCase() === selector;
    return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  click() { if (!this.disabled) this.dispatchEvent(new Event("click")); }
}
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function settle() { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); }
const status = (title = "current", pausedByUser = false, jobs = true) => ({ smooth: { pausedByUser, concurrency: 1,
  activeJobs: jobs ? [{ id: title, title, source: { path: "fixture-source" }, target: { path: "fixture-target" } }] : [], pipeline: {} } });
function fixture({ abortReads = false } = {}) {
  const metrics = { writes: 0, created: 0 }, requests = [], intervals = new Map(), timers = new Map(), alerts = [], copies = [];
  const doc = new Hub(), win = new Hub(); let timerSequence = 0, selection = null;
  doc.createElement = tag => { metrics.created++; return new Element(tag, metrics); }; doc.hidden = false;
  doc.body = doc.createElement("body"); doc.body.connected = true;
  win.setInterval = callback => { const id = timerSequence++; intervals.set(id, callback); return id; };
  win.clearInterval = id => intervals.delete(id);
  win.setTimeout = callback => { const id = timerSequence++; timers.set(id, callback); return id; };
  win.clearTimeout = id => timers.delete(id);
  win.getSelection = () => selection; win.confirm = () => true; win.alert = message => alerts.push(message);
  globalThis.document = doc; globalThis.window = win;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: text => {
    const request = { ...deferred(), text }; copies.push(request); return request.promise;
  } } } });
  const container = doc.createElement("main"); doc.body.append(container);
  const view = createShortVideoTranscodeStatusView({ api: (path, options) => {
    const request = { ...deferred(), path, options }; requests.push(request);
    if (abortReads && options?.signal) options.signal.addEventListener("abort", () => request.reject(Object.assign(new Error("read aborted"), { name: "AbortError" })), { once: true });
    return request.promise;
  }, formatBytes: String });
  let root = null;
  const mount = () => root = view.mount(container);
  const snapshot = () => ({ writes: metrics.writes, created: metrics.created, requests: requests.length, alerts: [...alerts],
    copies: copies.length, timers: timers.size, intervals: intervals.size, text: root?.textContent });
  return { view, doc, win, requests, intervals, timers, copies, alerts, container, mount, snapshot,
    current: () => root, tick: () => { for (const callback of [...intervals.values()]) callback(); },
    close() { view.stopPolling(); },
    select(node) { selection = node ? { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ commonAncestorContainer: node }) } : null; doc.dispatchEvent(new Event("selectionchange")); },
    pointerDown() { const event = new Event("pointerdown"); Object.defineProperty(event, "target", { value: root.querySelector(".short-video-transcode-content") }); root.dispatchEvent(event); },
    hidden(value) { doc.hidden = value; doc.dispatchEvent(new Event("visibilitychange")); }
  };
}

let groups = 0;
for (const operation of ["control", "cleanup"]) {
  for (const completion of ["resolve", "reject"]) {
    const f = fixture(); f.mount(); f.requests[0].resolve(status("initial", false, false)); await settle();
    f.current().querySelector(operation === "control" ? ".short-video-transcode-run-control" : ".short-video-transcode-cache-clear").click();
    assert.equal(f.requests[1].options.method, "POST"); f.close(); f.mount();
    assert.equal(f.requests[1].options.signal, undefined, "stop must not cancel an already-submitted server mutation");
    f.requests[2].resolve(status("new-view", true, false)); await settle(); const before = f.snapshot();
    f.requests[1][completion](completion === "resolve" ? { status: status("obsolete-mutation"), removed: { removedCount: 2, removedBytes: 123 } } : new Error("obsolete mutation failed"));
    await settle(); assert.deepEqual(f.snapshot(), before, "a submitted server mutation may complete but its retired UI cannot render, alert or reset the new mount's busy state");
    f.close(); groups++;
  }
}
{
  const f = fixture(); f.mount(); f.requests[0].resolve(status("initial", false, false)); await settle();
  const oldCleanup = f.current().querySelector(".short-video-transcode-cache-clear"), oldControl = f.current().querySelector(".short-video-transcode-run-control");
  f.close(); oldCleanup.click(); oldControl.click(); assert.equal(f.requests.length, 1, "disposed controls cannot submit new operations"); groups++;
}
for (const outcome of ["conflict", "no-receipt", "network"]) {
  const f = fixture(); f.mount(); f.requests[0].resolve(status("initial", false, false)); await settle();
  const cleanup = () => f.current().querySelector(".short-video-transcode-cache-clear");
  const error = () => f.current().querySelector(".short-video-transcode-cleanup-error");
  cleanup().click();
  const failure = "请先停止转码并等待任务退出，再清除转码缓存";
  if (outcome === "conflict") f.requests[1].reject(Object.assign(new Error(failure), { statusCode: 409 }));
  else if (outcome === "no-receipt") f.requests[1].resolve({});
  else f.requests[1].reject(new TypeError("synthetic network failure"));
  await settle();
  const notice = error();
  assert(notice, `${outcome}: cleanup must expose a persistent failure or unconfirmed receipt`);
  assert.match(notice.textContent, outcome === "conflict" ? /请先停止转码/ : /清除结果未确认/);
  assert.equal(notice.getAttribute("role"), "alert");
  assert.deepEqual(f.alerts, [], "an unconfirmed cleanup must never claim a file count");
  assert.equal(cleanup().disabled, false);

  f.tick();
  assert.equal(f.requests[2].path, "/api/short-videos/playback-cache-status");
  f.requests[2].reject(new Error("状态读取失败")); await settle();
  assert.equal(error(), notice, "a failed poll must preserve the original cleanup feedback");
  f.current().querySelector(".short-video-transcode-refresh").click();
  assert.equal(f.requests[3].path, "/api/short-videos/playback-cache-status");
  f.requests[3].resolve(status("fresh", true, false)); await settle();
  assert.equal(error(), notice, "a successful status read must not pretend to confirm cleanup");
  assert(f.current().textContent.includes("后台转码已手动停止"));
  assert.equal(f.requests.filter(request => request.options?.method === "POST").length, 1, "refreshing must never replay cleanup");

  cleanup().click();
  f.requests[4].resolve({ ok: true, removed: { removedCount: 0, removedBytes: 0 }, status: status("after-cleanup", true, false) });
  await settle();
  assert.equal(error(), null, "a new confirmed cleanup clears the earlier failure");
  assert.deepEqual(f.alerts, ["已清除 0 个转码缓存，释放 0。"], "a verified zero count is a valid receipt");
  f.close(); groups++;
}
console.log(`short-video-transcode-lifecycle: ${groups} mutation and cleanup receipt checks passed`);
