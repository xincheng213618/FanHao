import assert from "node:assert/strict";
import { mangaCollectorSchema } from "./fixtures/manga-collector-schema.mjs";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { createMangaService as currentFactory } from "../src/modules/photos/server/manga-service.js";
import { createMangaDatabaseReader as currentReaderFactory } from "../src/modules/photos/server/manga-database.js";
import { routePhotosApi } from "../src/modules/photos/server/routes.js";
import { createPhotosRuntime } from "../src/modules/photos/server/runtime.js";

const diagnose = process.argv.includes("--diagnose");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-manga-lookups-"));
const schema = mangaCollectorSchema();
const ownedDirectories = [];
const handles = new Set();
const originalPrepare = DatabaseSync.prototype.prepare;
const originalRead = fs.readFileSync;
let checks = 0;
let served = 0;
let afterChapterRowsRead;
let manifestReadProbe;
DatabaseSync.prototype.prepare = function (statement, ...args) {
  handles.add(this);
  const prepared = originalPrepare.call(this, statement, ...args);
      const all = prepared.all;
  const directoryRead = statement === "SELECT * FROM manga_chapters WHERE cache_key = ? ORDER BY chapter_index"
    || statement.includes("AS __navigation_unsafe");
  if (directoryRead) prepared.all = function (...values) {
    const result = all.apply(this, values);
    const afterRead = afterChapterRowsRead;
    afterChapterRowsRead = null;
    afterRead?.();
      return result;
  };
  return prepared;
};
fs.readFileSync = function (file, ...args) {
  const value = originalRead.call(this, file, ...args);
  if (file === manifestReadProbe?.file) {
    const afterRead = manifestReadProbe.afterRead;
    manifestReadProbe.afterRead = null;
    afterRead?.();
  }
  return value;
};

try {
  const fixture = fresh("large", { wal: true });
  const bookDirs = [];
  let previous = 0;
  for (const total of [100, 500, 1000]) {
    fixture.db.exec("BEGIN IMMEDIATE");
    try {
      for (let index = previous; index < total; index++) bookDirs.push(addBook(fixture, index));
      fixture.db.exec("COMMIT");
    } catch (error) { fixture.db.exec("ROLLBACK"); throw error; }
    previous = total;
    const target = bookDirs.at(-1);
    const id = expectedId(`https://synthetic.invalid/book/${total - 1}`, target);
    assert.equal(fixture.service.publicSummary(target).id, id);
    assert.equal(fixture.service.cacheById(id), target);
          await fixture.service.serveImage({}, id, "1", "1");
    const response = {};
    await routePhotosApi({ method: "GET" }, response, new URL(`http://fixture/api/manga/${id}/chapters/1`), {
      mangaService: fixture.service, imageReaderCacheStatus: async () => ({ synthetic: true }),
      notFound: () => assert.fail("known synthetic chapter must exist"),
      sendJson: (res, status, data) => Object.assign(res, { status, data })
    });
    assert.equal(response.status, 200); assert.equal(response.data.comic.id, id); assert.equal(response.data.chapter.images.length, 1);
    checks += 1;
  }
  const target = bookDirs.at(-1);
  const id = expectedId("https://synthetic.invalid/book/999", target);
  const began = performance.now();
  let timerLag;
  const timer = new Promise(resolve => setTimeout(() => { timerLag = performance.now() - began; resolve(); }, 0));
  await Promise.all(Array.from({ length: 16 }, () => fixture.service.serveImage({}, id, "1", "1")));
  await timer;
  console.log(JSON.stringify({ name: "main-loop-zero-delay-timer", elapsedMs: +timerLag.toFixed(2) }));
  if (!diagnose) assert.ok(timerLag < 500, `indexed resolution burst delayed the main loop ${timerLag.toFixed(1)} ms`);
  assert.equal(served, 16 + 3, "all images reach the controlled archive/image continuation");

  // The actual collector uses WAL. A normal write lock is a control, not a
  // fabricated rollback-journal lock scenario attributed to production.
  fixture.db.exec("BEGIN IMMEDIATE");
  try { assert.equal(fixture.service.publicSummary(target).id, id); } finally { fixture.db.exec("ROLLBACK"); }
  checks += 1;
  if (!diagnose) {
    verifyDirectorySorting();
    verifyInvalidation(fixture, target, id);
    verifyCrossRootIdentity();
    verifyDuplicateLegacySqlKey();
    verifyDatabaseReplacement();
    await verifyFirstImageStatements();
    await verifyChapterSummaryReuse();
    await verifyChapterNavigationCache();
    await verifyManifestImageChapterCache();
    await verifyChapterHttpLifecycle();
  }
  console.log(`PASS manga lookup performance: ${checks} groups; actual service/collector SQLite, synthetic catalog and controlled image continuation${diagnose ? " (diagnostic mode: performance gates omitted)" : ""}`);
} finally {
  DatabaseSync.prototype.prepare = originalPrepare;
  fs.readFileSync = originalRead;
  for (const database of handles) { try { database.close(); } catch {} }
  const resolved = fs.realpathSync(temporary);
  assert.equal(path.dirname(resolved).toLowerCase(), fs.realpathSync(os.tmpdir()).toLowerCase());
  assert.ok(path.basename(resolved).startsWith("fanhao-manga-lookups-"));
  // Delete only explicit files, then validated empty leaf directories. No
  // recursive operation, collector process, production server or real media is used.
  for (const directory of [...ownedDirectories].reverse().concat(resolved)) {
    assert.ok(directory === resolved || directory.startsWith(resolved + path.sep));
    for (const name of fs.readdirSync(directory)) {
      const file = path.resolve(directory, name); assert.equal(path.dirname(file), directory);
      assert.ok(fs.lstatSync(file).isFile(), "all owned child directories must already be empty and removed"); fs.unlinkSync(file);
    }
    fs.rmdirSync(directory);
  }
  assert.equal(fs.existsSync(resolved), false);
}

