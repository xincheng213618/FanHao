import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { routeMusicApi } from "../src/modules/music/server/routes.js";
import { publicPlaylist } from "../src/modules/music/server/serializers.js";
import { createMusicStore } from "../src/modules/music/server/store.js";

assert(process.argv.slice(2).every(value => value === "--legacy-playlist-order"));
const negative = process.argv.includes("--legacy-playlist-order");
const storeUrl = new URL("../src/modules/music/server/store.js", import.meta.url);
const source = readFileSync(storeUrl, "utf8").replaceAll("\r\n", "\n");
const start = source.indexOf("  function reorderPlaylist("), end = source.indexOf("\n  function trackFile(", start);
assert(start > 0 && end > start);
const current = source.slice(start, end).trimEnd();
// Restore the complete former operation, including its transaction, timestamp,
// input normalization and response. Only this function differs in the oracle.
const previous = `  function reorderPlaylist(playlistId, input = {}) {
    const reordered = mutate((database) => {
      const playlist = database.prepare("SELECT id FROM music_playlists WHERE id = ?").get(playlistId);
      if (!playlist) return false;
      const requested = playlistTrackIdsFromInput(input);
      if (!requested.length) throw httpError(400, "缺少歌曲排序");
      const existing = database
        .prepare(
          \`
          SELECT track_id
          FROM music_playlist_items
          WHERE playlist_id = ?
          ORDER BY sort_order ASC, added_at ASC
        \`
        )
        .all(playlistId)
        .map((row) => row.track_id);
      const existingSet = new Set(existing);
      const ordered = requested.filter((trackId) => existingSet.has(trackId));
      if (!ordered.length) throw httpError(400, "没有可排序的歌曲");
      const orderedSet = new Set(ordered);
      const nextOrder = [...ordered, ...existing.filter((trackId) => !orderedSet.has(trackId))];
      const now = new Date().toISOString();
      const updateItem = database.prepare("UPDATE music_playlist_items SET sort_order = ? WHERE playlist_id = ? AND track_id = ?");
      nextOrder.forEach((trackId, index) => updateItem.run(index + 1, playlistId, trackId));
      database.prepare("UPDATE music_playlists SET updated_at = ? WHERE id = ?").run(now, playlistId);
      return playlistDetail(playlistId);
    });
    return reordered || null;
  }`;
assert.notEqual(current, previous);
const restored = source.replace(current, previous);
assert.equal(restored.replace(previous, current), source);
const absolute = restored.replace(/from "(\.\/[^"]+)"/gu, (_, relative) => `from ${JSON.stringify(new URL(relative, storeUrl).href)}`);
const { createMusicStore: previousFactory } = await import(`data:text/javascript;base64,${Buffer.from(absolute).toString("base64")}`);

