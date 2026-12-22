import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deriveWorkTraits, mediaClassificationSearch } from "../lib/work-traits.js";
import { createCoreLibraryService } from "../src/modules/fanhao/server/library/core-library-service.js";
import { createLibraryPathServices } from "../src/modules/fanhao/server/library/library-paths.js";
import { createWorkQueryService } from "../src/modules/fanhao/server/works/work-query-service.js";
import { createWorkPresenterService } from "../src/modules/fanhao/server/works/presenter-service.js";
import { createWorkFilterService } from "../src/modules/fanhao/server/works/work-filter-service.js";
import { createCollectionQueryService } from "../src/modules/fanhao/server/user-state/collection-query-service.js";

let checks = 0;
function check(name, callback) {
  try { callback(); } catch (error) { console.error(`work-browse-traits failed: ${name}`); throw error; }
  checks += 1;
}
const tagFilter = (value) => `tag:${encodeURIComponent(value)}`;
function request(filter = "all", extra = {}) {
  const url = new URL("http://fixture/api/works");
  for (const [key, value] of Object.entries({ q: "AB", filter, sort: "title", limit: 2, offset: 0, ...extra })) url.searchParams.set(key, String(value));
  return url;
}
function tagCount(payload, name) {
  return payload.traitFacets.tags.find((item) => item.name === name)?.count || 0;
}
function editionCount(payload, key) {
  return payload.traitFacets.editions.find((item) => item.key === key)?.count || 0;
}

function fixture(count = 50, workHasCoreCover = () => true, reads = null, people = {}) {
  const rows = new Map();
  const works = Array.from({ length: count }, (_, index) => {
    const code = `AB-${100 + index}`;
    const editions = ["-U", "-AI去码", "-C", ""][index % 4];
    const work = {
      id: `work-${index}`, title: code, directoryName: code, personId: "person-one",
      playableCount: index % 3 ? 1 : 0, videoCount: 1, infoCount: 1,
      modifiedAt: `2026-10-${String(index % 20 + 1).padStart(2, "0")}`,
      infoSummary: { code, tags: ["摘要标签"], hasSubtitles: true, rating: 4.5 },
      videos: [{ name: `${code}${editions}.mp4` }]
    };
    if (index % 10 === 0) work.videos.push({ name: `${code}-U-C-4K.mp4` });
    rows.set(work.id, { trait_tags: index % 2 ? ["美少女電影", "戀愛"] : ["單體作品", "眼鏡", "制服,眼镜"] });
    return work;
  });
  const state = {
    stamp: 0, stampReads: 0, reads: 0, fail: false, cacheable: true, depth: 0,
    userStamp: "user", markerReads: 0, sorts: 0
  };
  function scoped(callback) {
    if (!state.depth) state.cacheable = true;
    state.depth += 1;
    let value;
    try { value = callback(); } finally { state.depth -= 1; }
    return { value, cacheable: state.cacheable };
  }
  const workInfoFacetRow = (id) => {
    state.reads += 1;
    if (state.fail) { state.cacheable = false; return null; }
    return rows.get(id) || null;
  };
  const favoriteStateService = {
    isFavoriteWork: (id) => state.favorites?.has(id) ?? (Number(id.split("-").pop()) % 5 === 0),
    publicFavoriteForWork: (id) => state.favorites?.get(id) || null
  };
  const common = {
    favoriteStateService, playbackProgressService: { getWorkProgress: work => state.progress?.get(work.id) || null },
    publicWorkAvailability: (work) => ({ hasMagnet: work.infoSummary?.hasMagnet }), isVrWork: () => false,
    workHasCoreCover, workInfoFacetRow,
    workHasLocalMarker(work, marker) { state.markerReads++; return work.localMarkers?.includes(marker) === true; }
  };
  const library = {
    worksById: new Map(works.map(work => [work.id, work])),
    peopleById: new Map([["person-one", { id: "person-one", name: "Catalog Person" }]])
  };
  const presenter = reads && createWorkPresenterService({
    ...common,
    actorProfileRow: people.actorProfileRow || (() => ({ aliases: ["全宽别名"] })),
    dbBoolOrNull: () => null,
    displayPersonForWork: people.displayPersonForWork || (() => ({ id: "person-merged", name: "Merged Person" })),
    displayWorkTitle: value => String(value || "").replace(/^\[A\]\./, ""),
    firstPresentValue: (...values) => values.find(value => value != null),
    getLibrary: () => library,
    localWorkMarkers: () => [],
    manualCoverStateService: { manualCoverForWork: () => { reads.card += 1; return null; } },
    preferredPersonDisplayName: (_profile, fallback) => fallback,
    proxiedRemoteImageUrl: value => value,
    publicActorProfile: profile => profile,
    publicCoreWorkCover: () => null,
    publicWorkInfoSummary: (row, fallback) => ({ ...fallback, ...row }),
    uniqueTextArray: values => values,
    workInfoFacetRow: (id) => { reads.presenterFacets += 1; return workInfoFacetRow(id); },
    workInfoDetailRow: () => ({ code: "ＤＢ-９８７" })
  });
  const service = createWorkQueryService({
    ...common,
    actorMovieStamp: () => `fixture:${state.stamp}`,
    workQueryStamp: () => { state.stampReads += 1; return `fixture:${state.stamp}`; },
    userStateStamp: () => state.userStamp, peoplePayloadStamp: () => "people",
    recordPerformanceSpan(name) { if (name === "sort") state.sorts++; },
    actorMissingSearchWorks: () => [], rankingMissingSearchWorks: () => [],
    searchPeople: () => ({ exact: [], people: [] }),
    createWorkSearchMatcher: (query) => (work) => work.title.toLowerCase().includes(query),
    clampInteger: (value, fallback, min, max) => value === null || value === "" || !Number.isFinite(Number(value)) ? fallback : Math.max(min, Math.min(max, Math.trunc(Number(value)))),
    defaultWorkLimit: 2, maxWorkLimit: 64,
    enrichLocalWorksWithActorMovieIndex: (values) => values,
    library,
    peopleScopeService: {
      normalize: (scope) => scope === "western" ? "western" : "main",
      workMatches: (work, scope) => scope === "main" || Boolean(work.westernFixture)
    },
    prewarmCoreWorkCovers: () => { if (reads) reads.prewarm += 1; },
    prewarmRemoteImagesForWorks: () => { if (reads) reads.prewarm += 1; },
    publicWork: presenter?.publicWork || (work => ({ id: work.id, title: work.title })),
    createWorkPeopleCountPresenter: presenter?.createWorkPeopleCountPresenter,
    localSearchWorkByCodeKey: () => new Map(works.map((work) => [work.infoSummary.code.replace("-", "").toLowerCase(), work])),
    localWorksByCodePrefix: () => works, fastMissingCodeSearch: () => [],
    storedWorkCodeKey: (value) => String(value).replace(/[^A-Z0-9]/gi, "").toLowerCase(),
    dedupeWorksForDisplay: (values) => values,
    withWorkInfoReadStatus: scoped, workInfoReadCacheable: () => state.cacheable
  });
  return { works, rows, library, state, scoped, workInfoFacetRow, service, filterService: createWorkFilterService(common) };
}