function verifyDirectorySorting() {
  const fixture = fresh("directory-sorting");
  const sharedSource = "https://synthetic.invalid/book/shared-order";
  const duplicates = new Set(["jmd9_cache_2", "jmd9_cache_02"]);
  const names = ["jmd9_cache_10", ...duplicates, "jmd9_cache_1"];
  for (const [index, name] of names.entries()) {
    addBook(fixture, index, { name, ...(duplicates.has(name) ? { sourceUrl: sharedSource } : {}) });
  }
  // Equal numeric keys use the enumeration order to break a duplicate-source tie.
  const ordered = fs.readdirSync(fixture.root).filter(name => names.includes(name)).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  const winner = ordered.find(name => duplicates.has(name));
  const expected = ordered.filter(name => !duplicates.has(name) || name === winner);
      const summaries = fixture.service.publicSummaries();
  assert.deepEqual(summaries.map(book => book.dirName), expected, "list summaries preserve natural directory order and the original duplicate winner");
  checks++;
}

async function verifyFirstImageStatements() {
  const fixture = fresh("chapter-statements", { wal: true });
  const dir = addBook(fixture, 1);
  // Exercise the per-chapter compatibility lane. Canonical collector tables
  fixture.db.exec("ALTER TABLE manga_images ADD COLUMN fixture_statement_lane TEXT");
  fixture.db.exec("BEGIN IMMEDIATE");
  try {
    const chapter = fixture.db.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title,image_count,downloaded_count) VALUES (?,?,?,30,1)");
    const image = fixture.db.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES (?,?,?,?)");
    for (let chapterIndex = 2; chapterIndex <= 1000; chapterIndex++) {
      chapter.run(dir, chapterIndex, "Synthetic chapter " + chapterIndex);
      for (let imageIndex = 1; imageIndex <= 30; imageIndex++) image.run(dir, chapterIndex, imageIndex, imageIndex === 29 ? "synthetic.png" : null);
    }
    fixture.db.exec("COMMIT");
  } catch (error) { fixture.db.exec("ROLLBACK"); throw error; }
  const initial = fixture.service.publicDetail(dir);
  assert.equal(initial.chapters.length, 1000);
  assert(initial.chapters[28].coverUrl.endsWith("/29/29"));
  const reader = currentReaderFactory({ dbPath: fixture.dbPath });
  const first = reader.firstImage(dir, 29), second = reader.firstImage(dir, 29);
  assert.notStrictEqual(first, second, "each execution returns an independent row object");
  first.local_path = "private response mutation";
  assert.equal(reader.firstImage(dir, 29).local_path, "synthetic.png");
  fixture.db.prepare("UPDATE manga_images SET local_path='changed.png' WHERE cache_key=? AND chapter_index=29 AND image_index=29").run(dir);
  assert.equal(reader.firstImage(dir, 29).local_path, "changed.png", "a WAL update remains visible through the prepared statement");
  fixture.db.exec("ALTER TABLE manga_images ADD COLUMN fixture_added_column TEXT DEFAULT 'added'");
  assert.equal(reader.firstImage(dir, 29).fixture_added_column, "added", "external schema changes recompile SELECT * and expose new columns");
  fixture.db.prepare("UPDATE manga_images SET local_path='' WHERE cache_key=? AND chapter_index=29").run(dir);
  assert.equal(reader.firstImage(dir, 29), null);
  fixture.db.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES (?,29,0,'zero.png')").run(dir);
  assert.equal(reader.firstImage(dir, 29).image_index, 0);
  fixture.db.exec("DROP TABLE manga_images");
  assert.equal(reader.firstImage(dir, 29), null, "read errors retain the null fallback");
  const imagesTable = /CREATE TABLE IF NOT EXISTS manga_images \([\s\S]+?\n    \);/.exec(schema)?.[0];
  assert(imagesTable);
  fixture.db.exec(imagesTable);
  fixture.db.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES (?,29,2,'restored.png')").run(dir);
  assert.equal(reader.firstImage(dir, 29).local_path, "restored.png", "a failed query is retried against the restored table");
  checks++;
}

