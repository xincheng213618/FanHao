import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { createDiskUsageRoutes } from "../src/modules/fanhao/server/disk-usage/routes.js";
import { createDiskUsageStore } from "../src/modules/fanhao/server/disk-usage/store.js";
import { createFileServer } from "../src/platform/server/file-server.js";
import { notFound, sendJson } from "../src/platform/server/responses.js";
import { createStaticFileServer } from "../src/platform/server/static-files.js";
import { createVideoProbeService } from "../src/platform/server/video-probe-service.js";

const fixture = createFixture();
let store;
try {
  const driveId = path.parse(fixture.root).root.slice(0, 1).toUpperCase();
  const outputPath = path.join(fixture.cacheDir, `${driveId.toLowerCase()}-fixture.sqlite`);
  const result = await scanFixture(fixture.root, outputPath, fixture.allowedLinkedRoots);
  assert.equal(result.files, 6);
  assert.equal(result.directories, 4);
  assert.equal(result.bytes, 460);
  await assert.rejects(
    scanFixture(path.join(fixture.baseDir, "unavailable-root"), path.join(fixture.cacheDir, "unavailable.sqlite")),
    /磁盘根目录.*不可访问/,
    "a worker must reject a vanished root instead of reporting a successful empty snapshot"
  );

  const database = new DatabaseSync(outputPath, { readOnly: true });
  try {
    const rootRow = database.prepare("SELECT * FROM nodes WHERE path = ?").get(fixture.root);
    assert.equal(rootRow.size_bytes, 460);
    assert.equal(rootRow.file_count, 6);
    assert.equal(rootRow.directory_count, 4);
  } finally {
    database.close();
  }

  fs.writeFileSync(path.join(fixture.cacheDir, `${driveId.toLowerCase()}.json`), JSON.stringify({
    bytes: result.bytes,
    completedAt: result.completedAt,
    databaseFile: path.basename(outputPath),
    directories: result.directories,
    driveId,
    errors: result.errors,
    files: result.files,
    linkedRoots: fixture.allowedLinkedRoots,
    nodes: result.nodes,
    root: fixture.root,
    scanId: "fixture",
    schemaVersion: 1,
    skipped: result.skipped,
    startedAt: result.startedAt
  }), "utf8");

  const storeOptions = {
    cacheDir: fixture.cacheDir,
    excludedNames: ["$RECYCLE.BIN"],
    statCapacity: async () => ({ bsize: 4096n, blocks: 100n, bavail: 25n }),
    statScanRoot: () => fs.promises.stat(fixture.root, { bigint: true }),
    sources: [{ path: fixture.root, label: "测试资料" }, { path: fixture.allowedLinkedRoots[0], label: "链接资料" }]
  };
  await verifyConfiguredLinkDiscovery(storeOptions, fixture.allowedLinkedRoots[0]);
  await verifyScanPublication(storeOptions, driveId, fixture, outputPath);
  store = createDiskUsageStore(storeOptions);
  store.start();
  const summary = await store.summary();
  assert.equal(summary.cacheOnly, true);
  assert.equal(summary.drives.length, 1);
  assert.equal(summary.drives[0].cache.scanId, "fixture");
  assert.equal(summary.drives[0].cacheNeedsRefresh, false);
  assert.deepEqual(summary.drives[0].monitoredLinks, fixture.allowedLinkedRoots);
  assert.equal(summary.drives[0].task, null, "opening the store must not start a scan");

  const tree = store.tree(driveId, fixture.root, 100, 7);
  assert.equal(tree.node.size, 460);
  assert.deepEqual(tree.children.map((item) => item.name), ["Videos", "Linked", "Images", "readme.txt"]);
  assert.deepEqual(tree.children[0].treemapChildren.map((item) => item.name), ["large.mp4", "small.mp4", "Series"]);
  assert.deepEqual(tree.children[0].treemapChildren[2].treemapChildren.map((item) => item.name), ["episode.mp4"]);
  assert.deepEqual(tree.children[1].treemapChildren.map((item) => item.name), ["linked.mp4"]);
  const nested = store.tree(driveId, path.join(fixture.root, "Videos"), 100);
  assert.deepEqual(nested.children.map((item) => item.name), ["large.mp4", "small.mp4", "Series"]);
  verifyCacheQueryPlans(store, driveId, outputPath, fixture);
  assert.throws(() => store.cachedNode(driveId, "Z:\\outside.txt"), /不在所选监控磁盘|未知的监控磁盘/);
  await verifyVideoReads(store, driveId, fixture.root);
  await verifyDirectMedia(store, driveId, fixture.root);
  await store.stop();
  await verifyPointReader(storeOptions, driveId, outputPath);
  await verifyCapacityReads(fixture.cacheDir);
  await verifyRootChecks(path.join(fixture.baseDir, "drive-check-cache"));
  await verifyTreeRemainder(storeOptions, driveId, fixture.baseDir);

  const staticServer = createStaticFileServer({
    publicDir: path.resolve("public"),
    mimeTypes: { ".html": "text/html" },
    normalizeExt: (value) => path.extname(value).toLowerCase(),
    notFound: () => {}
  });
  assert.equal(staticServer.publicFilePath("/disk-usage"), path.resolve("public/modules/fanhao/disk-usage/index.html"));
  console.log("disk-usage: ok");
} finally {
  try { await store?.stop(); }
  finally { fixture.cleanup(); }
}

