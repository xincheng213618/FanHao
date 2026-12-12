import { prepareTrackList } from "./track-query.js";

const DURATION_INDEX = "idx_music_tracks_duration_sort";
const ALBUM_LOOKAHEAD = 512;
const TITLE_LOOKAHEAD = 64;
const MAX_STATE_ROWS = 1024;
const MAX_PRIORITY_PREFIX = 1024;
const FULL_STATE_PLAN = [
  `SEARCH t USING INDEX ${DURATION_INDEX} (status=?)`,
  "SEARCH a USING INDEX sqlite_autoindex_music_artists_1 (id=?) LEFT-JOIN",
  "SEARCH al USING INDEX sqlite_autoindex_music_albums_1 (id=?) LEFT-JOIN",
  "SEARCH s USING INDEX sqlite_autoindex_music_track_state_1 (track_id=?) LEFT-JOIN",
  "USE TEMP B-TREE FOR ORDER BY"
];
const TRACK_ORDER = "t.album_title COLLATE NOCASE ASC, t.track_no ASC, t.duration_ms COLLATE BINARY DESC, t.title COLLATE NOCASE ASC, t.id COLLATE BINARY ASC, t._rowid_ ASC";

// State rows are usually much smaller than the catalogue. Preserve non-null
// empty timestamps, which the public sort places before tracks without state.
export function playedTrackPageIds(database, filter, limit, offset) {
  if (filter.q || filter.smartId) return null;
  // The state index breaks ties differently from the full catalogue. Include
  // one neighbour on either side so even a single-row page detects a tie.
  const leading = offset > 0 ? 1 : 0;
  const rows = database.prepare(`
    WITH recent AS MATERIALIZED (
      SELECT t.id, s.last_played_at, t.album_title, t.track_no
      FROM music_track_state s INDEXED BY idx_music_track_state_played
      CROSS JOIN music_tracks t ON t.id = s.track_id
      WHERE ${filter.trackWhere} AND s.last_played_at IS NOT NULL
      ORDER BY s.last_played_at DESC, t.album_title COLLATE NOCASE ASC, t.track_no ASC
      LIMIT ? OFFSET ?
    )
    SELECT id, DENSE_RANK() OVER (ORDER BY last_played_at DESC, album_title COLLATE NOCASE, track_no) AS position
    FROM recent ORDER BY last_played_at DESC, album_title COLLATE NOCASE, track_no
  `).all(...filter.trackArgs, limit + leading + 1, offset - leading);
  // A page that crosses into NULL timestamps must retain the original
  // catalogue ordering and OFFSET semantics, including missing state rows.
  if (rows.length < limit + leading || rows.at(-1).position !== rows.length) return null;
  return rows.slice(leading, leading + limit).map((row) => row.id);
}

export function readSparseStatePage(database, originalSql, { sort, order, total, limit, offset }, hasOneToOneTrackJoins) {
  if (database.isTransaction !== true || !["played", "favorite", "rating"].includes(sort)) return null;
  const size = limit + offset;
  if (sort === "played" ? size > ALBUM_LOOKAHEAD : total < 4096 || size > MAX_PRIORITY_PREFIX) return null;
  const where = originalSql.indexOf("WHERE t.status = 'ok'");
  if (where < 0) return null;
  let selectPage;
  try {
    if (!hasOneToOneTrackJoins(database) || !hasDurationTieOrder(database, originalSql, limit, offset)) return null;
    selectPage = sort === "played"
      ? preparePlayedPage(database, size, offset)
      : preparePriorityPage(database, order, total, limit, offset);
  } catch {
    return null;
  }

  const ids = selectPage?.();
  if (!ids) return null;
  if (!ids.length) return [];
  const projection = originalSql.slice(0, where).replace("FROM music_tracks t",
    "FROM page CROSS JOIN music_tracks t ON t._rowid_ = page.track_rowid");
  const placeholders = ids.map((_row, position) => `(${position}, ?)`).join(", ");
  let hydrate;
  try {
    hydrate = prepareTrackList(database, `WITH page(position, track_rowid) AS MATERIALIZED (VALUES ${placeholders})
      ${projection} ORDER BY page.position`);
  } catch {
    return null;
  }
  return hydrate.all(...ids.map(row => row[0]));
}

function preparePlayedPage(database, size, offset) {
  const played = rowIdStatement(database, `SELECT t._rowid_ FROM music_track_state s INDEXED BY idx_music_track_state_played
    CROSS JOIN music_tracks t ON t.id = s.track_id
    WHERE t.status = 'ok' AND s.last_played_at IS NOT NULL
    ORDER BY s.last_played_at DESC, ${TRACK_ORDER} LIMIT ?`);
  const unplayedSql = `SELECT t._rowid_ FROM music_tracks t INDEXED BY idx_music_tracks_album_sort
    LEFT JOIN music_track_state s ON s.track_id = t.id
    WHERE t.status = 'ok' AND s.last_played_at IS NULL
    ORDER BY ${TRACK_ORDER} LIMIT ?`;
  const plan = database.prepare(`EXPLAIN QUERY PLAN ${unplayedSql}`).all(size).map(row => row.detail);
  if (plan[0] !== "SEARCH t USING INDEX idx_music_tracks_album_sort (status=?)"
    || !plan.some(step => /^USE TEMP B-TREE FOR (?:LAST \d+ TERMS|LAST TERM|RIGHT PART) OF ORDER BY$/u.test(step))) return null;
  const unplayed = rowIdStatement(database, unplayedSql);
  const boundary = prepareGroupBoundary(database, "album_title", "idx_music_tracks_album_sort");
  if (!boundary) return null;
  return () => {
    const recent = played.all(size);
    // When the prefix is short, all remaining tracks have NULL timestamps.
    // A very large album at the boundary still requires the original query.
    if (recent.length === size) return recent.slice(offset);
    if (boundary.get(size - 1, ALBUM_LOOKAHEAD)?.bounded !== 1) return null;
    return recent.concat(unplayed.all(size - recent.length)).slice(offset);
  };
}