async function verifyChapterSummaryReuse() {
  async function call(fixture, index, id = alias(fixture.dir)) {
    const response = {};
    await routePhotosApi({ method: "GET" }, response, new URL(`http://fixture/api/manga/${encodeURIComponent(id)}/chapters/${encodeURIComponent(index)}`), {
      mangaService: fixture.service, imageReaderCacheStatus: async () => ({ synthetic: true }),
      notFound: res => Object.assign(res, { status: 404 }),
      sendJson: (res, status, data) => Object.assign(res, { status, data })
    });
    return response;
  }
  for (const source of ["sqlite", "json"]) {
    const total = 1000;
    const fixture = fresh(`summary-${source}-${total}`, { wal: true });
    fixture.dir = addBook(fixture, 1, { jsonOnly: source === "json" });
    fixture.chapters = Array.from({ length: total }, (_, offset) => {
      const index = offset * 2 + 1;
      return { index, title: `合成章节 ${index}`, slug: `chapter-${index}`, url: `https://synthetic.invalid/book/${index}.html`, status: "done",
        images: Array.from({ length: 30 }, (_, image) => ({ index: image + 1, source_url: `https://synthetic.invalid/image/${index}/${image}`,
          local_path: `missing-${index}-${image}.png`, bytes: 12345, status: "downloaded" })) };
    });
    const manifestPath = path.join(fixture.dir, "manifest.json"), catalogPath = path.join(fixture.dir, "catalog.json");
    const manifest = JSON.stringify({ created_at: "2026-01-01", chapters: fixture.chapters });
    const catalog = JSON.stringify({ title: "合成漫画", author: "合成作者", url: "https://synthetic.invalid/book/1",
      chapters: fixture.chapters.map(chapter => ({ index: chapter.index, title: chapter.title, url: chapter.url })) });
    write(manifestPath, manifest); write(catalogPath, catalog);
    write(path.join(fixture.dir, "catalog.html"), '<div class="sp-book-tags"><a>韩漫</a><a>合成标签</a></div>' + "<!-- synthetic -->".repeat(4000));
    if (source === "sqlite") {
      fixture.db.exec("BEGIN");
      try {
        fixture.db.prepare("DELETE FROM manga_chapters WHERE cache_key=?").run(fixture.dir);
        const chapterStatement = fixture.db.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title,slug,url,image_count,downloaded_count,status) VALUES (?,?,?,?,?,30,30,'done')");
        const imageStatement = fixture.db.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path,bytes,status) VALUES (?,?,?,?,12345,'downloaded')");
        for (const chapter of fixture.chapters) {
          chapterStatement.run(fixture.dir, chapter.index, chapter.title, chapter.slug, chapter.url);
          for (const image of chapter.images) imageStatement.run(fixture.dir, chapter.index, image.index, image.local_path);
        }
        fixture.db.prepare("UPDATE manga_comics SET chapter_count=?,done_chapter_count=?,image_count=?,downloaded_count=? WHERE cache_key=?").run(total, total, total * 30, total * 30, fixture.dir);
        fixture.db.exec("COMMIT");
      } catch (error) { fixture.db.exec("ROLLBACK"); throw error; }
    }
    const options = { root: fixture.root, databasePath: source === "sqlite" ? fixture.dbPath : "", mimeTypes: {}, normalizeExt: path.extname,
      safeStat(file) { try { return fs.statSync(file); } catch { return null; } } };
    fixture.service = currentFactory(options);
        assert.equal((await call(fixture, fixture.chapters.at(-1).index)).status, 200);
    assert.equal((await call(fixture, 1, "missing-directory-id")).status, 404);
    if (source === "json") await verifyManifestRequestReuse(options, fixture.dir, manifestPath, manifest, fixture.chapters[500].index);
    const response = (await call(fixture, 1));
    response.data.comic.title = "private response mutation";
    assert.notEqual((await call(fixture, 1)).data.comic.title, "private response mutation");
    write(catalogPath, JSON.stringify({ title: "当前文件修改", author: "修改作者", url: "https://synthetic.invalid/book/1" }));
    if (source === "sqlite") fixture.db.prepare("UPDATE manga_chapters SET title='外部 WAL 修改' WHERE cache_key=? AND chapter_index=1").run(fixture.dir);
    else { fixture.chapters[0].title = "当前 JSON 修改"; write(manifestPath, JSON.stringify({ chapters: fixture.chapters })); }
    assert.equal((await call(fixture, 1)).data.chapter.title, source === "sqlite" ? "外部 WAL 修改" : "当前 JSON 修改");
    fs.unlinkSync(manifestPath);
    assert.equal((await call(fixture, 1)).status, 404, "a missing manifest must keep the directory unavailable");
    write(manifestPath, manifest); assert.equal((await call(fixture, 1)).status, 200);
  }
  checks++;
}

