import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createShortVideoCatalogWorkerClient } from "../src/modules/short-videos/server/catalog-worker-client.js";
import { createShortVideoListStatsService } from "../src/modules/short-videos/server/list-stats-service.js";
import { videoFilter } from "../src/modules/short-videos/server/query-contract.js";
import { createShortVideoStore } from "../src/modules/short-videos/server/store.js";
import { normalizeShortVideoStatsFilter, queryShortVideoStats } from "../src/modules/short-videos/server/stats-query.js";
import { routeShortVideoApi } from "../src/modules/short-videos/server/routes.js";
import { authorFacet, searchAuthorFacet } from "../src/modules/short-videos/server/author-facets.js";

const PRODUCTION_VIDEO_COUNT = 103_008;
const expectedStatsKeys = ["likes", "comments", "collects", "shares", "plays", "bytes", "durationMs"];
const realDbPath = argumentValue("--real-db");

if (realDbPath) {
  await runRealReadOnlyBenchmark(path.resolve(realDbPath));
} else {
  await runFixtureVerification();
}

async function runFixtureVerification() {
  await verifyCatalogRequestScheduler();
  verifyProjectedStatsNative();
  verifyAuthorFacetPaging();
  const fixture = createProductionShapeFixture(PRODUCTION_VIDEO_COUNT);
  let authorPageColdMs = 0;
  let authorResolveColdMs = 0;
  let authorSearchColdMs = 0;
  try {
    verifyAuthorFacetCoveringIndex(fixture.dbPath);
    await verifyProjectedStatsRoutes(fixture);
    await verifyStatsZeroUsesWorker();
    await verifyRouteErrorMapping();
    await verifyRecommendedFailureMapping();
    await verifyEventLoopLagGate();
    const client = createShortVideoCatalogWorkerClient({ dbPath: fixture.dbPath });
    try {
      const cases = [
        ["default-liked", new URLSearchParams()],
        ["all", new URLSearchParams("source=all")],
        ["liked-video", new URLSearchParams("source=liked&media=video")],
        ["history", new URLSearchParams("source=history")],
        ["fts-query", new URLSearchParams("source=all&q=needle-fixture")],
        ["like-query", new URLSearchParams("source=all&q=针")],
        ["topic", new URLSearchParams("source=all&topic=fixture-topic")],
        ["author-name", new URLSearchParams("source=all&author=name:测试作者 7")],
        ["posts", new URLSearchParams("source=posts")],
        ["local", new URLSearchParams("source=local")],
        ["pending", new URLSearchParams("source=all&includePending=1")]
      ];
      const baselineDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
      try {
        for (const [name, params] of cases) {
          const expected = legacyVideoStats(baselineDb, params);
          let actual;
          try {
            actual = await client.queryStats(normalizeShortVideoStatsFilter(params), {
              catalogStamp: `equivalence:${fixture.stamp}:${name}`
            });
          } catch (error) {
            error.message = `${name}: ${error.message}`;
            throw error;
          }
          assert.deepEqual(actual, expected, `${name} worker stats must match the legacy aggregate`);
          assert.equal(JSON.stringify(actual), JSON.stringify(expected), `${name} JSON field order must remain stable`);
          assert.deepEqual(Object.keys(actual), expectedStatsKeys, `${name} stats field order must stay compatible`);
        }
      } finally {
        baselineDb.close();
      }
      const listStore = createShortVideoStore({
        dbPath: fixture.dbPath,
        coverDbPath: fixture.coverDbPath,
        roots: [],
        skipStartupMaintenance: true
      });
      const listService = createShortVideoListStatsService({ store: listStore, catalogWorker: client });
      try {
        ({ authorPageColdMs, authorResolveColdMs, authorSearchColdMs } = verifyAuthorPageColdPerformance(listStore));
        for (const [name, params] of cases.filter(([caseName]) => ["default-liked", "history", "fts-query", "author-name"].includes(caseName))) {
          const legacyParams = new URLSearchParams(params);
          legacyParams.set("limit", "12");
          legacyParams.set("facets", "0");
          const legacy = listStore.listVideos({ searchParams: legacyParams });
          const actual = await listService.list({ searchParams: new URLSearchParams(legacyParams) });
          assert.deepEqual(actual, legacy, `${name} full list payload must remain deeply equivalent`);
          assert.equal(JSON.stringify(actual), JSON.stringify(legacy), `${name} full list JSON order must remain byte-compatible`);
          const workerParams = new URLSearchParams(legacyParams);
          workerParams.set("stats", "0");
          const workerExpected = listStore.listVideos({ searchParams: new URLSearchParams(workerParams) });
          const workerActual = await listService.list({ searchParams: workerParams });
          assert.deepEqual(workerActual, workerExpected, `${name} stats=0 worker list must match the direct store payload`);
          assert.equal(JSON.stringify(workerActual), JSON.stringify(workerExpected), `${name} stats=0 worker JSON order must remain byte-compatible`);
        }
        const changedMetadata = listStore.updateActualVideoPlaybackMetadata("fixture-000001", {
          width: 3840,
          height: 2160,
          bitRate: 8000000,
          codec: "h264",
          frameRate: 30,
          probedAt: "2026-08-12T00:00:02.000Z"
        });
        assert.equal(changedMetadata?.changed, true, "new playback dimensions must report a quality-affecting mutation");
        const unchangedMetadata = listStore.updateActualVideoPlaybackMetadata("fixture-000001", {
          width: 3840,
          height: 2160,
          bitRate: 8000000,
          codec: "h264",
          frameRate: 30,
          probedAt: "2026-08-12T00:00:03.000Z"
        });
        assert.equal(unchangedMetadata?.changed, false, "a probe timestamp refresh alone must not invalidate quality stats");
      } finally {
        listStore.close();
      }

      client.invalidateStats();
      const filter = normalizeShortVideoStatsFilter(new URLSearchParams("source=all"));
      const coldStartedAt = performance.now();
      const cold = await client.queryStats(filter, { catalogStamp: "cache-stamp-a" });
      const coldMs = performance.now() - coldStartedAt;
      const dispatchAfterCold = client.diagnostics().statsDispatches;
      const hotStartedAt = performance.now();
      const hot = await client.queryStats(filter, { catalogStamp: "cache-stamp-a" });
      const hotMs = performance.now() - hotStartedAt;
      assert.deepEqual(hot, cold, "hot cache must preserve the cold result");
      assert.equal(client.diagnostics().statsDispatches, dispatchAfterCold, "hot cache must not dispatch a second worker query");
      assert(hotMs < Math.max(25, coldMs / 5), `hot cache should be materially faster (cold=${coldMs.toFixed(1)}ms hot=${hotMs.toFixed(1)}ms)`);

      mutateFixtureStats(fixture.dbPath);
      const invalidated = await client.queryStats(filter, { catalogStamp: "cache-stamp-b" });
      assert.equal(invalidated.likes, cold.likes + 1000, "a new catalog stamp must invalidate the cached aggregate");
      assert.equal(client.diagnostics().statsDispatches, dispatchAfterCold + 1, "stamp invalidation must execute once");

      client.invalidateStats();
      const beforeConcurrent = client.diagnostics().statsDispatches;
      const concurrent = await Promise.all(Array.from({ length: 100 }, () => (
        client.queryStats(filter, { catalogStamp: "single-flight-stamp" })
      )));
      assert(concurrent.every((value) => JSON.stringify(value) === JSON.stringify(concurrent[0])), "single-flight waiters must share one result");
      assert.equal(client.diagnostics().statsDispatches, beforeConcurrent + 1, "100 concurrent callers must dispatch one aggregate");
      await verifyInFlightInvalidation();

      const health = await measureConcurrentHealth(fixture.dbPath, fixture.coverDbPath);
      assert(health.observedDuringStats > 0, "health probes must overlap the cold stats aggregate");
      assert(health.p95Ms < 250, `cold stats must not block health p95 (observed ${health.p95Ms.toFixed(1)}ms)`);
      assert(health.eventLoopMaxMs < 250, `cold list+stats must not block the event loop (observed ${health.eventLoopMaxMs.toFixed(1)}ms)`);
      const recommendedHealth = await measureConcurrentRecommendedHealth(fixture.dbPath, fixture.coverDbPath);
      assert(recommendedHealth.observedDuringStats > 0, "health probes must overlap cold recommendation construction");
      assert(recommendedHealth.p95Ms < 250, `cold recommendations must stay in the catalog worker (health p95 ${recommendedHealth.p95Ms.toFixed(1)}ms)`);
      assert(recommendedHealth.eventLoopMaxMs < 250, `cold recommendations must not block the event loop (observed ${recommendedHealth.eventLoopMaxMs.toFixed(1)}ms)`);
      const shortQueryHealth = await measureConcurrentShortQueryHealth(fixture.dbPath, fixture.coverDbPath);
      assert(shortQueryHealth.p95Ms < 250, `short-query lists must stay in the catalog worker (health p95 ${shortQueryHealth.p95Ms.toFixed(1)}ms)`);
      assert(shortQueryHealth.eventLoopMaxMs < 250, `short-query lists must not block the event loop (observed ${shortQueryHealth.eventLoopMaxMs.toFixed(1)}ms)`);

      await verifyBusyRecovery();
      await verifyWorkerRestartAbortAndBoundedLru();
      await verifyCorruptDatabaseFailure();

      const diagnostics = client.diagnostics();
      assert(diagnostics.cacheEntries <= 32, "stats LRU must remain bounded");
      console.log(JSON.stringify({
        check: "short-video-stats-performance",
        videos: PRODUCTION_VIDEO_COUNT,
        coldMs: round(coldMs),
        hotMs: round(hotMs),
        healthP95Ms: round(health.p95Ms),
        healthMaxMs: round(health.maxMs),
        eventLoopMaxMs: round(health.eventLoopMaxMs),
        recommendedHealthP95Ms: round(recommendedHealth.p95Ms),
        recommendedEventLoopMaxMs: round(recommendedHealth.eventLoopMaxMs),
        shortQueryHealthP95Ms: round(shortQueryHealth.p95Ms),
        shortQueryEventLoopMaxMs: round(shortQueryHealth.eventLoopMaxMs),
        authorPageColdMs: round(authorPageColdMs),
        authorResolveColdMs: round(authorResolveColdMs),
        authorSearchColdMs: round(authorSearchColdMs),
        singleFlightCallers: 100,
        statsDispatches: diagnostics.statsDispatches
      }));
    } finally {
      await client.stop();
      assert.equal(client.diagnostics().workerActive, false, "stats worker must stop with the runtime owner");
      assert.equal(client.diagnostics().pendingRequests, 0, "stats worker stop must settle pending requests");
    }
  } finally {
    removeFixture(fixture.root);
  }
}