function collectionFor(env) {
  if (env.collection) return env.collection;
  const noop = () => {};
  env.collection = createCollectionQueryService({
    clampInteger: (value, fallback, min, max) => value === null || value === "" || !Number.isFinite(Number(value)) ? fallback : Math.max(min, Math.min(max, Math.trunc(Number(value)))),
    favoriteStateService: {
      favoriteWorks: (folderId) => env.favoriteFolders?.get(folderId) || env.works,
      normalizeFavoriteFolderId: (value) => value,
      publicFavoriteFolders: () => [{ id: "all", count: env.works.length }]
    },
    getLibrary: () => ({ worksById: new Map(env.works.map((work) => [work.id, work])) }),
    maxWorkLimit: 64, recentWatchedDays: 30,
    playbackProgressService: { historyEntries: () => env.works.map((work) => ({ work })) },
    filterWorkList: env.filterService.filter,
    sortWorkList: (works) => [...works].sort((left, right) => left.title.localeCompare(right.title, undefined, { numeric: true })),
    publicWork: (work) => ({ id: work.id, title: work.title, traits: env.filterService.traits(work) }),
    workFacets: env.filterService.facets,
    workInfoFacetRow: env.workInfoFacetRow,
    prewarmCoreWorkCovers: noop, prewarmRemoteImagesForWorks: noop,
    prewarmVideoProbesForWorks: noop, prewarmWorkInfoDetails: noop,
    withWorkInfoReadStatus: env.scoped, workInfoReadCacheable: () => env.state.cacheable,
    workQueryStamp: () => `fixture:${env.state.stamp}`, userStateStamp: () => env.state.userStamp
  });
  return env.collection;
}

const modes = {
  list: ({ service }, url) => service.listPayload(url),
  search: ({ service }, url) => service.searchPayload(url),
  person: ({ works, service }, url) => service.listFromWorksPayload(works, url, { personId: "person-one" }),
  personLight: ({ works, service }, url) => service.listFromWorksPayload(works, url, { personId: "person-one" }, { lightweightInfo: true }),
  favorites: (env, url) => collectionFor(env).favoritesPayload(url),
  history: (env, url) => collectionFor(env).historyPayload(url)
};

check("Jasna version, steps and CQ use one physical copy in every paged view", () => {
  const env = fixture(4);
  const video = (steps, cq) => ({ name: "movie.mp4", jasna: { version: "0.13.1", weights: "model", steps, cq } });
  env.works[0].videos = [video(4, 28), video(8, 21)];
  env.works[1].videos = [video(4, 21), video(4, 21)];
  env.works[2].videos = [{ name: "title-LTX.mp4" }];
  for (const [name, query] of Object.entries(modes)) {
    const all = query(env, request("jasna"));
    assert.equal(all.total, 2, name);
    assert.equal(all.traitFacets.jasna.find(item => item.key === "jasna:steps:4").count, 2);
    const selected = query(env, request("jasna:version:0.13.1,jasna:steps:4,jasna:cq:21"));
    assert.deepEqual(selected.works.map(work => work.id), ["work-1"], name);
    const without28 = query(env, request("jasna:version:0.13.1,jasna:steps:4,not:jasna:cq:28"));
    assert.deepEqual(without28.works.map(work => work.id), ["work-1"], name);
  }
  const excluded = env.service.searchPayload(request("jasna:steps:4,not:jasna:cq:28", { q: "class:ltx" }));
  assert.deepEqual(excluded.works.map(work => work.id), ["work-1"]);
  env.works[3].videos = [video(4, 21)];
  env.state.stamp++;
  assert.equal(env.service.listPayload(request("jasna")).total, 3);
});

check("workbench count projection preserves membership and cursor without card reads", () => {
  const reads = { card: 0, prewarm: 0, presenterFacets: 0 };
  const env = fixture(75, () => true, reads);
  const [first, noVideo, sidecar, vrTag, western, missing] = env.works;
  first.title = "[A].AB-100";
  noVideo.videoCount = 0;
  sidecar.videos = [{ id: "video", name: "AB-102.mp4" }];
  sidecar.infos = [{ id: "subtitle", name: "AB-102.zh-CN.srt" }];
  vrTag.relativePath = "V:\\fixture\\catalog";
  western.westernFixture = true;
  missing.missingLocal = true;
  const params = { sort: "updated", filter: "localOnly", excludeWestern: "1", limit: 4096 };
  const brief = (mode, values = {}) => mode(env, request("localOnly", { ...params, projection: "people-counts", ...values }));
  const list = brief(modes.list, { personQuery: "全宽别名 ＤＢ_９８７" });
  assert.equal(list.rows.length, 72, "projection uses its own bounded page size and skips empty/missing/out-of-scope works");
  assert.equal(list.nextOffset, null);
  assert(list.rows.every(([, personId]) => personId === "person-merged"));
  const byId = new Map(list.rows.map(row => [row[0], row.slice(1)]));
  assert.deepEqual(byId.get(first.id), ["person-merged", 1]);
  assert.deepEqual(byId.get(sidecar.id), ["person-merged", 2]);
  assert.deepEqual(byId.get(vrTag.id), ["person-merged", 4]);
  for (const unlisted of [noVideo, western, missing]) assert.equal(byId.has(unlisted.id), false);

  const search = brief(modes.search, { q: "class:all", personQuery: "ＡＢ_１００" });
  assert.deepEqual(search.rows.filter(([, personId]) => personId), [[first.id, "person-one", 1]],
    "search uses its lightweight person fields and a separate raw person query");
  assert.equal(search.rows.length, list.rows.length, "unmatched person IDs still count towards the all-person total");
  const searchAlias = brief(modes.search, { q: "class:all", personQuery: "全宽别名" });
  assert(searchAlias.rows.every(([, personId]) => !personId), "lightweight search does not acquire full profile aliases");
  assert.deepEqual(reads, { card: 0, prewarm: 0, presenterFacets: 0 });

  env.state.stampReads = 0;
  const regular = (offset, limit = 64) => modes.list(env, request("localOnly", { ...params, limit, offset }));
  const regularRows = [...regular(0).works, ...regular(64).works];
  assert.deepEqual(list.rows.map(([id]) => id), regularRows.filter(work => work.videoCount > 0).map(work => work.id));
  assert(reads.card > 0 && reads.prewarm > 0, "normal cards still use their presentation and prewarm path");
  assert.equal(reads.presenterFacets, 0, "list cards must use the query service's existing traits without repeating the presenter read");
  assert(env.state.stampReads < 40, "preparing a page must not re-read the trait revision for every card");
  assert.equal(regularRows.find(work => work.id === first.id).traits.flags.embeddedChinese, true);
  const regularSearch = modes.search(env, request("localOnly", { ...params, q: "class:all", limit: 5 }));
  assert(regularSearch.works.every(work => work.traits?.flags));
  assert.equal(reads.presenterFacets, 0, "lightweight search cards use the same single traits projection");
  const emptyOffset = regularRows.findIndex(work => work.id === noVideo.id);
  assert.deepEqual(brief(modes.list, { offset: emptyOffset, limit: 1 }), { rows: [], nextOffset: emptyOffset + 1 });
  assert.deepEqual(brief(modes.list, { offset: regularRows.length + 1, limit: 1 }), { rows: [], nextOffset: null });
  assert.equal(brief(modes.list, { sort: "updated", limit: 64 }).rows.length,
    regularRows.slice(0, 64).filter(work => work.videoCount > 0).length, "ordinary page cache does not satisfy projected reads");
});

