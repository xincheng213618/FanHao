import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { appFunction, createGalleryHarness } from "./fixtures/android-gallery-navigation-harness.mjs";

// No browser/network/device/storage access. The complete production media
// adapter, registry and pure trail module run with real extracted shell routing,
// hash/last-view/back functions and the shared renderer's actual return button.
// DOM, history, scroll scheduling and content rendering are observable doubles.
const read = name => fs.readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const sources = {
  app: read("android-client/www/app.js"), navigation: read("android-client/www/js/module-navigation.js"),
  registry: read("android-client/www/js/android-module-registry.js"), media: read("android-client/www/modules/media/android-module.js"),
  index: read("android-client/www/index.html"), helper: read("android-client/www/js/media-navigation-state.js"),
  channel: read("android-client/www/platform/content-index/channel-views.js")
};
const plain = value => JSON.parse(JSON.stringify(value));
const tests = [];
const test = (name, run) => tests.push({ name, run });

function harness(input = sources, { storage = new Map(), hash = "" } = {}) {
  const h = createGalleryHarness(input, { storage }), c = h.context;
  Object.assign(c, vm.runInContext(`(function(){${input.helper.replace(/^export /gm, "")}\nreturn {normalizeMediaTrail,captureMediaTrail,mediaBackTarget};})()`, c));
  let scroll = 0;
  h.observations.restores = []; h.observations.browserBacks = 0; h.observations.searchCloses = 0;
  Object.assign(c, {
    HISTORY_MARKER: "fixture.media-history", mediaViewer: { close: () => false },
    currentScrollY: () => scroll,
    queueScrollRestore: value => h.observations.restores.push(value),
    settleAppConfirmation: () => { c.els.appConfirmOverlay.hidden = true; },
    closeSettings: () => { c.els.settingsOverlay.hidden = true; },
    closeSearchSurface: () => { c.searchSurfaceExpanded = false; h.observations.searchCloses++; }
  });
  c.window.location = { hash };
  c.window.history = {
    state: null, length: 1,
    replaceState(value, title, url) { this.state = plain(value); c.window.location.hash = url; },
    pushState(value, title, url) { this.length++; this.replaceState(value, title, url); },
    back() { h.observations.browserBacks++; }
  };
  c.els.appConfirmOverlay = { hidden: true }; c.els.viewBack = h.document.createElement("button");
  const names = ["goBack", "returnToStackView", "applyBackState", "isRootNavigationView", "readViewStateFromHash", "viewRouteHash",
    "routeHistoryState", "rememberCurrentScrollInHistory", "pushViewHistory", "replaceCurrentHistory", "openNativeLibraryRoute", "decodeRouteSegment"];
  vm.runInContext(names.map(name => appFunction(input.app, name)).join("\n"), c);
  const nativeStart = input.app.indexOf("window.fanhaoHandleNativeBack = () => {");
  const nativeEnd = input.app.indexOf("\n};", nativeStart);
  assert(nativeStart >= 0 && nativeEnd > nativeStart, "Actual native-back callback must exist");
  vm.runInContext(input.app.slice(nativeStart, nativeEnd + 3), c);
  const binding = input.app.match(/^els\.viewBack\.addEventListener\("click", goBack\);/m);
  assert(binding, "Actual page return button must call goBack"); vm.runInContext(binding[0], c);
  const rowStart = input.channel.indexOf("  function createTvSeriesContextRow(");
  const rowTail = input.channel.slice(rowStart), rowEnd = /^  \}/m.exec(rowTail);
  assert(rowStart >= 0 && rowEnd, "Real shared return button method exists");
  const rowContext = vm.createContext({ document: h.document, formatNumber: String, context: h.observations.channelContext,
    updateChannelParams: (...args) => h.observations.channelContext.updateChannelParams(...args) });
  vm.runInContext(rowTail.slice(0, rowEnd.index + rowEnd[0].length), rowContext);
  h.sharedBack = mode => rowContext.createTvSeriesContextRow(null, { mode }).querySelector("button").click();
  h.setScroll = value => { scroll = value; };
  h.cold = (kind = "hash") => {
    const next = harness(input, { storage: kind === "last" ? new Map(storage) : new Map(), hash: kind === "hash" ? c.window.location.hash : "" });
    const state = next.context.readInitialViewState();
    next.context.currentView = state.view; next.context.currentViewParams = state.params;
    next.context.renderCurrentView();
    assert.equal(next.context.viewStack.length, 0, "Cold restart has no warm stack");
    assert.equal(next.context.window.history.length, 1, "Cold restart does not fake browser history");
    return next;
  };
  return h;
}
const route = (h, view, params) => assert.deepEqual(plain(h.route()), { view, params });
const ROOT_TV = { mode: "tv", query: "合成 根筛选", category: "科幻", sort: "rating" };
const EPISODES = { mode: "tv", query: "分集筛选", category: "科幻", sort: "title", tvView: "episodes", seriesKey: "synthetic-series" };
function enterTv(input, h = harness(input)) {
  h.context.showView("channel", ROOT_TV, { resetStack: true });
  h.observations.channelContext.updateChannelParams({ ...EPISODES }, { push: true });
  const parent = h.route();
  assert.deepEqual(JSON.parse(parent.params.mediaTrail), [ROOT_TV]);
  h.observations.channelContext.showMediaDetail("episode-1", "tv");
  assert.deepEqual(JSON.parse(h.route().params.mediaTrail), [ROOT_TV, EPISODES]);
  return h;
}