function verifyProjectedStatsNative() {
  const store = createShortVideoStore({ dbPath: ":memory:", coverDbPath: ":memory:", roots: [], skipStartupMaintenance: true });
  const native = DatabaseSync.prototype.prepare;
  let db;
  DatabaseSync.prototype.prepare = function(sql, ...args) { db = this; return native.call(this, sql, ...args); };
  try { store.prepareSchema(); } finally { DatabaseSync.prototype.prepare = native; }
  const params = new URLSearchParams("source=all");
  let calls = [], fault = null;
  const nativeExec = db.exec.bind(db);
  db.exec = sql => {
    if (fault === "savepoint" && sql.startsWith("SAVEPOINT")) throw new Error("private savepoint unavailable");
    return nativeExec(sql);
  };
  db.prepare = sql => {
    const projection = sql.includes("LIMIT -1 OFFSET 0");
    const aggregate = sql.includes("SUM(digg_count)");
    if (sql.startsWith("EXPLAIN")) {
      if (projection && ["probe", "original-error"].includes(fault)) throw new Error("private projection probe failed");
      return native.call(db, sql);
    }
    const stmt = native.call(db, sql);
    if (!aggregate) return stmt;
    return { get(...args) {
      calls.push(projection ? "projection" : "original");
      if (fault === "query-rollback") nativeExec("ROLLBACK");
      if (["query", "query-rollback", "original-error"].includes(fault)) throw new Error("private stats read failed");
      return stmt.get(...args);
    } };
  };
  const compare = expected => {
    calls = [];
    const result = queryShortVideoStats(db, params);
    assert.deepEqual(calls, [expected]);
    assert.deepEqual(result, legacyVideoStats(db, params));
    assert.equal(db.isTransaction, false);
    return result;
  };
  try {
    db.exec(`INSERT INTO short_videos (id, source_path, digg_count, comment_count, duration_ms, size_bytes, is_liked)
      VALUES ('a','synthetic-a',1e20,10,20,11,1),('b','synthetic-b',0.25,20,40,22,1),('c','synthetic-c',-1e20,30,60,33,1);
      INSERT INTO short_video_stats(video_id, digg_count,comment_count) VALUES('a',1e20,40);
      INSERT INTO short_video_assets(id,video_id,asset_type,size_bytes) VALUES ('asset-a','a','video',5),('asset-b','b','video',0)`);
    const mixed = compare("projection");
    assert.equal(mixed.likes, 0.25);
    assert.equal(mixed.bytes, 60);
    db.exec("ANALYZE; PRAGMA reverse_unordered_selects = ON");
    compare("projection");
    db.exec("PRAGMA reverse_unordered_selects = OFF; BEGIN");
    assert.deepEqual(queryShortVideoStats(db, params), legacyVideoStats(db, params));
    assert.equal(db.isTransaction, true);
    db.exec("ROLLBACK");
    db.exec(`UPDATE short_video_stats SET digg_count=9223372036854775807 WHERE video_id='a';
      UPDATE short_videos SET digg_count=1 WHERE id IN ('b','c')`);
    const overflow = operation => {
      try { operation(); } catch (error) { return { code: error.code, errcode: error.errcode, message: error.message }; }
      assert.fail("the native SQLite sum must overflow");
    };
    assert.deepEqual(overflow(() => queryShortVideoStats(db, params)), overflow(() => legacyVideoStats(db, params)));
    assert.equal(db.isTransaction, false);
    db.exec(`UPDATE short_video_stats SET digg_count=100 WHERE video_id='a'`);
    for (fault of ["probe", "savepoint"]) compare("original");
    for (fault of ["query", "query-rollback", "original-error"]) {
      assert.throws(() => queryShortVideoStats(db, params), { message: "private stats read failed" });
      assert.equal(db.isTransaction, false);
    }
    fault = null;

    // The engine must retain a legacy optional join that multiplies rows.
    db.exec(`DROP TABLE short_video_sounds;
      CREATE TABLE short_video_sounds(video_id TEXT,sound_key TEXT,sound_id TEXT,title TEXT,author TEXT,
        cover_url TEXT,preview_url TEXT,local_available INTEGER);
      INSERT INTO short_video_sounds(video_id) VALUES ('a'),('a');`);
    const duplicate = queryShortVideoStats(db, params);
    assert.deepEqual(duplicate, legacyVideoStats(db, params));
    assert.equal(duplicate.likes, 202);
    db.exec(`DROP VIEW short_video_catalog;
      CREATE VIEW short_video_catalog AS SELECT * FROM short_video_catalog_base`);
    compare("original");
  } finally { store.close(); }
}