check("workbench people count resolves each person only once per projection page", () => {
  const workCount = 4096;
  const ownerCount = 128;
  const people = Array.from({ length: 64 }, (_, index) => ({ id: `merged-${index}`, name: `Merged ${index}` }));
  let personReads = 0;
  let profileReads = 0;
  let hasAlias = true;
  const env = fixture(workCount, () => true, { card: 0, prewarm: 0, presenterFacets: 0 }, {
    displayPersonForWork(id) {
      personReads++;
      return people[Number(id.slice(4)) % people.length];
    },
    actorProfileRow(id) {
      profileReads++;
      return { aliases: hasAlias && Number(id.slice(7)) % 2 === 0 ? ["精选别名"] : [] };
    }
  });
  for (const [index, work] of env.works.entries()) work.personId = `raw-${index % ownerCount}`;
  const base = { sort: "updated", projection: "people-counts", excludeWestern: "1", limit: workCount };
  for (const personQuery of ["", "精选别名 ＤＢ_９８７"]) {
    const url = request("localOnly", { ...base, personQuery });
    env.service.listPayload(url);
    const samples = [];
    let rows, nextOffset, signature;
    for (let sample = 0; sample < 7; sample++) {
      personReads = 0;
      profileReads = 0;
      const start = performance.now();
      const page = env.service.listPayload(url);
      const json = JSON.stringify(page);
      samples.push(performance.now() - start);
      signature = createHash("sha256").update(json).digest("hex");
      ({ rows, nextOffset } = page);
    }
    assert.equal(rows.length, workCount);
    assert.equal(nextOffset, null);
    assert.equal(rows.filter(([, id]) => id).length, personQuery ? workCount / 2 : workCount);
    for (const [workId, personId] of rows) {
      const id = Number(workId.slice(5)) % people.length;
      assert.equal(personId, !personQuery || id % 2 === 0 ? people[id].id : "");
    }
    samples.sort((a, b) => a - b);
    console.log(`workbench people counts (${personQuery ? "query" : "no query"}, ${workCount} rows): ${personReads} person reads, ${profileReads} profile reads, median ${samples[3].toFixed(2)}ms, sha256 ${signature}`);
    assert.equal(personReads, ownerCount, "each raw owner must be resolved once per page");
    assert.equal(profileReads, personQuery ? people.length : 0, "profile labels are read once per displayed person only when queried");
  }
  hasAlias = false;
  const updated = env.service.listPayload(request("localOnly", { ...base, personQuery: "精选别名 ＤＢ_９８７" }));
  assert(updated.rows.every(([, id]) => !id), "a later request must see updated aliases even with the same work snapshot");
  people[0].name = "";
  env.works[0].personName = "第一来源标签";
  env.works[ownerCount].personName = "另一来源标签";
  const fallback = env.service.listPayload(request("localOnly", { ...base, personQuery: "第一来源标签" }));
  assert.deepEqual(fallback.rows.filter(([, id]) => id).map(([id]) => id), [env.works[0].id],
    "a missing catalogue name must still match against each individual work's source label");
});

check("favorite title/code search intersects the folder and filters before pagination", () => {
  const env = fixture(130);
  for (const index of [10, 57, 87, 122]) env.works[index].title += " 合成线索";
  env.favoriteFolders = new Map([["later", [env.works[1], env.works[57], env.works[87], env.works[122]]]]);
  env.rows.set("work-122", { ...env.rows.get("work-122"), code: "QZ-987" });
  const read = (q, offset = 0, filter = "all", folder = "later") => collectionFor(env).favoritesPayload(request(filter, { q, offset, limit: 1, folder }));
  assert.deepEqual([0, 1, 2].map(offset => read("合成线索", offset).works[0].id), ["work-57", "work-87", "work-122"]);
  assert.equal(read("合成线索").total, 3);
  assert.equal(read("合成线索", 3).count, 0);
  assert.equal(read("合成线索", 0, "all", "").total, 4);
  assert.deepEqual(read(" ｑｚ_９８７ ").works.map(work => work.id), ["work-122"]);
  assert.equal(read("ｑｚ_９８７").query, "ｑｚ_９８７");
  assert.equal(read("合成线索", 0, tagFilter("眼镜")).total, 1);
  assert.equal(read("不存在的标题").total, 0);
  assert.equal(read("合成线索").total, 3, "cached results must remain separate for different keywords");
  assert.equal(Object.hasOwn(read(""), "query"), false, "unfiltered payloads retain the prior shape");
});

check("summary-only and file-only works count toward the same search facet", () => {
  const { works, service } = fixture(4);
  works[0].infoCount = 0;
  works[1].infoSummary = null;
  Object.assign(works[2], { infoCount: 0, infoSummary: null });
  const search = (filter, offset = 0) => service.searchPayload(request(filter, { q: "class:all", offset }));
  assert.equal(search("all").facets.info, 3);
  assert.deepEqual([0, 2].flatMap(offset => search("info", offset).works.map(work => work.id)), ["work-0", "work-1", "work-3"]);
  assert.deepEqual(search("not:info").works.map(work => work.id), ["work-2"]);
});

check("sidecar cover excludes a local work from missing cover filters", () => {
  const env = fixture(3, () => false);
  env.works[0].infoSummary.imageUrl = "https://c0.jdbstatic.com/covers/fixture/AB-100.jpg";
  env.works[2].missingLocal = true;
  for (const [name, mode] of Object.entries(modes)) {
    const payload = mode(env, request("missingCover"));
    assert.deepEqual(payload.works.map(({ id }) => id), ["work-1"], name);
    assert.equal(payload.facets.missingCover, 1, name);
  }
});

