import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { createMusicStore } from "../src/modules/music/server/store.js";
import { routeMusicApi } from "../src/modules/music/server/routes.js";
import { cachedMusicFacet, albumFacet, genreFacet, artistFacet } from "../src/modules/music/server/facets.js";
import {
  MUSIC_FACET_CACHE,
  MAX_INTRO_BYTES,
  MUSIC_FACET_CACHE_MAX_ENTRIES,
  MUSIC_FACET_CACHE_MAX_ESTIMATED_BYTES,
  MUSIC_FACET_CACHE_MAX_ENTRY_ESTIMATED_BYTES,
  MUSIC_FACET_CACHE_MAX_KEY_BYTES
} from "../src/modules/music/server/constants.js";
import { ensureSchema } from "../src/modules/music/server/schema.js";
import { writeScanRecords } from "../src/modules/music/server/scan.js";
import { artistNameForSort } from "../src/modules/music/server/helpers.js";
import { insertMusicPhoneticSearchRow } from "../src/modules/music/server/search.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";


const cataloguePageSnapshots = await verifyCataloguePageSnapshots();
const albumFacetProjection = await verifyAlbumFacetProjection();
const albumListProjection = await verifyAlbumListProjection();
const updatedAlbumPage = await verifyUpdatedAlbumPage();

// Synthetic catalog metadata only: no media files, probe, worker, server,
// existing database, browser profile or network access.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-music-facet-cache-"));
const dbPath = path.join(directory, "catalog.sqlite");
const records = syntheticCatalog(directory);
const database = new DatabaseSync(dbPath);
ensureSchema(database);
writeScanRecords(database, records, [directory], "2026-10-04T00:00:00.000Z");

const originalPrepare = DatabaseSync.prototype.prepare;
const sortedBuilds = [];
DatabaseSync.prototype.prepare = function (sql, ...args) {
  const statement = originalPrepare.call(this, sql, ...args);
  if (/^SELECT (?:\*|id,name,language,album_count,track_count,duration_ms,size_bytes) FROM music_artists WHERE track_count > 0/u.test(sql)) {
    sortedBuilds.push({ database: this });
  }
  return statement;
};
const store = createMusicStore({ dbPath, roots: [] });
const metrics = {};
try {
  verifyEquivalentLetters(store);
  verifyArtistFilteringAndPagination(store);
  await verifyArtistSortWork(store);
  verifyFacetFiltersAndCapacity(database);
  verifyLru(database);
  verifyEstimatedWeightAndBypass(database);
  verifyConnectionAndScanInvalidation(store, database);
  verifyWeakOwnership();
  await verifyAlbumCountJoins();
  await verifyArtistCacheProjection();
  console.log(JSON.stringify({ ok: true, ...metrics, cataloguePageSnapshots, albumFacetProjection, albumListProjection, updatedAlbumPage }, null, 2));
} finally {
  DatabaseSync.prototype.prepare = originalPrepare;
  await store.stop();
  database.close();
  // Flat, owned fixture directory; remove individual SQLite files only.
  for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name));
  fs.rmdirSync(directory);
}

async function verifyCataloguePageSnapshots() {
  const fixture = createVerifiedTempDir("fanhao-music-page-snapshots-");
  const dbPath = path.join(fixture.tempDir, "catalog.sqlite");
  const store = createMusicStore({ dbPath });
  const prepare = DatabaseSync.prototype.prepare;
  let writer, interleave;
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    const statement = prepare.call(this, sql, ...args);
    if (this === writer || !(sql === "PRAGMA main.data_version" || sql.includes("COUNT(*) AS count"))) return statement;
    const get = statement.get.bind(statement);
    statement.get = (...parameters) => {
      const row = get(...parameters);
      if (interleave?.matches(sql)) {
        const { publish } = interleave;
        interleave = null;
        publish();
      }
      return row;
    };
    return statement;
  };
  const read = async (kind, params) => {
    const response = {};
    assert(await routeMusicApi({ method: "GET" }, response,
      new URL(`http://fixture/api/music/${kind}?limit=1&offset=1&${params}`), {
        musicStore: store, sendJson: (res, status, data) => Object.assign(res, { status, data })
      }));
    assert.equal(response.status, 200);
    return { ids: response.data[kind].map(row => row.id), total: response.data.total, hasMore: response.data.hasMore,
      revision: response.data.catalogueRevision, scannedAt: response.data.summary.scannedAt,
      totals: response.data.summary.totals, languages: response.data.languages };
  };
  try {
    store.summary();
    writer = new DatabaseSync(dbPath);
    const races = [
      ["artists", "sort=count", "music_artists"],
      ["artists", "sort=name", null],
      ["albums", "sort=updated", "music_albums al"],
      ["albums", "sort=title&q=Fixture", "music_albums al"],
      ["tracks", "sort=title", null],
      ["artists", "sort=count", "music_artists", "cold"],
      ["albums", "sort=updated", "music_albums al", "cold"]
    ];
    for (const [index, [kind, params, countSource, cache]] of races.entries()) {
      writer.exec(`BEGIN;
        DELETE FROM music_tracks; DELETE FROM music_albums; DELETE FROM music_artists;
        INSERT INTO music_artists(id,name,track_count,source_root,source_path,relative_path,updated_at)
        VALUES ('a','Fixture A',2,'','','','2026-02'),('b','Fixture B',1,'','','','2026-01');
        INSERT INTO music_albums(id,artist_id,title,track_count,source_root,source_path,relative_path,updated_at)
        VALUES ('a','a','Fixture A',2,'','','','2026-02'),('b','b','Fixture B',1,'','','','2026-01');
        INSERT INTO music_tracks(id,artist_id,album_id,title,source_root,source_path,relative_path,file_name,ext,status,updated_at)
        VALUES ('a','a','a','Fixture A','','a','','a.mp3','.mp3','ok','2026-02'),
               ('b','b','b','Fixture B','','b','','b.mp3','.mp3','ok','2026-01');
        INSERT OR REPLACE INTO music_meta VALUES ('scanned_at','2026-12-01'),('scan_publication','before-${index}');
        COMMIT;`);
      const before = await read(kind, params);
      assert.deepEqual([before.ids, before.total, before.hasMore], [["b"], 2, false], kind + " initial page");
      // A warm summary can hide a second snapshot opened after the page read.
      if (cache === "cold") store.invalidate();
      const nextScan = cache === "cold" ? "2026-12-02" : before.scannedAt;
      interleave = {
        matches: sql => countSource ? sql.includes(`FROM ${countSource}`) && sql.includes("COUNT(*) AS count")
          : sql === "PRAGMA main.data_version",
        publish: () => writer.exec(`BEGIN;
          DELETE FROM music_tracks WHERE id='b'; DELETE FROM music_albums WHERE id='b'; DELETE FROM music_artists WHERE id='b';
          UPDATE music_meta SET value='after-${index}' WHERE key='scan_publication';
          UPDATE music_meta SET value='${nextScan}' WHERE key='scanned_at';
          COMMIT;`)
      };
      const raced = await read(kind, params);
      assert.equal(interleave, null, kind + " writer must commit inside the request");
      assert.deepEqual(raced, before, kind + " rows, count, revision, summary and languages must share one SQLite publication");
      assert.equal(typeof before.revision, "string");
      assert.notEqual(before.revision, "");
      const after = await read(kind, params);
      assert.deepEqual([after.ids, after.total, after.hasMore], [[], 1, false], kind + " latest page");
      assert.equal(after.scannedAt, nextScan, "subsequent reads pick up the new scan even for equal timestamps");
      assert.equal(after.totals.artists, 1);
      assert.equal(after.totals.albums, 1);
      assert.notDeepEqual(after.languages, before.languages);
      assert.notEqual(after.revision, before.revision, "an independent rescan changes the opaque revision");
    }
    return { races: races.length };
  } finally {
    DatabaseSync.prototype.prepare = prepare;
    writer?.close();
    await store.stop();
    fixture.cleanup();
  }
}

function verifyEquivalentLetters(target) {
  const before = sortedBuilds.length;
  const started = performance.now();
  const baseline = target.listArtists(artistUrl({ limit: 20 }));
  for (let index = 0; index < 200; index += 1) {
    const letter = `ignored-${index}`;
    const result = target.listArtists(artistUrl({ letter, limit: 20 }));
    assert.deepEqual(result.artists, baseline.artists);
    assert.equal(result.total, baseline.total);
    assert.equal(result.letter, letter, "the response preserves the requested letter");
  }
  for (const language of ["all", "全部", "ignored-language"]) {
    assert.deepEqual(target.listArtists(artistUrl({ language, limit: 20 })).artists, baseline.artists);
  }
  assert.equal(sortedBuilds.length - before, 1, "equivalent unfiltered requests build and sort the full catalog once");
  const aBefore = sortedBuilds.length;
  const upper = target.listArtists(artistUrl({ letter: "A" }));
  const lower = target.listArtists(artistUrl({ letter: "a" }));
  assert.deepEqual(upper.artists, lower.artists);
  assert.equal(lower.letter, "a");
  assert.equal(sortedBuilds.length - aBefore, 1);
  const digitBefore = sortedBuilds.length;
  const digits = target.listArtists(artistUrl({ letter: "0" }));
  for (const letter of "123456789") {
    const result = target.listArtists(artistUrl({ letter }));
    assert.deepEqual(result.artists, digits.artists);
    assert.equal(result.letter, letter);
  }
  assert.equal(sortedBuilds.length - digitBefore, 1, "each digit represents the existing entire numeric group");
  metrics.equivalentLetterRequests = { variants: 200, fullSortBuilds: 1, elapsedMs: Number((performance.now() - started).toFixed(2)) };
}

