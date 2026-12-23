import assert from "node:assert/strict";
import io from "node:fs/promises";
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runClmCatalog } from "../tools/clm-catalog.mjs";
import { clmSearchUrl } from "../tools/clm-catalog-source.mjs";
import { fullLtxCatalogRejection } from "../public/modules/fanhao/ltx/catalog-validation.js";
import { openClmCatalogStore } from "../src/modules/fanhao/server/catalog/clm-catalog-store.js";
import { createClmRuntime, loadClmCatalogSnapshot } from "../src/modules/fanhao/server/catalog/clm-runtime.js";
import { clmTitleMetadata } from "../src/modules/fanhao/server/catalog/clm-work-code.js";
import { createJavdbPrefixMetadata } from "../src/modules/fanhao/server/catalog/javdb-prefix-metadata.js";
import { createVideoProbeCacheService } from "../src/platform/server/video-probe-cache-service.js";
import { createVideoProbeService } from "../src/platform/server/video-probe-service.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const outputDir = await mkdtemp(path.join(os.tmpdir(), "fanhao-clm-test-"));
const exampleSearch = "https://clm50.top/search?word=dGVzdA&sort=time&p=34";
const seed = (id, code, is4k, magnet = `magnet:?xt=urn:btih:${id.repeat(40)}`) => ({
  detailUrl: `https://clm50.top/information/${id.repeat(32)}`,
  title: `${code || "untitled"} ${is4k ? "4K" : "1080p"}`,
  code, is4k, magnet
});
const inventory = async (codes) => {
  assert.deepEqual(codes, ["TEST-001"]);
  return { byCode: new Map([["test001", { status: "upgrade", copies: [
    { source: "library", width: 1920, height: 1080, sizeBytes: 5 * 1024 ** 3 }
  ] }]]), warnings: [] };
};

try {
  const keyword = new URL(clmSearchUrl("RUNBKK 4K"));
  assert.equal(Buffer.from(keyword.searchParams.get("word"), "base64url").toString("utf8"), "RUNBKK 4K");
  assert.equal(keyword.searchParams.get("p"), "1");
  const first = await runClmCatalog({ outputDir, source: exampleSearch, refresh: true }, {
    readInventory: inventory,
    fetchSearch: async () => ({
      resources: [seed("a", "TEST-001", true), seed("b", "test-001", false), seed("c", "", false),
        { ...seed("e", "TEST-001", true), releaseTag: "RUNBKK" }],
      complete: true, pagesFetched: 34, reportedTotal: 4, warnings: []
    })
  });
  const snapshot = await readFile(first.snapshotFile, "utf8");
  assert.equal(first.report.totalStored, 3);
  assert.equal(first.report.totalStoredWorks, 1);
  assert.equal(first.report.works[0].status, "upgrade");
  assert.equal(first.report.works[0].files[0].height, 1080);
  assert.equal(first.report.works[0].candidates.length, 2);
  assert.equal(fullLtxCatalogRejection(JSON.parse(snapshot)), null);

  const partial = await runClmCatalog({ outputDir, source: exampleSearch, refresh: true }, {
    readInventory: inventory,
    fetchSearch: async () => ({
      resources: [seed("a", "TEST-001", true, ""), seed("d", "TEST-001", false)],
      complete: false, pagesFetched: 1, warnings: ["部分搜索页尚未读取"]
    })
  });
  assert.equal(partial.preview, true);
  assert.equal(partial.report.totalStored, 4);
  assert.deepEqual(partial.report.warnings, ["部分搜索页尚未读取"]);
  assert.match(partial.report.works[0].candidates[0].magnet, /^magnet:/);
  assert.equal(await readFile(first.snapshotFile, "utf8"), snapshot);

  const found = await runClmCatalog({ outputDir, find: "test001" });
  assert.equal(found.found.length, 4);
  assert.equal(found.found.filter(({ is4k }) => is4k).length, 2);

  const offline = await runClmCatalog({ outputDir }, {
    readInventory: inventory,
    fetchSearch: () => assert.fail("离线模式不应访问来源")
  });
  assert.equal(offline.report.totalStored, 4);
  const fullArchive = await runClmCatalog({ outputDir, allQualities: true }, { readInventory: inventory });
  assert.equal(fullArchive.report.works.filter(({ unresolved }) => unresolved).length, 0);
  assert.equal(fullArchive.report.works.find(({ code }) => code === "TEST-001").candidates.length, 4);
  await verifyCaptureHistory();
  await verifyReliableSeedCodes();
  await verifyReleaseSuffixes();
  await verifyPersistentLocalMatching();
  await verifyClmChanges();
  console.log("CLM seed archive, preview isolation, exact lookup, persistent matching, incremental files, download markers and forced refresh passed");
} finally {
  for (const name of await readdir(outputDir)) await rm(path.join(outputDir, name), { force: true });
  await rmdir(outputDir);
}