async function verifyChapterHttpLifecycle() {
  const fixture = fresh("chapter-http");
  const directory = addBook(fixture, 1);
  const chapters = path.join(directory, "chapters");
  const chapterDirectory = path.join(chapters, "001");
  const imageDirectory = path.join(chapterDirectory, "images");
  for (const owned of [chapters, chapterDirectory, imageDirectory]) mkdir(owned);
  const imagePath = path.join(imageDirectory, "001.png");
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(720, 16);
  png.writeUInt32BE(1080, 20);
  write(imagePath, png);

  const events = new EventEmitter();
  const event = name => once(events, name, { signal: AbortSignal.timeout(5000) });
  const releaseStat = Promise.withResolvers();
  const { stat, open } = fs.promises;
  let heldStat;
  let imageOpens = 0;
  let cacheReads = 0;
  const writes = [];
  const routeErrors = [];
  fs.promises.stat = function (file, ...args) {
    if (file === imagePath && !heldStat) {
      heldStat = releaseStat.promise.then(() => stat.call(this, file, ...args));
      events.emit("image-stat");
      return heldStat;
    }
    return stat.call(this, file, ...args);
  };
  fs.promises.open = function (file, ...args) {
    if (file === imagePath) imageOpens++;
    return open.call(this, file, ...args);
  };
  const client = new AbortController();
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/health") {
      res.end("ok");
      return;
    }
    const send = (status, data) => {
      writes.push(status);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    void routePhotosApi(req, res, url, {
      mangaService: fixture.service,
      imageReaderCacheStatus: async () => { cacheReads++; return { synthetic: true }; },
      notFound: () => send(404, { error: "missing" }),
      sendJson: (_res, status, data) => send(status, data)
    }).catch(error => {
      routeErrors.push(error);
      res.destroy(error);
    }).finally(() => {
      if (url.searchParams.has("held")) events.emit("held-settled");
    });
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal: AbortSignal.timeout(5000) });
    const base = `http://127.0.0.1:${server.address().port}`;
    const chapter = `${base}/api/manga/${fixture.service.publicSummary(directory).id}/chapters/`;
    const entered = event("image-stat");
    const pending = fetch(chapter + "1?held", { signal: AbortSignal.any([client.signal, AbortSignal.timeout(5000)]) })
      .then(response => ({ response }), error => ({ error }));
    await entered;
    const health = await fetch(base + "/health", { signal: AbortSignal.timeout(2000) });
    assert.equal(await health.text(), "ok", "a held page stat must leave the event loop responsive");
    assert.deepEqual(writes, []);
    const settled = event("held-settled");
    client.abort();
    await settled;
    assert.equal((await pending).error?.name, "AbortError");
    assert.deepEqual(writes, [], "an aborted chapter must not send a late response");
    assert.equal(cacheReads, 0, "an aborted chapter skips reader cache status");

    releaseStat.resolve();
    await heldStat;
    const found = await fetch(chapter + "1", { signal: AbortSignal.timeout(5000) });
    assert.equal(found.status, 200);
    const payload = await found.json();
    assert.equal(payload.chapter.images[0].width, 720);
    assert.equal(payload.chapter.images[0].height, 1080);
    assert.deepEqual(payload.cache, { synthetic: true });
    assert.equal(imageOpens, 1, "only the live retry opens the image after the held stat resolves");
    const missing = await fetch(chapter + "777", { signal: AbortSignal.timeout(5000) });
    assert.equal(missing.status, 404);
    await missing.json();
    assert.deepEqual(writes, [200, 404]);
    assert.deepEqual(routeErrors, []);
  } finally {
    client.abort();
    releaseStat.resolve();
    await heldStat?.catch(() => {});
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.promises.stat = stat;
    fs.promises.open = open;
  }

  for (const code of ["MANGA_DIMENSIONS_BUSY", "MANGA_DIMENSIONS_STOPPED"]) {
    const req = Object.assign(new EventEmitter(), { method: "GET" });
    const headers = {};
    const res = Object.assign(new EventEmitter(), { setHeader: (name, value) => { headers[name] = value; } });
    let response;
    const route = await routePhotosApi(req, res, new URL("http://fixture/api/manga/test/chapters/1"), {
      mangaService: {
        cacheById: () => directory,
        publicSummary: () => ({ id: "test" }),
        async publicChapter() { throw Object.assign(new Error("private disk path"), { statusCode: 503, code }); }
      },
      imageReaderCacheStatus: () => assert.fail("no cache lookup on retryable admission failure"),
      notFound: () => assert.fail("admission failures must not look like missing chapters"),
      sendJson: (_res, status, payload) => { response = { status, payload }; }
    });
    assert.equal(route, true);
    assert.deepEqual(headers, { "Retry-After": "1" });
    assert.deepEqual(response, { status: 503, payload: { error: "暂时无法读取漫画章节，请稍后重试", code, retryable: true } });
    assert.equal(req.listenerCount("aborted"), 0);
    assert.equal(res.listenerCount("close"), 0);
  }
  console.log(JSON.stringify({ check: "manga-chapter-http-lifecycle", asyncPageStat: true, unrelatedHealth: true,
    disconnectCancelsRead: true, retryWithDimensions: true, missingIs404: true, admissionFailuresAre503: true }));
  checks++;
}

async function observeManifest(file, run, afterRead = null) {
  const probe = { file, afterRead };
  manifestReadProbe = probe;
  try { return await run(); }
  finally { manifestReadProbe = null; }
}

async function verifyManifestRequestReuse(options, directory, file, manifest, index) {
  const current = currentFactory(options);
  async function request(chapter = true) {
    const response = {};
    const url = new URL(`http://fixture/api/manga/${alias(directory)}${chapter ? `/chapters/${index}` : ""}`);
    assert(await routePhotosApi({ method: "GET" }, response, url, {
      mangaService: current, imageReaderCacheStatus: async () => ({}),
      notFound: res => Object.assign(res, { status: 404 }),
      sendJson: (res, status, data) => Object.assign(res, { status, data })
    }));
    return response;
  }
  const expectedChapter = await request();
  const summary = current.publicSummary(directory);
  assert.deepEqual([directory, directory].map(current.publicSummary), [summary, summary], "publicSummary remains usable as an Array.map callback");
  for (const chapter of [true, false]) {
    assert.equal((await request(chapter)).status, 200);
  }

  const changed = JSON.parse(manifest);
  changed.chapters.find(chapter => chapter.index === index).title = "新的章节标题";
  changed.chapters.shift();
  const inFlight = await observeManifest(file, request, () => write(file, JSON.stringify(changed)));
  assert.deepEqual(inFlight, expectedChapter, "a rewrite after the first read cannot mix manifest versions in one chapter response");
  const next = await request();
  assert.equal(next.data.chapter.title, "新的章节标题");
  assert.equal(next.data.chapter.navigation.total, changed.chapters.length);
  write(file, manifest);
  await verifyManifestListSummary(options, file, manifest);
}

