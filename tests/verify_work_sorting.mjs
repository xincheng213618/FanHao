import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createWorkQueryService } from "../src/modules/fanhao/server/works/work-query-service.js";
import { createWorkSorter } from "../src/modules/fanhao/server/works/work-sorter.js";
import { selectVisibleWorks } from "../public/modules/fanhao/features/works/query.js";

const works = [
  { id: "a", title: "Film 10", modifiedAt: "2024", videoCount: 2, videos: [{ size: 10 }, { size: 20 }], releaseDate: "2020", rating: 4, ratingCount: 10, duration: 90, code: "A-10", updatedAt: "2026-05-01" },
  { id: "b", title: "Film 2", modifiedAt: "2025", videoCount: 1, videos: [{ size: 10 }], releaseDate: "2022", rating: 5, ratingCount: 5, duration: 60, code: "A-2", updatedAt: "2026-05-02" },
  { id: "c", title: "Film 1", modifiedAt: "2023", videoCount: 3, videos: [], releaseDate: "", rating: null, ratingCount: 20, duration: 0, code: "A-1" },
  { id: "d", title: "Film 20", modifiedAt: "2024", videoCount: 2, videos: [{ size: 40 }], releaseDate: "2020", rating: 4, ratingCount: 10, duration: 120, code: "A-20" }
];
const snapshot = JSON.stringify(works);
let titleReads = 0;
let metadataOptions;
const sorter = createWorkSorter({
  metadataForWork: (work, options) => { metadataOptions = options; return work; },
  progressForWork: (work) => work,
  displayWorkTitle: (title) => { titleReads += 1; return title; }
});
for (const [sort, expected] of Object.entries({
  title: "cbad", updated: "badc", unknown: "badc", videos: "cadb", progress: "bacd",
  releaseDesc: "badc", releaseAsc: "adbc", ratingDesc: "badc", ratingAsc: "adbc",
  ratingCountDesc: "cadb", popularityDesc: "adbc",
  size: "dabc", sizeDesc: "dabc", sizeAsc: "cbad",
  duration: "dabc", durationDesc: "dabc", durationAsc: "cbad",
  codeAsc: "cbad", codeDesc: "dabc"
})) {
  assert.equal(sorter(works, sort).map((work) => work.id).join(""), expected, `ordering for ${sort}`);
}
assert.equal(JSON.stringify(works), snapshot, "sorting must not mutate the source or work records");
{
  const rows = [
    { id: "a", modifiedAt: "2025", releaseDate: null },
    { id: "b", modifiedAt: "2023", releaseDate: "" },
    { id: "c", modifiedAt: "2024" },
    { id: "d", releaseDate: "2022-02-20" },
    { id: "e", releaseDate: "2021-01-10" }
  ];
  assert.equal(sorter(rows, "releaseDesc").map(work => work.id).join(""), "deacb");
  assert.equal(sorter(rows, "releaseAsc").map(work => work.id).join(""), "edacb");
}
{
  // Release days repeat across pages. Within each day the input is already
  // ordered, including equal titles that must retain their source order.
  let reads = 0;
  const rows = Object.freeze(Array.from({ length: 8192 }, (_, id) => {
    const day = id % 84;
    const releaseDate = day ? new Date(Date.UTC(2025, 0, day)).toISOString().slice(0, 10) : "";
    return Object.freeze({
      id, releaseDate, title: `Film ${Math.floor(id / 168)}`,
      get modifiedAt() { reads++; return releaseDate; }
    });
  }));
  const compareTitle = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
  function assertReleaseOrder(source, mode) {
    const expected = [...source].sort((a, b) => {
      if (a.releaseDate === b.releaseDate) {
        return b.modifiedAt.localeCompare(a.modifiedAt) || compareTitle(a.title, b.title);
      }
      if (!a.releaseDate || !b.releaseDate) return a.releaseDate ? -1 : 1;
      return mode === "releaseAsc" ? a.releaseDate.localeCompare(b.releaseDate) : b.releaseDate.localeCompare(a.releaseDate);
    });
    reads = 0;
    const actual = sorter(source, mode);
    assert(actual.length === expected.length && actual.every((row, index) => row === expected[index]),
      `${mode} must retain the exact stable order, including ties and missing dates`);
  }
  const unusualDates = rows.slice(0, 2048).map(({ id, title, releaseDate }) => ({
    title, modifiedAt: String(2025 - id % 7), releaseDate: [releaseDate, "é", "e\u0301"][id % 3]
  }));
  for (const mode of ["releaseAsc", "releaseDesc"]) {
    assertReleaseOrder(rows, mode);
    assert(reads <= rows.length * 3, `${mode} should use linear tie-breaks for ordered days, got ${reads} modifiedAt reads`);
    // Different strings can collate equally without sharing the same tie-break.
    assertReleaseOrder(unusualDates, mode);
  }
}
for (const [mode, field] of [["releaseAsc", "releaseDate"], ["durationDesc", "duration"], ["codeAsc", "code"]]) {
  const reads = new Map();
  const indexed = createWorkSorter({
    metadataForWork: work => ({
      get [field]() {
        reads.set(work, (reads.get(work) || 0) + 1);
        return work[field];
      }
    })
  });
  const ordered = indexed(works, mode);
  assert.deepEqual(ordered, sorter(works, mode));
  assert(ordered.every(work => works.includes(work)), "only the original work references should escape the sorter");
  assert(works.every(work => reads.get(work) === 1), `${mode} must read the derived field only once per work`);
}
{
  const cards = Array.from({ length: 256 }, (_, id) => ({
    id, title: `Title ${id}`, compilation: id % 4 === 2, missingLocal: id % 2 === 1, favorite: id % 8 === 0
  }));
  const descriptions = [];
  const options = {
    isCompilation: work => work.compilation,
    matchesFilter: (work, key) => work[key],
    workSearchText: work => { descriptions.push(work.id); return "Actor Name"; }
  };
  const favorites = selectVisibleWorks(cards, { ...options, query: "  actor  ", filters: ["favorite"] });
  assert.deepEqual(favorites.map(work => work.id), cards.filter(work => work.favorite).map(work => work.id));
  assert.deepEqual(descriptions, favorites.map(work => work.id), "filtered-out cards must not assemble full search text");
  const missing = selectVisibleWorks(cards, { ...options, filters: ["missingLocal"] });
  assert.deepEqual(missing.map(work => work.id), cards.filter(work => work.missingLocal).map(work => work.id));
  const all = selectVisibleWorks(cards, { ...options, showMissingLocalWorks: true, showCompilationWorks: true });
  assert.deepEqual(all, cards);
  assert.notEqual(all, cards, "sorting a visible subset must not mutate the loaded page");
}
{
  let reads = 0;
  const cards = works.map(work => Object.freeze({
    id: work.id, title: work.title, modifiedAt: work.modifiedAt,
    get infoSummary() { reads++; return work; }
  }));
  const source = Object.freeze([...cards, {
    missingLocal: true, get infoSummary() { throw new Error("a hidden card must not prepare a sort key"); }
  }]);
  for (const sortMode of ["releaseDesc", "releaseAsc", "ratingAsc", "ratingDesc", "ratingCountDesc", "popularityDesc"]) {
    reads = 0;
    const result = selectVisibleWorks(source, { sortMode });
    assert.deepEqual(result.map(work => work.id), sorter(works, sortMode).map(work => work.id));
    assert(result.every(work => cards.includes(work)), "sorting must preserve the original visible card references");
    assert(reads <= cards.length, `${sortMode} should read each visible summary at most once, got ${reads}`);
  }
}
{
  // Classification cards are filtered and sorted again after each response.
  // Use different titles, codes, dates and ties on both sides of page boundaries.
  const source = Array.from({ length: 192 }, (_, index) => ({
    id: index, title: `Film ${index * 73 % 193}`, modifiedAt: String(2010 + index % 13),
    code: index % 9 ? `AB-${index % 37}` : "", duration: index % 23, rating: index % 4 ? index % 5 : null,
    ratingCount: index % 7, videos: [{ size: index % 17 }, { size: index % 29 }]
  }));
  const cards = source.map(work => ({
    id: work.id, title: work.title, modifiedAt: work.modifiedAt, videoSize: work.videos[0].size + work.videos[1].size,
    infoSummary: { code: work.code, durationMinutes: work.duration, rating: work.rating, ratingCount: work.ratingCount }
  }));
  const serverOrder = createWorkSorter({ metadataForWork: work => ({ ...work, code: work.code || work.title }) });
  for (const sortMode of ["sizeAsc", "sizeDesc", "durationAsc", "durationDesc", "codeAsc", "codeDesc",
    "ratingAsc", "ratingDesc", "ratingCountDesc", "popularityDesc"]) {
    const expected = serverOrder(source, sortMode).map(work => work.id);
    const actual = selectVisibleWorks(cards, { sortMode }).map(work => work.id);
    assert.deepEqual(actual, expected, `Web and server classification ordering for ${sortMode}`);
    assert.deepEqual(selectVisibleWorks(expected.map(id => cards[id]), { sortMode }).map(work => work.id), expected,
      `a server-sorted page must keep its order for ${sortMode}`);
  }
  assert(cards.every((work, index) => work.id === index), "client ordering preserves the raw card source");
}
{
  let reads = 0;
  const rows = ["2026-12-10T17:00:00+08:00", "2026-12-10T10:00:00Z", "2026-12-10T18:30:00+09:00", "unknown", ""]
    .map((value, index) => ({ id: index, title: "Work " + index, progress: { get updatedAt() { reads++; return value; } } }));
  const sort = createWorkSorter({ progressForWork: work => work.progress });
  for (const select of [() => sort(rows, "progress"), () => selectVisibleWorks(rows, { sortMode: "progress" })]) {
    reads = 0;
    assert.deepEqual(select().map(work => work.id), [1, 2, 0, 3, 4], "progress ordering must compare instants across time zones");
    assert.equal(reads, rows.length, "read each progress timestamp once per sort");
  }
  reads = 0;
  selectVisibleWorks(rows, { sortMode: "title" });
  assert.equal(reads, 0, "other sorts should not prepare progress timestamps");
}
const options = { lightweightInfo: true };
sorter(works, "ratingDesc", options);
assert.equal(metadataOptions, options, "metadata consumers retain lightweight preparation semantics");
titleReads = 0;
const large = Array.from({ length: 10_000 }, (_, index) => ({
  id: index, title: `Film ${index}`, rating: (index * 7919) % 10_000, ratingCount: 1
}));
const samples = [];
for (let iteration = 0; iteration < 4; iteration += 1) {
  const start = performance.now();
  const sorted = sorter(large, "ratingDesc");
  if (iteration) samples.push(performance.now() - start);
  assert.equal(sorted[0].rating, 9999);
  assert.equal(sorted.at(-1).rating, 0);
}
assert.equal(titleReads, 0, "distinct primary ratings must never require title preparation/comparison");
titleReads = 0;
sorter(works, "title");
assert.ok(titleReads <= works.length, "display titles are prepared at most once per work");

