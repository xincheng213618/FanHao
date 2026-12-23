import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { appFunction } from "./fixtures/android-gallery-navigation-harness.mjs";
import { createChannelHistoryState } from "../android-client/www/js/channel-history-state.js";
import { normalizeBrowseFilter, normalizeBrowseSort } from "../android-client/www/js/work-browse.js";

// Exercise the shell's navigation and history with in-memory scroll, account and render boundaries.
const app = readFileSync(new URL("../android-client/www/app.js", import.meta.url), "utf8");
const functions = [
  "sanitizeViewParams", "viewRouteHash", "sameViewParams", "captureChannelRange", "restoreChannelRange",
  "workListHistorySource", "captureWorkListRange", "routeHistoryState", "rememberCurrentScrollInHistory",
  "pushViewHistory", "replaceCurrentHistory", "restoreFromHistoryState", "showView", "returnToStackView",
  "replaceViewParams", "defaultWorksLimitForView", "resetViewLimitsForView", "rememberViewState", "shouldRememberView",
  "createAndroidModuleHost", "worksLimitStepForView"
].map(name => appFunction(app, name)).join("\n");

function shell() {
  const no = () => {};
  const history = {
    pushState(state, _, hash) { this.previous = this.state; this.replaceState(state, _, hash); },
    replaceState(state, _, hash) { this.state = structuredClone(state); this.hash = hash; }
  };
  const account = { owner: "account:test", revision: 1 };
  const c = vm.createContext({
    URLSearchParams, normalizeBrowseFilter, normalizeBrowseSort,
    workListHistoryState: createChannelHistoryState(), account, captureAccountOwner: () => account,
    activeUrl: "https://catalog.invalid", window: { history }, viewStack: [], currentView: "people", currentViewParams: {},
    HISTORY_MARKER: "test", LAST_VIEW_STORAGE_KEY: "test-view", RESTORABLE_VIEWS: new Set(["works", "search", "categories", "workDetail"]),
    localStorage: { setItem: (_, value) => { c.saved = value; } },
    mediaViewer: null, settingsDialogFocus: { current: no, owns: () => false }, closingSettingsSession: null,
    CLIENT_VERSION: "fixture", els: {}, normalizeChannelMode: no, goBack: no, openInLibrary: no,
    setActiveBottom: no, syncModuleChrome: no, openSearchSurface: no, renderCurrentViewPreservingScroll: no,
    requestAppConfirmation: no, setStatus: no, handleChannelFavoriteChange: no, renderUserState: no,
    rememberRecentContent: no, updateCurrentChannelQuery: no,
    hideSettingsSurface: no, shouldPreserveShortVideoHome: () => false, isFastServerUrl: () => false,
    rememberHomeMode: no, rememberGalleryMode: no, rememberReadingMode: no,
    closeHomeModePicker: no, closeGalleryModePicker: no, closeReadingModePicker: no,
    defaultPeopleLimit: no, defaultChannelLimitForView: no, defaultPhotoImageLimitForView: no, defaultMangaImageLimitForView: no,
    scrollY: 0, currentScrollY: () => c.scrollY, cancelPendingScrollRestore: no, scrollToTopInstant: () => { c.scrollY = 0; },
    queueScrollRestore: value => { c.scrollY = value; },
    renderCurrentView: options => { c.rendered = [c.worksLimit, options.restoreScrollY]; }
  });
  vm.runInContext(functions, c);
  return c;
}

const query = { query: "AB & 001", category: "censored", sort: "codeAsc", filter: "not:vr" };
const category = { category: "western", sort: "ratingDesc", filter: "localMarkedA" };

function visitDetail(view, params) {
  const c = shell();
  c.showView(view, params);
  c.worksLimit = 192;
  c.scrollY = 5400;
  c.showView("workDetail", { workId: "test" }, { push: true });
  return c;
}

for (const [view, params] of [["search", query], ["categories", category], ["works", { favorite: "1", folder: "saved" }]]) {
  for (const back of ["stack", "browser"]) {
    const c = visitDetail(view, params);
    const saved = c.window.history.previous;
    assert.equal(typeof saved.worksRange, "string");
    assert.deepEqual(saved.params, params);
    if (back === "stack") assert.ok(c.returnToStackView());
    else c.restoreFromHistoryState(saved);
    assert.equal(c.currentView, view);
    assert.deepEqual({ ...c.currentViewParams }, params);
    assert.deepEqual(c.rendered, [192, 5400], view + " " + back);
    assert.equal(c.scrollY, 5400);
    if (back === "stack") assert.equal(c.window.history.state.scrollY, 5400);
    assert.doesNotMatch(c.saved + c.viewRouteHash(view, params), /worksRange|worksLimit/);
  }
}

for (const [view, params] of [["search", query], ["categories", category]]) {
  const c = shell();
  c.showView(view, params);
  const limit = c.worksLimit;
  c.scrollY = 1800;
  c.createAndroidModuleHost().limits.increaseWorks(48);
  const checkpoint = c.window.history.state;
  c.showView("people", {}, { skipHistory: true });
  c.rememberCurrentScrollInHistory();
  assert.deepEqual(c.window.history.state, checkpoint, "An unrelated route must not overwrite a list checkpoint");
  c.restoreFromHistoryState(checkpoint);
  assert.deepEqual(c.rendered, [limit + 48, 1800]);
}

for (const change of [
  (c, saved) => { saved.params.query = "other"; },
  (c, saved) => { saved.params.category = "western"; },
  (c, saved) => { saved.params.filter = "favorite"; },
  (c, saved) => { saved.params.sort = "codeDesc"; },
  (c, saved) => { saved.worksRange = 999999; },
  c => { c.account.revision++; },
  c => { c.account.owner = "account:other"; },
  c => { c.activeUrl = "https://second.invalid"; },
  c => { c.workListHistoryState = createChannelHistoryState(); }
]) {
  const c = visitDetail("search", query), saved = c.window.history.previous;
  change(c, saved);
  c.restoreFromHistoryState(saved);
  assert.deepEqual(c.rendered, [48, 0], "A mismatched range must not carry depth or scroll into another result list");
}

const c = shell();
assert.deepEqual({ ...c.sanitizeViewParams("categories", { ...query, sort: "unknown", worksLimit: 999999 }) },
  { category: "censored", filter: "not:vr" }, "category history retains valid exclusions, never list depth or unknown sorts");
assert.deepEqual({ ...c.sanitizeViewParams("categories", { filter: "not:unknown" }) }, { category: "censored" });
c.showView("search", query);
c.worksLimit = 144;
c.scrollY = 3500;
c.replaceViewParams("search", { ...query, query: "next" });
c.showView("workDetail", { workId: "suggestion" }, { push: true });
c.returnToStackView();
assert.equal(c.currentViewParams.query, "next");
assert.deepEqual(c.rendered, [48, 0]);
console.log("Android FanHao search, category and collection history isolation passed.");