async function verifyClmChanges() {
  const temp = createVerifiedTempDir("fanhao-clm-changes-");
  const library = path.join(temp.tempDir, "library"), other = path.join(temp.tempDir, "other");
  const folder = path.join(library, "album"), inbox = path.join(temp.tempDir, "inbox"), sub = path.join(inbox, "new");
  const databaseFile = path.join(temp.tempDir, "clm.sqlite"), db = new DatabaseSync(":memory:");
  const codes = ["FIX-101", "FIX-102", "FIX-103", "FIX-104", "FIX-105"];
  const a = path.join(folder, "FIX-101.mp4"), b = path.join(other, "FIX-102.mp4"), subtitle = path.join(folder, "FIX-101.zh.srt");
  const download = path.join(sub, "FIX-103.mp4"), sibling = path.join(sub, "FIX-104.mp4");
  const marker = download + ".aria2", added = path.join(inbox, "FIX-105.mp4");
  const subscriptions = new Map(), files = [], listings = [];
  const { lstat, readdir, stat } = io;
  let runtime, readHook, offlineRoot;
  const change = (root, file, event = "rename") => subscriptions.get(root).notify(event, file && path.relative(root, file));
  async function read(query = "") {
    const response = { setHeader() {} };
    await runtime.routeApi({ method: "GET" }, response, new URL("/api/fanhao/clm" + query, "http://fixture"));
    assert.equal(response.status, 200);
    return response.payload;
  }
  const match = (payload, code) => payload.items.find(item => item.code === code).local;
  const expectFiles = (...expected) => {
    assert.deepEqual(files.splice(0).sort(), expected.sort(), "actual file reads must match the invalidated paths");
  };
  try {
    for (const dir of [library, other, folder, inbox, sub]) await mkdir(dir);
    for (const file of [a, b, subtitle, download, sibling]) await writeFile(file, "test");
    const archive = openClmCatalogStore(databaseFile);
    try {
      archive.recordSearch(exampleSearch, { resources: codes.map((code, i) => seed(String(i), code, true)), complete: true });
    } finally { archive.close(); }
    db.exec(`CREATE TABLE works (id INTEGER PRIMARY KEY, code_search TEXT, title TEXT, release_date TEXT, rating REAL, rating_count INTEGER);
      CREATE TABLE local_works (id INTEGER PRIMARY KEY, local_path TEXT);
      CREATE TABLE local_files (file_path TEXT, file_id TEXT, size INTEGER, modified_at TEXT,
        work_id INTEGER, local_work_id INTEGER, file_type TEXT, ext TEXT);
      INSERT INTO works(id,code_search) VALUES (1,'fix101'),(2,'fix102');`);
    const insert = db.prepare("INSERT INTO local_files VALUES (?, ?, 4, NULL, ?, ?, ?, ?)");
    insert.run(a, "a", 1, 1, "video", ".mp4");
    insert.run(b, "b", 2, 2, "video", ".mp4");
    insert.run(subtitle, "sub", 1, 1, "info", ".srt");
    runtime = createClmRuntime({ databaseFile, ltx: {
      getDb: () => db, requireLocalAdmin: () => true, coverUrl: () => "",
      libraryRoots: [library, other, folder], incomingRoots: [inbox],
      watchRoot(root, notify, lost) {
        const name = [library, other, inbox].find(dir => path.relative(root, dir) === "");
        assert(name && !subscriptions.has(name));
        subscriptions.set(name, { notify, lost });
        return { close: () => subscriptions.delete(name) };
      }
    }, sendJson(response, status, payload) { Object.assign(response, { status, payload }); } });
    io.lstat = async (file, ...args) => {
      files.push(file);
      await readHook?.(file);
      return lstat(file, ...args);
    };
    io.readdir = (dir, ...args) => {
      listings.push(dir);
      return readdir(dir, ...args);
    };
    io.stat = async (dir, ...args) => {
      if (dir === offlineRoot) throw Object.assign(new Error("offline"), { code: "ENOENT" });
      return stat(dir, ...args);
    };
    runtime.prewarm();
    assert.equal((await read("?view=index")).localPending, true);
    assert.equal(subscriptions.size, 0);
    expectFiles();
    assert.deepEqual(listings, []);
    const first = await read();
    assert.equal(subscriptions.size, 3);
    assert.equal(match(first, codes[0]).copies[0].hasChineseSidecar, true);
    expectFiles(a, b, subtitle, download, sibling);
    listings.length = 0;
    change(library, path.join(folder, "notes.txt"));
    assert.equal((await read("?view=index")).localPending, undefined);
    assert.equal((await read("?view=details")).availability.checkedFiles, 0);
    db.exec("UPDATE works SET title='Updated' WHERE id=1");
    const metadata = await read();
    assert.equal(metadata.items.find(item => item.code === codes[0]).title, "Updated");
    expectFiles();
    assert.deepEqual(listings, [], "metadata changes need no download traversal");
    db.exec("UPDATE local_files SET size=8 WHERE file_id='b'");
    await read(); expectFiles(b);
    await unlink(subtitle);
    change(library, folder, "change");
    change(library, subtitle); change(library, subtitle, "change");
    assert.equal((await read("?view=index")).localPending, true);
    expectFiles();
    assert.equal(match(await read(), codes[0]).copies[0].hasSidecar, false);
    expectFiles(subtitle);
    await writeFile(subtitle, "test");
    change(library, folder);
    assert.equal(match(await read(), codes[0]).copies[0].hasChineseSidecar, true);
    expectFiles(a, subtitle);
    assert.deepEqual(listings, []);
    await writeFile(marker, "in progress");
    change(inbox, sub, "change");
    change(inbox, marker);
    const partial = await read();
    assert.equal(match(partial, codes[2]).downloads, 0);
    assert.equal(match(partial, codes[3]).downloads, 1);
    expectFiles();
    assert.deepEqual(listings.splice(0), [sub, sub], "only the changed directory and its final markers are read");
    await unlink(marker);
    change(inbox, marker);
    assert.equal(match(await read(), codes[2]).downloads, 1);
    expectFiles();
    await writeFile(added, "test");
    change(inbox, added);
    assert.equal(match(await read(), codes[4]).downloads, 1);
    expectFiles(added);
    const disconnected = subscriptions.get(other);
    subscriptions.delete(other); disconnected.lost();
    await read(); expectFiles(b);
    change(library, null);
    await read(); expectFiles(a, subtitle);
    offlineRoot = other;
    db.exec("UPDATE works SET rating=4.0 WHERE id=2");
    const offlineLibrary = await read();
    assert.equal(offlineLibrary.libraryChecked, false);
    assert.equal(offlineLibrary.downloadsChecked, true);
    assert.equal(match(offlineLibrary, codes[1]).library, 0);
    assert.equal(match(offlineLibrary, codes[0]).library, 1);
    expectFiles();
    assert.equal((await read("?view=index")).localPending, undefined);
    offlineRoot = null;
    assert.equal((await read("?view=index")).localPending, true);
    assert.equal(match(await read(), codes[1]).library, 1);
    expectFiles(b);
    offlineRoot = inbox;
    const offlineInbox = await read();
    assert.equal(offlineInbox.libraryChecked, true);
    assert.equal(offlineInbox.downloadsChecked, false);
    assert.equal(match(offlineInbox, codes[2]).downloads, 0);
    expectFiles();
    offlineRoot = null;
    assert.equal((await read()).downloadsChecked, true);
    expectFiles(download, sibling, added);
    change(library, a);
    readHook = () => { throw Object.assign(new Error("busy"), { code: "EACCES" }); };
    assert.equal((await read()).libraryChecked, false);
    expectFiles(a);
    readHook = null;
    assert.equal((await read()).libraryChecked, true);
    expectFiles(a);
    const paused = Promise.withResolvers(), resume = Promise.withResolvers();
    change(library, a);
    readHook = async file => { if (file === a) { paused.resolve(); await resume.promise; } };
    const delta = read();
    await paused.promise;
    change(other, b);
    resume.resolve();
    assert.equal((await delta).availability.checkedFiles, 1);
    expectFiles(a);
    await read(); expectFiles(b);
    change(library, a);
    const arrived = Promise.withResolvers(), release = Promise.withResolvers();
    readHook = async file => { if (file === a) { arrived.resolve(); await release.promise; } };
    const inFlight = read("?view=details");
    await arrived.promise;
    const manual = read("?refresh=1");
    release.resolve();
    assert.equal((await inFlight).availability.checkedFiles, 1);
    assert.deepEqual((await manual).availability, { checkedFiles: 6, reusedFiles: 0, checkedDirectories: 2, reusedDirectories: 0 });
    expectFiles(a, a, b, subtitle, download, sibling, added);
    await unlink(b);
    assert.equal(match(await read(), codes[1]).library, 1, "simulate a missed notification");
    assert.equal(match(await read("?refresh=1"), codes[1]).library, 0, "manual refresh reconciles missed changes");
    expectFiles(a, b, subtitle, download, sibling, added);
    const alternate = path.join(folder, "FIX-101-alt.mp4");
    await writeFile(alternate, "larger");
    insert.run(alternate, "alt", 1, 1, "video", ".mp4");
    const copies = match(await read(), codes[0]).copies;
    assert.equal(copies.length, 2);
    expectFiles(alternate);
    change(library, a);
    assert.deepEqual(match(await read(), codes[0]).copies, copies, "a freshly checked copy must not move behind cached copies");
    expectFiles(a);
  } finally {
    Object.assign(io, { lstat, readdir, stat });
    runtime?.beginStop();
    await runtime?.stop();
    db.close();
    temp.cleanup();
  }
  assert.equal(subscriptions.size, 0, "shutdown releases all CLM listeners");
}

