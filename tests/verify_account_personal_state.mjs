import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createGalleryMediaService } from "../src/modules/media/server/gallery-media-service.js";
import { DatabaseSync } from "node:sqlite";
import { createServer, request } from "node:http";
import { createRequestHandler } from "../src/platform/server/http-app.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson } from "../src/platform/server/responses.js";
import { createUserStateService } from "../src/modules/fanhao/server/collections/user-state-service.js";
import { createAccountUserStateService } from "../src/modules/fanhao/server/collections/account-user-state-service.js";
import { createFavoriteStateService } from "../src/modules/fanhao/server/collections/favorite-state-service.js";
import { createPlaybackProgressService } from "../src/modules/fanhao/server/playback/playback-progress-service.js";
import { routeUserStateApi } from "../src/modules/fanhao/server/user-state/routes.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-account-personal-state-"));
const dbPath = path.join(root, "account-user-state.sqlite");
const statePath = path.join(root, "user-state.json");
const futurePath = path.join(root, "future.sqlite");
const invalidPath = path.join(root, "invalid.sqlite");
const alice = { id: "alice", username: "ignored", password: "must-never-copy", token: "not-a-state-field" };
const bob = { id: "bob" };
const work1 = { id: "work-1", videos: [{ id: "video-1", type: "video" }] };
const work2 = { id: "work-2", videos: [{ id: "video-2", type: "video" }] };
const library = { worksById: new Map([[work1.id, work1], [work2.id, work2]]), filesById: new Map([...work1.videos, ...work2.videos].map((file) => [file.id, file])) };
const legacy = createUserStateService({ statePath, ensureDataDir: () => {}, warn: (message) => { throw new Error(message); } });
legacy.state.manualCovers[work1.id] = { imageId: "global-cover", updatedAt: "2026-01-01" };
legacy.state.favorites[work2.id] = { folderId: "default", createdAt: "2026-01-01" };
legacy.state.progress["video-2"] = { workId: work2.id, position: 8, duration: 80, updatedAt: "2026-01-01" };
legacy.save();
let service;
let observer;
let second;
const otherServices = [];

function createServices(stateService) {
  const favorites = createFavoriteStateService({
    createId: (prefix, name) => `${prefix}-${name}`,
    defaultFavoriteFolderId: "default", defaultFavoriteFolderName: "默认收藏", maxFavoriteFolders: 32,
    getLibrary: () => library, getUserState: stateService.state, userStateService: stateService
  });
  const playback = createPlaybackProgressService({
    getLibrary: () => library, publicFavoriteSummary: favorites.publicFavoriteSummary,
    recentWatchedDays: 7, getUserState: stateService.state, userStateService: stateService
  });
  return { favorites, playback };
}

