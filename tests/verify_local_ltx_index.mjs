import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_LTX_LEGACY_SUFFIX, LOCAL_LTX_OUTPUT_SUFFIX } from "../lib/local-ltx.js";
import { createLtxCatalogService } from "../src/modules/fanhao/server/catalog/ltx-catalog-service.js";
import { createCatalogRuntime } from "../src/modules/fanhao/server/catalog/runtime.js";
import { createLocalLtxIndexer } from "../src/modules/fanhao/server/library/local-ltx-index-service.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";
import { parseJasnaComment } from "../lib/jasna-metadata.js";
import { backfillJasna } from "../src/modules/fanhao/server/library/jasna-backfill.js";
import { createVideoProbeCacheService } from "../src/platform/server/video-probe-cache-service.js";
import { createVideoProbeService } from "../src/platform/server/video-probe-service.js";

const temporary = createVerifiedTempDir("fanhao-local-ltx-");
const root = temporary.tempDir;
const db = new DatabaseSync(":memory:");
db.exec(`CREATE TABLE works (id INTEGER PRIMARY KEY, code_search TEXT);
  INSERT INTO works VALUES (7, 'ab123');
  CREATE TABLE local_works (id INTEGER PRIMARY KEY, matched_by TEXT, local_path TEXT, source_size INTEGER, source_mtime TEXT, updated_at TEXT);
  INSERT INTO local_works (id, matched_by) VALUES (1, 'local_full_scan');
  CREATE TABLE local_files (id INTEGER PRIMARY KEY, work_id INTEGER, local_work_id INTEGER REFERENCES local_works(id),
    file_id TEXT UNIQUE, file_type TEXT, file_path TEXT, name TEXT, title TEXT, ext TEXT, relative_path TEXT,
    size INTEGER, modified_at TEXT, playable INTEGER, sort_order INTEGER, created_at TEXT, updated_at TEXT);`);
const base = "AB-123-4K";
const original = path.join(root, base + ".mkv");
const output = path.join(root, base + LOCAL_LTX_OUTPUT_SUFFIX);
const old = new Date(Date.now() - 120_000);
const tagged = JSON.stringify({ jasna: "0.12.3", ltx: { weights: "fixture" } });
let result = { duration: 123, start: 0, comment: tagged };
let onProbe;
let refreshes = 0;
let attempts = 0, sweptDuringFailure = false;
let busyProbeFile;
const snapshotPath = path.join(root, "catalog.json");
const catalogOptions = { snapshotPath, getDb: () => db, getLibraryStamp: () => refreshes,
  incomingRoots: [], libraryRoots: [root], coverUrl: () => "",
  videoProbeService: { probeCachedAsync: async ({ path }) => {
    if (path === busyProbeFile) throw Object.assign(new Error("fixture video probe busy"), { code: "PROBE_BUSY" });
    return path === output ? { width: 3840, height: 2160 } : null;
  } } };
const catalog = createLtxCatalogService(catalogOptions);
const indexer = createLocalLtxIndexer({ getDb() {
    if (attempts === 1) sweptDuringFailure = true;
    return db;
  }, roots: [root], videoExtensions: [".mkv", ".mp4"],
  relativeFromRoot: (file) => path.relative(root, file),
  probe: async (file) => {
    if (file === original) return { duration: 123, start: 0 };
    onProbe?.();
    return result;
  },
  onIndexChanged() {
    if (++attempts === 1) throw new Error("synthetic catalog failure");
    refreshes++;
  }
});
const seed = db.prepare(`INSERT INTO local_files (work_id,local_work_id,file_id,file_type,file_path,name,size,sort_order)
  VALUES (7,1,?,'video',?,?,?,0)`);

