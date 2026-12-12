import { trackOrderSql } from "./helpers.js";

// Columns consumed by publicTrack's list DTO. Detail and file access queries
// continue to own their full source/file metadata.
export const TRACK_LIST_COLUMNS = "t.id,t.artist_id,t.album_id,t.title,t.display_artist,t.album_title,t.track_no,t.disc_no,t.genre,t.language,t.duration_ms,t.codec,t.sample_rate,t.bit_depth,t.channels,t.has_lrc,t.file_name,t.size_bytes";
const listColumns = TRACK_LIST_COLUMNS.split(",");

export function trackPageRevision(database, scanRevision, total, mix, sort, filter) {
  // A smart playlist determines its own order even when a client sends sort.
  let key = mix?.pageState;
  if (!mix && sort === "played") key = "tracks_played";
  if (!mix && (sort === "rating" || sort === "favorite")) key = "tracks_priority";
  if (!key && (filter?.favorite || filter?.minRating)) key = "tracks_filtered";
  const state = key && database.prepare("SELECT value FROM main.music_meta WHERE key = ?").get(key)?.value;
  const revision = state ? `${scanRevision}:${state}` : scanRevision;
  // The cutoff moves even without a write. Compare membership counts, not
  // the clock value, so a multi-page read can still finish.
  return mix?.id === "rediscover" ? `${revision}:${total}` : revision;
}

export function prepareTrackList(db, sql) {
  // The former query remains the authority for prepare errors and the actual
  // schema. Inspect statement metadata without executing it or reading rows.
  // This also retains old optional fields and a legacy track-owned cover stamp.
  const complete = db.prepare(sql.replace(TRACK_LIST_COLUMNS, "t.*"));
  const columns = new Set();
  for (const column of complete.columns()) if (column.table?.toLowerCase() === "music_tracks") columns.add(column.column);
  const selected = [];
  for (const column of listColumns) if (columns.has(column.slice(2))) selected.push(column);
  if (columns.has("cover_updated_at")) selected.push("t.cover_updated_at");
  return db.prepare(sql.replace(TRACK_LIST_COLUMNS, selected.join(",")));
}

const NEWEST_MIX_MIN_TRACKS = 4096;
const NEWEST_MIX_MAX_PREFIX = 2048;
const DURATION_RANK_INDEX = "idx_music_tracks_duration_sort";
const NEWEST_JOIN_TABLES = "'music_tracks','music_artists','music_albums','music_track_state'";

export function readDenseNewestMixPage(db, where, order, limit, offset, preparePage, hasUniqueJoins) {
  // The smart page owner pins one snapshot for the revision, count and rows.
  if (db.isTransaction !== true || offset + limit > NEWEST_MIX_MAX_PREFIX) return null;
  let original;
  let preparingOriginal = false;
  try {
    // This first admission probe reads a bounded raw index prefix even with
    // an older index definition. Later predicates use the verified keys only.
    if (!db.prepare(`SELECT 1 FROM main.music_tracks INDEXED BY ${DURATION_RANK_INDEX}
      LIMIT 1 OFFSET ${NEWEST_MIX_MIN_TRACKS - 1}`).get()) return null;
    if (!hasUniqueJoins(db) || !hasCanonicalNewestTrackOrder(db)) return null;
    const population = db.prepare("SELECT COUNT(*) AS population FROM main.music_tracks").get()?.population;
    if (!db.prepare(`SELECT 1 FROM main.music_tracks INDEXED BY ${DURATION_RANK_INDEX}
      WHERE status = 'ok' LIMIT 1 OFFSET ?`).get(Math.max(NEWEST_MIX_MIN_TRACKS, Math.ceil(population / 2)) - 1)) return null;

    preparingOriginal = true;
    original = preparePage();
    preparingOriginal = false;
    const rankOrder = newestMixRankOrder(db, original.sourceSQL, order, limit, offset);
    if (!rankOrder) return { original };
    const [projectionAndJoins, remainder, ...extra] = original.sourceSQL.split(where);
    if (!remainder || extra.length || !projectionAndJoins.includes("FROM music_tracks t")) return { original };
    const hydration = projectionAndJoins.replace("FROM music_tracks t",
      "FROM picked CROSS JOIN music_tracks t ON t._rowid_ = picked.track_rowid");
    const total = db.prepare(`SELECT COUNT(*) AS count FROM music_tracks t NOT INDEXED ${where}`).get()?.count || 0;
    const rows = db.prepare(`
      WITH picked AS MATERIALIZED (
        SELECT t._rowid_ AS track_rowid FROM music_tracks t NOT INDEXED
        ${where} ORDER BY ${rankOrder} LIMIT ? OFFSET ?
      ) ${hydration} ORDER BY ${rankOrder}
    `).all(limit, offset);
    return { total, rows };
  } catch (error) {
    if (preparingOriginal) throw error;
    return original ? { original } : null;
  }
}

