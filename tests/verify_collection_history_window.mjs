import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { importWorkServiceCopy } from "./fixtures/work-service-copy.mjs";
import { removeLocalWorksFromLibrary } from "../src/modules/fanhao/server/people/person-library-service.js";
import { createCollectionQueryService } from "../src/modules/fanhao/server/user-state/collection-query-service.js";
import { createPlaybackProgressService } from "../src/modules/fanhao/server/playback/playback-progress-service.js";
import { routeUserStateApi } from "../src/modules/fanhao/server/user-state/routes.js";
import { createWorkFilterService } from "../src/modules/fanhao/server/works/work-filter-service.js";
import { createWorkSorter } from "../src/modules/fanhao/server/works/work-sorter.js";

// The oracle skips page admission and uses the provider without timed snapshots,
// so each rolling request reads the synthetic history again.
const sourceUrl = new URL("../src/modules/fanhao/server/user-state/collection-query-service.js", import.meta.url);
const source = readFileSync(sourceUrl, "utf8").replaceAll("\r\n", "\n");
const admission = "return cachePage(cacheKey, payload);";
assert.equal(source.split(admission).length, 2);
const oracleFactory = (await importWorkServiceCopy(sourceUrl, source.replace(admission, "return payload;"))).createCollectionQueryService;
assert(process.argv.slice(2).every(value => ["--without-history-query-reuse", "--without-history-page-expiry"].includes(value)));
const withoutReuse = process.argv.includes("--without-history-query-reuse");
let subjectSource = source;
if (withoutReuse) {
  const slot = "const cached = queryBudget.read(queryCache, key);";
  assert.equal(source.split(slot).length, 2);
  subjectSource = subjectSource.replace(slot, "const cached = null;");
}
if (process.argv.includes("--without-history-page-expiry")) {
  const slot = "if (!window || currentHistoryWindow(window, now)) return cached;";
  assert.equal(source.split(slot).length, 2);
  subjectSource = subjectSource.replace(slot, "return cached;");
}
const subject = subjectSource === source ? createCollectionQueryService
  : (await importWorkServiceCopy(sourceUrl, subjectSource)).createCollectionQueryService;