async function verifyManifestListSummary(options, file, manifest) {
  const current = currentFactory(options);
  const edited = manifest.replace('"status":"done"', '"status":"wait"');
  assert.notEqual(edited, manifest);
  assert.equal(Buffer.byteLength(edited), Buffer.byteLength(manifest));
  const fixedTime = new Date("2026-01-01T00:00:00Z");
  fs.utimesSync(file, fixedTime, fixedTime);
  const rewrite = (contents) => { write(file, contents); fs.utimesSync(file, fixedTime, fixedTime); };
  async function list(mangaService) {
    const response = {};
    assert(await routePhotosApi({ method: "GET" }, response, new URL("http://fixture/api/manga"), {
      mangaService, imageReaderCacheStatus: async () => ({}),
      sendJson: (res, status, data) => Object.assign(res, { status, data })
    }));
    return response;
  }
  const expected = await list(current);

  rewrite(edited);
  const editedPage = await list(current);
  assert.equal(editedPage.data.comics[0].doneChapterCount, expected.data.comics[0].doneChapterCount - 1);

  rewrite(manifest);
  const racing = await observeManifest(file, () => list(current), () => rewrite(edited));
  assert.deepEqual(racing, expected, "an in-flight rewrite does not change the parsed result");
  const afterRace = await list(current);
  assert.deepEqual(afterRace, editedPage);

  rewrite(manifest);
  const failed = await observeManifest(file, () => list(current), () => { throw new Error("synthetic transient read failure"); });
  assert.equal(failed.data.comics[0].chapterCount, 0);
  const recovered = await list(current);
  assert.deepEqual(recovered, expected);
  checks++;
}

async function verifyChapterNavigationCache() {
  for (const total of [1000, 10000]) {
    const fixture = fresh(`chapter-navigation-${total}`, { wal: true });
    const dir = addBook(fixture, 1);
    const { db, service } = fixture;
    const insert = db.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title,image_count,downloaded_count,status) VALUES (?,?,?,1,1,'done')");
    db.exec("BEGIN IMMEDIATE");
    // A zero index precedes chapter 1 and maps to the same public ordinal.
    // Subsequent indexes are sparse, so the positions cannot be inferred from IDs.
    insert.run(dir, 0, "Legacy ordinal");
    for (let i = 2; i < total; i++) insert.run(dir, i * 2, `合成章节 ${i}`);
    db.prepare("UPDATE manga_comics SET chapter_count=? WHERE cache_key=?").run(total, dir);
    db.exec("COMMIT");

    const id = service.publicSummary(dir).id;
    async function request(index) {
      const response = {};
      await routePhotosApi({ method: "GET" }, response, new URL(`http://fixture/api/manga/${id}/chapters/${index}`), {
        mangaService: service, imageReaderCacheStatus: async () => ({}),
        notFound: res => Object.assign(res, { status: 404 }),
        sendJson: (res, status, data) => Object.assign(res, { status, data })
      });
      return response;
    }
    const first = await request(1);
    assert.equal(first.data.chapter.navigation.position, 1);
    assert.equal(first.data.chapter.navigation.next.index, 1);
    first.data.chapter.navigation.next.title = "must not leak back into the cache";
        assert.notEqual((await request(1)).data.chapter.navigation.next.title, "must not leak back into the cache");

    db.prepare("UPDATE manga_chapters SET title='外部提交' WHERE cache_key=? AND chapter_index=?").run(dir, total + 2);
    const refreshed = await request(total);
    assert.equal(refreshed.data.chapter.navigation.next.title, "外部提交");
    db.prepare("DELETE FROM manga_chapters WHERE cache_key=? AND chapter_index=?").run(dir, total + 2);
    afterChapterRowsRead = () => insert.run(dir, total + 1, "构建期间提交");
    const inFlight = await request(total);
    assert.equal(inFlight.data.chapter.navigation.next.index, total + 4, "the in-flight read uses the chapter list it actually read");
    assert.equal(afterChapterRowsRead, null);
    const afterWrite = await request(total);
    assert.equal(afterWrite.data.chapter.navigation.next.index, total + 1, "the invalidated build cannot publish stale rows under a new WAL version");

    db.prepare("UPDATE manga_chapters SET failed_count=9223372036854775807 WHERE cache_key=? AND chapter_index=0").run(dir);
    assert.equal((await request(total)).data.chapter.navigation.total, 1, "unsafe native full-row read still uses the target-only fallback");
    db.prepare("UPDATE manga_chapters SET failed_count=0 WHERE cache_key=? AND chapter_index=0").run(dir);
        assert.equal((await request(total)).status, 200);

    db.prepare("UPDATE manga_chapters SET title=? WHERE cache_key=? AND chapter_index=0").run("x".repeat(256 * 1024), dir);
        assert.equal((await request(total)).status, 200);
    db.prepare("UPDATE manga_chapters SET title='Legacy ordinal' WHERE cache_key=? AND chapter_index=0").run(dir);
    const runtime = createPhotosRuntime({ mangaService: service, photoSetService: {} });
    await runtime.stop();
    const stopped = await request(total);
    assert.equal(stopped.status, 503);
    assert.equal(stopped.data.code, "MANGA_DIMENSIONS_STOPPED");
    await runtime.start();
        assert.equal((await request(total)).status, 200);
    checks++;
  }
}

