import assert from "node:assert/strict";
import { createCollectionPage } from "../public/modules/fanhao/features/collections/collection-page.js";
import { createRankingPage } from "../public/modules/fanhao/ranking-page.js";
import { createWorkActions } from "../public/modules/fanhao/features/works/work-actions.js";

// Real Web controllers and request gates, with synthetic HTTP completions and
// minimal DOM controls. No service, database, account or media is accessed.
class Element {
  constructor(tag = "div") {
    this.tag = tag;
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.listeners = new Map();
    this.classList = { add() {} };
    this.isConnected = true;
    this.textContent = "更多";
    this.disabled = false;
  }
  set innerHTML(value) {
    this.html = value;
    for (const child of this.children) child.parentNode = null;
    this.children = [];
  }
  get innerHTML() { return this.html || ""; }
  append(...nodes) {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      node.parentNode = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) { this.innerHTML = ""; this.append(...nodes); }
  setAttribute() {}
  removeAttribute() {}
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  querySelector(tag) { return this.children.find(child => child.tag === tag) || null; }
  querySelectorAll() { return []; }
}

function fixture(view, collectionFactory = createCollectionPage, onWorkRead) {
  const requests = [], rendered = [], errors = [];
  const state = {
    activeView: view, works: [], workPageSize: 48, workVisibleLimit: 48,
    collectionTotal: 0, collectionRawLoaded: null, collectionHasMore: null, collectionLoadingMore: false,
    vrTotal: 0, vrRawLoaded: null, vrHasMore: null, vrLoadingMore: false,
    rankingTotal: 0, rankingRawLoaded: null, rankingHasMore: null, rankingLoadingMore: false,
    rankingLists: [], selectedRankingKey: "y2025", selectedFavoriteFolderId: "all",
    selectedHistoryRange: "30", filterMode: "all", sortMode: "releaseDesc", favoriteFolders: []
  };
  const els = { workGrid: new Element(), statsRow: new Element(), personProfile: new Element() };
  const deps = {
    state, els, onWorkRead, formatNumber: String, formatDate: String,
    api(path, options = {}) {
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      // Deliberately ignore abort: ownership must also reject late completions.
      requests.push({ path, options, resolve, reject, url: new URL(path, "http://fixture.invalid") });
      return promise;
    },
    hidePersonProfile() {}, setMainHeader() {}, clearPersonSelection() {}, clearWorkFilter() {},
    syncRouteAfterNavigation() {}, adminRefreshRankings() {},
    visibleWorks: () => state.works,
    renderEmpty(message) { errors.push(message); },
    resetWorkPaging() { state.workVisibleLimit = 48; },
    renderStatsForWorks() { els.statsRow.innerHTML = ""; },
    renderWorks() { rendered.push({ append: false, ids: state.works.map(work => work.id) }); },
    appendLoadedWorkPage() { rendered.push({ append: true, ids: state.works.map(work => work.id) }); }
  };
  const page = view === "rankings" ? createRankingPage(deps) : collectionFactory(deps);
  const load = view === "favorites" ? page.loadFavorites : view === "history" ? page.loadHistory
    : view === "vr" ? page.loadVrWorks : page.loadRankingWorks;
  const more = view === "vr" ? page.loadMoreVrWorks : view === "rankings" ? page.loadMoreRankingWorks : page.loadMoreCollectionWorks;
  const prefix = view === "vr" ? "vr" : view === "rankings" ? "ranking" : "collection";
  return { state, page, load, more, prefix, requests, rendered, errors, els, deps };
}

function payload(ids, total, extra = {}) {
  return { works: ids.map(id => ({ id })), total, count: ids.length, ...extra };
}
function offset(request) { return Number(request.url.searchParams.get("offset")); }
function actionsFor(f) {
  return createWorkActions({
    ...f.deps,
    renderFavoriteFolderControls: f.page.renderFavoriteFolderControls,
    onCollectionStateChanged: f.page.onCollectionStateChanged,
    showError(message) { f.errors.push(message); }
  });
}
async function reply(f, promise, data) {
  f.requests.at(-1).resolve(data);
  await promise;
}
let passed = 0;
async function test(label, run) { await run(); passed += 1; console.log(`ok ${passed} - ${label}`); }
async function withReadClock(run) {
  const original = { setTimeout, clearTimeout };
  const timers = new Map();
  let next = 0;
  try {
    globalThis.setTimeout = (callback, delay) => {
      timers.set(++next, { callback, delay });
      return next;
    };
    globalThis.clearTimeout = id => timers.delete(id);
    await run(() => {
      const deadlines = [...timers.values()].filter(timer => timer.delay > 0 && timer.delay <= 15000);
      assert.equal(deadlines.length, 1, "the displayed read must have a single bounded deadline");
      deadlines[0].callback();
    });
    assert.equal(timers.size, 0, "completed reads must release their deadlines");
  } finally {
    Object.assign(globalThis, original);
  }
}

