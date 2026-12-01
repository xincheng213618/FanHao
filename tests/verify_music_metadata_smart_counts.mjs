import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createMusicStore } from "../src/modules/music/server/store.js";
import { MUSIC_FACET_CACHE } from "../src/modules/music/server/constants.js";
import { SMART_MIXES } from "../src/modules/music/server/smart-mix.js";
import { insertMusicPhoneticSearchRow, insertMusicShortSearchRow } from "../src/modules/music/server/search.js";
import { routeMusicApi } from "../src/modules/music/server/routes.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

// Private native SQLite connections. The historical count oracle restores its
// former count paths and keeps the schema, page queries and hydration real.
const storeUrl = new URL("../src/modules/music/server/store.js", import.meta.url);
const queryUrl = new URL("../src/modules/music/server/query.js", import.meta.url);
const metadataMixes = ["newest", "hires", "lyrics", "longform"];
const countBlock = `    const countFrom = smartMixRequiresState(mix)
      ? "music_track_state s CROSS JOIN music_tracks t ON t.id = s.track_id"
      : isMetadataOnlySmartMix(mix)
        ? "music_tracks t"
        : "music_tracks t LEFT JOIN music_track_state s ON s.track_id = t.id";`;
const formerCountBlock = `    const countFrom = smartMixRequiresState(mix)
      ? "music_track_state s CROSS JOIN music_tracks t ON t.id = s.track_id"
      : "music_tracks t LEFT JOIN music_track_state s ON s.track_id = t.id";`;
const needsState = "needsState: favorite || minRating > 0 || Boolean(smartMix && !isMetadataOnlySmartMix(smartMix)),";
let querySource = fs.readFileSync(queryUrl, "utf8");
assert.equal(querySource.split(needsState).length, 2);
querySource = querySource.replace(needsState, "needsState: favorite || minRating > 0 || Boolean(smartMix),");
const oldQueryUrl = sourceUrl(resolveImports(querySource, queryUrl));
const currentStoreSource = fs.readFileSync(storeUrl, "utf8").replaceAll("\r\n", "\n");
let storeSource = currentStoreSource;
assert.equal(storeSource.split(countBlock).length, 2);
storeSource = storeSource.replace(countBlock, formerCountBlock);
storeSource = resolveImports(storeSource, storeUrl, { "./query.js": oldQueryUrl });
const { createMusicStore: formerFactory } = await import(sourceUrl(storeSource));
const factory = process.argv.includes("--legacy-metadata-count") ? formerFactory : createMusicStore;
assert.ok(process.argv.slice(2).every(value => value === "--legacy-metadata-count"));
const originalPrepare = DatabaseSync.prototype.prepare;
const originalNow = Date.now;
const connections = [];
const stores = [];
let clock = 1800000000000;
let measurement = null;
Date.now = () => clock;
DatabaseSync.prototype.prepare = function (sql, ...args) {
  if (!connections.includes(this)) {
    connections.push(this);
    this.function("fixture_state_probe", value => { if (measurement?.database === this) measurement.stateProbes++; return value; });
  }
  const text = sql.replace(/\s+/gu, " ").trim();
  const count = /^SELECT COUNT\(\*\) AS count FROM music_(?:tracks t|track_state s)\b/u.test(text);
  const page = /^SELECT t\.\*,/u.test(text) && /\bLIMIT \? OFFSET \?/u.test(text);
  if (measurement?.database === this) {
    if (count) {
      measurement.countQueries++;
      measurement.countSql.push(text);
      // Only the join key becomes an identity function. Keep every original
      // filter and index predicate; the independent plan records the real SQL.
      sql = sql.replace("s.track_id = t.id", "s.track_id = fixture_state_probe(t.id)");
    }
    if (page) measurement.pageSql.push(text);
  }
  return originalPrepare.call(this, sql, ...args);
};

