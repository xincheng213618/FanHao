import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setImmediate as immediate } from "node:timers/promises";
import { createWorkQueryService } from "../src/modules/fanhao/server/works/work-query-service.js";
import { createWorkPresenterService } from "../src/modules/fanhao/server/works/presenter-service.js";
import { importWorkServiceCopy } from "./fixtures/work-service-copy.mjs";

const args = process.argv.slice(2);
assert.ok(args.every(value => value === "--weak-owner"));
const sourceUrl = new URL("../src/modules/fanhao/server/people/person-detail-service.js", import.meta.url);
// Expose accounting only. The cache admission and eviction policy stays live.
const source = fs.readFileSync(sourceUrl, "utf8");
const hook = "detailPayload,";
const copy = source.replace(hook, `cacheSnapshot() {
      let pages = 0, references = 0; const owners = [];
      for (const [key, source] of detailSourceCache) {
        if (!source) continue;
        owners.push({ key, keys: [...source.pageCache.keys()] }); pages += source.pageCache.size;
        for (const page of source.pageCache.values()) {
          references += page.works.length;
        }
      }
      return { sources: detailSourceCache.size, pages, references, owners, budget: detailPageBudget.diagnostics() };
    },
    weakPageOwner: key => new WeakRef(detailSourceCache.get(key).pageCache),
${hook}`);
const { createPersonDetailService } = await importWorkServiceCopy(sourceUrl, copy);
const server = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
const clampCode = server.slice(server.indexOf("function clampInteger("), server.indexOf("function allWorks("));
const clampInteger = new Function(clampCode + "\nreturn clampInteger;")();