async function verifyReliableSeedCodes() {
  const temporary = createVerifiedTempDir("fanhao-clm-code-evidence-");
  const databaseFile = path.join(temporary.tempDir, "clm.sqlite");
  const badSeeds = [
    seed("c", "", true),
    { ...seed("d", "FROM-2023", true), title: "The End We Start From (2023) [4K]" },
    { ...seed("e", "EVILANGEL.19.11.20", true), title: "evilangel.19.11.20.fixture.4k.mp4" },
    { ...seed("f", "PACK-X024", true), title: "Catalog(MIDV) FHD Pack x24(22JUL24)@RUNBKK" }
  ];
  const goodSeeds = [seed("a", "NEWQ-734", true), seed("b", "FC2-PPV-1234567", true)];
  assert.equal(clmTitleMetadata("STARS 356【4K】").code, "STARS-356");
  assert.equal(clmTitleMetadata("011212_001.[4K]").code, "011212-001");
  assert.equal(clmTitleMetadata("STUDIO-2023 [4K]").code, "STUDIO-2023", "explicit code notation can contain a year-shaped number");
  try {
    const store = openClmCatalogStore(databaseFile);
    try {
      const result = store.recordSearch(exampleSearch, { resources: [...goodSeeds, ...badSeeds], complete: true });
      assert.equal(result.latestResourceCount, 2);
      assert.equal(result.totalStored, 2);
      assert.equal(result.totalStoredWorks, 2);
      assert.deepEqual(result.resources.map(({ code }) => code), ["NEWQ-734", "FC2-PPV-1234567"]);
    } finally { store.close(); }

    const db = new DatabaseSync(databaseFile);
    try {
      const legacy = db.prepare("INSERT INTO clm_seeds (code_key, data, updated_at) VALUES (?, ?, ?)");
      for (const entry of badSeeds) legacy.run(entry.code ? entry.code.replace(/[^a-z0-9]/ig, "").toLowerCase() : null,
        JSON.stringify(entry), "2026-12-08T00:00:00.000Z");
      db.exec("UPDATE clm_search_runs SET seed_count=6");
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM clm_seeds").get().count, 6);
    } finally { db.close(); }

    const legacy = openClmCatalogStore(databaseFile, { readOnly: true });
    try {
      assert.equal(legacy.readAll().totalStored, 2, "old unresolved and false codes are kept out of current inventory");
      assert.equal(legacy.readAll().totalStoredWorks, 2);
      assert.equal(legacy.readHistory()[0].seedCount, 6, "historical capture counts are preserved");
      assert.deepEqual(legacy.findByCode("FROM-2023"), []);
    } finally { legacy.close(); }
    assert.deepEqual(loadClmCatalogSnapshot(databaseFile).items.map(({ code }) => code), ["NEWQ-734", "FC2-PPV-1234567"]);
  } finally { temporary.cleanup(); }
}