for (const lightweightInfo of [false, true]) {
  const reads = new Set();
  let readsAtSort;
  const field = (key, value) => { reads.add(key); return value; };
  const source = works.map(work => ({ ...work, infoSummary: {
    get releaseDate() { return field("releaseDate", work.releaseDate); },
    get rating() { return field("rating", work.rating); },
    get ratingCount() { return field("ratingCount", work.ratingCount); },
    get durationMinutes() { return field("duration", work.duration); },
    get code() { return field("code", work.code); }
  } }));
  const rows = new Map(works.map(work => [work.id, {
    get release_date() { return field("releaseDate", work.releaseDate); },
    get rating() { return field("rating", work.rating); },
    get rating_count() { return field("ratingCount", work.ratingCount); },
    get duration_minutes() { return field("duration", work.duration); },
    get code() { return field("code", work.code); }
  }]));
  const query = createWorkQueryService({
    library: { worksById: new Map(source.map(work => [work.id, work])) },
    actorMovieStamp: () => "actors", workQueryStamp: () => "metadata",
    clampInteger: (value, fallback) => value == null ? fallback : Number(value),
    defaultWorkLimit: source.length, maxWorkLimit: source.length,
    publicWork: work => ({ id: work.id }), workInfoFacetRow: id => rows.get(id),
    prewarmRemoteImagesForWorks: () => {},
    recordPerformanceSpan(label) { if (label === "sort") readsAtSort = [...reads].sort(); }
  });
  const ratings = ["rating", "ratingCount"];
  for (const [sort, expected, fields] of [
    ["releaseDesc", "badc", ["releaseDate"]], ["releaseAsc", "adbc", ["releaseDate"]],
    ["ratingDesc", "badc", ratings], ["ratingAsc", "adbc", ratings],
    ["ratingCountDesc", "cadb", ratings], ["popularityDesc", "adbc", ratings],
    ["durationDesc", "dabc", ["duration"]], ["durationAsc", "cbad", ["duration"]],
    ["codeAsc", "cbad", ["code"]], ["codeDesc", "dabc", ["code"]],
    ["sizeAsc", "cbad", []], ["videos", "cadb", []]
  ]) {
    reads.clear();
    readsAtSort = undefined;
    const url = new URL(`http://fixture/api/people/sort?sort=${sort}`);
    const response = query.listFromWorksPayload(source, url, { facets: { all: source.length } }, { lightweightInfo });
    assert.equal(response.works.map(work => work.id).join(""), expected);
    assert.deepEqual(readsAtSort, fields, `${sort} projects its own sort fields before page hydration (lightweight=${lightweightInfo})`);
  }
}
console.log(`work-sorting: ok (19 orders, missing values/ties, immutable input, sort-specific metadata, 10000 rows: ${samples.map((ms) => ms.toFixed(1)).join("/")}ms)`);