function fixture(count = 120) {
  const state = { user: "alice:1", works: "works:1", people: "people:1", visibility: "visible:1", failAt: 0 };
  const target = { state, publicWorks: 0, sources: 0, pageCalls: 0, covers: 0, remotes: 0 };
  const works = Array.from({ length: count }, (_, i) => ({ id: String(i + 1), personId: "p0", title: `Title ${String(count - i).padStart(5, "0")}`,
    directoryName: `Work ${i}`, relativePath: `fixture/${i}`, modifiedAt: `2026-01-${String(i % 28 + 1).padStart(2, "0")}`,
    videos: [], images: [], infos: [], coverId: `cover-${i}`, playableCount: i % 2, infoCount: 1,
    infoSummary: { code: `CODE-${i}`, releaseDate: i % 2 ? "2025-01-01" : "2024-01-01", rating: i % 3 ? 4.2 : null, actors: ["Synthetic"] } }));
  const people = new Map(Array.from({ length: 132 }, (_, i) => [`p${i}`, { id: `p${i}`, name: `Person ${i}`, works: works.map(work => work.id), sourcePaths: ["fixture"] }]));
  const library = { scannedAt: "scan:1", worksById: new Map(works.map(work => [work.id, work])), peopleById: people };
  const favorite = { isFavoriteWork: id => Number(id) % 2 === (state.user.startsWith("alice") ? 0 : 1),
    publicFavoriteForWork(id) { return this.isFavoriteWork(id) ? { folderId: state.user, folderName: "Fixture" } : null; } };
  const progress = { getWorkProgress: work => Number(work.id) % 3 ? null : { workId: work.id, updatedAt: "2026", owner: state.user }, getVideoProgress: () => null };
  const presenter = createWorkPresenterService({
    getLibrary: () => library, displayPersonForWork: id => people.get(id), actorProfileRow: () => null, publicActorProfile: () => null,
    publicActorProfileSnapshot: () => ({ profile: null, avatar: null }), isGPerson: () => false,
    publicCoreWorkCover: id => ({ coverUrl: `/fixture-cover/${id}` }), manualCoverStateService: { manualCoverForWork: () => null },
    favoriteStateService: favorite, playbackProgressService: progress, localWorkMarkers: () => [], displayWorkTitle: value => value || "",
    publicWorkInfoSummary: (_row, fallback) => fallback || null, publicWorkInfoMetadata: () => { throw Error("list must not load full metadata"); },
    workInfoDetailRow: () => { throw Error("lightweight person lists must not load detail rows"); },
    uniqueTextArray: value => [...new Set(value || [])], dbBoolOrNull: value => value == null ? null : Boolean(Number(value)),
    firstPresentValue: (...values) => values.find(value => value != null) ?? null, proxiedRemoteImageUrl: value => value || ""
  });
  const scope = { normalize: value => value === "western" ? "western" : "main", personMatches: () => true, workMatches: () => true };
  const query = createWorkQueryService({ library, actorMovieStamp: () => "actor:1", workQueryStamp: () => state.works,
    peoplePayloadStamp: () => state.people, userStateStamp: () => state.user, clampInteger, defaultWorkLimit: 48, maxWorkLimit: 16000,
    favoriteStateService: favorite, playbackProgressService: progress, peopleScopeService: scope,
    isVrWork: () => false, workHasCoreCover: () => true, workHasLocalMarker: () => false, workInfoFacetRow: () => null,
    publicWork(...args) { target.publicWorks++; if (state.failAt === target.publicWorks) throw new Error("synthetic presenter failure"); return presenter.publicWork(...args); },
    prewarmCoreWorkCovers: () => { target.covers++; }, prewarmRemoteImagesForWorks: () => { target.remotes++; },
    workClassificationService: { visibilityStamp: () => state.visibility, filterForRequest: rows => rows }
  });
  const service = createPersonDetailService({ library, maxActorAvatarBytes: 1024, peoplePayloadStamp: () => state.people, workQueryStamp: () => state.works,
    userStateStamp: () => state.user, mergedPersonRecord: value => value,
    resolveLibraryPersonByPublicId: id => { target.sources++; return people.get(id); }, corePersonFallbackRecord: () => null,
    mergedActorMovieRows: () => [], coreMissingWorksForPerson: () => [], missingActorWorksForPerson: () => [],
    enrichLocalWorksWithActorMovieInfo: value => value, dedupeWorksForDisplay: value => value, workCodeKeySetForWorks: () => new Set(),
    storedWorkCodeKey: value => String(value || ""), publicPerson: presenter.publicPerson, peopleScopeService: scope,
    workQueryService: { ...query, listFromWorksPayload(...args) { target.pageCalls++; return query.listFromWorksPayload(...args); } }
  });
  return Object.assign(target, { library, service,
    read(person = "p0", params = {}) { return service.detailPayload(person, new URL("http://fixture/person?" + new URLSearchParams({ limit: "48", ...params }))); } });
}
function bounded(target) {
  const snapshot = target.service.cacheSnapshot();
  assert.ok(snapshot.sources <= 128); assert.ok(snapshot.references <= 8192, `person pages retain ${snapshot.references} references, exceeding 8192`);
  assert.equal(snapshot.references, snapshot.budget.weight); assert.equal(snapshot.pages, snapshot.budget.entries);
  assert.ok(snapshot.owners.every(owner => owner.keys.length <= 12));
  return snapshot;
}