const DAY = 86400000, fixedNow = Date.parse("2026-11-04T12:00:00Z"), RealDate = Date;
let clock = fixedNow, comparisons = 0;
class FixtureDate extends RealDate {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
globalThis.Date = FixtureDate;
function fixture(create, timestamps, timed = true, monotonicLibraryRevision = false) {
  const works = timestamps.map((_, index) => ({ id: String(index), title: "Work " + String(index).padStart(5, "0"),
    videos: [{ id: "video-" + index }], infoSummary: { code: "FIX-" + index }, playableCount: 1 }));
  const library = { scannedAt: "scan-1", worksById: new Map(works.map(work => [work.id, work])), filesById: new Map() };
  let userState = { favorites: {}, progress: Object.fromEntries(timestamps.map((time, index) => ["video-" + index,
    { workId: String(index), position: 5, duration: 100, updatedAt: typeof time === "number" ? new Date(time).toISOString() : time }])) };
  const state = { user: 1, info: 1, libraryRevision: 0, cacheable: true, fail: false,
    calls: { source: 0, filter: 0, sort: 0, facets: 0, trait: 0 } };
  const progress = createPlaybackProgressService({ getLibrary: () => library, getUserState: () => userState,
    getLibraryRevision: monotonicLibraryRevision ? (currentLibrary) => {
      assert.equal(currentLibrary, library, "history uses the revision of the captured library");
      return state.libraryRevision;
    } : undefined,
    userStateService: { revision: () => state.user, save() { state.user++; } }, publicFavoriteFolders: () => [], recentWatchedDays: 7 });
  const info = id => ({ rating: Number(id) % 5, releaseDate: "2026-01-01" });
  const favorites = { isFavoriteWork: () => false, publicFavoriteFolders: () => [], normalizeFavoriteFolderId: id => id, favoriteWorks: () => [] };
  const filter = createWorkFilterService({ favoriteStateService: favorites, playbackProgressService: progress, workInfoFacetRow: info });
  const sort = createWorkSorter({ metadataForWork: work => info(work.id), progressForWork: work => progress.getWorkProgress(work) });
  const provider = { historyEntries(options) { state.calls.source++; return progress.historyEntries(options); }, getWorkProgress: progress.getWorkProgress };
  if (timed) provider.historySnapshot = options => { state.calls.source++; return progress.historySnapshot(options); };
  const collection = create({ getLibrary: () => library, playbackProgressService: provider, favoriteStateService: favorites,
    clampInteger: (value, fallback, min, max) => value == null || value === "" || !Number.isFinite(Number(value)) ? fallback
      : Math.max(min, Math.min(max, Math.trunc(Number(value)))), maxWorkLimit: 100000, recentWatchedDays: 7,
    userStateStamp: () => state.user, workQueryStamp: () => state.info, workInfoReadCacheable: () => state.cacheable,
    withWorkInfoReadStatus: callback => ({ value: callback(), cacheable: state.cacheable }),
    filterWorkList(rows, value) { state.calls.filter += rows.length; return filter.filter(rows, value); },
    sortWorkList(rows, value) { state.calls.sort += rows.length; return sort(rows, value); },
    workFacets(rows) { state.calls.facets += rows.length; return filter.facets(rows); },
    workInfoFacetRow(id) { state.calls.trait++; return info(id); },
    publicWork(work) { if (state.fail) throw new Error("controlled presentation failure"); return { id: work.id, title: work.title, user: state.user, info: state.cacheable ? state.info : null }; },
    prewarmCoreWorkCovers() {}, prewarmVideoProbesForWorks() {}, prewarmWorkInfoDetails() {}, prewarmRemoteImagesForWorks() {} });
  return { collection, state, works, library, provider, progress, get userState() { return userState; },
    switchUser() { state.user++; userState = { progress: {} }; } };
}
const pair = times => ({ current: fixture(subject, times), oracle: fixture(oracleFactory, times, false) });
const each = (owners, change) => { change(owners.current); change(owners.oracle); };
function read(owner, values = {}) {
  return owner.collection.historyPayload(new URL("http://fixture.invalid/api/history?" + new URLSearchParams({ days: 7, limit: 48, ...values })));
}
function compare(owners, values = {}) {
  const expected = read(owners.oracle, values), actual = read(owners.current, values);
  assert.deepEqual(actual, expected, "complete uncached history response");
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), "complete history JSON"); comparisons++;
  return actual;
}

async function readHistoryRoute(owner, days) {
  const response = {};
  const url = new URL(`http://fixture.invalid/api/history?days=${days}`);
  assert(await routeUserStateApi({ method: "GET" }, response, url, {
    library: owner.library,
    collectionQueryService: owner.collection,
    sendJson: (res, status, body) => Object.assign(res, { status, body })
  }));
  assert.equal(response.status, 200);
  return response.body;
}