async function verifyCapacityReads(cacheDir) {
  // Synthetic drive roots are used only as catalogue keys. The stat adapter
  // below controls completion without querying a real drive.
  const roots = ["X:\\", "Y:\\", "Z:\\"];
  const started = [], pending = new Map();
  const store = createDiskUsageStore({
    cacheDir,
    sources: roots.map(root => ({ path: root })),
    capacityTimeoutMs: 80,
    statCapacity(root) {
      started.push(root);
      assert(!pending.has(root), "one physical stat per drive");
      const pendingRead = Promise.withResolvers();
      pending.set(root, pendingRead);
      return pendingRead.promise.finally(() => pending.delete(root));
    }
  });
  const routes = createDiskUsageRoutes({ store, sendJson(res, status, payload) { Object.assign(res, { status, payload }); } });
  const get = async (endpoint) => {
    const res = {};
    assert.equal(await routes.routeApi({ method: "GET" }, res, new URL(`http://fixture/api/disk-usage/${endpoint}`)), true);
    assert.equal(res.status, 200);
    return res.payload;
  };
  const stat = { bsize: 4096n, blocks: 100n, bavail: 25n };
  const nextTurn = () => new Promise(resolve => setImmediate(resolve));
  const available = summary => summary.drives.map(drive => drive.capacity.available);
  try {
    let returned = false;
    const first = get("summary").then(value => { returned = true; return value; });
    const second = get("summary");
    assert.deepEqual(started, roots.slice(0, 2));
    assert.deepEqual(await get("status"), { active: null, tasks: [] });
    assert.equal(returned, false, "unrelated API must respond while capacity checks are pending");
    assert.deepEqual(available(await first), [false, false, false]);
    assert.deepEqual(available(await second), [false, false, false]);
    assert.deepEqual(started, roots.slice(0, 2), "the timed-out queued drive must not start");
    assert.deepEqual(available(await get("summary")), [false, false, false]);
    assert.deepEqual(started, roots.slice(0, 2), "timeouts cannot free physical slots or duplicate held reads");

    pending.get(roots[0]).resolve(stat);
    await nextTurn();
    const recovered = get("summary");
    pending.get(roots[0]).resolve(stat);
    await nextTurn();
    assert.deepEqual(started, [roots[0], roots[1], roots[0], roots[2]]);
    pending.get(roots[2]).reject(new Error("fixture drive unreachable"));
    const summary = await recovered;
    assert.deepEqual(available(summary), [true, false, false]);
    assert.deepEqual(summary.drives[0].capacity, { available: true, free: 102400, total: 409600, used: 307200 });

    const interrupted = get("summary");
    await store.stop();
    assert.deepEqual(available(await interrupted), [false, false, false]);
    assert.equal(pending.size, 2, "shutdown releases callers while the OS retains its bounded slots");
    store.start();
    const afterRestart = get("summary");
    assert.equal(pending.has(roots[2]), false, "restart cannot replace a physically held capacity check");
    pending.get(roots[1]).resolve(stat);
    await nextTurn();
    pending.get(roots[2]).resolve(stat);
    assert.deepEqual(available(await afterRestart), [false, false, true]);
  } finally {
    for (const request of pending.values()) request.resolve(stat);
    await store.stop();
  }
}

async function verifyRootChecks(cacheDir) {
  let pending, probes = 0;
  const workers = [];
  const stat = { dev: 41n, ino: 78n, isDirectory: () => true };
  const store = createDiskUsageStore({
    cacheDir,
    sources: [{ path: "X:\\" }],
    rootCheckTimeoutMs: 80,
    statScanRoot(root) {
      assert.equal(root, "X:\\");
      probes++;
      pending = Promise.withResolvers();
      return pending.promise;
    },
    createWorker(_file, { workerData }) {
      workers.push(workerData);
      return Object.assign(new EventEmitter(), { terminate: async () => 0 });
    }
  });
  const routes = createDiskUsageRoutes({
    store, readJsonBody: async () => ({ driveId: "X" }),
    sendJson(res, status, payload) { Object.assign(res, { status, payload }); }
  });
  const request = async (endpoint = "refresh", method = "POST") => {
    const res = {};
    assert.equal(await routes.routeApi({ method }, res, new URL(`http://fixture/api/disk-usage/${endpoint}`)), true);
    return res;
  };
  const nextTurn = () => new Promise(resolve => setImmediate(resolve));
  try {
    store.start();
    let returned = false;
    const first = request().then(result => { returned = true; return result; });
    await nextTurn();
    assert.equal(probes, 1);
    assert.equal((await request("status", "GET")).status, 200);
    assert.equal(returned, false, "a held disk preflight must yield to other requests");
    assert.equal((await request()).status, 409, "duplicate refresh shares a single admission slot");
    const timeout = await first;
    assert.equal(timeout.status, 503);
    assert.match(timeout.payload.error, /超时/);
    assert.equal((await request()).status, 503);
    assert.equal(probes, 1, "a timed-out filesystem read still owns its physical slot");
    pending.resolve(stat);
    await nextTurn();
    assert.equal(workers.length, 0, "a late successful disk check must not start a scan");

    const retiring = request();
    await nextTurn();
    assert.equal(probes, 2);
    await store.stop();
    assert.equal((await retiring).status, 503);
    store.start();
    assert.equal((await request()).status, 503, "restart cannot duplicate the held read");
    pending.resolve(stat);
    await nextTurn();
    assert.equal(workers.length, 0);

    const canceledBeforeStat = assert.rejects(store.refresh("X"), { statusCode: 503 });
    store.beginStop();
    await canceledBeforeStat;
    store.start();
    assert.equal(probes, 2, "a retired preflight cannot start after the stop fence");

    const unavailable = request();
    await nextTurn();
    pending.reject(Object.assign(new Error("fixture disk missing"), { code: "ENOENT" }));
    assert.equal((await unavailable).status, 404);

    const ready = request();
    await nextTurn();
    pending.resolve(stat);
    assert.equal((await ready).status, 202);
    assert.equal(workers.length, 1);
    assert.deepEqual(workers[0].rootIdentity, { dev: stat.dev, ino: stat.ino });
    assert.equal((await request()).status, 409, "an active Worker keeps the scan slot");
  } finally {
    pending?.resolve(stat);
    await store.stop();
  }
}

