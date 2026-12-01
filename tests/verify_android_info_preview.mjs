import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createNavigationFixtureDocument } from "./fixtures/android-gallery-navigation-harness.mjs";
import { captureAccountOwner, isAccountOwnerCurrent, setAccountOwner } from "../android-client/www/js/account-owner.js";
import { createDetailSectionTitle } from "../android-client/www/js/detail-ui.js";
import { formatBytes, formatNumber } from "../android-client/www/js/format.js";
import { absoluteUrl } from "../android-client/www/js/image.js";
import { createWorkDetailDataService } from "../android-client/www/modules/fanhao/features/works/detail-data-service.js";
import { createWorkPageDataService } from "../android-client/www/modules/fanhao/features/works/page-data-service.js";

// Entire current factory with real account revision guards and detail helpers.
// DOM, frames and read completion are controlled; aborted reads deliberately
// settle late. No library, real account, filesystem data or device is accessed.
let source = fs.readFileSync(new URL("../android-client/www/js/info-preview.js", import.meta.url), "utf8");
if (process.argv.includes("--legacy-ownership")) {
  for (const [before, after] of [["if (!isCurrent()) return;", "if (false) return;"],
    ['if (!isCurrent() || error?.name === "AbortError") return;', 'if (error?.name === "AbortError") return;']]) {
    assert.equal(source.split(before).length, 2); source = source.replace(before, after);
  }
}
if (process.argv.includes("--legacy-panel-ownership")) {
  assert.equal(source.split("if (ownsPanel()) renderInfoPreview").length, 2);
  source = source.replace("if (ownsPanel()) renderInfoPreview", "if (true) renderInfoPreview");
}
if (process.argv.includes("--legacy-reveal")) {
  assert.equal(source.split("if (isCurrent()) mount.scrollIntoView").length, 2);
  source = source.replace("if (isCurrent()) mount.scrollIntoView", "if (true) mount.scrollIntoView");
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const flush = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {} } });
let sequence = 0, cases = 0;
function fixture() {
  const document = createNavigationFixtureDocument(), prototype = Object.getPrototypeOf(document.body);
  if (!Object.getOwnPropertyDescriptor(prototype, "isConnected")) Object.defineProperty(prototype, "isConnected", { get() { return this.ownerDocument.body.contains(this); } });
  const frames = [], reads = [], scrolls = [], listeners = new Map();
  const create = document.createElement;
  document.createElement = tag => { const node = create(tag); node.scrollIntoView = () => scrolls.push(node); return node; };
  const A = `https://info-${++sequence}-a.fixture.invalid`, B = `https://info-${sequence}-b.fixture.invalid`;
  let base = A;
  setAccountOwner(A, "guest", { force: true }); setAccountOwner(B, "guest", { force: true });
  const window = { requestAnimationFrame: callback => frames.push(callback),
    addEventListener(type, callback) { const values = listeners.get(type) || []; values.push(callback); listeners.set(type, values); } };
  const context = vm.createContext({ document, window, console, AbortController,
    captureAccountOwner, isAccountOwnerCurrent, createDetailSectionTitle, formatBytes, formatNumber,
    fetchJson(base, path, options) { const read = { base, path, options, ...deferred() }; reads.push(read); return read.promise; } });
  const savedDocument = globalThis.document; globalThis.document = document;
  const factory = vm.runInContext(`(function(){${source.replace(/^import[^\n]*\n/gm, "").replace(/^export /gm, "")}\nreturn createInfoPreviewSection;})()`, context)({ getActiveUrl: () => base });
  return { A, B, document, reads, scrolls, factory,
    panel(infos = [{ id: "A", name: "A.txt" }, { id: "B", name: "B.txt" }]) { const panel = factory.createFileInfoPanel({ infos }); document.body.append(panel); return panel; },
    emit(type) { for (const callback of listeners.get(type) || []) callback(); },
    switchSource() { base = B; }, switchAccount() { setAccountOwner(base, "guest", { force: true }); },
    frames() { while (frames.length) frames.shift()(); },
    cleanup() { globalThis.document = savedDocument; }
  };
}
async function run(name, task) {
  const f = fixture();
  try { await task(f); cases++; console.log(`PASS ${name}`); } finally { f.cleanup(); }
}
await run("current text, structured and inline previews retain their normal presentation", async f => {
  const panel = f.panel(), preview = panel.querySelector(".info-preview");
  panel.querySelectorAll("button")[0].click();
  assert.equal(f.reads[0].base, f.A); assert.equal(f.reads[0].options.accountScope.origin, f.A);
  f.reads[0].resolve({ name: "A.txt", content: "Synthetic A" }); await flush(); f.frames();
  assert.equal(preview.querySelector("pre").textContent, "Synthetic A");
  assert(f.scrolls.length > 0);
  preview.querySelector("button").click(); assert.equal(preview.children.length, 0);
  panel.querySelectorAll("button")[1].click();
  f.reads[1].resolve({ metadata: { fields: [{ label: "合成字段", value: "合成值" }] } }); await flush();
  assert.equal(preview.querySelector("dd").textContent, "合成值");
  preview.querySelector("button").click(); assert.equal(preview.children.length, 0);
  const inline = f.factory.createInlineInfoPanel({ infos: [{ id: "inline", name: "info.txt" }] });
  f.document.body.append(inline); f.reads[2].resolve({ content: "Synthetic inline" }); await flush();
  assert.equal(inline.querySelector("pre").textContent, "Synthetic inline"); assert.equal(inline.querySelectorAll("button").length, 0);
});
for (const failure of [false, true]) await run(`newer file survives older ${failure ? "failure" : "success"} even when cancellation is ignored`, async f => {
  const panel = f.panel(), buttons = panel.querySelectorAll("button"), preview = panel.querySelector(".info-preview");
  buttons[0].click(); buttons[1].click(); assert.equal(f.reads[0].options.signal.aborted, true);
  f.reads[1].resolve({ name: "B.txt", content: "Current B" }); await flush();
  if (failure) f.reads[0].reject(new Error("Stale A failure")); else f.reads[0].resolve({ content: "Stale A" });
  await flush(); assert.equal(preview.querySelector("pre").textContent, "Current B");
});
await run("different mounts read independently and stale close controls cannot collapse a newer preview", async f => {
  const first = f.panel(), second = f.panel();
  first.querySelector("button").click(); second.querySelector("button").click();
  assert.equal(f.reads[0].options.signal.aborted, false);
  f.reads[0].resolve({ content: "First mount" }); f.reads[1].resolve({ content: "Second mount" }); await flush();
  const preview = first.querySelector(".info-preview"), oldClose = preview.querySelector("button");
  first.querySelectorAll("button")[1].click(); oldClose.click();
  f.reads[2].resolve({ content: "Updated first" }); await flush(); oldClose.click();
  assert.equal(preview.querySelector("pre").textContent, "Updated first");
  assert.equal(second.querySelector("pre").textContent, "Second mount");
});
for (const boundary of ["source", "account", "detach", "navigation", "pagehide"]) await run(`${boundary} prevents late preview updates and scheduled scrolling`, async f => {
  const panel = f.panel(); panel.querySelector("button").click();
  const preview = panel.querySelector(".info-preview");
  if (boundary === "source") f.switchSource();
  if (boundary === "account") f.switchAccount();
  if (boundary === "detach") panel.remove();
  if (boundary === "navigation") f.emit("fanhaoViewWillRender");
  if (boundary === "pagehide") f.emit("pagehide");
  f.reads[0].resolve({ content: "Stale content" }); await flush(); f.frames();
  assert.equal(preview.querySelector("pre"), null); assert.equal(f.scrolls.length, 0);
  if (["navigation", "pagehide"].includes(boundary)) assert.equal(f.reads[0].options.signal.aborted, true);
  const before = f.reads.length; panel.querySelector("button").click();
  assert.equal(f.reads.length, before, "retired panel buttons must not start reads");
});
await run("current failures show an error and the same file can be retried", async f => {
  const panel = f.panel(), view = panel.querySelector("button"); view.click();
  f.reads[0].reject(new Error("Synthetic current failure")); await flush();
  assert.equal(panel.querySelector(".message-box").textContent, "Synthetic current failure");
  view.click(); f.reads[1].resolve({ content: "Retry succeeded" }); await flush();
  assert.equal(panel.querySelector("pre").textContent, "Retry succeeded");
});

