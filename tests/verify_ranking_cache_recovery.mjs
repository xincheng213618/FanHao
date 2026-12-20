import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRankingService } from "../src/modules/fanhao/server/catalog/ranking-service.js";
import { routeCatalogApi } from "../src/modules/fanhao/server/catalog/routes.js";
import { createWorkQueryService } from "../src/modules/fanhao/server/works/work-query-service.js";
import { createFanhaoDependencies } from "../src/modules/fanhao/server/composition.js";

// Actual ranking queries and SQLite, synthetic metadata only. Failed reads
// must keep their existing response fallback while remaining retryable.
assert.ok(process.argv.slice(2).every(value => value === "--legacy-poison"));
let createRanking = createRankingService;
if (process.argv.includes("--legacy-poison")) {
  let source = fs.readFileSync(new URL("../src/modules/fanhao/server/catalog/ranking-service.js", import.meta.url), "utf8");
  for (const [current, previous] of [
    ["if (cacheable) {", "if (true) {"],
    ["if (source.cacheable) {", "if (true) {"],
    ["if (source.cacheable && workInfoReadCacheable() !== false) cachePage(pageCacheKey, payload);", "cachePage(pageCacheKey, payload);"],
    ["if (cacheable) rankingMissingSearchCache = { stamp, works };", "rankingMissingSearchCache = { stamp, works };"]
  ]) {
    assert.equal(source.split(current).length, 2);
    source = source.replace(current, previous);
  }
  createRanking = new Function(source.replace("export function createRankingService", "function createRankingService") + "\nreturn createRankingService;")();
}
const databases = [];
const warnings = [], originalWarn = console.warn;
console.warn = (...args) => warnings.push(args);
let comparisons = 0;
try {
  for (const phase of ["prepare", "all"]) for (const kind of ["list", "missing", "cover"]) {
    const actual = fixture(createRanking), expected = fixture(createRankingService);
    actual.state.failure = { phase, kind };
    const read = kind === "missing" ? value => value.service.missingSearchWorks() : value => value.page();
    const fallback = read(actual);
    if (kind === "cover") assert.equal(fallback.count, 6, "a temporary cover error still returns the complete ranking list");
    else assert.equal(Array.isArray(fallback) ? fallback.length : fallback.count, 0);
    actual.state.failure = null;
    const recovered = read(actual);
    assert.deepEqual(recovered, read(expected), "a transient ranking read failure must not poison the same-stamp cache"); comparisons++;
    if (kind === "cover") assert.ok(recovered.works.every(work => work.remoteCoverUrl));
    const calls = { ...actual.counts };
    assert.equal(read(actual), recovered, "successful same-owner responses still reuse the cache");
    assert.deepEqual(actual.counts, calls);
    if (kind !== "missing") {
      assert.deepEqual(actual.page({ offset: "2", missing: "1" }), expected.page({ offset: "2", missing: "1" })); comparisons++;
    }
  }
  for (const phase of ["prepare", "all"]) {
    const actual = fixture(createRanking), expected = fixture(createRankingService);
    actual.state.failure = { phase, kind: "cover" };
    const partial = actual.service.missingSearchWorks(); assert.equal(partial.length, 6);
    assert.ok(partial.every(work => !work.remoteCoverUrl));
    actual.state.failure = null;
    const recovered = actual.service.missingSearchWorks();
    assert.deepEqual(recovered, expected.service.missingSearchWorks()); comparisons++;
    const calls = { ...actual.counts };
    assert.equal(actual.service.missingSearchWorks(), recovered);
    assert.deepEqual(actual.counts, calls);
  }
  for (const phase of ["prepare", "all"]) for (const kind of ["missing", "cover"]) {
    const actual = fixture(createRanking), expected = fixture(createRankingService);
    const search = searchReader(actual), cold = searchReader(expected);
    actual.state.failure = { phase, kind };
    const first = search(); assert.equal(first.count, kind === "cover" ? 1 : 0);
    actual.state.failure = null;
    const recovered = search();
    assert.deepEqual(recovered, cold(), "text-search source/page caches must also release a failed ranking fallback"); comparisons++;
    const calls = { ...actual.counts };
    assert.equal(search(), recovered);
    assert.deepEqual(actual.counts, calls);
  }
  const actual = fixture(createRanking), expected = fixture(createRankingService);
  for (const phase of ["prepare", "all"]) {
    const direct = fixture(createRanking), cold = fixture(createRankingService);
    direct.state.failure = { phase, kind: "list" };
    assert.deepEqual(direct.service.rows("top", "y2025"), []);
    direct.state.failure = null;
    const recovered = direct.service.rows("top", "y2025");
    assert.deepEqual(recovered, cold.service.rows("top", "y2025")); comparisons++;
    assert.equal(direct.service.rows("top", "y2025"), recovered);
    const warm = fixture(createRanking);
    warm.state.failure = { phase, kind: "list" }; warm.service.prewarm();
    warm.state.failure = null; warm.service.prewarm();
    assert.deepEqual(warm.page(), cold.page()); comparisons++;
  }
  const noWorks = fixture(createRanking, 0);
  const noMissing = noWorks.service.missingSearchWorks(); assert.equal(noMissing.length, 0);
  const noMissingReads = noWorks.counts.missing;
  assert.equal(noWorks.service.missingSearchWorks(), noMissing);
  assert.equal(noWorks.counts.missing, noMissingReads, "a successful empty missing-work result remains reusable");
  // Failure in a later cover batch must not cache an incomplete earlier result.
  const many = fixture(createRanking, 405), manyExpected = fixture(createRankingService, 405);
  many.state.failure = { phase: "all", kind: "cover", at: 2 };
  const partial = many.page(); assert.equal(partial.count, 405);
  assert.equal(partial.works.filter(work => work.remoteCoverUrl).length, 205);
  many.state.failure = null;
  assert.deepEqual(many.page(), manyExpected.page()); comparisons++;
  const wideCovers = fixture(createRanking, 250);
  wideCovers.state.db.exec(`
    CREATE INDEX fanhao_images.idx_images_owner ON images(owner_type, owner_id, kind);
    UPDATE fanhao_images.images SET remote_url=NULL WHERE owner_id IN (2, 3);
    UPDATE fanhao_images.images SET source='manual' WHERE owner_id IN (3, 4);
    WITH RECURSIVE copies(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM copies WHERE n<39)
    INSERT INTO fanhao_images.images(owner_id, owner_type, kind, source, remote_url)
      SELECT w.id,'work','cover',CASE WHEN w.id=3 THEN 'manual' ELSE 'javdb_rankings' END,
        printf('https://fixture.invalid/%d/alternative/%d.jpg', w.id, n)
      FROM works w CROSS JOIN copies;
  `);
  const selected = wideCovers.service.rows("top", "y2025");
  assert.equal(wideCovers.counts.coverRows, 250, "a wide indexed ranking must return only one candidate per work");
  assert.equal(wideCovers.counts.cover, 2, "cover batches retain the existing 200-work boundary");
  assert.equal(selected[1].image_url, "", "a preferred NULL URL must not fall back to a later one");
  assert.equal(selected[2].image_url, "", "a fallback NULL URL must remain the first fallback");
  assert.match(selected[3].image_url, /4\/alternative\/1\.jpg$/, "the ranking source outranks an earlier manual row");
  wideCovers.service.invalidateSearch();
  wideCovers.state.failure = { phase: "all", kind: "cover", at: wideCovers.counts.cover + 2 };
  const partialWide = wideCovers.service.rows("top", "y2025");
  assert.equal(partialWide[0].image_url, selected[0].image_url);
  assert.equal(partialWide[249].image_url, "", "a failed optimized batch must keep the original partial fallback");
  wideCovers.state.failure = null;
  assert.deepEqual(wideCovers.service.rows("top", "y2025"), selected, "the partial result must permit same-stamp recovery");
  // A legacy owner index with an incompatible layout must keep the bulk selector.
  wideCovers.state.db.exec(`DROP INDEX fanhao_images.idx_images_owner;
    CREATE INDEX fanhao_images.idx_images_owner ON images(source)`);
  wideCovers.service.invalidateSearch();
  const copied = wideCovers.counts.coverRows;
  assert.deepEqual(wideCovers.service.rows("top", "y2025"), selected);
  assert.equal(wideCovers.counts.coverRows - copied, 10_000);
  comparisons += 2;
  // Native closed-connection failure, followed by an equivalent fresh database.
  actual.state.db.close();
  assert.equal(actual.page().count, 0);
  actual.state.db = seed();
  assert.deepEqual(actual.page(), expected.page()); comparisons++;
  const empty = actual.page({ key: "absent" }); assert.equal(empty.count, 0);
  const emptyCalls = actual.counts.list;
  assert.equal(actual.page({ key: "absent" }), empty, "genuine empty lists remain cacheable");
  assert.equal(actual.counts.list, emptyCalls);
  for (const key of ["user", "stamp"]) {
    actual.state[key] = expected.state[key] = `${key}:next`;
    assert.deepEqual(actual.page(), expected.page()); comparisons++;
  }
  actual.service.invalidateSearch();
  assert.deepEqual(actual.page(), expected.page()); comparisons++;
  const coverage = fixture(createRanking, 10, [3, 7, 9]);
  const ranks = (page) => page.works.map(({ ranking }) => ranking.rankNo);
  const all = coverage.page({ limit: "2" });
  const local = coverage.page({ scope: "local", limit: "2" });
  const missing = coverage.page({ scope: "missing", limit: "2" });
  assert.deepEqual([ranks(all), ranks(local), ranks(missing)], [[1, 2], [3, 7], [1, 2]]);
  assert.deepEqual([local.total, missing.total, local.rankingTotal, missing.localTotal], [3, 7, 10, 3]);
  assert.deepEqual(ranks(coverage.page({ scope: "local", limit: "2", offset: "2" })), [9]);
  assert.deepEqual(ranks(coverage.page({ scope: "missing", limit: "2", offset: "2" })), [4, 5]);
  assert.equal(coverage.page({ missing: "1", limit: "2" }), missing, "legacy missing requests must share the same scoped cache");
  assert.equal(coverage.page({ scope: "all", missing: "1", limit: "2" }), all);
  assert.equal(coverage.page({ scope: "local", limit: "2" }), local, "other scopes cannot replace a cached local page");
  assert.ok(warnings.length >= 8);
  const summarySnapshot = await verifySummarySnapshots();
  console.log(JSON.stringify({ ok: true, comparisons, failurePhases: 2, retryKinds: 3, laterCoverBatch: true, nativeClosedRecovery: true, emptyHitsPreserved: true, coverageScopes: true, summarySnapshot }));
} finally {
  console.warn = originalWarn;
  for (const db of databases) if (db.isOpen) db.close();
}