async function verifyTreeRemainder(options, driveId, baseDir) {
  const root = path.join(baseDir, "large-tree");
  const folder = path.join(root, "folder");
  const cacheDir = path.join(baseDir, "large-tree-cache");
  const write = (parent, count, size) => {
    fs.mkdirSync(parent, { recursive: true });
    for (let i = 0; i < count; i++) fs.writeFileSync(path.join(parent, `item-${i}`), Buffer.alloc(size));
  };
  write(path.join(folder, "visible"), 20, 10);
  write(folder, 319, 10);
  write(path.join(folder, "hidden"), 3, 1);
  fs.writeFileSync(path.join(folder, "small"), Buffer.alloc(2));
  fs.writeFileSync(path.join(folder, "tiny"), Buffer.alloc(1));
  const prefix = driveId.toLowerCase();
  const databaseFile = `${prefix}-fixture.sqlite`;
  const result = await scanFixture(root, path.join(cacheDir, databaseFile));
  fs.writeFileSync(path.join(cacheDir, prefix + ".json"), JSON.stringify({ ...result, databaseFile }));
  const store = createDiskUsageStore({ ...options, cacheDir, sources: [root] });
  try {
    store.start();
    const group = store.tree(driveId, root, 10, 4).children[0];
    const rest = group.treemapChildren.at(-1);
    assert.equal(rest.aggregate, true);
    assert.equal(rest.aggregateCount, 3, "only the three omitted direct children belong in the aggregate");
    assert.deepEqual([rest.size, rest.fileCount, rest.directoryCount], [6, 5, 1]);
    assert.equal(group.treemapChildren.reduce((sum, child) => sum + child.size, 0), group.size);
    const limited = store.tree(driveId, folder, 1);
    assert.equal(limited.hiddenCount, 322, "one extra row only proves truncation, not the size of the remainder");
    assert.equal(limited.children.length, 1);
    assert.equal(limited.treemapRemainder.size, group.size - limited.children[0].size);
    assert.equal(limited.treemapRemainder.aggregateCount, limited.hiddenCount);
    const complete = store.tree(driveId, folder, 323);
    assert.equal(complete.hiddenCount, 0);
    assert.equal(complete.treemapRemainder, undefined);
    const routes = createDiskUsageRoutes({ store, sendJson(res, status, body) { Object.assign(res, { status, body }); } });
    async function readPage(offset, scanId = "fixture") {
      const query = new URLSearchParams({ drive: driveId, path: folder, offset, limit: 80, scanId });
      const response = {};
      await routes.routeApi({ method: "GET" }, response, new URL(`http://fixture/api/disk-usage/tree?${query}`));
      return response;
    }
    const paths = [];
    for (const offset of [0, 80, 160, 240, 320, 400]) {
      const { status, body } = await readPage(offset);
      assert.equal(status, 200);
      assert.equal(body.offset, offset);
      assert.equal(body.childCount, 323, "the total includes only immediate children, even past the end");
      assert.equal(body.hiddenCount, Math.max(0, 323 - offset - 80));
      if (offset) assert.equal(body.treemapRemainder, undefined, "a continuation is not a standalone map");
      paths.push(...body.children.map(item => item.path));
    }
    assert.deepEqual(paths, complete.children.map(item => item.path), "ties must not repeat or skip entries across pages");
    const stale = await readPage(80, "another-scan");
    assert.equal(stale.status, 409);
    assert.equal(stale.body.children, undefined);
  } finally {
    await store.stop();
  }
}

function verifyCacheQueryPlans(store, driveId, snapshotPath, fixture) {
  const prepare = DatabaseSync.prototype.prepare;
  let searchSql, treeSql;
  try {
    DatabaseSync.prototype.prepare = function (sql, ...args) {
      if (sql.includes("WHERE name LIKE")) searchSql = sql;
      if (sql.includes("WHERE parent_path = ?") && sql.includes("ORDER BY")) treeSql = sql;
      return prepare.call(this, sql, ...args);
    };
    store.tree(driveId, fixture.root, 2);
    const search = store.search(driveId, "large", 20);
    assert.deepEqual(search.items.map(({ name, size }) => [name, size]), [["large.mp4", 200]]);
  } finally {
    DatabaseSync.prototype.prepare = prepare;
  }

  const comparePath = path.join(fixture.baseDir, "search-comparison.sqlite");
  fs.copyFileSync(snapshotPath, comparePath);
  const db = new DatabaseSync(comparePath);
  try {
    const insert = db.prepare(`INSERT INTO nodes VALUES (?, 'Fixture', ?, 0, ?, 1, '.txt', 1, 0, 0, 1)`);
    insert.run("Fixture/a/movie_%X.txt", "movie_%X.txt", 500);
    insert.run("Fixture/b/Movie_%x.txt", "Movie_%x.txt", 500);
    insert.run("Fixture/c/MovieTx.txt", "MovieTx.txt", 500);
    insert.run("Fixture/d/Movie_%x.txt", "Movie_%x.txt", 20);
    db.prepare("INSERT INTO nodes VALUES (?, 'Fixture', ?, 1, ?, 1, '', 0, 0, 0, 1)").run("Fixture/Z", "Z", 500);
    const treePlan = db.prepare(`EXPLAIN QUERY PLAN ${treeSql}`).all("Fixture", 4, 0).map(row => row.detail);
    assert(treePlan.some(step => step.includes("nodes_parent_size_idx")));
    assert(!treePlan.some(step => step.includes("TEMP B-TREE")), "equal sizes should stream directories and files in display order");
    const first = db.prepare(treeSql).all("Fixture", 4, 0);
    assert.deepEqual(first.map(row => row.name), ["Z", "movie_%X.txt", "Movie_%x.txt", "MovieTx.txt"]);
    db.exec(`DROP INDEX nodes_parent_size_idx;
      CREATE INDEX nodes_parent_size_idx ON nodes(parent_path COLLATE NOCASE, size_bytes DESC, name COLLATE NOCASE);`);
    assert.deepEqual(db.prepare(treeSql).all("Fixture", 4, 0), first, "pre-existing caches must keep the same directory and file order");
    assert.deepEqual(db.prepare(treeSql).all("Fixture", 2, 2), first.slice(2), "existing snapshots also support continuation");
    const indexedPlan = db.prepare(`EXPLAIN QUERY PLAN ${searchSql}`).all("%movie%", 2).map(row => row.detail);
    assert(indexedPlan.some(step => /USING COVERING INDEX nodes_search_order_idx/.test(step)), "new snapshots must find sorted candidate IDs using the covering search index");
    assert(indexedPlan.some(step => /SEARCH nodes USING INTEGER PRIMARY KEY/.test(step)), "only winning IDs may materialize complete rows");
    const queryInputs = [["%movie%", 2], ["%movie%", 80], ["%movie\\_\\%%", 20], ["%missing%", 80]];
    const current = db.prepare(searchSql);
    const indexedResults = queryInputs.map(input => current.all(...input));

    db.exec("DROP INDEX nodes_search_order_idx; CREATE INDEX nodes_name_idx ON nodes(name COLLATE NOCASE); ANALYZE");
    const previous = db.prepare(`SELECT * FROM nodes WHERE name LIKE ? ESCAPE '\\'
      ORDER BY size_bytes DESC, name COLLATE NOCASE LIMIT ?`);
    const legacyRead = db.prepare(searchSql);
    for (const [index, input] of queryInputs.entries()) {
      const expected = previous.all(...input);
      assert.deepEqual(indexedResults[index], expected, "the new index must retain ordering, ties and literal wildcards");
      assert.deepEqual(legacyRead.all(...input), expected, "an existing cache must retain the same search results");
    }
  } finally {
    db.close();
  }
}

