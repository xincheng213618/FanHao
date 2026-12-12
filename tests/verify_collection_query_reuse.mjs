import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { importWorkServiceCopy } from "./fixtures/work-service-copy.mjs";
import { createCollectionQueryService } from "../src/modules/fanhao/server/user-state/collection-query-service.js";
import { createWorkFilterService } from "../src/modules/fanhao/server/works/work-filter-service.js";
import { createWorkSorter } from "../src/modules/fanhao/server/works/work-sorter.js";
import { summarizeWorkTraits } from "../lib/work-traits.js";

const legacy = process.argv.includes("--legacy-query-reuse");
assert(process.argv.slice(2).every(value => value === "--legacy-query-reuse"));
const sourceUrl = new URL("../src/modules/fanhao/server/user-state/collection-query-service.js", import.meta.url);
const source = readFileSync(sourceUrl, "utf8").replaceAll("\r\n", "\n");
// Disable only prepared-query admission. Page and card caches, filtering,
// sorting, search imports and DTO assembly stay identical in both copies.
const admission = "key.length <= COLLECTION_QUERY_KEY_LIMIT";
assert.equal(source.split(admission).length, 2);
const previous = source.replace(admission, "false");
async function inspectFactory(text) {
  const slot = "    favoritesPayload,\n    historyPayload,\n    prewarm";
  assert.equal(text.split(slot).length, 2);
  const copy = text.replace(slot, `${slot},
    queryCacheState: () => queryCache,
    budgets: () => [queryBudget.diagnostics(), pageBudget.diagnostics()]`);
  return (await importWorkServiceCopy(sourceUrl, copy)).createCollectionQueryService;
}
const previousFactory = await inspectFactory(previous);
const currentFactory = legacy ? previousFactory : await inspectFactory(source);
const clampInteger = (value, fallback, min, max) => value == null || value === "" || !Number.isFinite(Number(value))
  ? fallback : Math.max(min, Math.min(max, Math.trunc(Number(value))));
let comparisons = 0;
function fixture(factory, count = 120) {
  const works = Array.from({ length: count }, (_, index) => ({ id: String(index), title: `Work ${index}`,
    playableCount: index % 3, infoCount: 0, missingLocal: index % 7 === 0, videos: [],
    infoSummary: { code: `FIX-${index}`, tags: [index % 2 ? "Tag A" : "Tag B"] } }));
  const library = { scannedAt: "scan-1", worksById: new Map(works.map(work => [work.id, work])) };
  const state = { user: "alice:1", work: "info-1", cacheable: true, fail: false, clock: 20,
    calls: { source: 0, filter: 0, sort: 0, facets: 0, trait: 0, public: 0, folders: 0 } };
  const info = id => ({ code: `REF-${700 + Number(id)}`, rating: Number(id) % 5, ratingCount: Number(id), releaseDate: "2026-01-01" });
  const favorites = { normalizeFavoriteFolderId: value => value === "old" ? "default" : value,
    publicFavoriteFolders() {
      state.calls.folders++;
      return [{ id: "default", name: "Default", owner: state.user, count: library.worksById.size }];
    },
    isFavoriteWork: () => true,
    favoriteWorks(folder) {
      state.calls.source++;
      return folder === "empty" ? [] : folder === "odd" ? works.filter(work => Number(work.id) % 2) : works.slice();
    } };
  const progress = { getWorkProgress: () => null, historyEntries({ days }) {
    state.calls.source++;
    return works.filter(work => !days || Number(work.id) + days >= state.clock).map(work => ({ work }));
  } };
  const filters = createWorkFilterService({ favoriteStateService: favorites, playbackProgressService: progress, workInfoFacetRow: info });
  const sort = createWorkSorter({ metadataForWork: work => info(work.id), progressForWork: () => null });
  const service = factory({ clampInteger, favoriteStateService: favorites, getLibrary: () => library,
    maxWorkLimit: 100000, recentWatchedDays: 7, playbackProgressService: progress,
    filterWorkList(rows, filter) { state.calls.filter += rows.length; return filters.filter(rows, filter); },
    sortWorkList(rows, mode) { state.calls.sort += rows.length; return sort(rows, mode); },
    workFacets(rows) { state.calls.facets += rows.length; return filters.facets(rows); },
    workInfoFacetRow(id) { state.calls.trait++; return state.cacheable ? info(id) : null; },
    userStateStamp: () => state.user, workQueryStamp: () => state.work,
    workInfoReadCacheable: () => state.cacheable,
    prewarmCoreWorkCovers: () => {}, prewarmVideoProbesForWorks: () => {}, prewarmWorkInfoDetails: () => {},
    prewarmRemoteImagesForWorks: () => {}, publicWork(work) {
      if (state.fail) throw new Error("controlled presentation failure");
      state.calls.public++;
      return { ...work, owner: state.user, metadata: state.work };
    }
  });
  return { service, state, works, library };
}
const pair = count => ({ current: fixture(currentFactory, count), previous: fixture(previousFactory, count) });
function read(owner, kind, values = {}) {
  return owner.service[kind + "Payload"](new URL("http://fixture/api/" + kind + "?" + new URLSearchParams({ limit: "48", ...values })));
}
function compare(owners, kind, values) {
  const expected = read(owners.previous, kind, values), actual = read(owners.current, kind, values);
  assert.deepEqual(actual, expected, "complete preceding collection response");
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), "complete preceding collection JSON");
  comparisons++;
  return actual;
}
function both(owners, callback) { callback(owners.current); callback(owners.previous); }