const coverFactorySource = ["detail-cache.js", "preview-media.js"].map((file) => fs.readFileSync(
  new URL(`../android-client/www/modules/fanhao/features/works/${file}`, import.meta.url), "utf8"
).replace(/^import[^\n]*\n/gm, "").replace(/^export /gm, "")).join("\n");

async function runCover(name, task) {
  const document = createNavigationFixtureDocument();
  const A = `https://cover-${++sequence}-a.fixture.invalid`, B = `https://cover-${sequence}-b.fixture.invalid`;
  let base = A;
  let heldCache = null;
  const writes = [], cached = [], cacheReads = [], refreshes = [], messages = [];
  const controller = new AbortController();
  const isActive = () => !controller.signal.aborted;
  isActive.signal = controller.signal;
  const account = setAccountOwner(A, "account:fixtureA", { force: true });
  setAccountOwner(B, "account:fixtureB", { force: true });
  const request = (base, path, options) => {
    const write = { base, path, options, ...deferred() };
    writes.push(write);
    return write.promise;
  };
  const context = vm.createContext({ document, absoluteUrl, formatNumber, createDetailSectionTitle, captureAccountOwner, isAccountOwnerCurrent,
    putJson: (base, path, body) => request(base, path, { method: "PUT", body }), fetchJson: request,
    captureCachedJsonFence: (base, scope = captureAccountOwner(base)) => ({ base, account: scope }),
    readCachedJson: async (base, path) => {
      cacheReads.push({ base, path });
      return heldCache ? heldCache.promise : { payload: { person: { id: "person" } } };
    },
    writeCachedJson: async (base, path, payload, options) => cached.push({ base, path, payload, options }) });
  const original = globalThis.document;
  globalThis.document = document;
  try {
    const factory = vm.runInContext(`${coverFactorySource}\ncreateWorkPreviewMedia`, context)({
      getActiveUrl: () => base, detailErrorMessage: (error) => error.message,
      renderMessage: (message) => messages.push(message), renderWorkDetail: (id) => refreshes.push(id),
      refreshDetail: () => refreshes.push("current route")
    });
    const work = { id: "work", coverId: "default", manualCoverId: "", images: [{ id: "one" }, { id: "two" }] };
    const panel = factory.render(work, { isActive });
    document.body.append(panel);
    await task({ A, B, account, writes, cached, cacheReads, refreshes, messages, work, panel, isActive,
      buttons: panel.querySelectorAll(".work-preview-cover-action"),
      replaceWork(work) {
        document.body.replaceChildren();
        const panel = factory.render(work, { isActive });
        if (panel) document.body.append(panel);
        return { panel, work, buttons: panel?.querySelectorAll(".work-preview-cover-action") || [] };
      },
      holdCache() { heldCache = deferred(); return heldCache; },
      switchSource() { base = B; }, switchAccount() { setAccountOwner(A, "account:other"); }, leave() { controller.abort(); } });
    cases++;
    console.log(`PASS ${name}`);
  } finally { globalThis.document = original; }
}

