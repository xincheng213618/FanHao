import crypto from "node:crypto";

import { LOCAL_SHORT_VIDEO_USER_ID } from "./constants.js";
import { collectionVideoProjections } from "./collection-video-projection.js";

const COLLECTION_NAME_MAX_LENGTH = 40;
const COLLECTION_PAGE_DEFAULT_LIMIT = 48;
const COLLECTION_PAGE_MAX_LIMIT = 120;
const COLLECTION_OFFSET_FALLBACK_MAX = 1_000_000;
const COLLECTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/;
const COLLECTION_CREATION_KEY_PATTERN = /^[a-f0-9]{32}$/u;
const COLLECTION_RESERVED_IDS = new Set(["collections"]);
const COLLECTION_BUSY_TIMEOUT_MS = 25;
const COLLECTION_BUSY_RETRY_ATTEMPTS = 1;
const COLLECTION_READ_CACHE_MAX = 8;
const COLLECTION_OVERVIEW_CACHE_MAX = 256;

export function createShortVideoCollectionsRepository({
  database,
  readCreationDatabase = work => work(database()),
  publicVideo,
  resolveVideo,
  runBusyRetry = (work) => work()
}) {
  let collectionReadSnapshot;
  let lastCollectionOverview;

  function listCollections() {
    return withDatabaseAccess((db) => {
      let rows;
      if (db.isTransaction) {
        rows = readCollectionOverview(db);
      } else {
        const snapshot = readTransaction(db, () => {
          const revision = collectionReadRevision(db);
          const cached = lastCollectionOverview;
          if (revision !== null && cached?.db === db && cached.revision === revision) return cached;
          return { db, revision, rows: readCollectionOverview(db) };
        });
        rows = snapshot.rows;
        lastCollectionOverview = snapshot.revision !== null && rows.length <= COLLECTION_OVERVIEW_CACHE_MAX ? snapshot : null;
      }
      const collections = rows.map(publicCollection);
      return { collections, total: collections.length };
    });
  }

  function createCollection(input = {}, { accountId } = {}) {
    const name = normalizeCollectionName(input.name);
    const normalizedName = normalizedCollectionNameKey(name);
    const key = input.idempotencyKey;
    if (key !== undefined && (typeof key !== "string" || !COLLECTION_CREATION_KEY_PATTERN.test(key))) {
      throw httpError(400, "清单创建请求标识无效");
    }
    const owner = accountId ? `account:${accountId}` : "guest";
    return withDatabaseAccess((db) => writeTransaction(db, () => {
      if (key) {
        const receipt = db.prepare(`
          SELECT requested_name, collection_id FROM short_video_collection_creation_receipts
          WHERE owner = ? AND idempotency_key = ?
        `).get(owner, key);
        if (receipt) {
          if (receipt.requested_name !== name) throw httpError(409, "清单创建请求已用于其他名称");
          const row = findCollection(db, receipt.collection_id);
          if (!row) throw httpError(409, "此请求创建的清单已删除，请重新创建");
          return { collection: publicCollection(row), replayed: true };
        }
      }
      const id = `svc_${crypto.randomUUID().replaceAll("-", "")}`;
      const now = new Date().toISOString();
      const sortOrder = Number(db.prepare(`
        SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_sort_order
        FROM short_video_collections
        WHERE local_user_id = ?
      `).get(LOCAL_SHORT_VIDEO_USER_ID)?.next_sort_order || 0);
      db.prepare(`
        INSERT INTO short_video_collections (
          id, local_user_id, name, normalized_name, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, LOCAL_SHORT_VIDEO_USER_ID, name, normalizedName, sortOrder, now, now);
      if (key) {
        db.prepare(`
          INSERT INTO short_video_collection_creation_receipts (owner, idempotency_key, requested_name, collection_id)
          VALUES (?, ?, ?, ?)
        `).run(owner, key, name, id);
      }
      return { collection: collectionById(db, id) };
    }));
  }

  function readCollectionCreationReceipt(key, { accountId, videoId } = {}) {
    if (typeof key !== "string" || !COLLECTION_CREATION_KEY_PATTERN.test(key)) throw httpError(400, "清单创建请求标识无效");
    const owner = accountId ? `account:${accountId}` : "guest";
    const lookup = videoId == null ? null : normalizeVideoId(videoId);
    const missing = () => httpError(404, "尚未找到这次清单创建回执");
    return readCreationDatabase(db => {
      if (!db) throw missing();
      return withDatabaseAccess(() => readTransaction(db, () => {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'short_video_collection_creation_receipts'").get()) throw missing();
        const receipt = db.prepare(`
          SELECT collection_id FROM short_video_collection_creation_receipts WHERE owner = ? AND idempotency_key = ?
        `).get(owner, key);
        if (!receipt) throw missing();
        const row = findCollection(db, receipt.collection_id);
        if (!row) throw httpError(410, "此次请求创建的清单已删除");
        const collection = publicCollection(row);
        if (lookup === null) return { collection };
        const video = resolveVideo(db, lookup, "id, title");
        if (!video) return { collection, video: null };
        const added = Boolean(db.prepare("SELECT 1 FROM short_video_collection_items WHERE collection_id = ? AND video_id = ?")
          .get(collection.id, video.id));
        return { collection, video: { id: video.id, title: String(video.title || ""), added } };
      }), db);
    });
  }

  function renameCollection(collectionId, input = {}) {
    const id = normalizeCollectionId(collectionId);
    const name = normalizeCollectionName(input.name);
    const normalizedName = normalizedCollectionNameKey(name);
    return withDatabaseAccess((db) => writeTransaction(db, () => {
      requireCollection(db, id);
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE short_video_collections
        SET name = ?, normalized_name = ?, updated_at = ?
        WHERE id = ? AND local_user_id = ?
      `).run(name, normalizedName, now, id, LOCAL_SHORT_VIDEO_USER_ID);
      return { collection: collectionById(db, id) };
    }));
  }

  function deleteCollection(collectionId) {
    const id = normalizeCollectionId(collectionId);
    return withDatabaseAccess((db) => writeTransaction(db, () => {
      const collection = requireCollection(db, id);
      const removedItems = Number(db.prepare(`
        SELECT COUNT(*) AS count
        FROM short_video_collection_items
        WHERE collection_id = ?
      `).get(id)?.count || 0);
      db.prepare("DELETE FROM short_video_collections WHERE id = ? AND local_user_id = ?")
        .run(id, LOCAL_SHORT_VIDEO_USER_ID);
      return { ok: true, id, name: collection.name, removedItems };
    }));
  }

  function listCollectionVideos(collectionId, urlOrOptions = {}) {
    const id = normalizeCollectionId(collectionId);
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const limit = clampInteger(params.get("limit"), COLLECTION_PAGE_DEFAULT_LIMIT, 1, COLLECTION_PAGE_MAX_LIMIT);
    const cursor = decodeCollectionCursor(params.get("cursor"));
    // Offset is a bounded, one-request recovery path for a Native window that
    // cannot end on a retained cursor boundary. It is evaluated against this
    // request's read snapshot; a refresh restarts at offset zero. A valid
    // cursor always wins, and an offset page emits a keyset cursor for later
    // requests.
    const offset = cursor
      ? 0
      : clampInteger(params.get("offset"), 0, 0, COLLECTION_OFFSET_FALLBACK_MAX);
    return withCollectionRead(id, (db, collection) => {
      const total = Number(collection.item_count || 0);
      const cursorSql = cursor
        ? "AND (item.added_at, item.video_id) < (?, ?)"
        : "";
      const cursorParams = cursor ? [cursor.addedAt, cursor.videoId] : [];
      const projection = collectionVideoProjections(db);
      const rows = db.prepare(`
        SELECT ${projection.video}, item.added_at AS collection_added_at
        FROM short_video_collection_items item
        JOIN short_video_catalog video ON video.id = item.video_id
        WHERE item.collection_id = ?
          ${cursorSql}
        ORDER BY item.added_at DESC, item.video_id DESC
        LIMIT ?
        OFFSET ?
      `).all(id, ...cursorParams, limit + 1, offset);
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const videos = pageRows.map(publicCollectionVideo);
      const lastRow = pageRows.at(-1);
      return {
        collection: publicCollection(collection),
        videos,
        count: videos.length,
        total,
        limit,
        offset,
        cursor: cursor ? encodeCollectionCursor(cursor) : null,
        hasMore,
        nextCursor: hasMore && lastRow
          ? encodeCollectionCursor({ addedAt: lastRow.collection_added_at || "", videoId: lastRow.id })
          : null
      };
    });
  }

  function collectionVideoDetail(collectionId, videoId) {
    const id = normalizeCollectionId(collectionId);
    const lookup = normalizeVideoId(videoId);
    return withCollectionRead(id, (db, collection) => {
      const projection = collectionVideoProjections(db);
      const video = resolveVideo(db, lookup, projection.catalog);
      if (!video?.id) throw httpError(404, "没有找到这个短视频");
      const current = collectionVideoRow(db, id, video.id, projection.video);
      if (!current) throw httpError(404, "这个短视频不在该清单中");
      const previous = db.prepare(`
        SELECT ${projection.candidate}, item.added_at AS collection_added_at
        FROM short_video_collection_items item
        JOIN short_video_catalog candidate ON candidate.id = item.video_id
        WHERE item.collection_id = ?
          AND (item.added_at, item.video_id) > (?, ?)
        ORDER BY item.added_at ASC, item.video_id ASC
        LIMIT 1
      `).get(id, current.collection_added_at, current.id);
      const next = db.prepare(`
        SELECT ${projection.candidate}, item.added_at AS collection_added_at
        FROM short_video_collection_items item
        JOIN short_video_catalog candidate ON candidate.id = item.video_id
        WHERE item.collection_id = ?
          AND (item.added_at, item.video_id) < (?, ?)
        ORDER BY item.added_at DESC, item.video_id DESC
        LIMIT 1
      `).get(id, current.collection_added_at, current.id);
      return {
        collection: publicCollection(collection),
        video: publicCollectionVideo(current),
        prevId: String(previous?.id || ""),
        nextId: String(next?.id || ""),
        prevVideo: previous ? publicCollectionVideo(previous) : null,
        nextVideo: next ? publicCollectionVideo(next) : null
      };
    });
  }

  function addCollectionVideo(collectionId, videoId) {
    const id = normalizeCollectionId(collectionId);
    const lookup = normalizeVideoId(videoId);
    return withDatabaseAccess((db) => writeTransaction(db, () => {
      requireCollectionForMembership(db, id);
      const video = requireVideo(db, lookup);
      const now = new Date().toISOString();
      const inserted = db.prepare(`
        INSERT OR IGNORE INTO short_video_collection_items (collection_id, video_id, added_at)
        VALUES (?, ?, ?)
      `).run(id, video.id, now);
      const added = Number(inserted.changes || 0) > 0;
      const addedAt = added
        ? now
        : String(db.prepare(`
          SELECT added_at FROM short_video_collection_items
          WHERE collection_id = ? AND video_id = ?
        `).get(id, video.id)?.added_at || "");
      if (added) {
        db.prepare(`
          UPDATE short_video_collections
          SET updated_at = ?
          WHERE id = ? AND local_user_id = ?
        `).run(now, id, LOCAL_SHORT_VIDEO_USER_ID);
      }
      return { added, collectionId: id, videoId: video.id, addedAt };
    }));
  }

  function removeCollectionVideo(collectionId, videoId) {
    const id = normalizeCollectionId(collectionId);
    const lookup = normalizeVideoId(videoId);
    return withDatabaseAccess((db) => writeTransaction(db, () => {
      requireCollectionForMembership(db, id);
      const video = requireVideo(db, lookup);
      const result = db.prepare(`
        DELETE FROM short_video_collection_items
        WHERE collection_id = ? AND video_id = ?
      `).run(id, video.id);
      const removed = Number(result.changes || 0) > 0;
      if (removed) {
        db.prepare(`
          UPDATE short_video_collections
          SET updated_at = ?
          WHERE id = ? AND local_user_id = ?
        `).run(new Date().toISOString(), id, LOCAL_SHORT_VIDEO_USER_ID);
      }
      return { removed, collectionId: id, videoId: video.id };
    }));
  }

  function withDatabaseAccess(work, db = database()) {
    const previousTimeout = Math.max(0, Number(db.prepare("PRAGMA busy_timeout").get()?.timeout || 0));
    db.exec(`PRAGMA busy_timeout = ${COLLECTION_BUSY_TIMEOUT_MS}`);
    try {
      return runBusyRetry(() => work(db), COLLECTION_BUSY_RETRY_ATTEMPTS);
    } catch (error) {
      throw publicCollectionError(error);
    } finally {
      db.exec(`PRAGMA busy_timeout = ${previousTimeout}`);
    }
  }

  function withCollectionRead(id, work) {
    return withDatabaseAccess((db) => {
      const { result, snapshot, collection } = readTransaction(db, () => {
        const revision = collectionReadRevision(db);
        const cached = collectionReadSnapshot;
        const matchingSnapshot = revision !== null && cached?.db === db && cached.revision === revision ? cached : null;
        const collection = matchingSnapshot?.rows.get(id) ?? requireCollection(db, id);
        const snapshot = revision === null ? null : matchingSnapshot ?? { db, revision, rows: new Map() };
        return { result: work(db, collection), snapshot, collection };
      });
      // Publish recency and summaries only after the read transaction succeeds.
      if (snapshot) {
        const { rows } = snapshot;
        rows.delete(id);
        rows.set(id, collection);
        if (rows.size > COLLECTION_READ_CACHE_MAX) rows.delete(rows.keys().next().value);
      }
      collectionReadSnapshot = snapshot;
      return result;
    });
  }

  function requireVideo(db, videoId) {
    const row = resolveVideo(db, videoId, "id");
    if (row) return row;
    throw httpError(404, "没有找到这个短视频");
  }

  function publicCollectionVideo(row = {}) {
    return {
      ...publicVideo(row),
      collectionAddedAt: String(row.collection_added_at || "")
    };
  }

  return Object.freeze({
    addCollectionVideo,
    collectionVideoDetail,
    createCollection,
    deleteCollection,
    listCollections,
    listCollectionVideos,
    readCollectionCreationReceipt,
    removeCollectionVideo,
    renameCollection
  });
}