let responseOracles = 0;
const metrics = [];
try {
  const current = open(factory, 512), previous = open(formerFactory, 512);
  const variants = [
    {}, { favorite: "1" }, { favorite: "true", minRating: "4" }, { minRating: "3" },
    { favorite: "no", minRating: "0" }, { minRating: "bad" }, { minRating: "9" },
    { artist: "artist-1" }, { album: "album-2" }, { genre: "Rock" }, { language: "中文" },
    { q: "artist" }, { q: "曲" }, { q: "测试歌曲" }, { q: "!!" },
    { lyrics: "true", quality: "lossless" },
    { favorites: "1", playedSeconds: "30", minPlayedSeconds: "10" }
  ];
  for (const id of metadataMixes) {
    for (const extra of variants) {
      compare(current, previous, "tracks", id, { limit: "7", offset: "2", ...extra });
      compare(current, previous, "detail", id, { limit: "7", offset: "2", ...extra });
    }
    for (const sort of ["album", "title", "artist", "duration", "played", "favorite", "rating", "unknown"]) {
      compare(current, previous, "tracks", id, { sort, limit: "3" });
    }
    for (const offset of ["0", "500", "1000"]) {
      compare(current, previous, "tracks", id, { limit: "1", offset });
      compare(current, previous, "detail", id, { limit: "1", offset });
    }
    const filtered = measure(current, "tracks", id, { favorite: "yes", minRating: "4" });
    assert.ok(filtered.countSql.some(sql => /LEFT JOIN music_track_state s|FROM music_track_state s CROSS JOIN/u.test(sql)), "favorite/rating counts still use the state rows");
    assert.ok(filtered.result.total > 0, "state-filtered controls must include real matching rows");
    assert.ok(filtered.result.tracks.every(track => track.favorite && track.rating >= 4));
  }
  for (const id of [...SMART_MIXES.filter(mix => !metadataMixes.includes(mix.id)).map(mix => mix.id), "unknown", ""]) {
    compare(current, previous, "tracks", id, { limit: "7", offset: "1", sort: "played" });
    compare(current, previous, "detail", id, { limit: "7", offset: "1" });
  }
  for (const key of ["playedSeconds", "minPlayedSeconds", "favorites"]) {
    for (const endpoint of ["tracks", "detail"]) {
      assert.deepEqual(call(current, endpoint, "newest", { [key]: "999999" }), call(current, endpoint, "newest", {}), `${key} retains its existing ignored-parameter behavior`);
    }
  }
  for (const sql of [
    "UPDATE music_track_state SET favorite=1,rating=5,play_count=9 WHERE track_id='track-15'",
    "UPDATE music_tracks SET status='error',has_lrc=0 WHERE id='track-15'",
    "UPDATE music_tracks SET status='ok',has_lrc=1 WHERE id='track-15'",
    "DELETE FROM music_track_state WHERE track_id='track-15'"
  ]) {
    current.database.exec(sql); previous.database.exec(sql); clock += 6000;
    for (const id of metadataMixes) {
      compare(current, previous, "tracks", id, { favorite: "1", sort: "rating" });
      compare(current, previous, "detail", id, {});
    }
  }

  const large = open(factory, 30000), largePrevious = open(formerFactory, 30000);
  for (const id of metadataMixes) for (const endpoint of ["tracks", "detail"]) {
    const currentWork = measure(large, endpoint, id, { limit: "7" });
    const previousWork = measure(largePrevious, endpoint, id, { limit: "7" });
    assert.deepEqual(currentWork.result, previousWork.result);
    assert.deepEqual(currentWork.pageSql, previousWork.pageSql, "page joins/projection/sort and state hydration must stay byte-for-byte unchanged");
    assert.equal(currentWork.countQueries, 1);
    assert.equal(previousWork.countQueries, 1);
    assert.equal(currentWork.stateProbes, 0, `${endpoint}/${id} must not probe music_track_state for its metadata-only count`);
    assert.ok(previousWork.stateProbes >= 10000, "the old count must exercise catalogue-sized state index probes");
    const countSql = currentWork.countSql[0];
    assert.doesNotMatch(countSql, /JOIN music_track_state/);
    assert.match(previousWork.countSql[0], /LEFT JOIN music_track_state/);
    const plan = originalPrepare.call(largePrevious.database, `EXPLAIN QUERY PLAN ${previousWork.countSql[0]}`).all();
    assert.ok(plan.some(row => /SEARCH s .*LEFT-JOIN/.test(row.detail)), "the uninstrumented old plan must really retain its state lookup");
    metrics.push({ endpoint, id, total: currentWork.result.total, previousStateProbes: previousWork.stateProbes, currentStateProbes: currentWork.stateProbes });
  }
  await verifyNewestRankedPage();
  console.log(JSON.stringify({ ok: true, responseOracles, catalogTracks: 30000, metrics }, null, 2));
} finally {
  measurement = null;
  try { for (const store of stores) await store.stop(); }
  finally { DatabaseSync.prototype.prepare = originalPrepare; Date.now = originalNow; }
}