try {
  await verifySnapshotReplacement();
  await verifySnapshotReceiptReadFailure();
  await verifyPublishedSnapshotLinks();
  await verifyIntakeMetadataSnapshot();
  await verifyCatalogActorFallback();
  await verifyLibraryAvailability();
  await verifyAMarkerProjection();
  await verifyDownloadCatalogRead();
  fs.writeFileSync(original, "fixture source");
  seed.run("original", original, path.basename(original), fs.statSync(original).size);
  fs.writeFileSync(output, "fixture converted output");
  const link = `ed2k://|file|AB-123.mp4|${fs.statSync(output).size}|00112233445566778899aabbccddeeff|/`;
  fs.writeFileSync(snapshotPath, JSON.stringify({ schema_version: 1, items: [{ code: "AB-123", links: [link] }] }));
  const beforeIndexing = await catalog.read();
  assert.equal(beforeIndexing.items[0].local.library, 1);
  assert.equal(beforeIndexing.items[0].links[0].sizeMatch, false);
  assert.equal(await catalog.read(), beforeIndexing, "unchanged catalog and index revisions reuse the projection");
  assert.equal(await indexer.indexOutput(output), "waiting", "a still-settling output is deferred");
  fs.utimesSync(output, old, old);
  result = { ...result, duration: 20 };
  assert.equal(await indexer.indexOutput(output), "skipped", "a partial render cannot attach to the full video");
  result = { duration: 123, start: 0, comment: "{}" };
  assert.equal(await indexer.indexOutput(output), "skipped", "the filename alone is insufficient to import an output");
  result.comment = tagged;
  const ambiguous = path.join(root, base + ".mp4");
  seed.run("ambiguous", ambiguous, path.basename(ambiguous), 1);
  assert.equal(await indexer.indexOutput(output), "skipped", "the source must resolve to one index row");
  db.exec("DELETE FROM local_files WHERE file_id='ambiguous'");

  db.exec(`CREATE TRIGGER simulate_reserved_target BEFORE INSERT ON local_files
    BEGIN SELECT raise(abort, 'fixture path reserved'); END`);
  await assert.rejects(indexer.indexOutput(output), /fixture path reserved/);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='intake_video_playback_ids'").get(), undefined,
    "the failed append also rolls back playback ID pinning");
  db.exec("DROP TRIGGER simulate_reserved_target");

  const unambiguousSource = path.join(root, "AB-789.mkv");
  const survivingOutput = path.join(root, "AB-789" + LOCAL_LTX_OUTPUT_SUFFIX);
  const conflictingOutput = path.join(root, "AB-789" + LOCAL_LTX_LEGACY_SUFFIX);
  db.prepare("INSERT INTO local_works (id,matched_by,local_path) VALUES (3,'local_full_scan',?)").run(unambiguousSource);
  db.prepare(`INSERT INTO local_files (work_id,local_work_id,file_id,file_type,file_path,name,size,sort_order)
    VALUES (9,3,'ambiguous-original','video',?,?,25,0)`).run(unambiguousSource, path.basename(unambiguousSource));
  for (const candidate of [survivingOutput, conflictingOutput]) {
    fs.writeFileSync(candidate, "fixture competing LTX output");
    fs.utimesSync(candidate, old, old);
  }

  // The output already existed before startup, so the sweep must find it without a new filesystem event.
  indexer.start();
  const deadline = Date.now() + 23_000;
  while (refreshes === 0 && Date.now() < deadline) await delay(100);
  assert(sweptDuringFailure, "failed library publication must not abort the directory sweep");
  assert.equal(attempts, 2, "retry publication on the next tick without waiting for another file");
  assert.equal(refreshes, 1);
  assert.ok((await catalog.readLocalMedia("AB-123")).copies.some(({ width }) => width === 3840),
    "the media endpoint sees indexed changes before a catalog refresh");
  const afterIndexing = await catalog.read();
  assert.equal(afterIndexing.items[0].local.library, 2);
  assert.equal(afterIndexing.items[0].local.ltxLocal, 1);
  assert.equal(afterIndexing.items[0].links[0].sizeMatch, true);
  await verifyJasnaParameters();
  busyProbeFile = original;
  const runtime = createCatalogRuntime({ ltx: { ...catalogOptions, requireLocalAdmin: () => true },
    sendJson: (res, status, value) => Object.assign(res, { status, value }) });
  async function routeMedia(query) {
    const response = {};
    assert.equal(await runtime.routeApi({ method: "GET" }, response, new URL(`http://fixture/api/fanhao/ltx/local-media?code=AB-123${query}`)), true);
    return response;
  }
  assert.equal((await routeMedia("")).status, 503, "existing consumers keep the complete-response contract");
  const partialResponse = await routeMedia("&partial=1");
  assert.equal(partialResponse.status, 200);
  const { copies: partialMedia } = partialResponse.value;
  assert.equal(partialMedia.length, 2);
  assert.ok(partialMedia.some(({ width, probeBusy, marked, ltxLocal }) =>
    width === null && probeBusy === true && marked === false && ltxLocal === false));
  assert.ok(partialMedia.some(({ width, height, marked, ltxLocal }) =>
    width === 3840 && height === 2160 && marked === true && ltxLocal === true),
    "a measured local LTX copy should retain its file markers even when another probe is busy");
  busyProbeFile = undefined;
  assert.equal(await indexer.indexOutput(output), "skipped", "retries never duplicate the file");
  const rows = db.prepare("SELECT * FROM local_files WHERE work_id=7 ORDER BY sort_order").all();
  assert.deepEqual(rows.map(({ work_id, local_work_id, file_path }) => [work_id, local_work_id, file_path]), [[7, 1, original], [7, 1, output]]);
  assert.equal(rows[1].playable, 1);
  const pins = db.prepare("SELECT file_id,public_id FROM intake_video_playback_ids ORDER BY public_id").all();
  assert.deepEqual({ ...pins[0] }, { file_id: "original", public_id: "7-1" });
  assert.match(pins[1].public_id, /^7-ltx-[\da-f]{20}$/);
  assert.equal(fs.readFileSync(original, "utf8"), "fixture source");
  assert.equal(fs.readFileSync(output, "utf8"), "fixture converted output");

  const ambiguousSourcePath = db.prepare("SELECT local_path FROM local_works WHERE id=3");
  assert.equal(ambiguousSourcePath.get().local_path, unambiguousSource, "the startup sweep must not choose between two outputs");
  fs.unlinkSync(conflictingOutput);
  if (process.platform === "win32") {
    const retryDeadline = Date.now() + 13_000;
    while (ambiguousSourcePath.get().local_path === unambiguousSource && Date.now() < retryDeadline) await delay(100);
  } else {
    assert.equal(await indexer.indexOutput(survivingOutput), "replaced");
  }
  assert.equal(ambiguousSourcePath.get().local_path, survivingOutput,
    "removing a competing output must retry the surviving output before the next scheduled sweep");

  const subtitle = path.join(root, base + ".zh-CN.srt");
  fs.writeFileSync(subtitle, "fixture subtitle");
  db.prepare(`INSERT INTO local_files (work_id,local_work_id,file_type,file_id,file_path,name) VALUES (7,1,'info','subtitle',?,?)`)
    .run(subtitle, path.basename(subtitle));
  const beforeReplacement = refreshes;
  fs.unlinkSync(original);
  if (process.platform === "win32") {
    const replacementDeadline = Date.now() + 18_000;
    while (refreshes === beforeReplacement && Date.now() < replacementDeadline) await delay(100);
    assert.equal(refreshes, beforeReplacement + 1, "an original-file removal event promotes the indexed LTX output");
  } else {
    assert.equal(await indexer.indexOutput(output), "replaced");
  }
  await indexer.stop();
  const remaining = db.prepare("SELECT id,file_id,file_path FROM local_files WHERE work_id=7 AND file_type='video'").all();
  assert.deepEqual(remaining.map(row => ({ ...row })), [{ id: rows[0].id, file_id: rows[1].file_id, file_path: output }]);
  assert.deepEqual(db.prepare("SELECT public_id FROM intake_video_playback_ids WHERE work_id=7").all().map(pin => pin.public_id), ["7-1"]);
  assert.equal(db.prepare("SELECT file_path FROM local_files WHERE file_id='subtitle'").get().file_path, subtitle);
  assert.equal(fs.readFileSync(subtitle, "utf8"), "fixture subtitle");
  assert.equal(await indexer.indexOutput(output), "skipped", "a replacement is idempotent");

  const missing = path.join(root, "AB-456.mp4");
  const legacy = path.join(root, "AB-456" + LOCAL_LTX_LEGACY_SUFFIX);
  const alternate = path.join(root, "AB-456" + LOCAL_LTX_OUTPUT_SUFFIX);
  db.prepare("INSERT INTO local_works (id,matched_by,local_path) VALUES (2,'local_full_scan',?)").run(missing);
  db.prepare(`INSERT INTO local_files (work_id,local_work_id,file_id,file_type,file_path,name,size,sort_order,modified_at)
    VALUES (8,2,'missing','video',?,?,25,0,?)`).run(missing, path.basename(missing), old.toISOString());
  fs.writeFileSync(legacy, "fixture plain LTX output");
  fs.utimesSync(legacy, old, old);
  fs.writeFileSync(alternate, "another output");
  assert.equal(await indexer.indexOutput(legacy), "skipped", "two candidate outputs cannot silently choose a replacement");
  fs.unlinkSync(alternate);
  db.exec(`CREATE TABLE video_probe_cache (file_path TEXT, source_size INTEGER, source_mtime TEXT, schema_version INTEGER,
    status TEXT, probe_json TEXT, updated_at TEXT)`);
  db.prepare(`INSERT INTO video_probe_cache VALUES (?,25,?,1,'ok','{"duration":123}',?)`)
    .run(missing, `library:${old.toISOString()}`, old.toISOString());
  result = { duration: 20, start: 0 };
  assert.equal(await indexer.indexOutput(legacy), "skipped", "the old probe duration can reject a partial replacement");
  result.duration = 123;
  onProbe = () => fs.writeFileSync(missing, "source came back");
  assert.equal(await indexer.indexOutput(legacy), "waiting", "a reappearing original cancels the pending replacement");
  onProbe = null;
  fs.unlinkSync(missing);
  assert.equal(await indexer.indexOutput(legacy), "replaced", "a finished plain -LTX file may replace an already-missing original on first sight");
  assert.equal(db.prepare("SELECT local_path FROM local_works WHERE id=2").get().local_path, legacy);
  assert.equal(db.prepare("SELECT public_id FROM intake_video_playback_ids WHERE work_id=8").get().public_id, "8-1");

  const renamed = path.join(root, "other" + LOCAL_LTX_OUTPUT_SUFFIX);
  fs.writeFileSync(renamed, "unbound output");
  fs.utimesSync(renamed, old, old);
  assert.equal(await indexer.indexOutput(renamed), "skipped", "an unbound output cannot create a work");
  console.log("Local LTX verified: snapshot replacement retry and freshness, metadata reuse, bounded download scans, startup catch-up, catalog freshness, conflict removal, source-loss races, duration, exact ownership, idempotence and playback IDs");
} finally {
  await indexer.stop();
  db.close();
  temporary.cleanup();
}