const coverReceipt = { work: { id: "work", manualCoverId: "one" } };
for (const boundary of ["source", "route", "detach", "account"]) await runCover(`${boundary} retires late work cover updates`, async f => {
  f.buttons[0].click();
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].base, f.A);
  if (boundary === "source") f.switchSource();
  if (boundary === "route") f.leave();
  if (boundary === "detach") f.panel.remove();
  if (boundary === "account") f.switchAccount();
  f.writes[0].resolve(coverReceipt);
  await flush();
  assert.deepEqual(f.cached, [], "a retired cover operation cannot write into another view or server cache");
  assert.deepEqual(f.refreshes, []);
  assert.deepEqual(f.messages, []);
  assert.equal(f.work.manualCoverId, "");
  f.buttons[1].click();
  assert.equal(f.writes.length, 1, "a retired panel cannot start another cover change");
});

await runCover("navigation during the cover cache read prevents a late cache write or redraw", async f => {
  const cache = f.holdCache();
  f.buttons[0].click();
  f.writes[0].resolve(coverReceipt);
  await flush();
  assert.deepEqual(f.cacheReads, [{ base: f.A, path: "/api/works/work" }]);
  f.leave();
  cache.resolve({ payload: { person: { id: "person" } } });
  await flush();
  assert.deepEqual(f.cached, []);
  assert.deepEqual(f.refreshes, []);
  assert.equal(f.work.manualCoverId, "");
});

await runCover("a current failed cover change can retry, and its retired failure stays silent", async f => {
  f.buttons[0].click();
  f.writes[0].reject(new Error("试验写入失败"));
  await flush();
  assert.deepEqual(f.messages, ["试验写入失败"]);
  assert.deepEqual(f.buttons.map((button) => [button.disabled, button.textContent]), [[false, "设为封面"], [false, "设为封面"]]);
  f.buttons[1].click();
  assert.equal(f.writes[1].options.body.imageId, "two");
  f.leave();
  f.writes[1].reject(new Error("旧页面错误"));
  await flush();
  assert.deepEqual(f.messages, ["试验写入失败"]);
  assert.deepEqual(f.refreshes, []);
});

