import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createShortVideosRuntime } from "../src/modules/short-videos/server/runtime.js";
import { createShortVideoStore } from "../src/modules/short-videos/server/store.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson, notFound } from "../src/platform/server/responses.js";
import { startFixtureManager } from "./fixtures/short-video-manager.mjs";

const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "fanhao-sv-management-"));
const root = fs.realpathSync(temp.path);
const dbPath = path.join(root, "catalog.sqlite");
const managerPath = path.join(root, "manager", "douyin_downloads.sqlite");
const manager = startFixtureManager(root);
const requests = [];
const author = "MS4wTestAuthor";
const other = "MS4wNoLikedVideos";
const follow = id => "/authors/" + encodeURIComponent(id) + "/follow";
let local, remote, runtime, nextFault, held;
let managerUrl;

async function until(condition, description) {
  const deadline = Date.now() + 8000;
  while (!await condition()) {
    assert(Date.now() < deadline, "timed out waiting for " + description);
    await delay(15);
  }
}

async function deliver(body) {
  const reply = await fetch(managerUrl + "/api/profiles/follow", {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(4000)
  });
  return { status: reply.status, data: await reply.json() };
}

// The relay alters only the transport. Valid writes execute the Python HTTP
// handler, its real schema migration, profile update and receipt transaction.
const relay = createServer(async (req, res) => {
  if (req.url === "/api/status") return sendJson(res, 200, { extract: { active: false }, download: { active: false } });
  if (req.url !== "/api/profiles/follow" || req.method !== "POST") return notFound(res);
  const body = await readJsonBody(req);
  requests.push(body);
  const fault = nextFault;
  nextFault = null;
  if (fault === "old") return notFound(res);
  if (fault === "echo") return sendJson(res, 200, { ok: true, active: body.active });
  const result = await deliver(body);
  if (fault === "drop") return res.destroy();
  const respond = () => sendJson(res, result.status, result.data);
  if (fault === "hold") {
    held = { respond, res };
    return;
  }
  respond();
});
const api = createServer(async (req, res) => {
  if (!await runtime.routeApi(req, res, new URL(req.url, "http://fixture"))) notFound(res);
});

const base = server => "http://127.0.0.1:" + server.address().port;
async function call(route, body, expected = 200, admin = true) {
  const response = await fetch(base(api) + "/api/short-videos" + route, {
    method: !body ? "GET" : route === "/quality-upgrades" ? "POST" : "PUT",
    headers: { "Content-Type": "application/json", "X-Fixture-Role": admin ? "admin" : "guest" },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000)
  });
  const data = await response.json();
  assert.equal(response.status, expected, route + " " + JSON.stringify(data).slice(0, 300));
  assert(!JSON.stringify(data).includes(root) && !JSON.stringify(data).includes("fixture_abort"));
  return data;
}

async function start() {
  runtime = createShortVideosRuntime({
    dbPath, downloadManagerDbPath: managerPath, downloadManagerUrl: base(relay), downloadManagerSyncMs: 0,
    ffmpegPath: path.join(root, "no-ffmpeg"), roots: [], readJsonBody, sendJson, notFound,
    requireLocalAdmin(req, res) {
      if (req.headers["x-fixture-role"] === "admin") return true;
      sendJson(res, 403, { error: "denied" });
      return false;
    },
    requireHostAdministrator: () => true,
    sharedCache: { rootDir: path.join(root, "cache"), scheduleCleanup() {}, touch() {} }
  });
  assert(await runtime.start());
}
const profile = (uid = author, tab = "post") => remote.prepare(
  "SELECT is_following, following_discovered_at FROM profiles WHERE sec_uid=? AND tab=?"
).get(uid, tab);
const syncRow = (uid = author) => local.prepare("SELECT * FROM short_video_follow_sync WHERE sec_uid=?").get(uid);
const waitSync = (uid = author) => until(() => syncRow(uid)?.status === "synced", "confirmed " + uid);
const projection = () => local.prepare("SELECT author_following FROM short_videos WHERE id='sample'").get().author_following;