async function verifyProjectedStatsRoutes(fixture) {
  const moduleUrl = new URL("../src/modules/short-videos/server/", import.meta.url);
  const source = name => fs.readFileSync(new URL(name, moduleUrl), "utf8").replaceAll("\r\n", "\n");
  const absolute = text => text.replace(/from "(\.\.?\/[^"\n]+)"/gu, (_, relative) =>
    "from " + JSON.stringify(new URL(relative, moduleUrl).href));
  const statsSource = source("stats-query.js");
  const original = statsSource.replace(/const row = simple\n[\s\S]*?: database\.prepare\(sql\)\.get\(\.\.\.filter\.args\);/u,
    "const row = database.prepare(sql).get(...filter.args);");
  assert.notEqual(original, statsSource);
  const statsUrl = pathToFileURL(path.join(fixture.root, "baseline-stats.mjs"));
  const workerUrl = pathToFileURL(path.join(fixture.root, "baseline-worker.mjs"));
  fs.writeFileSync(statsUrl, absolute(original));
  fs.writeFileSync(workerUrl, absolute(source("list-worker.js").replace('"./stats-query.js"', JSON.stringify(statsUrl.href))));
  const clients = [
    createShortVideoCatalogWorkerClient({ dbPath: fixture.dbPath, workerUrl }),
    createShortVideoCatalogWorkerClient({ dbPath: fixture.dbPath })
  ];
  let stamp = 0;
  const services = clients.map(catalogWorker => createShortVideoListStatsService({ catalogWorker, store: {
    catalogStamp: () => String(stamp),
    listVideos() { assert.fail("fixture must use the actual worker route"); }
  } }));
  async function route(service, query) {
    const res = {};
    const url = new URL(`http://fixture/api/short-videos?limit=48&facets=0${query}`);
    const start = performance.now();
    assert(await routeShortVideoApi({ method: "GET" }, res, url, {
      listVideos: input => service.list(input),
      sendJson: (response, status, data) => Object.assign(response, { status, data })
    }));
    assert.equal(res.status, 200);
    return { res, elapsed: performance.now() - start };
  }
  try {
    const metrics = {};
    for (const [name, query] of [["liked", ""], ["all", "&source=all"], ["video", "&source=all&media=video"],
      ["following", "&source=following&media=video"]]) {
      stamp++;
      assert.deepEqual((await route(services[0], query)).res, (await route(services[1], query)).res);
      const times = [[], []];
      for (let pair = 0; pair < 5; pair++) {
        stamp++;
        const replies = [];
        for (const mode of pair % 2 ? [1, 0] : [0, 1]) {
          replies[mode] = await route(services[mode], query);
          times[mode].push(replies[mode].elapsed);
        }
        assert.deepEqual(replies[0].res, replies[1].res);
      }
      metrics[name] = times.map(values => round(values.sort((a, b) => a - b)[2]));
    }
    console.log(JSON.stringify({ check: "short-video-stats-projection", videos: PRODUCTION_VIDEO_COUNT,
      medianPairedRouteMs: metrics, floatingPointAndOverflow: true, duplicateLegacyJoin: true }));
  } finally { await Promise.all(clients.map(client => client.stop())); }
}

function verifyAuthorPageColdPerformance(store) {
  const resolveStartedAt = performance.now();
  const author = store.resolveAuthorMention("MS4wLjABFixtureAuthor7");
  const authorResolveColdMs = performance.now() - resolveStartedAt;
  const startedAt = performance.now();
  const result = store.listVideos({
    searchParams: new URLSearchParams("author=MS4wLjABFixtureAuthor7&source=all&sort=published&limit=48&facets=0&stats=0")
  });
  const elapsedMs = performance.now() - startedAt;
  assert(result.total > 1_000, "the author-page performance fixture must retain production-scale author membership");
  assert.equal(author?.count, result.total, "exact sec_uid resolution must reuse the indexed author scope count");
  assert.equal(result.videos.length, 48, "the cold author page must return the requested first window");
  assert.equal(new Set(result.videos.map((video) => video.id)).size, 48, "indexed author candidates must not duplicate canonical-owner matches");
  assert(elapsedMs < 250, `cold author-page reads must stay index-bounded (${elapsedMs.toFixed(1)}ms)`);
  assert(authorResolveColdMs < 100, `exact sec_uid resolution must stay index-bounded (${authorResolveColdMs.toFixed(1)}ms)`);
  const authorSearchStartedAt = performance.now();
  const authorSearch = store.listVideos({
    searchParams: new URLSearchParams("q=测试作者+7&source=all&sort=published&limit=24&facets=0&stats=0")
  });
  const authorSearchColdMs = performance.now() - authorSearchStartedAt;
  assert.equal(authorSearch.usersTotal, 1, "aggregate search must find the matching author without building the full author facet");
  assert.equal(authorSearch.users[0]?.name, "测试作者 7");
  assert(authorSearchColdMs < 250, `cold aggregate author search must stay candidate-bounded (${authorSearchColdMs.toFixed(1)}ms)`);
  return { authorPageColdMs: elapsedMs, authorResolveColdMs, authorSearchColdMs };
}