for (const kind of ["favorites", "history"]) {
  const owners = pair(12);
  const exported = fixture(createCollectionQueryService, 12);
  for (const { works } of [owners.current, owners.previous, exported]) {
    works[2].title = "Moon A";
    works[6].title = "Moon C";
    works[9].title = "Moon B";
  }
  function search(q, sort, values = {}) {
    const params = { q, sort, ...values };
    const actual = compare(owners, kind, params);
    const direct = read(exported, kind, params);
    assert.deepEqual(actual, direct, "the inspected service and production export agree on " + kind + " search");
    assert.equal(JSON.stringify(actual), JSON.stringify(direct));
    assert.equal(actual.query, q.trim());
    return actual.works.map(work => work.id);
  }
  const title = "  ＭＯＯＮ  ";
  assert.deepEqual(search(title, "ratingDesc"), ["9", "2", "6"]);
  assert.deepEqual(search("fix_5", "ratingDesc"), ["5"], "compact summary code");
  assert.deepEqual(search("ＲＥＦ＿７０８", "ratingDesc"), ["8"], "code supplied only by the metadata index");
  assert.deepEqual(search("missing", "ratingDesc"), []);
  assert.deepEqual(search(title, "title"), ["2", "9", "6"]);
  assert.deepEqual(search(title, ""), ["2", "6", "9"]);
  assert.deepEqual(search(title, "ratingDesc", { offset: 1, limit: 1 }), ["2"]);
  assert.deepEqual(search("ＲＥＦ＿７０８", "title"), ["8"]);
  assert.equal(owners.current.state.calls.source, legacy ? 8 : 4, "only identical searches may share membership across sorts");
  if (kind === "favorites") assert.deepEqual(search(title, "title", { folder: "odd" }), ["9"]);
  else assert.deepEqual(search(title, "title", { watch: "unfinished" }), []);
}

if (!legacy) {
  const owners = pair(5000);
  both(owners, ({ works }) => {
    for (const work of works) {
      work.title = "Same title";
      work.videos = [{ name: `FIX-${work.id}-LTX-4K.mp4` }];
    }
  });
  const filter = "ltx,quality4k,formatMp4";
  for (const kind of ["favorites", "history"]) {
    for (const sort of ["ratingDesc", "title", "ratingAsc", "updated"]) {
      const page = compare(owners, kind, { filter, sort });
      if (sort === "title") assert.equal(page.works[0].id, "0", "ties preserve the original collection order");
    }
    compare(owners, kind, { filter, sort: "ratingDesc", offset: 48 });
    compare(owners, kind, { filter });
  }
  const { calls } = owners.current.state;
  console.log("collection sort changes", { uncached: owners.previous.state.calls, cached: calls });
  assert.equal(calls.source, 2, "each collection loads its selection once across sort changes");
  assert.equal(calls.filter, 10000);
  assert.equal(calls.facets, 10000);
  assert.equal(calls.trait, 10000);
  assert.equal(calls.sort, 40000, "a second page reuses the requested order");
  assert.equal(owners.current.service.budgets()[0].weight, 50000, "both natural and sorted rows count towards the query budget");
}