function openOwner(create, dbPath) {
  const store = create({ dbPath, roots: [], scanWorker: {
    start() { assert.fail("fixture never starts a scan worker"); }, scan() { assert.fail("fixture never scans media"); }, async stop() {}
  } });
  stores.push(store); store.summary();
  return { store, database: connections.at(-1) };
}
function open(create, count, dbPath = ":memory:") {
  const { store, database } = openOwner(create, dbPath);
  database.exec("BEGIN");
  for (let i = 0; i < 2; i++) database.prepare("INSERT INTO music_artists(id,name,language,source_root,source_path,relative_path,track_count,status,updated_at) VALUES(?,?,?,'synthetic',?,'artist',?,'ok','2026')")
    .run(`artist-${i}`, `Artist ${i}`, i ? "中文" : "其他", `synthetic/artist/${i}`, Math.ceil(count / 2));
  for (let i = 0; i < 4; i++) database.prepare("INSERT INTO music_albums(id,artist_id,title,source_root,source_path,relative_path,track_count,updated_at) VALUES(?,?,?,'synthetic',?,'album',?,'2026')")
    .run(`album-${i}`, `artist-${i % 2}`, `Album ${i}`, `synthetic/album/${i}`, Math.ceil(count / 4));
  const insert = database.prepare("INSERT INTO music_tracks(id,artist_id,album_id,title,display_artist,album_title,track_no,disc_no,genre,language,source_root,source_path,relative_path,file_name,ext,duration_ms,codec,bit_depth,sample_rate,has_lrc,status,updated_at) VALUES(?,?,?,?,?,?,?,1,?,?,'synthetic',?,?,?, ?,?,?,?,?,?,?,?)");
  const state = database.prepare("INSERT INTO music_track_state(track_id,favorite,rating,position_ms,duration_ms,play_count,last_played_at,updated_at) VALUES(?,?,?,?,?,?,?,?)");
  const fullSearch = database.prepare("INSERT INTO music_search(track_id,title,artist,album,lyrics) VALUES(?,?,?,?,?)");
  const shortSearch = database.prepare("INSERT INTO music_search_short(track_id,title,artist,album,genre,file_name) VALUES(?,?,?,?,?,?)");
  const phoneticSearch = database.prepare("INSERT INTO music_search_phonetic(track_id,artist_id,album_id,title,artist,album,file_name) VALUES(?,?,?,?,?,?,?)");
  for (let i = 0; i < count; i++) {
    const id = `track-${i}`, artist = `Artist ${i % 2}`, album = `Album ${i % 4}`;
    const title = i % 17 === 0 ? "测试歌曲 !!" : `Track ${String(i).padStart(6, "0")}`;
    const ext = i % 2 ? ".flac" : ".mp3";
    const active = i % 11 !== 0;
    insert.run(id, `artist-${i % 2}`, `album-${i % 4}`, title, artist, album, i % 9, i % 3 ? "Pop" : "Rock", i % 2 ? "中文" : "其他", `synthetic/track/${i}`, `${i}${ext}`, `${i}${ext}`, ext, i % 3 ? 400000 : 12345, i % 2 ? "flac" : "mp3", i % 5 ? 16 : 24, i % 7 ? 44100 : 96000, i % 2, active ? "ok" : "missing", i % 13 ? "2026-10-13" : "");
    if (i % 3 === 0) state.run(id, i % 2, Math.floor(i / 3) % 6, i * 100, 5678, i % 5, i % 4 ? "2026-01-01" : null, "2026-02-01");
    // This active lossless track also has lyrics, a long duration and a date:
    // all four metadata mixes must exercise a nonempty favorite/rating subset.
    if (i === 17) state.run(id, 1, 5, 1700, 400000, 1, "2026-01-01", "2026-02-01");
    if (count <= 512 && active) {
      fullSearch.run(id, title, artist, album, "");
      const row = { id, artistId: `artist-${i % 2}`, albumId: `album-${i % 4}`, title, displayArtist: artist, albumTitle: album, genre: i % 3 ? "Pop" : "Rock", fileName: `${i}${ext}` };
      insertMusicShortSearchRow(shortSearch, row); insertMusicPhoneticSearchRow(phoneticSearch, row);
    }
  }
  state.run("orphan", 1, 5, 1, 1, 9, "2026-01-01", "2026-02-01");
  database.exec("COMMIT");
  MUSIC_FACET_CACHE.delete(database); clock += 6000; store.summary(); store.facets();
  return { store, database };
}
function call(target, endpoint, id, values) {
  const url = new URL("http://fixture.invalid/");
  url.search = new URLSearchParams({ ...(id ? { smart: id } : {}), ...values }).toString();
  return endpoint === "tracks" ? target.store.listTracks(url) : target.store.smartPlaylistDetail(id, url);
}
function compare(current, previous, endpoint, id, values) {
  assert.deepEqual(call(current, endpoint, id, values), call(previous, endpoint, id, values), `full response ${endpoint}/${id}/${JSON.stringify(values)}`);
  responseOracles++;
}
function measure(target, endpoint, id, values) {
  measurement = { database: target.database, stateProbes: 0, countQueries: 0, countSql: [], pageSql: [] };
  try { return { result: call(target, endpoint, id, values), ...measurement }; }
  finally { measurement = null; }
}