async function verifyCaptureHistory() {
  const temporary = createVerifiedTempDir("fanhao-clm-capture-history-");
  const databaseFile = path.join(temporary.tempDir, "clm.sqlite");
  const url = new URL("/api/fanhao/clm/history", "http://127.0.0.1:29998");
  const runtime = createClmRuntime({ databaseFile,
    ltx: { requireLocalAdmin(req, response) {
      if (req.local) return true;
      response.status = 403;
      return false;
    } },
    sendJson(response, status, payload) { Object.assign(response, { status, payload }); }
  });
  async function read(local = true) {
    const response = { setHeader(name, value) { this[name] = value; } };
    assert.equal(await runtime.routeApi({ method: "GET", local }, response, url), true);
    return response;
  }
  try {
    const empty = await read();
    assert.equal(empty.status, 200);
    assert.equal(empty["Cache-Control"], "no-store");
    assert.deepEqual(empty.payload, { history: [] });
    assert.equal((await read(false)).status, 403);

    const store = openClmCatalogStore(databaseFile);
    try {
      const legacy = new URL(clmSearchUrl("例子 4K", { sort: "time" }));
      legacy.searchParams.set("private", "fixture-value");
      store.recordSearch(legacy.href, { resources: [seed("f", "FIX-101", true)], complete: true,
        pagesFetched: 23, reportedPages: 23, reportedTotal: 1 }, "2026-12-08T00:00:00Z");
      store.recordSearch(clmSearchUrl("历史  4k"), { resources: [], complete: true,
        pagesFetched: 1, reportedTotal: 0 }, "2026-12-07T00:00:00Z");
    } finally { store.close(); }
    const history = await read();
    assert.equal(history.status, 200);
    const [sorted, defaultSort] = history.payload.history;
    assert.equal(history.payload.history.length, 2);
    assert.deepEqual(sorted, { query: "例子 4K",
      input: "https://clm50.top/search?word=5L6L5a2QIDRL&p=1&sort=time",
      searchUrl: "https://clm50.top/search?word=5L6L5a2QIDRL&p=1&sort=time", fetchedAt: "2026-12-08T00:00:00.000Z",
      pagesFetched: 23, reportedPages: 23, reportedTotal: 1, seedCount: 1, complete: true });
    assert.equal(defaultSort.query, "历史  4k");
    assert.equal(defaultSort.input, "历史  4k", "a default site and sort can be reused as a readable keyword");
  } finally {
    await runtime.stop();
    temporary.cleanup();
  }
}