async function verifyConfiguredLinkDiscovery(options, linkPath) {
  const stat = fs.statSync;
  let followedLink = false;
  let store;
  fs.statSync = (file, ...args) => {
    if (file === linkPath) {
      followedLink = true;
      throw Object.assign(new Error("fixture link target offline at startup"), { code: "EIO" });
    }
    return stat(file, ...args);
  };
  try {
    store = createDiskUsageStore({ ...options, statCapacity: async () => null });
  } finally {
    fs.statSync = stat;
  }
  const { drives } = await store.summary();
  assert.equal(followedLink, false, "store construction must not access the remote target");
  assert.deepEqual(drives[0].monitoredLinks, [linkPath]);
  await store.stop();
}

async function verifyScanPublication(options, driveId, fixture, snapshotPath) {
  const cacheDir = path.join(fixture.baseDir, "publication-cache");
  fs.mkdirSync(cacheDir);
  const driveName = driveId.toLowerCase();
  const manifestPath = path.join(cacheDir, `${driveName}.json`);
  const priorManifest = fs.readFileSync(path.join(options.cacheDir, `${driveName}.json`), "utf8");
  fs.copyFileSync(snapshotPath, path.join(cacheDir, path.basename(snapshotPath)));
  fs.writeFileSync(manifestPath, priorManifest);
  const staleManifest = `${manifestPath}.1720000000000-fixture.tmp`;
  const unrelated = `${manifestPath}.notes.tmp`;
  fs.writeFileSync(staleManifest, "{");
  fs.writeFileSync(unrelated, "fixture");

  const rootStat = fs.statSync(fixture.root, { bigint: true });
  const rootIdentity = { dev: rootStat.dev, ino: rootStat.ino };
  const cleanupCallbacks = [];
  const originalSchedule = globalThis.setTimeout;
  const originalWrite = fs.writeFileSync;
  let mode = "detached";
  let pending;
  const store = createDiskUsageStore({
    ...options,
    cacheDir,
    createWorker(file, { workerData }) {
      assert(workerData.outputPath.startsWith(`${cacheDir}${path.sep}`));
      assert.equal(typeof workerData.rootIdentity.ino, "bigint");
      if (mode === "missing-output") {
        return new Worker(`const { parentPort, workerData } = require("node:worker_threads");
          parentPort.postMessage({ type: "complete", result: workerData });`, { eval: true, workerData });
      }
      if (mode === "silent") {
        const worker = new Worker(`require("node:worker_threads").parentPort.once("message", () => {});`, { eval: true });
        fs.writeFileSync(workerData.outputPath, "active scan");
        pending = { worker, outputPath: workerData.outputPath };
        return worker;
      }
      const root = mode === "detached" ? path.join(fixture.baseDir, "unavailable-root")
        : mode === "replaced" ? fixture.baseDir : fixture.root;
      if (["unreadable-link", "missing-link-entry", "disconnected-link-child", "missing-link-child"].includes(mode)) {
        return new Worker(`const fs = require("node:fs");
          const path = require("node:path");
          const { workerData } = require("node:worker_threads");
          const [link] = workerData.allowedLinkedRoots;
          const read = fs.readdirSync;
          const stat = fs.statSync;
          fs.readdirSync = (directory, ...args) => {
            if (directory === link && workerData.mode === "unreadable-link") {
              throw Object.assign(new Error("fixture link disconnected"), { code: "EIO" });
            }
            const entries = read(directory, ...args);
            return directory === workerData.root && workerData.mode === "missing-link-entry"
              ? entries.filter((entry) => entry.name !== path.basename(link))
              : entries;
          };
          fs.statSync = (file, ...args) => {
            if (file === path.join(link, "linked.mp4") && workerData.mode.endsWith("link-child")) {
              const code = workerData.mode === "missing-link-child" ? "ENOENT" : "EIO";
              throw Object.assign(new Error("fixture link disconnected while reading entries"), { code });
            }
            return stat(file, ...args);
          };
          void import(workerData.workerUrl);`, {
          eval: true, workerData: { ...workerData, mode, root, rootIdentity, workerUrl: file.href }
        });
      }
      if (mode === "unreadable-after-scan" || mode === "unreadable-link-after-scan") {
        return new Worker(`const fs = require("node:fs");
          const { workerData } = require("node:worker_threads");
          const open = fs.opendirSync;
          fs.opendirSync = (directory, ...args) => {
            if (directory === workerData.unreadableRoot && fs.existsSync(workerData.outputPath)) {
              throw Object.assign(new Error("fixture disconnected after scan"), { code: "EIO" });
            }
            return open(directory, ...args);
          };
          void import(workerData.workerUrl);`, {
          eval: true,
          workerData: { ...workerData, root, rootIdentity, workerUrl: file.href,
            unreadableRoot: mode === "unreadable-link-after-scan" ? workerData.allowedLinkedRoots[0] : root }
        });
      }
      return new Worker(file, { workerData: { ...workerData, root, rootIdentity } });
    }
  });
  globalThis.setTimeout = function(callback, delay, ...args) {
    if (delay !== 3000) return originalSchedule(callback, delay, ...args);
    cleanupCallbacks.push(callback);
    return { unref() {} };
  };
  try {
    store.start();
    assert.equal(fs.existsSync(staleManifest), false, "startup removes interrupted manifest staging files");
    assert.equal(fs.readFileSync(unrelated, "utf8"), "fixture");

    async function checkFailedRefresh(error) {
      const scan = await store.refresh(driveId);
      const task = await waitForScan(store, scan);
      assert.equal(task.state, "failed");
      assert.match(task.error, error);
      assert.equal(fs.readFileSync(manifestPath, "utf8"), priorManifest, "a failed refresh must preserve the selected cache manifest");
      assert.equal(store.tree(driveId, fixture.root).cache.scanId, "fixture");
      assert.equal(store.cachedNode(driveId, path.join(fixture.allowedLinkedRoots[0], "linked.mp4")).node.size, 60);
      assert.equal(fs.existsSync(path.join(cacheDir, `${driveName}-${scan.scanId}.sqlite`)), false);
      assert.equal(fs.existsSync(`${manifestPath}.${scan.scanId}.tmp`), false);
    }

    await checkFailedRefresh(/磁盘根目录.*不可访问/);
    mode = "replaced";
    await checkFailedRefresh(/磁盘根目录.*发生变化/);
    mode = "unreadable-after-scan";
    await checkFailedRefresh(/磁盘根目录.*不可访问/);
    mode = "unreadable-link";
    await checkFailedRefresh(/链接目录.*不可访问/);
    mode = "missing-link-entry";
    await checkFailedRefresh(/链接目录.*未扫描/);
    mode = "disconnected-link-child";
    await checkFailedRefresh(/链接目录.*不可访问/);
    mode = "missing-link-child";
    await checkFailedRefresh(/链接目录.*不可访问/);
    mode = "unreadable-link-after-scan";
    await checkFailedRefresh(/链接目录.*不可访问/);
    mode = "missing-output";
    await checkFailedRefresh(/扫描结果文件不可用/);

    mode = "readable";
    fs.writeFileSync = function(file, content, writeOptions) {
      if (typeof file === "string" && (file === manifestPath || file.startsWith(`${manifestPath}.`))) {
        originalWrite.call(this, file, "{", writeOptions);
        throw Object.assign(new Error("fixture manifest storage full"), { code: "ENOSPC" });
      }
      return originalWrite.call(this, file, content, writeOptions);
    };
    try { await checkFailedRefresh(/fixture manifest storage full/); }
    finally { fs.writeFileSync = originalWrite; }

    const completed = await store.refresh(driveId);
    const completedTask = await waitForScan(store, completed);
    assert.equal(completedTask.state, "complete");
    assert.equal(store.tree(driveId, fixture.root).cache.scanId, completed.scanId);
    assert.equal(store.tree(driveId, fixture.root).node.size, 460);
    assert.equal(cleanupCallbacks.length, 1);

    mode = "silent";
    const interrupted = await store.refresh(driveId);
    assert.equal(store.status().active.scanId, interrupted.scanId);
    cleanupCallbacks.shift()();
    assert.equal(fs.existsSync(pending.outputPath), true, "earlier cleanup cannot remove the active scan output");
    pending.worker.postMessage("exit without result");
    const interruptedTask = await waitForScan(store, interrupted);
    assert.equal(interruptedTask.state, "failed");
    assert.match(interruptedTask.error, /退出前没有返回结果/);
    assert.equal(store.status().active, null);
    assert.equal(fs.existsSync(pending.outputPath), false);
    assert.equal(store.tree(driveId, fixture.root).cache.scanId, completed.scanId);

    mode = "readable";
    const retiring = await store.refresh(driveId);
    assert.equal((await waitForScan(store, retiring)).state, "complete");
    await store.stop();
    await verifyScanShutdown({ ...options, cacheDir }, driveId, snapshotPath, cleanupCallbacks.shift());
  } finally {
    fs.writeFileSync = originalWrite;
    globalThis.setTimeout = originalSchedule;
    await store.stop();
  }
}