function verifyArtistFilteringAndPagination(target) {
  const all = target.listArtists(artistUrl({ limit: 300 }));
  assert.equal(all.total, records.artists.length);
  const ids = [];
  for (let offset = 0; offset < all.total; offset += 23) {
    const page = target.listArtists(artistUrl({ limit: 23, offset }));
    ids.push(...page.artists.map(artist => artist.id));
    assert.equal(page.hasMore, offset + page.artists.length < page.total);
  }
  assert.deepEqual(ids, all.artists.map(artist => artist.id), "cached sorting preserves Chinese/numeric pagination order");
  for (const [letter, matches] of [
    ["A", name => /^[Aa]/u.test(name)],
    ["4", name => /^[0-9]/u.test(name)],
    ["待", name => name === "待识别"],
    ["#", name => !/^[A-Za-z0-9]/u.test(name)]
  ]) {
    const result = target.listArtists(artistUrl({ letter, limit: 300 }));
    assert.deepEqual(new Set(result.artists.map(artist => artist.id)), new Set(records.artists.filter(artist => matches(artist.name)).map(artist => artist.id)));
  }
  const chinese = target.listArtists(artistUrl({ language: "中文", limit: 300 }));
  assert.ok(chinese.artists.length > 20);
  assert.ok(chinese.artists.every(artist => artist.language === "中文"));
  const searchBefore = sortedBuilds.length;
  for (let index = 0; index < 2; index += 1) {
    const result = target.listArtists(artistUrl({ q: "周", limit: 300 }));
    assert.ok(result.artists.length > 0);
    assert.ok(result.artists.every(artist => artist.name.includes("周")));
  }
  assert.equal(sortedBuilds.length - searchBefore, 2, "query-dependent artist results retain their existing uncached path");
}

async function verifyArtistSortWork(target) {
  const query = "Artist", limit = 20;
  const response = target.listArtists(artistUrl({ q: query, limit }));
  const source = originalPrepare.call(database, "SELECT * FROM music_artists WHERE track_count > 0").all();
  const byName = rows => rows.sort((left, right) => artistNameForSort(left.name).localeCompare(artistNameForSort(right.name), "zh-CN", { numeric: true, sensitivity: "base" }));
  const expected = byName(source.filter(row => row.name.toLowerCase().includes(query.toLowerCase()))).slice(0, limit);
  assert.deepEqual(response.artists.map(row => row.id), expected.map(row => row.id));
  const all = target.listArtists(artistUrl({ limit: 300 }));
  assert.deepEqual(all.artists.map(row => row.id), byName(source).map(row => row.id), "NFKC, punctuation, numbers, accents and collation ties preserve the former stable order");
}

function verifyFacetFiltersAndCapacity(db) {
  MUSIC_FACET_CACHE.delete(db);
  const colonLeft = albumFacet(db, "a:b", "c");
  const colonRight = albumFacet(db, "a", "b:c");
  assert.deepEqual(colonLeft.map(album => album.id), ["album-0"]);
  assert.deepEqual(colonRight.map(album => album.id), ["album-1"], "artist/genre colons cannot alias another filter tuple");
  assert.strictEqual(albumFacet(db, "all", "all", "全部"), albumFacet(db, "", "", ""), "unfiltered aliases share one result");
  assert.strictEqual(genreFacet(db, "all"), genreFacet(db, ""));
  assert.strictEqual(artistFacet(db, "all"), artistFacet(db, ""));
  for (const artist of records.artists) {
    const albums = albumFacet(db, artist.id);
    assert.ok(albums.length > 0);
    assert.ok(albums.every(album => album.artistId === artist.id));
    const genres = genreFacet(db, artist.id);
    assert.deepEqual(genres.map(genre => genre.name), [...new Set(records.tracks.filter(track => track.artistId === artist.id).map(track => track.genre))]);
    assertBound(db);
  }
  metrics.realFilterCapacity = { uniqueArtists: records.artists.length, retainedEntries: MUSIC_FACET_CACHE.get(db).size, estimatedJsonBytes: estimatedCacheBytes(db) };
}

function verifyLru(db) {
  MUSIC_FACET_CACHE.delete(db);
  for (const artist of records.artists.slice(0, MUSIC_FACET_CACHE_MAX_ENTRIES)) genreFacet(db, artist.id);
  const cache = MUSIC_FACET_CACHE.get(db);
  const [first, second] = cache.keys();
  const firstRows = cache.get(first);
  assert.strictEqual(genreFacet(db, records.artists[0].id), firstRows);
  genreFacet(db, records.artists[MUSIC_FACET_CACHE_MAX_ENTRIES].id);
  assert.equal(cache.has(first), true, "a cache read renews recency");
  assert.equal(cache.has(second), false, "the unused oldest filter is evicted");
  assert.equal(cache.size, MUSIC_FACET_CACHE_MAX_ENTRIES);
  cache.clear();
  assert.ok(genreFacet(db, records.artists[1].id).length > 0);
  assert.equal(cache.size, 1, "clearing the compatible Map resets weight accounting");
}

function verifyEstimatedWeightAndBypass(db) {
  MUSIC_FACET_CACHE.delete(db);
  for (let index = 0; index < 20; index += 1) {
    cachedMusicFacet(db, `weight-${index}`, () => db.prepare("SELECT ? AS value").all("x".repeat(1024 * 1024)));
    assertBound(db);
  }
  const cache = MUSIC_FACET_CACHE.get(db);
  assert.ok(cache.size < 20 && cache.size > 10, "JSON weight evicts before the entry-count limit");
  assert.equal(cache.has("weight-0"), false);
  assert.equal(cache.has("weight-19"), true);
  metrics.weightCapacity = { retainedEntries: cache.size, estimatedJsonBytes: estimatedCacheBytes(db) };
  const retained = [...cache.keys()];
  let builds = 0;
  const largeKey = "é".repeat(MUSIC_FACET_CACHE_MAX_KEY_BYTES / 2 + 1);
  const largeValue = "x".repeat(MUSIC_FACET_CACHE_MAX_ENTRY_ESTIMATED_BYTES + 1);
  for (let index = 0; index < 2; index += 1) {
    assert.equal(cachedMusicFacet(db, largeKey, () => { builds += 1; return db.prepare("SELECT 'key-bypass' AS value").get().value; }), "key-bypass");
    assert.strictEqual(cachedMusicFacet(db, "large-entry", () => { builds += 1; return db.prepare("SELECT ? AS value").get(largeValue).value; }), largeValue);
  }
  assert.equal(builds, 4, "oversized keys and values return normally without retention");
  assert.deepEqual([...cache.keys()], retained, "bypass does not evict useful cached filters");
  MUSIC_FACET_CACHE.delete(db);
  const boundaryKey = "entry-boundary";
  const boundaryValue = "x".repeat(MUSIC_FACET_CACHE_MAX_ENTRY_ESTIMATED_BYTES - Buffer.byteLength(boundaryKey) - 2);
  cachedMusicFacet(db, boundaryKey, () => boundaryValue);
  assert.equal(MUSIC_FACET_CACHE.get(db).size, 1);
  assert.equal(estimatedCacheBytes(db), MUSIC_FACET_CACHE_MAX_ENTRY_ESTIMATED_BYTES);
  assertBound(db);
}

function verifyConnectionAndScanInvalidation(target, db) {
  target.listArtists(artistUrl());
  const oldConnection = sortedBuilds.at(-1).database;
  const oldCache = MUSIC_FACET_CACHE.get(oldConnection);
  target.invalidate();
  const before = sortedBuilds.length;
  target.listArtists(artistUrl());
  const newConnection = sortedBuilds.at(-1).database;
  assert.equal(sortedBuilds.length - before, 1);
  assert.notStrictEqual(newConnection, oldConnection);
  assert.notStrictEqual(MUSIC_FACET_CACHE.get(newConnection), oldCache, "reopened stores cannot reuse a closed connection's facets");
  MUSIC_FACET_CACHE.delete(db);
  const prior = artistFacet(db);
  const scanCache = MUSIC_FACET_CACHE.get(db);
  const nextRecords = syntheticCatalog(directory);
  nextRecords.artists[0].name = "! Published replacement";
  writeScanRecords(db, nextRecords, [directory], "2026-10-04T01:00:00.000Z");
  assert.equal(MUSIC_FACET_CACHE.has(db), false, "existing scan publication deletes the compatible connection cache");
  const published = artistFacet(db);
  assert.notStrictEqual(published, prior);
  assert.notStrictEqual(MUSIC_FACET_CACHE.get(db), scanCache);
  assert.ok(published.some(artist => artist.name === "! Published replacement"));
}