async function verifyReleaseSuffixes() {
  const temporary = createVerifiedTempDir("fanhao-clm-release-suffixes-");
  const databaseFile = path.join(temporary.tempDir, "clm.sqlite");
  const remoteMetadata = createJavdbPrefixMetadata({ databaseFile: path.join(temporary.tempDir, "metadata.sqlite") });
  const core = new DatabaseSync(":memory:");
  const folder = path.join(temporary.tempDir, "[A].library");
  const file = path.join(folder, "SSIS-304.mp4");
  const runtime = createClmRuntime({ databaseFile,
    ltx: { getDb: () => core, remoteMetadata, requireLocalAdmin: () => true, libraryRoots: [folder],
      incomingRoots: [], coverUrl: (url) => url, hasLibraryWork: (id) => id === "1",
      videoProbeService: { async probeCachedAsync() { return { width: 1920, height: 1080 }; } } },
    sendJson(response, status, payload) { Object.assign(response, { status, payload }); }
  });
  async function read(route) {
    const response = { setHeader() {} };
    assert.equal(await runtime.routeApi({ method: "GET" }, response, new URL(route, "http://localhost")), true);
    assert.equal(response.status, 200);
    return response.payload;
  }

  try {
    const variant = { ...seed("a", "START-399V", true), title: "START-399v.[4K]@FixtureA", releaseTag: "FixtureA" };
    const base = { ...seed("b", "START-399", true), title: "START-399.[4K]@FixtureB", releaseTag: "FixtureB" };
    const resources = [variant, base, seed("c", "SSIS-304C", false), seed("d", "FIX-101C", true),
      seed("e", "FIX-102V", true), seed("f", "FIX-103C", true), seed("0", "FIX-104X", true)];
    const archive = openClmCatalogStore(databaseFile);
    try { archive.recordSearch(exampleSearch, { resources, complete: true }); }
    finally { archive.close(); }

    const title = "START-399 from the catalog";
    const coverUrl = "https://c0.jdbstatic.com/fixture.jpg";
    const detailUrl = "https://javdb.com/v/fixture";
    await remoteMetadata.save("START", [{ code: "START-399", title, coverUrl, detailUrl }]);
    await remoteMetadata.save("FIX", [{ code: "FIX-101", title: "Base supplied by the remote catalog" },
      { code: "FIX-102V", title: "Suffixed number in the remote catalog" }]);
    core.exec(`CREATE TABLE works (id INTEGER PRIMARY KEY, code_search TEXT, title TEXT, release_date TEXT,
      rating REAL, rating_count INTEGER);
      INSERT INTO works (id, code_search, title) VALUES (1, 'ssis304', 'SSIS-304 from the library'),
        (2, 'fix101c', 'Suffixed number in the library'), (3, 'fix102', NULL), (4, 'fix104', NULL);
      CREATE TABLE local_works (id INTEGER PRIMARY KEY, local_path TEXT);
      CREATE TABLE local_files (file_path TEXT, file_id TEXT, size INTEGER, modified_at TEXT,
        work_id INTEGER, local_work_id INTEGER, file_type TEXT, ext TEXT);`);
    await mkdir(folder);
    await writeFile(file, Buffer.alloc(14));
    const info = await stat(file);
    core.prepare("INSERT INTO local_works VALUES (1, ?)").run(folder);
    core.prepare("INSERT INTO local_files VALUES (?, 'video-1', ?, ?, 1, 1, 'video', '.mp4')")
      .run(file, info.size, info.mtime.toISOString());

    const { items, clm } = await read("/api/fanhao/clm");
    const byCode = new Map(items.map((item) => [item.code, item]));
    assert.deepEqual([...byCode.keys()].sort(), ["FIX-101C", "FIX-102V", "FIX-103C", "FIX-104X", "SSIS-304", "START-399"]);
    assert.equal(clm.totalStored, resources.length);
    assert.equal(clm.totalStoredWorks, items.length);
    const start = byCode.get("START-399");
    assert.deepEqual({ title: start.title, coverUrl: start.coverUrl, detailUrl: start.detailUrl }, { title, coverUrl, detailUrl });
    assert.deepEqual(start.links.map(({ url, title, originalCode, releaseTag }) => ({ url, title, originalCode, releaseTag })), [
      { url: variant.magnet, title: variant.title, originalCode: variant.code, releaseTag: "FixtureA" },
      { url: base.magnet, title: base.title, originalCode: undefined, releaseTag: "FixtureB" }
    ]);
    const ssis = byCode.get("SSIS-304");
    assert.equal(ssis.libraryWorkId, "1");
    assert.equal(ssis.title, "SSIS-304 from the library");
    assert.equal(ssis.local.copies[0].size, 14);
    assert.equal(ssis.local.markedA, 1);
    assert.equal(ssis.local.copies[0].markedA, true);
    assert.equal(start.local.markedA, 0);
    const { copies: [copy] } = await read("/api/fanhao/clm/local-media?code=SSIS-304");
    assert.deepEqual([copy.size, copy.width, copy.height], [14, 1920, 1080]);
    assert.equal(copy.markedA, true);

    const raw = openClmCatalogStore(databaseFile, { readOnly: true });
    try {
      assert.deepEqual(raw.readAll().resources.map(({ code }) => code), resources.map(({ code }) => code));
      assert.equal(raw.readHistory()[0].seedCount, resources.length);
    } finally { raw.close(); }

    await remoteMetadata.save("START", [{ code: "START-399V", title: "Newly found separate catalog entry" }]);
    assert.ok((await read("/api/fanhao/clm")).items.some(({ code }) => code === "START-399V"));
  } finally {
    await runtime.stop();
    core.close();
    temporary.cleanup();
  }
}

