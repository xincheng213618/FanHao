import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAccountLibraryFixture } from "./fixtures/account-library.mjs";
import { createUserStateService } from "../src/modules/fanhao/server/collections/user-state-service.js";

const fixture = createAccountLibraryFixture();
const base = await fixture.listen();
const password = "Personal-library-fixture-123";

async function api(route, { token, cookie, body, method = body ? "POST" : "GET", headers = {} } = {}) {
  const response = await fetch(base + route, { method, headers: {
    Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}),
    ...(body ? { "Content-Type": "application/json" } : {}), ...headers
  }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}
async function good(route, options) {
  const result = await api(route, options);
  assert.equal(result.status, options?.expectedStatus || 200, `${route}: ${JSON.stringify(result.body)}`);
  return result;
}
const items = (payload) => payload.work ? [payload.work] : payload.works || [];
const item = (payload, id) => items(payload).find((work) => work.id === id);
const workIds = (payload) => items(payload).map((work) => work.id).sort();
const owner = (account) => account ? `account:${account.user.id}` : "guest";
const options = (account) => ({ token: account?.token });

try {
  const status = (await good("/api/accounts/status")).body;
  assert.equal(status.invitationRequired, false);
  assert.equal(status.registrationEnabled, true);
  const alice = (await good("/api/accounts/register", { expectedStatus: 201, body: { username: "personal-alice", password, client: "android" } })).body;
  const bob = (await good("/api/accounts/register", { expectedStatus: 201, body: { username: "personal-bob", password, client: "android" },
    headers: { "X-FanHao-Account-Owner": owner(alice) } })).body;
  for (const account of [alice, bob]) {
    const initial = (await good("/api/library", options(account))).body.user;
    assert.equal(initial.favoriteCount, 0, "New accounts must not inherit guest favorites");
    assert.equal(initial.historyCount, 0, "New accounts must not inherit guest history");
  }
  const aliceFolder = (await good("/api/favorite-folders", { ...options(alice), body: { name: "Alice private folder" } })).body.folder.id;
  const bobFolder = (await good("/api/favorite-folders", { ...options(bob), body: { name: "Bob private folder" } })).body.folder.id;
  await good("/api/favorites/101", { ...options(alice), body: { folderId: aliceFolder } });
  await good("/api/progress/v101", { ...options(alice), body: { workId: "101", position: 41, duration: 120 } });
  await good("/api/favorites/102", { ...options(bob), body: { folderId: bobFolder } });
  await good("/api/progress/v102", { ...options(bob), body: { workId: "102", position: 72, duration: 120 } });
  const stampA = fixture.scoped.runForUser(alice.user, () => JSON.parse(fixture.scoped.revision()));
  const stampB = fixture.scoped.runForUser(bob.user, () => JSON.parse(fixture.scoped.revision()));
  assert.equal(stampA[1], stampB[1], "Exercise accounts with equal persisted revisions");
  assert.notEqual(stampA[0], stampB[0]);

  const allRoutes = ["/api/works?sort=title", "/api/search?q=ABC&sort=title", "/api/people/p1?sort=title",
    "/api/rankings/works?key=all", "/api/studios/1?sort=title", "/api/code-prefixes/ABC?sort=title"];
  const savedAlicePage = fixture.scoped.runForUser(alice.user, () => fixture.query.listPayload(new URL(base + allRoutes[0])));
  const savedAliceText = JSON.stringify(savedAlicePage);
  fixture.scoped.runForUser(alice.user, () => assert.strictEqual(fixture.query.listPayload(new URL(base + allRoutes[0])), savedAlicePage, "Repeated same-owner request did not exercise a warm page cache"));
  const expected = [
    { account: alice, id: "101", position: 41, folder: aliceFolder, folderName: "Alice private folder" },
    { account: bob, id: "102", position: 72, folder: bobFolder, folderName: "Bob private folder" },
    { account: null, id: "101", position: 12, folder: "default", folderName: "默认收藏" }
  ];
  for (let cycle = 0; cycle < 2; cycle += 1) for (const current of expected) {
    const auth = options(current.account);
    const otherId = current.id === "101" ? "102" : "101";
    const library = await good("/api/library", auth);
    assert.equal(library.headers.get("x-fanhao-account-owner"), owner(current.account));
    assert.equal(library.headers.get("cache-control"), "no-store");
    assert.equal(library.body.user.favoriteCount, 1);
    assert.equal(library.body.user.historyCount, 1);
    assert(library.body.user.favoriteFolders.some((folder) => folder.id === current.folder && folder.count === 1));
    const folders = (await good("/api/favorite-folders", auth)).body.folders;
    assert(folders.every((folder) => folder.id === "default" || folder.id === current.folder));
    for (const route of ["/api/favorites", "/api/history", `/api/favorites?folder=${encodeURIComponent(current.folder)}`]) {
      const payload = (await good(route, auth)).body;
      assert.deepEqual(workIds(payload), [current.id], `${route} leaked another owner's work`);
      assert.equal(item(payload, current.id).progress.position, current.position);
    }
    for (const route of allRoutes) {
      const result = await good(route, auth);
      assert.equal(result.headers.get("x-fanhao-account-owner"), owner(current.account));
      assert.deepEqual(workIds(result.body), ["101", "102"], route);
      assert.equal(item(result.body, current.id).favorite, true, route);
      assert.equal(item(result.body, current.id).favoriteFolderId, current.folder, route);
      assert.equal(item(result.body, current.id).favoriteFolderName, current.folderName, route);
      assert.equal(item(result.body, current.id).progress.position, current.position, route);
      assert.equal(item(result.body, otherId).favorite, false, route);
      assert.equal(item(result.body, otherId).progress, null, route);
      if (result.body.facets) {
        assert.equal(result.body.facets.favorite, 1, route);
        assert.equal(result.body.facets.progress, 1, route);
      }
    }
    for (const filter of ["favorite", "progress", "favorite,progress"]) {
      for (const route of ["/api/works?", "/api/search?q=ABC&", "/api/people/p1?", "/api/studios/1?", "/api/code-prefixes/ABC?"]) {
        const result = await good(`${route}filter=${encodeURIComponent(filter)}&sort=progress`, auth);
        assert.deepEqual(workIds(result.body), [current.id], `${route} ${filter}`);
      }
    }
    for (const route of ["/api/works?sort=progress", "/api/search?q=ABC&sort=progress", "/api/studios/1?sort=progress"]) {
      assert.equal(items((await good(route, auth)).body)[0].id, current.id, `${route} reused another owner's ordering`);
    }
    for (const id of ["101", "102"]) {
      const work = (await good(`/api/works/${id}`, auth)).body.work;
      assert.equal(work.progress?.position || null, id === current.id ? current.position : null);
      assert.equal(work.videos[0].progress?.position || null, id === current.id ? current.position : null, "Video detail progress crossed accounts");
    }
  }
  assert.equal(JSON.stringify(savedAlicePage), savedAliceText, "Another owner's cache overlay mutated an earlier response object");
  assert.equal(fs.readFileSync(path.join(fixture.root, "user-state.json"), "utf8"), fixture.originalLegacy);

  // Both browser Cookie sessions and Android bearer sessions select the same account.
  const webLogin = await good("/api/accounts/login", { body: { username: "personal-alice", password } });
  const cookie = webLogin.headers.get("set-cookie").split(";")[0];
  assert.equal((await good("/api/works/101", { cookie })).body.work.progress.position, 41);
  assert.equal((await good("/api/library", { cookie })).headers.get("x-fanhao-account-owner"), owner(alice));

  // An old account tab must not change the newly signed-in user's account.
  const staleTabHeaders = { "X-FanHao-Account-Owner": owner(alice) };
  const bobBefore = (await good("/api/accounts/status", options(bob))).body.user;
  for (const [route, method, body] of [
    ["/api/accounts/me", "PATCH", { displayName: "Wrong account edit" }],
    ["/api/accounts/logout", "POST", {}],
    ["/api/accounts/password", "POST", { currentPassword: password, newPassword: "Must-not-replace-123" }],
    ["/api/accounts/sessions", "GET", undefined],
    ["/api/accounts/admin/settings", "PATCH", { invitationRequired: true }]
  ]) {
    const rejected = await api(route, { ...options(bob), method, body, headers: staleTabHeaders });
    assert.equal(rejected.status, 409, `${route} accepted a stale account tab`);
    assert.equal(rejected.body.code, "ACCOUNT_CHANGED");
  }
  const bobAfter = (await good("/api/accounts/status", { ...options(bob), headers: staleTabHeaders })).body.user;
  assert.equal(bobAfter.id, bob.user.id, "Public identity status must remain available while the owner changes");
  assert.equal(bobAfter.displayName, bobBefore.displayName);
  assert.equal((await good("/api/library", options(bob))).headers.get("x-fanhao-account-owner"), owner(bob), "Rejected logout revoked the new user's token");
  assert.equal((await good("/api/accounts/status")).body.invitationRequired, false);
  const identitySwitch = await good("/api/accounts/login", { body: { username: "personal-bob", password, client: "android" }, headers: staleTabHeaders });
  assert.equal(identitySwitch.body.user.id, bob.user.id, "Public login must allow an intentional account switch");

  const preflight = await api("/api/progress/v101", { method: "OPTIONS", headers: {
    Origin: "http://localhost", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "X-FanHao-Account-Owner,Authorization,Content-Type"
  } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-headers"), /X-FanHao-Account-Owner/i);
  const cors = await good("/api/library", { ...options(alice), headers: { Origin: "http://localhost", "X-FanHao-Account-Owner": owner(alice) } });
  assert.match(cors.headers.get("access-control-expose-headers"), /X-FanHao-Account-Owner/i);
  for (const [account, claim] of [[alice, owner(bob)], [alice, "guest"], [null, owner(alice)]]) {
    const rejected = await api("/api/favorites/101", { ...options(account), body: {}, headers: { "X-FanHao-Account-Owner": claim } });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.code, "ACCOUNT_CHANGED");
    assert.equal(rejected.headers.get("x-fanhao-account-owner"), owner(account));
  }
  assert.equal((await good("/api/works/101", options(alice))).body.work.favorite, true, "Rejected stale-owner write still mutated data");

  const hold = fixture.pauseNextBody();
  const pending = good("/api/favorites/102", { ...options(alice), body: { fixtureHold: true, folderId: aliceFolder, userId: bob.user.id, accountId: bob.user.id },
    headers: { "X-User-Id": bob.user.id, "X-FanHao-Account-Owner": owner(alice) } });
  try {
    await hold.entered;
    await good("/api/favorites/101", { ...options(bob), body: { folderId: bobFolder } });
    assert.equal((await good("/api/library", options(bob))).body.user.favoriteCount, 2);
  } finally { hold.release(); }
  await pending;
  assert.equal((await good("/api/works/102", options(alice))).body.work.favoriteFolderId, aliceFolder);
  assert.equal((await good("/api/works/101", options(bob))).body.work.favoriteFolderId, bobFolder);
  assert.equal((await good("/api/library")).body.user.favoriteCount, 1, "Interleaved account writes escaped into guest state");
  await good("/api/favorites/102/folder", { ...options(alice), method: "PUT", body: { folderId: bobFolder } });
  assert.equal((await good("/api/works/102", options(alice))).body.work.favoriteFolderId, "default", "Foreign folder id was accepted");
  assert.equal((await good("/api/works/102", options(bob))).body.work.favoriteFolderId, bobFolder);
  await good("/api/progress/v102", { ...options(alice), body: { workId: "102", position: 33, duration: 120, userId: bob.user.id }, headers: { "X-User-Id": bob.user.id } });
  assert.equal((await good("/api/works/102", options(alice))).body.work.progress.position, 33);
  assert.equal((await good("/api/works/102", options(bob))).body.work.progress.position, 72);
  assert.equal((await good("/api/works/102")).body.work.progress, null);

  // Manual covers remain shared metadata and invalidate all personalized pages.
  fixture.legacy.state.manualCovers["101"] = { imageId: "next-shared-cover", updatedAt: "2026-09-01" };
  fixture.legacy.save();
  for (const account of [alice, bob, null]) {
    for (const route of [...allRoutes, "/api/works/101"]) {
      const work = item((await good(route, options(account))).body, "101");
      assert.equal(work.coverId, "next-shared-cover", route);
      assert.equal(work.progress?.position || null, account === alice ? 41 : account === bob ? null : 12);
    }
  }
  fixture.scoped.runForUser(alice.user, () => {
    const projected = fixture.presenter.publicWork(fixture.library.worksById.get("101"), true, { includeUserState: false });
    assert.equal(projected.favorite, false);
    assert.equal(projected.favoriteFolderId, "");
    assert.equal(projected.favoriteFolderName, "");
    assert.equal(projected.progress, null);
    assert(projected.videos.every((video) => video.progress === null), "Shared job projection persisted per-video progress");
    assert.equal(projected.coverId, "next-shared-cover");
  });
  const stampSource = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const stampStart = stampSource.indexOf("function rankingStamp()");
  const stampEnd = stampSource.indexOf("function searchSourceStamp()", stampStart);
  assert(stampStart >= 0 && stampEnd > stampStart);
  const buildStamps = new Function("library", "libraryPeopleCacheVersion", "actorProfileStamp", "workCoverStamp", "workInfoStamp",
    "userState", "userStateService", stampSource.slice(stampStart, stampEnd) + "\nreturn [libraryPeopleStamp, personFallbackAvatarStamp];");
  let coverCollectionReads = 0;
  const stampReaders = buildStamps({ scannedAt: "synthetic-scan" }, 1, () => "profiles", () => "covers", () => "info", {
    get manualCovers() { coverCollectionReads++; return fixture.legacy.state.manualCovers; }
  }, fixture.legacy);
  const readStamps = () => stampReaders.map(read => read());
  const warmStamps = readStamps();
  for (let i = 0; i < 100; i++) assert.deepEqual(readStamps(), warmStamps);
  assert.equal(coverCollectionReads, 0, "person cache stamps must not traverse the manual cover catalogue");

  for (const nextCover of ["same-time-shared-cover", null, "next-shared-cover"]) {
    const coverRevision = fixture.legacy.manualCoverRevision();
    const beforeStamps = readStamps();
    if (nextCover) fixture.legacy.state.manualCovers["101"] = { imageId: nextCover, updatedAt: "2026-09-01" };
    else delete fixture.legacy.state.manualCovers["101"];
    fixture.legacy.save();
    assert.equal(fixture.legacy.manualCoverRevision(), coverRevision + 1, "Cover counter missed same-time replacement/removal");
    const afterStamps = readStamps();
    for (const [index, stamp] of beforeStamps.entries()) assert.notEqual(afterStamps[index], stamp, "person cache sees same-time cover updates");
    for (const account of [alice, bob, null]) {
      const work = item((await good("/api/works?sort=title", options(account))).body, "101");
      assert.equal(work.coverId || null, nextCover, "Same-time replacement/removal retained an old manual cover");
    }
  }

  // Legacy clients may omit the owner assertion; they still write only their own scope.
  const beforeGuestCoverRevision = fixture.legacy.manualCoverRevision();
  const beforeGuestStamps = readStamps();
  const guestFolder = (await good("/api/favorite-folders", { body: { name: "Guest folder" } })).body.folder.id;
  await good("/api/favorites/102", { body: { folderId: guestFolder } });
  await good("/api/progress/v101", { body: { workId: "101", position: 25, duration: 120 } });
  assert.equal(fixture.legacy.manualCoverRevision(), beforeGuestCoverRevision, "Guest favorite/progress saves invalidated shared cover metadata");
  assert.deepEqual(readStamps(), beforeGuestStamps, "unrelated guest state writes preserve the person cache stamps");
  assert.equal((await good("/api/works/102")).body.work.favoriteFolderId, guestFolder);
  assert.equal((await good("/api/works/101", options(alice))).body.work.progress.position, 41);
  assert(!(await good("/api/favorite-folders", options(bob))).body.folders.some((folder) => folder.id === guestFolder));
  assert.equal(fixture.legacy.state.manualCovers["101"].imageId, "next-shared-cover");

  await good("/api/accounts/logout", { ...options(bob), body: {} });
  for (const route of ["/api/library", "/api/favorites", "/api/history", "/api/works/101"]) {
    const rejected = await api(route, options(bob));
    assert.equal(rejected.status, 401, "Expired account token fell back to guest data");
  }
  const rejectedWrite = await api("/api/favorites/101", { ...options(bob), body: {} });
  assert.equal(rejectedWrite.status, 401);
  const again = (await good("/api/accounts/login", { body: { username: "personal-bob", password, client: "android" } })).body;
  assert.equal((await good("/api/works/102", options(again))).body.work.progress.position, 72);
  assert.equal((await good("/api/library", options(again))).body.user.favoriteCount, 2);
  await verifyFolderManagement(alice, again);
  await verifyFavoriteBatch(alice, again);
  await verifyDirectFavoriteFolder(alice, again);
  await verifyFavoriteBatchRemoval(alice, again);
  await verifyGuestInterruptedWrite(guestFolder);
  await verifyFolderMerge(alice, again);
  assert.equal(fixture.errors.length, 0);
  console.log("Account personal library HTTP fixtures passed: account isolation, cache projections, owner assertions, folder rename/delete/merge, direct folder saves, atomic batch moves/removals, hidden favorites and storage rollback.");
} finally {
  await fixture.close();
}

async function verifyFolderMerge(alice, bob) {
  const a = options(alice), b = options(bob);
  const create = async (auth, name) => (await good("/api/favorite-folders", { ...auth, body: { name } })).body.folder;
  const source = await create(a, "Whole folder source");
  const destination = await create(a, "Whole folder destination");
  const bobSource = await create(b, source.name);
  assert.equal(bobSource.id, source.id);
  const route = `/api/favorite-folders/${encodeURIComponent(source.id)}/merge`;
  const timestamp = "2025-06-01T10:00:00Z";
  fixture.scoped.runForUser(alice.user, () => {
    const state = fixture.scoped.state();
    state.favorites["101"] = { folderId: source.id, createdAt: timestamp };
    state.favorites["102"] = { folderId: destination.id, createdAt: timestamp };
    for (let index = 0; index < 501; index++) state.favorites[`merge-hidden-${index}`] = { folderId: source.id, createdAt: timestamp };
    fixture.scoped.save();
  });
  fixture.scoped.runForUser(bob.user, () => {
    fixture.scoped.state().favorites["101"] = { folderId: bobSource.id, createdAt: timestamp };
    fixture.scoped.save();
  });
  const snapshot = (account) => fixture.scoped.runForUser(account.user, () => structuredClone(fixture.scoped.state()));
  const previous = snapshot(alice), previousBob = snapshot(bob);
  assert.equal((await api(route, { ...a, body: { destinationId: source.id } })).status, 400);
  assert.equal((await api(route, { ...a, body: { destinationId: "__proto__" } })).status, 404);
  assert.equal((await api(route, { ...a, body: { destinationId: destination.id, sourceCreatedAt: "obsolete" } })).status, 409);
  assert.equal((await api(route, { ...a, body: { destinationId: destination.id, destinationCreatedAt: "obsolete" } })).status, 409);
  assert.equal((await api("/api/favorite-folders/default/merge", { ...a, body: { destinationId: destination.id } })).status, 400);
  assert.equal((await api(route, { ...b, body: { destinationId: destination.id, userId: alice.user.id } })).status, 404);
  assert.deepEqual(snapshot(alice), previous);
  assert.deepEqual(snapshot(bob), previousBob);

  const database = new DatabaseSync(path.join(fixture.root, "account-user-state.sqlite"));
  try {
    const read = () => database.prepare("SELECT state_json FROM account_user_state WHERE account_id=?").get(alice.user.id).state_json;
    const before = read();
    database.exec("CREATE TRIGGER reject_folder_merge BEFORE UPDATE ON account_user_state BEGIN SELECT RAISE(ABORT, 'fixture merge storage failure'); END;");
    try {
      const failed = await api(route, { ...a, body: { destinationId: destination.id } });
      assert.equal(failed.status, 500);
      assert.equal(failed.body.error, "合并收藏夹失败，请重试");
      assert.equal(read(), before);
      assert.deepEqual(snapshot(alice), previous);
    } finally { database.exec("DROP TRIGGER reject_folder_merge;"); }
  } finally { database.close(); }

  const merged = (await good(route, { ...a, body: { destinationId: destination.id } })).body;
  assert.equal(merged.deletedFolderId, source.id);
  assert.equal(merged.movedCount, 502);
  assert.equal(merged.destinationFolder.id, destination.id);
  assert.equal(merged.destinationFolder.count, 2);
  assert.ok(!merged.folders.some(({ id }) => id === source.id));
  const after = snapshot(alice);
  for (const [id, before] of Object.entries(previous.favorites)) {
    const wanted = before.folderId === source.id ? destination.id : before.folderId;
    assert.deepEqual(after.favorites[id], { ...before, folderId: wanted });
  }
  assert.deepEqual(after.progress, previous.progress);
  assert.deepEqual(snapshot(bob), previousBob);
  assert.equal((await api(route, { ...a, body: { destinationId: destination.id } })).status, 404);
  assert.deepEqual(snapshot(alice), after);
}

async function verifyDirectFavoriteFolder(alice, bob) {
  const aliceAuth = options(alice), bobAuth = options(bob);
  const route = "/api/favorites/102";
  if ((await good("/api/works/102", aliceAuth)).body.work.favorite) await good(route, { ...aliceAuth, method: "POST" });
  const destination = (await good("/api/favorite-folders", { ...aliceAuth, body: { name: "Direct save target" } })).body.folder.id;
  const foreign = (await good("/api/favorite-folders", { ...bobAuth, body: { name: "Foreign direct save target" } })).body.folder.id;
  const bobBefore = (await good("/api/works/102", bobAuth)).body.work.favoriteFolderId;
  const save = (folderId, auth = aliceAuth) => api(route, { ...auth, method: "PUT", body: { folderId } });
  assert.equal((await save(foreign)).status, 404, "foreign or deleted folders cannot silently route a save to default");
  assert.equal((await save(destination, { ...aliceAuth, headers: { "X-FanHao-Account-Owner": owner(bob) } })).status, 409);
  assert.equal((await good("/api/works/102", aliceAuth)).body.work.favorite, false);
  const added = await save(destination);
  assert.equal(added.status, 200);
  assert.equal(added.body.favorite, true);
  assert.equal(added.body.workId, "102");
  assert.equal(added.body.favoriteFolder.folderId, destination);
  assert.ok(added.body.favoriteFolder.createdAt);
  const revision = () => fixture.scoped.runForUser(alice.user, () => fixture.scoped.revision());
  const afterAdd = revision();
  const repeated = await save(destination);
  assert.deepEqual(repeated.body.favoriteFolder, added.body.favoriteFolder);
  assert.equal(revision(), afterAdd, "an identical retry must neither remove the favorite nor write again");
  const moved = await save("default");
  assert.equal(moved.body.favoriteFolder.folderId, "default");
  assert.equal(moved.body.favoriteFolder.createdAt, added.body.favoriteFolder.createdAt);
  assert.equal((await good("/api/works/102", bobAuth)).body.work.favoriteFolderId, bobBefore);
}

async function verifyGuestInterruptedWrite(folderId) {
  const statePath = path.join(fixture.root, "user-state.json");
  const committedText = fs.readFileSync(statePath, "utf8");
  const committed = JSON.parse(committedText);
  const revision = fixture.legacy.revision();
  const checkpoint = { workId: "102", position: 33, duration: 120 };
  const reload = () => createUserStateService({ statePath, ensureDataDir() {} }).load();
  const writeFile = fs.writeFileSync;
  let failures = 0;
  let failWrites = true;
  fs.writeFileSync = function (file, data, ...args) {
    if (failWrites && (file === statePath || typeof file === "string" && file.startsWith(`${statePath}.`) && file.endsWith(".tmp"))) {
      failures += 1;
      writeFile.call(this, file, String(data).slice(0, 25), ...args);
      throw Object.assign(new Error("fixture storage filled during state write"), { code: "ENOSPC" });
    }
    return writeFile.call(this, file, data, ...args);
  };
  try {
    const progress = await api("/api/progress/v102", { body: checkpoint });
    assert.equal(progress.status, 503, "guest progress must ask the client to retry a partial write");
    assert.deepEqual(progress.body, { error: "播放进度保存失败，请重试" });
    assert.deepEqual(fixture.legacy.state.progress, committed.progress, "failed playback progress must restore the previous checkpoint");
    assert.equal(fixture.legacy.revision(), revision);
    assert.equal(fs.readFileSync(statePath, "utf8"), committedText, "partial writes must preserve the previously committed guest file");

    const rename = await api(`/api/favorite-folders/${encodeURIComponent(folderId)}`, { method: "PATCH", body: { name: "Must not rename" } });
    assert.equal(rename.status, 500, "strict folder mutations still report persistence errors");
    assert.deepEqual(fixture.legacy.state.favoriteFolders[folderId], committed.favoriteFolders[folderId]);
    const batch = await api("/api/favorites/batch-move", { method: "PUT", body: { workIds: ["101", "102"], folderId: "default" } });
    assert.equal(batch.status, 500);
    assert.deepEqual(fixture.legacy.state.favorites, committed.favorites, "failed batch move must restore every original membership");
    const removal = await api("/api/favorites/batch-remove", { method: "PUT", body: { workIds: ["101", "102"] } });
    assert.equal(removal.status, 500);
    assert.deepEqual(fixture.legacy.state.favorites, committed.favorites, "failed batch removal must restore every original membership");
    const direct = await api("/api/favorites/102", { method: "PUT", body: { folderId: "default" } });
    assert.equal(direct.status, 500);
    assert.deepEqual(fixture.legacy.state.favorites, committed.favorites, "failed direct save must restore the original favorite folder");
    assert.equal(fs.readFileSync(statePath, "utf8"), committedText);
    assert.equal(fixture.legacy.revision(), revision, "a rejected strict write must not publish a revision");

    const toggleRoute = "/api/favorites/101";
    const recoveredName = "Guest retry folder";
    const keyedToggle = { body: { folderId, operationId: "2".repeat(32) } };
    const writes = [
      ["/api/favorite-folders", { body: { name: recoveredName } }, "创建收藏夹失败，请重试", (body, snapshot) => {
        assert.equal(body.folder.name, recoveredName);
        assert.equal(snapshot.favoriteFolders[body.folder.id].name, recoveredName);
      }],
      ["/api/favorites/102/folder", { method: "PUT", body: { folderId: "default" } }, "移动收藏夹失败，请重试", (body, snapshot) => {
        assert.equal(body.favorite.folderId, "default");
        assert.deepEqual(snapshot.favorites["102"], { ...committed.favorites["102"], folderId: "default" });
      }],
      [toggleRoute, { body: { folderId } }, "收藏保存失败，请重试", (body, snapshot) => {
        assert.equal(body.favorite, false);
        assert.equal(Object.hasOwn(snapshot.favorites, "101"), false);
      }],
      [toggleRoute, { body: { folderId } }, "收藏保存失败，请重试", (body, snapshot) => {
        assert.equal(body.favorite, true);
        assert.equal(snapshot.favorites["101"].folderId, folderId);
      }],
      [toggleRoute, keyedToggle, "收藏保存失败，请重试", (body, snapshot) => {
        assert.equal(body.favorite, false);
        assert.equal(Object.hasOwn(snapshot.favorites, "101"), false);
        assert.equal(snapshot.favoriteToggleReceipts.at(-1)[0], keyedToggle.body.operationId);
      }]
    ];
    for (const [route, request, error, verify] of writes) {
      const before = fs.readFileSync(statePath, "utf8");
      const beforeState = structuredClone(fixture.legacy.state);
      const beforeRevision = fixture.legacy.revision();
      failWrites = true;
      const response = await api(route, request);
      assert.deepEqual({ status: response.status, body: response.body }, { status: 503, body: { error } });
      assert.deepEqual(fixture.legacy.state, beforeState, "a failed write must leave every other field and receipt intact");
      assert.equal(fixture.legacy.revision(), beforeRevision);
      assert.equal(fs.readFileSync(statePath, "utf8"), before);
      failWrites = false;
      const recovered = await good(route, request);
      verify(recovered.body, reload());
    }
    const recoveredRevision = fixture.legacy.revision();
    const recoveredBytes = fs.readFileSync(statePath, "utf8");
    assert.equal((await good(toggleRoute, keyedToggle)).body.favorite, false, "an acknowledged key must never toggle a second time");
    const duplicate = (await good("/api/favorite-folders", { body: { name: recoveredName } })).body;
    assert.equal(duplicate.folders.filter(folder => folder.name === recoveredName).length, 1);
    assert.equal(fixture.legacy.revision(), recoveredRevision, "idempotent receipts and duplicate names must not write again");
    assert.equal(fs.readFileSync(statePath, "utf8"), recoveredBytes);
  } finally { fs.writeFileSync = writeFile; }

  assert.equal(failures, 10);
  const afterFavoriteWrites = reload();
  assert.deepEqual(afterFavoriteWrites.progress, committed.progress, "restart retains guest playback history");
  assert.deepEqual(afterFavoriteWrites.manualCovers, committed.manualCovers, "restart retains manual covers");
  assert.equal(fs.readdirSync(fixture.root).some((name) => name.startsWith("user-state.json.") && name.endsWith(".tmp")), false);
  await good("/api/progress/v102", { body: checkpoint });
  const recovered = reload();
  assert.equal(recovered.progress.v102.position, checkpoint.position);
  assert.deepEqual(recovered.progress.v101, committed.progress.v101);
  assert.deepEqual(recovered.favorites, afterFavoriteWrites.favorites);
  assert.deepEqual(recovered.manualCovers, committed.manualCovers);
}

async function verifyFavoriteBatch(alice, bob) {
  const route = "/api/favorites/batch-move";
  const auth = options(alice);
  const send = (body, scope = auth) => api(route, { ...scope, method: "PUT", body });
  const folderId = (await good("/api/favorite-folders", { ...auth, body: { name: "Batch destination" } })).body.folder.id;
  const personal = account => fixture.scoped.runForUser(account.user, () => structuredClone(fixture.scoped.state()));
  const revision = () => JSON.parse(fixture.scoped.runForUser(alice.user, fixture.scoped.revision))[1];
  const before = personal(alice);
  const other = personal(bob);
  const prior = revision();
  assert.equal((await send({ workIds: ["101"], folderId }, options(bob))).status, 404);
  assert.equal((await send({ workIds: ["101", "temporarily-unavailable-work"], folderId })).status, 409);
  assert.equal((await send({ workIds: [], folderId })).status, 400);
  assert.equal((await send({ workIds: Array(501).fill("101"), folderId })).status, 400);
  assert.deepEqual(personal(alice), before);
  assert.equal(revision(), prior);

  const selection = { workIds: ["101", "102", "101"], folderId };
  const result = await send(selection);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("x-fanhao-account-owner"), owner(alice));
  assert.deepEqual(result.body.workIds, ["101", "102"]);
  assert.equal(result.body.movedCount, 2);
  assert.equal(result.body.folders.find(folder => folder.id === folderId).count, 2);
  assert.equal(revision(), prior + 1, "the entire selection must publish one revision");
  const after = personal(alice);
  assert.deepEqual(after.favorites["101"], { ...before.favorites["101"], folderId });
  assert.deepEqual(after.favorites["102"], { ...before.favorites["102"], folderId });
  assert.deepEqual(after.favorites["temporarily-unavailable-work"], before.favorites["temporarily-unavailable-work"]);
  assert.deepEqual(after.progress, before.progress);
  assert.deepEqual(personal(bob), other);
  assert.deepEqual(workIds((await good(`/api/favorites?folder=${folderId}`, auth)).body), ["101", "102"]);
  const repeat = await send(selection);
  assert.equal(repeat.status, 200);
  assert.equal(repeat.body.movedCount, 0);
  assert.equal(revision(), prior + 1, "retrying the same destination must not write again");
}