function verifyWeakOwnership() {
  const helperUrl = new URL("../src/modules/music/server/facet-cache.js", import.meta.url).href;
  const constantsUrl = new URL("../src/modules/music/server/constants.js", import.meta.url).href;
  const source = `
    import assert from 'node:assert/strict';
    import {cachedMusicFacet} from ${JSON.stringify(helperUrl)};
    import {MUSIC_FACET_CACHE} from ${JSON.stringify(constantsUrl)};
    const tick=()=>new Promise(resolve=>setImmediate(resolve));
    function probe(){const db={};const rows=[{name:'synthetic'}];cachedMusicFacet(db,'key',()=>rows);return {db:new WeakRef(db),cache:new WeakRef(MUSIC_FACET_CACHE.get(db)),rows:new WeakRef(rows)};}
    const refs=probe();
    for(let index=0;index<20;index+=1){await tick();global.gc();await tick();if(!refs.db.deref()&&!refs.cache.deref()&&!refs.rows.deref())break;}
    assert.equal(refs.db.deref(),undefined);assert.equal(refs.cache.deref(),undefined);assert.equal(refs.rows.deref(),undefined);
  `;
  const result = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", source], { encoding: "utf8", timeout: 10000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.error?.message || "weak ownership control failed");
}

async function verifyAlbumCountJoins() {
  const oldTables = ["music_artists", "music_tracks", "music_track_state"].map(table =>
    originalPrepare.call(database, "SELECT sql FROM sqlite_schema WHERE name=?").get(table).sql
      .replace(/^\s+(?:genre TEXT,|language TEXT NOT NULL DEFAULT '其他',|rating INTEGER DEFAULT 0,)\r?\n/gmu, "")
  ).join(";\n");
  const prepare = DatabaseSync.prototype.prepare, exec = DatabaseSync.prototype.exec, now = Date.now;
  const connections = [], privateStores = [], initialized = new WeakSet();
  let clock = 1800000000000, legacyOpening = false, measuring = null;
  Date.now = () => clock;
  DatabaseSync.prototype.exec = function(sql) {
    if (legacyOpening && !initialized.has(this)) {
      initialized.add(this);
      exec.call(this, oldTables);
    }
    return exec.call(this, sql);
  };
  DatabaseSync.prototype.prepare = function(sql, ...args) {
    if (!connections.includes(this)) {
      connections.push(this);
      const connection = this;
      this.function("fixture_album_artist_key", value => {
        if (measuring?.db === connection) measuring.lookups++;
        return value;
      });
    }
    const text = sql.replace(/\s+/gu, " ").trim();
    const count = text.startsWith("SELECT COUNT(*) AS count FROM music_albums al");
    if (measuring?.db === this && count) {
      measuring.countReads++;
      measuring.plan = prepare.call(this, "EXPLAIN QUERY PLAN " + sql);
      // Keep the PK search: count its lookup key evaluations instead of
      // replacing the table or inspecting only the SQL's appearance.
      sql = sql.replace("a.id = al.artist_id", "a.id = fixture_album_artist_key(al.artist_id)");
    }
    const statement = prepare.call(this, sql, ...args);
    if (!measuring || !count) return statement;
    const get = statement.get.bind(statement);
    statement.get = (...parameters) => {
      measuring.planRows = measuring.plan.all(...parameters);
      return get(...parameters);
    };
    return statement;
  };
  function open(factory, albums, legacySchema) {
    legacyOpening = legacySchema;
    const target = factory({ dbPath: ":memory:", roots: [], scanWorker: {
      start() { assert.fail("no worker start"); }, scan() { assert.fail("no scan"); }, async stop() {}
    } });
    privateStores.push(target);
    try { target.summary(); } finally { legacyOpening = false; }
    const db = connections.at(-1), artists = albums / 5;
    const insertArtist = db.prepare("INSERT INTO music_artists(id,name,language,source_root,source_path,relative_path,track_count,album_count,status,updated_at) VALUES(?,?,?,'synthetic','synthetic','synthetic',5,5,?,'2026')");
    const insertAlbum = db.prepare("INSERT INTO music_albums(id,artist_id,title,year,cover_path,source_root,source_path,relative_path,track_count,duration_ms,size_bytes,updated_at) VALUES(?,?,?,?,?,'synthetic','synthetic','synthetic',?,?,?,?)");
    const insertTrack = db.prepare("INSERT INTO music_tracks(id,artist_id,album_id,title,genre,language,source_root,source_path,relative_path,file_name,ext,duration_ms,status,updated_at) VALUES(?,?,?,? ,?,?,'synthetic',?,'synthetic','synthetic.audio','audio',1000,?,'2026')");
    const languages = ["中文", "英文", "日文", "韩文", "其他", "待识别"];
    db.exec("BEGIN");
    try {
      for (let index = 0; index < artists; index++) {
        insertArtist.run("a" + index, index === 1 ? "周杰伦" : index % 37 === 0 ? "待识别" : "Artist " + index,
          index === 1 ? "中文" : languages[index % 6], index % 29 === 0 ? "missing" : "ok");
      }
      db.prepare("UPDATE music_artists SET track_count=0 WHERE id='a0'").run();
      for (let index = 0; index < albums; index++) {
        const artistId = index % 19 === 0 ? "orphan-artist" : "a" + index % artists;
        const title = index === 1 ? "青花瓷" : index % 13 === 0 ? "中文探针" : index % 17 === 0 ? "123 Numeric"
          : index % 7 === 0 ? "Album tie" : "Album " + index;
        insertAlbum.run("al" + index, artistId, title, index % 4 === 0 ? null : "20" + index % 30,
          index % 11 === 0 ? "" : "synthetic-cover", index % 23 === 0 ? 0 : 1, 1000, index * 3, index % 2 ? "v1" : "v2");
        insertTrack.run("t" + index, artistId, "al" + index, "Track " + index, index % 3 ? "Rock" : " Pop ",
          languages[index % 6], "synthetic/track/" + index, index % 41 === 0 ? "missing" : "ok");
      }
      const phonetic = db.prepare("INSERT INTO music_search_phonetic(track_id,artist_id,album_id,title,artist,album,file_name) VALUES(?,?,?,?,?,?,?)");
      insertMusicPhoneticSearchRow(phonetic, {
        id: "t1", artistId: "a1", albumId: "al1", title: "探针曲", displayArtist: "周杰伦", albumTitle: "青花瓷", fileName: "synthetic.audio"
      });
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    MUSIC_FACET_CACHE.delete(db);
    clock += 10000;
    target.summary();
    return { store: target, db, albums };
  }
  const url = values => new URL("http://fixture.invalid/api/music/albums?" + new URLSearchParams(values));
  function measure(target, values = {}) {
    measuring = { db: target.db, lookups: 0, countReads: 0 };
    try {
      const response = target.store.listAlbums(url(values));
      return { response, lookups: measuring.lookups, countReads: measuring.countReads, plan: measuring.planRows };
    } finally { measuring = null; }
  }
  try {
    for (const [albums, legacySchema] of [[20000, false], [2000, true]]) {
      const current = open(createMusicStore, albums, legacySchema);
      clock += 10000; current.store.summary();
      const plain = current.store.listAlbums(url({ limit: 80 }));
      assert.equal(plain.total, albums, "ordinary counts keep inactive/zero-track artists and orphan albums");
      assert(current.store.listAlbums(url({ artist: "orphan-artist", limit: 80 })).albums.every(album => album.artistName === ""),
        "page artist LEFT JOIN remains available for orphan names");
      const named = current.store.listAlbums(url({ artist: "a1", limit: 80 }));
      assert(named.albums.length > 0 && named.albums.every(album => album.artistName === "周杰伦"), "page still returns actual artist names");
      for (const values of [{ q: "zhoujielun" }, { q: "qinghuaci" }, { language: "中文" }, { letter: "待" }]) {
        const page = measure(current, values);
        assert(page.response.total > 0, "artist-dependent filters must match real records");
      }
      if (!legacySchema) {
        const after = measure(current);
        assert.equal(after.lookups, 0, "album counts without artist conditions must perform zero artist lookups");
        metrics.albumCountWork = { albums, artistLookups: after.lookups };
      }
    }
  } finally {
    DatabaseSync.prototype.prepare = prepare;
    DatabaseSync.prototype.exec = exec;
    Date.now = now;
    for (const target of privateStores) await target.stop();
  }
}

async function verifyArtistCacheProjection() {
  const artistTable = originalPrepare.call(database, "SELECT sql FROM sqlite_schema WHERE name=?").get("music_artists").sql;
  const legacyTable = artistTable.replace(/^\s+(?:album_count INTEGER DEFAULT 0,|language TEXT NOT NULL DEFAULT '其他',)\r?\n/gmu, "");
  const prepare = DatabaseSync.prototype.prepare, exec = DatabaseSync.prototype.exec, now = Date.now;
  const privateStores = [];
  let opening = null, measurement = null, failure = null, failureStage = "prepare", clock = 1800000000000;
  Date.now = () => clock;
  DatabaseSync.prototype.exec = function(sql, ...args) {
    if (opening && !opening.db) {
      opening.db = this;
      if (opening.legacy) exec.call(this, legacyTable);
    }
    return exec.call(this, sql, ...args);
  };
  DatabaseSync.prototype.prepare = function(sql, ...args) {
    const nameQuery = /^SELECT (?:\*|id,name,language,album_count,track_count,duration_ms,size_bytes) FROM music_artists WHERE track_count > 0/u.test(sql);
    if (nameQuery && measurement?.db === this) measurement.namePrepares++;
    if (nameQuery && failure && failureStage === "prepare") throw failure;
    const statement = prepare.call(this, sql, ...args);
    const measured = measurement?.db === this;
    if (!measured && !(nameQuery && failure)) return statement;
    const owner = this;
    return new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key !== "get" && key !== "all") return value.bind(target);
        return (...parameters) => {
          if (nameQuery && key === "all" && failure && failureStage === "all") throw failure;
          const result = value.apply(target, parameters);
          if (!measured) return result;
          measurement.sqlReads++;
          if (nameQuery && key === "all") {
            measurement.builds++;
            measurement.rows += result.length;
            measurement.rawRows = result;
            measurement.nameQueries.push({ sql, parameters });
            measurement.plan = prepare.call(owner, "EXPLAIN QUERY PLAN " + sql).all(...parameters).map(row => row.detail);
          }
          return result;
        };
      }
    });
  };
  try {
    const current = open(createMusicStore, 20000);
    const key = JSON.stringify(["artist-browser", "", "", "name"]);
    const after = measured(current, () => current.store.listArtists(artistUrl({ limit: 80 })));
    assert.equal(after.response.total, current.db.prepare("SELECT count(*) AS n FROM music_artists WHERE track_count > 0").get().n);
    const retained = MUSIC_FACET_CACHE.get(current.db)?.get(key);
    const retainedBytes = retained
      ? Buffer.byteLength(key, "utf8") + Buffer.byteLength(JSON.stringify(retained), "utf8")
      : Infinity;
    const pages = target => Array.from({ length: 12 }, (_, index) =>
      target.store.listArtists(artistUrl({ limit: 80, offset: (index + 1) * 80 })));
    const currentPages = measured(current, () => pages(current));
    const returned = current.store.listArtists(artistUrl({ limit: 80 }));
    returned.artists[0].name = "private caller mutation";
    returned.artists[0].trackCount = -99;
    assert.deepEqual(current.store.listArtists(artistUrl({ limit: 80 })), after.response);
    for (const stage of ["prepare", "all"]) for (const sentinel of [
      new Error("private artist-name read failure"),
      Object.assign(new Error("no such column: album_count"), { code: "SQLITE_BUSY", errcode: 1 }),
      Object.assign(new Error("no such column: album_count"), { code: "ERR_SQLITE_ERROR", errcode: 2 }),
      Object.assign(new Error("no such column: required_fixture_column"), { code: "ERR_SQLITE_ERROR", errcode: 1 }),
      ...(stage === "all" ? [Object.assign(new Error("no such column: album_count"), { code: "ERR_SQLITE_ERROR", errcode: 1 })] : [])
    ]) {
      MUSIC_FACET_CACHE.delete(current.db);
      failure = sentinel; failureStage = stage;
      assert.throws(() => current.store.listArtists(artistUrl()), error => error === sentinel,
        "the exact " + stage + " error still propagates");
      failure = null;
    }
    failureStage = "prepare";
    const legacyCurrent = open(createMusicStore, 1000, true);
    const nullableArtists = legacyCurrent.store.listArtists(artistUrl({ q: "Null" })).artists;
    assert.equal(nullableArtists.length, 2, "both legitimate nullable primary-key rows remain visible");
    assert(nullableArtists.every(artist => artist.id === "" && artist.albumCount === 0),
      "nullable TEXT keys and the missing optional count retain public fallbacks");
    assert.deepEqual(current.store.listArtists(artistUrl({ limit: 80 })), after.response);
    legacyCurrent.store.listArtists(artistUrl());
    const legacyOwner = MUSIC_FACET_CACHE.get(legacyCurrent.db);
    assert.notStrictEqual(legacyOwner, MUSIC_FACET_CACHE.get(current.db), "a different actual connection owns a different prepared source");
    assert.equal(currentPages.sqlReads, 0, "artist name cache pagination SQL budget: twelve pages must read no SQLite rows");
    assert(retained && retainedBytes <= MUSIC_FACET_CACHE_MAX_ENTRY_ESTIMATED_BYTES, "the compact source fits the original per-entry budget");
    assertBound(current.db); assertBound(legacyCurrent.db);
  } finally {
    DatabaseSync.prototype.prepare = prepare;
    DatabaseSync.prototype.exec = exec;
    Date.now = now;
    for (const item of privateStores) {
      await item.store.stop();
      assert.equal(item.db?.isOpen, false, "the actual store closes the cached source's database owner");
    }
  }

  function open(factory, artists, legacy = false) {
    const item = { legacy, db: null, store: factory({ dbPath: ":memory:", roots: [], scanWorker: {
      start() { assert.fail("no worker start"); }, scan() { assert.fail("no private scan"); }, async stop() {}
    } }) };
    privateStores.push(item);
    opening = item;
    try { item.store.summary(); } finally { opening = null; }
    assert(item.db, "the actual store owns its private in-memory connection");
    const columns = legacy ? "" : ",album_count";
    const albumValue = legacy ? "" : ",?";
    const insert = item.db.prepare("INSERT INTO music_artists(id,name,language,source_root,source_path,relative_path,track_count,duration_ms,size_bytes,status,updated_at" + columns + ") VALUES (?,?,?,?,?,?,?,?,?,?,'2026-01-01'" + albumValue + ")");
    const track = item.db.prepare("INSERT INTO music_tracks(id,artist_id,album_id,title,genre,language,source_root,source_path,relative_path,file_name,ext,duration_ms,status,updated_at) VALUES (?,?,?,?,'流行',?,?,?,?,?,'.audio',1234,'ok','2026-01-01')");
    const prefixes = ["歌手", "（歌手", "_歌手", "É歌手", "E歌手", "Artist", "10歌手", "２歌手", "待识别", "中文歌手"];
    const wide = "synthetic/" + "a".repeat(110) + "/";
    item.db.exec("BEGIN");
    try {
      for (let index = 0; index < artists; index++) {
        const id = "a" + index, name = prefixes[index % prefixes.length] + String(Math.floor(index / 10)).padStart(4, "0");
        const language = ["中文", "英文", "日文", "其他"][index % 4];
        const parameters = [id, name, language, wide, wide + id, wide + id, index % 97 ? 1 : 0,
          index % 13 ? 1234 : null, index % 17 ? 1 : null, index % 31 ? "ok" : "missing"];
        if (!legacy) parameters.push(index % 11 ? 1 : null);
        insert.run(...parameters);
        track.run("t" + index, id, "none", name, language, "synthetic", "track/" + index, "t" + index, "t" + index + ".audio");
      }
      item.db.exec("INSERT INTO music_artists(id,name,language,source_root,source_path,relative_path,track_count,duration_ms,size_bytes,status,updated_at) VALUES (NULL,'ÉNull tie','中文','synthetic','synthetic/null1','null1',1,NULL,NULL,'missing','2026-01-01'),(NULL,'ENull tie','中文','synthetic','synthetic/null2','null2',1,NULL,NULL,'ok','2026-01-01')");
      item.db.exec("COMMIT");
    } catch (error) { item.db.exec("ROLLBACK"); throw error; }
    MUSIC_FACET_CACHE.delete(item.db);
    clock += 10000;
    item.store.summary();
    return item;
  }

  function measured(item, operation) {
    measurement = { db: item.db, sqlReads: 0, namePrepares: 0, builds: 0, rows: 0, rawRows: null, nameQueries: [], plan: null };
    try { return { response: operation(), ...measurement, db: undefined }; }
    finally { measurement = null; }
  }
}

