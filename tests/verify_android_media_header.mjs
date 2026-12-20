import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { appFunction, channelAccountBoundary, createGalleryHarness, createNavigationFixtureDocument } from "./fixtures/android-gallery-navigation-harness.mjs";
import { captureMediaTrail, mediaBackTarget } from "../android-client/www/js/media-navigation-state.js";
import { formatBytes, formatDate, formatNumber, formatTime } from "../android-client/www/js/format.js";
import { absoluteUrl } from "../android-client/www/js/image.js";

const read = name => fs.readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const sources = {
  app: read("android-client/www/app.js"), navigation: read("android-client/www/js/module-navigation.js"),
  registry: read("android-client/www/js/android-module-registry.js"), media: read("android-client/www/modules/media/android-module.js"),
  channel: read("android-client/www/platform/content-index/channel-views.js"), index: read("android-client/www/index.html"),
};
const strip = source => source.replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "");
const plain = value => JSON.parse(JSON.stringify(value));
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

function harness(input = sources, { mode = "movie", cached = null, limit = 40 } = {}) {
  const document = createNavigationFixtureDocument(), proto = Object.getPrototypeOf(document.body);
  if (!Object.getOwnPropertyDescriptor(proto, "childElementCount")) Object.defineProperty(proto, "childElementCount", { get() { return this.children.length; } });
  const els = Object.fromEntries(["viewContent", "viewTitle", "viewMeta", "viewKicker", "contentPanel", "moduleChrome"].map(key => [key, document.createElement("div")]));
  document.body.append(...Object.values(els));
  const calls = { openSearch: 0, navigation: [], network: [] };
  const queued = [];
  const c = vm.createContext({ ...channelAccountBoundary, document, console, URL, URLSearchParams, AbortController, formatBytes, formatDate, formatNumber, formatTime, absoluteUrl,
    captureMediaTrail, mediaBackTarget, cacheAgeText: () => "合成缓存时间", window: { history: { back() {} } },
    isChannelFavorite: () => false, toggleChannelFavorite: () => ({ favorite: true, items: [] }),
    photoCatalogCollections: items => items, loadPreviewImage() {}, enhanceAutoLoadMore: button => button,
    fetchJson: async (...args) => {
      if (args[1].startsWith("/api/gallery-media/continue-watching?")) return { items: [] };
      calls.network.push(args);
      if (queued.length) { const value = queued.shift(); if (value instanceof Error) throw value; return await value; }
      throw new Error("合成电脑端暂时不可读");
    },
    readCachedJson: async () => cached, writeCachedJson: async () => {},
    els, currentView: "channel", currentViewParams: { mode }
  });
  vm.runInContext(strip(input.channel), c, { filename: "actual-channel-views.js" });
  vm.runInContext(appFunction(input.registry, "createRegistry") + "\n" + appFunction(input.app, "syncModuleChrome"), c);
  const host = {
    els, normalizeChannelMode: c.normalizeChannelMode, getActiveUrl: () => "https://synthetic.invalid",
    limits: { getChannel: () => limit, increaseChannel: value => { limit += value; } }, recent: { record() {} }, favorites: { onChannelFavoriteChange() {} },
    navigation: { currentView: () => c.currentView, currentParams: () => c.currentViewParams, returnToStackView: () => false,
      showView: (...args) => calls.navigation.push(plain(args)), goBack() {}, openInLibrary() {} },
    ui: { setActiveBottom() {}, scrollToTop() {}, renderCurrentView() {}, renderCurrentViewPreservingScroll() {},
      refreshChrome: () => c.syncModuleChrome(), openSearch: () => { calls.openSearch++; } },
    contentIndex: { updateChannelQuery() {}, updateChannelParams() {}, updateSearch() {} }
  };
  const factory = vm.runInContext(`(function(){\n${strip(input.media)}\nreturn createAndroidModule;\n})()`, c);
  const module = factory({ host });
  c.androidModuleRegistry = c.createRegistry([{ ...module, id: "media" }]);
  return { els, module, calls,
    queue: value => queued.push(value), cache: value => { cached = value; }, setLimit: value => { limit = value; },
    search: () => els.viewMeta.querySelector("button")
  };
}
const tests = [];
const test = (name, run) => tests.push({ name, run });
test("movie: pending append, error retry and cached tail", async input => {
  const count = 500;
  const h = harness(input, { limit: count });
  const payload = (size, offset = 0) => ({ mode: "movie", sort: "updated", facets: {}, total: 5000, offset, limit: size,
    nextOffset: offset + size, listRevision: "private-stable", scannedAt: "private-scan",
    items: Array.from({ length: size }, (_, i) => ({ id: `private-${offset + i}`, type: "movie", mediaKind: "movie", title: `Synthetic ${offset + i}`, size: 10000 })) });
  const render = () => h.module.api.channelViews.renderChannel({ mode: "movie" }, () => true);
  h.queue(payload(count)); await render(); assert.equal(h.els.viewContent.querySelectorAll(".channel-card").length, count, h.els.viewContent.textContent.slice(0, 600));
  const pending = deferred(); h.setLimit(count + 48); h.queue(pending.promise);
  const task = render(); await tick();
  assert.equal(h.els.viewContent.querySelectorAll(".channel-card").length, count);
  pending.resolve(payload(48, count)); await task;
  assert.equal(h.els.viewContent.querySelectorAll(".channel-card").length, count + 48);
  h.setLimit(count + 96); h.queue(new Error("Private failed tail")); await render();
  h.queue(payload(48, count + 48)); await render();
  assert.equal(h.els.viewContent.querySelectorAll(".channel-card").length, count + 96);
  h.setLimit(count + 144); h.cache({ updatedAt: "private", payload: payload(48, count + 96) });
  h.queue(new Error("Private cached-tail offline")); await render();
  assert.equal(h.els.viewContent.querySelectorAll(".channel-card").length, count + 144);
});
test("actual bottom menu retains photo manga movie tv anime destinations and selection", input => {
  const h = createGalleryHarness(input, { initialView: "channel", initialParams: { mode: "movie" } });
  h.context.openGalleryModePicker();
  assert.deepEqual(h.choices().map(node => node.dataset.galleryModeChoice), ["photo", "manga", "movie", "tv", "anime"]);
  for (const mode of ["tv", "anime"]) {
    h.context.openGalleryModePicker(); h.choices().find(node => node.dataset.galleryModeChoice === mode).click();
    assert.equal(h.route().view, "channel"); assert.equal(h.route().params.mode, mode); assert.equal(h.button().dataset.galleryModeCurrent, mode);
  }
});
for (const mode of ["movie", "tv", "anime", "media"]) test(`${mode}: actual loading and failed list retain functional inline search`, async input => {
  const h = harness(input, { mode });
  const render = h.module.api.channelViews.renderChannel({ mode }, () => true);
  assert(h.search(), "Search remains available before network settles"); h.search().click(); assert.equal(h.calls.openSearch, 1);
  await render;
  assert.equal(h.calls.network.length, 1);
  assert(h.search(), "Search remains available after a failed list read"); h.search().click(); assert.equal(h.calls.openSearch, 2);
});
for (const mode of ["movie", "tv", "anime", "media"]) test(`${mode}: actual cached list offline transition retains functional inline search`, async input => {
  const cached = { updatedAt: "2026-08-01T00:00:00Z", payload: { mode: mode === "anime" ? "media" : mode, ...(mode === "anime" ? { mediaKind: "anime" } : {}), total: 0, items: [], facets: {}, offset: 0 } };
  const h = harness(input, { mode, cached }); await h.module.api.channelViews.renderChannel({ mode }, () => true);
  assert.equal(h.calls.network.length, 1);
  assert(h.search(), "Offline cache status must not erase relocated search"); h.search().click(); assert.equal(h.calls.openSearch, 1);
});

let passed = 0, failed = 0;
for (const item of tests) {
  try { await item.run(sources); passed++; console.log(`PASS ${item.name}`); }
  catch (error) { failed++; console.error(`FAIL ${item.name}\n${error.stack}`); }
}
console.log(`Media header: ${passed}/${tests.length} scenarios passed.`);
process.exitCode = failed ? 1 : 0;
