import { LOCAL_SHORT_VIDEO_USER_ID, SHORT_VIDEO_RECOMMENDATION_SCORE_SQL } from "./constants.js";

const MAX_RECOMMENDATION_DISLIKE_SET = 8_192;
const RECOMMENDATION_INDEX = "idx_short_videos_recommendation_covering";
const DISTRIBUTION_INDEX = "idx_short_videos_distribution";
const AUTHOR_GROUP = "COALESCE(NULLIF(v.owner_user_id, ''), NULLIF(v.author_sec_uid, ''), NULLIF(v.author_name, ''), v.id)";
const VISIBLE = "v.visibility = 'local_only'";
const INDEXED_VISIBILITY = "v.visibility IS 'local_only'";
const DISLIKE_SET_FILTER = `(v.id IS NULL OR v.id NOT IN (
  SELECT video_id FROM short_video_user_actions
  WHERE local_user_id = '${LOCAL_SHORT_VIDEO_USER_ID}'
    AND action_type = 'dislike' AND COALESCE(active, 0) <> 0
))`;

const LEGACY_TRAVERSALS = new Map([
  [DISTRIBUTION_INDEX, ["media_type", "actual_pixels", "digg_count", "id"]],
  ["idx_short_videos_size", ["size_bytes DESC", "liked_at DESC", "id DESC"]]
]);

export function ensureShortVideoRecommendationIndex(db) {
  // IS matches the same non-null visibility value, but keeps this index out
  // of the plans for existing queries written with equality.
  db.exec(`
    CREATE INDEX IF NOT EXISTS ${RECOMMENDATION_INDEX}
      ON short_videos(visibility, media_type, actual_pixels, digg_count, id,
        size_bytes, liked_at, owner_user_id, author_sec_uid, author_name,
        author_following, comment_count, collect_count, share_count, create_time, published_at)
      WHERE visibility IS 'local_only';
  `);
}

