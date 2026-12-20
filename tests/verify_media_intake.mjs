import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { hasLocalWorkMarkerPrefix, stripLocalWorkMarkerPrefix } from "../lib/local-work-marker.js";
import { createPersonWorkMatcher, isVrWork, peopleCountChineseSidecar, peopleCountEmbeddedChinese, peopleCountVr } from "../public/modules/fanhao/file-workflows/intake-work-matches.js";
import { createLtxCatalogService } from "../src/modules/fanhao/server/catalog/ltx-catalog-service.js";
import { createCoreLibraryService } from "../src/modules/fanhao/server/library/core-library-service.js";
import { createLibraryPathServices } from "../src/modules/fanhao/server/library/library-paths.js";
import { reserveOrganizationPaths } from "../src/modules/fanhao/server/people/person-organization-service.js";
import { assertWorkTagCorrectionIdle, createWorkLocalMutationService } from "../src/modules/fanhao/server/works/work-local-mutation-service.js";
import { createSubtitlecatProvider } from "../src/modules/fanhao/server/playback/subtitlecat-provider.js";
import { createMediaIntakeService } from "../src/modules/fanhao/server/workflows/media-intake-service.js";
import { intakeLibraryPartGroups } from "../src/modules/fanhao/server/workflows/intake-catalog.js";
import { classifyIntakeAds, collectIntakeFiles, compactIntakeName, fetchIntakeMetadataBatch, fitsIntakeName, inside, nameForIntake, stageIntakeFile, signature, videoMarkerName } from "../src/modules/fanhao/server/workflows/intake-files.js";
import { routeFileWorkflows, routeVideoMarkers } from "../src/modules/fanhao/server/workflows/routes.js";
import { createRequestHandler } from "../src/platform/server/http-app.js";
import { createStaticFileServer } from "../src/platform/server/static-files.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson, sendText, notFound } from "../src/platform/server/responses.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

// Keep the random suffix attached so it cannot form a VR token in source paths.
const temporary = createVerifiedTempDir("fanhao-media-intake_");
const root = temporary.tempDir;
const incoming = path.join(root, "incoming"), library = path.join(root, "library"), actor = path.join(library, "Fixture Person");
const outside = path.join(root, "other-drive");
const archive = path.join(library, "[Archive]");
const western = path.join(library, "Western");
const db = new DatabaseSync(path.join(root, "fixture.sqlite"));
const timestamp = "2026-11-06T00:00:00Z";
const fixtureCoverUrl = "https://c0.jdbstatic.com/covers/fixture/ABC-789.jpg";
const openCalls = [];
const probeGates = new Map();
const fixtureChineseSubtitle = [
  "1\n00:00:01,000 --> 00:00:04,000\n你好，我们今天一起核对这个字幕文件。",
  "2\n00:15:00,000 --> 00:15:03,000\n这是一条中文测试字幕，我现在可以看到了。",
  "3\n00:29:55,000 --> 00:29:58,000\n请把字幕和这个视频一起放到正确的目录里。"
].join("\n\n") + "\n";
const translatedSrt = fixtureChineseSubtitle
  .replace("00:00:01,000 --> 00:00:04,000", "00:00:01.000->00:00:04.000")
  .replace("00:15:00,000 --> 00:15:03,000", "00：15：00.000-> 00：15：03.0\u200b00");
let indexReads = 0, intakeSearches = 0, browser, server;
let accessMode = "local";
const bytes = (file) => fs.readFileSync(file, "utf8");
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const source = (name, text = "fixture incoming 1080p") => write(path.join(incoming, name), text);
const descriptor = (file, relative) => {
  const { size, mtimeMs } = fs.statSync(file);
  return { name: path.basename(file), size, modified: Math.floor(mtimeMs), relative };
};

db.exec(`
  CREATE TABLE works(id INTEGER PRIMARY KEY, code TEXT, code_search TEXT, title TEXT, release_date TEXT, duration_minutes INTEGER,
    rating REAL,rating_count INTEGER,director TEXT,description TEXT,raw_text TEXT,fields_json TEXT,javdb_tags_json TEXT,status TEXT,error TEXT,
    source TEXT,created_at TEXT,updated_at TEXT,has_magnet INTEGER,is_streamable INTEGER,has_subtitles INTEGER);
  CREATE TABLE people(id INTEGER PRIMARY KEY,name TEXT,name_search TEXT,display_name TEXT,folder_path TEXT,status TEXT,source TEXT,created_at TEXT,updated_at TEXT);
  CREATE TABLE person_aliases(person_id INTEGER,alias_search TEXT);
  CREATE TABLE work_people(work_id INTEGER,person_id INTEGER,role TEXT,sort_order INTEGER,source TEXT,created_at TEXT,updated_at TEXT,
    UNIQUE(work_id,person_id,role));
  CREATE TABLE local_works(id INTEGER PRIMARY KEY,work_id INTEGER,local_path TEXT,source_info_path TEXT,source_info_id TEXT,source_name TEXT,
    source_size INTEGER,source_mtime TEXT,detected_code TEXT,detected_code_search TEXT,matched_by TEXT,confidence REAL,created_at TEXT,updated_at TEXT);
  CREATE TABLE local_files(id INTEGER PRIMARY KEY,work_id INTEGER,local_work_id INTEGER,file_id TEXT UNIQUE,file_type TEXT,file_path TEXT,name TEXT,title TEXT,
    ext TEXT,relative_path TEXT,size INTEGER,modified_at TEXT,playable INTEGER,sort_order INTEGER,created_at TEXT,updated_at TEXT);
  CREATE TABLE video_probe_cache(file_id TEXT,file_path TEXT,source_size INTEGER,source_mtime TEXT,schema_version INTEGER,status TEXT,
    probe_json TEXT,updated_at TEXT,PRIMARY KEY(file_id,file_path));
`);
db.prepare("INSERT INTO people VALUES(1,'Fixture Person','fixtureperson','Fixture Person',?,'ok','fixture',?,?)").run(actor, timestamp, timestamp);
fs.mkdirSync(incoming); fs.mkdirSync(actor, { recursive: true });

function oldVideo(id, code, marker, contents, actorDir = actor, folderPrefix = "") {
  const title = `${code} Fixture`;
  const folder = path.join(actorDir, folderPrefix + title);
  const file = write(path.join(folder, `${title}${marker}.mp4`), contents);
  db.prepare("INSERT INTO works(id,code,code_search,title,source) VALUES(?,?,?,?,'fixture')").run(id, code, code.replace("-", "").toLowerCase(), title);
  db.prepare("INSERT INTO work_people VALUES(?,1,'actor',0,'fixture',?,?)").run(id, timestamp, timestamp);
  db.prepare("INSERT INTO local_works(id,work_id,local_path) VALUES(?,?,?)").run(id, id, folder);
  db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,modified_at,sort_order)
    VALUES(?,?,?,?,'video',?,?,?,?,0)`).run(id, id, id, `video-${id}`, file, path.basename(file), fs.statSync(file).size, timestamp);
  return file;
}

function sharedVideo(folder, code, suffix = "", flat = false) {
  const { id } = db.prepare(`SELECT max(n)+1 AS id FROM (
    SELECT max(id) n FROM works UNION ALL SELECT max(id) FROM local_works UNION ALL SELECT max(id) FROM local_files
  )`).get();
  const file = write(path.join(folder, code + suffix + ".mp4"), "fixture library 1080p");
  db.prepare("INSERT INTO works(id,code,code_search,title,source) VALUES(?,?,?,?,'fixture')").run(id, code, code.replace("-", "").toLowerCase(), code);
  db.prepare("INSERT INTO local_works(id,work_id,local_path) VALUES(?,?,?)").run(id, id, flat ? file : folder);
  db.prepare("INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size) VALUES(?,?,?,?,'video',?,?,?)")
    .run(id, id, id, "shared-" + id, file, path.basename(file), fs.statSync(file).size);
  return { id, file };
}

const snapshotItem = { title: "LTX fixture title", title_zh: "Translated title", actors: ["Fixture Person"], links: [] };
const restoredName = "ABC-943_restored.mp4";
const restoredLink = `ed2k://|file|${restoredName}|${Buffer.byteLength("fixture incoming 1080p")}|00112233445566778899aabbccddeeff|/`;
const directSubtitle = "https://www.subtitlecat.com/subs/1/ABC-943-zh-CN.srt";
const datedSubtitle = "https://www.subtitlecat.com/subs/1/" + encodeURIComponent("IPZZ-048 [zh-TW] (2023)-zh-CN.srt");
const mismatchedSubtitle = "https://www.subtitlecat.com/subs/1/ABC-999-zh-CN.srt";
const fallbackCode = "ABC-946", brokenSubtitle = `https://www.subtitlecat.com/subs/1/${fallbackCode}-zh-CN.srt`;
const fixtureAss = ["[Script Info]", "ScriptType: v4.00+", "[Events]",
  "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  "Dialogue: 0,0:15:00.00,0:15:02.00,Default,,0,0,0,,{\\an8}Fixture text", ""].join("\n");
const batchCode = "ABC-899", batchSubtitle = `https://www.subtitlecat.com/subs/1/${batchCode}-zh-CN.srt`;
const correctedCode = "ABC-828", correctedSubtitle = `https://www.subtitlecat.com/subs/1/${correctedCode}-zh-CN.srt`;
const reviewedMetadataCode = "META-751";
const reviewedDetail = "https://javdb.com/v/FixtureReviewed", competingDetail = "https://javdb.com/v/FixtureCompeting";
const reviewedMetadataReads = [];
const { findIntakeMetadata } = createLtxCatalogService({ snapshotPath: write(path.join(root, "ltx-catalog.json"), JSON.stringify({
  schema_version: 1, items: [{ ...snapshotItem, code: "ABC-937" }, { ...snapshotItem, code: "ABC-938" }, { ...snapshotItem, code: "ABC-0938" },
    { ...snapshotItem, code: "ABC-943", subtitle: directSubtitle, links: [restoredLink] }, { ...snapshotItem, code: "ABC-944", subtitle: mismatchedSubtitle },
    { ...snapshotItem, code: batchCode, subtitle: batchSubtitle }, { ...snapshotItem, code: correctedCode, subtitle: correctedSubtitle },
    { ...snapshotItem, code: "IPZZ-048", subtitle: datedSubtitle }, { ...snapshotItem, code: fallbackCode, subtitle: brokenSubtitle }]
})) });
const subtitleRequests = [];
const directProvider = createSubtitlecatProvider({ fetchImpl: async (url) => {
  if (url === brokenSubtitle) return new Response("<html>Unavailable</html>", { headers: { "Content-Type": "text/html" } });
  if ([batchSubtitle, correctedSubtitle, datedSubtitle].includes(url)) return new Response(fixtureChineseSubtitle, { headers: { "Content-Type": "application/x-subrip" } });
  assert([directSubtitle, mismatchedSubtitle].includes(url));
  subtitleRequests.push(url);
  if (subtitleRequests.length === 1) return new Response("temporary outage", { status: 503 });
  return new Response(translatedSrt, { headers: { "Content-Type": "application/x-subrip" } });
} });
let resolveIntakeWork = () => null;
const batchMetadataCalls = [];
const serviceOptions = { getDb: () => db, resolveWork: (id) => resolveIntakeWork(id), sourceRoots: [incoming], libraryRoots: [library, archive], findLocalMetadata: findIntakeMetadata,
  isWesternPath: (file) => file === western || file.startsWith(western + path.sep),
  subtitleBackupRoot: path.join(root, "subtitle-backups"),
  subtitleProvider: {
    downloadDirect: directProvider.downloadDirect,
    async search(code) {
      if (code === "ABC-945") return { results: [] };
      if (code === fallbackCode) return { results: [{ id: "fallback", title: fallbackCode }] };
      assert.equal(code, "ABC-935");
      return { results: [{ id: "fixture-subtitle", title: "ABC-935 中文", pageUrl: "https://www.subtitlecat.com/subs/1/ABC-935.html" }] };
    },
    async files(id) {
      if (id === "fallback") return { files: [
        { id: "srt", name: `${fallbackCode}-zh-CN.srt`, language: "zh-CN" },
        { id: "wrong", name: "ABC-999-en.ass", language: "en" },
        { id: "ass", name: `${fallbackCode}-2-en.ass`, language: "en" }
      ] };
      assert.equal(id, "fixture-subtitle");
      return { files: [{ id: "fixture-zh-cn", name: "ABC-935-zh-CN.srt", label: "简体中文", language: "zh-CN" }] };
    },
    async download(resultId, fileId) {
      if (resultId === "fallback") {
        assert.equal(fileId, "ass");
        return { bytes: Buffer.from(fixtureAss), name: `${fallbackCode}-2-en.ass`, language: "en" };
      }
      assert.deepEqual([resultId, fileId], ["fixture-subtitle", "fixture-zh-cn"]);
      return { bytes: Buffer.from(translatedSrt), name: "ABC-935-zh-CN.srt", language: "zh-CN" };
    }
  },
  searchRoots: async () => { intakeSearches++; return [outside, library]; },
  classifyAds: (unnumbered, numbered) => classifyIntakeAds(process.env.PYTHON || "python", path.resolve("tools/clean.py"), unnumbered, numbered),
  targetDevice: (folder) => folder.startsWith(archive + path.sep) ? "archive" : "main",
  relativeFromRoot: (file) => path.relative(library, file), openPath: async (file) => { openCalls.push(file); },
  probeVideo: async (file) => {
    await probeGates.get(file);
    const contents = bytes(file);
    if (contents.includes("unreadable metadata")) return null;
    const fourK = contents.includes("2160p");
    const duration = Number(/duration=(\d+(?:\.\d+)?)/.exec(contents)?.[1] || 1800);
    return { width: fourK ? 3840 : 1920, height: fourK ? 2160 : 1080, duration, videoCodec: "h264", audioCodec: "aac" };
  },
  fetchMetadata: async (code, detailUrl) => {
    if (code === "ABC-936" && !detailUrl) return null;
    if (code === "ABC-937" || code === "ABC-938") return { accessBlocked: "login" };
    if (detailUrl === "https://javdb.com/v/GatewayFixture") return { upstreamStatus: 502 };
    if (code === reviewedMetadataCode) {
      assert([reviewedDetail, competingDetail].includes(detailUrl));
      reviewedMetadataReads.push(detailUrl);
      return { code, detailUrl, title: detailUrl === reviewedDetail ? "Reviewed title" : "Competing title", actors: ["Fixture Person"] };
    }
    const pageCode = detailUrl === "https://javdb.com/v/WrongFixture" ? "ABC-999" : code;
    return { code: pageCode, title: `${pageCode} New Work`, detailUrl, imageUrl: code === "ABC-789" ? fixtureCoverUrl : "",
      actors: code === "ABC-936" ? ["Fixture Person", "Other Fixture Person"] : ["Fixture Person"], tags: ["fixture"], date: "2025-03-01" };
  },
  fetchMetadataBatch: async (codes) => {
    batchMetadataCalls.push(codes);
    return new Map(codes.map((code) => [code, code === "BATCH-721"
      ? { code, title: "Batch fixture", actors: ["Fixture Person"] } : null]));
  },
  onIndexChanged: () => { indexReads += 1; }
};
const service = createMediaIntakeService(serviceOptions);

async function settle(job, owner = service, { expectedAttempts = 1 } = {}) {
  let current;
  for (let i = 0; i < 160 * expectedAttempts; i += 1) {
    current = owner.detail(job.id);
    if (!current.active) return current;
    await delay(30);
  }
  throw new Error(`Intake did not settle (state=${current?.state}, phase=${current?.progress?.phase || "none"})`);
}

async function verifyExistingNetworkFolder() {
  const originalShare = "\\\\fixture\\old-library";
  let share = originalShare, capacity = 100n;
  const network = createMediaIntakeService({ ...serviceOptions, targetShare: () => share,
    targetDevice: (folder) => fs.statSync(folder).dev, targetCapacity: () => capacity });
  const readPlan = (id) => JSON.parse(db.prepare("SELECT plan_json FROM media_intake_jobs WHERE id=?").get(id).plan_json);
  const saveBlocked = (id, plan) => db.prepare("UPDATE media_intake_jobs SET state='blocked',plan_json=? WHERE id=?")
    .run(JSON.stringify(plan), id);
  async function changedDevice(number, action = "replace") {
    const code = `NET-${number}`, oldId = 50000 + 10 * number;
    const old = oldVideo(oldId, code, "-LTX", "old library video");
    const input = source(code + ".mkv");
    const job = await network.prepare({ action, path: input, oldId });
    const plan = readPlan(job.id);
    const previous = plan.folderIdentity[0] + 1;
    const file = plan.old || plan.retained;
    file.signature[0] = plan.folderIdentity[0] = previous;
    file.libraryExactIdentity[0] = plan.folderExactIdentity[0] = String(previous);
    return { input, old, job, plan };
  }
  try {
    for (const [number, action] of [[701, "replace"], [702, "keep"]]) {
      const { input, old, job, plan } = await changedDevice(number, action);
      saveBlocked(job.id, plan);
      network.run(job.id);
      const result = await settle(job, network);
      assert.equal(result.state, "completed", result.error);
      assert.equal(bytes(result.target), "fixture incoming 1080p");
      assert.equal(fs.existsSync(old), action === "keep");
      assert(!fs.existsSync(input));
    }
    // Legacy plans have a queued disk and numeric IDs only. Model safe SMB IDs even on high-inode NTFS hosts.
    const legacy = await changedDevice(712);
    const { plan, job, old } = legacy;
    plan.disk = plan.libraryDisk;
    delete plan.libraryDisk;
    delete plan.folderExactIdentity;
    delete plan.old.libraryExactIdentity;
    plan.folderIdentity[1] = 101;
    plan.old.signature[1] = 102;
    saveBlocked(job.id, plan);
    const nativeLstat = fs.lstatSync;
    fs.lstatSync = (file, options) => {
      const stat = nativeLstat(file, options);
      const ino = file === old ? 102 : file === plan.folder ? 101 : 0;
      if (stat && ino) stat.ino = options?.bigint ? BigInt(ino) : ino;
      return stat;
    };
    try {
      share = "\\\\fixture\\different";
      assert.throws(() => network.run(job.id), /目标网络共享已改变/);
      share = originalShare;
      network.run(job.id);
      const result = await settle(job, network);
      assert.equal(result.state, "completed", result.error);
      assert.equal(bytes(result.target), "fixture incoming 1080p");
      assert(!fs.existsSync(old));
    } finally { fs.lstatSync = nativeLstat; }
    for (const [index, change] of ["folder", "file", "mtime", "capacity", "share", "local", "staged", "index", "unsafe"].entries()) {
      const { input, old, job, plan } = await changedDevice(703 + index);
      if (change === "folder") plan.folderExactIdentity[1] = "1";
      if (change === "file") plan.old.libraryExactIdentity[1] = "1";
      if (change === "mtime") plan.old.signature[3]--;
      if (change === "capacity") capacity++;
      if (change === "share") share = "\\\\fixture\\different";
      if (change === "local") { share = ""; delete plan.libraryDisk; }
      if (change === "staged") plan.files[0].tempIdentity = [plan.folderIdentity[0], 123];
      if (change === "index") plan.localId = -1;
      if (change === "unsafe") {
        plan.disk = plan.libraryDisk;
        delete plan.libraryDisk;
        delete plan.old.libraryExactIdentity;
        plan.old.signature[1] = Number.MAX_SAFE_INTEGER + 1;
      }
      saveBlocked(job.id, plan);
      if (change === "share") assert.throws(() => network.run(job.id), /目标网络共享已改变/);
      else {
        network.run(job.id);
        assert.equal((await settle(job, network)).state, "blocked", change);
      }
      assert.deepEqual(readPlan(job.id).folderIdentity, plan.folderIdentity, change);
      assert.equal(bytes(old), "old library video");
      assert.equal(bytes(input), "fixture incoming 1080p");
      assert(!fs.existsSync(plan.files[0].temp) && !fs.existsSync(plan.files[0].target));
      share = originalShare;
      capacity = 100n;
      network.cancel(job.id);
    }
  } finally { await network.close(); }
}

async function verifyPrepareReplay() {
  const sourceRoot = path.join(root, "prepare-replay");
  const journal = path.join(root, "prepare-replay.sqlite");
  const file = write(path.join(sourceRoot, "PREP-649.mp4"), "fixture prepared source");
  let storeDb = new DatabaseSync(journal);
  storeDb.exec(db.prepare("SELECT sql FROM sqlite_schema WHERE name='local_files'").get().sql);
  storeDb.exec("PRAGMA journal_mode = WAL");
  const open = () => createMediaIntakeService({ ...serviceOptions, sourceRoots: [sourceRoot], getDb: () => storeDb });
  let intake = open();
  let dropReceipt = true;
  let mode = "local";
  const fixture = http.createServer(createRequestHandler({
    attachAccessAnalytics() {}, attachAccessLogger() {}, routeAuth() {}, routeMedia() {}, requestCorsOrigin: () => "",
    requestAuthState(req) {
      const id = req.headers["x-fixture-user"];
      return { allowed: true, user: id ? { id, role: id === "reader" ? "user" : "admin" } : null };
    },
    routeApi(req, res, url) {
      return routeFileWorkflows(req, res, url, {
        intake, requestAccess: () => ({ mode }), readJsonBody,
        requireLocalAdmin(req, res) {
          if (req.authenticatedUser?.role !== "user") return true;
          sendJson(res, 403, { error: "fixture administrator required" });
          return false;
        },
        sendJson(target, status, value) {
          if (req.method === "POST" && dropReceipt && status === 200 && value.state === "prepared") {
            dropReceipt = false;
            target.destroy();
            return;
          }
          sendJson(target, status, value);
        }
      });
    },
    sendJson, sendText
  }));
  try {
    fixture.listen(0, "127.0.0.1");
    await once(fixture, "listening");
    const address = `http://127.0.0.1:${fixture.address().port}/api/fanhao/file-workflows/intake`;
    const accountHeaders = (user, expectedOwner) => ({ "X-Fixture-User": user, "X-FanHao-Account-Owner": expectedOwner });
    const send = (body, user = "first", expectedOwner = user ? `account:${user}` : "guest") => fetch(`${address}/prepare`, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Connection: "close",
        ...accountHeaders(user, expectedOwner) }
    });
    const read = (key, user = "first", expectedOwner = user ? `account:${user}` : "guest") =>
      fetch(`${address}/prepare-receipts/${key}`, { headers: accountHeaders(user, expectedOwner) });
    const original = { action: "discard", path: file, idempotencyKey: "1".repeat(32) };
    assert.equal((await read(original.idempotencyKey)).status, 404);
    assert.equal(storeDb.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE name LIKE 'media_intake_%'").get().count, 0,
      "lookup on an older database must not create intake tables");
    await assert.rejects(send(original), TypeError, "the first HTTP response must be lost after plan insertion");
    const [saved] = intake.list();
    assert(saved?.id);
    assert.equal(saved.state, "prepared");
    await intake.close();
    storeDb.close();
    storeDb = new DatabaseSync(journal);
    intake = open();
    const locker = new DatabaseSync(journal);
    try {
      locker.exec("BEGIN IMMEDIATE");
      const response = await read(original.idempotencyKey);
      assert.equal(response.status, 200, "a cold receipt read must succeed while another SQLite connection holds the writer lock");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), JSON.parse(JSON.stringify(saved)),
        "reloading can recover the original plan without another prepare request");
      assert.equal(storeDb.prepare("SELECT total_changes() AS count").get().count, 0);
    } finally {
      locker.exec("ROLLBACK");
      locker.close();
    }
    assert.equal((await read(original.idempotencyKey, "second")).status, 404);
    assert.equal((await read(original.idempotencyKey, "second", "account:first")).status, 409);
    assert.equal((await read(original.idempotencyKey, "reader")).status, 403);
    assert.equal((await read("invalid")).status, 400);
    mode = "lan";
    assert.equal((await read(original.idempotencyKey)).status, 403);
    mode = "local";
    const replay = await send({ idempotencyKey: original.idempotencyKey, path: file, action: "discard" });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).id, saved.id, "replaying a lost preparation after reopening must keep its original job id");
    assert.equal(intake.list().length, 1, "a lost preparation receipt cannot leave a second plan");
    assert.equal((await send({ ...original, action: "keep" })).status, 409);
    assert.equal((await send(original, "second", "account:first")).status, 409);
    const other = await (await send(original, "second")).json();
    assert.notEqual(other.id, saved.id, "the same key in a different account cannot recover the original plan");
    assert.equal((await (await read(original.idempotencyKey, "second")).json()).id, other.id);
    assert.equal((await send({ ...original, idempotencyKey: "invalid" })).status, 400);

    const request = { ...original, idempotencyKey: "2".repeat(32) };
    const concurrent = await Promise.all([send(request), send(request)]);
    assert(concurrent.every((response) => response.ok));
    const [left, right] = await Promise.all(concurrent.map((response) => response.json()));
    assert.equal(left.id, right.id, "concurrent preparation must persist one plan for the accepted key");

    intake.cancel(saved.id);
    assert.equal((await read(original.idempotencyKey)).status, 410, "removed plans have a terminal readback receipt");
    assert.equal((await send(original)).status, 409, "a late retry cannot recreate a cancelled plan");
    assert.equal(intake.list().length, 2);

    const rollback = { ...original, idempotencyKey: "3".repeat(32) };
    storeDb.exec(`CREATE TRIGGER fail_prepare_receipt BEFORE INSERT ON media_intake_prepare_receipts
      BEGIN SELECT RAISE(ABORT, 'fixture receipt rollback'); END`);
    assert.equal((await send(rollback)).status, 500);
    assert.equal(intake.list().length, 2, "receipt insertion failure must roll back the prepared plan");
    storeDb.exec("DROP TRIGGER fail_prepare_receipt");
    const recovered = await (await send(rollback)).json();
    assert(recovered.id);
    const oldClient = await (await send({ action: "discard", path: file })).json();
    assert(oldClient.id);
    assert.notEqual(oldClient.id, recovered.id);

    const guest = await (await send(original, "")).json();
    assert(guest.id);
    assert.equal((await (await read(original.idempotencyKey, "")).json()).id, guest.id);
    assert.equal((await read(original.idempotencyKey)).status, 410, "a guest receipt cannot override the authenticated receipt");

    intake.run(recovered.id);
    assert.equal((await settle(recovered, intake)).state, "completed");
    assert.equal(fs.existsSync(file), false);
    const completed = await (await read(rollback.idempotencyKey)).json();
    assert.deepEqual([completed.id, completed.state], [recovered.id, "completed"], "readback must not require the original source to exist");
    assert.deepEqual(await (await send(rollback)).json(), completed, "readback and replay agree on the original job's state");
    console.log("media-intake-prepare-replay: ok (readback after lost HTTP receipt, restart, write lock, cancelled and completed job identity, account scope, concurrency, rollback)");
  } finally {
    await new Promise((resolve) => fixture.close(resolve));
    await intake.close();
    storeDb.close();
  }
}

async function verifyIntakeLibraryRefresh(address, useIntake) {
  const workId = 71001;
  const old = oldVideo(workId, "RFH-711", "", "retained fixture");
  const incomingFile = source("RFH-711.mp4", "published fixture");
  const pair = oldVideo(71002, "RFH-712", "", "discarded pair");
  const incomingPair = source("RFH-712.mp4");
  let store, intake, fail = "null", refreshes = 0, favorites = 0, volumeChecks = 0;
  const open = () => {
    store = new DatabaseSync(path.join(root, "fixture.sqlite"));
    intake = createMediaIntakeService({ ...serviceOptions, getDb: () => store, subtitleProvider: {},
      targetDevice(folder) { volumeChecks++; return serviceOptions.targetDevice(folder); },
      onIndexChanged() {
        refreshes++;
        if (fail === "null") return null;
        if (fail === "throw") throw new Error("private fixture error");
      },
      markFavorite(id) { assert.equal(id, workId); favorites++; }
    });
    useIntake(intake);
  };
  const close = async () => { await intake.close(); store.close(); };
  const restart = async () => { await close(); open(); intake.start(); };
  const pending = { state: "pending", pending: true }, current = { state: "current", pending: false };
  const expectPending = async job => {
    const receipt = await settle(job, intake);
    assert.equal(receipt.state, "committed");
    assert.deepEqual(receipt.libraryRefresh, pending);
    assert.match(receipt.error, /馆藏刷新失败/);
    assert(!receipt.error.includes("private fixture error"));
    return receipt;
  };
  open();
  try {
    const upload = await intake.prepare({ action: "keep", path: incomingFile, oldId: workId, tags: { a: true } });
    const refreshUrl = `${address}/api/fanhao/file-workflows/intake/jobs/${upload.id}/refresh`;
    const postRefresh = () => fetch(refreshUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal((await postRefresh()).status, 409);
    const published = await expectPending(intake.run(upload.id));
    assert.equal((await fetch(refreshUrl, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ discardDecision: {} }) })).status, 400);
    assert.equal(refreshes, 1);
    assert(!fs.existsSync(incomingFile));
    assert.equal(bytes(published.target), "published fixture");
    const files = () => db.prepare("SELECT * FROM local_files WHERE work_id=? ORDER BY id").all(workId);
    const savedFiles = files();
    assert.equal(savedFiles.length, 2);
    write(incomingFile, "new file in old location");
    await restart();
    assert.deepEqual(intake.list().find(job => job.id === upload.id).libraryRefresh, pending);
    accessMode = "lan";
    assert.equal((await postRefresh()).status, 403);
    accessMode = "local";
    assert.equal((await fetch(refreshUrl)).status, 404);
    assert.equal(refreshes, 1, "opening the task list must not retry a refresh");
    fail = "throw";
    await expectPending(intake.refresh(upload.id));
    assert.equal(favorites, 0);
    fail = "";
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    try {
      const writes = [];
      page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
      await page.goto(`${address}/fanhao/file-workflows/intake`);
      const task = page.locator("#tasks .task").filter({ hasText: upload.id });
      const refresh = task.getByRole("button", { name: "仅刷新馆藏", exact: true });
      await refresh.waitFor();
      assert.match(await task.textContent(), /不会再次入库、移动或删除文件/);
      assert.deepEqual(await task.locator("button").allTextContents(), ["仅刷新馆藏"]);
      await refresh.evaluate(button => { button.click(); button.click(); });
      await task.getByRole("button", { name: "继续设置 A 标记", exact: true }).waitFor();
      assert.match(await task.textContent(), /可能会重命名作品目录/);
      assert.deepEqual(writes, [refreshUrl]);
    } finally { await page.close(); }
    const markedLater = await settle(upload, intake);
    assert.deepEqual(markedLater.libraryRefresh, current);
    assert.equal(markedLater.favoritePending, true);
    assert.equal(markedLater.state, "committed");
    await restart();
    assert.equal(intake.refresh(upload.id).favoritePending, true);
    assert.equal(favorites, 0, "a refresh-only request must not rename the directory");
    assert.equal((await settle(intake.run(upload.id), intake)).state, "completed");
    assert.equal(favorites, 1);
    assert.equal(refreshes, 3);
    assert.deepEqual(files(), savedFiles);
    assert.equal(bytes(incomingFile), "new file in old location");
    assert.equal(bytes(old), "retained fixture");

    const video = resolveIntakeWork(String(workId)).videos.find(item => item.path === published.target);
    const single = await intake.prepare({ action: "discardLibraryVideo", workId: String(workId), videoId: video.id,
      path: video.path, size: video.size, modifiedAt: video.modifiedAt });
    const both = await intake.prepare({ action: "discardBoth", path: incomingPair, oldId: 71002,
      sourceSignature: signature(fs.statSync(incomingPair)), oldSignature: signature(fs.statSync(pair)) });
    fail = "throw";
    await expectPending(intake.run(single.id));
    fail = "null";
    await expectPending(intake.run(both.id));
    assert(!fs.existsSync(video.path) && !fs.existsSync(pair) && !fs.existsSync(incomingPair));
    assert.equal(files().length, 1);
    const sentinels = [single, both].map(job => {
      const plan = JSON.parse(db.prepare("SELECT plan_json FROM media_intake_jobs WHERE id=?").get(job.id).plan_json);
      assert.equal(plan.cleaned, true);
      const trash = plan.sourceTrash || plan.libraryRemoval.incoming[0].quarantine;
      assert(!fs.existsSync(trash));
      return write(trash, "unrelated quarantine file");
    });
    await restart();
    fail = "";
    for (const job of [single, both]) {
      assert.deepEqual(intake.detail(job.id).libraryRefresh, pending);
      assert((job === single ? intake.refresh(job.id) : intake.run(job.id)).active);
      assert(intake.refresh(job.id).active);
      const done = await settle(job, intake);
      assert.equal(done.state, "completed");
      assert.deepEqual(done.libraryRefresh, current);
      assert.equal(intake.refresh(job.id).active, false);
    }
    assert.equal(refreshes, 7, "replaying completed receipts must not trigger another refresh");
    // Upgrade from the release that recorded this failure only in finishDiscard.
    // Exercise the actual stored single-video and paired deletion plans.
    const legacyFailure = "删除已写入数据库，馆藏刷新失败，可重试收尾";
    const upgrade = store.prepare(`UPDATE media_intake_jobs SET state='committed',error=?,
      plan_json=json_remove(plan_json,'$.cleaned','$.libraryRefreshed') WHERE id=?`);
    for (const job of [single, both]) {
      upgrade.run("文件操作失败", job.id);
      assert.throws(() => intake.refresh(job.id), /尚未完成文件收尾/);
      upgrade.run(legacyFailure, job.id);
      store.prepare("UPDATE media_intake_jobs SET plan_json=json_set(plan_json,'$.cleaned',json('false')) WHERE id=?").run(job.id);
      assert.throws(() => intake.refresh(job.id), /尚未完成文件收尾/);
      upgrade.run(legacyFailure, job.id);
      store.prepare("UPDATE media_intake_jobs SET plan_json=json_set(plan_json,'$.libraryRefreshed',json('false')) WHERE id=?").run(job.id);
      assert.throws(() => intake.refresh(job.id), /尚未完成文件收尾/);
      upgrade.run(legacyFailure, job.id);
      const original = store.prepare("SELECT result_json FROM media_intake_jobs WHERE id=?").get(job.id).result_json;
      const saveResult = store.prepare("UPDATE media_intake_jobs SET result_json=? WHERE id=?");
      for (const wrong of [{ discarded: false }, { workId: -1 }, job === single ? { videoId: "other" } : { localId: -1 }]) {
        saveResult.run(JSON.stringify({ ...JSON.parse(original), ...wrong }), job.id);
        assert.throws(() => intake.refresh(job.id), /尚未完成文件收尾/);
      }
      saveResult.run(original, job.id);
    }
    await restart();
    const readPlan = store.prepare("SELECT plan_json FROM media_intake_jobs WHERE id=?");
    for (const job of [single, both]) {
      assert.deepEqual(intake.list().find(row => row.id === job.id).libraryRefresh, pending);
      assert.equal(JSON.parse(readPlan.get(job.id).plan_json).cleaned, undefined, "listing never rewrites legacy plans");
      assert.equal((await settle(intake.refresh(job.id), intake)).state, "completed");
      assert.equal(JSON.parse(readPlan.get(job.id).plan_json).cleaned, true);
    }
    assert.equal(refreshes, 9);
    for (const file of sentinels) assert.equal(bytes(file), "unrelated quarantine file");
    assert.equal(bytes(old), "retained fixture");

    // A legacy receipt may no longer carry transfer signatures. Another live
    // task with the same code must keep its claim while this one refreshes.
    const legacy = randomUUID(), live = randomUUID(), date = new Date().toISOString();
    const legacyPlan = { action: "new", code: "RFH-713", source: incomingFile, cleaned: true };
    const seed = store.prepare(`INSERT INTO media_intake_jobs(id,state,plan_json,owner,created_at,updated_at)
      VALUES(?,'committed',?,?,?,?)`);
    const liveOwner = `${process.pid}:active-fixture`;
    seed.run(live, JSON.stringify(legacyPlan), liveOwner, date, date);
    seed.run(legacy, JSON.stringify({ ...legacyPlan, files: [{ source: incomingFile }] }), "", date, date);
    const priorChecks = volumeChecks;
    assert(intake.refresh(live).active);
    assert.deepEqual((await settle(intake.refresh(legacy), intake)).libraryRefresh, current);
    assert.equal(volumeChecks, priorChecks);
    assert.equal(refreshes, 10);
    assert.equal(store.prepare("SELECT owner FROM media_intake_jobs WHERE id=?").get(live).owner, liveOwner);
    store.prepare("UPDATE media_intake_jobs SET owner='' WHERE id=?").run(live);
    assert.equal((await settle(intake.refresh(live), intake)).state, "completed");
    assert.equal(refreshes, 11);
    console.log("media intake refresh: reopen, retries, favorite continuation and deletion receipts verified");
  } finally {
    accessMode = "local";
    useIntake(service);
    await close();
  }
}

async function verifySubtitleIndexRefresh(address, useIntake) {
  const workId = 40001, code = "ABC-970";
  const video = oldVideo(workId, code, "", "fixture indexed video");
  const input = { path: video, code, subtitleMode: true };
  const request = { ...input, name: `${code}.zh-CN.srt`, contentBase64: Buffer.from(fixtureChineseSubtitle).toString("base64") };
  const subtitles = db.prepare("SELECT file_path FROM local_files WHERE local_work_id=? AND file_type='info'");
  const dbPath = path.join(root, "fixture.sqlite"), api = address + "/api/fanhao/file-workflows/intake/";
  const retry = (revision, extra) => fetch(api + "subtitle-refresh", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision, ...extra })
  });
  let store, intake, visible = [], refreshes = 0, failNextRefresh = true, throwOnRefresh = false, opens = 0;
  const open = () => {
    store = new DatabaseSync(dbPath);
    intake = createMediaIntakeService({ ...serviceOptions, dbPath, getDb: () => { opens++; return store; }, subtitleProvider: {},
      onIndexChanged() {
        refreshes++;
        if (throwOnRefresh) throw new Error("private subtitle fixture failure");
        if (failNextRefresh) { failNextRefresh = false; return null; }
        visible = subtitles.all(workId).map(({ file_path }) => file_path);
      }
    });
    useIntake(intake);
  };
  const close = async () => { await intake.close(); store.close(); };
  const restart = async () => { await close(); open(); };
  const status = () => intake.config().subtitleLibraryRefresh;
  open();
  try {
    const previous = status().revision;
    const imported = await intake["subtitle-import"](request);
    assert.equal(imported.created, true);
    assert.equal(bytes(imported.path), fixtureChineseSubtitle);
    assert.equal(subtitles.all(workId).length, 1);
    assert.deepEqual(visible, []);
    assert.equal(refreshes, 1);
    assert.equal(imported.libraryRefresh.pending, true);
    assert.equal(imported.libraryRefresh.revision, previous + 1);
    assert.equal(imported.libraryRefresh.reference, "字幕保存");

    const replay = await intake["subtitle-import"](request);
    assert.equal(replay.path, imported.path);
    assert.equal(replay.created, false);
    assert.equal(replay.libraryRefresh.pending, false);
    assert.equal(replay.libraryRefresh.revision, imported.libraryRefresh.revision);
    assert.equal(subtitles.all(workId).length, 1);
    assert.deepEqual(visible, [imported.path], "replaying an indexed subtitle retries a failed catalog refresh");
    await intake["subtitle-import"](request);
    assert.equal(refreshes, 2, "an unchanged import needs no refresh once the catalog is current");

    failNextRefresh = true;
    const removed = await intake["subtitle-remove"]({ ...input, name: imported.name });
    assert.equal(removed.libraryRefresh.revision, previous + 2);
    assert.equal(removed.libraryRefresh.pending, true);
    assert.equal(bytes(removed.backupPath), fixtureChineseSubtitle);
    assert.equal(fs.existsSync(imported.path), false);
    assert.equal(subtitles.all(workId).length, 0);
    assert.deepEqual(visible, [imported.path]);
    assert.equal(refreshes, 3);
    for (let attempt = 0; refreshes < 4 && attempt < 100; attempt += 1) await delay(30);
    assert.deepEqual(visible, [], "a committed removal becomes visible without repeating the file operation");
    assert.equal(refreshes, 4);
    assert.equal(status().pending, false);

    failNextRefresh = true;
    assert.equal((await intake["subtitle-import"](request)).created, true);
    const pending = status();
    assert.equal(pending.pending, true);
    assert.equal(pending.revision, previous + 3);
    intake.beginStop();
    assert.throws(() => intake["subtitle-refresh"]({ revision: pending.revision }), { statusCode: 503 });
    await delay(1100);
    assert.equal(refreshes, 5, "stopping the intake service cancels its scheduled refresh");
    assert.equal(subtitles.all(workId).length, 1);
    await restart();
    const initialOpens = opens;
    assert.deepEqual((await (await fetch(api + "config")).json()).subtitleLibraryRefresh, pending);
    accessMode = "lan";
    assert.equal((await retry(pending.revision)).status, 403);
    accessMode = "local";
    assert.equal((await fetch(api + "subtitle-refresh")).status, 404);
    for (const invalid of [undefined, null, "1", 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal((await retry(invalid)).status, 400);
    }
    assert.equal((await retry(pending.revision, { name: imported.name })).status, 400);
    assert.deepEqual((await (await retry(removed.libraryRefresh.revision)).json()).libraryRefresh, pending);
    assert.equal(opens, initialOpens, "reading or rejecting a stale request must not open a writable database");
    assert.equal(refreshes, 5);
    const original = signature(fs.statSync(imported.path)), backup = signature(fs.statSync(removed.backupPath));
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      page.setDefaultTimeout(8000);
      await page.route("**/api/library", route => route.fulfill({ json: { totals: { works: 0 }, people: [] } }));
      await page.route("**/api/works?*", route => route.fulfill({ json: { works: [], total: 0 } }));
      const requests = [];
      page.on("request", request => {
        if (request.method() === "POST" && request.url().includes("/intake/subtitle-")) requests.push(request.url());
      });
      const desk = address + "/fanhao/file-workflows/intake";
      const notice = page.locator("#subtitleRefreshNotice"), button = notice.getByRole("button", { name: "仅刷新馆藏" });
      throwOnRefresh = true;
      await page.goto(desk);
      await page.route(api + "subtitle-refresh", route => route.fulfill({
        json: { libraryRefresh: { state: "unavailable", pending: false, revision: 0 } }
      }), { times: 1 });
      await button.click();
      await notice.filter({ hasText: "暂不可读" }).waitFor();
      assert(await button.isEnabled());
      await button.evaluate(control => { control.click(); control.click(); });
      await notice.filter({ hasText: "馆藏刷新失败" }).waitFor();
      assert.equal(refreshes, 6);
      assert.deepEqual(status(), pending);
      throwOnRefresh = false;
      await page.goto(desk + "?mode=subtitle");
      await button.click();
      await notice.waitFor({ state: "hidden" });
      assert.deepEqual(requests, Array(3).fill(api + "subtitle-refresh"));
      assert.equal((await (await retry(pending.revision)).json()).libraryRefresh.pending, false);
      assert.equal(refreshes, 7);
      assert.deepEqual(signature(fs.statSync(imported.path)), original);
      assert.deepEqual(signature(fs.statSync(removed.backupPath)), backup);

      // An indexed removal reports pending immediately. Its one automatic
      // retry updates the existing notice without another file request.
      await page.locator("#filePicker").setInputFiles(video);
      failNextRefresh = true;
      const removal = page.waitForResponse(api + "subtitle-remove");
      await page.getByRole("button", { name: "移除外挂 " + imported.name, exact: true }).click();
      const receipt = await (await removal).json();
      assert.equal(receipt.libraryRefresh.pending, true);
      await notice.waitFor();
      await notice.waitFor({ state: "hidden" });
      assert.equal(bytes(receipt.backupPath), fixtureChineseSubtitle);
      assert(!fs.existsSync(imported.path));
      assert.equal(refreshes, 9);
      assert.equal(requests.filter(url => url.endsWith("/subtitle-remove")).length, 1);
    } finally { await page.close(); }

    const copyVideo = source(code + ".mp4"), copySidecar = source(code + ".zh-CN.srt", fixtureChineseSubtitle);
    const copy = { path: copyVideo, code, name: path.basename(copySidecar), oldId: workId,
      sourceSignature: signature(fs.statSync(copyVideo)), oldSignature: signature(fs.statSync(video)) };
    const refuseReceipt = () => store.exec(`CREATE TEMP TRIGGER fail_subtitle_receipt BEFORE UPDATE OF revision
      ON library_refresh_receipts WHEN NEW.scope='intake-subtitles'
      BEGIN SELECT RAISE(ABORT,'fixture receipt rejected'); END`);
    const previousRemoval = status();
    refuseReceipt();
    await assert.rejects(intake["subtitle-copy"](copy), /fixture receipt rejected/);
    assert.equal(subtitles.all(workId).length, 0);
    assert.deepEqual(status(), previousRemoval);
    store.exec("DROP TRIGGER fail_subtitle_receipt");
    throwOnRefresh = true;
    const copied = await intake["subtitle-copy"](copy);
    assert.equal(copied.libraryRefresh.pending, true);
    assert.equal(copied.libraryRefresh.revision, previousRemoval.revision + 1);
    assert.equal(copied.libraryRefresh.reference, "字幕复制");
    assert.equal(bytes(copied.path), fixtureChineseSubtitle);
    const remove = { ...input, name: copied.name };
    refuseReceipt();
    await assert.rejects(intake["subtitle-remove"](remove), /fixture receipt rejected/);
    assert.equal(subtitles.all(workId).length, 1);
    assert.equal(bytes(copied.path), fixtureChineseSubtitle);
    assert.deepEqual(status(), copied.libraryRefresh);
    store.exec("DROP TRIGGER fail_subtitle_receipt");
    const discarded = await intake["subtitle-remove"](remove);
    assert.equal(discarded.libraryRefresh.revision, copied.libraryRefresh.revision + 1);
    await restart();
    const before = refreshes;
    assert.deepEqual((await (await retry(copied.libraryRefresh.revision)).json()).libraryRefresh, discarded.libraryRefresh);
    assert.equal(refreshes, before);
    throwOnRefresh = false;
    write(copied.path, "new unrelated sidecar");
    assert.equal((await (await retry(discarded.libraryRefresh.revision)).json()).libraryRefresh.pending, false);
    assert.equal(refreshes, before + 1);
    assert.equal(bytes(copied.path), "new unrelated sidecar");
    assert.equal(bytes(copySidecar), fixtureChineseSubtitle);
    assert.equal(bytes(discarded.backupPath), fixtureChineseSubtitle);
    assert.equal(subtitles.all(workId).length, 0);
    const confirmed = status();
    const incomingResult = await intake["subtitle-import"]({ ...request, path: copyVideo, subtitleMode: false });
    assert.equal(incomingResult.libraryRefresh, undefined);
    assert.equal(refreshes, before + 1);
    const unindexed = write(video.replace(/\.mp4$/, ".en.srt"), fixtureChineseSubtitle);
    const unindexedRemoval = await intake["subtitle-remove"]({ ...input, name: path.basename(unindexed) });
    assert.equal(bytes(unindexedRemoval.backupPath), fixtureChineseSubtitle);
    assert.equal(refreshes, before + 2, "an unindexed removal still invalidates the library cache");
    assert.deepEqual(status(), confirmed, "file-only operations must not create a subtitle index revision");
  } finally {
    accessMode = "local";
    useIntake(service);
    await close();
  }
  console.log("media-intake-subtitle-index-refresh: ok (transactional receipts, rollback, replay, delayed retry, restart, both workbenches)");
}

async function verifyTransferRetry() {
  const nativeLink = fsp.link;
  for (const [oldId, fault] of [[6101, "twice"], [6102, "cancel"], [6103, "source-changed"],
    [6104, "interrupted"], [6105, "interrupted-damaged"]]) {
    const code = `COPY-${oldId}`, old = oldVideo(oldId, code, "", "existing library copy");
    const input = source(code + ".mp4", "incoming video");
    const plan = await service.prepare({ action: "replace", path: input, oldId });
    const temp = path.join(path.dirname(plan.target), `.fh-${plan.id}-0.part`);
    const interrupted = fault.startsWith("interrupted");
    if (interrupted) {
      fs.copyFileSync(input, temp);
      const stat = fs.statSync(temp, { bigint: true });
      const ids = [stat.dev, stat.ino];
      db.prepare(`UPDATE media_intake_jobs SET state='working',plan_json=json_set(plan_json,
        '$.files[0].tempIdentity',json(?),'$.files[0].tempExactIdentity',json(?)) WHERE id=?`)
        .run(JSON.stringify(ids.map(Number)), JSON.stringify(ids.map(String)), plan.id);
    }
    const followers = [];
    if (fault === "twice") {
      for (const id of [6111, 6112]) {
        oldVideo(id, `COPY-${id}`, "", "old video");
        followers.push(await service.prepare({ action: "replace", path: source(`COPY-${id}.mp4`), oldId: id }));
      }
    }
    const nativeOpen = fsp.open;
    const attempts = [], positions = [];
    fsp.link = async (from, to) => {
      if (from === input && to === temp) throw Object.assign(new Error("fixture EXDEV"), { code: "EXDEV" });
      if (followers.some((next) => next.source === from)) {
        const queued = service.detail(plan.id);
        positions.push([attempts.length, queued.state, queued.position, queued.copyRetryQueued]);
      }
      return nativeLink(from, to);
    };
    fsp.open = async (file, flags, ...rest) => {
      const handle = await nativeOpen(file, flags, ...rest);
      if (file !== temp || flags !== "r+") return handle;
      attempts.push(service.detail(plan.id).progress);
      if (interrupted && attempts.length === 1) handle.truncate = () => assert.fail("verify the existing copy before retransmitting");
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        handle.sync = sync;
        if (fault === "source-changed") fs.appendFileSync(input, " changed");
        if (attempts.length <= (fault === "twice" ? 2 : 1) && fault !== "interrupted") await handle.write(Buffer.from("!"), 0, 1, 0);
        await sync();
      };
      return handle;
    };
    try {
      service.run(plan.id);
      for (const next of followers) assert.equal(service.run(next.id).state, "queued");
      if (fault === "cancel") {
        for (let i = 0; i < 250 && !service.detail(plan.id).copyRetryQueued; i++) await delay(20);
        assert.equal(service.detail(plan.id).copyRetryQueued, true);
        assert.equal(service.run(plan.id).state, "queued", "duplicate submission keeps the retry's position");
        assert.equal(service.cancel(plan.id).state, "blocked");
        assert.equal(service.detail(plan.id).active, false);
        assert.equal(bytes(old), "existing library copy");
        assert.equal(bytes(input), "incoming video");
        service.cancel(plan.id, { remove: true });
        continue;
      }
      // Each retransmission starts a fresh Windows copy helper after the queue delay.
      const expectedAttempts = fault === "twice" ? 3 : fault === "interrupted-damaged" ? 2 : 1;
      const result = await settle(plan, service, { expectedAttempts });
      if (fault === "twice") {
        assert.deepEqual(positions, [[1, "queued", 2, true], [1, "queued", 1, true]]);
        for (const next of followers) assert.equal(service.detail(next.id).state, "completed");
      }
      assert.equal(attempts.length, expectedAttempts);
      for (const progress of attempts) assert.equal(progress.copied + progress.verified, 0);
      if (fault !== "source-changed") {
        assert.equal(result.state, "completed");
        assert.equal(bytes(plan.target), "incoming video");
      } else {
        assert.equal(result.state, "blocked");
        assert.match(result.error, /源文件被改动/);
        assert.equal(bytes(old), "existing library copy");
        assert.equal(bytes(input), "incoming video changed");
        service.cancel(plan.id);
      }
    } finally { fsp.open = nativeOpen; fsp.link = nativeLink; }
  }
  console.log("media intake: repeated tail requeue, FIFO order, cancellation, source changes and interrupted verification passed");
}

try {
  await verifyPrepareReplay();
  {
    const videoPath = write(path.join(root, "subtitle-retry", "ABC-943.mp4"), "fixture video");
    let attempts = 0;
    const subtitleProvider = createSubtitlecatProvider({ fetchImpl: async () => {
      attempts++;
      throw new TypeError("fetch failed", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
    } });
    const intake = createMediaIntakeService({ ...serviceOptions, subtitleProvider });
    try {
      for (const automatic of [true, false]) {
        attempts = 0;
        await assert.rejects(intake["subtitle-download-direct"]({ path: videoPath, code: "ABC-943", automatic }),
          { code: "SUBTITLECAT_TIMEOUT", statusCode: 504 });
        assert.equal(attempts, 2, "the provider and automatic intake must not stack their retries");
      }
    } finally { await intake.close(); }
  }
  const fallbackVideo = source(`${fallbackCode}-1.mp4`, "duration=20");
  const fallbackSubtitle = await service["subtitle-download-direct"]({ path: fallbackVideo, code: fallbackCode, automatic: true });
  assert.equal(fallbackSubtitle.name, `${fallbackCode}-1.en.ass`);
  assert.equal(bytes(fallbackSubtitle.path), fixtureAss);
  await assert.rejects(service["subtitle-import"]({ path: fallbackVideo, code: fallbackCode,
    name: "ABC-999.en.ass", contentBase64: Buffer.from(fixtureAss).toString("base64") }), /字幕文件名中的番号与所选视频不一致/);
  {
    const code = "BND-759";
    const file = source(`${code}.mp4`, "fixture video old");
    const sidecar = file.replace(/\.mp4$/, ".zh-CN.srt");
    const time = new Date("2026-11-06T00:00:00Z");
    fs.utimesSync(file, time, time);
    const before = signature(fs.statSync(file));
    const atWriter = Promise.withResolvers(), releaseWriter = Promise.withResolvers();
    const nativeLstat = fsp.lstat;
    let hold = true;
    const request = { path: file, code, name: path.basename(sidecar), contentBase64: Buffer.from(fixtureChineseSubtitle).toString("base64") };
    try {
      fsp.lstat = async (candidate, options) => {
        if (hold && candidate === file && options?.bigint) {
          hold = false;
          atWriter.resolve();
          await releaseWriter.promise;
        }
        return nativeLstat(candidate, options);
      };
      const importing = service["subtitle-import"](request).then((receipt) => ({ receipt }), (error) => ({ error }));
      await Promise.race([atWriter.promise, delay(5000, undefined, { ref: false }).then(() => assert.fail("expected subtitle writer identity read"))]);
      const retained = `${file}.fixture-original`;
      fs.renameSync(file, retained);
      write(file, "fixture video new");
      fs.utimesSync(file, time, time);
      const replacement = signature(fs.statSync(file));
      assert.deepEqual(replacement.slice(2), before.slice(2));
      assert.notDeepEqual(replacement.slice(0, 2), before.slice(0, 2));
      releaseWriter.resolve();
      const result = await importing;
      assert.deepEqual({ status: result.error?.statusCode ?? 200, wroteSubtitle: fs.existsSync(sidecar) }, { status: 409, wroteSubtitle: false },
        "the subtitle writer must verify the video selected by the intake request before writing");
      assert.equal(bytes(file), "fixture video new");
      assert.equal(bytes(retained), "fixture video old");
      const confirmed = await service["subtitle-import"](request);
      assert.equal(confirmed.created, true);
      assert.equal(bytes(confirmed.path), fixtureChineseSubtitle);
    } finally {
      releaseWriter.resolve();
      fsp.lstat = nativeLstat;
    }
  }
  fs.unlinkSync(fallbackSubtitle.path);
  fs.unlinkSync(fallbackVideo);
  console.log("media intake subtitles: broken direct link fell back to matching ASS, retained original styles and rejected a different work code");

  const batchFirst = source("BATCH-721.mp4");
  const batchDuplicate = source("BATCH-721-LTX.mp4");
  const batchMissing = source("BATCH-722.mp4");
  const metadataBatch = await service["metadata-batch"]({ items: [batchFirst, batchDuplicate, batchMissing].map((path) => ({ path })) });
  assert.deepEqual(batchMetadataCalls, [["BATCH-721", "BATCH-722"]]);
  assert.equal(metadataBatch.results.find(({ code }) => code === "BATCH-721").metadata.title, "Batch fixture");
  assert.match(metadataBatch.results.find(({ code }) => code === "BATCH-722").error, /没有查到相同番号/);
  assert.equal((await service.compare({ path: batchDuplicate, phase: "source" })).metadata.title, "Batch fixture");
  await service["metadata-batch"]({ items: [{ path: batchFirst }] });
  assert.equal(batchMetadataCalls.length, 1, "an already resolved code does not open another browser");

  {
    const codes = ["LOSS-801", "LOSS-802", "LOSS-803"], reads = [];
    const items = codes.map(code => ({ path: source(`${code}.mp4`) }));
    const script = write(path.join(root, "partial-metadata-child.mjs"), `
      const codes = process.argv.flatMap((arg, index) => arg === "--code" ? [process.argv[index + 1]] : []);
      const prefix = "FANHAO_INTAKE_METADATA=";
      const interrupted = codes.includes("LOSS-801");
      for (const code of codes) {
        if (interrupted && code === "LOSS-802") console.log(prefix + '{"code":');
        else console.log(prefix + JSON.stringify({ code, result: { code, title: "Recovered fixture " + code, actors: ["Fixture Person"] } }));
      }
      if (interrupted) {
        process.stdout.write(prefix + '{"code":"LOSS-802"');
        process.exitCode = 9;
      }
    `);
    const runtime = { python: process.execPath, script, cwd: root, profile: root, pacing: [] };
    const scoped = createMediaIntakeService({ ...serviceOptions, fetchMetadataBatch(codes, options) {
      reads.push(codes);
      return fetchIntakeMetadataBatch(runtime, codes, options);
    } });
    try {
      const first = await scoped["metadata-batch"]({ items });
      assert.deepEqual(first.results.filter(({ metadata }) => metadata).map(({ code }) => code), ["LOSS-801", "LOSS-803"],
        "an interrupted child must not discard complete per-code receipts from the same batch");
      assert.match(first.results.find(({ code }) => code === "LOSS-802").error, /查询失败/);
      const second = await scoped["metadata-batch"]({ items });
      assert.deepEqual(reads, [codes, ["LOSS-802"]], "retry only requests the unfinished lookup");
      assert.deepEqual(second.results.map(({ code, metadata }) => [code, metadata.title]).sort(),
        codes.map(code => [code, `Recovered fixture ${code}`]));
      await assert.rejects(fetchIntakeMetadataBatch(runtime, ["LOSS-801"], { signal: AbortSignal.abort() }), { name: "AbortError" });
    } finally { await scoped.close(); }
  }

  const vrRoot = path.join(root, "vr-library");
  const vrActorFolder = path.join(vrRoot, path.basename(actor));
  fs.mkdirSync(vrActorFolder, { recursive: true });
  const scoped = createMediaIntakeService({ ...serviceOptions, libraryRoots: [vrRoot, library], isVrLibraryPath: (file) => file === vrRoot });
  try {
    const normalSource = source("META-741.mp4");
    const vrSource = source("URVRSP-741.mp4");
    const normalMeta = await scoped.metadata({ path: normalSource });
    assert.deepEqual(normalMeta.actors.map(({ folder }) => folder), [actor]);
    assert.deepEqual((await scoped.compare({ path: normalSource, phase: "source" })).actors.map(({ folder }) => folder), [actor]);
    assert((await scoped.metadata({ path: vrSource })).actors.some(({ folder }) => folder === vrActorFolder));
    await assert.rejects(scoped.prepare({ action: "new", path: normalSource, actorFolder: vrActorFolder, actorName: "Fixture Person" }), /归档选项已变化/);

    const flat = source("BATCH-721-duplicate.mp4");
    const vr = source("VR/BATCH-721.mp4");
    for (const files of [[flat, vr], [vr, flat]]) {
      const { results } = await scoped["metadata-batch"]({ items: files.map((path) => ({ path })) });
      const byPath = new Map(results.map((result) => [result.path, result]));
      assert.equal(results.length, 2, "each source gets its own result even for the same work code");
      assert.equal(byPath.get(flat).metadata.title, "Batch fixture");
      assert.deepEqual(byPath.get(flat).actors.map(({ folder }) => folder), [actor]);
      assert.ok(byPath.get(vr).actors.some(({ folder }) => folder === vrActorFolder));
    }
    assert.deepEqual(batchMetadataCalls.slice(1), [["BATCH-721"]], "one remote lookup serves both paths and the repeat uses cached metadata");
  } finally { await scoped.close(); }

  const expiringSource = source("META-721.mp4");
  const expiringUrl = "https://javdb.com/v/ExpiredFixture";
  let metadataReads = 0;
  const refreshService = createMediaIntakeService({ ...serviceOptions, fetchMetadata: async (code, detailUrl) => {
    assert.equal(detailUrl, expiringUrl);
    metadataReads += 1;
    return { code, detailUrl, title: `Metadata revision ${metadataReads}`, actors: ["Fixture Person"] };
  } });
  const realNow = Date.now;
  try {
    const loaded = await refreshService.metadata({ path: expiringSource, detailUrl: expiringUrl });
    const [choice] = loaded.actors;
    const input = { action: "new", path: expiringSource, actorFolder: choice.folder, actorName: choice.name };
    const expiredAt = realNow() + 31 * 60_000;
    Date.now = () => expiredAt;
    assert.equal((await refreshService.compare({ path: expiringSource, phase: "source" })).metadata, null);
    const refreshed = await refreshService.prepare(input);
    assert.equal(metadataReads, 2);
    assert.equal(path.dirname(path.dirname(refreshed.target)), choice.folder);
    assert.match(path.basename(refreshed.target), /Metadata revision 2/);
    refreshService.cancel(refreshed.id);
    await assert.rejects(refreshService.prepare({ ...input, actorFolder: archive }), /归档选项已变化/);
  } finally {
    Date.now = realNow;
    await refreshService.close();
  }
  console.log("media intake: expired metadata refreshed from its detail URL, original archive choice revalidated");

  assert.deepEqual(videoMarkerName("ABC-123UC.mp4").tags, { ltx: false, c: false, u: true });
  assert.equal(videoMarkerName("ABC-123 [UC]-4K [LTX 本地].mp4", { ltx: false, c: false, u: true }).name, "ABC-123-U-4K.mp4");
  assert.equal(videoMarkerName("ABC-123-LTX-4K [LTX 本地].mp4", { ltx: true, c: true, u: false }).name, "ABC-123-LTXC-4K [LTX 本地].mp4");
  assert.equal(nameForIntake(actor, "ABC-123", "[A].[A.]ABC-123 [A.]ABC-123 Fixture", { ltx: true, c: true, quality4k: true }, ".mp4", 2),
    "ABC-123 Fixture-CD2-LTXC-4K.mp4");
  assert.equal(nameForIntake(actor, "ABC-123", "ABC-1234 Fixture mentions ABC-123", {}, ".mp4"),
    "ABC-123 ABC-1234 Fixture mentions ABC-123.mp4");
  {
    const folder = path.join(root, "[A]." + "测".repeat(135 - root.length - 5));
    const title = "标题".repeat(140);
    const marks = { ltx: true, quality4k: true, u: true, c: true };
    const exact = nameForIntake(folder, "ABC-123", title, marks, ".mp4", 2);
    assert.equal(path.join(folder, exact).length, 240);
    assert.ok(exact.endsWith("-CD2-LTXC-U-4K.mp4"));
    assert.equal(fitsIntakeName(folder, exact), true);
    assert.equal(fitsIntakeName(folder, "a" + exact), false);
    const subs = [".srt", ".zh-CN.srt"];
    const variant = nameForIntake(folder, "ABC-123", title, marks, ".mp4", 0, subs, " 版本 2");
    assert.ok(variant.endsWith(" 版本 2-LTXC-U-4K.mp4"));
    assert.equal(path.join(folder, path.parse(variant).name + subs[1]).length, 240);
    assert.equal(compactIntakeName(folder, exact, "ABC-123"), exact);
    assert.equal(compactIntakeName(folder, "x".repeat(152) + "-LTX-4K.mp4", "ABC-123", subs, 2), "ABC-123-CD2-LTX-4K.mp4");
    assert.equal(compactIntakeName(folder, "x".repeat(152) + "-LTXC-U.mp4", "ABC-123", subs), "ABC-123-LTXC-U.mp4");
    assert.throws(() => nameForIntake(folder, "ABC-123", title, {}, ".mp4", 0, ["." + "s".repeat(150)]), /240/);
    assert.ok(!nameForIntake(folder, "ABC-123", "🟢".repeat(90), {}, ".mp4").includes("\uFFFD"));
  }
  const existing = oldVideo(1, "ABC-123", "-LTX", "fixture library old 1080p", actor, "[A.]");
  db.prepare("UPDATE works SET title=? WHERE id=1").run("[A.]ABC-123 [A].ABC-123 Fixture");
  const replacement = source("ABC-123.mp4");
  const subtitle = source("ABC-123.zh.srt", "fixture subtitles");
  const originalSubtitle = write(existing.replace(/\.mp4$/, ".zh.srt"), "original catalogue subtitle");
  db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,ext,size,modified_at)
    VALUES(4501,1,1,'replacement-original-subtitle','info',?,?,'.srt',?,?)`)
    .run(originalSubtitle, path.basename(originalSubtitle), fs.statSync(originalSubtitle).size, fs.statSync(originalSubtitle).mtime.toISOString());
  const stat = fs.statSync(replacement);
  const scan = await service.scan({ files: [{ name: path.basename(replacement), size: stat.size, modified: Math.floor(stat.mtimeMs) }] });
  assert.equal(scan.items[0].path, replacement);
  const draftSource = source("ZZZ-991.mp4", "before");
  const [originalDraftSource] = (await service.scan({ path: draftSource })).items;
  assert.deepEqual(originalDraftSource.signature, signature(fs.statSync(draftSource)));
  const draftComparison = { path: draftSource, phase: "index", code: "ZZZ-992", draftCodeSignature: originalDraftSource.signature };
  assert.equal((await service.compare(draftComparison)).code, "ZZZ-992");
  fs.writeFileSync(draftSource, "after!");
  const modifiedAt = new Date(fs.statSync(draftSource).mtimeMs + 5000);
  fs.utimesSync(draftSource, modifiedAt, modifiedAt);
  const [changedDraftSource] = (await service.scan({ path: draftSource })).items;
  assert.equal(changedDraftSource.size, originalDraftSource.size);
  assert.notDeepEqual(changedDraftSource.signature, originalDraftSource.signature);
  assert.equal((await service.compare(draftComparison)).code, "ZZZ-991");
  assert.equal((await service.compare({ ...draftComparison, draftCodeSignature: undefined, confirmSubtitleCode: true })).code, "ZZZ-992");
  fs.unlinkSync(draftSource);
  {
    const labeled = source("IPX-206_LTX_98T.mp4");
    const expected = new Map([
      [labeled, "IPX-206"],
      [source("ABC-937-ltx-98t.mp4"), "ABC-937"],
      [source("ipx-380LTX_98t.mkv"), "IPX-380"],
      [source("IPX-395_restored_wmLTX.98T-1080p.mp4"), "IPX-395"],
      [source("IPX-886_LTX_60FPS.VFI_98T.mp4"), "IPX-886"],
      [source("IPX-935_restored_11.2 LTX.mp4"), "IPX-935"],
      [source("IPX-566_LTX_98T DEF-418.mp4"), ""],
      [source("ABC-938 DEF-418-LTX-98T.mp4"), ""],
      [source("ABC-938_LTX_123.mp4"), ""]
    ]);
    const labelScan = await service.scan({ files: [...expected.keys()].map((file) => descriptor(file)) });
    assert.deepEqual(labelScan.unmatched, []);
    assert.deepEqual(new Map(labelScan.items.map(({ path, code }) => [path, code])), expected);
    const indexed = await service.compare({ path: source("labels/ABC-123_LTX_98T.mp4"), phase: "index" });
    assert.equal(indexed.files[0].id, 1);
    const subtitle = { path: labeled, contentBase64: Buffer.from(fixtureChineseSubtitle).toString("base64") };
    await assert.rejects(service["subtitle-import"]({ ...subtitle, name: "IPX-206 DEF-418_LTX_98T.zh-CN.srt" }),
      /字幕文件名中的番号与所选视频不一致/);
    const saved = await service["subtitle-import"]({ ...subtitle, name: "IPX-206_LTX_98T.zh-CN.srt" });
    assert.equal(bytes(saved.path), fixtureChineseSubtitle);
    const dated = await service["subtitle-download-direct"]({ path: source("ipzz-048LTX.mp4"), automatic: true });
    assert.equal(bytes(dated.path), fixtureChineseSubtitle);
    await assert.rejects(service["subtitle-import"]({ ...subtitle, name: "IPX-206 TW-2023-zh-CN.srt" }),
      /字幕文件名中的番号与所选视频不一致/);
    const transcribed = await service["subtitle-import"]({ ...subtitle, path: source("IPX-566_LTX_98T.mp4"),
      name: "IPX-566 (transcribed on 12-Dec-2024 12-30-00)-zh-CN.srt" });
    assert.equal(bytes(transcribed.path), fixtureChineseSubtitle);
  }
  const compared = await service.compare({ path: replacement });
  assert.equal(compared.code, "ABC-123");
  assert.equal(compared.files[0].id, 1);
  assert.equal(compared.files[0].a, true);
  await service.open({ path: replacement });
  await service.open({ path: existing, folder: true });
  assert.deepEqual(openCalls, [replacement, path.dirname(existing)]);

  const plan = await service.prepare({ action: "replace", path: replacement, oldId: 1, tags: { a: true } });
  assert.equal(plan.target, existing);
  const [replacedSubtitle] = plan.subtitleConflicts;
  assert.equal(replacedSubtitle.disposition, "preserved");
  assert.equal(replacedSubtitle.target, originalSubtitle);
  assert.equal(bytes(originalSubtitle), "original catalogue subtitle");
  assert(!fs.existsSync(replacedSubtitle.backup));
  assert.deepEqual((await service.compare({ path: replacement, phase: "source" })).source.migration,
    { jobId: plan.id, state: "prepared", target: "" });
  assert.equal(JSON.parse(db.prepare("SELECT plan_json FROM media_intake_jobs WHERE id=?").get(plan.id).plan_json).markFavorite, undefined);
  assert.equal(bytes(existing), "fixture library old 1080p");
  db.exec("CREATE TRIGGER fixture_refusal BEFORE UPDATE ON local_files BEGIN SELECT RAISE(ABORT,'fixture commit failure'); END");
  service.run(plan.id);
  assert.equal((await settle(plan)).state, "blocked");
  assert.equal(bytes(existing), "fixture library old 1080p");
  assert.equal(bytes(originalSubtitle), "original catalogue subtitle");
  assert(!fs.existsSync(replacedSubtitle.backup));
  assert(fs.existsSync(replacement)); assert(fs.existsSync(subtitle));
  db.exec("DROP TRIGGER fixture_refusal");
  service.run(plan.id);
  assert.equal((await settle(plan)).state, "completed");
  assert.equal(bytes(existing), "fixture incoming 1080p");
  assert.equal(bytes(originalSubtitle), "fixture subtitles");
  assert.equal(bytes(replacedSubtitle.backup), "original catalogue subtitle");
  assert.equal(db.prepare("SELECT file_id FROM local_files WHERE file_path=?").get(originalSubtitle).file_id, "replacement-original-subtitle");
  assert.equal(db.prepare("SELECT file_id FROM local_files WHERE file_path=?").get(replacedSubtitle.backup), undefined);
  assert(!fs.existsSync(replacement)); assert(!fs.existsSync(subtitle));
  await assert.rejects(service.compare({ path: replacement, phase: "index" }), /已核实迁移目标/);
  await assert.rejects(service.compare({ path: path.join(incoming, "ABC-124.mp4"), phase: "index" }), /未核实迁移目标/);
  assert.equal(db.prepare("SELECT file_id FROM local_files WHERE id=1").get().file_id, "video-1");
  assert.equal(service.run(plan.id).state, "completed");

  {
    const code = "RCPT-756", oldId = 4550;
    const target = oldVideo(oldId, code, "", "fixture previous library video");
    const input = source(`${code}.mp4`, "fixture version to be archived");
    const inputSignature = signature(fs.statSync(input));
    const review = { action: "replace", path: input, code, oldId, tags: { ltx: false } };
    const accepted = await service.prepare(review);
    const otherPreview = await service.prepare(review);
    service.run(accepted.id);
    const published = await settle(accepted);
    assert.equal(published.state, "completed");
    assert.equal(published.target, target);
    assert.equal(bytes(target), "fixture version to be archived");
    assert.equal(fs.existsSync(input), false);
    await assert.rejects(service.compare({ path: input, code, phase: "index" }), { statusCode: 409 });

    service.run(otherPreview.id);
    const failed = await settle(otherPreview);
    assert.equal(failed.state, "blocked");
    assert.ok(failed.updatedAt > published.updatedAt);
    await assert.rejects(service.compare({ path: input, code, phase: "index" }), (error) => {
      assert.equal(error.statusCode, 409, "a late failure for the same source must keep the verified migration target available");
      assert.ok(error.message.endsWith(target));
      return true;
    });

    source(path.basename(input), "a new fixture download at the same path");
    assert.notDeepEqual(signature(fs.statSync(input)), inputSignature);
    const newer = await service.prepare(review);
    assert.deepEqual((await service.compare({ path: input, code, phase: "source" })).source.migration,
      { jobId: newer.id, state: "prepared", target: "" });
    fs.unlinkSync(input);
    await assert.rejects(service.compare({ path: input, code, phase: "index" }), { statusCode: 404 });
  }

  {
    const code = "LOC-752", workId = 4540;
    const old = oldVideo(workId, code, "", "fixture previously archived video");
    const plannedFolder = path.dirname(old), markedFolder = path.join(actor, `[A].${path.basename(plannedFolder)}`);
    const work = { id: workId, directoryName: path.basename(plannedFolder) };
    const markers = createWorkLocalMutationService({
      getCoreDb: () => db, hasCoreDb: () => true, invalidateLibraryDerivedCaches() {}, libraryOpenRoots: () => [library],
      localWorkMarkerKey: (marker) => marker === "A" ? "A" : "",
      markerDirectoryName: (name, _marker, enabled) => enabled ? `[A].${stripLocalWorkMarkerPrefix(name)}` : stripLocalWorkMarkerPrefix(name),
      pathWithinRoot: inside, publicWork: (work) => work, relativeFromRoot: serviceOptions.relativeFromRoot,
      replacePathPrefix: (value, from, to) => value ? path.join(to, path.relative(from, value)) : "",
      resolveLibraryWorkByPublicId: (id) => String(id) === String(workId) ? work : null,
      safeStat: (file) => fs.statSync(file, { throwIfNoEntry: false }), sourcePathToAbsolute: (file) => path.resolve(file),
      workHasLocalMarker: (work) => hasLocalWorkMarkerPrefix(work.directoryName)
    });
    const scoped = createMediaIntakeService({ ...serviceOptions, markFavorite: (id) => markers.setWorkLocalMarker(String(id), "A", true) });
    db.exec("ATTACH DATABASE ':memory:' AS fanhao_images; CREATE TABLE fanhao_images.images (id INTEGER PRIMARY KEY, owner_type TEXT, owner_id INTEGER, local_path TEXT, updated_at TEXT)");
    try {
      const parts = [1, 2].map((part) => source(`${code}.CD${part}.mp4`, `fixture part ${part}`));
      const { items: [scanned] } = await scoped.scan({ path: parts[0] });
      assert.equal(scanned.package.loose, true);
      const relocation = await scoped.prepare({ action: "keep", path: scanned.path, oldId: workId, looseParts: true,
        packageMediaFingerprint: scanned.package.mediaFingerprint, supportsPackageConfirmation: true, tags: { a: true, ltx: false } });
      scoped.run(relocation.id);
      const receipt = await settle(relocation, scoped);
      assert.equal(receipt.state, "completed");
      assert.equal(receipt.target, path.join(markedFolder, path.basename(parts[0])));
      assert.equal(fs.existsSync(plannedFolder), false);
      const checkTarget = (part, expected) => assert.rejects(scoped.compare({ path: part, code, phase: "index" }), (error) => {
        assert.equal(error.statusCode, 409, "a completed [A] rename must still identify the published part");
        assert.ok(error.message.endsWith(expected));
        return true;
      });
      for (const [index, part] of parts.entries()) {
        const expected = path.join(markedFolder, path.basename(part));
        assert.equal(bytes(expected), `fixture part ${index + 1}`);
        await checkTarget(part, expected);
      }
      const second = path.join(markedFolder, path.basename(parts[1]));
      const savedPart = `${second}.fixture-original`;
      const originalTime = fs.statSync(second).mtime;
      fs.renameSync(second, savedPart);
      try {
        write(second, "fixture part X");
        fs.utimesSync(second, originalTime, originalTime);
        await assert.rejects(scoped.compare({ path: parts[1], code, phase: "index" }), { statusCode: 404 });
      } finally {
        fs.unlinkSync(second);
        fs.renameSync(savedPart, second);
      }
      assert.equal(markers.setWorkLocalMarker(String(workId), "A", false).changed, true);
      await checkTarget(parts[1], path.join(plannedFolder, path.basename(parts[1])));
    } finally {
      await scoped.close();
      db.exec("DETACH DATABASE fanhao_images");
    }
  }

  const sharedOld = oldVideo(4502, "ABC-826", "-LTX", "fixture shared 1080p");
  write(sharedOld.replace(/\.mp4$/, ".mkv"), "the other video owns the same sidecar");
  const sharedSidecar = write(sharedOld.replace(/\.mp4$/, ".zh.srt"), "shared subtitle");
  const sharedSource = source("ABC-826.mp4");
  source("ABC-826.zh.srt", "incoming subtitle for only one video");
  await assert.rejects(service.prepare({ action: "replace", path: sharedSource, oldId: 4502 }), /同名字幕/);
  assert.equal(bytes(sharedSidecar), "shared subtitle");

  const movingWithSidecar = source("SIDE-753.mp4", "fixture moving video");
  const newlySharedSidecar = source("SIDE-753.zh.srt", "fixture shared source subtitle");
  await service.metadata({ path: movingWithSidecar });
  const exclusivePreview = await service.prepare({ action: "new", path: movingWithSidecar });
  assert.equal(exclusivePreview.items.some(({ source }) => source === newlySharedSidecar), true);
  const siblingUsingSidecar = source("SIDE-753.mkv", "fixture sibling still using the subtitle");
  let ownershipFailure;
  try { service.run(exclusivePreview.id); }
  catch (error) { ownershipFailure = error; }
  const ownershipState = await settle(exclusivePreview);
  assert.equal(fs.existsSync(newlySharedSidecar), true,
    `an old preview must not remove a subtitle shared by a newly arrived video (task state ${ownershipState.state})`);
  assert.match(ownershipFailure?.message || ownershipState.error, /源外挂字幕的归属已改变/);
  assert.equal(bytes(siblingUsingSidecar), "fixture sibling still using the subtitle");
  assert.equal(bytes(movingWithSidecar), "fixture moving video");
  assert.equal(fs.existsSync(exclusivePreview.target), false);
  assert.equal(service.cancel(exclusivePreview.id).cancelled, true);
  const sharedPreview = await service.prepare({ action: "new", path: movingWithSidecar });
  assert.equal(sharedPreview.items.some(({ source }) => source === newlySharedSidecar), false);
  service.run(sharedPreview.id);
  assert.equal((await settle(sharedPreview)).state, "completed");
  assert.equal(bytes(sharedPreview.target), "fixture moving video");
  assert.equal(bytes(newlySharedSidecar), "fixture shared source subtitle");
  assert.equal(bytes(siblingUsingSidecar), "fixture sibling still using the subtitle");

  {
    const original = source("SIDE-754.mp4", "fixture already published video");
    const sidecar = source("SIDE-754.zh.srt", "fixture subtitle retained on cleanup retry");
    await service.metadata({ path: original });
    const plan = await service.prepare({ action: "new", path: original });
    const { target: archivedSidecar } = plan.items.find(({ source }) => source === sidecar);
    const unlink = fs.unlinkSync;
    let interrupted;
    try {
      fs.unlinkSync = (file) => {
        if (file === sidecar) throw Object.assign(new Error("fixture subtitle is temporarily in use"), { code: "EBUSY" });
        return unlink(file);
      };
      service.run(plan.id);
      interrupted = await settle(plan);
    } finally { fs.unlinkSync = unlink; }
    assert.equal(interrupted.state, "committed");
    assert.equal(fs.existsSync(original), false, "the earlier cleanup already removed the incoming video");
    assert.equal(bytes(plan.target), "fixture already published video");
    assert.equal(bytes(archivedSidecar), "fixture subtitle retained on cleanup retry");
    assert.equal(bytes(sidecar), "fixture subtitle retained on cleanup retry");
    const storedPlan = db.prepare("SELECT plan_json FROM media_intake_jobs WHERE id=?");
    const unfinishedPlan = storedPlan.get(plan.id).plan_json;

    const competing = source("SIDE-754 competing.mp4", "fixture competing replacement");
    const { id: publishedId } = db.prepare("SELECT id FROM local_files WHERE file_path=?").get(plan.target);
    const conflictServer = http.createServer((req, res) => routeFileWorkflows(req, res, new URL(req.url, "http://localhost"), {
      intake: service, requireLocalAdmin: () => true, requestAccess: () => ({ mode: "local" }), readJsonBody, sendJson
    }));
    await new Promise((resolve) => conflictServer.listen(0, "127.0.0.1", resolve));
    const conflictUrl = `http://127.0.0.1:${conflictServer.address().port}/api/fanhao/file-workflows/intake/`;
    const post = (route, body) => fetch(conflictUrl + route, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const candidate = { action: "replace", path: competing, oldId: publishedId, code: "SIDE-754" };
    const successorIds = [];
    try {
      const conflict = await post("prepare", candidate);
      assert.equal(conflict.status, 409, "an unfinished cleanup must reserve its published video");
      assert.match((await conflict.json()).error, /尚未收尾/);
      const originalPublished = path.join(path.dirname(plan.target), "fixture-original-published.previous");
      fs.renameSync(plan.target, originalPublished);
      try {
        write(plan.target, "x".repeat(Buffer.byteLength(bytes(originalPublished))));
        const oldTime = new Date("2020-01-01T00:00:00Z");
        fs.utimesSync(plan.target, oldTime, oldTime);
        const changedOutside = await post("prepare", candidate);
        assert.equal(changedOutside.status, 409, "an external file replacement without a durable successor must not release the old protection");
        assert.match((await changedOutside.json()).error, /尚未收尾/);
      } finally {
        if (fs.existsSync(plan.target)) fs.unlinkSync(plan.target);
        fs.renameSync(originalPublished, plan.target);
      }
      const updateReceiptAge = db.prepare("UPDATE media_intake_jobs SET updated_at=? WHERE id=?");
      const addHistory = db.prepare(`INSERT INTO media_intake_jobs (id,state,plan_json,created_at,updated_at)
        SELECT ?,'completed',plan_json,?,? FROM media_intake_jobs WHERE id=?`);
      try {
        updateReceiptAge.run("2000-01-01T00:00:00Z", plan.id);
        for (let index = 0; index < 31; index++) addHistory.run(`fixture-cleanup-history-${index}`, timestamp, timestamp, plan.id);
        const history = await (await fetch(conflictUrl + "jobs")).json();
        assert.equal(history.jobs.find(({ id }) => id === plan.id)?.state, "committed",
          "a cleanup that still reserves paths must stay visible beyond the recent history window");
      } finally {
        db.exec("DELETE FROM media_intake_jobs WHERE id LIKE 'fixture-cleanup-history-%'");
        updateReceiptAge.run(interrupted.updatedAt, plan.id);
      }
      const separate = await post("prepare", { action: "discard", path: competing, code: "SIDE-754" });
      assert.equal(separate.status, 200, "an unrelated input path may be discarded even with the same code");
      const { id: separateId } = await separate.json();
      assert.equal((await post(`jobs/${separateId}/cancel`, {})).status, 200);

      const sibling = source("SIDE-754.mkv", "fixture sibling added during the cleanup interruption");
      assert.equal((await post(`jobs/${plan.id}/run`, {})).status, 202);
      const completed = await settle(plan);
      assert.equal(completed.state, "completed");
      assert.equal(fs.existsSync(sidecar), true, "retrying committed cleanup must keep a sidecar that became shared");
      assert.equal(bytes(sidecar), "fixture subtitle retained on cleanup retry");
      assert.equal(bytes(sibling), "fixture sibling added during the cleanup interruption");
      assert.equal(bytes(archivedSidecar), "fixture subtitle retained on cleanup retry");
      assert.equal(completed.result.workId, interrupted.result.workId);

      const admitted = await post("prepare", candidate);
      assert.equal(admitted.status, 200, "the original receipt releases the work for a later replacement");
      const later = await admitted.json();
      successorIds.push(later.id);
      assert.equal((await post(`jobs/${later.id}/run`, {})).status, 202);
      assert.equal((await settle(later)).state, "completed");
      assert.equal(bytes(later.target), "fixture competing replacement");

      // Emulate a pre-upgrade cleanup receipt which survived an actual later replacement.
      const restoreReceipt = db.prepare("UPDATE media_intake_jobs SET state=?,plan_json=? WHERE id=?");
      const finishedPlan = storedPlan.get(plan.id).plan_json;
      try {
        restoreReceipt.run("committed", unfinishedPlan, plan.id);
        const nextSource = source("SIDE-754 later version.mp4");
        const admittedAfterSuccessor = await post("prepare", { ...candidate, path: nextSource });
        assert.equal(admittedAfterSuccessor.status, 200, "an old cleanup must not lock a proven successor's published video");
        const next = await admittedAfterSuccessor.json();
        successorIds.push(next.id);
        assert.equal((await post(`jobs/${next.id}/run`, {})).status, 202);
        assert.equal((await settle(next)).state, "completed");
        const afterMultipleReplacements = await post("prepare", { ...candidate, path: source("SIDE-754 final version.mp4") });
        assert.equal(afterMultipleReplacements.status, 200, "a chain of completed replacements must still release the old protection");
        const { id: admittedId } = await afterMultipleReplacements.json();
        assert.equal((await post(`jobs/${admittedId}/cancel`, {})).status, 200);
        assert.equal(service.detail(plan.id).state, "committed", "validating a successor must not rewrite the old receipt");
      } finally { restoreReceipt.run("completed", finishedPlan, plan.id); }
    } finally {
      // Keep the successor controls out of later history-window scenarios.
      const removeControl = db.prepare("DELETE FROM media_intake_jobs WHERE id=? AND state='completed'");
      for (const id of successorIds) removeControl.run(id);
      await new Promise((resolve) => conflictServer.close(resolve));
    }
  }

  const outsideFile = write(path.join(outside, "深层目录", "ABC-991", "ABC-991 (1)-LTX.mp4"), "outside video");
  const outsideSide = write(path.join(path.dirname(outsideFile), "ABC-991 (1)-LTX.zh.srt"), "outside subtitle");
  const outsideNote = write(path.join(path.dirname(outsideFile), "notes.txt"), "keep this directory");
  oldVideo(10, "ABC-991", "", "fixture library 1080p");
  assert.equal((await service.scan({ files: [descriptor(outsideFile)] })).items[0].path, outsideFile);
  assert.equal((await service.scan({ path: path.dirname(outsideFile) })).items[0].path, outsideFile);
  assert.equal((await service.scan({ path: outsideFile })).items[0].package, null);
  await service.open({ path: outsideFile });
  assert.equal(openCalls.at(-1), outsideFile);
  const duplicate = source(path.basename(outsideFile), bytes(outsideFile));
  const outsideStat = fs.statSync(outsideFile);
  fs.utimesSync(duplicate, outsideStat.atime, outsideStat.mtime);
  const ambiguousOutside = await service.scan({ files: [descriptor(outsideFile)] });
  assert.deepEqual(ambiguousOutside.items, []);
  assert.deepEqual(new Set(ambiguousOutside.unmatched[0].candidates), new Set([duplicate, outsideFile]));
  {
    const nativeOpen = fsp.opendir, order = [];
    fsp.opendir = (dir, ...args) => {
      if (dir === incoming) order.push("incoming");
      return nativeOpen(dir, ...args);
    };
    try {
      const found = await collectIntakeFiles({ files: [descriptor(duplicate)] }, [incoming], {
        searchRoots: async () => { order.push("fallback"); return [root, incoming]; }, excludedRoots: [library]
      });
      assert.deepEqual(order, ["incoming", "fallback"], "configured roots are searched before discovering fallback drives, and only once");
      assert.deepEqual(new Set(found.unmatched[0].candidates), new Set([duplicate, outsideFile]));
    } finally { fsp.opendir = nativeOpen; }
  }
  assert.equal((await service.scan({ files: [descriptor(outsideFile, `ABC-991/${path.basename(outsideFile)}`)] })).items[0].path, outsideFile);
  assert.deepEqual((await service.scan({ files: [descriptor(existing)] })).items, []);
  await assert.rejects(service.compare({ path: existing }), /馆藏/);
  const junction = path.join(outside, "library-link");
  fs.symlinkSync(library, junction, process.platform === "win32" ? "junction" : "dir");
  try {
    await assert.rejects(service.prepare({ action: "discard", path: path.join(junction, path.relative(library, existing)) }), /链接/);
  } finally { fs.unlinkSync(junction); }
  const outsidePlan = await service.prepare({ action: "keep", path: outsideFile, oldId: 10, tags: { u: true } });
  service.run(outsidePlan.id);
  assert.equal((await settle(outsidePlan)).state, "completed");
  assert.equal(bytes(outsidePlan.target), "outside video");
  assert.equal(bytes(outsidePlan.target.replace(/\.mp4$/, ".zh.srt")), "outside subtitle");
  assert(!fs.existsSync(outsideFile) && !fs.existsSync(outsideSide));
  assert(fs.existsSync(outsideNote) && fs.existsSync(duplicate));

  const video4k = oldVideo(20, "ABC-456", "-4K", "fixture library 2160p");
  const higher = source("ABC-456-LTX.mp4", "fixture incoming 2160p");
  const keep = await service.prepare({ action: "keep", path: higher, oldId: 20, tags: { c: true } });
  assert.match(keep.target, /-LTXC-4K\.mp4$/);
  service.run(keep.id);
  assert.equal((await settle(keep)).state, "completed");
  assert(fs.existsSync(video4k)); assert(fs.existsSync(keep.target));

  const markedOld = oldVideo(24, "ABC-458", "-LTX-4K", "fixture library 2160p");
  const markedSubtitle = write(markedOld.replace(/\.mp4$/, ".zh.srt"), "fixture library subtitle");
  db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name) VALUES(25,24,24,'subtitle-24','info',?,?)`)
    .run(markedSubtitle, path.basename(markedSubtitle));
  const markerRequest = { action: "mark", code: "ABC-458", oldId: 24, idempotencyKey: "4".repeat(32),
    oldSignature: signature(fs.statSync(markedOld)), tags: { u: true, c: true } };
  const marked = await service.prepare(markerRequest);
  assert.equal((await service.prepare(markerRequest)).id, marked.id);
  assert.match(marked.target, /-LTXC-U-4K\.mp4$/);
  assert.match(marked.items[1].target, /-LTXC-U-4K\.zh\.srt$/);
  db.exec("CREATE TRIGGER fixture_marker_failure BEFORE UPDATE ON local_files WHEN old.id=25 BEGIN SELECT RAISE(ABORT,'fixture marker failure'); END");
  service.run(marked.id);
  assert.equal((await settle(marked)).state, "blocked");
  assert(fs.existsSync(markedOld) && fs.existsSync(markedSubtitle));
  assert(!fs.existsSync(marked.target) && !fs.existsSync(marked.items[1].target));
  assert.equal(db.prepare("SELECT file_path FROM local_files WHERE id=24").get().file_path, markedOld);
  db.exec("DROP TRIGGER fixture_marker_failure");
  service.run(marked.id);
  assert.equal((await settle(marked)).state, "completed");
  assert(!fs.existsSync(markedOld) && !fs.existsSync(markedSubtitle));
  assert.equal(bytes(marked.target), "fixture library 2160p");
  assert.equal(bytes(marked.items[1].target), "fixture library subtitle");
  assert.deepEqual(db.prepare("SELECT file_id,file_path FROM local_files WHERE local_work_id=24 ORDER BY id").all().map((r) => [r.file_id, r.file_path]),
    [["video-24", marked.target], ["subtitle-24", marked.items[1].target]]);

  const newWork = source("ABC-789.mkv");
  await assert.rejects(service.prepare({ action: "new", path: newWork }), /115Chrome/);
  const meta = await service.metadata({ path: newWork });
  assert.equal(meta.metadata.actors[0], "Fixture Person");
  await assert.rejects(service.metadata({ path: newWork, detailUrl: "https://javdb.com.example.invalid/v/Fixture" }), /请粘贴 JavDB/);
  await assert.rejects(service.metadata({ path: newWork, detailUrl: "https://javdb.com/v/WrongFixture" }), /番号与 ABC-789 不一致/);
  await assert.rejects(service.metadata({ path: newWork, detailUrl: "https://javdb.com/v/GatewayFixture" }), /详情页返回 HTTP 502/);
  const newWorkRequest = { action: "new", path: newWork, tags: { a: true, ltx: false, u: true, c: true } };
  const imported = await service.prepare(newWorkRequest);
  assert.match(imported.target, /\[A\]\..+-UC\.mkv$/);
  service.run(imported.id);
  assert.equal((await settle(imported)).state, "completed");
  assert.match(bytes(path.join(path.dirname(imported.target), "info.txt")), /actor_names: Fixture Person/);
  assert.equal(db.prepare("SELECT release_date FROM works WHERE code='ABC-789'").get().release_date, "2025-03-01");
  assert(indexReads >= 3);

  const reusedSource = source("ABC-790.mkv");
  await service.metadata({ path: reusedSource });
  const reuseRequest = { ...newWorkRequest, path: reusedSource };
  const occupiedNewFolder = path.join(actor, "[A].ABC-790 New Work");
  fs.mkdirSync(occupiedNewFolder);
  const occupiedError = { statusCode: 409, message: `ABC-790 的目标作品目录已存在，请核对 ${occupiedNewFolder}` };
  const emptyFolderJob = await service.prepare(reuseRequest);
  const lateInfo = write(path.join(occupiedNewFolder, "info.txt"), "info added after preview");
  service.run(emptyFolderJob.id);
  assert.equal((await settle(emptyFolderJob)).state, "blocked");
  fs.unlinkSync(lateInfo);
  await service.cancel(emptyFolderJob.id);
  assert(fs.statSync(occupiedNewFolder).isDirectory(), "cancel preserves a pre-existing empty folder");
  const retainedInfo = write(path.join(occupiedNewFolder, "info.txt"), "original info");
  const retainedCover = write(path.join(occupiedNewFolder, "cover.jpg"), "original cover");
  const occupiedVideo = write(path.join(occupiedNewFolder, "nested", "already-present.iso"), "original video");
  await assert.rejects(service.prepare(reuseRequest), occupiedError);
  fs.unlinkSync(occupiedVideo);
  const reuse = await service.prepare(reuseRequest);
  assert.equal(path.dirname(reuse.target), occupiedNewFolder);
  assert.equal(reuse.items.length, 1, "existing info.txt is kept in place");
  const linkForReuse = fsp.link;
  fsp.link = async (from, to) => {
    await linkForReuse(from, to);
    if (from === reusedSource) write(occupiedVideo, "video added during transfer");
  };
  try {
    service.run(reuse.id);
    const blockedImport = await settle(reuse);
    assert.equal(blockedImport.state, "blocked");
    assert.equal(blockedImport.error, occupiedError.message);
  } finally { fsp.link = linkForReuse; }
  assert.equal(bytes(occupiedVideo), "video added during transfer");
  assert(!fs.existsSync(reuse.target));
  assert(fs.existsSync(reusedSource));
  fs.unlinkSync(occupiedVideo);
  service.run(reuse.id);
  const reused = await settle(reuse);
  assert.equal(reused.state, "completed");
  assert.equal(bytes(retainedInfo), "original info");
  assert.equal(bytes(retainedCover), "original cover");
  assert(!fs.existsSync(reusedSource));
  assert.equal(db.prepare("SELECT source_info_path FROM local_works WHERE id=?").get(reused.result.localId).source_info_path, retainedInfo);
  assert.deepEqual(db.prepare("SELECT file_type,file_path FROM local_files WHERE local_work_id=? ORDER BY file_type").all(reused.result.localId)
    .map(({ file_type, file_path }) => [file_type, file_path]), [["image", retainedCover], ["info", retainedInfo], ["video", reuse.target]]);
  console.log("media intake existing folder: preserved original assets and directory, blocked nested videos, retried after clearing the conflict");

  const vrGroups = [
    ["VRKM-173", ["VRKM-1873-A.decensored-LTX.mp4", "VRKM-1873-B.decensored-LTX.mp4"], true],
    ["fixture@SIS001@HUNVR-073-A", ["HUNVR-073-A.mp4", "HUNVR-073-B.mp4"], true],
    ["HUNVR-157", ["hunvr-157-1.mp4", "hunvr-157-2.mp4"], false],
    ["HUNVR-159", ["hunvr-159-1.mp4", "hunvr-159-2.mp4", "hunvr-159-3.mp4", "hunvr-159-4.mp4"], false],
    ["HUNVR-160", ["hunvr-160-1.mp4", "hunvr-160-2.mp4"], true]
  ];
  for (const [leaf, names, loose] of vrGroups) {
    const folder = path.join(incoming, leaf);
    const [first, second] = names.map((name) => write(path.join(folder, name), "fixture VR part"));
    if (leaf === "HUNVR-160") write(path.join(folder, "unknown clip.mp4"), "fixture unrelated clip");
    const ad = loose ? null : write(path.join(folder, "uur9 3.com.mp4"), "fixture advertisement");
    const scanned = await service.scan({ path: folder });
    const grouped = scanned.items.find((item) => item.package);
    assert.equal(scanned.items.length, leaf === "HUNVR-160" ? 2 : 1);
    assert.equal(Boolean(grouped.package.loose), loose);
    assert.deepEqual(grouped.package.videos.map(({ name }) => name), names);
    if (ad) {
      assert.deepEqual(grouped.package.ads, [path.basename(ad)]);
      const standaloneAd = await service.scan({ path: ad });
      assert.deepEqual(standaloneAd.items, []);
      assert.deepEqual(standaloneAd.skippedAds, [ad]);
    }
    assert.deepEqual((await service.compare({ path: first })).package.videos.map(({ name }) => name), names);
    await assert.rejects(service.compare({ path: second }), /正片已改变|已归入分段/);
  }
  const ungrouped = path.join(incoming, "title variants");
  write(path.join(ungrouped, "ABC-341-A.mp4"), "fixture variant A");
  write(path.join(ungrouped, "ABC-341-B.mp4"), "fixture variant B");
  assert((await service.scan({ path: ungrouped })).items.every(({ package: bundle }) => !bundle));
  for (const [dir, ext] of [["loose VR versions", ".mp4"], ["HUNVR-161", ".wmv"]]) {
    const folder = path.join(incoming, dir);
    const videos = ["A", "B", "C", "u", "C-8K"].map((marker, index) => ({
      id: index + 1, local_work_id: 1, work: { id: 1, code: "HUNVR-161" }, folder,
      file_path: write(path.join(folder, `HUNVR-161-${marker}${ext}`), "fixture VR video")
    }));
    for (const subset of [videos.slice(0, 3), videos]) {
      const groups = intakeLibraryPartGroups(subset);
      assert.deepEqual([...groups], [[1, [1, 2]], [2, [1, 2]]], "C and U editions must not extend or break an A/B replacement group");
    }
    const { items } = await service.scan({ path: folder });
    const grouped = items.find((item) => item.package);
    assert.deepEqual(grouped.package.videos.map(({ path }) => path), videos.slice(0, 2).map(({ file_path }) => file_path));
    assert.deepEqual(items.filter((item) => !item.package).map(({ path }) => path).sort(), videos.slice(2).map(({ file_path }) => file_path).sort());
  }
  console.log("media intake VR groups: lettered and numbered parts, ambiguous folders, separate versions and compact ad markers verified");

  const localFallback = source("ABC-937.mp4");
  const fallbackResult = await service.metadata({ path: localFallback });
  assert.equal(fallbackResult.metadata.source, "LTX 本地目录");
  assert.equal(fallbackResult.metadata.title, "LTX fixture title");
  assert.equal(fallbackResult.actors[0].folder, actor);
  await assert.rejects(service.metadata({ path: localFallback, detailUrl: "https://javdb.com/v/Fixture937" }), /详情页需要 JavDB 登录/);
  await assert.rejects(service.metadata({ path: source("ABC-938.mp4") }), /跳到了登录页/);
  const fallbackPlan = await service.prepare({ action: "new", path: localFallback });
  assert.match(fallbackPlan.target, /ABC-937 LTX fixture title-LTX\.mp4$/);
  service.cancel(fallbackPlan.id);

  const cross = source("ABC-991 系统文件传输 [fixture]'s.mp4");
  const item = { source: cross, temp: path.join(library, ".copy-fixture.part"), sourceSignature: signature(fs.statSync(cross)) };
  const nativeLink = fsp.link;
  const nativeLstat = fs.lstatSync;
  const crossSize = fs.statSync(cross).size;
  fsp.link = async () => { throw Object.assign(new Error("fixture EXDEV"), { code: "EXDEV" }); };
  // Damage the staged copy after the transfer finishes and before verification reads it from disk.
  let copied = false, damaged = false, roundedSource = false;
  fs.lstatSync = (file, options) => {
    if (copied && !damaged && file === item.temp) { damaged = true; fs.writeFileSync(file, Buffer.alloc(crossSize)); }
    const stat = nativeLstat(file, options);
    if (!roundedSource && file === cross && !options?.bigint && item.tempIdentity) {
      roundedSource = true;
      [stat.dev, stat.ino] = item.tempIdentity;
    }
    return stat;
  };
  try {
    await assert.rejects(stageIntakeFile(item, () => {}, (phase) => { if (phase === "copy") copied = true; }), /内容不一致/);
  } finally {
    fsp.link = nativeLink;
    fs.lstatSync = nativeLstat;
  }
  assert(roundedSource, "the fixture must exercise source/temp Number identity collision");
  assert(damaged);
  assert.equal(item.staged, undefined);
  assert.equal(fs.statSync(item.temp).size, crossSize);
  assert.equal(bytes(cross), "fixture incoming 1080p");
  const tempIdentity = item.tempIdentity;
  const moved = { copy: 0, verify: 0 };
  let usedNativeCopy = false;
  await stageIntakeFile(item, () => {}, (phase, size) => { moved[phase] += size; }, async (file, report) => {
    usedNativeCopy = true;
    fs.writeFileSync(file.temp, "incomplete");
    report(10);
    throw Object.assign(new Error("fixture Windows copy crash"), { code: 3221225477 });
  });
  assert.equal(usedNativeCopy, true, "a retry uses the original Windows copy path");
  assert.equal(bytes(item.temp), bytes(cross));
  assert.deepEqual(item.staged.slice(0, 2), tempIdentity);
  assert.deepEqual(moved, { copy: crossSize, verify: crossSize });

  const noInodeSource = source("ABC-823.mp4"), noInodeStage = path.join(actor, ".fixture-no-inode.part");
  fs.lstatSync = (file, options) => {
    const stat = nativeLstat(file, options);
    if (stat && (file === noInodeSource || file === noInodeStage)) stat.ino = options?.bigint ? 0n : 0;
    return stat;
  };
  try {
    const planFile = { source: noInodeSource, temp: noInodeStage, sourceSignature: signature(fs.lstatSync(noInodeSource)) };
    await stageIntakeFile(planFile, () => {});
    assert.equal(bytes(noInodeStage), bytes(noInodeSource));
    assert.equal(planFile.tempExactIdentity, null, "a newly created hard link can stage without proving a reusable identity");
    await assert.rejects(stageIntakeFile({ source: noInodeSource, temp: noInodeStage, sourceSignature: planFile.sourceSignature }, () => {}),
      /暂存文件身份已改变/, "an existing path without exact identity must not be adopted");
  } finally { fs.lstatSync = nativeLstat; }

  // A volume holds its own lane while another volume, a discard and a rename can run.
  let release;
  const heldLink = async () => {
    await new Promise((resolve) => { release = resolve; });
    throw Object.assign(new Error("fixture EXDEV"), { code: "EXDEV" });
  };
  const firstOld = oldVideo(30, "ABC-921", "-LTX", "fixture library old 1080p");
  oldVideo(31, "ABC-922", "-LTX", "fixture library old 1080p");
  oldVideo(33, "ABC-925", "-LTX", "fixture library old 1080p", path.join(archive, "Fixture Archive Person"));
  const firstSource = source("ABC-921.mp4"), secondSource = source("ABC-922.mp4");
  const archiveSource = source("ABC-925.mp4", "fixture incoming archive 1080p");
  const firstJob = await service.prepare({ action: "replace", path: firstSource, oldId: 30 });
  const secondJob = await service.prepare({ action: "replace", path: secondSource, oldId: 31 });
  const archiveJob = await service.prepare({ action: "replace", path: archiveSource, oldId: 33 });
  const conflictingDiscard = await service.prepare({ action: "discard", path: firstSource });
  const immediateOld = oldVideo(36, "ABC-928", "", "fixture library 1080p");
  const legacyOld = oldVideo(37, "ABC-929", "", "fixture library 1080p");
  const immediateMark = await service.prepare({ action: "mark", code: "ABC-928", oldId: 36,
    oldSignature: signature(fs.statSync(immediateOld)), tags: { c: true } });
  const legacyMark = await service.prepare({ action: "mark", code: "ABC-929", oldId: 37,
    oldSignature: signature(fs.statSync(legacyOld)), tags: { u: true } });
  const held = new Map();
  fsp.link = async (sourcePath, targetPath) => {
    await new Promise((resolve) => { held.set(sourcePath, resolve); });
    await nativeLink(sourcePath, targetPath);
  };
  try {
    service.run(firstJob.id);
    while (!held.has(firstSource)) await delay(5);
    // Distinct NTFS IDs can round to the same Number above 2^53. Exercise
    // only the admission check with that representation, while the second
    // job cannot start. The file transfers below use native identities.
    const preciseInodes = new Map([[firstSource, 2n ** 54n], [secondSource, 2n ** 54n + 1n]]);
    const savedSignatures = db.prepare("SELECT id,plan_json FROM media_intake_jobs WHERE id IN (?,?)")
      .all(firstJob.id, secondJob.id).map(({ id, plan_json }) => ({ id, signature: JSON.parse(plan_json).sourceSignature }));
    const saveSignature = db.prepare("UPDATE media_intake_jobs SET plan_json=json_set(plan_json,'$.sourceSignature',json(?)) WHERE id=?");
    const roundedInode = Number(preciseInodes.get(firstSource));
    assert.equal(roundedInode, Number(preciseInodes.get(secondSource)));
    let sameExactIdentity = true;
    try {
      for (const { id, signature } of savedSignatures) saveSignature.run(JSON.stringify([signature[0], roundedInode, ...signature.slice(2)]), id);
      fs.lstatSync = (file, options) => {
        const stat = nativeLstat(file, options);
        const inode = preciseInodes.get(file);
        if (stat && inode !== undefined) stat.ino = options?.bigint ? (sameExactIdentity ? preciseInodes.get(firstSource) : inode) : roundedInode;
        return stat;
      };
      assert.throws(() => service.run(secondJob.id), {
        statusCode: 409, message: `这个视频已在执行队列中。请在迁移记录中定位任务 ${firstJob.id}`
      });
      assert.equal(db.prepare("SELECT 1 FROM media_intake_queue WHERE job_id=?").get(secondJob.id), undefined);
      sameExactIdentity = false;
      assert.equal(service.run(secondJob.id).state, "queued", "different exact inodes must not conflict when their Number IDs round together");
    } finally {
      fs.lstatSync = nativeLstat;
      for (const { id, signature } of savedSignatures) saveSignature.run(JSON.stringify(signature), id);
    }
    assert.equal(service.run(archiveJob.id).state, "working");
    while (!held.has(firstSource) || !held.has(archiveSource)) await delay(5);
    assert.equal(service.detail(secondJob.id).position, 1);
    assert.equal(service.detail(firstJob.id).progress.total, fs.statSync(firstSource).size);
    assert.equal(service.detail(archiveJob.id).progress.total, fs.statSync(archiveSource).size);
    assert.equal(service.detail(firstJob.id).targetVolume, library);
    assert.equal(service.detail(archiveJob.id).targetVolume, archive);
    assert(fs.existsSync(firstSource) && fs.existsSync(firstOld));
    const sameCode = source("ABC-921-copy.mp4");
    await assert.rejects(service.prepare({ action: "replace", path: sameCode, code: "ABC-921", oldId: 30 }), /执行队列/);
    await assert.rejects(service.prepare({ action: "mark", code: "ABC-921", oldId: 30,
      oldSignature: signature(fs.statSync(firstOld)), tags: { c: true } }), /执行队列/);
    assert.equal(service.detail(firstJob.id).canCancel, true);
    assert.throws(() => service.run(conflictingDiscard.id), /执行队列/);
    assert.equal(service.cancel(conflictingDiscard.id).cancelled, true);
    const extra = source("ABC-923.mp4");
    const extraJob = await service.prepare({ action: "discard", path: extra });
    assert.equal(service.run(extraJob.id).position, 0);
    assert.equal((await settle(extraJob)).state, "completed");
    assert(!fs.existsSync(extra));
    assert.equal(service.run(immediateMark.id).position, 0);
    while (!held.has(immediateOld)) await delay(5);
    held.get(immediateOld)();
    assert.equal((await settle(immediateMark)).state, "completed");
    assert.equal(bytes(immediateMark.target), "fixture library 1080p");
    db.prepare(`UPDATE media_intake_jobs SET plan_json=json_set(plan_json,'$.disk',json('{"key":"main"}')) WHERE id=?`).run(legacyMark.id);
    db.prepare("INSERT INTO media_intake_queue(job_id) VALUES (?)").run(legacyMark.id);
    service.start();
    assert.equal(service.detail(legacyMark.id).position, 0);
    while (!held.has(legacyOld)) await delay(5);
    held.get(legacyOld)();
    assert.equal((await settle(legacyMark)).state, "completed");
    assert.equal(bytes(legacyMark.target), "fixture library 1080p");
    assert.equal(service.detail(secondJob.id).state, "queued");
    held.get(archiveSource)();
    assert.equal((await settle(archiveJob)).state, "completed");
    assert(!held.has(secondSource));
    held.get(firstSource)();
    while (!held.has(secondSource)) await delay(5);
    held.get(secondSource)();
    assert.equal((await settle(firstJob)).state, "completed");
    assert.equal((await settle(secondJob)).state, "completed");
    assert.equal(service.detail(firstJob.id).progress, null);
    assert.equal(bytes(firstOld), "fixture incoming 1080p");
    assert(!fs.existsSync(firstSource) && !fs.existsSync(secondSource));
  } finally { fsp.link = nativeLink; for (const resume of held.values()) resume(); }

  {
    let share = "\\\\fixture\\library";
    let device = "before";
    let releaseCopy;
    const copyGate = new Promise((resolve) => { releaseCopy = resolve; });
    let copyStarted;
    const copying = new Promise((resolve) => { copyStarted = resolve; });
    const thirdVolume = path.join(library, "[Fixture Third Volume]");
    const sameVolume = path.join(library, "[Fixture Same Volume]");
    const capacity = (folder) => folder === archive ? 200n : folder === thirdVolume ? 300n : 100n;
    const smbService = createMediaIntakeService({ ...serviceOptions, libraryRoots: [...serviceOptions.libraryRoots, thirdVolume, sameVolume],
      targetShare: () => share, targetDevice: (folder) => capacity(folder) === 100n ? device : capacity(folder).toString(),
      targetCapacity: capacity });
    const firstSource = source("ABC-954.mp4"), secondSource = source("ABC-955.mp4"), remappedSource = source("ABC-956.mp4");
    oldVideo(4521, "ABC-954", "-LTX", "fixture old video");
    oldVideo(4522, "ABC-955", "-LTX", "fixture old video");
    const remappedOld = oldVideo(4523, "ABC-956", "-LTX", "fixture old video");
    oldVideo(4524, "ABC-957", "-LTX", "fixture old video", archive);
    oldVideo(4525, "ABC-958", "-LTX", "fixture old video", thirdVolume);
    oldVideo(4526, "ABC-959", "-LTX", "fixture old video", sameVolume);
    const first = await smbService.prepare({ action: "replace", path: firstSource, oldId: 4521 });
    const second = await smbService.prepare({ action: "replace", path: secondSource, oldId: 4522 });
    const remapped = await smbService.prepare({ action: "replace", path: remappedSource, oldId: 4523 });
    const legacy = await smbService.prepare({ action: "replace", path: source("ABC-957.mp4"), oldId: 4524 });
    const third = await smbService.prepare({ action: "replace", path: source("ABC-958.mp4"), oldId: 4525 });
    const sameBacking = await smbService.prepare({ action: "replace", path: source("ABC-959.mp4"), oldId: 4526 });
    fsp.link = async (file, destination) => {
      if (file === firstSource) { copyStarted(); await copyGate; }
      if (file === remappedSource) share = "\\\\fixture\\different-share";
      return nativeLink(file, destination);
    };
    try {
      smbService.run(first.id);
      await copying;
      device = "after";
      assert.equal(smbService.run(second.id).state, "queued");
      assert.equal(smbService.run(sameBacking.id).state, "queued");
      const legacyDisk = JSON.stringify({ key: `smb:${share}`, label: archive });
      db.prepare("UPDATE media_intake_jobs SET plan_json=json_set(plan_json,'$.disk',json(?)) WHERE id=?").run(legacyDisk, legacy.id);
      db.prepare("INSERT INTO media_intake_queue(job_id) VALUES (?)").run(legacy.id);
      assert.equal(smbService.run(third.id).state, "working");
      assert.equal((await settle(legacy, smbService)).state, "completed");
      assert.equal((await settle(third, smbService)).state, "completed");
      assert.equal(smbService.detail(second.id).state, "queued");
      releaseCopy();
      assert.equal((await settle(first, smbService)).state, "completed");
      assert.equal((await settle(second, smbService)).state, "completed");
      assert.equal((await settle(sameBacking, smbService)).state, "completed");
      smbService.run(remapped.id);
      const blocked = await settle(remapped, smbService);
      assert.equal(blocked.state, "blocked");
      assert.equal(blocked.error, "目标网络共享已改变，请重新核对");
      assert.equal(bytes(remappedOld), "fixture old video");
      assert(fs.existsSync(remappedSource));
      assert.equal(smbService.cancel(remapped.id).cancelled, true);
    } finally {
      fsp.link = nativeLink;
      releaseCopy();
      await smbService.close();
    }
  }

  // A separate SQLite connection can acquire the write lock after the files
  // have been published and the index refresh begins. The receipt and owner
  // release must survive that lock without executing the file operation again.
  const receiptLocker = new DatabaseSync(path.join(root, "fixture.sqlite"));
  const { timeout: fixtureBusyTimeout } = db.prepare("PRAGMA busy_timeout").get();
  db.exec("PRAGMA busy_timeout=5000");
  let receiptRefreshes = 0, lockedAt = 0;
  const receiptService = createMediaIntakeService({ ...serviceOptions, onIndexChanged() {
    if (++receiptRefreshes === 1) {
      receiptLocker.exec("BEGIN IMMEDIATE");
      lockedAt = performance.now();
    }
  } });
  const receiptServer = http.createServer((req, res) => routeFileWorkflows(req, res, new URL(req.url, "http://localhost"), {
    intake: receiptService, requireLocalAdmin: () => true, requestAccess: () => ({ mode: "local" }), readJsonBody, sendJson
  }));
  await new Promise((resolve) => receiptServer.listen(0, "127.0.0.1", resolve));
  try {
    const first = oldVideo(38, "TST-930", "-LTX", "original 1080p");
    const second = oldVideo(39, "TST-940", "-LTX", "original 1080p");
    const input = source("TST-930.mp4", "replacement one 1080p");
    const follower = source("TST-940.mp4", "replacement two 1080p");
    const job = await receiptService.prepare({ action: "replace", path: input, oldId: 38 });
    const next = await receiptService.prepare({ action: "replace", path: follower, oldId: 39 });
    receiptService.run(job.id);
    assert.equal(receiptService.run(next.id).state, "queued");
    for (let i = 0; i < 160 && !lockedAt; i++) await delay(20);
    assert(lockedAt, "the second connection must hold the real write lock during terminal receipt publication");
    assert(performance.now() - lockedAt < 2000, "the retry must yield to the event loop before the configured 5-second timeout");
    assert.equal(db.prepare("PRAGMA busy_timeout").get().timeout, 5000, "the receipt retry must restore the shared connection timeout");
    assert.equal(receiptService.detail(job.id).state, "committed");
    assert.equal(receiptService.detail(next.id).state, "queued");
    assert.equal(bytes(first), "replacement one 1080p");
    assert(!fs.existsSync(input));
    const queuedBefore = db.prepare("SELECT sequence FROM media_intake_queue WHERE job_id=?").get(next.id);
    const runAgain = await fetch(`http://127.0.0.1:${receiptServer.address().port}/api/fanhao/file-workflows/intake/jobs/${next.id}/run`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(8000)
    });
    assert.equal(runAgain.status, 202, "repeating an accepted run must return its queue receipt while another writer holds the lock");
    const queuedReceipt = await runAgain.json();
    assert.deepEqual([queuedReceipt.id, queuedReceipt.state, queuedReceipt.active], [next.id, "queued", true]);
    assert.deepEqual(db.prepare("SELECT sequence FROM media_intake_queue WHERE job_id=?").get(next.id), queuedBefore);
    receiptLocker.exec("COMMIT");
    lockedAt = 0;
    assert.equal((await settle(job)).state, "completed");
    assert.equal((await settle(next)).state, "completed");
    assert.equal(bytes(second), "replacement two 1080p");
    assert.equal(receiptRefreshes, 2, "retrying the journal write must not repeat either index refresh");
    assert.deepEqual(db.prepare("SELECT owner FROM media_intake_jobs WHERE id IN (?,?)").all(job.id, next.id).map(({ owner }) => owner), ["", ""]);
  } finally {
    if (lockedAt) receiptLocker.exec("ROLLBACK");
    await new Promise((resolve) => receiptServer.close(resolve));
    await receiptService.close();
    receiptLocker.close();
    db.exec(`PRAGMA busy_timeout=${fixtureBusyTimeout}`);
  }

  // Stop after a published migration, while another connection still owns the receipt's write lock.
  for (const [oldId, code, releaseWhileStopping] of [[4528, "TST-961", true], [4529, "TST-962", false]]) {
    const stopLocker = new DatabaseSync(path.join(root, "fixture.sqlite"));
    const stopLockHeld = Promise.withResolvers();
    let stopLocked = false, stopUnlock, stopRefreshes = 0;
    const unlock = () => { stopLocker.exec("COMMIT"); stopLocked = false; };
    const stoppingIntake = createMediaIntakeService({ ...serviceOptions, onIndexChanged() {
      ++stopRefreshes;
      stopLocker.exec("BEGIN IMMEDIATE");
      stopLocked = true;
      stopLockHeld.resolve();
    } });
    try {
      const old = oldVideo(oldId, code, "-LTX", "original before shutdown");
      const input = source(`${code}.mp4`, "replacement finished before shutdown");
      const job = await stoppingIntake.prepare({ action: "replace", path: input, oldId });
      stoppingIntake.run(job.id);
      await Promise.race([stopLockHeld.promise, delay(5000, undefined, { ref: false }).then(() => assert.fail("expected a lock during shutdown"))]);
      const stop = stoppingIntake.close();
      const durable = () => db.prepare("SELECT owner,state FROM media_intake_jobs WHERE id=?").get(job.id);
      if (releaseWhileStopping) {
        stopUnlock = delay(120).then(unlock);
        await stop;
      } else {
        await assert.rejects(stop, /洗版任务终态回执未保存/, "a persistent write lock must report incomplete shutdown");
        assert.equal(durable().state, "committed");
        assert(durable().owner, "the unresolved receipt must keep its durable claim");
        unlock();
        await stoppingIntake.close();
      }
      const { state, owner } = durable();
      assert.deepEqual([state, owner], ["completed", ""],
        "graceful shutdown must persist the already executed task before it reports success");
      assert.equal(bytes(old), "replacement finished before shutdown");
      assert(!fs.existsSync(input));
      assert.equal(stopRefreshes, 1, "shutdown must retry only writing the receipt");
    } finally {
      await stopUnlock;
      if (stopLocked) stopLocker.exec("ROLLBACK");
      try { await stoppingIntake.close(); } finally { stopLocker.close(); }
    }
  }

  // A partially deleted standalone source must keep its receipt and remaining cleanup after restart.
  const discardRecoveryDbPath = path.join(root, "discard-recovery.sqlite");
  let discardDb = new DatabaseSync(discardRecoveryDbPath);
  discardDb.exec("CREATE TABLE local_works(id INTEGER PRIMARY KEY); CREATE TABLE local_files(file_path TEXT)");
  const createDiscardIntake = () => createMediaIntakeService({ ...serviceOptions, getDb: () => discardDb });
  let discardIntake = createDiscardIntake();
  const discardServer = http.createServer((req, res) => routeFileWorkflows(req, res, new URL(req.url, "http://localhost"), {
    intake: discardIntake, requireLocalAdmin: () => true, requestAccess: () => ({ mode: "local" }), readJsonBody, sendJson
  }));
  await new Promise((resolve) => discardServer.listen(0, "127.0.0.1", resolve));
  const discardUrl = `http://127.0.0.1:${discardServer.address().port}/api/fanhao/file-workflows/intake/`;
  const discardPost = (route, input = {}) => fetch(discardUrl + route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input)
  });
  try {
    const video = source("DSC-971.mp4"), sidecar = source("DSC-971.zh.srt", fixtureChineseSubtitle);
    const unrelated = source("DSC-972.en.srt", "unrelated fixture subtitles");
    const prepared = await discardPost("prepare", { action: "discard", path: video });
    assert.equal(prepared.status, 200);
    const job = await prepared.json();
    const route = `jobs/${job.id}`;
    assert.deepEqual(job.discardSubtitles, [sidecar]);
    const input = { discardDecision: { reasons: ["quality"], ltx: false } };
    const nativeUnlink = fs.unlinkSync;
    fs.unlinkSync = (file, ...args) => {
      if (file === video) assert.equal(discardDb.prepare("SELECT state FROM media_intake_jobs WHERE id=?").get(job.id).state, "committed",
        "the cleanup phase must be durable before deleting the source");
      if (file === sidecar) throw Object.assign(new Error("synthetic sidecar held open"), { code: "EBUSY" });
      return nativeUnlink(file, ...args);
    };
    try {
      assert.equal((await discardPost(`${route}/run`, input)).status, 202);
      await settle(job, discardIntake);
      assert(!fs.existsSync(video) && fs.existsSync(sidecar), "the video was discarded before subtitle cleanup failed");
      const abandoned = await discardPost(`${route}/cancel`, { remove: true });
      assert.equal(abandoned.status, 409, "a partial discard must not erase its cleanup record when abandoned");
      assert.match((await abandoned.json()).error, /丢弃已开始/);
      const recorded = await (await fetch(discardUrl + route)).json();
      assert.deepEqual([recorded.state, recorded.canRemove, recorded.active], ["committed", false, false]);
    } finally { fs.unlinkSync = nativeUnlink; }

    await discardIntake.close();
    discardDb.close();
    discardDb = new DatabaseSync(discardRecoveryDbPath);
    discardIntake = createDiscardIntake();
    // A failed deletion can only finish by retrying the original job, even after it ages out of history.
    discardDb.prepare("UPDATE media_intake_jobs SET updated_at=? WHERE id=?").run("2000-01-01T00:00:00Z", job.id);
    const anotherSource = source("DSC-974.mp4");
    for (let index = 0; index < 30; index++) await discardIntake.prepare({ action: "discard", path: anotherSource });
    const history = await (await fetch(discardUrl + "jobs")).json();
    assert.equal(history.jobs.find(({ id }) => id === job.id)?.state, "committed",
      "partial discard must remain visible for cleanup beyond the recent history window");
    assert.equal((await discardPost(`${route}/run`)).status, 202);
    assert.equal((await settle(job, discardIntake)).state, "completed");
    assert(!fs.existsSync(sidecar));
    assert.equal(bytes(unrelated), "unrelated fixture subtitles");
    assert.deepEqual(discardIntake.discardStats().records.map(({ reasons }) => reasons), [["quality"]]);

    const changed = source("DSC-973.mp4");
    const changedPlan = await (await discardPost("prepare", { action: "discard", path: changed })).json();
    fs.appendFileSync(changed, "later content");
    assert.equal((await discardPost(`jobs/${changedPlan.id}/run`)).status, 202);
    const rejected = await settle(changedPlan, discardIntake);
    assert.deepEqual([rejected.state, rejected.canRemove], ["blocked", true], "identity validation must run before committing any deletion");
    assert.equal((await discardPost(`jobs/${changedPlan.id}/cancel`)).status, 200);
    assert(bytes(changed).endsWith("later content"));
  } finally {
    await new Promise((resolve) => discardServer.close(resolve));
    try { await discardIntake.close(); } finally { discardDb.close(); }
  }

  // A stopped instance leaves confirmed, unclaimed jobs for startup to resume.
  const priorService = createMediaIntakeService(serviceOptions);
  oldVideo(34, "ABC-926", "-LTX", "fixture library old 1080p");
  oldVideo(35, "ABC-927", "-LTX", "fixture library old 1080p");
  const inFlight = await priorService.prepare({ action: "replace", path: source("ABC-926.mp4"), oldId: 34 });
  const afterRestart = await priorService.prepare({ action: "replace", path: source("ABC-927.mp4"), oldId: 35 });
  release = null;
  fsp.link = heldLink;
  try {
    priorService.run(inFlight.id);
    while (!release) await delay(5);
    assert.equal(service.detail(inFlight.id).active, true, "the claim of another live service must remain active");
    assert.equal(priorService.run(afterRestart.id).state, "queued");
    priorService.beginStop();
    release();
    await priorService.close();
    assert.equal(service.detail(afterRestart.id).state, "queued");
  } finally { fsp.link = nativeLink; release?.(); await priorService.close(); }
  const resumedDb = new DatabaseSync(path.join(root, "fixture.sqlite"));
  const resumedService = createMediaIntakeService({ ...serviceOptions, getDb: () => resumedDb });
  try {
    resumedService.start();
    assert.equal((await settle(afterRestart)).state, "completed");
  } finally { await resumedService.close(); resumedDb.close(); }

  // A stale claim must not become active again when its PID belongs to a newer process.
  const reusedPidSource = source("OWN-001.mp4");
  const reusedPidJob = await service.prepare({ action: "discard", path: reusedPidSource });
  const setClaim = db.prepare("UPDATE media_intake_jobs SET state='working',owner=?,updated_at=? WHERE id=?");
  const currentStamp = new Date().toISOString();
  setClaim.run(`${process.pid}:live-legacy-owner`, currentStamp, reusedPidJob.id);
  assert.equal(service.detail(reusedPidJob.id).active, true);
  for (const [claim, updatedAt] of [
    [`${process.pid}:legacy-owner`, "2000-01-01T00:00:00.000Z"],
    [`${process.pid}:different-generation:1`, currentStamp]
  ]) {
    setClaim.run(claim, updatedAt, reusedPidJob.id);
    const listed = service.list().find(({ id }) => id === reusedPidJob.id);
    assert.equal(listed.state, "interrupted");
    assert.equal(listed.active, false);
    assert.equal(service.detail(reusedPidJob.id).canRemove, true);
    assert.equal(bytes(reusedPidSource), "fixture incoming 1080p");
  }
  assert.equal((await service.cancel(reusedPidJob.id)).cancelled, true);
  assert.equal(bytes(reusedPidSource), "fixture incoming 1080p");

  // Abandoning a failed job removes only its own staged files.
  const failedOld = oldVideo(32, "ABC-924", "-LTX", "fixture library old 1080p");
  const failedSource = source("ABC-924.mp4");
  const failedJob = await service.prepare({ action: "replace", path: failedSource, oldId: 32 });
  db.exec("CREATE TRIGGER fixture_refusal BEFORE UPDATE ON local_files BEGIN SELECT RAISE(ABORT,'fixture commit failure'); END");
  service.run(failedJob.id);
  assert.equal((await settle(failedJob)).state, "blocked");
  db.exec("DROP TRIGGER fixture_refusal");
  assert(fs.readdirSync(path.dirname(failedOld)).some((name) => name.startsWith(".fh-")));
  const readStage = (job) => JSON.parse(db.prepare("SELECT plan_json FROM media_intake_jobs WHERE id=?").get(job.id).plan_json).files[0];
  const failedStage = readStage(failedJob);
  const savedStage = path.join(root, "saved-owned-stage.part");
  const exactStage = fs.statSync(failedStage.temp, { bigint: true });
  assert.deepEqual(failedStage.tempExactIdentity, [String(exactStage.dev), String(exactStage.ino)]);
  fs.renameSync(failedStage.temp, savedStage);
  write(failedStage.temp, "different file at the staged path");
  assert.throws(() => service.cancel(failedJob.id), /暂存文件归属无法确认.*已保留文件/);
  assert.equal(service.detail(failedJob.id).state, "blocked");
  assert.equal(bytes(failedStage.temp), "different file at the staged path");
  assert.equal(bytes(savedStage), bytes(failedSource));
  assert.equal(bytes(failedOld), "fixture library old 1080p");
  fs.renameSync(failedStage.temp, path.join(root, "saved-replacement-stage.part"));
  fs.renameSync(savedStage, failedStage.temp);
  assert.equal(service.cancel(failedJob.id).cancelled, true);
  assert(!fs.readdirSync(path.dirname(failedOld)).some((name) => name.startsWith(".fh-")));
  assert.equal(bytes(failedOld), "fixture library old 1080p");
  assert.equal(fs.statSync(failedSource).nlink, 1);

  const collisionOld = oldVideo(4527, "ABC-820", "-LTX", "fixture old before stage collision");
  const collisionSource = source("ABC-820.mp4");
  const collisionJob = await service.prepare({ action: "replace", path: collisionSource, oldId: 4527 });
  const collisionStage = write(readStage(collisionJob).temp, "unrelated stage collision");
  service.run(collisionJob.id);
  assert.equal((await settle(collisionJob)).state, "blocked");
  assert.equal(readStage(collisionJob).tempIdentity, undefined);
  assert.throws(() => service.cancel(collisionJob.id), /暂存文件归属无法确认.*已保留文件/);
  assert.equal(bytes(collisionStage), "unrelated stage collision");
  assert.equal(bytes(collisionOld), "fixture old before stage collision");
  const clearedCollision = path.join(root, "saved-collision.part");
  fs.renameSync(collisionStage, clearedCollision);
  service.run(collisionJob.id);
  assert.equal((await settle(collisionJob)).state, "completed");
  assert.equal(bytes(collisionOld), "fixture incoming 1080p");
  assert.equal(bytes(clearedCollision), "unrelated stage collision");

  const pending = source("ABC-912.mp4");
  source("ABC-912.mp4.115chrome_123.cfg", "partial");
  await assert.rejects(service.prepare({ action: "discard", path: pending }), /未完成下载/);
  const drift = source("ABC-913.mp4");
  const stale = await service.prepare({ action: "discard", path: drift });
  fs.appendFileSync(drift, "changed"); service.run(stale.id);
  assert.equal((await settle(stale)).state, "blocked"); assert(fs.existsSync(drift));
  await assert.rejects(service.prepare({ action: "discard", path: video4k }), /根目录|馆藏/);
  service.cancel(stale.id);

  const firstAd = "社 區 最 新 情 報.mp4";
  const secondAd = "台湾uu美少女直播 20年信誉保证服务全球.mp4";
  const priorPackageVideo = oldVideo(46, "ABC-940", "", "fixture library old 1080p");
  const packageOld = priorPackageVideo.replace(/\.mp4$/, ".wmv");
  fs.renameSync(priorPackageVideo, packageOld);
  db.prepare("UPDATE local_files SET file_path=?,name=? WHERE id=46").run(packageOld, path.basename(packageOld));
  const librarySrt = write(`${packageOld}_1587573784.srt`, "fixture old library subtitles");
  db.prepare("INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name) VALUES(44,46,46,'old-srt-46','info',?,?)")
    .run(librarySrt, path.basename(librarySrt));
  const packaged = source("ABC-940-LTX/489155.com@ABC-940-LTX.mp4");
  const packageDir = path.dirname(packaged);
  source(`ABC-940-LTX/${firstAd}`);
  source(`ABC-940-LTX/${secondAd}`);
  const downloadedSubtitle = source("ABC-940-LTX/489155.com@ABC-940-LTX.zh.srt", "download subtitle");
  const packageScan = await service.scan({ path: packageDir });
  assert.equal(packageScan.items.length, 1);
  assert.equal(packageScan.items[0].path, packaged);
  assert.deepEqual(new Set(packageScan.items[0].package.ads), new Set([firstAd, secondAd]));
  const singleScan = await service.scan({ path: packaged });
  assert.deepEqual(singleScan.items[0].package, packageScan.items[0].package);
  const packagedStat = fs.statSync(packaged);
  const filePickerScan = await service.scan({ files: [{ name: path.basename(packaged), size: packagedStat.size, modified: Math.floor(packagedStat.mtimeMs) }] });
  assert.deepEqual(filePickerScan.items[0].package, packageScan.items[0].package);
  assert.deepEqual((await service.compare({ path: packaged })).package, packageScan.items[0].package);
  await assert.rejects(service.prepare({ action: "discard", path: packaged }), /确认整个文件夹/);
  await assert.rejects(service.prepare({ action: "replace", path: packaged, oldId: 46 }), /确认整个文件夹/);
  const packageComparison = await service.compare({ path: packaged, packageFolder: packageDir });
  const packageInput = { action: "replace", path: packaged, packageFolder: packageDir,
    packageFingerprint: packageComparison.package.fingerprint, oldId: 46 };
  const addPackageRecord = db.prepare("INSERT INTO local_works(work_id, local_path) VALUES (?, ?)");
  const foreignPackagePath = path.join(packageDir, "已有目录").replaceAll("\\", "/");
  const { lastInsertRowid: conflictingPackage } = addPackageRecord.run(46, foreignPackagePath);
  await assert.rejects(service.prepare(packageInput), /目录包含已入库文件/);
  db.prepare("DELETE FROM local_works WHERE id = ?").run(conflictingPackage);
  const packagePlan = await service.prepare(packageInput);
  assert.equal(packagePlan.items.length, 3);
  assert.equal(packagePlan.package.subtitles.length, 1);
  assert.match(packagePlan.items[1].target, /-LTX\.zh\.srt$/);
  assert(!packagePlan.items[1].retainedSubtitle);
  assert(packagePlan.items[2].retainedSubtitle);
  assert.match(packagePlan.items[2].target, /-LTX\.srt$/);
  assert.equal(fs.readdirSync(packageDir).length, 4);
  const extra = source("ABC-940-LTX/new.txt", "arrived after confirmation");
  fs.writeFileSync(downloadedSubtitle, "updated download subtitle");
  service.run(packagePlan.id);
  assert.equal((await settle(packagePlan)).state, "blocked");
  assert.equal(fs.readdirSync(packageDir).length, 5);
  assert.equal(bytes(packageOld), "fixture library old 1080p");
  service.cancel(packagePlan.id);
  await assert.rejects(service.prepare(packageInput), /下载包内容已改变/);
  const approvedPackage = await service.compare({ path: packaged, packageFolder: packageDir });
  fs.unlinkSync(extra);
  const currentPackage = await service.prepare({ ...packageInput, packageFingerprint: approvedPackage.package.fingerprint,
    packageMediaFingerprint: approvedPackage.package.mediaFingerprint });
  fs.unlinkSync(path.join(packageDir, firstAd));
  const unreviewed = source("ABC-940-LTX/unreviewed.txt", "new file after approval");
  db.exec("CREATE TRIGGER package_refusal BEFORE UPDATE ON local_files BEGIN SELECT RAISE(ABORT,'fixture package commit failure'); END");
  service.run(currentPackage.id);
  assert.equal((await settle(currentPackage)).state, "blocked");
  assert.equal(fs.readdirSync(packageDir).length, 4);
  assert.equal(bytes(librarySrt), "fixture old library subtitles");
  db.exec("DROP TRIGGER package_refusal");
  service.run(currentPackage.id);
  assert.equal((await settle(currentPackage)).state, "completed");
  assert.deepEqual(fs.readdirSync(packageDir), [path.basename(unreviewed)]);
  assert.equal(bytes(unreviewed), "new file after approval");
  assert.equal(service.detail(currentPackage.id).result.sourceFolderRemaining, packageDir);
  assert.deepEqual(fs.readdirSync(path.dirname(packageOld)).sort(), currentPackage.items.map((item) => path.basename(item.target)).sort());
  assert.equal(bytes(currentPackage.items[1].target), "updated download subtitle");
  assert.equal(bytes(currentPackage.items[2].target), "fixture old library subtitles");
  assert.deepEqual({ ...db.prepare("SELECT file_id,file_path FROM local_files WHERE id=44").get() },
    { file_id: "old-srt-46", file_path: currentPackage.items[2].target });
  assert.equal(db.prepare("SELECT file_id FROM local_files WHERE id=46").get().file_id, "video-46");

  const promoMain = source("ABC-980-LTX/489155.com@ABC-980-LTX.mp4");
  const promoFolder = path.dirname(promoMain);
  const promos = [
    "18禁游戏22HY.CC热门推荐.mp4",
    "2048/澳门银河赌场-注册免费送36元.mp4",
    "2048/美女荷官竟然被....vip1196.mp4",
    "2048/哥哥快来大饱眼福uuf39.com.mp4",
    "2048/美女直播.mp4",
    "宣傳文件/594.wmv",
  ];
  for (const promo of promos) source("ABC-980-LTX/" + promo);
  const promoScan = await service.scan({ path: promoFolder });
  assert.deepEqual(promoScan.items.map(({ path }) => path), [promoMain]);
  assert.deepEqual(new Set(promoScan.items[0].package.ads), new Set(promos.map((promo) => path.basename(promo))));
  const stalePromoPath = path.join(promoFolder, promos[3]);
  await assert.rejects(service.compare({ path: stalePromoPath }), /下载包中的广告/);
  await assert.rejects(service.prepare({ action: "replace", path: stalePromoPath, code: "ABC-980" }), /下载包中的广告/);
  const separateWork = source("ABC-980-LTX/489155.com@ABC-981 妹妹直播.mp4");
  const mixedScan = await service.scan({ path: promoFolder });
  assert.deepEqual(new Set(mixedScan.items.map(({ path }) => path)), new Set([promoMain, separateWork]));
  assert(mixedScan.items.every(({ package: bundle }) => !bundle));

  const firstPart = source("ABC-941/ABC-941-1.mp4", "fixture incoming part one 1080p");
  const secondPart = source("ABC-941/ABC-941-2.mp4", "fixture incoming part two 2160p");
  source(`ABC-941/${firstAd}`);
  source("ABC-941/ABC-941-2.chs.ass", "part two subtitle");
  source("ABC-941/subs/简体中文.srt", "loose package subtitle");
  const partDir = path.dirname(firstPart);
  const partCompare = await service.compare({ path: firstPart, packageFolder: partDir });
  assert.deepEqual(partCompare.package.videos.map((item) => item.path), [firstPart, secondPart]);
  await service.metadata({ path: firstPart, code: "ABC-941" });
  const multipart = await service.prepare({ action: "new", path: firstPart, packageFolder: partDir, packageFingerprint: partCompare.package.fingerprint });
  assert.deepEqual(multipart.items.slice(0, 4).map(({ target }) => path.basename(target)),
    ["ABC-941-1.mp4", "ABC-941-2.mp4", "ABC-941-2.chs.ass", "ABC-941-1.简体中文.srt"]);
  service.run(multipart.id);
  assert.equal((await settle(multipart)).state, "completed");
  assert(!fs.existsSync(partDir));
  assert.equal(bytes(multipart.items[1].target), "fixture incoming part two 2160p");
  assert.equal(bytes(multipart.items[2].target), "part two subtitle");
  assert.equal(bytes(multipart.items[3].target), "loose package subtitle");
  assert.deepEqual(db.prepare("SELECT file_path FROM local_files WHERE local_work_id=? AND file_type='video' ORDER BY sort_order")
    .all(service.detail(multipart.id).result.localId).map((entry) => entry.file_path), multipart.items.slice(0, 2).map((entry) => entry.target));

  const selectedPart = oldVideo(80, "ABC-950", "-CD2", "fixture selected library part 1080p");
  const insertSibling = db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,sort_order)
    VALUES(?,80,80,?,'video',?,?,?,?)`);
  const siblingBefore = write(path.join(path.dirname(selectedPart), "ABC-950 Fixture-CD1.mp4"), "fixture preceding part");
  const siblingAfter = write(path.join(path.dirname(selectedPart), "ABC-950 Fixture-CD10.mp4"), "fixture following part");
  insertSibling.run(81, "video-81", siblingBefore, path.basename(siblingBefore), fs.statSync(siblingBefore).size, 1);
  insertSibling.run(82, "video-82", siblingAfter, path.basename(siblingAfter), fs.statSync(siblingAfter).size, 2);
  const projectedLibrary = createCoreLibraryService({
    chooseCover: () => null, compareNaturalName: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    emptyLibrary: () => ({ availableRoots: [], missingRoots: [], worksById: new Map(), filesById: new Map(),
      people: [], peopleById: new Map(), totals: {} }),
    fileBase: (name) => path.parse(name).name, getCoreDb: () => db, hasCoreDb: () => true, libraryRoots: [],
    normalizeExt: (name) => path.extname(name), normalizePersonSearchValue: String, parseJsonTextArray: () => [], dbBoolOrNull: () => null,
    personRecordFromWorks: (entry) => entry, relativeFromRoot: String, publicRemoteUrl: (url) => url,
    pathWithinRoot: createLibraryPathServices({ libraryRoots: [library] }).pathWithinRoot,
    registerFiles: (index, files) => files.forEach((file) => index.filesById.set(file.id, file)),
    sourcePathToAbsolute: (value) => String(value || ""), uniquePersonNames: (values) => values
  });
  const importedWork = projectedLibrary.loadLibrary().worksById.get(String(service.detail(imported.id).result.workId));
  resolveIntakeWork = (id) => projectedLibrary.loadLibrary().worksById.get(String(id));
  const discardWorkId = "190";
  const discardVideo = oldVideo(190, "ABC-987", "-CD1", "fixture video to delete");
  const retainedVideo = write(path.join(path.dirname(discardVideo), "ABC-987 Fixture-CD2.mp4"), "fixture video to keep");
  const retainedSubtitle = write(discardVideo.replace(/\.mp4$/, ".zh-CN.srt"), fixtureChineseSubtitle);
  const fileMtime = (file) => fs.statSync(file).mtime.toISOString();
  db.prepare("UPDATE local_files SET modified_at=? WHERE id=190").run(fileMtime(discardVideo));
  db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,modified_at,sort_order)
    VALUES(191,190,190,'video-191','video',?,?,?,?,1)`)
    .run(retainedVideo, path.basename(retainedVideo), fs.statSync(retainedVideo).size, fileMtime(retainedVideo));
  const discardRequest = (video) => ({
    action: "discardLibraryVideo", workId: discardWorkId, videoId: video.id,
    path: video.path, size: video.size, modifiedAt: video.modifiedAt
  });
  const [discardEntry, retainedEntry] = resolveIntakeWork(discardWorkId).videos;
  const discardRequestBody = discardRequest(discardEntry);
  await assert.rejects(service.prepare({ ...discardRequestBody, videoId: retainedEntry.id }), /已改变/);
  const keyedLibraryDelete = { ...discardRequestBody, idempotencyKey: "5".repeat(32) };
  const rollbackSingleVideo = await service.prepare(keyedLibraryDelete);
  assert.equal((await service.prepare(keyedLibraryDelete)).id, rollbackSingleVideo.id);
  db.exec(`CREATE TEMP TRIGGER fail_single_video_discard BEFORE DELETE ON local_files WHEN OLD.id=190
    BEGIN SELECT RAISE(ABORT, 'fixture single-video discard failure'); END;`);
  service.run(rollbackSingleVideo.id);
  assert.equal((await settle(rollbackSingleVideo)).state, "blocked");
  assert.equal(bytes(discardVideo), "fixture video to delete");
  assert.equal(bytes(retainedVideo), "fixture video to keep");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM local_files WHERE local_work_id=190").get().count, 2);
  db.exec("DROP TRIGGER fail_single_video_discard");
  service.cancel(rollbackSingleVideo.id);
  const missingVideo = path.join(path.dirname(discardVideo), "ABC-987 Fixture-CD3.mp4");
  const unreadableVideo = path.join(path.dirname(discardVideo), "unavailable", "ABC-987 Fixture-CD4.mp4");
  const addMissingVideo = db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,modified_at,sort_order)
    VALUES(?,190,190,?,'video',?,?,1024,?,?)`);
  addMissingVideo.run(192, "video-192", missingVideo, path.basename(missingVideo), fileMtime(discardVideo), 2);
  addMissingVideo.run(193, "video-193", unreadableVideo, path.basename(unreadableVideo), fileMtime(discardVideo), 3);
  const staleRequest = (file) => discardRequest(resolveIntakeWork(discardWorkId).videos.find((video) => video.path === file));
  await assert.rejects(service.prepare(staleRequest(unreadableVideo)), /无法读取视频所在目录/);
  assert.equal(db.prepare("SELECT file_path FROM local_files WHERE id=193").get().file_path, unreadableVideo);
  db.prepare("DELETE FROM local_files WHERE id=193").run();
  fs.mkdirSync(missingVideo);
  await assert.rejects(service.prepare(staleRequest(missingVideo)), /已变成链接或其他类型/);
  fs.rmdirSync(missingVideo);
  const reappearingVideo = await service.prepare(staleRequest(missingVideo));
  assert.equal(reappearingVideo.missingSource, true);
  write(missingVideo, "fixture file returned");
  service.run(reappearingVideo.id);
  const blockedCleanup = await settle(reappearingVideo);
  assert.equal(blockedCleanup.state, "blocked");
  assert.match(blockedCleanup.error, /已重新出现/);
  assert.equal(bytes(missingVideo), "fixture file returned");
  assert.equal(db.prepare("SELECT file_path FROM local_files WHERE id=192").get().file_path, missingVideo);
  service.cancel(reappearingVideo.id);
  fs.unlinkSync(missingVideo);
  assert.equal(importedWork.coverId, null);
  assert.equal(importedWork.infoSummary.imageUrl, fixtureCoverUrl,
    "an imported cover must remain available from persisted metadata when the local image is missing");
  const projectedParts = () => projectedLibrary.loadLibrary().worksById.get("80").videos.map(({ id, path: file }) => [id, file]);
  assert.deepEqual(projectedParts(), [["80-1", siblingBefore], ["80-2", selectedPart], ["80-3", siblingAfter]]);
  const renamePart = await service.prepare({ action: "replace", path: source("ABC-950.mp4"), oldId: 80 });
  service.run(renamePart.id);
  assert.equal((await settle(renamePart)).state, "completed");
  assert.deepEqual(projectedParts(), [["80-1", siblingBefore], ["80-2", renamePart.target], ["80-3", siblingAfter]]);
  const replacementPartOne = source("ABC-950/ABC-950-1.mp4", "fixture replacement part one");
  source("ABC-950/ABC-950-2.mp4", "fixture replacement part two");
  const replacementPartDir = path.dirname(replacementPartOne);
  const replacementPartComparison = await service.compare({ path: replacementPartOne, packageFolder: replacementPartDir });
  const replacementInput = { action: "replace", path: replacementPartOne, oldId: 80,
    packageFolder: replacementPartDir, packageFingerprint: replacementPartComparison.package.fingerprint };
  const occupiedTarget = write(path.join(path.dirname(selectedPart), "ABC-950-2.mp4"), "fixture occupied target");
  await assert.rejects(service.prepare(replacementInput), /目标目录有重名/);
  assert.equal(bytes(occupiedTarget), "fixture occupied target");
  fs.unlinkSync(occupiedTarget);
  const replacementParts = await service.prepare(replacementInput);
  service.run(replacementParts.id);
  assert.equal((await settle(replacementParts)).state, "completed");
  const [replacementOne, replacementTwo] = replacementParts.items.map((item) => item.target);
  assert.deepEqual(projectedParts(), [["80-1", siblingBefore], ["80-2", replacementOne], ["80-3", replacementTwo], ["80-4", siblingAfter]]);
  assert.equal(db.prepare("SELECT file_id FROM local_files WHERE id=80").get().file_id, "video-80");
  assert.equal(bytes(replacementOne), "fixture replacement part one");
  assert.equal(bytes(replacementTwo), "fixture replacement part two");
  assert.equal(bytes(siblingBefore), "fixture preceding part");
  assert.equal(bytes(siblingAfter), "fixture following part");
  assert(!fs.existsSync(replacementPartDir) && !fs.existsSync(renamePart.target));

  const wmvAlternate = oldVideo(100, "PGD-606", "", "fixture separate edition");
  const wmvFolder = path.dirname(wmvAlternate);
  const wmvVideoCount = db.prepare("SELECT count(*) AS count FROM local_files WHERE local_work_id=100 AND file_type='video'");
  const insertWmv = db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,sort_order)
    VALUES(?,100,100,?,'video',?,?,?,?)`);
  const wmvParts = [1, 2, 3, 4].map((part) => {
    const file = write(path.join(wmvFolder, `[NoDRM]-pgd00606hhb${part}.wmv`), `fixture WMV part ${part}`);
    insertWmv.run(100 + part, `wmv-${part}`, file, path.basename(file), fs.statSync(file).size, part);
    return file;
  });
  const wmvSubtitle = write(path.join(wmvFolder, "[NoDRM]-pgd00606hhb2.zh.srt"), "fixture part subtitle");
  const mergedSource = source("PGD-606-LTX.mp4");
  const wmvComparison = await service.compare({ path: mergedSource });
  const oldParts = [101, 102, 103, 104].map((id) => ({ id, signature: wmvComparison.files.find((file) => file.id === id).signature }));
  assert.deepEqual(wmvComparison.files.find((file) => file.id === 102).partIds, oldParts.map(({ id }) => id));
  const replaceWmvs = { action: "replace", path: mergedSource, oldId: 102, oldParts };
  await assert.rejects(service.prepare({ ...replaceWmvs, oldParts: oldParts.slice(0, 2) }), /馆藏分段已改变/);
  const wmvRollback = await service.prepare(replaceWmvs);
  assert.deepEqual(wmvRollback.oldPaths, wmvParts);
  db.exec("CREATE TRIGGER fixture_wmv_refusal BEFORE DELETE ON local_files WHEN old.id=104 BEGIN SELECT RAISE(ABORT,'fixture part commit failure'); END");
  service.run(wmvRollback.id);
  assert.equal((await settle(wmvRollback)).state, "blocked");
  assert(wmvParts.every(fs.existsSync) && fs.existsSync(mergedSource));
  assert.equal(wmvVideoCount.get().count, 5);
  assert(!fs.existsSync(wmvRollback.target));
  db.exec("DROP TRIGGER fixture_wmv_refusal");
  service.cancel(wmvRollback.id);

  const flatAlternate = oldVideo(120, "MIDD-876", "", "fixture separate edition");
  const sharedFolder = path.join(actor, "FHD");
  const insertFlat = db.prepare("INSERT INTO local_works(id,work_id,local_path) VALUES(?,120,?)");
  const insertFlatVideo = db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size)
    VALUES(?,120,?,?,'video',?,?,?)`);
  const flatParts = ["A", "B", "C"].map((part, index) => {
    const file = write(path.join(sharedFolder, `120601MIDD-876 Fixture${part}.wmv`), `duration=${[3600, 2400, 1800][index]}`);
    const id = 121 + index;
    insertFlat.run(id, file);
    insertFlatVideo.run(id, id, `flat-${part}`, file, path.basename(file), fs.statSync(file).size);
    return file;
  });
  const flatSubtitle = write(flatParts[1].replace(/\.wmv$/, ".zh.srt"), "fixture legacy part subtitle");
  const unrelatedFlat = write(path.join(sharedFolder, "unrelated.wmv"), "fixture unrelated shared-folder video");
  const flatSource = source("MIDD-876_restored_wm.mp4", "duration=7800");
  const flatCompare = await service.compare({ path: flatSource });
  for (const id of [121, 122, 123]) assert.deepEqual(flatCompare.files.find((file) => file.id === id).partIds, [121, 122, 123]);
  assert.equal(flatCompare.files.find((file) => file.id === 120).partIds, undefined);
  const flatSelection = { action: "replace", path: flatSource, oldId: 122,
    oldParts: flatCompare.files.filter((file) => file.id !== 120).map(({ id, signature }) => ({ id, signature })) };
  await assert.rejects(service.prepare({ ...flatSelection, oldParts: undefined }), /确认整组替换/);
  await assert.rejects(service.prepare({ ...flatSelection, oldParts: flatSelection.oldParts.slice(0, 2) }), /馆藏分段已改变/);
  const occupiedFlatFolder = path.join(sharedFolder, "MIDD-876 Fixture");
  fs.mkdirSync(occupiedFlatFolder);
  try {
    await assert.rejects(service.prepare(flatSelection), {
      statusCode: 409, message: `MIDD-876 的目标作品目录已存在或已有馆藏记录，请核对 ${occupiedFlatFolder}`
    });
  } finally { fs.rmdirSync(occupiedFlatFolder); }
  const flatRollback = await service.prepare(flatSelection);
  assert.deepEqual(flatRollback.oldPaths, flatParts);
  db.exec("CREATE TRIGGER fixture_flat_refusal BEFORE DELETE ON local_works WHEN old.id=122 BEGIN SELECT RAISE(ABORT,'fixture legacy binding commit failure'); END");
  service.run(flatRollback.id);
  assert.equal((await settle(flatRollback)).state, "blocked");
  assert(flatParts.every(fs.existsSync) && fs.existsSync(flatSource) && !fs.existsSync(flatRollback.target));
  assert.equal(db.prepare("SELECT local_path FROM local_works WHERE id=121").get().local_path, flatParts[0]);
  db.exec("DROP TRIGGER fixture_flat_refusal");
  service.cancel(flatRollback.id);

  const indexedFirst = oldVideo(110, "ABC-951", "-CD1-LTX", "first original");
  const indexedSecond = write(path.join(path.dirname(indexedFirst), "ABC-951 Fixture-CD2-LTX.mp4"), "second original");
  db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,sort_order)
    VALUES(111,110,110,'video-111','video',?,?,?,1)`).run(indexedSecond, path.basename(indexedSecond), fs.statSync(indexedSecond).size);
  const indexedReplacement = source(`ABC-951/${path.basename(indexedFirst)}`, "first replacement");
  source(`ABC-951/${path.basename(indexedSecond)}`, "second replacement");
  const indexedComparison = await service.compare({ path: indexedReplacement, packageFolder: path.dirname(indexedReplacement) });
  const indexedPlan = await service.prepare({ action: "replace", path: indexedReplacement, oldId: 110,
    packageFolder: indexedComparison.package.folder, packageFingerprint: indexedComparison.package.fingerprint,
    oldParts: indexedComparison.files.map(({ id, signature }) => ({ id, signature })) });
  assert.deepEqual(indexedPlan.items.map((item) => item.target), [indexedFirst, indexedSecond]);
  db.exec("CREATE TRIGGER fixture_cd_refusal BEFORE DELETE ON local_files WHEN old.id=111 BEGIN SELECT RAISE(ABORT,'fixture CD commit failure'); END");
  service.run(indexedPlan.id);
  assert.equal((await settle(indexedPlan)).state, "blocked");
  assert.deepEqual([bytes(indexedFirst), bytes(indexedSecond)], ["first original", "second original"]);
  db.exec("DROP TRIGGER fixture_cd_refusal");
  service.run(indexedPlan.id);
  assert.equal((await settle(indexedPlan)).state, "completed");
  assert.deepEqual([bytes(indexedFirst), bytes(indexedSecond)], ["first replacement", "second replacement"]);

  const originalVr = oldVideo(171, "IPVR-179", "", "original first segment");
  const vrFirst = path.join(path.dirname(originalVr), "ipvr-179-1.mp4");
  fs.renameSync(originalVr, vrFirst);
  db.prepare("UPDATE local_files SET file_path=?,name=? WHERE id=171").run(vrFirst, path.basename(vrFirst));
  const vrSecond = write(path.join(path.dirname(vrFirst), "ipvr-179-2.mp4"), "original second segment");
  db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,sort_order)
    VALUES(172,171,171,'video-172','video',?,?,?,1)`).run(vrSecond, path.basename(vrSecond), fs.statSync(vrSecond).size);
  const sourceVrOne = source("IPVR-179/site.test@IPVR-179-1_restored_wm.mp4", "new first segment");
  const sourceVrTwo = source("IPVR-179/site.test@IPVR-179-2_restored_wm.mp4", "new second segment");
  const groupedVr = await service.scan({ path: path.dirname(sourceVrOne) });
  assert.equal(groupedVr.items.length, 1);
  assert.deepEqual(groupedVr.items[0].package.videos.map(({ path }) => path), [sourceVrOne, sourceVrTwo]);
  const vrComparison = await service.compare({ path: sourceVrOne });
  assert.deepEqual(vrComparison.files.map(({ partIds }) => partIds), [[171, 172], [171, 172]]);
  const oldVrParts = vrComparison.files.map(({ id, signature }) => ({ id, signature }));
  for (const edition of ["-C", "-u", "-C-4K", "-UC"]) {
    const file = source(`IPVR-179${edition}.mp4`);
    const preview = await service.prepare({ action: "replace", path: file, oldId: 171, oldParts: oldVrParts });
    assert.deepEqual(preview.oldPaths, [vrFirst, vrSecond], "one complete edition may replace the entire split work");
    service.cancel(preview.id);
  }
  {
    const file = source("mixed VR/IPVR-179-C.mp4");
    const input = { action: "replace", path: file, oldId: 171, oldParts: oldVrParts };
    const preview = await service.prepare(input);
    source("mixed VR/IPVR-179-A.mp4");
    source("mixed VR/ipvr-179-b.mp4");
    await assert.rejects(service.prepare(input), /第三段.*独立中字版/);
    service.run(preview.id);
    const blocked = await settle(preview);
    assert.equal(blocked.state, "blocked");
    assert.match(blocked.error, /第三段.*独立中字版/);
    assert([file, vrFirst, vrSecond].every(fs.existsSync), "an ambiguous third segment appearing after preview must block replacement");
    service.cancel(preview.id);
  }
  const lonePart = source("IPVR-179-1_restored_wm.mp4");
  await assert.rejects(service.prepare({ action: "replace", path: lonePart, oldId: 171, oldParts: oldVrParts }), /分段不完整对应/);
  const groupedReplace = await service.prepare({ action: "replace", path: sourceVrOne, oldId: 172, oldParts: oldVrParts,
    packageFolder: vrComparison.package.folder, packageFingerprint: vrComparison.package.fingerprint, tags: { ltx: true } });
  assert.deepEqual(groupedReplace.oldPaths, [vrFirst, vrSecond]);
  assert.deepEqual(groupedReplace.items.map(({ source }) => source), [sourceVrOne, sourceVrTwo]);
  db.exec("CREATE TRIGGER fixture_vr_refusal BEFORE DELETE ON local_files WHEN old.id=172 BEGIN SELECT RAISE(ABORT,'fixture second segment commit failure'); END");
  service.run(groupedReplace.id);
  assert.equal((await settle(groupedReplace)).state, "blocked");
  assert.deepEqual([bytes(vrFirst), bytes(vrSecond)], ["original first segment", "original second segment"]);
  assert.ok([sourceVrOne, sourceVrTwo].every(fs.existsSync));
  db.exec("DROP TRIGGER fixture_vr_refusal");
  service.run(groupedReplace.id);
  assert.equal((await settle(groupedReplace)).state, "completed");
  assert.deepEqual(groupedReplace.items.map(({ target }) => bytes(target)), ["new first segment", "new second segment"]);
  assert(!fs.existsSync(vrFirst) && !fs.existsSync(vrSecond));

  const vrOriginal = oldVideo(181, "SIVR-137", "", "duration=1556.822");
  const vrTriple = ["A", "B", "C"].map((letter) => path.join(path.dirname(vrOriginal), `SIVR-137-${letter}.mp4`));
  fs.renameSync(vrOriginal, vrTriple[0]);
  db.prepare("UPDATE local_files SET file_path=?,name=? WHERE id=181").run(vrTriple[0], path.basename(vrTriple[0]));
  for (const index of [1, 2]) {
    const file = write(vrTriple[index], `duration=${index === 1 ? 1643.244 : 1218.966}`);
    db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,sort_order)
      VALUES(?,181,181,?,'video',?,?,?,?)`).run(181 + index, `vr-part-${index}`, file, path.basename(file), fs.statSync(file).size, index);
  }
  const vrComplete = source("fixture.test@SIVR-137.restored.mp4", "duration=4418.875");
  const vrMatched = await service.compare({ path: vrComplete, phase: "library" });
  for (const file of vrMatched.files) assert.deepEqual(file.partIds, [181, 182, 183]);
  assert(!vrMatched.files[2].labels.includes("中字"));
  const tripleParts = vrMatched.files.map(({ id, signature }) => ({ id, signature }));
  const tripleInput = { action: "replace", path: vrComplete, oldId: 183, oldParts: tripleParts };
  await assert.rejects(service.prepare({ ...tripleInput, oldParts: tripleParts.slice(0, 2) }), /第三段/);
  const vrShort = source("SIVR-137-LTX.mp4", "duration=3200");
  const vrAmbiguous = await service.compare({ path: vrShort });
  assert.deepEqual(vrAmbiguous.files[0].partIds, [181, 182]);
  assert.equal(vrAmbiguous.files[2].partIds, undefined);
  await assert.rejects(service.prepare({ ...tripleInput, path: vrShort }), /合计时长/);
  const triplePreview = await service.prepare(tripleInput);
  assert.deepEqual(triplePreview.oldPaths, vrTriple);
  db.exec("CREATE TRIGGER fixture_vr_third BEFORE DELETE ON local_files WHEN old.id=183 BEGIN SELECT RAISE(ABORT,'fixture third segment failure'); END");
  service.run(triplePreview.id);
  assert.equal((await settle(triplePreview)).state, "blocked");
  assert(vrTriple.every(fs.existsSync) && fs.existsSync(vrComplete));
  db.exec("DROP TRIGGER fixture_vr_third");
  service.cancel(triplePreview.id);

  const plainVr = [1, 2, 3].map(part => source(`IPVR-399/4k2.me@ipvr00399_${part}_8k.mp4`, `regular segment ${part}`));
  source("IPVR-399/三 上 悠 亚 想 要 跟 你 决 胜 负.mp4", "fixture classified promo");
  const plainScan = await service.scan({ path: path.dirname(plainVr[0]) });
  assert.equal(plainScan.items.length, 1);
  assert.deepEqual(plainScan.items[0].package.videos.map(({ path }) => path), plainVr);
  assert.equal(plainScan.items[0].package.ads.length, 1);
  await service.metadata({ path: plainVr[0], code: "IPVR-399" });
  const plainJob = await service.prepare({ action: "new", path: plainVr[0], tags: { ltx: false },
    packageFolder: plainScan.items[0].package.folder, packageFingerprint: plainScan.items[0].package.fingerprint });
  assert.deepEqual(plainJob.items.filter(({ source }) => source).map(({ target }) => path.basename(target)),
    plainVr.map((file) => path.basename(file)));
  service.run(plainJob.id);
  assert.equal((await settle(plainJob)).state, "completed");

  const unnumberedVersions = ["first", "second"].map(label => source(`ABC-958/ABC-958 ${label}.mp4`));
  const sameCodeScan = await service.scan({ path: path.dirname(unnumberedVersions[0]) });
  assert.equal(sameCodeScan.items.length, 1);
  assert.deepEqual(sameCodeScan.items[0].package.videos.map(({ path }) => path), unnumberedVersions);

  const ambiguous = source("ABC-942/ABC-942.mp4");
  const unnumbered = source("ABC-942/活动直播.mp4");
  const genericAd = source(`ABC-942/${firstAd}`);
  const ambiguousScan = await service.scan({ path: path.dirname(ambiguous) });
  assert.deepEqual(new Set(ambiguousScan.items.map((item) => item.path)), new Set([ambiguous, unnumbered]));
  assert(ambiguousScan.items.every((item) => item.package === null));
  assert.deepEqual(ambiguousScan.skippedAds, [genericAd]);
  assert(fs.existsSync(genericAd));

  const discardOld = oldVideo(65, "ABC-946", "", "fixture library old 1080p");
  const discardLibrary = path.dirname(discardOld);
  const extraLibraryVideo = write(path.join(discardLibrary, "ABC-946 other.mp4"), "another version");
  write(path.join(discardLibrary, "art", "cover.jpg"), "fixture cover");
  const otherLibrary = path.join(archive, "Other", "ABC-946");
  const otherVideo = write(path.join(otherLibrary, "ABC-946.mp4"), "separately archived version");
  db.prepare("INSERT INTO local_works(id,work_id,local_path) VALUES(?,?,?)").run(66, 65, otherLibrary);
  db.prepare("INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size) VALUES(?,?,?,'archive-946','video',?,?,?)")
    .run(66, 65, 66, otherVideo, path.basename(otherVideo), fs.statSync(otherVideo).size);
  const discardIncoming = source("ABC-946-LTX/ABC-946-LTX.mp4");
  const discardPackageDir = path.dirname(discardIncoming);
  const discardAd = source(`ABC-946-LTX/${firstAd}`);
  const discardCompare = await service.compare({ path: discardIncoming, packageFolder: discardPackageDir });
  const discardInput = { action: "discardBoth", path: discardIncoming, oldId: 65,
    sourceSignature: discardCompare.source.signature, oldSignature: discardCompare.files.find(({ id }) => id === 65).signature,
    packageFolder: discardPackageDir, packageFingerprint: discardCompare.package.fingerprint };
  const discardPair = await service.prepare(discardInput);
  assert.deepEqual(discardPair.libraryRemoval, { folder: discardLibrary, videos: 2, files: 3 });
  assert(fs.existsSync(discardIncoming) && fs.existsSync(discardOld));
  db.exec("CREATE TRIGGER fixture_pair_refusal BEFORE DELETE ON local_works WHEN OLD.id=65 BEGIN SELECT RAISE(ABORT,'fixture delete failure'); END");
  service.run(discardPair.id);
  assert.equal((await settle(discardPair)).state, "blocked");
  assert(fs.existsSync(discardAd) && fs.existsSync(extraLibraryVideo));
  assert(db.prepare("SELECT 1 FROM local_files WHERE id=65").get());
  db.exec("DROP TRIGGER fixture_pair_refusal");
  service.run(discardPair.id);
  assert.equal((await settle(discardPair)).state, "completed");
  assert(!fs.existsSync(discardPackageDir) && !fs.existsSync(discardLibrary));
  assert(fs.existsSync(otherVideo));
  assert(!db.prepare("SELECT 1 FROM local_works WHERE id=65").get());
  assert(db.prepare("SELECT 1 FROM local_works WHERE id=66").get());
  assert(db.prepare("SELECT 1 FROM works WHERE id=65").get());

  {
    const folder = path.join(library, "Shared Person");
    const first = sharedVideo(folder, "APKH-042", " Fixture-A");
    const other = sharedVideo(folder, "SIRO-3089");
    const nested = sharedVideo(path.join(folder, "SQTE-193"), "SQTE-193");
    const addFile = (owner, file, type) => db.prepare(`INSERT INTO local_files(work_id,local_work_id,file_id,file_type,file_path,name,size)
      VALUES(?,?,?,?,?,?,?)`).run(owner.id, owner.id, "shared-" + owner.id + path.basename(file), type, file, path.basename(file), fs.statSync(file).size);
    const put = name => write(path.join(folder, name), name);
    const second = put("APKH-042 Fixture-B.mp4");
    addFile(first, second, "video");
    const subtitle = put("APKH-042 Fixture-A.zh-CN.srt");
    const cover = put("APKH-042 Fixture-B-poster.jpg");
    const info = put("APKH-042.nfo");
    addFile(first, cover, "image");
    addFile(first, info, "info");
    const foreign = put("APKH-042 Fixture-A.jpg");
    addFile(other, foreign, "image");
    const sharedInfo = put("APKH-042.json");
    db.prepare("UPDATE local_works SET source_info_path=? WHERE id=?").run(sharedInfo, other.id);
    const keep = [other.file, nested.file, foreign, sharedInfo, put("APKH-0420.mp4"), put("APKH-0420.zh.srt"),
      put("SIRO-3089.srt"), put("cover.jpg"), put("info.txt"), put("APKH-042 notes.txt"), put("unrelated.part"),
      write(path.join(folder, "art", "APKH-042.jpg"), "nested poster"), source("APKH-0420.zh.srt")];
    const contents = keep.map(bytes);
    const pending = source("APKH-042.mp4");
    const sourceSub = source("APKH-042.zh-CN.srt");
    const input = { action: "discardBoth", path: pending, oldId: first.id,
      sourceSignature: signature(fs.statSync(pending)), oldSignature: signature(fs.statSync(first.file)) };
    const job = await service.prepare(input);
    assert.equal(job.libraryRemoval.mode, "files");
    assert.equal(job.libraryRemoval.videos, 2);
    assert.equal(job.libraryRemoval.files, 5);
    assert.deepEqual(new Set(job.libraryRemoval.paths), new Set([first.file, second, subtitle, cover, info]));
    assert.deepEqual(job.libraryRemoval.sourceCompanions, [sourceSub]);
    const removed = [...job.libraryRemoval.paths, pending, sourceSub];
    const restored = removed.map(bytes);
    const before = () => db.prepare("SELECT * FROM local_files WHERE local_work_id IN (?,?) ORDER BY id").all(other.id, nested.id);
    const untouched = before();
    // A new matching companion can't silently join an approved deletion.
    const newSub = put("APKH-042 Fixture-A.en.srt");
    service.run(job.id);
    assert.equal((await settle(job)).state, "blocked");
    assert.deepEqual(removed.map(bytes), restored);
    assert(fs.existsSync(newSub));
    fs.unlinkSync(newSub);
    db.exec(`CREATE TRIGGER fixture_shared_refusal BEFORE DELETE ON local_works WHEN OLD.id=${first.id}
      BEGIN SELECT RAISE(ABORT,'shared delete failure'); END`);
    service.run(job.id);
    assert.equal((await settle(job)).state, "blocked");
    assert.deepEqual(removed.map(bytes), restored);
    assert.deepEqual(keep.map(bytes), contents);
    assert.equal(db.prepare("SELECT count(*) n FROM local_files WHERE local_work_id=?").get(first.id).n, 4);
    db.exec("DROP TRIGGER fixture_shared_refusal");
    // Emulate a crash in the middle of isolating files, before the DB commit.
    const { libraryRemoval } = JSON.parse(db.prepare("SELECT plan_json FROM media_intake_jobs WHERE id=?").get(job.id).plan_json);
    for (const item of [libraryRemoval.incoming[0], libraryRemoval.targets[0]]) fs.renameSync(item.original, item.quarantine);
    service.run(job.id);
    const completed = await settle(job);
    assert.equal(completed.state, "completed", completed.error);
    assert(removed.every(file => !fs.existsSync(file)));
    assert([...libraryRemoval.incoming, ...libraryRemoval.targets].every(item => !fs.existsSync(item.quarantine)));
    assert.deepEqual(keep.map(bytes), contents);
    assert.deepEqual(before(), untouched);
    assert(!db.prepare("SELECT 1 FROM local_works WHERE id=?").get(first.id));
    assert(!db.prepare("SELECT 1 FROM local_files WHERE local_work_id=?").get(first.id));
    assert(db.prepare("SELECT 1 FROM works WHERE id=?").get(first.id));
    const flat = sharedVideo(folder, "SHR-735", "", true);
    const incomingFile = source("SHR-735.mp4");
    const changedJob = await service.prepare({ action: "discardBoth", path: incomingFile, oldId: flat.id,
      sourceSignature: signature(fs.statSync(incomingFile)), oldSignature: signature(fs.statSync(flat.file)) });
    assert.deepEqual(changedJob.libraryRemoval.paths, [flat.file]);
    fs.writeFileSync(flat.file, "changed since preview");
    service.run(changedJob.id);
    assert.equal((await settle(changedJob)).state, "blocked");
    assert.equal(bytes(flat.file), "changed since preview");
    assert(fs.existsSync(incomingFile));
    service.cancel(changedJob.id);
  }

  for (const [code, folderPrefix] of [["PFM-761", "[A].[T]."], ["PFM-763", "[4K]."]]) {
    const { nextId } = db.prepare(`SELECT coalesce(max(id), 0) + 1 AS nextId FROM (
      SELECT max(id) AS id FROM works UNION ALL SELECT max(id) FROM local_works UNION ALL SELECT max(id) FROM local_files
    )`).get();
    const registered = oldVideo(nextId, code, "-4K", "fixture old 4K video", actor, folderPrefix);
    const registeredFolder = path.dirname(registered);
    fs.unlinkSync(registered);
    fs.rmdirSync(registeredFolder);

    const basename = `${code} Fixture-4K-LTX [LTX 本地].mp4`;
    const version = "fixture replaced 4K LTX video";
    const modified = 1_796_153_128;
    const createVersion = (folder) => {
      const file = write(path.join(actor, folder, basename), version);
      fs.utimesSync(file, modified, modified);
      return file;
    };
    const current = createVersion(`[A].${code} Fixture`);
    const exact = { path: current, subtitleMode: true };
    const drop = { files: [descriptor(current)], subtitleMode: true };
    const gallery = { path: registered, subtitleMode: true, locateReplacement: true };
    const searchesBeforeDrop = intakeSearches;
    for (const input of [drop, exact, gallery]) {
      const { items, unmatched } = await service.scan(input);
      assert.deepEqual(unmatched, [], "a marker-only directory rename keeps a uniquely identified video available");
      assert.deepEqual(items.map(({ path, code, library, indexed }) => [path, code, library, indexed]), [[current, code, true, false]]);
    }
    assert.equal(intakeSearches, searchesBeforeDrop, "recovering a renamed work directory must not scan all volumes");
    for (const mismatch of [{ size: drop.files[0].size + 1 }, { modified: drop.files[0].modified + 3 }]) {
      const result = await service.scan({ ...drop, files: [{ ...drop.files[0], ...mismatch }] });
      assert.deepEqual(result.items, []);
      assert.deepEqual(result.unmatched, [{ name: basename, candidates: [] }]);
    }

    const imported = await service["subtitle-import"]({ ...exact, code, name: `${code}.zh-CN.srt`,
      contentBase64: Buffer.from(fixtureChineseSubtitle).toString("base64") });
    assert.equal(imported.path, current.replace(/\.mp4$/, ".zh-CN.srt"));
    assert.equal(bytes(imported.path), fixtureChineseSubtitle);
    assert.equal(db.prepare("SELECT local_path FROM local_works WHERE id=?").get(nextId).local_path, registeredFolder);
    assert.deepEqual(db.prepare("SELECT file_path FROM local_files WHERE local_work_id=?").all(nextId).map(({ file_path }) => file_path),
      [registered], "subtitle recovery must not rewrite stale catalog rows");

    const otherTitle = createVersion(`[A].${code} Different Title`);
    const selectedOther = await service.scan({ ...exact, path: otherTitle });
    assert.deepEqual(selectedOther.items.map(({ path, indexed, error }) => [path, indexed, error]), [[otherTitle, false, undefined]]);
    assert.equal((await service.scan(drop)).items[0].path, current);

    const duplicate = createVersion(`[T].${code} Fixture`);
    const ambiguousDrop = await service.scan(drop);
    assert.deepEqual(ambiguousDrop.items, []);
    assert.equal(ambiguousDrop.unmatched.length, 1);
    assert.match((await service.scan(gallery)).items[0].error, /已不存在/);
    assert.equal((await service.scan(exact)).items.find(({ error }) => !error)?.path, current);
    assert.equal((await service["subtitle-source"]({ ...exact, path: duplicate })).source.path, duplicate);
    fs.unlinkSync(duplicate);
    fs.rmdirSync(path.dirname(duplicate));

    const otherWorkId = nextId + 1;
    db.prepare("INSERT INTO works(id,code,code_search,title) VALUES(?,'PFM-762','pfm762','Other fixture work')").run(otherWorkId);
    db.prepare("INSERT INTO local_works(id,work_id,local_path) VALUES(?,?,?)").run(otherWorkId, otherWorkId, path.dirname(current));
    try {
      assert.deepEqual((await service.scan(drop)).items, [], "a renamed folder cannot be claimed from a different work");
      const selected = await service["subtitle-source"](exact);
      assert.equal(selected.source.path, current, "an explicit file remains selectable without taking ownership of its folder");
    } finally {
      db.prepare("DELETE FROM local_works WHERE id=?").run(otherWorkId);
      db.prepare("DELETE FROM works WHERE id=?").run(otherWorkId);
    }
  }

  const staticFiles = createStaticFileServer({ publicDir: path.resolve("public"),
    mimeTypes: { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" }, normalizeExt: path.extname, notFound });
  let retainedCancelReceipt;
  {
    const originalShare = "\\\\fixture\\intake";
    let share = originalShare;
    const network = createMediaIntakeService({ ...serviceOptions, targetShare: () => share, targetCapacity: () => 100n });
    async function prepareNew(code) {
      const input = source(`${code}.mp4`);
      await network.metadata({ path: input });
      const job = await network.prepare({ action: "new", path: input });
      const plan = JSON.parse(db.prepare("SELECT plan_json FROM media_intake_jobs WHERE id=?").get(job.id).plan_json);
      return { input, job, plan };
    }
    async function blockedNew(code, stagedContents) {
      const { input, job, plan } = await prepareNew(code);
      const video = plan.files[0];
      write(video.temp, stagedContents ?? bytes(input));
      const dir = fs.lstatSync(plan.folder, { bigint: true });
      const person = fs.lstatSync(plan.actor.folder, { bigint: true });
      const staged = fs.lstatSync(video.temp, { bigint: true });
      const oldDevice = Number(dir.dev) + 1;
      plan.folderIdentity = [oldDevice, Number(dir.ino)];
      plan.actorIdentity = [oldDevice, Number(person.ino)];
      plan.folderExactIdentity = [String(oldDevice), String(dir.ino)];
      plan.actorExactIdentity = [String(oldDevice), String(person.ino)];
      plan.disk = { key: `smb:${originalShare}`, label: library };
      video.tempIdentity = [oldDevice, Number(staged.ino)];
      video.tempExactIdentity = [String(oldDevice), String(staged.ino)];
      db.prepare("UPDATE media_intake_jobs SET state='blocked',plan_json=?,error='目标作品目录已改变' WHERE id=?")
        .run(JSON.stringify(plan), job.id);
      return { job, input, video, plan };
    }
    async function beforeTargetCreation(code, { legacy = false, changeInode = false } = {}) {
      const prepared = await prepareNew(code);
      const { job, plan } = prepared;
      const person = fs.lstatSync(plan.actor.folder, { bigint: true });
      assert.equal(Boolean(plan.folderIdentity), false);
      assert.equal(fs.existsSync(plan.folder), false);
      const oldDevice = person.dev + 1n;
      const oldInode = changeInode ? person.ino + 1n : person.ino;
      plan.actorIdentity = [Number(oldDevice), Number(oldInode)];
      plan.actorExactIdentity = [String(oldDevice), String(oldInode)];
      if (legacy) {
        delete plan.actorShareKey;
        plan.disk = { key: `smb:${originalShare}`, label: library };
      }
      db.prepare("UPDATE media_intake_jobs SET plan_json=?,state=?,error=? WHERE id=?")
        .run(JSON.stringify(plan), legacy ? "blocked" : "prepared", legacy ? "人物目录已改变" : "", job.id);
      return prepared;
    }
    function assertUntouched({ input, job, plan }) {
      assert.equal(bytes(input), "fixture incoming 1080p");
      assert.equal(fs.existsSync(plan.folder), false);
      assert.equal(db.prepare("SELECT 1 FROM works WHERE code=?").get(job.code), undefined);
    }
    try {
      const prepared = await beforeTargetCreation("ABC-863");
      const legacy = await beforeTargetCreation("ABC-864", { legacy: true });
      for (const candidate of [prepared, legacy]) {
        network.run(candidate.job.id);
        const finished = await settle(candidate.job, network);
        assert.equal(finished.state, "completed", finished.error);
        assert.equal(bytes(candidate.job.target), "fixture incoming 1080p");
        assert.equal(fs.existsSync(candidate.input), false);
      }
      const remapped = await beforeTargetCreation("ABC-865");
      const legacyRemapped = await beforeTargetCreation("ABC-868", { legacy: true });
      share = "\\\\fixture\\remapped";
      for (const candidate of [remapped, legacyRemapped]) {
        assert.throws(() => network.run(candidate.job.id), /目标网络共享已改变/);
        assertUntouched(candidate);
      }
      share = originalShare;
      const replacedActor = await beforeTargetCreation("ABC-866", { changeInode: true });
      network.run(replacedActor.job.id);
      const refusedActor = await settle(replacedActor.job, network);
      assert.equal(refusedActor.state, "blocked");
      assert.match(refusedActor.error, /人物目录已改变/);
      assertUntouched(replacedActor);
      share = "";
      const local = await beforeTargetCreation("ABC-867");
      network.run(local.job.id);
      const refusedLocal = await settle(local.job, network);
      assert.equal(refusedLocal.state, "blocked");
      assert.match(refusedLocal.error, /人物目录已改变/);
      assertUntouched(local);
      share = originalShare;

      const resumable = await blockedNew("ABC-861");
      share = "\\\\fixture\\remapped";
      assert.throws(() => network.run(resumable.job.id), /目标网络共享已改变/);
      share = originalShare;
      const stageInode = fs.lstatSync(resumable.video.temp, { bigint: true }).ino;
      network.run(resumable.job.id);
      const resumed = await settle(resumable.job, network);
      assert.equal(resumed.state, "completed", resumed.error);
      assert.equal(fs.lstatSync(resumable.job.target, { bigint: true }).ino, stageInode);
      assert.equal(bytes(resumable.job.target), "fixture incoming 1080p");
      assert(!fs.existsSync(resumable.video.temp));

      const damaged = await blockedNew("ABC-862", "fixture incoming 2160p");
      network.run(damaged.job.id);
      assert.match((await settle(damaged.job, network)).error, /暂存文件未通过内容校验/);
      assert.equal(bytes(damaged.input), "fixture incoming 1080p");
      assert.equal(bytes(damaged.video.temp), "fixture incoming 2160p");
      write(damaged.job.target, "unrelated published-path collision");
      assert.throws(() => network.cancel(damaged.job.id), /目标已有文件/);
      assert.equal(bytes(damaged.job.target), "unrelated published-path collision");
      fs.renameSync(damaged.job.target, path.join(root, "saved-network-collision.mp4"));
      const receipt = { id: damaged.job.id, cancelled: true, retainedFiles: [damaged.video.temp],
        source: damaged.input, code: damaged.job.code, sourceSignature: signature(fs.statSync(damaged.input)) };
      assert.deepEqual(network.cancel(damaged.job.id), receipt);
      assert.throws(() => network.detail(damaged.job.id), /不存在/);
      assert.deepEqual(service.detail(damaged.job.id, { cancelReceipt: true }), receipt);
      assert.equal(service.list().some(({ id }) => id === damaged.job.id), false);
      retainedCancelReceipt = receipt;
      assert.equal(bytes(damaged.input), "fixture incoming 1080p");
      assert.equal(bytes(damaged.video.temp), "fixture incoming 2160p");
    } finally { await network.close(); }
  }

  let workflowIntake = service;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (await routeVideoMarkers(req, res, url, { intake: workflowIntake, requireLocalAdmin: (_req, response) => {
      if (accessMode !== "remote") return true;
      sendJson(response, 403, { error: "Fixture requires local admin" });
      return false;
    }, readJsonBody, sendJson })) return;
    if (await routeFileWorkflows(req, res, url, { intake: workflowIntake, requestAccess: () => ({ mode: accessMode }), requireLocalAdmin: () => true, readJsonBody, sendJson })) return;
    await staticFiles.serveStatic(req, res, url.pathname);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = `http://127.0.0.1:${server.address().port}`;
  {
    const westernVideo = oldVideo(2462, "ABC-962", "", "fixture Western video", path.join(western, "Mixed Folder"));
    const mainVideo = write(path.join(archive, "Shared Fixture", "ABC-963.mp4"), "fixture main video");
    const inSubtitles = { path: westernVideo, subtitleMode: true };
    const post = (action, body) => fetch(`${address}/api/fanhao/file-workflows/intake/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    for (const action of ["scan", "open", "subtitle-source", "subtitle-search", "subtitle-import"]) {
      const response = await post(action, inSubtitles);
      assert.equal(response.status, 422, action);
      assert.match((await response.json()).error, /欧美作品/);
    }
    const dragged = await (await post("scan", { files: [descriptor(westernVideo)], subtitleMode: true })).json();
    assert.equal(dragged.items.length, 0, "subtitles must not resolve a Western drag descriptor");
    assert.deepEqual(dragged.unmatched[0].candidates, []);
    const folder = await (await post("scan", { path: library, subtitleMode: true })).json();
    assert(folder.items.some(({ path: file }) => file === mainVideo));
    assert(!folder.items.some(({ path: file }) => file === westernVideo), "a mixed folder scan must retain main sources only");
    const ordinary = await (await post("scan", { path: westernVideo })).json();
    assert.equal(ordinary.items[0].path, westernVideo, "the ordinary intake scan retains its existing path handling");
    assert.equal(bytes(westernVideo), "fixture Western video");
  }
  {
    const sourceVideo = oldVideo(2460, "ABC-960", "-LTXC-U-4K", "fixture player video");
    db.prepare("UPDATE local_files SET modified_at=? WHERE id=2460").run(fs.statSync(sourceVideo).mtime.toISOString());
    const sidecar = write(sourceVideo.replace(/\.mp4$/, ".zh.srt"), "fixture player subtitle");
    const [{ id: videoId }] = resolveIntakeWork("2460").videos;
    const markerUrl = `${address}/api/works/2460/video-markers`;
    const readMarkers = () => fetch(`${markerUrl}?${new URLSearchParams({ videoId })}`);
    const sendCorrection = (body) => fetch(markerUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    accessMode = "remote";
    assert.equal((await readMarkers()).status, 403);
    assert.equal((await sendCorrection({})).status, 403);
    accessMode = "lan";
    const before = await (await readMarkers()).json();
    assert.deepEqual(before, { videoId, name: path.basename(sourceVideo), tags: { ltx: true, c: true, u: true } });
    assert.deepEqual(await (await sendCorrection(before)).json(), { ...before, changed: false });
    assert.equal((await sendCorrection({ ...before, name: "stale.mp4" })).status, 409);
    assert.equal((await sendCorrection({ ...before, tags: { ltx: false } })).status, 400);
    const input = { ...before, tags: { ltx: false, c: true, u: false } };
    const prepared = service.correctVideoMarkers("2460", input);
    assert.equal(prepared.job.active, true);
    assert.throws(() => assertWorkTagCorrectionIdle(db, 2460), (error) => error.statusCode === 409);
    assert.doesNotThrow(() => assertWorkTagCorrectionIdle(db, 24));
    const submitted = await (await sendCorrection(input)).json();
    assert.equal(submitted.changed, true);
    assert.equal(submitted.job.id, prepared.job.id);
    assert.match(submitted.name, /-C-4K\.mp4$/);
    const replay = await (await sendCorrection(input)).json();
    assert.equal(replay.job.id, submitted.job.id);
    assert.equal((await settle(submitted.job)).state, "completed");
    assert.doesNotThrow(() => assertWorkTagCorrectionIdle(db, 2460));
    assert.deepEqual(await (await fetch(`${markerUrl}?jobId=${submitted.job.id}`)).json(),
      { job: { id: submitted.job.id, state: "completed", active: false, error: "" } });
    assert.equal((await fetch(`${address}/api/works/999/video-markers?jobId=${submitted.job.id}`)).status, 404);
    const [updated] = resolveIntakeWork("2460").videos;
    assert.equal(updated.id, videoId);
    assert.equal(bytes(updated.path), "fixture player video");
    assert.equal(bytes(updated.path.replace(/\.mp4$/, ".zh.srt")), "fixture player subtitle");
    assert(!fs.existsSync(sourceVideo) && !fs.existsSync(sidecar));
    assert.deepEqual(await (await readMarkers()).json(), { videoId, name: submitted.name, tags: input.tags });
    let refreshes = 0;
    const recovery = createMediaIntakeService({ ...serviceOptions, onIndexChanged: () => ++refreshes === 1 ? null : undefined });
    try {
      workflowIntake = recovery;
      const next = { videoId, name: submitted.name, tags: { ltx: true, c: false, u: true } };
      const partial = recovery.correctVideoMarkers("2460", next);
      assert.equal((await settle(partial.job, recovery)).state, "committed");
      assert.throws(() => assertWorkTagCorrectionIdle(db, 2460), (error) => error.statusCode === 409);
      const jobUrl = markerUrl + "?jobId=" + partial.job.id;
      const resume = (body = { action: "refresh", videoId }, url = jobUrl) => fetch(url,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const status = await (await fetch(jobUrl)).json();
      assert.deepEqual(status.job.libraryRefresh, { state: "pending", pending: true });
      assert(!JSON.stringify(status).includes(library), "player receipts do not expose local paths");
      accessMode = "remote";
      assert.equal((await resume()).status, 403);
      accessMode = "lan";
      assert.equal((await resume({ action: "refresh", videoId: "wrong" })).status, 404);
      assert.equal((await resume(undefined, jobUrl.replace("/2460/", "/999/"))).status, 404);
      assert.equal((await resume(next)).status, 400, "a job-specific retry cannot accept a new correction");
      assert.equal((await resume({ action: "refresh", videoId, tags: next.tags })).status, 400);
      assert.equal(refreshes, 1);
      const refreshed = await resume();
      assert.equal(refreshed.status, 202);
      assert.equal((await refreshed.json()).job.id, partial.job.id);
      assert.equal((await settle(partial.job, recovery)).state, "completed");
      const resumed = recovery.correctVideoMarkers("2460", next);
      assert.equal(resumed.job.id, partial.job.id);
      assert.equal((await settle(resumed.job, recovery)).state, "completed");
      assert.doesNotThrow(() => assertWorkTagCorrectionIdle(db, 2460));
      assert.equal(refreshes, 2);
      assert.equal(bytes(resolveIntakeWork("2460").videos[0].path), "fixture player video");
      // A different tab now restores the previous file name. The old dialog
      // must never start a third rename when its acknowledgement was lost.
      const restored = recovery.correctVideoMarkers("2460", { videoId, name: resumed.name, tags: input.tags });
      assert.equal((await settle(restored.job, recovery)).state, "completed");
      assert.equal((await (await readMarkers()).json()).name, submitted.name);
      const latest = db.prepare("SELECT count(*) AS n FROM media_intake_jobs").get().n;
      for (const action of ["refresh", "resume"]) {
        const result = await resume({ action, videoId });
        assert.equal(result.status, 200);
        assert.equal((await result.json()).job.id, partial.job.id);
      }
      assert.equal(db.prepare("SELECT count(*) AS n FROM media_intake_jobs").get().n, latest);
      assert.equal(refreshes, 3);
      assert.equal((await (await readMarkers()).json()).name, submitted.name);
      assert.equal(bytes(updated.path), "fixture player video");
      assert.equal(bytes(updated.path.replace(/\.mp4$/, ".zh.srt")), "fixture player subtitle");
    } finally { workflowIntake = service; await recovery.close(); }
  }
  accessMode = "lan";
  assert.equal((await fetch(`${address}/api/fanhao/file-workflows/intake/config`)).status, 403);
  const cancelledJobUrl = `${address}/api/fanhao/file-workflows/intake/jobs/${retainedCancelReceipt.id}`;
  const cancelAgain = (jobUrl = cancelledJobUrl) => fetch(`${jobUrl}/cancel`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal((await fetch(`${cancelledJobUrl}?cancelReceipt=1`)).status, 403);
  assert.equal((await cancelAgain()).status, 403);
  accessMode = "local";
  assert.equal((await fetch(cancelledJobUrl)).status, 404);
  const recoveredCancel = await fetch(`${cancelledJobUrl}?cancelReceipt=1`);
  assert.equal(recoveredCancel.status, 200);
  assert.deepEqual(await recoveredCancel.json(), retainedCancelReceipt);
  const replayedCancel = await cancelAgain();
  assert.equal(replayedCancel.status, 200, "repeating a cancellation after a lost reply must return its durable receipt");
  assert.deepEqual(await replayedCancel.json(), retainedCancelReceipt);
  assert.equal((await cancelAgain(`${address}/api/fanhao/file-workflows/intake/jobs/ffffffff-ffff-ffff-ffff-ffffffffffff`)).status, 404);
  const replayLocker = new DatabaseSync(path.join(root, "fixture.sqlite"));
  try {
    replayLocker.exec("BEGIN IMMEDIATE");
    try {
      const replayDuringWrite = await cancelAgain();
      assert.equal(replayDuringWrite.status, 200, "a stored cancellation receipt can be replayed during another writer's lock");
      assert.deepEqual(await replayDuringWrite.json(), retainedCancelReceipt);
    } finally { replayLocker.exec("ROLLBACK"); }
  } finally { replayLocker.close(); }
  const executablePath = process.env.FANHAO_CHROME_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium"].find(fs.existsSync);
  assert(executablePath, "Chromium is required");
  browser = await chromium.launch({ headless: true, executablePath });
  {
    // Simulate a cold service with no live owner or browser state.
    const store = new DatabaseSync(":memory:");
    const options = { ...serviceOptions, getDb: () => store, subtitleProvider: {} };
    const prior = createMediaIntakeService(options);
    prior.list();
    const add = store.prepare(`INSERT INTO media_intake_jobs(id,state,plan_json,error,owner,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?)`);
    let sequence = 0;
    const seed = (state, code, extra = {}, owner = "") => {
      const id = randomUUID(), date = new Date(Date.UTC(2026, 0, 1, 0, 0, sequence++)).toISOString();
      const plan = { action: "new", code, source: path.join(incoming, code + ".mp4"), folder: path.join(library, code),
        files: [], disk: { key: "fixture", label: library }, ...extra };
      add.run(id, state, JSON.stringify(plan), state === "blocked" ? "fixture conflict" : "", owner, date, date);
      return id;
    };
    // A queued retry can fail before the dead owner's claim gets replaced.
    const staleOwner = `${process.pid}:different-generation:1`;
    const retry = seed("working", "BLK-100", {}, staleOwner);
    store.prepare("INSERT INTO media_intake_queue(job_id) VALUES (?)").run(retry);
    store.exec(`CREATE TRIGGER fail_claim BEFORE UPDATE OF owner ON media_intake_jobs WHEN NEW.owner<>''
      BEGIN SELECT RAISE(ABORT, 'fixture failed claim'); END`);
    prior.start();
    assert.equal(prior.detail(retry).state, "blocked");
    await prior.close();
    store.exec("DROP TRIGGER fail_claim");
    store.prepare("UPDATE media_intake_jobs SET updated_at=created_at WHERE id=?").run(retry);
    const folder = path.join(library, "REC-001");
    const interrupted = seed("working", "REC-001", { action: "mark", workId: 33000, correction: { videoId: "fixture" } },
      staleOwner);
    const unowned = seed("working", "REC-002");
    const cleanup = seed("committed", "REC-003");
    const queued = seed("blocked", "REC-004");
    store.prepare("INSERT INTO media_intake_queue(job_id) VALUES (?)").run(queued);
    const blocked = [retry, ...Array.from({ length: 30 }, (_, i) => seed("blocked", `BLK-${101 + i}`))];
    for (let i = 0; i < 35; i++) seed("completed", `END-${100 + i}`);
    workflowIntake = createMediaIntakeService(options);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    const writes = [];
    page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
    try {
      const jobs = `${address}/api/fanhao/file-workflows/intake/jobs`;
      const include = `${jobs}?include=${blocked[0]}`;
      accessMode = "remote";
      for (const url of [include, jobs + "/blocked"]) assert.equal((await fetch(url)).status, 403);
      accessMode = "local";
      const listed = (await (await fetch(jobs)).json()).jobs;
      assert.equal(listed.length, 34);
      const states = new Map(listed.map(job => [job.id, job.state]));
      assert.equal(states.get(interrupted), "interrupted");
      assert.equal(states.get(unowned), "interrupted");
      assert.equal(states.get(cleanup), "committed");
      assert.equal((await fetch(`${jobs}/${cleanup}/refresh`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
      })).status, 409, "a refresh must never skip unfinished file cleanup");
      assert.equal(states.get(queued), "queued");
      assert(!blocked.some(id => states.has(id)));
      const selected = (await (await fetch(include)).json()).jobs;
      assert.deepEqual(selected.filter(job => job.state === "blocked").map(job => job.id), [blocked[0]]);
      assert.equal((await fetch(jobs + "?include=invalid")).status, 400);
      const first = await (await fetch(jobs + "/blocked?page=1")).json();
      const last = await (await fetch(jobs + "/blocked?page=999")).json();
      assert.deepEqual([first.total, first.records.length, last.page, last.records.length], [31, 30, 2, 1]);
      assert.deepEqual([...first.records, ...last.records].map(row => row.id), blocked.toReversed());
      assert(!("items" in first.records[0]));
      let conflict;
      const matchesTask = error => error.statusCode === 409 && error.message.includes(interrupted);
      assert.throws(() => reserveOrganizationPaths(store, { id: "fixture-plan", groups: [{ root: folder }] }), matchesTask);
      assert.throws(() => assertWorkTagCorrectionIdle(store, 33000), error => {
        conflict = error.message;
        return matchesTask(error);
      });
      await page.goto(`${address}/fanhao/file-workflows/intake`);
      const task = code => page.locator("#tasks .task").filter({ hasText: code });
      const history = page.locator(".open-history:visible").first();
      await task("REC-001").getByRole("button", { name: "重试", exact: true }).waitFor();
      assert.deepEqual(await task("REC-003").locator("button").allTextContents(), ["重试收尾"]);
      await history.click();
      await page.locator("#taskNumber").fill(conflict);
      await page.locator("#locateJob button").click();
      await page.locator("#tasks .task:focus").filter({ hasText: "REC-001" }).waitFor();
      assert.equal(await page.locator("#tasks .task:focus .task-reference").textContent(), `任务编号 ${interrupted}`);
      await history.click();
      await page.locator("#blockedHistory summary").click();
      await page.locator("#blockedNext").click();
      await page.locator("#blockedRecords .job-row").filter({ hasText: "BLK-100" }).getByRole("button").click();
      await page.locator("#tasks .task:focus").filter({ hasText: "BLK-100" }).waitFor();
      await page.waitForResponse(include);
      assert.equal(await task("BLK-").count(), 1);
      // Closing a lookup while a read is pending must leave the selected receipt alone.
      await history.click();
      const other = jobs + "?include=" + blocked[1];
      const release = Promise.withResolvers();
      await page.route(other, async route => {
        await release.promise;
        await route.continue();
      });
      try {
        await page.locator("#taskNumber").fill(blocked[1]);
        const pending = page.waitForRequest(other);
        await page.locator("#locateJob button").click();
        await pending;
        await page.locator("#history form[method=dialog] button").click();
        await page.locator("#history").waitFor({ state: "hidden" });
      } finally { release.resolve(); }
      await page.waitForResponse(include);
      assert.equal(await task("BLK-100").count(), 1);
      assert.equal(await task("BLK-101").count(), 0);
      assert.deepEqual(writes, [], "locating a receipt must not submit, retry or remove a task");
      console.log("media intake cold start: interrupted claims stay visible, conflicts locate a task and failures page without writes");
    } finally {
      await page.close();
      await workflowIntake.close();
      workflowIntake = service;
      accessMode = "local";
      store.close();
    }
  }
  {
    const file = source("CNL-757.mp4", "fixture video committed while cancellation was in transit");
    const page = await browser.newPage();
    const copyStarted = Promise.withResolvers(), releaseCopy = Promise.withResolvers();
    const cancelStarted = Promise.withResolvers(), releaseCancel = Promise.withResolvers();
    const nativeLink = fsp.link;
    try {
      await page.goto(`${address}/fanhao/file-workflows/intake`);
      await page.locator("#filePicker").setInputFiles(file);
      await page.waitForFunction(() => !document.getElementById("compareBody").hidden
        && document.getElementById("code").value === "CNL-757" && !document.getElementById("addNew").disabled);
      await service.metadata({ path: file });
      const occupied = path.join(actor, "CNL-757 New Work");
      const conflict = write(path.join(occupied, "existing.mp4"), "fixture conflicting video");
      try {
        await page.locator("#addNew").click();
        const expected = `CNL-757 的目标作品目录已存在，请核对 ${occupied}`;
        const notice = page.locator("#notice.error").filter({ hasText: expected });
        await notice.waitFor();
        assert.equal(await notice.textContent(), expected);
        console.log("media intake conflict: visible toast includes the work code and the complete destination path");
      } finally { fs.unlinkSync(conflict); fs.rmdirSync(occupied); }
      const plan = await service.prepare({ action: "new", path: file });
      fsp.link = async (from, to) => {
        if (from === file && path.basename(to).endsWith("-0.part")) {
          copyStarted.resolve();
          await releaseCopy.promise;
        }
        return nativeLink(from, to);
      };
      service.run(plan.id);
      await Promise.race([copyStarted.promise, delay(5000, undefined, { ref: false }).then(() => assert.fail("expected active migration"))]);
      await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
      await page.route(`**/intake/jobs/${plan.id}/cancel`, async (route) => {
        cancelStarted.resolve();
        await releaseCancel.promise;
        await route.continue();
      });
      const task = page.locator("#tasks .task").filter({ hasText: "CNL-757" });
      await task.getByRole("button", { name: "取消", exact: true }).click();
      await Promise.race([cancelStarted.promise, delay(5000, undefined, { ref: false }).then(() => assert.fail("expected cancellation in transit"))]);

      const listed = page.waitForResponse(async (response) => response.url().endsWith("/intake/jobs")
        && (await response.json()).jobs.some(({ id, state }) => id === plan.id && state === "completed"));
      releaseCopy.resolve();
      const completed = await settle(plan);
      assert.equal(completed.state, "completed");
      assert.equal(bytes(completed.target), "fixture video committed while cancellation was in transit");
      await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
      await (await listed).finished();
      const rendered = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await rendered();
      const doneBeforeCancel = await page.locator("#doneCount").textContent();
      const provisional = await page.evaluate((id) => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1"))
        ?.entries.some((entry) => entry.jobId === id && entry.requeueAfterCancellation) ?? false, plan.id);
      const refused = page.waitForResponse((response) => response.url().endsWith(`/intake/jobs/${plan.id}/cancel`));
      releaseCancel.resolve();
      assert.equal((await refused).status(), 409);
      await rendered();
      assert.equal(doneBeforeCancel, "本次完成 1", "a completed list receipt must settle the pending cancellation");
      assert.equal(provisional, false, "an already committed source cannot retain provisional cancellation recovery");
      assert.equal(await page.locator("#doneCount").textContent(), "本次完成 1");
      assert.equal(await page.locator("#notice").textContent(), `新番号入库完成 · ${completed.target}。`);
      await page.locator("#compareEmpty").getByText(/已核实迁移目标/).waitFor();
      assert.equal(fs.existsSync(file), false);
    } finally {
      releaseCopy.resolve();
      releaseCancel.resolve();
      fsp.link = nativeLink;
      await page.unrouteAll({ behavior: "wait" });
      await page.close();
    }
  }
  {
    const file = source(`${reviewedMetadataCode}.mp4`, "fixture video with explicitly reviewed metadata");
    const page = await browser.newPage();
    try {
      await page.goto(`${address}/fanhao/file-workflows/intake`);
      await page.locator("#filePicker").setInputFiles(file);
      await page.getByRole("textbox", { name: "JavDB 作品详情页网址" }).fill(reviewedDetail);
      await page.getByRole("button", { name: "从网址读取", exact: true }).click();
      const displayed = page.locator("#workMetadata").getByText("Reviewed title", { exact: true });
      await displayed.waitFor();
      const otherLookup = await fetch(`${address}/api/fanhao/file-workflows/intake/metadata`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: file, detailUrl: competingDetail })
      });
      assert.equal(otherLookup.status, 200);
      assert.equal((await otherLookup.json()).metadata.title, "Competing title");
      assert.equal(await displayed.isVisible(), true);

      const preview = page.waitForResponse((response) => response.url().endsWith("/intake/prepare"));
      await page.getByRole("button", { name: "作为新番号入库", exact: true }).click();
      const response = await preview;
      assert.equal(response.status(), 200);
      assert.equal(response.request().postDataJSON().detailUrl, reviewedDetail);
      const plan = await response.json();
      assert.equal(path.basename(path.dirname(plan.target)), `${reviewedMetadataCode} Reviewed title`,
        "preparing must use the review's detail page even if another lookup replaced the code cache");
      const run = page.waitForResponse((receipt) => receipt.url().endsWith(`/intake/jobs/${plan.id}/run`));
      await page.getByRole("button", { name: "确认提交", exact: true }).click();
      assert.equal((await run).status(), 202);
      assert.equal((await settle(plan)).state, "completed");
      assert.equal(bytes(plan.target), "fixture video with explicitly reviewed metadata");
      const info = bytes(path.join(path.dirname(plan.target), "info.txt"));
      assert.ok(info.includes(`detail_url: ${reviewedDetail}`));
      assert.equal(db.prepare("SELECT title FROM works WHERE code=?").get(reviewedMetadataCode).title, "Reviewed title");
      assert.deepEqual(reviewedMetadataReads, [reviewedDetail, competingDetail, reviewedDetail]);
    } finally {
      await page.close();
    }
  }
  {
    const file = source("PRE-608.mp4", "fixture preview accepted in another tab");
    const previewPage = await browser.newPage(), executionPage = await browser.newPage();
    const started = Promise.withResolvers(), releaseCopy = Promise.withResolvers();
    const releaseJobs = Promise.withResolvers(), cancelEntered = Promise.withResolvers();
    const nativeLink = fsp.link, nativeCancel = service.cancel;
    const discardPreview = (id) => fetch(`${address}/api/fanhao/file-workflows/intake/jobs/${id}/cancel`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ remove: true, preparedOnly: true })
    });
    try {
      const intakeUrl = `${address}/fanhao/file-workflows/intake`;
      await previewPage.goto(intakeUrl);
      await previewPage.locator("#filePicker").setInputFiles(file);
      const prepared = previewPage.waitForResponse((response) => response.url().endsWith("/intake/prepare"));
      await previewPage.getByRole("button", { name: "作为新番号入库", exact: true }).click();
      const plan = await (await prepared).json();
      await previewPage.locator("#confirmPaths").getByText(file, { exact: true }).waitFor();
      await previewPage.route("**/intake/jobs", async (route) => {
        await releaseJobs.promise;
        await route.continue();
      });
      fsp.link = async (from, to) => {
        if (from === file && path.basename(to).endsWith("-0.part")) {
          started.resolve();
          await releaseCopy.promise;
        }
        return nativeLink(from, to);
      };
      service.cancel = (id, options) => {
        try { return nativeCancel(id, options); }
        finally { if (id === plan.id) cancelEntered.resolve(); }
      };

      // The initial task list can switch the visible history trigger from the
      // drop zone to the sidebar. Wait for that first render before clicking.
      const listing = executionPage.waitForResponse(r => r.url().endsWith("/intake/jobs") && r.ok());
      await executionPage.goto(intakeUrl);
      const { jobs } = await (await listing).json();
      if (jobs.some(job => job.active || ["committed", "interrupted", "blocked"].includes(job.state))) {
        await executionPage.locator("#tasksPanel").waitFor();
      }
      await executionPage.locator(".open-history:visible").click();
      const historicalPlan = executionPage.locator("#jobs .job-row").filter({ hasText: "PRE-608" });
      await historicalPlan.getByRole("button", { name: "查看确认", exact: true }).click();
      await executionPage.getByRole("button", { name: "确认提交", exact: true }).click();
      await Promise.race([started.promise, delay(5000, undefined, { ref: false }).then(() => assert.fail("expected second-tab execution"))]);
      assert.equal(service.detail(plan.id).canCancel, true);

      const queuedSource = source("PRE-609.mp4", "fixture accepted behind the active preview");
      await service.metadata({ path: queuedSource });
      const queuedPlan = await service.prepare({ action: "new", path: queuedSource });
      assert.equal(service.run(queuedPlan.id).state, "queued");
      const queuedCleanup = await discardPreview(queuedPlan.id);
      assert.equal(queuedCleanup.status, 409, "preview cleanup must preserve an accepted plan waiting for the same volume");
      assert.equal(service.detail(queuedPlan.id).state, "queued");

      const unusedSource = source("PRE-610.mp4", "fixture unused preview stays in review");
      await service.metadata({ path: unusedSource });
      const unusedPlan = await service.prepare({ action: "new", path: unusedSource });
      const unusedCleanup = await discardPreview(unusedPlan.id);
      assert.equal(unusedCleanup.status, 200);
      const discarded = await unusedCleanup.json();
      assert.equal(discarded.cancelled, true);
      assert.deepEqual(service.detail(unusedPlan.id, { cancelReceipt: true }), discarded);
      assert.equal(bytes(unusedSource), "fixture unused preview stays in review");

      const cleanup = previewPage.waitForResponse((response) => response.url().endsWith(`/jobs/${plan.id}/cancel`));
      await previewPage.locator("#confirmBack").click();
      await Promise.race([cancelEntered.promise, delay(5000, undefined, { ref: false }).then(() => assert.fail("expected stale preview cleanup"))]);
      const wasCancelling = service.detail(plan.id).cancelling;
      releaseCopy.resolve();
      const cleanupResponse = await cleanup;
      assert.equal(wasCancelling, false, "closing a stale preview must not stop the job accepted in the other tab");
      assert.equal(cleanupResponse.status(), 409);
      const completed = await settle(plan);
      assert.equal(completed.state, "completed");
      assert.equal(bytes(completed.target), "fixture preview accepted in another tab");
      assert.equal(fs.existsSync(file), false);
      const queuedCompleted = await settle(queuedPlan);
      assert.equal(queuedCompleted.state, "completed");
      assert.equal(bytes(queuedCompleted.target), "fixture accepted behind the active preview");
    } finally {
      releaseCopy.resolve();
      releaseJobs.resolve();
      fsp.link = nativeLink;
      service.cancel = nativeCancel;
      await previewPage.unrouteAll({ behavior: "wait" });
      await Promise.all([previewPage.close(), executionPage.close()]);
    }
  }
  const looseParts = [1, 2, 3].map((part) => source(`Grp00608.A.part0${part}.mp4`, `fixture original part ${part}`));
  const looseSidecar = source("Grp00608.A.part02.zh-CN.srt", fixtureChineseSubtitle);
  const unrelatedVersion = source("Grp00608.A.mp4", "independent version");
  const looseScan = await service.scan({ files: [looseParts[2], looseParts[0], looseParts[1]].map((file) => descriptor(file)) });
  assert.equal(looseScan.items.length, 1);
  assert.equal(looseScan.items[0].package.loose, true);
  assert.equal(looseScan.items[0].package.folder, undefined);
  assert.deepEqual(looseScan.items[0].package.videos.map(({ path }) => path), looseParts);
  assert.deepEqual(looseScan.items[0].package.subtitles, [path.basename(looseSidecar)]);
  await assert.rejects(service.prepare({ action: "discard", path: looseParts[0] }), /散放分段/);
  await service.metadata({ path: looseParts[0], code: looseScan.items[0].code });
  const extraPart = source("Grp00608.A.part04.mp4");
  await assert.rejects(service.prepare({ action: "new", path: looseParts[0],
    packageMediaFingerprint: looseScan.items[0].package.mediaFingerprint, supportsPackageConfirmation: true }), /分段或字幕已改变/);
  fs.unlinkSync(extraPart);
  const loosePage = await browser.newPage();
  try {
    await Promise.all([
      loosePage.waitForResponse(response => response.ok() && response.url().endsWith("/intake/config")),
      loosePage.goto(`${address}/fanhao/file-workflows/intake`)
    ]);
    const dropPart = () => loosePage.evaluate(({ name, size, modified }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(size)], name, { lastModified: modified }));
      document.getElementById("dropArea").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    }, descriptor(looseParts[1]));
    await dropPart();
    await loosePage.getByText("3 段 · 按原名入库", { exact: true }).waitFor();
    assert.equal(await loosePage.locator("#queue .queue-pick").count(), 1);
    assert.equal(await loosePage.getByRole("button", { name: "+ 目录", exact: true }).count(), 0);
    assert.equal(await loosePage.locator("#tagLtx").isChecked(), false);
    const dialog = loosePage.getByRole("dialog");
    async function submitLooseParts() {
      await loosePage.getByRole("button", { name: "作为新番号入库", exact: true }).click();
      for (const file of looseParts) await dialog.getByText(file, { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "确认提交", exact: true }).click();
    }
    for (const action of ["取消", "移除"]) {
      const started = Promise.withResolvers(), release = Promise.withResolvers();
      const nativeLink = fsp.link;
      fsp.link = async (from, to) => {
        if (from === looseParts[0] && path.basename(to).endsWith("-0.part")) {
          started.resolve();
          await release.promise;
        }
        return nativeLink(from, to);
      };
      try {
        await submitLooseParts();
        await Promise.race([started.promise, delay(5000, undefined, { ref: false }).then(() => { throw Error("Part staging did not start"); })]);
        const job = service.list().find(({ code, active }) => code === "GRP-608" && active);
        assert(job?.canCancel);
        const task = loosePage.locator("#tasks .task").filter({ hasText: "GRP-608" });
        const finished = loosePage.waitForResponse((response) => response.url().endsWith(`/jobs/${job.id}/cancel`));
        await task.getByRole("button", { name: action, exact: true }).click();
        for (let attempt = 0; attempt < 100 && !service.detail(job.id).cancelling; attempt++) await delay(20);
        assert(service.detail(job.id).cancelling);
        release.resolve();
        assert.deepEqual(await (await finished).json(), { id: job.id, cancelled: true });
        await task.waitFor({ state: "hidden" });
        assert(looseParts.every(fs.existsSync));
        assert(!fs.existsSync(path.dirname(job.target)));
        if (action === "取消") await loosePage.getByText("3 段 · 按原名入库", { exact: true }).waitFor();
        else {
          assert.equal(await loosePage.locator("#queue .queue-pick").count(), 0);
          await dropPart();
          await loosePage.getByText("3 段 · 按原名入库", { exact: true }).waitFor();
        }
      } finally { release.resolve(); fsp.link = nativeLink; }
    }
    for (const outcome of ["cancelled", "blocked"]) {
      const started = Promise.withResolvers(), releaseCopy = Promise.withResolvers();
      const accepted = Promise.withResolvers(), releaseReply = Promise.withResolvers();
      const runRoute = "**/intake/jobs/*/run";
      const nativeLink = fsp.link;
      fsp.link = async (from, to) => {
        if (from === looseParts[0] && path.basename(to).endsWith("-0.part")) {
          started.resolve();
          await releaseCopy.promise;
          if (outcome === "blocked") throw Object.assign(new Error("fixture staging space exhausted"), { code: "ENOSPC" });
        }
        return nativeLink(from, to);
      };
      const holdAcceptance = async (intercepted) => {
        const response = await intercepted.fetch();
        accepted.resolve(await response.json());
        await releaseReply.promise;
        return intercepted.fulfill({ response });
      };
      const checked = [];
      const trackCancellation = (request) => {
        if (request.url().endsWith("?cancelReceipt=1")) checked.push(request.url());
      };
      await loosePage.route(runRoute, holdAcceptance);
      loosePage.on("request", trackCancellation);
      try {
        await submitLooseParts();
        const [stale] = await Promise.race([Promise.all([accepted.promise, started.promise]),
          delay(5000, undefined, { ref: false }).then(() => assert.fail("expected an accepted job with a delayed response"))]);
        assert.equal(stale.active, true);
        assert.equal(service.detail(stale.id).canCancel, true);
        let blocked;
        if (outcome === "cancelled") {
          const cancellation = service.cancel(stale.id);
          assert.equal(service.detail(stale.id).cancelling, true);
          releaseCopy.resolve();
          assert.equal((await cancellation).cancelled, true);
        } else {
          releaseCopy.resolve();
          blocked = await settle(stale);
          assert.equal(blocked.state, "blocked");
          assert.match(blocked.error, /目标盘空间不足/);
          assert.ok(blocked.updatedAt > stale.updatedAt);
        }
        assert(looseParts.every(fs.existsSync));

        await loosePage.evaluate(() => window.dispatchEvent(new Event("blur")));
        const jobs = loosePage.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
        await loosePage.evaluate(() => window.dispatchEvent(new Event("focus")));
        const listed = (await (await jobs).json()).jobs.find(({ id }) => id === stale.id);
        assert.equal(listed?.state, blocked?.state);
        await loosePage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const retry = loosePage.locator("#tasks .task").filter({ hasText: "GRP-608" }).getByRole("button", { name: "重试", exact: true });
        const beforeReply = blocked ? { retries: await retry.count(), notice: await loosePage.locator("#notice").textContent() } : null;
        if (!blocked) assert.equal(await loosePage.locator("#queue .queue-pick").count(), 1);

        const delivered = loosePage.waitForResponse((response) => response.url().endsWith(`/jobs/${stale.id}/run`));
        releaseReply.resolve();
        assert.equal((await (await delivered).json()).active, true);
        await loosePage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        if (blocked) {
          assert.deepEqual(beforeReply, { retries: 1, notice: blocked.error },
            "a durable failure must make retry available before the delayed acceptance arrives");
          assert.equal(await retry.count(), 1, "the late active receipt cannot take away Retry or overwrite the durable failure");
          assert.equal(await loosePage.locator("#notice").textContent(), blocked.error);
          assert.deepEqual(checked, []);
        } else {
          assert.equal(await loosePage.locator("#queue .queue-pick").count(), 1,
            "an active receipt produced before confirmed cancellation must keep the source in review");
          await loosePage.locator("#notice").getByText("任务已取消，仍可核对源视频。", { exact: true }).waitFor();
          assert.deepEqual(checked.map((url) => new URL(url).pathname.split("/").at(-1)), [stale.id]);
        }
        assert(looseParts.every(fs.existsSync));
      } finally {
        releaseCopy.resolve();
        releaseReply.resolve();
        fsp.link = nativeLink;
        loosePage.off("request", trackCancellation);
        await loosePage.unroute(runRoute, holdAcceptance);
      }
    }
    const retryPlan = service.list().find(({ code, state }) => code === "GRP-608" && state === "blocked");
    assert(retryPlan);
    const retryStarted = Promise.withResolvers(), releaseRetry = Promise.withResolvers();
    const retryRoute = `**/intake/jobs/${retryPlan.id}/run`;
    const task = loosePage.locator("#tasks .task").filter({ hasText: "GRP-608" });
    const retry = task.getByRole("button", { name: "重试", exact: true });
    await loosePage.route(retryRoute, async (intercepted) => {
      retryStarted.resolve();
      await releaseRetry.promise;
      await intercepted.continue();
    });
    try {
      await retry.click();
      await Promise.race([retryStarted.promise, delay(5000, undefined, { ref: false }).then(() => assert.fail("expected a held retry"))]);
      const jobs = loosePage.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await loosePage.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
      const listed = (await (await jobs).json()).jobs.find(({ id }) => id === retryPlan.id);
      await loosePage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const held = { retries: await retry.count(), detail: await task.locator("small").textContent() };
      const accepted = loosePage.waitForResponse((response) => response.url().endsWith(`/jobs/${retryPlan.id}/run`));
      releaseRetry.resolve();
      assert.equal((await accepted).status(), 202);
      assert.equal(listed.updatedAt, retryPlan.updatedAt);
      assert.deepEqual(held, { retries: 0, detail: "正在确认任务提交状态。" }, "the unchanged failure belongs to the previous attempt");
    } finally {
      releaseRetry.resolve();
    }
    await loosePage.locator("#notice").filter({ hasText: /新番号入库完成.*GRP-608/ }).waitFor();
    const actualFolder = path.join(actor, "GRP-608 New Work");
    assert.deepEqual(fs.readdirSync(actualFolder).filter((name) => name.endsWith(".mp4")).sort(), looseParts.map((file) => path.basename(file)));
    assert.deepEqual(looseParts.map((file) => bytes(path.join(actualFolder, path.basename(file)))),
      [1, 2, 3].map((part) => `fixture original part ${part}`));
    assert.equal(bytes(path.join(actualFolder, path.basename(looseSidecar))), fixtureChineseSubtitle);
    assert(looseParts.every((file) => !fs.existsSync(file)) && !fs.existsSync(looseSidecar));
    await assert.rejects(service.compare({ path: looseParts[1], code: "GRP-608" }), /已核实迁移目标.*Grp00608\.A\.part02\.mp4/);
    assert.equal(bytes(unrelatedVersion), "independent version");
  } finally { await loosePage.close(); }
  console.log("media intake: active cancel/remove preserve sources, then group intake archives all 3 original-name files");

  // Both drop-zone scenarios start with an empty tray. The preceding network
  // recovery cases deliberately leave failed jobs visible in the same service.
  const jobsRoute = "**/intake/jobs";
  function hideEarlierJobs() {
    const priorJobIds = new Set(service.list().map(job => job.id));
    return async (intercepted) => {
      const response = await intercepted.fetch();
      if (!response.ok()) return intercepted.fulfill({ response });
      const payload = await response.json();
      return intercepted.fulfill({ response, json: { ...payload, jobs: payload.jobs.filter(job => !priorJobIds.has(job.id)) } });
    };
  }
  const batchPage = await browser.newPage();
  await batchPage.route(jobsRoute, hideEarlierJobs());
  const batchFiles = Array.from({ length: 24 }, (_, index) => source(`ABC-${870 + index}.mp4`));
  const batchVideo = source(`${batchCode}-LTX/${batchCode}-LTX.mp4`);
  const batchFolder = path.dirname(batchVideo);
  const batchOld = oldVideo(76, batchCode, "-LTX", "fixture library old 1080p");
  const firstCode = "ABC-870", backgroundSubtitle = Promise.withResolvers(), selectedSubtitle = Promise.withResolvers();
  const subtitleCalls = [], prepareCalls = [];
  await batchPage.route("**/intake/subtitle-download-direct", async (route) => {
    const { code } = route.request().postDataJSON();
    subtitleCalls.push(code);
    if (code === firstCode) {
      await backgroundSubtitle.promise;
      return route.fulfill({ json: { available: false, reason: "no-direct-link" } });
    }
    if (code === batchCode) await selectedSubtitle.promise;
    return route.continue();
  });
  batchPage.on("request", (request) => {
    if (request.url().endsWith("/intake/prepare")) prepareCalls.push(request.postDataJSON());
  });
  const autoRequestFor = (code) => (request) => request.url().endsWith("/intake/subtitle-download-direct") && request.postDataJSON().code === code;
  try {
    await Promise.all([
      batchPage.waitForResponse(response => response.ok() && response.url().endsWith("/intake/jobs")),
      batchPage.goto(`${address}/fanhao/file-workflows/intake`)
    ]);
    await batchPage.getByText("把视频或文件夹拖到这里").waitFor();
    await Promise.all([
      batchPage.waitForRequest(autoRequestFor(firstCode)),
      batchPage.evaluate((files) => {
        const transfer = new DataTransfer();
        for (const { name, size, modified } of files) transfer.items.add(new File([new Uint8Array(size)], name, { lastModified: modified }));
        document.getElementById("dropArea").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
      }, [...batchFiles, batchVideo].map((file) => descriptor(file)))
    ]);
    assert.equal(await batchPage.locator("#queue .queue-pick").count(), 25);
    await batchPage.locator("#queue").getByText(path.basename(batchVideo), { exact: true }).click();
    await batchPage.waitForFunction(() => ["replace", "keep", "discard"].every((id) => !document.getElementById(id).disabled));
    const resolution = batchPage.getByRole("row").filter({ hasText: "分辨率" });
    assert.equal(await resolution.getByText("1920×1080", { exact: true }).count(), 2);
    assert.deepEqual(subtitleCalls, [firstCode]);

    await Promise.all([batchPage.waitForRequest(autoRequestFor(batchCode)), batchPage.locator("#replace").click()]);
    assert.match(await batchPage.locator("#actionHint").textContent(), /当前视频的自动字幕/);
    assert.equal(prepareCalls.length, 0, "prepare waits for the selected video's subtitle write");
    const openFile = fsp.open;
    const temporaryOpened = Promise.withResolvers(), finishWrite = Promise.withResolvers();
    fsp.open = async (file, ...options) => {
      const handle = await openFile(file, ...options);
      if (path.dirname(file) === batchFolder && path.basename(file).startsWith(".fanhao-subtitle-")) {
        temporaryOpened.resolve();
        await finishWrite.promise;
      }
      return handle;
    };
    try {
      selectedSubtitle.resolve();
      await Promise.race([temporaryOpened.promise, delay(5000, undefined, { ref: false }).then(() => { throw new Error("Subtitle write did not start"); })]);
      const sourceRequest = { path: batchVideo, phase: "source" };
      const reading = await service.compare(sourceRequest);
      assert.equal(reading.source.probe.width, 1920);
      assert.deepEqual(reading.package.subtitles, []);
      assert.equal(prepareCalls.length, 0);
      const partial = write(path.join(batchFolder, `${batchCode}.mp4.part`), "fixture incomplete download");
      try { await assert.rejects(service.compare(sourceRequest), /还有未完成文件/); }
      finally { fs.unlinkSync(partial); }
    } finally {
      fsp.open = openFile;
      finishWrite.resolve();
    }
    const dialog = batchPage.getByRole("dialog");
    await dialog.getByText("配套文件", { exact: true }).waitFor();
    assert.deepEqual(subtitleCalls, [firstCode, batchCode]);
    // The following direct calls model distinct previews with freshly checked inputs.
    const [{ idempotencyKey, ...preparedInput }] = prepareCalls;
    assert.match(idempotencyKey, /^[0-9a-f]{32}$/);
    const saved = path.join(batchFolder, preparedInput.automaticSubtitle.name);
    assert.equal(bytes(saved), fixtureChineseSubtitle);
    const discardWithSubtitle = await service.prepare({ ...preparedInput, action: "discard" });
    service.cancel(discardWithSubtitle.id);
    const unrelatedSubtitle = write(path.join(batchFolder, "unreviewed.srt"), "fixture added separately");
    try {
      await assert.rejects(service.prepare(preparedInput), /正片或字幕已改变/);
      await assert.rejects(service.prepare({ ...preparedInput, action: "discard" }), /下载包内容已改变/);
    } finally { fs.unlinkSync(unrelatedSubtitle); }

    await dialog.getByRole("button", { name: "确认提交" }).click();
    await batchPage.locator("#notice").filter({ hasText: /替换馆藏视频完成/ }).waitFor();
    assert.deepEqual(subtitleCalls, [firstCode, batchCode], "migration completes while the earlier subtitle request is still pending");
    assert(!fs.existsSync(batchVideo) && !fs.existsSync(saved));
    const indexedSubtitle = db.prepare("SELECT file_path FROM local_files WHERE work_id=76 AND file_type='info'").get();
    assert.equal(path.dirname(indexedSubtitle.file_path), path.dirname(batchOld));
    assert.equal(bytes(indexedSubtitle.file_path), fixtureChineseSubtitle);
    backgroundSubtitle.resolve();
    await batchPage.waitForRequest(autoRequestFor("ABC-893"));
    assert.equal(subtitleCalls.filter((code) => code === batchCode).length, 1);
    console.log("media intake: 25-file drop, independent probing, priority subtitle write and sidecar migration verified");
  } finally {
    backgroundSubtitle.resolve(); selectedSubtitle.resolve();
    await batchPage.close();
  }
  const shots = process.env.FANHAO_INTAKE_SHOTS;
  const subtitleWindowContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const desk = await subtitleWindowContext.newPage();
  const deskJobs = hideEarlierJobs();
  await desk.route(jobsRoute, deskJobs);
  const fits = (target) => target.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth + 1);
  await Promise.all([
    desk.waitForResponse(response => response.ok() && response.url().endsWith("/intake/jobs")),
    desk.goto(`${address}/fanhao/file-workflows/intake`)
  ]);
  await desk.getByText("把视频或文件夹拖到这里").waitFor();
  assert.equal(await desk.locator(".topbar, .hero, h1").count(), 0);
  assert.equal(await desk.locator('[aria-label="工作台模式"], a[href*="mode=subtitle"]').count(), 0);
  assert(await desk.locator("#librarySearch").isHidden());
  const dropBox = await desk.locator(".drop-card").boundingBox();
  assert(dropBox.height >= 760 && dropBox.width >= 1240, "drop target should fill the window");
  assert(await fits(desk));
  if (shots) await desk.screenshot({ path: path.join(shots, "drop.png") });
  const deskOld = oldVideo(40, "ABC-931", "-LTX", "fixture library old 1080p");
  oldVideo(41, "ABC-932", "-LTX", "fixture library old 1080p");
  const deskFirst = source("ABC-931.mp4"), deskSecond = source("ABC-932.mp4");
  const deskSubtitle = write(deskOld.replace(/\.mp4$/, ".zh.srt"), fixtureChineseSubtitle);
  const duplicateSubtitle = source("ABC-931.zh.srt", fixtureChineseSubtitle);
  const sourceGate = Promise.withResolvers(), libraryGate = Promise.withResolvers();
  probeGates.set(deskFirst, sourceGate.promise);
  probeGates.set(deskOld, libraryGate.promise);
  try {
    await desk.locator("#filePicker").setInputFiles([deskFirst, deskSecond]);
    await desk.locator("#workMetadata").getByText("ABC-931 Fixture", { exact: true }).waitFor();
    assert.equal(await desk.locator('.side [aria-label="工作台模式"], .side a[href*="mode=subtitle"]').count(), 0);
    await desk.locator("#compareTable").getByText("ABC-931 Fixture-LTX.mp4", { exact: true }).waitFor();
    const resolutionRow = desk.getByRole("row").filter({ hasText: "分辨率" });
    assert.equal(await resolutionRow.getByText("读取中…", { exact: true }).count(), 2);
    assert(await desk.getByRole("button", { name: "替换所选馆藏" }).isDisabled());
    sourceGate.resolve();
    await resolutionRow.getByText("1920×1080", { exact: true }).waitFor();
    assert.equal(await resolutionRow.getByText("读取中…", { exact: true }).count(), 1);
    assert(await desk.getByRole("button", { name: "替换所选馆藏" }).isDisabled());
    await desk.locator("#queue").getByText("ABC-932.mp4", { exact: true }).click();
    await desk.locator("#workMetadata").getByText("ABC-932 Fixture", { exact: true }).waitFor();
    libraryGate.resolve();
    await desk.locator("#compareTable").getByText("ABC-932 Fixture-LTX.mp4", { exact: true }).waitFor();
    assert.equal(await desk.locator("#compareTable").getByText("ABC-931 Fixture-LTX.mp4", { exact: true }).count(), 0);
  } finally {
    sourceGate.resolve(); libraryGate.resolve();
    probeGates.clear();
  }
  await desk.locator("#queue").getByText("ABC-931.mp4", { exact: true }).click();
  await desk.locator("#compareTable").getByText("ABC-931.mp4", { exact: true }).waitFor();
  assert(await fits(desk));
  fsp.link = heldLink;
  release = null;
  try {
    await desk.getByRole("button", { name: "替换所选馆藏" }).click();
    await desk.getByRole("button", { name: "确认提交" }).waitFor();
    await desk.locator("#confirmPaths").getByText("同名字幕内容相同，保留一份", { exact: true }).waitFor();
    await desk.keyboard.press("Enter");
    await desk.locator("#compareTable").getByText("ABC-932.mp4", { exact: true }).waitFor();
    await desk.locator(".task progress").first().waitFor();
    assert(fs.existsSync(deskFirst));
    if (shots) await desk.screenshot({ path: path.join(shots, "work.png") });
    await desk.getByRole("button", { name: "替换所选馆藏" }).click();
    await desk.getByRole("button", { name: "确认提交" }).click();
    await desk.locator(".task").filter({ hasText: "第 1 位" }).waitFor();
    await desk.getByRole("heading", { name: library, exact: true }).waitFor();
    assert(await fits(desk));
    if (shots) await desk.screenshot({ path: path.join(shots, "queued.png") });
    while (!release) await delay(5);
    release(); release = null;
    while (!release) await delay(5);
    release();
    await desk.getByText("把视频或文件夹拖到这里").waitFor();
    assert.equal(bytes(deskOld), "fixture incoming 1080p");
    assert.equal(bytes(deskSubtitle), fixtureChineseSubtitle);
    assert(!fs.existsSync(duplicateSubtitle));
    assert(!fs.existsSync(deskFirst) && !fs.existsSync(deskSecond));
  } finally {
    fsp.link = nativeLink;
    await desk.unroute(jobsRoute, deskJobs);
  }
  const wrongName = "ABC-827-LTX.mp4";
  const wrongNumberVideo = source(wrongName);
  await assert.rejects(service["subtitle-download-direct"]({ path: wrongNumberVideo, code: correctedCode }), /番号.*不一致/);
  const unchecked = await service.compare({ path: wrongNumberVideo, code: correctedCode, phase: "index" });
  assert.equal(unchecked.subtitleCodeConfirmation, undefined);
  const checked = await service.compare({ path: wrongNumberVideo, code: correctedCode, phase: "index", confirmSubtitleCode: true });
  assert.equal(typeof checked.subtitleCodeConfirmation, "string");
  const wrongSrt = { name: "ABC-999-zh-CN.srt", contentBase64: Buffer.from(fixtureChineseSubtitle).toString("base64") };
  await assert.rejects(service["subtitle-import"]({ path: wrongNumberVideo, code: correctedCode,
    subtitleCodeConfirmation: checked.subtitleCodeConfirmation, ...wrongSrt }), /字幕文件名中的番号与所选视频不一致/);
  const standaloneManual = source("manual-standalone-fixture.mp4");
  const standaloneInput = { path: standaloneManual, code: correctedCode, subtitleMode: true };
  await assert.rejects(service["subtitle-import"]({ ...standaloneInput,
    subtitleCodeConfirmation: checked.subtitleCodeConfirmation, ...wrongSrt }), /已确认的番号已改变/);
  const standaloneChecked = await service["subtitle-source"]({ ...standaloneInput, confirmSubtitleCode: true });
  const standaloneDownload = await service["subtitle-download-direct"]({ ...standaloneInput,
    subtitleCodeConfirmation: standaloneChecked.subtitleCodeConfirmation });
  assert.equal(bytes(standaloneDownload.path), fixtureChineseSubtitle);
  await desk.locator("#filePicker").setInputFiles(wrongNumberVideo);
  await desk.locator("#compareTable").getByText(wrongName, { exact: true }).waitFor();
  await desk.locator("#code").fill(correctedCode);
  await desk.getByRole("button", { name: "重新匹配", exact: true }).click();
  const fixedSidecar = path.join(incoming, "ABC-827-LTX.zh-CN.srt");
  await desk.locator("#compareTable").getByText(path.basename(fixedSidecar), { exact: true }).waitFor();
  assert.equal(bytes(fixedSidecar), fixtureChineseSubtitle);
  await desk.getByRole("button", { name: `从待核对移除 ${wrongName}`, exact: true }).click();

  const unmarkedVideo = source("manual-download-fixture.mp4");
  await desk.locator("#filePicker").setInputFiles(unmarkedVideo);
  await desk.locator("#compareTable").getByText(path.basename(unmarkedVideo), { exact: true }).waitFor();
  await desk.locator("#code").fill(correctedCode);
  await desk.getByRole("button", { name: "重新匹配", exact: true }).click();
  await desk.locator("#compareTable").getByRole("button", { name: "字幕", exact: true }).click();
  const manualDialog = desk.locator("#sourceSubtitles");
  await manualDialog.getByRole("button", { name: "一键下载字幕" }).click();
  const manualSidecar = path.join(incoming, "manual-download-fixture.zh-CN.srt");
  await desk.locator("#compareTable").getByText(path.basename(manualSidecar), { exact: true }).waitFor();
  assert.equal(bytes(manualSidecar), fixtureChineseSubtitle);
  await desk.getByRole("button", { name: `从待核对移除 ${path.basename(unmarkedVideo)}`, exact: true }).click();

  const desk4k = oldVideo(42, "ABC-933", "-4K", "fixture library 2160p");
  const incoming1080p = source("ABC-933.mp4");
  await desk.locator("#filePicker").setInputFiles(incoming1080p);
  await desk.getByText("馆藏是 4K 或更高分辨率，推荐两份都保留。", { exact: true }).waitFor();
  assert(await desk.locator("#tagLtx").isChecked());
  assert.equal(await desk.locator("#keep.primary").count(), 1);
  await desk.getByRole("button", { name: "替换所选馆藏" }).click();
  const confirm4k = desk.getByRole("dialog");
  await confirm4k.getByText(/所选馆藏为 4K 或更高分辨率/).waitFor();
  assert(await confirm4k.getByRole("button", { name: "返回核对" }).evaluate((button) => button === document.activeElement));
  assert.equal(bytes(desk4k), "fixture library 2160p");
  await confirm4k.getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#notice").filter({ hasText: /替换馆藏视频完成.*ABC-933/ }).waitFor();
  assert(!fs.existsSync(desk4k));
  const replaced4k = db.prepare("SELECT file_id,file_path FROM local_files WHERE id=42").get();
  assert.equal(replaced4k.file_id, "video-42");
  assert.equal(bytes(replaced4k.file_path), "fixture incoming 1080p");
  const unknownOld = oldVideo(79, "ABC-919", "", "fixture library unreadable metadata");
  const unknownIncoming = source("ABC-919-LTX.mp4");
  await desk.locator("#filePicker").setInputFiles(unknownIncoming);
  await desk.getByText("馆藏参数暂未读取，核对后仍可替换。", { exact: true }).waitFor();
  await desk.getByRole("button", { name: "替换所选馆藏" }).click();
  const confirmUnknown = desk.getByRole("dialog");
  await confirmUnknown.getByText(/旧馆藏参数未能读取/).waitFor();
  assert(await confirmUnknown.getByRole("button", { name: "返回核对" }).evaluate((button) => button === document.activeElement));
  assert(fs.existsSync(unknownOld));
  await confirmUnknown.getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#notice").filter({ hasText: /替换馆藏视频完成.*ABC-919/ }).waitFor();
  const replacedUnknown = db.prepare("SELECT file_id,file_path FROM local_files WHERE id=79").get();
  assert.equal(replacedUnknown.file_id, "video-79");
  assert.equal(bytes(replacedUnknown.file_path), "fixture incoming 1080p");
  assert(!fs.existsSync(unknownOld));

  await desk.locator("#filePicker").setInputFiles(mergedSource);
  await desk.locator("#versions label").nth(2).click();
  await desk.getByRole("button", { name: "替换整组（4 段）" }).click();
  const confirmParts = desk.getByRole("dialog");
  await confirmParts.getByText(/一起移除下列 4 段馆藏视频/).waitFor();
  for (const file of wmvParts) await confirmParts.getByText(file, { exact: true }).waitFor();
  assert.equal(await confirmParts.getByText(wmvAlternate, { exact: true }).count(), 0);
  assert(wmvParts.every(fs.existsSync));
  await confirmParts.getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#notice").filter({ hasText: /替换馆藏视频完成.*PGD-606/ }).waitFor();
  assert(wmvParts.every((file) => !fs.existsSync(file)));
  assert.equal(bytes(wmvAlternate), "fixture separate edition");
  assert.equal(bytes(wmvSubtitle), "fixture part subtitle");
  assert.equal(wmvVideoCount.get().count, 2);
  assert.equal(bytes(db.prepare("SELECT file_path FROM local_files WHERE id=101").get().file_path), "fixture incoming 1080p");

  await desk.locator("#filePicker").setInputFiles(vrComplete);
  await desk.locator("#versions label").filter({ hasText: "3/3 段" }).click();
  for (const row of ["时长", "大小"]) {
    await desk.locator("#compareTable tr").filter({ hasText: row }).getByText(/3 段合计/).waitFor();
  }
  assert.equal(await desk.locator("#compareTable tr").filter({ hasText: "时长" }).getByText(/相差/).count(), 0);
  await desk.getByRole("button", { name: "替换整组（3 段）" }).click();
  for (const file of vrTriple) await desk.getByRole("dialog").getByText(file, { exact: true }).waitFor();
  await desk.getByRole("dialog").getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#notice").filter({ hasText: /替换馆藏视频完成.*SIVR-137/ }).waitFor();
  assert(vrTriple.every((file) => !fs.existsSync(file)) && !fs.existsSync(vrComplete));
  assert.equal(bytes(db.prepare("SELECT file_path FROM local_files WHERE id=181").get().file_path), "duration=4418.875");
  console.log("media intake VR ABC: measured three-part duration, complete confirmation and replacement passed");

  await desk.locator("#filePicker").setInputFiles(flatSource);
  await desk.locator("#versions label").filter({ hasText: "3/3 段" }).click();
  await desk.locator("#compareTable tr").filter({ hasText: "时长" }).getByText(/3 段合计/).waitFor();
  assert.equal(await desk.locator("#compareTable tr").filter({ hasText: "时长" }).getByText(/相差/).count(), 0);
  await desk.getByRole("button", { name: "替换整组（3 段）" }).click();
  for (const file of flatParts) await desk.getByRole("dialog").getByText(file, { exact: true }).waitFor();
  await desk.getByRole("dialog").getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#notice").filter({ hasText: /替换馆藏视频完成.*MIDD-876/ }).waitFor();
  assert(flatParts.every((file) => !fs.existsSync(file)) && !fs.existsSync(flatSource));
  assert.equal(bytes(flatAlternate), "fixture separate edition");
  assert.equal(bytes(flatSubtitle), "fixture legacy part subtitle");
  assert.equal(bytes(unrelatedFlat), "fixture unrelated shared-folder video");
  assert.equal(db.prepare("SELECT id FROM local_works WHERE id=122").get(), undefined);
  const flatResult = db.prepare(`SELECT f.file_id,f.file_path,l.local_path FROM local_files f
    JOIN local_works l ON l.id=f.local_work_id WHERE f.id=121`).get();
  assert.equal(flatResult.file_id, "flat-A");
  assert.equal(flatResult.local_path, path.dirname(flatResult.file_path));
  assert.equal(path.dirname(flatResult.local_path), sharedFolder);
  assert.equal(bytes(flatResult.file_path), "duration=7800");

  const deskMark = oldVideo(43, "ABC-934", "", "fixture library old 1080p");
  const markIncoming = source("ABC-934-LTX.mp4");
  await desk.locator("#filePicker").setInputFiles(markIncoming);
  await desk.getByRole("button", { name: "修改馆藏标记" }).click();
  const markDialog = desk.getByRole("dialog", { name: "修改馆藏标记" });
  assert(!(await markDialog.getByRole("checkbox", { name: "LTX" }).isChecked()));
  await markDialog.getByRole("checkbox", { name: "U 无码" }).check();
  await markDialog.getByRole("checkbox", { name: "C 中字" }).check();
  await markDialog.getByRole("button", { name: "预览重命名" }).click();
  await desk.getByRole("dialog").getByText(/ABC-934 Fixture-UC\.mp4$/).waitFor();
  assert(fs.existsSync(deskMark) && fs.existsSync(markIncoming));
  await desk.getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#compareTable").getByText("ABC-934 Fixture-UC.mp4", { exact: true }).waitFor();
  assert(!fs.existsSync(deskMark) && fs.existsSync(markIncoming));
  assert(await desk.getByRole("button", { name: "丢弃源视频" }).isEnabled());
  {
    const workId = 47, code = "ZXQ-907", markSource = source(`${code}.mp4`);
    const original = oldVideo(workId, code, "", "fixture library 1080p");
    await desk.locator("#filePicker").setInputFiles(markSource);
    await desk.locator("#queue").getByText(path.basename(markSource), { exact: true }).click();
    await desk.locator("#compareTable").getByText(path.basename(original), { exact: true }).waitFor();
    await desk.locator("#markSelected:enabled").waitFor();
    const jobsRoute = "**/intake/jobs", compareRoute = "**/intake/compare";
    const markJobs = ["first", "second"].map((label) => ({ id: `fixture-concurrent-mark-${label}`, action: "mark", code,
      source: markSource, active: true, state: "working" }));
    const markReads = markJobs.map(() => ({ captured: Promise.withResolvers(), release: Promise.withResolvers() }));
    const isMarkComparison = (request) => request.url().endsWith("/intake/compare") && request.postDataJSON()?.path === markSource
      && !request.postDataJSON().phase;
    let nextMarkRead = 0;
    const observeMarks = (route) => route.fulfill({ json: { jobs: markJobs } });
    const holdMarkReads = async (route) => {
      if (nextMarkRead >= markReads.length || !isMarkComparison(route.request())) return route.fallback();
      const read = markReads[nextMarkRead++];
      const response = await route.fetch();
      read.captured.resolve(await response.json());
      await read.release.promise;
      return route.fulfill({ response });
    };
    await desk.route(jobsRoute, observeMarks);
    await desk.route(compareRoute, holdMarkReads);
    try {
      await desk.locator(".open-history:visible").click();
      await desk.locator("#history").getByRole("button", { name: "关闭", exact: true }).click();
      const markNames = [];
      for (const [index, tags] of [{ u: true }, { c: true }].entries()) {
        const { file_path: file } = db.prepare("SELECT file_path FROM local_files WHERE id=?").get(workId);
        const renamed = await service.prepare({ action: "mark", code, oldId: workId, oldSignature: signature(fs.statSync(file)), tags });
        service.run(renamed.id);
        assert.equal((await settle(renamed)).state, "completed");
        Object.assign(markJobs[index], { active: false, state: "completed", target: renamed.target });
        const snapshot = await Promise.race([markReads[index].captured.promise,
          delay(5000, undefined, { ref: false }).then(() => assert.fail("the completed mark must start a comparison"))]);
        assert.equal(snapshot.files[0].path, renamed.target);
        markNames.push(path.basename(renamed.target));
      }
      assert.notEqual(markNames[0], markNames[1]);
      const table = desk.locator("#compareTable");
      const deliver = async (read) => {
        const delivered = desk.waitForResponse((response) => isMarkComparison(response.request()));
        read.release.resolve();
        await (await delivered).finished();
        await desk.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      };
      await deliver(markReads[0]);
      assert.equal(await table.getByText(markNames[0], { exact: true }).count(), 0,
        "an earlier mark must not replace the comparison while the newer mark is pending");
      await deliver(markReads[1]);
      assert.equal(await table.getByText(markNames[1], { exact: true }).count(), 1, "the newer completed mark must own the visible library path");

      const { file_path: beforeRename } = db.prepare("SELECT file_path FROM local_files WHERE id=?").get(workId);
      const replacement = desk.waitForResponse((response) => response.url().endsWith("/intake/prepare") && response.ok());
      await desk.locator("#replace").click();
      const confirmation = desk.locator("#confirm");
      await confirmation.getByText(beforeRename, { exact: true }).waitFor();
      const { id: replacementId } = await (await replacement).json();
      await desk.evaluate(() => window.dispatchEvent(new Event("blur")));
      const rename = await service.prepare({ action: "mark", code, oldId: workId,
        oldSignature: signature(fs.statSync(beforeRename)), tags: { ltx: true } });
      service.run(rename.id);
      const finished = await settle(rename);
      assert.equal(finished.state, "completed");
      assert(!fs.existsSync(beforeRename) && fs.existsSync(finished.target));
      markJobs.push(finished);

      const observedRename = desk.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      const cancelledReplacement = desk.waitForResponse((response) => response.url().endsWith(`/intake/jobs/${replacementId}/cancel`) && response.ok());
      void cancelledReplacement.catch(() => {});
      await desk.evaluate(() => window.dispatchEvent(new Event("focus")));
      assert.equal((await (await observedRename).json()).jobs.find(({ id }) => id === rename.id)?.state, "completed");
      await desk.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await confirmation.isVisible(), false, "a mark first observed as completed must retire the prior-path replacement preview");
      assert.equal((await (await cancelledReplacement).json()).cancelled, true);
      await table.getByText(path.basename(finished.target), { exact: true }).waitFor();
      assert.equal(await table.getByText(path.basename(beforeRename), { exact: true }).count(), 0);
      assert.equal(bytes(markSource), "fixture incoming 1080p");

      const pendingWorkId = 48, pendingCode = "ZXT-908", pendingSource = source(`${pendingCode}.mp4`);
      const pendingOldFile = oldVideo(pendingWorkId, pendingCode, "", "fixture library 1080p");
      await desk.locator("#filePicker").setInputFiles(pendingSource);
      await desk.locator("#queue").getByText(path.basename(pendingSource), { exact: true }).click();
      await table.getByText(path.basename(pendingOldFile), { exact: true }).waitFor();
      const prepareRoute = "**/intake/prepare";
      const withinFixture = (promise, label) => Promise.race([promise,
        delay(5000, undefined, { ref: false }).then(() => assert.fail(`expected ${label}`))]);
      async function verifyPendingReplacement(previousPath, tags, hydrateFirst) {
        const prepared = { captured: Promise.withResolvers(), release: Promise.withResolvers() };
        const hydration = { captured: Promise.withResolvers(), release: Promise.withResolvers() };
        const holdReplacement = async (route) => {
          const body = route.request().postDataJSON();
          if (body?.action !== "replace" || body.path !== pendingSource) return route.fallback();
          const response = await route.fetch();
          prepared.captured.resolve(await response.json());
          await prepared.release.promise;
          await route.fulfill({ response });
        };
        const holdHydration = async (route) => {
          const body = route.request().postDataJSON();
          if (body?.path !== pendingSource || body.phase) return route.fallback();
          const response = await route.fetch();
          hydration.captured.resolve(await response.json());
          await hydration.release.promise;
          await route.fulfill({ response });
        };
        await desk.route(prepareRoute, holdReplacement);
        await desk.route(compareRoute, holdHydration);
        try {
          await desk.locator("#replace").click();
          const oldPlan = await withinFixture(prepared.captured.promise, "replacement plan on the earlier library path");
          assert.equal(oldPlan.old, previousPath);
          await desk.evaluate(() => window.dispatchEvent(new Event("blur")));
          const oldSignature = signature(fs.statSync(previousPath));
          const laterRename = await service.prepare({ action: "mark", code: pendingCode, oldId: pendingWorkId,
            oldSignature, tags });
          service.run(laterRename.id);
          const movedDuringPreview = await settle(laterRename);
          assert.equal(movedDuringPreview.state, "completed");
          assert.notEqual(movedDuringPreview.target, previousPath);
          markJobs.push(movedDuringPreview);
          await desk.evaluate(() => window.dispatchEvent(new Event("focus")));
          const freshComparison = await withinFixture(hydration.captured.promise, "comparison after the later completed rename");
          assert.equal(freshComparison.files[0].id, pendingWorkId);
          assert.equal(freshComparison.files[0].path, movedDuringPreview.target);
          assert.deepEqual(freshComparison.files[0].signature, oldSignature);
          if (hydrateFirst) {
            hydration.release.resolve();
            await table.getByText(path.basename(movedDuringPreview.target), { exact: true }).waitFor();
          }
          const deliveredPlan = desk.waitForResponse((response) => response.url().endsWith("/intake/prepare"));
          const discardedPlan = desk.waitForResponse((response) => response.url().endsWith(`/intake/jobs/${oldPlan.id}/cancel`));
          void discardedPlan.catch(() => {});
          prepared.release.resolve();
          await (await deliveredPlan).finished();
          await desk.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await confirmation.isVisible(), false, "a replacement preview prepared for the old path must stay closed after the rename");
          assert.equal((await (await discardedPlan).json()).cancelled, true);
          if (!hydrateFirst) assert.equal(await desk.locator("#replace").isDisabled(), true,
            "an unresolved old library path cannot start a new replacement preview");
          hydration.release.resolve();
          await table.getByText(path.basename(movedDuringPreview.target), { exact: true }).waitFor();
          assert.equal(await desk.locator("#replace").isEnabled(), true);
          assert.equal(bytes(pendingSource), "fixture incoming 1080p");
          return movedDuringPreview.target;
        } finally {
          prepared.release.resolve();
          hydration.release.resolve();
          await desk.unroute(prepareRoute, holdReplacement);
          await desk.unroute(compareRoute, holdHydration);
        }
      }
      const hydratedPath = await verifyPendingReplacement(pendingOldFile, { ltx: true }, false);
      const latestPath = await verifyPendingReplacement(hydratedPath, { u: true }, true);

      async function readLatestJobs() {
        await desk.evaluate(() => window.dispatchEvent(new Event("blur")));
        const listed = desk.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
        await desk.evaluate(() => window.dispatchEvent(new Event("focus")));
        const { jobs } = await (await listed).json();
        await desk.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        return jobs;
      }

      const earlierRename = await service.prepare({ action: "mark", code: pendingCode, oldId: pendingWorkId,
        oldSignature: signature(fs.statSync(latestPath)), tags: { c: true } });
      const otherSource = source("ZXT-909.mp4");
      await delay(5);
      const laterUnrelated = await service.prepare({ action: "discard", path: otherSource });
      const newerPlans = Array.from({ length: 30 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
      const copyPlan = db.prepare(`INSERT INTO media_intake_jobs (id,state,plan_json,created_at,updated_at)
        SELECT ?,state,plan_json,created_at,updated_at FROM media_intake_jobs WHERE id=?`);
      markJobs.push(laterUnrelated);
      try {
        assert(earlierRename.createdAt < laterUnrelated.createdAt);
        for (const id of newerPlans) copyPlan.run(id, laterUnrelated.id);
        assert(!service.list().some(({ id }) => id === earlierRename.id), "the older prepared plan is outside the initial capped history");
        const baselineJobs = await readLatestJobs();
        assert(baselineJobs.some(({ id }) => id === laterUnrelated.id));
        assert(!baselineJobs.some(({ id }) => id === earlierRename.id));

        const prepared = desk.waitForResponse((response) => response.url().endsWith("/intake/prepare") && response.ok());
        await desk.locator("#replace").click();
        await confirmation.getByText(latestPath, { exact: true }).waitFor();
        const oldPlan = await (await prepared).json();
        service.run(earlierRename.id);
        const recentFinish = await settle(earlierRename);
        assert.equal(recentFinish.state, "completed");
        assert(recentFinish.createdAt < laterUnrelated.createdAt && recentFinish.updatedAt > laterUnrelated.updatedAt);
        const recentJobs = service.list();
        const olderPosition = recentJobs.findIndex(({ id }) => id === recentFinish.id);
        assert(olderPosition >= 0, "a recently finished job must appear even outside the latest 30 creations");
        assert(recentJobs.filter(({ active }) => !active).length <= 30);
        assert(recentJobs.slice(0, olderPosition).some(({ id }) => newerPlans.includes(id)),
          "the history view keeps its creation order after selecting by activity");
        markJobs.push(recentJobs[olderPosition]);
        const cancelled = desk.waitForResponse((response) => response.url().endsWith(`/intake/jobs/${oldPlan.id}/cancel`) && response.ok());
        void cancelled.catch(() => {});
        assert((await readLatestJobs()).some(({ id }) => id === recentFinish.id));
        assert.equal(await confirmation.isVisible(), false, "a newly completed older plan must retire the replacement preview of its renamed path");
        assert.equal((await (await cancelled).json()).cancelled, true);
        await table.getByText(path.basename(recentFinish.target), { exact: true }).waitFor();

        await desk.locator("#replace").click();
        await confirmation.getByText(recentFinish.target, { exact: true }).waitFor();
        const historical = { ...recentFinish, id: "fixture-resurfaced-history", source: recentFinish.target,
          updatedAt: earlierRename.createdAt };
        markJobs.push(historical);
        assert((await readLatestJobs()).some(({ id }) => id === historical.id));
        assert.equal(await confirmation.isVisible(), true, "resurfacing history must leave a current replacement preview open");
        await confirmation.getByRole("button", { name: "返回核对", exact: true }).click();
        assert.equal(bytes(pendingSource), "fixture incoming 1080p");
      } finally {
        const removePlan = db.prepare("DELETE FROM media_intake_jobs WHERE id=?");
        for (const id of newerPlans) removePlan.run(id);
        service.cancel(laterUnrelated.id);
        fs.unlinkSync(otherSource);
      }
    } finally {
      for (const read of markReads) read.release.resolve();
      await desk.unroute(jobsRoute, observeMarks);
      await desk.unroute(compareRoute, holdMarkReads);
    }
  }
  {
    const code = "ZXT-910", workId = 49, otherId = 4901;
    const incomingVideo = source(`${code}.mp4`);
    const original = oldVideo(workId, code, "", "fixture copy selected for marking");
    const alternative = write(path.join(path.dirname(original), `${code} Alternate.mp4`), "fixture different library copy");
    db.prepare("UPDATE local_files SET modified_at=? WHERE id=?").run(fileMtime(original), workId);
    db.prepare(`INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path,name,size,modified_at,sort_order)
      VALUES(?,?,?,?,'video',?,?,?,?,1)`).run(otherId, workId, workId, `video-${otherId}`, alternative,
      path.basename(alternative), fs.statSync(alternative).size, fileMtime(alternative));
    const video = resolveIntakeWork(String(workId)).videos.find(({ path: file }) => file === original);
    const jobsRoute = "**/intake/jobs";
    let completed;
    const list = (route) => route.fulfill({ json: { jobs: completed ? [completed] : [] } });
    const markRequests = [];
    const recordPrepare = (request) => {
      const body = request.url().endsWith("/intake/prepare") && request.postDataJSON();
      if (body?.path === incomingVideo && body.action === "mark") markRequests.push(body);
    };
    await desk.route(jobsRoute, list);
    desk.on("request", recordPrepare);
    const mark = desk.locator("#markLibrary");
    try {
      await desk.locator("#filePicker").setInputFiles(incomingVideo);
      await desk.locator("#queue").getByText(path.basename(incomingVideo), { exact: true }).click();
      await desk.locator("#versions label").filter({ hasText: path.basename(original) }).click();
      await desk.locator("#markSelected:enabled").click();
      await mark.locator("#markName").getByText(path.basename(original), { exact: true }).waitFor();
      await mark.getByRole("checkbox", { name: "U 无码" }).check();

      await desk.evaluate(() => window.dispatchEvent(new Event("blur")));
      const deletion = await service.prepare({ action: "discardLibraryVideo", workId: String(workId), videoId: String(video.id),
        path: video.path, size: video.size, modifiedAt: video.modifiedAt });
      service.run(deletion.id);
      completed = await settle(deletion);
      assert.equal(completed.state, "completed", completed.error);
      assert.equal(fs.existsSync(original), false);
      const listRead = desk.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await desk.evaluate(() => window.dispatchEvent(new Event("focus")));
      assert((await (await listRead).json()).jobs.some(({ id }) => id === deletion.id));
      await desk.locator("#compareTable").getByText(path.basename(alternative), { exact: true }).waitFor();
      if (await mark.isVisible()) {
        const submitted = desk.waitForRequest((request) => request.url().endsWith("/intake/prepare"));
        await mark.getByRole("button", { name: "预览重命名", exact: true }).click();
        const request = (await submitted).postDataJSON();
        assert.fail(`the dialog for removed copy ${workId} prepared the surviving copy ${request.oldId}`);
      }
      assert.deepEqual(markRequests, [], "retiring the old mark dialog must not prepare a different file");
      assert.equal(bytes(alternative), "fixture different library copy");
      await desk.locator("#markSelected:enabled").click();
      await mark.locator("#markName").getByText(path.basename(alternative), { exact: true }).waitFor();
      await mark.evaluate((dialog) => dialog.close());
    } finally {
      desk.off("request", recordPrepare);
      await desk.unroute(jobsRoute, list);
    }
  }
  {
    const originalCode = "ZXT-913", reviewedCode = "ZXT-914", workId = 50;
    const incomingVideo = source(`${originalCode}.mp4`);
    const oldLibraryVideo = oldVideo(workId, reviewedCode, "", "fixture library before background marking");
    const before = fs.statSync(incomingVideo);
    const jobsRoute = "**/intake/jobs";
    let completed;
    const observeMark = (route) => route.fulfill({ json: { jobs: completed ? [completed] : [] } });
    await desk.route(jobsRoute, observeMark);
    try {
      await desk.locator("#filePicker").setInputFiles(incomingVideo);
      const row = desk.locator("#queue .queue-pick").filter({ hasText: path.basename(incomingVideo) });
      await row.click();
      const code = desk.locator("#code");
      await code.fill(reviewedCode);
      await desk.getByRole("button", { name: "重新匹配", exact: true }).click();
      await row.getByText(reviewedCode, { exact: true }).waitFor();
      const table = desk.locator("#compareTable");
      await table.getByText(path.basename(oldLibraryVideo), { exact: true }).waitFor();
      await desk.locator("#replace:enabled").waitFor();
      await desk.evaluate(() => window.dispatchEvent(new Event("blur")));

      const marking = await service.prepare({ action: "mark", code: reviewedCode, oldId: workId,
        oldSignature: signature(fs.statSync(oldLibraryVideo)), tags: { u: true } });
      service.run(marking.id);
      completed = await settle(marking);
      assert.equal(completed.state, "completed", completed.error);
      assert.equal(fs.existsSync(oldLibraryVideo), false);
      fs.writeFileSync(incomingVideo, "fixture incoming 2160p");
      const changedTime = new Date(before.mtimeMs + 5000);
      fs.utimesSync(incomingVideo, changedTime, changedTime);

      const freshLibraryRead = desk.waitForResponse((response) => response.url().endsWith("/intake/compare")
        && response.request().postDataJSON()?.path === incomingVideo && !response.request().postDataJSON()?.phase);
      await desk.evaluate(() => window.dispatchEvent(new Event("focus")));
      const refreshed = await (await freshLibraryRead).json();
      assert.equal(refreshed.source.size, before.size);
      assert.notDeepEqual(refreshed.source.signature, signature(before));
      assert.equal(refreshed.files[0].path, completed.target);
      await table.getByText(path.basename(completed.target), { exact: true }).waitFor();
      assert.equal(await code.inputValue(), reviewedCode);
      assert.equal(await desk.locator("#replace").isDisabled(), true, "a background library refresh must not authorize the replaced source");
      assert.equal(await desk.locator("#discard").isDisabled(), true);
      await desk.locator("#notice").getByText("源视频已改变，请从待核对列表重新选择此视频。", { exact: true }).waitFor();

      await row.click();
      await desk.waitForFunction((expected) => document.getElementById("code").value === expected
        && !document.getElementById("discard").disabled, originalCode);
      assert.equal(bytes(incomingVideo), "fixture incoming 2160p");
      await desk.getByRole("button", { name: `从待核对移除 ${path.basename(incomingVideo)}`, exact: true }).click();
    } finally {
      await desk.unroute(jobsRoute, observeMark);
    }
  }
  const autoImport = source("ABC-935.mp4");
  await desk.locator("#filePicker").setInputFiles(autoImport);
  await desk.locator("#queue").getByText("ABC-935.mp4", { exact: true }).click();
  await desk.locator("#compareTable").getByText("ABC-935.mp4", { exact: true }).waitFor();
  await desk.locator("#compareTable").getByRole("button", { name: "字幕", exact: true }).click();
  const subtitleDialog = desk.locator("#sourceSubtitles");
  await subtitleDialog.getByRole("button", { name: "一键下载字幕" }).click();
  await subtitleDialog.getByRole("button", { name: "查看字幕" }).click();
  await subtitleDialog.getByRole("button", { name: "下载并匹配" }).click();
  const pendingSubtitle = path.join(incoming, "ABC-935.zh-CN.srt");
  await desk.locator("#compareTable").getByText("ABC-935.zh-CN.srt", { exact: true }).waitFor({ state: "attached" });
  assert.equal(bytes(pendingSubtitle), fixtureChineseSubtitle);
  assert(!(await desk.locator("#tagC").isChecked()));
  await subtitleDialog.waitFor({ state: "hidden" });
  {
    const scanRoute = "**/intake/scan", removeRoute = "**/intake/subtitle-remove";
    const releaseScan = Promise.withResolvers(), releaseRemoval = Promise.withResolvers();
    const isRescan = (request) => request.url().endsWith("/intake/scan") && request.postDataJSON()?.path === autoImport;
    const isRemoval = (request) => request.url().endsWith("/intake/subtitle-remove") && request.postDataJSON()?.path === autoImport;
    const isRecheck = (request) => request.url().endsWith("/intake/compare") && request.postDataJSON()?.path === autoImport
      && request.postDataJSON().phase === "index";
    const waitOn = (matches, gate) => async (route) => {
      if (matches(route.request())) await gate.promise;
      return route.fallback();
    };
    const holdRescan = waitOn(isRescan, releaseScan), holdRemoval = waitOn(isRemoval, releaseRemoval);
    await desk.route(scanRoute, holdRescan);
    await desk.route(removeRoute, holdRemoval);
    const rechecks = [];
    const recordRechecks = (request) => { if (isRecheck(request)) rechecks.push(request); };
    desk.on("request", recordRechecks);
    try {
      const input = desk.locator(".side input[aria-label='视频或文件夹完整路径']");
      const rescan = desk.waitForRequest(isRescan);
      await input.fill(autoImport);
      await input.press("Enter");
      await rescan;
      await desk.locator("#compareTable").getByRole("button", { name: "移除外挂…", exact: true }).click();
      const started = desk.waitForRequest(isRemoval);
      await subtitleDialog.getByRole("button", { name: "移除外挂 ABC-935.zh-CN.srt" }).click();
      await started;
      releaseScan.resolve();
      await desk.locator("#notice").getByText("识别 1 项。", { exact: true }).waitFor();
      assert.equal(await subtitleDialog.isVisible(), true, "a completed rescan must not close an active subtitle write");
      assert.equal(await subtitleDialog.getByRole("button", { name: "关闭", exact: true }).isDisabled(), true);
      assert.equal(rechecks.length, 0, "the selected source must not be replaced during a subtitle write");

      const removal = desk.waitForResponse((response) => isRemoval(response.request()) && response.ok());
      releaseRemoval.resolve();
      const { backupPath } = await (await removal).json();
      await subtitleDialog.getByText(/已移除 ABC-935\.zh-CN\.srt/).waitFor();
      assert(!fs.existsSync(pendingSubtitle));
      assert.equal(bytes(backupPath), fixtureChineseSubtitle);
      assert.equal(rechecks.length, 0, "the removal receipt and controls should remain available until the drawer closes");

      const rechecked = desk.waitForRequest(isRecheck);
      await desk.locator("#sourceSubtitlePicker").setInputFiles(backupPath);
      await subtitleDialog.waitFor({ state: "hidden" });
      await rechecked;
      await desk.locator("#compareTable").getByText("ABC-935.zh-CN.srt", { exact: true }).waitFor();
      assert.equal(rechecks.length, 1, "closing the drawer applies its deferred comparison once");
    } finally {
      releaseScan.resolve();
      releaseRemoval.resolve();
      desk.off("request", recordRechecks);
      await desk.unroute(scanRoute, holdRescan);
      await desk.unroute(removeRoute, holdRemoval);
    }
  }
  assert.equal(bytes(pendingSubtitle), fixtureChineseSubtitle);
  await desk.locator("#tagLtx").check();
  await desk.getByRole("button", { name: "作为新番号入库" }).click();
  await desk.getByRole("dialog").getByText(/ABC-935 New Work.*-LTX\.mp4$/).waitFor();
  assert(fs.existsSync(autoImport));
  await desk.getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#notice").filter({ hasText: /新番号入库完成.*ABC-935/ }).waitFor();
  assert(!fs.existsSync(autoImport));
  assert(!fs.existsSync(pendingSubtitle));
  const indexedSubtitle = db.prepare(`SELECT f.file_path FROM local_files f JOIN works w ON w.id=f.work_id
    WHERE w.code_search='abc935' AND f.file_type='info' AND f.ext='.srt'`).get();
  assert.equal(path.basename(indexedSubtitle.file_path), "ABC-935 New Work-LTX.zh-CN.srt");
  assert.equal(bytes(indexedSubtitle.file_path), fixtureChineseSubtitle);

  {
    const originalCode = "ZXT-911", reviewedCode = "ZXT-912";
    const incomingVideo = source(`${originalCode}.mp4`);
    const sidecar = source(`${originalCode}.zh-CN.srt`, fixtureChineseSubtitle);
    const before = fs.statSync(incomingVideo);
    const removeRoute = "**/intake/subtitle-remove";
    const isRemoval = (request) => request.url().endsWith("/intake/subtitle-remove") && request.postDataJSON()?.path === incomingVideo;
    const isSourceRead = (request) => request.url().endsWith("/intake/compare")
      && request.postDataJSON()?.path === incomingVideo && request.postDataJSON().phase === "source";
    const replaceAfterRemoval = async (intercepted) => {
      if (!isRemoval(intercepted.request())) return intercepted.fallback();
      const response = await intercepted.fetch();
      if (response.ok()) {
        fs.writeFileSync(incomingVideo, "fixture incoming 2160p");
        const modified = new Date(before.mtimeMs + 5000);
        fs.utimesSync(incomingVideo, modified, modified);
      }
      return intercepted.fulfill({ response });
    };
    await desk.locator("#filePicker").setInputFiles(incomingVideo);
    const row = desk.locator("#queue .queue-pick").filter({ hasText: path.basename(incomingVideo) });
    await row.click();
    const code = desk.locator("#code");
    await code.fill(reviewedCode);
    await desk.getByRole("button", { name: "重新匹配", exact: true }).click();
    await row.getByText(reviewedCode, { exact: true }).waitFor();
    await desk.locator("#compareTable").getByText(path.basename(sidecar), { exact: true }).waitFor();
    await desk.route(removeRoute, replaceAfterRemoval);
    try {
      await desk.locator("#compareTable").getByRole("button", { name: "移除外挂…", exact: true }).click();
      const removed = desk.waitForResponse((response) => isRemoval(response.request()) && response.ok());
      const refreshed = desk.waitForResponse((response) => isSourceRead(response.request()) && response.ok());
      await subtitleDialog.getByRole("button", { name: `移除外挂 ${path.basename(sidecar)}`, exact: true }).click();
      const { backupPath } = await (await removed).json();
      assert.equal(bytes(backupPath), fixtureChineseSubtitle);
      assert.equal(fs.existsSync(sidecar), false);
      const updated = (await (await refreshed).json()).source;
      assert.equal(updated.size, before.size);
      assert.notDeepEqual(updated.signature, signature(before));
      await desk.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await code.inputValue(), reviewedCode);
      assert.equal(await desk.locator("#discard").isDisabled(), true, "the replaced source must not become actionable under the old review");
      assert.equal(await subtitleDialog.isVisible(), false);
      const notice = desk.locator("#notice");
      await notice.getByText("源视频已改变，请从待核对列表重新选择此视频。").waitFor();
      assert.ok((await notice.textContent()).includes(backupPath), "the removal backup stays visible after retiring a changed source");

      await row.click();
      await desk.waitForFunction((expected) => document.getElementById("code").value === expected
        && !document.getElementById("discard").disabled, originalCode);
      assert.equal(bytes(incomingVideo), "fixture incoming 2160p");
      await desk.getByRole("button", { name: `从待核对移除 ${path.basename(incomingVideo)}`, exact: true }).click();
    } finally {
      await desk.unroute(removeRoute, replaceAfterRemoval);
    }
  }

  {
    const code = "ZXQ-908", selectedVideo = source(`${code}.mp4`), otherVideo = source(`${code}-alt.mp4`, "fixture alternate 2160p");
    const selectedSidecar = source(`${code}.zh-CN.srt`, fixtureChineseSubtitle);
    const { actors: targets } = await service.metadata({ path: otherVideo, code });
    const target = targets[0];
    assert(target);
    const job = await service.prepare({ action: "new", path: otherVideo, code, actorFolder: target.folder, actorName: target.name });
    const observed = { ...job, state: "working", active: true };
    const jobsRoute = "**/intake/jobs", removeRoute = "**/intake/subtitle-remove";
    const releaseRemoval = Promise.withResolvers();
    const isRemoval = (request) => request.url().endsWith("/intake/subtitle-remove") && request.postDataJSON()?.path === selectedVideo;
    const isRecheck = (request) => request.url().endsWith("/intake/compare") && request.postDataJSON()?.path === selectedVideo
      && request.postDataJSON().phase === "index";
    const observeJob = (route) => route.fulfill({ json: { jobs: [observed] } });
    const holdRemoval = async (route) => {
      if (isRemoval(route.request())) await releaseRemoval.promise;
      return route.fallback();
    };
    await desk.locator("#filePicker").setInputFiles(selectedVideo);
    await desk.locator("#queue").getByText(path.basename(selectedVideo), { exact: true }).click();
    await desk.locator("#compareTable").getByText(path.basename(selectedSidecar), { exact: true }).waitFor();
    await desk.route(jobsRoute, observeJob);
    await desk.route(removeRoute, holdRemoval);
    const rechecks = [];
    const recordRechecks = (request) => { if (isRecheck(request)) rechecks.push(request); };
    desk.on("request", recordRechecks);
    try {
      await desk.locator(".open-history:visible").click();
      await desk.locator("#history").getByRole("button", { name: "关闭", exact: true }).click();
      await desk.locator("#compareTable").getByRole("button", { name: "移除外挂…", exact: true }).click();
      const started = desk.waitForRequest(isRemoval);
      await subtitleDialog.getByRole("button", { name: `移除外挂 ${path.basename(selectedSidecar)}`, exact: true }).click();
      await started;
      service.run(job.id);
      const completed = await settle(job);
      assert.equal(completed.state, "completed");
      Object.assign(observed, completed);
      await desk.locator("#notice").getByText(/新番号入库完成.*ZXQ-908/).waitFor();
      assert.equal(await subtitleDialog.isVisible(), true, "a second source's completed intake must not interrupt this subtitle write");
      assert.equal(rechecks.length, 0);

      const removed = desk.waitForResponse((response) => isRemoval(response.request()) && response.ok());
      releaseRemoval.resolve();
      const { backupPath } = await (await removed).json();
      await subtitleDialog.getByText(/已移除 ZXQ-908\.zh-CN\.srt/).waitFor();
      assert.equal(bytes(backupPath), fixtureChineseSubtitle);
      assert(!fs.existsSync(selectedSidecar));
      assert.equal(rechecks.length, 0, "the drawer should retain its receipt until the user closes it");

      const rechecked = desk.waitForRequest(isRecheck);
      await subtitleDialog.getByRole("button", { name: "关闭", exact: true }).click();
      await rechecked;
      await desk.locator("#compareTable").getByText(path.basename(completed.target), { exact: true }).waitFor();
      assert.equal(rechecks.length, 1);
      assert(fs.existsSync(selectedVideo) && !fs.existsSync(otherVideo));
    } finally {
      releaseRemoval.resolve();
      desk.off("request", recordRechecks);
      await desk.unroute(jobsRoute, observeJob);
      await desk.unroute(removeRoute, holdRemoval);
    }
  }

  {
    const code = "ZXQ-909", selectedVideo = source(`${code}.mp4`), otherVideo = source(`${code}-alt.mp4`, "fixture alternate 2160p");
    const jobsRoute = "**/intake/jobs";
    let visibleJobs = [];
    const listJobs = (route) => route.fulfill({ json: { jobs: visibleJobs } });
    const comparisonReads = [];
    const recordComparison = (request) => {
      if (request.url().endsWith("/intake/compare") && request.postDataJSON()?.path === selectedVideo) comparisonReads.push(request.postDataJSON().phase);
    };
    await desk.route(jobsRoute, listJobs);
    try {
      await desk.locator("#filePicker").setInputFiles(selectedVideo);
      await desk.locator("#queue").getByText(path.basename(selectedVideo), { exact: true }).click();
      await desk.locator("#manageSourceSubtitles:enabled").waitFor();
      const addNew = desk.getByRole("button", { name: "作为新番号入库" });
      assert.equal(await addNew.isEnabled(), true);
      await desk.locator(".open-history:visible").click();
      await desk.locator("#history").getByRole("button", { name: "关闭", exact: true }).click();
      desk.on("request", recordComparison);
      await desk.evaluate(() => window.dispatchEvent(new Event("blur")));

      const { actors: [target] } = await service.metadata({ path: otherVideo, code });
      assert(target);
      const job = await service.prepare({ action: "new", path: otherVideo, code, actorFolder: target.folder, actorName: target.name });
      service.run(job.id);
      const completed = await settle(job);
      assert.equal(completed.state, "completed");
      visibleJobs = [completed];

      const returned = desk.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await desk.evaluate(() => window.dispatchEvent(new Event("focus")));
      assert.deepEqual((await (await returned).json()).jobs.map(({ id, state }) => [id, state]), [[job.id, "completed"]]);
      await desk.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(comparisonReads.filter((phase) => phase === "index").length, 1,
        "the first observation of a completed same-code job must refresh the selected source from the library");
      await desk.locator("#compareTable").getByText(path.basename(completed.target), { exact: true }).waitFor();
      assert.equal(await addNew.isVisible(), false);
      assert(fs.existsSync(selectedVideo) && !fs.existsSync(otherVideo));

      const returnedAgain = desk.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await desk.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
      await (await returnedAgain).finished();
      await desk.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(comparisonReads.filter((phase) => phase === "index").length, 1, "the same completed job must not reload each time the user returns");
    } finally {
      desk.off("request", recordComparison);
      await desk.unroute(jobsRoute, listJobs);
    }
  }

  const directIncoming = source(restoredName);
  const directSidecar = path.join(incoming, "ABC-943_restored.zh-CN.srt");
  await desk.locator("#filePicker").setInputFiles(directIncoming);
  await desk.locator("#queue").getByText(restoredName, { exact: true }).click();
  await desk.locator("#compareTable").getByText("ABC-943_restored.zh-CN.srt", { exact: true }).waitFor();
  assert.deepEqual(subtitleRequests, [directSubtitle, directSubtitle]);
  assert.equal(bytes(directSidecar), fixtureChineseSubtitle);
  assert(await desk.locator(".compare-head").getByRole("button", { name: "丢弃源视频" }).isVisible());
  await desk.locator("#tagLtx").check();
  await desk.getByRole("button", { name: "作为新番号入库" }).click();
  await desk.getByRole("dialog").getByText(/ABC-943 New Work-LTX\.mp4$/).waitFor();
  await desk.getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#notice").filter({ hasText: /新番号入库完成.*ABC-943/ }).waitFor();
  assert(!fs.existsSync(directIncoming) && !fs.existsSync(directSidecar));
  const directIndexed = db.prepare(`SELECT f.file_path FROM local_files f JOIN works w ON w.id=f.work_id
    WHERE w.code_search='abc943' AND f.file_type='info' AND f.ext='.srt'`).get();
  assert.equal(path.basename(directIndexed.file_path), "ABC-943 New Work-LTX.zh-CN.srt");
  assert.equal(bytes(directIndexed.file_path), fixtureChineseSubtitle);

  const wrongIncoming = source("ABC-944.mp4");
  const wrongSubtitle = await fetch(`${address}/api/fanhao/file-workflows/intake/subtitle-download-direct`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: wrongIncoming, code: "ABC-944", url: directSubtitle })
  });
  assert.equal(wrongSubtitle.status, 422);
  assert.match((await wrongSubtitle.json()).error, /字幕文件名中的番号与所选视频不一致/);
  assert.deepEqual(subtitleRequests, [directSubtitle, directSubtitle, mismatchedSubtitle]);
  assert(!fs.existsSync(path.join(incoming, "ABC-944.zh-CN.srt")));
  const otherVersion = source("ABC-943-other.mp4", "different byte size");
  const otherSubtitle = await service["subtitle-download-direct"]({ path: otherVersion, code: "ABC-943", automatic: true });
  assert.equal(bytes(otherSubtitle.path), fixtureChineseSubtitle);

  const libraryVideo = directIndexed.file_path.replace(/\.zh-CN\.srt$/, ".mp4");
  const searchesBeforeLibraryDrop = intakeSearches;
  const foundLibrary = await service.scan({ files: [descriptor(libraryVideo)], subtitleMode: true });
  assert.deepEqual(foundLibrary.items.map((item) => [item.path, item.library]), [[libraryVideo, true]]);
  assert.equal(intakeSearches, searchesBeforeLibraryDrop, "a verified library match must skip the disk search");
  const mixedDrop = await service.scan({ files: [descriptor(libraryVideo), descriptor(otherVersion)], subtitleMode: true });
  assert.deepEqual(mixedDrop.items.map(({ path }) => path), [libraryVideo, otherVersion]);
  assert.equal(intakeSearches, searchesBeforeLibraryDrop + 1, "an unindexed file must still be found by the disk search");
  assert.deepEqual((await service.scan({ files: [descriptor(libraryVideo)] })).items, []);
  const libraryInput = { path: libraryVideo, code: "ABC-943", subtitleMode: true };
  const before = await service["subtitle-source"](libraryInput);
  assert.deepEqual(before.source.subtitles, [path.basename(directIndexed.file_path)]);
  const removedSubtitle = await service["subtitle-remove"]({ ...libraryInput, name: before.source.subtitles[0] });
  assert.equal(bytes(removedSubtitle.backupPath), fixtureChineseSubtitle);
  assert(!fs.existsSync(directIndexed.file_path));
  const restoredSubtitle = await service["subtitle-download-direct"]({ ...libraryInput, automatic: true });
  assert.equal(bytes(restoredSubtitle.path), fixtureChineseSubtitle);
  assert.equal(db.prepare("SELECT file_type FROM local_files WHERE file_path=?").get(restoredSubtitle.path).file_type, "info");

  const { nextId: staleWorkId } = db.prepare(`SELECT max(id) + 1 AS nextId FROM (
    SELECT max(id) AS id FROM works UNION ALL SELECT max(id) FROM local_works UNION ALL SELECT max(id) FROM local_files
  )`).get();
  const staleVideo = oldVideo(staleWorkId, "ZXQ-901", "", "fixture old video", actor, "[A].");
  const newVideo = write(path.join(path.dirname(staleVideo), "[A].ZXQ-901 新版-LTX.mp4"), "fixture new LTX video");
  fs.unlinkSync(staleVideo);
  const staleSelection = { path: staleVideo, subtitleMode: true, locateReplacement: true };
  const newSelection = { path: newVideo, subtitleMode: true };
  const newDrop = { files: [descriptor(newVideo)], subtitleMode: true };
  for (const input of [staleSelection, newSelection, newDrop]) {
    const result = await service.scan(input);
    assert.deepEqual(result.unmatched, []);
    assert.deepEqual(result.items.map(({ path, code, library, indexed }) => [path, code, library, indexed]),
      [[newVideo, "ZXQ-901", true, false]]);
  }
  const wrongSize = await service.scan({ ...newDrop, files: [{ ...newDrop.files[0], size: 1 }] });
  assert.deepEqual(wrongSize.items, []);
  assert.deepEqual(wrongSize.unmatched[0].candidates, []);
  assert.deepEqual((await service.scan({ files: newDrop.files })).items, []);
  assert.equal((await service["subtitle-source"](newSelection)).source.path, newVideo);
  await service.open(newSelection);
  assert.equal(openCalls.at(-1), newVideo);
  const localSubtitle = await service["subtitle-import"]({ ...newSelection, name: "ZXQ-901.zh-CN.srt",
    contentBase64: Buffer.from(fixtureChineseSubtitle).toString("base64") });
  assert.equal(bytes(localSubtitle.path), fixtureChineseSubtitle);
  const importedAss = await service["subtitle-import"]({ ...newSelection, name: "ZXQ-901-2.en.ass",
    contentBase64: Buffer.from(fixtureAss).toString("base64") });
  assert.equal(importedAss.name, "[A].ZXQ-901 新版-LTX.en.ass");
  assert.equal(bytes(importedAss.path), fixtureAss);
  assert.deepEqual(db.prepare("SELECT file_path FROM local_files WHERE local_work_id=?").all(staleWorkId).map(({ file_path }) => file_path), [staleVideo]);
  const secondVideo = write(path.join(path.dirname(staleVideo), "ZXQ-901 另一版-LTX.mp4"), "another fixture video");
  assert.match((await service.scan(staleSelection)).items[0].error, /请拖入要处理的视频/);
  assert.equal((await service.scan(newDrop)).items[0].path, newVideo);
  fs.unlinkSync(secondVideo);
  const unregistered = write(path.join(actor, "Unregistered", path.basename(newVideo)), "unregistered fixture video");
  const explicitSource = { ...newSelection, path: unregistered };
  assert.deepEqual((await service.scan(explicitSource)).items.map(({ path, code, indexed }) => [path, code, indexed]),
    [[unregistered, "ZXQ-901", false]]);
  assert.equal((await service["subtitle-source"](explicitSource)).source.path, unregistered);
  await service.open(explicitSource);
  assert.equal(openCalls.at(-1), unregistered);
  const explicitImport = { ...explicitSource, name: "ZXQ-901.zh-CN.srt", contentBase64: Buffer.from(fixtureChineseSubtitle).toString("base64") };
  const indexedSidecar = unregistered.replace(/\.mp4$/, ".zh-CN.srt");
  db.prepare("INSERT INTO local_files(work_id,local_work_id,file_id,file_type,file_path,name) VALUES(?,?,'stale-explicit-sidecar','info',?,?)")
    .run(staleWorkId, staleWorkId, indexedSidecar, path.basename(indexedSidecar));
  try {
    await assert.rejects(service["subtitle-import"](explicitImport), /已被馆藏索引引用/);
    assert(!fs.existsSync(indexedSidecar));
  } finally {
    db.prepare("DELETE FROM local_files WHERE file_id='stale-explicit-sidecar'").run();
  }
  const explicitSubtitle = await service["subtitle-import"](explicitImport);
  assert.equal(bytes(explicitSubtitle.path), fixtureChineseSubtitle);
  assert.equal(db.prepare("SELECT 1 FROM local_files WHERE file_path=?").get(explicitSubtitle.path), undefined);
  const explicitRemoved = await service["subtitle-remove"]({ ...explicitSource, name: explicitSubtitle.name });
  assert.equal(bytes(explicitRemoved.backupPath), fixtureChineseSubtitle);
  assert(!fs.existsSync(explicitSubtitle.path));
  const staleComparisonSource = source("ZXQ-901.mp4");
  const staleComparison = await service.compare({ path: staleComparisonSource, phase: "library" });
  assert.equal(staleComparison.files[0].available, false);
  assert.equal(staleComparison.files[0].missing, true);
  const survivingVersion = oldVideo(staleWorkId + 1, "ZXQ-901", "-4K", "fixture library 2160p", path.join(archive, "Fixture Person"));
  await desk.locator("#filePicker").setInputFiles(staleComparisonSource);
  await desk.locator("#queue").getByText(path.basename(staleComparisonSource), { exact: true }).click();
  await desk.locator("#versions").getByText("已跳过 1 条原路径缺失的馆藏记录。", { exact: true }).waitFor();
  assert.equal(await desk.locator("#versions input").count(), 0);
  assert.equal(await desk.locator("#compareTable").getByText(path.basename(survivingVersion), { exact: true }).count(), 1);
  assert(await desk.getByRole("button", { name: "替换所选馆藏" }).isEnabled());
  const unrelated = write(path.join(path.dirname(staleVideo), "ZXQ-901.txt"), "fixture text");
  await assert.rejects(service.open({ ...newSelection, path: unrelated }), /视频文件/);

  const copyTarget = oldVideo(staleWorkId + 2, "ZXQ-902", "-4K", "fixture library 2160p");
  const copyVideo = source("ZXQ-902-LTX.mp4");
  const copySidecar = path.join(incoming, "ZXQ-902-LTX.zh-CN.srt");
  const targetSidecar = copyTarget.replace(/\.mp4$/, ".zh-CN.srt");
  const copyView = await service.compare({ path: copyVideo });
  const copyInput = { path: copyVideo, code: "ZXQ-902", name: path.basename(copySidecar),
    sourceSignature: copyView.source.signature, oldId: copyView.files[0].id, oldSignature: copyView.files[0].signature };
  await assert.rejects(service["subtitle-copy"]({ ...copyInput, oldSignature: [] }), /视频已改变/);
  await assert.rejects(service["subtitle-copy"]({ ...copyInput, name: "../" + copyInput.name }), /唯一的源字幕/);
  assert(!fs.existsSync(targetSidecar));
  const drawerStatus = subtitleDialog.locator("#sourceSubtitleStatus");
  async function refreshOpenLibrarySubtitleDrawer(id, changeVideo) {
    const jobsRoute = "**/intake/jobs", mark = { id, action: "mark", code: copyInput.code, source: copyVideo, target: copyTarget };
    let markCompleted = false;
    const observedMark = (route) => route.fulfill({ json: { jobs: [{ ...mark, state: markCompleted ? "completed" : "working", active: !markCompleted }] } });
    await desk.route(jobsRoute, observedMark);
    try {
      await desk.locator(".open-history:visible").click();
      await desk.locator("#history").getByRole("button", { name: "关闭", exact: true }).click();
      const libraryDrawerButton = desk.locator("#manageLibrarySubtitles");
      const originalButton = await libraryDrawerButton.elementHandle();
      await libraryDrawerButton.click();
      await subtitleDialog.getByRole("heading", { name: "ZXQ-902 · 馆藏字幕" }).waitFor();
      const refresh = desk.waitForResponse((response) => response.url().endsWith("/intake/compare")
        && response.request().postDataJSON().path === copyVideo && !response.request().postDataJSON().phase);
      changeVideo?.();
      markCompleted = true;
      const fresh = await (await refresh).json();
      await desk.waitForFunction((button) => !button.isConnected, originalButton);
      return fresh.files.find((file) => file.id === copyInput.oldId);
    } finally {
      await desk.unroute(jobsRoute, observedMark);
    }
  }
  const automaticRoute = "**/intake/subtitle-download-direct", compareRoute = "**/intake/compare";
  const sourceSubtitleWrite = Promise.withResolvers(), beforeSubtitleComparison = Promise.withResolvers(), releaseMarkComparison = Promise.withResolvers();
  const sourceOnlyAutomaticSubtitle = async (route) => {
    const request = route.request().postDataJSON();
    return request?.automatic && request.path === copyVideo
      ? route.fulfill({ json: await sourceSubtitleWrite.promise }) : route.fallback();
  };
  const holdMarkComparison = async (route) => {
    const request = route.request().postDataJSON();
    if (request?.path !== copyVideo || request.phase) return route.fallback();
    const response = await route.fetch();
    beforeSubtitleComparison.resolve(await response.json());
    await releaseMarkComparison.promise;
    return route.fulfill({ response });
  };
  const copySubtitleButton = subtitleDialog.getByRole("button", { name: `从待迁移复制 ${copyInput.name}` });
  let unchanged;
  await desk.route(automaticRoute, sourceOnlyAutomaticSubtitle);
  await desk.route(compareRoute, holdMarkComparison);
  try {
    await desk.locator("#filePicker").setInputFiles(copyVideo);
    await desk.locator("#queue").getByText(path.basename(copyVideo), { exact: true }).click();
    await desk.locator("#manageSourceSubtitles:enabled").waitFor();
    const refreshed = refreshOpenLibrarySubtitleDrawer("fixture-library-mark-refresh");
    const previous = await Promise.race([beforeSubtitleComparison.promise,
      refreshed.then(() => assert.fail("the mark refresh must wait for the captured comparison"))]);
    assert.deepEqual(previous.source.subtitles, [], "the old comparison must be captured before the subtitle write");
    const saved = await service["subtitle-import"]({ path: copyVideo, code: copyInput.code, name: copyInput.name,
      contentBase64: Buffer.from(fixtureChineseSubtitle).toString("base64") });
    assert.equal(saved.path, copySidecar);
    sourceSubtitleWrite.resolve({ ...saved, signature: signature(fs.statSync(copySidecar)) });
    await copySubtitleButton.waitFor({ timeout: 5000 });
    releaseMarkComparison.resolve();
    unchanged = await refreshed;
    assert.equal(await copySubtitleButton.isVisible(), true, "a stale comparison must not erase the source subtitle saved during the refresh");
  } finally {
    sourceSubtitleWrite.resolve({ available: false });
    releaseMarkComparison.resolve();
    await desk.unroute(automaticRoute, sourceOnlyAutomaticSubtitle);
    await desk.unroute(compareRoute, holdMarkComparison);
  }
  assert.deepEqual(unchanged.signature, copyInput.oldSignature);
  assert.equal(await drawerStatus.textContent(), "字幕将保存到所选馆藏视频旁。",
    "the library drawer must not show the incoming source's automatic subtitle receipt");
  assert.equal(await subtitleDialog.locator("#sourceSubtitleAttachments").isVisible(), false);
  const subtitleCopyRequest = desk.waitForRequest((request) => request.url().endsWith("/intake/subtitle-copy"), { timeout: 3000 });
  await copySubtitleButton.click();
  assert.deepEqual((await subtitleCopyRequest).postDataJSON(), copyInput);
  await subtitleDialog.getByText(path.basename(targetSidecar), { exact: true }).waitFor();
  await desk.locator("#compareTable").getByText(path.basename(targetSidecar), { exact: true }).waitFor();
  assert.equal(bytes(targetSidecar), bytes(copySidecar));
  assert(fs.existsSync(copyVideo) && fs.existsSync(copyTarget));
  assert.equal(db.prepare("SELECT file_type FROM local_files WHERE file_path=?").get(targetSidecar).file_type, "info");
  assert.equal((await service["subtitle-copy"](copyInput)).created, false);
  write(copySidecar, fixtureChineseSubtitle.replace("你好", "大家好"));
  await assert.rejects(service["subtitle-copy"](copyInput), /内容不同/);
  assert.equal(bytes(targetSidecar), fixtureChineseSubtitle);
  const [removedLibrarySubtitle] = await Promise.all([
    desk.waitForResponse((response) => response.url().endsWith("/intake/subtitle-remove") && response.ok()),
    subtitleDialog.getByRole("button", { name: `移除外挂 ${path.basename(targetSidecar)}` }).click()
  ]);
  const libraryRemoval = await removedLibrarySubtitle.json();
  await subtitleDialog.getByRole("status").filter({ hasText: "已移除" }).waitFor();
  assert.equal(bytes(libraryRemoval.backupPath), fixtureChineseSubtitle);
  assert(!fs.existsSync(targetSidecar) && fs.existsSync(copySidecar) && fs.existsSync(copyTarget));
  assert(!db.prepare("SELECT 1 FROM local_files WHERE file_path=?").get(targetSidecar));
  assert.equal(await desk.locator("#compareTable").getByText(path.basename(targetSidecar), { exact: true }).count(), 0);
  await subtitleDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await desk.locator("#manageSourceSubtitles").click();
  assert.equal(await drawerStatus.textContent(), `已自动保存到视频旁 · ${path.basename(copySidecar)}`);
  await subtitleDialog.getByRole("button", { name: "关闭", exact: true }).click();
  const changed = await refreshOpenLibrarySubtitleDrawer("fixture-library-mark-replaced", () => fs.appendFileSync(copyTarget, "\nchanged fixture"));
  assert.equal(changed.path, unchanged.path);
  assert.notDeepEqual(changed.signature, unchanged.signature);
  assert.equal(await subtitleDialog.isVisible(), false, "a drawer for the previous video signature must retire");
  assert.match(await desk.locator("#notice").textContent(), /所选馆藏视频已变化/);
  const discardWithCopy = await service.prepare({ action: "discard", path: copyVideo });
  write(copySidecar, fixtureChineseSubtitle + "\n");
  service.run(discardWithCopy.id);
  assert.equal((await settle(discardWithCopy)).state, "blocked");
  assert(fs.existsSync(copyVideo) && fs.existsSync(copySidecar));

  const subtitlesUrl = `${address}/fanhao/file-workflows/intake?mode=subtitle`;
  async function openSubtitleWorkbench() {
    const page = await subtitleWindowContext.newPage();
    await page.goto(subtitlesUrl);
    return page;
  }
  const catalogWork = { id: "subtitle-fixture", title: "ABC-943 Fixture", personId: "fixture-person", personName: "Fixture Person", videoCount: 2, localMarkers: ["A"],
    cachedCover: { coverUrl: "/app-icon.svg" }, traits: { flags: { ltx: true, quality4k: true, subtitled: true } } };
  const staleCard = { ...catalogWork, id: "stale-fixture", title: "ZXQ-901 Fixture", videoCount: 1 };
  const completedWorks = Array.from({ length: 36 }, (_, index) => ({ id: `completed-${index}`, title: `ABC-943 已完成 ${index}`, personId: "another-person",
    videoCount: 1, traits: { flags: index % 2 ? { hasChineseSidecar: true } : { embeddedChinese: true } } }));
  const vrWorks = [
    { ...catalogWork, id: "vr-path", title: "ABC-943 Path", relativePath: "V:\\Fixture" },
    { ...catalogWork, id: "vr-title", title: "ABC-943 [VR]" },
    { ...catalogWork, id: "vr-tag", title: "ABC-943 Tag", traits: { ...catalogWork.traits, tags: ["VR"] } }
  ];
  const catalogQueries = [];
  const peopleCountReads = [];
  const projectedPeopleQuery = "ＰＲＪ＿１２３", legacyPeopleQuery = "PRJ-123", stalePeopleQuery = "Stale People Fixture";
  const projectedWorks = Array.from({ length: 10000 }, (_, index) => ({
    ...catalogWork, id: "projected-" + index, title: index === 1 ? "No scoped term" : "PRJ-123 Fixture " + index,
    personId: index % 2 ? "another-person" : "fixture-person", videoCount: index === 2 ? 0 : 1
  }));
  let stalePeopleGate;
  async function fulfillPeopleCounts(route, params, works) {
    const offset = Number(params.get("offset")), limit = Number(params.get("limit"));
    const query = params.get("q"), personQuery = params.get("personQuery");
    const legacy = query === legacyPeopleQuery;
    const end = offset + (legacy ? Math.min(1000, limit) : limit);
    const page = works.slice(offset, end);
    const matchesPerson = createPersonWorkMatcher(personQuery);
    const payload = legacy ? { works: page, total: works.length } : {
      rows: page.filter((work) => work.videoCount > 0).map((work) => [work.id, matchesPerson(work) ? work.personId : "",
        (work.traits?.flags?.embeddedChinese ? peopleCountEmbeddedChinese : 0)
        | (work.traits?.flags?.hasChineseSidecar ? peopleCountChineseSidecar : 0)
        | (isVrWork(work) ? peopleCountVr : 0)]),
      nextOffset: end < works.length ? end : null
    };
    const body = JSON.stringify(payload);
    peopleCountReads.push({ query, personQuery, limit, offset, projection: params.get("projection"), bytes: Buffer.byteLength(body) });
    if (query === stalePeopleQuery && stalePeopleGate) {
      const { arrived, release, done } = stalePeopleGate;
      arrived.resolve();
      await release.promise;
      try { await route.fulfill({ body, contentType: "application/json" }); }
      catch { /* The later search aborts this projected count request. */ }
      finally { done.resolve(); }
      return;
    }
    await route.fulfill({ body, contentType: "application/json" });
  }
  const discardCard = { ...catalogWork, id: discardWorkId, title: "ABC-987 Fixture" };
  const sequenceWorks = [
    ...Array.from({ length: 18 }, (_, index) => ({ ...catalogWork, id: `sequence-${index}`, title: `Sequence ${index}`, videoCount: 1 })),
    completedWorks[0],
    { ...catalogWork, id: "sequence-multiple", title: "Sequence Multiple" },
    { ...catalogWork, id: "sequence-final", title: "Sequence Final", videoCount: 1 }
  ];
  let resumeWorks = Array.from({ length: 125 }, (_, index) => ({
    ...catalogWork, id: `resume-${index}`, title: `Resume Fixture ${index}`, videoCount: 1
  }));
  let resumeGate = null;
  let sequencePageAttempts = 0;
  await subtitleWindowContext.route("**/app-icon.svg", (route) => route.fulfill({ path: path.resolve("public/app-icon.svg"), contentType: "image/svg+xml" }));
  await subtitleWindowContext.route("**/api/library", (route) => route.fulfill({ json: { totals: { works: 37 }, people: [
    { id: "fixture-person", name: "Fixture Person", workCount: 37, avatarUrl: "/app-icon.svg", actorProfile: { displayName: "  ", aliases: ["Alias One"] } },
    { id: "another-person", name: "Another Person", workCount: 1 },
    { id: "western-person", name: "Western Fixture Person", workCount: 3, isWestern: true }
  ] } }));
  let personQuery, personReads = 0;
  await subtitleWindowContext.route("**/api/people/western-person?*", (route) => route.fulfill({ status: 404, json: { error: "人物不存在" } }));
  await subtitleWindowContext.route("**/api/people/fixture-person?*", (route) => {
    personQuery = new URL(route.request().url()).searchParams;
    personReads++;
    const works = [catalogWork, ...vrWorks, discardCard, { ...catalogWork, id: "different-title", title: "Unrelated title" }];
    return route.fulfill({ json: { works, total: works.length } });
  });
  let workListQuery;
  await subtitleWindowContext.route("**/api/works?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("projection") === "people-counts") return fulfillPeopleCounts(route, params, [catalogWork]);
    workListQuery = params;
    return route.fulfill({ json: { works: [catalogWork], total: 1 } });
  });
  await subtitleWindowContext.route("**/api/fanhao/search?*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const offset = Number(query.get("offset")), limit = Number(query.get("limit"));
    const term = query.get("q"), sequence = term === "Sequence";
    const matches = term === projectedPeopleQuery ? projectedWorks : term === legacyPeopleQuery ? projectedWorks.slice(0, 1002)
      : term === stalePeopleQuery ? [catalogWork] : term === "ZXQ-901" ? [staleCard]
      : sequence ? sequenceWorks : term === "Resume Fixture" ? resumeWorks : term?.endsWith("ABC-987") ? [discardCard] : /ABC-943$/.test(term)
      ? (query.get("filter").includes("localMarkedA") ? [catalogWork, ...vrWorks] : [catalogWork, ...completedWorks]) : [];
    if (query.get("projection") === "people-counts" || (term === legacyPeopleQuery && limit === 1000)) {
      return fulfillPeopleCounts(route, query, matches);
    }
    if (term !== "ZXQ-901") catalogQueries.push(Object.fromEntries(query));
    if (sequence && offset === 18 && ++sequencePageAttempts === 1) return route.fulfill({ status: 503 });
    if (resumeGate && term === "Resume Fixture" && limit === 109) {
      const { release, done } = resumeGate;
      resumeGate = null;
      await release.promise;
      try { await route.fulfill({ json: { works: matches.slice(offset, offset + limit), total: matches.length } }); }
      catch { /* A newer search may have canceled the response. */ }
      finally { done.resolve(); }
      return;
    }
    await route.fulfill({ json: { works: matches.slice(offset, offset + limit), total: matches.length } });
  });
  await subtitleWindowContext.route(/\/api\/works\/sequence-(17|multiple|final)$/, (route) => {
    const id = route.request().url().split("/").at(-1);
    const files = id === "sequence-multiple" ? [firstOld, libraryVideo] : [id === "sequence-final" ? retainedVideo : libraryVideo];
    return route.fulfill({ json: { work: { videos: files.map((file, index) => ({ id: `part-${index + 1}`,
      name: path.basename(file), sourcePath: file })) } } });
  });
  await subtitleWindowContext.route(/\/api\/works\/resume-(108|109|110)$/, (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    const file = { "resume-108": firstOld, "resume-109": libraryVideo, "resume-110": retainedVideo }[id];
    return route.fulfill({ json: { work: { id, videos: [{ id: "part-1", name: path.basename(file), sourcePath: file }] } } });
  });
  await subtitleWindowContext.route("**/api/works/subtitle-fixture", (route) => route.fulfill({ json: { work: { videos: [
    { id: "part-1", name: path.basename(firstOld), sourcePath: firstOld }, { id: "part-2", name: path.basename(libraryVideo), sourcePath: libraryVideo }
  ] } } }));
  await subtitleWindowContext.route("**/api/works/stale-fixture", (route) => route.fulfill({ json: { work: { videos: [
    { id: "stale-id", name: path.basename(staleVideo), sourcePath: staleVideo }
  ] } } }));
  await subtitleWindowContext.route(`**/api/works/${discardWorkId}`, (route) => route.fulfill({ json: { work: {
    videos: resolveIntakeWork(discardWorkId).videos.map((video) => ({ ...video, sourcePath: video.path }))
  } } }));
  await subtitleWindowContext.route("**/player.html?*", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Fixture preview</title>" }));
  await subtitleWindowContext.route("**/intake/subtitle-download-direct", (route) => route.fulfill({ json: { name: path.basename(restoredSubtitle.path) } }));
  const importWindow = await openSubtitleWorkbench();
  const scanStarted = Promise.withResolvers(), releaseScan = Promise.withResolvers();
  try {
    await importWindow.route("**/intake/subtitle-download-direct", (route) => route.fulfill({ json: { available: false, reason: "no-direct-link" } }));
    await importWindow.route("**/intake/scan", async (route) => {
      if (route.request().postDataJSON().files?.[0]?.name === path.basename(retainedVideo)) {
        scanStarted.resolve();
        await releaseScan.promise;
      }
      await route.continue();
    });
    const picker = importWindow.locator("#filePicker");
    const title = importWindow.locator("#subtitlePane h2");
    await picker.setInputFiles(libraryVideo);
    await title.filter({ hasText: path.basename(libraryVideo) }).waitFor();
    await picker.setInputFiles(firstOld);
    await title.filter({ hasText: path.basename(firstOld) }).waitFor();
    await picker.setInputFiles(libraryVideo);
    await title.filter({ hasText: path.basename(libraryVideo) }).waitFor();
    assert.equal(await importWindow.locator("#queueCount").textContent(), "2", "importing a queued video must select its existing row");
    await picker.setInputFiles(retainedVideo);
    await scanStarted.promise;
    await importWindow.getByRole("button", { name: "关闭字幕浮窗", exact: true }).click();
    releaseScan.resolve();
    await importWindow.waitForFunction(() => document.querySelector("#queueCount").textContent === "3");
    assert(await importWindow.locator("#reviewPane").isHidden(), "a pending import must respect an explicit drawer close");
    const withoutCode = write(path.join(path.dirname(unregistered), "fixture without a code.mp4"), "fixture video");
    await importWindow.locator("#libraryLocalFiles > summary").click();
    const pathInput = importWindow.locator("#libraryLocalFiles").getByRole("textbox", { name: "视频或文件夹完整路径" });
    await pathInput.fill(withoutCode);
    await pathInput.press("Enter");
    const shownPath = importWindow.locator("#subtitleVideoPath").filter({ hasText: withoutCode });
    await shownPath.waitFor();
    assert.equal(await shownPath.textContent(), withoutCode);
    const codeInput = importWindow.getByRole("textbox", { name: "视频番号" });
    await codeInput.fill("ZXQ-901");
    await importWindow.getByRole("button", { name: "确认番号", exact: true }).click();
    await importWindow.getByRole("button", { name: "查找字幕", exact: true }).waitFor();
  } finally {
    releaseScan.resolve();
    await importWindow.close();
  }
  const subtitleWindow = await openSubtitleWorkbench();
  try {
    await subtitleWindow.getByRole("heading", { name: "字幕工作台", exact: true }).waitFor();
    await subtitleWindow.evaluate(() => sessionStorage.setItem("fanhao.subtitle-workbench-settings.v1", JSON.stringify({
      revision: localStorage.getItem("fanhao.web.accountRevision.v1") || "", settings: { personId: "western-person" }
    })));
    await subtitleWindow.reload();
    await subtitleWindow.locator(".library-search-results .work-card").filter({ hasText: "ABC-943 Fixture" }).waitFor();
    assert.equal(await subtitleWindow.getByRole("button", { name: /全部人物/ }).getAttribute("aria-pressed"), "true");
    const workbenchRequests = [];
    subtitleWindow.on("request", (request) => {
      if (request.method() === "POST") workbenchRequests.push(new URL(request.url()).pathname);
    });
    await subtitleWindow.getByRole("heading", { name: "字幕工作台", exact: true }).waitFor();
    const card = subtitleWindow.locator(".library-search-results .work-card").filter({ hasText: "ABC-943 Fixture" });
    await card.waitFor();
    const coverImage = card.locator(".work-cover > img");
    assert.equal(await coverImage.getAttribute("src"), "/app-icon.svg");
    const coverLayout = (image) => {
      const { objectFit, objectPosition } = getComputedStyle(image);
      return { objectFit, objectPosition };
    };
    const expectedCoverLayout = { objectFit: "cover", objectPosition: "100% 50%" };
    assert.deepEqual(await coverImage.evaluate(coverLayout), expectedCoverLayout);
    const catalogBounds = await subtitleWindow.locator("#librarySearch").boundingBox();
    const peopleBounds = await subtitleWindow.locator("#libraryPeople").boundingBox();
    const cardBounds = await card.boundingBox();
    assert(peopleBounds.x + peopleBounds.width <= cardBounds.x, "the person filter belongs to the left of the work cards");
    const drawer = subtitleWindow.locator("#reviewPane");
    assert.equal(catalogBounds.width, 1280);
    assert(await drawer.isHidden(), "the gallery should use the full width until a work is selected");
    await subtitleWindow.setViewportSize({ width: 390, height: 750 });
    assert.deepEqual(await coverImage.evaluate(coverLayout), expectedCoverLayout);
    assert(await subtitleWindow.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const queryInput = subtitleWindow.getByRole("searchbox", { name: "搜索馆藏番号、标题或人物" });
    await queryInput.fill("missing fixture");
    await queryInput.press("Enter");
    await subtitleWindow.getByRole("status").filter({ hasText: "没有匹配的馆藏视频" }).waitFor();
    await queryInput.fill("ABC-943");
    await queryInput.press("Enter");
    await card.waitFor();
    assert.equal(await card.locator(".cover-marker").filter({ hasText: /^A$/ }).count(), 1);
    await card.evaluate((node) => { window.firstCatalogCard = node; });
    await subtitleWindow.locator("#libraryLoadMore").scrollIntoViewIfNeeded();
    await subtitleWindow.waitForFunction(() => document.querySelectorAll(".library-search-results .work-card").length > 18);
    assert.equal(await card.evaluate((node) => node === window.firstCatalogCard), true, "scroll loading must append without replacing the first card");
    assert.equal(await subtitleWindow.getByRole("button", { name: "下一页", exact: true }).count(), 0);
    await subtitleWindow.getByRole("button", { name: "4K", exact: true }).click();
    await card.waitFor();
    await subtitleWindow.locator("#librarySort").selectOption("updated");
    await card.waitFor();
    assert.deepEqual([catalogQueries.at(-1).q, catalogQueries.at(-1).sort], ["class:4k ABC-943", "updated"]);
    const exclude = subtitleWindow.getByRole("button", { name: "排除中字", exact: true });
    await exclude.click();
    await subtitleWindow.getByRole("status").filter({ hasText: "已显示 1 部" }).waitFor();
    assert.equal(await exclude.getAttribute("aria-pressed"), "true");
    assert.equal(await subtitleWindow.locator(".library-search-results .work-card").count(), 1);
    assert.equal(catalogQueries.at(-1).offset, "36", "subtitle filtering must refill from subsequent source pages");
    await subtitleWindow.locator("#libraryPeopleStatus").filter({ hasText: /^1 人$/ }).waitFor();
    assert.equal(await subtitleWindow.getByRole("button", { name: /Another Person/ }).count(), 0);
    const markedA = subtitleWindow.getByRole("button", { name: "只看 A", exact: true });
    await markedA.click();
    await card.waitFor();
    assert.equal(catalogQueries.at(-1).filter, "localOnly,localMarkedA");
    assert.equal(catalogQueries.at(-1).excludeWestern, "1");
    assert.equal(workListQuery.get("excludeWestern"), "1");
    assert.equal(await subtitleWindow.locator("#libraryPeopleList").getByText("Western Fixture Person", { exact: true }).count(), 0);
    assert.equal(await subtitleWindow.locator(".library-search-results .work-card").count(), 4);
    const excludeVr = subtitleWindow.getByRole("button", { name: "排除 VR", exact: true });
    await excludeVr.click();
    await subtitleWindow.getByRole("status").filter({ hasText: "已显示 1 部 · 已排除中字、VR" }).waitFor();
    assert.equal(await excludeVr.getAttribute("aria-pressed"), "true");
    await subtitleWindow.getByRole("searchbox", { name: "筛选人物" }).fill("Alias One");
    assert.equal(await subtitleWindow.getByRole("button", { name: /Another Person/ }).count(), 0);
    const person = subtitleWindow.locator(".library-person").filter({ hasText: "Fixture Person" });
    assert.equal(await person.locator(".library-person-name").getAttribute("title"), "Fixture Person");
    assert.equal(await person.locator(".library-person-count").textContent(), "1");
    await person.click();
    await card.waitFor();
    assert.equal(personQuery.get("filter"), "localOnly,localMarkedA,quality4k");
    assert.equal(await subtitleWindow.locator(".library-search-results .work-card").count(), 1);
    await card.click();
    assert.deepEqual(workbenchRequests, [], "search and work expansion must not write files or enqueue intake");
    await subtitleWindow.locator("#libraryFileChoices button").filter({ hasText: path.basename(libraryVideo) }).click();
    await subtitleWindow.locator("#subtitlePane").getByText(path.basename(restoredSubtitle.path), { exact: true }).waitFor();
    assert.deepEqual(workbenchRequests, ["scan", "subtitle-source"].map((route) => `/api/fanhao/file-workflows/intake/${route}`));
    assert.equal(await subtitleWindow.locator("#queueCount").textContent(), "1");
    assert(await subtitleWindow.getByRole("button", { name: "查找字幕" }).isVisible());
    assert.equal(await card.getAttribute("aria-pressed"), "true");
    assert.equal(await drawer.evaluate((node) => getComputedStyle(node).position), "fixed");
    assert.equal((await subtitleWindow.locator("#librarySearch").boundingBox()).width, 390);
    await subtitleWindow.getByRole("button", { name: "播放确认", exact: true }).click();
    const preview = subtitleWindow.locator("#subtitlePreview iframe");
    assert.match(await preview.getAttribute("src"), /workId=subtitle-fixture&videoId=part-2&preview=1&t=0$/);
    await subtitleWindow.getByRole("button", { name: "关闭字幕浮窗", exact: true }).click();
    assert(await drawer.isHidden());
    assert.equal(await preview.count(), 0, "closing the drawer must stop the embedded player");
    assert(await card.evaluate((node) => node === document.activeElement), "closing the drawer must restore focus to the selected card");
    await subtitleWindow.getByRole("button", { name: "仅看未核查", exact: true }).click();
    await card.click();
    await subtitleWindow.locator("#libraryFileChoices button").filter({ hasText: path.basename(libraryVideo) }).click();
    const readsBeforeReview = [catalogQueries.length, personReads, peopleCountReads.length];
    await subtitleWindow.getByRole("button", { name: "标记已查无中字", exact: true }).click();
    assert(await card.isHidden(), "reviewed works leave the unreviewed filter immediately");
    assert(await person.isHidden(), "reviewing the final matching work hides the person");
    assert.deepEqual([catalogQueries.length, personReads, peopleCountReads.length], readsBeforeReview, "marking a review must not re-query the catalog");

    const checkWindow = await openSubtitleWorkbench();
    try {
      const checked = checkWindow.locator(".library-search-results .work-card").filter({ hasText: "ABC-943 Fixture" });
      await checked.locator("[data-review-badge]").getByText("已查无中字", { exact: true }).waitFor();
      await checked.click();
      await checkWindow.locator("#libraryFileChoices button").filter({ hasText: path.basename(libraryVideo) }).click();
      await checkWindow.getByRole("button", { name: "撤销已查无中字", exact: true }).click();
      await checked.locator("[data-review-badge]").waitFor({ state: "detached" });
    } finally { await checkWindow.close(); }
    await card.waitFor({ state: "visible" });
    await person.waitFor({ state: "visible" });
    const readsBeforeSave = [catalogQueries.length, personReads, peopleCountReads.length];
    await subtitleWindow.getByRole("button", { name: "一键下载字幕", exact: true }).click();
    await subtitleWindow.locator("#sourceSubtitleStatus").filter({ hasText: "已保存到视频旁" }).waitFor();
    assert(await card.isHidden(), "the saved Chinese subtitle must immediately hide its card");
    assert(await person.isHidden(), "the last completed film must hide its person from the filtered list");
    assert(await drawer.isVisible(), "the drawer stays open for playback confirmation");
    assert.deepEqual([catalogQueries.length, personReads, peopleCountReads.length], readsBeforeSave, "saving a subtitle must not restart the catalog or person feed");
    assert.equal(bytes(restoredSubtitle.path), fixtureChineseSubtitle);

    await drawer.getByRole("button", { name: "关闭字幕浮窗", exact: true }).click();
    await queryInput.fill("ABC-987");
    await queryInput.press("Enter");
    const videoCard = subtitleWindow.locator(".work-card").filter({ hasText: "ABC-987 Fixture" });
    await videoCard.click();
    const missingButton = drawer.getByRole("button", { name: `删除此文件：${path.basename(missingVideo)}`, exact: true });
    const deleteConfirmation = subtitleWindow.locator("#confirm");
    await missingButton.click();
    await missingButton.waitFor({ state: "detached" });
    assert(await deleteConfirmation.isHidden());
    await videoCard.getByText(/2 份视频/).waitFor();
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM local_files WHERE id=192").get().count, 0);
    assert.equal(bytes(discardVideo), "fixture video to delete");
    assert.equal(bytes(retainedVideo), "fixture video to keep");
    assert.equal(bytes(retainedSubtitle), fixtureChineseSubtitle);
    const removeVideo = drawer.getByRole("button", { name: `删除此文件：${path.basename(discardVideo)}`, exact: true });
    await removeVideo.click();
    assert.equal(await deleteConfirmation.locator("#confirmPaths dd").textContent(), discardVideo);
    await deleteConfirmation.locator("#confirmBack").click();
    assert.equal(bytes(discardVideo), "fixture video to delete");

    const washSource = source("ABC-987.mp4", "fixture incoming 1080p");
    await desk.bringToFront();
    await desk.locator("#filePicker").setInputFiles(washSource);
    await desk.locator("#queue").getByText(path.basename(washSource), { exact: true }).click();
    await desk.locator("#versions label").filter({ hasText: path.basename(discardVideo) }).getByRole("radio").check();
    await desk.locator("#compareTable").getByText(path.basename(discardVideo), { exact: true }).waitFor();
    await desk.locator(".open-history:visible").click();
    await desk.locator("#history").getByRole("button", { name: "关闭", exact: true }).click();
    const washConfirmation = desk.locator("#confirm");
    const preparedReplacement = desk.waitForResponse((response) => response.url().endsWith("/intake/prepare") && response.ok());
    await desk.locator("#replace").click();
    await washConfirmation.getByText(discardVideo, { exact: true }).waitFor();
    const { id: replacementId } = await (await preparedReplacement).json();
    const otherPickers = [];
    try {
      for (const reject of [true, false]) {
        const page = await openSubtitleWorkbench();
        const started = Promise.withResolvers(), release = Promise.withResolvers();
        const workReads = [];
        const card = page.locator(".work-card").filter({ hasText: "ABC-987 Fixture" });
        const choices = page.locator("#libraryFileChoices .queue-pick");
        const stale = choices.filter({ hasText: path.basename(discardVideo) });
        const retained = choices.filter({ hasText: path.basename(retainedVideo) });
        otherPickers.push({ page, reject, release, workReads, card, choices, stale, retained });
        const query = page.getByRole("searchbox", { name: "搜索馆藏番号、标题或人物" });
        await query.fill("ABC-987");
        await query.press("Enter");
        await card.click();
        await stale.waitFor();
        await card.getByText(/2 份视频/).waitFor();
        page.on("request", (request) => {
          if (request.url().endsWith(`/api/works/${encodeURIComponent(discardWorkId)}`)) workReads.push(request);
        });
        await page.route("**/intake/scan", async (route) => {
          started.resolve();
          await release.promise;
          if (reject) await route.fulfill({ status: 503, json: { error: "测试视频暂时不能打开。" } });
          else await route.continue();
        });
        await retained.click();
        await Promise.race([started.promise, delay(5000, undefined, { ref: false }).then(() => assert.fail("expected pending video selection"))]);
        await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      }
      await desk.evaluate(() => window.dispatchEvent(new Event("blur")));
      await subtitleWindow.bringToFront();
      await removeVideo.click();
      await deleteConfirmation.getByRole("button", { name: "永久删除" }).click();
      await drawer.locator("#libraryFileChoices .queue-pick").filter({ hasText: path.basename(retainedVideo) }).waitFor();
      await removeVideo.waitFor({ state: "detached" });
      await videoCard.getByText(/1 份视频/).waitFor();
      assert.equal(fs.existsSync(discardVideo), false);
      assert.equal(bytes(retainedVideo), "fixture video to keep");
      assert.equal(bytes(retainedSubtitle), fixtureChineseSubtitle);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM local_files WHERE id=190").get().count, 0);
      assert.equal(resolveIntakeWork(discardWorkId).videos[0].id, retainedEntry.id);
      await assert.rejects(service.prepare(discardRequest(retainedEntry)), /至少保留一份/);

      for (const { page, reject, release, workReads, card, choices, stale, retained } of otherPickers) {
        const observed = page.waitForResponse(async (response) => response.url().endsWith("/intake/jobs")
          && (await response.json()).jobs.some((job) => job.action === "discardLibraryVideo" && job.source === discardVideo && job.state === "completed"));
        await page.bringToFront();
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await (await observed).finished();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(workReads.length, 0, "the deletion cannot reload the picker during a pending selection");
        const selection = page.waitForResponse((response) => response.url().endsWith("/intake/scan"));
        release.resolve();
        assert.equal((await selection).status(), reject ? 503 : 200);
        if (reject) {
          await stale.waitFor({ state: "detached", timeout: 5000 });
          assert.equal(await choices.count(), 1, "a failed selection refreshes the same file picker in place");
          await retained.waitFor();
          await card.getByText(/1 份视频/).waitFor();
          assert.equal(workReads.length, 1, "a failed selection runs the deferred reload once");
        } else {
          await page.locator("#subtitleVideoName").getByText(path.basename(retainedVideo), { exact: true }).waitFor();
          await page.locator("#libraryFilePicker").waitFor({ state: "hidden" });
          assert.equal(workReads.length, 0, "a successful selection retires the old picker's deferred reload");
        }
      }
    } finally {
      for (const { release } of otherPickers) release.resolve();
      await Promise.all(otherPickers.map(({ page }) => page.close()));
    }

    const observedDeletion = desk.waitForResponse(async (response) => response.url().endsWith("/intake/jobs")
      && (await response.json()).jobs.some((job) => job.action === "discardLibraryVideo" && job.source === discardVideo && job.state === "completed"));
    const retiredReplacement = desk.waitForResponse((response) => response.url().endsWith(`/intake/jobs/${replacementId}/cancel`) && response.ok());
    await desk.bringToFront();
    await desk.evaluate(() => window.dispatchEvent(new Event("focus")));
    await observedDeletion;
    await desk.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await washConfirmation.isVisible(), false, "the completed deletion must retire a replacement preview that names the deleted file");
    assert.equal((await (await retiredReplacement).json()).cancelled, true);
    await desk.locator("#compareTable").getByText(path.basename(retainedVideo), { exact: true }).waitFor();
    assert.equal(await desk.locator("#versions").getByText(path.basename(discardVideo), { exact: true }).count(), 0);
    assert.equal(await desk.locator("#replace").textContent(), "替换所选馆藏");
    assert.equal(bytes(washSource), "fixture incoming 1080p");
    await subtitleWindow.bringToFront();

    await subtitleWindow.reload();
    await subtitleWindow.locator("#librarySearchResults .work-card").filter({ hasText: "ABC-987 Fixture" }).waitFor();
    assert.equal(await queryInput.inputValue(), "ABC-987");
    assert.equal(await subtitleWindow.locator("#librarySort").inputValue(), "updated");
    for (const id of ["excludeChineseSubtitles", "excludeLibraryVr", "libraryOnlyMarkedA", "libraryOnlyUnreviewed"]) {
      assert.equal(await subtitleWindow.locator(`#${id}`).getAttribute("aria-pressed"), "true");
    }
    await subtitleWindow.locator("#libraryPeoplePanel > summary").click();
    assert.equal(await person.getAttribute("aria-pressed"), "true");
    await subtitleWindow.getByRole("button", { name: /全部人物/ }).click();
    await subtitleWindow.locator('[data-classification=""]').click();
    await queryInput.fill("Sequence");
    await queryInput.press("Enter");
    const sequenceGrid = subtitleWindow.locator("#librarySearchResults");
    await sequenceGrid.evaluate((grid) => {
      const writes = [];
      const observer = new MutationObserver((records) => {
        writes.push(...records.map(({ target }) => target.dataset.workId));
      });
      observer.observe(grid, { subtree: true, attributes: true, attributeFilter: ["aria-pressed"] });
      window.readSequenceSelectionWrites = () => {
        observer.disconnect();
        return writes;
      };
    });
    const anchor = subtitleWindow.locator('[data-work-id="sequence-17"]');
    await anchor.evaluate((card) => card.click());
    const next = drawer.getByRole("button", { name: "下一部作品", exact: true });
    await drawer.getByRole("button", { name: "播放确认", exact: true }).click();
    assert.equal(await anchor.getAttribute("aria-pressed"), "true");
    assert.equal(sequencePageAttempts, 0, "the later catalog page must still be unloaded");
    await drawer.getByRole("button", { name: "标记无中字并继续", exact: true }).click();
    await drawer.getByText("下一部作品读取失败，请重试。", { exact: true }).waitFor();
    assert(await anchor.isHidden());
    assert(await drawer.locator("#subtitlePreview iframe").isVisible(), "a failed advance keeps the current preview");
    await next.click();
    await drawer.getByRole("heading", { name: "Sequence Multiple", exact: true }).waitFor();
    assert.equal(await anchor.getAttribute("aria-pressed"), "false");
    assert.equal(await sequenceGrid.locator('[data-work-id][aria-pressed="true"]').getAttribute("data-work-id"), "sequence-multiple");
    assert.equal(sequencePageAttempts, 2, "the failed page is retried without restarting the feed");
    assert.equal(await drawer.locator("#subtitlePreview iframe").count(), 0);
    assert.equal(await subtitleWindow.locator('[data-work-id="completed-0"]').count(), 0);
    await next.click();
    await drawer.getByRole("heading", { name: path.basename(retainedVideo), exact: true }).waitFor();
    await next.click();
    await drawer.getByText("已到当前筛选结果的最后一部。", { exact: true }).waitFor();
    assert.equal(await sequenceGrid.locator('[data-work-id][aria-pressed="true"]').getAttribute("data-work-id"), "sequence-final");
    assert.deepEqual(await subtitleWindow.evaluate(() => window.readSequenceSelectionWrites()),
      ["sequence-17", "sequence-17", "sequence-multiple", "sequence-multiple", "sequence-final"],
      "workbench selection should update only the previously and newly selected cards across append and retry");
    await drawer.getByRole("button", { name: "关闭字幕浮窗", exact: true }).click();
    assert(await subtitleWindow.locator('[data-work-id="sequence-final"]').evaluate((card) => card === document.activeElement));

    await queryInput.fill("Resume Fixture");
    await queryInput.press("Enter");
    const deep = subtitleWindow.locator('[data-work-id="resume-108"]');
    for (let min = 18; min <= 126; min += 18) {
      const size = Math.min(min, resumeWorks.length);
      await subtitleWindow.waitForFunction(count => document.querySelectorAll('[data-work-id^="resume-"]').length >= count, size);
      if (await deep.count()) break;
      await subtitleWindow.locator("#libraryLoadMore").scrollIntoViewIfNeeded();
    }
    await deep.click();
    await drawer.getByRole("button", { name: "标记已查无中字", exact: true }).click();
    await drawer.getByRole("button", { name: "关闭字幕浮窗", exact: true }).click();
    assert(await deep.isHidden());
    resumeWorks = [{ ...resumeWorks[0], id: "resume-inserted", title: "Resume Fixture New" }, ...resumeWorks];

    const reopenedWrites = [];
    const recordReopenedWrite = request => { if (request.method() === "POST") reopenedWrites.push(request.url()); };
    subtitleWindowContext.on("request", recordReopenedWrite);
    const reopened = await openSubtitleWorkbench();
    try {
      await reopened.setViewportSize({ width: 320, height: 750 });
      const first = reopened.locator("#librarySearchResults .work-card").first();
      const requestStart = catalogQueries.length;
      const resumeButton = reopened.getByRole("button", { name: "继续上次", exact: true });
      await resumeButton.click();
      await reopened.locator("#libraryResumeStatus").getByText("已回到上次处理位置。", { exact: true }).waitFor();
      assert.equal(await first.getAttribute("data-work-id"), "resume-109", "resume skips the reviewed anchor after confirming its moved identity");
      assert(await first.evaluate(card => card === document.activeElement));
      const resumeRequests = catalogQueries.slice(requestStart).filter(query => query.q === "Resume Fixture");
      assert.deepEqual(resumeRequests.map(query => [query.offset, query.limit]), [["54", "109"]]);
      assert.equal(await reopened.locator("#librarySearchForm input").inputValue(), "Resume Fixture");
      assert.equal(await reopened.locator("#libraryOnlyUnreviewed").getAttribute("aria-pressed"), "true");
      assert.deepEqual(reopenedWrites, [], "restoring the catalog position must not process a video automatically");
      assert(await reopened.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await first.click();
      await reopened.locator("#subtitleVideoName").getByText(path.basename(libraryVideo), { exact: true }).waitFor();
      await reopened.getByRole("button", { name: "下一部作品", exact: true }).click();
      await reopened.locator("#subtitleVideoName").getByText(path.basename(retainedVideo), { exact: true }).waitFor();
      await reopened.getByRole("button", { name: "关闭字幕浮窗", exact: true }).click();

      await reopened.getByRole("button", { name: "从头浏览", exact: true }).click();
      await reopened.locator('[data-work-id="resume-inserted"]').waitFor();
      assert.equal(await reopened.locator("#librarySearchForm input").inputValue(), "Resume Fixture");
      const stale = resumeGate = { release: Promise.withResolvers(), done: Promise.withResolvers() };
      try {
        await Promise.all([resumeButton.click(), reopened.waitForRequest(request => {
          const params = new URL(request.url()).searchParams;
          return params.get("q") === "Resume Fixture" && params.get("limit") === "109";
        })]);
        const search = reopened.locator("#librarySearchForm input");
        await search.fill("No matches");
        await search.press("Enter");
        await reopened.locator("#librarySearchStatus").getByText("没有匹配的馆藏视频。", { exact: true }).waitFor();
      } finally { stale.release.resolve(); }
      await stale.done.promise;
      assert.equal(await first.count(), 0, "a later search owns the catalog after a delayed resume response");
      assert(await reopened.locator("#libraryResumeTools").isHidden());
      resumeWorks = resumeWorks.filter(work => work.id !== "resume-110");
      const writes = reopenedWrites.length;
      await resumeButton.click();
      await reopened.locator("#libraryResumeStatus").getByText("上次处理位置已变化，已从头显示当前筛选。", { exact: true }).waitFor();
      assert.equal(await first.getAttribute("data-work-id"), "resume-inserted");
      assert.equal(reopenedWrites.length, writes, "a removed anchor must never select an adjacent video implicitly");
    } finally {
      subtitleWindowContext.off("request", recordReopenedWrite);
      await reopened.close();
    }
    await queryInput.fill("ZXQ-901");
    await queryInput.press("Enter");
    await subtitleWindow.locator('[data-work-id="stale-fixture"]').click();
    await subtitleWindow.locator("#subtitleVideoName").getByText(path.basename(newVideo), { exact: true }).waitFor();
    assert(await subtitleWindow.locator("#subtitlePreviewButton").isHidden());
    const [opened] = await Promise.all([
      subtitleWindow.waitForResponse((response) => response.url().endsWith("/intake/open")),
      subtitleWindow.getByRole("button", { name: "打开视频", exact: true }).click()
    ]);
    assert(opened.ok());
    assert.equal(openCalls.at(-1), newVideo);

    const projectionWindow = await openSubtitleWorkbench();
    try {
      const search = projectionWindow.locator("#librarySearchForm input");
      const submit = async (query) => { await search.fill(query); await search.press("Enter"); };
      const counts = projectionWindow.locator("#libraryPeopleList .library-person-count");
      const waitForCounts = (total, first, second) => projectionWindow.waitForFunction((expected) =>
        [...document.querySelectorAll("#libraryPeopleList .library-person-count")].map((label) => label.textContent).join("|") === expected,
      [total, first, second].join("|"));
      const stale = stalePeopleGate = { arrived: Promise.withResolvers(), release: Promise.withResolvers(), done: Promise.withResolvers() };
      const isStaleCountRead = (request) => {
        const params = new URL(request.url()).searchParams;
        return params.get("q") === stalePeopleQuery && params.get("projection") === "people-counts";
      };
      try {
        await Promise.all([projectionWindow.waitForRequest(isStaleCountRead), submit(stalePeopleQuery)]);
        await stale.arrived.promise;
        const [canceled] = await Promise.all([
          projectionWindow.waitForEvent("requestfailed", isStaleCountRead),
          submit(projectedPeopleQuery)
        ]);
        assert.match(canceled.failure()?.errorText || "", /ERR_ABORTED/);
        await waitForCounts("9,999", "4,999", "4,999");
      } finally { stale.release.resolve(); }
      await stale.done.promise;
      assert.deepEqual(await counts.allTextContents(), ["9,999", "4,999", "4,999"], "obsolete projected counts must not replace the current sidebar");
      const projected = peopleCountReads.filter(({ query }) => query === projectedPeopleQuery);
      assert.deepEqual(projected.map(({ limit, offset, personQuery }) => [limit, offset, personQuery]),
        [[4096, 0, projectedPeopleQuery], [4096, 4096, projectedPeopleQuery], [4096, 8192, projectedPeopleQuery]]);
      const projectedBytes = projected.reduce((sum, entry) => sum + entry.bytes, 0);
      const fullPages = Math.ceil(projectedWorks.length / 1000);
      const fullBytes = Array.from({ length: fullPages }, (_, index) => Buffer.byteLength(JSON.stringify({
        works: projectedWorks.slice(index * 1000, (index + 1) * 1000), total: projectedWorks.length
      }))).reduce((sum, bytes) => sum + bytes, 0);
      assert(projectedBytes < fullBytes / 5, "people counts must avoid delivering full work cards");
      console.log("subtitle people counts: 10000 candidates, " + projected.length + " reads / " + projectedBytes + " bytes projected, "
        + fullPages + " reads / " + fullBytes + " bytes full cards (uncompressed)");

      await submit(legacyPeopleQuery);
      await waitForCounts("1,001", "500", "500");
      const legacy = peopleCountReads.filter(({ query }) => query === legacyPeopleQuery);
      assert.deepEqual(legacy.map(({ limit, offset, projection }) => [limit, offset, projection]),
        [[4096, 0, "people-counts"], [1000, 1000, null]], "legacy work pages must advance by the returned source rows without fetching them twice");
    } finally { await projectionWindow.close(); }
  } finally {
    await subtitleWindow.close();
    await subtitleWindowContext.unrouteAll();
  }

  await desk.locator("#filePicker").setInputFiles(source("ABC-945.mp4"));
  await desk.locator("#queue").getByText("ABC-945.mp4", { exact: true }).click();
  await desk.locator("#compareTable").getByRole("button", { name: "字幕", exact: true }).click();
  await subtitleDialog.getByRole("button", { name: "一键下载字幕" }).click();
  await subtitleDialog.getByText("未找到此番号的字幕，可以继续洗版。").waitFor();
  await subtitleDialog.getByRole("button", { name: "关闭" }).click();
  assert(await desk.getByRole("button", { name: "作为新番号入库" }).isEnabled());

  const multipleTargets = source("ABC-936.mp4");
  const alternateActor = path.join(archive, path.basename(actor));
  const unregisteredActor = path.join(archive, "Other Fixture Person");
  fs.mkdirSync(alternateActor, { recursive: true });
  fs.mkdirSync(unregisteredActor);
  await desk.locator("#filePicker").setInputFiles(multipleTargets);
  await desk.locator("#queue").getByText("ABC-936.mp4", { exact: true }).click();
  await desk.locator("#compareTable").getByText("ABC-936.mp4", { exact: true }).waitFor();
  await desk.getByRole("button", { name: "用 115Chrome 查资料" }).click();
  await desk.locator("#notice").filter({ hasText: "可以粘贴详情页网址读取" }).waitFor();
  await desk.getByRole("textbox", { name: "JavDB 作品详情页网址" }).fill("javdb.com/v/Fixture936?from=search#title");
  await desk.getByRole("button", { name: "从网址读取" }).click();
  await desk.locator("#workMetadata").getByText("ABC-936 New Work", { exact: true }).waitFor();
  assert(await desk.getByRole("button", { name: "作为新番号入库" }).isDisabled());
  const choices = desk.locator("#actorTarget");
  assert((await choices.locator("option").allTextContents()).includes(`Fixture Person · ${actor}`));
  assert((await choices.locator("option").allTextContents()).includes(`Other Fixture Person · ${unregisteredActor}`));
  await choices.selectOption({ label: `Fixture Person · ${alternateActor}` });
  await desk.locator("#tagLtx").check();
  await desk.getByRole("button", { name: "作为新番号入库" }).click();
  const alternateTarget = path.join(alternateActor, "ABC-936 New Work", "ABC-936 New Work-LTX.mp4");
  await desk.getByRole("dialog").getByText(alternateTarget, { exact: true }).waitFor();
  assert(fs.existsSync(multipleTargets));
  await desk.getByRole("button", { name: "确认提交" }).click();
  await desk.locator("#notice").filter({ hasText: /新番号入库完成.*ABC-936/ }).waitFor();
  assert.equal(bytes(alternateTarget), "fixture incoming 1080p");
  assert.match(bytes(path.join(path.dirname(alternateTarget), "info.txt")), /detail_url: https:\/\/javdb\.com\/v\/Fixture936\r?\n/);
  await subtitleWindowContext.close();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const discard = write(path.join(outside, "ABC-914.mp4"), "fixture outside download disk");
  const discardSidecar = write(path.join(outside, "ABC-914.zh-CN.srt"), fixtureChineseSubtitle);
  const otherSidecar = write(path.join(outside, "ABC-914-other.zh-CN.srt"), fixtureChineseSubtitle);
  await page.goto(`${address}/fanhao/file-workflows/intake`);
  await page.evaluate(({ name, size, modified }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(size)], name, { lastModified: modified }));
    document.getElementById("dropArea").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, descriptor(discard));
  await page.getByText("未找到同番号的馆藏视频。").waitFor();
  assert(!(await page.locator("#tagLtx").isChecked()));
  await page.getByRole("button", { name: "丢弃源视频" }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("dialog").getByText(discardSidecar, { exact: true }).waitFor();
  assert(fs.existsSync(discard) && fs.existsSync(discardSidecar));
  await page.getByRole("button", { name: "返回核对" }).click();
  assert(fs.existsSync(discard));
  await page.getByRole("button", { name: "丢弃源视频" }).click();
  await page.getByLabel("待丢弃的是 LTX").check();
  await page.getByRole("checkbox", { name: "保留 4K 馆藏", exact: true }).check();
  await page.getByRole("checkbox", { name: "保留中字馆藏", exact: true }).check();
  await page.getByRole("button", { name: "确认提交" }).click();
  await page.getByText("丢弃源视频完成。", { exact: true }).waitFor();
  assert(!fs.existsSync(discard) && !fs.existsSync(discardSidecar) && fs.existsSync(otherSidecar));
  const discardStats = service.discardStats({ reason: "keep-subtitled", ltxOnly: true });
  assert.equal(discardStats.matched, 1);
  assert.equal(discardStats.records[0].code, "ABC-914");
  assert.deepEqual(discardStats.records[0].reasons, ["keep-4k", "keep-subtitled"]);
  assert.equal(discardStats.counts["keep-4k"], 1);
  const legacyDiscard = await service.prepare({ action: "discard", path: source("ABC-949旧标题LTX_restored.mp4") });
  service.run(legacyDiscard.id);
  assert.equal((await settle(legacyDiscard)).state, "completed");
  assert(service.discardStats({ reason: "unrecorded", ltxOnly: true }).records.some((record) => record.code === "ABC-949" && record.inferred));
  await page.getByRole("button", { name: "迁移记录", exact: true }).click();
  await page.getByRole("button", { name: "丢弃统计", exact: true }).click();
  await page.getByLabel("只看 LTX").check();
  await page.locator("#discardFilter").selectOption("keep-4k");
  await page.locator("#discardRecords").getByText("ABC-914 · LTX · 保留 4K 馆藏、保留中字馆藏", { exact: true }).waitFor();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  const dragFolder = source("ABC-915-LTX/ABC-915.mp4");
  const dragAd = source(`ABC-915-LTX/${firstAd}`);
  const packageSrt = source("ABC-915-LTX/subtitles/ABC-915.zh-CN.srt", fixtureChineseSubtitle);
  const droppedStat = fs.statSync(dragFolder);
  await page.evaluate(({ size, modified }) => {
    const child = { name: "ABC-915.mp4", isFile: true, fullPath: "/ABC-915-LTX/ABC-915.mp4",
      file: (callback) => callback(new File([new Uint8Array(size)], "ABC-915.mp4", { lastModified: modified })) };
    const batches = [[child], []];
    const folder = { name: "ABC-915-LTX", isDirectory: true, createReader: () => ({ readEntries: (callback) => callback(batches.shift()) }) };
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { items: [{ webkitGetAsEntry: () => folder }] } });
    document.getElementById("dropArea").dispatchEvent(event);
  }, { size: droppedStat.size, modified: Math.floor(droppedStat.mtimeMs) });
  await page.locator("#compareTable").getByText("ABC-915.mp4", { exact: true }).waitFor();
  assert(fs.existsSync(dragFolder));
  assert(fs.existsSync(dragAd));
  await page.locator("#compareTable").getByText(firstAd, { exact: true }).waitFor();
  assert.equal(await page.locator("#queueCount").textContent(), "1");
  await page.getByRole("button", { name: "丢弃下载包" }).click();
  await page.getByRole("dialog").getByText(path.dirname(dragFolder), { exact: true }).waitFor();
  assert(fs.existsSync(dragAd));
  await page.getByRole("button", { name: "确认提交" }).click();
  await page.getByText("丢弃下载包完成。", { exact: true }).waitFor();
  assert(!fs.existsSync(path.dirname(dragFolder)) && !fs.existsSync(packageSrt));
  const pickedPackage = source("ABC-916-LTX/ABC-916-LTX.mp4");
  const pickedAd = source(`ABC-916-LTX/${firstAd}`);
  await page.locator("#filePicker").setInputFiles(pickedPackage);
  await page.locator("#compareTable").getByText(firstAd, { exact: true }).waitFor();
  await page.getByRole("button", { name: "移除下载包 ABC-916" }).click();
  await page.getByRole("dialog").getByText(path.dirname(pickedPackage), { exact: true }).waitFor();
  assert(fs.existsSync(pickedAd));
  await page.getByRole("button", { name: "确认提交" }).click();
  await page.getByText("丢弃下载包完成。", { exact: true }).waitFor();
  assert(!fs.existsSync(path.dirname(pickedPackage)));

  const staleLibrary = oldVideo(60, "ABC-917", "", "fixture library old 1080p");
  const staleSource = source("ABC-917-LTX/ABC-917-LTX.mp4");
  const staleFolder = path.dirname(staleSource);
  source(`ABC-917-LTX/${firstAd}`);
  await page.route("**/api/fanhao/file-workflows/intake/compare", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, package: null } });
  });
  await page.locator("#filePicker").setInputFiles(staleSource);
  await page.locator("#compareTable").getByText("ABC-917-LTX.mp4", { exact: true }).waitFor();
  await page.getByRole("button", { name: "替换所选馆藏" }).click();
  const migration = page.getByRole("dialog");
  await migration.getByText("将删除的源文件夹", { exact: true }).waitFor();
  await migration.getByText(staleFolder, { exact: true }).waitFor();
  assert(fs.existsSync(staleSource));
  assert.equal(bytes(staleLibrary), "fixture library old 1080p");
  await page.getByRole("button", { name: "确认提交" }).click();
  await page.locator("#notice").filter({ hasText: /替换馆藏视频完成.*ABC-917/ }).waitFor();
  assert(!fs.existsSync(staleFolder));
  assert.equal(bytes(db.prepare("SELECT file_path FROM local_files WHERE id=60").get().file_path), "fixture incoming 1080p");

  const browserDeleteOld = oldVideo(75, "ABC-918", "", "fixture library 1080p");
  const browserDeleteSource = source("ABC-918.mp4");
  await page.locator("#filePicker").setInputFiles(browserDeleteSource);
  await page.getByRole("button", { name: "两份都删除" }).click();
  const deleteDialog = page.getByRole("dialog");
  await deleteDialog.getByText(browserDeleteSource, { exact: true }).waitFor();
  await deleteDialog.getByText(path.dirname(browserDeleteOld), { exact: true }).waitFor();
  assert(fs.existsSync(browserDeleteSource) && fs.existsSync(browserDeleteOld));
  await deleteDialog.getByRole("button", { name: "确认提交" }).click();
  await page.getByText("两份都删除完成。", { exact: true }).waitFor();
  assert(!fs.existsSync(browserDeleteSource) && !fs.existsSync(path.dirname(browserDeleteOld)));

  const sharedBrowserOld = sharedVideo(actor, "SHR-738");
  const sharedBrowserOther = sharedVideo(actor, "SHR-7380");
  const sharedBrowserSub = write(path.join(actor, "SHR-738.zh.srt"), "fixture subtitle");
  const sharedBrowserSource = source("SHR-738.mp4");
  await page.locator("#filePicker").setInputFiles(sharedBrowserSource);
  await page.locator("#compareTable").getByText(sharedBrowserOld.file, { exact: true }).waitFor();
  await page.getByRole("button", { name: "两份都删除" }).click();
  await deleteDialog.getByText(/馆藏目录共用/).waitFor();
  for (const file of [sharedBrowserOld.file, sharedBrowserSub, sharedBrowserSource]) await deleteDialog.getByText(file, { exact: true }).waitFor();
  assert.equal(await deleteDialog.getByText("将删除的馆藏文件夹", { exact: true }).count(), 0);
  assert.equal(await deleteDialog.getByText(sharedBrowserOther.file, { exact: true }).count(), 0);
  await deleteDialog.getByRole("button", { name: "确认提交" }).click();
  await page.getByText("两份都删除完成。", { exact: true }).waitFor();
  assert(!fs.existsSync(sharedBrowserOld.file) && !fs.existsSync(sharedBrowserSource) && !fs.existsSync(sharedBrowserSub));
  assert(fs.existsSync(sharedBrowserOther.file) && fs.existsSync(actor));

  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  if (shots) await page.screenshot({ path: path.join(shots, "narrow.png") });
  {
    const first = source("DUP-721.mp4");
    const second = source("DUP-721 (1).mp4", "another version of this work");
    const { actors: [choice] } = await service.metadata({ path: first, code: "DUP-721" });
    const input = { action: "new", code: "DUP-721", actorFolder: choice.folder, actorName: choice.name };
    const job = await service.prepare({ ...input, path: first });
    const staging = Promise.withResolvers(), resume = Promise.withResolvers();
    fsp.link = async (from, to) => {
      if (from === first) {
        staging.resolve();
        await resume.promise;
      }
      return nativeLink(from, to);
    };
    try {
      assert.equal(service.run(job.id).state, "working");
      await Promise.race([staging.promise, delay(5000, undefined, { ref: false }).then(() => { throw new Error("Staging did not start"); })]);
      assert(fs.existsSync(path.dirname(job.target)));
      await assert.rejects(service.prepare({ ...input, path: second }),
        { statusCode: 409, message: `DUP-721 已有任务在执行队列中，等它完成后再提交。请在迁移记录中定位任务 ${job.id}` });
      assert(fs.existsSync(second));
      resume.resolve();
      assert.equal((await settle(job)).state, "completed");
      const latest = await service.compare({ path: second, code: "DUP-721" });
      assert(latest.files.some(({ path, available }) => path === job.target && available));
    } finally {
      resume.resolve();
      fsp.link = nativeLink;
    }
  }

  await verifyIntakeLibraryRefresh(address, intake => { workflowIntake = intake; });
  await verifySubtitleIndexRefresh(address, intake => { workflowIntake = intake; });
  await verifyExistingNetworkFolder();
  await verifyTransferRetry();
  console.log("media intake: cross-root lookup and migration, replacement, rollback/retry, 4K choices, metadata, discard, renames, per-volume queue and restart, local API and responsive UI verified");
} finally {
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await service.close();
  db.close();
  temporary.cleanup();
}