async function verifyCatalogRequestScheduler() {
  const workers = [], requests = [];
  const client = createShortVideoCatalogWorkerClient({
    dbPath: "unused-by-controlled-worker", pendingRequestLimit: 3, backgroundRequestLimit: 2, requestTimeoutMs: 2000,
    workerFactory() {
      const worker = new EventEmitter(), posted = [], exit = Promise.withResolvers();
      const transport = { worker, posted, exit, terminateCalls: 0 };
      workers.push(transport);
      worker.postMessage = message => { if (message.id) posted.push(message); };
      worker.terminate = () => { transport.terminateCalls++; return exit.promise; };
      queueMicrotask(() => worker.emit("message", { type: "ready", ok: true }));
      return worker;
    }
  });
  function query(name, options, operation = "list") {
    const result = client.query(new URL(`http://fixture/api/short-videos?q=${name}`), operation, options);
    result.catch(() => {});
    requests.push(result);
    return result;
  }
  function reply(transport, index, name, operation = "list") {
    const message = transport.posted[index];
    assert.equal(message?.type, operation);
    assert.equal(new URL(message.url).searchParams.get("q"), name);
    transport.worker.emit("message", { id: message.id, ok: true, data: { name } });
  }
  function finish(transport) {
    transport.worker.emit("exit", 1);
    transport.exit.resolve(1);
  }
  const activeAbort = new AbortController(), queuedAbort = new AbortController();
  const full = { code: "SHORT_VIDEO_CATALOG_QUEUE_FULL", statusCode: 503, retryable: true };
  try {
    const active = query("held", { signal: activeAbort.signal });
    const cancelled = query("cancel-queued", { signal: queuedAbort.signal, background: true });
    const background = query("background", { background: true });
    const tooMuchBackground = query("background-overflow", { background: true });
    const first = query("foreground-first", {}, "authors");
    const fullQueue = query("foreground-overflow");
    await delay(0);
    const transport = workers[0];
    assert.equal(transport.posted.length, 1, "only one data request may be posted while the worker is held");
    const held = client.diagnostics();
    assert.deepEqual([held.pendingRequests, held.activeRequests, held.queuedRequests], [4, 1, 3]);
    await assert.rejects(tooMuchBackground, full);
    await assert.rejects(fullQueue, full);

    queuedAbort.abort();
    await assert.rejects(cancelled, { name: "AbortError", code: "ABORT_ERR" });
    const second = query("foreground-second", {}, "facets");
    activeAbort.abort();
    await assert.rejects(active, { name: "AbortError", code: "ABORT_ERR" });
    assert.equal(transport.posted.length, 1, "active cancellation does not release the physical slot");
    assert.equal(client.diagnostics().activeRequests, 1);
    reply(transport, 0, "held");
    await delay(0);
    reply(transport, 1, "foreground-first", "authors");
    assert.deepEqual(await first, { name: "foreground-first" });
    await delay(0);
    reply(transport, 2, "foreground-second", "facets");
    assert.deepEqual(await second, { name: "foreground-second" });
    await delay(0);
    assert.equal(new URL(transport.posted[3].url).searchParams.get("q"), "background");

    const queued = query("queued-before-stop");
    let drained = false;
    const stopping = client.stop().then(() => { drained = true; });
    const alsoStopping = client.stop();
    await assert.rejects(background, { statusCode: 503 });
    await assert.rejects(queued, { statusCode: 503 });
    const draining = client.diagnostics();
    assert.deepEqual([draining.pendingRequests, draining.activeRequests, draining.queuedRequests], [1, 1, 0]);
    assert.equal(transport.posted.length, 4, "queued work cannot post after stop");
    assert.equal(transport.terminateCalls, 1);
    assert.equal(drained, false, "stop must await native termination");
    finish(transport);
    await Promise.all([stopping, alsoStopping]);
    assert.equal(client.diagnostics().pendingRequests, 0);
    assert.equal(await client.start(), true);
    assert.equal(workers.length, 1, "reopen remains lazy");
    const next = query("after-stop");
    await delay(0);
    reply(workers[1], 0, "after-stop");
    assert.deepEqual(await next, { name: "after-stop" });
  } finally {
    const closing = client.stop();
    workers.forEach(finish);
    await closing;
    await Promise.allSettled(requests);
  }
}

async function verifyStatsZeroUsesWorker() {
  let workerQueries = 0;
  let storeQueries = 0;
  const options = { signal: new AbortController().signal, background: true };
  const shared = { stats: null, worker: true, videos: [] };
  const store = {
    catalogStamp: () => "fixture-stamp",
    listVideos: () => {
      storeQueries += 1;
      return { stats: { legacy: true }, videos: [] };
    }
  };
  const service = createShortVideoListStatsService({
    store,
    catalogWorker: {
      query: async (_url, operation, workerOptions) => {
        assert.equal(operation, "list");
        assert.deepEqual(workerOptions, options);
        workerQueries += 1;
        return shared;
      },
      queryStats: async (_filter, workerOptions) => {
        assert(workerOptions.signal instanceof AbortSignal);
        assert.equal(workerOptions.signal.aborted, false);
        assert.equal(workerOptions.background, true);
        assert.equal(workerOptions.catalogStamp, "fixture-stamp");
        workerQueries += 1;
        return {};
      }
    }
  });
  const [withoutStats, recommendedWithoutStats, recommended, withStats] = await Promise.all([
    service.list({ searchParams: new URLSearchParams("stats=0") }, options),
    service.list({ searchParams: new URLSearchParams("source=recommended&stats=0") }, options),
    service.list({ searchParams: new URLSearchParams("source=recommended") }, options),
    service.list({ searchParams: new URLSearchParams("source=all") }, options)
  ]);
  assert.equal(workerQueries, 5, "list construction and heavy stats must both use the catalog worker");
  assert.equal(storeQueries, 0, "list construction must never block the HTTP thread, including stats-enabled requests");
  assert.deepEqual(withoutStats, { stats: null, worker: true, videos: [] });
  assert.deepEqual(recommendedWithoutStats, { stats: null, worker: true, videos: [] });
  assert.deepEqual(recommended, { stats: null, worker: true, videos: [] });
  assert.deepEqual(withStats, { stats: {}, worker: true, videos: [] });
  assert.equal(shared.stats, null, "attaching heavy stats does not mutate another worker response consumer");

  let detachedSignal;
  const overloaded = createShortVideoListStatsService({ store, catalogWorker: {
    async query() { throw Object.assign(new Error("private queue detail"), { code: "SHORT_VIDEO_CATALOG_QUEUE_FULL" }); },
    queryStats(_filter, { signal }) {
      detachedSignal = signal;
      return new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    }
  } });
  await assert.rejects(overloaded.list({ searchParams: new URLSearchParams("source=all") }, options), {
    code: "SHORT_VIDEO_CATALOG_QUEUE_FULL", statusCode: 503, retryable: true
  });
  assert.equal(detachedSignal.aborted, true, "a rejected page detaches its private aggregate waiter");
  assert.equal(options.signal.aborted, false);
}

function verifyAuthorFacetCoveringIndex(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    let plan = [];
    const optimized = {
      prepare(sql) {
        plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => row.detail);
        return db.prepare(sql);
      }
    };
    const legacy = {
      prepare: (sql) => db.prepare(sql.replace(/FROM short_videos v(?: INDEXED BY \w+)?/, "FROM short_videos v INDEXED BY idx_short_videos_author_facet"))
    };
    const expected = authorFacet(legacy);
    const actual = authorFacet(optimized);
    assert.deepEqual(actual, expected, "covering author aggregation must preserve every public field and ordering");
    assert(plan.some((detail) => detail.includes("idx_short_videos_author_facet_covering")), `author aggregation must select the covering index: ${plan.join("; ")}`);
    assert(!plan.some((detail) => detail.includes("GROUP BY")), "the author-key index must avoid a temporary grouping tree");
    for (const query of ["测试作者 7", "FixtureAuthor", "%", "missing-author"]) {
      assert.deepEqual(searchAuthorFacet(db, query), searchAuthorFacet(legacy, query), `author search must preserve escaped matching and counts: ${query}`);
    }
  } finally {
    db.close();
  }
}