export function readShortVideoRecommendationRows(db, where, args) {
  const originalSql = recommendationSql(where);
  const original = db.prepare(originalSql);
  if (where.length !== 1 || db.isTransaction !== false) return original.all(...args);
  try { db.exec("BEGIN"); }
  catch { return original.all(...args); }
  try {
    const statement = prepareDislikeSetQuery(db, originalSql, where, args) || original;
    const rows = statement.all(...args);
    db.exec("COMMIT");
    return rows;
  } catch (error) {
    try { if (db.isTransaction) db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

function recommendationSql(where, excludeDislikeSet = false, covering = false) {
  const dislikeFilter = excludeDislikeSet
    ? DISLIKE_SET_FILTER
    : "COALESCE(user_dislike.active, 0) = 0";
  return `
    SELECT
      v.id,
      MAX(${SHORT_VIDEO_RECOMMENDATION_SCORE_SQL}) AS recommendation_group_score
    FROM short_videos v${covering ? ` INDEXED BY ${RECOMMENDATION_INDEX}` : ""}
    ${excludeDislikeSet ? "" : `LEFT JOIN short_video_user_actions user_dislike
      ON user_dislike.video_id = v.id
     AND user_dislike.local_user_id = '${LOCAL_SHORT_VIDEO_USER_ID}'
     AND user_dislike.action_type = 'dislike'`}
    WHERE ${[where[0], dislikeFilter, ...where.slice(1)].join(" AND ")}
    GROUP BY ${AUTHOR_GROUP}
    ORDER BY recommendation_group_score DESC, v.published_at DESC, v.id DESC
  `;
}

function prepareDislikeSetQuery(db, originalSql, where, args) {
  try {
    const rows = db.prepare(`
      SELECT name, sql FROM main.sqlite_schema
      WHERE type = 'table' AND name IN ('short_videos', 'short_video_user_actions')
        AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name COLLATE NOCASE IN ('short_videos', 'short_video_user_actions'))
    `).all();
    const definitions = new Map(rows.map(({ name, sql }) => [name, sql.replace(/\s+/gu, " ")]));
    const actions = definitions.get("short_video_user_actions") || "";
    // The set form needs the original key uniqueness, BINARY comparison
    // and non-null action video IDs. Older shapes keep the joined query.
    if (!/^CREATE TABLE short_videos \( id TEXT PRIMARY KEY,/u.test(definitions.get("short_videos") || "")
      || !/^CREATE TABLE short_video_user_actions \( local_user_id TEXT NOT NULL, video_id TEXT NOT NULL, action_type TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,/u.test(actions)
      || !/, PRIMARY KEY\(local_user_id, video_id, action_type\) \)$/u.test(actions)) return null;
    if (db.prepare(`
      SELECT 1 FROM short_video_user_actions INDEXED BY idx_short_video_actions_user
      WHERE local_user_id = ? AND action_type = 'dislike'
      LIMIT 1 OFFSET ?
    `).get(LOCAL_SHORT_VIDEO_USER_ID, MAX_RECOMMENDATION_DISLIKE_SET)) return null;

    const sql = recommendationSql(where, true);
    const before = rankingTraversal(db, originalSql, args);
    const after = rankingTraversal(db, sql, args);
    // SQLite's bare columns attached to MAX use the traversal's first tied
    // row. Keep the native video scan and sort/group order exactly the same.
    if (!/^(?:SEARCH|SCAN) v\b/u.test(before[0] || "")
      || before.length !== after.length || before.some((step, index) => step !== after[index])) return null;
    if (where[0] === VISIBLE) {
      const covering = prepareCoveringRecommendation(db, originalSql, before);
      if (covering) return covering;
    }
    return db.prepare(sql);
  } catch {
    return null;
  }
}

function prepareCoveringRecommendation(db, originalSql, legacyPlan) {
  const index = /^SEARCH v USING INDEX (\w+) \(visibility=\?\)$/u.exec(legacyPlan[0])?.[1];
  const order = LEGACY_TRAVERSALS.get(index);
  if (!order) return null;
  try {
    const columns = indexColumns(db, index);
    const rowid = columns.pop();
    const keys = ["visibility", ...order];
    if (rowid?.cid !== -1 || rowid.descending !== 0 || rowid.keyColumn !== 0
      || columns.length !== keys.length || !matchesIndexPrefix(columns, keys)) return null;

    if (index === DISTRIBUTION_INDEX) {
      try {
        const grouped = prepareCoveringGroupRecommendation(db, originalSql, legacyPlan, keys);
        if (grouped) return grouped;
      } catch {}
    }

    // The old MAX kept the first tied row visited by its index. Use that
    // index's complete key order inside each author group on the covering scan.
    const sql = `
      SELECT id, recommendation_group_score FROM (
        SELECT v.id, v.published_at, ${SHORT_VIDEO_RECOMMENDATION_SCORE_SQL} AS recommendation_group_score,
          ROW_NUMBER() OVER (
            PARTITION BY ${AUTHOR_GROUP}
            ORDER BY ${SHORT_VIDEO_RECOMMENDATION_SCORE_SQL} DESC, ${order.map(term => {
              const [name, direction = "ASC"] = term.split(" ");
              return `v.${name} COLLATE BINARY ${direction}`;
            }).join(", ")}, v.rowid
          ) AS author_rank
        FROM short_videos v INDEXED BY ${RECOMMENDATION_INDEX}
        WHERE ${INDEXED_VISIBILITY} AND ${DISLIKE_SET_FILTER}
      ) WHERE author_rank = 1
      ORDER BY recommendation_group_score DESC, published_at DESC, id DESC
    `;
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
    return plan.some(({ detail }) => detail.startsWith(`SEARCH v USING COVERING INDEX ${RECOMMENDATION_INDEX} `))
      ? db.prepare(sql) : null;
  } catch {
    return null;
  }
}

function prepareCoveringGroupRecommendation(db, originalSql, legacyPlan, keys) {
  // The distribution keys end in a unique non-null ID. Additional covering
  // columns therefore cannot change the input order of any tied score.
  if (!matchesIndexPrefix(indexColumns(db, RECOMMENDATION_INDEX), keys)
    || db.prepare("SELECT 1 FROM main.short_videos INDEXED BY sqlite_autoindex_short_videos_1 WHERE id IS NULL LIMIT 1").get()) return null;
  const sql = recommendationSql([INDEXED_VISIBILITY], true, true);
  const plan = rankingTraversal(db, sql, []);
  if (plan[0] !== `SEARCH v USING COVERING INDEX ${RECOMMENDATION_INDEX} (visibility=?)`
    || plan.length !== legacyPlan.length || plan.slice(1).some((step, index) => step !== legacyPlan[index + 1])
    || !plan.includes("USE TEMP B-TREE FOR GROUP BY")) return null;
  if (!usesForwardIndexRange(db, originalSql, DISTRIBUTION_INDEX)
    || !usesForwardIndexRange(db, sql, RECOMMENDATION_INDEX)) return null;
  return db.prepare(sql);
}

function indexColumns(db, name) {
  return db.prepare(`SELECT name, "desc" AS descending, coll, cid, "key" AS keyColumn
    FROM pragma_index_xinfo(?) ORDER BY seqno`).all(name);
}

function matchesIndexPrefix(columns, keys) {
  return keys.every((term, position) => {
    const [name, direction] = term.split(" ");
    const column = columns[position];
    return column?.name === name && column.descending === Number(direction === "DESC")
      && column.coll === "BINARY" && column.keyColumn === 1;
  });
}

function usesForwardIndexRange(db, sql, indexName) {
  const index = db.prepare("SELECT rootpage FROM main.sqlite_schema WHERE type = 'index' AND name = ?").get(indexName);
  if (!index) return false;
  const program = db.prepare(`EXPLAIN ${sql}`).all();
  const cursors = program.filter(op => op.opcode === "OpenRead" && op.p2 === index.rootpage && op.p3 === 0);
  if (cursors.length !== 1) return false;
  const operations = new Set(program.filter(op => op.p1 === cursors[0].p1).map(op => op.opcode));
  return operations.has("SeekGE") && operations.has("IdxGT") && operations.has("Next")
    && !operations.has("Prev") && !operations.has("SeekLE") && !operations.has("SeekLT");
}

function rankingTraversal(db, sql, args) {
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args)
    .filter(({ parent, detail }) => parent === 0 && /^(?:SEARCH|SCAN) v\b|^USE TEMP B-TREE FOR (?:GROUP|ORDER) BY/u.test(detail))
    .map(({ detail }) => detail);
}