async function verifyInPlaceLibraryRemoval(monotonicLibraryRevision) {
  const owner = fixture(subject, [fixedNow - DAY, fixedNow - 8 * DAY], true, monotonicLibraryRevision);
  const { library, state, progress } = owner;
  library.people = [];
  library.totals = { works: 2, videos: 2, playableVideos: 2 };
  for (const work of owner.works) {
    const video = work.videos[0];
    Object.assign(video, { type: "video", playable: true });
    library.filesById.set(video.id, video);
  }
  if (monotonicLibraryRevision) library.scannedAt = new Date().toISOString();
  const originalScannedAt = library.scannedAt;
  const personalRevision = state.user;
  const retainedProgress = owner.userState.progress;
  const all = await readHistoryRoute(owner, "all");
  const recent = await readHistoryRoute(owner, "7");
  assert.deepEqual(all.works.map(work => work.id), ["0", "1"]);
  assert.deepEqual(recent.works.map(work => work.id), ["0"]);
  assert.equal(progress.userStateSummary().historyCount, 2);

  assert.deepEqual(removeLocalWorksFromLibrary(library, ["0"], () => 0).removedWorkIds, ["0"]);
  state.libraryRevision++;
  state.info++; // The production mutation invalidates the upper collection query stamp too.
  assert.equal(state.user, personalRevision);
  assert.equal(owner.userState.progress, retainedProgress);
  assert(Object.hasOwn(retainedProgress, "video-0"), "deletion does not change the saved progress rows");
  if (monotonicLibraryRevision) assert.equal(library.scannedAt, originalScannedAt, "deletion happened in the same clock tick");
  else assert.notEqual(library.scannedAt, originalScannedAt);

  const nextAll = await readHistoryRoute(owner, "all");
  const nextRecent = await readHistoryRoute(owner, "7");
  assert.notEqual(nextAll, all);
  assert.notEqual(nextRecent, recent);
  assert.deepEqual(nextAll.works.map(work => work.id), ["1"], "a warmed history cannot keep a deleted work");
  assert.equal(nextAll.total, 1);
  assert.equal(nextRecent.total, 0);
  const summary = progress.userStateSummary();
  assert.equal(summary.historyCount, 1);
  assert.equal(summary.recentWatchedCount, 0);
  assert.equal(summary.latestProgressAt, retainedProgress["video-1"].updatedAt);
}

async function verifyProgressSummaryOrdering() {
  clock = fixedNow;
  const count = 10_000;
  const timestamps = Array.from({ length: count }, (_, index) => fixedNow - 1 - (Math.imul(index, 1812433253) >>> 0));
  timestamps[1] = "2026-11-04T11:00:00-01:00";
  timestamps[2] = "2026-11-04T12:00:00Z";
  timestamps[3] = "invalid";
  timestamps[4] = fixedNow - 7 * DAY;
  const owner = fixture(subject, timestamps);
  const nativeSort = Array.prototype.sort;
  let sorts = 0, comparisons = 0, response;
  Array.prototype.sort = function (compare) {
    if (this.length !== count || !this[0]?.work) return nativeSort.call(this, compare);
    sorts++;
    return nativeSort.call(this, (left, right) => { comparisons++; return compare(left, right); });
  };
  try {
    const url = new URL("http://fixture.invalid/api/progress/video-0");
    assert.equal(await routeUserStateApi({ method: "POST" }, {}, url, {
      library: owner.library,
      playbackProgressService: owner.progress,
      resolvePlayableVideoFile: () => ({ type: "video" }),
      readJsonBody: async () => ({ position: 42, duration: 100, workId: "0" }),
      sendJson(_res, status, payload) { response = { status, payload }; }
    }), true);
    assert.equal(response.status, 200);
    assert.equal(response.payload.progress.position, 42);
    assert.equal(sorts, 0, "a progress write summary must leave ordering to a history request");
    const history = owner.progress.historyEntries();
    assert.equal(sorts, 1);
    assert(comparisons > count, "history sorting still processes the full unordered source once");
    const recent = owner.progress.historySnapshot({ days: 7 });
    assert.equal(sorts, 1, "timed history must reuse the ordered result");
    assert.deepEqual(recent.entries, history.filter(entry => entry.updatedTime >= fixedNow - 7 * DAY));
    assert.equal(recent.expiresAt, fixedNow, "exact boundary entries still drive page expiry");
    assert.deepEqual(response.payload.user, { favoriteCount: 0, historyCount: count, recentWatchedCount: recent.entries.length,
      recentWatchedDays: 7, latestProgressAt: history[0].updatedAt, favoriteFolders: [] });
    clock++;
    assert.equal(owner.progress.userStateSummary().recentWatchedCount, recent.entries.length - 1);
    owner.switchUser();
    owner.userState.favorites = {};
    assert.deepEqual(owner.progress.userStateSummary(), { favoriteCount: 0, historyCount: 0, recentWatchedCount: 0,
      recentWatchedDays: 7, latestProgressAt: "", favoriteFolders: [] });
  } finally {
    Array.prototype.sort = nativeSort;
  }

  const malformedTime = new Error("legacy timestamp conversion failure after parsing");
  let conversions = 0;
  const legacyTime = { [Symbol.toPrimitive]() {
    if (++conversions > 1) throw malformedTime;
    return "2026-11-04T12:00:00Z";
  } };
  const legacy = fixture(subject, [legacyTime, "2026-11-04T12:00:00Z"]);
  assert.throws(() => legacy.progress.userStateSummary(), error => error === malformedTime);
}

