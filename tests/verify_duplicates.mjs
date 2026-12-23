import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { Worker } from "node:worker_threads";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";
import { duplicateSnapshot } from "../src/modules/fanhao/server/duplicates/source.js";
import { buildDuplicateGroups } from "../src/modules/fanhao/server/duplicates/model.js";
import { createDuplicateService } from "../src/modules/fanhao/server/duplicates/service.js";
import { createDuplicateRuntime } from "../src/modules/fanhao/server/duplicates/runtime.js";
import { createMediaFileRelocationService } from "../src/modules/fanhao/server/works/media-file-relocation-service.js";
import { checkDuplicateAvailability } from "../src/modules/fanhao/server/duplicates/availability.js";

const temporary = createVerifiedTempDir("fanhao-duplicate-compare-");
const directory = fs.realpathSync(temporary.tempDir), dbPath = path.join(directory, "fixture.sqlite");
const services = [], servers = [];
const checksum = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const original = Buffer.alloc(2 * 1024 * 1024, 65), different = Buffer.alloc(original.length, 66);
const work = { id: "1", videos: [] };
const rows = [];
function add(id, name, bytes, code = "TEST-100") {
  const filePath = path.join(directory, name); fs.writeFileSync(filePath, bytes);
  const stat = fs.statSync(filePath), file = { id: `video-${id}`, name, path: filePath, size: stat.size, modifiedAt: stat.mtime.toISOString(), type: "video" };
  work.videos.push(file); const row = { ...file, id: String(id), workId: "1", fileId: file.id, videoId: file.id, code, title: "中性测试作品" }; rows.push(row); return row;
}
let probeCalls = 0, resolveCalls = 0;
const options = {
  dbPath, roots: [directory],
  resolveWork: id => { resolveCalls++; return id === "1" ? work : null; },
  resolveVideo: id => work.videos.find(file => file.id === id),
  videoProbeService: { probeCachedAsync: async () => { probeCalls++; return { duration: 180, width: 1920, height: 1080, videoCodec: "h264" }; } }
};
const serviceFor = extra => { const service = createDuplicateService({ ...options, ...extra }); services.push(service); return service; };
async function wait(service, id, predicate = job => job.status !== "running") {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) { const { job } = service.check(id); if (predicate(job)) return job; if (job.status !== "running") throw new Error(`fixture ended before expected progress: ${JSON.stringify(job.files)}`); await new Promise(resolve => setTimeout(resolve, 1)); }
  throw new Error("fixture duplicate check timed out");
}
async function waitForChange(service) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const page = await service.list({ preview: true });
    if (page.availabilityPending) return page;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("fixture filesystem notification timed out");
}
let checks = 0;
try {
  add(1, "TEST-100-original.mp4", original); add(2, "TEST-100-copy.mp4", original); add(3, "TEST-100-different.mp4", different);
  add(4, "TEST-100-small.mp4", Buffer.from("different size")); const missing = add(5, "TEST-100-missing.mp4", Buffer.from("offline fixture")); fs.unlinkSync(missing.path);
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE works(id INTEGER PRIMARY KEY,code TEXT,title TEXT); CREATE TABLE local_files(id INTEGER PRIMARY KEY,work_id INTEGER,file_id TEXT,file_path TEXT,name TEXT,size INTEGER,modified_at TEXT,file_type TEXT); INSERT INTO works VALUES(1,'TEST-100','中性测试作品');");
  const insert = db.prepare("INSERT INTO local_files VALUES(?,?,?,?,?,?,?,'video')");
  for (const row of rows) insert.run(Number(row.id), 1, row.fileId, row.path, row.name, row.size, row.modifiedAt);
  db.exec("ALTER TABLE works ADD COLUMN javdb_tags_json TEXT; INSERT INTO works VALUES(2,'ABC-200','中性作品','[\"VR\"]')");
  insert.run(11, 2, "vr-11", path.join(directory, "ABC-200.mp4"), "ABC-200.mp4", 100, rows[0].modifiedAt);
  insert.run(12, 2, "vr-12", path.join(directory, "ABC-200.mkv"), "ABC-200.mkv", 100, rows[0].modifiedAt);
  db.exec("CREATE TABLE video_probe_cache(file_id TEXT,file_path TEXT,source_size INTEGER,source_mtime TEXT,status TEXT,probe_json TEXT,schema_version INTEGER)");
  db.prepare("INSERT INTO video_probe_cache VALUES(?,?,?,?,?,?,1)").run(rows[0].fileId, rows[0].path, rows[0].size, `library:${rows[0].modifiedAt}`, "ok", JSON.stringify({ duration: 120, width: 1280, height: 720 }));
  db.prepare("INSERT INTO video_probe_cache VALUES(?,?,?,?,?,?,1)").run(rows[1].fileId, rows[1].path, rows[1].size + 1, `library:${rows[1].modifiedAt}`, "ok", JSON.stringify({ duration: 999 }));
  db.close();
  const dbBefore = fs.readFileSync(dbPath), beforeFiles = rows.slice(0, 4).map(row => checksum(fs.readFileSync(row.path)));
  const snapshot = duplicateSnapshot(dbPath);
  assert.equal(snapshot.groups.length, 1); assert.deepEqual(fs.readFileSync(dbPath), dbBefore); checks += 2;
  assert.equal(snapshot.summary.indexedFiles, 5, "VR metadata must not enter the list or its summary"); checks++;
  assert.equal(snapshot.groups[0].files.find(file => file.id === "1").probe.duration, 120);
  assert.equal(snapshot.groups[0].files.find(file => file.id === "2").probe, null); checks += 2;
  const phases = [], batches = [];
  const staged = serviceFor({ cacheMs: 0, workerFactory(options) {
    phases.push(options.workerData.indexOnly ? "index" : options.workerData.index ? "verify" : "full");
    if (options.workerData.index) batches.push(options.workerData.index.groups.flatMap(group => group.files.map(row => row.path)));
    return new Worker(new URL("../src/modules/fanhao/server/duplicates/worker.js", import.meta.url), options);
  } });
  const [, indexPreview] = await Promise.all([staged.prewarm(), staged.list({ preview: true })]);
  assert.equal(indexPreview.availabilityPending, true);
  assert.equal(indexPreview.previouslyChecked, false);
  assert.deepEqual(indexPreview.groups, [{ code: "TEST-100", title: "中性测试作品", partLabel: "未标分卷" }]);
  assert.equal(indexPreview.summary.indexedFiles, 5);
  assert.deepEqual(phases, ["index"], "startup and a concurrent visit share a database-only worker");
  const baseline = await staged.list();
  assert.equal(baseline.summary.indexedFiles, 4);
  assert.deepEqual(baseline.availability, { checkedFiles: 5, reusedFiles: 0 });
  const previous = await staged.list({ preview: true });
  assert.deepEqual(previous.availability, { checkedFiles: 0, reusedFiles: 5 });
  assert.equal(previous.catalogRevision, baseline.catalogRevision);
  assert.equal(previous.summary.indexedFiles, 4);
  assert.equal((await staged.list({ preview: true, q: "missing" })).total, 0);
  assert.deepEqual(phases, ["index", "verify"], "even a zero TTL must not trigger another scan of watched files");
  checks += 12;
  const automatic = serviceFor();
  const automaticPage = await automatic.list();
  assert.equal(automaticPage.groups[0].files.length, 4, "normal list loading automatically removes confirmed missing files");
  assert.equal(automaticPage.summary.indexedFiles, 4);
  assert.equal((await automatic.list({ q: "missing" })).total, 0); checks += 3;
  fs.writeFileSync(missing.path, Buffer.from("offline fixture"));
  fs.utimesSync(missing.path, new Date(missing.modifiedAt), new Date(missing.modifiedAt));
  assert.equal((await waitForChange(automatic)).pendingFiles, 1);
  const restored = await automatic.list();
  assert.equal(restored.groups[0].files.length, 5, "restoring a file invalidates even a fresh snapshot");
  assert.deepEqual(restored.availability, { checkedFiles: 1, reusedFiles: 4 });
  assert.equal((await waitForChange(staged)).previouslyChecked, true);
  assert.equal((await staged.list()).groups[0].files.length, 5, "a new availability pass must recover a previously missing file");
  assert.deepEqual(batches[1], [missing.path], "only the restored path goes to the worker");
  checks += 6;
  assert.deepEqual(phases, ["index", "verify", "verify"]);
  fs.utimesSync(dbPath, new Date(), new Date(Date.now() - 10_000));
  const beforeRegroup = await staged.list({ preview: true });
  assert.equal(beforeRegroup.indexChanged, true);
  assert.deepEqual(beforeRegroup.groups, indexPreview.groups, "show last titles without action IDs before regrouping");
  assert.deepEqual(phases, ["index", "verify", "verify"]);
  assert.deepEqual((await staged.list()).availability, { checkedFiles: 0, reusedFiles: 5 }, "regrouping unchanged database rows preserves file checks");
  const forced = await staged.list({ preview: true, refresh: true });
  assert.equal(forced.availabilityPending, undefined);
  assert.deepEqual(forced.availability, { checkedFiles: 5, reusedFiles: 0 });
  assert.deepEqual(phases, ["index", "verify", "verify", "index", "full"], "database changes invalidate grouping and manual refresh rebuilds both phases");
  checks += 8;
  assert.equal((await automatic.list({ refresh: true })).groups[0].files.length, 5, "explicit refresh bypasses availability cache and sees restored files");
  fs.unlinkSync(missing.path);
  assert.equal((await automatic.list({ refresh: true })).groups[0].files.length, 4);
  const freshAutomatic = serviceFor();
  assert.equal((await freshAutomatic.list()).groups[0].files.length, 4, "a new service still excludes missing paths without a saved manual check"); checks += 3;
  await verifyRefreshOwnership(snapshot);
  await verifyIncrementalAvailability();
  await verifySnapshotDeadline(snapshot); checks += 5;
  const service = serviceFor({ snapshotLoader: async () => snapshot });
  const page = await service.list(); const group = page.groups[0];
  assert.equal(group.files.length, 5); assert.equal(probeCalls, 0); assert.equal(resolveCalls, 0); checks += 3;
  assert.equal((await service.list({ q: "missing" })).total, 1);
  assert.equal((await service.list({ q: "not-found" })).total, 0);
  await assert.rejects(service.list({ limit: 100 }), { statusCode: 400 }); checks += 3;
  await verifyListProjection();
  await verifyPageIndex();
  await verifyCatalogRevision(snapshot);
  const preview = await service.resolve(group.id, "1");
  assert.equal(new URL(preview.url, "http://fixture").searchParams.get("videoId"), "video-1");
  await assert.rejects(service.resolve(group.id, "../../other-file"), { statusCode: 404 }); checks += 2;
  const loaded = await service.probe(group.id);
  assert.equal(loaded.group.files.find(file => file.id === "1").duration, 180);
  assert(loaded.group.files.find(file => file.id === "5").probeError);
  assert.equal((await service.list()).groups[0].files.find(file => file.id === "1").duration, 180); checks += 3;
  const { job } = await service.startCheck(group.id);
  const completed = await wait(service, job.id);
  assert.equal(completed.status, "complete");
  assert.deepEqual(completed.matches.map(match => [...match.fileIds].sort()), [["1", "2"]]);
  assert.equal(completed.files.find(file => file.id === "3").status, "hashed");
  assert.equal(completed.files.find(file => file.id === "4").status, "size_distinct");
  assert.equal(completed.files.find(file => file.id === "5").status, "unavailable");
  assert.equal(completed.progressBytes, original.length * 3); checks += 6;
  const mutable = service.check(job.id); mutable.job.matches.length = 0; assert.equal(service.check(job.id).job.matches.length, 1); checks++;
  const indexedTime = work.videos[0].modifiedAt;
  work.videos[0].modifiedAt = "2030-01-01T00:00:00.000Z";
  assert.equal(service.check(job.id).job.matches.length, 0);
  assert.equal(service.check(job.id).job.files.find(file => file.id === "1").status, "changed");
  work.videos[0].modifiedAt = indexedTime; checks += 2;
  assert.deepEqual(rows.slice(0, 4).map(row => checksum(fs.readFileSync(row.path))), beforeFiles);
  assert.deepEqual(fs.readFileSync(dbPath), dbBefore); checks += 2;
  const selected = await service.startCheck(group.id, ["1", "3"]);
  const selectedDone = await wait(service, selected.job.id);
  assert.deepEqual(selectedDone.files.map(file => file.id).sort(), ["1", "3"]);
  assert.equal(selectedDone.matches.length, 0);
  await assert.rejects(service.startCheck(group.id, ["1", "outside-group"]), { statusCode: 400 });
  await assert.rejects(service.probe(group.id, ["1", "1"]), { statusCode: 400 }); checks += 4;

  const large = Buffer.alloc(16 * 1024 * 1024, 67);
  const largeA = add(6, "TEST-200-original.mp4", large, "TEST-200"), largeB = add(7, "TEST-200-copy.mp4", large, "TEST-200");
  const changing = serviceFor({ snapshotLoader: async () => buildDuplicateGroups([largeA, largeB]) });
  const largeGroup = (await changing.list()).groups[0];
  const run = await changing.startCheck(largeGroup.id);
  await wait(changing, run.job.id, job => job.progressBytes > 0);
  fs.appendFileSync(largeA.path, "changed during full-file read");
  const changed = await wait(changing, run.job.id);
  assert.equal(changed.matches.length, 0); assert.equal(changed.files.find(file => file.id === "6").status, "changed"); checks += 2;
  const cancelRun = await changing.startCheck(largeGroup.id);
  changing.cancel(cancelRun.job.id);
  assert.equal((await wait(changing, cancelRun.job.id)).status, "cancelled"); checks++;
  await changing.stop(); await assert.rejects(changing.list(), { statusCode: 503 }); checks++;

  const blockedWorker = new EventEmitter();
  let releaseTermination, enteredWorker = false;
  const physicalTermination = new Promise(resolve => { releaseTermination = resolve; });
  blockedWorker.terminate = () => physicalTermination;
  const stopping = serviceFor({ workerFactory: () => { enteredWorker = true; return blockedWorker; }, stopTimeoutMs: 20 });
  const waiting = stopping.list().then(() => null, error => error);
  while (!enteredWorker) await new Promise(resolve => setTimeout(resolve, 1));
  await assert.rejects(stopping.stop(), { code: "DUPLICATE_STOP_INCOMPLETE" });
  blockedWorker.emit("exit", 1); releaseTermination();
  assert.equal((await waiting).statusCode, 503); await stopping.stop(); checks += 2;

  const outsideDir = path.join(directory, "allowed"); fs.mkdirSync(outsideDir);
  const restricted = serviceFor({ roots: [outsideDir], snapshotLoader: async () => snapshot });
  await assert.rejects(restricted.resolve(group.id, "1"), { statusCode: 400 }); checks++;
  const wrongWork = serviceFor({ resolveWork: () => ({ id: "1", videos: [] }), snapshotLoader: async () => snapshot });
  await assert.rejects(wrongWork.resolve(group.id, "1"), { statusCode: 409 }); checks++;

  const runtime = createDuplicateRuntime({ service, requireLocalAdmin: (req, res) => {
    if (req.headers["x-fixture-local"] === "1") return true;
    res.writeHead(403); res.end(); return false;
  }, readJsonBody: async req => { let value = ""; for await (const chunk of req) { value += chunk; if (value.length > 4096) throw Object.assign(new Error("too large"), { statusCode: 413 }); } return JSON.parse(value); },
  sendJson: (res, status, value) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); } });
  const server = createServer(async (req, res) => { if (!await runtime.routeApi(req, res, new URL(req.url, "http://fixture"))) { res.writeHead(404); res.end(); } }); servers.push(server);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/fanhao/duplicates`, headers = { "x-fixture-local": "1", "Content-Type": "application/json" };
  assert.equal((await fetch(base)).status, 403);
  assert.equal((await fetch(base + "/check", { method: "POST", body: JSON.stringify({ groupId: group.id }) })).status, 403);
  const catalogResponse = await fetch(base, { headers });
  assert.equal(catalogResponse.status, 200);
  assert.equal(typeof (await catalogResponse.json()).catalogRevision, "string"); checks++;
  assert.equal((await fetch(base + "/resolve", { method: "POST", headers, body: JSON.stringify({ groupId: group.id, fileId: "not-in-group", path: rows[0].path }) })).status, 404);
  assert.equal((await fetch(base + "/resolve", { method: "POST", headers, body: "[]" })).status, 400);
  assert.equal((await fetch(base, { method: "DELETE", headers })).status, 405); checks += 6;
  assert.equal((await fetch(base + "/recheck", { method: "POST", body: JSON.stringify({ groupId: group.id }) })).status, 403);
  assert.equal((await fetch(base + "/cleanup", { method: "POST", body: JSON.stringify({ q: "" }) })).status, 403); checks++;
  const checked = await fetch(base + "/recheck", { method: "POST", headers, body: JSON.stringify({ groupId: group.id, path: "not-a-trusted-target" }) });
  assert.equal(checked.status, 200);
  assert.deepEqual((await checked.json()).missingFileIds, ["5"]);
  assert.equal((await service.list()).summary.indexedFiles, 4);
  assert.equal((await service.list({ q: "missing" })).total, 0); checks += 5;

  const reviewA = add(8, "TEST-300-original.mp4", Buffer.from("kept fixture"), "TEST-300");
  const reviewB = add(9, "TEST-300-copy.mp4", Buffer.from("removed fixture"), "TEST-300");
  const reviewing = serviceFor({ cacheMs: 0, snapshotLoader: async () => buildDuplicateGroups([reviewA, reviewB]) });
  fs.unlinkSync(reviewB.path);
  const removed = await reviewing.recheck((await reviewing.list()).groups[0].id);
  assert.deepEqual(removed.missingFileIds, ["9"]); assert.equal(removed.group.files.length, 1);
  const afterRemoval = await reviewing.list();
  assert.equal(afterRemoval.total, 0); assert.equal(afterRemoval.summary.candidateFiles, 0);
  assert.equal(afterRemoval.summary.potentialExtraBytes, 0); checks += 5;
  fs.writeFileSync(reviewB.path, Buffer.from("restored fixture"));
  assert.equal((await reviewing.list()).total, 1, "a restored path reappears; its changed identity must be rescanned before hashing"); checks++;

  const offlineRoot = path.join(directory, "offline-root");
  const offlineRows = [reviewA, reviewB].map(row => ({ ...row, path: path.join(offlineRoot, row.name) }));
  const offline = serviceFor({ roots: [offlineRoot], snapshotLoader: async () => buildDuplicateGroups(offlineRows),
    resolveWork: () => ({ ...work, videos: offlineRows }), resolveVideo: id => offlineRows.find(row => row.id === id) });
  const offlineGroup = (await offline.list()).groups[0];
  const offlineResult = await offline.recheck(offlineGroup.id);
  assert.equal(offlineResult.missingFileIds.length, 0); assert.equal(offlineResult.warnings.length, 2);
  assert.equal((await offline.list()).total, 1); checks += 3;
  const wrongOwnership = await wrongWork.recheck(group.id);
  assert.equal(wrongOwnership.missingFileIds.length, 0); assert.equal(wrongOwnership.warnings.length, 5); checks += 2;
  const relocation = createMediaFileRelocationService({ safeStat: filePath => fs.statSync(filePath, { throwIfNoEntry: false }), readRootDirectoryNames: () => [] });
  const playbackResolved = serviceFor({ snapshotLoader: async () => snapshot,
    resolveVideo: id => relocation.resolve(work.videos.find(file => file.id === id)) });
  assert.equal(relocation.resolve(work.videos.find(file => file.id === "video-5")), null);
  const checkedDeleted = await playbackResolved.recheck(group.id);
  assert.deepEqual(checkedDeleted.missingFileIds, ["5"], "manual deletion must be recognized even when playback resolution has already rejected the file");
  assert.equal(checkedDeleted.warnings.length, 0);
  assert.equal(checkedDeleted.group.files.length, 4);
  assert.equal((await playbackResolved.list({ q: "missing" })).total, 0); checks += 5;
  const confinedRecheck = await restricted.recheck(group.id);
  assert.equal(confinedRecheck.missingFileIds.length, 0);
  assert.equal(confinedRecheck.warnings.length, 5, "indexed-only inspection must retain real-path root authorization"); checks += 2;
  const offlineAvailability = await checkDuplicateAvailability(buildDuplicateGroups(offlineRows), [offlineRoot]);
  assert(offlineAvailability.groups[0].files.every(file => file.availabilityStatus === "unknown"));
  const outsideAvailability = await checkDuplicateAvailability(snapshot, [outsideDir]);
  assert(outsideAvailability.groups[0].files.every(file => file.availabilityStatus === "unknown")); checks += 2;
  const removedDirectory = path.join(directory, "removed-copy (1)"); fs.mkdirSync(removedDirectory);
  const directoryRows = [reviewA, reviewB].map((row, at) => ({ ...row, path: at ? path.join(removedDirectory, "TEST-300.mp4") : row.path }));
  // The disposable fixture directory is empty; no real media is removed.
  fs.rmdirSync(removedDirectory);
  const directoryAvailability = await checkDuplicateAvailability(buildDuplicateGroups(directoryRows), [directory]);
  assert.equal(directoryAvailability.groups[0].files.find(file => file.id === reviewB.id).availabilityStatus, "missing", "a removed parent directory is also a confirmed absent path"); checks++;
  const outsideTarget = path.join(directory, "outside-availability"); fs.mkdirSync(outsideTarget);
  const junction = path.join(outsideDir, "linked-folder"); fs.symlinkSync(outsideTarget, junction, "junction");
  const linkedRows = directoryRows.map((row, at) => ({ ...row, path: path.join(junction, `TEST-300-copy-${at}.mp4`) }));
  const linkedAvailability = await checkDuplicateAvailability(buildDuplicateGroups(linkedRows), [outsideDir]);
  assert(linkedAvailability.groups[0].files.every(file => file.availabilityStatus === "unknown"), "a missing path through a link escaping the root must remain uncertain"); checks++;
  assert.deepEqual(fs.readFileSync(dbPath), dbBefore); checks++;
  console.log(`Duplicate comparison verified: ${checks} checks (read-only worker/index, cached probe identity, explicit media reads, full SHA256, size differences, changed/offline files, cancellation, path and work ownership, HTTP authorization).`);
} finally {
  await Promise.allSettled(services.map(service => service.stop()));
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  temporary.cleanup();
}

async function verifyIncrementalAvailability() {
  const left = path.join(directory, "left"), right = path.join(directory, "right"), album = path.join(left, "album");
  const file = path.join(directory, "delta.sqlite");
  fs.mkdirSync(left); fs.mkdirSync(right); fs.mkdirSync(album);
  const db = new DatabaseSync(file), subscriptions = new Map(), batches = [];
  let during, failNext = false, watchOffline = false, version = 0;
  const changed = (root, name) => subscriptions.get(root).notify("rename", name);
  const bump = () => fs.utimesSync(file, new Date(), new Date(Date.now() - ++version * 10_000));
  function watchRoot(root, notify, lost) {
    const folder = [left, right].find(candidate => path.relative(candidate, root) === "");
    assert(folder && !subscriptions.has(folder));
    if (folder === right && watchOffline) throw new Error("fixture share disconnected");
    subscriptions.set(folder, { notify, lost });
    return { close: () => subscriptions.delete(folder) };
  }
  const service = serviceFor({ dbPath: file, roots: [left, album, right], watchRoot, cacheMs: 0,
    cleanupMissing: () => ({ removedFileIds: [], warnings: [] }),
    workerFactory(options) {
      const { index, indexOnly } = options.workerData;
      batches.push(indexOnly ? "index" : index ? index.groups.flatMap(group => group.files.map(row => row.path)) : "full");
      if (during) { const callback = during; during = null; callback(); }
      if (failNext) {
        failNext = false;
        const worker = new EventEmitter();
        queueMicrotask(() => worker.emit("exit", 1));
        return worker;
      }
      return new Worker(new URL("../src/modules/fanhao/server/duplicates/worker.js", import.meta.url), options);
    }
  });
  try {
    db.exec(`CREATE TABLE works(id INTEGER PRIMARY KEY, code TEXT, title TEXT);
      CREATE TABLE local_files(id INTEGER PRIMARY KEY, work_id INTEGER, file_id TEXT, file_path TEXT, name TEXT, size INTEGER, modified_at TEXT, file_type TEXT);
      INSERT INTO works VALUES(1,'TEST-222','fixture');`);
    const add = (id, folder) => {
      const name = `TEST-222-copy-${String.fromCharCode(96 + id)}-copy.mp4`, video = path.join(folder, name);
      fs.writeFileSync(video, "test");
      db.prepare("INSERT INTO local_files VALUES(?,1,?,?,?,4,?,'video')").run(id, `fixture-${id}`, video, name, fs.statSync(video).mtime.toISOString());
      return video;
    };
    const a = add(1, album), b = add(2, album), c = add(3, right);
    await service.prewarm();
    assert.equal(subscriptions.size, 0, "prewarming does not touch media roots");
    const first = await service.list();
    assert.equal(subscriptions.size, 2, "nested roots share a watch");
    assert.deepEqual(first.availability, { checkedFiles: 3, reusedFiles: 0 });
    changed(left, "neighbor");
    assert.equal((await service.list({ preview: true })).catalogRevision, first.catalogRevision);
    changed(left, "album");
    changed(left, path.relative(left, a));
    assert.equal((await service.list({ preview: true })).pendingFiles, 2);
    assert.equal((await service.list({ offset: 1 })).catalogRevision, first.catalogRevision);
    during = () => changed(right, path.basename(c));
    assert.deepEqual((await service.list()).availability, { checkedFiles: 2, reusedFiles: 1 });
    assert.deepEqual(new Set(batches.at(-1)), new Set([a, b]));
    assert.equal((await service.list({ preview: true })).pendingFiles, 1, "an event during verification is not lost");
    await service.list();
    assert.deepEqual(batches.at(-1), [c]);
    const extra = add(4, right); bump();
    assert.equal((await service.list({ preview: true })).indexChanged, true);
    assert.deepEqual((await service.list()).availability, { checkedFiles: 1, reusedFiles: 3 });
    assert.deepEqual(batches.at(-1), [extra]);
    db.exec("UPDATE local_files SET size=8 WHERE id=2"); bump();
    const updated = await service.list();
    assert.deepEqual(batches.at(-1), [b], "changed database metadata invalidates just that file");
    assert.equal(updated.groups[0].files.find(row => row.id === "2").availabilityStatus, "unknown");
    const listener = subscriptions.get(right);
    watchOffline = true;
    subscriptions.delete(right); listener.lost();
    await service.list();
    assert.deepEqual(new Set(batches.at(-1)), new Set([c, extra]), "watch loss invalidates only the affected root");
    assert.deepEqual((await service.list()).availability, { checkedFiles: 0, reusedFiles: 4 }, "a failed reconnect must not force another scan");
    watchOffline = false;
    assert.deepEqual((await service.list()).availability, { checkedFiles: 2, reusedFiles: 2 });
    assert.deepEqual(new Set(batches.at(-1)), new Set([c, extra]), "a restored subscription catches up only its own volume");
    changed(right, path.basename(c)); failNext = true;
    await assert.rejects(service.list(), { code: "DUPLICATE_UNAVAILABLE" });
    await service.list();
    assert.deepEqual(batches.at(-1), [c], "failed reads preserve outstanding changes");
    const reading = Promise.withResolvers();
    changed(left, path.relative(left, a)); during = () => reading.resolve();
    const delta = service.list();
    await reading.promise;
    const manual = service.list({ refresh: true });
    assert.equal((await delta).availability.checkedFiles, 1);
    assert.equal((await manual).availability.checkedFiles, 4);
    assert.equal(batches.at(-1), "full", "manual refresh cannot be satisfied by an active incremental check");
    const beforeCleanup = batches.length;
    assert.equal((await service.cleanup({ q: "not-in-this-index" })).checkedFiles, 0);
    assert.deepEqual((await service.list()).availability, { checkedFiles: 0, reusedFiles: 4 });
    assert.deepEqual(batches.slice(beforeCleanup), ["index"], "scoped cleanup and its follow-up must not scan other files");
    fs.unlinkSync(extra); // Simulate an external change without a notification.
    assert.equal((await service.list()).summary.candidateFiles, 4);
    assert.equal((await service.list({ refresh: true })).summary.candidateFiles, 3);
    checks += 29;
  } finally { await service.stop(); db.close(); }
  assert.equal(subscriptions.size, 0, "shutdown releases watchers"); checks++;
}

async function verifyRefreshOwnership(snapshot) {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let starts = 0;
  const service = serviceFor({
    workerFactory() {
      const worker = new EventEmitter();
      worker.terminate = async () => 1;
      starts++;
      started.resolve();
      release.promise.then(() => {
        worker.emit("message", { snapshot });
        worker.emit("exit", 0);
      });
      return worker;
    }
  });
  const cold = service.list();
  await started.promise;
  const refreshDuringLoad = service.list({ refresh: true });
  release.resolve();
  const [first, joined] = await Promise.all([cold, refreshDuringLoad]);
  assert.equal(first.catalogRevision, joined.catalogRevision);
  assert.equal(starts, 1, "a forced refresh must join an active index worker");

  // The first call is awaiting the database stamps and could reuse its warm
  // cache. Concurrent refreshes must upgrade that lookup to a fresh snapshot.
  const [, fresh, same] = await Promise.all([service.list(), service.list({ refresh: true }), service.list({ refresh: true })]);
  assert.notEqual(fresh.catalogRevision, first.catalogRevision);
  assert.equal(fresh.catalogRevision, same.catalogRevision);
  assert.equal(starts, 2);
  for (const invalid of [{ limit: 51 }, { offset: -1 }, { q: "q".repeat(121) }]) {
    await assert.rejects(service.list({ ...invalid, refresh: true }), { code: "DUPLICATE_QUERY_INVALID", statusCode: 400 });
  }
  assert.equal(starts, 2, "invalid requests must not start index workers");
  assert.equal((await service.list()).catalogRevision, fresh.catalogRevision);
  checks += 10;
}

async function verifySnapshotDeadline(snapshot) {
  const stalled = new EventEmitter();
  let workerStarts = 0, terminateCalls = 0, releaseTermination, deadline;
  const termination = new Promise(resolve => { releaseTermination = resolve; });
  stalled.terminate = () => { terminateCalls++; return termination; };
  const service = serviceFor({
    workerTimeoutMs: 20,
    workerFactory() {
      if (++workerStarts === 1) return stalled;
      const worker = new EventEmitter();
      worker.terminate = async () => 1;
      queueMicrotask(() => {
        worker.emit("message", { snapshot });
        worker.emit("exit", 0);
      });
      return worker;
    }
  });
  const unavailable = { code: "DUPLICATE_UNAVAILABLE", statusCode: 503 };
  const guard = new Promise((_, reject) => {
    deadline = setTimeout(() => reject(new Error("duplicate snapshot request waited for worker exit")), 1000);
  });
  try {
    await Promise.race([Promise.all([
      assert.rejects(service.list(), unavailable),
      assert.rejects(service.list({ refresh: true }), unavailable)
    ]), guard]);
    assert.equal(terminateCalls, 1);
    await Promise.race([assert.rejects(service.list({ refresh: true }), unavailable), guard]);
    assert.equal(workerStarts, 1, "a timed-out worker retains ownership until it exits");
    stalled.emit("message", { snapshot: { ...snapshot, groups: [] } });
  } finally {
    clearTimeout(deadline);
    stalled.emit("exit", 0);
    releaseTermination(0);
  }
  assert.equal((await service.list()).groups.length, 1, "retry must ignore the timed-out worker's late snapshot");
  assert.equal(workerStarts, 2);
}

async function verifyPageIndex() {
  const file = id => ({ id, name: id, path: path.join(directory, id), size: 1, editionLabels: [] });
  const skipped = [file("skip-a"), file("skip-b")];
  let visits = 0, reads = 0, probe = { duration: 9 };
  const groups = [
    { id: "other", code: "OTHER", get files() { visits++; return skipped; } },
    { id: "first", code: "TEST-101", files: [file("first-a"), file("first-b")] },
    { id: "last", code: "TEST-102", files: [{ ...file("last-a"), get probe() { reads++; return probe; } }, file("last-b")] }
  ];
  const summary = { indexedFiles: 6, candidateGroups: 3, candidateFiles: 6, potentialExtraBytes: 3 };
  const service = serviceFor({ snapshotLoader: async () => ({ groups, summary }) });
  const first = await service.list({ q: " ＴＥＳＴ ", limit: 1 });
  assert.equal(first.groups[0].id, "first");
  assert.equal(first.total, 2);
  assert.equal(reads, 0, "indexing must not project probes on later pages");
  const indexed = visits;
  const next = { q: "test", offset: 1, limit: 1 };
  const second = await service.list(next);
  assert.equal(second.groups[0].id, "last");
  assert.equal(visits, indexed, "paging one normalized query must not rescan unrelated groups");
  second.summary.candidateGroups = 0;
  second.groups[0].files[0].probe.duration = 0;
  second.groups[0].files[0].editionLabels.push("changed");
  second.groups.length = 0;
  const again = await service.list(next);
  assert.equal(again.summary.candidateGroups, 3);
  assert.equal(again.groups[0].files[0].duration, 9);
  assert.deepEqual(again.groups[0].files[0].editionLabels, []);
  probe = { duration: 19 };
  assert.equal((await service.list(next)).groups[0].files[0].duration, 19);
  assert.equal(visits, indexed);
  assert.equal((await service.list({ q: "other" })).total, 1);
  const replaced = visits;
  await service.list(next);
  assert(visits > replaced, "retain only the latest query index for this snapshot");
  const rebuilt = visits;
  await service.list({ ...next, refresh: true });
  assert(visits > rebuilt, "a fresh snapshot must not reuse the previous query index");
  checks += 13;
}

async function verifyListProjection() {
  const makeFile = (id, size, status, folder = "") => ({
    id, size, availabilityStatus: status, name: `${id}.mp4`, path: path.join(directory, folder, `${id}.mp4`)
  });
  const matchingFile = makeFile("file-d", 12, "unknown", "ＴＡＲＧＥＴ");
  let probeReads = 0;
  Object.defineProperty(matchingFile, "probe", { enumerable: true, get() {
    probeReads += 1;
    return { duration: 78, width: 1280, height: 720 };
  } });
  const groups = [
    { id: "first", code: "ABC-101", title: "First", files: [makeFile("file-a", 4, "available"), makeFile("file-b", 2, "available")] },
    { id: "single", code: "ABC-102", title: "Single survivor", files: [makeFile("file-c", 10, "available"), makeFile("removed-a", 7, "missing")] },
    { id: "last", code: "ABC-103", title: "Last", files: [matchingFile, makeFile("file-e", 9, "available"), makeFile("removed-b", 6, "missing")] }
  ];
  const service = serviceFor({ snapshotLoader: async () => ({
    groups, summary: { indexedFiles: 10, candidateGroups: 3, candidateFiles: 7, potentialExtraBytes: 24 }
  }) });
  const first = await service.list({ limit: 1 });
  assert.deepEqual(first.groups.map(group => group.id), ["first"]);
  assert.equal(first.total, 2);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.summary, { indexedFiles: 8, candidateGroups: 2, candidateFiles: 4, potentialExtraBytes: 11 });
  assert.equal((await service.list({ q: "removed-b" })).total, 0, "missing filenames must not match a visible group");
  assert.deepEqual((await service.list({ offset: 2, limit: 1 })).groups, []);
  assert.equal(probeReads, 0, "list queries must not project file metadata outside the requested page");
  const next = await service.list({ q: "  target  ", limit: 1 });
  assert.equal(next.total, 1);
  assert.equal(next.hasMore, false);
  assert.deepEqual(next.groups.map(group => group.id), ["last"]);
  const [group] = next.groups;
  assert.equal(group.totalBytes, 21);
  assert.deepEqual(group.files.map(file => [file.id, file.isLargest, file.isLongest, file.availabilityStatus]), [
    ["file-d", true, true, "unknown"], ["file-e", false, false, "available"]
  ]);
  assert.equal(group.files[0].resolutionLabel, "1280 × 720");
  assert.deepEqual((await service.list({ offset: 1, limit: 1 })).groups, next.groups);
  checks += 14;
}

async function verifyCatalogRevision(snapshot) {
  const cleaning = Promise.withResolvers(), release = Promise.withResolvers();
  let snapshots = 0;
  const service = serviceFor({
    snapshotLoader: async () => { snapshots += 1; return snapshot; },
    cleanupMissing: async () => {
      cleaning.resolve();
      await release.promise;
      return { warnings: [] };
    }
  });
  const first = await service.list({ limit: 1 });
  assert(first.catalogRevision);
  assert.equal((await service.list({ offset: 1, limit: 1 })).catalogRevision, first.catalogRevision);
  assert.equal(snapshots, 1, "offset reads share the cached index snapshot");
  const pending = service.recheck(first.groups[0].id);
  try {
    await Promise.race([cleaning.promise, pending]);
    const excluded = await service.list();
    assert.equal(snapshots, 1, "availability can change before the cached index is replaced");
    assert.equal(excluded.total, first.total);
    assert.equal(excluded.summary.candidateFiles, first.summary.candidateFiles - 1, "manual exclusions must rebuild the page index");
    assert.equal(excluded.groups[0].files.length, first.groups[0].files.length - 1);
    assert.notEqual(excluded.catalogRevision, first.catalogRevision);
  } finally { release.resolve(); await pending; }
  const refreshed = await service.list({ refresh: true });
  assert.notEqual((await service.list({ refresh: true })).catalogRevision, refreshed.catalogRevision,
    "replacing a snapshot must retire its revision even when the group count is unchanged");
  checks += 9;
}