function preparePriorityPage(database, order, total, limit, offset) {
  // All tracks without state have the same priority and updated time. The
  // first offset + limit + count titles contain enough even when every
  // state entry overlaps that prefix. Include all state rows and deduplicate.
  const { count } = database.prepare("SELECT COUNT(*) AS count FROM (SELECT 1 FROM music_track_state LIMIT ?)").get(MAX_STATE_ROWS + 1);
  const needed = offset + limit + count;
  const extent = needed + TITLE_LOOKAHEAD;
  // Keep the scan when the candidate set could exceed a quarter of the catalogue.
  if (count > MAX_STATE_ROWS || (extent + count) * 4 > total) return null;
  const boundary = prepareGroupBoundary(database, "title", "idx_music_tracks_title_sort");
  if (!boundary) return null;
  const rank = rowIdStatement(database, `WITH by_title AS MATERIALIZED (
      SELECT t._rowid_ AS rid FROM music_tracks t INDEXED BY idx_music_tracks_title_sort
      WHERE t.status = 'ok' ORDER BY t.title COLLATE NOCASE LIMIT ?
    ), candidates AS MATERIALIZED (
      SELECT rid FROM by_title
      UNION SELECT t._rowid_ FROM music_track_state s CROSS JOIN music_tracks t ON t.id = s.track_id
    )
    SELECT t._rowid_ FROM candidates CROSS JOIN music_tracks t ON t._rowid_ = candidates.rid
    LEFT JOIN music_track_state s ON s.track_id = t.id
    WHERE t.status = 'ok'
    ORDER BY ${order}, t.duration_ms COLLATE BINARY DESC, t.id COLLATE BINARY ASC, t._rowid_ ASC
    LIMIT ? OFFSET ?`);
  return () => boundary.get(needed - 1, extent)?.bounded === 1 ? rank.all(extent, limit, offset) : null;
}

// Compare group keys inside SQLite, retaining NOCASE and NULL semantics.
function prepareGroupBoundary(database, column, index) {
  const key = `SELECT t.${column} FROM music_tracks t INDEXED BY ${index}
    WHERE t.status = 'ok' ORDER BY t.${column} COLLATE NOCASE LIMIT 1 OFFSET ?`;
  const plan = database.prepare(`EXPLAIN QUERY PLAN ${key}`).all(0);
  if (plan.length !== 1 || plan[0].detail !== `SEARCH t USING COVERING INDEX ${index} (status=?)`) return null;
  return database.prepare(`WITH needed AS MATERIALIZED (${key}), boundary AS MATERIALIZED (${key})
    SELECT NOT EXISTS (SELECT 1 FROM boundary)
      OR EXISTS (SELECT 1 FROM needed CROSS JOIN boundary
        WHERE needed.${column} COLLATE NOCASE IS NOT boundary.${column}) AS bounded`);
}

function hasDurationTieOrder(database, originalSql, limit, offset) {
  const index = database.prepare(`SELECT rootpage, sql FROM main.sqlite_schema WHERE type = 'index' AND name = ?
    AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name COLLATE NOCASE IN
      ('music_tracks','music_track_state','music_artists','music_albums'))`).get(DURATION_INDEX);
  if (index?.sql !== `CREATE INDEX ${DURATION_INDEX} ON music_tracks(status, duration_ms DESC, title COLLATE NOCASE ASC, id COLLATE BINARY ASC)`) return false;
  if (!database.prepare(`SELECT 1 FROM pragma_table_list('music_tracks')
    WHERE schema = 'main' AND type = 'table' AND wr = 0
    AND NOT EXISTS (SELECT 1 FROM pragma_table_xinfo('music_tracks', 'main') WHERE name = '_rowid_' COLLATE NOCASE)
    AND (SELECT coll FROM pragma_index_xinfo(?) WHERE name = 'duration_ms') = 'BINARY'`).get(DURATION_INDEX)) return false;
  const plan = database.prepare(`EXPLAIN QUERY PLAN ${originalSql}`).all(limit, offset).map(row => row.detail);
  if (plan.length !== FULL_STATE_PLAN.length || plan.some((step, index) => step !== FULL_STATE_PLAN[index])) return false;

  // The original full sort keeps ties in the duration index traversal order.
  // Confirm that range runs forward before reproducing its keys in each part.
  const program = database.prepare(`EXPLAIN ${originalSql}`).all(limit, offset);
  const cursors = program.filter(op => op.opcode === "OpenRead" && op.p2 === index.rootpage && op.p3 === 0);
  if (cursors.length !== 1) return false;
  const operations = new Set(program.filter(op => op.p1 === cursors[0].p1).map(op => op.opcode));
  return operations.has("SeekGE") && operations.has("IdxGT") && operations.has("Next")
    && !operations.has("Prev");
}

function rowIdStatement(database, sql) {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  return statement;
}
