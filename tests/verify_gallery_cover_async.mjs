import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { createImageGalleryDbService } from "../src/modules/content-index/server/image-gallery-db-service.js";
import { createImageLibraryIndexService } from "../src/modules/content-index/server/image-library-index-service.js";
import { createImageLibraryService } from "../src/modules/content-index/server/image-library-service.js";
import { createPhotoLibraryStore } from "../src/modules/content-index/server/photo-library-store.js";
import { createGalleryMediaService } from "../src/modules/media/server/gallery-media-service.js";
import { createMediaRuntime } from "../src/modules/media/server/runtime.js";
import { createFileServer } from "../src/platform/server/file-server.js";
import { createMediaStreamService } from "../src/platform/server/media-stream-service.js";
import { safeChildPath } from "../src/platform/server/request-io.js";
import { removeVerifiedTempDir } from "./verified-temp-cleanup.mjs";

// Temporary fixtures, synthetic stats, in-memory SQLite, owned Node children
// and random-loopback HTTP. No library media or app service is involved.
const jpeg = Buffer.from([255, 216, 255, 217]);
const unhandled = [];
const onUnhandled = (error) => unhandled.push(error);
process.on("unhandledRejection", onUnhandled);
try {
  await directRangeRoute();
  await detailRouteWhileStatPending();
  await publishedMediaDetailLookup();
  await realRoutes(); await retryBeforeCancelledChildCloses(); await queueLifecycle(); await identities(); await failures();
  await immediate(); assert.deepEqual(unhandled, []);
  console.log("gallery-cover-async: ok (route/health, async probe/frame, seek/scale/q, coalescing, bounds, warm/error cache, source/cache/DB identity, disconnect, timeout/overflow/JPEG, held-close stop and stale start)");
} finally { process.off("unhandledRejection", onUnhandled); }