if (args.includes("--weak-owner")) {
  assert.equal(typeof global.gc, "function");
  const target = fixture(60); target.read();
  const owner = target.service.weakPageOwner("main:p0");
  for (let i = 1; i <= 128; i++) target.read(`p${i}`);
  const snapshot = bounded(target); assert.ok(!snapshot.owners.some(value => value.key === "main:p0"));
  let collected = false;
  for (let i = 0; i < 12; i++) { await immediate(); global.gc(); if (!owner.deref()) { collected = true; break; } }
  assert.ok(collected, "the shared page budget must not keep an evicted person's page owner alive");
  console.log(JSON.stringify({ ok: true, evictedOwnerCollected: true }));
} else {
  const large = fixture(16000);
  const sorts = ["title", "updated", "videos", "progress", "releaseDesc", "releaseAsc", "ratingDesc", "ratingAsc", "ratingCountDesc", "popularityDesc", "sizeDesc", "durationDesc"];
  for (const sort of sorts) assert.equal(large.read("p0", { limit: "16000", sort }).count, 16000);
  const currentLarge = bounded(large);
  assert.equal(currentLarge.references, 0); assert.equal(currentLarge.pages, 0);
  const largePageCalls = large.pageCalls;
  large.read("p0", { limit: "16000", sort: "title" }); assert.equal(large.pageCalls, largePageCalls + 1);
  const hot = large.read(); const smallCalls = large.pageCalls;
  large.read("p0", { limit: "16000", sort: "title" });
  const beforeHot = large.pageCalls; assert.equal(large.read().works, hot.works);
  assert.equal(large.pageCalls, beforeHot); assert.equal(beforeHot, smallCalls + 1);

  const ordinary = fixture(240);
  for (const sort of sorts) ordinary.read("p0", { sort });
  assert.equal(bounded(ordinary).pages, 12);
  const touch = ordinary.read("p0", { sort: "title" });
  ordinary.read("p0", { sort: "durationAsc" });
  const pageCalls = ordinary.pageCalls; assert.equal(ordinary.read("p0", { sort: "title" }).works, touch.works);
  assert.equal(ordinary.pageCalls, pageCalls);
  ordinary.read("p0", { sort: "updated" }); assert.equal(ordinary.pageCalls, pageCalls + 1);

  // Global LRU across person owners: the fourth 2048-row page fills the budget.
  const global = fixture(4096);
  const first = global.read("p0", { limit: "2048" });
  for (let i = 1; i < 4; i++) global.read(`p${i}`, { limit: "2048" });
  assert.equal(bounded(global).references, 8192);
  assert.equal(global.read("p0", { limit: "2048" }).works, first.works);
  global.read("p4", { limit: "2048" });
  const keys = bounded(global).owners.filter(owner => owner.keys.length).map(owner => owner.key);
  assert.ok(keys.includes("main:p0")); assert.ok(!keys.includes("main:p1"));

  for (const key of ["scan", "works", "people"]) {
    if (key === "scan") ordinary.library.scannedAt += ":next"; else ordinary.state[key] += ":next";
    ordinary.read(); const snapshot = bounded(ordinary); assert.equal(snapshot.sources, 1); assert.equal(snapshot.pages, 1); assert.equal(snapshot.references, 48);
  }
  for (const [key, value] of [["user", "bob:1"], ["visibility", "visible:2"], ["user", "alice:1"]]) {
    ordinary.state[key] = value;
    const result = ordinary.read("p0", { filter: "favorite" });
    assert.ok(result.works.every(work => work.favorite && work.favoriteFolderId === ordinary.state.user)); bounded(ordinary);
  }
  for (const params of [{ year: "2024" }, { year: "2025", filter: "rated" }, { offset: "99999" }, { limit: "bad", offset: "bad" },
    { scope: "western" }, { includeMissingLocal: "0", includeCompilation: "0" }]) ordinary.read("p0", params);
  assert.equal(ordinary.read("unknown-person"), null);

  const evict = fixture(60);
  for (let i = 0; i < 128; i++) evict.read(`p${i}`);
  evict.read("p0"); evict.read("p128");
  const released = bounded(evict); assert.equal(released.sources, 128); assert.equal(released.pages, 128); assert.equal(released.references, 128 * 48);
  assert.ok(released.owners.some(owner => owner.key === "main:p0"));
  assert.ok(!released.owners.some(owner => owner.key === "main:p1"), "source LRU touches survive while evicted source pages unregister");
  evict.read("unknown-person");
  assert.equal(bounded(evict).pages, 127, "negative source entries also release the evicted positive source's page budget");
  const empty = fixture(0);
  for (let person = 0; person < 128; person++) for (const sort of sorts) empty.read(`p${person}`, { sort });
  const emptySnapshot = bounded(empty); assert.equal(emptySnapshot.pages, 128 * 12); assert.equal(emptySnapshot.references, 0);
  empty.read("p128"); assert.equal(bounded(empty).sources, 128); assert.equal(empty.service.cacheSnapshot().pages, 127 * 12 + 1);

  const failure = fixture(120);
  failure.state.failAt = 10;
  assert.throws(() => failure.read(), /synthetic presenter failure/);
  assert.equal(failure.service.cacheSnapshot().pages, 0);
  failure.state.failAt = 0;
  failure.read(); assert.equal(bounded(failure).pages, 1);
  const weak = execFileSync(process.execPath, ["--expose-gc", fileURLToPath(import.meta.url), "--weak-owner"], { encoding: "utf8" }).trim();
  assert.equal(JSON.parse(weak).evictedOwnerCollected, true);
  console.log(JSON.stringify({ ok: true,
    currentLargeReferences: currentLarge.references, pageReferenceBudget: 8192, ordinaryPageLimit: 12,
    sourceLimit: released.sources, emptyPages: emptySnapshot.pages, evictedOwnerCollected: true }));
}