async function verifyAlbumFacetProjection() {
  const { publicAlbum } = await import("../src/modules/music/server/serializers.js");
  const prepare = DatabaseSync.prototype.prepare, exec = DatabaseSync.prototype.exec, now = Date.now;
  const owners = [];
  let opening = null, measurement = null, failure = null, failureStage = "execute", beforeRead = null;
  let clock = 1800000000000;
  const optional = ["year", "cover_path", "duration_ms", "size_bytes", "updated_at"];
  const facetQuery = sql => /FROM music_albums al[\s\S]*ORDER BY al.track_count DESC/u.test(sql)
    || /FROM music_albums al[\s\S]*WHERE al.id=\? AND al.track_count>0/u.test(sql);
  Date.now = () => clock;
  DatabaseSync.prototype.exec = function(sql, ...parameters) {
    if (opening && !opening.db) {
      opening.db = this;
      if (opening.missing) {
        const columns = ["id TEXT PRIMARY KEY", "artist_id TEXT", "title TEXT", "track_count INTEGER", "intro_text TEXT",
          ...optional.filter(column => !opening.missing.includes(column)).map(column => column
            + (["duration_ms", "size_bytes"].includes(column) ? " INTEGER" : " TEXT"))];
        exec.call(this, "CREATE TABLE music_albums(" + columns.join(",") + ")");
      }
    }
    return exec.call(this, sql, ...parameters);
  };
  DatabaseSync.prototype.prepare = function(sql, ...parameters) {
    const album = facetQuery(sql);
    if (failure && failureStage === "prepare" && album) throw failure;
    const statement = prepare.call(this, sql, ...parameters), db = this;
    return new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key !== "get" && key !== "all") return value.bind(target);
        return (...values) => {
          if (failure && (failureStage === "execute" || failureStage === key) && album) throw failure;
          if (beforeRead && album) { const action = beforeRead; beforeRead = null; action(); }
          const result = value.apply(target, values);
          if (measurement?.db === db) {
            if (album) {
              measurement.facetReads++;
              const rows = Array.isArray(result) ? result : result ? [result] : [];
              measurement.rows += rows.length;
              for (const row of rows) measurement.introBytes += typeof row.intro_text === "string"
                ? Buffer.byteLength(row.intro_text, "utf8") : row.intro_text?.byteLength || 0;
            }
          }
          return result;
        };
      }
    });
  };
  try {
    const current = open(createMusicStore);
    seed(current, MAX_INTRO_BYTES);
      const after = measured(current, () => current.store.playlistDetail("p"));
      const warmAfter = measured(current, () => current.store.playlistDetail("p"));
    assert.deepEqual(warmAfter.response, after.response);
    assert.equal(warmAfter.facetReads, 0);
      const selectedAfter = measured(current, () => current.store.listTracks(trackUrl({ album: "al099", limit: 24 })));
      assert.equal(selectedAfter.facetReads, 1);
    assert.equal(after.rows, 60);
    assert.equal(after.introBytes, 0);
    assert.equal(selectedAfter.introBytes, 0);
    const raw = prepare.call(current.db, "SELECT * FROM music_albums WHERE id='al000'").get();
    const detail = publicAlbum(raw, { detail: true });
    assert.equal(Buffer.byteLength(detail.intro, "utf8"), MAX_INTRO_BYTES,
      "the real detail serializer still returns the entire legitimate intro");
    assert.equal(detail.introPath, "synthetic://intro");
    const db = current.db, currentRows = albumFacet(db);
    db.exec("UPDATE music_albums SET year='2042',intro_text='new unpublished text'");
    assert.strictEqual(albumFacet(current.db), currentRows);
    assert.notEqual(currentRows[0].year, "2042", "unpublished source writes retain the same owner's original cache semantics");
    const record = row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
      [key.replace(/_([a-z])/gu, (_match, character) => character.toUpperCase()), value]));
    writeScanRecords(db, {
      artists: prepare.call(db, "SELECT * FROM music_artists").all().map(record),
      albums: prepare.call(db, "SELECT * FROM music_albums WHERE id IS NOT NULL").all().map(record),
      tracks: prepare.call(db, "SELECT * FROM music_tracks").all().map(record), lyrics: []
    }, [], "2026-10-05");
    assert.equal(MUSIC_FACET_CACHE.has(db), false, "the actual scan publisher invalidates this connection's facets");
    const published = current.store.playlistDetail("p");
    assert.equal(published.albums[0].year, "2042");
    assert.notStrictEqual(published.albums, currentRows);
    const sqlFailure = new Error("no such column: al.year");
    sqlFailure.code = "ERR_SQLITE_ERROR"; sqlFailure.errcode = 1;
    for (const [stage, operation] of [["all", owner => owner.store.playlistDetail("p")],
      ["get", owner => albumFacet(owner.db, "", "", "", "al099")]]) {
      failureStage = stage;
      clear(current); failure = sqlFailure;
      assert.throws(() => operation(current), error => error === sqlFailure, "native-shaped execution errors must not trigger fallback");
      failure = null;
    }
    failureStage = "prepare";
    for (const [code, message, errcode] of [
      ["SYNTHETIC", "prepare fault", 1], ["ERR_SQLITE_ERROR", "no such column: a.name", 1],
      ["ERR_SQLITE_ERROR", "no such column: al.year", 2], ["ERR_SQLITE_ERROR", "no such column: al.title", 1],
      ["SQLITE_BUSY", "database is locked", 5]
    ]) {
      const sentinel = new Error(message); sentinel.code = code; sentinel.errcode = errcode;
      clear(current); failure = sentinel;
      assert.throws(() => current.store.playlistDetail("p"), error => error === sentinel, "other prepare errors preserve the original Error object");
      failure = null;
    }
    failureStage = "execute";
    clear(current);
    assert.equal((await route(current)).status, 200);
    for (const code of ["SQLITE_BUSY", "SYNTHETIC"]) {
      const sentinel = new Error(code); sentinel.code = code;
      clear(current); failure = sentinel;
      const after = await route(current);
      assert.equal(after.status, code === "SQLITE_BUSY" ? 503 : 500);
      failure = null;
    }
    clear(current);
    assert.equal((await route(current)).status, 200);
    for (const missing of [[], ...optional.map(column => [column]), optional]) {
      const newOwner = open(createMusicStore, missing);
      newOwner.db.exec("INSERT INTO music_artists(id,name,source_root,source_path,relative_path,track_count,status,updated_at) VALUES('a','Artist','','a','a',1,'ok','2026');"
        + "INSERT INTO music_albums(id,artist_id,title,track_count,intro_text) VALUES('al','a','Album',1,'legacy intro');"
        + "INSERT INTO music_tracks(id,artist_id,album_id,title,source_root,source_path,relative_path,file_name,ext,status,updated_at) "
        + "VALUES('t','a','al','Track','','synthetic://t','t','t','.mp3','ok','2026');"
        + "INSERT INTO music_playlists VALUES('p','P','','2026','2026');INSERT INTO music_playlist_items VALUES('p','t',1,'2026')");
      if (missing.includes("cover_path")) {
        assert.throws(() => newOwner.store.playlistDetail("p"), /no such column: al.cover_path/);
        assert.equal((await route(newOwner)).status, 500);
      } else {
        assert.equal((await route(newOwner)).status, 200);
      }
      const raw = prepare.call(newOwner.db, "SELECT * FROM music_albums").get();
      assert.equal(publicAlbum(raw, { detail: true }).intro, "legacy intro");
    }
    clear(current);
    beforeRead = () => current.db.exec("DROP TABLE music_albums");
    assert.throws(() => current.store.playlistDetail("p"), /no such table/);
    for (const owner of owners) {
      assert.equal(owner.store.scanDiagnostics().workerStarts, 0, "the actual owner has never started a worker or scanned media");
      await owner.store.stop();
      assert.equal(owner.store.scanDiagnostics().closed, true);
      assert.equal(owner.db.isOpen, false, "the actual owner closes its private connection");
    }
    return { facetRows: after.rows, introBytes: after.introBytes, schemas: owners.length };
  } finally {
    failure = null; measurement = null; beforeRead = null; opening = null;
    DatabaseSync.prototype.prepare = prepare; DatabaseSync.prototype.exec = exec; Date.now = now;
    for (const owner of owners) await owner.store.stop();
  }

  function open(factory, missing) {
    const owner = { db: null, missing, store: factory({ dbPath: ":memory:", roots: [] }) };
    owners.push(owner); opening = owner;
    try { owner.store.listPlaylists(); } finally { opening = null; }
    assert(owner.db, "the actual store initialized and owns this in-memory SQLite");
    owner.db.exec("PRAGMA temp_store=MEMORY");
    return owner;
  }
  function seed(owner, bytes) {
    owner.db.exec("BEGIN;DELETE FROM music_playlist_items;DELETE FROM music_playlists;DELETE FROM music_track_state;"
      + "DELETE FROM music_tracks;DELETE FROM music_artists;DELETE FROM music_albums;"
      + "INSERT INTO music_artists(id,name,source_root,source_path,relative_path,track_count,status,updated_at) "
      + "VALUES('a','Artist','','a','a',2400,'ok','2026')");
    try {
      const album = owner.db.prepare("INSERT INTO music_albums(id,artist_id,title,year,cover_path,intro_text,intro_path,source_root,source_path,relative_path,track_count,duration_ms,size_bytes,updated_at) "
        + "VALUES(?,'a',?,'2026','',?,'synthetic://intro','','synthetic://album',?,24,29616,24,'2026')");
      const intro = "x".repeat(bytes);
      for (let index = 0; index < 100; index++) album.run("al" + String(index).padStart(3, "0"), "Album " + index, intro, "al" + index);
      owner.db.exec("WITH RECURSIVE x(n) AS(SELECT 0 UNION ALL SELECT n+1 FROM x WHERE n<2399) "
        + "INSERT INTO music_tracks(id,artist_id,album_id,title,display_artist,album_title,track_no,disc_no,genre,source_root,source_path,relative_path,file_name,ext,duration_ms,status,updated_at) "
        + "SELECT 't'||n,'a','al'||printf('%03d',n/24),'Track '||n,'Artist','Album '||(n/24),n%24,1,'Pop','','synthetic:///'||n,'t'||n,'song'||n,'.mp3',1234,'ok','2026' FROM x;"
        + "INSERT INTO music_playlists VALUES('p','Playlist','','2026','2026');"
        + "INSERT INTO music_playlist_items SELECT 'p',id,CAST(substr(id,2) AS INTEGER),'2026' FROM music_tracks WHERE album_id='al000';COMMIT");
    } catch (error) { owner.db.exec("ROLLBACK"); throw error; }
    MUSIC_FACET_CACHE.delete(owner.db); clock += 6000;
  }
  function clear(...items) { for (const item of items) MUSIC_FACET_CACHE.delete(item.db); }
  function measured(owner, operation) {
    measurement = { db: owner.db, facetReads: 0, rows: 0, introBytes: 0 };
    try { return { response: operation(), ...measurement, db: undefined }; } finally { measurement = null; }
  }
  function trackUrl(parameters) { return new URL("http://fixture.invalid/api/music/tracks?" + new URLSearchParams(parameters)); }
  async function route(owner) {
    const response = {}, log = console.error;
    console.error = () => {};
    try {
      assert(await routeMusicApi({ method: "GET" }, {}, new URL("http://fixture.invalid/api/music/playlists/p"), {
        musicStore: owner.store, sendJson(_res, status, payload) { response.status = status; response.payload = payload; },
        notFound() { response.status = 404; }
      }));
      return response;
    } finally { console.error = log; }
  }
}