check("bulk filtering, sorting and facet reads reuse the work revision within each pass", () => {
  const env = fixture(2_000);
  const tag = tagFilter("眼镜");
  const listUrl = request(`${tag},rated`, { sort: "ratingDesc" });
  assert.equal(env.service.listPayload(listUrl).total, 1_000);
  assert(env.state.stampReads < 64, `cold list read the work revision ${env.state.stampReads} times`);
  env.state.stampReads = 0;
  assert.equal(env.service.searchPayload(request(tag)).total, 1_000);
  assert(env.state.stampReads < 64, `cold search read the work revision ${env.state.stampReads} times`);

  env.rows.set("work-1", { trait_tags: ["眼镜"], rating: 5, rating_count: 100 });
  env.state.stamp += 1;
  const updated = env.service.listPayload(listUrl);
  assert.equal(updated.total, 1_001);
  assert.equal(updated.works[0].id, "work-1");
  assert.equal(tagCount(updated, "眼镜"), 1_001);
  assert.equal(env.service.searchPayload(request(tag)).total, 1_001);
});

check("classification search is paginated, local-only, and intersects with text and facets", () => {
  const env = fixture(8);
  env.works[0].videos = [{ name: "AB-100-LTXC.mkv", width: 3840, height: 2160 }];
  env.works[1].videos = [{ name: "AB-101-LTX.wmv", width: 1920, height: 1080 }];
  env.works[1].infos = [{ name: "AB-101-LTX.zh-CN.srt" }];
  env.works[1].title += " text fixture";
  env.works[2].videos = [{ name: "AB-102-LTX-4K.mp4", width: 1280, height: 720 }];
  env.works[3].videos = [{ name: "AB-103-4K.mp4", width: 3840, height: 2160 }];
  env.works[3].relativePath = "V:/[A]/AB-103";
  env.works[4].videos = [{ name: "AB-104-LTX.mp4" }];
  env.works[4].missingLocal = true;
  const search = (q, filter = "all", offset = 0) => env.service.searchPayload(request(filter, { q, offset }));
  assert.equal(search("class:all").total, 7);
  assert.deepEqual(search("class:all AB-103").works.map(({ id }) => id), ["work-3"]);
  const subtitledLtx = search("class:all", "ltx,subtitled");
  assert.deepEqual(subtitledLtx.works.map(({ id }) => id), ["work-0", "work-1"]);
  assert.equal(editionCount(subtitledLtx, "subtitled"), 2);
  assert.equal(search("LTX").total, 3);
  assert.deepEqual(search("class:ltx", "all", 2).works.map(({ id }) => id), ["work-2"]);
  assert.deepEqual(search("class:ltx", "formatWmv,quality1080p").works.map(({ id }) => id), ["work-1"]);
  assert.deepEqual(search("class:ltx 720").works.map(({ id }) => id), ["work-2"]);
  for (const text of ["720", "1080", "SSIS-720"]) assert.equal(mediaClassificationSearch(text), null);
  assert.equal(mediaClassificationSearch("720p").key, "quality720p");
  assert.equal(mediaClassificationSearch("class:720").key, "quality720p");
  assert.equal(search("4K").total, 1);
  assert.equal(search("class:ltx AB").total, 3);
  assert.deepEqual(search("class:ltx AB-101").works.map(({ id }) => id), ["work-1"]);
  assert.deepEqual(search("class:ltx text fixture").works.map(({ id }) => id), ["work-1"]);
});

check("every paged view combines A and 4K with LTX exclusion before pagination", () => {
  const env = fixture(7);
  const suffixes = ["-4K", "-LTX-4K", "-4K [LTX 本地]", "-4K", "-1080p", "-4K", "-4K"];
  for (const [index, work] of env.works.entries()) {
    work.localMarkers = index === 3 ? [] : ["A"];
    work.videos = [{ name: `${work.title}${suffixes[index]}.mp4` }];
  }
  env.works[5].videos.push({ name: "AB-105-LTX-1080p.mp4" });
  const search = (filter, offset = 0) => env.service.searchPayload(request(filter, { q: "class:all", limit: 1, offset }));
  const filter = "localMarkedA,quality4k,not:ltx";
  for (const [name, query] of Object.entries(modes)) {
    const page = (value, offset = 0) => query(env, request(value, { limit: 1, offset }));
    const selected = page(filter);
    assert.equal(selected.total, 2, name);
    assert.equal(selected.traitFacets.total, 2, name);
    assert.equal(editionCount(selected, "ltx"), 0, name);
    assert.deepEqual(selected.works.map(work => work.id), ["work-0"], name);
    assert.deepEqual(page(filter, 1).works.map(work => work.id), ["work-6"], name);
    assert.equal(page(`quality4k,not:${tagFilter("制服,眼镜")}`).total, 3, name);
    assert.equal(page("quality4k,not:unknown").total, 6, name);
    assert.equal(page("not:playable").total, 3, name);
    assert.equal(page("ltx,not:ltx").total, 0, name);
  }
  assert.equal(env.filterService.matches(env.works[1], "not:ltx"), false);
  assert.equal(env.filterService.matches(env.works[0], "not:ltx"), true);
  const first = search(filter);
  assert.equal(search("localMarkedA,quality4k").total, 5);
  assert.equal(first.total, 2);
  assert.deepEqual(first.works.map(({ id }) => id), ["work-0"]);
  assert.deepEqual(search(filter, 1).works.map(({ id }) => id), ["work-6"]);
  assert.equal(first.traitFacets.total, 2);
  assert.equal(editionCount(first, "ltx"), 0);
  assert.equal(first.supportsFilterExclusion, true);
  assert.equal(search("localMarkedA,quality4k,nonLtx").total, 2);
  assert.equal(search("localMarkedA,quality4k,not:ltxLocal").total, 4);
  assert.deepEqual(search("quality4k,not:ltx,not:localMarkedA").works.map(({ id }) => id), ["work-3"]);
  assert.equal(search(`quality4k,not:${tagFilter("制服,眼镜")}`).total, 3);
  assert.equal(search("ltx,not:ltx").total, 0);
});

check("excluded favorites and progress refresh with the personal revision", () => {
  for (const [name, query] of Object.entries(modes)) {
    const env = fixture(4);
    env.state.favorites = new Map([["work-0", {}]]);
    env.state.progress = new Map([["work-1", {}]]);
    const ids = () => query(env, request("not:favorite,not:progress")).works.map(work => work.id);
    assert.deepEqual(ids(), ["work-2", "work-3"], name);
    env.state.favorites = new Map([["work-2", {}]]);
    env.state.progress = new Map([["work-3", {}]]);
    env.state.userStamp = "next";
    assert.deepEqual(ids(), ["work-0", "work-1"], name);
  }
});