// Private in-memory stores only: no workers, services, media or filesystem DB.
const nativePrepare = DatabaseSync.prototype.prepare, NativeDate = Date;
const owners = [], connections = [];
let clock = NativeDate.parse("2026-10-15T00:00:00Z"), measuring = null, fault = null;
let comparisons = 0;
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
};
DatabaseSync.prototype.prepare = function (sql, ...args) {
  const db = this;
  if (!connections.includes(db)) connections.push(db);
  const statement = nativePrepare.call(db, sql, ...args);
  const kind = sql.startsWith("UPDATE music_playlist_items SET sort_order") ? "item"
    : sql.startsWith("UPDATE music_playlists SET updated_at") ? "metadata" : "";
  return new Proxy(statement, { get(target, name) {
    const value = Reflect.get(target, name, target);
    if (typeof value !== "function") return value;
    return (...input) => {
      if (measuring?.db === db) {
        if (name === "get" || name === "all") measuring.reads++;
        if (name === "all" && sql.includes("FROM music_playlist_items i") && sql.includes("ORDER BY i.sort_order")) measuring.playlistDetails++;
        if (name === "all" && sql.includes("FROM music_playlists p")) measuring.playlistListSql = sql;
        if (name === "all" && measuring.adjacentQueries && sql.trimStart().startsWith("SELECT t.id FROM music_playlist_items i")) measuring.adjacentQueries.push(sql);
        if (name === "run" && kind) measuring[kind]++;
      }
      if (fault?.db === db && name === "run" && kind === fault.kind && --fault.remaining === 0) throw fault.error;
      return value.apply(target, input);
    };
  } });
};
function open(factory, count) {
  const store = factory({ dbPath: ":memory:", roots: [], scanWorker: {
    start() { assert.fail("no worker start"); }, scan() { assert.fail("no media scan"); }, async stop() {}
  } });
  store.summary();
  const db = connections.at(-1), owner = { store, db }; owners.push(owner);
  db.exec("BEGIN; INSERT INTO music_playlists VALUES('p','Fixture','Synthetic','initial','initial');"
    + "INSERT INTO music_playlists VALUES('other','Other playlist','','initial','initial')");
  db.prepare("INSERT INTO music_artists(id,name,source_root,source_path,relative_path,track_count,status,updated_at) VALUES('a','Artist','','a','a',?,'ok','fixture')").run(count);
  db.prepare("INSERT INTO music_albums(id,artist_id,title,source_root,source_path,relative_path,track_count,updated_at) VALUES('al','a','Album','','al','al',?,'fixture')").run(count);
  const track = db.prepare("INSERT INTO music_tracks(id,artist_id,album_id,title,source_root,source_path,relative_path,file_name,ext,status,updated_at) VALUES(?,'a','al',?,'synthetic',?,?,?,'.mp3','ok','fixture')");
  const item = db.prepare("INSERT INTO music_playlist_items VALUES('p',?,?,'added')");
  for (let i = 0; i < count; i++) {
    track.run(`t${i}`, `Track ${i}`, `synthetic/${i}`, `${i}`, `${i}.mp3`);
    item.run(`t${i}`, i + 1);
  }
  db.exec("INSERT INTO music_playlist_items VALUES('other','t0',73,'other-added'); COMMIT");
  return owner;
}
const pair = count => ({ old: open(previousFactory, count), current: open(negative ? previousFactory : createMusicStore, count) });
const each = (value, action) => { action(value.old); action(value.current); };
function snapshot(owner) {
  return {
    playlists: owner.db.prepare("SELECT * FROM music_playlists ORDER BY id").all(),
    items: owner.db.prepare("SELECT playlist_id,track_id,quote(sort_order) AS stored_order,typeof(sort_order) AS type,added_at FROM music_playlist_items ORDER BY playlist_id,track_id").all()
  };
}
function read(owner, input, id = "p") {
  measuring = { db: owner.db, item: 0, metadata: 0, reads: 0, playlistDetails: 0 };
  try { return { response: owner.store.reorderPlaylist(id, input), ...measuring }; }
  finally { measuring = null; }
}
function compare(value, input, id = "p") {
  clock += 1000;
  const beforeOther = snapshot(value.current).items.filter(row => row.playlist_id === "other");
  const old = read(value.old, input, id), current = read(value.current, input, id);
  assert.deepEqual(current.response, old.response, "complete response and track order");
  assert.equal(JSON.stringify(current.response), JSON.stringify(old.response));
  assert.deepEqual(snapshot(value.current), snapshot(value.old), "complete persisted order and timestamps");
  assert.deepEqual(snapshot(value.current).items.filter(row => row.playlist_id === "other"), beforeOther, "other playlists stay unchanged");
  assert.equal(current.reads, old.reads, "reuse the original read rather than add another query");
  assert.equal(current.metadata, old.metadata, "playlist updated_at must still be written on no-op order requests");
  comparisons++;
  return { old, current };
}
function caught(action) { try { action(); } catch (error) { return error; } assert.fail("expected failure"); }