async function verifyAlbumListProjection() {
  const prepare = DatabaseSync.prototype.prepare, exec = DatabaseSync.prototype.exec, now = Date.now;
  const owners = [], optional = ["year", "cover_path", "duration_ms", "size_bytes", "updated_at"];
  let opening = null, measurement = null, failure = null, failureStage = "all", beforeRead = null, clock = 1800000000000;
  const pageQuery = sql => /FROM music_albums al[\s\S]*ORDER BY[\s\S]*LIMIT \? OFFSET \?/u.test(sql);
  Date.now = () => clock;
  DatabaseSync.prototype.exec = function(sql, ...parameters) {
    if (opening && !opening.db) {
      opening.db = this;
      if (opening.missing) {
        const columns = ["id TEXT PRIMARY KEY", "artist_id TEXT", "title TEXT", "track_count INTEGER", "intro_text TEXT",
          ...optional.filter(column => !opening.missing.includes(column)).map(column =>
            column + (["duration_ms", "size_bytes"].includes(column) ? " INTEGER" : " TEXT"))];
        exec.call(this, "CREATE TABLE music_albums(" + columns.join(",") + ")");
      }
    }
    return exec.call(this, sql, ...parameters);
  };
  DatabaseSync.prototype.prepare = function(sql, ...parameters) {
    const page = pageQuery(sql), db = this;
    const versionCheck = sql === "PRAGMA main.data_version";
    const publicationCheck = sql.includes("FROM main.music_meta WHERE key = 'scan_publication'");
    const summaryPlan = sql.includes("WHERE type = 'table' AND name = 'music_track_state'")
      || (sql.startsWith("EXPLAIN QUERY PLAN ") && sql.includes("ORDER BY s.last_played_at DESC") && sql.includes("LIMIT 8"));
    if (page && measurement?.db === db) measurement.prepares++;
    if (page && failure && failureStage === "prepare") throw failure;
    const statement = prepare.call(db, sql, ...parameters);
    return new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key !== "all" && key !== "get") return value.bind(target);
        return (...values) => {
          if (page && failure && failureStage === key) throw failure;
          if (page && beforeRead) { const action = beforeRead; beforeRead = null; action(); }
          const result = value.apply(target, values);
          if (measurement?.db === db) {
            if (versionCheck) measurement.versionChecks++;
            else if (publicationCheck) measurement.publicationChecks++;
            else if (summaryPlan) measurement.summaryPlanReads++;
            else measurement.sqlReads++;
            if (page) {
              measurement.pageReads++;
              const rows = Array.isArray(result) ? result : result ? [result] : [];
              measurement.rows += rows.length;
              for (const row of rows) {
                measurement.rawFields += Object.keys(row).length;
                for (const field of ["intro_text", "intro_path", "source_root", "source_path", "relative_path", "sort_title"]) {
                  const raw = row[field], bytes = typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw?.byteLength || 0;
                  measurement.unusedBytes += bytes;
                  if (field === "intro_text") measurement.introBytes += bytes;
                }
              }
              measurement.queries.push({ sql, values });
            }
          }
          return result;
        };
      }
    });
  };
  try {
    const current = open(createMusicStore);
    seed(current, MAX_INTRO_BYTES);
    const page = read(current, { limit: 300 });
    assert.equal(page.rows, 300);
    assert.equal(page.introBytes, 0);
    assert.equal(page.unusedBytes, 0);
    for (const stage of ["all", "prepare"])
      for (const [code, message, errcode] of [
        ["SYNTHETIC", "held read", 1], ["SQLITE_BUSY", "database is locked", 5],
        ["ERR_SQLITE_ERROR", "no such column: a.name", 1], ["ERR_SQLITE_ERROR", "no such column: al.year", 2],
        ["ERR_SQLITE_ERROR", "no such column: al.year", 1]
      ]) {
        const sentinel = new Error(message); sentinel.code = code; sentinel.errcode = errcode;
        failure = sentinel; failureStage = stage;
        assert.throws(() => read(current), error => error === sentinel, "the same prepare/read Error object propagates");
        failure = null;
      }
    for (const code of ["SQLITE_BUSY", "SYNTHETIC"]) {
      failure = new Error(code); failure.code = code; failureStage = "all";
      const after = await route(current);
      assert.equal(after.status, code === "SQLITE_BUSY" ? 503 : 500); failure = null;
    }
    assert.equal((await route(current)).status, 200);
    return { rows: page.rows, introBytes: page.introBytes };
  } finally {
    failure = null; beforeRead = null; measurement = null; opening = null;
    DatabaseSync.prototype.prepare = prepare; DatabaseSync.prototype.exec = exec; Date.now = now;
    for (const owner of owners) await owner.store.stop();
  }

  function open(factory, missing) {
    const owner = { db: null, missing, store: factory({ dbPath: ":memory:", roots: [] }) };
    owners.push(owner); opening = owner;
    try { owner.store.listPlaylists(); } finally { opening = null; }
    assert(owner.db, "the actual store owns and initializes this in-memory connection");
    owner.db.exec("PRAGMA temp_store=MEMORY"); return owner;
  }
  function seed(owner, bytes) {
    const db = owner.db;
    db.exec("BEGIN;DELETE FROM music_playlist_items;DELETE FROM music_playlists;DELETE FROM music_track_state;"
      + "DELETE FROM music_tracks;DELETE FROM music_albums;DELETE FROM music_artists");
    try {
      const artist = db.prepare("INSERT INTO music_artists(id,name,language,source_root,source_path,relative_path,track_count,album_count,status,updated_at) "
        + "VALUES(?,?,?,'synthetic','synthetic','synthetic',400,80,'ok','2026')");
      for (let index = 0; index < 4; index++) artist.run("a" + index,
        ["Artist", "周杰伦", "待识别", "10 Numeric"][index], ["中文", "英文", "日文", "其他"][index]);
      const album = db.prepare("INSERT INTO music_albums(id,artist_id,title,year,cover_path,intro_path,intro_text,source_root,source_path,relative_path,track_count,duration_ms,size_bytes,updated_at) "
        + "VALUES(?,?,?,?,?,'synthetic://intro',?,'synthetic/root','synthetic/path',?,4,4936,24,?)");
      const intro = "x".repeat(bytes);
      for (let index = 0; index < 320; index++) album.run("al" + String(index).padStart(3, "0"),
        index % 19 === 0 ? "orphan" : "a" + index % 4,
        index % 13 === 0 ? "Tie" : index === 1 ? "青花瓷" : index === 2 ? "百分%_\\" : "Album " + index,
        index % 5 === 0 ? null : "20" + index % 30, index % 7 ? "synthetic-cover" : "", intro, "album/" + index, index % 3 ? "v1" : "v2");
      const track = db.prepare("INSERT INTO music_tracks(id,artist_id,album_id,title,genre,language,source_root,source_path,relative_path,file_name,ext,duration_ms,status,updated_at) "
        + "VALUES(?,?,?,?,?,?,'synthetic',?,?,?,'.mp3',1234,?,'2026')");
      for (let index = 0; index < 1280; index++) track.run("t" + index, "a" + Math.floor(index / 4) % 4,
        "al" + String(Math.floor(index / 4)).padStart(3, "0"), "Track" + index, index % 3 ? "Pop" : "Rock",
        ["中文", "英文", "日文", "其他"][index % 4], "synthetic://t/" + index, "t" + index, "song" + index, index % 37 ? "ok" : "missing");
      db.exec("COMMIT");
      const phonetic = db.prepare("INSERT INTO music_search_phonetic(track_id,artist_id,album_id,title,artist,album,file_name) VALUES(?,?,?,?,?,?,?)");
      insertMusicPhoneticSearchRow(phonetic, { id: "t4", artistId: "a1", albumId: "al001", title: "Track4",
        displayArtist: "周杰伦", albumTitle: "青花瓷", fileName: "song4" });
      MUSIC_FACET_CACHE.delete(db); clock += 6000;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function albumUrl(parameters = {}) { return new URL("http://fixture.invalid/api/music/albums?" + new URLSearchParams(parameters)); }
  function read(owner, parameters) {
    measurement = { db: owner.db, sqlReads: 0, summaryPlanReads: 0, versionChecks: 0, publicationChecks: 0,
      pageReads: 0, prepares: 0, rows: 0, rawFields: 0, introBytes: 0, unusedBytes: 0, queries: [] };
    const started = performance.now();
    try {
      const response = owner.store.listAlbums(albumUrl(parameters)), ms = performance.now() - started;
      const query = measurement.queries[0];
      const plan = query ? prepare.call(owner.db, "EXPLAIN QUERY PLAN " + query.sql).all(...query.values).map(row => row.detail) : null;
      return { response, ...measurement, db: undefined, ms, plan };
    } finally { measurement = null; }
  }
  async function route(owner) {
    const response = {}, log = console.error; console.error = () => {};
    try {
      assert(await routeMusicApi({ method: "GET" }, {}, albumUrl({ limit: 37 }), {
        musicStore: owner.store, sendJson(_res, status, payload) { response.status = status; response.payload = payload; },
        notFound() { response.status = 404; }
      }));
      return response;
    } finally { console.error = log; }
  }
}

async function verifyUpdatedAlbumPage() {
  const prepare = DatabaseSync.prototype.prepare, now = Date.now;
  let opening = null, measurement = null;
  let afterWindowStamp = null;
  const owners = [];
  const windowDirectory = createVerifiedTempDir("fanhao-music-album-window-");
  Date.now = () => 1800000000000;
  DatabaseSync.prototype.prepare = function(sql, ...args) {
    if (opening && !opening.db) opening.db = this;
    const native = prepare.call(this, sql, ...args);
    if (afterWindowStamp?.db === this && sql.includes("total_changes() AS changes")) {
      const get = native.get.bind(native);
      native.get = (...input) => {
        const result = get(...input);
        const publish = afterWindowStamp.publish;
        afterWindowStamp = null;
        publish();
        return result;
      };
    }
    if (measurement?.db === this && /^SELECT al\._rowid_ FROM music_albums/u.test(sql)) {
      const all = native.all.bind(native);
      native.all = (...input) => {
        const rows = all(...input);
        measurement.windowRows += rows.length;
        measurement.windowSorts++;
        return rows;
      };
    }
    if (measurement?.db !== this || /^EXPLAIN/u.test(sql) || !sql.includes("a.name AS artist_name")
      || !(sql.includes("ORDER BY al.updated_at DESC, al.title COLLATE NOCASE ASC") || sql.includes("ORDER BY page.position"))) return native;
    const db = this, all = native.all.bind(native);
    native.all = (...values) => {
      const probe = sql.replace("a.id = al.artist_id", "a.id = fixture_album_artist(al.artist_id)");
      const plan = query => prepare.call(db, `EXPLAIN QUERY PLAN ${query}`).all(...values).map(row => row.detail);
      const result = all(...values);
      measurement.plan = plan(sql);
      assert.deepEqual(plan(probe), measurement.plan, "artist visit probe keeps the native plan");
      assert.deepEqual(prepare.call(db, probe).all(...values), result);
      return result;
    };
    return native;
  };
  function open(factory, options = {}) {
    const owner = { store: factory({ dbPath: options.dbPath || ":memory:", roots: [], scanWorker: {
      start() { assert.fail("no worker start"); }, scan() { assert.fail("no scan"); }, async stop() {}
    } }) };
    owners.push(owner); opening = owner;
    try { owner.store.summary(); } finally { opening = null; }
    const { db } = owner;
    db.function("fixture_album_artist", value => { measurement.lookups++; return value; });
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
      INSERT INTO music_artists(id,name,source_root,source_path,relative_path,track_count,updated_at)
      SELECT 'a'||i,'Artist '||i,'fixture','fixture','fixture',10,'2026' FROM n;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${options.albums || 100000})
      INSERT INTO music_albums(id,artist_id,title,year,source_root,source_path,relative_path,track_count,duration_ms,size_bytes,updated_at)
      SELECT CASE WHEN i%101=0 THEN NULL ELSE 'al'||i END,
        CASE WHEN i%100=0 THEN 'orphan' ELSE 'a'||(i%10000+1) END,
        CASE WHEN i%3=0 THEN 'ALBUM ' ELSE 'Album ' END || i%200, '2026', 'fixture', 'fixture', 'fixture',
        10,2400,10000,printf('2026-%06d',(i*17)%30) FROM n;`);
    return owner;
  }
  async function route(owner, query = "limit=80") {
    const result = {};
    assert(await routeMusicApi({ method: "GET" }, result, new URL(`http://fixture/api/music/albums?${query}`), {
      musicStore: owner.store, sendJson: (res, status, data) => Object.assign(res, { status, data })
    }));
    assert.equal(result.status, 200);
    return result;
  }
  async function measure(owner, query) {
    measurement = { db: owner.db, lookups: 0, plan: null, windowRows: 0, windowSorts: 0 };
    try { const result = await route(owner, query); return { ...measurement, db: undefined, result }; }
    finally { measurement = null; }
  }
  async function measureUncached(owner, query) {
    owner.db.exec("BEGIN");
    try { return await measure(owner, query); }
    finally { owner.db.exec("COMMIT"); }
  }
  async function verifySequentialWindow(owner, writer) {
    const page = offset => `limit=80&offset=${offset}`;
    const first = await measure(owner, page(0));
    const second = await measure(owner, page(80));
    assert.equal(first.windowSorts, 0, "the first request uses the existing single-page SQL");
    assert.equal(second.windowSorts, 1);
    assert.equal(second.windowRows, 800, "lookahead transfers at most 800 signed rowids");
    assert.equal(second.lookups, 80, "only the visible album page joins artists");
    const third = await measure(owner, page(160));
    assert.equal(third.windowSorts, 0, "a warmed page skips the album rank sort");
    assert(third.plan.includes("MATERIALIZE page"));
    assert.deepEqual(third.result, (await measureUncached(owner, page(160))).result);
    const filtered = await measure(owner, "sort=title&artist=a10");
    assert.deepEqual(filtered.result, (await measureUncached(owner, "sort=title&artist=a10")).result);
    assert.equal(filtered.windowSorts, 0);

    const oldSnapshot = (await measureUncached(owner, page(240))).result;
    afterWindowStamp = { db: owner.db, publish() {
      writer.exec("UPDATE music_albums SET updated_at='first external commit' WHERE id='al400'");
    } };
    const raced = await measure(owner, page(240));
    assert.equal(afterWindowStamp, null, "external writer committed after the pinned revision read");
    assert.deepEqual(raced.result, oldSnapshot, "a cache hit and its SQLite DTO reads share the pre-write snapshot");
    const published = await measure(owner, page(240));
    assert.notDeepEqual(published.result, oldSnapshot, "the next request retires the old ranks");
    assert.deepEqual(published.result, (await measureUncached(owner, page(240))).result);

    await measure(owner, page(320));
    owner.db.exec("UPDATE music_albums SET updated_at='z own write' WHERE id='al600'");
    const owned = await measure(owner, page(400));
    assert.deepEqual(owned.result, (await measureUncached(owner, page(400))).result);
    assert.equal(owned.windowSorts, 0, "a same-connection write retires the window before rank reuse");
    await measure(owner, page(480));
    const prior = (await measureUncached(owner, page(560))).result;
    owner.db.exec("SAVEPOINT outer_fixture_write; UPDATE music_albums SET updated_at='zz pending' WHERE id='al800'");
    try {
      const modified = await measure(owner, page(560));
      assert.notDeepEqual(modified.result, prior);
      assert.equal(modified.windowSorts, 0, "a caller's uncommitted snapshot cannot seed the window");
    } finally {
      owner.db.exec("ROLLBACK TO outer_fixture_write; RELEASE outer_fixture_write");
    }
    assert.deepEqual((await measure(owner, page(560))).result, prior);

    owner.db.exec(`
      INSERT INTO music_albums(rowid,id,artist_id,title,source_root,source_path,relative_path,updated_at)
      VALUES(9007199254740992,'large-rowid','a1','Album 0','fixture','fixture','fixture','2026-000029');
    `);
    await measure(owner, "limit=1&offset=0");
    const signed = await measure(owner, "limit=300&offset=1");
    assert.equal(signed.windowRows, 800);
    assert.deepEqual(signed.result, (await measureUncached(owner, "limit=300&offset=1")).result, "signed 64-bit row IDs round-trip exactly");

    const { ALBUM_FACET_COLUMNS, readUpdatedAlbumPage } = await import("../src/modules/music/server/facets.js");
    const originalOrder = "al.updated_at DESC, al.title COLLATE NOCASE ASC";
    const originalSql = `SELECT ${ALBUM_FACET_COLUMNS}, a.name AS artist_name FROM music_albums al
      LEFT JOIN music_artists a ON a.id = al.artist_id ORDER BY ${originalOrder} LIMIT ? OFFSET ?`;
    assert.equal(readUpdatedAlbumPage(owner.db, originalSql, originalOrder, 801, 301).length, 801,
      "direct callers requesting more than the window keep the full page");

    owner.db.exec("CREATE TEMP VIEW music_albums AS SELECT * FROM main.music_albums WHERE id <> 'large-rowid'");
    const shadow = await measure(owner, page(80));
    assert.deepEqual(shadow.result, (await measureUncached(owner, page(80))).result, "a TEMP shadow keeps the original query");
    assert(!shadow.plan.includes("MATERIALIZE page"));
  }
  try {
    const current = open(createMusicStore);
    let oracles = 0;
    for (const setup of ["", "ANALYZE; PRAGMA reverse_unordered_selects=ON"]) {
      if (setup) for (const { db } of owners) db.exec(setup);
      for (const query of ["limit=80", "limit=1&offset=79", "limit=80&offset=400", "limit=80&offset=99960", "offset=100001", "artist=a10", "sort=title", "q=orphan"]) {
        assert.deepEqual(await route(current, query), (await measureUncached(current, query)).result);
        oracles++;
      }
    }
    const after = await measure(current);
    assert.equal(after.lookups, 80);
    for (const setup of [
      "CREATE TEMP VIEW music_albums AS SELECT * FROM main.music_albums",
      "DROP VIEW temp.music_albums; CREATE INDEX idx_fixture_albums_order ON music_albums(updated_at DESC,title COLLATE NOCASE)",
      "DROP INDEX idx_fixture_albums_order; DROP INDEX idx_music_albums_artist; CREATE INDEX idx_music_albums_artist ON music_albums(artist_id DESC,title)"
    ]) {
      for (const { db } of owners) db.exec(setup);
      assert.deepEqual(await route(current), (await measureUncached(current)).result);
      oracles++;
    }
    for (const { db } of owners) db.exec("DROP INDEX idx_music_albums_artist");
    assert.deepEqual(await route(current), (await measureUncached(current)).result);
    for (const { db } of owners) {
      // Some SQLite releases reject adding a rowid alias to an existing table.
      // Create the same shadowed schema and preserve its row and index order.
      const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='music_albums'").get();
      const columns = db.prepare("PRAGMA table_info(music_albums)").all().map(({ name }) => `"${name}"`).join(", ");
      const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name='music_albums' AND sql IS NOT NULL").all();
      const shadowed = sql.replace(/\)\s*$/u, ", _rowid_ TEXT GENERATED ALWAYS AS (title))");
      assert.notEqual(shadowed, sql);
      db.exec(`BEGIN;
        ALTER TABLE music_albums RENAME TO fixture_original_albums;
        ${shadowed};
        INSERT INTO music_albums (rowid, ${columns}) SELECT rowid, ${columns} FROM fixture_original_albums;
        DROP TABLE fixture_original_albums;
        ${indexes.map(({ sql }) => sql + ";").join("\n")}
        COMMIT;`);
    }
    assert.deepEqual(await route(current), (await measureUncached(current)).result);
    oracles += 2;
    assert.equal(current.db.isTransaction, false);
    const result = { albums: 100000, routeComparisons: oracles, artistLookups: after.lookups };
    const walPath = path.join(windowDirectory.tempDir, "albums.sqlite");
    const wal = open(createMusicStore, { dbPath: walPath, albums: 6100 });
    const writer = new DatabaseSync(walPath);
    try { await verifySequentialWindow(wal, writer); }
    finally { writer.close(); }
    result.sequentialWindowWithWal = true;
    console.log(JSON.stringify({ check: "music-updated-album-page", ...result }));
    return result;
  } finally {
    Date.now = now; DatabaseSync.prototype.prepare = prepare; afterWindowStamp = null;
    for (const { store } of owners) await store.stop();
    windowDirectory.cleanup();
  }
}