async function verifyImmediateReplacement(factory) {
  const f = fixture("favorites", factory);
  await reply(f, f.load(), payload(["a", "b"], 7));
  const oldMore = f.more(), oldRequest = f.requests.at(-1);
  // Start the corrected offset synchronously, before the aborted read can unwind.
  f.state.works.shift();
  f.page.onCollectionStateChanged({ removedWorkIds: ["a"] });
  const newMore = f.more(), newRequest = f.requests.at(-1);
  assert.equal(offset(newRequest), 1);
  oldRequest.resolve(payload(["old"], 7));
  await oldMore;
  try {
    assert.equal(f.state.collectionLoadingMore, true, "a retired append cannot release the replacement");
  } finally {
    newRequest.resolve(payload(["next"], 6));
    await newMore;
  }
  assert.deepEqual(f.state.works.map(work => work.id), ["b", "next"]);
}

function favoriteWriteControl() {
  const control = new Element("button"), classes = new Set(), attributes = new Map();
  control.classList = {
    add: name => classes.add(name), remove: name => classes.delete(name),
    toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
    contains: name => classes.has(name)
  };
  control.setAttribute = (name, value) => attributes.set(name, String(value));
  control.getAttribute = name => attributes.get(name);
  return control;
}

function favoriteWriteFixture(factory = createWorkActions, hooks = {}) {
  const f = {
    state: { activeView: "people", works: ["a", "b"].map(id => ({ id, favorite: false, favoriteFolderId: "", favoriteFolderName: "" })), favoriteFolders: [] },
    requests: [], entries: [], settlements: [], renders: [], errors: [], finishes: [], collectionChanges: []
  };
  f.deps = {
    state: f.state,
    api(path, options) {
      let resolve, reject;
      const pending = new Promise((yes, no) => { resolve = yes; reject = no; });
      f.requests.push({ path, options, resolve, reject });
      return pending;
    },
    beginFavoriteUi(options) {
      const entry = { ...options, index: f.entries.length }; f.entries.push(entry);
      hooks.begin?.(f, entry);
      if (hooks.withoutUi) return null;
      return {
        settle(result) {
          f.settlements.push({ entry, result, pending: f.actions.isFavoritePending(options.workId) });
          hooks.settle?.(f, entry, result);
          return true;
        },
        finish() { f.finishes.push(entry); hooks.finish?.(f, entry); }
      };
    },
    renderWorks() {
      f.renders.push({ pending: f.actions.isFavoritePending("a") });
      hooks.render?.(f);
    },
    onCollectionStateChanged(change) { f.collectionChanges.push(change); hooks.collection?.(f, change); },
    renderFavoriteFolderControls() {}, renderStatsForWorks() {},
    showError(message) { f.errors.push(message); }
  };
  f.actions = factory(f.deps);
  return f;
}

async function verifyFavoriteWriteDedup(factory = createWorkActions, withControl = true) {
  const f = favoriteWriteFixture(factory), firstControl = withControl ? favoriteWriteControl() : null;
  let favorite = false, snapshotReads = 0;
  Object.defineProperty(f.state.works[0], "favorite", {
    configurable: true, enumerable: true,
    get() { snapshotReads++; return favorite; }, set(value) { favorite = value; }
  });
  const first = f.actions.toggleFavorite("a", firstControl), readsBeforeDuplicates = snapshotReads;
  const replacement = f.actions.toggleFavorite("a", favoriteWriteControl());
  const withoutControl = f.actions.toggleFavorite("a");
  try {
    assert.equal(f.requests.length, 1, "same-ID favorite gate must prevent duplicate POST requests");
    assert.equal(snapshotReads, readsBeforeDuplicates, "a duplicate favorite intent must stop before capturing another snapshot");
    assert.equal(f.entries.length, 1, "a duplicate favorite intent must not start another UI owner");
    assert.equal(await replacement, null); assert.equal(await withoutControl, null);
    assert.equal(f.actions.isFavoritePending("a"), true);
    assert.equal(f.requests[0].path, "/api/favorites/a"); assert.equal(f.requests[0].options.method, "POST");
  } finally {
    for (const request of f.requests) request.resolve({ favorite: true });
    await Promise.all([first, replacement, withoutControl]);
  }
  assert.equal(f.actions.isFavoritePending("a"), false);
  if (firstControl) assert.equal(firstControl.disabled, false);
}