async function verifyJasnaParameters() {
  const comment = JSON.stringify({ jasna: "0.13.1", schema: 1, secret: "ignored",
    ltx: { weights: "D:\\private\\ltx-restore-alpha2-distill4-int8.safetensors", weights_release: "0.13.0",
      window_hop: 104, large_canvas: false, seed: 0, super_res: { quality: "high" }, basicvsrpp_below: { percent: 9 } },
    detection: { model: "rfdetr-v6", threshold: 0.19999999999999996, scene_cuts: true },
    output: { frame_generation: "none", encoder: "hevc_nvenc", encoder_options: { cq: "28", preset: "p5" } } });
  const expected = { version: "0.13.1", weights: "ltx-restore-alpha2-distill4-int8.safetensors", release: "0.13.0",
    model: "alpha2", steps: 4, precision: "int8", windowHop: 104, largeCanvas: false, seed: 0, basicVsr: 9, superRes: "high",
    detector: "rfdetr-v6", threshold: 0.2, sceneCuts: true, frameGeneration: "none", encoder: "hevc_nvenc", cq: 28, preset: "p5" };
  assert.deepEqual(parseJasnaComment(comment), expected);
  const undistilled = parseJasnaComment(comment.replace("alpha2-distill4-int8", "alpha1-int8"));
  assert.equal(undistilled.model, "alpha1");
  assert.equal(undistilled.precision, "int8");
  assert.equal(undistilled.steps, undefined, "a weight without a distill count does not imply a step count");
  for (const invalid of [null, "null", "{", "ordinary comment", '{"jasna":"0.13.1"}', comment.padEnd(40000)]) {
    assert.equal(parseJasnaComment(invalid), null);
  }
  const stat = fs.statSync(output);
  const video = { id: "jasna-output", name: path.basename(output), path: output, size: stat.size, modifiedAt: stat.mtime.toISOString() };
  const untagged = { ...video, id: "untagged", path: original, size: fs.statSync(original).size,
    modifiedAt: fs.statSync(original).mtime.toISOString(), name: "old-LTX.mkv" };
  const library = { worksById: new Map([["7", { videos: [video, untagged,
    { ...video, name: "ordinary.mp4" }, { ...video, size: 500 }, { ...video, path: path.join(root, "..", "outside.mp4") }] }]]) };
  const cacheDb = new DatabaseSync(":memory:");
  const cache = createVideoProbeCacheService({ getDb: () => cacheDb });
  const signature = { size: video.size, cacheMtime: "library:" + video.modifiedAt };
  cache.set(video, signature, { width: 1920, height: 1080 });
  let reads = 0, changed = 0;
  const probes = createVideoProbeService({ directVideoExts: new Set([".mp4"]), persistentCache: cache, ffprobePath: "fixture",
    execFileFn(exe, args, options, callback) {
      reads++;
      assert.ok(args.includes("format=duration:format_tags=comment"));
      const tags = args.at(-1) === output ? { comment } : { COMMENT: "unrelated" };
      callback(null, JSON.stringify({ streams: [{ codec_type: "video", width: 1920, height: 1080 }], format: { tags } }));
    } });
  try {
    const options = { getLibrary: () => library, roots: [root], signal: new AbortController().signal,
      videoProbeService: probes, onMetadataChanged: () => changed++ };
    const busy = { async probeCachedAsync() { throw Object.assign(new Error("busy"), { code: "PROBE_BUSY" }); } };
    assert.deepEqual(await backfillJasna({ ...options, videoProbeService: busy }), { busy: true });
    assert.equal(video.jasna, undefined);
    await backfillJasna(options);
    assert.equal(reads, 2);
    assert.deepEqual(video.jasna, expected);
    assert.equal(untagged.jasna, null);
    assert.equal(changed, 1);
    assert.deepEqual(cache.get(video, signature).value.jasna, expected);
    probes.clearCache();
    delete untagged.jasna;
    delete video.jasna;
    await backfillJasna(options);
    assert.equal(reads, 2, "both inspected copies survive cache reload");
    assert.deepEqual((await probes.playInfoForFileAsync(video, video.id)).jasna, expected);
    const ltx = createLtxCatalogService({ ...catalogOptions, videoProbeService: probes,
      getLibraryWork: id => library.worksById.get(String(id)) });
    const copies = (await ltx.read()).items[0].local.copies;
    assert.deepEqual(copies.find(copy => copy.ltxLocal).jasna, expected);
    assert.deepEqual((await ltx.readLocalMedia("AB-123")).copies.find(copy => copy.ltxLocal).jasna, expected);
    const busyCatalog = createLtxCatalogService({ ...catalogOptions, videoProbeService: busy,
      getLibraryWork: id => library.worksById.get(String(id)) });
    const partial = await busyCatalog.readLocalMedia("AB-123", { allowPartial: true });
    assert.deepEqual(partial.copies.find(copy => copy.ltxLocal).jasna, expected);
    assert.ok(!JSON.stringify(copies).includes("private"));
  } finally { await probes.stop(); cacheDb.close(); }
}

