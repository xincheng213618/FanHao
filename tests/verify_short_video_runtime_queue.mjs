import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

import { createShortVideosRuntime } from "../src/modules/short-videos/server/runtime.js";
import { createShortVideoSmoothWarmupWorkerClient } from "../src/modules/short-videos/server/smooth-warmup-worker-client.js";
import { createShortVideoStore } from "../src/modules/short-videos/server/store.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-video-runtime-"));
const dbPath = path.join(tempDir, "short-videos.sqlite");
const cacheRoot = path.join(tempDir, "cache");
const sourceRoot = path.join(tempDir, "videos");
const renditionDir = path.join(cacheRoot, "short-videos", "renditions");
let runtime;
let transcodeConcurrency = 2;

try {
  runtime = createShortVideosRuntime({
    dbPath,
    downloadManagerDbPath: "",
    downloadManagerSyncMs: 0,
    ffmpegPath: "ffmpeg",
    ffprobePath: "ffprobe",
    hasNvenc: false,
    roots: [],
    mediaResponseService: { serveImage() {} },
    mediaStreamService: { serveVideo() {} },
    notFound() {},
    readJsonBody: async (req) => req?.body || {},
    requireLocalAdmin: () => true,
    sendJson(res, status, data) {
      res.status = status;
      res.data = data;
    },
    autoSmoothWarmup: true,
    getTranscodeConcurrency: () => transcodeConcurrency,
    setTranscodeConcurrency: (value) => {
      transcodeConcurrency = value;
      return transcodeConcurrency;
    },
    sharedCache: {
      rootDir: cacheRoot,
      scheduleCleanup() {},
      touch() {}
    }
  });
  // Production keeps the multi-gigabyte catalog lazy; this isolated fixture
  // initializes its empty schema explicitly before inserting test rows.
  runtime.store.warm();

  fs.mkdirSync(sourceRoot, { recursive: true });
  fs.mkdirSync(renditionDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  const insert = db.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, visibility, media_type, title, source_path, metadata_json,
      digg_count, liked_at, mtime_ms, size_bytes, actual_width, actual_height,
      actual_codec, actual_frame_rate, actual_pixels, actual_long_edge
    ) VALUES (?, ?, 'local_only', 'video', ?, ?, '{}', ?, ?, ?, 4096, 1080, 2160, 'hevc', 60, 2332800, 2160)
  `);
  const reportIssue = db.prepare(`
    INSERT INTO short_video_playback_issues (
      video_id, reason, occurrences, first_reported_at, last_reported_at, active
    ) VALUES (?, 'first-frame-timeout', 1, ?, ?, 1)
  `);
  db.exec("BEGIN");
  for (let index = 0; index < 530; index += 1) {
    const id = `runtime-page-${String(index).padStart(4, "0")}`;
    const sourcePath = path.join(sourceRoot, `${id}.mp4`);
    const mtimeMs = 1000 + index;
    const reportedAt = `2026-07-15T00:00:${String(index % 60).padStart(2, "0")}.000Z`;
    insert.run(id, id, id, sourcePath, 1_000_000 - index, `2026-07-15T00:00:${String(index % 60).padStart(2, "0")}.000Z`, mtimeMs);
    reportIssue.run(id, reportedAt, reportedAt);
    if (index >= 512) continue;
    const version = crypto.createHash("sha1")
      .update(`${sourcePath}:4096:${mtimeMs}:h264:30:2560:v2`)
      .digest("hex")
      .slice(0, 18);
    fs.writeFileSync(path.join(renditionDir, `${id}-${version}-2k30-h264.mp4`), "cached rendition");
  }
  db.exec("COMMIT");
  db.close();

  await verifyDedicatedWarmupWorkerResponsiveness();
  await verifyIndependentCatalogReads();
  await verifySuggestionHttpResponsiveness();
  await runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 1900));
  const response = {};
  await runtime.routeApi(
    { method: "GET" },
    response,
    new URL("http://127.0.0.1/api/short-videos/playback-cache-status")
  );
  const smooth = response.data?.smooth || {};
  assert.equal(response.status, 200);
  assert.equal(smooth.warmupCandidates, 530, "observed playback issue total must include rows beyond the in-memory backlog limit");
  assert.equal(smooth.warmupWorker?.workerStarts, 1, "smooth warmup must use its dedicated read-only worker");
  assert.equal(smooth.warmupWorker?.countDispatches, 1, "candidate count must leave the HTTP event loop");
  assert.ok(smooth.warmupWorker?.candidateDispatches >= 3, "candidate pages must leave the HTTP event loop");
  assert.equal(smooth.scanOffset, 530, "candidate scan must page past the first 512 rows");
  assert.equal(smooth.scanComplete, true, "candidate scan must terminate after the final page");
  assert.equal(smooth.resolved, 512, "already resolved rows must make room for later pages without creating jobs");
  assert.equal(smooth.cacheIndexEntries, 512, "warmup must discover resolved rendition markers with one directory index");
  assert.ok(smooth.warmupDurationMs < 500, `indexed warmup must stay below 500ms, got ${smooth.warmupDurationMs}ms`);
  assert.equal(smooth.jobs, 3, "only the bounded active job quota may be materialized");
  assert.equal(smooth.backlog, 15, "all remaining rows after the first three jobs must stay in the bounded backlog");
  assert.equal(smooth.pipeline?.encoder, "libx264", "diagnostics must report the configured CPU encoder when NVENC is unavailable");
  assert.equal(smooth.pipeline?.concurrency, 2, "diagnostics must report the configured FFmpeg process concurrency");
  assert.equal(smooth.pipeline?.schedulingPolicy, "continuous", "playback must not pause or delay the FFmpeg queue");
  assert.equal(smooth.queue?.length, 3, "diagnostics must expose the bounded set of materialized jobs");
  assert.match(smooth.queue?.[0]?.title || "", /^runtime-page-/, "queued diagnostics must include catalog-backed display names");
  assert.match(smooth.queue?.[0]?.source?.path || "", /runtime-page-\d+\.mp4$/, "queued diagnostics must expose the exact source file path");
  const concurrencyResponse = {};
  await runtime.routeApi(
    { method: "POST", body: { action: "set-concurrency", concurrency: 3 } },
    concurrencyResponse,
    new URL("http://127.0.0.1/api/short-videos/playback-cache-control")
  );
  assert.equal(concurrencyResponse.status, 200, "local admin must be able to configure FFmpeg concurrency");
  assert.equal(concurrencyResponse.data?.status?.smooth?.concurrency, 3);
  const pauseResponse = {};
  await runtime.routeApi(
    { method: "POST", body: { action: "pause" } },
    pauseResponse,
    new URL("http://127.0.0.1/api/short-videos/playback-cache-control")
  );
  assert.equal(pauseResponse.status, 200, "local admin must be able to pause smooth transcoding");
  assert.equal(pauseResponse.data?.status?.smooth?.pausedByUser, true);
  const resumeResponse = {};
  await runtime.routeApi(
    { method: "POST", body: { action: "resume" } },
    resumeResponse,
    new URL("http://127.0.0.1/api/short-videos/playback-cache-control")
  );
  assert.equal(resumeResponse.status, 200, "local admin must be able to resume smooth transcoding");
  assert.equal(resumeResponse.data?.status?.smooth?.pausedByUser, false);
  const authorsResponse = {};
  await runtime.routeApi(
    { method: "GET" },
    authorsResponse,
    new URL("http://127.0.0.1/api/short-videos/authors?q=missing&limit=10")
  );
  assert.equal(authorsResponse.status, 200, "author reads must be served by the prewarmed catalog worker");
  assert.equal(authorsResponse.data?.total, 0);
  const facetsResponse = {};
  await runtime.routeApi(
    { method: "GET" },
    facetsResponse,
    new URL("http://127.0.0.1/api/short-videos/facets")
  );
  assert.equal(facetsResponse.status, 200, "facet reads must share the prewarmed catalog worker");
  assert.equal(facetsResponse.data?.summary?.totals?.videos, 530);

  const lockDb = new DatabaseSync(dbPath);
  lockDb.exec("BEGIN IMMEDIATE");
  const watchResponse = {};
  const watchRequest = runtime.routeApi(
    { method: "PUT", body: { progressMs: 1250 } },
    watchResponse,
    new URL("http://127.0.0.1/api/short-videos/runtime-page-0000/watch")
  );
  await new Promise((resolve) => setTimeout(resolve, 80));
  const healthResponse = {};
  const healthStartedAt = performance.now();
  await runtime.routeApi(
    { method: "GET" },
    healthResponse,
    new URL("http://127.0.0.1/api/short-videos/playback-cache-status")
  );
  const healthDurationMs = performance.now() - healthStartedAt;
  assert.equal(healthResponse.status, 200, "media-adjacent status requests must keep running while a watch write is locked");
  assert.ok(healthDurationMs < 100, `watch SQLite lock must not block the HTTP event loop, got ${healthDurationMs.toFixed(1)}ms`);
  assert.equal(watchResponse.status, undefined, "the locked watch write must still be pending in its worker");
  lockDb.exec("ROLLBACK");
  lockDb.close();
  await watchRequest;
  assert.equal(watchResponse.status, 200, "watch write must complete after the SQLite lock is released");
  assert.equal(watchResponse.data?.watch?.progressMs, 1250);

  const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
  const savedWatch = verifyDb.prepare(`
    SELECT progress_ms
    FROM short_video_watch_history
    WHERE local_user_id = 'local:self' AND video_id = 'runtime-page-0000'
  `).get();
  verifyDb.close();
  assert.equal(savedWatch?.progress_ms, 1250, "worker writes must remain linked to the existing short-video database");
  await runtime.stop();
  const stoppedProbe = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(
      Number(stoppedProbe.prepare("SELECT COUNT(*) AS count FROM short_video_delete_jobs WHERE owner_id <> ''").get()?.count || 0),
      0,
      "runtime stop must close the store and release every persisted delete owner"
    );
  } finally {
    stoppedProbe.close();
  }
  assert.equal(runtime.store.deleteJobStatus().ok, true, "the same runtime store must reopen safely after stop");
  await runtime.start();
  const reopenedStatus = {};
  await runtime.routeApi(
    { method: "GET" },
    reopenedStatus,
    new URL("http://127.0.0.1/api/short-videos/delete-jobs")
  );
  assert.equal(reopenedStatus.status, 200, "a stopped runtime must start again with a fresh store owner");
  await runtime.stop();
  await verifyActiveDeleteStopDrain();
  await verifySameTickStartStopLifecycle();
  await verifyActiveRecoveryStartStopLifecycle();
  await verifyPendingStartupFailsClosed();
  console.log(`short-video-runtime-queue: ok (530 observed playback issues; locked watch write kept HTTP responsive at ${healthDurationMs.toFixed(1)}ms)`);
} finally {
  await runtime?.stop();
  runtime?.store?.close();
  fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

async function verifyDedicatedWarmupWorkerResponsiveness() {
  const delayedWorker = createShortVideoSmoothWarmupWorkerClient({
    dbPath,
    downloadManagerDbPath: "",
    ffmpegPath: "ffmpeg",
    roots: [],
    extraWorkerData: { queryDelayMs: 250 }
  });
  try {
    let querySettled = false;
    const countQuery = delayedWorker.queryCount().finally(() => { querySettled = true; });
    const timerStartedAt = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const timerDurationMs = performance.now() - timerStartedAt;
    assert.ok(timerDurationMs < 100, `worker warmup must not block the main event loop, got ${timerDurationMs.toFixed(1)}ms`);
    assert.equal(querySettled, false, "the responsiveness check must run while the worker query is still active");
    assert.equal(await countQuery, 530);
    assert.equal(delayedWorker.diagnostics().countDispatches, 1);
  } finally {
    await delayedWorker.stop();
  }
}

async function verifyIndependentCatalogReads() {
  const workers = [];
  const authorDispatched = Promise.withResolvers();
  const recommendationDispatched = Promise.withResolvers();
  const suggestionDispatched = Promise.withResolvers();
  const deadline = Promise.withResolvers();
  const watchdog = setTimeout(() => deadline.reject(new Error("slow catalog reads blocked independent browsing requests")), 3000);
  const within = promise => Promise.race([promise, deadline.promise]);
  const queueRuntime = createShortVideosRuntime({
    dbPath,
    roots: [],
    mediaResponseService: { serveImage() {} },
    mediaStreamService: { serveVideo() {} },
    sendJson(res, status, data) { res.status = status; res.data = data; },
    sharedCache: { rootDir: path.join(tempDir, "catalog-queues"), scheduleCleanup() {}, touch() {} },
    catalogWorkerOptions: {
      pendingRequestLimit: 1,
      workerFactory() {
        const worker = new EventEmitter();
        worker.terminations = 0;
        worker.sources = [];
        worker.suggestions = [];
        workers.push(worker);
        worker.terminate = async () => { worker.terminations++; return 0; };
        worker.postMessage = message => {
          if (!message.id) return;
          const source = new URL(message.url).searchParams.get("source");
          if (message.type === "authors") return authorDispatched.resolve(worker);
          if (source === "recommended") return recommendationDispatched.resolve(worker);
          if (message.type === "suggestions") {
            worker.suggestions.push(message.id);
            return suggestionDispatched.resolve(worker);
          }
          worker.sources.push(source);
          queueMicrotask(() => worker.emit("message", { id: message.id, ok: true, data: { source, videos: [] } }));
        };
        return worker;
      }
    }
  });

  const get = async (pathname, response = {}, request = { method: "GET" }) => {
    assert.equal(await queueRuntime.routeApi(request, response, new URL(`http://fixture${pathname}`)), true);
    return response;
  };
  const pending = [];
  try {
    const authors = {}, recommended = {};
    pending.push(get("/api/short-videos/authors?limit=96&offset=96&filter=all", authors));
    const authorWorker = await within(authorDispatched.promise);
    pending.push(get("/api/short-videos?source=recommended&sort=recommended&limit=48&stats=0&facets=0&users=0", recommended));
    const recommendationWorker = await within(recommendationDispatched.promise);
    assert.notEqual(recommendationWorker, authorWorker, "a cold author page must not queue recommendations behind it");

    for (const [source, sort] of [["all", "published"], ["liked", "published"], ["history", "watched"]]) {
      const response = await within(get(`/api/short-videos?source=${source}&sort=${sort}&limit=48&stats=0&facets=0&users=0`));
      assert.equal(response.status, 200, `${source} must load while authors and recommendations are still held`);
      assert.equal(response.data?.source, source);
    }
    assert.equal(authors.status, undefined);
    assert.equal(recommended.status, undefined);
    assert.equal(workers.length, 3, "browsing separation must use a fixed number of worker owners");
    assert.deepEqual(workers.find(worker => worker !== authorWorker && worker !== recommendationWorker)?.sources, ["all", "liked", "history"]);

    const activeRequest = Object.assign(new EventEmitter(), { method: "GET" });
    const activeResponse = {};
    const active = get("/api/short-videos/suggestions?q=ru", activeResponse, activeRequest);
    pending.push(active);
    const suggestionWorker = await within(suggestionDispatched.promise);
    assert.equal(workers.length, 4, "search suggestions must have one dedicated worker started on demand");
    assert.notEqual(suggestionWorker, authorWorker);
    assert.notEqual(suggestionWorker, recommendationWorker);

    const queuedResponse = new EventEmitter();
    const queued = get("/api/short-videos/suggestions?q=un", queuedResponse);
    pending.push(queued);
    const overflow = await within(get("/api/short-videos/suggestions?q=nt"));
    assert.equal(overflow.status, 503);
    assert.equal(overflow.data.retryable, true, "suggestions must honor bounded catalog admission");
    const feed = await within(get("/api/short-videos?source=all&sort=published&limit=48&offset=48&stats=0&facets=0&users=0"));
    assert.equal(feed.status, 200, "feed reads must remain independent of queued suggestion reads");

    queuedResponse.destroyed = true;
    queuedResponse.emit("close");
    await within(queued);
    assert.equal(queuedResponse.status, undefined, "a disconnected queued request must leave without a response");
    activeRequest.aborted = true;
    activeRequest.emit("aborted");
    await within(active);
    assert.equal(activeResponse.status, undefined, "a disconnected active request must leave without a response");
    assert.equal(activeRequest.listenerCount("aborted"), 0);
    assert.equal(queuedResponse.listenerCount("close"), 0);

    const failedResponse = {};
    const failed = get("/api/short-videos/suggestions?q=ti", failedResponse);
    pending.push(failed);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(suggestionWorker.suggestions.length, 1, "an abandoned SQLite read retains the physical worker slot");
    suggestionWorker.emit("message", { ok: true, id: suggestionWorker.suggestions[0], data: { suggestions: [] } });
    assert.equal(suggestionWorker.suggestions.length, 2, "only the remaining queued suggestion reaches the worker");
    suggestionWorker.emit("message", { ok: false, id: suggestionWorker.suggestions[1], error: "private fixture details" });
    await within(failed);
    assert.deepEqual(failedResponse, { status: 503, data: { error: "短视频搜索建议读取失败" } },
      "a failed suggestion worker must return a sanitized error instead of rerunning the lookup on the request thread");

    const stoppedSuggestion = {};
    pending.push(get("/api/short-videos/suggestions?q=me", stoppedSuggestion));
    await new Promise(resolve => setImmediate(resolve));
    await within(queueRuntime.stop());
    await within(Promise.all(pending));
    assert.deepEqual(workers.map(worker => worker.terminations), [1, 1, 1, 1], "runtime stop must retire every catalog worker");
    assert.equal(authors.status, 503);
    assert.equal(recommended.status, 503);
    assert.equal(stoppedSuggestion.status, 503);
    assert.equal(stoppedSuggestion.data.retryable, true);
  } finally {
    clearTimeout(watchdog);
    await queueRuntime.stop();
    await Promise.allSettled(pending);
  }
}