async function verifyScanShutdown(options, driveId, snapshotPath, retiredCleanup) {
  const manifestPath = path.join(options.cacheDir, `${driveId.toLowerCase()}.json`);
  const priorManifest = fs.readFileSync(manifestPath, "utf8");
  const termination = Promise.withResolvers();
  let pending, reentrantStop, terminations = 0;
  const store = createDiskUsageStore({
    ...options,
    createWorker(_file, { workerData: { outputPath, scanId } }) {
      assert.equal(path.dirname(outputPath), options.cacheDir);
      fs.copyFileSync(snapshotPath, outputPath);
      const worker = new EventEmitter();
      worker.terminate = () => {
        if (++terminations === 1) return Promise.reject(new Error("termination interrupted"));
        if (terminations === 2) reentrantStop = store.stop();
        return termination.promise;
      };
      pending = { worker, outputPath, complete: { type: "complete", result: { outputPath, scanId, files: 6 } } };
      return worker;
    }
  });
  try {
    store.start();
    const scan = await store.refresh(driveId);
    const { worker, outputPath, complete } = pending;
    retiredCleanup();
    assert(fs.existsSync(outputPath), "the previous store's cleanup cannot remove a new store's active output");

    store.beginStop();
    worker.emit("message", { type: "progress", progress: { files: 10 } });
    worker.emit("message", complete);
    assert.deepEqual(store.status().tasks[0], scan, "shutdown must immediately fence queued messages");
    assert.throws(() => store.start(), { statusCode: 503 });
    await assert.rejects(store.stop(), /termination interrupted/);
    assert.equal(terminations, 1);
    assert(fs.existsSync(outputPath), "failed termination cannot release a worker's output");
    assert.throws(() => store.start(), { statusCode: 503 });
    const first = store.stop();
    let settled = false;
    const second = store.stop().then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(terminations, 2, "retry once even when termination re-enters stop");
    assert.equal(reentrantStop, first);
    assert.equal(settled, false, "concurrent stops must wait for the same termination");
    assert.throws(() => store.start(), { statusCode: 503 });
    await assert.rejects(store.refresh(driveId), { statusCode: 503 });
    worker.emit("message", complete);
    worker.emit("message", { type: "failed", error: "late failure" });
    worker.emit("error", new Error("late error"));
    worker.emit("exit", 1);
    assert(fs.existsSync(outputPath), "a terminating worker still owns its output");
    assert.equal(fs.readFileSync(manifestPath, "utf8"), priorManifest);
    termination.resolve(1);
    await Promise.all([first, second]);
    assert.equal(store.status().active, null);
    assert.equal(store.status().tasks[0].state, "failed");
    assert.match(store.status().tasks[0].error, /停止/);
    assert.equal(fs.existsSync(outputPath), false);
    assert.equal(fs.readFileSync(manifestPath, "utf8"), priorManifest);

    store.start();
    const next = await store.refresh(driveId);
    worker.emit("message", complete);
    pending.worker.emit("message", pending.complete);
    pending.worker.emit("message", { type: "progress", progress: { files: 99 } });
    assert.equal(store.status().tasks[0].progress.files, 6, "completed scans cannot be changed by late progress");
    assert.equal(JSON.parse(fs.readFileSync(manifestPath, "utf8")).scanId, next.scanId);
  } finally {
    termination.resolve(1);
    await store.stop();
  }
}