function verifyAuthorFacetPaging() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-author-page-"));
  const dbPath = path.join(root, "authors.sqlite");
  const settings = { dbPath, roots: [], skipStartupMaintenance: true };
  const seed = createShortVideoStore(settings);
  const readers = [];
  let writer;
  function openReader() {
    const store = createShortVideoStore({ ...settings, readOnly: true, trustExplicitInvalidation: true });
    readers.push(store);
    const prepare = DatabaseSync.prototype.prepare;
    let db;
    DatabaseSync.prototype.prepare = function (sql, ...args) {
      db = this;
      return prepare.call(this, sql, ...args);
    };
    try { store.prepareSchema(); }
    finally { DatabaseSync.prototype.prepare = prepare; }
    return { store, db };
  }
  function list(reader, offset = 0, filter = "all") {
    return reader.store.listAuthors(new URL(`http://fixture/api/short-videos/authors?limit=96&offset=${offset}&filter=${filter}`));
  }
  function oracle(offset, filter) {
    const reader = openReader();
    reader.db.exec("BEGIN");
    try { return list(reader, offset, filter); }
    finally { reader.db.exec("ROLLBACK"); reader.store.close(); }
  }
  try {
    seed.prepareSchema();
    seed.close();
    writer = new DatabaseSync(dbPath);
    writer.exec(`
      PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; BEGIN;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<16320)
      INSERT INTO short_video_users (id, sec_uid, nickname, account_status, nickname_history_json, raw_json)
      SELECT 'user-'||i, 'sec-'||i,
        CASE WHEN i%5=0 THEN 'Same' WHEN i%5=1 THEN 'same' ELSE '作者 '||(i%97) END,
        CASE WHEN i%37=0 THEN 'banned' ELSE 'active' END,
        '[{"value":"Earlier name"}]', json_object('fixture', hex(zeroblob(512)))
      FROM n ORDER BY (i * 331) % 16321;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<80000),
        videos(i, author) AS (SELECT i, CASE WHEN i<=16000 THEN i+320 ELSE 1+i%320 END FROM n)
      INSERT INTO short_videos (id, visibility, source_path, author_sec_uid, author_name, owner_user_id, author_following, cover_source, mtime_ms)
      SELECT 'video-'||i, 'local_only', '', 'sec-'||author, 'Fallback '||author, 'user-'||author, i%3=0,
        CASE WHEN i%13=0 THEN 'sqlite' ELSE '' END, i FROM videos;
      COMMIT;
    `);

    const baselineMs = [], coldMs = [], warmMs = [];
    for (let trial = 0; trial < 3; trial++) {
      const reader = openReader();
      try {
        const start = performance.now();
        const expected = oracle(0, "all");
        baselineMs.push(Math.round(performance.now() - start));
        const cold = performance.now();
        const first = list(reader);
        coldMs.push(Math.round(performance.now() - cold));
        assert.deepEqual(first, expected);
        const warm = performance.now();
        const second = list(reader, 96);
        warmMs.push(Math.round(performance.now() - warm));
        assert.deepEqual(second, oracle(96, "all"), "count and NOCASE ties must preserve their order across pages");
      } finally { reader.store.close(); }
    }

    const reader = openReader();
    const prepare = reader.db.prepare.bind(reader.db);
    let directoryReads = 0, joinedCandidates = 0, mutateBeforeHydration = false;
    reader.db.prepare = sql => {
      if (sql.includes("SELECT grouped.*, banned.id IS NOT NULL")) directoryReads++;
      if (!sql.includes("AS (VALUES") || !sql.includes("LEFT JOIN short_video_users author_user")) return prepare(sql);
      if (mutateBeforeHydration) {
        mutateBeforeHydration = false;
        writer.exec(`
          BEGIN IMMEDIATE;
          UPDATE short_video_users SET nickname = 'New name', account_status = 'banned' WHERE id = 'user-1';
          INSERT INTO short_videos (id, visibility, source_path, author_sec_uid, owner_user_id)
          VALUES ('new-video', 'local_only', '', 'sec-1', 'user-1');
          COMMIT;
        `);
      }
      const statement = prepare(sql);
      return { all(...args) { joinedCandidates += (sql.match(/\(\?/gu) || []).length; return statement.all(...args); } };
    };
    const unchanged = list(reader);
    assert.equal(joinedCandidates, 320, "cold page should only join the 320 authors tied at its boundary");
    assert.equal(directoryReads, 1);
    mutateBeforeHydration = true;
    assert.deepEqual(list(reader), unchanged, "a writer committing before page hydration must not mix snapshot rows");
    assert.equal(directoryReads, 1, "an unchanged pinned snapshot must reuse its directory");
    const changed = list(reader);
    assert.notDeepEqual(changed, unchanged);
    assert.deepEqual(changed, oracle(0, "all"));
    assert.equal(directoryReads, 2, "the next author page must rebuild its directory after the external commit");
    assert.deepEqual(list(reader, 96, "banned"), oracle(96, "banned"));
    assert.deepEqual(list(reader, 1000000), oracle(1000000, "all"));
    assert.deepEqual(list(reader, 480), oracle(480, "all"), "oversized tie buckets must retain legacy ordering");

    writer.exec("DROP INDEX idx_short_video_users_account_status");
    const legacy = openReader();
    assert.deepEqual(list(legacy), oracle(0, "all"), "a catalog with the older schema must retain its full facet path");
    console.log(JSON.stringify({ check: "short-video-author-page", videos: 80000, authorGroups: unchanged.scopeTotal,
      baselineMs, coldMs, warmMs, firstPageProfileCandidates: 320 }));
  } finally {
    for (const reader of readers) reader.close();
    writer?.close();
    seed.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function verifyRouteErrorMapping() {
  const sent = [];
  await routeShortVideoApi(
    { method: "GET" },
    {},
    new URL("http://fixture/api/short-videos"),
    {
      listVideos: async () => {
        const error = new Error("private database details must not escape");
        error.code = "SHORT_VIDEO_DATABASE_UNAVAILABLE";
        error.statusCode = 503;
        throw error;
      },
      notFound() {},
      readJsonBody: async () => ({}),
      requireLocalAdmin: () => true,
      sendJson: (_res, status, body) => sent.push({ status, body }),
      shortVideoStore: {}
    }
  );
  assert.deepEqual(sent, [{
    status: 503,
    body: { error: "短视频数据库正在恢复，请稍后重试" }
  }], "worker database failures must preserve the public 503 mapping without internal details");
}

async function verifyRecommendedFailureMapping() {
  const workerUrl = new URL("./fixtures/short_video_stats_worker_failure.mjs", import.meta.url);
  const attemptBuffer = new SharedArrayBuffer(4);
  const logged = [];
  const errorClient = createShortVideoCatalogWorkerClient({
    dbPath: "private-path-must-not-escape",
    workerUrl,
    extraWorkerData: { attemptBuffer, listMode: "error" }
  });
  const store = {
    catalogStamp: () => "recommended-failure",
    listVideos: () => ({ stats: null, videos: [] })
  };
  const service = createShortVideoListStatsService({
    store,
    catalogWorker: errorClient,
    logger: { warn: (...values) => logged.push(values.map(String).join(" ")) }
  });
  try {
    await assert.rejects(
      service.list(new URL("http://fixture/api/short-videos?source=all&stats=0")),
      (error) => {
        assert.equal(error.statusCode, 503);
        assert.equal(error.retryable, true);
        assert.equal(error.expose, true);
        assert.equal(error.message, "短视频列表后台线程暂时不可用");
        assert(!error.message.includes("private-user"));
        return true;
      }
    );
    await assert.rejects(
      service.list(new URL("http://fixture/api/short-videos?source=recommended&stats=0")),
      (error) => {
        assert.equal(error.statusCode, 503);
        assert.equal(error.retryable, true);
        assert.equal(error.expose, true, "the sanitized recommendation failure must be marked safe for the public route");
        assert.equal(error.message, "短视频推荐后台线程暂时不可用");
        assert(!error.message.includes("private-user"));
        return true;
      }
    );
    assert(logged.some((entry) => entry.includes("secret-catalog.sqlite")), "the private failure may remain in internal logs");
    const sent = [];
    await routeShortVideoApi(
      { method: "GET" },
      {},
      new URL("http://fixture/api/short-videos?source=recommended&stats=0"),
      {
        listVideos: (url) => service.list(url),
        notFound() {},
        readJsonBody: async () => ({}),
        requireLocalAdmin: () => true,
        sendJson: (_res, status, body) => sent.push({ status, body }),
        shortVideoStore: {}
      }
    );
    assert.deepEqual(sent, [{
      status: 503,
      body: { error: "短视频推荐后台线程暂时不可用" }
    }], "recommended worker errors must cross the public route as a path-free 503");
  } finally {
    await errorClient.stop();
  }

  const exitClient = createShortVideoCatalogWorkerClient({
    dbPath: "private-path-must-not-escape",
    workerUrl,
    extraWorkerData: { attemptBuffer: new SharedArrayBuffer(4), listMode: "exit" }
  });
  const exitService = createShortVideoListStatsService({
    store,
    catalogWorker: exitClient,
    logger: { warn() {} }
  });
  try {
    await assert.rejects(
      exitService.list(new URL("http://fixture/api/short-videos?source=recommended&stats=0")),
      (error) => error?.statusCode === 503
        && error?.retryable === true
        && error?.message === "短视频推荐后台线程暂时不可用"
    );
    assert.equal(exitClient.diagnostics().workerStarts, 1, "recommended worker exit must fail bounded without a restart loop");
  } finally {
    await exitClient.stop();
  }
}

function createProductionShapeFixture(videoCount) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-video-stats-"));
  const dbPath = path.join(root, "catalog.sqlite");
  const coverDbPath = path.join(root, "covers.sqlite");
  const store = createShortVideoStore({
    dbPath,
    coverDbPath,
    roots: [],
    skipStartupMaintenance: false
  });
  store.summary();
  store.close();

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; BEGIN IMMEDIATE;");
  const insertVideo = db.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, visibility, media_type, is_liked, author_following,
      owner_user_id, author_sec_uid, author_name, title, description, tags_json, tags_text,
      published_at, liked_at, duration_ms, actual_pixels,
      digg_count, comment_count, collect_count, share_count, play_count,
      source_path, size_bytes, mtime_ms, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertAuthor = db.prepare(`
    INSERT INTO short_video_users (
      id, platform, sec_uid, nickname, profile_collected_at, updated_at
    ) VALUES (?, 'douyin', ?, ?, '2026-08-12T00:00:00.000Z', '2026-08-12T00:00:00.000Z')
  `);
  const insertWatch = db.prepare(`
    INSERT INTO short_video_watch_history (
      local_user_id, video_id, progress_ms, completed_count, last_watched_at
    ) VALUES ('local:self', ?, ?, ?, ?)
  `);
  const insertMembership = db.prepare(`
    INSERT INTO short_video_source_memberships (
      aweme_id, source_type, source_profile_id, first_seen_at, last_seen_at, updated_at
    ) VALUES (?, 'post', 'fixture-profile', '2026-01-01', '2026-01-01', '2026-01-01')
  `);
  try {
    for (let index = 0; index < 64; index += 1) {
      insertAuthor.run(`douyin:MS4wLjABFixtureAuthor${index}`, `MS4wLjABFixtureAuthor${index}`, `测试作者 ${index}`);
    }
    for (let index = 0; index < videoCount; index += 1) {
      const id = `fixture-${String(index).padStart(6, "0")}`;
      const awemeId = String(900000000000000000n + BigInt(index));
      const needle = index % 997 === 0 ? "needle-fixture 针" : "fixture";
      const topic = index % 389 === 0 ? "fixture-topic" : "fixture";
      const published = `2026-${String(index % 12 + 1).padStart(2, "0")}-${String(index % 28 + 1).padStart(2, "0")}T00:00:00.000Z`;
      insertVideo.run(
        id,
        awemeId,
        index % 101 === 0 ? "pending" : "local_only",
        index % 5 === 0 ? "gallery" : "video",
        index % 2,
        index % 3 === 0 ? 1 : 0,
        `douyin:MS4wLjABFixtureAuthor${index % 64}`,
        `MS4wLjABFixtureAuthor${index % 64}`,
        `测试作者 ${index % 64}`,
        `${needle} ${index}`,
        `生产形状统计夹具 ${index}`,
        JSON.stringify([topic]),
        topic,
        published,
        published,
        1000 + index % 300000,
        index % 7 === 0 ? 8294400 : 2073600,
        index % 10000,
        index % 1000,
        index % 500,
        index % 250,
        index % 100000,
        `X:\\fixture\\${id}.mp4`,
        1024 + index * 17,
        index,
        published
      );
      if (index % 13 === 0) insertWatch.run(id, index % 100000, index % 2, published);
      if (index % 17 === 0) insertMembership.run(awemeId);
    }
    const stamp = "2026-08-12T00:00:00.000Z";
    db.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('scanned_at', ?)").run(stamp);
    db.exec("COMMIT;");
    return { root, dbPath, coverDbPath, stamp };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally {
    db.close();
  }
}

function mutateFixtureStats(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("BEGIN IMMEDIATE");
    db.prepare("UPDATE short_videos SET digg_count = digg_count + 1000 WHERE id = 'fixture-000001'").run();
    db.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('scanned_at', '2026-08-12T00:00:01.000Z')").run();
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally {
    db.close();
  }
}

function legacyVideoStats(database, params) {
  const filter = videoFilter(params);
  const where = filter.where ? `WHERE ${filter.where}` : "";
  const row = database.prepare(`
    SELECT
      COALESCE(SUM(digg_count), 0) AS likes,
      COALESCE(SUM(comment_count), 0) AS comments,
      COALESCE(SUM(collect_count), 0) AS collects,
      COALESCE(SUM(share_count), 0) AS shares,
      COALESCE(SUM(play_count), 0) AS plays,
      COALESCE(SUM(size_bytes), 0) AS bytes,
      COALESCE(SUM(duration_ms), 0) AS durationMs
    FROM short_video_catalog
    ${where}
  `).get(...filter.args);
  return {
    likes: Number(row?.likes || 0),
    comments: Number(row?.comments || 0),
    collects: Number(row?.collects || 0),
    shares: Number(row?.shares || 0),
    plays: Number(row?.plays || 0),
    bytes: Number(row?.bytes || 0),
    durationMs: Number(row?.durationMs || 0)
  };
}

async function measureConcurrentHealth(dbPath, coverDbPath) {
  const client = createShortVideoCatalogWorkerClient({ dbPath });
  const store = createShortVideoStore({ dbPath, coverDbPath, roots: [], skipStartupMaintenance: true });
  const service = createShortVideoListStatsService({ store, catalogWorker: client });
  return measureConcurrentWorkerHealth(
    () => service.list(new URL("http://fixture/api/short-videos?source=all&includePending=1&limit=12&facets=0")),
    async () => {
      await client.stop();
      store.close();
    }
  );
}

async function measureConcurrentStatsHealthReadOnly(dbPath, stamp) {
  const client = createShortVideoCatalogWorkerClient({ dbPath });
  return measureConcurrentWorkerHealth(
    () => client.queryStats(
      normalizeShortVideoStatsFilter(new URLSearchParams("source=all&includePending=1")),
      { catalogStamp: stamp }
    ),
    () => client.stop()
  );
}

async function measureConcurrentRecommendedHealth(dbPath, coverDbPath) {
  const client = createShortVideoCatalogWorkerClient({ dbPath });
  const store = createShortVideoStore({ dbPath, coverDbPath, roots: [], skipStartupMaintenance: true });
  const service = createShortVideoListStatsService({ store, catalogWorker: client });
  return measureConcurrentWorkerHealth(
    () => service.list(new URL("http://fixture/api/short-videos?source=recommended&stats=0&limit=12&facets=0")),
    async () => {
      await client.stop();
      store.close();
    }
  );
}

async function measureConcurrentShortQueryHealth(dbPath, coverDbPath) {
  const client = createShortVideoCatalogWorkerClient({ dbPath });
  const store = createShortVideoStore({ dbPath, coverDbPath, roots: [], skipStartupMaintenance: true });
  const service = createShortVideoListStatsService({ store, catalogWorker: client });
  return measureConcurrentWorkerHealth(
    () => service.list(new URL("http://fixture/api/short-videos?source=all&q=%E9%92%88&sort=published&stats=0&limit=12&facets=0")),
    async () => {
      await client.stop();
      store.close();
    }
  );
}

async function measureConcurrentWorkerHealth(operation, stop) {
  let statsComplete = false;
  let observedDuringStats = 0;
  const server = http.createServer(async (req, res) => {
    if (req.url === "/health") {
      if (!statsComplete) observedDuringStats += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    try {
      const data = await operation();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    } catch (error) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error.message }));
    } finally {
      statsComplete = true;
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const eventLoopLags = [];
  const sampleIntervalMs = 5;
  let previousSampleAt = performance.now();
  const eventLoopTimer = setInterval(() => {
    const sampledAt = performance.now();
    eventLoopLags.push(Math.max(0, sampledAt - previousSampleAt - sampleIntervalMs));
    previousSampleAt = sampledAt;
  }, sampleIntervalMs);
  try {
    // Arm the lag probe before the request. A synchronous list page build would
    // otherwise delay both the first health fetch and its timer, producing a
    // deceptively healthy latency sample after the block has already ended.
    await delay(sampleIntervalMs * 3);
    const statsRequest = fetch(`${baseUrl}/stats`).then(async (response) => {
      assert.equal(response.status, 200);
      return response.json();
    });
    await delay(10);
    const timings = [];
    for (let index = 0; index < 30; index += 1) {
      const startedAt = performance.now();
      const response = await fetch(`${baseUrl}/health`);
      await response.arrayBuffer();
      timings.push(performance.now() - startedAt);
      await delay(8);
    }
    await statsRequest;
    timings.sort((left, right) => left - right);
    return {
      observedDuringStats,
      p95Ms: percentile(timings, 0.95),
      maxMs: Math.max(...timings),
      eventLoopP95Ms: percentile([...eventLoopLags].sort((left, right) => left - right), 0.95),
      eventLoopMaxMs: Math.max(0, ...eventLoopLags)
    };
  } finally {
    clearInterval(eventLoopTimer);
    await new Promise((resolve) => server.close(resolve));
    await stop();
  }
}

async function verifyEventLoopLagGate() {
  const blocked = await measureConcurrentWorkerHealth(
    async () => {
      const blockedUntil = performance.now() + 320;
      while (performance.now() < blockedUntil) {
        // Intentional fixture-only main-thread block: the pre-armed lag probe
        // must detect this even though health requests start afterwards.
      }
      return { ok: true };
    },
    async () => {}
  );
  assert(
    blocked.eventLoopMaxMs >= 250,
    `the health gate must detect a synchronous main-thread block (observed ${blocked.eventLoopMaxMs.toFixed(1)}ms)`
  );
}

async function verifyBusyRecovery() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-video-busy-"));
  const dbPath = path.join(root, "busy.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = DELETE;
    CREATE TABLE short_video_catalog (
      visibility TEXT, is_liked INTEGER, author_following INTEGER, last_watched_at TEXT,
      digg_count INTEGER, comment_count INTEGER, collect_count INTEGER, share_count INTEGER,
      play_count INTEGER, size_bytes INTEGER, duration_ms INTEGER
    );
    INSERT INTO short_video_catalog VALUES ('local_only', 1, 0, '', 1, 2, 3, 4, 5, 6, 7);
  `);
  db.close();
  const locker = new DatabaseSync(dbPath);
  locker.exec("BEGIN EXCLUSIVE;");
  const client = createShortVideoCatalogWorkerClient({ dbPath, statsRetryLimit: 1 });
  const release = setTimeout(() => locker.exec("ROLLBACK"), 600);
  try {
    const result = await client.queryStats(
      normalizeShortVideoStatsFilter(new URLSearchParams("source=all")),
      { catalogStamp: "busy-recovery" }
    );
    assert.equal(result.likes, 1, "a bounded SQLITE_BUSY retry must recover after the writer releases");
    assert(client.diagnostics().statsDispatches <= 2, "SQLITE_BUSY recovery must remain bounded");
  } finally {
    clearTimeout(release);
    try { locker.exec("ROLLBACK"); } catch {}
    locker.close();
    await client.stop();
    removeFixture(root);
  }
}

async function verifyInFlightInvalidation() {
  const attemptBuffer = new SharedArrayBuffer(4);
  Atomics.store(new Int32Array(attemptBuffer), 0, 1);
  const valueBuffer = new SharedArrayBuffer(4);
  const client = createShortVideoCatalogWorkerClient({
    dbPath: "ignored-by-fixture-worker",
    workerUrl: new URL("./fixtures/short_video_stats_worker_failure.mjs", import.meta.url),
    extraWorkerData: { attemptBuffer, valueBuffer, failFirst: false, delayMs: 120 }
  });
  let revision = 0;
  let pageCalls = 0;
  const store = {
    catalogStamp: () => `controlled-${revision}`,
    listVideos: () => {
      assert.fail("stats-enabled lists must not construct a page on the HTTP thread");
    }
  };
  const service = createShortVideoListStatsService({ store, catalogWorker: {
    query: (...args) => { pageCalls += 1; return client.query(...args); },
    queryStats: (...args) => client.queryStats(...args)
  } });
  try {
    const pending = service.list(new URL("http://fixture/api/short-videos?source=all"));
    while (client.diagnostics().statsDispatches < 1) await delay(1);
    revision = 1;
    Atomics.store(new Int32Array(valueBuffer), 0, 1);
    client.invalidateStats();
    const result = await pending;
    assert.equal(pageCalls, 2, "stats invalidation must recompute the whole page once");
    assert.equal(result.revision, 1, "the retried page must use the post-mutation revision");
    assert.equal(result.stats.likes, 1, "the retried stats must use the post-mutation revision");
    assert.equal(client.diagnostics().statsDispatches, 2, "stale stats must trigger one bounded replacement aggregate");
    assert.equal(client.diagnostics().cacheEntries, 1, "the stale worker result must not re-enter the cache");
    const hot = await service.list(new URL("http://fixture/api/short-videos?source=all"));
    assert.equal(hot.revision, hot.stats.likes, "hot payload must remain revision-coherent");
    assert.equal(client.diagnostics().statsDispatches, 2, "the coherent retry result must seed the hot cache");
    client.invalidateStats();
    const repeatedlyInvalidated = service.list(new URL("http://fixture/api/short-videos?source=all"));
    while (client.diagnostics().statsDispatches < 3) await delay(1);
    revision = 2;
    Atomics.store(new Int32Array(valueBuffer), 0, 2);
    client.invalidateStats();
    while (client.diagnostics().statsDispatches < 4) await delay(1);
    revision = 3;
    Atomics.store(new Int32Array(valueBuffer), 0, 3);
    client.invalidateStats();
    await assert.rejects(repeatedlyInvalidated, (error) => (
      error?.code === "SHORT_VIDEO_STATS_STALE" && error?.statusCode === 503
    ));
    assert.equal(client.diagnostics().statsDispatches, 4, "repeated invalidation must stop after one whole-payload retry");
    assert.equal(client.diagnostics().cacheEntries, 0, "neither repeatedly stale worker result may enter the cache");
  } finally {
    await client.stop();
  }
}

async function verifyWorkerRestartAbortAndBoundedLru() {
  const attemptBuffer = new SharedArrayBuffer(4);
  const failureWorkerUrl = new URL("./fixtures/short_video_stats_worker_failure.mjs", import.meta.url);
  const client = createShortVideoCatalogWorkerClient({
    dbPath: "ignored-by-fixture-worker",
    statsCacheLimit: 4,
    statsRetryLimit: 1,
    workerUrl: failureWorkerUrl,
    extraWorkerData: { attemptBuffer, failFirst: true }
  });
  try {
    const result = await client.queryStats({}, { catalogStamp: "restart" });
    assert.equal(result.likes, 11, "a single worker crash must recover on the bounded restart");
    assert.equal(client.diagnostics().statsRetries, 1, "worker crash must retry exactly once");
    assert.equal(client.diagnostics().workerStarts, 2, "worker crash must create one replacement worker");
    for (let index = 0; index < 8; index += 1) {
      await client.queryStats({}, { catalogStamp: `lru-${index}` });
    }
    assert.equal(client.diagnostics().cacheEntries, 4, "stats cache must evict to its configured LRU bound");
  } finally {
    await client.stop();
  }
  await client.start();
  assert.equal(client.diagnostics().workerActive, false, "runtime restart must reopen the client without eagerly starting a worker");
  const restarted = await client.queryStats({}, { catalogStamp: "runtime-restart" });
  assert.equal(restarted.likes, 11, "a stopped stats client must serve again after runtime start");
  assert.equal(client.diagnostics().workerStarts, 3, "the restarted client must create exactly one lazy replacement worker");
  await client.stop();

  const abortAttempts = new SharedArrayBuffer(4);
  Atomics.store(new Int32Array(abortAttempts), 0, 1);
  const abortClient = createShortVideoCatalogWorkerClient({
    dbPath: "ignored-by-fixture-worker",
    workerUrl: failureWorkerUrl,
    extraWorkerData: { attemptBuffer: abortAttempts, failFirst: false, delayMs: 200 }
  });
  try {
    const controller = new AbortController();
    const pending = abortClient.queryStats({}, { catalogStamp: "abort", signal: controller.signal });
    assert.equal(abortClient.diagnostics().statsDispatches, 1);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError", code: "ABORT_ERR" });
    assert.equal(abortClient.diagnostics().activeRequests, 1, "aborting the waiter leaves the worker slot occupied");
    // The worker is serial. Its next reply proves the physical stats request
    // finished, regardless of how long starting the thread took.
    await abortClient.query(new URL("http://fixture/api/short-videos?stats=0"));
    assert.equal(Atomics.load(new Int32Array(abortAttempts), 0), 2, "the aborted read ran exactly once");
    assert.equal(abortClient.diagnostics().singleFlights, 0, "an aborted waiter must not leak a single-flight entry");
  } finally {
    await abortClient.stop();
  }
  assert.equal(abortClient.diagnostics().pendingRequests, 0, "abort shutdown must settle worker requests");
}

async function verifyCorruptDatabaseFailure() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-video-corrupt-"));
  const dbPath = path.join(root, "private-catalog-name.sqlite");
  fs.writeFileSync(dbPath, Buffer.from("this is not sqlite"));
  const client = createShortVideoCatalogWorkerClient({ dbPath, statsRetryLimit: 1 });
  try {
    await assert.rejects(
      client.queryStats({}, { catalogStamp: "corrupt" }),
      (error) => {
        assert.equal(error.statusCode, 503);
        assert.equal(error.message, "短视频数据库正在恢复，请稍后重试");
        assert(!error.message.includes(path.basename(dbPath)), "database errors must not expose the database path");
        return true;
      }
    );
    assert.equal(client.diagnostics().statsDispatches, 1, "corruption must fail closed without futile retries");
  } finally {
    await client.stop();
    assert.equal(client.diagnostics().pendingRequests, 0);
    removeFixture(root);
  }
}

async function runRealReadOnlyBenchmark(dbPath) {
  assert(fs.statSync(dbPath).isFile(), "--real-db must point to a SQLite file");
  const params = new URLSearchParams(argumentValue("--filter") || "source=all");
  const filter = normalizeShortVideoStatsFilter(params);
  const database = new DatabaseSync(dbPath, { readOnly: true });
  let expected;
  let legacyMs;
  let stamp;
  try {
    const startedAt = performance.now();
    expected = legacyVideoStats(database, params);
    legacyMs = performance.now() - startedAt;
    const values = database.prepare(`
      SELECT key, value FROM short_video_meta
      WHERE key IN ('scanned_at', 'download_manager_imported_at', 'download_manager_following_imported_at', 'deleted_at')
      ORDER BY key
    `).all();
    stamp = JSON.stringify(values);
  } finally {
    database.close();
  }
  const client = createShortVideoCatalogWorkerClient({ dbPath });
  try {
    const coldStartedAt = performance.now();
    const actual = await client.queryStats(filter, { catalogStamp: stamp });
    const workerColdMs = performance.now() - coldStartedAt;
    const hotStartedAt = performance.now();
    const hot = await client.queryStats(filter, { catalogStamp: stamp });
    const workerHotMs = performance.now() - hotStartedAt;
    assert.deepEqual(actual, expected, "real read-only worker result must match the legacy aggregate");
    assert.deepEqual(hot, expected, "real read-only hot cache must match the legacy aggregate");
    const health = await measureConcurrentStatsHealthReadOnly(dbPath, `real:${stamp}`);
    assert(health.observedDuringStats > 0, "real read-only health probes must overlap the worker aggregate");
    assert(health.p95Ms < 250, `real read-only worker health p95 must remain responsive (${health.p95Ms.toFixed(1)}ms)`);
    assert(health.eventLoopMaxMs < 250, `real read-only worker must not block the event loop (${health.eventLoopMaxMs.toFixed(1)}ms)`);
    console.log(JSON.stringify({
      check: "short-video-stats-real-readonly",
      filter: Object.fromEntries(params),
      legacyMs: round(legacyMs),
      workerColdMs: round(workerColdMs),
      workerHotMs: round(workerHotMs),
      healthP95Ms: round(health.p95Ms),
      healthMaxMs: round(health.maxMs),
      eventLoopMaxMs: round(health.eventLoopMaxMs),
      stats: actual,
      dispatches: client.diagnostics().statsDispatches
    }));
  } finally {
    await client.stop();
  }
}

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? String(process.argv[index + 1] || "") : "";
}

function percentile(values, ratio) {
  if (!values.length) return 0;
  return values[Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * ratio) - 1))];
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function round(value) {
  return Math.round(Number(value || 0) * 10) / 10;
}

function removeFixture(root) {
  const resolved = path.resolve(root);
  const tempRoot = path.resolve(os.tmpdir());
  const relative = path.relative(tempRoot, resolved);
  assert(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "fixture cleanup must stay inside the temp directory");
  fs.rmSync(resolved, { recursive: true, force: true });
}
