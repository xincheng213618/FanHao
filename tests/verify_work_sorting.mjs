import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createWorkQueryService } from "../src/modules/fanhao/server/works/work-query-service.js";
import { createWorkSorter } from "../src/modules/fanhao/server/works/work-sorter.js";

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
  let unrelatedReads = 0;
  let readsAtSort;
  const source = works.map(work => ({ ...work, infoSummary: {
    get releaseDate() { return work.releaseDate; },
    get rating() { unrelatedReads++; return work.rating; },
    get ratingCount() { unrelatedReads++; return work.ratingCount; },
    get durationMinutes() { unrelatedReads++; return work.duration; },
    get code() { unrelatedReads++; return work.code; }
  } }));
  const rows = new Map(works.map(work => [work.id, {
    release_date: work.releaseDate,
    get rating() { unrelatedReads++; return work.rating; },
    get rating_count() { unrelatedReads++; return work.ratingCount; },
    get duration_minutes() { unrelatedReads++; return work.duration; },
    get code() { unrelatedReads++; return work.code; }
  }]));
  const query = createWorkQueryService({
    library: { worksById: new Map(source.map(work => [work.id, work])) },
    actorMovieStamp: () => "actors", workQueryStamp: () => "metadata",
    clampInteger: (value, fallback) => value == null ? fallback : Number(value),
    defaultWorkLimit: source.length, maxWorkLimit: source.length,
    publicWork: work => ({ id: work.id }), workInfoFacetRow: id => rows.get(id),
    prewarmRemoteImagesForWorks: () => {},
    recordPerformanceSpan(label) { if (label === "sort") readsAtSort = unrelatedReads; }
  });
  for (const [sort, expected] of [["releaseDesc", "badc"], ["releaseAsc", "adbc"], ["ratingDesc", "badc"]]) {
    unrelatedReads = 0;
    const url = new URL(`http://fixture/api/people/sort?sort=${sort}`);
    const response = query.listFromWorksPayload(source, url, { facets: { all: source.length } }, { lightweightInfo });
    assert.equal(response.works.map(work => work.id).join(""), expected);
    if (sort === "ratingDesc") assert(readsAtSort > 0, "rating-based modes still read their metadata");
    else assert.equal(readsAtSort, 0, "release sorting reads only the release date before building the page");
  }
}
console.log(`work-sorting: ok (19 orders, missing values/ties, immutable input, release-only metadata, 10000 rows: ${samples.map((ms) => ms.toFixed(1)).join("/")}ms)`);
