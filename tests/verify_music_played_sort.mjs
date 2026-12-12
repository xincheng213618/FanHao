import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { catalogFilter } from "../src/modules/music/server/query.js";
import { trackOrderSql } from "../src/modules/music/server/helpers.js";
import { playedTrackPageIds } from "../src/modules/music/server/played-track-page.js";
import { ensureSchema } from "../src/modules/music/server/schema.js";
import { publicTrack } from "../src/modules/music/server/serializers.js";
import { createMusicStore } from "../src/modules/music/server/store.js";

const trackColumns = `t.*, a.name AS artist_name, al.title AS album_name, al.cover_path,
  s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms, s.play_count, s.last_played_at`;
const joins = `LEFT JOIN music_artists a ON a.id = t.artist_id
  LEFT JOIN music_albums al ON al.id = t.album_id LEFT JOIN music_track_state s ON s.track_id = t.id`;
const realArgument = process.argv.indexOf("--real-db");
if (realArgument >= 0) {
  assert(process.argv[realArgument + 1], "--real-db requires a database path");
  const db = new DatabaseSync(path.resolve(process.argv[realArgument + 1]), { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 250; BEGIN");
    const params = new URLSearchParams("sort=played&limit=80");
    const filter = catalogFilter(params);
    const baseline = timed(() => legacyRows(db, filter, 80, 0));
    const optimized = timed(() => optimizedRows(db, filter, 80, 0));
    assert.deepEqual(optimized.result, baseline.result, "real snapshot must retain row values and ordered IDs");
    console.log(JSON.stringify({ ok: true, mode: "real-read-only-snapshot", baselineMs: baseline.ms, optimizedMs: optimized.ms, rows: optimized.result.length }));
  } finally {
    db.close();
  }
} else {
  await verifyFixture();
}

async function verifyFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-music-played-"));
  const dbPath = path.join(root, "catalog.sqlite");
  const db = new DatabaseSync(dbPath);
  let store = null;
  try {
    ensureSchema(db);
    db.exec("BEGIN");
    const insert = db.prepare(`INSERT INTO music_tracks
      (id, artist_id, album_id, title, album_title, display_artist, disc_no, track_no, genre, language,
       source_root, source_path, relative_path, file_name, ext, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'fixture', ?, ?, ?, '.mp3', ?, '2026-10-11')`);
    const state = db.prepare(`INSERT INTO music_track_state
      (track_id, favorite, rating, last_played_at, updated_at) VALUES (?, ?, ?, ?, '2026-10-11')`);
    for (let index = 0; index < 30000; index += 1) {
      const id = `track-${String(index).padStart(5, "0")}`;
      insert.run(id, `artist-${index % 3}`, `album-${Math.floor(index / 100)}`, id,
        `Album ${String(Math.floor(index / 100)).padStart(3, "0")}`, `Artist ${index % 3}`,
        index % 100, index % 2 ? "rock" : "pop", index % 2 ? "英文" : "中文",
        `${id}.mp3`, `${id}.mp3`, `${id}.mp3`, index === 50 ? "missing" : "ok");
      if (index < 120) {
        const timestamp = index < 100 ? `2026-10-${String(index % 10 + 1).padStart(2, "0")}` : index < 110 ? "" : null;
        state.run(id, index % 2, index % 6, timestamp);
      }
    }
    state.run("orphan-state", 1, 5, "2099-01-01");
    db.exec("COMMIT");
    store = createMusicStore({ dbPath, roots: [] });
    const cases = [
      "limit=80", "limit=20&offset=80", "limit=80&offset=90", "limit=5&offset=100",
      "limit=80&offset=110", "limit=80&offset=29995", "limit=80&offset=40000",
      "limit=10&favorite=1", "limit=10&minRating=4", "limit=10&language=中文",
      "limit=10&artist=artist-1", "limit=10&album=album-0", "limit=10&genre=rock"
    ];
    for (const value of cases) {
      const params = new URLSearchParams(`sort=played&${value}`);
      const filter = catalogFilter(params);
      const limit = Number(params.get("limit"));
      const offset = Number(params.get("offset") || 0);
      const expected = legacyRows(db, filter, limit, offset);
      assert.deepEqual(optimizedRows(db, filter, limit, offset), expected, `SQL equivalence: ${value}`);
      const result = store.listTracks({ searchParams: params });
      assert.deepEqual(result.tracks, expected.map(publicTrack), `store fields and ordering: ${value}`);
      const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM music_tracks t LEFT JOIN music_track_state s ON s.track_id = t.id WHERE ${filter.trackWhere}`).get(...filter.trackArgs).count);
      assert.equal(result.total, total, `total: ${value}`);
      assert.equal(result.hasMore, offset + expected.length < total, `pagination: ${value}`);
    }
    assert.equal(playedTrackPageIds(db, catalogFilter(new URLSearchParams("q=track")), 5, 0), null, "search retains its existing query path");
    assert.equal(playedTrackPageIds(db, catalogFilter(new URLSearchParams("smart=recent")), 5, 0), null, "smart playlists retain their existing order");
    const filter = catalogFilter(new URLSearchParams());
    const beforeWrite = legacyRows(db, filter, 80, 0).map(publicTrack);
    const originalPrepare = DatabaseSync.prototype.prepare;
    let concurrentWrite = false;
    try {
      DatabaseSync.prototype.prepare = function (sql) {
        const statement = originalPrepare.call(this, sql);
        if (this === db || !sql.includes("FROM music_track_state s INDEXED BY") || concurrentWrite) return statement;
        return { all: (...args) => {
          const rows = statement.all(...args);
          concurrentWrite = true;
          db.prepare("UPDATE music_track_state SET last_played_at = '2099-01-01' WHERE track_id = 'track-00000'").run();
          return rows;
        } };
      };
      const currentPage = store.listTracks({ searchParams: new URLSearchParams("sort=played&limit=80") });
      assert(concurrentWrite, "the concurrency fixture must publish between ID selection and hydration");
      assert.deepEqual(currentPage.tracks, beforeWrite, "concurrent progress writes must not split the page snapshot");
    } finally {
      DatabaseSync.prototype.prepare = originalPrepare;
    }
    const baseline = timed(() => legacyRows(db, filter, 80, 0));
    const optimized = timed(() => optimizedRows(db, filter, 80, 0));
    assert.deepEqual(optimized.result, baseline.result);
    const plan = [];
    playedTrackPageIds({ prepare(sql) { plan.push(...db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(80, 0).map((row) => row.detail)); return db.prepare(sql); } }, filter, 80, 0);
    assert(plan.some((detail) => detail.includes("idx_music_track_state_played")), "recent pages must start from the playback-time index");
    assert(plan.some((detail) => detail.includes("SEARCH t")), "recent pages must look up catalogue rows by ID");
    console.log(JSON.stringify({ ok: true, cases: cases.length, tracks: 30000, baselineMs: baseline.ms, optimizedMs: optimized.ms, plan }));
    verifyPlayedTies(db, store);
    await verifyStatePublications(db, dbPath, store);
    verifySparseStatePages(db, store);
    verifySparseFirstPage(db, store);
  } finally {
    await store?.stop();
    db.close();
    // Only remove these named fixture files. Refuse to recurse into anything
    // another process may have placed in the directory.
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${dbPath}${suffix}`;
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(root);
  }
}

function verifyPlayedTies(db, store) {
  // Saving favorites can create a non-null empty play time for multiple
  // recordings of the same track. Their order must survive the page where
  // the time index runs out and a catalogue scan supplies the remaining rows.
  db.exec(`DELETE FROM music_track_state;
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<14)
    INSERT INTO music_tracks(id,artist_id,album_id,title,display_artist,album_title,track_no,genre,language,
      source_root,source_path,relative_path,file_name,ext,status,updated_at,duration_ms)
    SELECT 'tie-'||i, 'tie-artist','tie-album','Song '||i,'Test',
      CASE WHEN i%2=0 THEN 'Recording' ELSE 'recording' END,1,'Rock','其他',
      'fixture','tie-'||i,'take-'||i,'Take-'||i||'.mp3','.mp3','ok','2026',10000-i FROM n;
    INSERT INTO music_track_state(track_id,favorite,rating,last_played_at,updated_at)
      SELECT id,1,3,'','2026' FROM music_tracks WHERE artist_id='tie-artist'
      ORDER BY rowid LIMIT 7;`);
  let checked = 0;
  for (const timestamp of ["", "2026-10-01"]) {
    db.prepare("UPDATE music_track_state SET last_played_at = ?").run(timestamp);
    for (const extra of ["", "language=其他", "artist=tie-artist", "album=tie-album", "favorite=1", "minRating=1"]) {
      const params = new URLSearchParams("sort=played&" + extra);
      const filter = catalogFilter(params);
      const reference = legacyRows(db, filter, 10, 0).map(publicTrack);
      for (const size of [1, 5]) {
        params.set("limit", String(size));
        const pages = [];
        for (let offset = 0; offset < reference.length; offset += size) {
          params.set("offset", String(offset));
          pages.push(...store.listTracks({ searchParams: params }).tracks);
        }
        assert.deepEqual(pages.map(row => row.id), reference.map(row => row.id), `played ties at size ${size}: ${extra}`);
        assert.deepEqual(pages, reference);
        checked++;
      }
    }
  }
  db.exec("DELETE FROM music_track_state; DELETE FROM music_tracks WHERE artist_id='tie-artist'");
  console.log(JSON.stringify({ check: "played-ties-between-pages", checked }));
}

function verifySmartVersions(db, reader, writer) {
  const link = (id, extra = "") => ({ searchParams: new URLSearchParams("limit=2&smart=" + id + extra) });
  const read = id => reader.smartPlaylistDetail(id, link(id));
  const versions = id => {
    const direct = read(id);
    assert.ok(direct.catalogueRevision);
    for (const order of ["", "&sort=played", "&sort=rating"]) {
      const tracks = reader.listTracks(link(id, order));
      assert.equal(tracks.catalogueRevision, direct.catalogueRevision, id + " version must use the actual smart order");
      assert.equal(tracks.total, direct.total);
    }
    return direct.catalogueRevision;
  };
  const check = (mixes, write) => {
    const before = mixes.map(versions);
    const fixed = versions("newest");
    write();
    for (const [index, id] of mixes.entries()) assert.notEqual(versions(id), before[index], id + " cannot append a displaced page");
    assert.equal(versions("newest"), fixed, "metadata-only mixes keep the scan version");
  };
  db.exec(`DELETE FROM music_track_state;
    INSERT INTO music_track_state(track_id, favorite, rating, play_count, last_played_at, updated_at) VALUES
      ('track-00001', 1, 4, 1, '2000', '2001'), ('track-00002', 1, 4, 1, '2000', '2002'),
      ('track-00003', 0, 0, 1, '2000', '1999')`);
  assert.equal(read("rediscover").tracks[0].id, "track-00002");
  check(["rediscover"], () => writer.saveProgress("track-00003", { positionMs: 1200 }));
  assert.equal(read("rediscover").tracks[0].id, "track-00003", "rediscover ties span favorite and rating groups");
  check(["favorites", "toprated"], () => writer.saveProgress("track-00001", { positionMs: 1500 }));
  check(["recent", "topplayed", "unplayed"], () => writer.saveProgress("track-00004", { played: true, positionMs: 1000 }));
  check(["unrated"], () => writer.setRating("track-00004", { rating: 2 }));
  check(["rediscover", "recent", "topplayed"], () => writer.clearHistory());
  console.log("PASS smart playlist page versions across seven state-based mixes and the metadata-only control");
}

async function verifyStatePublications(db, dbPath, reader) {
  const writer = createMusicStore({ dbPath, roots: [] });
  const page = (query, limit = 1, offset = 0) => reader.listTracks({
    searchParams: new URLSearchParams(query + "&limit=" + limit + "&offset=" + offset)
  });
  const revision = query => page(query).catalogueRevision;
  const staticPages = () => [revision("sort=album"), revision("sort=artist"),
    reader.listArtists().catalogueRevision, reader.listAlbums().catalogueRevision];
  const statePages = () => ["sort=rating", "sort=favorite", "sort=played", "favorite=1", "minRating=4"].map(revision);
  try {
    const stable = staticPages();
    const first = page("sort=rating", 120);
    const promoted = page("sort=rating", 1, 120).tracks[0].id;
    const played = revision("sort=played");
    const rated = revision("minRating=4");
    writer.setRating(promoted, { rating: 5 });
    const tail = page("sort=rating", 1, 120);
    assert.equal(tail.tracks[0].id, first.tracks.at(-1).id, "blind append would repeat the old last row");
    assert.notEqual(tail.catalogueRevision, first.catalogueRevision, "the client must reload the displaced prefix");
    assert.equal(page("sort=rating").tracks[0].id, promoted);
    assert.notEqual(revision("minRating=4"), rated);
    assert.notEqual(revision("sort=played"), played, "a newly created empty history sorts before absent state");

    const settled = statePages();
    for (let positionMs = 1000; positionMs <= 12000; positionMs += 1000) writer.saveProgress(promoted, { positionMs });
    assert.deepEqual(statePages(), settled, "position ticks without movement keep all page versions");
    writer.invalidate();
    writer.saveProgress(promoted, { played: true, positionMs: 15000 });
    const afterPlay = revision("sort=played");
    assert.notEqual(afterPlay, settled[2]);
    assert.equal(reader.listHistory().tracks[0].id, promoted);
    writer.clearHistory();
    assert.notEqual(revision("sort=played"), afterPlay);
    assert.equal(reader.listHistory().tracks.length, 0);

    const other = "track-00190";
    writer.toggleFavorite(promoted, { favorite: true });
    writer.toggleFavorite(other, { favorite: true });
    db.prepare("UPDATE music_track_state SET updated_at = CASE WHEN track_id = ? THEN '2000' ELSE '2001' END").run(promoted);
    const order = page("sort=favorite");
    const selected = page("favorite=1");
    assert.equal(order.tracks[0].id, other);
    writer.saveProgress(promoted, { positionMs: 16000 });
    const moved = page("sort=favorite");
    assert.equal(moved.tracks[0].id, promoted);
    assert.notEqual(moved.catalogueRevision, order.catalogueRevision, "updated_at breaks equal priorities");
    assert.equal(revision("favorite=1"), selected.catalogueRevision, "progress does not change membership");
    writer.toggleFavorite(selected.tracks[0].id, { favorite: false });
    const empty = page("favorite=1", 1, 1);
    assert.equal(empty.tracks.length, 0);
    assert.notEqual(empty.catalogueRevision, selected.catalogueRevision, "losing a row can also produce an empty tail");
    assert.notEqual(page("favorite=1").tracks[0].id, selected.tracks[0].id);
    assert.deepEqual(staticPages(), stable, "ordinary album and artist browsing depends only on scan publication");
    console.log(JSON.stringify({ check: "state-publication-between-pages", repeatedProgress: 12 }));
    verifySmartVersions(db, reader, writer);
  } finally {
    await writer.stop();
    db.exec("DELETE FROM music_track_state");
  }
}

function verifySparseStatePages(db, store) {
  db.exec(`UPDATE music_tracks SET title = CASE WHEN rowid % 2 THEN 'Take' ELSE 'take' END,
      duration_ms = (rowid % 4) * 100 WHERE rowid <= 32;
    UPDATE music_tracks SET rowid = -9223372036854775808 WHERE id = 'track-00010';
    INSERT INTO music_track_state(track_id,favorite,rating,last_played_at,updated_at)
      SELECT id,rowid % 2,rowid % 6,'','same' FROM music_tracks WHERE rowid BETWEEN 1 AND 20;
    INSERT INTO music_track_state(track_id,favorite,rating,updated_at) VALUES
      ('missing',1,5,'2099'), ('track-00050',1,5,'2099'), ('track-00022',NULL,-1,'same'),
      ('track-29801',1,5,'2026'), ('track-29802',-1,NULL,'2026'), ('track-29803',0,0,'');`);
  const prepare = DatabaseSync.prototype.prepare;
  let original = false, fullReads = 0, visits = 0, rankReads = 0, checks = 0, afterRank, reader;
  DatabaseSync.prototype.prepare = function (sql) {
    if (this === db) return prepare.call(this, sql);
    reader = this;
    if (original && sql.startsWith("EXPLAIN QUERY PLAN") && sql.includes("LEFT JOIN music_artists")) {
      throw new Error("use original catalogue query");
    }
    const rank = sql.startsWith("WITH by_title AS MATERIALIZED");
    const full = sql.trimStart().startsWith("SELECT t.id,") && sql.includes("LEFT JOIN music_artists") && sql.includes("LIMIT ? OFFSET ?");
    if (rank) {
      this.function("visit_candidate", () => { visits++; return 1; });
      sql = sql.replace("WHERE t.status = 'ok'\n    ORDER BY", "WHERE t.status = 'ok' AND visit_candidate()\n    ORDER BY");
    }
    const statement = prepare.call(this, sql);
    if (rank || full) {
      const all = statement.all.bind(statement);
      statement.all = (...args) => {
        const rows = all(...args);
        if (full) fullReads++;
        if (rank) {
          rankReads++;
          const callback = afterRank;
          afterRank = null;
          callback?.();
        }
        return rows;
      };
    }
    return statement;
  };
  const list = query => store.listTracks({ searchParams: new URLSearchParams(query) });
  function compare(query, fast = true) {
    original = true;
    const expected = list(query);
    original = false;
    visits = fullReads = rankReads = 0;
    const actual = list(query);
    assert.deepEqual(actual, expected, query);
    assert.equal(fullReads, fast ? 0 : 1, `catalogue reads: ${query}`);
    if (!query.startsWith("sort=played")) {
      assert.equal(rankReads, fast ? 1 : 0, query);
      if (fast) assert(0 < visits && visits <= actual.offset + actual.limit + 2 * 26 + 64, `bounded visits: ${query}, ${visits}`);
    }
    checks++;
    return actual;
  }
  try {
    const work = [];
    for (const sort of ["favorite", "rating"]) {
      for (const page of ["limit=3", "limit=80", "limit=80&offset=80", "limit=300&offset=724"]) {
        const result = compare(`sort=${sort}&${page}`);
        work.push([sort, result.offset, result.limit, visits]);
      }
      compare(`sort=${sort}&artist=artist-1&limit=10`, false);
      compare(`sort=${sort}&limit=300&offset=725`, false);
    }
    compare("sort=played&offset=80&limit=80");
    compare("sort=played&offset=512&limit=1", false);
    const query = "sort=rating&limit=3";
    const prior = compare(query);
    afterRank = () => db.exec("UPDATE music_track_state SET rating=0 WHERE track_id='track-29801'");
    assert.deepEqual(list(query), prior, "rank and hydration use the same snapshot");
    assert(!afterRank);
    assert.notDeepEqual(compare(query).tracks, prior.tracks, "the next request observes the commit");
    afterRank = () => { throw new Error("rank read failure"); };
    assert.throws(() => list(query), /rank read failure/);
    db.exec("UPDATE music_tracks SET title='Same' WHERE rowid BETWEEN 1 AND 180");
    compare(query, false);
    db.exec("UPDATE music_tracks SET title=id WHERE rowid BETWEEN 1 AND 180");
    // Re-creating the index would change SQLite's traversal order for later tests.
    reader.exec("BEGIN");
    try {
      reader.exec("DROP INDEX idx_music_tracks_title_sort");
      compare(query, false);
    } finally { reader.exec("ROLLBACK"); }
    db.exec(`INSERT OR IGNORE INTO music_track_state(track_id,favorite,rating,updated_at)
      SELECT id,1,3,'now' FROM music_tracks WHERE rowid BETWEEN 1 AND 1026`);
    compare(query, false);
    console.log(JSON.stringify({ check: "sparse-state-pages", checks, tracks: 30000, work }));
  } finally {
    DatabaseSync.prototype.prepare = prepare;
  }
}

function verifySparseFirstPage(writer, store) {
  writer.exec(`
    DELETE FROM music_track_state;
    UPDATE music_tracks SET
      album_title = CASE WHEN id = 'track-00002' THEN 'album 000' ELSE 'Album 000' END,
      track_no = 1, title = CASE WHEN id = 'track-00002' THEN 'tie' ELSE 'Tie' END,
      duration_ms = CASE WHEN id = 'track-00001' THEN 100 ELSE 300 END
    WHERE id IN ('track-00001', 'track-00002', 'track-00003', 'track-00004');
  `);
  writer.prepare("UPDATE music_tracks SET rowid = ? WHERE id = 'track-00003'").run(9223372036854774000n);
  const params = new URLSearchParams("sort=played&limit=80");
  const filter = catalogFilter(params);
  const limit = Number(params.get("limit"));
  const originalPrepare = DatabaseSync.prototype.prepare;
  let work;
  let afterRank;
  DatabaseSync.prototype.prepare = function(sql) {
    const isFullPage = !sql.startsWith("EXPLAIN") && sql.includes("ORDER BY s.last_played_at IS NULL");
    const legacy = this === writer && isFullPage;
    const fullRead = this !== writer && isFullPage;
    const tail = !sql.startsWith("EXPLAIN") && sql.includes("SELECT t._rowid_ FROM music_tracks t INDEXED BY idx_music_tracks_album_sort");
    const boundary = sql.startsWith("WITH needed AS MATERIALIZED");
    if (work && (legacy || tail)) {
      this.function("fixture_played_visit", (_trackId) => { work[legacy ? "legacyVisits" : "tailVisits"]++; return 1; });
      sql = sql.replace("t.status = 'ok'", "t.status = 'ok' AND fixture_played_visit(t.id)");
    }
    if (work && boundary) {
      this.function("fixture_album_boundary_visit", (_albumTitle) => { work.boundaryVisits++; return 1; });
      sql = sql.replaceAll("t.status = 'ok'", "t.status = 'ok' AND fixture_album_boundary_visit(t.album_title)");
    }
    const statement = originalPrepare.call(this, sql);
    const stateRank = this !== writer && !sql.startsWith("EXPLAIN") && sql.includes("SELECT t._rowid_ FROM music_track_state s");
    if (!stateRank && !fullRead) return statement;
    return new Proxy(statement, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== "function") return value;
        return (...args) => {
          const result = value.apply(target, args);
          if (key === "all") {
            if (work && fullRead) work.fullReads++;
            if (stateRank && afterRank) { const write = afterRank; afterRank = null; write(); }
          }
          return result;
        };
      }
    });
  };
  const measuredPage = () => {
    work = { legacyVisits: 0, tailVisits: 0, boundaryVisits: 0, fullReads: 0 };
    try {
      const expected = legacyRows(writer, filter, limit, 0).map(publicTrack);
      const actual = store.listTracks({ searchParams: params });
      assert.deepEqual(actual.tracks, expected, "the unfiltered first page preserves legacy rows and ties");
      return { tracks: actual.tracks, ...work };
    } finally { work = null; }
  };
  const visits = [];
  try {
    const empty = measuredPage();
    assert(empty.tracks.some(track => track.id === "track-00003"), "64-bit track rowids must hydrate without rounding");
    assert.equal(empty.fullReads, 0);
    visits.push([empty.legacyVisits, empty.tailVisits]);
    writer.exec(`INSERT INTO music_track_state (track_id, last_played_at, updated_at)
      VALUES ('track-00001','2026-10-01','2026'), ('track-00002','2026-10-01','2026'),
        ('track-00004','','2026'), ('track-00005',NULL,'2026'), ('missing','2099','2026')`);
    const sparse = measuredPage();
    assert.deepEqual(sparse.tracks.slice(0, 3).map(track => track.id), ["track-00002", "track-00001", "track-00004"],
      "played ties follow the legacy index and an empty timestamp still belongs to the played prefix");
    visits.push([sparse.legacyVisits, sparse.tailVisits]);
    assert.equal(sparse.fullReads, 0);
    assert(visits.every(([before, after]) => before > 20000 && after > 0 && after < 300), "normal album prefixes must bound the first-page candidate reads");
    assert([empty, sparse].every(page => page.boundaryVisits > 0 && page.boundaryVisits <= 593));

    afterRank = () => writer.prepare("UPDATE music_track_state SET last_played_at='2099-01-01' WHERE track_id='track-00005'").run();
    const earlier = store.listTracks({ searchParams: params });
    assert.equal(afterRank, null, "the external commit crosses the two rank reads in the actual store");
    assert.deepEqual(earlier.tracks, sparse.tracks, "the two halves of the page and hydration share one snapshot");
    assert.equal(measuredPage().tracks[0].id, "track-00005", "a later request sees the new play timestamp");

    const giantAlbums = [];
    for (const album of [
      "CASE WHEN id = 'track-00001' THEN 'AAA' WHEN track_no % 2 = 0 THEN 'Huge Album' ELSE 'huge album' END",
      "NULL"
    ]) {
      writer.exec(`UPDATE music_tracks SET album_title = ${album}`);
      const page = measuredPage();
      assert.equal(page.fullReads, 1, "an incomplete album group at the bound uses the original scan");
      assert.equal(page.tailVisits, 0, "the expensive album-index scan must never start");
      assert(page.boundaryVisits > 0 && page.boundaryVisits <= 593, "the covering boundary comparison is bounded");
      giantAlbums.push(page.boundaryVisits);
    }
    writer.exec("DROP INDEX idx_music_tracks_duration_sort");
    assert.equal(measuredPage().tailVisits, 0, "an alternate legacy traversal keeps the full query");
    console.log(JSON.stringify({ check: "sparse-played-first-page", tracks: 30000, nativeVisits: visits,
      coveringBoundaryVisits: [empty.boundaryVisits, sparse.boundaryVisits], giantAlbumBoundaryVisits: giantAlbums }));
  } finally {
    afterRank = work = null;
    DatabaseSync.prototype.prepare = originalPrepare;
  }
}

function legacyRows(db, filter, limit, offset) {
  return db.prepare(`SELECT ${trackColumns} FROM music_tracks t ${joins}
    WHERE ${filter.trackWhere} ORDER BY ${trackOrderSql("played")} LIMIT ? OFFSET ?`)
    .all(...filter.trackArgs, limit, offset);
}

function optimizedRows(db, filter, limit, offset) {
  const ids = playedTrackPageIds(db, filter, limit, offset);
  if (!ids) return legacyRows(db, filter, limit, offset);
  const rows = db.prepare(`SELECT ${trackColumns} FROM music_tracks t ${joins}
    WHERE t.id IN (${ids.map(() => "?").join(", ")})`).all(...ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id));
}

function timed(run) {
  const start = performance.now();
  const result = run();
  return { result, ms: Number((performance.now() - start).toFixed(2)) };
}
