import assert from "node:assert/strict";
import { routeMusicApi } from "../src/modules/music/server/routes.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { createMusicStore } from "../src/modules/music/server/store.js";
import { writeScanRecords } from "../src/modules/music/server/scan.js";
import { SMART_MIXES } from "../src/modules/music/server/smart-mix.js";
import { TRACK_LIST_COLUMNS } from "../src/modules/music/server/track-query.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

assert(process.argv.slice(2).every(value => value === "--legacy-wide-tracks"));
const negative = process.argv.includes("--legacy-wide-tracks");
assert.equal(TRACK_LIST_COLUMNS.split(",").length, 18);
const storePath = new URL("../src/modules/music/server/store.js", import.meta.url);
const lyricPath = new URL("../src/modules/music/server/lyrics-search.js", import.meta.url);
const snapshots = [
  ["music-track-projection-store-legacy.txt", "fc59887c18e98dafb9a099b9b3033d17c0d4fc8fadb28be300fa8e2a56e9a2e4"],
  ["music-track-projection-lyrics-legacy.txt", "76e0c8da898e950b517a25d5f38806f5af8b8b794277ab7b94e3e2f8eab6c94a"]
].map(([name, sha]) => {
  const source = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(source).digest("hex"), sha, "complete captured pre-projection implementation");
  return source;
});
const absolute = (source, path) => source.replace(/from "(\.\/[^"]+)"/gu, (_, value) => `from ${JSON.stringify(new URL(value, path).href)}`);
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
// The projection oracle keeps the hash-pinned former wide-row owner. Adapt
// only its independent listTracks snapshot/empty-page kernel to today's page
// lifetime, restoring t.*, native prepare and the pinned owner's cache entry points. Also keep the
// independent indexed lyric count's join order identical on both sides.
// Empty-page compatibility and snapshot races have their own dedicated fixture.
const currentSource = readFileSync(storePath, "utf8").replaceAll("\r\n", "\n");
function trackPageKernel(source) {
  const start = source.indexOf("  function listTracks(urlOrOptions = {}) {"), end = source.indexOf("  function searchLyrics(", start);
  assert(start >= 0 && end > start, "one bounded listTracks page kernel");
  const kernel = source.slice(start, end);
  assert.equal(source.split(kernel).length, 2, "page adapter replaces one complete kernel");
  return kernel;
}
const currentKernel = trackPageKernel(currentSource), historicalKernel = trackPageKernel(snapshots[0]);
const kernelFunctions = text => [...text.matchAll(/^  function (\w+)\(/gmu)].map(match => match[1]);
assert.deepEqual(kernelFunctions(currentKernel), ["listTracks", "trackCountBoundsPageRows"], "the adapter admits only the page owner and its eligibility proof");
assert.deepEqual(kernelFunctions(historicalKernel), ["listTracks"], "the pinned historical replacement contains only the page owner");
assert.match(currentKernel, /function trackCountBoundsPageRows\(database\)/, "include the current nonzero-page eligibility proof with its page owner");
const publicationSql = /scanPublicationStatement \|\|= database\.prepare\(`([\s\S]*?)`\);/u.exec(currentSource)?.[1];
assert(publicationSql, "adapt the current publication read to the historical owner's lack of a cached statement");
const historicalPublication = `(() => {
        const { revision, scanned_at } = database.prepare(${JSON.stringify(publicationSql)}).get();
        return JSON.stringify([revision ?? "", scanned_at ?? ""]);
      })()`;
const wideChanges = [
  ["pageCatalogueRevision(database, reusableCount)", historicalPublication],
  ["readSummary(database)", "summary()"],
  ["rows = prepareTrackList(database, pageSql)", "rows = database.prepare(pageSql)"],
  ["order, pageSql, pageArgs, prepareTrackList)", "order, pageSql, pageArgs)"],
  ["SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name", "SELECT t.*, a.name AS artist_name"]
];
let wideKernel = currentKernel;
for (const [projected, wide] of wideChanges) {
  assert.equal(wideKernel.split(projected).length, 2, "adapt only one track-page slot");
  wideKernel = wideKernel.replace(projected, wide);
}
let restoredKernel = wideKernel;
for (const [projected, wide] of wideChanges.toReversed()) restoredKernel = restoredKernel.replace(wide, projected);
assert.equal(restoredKernel, currentKernel, "page adapter preserves every current SQL predicate, binding and snapshot byte outside the adapted slots");
// Add the publication reads to the former smart page inside the fixture's
// outer snapshot. Its count, full-row query and existing fields stay pinned.
const smartCondition = "    const condition = smartMixCondition(mix);";
const smartField = "      smartPlaylist: publicSmartPlaylist(mix, total),";
const smartScope = `    const scanRevision = ${historicalPublication};\n${smartCondition}`;
const smartFields = `${smartField}\n      catalogueRevision: trackPageRevision(database, scanRevision, total, mix),`;
const historicalStore = snapshots[0].replace(historicalKernel, wideKernel)
  .replace(smartCondition, smartScope).replace(smartField, smartFields);
assert.equal(historicalStore.replace(smartFields, smartField).replace(smartScope, smartCondition).replace(wideKernel, historicalKernel),
  snapshots[0], "the adapted owner round-trips to the complete pinned historical snapshot");
const historicalCount = `SELECT COUNT(*) AS count FROM music_search
       JOIN music_tracks t ON t.id = music_search.track_id
       JOIN music_lyrics l ON l.track_id = t.id
       WHERE t.status = 'ok' AND music_search MATCH ?`;
const currentCount = `SELECT CASE WHEN EXISTS (SELECT 1 FROM music_tracks WHERE status = 'ok') THEN (
         SELECT COUNT(*) FROM music_search
         CROSS JOIN music_tracks t ON t.id = music_search.track_id
         CROSS JOIN music_lyrics l ON l.track_id = t.id
         WHERE t.status = 'ok' AND music_search MATCH ?
       ) ELSE 0 END AS count`;
assert.equal(snapshots[1].split(historicalCount).length, 2, "adapt only the independent count");
const historicalLyrics = snapshots[1].replace(historicalCount, currentCount);
assert.equal(historicalLyrics.replace(currentCount, historicalCount), snapshots[1], "keep the captured wide lyrics page byte-identical");
const oldLyricUrl = moduleUrl(absolute(historicalLyrics, lyricPath));
const historicalImports = `import { readSparseFavoriteAlbumRows, trackPageRevision } from ${JSON.stringify(new URL("track-query.js", storePath).href)};
import { readSparseStatePage } from ${JSON.stringify(new URL("played-track-page.js", storePath).href)};
`;
const oldStoreUrl = moduleUrl(absolute(historicalImports + historicalStore
  .replace("from " + JSON.stringify("./lyrics-search.js"), `from ${JSON.stringify(oldLyricUrl)}`), storePath));
const { createMusicStore: previousStore } = await import(oldStoreUrl);
const subject = negative ? previousStore : createMusicStore;
const historyRangeSlot = "const boundedCondition = canSeekPlayedHistory(database)";
assert.equal(currentSource.split(historyRangeSlot).length, 2);
const { createMusicStore: scanHistoryStore } = await import(moduleUrl(absolute(
  currentSource.replace(historyRangeSlot, "const boundedCondition = false"), storePath)));
const summaryRangeSlot = "function readSummaryRecentRows(database, original, inCatalogueSnapshot = false) {";
assert.equal(currentSource.split(summaryRangeSlot).length, 2);
const { createMusicStore: scanSummaryStore } = await import(moduleUrl(absolute(
  currentSource.replace(summaryRangeSlot, `${summaryRangeSlot}\n  return original.all();`), storePath)));
const prepare = DatabaseSync.prototype.prepare, originalNow = Date.now;
const owners = [], connections = [];
let measurement = null, fault = null, afterHistoryProof = null, historyWork = null, clock = 1791800000000;
let summaryWork = null, afterSummaryProof = null;
let responseOracles = 0, sqlOracles = 0, errorOracles = 0;
const unused = ["sort_title", "source_root", "source_path", "relative_path", "ext", "mtime_ms", "lrc_path", "status", "error", "updated_at", "private_extra_blob"];
const normalize = sql => sql.replace(/\s+/gu, " ").trim();
const isTrackRow = sql => /^(?:WITH page\(position, track_rowid\) AS MATERIALIZED \(VALUES [\d(), ?]+\) )?SELECT t\./u.test(normalize(sql))
  && sql.includes(", a.name AS artist_name");
function comparableSql(sql) {
  const value = normalize(sql), suffix = value.indexOf(", a.name AS artist_name");
  // Preserve the complete rowid page, plan, predicates and bindings. Only
  // the projected columns differ. EXPLAIN rows are not track DTOs.
  if (value.startsWith("EXPLAIN ")) return value.replace(`SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name`, "SELECT t.*, a.name AS artist_name");
  return isTrackRow(sql) ? value.slice(0, value.indexOf("SELECT t.")) + "SELECT t.*" + value.slice(suffix) : value;
}
Date.now = () => clock;
DatabaseSync.prototype.prepare = function(sql, ...args) {
  const db = this;
  if (!connections.includes(db)) connections.push(db);
  if (measurement?.db === db) measurement.prepares++;
  if (fault?.db === db && fault.phase === "prepare" && isTrackRow(sql)) throw fault.error;
  const measuredHistory = historyWork?.db === db && sql.includes("INDEXED BY idx_music_track_state_played CROSS")
    && sql.includes("COALESCE(s.last_played_at, '') <> ''");
  const measuredSummary = summaryWork?.db === db && isTrackRow(sql) && /ORDER BY s.last_played_at DESC\s+LIMIT 8/u.test(sql);
  const role = sql.includes("AS unique_order") ? "proof" : "page";
  const executable = measuredHistory ? sql.replace("COALESCE(s.last_played_at, '') <> ''",
    `COALESCE(CASE WHEN fixture_history_state_visit(s.last_played_at, '${role}') THEN s.last_played_at END, '') <> ''`)
    : measuredSummary ? sql.replace("COALESCE(s.last_played_at, '') <> ''",
      "COALESCE(CASE WHEN fixture_summary_recent_visit(s.last_played_at) THEN s.last_played_at END, '') <> ''") : sql;
  const statement = prepare.call(db, executable, ...args);
  return new Proxy(statement, { get(target, key) {
    if (measuredSummary && key === "sourceSQL") return sql;
    const value = Reflect.get(target, key, target);
    if (typeof value !== "function") return value;
    return (...input) => {
      if (key === "columns" && measurement?.db === db) measurement.metadataReads++;
      if (!['get', 'all'].includes(key)) return value.apply(target, input);
      if (fault?.db === db && fault.phase === key && isTrackRow(sql)) throw fault.error;
      if (measuredHistory) {
        const plan = text => prepare.call(db, `EXPLAIN QUERY PLAN ${text}`).all(...input).map(row => row.detail);
        historyWork.plans[role] = plan(sql);
        assert.deepEqual(plan(executable), historyWork.plans[role], "history row counters preserve the native query plan");
      }
      if (measuredSummary) {
        const plan = text => prepare.call(db, `EXPLAIN QUERY PLAN ${text}`).all(...input).map(row => row.detail);
        summaryWork.plan = plan(sql);
        assert.deepEqual(plan(executable), summaryWork.plan, "summary row counters preserve the native query plan");
      }
      const result = value.apply(target, input);
      if (key === "get" && afterHistoryProof && sql.includes("AS unique_order")) afterHistoryProof(db);
      if (key === "all" && afterSummaryProof && sql.startsWith("EXPLAIN QUERY PLAN")
        && sql.includes("s.last_played_at COLLATE BINARY > ''") && /ORDER BY s.last_played_at DESC\s+LIMIT 8/u.test(sql)) {
        afterSummaryProof(db);
      }
      if (measurement?.db === db) {
        measurement.queries.push({ sql: comparableSql(sql), input, phase: key });
        if (isTrackRow(sql)) for (const row of key === "all" ? result : result ? [result] : []) {
          measurement.rows++; measurement.fields += Object.keys(row).length;
          for (const field of unused) {
            const item = row[field];
            measurement.unusedBytes += typeof item === "string" ? Buffer.byteLength(item) : ArrayBuffer.isView(item) ? item.byteLength : 0;
          }
        }
      }
      return result;
    };
  } });
};
function open(factory, dbPath = ":memory:") {
  const store = factory({ dbPath, roots: [], scanWorker: {
    start() { assert.fail("no worker start"); }, scan() { assert.fail("no scan"); }, async stop() {}, diagnostics() { return {}; }
  } });
  store.summary(); const owner = { store, db: connections.at(-1) }; owners.push(owner); return owner;
}
const pair = () => ({ old: open(previousStore), current: open(subject) });
const each = (value, action) => { action(value.old); action(value.current); };
function seed(owner, count = 48, order = "forward", pathWidth = 1) {
  const prefix = "/synthetic/" + "Directory中文/".repeat(pathWidth);
  const artists = Array.from({ length: 4 }, (_, i) => ({ id: `a${i}`, name: ["歌手2", "歌手10", "TEST", "test"][i], language: "中文", sortName: "",
    sourceRoot: prefix, sourcePath: prefix + "artist" + i, relativePath: "artist" + i, albumCount: 1, trackCount: count / 4, durationMs: 1000, sizeBytes: 100, updatedAt: "fixture" }));
  const albums = artists.map((artist, i) => ({ id: `al${i}`, artistId: artist.id, title: ["专辑2", "专辑10", "ALBUM", "album"][i], year: "2026",
    sortTitle: "unused", coverPath: i % 2 ? "synthetic://cover" + i : "", introPath: "", introText: "", sourceRoot: prefix,
    sourcePath: prefix + "album" + i, relativePath: "album" + i, trackCount: count / 4, durationMs: 1000, sizeBytes: 100, updatedAt: "cover-fixture" }));
  const tracks = Array.from({ length: count }, (_, i) => ({ id: `t${i}`, artistId: `a${i % 4}`, albumId: `al${i % 4}`,
    title: ["测试歌曲", "TEST", "test", "é", "E", "中文 Ａ % _ \\ 𐐀"][i % 6], sortTitle: "unused", displayArtist: i % 3 ? artists[i % 4].name : "",
    albumTitle: i % 3 ? albums[i % 4].title : "", trackNo: i % 3, discNo: i % 2, genre: "测试", language: "中文",
    sourceRoot: prefix, sourcePath: prefix + `track-${i}.mp3`, relativePath: prefix + `relative-${i}.mp3`, fileName: `歌曲${i}.mp3`, ext: ".mp3",
    sizeBytes: 100 + i, mtimeMs: 1 + i, durationMs: i % 3 ? 1000 + i : 0, codec: "mp3", sampleRate: 44100, bitDepth: 16, channels: 2,
    lrcPath: prefix + `track-${i}.lrc`, hasLrc: 1, status: "ok", error: "", updatedAt: "2026-10-01" }));
  const lyrics = tracks.map((track, i) => ({ trackId: track.id, lrcPath: track.lrcPath, rawText: "[00:01]中文 music phrase\n[00:02]second line",
    parsedJson: i % 3 ? JSON.stringify([{ timeMs: 1000, text: "中文 music phrase" }, { timeMs: 2000, text: "second line" }]) : "malformed", updatedAt: "fixture" }));
  const arrange = rows => order === "reverse" ? rows.reverse() : order === "shuffled" ? rows.sort((a, b) => Number((a.id || a.trackId).match(/\d+/u)[0]) * 17 % (rows.length + 1)
    - Number((b.id || b.trackId).match(/\d+/u)[0]) * 17 % (rows.length + 1)) : rows;
  writeScanRecords(owner.db, { artists, albums, tracks: arrange(tracks), lyrics: arrange(lyrics) }, [], "fixture-scan");
  owner.db.exec("UPDATE music_meta SET value='fixture-scan-publication' WHERE key='scan_publication'");
  const state = owner.db.prepare("INSERT OR REPLACE INTO music_track_state VALUES(?,?,?,?,?,?,?,?)");
  for (let i = 0; i < count; i++) if (i % 5) state.run(`t${i}`, i % 2, i % 6, i, 3456, i % 7, i % 3 ? "2026-10-01" : "", "fixture-state");
  owner.db.exec("INSERT OR REPLACE INTO music_playlists(id,name,description,created_at,updated_at) VALUES('fixture','Playlist','Synthetic','fixture','fixture'); DELETE FROM music_playlist_items WHERE playlist_id='fixture'");
  const item = owner.db.prepare("INSERT INTO music_playlist_items(playlist_id,track_id,sort_order,added_at) VALUES('fixture',?,?,?)");
  for (let i = 0; i < count; i++) item.run(`t${i}`, i % 4, "fixture");
  owner.db.exec("UPDATE music_tracks SET status='missing' WHERE id='t3';UPDATE music_tracks SET artist_id='missing',album_id='missing' WHERE id='t5'");
}
const url = values => { const result = new URL("http://fixture/api/music/tracks"); for (const [key, value] of Object.entries(values)) result.searchParams.set(key, String(value)); return result; };
function read(owner, action, { outerSnapshot = true } = {}) {
  // The projection oracle compares every SQL body against a frozen owner.
  // An outer snapshot leaves catalogue totals to the independent cache gate.
  if (outerSnapshot) owner.db.exec("SAVEPOINT fixture_projection");
  measurement = { db: owner.db, prepares: 0, metadataReads: 0, queries: [], rows: 0, fields: 0, unusedBytes: 0 };
  try { return { result: action(owner.store), ...measurement }; }
  finally {
    measurement = null;
    if (outerSnapshot) owner.db.exec("RELEASE fixture_projection");
  }
}
function compare(value, action, label) {
  const before = read(value.old, action), after = read(value.current, action);
  assert.deepEqual(after.result, before.result, `${label}: whole response`);
  assert.equal(JSON.stringify(after.result), JSON.stringify(before.result), `${label}: complete serialized response`);
  assert.deepEqual(after.queries, before.queries, `${label}: every executed SQL body, bound parameter, read kind and order`);
  responseOracles++; sqlOracles += after.queries.length; return { before, after };
}
const actions = [
  ["summary", store => store.summary()], ["report", store => store.report()], ["suggest Chinese", store => store.suggest("中文")],
  ["suggest FTS", store => store.suggest("TEST")], ["tracks default", store => store.listTracks(url({ limit: 13, offset: 7 }))],
  ...["title", "played", "favorite", "favorites", "rating", "duration"].map(sort => ["tracks " + sort, store => store.listTracks(url({ sort, limit: 13, offset: 3 }))]),
  ["tracks search", store => store.listTracks(url({ q: "测试", limit: 11 }))], ["tracks escaped", store => store.listTracks(url({ q: "%", limit: 11 }))],
  ["tracks filtered", store => store.listTracks(url({ artist: "a1", language: "中文", favorite: "1", minRating: "2", lyrics: "1" }))],
  ["history", store => store.listHistory(url({ limit: 19 }))], ["playlist", store => store.playlistDetail("fixture")],
  ["short lyrics", store => store.searchLyrics(url({ q: "中", limit: 7, offset: 4 }))], ["indexed lyrics", store => store.searchLyrics(url({ q: "music phrase", limit: 7, offset: 4 }))],
  ["detail retains file fields", store => store.trackDetail("t7")],
  ...SMART_MIXES.map(mix => ["smart " + mix.id, store => store.smartPlaylistDetail(mix.id, url({ limit: 9, offset: 2 }))])
];
const errorShape = error => ({ name: error.name, message: error.message, code: error.code, errcode: error.errcode });
const caught = callback => { try { callback(); } catch (error) { return error; } assert.fail("expected observable error"); };

function seedHistory(owner) {
  seed(owner);
  owner.db.exec(`
    DELETE FROM music_track_state;
    INSERT INTO music_track_state(track_id, play_count, last_played_at, updated_at) VALUES
      ('t0', 2, '2026-11-10', 'fixture'), ('t1', 4, '2026-11-09', 'fixture'),
      ('t2', 1, '2026-11-08', 'fixture'), ('t3', 5, '2026-12-30', 'fixture'),
      ('t4', 1, '', 'fixture'), ('t5', 1, NULL, 'fixture'),
      ('absent-track', 1, '2026-12-31', 'fixture');
  `);
}

function historyRequest(limit, offset = 0) {
  return new URL(`http://fixture/api/music/history?limit=${limit}&offset=${offset}`);
}

function verifyHistoryPage() {
  const value = pair();
  const stateIndex = "INDEXED BY idx_music_track_state_played CROSS JOIN";
  const run = (limit, { offset = 0, stateFirst = true, proof = true } = {}) => {
    const action = store => store.listHistory(historyRequest(limit, offset));
    const expected = read(value.old, action, { outerSnapshot: false });
    const actual = read(value.current, action, { outerSnapshot: false });
    assert.deepEqual(actual.result, expected.result);
    assert.equal(JSON.stringify(actual.result), JSON.stringify(expected.result), "history wire order and all ancillary fields retain parity");
    assert.equal(Object.hasOwn(actual.result, "offset"), false, "history keeps its existing non-paginated DTO");
    const executed = actual.queries.filter(query => query.sql.includes("ORDER BY s.last_played_at DESC LIMIT ?"));
    assert.equal(executed.some(query => query.sql.includes("AS unique_order")), proof);
    const page = executed.filter(query => query.sql.startsWith("SELECT t.*") && query.input.length === 1);
    assert.equal(page.length, 1, "one page statement executes after the optional proof");
    assert.equal(page[0].sql.includes(stateIndex), stateFirst, "state order is used only when its exact page order is proven");
    assert.equal(value.current.db.isTransaction, false);
    responseOracles++;
    return actual.result;
  };
  assert.equal(run(5).total, 0);
  each(value, seedHistory);
  clock += 6000;
  assert.deepEqual(run(2, { offset: 999999 }).tracks.map(track => track.id), ["t0", "t1"]);
  assert.equal(run(5).total, 3, "missing tracks, unavailable tracks and empty/null timestamps stay out");
  each(value, owner => owner.db.exec("UPDATE music_track_state SET last_played_at='2026-11-09' WHERE track_id='t2'"));
  run(2, { stateFirst: false });
  run(1);
  each(value, owner => owner.db.exec("UPDATE music_track_state SET last_played_at='2026-11-08' WHERE track_id='t2'"));
  each(value, owner => owner.db.exec("CREATE TEMP TABLE music_albums AS SELECT * FROM main.music_albums; INSERT INTO temp.music_albums SELECT * FROM main.music_albums WHERE id='al0'"));
  run(1, { stateFirst: false });
  each(value, owner => owner.db.exec("DROP TABLE temp.music_albums; ALTER TABLE music_tracks ADD COLUMN cover_updated_at TEXT DEFAULT 'legacy-cover'"));
  run(2);
  each(value, owner => owner.db.exec("UPDATE music_track_state SET position_ms=9007199254740993 WHERE track_id='t0'"));
  assert.deepEqual(errorShape(caught(() => value.current.store.listHistory(historyRequest(2)))),
    errorShape(caught(() => value.old.store.listHistory(historyRequest(2)))), "native conversion errors retain the same signal");
  assert.equal(value.current.db.isTransaction, false, "failed projection releases its read snapshot");
  errorOracles++;
  each(value, owner => owner.db.exec("UPDATE music_track_state SET position_ms=0 WHERE track_id='t0'; DROP INDEX idx_music_track_state_played"));
  run(2, { stateFirst: false, proof: false });
}

async function verifyHistorySnapshot() {
  const temporary = createVerifiedTempDir("fanhao-music-history-snapshot-");
  const owner = open(subject, path.join(temporary.tempDir, "music.sqlite"));
  let writer;
  try {
    seedHistory(owner);
    writer = new DatabaseSync(path.join(temporary.tempDir, "music.sqlite"));
    const before = owner.store.listHistory(historyRequest(1));
    assert.equal(before.tracks[0].id, "t0");
    let committed = false;
    afterHistoryProof = db => {
      assert.strictEqual(db, owner.db);
      assert.equal(db.isTransaction, true, "proof and optimized page share the owned native snapshot");
      writer.exec("UPDATE music_track_state SET last_played_at='2099-01-01' WHERE track_id='t1'");
      committed = true;
    };
    const during = owner.store.listHistory(historyRequest(1));
    afterHistoryProof = null;
    assert(committed, "an external WAL commit runs immediately after the proof");
    assert.deepEqual(during, before);
    assert.equal(owner.store.listHistory(historyRequest(1)).tracks[0].id, "t1");
  } finally {
    afterHistoryProof = null;
    writer?.close();
    await owner.store.stop();
    temporary.cleanup();
  }
}

async function verifySummaryRecentRange() {
  const value = { old: open(scanSummaryStore), current: open(subject) };
  const blankStates = 32000;
  each(value, owner => {
    seed(owner);
    owner.db.exec(`DELETE FROM music_track_state;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${blankStates})
      INSERT INTO music_track_state(track_id,last_played_at,updated_at)
      SELECT 'blank-' || i, CASE WHEN i % 2 = 0 THEN '' ELSE NULL END, 'fixture' FROM n`);
    owner.db.function("fixture_summary_recent_visit", _time => { summaryWork.visits++; return 1; });
  });
  async function summary(owner) {
    let wire;
    summaryWork = { db: owner.db, visits: 0 };
    try {
      assert.equal(await routeMusicApi({ method: "GET" }, {}, new URL("http://fixture/api/music/summary"), {
        musicStore: owner.store,
        sendJson(_response, status, result) { assert.equal(status, 200, result.error); wire = JSON.stringify(result); }
      }), true);
      return { ...summaryWork, wire };
    } finally { summaryWork = null; }
  }
  async function compare() {
    clock += 6000;
    const before = await summary(value.old), after = await summary(value.current);
    assert.equal(after.wire, before.wire, "recent tracks and all summary fields retain exact serialized order and values");
    assert.equal(value.current.db.isTransaction, false);
    responseOracles++;
    return { before, after };
  }
  const empty = await compare();
  assert.deepEqual([empty.before.visits, empty.after.visits], [blankStates, 0]);
  each(value, ({ db }) => db.exec(`INSERT INTO music_track_state(track_id,last_played_at,updated_at) VALUES
    ('t0','2026-11-10','fixture'), ('t1','2026-11-10','fixture'), ('t3','2026-11-09','fixture'),
    ('orphan','9999','fixture'), ('t4',X'','fixture'), ('t5',char(0),'fixture')`));
  const sparse = await compare();
  assert.deepEqual([sparse.before.visits, sparse.after.visits], [blankStates + 6, 6]);
  assert.equal(sparse.before.plan[0], "SCAN s USING INDEX idx_music_track_state_played");
  assert.equal(sparse.after.plan[0], "SEARCH s USING INDEX idx_music_track_state_played (last_played_at>?)");
  assert.deepEqual(sparse.after.plan.slice(1), sparse.before.plan.slice(1));
  assert.equal(JSON.parse(sparse.after.wire).recent.length, 5, "orphan rows drop and legacy BLOB/NUL values retain SQL semantics");
  assert(JSON.parse(sparse.after.wire).recent.some(track => track.id === "t3"), "the summary continues to show historically played unavailable tracks");
  each(value, ({ db }) => db.exec(`INSERT INTO music_track_state(track_id,last_played_at,updated_at)
    SELECT id,'2026-11-11','fixture' FROM music_tracks WHERE id NOT IN (SELECT track_id FROM music_track_state)`));
  const dense = await compare();
  assert.deepEqual([dense.before.visits, dense.after.visits], [9, 9]);
  each(value, ({ db }) => db.exec("CREATE TEMP VIEW music_track_state AS SELECT * FROM main.music_track_state"));
  const shadow = await compare();
  assert.deepEqual(shadow.after.plan, shadow.before.plan);
  assert.match(shadow.after.plan[0], /^SCAN .*music_track_state.* USING INDEX idx_music_track_state_played$/u);
  each(value, ({ db }) => db.exec("DROP VIEW temp.music_track_state; DROP INDEX idx_music_track_state_played"));
  const noIndex = await compare();
  assert.deepEqual(noIndex.after.plan, noIndex.before.plan);
  console.log(JSON.stringify({ check: "music-summary-recent-range", blankStates,
    empty: [empty.before.visits, empty.after.visits], sparse: [sparse.before.visits, sparse.after.visits] }));
}

async function verifySummaryRecentSnapshot() {
  const temporary = createVerifiedTempDir("fanhao-music-summary-snapshot-");
  const dbPath = path.join(temporary.tempDir, "music.sqlite");
  const owner = open(subject, dbPath);
  let writer;
  try {
    seedHistory(owner);
    writer = new DatabaseSync(dbPath);
    clock += 6000;
    const before = owner.store.summary().recent;
    let committed = false;
    afterSummaryProof = db => {
      assert.equal(db.isTransaction, true, "the summary's proof and read share one snapshot");
      writer.exec("UPDATE music_track_state SET last_played_at='2099-01-01' WHERE track_id='t1'");
      committed = true;
    };
    clock += 6000;
    const during = owner.store.summary().recent;
    afterSummaryProof = null;
    assert(committed, "an external WAL commit runs after the qualified summary range");
    assert.deepEqual(during, before);
    clock += 6000;
    assert.equal(owner.store.summary().recent[0].id, "t1");
  } finally {
    afterSummaryProof = null;
    writer?.close();
    await owner.store.stop();
    temporary.cleanup();
  }
}

function verifyHistoryRange() {
  const value = { old: open(scanHistoryStore), current: open(subject) };
  const blankStates = 32000;
  each(value, owner => {
    seed(owner);
    const { db } = owner;
    db.exec(`DELETE FROM music_track_state;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${blankStates})
      INSERT INTO music_track_state(track_id,last_played_at,updated_at)
      SELECT 'empty-' || i, CASE WHEN i % 10 = 0 THEN NULL ELSE '' END, 'fixture' FROM n`);
    db.function("fixture_history_state_visit", (_key, role) => { historyWork.visits[role]++; return 1; });
  });
  const trackHistory = (owner, limit) => {
    historyWork = { db: owner.db, visits: { proof: 0, page: 0 }, plans: {} };
    try { return { result: owner.store.listHistory(historyRequest(limit)), ...historyWork }; }
    finally { historyWork = null; }
  };
  function same(limit = 100) {
    clock += 6000;
    const old = trackHistory(value.old, limit), next = trackHistory(value.current, limit);
    assert.equal(JSON.stringify(next.result), JSON.stringify(old.result), "exact history wire, including order and summary");
    responseOracles++;
    return { old, next };
  }
  const empty = same();
  assert.deepEqual(empty.old.visits, { proof: blankStates, page: blankStates });
  assert.deepEqual(empty.next.visits, { proof: 0, page: 0 });

  each(value, ({ db }) => db.exec(`INSERT INTO music_track_state(track_id,last_played_at,updated_at) VALUES
    ('t0','time-1','fixture'), ('t1','time-2','fixture'), ('t2','time-3','fixture')`));
  const sparse = same();
  assert.deepEqual(sparse.old.visits, { proof: blankStates + 3, page: blankStates + 3 });
  assert.deepEqual(sparse.next.visits, { proof: 3, page: 3 });
  for (const plan of Object.values(sparse.next.plans))
    assert(plan.includes("SEARCH s USING INDEX idx_music_track_state_played (last_played_at>?)"), plan.join("\n"));
  const shortPage = same(1);
  assert.deepEqual(shortPage.next.visits, shortPage.old.visits);

  each(value, ({ db }) => db.exec("UPDATE music_track_state SET last_played_at = 'time-2' WHERE track_id='t2'"));
  const tied = same();
  assert.equal(tied.next.visits.proof, 3);
  assert.equal(tied.next.plans.page, undefined, "ties still use the original traversal");

  each(value, ({ db }) => db.exec("UPDATE music_track_state SET last_played_at=X'' WHERE track_id='t0'; UPDATE music_track_state SET last_played_at=char(0) WHERE track_id='t1'"));
  assert.equal(same().next.result.total, 3, "empty BLOB and embedded NUL are played values in the original semantics");

  each(value, ({ db }) => {
    const schema = db.prepare("SELECT sql FROM main.sqlite_schema WHERE name='music_track_state'").get().sql;
    db.exec(`ALTER TABLE music_track_state RENAME TO fixture_original_state;
      ${schema.replace("last_played_at TEXT", "last_played_at NUMERIC")};
      INSERT INTO music_track_state SELECT * FROM fixture_original_state;
      DROP TABLE fixture_original_state;
      CREATE INDEX idx_music_track_state_played ON music_track_state(last_played_at);
      UPDATE music_track_state SET last_played_at=1 WHERE track_id='t2'`);
  });
  const legacy = same();
  assert.equal(legacy.next.result.tracks.find(track => track.id === "t2").lastPlayedAt, 1);
  assert.deepEqual(legacy.next.visits, legacy.old.visits, "legacy numeric timestamps retain the full index scan");
  console.log(JSON.stringify({ check: "music-history-played-range", blankStates,
    empty: [empty.old.visits, empty.next.visits], sparse: [sparse.old.visits, sparse.next.visits] }));
}

const metrics = [];
try {
  if (!negative) {
    verifyHistoryPage();
    await verifyHistorySnapshot();
    verifyHistoryRange();
    await verifySummaryRecentRange();
    await verifySummaryRecentSnapshot();
  }
  for (const order of ["forward", "reverse", "shuffled"]) {
    const value = pair(); each(value, owner => seed(owner, 48, order)); clock += 6000;
    for (const [name, action] of actions) compare(value, action, `${order} ${name}`);
    each(value, owner => owner.db.exec("ANALYZE;CREATE INDEX fixture_state_order ON music_track_state(play_count DESC,last_played_at DESC,track_id)"));
    for (const [name, action] of actions) compare(value, action, `${order} analyzed/indexed ${name}`);
    each(value, owner => owner.db.exec("UPDATE music_track_state SET play_count=99,position_ms=4321,last_played_at='2026-10-02' WHERE track_id='t7';UPDATE music_tracks SET title='修改歌曲',status='ok' WHERE id='t3'")); clock += 6000;
    for (const [name, action] of actions) compare(value, action, `${order} changed ${name}`);
  }
  const empty = pair(); for (const [name, action] of actions) compare(empty, action, "empty " + name);
  const upperTable = pair(); each(upperTable, owner => { seed(owner); owner.db.exec('ALTER TABLE music_tracks RENAME TO temporary_track_table;ALTER TABLE temporary_track_table RENAME TO "MUSIC_TRACKS"'); }); clock += 6000;
  compare(upperTable, store => store.playlistDetail("fixture"), "case-insensitive native table identifier keeps the complete original DTO");
  const extended = pair(); each(extended, owner => {
    seed(owner); owner.db.exec("ALTER TABLE music_tracks ADD COLUMN cover_updated_at TEXT DEFAULT 'legacy-cover';ALTER TABLE music_tracks ADD COLUMN favorite INTEGER DEFAULT 99");
    owner.db.prepare("UPDATE music_tracks SET size_bytes=?,bit_depth=?,title=? WHERE id='t7'").run("3.5", "not-a-number", new Uint8Array([65, 66]));
  }); clock += 6000;
  for (const [name, action] of actions) compare(extended, action, "legacy extensions/blob/native types " + name);
  each(extended, owner => owner.db.exec("ALTER TABLE music_tracks RENAME COLUMN cover_updated_at TO removed_cover_stamp"));
  compare(extended, store => store.playlistDetail("fixture"), "same owner changed extension schema");
  for (const column of ["disc_no", "codec", "sample_rate", "bit_depth", "channels", "has_lrc"]) {
    const value = pair(); each(value, owner => seed(owner)); clock += 6000; each(value, owner => owner.store.playlistDetail("fixture"));
    each(value, owner => owner.db.exec(`ALTER TABLE music_tracks RENAME COLUMN ${column} TO private_legacy_${column}`));
    compare(value, store => store.playlistDetail("fixture"), "native missing optional " + column);
    each(value, owner => owner.db.exec(`ALTER TABLE music_tracks RENAME COLUMN private_legacy_${column} TO ${column}`));
    compare(value, store => store.playlistDetail("fixture"), "same owner schema repair " + column);
  }
  const failures = pair(); each(failures, owner => seed(owner)); clock += 6000; each(failures, owner => owner.store.playlistDetail("fixture"));
  for (const phase of ["prepare", "all"]) for (const error of [new Error("controlled track row failure"), Object.assign(new Error("SQLITE_BUSY"), { code: "ERR_SQLITE_ERROR", errcode: 5 })]) {
    each(failures, owner => { fault = { db: owner.db, phase, error }; assert.equal(caught(() => owner.store.playlistDetail("fixture")), error); fault = null; errorOracles++; });
    compare(failures, store => store.playlistDetail("fixture"), "same owner " + phase + " recovery");
  }
  for (const kind of ["table", "closed"]) {
    const value = pair(); each(value, owner => { seed(owner); owner.store.playlistDetail("fixture");
      if (kind === "closed") owner.db.close(); else owner.db.exec("ALTER TABLE music_tracks RENAME TO unavailable_tracks"); });
    assert.deepEqual(errorShape(caught(() => value.current.store.playlistDetail("fixture"))), errorShape(caught(() => value.old.store.playlistDetail("fixture")))); errorOracles++;
  }
  for (const width of [1, 12]) {
    const value = pair(); each(value, owner => seed(owner, 1500, "forward", width)); clock += 6000; each(value, owner => owner.store.playlistDetail("fixture"));
    const measured = compare(value, store => store.playlistDetail("fixture"), "full playlist path width " + width);
    const timings = { old: [], current: [] };
    for (let i = 0; i < 9; i++) for (const key of i % 2 ? ["current", "old"] : ["old", "current"]) {
      const started = performance.now(); value[key].store.playlistDetail("fixture"); timings[key].push(performance.now() - started);
    }
    const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
    metrics.push({ tracks: measured.after.rows, pathWidth: width, previousFields: measured.before.fields, fields: measured.after.fields,
      previousUnusedBytes: measured.before.unusedBytes, unusedBytes: measured.after.unusedBytes,
      executedReads: measured.after.queries.length, prepares: measured.after.prepares, metadataReads: measured.after.metadataReads,
      diagnosticMedianMs: { previous: Number(median(timings.old).toFixed(3)), current: Number(median(timings.current).toFixed(3)) } });
    compare(value, store => store.trackDetail("t7"), "long stored path and complete detail unchanged " + width);
  }
  console.log(JSON.stringify({ musicTrackProjection: "oracles passed", negative, responseOracles, sqlOracles, errorOracles, privateDatabases: owners.length, metrics }));
  for (const metric of metrics) {
    assert.equal(metric.unusedBytes, 0, "projection gate: public track rows retain zero unused source metadata bytes");
    assert.ok(metric.fields < metric.previousFields, "projection gate: strictly fewer raw fields");
    assert.equal(metric.metadataReads, 1, "one statement metadata inspection, with no extra executed row read");
  }
  console.log("music-track-projection: PASS");
} finally {
  fault = null; measurement = null; DatabaseSync.prototype.prepare = prepare; Date.now = originalNow;
  for (const owner of owners) { await owner.store.stop(); if (owner.db.isOpen) owner.db.close(); }
}