async function waitForScan(store, scan) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const task = store.status().tasks.find(entry => entry.scanId === scan.scanId);
    if (task && ["complete", "failed"].includes(task.state)) return task;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`scan ${scan.scanId} did not reach a terminal state`);
}

async function verifyVideoReads(store, driveId, root) {
  const videoPath = path.join(root, "Videos", "small.mp4");
  const videoExtensions = new Set([".mp4"]);
  let heldStat, indexedLibrary, syncStats = 0, probes = 0;
  const videoProbeService = createVideoProbeService({
    ffprobePath: "fixture-only", hasNvenc: false, directVideoExts: videoExtensions, probeWaitMs: 0,
    statFile(filePath) {
      assert.equal(filePath, videoPath);
      if (!heldStat) return fs.promises.stat(filePath);
      heldStat.started.resolve();
      return heldStat.result.promise;
    },
    execFileFn(_exe, args, _options, callback) {
      assert.equal(args.at(-1), videoPath);
      probes++;
      queueMicrotask(() => callback(null, '{"streams":[{"codec_type":"video","codec_name":"h264"}]}'));
    }
  });
  const routes = createDiskUsageRoutes({
    store, videoProbeService, videoExtensions, normalizeExt: path.extname,
    getLibrary: () => indexedLibrary,
    safeStat(filePath) { syncStats++; return fs.statSync(filePath); },
    sendJson(res, status, payload) { res.json = { status, payload }; }
  });
  function get(route = "playinfo", requestedPath = videoPath, options = {}) {
    const req = Object.assign(new EventEmitter(), { method: "GET" });
    const res = Object.assign(new EventEmitter(), {
      writeHead(status, headers) { this.json = { status, headers }; },
      end() { this.writableEnded = true; }
    });
    const params = new URLSearchParams({ drive: driveId, path: requestedPath, ...options });
    const done = routes.routeApi(req, res, new URL(`http://fixture/api/disk-usage/${route}?${params}`)).then(handled => {
      assert.equal(handled, true);
      assert.equal(req.listenerCount("aborted"), 0);
      assert.equal(res.listenerCount("close"), 0);
      return res.json;
    });
    return { req, res, done };
  }
  const invalid = { status: 400, payload: { error: "该缓存项目不是可播放的视频" } };
  try {
    const mediaUrl = `/api/disk-usage/media?${new URLSearchParams({ drive: driveId, path: videoPath })}`;
    assert.deepEqual(await get().done, { status: 200, payload: {
      mode: "direct", label: "原生直连", streamUrl: mediaUrl, fallbackStreamUrl: `${mediaUrl}&mode=transcode&audio=aac`,
      duration: null, videoCodec: "h264", audioCodec: "", width: null, height: null, hasNvenc: false, probePending: false
    } });
    assert.deepEqual(await get("playinfo", path.join(root, "readme.txt")).done, invalid);
    assert.equal((await get("playinfo", path.join(root, "uncached.mp4")).done).status, 404);
    const stat = await fs.promises.stat(videoPath);
    for (const route of ["playinfo", "item", "playback-target"]) {
      for (const event of ["aborted", "close"]) {
        heldStat = { started: Promise.withResolvers(), result: Promise.withResolvers() };
        const { req, res, done } = get(route);
        const settled = await Promise.race([heldStat.started.promise.then(() => false), done.then(() => true)]);
        assert.equal(settled, false, `${route} must wait for the bounded asynchronous source check`);
        assert.equal((await get("summary").done).status, 200, "a stalled source must leave other requests available");
        (event === "aborted" ? req : res).emit(event);
        assert.equal(await done, undefined, `${route} must not write a response after disconnect`);
        assert.equal(videoProbeService.asyncDiagnostics().sourceLookup.active, 1, "aborted stat retains its physical slot");
        heldStat.result.resolve(stat);
        heldStat = null;
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(videoProbeService.asyncDiagnostics().sourceLookup.active, 0);
      }
    }
    const playerUrl = `/player.html?${new URLSearchParams({ diskDrive: driveId, diskPath: videoPath, returnTo: "/disk-usage" })}`;
    assert.deepEqual(await get("playback-target").done, { status: 200, payload: { indexed: false, playerUrl } });
    const indexedVideo = { id: "indexed-video", path: videoPath, type: "video" };
    indexedLibrary = { filesById: new Map([[indexedVideo.id, indexedVideo]]),
      worksById: new Map([["indexed-work", { id: "indexed-work", videos: [indexedVideo] }]]) };
    const indexedPlayerUrl = "/player.html?workId=indexed-work&videoId=indexed-video&returnTo=%2Fdisk-usage";
    assert.deepEqual(await get("playback-target", videoPath, { redirect: "1" }).done,
      { status: 302, headers: { "Cache-Control": "no-store", Location: indexedPlayerUrl } });
    fs.rmSync(videoPath);
    assert.deepEqual(await get().done, invalid, "a warmed probe cannot hide a removed source");
    assert.deepEqual(await get("item").done, invalid);
    assert.deepEqual(await get("playback-target").done, invalid);
    fs.mkdirSync(videoPath);
    assert.deepEqual(await get().done, invalid, "an indexed video that became a directory cannot play");
    fs.rmdirSync(videoPath);
    fs.writeFileSync(videoPath, Buffer.alloc(125));
    assert.equal(probes, 1, "canceled, invalid and unindexed sources do not start probes");
    assert.equal((await get("item").done).payload.work.videoSize, 125, "item still uses live size rather than scan size");
    assert.equal(syncStats, 0, "video reads never synchronously stat the source disk");
    await videoProbeService.stop();
    assert.equal((await get().done).status, 503, "unavailable validation remains retryable");
    assert.equal((await get("item").done).status, 503);
    assert.equal((await get("playback-target").done).status, 503);
  } finally {
    heldStat?.result.resolve(null);
    await videoProbeService.stop();
  }
}