function verifyMultiFileProgress() {
  const owner = fixture(subject, ["2026-11-04T17:00:00+08:00", "2026-11-04T18:30:00+09:00"]);
  const work = owner.works[0];
  work.videos.push({ id: "newer" }, { id: "same-time" }, { id: "unknown" });
  const progress = owner.userState.progress;
  progress["video-0"].position = 100;
  progress.newer = { workId: work.id, updatedAt: "2026-11-04T10:00:00Z", position: 42, duration: 100 };
  progress["same-time"] = { ...progress.newer, updatedAt: "2026-11-04T20:00:00+10:00", position: 100 };
  progress.unknown = { ...progress.newer, updatedAt: "not a date", position: 100 };
  assert.equal(owner.progress.getWorkProgress(work).videoId, "newer", "resume the newest instant and preserve file order on ties");
  assert.equal(owner.progress.getWorkProgress(work).percent, 42);
  assert.equal(owner.progress.historyEntries()[0].updatedAt, progress.newer.updatedAt);
  assert.deepEqual(read(owner, { sort: "progress", watch: "unfinished" }).works.map(item => item.id), ["0", "1"]);
  assert.deepEqual(read(owner, { sort: "progress", watch: "finished" }).works, []);
  owner.progress.saveVideoProgress("video-0", { workId: work.id, position: 100, duration: 100 });
  assert.deepEqual(read(owner, { sort: "progress", watch: "finished" }).works.map(item => item.id), ["0"]);
}

function verifyRecentCountReuse() {
  const previousClock = clock;
  try {
    clock = fixedNow;
    const base = fixedNow - 7 * DAY;
    const timestamps = Array.from({ length: 10_000 }, (_, index) => base + (index % 2 ? DAY : -DAY));
    timestamps[0] = base + 10;
    timestamps[1] = base + 10;
    timestamps[2] = base - 100;
    const { progress } = fixture(subject, timestamps);
    const expected = () => timestamps.filter(time => time >= clock - 7 * DAY).length;
    assert.equal(progress.userStateSummary().recentWatchedCount, expected());

    let timeReads = 0;
    for (const entry of progress.historyEntries()) {
      const time = entry.updatedTime;
      Object.defineProperty(entry, "updatedTime", { get() { timeReads++; return time; } });
    }
    for (let offset = 0; offset <= 10; offset++) {
      clock = fixedNow + offset;
      assert.equal(progress.userStateSummary().recentWatchedCount, expected());
    }
    assert.equal(timeReads, 0, "unchanged summary windows must not revisit history rows, including the exact expiry boundary");
    const limited = progress.historySnapshot({ days: 7, limit: 2 });
    assert.equal(limited.entries.length, 2);
    assert.equal(limited.expiresAt, fixedNow + 10, "rows beyond the limit still determine the inclusive expiry");
    assert(timeReads < 20, `a limited snapshot must reuse the ordered window, read ${timeReads} timestamps`);
    for (const time of [fixedNow + 11, fixedNow - 100, fixedNow - 101]) {
      clock = time;
      const before = timeReads;
      const entries = progress.historyEntries({ days: 7 });
      assert.equal(entries.length, expected(), "the ordered range follows expiry and clock rollback");
      entries.length = 0;
      assert.equal(progress.userStateSummary().recentWatchedCount, expected());
      assert.equal(progress.historyEntries({ days: 7, limit: 3 }).length, 3, "results cannot truncate the cached history");
      assert(timeReads - before < 20, "ordered history and summary must share one boundary lookup");
    }
    clock = fixedNow;
    assert.equal(progress.userStateSummary().recentWatchedCount, expected());
    progress.saveVideoProgress("video-2", { workId: "2", position: 50, duration: 100 });
    assert.equal(progress.userStateSummary().recentWatchedCount, expected() + 1, "writing progress replaces the cached count");

    const { progress: aroundZero } = fixture(subject, [-999, -1, 0, 1, "invalid date"]);
    for (const [time, expectedCount] of [[7 * DAY - 1, 4], [7 * DAY, 5], [7 * DAY + 1, 1], [7 * DAY - 1, 4]]) {
      clock = time;
      assert.equal(aroundZero.userStateSummary().recentWatchedCount, expectedCount);
      assert.equal(aroundZero.historySnapshot({ days: 7 }).entries.length, expectedCount);
    }
  } finally {
    clock = previousClock;
  }
}

