import assert from "node:assert/strict";
import { startFixtureManager } from "./fixtures/short-video-manager.mjs";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseDouyinShare, resolveDouyinShare } from "../src/modules/short-videos/server/douyin-share.js";
import { localVideoIdsForDownloads } from "../src/modules/short-videos/server/download-lookup.js";
import { createShortVideosRuntime } from "../src/modules/short-videos/server/runtime.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson, notFound } from "../src/platform/server/responses.js";

const id = "7600000000000000001";
const note = "7600000000000000002";
const author = "MS4wLjABAAAAfixture-user";
const workUrl = `https://www.douyin.com/video/${id}`;
const profileUrl = `https://www.douyin.com/user/${author}`;
const canonical = { id, kind: "video", url: workUrl };
function assertCatalogLookup(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("BEGIN");
    const insert = db.prepare("INSERT INTO short_videos(id, aweme_id, visibility, source_path) VALUES(?, ?, ?, ?)");
    insert.run("local-player-id", id, "local_only", "fixture-alias");
    insert.run(note, "older-id", "local_only", "fixture-primary");
    insert.run("second-player-id", note, "local_only", "fixture-secondary");
    insert.run("hidden", "hidden-id", "private", "fixture-hidden");
    assert.deepEqual(localVideoIdsForDownloads(db, [id, note, "older-id", id, "hidden-id", "hidden"]),
      new Map([[id, "local-player-id"], [note, note], ["older-id", note]]));
    for (const size of [1, 20]) {
      const ids = Array.from({ length: size }, (_, i) => String(BigInt(id) + BigInt(i)));
      const explain = {
        prepare(sql) {
          return { all(...args) {
            const plan = db.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail).join("\n");
            assert.match(plan, /SEARCH short_videos USING INDEX idx_short_videos_aweme \(aweme_id=\?\)/);
            assert.match(plan, /SEARCH short_videos USING INDEX sqlite_autoindex_short_videos_\d+ \(id=\?\)/);
            assert.doesNotMatch(plan, /SCAN short_videos|\(visibility=\?\)/);
            return db.prepare(sql).all(...args);
          } };
        }
      };
      assert.equal(localVideoIdsForDownloads(explain, ids).get(id), "local-player-id");
    }
  } finally {
    db.exec("ROLLBACK");
    db.close();
  }
}

assert.deepEqual(parseDouyinShare(`复制打开抖音 ${workUrl}?src=test&token=hidden，看看这个视频！`), canonical);
assert.deepEqual(parseDouyinShare(id), canonical);
assert.deepEqual(parseDouyinShare(`${profileUrl}?modal_id=${id}`), canonical);
assert.equal(parseDouyinShare(`https://www.iesdouyin.com/share/slides/${note}/`).kind, "note");
assert.equal(parseDouyinShare(`${profileUrl}?from_tab_name=main`).url, profileUrl);
for (const text of ["", null, [workUrl], Number(id), "12345", "http://localhost:8765", "https://www.douyin.com/user/self",
  `${workUrl} ${workUrl}`, `https://www.douyin.com.evil.invalid/video/${id}`, "https://v.douyin.com:8765/AbCD/",
  `https://test@www.douyin.com/video/${id}`, `${profileUrl}?modal_id=x`, "https://v.douyin.com/a/b", workUrl + "x", workUrl + "?x=" + "y".repeat(4096)]) {
  assert.throws(() => parseDouyinShare(text), { statusCode: 400 });
}
let count = 0;
const redirect = location => (url, options) => {
  count++;
  assert.equal(url, "https://v.douyin.com/Abcd_123/");
  assert.equal(options.redirect, "manual");
  assert.equal(options.credentials, "omit");
  return new Response(null, { status: 302, headers: { location } });
};
const short = "打开抖音 https://v.douyin.com/Abcd_123/?tracking=secret 复制这段";
assert.deepEqual(await resolveDouyinShare(short, redirect(`https://www.iesdouyin.com/share/video/${id}/?x=123`)), canonical);
for (const destination of ["https://example.invalid", "http://127.0.0.1/abc", "https://v.douyin.com/xyz123/",
  `https://foo:secret@www.douyin.com/video/${id}`, `ftp://www.douyin.com/video/${id}`]) {
  await assert.rejects(resolveDouyinShare(short, redirect(destination)), { statusCode: 400 });
}
assert.equal(count, 6);