if (!legacy) {
  let sourceRows;
  const owner = fixture(deps => createCollectionQueryService({
    ...deps,
    favoriteStateService: { ...deps.favoriteStateService, favoriteWorks: () => sourceRows },
    sortWorkList: (rows, mode) => mode === "reverse" ? rows.reverse() : rows
  }), 4);
  sourceRows = owner.works.slice();
  const ids = sort => read(owner, "favorites", { sort }).works.map(work => work.id);
  assert.deepEqual(ids("reverse"), ["3", "2", "1", "0"]);
  assert.deepEqual(sourceRows, owner.works, "a sorter cannot mutate the provider's natural order");
  sourceRows.pop();
  assert.deepEqual(ids("title"), ["0", "1", "2", "3"], "prepared membership owns its array");
  owner.state.work = "next";
  assert.deepEqual(ids("title"), ["0", "1", "2"], "new metadata invalidates every order");
}

if (!legacy) {
  const large = fixture(currentFactory, 25001);
  read(large, "favorites", { sort: "title", limit: 1 });
  read(large, "favorites", { sort: "title", limit: 1, offset: 1 });
  assert.equal(large.service.budgets()[0].weight, 25001);
  assert.equal(large.state.calls.source, 1, "the requested order survives even when both arrays would exceed the budget");
  assert.equal(large.state.calls.sort, 25001);

  const degraded = fixture(currentFactory, 100);
  degraded.state.cacheable = false;
  read(degraded, "favorites", { sort: "title" });
  assert.equal(degraded.service.budgets()[0].weight, 0, "an incomplete read publishes neither order");
  degraded.state.cacheable = true;
  read(degraded, "favorites", { sort: "updated" });
  read(degraded, "favorites", { sort: "title" });
  assert.equal(degraded.state.calls.source, 2, "the first healthy order can share its selection after retry");
  degraded.state.user = "bob:1";
  assert.equal(read(degraded, "favorites", { sort: "ratingDesc" }).works[0].owner, "bob:1");
  assert.equal(degraded.state.calls.source, 3, "account changes retire natural and sorted orders");
}

{
  let traitReads = 0;
  const filters = createWorkFilterService({ workInfoFacetRow() { traitReads++; return null; } });
  const owner = fixture(deps => createCollectionQueryService({ ...deps, filterWorkList: filters.filter }), 5000);
  for (const work of owner.works) {
    work.missingLocal = false;
    work.videos = [{ name: `FIX-${work.id}-LTX-4K.mp4` }];
  }
  const filter = "ltx,quality4k,formatMp4";
  const first = read(owner, "favorites", { filter });
  assert.equal(first.total, 5000);
  assert.equal(first.traitFacets.total, first.total);
  assert.deepEqual(first.works.map(work => work.id), owner.works.slice(0, 48).map(work => work.id));
  console.log(`favorites (5,000 works, three traits): ${traitReads} filter reads, ${owner.state.calls.trait} summary reads`);
  assert.equal(traitReads, 5000, "each matching work needs one trait projection across all conditions");
  assert.equal(owner.state.calls.trait, 0, "matched traits should feed the summary without another metadata pass");
  assert.deepEqual(first.traitFacets, summarizeWorkTraits(owner.works));
  assert.equal(read(owner, "favorites", { filter, offset: 48 }).works[0].id, "48");
  assert.equal(traitReads, 5000, "paging reuses the filtered result");
}

{
  // A two-argument adapter exercises the original separate summary path.
  const make = inline => fixture(deps => {
    const filters = createWorkFilterService({ workInfoFacetRow: deps.workInfoFacetRow, favoriteStateService: deps.favoriteStateService });
    return createCollectionQueryService({ ...deps, filterWorkList: inline ? filters.filter : (works, filter) => filters.filter(works, filter) });
  }, 90);
  const inline = make(true), separate = make(false);
  for (const { works } of [inline, separate]) {
    for (const [index, work] of works.entries()) {
      work.videos = [{ name: index % 3 ? "SAMPLE-123-LTX-4K.mp4" : "SAMPLE-234.mkv" }];
    }
    works.push({ ...works[1], tags: ["duplicate should not affect counts"] });
  }
  for (const kind of ["favorites", "history"]) {
    for (const filter of ["quality4k", "ltx,quality4k,formatMp4", "tag:Tag%20A,playable", "favorite,formatMp4", "quality4k,formatMkv", "playable"]) {
      const options = { filter, sort: "title", limit: 9, offset: 1 };
      assert.deepEqual(read(inline, kind, options), read(separate, kind, options), "inline summary must preserve " + kind + " / " + filter);
    }
  }
  assert(inline.state.calls.trait < separate.state.calls.trait);
}