check("static search filters reuse membership and order across personal revisions", () => {
  let coverReads = 0, missingCover = "";
  const { works, state, service } = fixture(12_000, id => { coverReads++; return id !== missingCover; });
  for (const [index, work] of works.entries()) work.localMarkers = index % 2 ? [] : ["A"];
  const page = offset => service.searchPayload(request("localMarkedA,not:ltx", { q: "class:all", limit: 48, offset }));
  const first = page(0);
  assert.equal(first.total, 6_000);
  assert.equal(first.facets.missingCover, 0);
  assert.equal(coverReads, works.length);
  assert.equal(state.markerReads, works.length);
  assert.equal(state.sorts, 1);
  coverReads = state.markerReads = state.sorts = 0;
  for (let revision = 1; revision <= 10; revision++) {
    state.userStamp = `alice:${revision}`;
    const next = page(revision * 48);
    assert.equal(next.works[0].id, `work-${revision * 96}`);
    assert.equal(next.total, first.total);
    assert.deepEqual(next.facets, first.facets);
    assert.equal(next.traitFacets, first.traitFacets);
  }
  console.log(`static search (12,000 works, 10 personal revisions): ${state.markerReads} marker reads, ${coverReads} cover checks, ${state.sorts} sorts`);
  assert.equal(state.markerReads, 0);
  assert.equal(coverReads, 0);
  assert.equal(state.sorts, 0);
  works[0].localMarkers = [];
  missingCover = works[0].id;
  state.stamp++;
  const changed = page(0);
  assert.equal(changed.total, 5_999);
  assert.equal(changed.facets.missingCover, 1, "updated counts include works outside the filter");
  assert.equal(coverReads, works.length);
  assert.equal(changed.works[0].id, "work-2");
  assert.equal(state.markerReads, works.length);
  assert.equal(state.sorts, 1);
});

check("search membership, facets, cards and progress order follow the current account and revision", () => {
  const { works, state, service } = fixture(5, () => true, { card: 0, prewarm: 0, presenterFacets: 0 });
  const marked = works.slice(0, 4);
  for (const work of marked) work.localMarkers = ["A"];
  const page = (extra = "", sort = "title") => service.searchPayload(request(
    extra ? `localMarkedA,${extra}` : "localMarkedA", { q: "class:all", limit: 5, sort }));
  const ids = extra => page(extra).works.map(work => work.id);
  for (const [stamp, favorite, playing] of [["alice:1", 0, 1], ["alice:2", 2, 3], ["bob:2", 1, 0]]) {
    state.userStamp = stamp;
    state.favorites = new Map([[works[favorite].id, { folderId: stamp }]]);
    state.progress = new Map([[works[playing].id, { updatedAt: stamp }]]);
    if (stamp === "bob:2") state.favorites.set(works[4].id, { folderId: stamp });
    const current = page();
    assert.equal(current.facets.favorite, state.favorites.size);
    assert.equal(current.facets.progress, state.progress.size);
    assert.deepEqual(current.works.map(work => work.favoriteFolderId), marked.map((_, i) => i === favorite ? stamp : ""));
    assert.deepEqual(current.works.map(work => work.progress), marked.map(work => state.progress.get(work.id) || null));
    assert.equal(page("", "progress").works[0].id, works[playing].id);
    for (const [filter, index] of [["favorite", favorite], ["progress", playing]]) {
      assert.deepEqual(ids(filter), [works[index].id]);
      assert.deepEqual(ids(`not:${filter}`), marked.filter((_, i) => i !== index).map(work => work.id));
    }
  }
  const previous = page();
  state.userStamp = "bob:3";
  state.favorites.clear();
  state.progress.clear();
  const cleared = page();
  assert.deepEqual(cleared.facets, { ...previous.facets, favorite: 0, progress: 0 });
  assert.equal(previous.facets.progress, 1, "a refresh cannot mutate a previous response");
  assert(cleared.works.every(work => !work.favorite && !work.progress));
  assert.deepEqual(ids("favorite"), []);
  assert.deepEqual(ids("progress"), []);
});

check("LTX pagination identifies equal-total local index replacements", () => {
  const { works, library, state, service } = fixture(6);
  const setLocal = (work, local) => { work.videos = [{ name: `${work.title}${local ? " [LTX 本地]" : ""}.mp4` }]; };
  for (const [index, work] of works.entries()) setLocal(work, [1, 3, 4].includes(index));
  const page = (offset, extra = {}) => service.searchPayload(request("localOnly", { q: "class:ltx-local", offset, ...extra }));
  const versioned = (offset) => page(offset, { indexRevision: 1 });
  const first = versioned(0);
  const tail = versioned(2);
  assert.match(first.indexRevision, /^[a-f0-9]{64}$/);
  assert.equal(tail.indexRevision, first.indexRevision);
  assert.deepEqual(first.works.map(({ id }) => id), ["work-1", "work-3"]);
  assert.equal(Object.hasOwn(page(0), "indexRevision"), false, "ordinary consumers keep the existing response shape");

  setLocal(works[0], true);
  setLocal(works[1], false);
  library.scannedAt = "2026-12-01T00:00:01.000Z";
  const changedTail = versioned(2);
  assert.equal(changedTail.total, tail.total);
  assert.deepEqual(changedTail.works, tail.works, "membership changes can be invisible in the next page and total");
  assert.notEqual(changedTail.indexRevision, tail.indexRevision, "a local index refresh must change the revision");
  const changedFirst = versioned(0);
  assert.equal(changedFirst.indexRevision, changedTail.indexRevision);
  assert.deepEqual(changedFirst.works.map(({ id }) => id), ["work-0", "work-3"]);

  state.fail = true;
  state.stamp++;
  assert.equal(versioned(0).indexRevision, null, "an incomplete metadata read cannot certify a revision");
  state.fail = false;
  assert.match(versioned(0).indexRevision, /^[a-f0-9]{64}$/);
});

check("classification and opt-in catalogue reads exclude Western works before pagination and facets", () => {
  const { works, rows, service } = fixture(4);
  works[0].westernFixture = true;
  works[0].videos = [{ name: "AB-100-LTX.mp4" }];
  rows.set(works[0].id, { trait_tags: ["Western fixture"] });
  works[1].videos = [{ name: "AB-101-LTX.mp4" }];
  const search = (q, extra = {}) => service.searchPayload(request("all", { q, ...extra }));
  const list = (extra = {}) => service.listPayload(request("all", extra));
  assert.equal(search("AB").total, 4);
  assert.equal(search("AB", { excludeWestern: "1" }).total, 3);
  assert.equal(search("AB").total, 4, "scoped reads must not populate the ordinary search cache");
  assert.deepEqual(search("class:ltx").works.map(({ id }) => id), ["work-1"]);
  assert.deepEqual(search("class:all AB-100").works, []);
  const classified = search("class:all");
  assert.equal(classified.total, 3);
  assert.equal(tagCount(classified, "Western fixture"), 0);
  assert.equal(list({ excludeWestern: "1" }).total, 3);
  assert.equal(list().total, 4);
  assert.deepEqual(list({ scope: "western" }).works.map(({ id }) => id), ["work-0"]);
});