async function verifyPersistentLocalMatching() {
  const temporary = createVerifiedTempDir("fanhao-clm-local-match-");
  const databaseFile = path.join(temporary.tempDir, "clm.sqlite");
  const corePath = path.join(temporary.tempDir, "core.sqlite");
  const library = path.join(temporary.tempDir, "library");
  const inbox = path.join(temporary.tempDir, "inbox");
  const codes = ["FIX-101", "FIX-102", "FIX-103", "FIX-104", "FIX-105"];
  const downloads = path.join(inbox, "album");
  const files = codes.map((code, index) => path.join([1, 3].includes(index) ? downloads : library, `${code}.mp4`));
  const dimensions = new Map();
  const probes = [];
  let db = new DatabaseSync(corePath);
  let application;

  async function setFile(index, size, width, height) {
    await writeFile(files[index], Buffer.alloc(size));
    dimensions.set(files[index], { width, height });
  }

  async function indexFile(index) {
    const info = await stat(files[index]);
    db.prepare("INSERT INTO local_files VALUES (?, ?, ?, ?, ?, ?, 'video', '.mp4')")
      .run(files[index], `video-${index}`, info.size, info.mtime.toISOString(), index + 1, index + 1);
  }

  function createApplication() {
    const persistentCache = createVideoProbeCacheService({ getDb: () => db });
    const videoProbeService = createVideoProbeService({
      directVideoExts: new Set([".mp4"]), ffprobePath: "fixture-ffprobe", hasNvenc: false, persistentCache,
      execFileFn: (_program, args, _options, callback) => {
        const file = args.at(-1);
        probes.push(file);
        const output = JSON.stringify({ streams: [{ codec_type: "video", ...dimensions.get(file) }] });
        queueMicrotask(() => callback(null, output));
      }
    });
    const runtime = createClmRuntime({ databaseFile,
      ltx: { getDb: () => db, getLibraryStamp: () => "fixture", requireLocalAdmin: () => true,
        libraryRoots: [library], incomingRoots: [inbox], coverUrl: () => "", videoProbeService },
      sendJson(response, status, payload) { Object.assign(response, { status, payload }); }
    });
    async function read(route) {
      const response = { setHeader() {} };
      assert.equal(await runtime.routeApi({ method: "GET" }, response, new URL(route, "http://localhost")), true);
      assert.equal(response.status, 200, route);
      return response.payload;
    }
    return {
      async readCopies() {
        const { items } = await read("/api/fanhao/clm");
        return new Map(items.map(({ code, local }) => [code, local.copies]));
      },
      readCatalog: (query = "") => read(`/api/fanhao/clm${query}`),
      readLocalMedia: (code) => read(`/api/fanhao/clm/local-media?code=${code}`),
      stop: () => Promise.all([runtime.stop(), videoProbeService.stop()])
    };
  }

  const sizes = (copies, index) => copies.get(codes[index]).map(({ source, width, height }) => [source, width, height]);
  try {
    await Promise.all([mkdir(library), mkdir(downloads, { recursive: true })]);
    const archive = openClmCatalogStore(databaseFile);
    try {
      archive.recordSearch(exampleSearch, { resources: codes.map((code, index) => seed(index.toString(16), code, true)),
        complete: true });
    } finally { archive.close(); }

    db.exec(`CREATE TABLE works (id INTEGER PRIMARY KEY, code_search TEXT, title TEXT, release_date TEXT,
      rating REAL, rating_count INTEGER);
      CREATE TABLE local_works (id INTEGER PRIMARY KEY, local_path TEXT);
      CREATE TABLE local_files (file_path TEXT, file_id TEXT, size INTEGER, modified_at TEXT,
        work_id INTEGER, local_work_id INTEGER, file_type TEXT, ext TEXT);`);
    const insertWork = db.prepare("INSERT INTO works (id, code_search) VALUES (?, ?)");
    codes.forEach((code, index) => insertWork.run(index + 1, code.toLowerCase().replace("-", "")));
    insertWork.run(6, "fix104");
    db.exec(`UPDATE works SET rating=4.83, rating_count=264 WHERE id=1;
      UPDATE works SET rating=3.7 WHERE id=2;
      UPDATE works SET rating=4.99, rating_count=800 WHERE id IN (4,6);
      UPDATE works SET rating=8.5, rating_count=7 WHERE id=5;`);
    await setFile(0, 10, 1920, 1080);
    await setFile(1, 10, 1920, 1080);
    await setFile(2, 10, 3840, 2160);
    await indexFile(0);
    await indexFile(2);

    application = createApplication();
    const { items } = await application.readCatalog();
    const ratings = new Map(items.map(({ code, rawScore, score, votes }) => [code, [rawScore, score, votes]]));
    assert.deepEqual(codes.map((code) => ratings.get(code)), [
      [4.83, 4.83, 264], [3.7, 3.7, 0], [null, null, 0], [null, null, 0], [null, null, 0]
    ], "CLM exposes native scores for exact unique matches, independent of vote count");
    assert.deepEqual(sizes(await application.readCopies(), 0), [["library", undefined, undefined]]);
    assert.deepEqual(probes, [], "opening a fresh catalog must never start FFprobe");
    for (const code of codes.slice(0, 3)) assert.equal((await application.readLocalMedia(code)).copies.length, 1);
    assert.deepEqual(probes, files.slice(0, 3));
    await application.stop();
    application = null;
    db.close();
    db = new DatabaseSync(corePath);

    application = createApplication();
    const reopened = await application.readCopies();
    assert.deepEqual(sizes(reopened, 0), [["library", 1920, 1080]], "indexed copy dimensions survive reopening SQLite");
    assert.deepEqual(sizes(reopened, 1), [["download", 1920, 1080]], "incoming file dimensions also survive reopening SQLite");
    assert.deepEqual(sizes(reopened, 2), [["library", 3840, 2160]]);
    assert.ok([...reopened.values()].flat().every((copy) => !("file" in copy) && !("path" in copy) && !("stat" in copy)));
    assert.deepEqual(probes, files.slice(0, 3));

    await setFile(0, 20, 3840, 2160);
    await unlink(files[2]);
    await setFile(3, 10, 1280, 720);
    await setFile(4, 10, 1920, 1080);
    await indexFile(4);
    const preview = await application.readCatalog("?view=index");
    const stored = new Map(preview.items.map(({ code, local }) => [code, local.copies]));
    assert.equal(preview.localPending, true);
    assert.deepEqual(sizes(stored, 0), [["library", 1920, 1080]], "the provisional 4K filter can use the indexed dimensions");
    assert.deepEqual(sizes(stored, 1), [], "download discovery is deferred");
    assert.deepEqual(sizes(stored, 2), [["library", 3840, 2160]], "the first response does not check the deleted copy");
    const verified = await application.readCatalog("?view=details");
    assert.equal(verified.snapshotVersion, preview.snapshotVersion);
    assert.equal(verified.details.find((entry) => entry.code === codes[2]).local, null);
    assert.equal(verified.details.find((entry) => entry.code === codes[0]).local.copies[0].width, undefined);
    assert.equal(verified.details.find((entry) => entry.code === codes[1]).local.downloads, 1);
    const warm = await application.readCatalog("?view=index");
    assert.equal(warm.localPending, undefined, "reopening returns the verified catalog in one response");
    assert.equal(warm.items.find((entry) => entry.code === codes[2]).local.library, 0);
    assert.equal(warm.items.find((entry) => entry.code === codes[1]).local.downloads, 1);
    assert.deepEqual(warm.availability, { checkedFiles: 0, reusedFiles: 5, checkedDirectories: 0, reusedDirectories: 2 });
    assert.equal(await application.readCatalog("?view=index"), warm, "reuse the encoded body on unchanged visits");
    async function waitForDownloadChange() {
      const deadline = Date.now() + 3000;
      while (!(await application.readCatalog("?view=index")).localPending) {
        if (Date.now() >= deadline) assert.fail("download notification timed out");
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return application.readCatalog("?view=details");
    }
    await writeFile(files[1] + ".aria2", "in progress");
    const marked = await waitForDownloadChange();
    assert.equal(marked.details.find(entry => entry.code === codes[1]).local, null);
    assert.equal(marked.availability.checkedFiles, 0, "writing a marker must not invalidate sibling videos");
    await unlink(files[1] + ".aria2");
    assert.equal((await waitForDownloadChange()).details.find(entry => entry.code === codes[1]).local.downloads, 1);
    await unlink(files[3]);
    const revisited = await waitForDownloadChange();
    assert.equal(revisited.details.find((entry) => entry.code === codes[3]).local, null, "a removed download is no longer matched");
    assert.deepEqual(revisited.availability, { checkedFiles: 0, reusedFiles: 4, checkedDirectories: 1, reusedDirectories: 1 });
    await setFile(3, 10, 1920, 1080);
    db.exec("UPDATE local_files SET size=size+1 WHERE file_id='video-4'");
    const edited = await application.readCatalog("?view=index");
    assert.notEqual(edited, preview);
    assert.equal(edited.items.find((entry) => entry.code === codes[4]).local.copies[0].size, 11);
    db.exec("UPDATE local_files SET size=size-1 WHERE file_id='video-4'");
    assert.equal((await application.readCatalog("?view=index&refresh=1")).localPending, undefined);
    assert.notEqual(await application.readCatalog("?view=index"), edited);
    const changed = await application.readCopies();
    assert.deepEqual(sizes(changed, 0), [["library", undefined, undefined]], "a replaced file must not inherit old dimensions");
    assert.deepEqual(sizes(changed, 1), sizes(reopened, 1));
    assert.deepEqual(sizes(changed, 2), [], "deleted copies no longer match even when their index row remains");
    assert.deepEqual(sizes(changed, 3), [["download", undefined, undefined]]);
    assert.deepEqual(sizes(changed, 4), [["library", undefined, undefined]]);
    assert.deepEqual(probes, files.slice(0, 3));

    assert.equal((await application.readLocalMedia(codes[0])).copies[0].width, 3840);
    assert.deepEqual(sizes(await application.readCopies(), 0), [["library", 3840, 2160]]);
    assert.deepEqual(probes, [...files.slice(0, 3), files[0]], "only the changed queried copy is re-probed");
  } finally {
    await application?.stop();
    db.close();
    temporary.cleanup();
  }
}