async function verifyManifestImageChapterCache() {
  const fixture = fresh("manifest-image-cache", { wal: true });
  const directory = addBook(fixture, 1, { jsonOnly: true });
  const file = path.join(directory, "manifest.json");
  const image = (chapter, index) => ({ index, source_url: `https://fixture.invalid/chapter/${chapter}/image/${index}`,
    local_path: `chapters/${chapter}/images/${index}.png`, content_type: "image/png", bytes: 24, status: "downloaded" });
  const chapters = Array.from({ length: 1000 }, (_, index) => ({ index: index + 1, title: `Synthetic chapter ${index + 1}`,
    html_path: `chapters/${index + 1}/chapter.html`, images: Array.from({ length: 30 }, (_, item) => image(index + 1, item + 1)) }));
  const manifest = JSON.stringify({ chapters });
  write(file, manifest);
  const exactTime = new Date("2026-01-01T00:00:00Z");
  fs.utimesSync(file, exactTime, exactTime);
  function runtime(owner) {
    const mangaService = owner({ root: fixture.root, databasePath: fixture.dbPath, mimeTypes: {}, normalizeExt: path.extname,
      safeStat: file => fs.statSync(file, { throwIfNoEntry: false }),
      notFound: res => Object.assign(res, { status: 404 }),
      serveArchiveMemberImage: async (res, record) => Object.assign(res, { status: 200, record }) });
    return createPhotosRuntime({ mangaService, photoSetService: {} });
  }
  const current = runtime(currentFactory);
  async function request(index = 1, chapter = 500) {
    const response = {};
    assert(await current.routeMedia({ method: "GET" }, response, new URL(`http://fixture/media/manga/${alias(directory)}/${chapter}/${index}`)));
    return response;
  }
  assert.equal((await request()).record.memberPath, "images/1.png");
  assert.deepEqual(await request(31), { status: 404 });
  for (let index = 1; index <= 30; index++) assert.equal((await request(index)).record.memberPath, `images/${index}.png`);
    await current.stop();
    await current.start();

  const changed = manifest.replace("chapters/500/images/1.png", "chapters/500/images/a.png");
  const sameStamp = fs.statSync(file).mtimeMs;
  const backup = path.join(directory, "previous-manifest.json");
  fs.renameSync(file, backup);
  write(file, changed);
  fs.utimesSync(file, exactTime, exactTime);
  assert.equal(fs.statSync(file).mtimeMs, sameStamp);
  assert.equal(Buffer.byteLength(changed), Buffer.byteLength(manifest));
  assert.equal((await request()).record.memberPath, "images/a.png", "same-mtime, same-size replacement changes the image source");

  write(file, manifest);
  const inFlight = await observeManifest(file, request, () => write(file, changed));
  assert.equal(inFlight.record.memberPath, "images/1.png");
  assert.equal((await request()).record.memberPath, "images/a.png", "a changed source during the read is not cached as the replacement");
  write(file, "null");
  await assert.rejects(() => request(), { name: "TypeError" });
  write(file, JSON.stringify({ chapters: [{ ...chapters[499], images: [{ ...image(500, 1), local_path: "../outside.png" }] }] }));
  assert.deepEqual(await request(), { status: 404 }, "cached metadata still passes the same path validation");
  assert.deepEqual(await request(), { status: 404 });
  write(file, JSON.stringify({ chapters: [{ ...chapters[499], images: Array.from({ length: 513 }, (_, i) => image(500, i + 1)) }] }));
    assert.equal((await request()).status, 200);
  write(file, manifest);
    assert.equal((await request()).status, 200);
  fixture.db.prepare("INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url) VALUES (?,?,'smtt6','SQLite book',?)")
    .run(directory, path.basename(directory), "https://synthetic.invalid/book/1");
  fixture.db.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title,html_path) VALUES (?,500,'SQLite chapter','chapters/500/chapter.html')").run(directory);
  fixture.db.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path,content_type) VALUES (?,500,1,'chapters/500/images/sqlite.png','image/png')").run(directory);
  assert.equal((await request()).record.memberPath, "images/sqlite.png", "new database rows take precedence over a warm manifest entry");
  checks++;
}