check("a Western exact code does not mask an eligible copy in a scoped search", () => {
  const { works, service } = fixture(3);
  const [westernWork, eligibleWork] = works;
  westernWork.westernFixture = true;
  eligibleWork.title = eligibleWork.directoryName = eligibleWork.infoSummary.code = westernWork.title;
  const q = westernWork.title;
  // The synthetic exact-match index preserves the most recent key.
  works.reverse();
  assert.deepEqual(service.searchPayload(request("all", { q })).works.map(({ id }) => id), [westernWork.id]);
  assert.deepEqual(service.searchPayload(request("all", { q, excludeWestern: "1" })).works.map(({ id }) => id), [eligibleWork.id]);
});

check("relative paths use the deepest configured root and observe root changes", () => {
  const outer = path.resolve("synthetic-library");
  const inner = path.join(outer, "nested");
  const file = path.join(inner, "file.mp4");
  const roots = [`${outer}${path.sep}.`];
  const { relativeFromRoot, rootLabel } = createLibraryPathServices({ libraryRoots: roots });
  assert.equal(relativeFromRoot(file), `${rootLabel(roots[0])}/nested/file.mp4`);
  roots.push(inner);
  assert.equal(relativeFromRoot(file), `${rootLabel(inner)}/file.mp4`);
  assert.equal(relativeFromRoot(inner), rootLabel(inner));
  roots[1] = path.join(outer, "other");
  assert.equal(relativeFromRoot(file), `${rootLabel(roots[0])}/nested/file.mp4`);
  const outside = path.resolve("synthetic-library-other", "outside.mp4");
  assert.equal(relativeFromRoot(outside), outside.replaceAll(path.sep, "/"));
});