await runCover("reopening a work online reads a cover saved after leaving its old view", async f => {
  f.buttons[0].click();
  f.leave();
  f.writes[0].resolve(coverReceipt);
  await flush();
  assert.deepEqual(f.cached, []);

  const detailsReads = [], shownCached = [], fresh = deferred();
  const pageDataService = createWorkPageDataService({
    fetchJson(base, path) { detailsReads.push({ base, path }); return fresh.promise; },
    readCachedJson: async () => ({ payload: { work: f.work } }), writeCachedJson: async () => {}
  });
  const detail = createWorkDetailDataService({ getActiveUrl: () => f.A, pageDataService });
  const reopened = detail.load(f.work.id, { onCached: (data) => shownCached.push(data.work.manualCoverId) });
  await flush();
  assert.deepEqual(detailsReads, [{ base: f.A, path: "/api/works/work" }]);
  assert.deepEqual(shownCached, [""], "the existing cover remains available during offline/cache-first rendering");
  fresh.resolve(coverReceipt);
  const result = await reopened;
  assert.equal(result.data.work.manualCoverId, "one");
  assert.equal(result.unchanged, false, "the fresh cover causes the current route to redraw");
});

await runCover("current work cover updates its own cache and refreshes the current route", async f => {
  f.buttons[0].click();
  f.buttons[1].click();
  assert.equal(f.writes.length, 1, "two cover controls cannot issue overlapping writes");
  assert.equal(f.buttons[1].disabled, true);
  assert.deepEqual(f.writes[0].options.accountScope, f.account);
  f.writes[0].resolve(coverReceipt);
  await flush();
  assert.equal(f.work.manualCoverId, "one");
  assert.deepEqual(f.refreshes, ["current route"]);
  assert.deepEqual(f.messages, ["封面已更新。"]);
  assert.equal(f.cached[0].base, f.A);
  assert.equal(f.cached[0].payload.work.manualCoverId, "one");
  assert.equal(f.cached[0].payload.person.id, "person");
});

await runCover("fresh detail replaces the cache mount while a valid cover save remains pending", async f => {
  const fresh = deferred();
  const pageDataService = createWorkPageDataService({
    fetchJson: () => fresh.promise, readCachedJson: async () => ({ payload: { work: f.work } }), writeCachedJson: async () => {}
  });
  const detail = createWorkDetailDataService({ getActiveUrl: () => f.A, pageDataService });
  const details = detail.load(f.work.id, { isActive: f.isActive, onCached: ({ work }) => assert.equal(work, f.work) });
  await flush();
  f.buttons[0].click();
  fresh.resolve({ work: { ...f.work, title: "在线详情标题" } });
  const result = await details;
  assert.equal(result.unchanged, false);
  const updated = f.replaceWork(result.data.work);
  assert.equal(f.panel.isConnected, false);
  const pendingControls = updated.buttons.map((button) => [button.disabled, button.textContent]);
  updated.buttons[1].click();
  f.buttons[1].click();
  f.writes[0].resolve({ work: { ...coverReceipt.work, title: "早期封面回执标题" } });
  await flush();
  assert.equal(updated.work.manualCoverId, "one", "a same-route redraw cannot discard a successful cover receipt");
  assert.equal(updated.work.title, "在线详情标题");
  assert.deepEqual(pendingControls, [[true, "设置中"], [true, "设为封面"]]);
  assert.equal(f.writes.length, 1, "both the retired and replacement controls share one pending change");
  assert.deepEqual(f.refreshes, ["current route"]);
  assert.equal(f.cached[0].payload.work.manualCoverId, "one");
  assert.equal(f.cached[0].payload.work.title, "在线详情标题");
});

await runCover("a failed save restores cover controls on the same-route replacement mount", async f => {
  f.buttons[0].click();
  const updated = f.replaceWork({ ...f.work });
  f.writes[0].reject(new Error("同页失败，可重试"));
  await flush();
  assert.deepEqual(f.messages, ["同页失败，可重试"]);
  assert.deepEqual(updated.buttons.map((button) => [button.disabled, button.textContent]), [[false, "设为封面"], [false, "设为封面"]]);
  updated.buttons[1].click();
  assert.equal(f.writes[1].options.body.imageId, "two");
  updated.panel.remove();
  f.writes[1].resolve({ work: { id: "work", manualCoverId: "two" } });
  await flush();
  assert.deepEqual(f.cached, [], "a last mount detached without a replacement still retires its receipt");
  assert.deepEqual(f.refreshes, []);
});

console.log(`Android info preview: ${cases} cases PASS`);
if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage); else delete globalThis.localStorage;