async function verifySnapshotReplacement() {
  const folder = path.join(root, "snapshot-replacement");
  const file = path.join(folder, "catalog.json");
  fs.mkdirSync(folder);
  const oldTime = "2026-01-01T00:00:00.000Z";
  const link = "magnet:?xt=fixture";
  const item = (code, title = code) => ({ code, title, links: [link] });
  const initial = JSON.stringify({ schema_version: 1, fetched_at: oldTime, items: [item("SYNC-701")] });
  fs.writeFileSync(file, initial);
  const proposal = { items: [item("SYNC-702")] };
  const { rename } = fsp;
  const service = createLtxCatalogService({ snapshotPath: file });
  let attempts = 0, mode = "brief";
  let externalContents;
  fsp.rename = async (source, target) => {
    if (target !== file || !path.basename(source).startsWith(".ltx-")) return rename(source, target);
    attempts++;
    if (mode === "brief" && attempts > 1) return rename(source, target);
    if (mode === "external" && attempts === 1) {
      const replacement = path.join(folder, "external.json");
      await fsp.writeFile(replacement, externalContents);
      await rename(replacement, file);
    }
    if (mode === "external" && attempts > 1) return rename(source, target);
    if (mode === "stop") setTimeout(() => service.beginStop(), 1);
    throw Object.assign(new Error("fixture snapshot sharing violation"), { code: "EBUSY" });
  };
  const assertNoTemp = () => assert.deepEqual(fs.readdirSync(folder), ["catalog.json"]);
  try {
    assert.deepEqual(await service.sync(proposal), { ok: true });
    assert.equal(attempts, 2, "a brief sharing violation is retried");
    assert.equal((await service.findIntakeMetadata("SYNC-702")).title, "SYNC-702");
    assertNoTemp();

    const saved = await fsp.readFile(file, "utf8");
    mode = "persistent";
    attempts = 0;
    await assert.rejects(service.sync({ items: [item("SYNC-703")] }), /无法替换本地快照/);
    assert.ok(attempts > 1 && attempts <= 6, "sharing violation retries are bounded");
    assert.equal(await fsp.readFile(file, "utf8"), saved);
    assertNoTemp();

    externalContents = JSON.stringify({ schema_version: 1, fetched_at: "2026-01-02T00:00:00.000Z", items: [item("SYNC-704")] });
    mode = "external";
    attempts = 0;
    await assert.rejects(service.sync({ baseFetchedAt: JSON.parse(saved).fetched_at, catalog: { items: [item("SYNC-705")] } },
      { recent: true }), { statusCode: 409 });
    assert.equal(attempts, 1, "recent sync cannot retry after another writer changes its base");
    assert.equal(await fsp.readFile(file, "utf8"), externalContents);
    assertNoTemp();

    const externalId = "a".repeat(32);
    externalContents = JSON.stringify({ schema_version: 1, fetched_at: "2026-01-03T00:00:00.000Z",
      items: [item("SYNC-706")], sync_receipts: [{ id: externalId, added: 1 }] });
    mode = "external";
    attempts = 0;
    await assert.rejects(service.sync(proposal, { operationId: "b".repeat(32) }),
      { statusCode: 409, publicCode: "ltx-snapshot-changed" }, "a full sync without a client version must not replace an intervening snapshot when it retries");
    assert.equal(attempts, 1);
    assert.equal(await fsp.readFile(file, "utf8"), externalContents);
    assert.deepEqual(await service.findCommittedSyncReceipt(externalId), { state: "succeeded", added: 1 });
    assertNoTemp();

    mode = "stop";
    attempts = 0;
    await assert.rejects(service.sync(proposal), /正在停止/);
    assert.equal(attempts, 1);
    assert.equal(await fsp.readFile(file, "utf8"), externalContents);
    assertNoTemp();
  } finally {
    fsp.rename = rename;
    await service.stop();
  }
}

async function verifySnapshotReceiptReadFailure() {
  const file = path.join(root, "unreadable-receipts.json");
  const previousId = "1".repeat(32);
  const nextId = "2".repeat(32);
  const prior = JSON.stringify({ schema_version: 1, fetched_at: "2026-01-01T00:00:00.000Z",
    items: [{ code: "SYNC-707", links: ["magnet:?xt=prior"] }], sync_receipts: [{ id: previousId, added: 1 }] });
  await fsp.writeFile(file, prior);
  const service = createLtxCatalogService({ snapshotPath: file });
  const replacement = { items: [{ code: "SYNC-708", links: ["magnet:?xt=next"] }] };
  const { open } = fsp;
  let unreadable = true;
  fsp.open = async (target, ...options) => {
    if (target === file && unreadable) throw Object.assign(new Error("fixture snapshot I/O failure"), { code: "EIO" });
    return open(target, ...options);
  };
  try {
    await assert.rejects(service.sync(replacement), { statusCode: 503 },
      "a full sync cannot overwrite a valid snapshot whose receipt history could not be read");
    assert.equal(await fsp.readFile(file, "utf8"), prior);
    unreadable = false;
    assert.deepEqual(await service.sync(replacement, { operationId: nextId }), { ok: true });
    assert.deepEqual(await service.findCommittedSyncReceipt(previousId), { state: "succeeded", added: 1 });
    assert.equal((await service.findCommittedSyncReceipt(nextId)).state, "succeeded");
  } finally {
    fsp.open = open;
    await service.stop();
  }
}

async function verifyPublishedSnapshotLinks() {
  const file = path.join(root, "published-links.json");
  const fixtureHash = "00112233445566778899aabbccddeeff";
  const unusable = [
    "ed2k://|file|truncated.mp4",
    `ed2k://|file|empty.mp4|0|${fixtureHash}|/`,
    `ed2k://|file|oversized.mp4|9007199254740992|${fixtureHash}|/`
  ];
  const pending = "magnet:?xt=fixture-pending";
  const valid = `ed2k://|file|SYNC-711-LTX.mp4|1024|${fixtureHash}|/`;
  const baseline = JSON.stringify({ schema_version: 1, items: [{ code: "SYNC-710", links: [valid] }] });
  await fsp.writeFile(file, baseline);
  const service = createLtxCatalogService({ ...catalogOptions, snapshotPath: file });

  await assert.rejects(service.sync({ items: [{ code: "SYNC-711", links: [...unusable, pending], pending_links: [pending] }] }),
    { statusCode: 422 }, "full sync must not replace a browsable snapshot with links that would all be hidden");
  assert.equal(await fsp.readFile(file, "utf8"), baseline);

  await service.sync({ items: [{ code: "SYNC-711", links: [...unusable, valid, pending], pending_links: [pending] }] });
  const stored = JSON.parse(await fsp.readFile(file, "utf8"));
  assert.deepEqual(stored.items[0].links, [valid], "valid published eD2k links are retained alongside malformed and pending candidates");
  assert.deepEqual((await service.read()).items[0].links.map(({ url, size }) => [url, size]), [[valid, 1024]]);
  assert.equal((await service.findIntakeMetadata("SYNC-711", { name: "SYNC-711-LTX.mp4", size: 1024 })).matchesFile, true);

  const recent = { baseFetchedAt: stored.fetched_at, catalog: { items: [{ code: "SYNC-712", links: unusable }] } };
  assert.deepEqual(await service.sync(recent, { recent: true }), { ok: true, added: 1 }, "recent sync can still add an entry without any published resource");
  assert.deepEqual(JSON.parse(await fsp.readFile(file, "utf8")).items[1].links, []);
}

