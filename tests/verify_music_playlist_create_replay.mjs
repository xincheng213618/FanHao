import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { createMusicStore } from "../src/modules/music/server/store.js";
import { routeMusicApi } from "../src/modules/music/server/routes.js";
import { createRequestHandler } from "../src/platform/server/http-app.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendHtml, sendJson, sendText } from "../src/platform/server/responses.js";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-playlist-create-"));
const dbPath = path.join(directory, "music.sqlite");
const openStore = () => createMusicStore({ dbPath, roots: [], scanWorker: {
  start() { assert.fail("fixture must not start the music scanner"); }, async stop() {}
} });
let store = openStore();
const browserModules = new Map([
  ["/music-api.js", fs.readFileSync(new URL("../public/modules/music/api.js", import.meta.url), "utf8")],
  ["/js/read-timeout.js", fs.readFileSync(new URL("../public/js/read-timeout.js", import.meta.url), "utf8")]
]);
const browserWrites = [];
let dropReceipt = true;
let dropImportReceipt = false;
let lostImport;
const requestHandler = createRequestHandler({
  attachAccessAnalytics() {}, attachAccessLogger() {}, routeAuth() {}, routeMedia() {},
  requestCorsOrigin(req) { return req.headers.origin === `http://${req.headers.host}` ? req.headers.origin : ""; },
  requestAuthState(req) { return { allowed: true, user: req.headers["x-fixture-user"] ? { id: req.headers["x-fixture-user"] } : null }; },
  serveStatic(req, res, pathname) {
    if (browserModules.has(pathname)) {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      res.end(browserModules.get(pathname));
      return;
    }
    if (pathname !== "/") { sendText(res, 404, "Fixture route absent"); return; }
    sendHtml(res, 200, "<!doctype html><title>Playlist replay fixture</title>");
  },
  routeApi(req, res, url) {
    return routeMusicApi(req, res, url, {
      musicStore: store,
      requireLocalAdmin(request, response) {
        if (request.authenticatedUser) return true;
        sendJson(response, 403, { error: "Fixture admin required" });
        return false;
      },
      async readJsonBody(request) {
        const body = await readJsonBody(request);
        if (!request.authenticatedUser) browserWrites.push({ body, socket: request.socket });
        return body;
      },
      sendJson(response, status, data) {
        if (req.method === "POST" && url.pathname === "/api/music/playlists/import-m3u" && dropImportReceipt && status === 200) {
          dropImportReceipt = false;
          lostImport = data;
          response.destroy();
          return;
        }
        if (req.method === "POST" && !req.authenticatedUser && dropReceipt && status === 200) {
          dropReceipt = false;
          response.destroy();
          return;
        }
        sendJson(response, status, data);
      },
      notFound(response) { sendJson(response, 404, {}); }
    });
  },
  sendHtml, sendJson, sendText
});
const server = createServer(requestHandler);
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${server.address().port}`;
  const getReceipt = async (key, user = "", expectedOwner = user ? `account:${user}` : "guest") => {
    const response = await fetch(`${address}/api/music/playlists/creation-receipts/${encodeURIComponent(key)}`, {
      headers: { "X-FanHao-Account-Owner": expectedOwner, ...(user ? { "X-Fixture-User": user } : {}) }
    });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  assert.equal((await getReceipt("before-first-create")).status, 404);
  assert.equal(fs.existsSync(dbPath), false, "a receipt GET must not create a database");
  // Reopen an old schema with an existing playlist and no replay table.
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`CREATE TABLE music_playlists (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  ); INSERT INTO music_playlists VALUES ('existing','Existing','','initial','initial');`);
  legacy.close();
  const legacyReader = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal((await getReceipt("before-first-create")).status, 404);
    assert.equal(legacyReader.prepare("SELECT name FROM sqlite_schema WHERE name = 'music_playlist_creation_receipts'").get(), undefined,
      "a receipt GET must not initialize the legacy database");
  } finally { legacyReader.close(); }
  const executablePath = process.env.FANHAO_CHROME_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium", "/usr/bin/google-chrome"
  ].find(candidate => fs.existsSync(candidate));
  assert(executablePath, "Chromium is required");
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage();
  await page.goto(address);
  const name = "Replay fixture";
  const before = store.listPlaylists().playlists;
  const creation = await page.evaluate(async (name) => {
    const { createMusicApi } = await import("/music-api.js");
    const api = createMusicApi(async (url, { body, ...options }) => {
      const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, ...(await response.json()) };
    });
    // Chromium may replay a lost response on a warm HTTP/1.1 connection.
    await (await fetch("/api/music/playlists")).json();
    try { return await api.createPlaylist({ name }); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return { networkError: true };
    }
  }, name);
  const writeCount = browserWrites.length;
  assert(writeCount === 1 || writeCount === 2, "the initial create and optional native replay must physically reach the server");
  assert.equal(creation.networkError === true, writeCount === 1);
  const original = browserWrites[0].body;
  assert.equal(original.name, name);
  assert.match(original.idempotencyKey, /^\d{1,10}(?:-\d{1,10}){3}$/);
  const matchingPlaylists = store.listPlaylists().playlists.filter(playlist => playlist.name === original.name);
  assert.equal(matchingPlaylists.length, 1);
  const [created] = matchingPlaylists;
  if (writeCount === 2) {
    assert.equal(creation.status, 200);
    assert.deepEqual(creation.playlist, created);
    assert.deepEqual(browserWrites[1].body, original);
    assert.notEqual(browserWrites[0].socket, browserWrites[1].socket);
  }
  assert.equal(store.listPlaylists().playlists.length, before.length + 1, "a physical replay must create exactly one playlist");

  const post = async (body, user = "", expectedOwner = user ? `account:${user}` : "guest") => {
    const response = await fetch(`${address}/api/music/playlists`, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json",
        "X-FanHao-Account-Owner": expectedOwner, ...(user ? { "X-Fixture-User": user } : {}) }
    });
    return { status: response.status, ...(await response.json()) };
  };
  await store.stop();
  // Simulate the previously deployed keyed-create schema before M3U receipts.
  const preImportReceipts = new DatabaseSync(dbPath);
  try {
    preImportReceipts.exec("ALTER TABLE music_playlist_creation_receipts DROP COLUMN import_summary_json");
  } finally { preImportReceipts.close(); }
  store = openStore();
  const locker = new DatabaseSync(dbPath);
  try {
    locker.exec("BEGIN IMMEDIATE");
    await page.reload();
    const receipt = await page.evaluate(async (key) => {
      const response = await fetch(`/api/music/playlists/creation-receipts/${encodeURIComponent(key)}`);
      return { status: response.status, cacheControl: response.headers.get("cache-control"), data: await response.json().catch(() => null) };
    }, original.idempotencyKey);
    assert.equal(receipt.status, 200, "a cold receipt read must work under a write lock");
    assert.equal(receipt.cacheControl, "no-store");
    assert.deepEqual(receipt.data, { playlist: created });
    assert.equal(browserWrites.length, writeCount, "a reload and receipt read must not replay the creation POST");
    assert.equal(locker.prepare("SELECT name FROM pragma_table_info('music_playlist_creation_receipts') WHERE name = 'import_summary_json'").get(), undefined,
      "cold receipt lookup must read old keyed rows without initializing the M3U schema");
  } finally {
    if (locker.isTransaction) locker.exec("ROLLBACK");
    locker.close();
  }
  assert.equal((await getReceipt(original.idempotencyKey, "other")).status, 404);
  assert.equal((await getReceipt(original.idempotencyKey, "other", "guest")).data.code, "ACCOUNT_CHANGED");
  assert.equal((await post({ ...original, name: ` ${original.name} ` })).playlist.id, created.id, "a replay survives reopen and matches effective input");
  assert.equal((await post({ ...original, description: "Changed input" })).status, 409);
  assert.equal((await post(original, "other", "guest")).code, "ACCOUNT_CHANGED");
  const other = await post(original, "other");
  assert.equal(other.status, 200);
  assert.notEqual(other.playlist.id, created.id, "a key is scoped to the authenticated account");
  assert.deepEqual(await getReceipt(original.idempotencyKey, "other"), { status: 200, data: { playlist: other.playlist } });
  assert.equal((await post(original, "other")).playlist.id, other.playlist.id);
  const second = await post({ ...original, idempotencyKey: "different-intent" });
  assert.notEqual(second.playlist.id, created.id, "a deliberate duplicate name is a new operation");
  const legacyFirst = await post({ name: "Same legacy name" });
  const legacySecond = await post({ name: "Same legacy name" });
  assert.notEqual(legacyFirst.playlist.id, legacySecond.playlist.id, "legacy callers may still create same-name playlists");
  assert.equal((await post({ ...original, idempotencyKey: "invalid \n token" })).status, 400);
  assert.equal((await getReceipt("invalid \n token")).status, 400);

  const failed = { name: "Rolled back", idempotencyKey: "rollback-fixture", trackIds: ["missing"] };
  assert.equal((await post(failed)).status, 400);
  assert.equal(store.listPlaylists().playlists.some(playlist => playlist.name === failed.name), false);
  assert.equal((await getReceipt(failed.idempotencyKey)).status, 404, "a rolled back create must leave no queryable receipt");
  const recovered = await post({ ...failed, trackIds: [] });
  assert.equal(recovered.status, 200, "an unsuccessful create must leave no receipt");
  const membership = new DatabaseSync(dbPath);
  try {
    const addTrack = membership.prepare(`INSERT INTO music_tracks
      (id,artist_id,album_id,title,source_root,source_path,relative_path,file_name,ext,status,updated_at)
      VALUES(?,'fixture-a','fixture-al',?,'synthetic',?,?,?,'.mp3',?,'fixture')`);
    const addItem = membership.prepare("INSERT INTO music_playlist_items (playlist_id,track_id,sort_order,added_at) VALUES (?, ?, ?, 'fixture')");
    addTrack.run("active", "Active track", "synthetic/active.mp3", "active.mp3", "active.mp3", "ok");
    addTrack.run("missing", "Missing track", "synthetic/missing.mp3", "missing.mp3", "missing.mp3", "missing");
    addItem.run(created.id, "active", 1);
    addItem.run(created.id, "missing", 2);
  } finally { membership.close(); }
  const updated = store.updatePlaylist(created.id, { name: "Renamed after creation" });
  assert.equal(updated.playlist.trackCount, 1);
  assert.deepEqual(await getReceipt(original.idempotencyKey), { status: 200, data: { playlist: updated.playlist } },
    "the receipt must identify the original playlist and present its current state");

  const importFile = path.join(directory, "Import fixture.m3u");
  fs.writeFileSync(importFile, "#EXTM3U\n#PLAYLIST:Imported fixture\nactive.mp3\nmissing.m4a\nactive.mp3\n");
  const importBody = { idempotencyKey: "import-fixture", path: importFile };
  const postImport = async (body, user = "m3u-fixture", expectedOwner = user ? `account:${user}` : "guest") => {
    const response = await fetch(`${address}/api/music/playlists/import-m3u`, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Connection: "close",
        "X-FanHao-Account-Owner": expectedOwner, ...(user ? { "X-Fixture-User": user } : {}) }
    });
    return { status: response.status, ...(await response.json()) };
  };
  assert.equal((await postImport(importBody, "")).status, 403);
  dropImportReceipt = true;
  await assert.rejects(postImport(importBody), TypeError, "the first M3U import must commit before the response is lost");
  assert(lostImport?.playlist?.id);
  assert.deepEqual(lostImport.importSummary, {
    source: importFile, matched: 1, missing: 2, total: 3, missingEntries: ["missing.m4a", "active.mp3"]
  });
  const importReplay = await postImport(importBody);
  assert.equal(importReplay.status, 200);
  assert.equal(importReplay.playlist.id, lostImport.playlist.id, "replaying an M3U request must return the first playlist");
  assert.deepEqual(importReplay.importSummary, lostImport.importSummary);
  assert.equal(store.listPlaylists().playlists.filter(playlist => playlist.name === "Imported fixture").length, 1);
  fs.unlinkSync(importFile);
  await store.stop();
  store = openStore();
  assert.deepEqual(await getReceipt(importBody.idempotencyKey, "m3u-fixture"), {
    status: 200, data: { playlist: lostImport.playlist, importSummary: { matched: 1, missing: 2, total: 3 } }
  });
  assert.equal((await getReceipt(importBody.idempotencyKey, "other")).status, 404);
  assert.equal((await postImport(importBody, "m3u-fixture", "guest")).code, "ACCOUNT_CHANGED");
  const importAfterRemoval = await postImport(importBody);
  assert.equal(importAfterRemoval.status, 200, "replay must recover the import when the source file is gone");
  assert.equal(importAfterRemoval.playlist.id, lostImport.playlist.id);
  assert.deepEqual(importAfterRemoval.importSummary, lostImport.importSummary);
  assert.equal((await postImport({ ...importBody, name: "Different import" })).status, 409);
  assert.equal((await post({ name: "Cross lane", idempotencyKey: importBody.idempotencyKey }, "m3u-fixture")).status, 409);
  const createdByImporter = await post({ name: "Regular creation", idempotencyKey: "cross-lane" }, "m3u-fixture");
  assert.equal(createdByImporter.status, 200);
  assert.equal((await postImport({ ...importBody, idempotencyKey: "cross-lane" })).status, 409,
    "an existing creation key must reject another lane before opening the M3U file");

  const content = "#EXTM3U\nactive.mp3\n";
  const racedPath = path.join(directory, "Concurrent import.m3u");
  fs.writeFileSync(racedPath, content);
  const racedBody = { path: racedPath, idempotencyKey: "m3u-concurrent-file" };
  const concurrentStore = openStore();
  const nativeStat = fs.statSync;
  let concurrentImport;
  try {
    fs.statSync = (candidate, ...options) => {
      if (candidate === racedPath) {
        fs.statSync = nativeStat;
        // Another writer commits after the first receipt lookup, then the file disappears.
        concurrentImport = concurrentStore.importM3uPlaylist(racedBody, { accountId: "m3u-fixture" });
        fs.unlinkSync(racedPath);
      }
      return nativeStat(candidate, ...options);
    };
    const racedReplay = await postImport(racedBody);
    assert(concurrentImport?.playlist?.id);
    assert.equal(racedReplay.status, 200, "a disappearing source must check for a concurrently committed import");
    assert.equal(racedReplay.playlist.id, concurrentImport.playlist.id);
    assert.equal(store.listPlaylists().playlists.filter(playlist => playlist.name === "Concurrent import").length, 1);
  } finally {
    fs.statSync = nativeStat;
    await concurrentStore.stop();
  }
  const alternateActor = await postImport({ content, name: "Other actor import", idempotencyKey: importBody.idempotencyKey }, "other");
  assert.equal(alternateActor.status, 200);
  assert.notEqual(alternateActor.playlist.id, lostImport.playlist.id);
  const legacyImport = await postImport({ content, name: "Legacy import" });
  assert.equal(legacyImport.status, 200);
  assert.notEqual((await postImport({ content, name: "Legacy import" })).playlist.id, legacyImport.playlist.id);
  const failedImport = { content, name: "Rolled back import", idempotencyKey: "rollback-m3u-fixture" };
  const triggerConnection = new DatabaseSync(dbPath);
  try {
    triggerConnection.exec(`CREATE TRIGGER fail_m3u_receipt BEFORE INSERT ON music_playlist_creation_receipts
      WHEN NEW.idempotency_key = 'rollback-m3u-fixture' BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END`);
    assert.equal((await postImport(failedImport)).status, 500);
    assert.equal((await getReceipt(failedImport.idempotencyKey, "m3u-fixture")).status, 404);
    assert(!store.listPlaylists().playlists.some(playlist => playlist.name === failedImport.name));
  } finally {
    triggerConnection.exec("DROP TRIGGER IF EXISTS fail_m3u_receipt");
    triggerConnection.close();
  }
  assert.equal((await postImport(failedImport)).status, 200, "a failed import receipt insert must roll back the playlist and free its key");
  await store.deletePlaylist(lostImport.playlist.id);
  assert.equal((await getReceipt(importBody.idempotencyKey, "m3u-fixture")).status, 410);
  assert.equal((await postImport(importBody)).status, 409, "a deleted import must not be recreated from its receipt");

  const removed = await fetch(`${address}/api/music/playlists/${created.id}`, { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal((await getReceipt(original.idempotencyKey)).status, 410);
  assert.equal((await getReceipt(original.idempotencyKey, "other")).status, 200);
  assert.equal((await post(original)).status, 409, "a replay of a deleted playlist must not create it again");
  assert.equal(store.listPlaylists().playlists.some(playlist => playlist.id === created.id), false);
  assert(store.listPlaylists().playlists.some(playlist => playlist.id === "existing"));
  console.log("Music playlist create and M3U import replay passed (real Chromium transport, isolated HTTP route and SQLite, account scope, legacy callers, rollback and restart)");
} finally {
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await store.stop();
  for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name));
  fs.rmdirSync(directory);
}