async function verifySuggestionHttpResponsiveness() {
  const barrier = new Int32Array(new SharedArrayBuffer(4));
  const dispatched = Promise.withResolvers();
  const sendJson = (res, status, data) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
  };
  const suggestionsRuntime = createShortVideosRuntime({
    dbPath,
    roots: [],
    sendJson,
    catalogWorkerOptions: {
      workerFactory(url, options) {
        const worker = new Worker(`
          const { workerData } = require("node:worker_threads");
          Atomics.wait(new Int32Array(workerData.barrier), 0, 0, 3000);
          import(workerData.entryPoint);
        `, {
          eval: true,
          workerData: { ...options.workerData, barrier: barrier.buffer, entryPoint: url.href }
        });
        const postMessage = worker.postMessage.bind(worker);
        worker.postMessage = message => {
          postMessage(message);
          if (message.type === "suggestions") dispatched.resolve();
        };
        return worker;
      }
    }
  });
  const expectedStore = createShortVideoStore({ dbPath, roots: [], readOnly: true, skipStartupMaintenance: true });
  const release = () => {
    Atomics.store(barrier, 0, 1);
    Atomics.notify(barrier, 0);
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/health") return sendJson(res, 200, { ok: true });
    if (!await suggestionsRuntime.routeApi(req, res, url)) sendJson(res, 404, {});
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const read = async pathname => {
      const response = await fetch(origin + pathname, { signal: AbortSignal.timeout(4000) });
      assert.equal(response.status, 200);
      return response.json();
    };
    const firstPath = "/api/short-videos/suggestions?q=ru&media=video&limit=2";
    let suggestionDone = false;
    const suggestion = read(firstPath).finally(() => { suggestionDone = true; });
    await Promise.race([dispatched.promise, suggestion]);
    assert.equal(suggestionDone, false, "the HTTP lookup must reach the worker before the suggestion response completes");
    assert.deepEqual(await read("/health"), { ok: true });
    assert.equal(suggestionDone, false, "another HTTP request must complete while the suggestion worker is held");
    release();
    const expected = pathname => expectedStore.searchSuggestions(new URL(pathname, origin));
    const first = await suggestion;
    assert.equal(first.suggestions.length, 2, "the two-character fixture must reach the real title lookup");
    assert.deepEqual(first, expected(firstPath));
    for (const query of ["q=%25", "q=ru&media=gallery", "q=ru&author=unknown", "q=runtime"]) {
      const pathname = `/api/short-videos/suggestions?${query}`;
      assert.deepEqual(await read(pathname), expected(pathname));
    }
    const scope = new URLSearchParams({ q: "短词", media: "gallery", author: "fixture-suggestion" });
    const mutationPath = `/api/short-videos/suggestions?${scope}`;
    const writer = new DatabaseSync(dbPath);
    try {
      assert.deepEqual((await read(mutationPath)).suggestions, []);
      writer.exec(`INSERT INTO short_videos(id, aweme_id, title, source_path, visibility, media_type, author_sec_uid)
        VALUES ('fixture-suggestion','aw-fixture-suggestion','短词初稿','synthetic-scope','local_only','gallery','fixture-suggestion')`);
      assert.equal((await read(mutationPath)).suggestions[0].label, "短词初稿");
      writer.exec("UPDATE short_videos SET title='短词定稿' WHERE id='fixture-suggestion'");
      assert.equal((await read(mutationPath)).suggestions[0].label, "短词定稿");
      writer.exec("DELETE FROM short_videos WHERE id='fixture-suggestion'");
      assert.deepEqual((await read(mutationPath)).suggestions, []);
    } finally {
      writer.exec("DELETE FROM short_videos WHERE id='fixture-suggestion'");
      writer.close();
    }
  } finally {
    release();
    await suggestionsRuntime.stop();
    expectedStore.close();
    await new Promise(resolve => server.close(resolve));
  }
}