async function verifyIntakeMetadataSnapshot() {
  const file = path.join(root, "metadata-snapshot.json");
  const link = "ed2k://|file|META-701-LTX.mp4|1024|00112233445566778899aabbccddeeff|/";
  const items = Array.from({ length: 120 }, (_, index) => ({
    code: `META-${700 + index}`, title: "Original fixture", actors: ["Fixture person"], links: [link]
  }));
  const snapshot = (entries) => JSON.stringify({ schema_version: 1, items: entries });
  fs.writeFileSync(file, snapshot([...items, { code: "META_700" }]));
  const service = createLtxCatalogService({ snapshotPath: file, getDb: () => assert.fail("metadata must not query the local index") });
  const { open, readFile } = fsp;
  let reads = 0, readGate, failNext = false;
  fsp.readFile = async (target, ...args) => {
    if (target === file) reads++;
    return readFile(target, ...args);
  };
  fsp.open = async (target, ...args) => {
    const handle = await open(target, ...args);
    if (target !== file) return handle;
    const readContents = handle.readFile.bind(handle);
    handle.readFile = async (...options) => {
      reads++;
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error("fixture snapshot read unavailable"), { code: "EIO" });
      }
      const contents = await readContents(...options);
      if (readGate) {
        const gate = readGate;
        readGate = null;
        gate.started.resolve();
        await gate.release.promise;
      }
      return contents;
    };
    return handle;
  };
  async function replace(title) {
    const replacement = `${file}.replacement`;
    await fsp.writeFile(replacement, snapshot([{ ...items[1], title }]));
    await fsp.rename(replacement, file);
  }
  try {
    const cold = await Promise.all(items.slice(0, 3).map(({ code }) => service.findIntakeMetadata(code)));
    assert.equal(cold[0], null, "a malformed row with the same normalized code still makes the lookup ambiguous");
    assert.equal(cold[1].title, "Original fixture");
    for (const { code } of items.slice(3)) assert.equal((await service.findIntakeMetadata(code)).title, "Original fixture");
    assert.equal(reads, 1, "120 lookups use one indexed read of an unchanged snapshot");
    assert.equal((await service.findIntakeMetadata("meta_701", { size: 1024, name: "META-701-ltx.mp4" })).matchesFile, true);
    assert.equal((await service.findIntakeMetadata("META-701", { size: 1024, name: "other.mp4" })).matchesFile, false);

    await replace("Prior fixture");
    const held = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    readGate = held;
    const pending = service.findIntakeMetadata("META-701");
    try {
      await Promise.race([held.started.promise, pending.then(() => assert.fail("expected a pinned snapshot read"))]);
      if (process.platform === "win32") {
        // Replacing an open destination fails on Windows, but a writer can still change that file in place.
        await fsp.writeFile(file, snapshot([{ ...items[1], title: "Newer fixture with different size" }]));
      } else await replace("Newer fixture with different size");
      assert.equal((await service.findIntakeMetadata("META-701")).title, "Newer fixture with different size");
    } finally {
      held.release.resolve();
      await pending;
    }
    if (process.platform === "win32") {
      assert.equal((await pending).title, "Newer fixture with different size", "a read interrupted by an in-place write must retry");
    }
    const afterRace = reads;
    assert.equal((await service.findIntakeMetadata("META-701")).title, "Newer fixture with different size");
    assert.equal(reads, afterRace, "the older read cannot evict the newer index");

    await replace("Retried fixture");
    failNext = true;
    await assert.rejects(service.findIntakeMetadata("META-701"), /无法读取 LTX 本地快照/);
    assert.equal((await service.findIntakeMetadata("META-701")).title, "Retried fixture");
    await service.sync({ items: [{ ...items[1], title: "Synced fixture" }] });
    assert.equal((await service.findIntakeMetadata("META-701")).title, "Synced fixture");
    await fsp.writeFile(file, "{unfinished");
    await assert.rejects(service.findIntakeMetadata("META-701"), /无法读取 LTX 本地快照/);
    await replace("Repaired fixture");
    assert.equal((await service.findIntakeMetadata("META-701")).title, "Repaired fixture");
  } finally {
    fsp.open = open;
    fsp.readFile = readFile;
  }
}