async function verifyNewestRankedPage() {
  const slot = /const newestPage = mix\.id === "newest" && countFrom === "music_tracks t" && !condition\.args\.length\n[\s\S]*?\n\s+: null;/u;
  assert.equal(currentStoreSource.split(slot).length, 2);
  const formerSource = currentStoreSource.replace(slot, "const newestPage = null;");
  const { createMusicStore: createFormer } = await import(sourceUrl(resolveImports(formerSource, storeUrl)));
  const temporary = createVerifiedTempDir("fanhao-music-newest-page-");
  const dbPath = path.join(temporary.tempDir, "catalogue.sqlite");
  const owners = [];
  let writer;
  function observe(owner) {
    owners.push(owner);
    const prepare = originalPrepare.bind(owner.database);
    owner.database.prepare = (sql, ...rest) => {
      const text = sql.replace(/\s+/gu, " ").trim();
      const kind = text.includes("LIMIT 1 OFFSET 4095") ? "admission"
        : text.includes("WHERE status = 'ok' LIMIT 1 OFFSET ?") ? "density"
        : text.startsWith("SELECT COUNT(*) AS count FROM music_tracks t NOT INDEXED") ? "sequentialCount"
        : text.startsWith("WITH picked AS MATERIALIZED") ? "latePage"
        : text.startsWith("SELECT COUNT(*) AS count FROM music_tracks t WHERE") && text.includes("t.updated_at") ? "originalCount"
        : text.startsWith("SELECT t.") && text.includes("ORDER BY t.updated_at DESC") ? "originalPage" : null;
      const active = owner.newestWork;
      if (active?.prepareError && kind === "originalPage") {
        const error = active.prepareError;
        active.prepareError = null;
        throw error;
      }
      const statement = prepare(sql, ...rest);
      if (!active || !kind) return statement;
      return new Proxy(statement, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key !== "all" && key !== "get") return value.bind(target);
        return (...args) => {
          active.operations.push(kind);
          if (active.failure === kind) throw new Error("optional newest page failure");
          const plan = query => prepare("EXPLAIN QUERY PLAN " + query).all(...args).map(row => row.detail);
          const planned = plan(sql);
          active.plans.set(kind, planned);
          let execute = target;
          if (active.visits && (kind === "originalPage" || kind === "latePage")) {
            owner.database.function("fixture_newest_join", key => { active.artistLookups++; return key; });
            const instrumented = sql.replace("ON a.id = t.artist_id", "ON a.id = fixture_newest_join(t.artist_id)");
            assert.deepEqual(plan(instrumented), planned, "join work counter keeps the native index and ordering plan");
            execute = prepare(instrumented);
          }
          const result = execute[key](...args);
          if (kind === "sequentialCount") active.afterCount?.();
          return result;
        };
      } });
    };
    return owner;
  }

  async function route(owner, values, options = {}) {
    const work = { operations: [], plans: new Map(), artistLookups: 0, ...options };
    const response = {};
    owner.newestWork = work;
    try {
      assert(await routeMusicApi({ method: "GET" }, response, new URL(`http://fixture/api/music/smart-playlists/newest?${new URLSearchParams(values)}`), {
        musicStore: owner.store, sendJson: (res, status, data) => Object.assign(res, { status, data })
      }));
      assert.equal(response.status, 200);
      return { response, ...work };
    } finally { owner.newestWork = null; }
  }

  try {
    const current = observe(open(createMusicStore, 12000, dbPath)), former = observe(openOwner(createFormer, dbPath));
    writer = new DatabaseSync(dbPath);
    const optimized = ["admission", "density", "sequentialCount", "latePage"];
    const original = ["originalCount", "originalPage"];
    async function same(values, operations, options = {}) {
      const before = await route(former, values, options);
      const after = await route(current, values, options);
      assert.equal(JSON.stringify(after.response), JSON.stringify(before.response), "complete prior route body bytes");
      assert.deepEqual(before.operations, original);
      assert.deepEqual(after.operations, operations);
      return { before, after };
    }
    const first = await same({ limit: "120" }, optimized, { visits: true });
    assert(first.before.artistLookups > 10000);
    assert.equal(first.after.artistLookups, 120);
    assert.deepEqual(first.after.plans.get("sequentialCount"), ["SCAN t"]);
    assert.deepEqual(first.after.plans.get("latePage").slice(0, 3), ["MATERIALIZE picked", "SCAN t", "USE TEMP B-TREE FOR ORDER BY"]);
    assert(first.after.plans.get("density").some(line => line.includes("USING COVERING INDEX idx_music_tracks_duration_sort (status=?)")));
    await same({ limit: "120", offset: "1000" }, optimized);
    await same({ limit: "60", offset: "11000" }, original);
    await same({ limit: "60", offset: "9007199254740991" }, original);
    writer.exec(`UPDATE music_tracks SET updated_at='same',album_title='tie',disc_no=1,track_no=1,title='Same'
      WHERE status='ok'; UPDATE music_tracks SET updated_at=X'7A', duration_ms=NULL WHERE id IN ('track-1','track-2');`);
    await same({ limit: "80" }, optimized);
    await same({ limit: "80", offset: "127" }, optimized);
    await same({ limit: "80", offset: "127" }, [...optimized, ...original], { failure: "latePage" });
    for (const owner of [current, former]) {
      const held = new Error("transient original newest prepare");
      owner.newestWork = { prepareError: held, operations: [], plans: new Map() };
      try { assert.throws(() => owner.store.smartPlaylistDetail("newest"), error => error === held); }
      finally { owner.newestWork = null; }
      assert.equal(owner.database.isTransaction, false);
    }

    const previous = await route(former, { limit: "20" });
    const snapshot = await route(current, { limit: "20" }, { afterCount() {
      writer.exec("UPDATE music_tracks SET status='missing' WHERE id='track-1'");
    } });
    assert.equal(snapshot.response.data.total, previous.response.data.total);
    assert.deepEqual(snapshot.response.data.tracks, previous.response.data.tracks);
    assert.deepEqual(snapshot.operations, optimized);
    assert.equal((await same({ limit: "20" }, optimized)).after.response.data.total, previous.response.data.total - 1);

    current.database.exec("BEGIN");
    try {
      await same({ limit: "20" }, original);
      assert.equal(current.database.isTransaction, true);
    } finally { current.database.exec("ROLLBACK"); }
    current.database.exec("CREATE TEMP VIEW music_track_state AS SELECT * FROM main.music_track_state");
    await same({ limit: "20" }, ["admission", ...original]);
    current.database.exec("DROP VIEW temp.music_track_state");
    writer.exec("UPDATE music_tracks SET status='missing' WHERE CAST(substr(id,7) AS INTEGER)>=5100");
    await same({ limit: "120" }, ["admission", "density", ...original]);
    writer.exec("DELETE FROM music_tracks WHERE CAST(substr(id,7) AS INTEGER)>=350");
    await same({ limit: "120" }, ["admission", ...original]);
    console.log(JSON.stringify({ check: "music-newest-smart-mix", tracks: 12000,
      beforeArtistLookups: first.before.artistLookups, afterArtistLookups: first.after.artistLookups }));
  } finally {
    await Promise.all(owners.map(owner => owner.store.stop()));
    writer?.close();
    temporary.cleanup();
  }
}

function resolveImports(source, owner, overrides = {}) {
  return source.replace(/from "(\.\/[^"]+)"/gu, (_, relative) => `from ${JSON.stringify(overrides[relative] || new URL(relative, owner).href)}`);
}
function sourceUrl(source) { return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`; }