async function verifyPlaylistListing() {
  const owner = open(createMusicStore, 5);
  const { db } = owner;
  const joinSql = `SELECT p.*, COUNT(i.track_id) AS track_count
    FROM music_playlists p LEFT JOIN music_playlist_items i ON i.playlist_id = p.id
    GROUP BY p.id ORDER BY p.updated_at DESC, p.created_at DESC`;
  async function compareList(label) {
    const playlists = db.prepare(joinSql).all().map(publicPlaylist);
    const response = {}, observed = { db, reads: 0, playlistDetails: 0 };
    measuring = observed;
    try {
      assert(await routeMusicApi({ method: "GET" }, response, new URL("http://fixture/api/music/playlists"), {
        musicStore: owner.store,
        sendJson: (res, status, data) => Object.assign(res, { status, data })
      }));
    } finally { measuring = null; }
    assert.equal(response.status, 200);
    assert.equal(JSON.stringify(response.data), JSON.stringify({ playlists, total: playlists.length }), label);
    assert.equal(observed.reads, 1, "playlist list uses one snapshot and one row-returning read");
    return { playlists, sql: observed.playlistListSql };
  }

  db.exec(`INSERT INTO music_playlists VALUES('empty','Empty','','initial','initial');
    INSERT INTO music_playlist_items VALUES('p','orphan',7,'added');
    INSERT INTO music_playlist_items VALUES('no-playlist','orphan',1,'added');
    UPDATE music_tracks SET status='missing' WHERE id='t0';
    DELETE FROM music_tracks WHERE id='t1'; ANALYZE`);
  const first = await compareList("playlist list retains ties, empty playlists and unavailable members");
  assert.equal(first.playlists.find(row => row.id === "p").trackCount, 6);
  assert.equal(first.playlists.find(row => row.id === "empty").trackCount, 0);
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${first.sql}`).all().map(row => row.detail);
  assert(plan.some(step => step.includes("CORRELATED SCALAR SUBQUERY")));
  assert(plan.some(step => step.includes("COVERING INDEX sqlite_autoindex_music_playlist_items_1 (playlist_id=?)")));
  assert(!plan.some(step => step.endsWith("LEFT-JOIN")), "membership rows stay out of the outer playlist aggregate");

  db.exec("DELETE FROM music_playlist_items WHERE playlist_id='p' AND track_id='orphan'");
  const afterDelete = await compareList("a new request observes membership changes");
  assert.equal(afterDelete.playlists.find(row => row.id === "p").trackCount, 5);

  db.exec(`CREATE TEMP TABLE music_playlists(id TEXT COLLATE NOCASE, name TEXT, description TEXT, created_at TEXT, updated_at TEXT);
    CREATE INDEX temp.fixture_playlist_group ON music_playlists(id);
    CREATE TEMP TABLE music_playlist_items(playlist_id TEXT, track_id TEXT);
    INSERT INTO music_playlists VALUES ('same','First','','a','a'), ('SAME','Second','','a','a'),
      ('same','Third','','a','a'), (NULL,'Null first','','a','a'), (NULL,'Null second','','a','a');
    INSERT INTO music_playlist_items VALUES ('same','member'), ('same','member-two'), ('same',NULL),
      ('SAME','uppercase'), (NULL,'unowned');`);
  const legacy = await compareList("legacy collations, duplicate parents and nullable fields retain the join count");
  assert.equal(legacy.playlists.find(row => row.id === "same").trackCount, 5);
  assert.equal(legacy.playlists.find(row => row.id === "").trackCount, 0);

  db.exec("DELETE FROM temp.music_playlists");
  const empty = await compareList("orphan memberships cannot create playlists");
  assert.deepEqual(empty.playlists, []);
}

async function verifyPlaylistAdjacency() {
  const tracks = 30_000;
  const { store, db } = open(createMusicStore, tracks);
  db.exec(`INSERT INTO music_playlist_items
    SELECT 'sparse', track_id, CASE WHEN sort_order % 791 = 0 THEN NULL ELSE sort_order % 11 END,
      'day' || (sort_order % 3) FROM music_playlist_items WHERE playlist_id='p' AND sort_order % 113 = 0;
    INSERT INTO music_playlist_items VALUES('sparse','orphan',0,'added');
    UPDATE music_tracks SET duration_ms=(CAST(substr(id,2) AS INTEGER) % 7),
      title='Title ' || (CAST(substr(id,2) AS INTEGER) % 5);
    UPDATE music_tracks SET status='missing' WHERE id IN ('t225','t338');`);
  const oldSql = `SELECT t.id FROM music_playlist_items i JOIN music_tracks t ON t.id = i.track_id
    WHERE i.playlist_id = ? AND t.status = 'ok' ORDER BY i.sort_order ASC, i.added_at ASC LIMIT 2000`;
  const sequence = db.prepare(oldSql).all("sparse").map(row => row.id);
  const tiedPosition = sequence[Math.floor(sequence.length / 2)];
  const movePlan = sql => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("sparse").map(row => row.detail);
  assert.match(movePlan(oldSql)[0], /^SEARCH t USING COVERING INDEX idx_music_tracks_duration_sort \(status=\?\)$/u);
  let comparisons = 0, candidateSql = "";
  async function read(track, playlist, legacy = false) {
    const response = {}, observed = { db, adjacentQueries: [] };
    if (legacy) db.exec("BEGIN");
    measuring = observed;
    const started = performance.now();
    try {
      const url = new URL(`/api/music/tracks/${track}?playlist=${playlist}`, "http://fixture");
      assert(await routeMusicApi({ method: "GET" }, response, url, {
        musicStore: store, sendJson: (res, status, data) => Object.assign(res, { status, data }),
        notFound: res => Object.assign(res, { status: 404, data: { error: "未找到" } })
      }));
      return { response, elapsed: performance.now() - started, sql: observed.adjacentQueries[0] || "" };
    } finally {
      measuring = null;
      if (legacy) db.exec("ROLLBACK");
    }
  }
  for (const [id, playlist, expected, status = 200] of [
    [sequence[0], "sparse", { prevId: "", nextId: sequence[1] }],
    [tiedPosition, "sparse"], [sequence.at(-1), "sparse", { nextId: "" }],
    ["t1", "unknown", { prevId: "", nextId: "" }],
    ["t1999", "p", { prevId: "t1998", nextId: "t2000" }],
    ["t2001", "p", { prevId: "t2000", nextId: "" }],
    ["t2002", "p", { prevId: "", nextId: "" }],
    ["t225", "sparse", null, 404]
  ]) {
    const before = await read(id, playlist, true), after = await read(id, playlist);
    assert.equal(after.response.status, status);
    assert.equal(JSON.stringify(after.response), JSON.stringify(before.response), `${playlist}/${id} full response`);
    for (const [key, value] of Object.entries(expected || {})) assert.equal(after.response.data[key], value, `${playlist}/${id} ${key}`);
    if (after.response.status === 200) {
      assert.match(after.sql, /CROSS JOIN music_tracks/u, "the eligible query reads the known playlist first");
      candidateSql = after.sql;
    }
    comparisons++;
  }
  assert.match(movePlan(candidateSql)[0], /^SEARCH i USING INDEX sqlite_autoindex_music_playlist_items_1 \(playlist_id=\?\)$/u);
  for (const playlist of ["sparse", "p", "unknown"]) {
    assert.deepEqual(db.prepare(candidateSql).all(playlist), db.prepare(oldSql).all(playlist), `${playlist} complete bounded ID order`);
  }
  const samples = [[], []];
  for (let pass = 0; pass < 11; pass++) {
    for (const option of pass % 2 ? [0, 1] : [1, 0]) {
      const sample = await read(tiedPosition, "sparse", option === 0);
      if (pass >= 2) samples[option].push(sample.elapsed);
    }
  }
  const [beforeMs, afterMs] = samples.map(values => values.sort((a, b) => a - b)[values.length >> 1]);

  db.exec("PRAGMA reverse_unordered_selects=ON");
  const reversed = await read(tiedPosition, "sparse");
  assert.doesNotMatch(reversed.sql, /CROSS JOIN music_tracks/u);
  assert.equal(JSON.stringify(reversed.response), JSON.stringify((await read(tiedPosition, "sparse", true)).response));
  comparisons++;
  db.exec("PRAGMA reverse_unordered_selects=OFF");

  db.exec(`DROP INDEX idx_music_tracks_duration_sort;
    CREATE INDEX idx_music_tracks_duration_sort ON music_tracks(status, duration_ms ASC, title COLLATE NOCASE, id COLLATE BINARY)`);
  const differentIndex = await read(tiedPosition, "sparse");
  assert.doesNotMatch(differentIndex.sql, /CROSS JOIN music_tracks/u);
  assert.equal(JSON.stringify(differentIndex.response), JSON.stringify((await read(tiedPosition, "sparse", true)).response));
  comparisons++;
  return { tracks, playlistTracks: sequence.length, comparisons, beforeMs, afterMs };
}

async function membershipRoute(owner, method, playlistId, trackId, query = "", operation = "") {
  const tracks = `/api/music/playlists/${playlistId}/tracks`;
  const suffix = operation ? `/${operation}` : method === "DELETE" ? `/${trackId}` : "";
  const url = new URL(`${tracks}${suffix}${query}`, "http://fixture");
  const response = {};
  measuring = { db: owner.db, metadata: 0, reads: 0, playlistDetails: 0 };
  try {
    assert(await routeMusicApi({ method }, response, url, {
      musicStore: owner.store,
      readJsonBody: () => Array.isArray(trackId) ? { trackIds: trackId } : { trackId },
      notFound: target => { target.status = 404; },
      sendJson: (target, status, data) => Object.assign(target, { status, data })
    }));
    return { ...response, playlistDetails: measuring.playlistDetails };
  } finally { measuring = null; }
}

async function verifyMembershipReceipts() {
  const full = open(createMusicStore, 1000);
  const receipt = open(createMusicStore, 1000);
  const metrics = [];
  clock += 5000; // Expire the summary from before the fixture was seeded.
  for (const [method, query, total] of [
    ["DELETE", "", 999],
    ["POST", "?return=unknown", 1000],
    ["POST", "", 1000],
    ["DELETE", "", 999],
    ["DELETE", "", 999]
  ]) {
    clock += 1000;
    const legacy = await membershipRoute(full, method, "p", "t0", query);
    const compact = await membershipRoute(receipt, method, "p", "t0", "?return=receipt");
    assert.equal(legacy.status, 200);
    assert.equal(legacy.playlistDetails, 1);
    assert.equal(legacy.data.tracks.length, total);
    assert.deepEqual(legacy.data, full.store.playlistDetail("p"));
    assert.deepEqual(compact, { status: 200, data: { ok: true }, playlistDetails: 0 });
    assert.deepEqual(snapshot(receipt), snapshot(full), "receipt writes must persist the same membership and timestamp");
    metrics.push({ method, legacyBytes: Buffer.byteLength(JSON.stringify(legacy.data)), receiptBytes: Buffer.byteLength(JSON.stringify(compact.data)) });
  }
  for (const [method, playlistId, trackId] of [["POST", "absent", "t0"], ["DELETE", "absent", "t0"], ["POST", "p", "absent"], ["POST", "p", ""]]) {
    const before = snapshot(receipt);
    const legacy = await membershipRoute(full, method, playlistId, trackId);
    assert(legacy.status >= 400);
    assert.deepEqual(await membershipRoute(receipt, method, playlistId, trackId, "?return=receipt"), legacy);
    assert.deepEqual(snapshot(receipt), before);
  }
  const before = snapshot(receipt);
  const error = new Error("controlled receipt timestamp failure");
  fault = { db: receipt.db, kind: "metadata", remaining: 1, error };
  try { assert.equal(caught(() => receipt.store.addToPlaylist("p", "t0", { receiptOnly: true })), error); }
  finally { fault = null; }
  assert.deepEqual(snapshot(receipt), before, "failed receipt writes must roll back membership");
  return metrics;
}

async function verifyBatchMembership() {
  const owner = open(createMusicStore, 7);
  owner.db.exec("DELETE FROM music_playlist_items WHERE playlist_id='p' AND track_id NOT IN ('t0','t1','t2');"
    + "UPDATE music_playlist_items SET sort_order='legacy' WHERE playlist_id='p' AND track_id='t1';"
    + "UPDATE music_tracks SET status='missing' WHERE id='t5'");
  const add = (ids, id = "p") => membershipRoute(owner, "POST", id, ids, "?return=receipt");
  const selected = ["t4", "t2", "t3", "missing", "t5", " t4 "];
  const before = snapshot(owner);
  owner.db.exec("CREATE TRIGGER reject_batch_item BEFORE INSERT ON music_playlist_items WHEN NEW.track_id='t3' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
  assert.throws(() => owner.store.addTracksToPlaylist("p", selected), /fixture failure/);
  assert.deepEqual(snapshot(owner), before, "all inserts, legacy normalization, and timestamp roll back together");
  owner.db.exec("DROP TRIGGER reject_batch_item");

  clock += 1000;
  assert.deepEqual(await add(selected), {
    status: 200, data: { ok: true, addedCount: 2, alreadyPresentCount: 1, unavailableCount: 2 }, playlistDetails: 0
  });
  assert.deepEqual(owner.store.playlistDetail("p").tracks.map(track => track.id), ["t0", "t2", "t1", "t4", "t3"]);
  const saved = snapshot(owner);
  assert.deepEqual(saved.items.filter(row => row.playlist_id === "other"), before.items.filter(row => row.playlist_id === "other"));
  clock += 1000;
  assert.deepEqual((await add(selected)).data, { ok: true, addedCount: 0, alreadyPresentCount: 3, unavailableCount: 2 });
  assert.equal((await add(["t6"], "absent")).status, 404);
  for (const ids of [[], ["t6", 42], Array.from({ length: 2001 }, (_, i) => `item-${i}`)]) {
    assert.equal((await add(ids)).status, 400);
  }
  assert.deepEqual(snapshot(owner), saved, "retries and invalid requests leave saved rows and timestamps unchanged");
  assert.deepEqual((await add(Array.from({ length: 2000 }, (_, i) => `item-${i}`))).data,
    { ok: true, addedCount: 0, alreadyPresentCount: 0, unavailableCount: 2000 });

  const remove = (ids, id = "p") => membershipRoute(owner, "POST", id, ids, "", "remove");
  const selectedForRemoval = ["t2", "t0", "missing", " t2 "];
  owner.db.exec("CREATE TRIGGER reject_batch_remove BEFORE DELETE ON music_playlist_items WHEN OLD.track_id='t0' BEGIN SELECT RAISE(ABORT, 'fixture remove failure'); END");
  assert.throws(() => owner.store.removeTracksFromPlaylist("p", selectedForRemoval), /fixture remove failure/);
  assert.deepEqual(snapshot(owner), saved, "a failed second removal must roll back the whole batch");
  owner.db.exec("DROP TRIGGER reject_batch_remove");
  clock += 1000;
  assert.deepEqual(await remove(selectedForRemoval), {
    status: 200, data: { ok: true, removedCount: 2, alreadyAbsentCount: 1 }, playlistDetails: 0
  });
  const afterRemoval = snapshot(owner);
  assert.deepEqual(afterRemoval.items, saved.items.filter(row => row.playlist_id !== "p" || !["t0", "t2"].includes(row.track_id)),
    "batch removal must retain exact order values and leave all other playlists alone");
  assert.deepEqual(owner.store.playlistDetail("p").tracks.map(track => track.id), ["t1", "t4", "t3"]);
  assert.equal(owner.store.listTracks(new URLSearchParams()).tracks.some(track => track.id === "t0"), true,
    "removing playlist membership must leave the catalogue track available");
  clock += 1000;
  assert.deepEqual((await remove(selectedForRemoval)).data, { ok: true, removedCount: 0, alreadyAbsentCount: 3 });
  assert.equal((await remove(["t1"], "absent")).status, 404);
  for (const ids of [[], ["t1", 42], Array.from({ length: 2001 }, (_, i) => `item-${i}`)]) assert.equal((await remove(ids)).status, 400);
  assert.deepEqual(snapshot(owner), afterRemoval, "duplicate or invalid removals must not update playlist metadata");
}

async function verifyOrderReceipts() {
  // Request a compact result and compare it to the ordinary route in a
  // separate database, including unavailable songs and legacy sort positions.
  const count = 2150, full = open(createMusicStore, count), compact = open(createMusicStore, count);
  for (const { db } of [full, compact]) db.exec(`
    UPDATE music_tracks SET status='missing' WHERE id='t5';
    DELETE FROM music_tracks WHERE id='t7';
    UPDATE music_playlist_items SET sort_order=9223372036854775807 WHERE playlist_id='p' AND track_id='t8';
    UPDATE music_playlist_items SET sort_order=NULL WHERE playlist_id='p' AND track_id='t9';
  `);
  const submit = async (owner, method, trackIds, query, id = "p") => {
    const url = new URL(`/api/music/playlists/${id}/tracks/order${query}`, "http://fixture");
    const response = {};
    measuring = { db: owner.db, item: 0, metadata: 0, reads: 0, playlistDetails: 0 };
    try {
      assert(await routeMusicApi({ method }, response, url, {
        musicStore: owner.store,
        readJsonBody: () => ({ trackIds }),
        notFound: target => { target.status = 404; },
        sendJson: (target, status, data) => Object.assign(target, { status, data })
      }));
      return { ...response, reads: measuring.reads, details: measuring.playlistDetails, updates: measuring.item };
    } finally { measuring = null; }
  };
  const reversed = Array.from({ length: count }, (_, index) => `t${count - 1 - index}`);
  const report = [];
  for (const [method, ids] of [["PUT", ["t5", "unknown", "t7", "t3", "t3"]], ["PATCH", reversed], ["PUT", reversed]]) {
    clock += 5000;
    const expected = await submit(full, method, ids, "");
    const actual = await submit(compact, method, ids, "?return=receipt");
    assert.equal(expected.status, 200);
    assert.equal(actual.status, 200);
    assert.deepEqual(Object.keys(actual.data).sort(), ["playlist", "total", "trackIds"], "compact sorting returns only the playlist and its visible order");
    assert.deepEqual(actual.data.playlist, expected.data.playlist);
    assert.equal(actual.data.total, count - 2);
    assert.deepEqual(actual.data.trackIds, expected.data.tracks.map(track => track.id));
    assert.deepEqual(snapshot(compact), snapshot(full), "compact sorting must preserve membership, order and timestamps");
    assert.equal(actual.updates, expected.updates);
    assert.equal(actual.details, 0, "no playlist detail or facet construction for a receipt");
    assert.equal(actual.reads, 2, "reuse the playlist and ordering reads inside the write transaction");
    const fullBytes = Buffer.byteLength(JSON.stringify(expected.data));
    const bytes = Buffer.byteLength(JSON.stringify(actual.data));
    assert(bytes < fullBytes / 10, "the compact response must not grow with track metadata");
    report.push({ method, updated: actual.updates, fullReads: expected.reads, reads: actual.reads, fullBytes, bytes });
  }
  const before = snapshot(compact);
  for (const [ids, id, status] of [[[], "p", 400], [["unknown"], "p", 400], [["t3"], "absent", 404]]) {
    assert.equal((await submit(compact, "PUT", ids, "?return=receipt", id)).status, status);
  }
  assert.deepEqual(snapshot(compact), before);
  const ordinary = await submit(compact, "PUT", reversed, "?return=other");
  assert.deepEqual(ordinary.data, compact.store.playlistDetail("p"), "only explicit receipt requests may omit the full response");
  return report;
}

async function verifyOrderBeyondCreationLimit() {
  const count = 2150;
  const owner = open(createMusicStore, count);
  const url = new URL("/api/music/playlists/p/tracks/order", "http://fixture");
  const submitOrder = async (trackIds) => {
    const response = {};
    assert(await routeMusicApi({ method: "PUT" }, response, url, {
      musicStore: owner.store,
      readJsonBody: () => ({ trackIds }),
      notFound: target => { target.status = 404; },
      sendJson: (target, status, data) => Object.assign(target, { status, data })
    }));
    return response;
  };

  const requested = Array.from({ length: count }, (_, index) => `t${index}`);
  const moved = requested.pop();
  requested.splice(2050, 0, moved);
  const result = await submitOrder(requested);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.tracks.map(track => track.id), requested,
    "the API must persist reorder intent beyond the first 2,000 tracks");
  assert.deepEqual(owner.store.playlistDetail("p").tracks.map(track => track.id), requested);

  const partial = await submitOrder([...Array.from({ length: 2001 }, (_, index) => `missing-${index}`), moved]);
  assert.equal(partial.status, 200, "unknown IDs earlier in the request must not hide a valid requested track");
  assert.deepEqual(partial.data.tracks.map(track => track.id), [moved, ...requested.filter(id => id !== moved)]);

  const created = owner.store.createPlaylist({ name: "Limited batch creation", trackIds: requested });
  assert.deepEqual(created.tracks.map(track => track.id), requested.slice(0, 2000), "batch creation keeps its own limit");

  const batch = requested.filter(id => id !== "t0").slice(0, 2000);
  assert.deepEqual((await membershipRoute(owner, "POST", "other", batch, "?return=receipt")).data,
    { ok: true, addedCount: 2000, alreadyPresentCount: 0, unavailableCount: 0 });
  assert.deepEqual(owner.store.playlistDetail("other").tracks.map(track => track.id), ["t0", ...batch]);
  assert.deepEqual((await membershipRoute(owner, "POST", "other", batch, "", "remove")).data,
    { ok: true, removedCount: 2000, alreadyAbsentCount: 0 });
  assert.deepEqual(owner.store.playlistDetail("other").tracks.map(track => track.id), ["t0"]);
  return count;
}

const metrics = [];
try {
  const large = pair(1000);
  for (const [name, expected] of [["swap-two", 2], ["repeat-same-order", 0]]) {
    const result = compare(large, { trackIds: ["t1", "t0"] });
    assert.equal(result.current.response.tracks.length, 1000);
    assert.deepEqual(result.current.response.tracks.slice(0, 3).map(row => row.id), ["t1", "t0", "t2"]);
    assert.equal(result.current.response.playlist.updatedAt, new Date(clock).toISOString());
    assert.equal(result.old.item, 1000);
    metrics.push({ name, previousItemUpdates: result.old.item, itemUpdates: result.current.item });
    assert.equal(result.current.item, expected, `${name}: unchanged playlist positions must not issue UPDATE`);
  }
  compare(large, { trackIds: ["t999", "unknown", "t999", { track_id: " t0 " }] });
  compare(large, { tracks: Array.from({ length: 1000 }, (_, i) => ({ id: `t${999 - i}` })) });

  const legacy = pair(10);
  each(legacy, owner => {
    const values = [null, -2, 0, 4, 4, 2.5, "legacy", 9007199254740993n, new Uint8Array([49]), "3"];
    values.forEach((value, i) => owner.db.prepare("UPDATE music_playlist_items SET sort_order=? WHERE playlist_id='p' AND track_id=?").run(value, `t${i}`));
    owner.db.exec("UPDATE music_tracks SET status='missing' WHERE id='t3'; DELETE FROM music_tracks WHERE id='t7'");
  });
  const existing = legacy.current.db.prepare("SELECT track_id FROM music_playlist_items WHERE playlist_id='p' ORDER BY sort_order,added_at").all().map(row => row.track_id);
  const expectedOrder = ["t4", "t1", ...existing.filter(id => !["t4", "t1"].includes(id))];
  const normalized = compare(legacy, { trackIds: [{ id: " t4 " }, "absent", { track_id: "t1" }, "t4"] });
  const persisted = legacy.current.db.prepare("SELECT track_id,sort_order,typeof(sort_order) AS type FROM music_playlist_items WHERE playlist_id='p' ORDER BY sort_order").all();
  assert.deepEqual(persisted.map(row => row.track_id), expectedOrder);
  assert.deepEqual(persisted.map(row => row.sort_order), Array.from({ length: 10 }, (_, i) => i + 1));
  assert(persisted.every(row => row.type === "integer"));
  assert.deepEqual(normalized.current.response.tracks.map(row => row.id), expectedOrder.filter(id => !["t3", "t7"].includes(id)));
  assert.equal(compare(legacy, { trackIds: expectedOrder }).current.item, negative ? 10 : 0);

  for (const input of [{}, { trackIds: [] }, { trackIds: ["unknown"] }]) each(legacy, owner => {
    const before = snapshot(owner), error = caught(() => owner.store.reorderPlaylist("p", input));
    assert.equal(error.statusCode, 400);
    assert.deepEqual(snapshot(owner), before, "invalid input must roll back");
  });
  assert.equal(compare(legacy, { trackIds: ["t0"] }, "absent").current.response, null);
  for (const kind of ["item", "metadata"]) {
    const value = pair(6), error = new Error(`controlled ${kind} write failure`);
    each(value, owner => {
      const before = snapshot(owner);
      fault = { db: owner.db, kind, remaining: kind === "item" ? 2 : 1, error };
      try { assert.equal(caught(() => owner.store.reorderPlaylist("p", { trackIds: ["t5", "t4"] })), error); }
      finally { fault = null; }
      assert.deepEqual(snapshot(owner), before, "a partial reorder or timestamp failure must roll back every write");
    });
    compare(value, { trackIds: ["t5", "t4"] });
  }
  const membership = negative ? [] : await verifyMembershipReceipts();
  if (!negative) {
    await verifyBatchMembership();
    await verifyPlaylistListing();
  }
  const playlistAdjacency = negative ? null : await verifyPlaylistAdjacency();
  const largeOrderTracks = negative ? 0 : await verifyOrderBeyondCreationLimit();
  const orderReceipts = negative ? [] : await verifyOrderReceipts();
  console.log(JSON.stringify({ musicPlaylistOrder: "ok", comparisons, privateDatabases: owners.length, metrics, membership, largeOrderTracks, playlistAdjacency, orderReceipts }));
} finally {
  fault = null; measuring = null;
  try { for (const owner of owners) await owner.store.stop(); }
  finally { DatabaseSync.prototype.prepare = nativePrepare; globalThis.Date = NativeDate; }
}