function hasCanonicalNewestTrackOrder(db) {
  return db.prepare(`SELECT COUNT(*) = 4 AND COUNT(*) FILTER (WHERE schema = 'main' AND type = 'table' AND wr = 0
      AND NOT EXISTS (SELECT 1 FROM pragma_table_xinfo(tables.name, 'main') WHERE hidden <> 0
        OR (tables.name = 'music_tracks' AND name = '_rowid_' COLLATE NOCASE))) = 4
    AND NOT EXISTS (SELECT 1 FROM pragma_function_list() WHERE name = 'coalesce' AND builtin = 0)
    AND (SELECT sql FROM main.sqlite_schema WHERE type = 'index' AND name = '${DURATION_RANK_INDEX}') =
      'CREATE INDEX idx_music_tracks_duration_sort ON music_tracks(status, duration_ms DESC, title COLLATE NOCASE ASC, id COLLATE BINARY ASC)'
    AND EXISTS (SELECT 1 FROM pragma_index_xinfo('${DURATION_RANK_INDEX}', 'main')
      WHERE seqno = 0 AND coll = 'BINARY')
    AND EXISTS (SELECT 1 FROM pragma_index_xinfo('${DURATION_RANK_INDEX}', 'main')
      WHERE seqno = 1 AND coll = 'BINARY') AS eligible
    FROM pragma_table_list() tables WHERE name COLLATE NOCASE IN (${NEWEST_JOIN_TABLES})`).get()?.eligible === 1;
}

function newestMixRankOrder(db, sql, order, limit, offset) {
  if (!sql) return "";
  const [scan, ...tail] = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(limit, offset).map(row => row.detail);
  if (tail.length !== 4 || tail[0] !== "SEARCH a USING INDEX sqlite_autoindex_music_artists_1 (id=?) LEFT-JOIN"
    || tail[1] !== "SEARCH al USING INDEX sqlite_autoindex_music_albums_1 (id=?) LEFT-JOIN"
    || tail[2] !== "SEARCH s USING INDEX sqlite_autoindex_music_track_state_1 (track_id=?) LEFT-JOIN"
    || tail[3] !== "USE TEMP B-TREE FOR ORDER BY") return "";
  // The former sort leaves ties in native scan order. Either table rowid
  // order or the fixed-status duration index supplies those extra keys.
  if (scan === "SCAN t") return `${order}, t._rowid_ ASC`;
  if (scan === `SEARCH t USING INDEX ${DURATION_RANK_INDEX} (status=?)` && order.includes("t.title COLLATE NOCASE ASC")) {
    return `${order}, t.duration_ms COLLATE BINARY DESC, t.id COLLATE BINARY ASC, t._rowid_ ASC`;
  }
  return "";
}

const FAVORITE_QUEUE_PREDICATE = "t.status = 'ok' AND COALESCE(s.favorite, 0) = 1";
const ALBUM_QUEUE_ORDER = trackOrderSql("album");
const MAX_SPARSE_FAVORITES = 1024;