check("library hydration preserves natural person order and reads only version-matched video dimensions", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE people(id, name, display_name, folder_path);
      CREATE TABLE work_people(work_id, person_id, role, sort_order);
      CREATE TABLE works(id, code, code_search, title, release_date, duration_minutes, rating, rating_count,
        has_magnet, is_streamable, has_subtitles, javdb_tags_json, director, raw_text, updated_at);
      CREATE TABLE work_external_refs(work_id, provider, url);
      CREATE TABLE person_external_refs(id, person_id, provider, url);
      CREATE TABLE local_works(id, work_id, local_path, source_mtime);
      CREATE TABLE local_files(local_work_id, file_id, file_type, file_path, name, title, ext,
        relative_path, size INTEGER, modified_at, playable, sort_order);
      INSERT INTO people VALUES (1, 'Echo 10', 'Echo 10', NULL), (2, 'Écho 2', 'Écho 2', NULL),
        (3, 'ECHO 2', 'ECHO 2', NULL), (4, 'echo 2', 'echo 2', NULL);
      INSERT INTO work_people VALUES (100, 1, 'actor', 0), (101, 2, 'actor', 0),
        (102, 3, 'actor', 0), (103, 4, 'actor', 0);
      INSERT INTO works(id, code, title) VALUES (100, 'AB-100', 'AB-100'), (101, 'AB-101', 'AB-101'),
        (102, 'AB-102', 'AB-102'), (103, 'AB-103', 'AB-103');
      INSERT INTO local_works VALUES (1, 100, 'fixture/AB-100', 'one'), (2, 101, 'fixture/AB-102', 'one'),
        (3, 102, 'fixture/AB-103', 'one'), (4, 103, 'fixture/AB-101', 'one');
      INSERT INTO local_files VALUES (1, 'stored-1', 'video', 'fixture/AB-100-4K.mp4',
        'AB-100-4K.mp4', 'AB-100', '.mp4', 'fixture/AB-100-4K.mp4', 1234, 'one', 1, 1);
    `);
    const libraryRoots = [];
    const { pathWithinRoot } = createLibraryPathServices({ libraryRoots });
    const pathReads = new Map();
    const rootChecks = new Map();
    const relativePathReads = new Map();
    const service = createCoreLibraryService({
      chooseCover: () => null, compareNaturalName: (a, b) => a.name.localeCompare(b.name),
      emptyLibrary: () => ({ availableRoots: [], missingRoots: [], worksById: new Map(), filesById: new Map(),
        people: [], peopleById: new Map(), totals: {} }),
      fileBase: String, getCoreDb: () => db, hasCoreDb: () => true, libraryRoots,
      normalizePersonSearchValue: String, parseJsonTextArray: () => [], dbBoolOrNull: () => null,
      normalizeWorkCode: String, storedWorkCodeKey: (value) => value || "", looseWorkCodeKey: () => "",
      proxiedRemoteImageUrl: () => "",
      personRecordFromWorks: (entry) => entry, publicRemoteUrl: String,
      relativeFromRoot(value) {
        relativePathReads.set(value, (relativePathReads.get(value) || 0) + 1);
        return String(value);
      },
      registerFiles: (index, files) => files.forEach((file) => index.filesById.set(file.id, file)),
      sourcePathToAbsolute(value) {
        pathReads.set(value, (pathReads.get(value) || 0) + 1);
        return String(value || "");
      },
      pathWithinRoot(value, root) {
        rootChecks.set(value, (rootChecks.get(value) || 0) + 1);
        return pathWithinRoot(value, root);
      },
      uniquePersonNames: (values) => values
    });
    const loadWork = () => service.loadLibrary().worksById.get("100");
    const mediaPath = "fixture/AB-100-4K.mp4";
    const uncached = service.loadLibrary();
    assert.deepEqual(uncached.people.map(({ id }) => id), ["4", "2", "3", "1"],
      "natural sorting puts 2 before 10 and retains local-path order across case and accent ties");
    assert.equal(deriveWorkTraits(uncached.worksById.get("100")).flags.quality4k, true,
      "without a cache the explicit filename remains evidence");
    assert.equal(pathReads.get("fixture/AB-100"), 1, "an indexed work path is normalized once during projection");
    db.exec("CREATE TABLE video_probe_cache(file_id, file_path)");
    assert.equal(loadWork().videos[0].width, undefined, "a legacy optional schema does not block library loading");
    db.exec(`DROP TABLE video_probe_cache;
      CREATE TABLE video_probe_cache(file_id, file_path, source_size INTEGER, source_mtime, schema_version,
        status, probe_json, updated_at);`);
    const insert = db.prepare("INSERT INTO video_probe_cache VALUES (?, ?, ?, ?, 1, 'ok', ?, ?)");
    insert.run("100-1", mediaPath, 1234, "library:one", '{"width":1920,"height":1080,"jasna":{"version":"0.13.1","weights":"model","steps":4}}', "2026-11-01");
    insert.run("other-runtime-id", mediaPath, 1234, "library:older", '{"width":3840,"height":2160}', "2026-11-03");
    insert.run("other-size", mediaPath, 1222, "library:one", '{"width":3840,"height":2160}', "2026-11-03");
    insert.run("bad-json", mediaPath, 1234, "library:one", '{"width":', "2026-11-04");
    insert.run("bad-dimensions", mediaPath, 1234, "library:one", '{"width":"3840","height":2160}', "2026-11-04");
    const current = loadWork();
    assert.equal(current.videos[0].width, 1920);
    assert.equal(current.videos[0].jasna.steps, 4);
    assert.equal(deriveWorkTraits(current).flags.quality1080p, true);
    assert.equal(deriveWorkTraits(current).flags.quality4k, false);
    db.exec("UPDATE local_files SET modified_at = 'new-file-version'");
    assert.equal(loadWork().videos[0].jasna, undefined);
    assert.equal(loadWork().videos[0].width, undefined, "replace invalidates measurements from previous file contents");

    const root = path.resolve("synthetic-library");
    const nestedRoot = path.join(root, "nested");
    const personPath = path.join(nestedRoot, "Echo 10");
    const workPath = path.join(personPath, "AB-104");
    libraryRoots.push(root, nestedRoot);
    db.exec(`INSERT INTO work_people VALUES (104, 2, 'actor', 0), (105, 2, 'actor', 0);
      INSERT INTO works(id,code) VALUES (104,'AB-104'), (105,'AB-105')`);
    const insertLocalWork = db.prepare("INSERT INTO local_works VALUES(?,?,?,'one')");
    insertLocalWork.run(5, 104, workPath);
    insertLocalWork.run(6, 105, path.join(personPath, "AB-105"));
    const nested = service.loadLibrary();
    const work = nested.worksById.get("104");
    assert.deepEqual([work.personId, work.title, work.directoryName, work.relativePath], ["1", "AB-104", "AB-104", workPath],
      "the deepest root supplies the path-derived person ahead of the existing fallback relation");
    assert(nested.peopleById.get("1").sourcePaths.includes(personPath));
    assert.equal(pathReads.get(workPath), 1);
    assert.equal(rootChecks.get(workPath), 1, "the deepest root is found once and reused for person lookup and source path");
    assert.equal(relativePathReads.get(personPath), 1, "works in the same person directory share its display path projection");
    assert.equal(service.localPathPersonName(workPath), "Echo 10", "management readers still accept a work path alone");
    assert.equal(service.localPersonSourcePath(workPath), personPath);

    db.exec(`
      INSERT INTO works(id, code, code_search, title) VALUES (106, 'AB-106', 'ab106', 'Remote work');
      INSERT INTO work_people VALUES (106, 1, 'actor', 0);
      INSERT INTO work_external_refs VALUES (106, 'javdb-video', 'https://example.invalid/v/remote');
    `);
    insertLocalWork.run(7, 106, String.raw`https:\example.invalid\v`);
    insertLocalWork.run(8, 104, "HTTPS://example.invalid/v/already-local");
    const withLegacyUrls = service.loadLibrary();
    assert.deepEqual(withLegacyUrls.peopleById.get("1").sourcePaths, nested.peopleById.get("1").sourcePaths,
      "legacy web URLs must not become folders that block a person rescan");
    assert.equal(withLegacyUrls.worksById.has("106"), false);
    assert.equal(withLegacyUrls.worksById.get("104").relativePath, workPath);
    const missing = service.missingWorksForPerson(withLegacyUrls.peopleById.get("1"));
    assert.deepEqual(missing.map(({ id, missingLocal, javdbUrl }) => [id, missingLocal, javdbUrl]), [
      ["106", true, "https://example.invalid/v/remote"]
    ], "metadata-only works must remain visible as missing local media");

    const updateRaw = db.prepare("UPDATE works SET raw_text = ? WHERE id = 100");
    const cover = "https://cover.example/AB-100.jpg";
    for (const raw of [`title: Recorded work\nimage_url: ${cover}`, JSON.stringify({ cover }), `<movie><thumb>${cover}</thumb></movie>`]) {
      updateRaw.run(raw);
      assert.equal(loadWork().infoSummary.imageUrl, cover, "cold hydration retains the sidecar cover across metadata formats");
    }
    db.exec(`INSERT INTO local_files VALUES (1, 'local-cover', 'image', 'fixture/AB-100.jpg',
      'AB-100.jpg', 'AB-100', '.jpg', 'fixture/AB-100.jpg', 128, 'one', 0, 0)`);
    assert.equal(loadWork().infoSummary.imageUrl, "", "a local image still suppresses the sidecar cover URL");
  } finally {
    db.close();
  }
});

for (const [mode, call] of Object.entries(modes)) {
  check(`${mode}: full result facets, compact metadata and page projection agree`, () => {
    const env = fixture();
    const payload = call(env, request());
    assert.equal(payload.total, 50);
    assert.equal(payload.count, 2);
    assert.equal(payload.traitFacets.total, 50);
    assert.equal(tagCount(payload, "摘要标签"), 50);
    assert.equal(tagCount(payload, "单体作品"), 25);
    assert.equal(tagCount(payload, "美少女电影"), 25);
    assert.equal(tagCount(payload, "眼镜"), 25);
    assert.equal(editionCount(payload, "uncensored"), 28);
    assert.equal(editionCount(payload, "uncensoredAi"), 13);
    assert.equal(editionCount(payload, "subtitled"), 15);
    assert.equal(editionCount(payload, "quality4k"), 5);
    assert.deepEqual(payload.works.map((work) => work.id), ["work-0", "work-1"]);
    assert.ok(payload.works[0].traits.tags.includes("单体作品"));
    assert.ok(payload.works[0].traits.tags.includes("摘要标签"));
    assert.equal(payload.works[1].traits.flags.uncensoredAi, true);
    assert.deepEqual(payload.works[1].traits.editions.map(({ key }) => key), ["uncensoredAi", "formatMp4"]);
    assert.ok(payload.works[0].traits.editions.every(({ evidence }) => evidence.length > 0));
  });

  check(`${mode}: canonical tag filters and AND combinations`, () => {
    const env = fixture();
    assert.equal(call(env, request(tagFilter("单体作品"))).total, 25);
    assert.equal(call(env, request(tagFilter("單體作品"))).total, 25);
    assert.equal(call(env, request(`${tagFilter("眼镜")},uncensored`)).total, 15);
    assert.equal(call(env, request(`${tagFilter("眼镜")},uncensoredAi`)).total, 0);
    assert.equal(call(env, request(`${tagFilter("眼镜")},uncensored,quality4k,playable`)).total, 3);
    assert.equal(call(env, request("uncensoredAi")).total, 13);
    const reduced = call(env, request(tagFilter("眼镜")));
    assert.equal(reduced.traitFacets.total, 25);
    assert.equal(tagCount(reduced, "眼镜"), 25);
    assert.equal(tagCount(reduced, "美少女电影"), 0);
  });

  check(`${mode}: equivalent tag spellings share counts and edits invalidate the selection`, () => {
    const env = fixture();
    env.rows.get("work-0").trait_tags.push("Camera Lens", "CAMERA LENS");
    env.rows.get("work-2").trait_tags.push("camera lens");
    env.rows.get("work-3").trait_tags.push("CAMERA LENS");
    const selected = () => call(env, request(`${tagFilter("ＣＡＭＥＲＡ   lens")},${tagFilter("眼鏡")}`));
    const both = selected();
    assert.deepEqual(both.works.map(work => work.id), ["work-0", "work-2"]);
    assert.deepEqual(both.traitFacets.tags.filter(tag => tag.name.toLowerCase() === "camera lens"),
      [{ name: "Camera Lens", count: 2 }]);
    env.rows.get("work-0").trait_tags = ["眼鏡"];
    env.state.stamp++;
    const fresh = selected();
    assert.deepEqual(fresh.works.map(work => work.id), ["work-2"]);
    assert.equal(tagCount(fresh, "camera lens"), 1);
  });

  check(`${mode}: commas in labels remain one encoded filter token`, () => {
    const env = fixture();
    const payload = call(env, request(`${tagFilter("制服,眼镜")},uncensored`));
    assert.equal(payload.total, 15);
    assert.equal(tagCount(payload, "制服,眼镜"), 15);
    assert.equal(call(env, request(tagFilter("制服"))).total, 0);
    assert.equal(call(env, request("tag:%E7%")).total, 0);
  });

  check(`${mode}: literal URI escapes and percent signs decode only once`, () => {
    const env = fixture();
    env.rows.get("work-0").trait_tags.push("制服,%2C", "100%自然");
    assert.equal(call(env, request(tagFilter("制服,%2C"))).total, 1);
    assert.equal(call(env, request(tagFilter("制服,,"))).total, 0);
    assert.equal(call(env, request(tagFilter("100%自然"))).total, 1);
  });

  check(`${mode}: a genuinely empty library returns empty trait facets`, () => {
    const empty = call(fixture(0), request());
    assert.equal(empty.total, 0);
    assert.equal(empty.count, 0);
    assert.deepEqual(empty.works, []);
    assert.deepEqual(empty.traitFacets, { tags: [], editions: [], total: 0 });
  });

  check(`${mode}: offsets and empty pages do not alter full result counts`, () => {
    const env = fixture();
    const page = call(env, request("all", { offset: 2, limit: 3 }));
    assert.equal(page.offset, 2);
    assert.equal(page.limit, 3);
    assert.equal(page.count, 3);
    assert.deepEqual(page.works.map((work) => work.id), ["work-2", "work-3", "work-4"]);
    assert.equal(tagCount(page, "眼镜"), 25);
    const beyond = call(env, request("all", { offset: 60 }));
    assert.equal(beyond.count, 0);
    assert.equal(beyond.total, 50);
    assert.equal(beyond.traitFacets.total, 50);
    const none = call(env, request(tagFilter("不存在")));
    assert.equal(none.count, 0);
    assert.equal(none.total, 0);
    assert.deepEqual(none.traitFacets, { tags: [], editions: [], total: 0 });
  });

  check(`${mode}: successful same-stamp traits reuse and metadata stamp invalidation`, () => {
    const env = fixture();
    const first = call(env, request());
    const before = env.state.reads;
    const again = call(env, request());
    assert.strictEqual(again.traitFacets, first.traitFacets);
    if (["list", "search"].includes(mode)) assert.equal(env.state.reads, before);
    env.rows.get("work-0").trait_tags = ["新入库类别"];
    env.state.stamp += 1;
    const fresh = call(env, request());
    assert.equal(tagCount(fresh, "眼镜"), 24);
    assert.equal(tagCount(fresh, "新入库类别"), 1);
    assert.ok(fresh.works[0].traits.tags.includes("新入库类别"));
    assert.notStrictEqual(fresh.traitFacets, first.traitFacets);
    assert.ok(env.state.reads > before);
  });

  check(`${mode}: failed initial metadata read retries at the same stamp`, () => {
    const env = fixture();
    env.state.fail = true;
    const unavailable = call(env, request(tagFilter("眼镜")));
    assert.equal(unavailable.total, 0);
    env.state.fail = false;
    const recovered = call(env, request(tagFilter("眼镜")));
    assert.equal(recovered.total, 25, "same-stamp recovery must not retain an empty filtered source after a trait metadata failure");
    assert.equal(tagCount(recovered, "眼镜"), 25);
    assert.ok(recovered.works.every((work) => work.traits.tags.includes("眼镜")));
  });

  check(`${mode}: magnet availability includes local works and requires explicit true`, () => {
    const env = fixture();
    const states = [true, false, null, undefined, "true", 1];
    for (const [index, work] of env.works.entries()) {
      work.infoSummary.hasMagnet = states[index % states.length];
      work.infoSummary.tags.push("含磁链");
      work.missingLocal = index % 4 === 0;
    }
    const all = call(env, request("all"));
    assert.equal(all.facets.hasMagnet, 9);
    assert.equal(tagCount(all, "含磁链"), 0, "availability labels never become content chips");
    const magnet = call(env, request("hasMagnet"));
    assert.equal(magnet.total, 9);
    assert.equal(magnet.count, 2);
    assert.equal(magnet.traitFacets.total, 9);
    assert.equal(call(env, request("hasMagnet,localOnly")).total, 4);
    assert.equal(call(env, request("hasMagnet,missingLocal")).total, 5);
    assert.equal(call(env, request(`hasMagnet,${tagFilter("眼镜")},uncensored`)).total, 6);
    assert.equal(call(env, request("hasMagnet,quality4k")).total, 2);
    assert.equal(call(env, request(`hasMagnet,${tagFilter("美少女电影")}`)).total, 0);
    for (let index = 0; index < states.length; index += 1) assert.equal(env.filterService.matches(env.works[index], "hasMagnet"), index === 0);
  });
}

check("independent filter service uses exactly the same traits and AND selection", () => {
  const env = fixture();
  const fromQuery = env.service.listPayload(request("all", { limit: 64 }));
  assert.deepEqual(env.filterService.traitFacets(env.works), fromQuery.traitFacets);
  for (const filter of [tagFilter("眼镜"), `${tagFilter("制服,眼镜")},uncensored`, "uncensoredAi", "uncensored", "subtitled", "quality4k", `${tagFilter("眼镜")},quality4k,playable`]) {
    const expected = env.service.listPayload(request(filter, { limit: 64 })).works.map((work) => work.id).sort();
    assert.deepEqual(env.filterService.filter(env.works, filter).map((work) => work.id).sort(), expected);
  }
  assert.deepEqual(env.filterService.filters(`${tagFilter("制服,眼镜")},uncensored,uncensored`), [tagFilter("制服,眼镜"), "uncensored"]);
  assert.equal(env.filterService.traits(env.works[3]).flags.subtitled, false, "JavDB availability.hasSubtitles is not local subtitle evidence");
});

console.log(`work-browse-traits: ok (${checks} integration checks: 50-work list/search/person/favorites/history paging, compact metadata, filters, magnets, counters and recovery)`);