async function publishedMediaDetailLookup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-gallery-detail-"));
  const dbPath = path.join(root, "gallery.sqlite");
  const owner = createImageGalleryDbService({ dbPath, ensureDataDir() {} });
  const db = owner.getDb();
  const writer = new DatabaseSync(dbPath);
  const config = { photoSetRoots: [], galleryMediaSources: [], videoExts: [] };
  const publish = createPhotoLibraryStore({ ...config, getDb: () => writer }).publish;
  const publicGalleryMediaItem = createImageLibraryService({
    metadataService: { movieRow: () => null, publicMovie: () => null }
  }).publicGalleryMediaItem;
  const mediaItems = Array.from({ length: 2400 }, (_, i) => ({ id: `media-${i}`, type: "media", title: `Video ${i}`, mediaKind: "movie",
    sourceRoot: root, relativePath: `video-${i}.mp4`, size: i + 4, updatedAt: "", extra: "x".repeat(480) }));
  const selected = mediaItems.at(-1);
  const revision = items => publish({ scannedAt: "2026-11-20", mediaRoots: [], mediaItems: items }, { photo: false, media: true });
  revision(mediaItems);
  const source = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(source, /getImageLibraryIndex: imageLibraryIndexService\.getMediaIndex,\s+publishedMediaById: photoLibraryStore\.publishedMediaById,\s+getLinkedVideoById:/u,
    "the production service receives the native lookup used by the route fixture");
  let work = null, plan = null, onSnapshot = null, warmed = null, pointPrepares = 0;
  function pointSnapshot(revision) {
    const commit = onSnapshot;
    onSnapshot = null;
    commit?.();
    return revision;
  }
  db.function("fixture_point_snapshot", pointSnapshot);
  const prepare = db.prepare.bind(db);
  db.prepare = (sql, ...args) => {
    if (sql.includes("LEFT JOIN main.gallery_media_library_items item")) {
      pointPrepares++;
      const statement = prepare(sql.replace("SELECT s.revision,", "SELECT fixture_point_snapshot(s.revision) AS revision,"), ...args);
      return { get(...params) {
        plan ??= prepare("EXPLAIN QUERY PLAN " + sql).all(...params).map(row => row.detail);
        const result = statement.get(...params);
        if (work && typeof result?.data_json === "string") {
          work.pointRows++;
          work.bytes += Buffer.byteLength(result.data_json);
        }
        return result;
      } };
    }
    const statement = prepare(sql, ...args);
    if (!sql.includes("SELECT data_json FROM gallery_media_library_items ORDER BY position")) return statement;
    return { all(...params) {
      const rows = statement.all(...params);
      if (work) {
        work.bulkRows += rows.length;
        work.bytes += rows.reduce((sum, row) => sum + Buffer.byteLength(row.data_json), 0);
      }
      return rows;
    } };
  };
  function service(withPointLookup) {
    const store = createPhotoLibraryStore({ ...config, getDb: () => db });
    const index = createImageLibraryIndexService({ ...config, photoLibraryStore: store });
    const gallery = createGalleryMediaService({
      getImageLibraryIndex: index.getMediaIndex,
      ...(withPointLookup ? { publishedMediaById: store.publishedMediaById } : {}),
      getLinkedVideoById: id => ["linked", selected.id].includes(id) ? { ...selected, id, title: "Linked" } : null,
      publicGalleryMediaItem, safeChildPath, normalizeExt: path.extname,
      playbackProgressService: { getVideoProgress: () => ({ position: 16, duration: 88 }) },
      async statFile() { return { isFile: () => true, size: 24, mtimeMs: 1760000000000 }; },
      safeStat: () => assert.fail("detail uses async stat")
    });
    return { index, gallery };
  }
  const notFound = res => { res.writeHead(404); res.end(); };
  const server = http.createServer(async (req, res) => {
    const target = req.headers["fixture-mode"];
    const entry = target === "warm" ? warmed : service(target !== "former");
    const runtime = createMediaRuntime({ galleryMediaService: entry.gallery, notFound,
      sendJson(_res, status, body) { res.writeHead(status); res.end(JSON.stringify(body)); } });
    try { await runtime.routeApi(req, res, new URL(req.url, "http://fixture")); }
    catch (error) { res.writeHead(500); res.end(JSON.stringify({ name: error.name, message: error.message })); }
    finally { if (entry !== warmed) await runtime.stop(); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  async function read(mode, id = selected.id) {
    work = { bulkRows: 0, pointRows: 0, bytes: 0 };
    const result = await fetch(`http://127.0.0.1:${server.address().port}/api/gallery-media/${encodeURIComponent(id)}`,
      { headers: { "Fixture-Mode": mode } });
    const body = await result.text();
    return { status: result.status, body, ...work };
  }
  async function pair(id, status) {
    const before = await read("former", id), after = await read("current", id);
    assert.deepEqual([after.status, after.body], [before.status, before.body], id);
    assert.equal(after.status, status);
    return { before, after };
  }
  try {
    const { before, after } = await pair(selected.id, 200);
    assert.deepEqual([before.bulkRows, after.bulkRows, after.pointRows], [2400, 0, 1]);
    assert.ok(before.bytes > after.bytes * 1000);
    assert.ok(plan.some(step => /^SEARCH s USING INTEGER PRIMARY KEY /u.test(step)));
    assert.ok(plan.some(step => /^SEARCH item USING INDEX .+ \(id=\?\) LEFT-JOIN$/u.test(step)));
    assert.equal((await pair("not present", 404)).after.bulkRows, 2400);
    assert.equal(JSON.parse((await pair("linked", 200)).after.body).item.title, "Linked");

    warmed = service(true);
    const loaded = warmed.index.getMediaIndex().mediaItems.at(-1);
    assert.equal(warmed.gallery.byId(selected.id), loaded, "an already loaded snapshot keeps the existing object identity");
    const warm = await read("warm");
    assert.deepEqual([warm.body, warm.bulkRows, warm.pointRows, warm.bytes], [before.body, 0, 0, 0]);

    const preparedBeforeReopen = pointPrepares;
    db.close();
    db.open();
    db.function("fixture_point_snapshot", pointSnapshot);
    assert.equal((await read("warm")).body, before.body, "a finalized statement falls through on the reopened connection");
    assert.equal((await read("warm")).body, before.body);
    assert.equal(pointPrepares, preparedBeforeReopen + 1, "the following read prepares a fresh point statement");

    onSnapshot = () => revision([...mediaItems.slice(0, -1), { ...selected, title: "Replacement" }]);
    const interleaved = await read("current");
    assert.equal(interleaved.body, before.body, "snapshot and item belong to the same statement despite a WAL commit");
    assert.equal(JSON.parse((await pair(selected.id, 200)).after.body).item.title, "Replacement");
    assert.equal(JSON.parse((await read("warm")).body).item.title, "Replacement");

    writer.prepare("UPDATE gallery_media_library_items SET id=? WHERE id=?").run("physical-alias", selected.id);
    assert.equal((await pair(selected.id, 200)).after.bulkRows, 2400);
    assert.equal((await pair("physical-alias", 404)).after.bulkRows, 2400);
    revision(mediaItems);
    db.exec(`CREATE TEMP VIEW gallery_media_library_items AS
      SELECT id, position, media_kind, json_set(data_json,'$.title','Temporary projection') AS data_json
      FROM main.gallery_media_library_items`);
    try {
      const shadow = (await pair(selected.id, 200)).after;
      assert.equal(shadow.bulkRows, 2400);
      assert.equal(JSON.parse(shadow.body).item.title, "Temporary projection");
    } finally { db.exec("DROP VIEW temp.gallery_media_library_items"); }

    const replaceJson = writer.prepare("UPDATE gallery_media_library_items SET data_json=? WHERE id=?");
    replaceJson.run("malformed", selected.id);
    assert.equal((await pair(selected.id, 500)).after.bulkRows, 0, "selected malformed data still throws its parse error");
    revision(mediaItems);
    replaceJson.run("malformed", mediaItems[0].id);
    assert.equal((await read("former")).status, 500);
    assert.equal((await read("current")).status, 200, "a valid requested item does not parse unrelated damaged rows");
    console.log(`gallery-published-detail: 2400 -> 1 SQLite rows, ${before.bytes} -> ${after.bytes} bytes, exact detail, fallback and WAL snapshot passed`);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await warmed?.gallery.stop();
    writer.close();
    owner.close();
    removeVerifiedTempDir(root);
  }
}

function database() {
  const native = new DatabaseSync(":memory:");
  native.exec(`CREATE TABLE gallery_media_covers (media_id TEXT PRIMARY KEY, source_path TEXT, source_size INTEGER, source_mtime_ms INTEGER, cover_mime TEXT, cover_blob BLOB, cover_bytes INTEGER, generator_version INTEGER, status TEXT, error TEXT, generated_at TEXT, updated_at TEXT)`);
  const result = { native, writes: 0, prepare(sql) {
    const statement = native.prepare(sql);
    return { get: (...args) => statement.get(...args), run: (...args) => {
      const value = statement.run(...args); if (sql.includes("INSERT INTO gallery_media_covers")) result.writes += 1; return value;
    } };
  } };
  return result;
}
function environment(extra = {}) {
  const env = { database: database(), databases: [], statGate: null,
    items: Array.from({ length: 6 }, (_, i) => ({ id: String(i + 1), sourceRoot: path.resolve("controlled-gallery"), relativePath: `video-${i + 1}.mp4`, type: "video", size: 4, updatedAt: "fixture" })) };
  env.databases.push(env.database);
  env.disk = new Map(env.items.map((item) => [path.join(item.sourceRoot, item.relativePath), { size: 4, mtimeMs: 1234.5, dev: 1, ino: Number(item.id) }]));
  env.service = createGalleryMediaService({ coverBoxSize: 320, coverGeneratorVersion: 2, coverMaxBytes: 4096,
    directVideoExts: new Set([".mp4"]), ffmpegPath: "controlled-ffmpeg", ffprobePath: "controlled-ffprobe",
    getImageGalleryDb: () => env.database, getImageLibraryIndex: () => ({ mediaItems: env.items }),
    normalizeExt: () => ".mp4", notFound: (res) => { res.writeHead(404); res.end(); },
    playbackProgressService: { getVideoProgress: () => null }, publicGalleryMediaItem: (item) => item,
    safeChildPath: (root, relative) => path.join(root, relative), safeStat: () => assert.fail("cover uses async stat"),
    statFile: async (filePath) => { if (env.statGate) await env.statGate.promise; const value = env.disk.get(filePath);
      if (!value) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return { ...value, isFile: () => true }; }, ...extra });
  env.runtime = createMediaRuntime({ galleryMediaService: env.service });
  env.close = async () => { await env.runtime.stop(); for (const db of env.databases) db.native.close(); };
  return env;
}
function response() {
  return Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, writableEnded: false,
    writeHead(status, headers = {}) { assert.equal(this.destroyed, false); this.status = status; this.headers = headers; this.headersSent = true; },
    end(body) { assert.equal(this.destroyed, false); this.body = body; this.writableEnded = true; },
    destroy() { this.destroyed = true; this.emit("close"); } });
}
function request() { return Object.assign(new EventEmitter(), { method: "GET" }); }
async function route(env, id, res = response(), req = request()) {
  assert.equal(await env.runtime.routeMedia(req, res, new URL(`http://fixture/media/gallery-media-cover/${id}`)), true); return res;
}
function children({ held = false, frameDelay = 120, mode = "ok", probeMode = "ok" } = {}) {
  const records = [];
  const spawnFn = (command, args, options) => {
    const probe = command === "controlled-ffprobe";
    let child;
    if (held) { child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); }
    else {
      const selected = probe ? probeMode : mode;
      const delay = probe ? 20 : frameDelay;
      const payload = probe ? Buffer.from(JSON.stringify({ format: { duration: 100 } })) : selected === "invalid" ? Buffer.from([1, 2, 3]) : selected === "overflow" ? Buffer.alloc(4097) : jpeg;
      const script = selected === "hang" ? "setInterval(()=>{},1000)" : selected === "failure" ? `setTimeout(()=>{process.stderr.write('controlled failure');process.exit(1)},${delay})` : `setTimeout(()=>process.stdout.write(Buffer.from('${payload.toString("base64")}','base64')),${delay})`;
      child = spawn(process.execPath, ["-e", script], options);
    }
    const record = { child, probe, args, command, closed: false, killed: false }; records.push(record);
    const kill = held ? () => true : child.kill.bind(child);
    child.kill = (signal) => { record.killed = true; return kill(signal); };
    child.once("close", () => { record.closed = true; });
    record.close = (bytes = jpeg, code = 0) => { if (record.closed) return; child.stdout.end(bytes); child.stderr.end(); child.emit("close", code); };
    return child;
  };
  return { records, spawnFn, closeAll() { for (const item of records) item.close(); }, assertClosed() { assert.ok(records.every((item) => item.closed)); } };
}
async function directRangeRoute() {
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-gallery-range-"));
  const item = { id: "video/range", sourceRoot, relativePath: "video.mp4", size: 999, updatedAt: "1999-01-01" };
  const source = path.join(sourceRoot, item.relativePath), replacement = path.join(sourceRoot, "next.mp4");
  const notFound = res => { res.writeHead(404); res.end(); };
  const normalizeExt = file => path.extname(file).toLowerCase();
  const files = createFileServer({ mimeTypes: { ".mp4": "video/mp4" }, normalizeExt, notFound });
  const mediaStreamService = createMediaStreamService({ serveRangedFile: files.serveRangedFile, notFound });
  const index = { mediaItems: [item] };
  const galleryMediaService = createGalleryMediaService({ getImageLibraryIndex: () => index, mediaStreamService, normalizeExt, notFound,
    safeChildPath, safeStat: () => assert.fail("the direct gallery route must not stat synchronously"), directVideoExts: new Set([".mp4"]) });
  const runtime = createMediaRuntime({ galleryMediaService });
  const server = http.createServer(async (req, res) => {
    try { if (!await runtime.routeMedia(req, res, new URL(req.url, "http://fixture"))) notFound(res); }
    catch (error) { res.writeHead(500); res.end(error.message); }
  });
  try {
    fs.writeFileSync(source, "abcdefgh");
    const originalTime = new Date("2026-05-01T00:00:00Z");
    fs.utimesSync(source, originalTime, originalTime);
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const url = `http://127.0.0.1:${server.address().port}/media/gallery-video/${encodeURIComponent(item.id)}`;
    const original = await fetch(url, { headers: { Range: "bytes=2-4" } });
    const originalBytes = await original.text();
    assert.equal(original.status, 206, originalBytes);
    assert.equal(original.headers.get("content-type"), "video/mp4");
    assert.equal(original.headers.get("content-range"), "bytes 2-4/8");
    assert.equal(original.headers.get("last-modified"), originalTime.toUTCString());
    assert.equal(originalBytes, "cde");
    const originalEtag = original.headers.get("etag");
    assert.match(originalEtag, /^W\/"8-[a-f0-9]+"$/u);
    assert.equal((await fetch(url, { headers: { "If-None-Match": originalEtag } })).status, 304);

    fs.writeFileSync(replacement, "new!");
    const nextTime = new Date("2026-05-02T00:00:00Z");
    fs.utimesSync(replacement, nextTime, nextTime);
    fs.renameSync(replacement, source);
    const changed = await fetch(url, { headers: { Range: "bytes=0-0", "If-Range": originalTime.toUTCString() } });
    assert.equal(changed.status, 200);
    assert.equal(changed.headers.get("content-length"), "4");
    assert.equal(changed.headers.get("last-modified"), nextTime.toUTCString());
    assert.notEqual(changed.headers.get("etag"), originalEtag);
    assert.equal(await changed.text(), "new!");
    const unsatisfiable = await fetch(url, { headers: { Range: "bytes=6-7" } });
    assert.equal(unsatisfiable.status, 416);
    assert.equal(unsatisfiable.headers.get("content-range"), "bytes */4");
    fs.unlinkSync(source);
    assert.equal((await fetch(url)).status, 404);
    console.log("gallery direct range: handle size/validators, replacement, missing source, zero synchronous stat");
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await Promise.all([runtime.stop(), mediaStreamService.stop(), files.stop()]);
    removeVerifiedTempDir(sourceRoot);
  }
}
async function detailRouteWhileStatPending() {
  let statGate = deferred(), entered = deferred();
  const allRequested = deferred();
  const accounts = new AsyncLocalStorage();
  const item = { id: "fixture-video", title: "Fixture", sourceRoot: path.resolve("detail-fixture"), relativePath: "video.mp4",
    size: 10, updatedAt: "2026-01-01T00:00:00.000Z" };
  const index = { mediaItems: [item] };
  let statReads = 0, detailRequests = 0;
  const galleryMediaService = createGalleryMediaService({
    getImageLibraryIndex: () => index, safeChildPath, normalizeExt: path.extname,
    publicGalleryMediaItem: value => value,
    playbackProgressService: { getVideoProgress: () => ({ position: accounts.getStore() === "other" ? 9 : 5 }) },
    safeStat: () => assert.fail("gallery detail must not stat synchronously"),
    async statFile(filePath) {
      assert.equal(filePath, path.join(item.sourceRoot, item.relativePath));
      statReads += 1;
      entered.resolve();
      return statGate.promise;
    }
  });
  const notFound = res => { res.writeHead(404); res.end(); };
  const runtime = createMediaRuntime({ galleryMediaService, notFound,
    sendJson(res, status, value) { res.writeHead(status); res.end(JSON.stringify(value)); } });
  const server = http.createServer((req, res) => accounts.run(req.headers["fixture-account"], async () => {
    if (req.url === "/health") { res.end("healthy"); return; }
    if (req.url === `/api/gallery-media/${item.id}` && ++detailRequests === 3) allRequested.resolve();
    try { if (!await runtime.routeApi(req, res, new URL(req.url, "http://fixture"))) notFound(res); }
    catch (error) { if (!res.destroyed) { res.writeHead(error.statusCode || 500); res.end(error.message); } }
  }));
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const url = `${base}/api/gallery-media/${item.id}`;
    const pending = fetch(url);
    await Promise.race([entered.promise, pending.then(res => assert.fail(`detail reached HTTP ${res.status} before async stat`))]);
    const controller = new AbortController();
    const duplicate = fetch(url, { signal: controller.signal });
    const other = fetch(url, { headers: { "fixture-account": "other" } });
    await allRequested.promise;
    const started = performance.now();
    const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) });
    assert.equal(await health.text(), "healthy");
    console.log(`gallery detail async: health=${Math.round(performance.now() - started)}ms during pending source stat`);
    assert.equal((await fetch(`${base}/api/gallery-media/unknown`)).status, 404);
    controller.abort();
    await assert.rejects(duplicate, { name: "AbortError" });
    const mtimeMs = Date.parse("2026-11-01T00:00:00Z");
    statGate.resolve({ size: 24, mtimeMs, isFile: () => true });
    const res = await pending;
    assert.equal(res.status, 200);
    const { item: detail } = await res.json();
    assert.equal(statReads, 1);
    assert.equal(detail.exists, true);
    assert.equal(detail.size, 24);
    assert.equal(detail.updatedAt, new Date(mtimeMs).toISOString());
    assert.equal(detail.progress.position, 5);
    assert.equal((await (await other).json()).item.progress.position, 9, "concurrent detail callers must keep personal progress separate");

    statGate = deferred(); entered = deferred();
    const missing = fetch(url);
    await entered.promise;
    statGate.resolve(null);
    const { item: stale } = await (await missing).json();
    assert.equal(stale.exists, false);
    assert.equal(stale.size, item.size);
    assert.equal(stale.updatedAt, item.updatedAt);

    statGate = deferred(); entered = deferred();
    const held = fetch(url);
    await entered.promise;
    let drained = false;
    const stop = runtime.stop().then(() => { drained = true; });
    await immediate();
    assert.equal(drained, false, "shutdown must wait for physical stat completion");
    assert.equal((await fetch(url)).status, 503, "shutdown must not admit another stat");
    statGate.resolve({ size: 24, mtimeMs, isFile: () => true });
    assert.equal((await held).status, 503);
    await stop;
    await runtime.start();
    assert.equal((await fetch(url)).status, 200, "restart resumes detail reads");
  } finally {
    statGate.resolve(null);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await runtime.stop();
  }
}