try {
  managerUrl = "http://127.0.0.1:" + await manager.port;
  for (const server of [relay, api]) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    assert(![8765, 29998].includes(server.address().port));
  }
  await start();
  local = new DatabaseSync(dbPath);
  remote = new DatabaseSync(managerPath);
  const insertUser = local.prepare("INSERT INTO short_video_users(id, sec_uid) VALUES (?, ?)");
  for (const uid of [author, other, "missing", "deleted"]) insertUser.run("douyin:" + uid, uid);
  local.prepare("INSERT INTO short_videos(id, source_path, owner_user_id, author_sec_uid) VALUES ('sample', '', ?, ?)")
    .run("douyin:" + author, author);
  const insertProfile = remote.prepare(`INSERT INTO profiles(url, sec_uid, tab, is_following, created_at, updated_at)
    VALUES (?, ?, ?, ?, '2026-01-01', '2026-01-01')`);
  insertProfile.run("fixture:author", author, "post", 0);
  insertProfile.run("fixture:likes", author, "like", 0);
  insertProfile.run("fixture:other", other, "post", 1);
  remote.exec(`CREATE TABLE profile_writes(uid TEXT);
    CREATE TRIGGER count_follow_updates AFTER UPDATE OF is_following ON profiles
    BEGIN INSERT INTO profile_writes VALUES (NEW.sec_uid); END;`);
  const writes = () => remote.prepare("SELECT COUNT(*) AS n FROM profile_writes WHERE uid=?").get(author).n;

  await call(follow("absent"), { active: true }, 404);
  assert.equal((await call("/sample/author-follow", { active: true })).active, true);
  assert.equal(syncRow(), undefined);
  assert.equal(profile().is_following, 0, "video-level follow remains local");
  const first = await call(follow("douyin:" + author), { active: true });
  assert.equal(first.managerSync.status, "pending");
  assert.equal(first.managerUpdated, false);
  await waitSync();
  assert.equal((await call(follow(author))).managerUpdated, true);
  const discovered = profile().following_discovered_at;
  assert(discovered);
  assert.equal(profile().is_following, 1);
  assert.equal(profile(author, "like").is_following, 0);
  assert.equal(writes(), 1);

  const linked = path.join(root, "manager-link");
  fs.symlinkSync(path.dirname(managerPath), linked, process.platform === "win32" ? "junction" : "dir");
  for (const [downloadManagerDbPath, status] of [
    [path.join(linked, path.basename(managerPath)), "synced"],
    [path.join(root, "another.sqlite"), "attention"], ["", "not_configured"]
  ]) {
    const check = createShortVideoStore({ dbPath, downloadManagerDbPath, skipStartupMaintenance: true });
    try {
      const current = check.authorFollowByUser(author);
      assert.equal(current.managerSync.status, status);
      assert.equal(current.managerUpdated, status === "synced", "receipts are scoped to their target");
    } finally {
      check.close();
    }
  }

  // Abort first the local relation, then the final outbox insert. In either
  // case the relation, materialized video flag, receipt and manager must agree.
  for (const [route, event] of [
    [follow(author), "UPDATE ON short_video_follows"],
    [follow(author), "INSERT ON short_video_follow_sync"],
    ["/sample/author-follow", "UPDATE OF author_following ON short_videos"]
  ]) {
    local.exec("CREATE TRIGGER fail_local BEFORE " + event + " BEGIN SELECT RAISE(ABORT, 'fixture_abort'); END;");
    const originalError = console.error;
    let errors = 0;
    try {
      console.error = (label, cause, ...args) => {
        if (label === "[short-video-api]" && cause?.message === "fixture_abort") errors++;
        else originalError(label, cause, ...args);
      };
      await call(route, { active: false }, 500);
      assert.equal(errors, 1);
    } finally {
      console.error = originalError;
    }
    local.exec("DROP TRIGGER fail_local");
    const saved = await call(follow(author));
    assert(saved.active && saved.managerUpdated && projection() === 1);
    assert.equal(saved.managerSync.operationId, first.managerSync.operationId);
    assert.equal(profile().is_following, 1);
    assert.equal(requests.length, 1);
  }

  local.exec("BEGIN IMMEDIATE");
  const localStart = performance.now();
  assert.equal((await call(follow(author), { active: false }, 503)).retryable, true);
  assert.equal((await call("/sample/author-follow", { active: false }, 503)).retryable, true);
  assert(performance.now() - localStart < 1500, "a local lock cannot block the API for the schema timeout");
  local.exec("ROLLBACK");
  assert.equal(requests.length, 1);
  remote.exec("BEGIN IMMEDIATE");
  const startMs = performance.now();
  const tick = delay(10).then(() => Math.round(performance.now() - startMs));
  const cancelled = await call(follow(author), {}); // legacy toggle is resolved exactly once
  assert(!cancelled.active && !projection());
  assert.equal(cancelled.managerSync.status, "pending");
  assert.equal((await call(follow(other))).active, false);
  const timerMs = await tick;
  const lockMs = Math.round(performance.now() - startMs);
  assert(lockMs < 1500, "both requests and timer must finish while manager lock is held");
  await until(() => syncRow().attempts === 1, "locked manager retry");
  assert.equal(profile().is_following, 1);
  assert.equal((await call("/manage/status")).followSync.pending, 1);
  remote.exec("ROLLBACK");
  await waitSync();
  assert.equal(profile().is_following, 0);
  assert.equal(profile().following_discovered_at, discovered);
  assert.equal(requests[1].operationId, requests[2].operationId);
  await call(follow(other), { active: false });
  await waitSync(other);
  assert.equal(profile(other).is_following, 0);

  // Manager commit without a reply: restart the Node runtime before retry.
  const beforeLoss = writes();
  nextFault = "drop";
  const lost = await call(follow(author), { active: true });
  await until(() => syncRow().attempts === 1, "lost reply");
  assert.equal(profile().is_following, 1);
  assert.equal(syncRow().status, "pending");
  await runtime.stop();
  await start();
  await waitSync();
  assert.equal(requests.at(-1).operationId, lost.managerSync.operationId);
  assert.equal(writes(), beforeLoss + 1, "a replay cannot update profiles twice");
  assert.equal(profile().following_discovered_at, discovered);
  assert.equal((await deliver(requests[0])).status, 409, "stale command");
  assert.equal((await deliver({ ...requests.at(-1), active: false })).status, 409, "same ID, other intent");
  assert.equal((await deliver({ ...requests.at(-1), active: "false" })).status, 400);
  assert.equal((await deliver({ ...requests.at(-1), managerId: "wrong" })).status, 409);
  assert.equal(writes(), beforeLoss + 1);

  // A late manager success cannot clear a newer intent. Intermediate clicks
  // while the response is held need no separate delivery.
  nextFault = "hold";
  const previous = await call(follow(author), { active: false });
  await until(() => held, "old receipt");
  const oldRequest = requests.at(-1);
  const sent = requests.length;
  for (const active of [true, false, true]) await call(follow(author), { active });
  const latest = (await call(follow(author))).managerSync;
  assert.notEqual(previous.managerSync.operationId, latest.operationId);
  held.respond();
  held = null;
  await waitSync();
  assert.equal(requests.length, sent + 1);
  assert.equal(requests.at(-1).operationId, latest.operationId);
  assert.equal((await deliver(oldRequest)).status, 409);
  assert.equal(profile().is_following, 1);

  // A 200 echo has no receipt. A legacy manager's 404 must be visible to
  // the administrator. Both conditions preserve an automatically retryable row.
  for (const [fault, reason] of [["echo", "invalid_receipt"], ["old", "upgrade_required"]]) {
    nextFault = fault;
    await call(follow(other), { active: true });
    await until(() => syncRow(other)?.reason === reason, reason);
    assert.equal(profile(other).is_following, 0);
    assert.equal((await call(follow(other))).managerUpdated, false);
    if (fault === "old") assert.equal((await call("/manage/status")).followSync.upgradeRequired, 1);
  }
  await waitSync(other);
  assert.equal(profile(other).is_following, 1);

  // A manager-side error after the profile UPDATE must roll back that UPDATE.
  remote.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON library_follow_receipts
    BEGIN SELECT RAISE(ABORT, 'fixture_abort'); END;`);
  await call(follow(other), { active: false });
  await until(() => syncRow(other)?.reason === "unavailable", "manager rollback");
  assert.equal(profile(other).is_following, 1);
  remote.exec("DROP TRIGGER fail_receipt");
  await waitSync(other);
  assert.equal(profile(other).is_following, 0);

  await call(follow("missing"), { active: true });
  await until(() => syncRow("missing")?.status === "unmatched", "unmatched author");
  const unmatched = requests.at(-1);
  assert.equal(profile("missing"), undefined, "following must not subscribe to a new downloader profile");
  insertProfile.run("fixture:late", "missing", "post", 0);
  assert.equal((await deliver(unmatched)).data.status, "unmatched");
  assert.equal(profile("missing").is_following, 0);

  nextFault = "hold";
  await call(follow(author), { active: false });
  await until(() => held, "unfinished request");
  const drain = runtime.stop();
  await drain;
  await until(() => held.res.destroyed, "shutdown abort");
  const count = requests.length;
  assert.equal(syncRow().status, "pending");
  await delay(50);
  assert.equal(requests.length, count);
  const standalone = createShortVideoStore({ dbPath, downloadManagerDbPath: managerPath, skipStartupMaintenance: true });
  try {
    standalone.setAuthorFollowByUser("deleted", { active: true });
    assert(syncRow("deleted"));
    assert(standalone.deleteAuthorRecord("deleted").removed);
    assert.equal(syncRow("deleted"), undefined, "author deletion cancels undelivered work");
  } finally {
    standalone.close();
  }
  await start();
  await waitSync();
  assert.equal(profile().is_following, 0);
  assert.equal(requests.length, count + 1);
  assert.equal(requests.at(-1).operationId, requests.at(-2).operationId);
  assert.equal((await call("/manage/status")).followSync.pending, 0);
  await call("/sample/author-follow", { active: true });
  const localOnly = await call(follow(author));
  assert.equal(localOnly.active, true);
  assert.equal(localOnly.managerUpdated, false);
  assert.equal(localOnly.managerSync.active, false);
  assert.equal(localOnly.managerSync.matchesLocal, false);
  assert.equal(requests.length, count + 1);
  assert.equal(profile().is_following, 0);

  // A refused connection must preserve only the last explicit author choice.
  const port = relay.address().port;
  const closed = once(relay, "close");
  relay.close();
  relay.closeAllConnections();
  await closed;
  const beforeOffline = requests.length;
  await call(follow(author), { active: true });
  await until(() => syncRow().reason === "unavailable", "offline downloader");
  await call(follow(author), { active: false });
  const final = await call(follow(author), { active: true });
  await until(() => syncRow().reason === "unavailable", "last offline intent");
  assert.equal(requests.length, beforeOffline);
  assert.equal(profile().is_following, 0);
  relay.listen(port, "127.0.0.1");
  await once(relay, "listening");
  await waitSync();
  assert.equal(requests.length, beforeOffline + 1);
  assert.equal(requests.at(-1).operationId, final.managerSync.operationId);
  assert.equal(profile().is_following, 1);

  // The legacy local-admin quality queue still works offline. Both lock
  // refusal and permission denial must leave the original link untouched.
  await manager.stop();
  local.exec("UPDATE short_videos SET aweme_id='123', digg_count=87 WHERE id='sample'");
  remote.prepare(`INSERT INTO links(profile_id, aweme_id, kind, url, status, discovered_at, last_seen_at)
    SELECT id, '123', 'video', 'fixture:video', 'downloaded', '2026-01-01', '2026-01-01'
    FROM profiles WHERE sec_uid=? AND tab='post'`).run(author);
  const link = () => remote.prepare("SELECT * FROM links WHERE aweme_id='123'").get();
  const selection = { ids: ["sample", "sample", "unknown"] };
  await call("/quality-upgrades", selection, 403, false);
  await call("/quality-upgrades", { ids: [] }, 400);
  remote.exec("BEGIN IMMEDIATE");
  const qualityStart = performance.now();
  assert.equal((await call("/quality-upgrades", selection, 503)).retryable, true);
  const qualityLockMs = Math.round(performance.now() - qualityStart);
  assert(qualityLockMs < 1500);
  assert.equal(link().status, "downloaded");
  remote.exec("ROLLBACK");
  assert.deepEqual(await call("/quality-upgrades", selection), {
    ok: true, queued: ["sample"], alreadyQueued: [], missing: ["unknown"], total: 1
  });
  assert.equal(link().status, "pending");
  assert.equal(link().download_intent, "quality_upgrade");
  assert.equal(link().digg_count, 87);
  assert.equal(remote.prepare("SELECT enabled FROM profile_download_queue WHERE profile_id=?").get(link().profile_id).enabled, 1);
  assert.deepEqual((await call("/quality-upgrades", selection)).alreadyQueued, ["sample"]);
  assert.equal(remote.prepare("SELECT COUNT(*) AS n FROM events WHERE message LIKE '%高清重下%'").get().n, 1);

  const noManager = createShortVideoStore({ dbPath: path.join(root, "offline.sqlite") });
  try {
    noManager.prepareSchema();
    const manual = new DatabaseSync(path.join(root, "offline.sqlite"));
    manual.exec("INSERT INTO short_video_users(id, sec_uid) VALUES ('one', 'one')");
    manual.close();
    assert.equal(noManager.setAuthorFollowByUser("one", { active: true }).managerSync.status, "not_configured");
    assert.equal(noManager.followOutbox.next(), undefined);
  } finally {
    noManager.close();
  }
  console.log(JSON.stringify({ check: "short-video-follow-sync", ok: true, timerMs, lockMs, qualityLockMs, deliveries: requests.length }));
} finally {
  await runtime?.stop();
  for (const server of [api, relay]) {
    if (server.listening) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
  }
  remote?.close();
  local?.close();
  await manager.stop();
  assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()));
  assert(path.basename(root).startsWith("fanhao-sv-management-"));
  temp.remove();
}