async function verifyOverlappingProgress(scope, playback) {
  const endpoint = "/api/progress/video-1";
  const galleryId = "episode-1";
  const galleryMediaService = createGalleryMediaService({
    getImageLibraryIndex: () => ({ mediaItems: [{ id: galleryId, mediaKind: "tv", relativePath: "synthetic.mp4", size: 128 }] }),
    safeChildPath: (_root, relative) => relative, safeStat: () => assert.fail("gallery progress must never probe a path"),
    normalizeExt: () => ".mp4", directVideoExts: new Set([".mp4"])
  });
  const resolver = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8")
    .match(/^function resolvePlayableVideoFile\([^]*?^\}/m)[0];
  const resolvePlayableVideoFile = vm.runInNewContext("(" + resolver + ")", { library, galleryMediaService });
  const empty = () => {};
  let arrived;
  const server = createServer(createRequestHandler({
    attachAccessAnalytics: empty, attachAccessLogger: empty, requestCorsOrigin: () => "", routeAuth: () => false,
    requestAuthState(req) {
      const id = req.headers["x-fixture-user"];
      return { allowed: true, user: id ? { id } : null };
    },
    runForUser: scope.runForUser, sendJson,
    routeApi(req, res, url) {
      if (req.headers["x-fixture-split"]) req.once("data", () => arrived.resolve(req.complete));
      return routeUserStateApi(req, res, url, { library, playbackProgressService: playback,
        readJsonBody, resolvePlayableVideoFile, sendJson });
    }
  }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  function post(user, body, { split = false, chunked = false, video = endpoint, checkpoint } = {}) {
    const bytes = Buffer.from(JSON.stringify(body));
    const done = Promise.withResolvers();
    const req = request({ host: "127.0.0.1", port: server.address().port, path: video, method: "POST", agent: false,
      headers: { "Content-Type": "application/json", "X-Fixture-User": user,
        ...(checkpoint && { "X-FanHao-Progress-Checkpoint": checkpoint }),
        ...(!chunked && { "Content-Length": bytes.length }), ...(split && { "X-Fixture-Split": "1" }) }
    }, async res => {
      try {
        const reply = await readJsonBody(res);
        done.resolve({ status: res.statusCode, ...reply });
      } catch (error) { done.reject(error); }
    });
    req.on("error", done.reject);
    req.setTimeout(5000, () => req.destroy(new Error("progress fixture timed out")));
    if (split) req.write(bytes.subarray(0, -1));
    else req.end(bytes);
    return { done: done.promise, finish: () => req.end(bytes.subarray(-1)) };
  }
  const report = (session, sequence, position, fields = {}) => ({ workId: work1.id, duration: 120, position,
    ...(session && { progressOrder: { sessionId: session.repeat(32), sequence } }), ...fields });
  const slow = report("a", 1, 82.25);
  const fresh = report("b", 1, 96.5);
  const gallery = { gallery: true };
  const slowEpisode = { ...slow, workId: galleryId }, freshEpisode = { ...fresh, workId: galleryId };
  try {
    for (const [name, first, next, expected, options = {}] of [
      ["new-page", slow, fresh, 96.5],
      // Both requests must identify the same resolved gallery video. Arbitrary
      // work IDs also normalize to null and must never become a shared scope.
      ["gallery", slowEpisode, freshEpisode, 96.5, gallery],
      ["gallery-reset", slowEpisode, report("b", 1, 0, { workId: galleryId, resetAtStart: true }), 0, gallery],
      ["gallery-unowned", { ...slow, workId: "" }, { ...fresh, workId: "" }, 82.25, gallery],
      ["gallery-missing", { ...slow, workId: undefined }, freshEpisode, 82.25, gallery],
      ["gallery-wrong", slowEpisode, { ...fresh, workId: "other" }, 82.25, gallery],
      ["gallery-coerced", { ...slow, workId: [galleryId] }, freshEpisode, 82.25, gallery],
      ["gallery-foreign", slow, fresh, 82.25, gallery],
      ["ordinary-file", { ...slow, workId: "video-1" }, { ...fresh, workId: "video-1" }, 82.25],
      ["guest-rewind", slow, report("b", 1, 21.5), 21.5, { guest: true, chunked: true }],
      ["reset", slow, report("b", 1, 0, { resetAtStart: true }), 0],
      ["same-session", slow, report("a", 2, 96.5), 96.5],
      ["higher-sequence", report("b", 2, 82.25), fresh, 82.25],
      ["other-owner", slow, fresh, 82.25, { other: true }],
      ["other-work", slow, { ...fresh, workId: work2.id }, 82.25],
      ["other-video", slow, { ...fresh, workId: work2.id }, 82.25, { video: "/api/progress/video-2" }],
      ["invalid", slow, { ...fresh, duration: 0 }, 82.25, { status: 400 }],
      ["startup-zero", slow, report("b", 1, 0), 82.25],
      ["legacy-first", report("", 0, 82.25), fresh, 82.25],
      ["legacy-last", slow, report("", 0, 96.5), 82.25]
    ]) {
      const user = options.guest ? "" : "overlap-" + name;
      const scoped = fn => scope.runForUser(user ? { id: user } : null, fn);
      arrived = Promise.withResolvers();
      const videoId = options.gallery ? galleryId : "video-1";
      const video = "/api/progress/" + videoId;
      const delayed = post(user, first, { split: true, chunked: options.chunked, video });
      // The first request is already reading its body. Withhold the final byte
      // until the second connection has committed and returned its response.
      assert.equal(await Promise.race([arrived.promise, delayed.done]), false);
      const saved = await post(options.other ? "second-owner" : user, next, { video, ...options }).done;
      assert.equal(saved.status, options.status || 200, name);
      const revision = scoped(scope.revision);
      delayed.finish();
      const late = await delayed.done;
      assert.equal(late.status, 200, name);
      assert.equal(late.progress.position, expected, name + ": a late body must respect the accepted order");
      assert.equal(scoped(() => playback.getVideoProgress(videoId).position), expected, name);
      const superseded = ["new-page", "guest-rewind", "reset", "gallery", "gallery-reset"].includes(name);
      assert.equal(late.progressSuperseded, superseded ? true : undefined, name);
      if (superseded) {
        assert.equal(scoped(scope.revision), revision, name + ": superseded reads must not persist");
        assert.deepEqual(late.progress, saved.progress);
        if (options.gallery) assert.equal(late.progress.workId, null);
        assert.equal(Object.hasOwn(late.progress, "progressOrder"), false);
      }
      const later = await post(user, report("a", 3, 35.5, { workId: options.gallery ? galleryId : work1.id }), { video }).done;
      assert.equal(later.progress.position, 35.5, name + ": a subsequent seek must still be allowed");
    }
    // The idle/teardown copy can start after a different page's save.
    // Order the three HTTP arrivals independently of all six completions.
    const key = "a".repeat(32) + ":1";
    for (const order of ["012", "021", "102", "120", "201", "210", "seek", "foreign", "invalid"]) {
      const user = "copies-" + order;
      const retry = order === "foreign" ? report("c", 2, 82.25) : report("a", 2, 82.25);
      const marker = order === "seek" ? "a".repeat(32) + ":2" : order === "invalid" ? "invalid" : key;
      const requests = [];
      for (const [body, checkpoint] of [[slow, key], [fresh, null], [retry, marker]]) {
        arrived = Promise.withResolvers();
        const pending = post(user, body, { split: true, checkpoint });
        assert.equal(await Promise.race([arrived.promise, pending.done]), false);
        requests.push(pending);
      }
      const same = /^\d{3}$/.test(order);
      for (const slot of same ? order : "120") {
        requests[slot].finish();
        const result = await requests[slot].done;
        assert.equal(result.status, 200);
        if (same && slot !== "1" && order.indexOf(slot) > order.indexOf("1")) {
          assert.equal(result.progressSuperseded, true, order + ": late copies settle without rewriting the frame");
        }
      }
      const stored = scope.runForUser({ id: user }, () => playback.getVideoProgress("video-1"));
      assert.equal(stored.position, same ? 96.5 : 82.25, order + ": only matching copies retain the first arrival");
      const later = await post(user, report("a", 3, 82.25), { checkpoint: key }).done;
      assert.equal(later.progress.position, 82.25, order + ": a completed group cannot own a later arrival");
    }
    console.log("PASS overlapping video progress across real split HTTP requests");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

async function verifyGuestProgressPersistence() {
  const progressPath = path.join(root, "guest-playback.json");
  let failWrite = false, writeAttempts = 0;
  const guest = createUserStateService({ statePath: progressPath, warn() {}, ensureDataDir() {
    writeAttempts++;
    if (failWrite) throw Object.assign(new Error("fixture unavailable"), { code: "ENOSPC" });
  } });
  const scope = createAccountUserStateService({ dbPath, legacyStateService: guest });
  const { playback } = createServices(scope);
  const videoId = work1.videos[0].id;
  const sessionId = "8".repeat(32);
  const checkpoint = (position, sequence, intent = {}) => ({ workId: work1.id, position, duration: 120,
    ...(sequence ? { progressOrder: { sessionId, sequence } } : {}), ...intent });
  const post = (body, progressService = playback) => scope.runAsGuest(async () => {
    let reply;
    assert(await routeUserStateApi({ method: "POST" }, {}, new URL(`http://fixture/api/progress/${videoId}`), {
      library, playbackProgressService: progressService, readJsonBody: async () => body,
      resolvePlayableVideoFile: id => library.filesById.get(id),
      sendJson(_res, status, response) { reply = { status, response }; }
    }));
    return reply;
  });
  const reload = () => {
    const restored = createUserStateService({ statePath: progressPath, ensureDataDir() {} });
    restored.load();
    return restored;
  };
  try {
    guest.state.progress[videoId] = { workId: work1.id, position: 0, duration: 120, updatedAt: "2026-01-01" };
    guest.save({ strict: true });
    const writes = [[checkpoint(0), null], [checkpoint(35, 1), 35], [checkpoint(75, 2), 75],
      [checkpoint(67), 67], [checkpoint(0, 3, { resetAtStart: true }), 0]];
    for (const [body, position] of writes) {
      const prior = playback.getWorkProgress(work1);
      const revision = guest.revision();
      const disk = fs.readFileSync(progressPath, "utf8");
      failWrite = true;
      assert.deepEqual(await post(body), { status: 503, response: { error: "播放进度保存失败，请重试" } },
        "the progress API must not acknowledge a failed persist");
      assert.equal(guest.revision(), revision);
      assert.deepEqual(playback.getWorkProgress(work1), prior);
      assert.deepEqual(guest.state.progress, reload().state.progress, "the failed write must not change progress or its receipt in memory");
      assert.equal(fs.readFileSync(progressPath, "utf8"), disk);
      failWrite = false;
      const attempts = writeAttempts;
      const recovered = await post(body);
      assert.equal(recovered.status, 200);
      assert.equal(recovered.response.progress?.position ?? null, position);
      const saved = reload().state.progress;
      if (position === null) assert.equal(Object.hasOwn(saved, videoId), false, "legacy zero must delete the old unmarked row");
      else assert.equal(saved[videoId].position, position);
      assert.equal(writeAttempts, attempts + 1, "the exact failed checkpoint must reach storage on retry");
    }

    // Model an acknowledged-to-storage reset whose HTTP response was lost.
    const restored = reload();
    const restarted = createPlaybackProgressService({ getLibrary: () => library,
      publicFavoriteFolders: () => [], userState: restored.state, userStateService: restored });
    const committed = fs.readFileSync(progressPath, "utf8");
    const revision = restored.revision();
    for (const request of [checkpoint(0, 3, { resetAtStart: true }), checkpoint(75, 2), checkpoint(0)]) {
      const reply = await post(request, restarted);
      assert.equal(reply.status, 200);
      assert.equal(reply.response.progress.position, 0);
      assert.equal(restored.revision(), revision, "committed duplicates, stale reports and legacy startup zero must remain read-only");
    }
    assert.equal(fs.readFileSync(progressPath, "utf8"), committed);
  } finally {
    scope.close();
    if (fs.existsSync(progressPath)) fs.unlinkSync(progressPath);
  }
}

try {
  await verifyGuestProgressPersistence();
  const legacyPlayback = createPlaybackProgressService({ getLibrary: () => library, publicFavoriteFolders: () => [],
    recentWatchedDays: 7, userState: legacy.state, userStateService: legacy });
  assert.equal(legacyPlayback.getWorkProgress(work2).position, 8, "Legacy fixed userState injection stopped working");
  service = createAccountUserStateService({ dbPath, legacyStateService: legacy });
  const { favorites, playback } = createServices(service);
  assert.strictEqual(service.state(), legacy.state);
  assert.equal(fs.existsSync(dbPath), false, "Guest reads must not create an account database");
  assert.equal(favorites.isFavoriteWork(work2.id), true);
  assert.equal(playback.getWorkProgress(work2).position, 8);
  const beforeLegacy = fs.readFileSync(statePath, "utf8");
  const guestStamp = service.revision();

  const aliceStamp = service.runForUser(alice, () => {
    assert.deepEqual(Object.keys(service.state()).sort(), ["favoriteFolders", "favorites", "progress"]);
    assert.equal(favorites.isFavoriteWork(work2.id), false);
    assert.equal(playback.getWorkProgress(work2), null);
    return service.revision();
  });
  const bobStamp = service.runForUser(bob, () => service.revision());
  assert.equal(new Set([guestStamp, aliceStamp, bobStamp]).size, 3, "Equal revisions must retain owner identity");
  assert.throws(() => service.runForUser({ id: 123 }, () => {}), /Invalid trusted account id/);
  assert.throws(() => service.runForUser({ id: " " }, () => {}), /Invalid trusted account id/);

  let folderId;
  service.runForUser(alice, () => {
    folderId = favorites.createFavoriteFolder("  Alice   folder  ").id;
    favorites.toggleFavorite(work1.id, { folderId });
    playback.saveVideoProgress("video-1", { workId: work1.id, position: 35, duration: 100 });
    assert.equal(favorites.publicFavoriteForWork(work1.id).folderName, "Alice folder");
    assert.equal(service.normalizeFavoriteRecord({ folderId }).folderId, folderId);
    assert.equal(service.normalizeFavorites({ [work1.id]: { folderId } })[work1.id].folderId, folderId);
    assert.equal(service.normalizeFavoriteFolderId("toString"), "default", "Inherited object properties are not folders");
    assert.equal(playback.getWorkProgress(work1).position, 35);
    assert.equal(playback.saveVideoProgress("video-1", { workId: work1.id, position: 0, duration: 100 }).position, 35);
  });
  service.runForUser(bob, () => {
    assert.equal(favorites.publicFavoriteFolders().length, 1);
    assert.equal(service.normalizeFavoriteFolderId(folderId), "default");
    favorites.toggleFavorite(work2.id, { folderId });
    assert.equal(favorites.publicFavoriteForWork(work2.id).folderId, "default");
    playback.saveVideoProgress("video-1", { workId: work1.id, position: 79, duration: 100 });
    assert.equal(playback.getWorkProgress(work1).position, 79);
  });
  for (const [user, position] of [[alice, 35], [bob, 79], [alice, 35]]) service.runForUser(user, () => {
    assert.equal(playback.getWorkProgress(work1).position, position, "Shared work object cache leaked another owner's progress");
    assert.deepEqual(playback.historyWorks().map((work) => work.id), [work1.id]);
    const knownWork = library.worksById.has;
    let favoriteChecks = 0;
    library.worksById.has = function (id) { favoriteChecks++; return knownWork.call(this, id); };
    try {
      const summary = playback.userStateSummary();
      assert.equal(summary.favoriteCount, 1);
      assert.equal(summary.favoriteFolders.find(folder => folder.id === (user === alice ? folderId : "default"))?.count, 1);
      assert.equal(favoriteChecks, 1, "the overview count and folder counts must share each favorite membership lookup");
    } finally {
      delete library.worksById.has;
    }
  });
  assert.equal(fs.readFileSync(statePath, "utf8"), beforeLegacy, "Account writes changed the legacy file");
  assert.equal(playback.getWorkProgress(work1), null);
  assert.equal(favorites.isFavoriteWork(work1.id), false);

  let resume;
  const bodyReady = new Promise((resolve) => { resume = resolve; });
  const pendingAlice = service.runForUser(alice, async () => {
    assert.equal(playback.getWorkProgress(work1).position, 35);
    await bodyReady;
    favorites.toggleFavorite(work2.id);
    playback.saveVideoProgress("video-2", { workId: work2.id, position: 22, duration: 80 });
    assert.equal(playback.userStateSummary().favoriteCount, 2);
    return service.revision();
  });
  service.runForUser(bob, () => {
    favorites.toggleFavorite(work1.id);
    assert.equal(playback.getWorkProgress(work2), null);
  });
  resume();
  assert.equal(JSON.parse(await pendingAlice)[0], alice.id, "Awaited request changed account scope");
  service.runForUser(bob, () => assert.equal(playback.getWorkProgress(work2), null));

  let continueSameOwner;
  const sameOwnerWait = new Promise((resolve) => { continueSameOwner = resolve; });
  const delayedAlice = service.runForUser(alice, async () => {
    await sameOwnerWait;
    favorites.moveFavoriteToFolder(work2.id, folderId);
  });
  service.runForUser(alice, () => playback.saveVideoProgress("video-1", { workId: work1.id, position: 41, duration: 100 }));
  continueSameOwner();
  await delayedAlice;
  service.runForUser(alice, () => {
    assert.equal(playback.getWorkProgress(work1).position, 41, "Delayed same-owner mutation lost an earlier update");
    assert.equal(favorites.publicFavoriteForWork(work2.id).folderId, folderId);
  });
  await service.runForUser(alice, async () => {
    await service.runAsGuest(async () => {
      await Promise.resolve();
      assert.strictEqual(service.state(), legacy.state);
    });
    assert.equal(JSON.parse(service.revision())[0], alice.id);
  });

  observer = new DatabaseSync(dbPath);
  const rows = observer.prepare("SELECT * FROM account_user_state ORDER BY account_id").all();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual(Object.keys(JSON.parse(row.state_json)).sort(), ["favoriteFolders", "favorites", "progress"]);
    assert(!/must-never-copy|not-a-state-field|global-cover|manualCovers|username/.test(row.state_json));
  }

  observer.exec(`CREATE TRIGGER reject_personal_update BEFORE UPDATE ON account_user_state
    BEGIN SELECT RAISE(ABORT, 'fixture persistence failure'); END;`);
  service.runForUser(alice, () => {
    const committed = JSON.stringify(service.state());
    const stateReference = service.state();
    assert.throws(() => favorites.toggleFavorite(work1.id), /fixture persistence failure/);
    assert.throws(() => favorites.toggleFavorite(work1.id, { operationId: "a".repeat(32) }), /fixture persistence failure/);
    assert.equal(JSON.stringify(stateReference), committed, "Failed favorite write remained visible in memory");
    assert.equal(favorites.isFavoriteWork(work1.id), true);
    assert.throws(() => playback.saveVideoProgress("video-1", { workId: work1.id, position: 99, duration: 100 }), /fixture persistence failure/);
    assert.equal(playback.getWorkProgress(work1).position, 41, "Failed progress write polluted cached progress");
    assert.equal(JSON.stringify(service.state()), committed);
  });
  observer.exec("DROP TRIGGER reject_personal_update;");

  second = createAccountUserStateService({ dbPath, legacyStateService: legacy });
  const other = createServices(second);
  service.runForUser(alice, () => {
    const committed = service.state();
    second.runForUser(alice, () => other.playback.saveVideoProgress("video-1", { workId: work1.id, position: 57, duration: 100 }));
    assert.throws(() => favorites.toggleFavorite(work1.id), (error) => error.statusCode === 409);
    assert.equal(committed.favorites[work1.id].folderId, folderId, "Conflicting write did not roll back its own mutation");
    assert.equal(playback.getWorkProgress(work1).position, 57, "Conflict retry did not reload the committed state");
  });
  await Promise.resolve();
  second.runForUser(alice, () => other.playback.saveVideoProgress("video-1", { workId: work1.id, position: 63, duration: 100 }));
  await Promise.resolve();
  service.runForUser(alice, () => assert.equal(playback.getWorkProgress(work1).position, 63, "Next turn retained another connection's stale state"));

  const oldStamp = service.runForUser(alice, () => service.revision());
  legacy.state.manualCovers[work1.id].imageId = "updated-global-cover";
  legacy.save();
  assert.notEqual(service.runForUser(alice, () => service.revision()), oldStamp, "Global cover revision must invalidate account responses");
  for (let index = 0; index < 40; index += 1) service.runForUser({ id: `cache-${index}` }, () => service.state());
  service.runForUser(alice, () => assert.equal(playback.getWorkProgress(work1).position, 63, "LRU reload lost saved progress"));
  const folderOwner = { id: "folder-persistence" };
  let deletedFolderId, survivingFolderId, originalFavoriteTime;
  service.runForUser(folderOwner, () => {
    deletedFolderId = favorites.createFavoriteFolder("Folder before restart").id;
    favorites.toggleFavorite(work1.id, { folderId: deletedFolderId });
    originalFavoriteTime = service.state().favorites[work1.id].createdAt;
    playback.saveVideoProgress("video-1", { workId: work1.id, position: 17, duration: 100 });
    service.state().favorites["hidden-work"] = { folderId: deletedFolderId, createdAt: "2024-01-01" };
    service.save();
    favorites.renameFavoriteFolder(deletedFolderId, "Renamed before restart");
  });
  second.runForUser(folderOwner, () => assert.equal(other.favorites.publicFavoriteFolders().find((folder) => folder.id === deletedFolderId).name, "Renamed before restart"));
  service.runForUser(folderOwner, () => {
    assert.equal(favorites.deleteFavoriteFolder(deletedFolderId).movedCount, 2);
    survivingFolderId = favorites.createFavoriteFolder("Surviving folder").id;
    favorites.renameFavoriteFolder(survivingFolderId, "Renamed survives restart");
    favorites.toggleFavorite(work2.id, { folderId: survivingFolderId });
  });
  service.close();
  service = createAccountUserStateService({ dbPath, legacyStateService: legacy });
  const restarted = createServices(service);
  service.runForUser(alice, () => {
    assert.equal(restarted.playback.getWorkProgress(work1).position, 63);
    assert.equal(restarted.favorites.publicFavoriteForWork(work2.id).folderId, folderId);
  });
  service.runForUser(bob, () => assert.equal(restarted.playback.getWorkProgress(work1).position, 79));
  service.runForUser(folderOwner, () => {
    assert(!Object.hasOwn(service.state().favoriteFolders, deletedFolderId));
    assert.equal(service.state().favoriteFolders[survivingFolderId].name, "Renamed survives restart");
    assert.equal(service.state().favorites[work1.id].folderId, "default");
    assert.equal(service.state().favorites[work1.id].createdAt, originalFavoriteTime);
    assert.deepEqual(service.state().favorites["hidden-work"], { folderId: "default", createdAt: "2024-01-01" });
    assert.equal(restarted.favorites.publicFavoriteForWork(work2.id).folderId, survivingFolderId);
    assert.equal(restarted.playback.getWorkProgress(work1).position, 17);
  });
  assert.equal(legacy.state.manualCovers[work1.id].imageId, "updated-global-cover");

  const guestFolder = restarted.favorites.createFavoriteFolder("Guest strict folder");
  restarted.favorites.moveFavoriteToFolder(work2.id, guestFolder.id);
  restarted.favorites.renameFavoriteFolder(guestFolder.id, "Guest renamed");
  legacy.state.favorites[work1.id] = { ...legacy.state.favorites[work2.id], folderId: "default" };
  legacy.save({ strict: true });
  const equalTimestampOrder = restarted.favorites.favoriteWorks().map(work => work.id);
  assert.deepEqual(equalTimestampOrder, [work2.id, work1.id]);
  assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).favoriteFolders[guestFolder.id].name, "Guest renamed");
  const guestCommitted = fs.readFileSync(statePath, "utf8");
  const guestFolderSnapshot = JSON.stringify(legacy.state.favoriteFolders);
  const guestFavoritesSnapshot = JSON.stringify(legacy.state.favorites);
  const guestProgressSnapshot = JSON.stringify(legacy.state.progress);
  const guestRevision = legacy.revision();
  const originalRename = fs.renameSync;
  const replayedToggle = { operationId: "a".repeat(32) };
  try {
    fs.renameSync = (source, target) => {
      if (path.resolve(target) !== statePath) return originalRename(source, target);
      // Model unrelated shared metadata changing while the file replacement fails.
      legacy.state.manualCovers[work1.id].imageId = "parallel-cover-change";
      throw Object.assign(new Error("fixture guest replacement failure"), { code: "EACCES" });
    };
    for (const operation of [() => restarted.favorites.renameFavoriteFolder(guestFolder.id, "Must roll back"),
      () => restarted.favorites.deleteFavoriteFolder(guestFolder.id),
      () => restarted.favorites.toggleFavorite(work2.id),
      () => restarted.favorites.toggleFavorite(work2.id, replayedToggle)]) {
      assert.throws(operation, /fixture guest replacement failure/);
      assert.equal(fs.readFileSync(statePath, "utf8"), guestCommitted, "Failed atomic replacement damaged the legacy file");
      assert.equal(JSON.stringify(legacy.state.favoriteFolders), guestFolderSnapshot);
      assert.equal(JSON.stringify(legacy.state.favorites), guestFavoritesSnapshot);
      assert.deepEqual(restarted.favorites.favoriteWorks().map(work => work.id), equalTimestampOrder);
      assert.equal(JSON.stringify(legacy.state.progress), guestProgressSnapshot);
      assert.equal(Object.hasOwn(legacy.state, "favoriteToggleReceipts"), false, "a failed guest mutation must not mark the request committed");
      assert.equal(legacy.state.manualCovers[work1.id].imageId, "parallel-cover-change", "Folder rollback overwrote unrelated media state");
      assert.equal(legacy.revision(), guestRevision, "Failed strict save published a new revision");
      assert.equal(fs.readdirSync(root).filter((name) => name.endsWith(".tmp")).length, 0, "Failed save left temporary files");
    }
  } finally { fs.renameSync = originalRename; }
  assert.equal(restarted.favorites.deleteFavoriteFolder(guestFolder.id).movedCount, 1);
  assert.equal(legacy.state.favorites[work2.id].folderId, "default");
  const guestAfterDelete = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert(!Object.hasOwn(guestAfterDelete.favoriteFolders, guestFolder.id));
  assert.equal(guestAfterDelete.favorites[work2.id].createdAt, JSON.parse(guestFavoritesSnapshot)[work2.id].createdAt);

  const orderedOwner = { id: "ordered-web-playback" };
  const sessionId = "9".repeat(32);
  const report = (sequence, position, intent = {}) => ({
    workId: work1.id, position, duration: 120, progressOrder: { sessionId, sequence }, ...intent
  });
  const checkOrderedProgress = () => {
    const save = (body) => restarted.playback.saveVideoProgress("video-1", body);
    assert.equal(save(report(2, 77)).position, 77);
    const revision = service.revision();
    assert.equal(save(report(1, 23)).position, 77, "an older report from this player must return the committed checkpoint");
    assert.equal(save(report(2, 24)).position, 77, "replaying a sequence must not replace the checkpoint");
    assert.equal(service.revision(), revision, "stale reports must not invalidate list revisions");
    assert.equal(save({ workId: work1.id, position: 0, duration: 120 }).position, 77, "legacy startup zero remains a no-op");
    assert.equal(save({ workId: work1.id, position: 76, duration: 120 }).position, 76, "legacy positive checkpoints still apply");
    assert.equal(save(report(1, 23)).position, 76, "legacy updates must not drop the current producer's receipt");
    for (const invalid of [report(-1, 77), report(Number.MAX_SAFE_INTEGER + 1, 77),
      report(3, 77, { progressOrder: { sessionId: "invalid", sequence: 3 } }), report(3, 77, { resetAtStart: true }),
      report(3, "0", { resetAtStart: true }),
      { position: 0, duration: 120, resetAtStart: true }]) {
      assert.throws(() => save(invalid), { statusCode: 400 });
    }
    assert.equal(save(report(3, 55)).position, 55, "a newer intentional backwards seek is valid");
    assert.equal(save(report(4, 0, { resetAtStart: true })).position, 0);
    assert.equal(save(report(3, 55)).position, 0, "late playback must not undo the explicit reset");
    assert.equal(save(report(5, 0)).position, 0, "unmarked zero must retain the deliberate zero checkpoint");
    assert(restarted.playback.historyWorks().some((work) => work.id === work1.id), "a deliberate reset must retain watch history");
  };
  checkOrderedProgress();
  service.runForUser(orderedOwner, checkOrderedProgress);

  const replayOwner = { id: "favorite-replay" };
  const racingOwner = { id: "favorite-replay-other-connection" };
  const toggle = restarted.favorites.toggleFavorite;
  assert.equal(toggle(work2.id, replayedToggle).favorite, false, "the guest retry can commit after a failed save");
  service.runForUser(replayOwner, () => {
    const initialToggle = toggle(work2.id, replayedToggle);
    assert.equal(initialToggle.favorite, true, "the same operation ID is independent in another account");
    const stamp = service.revision();
    assert.deepEqual(toggle(work2.id, replayedToggle), initialToggle);
    assert.equal(service.revision(), stamp, "replayed toggles do not write a new revision");
    assert.throws(() => toggle(work1.id, replayedToggle), { statusCode: 409 });
    assert.throws(() => toggle(work2.id, { ...replayedToggle, folderId: "default" }), { statusCode: 409 });
    assert.throws(() => toggle(work2.id, { operationId: "invalid" }), { statusCode: 400 });
    assert.equal(service.revision(), stamp);
    assert.equal(toggle(work2.id, { operationId: "b".repeat(32) }).favorite, false);
    assert.equal(toggle(work2.id, replayedToggle).favorite, false, "the old replay returns the newer authoritative state");
  });
  service.runForUser(racingOwner, () => {
    assert.equal(restarted.favorites.isFavoriteWork(work2.id), false);
    const fromOtherConnection = second.runForUser(racingOwner, () => other.favorites.toggleFavorite(work2.id, replayedToggle));
    assert.deepEqual(toggle(work2.id, replayedToggle), fromOtherConnection,
      "a revision conflict caused by another connection committing this operation returns its resulting state");
  });

  const reloadedGuest = createUserStateService({ statePath, ensureDataDir() {} });
  reloadedGuest.load();
  const reloadedScope = createAccountUserStateService({ dbPath, legacyStateService: reloadedGuest });
  otherServices.push(reloadedScope);
  const { playback: reloadedPlayback, favorites: reloadedFavorites } = createServices(reloadedScope);
  const checkReloaded = () => {
    const persisted = reloadedPlayback.getVideoProgress("video-1");
    assert.equal(persisted.position, 0);
    assert.equal(Object.hasOwn(persisted, "progressOrder"), false, "public progress must not expose producer metadata");
    assert.deepEqual(reloadedPlayback.saveVideoProgress("video-1", report(3, 55)), persisted, "receipt survives a fresh guest/account reader");
  };
  checkReloaded();
  reloadedScope.runForUser(orderedOwner, checkReloaded);
  assert.equal(reloadedFavorites.toggleFavorite(work2.id, replayedToggle).favorite, false, "guest favorite replay survives reload");
  reloadedScope.runForUser(replayOwner, () => {
    assert.equal(reloadedFavorites.toggleFavorite(work2.id, replayedToggle).favorite, false, "account favorite replay survives reload");
    assert.equal(reloadedFavorites.toggleFavorite(work2.id).favorite, true, "legacy unkeyed requests continue to toggle");
  });

  await verifyOverlappingProgress(service, restarted.playback);
  const future = new DatabaseSync(futurePath);
  future.exec("PRAGMA user_version=99;");
  future.close();
  const futureService = createAccountUserStateService({ dbPath: futurePath, legacyStateService: legacy });
  otherServices.push(futureService);
  assert.throws(() => futureService.runForUser(alice, () => futureService.state()), /newer than/);
  assert.strictEqual(futureService.state(), legacy.state);

  const invalidService = createAccountUserStateService({ dbPath: invalidPath, legacyStateService: legacy });
  otherServices.push(invalidService);
  invalidService.runForUser(alice, () => invalidService.state());
  const invalidDb = new DatabaseSync(invalidPath);
  invalidDb.prepare("INSERT INTO account_user_state VALUES(?, 1, ?)").run(alice.id, "not json");
  invalidDb.close();
  await Promise.resolve();
  assert.throws(() => invalidService.runForUser(alice, () => invalidService.state()), SyntaxError);
  assert.strictEqual(invalidService.state(), legacy.state);

  console.log("Account personal state fixtures passed: owner isolation, async scopes, caches, persistence conflicts and rollback, restart, legacy compatibility.");
} finally {
  second?.close();
  observer?.close();
  service?.close();
  for (const item of otherServices) item.close();
  for (const target of [statePath, ...[dbPath, futurePath, invalidPath].flatMap((file) => [file, `${file}-wal`, `${file}-shm`])]) {
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }
  fs.rmdirSync(root);
}