async function verifySummarySnapshots() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-ranking-summary-"));
  const filename = path.join(dir, "ranking.sqlite");
  let writer, reader;
  try {
    writer = new DatabaseSync(filename);
    writer.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE collections(id INTEGER PRIMARY KEY, type TEXT, source_key TEXT, name TEXT, source_url TEXT);
      CREATE TABLE collection_items(collection_id INTEGER, work_id INTEGER, updated_at TEXT);
      CREATE INDEX collection_items_lookup ON collection_items(collection_id, work_id);
      CREATE TABLE works(id INTEGER PRIMARY KEY, code TEXT, code_search TEXT);
      WITH RECURSIVE ordinal(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ordinal WHERE n<40)
      INSERT INTO collections SELECT n,'ranking','top:y'||printf('%04d',1985+n),'Fixture '||n,'https://fixture.invalid/'||n FROM ordinal;
      WITH RECURSIVE ordinal(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ordinal WHERE n<250)
      INSERT INTO works SELECT n,printf('ABC-%03d',n),printf('abc%03d',n) FROM ordinal;
      INSERT INTO collection_items SELECT c.id,w.id,'2025' FROM collections c CROSS JOIN works w;
    `);
    reader = new DatabaseSync(filename, { readOnly: true });
    const localKeys = new Set(["abc001", "abc777", "abc888", "abc123", "6566"]);
    const storedCode = value => String(value || "").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
    const looseCode = value => /^ABC-\d+$/i.test(value) ? storedCode(value) : "";
    const counts = { statements: 0, rows: 0 };
    const nativePrepare = reader.prepare.bind(reader);
    let stamp = 0, failure, afterFirstRead;
    reader.prepare = sql => {
      const summaryRead = sql.includes("AS summary");
      if (summaryRead && failure === "prepare") throw new Error("synthetic summary prepare failure");
      const statement = nativePrepare(sql);
      return {
        all(...args) {
          counts.statements++;
          const rows = statement.all(...args);
          counts.rows += rows.length;
          if (sql.includes("MAX(ci.updated_at) AS updated_at")) afterFirstRead?.();
          return rows;
        },
        *iterate(...args) {
          counts.statements++;
          let first = true;
          for (const row of statement.iterate(...args)) {
            counts.rows++;
            if (row.summary !== null) {
              if (first) { first = false; afterFirstRead?.(); }
              else if (summaryRead && failure === "step") throw new Error("synthetic summary step failure");
            }
            yield row;
          }
        }
      };
    };
    const dependencies = { getCoreDb: () => reader, getSearchStamp: () => stamp, localWorkCodeKeys: () => localKeys,
      storedWorkCodeKey: storedCode, looseWorkCodeKey: looseCode };
    const service = createRankingService(dependencies);
    const original = () => readPreviousSummaries(reader, localKeys, storedCode, looseCode);
    const measure = async read => {
      const before = { ...counts };
      const result = await read();
      return { result, work: { statements: counts.statements - before.statements, rows: counts.rows - before.rows } };
    };
    const prior = await measure(original);
    const current = await measure(() => requestRankings(service));
    assert.deepEqual(current.result, prior.result);
    assert.deepEqual([prior.work, current.work], [{ statements: 41, rows: 10040 }, { statements: 1, rows: 40 }]);
    assert.equal((await requestRankings(service)), current.result, "a healthy same-stamp request must reuse the summary");

    writer.exec(`
      INSERT INTO collections VALUES(41,'ranking','misc:z','Topical',''),(42,'ranking','top:y2099','Duplicates',''),
        (43,'ranking','top:y2100','Empty',''),(44,'ranking','top:y2098','Orphan only',NULL),
        (45,'favorite','top:y2099','Not a ranking',''),(46,'ranking','top:extra','Legacy bytes','');
      INSERT INTO works VALUES(251,'ABC-777',NULL),(252,'ABC-777','ABC-777'),(253,'ABC-888','A.B.C.888'),
        (254,'ABC-888','abc888'),(255,'ABC-123','abc123'||char(0)||'legacy'),(256,'RAW',x'4142'),
        (257,'No key',NULL),(258,'No key',NULL);
      INSERT INTO collection_items VALUES(41,253,'z'),(41,254,'a'),(42,251,'a'),(42,252,'Z'),
        (42,255,'a'),(42,999,'z'),(44,998,NULL),(45,1,'unused'),
        (46,256,x'4243'),(46,257,'one'),(46,258,'two');
    `);
    stamp++;
    const before = original();
    assert.deepEqual(await requestRankings(service), before);
    const nativeNulTruncates = nativePrepare("SELECT char(0) AS value").get().value === "";
    assert.deepEqual(before.slice(0, 2).map(({ key, total, localTotal, updatedAt }) => [key, total, localTotal, updatedAt]),
      [["y2099", 2, Number(nativeNulTruncates), "z"], ["y2098", 0, 0, ""]], "the orphan contributes to MAX but not local membership");
    assert.equal(before.some(row => row.key === "y2100" || row.label === "Not a ranking"), false);
    assert.deepEqual(before.slice(-2).map(({ key, total, localTotal }) => [key, total, localTotal]), [["extra", 3, 1], ["z", 1, 1]]);

    const commit = () => {
      afterFirstRead = null;
      writer.exec(`BEGIN; DELETE FROM collection_items WHERE collection_id=42 AND work_id IN (251, 255);
        UPDATE collection_items SET updated_at='zz' WHERE collection_id=42 AND work_id=252; COMMIT;`);
    };
    afterFirstRead = commit;
    const mixed = original()[0];
    assert.deepEqual([mixed.updatedAt, mixed.total], ["z", 1], "the previous statements can mix two WAL snapshots");
    writer.exec(`BEGIN; INSERT INTO collection_items VALUES(42,251,'a'),(42,255,'a');
      UPDATE collection_items SET updated_at='Z' WHERE collection_id=42 AND work_id=252; COMMIT;`);
    stamp++;
    afterFirstRead = commit;
    assert.deepEqual(await requestRankings(service), before, "even a nested membership lookup must stay in the ranking statement's snapshot");
    assert.equal(afterFirstRead, null, "the concurrent writer committed while SQLite was still iterating");
    stamp++;
    const after = original();
    assert.deepEqual(await requestRankings(service), after);
    assert.deepEqual([after[0].updatedAt, after[0].total, after[0].localTotal], ["zz", 1, 1]);

    for (const phase of ["prepare", "step"]) {
      stamp++;
      failure = phase;
      assert.deepEqual(await requestRankings(service), phase === "step" ? after.slice(0, 1) : []);
      failure = null;
      const recovered = await requestRankings(service);
      assert.deepEqual(recovered, after, "a partial or failed summary must retry at the same stamp");
      assert.equal(await requestRankings(service), recovered);
    }
    return { rankings: 40, memberships: 10_000, prior: prior.work, current: current.work, walSnapshots: true, sameStampRecovery: true };
  } finally {
    reader?.close();
    writer?.close();
    for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(filename + suffix, { force: true });
    fs.rmdirSync(dir);
  }
}

async function requestRankings(rankingService) {
  let payload;
  const handled = await routeCatalogApi({ method: "GET" }, {}, new URL("http://fixture/api/rankings"), {
    rankingService, sendJson(_res, status, response) { assert.equal(status, 200); payload = response; }
  });
  assert(handled, "the rankings summary uses the actual catalog route");
  return payload.lists;
}

function readPreviousSummaries(db, localKeys, storedCode, looseCode) {
  const lists = db.prepare(`
    SELECT c.id, c.name, c.source_key, MAX(ci.updated_at) AS updated_at, MAX(c.source_url) AS page_url
    FROM collections c JOIN collection_items ci ON ci.collection_id=c.id WHERE c.type='ranking' GROUP BY c.id
    ORDER BY CASE WHEN c.source_key GLOB 'top:y[0-9][0-9][0-9][0-9]' THEN 0 ELSE 1 END, c.source_key DESC
  `).all();
  const membership = db.prepare(`
    SELECT w.code_search AS code_key, w.id AS work_id, w.code
    FROM collection_items ci JOIN works w ON w.id=ci.work_id WHERE ci.collection_id=?
  `);
  return lists.map(row => {
    const seen = new Set();
    let localTotal = 0;
    for (const member of membership.all(row.id)) {
      const stored = storedCode(member.code_key);
      const key = stored || looseCode(member.code);
      const identity = key ? `code:${key}` : `work:${member.work_id}`;
      if ((!member.work_id && !key) || seen.has(identity)) continue;
      seen.add(identity);
      if (localKeys.has(stored)) localTotal++;
    }
    const [type, key] = row.source_key.split(":");
    return { type, key, label: row.name, total: seen.size, localTotal, missingTotal: seen.size - localTotal,
      updatedAt: row.updated_at || "", pageUrl: row.page_url || "" };
  });
}

function searchReader(target) {
  const dependencies = {
    library: { scannedAt: "same", worksById: new Map() }, actorMovieStamp: () => "same", workQueryStamp: () => "same",
    userStateStamp: () => target.state.user, actorMissingSearchWorks: () => [], rankingMissingSearchWorks: target.service.missingSearchWorks,
    actorMissingSearchResult: undefined, actorMissingSearchResultForPeople: undefined,
    mergedActorMovieRowsResult: undefined, missingActorWorksResultForPerson: undefined,
    withWorkInfoReadStatus: undefined, workInfoReadCacheable: undefined,
    withWorkSearchReadStatus: undefined, workSearchReadCacheable: undefined,
    rankingMissingSearchResult: process.argv.includes("--legacy-poison") ? undefined : target.service.missingSearchResult,
    // "Title 1" first probes a short code prefix before falling back to titles.
    localWorksByCodePrefix: () => [], fastMissingCodeSearch: () => [],
    createWorkSearchMatcher: text => work => work.title.toLowerCase().includes(text),
    searchPeople: () => ({ exact: [], matchedPersonIds: [], people: [] }), prewarmWorkSearch: () => {},
    dedupeWorksForDisplay: rows => rows, defaultWorkLimit: 48, maxWorkLimit: 1000,
    clampInteger: (value, fallback, min, max) => Math.max(min, Math.min(max, value === null ? fallback : Number(value))),
    favoriteStateService: { isFavoriteWork: () => false, publicFavoriteForWork: () => null }, playbackProgressService: { getWorkProgress: () => null },
    peopleScopeService: { normalize: () => "main", workMatches: () => true }, isVrWork: () => false, workHasCoreCover: () => false,
    workHasLocalMarker: () => false, workInfoFacetRow: () => null, publicWorkAvailability: () => ({}),
    publicWork: work => ({ ...structuredClone(work), owner: target.state.user }), storedWorkCodeKey: value => String(value || ""),
    prewarmRemoteImagesForWorks: () => {}, peoplePayloadStamp: () => "same", actorMovieInfoStamp: () => "same",
    displayWorkTitle: value => String(value || ""), workClassificationService: { visibilityStamp: () => "", filterForRequest: rows => rows },
    enrichLocalWorksWithActorMovieIndex: rows => rows, enrichLocalWorksWithActorMovieInfo: rows => rows,
    prewarmCoreWorkCovers: () => {}, prewarmWorkInfoDetails: () => {}, prewarmVideoProbesForWorks: () => {}, publicPerson: person => person
  };
  // Pass through the real server dependency grouping: direct query injection
  // alone would miss a dropped optional status reader at this boundary.
  const grouped = createFanhaoDependencies(new Proxy({ ...dependencies, diskUsage: {}, getLibrary: () => dependencies.library }, {
    get: (object, key) => Object.hasOwn(object, key) ? object[key] : () => {}
  }));
  const query = createWorkQueryService({ ...grouped.works, library: dependencies.library });
  return () => query.searchPayload(new URL("http://fixture/api/works?q=Title+1&limit=48"));
}

function seed(count = 6) {
  const db = new DatabaseSync(":memory:"); databases.push(db);
  db.exec(`ATTACH DATABASE ':memory:' AS fanhao_images;
    CREATE TABLE collections(id INTEGER PRIMARY KEY,type TEXT,source_key TEXT,name TEXT,source_url TEXT);
    CREATE TABLE collection_items(collection_id INTEGER,work_id INTEGER,rank_no INTEGER,title_snapshot TEXT,rating_snapshot REAL,rating_count_snapshot INTEGER,fetched_at TEXT,updated_at TEXT);
    CREATE TABLE works(id INTEGER PRIMARY KEY,code TEXT,code_search TEXT,title TEXT,release_date TEXT,rating REAL,rating_count INTEGER);
    CREATE TABLE work_external_refs(work_id INTEGER,provider TEXT,url TEXT);
    CREATE TABLE fanhao_images.images(id INTEGER PRIMARY KEY,owner_id INTEGER,owner_type TEXT,kind TEXT,source TEXT,remote_url TEXT);
    INSERT INTO collections VALUES(1,'ranking','top:y2025','Synthetic ranking','https://fixture.invalid/ranking');`);
  const work = db.prepare("INSERT INTO works VALUES(?,?,?,?,?,?,?)");
  const item = db.prepare("INSERT INTO collection_items VALUES(1,?,?,?,NULL,NULL,'fixture','2026')");
  const image = db.prepare("INSERT INTO fanhao_images.images VALUES(?,?,'work','cover','javdb_rankings',?)");
  for (let i = 1; i <= count; i++) {
    work.run(i, `ABC-${i}`, `abc${i}`, `Title ${i}`, "2025-01-01", 4.5, 10);
    item.run(i, i, `Title ${i}`); image.run(i, i, `https://fixture.invalid/${i}.jpg`);
  }
  return db;
}