async function verifyFavoriteBatchRemoval(alice, bob) {
  const route = "/api/favorites/batch-remove";
  const send = (workIds, scope = options(alice)) => api(route, { ...scope, method: "PUT", body: { workIds } });
  const personal = account => fixture.scoped.runForUser(account.user, () => structuredClone(fixture.scoped.state()));
  const revision = () => JSON.parse(fixture.scoped.runForUser(alice.user, fixture.scoped.revision))[1];
  const before = personal(alice), other = personal(bob), guest = structuredClone(fixture.legacy.state);
  assert(before.favorites["101"] && before.favorites["102"]);
  const prior = revision();
  assert.equal((await send([], options(alice))).status, 400);
  assert.equal((await send(["101", 102])).status, 400);
  assert.equal((await send(Array(501).fill("101"))).status, 400);
  assert.equal((await send(["101"], { ...options(bob), headers: { "X-FanHao-Account-Owner": owner(alice) } })).status, 409);
  assert.deepEqual(personal(alice), before);
  const selection = ["101", "102", "101", "already-absent"];
  const result = await send(selection);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.workIds, ["101", "102", "already-absent"]);
  assert.equal(result.body.removedCount, 2);
  assert.equal(revision(), prior + 1);
  const expected = structuredClone(before);
  delete expected.favorites["101"];
  delete expected.favorites["102"];
  assert.deepEqual(personal(alice), expected);
  assert.deepEqual(personal(bob), other);
  assert.deepEqual(fixture.legacy.state, guest);
  const repeat = await send(selection);
  assert.equal(repeat.status, 200);
  assert.equal(repeat.body.removedCount, 0);
  assert.equal(revision(), prior + 1, "retrying a confirmed removal must not write or recreate favorites");
}