export function normalizeCollectionName(value) {
  const name = String(value ?? "")
    .normalize("NFKC")
    .replace(/\s+/gu, " ")
    .trim();
  if (!name) throw httpError(400, "清单名称不能为空");
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(name)) throw httpError(400, "清单名称包含无效字符");
  if (Array.from(name).length > COLLECTION_NAME_MAX_LENGTH) {
    throw httpError(400, `清单名称不能超过 ${COLLECTION_NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

export function normalizedCollectionNameKey(value) {
  return normalizeCollectionName(value).toLowerCase();
}

export function encodeCollectionCursor({ addedAt = "", videoId = "" } = {}) {
  return Buffer.from(JSON.stringify([String(addedAt || ""), normalizeVideoId(videoId)]), "utf8").toString("base64url");
}

function decodeCollectionCursor(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw httpError(400, "清单分页游标无效");
  try {
    const decoded = Buffer.from(raw, "base64url");
    if (decoded.toString("base64url") !== raw) throw new Error("non-canonical cursor");
    const parsed = JSON.parse(decoded.toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) throw new Error("invalid cursor shape");
    const addedAt = String(parsed[0] ?? "");
    if (addedAt.length > 64 || /[\u0000-\u001f\u007f-\u009f]/u.test(addedAt)) throw new Error("invalid cursor timestamp");
    return { addedAt, videoId: normalizeVideoId(parsed[1]) };
  } catch (error) {
    if (error?.statusCode) throw error;
    throw httpError(400, "清单分页游标无效");
  }
}

function normalizeCollectionId(value) {
  const id = String(value ?? "").trim();
  if (!COLLECTION_ID_PATTERN.test(id) || COLLECTION_RESERVED_IDS.has(id.toLowerCase())) {
    throw httpError(400, "清单 ID 无效");
  }
  return id;
}

function normalizeVideoId(value) {
  const id = String(value ?? "").trim();
  if (!id || id.length > 200 || /[\u0000-\u001f\u007f-\u009f/\\]/u.test(id)) {
    throw httpError(400, "短视频 ID 无效");
  }
  return id;
}

function collectionById(db, id) {
  return publicCollection(requireCollection(db, id));
}

function readCollectionOverview(db) {
  return db.prepare(`
    SELECT
      collection.id,
      collection.name,
      collection.sort_order,
      collection.created_at,
      collection.updated_at,
      COUNT(video.id) AS item_count,
      COALESCE(MAX(CASE WHEN video.id IS NOT NULL THEN item.added_at ELSE '' END), '') AS latest_added_at
    FROM short_video_collections collection
    LEFT JOIN short_video_collection_items item ON item.collection_id = collection.id
    LEFT JOIN short_videos video ON video.id = item.video_id
    WHERE collection.local_user_id = ?
    GROUP BY collection.id
    ORDER BY collection.sort_order ASC, collection.created_at ASC, collection.id ASC
  `).all(LOCAL_SHORT_VIDEO_USER_ID);
}

function collectionReadRevision(db) {
  try {
    // Only ordinary main tables share this revision. An unqualified source
    // could otherwise resolve to a TEMP view backed by another database.
    const main = db.prepare(`
      WITH sources(name) AS (VALUES ('short_video_collections'), ('short_video_collection_items'), ('short_videos'))
      SELECT data_version, total_changes() AS changes,
             (SELECT schema_version FROM main.pragma_schema_version) AS schema_version
      FROM main.pragma_data_version
      WHERE (SELECT COUNT(*) FROM main.sqlite_schema
             WHERE name COLLATE NOCASE IN (SELECT name FROM sources)
               AND type = 'table' AND sql GLOB 'CREATE TABLE *') = 3
        AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema
                        WHERE name COLLATE NOCASE IN (SELECT name FROM sources) AND type IN ('table', 'view'))
        AND NOT EXISTS (SELECT 1 FROM main.sqlite_schema
                        WHERE name COLLATE NOCASE IN ('pragma_data_version', 'pragma_schema_version')
                          AND type IN ('table', 'view'))
    `).get();
    if ([main?.data_version, main?.changes, main?.schema_version].every(Number.isSafeInteger)) {
      return `${main.data_version}:${main.changes}:${main.schema_version}`;
    }
  } catch {
    // An unavailable stamp keeps the original live aggregate.
  }
  return null;
}

function requireCollectionForMembership(db, id) {
  // Membership writes return their own receipt. Checking ownership does not
  // require counting or joining all existing items under the writer lock.
  const row = db.prepare(`
    SELECT id, name, sort_order, created_at, updated_at
    FROM short_video_collections
    WHERE id = ? AND local_user_id = ?
  `).get(id, LOCAL_SHORT_VIDEO_USER_ID);
  if (!row) throw httpError(404, "没有找到这个清单");
}

function requireCollection(db, id) {
  const row = findCollection(db, id);
  if (row) return row;
  throw httpError(404, "没有找到这个清单");
}

function findCollection(db, id) {
  return db.prepare(`
    SELECT
      collection.id,
      collection.name,
      collection.sort_order,
      collection.created_at,
      collection.updated_at,
      COUNT(video.id) AS item_count,
      COALESCE(MAX(CASE WHEN video.id IS NOT NULL THEN item.added_at ELSE '' END), '') AS latest_added_at
    FROM short_video_collections collection
    LEFT JOIN short_video_collection_items item ON item.collection_id = collection.id
    LEFT JOIN short_videos video ON video.id = item.video_id
    WHERE collection.id = ? AND collection.local_user_id = ?
    GROUP BY collection.id
  `).get(id, LOCAL_SHORT_VIDEO_USER_ID);
}

function collectionVideoRow(db, collectionId, videoId, projection) {
  return db.prepare(`
    SELECT ${projection}, item.added_at AS collection_added_at
    FROM short_video_collection_items item
    JOIN short_video_catalog video ON video.id = item.video_id
    WHERE item.collection_id = ? AND item.video_id = ?
  `).get(collectionId, videoId);
}

function publicCollection(row = {}) {
  return {
    id: String(row.id || ""),
    name: String(row.name || ""),
    itemCount: Math.max(0, Number(row.item_count || 0)),
    latestAddedAt: String(row.latest_added_at || ""),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || "")
  };
}

function readTransaction(db, work) {
  beginTransaction(db, "BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    rollback(db);
    throw error;
  }
}

function writeTransaction(db, work) {
  beginTransaction(db, "BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    rollback(db);
    throw error;
  }
}

function beginTransaction(db, statement) {
  try {
    db.exec(statement);
  } catch (error) {
    if (db.isTransaction) rollback(db);
    throw error;
  }
}

function publicCollectionError(error) {
  if (isSqliteBusy(error)) {
    const busy = httpError(503, "短视频数据库正忙，请稍后重试");
    busy.retryable = true;
    return busy;
  }
  const message = String(error?.message || error || "");
  if (/UNIQUE constraint failed: short_video_collections\.local_user_id, short_video_collections\.normalized_name/i.test(message)) {
    return httpError(409, "已经有同名清单");
  }
  return error;
}

function isSqliteBusy(error) {
  return Number(error?.errcode) === 5
    || Number(error?.errno) === 5
    || String(error?.code || "").toUpperCase() === "SQLITE_BUSY"
    || /database is locked|database table is locked|SQLITE_BUSY/i.test(String(error?.message || error || ""));
}

function clampInteger(value, fallback, min, max) {
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function rollback(db) {
  try {
    db.exec("ROLLBACK");
  } catch {}
}