function fixture(create, count = 6, localRanks = []) {
  const state = { db: seed(count), failure: null, user: "alice", stamp: "same" };
  const counts = { list: 0, missing: 0, cover: 0, coverRows: 0 };
  const local = new Map(localRanks.map((rank) => [`abc${rank}`, { id: `local:${rank}`, title: `Local ${rank}` }]));
  const instrumented = new WeakSet();
  const getCoreDb = () => {
    const db = state.db;
    if (!instrumented.has(db)) {
      instrumented.add(db); const prepare = db.prepare.bind(db);
      db.prepare = sql => {
        const kind = !sql.startsWith("EXPLAIN") && sql.includes("AS work_id,") && sql.includes("FROM fanhao_images.images") ? "cover" : sql.includes("substr(c.source_key") ? "missing"
          : sql.includes("AND c.source_key = ?") ? "list" : null;
        if (kind && state.failure?.kind === kind && state.failure.phase === "prepare") throw new Error("synthetic ranking prepare failure");
        const statement = prepare(sql);
        return { all(...args) {
          if (kind) counts[kind]++;
          if (kind && state.failure?.kind === kind && state.failure.phase === "all"
            && (!state.failure.at || counts[kind] === state.failure.at)) throw new Error("synthetic ranking step failure");
          const rows = statement.all(...args);
          if (kind === "cover") counts.coverRows += rows.length;
          return rows;
        } };
      };
    }
    return db;
  };
  const service = create({ getCoreDb, getSearchStamp: () => state.stamp, userStateStamp: () => state.user,
    clampInteger: (value, fallback, min, max) => Math.max(min, Math.min(max, value === null ? fallback : Number(value))),
    maxWorkLimit: 1000, createId: (prefix, value) => `${prefix}:${value}`, dbBoolOrNull: value => value == null ? null : Boolean(value),
    localWorkByCodeKey: () => local, localWorkCodeKeys: () => new Set(local.keys()), looseWorkCodeKey: value => String(value || ""),
    storedWorkCodeKey: value => String(value || ""), normalizeWorkCode: value => String(value || ""), parseJsonTextArray: () => [],
    proxiedRemoteImageUrl: value => value, prewarmCoreWorkCovers: () => {}, prewarmWorkInfoDetails: () => {},
    prewarmRemoteImagesForWorks: () => {}, publicWork: work => ({ ...structuredClone(work), owner: state.user })
  });
  return { state, counts, service, page: params => service.worksPayload(new URL("http://fixture/api/rankings/top?" + new URLSearchParams({ key: "y2025", ...params }))) };
}