for (const transport of ["hash", "last"]) {
  test(`TV catalog episodes detail two-level ${transport} restoration`, input => {
    const h = enterTv(input), restarted = h.cold(transport);
    assert.equal(restarted.context.window.fanhaoHandleNativeBack(), true);
    route(restarted, "channel", { ...EPISODES, mediaTrail: JSON.stringify([ROOT_TV]) });
    assert.equal(restarted.context.isRootNavigationView(), false);
    // Search is explicitly closed before the second native Back; it must not
    // accidentally consume the catalog navigation test's first Back instead.
    restarted.context.searchSurfaceExpanded = false;
    assert.equal(restarted.context.window.fanhaoHandleNativeBack(), true);
    route(restarted, "channel", ROOT_TV);
    assert.equal(restarted.context.isRootNavigationView(), true);
  });
}
test("warm stack returns exact prior episode/detail and restores original scroll", input => {
  const h = harness(input);
  h.context.showView("channel", ROOT_TV, { resetStack: true }); h.setScroll(812);
  h.observations.channelContext.updateChannelParams({ ...EPISODES }, { push: true }); h.setScroll(377);
  h.observations.channelContext.showMediaDetail("episode-1", "tv");
  h.context.els.viewBack.click();
  route(h, "channel", { ...EPISODES, mediaTrail: JSON.stringify([ROOT_TV]) });
  assert.equal(h.observations.restores.at(-1), 377, "Warm episode scroll is not reset by cold fallback");
  h.context.els.viewBack.click(); route(h, "channel", ROOT_TV);
  assert.equal(h.observations.restores.at(-1), 812, "Warm catalog scroll survives");
});
test("legacy western empty-stack detail retains Western people fallback", input => {
  const h = harness(input); h.context.showView("mediaDetail", { id: "western", mode: "western" });
  const restarted = h.cold(); assert.equal(restarted.context.window.fanhaoHandleNativeBack(), true);
  route(restarted, "people", { scope: "western" });
});
test("root channels strip stale trails and reject unrelated/wrong-mode navigation frames", input => {
  const c = harness(input).context, valid = JSON.stringify([ROOT_TV]);
  assert.equal(c.sanitizeViewParams("channel", { ...ROOT_TV, mediaTrail: valid }).mediaTrail, undefined);
  for (const value of ["bad-json", "{}", "[]", JSON.stringify([ROOT_TV, EPISODES, EPISODES]),
    JSON.stringify([{ mode: "western" }]), JSON.stringify([{ mode: "photo" }]),
    JSON.stringify([{ mode: "tv", sort: "unsafe" }]), JSON.stringify([{ mode: "tv", query: "x".repeat(2049) }]),
    JSON.stringify([EPISODES, ROOT_TV]), JSON.stringify([ROOT_TV, ROOT_TV])]) {
    assert.equal(c.normalizeMediaTrail(value, "tv"), "");
    assert.equal(c.sanitizeViewParams("mediaDetail", { id: "x", mode: "tv", mediaTrail: value }).mediaTrail, undefined);
  }
  assert.equal(c.normalizeMediaTrail(JSON.stringify([{ mode: "tv" }]), "movie"), "");
  assert.equal(c.normalizeMediaTrail(JSON.stringify([{ mode: "tv" }]), "anime"), "");
  assert.equal(c.normalizeMediaTrail(JSON.stringify([{ mode: "anime" }]), "tv"), "");
  assert.equal(c.normalizeMediaTrail(JSON.stringify([{ mode: "media", seriesKey: "x" }]), "movie"), "");
  assert.deepEqual(JSON.parse(c.normalizeMediaTrail(JSON.stringify([{ mode: "tv", query: " q ", arbitrary: "secret", url: "https://invalid", mediaTrail: valid }]), "tv")), [{ mode: "tv", query: "q" }]);
});
test("actual native anime routes preserve logical mode and encoded series filters", input => {
  for (const path of ["/anime", "/media?kind=anime"]) {
    const h = harness(input), join = path.includes("?") ? "&" : "?";
    const query = new URLSearchParams({ q: "合成 动漫", sort: "rating", category: "日本", seriesKey: "anime/series?#", tvView: "episodes" });
    assert.equal(h.context.openNativeLibraryRoute({ path: `${path}${join}${query}` }), true);
    route(h, "channel", { mode: "anime", query: "合成 动漫", sort: "rating", category: "日本", tvView: "episodes", seriesKey: "anime/series?#" });
    assert.equal(h.context.bottomNavKeyFor(), "photo");
  }
  for (const path of ["/anime/episode%2Fone", "/media/episode%2Fone?kind=anime"]) {
    const h = harness(input); assert.equal(h.context.openNativeLibraryRoute({ path }), true); route(h, "mediaDetail", { id: "episode/one", mode: "anime" });
  }
});

let passed = 0, failures = 0;
for (const item of tests) {
  try { item.run(sources); passed++; console.log(`PASS ${item.name}`); }
  catch (error) { failures++; console.error(`FAIL ${item.name}\n${error.stack}`); }
}
console.log(`Media navigation: ${passed}/${tests.length} scenarios passed.`);
process.exitCode = failures ? 1 : 0;