{
  const calls = [];
  let tags = null;
  const filters = createWorkFilterService({
    workInfoFacetRow(id) { calls.push(`traits:${id}`); return tags && { trait_tags: tags }; },
    favoriteStateService: { isFavoriteWork(id) { calls.push(`favorite:${id}`); return id !== "skip"; } }
  });
  const works = ["skip", "second", "first"].map(id => ({ id, videos: [{ name: "FIX-100-4K.mp4" }] }));
  const selected = () => filters.filter(works, "favorite,quality4k,tag:sample").map(work => work.id);
  assert.deepEqual(selected(), []);
  assert.deepEqual(calls, ["favorite:skip", "favorite:second", "traits:second", "favorite:first", "traits:first"]);
  tags = ["sample"];
  assert.deepEqual(selected(), ["second", "first"], "retry a missing metadata read on the same work objects");
  tags = ["changed"];
  assert.deepEqual(selected(), [], "a later pass must see edited tags");
  calls.length = 0;
  assert.deepEqual(filters.filter(works, "ltx,favorite,quality4k"), []);
  assert.deepEqual(calls, ["traits:skip", "traits:second", "traits:first"], "a failed trait still short-circuits later filters");
}

const scale = pair(5000);
for (const kind of ["favorites", "history"]) for (let page = 0; page < 10; page++) {
  compare(scale, kind, { offset: String(page * 48), sort: "ratingDesc" });
}
const visits = { before: { ...scale.previous.state.calls }, after: { ...scale.current.state.calls } };
assert.equal(visits.before.source, 20);
assert.equal(visits.after.public, 480, "work DTO reuse remains independent of prepared query reuse");
assert.equal(visits.after.folders, 1, "ten favorite pages read the folder summary once");

const selections = pair(150);
for (const kind of ["favorites", "history"]) for (const values of [
  {}, { folder: "odd", filter: "rated", sort: "ratingAsc" },
  { folder: "empty", filter: "highRating", offset: "1000" },
  { folder: "old", filter: "tag:Tag%20A", sort: "title", limit: "1" },
  { folder: "default", filter: "all", sort: "", limit: "0", offset: "12" },
  { folder: "odd", filter: "highRating", sort: "ratingDesc", offset: "48" },
  { folder: "odd", filter: "highRating", sort: "ratingDesc", offset: "96" }
]) compare(selections, kind, values);
const real = fixture(createCollectionQueryService, 150);
assert.equal(JSON.stringify(read(real, "favorites", { sort: "ratingDesc" })),
  JSON.stringify(read(fixture(currentFactory, 150), "favorites", { sort: "ratingDesc" })), "exported owner matches inspected factory");

const preparation = [];
const prepared = fixture(deps => createCollectionQueryService({
  ...deps,
  prewarmCoreWorkCovers: works => preparation.push(`cover:${works.length}`),
  prewarmVideoProbesForWorks: works => preparation.push(`video:${works.length}`),
  prewarmWorkInfoDetails: works => preparation.push(`info:${works.length}`),
  publicWork(work) {
    preparation.push(`public:${work.id}`);
    return deps.publicWork(work);
  },
  prewarmRemoteImagesForWorks: works => preparation.push(`image:${works.length}`)
}), 3);
const preparedPage = read(prepared, "history", { limit: "2" });
assert.deepEqual(preparation, ["cover:2", "video:2", "info:2", "public:0", "public:1", "image:2"],
  "collection pages must batch-prepare details before presentation and warm visible media afterward");
assert.deepEqual(preparedPage.works.map(work => work.id), ["0", "1"], "collection page preparation must preserve order");

for (const change of [owner => { owner.state.user = "bob:1"; }, owner => { owner.state.work = "info-2"; },
  owner => { owner.library.scannedAt = "scan-2"; }, owner => { owner.library.worksById.set("new", {}); }]) {
  const owners = pair(100);
  compare(owners, "favorites", { filter: "rated", sort: "ratingDesc" });
  const before = owners.current.state.calls.source;
  both(owners, change);
  compare(owners, "favorites", { filter: "rated", sort: "ratingDesc", offset: "48" });
  assert.equal(owners.current.state.calls.source, before + 1, "existing library/work/user stamps invalidate prepared membership");
  assert.equal(owners.current.state.calls.folders, 2, "a changed library, catalog or account stamp refreshes the folders");
}