async function verifyCatalogActorFallback() {
  const snapshot = path.join(root, "catalog-actor-fallback.json");
  const link = "magnet:?xt=fixture";
  const items = [
    { code: "META_901", links: [link], waiting: true },
    { code: "META-902", links: [link], actors: ["", "   ", null], waiting: true },
    { code: "META-903", links: [link], actors: ["Catalog Actor", "Restricted Actor"] },
    { code: "META-904", links: [link], waiting: true },
    { code: "META-905", links: [link], waiting: true }
  ];
  await fsp.writeFile(snapshot, JSON.stringify({ schema_version: 1, items }));
  const fixtureDb = new DatabaseSync(":memory:");
  try {
    fixtureDb.exec(`
      CREATE TABLE works (id INTEGER PRIMARY KEY, code_search TEXT);
      INSERT INTO works VALUES (1, 'meta901'), (2, 'meta902'), (3, 'meta903'),
        (4, 'meta904'), (5, 'meta904'), (6, 'meta9050');
      CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT, display_name TEXT);
      INSERT INTO people VALUES (1, 'First Actor', 'First Display Name'), (2, 'Second Actor', ' '),
        (3, 'Restricted Actor', 'First Display Name'), (4, 'Fixture Director', NULL), (5, 'Former Alias', NULL);
      CREATE TABLE person_aliases (person_id INTEGER, alias TEXT);
      INSERT INTO person_aliases VALUES (2, 'Catalog Actor'), (5, 'catalog  actor');
      CREATE TABLE person_redirects (source_id INTEGER PRIMARY KEY, target_id INTEGER);
      INSERT INTO person_redirects VALUES (5, 2);
      CREATE TABLE work_people (work_id INTEGER, person_id INTEGER, role TEXT, sort_order INTEGER);
      INSERT INTO work_people VALUES (1, 2, 'actor', 2), (1, 1, 'actor', 1),
        (1, 3, 'actor', 3), (1, 4, 'director', 0), (2, 2, 'actor', 0), (3, 1, 'actor', 0),
        (4, 1, 'actor', 0), (6, 2, 'actor', 0);
      CREATE TABLE local_works (id INTEGER PRIMARY KEY, local_path TEXT);
      CREATE TABLE local_files (file_path TEXT, file_id TEXT, size INTEGER, modified_at TEXT,
        work_id INTEGER, local_work_id INTEGER, file_type TEXT, ext TEXT);
    `);
    let metadataRevision = 0;
    const linkChecks = [];
    const service = createLtxCatalogService({ ...catalogOptions, snapshotPath: snapshot, getDb: () => fixtureDb,
      getLibraryStamp: () => metadataRevision, hasLibraryWork: (id) => ["1", "3", "4"].includes(id),
      normalizePersonName: (value) => String(value || "").toLowerCase().replace(/\s+/g, ""),
      createPersonLinkCheck: () => (id) => {
        linkChecks.push(id);
        return id !== "3";
      } });
    const result = await service.read();
    assert.deepEqual(result.items.map(({ actors }) => actors), [
      ["First Display Name", "Second Actor"], ["Second Actor"], ["Catalog Actor", "Restricted Actor"], [], []
    ], "catalog actor fallback matches one normalized code, preserves upstream actors and keeps local actor order");
    assert.deepEqual(result.items.map(({ libraryWorkId }) => libraryWorkId), ["1", undefined, "3", undefined, undefined],
      "a work link requires an unambiguous exact code whose detail page exists in the library");
    assert.deepEqual(result.actorPersonIds, { "Second Actor": "2", "Catalog Actor": "2" },
      "redirected aliases share the canonical profile, while ambiguous or out-of-scope people are left unresolved");
    assert.deepEqual(linkChecks, ["2", "3"], "scope is checked once per unambiguous canonical match");
    assert.equal(result.items[0].waiting, true);
    assert.equal(result.items[0].links[0].url, link);
    assert.equal(await service.read(), result);
    fixtureDb.exec("UPDATE people SET display_name = 'Second Display Name' WHERE id = 2");
    metadataRevision++;
    assert.deepEqual((await service.read()).items[1].actors, ["Second Display Name"],
      "local people changes refresh the cached catalog without reimporting the snapshot");
    assert.deepEqual(JSON.parse(await fsp.readFile(snapshot, "utf8")).items, items);
  } finally {
    fixtureDb.close();
  }
}

async function verifyLibraryAvailability() {
  const library = path.join(root, "catalog-library");
  const nested = path.join(library, "configured-root");
  const inbox = path.join(root, "catalog-inbox");
  const snapshot = path.join(root, "catalog-availability.json");
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(inbox);
  const indexed = path.join(nested, "AB-123.mp4");
  const otherIndexed = path.join(library, "AB-456.mp4");
  const download = path.join(inbox, "AB-789.mp4");
  const bytes = "fixture video";
  for (const file of [indexed, otherIndexed, download]) fs.writeFileSync(file, bytes);
  const items = ["AB-123", "AB-456", "AB-789"].map((code) => ({
    code, links: [`ed2k://|file|${code}.mp4|${bytes.length}|00112233445566778899aabbccddeeff|/`]
  }));
  fs.writeFileSync(snapshot, JSON.stringify({ schema_version: 1, items }));
  const fixtureDb = new DatabaseSync(":memory:");
  try {
    fixtureDb.exec(`CREATE TABLE works (id INTEGER PRIMARY KEY, code_search TEXT);
      INSERT INTO works VALUES (1, 'ab123'), (2, 'ab456');
      CREATE TABLE local_works (id INTEGER PRIMARY KEY, local_path TEXT);
      CREATE TABLE local_files (file_path TEXT, file_id TEXT, size INTEGER, modified_at TEXT,
        work_id INTEGER, local_work_id INTEGER, file_type TEXT, ext TEXT);`);
    const insert = fixtureDb.prepare("INSERT INTO local_files VALUES (?,?,?,NULL,?,?,'video','.mp4')");
    [indexed, otherIndexed].forEach((file, index) => insert.run(file, String(index), bytes.length, index + 1, index + 1));
    const service = createLtxCatalogService({ snapshotPath: snapshot, getDb: () => fixtureDb, getLibraryStamp: () => 0,
      incomingRoots: [inbox], libraryRoots: [library, nested, path.join(root, "unused-offline-root")], coverUrl: () => "" });
    const summary = ({ items, libraryChecked, downloadsChecked }) => ({ libraryChecked, downloadsChecked,
      copies: items.map(({ local, links }) => [local.library, local.downloads, links[0].sizeMatch]) });
    const deferred = createLtxCatalogService({ snapshotPath: snapshot, getDb: () => fixtureDb, getLibraryStamp: () => 0,
      incomingRoots: [inbox], libraryRoots: [library, nested], coverUrl: () => "",
      resolveCovers(ids) { return new Map(ids.map((id) => [String(id), [`/media/core-image/${id}?v=fixture`]])); } });
    const sidecar = path.join(nested, "AB-123.zh.srt");
    fixtureDb.prepare("INSERT INTO local_files VALUES (?, 'sub', 10, NULL, 1, 1, 'info', '.srt')").run(sidecar);
    const originalIo = { stat: fsp.stat, lstat: fsp.lstat, readdir: fsp.readdir };
    const reads = [];
    let preview;
    try {
      for (const [name, read] of Object.entries(originalIo)) {
        fsp[name] = (target, ...args) => {
          if (target !== snapshot) reads.push(name);
          return read(target, ...args);
        };
      }
      preview = await deferred.read({ view: "index" });
      assert.equal(await deferred.read({ view: "index" }), preview);
    } finally {
      Object.assign(fsp, originalIo);
    }
    assert.deepEqual(reads, [], "the index reads neither media nor download directories");
    assert.equal(preview.localPending, true);
    assert.deepEqual(summary(preview), { libraryChecked: false, downloadsChecked: false,
      copies: [[1, 0, true], [1, 0, true], [0, 0, false]] });
    assert.equal(preview.items[0].coverUrl, "/media/work/1/cover");
    assert.equal(preview.items[0].local.copies[0].hasChineseSidecar, true);
    const verified = await deferred.read({ view: "details" });
    assert.equal(verified.snapshotVersion, preview.snapshotVersion);
    assert.ok(verified.libraryChecked && verified.downloadsChecked);
    assert.equal(verified.details[0].coverUrl, "/media/core-image/1?v=fixture");
    assert.equal(verified.details[0].local.copies[0].hasChineseSidecar, false);
    assert.equal(verified.details[2].local.downloads, 1);
    assert.equal(preview.items[0].local.copies[0].hasChineseSidecar, true, "the published preview stays immutable");
    assert.equal((await deferred.read({ view: "index" })).localPending, undefined, "a verified LTX projection is reusable");
    fixtureDb.exec("DELETE FROM local_files WHERE file_id='sub'");
    const online = await service.read();
    assert.deepEqual(summary(online), { libraryChecked: true, downloadsChecked: true,
      copies: [[1, 0, true], [1, 0, true], [0, 1, true]] });
    assert.equal(await service.read(), online, "stable root availability reuses the projection");

    fs.unlinkSync(indexed);
    fs.rmdirSync(nested);
    const offline = await service.read({ refresh: true });
    assert.deepEqual(summary(offline), { libraryChecked: false, downloadsChecked: true,
      copies: [[0, 0, false], [1, 0, true], [0, 1, true]] }, "an unavailable configured root leaves healthy data visible");
    assert.equal(await service.read(), offline, "an unchanged offline root can reuse the incomplete projection");

    fs.mkdirSync(nested);
    fs.writeFileSync(indexed, bytes);
    assert.deepEqual(summary(await service.read()), summary(online), "an ordinary read discovers the mounted root again");

    fs.unlinkSync(indexed);
    assert.deepEqual(summary(await service.read({ refresh: true })), { libraryChecked: true, downloadsChecked: true,
      copies: [[0, 0, false], [1, 0, true], [0, 1, true]] }, "a missing copy in an available root is a complete check");
    fs.rmdirSync(nested);
    assert.equal((await service.read()).libraryChecked, false, "an ordinary read also notices a newly unavailable root");

    const { lstat, stat } = fsp;
    let remounted = false;
    fsp.lstat = async (file, ...options) => {
      try { return await lstat(file, ...options); }
      catch (error) {
        if (file === indexed && error.code === "ENOENT" && !remounted) {
          fs.mkdirSync(nested);
          fs.writeFileSync(indexed, bytes);
          remounted = true;
        }
        throw error;
      }
    };
    try {
      const interrupted = summary(await service.read({ refresh: true }));
      assert.equal(remounted, true);
      assert.deepEqual(interrupted, { libraryChecked: false, downloadsChecked: true,
        copies: [[0, 0, false], [1, 0, true], [0, 1, true]] }, "a root returning during the file scan leaves the result incomplete");
    } finally {
      fsp.lstat = lstat;
    }
    assert.deepEqual(summary(await service.read()), summary(online), "the remount during a scan cannot cache missing copies");

    async function readDuringCatalogChange(change) {
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      let held = false;
      fsp.stat = async (file, ...options) => {
        const result = await stat(file, ...options);
        if (file === nested && !held) {
          held = true;
          started.resolve();
          await release.promise;
        }
        return result;
      };
      const pending = service.read();
      try {
        await Promise.race([started.promise, pending.then(() => assert.fail("expected a cached root recheck"))]);
        await change();
      } finally {
        fsp.stat = stat;
        release.resolve();
        await pending;
      }
      return pending;
    }
    const internallyUpdated = await readDuringCatalogChange(() => service.sync({
      items: items.map((item) => ({ ...item, title: "New snapshot" }))
    }));
    assert.equal(internallyUpdated.items[0].title, "New snapshot", "a root recheck cannot return a catalog invalidated during sync");

    const externallyUpdated = await readDuringCatalogChange(async () => {
      const replacement = path.join(root, "catalog-availability-replacement.json");
      await fsp.writeFile(replacement, JSON.stringify({ schema_version: 1,
        items: [{ ...items[0], title: "Externally replaced snapshot" }] }));
      await fsp.rename(replacement, snapshot);
    });
    assert.equal(externallyUpdated.items[0].title, "Externally replaced snapshot",
      "a cached root recheck must return the replacement written outside the service");
    assert.notEqual(externallyUpdated.snapshotVersion, internallyUpdated.snapshotVersion);
    assert.equal(await service.read(), externallyUpdated, "the next read can reuse the confirmed replacement");
  } finally {
    fixtureDb.close();
  }
}