function artistUrl(options = {}) {
  const url = new URL("http://fixture.invalid/api/music/artists");
  url.searchParams.set("sort", "name");
  for (const [key, value] of Object.entries(options)) url.searchParams.set(key, String(value));
  return url;
}

function estimatedCacheBytes(db) {
  return [...(MUSIC_FACET_CACHE.get(db) || [])].reduce((bytes, [key, value]) => bytes + Buffer.byteLength(key, "utf8") + Buffer.byteLength(JSON.stringify(value), "utf8"), 0);
}

function assertBound(db) {
  const cache = MUSIC_FACET_CACHE.get(db);
  assert.ok(cache instanceof Map);
  assert.ok(cache.size <= MUSIC_FACET_CACHE_MAX_ENTRIES);
  assert.ok(estimatedCacheBytes(db) <= MUSIC_FACET_CACHE_MAX_ESTIMATED_BYTES);
}

function syntheticCatalog(root) {
  const result = { artists: [], albums: [], tracks: [], lyrics: [] };
  const updatedAt = "2026-10-04T00:00:00.000Z";
  for (let index = 0; index < 256; index += 1) {
    const artistId = index === 0 ? "a:b" : index === 1 ? "a" : `artist-${index}`;
    const albumId = `album-${index}`;
    const variants = ["！Artist 2", "Artist 02", "_Ａｒｔｉｓｔ 2", "artist 2", "Édith", "edith", "９张学友", "9张学友", "🎵", "", "坂本龍一", "Ёлка", "Artist 10", "Artist 9", "—周"];
    const name = index === 255 ? "待识别" : index >= 240 ? variants[index - 240] : ["Alpha", "beta", `${index % 10} Artist`, "周", "(苏)"][index % 5] + index;
    const language = index % 2 ? "英文" : "中文";
    const genre = index === 0 ? "c" : index === 1 ? "b:c" : index % 2 ? "Rock" : "Pop";
    const sourcePath = path.join(root, `synthetic-${index}.audio`);
    result.artists.push({ id: artistId, name, sortName: name, language, sourceRoot: root, sourcePath: path.join(root, artistId), relativePath: artistId, albumCount: 1, trackCount: 1, durationMs: 180000, sizeBytes: 1, updatedAt });
    result.albums.push({ id: albumId, artistId, title: `Album ${index}`, sortTitle: `Album ${index}`, year: "2026", coverPath: "", introPath: "", introText: "", sourceRoot: root, sourcePath: path.join(root, albumId), relativePath: albumId, trackCount: 1, durationMs: 180000, sizeBytes: 1, updatedAt });
    result.tracks.push({ id: `track-${index}`, artistId, albumId, title: `Track ${index}`, sortTitle: `Track ${index}`, displayArtist: name, albumTitle: `Album ${index}`, trackNo: 1, discNo: 1, genre, language, sourceRoot: root, sourcePath, relativePath: `synthetic-${index}.audio`, fileName: `synthetic-${index}.audio`, ext: ".audio", sizeBytes: 1, mtimeMs: 1, durationMs: 180000, codec: "synthetic", sampleRate: 44100, bitDepth: 16, channels: 2, lrcPath: "", hasLrc: 0, status: "ok", error: "", updatedAt });
  }
  return result;
}