try {
  await verifyProgressSummaryOrdering();
  verifyMultiFileProgress();
  verifyRecentCountReuse();
  const scale = pair(Array.from({ length: 5000 }, (_, index) => fixedNow - 3 * DAY - index * 1000));
  for (let page = 0; page < 10; page++) { clock++; compare(scale, { offset: page * 48, sort: "title" }); }
  const visits = { previous: { ...scale.oracle.state.calls }, current: { ...scale.current.state.calls } };

  clock = fixedNow;
  const ordered = pair([fixedNow - 7 * DAY + 10, fixedNow - DAY, fixedNow - 2 * DAY]);
  compare(ordered, { sort: "title" });
  clock += 10;
  assert.equal(compare(ordered, { sort: "ratingDesc" }).total, 3);
  assert.equal(ordered.current.state.calls.source, withoutReuse ? 2 : 1, "all orders share an inclusive history window");
  clock++;
  assert.equal(compare(ordered, { sort: "ratingAsc" }).total, 2, "another order cannot reuse expired membership");
  assert.equal(compare(ordered, { sort: "title", offset: 1 }).total, 2);
  clock = fixedNow;
  assert.equal(compare(ordered, { sort: "updated" }).total, 3, "clock rollback invalidates the shared selection");

  // A source member at the exact boundary is still included. A hidden member
  // must also expire the facets and total of a filtered, already-cached page.
  clock = fixedNow;
  const boundary = pair([fixedNow - 7 * DAY + 10, fixedNow - DAY, fixedNow - DAY, fixedNow - DAY, fixedNow - DAY]);
  const first = compare(boundary, { filter: "highRating" }); assert.equal(first.total, 1); assert.equal(first.facets.all, 5);
  clock += 10; assert.equal(compare(boundary, { filter: "highRating" }), first, "expiry is inclusive at the source cutoff");
  clock++; const expired = compare(boundary, { filter: "highRating" });
  assert.notEqual(expired, first); assert.equal(expired.total, 1); assert.equal(expired.facets.all, 4);
  // Another page has its own lifetime, including when its prepared query has
  // been evicted by unrelated filter selections.
  clock = fixedNow; compare(boundary, { offset: 1 });
  for (let index = 0; index < 35; index++) compare(boundary, { filter: "selection-" + index, limit: 1 });
  clock = fixedNow + 11; assert.equal(compare(boundary, { offset: 1 }).facets.all, 4);

  clock = fixedNow;
  const search = pair([fixedNow - 7 * DAY, fixedNow - DAY, fixedNow - 8 * DAY]);
  const byCode = compare(search, { q: " ＦＩＸ－０ ", watch: "unfinished", limit: 1 });
  assert.equal(byCode.query, "ＦＩＸ－０");
  assert.deepEqual(byCode.works.map(work => work.id), ["0"]);
  assert.equal(compare(search, { q: "ＦＩＸ－０", watch: "finished", limit: 1 }).total, 0);
  assert.deepEqual(compare(search, { q: "Work 00001", watch: "unfinished", limit: 1 }).works.map(work => work.id), ["1"]);
  assert.equal(compare(search, { q: "Work", sort: "title", limit: 1, offset: 1 }).works[0]?.id, "1");
  assert.deepEqual(compare(search, { q: "fix2", days: "all", limit: 1 }).works.map(work => work.id), ["2"]);
  assert.equal(compare(search, { q: "fix2", limit: 1 }).total, 0);
  const beforeSort = search.current.state.calls.source;
  assert.deepEqual(compare(search, { q: "Work", sort: "ratingDesc" }).works.map(work => work.id), ["1", "0"]);
  assert.deepEqual(compare(search, { q: "ＦＩＸ－０", watch: "unfinished", sort: "title" }).works.map(work => work.id), ["0"]);
  assert.equal(search.current.state.calls.source, beforeSort + (withoutReuse ? 2 : 0),
    "switching sort can reuse each distinct title and code selection within the window");
  clock++;
  assert.equal(compare(search, { q: "ＦＩＸ－０", watch: "unfinished", limit: 1 }).total, 0,
    "search snapshots must expire when a matching record leaves the history window");
  assert.deepEqual(compare(search, { q: "Work", sort: "ratingDesc" }).works.map(work => work.id), ["1"]);
  assert.equal(compare(search, { q: "ＦＩＸ－０", watch: "unfinished", sort: "title" }).total, 0);

  clock = fixedNow;
  const rollback = pair([fixedNow - 7 * DAY - 1000, fixedNow - DAY]);
  assert.equal(compare(rollback).total, 1); clock -= 2000; assert.equal(compare(rollback).total, 2);
  clock = fixedNow; assert.equal(compare(rollback).total, 1);
  const empty = pair([fixedNow - 8 * DAY]); assert.equal(compare(empty).total, 0);
  clock += DAY; assert.equal(compare(empty).total, 0); assert.equal(empty.current.state.calls.source, 1, "empty windows remain empty as the clock advances");
  clock = fixedNow - 2 * DAY; assert.equal(compare(empty).total, 1, "clock rollback can repopulate an empty source");

  for (const times of [[-1000, 0], ["invalid date", 0], [10, -10, 0]]) {
    clock = DAY - 1; const zero = pair(times);
    compare(zero, { days: 1 }); clock = DAY; assert.equal(compare(zero, { days: 1 }).facets.all, times.length);
    clock++; compare(zero, { days: 1 });
  }
  const clocks = [-DAY - 1, -1001, -1000, -1, 0, 1, DAY - 1001, DAY - 1000, DAY - 1, DAY, DAY + 1,
    7 * DAY - 1, 7 * DAY, 7 * DAY + 1, fixedNow, NaN, Infinity, -Infinity];
  const corpus = pair([-1000, 0, 1, DAY - 1, DAY, fixedNow - 7 * DAY + 10, fixedNow + DAY, "invalid date"]);
  for (const at of [...clocks, ...clocks.toReversed()]) {
    clock = at;
    for (const days of [1, 7]) for (const values of [{}, { offset: 1 }, { filter: "highRating" }, { filter: "highRating", offset: 1 }]) {
      compare(corpus, { days, ...values });
    }
  }
  clock = fixedNow;
  for (const change of [owner => { owner.state.user++; }, owner => { owner.state.info++; },
    owner => { owner.library.scannedAt = "scan-2"; }, owner => { owner.progress.saveVideoProgress("video-0", { position: 20, duration: 100, workId: "0" }); },
    owner => owner.switchUser()]) {
    const owners = pair([fixedNow - DAY, fixedNow - 8 * DAY]); compare(owners);
    const reads = owners.current.state.calls.source; each(owners, change); compare(owners);
    assert.equal(owners.current.state.calls.source, reads + 1, "existing source/account/metadata revisions retire timed queries and pages");
  }
  await verifyInPlaceLibraryRemoval(false);
  await verifyInPlaceLibraryRemoval(true);
  const watched = pair([fixedNow - DAY, fixedNow - 2 * DAY, fixedNow - 3 * DAY, fixedNow - 7 * DAY, fixedNow - 8 * DAY]);
  each(watched, owner => {
    owner.userState.progress["video-0"].position = 100;
    owner.userState.progress["video-2"].position = 0;
    owner.userState.progress["video-4"].position = 100;
    owner.works[0].videos.push({ id: "older-file" });
    owner.userState.progress["older-file"] = { workId: "0", position: 33, duration: 100, updatedAt: new Date(fixedNow - 2 * DAY).toISOString() };
  });
  assert.deepEqual(compare(watched, { watch: "unfinished", limit: 1, offset: 1 }).works.map(work => work.id), ["3"]);
  assert.deepEqual(compare(watched, { watch: "finished" }).works.map(work => work.id), ["0"]);
  assert.deepEqual(compare(watched, { watch: "finished", days: "all" }).works.map(work => work.id), ["0", "4"]);
  assert.equal(compare(watched, { watch: "invalid" }).watch, undefined, "unknown state preserves the old API shape");
  clock++;
  assert.equal(compare(watched, { watch: "unfinished" }).total, 1, "a finished-state cache cannot keep an expired unfinished member");
  each(watched, owner => owner.progress.saveVideoProgress("video-1", { position: 100, duration: 100, workId: "1" }));
  assert.deepEqual(compare(watched, { watch: "finished" }).works.map(work => work.id), ["1", "0"]);
  assert.equal(compare(watched, { watch: "unfinished" }).total, 0, "saving completion retires already-warmed unfinished pages");
  each(watched, owner => owner.switchUser());
  assert.equal(compare(watched, { watch: "finished" }).total, 0, "another account cannot inherit the finished-state cache");
  clock = fixedNow;
  const recovery = pair([fixedNow - DAY]); each(recovery, owner => { owner.state.cacheable = false; });
  compare(recovery); each(recovery, owner => { owner.state.cacheable = true; }); compare(recovery); compare(recovery, { offset: 1 });
  assert.equal(recovery.current.state.calls.source, withoutReuse ? 3 : 2, "degraded metadata is retried on the same version and healthy queries may then be reused");
  const failure = pair([fixedNow - DAY]); each(failure, owner => { owner.state.fail = true; assert.throws(() => read(owner), /controlled presentation failure/); owner.state.fail = false; });
  compare(failure);
  for (const field of ["observedAt", "expiresAt"]) for (const bad of [NaN, -Infinity, "Infinity"]) {
    const invalid = fixture(subject, [fixedNow - DAY]); const original = invalid.provider.historySnapshot;
    invalid.provider.historySnapshot = options => ({ ...original(options), [field]: bad });
    read(invalid); read(invalid); assert.equal(invalid.state.calls.source, 2, "invalid time metadata cannot retain a page or prepared query");
  }
  const oversized = fixture(subject, Array.from({ length: 50001 }, () => fixedNow - DAY));
  read(oversized, { limit: 1 }); read(oversized, { limit: 1, offset: 1 });
  assert.equal(oversized.state.calls.source, 2, "timed queries share the original reference budget");

  console.log(JSON.stringify({ comparisons, historyWindowVisits: visits, sourceWindow: "inclusive cutoff, zero tick, clock rollback, hidden facets and version changes", noRealData: true }));
  assert.equal(visits.previous.source, 10);
  assert.equal(visits.current.source, 1, "a stable rolling window is loaded once for ten pages");
  for (const field of ["filter", "sort", "facets", "trait"]) {
    assert.equal(visits.previous[field], 50000); assert.equal(visits.current[field], 5000, "rolling pagination reuses " + field);
  }
  console.log("collection-history-window: PASS");
} finally { globalThis.Date = RealDate; }