async function verifyAMarkerProjection() {
  const library = path.join(root, "marker-library");
  const inbox = path.join(root, "marker-inbox");
  const markedWork = path.join(library, "[a.].AB-123");
  const markedDownload = path.join(inbox, "[A].AB-123", "AB-123.mp4");
  const libraryCopy = path.join(markedWork, "video", "AB-123.mp4");
  const unmarkedDownload = path.join(inbox, "[A].AB-124.mp4");
  const renamedWork = path.join(library, "AB-123");
  const renamedCopy = path.join(renamedWork, "video", "AB-123.mp4");
  for (const file of [markedDownload, libraryCopy, unmarkedDownload]) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, "marker fixture");
  }
  const markerSnapshot = path.join(root, "marker-catalog.json");
  await fsp.writeFile(markerSnapshot, JSON.stringify({ schema_version: 1, items: ["AB-123", "AB-124"].map((code) => ({
    code, links: ["magnet:?xt=fixture"]
  })) }));
  const fixtureDb = new DatabaseSync(":memory:");
  try {
    fixtureDb.exec(`CREATE TABLE works (id INTEGER PRIMARY KEY, code_search TEXT);
      INSERT INTO works VALUES (1, 'ab123');
      CREATE TABLE local_works (id INTEGER PRIMARY KEY, local_path TEXT);
      CREATE TABLE local_files (file_path TEXT, file_id TEXT, size INTEGER, modified_at TEXT,
        work_id INTEGER, local_work_id INTEGER, file_type TEXT, ext TEXT);`);
    fixtureDb.prepare("INSERT INTO local_works VALUES (1, ?)").run(markedWork);
    fixtureDb.prepare("INSERT INTO local_files VALUES (?, 'fixture', 14, NULL, 1, 1, 'video', '.mp4')").run(libraryCopy);
    let revision = 0;
    const service = createLtxCatalogService({ snapshotPath: markerSnapshot, getDb: () => fixtureDb,
      getLibraryStamp: () => revision, incomingRoots: [inbox], libraryRoots: [library], coverUrl: () => "",
      videoProbeService: { probeCachedAsync: async () => null } });
    const first = await service.read();
    const [marked, unmarked] = first.items.map(({ local }) => local);
    assert.equal(marked.markedA, 2, "A belongs to the work folder and follows its nested library videos");
    assert.deepEqual(marked.copies.map(({ markedA }) => markedA), [true, true]);
    assert.equal(unmarked.downloads, 1);
    assert.equal(unmarked.markedA, 0, "a download filename prefix does not mark its work folder");
    assert.equal(unmarked.copies[0].markedA, false);
    assert.equal(await service.read(), first, "an unchanged index can reuse the catalog projection");

    await fsp.rename(markedWork, renamedWork);
    fixtureDb.prepare("UPDATE local_works SET local_path = ?").run(renamedWork);
    fixtureDb.prepare("UPDATE local_files SET file_path = ?").run(renamedCopy);
    revision++;
    assert.equal((await service.read()).items[0].local.markedA, 1, "an index revision refreshes the cached A membership");
    const { copies } = await service.readLocalMedia("AB-123");
    assert.deepEqual(copies.map(({ source, markedA }) => [source, markedA]), [["library", false], ["download", true]]);
  } finally {
    fixtureDb.close();
  }
}