async function verifyDirectMedia(store, driveId, root) {
  const videoPath = path.join(root, "Videos", "large.mp4");
  const bytes = Buffer.from("abcdefghij");
  fs.writeFileSync(videoPath, bytes);
  fs.utimesSync(videoPath, 1_700_000_000.123789, 1_700_000_000.123789);
  const { mtimeMs } = fs.statSync(videoPath);
  const etag = `W/"${bytes.length.toString(16)}-${Math.round(mtimeMs * 1000).toString(16)}"`;
  const lastModified = new Date(mtimeMs).toUTCString();
  const normalizeExt = name => path.extname(name).toLowerCase();
  const files = createFileServer({ defaultChunkBytes: 4, mimeTypes: { ".mp4": "video/mp4" }, normalizeExt, notFound });
  let syncStats = 0;
  const routes = createDiskUsageRoutes({
    store, normalizeExt, notFound, sendJson, serveRangedFile: files.serveRangedFile,
    safeStat(filePath) { syncStats++; return fs.statSync(filePath, { throwIfNoEntry: false }); }
  });
  let routeTask;
  const server = createServer((req, res) => {
    routeTask = routes.routeMedia(req, res, new URL(req.url, "http://fixture"));
    routeTask.catch(error => res.destroy(error));
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/disk-usage/media`;
    async function get(options, filePath = videoPath) {
      const response = await fetch(`${base}?${new URLSearchParams({ drive: driveId, path: filePath })}`, options);
      const body = Buffer.from(await response.arrayBuffer());
      assert.equal(await routeTask, true);
      return { response, body };
    }
    function assertMediaHeaders(response, length) {
      assert.equal(response.headers.get("content-length"), String(length));
      assert.equal(response.headers.get("content-type"), "video/mp4");
      assert.equal(response.headers.get("content-disposition"), "inline");
      assert.equal(response.headers.get("accept-ranges"), "bytes");
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal(response.headers.get("etag"), etag);
      assert.equal(response.headers.get("last-modified"), lastModified);
    }
    const full = await get();
    assert.equal(full.response.status, 200);
    assertMediaHeaders(full.response, bytes.length);
    assert.deepEqual(full.body, bytes);
    const range = await get({ headers: { range: "bytes=2-9" } });
    assert.equal(range.response.status, 206);
    assertMediaHeaders(range.response, 4);
    assert.equal(range.response.headers.get("content-range"), "bytes 2-5/10");
    assert.deepEqual(range.body, bytes.subarray(2, 6));
    const head = await get({ method: "HEAD", headers: { range: "bytes=2-9" } });
    assert.equal(head.response.status, 200);
    assertMediaHeaders(head.response, bytes.length);
    assert.equal(head.body.length, 0);
    const invalid = await get({ headers: { range: "bytes=99-" } });
    assert.equal(invalid.response.status, 416);
    assertMediaHeaders(invalid.response, 0);
    assert.equal(invalid.response.headers.get("content-range"), "bytes */10");
    const unchanged = await get({ headers: { "if-none-match": etag } });
    assert.equal(unchanged.response.status, 304);
    assert.equal(unchanged.response.headers.get("etag"), etag);
    assert.equal(unchanged.body.length, 0);
    const uncached = await get({}, path.join(root, "uncached.mp4"));
    assert.equal(uncached.response.status, 404);
    assert.deepEqual(JSON.parse(uncached.body), { error: "缓存中没有这个路径，请手动刷新磁盘缓存" });
    fs.rmSync(videoPath);
    const missing = await get();
    assert.equal(missing.response.status, 404);
    assert.deepEqual(JSON.parse(missing.body), { error: "Not found" });
    fs.mkdirSync(videoPath);
    const directory = await get();
    assert.equal(directory.response.status, 404);
    assert.deepEqual(JSON.parse(directory.body), { error: "Not found" });
    assert.equal(syncStats, 0, "direct media relies on the opened handle for source metadata");
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await files.stop();
  }
}

async function verifyPointReader(options, driveId, outputPath) {
  const store = createDiskUsageStore(options);
  const manifestPath = path.join(options.cacheDir, `${driveId.toLowerCase()}.json`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const large = path.join(manifest.root, "Videos", "large.mp4");
  const small = path.join(manifest.root, "Videos", "small.mp4");
  const generationPath = name => path.join(options.cacheDir, `${driveId.toLowerCase()}-${name}.sqlite`);
  const select = (databasePath, scanId) => fs.writeFileSync(manifestPath, JSON.stringify({
    ...manifest, databaseFile: path.basename(databasePath), scanId
  }));
  function changeSize(databasePath, size) {
    const writer = new DatabaseSync(databasePath);
    try { writer.prepare("UPDATE nodes SET size_bytes = ? WHERE path = ?").run(size, large); }
    finally { writer.close(); }
  }
  const prepare = DatabaseSync.prototype.prepare;
  const schedule = globalThis.setTimeout;
  const readers = [];
  const idleClosures = [];
  DatabaseSync.prototype.prepare = function(sql, ...args) {
    if (sql === "SELECT * FROM nodes WHERE path = ?") readers.push(this);
    return prepare.call(this, sql, ...args);
  };
  globalThis.setTimeout = function(callback, delay, ...args) {
    const timer = schedule(callback, delay, ...args);
    if (delay === 1500) idleClosures.push({ callback, timer });
    return timer;
  };
  const lookup = (filePath = large) => store.cachedNode(driveId, filePath);
  try {
    assert.equal(lookup().node.size, 200);
    assert.equal(lookup(small).node.size, 100);
    assert.throws(() => lookup(path.join(manifest.root, "uncached.mp4")), { statusCode: 404 });
    assert.equal(readers.length, 1, "warm paths and misses share one point statement");
    const originalReader = readers[0];
    assert.equal(originalReader.isOpen, true);
    assert.equal(idleClosures.length, 1, "warm reads refresh the existing idle timer");
    assert.equal(idleClosures[0].timer.hasRef(), false);

    changeSize(outputPath, 250);
    const changedTime = (fs.statSync(outputPath).mtimeMs + 1500) / 1000;
    fs.utimesSync(outputPath, changedTime, changedTime);
    assert.equal(lookup().node.size, 250, "external committed data remains visible");
    assert.equal(originalReader.isOpen, false, "a changed file identity retires its reader");
    const updatedReader = readers.at(-1);
    idleClosures[0].callback();
    assert.equal(updatedReader.isOpen, true, "a retired idle callback cannot close its successor");

    const nextPath = generationPath("fixture-next");
    fs.copyFileSync(outputPath, nextPath);
    changeSize(nextPath, 300);
    select(nextPath, "fixture-next");
    assert.equal(lookup().node.size, 300);
    assert.equal(updatedReader.isOpen, false, "manifest selection retires the previous file");
    const nextReader = readers.at(-1);
    select(outputPath, "fixture");
    assert.equal(lookup().node.size, 250, "returning to an earlier generation opens it again");
    assert.equal(nextReader.isOpen, false);
    const oldReader = readers.at(-1);
    select(nextPath, "fixture-next");
    store.start();
    assert.equal(oldReader.isOpen, false, "cleanup retires the old reader before removing its snapshot");
    assert.equal(fs.existsSync(outputPath), false);
    assert.equal(lookup().node.size, 300);
    const beforeCorruptManifest = readers.at(-1);
    fs.writeFileSync(manifestPath, "{");
    assert.throws(() => lookup(), { statusCode: 404 });
    assert.equal(beforeCorruptManifest.isOpen, false);
    select(nextPath, "fixture-next");
    assert.equal(lookup().node.size, 300, "the restored manifest can select its snapshot again");
    const selectedReader = readers.at(-1);

    select(generationPath("absent"), "absent");
    assert.throws(() => lookup(), { statusCode: 404, message: "该磁盘还没有缓存，请先手动刷新" });
    assert.equal(selectedReader.isOpen, false);
    const badPath = generationPath("invalid-schema");
    const bad = new DatabaseSync(badPath);
    try { bad.exec("CREATE TABLE unused (value)"); }
    finally { bad.close(); }
    select(badPath, "invalid-schema");
    assert.throws(() => lookup(), { statusCode: 500, message: `无法读取 ${driveId}: 的磁盘缓存` });
    assert.equal(readers.at(-1).isOpen, false, "failed statements retire their database");

    select(nextPath, "fixture-next");
    assert.equal(lookup().node.size, 300);
    const idleReader = readers.at(-1);
    idleClosures.at(-1).callback();
    assert.equal(idleReader.isOpen, false, "an idle reader releases the Windows file handle");
    assert.equal(lookup().node.size, 300, "the active snapshot can be read again after idle close");
    const activeReader = readers.at(-1);
    await store.stop();
    assert.equal(activeReader.isOpen, false);
    await assert.rejects(store.refresh(driveId), { statusCode: 503 });
    assert.equal(lookup().node.size, 300, "already-authorized reads remain available after stop");
    assert.equal(readers.at(-1).isOpen, false, "post-stop reads do not retain another handle");
  } finally {
    globalThis.setTimeout = schedule;
    DatabaseSync.prototype.prepare = prepare;
    await store.stop();
  }
}

function scanFixture(root, outputPath, allowedLinkedRoots = []) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../src/modules/fanhao/server/disk-usage/scan-worker.js", import.meta.url), {
      workerData: { allowedLinkedRoots, excludedNames: ["$RECYCLE.BIN"], outputPath, root, scanId: "fixture" }
    });
    worker.on("message", (message) => {
      if (message.type === "complete") resolve(message.result);
      if (message.type === "failed") reject(new Error(message.error));
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0) reject(new Error(`scan worker exited ${code}`));
    });
  });
}

function createFixture() {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-disk-usage-"));
  const root = path.join(baseDir, "library");
  const linkedTarget = path.join(baseDir, "linked-target");
  const linkedRoot = path.join(root, "Linked");
  const cacheDir = path.join(baseDir, "cache");
  fs.mkdirSync(path.join(root, "Videos"), { recursive: true });
  fs.mkdirSync(path.join(root, "Videos", "Series"), { recursive: true });
  fs.mkdirSync(path.join(root, "Images"), { recursive: true });
  fs.mkdirSync(linkedTarget, { recursive: true });
  fs.symlinkSync(linkedTarget, linkedRoot, "junction");
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(root, "Videos", "large.mp4"), Buffer.alloc(200));
  fs.writeFileSync(path.join(root, "Videos", "small.mp4"), Buffer.alloc(100));
  fs.writeFileSync(path.join(root, "Videos", "Series", "episode.mp4"), Buffer.alloc(40));
  fs.writeFileSync(path.join(root, "Images", "cover.jpg"), Buffer.alloc(50));
  fs.writeFileSync(path.join(root, "readme.txt"), Buffer.alloc(10));
  fs.writeFileSync(path.join(linkedTarget, "linked.mp4"), Buffer.alloc(60));
  const canonicalBase = fs.realpathSync.native(baseDir);
  return {
    baseDir,
    allowedLinkedRoots: [linkedRoot],
    cacheDir,
    root,
    cleanup() {
      const resolved = fs.realpathSync.native(baseDir);
      const tempRoot = fs.realpathSync.native(os.tmpdir());
      if (resolved !== canonicalBase || !resolved.startsWith(`${tempRoot}${path.sep}`) || !path.basename(resolved).startsWith("fanhao-disk-usage-")) {
        throw new Error("refusing to clean an unexpected disk-usage fixture path");
      }
      fs.rmSync(resolved, { recursive: true, force: false });
    }
  };
}