async function verifyActiveDeleteStopDrain() {
  const root = path.join(tempDir, "active-delete-stop");
  const mediaRoot = path.join(root, "media");
  const activeDbPath = path.join(root, "short-videos.sqlite");
  const activeCacheRoot = path.join(root, "cache");
  fs.mkdirSync(mediaRoot, { recursive: true });
  let releaseDelete = null;
  let signalDeleteEntered = null;
  const deleteEntered = new Promise((resolve) => { signalDeleteEntered = resolve; });
  const deleteBlocked = new Promise((resolve) => { releaseDelete = resolve; });
  let activeRuntime = null;
  let deletion = null;
  let stopPromise = null;
  try {
    activeRuntime = createShortVideosRuntime({
      dbPath: activeDbPath,
      downloadManagerDbPath: "",
      downloadManagerSyncMs: 0,
      ffmpegPath: "ffmpeg",
      roots: [mediaRoot],
      mediaResponseService: { serveImage() {} },
      mediaStreamService: { serveVideo() {} },
      notFound() {},
      readJsonBody: async (req) => req?.body || {},
      requireLocalAdmin: () => true,
      sendJson(res, status, data) { res.status = status; res.data = data; },
      sharedCache: { rootDir: activeCacheRoot, scheduleCleanup() {}, touch() {} },
      runtimeTestHooks: {
        deleteJobTestHooks: {
          async afterItemIsolationIntent() {
            signalDeleteEntered();
            await deleteBlocked;
          }
        }
      }
    });
    activeRuntime.store.warm();
    const activeSource = path.join(mediaRoot, "active.mp4");
    const rejectedSource = path.join(mediaRoot, "rejected.mp4");
    fs.writeFileSync(activeSource, "active-delete-stop");
    fs.writeFileSync(rejectedSource, "rejected-delete-stop");
    const seed = new DatabaseSync(activeDbPath);
    try {
      const timestamp = "2026-08-13T00:00:00.000Z";
      const insert = seed.prepare(`
        INSERT INTO short_videos (id, source_path, file_name, imported_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      insert.run("active-delete-stop", activeSource, path.basename(activeSource), timestamp, timestamp);
      insert.run("rejected-delete-stop", rejectedSource, path.basename(rejectedSource), timestamp, timestamp);
    } finally {
      seed.close();
    }
    await activeRuntime.start();
    deletion = activeRuntime.store.deleteVideo("active-delete-stop");
    await deleteEntered;

    let stopSettled = false;
    stopPromise = activeRuntime.stop().finally(() => { stopSettled = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopSettled, false, "runtime.stop must remain pending while a delete execution is active");
    await assert.rejects(
      () => activeRuntime.store.recoverDeleteJobs(),
      (error) => error?.code === "SHORT_VIDEO_DELETE_SERVICE_CLOSING"
    );
    await assert.rejects(
      () => activeRuntime.store.deleteVideo("rejected-delete-stop"),
      (error) => error?.code === "SHORT_VIDEO_DELETE_SERVICE_CLOSING"
    );

    releaseDelete();
    releaseDelete = null;
    const [deleted] = await Promise.all([deletion, stopPromise]);
    deletion = null;
    stopPromise = null;
    assert.equal(deleted.status, "cleanup_pending", "runtime deletes must return after commit while cleanup drains in the background");
    assert.equal(fs.existsSync(activeSource), false);
    assert.equal(fs.readFileSync(rejectedSource, "utf8"), "rejected-delete-stop");
    const stopped = new DatabaseSync(activeDbPath, { readOnly: true });
    try {
      assert.equal(stopped.prepare("SELECT status FROM short_video_delete_jobs WHERE id = ?").get(deleted.jobId)?.status, "completed");
      assert.equal(Number(stopped.prepare("SELECT COUNT(*) AS count FROM short_video_delete_reservations WHERE released_at = ''").get()?.count || 0), 0);
      assert.equal(Number(stopped.prepare("SELECT COUNT(*) AS count FROM short_video_delete_jobs WHERE owner_id <> '' OR execution_token <> ''").get()?.count || 0), 0);
    } finally {
      stopped.close();
    }
    const renameProbe = `${root}-rename-probe`;
    fs.renameSync(root, renameProbe);
    fs.renameSync(renameProbe, root);
    assert.equal(activeRuntime.store.deleteJobStatus().ok, true, "a drained runtime store must reopen without a closing-state leak");
    assert.equal(activeRuntime.store.close(), true);
    assert.equal(activeRuntime.store.close(), true, "repeated close must remain idempotent after drain");
    await activeRuntime.stop();
  } finally {
    releaseDelete?.();
    await deletion?.catch(() => {});
    await stopPromise?.catch(() => {});
    await activeRuntime?.stop().catch(() => {});
    activeRuntime?.store.close();
  }
}

async function verifySameTickStartStopLifecycle() {
  const root = path.join(tempDir, "same-tick-start-stop");
  const lifecycleDbPath = path.join(root, "short-videos.sqlite");
  const lifecycleCacheRoot = path.join(root, "cache");
  fs.mkdirSync(root, { recursive: true });
  let writerStarts = 0;
  const runtimeStates = [];
  const lifecycleRuntime = createShortVideosRuntime({
    dbPath: lifecycleDbPath,
    downloadManagerDbPath: "",
    downloadManagerSyncMs: 0,
    ffmpegPath: "ffmpeg",
    roots: [],
    mediaResponseService: { serveImage() {} },
    mediaStreamService: { serveVideo() {} },
    notFound() {},
    readJsonBody: async (req) => req?.body || {},
    requireLocalAdmin: () => true,
    sendJson(res, status, data) { res.status = status; res.data = data; },
    sharedCache: { rootDir: lifecycleCacheRoot, scheduleCleanup() {}, touch() {} },
    runtimeTestHooks: {
      beforeWritersStart() { writerStarts += 1; },
      onRuntimeStartedChange(value) { runtimeStates.push(Boolean(value)); }
    }
  });
  try {
    lifecycleRuntime.store.warm();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const starting = lifecycleRuntime.start();
      const stopping = lifecycleRuntime.stop();
      assert.equal(lifecycleRuntime.stop(), stopping, "repeated same-tick stop must share one drain");
      const [startResult] = await Promise.all([starting, stopping]);
      assert.equal(startResult, false, "a same-tick stop must invalidate the in-flight start");
      assert.equal(lifecycleRuntime.catalogWorkerDiagnostics().closed, true, "stop must leave catalog diagnostics closed");
    }
    assert.equal(writerStarts, 0, "an invalidated empty-store start must not launch writers");
    assert.equal(runtimeStates.includes(true), false, "an invalidated start must never advertise started");

    const restarted = lifecycleRuntime.start();
    assert.equal(lifecycleRuntime.start(), restarted, "concurrent repeated start must share one lifecycle operation");
    assert.equal(await restarted, true);
    assert.equal(writerStarts, 1, "a later explicit restart may launch writers exactly once");
    const restop = lifecycleRuntime.stop();
    assert.equal(lifecycleRuntime.stop(), restop, "repeated stop after restart must remain idempotent");
    await restop;
    assert.equal(lifecycleRuntime.catalogWorkerDiagnostics().closed, true);
  } finally {
    await lifecycleRuntime.stop().catch(() => {});
    lifecycleRuntime.store.close();
  }
}

async function verifyActiveRecoveryStartStopLifecycle() {
  const root = path.join(tempDir, "active-recovery-start-stop");
  const recoveryDbPath = path.join(root, "short-videos.sqlite");
  const recoveryCacheRoot = path.join(root, "cache");
  fs.mkdirSync(root, { recursive: true });
  const bootstrap = createShortVideoStore({
    dbPath: recoveryDbPath,
    roots: [],
    skipStartupMaintenance: true
  });
  bootstrap.summary();
  bootstrap.close();
  const timestamp = "2026-08-13T00:00:00.000Z";
  const seed = new DatabaseSync(recoveryDbPath);
  try {
    seed.prepare(`
      INSERT INTO short_videos (id, source_path, imported_at, updated_at)
      VALUES ('lifecycle-recovery-video', '', ?, ?)
    `).run(timestamp, timestamp);
    seed.prepare(`
      INSERT INTO short_video_delete_jobs (
        id, status, phase, scope, anchor_id, video_ids_json, quarantine_token,
        owner_id, lease_until, execution_token, created_at, updated_at
      ) VALUES (
        'lifecycle-recovery-job', 'running', 'planned', 'single', 'lifecycle-recovery-video',
        '["lifecycle-recovery-video"]', 'lifecycle-recovery-token', '', '', '', ?, ?
      )
    `).run(timestamp, timestamp);
    seed.prepare(`
      INSERT INTO short_video_delete_reservations (
        job_id, kind, reservation_key, original_value, mutation_mode,
        released_at, created_at, updated_at
      ) VALUES (
        'lifecycle-recovery-job', 'video', 'lifecycle-recovery-video',
        'lifecycle-recovery-video', '', '', ?, ?
      )
    `).run(timestamp, timestamp);
  } finally {
    seed.close();
  }

  let signalClaimed = null;
  let releaseClaim = null;
  const claimed = new Promise((resolve) => { signalClaimed = resolve; });
  const claimBlocked = new Promise((resolve) => { releaseClaim = resolve; });
  let writerStarts = 0;
  const runtimeStates = [];
  const recoveryRuntime = createShortVideosRuntime({
    dbPath: recoveryDbPath,
    downloadManagerDbPath: "",
    downloadManagerSyncMs: 0,
    ffmpegPath: "ffmpeg",
    roots: [],
    mediaResponseService: { serveImage() {} },
    mediaStreamService: { serveVideo() {} },
    notFound() {},
    readJsonBody: async (req) => req?.body || {},
    requireLocalAdmin: () => true,
    sendJson(res, status, data) { res.status = status; res.data = data; },
    sharedCache: { rootDir: recoveryCacheRoot, scheduleCleanup() {}, touch() {} },
    runtimeTestHooks: {
      beforeWritersStart() { writerStarts += 1; },
      onRuntimeStartedChange(value) { runtimeStates.push(Boolean(value)); },
      deleteJobTestHooks: {
        async afterRecoveryClaim() {
          signalClaimed();
          await claimBlocked;
        }
      }
    }
  });
  let starting = null;
  let stopping = null;
  try {
    recoveryRuntime.store.warm();
    starting = recoveryRuntime.start();
    await claimed;
    let stopSettled = false;
    stopping = recoveryRuntime.stop().finally(() => { stopSettled = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopSettled, false, "stop must drain an active startup recovery claim");
    assert.equal(recoveryRuntime.catalogWorkerDiagnostics().closed, true, "stop must close catalog while recovery drains");
    releaseClaim();
    releaseClaim = null;
    const [startResult] = await Promise.all([starting, stopping]);
    starting = null;
    stopping = null;
    assert.equal(startResult, false, "stop must invalidate the start continuation after active recovery");
    assert.equal(writerStarts, 0, "active recovery completion after stop must not launch writers");
    assert.equal(runtimeStates.includes(true), false, "active recovery completion after stop must stay stopped");
    assert.equal(recoveryRuntime.catalogWorkerDiagnostics().closed, true);
    const probe = new DatabaseSync(recoveryDbPath, { readOnly: true });
    try {
      const job = probe.prepare(`
        SELECT status, owner_id, execution_token
        FROM short_video_delete_jobs WHERE id = 'lifecycle-recovery-job'
      `).get();
      assert.equal(job?.status, "rolled_back");
      assert.equal(job?.owner_id, "");
      assert.equal(job?.execution_token, "");
      assert.equal(Number(probe.prepare(`
        SELECT COUNT(*) AS count FROM short_video_delete_reservations
        WHERE job_id = 'lifecycle-recovery-job' AND released_at = ''
      `).get()?.count || 0), 0);
    } finally {
      probe.close();
    }
  } finally {
    releaseClaim?.();
    await starting?.catch(() => {});
    await stopping?.catch(() => {});
    await recoveryRuntime.stop().catch(() => {});
    recoveryRuntime.store.close();
  }
}

async function verifyPendingStartupFailsClosed() {
  const root = path.join(tempDir, "pending-start");
  const mediaRoot = path.join(root, "media");
  const pendingDbPath = path.join(root, "short-videos.sqlite");
  const pendingCacheRoot = path.join(root, "cache");
  fs.mkdirSync(mediaRoot, { recursive: true });
  const bootstrap = createShortVideoStore({
    dbPath: pendingDbPath,
    roots: [mediaRoot],
    skipStartupMaintenance: true
  });
  bootstrap.summary();
  bootstrap.close();

  const now = "2026-08-13T00:00:00.000Z";
  const presentPath = path.join(mediaRoot, "pending-present.mp4");
  const missingPath = path.join(mediaRoot, "pending-missing.mp4");
  fs.writeFileSync(presentPath, "pending-present");
  const seed = new DatabaseSync(pendingDbPath);
  try {
    seed.prepare(`
      INSERT INTO short_videos (id, source_path, file_name, imported_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run("pending-present", presentPath, path.basename(presentPath), now, now);
    seed.prepare(`
      INSERT INTO short_video_delete_jobs (
        id, status, phase, scope, anchor_id, video_ids_json, quarantine_token,
        owner_id, lease_until, created_at, updated_at
      ) VALUES (
        'runtime-pending-start', 'running', 'planned', 'batch', 'pending-present',
        '["pending-present","pending-missing"]', 'runtime-pending-token', '', '', ?, ?
      )
    `).run(now, now);
    const reserve = seed.prepare(`
      INSERT INTO short_video_delete_reservations (
        job_id, kind, reservation_key, original_value, mutation_mode,
        released_at, created_at, updated_at
      ) VALUES ('runtime-pending-start', 'video', ?, ?, '', '', ?, ?)
    `);
    reserve.run("pending-present", "pending-present", now, now);
    reserve.run("pending-missing", "pending-missing", now, now);
  } finally {
    seed.close();
  }

  let writerStarts = 0;
  const runtimeStates = [];
  const pendingRuntime = createShortVideosRuntime({
    dbPath: pendingDbPath,
    downloadManagerDbPath: "",
    downloadManagerSyncMs: 0,
    ffmpegPath: "ffmpeg",
    ffprobePath: "ffprobe",
    roots: [mediaRoot],
    mediaResponseService: { serveImage() {} },
    mediaStreamService: { serveVideo() {} },
    notFound() {},
    readJsonBody: async (req) => req?.body || {},
    requireLocalAdmin: () => true,
    sendJson(res, status, data) { res.status = status; res.data = data; },
    sharedCache: { rootDir: pendingCacheRoot, scheduleCleanup() {}, touch() {} },
    runtimeTestHooks: {
      beforeWritersStart() { writerStarts += 1; },
      onRuntimeStartedChange(value) { runtimeStates.push(Boolean(value)); }
    }
  });

  try {
    await assert.rejects(
      () => pendingRuntime.start(),
      (error) => error?.code === "SHORT_VIDEO_DELETE_RECOVERY_PENDING"
    );
    assert.equal(writerStarts, 0, "pending delete recovery must reject before any runtime writer starts");
    assert.equal(runtimeStates.includes(true), false, "pending delete recovery must never mark the runtime started");
    const failedProbe = new DatabaseSync(pendingDbPath, { readOnly: true });
    try {
      const job = failedProbe.prepare("SELECT status, owner_id FROM short_video_delete_jobs WHERE id = 'runtime-pending-start'").get();
      assert.equal(job?.status, "rollback_pending", "partial recovery must stay pending and fail closed");
      assert.equal(job?.owner_id, "", "failed runtime startup must release its claimed delete owner");
    } finally {
      failedProbe.close();
    }

    fs.writeFileSync(missingPath, "pending-missing");
    const repair = new DatabaseSync(pendingDbPath);
    try {
      repair.exec("BEGIN IMMEDIATE");
      repair.prepare(`
        UPDATE short_video_delete_reservations
        SET mutation_mode = 'commit', updated_at = ?
        WHERE job_id = 'runtime-pending-start' AND released_at = ''
      `).run(now);
      repair.prepare(`
        INSERT INTO short_videos (id, source_path, file_name, imported_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `).run("pending-missing", missingPath, path.basename(missingPath), now, now);
      repair.prepare(`
        UPDATE short_video_delete_reservations
        SET mutation_mode = '', updated_at = ?
        WHERE job_id = 'runtime-pending-start' AND released_at = ''
      `).run(now);
      repair.prepare(`
        UPDATE short_video_delete_jobs
        SET error = '', error_code = '', updated_at = ?
        WHERE id = 'runtime-pending-start'
          AND owner_id = '' AND execution_token = ''
      `).run(now);
      repair.exec("COMMIT");
    } catch (error) {
      try { repair.exec("ROLLBACK"); } catch {}
      throw error;
    } finally {
      repair.close();
    }
    await pendingRuntime.start();
    assert.equal(writerStarts, 1, "a converged retry may start writers exactly once");
    assert.equal(runtimeStates.includes(true), true, "a converged retry must mark the runtime started");
  } finally {
    await pendingRuntime.stop();
    pendingRuntime.store.close();
  }
}
