import { prepareTrackList } from "./track-query.js";

const DURATION_INDEX = "idx_music_tracks_duration_sort";
const ALBUM_LOOKAHEAD = 512;
const FULL_PLAYED_PLAN = [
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

export function readSparsePlayedFirstPage(database, originalSql, limit, hasOneToOneTrackJoins) {
  if (database.isTransaction !== true || limit > ALBUM_LOOKAHEAD) return null;
  let played;
  let unplayed;
  let albumBoundary;
  let projection;
  try {
    if (!hasOneToOneTrackJoins(database) || !hasStandardPlayedTraversal(database, originalSql, limit)) return null;
    const where = originalSql.indexOf("WHERE t.status = 'ok'");
    if (where < 0) return null;
    projection = originalSql.slice(0, where).replace("FROM music_tracks t",
      "FROM page CROSS JOIN music_tracks t ON t._rowid_ = page.track_rowid");
    played = rowIdStatement(database, `SELECT t._rowid_ FROM music_track_state s INDEXED BY idx_music_track_state_played
      CROSS JOIN music_tracks t ON t.id = s.track_id
      WHERE t.status = 'ok' AND s.last_played_at IS NOT NULL
      ORDER BY s.last_played_at DESC, ${TRACK_ORDER} LIMIT ?`);
    const unplayedSql = `SELECT t._rowid_ FROM music_tracks t INDEXED BY idx_music_tracks_album_sort
      LEFT JOIN music_track_state s ON s.track_id = t.id
      WHERE t.status = 'ok' AND s.last_played_at IS NULL
      ORDER BY ${TRACK_ORDER} LIMIT ?`;
    const plan = database.prepare(`EXPLAIN QUERY PLAN ${unplayedSql}`).all(limit).map(row => row.detail);
    if (plan[0] !== "SEARCH t USING INDEX idx_music_tracks_album_sort (status=?)"
      || !plan.some(step => /^USE TEMP B-TREE FOR (?:LAST \d+ TERMS|LAST TERM|RIGHT PART) OF ORDER BY$/u.test(step))) return null;
    unplayed = rowIdStatement(database, unplayedSql);
    const albumSql = `SELECT t.album_title FROM music_tracks t INDEXED BY idx_music_tracks_album_sort
      WHERE t.status = 'ok' ORDER BY t.album_title COLLATE NOCASE ASC LIMIT 1 OFFSET ?`;
    const albumPlan = database.prepare(`EXPLAIN QUERY PLAN ${albumSql}`).all(0);
    if (albumPlan.length !== 1 || albumPlan[0].detail !== "SEARCH t USING COVERING INDEX idx_music_tracks_album_sort (status=?)") return null;
    albumBoundary = database.prepare(`WITH needed AS MATERIALIZED (${albumSql}), boundary AS MATERIALIZED (${albumSql})
      SELECT NOT EXISTS (SELECT 1 FROM boundary)
        OR EXISTS (SELECT 1 FROM needed CROSS JOIN boundary
          WHERE needed.album_title COLLATE NOCASE IS NOT boundary.album_title) AS bounded`);
  } catch {
    return null;
  }

  const recent = played.all(limit);
  // If recent did not fill the page, it includes every non-null timestamp.
  // The first limit catalogue rows then contain enough unplayed tracks.
  // Ensure the last album ends within the bound before the partial sort.
  if (recent.length < limit && albumBoundary.get(limit - 1, ALBUM_LOOKAHEAD)?.bounded !== 1) return null;
  const tail = recent.length < limit ? unplayed.all(limit - recent.length) : [];
  const ids = [...recent, ...tail];
  if (!ids.length) return [];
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

function hasStandardPlayedTraversal(database, originalSql, limit) {
  const index = database.prepare(`SELECT rootpage, sql FROM main.sqlite_schema WHERE type = 'index' AND name = ?
    AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name COLLATE NOCASE IN
      ('music_tracks','music_track_state','music_artists','music_albums'))`).get(DURATION_INDEX);
  if (index?.sql !== `CREATE INDEX ${DURATION_INDEX} ON music_tracks(status, duration_ms DESC, title COLLATE NOCASE ASC, id COLLATE BINARY ASC)`) return false;
  if (!database.prepare(`SELECT 1 FROM pragma_table_list('music_tracks')
    WHERE schema = 'main' AND type = 'table' AND wr = 0
    AND NOT EXISTS (SELECT 1 FROM pragma_table_xinfo('music_tracks', 'main') WHERE name = '_rowid_' COLLATE NOCASE)
    AND (SELECT coll FROM pragma_index_xinfo(?) WHERE name = 'duration_ms') = 'BINARY'`).get(DURATION_INDEX)) return false;
  const plan = database.prepare(`EXPLAIN QUERY PLAN ${originalSql}`).all(limit, 0).map(row => row.detail);
  if (plan.length !== FULL_PLAYED_PLAN.length || plan.some((step, index) => step !== FULL_PLAYED_PLAN[index])) return false;

  // The original full sort keeps ties in the duration index traversal order.
  // Confirm that range runs forward before reproducing its keys in each part.
  const program = database.prepare(`EXPLAIN ${originalSql}`).all(limit, 0);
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