const folderScope = fixture(createCollectionQueryService);
const firstFolders = read(folderScope, "favorites").folders;
const nextFolders = read(folderScope, "favorites", { folder: "odd", q: "Work", offset: "48" }).folders;
assert.deepEqual(nextFolders, firstFolders, "filter and title changes keep collection-wide counts");
assert.notEqual(nextFolders[0], firstFolders[0], "fresh pages own their public folder rows");
assert.equal(folderScope.state.calls.folders, 1);
folderScope.state.user = "";
read(folderScope, "favorites", { offset: "48" });
read(folderScope, "favorites", { offset: "96" });
assert.equal(folderScope.state.calls.folders, 3, "an unversioned provider cannot reuse folders across pages");
const rolling = pair(100);
compare(rolling, "history", { days: "7" });
both(rolling, owner => { owner.state.clock = 70; });
const rolled = compare(rolling, "history", { days: "7", offset: "48" });
assert.equal(rolled.total, 37, "rolling windows still load membership for every new page without a user revision");
assert.equal(rolling.current.state.calls.source, 2);

const recovery = pair(100);
both(recovery, owner => { owner.state.cacheable = false; });
compare(recovery, "favorites", { sort: "ratingDesc" });
assert.equal(recovery.current.service.queryCacheState().size, 0, "failed metadata status cannot retain a query");
both(recovery, owner => { owner.state.cacheable = true; });
compare(recovery, "favorites", { sort: "ratingDesc", offset: "48" });
compare(recovery, "favorites", { sort: "ratingDesc", offset: "96" });
assert.equal(recovery.current.state.calls.source, legacy ? 3 : 2, "healthy same-stamp retry can publish a prepared query");
assert.equal(recovery.current.state.calls.folders, 2, "a failed operation must not admit a folder summary");
const failure = pair(100);
both(failure, owner => { owner.state.fail = true; assert.throws(() => read(owner, "favorites"), /controlled presentation failure/); owner.state.fail = false; });
compare(failure, "favorites");

const pressure = fixture(currentFactory, 5000);
for (let i = 0; i < 16; i++) read(pressure, "favorites", { folder: "selection-" + i, offset: String(i * 48) });
const queryState = pressure.service.queryCacheState();
assert([...queryState.values()].reduce((sum, query) => sum + query.works.length, 0) <= 50000, "prepared work references obey their independent budget");
const pageState = pressure.service.budgets()[1];
assert.equal(pageState.weight, 16 * 48, "prepared-query admissions preserve the separate ordinary-page budget");
const beforeOversized = [...queryState.keys()];
read(pressure, "favorites", { folder: "x".repeat(1100) });
assert.deepEqual([...queryState.keys()], beforeOversized, "oversized request keys are not retained");
const empty = fixture(currentFactory, 0);
for (let i = 0; i < 70; i++) read(empty, "favorites", { folder: String(i) });
assert(empty.service.queryCacheState().size <= 32, "zero-weight prepared queries obey the count bound");
const oversized = fixture(currentFactory, 50001);
read(oversized, "favorites", { limit: "1" });
assert.equal(oversized.service.queryCacheState().size, 0, "oversized prepared queries are served without admission");
const retired = pressure.service.queryCacheState();
pressure.state.user = "next-account";
read(pressure, "favorites", { folder: "empty" });
assert.equal(retired.size, legacy ? 0 : 1);
assert([...retired.keys()].every(key => key.includes("empty")), "account changes release prior query keys and sources");

console.log(JSON.stringify({ comparisons, collectionQueryVisits: visits, rollingWindowSourceReads: rolling.current.state.calls.source,
  maxPreparedWorkReferences: 50000, maxPreparedQueries: 32, ordinaryPageReferences: pageState.weight }));
// The genuine old mechanism must exceed these access budgets after all DTO,
// fault, scope and ownership checks have completed.
assert.equal(visits.after.source, 2, "each unbounded collection source is loaded once across ten pages");
for (const field of ["filter", "sort", "facets", "trait"]) {
  assert.equal(visits.before[field], 100000);
  assert.equal(visits.after[field], 10000, "pagination reuses prepared " + field + " work");
}