const playback = process.argv.includes("--with-playback") ? await import("./fixtures/short-video-media-browser.mjs") : null;
const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "fanhao-sv-management-"));
const root = fs.realpathSync(temp.path);
const dbPath = path.join(root, "catalog.sqlite");
const media = path.join(root, "media");
const managerDbPath = path.join(root, "manager", "douyin_downloads.sqlite");
fs.mkdirSync(media);
const mediaFixture = playback?.createMediaFixture(media);
const manager = startFixtureManager(root);
let runtime, server, db;
try {
  const port = await manager.port;
  assert(fs.existsSync(managerDbPath));
  runtime = createShortVideosRuntime({
    ...mediaFixture?.services,
    dbPath, roots: [media], downloadManagerDbPath: managerDbPath, downloadManagerSyncMs: 0,
    downloadManagerUrl: `http://127.0.0.1:${port}`,
    ffmpegPath: path.join(root, "no-ffmpeg"), readJsonBody, sendJson, notFound,
    requireLocalAdmin: () => true,
    requireHostAdministrator(req, res) {
      if (req.headers["x-fixture-role"] === "host") return true;
      sendJson(res, 403, { error: "denied" });
      return false;
    },
    sharedCache: { rootDir: path.join(root, "cache"), scheduleCleanup() {}, touch() {} }
  });
  assertCatalogLookup(dbPath);
  if (mediaFixture) await runtime.start();
  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (mediaFixture && await mediaFixture.handle(req, res, url, runtime)) return;
    if (!await runtime.routeApi(req, res, url)) notFound(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  async function call(action, body, status = 200, admin = true) {
    const url = `http://127.0.0.1:${server.address().port}/api/short-videos/manage/${action}`;
    const response = await fetch(url, {
      method: body ? "POST" : "GET", headers: { "X-Fixture-Role": admin ? "host" : "user", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000)
    });
    const result = await response.json();
    assert.equal(response.status, status, `${action} ${JSON.stringify(result).slice(0, 300)}`);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert(!JSON.stringify(result).includes("FIXTURE_PRIVATE"));
    return result;
  }
  for (const action of ["status", "links", "inspect", "submit", "retry", "sync"]) {
    await call(action, ["status", "links"].includes(action) ? null : {}, 403, false);
  }
  await call("unknown", null, 404);
  await call("links?status=invalid", null, 400);
  await call("links?cursor=invalid", null, 400);
  await call("inspect", { text: "x".repeat(18000) }, 413);
  await call("submit", canonical, 400);
  await call("submit", { url: workUrl + "?x", kind: "video", destination: "local-likes" }, 400);
  await call("submit", { url: profileUrl, kind: "video", destination: "local-likes" }, 400);
  await call("retry", { id: "1" }, 400);
  assert.equal((await call("links")).total, 0);
  const { manager: state, sync } = await call("status");
  assert.equal(state.online, true);
  assert(!("proxy" in state));
  assert.equal(sync.configured, true);
  assert.equal(sync.intervalMs, 0);
  assert.deepEqual(await call("inspect", { text: workUrl }), { ...canonical, existing: null });
  const post = { ...canonical, destination: "local-likes" };
  const responses = await Promise.all([call("submit", post), call("submit", post)]);
  assert(responses.some(item => item.inserted));
  assert.equal((await call("submit", post)).existing.status, "pending");
  assert.equal((await call("links")).total, 1);
  const gallery = parseDouyinShare(`https://www.douyin.com/note/${note}`);
  assert((await call("submit", { ...gallery, destination: "local-likes" })).inserted);
  db = new DatabaseSync(managerDbPath);
  const first = db.prepare("SELECT id,profile_id FROM links WHERE aweme_id = ?").get(id);
  assert.equal(db.prepare("SELECT tab FROM profiles WHERE id = ?").get(first.profile_id).tab, "like");
  assert.equal(db.prepare("SELECT media_type FROM links WHERE aweme_id = ?").get(note).media_type, "gallery");
  assert.equal(db.prepare("SELECT enabled FROM profile_download_queue WHERE profile_id = ?").get(first.profile_id).enabled, 1);
  const profile = await call("inspect", { text: profileUrl });
  assert.equal(profile.kind, "author");
  const collection = await call("submit", { ...profile, max: 50000, full_scan: true });
  assert.equal(collection.jobId, 502);
  assert(collection.queued);
  db.prepare("UPDATE links SET status='failed',last_error='登录已过期，请重新登录 FIXTURE_PRIVATE',attempts=2").run();
  const failed = await call("links?status=failed");
  assert.equal(failed.summary.failed, 2);
  assert.equal(failed.links[0].attempts, 2);
  assert.equal(failed.links[0].reason, "需检查登录");
  assert.equal((await call("inspect", { text: id })).existing.status, "failed");
  assert.equal((await call("retry", { id: first.id })).status, "pending");
  await call("retry", { id: first.id }, 409);
  assert.equal((await call("links?status=failed")).total, 1);

  if (mediaFixture) mediaFixture.finishDownload(db, id, 2);
  else {
    const pathToMedia = path.join(media, `${id}.mp4`);
    fs.writeFileSync(pathToMedia, "temporary fixture bytes");
    db.prepare(`UPDATE links SET status='downloaded',downloaded_at='2026-01-02T03:04:05+08:00',local_file_paths=?,
      desc='本地入库测试',author_nickname='模拟作者',metadata_json='{}' WHERE id=?`).run(JSON.stringify([pathToMedia]), first.id);
  }
  const downloaded = await call(`links?q=${id}`);
  assert.equal(downloaded.links[0].localId, "");
  assert.equal(downloaded.links[0].status, "downloaded");
  assert.equal((await call("inspect", { text: id })).existing.status, "downloaded");
  const batch = await call("sync", {});
  assert.equal(batch.imported, 1, JSON.stringify(batch));
  assert(batch.lastImportAt);
  const synced = await call("links?q=模拟作者");
  assert.equal(synced.summary.all, 1);
  const localId = synced.links[0].localId;
  assert(localId);
  assert.equal((await call("inspect", { text: workUrl })).localId, localId);
  assert.equal((await call("status")).sync.lastRun.state, "ok");
  assert.equal((await call("sync", {})).imported, 0);
  assert.equal((await call("status")).sync.lastImportAt, batch.lastImportAt, "idle polls retain the last import");
  const feed = options => runtime.store.videoDetail(localId, { searchParams: new URLSearchParams(options) });
  assert.equal(feed({ source: "liked", inFeed: "1" })?.video.id, localId);
  assert.equal(feed({ source: "liked", inFeed: "1", media: "gallery" }), null);
  assert.equal(feed({ source: "liked", media: "gallery" })?.video.id, localId);
  const random = await fetch(`http://127.0.0.1:${server.address().port}/api/short-videos?source=liked&entry=random&offset=0&limit=1&stats=0&facets=0&users=0`);
  assert.equal((await random.json()).videos[0].id, localId);
  const listDir = path.join(root, "cache", "short-videos", "lists");
  assert(!fs.existsSync(listDir) || fs.readdirSync(listDir).length === 0, "one-off random offsets must not create cache files");
  const insert = db.prepare(`INSERT INTO links(aweme_id, profile_id, kind, url, status, discovered_at, last_seen_at)
    VALUES(?,?,'video','https://example.invalid/','pending','2026-01-01','2026-01-02')`);
  for (let i = 0; i < 44; i++) insert.run(String(7700000000000000000n + BigInt(i)), first.profile_id);
  const page1 = await call("links");
  const page2 = await call("links?cursor=" + page1.nextCursor);
  const page3 = await call("links?cursor=" + page2.nextCursor);
  assert.equal(page1.summary.all, 46);
  assert.equal(page2.summary, undefined);
  assert.equal(page2.total, 46);
  assert.equal(page3.nextCursor, "");
  assert.equal(new Set([...page1.links, ...page2.links, ...page3.links].map(i => i.id)).size, 46);
  await call("links?status=failed&cursor=" + page1.nextCursor, null, 400);
  if (mediaFixture) {
    const next = parseDouyinShare("7600000000000000003");
    assert((await call("submit", { ...next, destination: "local-likes" })).inserted);
    mediaFixture.finishDownload(db, next.id, 3);
    assert.equal((await call("sync", {})).imported, 1);
    const second = await call("inspect", { text: next.id });
    assert(second.localId);
    await playback.verifyImportedPlayback(`http://127.0.0.1:${server.address().port}`, [localId, second.localId]);
  }
  db.close();
  db = null;
  await manager.stop();
  assert.equal((await call("status")).manager.online, false);
  assert.equal((await call("inspect", { text: id })).localId, localId, "local playback works while offline");
  assert.equal((await call(`links?q=${note}`)).links[0].status, "failed", "the indexed read remains available without HTTP");
  assert.equal((await call(`links?q=${note}&status=pending`)).summary.failed, 1);
  await call("links", null, 503);
  console.log("Short-video management passed isolated Python HTTP import, authorization, cursor paging, retry, scoped resume, SQLite sync and offline checks.");
} finally {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await runtime?.stop();
  await mediaFixture?.stop();
  db?.close();
  await manager.stop();
  assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()));
  assert(path.basename(root).startsWith("fanhao-sv-management-"));
  temp.remove();
}