async function realRoutes() {
  const owned = children({ frameDelay: 300 }); const env = environment({ spawnFn: owned.spawnFn });
  const server = http.createServer(async (req, res) => {
    if (req.url === "/health") { res.end("healthy"); return; }
    try { if (!await env.runtime.routeMedia(req, res, new URL(req.url, "http://fixture"))) { res.writeHead(404); res.end(); } }
    catch (error) { if (!res.destroyed && !res.writableEnded) { res.writeHead(500); res.end(error.message); } }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await env.runtime.start();
    const duplicates = [fetch(`${base}/media/gallery-media-cover/1`), fetch(`${base}/media/gallery-media-cover/1`)];
    await waitFor(() => owned.records.some((item) => !item.probe));
    const started = performance.now(); assert.equal(await (await fetch(`${base}/health`)).text(), "healthy");
    assert.equal(owned.records.find((item) => !item.probe).closed, false);
    console.log(`gallery-cover async: health=${Math.round(performance.now() - started)}ms during pending frame`);
    for (const pending of duplicates) { const res = await pending; assert.equal(res.status, 200); assert.ok(Buffer.from(await res.arrayBuffer()).equals(jpeg));
      assert.equal(res.headers.get("content-type"), "image/jpeg"); assert.equal(res.headers.get("cache-control"), "public, max-age=86400"); assert.equal(res.headers.get("content-disposition"), "inline"); }
    assert.equal(owned.records.length, 2); assert.equal(env.database.writes, 1);
    const frame = owned.records.find((item) => !item.probe);
    for (const [flag, value] of [["-ss", "8"], ["-vf", "scale=320:-2"], ["-q:v", "5"]]) assert.equal(frame.args[frame.args.indexOf(flag) + 1], value);
    assert.equal((await fetch(`${base}/media/gallery-media-cover/1`)).status, 200); assert.equal(owned.records.length, 2);
    assert.equal((await fetch(`${base}/media/gallery-media-cover/missing`)).status, 404);
    const disconnected = http.get(`${base}/media/gallery-media-cover/2`); disconnected.on("error", () => {});
    const survivor = fetch(`${base}/media/gallery-media-cover/2`);
    await waitFor(() => owned.records.filter((item) => !item.probe).length === 2); disconnected.destroy();
    assert.equal((await survivor).status, 200); assert.equal(owned.records.findLast((item) => !item.probe).killed, false);
    const alone = http.get(`${base}/media/gallery-media-cover/3`); alone.on("error", () => {});
    await waitFor(() => owned.records.filter((item) => !item.probe).length === 3); alone.destroy();
    await waitFor(() => owned.records.findLast((item) => !item.probe).closed);
    assert.equal(owned.records.findLast((item) => !item.probe).killed, true);
    assert.equal(env.database.native.prepare("SELECT * FROM gallery_media_covers WHERE media_id='3'").get(), undefined);
  } finally { await env.close(); owned.assertClosed(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}
async function queueLifecycle() {
  const owned = children({ held: true }); const env = environment({ spawnFn: owned.spawnFn, probeDuration: async () => 100, generationConcurrency: 2, generationCapacity: 4 });
  const responses = Array.from({ length: 5 }, response); const pending = responses.map((res, i) => route(env, String(i + 1), res));
  try {
    await waitFor(() => owned.records.length === 2 && responses[4].writableEnded);
    assert.equal(env.service.diagnostics().tasks, 4); assert.equal(responses[4].status, 404); assert.equal(env.database.writes, 0);
    owned.records[0].child.emit("error", new Error("controlled stream failure")); await immediate();
    assert.equal(owned.records[0].killed, true); assert.equal(owned.records.length, 2, "error without close retains slot");
    let stopped = false; const stop = env.runtime.stop().then(() => { stopped = true; });
    const stale = assert.rejects(env.runtime.start(), { statusCode: 503 }); env.runtime.beginStop();
    await immediate(); assert.equal(stopped, false); assert.equal((await route(env, "1")).status, 503);
    owned.closeAll(); await stop; await stale; await Promise.all(pending);
    assert.equal(owned.records.length, 2); assert.equal(env.database.writes, 0);
    await env.runtime.start(); const restarted = route(env, "1"); await waitFor(() => owned.records.length === 3);
    owned.records[2].close(); assert.equal((await restarted).status, 200);
  } finally { owned.closeAll(); await Promise.allSettled(pending); await env.close(); }
}
async function retryBeforeCancelledChildCloses() {
  const owned = children({ held: true });
  const env = environment({ spawnFn: owned.spawnFn, probeDuration: async () => 100, generationConcurrency: 2, generationCapacity: 2 });
  const requests = [];
  function start(id) {
    const res = response();
    const pending = route(env, id, res);
    requests.push(pending);
    return { res, pending };
  }
  try {
    const abandoned = start("1");
    await waitFor(() => owned.records.length === 1);
    const old = owned.records[0];
    abandoned.res.destroy();
    assert.equal(old.killed, true);

    const discardedRetry = start("1");
    await immediate();
    assert.equal(discardedRetry.res.status, undefined, "a retry can wait for an abandoned extraction to close");
    assert.equal(env.service.diagnostics().queued, 1);
    const independent = start("2");
    await waitFor(() => owned.records.length === 2);
    assert.ok(owned.records[1].args.includes(path.join(env.items[1].sourceRoot, env.items[1].relativePath)),
      "an independent cover can use the free slot behind a blocked retry");
    discardedRetry.res.destroy();
    await discardedRetry.pending;
    assert.equal(env.service.diagnostics().tasks, 2, "the abandoned child retains its reservation until close");

    const repeat = start("1");
    const shared = start("1");
    await immediate();
    assert.equal(env.service.diagnostics().queued, 1, "same-cover retries coalesce in the existing reservation at capacity");
    owned.records[1].close();
    assert.equal((await independent.pending).status, 200);
    await immediate();
    assert.equal(owned.records.length, 2, "freeing a slot cannot overlap the prior extraction of the same cover");
    assert.equal(old.closed, false);
    assert.equal(env.database.writes, 1);

    old.close();
    await abandoned.pending;
    await waitFor(() => owned.records.length === 3);
    owned.records[2].close();
    for (const request of [repeat, shared]) {
      const res = await request.pending;
      assert.equal(res.status, 200);
      assert.ok(res.body.equals(jpeg));
    }
    assert.equal(env.database.writes, 2, "only the successful retry and independent extraction commit");
  } finally {
    const stopping = env.runtime.stop();
    owned.closeAll();
    await Promise.allSettled(requests);
    await stopping;
    await env.close();
  }
}
async function identities() {
  for (const kind of ["disk", "disk-error", "path", "index", "cache", "cache-blob", "database", "last-stat-index"]) {
    const owned = children({ held: true }); const env = environment({ spawnFn: owned.spawnFn, probeDuration: async () => 100 });
    if (kind === "cache-blob") env.database.native.prepare("INSERT INTO gallery_media_covers (media_id,source_path,source_size,source_mtime_ms,generator_version,status,cover_blob,cover_bytes,updated_at) VALUES ('1',?,4,1234,1,'ok',?,4,'unchanged')").run(path.join(env.items[0].sourceRoot, env.items[0].relativePath), jpeg);
    const res = response(); const pending = route(env, "1", res);
    try {
      await waitFor(() => owned.records.length === 1); const old = env.database;
      if (kind === "disk" || kind === "disk-error") env.disk.get(path.join(env.items[0].sourceRoot, env.items[0].relativePath)).ino += 100;
      if (kind === "path") env.items[0].relativePath = "replacement.mp4";
      if (kind === "index") env.items = env.items.filter((item) => item.id !== "1");
      if (kind === "cache") old.native.prepare("INSERT INTO gallery_media_covers (media_id,source_path,source_size,source_mtime_ms,generator_version,status,cover_blob,cover_bytes,updated_at) VALUES ('1',?,4,1234,3,'ok',?,4,'manual')").run(path.join(env.items[0].sourceRoot, env.items[0].relativePath), jpeg);
      if (kind === "cache-blob") old.native.prepare("UPDATE gallery_media_covers SET cover_blob=? WHERE media_id='1'").run(Buffer.from([255,216,0,1]));
      if (kind === "database") { env.database = database(); env.databases.push(env.database); }
      if (kind === "last-stat-index") env.statGate = deferred();
      owned.records[0].close(jpeg, kind === "disk-error" ? 1 : 0);
      if (kind === "last-stat-index") { await immediate(); env.items = env.items.filter((item) => item.id !== "1"); env.statGate.resolve(); }
      await pending; assert.equal(res.status, 404, kind); assert.equal(old.writes, 0); assert.equal(env.database.writes, 0);
      if (kind === "cache") assert.equal(old.native.prepare("SELECT updated_at FROM gallery_media_covers WHERE media_id='1'").get().updated_at, "manual");
      if (kind === "cache-blob") assert.ok(Buffer.from(old.native.prepare("SELECT cover_blob FROM gallery_media_covers WHERE media_id='1'").get().cover_blob).equals(Buffer.from([255,216,0,1])));
    } finally { env.statGate?.resolve(); owned.closeAll(); await pending; await env.close(); }
  }
}
async function failures() {
  for (const mode of ["failure", "invalid", "overflow", "hang"]) {
    const owned = children({ mode, frameDelay: 5 }); const env = environment({ spawnFn: owned.spawnFn, timeoutMs: mode === "hang" ? 25 : 1000 });
    try {
      assert.equal((await route(env, "1")).status, 404, mode);
      assert.equal(env.database.native.prepare("SELECT status FROM gallery_media_covers WHERE media_id='1'").get().status, "error");
      const count = owned.records.length; assert.equal((await route(env, "1")).status, 404); assert.equal(owned.records.length, count);
      if (mode === "overflow" || mode === "hang") assert.equal(owned.records.find((item) => !item.probe).killed, true);
    } finally { await env.close(); owned.assertClosed(); }
  }
  const owned = children({ probeMode: "hang", frameDelay: 5 }); const fallback = environment({ spawnFn: owned.spawnFn, probeTimeoutMs: 25 });
  try { assert.equal((await route(fallback, "1")).status, 200); assert.equal(owned.records[0].killed, true); assert.equal(owned.records[0].closed, true);
    assert.equal(owned.records[1].args[owned.records[1].args.indexOf("-ss") + 1], "8"); }
  finally { await fallback.close(); owned.assertClosed(); }
  const held = children({ held: true }); const aborted = environment({ spawnFn: held.spawnFn });
  const res = response(), req = request(), pending = route(aborted, "1", res, req);
  try {
    await waitFor(() => held.records.length === 1); assert.equal(held.records[0].command, "controlled-ffprobe");
    req.emit("aborted"); res.destroy(); await immediate(); assert.equal(held.records[0].killed, true);
    let done = false; const stopping = aborted.runtime.stop().then(() => { done = true; }); await immediate(); assert.equal(done, false);
    held.closeAll(); await stopping; await pending; assert.equal(held.records.length, 1); assert.equal(aborted.database.writes, 0);
  } finally { held.closeAll(); await pending; await aborted.close(); }
}
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
function immediate() { return new Promise((resolve) => setImmediate(resolve)); }
async function waitFor(test) { for (let i = 0; !test(); i += 1) { assert.ok(i < 300, "fixture phase timed out"); await new Promise((resolve) => setTimeout(resolve, 5)); } }