async function verifyDownloadCatalogRead() {
  const inbox = path.join(root, "downloads");
  fs.mkdirSync(inbox);
  const content = "fixture download";
  const items = Array.from({ length: 30 }, (_, index) => {
    const code = `FAN-${700 + index}`;
    const name = code === "FAN-703" ? `${code}.part.mp4` : `${code}.mp4`;
    fs.writeFileSync(path.join(inbox, name), content);
    const link = `ed2k://|file|${name}|${content.length}|00112233445566778899aabbccddeeff|/`;
    return { code, links: [link] };
  });
  for (const marker of ["FAN-701.mp4.ARIA2", "FAN-7022.mp4.aria2", "FAN-704.mp4.checkpoint.part", "FAN-706.mp4.115chrome_progress"]) {
    fs.writeFileSync(path.join(inbox, marker), "unfinished");
  }
  fs.mkdirSync(path.join(inbox, "FAN-705.mp4.aria2"));
  const downloadSnapshot = path.join(root, "downloads-catalog.json");
  fs.writeFileSync(downloadSnapshot, JSON.stringify({ schema_version: 1, items }));
  const service = createLtxCatalogService({ snapshotPath: downloadSnapshot, getDb: () => null,
    incomingRoots: [inbox], libraryRoots: [], coverUrl: () => "",
    videoProbeService: { probeCachedAsync: async () => ({ width: 1920, height: 1080 }) } });

  const { lstat, readdir } = fsp;
  const { readdirSync } = fs;
  let seenAsync = 0, seenSync = 0, active = 0, peak = 0;
  let unreadable = "", addLateMarker = true, failMarkerRead = false;
  let mediaMarkerGate;
  fsp.readdir = async (dir, ...args) => {
    if (dir === inbox) {
      seenAsync++;
      if (failMarkerRead && !args[0]?.withFileTypes) throw Object.assign(new Error("fixture marker read unavailable"), { code: "EACCES" });
      if (mediaMarkerGate) {
        mediaMarkerGate.started.resolve();
        await mediaMarkerGate.release.promise;
      }
    }
    return readdir(dir, ...args);
  };
  fs.readdirSync = (dir, ...args) => {
    if (dir === inbox) seenSync++;
    return readdirSync(dir, ...args);
  };
  fsp.lstat = async (file, ...args) => {
    if (path.dirname(file) !== inbox) return lstat(file, ...args);
    active++;
    peak = Math.max(peak, active);
    try {
      await new Promise(setImmediate);
      if (addLateMarker && path.basename(file) === "FAN-707.mp4") {
        fs.writeFileSync(path.join(inbox, "FAN-707.mp4.part"), "started during scan");
        addLateMarker = false;
      }
      if (path.basename(file) === unreadable) throw Object.assign(new Error("fixture unavailable"), { code: "EACCES" });
      return await lstat(file, ...args);
    } finally {
      active--;
      if (mediaMarkerGate && --mediaMarkerGate.remainingStats === 0) mediaMarkerGate.statsFinished.resolve();
    }
  };
  try {
    const current = await service.read();
    const unavailable = new Set(["FAN-701", "FAN-703", "FAN-704", "FAN-705", "FAN-706", "FAN-707"]);
    assert.equal(current.downloadsChecked, true);
    for (const { code, local, links } of current.items) {
      assert.equal(local.downloads, Number(!unavailable.has(code)), code);
      assert.equal(links[0].sizeMatch, !unavailable.has(code), code);
    }
    assert.deepEqual([seenAsync, seenSync], [2, 0], "catalog lists the directory and rechecks its download markers once asynchronously");
    assert.ok(peak > 1 && peak <= 24, `download stats run concurrently with a bound (peak ${peak})`);

    fs.writeFileSync(path.join(inbox, "FAN-710.mp4.aria2"), "started after scan");
    assert.deepEqual(await service.readLocalMedia("FAN-710"), { copies: [] }, "individual media reads still detect new partial markers");
    assert.equal(seenSync, 0, "checking a card must not synchronously enumerate the download directory");

    const beforeMediaReads = seenAsync;
    mediaMarkerGate = { started: Promise.withResolvers(), release: Promise.withResolvers(),
      remainingStats: 3, statsFinished: Promise.withResolvers() };
    const concurrent = Promise.all(["FAN-711", "FAN-712", "FAN-713"].map((code) => service.readLocalMedia(code)));
    try {
      await Promise.race([mediaMarkerGate.started.promise, concurrent.then(() => assert.fail("media never awaited the marker read"))]);
      await mediaMarkerGate.statsFinished.promise;
      await new Promise(setImmediate);
      assert.equal(seenAsync - beforeMediaReads, 1, "nearby cards can share the active marker read for the same directory");
    } finally {
      mediaMarkerGate.release.resolve();
      mediaMarkerGate = null;
      await concurrent;
    }
    assert.deepEqual((await concurrent).map(({ copies }) => copies.map(({ width }) => width)), [[1920], [1920], [1920]]);
    failMarkerRead = true;
    assert.deepEqual(await service.readLocalMedia("FAN-711"), { copies: [] });
    failMarkerRead = false;
    assert.equal((await service.readLocalMedia("FAN-711")).copies.length, 1, "a failed marker read does not poison the next inspection");

    unreadable = "FAN-720.mp4";
    const refreshed = await service.read({ refresh: true });
    assert.equal(refreshed.downloadsChecked, false, "stat errors still mark the catalog check incomplete");
    assert.equal(refreshed.items.find(({ code }) => code === "FAN-720").local.downloads, 0);
    assert.equal(refreshed.items.find(({ code }) => code === "FAN-721").local.downloads, 1);
    unreadable = "";
    failMarkerRead = true;
    const withoutMarkers = await service.read({ refresh: true });
    assert.equal(withoutMarkers.downloadsChecked, false, "unreadable markers leave the download check incomplete");
    assert.ok(withoutMarkers.items.every(({ local }) => local.downloads === 0));
  } finally {
    fsp.lstat = lstat;
    fsp.readdir = readdir;
    fs.readdirSync = readdirSync;
  }
}