const originals = new Map(["document", "navigator", "Option", "matchMedia"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: tag => new Element(tag) } });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { connection: { saveData: true } } });
Object.defineProperty(globalThis, "Option", { configurable: true, value: class extends Element { constructor(text, value) { super("option"); this.textContent = text; this.value = value; } } });
Object.defineProperty(globalThis, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false }) });
try {
  for (const result of ["complete", "stale", "timeout", "wrong offset", "changed total", "changed folder", "empty"]) {
    await test(`favorites: server-capped prefix refresh is atomic (${result})`, () => withReadClock(async expire => {
      const f = fixture("favorites");
      await reply(f, f.load(), payload(["a", "b"], 4));
      const previous = f.state.works;
      const refresh = f.load({ refreshLimit: 49 });
      const first = f.requests.at(-1);
      first.resolve(payload(["new", "a"], 5, { limit: 2, offset: 0 }));
      await new Promise(setImmediate);
      const next = f.requests.at(-1);
      assert.equal(offset(next), 2);
      assert.equal(next.options.cache, "no-store");
      assert.equal(next.options.signal, first.options.signal);
      assert.equal(f.state.works, previous, "the initial slice alone cannot evict mounted works");
      assert.equal(f.rendered.length, 1);
      if (result === "stale") {
        f.state.selectedFavoriteFolderId = "later";
        await reply(f, f.load(), payload(["later"], 1));
        assert(next.options.signal.aborted);
      }
      if (result === "timeout") expire();
      next.resolve(payload(result === "empty" ? [] : ["b", "c"], result === "changed total" ? 6 : 5, {
        limit: 2, offset: result === "wrong offset" ? 0 : 2,
        selectedFolderId: result === "changed folder" ? "changed" : undefined
      }));
      await new Promise(setImmediate);
      if (result === "complete") {
        const last = f.requests.at(-1);
        assert.equal(offset(last), 4);
        assert.equal(last.url.searchParams.get("limit"), "1");
        last.resolve(payload(["d"], 5, { limit: 1, offset: 4 }));
      } else assert.equal(f.requests.length, result === "stale" ? 4 : 3, "a retired or invalid prefix stops requesting pages");
      await refresh;
      if (result === "complete") {
        assert.deepEqual(f.state.works.map(work => work.id), ["new", "a", "b", "c", "d"]);
        assert.equal(f.state.works[2], previous[1]);
        assert.equal(f.state.collectionRawLoaded, 5);
        assert.equal(f.state.collectionHasMore, false);
        assert.equal(f.rendered.length, 2);
        assert.deepEqual(f.errors, []);
      } else if (result === "stale") {
        assert.deepEqual(f.state.works.map(work => work.id), ["later"]);
        assert.deepEqual(f.errors, []);
      } else {
        assert.equal(f.state.works, previous);
        assert.equal(f.state.collectionRawLoaded, 2);
        assert.equal(f.errors.length, 1);
        await reply(f, f.load(), payload(["fresh"], 1));
        assert.deepEqual(f.state.works.map(work => work.id), ["fresh"]);
      }
    }));
  }

  await test("favorites: a new page can return a removed id after the raw cursor is corrected", async () => {
    const f = fixture("favorites");
    await reply(f, f.load(), payload(["a", "b"], 7));
    await reply(f, f.more(), payload(["b", "c"], 7));
    f.state.works = f.state.works.filter(work => work.id !== "c");
    f.page.onCollectionStateChanged({ removedWorkIds: ["c"] });
    await reply(f, f.more(), payload(["c", "a", "d"], 6));
    assert.equal(offset(f.requests.at(-1)), 3);
    assert.deepEqual(f.state.works.map(work => work.id), ["a", "b", "c", "d"]);
    assert.equal(f.state.collectionHasMore, false);
  });

  await test("history: a malformed background refresh keeps the rendered range and next offset", async () => {
    const f = fixture("history");
    await reply(f, f.load(), payload(["current"], 2));
    f.page.invalidateHistoryProgress();
    f.requests.at(-1).resolve({ total: 0, works: null });
    await new Promise(setImmediate);
    assert.deepEqual(f.state.works.map(work => work.id), ["current"]);
    assert.equal(f.rendered.length, 1);
    assert.deepEqual(f.errors, []);
    const more = f.more();
    assert.equal(offset(f.requests.at(-1)), 1);
    await reply(f, more, payload(["next"], 2));
    assert.deepEqual(f.state.works.map(work => work.id), ["current", "next"]);
  });

  for (const view of ["favorites", "history", "vr", "rankings"]) {
    await test(`${view}: missing rows fail a first page and a malformed append retries at the same offset`, async () => {
      const f = fixture(view);
      await reply(f, f.load(), { total: 0 });
      if (view === "rankings") assert.match(f.els.workGrid.children[0]?.className, /read-error-state/);
      else assert.match(f.errors[0], /重试/);
      assert.equal(f.rendered.length, 0);
      await reply(f, f.load(), payload(["a"], 2));
      const button = new Element("button");
      for (const invalid of [
        { works: {}, total: 0 },
        payload(["a"], 2, { offset: 0 }),
        payload(["partial"], 3, { offset: 1, count: 2 })
      ]) {
        await reply(f, f.more(button), invalid);
        assert.equal(button.disabled, false);
        assert.match(button.textContent, /重试/);
        assert.equal(f.state[`${f.prefix}RawLoaded`], 1, "a replayed or incomplete page must not skip a slice");
        assert.equal(f.state[`${f.prefix}HasMore`], true);
        assert.equal(f.rendered.length, 1);
      }
      await reply(f, f.more(button), payload(["b"], 2, { offset: 1 }));
      assert.deepEqual(f.requests.map(offset), [0, 0, 1, 1, 1, 1]);
      assert.deepEqual(f.state.works.map(work => work.id), ["a", "b"]);
    });
    await test(`${view}: raw cursor, within/across-page duplicates, duplicate-only final page`, async () => {
      const f = fixture(view);
      await reply(f, f.load(), payload(["a", "a", "b"], 9));
      assert.deepEqual(f.state.works.map(work => work.id), ["a", "b"], "first page must contain unique cards");
      assert.equal(f.state[`${f.prefix}RawLoaded`], 3);
      await reply(f, f.more(new Element("button")), payload(["b", "c", "c", "a"], 9));
      assert.equal(offset(f.requests.at(-1)), 3, "offset counts consumed records, not unique cards");
      assert.deepEqual(f.state.works.map(work => work.id), ["a", "b", "c"]);
      await reply(f, f.more(), payload(["a", "c"], 9));
      assert.equal(offset(f.requests.at(-1)), 7);
      assert.equal(f.state[`${f.prefix}RawLoaded`], 9);
      assert.equal(f.state[`${f.prefix}HasMore`], false);
      await f.more();
      assert.equal(f.requests.length, 3, "duplicate-only last page must stop at the raw total");
      assert.equal(f.rendered.filter(item => item.append).length, 2, "append must use the existing card grid");
    });
    await test(`${view}: failed append retries the same raw offset`, async () => {
      const f = fixture(view);
      await reply(f, f.load(), payload(["a", "b"], 5));
      const button = new Element("button");
      const failed = f.more(button);
      f.requests.at(-1).reject(new Error("synthetic read failure"));
      await failed;
      assert.equal(button.disabled, false);
      assert.equal(button.title, "synthetic read failure");
      assert.match(button.textContent, /synthetic read failure.*重试/);
      assert.equal(f.state[`${f.prefix}RawLoaded`], 2);
      await reply(f, f.more(button), payload(["c"], 5));
      assert.deepEqual(f.requests.slice(1).map(offset), [2, 2]);
      assert.deepEqual(f.state.works.map(work => work.id), ["a", "b", "c"]);
    });
  }
  await test("rankings: display total stays independent from pageable total", async () => {
    const f = fixture("rankings");
    await reply(f, f.load(), payload(["a", "b"], 3, { rankingTotal: 250, localTotal: 200, missingTotal: 50 }));
    await reply(f, f.more(), payload(["c"], 3, { rankingTotal: 250, localTotal: 200, missingTotal: 50 }));
    await f.more();
    assert.equal(f.state.rankingTotal, 250);
    assert.equal(f.state.rankingLocalTotal, 200);
    assert.equal(f.state.rankingMissingTotal, 50);
    assert.equal(f.state.rankingHasMore, false);
    assert.equal(f.requests.length, 2);
  });
  await test("rankings: local sorting retains the consumed server cursor", async () => {
    const f = fixture("rankings");
    await reply(f, f.load(), payload(["a", "a", "b"], 7));
    const descendants = node => node.children.flatMap(child => [child, ...descendants(child)]);
    const sort = descendants(f.els.personProfile).find(node => node.className === "ranking-sort-select");
    assert(sort, "use the actual rendered sorting control");
    sort.value = "title";
    await sort.listeners.get("change")();
    assert.equal(f.state.sortMode, "title");
    await reply(f, f.more(), payload(["c"], 7));
    assert.equal(offset(f.requests.at(-1)), 3, "ranking endpoint has no sort parameter, so local sort must not rewind raw pagination");
  });
  await test("favorites: confirmed removal shifts the consumed server prefix before append", async () => {
    const f = fixture("favorites");
    const records = Array.from({ length: 60 }, (_, index) => ({ id: `work-${index}`, favorite: true }));
    await reply(f, f.load(), { works: records.slice(0, 48), total: 60 });
    const actions = actionsFor(f);
    await reply(f, actions.toggleFavorite("work-0"), { favorite: false, folders: [] });
    records.shift();
    const loading = f.more();
    const request = f.requests.at(-1);
    request.resolve({ works: records.slice(offset(request), offset(request) + 48), total: records.length });
    await loading;
    assert.equal(offset(request), 47, "confirmed local removal must shift the raw cursor with the server collection");
    assert(f.state.works.some(work => work.id === "work-48"), "the original next record must remain reachable after removing a loaded favorite");
  });
  await test("favorites: moving a loaded work out of the selected folder shifts the raw prefix", async () => {
    const f = fixture("favorites");
    f.state.selectedFavoriteFolderId = "folder-a";
    await reply(f, f.load(), payload(["a", "b", "c"], 5));
    const moved = actionsFor(f).moveFavoriteToFolder(f.state.works[0], "folder-b", new Element("select"));
    await reply(f, moved, { favorite: { folderId: "folder-b", folderName: "B" }, folders: [] });
    assert.equal(f.state.collectionRawLoaded, 2);
    assert.equal(f.state.collectionTotal, 4);
    await reply(f, f.more(), payload(["d", "e"], 4));
    assert.equal(offset(f.requests.at(-1)), 2);
    assert.deepEqual(f.state.works.map(work => work.id), ["b", "c", "d", "e"]);
  });
  await test("favorites: a corrected offset can start immediately on removal", verifyImmediateReplacement);
  await test("favorites: a write for an unloaded member cannot decrement this prefix", async () => {
    const f = fixture("favorites");
    await reply(f, f.load(), payload(["a", "b", "c"], 9));
    await reply(f, actionsFor(f).toggleFavorite("unloaded"), { favorite: false });
    assert.equal(f.state.collectionRawLoaded, 3);
    await reply(f, f.more(), payload(["next"], 8));
    assert.equal(offset(f.requests.at(-1)), 3);
  });
  await test("favorites: moving between folders in the all-folders view retains the prefix", async () => {
    const f = fixture("favorites");
    await reply(f, f.load(), payload(["a", "b", "c"], 9));
    await reply(f, actionsFor(f).moveFavoriteToFolder(f.state.works[0], "folder-b", new Element("select")),
      { favorite: { folderId: "folder-b", folderName: "B" } });
    assert.equal(f.state.collectionRawLoaded, 3);
    assert.deepEqual(f.state.works.map(work => work.id), ["a", "b", "c"]);
    await reply(f, f.more(), payload(["next"], 9));
    assert.equal(offset(f.requests.at(-1)), 3);
  });
  await test("favorites: failed removal preserves cards, total and raw prefix", async () => {
    const f = fixture("favorites");
    await reply(f, f.load(), payload(["a", "b", "c"], 9));
    const mutation = actionsFor(f).toggleFavorite("a");
    f.requests.at(-1).reject(new Error("synthetic write failure"));
    await mutation;
    assert.deepEqual(f.state.works.map(work => work.id), ["a", "b", "c"]);
    assert.equal(f.state.collectionRawLoaded, 3);
    assert.equal(f.state.collectionTotal, 9);
    assert.deepEqual(f.errors, ["synthetic write failure"]);
  });
  await test("favorites: repeated, unknown and still-visible removal IDs cannot over-adjust the prefix", async () => {
    const f = fixture("favorites");
    await reply(f, f.load(), payload(["a", "b", "c"], 9));
    f.page.onCollectionStateChanged({ removedWorkIds: ["a", "unknown", "unknown"] });
    assert.equal(f.state.collectionRawLoaded, 3, "a visible card has not actually been removed");
    f.state.works = f.state.works.filter(work => work.id !== "a");
    f.page.onCollectionStateChanged({ removedWorkIds: ["a", "a", "unknown"] });
    assert.equal(f.state.collectionRawLoaded, 2);
    assert.equal(f.state.collectionTotal, 8);
    f.page.onCollectionStateChanged({ removedWorkIds: ["a", "a", "unknown"] });
    assert.equal(f.state.collectionRawLoaded, 2, "the loaded-member snapshot consumes a confirmed removal once");
    assert.equal(f.state.collectionTotal, 8);
  });
  await test("favorites: failed folder target survives rollback and gated retry without changing work metadata", async () => {
    const f = fixture("favorites"), entries = [], settlements = []; let finished = 0;
    const video = { id: "v", sourcePath: "[A] fixture/video.mp4", progress: { positionMs: 42000 } };
    const work = { id: "a", title: "Current title", favorite: true, favoriteFolderId: "default", favoriteFolderName: "默认", localMarkers: ["A"], relativePath: "[A] fixture", videos: [video] };
    await reply(f, f.load(), { works: [work], total: 1 });
    f.deps.beginFavoriteUi = options => {
      entries.push(options);
      return { settle(result) { settlements.push(result); return true; }, finish() { finished++; } };
    };
    const actions = actionsFor(f), control = new Element("select"); control.value = "folder-b";
    const failed = actions.moveFavoriteToFolder(work, "folder-b", control);
    assert.equal(actions.isFavoriteFolderPending("a"), true); assert.equal(control.disabled, true);
    assert.equal(entries[0].requestedFolderId, "folder-b", "actual folder UI ownership must receive the explicit failed destination");
    f.requests.at(-1).reject(new Error("synthetic folder target failure")); await failed;
    assert.equal(control.value, "default"); assert.equal(control.disabled, false); assert.equal(actions.isFavoriteFolderPending("a"), false);
    assert.equal(work.favoriteFolderId, "default");
    const retried = actions.moveFavoriteToFolder(work, entries[0].requestedFolderId, control), request = f.requests.at(-1);
    assert.equal(entries[1].requestedFolderId, "folder-b", "a repeated retry must not infer its target from the rolled-back selection");
    assert.deepEqual(request.options.body, { folderId: "folder-b" });
    assert.equal(await actions.moveFavoriteToFolder(work, "different-folder", control), null);
    assert.equal(f.requests.length, 3, "a pending folder retry must share the existing per-work write gate");
    request.resolve({ favorite: { folderId: "folder-b", folderName: "B" }, folders: [] }); await retried;
    assert.equal(actions.isFavoriteFolderPending("a"), false); assert.equal(control.disabled, false);
    assert.equal(work.favoriteFolderId, "folder-b");
    assert.equal(work.title, "Current title");
    assert.equal(work.videos[0], video); assert.equal(video.progress.positionMs, 42000); assert.deepEqual(work.localMarkers, ["A"]); assert.equal(work.relativePath, "[A] fixture");
    assert.equal(f.state.collectionRawLoaded, 1); assert.equal(f.state.collectionTotal, 1); assert.equal(finished, 2); assert.equal(settlements.length, 2); assert.deepEqual(f.errors, []);
  });
  await test("favorites: folder recovery gates remain independent across work IDs and release on each settlement", async () => {
    const f = fixture("favorites"), entries = []; let finished = 0;
    const works = ["a", "b"].map(id => ({ id, favorite: true, favoriteFolderId: "default" }));
    await reply(f, f.load(), { works, total: 2 });
    f.deps.beginFavoriteUi = options => { entries.push(options); return { settle: () => true, finish() { finished++; } }; };
    const actions = actionsFor(f), firstControl = new Element("select"), secondControl = new Element("select");
    const first = actions.moveFavoriteToFolder(works[0], "folder-b", firstControl), firstRequest = f.requests.at(-1);
    const second = actions.moveFavoriteToFolder(works[1], "folder-c", secondControl), secondRequest = f.requests.at(-1);
    assert.equal(actions.isFavoriteFolderPending("a"), true); assert.equal(actions.isFavoriteFolderPending("b"), true);
    assert.equal(await actions.moveFavoriteToFolder(works[0], "ignored", firstControl), null); assert.equal(f.requests.length, 3);
    secondRequest.reject(new Error("synthetic independent folder failure")); await second;
    assert.equal(actions.isFavoriteFolderPending("a"), true); assert.equal(actions.isFavoriteFolderPending("b"), false); assert.equal(secondControl.value, "default");
    const retry = actions.moveFavoriteToFolder(works[1], entries[1].requestedFolderId, secondControl), retryRequest = f.requests.at(-1);
    assert.deepEqual(retryRequest.options.body, { folderId: "folder-c" });
    firstRequest.resolve({ favorite: { folderId: "folder-b", folderName: "B" } }); await first;
    assert.equal(actions.isFavoriteFolderPending("a"), false); assert.equal(actions.isFavoriteFolderPending("b"), true);
    retryRequest.resolve({ favorite: { folderId: "folder-c", folderName: "C" } }); await retry;
    assert.equal(actions.isFavoriteFolderPending("b"), false); assert.equal(firstControl.disabled, false); assert.equal(secondControl.disabled, false);
    assert.deepEqual(works.map(work => work.favoriteFolderId), ["folder-b", "folder-c"]); assert.equal(finished, 3); assert.equal(entries.length, 3);
    assert.equal(f.state.collectionRawLoaded, 2); assert.equal(f.state.collectionTotal, 2); assert.deepEqual(f.errors, []);
  });
  for (const withControl of [true, false]) {
    await test(`favorites: ${withControl ? "card" : "no-control"} write deduplicates replacement-control and direct same-ID intents before setup`,
      () => verifyFavoriteWriteDedup(createWorkActions, withControl));
  }
  await test("favorites: ordinary write gates allow different IDs in parallel and release each settlement independently", async () => {
    const f = favoriteWriteFixture(), aControl = favoriteWriteControl(), bControl = favoriteWriteControl();
    const a = f.actions.toggleFavorite("a", aControl), aRequest = f.requests.at(-1);
    const b = f.actions.toggleFavorite("b", bControl), bRequest = f.requests.at(-1);
    assert.equal(f.requests.length, 2); assert.equal(f.actions.isFavoritePending("a"), true); assert.equal(f.actions.isFavoritePending("b"), true);
    bRequest.reject(new Error("synthetic independent ordinary failure")); await b;
    assert.equal(f.actions.isFavoritePending("a"), true); assert.equal(f.actions.isFavoritePending("b"), false); assert.equal(bControl.disabled, false);
    const retry = f.actions.toggleFavorite("b", bControl), retryRequest = f.requests.at(-1);
    assert.equal(f.requests.length, 3, "a failed ordinary write must allow the next explicit toggle");
    aRequest.resolve({ favorite: true }); await a;
    assert.equal(f.actions.isFavoritePending("a"), false); assert.equal(f.actions.isFavoritePending("b"), true); assert.equal(aControl.disabled, false);
    const next = f.actions.toggleFavorite("a"), nextRequest = f.requests.at(-1);
    assert.equal(f.requests.length, 4, "a successful ordinary write must allow the next explicit toggle");
    retryRequest.resolve({ favorite: true }); await retry;
    assert.equal(f.actions.isFavoritePending("a"), true); assert.equal(f.actions.isFavoritePending("b"), false);
    nextRequest.resolve({ favorite: false }); await next;
    assert.equal(f.actions.isFavoritePending("a"), false); assert.equal(bControl.disabled, false);
  });
  console.log(`fanhao-collection-paging: ok (${passed} synthetic Web controller scenarios)`);
} finally {
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
}