function isOwned(file) { return typeof file === "string" && file.startsWith(temporary + path.sep); }
function mkdir(directory) { assert.ok(isOwned(directory)); fs.mkdirSync(directory); ownedDirectories.push(directory); }
function write(file, value) { assert.ok(isOwned(file)); fs.writeFileSync(file, value); }
function expectedId(url, dir) { return `manga_${createHash("sha256").update(String(url || path.resolve(dir)).trim()).digest("base64url").slice(0, 18)}`; }
function alias(dir) { return `mg_${Buffer.from(path.resolve(dir)).toString("base64url")}`; }
function fresh(name, { wal = false, duplicateKeys = false } = {}) {
  const root = path.join(temporary, name); mkdir(root);
  const dbPath = path.join(root, "manga.sqlite"); const db = new DatabaseSync(dbPath); handles.add(db);
  if (wal) db.exec("PRAGMA journal_mode=WAL");
  db.exec(duplicateKeys ? schema.replace("cache_key TEXT PRIMARY KEY", "cache_key TEXT") : schema);
  const service = currentFactory({ root, databasePath: dbPath, projectRoot: path.resolve(import.meta.dirname, ".."), mimeTypes: {},
    normalizeExt: value => path.extname(String(value)).toLowerCase(),
    notFound() { assert.fail("known synthetic image must exist"); },
    safeStat(file) { try { return fs.statSync(file); } catch { return null; } },
    async serveArchiveMemberImage(_response, record) {
      assert.ok(record.fallbackPath.startsWith(root + path.sep)); assert.equal(record.sourceType, "manga");
      assert.equal(record.contentType, "image/png"); served += 1;
    }
  });
  return { root, dbPath, db, service };
}
function addBook(fixture, index, { sourceUrl = `https://synthetic.invalid/book/${index}`, jsonOnly = false, emptyManifest = false, name = `smtt6_cache_${String(index).padStart(5, "0")}`, downloaded = 1 } = {}) {
  const dir = path.join(fixture.root, name); mkdir(dir);
  write(path.join(dir, "catalog.json"), JSON.stringify({ title: `合成${index}`, author: "合成作者", url: sourceUrl }));
  if (!emptyManifest) write(path.join(dir, "manifest.json"), JSON.stringify({ chapters: [] }));
  if (!jsonOnly) {
    fixture.db.prepare("INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url,chapter_count,done_chapter_count,image_count,downloaded_count) VALUES (?,?,?,?,?,1,1,1,?)")
      .run(dir, name, "smtt6", `合成${index}`, sourceUrl, downloaded);
    if (!emptyManifest) {
      fixture.db.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title,image_count,downloaded_count,status) VALUES (?,1,'合成章节',1,1,'done')").run(dir);
      fixture.db.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path,content_type,bytes,status) VALUES (?,1,1,'chapters/001/images/001.png','image/png',24,'downloaded')").run(dir);
    }
  }
  return dir;
}
function verifyInvalidation(fixture, target, initialId) {
  const { service, db } = fixture;
  const originalManifest = fs.readFileSync(path.join(target, "manifest.json"));
  fs.unlinkSync(path.join(target, "manifest.json"));
  assert.equal(service.cacheById(initialId), null, "removing a known manifest invalidates a positive lookup");
  write(path.join(target, "manifest.json"), originalManifest);
  assert.equal(service.cacheById(initialId), target, "restoring a known manifest does not leave an immortal negative lookup");
  checks += 1;
  const empty = addBook(fixture, 2000, { jsonOnly: true, emptyManifest: true });
  const emptyId = expectedId("https://synthetic.invalid/book/2000", empty);
  assert.equal(service.cacheById(emptyId), null);
  write(path.join(empty, "manifest.json"), JSON.stringify({ chapters: [] }));
  assert.equal(service.cacheById(emptyId), empty, "an existing empty cache directory becoming ready must be discovered");
  checks += 1;
  const fallback = addBook(fixture, 2001, { jsonOnly: true });
  const first = expectedId("https://synthetic.invalid/book/2001", fallback);
  assert.equal(service.cacheById(first), fallback);
  write(path.join(fallback, "catalog.json"), JSON.stringify({ title: "改名", author: "新作者", url: "https://synthetic.invalid/edited" }));
  assert.equal(service.cacheById(first), null, "editing an existing catalog URL invalidates its old opaque ID");
  const second = expectedId("https://synthetic.invalid/edited", fallback);
  assert.equal(service.cacheById(second), fallback); assert.equal(service.publicSummary(fallback).author, "新作者");
  write(path.join(fallback, "catalog.json"), JSON.stringify({ title: "manifest fallback", url: "" }));
  write(path.join(fallback, "manifest.json"), JSON.stringify({ chapters: [{ url: "https://smtt6.com/man-hua-yue-du/fallback/001.html" }] }));
  const third = expectedId("https://smtt6.com/man-hua-yue-du/fallback.html", fallback);
  assert.equal(service.cacheById(second), null); assert.equal(service.cacheById(third), fallback);
  assert.equal(service.publicSummary(fallback).sourceUrl, "", "manifest source inference changes identity without inventing a catalog URL in the legacy DTO");
  write(path.join(fallback, "manifest.json"), JSON.stringify({ chapters: [{ url: "https://smtt6.com/man-hua-yue-du/revised/001.html" }] }));
  const fourth = expectedId("https://smtt6.com/man-hua-yue-du/revised.html", fallback);
  assert.equal(service.cacheById(third), null); assert.equal(service.cacheById(fourth), fallback, "manifest-only source edits are visible without root-directory edits");
  checks += 1;
  db.prepare("UPDATE manga_comics SET source_url=? WHERE cache_key=?").run("https://synthetic.invalid/sql-edited", target);
  const changed = expectedId("https://synthetic.invalid/sql-edited", target);
  assert.equal(service.cacheById(initialId), null); assert.equal(service.cacheById(changed), target);
  db.prepare("DELETE FROM manga_comics WHERE cache_key=?").run(target);
  assert.equal(service.cacheById(changed), null); assert.equal(service.cacheById(initialId), target, "deleted SQL metadata falls back to the current JSON source");
  checks += 1;
  const duplicate = addBook(fixture, 2002, { sourceUrl: "https://synthetic.invalid/book/0", name: "smtt6_cache_00000_full", downloaded: 2 });
  const duplicateId = expectedId("https://synthetic.invalid/book/0", duplicate);
  assert.equal(service.cacheById(duplicateId), duplicate, "more downloaded duplicate wins");
  assert.equal(service.cacheById(alias(path.join(fixture.root, "smtt6_cache_00000"))), null, "legacy aliases must not bypass winner selection");
  assert.equal(service.cacheById(alias(duplicate)), duplicate);
  db.prepare("UPDATE manga_comics SET downloaded_count=1 WHERE cache_key=?").run(duplicate);
  assert.equal(service.cacheById(duplicateId), path.join(fixture.root, "smtt6_cache_00000"), "a tie preserves original numeric directory order");
  checks += 1;
  const upper = addBook(fixture, 2003, { sourceUrl: "https://Synthetic.invalid/Book/ONE/" });
  const lower = addBook(fixture, 2004, { sourceUrl: "https://synthetic.invalid/book/one" });
  const upperId = expectedId("https://Synthetic.invalid/Book/ONE/", upper);
  const lowerId = expectedId("https://synthetic.invalid/book/one", lower);
  assert.notEqual(upperId, lowerId); assert.equal(service.cacheById(upperId), upper); assert.equal(service.cacheById(lowerId), lower);
  const whitespace = addBook(fixture, 2005, { sourceUrl: "https://synthetic.invalid/catalog-precedence" });
  db.prepare("UPDATE manga_comics SET source_url='   ' WHERE cache_key=?").run(whitespace);
  write(path.join(whitespace, "manifest.json"), JSON.stringify({ chapters: [{ url: "https://smtt6.com/man-hua-yue-du/space/001.html" }] }));
  assert.equal(service.cacheById(expectedId("https://synthetic.invalid/catalog-precedence", whitespace)), null, "a truthy whitespace SQL URL preserves the original trim-then-manifest fallback");
  assert.equal(service.cacheById(expectedId("https://smtt6.com/man-hua-yue-du/space.html", whitespace)), whitespace);
  checks += 1;
}
function verifyCrossRootIdentity() {
  const a = fresh("root-a"); const b = fresh("root-b");
  const aDir = addBook(a, 1, { jsonOnly: true, sourceUrl: "" }); const bDir = addBook(b, 1, { jsonOnly: true, sourceUrl: "" });
  const aId = expectedId("", aDir); const bId = expectedId("", bDir);
  assert.notEqual(aId, bId); assert.equal(a.service.cacheById(aId), aDir); assert.equal(b.service.cacheById(bId), bDir);
  assert.equal(a.service.cacheById(bId), null); assert.equal(b.service.cacheById(aId), null);
  checks += 1;
}
function verifyDuplicateLegacySqlKey() {
  const fixture = fresh("duplicate-key", { duplicateKeys: true });
  const dir = addBook(fixture, 1, { jsonOnly: true });
  const insert = fixture.db.prepare("INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url) VALUES (?,?,'smtt6',?,?)");
  insert.run(dir, path.basename(dir), "first", "https://synthetic.invalid/first");
  insert.run(dir, path.basename(dir), "second", "https://synthetic.invalid/second");
  const first = expectedId("https://synthetic.invalid/first", dir);
  assert.equal(fixture.service.publicSummary(dir).title, "first");
  assert.equal(fixture.service.cacheById(first), dir);
  assert.equal(fixture.service.cacheById(expectedId("https://synthetic.invalid/second", dir)), null, "a bulk Map must preserve SELECT.get first-row semantics in a legacy schema");
  checks += 1;
}
function verifyDatabaseReplacement() {
  const fixture = fresh("replacement");
  const dir = addBook(fixture, 1); const oldId = expectedId("https://synthetic.invalid/book/1", dir);
  fixture.db.close();
  const exactTime = new Date(Math.floor(Date.now() / 1000) * 1000);
  fs.utimesSync(fixture.dbPath, exactTime, exactTime);
  const beforeReaders = new Set(handles);
  assert.equal(fixture.service.cacheById(oldId), dir);
  const retainedReaders = [...handles].filter(database => !beforeReaders.has(database));
  assert.ok(fixture.service.publicDetail(dir).coverUrl.endsWith("/1/1"), "prime both firstImage statements before replacing their connection");
  const before = fs.statSync(fixture.dbPath);
  const replacement = path.join(fixture.root, "replacement.sqlite");
  const next = new DatabaseSync(replacement); handles.add(next);
  next.exec(schema);
  next.prepare("INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url) VALUES (?,?,'smtt6','replacement',?)")
    .run(dir, path.basename(dir), "https://synthetic.invalid/replacement");
  next.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title) VALUES (?,77,'replacement chapter')").run(dir);
  next.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES (?,77,9,'replacement.jpg')").run(dir);
  next.close();
  fs.utimesSync(replacement, before.atime, before.mtime);
  assert.equal(fs.statSync(replacement).mtimeMs, before.mtimeMs, "the replacement keeps exactly the old mtime, rather than a rounded approximation");
  const backup = path.join(fixture.root, "previous.sqlite");
  for (const file of [fixture.dbPath, replacement, backup]) assert.equal(path.dirname(path.resolve(file)), fixture.root);
  // Windows forbids renaming a file with a live SQLite read handle. Close the
  // captured fixture connection while deliberately retaining the service's
  // internal state and index: only its file-identity gate can reopen correctly.
  for (const database of retainedReaders) database.close();
  fs.renameSync(fixture.dbPath, backup); fs.renameSync(replacement, fixture.dbPath);
  const newId = expectedId("https://synthetic.invalid/replacement", dir);
  assert.equal(fixture.service.cacheById(oldId), null, "same-mtime file replacement must not retain an old SQLite reader or index");
  assert.equal(fixture.service.cacheById(newId), dir);
  const replacedSummary = fixture.service.publicSummary(dir);
  assert.equal(replacedSummary.title, "replacement");
  assert.ok(replacedSummary.coverUrl.endsWith("/77/9"), "the first response after replacement must read the new cover through new statements");
  checks += 1;
}