async function verifyFolderManagement(alice, bob) {
  const folderA = (await good("/api/favorite-folders", { ...options(alice), body: { name: "Managed folder" } })).body.folder;
  const folderB = (await good("/api/favorite-folders", { ...options(bob), body: { name: "Managed folder" } })).body.folder;
  assert.equal(folderA.id, folderB.id, "Exercise equal folder ids in separate accounts");
  const route = `/api/favorite-folders/${encodeURIComponent(folderA.id)}`;
  await good("/api/favorites/101/folder", { ...options(alice), method: "PUT", body: { folderId: folderA.id } });
  await good("/api/favorites/101/folder", { ...options(bob), method: "PUT", body: { folderId: folderB.id } });
  fixture.scoped.runForUser(alice.user, () => {
    fixture.scoped.state().favorites["temporarily-unavailable-work"] = { folderId: folderA.id, createdAt: "2025-06-01T10:00:00Z" };
    fixture.scoped.save();
  });
  const before = fixture.scoped.runForUser(alice.user, () => structuredClone(fixture.scoped.state()));
  const renamed = "Renamed " + "n".repeat(24);
  await good("/api/works?sort=title", options(alice));
  await good(`/api/favorites?folder=${encodeURIComponent(folderA.id)}`, options(alice));
  const rename = await good(route, { ...options(alice), method: "PATCH", body: { name: "  Renamed    " + "n".repeat(40), userId: bob.user.id } });
  assert.equal(rename.body.ok, true);
  assert.deepEqual(rename.body.folder, { id: folderA.id, name: renamed, count: 1, createdAt: folderA.createdAt });
  assert(rename.body.folders.some((folder) => folder.name === renamed));
  assert(rename.body.user.favoriteFolders.some((folder) => folder.name === renamed));
  const sameNameRevision = fixture.scoped.runForUser(alice.user, fixture.scoped.revision);
  await good(route, { ...options(alice), method: "PATCH", body: { name: `  ${renamed}  ` } });
  assert.equal(fixture.scoped.runForUser(alice.user, fixture.scoped.revision), sameNameRevision, "Idempotent rename persisted an unnecessary revision");
  for (const current of [alice, bob, alice]) {
    const name = current === alice ? renamed : "Managed folder";
    for (const url of ["/api/works?sort=title", "/api/search?q=ABC", "/api/works/101", "/api/people/p1", "/api/rankings/works?key=all", "/api/studios/1", "/api/code-prefixes/ABC", "/api/favorites"]) {
      assert.equal(item((await good(url, options(current))).body, "101").favoriteFolderName, name, `Rename did not refresh ${url}`);
    }
  }
  const unique = (await good("/api/favorite-folders", { ...options(alice), body: { name: "Only Alice folder" } })).body.folder;
  for (const method of ["PATCH", "DELETE"]) {
    const foreign = await api(`/api/favorite-folders/${encodeURIComponent(unique.id)}`, { ...options(bob), method, body: { name: "Take over", userId: alice.user.id } });
    assert.equal(foreign.status, 404, "A foreign folder was found through userId");
    for (const id of ["missing", "toString", "constructor", "__proto__"]) {
      assert.equal((await api(`/api/favorite-folders/${id}`, { ...options(alice), method, body: { name: "Changed" } })).status, 404);
    }
    assert.equal((await api("/api/favorite-folders/default", { ...options(alice), method, body: { name: "Changed" } })).status, 400);
  }
  assert.equal((await api(route, { ...options(alice), method: "PATCH", body: { name: "  " } })).status, 400);
  for (const duplicate of [unique.name, "默认收藏"]) assert.equal((await api(route, { ...options(alice), method: "PATCH", body: { name: duplicate } })).status, 409);

  const database = new DatabaseSync(path.join(fixture.root, "account-user-state.sqlite"));
  try {
    const committedRow = database.prepare("SELECT state_json FROM account_user_state WHERE account_id=?").get(alice.user.id).state_json;
    const committedMemory = fixture.scoped.runForUser(alice.user, () => JSON.stringify(fixture.scoped.state()));
    database.exec("CREATE TRIGGER reject_folder_update BEFORE UPDATE ON account_user_state BEGIN SELECT RAISE(ABORT, 'fixture folder storage failure'); END;");
    try {
      for (const method of ["PATCH", "DELETE"]) {
        const failed = await api(route, { ...options(alice), method, body: { name: "Must roll back" } });
        assert.equal(failed.status, 500);
        assert.equal(failed.body.error, "保存收藏夹失败，请重试");
        assert.equal(fixture.scoped.runForUser(alice.user, () => JSON.stringify(fixture.scoped.state())), committedMemory);
        assert.equal(database.prepare("SELECT state_json FROM account_user_state WHERE account_id=?").get(alice.user.id).state_json, committedRow);
        assert.equal(item((await good("/api/works?sort=title", options(alice))).body, "101").favoriteFolderName, renamed);
      }
    } finally { database.exec("DROP TRIGGER reject_folder_update;"); }
  } finally { database.close(); }

  const removed = await good(route, { ...options(alice), method: "DELETE" });
  assert.equal(removed.body.ok, true);
  assert.equal(removed.body.deletedFolderId, folderA.id);
  assert.equal(removed.body.movedCount, 2, "Delete did not move the unavailable work's favorite");
  assert.equal(removed.body.defaultFolder.id, "default");
  assert.equal(removed.body.defaultFolder.count, 2, "Folder UI count must still count visible works only");
  assert(!removed.body.folders.some((folder) => folder.id === folderA.id));
  assert(!removed.body.user.favoriteFolders.some((folder) => folder.id === folderA.id));
  assert.equal(removed.body.user.favoriteCount, 2);
  const after = fixture.scoped.runForUser(alice.user, () => structuredClone(fixture.scoped.state()));
  assert.equal(after.favorites["temporarily-unavailable-work"].folderId, "default");
  assert.equal(after.favorites["temporarily-unavailable-work"].createdAt, before.favorites["temporarily-unavailable-work"].createdAt);
  assert.equal(after.favorites["101"].createdAt, before.favorites["101"].createdAt);
  assert.deepEqual(after.progress, before.progress);
  assert.equal((await good("/api/works/101", options(alice))).body.work.favoriteFolderId, "default");
  assert.equal((await good("/api/works/101", options(bob))).body.work.favoriteFolderId, folderB.id);
  for (const url of ["/api/works?sort=title", "/api/search?q=ABC", "/api/people/p1", "/api/favorites", "/api/rankings/works?key=all", "/api/studios/1", "/api/code-prefixes/ABC"]) {
    assert.equal(item((await good(url, options(alice))).body, "101").favoriteFolderName, "默认收藏", `Delete did not refresh ${url}`);
  }
  assert.equal((await api(route, { ...options(alice), method: "DELETE" })).status, 404);
  assert.equal(fixture.legacy.state.manualCovers["101"].imageId, "next-shared-cover");

  const guestFolder = (await good("/api/favorite-folders", { body: { name: "Guest managed folder" } })).body.folder;
  const guestRoute = `/api/favorite-folders/${encodeURIComponent(guestFolder.id)}`;
  await good("/api/favorites/101/folder", { method: "PUT", body: { folderId: guestFolder.id } });
  await good(guestRoute, { method: "PATCH", body: { name: "Guest managed renamed" } });
  assert.equal((await good("/api/works/101")).body.work.favoriteFolderName, "Guest managed renamed");
  assert.equal((await good(guestRoute, { method: "DELETE" })).body.movedCount, 1);
  assert.equal((await good("/api/works/101")).body.work.favoriteFolderId, "default");
  assert.equal((await good("/api/works/101", options(bob))).body.work.favoriteFolderId, folderB.id);
}
