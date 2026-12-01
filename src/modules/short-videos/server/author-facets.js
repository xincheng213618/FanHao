import { LOCAL_SHORT_VIDEO_USER_ID } from "./constants.js";
import { SQLITE_SHORT_VIDEO_COVER_SOURCE } from "./cover-database.js";
import { authorFacetIndexHint } from "./author-facet-index.js";

const AUTHOR_GROUP_FIELDS = ["authorKey", "secUid", "name", "avatarUrl", "targetUserId", "following", "coverId", "coverMtimeMs", "count"];
const MAX_AUTHOR_PAGE_CANDIDATES = 1024;

export function followingAuthorFacet(db) {
  return followingAuthorRows(db).map(publicAuthorFacet);
}

function followingAuthorRows(db) {
  const originalSql = followingAuthorSql();
  const original = db.prepare(originalSql);
  if (db.isTransaction !== false) return original.all();
  try { db.exec("BEGIN"); }
  catch { return original.all(); }
  try {
    const statement = prepareFollowingAuthorSeeks(db, originalSql) || original;
    const rows = statement.all();
    db.exec("COMMIT");
    return rows;
  } catch (error) {
    try { if (db.isTransaction) db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

function followingAuthorSql(useSeeks = false) {
  const videoRange = `
    FROM short_videos videos INDEXED BY idx_short_videos_following_stats
    WHERE videos.visibility = 'local_only' AND followed.targetUserId = videos.owner_user_id`;
  const stats = useSeeks ? "" : `,
    local_video_stats AS (
      SELECT
        videos.owner_user_id AS targetUserId,
        COUNT(*) AS count,
        COUNT(DISTINCT CASE
          WHEN videos.is_liked = 1 THEN COALESCE(NULLIF(videos.aweme_id, ''), videos.id)
          ELSE NULL
        END) AS likedCount
      FROM short_videos videos INDEXED BY idx_short_videos_following_stats
      JOIN followed ON followed.targetUserId = videos.owner_user_id
      WHERE videos.visibility = 'local_only'
      GROUP BY videos.owner_user_id
    )`;
  const count = useSeeks ? `(SELECT COUNT(*) ${videoRange})` : "COALESCE(local_video_stats.count, 0)";
  const liked = useSeeks
    ? `(SELECT COUNT(DISTINCT COALESCE(NULLIF(videos.aweme_id, ''), videos.id)) ${videoRange} AND videos.is_liked = 1)`
    : "COALESCE(local_video_stats.likedCount, 0)";
  return `
    WITH followed AS (
      SELECT
        users.id AS targetUserId,
        users.sec_uid AS secUid,
        users.nickname AS name,
        users.avatar_url AS avatarUrl,
        users.profile_url AS profileUrl,
        users.unique_id AS uniqueId,
        users.total_favorited AS totalFavorited,
        users.nickname_history_json AS nameHistoryJson,
        users.total_favorited_history_json AS totalFavoritedHistoryJson,
        users.account_status AS accountStatus,
        users.account_status_reason AS accountStatusReason,
        users.account_status_detected_at AS accountStatusDetectedAt,
        follows.followed_at AS followedAt,
        COALESCE((julianday(NULLIF(follows.followed_at, '')) - 2440587.5) * 86400000, 0) AS followedTime
      FROM short_video_follows follows
      JOIN short_video_users users ON users.id = follows.target_user_id
      WHERE follows.local_user_id = '${LOCAL_SHORT_VIDEO_USER_ID}'
        AND follows.active = 1
    )${stats}
    SELECT
      followed.secUid,
      followed.name,
      followed.avatarUrl,
      followed.profileUrl,
      followed.uniqueId,
      followed.totalFavorited,
      followed.nameHistoryJson,
      followed.totalFavoritedHistoryJson,
      followed.accountStatus,
      followed.accountStatusReason,
      followed.accountStatusDetectedAt,
      1 AS following,
      followed.targetUserId,
      followed.followedAt,
      followed.followedTime,
      ${count} AS count,
      ${liked} AS likedCount,
      '' AS coverId,
      0 AS coverMtimeMs
    FROM followed
    ${useSeeks ? "" : "LEFT JOIN local_video_stats ON local_video_stats.targetUserId = followed.targetUserId"}
  `;
}

function prepareFollowingAuthorSeeks(db, originalSql) {
  try {
    // For small follow lists the grouped query is already cheaper than
    // checking both plans. Stop at the minimum size that benefits.
    if (!db.prepare(`
      SELECT 1 FROM short_video_follows INDEXED BY idx_short_video_follows_active_recent
      WHERE local_user_id = ? AND active = 1
      LIMIT 1 OFFSET 255
    `).get(LOCAL_SHORT_VIDEO_USER_ID)) return null;

    const definitions = new Map(db.prepare(`
      SELECT name, sql FROM main.sqlite_schema
      WHERE type = 'table' AND name IN ('short_videos', 'short_video_users', 'short_video_follows')
        AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema
                        WHERE name COLLATE NOCASE IN ('short_videos', 'short_video_users', 'short_video_follows'))
    `).all().map(({ name, sql }) => [name, sql.replace(/\s+/gu, " ")]));
    const follows = definitions.get("short_video_follows") || "";
    // The old GROUP BY counts joined rows. One follow row and one user row
    // per author, with the same BINARY owner key, make the point counts equal.
    if (!/^CREATE TABLE short_video_users \( id TEXT PRIMARY KEY,/u.test(definitions.get("short_video_users") || "")
      || !/^CREATE TABLE short_video_follows \( local_user_id TEXT NOT NULL, target_user_id TEXT NOT NULL,/u.test(follows)
      || !/, PRIMARY KEY\(local_user_id, target_user_id\) \)$/u.test(follows)
      || !/\bowner_user_id TEXT NOT NULL DEFAULT '',/u.test(definitions.get("short_videos") || "")) return null;

    const plan = sql => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
    const scopeOrder = rows => rows.filter(({ parent, detail }) => parent === 0
      && /^SEARCH (?:follows|users)\b/u.test(detail)).map(({ detail }) => detail).join("\n");
    const sql = followingAuthorSql(true);
    const seekPlan = plan(sql);
    const order = scopeOrder(seekPlan);
    const videoRange = "SEARCH videos USING COVERING INDEX idx_short_videos_following_stats";
    if (!/^SEARCH follows\b[^\n]*\nSEARCH users\b/u.test(order) || order !== scopeOrder(plan(originalSql))
      || !seekPlan.some(({ detail }) => detail === `${videoRange} (owner_user_id=? AND visibility=?)`)
      || !seekPlan.some(({ detail }) => detail === `${videoRange} (owner_user_id=? AND visibility=? AND is_liked=?)`)) return null;
    return db.prepare(sql);
  } catch {
    return null;
  }
}

export function authorFacet(db) {
  return queryAuthorFacet(db);
}

export function authorFacetPage(db, cachedDirectory, { filter, limit, offset }) {
  if (db.isTransaction !== false) return null;
  try { db.exec("BEGIN"); }
  catch { return null; }
  try {
    // The pragma starts the read snapshot. A directory from an earlier
    // external commit cannot be joined with profiles from the new snapshot.
    const version = db.prepare("PRAGMA main.data_version").get().data_version;
    const directory = cachedDirectory?.version === version ? cachedDirectory : readAuthorFacetDirectory(db, version);
    const page = directory && readAuthorFacetPage(db, directory, { filter, limit, offset });
    db.exec("COMMIT");
    return page ? { directory, ...page } : null;
  } catch (error) {
    try { if (db.isTransaction) db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

function readAuthorFacetDirectory(db, version) {
  const indexHint = authorFacetIndexHint(db);
  if (indexHint !== "INDEXED BY idx_short_videos_author_facet_covering") return null;
  const schema = db.prepare(`
    SELECT users.sql AS usersSql, status.sql AS statusSql
    FROM main.sqlite_schema users
    JOIN main.sqlite_schema status ON status.tbl_name = users.name AND status.type = 'index'
    WHERE users.name = 'short_video_users' AND users.type = 'table' AND status.name = 'idx_short_video_users_account_status'
      AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name COLLATE NOCASE IN ('short_videos', 'short_video_users'))
  `).get();
  const userSchema = schema?.usersSql?.replace(/\s+/gu, " ") || "";
  const indexSchema = schema?.statusSql?.replace(/\s+/gu, " ") || "";
  // An id can match only one profile. Keep the legacy join for other keys
  // or collations, where one group could produce more than one output row.
  if (!/^CREATE TABLE short_video_users \( id TEXT PRIMARY KEY,/u.test(userSchema)
    || !/\baccount_status TEXT NOT NULL DEFAULT 'active'(?:,| \))/u.test(userSchema)
    || !/\bON short_video_users\(account_status, id\)$/u.test(indexSchema)) return null;
  const groups = db.prepare(`
    ${authorGroupsSql(indexHint)}
    SELECT grouped.*, banned.id IS NOT NULL AS banned
    FROM grouped
    LEFT JOIN short_video_users banned INDEXED BY idx_short_video_users_account_status
      ON banned.account_status = 'banned' AND banned.id = grouped.targetUserId
    ORDER BY grouped.count DESC
  `).all();
  return { version, groups, banned: groups.filter(group => group.banned) };
}

function readAuthorFacetPage(db, directory, { filter, limit, offset }) {
  const groups = filter === "banned" ? directory.banned : directory.groups;
  const page = { authors: [], total: groups.length, scopeTotal: directory.groups.length, bannedTotal: directory.banned.length };
  if (offset >= groups.length) return page;

  // Counts decide which groups can enter the page. Include the entire tie
  // at each edge because the current profile name decides its final order.
  let first = offset;
  let end = Math.min(offset + limit, groups.length);
  while (first > 0 && groups[first - 1].count === groups[offset].count) first--;
  while (end < groups.length && groups[end].count === groups[end - 1].count) end++;
  if (end - first > MAX_AUTHOR_PAGE_CANDIDATES) return null;

  const candidates = groups.slice(first, end);
  const tuple = `(${AUTHOR_GROUP_FIELDS.map(() => "?").join(", ")})`;
  const args = candidates.flatMap(group => AUTHOR_GROUP_FIELDS.map(field => group[field]));
  page.authors = db.prepare(`
    WITH grouped(${AUTHOR_GROUP_FIELDS.join(", ")}) AS (VALUES ${candidates.map(() => tuple).join(", ")})
    ${authorProfilesSql}
    ORDER BY count DESC, name COLLATE NOCASE, grouped.authorKey
    LIMIT ? OFFSET ?
  `).all(...args, limit, offset - first).map(publicAuthorFacet);
  return page;
}

export function prepareAuthorMentionQuery(db, originalSql, originalCount, args) {
  const indexedSql = originalSql.replace(originalCount, `(
    (SELECT COUNT(*) FROM short_videos videos
      WHERE videos.visibility = 'local_only' AND videos.owner_user_id = users.id)
    + (SELECT COUNT(*) FROM short_videos videos
      WHERE videos.visibility = 'local_only' AND COALESCE(videos.owner_user_id, '') = ''
        AND videos.author_sec_uid = users.sec_uid AND (videos.owner_user_id = users.id) IS NOT TRUE)
  )`);
  try {
    const plan = sql => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args);
    const indexedPlan = plan(indexedSql);
    const seeks = indexedPlan.filter(({ detail }) => detail.startsWith("SEARCH videos USING") && !detail.includes("AUTOMATIC"));
    const userOrder = rows => rows.filter(row => row.parent === 0
      && /^(?:(?:SCAN|SEARCH) users\b|USE TEMP B-TREE)/u.test(row.detail)).map(row => row.detail).join("\n");
    const order = userOrder(indexedPlan);
    // Keep legacy scans and preserve the native traversal of tied users.
    if (seeks.some(({ detail }) => detail.includes("owner_user_id=?"))
      && seeks.some(({ detail }) => detail.includes("author_sec_uid=?"))
      && /^(?:SCAN|SEARCH) users\b/u.test(order) && order === userOrder(plan(originalSql))) return db.prepare(indexedSql);
  } catch {
    // The optional plan keeps the original preparation as its fallback.
  }
  return db.prepare(originalSql);
}

export function searchAuthorFacet(db, query) {
  const value = String(query || "").trim().slice(0, 120);
  if (!value) return [];
  const pattern = `%${escapeLike(value)}%`;
  return queryAuthorFacet(db, {
    matchingUsersCte: `
      matching_users AS MATERIALIZED (
        SELECT users.id, users.sec_uid
        FROM short_video_users users
        WHERE COALESCE(users.nickname, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR COALESCE(users.unique_id, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR COALESCE(users.sec_uid, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR COALESCE(users.id, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR EXISTS (
            SELECT 1
            FROM json_each(CASE WHEN json_valid(users.nickname_history_json) THEN users.nickname_history_json ELSE '[]' END) history
            WHERE COALESCE(CAST(json_extract(history.value, '$.value') AS TEXT), '') LIKE ? ESCAPE '\\' COLLATE NOCASE
          )
      ),`,
    candidateWhere: `
      COALESCE(v.author_name, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
      OR COALESCE(v.author_sec_uid, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
      OR COALESCE(v.owner_user_id, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
      OR v.owner_user_id IN (SELECT id FROM matching_users)
      OR v.author_sec_uid IN (SELECT sec_uid FROM matching_users WHERE COALESCE(sec_uid, '') <> '')
    `,
    args: [pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern]
  });
}

function queryAuthorFacet(db, options = {}) {
  return db.prepare(`
    ${authorGroupsSql(authorFacetIndexHint(db), options)}
    ${authorProfilesSql}
    ORDER BY count DESC, name COLLATE NOCASE
  `).all(...(options.args || [])).map(publicAuthorFacet);
}

function authorGroupsSql(indexHint, options = {}) {
  const matchingUsersCte = String(options.matchingUsersCte || "");
  const candidateWhere = String(options.candidateWhere || "").trim();
  return `
    WITH ${matchingUsersCte} grouped AS (
      SELECT
        COALESCE(NULLIF(v.author_sec_uid, ''), NULLIF(v.author_name, ''), 'unknown') AS authorKey,
        MAX(NULLIF(v.author_sec_uid, '')) AS secUid,
        COALESCE(MAX(NULLIF(v.author_name, '')), '未知作者') AS name,
        MAX(NULLIF(v.author_avatar_url, '')) AS avatarUrl,
        MAX(NULLIF(v.owner_user_id, '')) AS targetUserId,
        MAX(COALESCE(v.author_following, 0)) AS following,
        MAX(CASE WHEN v.cover_source = '${SQLITE_SHORT_VIDEO_COVER_SOURCE}' OR COALESCE(NULLIF(v.cover_path, ''), '') <> '' THEN v.id ELSE '' END) AS coverId,
        MAX(CASE WHEN v.cover_source = '${SQLITE_SHORT_VIDEO_COVER_SOURCE}' OR COALESCE(NULLIF(v.cover_path, ''), '') <> '' THEN v.mtime_ms ELSE 0 END) AS coverMtimeMs,
        COUNT(*) AS count
      FROM short_videos v ${indexHint}
      WHERE v.visibility = 'local_only'
        AND (NULLIF(v.author_sec_uid, '') IS NOT NULL OR NULLIF(v.author_name, '') IS NOT NULL)
        ${candidateWhere ? `AND (${candidateWhere})` : ""}
      GROUP BY authorKey
    )`;
}

const authorProfilesSql = `
    SELECT
      COALESCE(NULLIF(author_user.sec_uid, ''), grouped.secUid) AS secUid,
      COALESCE(NULLIF(author_user.nickname, ''), grouped.name, '未知作者') AS name,
      COALESCE(NULLIF(author_user.avatar_url, ''), grouped.avatarUrl) AS avatarUrl,
      NULLIF(author_user.profile_url, '') AS profileUrl,
      NULLIF(author_user.unique_id, '') AS uniqueId,
      author_user.total_favorited AS totalFavorited,
      author_user.nickname_history_json AS nameHistoryJson,
      author_user.total_favorited_history_json AS totalFavoritedHistoryJson,
      COALESCE(NULLIF(author_user.account_status, ''), 'active') AS accountStatus,
      COALESCE(NULLIF(author_user.account_status_reason, ''), '') AS accountStatusReason,
      COALESCE(NULLIF(author_user.account_status_detected_at, ''), '') AS accountStatusDetectedAt,
      grouped.targetUserId,
      grouped.following,
      grouped.coverId,
      grouped.coverMtimeMs,
      grouped.count
    FROM grouped
    LEFT JOIN short_video_users author_user ON author_user.id = grouped.targetUserId
  `;

function escapeLike(value) {
  return String(value || "").replace(/[\\%_]/g, (match) => `\\${match}`);
}

function publicAuthorFacet(row) {
  return {
    secUid: row.secUid || "",
    name: row.name || "未知作者",
    avatarUrl: row.avatarUrl || "",
    profileUrl: row.profileUrl || "",
    uniqueId: row.uniqueId || "",
    totalFavorited: optionalHistoryNumber(row.totalFavorited),
    nameHistory: parseAuthorProfileHistory(row.nameHistoryJson, { field: "name" }),
    totalFavoritedHistory: parseAuthorProfileHistory(row.totalFavoritedHistoryJson, { numeric: true, field: "value" }),
    accountStatus: row.accountStatus === "banned" ? "banned" : "active",
    accountStatusReason: row.accountStatusReason || "",
    accountStatusDetectedAt: row.accountStatusDetectedAt || "",
    id: row.targetUserId || "",
    following: Boolean(row.following),
    followedAt: row.followedAt || "",
    followedTime: Number(row.followedTime || 0),
    likedCount: Number(row.likedCount || 0),
    fallbackCoverUrl: row.coverId ? `/media/short-video-cover/${encodeURIComponent(row.coverId)}?v=${encodeURIComponent(String(row.coverMtimeMs || ""))}` : "",
    count: Number(row.count || 0)
  };
}

export function parseAuthorProfileHistory(value, options = {}) {
  let source = value;
  if (typeof value === "string") {
    try { source = JSON.parse(value); } catch { source = []; }
  }
  const numeric = options.numeric === true;
  const field = String(options.field || "value");
  const result = [];
  const seen = new Set();
  for (const item of Array.isArray(source) ? source : []) {
    const raw = item && typeof item === "object" ? item.value : item;
    const normalized = numeric ? optionalHistoryNumber(raw) : String(raw || "").trim();
    if (normalized === null || normalized === "") continue;
    const key = `${typeof normalized}:${normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      [field]: normalized,
      firstSeenAt: item && typeof item === "object" ? String(item.first_seen_at || "") : "",
      lastSeenAt: item && typeof item === "object" ? String(item.last_seen_at || item.first_seen_at || "") : ""
    });
  }
  return result.sort((left, right) => String(right.lastSeenAt).localeCompare(String(left.lastSeenAt)));
}

function optionalHistoryNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : null;
}