export function readSparseFavoriteAlbumRows(db, filter, order, sql, args, prepare = (database, text) => database.prepare(text)) {
  if (filter.trackWhere !== FAVORITE_QUEUE_PREDICATE || order !== ALBUM_QUEUE_ORDER) return null;
  const ownsSnapshot = !db.isTransaction;
  if (ownsSnapshot) {
    try { db.exec("SAVEPOINT music_sparse_favorite_album"); }
    catch { return null; }
  }
  let readFailed = false;
  try {
    const statement = prepareSparseFavoriteAlbumRows(db, sql, args, prepare);
    return statement?.all(...args) ?? null;
  } catch (error) {
    readFailed = true;
    throw error;
  } finally {
    if (ownsSnapshot) {
      try { db.exec("RELEASE music_sparse_favorite_album"); }
      catch (error) { if (!readFailed) throw error; }
    }
  }
}

function prepareSparseFavoriteAlbumRows(db, sql, args, prepare) {
  try {
    const declarations = db.prepare(`SELECT name, sql FROM main.sqlite_schema
      WHERE name IN ('music_tracks','music_track_state','music_artists','music_albums',
        'idx_music_track_state_favorite','idx_music_tracks_album_sort')
        AND NOT EXISTS(SELECT 1 FROM temp.sqlite_schema WHERE name COLLATE NOCASE IN
          ('music_tracks','music_track_state','music_artists','music_albums'))`).all();
    const byName = new Map(declarations.map(row => [row.name, row.sql]));
    for (const table of ["music_tracks", "music_artists", "music_albums"]) {
      if (!new RegExp(`^CREATE\\s+TABLE\\s+${table}\\s*\\(\\s*id\\s+TEXT\\s+PRIMARY\\s+KEY\\s*,`, "iu").test(byName.get(table) || "")) return null;
    }
    if (!/^CREATE\s+TABLE\s+music_track_state\s*\(\s*track_id\s+TEXT\s+PRIMARY\s+KEY\s*,\s*favorite\s+INTEGER\s+DEFAULT\s+0\s*,/iu.test(byName.get("music_track_state") || "")) return null;
    if (byName.get("idx_music_track_state_favorite") !== "CREATE INDEX idx_music_track_state_favorite ON music_track_state(favorite, updated_at)"
      || byName.get("idx_music_tracks_album_sort") !== "CREATE INDEX idx_music_tracks_album_sort ON music_tracks(status, album_title COLLATE NOCASE, disc_no, track_no, title COLLATE NOCASE)") return null;
    const sample = db.prepare(`SELECT COUNT(*) AS count FROM (
      SELECT 1 FROM music_track_state INDEXED BY idx_music_track_state_favorite WHERE favorite = 1
      LIMIT ${MAX_SPARSE_FAVORITES + 1}
    )`).get();
    if (!Number.isInteger(sample?.count) || sample.count > MAX_SPARSE_FAVORITES) return null;
    if (!db.prepare(`SELECT 1 FROM pragma_table_list('music_tracks') WHERE schema = 'main' AND type = 'table' AND wr = 0
      AND NOT EXISTS(SELECT 1 FROM pragma_table_xinfo('music_tracks', 'main') WHERE name = '_rowid_' COLLATE NOCASE)
      AND (SELECT COUNT(*) FROM pragma_table_xinfo('music_tracks', 'main')
        WHERE name IN ('artist_id','album_id') AND type = 'TEXT' COLLATE NOCASE) = 2`).get()) return null;
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args);
    if (plan[0]?.detail !== "SEARCH t USING INDEX idx_music_tracks_album_sort (status=?)"
      || plan.some(row => row.detail.includes("TEMP B-TREE"))) return null;
    // The original ascending album index keeps equal sort keys in rowid order.
    const favoriteSql = sql
      .replace("FROM music_tracks t", "FROM music_track_state s INDEXED BY idx_music_track_state_favorite CROSS JOIN music_tracks t ON s.track_id = t.id")
      .replace("LEFT JOIN music_track_state s ON s.track_id = t.id", "")
      .replace(FAVORITE_QUEUE_PREDICATE, `${FAVORITE_QUEUE_PREDICATE} AND s.favorite = 1`)
      .replace(`ORDER BY ${ALBUM_QUEUE_ORDER}`, `ORDER BY ${ALBUM_QUEUE_ORDER}, t._rowid_ ASC`);
    return prepare(db, favoriteSql);
  } catch {
    return null;
  }
}
