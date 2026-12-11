import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { localImageDiskIdentity } from "../../../platform/server/local-image-read-queue.js";
import { DEFAULT_MAX_COVER_BYTES, extractCoverFrame, extractCoverFrameAsync } from "../../../../lib/cover-frame.js";
import { authorFacet, authorFacetPage, followingAuthorFacet, parseAuthorProfileHistory, prepareAuthorMentionQuery, searchAuthorFacet } from "./author-facets.js";
import { ensureAuthorFacetIndex } from "./author-facet-index.js";
import { createShortVideoAuthorCleanupService } from "./author-cleanup-service.js";
import { createShortVideoAuthorDeleteService } from "./author-delete-service.js";
import { LOCAL_SHORT_VIDEO_USER_ID } from "./constants.js";
import { ensureShortVideoRecommendationIndex, readShortVideoRecommendationRows } from "./recommendation-query.js";
import { createShortVideoCommentsRepository } from "./comments-repository.js";
import { createShortVideoCollectionsRepository } from "./collections-repository.js";
import { createShortVideoCoverDatabase, defaultShortVideoCoverDbPath, SHORT_VIDEO_COVER_GENERATION_VERSION, SQLITE_SHORT_VIDEO_COVER_SOURCE } from "./cover-database.js";
import { createShortVideoCoverStorageService } from "./cover-storage-service.js";
import { createShortVideoDeleteJobService, SHORT_VIDEO_DELETE_QUARANTINE_DIR } from "./delete-job-service.js";
import {
  readDownloadManagerChangeBatch, installDownloadManagerBatchScope,
  commitDownloadManagerChangeCursor, emptyDownloadManagerChangeResult
} from "./download-manager-change-journal.js";
import {
  syncDownloadManagerProfiles,
  syncDownloadManagerSourceMemberships
} from "./download-manager-metadata-sync.js";
import {
  createShortVideoImportItemMapper,
  douyinUserUrl,
  normalizedDouyinShareUrl,
  normalizedDouyinUserUrl
} from "./import-item-mapper.js";
import { boundedRelatedEngagementCandidates, createShortVideoListPageQueries, indexedRelatedCandidates } from "./list-page-queries.js";
import { shortVideoLibraryInsights } from "./library-insights.js";
import { createShortVideoNavigationQueries, SHORT_VIDEO_NAVIGATION_CURSOR_COLUMNS } from "./navigation-queries.js";
import {
  createShortVideoPublicVideoMapper,
  shortVideoMediaUrl,
  shortVideoMediaVersion,
  shortVideoStatisticsKnown
} from "./public-video-mapper.js";
import {
  ensureShortVideoColumns,
  ensureShortVideoCollectionSchema,
  ensureShortVideoSearchIndex,
  hasCanonicalShortVideoSearchIndex,
  recreateShortVideoCatalogView,
  refreshShortVideoAuthorFollowingFlags,
  refreshShortVideoRelationshipFlags
} from "./schema.js";
import {
  actualVideoQualityWhere,
  escapeLike,
  formatSuggestionCount,
  isShortVideoTrigramLiteral,
  normalizeMediaFilter,
  normalizeSourceFilter,
  shortVideoFtsMatchQuery,
  shortVideoMediaWhere,
  videoFilter
} from "./query-contract.js";
import { queryShortVideoStats } from "./stats-query.js";
import { readCachedShortVideoSuggestions } from "./suggestion-cache.js";
import { normalizedWatchTimestamp, watchReceiptFromDatabase } from "./watch-history.js";
const VIDEO_EXTS = new Set([".mp4", ".m4v", ".mov", ".webm"]);
const DEFAULT_LIMIT = 72;
const MAX_LIMIT = 300;
const DETAIL_NEIGHBOR_LIMIT = 6;
const DEFAULT_COVER_GENERATE_LIMIT = 0;
const DEFAULT_DOWNLOAD_MANAGER_STATS_BACKFILL_LIMIT = 50000;
const DOWNLOAD_MANAGER_BACKFILL_CHUNK_SIZE = 500;
const DOWNLOAD_MANAGER_GALLERY_IMPORT_VERSION = "4";
const SHORT_VIDEO_SCHEMA_VERSION = "20260825-profile-history-14";
const NORMALIZED_SCHEMA_VERSION = "2";
const LIST_VIDEO_COLUMNS = [
  "id",
  "aweme_id",
  "owner_user_id",
  "origin",
  "status",
  "visibility",
  "media_type",
  "library_liked",
  "title",
  "description",
  "tags_json",
  "author_sec_uid",
  "author_uid",
  "author_name",
  "author_avatar_url",
  "author_profile_url",
  "author_unique_id",
  "author_short_id",
  "author_signature",
  "author_ip_location",
  "author_follower_count",
  "author_following_count",
  "author_total_favorited",
  "author_aweme_count",
  "author_favoriting_count",
  "author_gender",
  "author_age",
  "author_verification",
  "author_profile_collected_at",
  "author_following",
  "author_deleted",
  "published_at",
  "liked_at",
  "duration_ms",
  "width",
  "height",
  "actual_width",
  "actual_height",
  "actual_bit_rate",
  "actual_codec",
  "actual_frame_rate",
  "actual_pixels",
  "actual_long_edge",
  "actual_probed_at",
  "actual_probe_error",
  "digg_count",
  "comment_count",
  "collect_count",
  "share_count",
  "play_count",
  "user_like_active",
  "user_like_source",
  "user_like_baseline_active",
  "user_collect_active",
  "user_collect_source",
  "user_dislike_active",
  "user_dislike_source",
  "recommendation_score",
  "recommendation_author_rank",
  "recommendation_order_score",
  "watch_progress_ms",
  "watch_completed_count",
  "last_watched_at",
  "share_url",
  "CASE WHEN media_type = 'gallery' THEN metadata_json ELSE '{}' END AS metadata_json",
  "sound_key",
  "sound_id",
  "sound_title",
  "sound_author",
  "sound_cover_url",
  "sound_preview_url",
  "sound_local_available",
  "source_path",
  "cover_path",
  "cover_source",
  "mtime_ms",
  "file_name",
  "relative_path",
  "size_bytes"
].join(", ");
const DETAIL_VIDEO_COLUMNS = `${LIST_VIDEO_COLUMNS}, is_liked, liked_sort_at, liked_sort_time, create_time, imported_at, updated_at`;
const {
  authorDeletedVideoTotal,
  authorVideoCount,
  decodeShortVideoListCursor,
  fastDeletedAuthorVideoPage,
  fastFilteredVideoPage,
  fastFtsPublishedRows,
  fastHistoryVideoPage,
  fastPublishedVideoPage,
  fastShortQueryVideoPage,
  fastTopicSoundLikesRows,
  fastSourceTotalCacheKey,
  shortVideoRelationshipTotal
} = createShortVideoListPageQueries({ listVideoColumns: LIST_VIDEO_COLUMNS });
const { publicVideo, publicVideoMedia } = createShortVideoPublicVideoMapper({
  clampInt,
  optionalInteger,
  parseJsonArray,
  parseJsonObject
});
const {
  adjacentOrder,
  adjacentRow,
  adjacentRows,
  fastHistoryAdjacentRows,
  fastLikedAdjacentRows,
  fastMetricAdjacentRows,
  fastPublishedAdjacentRows
} = createShortVideoNavigationQueries({
  listVideoColumns: LIST_VIDEO_COLUMNS,
  normalizeSort,
  statisticsKnown: shortVideoStatisticsKnown
});
const {
  downloadManagerRowToItem,
  parseGalleryDirectory,
  parseVideoFile
} = createShortVideoImportItemMapper({
  hashText,
  optionalInteger,
  parseJsonObject,
  safeStat
});
export function createShortVideoStore(options = {}) {
  const dbPath = options.dbPath;
  const skipStartupMaintenance = Boolean(options.skipStartupMaintenance);
  const trustExplicitInvalidation = Boolean(options.trustExplicitInvalidation);
  const trustWatchAcceptedAt = Boolean(options.trustWatchAcceptedAt);
  const readOnly = Boolean(options.readOnly);
  const busyTimeoutMs = clampInt(options.busyTimeoutMs, 10000, 1, 60000);
  const downloadManagerDbPath = String(options.downloadManagerDbPath || "").trim();
  const roots = normalizeRoots(options.roots || []);
  const ffmpegPath = options.ffmpegPath || "ffmpeg";
  const coverCacheDir = options.coverCacheDir || path.join(path.dirname(dbPath || "."), "short-video-covers");
  const coverDbPath = options.coverDbPath || defaultShortVideoCoverDbPath(dbPath);
  const coverBlobDatabase = createShortVideoCoverDatabase({ dbPath: coverDbPath });
  const coverStorage = createShortVideoCoverStorageService({
    coverDatabase: coverBlobDatabase,
    coverDbPath,
    legacyCoverDir: coverCacheDir,
    onCatalogChanged: recreateShortVideoCatalogView
  });
  const coverMaxBytes = clampInt(options.coverMaxBytes, DEFAULT_MAX_COVER_BYTES, 64 * 1024, 16 * 1024 * 1024);
  const coverGenerateLimit = clampInt(options.coverGenerateLimit, DEFAULT_COVER_GENERATE_LIMIT, 0, MAX_LIMIT);
  if (!dbPath) throw new Error("short video dbPath is required");
  let db = null;
  const videoFileIdStatements = new WeakMap();
  const {
    createLocalComment,
    deleteLocalComment,
    importRemoteComments,
    localComments
  } = createShortVideoCommentsRepository({
    database: databaseOrOpen,
    resolveVideo: (database, id) => videoCatalogRowByAnyId(database, id, "id")
  });
  const collections = createShortVideoCollectionsRepository({
    database: databaseOrOpen,
    readCreationDatabase(work) {
      if (db) return work(db);
      if (!fs.existsSync(dbPath)) return work(null);
      // Receipt lookup can be the first request after restarting with an older catalog.
      const reader = new DatabaseSync(dbPath, { readOnly: true });
      try { return work(reader); }
      finally { reader.close(); }
    },
    publicVideo,
    resolveVideo: videoCatalogRowByAnyId,
    runBusyRetry: runSqliteBusyRetry
  });
  const deleteJobs = readOnly ? null : createShortVideoDeleteJobService({
    database: databaseOrOpen,
    roots,
    coverCacheDir,
    deferCleanup: Boolean(options.deferDeleteCleanup),
    deleteRows: deleteShortVideoRows,
    deleteStoredCovers: (videoIds, receipt) => coverBlobDatabase.removeMany(videoIds, receipt),
    displayPath: shortVideoRelativePath,
    removeEmptyParents: removeEmptyShortVideoParents,
    resolveGroupRows: (database, groupDir) => database.prepare(`
      SELECT *
      FROM short_videos
      WHERE COALESCE(NULLIF(source_path, ''), '') <> ''
    `).all().filter((item) => shortVideoManagedParentDir(item.source_path || "") === groupDir)
  });
  const authorCleanup = createShortVideoAuthorCleanupService({ database: databaseOrOpen, deleteVideos: (...args) => deleteVideos(...args) });
  const authorDelete = createShortVideoAuthorDeleteService({
    database: databaseOrOpen,
    deleteVideos: (...args) => deleteVideos(...args),
    roots
  });
  function database() {
    if (!db) {
      if (!readOnly) fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const opened = new DatabaseSync(dbPath, { readOnly });
      try {
        opened.exec(`
          PRAGMA busy_timeout = ${busyTimeoutMs};
          PRAGMA foreign_keys = ON;
          PRAGMA mmap_size = 268435456;
          PRAGMA cache_size = -65536;
          PRAGMA temp_store = MEMORY;
          ${readOnly ? "PRAGMA query_only = ON;" : ""}
        `);
        const currentSchema = isCurrentShortVideoSchema(opened);
        if (readOnly && !currentSchema) {
          throw new Error("short video database schema is unavailable");
        } else if (!currentSchema) {
          ensureSchema(opened, coverCacheDir);
          migrateNativeUserActionOwnershipV13(opened);
          opened.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('schema_version', ?)")
            .run(SHORT_VIDEO_SCHEMA_VERSION);
        } else if (!skipStartupMaintenance) {
          recreateShortVideoCatalogView(opened);
        }
        if (!readOnly) opened.exec(`
          CREATE TABLE IF NOT EXISTS short_video_collection_creation_receipts (
            owner TEXT NOT NULL,
            idempotency_key TEXT NOT NULL,
            requested_name TEXT NOT NULL,
            collection_id TEXT NOT NULL,
            PRIMARY KEY(owner, idempotency_key)
          );
          CREATE INDEX IF NOT EXISTS idx_short_videos_owner_visibility
            ON short_videos(owner_user_id, visibility);
          CREATE INDEX IF NOT EXISTS idx_short_videos_author_facet
            ON short_videos(
              visibility,
              author_sec_uid,
              author_name,
              owner_user_id,
              author_avatar_url,
              cover_path,
              mtime_ms,
              id
            );
          CREATE INDEX IF NOT EXISTS idx_short_videos_summary
            ON short_videos(visibility, author_sec_uid, author_name, size_bytes, duration_ms); CREATE INDEX IF NOT EXISTS idx_short_videos_size ON short_videos(visibility, size_bytes DESC, liked_at DESC, id DESC);
          CREATE INDEX IF NOT EXISTS idx_short_videos_distribution
            ON short_videos(visibility, media_type, actual_pixels, digg_count, id);
          CREATE INDEX IF NOT EXISTS idx_short_videos_media_digg
            ON short_videos(media_type, visibility, digg_count DESC, liked_at DESC, id DESC);
          CREATE INDEX IF NOT EXISTS idx_short_videos_smooth_digg
            ON short_videos(digg_count DESC, liked_at DESC, id DESC)
            WHERE visibility = 'local_only'
              AND media_type = 'video'
              AND actual_long_edge >= 2160
              AND source_path <> '';
          CREATE INDEX IF NOT EXISTS idx_short_videos_following_media_digg
            ON short_videos(author_following, media_type, visibility, digg_count DESC, liked_at DESC, id DESC);
          CREATE INDEX IF NOT EXISTS idx_short_videos_following_media_published
            ON short_videos(author_following, media_type, visibility, published_at DESC, liked_at DESC, id DESC);
          CREATE INDEX IF NOT EXISTS idx_short_videos_following_stats
            ON short_videos(owner_user_id, visibility, is_liked, aweme_id, id);
          CREATE INDEX IF NOT EXISTS idx_short_video_assets_type_video
            ON short_video_assets(asset_type, video_id);
          CREATE INDEX IF NOT EXISTS idx_short_video_stats_engagement
            ON short_video_stats(digg_count DESC, comment_count DESC, video_id);
          CREATE INDEX IF NOT EXISTS idx_short_video_follows_active_recent
            ON short_video_follows(local_user_id, active, followed_at DESC, target_user_id);
          CREATE INDEX IF NOT EXISTS idx_short_video_watch_history_recent_video
            ON short_video_watch_history(local_user_id, last_watched_at DESC, video_id);
          CREATE INDEX IF NOT EXISTS idx_short_video_collections_user_order
            ON short_video_collections(local_user_id, sort_order, created_at, id);
          CREATE INDEX IF NOT EXISTS idx_short_video_collection_items_page
            ON short_video_collection_items(collection_id, added_at DESC, video_id DESC);
          CREATE INDEX IF NOT EXISTS idx_short_video_collection_items_video
            ON short_video_collection_items(video_id);
          CREATE TABLE IF NOT EXISTS short_video_playback_issues (
            video_id TEXT PRIMARY KEY,
            reason TEXT NOT NULL DEFAULT '',
            occurrences INTEGER NOT NULL DEFAULT 1,
            first_reported_at TEXT NOT NULL DEFAULT '',
            last_reported_at TEXT NOT NULL DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1
          );
          CREATE INDEX IF NOT EXISTS idx_short_video_playback_issues_active_recent
            ON short_video_playback_issues(active, last_reported_at DESC, video_id);
        `);
        if (!readOnly) {
          ensureAuthorFacetIndex(opened);
          ensureShortVideoRecommendationIndex(opened);
        }
        if (!skipStartupMaintenance) cleanupSupersededFfmpegCovers(opened, coverCacheDir);
        db = opened;
        if (!readOnly) deleteJobs.initialize(opened);
        if (!skipStartupMaintenance) coverStorage.reconcile(opened);
      } catch (error) {
        db = null;
        try {
          opened.close();
        } catch {}
        throw error;
      }
    }
    return db;
  }

  function warm(options = {}) {
    const database = databaseOrOpen();
    const recent = database.prepare(`
      SELECT video_id AS id
      FROM short_video_watch_history
      WHERE local_user_id = ?
      ORDER BY last_watched_at DESC
      LIMIT 1
    `).get(LOCAL_SHORT_VIDEO_USER_ID);
    const latest = database.prepare(`
      SELECT id
      FROM short_videos
      WHERE visibility = 'local_only'
      ORDER BY published_at DESC, liked_at DESC, id DESC
      LIMIT 1
    `).get();
    const candidateIds = [...new Set([recent?.id, latest?.id].map((id) => String(id || "").trim()).filter(Boolean))];
    for (const id of candidateIds) {
      videoDetail(id, {
        searchParams: new URLSearchParams({
          source: "all",
          sort: "published",
          neighbors: "2",
          metadata: "0"
        })
      });
    }
    listVideos({
      searchParams: new URLSearchParams({
        source: "liked",
        sort: "published",
        limit: "42",
        facets: "0",
        stats: "0"
      })
    });
    cachedSummary();
    cachedAuthorFacet(database);
    cachedFollowingAuthorFacet(database);
    if (options.recommendations) {
      recommendedVideoIds(database, {
        q: "",
        topic: "",
        sound: "",
        soundKey: "",
        author: "",
        media: "all",
        quality: "all"
      });
    }
    return true;
  }

  function close() {
    let deleteJobsClosed = true;
    let databaseClosed = true;
    try {
      deleteJobsClosed = deleteJobs?.close(db) !== false;
    } catch {
      deleteJobsClosed = false;
    }
    if (!deleteJobsClosed) return false;
    if (db) {
      try {
        db.close();
      } catch {
        databaseClosed = false;
      }
    }
    db = null;
    coverBlobDatabase.close();
    catalogCache.key = null;
    catalogCache.summary = null;
    catalogCache.likeDistribution = null;
    catalogCache.authors = null;
    catalogCache.followingAuthors = null;
    authorFacetDirectory = null;
    catalogCache.sourceTotals.clear();
    recommendationCache = { key: "", ids: [] };
    explicitCatalogStamp = "";
    return databaseClosed;
  }

  function beginClose() {
    return deleteJobs?.beginClose() || Promise.resolve();
  }

  function deleteAuthorRecord(secUid) {
    const result = authorDelete.deleteRecord(secUid);
    catalogCache.key = null;
    catalogCache.summary = null;
    catalogCache.authors = null;
    catalogCache.followingAuthors = null;
    return result;
  }

  // 列表的 summary() 与 authorFacet() 每次分页都会重算（聚合 + GROUP BY），
  // 但二者只在入库（scan / importDownloadManagerDb）改变行集合时才会变化。
  // 用 scanned_at + download_manager_imported_at 两个 meta 戳做缓存键：
  // scan 写入 scanned_at、import 写入 download_manager_imported_at，自动失效，零额外查询。
  const catalogCache = { key: null, summary: null, likeDistribution: null, likeDistributionKey: "", authors: null, followingAuthors: null, sourceTotals: new Map() };
  let authorFacetDirectory = null;
  let recommendationRevision = 0;
  let recommendationCache = { key: "", ids: [] };
  let explicitCatalogStamp = "";
  function ensureCatalogCacheKey(key) {
    if (catalogCache.key === key) return;
    catalogCache.key = key;
    catalogCache.summary = null;
    catalogCache.likeDistribution = null;
    catalogCache.likeDistributionKey = "";
    catalogCache.authors = null;
    catalogCache.followingAuthors = null;
    catalogCache.sourceTotals.clear();
  }
  function catalogStamp() {
    const database = databaseOrOpen();
    const liveStamp = `${metaValue(database, "scanned_at")}::${metaValue(database, "download_manager_imported_at")}::${metaValue(database, "download_manager_following_imported_at")}::${metaValue(database, "deleted_at")}`;
    if (!trustExplicitInvalidation) return liveStamp;
    if (!explicitCatalogStamp) explicitCatalogStamp = liveStamp;
    return explicitCatalogStamp;
  }
  function likeDistributionStamp(database, catalogKey = catalogStamp()) {
    const latestAction = database.prepare(`
      SELECT MAX(updated_at) AS value
      FROM short_video_user_actions
      WHERE local_user_id = ?
    `).get(LOCAL_SHORT_VIDEO_USER_ID)?.value || "";
    const latestWatch = database.prepare(`
      SELECT last_watched_at AS value
      FROM short_video_watch_history
      WHERE local_user_id = ?
      ORDER BY last_watched_at DESC
      LIMIT 1
    `).get(LOCAL_SHORT_VIDEO_USER_ID)?.value || "";
    let managerStamp = "";
    try {
      const stat = downloadManagerDbPath ? fs.statSync(downloadManagerDbPath) : null;
      managerStamp = stat ? `${stat.size}:${stat.mtimeMs}` : "";
    } catch {}
    return `${catalogKey}::${latestAction}::${latestWatch}::${managerStamp}`;
  }
  function cachedSummary() {
    const key = catalogStamp();
    ensureCatalogCacheKey(key);
    if (catalogCache.key === key && catalogCache.summary) return catalogCache.summary;
    const result = summary();
    catalogCache.summary = result;
    return result;
  }
  function cachedAuthorFacet(database) {
    const key = catalogStamp();
    ensureCatalogCacheKey(key);
    if (catalogCache.key === key && catalogCache.authors) return catalogCache.authors;
    const result = prepareAuthorSearchIndex(authorFacet(database));
    catalogCache.authors = result;
    return result;
  }

  function cachedFollowingAuthorFacet(database) {
    const key = catalogStamp();
    ensureCatalogCacheKey(key);
    if (catalogCache.key === key && catalogCache.followingAuthors) return catalogCache.followingAuthors;
    const result = prepareAuthorSearchIndex(followingAuthorFacet(database));
    catalogCache.followingAuthors = result;
    return result;
  }

  function prepareAuthorSearchIndex(authors = []) {
    for (const author of authors) {
      Object.defineProperty(author, "_searchText", {
        configurable: true,
        enumerable: false,
        value: `${author.name || ""} ${(author.nameHistory || []).map((item) => item.name).join(" ")} ${author.secUid || ""} ${author.uniqueId || ""} ${author.id || ""}`.toLocaleLowerCase("zh-CN")
      });
    }
    return authors;
  }

  function recommendedVideoIds(database, filter = {}) {
    const cacheKey = `${catalogStamp()}::${recommendationRevision}::${filter.q || ""}::${filter.topic || ""}::${filter.sound || ""}::${filter.author || "all"}::${filter.media || "all"}::${filter.quality || "all"}`;
    if (recommendationCache.key === cacheKey) return recommendationCache.ids;
    const where = ["v.visibility = 'local_only'"];
    const args = [];
    if (filter.q) {
      const ftsQuery = shortVideoFtsMatchQuery(filter.q);
      if (ftsQuery) {
        where.push(`v.id IN (
          SELECT video_id FROM short_video_search WHERE short_video_search MATCH ?
        )`);
        args.push(ftsQuery);
      } else {
        const like = `%${escapeLike(filter.q)}%`;
        where.push(`(
          v.id IN (
            SELECT video_id
            FROM short_video_search
            WHERE title LIKE ? ESCAPE '\\' OR
              description LIKE ? ESCAPE '\\' OR
              author_name LIKE ? ESCAPE '\\' OR
              aweme_id LIKE ? ESCAPE '\\' OR
              tags_text LIKE ? ESCAPE '\\'
          )
        )`);
        args.push(like, like, like, like, like);
      }
    }
    if (filter.topic) {
      where.push("v.id IN (SELECT video_id FROM short_video_topics WHERE topic_key = LOWER(?))");
      args.push(filter.topic);
    }
    if (filter.soundKey) {
      where.push("v.id IN (SELECT video_id FROM short_video_sounds WHERE sound_key = ?)");
      args.push(filter.soundKey);
    }
    if (filter.author && filter.author !== "all") {
      if (filter.author.startsWith("name:")) {
        where.push("v.author_name = ?");
        args.push(filter.author.slice(5));
      } else {
        where.push("v.author_sec_uid = ?");
        args.push(filter.author);
      }
    }
    if (filter.media && filter.media !== "all") {
      where.push(shortVideoMediaWhere(filter.media, "v."));
    }
    const qualityWhere = actualVideoQualityWhere(filter.quality, "v.");
    if (qualityWhere) {
      if (filter.quality === "unknown") where.push(shortVideoMediaWhere("video", "v."));
      where.push(qualityWhere);
    }
    const rows = readShortVideoRecommendationRows(database, where, args);
    recommendationCache = {
      key: cacheKey,
      ids: rows.map((row) => String(row.id || "")).filter(Boolean)
    };
    return recommendationCache.ids;
  }

  function invalidateRecommendationCache() {
    recommendationRevision += 1;
    recommendationCache = { key: "", ids: [] };
  }

  function recommendedAdjacentRow(database, row, direction, includeAllColumns, filter, fallbackOrder) {
    const ids = recommendedVideoIds(database, filter);
    const currentIndex = ids.indexOf(String(row?.id || ""));
    if (currentIndex < 0) {
      return adjacentRow(database, row, direction, fallbackOrder, includeAllColumns, filter);
    }
    const targetId = ids[currentIndex + (direction > 0 ? 1 : -1)];
    if (!targetId) return null;
    const select = includeAllColumns ? "*" : "id";
    return database.prepare(`SELECT ${select} FROM short_video_catalog WHERE id = ?`).get(targetId) || null;
  }

  function recommendedAdjacentRows(database, row, direction, includeAllColumns, filter, fallbackOrder, limit = 1) {
    const ids = recommendedVideoIds(database, filter);
    const currentIndex = ids.indexOf(String(row?.id || ""));
    if (currentIndex < 0) {
      return adjacentRows(database, row, direction, fallbackOrder, includeAllColumns, filter, limit);
    }
    const neighborIds = direction > 0
      ? ids.slice(currentIndex + 1, currentIndex + 1 + limit)
      : ids.slice(Math.max(0, currentIndex - limit), currentIndex).reverse();
    if (!neighborIds.length) return [];
    const select = includeAllColumns ? "*" : "id";
    const placeholders = neighborIds.map(() => "?").join(", ");
    const rows = database.prepare(`SELECT ${select} FROM short_video_catalog WHERE id IN (${placeholders})`).all(...neighborIds);
    const byId = new Map(rows.map((item) => [String(item.id || ""), item]));
    return neighborIds.map((id) => byId.get(id)).filter(Boolean);
  }

  function facets() {
    const authorPage = listAuthors({
      searchParams: new URLSearchParams({ limit: "96", offset: "0" })
    });
    return {
      summary: cachedSummary(),
      authors: authorPage.authors,
      authorsTotal: authorPage.total,
      authorsTruncated: authorPage.hasMore
    };
  }

  function listAuthors(urlOrOptions = {}) {
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const query = String(params.get("q") || params.get("query") || "").trim().slice(0, 120);
    const scope = String(params.get("scope") || "all").trim().toLowerCase() === "following" ? "following" : "all";
    const authorSort = normalizeAuthorSort(params.get("sort"));
    const authorFilter = normalizeAuthorFilter(params.get("filter"));
    const limit = clampInt(params.get("limit"), 96, 1, 240);
    const offset = clampInt(params.get("offset"), 0, 0, 1000000);
    const normalizedQuery = query.toLocaleLowerCase("zh-CN");
    const database = databaseOrOpen();
    if (readOnly && scope === "all" && !query && !catalogCache.authors) {
      const page = authorFacetPage(database, authorFacetDirectory, { filter: authorFilter, offset, limit });
      if (page) {
        authorFacetDirectory = page.directory;
        return {
          query, scope, sort: "count", filter: authorFilter,
          scopeTotal: page.scopeTotal, unlikedTotal: 0, bannedTotal: page.bannedTotal,
          total: page.total, limit, offset,
          hasMore: offset + page.authors.length < page.total,
          authors: page.authors
        };
      }
    }
    const scopedAuthors = scope === "following"
      ? cachedFollowingAuthorFacet(database)
      : cachedAuthorFacet(database);
    const scopeTotal = scopedAuthors.length;
    const bannedTotal = scopedAuthors.filter((author) => author.accountStatus === "banned").length;
    const unlikedTotal = scope === "following"
      ? scopedAuthors.filter((author) => Number(author.likedCount || 0) === 0).length
      : 0;
    const matchedAuthors = normalizedQuery
      ? scopedAuthors.filter((author) => author._searchText.includes(normalizedQuery))
      : [...scopedAuthors];
    const filteredAuthors = authorFilter === "banned"
      ? matchedAuthors.filter((author) => author.accountStatus === "banned")
      : scope === "following" && authorFilter === "unliked"
        ? matchedAuthors.filter((author) => Number(author.likedCount || 0) === 0)
        : matchedAuthors;
    if (scope === "following") filteredAuthors.sort(authorComparator(authorSort));
    const authors = filteredAuthors.slice(offset, offset + limit);
    return {
      query,
      scope,
      sort: scope === "following" ? authorSort : "count",
      filter: authorFilter,
      scopeTotal,
      unlikedTotal,
      bannedTotal,
      total: filteredAuthors.length,
      limit,
      offset,
      hasMore: offset + authors.length < filteredAuthors.length,
      authors
    };
  }

  function searchAuthors(query, limit = 6) {
    const value = String(query || "").trim().slice(0, 120);
    if (!value) return { authors: [], total: 0, hasMore: false };
    const normalizedQuery = value.toLocaleLowerCase("zh-CN");
    const matchedAuthors = prepareAuthorSearchIndex(searchAuthorFacet(databaseOrOpen(), value))
      .filter((author) => author._searchText.includes(normalizedQuery));
    const authors = matchedAuthors.slice(0, limit);
    return {
      authors,
      total: matchedAuthors.length,
      hasMore: authors.length < matchedAuthors.length
    };
  }

  function resolveAuthorMention(value) {
    const mention = String(value || "").trim().replace(/^@+\s*/u, "").trim().slice(0, 120);
    if (!mention) return null;
    const normalizedMention = mention.replace(/[-‐‑‒–—―_·•.。]+$/gu, "").trim();
    const exactSecUid = /^MS4wLjAB[A-Za-z0-9_-]+$/u.test(mention);
    const database = databaseOrOpen();
    const countSql = exactSecUid
      ? "0"
      : `(
          SELECT COUNT(*)
          FROM short_videos videos
          WHERE videos.visibility = 'local_only'
            AND (
              videos.owner_user_id = users.id
              OR (COALESCE(videos.owner_user_id, '') = '' AND videos.author_sec_uid = users.sec_uid)
            )
        )`;
    const matchSql = exactSecUid
      ? "users.sec_uid = ? AND users.sec_uid <> ''"
      : `(
          users.nickname = ? COLLATE NOCASE
          OR users.unique_id = ? COLLATE NOCASE
          OR users.short_id = ?
          OR users.sec_uid = ?
          OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(users.nickname_history_json) THEN users.nickname_history_json ELSE '[]' END) name_history
            WHERE TRIM(CAST(json_extract(name_history.value, '$.value') AS TEXT)) = ? COLLATE NOCASE)
          OR RTRIM(TRIM(users.nickname), '-‐‑‒–—―_·•.。 ') = ? COLLATE NOCASE
        )`;
    const orderSql = exactSecUid
      ? ""
      : `ORDER BY
          CASE
            WHEN users.nickname = ? COLLATE NOCASE THEN 0
            WHEN users.unique_id = ? COLLATE NOCASE THEN 1
            WHEN users.short_id = ? THEN 2
            WHEN users.sec_uid = ? THEN 3
            WHEN EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(users.nickname_history_json) THEN users.nickname_history_json ELSE '[]' END) name_history
              WHERE TRIM(CAST(json_extract(name_history.value, '$.value') AS TEXT)) = ? COLLATE NOCASE) THEN 4
            WHEN RTRIM(TRIM(users.nickname), '-‐‑‒–—―_·•.。 ') = ? COLLATE NOCASE THEN 5
            ELSE 5
          END,
          count DESC,
          users.profile_collected_at DESC`;
    const queryArgs = exactSecUid
      ? [LOCAL_SHORT_VIDEO_USER_ID, mention]
      : [
          LOCAL_SHORT_VIDEO_USER_ID,
          mention, mention, mention, mention, mention, normalizedMention,
          mention, mention, mention, mention, mention, normalizedMention
        ];
    const sql = `
      SELECT
        users.id,
        users.sec_uid AS secUid,
        users.uid,
        users.nickname AS name,
        users.avatar_url AS avatarUrl,
        users.profile_url AS profileUrl,
        users.unique_id AS uniqueId,
        users.short_id AS shortId,
        users.signature,
        users.ip_location AS ipLocation,
        users.follower_count AS followerCount,
        users.following_count AS followingCount,
        users.total_favorited AS totalFavorited,
        users.nickname_history_json AS nameHistoryJson,
        users.total_favorited_history_json AS totalFavoritedHistoryJson,
        users.aweme_count AS awemeCount,
        users.favoriting_count AS favoritingCount,
        users.gender,
        users.age,
        users.verification,
        users.profile_collected_at AS profileCollectedAt,
        users.account_status AS accountStatus,
        users.account_status_reason AS accountStatusReason,
        users.account_status_detected_at AS accountStatusDetectedAt,
        EXISTS (
          SELECT 1
          FROM short_video_follows follows
          WHERE follows.local_user_id = ?
            AND follows.target_user_id = users.id
            AND follows.active = 1
        ) AS following,
        ${countSql} AS count
      FROM short_video_users users
      WHERE users.platform = 'douyin'
        AND ${matchSql}
      ${orderSql}
      LIMIT 1
    `;
    const statement = exactSecUid ? database.prepare(sql) : prepareAuthorMentionQuery(database, sql, countSql, queryArgs);
    const row = statement.get(...queryArgs);
    if (!row?.secUid) return null;
    if (exactSecUid) row.count = authorVideoCount(database, row.secUid);
    return {
      id: row.id || "",
      secUid: row.secUid || "",
      uid: row.uid || "",
      name: row.name || mention,
      avatarUrl: row.avatarUrl || "",
      profileUrl: row.profileUrl || normalizedDouyinUserUrl("", row.secUid),
      uniqueId: row.uniqueId || "",
      shortId: row.shortId || "",
      signature: row.signature || "",
      ipLocation: row.ipLocation || "",
      followerCount: optionalInteger(row.followerCount),
      followingCount: optionalInteger(row.followingCount),
      totalFavorited: optionalInteger(row.totalFavorited),
      nameHistory: parseAuthorProfileHistory(row.nameHistoryJson, { field: "name" }),
      totalFavoritedHistory: parseAuthorProfileHistory(row.totalFavoritedHistoryJson, { numeric: true, field: "value" }),
      awemeCount: optionalInteger(row.awemeCount),
      favoritingCount: optionalInteger(row.favoritingCount),
      gender: optionalInteger(row.gender),
      age: optionalInteger(row.age),
      verification: row.verification || "",
      profileCollectedAt: row.profileCollectedAt || "",
      accountStatus: row.accountStatus === "banned" ? "banned" : "active",
      accountStatusReason: row.accountStatusReason || "",
      accountStatusDetectedAt: row.accountStatusDetectedAt || "",
      following: Boolean(row.following),
      count: Number(row.count || 0)
    };
  }

  function searchSuggestions(urlOrOptions = {}) {
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const query = String(params.get("q") || params.get("search") || "").trim().slice(0, 120);
    const media = normalizeMediaFilter(params.get("media") || params.get("type"));
    const author = String(params.get("author") || "").trim().slice(0, 1000);
    const limit = clampInt(params.get("limit"), 8, 1, 12);
    if (!query) return { query, media, author, suggestions: [] };
    const database = databaseOrOpen();
    const ftsQuery = shortVideoFtsMatchQuery(query);
    const filters = { query, media, author, limit };
    if (readOnly && !ftsQuery) {
      return readCachedShortVideoSuggestions(database, filters, () => loadSearchSuggestions(database, filters, ftsQuery));
    }
    return loadSearchSuggestions(database, filters, ftsQuery);
  }

  function loadSearchSuggestions(database, { query, media, author, limit }, ftsQuery) {
    const like = `%${escapeLike(query)}%`;
    if (!author) {
      const indexedMediaWhere = media === "all" ? "" : `AND ${shortVideoMediaWhere(media, "v.")}`;
      const indexedAuthorRows = database.prepare(`
        SELECT label, SUM(video_count) AS count
        FROM (
          SELECT
            u.nickname AS label,
            (
              SELECT COUNT(*)
              FROM short_videos v
              WHERE v.owner_user_id = u.id
                AND v.visibility = 'local_only'
                ${indexedMediaWhere}
            ) AS video_count
          FROM short_video_users u
          WHERE COALESCE(u.nickname, '') <> ''
            AND u.nickname LIKE ? ESCAPE '\\'
        )
        WHERE video_count > 0
        GROUP BY label
        ORDER BY count DESC, label ASC
        LIMIT ?
      `).all(like, limit);
      if (indexedAuthorRows.length) {
        return {
          query,
          media,
          author,
          suggestions: indexedAuthorRows.map((row) => ({
            kind: "author",
            label: row.label,
            query: row.label,
            detail: `${formatSuggestionCount(row.count)} 条作品`
          }))
        };
      }
    }
    if (ftsQuery) {
      let schemaVersion;
      if (isShortVideoTrigramLiteral(query)) {
        try { schemaVersion = database.prepare("PRAGMA main.schema_version").get()?.schema_version; } catch {}
      }
      const ftsAuthorWhere = author ? `AND ${author.startsWith("name:") ? "author_name" : "author_sec_uid"} = ?` : "";
      const ftsAuthorArgs = author ? [author.startsWith("name:") ? author.slice(5) : author] : [];
      const ftsMediaWhere = media === "all" ? "" : `AND ${shortVideoMediaWhere(media)}`;
      const indexedRows = database.prepare(`
        SELECT title, author_name, tags_json
        FROM short_video_search
        WHERE short_video_search MATCH ?
          AND visibility = 'local_only'
          ${ftsAuthorWhere}
          ${ftsMediaWhere}
        LIMIT 160
      `).all(ftsQuery, ...ftsAuthorArgs);
      if (!indexedRows.length && Number.isInteger(schemaVersion)) {
        // The canonical trigram index covers all three literal LIKE fields in this scope.
        try {
          if (hasCanonicalShortVideoSearchIndex(database)
            && database.prepare("PRAGMA main.schema_version").get()?.schema_version === schemaVersion) {
            return { query, media, author, suggestions: [] };
          }
        } catch {}
      }
      if (indexedRows.length) {
        const suggestions = [];
        const seen = new Set();
        const append = (item) => {
          const value = String(item?.query || item?.label || "").trim();
          const key = value.toLocaleLowerCase();
          if (!value || seen.has(key) || suggestions.length >= limit) return;
          seen.add(key);
          suggestions.push({ ...item, query: value });
        };
        const normalizedQuery = query.toLocaleLowerCase();
        const tagCounts = new Map();
        for (const row of indexedRows) {
          for (const tag of recommendationTagList(row.tags_json)) {
            const label = String(tag || "").replace(/^#/, "").trim();
            if (!label || !label.toLocaleLowerCase().includes(normalizedQuery)) continue;
            tagCounts.set(label, (tagCounts.get(label) || 0) + 1);
          }
        }
        for (const [label, count] of [...tagCounts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "zh-CN"))) {
          append({ kind: "tag", label: `#${label}`, query: label, detail: `${formatSuggestionCount(count)} 条相关作品` });
        }
        for (const row of indexedRows) {
          const title = String(row.title || "").trim();
          if (!title || !title.toLocaleLowerCase().includes(normalizedQuery)) continue;
          append({
            kind: "title",
            label: title.length > 56 ? `${title.slice(0, 56)}…` : title,
            query: title,
            detail: row.author_name ? `@${row.author_name}` : "作品"
          });
        }
        if (suggestions.length) return { query, media, author, suggestions };
      }
    }
    const authorWhere = author ? `AND ${author.startsWith("name:") ? "v.author_name" : "v.author_sec_uid"} = ?` : "";
    const authorArgs = author ? [author.startsWith("name:") ? author.slice(5) : author] : [];
    const mediaWhere = media === "all" ? "" : `AND ${shortVideoMediaWhere(media, "v.")}`;
    const filterArgs = [...authorArgs];
    const authorRows = database.prepare(`
      SELECT author_name AS label, COUNT(*) AS count
      FROM short_video_search v
      WHERE v.visibility = 'local_only'
        AND COALESCE(v.author_name, '') <> ''
        AND v.author_name LIKE ? ESCAPE '\\'
        ${authorWhere}
        ${mediaWhere}
      GROUP BY v.author_name
      ORDER BY count DESC, v.author_name ASC
      LIMIT ?
    `).all(like, ...filterArgs, limit);
    const suggestions = [];
    const seen = new Set();
    const append = (item) => {
      const value = String(item?.query || item?.label || "").trim();
      const key = value.toLocaleLowerCase();
      if (!value || seen.has(key) || suggestions.length >= limit) return;
      seen.add(key);
      suggestions.push({ ...item, query: value });
    };
    for (const row of authorRows) {
      append({ kind: "author", label: row.label, query: row.label, detail: `${formatSuggestionCount(row.count)} 条作品` });
    }
    if (suggestions.length >= limit) return { query, media, author, suggestions };
    const tagRows = database.prepare(`
      SELECT tags_json
      FROM short_video_search v
      WHERE v.visibility = 'local_only'
        AND v.tags_text LIKE ? ESCAPE '\\'
        ${authorWhere}
        ${mediaWhere}
      ORDER BY v.published_at DESC, v.video_id DESC
      LIMIT 160
    `).all(like, ...filterArgs);
    const tagCounts = new Map();
    const normalizedQuery = query.toLocaleLowerCase();
    for (const row of tagRows) {
      for (const tag of recommendationTagList(row.tags_json)) {
        const label = String(tag || "").replace(/^#/, "").trim();
        if (!label || !label.toLocaleLowerCase().includes(normalizedQuery)) continue;
        tagCounts.set(label, (tagCounts.get(label) || 0) + 1);
      }
    }
    for (const [label, count] of [...tagCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))) {
      append({ kind: "tag", label: `#${label}`, query: label, detail: `${formatSuggestionCount(count)} 条相关作品` });
    }
    if (suggestions.length >= limit) return { query, media, author, suggestions };
    const titleRows = database.prepare(`
      SELECT title, author_name
      FROM short_video_search v
      WHERE v.visibility = 'local_only'
        AND COALESCE(v.title, '') <> ''
        AND v.title LIKE ? ESCAPE '\\'
        ${authorWhere}
        ${mediaWhere}
      ORDER BY v.published_at DESC, v.video_id DESC
      LIMIT ?
    `).all(like, ...filterArgs, limit * 2);
    for (const row of titleRows) {
      const title = String(row.title || "").trim();
      append({
        kind: "title",
        label: title.length > 56 ? `${title.slice(0, 56)}…` : title,
        query: title,
        detail: row.author_name ? `@${row.author_name}` : "作品"
      });
    }
    return { query, media, author, suggestions };
  }

function summary() {
  const database = databaseOrOpen();
  const totals = database.prepare(`
    SELECT
      COUNT(*) AS videos,
      COUNT(DISTINCT COALESCE(NULLIF(author_sec_uid, ''), NULLIF(author_name, ''), 'unknown')) AS authors,
      COALESCE(SUM(size_bytes), 0) AS bytes,
      COALESCE(SUM(duration_ms), 0) AS durationMs
    FROM short_videos INDEXED BY idx_short_videos_summary
    WHERE visibility = 'local_only'
  `).get();
    const scannedAt = metaValue(database, "scanned_at");
    const sourceRoot = metaValue(database, "source_root");
    const authorRows = database.prepare(`
      SELECT author_sec_uid, author_name, COUNT(*) AS count
      FROM short_videos INDEXED BY idx_short_videos_summary
      WHERE visibility = 'local_only'
      GROUP BY author_sec_uid, author_name
      ORDER BY count DESC, author_name COLLATE NOCASE
      LIMIT 30
    `).all();
    return {
      dbPath,
      roots: roots.map(rootStatus),
      sourceRoot,
      scannedAt,
      totals: {
        videos: Number(totals?.videos || 0),
        authors: Number(totals?.authors || 0),
        bytes: Number(totals?.bytes || 0),
        durationMs: Number(totals?.durationMs || 0)
      },
      topAuthors: authorRows.map((row) => ({
        secUid: row.author_sec_uid || "",
        name: row.author_name || "未知作者",
        count: Number(row.count || 0)
      }))
    };
  }

  function listVideos(urlOrOptions = {}) {
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const filter = videoFilter(params);
    const requestedSort = normalizeSort(params.get("sort"));
    const sort = filter.source === "recommended" && !params.has("sort")
      ? "recommended"
      : filter.source === "liked" && requestedSort === "published"
        ? "liked"
        : filter.source === "liked" && requestedSort === "publishedAsc"
          ? "likedAsc"
          : requestedSort;
    const limit = clampInt(params.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = clampInt(params.get("offset"), 0, 0, 1000000);
    const listCursor = decodeShortVideoListCursor(params.get("cursor"), sort);
    const includeFacets = params.get("facets") === "1";
    const includeStats = params.get("stats") !== "0";
    const where = filter.where ? `WHERE ${filter.where}` : "";
    const orderBy = {
      recommended: "recommendation_order_score DESC, published_at DESC",
      liked: "COALESCE(liked_sort_time, -1) DESC, liked_sort_at DESC, published_at DESC",
      likedAsc: "COALESCE(liked_sort_time, 1000000000000) ASC, liked_sort_at ASC, published_at ASC",
      watched: "last_watched_at DESC, published_at DESC",
      published: "published_at DESC, liked_at DESC",
      publishedAsc: "COALESCE(NULLIF(published_at, ''), '9999-12-31T23:59:59.999Z') ASC, liked_at ASC",
      likes: "digg_count DESC, liked_at DESC",
      likesAsc: `
        CASE
          WHEN COALESCE(digg_count, 0) > 0
            OR COALESCE(comment_count, 0) > 0
            OR COALESCE(collect_count, 0) > 0
            OR COALESCE(share_count, 0) > 0
          THEN COALESCE(digg_count, 0)
          ELSE 1000000000000
        END ASC,
        liked_at ASC
      `,
      comments: "comment_count DESC, liked_at DESC",
      duration: "duration_ms DESC, liked_at DESC",
      size: "size_bytes DESC, liked_at DESC"
    }[sort] || "published_at DESC, liked_at DESC";
    const database = databaseOrOpen();
    const deletedTotal = authorDeletedVideoTotal(database, filter);
    const recommendationIds = filter.source === "recommended" ? recommendedVideoIds(database, filter) : null;
    const sourceTotalKey = fastSourceTotalCacheKey(filter);
    let sourceTotalOverride;
    if (sourceTotalKey) {
      ensureCatalogCacheKey(catalogStamp());
      if (catalogCache.sourceTotals.has(sourceTotalKey)) {
        sourceTotalOverride = catalogCache.sourceTotals.get(sourceTotalKey);
      }
    }
    const fastPage = recommendationIds
      ? null
      : fastHistoryVideoPage(database, filter, sort, limit, offset)
        ?? fastShortQueryVideoPage(database, filter, sort, limit, offset)
        ?? fastFilteredVideoPage(database, filter, sort, limit, offset, sourceTotalOverride, listCursor)
        ?? fastDeletedAuthorVideoPage(database, filter, orderBy, limit, offset)
        ?? fastPublishedVideoPage(database, filter, sort, limit, offset, sourceTotalOverride);
    if (sourceTotalKey && fastPage && sourceTotalOverride === undefined) {
      catalogCache.sourceTotals.set(sourceTotalKey, Number(fastPage.total || 0));
    }
    const countSource = !filter.author && filter.deleted === "all" && filter.source !== "history"
      ? "short_videos"
      : "short_video_catalog";
    // Preserve the catalog expression's affinity for legacy TEXT flags.
    const countWhere = countSource === "short_videos" && filter.source === "following"
      ? where.replace("author_following = 1", "COALESCE(author_following, 0) = 1")
      : where;
    const total = recommendationIds
      ? recommendationIds.length
      : fastPage
        ? fastPage.total
        : database.prepare(`SELECT COUNT(*) AS count FROM ${countSource} ${countWhere}`).get(...filter.args)?.count || 0;
    const relationshipTotal = !filter.q && !filter.topic && !filter.soundKey
      && !filter.author && filter.media === "all"
      ? fastPage?.relationshipTotal ?? shortVideoRelationshipTotal(database, filter.source)
      : null;
    const stats = !includeStats || recommendationIds ? null : queryShortVideoStats(database, params);
    let rows;
    if (recommendationIds) {
      const pageIds = recommendationIds.slice(offset, offset + limit);
      if (!pageIds.length) {
        rows = [];
      } else {
        const placeholders = pageIds.map(() => "?").join(", ");
        const fetched = database.prepare(`
          SELECT ${LIST_VIDEO_COLUMNS}
          FROM short_video_catalog
          WHERE id IN (${placeholders})
        `).all(...pageIds);
        const byId = new Map(fetched.map((row) => [String(row.id || ""), row]));
        rows = pageIds.map((id) => byId.get(id)).filter(Boolean);
      }
    } else if (fastPage) {
      rows = fastPage.rows;
    } else {
      rows = fastTopicSoundLikesRows(database, filter, sort, total, limit, offset)
        ?? fastFtsPublishedRows(database, filter, sort, total, limit, offset) ?? database.prepare(`
          SELECT ${LIST_VIDEO_COLUMNS}
          FROM short_video_catalog
          ${where}
          ORDER BY ${orderBy}, id DESC
          LIMIT ? OFFSET ?
        `).all(...filter.args, limit, offset);
    }
    ensureGeneratedCovers(database, rows, coverGenerateLimit);
    const userPage = filter.q && params.get("users") !== "0"
      ? searchAuthors(filter.q, 6)
      : null;
    return {
      summary: includeFacets ? cachedSummary() : null,
      total: Number(total || 0),
      relationshipTotal,
      limit,
      offset,
      hasMore: typeof fastPage?.hasMore === "boolean"
        ? fastPage.hasMore
        : offset + rows.length < Number(total || 0),
      nextCursor: String(fastPage?.nextCursor || ""),
      query: filter.q,
      topic: filter.topic,
      sound: filter.sound,
      author: filter.author,
      media: filter.media,
      quality: filter.quality,
      deleted: filter.deleted,
      source: filter.source,
      sort,
      stats,
      authors: includeFacets
        ? listAuthors({ searchParams: new URLSearchParams({ limit: "96", offset: "0" }) }).authors
        : [],
      users: userPage?.authors || [],
      usersTotal: Number(userPage?.total || 0),
      usersHasMore: Boolean(userPage?.hasMore),
      deletedTotal,
      videos: rows.map(publicVideo)
    };
  }

  function videoDetail(id, urlOrOptions = {}) {
    const database = databaseOrOpen();
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const includeMetadata = params.get("metadata") !== "0";
    const row = videoCatalogRowByAnyId(database, id, includeMetadata ? "*" : DETAIL_VIDEO_COLUMNS);
    if (!row) return null;
    const requestedNeighborLimit = params.get("neighbors");
    const neighborLimit = requestedNeighborLimit == null
      ? DETAIL_NEIGHBOR_LIMIT
      : clampInt(requestedNeighborLimit, DETAIL_NEIGHBOR_LIMIT, 1, DETAIL_NEIGHBOR_LIMIT);
    const order = adjacentOrder(urlOrOptions);
    const filter = videoFilter(params);
    const recommended = filter.source === "recommended";
    const collectNeighbors = (direction) => {
      let fastRows = null;
      if (!recommended) {
        fastRows = fastHistoryAdjacentRows(database, row, direction, filter, order, neighborLimit);
        if (fastRows == null) {
          fastRows = fastLikedAdjacentRows(database, row, direction, filter, order, neighborLimit);
        }
        if (fastRows == null) {
          fastRows = fastPublishedAdjacentRows(database, row, direction, filter, order, neighborLimit);
        }
        if (fastRows == null) {
          fastRows = fastMetricAdjacentRows(database, row, direction, filter, order, neighborLimit);
        }
      }
      const rows = fastRows !== null
        ? fastRows
        : recommended
          ? recommendedAdjacentRows(database, row, direction, true, filter, order, neighborLimit)
          : adjacentRows(database, row, direction, order, true, filter, neighborLimit);
      return rows.map((adjacent) => publicVideo(adjacent));
    };
    const previousVideos = collectNeighbors(-1);
    const nextVideos = collectNeighbors(1);
    return {
      video: publicVideo(row, { detail: true, includeMetadata }),
      prevId: previousVideos[0]?.id || "",
      nextId: nextVideos[0]?.id || "",
      neighbors: {
        previous: previousVideos,
        next: nextVideos
      }
    };
  }

  function smoothPlaybackCandidateCount() {
    const database = databaseOrOpen();
    return Number(database.prepare(`
      SELECT COUNT(*) AS count
      FROM short_video_playback_issues issue
      CROSS JOIN short_videos video ON video.id = issue.video_id
      WHERE issue.active = 1
        AND video.visibility = 'local_only'
        AND video.media_type = 'video'
        AND video.source_path <> ''
    `).get()?.count || 0);
  }

  function smoothPlaybackCandidates(requestedLimit = 512, requestedOffset = 0) {
    const database = databaseOrOpen();
    const limit = clampInt(requestedLimit, 512, 1, 5000);
    const offset = clampInt(requestedOffset, 0, 0, 1000000);
    return database.prepare(`
      SELECT
        id,
        source_path,
        mtime_ms,
        size_bytes,
        width,
        height,
        actual_width,
        actual_height,
        actual_bit_rate,
        actual_codec,
        actual_frame_rate,
        actual_pixels,
        actual_long_edge,
        actual_probed_at,
        actual_probe_error,
        digg_count
      FROM short_video_playback_issues issue
      CROSS JOIN short_videos video ON video.id = issue.video_id
      WHERE issue.active = 1
        AND video.visibility = 'local_only'
        AND video.media_type = 'video'
        AND video.source_path <> ''
      ORDER BY issue.last_reported_at DESC, video.digg_count DESC, video.id DESC
      LIMIT ? OFFSET ?
    `).all(limit, offset).map((row) => ({
      id: String(row.id || ""),
      observedPlaybackIssue: true,
      sourcePath: String(row.source_path || ""),
      mediaType: "video",
      size: Math.max(0, Number(row.size_bytes || 0)),
      streamUrl: shortVideoMediaUrl(row.id, row.mtime_ms),
      width: Number(row.width || 0) || null,
      height: Number(row.height || 0) || null,
      actualVideo: {
        width: Number(row.actual_width || 0) || null,
        height: Number(row.actual_height || 0) || null,
        bitRate: Number(row.actual_bit_rate || 0) || null,
        codec: row.actual_codec || "",
        frameRate: Number(row.actual_frame_rate || 0) || null,
        pixels: Math.max(0, Number(row.actual_pixels || 0)),
        longEdge: Math.max(0, Number(row.actual_long_edge || 0)),
        probedAt: row.actual_probed_at || "",
        probeError: row.actual_probe_error || ""
      },
      stats: {
        likes: Math.max(0, Number(row.digg_count || 0))
      }
    }));
  }

  function reportSmoothPlaybackIssue(id, reason = "playback-stalled") {
    const videoId = String(id || "").trim();
    if (!videoId) return false;
    const database = databaseOrOpen();
    const exists = database.prepare(`
      SELECT 1
      FROM short_videos
      WHERE id = ?
        AND visibility = 'local_only'
        AND media_type = 'video'
        AND source_path <> ''
    `).get(videoId);
    if (!exists) return false;
    const now = new Date().toISOString();
    database.prepare(`
      INSERT INTO short_video_playback_issues (
        video_id, reason, occurrences, first_reported_at, last_reported_at, active
      ) VALUES (?, ?, 1, ?, ?, 1)
      ON CONFLICT(video_id) DO UPDATE SET
        reason = excluded.reason,
        occurrences = short_video_playback_issues.occurrences + 1,
        last_reported_at = excluded.last_reported_at,
        active = 1
    `).run(videoId, String(reason || "playback-stalled").trim().slice(0, 80), now, now);
    return true;
  }

  function invalidateLikeDistributionCache() {
    catalogCache.likeDistribution = null;
    catalogCache.likeDistributionKey = "";
  }

  function likeDistribution(options = {}) {
    const database = databaseOrOpen();
    const catalogKey = String(options.catalogStamp || catalogStamp());
    ensureCatalogCacheKey(catalogKey);
    const key = likeDistributionStamp(database, catalogKey);
    if (catalogCache.likeDistributionKey === key && catalogCache.likeDistribution) return catalogCache.likeDistribution;
    const rows = database.prepare(`
      WITH distribution AS (
        SELECT
          COALESCE(s.digg_count, v.digg_count, 0) AS likes
        FROM short_videos v INDEXED BY idx_short_videos_distribution
        LEFT JOIN short_video_stats s ON s.video_id = v.id
        WHERE v.visibility = 'local_only'
          AND v.media_type = 'video'
      )
      SELECT
        CASE
          WHEN likes <= 0 THEN -1
          WHEN likes < 10000 THEN CAST(likes / 1000 AS INTEGER)
          WHEN likes < 100000 THEN 10 + CAST((likes - 10000) / 10000 AS INTEGER)
          WHEN likes < 1000000 THEN 19 + CAST((likes - 100000) / 100000 AS INTEGER)
          WHEN likes < 5000000 THEN 28 + CAST((likes - 1000000) / 1000000 AS INTEGER)
          ELSE 32
        END AS bin_index,
        COUNT(*) AS video_count
      FROM distribution
      GROUP BY bin_index
    `).all();
    const microBins = Array.from({ length: 10 }, (_, index) => ({
      minLikes: index * 1000,
      maxLikes: (index + 1) * 1000,
      label: index === 9 ? "9千-1万" : `${index}-${index + 1}千`,
      videoCount: 0
    }));
    const lowBins = Array.from({ length: 9 }, (_, index) => ({
      minLikes: 10000 + index * 10000,
      maxLikes: 20000 + index * 10000,
      label: `${index + 1}-${index + 2}万`,
      videoCount: 0
    }));
    const denseBins = Array.from({ length: 9 }, (_, index) => ({
      minLikes: 100000 + index * 100000,
      maxLikes: 200000 + index * 100000,
      label: `${10 + index * 10}-${20 + index * 10}万`,
      videoCount: 0
    }));
    const tailBins = Array.from({ length: 4 }, (_, index) => ({
      minLikes: 1000000 + index * 1000000,
      maxLikes: 2000000 + index * 1000000,
      label: `${100 + index * 100}-${200 + index * 100}万`,
      videoCount: 0
    }));
    const bins = [
      ...microBins,
      ...lowBins,
      ...denseBins,
      ...tailBins,
      { minLikes: 5000000, maxLikes: null, label: "500万+", videoCount: 0 }
    ];
    let total = 0;
    let knownLikesTotal = 0;
    let unknownLikesTotal = 0;
    for (const row of rows) {
      const count = Math.max(0, Number(row.video_count || 0));
      const binIndex = Number(row.bin_index);
      total += count;
      if (binIndex < 0) {
        unknownLikesTotal += count;
      } else {
        knownLikesTotal += count;
        bins[Math.min(32, binIndex)].videoCount += count;
      }
    }
    const insights = {
      ...contentStructureInsights(database),
      ...shortVideoLibraryInsights(database, { downloadManagerDbPath })
    };
    const result = {
      total,
      knownLikesTotal,
      unknownLikesTotal,
      shape: "right_skewed_long_tail",
      binning: {
        strategy: "multiscale_fixed_width",
        boundary: "[min,max)",
        microBinWidth: 1000,
        microMaxLikes: 10000,
        lowBinWidth: 10000,
        lowMaxLikes: 100000,
        denseBinWidth: 100000,
        denseMaxLikes: 1000000,
        tailBinWidth: 1000000,
        overflowMinLikes: 5000000
      },
      generatedAt: new Date().toISOString(),
      bins,
      insights
    };
    catalogCache.likeDistribution = result;
    catalogCache.likeDistributionKey = key;
    return result;
  }

  function contentStructureInsights(database) {
    const rows = database.prepare(`
      WITH base AS (
        SELECT
          v.id,
          v.author_sec_uid,
          v.author_name,
          v.actual_pixels,
          COALESCE(s.digg_count, v.digg_count, 0) AS likes,
          COALESCE(s.comment_count, v.comment_count, 0) AS comments,
          COALESCE(s.collect_count, v.collect_count, 0) AS collects,
          COALESCE(s.share_count, v.share_count, 0) AS shares,
          COALESCE(s.play_count, v.play_count, 0) AS plays,
          (
            COALESCE(s.digg_count, v.digg_count, 0) +
            COALESCE(s.comment_count, v.comment_count, 0) * 6 +
            COALESCE(s.collect_count, v.collect_count, 0) * 4 +
            COALESCE(s.share_count, v.share_count, 0) * 3
          ) AS engagement_score
        FROM short_videos v
        LEFT JOIN short_video_stats s ON s.video_id = v.id
        WHERE v.visibility = 'local_only'
          AND v.media_type = 'video'
          AND (
            COALESCE(s.digg_count, v.digg_count, 0) > 0 OR
            COALESCE(s.comment_count, v.comment_count, 0) > 0 OR
            COALESCE(s.collect_count, v.collect_count, 0) > 0 OR
            COALESCE(s.share_count, v.share_count, 0) > 0
          )
      )
      SELECT * FROM base
    `).all();

    // SQLite's PERCENT_RANK window materializes and sorts the entire 40k+
    // result set before crossing the JS boundary. A single in-memory numeric
    // sort computes the identical rank-with-ties result with much less setup
    // and avoids holding a second temporary SQLite result table.
    rows.sort((left, right) => Number(left.engagement_score || 0) - Number(right.engagement_score || 0));
    const percentileDenominator = Math.max(1, rows.length - 1);
    let rankStart = 0;
    let previousEngagementScore = null;
    for (const [index, row] of rows.entries()) {
      const score = Number(row.engagement_score || 0);
      if (index === 0 || score !== previousEngagementScore) rankStart = index;
      row.global_percentile = rows.length > 1 ? rankStart / percentileDenominator : 0;
      previousEngagementScore = score;
    }

    const typeDefinitions = new Map([
      ["save", { id: "save", label: "收藏型", description: "藏/赞在同点赞量级内更突出，适合复看或留作参考" }],
      ["share", { id: "share", label: "传播型", description: "转/赞在同点赞量级内更突出，更容易被主动转给别人" }],
      ["discuss", { id: "discuss", label: "讨论型", description: "评/赞在同点赞量级内更突出，更容易引发观点和讨论" }],
      ["balanced", { id: "balanced", label: "均衡型", description: "没有单一互动信号明显高于同量级内容" }]
    ]);
    const medianSorted = (sorted) => {
      if (!sorted.length) return 0;
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    };
    const sortNumeric = (values) => {
      // Native numeric sorting avoids a JS comparator for every comparison.
      // Legacy NaN or signed-zero samples retain the original sort semantics.
      if (values.length < 64 || values.some((value) => Number.isNaN(value) || Object.is(value, -0))) {
        return values.sort((left, right) => left - right);
      }
      return Float64Array.from(values).sort();
    };
    const medianValues = (values) => medianSorted(sortNumeric(values));
    const quantileSorted = (sorted, probability) => {
      if (!sorted.length) return 0;
      const position = Math.max(0, Math.min(sorted.length - 1, (sorted.length - 1) * probability));
      const lower = Math.floor(position);
      const upper = Math.ceil(position);
      if (lower === upper) return sorted[lower];
      return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
    };
    const popularityBand = (likes) => Math.max(0, Math.min(7, Math.floor(Math.log10(Math.max(1, likes)))));
    const ratioGroups = new Map();
    const allRatios = { collect: [], share: [], comment: [] };
    const prepared = rows.map((row) => {
      const likes = Math.max(0, Number(row.likes || 0));
      const comments = Math.max(0, Number(row.comments || 0));
      const collects = Math.max(0, Number(row.collects || 0));
      const shares = Math.max(0, Number(row.shares || 0));
      const comparable = likes > 0;
      const band = comparable ? popularityBand(likes) : -1;
      const ratios = {
        collect: comparable ? collects / likes : 0,
        share: comparable ? shares / likes : 0,
        comment: comparable ? comments / likes : 0
      };
      if (comparable) {
        const group = ratioGroups.get(band) || { collect: [], share: [], comment: [] };
        group.collect.push(ratios.collect);
        group.share.push(ratios.share);
        group.comment.push(ratios.comment);
        ratioGroups.set(band, group);
        allRatios.collect.push(ratios.collect);
        allRatios.share.push(ratios.share);
        allRatios.comment.push(ratios.comment);
      }
      return { row, likes, comparable, band, ratios };
    });
    for (const group of [...ratioGroups.values(), allRatios]) {
      group.collect = sortNumeric(group.collect);
      group.share = sortNumeric(group.share);
      group.comment = sortNumeric(group.comment);
    }
    const { collect: collectRatios, share: shareRatios, comment: commentRatios } = allRatios;
    const percentile = (sorted, value) => {
      if (!sorted?.length) return 0;
      if (sorted.length === 1) return 0.5;
      let low = 0;
      let high = sorted.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (sorted[middle] <= value) low = middle + 1;
        else high = middle;
      }
      return Math.max(0, Math.min(1, (low - 1) / (sorted.length - 1)));
    };
    const quadrantMap = new Map([
      ["priority", { id: "priority", label: "收藏 + 传播", description: "既值得留下，也会被主动分享", count: 0 }],
      ["personal", { id: "personal", label: "传播驱动", description: "分享突出，收藏相对一般", count: 0 }],
      ["platform", { id: "platform", label: "收藏驱动", description: "收藏突出，分享相对一般", count: 0 }],
      ["ordinary", { id: "ordinary", label: "点赞 / 讨论", description: "收藏和分享不突出，需结合评论结构判断", count: 0 }]
    ]);
    const typeCounts = new Map([...typeDefinitions.keys()].map((id) => [id, 0]));
    const cellMap = new Map();
    const scoredById = new Map();
    const authorMap = new Map();
    const collectAxisMax = Math.max(quantileSorted(collectRatios, 0.98), 0.01);
    const shareAxisMax = Math.max(quantileSorted(shareRatios, 0.98), 0.01);
    const collectHighRate = quantileSorted(collectRatios, 0.7);
    const shareHighRate = quantileSorted(shareRatios, 0.7);
    const ratePosition = (rate, maximum) => Math.max(0, Math.min(1,
      Math.log1p(Math.max(0, rate) * 100) / Math.log1p(maximum * 100)
    ));
    const collectThresholdPosition = ratePosition(collectHighRate, collectAxisMax);
    const shareThresholdPosition = ratePosition(shareHighRate, shareAxisMax);
    let ratioComparableTotal = 0;
    let playKnownTotal = 0;
    let qualityKnownTotal = 0;

    for (const preparedRow of prepared) {
      const { row, likes, comparable, band, ratios } = preparedRow;
      const group = ratioGroups.get(band);
      const collectPercentile = comparable ? percentile(group.collect, ratios.collect) : 0;
      const sharePercentile = comparable ? percentile(group.share, ratios.share) : 0;
      const commentPercentile = comparable ? percentile(group.comment, ratios.comment) : 0;
      const globalScore = Math.max(0, Math.min(1, Number(row.global_percentile || 0)));
      let strongestType = "save";
      let strongestScore = collectPercentile;
      if (sharePercentile > strongestScore) {
        strongestType = "share";
        strongestScore = sharePercentile;
      }
      if (commentPercentile > strongestScore) {
        strongestType = "discuss";
        strongestScore = commentPercentile;
      }
      const contentType = comparable && strongestScore >= 0.72 ? strongestType : "balanced";
      const actualPixels = Math.max(0, Number(row.actual_pixels || 0));
      const qualityKnown = actualPixels > 0;
      const collectPosition = ratePosition(ratios.collect, collectAxisMax);
      const sharePosition = ratePosition(ratios.share, shareAxisMax);
      const collectHigh = ratios.collect >= collectHighRate;
      const shareHigh = ratios.share >= shareHighRate;
      const quadrant = collectHigh
        ? (shareHigh ? "priority" : "platform")
        : (shareHigh ? "personal" : "ordinary");

      if (comparable) {
        ratioComparableTotal += 1;
        typeCounts.set(contentType, (typeCounts.get(contentType) || 0) + 1);
        const xBand = Math.min(9, Math.max(0, Math.floor(collectPosition * 10)));
        const yBand = Math.min(9, Math.max(0, Math.floor(sharePosition * 10)));
        const cellKey = `${xBand}:${yBand}`;
        const cell = cellMap.get(cellKey) || {
          xBand,
          yBand,
          count: 0,
          likesTotal: 0,
          discussionScoreTotal: 0,
          collectRateTotal: 0,
          shareRateTotal: 0
        };
        cell.count += 1;
        cell.likesTotal += likes;
        cell.discussionScoreTotal += commentPercentile;
        cell.collectRateTotal += ratios.collect;
        cell.shareRateTotal += ratios.share;
        cellMap.set(cellKey, cell);
        quadrantMap.get(quadrant).count += 1;
      }
      if (Number(row.plays || 0) > 0) playKnownTotal += 1;
      if (qualityKnown) qualityKnownTotal += 1;
      const videoId = String(row.id || "");
      const authorSecUid = String(row.author_sec_uid || "");
      scoredById.set(videoId, { globalScore, contentType, likes });
      if (authorSecUid) {
        const author = authorMap.get(authorSecUid) || {
          secUid: authorSecUid,
          name: String(row.author_name || "").trim() || "未知作者",
          sampleCount: 0,
          globalTopCount: 0,
          globalScoreTotal: 0,
          likes: [],
          typeCounts: new Map([...typeDefinitions.keys()].map((id) => [id, 0]))
        };
        author.sampleCount += 1;
        if (globalScore >= 0.8) author.globalTopCount += 1;
        author.globalScoreTotal += globalScore;
        author.likes.push(likes);
        author.typeCounts.set(contentType, (author.typeCounts.get(contentType) || 0) + 1);
        authorMap.set(authorSecUid, author);
      }
    }

    const dominantType = (counts) => [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0]?.[0] || "balanced";
    const authorInsights = [...authorMap.values()]
      .filter((item) => item.sampleCount >= 8)
      .map((item) => {
        const globalTopRate = item.globalTopCount / item.sampleCount;
        const averagePlatformScore = item.globalScoreTotal / item.sampleCount;
        const confidence = Math.min(1, Math.log1p(item.sampleCount) / Math.log(101));
        const typeId = dominantType(item.typeCounts);
        return {
          secUid: item.secUid,
          name: item.name,
          sampleCount: item.sampleCount,
          globalTopCount: item.globalTopCount,
          globalTopRate,
          averagePlatformScore,
          medianLikes: medianValues(item.likes),
          dominantType: typeId,
          dominantTypeLabel: typeDefinitions.get(typeId).label,
          insightScore: globalTopRate * 0.6 + averagePlatformScore * 0.25 + confidence * 0.15
        };
      })
      .sort((left, right) => right.insightScore - left.insightScore || right.sampleCount - left.sampleCount)
      .slice(0, 10);

    const topicMap = new Map();
    const topicRows = database.prepare(`
      SELECT t.video_id, t.topic, t.topic_key
      FROM short_video_topics t
      JOIN short_videos v ON v.id = t.video_id
      WHERE v.visibility = 'local_only'
        AND v.media_type = 'video'
    `).all();
    for (const topicRow of topicRows) {
      const video = scoredById.get(String(topicRow.video_id || ""));
      const topicKey = String(topicRow.topic_key || "").trim();
      if (!video || !topicKey) continue;
      const topic = topicMap.get(topicKey) || {
        key: topicKey,
        label: String(topicRow.topic || topicKey).trim() || topicKey,
        sampleCount: 0,
        globalTopCount: 0,
        globalScoreTotal: 0,
        likes: [],
        typeCounts: new Map([...typeDefinitions.keys()].map((id) => [id, 0]))
      };
      topic.sampleCount += 1;
      if (video.globalScore >= 0.8) topic.globalTopCount += 1;
      topic.globalScoreTotal += video.globalScore;
      topic.likes.push(video.likes);
      topic.typeCounts.set(video.contentType, (topic.typeCounts.get(video.contentType) || 0) + 1);
      topicMap.set(topicKey, topic);
    }
    const topicInsights = [...topicMap.values()]
      .filter((item) => item.sampleCount >= 20)
      .map((item) => {
        const globalTopRate = item.globalTopCount / item.sampleCount;
        const averagePlatformScore = item.globalScoreTotal / item.sampleCount;
        const confidence = Math.min(1, Math.log1p(item.sampleCount) / Math.log(201));
        const typeId = dominantType(item.typeCounts);
        return {
          key: item.key,
          label: item.label,
          sampleCount: item.sampleCount,
          globalTopCount: item.globalTopCount,
          globalTopRate,
          averagePlatformScore,
          medianLikes: medianValues(item.likes),
          dominantType: typeId,
          dominantTypeLabel: typeDefinitions.get(typeId).label,
          insightScore: globalTopRate * 0.6 + averagePlatformScore * 0.25 + confidence * 0.15
        };
      })
      .sort((left, right) => right.insightScore - left.insightScore || right.sampleCount - left.sampleCount)
      .slice(0, 12);

    return {
      valueMap: {
        eligibleTotal: rows.length,
        ratioComparableTotal,
        playKnownTotal,
        qualityKnownTotal,
        ratioScale: "log1p",
        ratioAxisPercentile: 0.98,
        collectAxisMax,
        shareAxisMax,
        collectHighRate,
        shareHighRate,
        collectThresholdPosition,
        shareThresholdPosition,
        medianCollectRate: medianSorted(collectRatios),
        medianShareRate: medianSorted(shareRatios),
        medianCommentRate: medianSorted(commentRatios),
        cells: [...cellMap.values()].map((cell) => ({
          xBand: cell.xBand,
          yBand: cell.yBand,
          count: cell.count,
          averageLikes: cell.count ? Math.round(cell.likesTotal / cell.count) : 0,
          averageDiscussionScore: cell.count ? cell.discussionScoreTotal / cell.count : 0,
          averageCollectRate: cell.count ? cell.collectRateTotal / cell.count : 0,
          averageShareRate: cell.count ? cell.shareRateTotal / cell.count : 0
        })),
        quadrants: [...quadrantMap.values()],
        types: [...typeDefinitions.values()].map((item) => ({
          ...item,
          count: typeCounts.get(item.id) || 0
        }))
      },
      authors: authorInsights,
      topics: topicInsights,
      method: {
        platform: "抖音官方作品数据以播放量配合赞、评、转等指标分析；本库目前只有公开累计互动",
        structure: "藏/赞、转/赞、评/赞先按点赞数量级分组，再转成组内百分位，减少高赞聚合效应",
        ranking: "作者与题材的强内容指综合互动进入本地全库前 20%，分母只包含已下载样本",
        limitation: playKnownTotal > 0
          ? "播放量已有部分覆盖，可继续补充互动率与完播漏斗"
          : "当前没有播放量，不能计算官方口径的互动率、完播率或流量转化"
      }
    };
  }

  function queueQualityUpgrades(videoIds) {
    const ids = [...new Set((videoIds || []).map((item) => String(item || "").trim()).filter(Boolean))].slice(0, 100);
    if (!ids.length) {
      const error = new Error("请选择要高清重下的视频");
      error.statusCode = 400;
      throw error;
    }
    if (!downloadManagerDbPath || !fs.existsSync(downloadManagerDbPath)) {
      const error = new Error("下载管理器数据库不可用");
      error.statusCode = 503;
      throw error;
    }
    const database = databaseOrOpen();
    const placeholders = ids.map(() => "?").join(",");
    const videos = database.prepare(`
      SELECT id, aweme_id, digg_count
      FROM short_videos
      WHERE id IN (${placeholders})
        AND visibility = 'local_only'
        AND media_type = 'video'
    `).all(...ids);
    const foundIds = new Set(videos.map((item) => String(item.id || "")));
    const missing = ids.filter((id) => !foundIds.has(id));
    let managerDb = null;
    try {
      managerDb = new DatabaseSync(downloadManagerDbPath);
      managerDb.exec("PRAGMA busy_timeout = 10000");
      const linkColumns = new Set(managerDb.prepare("PRAGMA table_info(links)").all().map((column) => column.name));
      const required = ["id", "profile_id", "aweme_id", "status", "download_intent", "digg_count"];
      if (required.some((column) => !linkColumns.has(column))) {
        const error = new Error("下载管理器尚未升级到高清重下队列版本");
        error.statusCode = 503;
        throw error;
      }
      const queueColumns = new Set(managerDb.prepare("PRAGMA table_info(profile_download_queue)").all().map((column) => column.name));
      if (!queueColumns.has("profile_id")) {
        const error = new Error("下载管理器缺少主页队列表");
        error.statusCode = 503;
        throw error;
      }
      const now = new Date().toISOString();
      const queued = [];
      const alreadyQueued = [];
      managerDb.exec("BEGIN IMMEDIATE");
      try {
        for (const video of videos) {
          const link = managerDb.prepare(`
            SELECT id, profile_id, status, download_intent
            FROM links
            WHERE aweme_id = ?
            ORDER BY
              CASE WHEN status = 'downloaded' THEN 0 ELSE 1 END,
              id DESC
            LIMIT 1
          `).get(String(video.aweme_id || ""));
          if (!link?.id) {
            missing.push(String(video.id || ""));
            continue;
          }
          if (String(link.download_intent || "") === "quality_upgrade" && ["pending", "downloading"].includes(String(link.status || ""))) {
            alreadyQueued.push(String(video.id || ""));
          } else {
            managerDb.prepare(`
              UPDATE links
              SET
                status = 'pending',
                download_intent = 'quality_upgrade',
                failed_at = NULL,
                last_started_at = NULL,
                last_error = '从 FanHao 内容洞察加入高清重下',
                digg_count = MAX(COALESCE(digg_count, 0), ?)
              WHERE id = ?
            `).run(Math.max(0, Number(video.digg_count || 0)), Number(link.id));
            queued.push(String(video.id || ""));
          }
          managerDb.prepare(`
            INSERT INTO profile_download_queue(profile_id, sort_order, enabled, created_at, updated_at)
            VALUES(?, COALESCE((SELECT MAX(sort_order) + 1 FROM profile_download_queue), 0), 1, ?, ?)
            ON CONFLICT(profile_id) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at
          `).run(Number(link.profile_id || 0), now, now);
        }
        const eventColumns = new Set(managerDb.prepare("PRAGMA table_info(events)").all().map((column) => column.name));
        if (queued.length && eventColumns.has("ts") && eventColumns.has("level") && eventColumns.has("message")) {
          managerDb.prepare("INSERT INTO events(ts, level, message) VALUES(?, 'info', ?)")
            .run(now, `FanHao 内容洞察加入高清重下 ${queued.length} 条`);
        }
        managerDb.exec("COMMIT");
      } catch (error) {
        try {
          managerDb.exec("ROLLBACK");
        } catch {}
        throw error;
      }
      catalogCache.likeDistribution = null;
      return { ok: true, queued, alreadyQueued, missing: [...new Set(missing)], total: queued.length + alreadyQueued.length };
    } catch (cause) {
      if (cause?.statusCode) throw cause;
      const error = new Error(`高清重下排队失败：${cause?.message || cause}`);
      error.statusCode = 503;
      throw error;
    } finally {
      try {
        managerDb?.close();
      } catch {}
    }
  }

  function adjacentVideo(id, direction, urlOrOptions = {}) {
    const database = databaseOrOpen();
    let current;
    try {
      current = videoCatalogRowByAnyId(database, id, SHORT_VIDEO_NAVIGATION_CURSOR_COLUMNS);
    } catch (error) {
      // A legacy catalog view may lack a key used by an unrelated sort.
      if (error?.errcode !== 1 || !/^no such column: /u.test(error.message)) throw error;
      current = videoCatalogRowByAnyId(database, id);
    }
    if (!current) return null;
    const filter = videoFilter(urlOrOptions?.searchParams || new URLSearchParams());
    const order = adjacentOrder(urlOrOptions);
    let fastRows = null;
    if (filter.source !== "recommended") {
      fastRows = fastHistoryAdjacentRows(database, current, direction, filter, order, 1);
      if (fastRows == null) {
        fastRows = fastLikedAdjacentRows(database, current, direction, filter, order, 1);
      }
      if (fastRows == null) {
        fastRows = fastPublishedAdjacentRows(database, current, direction, filter, order, 1);
      }
      if (fastRows == null) {
        fastRows = fastMetricAdjacentRows(database, current, direction, filter, order, 1);
      }
    }
    const adjacent = fastRows !== null
      ? fastRows[0] || null
      : filter.source === "recommended"
        ? recommendedAdjacentRow(database, current, direction, false, filter, order)
        : adjacentRow(database, current, direction, order, false, filter);
    if (!adjacent?.id) return null;
    if (fastRows !== null) return publicVideo(adjacent);
    const row = database.prepare("SELECT * FROM short_video_catalog WHERE id = ?").get(adjacent.id);
    return row ? publicVideo(row) : null;
  }

  function relatedVideos(id, urlOrOptions = {}) {
    const database = databaseOrOpen();
    const current = videoCatalogRowByAnyId(database, id, LIST_VIDEO_COLUMNS);
    if (!current) return null;
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const limit = clampInt(params.get("limit"), 24, 1, 72);
    const currentTags = recommendationTagList(current.tags_json).slice(0, 8);
    const currentTagMap = new Map(currentTags.map((tag) => [tag.toLocaleLowerCase(), tag]));
    const baseAuthor = database.prepare("SELECT author_sec_uid, author_name FROM short_videos WHERE id = ?").get(current.id) || current;
    const authorSecUid = String(baseAuthor.author_sec_uid || current.author_sec_uid || "").trim();
    const authorName = String(baseAuthor.author_name || current.author_name || "").trim();
    const effectiveAuthorSecUid = "v.author_sec_uid";
    const effectiveAuthorName = "COALESCE(v.author_name, '未知作者')";
    const candidateColumns = `
      v.id,
      ${effectiveAuthorSecUid} AS author_sec_uid,
      ${effectiveAuthorName} AS author_name,
      v.tags_json,
      v.media_type,
      v.published_at,
      v.liked_at,
      COALESCE(s.digg_count, v.digg_count, 0) AS digg_count,
      COALESCE(s.comment_count, v.comment_count, 0) AS comment_count,
      COALESCE(s.collect_count, v.collect_count, 0) AS collect_count
    `;
    const affinity = [];
    const affinityArgs = [];
    if (authorSecUid) {
      affinity.push(`${effectiveAuthorSecUid} = ?`);
      affinityArgs.push(authorSecUid);
    } else if (authorName && authorName !== "未知作者") {
      affinity.push(`${effectiveAuthorName} = ?`);
      affinityArgs.push(authorName);
    }
    for (const tag of currentTags) {
      affinity.push("v.tags_text LIKE ? ESCAPE '\\'");
      affinityArgs.push(`%${escapeLike(tag)}%`);
    }

    const candidateLimit = Math.min(720, Math.max(144, limit * 14));
    let candidates = [];
    if (affinity.length) {
      candidates = indexedRelatedCandidates(database, {
        currentTags, authorSecUid, id: current.id, candidateLimit, candidateColumns, affinity, affinityArgs
      }) ?? database.prepare(`
        SELECT ${candidateColumns}
        FROM short_videos v
        LEFT JOIN short_video_stats s ON s.video_id = v.id
        WHERE v.visibility = 'local_only'
          AND v.id <> ?
          AND (${affinity.join(" OR ")})
        ORDER BY v.published_at DESC, v.liked_at DESC, v.id DESC
        LIMIT ?
      `).all(current.id, ...affinityArgs, candidateLimit);
    }

    const seen = new Set(candidates.map((item) => String(item.id || "")));
    if (candidates.length < Math.min(candidateLimit, limit * 4)) {
      const fallbackLimit = Math.max(120, limit * 5);
      const fallback = boundedRelatedEngagementCandidates(database, current.id, fallbackLimit, candidateColumns) ?? database.prepare(`
        SELECT ${candidateColumns}
        FROM short_video_stats s INDEXED BY idx_short_video_stats_engagement
        JOIN short_videos v ON v.id = s.video_id
        WHERE v.visibility = 'local_only'
          AND v.id <> ?
        ORDER BY
          s.digg_count DESC,
          s.comment_count DESC,
          v.published_at DESC,
          v.id DESC
        LIMIT ?
      `).all(current.id, fallbackLimit);
      for (const item of fallback) {
        const candidateId = String(item.id || "");
        if (!candidateId || seen.has(candidateId)) continue;
        seen.add(candidateId);
        candidates.push(item);
      }
    }

    const currentAuthorKey = shortVideoRecommendationAuthorKey(current);
    const currentMediaType = String(current.media_type || publicVideoMedia(current, parseJsonObject(current.metadata_json)).type);
    const scored = candidates.map((candidate) => {
      const candidateTags = recommendationTagList(candidate.tags_json);
      const sharedTags = [];
      const sharedSeen = new Set();
      for (const tag of candidateTags) {
        const normalized = tag.toLocaleLowerCase();
        if (!currentTagMap.has(normalized) || sharedSeen.has(normalized)) continue;
        sharedSeen.add(normalized);
        sharedTags.push(currentTagMap.get(normalized));
      }
      const sameAuthor = Boolean(currentAuthorKey && currentAuthorKey === shortVideoRecommendationAuthorKey(candidate));
      const candidateMediaType = String(candidate.media_type || "video");
      const engagement = Math.max(0,
        Number(candidate.digg_count || 0)
        + Number(candidate.comment_count || 0) * 2
        + Number(candidate.collect_count || 0)
      );
      const score = sharedTags.length * 36
        + (sameAuthor ? 12 : 0)
        + (candidateMediaType === currentMediaType ? 3 : 0)
        + Math.log10(engagement + 2) * 2.4;
      const reason = sharedTags.length
        ? `共同话题 #${sharedTags[0]}${sharedTags.length > 1 ? ` 等 ${sharedTags.length} 个` : ""}`
        : (sameAuthor ? "同一作者" : "本地高赞");
      return { candidate, score, sharedTags, sameAuthor, reason };
    }).sort((left, right) => (
      right.score - left.score
      || Number(right.candidate.digg_count || 0) - Number(left.candidate.digg_count || 0)
      || String(right.candidate.published_at || "").localeCompare(String(left.candidate.published_at || ""))
    ));

    const selected = [];
    const selectedIds = new Set();
    const authorCounts = new Map();
    for (const item of scored) {
      if (selected.length >= limit) break;
      const candidateId = String(item.candidate.id || "");
      const authorKey = shortVideoRecommendationAuthorKey(item.candidate) || `video:${candidateId}`;
      if (!candidateId || selectedIds.has(candidateId) || Number(authorCounts.get(authorKey) || 0) >= 3) continue;
      selected.push(item);
      selectedIds.add(candidateId);
      authorCounts.set(authorKey, Number(authorCounts.get(authorKey) || 0) + 1);
    }
    for (const item of scored) {
      if (selected.length >= limit) break;
      const candidateId = String(item.candidate.id || "");
      if (!candidateId || selectedIds.has(candidateId)) continue;
      selected.push(item);
      selectedIds.add(candidateId);
    }

    const selectedIdsInOrder = selected.map((item) => String(item.candidate.id || "")).filter(Boolean);
    const selectedRows = selectedIdsInOrder.length
      ? database.prepare(`
          SELECT ${LIST_VIDEO_COLUMNS}
          FROM short_video_catalog
          WHERE id IN (${selectedIdsInOrder.map(() => "?").join(", ")})
        `).all(...selectedIdsInOrder)
      : [];
    const selectedRowsById = new Map(selectedRows.map((row) => [String(row.id || ""), row]));
    return {
      video: publicVideo(current),
      basis: {
        tags: currentTags,
        author: authorName || "未知作者"
      },
      total: selected.length,
      videos: selected.map((item) => ({
        ...publicVideo(selectedRowsById.get(String(item.candidate.id || "")) || item.candidate),
        recommendation: {
          score: Number(item.score.toFixed(2)),
          reason: item.reason,
          sharedTags: item.sharedTags,
          sameAuthor: item.sameAuthor
        }
      }))
    };
  }

  function setUserAction(id, actionType, options = {}) {
    const database = databaseOrOpen();
    const type = String(actionType || "").trim().toLowerCase();
    if (!new Set(["like", "collect", "dislike"]).has(type)) {
      const error = new Error("不支持的短视频互动类型");
      error.statusCode = 400;
      throw error;
    }
    const currentVideo = videoCatalogRowByAnyId(database, id, "id");
    if (!currentVideo?.id) {
      const error = new Error("短视频不存在");
      error.statusCode = 404;
      throw error;
    }
    const existing = database.prepare(`
      SELECT active, source, acted_at
      FROM short_video_user_actions
      WHERE local_user_id = ? AND video_id = ? AND action_type = ?
    `).get(LOCAL_SHORT_VIDEO_USER_ID, currentVideo.id, type);
    const active = Object.prototype.hasOwnProperty.call(options || {}, "active")
      ? Boolean(options.active)
      : !Boolean(existing?.active);
    const now = new Date().toISOString();
    const source = "local_web";
    database.prepare(`
      INSERT INTO short_video_user_actions (
        local_user_id, video_id, action_type, active, source, acted_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(local_user_id, video_id, action_type) DO UPDATE SET
        active = excluded.active,
        source = excluded.source,
        acted_at = excluded.acted_at,
        updated_at = excluded.updated_at
    `).run(LOCAL_SHORT_VIDEO_USER_ID, currentVideo.id, type, active ? 1 : 0, source, now, now);
    if (type === "like") {
      refreshShortVideoRelationshipFlags(database, currentVideo.id);
      catalogCache.followingAuthors = null;
    }
    if (type === "dislike") invalidateRecommendationCache();
    const updated = videoCatalogRowByAnyId(database, currentVideo.id);
    return {
      ok: true,
      videoId: currentVideo.id,
      actionType: type,
      active,
      video: publicVideo(updated, { detail: true })
    };
  }

  function setAuthorFollow(id, options = {}) {
    const database = databaseOrOpen();
    const currentVideo = videoCatalogRowByAnyId(database, id, "id, owner_user_id, author_sec_uid, author_name");
    if (!currentVideo?.id) {
      const error = new Error("短视频不存在");
      error.statusCode = 404;
      throw error;
    }
    const targetUserId = String(currentVideo.owner_user_id || "").trim();
    if (!targetUserId) {
      const error = new Error("当前作品没有可关注的作者资料");
      error.statusCode = 400;
      throw error;
    }
    const existing = database.prepare(`
      SELECT active, followed_at
      FROM short_video_follows
      WHERE local_user_id = ? AND target_user_id = ?
    `).get(LOCAL_SHORT_VIDEO_USER_ID, targetUserId);
    const active = Object.prototype.hasOwnProperty.call(options || {}, "active")
      ? Boolean(options.active)
      : !Boolean(existing?.active);
    const now = new Date().toISOString();
    database.prepare(`
      INSERT INTO short_video_follows (
        local_user_id, target_user_id, active, followed_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(local_user_id, target_user_id) DO UPDATE SET
        active = excluded.active,
        followed_at = CASE
          WHEN excluded.active = 1 THEN excluded.followed_at
          ELSE short_video_follows.followed_at
        END,
        updated_at = excluded.updated_at
    `).run(LOCAL_SHORT_VIDEO_USER_ID, targetUserId, active ? 1 : 0, active ? now : (existing?.followed_at || ""), now);
    refreshShortVideoAuthorFollowingFlags(database, targetUserId);
    catalogCache.authors = null;
    catalogCache.followingAuthors = null;
    invalidateRecommendationCache();
    const updated = videoCatalogRowByAnyId(database, currentVideo.id);
    return {
      ok: true,
      videoId: currentVideo.id,
      targetUserId,
      active,
      video: publicVideo(updated, { detail: true })
    };
  }

  function setAuthorFollowByUser(id, options = {}) {
    const database = databaseOrOpen();
    const requestedId = String(id || "").trim();
    const user = database.prepare(`
      SELECT id, sec_uid, nickname
      FROM short_video_users
      WHERE id = ? OR sec_uid = ?
      LIMIT 1
    `).get(requestedId, requestedId);
    if (!user?.id) {
      const error = new Error("关注账号不存在");
      error.statusCode = 404;
      throw error;
    }
    const existing = database.prepare(`
      SELECT active, followed_at
      FROM short_video_follows
      WHERE local_user_id = ? AND target_user_id = ?
    `).get(LOCAL_SHORT_VIDEO_USER_ID, user.id);
    const active = Object.prototype.hasOwnProperty.call(options || {}, "active")
      ? Boolean(options.active)
      : !Boolean(existing?.active);
    const now = new Date().toISOString();
    const managerUpdated = syncDownloadManagerAuthorFollow(user.sec_uid, active, now);
    database.prepare(`
      INSERT INTO short_video_follows (
        local_user_id, target_user_id, active, followed_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(local_user_id, target_user_id) DO UPDATE SET
        active = excluded.active,
        followed_at = CASE
          WHEN excluded.active = 1 THEN COALESCE(NULLIF(short_video_follows.followed_at, ''), excluded.followed_at)
          ELSE short_video_follows.followed_at
        END,
        updated_at = excluded.updated_at
    `).run(
      LOCAL_SHORT_VIDEO_USER_ID,
      user.id,
      active ? 1 : 0,
      active ? (existing?.followed_at || now) : (existing?.followed_at || ""),
      now
    );
    refreshShortVideoAuthorFollowingFlags(database, user.id);
    database.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('download_manager_following_imported_at', ?)")
      .run(now);
    catalogCache.authors = null;
    catalogCache.followingAuthors = null;
    invalidateRecommendationCache();
    return {
      ok: true,
      targetUserId: user.id,
      secUid: user.sec_uid || "",
      name: user.nickname || "未知作者",
      active,
      managerUpdated
    };
  }

  function syncDownloadManagerAuthorFollow(secUid, active, now) {
    const resolvedSecUid = String(secUid || "").trim();
    if (!downloadManagerDbPath || !resolvedSecUid || !fs.existsSync(downloadManagerDbPath)) return false;
    let managerDb = null;
    try {
      managerDb = new DatabaseSync(downloadManagerDbPath);
      managerDb.exec("PRAGMA busy_timeout = 10000");
      const columns = new Set(managerDb.prepare("PRAGMA table_info(profiles)").all().map((column) => column.name));
      if (!columns.has("is_following")) return false;
      const assignments = ["is_following = ?"];
      const values = [active ? 1 : 0];
      if (active && columns.has("following_discovered_at")) {
        assignments.push("following_discovered_at = COALESCE(following_discovered_at, ?)");
        values.push(now);
      }
      if (columns.has("updated_at")) {
        assignments.push("updated_at = ?");
        values.push(now);
      }
      values.push(resolvedSecUid);
      const result = managerDb.prepare(`
        UPDATE profiles
        SET ${assignments.join(", ")}
        WHERE sec_uid = ? AND tab = 'post'
      `).run(...values);
      return Number(result.changes || 0) > 0;
    } catch (cause) {
      const error = new Error(`下载管理器关注状态同步失败：${cause?.message || cause}`);
      error.statusCode = 503;
      throw error;
    } finally {
      try {
        managerDb?.close();
      } catch {}
    }
  }

  function recordWatch(id, options = {}) {
    const database = databaseOrOpen();
    const currentVideo = videoCatalogRowByAnyId(database, id, "id, duration_ms");
    if (!currentVideo?.id) {
      const error = new Error("短视频不存在");
      error.statusCode = 404;
      throw error;
    }
    const rawDurationMs = Number(currentVideo.duration_ms || 0);
    const rawProgressMs = Number(options.progressMs || 0);
    const durationMs = Number.isFinite(rawDurationMs) ? Math.max(0, rawDurationMs) : 0;
    const requestedProgress = Number.isFinite(rawProgressMs) ? Math.max(0, rawProgressMs) : 0;
    const progressMs = Math.round(durationMs > 0 ? Math.min(durationMs, requestedProgress) : requestedProgress);
    const completed = options.completed === true
      || (durationMs > 0 && progressMs >= Math.max(1000, durationMs - 1000));
    const now = trustWatchAcceptedAt
      ? normalizedWatchTimestamp(options.acceptedAt)
      : new Date().toISOString();
    database.prepare(`
      INSERT INTO short_video_watch_history (
        local_user_id, video_id, progress_ms, completed_count, last_watched_at
      )
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(local_user_id, video_id) DO UPDATE SET
        progress_ms = CASE
          WHEN excluded.last_watched_at >= short_video_watch_history.last_watched_at THEN excluded.progress_ms
          ELSE short_video_watch_history.progress_ms
        END,
        completed_count = MAX(short_video_watch_history.completed_count, excluded.completed_count),
        last_watched_at = MAX(short_video_watch_history.last_watched_at, excluded.last_watched_at)
    `).run(LOCAL_SHORT_VIDEO_USER_ID, currentVideo.id, progressMs, completed ? 1 : 0, now);
    const savedWatch = database.prepare(`
      SELECT progress_ms, completed_count, last_watched_at
      FROM short_video_watch_history
      WHERE local_user_id = ? AND video_id = ?
    `).get(LOCAL_SHORT_VIDEO_USER_ID, currentVideo.id);
    const completedCount = Math.max(0, Number(savedWatch?.completed_count || 0));
    return {
      ok: true,
      videoId: currentVideo.id,
      watch: {
        progressMs: Math.max(0, Number(savedWatch?.progress_ms ?? progressMs)),
        completedCount,
        completed: completedCount > 0,
        lastWatchedAt: savedWatch?.last_watched_at || now
      }
    };
  }
  function watchReceipt(id, acceptedAt) {
    const database = databaseOrOpen();
    const videoId = videoCatalogRowByAnyId(database, id, "id")?.id;
    return watchReceiptFromDatabase(database, videoId, acceptedAt);
  }

  function deleteRequestOptions(options, requestKind, requestSelector) {
    return { ...options, requestKind, requestSelector, scope: requestKind };
  }

  function replayOrThrowDelete(database, options, message, statusCode, code = "") {
    const replay = deleteJobs.lookupOperation(database, options);
    if (replay) return replay;
    const error = new Error(message);
    error.statusCode = statusCode;
    if (code) { error.code = code; error.expose = true; }
    throw error;
  }

  async function deleteVideo(id, options = {}) {
    const database = databaseOrOpen();
    const requestOptions = deleteRequestOptions(options, "single", id);
    const replay = deleteJobs.lookupOperation(database, requestOptions);
    if (replay) return replay;
    const row = videoCatalogRowByAnyId(database, id);
    if (!row) return replayOrThrowDelete(database, requestOptions, "短视频不存在", 404);
    const videoId = row.id || id;
    const fullRow = database.prepare("SELECT * FROM short_videos WHERE id = ?").get(videoId);
    if (!fullRow) return replayOrThrowDelete(database, requestOptions, "短视频记录不存在", 404);
    return deleteShortVideos(database, [fullRow], requestOptions);
  }

  async function deleteVideoGroup(id, options = {}) {
    const database = databaseOrOpen();
    const requestOptions = deleteRequestOptions(options, "group", id);
    const replay = deleteJobs.lookupOperation(database, requestOptions);
    if (replay) return replay;
    const row = videoCatalogRowByAnyId(database, id);
    if (!row) return replayOrThrowDelete(database, requestOptions, "短视频不存在", 404);
    const videoId = row.id || id;
    const fullRow = database.prepare("SELECT * FROM short_videos WHERE id = ?").get(videoId);
    if (!fullRow) return replayOrThrowDelete(database, requestOptions, "短视频记录不存在", 404);
    const groupDir = shortVideoManagedParentDir(fullRow.source_path || "");
    if (!groupDir) {
      const error = new Error("这条视频没有可安全批量删除的本地同组目录");
      error.statusCode = 400;
      throw error;
    }
    const rows = database.prepare(`
      SELECT *
      FROM short_videos
      WHERE COALESCE(NULLIF(source_path, ''), '') <> ''
    `).all().filter((item) => shortVideoManagedParentDir(item.source_path || "") === groupDir);
    return deleteShortVideos(database, rows, { ...requestOptions, groupDir });
  }

  async function deleteVideos(ids, options = {}) {
    const database = databaseOrOpen();
    const requestOptions = deleteRequestOptions(options, "batch", ids);
    const replay = deleteJobs.lookupOperation(database, requestOptions);
    if (replay) return replay;
    const canonicalIds = [];
    const seen = new Set();
    for (const id of ids || []) {
      const value = String(id || "").trim();
      if (!value) continue;
      const row = videoCatalogRowByAnyId(database, value, "id");
      const videoId = row?.id || value;
      if (seen.has(videoId)) continue;
      seen.add(videoId);
      canonicalIds.push(videoId);
    }
    if (!canonicalIds.length) return replayOrThrowDelete(database, requestOptions, "请选择要删除的短视频", 400);
    const placeholders = canonicalIds.map(() => "?").join(", ");
    const rows = database.prepare(`SELECT * FROM short_videos WHERE id IN (${placeholders})`).all(...canonicalIds);
    if (rows.length !== canonicalIds.length) return replayOrThrowDelete(
      database, requestOptions, "部分短视频记录已失效，请刷新后重试", 409, "SHORT_VIDEO_DELETE_BATCH_INCOMPLETE"
    );
    return deleteShortVideos(database, rows, requestOptions);
  }

  async function deleteShortVideos(database, rows, options = {}) {
    const fullRows = [];
    const seenIds = new Set();
    for (const row of rows || []) {
      const id = String(row?.id || "").trim();
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      fullRows.push(row);
    }
    if (!fullRows.length) {
      const error = new Error("没有可删除的短视频记录");
      error.statusCode = 404;
      throw error;
    }
    const videoIds = fullRows.map((item) => item.id);
    const firstRow = fullRows[0];
    const deleteFiles = options.deleteFiles !== false;
    if (deleteFiles) {
      const result = await deleteJobs.execute(fullRows, options);
      catalogCache.key = null;
      catalogCache.summary = null;
      catalogCache.authors = null;
      return result;
    }
    if (options.operationId) {
      const result = await deleteJobs.executeLogical(fullRows, options);
      catalogCache.key = null;
      catalogCache.summary = null;
      catalogCache.authors = null;
      return result;
    }

    const now = new Date().toISOString();
    database.exec("BEGIN");
    try {
      deleteShortVideoRows(database, videoIds);
      database.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('deleted_at', ?)").run(now);
      database.exec("COMMIT");
    } catch (error) {
      try {
        database.exec("ROLLBACK");
      } catch {}
      throw error;
    }
    let deletedStoredCovers = 0;
    let coverCleanupError = "";
    try {
      deletedStoredCovers = coverBlobDatabase.removeMany(videoIds);
    } catch (error) {
      coverCleanupError = String(error?.message || error);
      console.warn("[short-video-cover-delete]", coverCleanupError);
    }
    catalogCache.key = null;
    catalogCache.summary = null;
    catalogCache.authors = null;
    return {
      ok: true,
      id: firstRow.id,
      ids: videoIds,
      count: videoIds.length,
      scope: options.scope || "single",
      groupDir: options.groupDir ? shortVideoRelativePath(options.groupDir) : "",
      title: firstRow.title || firstRow.description || firstRow.file_name || "",
      deletedFiles: [],
      deletedStoredCovers,
      coverCleanupError,
      missingFiles: [],
      skippedFiles: [],
      emptyRemovedPaths: []
    };
  }

  function deleteShortVideoRows(database, videoIds) {
    const ids = uniqueTextArray(videoIds, { maxItems: 10000, maxLength: 200 });
    if (!ids.length) return;
    const placeholders = ids.map(() => "?").join(", ");
    for (const table of [
      "short_video_stats",
      "short_video_assets",
      "short_video_user_actions",
      "short_video_collection_items",
      "short_video_watch_history",
      "short_video_local_comments",
      "short_video_remote_comments",
      "short_video_import_items"
    ]) {
      database.prepare(`DELETE FROM ${table} WHERE video_id IN (${placeholders})`).run(...ids);
    }
    return Number(database.prepare(`DELETE FROM short_videos WHERE id IN (${placeholders})`).run(...ids).changes || 0);
  }

  function shortVideoManagedParentDir(filePath) {
    if (!filePath) return "";
    const resolved = path.resolve(String(filePath || ""));
    if (!isShortVideoManagedPath(resolved)) return "";
    const dir = path.dirname(resolved);
    const rootsResolved = roots.map((item) => path.resolve(item));
    if (rootsResolved.some((root) => dir === root) || dir === path.resolve(coverCacheDir)) return "";
    return dir;
  }

  function removeEmptyShortVideoParents(filePaths) {
    const removed = [];
    const rootsResolved = roots.map((item) => path.resolve(item));
    for (const filePath of filePaths || []) {
      let current = path.dirname(path.resolve(filePath));
      while (current && rootsResolved.some((root) => isPathInsideRoot(current, root)) && !rootsResolved.some((root) => current === root)) {
        try {
          const entries = fs.readdirSync(current);
          if (entries.length) break;
          fs.rmdirSync(current);
          removed.push(shortVideoRelativePath(current));
          current = path.dirname(current);
        } catch {
          break;
        }
      }
    }
    return uniqueTextArray(removed, { maxItems: 80, maxLength: 1000 });
  }

  function isShortVideoManagedPath(filePath) {
    const resolved = path.resolve(filePath);
    return roots.some((root) => isPathInsideRoot(resolved, path.resolve(root)))
      || isPathInsideRoot(resolved, path.resolve(coverCacheDir));
  }

  function shortVideoRelativePath(filePath) {
    const resolved = path.resolve(filePath);
    for (const root of roots) {
      const rootPath = path.resolve(root);
      if (isPathInsideRoot(resolved, rootPath)) return path.relative(rootPath, resolved);
    }
    const cacheRoot = path.resolve(coverCacheDir);
    if (isPathInsideRoot(resolved, cacheRoot)) return path.join("[封面缓存]", path.relative(cacheRoot, resolved));
    return resolved;
  }

  function videoFile(id, options = {}) {
    const row = videoCatalogRowByAnyId(
      databaseOrOpen(),
      id,
      "id, source_path, file_name, title, author_name, duration_ms, size_bytes, mtime_ms, actual_width, actual_height, actual_bit_rate, actual_codec, actual_frame_rate",
      videoFileIdStatements
    );
    if (options.allowMissing && row?.source_path) {
      return {
        id: row.id || id,
        path: path.resolve(row.source_path),
        fileName: row.file_name || path.basename(row.source_path),
        title: row.title || row.file_name || path.basename(row.source_path),
        authorName: row.author_name || "未知作者",
        durationMs: Math.max(0, Number(row.duration_ms || 0)),
        type: "video",
        ext: path.extname(row.source_path).toLowerCase(),
        size: Math.max(0, Number(row.size_bytes || 0)),
        cacheVersion: shortVideoMediaVersion(row.mtime_ms),
        actualWidth: Math.max(0, Number(row.actual_width || 0)),
        actualHeight: Math.max(0, Number(row.actual_height || 0)),
        actualBitRate: Math.max(0, Number(row.actual_bit_rate || 0)),
        actualCodec: String(row.actual_codec || "").trim().toLowerCase(),
        actualFrameRate: Math.max(0, Number(row.actual_frame_rate || 0))
      };
    }
    const file = fileFromRow(row, "video");
    if (file) {
      file.fileName = row?.file_name || path.basename(row?.source_path || file.path);
      file.title = row?.title || file.fileName;
      file.authorName = row?.author_name || "未知作者";
      file.durationMs = Math.max(0, Number(row?.duration_ms || 0));
      file.cacheVersion = shortVideoMediaVersion(row?.mtime_ms);
      file.actualWidth = Math.max(0, Number(row?.actual_width || 0));
      file.actualHeight = Math.max(0, Number(row?.actual_height || 0));
      file.actualBitRate = Math.max(0, Number(row?.actual_bit_rate || 0));
      file.actualCodec = String(row?.actual_codec || "").trim().toLowerCase();
      file.actualFrameRate = Math.max(0, Number(row?.actual_frame_rate || 0));
    }
    return file;
  }

  function updateActualVideoPlaybackMetadata(id, metadata = {}) {
    const database = databaseOrOpen();
    const row = videoCatalogRowByAnyId(database, id, "id, actual_width, actual_height, actual_bit_rate, actual_codec, actual_frame_rate");
    if (!row?.id) return null;
    const width = Math.max(0, Math.round(Number(metadata.width || 0)));
    const height = Math.max(0, Math.round(Number(metadata.height || 0)));
    const bitRate = Math.max(0, Math.round(Number(metadata.bitRate || 0)));
    const codec = String(metadata.codec || "").trim().toLowerCase().slice(0, 32);
    const frameRate = Math.max(0, Number(metadata.frameRate || 0));
    if (!width && !height && !bitRate && !codec && !frameRate) return null;
    const changed = (width > 0 && width !== Number(row.actual_width || 0))
      || (height > 0 && height !== Number(row.actual_height || 0))
      || (bitRate > 0 && bitRate !== Number(row.actual_bit_rate || 0))
      || (codec && codec !== String(row.actual_codec || "").trim().toLowerCase())
      || (frameRate > 0 && frameRate !== Number(row.actual_frame_rate || 0));
    const probedAt = String(metadata.probedAt || new Date().toISOString());
    database.prepare(`
      UPDATE short_videos SET
        actual_width=CASE WHEN ?>0 THEN ? ELSE actual_width END,
        actual_height=CASE WHEN ?>0 THEN ? ELSE actual_height END,
        actual_bit_rate=CASE WHEN ?>0 THEN ? ELSE actual_bit_rate END,
        actual_codec=CASE WHEN ?<>'' THEN ? ELSE actual_codec END,
        actual_frame_rate=CASE WHEN ?>0 THEN ? ELSE actual_frame_rate END,
        actual_pixels=CASE WHEN ?>0 AND ?>0 THEN ? * ? ELSE actual_pixels END,
        actual_long_edge=CASE WHEN ?>0 OR ?>0 THEN MAX(?, ?) ELSE actual_long_edge END,
        actual_probed_at=?,
        actual_probe_error=''
      WHERE id=?
    `).run(
      width, width,
      height, height,
      bitRate, bitRate,
      codec, codec,
      frameRate, frameRate,
      width, height, width, height,
      width, height, width, height,
      probedAt,
      row.id
    );
    return { id: row.id, width, height, bitRate, codec, frameRate, probedAt, changed };
  }

  function musicFile(id) {
    const row = videoCatalogRowByAnyId(databaseOrOpen(), id, "id, music_path");
    return safeStoredFile(row?.music_path || "", "audio", row?.id || id);
  }

  function galleryFile(id, index = 0) {
    const database = databaseOrOpen();
    const row = videoCatalogRowByAnyId(database, id, "id, source_path, cover_path");
    if (!row) return null;
    const normalizedIndex = clampInt(index, 0, 0, 9999);
    const asset = database.prepare(`
      SELECT asset_type, local_path, mtime_ms
      FROM short_video_assets
      WHERE video_id = ?
        AND asset_type IN (?, ?)
      LIMIT 1
    `).get(row.id, galleryAssetType(normalizedIndex, "image"), galleryAssetType(normalizedIndex, "video"));
    const fallbackPath = normalizedIndex === 0 ? (row.cover_path || row.source_path || "") : "";
    const localPath = asset?.local_path || fallbackPath;
    const type = String(asset?.asset_type || "").startsWith("gallery_video:")
      || VIDEO_EXTS.has(path.extname(localPath).toLowerCase())
      ? "video"
      : "image";
    const file = safeStoredFile(localPath, type, `${row.id}:gallery:${normalizedIndex}`);
    if (file) file.cacheVersion = shortVideoMediaVersion(asset?.mtime_ms || safeStat(localPath)?.mtimeMs || 0);
    return file;
  }

  function captureImageSource(database, readSource) {
    const source = readSource();
    if (!source) return null;
    const identity = JSON.stringify(source);
    return {
      source,
      isCurrentSource() {
        if (db !== database) return false;
        try {
          return JSON.stringify(readSource()) === identity;
        } catch {
          return false;
        }
      }
    };
  }

  async function imageFileFromSource(owner, { signal } = {}) {
    if (!owner || signal?.aborted || !owner.isCurrentSource()) return null;
    const source = owner.source;
    if (!source.path) return null;
    const filePath = path.resolve(source.path);
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch (error) {
      if (signal?.aborted || !owner.isCurrentSource()) return null;
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    }
    if (signal?.aborted || !owner.isCurrentSource() || !stat.isFile()
      || (source.type === "image" && stat.size <= 0)) return null;
    const modifiedAt = stat.mtime.toISOString();
    return {
      id: source.fileId,
      path: filePath,
      type: source.type,
      ext: path.extname(filePath).toLowerCase(),
      size: stat.size,
      modifiedAt,
      cacheMtime: JSON.stringify([modifiedAt, Number(stat.mtimeMs ?? stat.mtime.getTime()), String(stat.dev ?? ""), String(stat.ino ?? "")]),
      cacheVersion: shortVideoMediaVersion(source.cacheVersionMtimeMs || stat.mtimeMs),
      diskIdentity: localImageDiskIdentity(filePath, stat),
      isCurrentSource: owner.isCurrentSource
    };
  }

  async function galleryFileAsync(id, index = 0, options = {}) {
    if (options.signal?.aborted) return null;
    const database = databaseOrOpen();
    const normalizedIndex = clampInt(index, 0, 0, 9999);
    const owner = captureImageSource(database, () => {
      const row = videoCatalogRowByAnyId(database, id,
        "id, source_path, cover_path, mtime_ms, updated_at");
      if (!row) return null;
      const asset = database.prepare(`
        SELECT id, asset_type, local_path, mtime_ms, size_bytes, updated_at
        FROM short_video_assets
        WHERE video_id = ?
          AND asset_type IN (?, ?)
        LIMIT 1
      `).get(row.id, galleryAssetType(normalizedIndex, "image"), galleryAssetType(normalizedIndex, "video"));
      const fallbackPath = normalizedIndex === 0 ? (row.cover_path || row.source_path || "") : "";
      const localPath = asset?.local_path || fallbackPath;
      const type = String(asset?.asset_type || "").startsWith("gallery_video:")
        || VIDEO_EXTS.has(path.extname(localPath).toLowerCase()) ? "video" : "image";
      return {
        row,
        asset: asset || null,
        path: localPath,
        type,
        cacheVersionMtimeMs: asset?.mtime_ms || 0,
        fileId: `${row.id}:gallery:${normalizedIndex}`
      };
    });
    return imageFileFromSource(owner, options);
  }

  function coverFile(id) {
    const database = databaseOrOpen();
    const row = videoCatalogRowByAnyId(database, id, "id, cover_path, cover_source, mtime_ms");
    if (!row) return null;
    if (row.cover_source === SQLITE_SHORT_VIDEO_COVER_SOURCE) {
      const stored = coverBlobDatabase.get(row.id);
      if (!stored) return null;
      return {
        id: row.id,
        type: "image",
        ext: ".jpg",
        mimeType: stored.mimeType,
        buffer: stored.imageBuffer,
        size: stored.byteLength,
        modifiedAt: stored.updatedAt,
        cacheVersion: `${stored.sourceFingerprint || row.mtime_ms || ""}-${stored.generationVersion}`
      };
    }
    if (!row.cover_path) return null;
    return safeStoredFile(row.cover_path, "image");
  }

  async function coverFileAsync(id, options = {}) {
    if (options.signal?.aborted) return null;
    const database = databaseOrOpen();
    const owner = captureImageSource(database, () => {
      const row = videoCatalogRowByAnyId(database, id,
        "id, source_path, cover_path, cover_source, mtime_ms, updated_at");
      return row ? { row, path: row.cover_path, type: "image", fileId: `${row.id}:cover` } : null;
    });
    if (!owner) return null;
    const row = owner.source.row;
    if (row.cover_source === SQLITE_SHORT_VIDEO_COVER_SOURCE) {
      const stored = coverBlobDatabase.get(row.id);
      if (!stored || options.signal?.aborted || !owner.isCurrentSource()) return null;
      return {
        id: row.id,
        type: "image",
        ext: ".jpg",
        mimeType: stored.mimeType,
        buffer: stored.imageBuffer,
        size: stored.byteLength,
        modifiedAt: stored.updatedAt,
        cacheVersion: `${stored.sourceFingerprint || row.mtime_ms || ""}-${stored.generationVersion}`,
        isCurrentSource: owner.isCurrentSource
      };
    }
    return imageFileFromSource(owner, options);
  }

  function coverBackfillStatus(sampleLimit = 8) {
    const database = databaseOrOpen();
    const missing = missingCoverCount(database);
    const sample = missingCoverRows(database, clampInt(sampleLimit, 8, 0, 50)).map((row) => ({
      id: row.id || "",
      awemeId: row.aweme_id || "",
      title: row.title || row.description || row.file_name || "",
      sourcePath: row.source_path || "",
      authorName: row.author_name || ""
    }));
    return {
      dbPath,
      missing,
      sample
    };
  }

  function migrateLegacyCoverFiles(options = {}) {
    const result = coverStorage.migrateLegacyCoverFiles(databaseOrOpen(), options);
    catalogCache.key = null;
    return result;
  }

  function coverStorageStatus(options = {}) {
    return coverStorage.status(databaseOrOpen(), options);
  }

  function backfillMissingCovers(options = {}) {
    const limit = clampInt(options.limit, 50, 0, 50000);
    const database = databaseOrOpen();
    const startedAt = new Date().toISOString();
    const beforeMissing = missingCoverCount(database);
    const rows = missingCoverRows(database, limit || beforeMissing);
    const generated = ensureGeneratedCovers(database, rows, rows.length);
    const afterMissing = missingCoverCount(database);
    const finishedAt = new Date().toISOString();
    if (generated > 0) {
      database.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('cover_backfill_at', ?)").run(finishedAt);
      catalogCache.key = null;
      catalogCache.summary = null;
      catalogCache.authors = null;
    }
    return {
      ok: true,
      dbPath,
      startedAt,
      finishedAt,
      beforeMissing,
      selected: rows.length,
      generated,
      skipped: Math.max(0, rows.length - generated),
      afterMissing
    };
  }

  async function backfillMissingCoversAsync(options = {}) {
    const limit = clampInt(options.limit, 50, 0, 50000);
    const concurrency = clampInt(options.concurrency, 2, 1, 16);
    const database = databaseOrOpen();
    const startedAt = new Date().toISOString();
    const beforeMissing = missingCoverCount(database);
    const rows = missingCoverRows(database, limit || beforeMissing);
    const generated = await ensureGeneratedCoversAsync(database, rows, rows.length, {
      concurrency,
      onProgress: options.onProgress
    });
    const afterMissing = missingCoverCount(database);
    const finishedAt = new Date().toISOString();
    if (generated > 0) {
      database.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('cover_backfill_at', ?)").run(finishedAt);
      catalogCache.key = null;
      catalogCache.summary = null;
      catalogCache.authors = null;
    }
    return {
      ok: true,
      dbPath,
      startedAt,
      finishedAt,
      beforeMissing,
      selected: rows.length,
      generated,
      skipped: Math.max(0, rows.length - generated),
      afterMissing,
      concurrency
    };
  }

  function missingCoverCount(database) {
    return coverStorage.missingCount(database);
  }

  function missingCoverRows(database, limit) {
    return coverStorage.missingRows(database, limit);
  }

  function rowHasUsableCover(row) {
    return coverStorage.hasUsableCover(row);
  }

  function ensureGeneratedCovers(database, rows, maxCount) {
    if (!maxCount || maxCount <= 0) return 0;
    let generated = 0;
    for (const row of rows) {
      if (generated >= maxCount) return generated;
      if (!row || rowHasUsableCover(row)) continue;
      const storedCover = generateCoverForRow(row);
      if (!storedCover) continue;
      if (coverStorage.linkGeneratedCover(database, row, storedCover)) generated += 1;
    }
    return generated;
  }

  async function ensureGeneratedCoversAsync(database, rows, maxCount, options = {}) {
    if (!maxCount || maxCount <= 0) return 0;
    const selectedRows = rows.slice(0, maxCount);
    if (!selectedRows.length) return 0;
    const concurrency = clampInt(options.concurrency, 2, 1, 16);
    const workerCount = Math.min(concurrency, selectedRows.length);
    let nextIndex = 0;
    let processed = 0;
    let generated = 0;

    async function worker() {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= selectedRows.length) return;
        const row = selectedRows[index];
        let didGenerate = false;
        if (row && !rowHasUsableCover(row)) {
          const storedCover = await generateCoverForRowAsync(row);
          if (storedCover) didGenerate = coverStorage.linkGeneratedCover(database, row, storedCover);
        }
        processed += 1;
        if (didGenerate) generated += 1;
        options.onProgress?.({
          processed,
          total: selectedRows.length,
          generated,
          skipped: processed - generated,
          concurrency
        });
      }
    }

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return generated;
  }

  function generateCoverForRow(row) {
    if (!row?.source_path || !fs.existsSync(row.source_path)) return "";
    try {
      const fingerprint = coverStorage.sourceFingerprint(row);
      if (coverBlobDatabase.has(row.id, fingerprint)) return coverBlobDatabase.get(row.id);
      const buffer = extractCoverFrame(row.source_path, {
        duration: Number(row.duration_ms || 0) > 0 ? Number(row.duration_ms) / 1000 : undefined,
        ffmpegPath,
        maxBytes: coverMaxBytes,
        timeoutMs: 15000
      });
      return coverBlobDatabase.put(row.id, buffer, {
        sourceFingerprint: fingerprint,
        sourceMtimeMs: row.mtime_ms,
        generationVersion: SHORT_VIDEO_COVER_GENERATION_VERSION
      });
    } catch (error) {
      console.warn("[short-video-cover]", row.id || row.source_path, error.message || error);
      return "";
    }
  }

  async function generateCoverForRowAsync(row) {
    if (!row?.source_path || !fs.existsSync(row.source_path)) return "";
    try {
      const fingerprint = coverStorage.sourceFingerprint(row);
      if (coverBlobDatabase.has(row.id, fingerprint)) return coverBlobDatabase.get(row.id);
      const buffer = await extractCoverFrameAsync(row.source_path, {
        duration: Number(row.duration_ms || 0) > 0 ? Number(row.duration_ms) / 1000 : undefined,
        ffmpegPath,
        maxBytes: coverMaxBytes,
        timeoutMs: 15000
      });
      return coverBlobDatabase.put(row.id, buffer, {
        sourceFingerprint: fingerprint,
        sourceMtimeMs: row.mtime_ms,
        generationVersion: SHORT_VIDEO_COVER_GENERATION_VERSION
      });
    } catch (error) {
      console.warn("[short-video-cover]", row.id || row.source_path, error.message || error);
      return "";
    }
  }

  function scan(inputRoot = "") {
    const root = String(inputRoot || "").trim() ? path.resolve(String(inputRoot).trim()) : roots[0] || "";
    if (!root) {
      const error = new Error("没有配置短视频点赞目录");
      error.statusCode = 400;
      throw error;
    }
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      const error = new Error(`短视频点赞目录不存在：${root}`);
      error.statusCode = 400;
      throw error;
    }

    const now = new Date().toISOString();
    const database = databaseOrOpen();
    const foundIds = new Set();
    const upsert = shortVideoUpsertStatement(database);
    const normalized = normalizedUpsertStatements(database, coverCacheDir);
    const resolveExistingCanonical = canonicalShortVideoBySourcePathStatement(database);
    const writeBatch = (items) => {
      if (!items.length) return;
      database.exec("BEGIN IMMEDIATE");
      try {
        for (const item of items) {
          applyCanonicalShortVideoIdentity(database, resolveExistingCanonical, item);
          deleteJobs.assertPathWritesAllowed(database, shortVideoItemPaths(item), { videoId: item.id });
          foundIds.add(item.id);
          upsert.run(...videoRowValues(item, now));
          // 文件所在目录只表示物理存储位置。统一存储后，作者作品也可能位于
          // likes 目录，不能据此推断“我的喜欢”关系。
          upsertNormalizedItem(normalized, item, now);
          pruneSourcePathDuplicates(database, item);
        }
        database.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('scanned_at', ?)").run(now);
        database.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('source_root', ?)").run(root);
        database.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('scanner_version', '2')").run();
        database.exec("COMMIT");
      } catch (error) {
        try {
          database.exec("ROLLBACK");
        } catch {}
        throw error;
      }
    };

    let scannedFiles = 0;
    let imported = 0;
    const batch = [];
    const galleryDirectories = new Set();
    const enqueueItem = (item) => {
      if (!item) return;
      batch.push(item);
      imported += 1;
      if (batch.length >= 500) writeBatch(batch.splice(0));
    };
    for (const filePath of walkFiles(root)) {
      const ext = path.extname(filePath).toLowerCase();
      if (ext === ".json" && /_data\.json$/i.test(path.basename(filePath))) {
        galleryDirectories.add(path.dirname(filePath));
      }
      if (!VIDEO_EXTS.has(ext)) continue;
      scannedFiles += 1;
      enqueueItem(parseVideoFile(root, filePath));
    }
    for (const dir of [...galleryDirectories].sort((left, right) => left.localeCompare(right))) {
      const item = parseGalleryDirectory(root, dir);
      if (!item) continue;
      scannedFiles += item.galleryItems.length;
      enqueueItem(item);
    }
    if (batch.length) writeBatch(batch.splice(0));
    deleteMissingImportedVideos(database, foundIds);
    refreshShortVideoRelationshipFlags(database);
    coverStorage.reconcile(database);
    return { ok: true, root, scannedFiles, imported, scannedAt: now, summary: summary() };
  }

  function importDownloadManagerDb(inputDbPath, options = {}) {
    const rawSourceDbPath = String(inputDbPath || "").trim();
    if (!rawSourceDbPath) {
      const error = new Error("没有提供抖音下载器数据库路径");
      error.statusCode = 400;
      throw error;
    }
    const sourceDbPath = path.resolve(rawSourceDbPath);
    if (!fs.existsSync(sourceDbPath) || !safeStat(sourceDbPath)?.isFile()) {
      const error = new Error(`抖音下载器数据库不存在：${sourceDbPath}`);
      error.statusCode = 400;
      throw error;
    }

    const now = new Date().toISOString();
    const targetDb = databaseOrOpen();
    const sourceDb = new DatabaseSync(sourceDbPath, { readOnly: true });
    let journalTransaction = false;
    try {
      if (options.incremental) {
        sourceDb.exec("PRAGMA busy_timeout=1000; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-8192; BEGIN");
        targetDb.exec("BEGIN IMMEDIATE");
        journalTransaction = true;
        const batch = readDownloadManagerChangeBatch(sourceDb, targetDb, sourceDbPath, options);
        if (batch) {
          if (!batch.advanced) return emptyDownloadManagerChangeResult(batch);
          let result;
          try {
            installDownloadManagerBatchScope(sourceDb, targetDb, batch);
            result = importDownloadManagerSource({ sourceDb, sourceDbPath, targetDb, now,
              options: { ...options, skipSummary: true, changeBatch: batch } });
            commitDownloadManagerChangeCursor(targetDb, batch);
            targetDb.exec("COMMIT");
            journalTransaction = false;
          } catch (error) {
            try { targetDb.exec("ROLLBACK"); } catch {}
            throw error;
          }
          const coverIds = result.coverReconcileIds || [];
          delete result.coverReconcileIds;
          if (coverIds.length) {
            try { coverStorage.reconcile(targetDb, coverIds); }
            catch (error) { console.warn("[short-video-sync-cover-cleanup]", error.message || error); }
          }
          return { ...emptyDownloadManagerChangeResult(batch), ...result, changeJournal: true };
        }
        targetDb.exec("ROLLBACK");
        journalTransaction = false;
        sourceDb.exec("ROLLBACK");
        if (options.requireChangeJournal) {
          return { ok: false, requiresJournalUpgrade: true, hasMore: false,
            message: "下载器尚未初始化增量日志，请升级并重启下载管理器" };
        }
      }
      return importDownloadManagerSource({ sourceDb, sourceDbPath, targetDb, now, options });
    } finally {
      if (journalTransaction) { try { targetDb.exec("ROLLBACK"); } catch {} }
      sourceDb.close();
    }
  }

  function importDownloadManagerSource({ sourceDb, sourceDbPath, targetDb, now, options }) {
    const scope = options.changeBatch || null;
    const upsert = shortVideoUpsertStatement(targetDb);
    const resolveExistingCanonical = canonicalShortVideoBySourcePathStatement(targetDb);
    const normalized = normalizedUpsertStatements(targetDb, coverCacheDir);
    const batchId = `download-manager:${hashText(`${sourceDbPath}:${now}`).slice(0, 24)}`;
    const profileColumns = new Set(sourceDb.prepare("PRAGMA table_info(profiles)").all().map((row) => row.name));
    const linkColumns = new Set(sourceDb.prepare("PRAGMA table_info(links)").all().map((row) => row.name));
    const profileColumn = (column, alias = `profile_${column}`) => (
      profileColumns.has(column) ? `p.${column} AS ${alias}` : `NULL AS ${alias}`
    );
    const sourceStatsSeenSql = linkColumns.has("last_seen_at") ? "COALESCE(l.last_seen_at, '')" : "COALESCE(l.downloaded_at, '')";
    const includePosts = Boolean(options.includePosts);
    const includeSummary = !options.skipSummary;
    const profileWhere = includePosts ? "p.tab IN ('like', 'post')" : "p.tab = 'like'";
    const membershipSync = syncDownloadManagerSourceMemberships(targetDb, sourceDb, now, scope);
    let profileSync = {
      profilesSeen: 0,
      profilesChanged: 0,
      profileUsersChanged: 0,
      accountStatesChanged: 0,
      videoAuthorsChanged: 0,
      profileHistoriesChanged: 0
    };
    const incremental = Boolean(options.incremental);
    const backfillStatsLimit = incremental && !scope
      ? clampInt(options.backfillStatsLimit, DEFAULT_DOWNLOAD_MANAGER_STATS_BACKFILL_LIMIT, 0, 100000)
      : 0;
    const watermarkKey = "download_manager_downloaded_watermark";
    const statsBackfillWatermarkKey = "download_manager_stats_backfilled_watermark";
    const statsSeenWatermarkKey = "download_manager_stats_seen_watermark";
    const galleryImportVersionKey = "download_manager_gallery_import_version";
    const previousWatermark = incremental ? metaValue(targetDb, watermarkKey) : "";
    const previousStatsBackfillWatermark = incremental ? metaValue(targetDb, statsBackfillWatermarkKey) : "";
    const previousStatsSeenWatermark = incremental ? metaValue(targetDb, statsSeenWatermarkKey) : "";
    const needsGalleryBackfill = !scope && metaValue(targetDb, galleryImportVersionKey) !== DOWNLOAD_MANAGER_GALLERY_IMPORT_VERSION;
    const sourceSelect = `
      SELECT
        l.*,
        CASE
          WHEN EXISTS (
            SELECT 1
            FROM links liked_link${scope ? " INDEXED BY idx_links_aweme" : ""}
            JOIN profiles liked_profile ON liked_profile.id = liked_link.profile_id
            WHERE liked_link.aweme_id = l.aweme_id
              AND liked_link.status = 'downloaded'
              AND liked_profile.tab = 'like'
          ) THEN 'like'
          ELSE p.tab
        END AS profile_tab,
        p.sec_uid AS profile_sec_uid,
        p.url AS profile_url,
        ${profileColumn("uid")},
        ${profileColumn("nickname")},
        ${profileColumn("avatar_url")},
        ${profileColumn("unique_id")},
        ${profileColumn("short_id")},
        ${profileColumn("signature")},
        ${profileColumn("ip_location")},
        ${profileColumn("following_count")},
        ${profileColumn("follower_count")},
        ${profileColumn("total_favorited")},
        ${profileColumn("aweme_count")},
        ${profileColumn("favoriting_count")},
        ${profileColumn("gender")},
        ${profileColumn("age")},
        ${profileColumn("verification")},
        ${profileColumn("profile_collected_at")},
        ${profileColumn("profile_raw_json")}
      FROM ${scope ? "temp.short_video_sync_work sync CROSS JOIN links l INDEXED BY idx_links_aweme ON l.aweme_id = sync.id" : "links l"}
      JOIN profiles p ON p.id = l.profile_id
    `;
    const sourceHasStatsWhere = `(
      COALESCE(l.digg_count, 0) > 0 OR
      COALESCE(l.comment_count, 0) > 0 OR
      COALESCE(l.collect_count, 0) > 0 OR
      COALESCE(l.share_count, 0) > 0
    )`;
    const sourceBestRowOrder = `
      CASE WHEN ${sourceHasStatsWhere} THEN 1 ELSE 0 END DESC,
      (
        CASE WHEN l.digg_count IS NOT NULL THEN 1 ELSE 0 END +
        CASE WHEN l.comment_count IS NOT NULL THEN 1 ELSE 0 END +
        CASE WHEN l.collect_count IS NOT NULL THEN 1 ELSE 0 END +
        CASE WHEN l.share_count IS NOT NULL THEN 1 ELSE 0 END
      ) DESC,
      ${sourceStatsSeenSql} DESC,
      COALESCE(l.downloaded_at, '') DESC,
      l.id DESC
    `;
    const sourceMaxRow = scope ? null : sourceDb.prepare(`
      SELECT MAX(COALESCE(l.downloaded_at, '')) AS maxDownloadedAt
      FROM links l
      JOIN profiles p ON p.id = l.profile_id
      WHERE ${profileWhere}
        AND l.status = 'downloaded'
    `).get();
    const sourceMaxDownloadedAt = sourceMaxRow?.maxDownloadedAt || "";
    const sourceMaxStatsSeenAt = scope ? "" : sourceDb.prepare(`
      SELECT MAX(${sourceStatsSeenSql}) AS maxStatsSeenAt
      FROM links l JOIN profiles p ON p.id = l.profile_id
      WHERE ${profileWhere} AND l.status = 'downloaded' AND ${sourceHasStatsWhere}
    `).get()?.maxStatsSeenAt || "";
    const sourceWhere = [profileWhere, "l.status = 'downloaded'"];
    const sourceArgs = [];
    if (scope) sourceWhere.push("l.aweme_id IN (SELECT id FROM temp.short_video_sync_work)");
    if (incremental && previousWatermark && !scope) {
      sourceWhere.push("COALESCE(l.downloaded_at, '') > ?");
      sourceArgs.push(previousWatermark);
    }
    let sourceRows = scope && !scope.workIds.length ? [] : sourceDb.prepare(`
      ${sourceSelect}
      WHERE ${sourceWhere.join(" AND ")}
      ORDER BY ${sourceBestRowOrder}
    `).all(...sourceArgs);
    const incrementalRows = sourceRows.length;
    let statsRefreshRows = 0; if (incremental && previousStatsSeenWatermark && !scope) {
      const knownAwemeIds = new Set(sourceRows.map((row) => String(row.aweme_id || "").trim()).filter(Boolean));
      const refreshedRows = sourceDb.prepare(`
        ${sourceSelect}
        WHERE ${profileWhere} AND l.status = 'downloaded'
          AND ${sourceStatsSeenSql} > ? AND ${sourceHasStatsWhere}
        ORDER BY ${sourceBestRowOrder}
      `).all(previousStatsSeenWatermark);
      for (const row of refreshedRows) {
        const awemeId = String(row.aweme_id || "").trim();
        if (!awemeId || knownAwemeIds.has(awemeId)) continue;
        knownAwemeIds.add(awemeId);
        sourceRows.push(row);
        statsRefreshRows += 1;
      }
    }
    const galleryBackfillIds = needsGalleryBackfill
      ? sourceDb.prepare(`
          SELECT DISTINCT l.aweme_id
          FROM links l
          JOIN profiles p ON p.id = l.profile_id
          WHERE ${profileWhere}
            AND l.status = 'downloaded'
            AND COALESCE(l.aweme_id, '') <> ''
            AND (
              LOWER(COALESCE(l.kind, '')) = 'note' OR
              LOWER(COALESCE(l.media_type, '')) IN ('gallery', 'image', 'images')
            )
          ORDER BY l.aweme_id
        `).all().map((row) => String(row.aweme_id || "").trim()).filter(Boolean)
      : [];
    const galleryBackfillRow = needsGalleryBackfill
      ? sourceDb.prepare(`
          ${sourceSelect}
          WHERE ${profileWhere}
            AND l.status = 'downloaded'
            AND l.aweme_id = ?
          ORDER BY ${sourceBestRowOrder}
          LIMIT 1
        `)
      : null;
    let backfillCandidates = 0;
    let backfillRows = 0;

    const shouldBackfillStats = backfillStatsLimit > 0 && (options.forceStatsBackfill || !previousStatsBackfillWatermark);
    if (shouldBackfillStats) {
      const knownAwemeIds = new Set(sourceRows.map((row) => String(row.aweme_id || "").trim()).filter(Boolean));
      const idsNeedingStats = downloadManagerStatsBackfillIds(targetDb, backfillStatsLimit)
        .filter((id) => !knownAwemeIds.has(id));
      backfillCandidates = idsNeedingStats.length;
      const extraRows = [];
      for (const chunk of chunkArray(idsNeedingStats, DOWNLOAD_MANAGER_BACKFILL_CHUNK_SIZE)) {
        if (!chunk.length) continue;
        const placeholders = chunk.map(() => "?").join(", ");
        const rows = sourceDb.prepare(`
          ${sourceSelect}
          WHERE ${profileWhere}
            AND l.status = 'downloaded'
            AND COALESCE(l.aweme_id, '') IN (${placeholders})
            AND ${sourceHasStatsWhere}
          ORDER BY ${sourceBestRowOrder}
        `).all(...chunk);
        for (const row of rows) {
          const awemeId = String(row.aweme_id || "").trim();
          if (!awemeId || knownAwemeIds.has(awemeId)) continue;
          knownAwemeIds.add(awemeId);
          extraRows.push(row);
        }
      }
      backfillRows = extraRows.length;
      if (extraRows.length) sourceRows = sourceRows.concat(extraRows);
    }

    let imported = 0;
    let updated = 0;
    let skipped = 0;
    let skippedNoPlayableVideo = 0;
    let skippedNotDownloaded = 0;
    let skippedDuplicate = 0;
    let galleryBackfillRows = 0;
    const seenIds = new Set();
    const importedIds = new Set();
    const coverReconcileIds = new Set();

    if (!sourceRows.length && !galleryBackfillIds.length) {
      profileSync = syncDownloadManagerProfiles(targetDb, sourceDb, normalized.user, now, scope);
      const catalogChanges = Number(membershipSync.catalogChanges || 0) + Number(profileSync.profilesChanged || 0);
      if (catalogChanges > 0) {
        targetDb.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('download_manager_imported_at', ?)").run(now);
      }
      if (sourceMaxDownloadedAt && sourceMaxDownloadedAt !== previousWatermark) {
        targetDb.prepare(`INSERT OR REPLACE INTO short_video_meta (key, value) VALUES (?, ?)`).run(watermarkKey, sourceMaxDownloadedAt);
      }
      if (shouldBackfillStats && sourceMaxDownloadedAt) {
        targetDb.prepare(`INSERT OR REPLACE INTO short_video_meta (key, value) VALUES (?, ?)`).run(statsBackfillWatermarkKey, sourceMaxDownloadedAt);
      }
      if (sourceMaxStatsSeenAt) targetDb.prepare(`INSERT OR REPLACE INTO short_video_meta (key, value) VALUES (?, ?)`).run(statsSeenWatermarkKey, sourceMaxStatsSeenAt);
      if (!scope) targetDb.prepare(`INSERT OR REPLACE INTO short_video_meta (key, value) VALUES (?, ?)`).run(
        galleryImportVersionKey,
        DOWNLOAD_MANAGER_GALLERY_IMPORT_VERSION
      );
      return {
        ok: true,
        sourceDbPath,
        batchId: "",
        incremental,
        sourceWatermark: sourceMaxDownloadedAt,
        scanned: 0,
        incrementalRows,
        statsRefreshRows,
        statsSourceWatermark: sourceMaxStatsSeenAt,
        backfillAttempted: shouldBackfillStats,
        backfillCandidates,
        backfillRows,
        ...membershipSync,
        ...profileSync,
        profilesSynced: profileSync.profilesSeen,
        catalogChanges,
        catalogChanged: catalogChanges > 0,
        galleryBackfill: needsGalleryBackfill,
        imported: 0,
        updated: 0,
        skipped: 0,
        skippedNotDownloaded: 0,
        skippedNoPlayableVideo: 0,
        skippedDuplicate: 0,
        totalImportedThisBatch: 0,
        importedAt: now,
        summary: includeSummary ? cachedSummary() : null
      };
    }

    const importSourceRow = (row) => {
      if (row.status !== "downloaded") {
        skipped += 1;
        skippedNotDownloaded += 1;
        return;
      }
      const item = downloadManagerRowToItem(row);
      if (!item) {
        skipped += 1;
        skippedNoPlayableVideo += 1;
        return;
      }
      applyCanonicalShortVideoIdentity(targetDb, resolveExistingCanonical, item);
      if (seenIds.has(item.id)) {
        skipped += 1;
        skippedDuplicate += 1;
        return;
      }
      seenIds.add(item.id);
      if (scope) {
        // Importing a work can overwrite its normalized author with an older
        // per-link profile. Reapply the best current profile for these authors,
        // just as the full import does, without reading every other profile.
        for (const secUid of new Set([item.author.secUid, row.profile_sec_uid].filter(Boolean))) {
          for (const db of [sourceDb, targetDb]) db.prepare("INSERT OR IGNORE INTO temp.short_video_sync_author(id) VALUES(?)").run(secUid);
        }
      }
      deleteJobs.assertPathWritesAllowed(targetDb, shortVideoItemPaths(item), { videoId: item.id });
      const existed = targetDb.prepare("SELECT 1 FROM short_videos WHERE id = ? LIMIT 1").get(item.id);
      upsert.run(...videoRowValues(item, now));
      upsertNormalizedItem(
        normalized,
        item,
        now,
        item.origin === "douyin_download_manager_like" ? { actionSource: "download_manager" } : {}
      );
      targetDb.prepare(`
        INSERT OR REPLACE INTO short_video_import_items (
          batch_id, video_id, source_path, data_path, imported_at
        )
        VALUES (?, ?, ?, ?, ?)
      `).run(batchId, item.id, item.sourcePath || "", item.dataPath || "", now);
      for (const id of pruneSourcePathDuplicates(targetDb, item)) coverReconcileIds.add(id);
      importedIds.add(item.id);
      coverReconcileIds.add(item.id);
      if (existed) updated += 1;
      else imported += 1;
    };

    targetDb.exec(scope ? "SAVEPOINT manager_import_rows" : "BEGIN IMMEDIATE");
    try {
      targetDb.prepare(`
        INSERT INTO short_video_import_batches (
          id, source_root, imported_count, started_at, finished_at, scanner_version
        )
        VALUES (?, ?, 0, ?, '', 'download-manager-v1')
      `).run(batchId, sourceDbPath, now);

      for (const row of sourceRows) importSourceRow(row);
      for (const awemeId of galleryBackfillIds) {
        const row = galleryBackfillRow?.get(awemeId);
        if (!row) continue;
        galleryBackfillRows += 1;
        importSourceRow(row);
      }

      targetDb.prepare("UPDATE short_video_import_batches SET imported_count = ?, finished_at = ? WHERE id = ?")
        .run(importedIds.size, new Date().toISOString(), batchId);
      targetDb.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('download_manager_imported_at', ?)").run(now);
      targetDb.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('download_manager_db_path', ?)").run(sourceDbPath);
      if (sourceMaxDownloadedAt) {
        targetDb.prepare(`INSERT OR REPLACE INTO short_video_meta (key, value) VALUES (?, ?)`).run(watermarkKey, sourceMaxDownloadedAt);
        if (shouldBackfillStats) {
          targetDb.prepare(`INSERT OR REPLACE INTO short_video_meta (key, value) VALUES (?, ?)`).run(statsBackfillWatermarkKey, sourceMaxDownloadedAt);
        }
      }
      if (sourceMaxStatsSeenAt) targetDb.prepare(`INSERT OR REPLACE INTO short_video_meta (key, value) VALUES (?, ?)`).run(statsSeenWatermarkKey, sourceMaxStatsSeenAt);
      if (!scope) targetDb.prepare(`INSERT OR REPLACE INTO short_video_meta (key, value) VALUES (?, ?)`).run(
        galleryImportVersionKey,
        DOWNLOAD_MANAGER_GALLERY_IMPORT_VERSION
      );
      if (scope) {
        for (const id of importedIds) refreshShortVideoRelationshipFlags(targetDb, id);
      } else refreshShortVideoRelationshipFlags(targetDb);
      targetDb.exec(scope ? "RELEASE manager_import_rows" : "COMMIT");
    } catch (error) {
      try {
        targetDb.exec(scope ? "ROLLBACK TO manager_import_rows; RELEASE manager_import_rows" : "ROLLBACK");
      } catch {}
      throw error;
    }
    if (!scope) coverStorage.reconcile(targetDb);
    profileSync = syncDownloadManagerProfiles(targetDb, sourceDb, normalized.user, now, scope);
    const catalogChanges = imported + updated + Number(membershipSync.catalogChanges || 0) + Number(profileSync.profilesChanged || 0);

    return {
      ok: true,
      sourceDbPath,
      batchId,
      ...(scope ? { coverReconcileIds: [...coverReconcileIds] } : {}),
      incremental,
      sourceWatermark: sourceMaxDownloadedAt,
      scanned: sourceRows.length + galleryBackfillRows,
      incrementalRows,
      statsRefreshRows,
      statsSourceWatermark: sourceMaxStatsSeenAt,
      backfillAttempted: shouldBackfillStats,
      backfillCandidates,
      backfillRows,
      ...membershipSync,
      ...profileSync,
      profilesSynced: profileSync.profilesSeen,
      catalogChanges,
      catalogChanged: catalogChanges > 0,
      galleryBackfill: needsGalleryBackfill,
      galleryBackfillRows,
      imported,
      updated,
      skipped,
      skippedNotDownloaded,
      skippedNoPlayableVideo,
      skippedDuplicate,
      totalImportedThisBatch: importedIds.size,
      importedAt: now,
      summary: includeSummary ? summary() : null
    };
  }

  function databaseOrOpen() {
    return database();
  }

  function deleteJobStatus(options = {}) {
    return deleteJobs ? deleteJobs.status(databaseOrOpen(), options) : { ok: true, active: 0, jobs: [] };
  }

  async function recoverDeleteJobs(options = {}) {
    return deleteJobs ? deleteJobs.recoverPending({ db: databaseOrOpen(), jobId: options.jobId || "" }) : deleteJobStatus();
  }

  return {
    adjacentVideo,
    addCollectionVideo: collections.addCollectionVideo,
    backfillMissingCovers,
    backfillMissingCoversAsync,
    beginClose,
    authorCleanupPreview: authorCleanup.preview,
    authorDeletePreview: authorDelete.preview,
    cleanupAuthorUnliked: authorCleanup.execute,
    deleteAuthorAllWorks: authorDelete.execute,
    deleteAuthorRecord,
    catalogStamp,
    close,
    collectionVideoDetail: collections.collectionVideoDetail,
    createCollection: collections.createCollection,
    coverBackfillStatus,
    coverDbPath,
    coverFile,
    coverFileAsync,
    coverStorageStatus,
    dbPath,
    deleteVideo,
    deleteCollection: collections.deleteCollection,
    deleteJobStatus,
    deleteVideoGroup,
    deleteVideos,
    facets,
    galleryFile,
    galleryFileAsync,
    importDownloadManagerDb,
    importRemoteComments,
    invalidateLikeDistributionCache,
    listAuthors,
    listCollections: collections.listCollections,
    listCollectionVideos: collections.listCollectionVideos,
    readCollectionCreationReceipt: collections.readCollectionCreationReceipt,
    likeDistribution,
    listVideos,
    localComments,
    migrateLegacyCoverFiles,
    createLocalComment,
    deleteLocalComment,
    musicFile,
    queueQualityUpgrades,
    prepareSchema: () => Boolean(databaseOrOpen()),
    relatedVideos,
    recoverDeleteJobs,
    removeCollectionVideo: collections.removeCollectionVideo,
    renameCollection: collections.renameCollection,
    recordWatch,
    resolveAuthorMention,
    roots,
    scan,
    searchSuggestions,
    setAuthorFollow,
    setAuthorFollowByUser,
    setUserAction,
    reportSmoothPlaybackIssue,
    smoothPlaybackCandidateCount,
    smoothPlaybackCandidates,
    summary: cachedSummary,
    warm,
    videoDetail,
    videoFile,
    watchReceipt,
    updateActualVideoPlaybackMetadata
  };
}

function isCurrentShortVideoSchema(db) {
  try {
    const row = db.prepare("SELECT value FROM short_video_meta WHERE key = 'schema_version'").get();
    return String(row?.value || "") === SHORT_VIDEO_SCHEMA_VERSION;
  } catch {
    return false;
  }
}
function migrateNativeUserActionOwnershipV13(db) {
  db.prepare(`
    UPDATE short_video_user_actions SET baseline_active = 1,
      source = CASE WHEN active = 0 THEN 'local_web' ELSE source END
    WHERE local_user_id = ? AND action_type = 'like' AND source IN ('imported', 'download_manager')
  `).run(LOCAL_SHORT_VIDEO_USER_ID);
}
function ensureSchema(db, coverCacheDir = "") {
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS short_video_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS short_videos (
      id TEXT PRIMARY KEY,
      aweme_id TEXT,
      owner_user_id TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL DEFAULT 'douyin_like_import',
      status TEXT NOT NULL DEFAULT 'normal',
      visibility TEXT NOT NULL DEFAULT 'local_only',
      media_type TEXT NOT NULL DEFAULT 'video',
      is_liked INTEGER NOT NULL DEFAULT 0,
      author_following INTEGER NOT NULL DEFAULT 0,
      liked_sort_at TEXT NOT NULL DEFAULT '',
      liked_sort_time REAL,
      author_sec_uid TEXT NOT NULL DEFAULT '',
      author_uid TEXT NOT NULL DEFAULT '',
      author_name TEXT NOT NULL DEFAULT '',
      author_avatar_url TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      tags_text TEXT NOT NULL DEFAULT '',
      create_time INTEGER,
      published_at TEXT NOT NULL DEFAULT '',
      liked_at TEXT NOT NULL DEFAULT '',
      duration_ms INTEGER,
      width INTEGER,
      height INTEGER,
      actual_width INTEGER NOT NULL DEFAULT 0,
      actual_height INTEGER NOT NULL DEFAULT 0,
      actual_bit_rate INTEGER NOT NULL DEFAULT 0,
      actual_codec TEXT NOT NULL DEFAULT '',
      actual_frame_rate REAL NOT NULL DEFAULT 0,
      actual_pixels INTEGER NOT NULL DEFAULT 0,
      actual_long_edge INTEGER NOT NULL DEFAULT 0,
      actual_probed_at TEXT NOT NULL DEFAULT '',
      actual_probe_error TEXT NOT NULL DEFAULT '',
      digg_count INTEGER,
      comment_count INTEGER,
      collect_count INTEGER,
      share_count INTEGER,
      play_count INTEGER,
      share_url TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      source_path TEXT NOT NULL,
      cover_path TEXT NOT NULL DEFAULT '',
      cover_source TEXT NOT NULL DEFAULT '',
      music_path TEXT NOT NULL DEFAULT '',
      data_path TEXT NOT NULL DEFAULT '',
      relative_path TEXT NOT NULL DEFAULT '',
      file_name TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      mtime_ms INTEGER NOT NULL DEFAULT 0,
      imported_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_short_videos_author ON short_videos(author_sec_uid);
    CREATE INDEX IF NOT EXISTS idx_short_videos_author_published
      ON short_videos(author_sec_uid, visibility, published_at, liked_at, id);
    CREATE INDEX IF NOT EXISTS idx_short_videos_liked ON short_videos(liked_at);
    CREATE INDEX IF NOT EXISTS idx_short_videos_published ON short_videos(published_at); CREATE INDEX IF NOT EXISTS idx_short_videos_size ON short_videos(visibility, size_bytes DESC, liked_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_short_videos_digg ON short_videos(digg_count);
    CREATE INDEX IF NOT EXISTS idx_short_videos_aweme ON short_videos(aweme_id);
    CREATE INDEX IF NOT EXISTS idx_short_videos_source_path ON short_videos(source_path);
    CREATE INDEX IF NOT EXISTS idx_short_videos_mobile_liked_published
      ON short_videos(published_at DESC, liked_at DESC, id DESC)
      WHERE visibility = 'local_only'
        AND origin IN ('douyin_like_import', 'douyin_download_manager_like');
    CREATE TABLE IF NOT EXISTS short_video_users (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL DEFAULT 'douyin',
      sec_uid TEXT NOT NULL DEFAULT '',
      uid TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '未知作者',
      avatar_url TEXT NOT NULL DEFAULT '',
      profile_url TEXT NOT NULL DEFAULT '',
      unique_id TEXT NOT NULL DEFAULT '',
      short_id TEXT NOT NULL DEFAULT '',
      signature TEXT NOT NULL DEFAULT '',
      ip_location TEXT NOT NULL DEFAULT '',
      follower_count INTEGER,
      following_count INTEGER,
      total_favorited INTEGER,
      nickname_history_json TEXT NOT NULL DEFAULT '[]',
      total_favorited_history_json TEXT NOT NULL DEFAULT '[]',
      aweme_count INTEGER,
      favoriting_count INTEGER,
      gender INTEGER,
      age INTEGER,
      verification TEXT NOT NULL DEFAULT '',
      profile_collected_at TEXT NOT NULL DEFAULT '',
      account_status TEXT NOT NULL DEFAULT 'active',
      account_status_reason TEXT NOT NULL DEFAULT '',
      account_status_detected_at TEXT NOT NULL DEFAULT '',
      raw_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_short_video_users_platform_sec_uid
      ON short_video_users(platform, sec_uid)
      WHERE sec_uid <> '';
    CREATE INDEX IF NOT EXISTS idx_short_video_users_nickname ON short_video_users(nickname);
    CREATE TABLE IF NOT EXISTS short_video_assets (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL,
      asset_type TEXT NOT NULL,
      local_path TEXT NOT NULL DEFAULT '',
      remote_url TEXT NOT NULL DEFAULT '',
      file_name TEXT NOT NULL DEFAULT '',
      file_hash TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      mime_type TEXT NOT NULL DEFAULT '',
      codec TEXT NOT NULL DEFAULT '',
      mtime_ms INTEGER NOT NULL DEFAULT 0,
      imported_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      UNIQUE(video_id, asset_type)
    );
    CREATE INDEX IF NOT EXISTS idx_short_video_assets_video ON short_video_assets(video_id);
    CREATE INDEX IF NOT EXISTS idx_short_video_assets_type ON short_video_assets(asset_type);
    CREATE TABLE IF NOT EXISTS short_video_stats (
      video_id TEXT PRIMARY KEY,
      digg_count INTEGER NOT NULL DEFAULT 0,
      comment_count INTEGER NOT NULL DEFAULT 0,
      collect_count INTEGER NOT NULL DEFAULT 0,
      share_count INTEGER NOT NULL DEFAULT 0,
      play_count INTEGER NOT NULL DEFAULT 0,
      snapshot_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS short_video_user_actions (
      local_user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT '',
      baseline_active INTEGER NOT NULL DEFAULT 0,
      acted_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(local_user_id, video_id, action_type)
    );
    CREATE INDEX IF NOT EXISTS idx_short_video_actions_video ON short_video_user_actions(video_id, action_type, active);
    CREATE INDEX IF NOT EXISTS idx_short_video_actions_user ON short_video_user_actions(local_user_id, action_type, active, acted_at);
    CREATE TABLE IF NOT EXISTS short_video_source_memberships (
      aweme_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_profile_id TEXT NOT NULL DEFAULT '',
      first_seen_at TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT NOT NULL DEFAULT '',
      is_missing_from_profile INTEGER NOT NULL DEFAULT 0,
      missing_from_profile_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(aweme_id, source_type, source_profile_id)
    );
    CREATE INDEX IF NOT EXISTS idx_short_video_source_memberships_type
      ON short_video_source_memberships(source_type, aweme_id);
    CREATE TABLE IF NOT EXISTS short_video_collections (
      id TEXT PRIMARY KEY,
      local_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      UNIQUE(local_user_id, normalized_name)
    );
    CREATE TABLE IF NOT EXISTS short_video_collection_items (
      collection_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      added_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(collection_id, video_id),
      FOREIGN KEY(collection_id) REFERENCES short_video_collections(id) ON UPDATE CASCADE ON DELETE CASCADE,
      FOREIGN KEY(video_id) REFERENCES short_videos(id) ON UPDATE CASCADE ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_short_video_collection_items_video ON short_video_collection_items(video_id);
    CREATE TABLE IF NOT EXISTS short_video_follows (
      local_user_id TEXT NOT NULL,
      target_user_id TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      followed_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(local_user_id, target_user_id)
    );
    CREATE TABLE IF NOT EXISTS short_video_watch_history (
      local_user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      progress_ms INTEGER NOT NULL DEFAULT 0,
      completed_count INTEGER NOT NULL DEFAULT 0,
      last_watched_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(local_user_id, video_id)
    );
    CREATE INDEX IF NOT EXISTS idx_short_video_watch_history_recent ON short_video_watch_history(local_user_id, last_watched_at);
    CREATE TABLE IF NOT EXISTS short_video_local_comments (
      id TEXT PRIMARY KEY,
      local_user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_short_video_local_comments_video
      ON short_video_local_comments(local_user_id, video_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS short_video_remote_comments (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL,
      parent_id TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL DEFAULT '',
      user_name TEXT NOT NULL DEFAULT '',
      user_avatar_url TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      digg_count INTEGER NOT NULL DEFAULT 0,
      reply_count INTEGER NOT NULL DEFAULT 0,
      ip_label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      raw_json TEXT NOT NULL DEFAULT '{}',
      synced_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_short_video_remote_comments_video
      ON short_video_remote_comments(video_id, digg_count DESC, created_at DESC);
    CREATE TABLE IF NOT EXISTS short_video_import_batches (
      id TEXT PRIMARY KEY,
      source_root TEXT NOT NULL DEFAULT '',
      imported_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL DEFAULT '',
      finished_at TEXT NOT NULL DEFAULT '',
      scanner_version TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS short_video_import_items (
      batch_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      source_path TEXT NOT NULL DEFAULT '',
      data_path TEXT NOT NULL DEFAULT '',
      imported_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(batch_id, video_id)
    );
  `);
  ensureShortVideoCollectionSchema(db);
  ensureShortVideoColumns(db);
  ensureShortVideoSearchIndex(db);
  recreateShortVideoCatalogView(db);
  migrateNormalizedShortVideoData(db, coverCacheDir);
}

function migrateNormalizedShortVideoData(db, coverCacheDir = "") {
  if (metaValue(db, "normalized_schema_version") === NORMALIZED_SCHEMA_VERSION) return;
  const rows = db.prepare("SELECT * FROM short_videos").all();
  const now = new Date().toISOString();
  const normalized = normalizedUpsertStatements(db, coverCacheDir);
  db.exec("BEGIN");
  try {
    for (const row of rows) {
      upsertNormalizedItem(normalized, legacyRowToItem(row), row.updated_at || now);
    }
    db.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('normalized_schema_version', ?)").run(NORMALIZED_SCHEMA_VERSION);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  }
}

function cleanupSupersededFfmpegCovers(db, coverCacheDir = "") {
  try {
    const rows = db.prepare(`
      SELECT f.video_id, f.local_path, n.local_path AS native_path
      FROM short_video_assets f
      JOIN short_video_assets n
        ON n.video_id = f.video_id
       AND n.asset_type = 'native_cover'
       AND COALESCE(TRIM(n.local_path), '') <> ''
      WHERE f.asset_type = 'ffmpeg_cover'
    `).all();
    if (!rows.length) return;

    db.exec("BEGIN");
    try {
      for (const row of rows) {
        db.prepare(`
          UPDATE short_videos
          SET cover_path = ?,
              cover_source = 'native',
              updated_at = ?
          WHERE id = ?
            AND (
              cover_source = 'ffmpeg'
              OR COALESCE(TRIM(cover_path), '') = ''
              OR cover_path = ?
            )
        `).run(row.native_path || "", new Date().toISOString(), row.video_id, row.local_path || "");
        db.prepare("DELETE FROM short_video_assets WHERE video_id = ? AND asset_type = 'ffmpeg_cover'").run(row.video_id);
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }

    // The path reference can be shared by another catalog owner, and this
    // startup lane has no crash-safe file-delete journal. Retain the legacy
    // file after removing the superseded DB owner; the dedicated cover store
    // migration/maintenance lane may reclaim proven orphans offline.
    const finishedAt = new Date().toISOString();
    db.prepare("DELETE FROM short_video_meta WHERE key = 'cover_cleanup_at'").run();
    db.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('cover_reference_cleanup_at', ?)").run(finishedAt);
    db.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('cover_physical_cleanup_mode', 'retained_unjournaled')").run();
  } catch (error) {
    console.warn("[short-video-cover-cleanup]", error.message || error);
  }
}

function shortVideoUpsertStatement(db) {
  return db.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, author_sec_uid, author_uid, author_name, author_avatar_url,
      title, description, tags_json, tags_text, create_time, published_at, liked_at, media_type,
      duration_ms, width, height, actual_width, actual_height, actual_bit_rate,
      actual_codec, actual_frame_rate, actual_pixels, actual_long_edge, actual_probed_at,
      actual_probe_error, digg_count, comment_count, collect_count,
      share_count, play_count, share_url, metadata_json, source_path, cover_path, cover_source, music_path,
      data_path, relative_path, file_name, size_bytes, mtime_ms, imported_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      aweme_id = excluded.aweme_id,
      author_sec_uid = excluded.author_sec_uid,
      author_uid = excluded.author_uid,
      author_name = excluded.author_name,
      author_avatar_url = excluded.author_avatar_url,
      title = excluded.title,
      description = excluded.description,
      tags_json = excluded.tags_json,
      tags_text = excluded.tags_text,
      create_time = excluded.create_time,
      published_at = excluded.published_at,
      liked_at = excluded.liked_at,
      media_type = excluded.media_type,
      duration_ms = excluded.duration_ms,
      width = excluded.width,
      height = excluded.height,
      actual_width = CASE WHEN excluded.actual_width > 0 THEN excluded.actual_width ELSE short_videos.actual_width END,
      actual_height = CASE WHEN excluded.actual_height > 0 THEN excluded.actual_height ELSE short_videos.actual_height END,
      actual_bit_rate = CASE WHEN excluded.actual_bit_rate > 0 THEN excluded.actual_bit_rate ELSE short_videos.actual_bit_rate END,
      actual_codec = COALESCE(NULLIF(excluded.actual_codec, ''), short_videos.actual_codec),
      actual_frame_rate = CASE WHEN excluded.actual_frame_rate > 0 THEN excluded.actual_frame_rate ELSE short_videos.actual_frame_rate END,
      actual_pixels = CASE WHEN excluded.actual_pixels > 0 THEN excluded.actual_pixels ELSE short_videos.actual_pixels END,
      actual_long_edge = CASE WHEN excluded.actual_long_edge > 0 THEN excluded.actual_long_edge ELSE short_videos.actual_long_edge END,
      actual_probed_at = COALESCE(NULLIF(excluded.actual_probed_at, ''), short_videos.actual_probed_at),
      actual_probe_error = CASE
        WHEN NULLIF(excluded.actual_probed_at, '') IS NOT NULL THEN excluded.actual_probe_error
        ELSE short_videos.actual_probe_error
      END,
      digg_count = MAX(COALESCE(short_videos.digg_count, 0), COALESCE(excluded.digg_count, 0)),
      comment_count = MAX(COALESCE(short_videos.comment_count, 0), COALESCE(excluded.comment_count, 0)),
      collect_count = MAX(COALESCE(short_videos.collect_count, 0), COALESCE(excluded.collect_count, 0)),
      share_count = MAX(COALESCE(short_videos.share_count, 0), COALESCE(excluded.share_count, 0)),
      play_count = MAX(COALESCE(short_videos.play_count, 0), COALESCE(excluded.play_count, 0)),
      share_url = excluded.share_url,
      metadata_json = excluded.metadata_json,
      source_path = excluded.source_path,
      cover_path = CASE
        WHEN excluded.cover_source = 'native' AND NULLIF(excluded.cover_path, '') IS NOT NULL THEN excluded.cover_path
        WHEN short_videos.cover_source = 'native' AND NULLIF(short_videos.cover_path, '') IS NOT NULL THEN short_videos.cover_path
        WHEN NULLIF(excluded.cover_path, '') IS NOT NULL THEN excluded.cover_path
        ELSE short_videos.cover_path
      END,
      cover_source = CASE
        WHEN excluded.cover_source = 'native' AND NULLIF(excluded.cover_path, '') IS NOT NULL THEN 'native'
        WHEN short_videos.cover_source = 'native' AND NULLIF(short_videos.cover_path, '') IS NOT NULL THEN 'native'
        WHEN NULLIF(excluded.cover_source, '') IS NOT NULL THEN excluded.cover_source
        ELSE short_videos.cover_source
      END,
      music_path = excluded.music_path,
      data_path = excluded.data_path,
      relative_path = excluded.relative_path,
      file_name = excluded.file_name,
      size_bytes = excluded.size_bytes,
      mtime_ms = excluded.mtime_ms,
      updated_at = excluded.updated_at
  `);
}

function canonicalShortVideoBySourcePathStatement(db) {
  return db.prepare(`
    SELECT id, aweme_id, metadata_json
    FROM short_videos
    WHERE source_path = ?
      AND COALESCE(TRIM(source_path), '') <> ''
    ORDER BY
      CASE WHEN COALESCE(aweme_id, '') GLOB '[0-9]*' THEN LENGTH(aweme_id) ELSE 0 END DESC,
      CASE WHEN COALESCE(metadata_json, '{}') <> '{}' THEN 1 ELSE 0 END DESC,
      updated_at DESC,
      id DESC
    LIMIT 1
  `);
}

function applyCanonicalShortVideoIdentity(db, statement, item) {
  if (!item?.sourcePath) return;
  const existing = statement.get(item.sourcePath);
  if (!existing) return;
  const existingAwemeId = String(existing.aweme_id || existing.id || "").trim();
  const incomingAwemeId = String(item.awemeId || item.id || "").trim();
  if (!shouldPreferCanonicalAwemeId(existingAwemeId, incomingAwemeId)) return;
  item.id = existingAwemeId;
  item.awemeId = existingAwemeId;
  item.shareUrl = normalizedDouyinShareUrl(item.shareUrl, existingAwemeId);
  const metadata = parseJsonObject(item.metadataJson);
  if (metadata && Object.keys(metadata).length) {
    metadata.aweme_id = existingAwemeId;
    item.metadataJson = JSON.stringify(metadata);
  }
}

function shouldPreferCanonicalAwemeId(existingAwemeId, incomingAwemeId) {
  const existing = String(existingAwemeId || "").trim();
  const incoming = String(incomingAwemeId || "").trim();
  if (!/^\d{8,}$/.test(existing)) return false;
  if (!incoming) return true;
  if (!/^\d{8,}$/.test(incoming)) return true;
  if (existing === incoming) return false;
  if ((existing.startsWith(incoming) || incoming.startsWith(existing)) && existing.length > incoming.length) return true;
  return existing.length >= 18 && incoming.length < 18;
}

function pruneSourcePathDuplicates(db, item) {
  if (!item?.sourcePath || !item?.id) return [];
  const rows = db.prepare(`
    SELECT id, aweme_id, metadata_json
    FROM short_videos
    WHERE source_path = ?
      AND id <> ?
  `).all(item.sourcePath, item.id);
  const mergedIds = [];
  for (const row of rows) {
    if (isSafeSourcePathDuplicate(row, item)) {
      mergeDuplicateShortVideoRow(db, row.id, item.id);
      mergedIds.push(row.id);
    }
  }
  return mergedIds;
}

function isSafeSourcePathDuplicate(row, item) {
  const oldId = String(row?.aweme_id || row?.id || "").trim();
  const newId = String(item?.awemeId || item?.id || "").trim();
  if (!oldId || !newId) return true;
  if (!/^\d{8,}$/.test(oldId) || !/^\d{8,}$/.test(newId)) return true;
  return oldId === newId || oldId.startsWith(newId) || newId.startsWith(oldId);
}

function mergeDuplicateShortVideoRow(db, duplicateId, keepId) {
  if (!duplicateId || !keepId || duplicateId === keepId) return;
  const duplicate = db.prepare("SELECT * FROM short_videos WHERE id = ?").get(duplicateId);
  const keep = db.prepare("SELECT * FROM short_videos WHERE id = ?").get(keepId);
  if (!duplicate || !keep) return;

  const now = new Date().toISOString();
  const mergedOrigin = mergeShortVideoOrigin(keep.origin, duplicate.origin);
  db.prepare(`
    UPDATE short_videos
    SET author_sec_uid = COALESCE(NULLIF(author_sec_uid, ''), ?),
        author_uid = COALESCE(NULLIF(author_uid, ''), ?),
        author_name = COALESCE(NULLIF(author_name, ''), ?),
        author_avatar_url = COALESCE(NULLIF(author_avatar_url, ''), ?),
        title = COALESCE(NULLIF(title, ''), ?),
        description = COALESCE(NULLIF(description, ''), ?),
        tags_json = CASE
          WHEN COALESCE(tags_json, '[]') IN ('', '[]') AND COALESCE(?, '[]') NOT IN ('', '[]') THEN ?
          ELSE tags_json
        END,
        tags_text = COALESCE(NULLIF(tags_text, ''), ?),
        create_time = COALESCE(create_time, ?),
        published_at = COALESCE(NULLIF(published_at, ''), ?),
        liked_at = CASE
          WHEN COALESCE(liked_at, '') = '' THEN ?
          WHEN COALESCE(?, '') <> '' AND ? > liked_at THEN ?
          ELSE liked_at
        END,
        duration_ms = COALESCE(duration_ms, ?),
        width = COALESCE(width, ?),
        height = COALESCE(height, ?),
        digg_count = MAX(COALESCE(digg_count, 0), ?),
        comment_count = MAX(COALESCE(comment_count, 0), ?),
        collect_count = MAX(COALESCE(collect_count, 0), ?),
        share_count = MAX(COALESCE(share_count, 0), ?),
        play_count = MAX(COALESCE(play_count, 0), ?),
        share_url = COALESCE(NULLIF(share_url, ''), ?),
        metadata_json = CASE
          WHEN COALESCE(metadata_json, '{}') IN ('', '{}') AND COALESCE(?, '{}') NOT IN ('', '{}') THEN ?
          ELSE metadata_json
        END,
        cover_path = CASE
          WHEN COALESCE(NULLIF(cover_path, ''), '') = '' AND COALESCE(?, '') <> '' THEN ?
          WHEN cover_source <> 'native' AND ? = 'native' AND COALESCE(?, '') <> '' THEN ?
          ELSE cover_path
        END,
        cover_source = CASE
          WHEN COALESCE(NULLIF(cover_source, ''), '') = '' AND COALESCE(?, '') <> '' THEN ?
          WHEN cover_source <> 'native' AND ? = 'native' THEN 'native'
          ELSE cover_source
        END,
        music_path = COALESCE(NULLIF(music_path, ''), ?),
        data_path = COALESCE(NULLIF(data_path, ''), ?),
        relative_path = COALESCE(NULLIF(relative_path, ''), ?),
        file_name = COALESCE(NULLIF(file_name, ''), ?),
        size_bytes = MAX(COALESCE(size_bytes, 0), ?),
        mtime_ms = MAX(COALESCE(mtime_ms, 0), ?),
        owner_user_id = COALESCE(NULLIF(owner_user_id, ''), ?),
        origin = ?,
        status = CASE WHEN COALESCE(status, '') = '' THEN ? ELSE status END,
        visibility = CASE WHEN COALESCE(visibility, '') = '' THEN ? ELSE visibility END,
        updated_at = ?
    WHERE id = ?
  `).run(
    duplicate.author_sec_uid || "",
    duplicate.author_uid || "",
    duplicate.author_name || "",
    duplicate.author_avatar_url || "",
    duplicate.title || "",
    duplicate.description || "",
    duplicate.tags_json || "[]",
    duplicate.tags_json || "[]",
    duplicate.tags_text || "",
    duplicate.create_time ?? null,
    duplicate.published_at || "",
    duplicate.liked_at || "",
    duplicate.liked_at || "",
    duplicate.liked_at || "",
    duplicate.liked_at || "",
    duplicate.duration_ms ?? null,
    duplicate.width ?? null,
    duplicate.height ?? null,
    Number(duplicate.digg_count || 0),
    Number(duplicate.comment_count || 0),
    Number(duplicate.collect_count || 0),
    Number(duplicate.share_count || 0),
    Number(duplicate.play_count || 0),
    duplicate.share_url || "",
    duplicate.metadata_json || "{}",
    duplicate.metadata_json || "{}",
    duplicate.cover_path || "",
    duplicate.cover_path || "",
    duplicate.cover_source || "",
    duplicate.cover_path || "",
    duplicate.cover_path || "",
    duplicate.cover_source || "",
    duplicate.cover_source || "",
    duplicate.cover_source || "",
    duplicate.music_path || "",
    duplicate.data_path || "",
    duplicate.relative_path || "",
    duplicate.file_name || "",
    Number(duplicate.size_bytes || 0),
    Number(duplicate.mtime_ms || 0),
    duplicate.owner_user_id || "",
    mergedOrigin,
    duplicate.status || "normal",
    duplicate.visibility || "local_only",
    now,
    keepId
  );

  mergeDuplicateShortVideoStats(db, duplicateId, keepId, now);
  mergeDuplicateShortVideoAssets(db, duplicateId, keepId, now);
  mergeDuplicateShortVideoActions(db, duplicateId, keepId, now);
  mergeDuplicateShortVideoCollectionItems(db, duplicateId, keepId);
  mergeDuplicateShortVideoLocalComments(db, duplicateId, keepId, now);
  mergeDuplicateShortVideoRemoteComments(db, duplicateId, keepId, now);
  mergeDuplicateShortVideoWatchHistory(db, duplicateId, keepId);
  mergeDuplicateShortVideoImportItems(db, duplicateId, keepId);
  db.prepare("DELETE FROM short_videos WHERE id = ?").run(duplicateId);
}

function mergeDuplicateShortVideoStats(db, duplicateId, keepId, now) {
  const duplicate = db.prepare("SELECT * FROM short_video_stats WHERE video_id = ?").get(duplicateId);
  if (!duplicate) return;
  const keep = db.prepare("SELECT * FROM short_video_stats WHERE video_id = ?").get(keepId);
  if (!keep) {
    db.prepare("UPDATE short_video_stats SET video_id = ?, updated_at = ? WHERE video_id = ?").run(keepId, now, duplicateId);
    return;
  }
  db.prepare(`
    UPDATE short_video_stats
    SET digg_count = MAX(COALESCE(digg_count, 0), ?),
        comment_count = MAX(COALESCE(comment_count, 0), ?),
        collect_count = MAX(COALESCE(collect_count, 0), ?),
        share_count = MAX(COALESCE(share_count, 0), ?),
        play_count = MAX(COALESCE(play_count, 0), ?),
        snapshot_at = CASE WHEN COALESCE(?, '') > COALESCE(snapshot_at, '') THEN ? ELSE snapshot_at END,
        updated_at = ?
    WHERE video_id = ?
  `).run(
    Number(duplicate.digg_count || 0),
    Number(duplicate.comment_count || 0),
    Number(duplicate.collect_count || 0),
    Number(duplicate.share_count || 0),
    Number(duplicate.play_count || 0),
    duplicate.snapshot_at || "",
    duplicate.snapshot_at || "",
    now,
    keepId
  );
  db.prepare("DELETE FROM short_video_stats WHERE video_id = ?").run(duplicateId);
}

function mergeDuplicateShortVideoAssets(db, duplicateId, keepId, now) {
  const assets = db.prepare("SELECT * FROM short_video_assets WHERE video_id = ?").all(duplicateId);
  const keepByType = db.prepare("SELECT * FROM short_video_assets WHERE video_id = ? AND asset_type = ?");
  for (const asset of assets) {
    const keep = keepByType.get(keepId, asset.asset_type);
    if (!keep) {
      db.prepare(`
        UPDATE short_video_assets
        SET id = ?, video_id = ?, updated_at = ?
        WHERE id = ?
      `).run(`${keepId}:${asset.asset_type}`, keepId, now, asset.id);
      continue;
    }
    db.prepare(`
      UPDATE short_video_assets
      SET local_path = COALESCE(NULLIF(local_path, ''), ?),
          remote_url = COALESCE(NULLIF(remote_url, ''), ?),
          file_name = COALESCE(NULLIF(file_name, ''), ?),
          file_hash = COALESCE(NULLIF(file_hash, ''), ?),
          size_bytes = MAX(COALESCE(size_bytes, 0), ?),
          mime_type = COALESCE(NULLIF(mime_type, ''), ?),
          codec = COALESCE(NULLIF(codec, ''), ?),
          mtime_ms = MAX(COALESCE(mtime_ms, 0), ?),
          updated_at = ?
      WHERE video_id = ?
        AND asset_type = ?
    `).run(
      asset.local_path || "",
      asset.remote_url || "",
      asset.file_name || "",
      asset.file_hash || "",
      Number(asset.size_bytes || 0),
      asset.mime_type || "",
      asset.codec || "",
      Number(asset.mtime_ms || 0),
      now,
      keepId,
      asset.asset_type
    );
    db.prepare("DELETE FROM short_video_assets WHERE id = ?").run(asset.id);
  }
}

function mergeDuplicateShortVideoActions(db, duplicateId, keepId, now) {
  const rows = db.prepare("SELECT * FROM short_video_user_actions WHERE video_id = ?").all(duplicateId);
  const keepStatement = db.prepare(`
    SELECT * FROM short_video_user_actions
    WHERE local_user_id = ? AND video_id = ? AND action_type = ?
  `);
  for (const row of rows) {
    const keep = keepStatement.get(row.local_user_id, keepId, row.action_type);
    if (!keep) {
      db.prepare(`
        UPDATE short_video_user_actions
        SET video_id = ?, updated_at = ?
        WHERE local_user_id = ? AND video_id = ? AND action_type = ?
      `).run(keepId, now, row.local_user_id, duplicateId, row.action_type);
      continue;
    }
    const keepIsLocal = String(keep.source || "") === "local_web";
    const duplicateIsLocal = String(row.source || "") === "local_web";
    const keepTimestamp = String(keep.updated_at || keep.acted_at || "");
    const duplicateTimestamp = String(row.updated_at || row.acted_at || "");
    const duplicateWins = duplicateIsLocal && (!keepIsLocal || duplicateTimestamp > keepTimestamp);
    const active = keepIsLocal || duplicateIsLocal
      ? Number(duplicateWins ? row.active : keep.active || 0)
      : Math.max(Number(keep.active || 0), Number(row.active || 0));
    const source = keepIsLocal || duplicateIsLocal
      ? "local_web"
      : String(keep.source || row.source || "");
    const actedAt = duplicateTimestamp > keepTimestamp ? String(row.acted_at || "") : String(keep.acted_at || "");
    db.prepare(`
      UPDATE short_video_user_actions SET active = ?, source = ?,
          baseline_active = MAX(COALESCE(baseline_active, 0), ?),
          acted_at = ?,
          updated_at = ?
      WHERE local_user_id = ?
        AND video_id = ?
        AND action_type = ?
    `).run(active, source, Math.max(Number(keep.baseline_active || 0), Number(row.baseline_active || 0)), actedAt, now, row.local_user_id, keepId, row.action_type);
    db.prepare(`
      DELETE FROM short_video_user_actions
      WHERE local_user_id = ? AND video_id = ? AND action_type = ?
    `).run(row.local_user_id, duplicateId, row.action_type);
  }
}

function mergeDuplicateShortVideoCollectionItems(db, duplicateId, keepId) {
  const rows = db.prepare("SELECT * FROM short_video_collection_items WHERE video_id = ?").all(duplicateId);
  for (const row of rows) {
    db.prepare(`
      INSERT OR IGNORE INTO short_video_collection_items (collection_id, video_id, added_at)
      VALUES (?, ?, ?)
    `).run(row.collection_id, keepId, row.added_at || "");
    db.prepare("DELETE FROM short_video_collection_items WHERE collection_id = ? AND video_id = ?").run(row.collection_id, duplicateId);
  }
}

function mergeDuplicateShortVideoLocalComments(db, duplicateId, keepId, now) {
  db.prepare(`
    UPDATE short_video_local_comments
    SET video_id = ?, updated_at = COALESCE(NULLIF(updated_at, ''), ?)
    WHERE video_id = ?
  `).run(keepId, now, duplicateId);
}

function mergeDuplicateShortVideoRemoteComments(db, duplicateId, keepId, now) {
  db.prepare(`
    UPDATE short_video_remote_comments
    SET video_id = ?, synced_at = COALESCE(NULLIF(synced_at, ''), ?)
    WHERE video_id = ?
  `).run(keepId, now, duplicateId);
}

function mergeDuplicateShortVideoWatchHistory(db, duplicateId, keepId) {
  const rows = db.prepare("SELECT * FROM short_video_watch_history WHERE video_id = ?").all(duplicateId);
  const keepStatement = db.prepare("SELECT * FROM short_video_watch_history WHERE local_user_id = ? AND video_id = ?");
  for (const row of rows) {
    const keep = keepStatement.get(row.local_user_id, keepId);
    if (!keep) {
      db.prepare(`
        UPDATE short_video_watch_history
        SET video_id = ?
        WHERE local_user_id = ? AND video_id = ?
      `).run(keepId, row.local_user_id, duplicateId);
      continue;
    }
    db.prepare(`
      UPDATE short_video_watch_history
      SET progress_ms = MAX(COALESCE(progress_ms, 0), ?),
          completed_count = MAX(COALESCE(completed_count, 0), ?),
          last_watched_at = CASE WHEN COALESCE(?, '') > COALESCE(last_watched_at, '') THEN ? ELSE last_watched_at END
      WHERE local_user_id = ?
        AND video_id = ?
    `).run(Number(row.progress_ms || 0), Number(row.completed_count || 0), row.last_watched_at || "", row.last_watched_at || "", row.local_user_id, keepId);
    db.prepare("DELETE FROM short_video_watch_history WHERE local_user_id = ? AND video_id = ?").run(row.local_user_id, duplicateId);
  }
}

function mergeDuplicateShortVideoImportItems(db, duplicateId, keepId) {
  const rows = db.prepare("SELECT * FROM short_video_import_items WHERE video_id = ?").all(duplicateId);
  for (const row of rows) {
    db.prepare(`
      INSERT OR IGNORE INTO short_video_import_items (batch_id, video_id, source_path, data_path, imported_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(row.batch_id, keepId, row.source_path || "", row.data_path || "", row.imported_at || "");
    db.prepare("DELETE FROM short_video_import_items WHERE batch_id = ? AND video_id = ?").run(row.batch_id, duplicateId);
  }
}

function mergeShortVideoOrigin(keepOrigin = "", duplicateOrigin = "") {
  const keep = String(keepOrigin || "").trim();
  const duplicate = String(duplicateOrigin || "").trim();
  if (keep === "douyin_download_manager_like") return keep;
  if (duplicate === "douyin_download_manager_like") return duplicate;
  return keep || duplicate || "local_import";
}

function videoRowValues(item, now) {
  const actualVideo = item.actualVideo || {};
  return [
    item.id,
    item.awemeId,
    item.author.secUid,
    item.author.uid,
    item.author.name,
    item.author.avatarUrl,
    item.title,
    item.description,
    JSON.stringify(item.tags || []),
    (item.tags || []).join(" "),
    item.createTime,
    item.publishedAt,
    item.likedAt,
    item.mediaType === "gallery" ? "gallery" : "video",
    item.durationMs,
    item.width,
    item.height,
    Math.max(0, Number(actualVideo.width || 0)),
    Math.max(0, Number(actualVideo.height || 0)),
    Math.max(0, Number(actualVideo.bitRate || 0)),
    String(actualVideo.codec || "").trim().toLowerCase(),
    Math.max(0, Number(actualVideo.frameRate || 0)),
    Math.max(0, Number(actualVideo.pixels || 0)),
    Math.max(0, Number(actualVideo.longEdge || 0)),
    String(actualVideo.probedAt || "").trim(),
    String(actualVideo.probeError || "").trim(),
    item.diggCount,
    item.commentCount,
    item.collectCount,
    item.shareCount,
    item.playCount,
    item.shareUrl,
    item.metadataJson || "{}",
    item.sourcePath,
    item.coverPath,
    item.coverSource || (item.coverPath ? "native" : ""),
    item.musicPath,
    item.dataPath,
    item.relativePath,
    item.fileName,
    item.sizeBytes,
    item.mtimeMs,
    now,
    now
  ];
}

function shortVideoItemPaths(item = {}) {
  return [
    item.sourcePath,
    item.coverPath,
    item.musicPath,
    item.dataPath,
    ...(Array.isArray(item.galleryItems) ? item.galleryItems.map((entry) => entry?.path || "") : [])
  ].map((value) => String(value || "").trim()).filter(Boolean);
}

function normalizedUpsertStatements(db, coverCacheDir = "") {
  return {
    coverCacheDir,
    localUser: db.prepare(`
      INSERT INTO short_video_users (
        id, platform, sec_uid, uid, nickname, avatar_url, signature,
        follower_count, following_count, raw_json, created_at, updated_at
      )
      VALUES (?, 'local', '', ?, ?, '', '', NULL, NULL, '{}', ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        nickname = excluded.nickname,
        updated_at = excluded.updated_at
    `),
    user: db.prepare(`
      INSERT INTO short_video_users (
        id, platform, sec_uid, uid, nickname, avatar_url, profile_url, signature,
        follower_count, following_count, raw_json, unique_id, short_id, ip_location,
        total_favorited, aweme_count, favoriting_count, gender, age, verification,
        profile_collected_at, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        platform = COALESCE(NULLIF(excluded.platform, ''), short_video_users.platform),
        sec_uid = COALESCE(NULLIF(excluded.sec_uid, ''), short_video_users.sec_uid),
        uid = COALESCE(NULLIF(excluded.uid, ''), short_video_users.uid),
        nickname = COALESCE(NULLIF(excluded.nickname, ''), short_video_users.nickname),
        avatar_url = COALESCE(NULLIF(excluded.avatar_url, ''), short_video_users.avatar_url),
        profile_url = COALESCE(NULLIF(excluded.profile_url, ''), short_video_users.profile_url),
        signature = COALESCE(NULLIF(excluded.signature, ''), short_video_users.signature),
        follower_count = COALESCE(excluded.follower_count, short_video_users.follower_count),
        following_count = COALESCE(excluded.following_count, short_video_users.following_count),
        raw_json = CASE
          WHEN excluded.raw_json <> '{}' THEN excluded.raw_json
          ELSE short_video_users.raw_json
        END,
        unique_id = COALESCE(NULLIF(excluded.unique_id, ''), short_video_users.unique_id),
        short_id = COALESCE(NULLIF(excluded.short_id, ''), short_video_users.short_id),
        ip_location = COALESCE(NULLIF(excluded.ip_location, ''), short_video_users.ip_location),
        total_favorited = COALESCE(excluded.total_favorited, short_video_users.total_favorited),
        aweme_count = COALESCE(excluded.aweme_count, short_video_users.aweme_count),
        favoriting_count = COALESCE(excluded.favoriting_count, short_video_users.favoriting_count),
        gender = COALESCE(excluded.gender, short_video_users.gender),
        age = COALESCE(excluded.age, short_video_users.age),
        verification = COALESCE(NULLIF(excluded.verification, ''), short_video_users.verification),
        profile_collected_at = CASE
          WHEN COALESCE(excluded.profile_collected_at, '') >= COALESCE(short_video_users.profile_collected_at, '')
            THEN COALESCE(NULLIF(excluded.profile_collected_at, ''), short_video_users.profile_collected_at)
          ELSE short_video_users.profile_collected_at
        END,
        updated_at = excluded.updated_at
      WHERE
        short_video_users.platform IS NOT COALESCE(NULLIF(excluded.platform, ''), short_video_users.platform)
        OR short_video_users.sec_uid IS NOT COALESCE(NULLIF(excluded.sec_uid, ''), short_video_users.sec_uid)
        OR short_video_users.uid IS NOT COALESCE(NULLIF(excluded.uid, ''), short_video_users.uid)
        OR short_video_users.nickname IS NOT COALESCE(NULLIF(excluded.nickname, ''), short_video_users.nickname)
        OR short_video_users.avatar_url IS NOT COALESCE(NULLIF(excluded.avatar_url, ''), short_video_users.avatar_url)
        OR short_video_users.profile_url IS NOT COALESCE(NULLIF(excluded.profile_url, ''), short_video_users.profile_url)
        OR short_video_users.signature IS NOT COALESCE(NULLIF(excluded.signature, ''), short_video_users.signature)
        OR short_video_users.follower_count IS NOT COALESCE(excluded.follower_count, short_video_users.follower_count)
        OR short_video_users.following_count IS NOT COALESCE(excluded.following_count, short_video_users.following_count)
        OR short_video_users.raw_json IS NOT CASE
          WHEN excluded.raw_json <> '{}' THEN excluded.raw_json
          ELSE short_video_users.raw_json
        END
        OR short_video_users.unique_id IS NOT COALESCE(NULLIF(excluded.unique_id, ''), short_video_users.unique_id)
        OR short_video_users.short_id IS NOT COALESCE(NULLIF(excluded.short_id, ''), short_video_users.short_id)
        OR short_video_users.ip_location IS NOT COALESCE(NULLIF(excluded.ip_location, ''), short_video_users.ip_location)
        OR short_video_users.total_favorited IS NOT COALESCE(excluded.total_favorited, short_video_users.total_favorited)
        OR short_video_users.aweme_count IS NOT COALESCE(excluded.aweme_count, short_video_users.aweme_count)
        OR short_video_users.favoriting_count IS NOT COALESCE(excluded.favoriting_count, short_video_users.favoriting_count)
        OR short_video_users.gender IS NOT COALESCE(excluded.gender, short_video_users.gender)
        OR short_video_users.age IS NOT COALESCE(excluded.age, short_video_users.age)
        OR short_video_users.verification IS NOT COALESCE(NULLIF(excluded.verification, ''), short_video_users.verification)
        OR short_video_users.profile_collected_at IS NOT CASE
          WHEN COALESCE(excluded.profile_collected_at, '') >= COALESCE(short_video_users.profile_collected_at, '')
            THEN COALESCE(NULLIF(excluded.profile_collected_at, ''), short_video_users.profile_collected_at)
          ELSE short_video_users.profile_collected_at
        END
    `),
    videoCore: db.prepare(`
      UPDATE short_videos
      SET owner_user_id = ?,
          origin = CASE
            WHEN origin = 'douyin_download_manager_like'
              AND ? = 'douyin_download_manager_post'
              THEN origin
            WHEN ? = 'douyin_download_manager_like'
              THEN ?
            ELSE ?
          END,
          status = ?,
          visibility = ?,
          updated_at = ?
      WHERE id = ?
    `),
    videoFollowing: db.prepare(`
      UPDATE short_videos
      SET author_following = CASE
        WHEN EXISTS (
          SELECT 1
          FROM short_video_follows user_follow
          WHERE user_follow.local_user_id = '${LOCAL_SHORT_VIDEO_USER_ID}'
            AND user_follow.target_user_id = ?
            AND user_follow.active = 1
        ) THEN 1
        ELSE 0
      END
      WHERE id = ?
    `),
    stats: db.prepare(`
      INSERT INTO short_video_stats (
        video_id, digg_count, comment_count, collect_count, share_count,
        play_count, snapshot_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(video_id) DO UPDATE SET
        digg_count = MAX(COALESCE(short_video_stats.digg_count, 0), COALESCE(excluded.digg_count, 0)),
        comment_count = MAX(COALESCE(short_video_stats.comment_count, 0), COALESCE(excluded.comment_count, 0)),
        collect_count = MAX(COALESCE(short_video_stats.collect_count, 0), COALESCE(excluded.collect_count, 0)),
        share_count = MAX(COALESCE(short_video_stats.share_count, 0), COALESCE(excluded.share_count, 0)),
        play_count = MAX(COALESCE(short_video_stats.play_count, 0), COALESCE(excluded.play_count, 0)),
        snapshot_at = excluded.snapshot_at,
        updated_at = excluded.updated_at
    `),
    asset: db.prepare(`
      INSERT INTO short_video_assets (
        id, video_id, asset_type, local_path, remote_url, file_name, file_hash,
        size_bytes, mime_type, codec, mtime_ms, imported_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(video_id, asset_type) DO UPDATE SET
        local_path = excluded.local_path,
        remote_url = excluded.remote_url,
        file_name = excluded.file_name,
        file_hash = excluded.file_hash,
        size_bytes = excluded.size_bytes,
        mime_type = excluded.mime_type,
        codec = excluded.codec,
        mtime_ms = excluded.mtime_ms,
        updated_at = excluded.updated_at
    `),
    ffmpegCoverRows: db.prepare(`
      SELECT local_path
      FROM short_video_assets
      WHERE video_id = ?
        AND asset_type = 'ffmpeg_cover'
        AND COALESCE(TRIM(local_path), '') <> ''
    `),
    deleteFfmpegCover: db.prepare(`
      DELETE FROM short_video_assets
      WHERE video_id = ?
        AND asset_type = 'ffmpeg_cover'
    `),
    deleteVideoAsset: db.prepare(`
      DELETE FROM short_video_assets
      WHERE video_id = ?
        AND asset_type = 'video'
    `),
    deleteGalleryAssets: db.prepare(`
      DELETE FROM short_video_assets
      WHERE video_id = ?
        AND asset_type LIKE 'gallery_%:%'
    `),
    action: db.prepare(`
      INSERT INTO short_video_user_actions (local_user_id, video_id, action_type, active, source,
        baseline_active, acted_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(local_user_id, video_id, action_type) DO UPDATE SET
        active = excluded.active,
        source = excluded.source,
        baseline_active = 1,
        acted_at = excluded.acted_at,
        updated_at = excluded.updated_at
      WHERE short_video_user_actions.source <> 'local_web'
    `)
  };
}

function upsertNormalizedItem(statements, item, now, options = {}) {
  const authorId = shortVideoUserId(item.author || {});
  statements.localUser.run(LOCAL_SHORT_VIDEO_USER_ID, "self", "本地用户", now, now);
  statements.user.run(
    authorId,
    item.awemeId || item.author?.secUid ? "douyin" : "local",
    item.author?.secUid || "",
    item.author?.uid || "",
    item.author?.name || "未知作者",
    item.author?.avatarUrl || "",
    item.author?.profileUrl || douyinUserUrl(item.author?.secUid),
    item.author?.signature || "",
    optionalInteger(item.author?.followerCount),
    optionalInteger(item.author?.followingCount),
    item.author?.rawJson || "{}",
    item.author?.uniqueId || "",
    item.author?.shortId || "",
    item.author?.ipLocation || "",
    optionalInteger(item.author?.totalFavorited),
    optionalInteger(item.author?.awemeCount),
    optionalInteger(item.author?.favoritingCount),
    optionalInteger(item.author?.gender),
    optionalInteger(item.author?.age),
    item.author?.verification || "",
    item.author?.profileCollectedAt || "",
    now,
    now
  );
  const origin = shortVideoOrigin(item);
  statements.videoCore.run(authorId, origin, origin, origin, origin, "normal", "local_only", now, item.id);
  statements.videoFollowing.run(authorId, item.id);
  statements.stats.run(
    item.id,
    Number(item.diggCount || 0),
    Number(item.commentCount || 0),
    Number(item.collectCount || 0),
    Number(item.shareCount || 0),
    Number(item.playCount || 0),
    now,
    now
  );
  statements.deleteGalleryAssets.run(item.id);
  if (item.mediaType === "gallery" && Array.isArray(item.galleryItems) && item.galleryItems.length) {
    statements.deleteVideoAsset.run(item.id);
    item.galleryItems.forEach((galleryItem, index) => {
      const localPath = galleryItem?.path || "";
      const type = galleryItem?.type === "video" ? "video" : "image";
      const stat = safeStat(localPath);
      if (!stat?.isFile()) return;
      runAssetUpsert(statements.asset, {
        videoId: item.id,
        assetType: galleryAssetType(index, type),
        localPath,
        fileName: path.basename(localPath),
        sizeBytes: Number(stat.size || 0),
        mtimeMs: Math.floor(stat.mtimeMs || 0),
        mimeType: mimeTypeForPath(localPath)
      }, now);
    });
  } else {
    runAssetUpsert(statements.asset, {
      videoId: item.id,
      assetType: "video",
      localPath: item.sourcePath || "",
      fileName: item.fileName || path.basename(item.sourcePath || ""),
      sizeBytes: Number(item.sizeBytes || 0),
      mtimeMs: Number(item.mtimeMs || 0),
      mimeType: mimeTypeForPath(item.sourcePath || item.fileName || "")
    }, now);
  }
  if (item.coverPath) {
    const stat = safeStat(item.coverPath);
    const coverAssetType = item.coverSource === "ffmpeg" ? "ffmpeg_cover" : "native_cover";
    runAssetUpsert(statements.asset, {
      videoId: item.id,
      assetType: coverAssetType,
      localPath: item.coverPath,
      fileName: path.basename(item.coverPath),
      sizeBytes: stat?.size || 0,
      mtimeMs: Math.floor(stat?.mtimeMs || 0),
      mimeType: mimeTypeForPath(item.coverPath)
    }, now);
    if (coverAssetType === "native_cover") deleteSupersededFfmpegCover(statements, item.id);
  }
  if (item.musicPath) {
    const stat = safeStat(item.musicPath);
    runAssetUpsert(statements.asset, {
      videoId: item.id,
      assetType: "music",
      localPath: item.musicPath,
      fileName: path.basename(item.musicPath),
      sizeBytes: stat?.size || 0,
      mtimeMs: Math.floor(stat?.mtimeMs || 0),
      mimeType: mimeTypeForPath(item.musicPath)
    }, now);
  }
  if (options.actionSource) {
    statements.action.run(
      LOCAL_SHORT_VIDEO_USER_ID,
      item.id,
      "like",
      1,
      options.actionSource,
      item.likedAt || now,
      now
    );
  }
}

function deleteSupersededFfmpegCover(statements, videoId) {
  if (!videoId || !statements?.ffmpegCoverRows || !statements?.deleteFfmpegCover) return;
  // This runs inside the scanner/import transaction. Physical deletion here
  // would survive a later SQL rollback and could also sever another owner's
  // shared path, so only remove the normalized DB owner in this transaction.
  statements.deleteFfmpegCover.run(videoId);
}

function runAssetUpsert(statement, asset, now) {
  if (!asset?.videoId || !asset?.assetType || (!asset.localPath && !asset.remoteUrl)) return;
  const id = `${asset.videoId}:${asset.assetType}`;
  runSqliteBusyRetry(() => statement.run(
    id,
    asset.videoId,
    asset.assetType,
    asset.localPath || "",
    asset.remoteUrl || "",
    asset.fileName || path.basename(asset.localPath || ""),
    asset.fileHash || "",
    Number(asset.sizeBytes || 0),
    asset.mimeType || mimeTypeForPath(asset.localPath || asset.fileName || ""),
    asset.codec || "",
    Number(asset.mtimeMs || 0),
    now,
    now
  ));
}

function legacyRowToItem(row) {
  return {
    id: row.id,
    awemeId: row.aweme_id || "",
    author: {
      secUid: row.author_sec_uid || "",
      uid: row.author_uid || "",
      name: row.author_name || "未知作者",
      avatarUrl: row.author_avatar_url || "",
      profileUrl: row.author_profile_url || douyinUserUrl(row.author_sec_uid),
      uniqueId: row.author_unique_id || "",
      shortId: row.author_short_id || "",
      signature: row.author_signature || "",
      ipLocation: row.author_ip_location || "",
      followerCount: optionalInteger(row.author_follower_count),
      followingCount: optionalInteger(row.author_following_count),
      totalFavorited: optionalInteger(row.author_total_favorited),
      awemeCount: optionalInteger(row.author_aweme_count),
      favoritingCount: optionalInteger(row.author_favoriting_count),
      gender: optionalInteger(row.author_gender),
      age: optionalInteger(row.author_age),
      verification: row.author_verification || "",
      profileCollectedAt: row.author_profile_collected_at || ""
    },
    sourcePath: row.source_path || "",
    coverPath: row.cover_path || "",
    coverSource: row.cover_source || (String(row.cover_path || "").includes("short-video-covers") ? "ffmpeg" : (row.cover_path ? "native" : "")),
    musicPath: row.music_path || "",
    fileName: row.file_name || path.basename(row.source_path || ""),
    sizeBytes: Number(row.size_bytes || 0),
    mtimeMs: Number(row.mtime_ms || 0),
    diggCount: Number(row.digg_count || 0),
    commentCount: Number(row.comment_count || 0),
    collectCount: Number(row.collect_count || 0),
    shareCount: Number(row.share_count || 0),
    playCount: Number(row.play_count || 0),
    likedAt: row.liked_at || row.imported_at || "",
    origin: row.origin || ""
  };
}

function shortVideoUserId(author = {}) {
  if (author.secUid) return `douyin:${author.secUid}`;
  if (author.uid) return `douyin-uid:${author.uid}`;
  return `author:${hashText(author.name || "unknown").slice(0, 18)}`;
}

function shortVideoOrigin(item = {}) {
  if (item.origin) return item.origin;
  return "local_import";
}

function deleteMissingImportedVideos(db, foundIds) {
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS short_video_scan_found_ids (
      id TEXT PRIMARY KEY
    );
    DELETE FROM short_video_scan_found_ids;
  `);
  const insertFoundId = db.prepare("INSERT OR IGNORE INTO short_video_scan_found_ids (id) VALUES (?)");
  db.exec("BEGIN");
  try {
    for (const id of foundIds) insertFoundId.run(id);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  }
  const staleIds = db.prepare(`
    SELECT id
    FROM short_videos
    WHERE origin = 'douyin_like_import'
      AND NOT EXISTS (
        SELECT 1
        FROM short_video_scan_found_ids found
        WHERE found.id = short_videos.id
      )
  `).all().map((row) => row.id);
  if (!staleIds.length) return;
  for (const staleChunk of chunkArray(staleIds, 500)) {
    const placeholders = staleChunk.map(() => "?").join(",");
    db.prepare(`DELETE FROM short_videos WHERE id IN (${placeholders})`).run(...staleChunk);
    deleteNormalizedVideoRows(db, staleChunk);
  }
}

function deleteNormalizedVideoRows(db, videoIds) {
  if (!videoIds.length) return;
  const placeholders = videoIds.map(() => "?").join(",");
  for (const [table, column] of [
    ["short_video_assets", "video_id"],
    ["short_video_stats", "video_id"],
    ["short_video_user_actions", "video_id"],
    ["short_video_collection_items", "video_id"],
    ["short_video_watch_history", "video_id"],
    ["short_video_local_comments", "video_id"],
    ["short_video_remote_comments", "video_id"],
    ["short_video_import_items", "video_id"]
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE ${column} IN (${placeholders})`).run(...videoIds);
  }
}

function recommendationTagList(value) {
  const tags = parseJsonArray(value);
  const result = [];
  const seen = new Set();
  for (const item of tags) {
    const tag = String(item || "").trim().replace(/^#+/, "");
    const normalized = tag.toLocaleLowerCase();
    if (!tag || tag.length > 48 || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(tag);
  }
  return result;
}

function shortVideoRecommendationAuthorKey(row = {}) {
  const secUid = String(row.author_sec_uid || "").trim();
  if (secUid) return `uid:${secUid}`;
  const name = String(row.author_name || "").trim().toLocaleLowerCase();
  return name && name !== "未知作者" ? `name:${name}` : "";
}

function videoCatalogRowByAnyId(db, id, columns = "*", exactStatements) {
  const lookup = String(id || "").trim();
  if (!lookup) return null;
  let exactStatement = exactStatements?.get(db);
  if (!exactStatement) {
    exactStatement = db.prepare(`SELECT ${columns} FROM short_video_catalog WHERE id = ?`);
    exactStatements?.set(db, exactStatement);
  }
  const exactId = exactStatement.get(lookup);
  if (exactId) return exactId;
  const exactAwemeId = db.prepare(`SELECT ${columns} FROM short_video_catalog WHERE aweme_id = ? LIMIT 1`).get(lookup);
  if (exactAwemeId) return exactAwemeId;
  if (!/^\d{8,17}$/.test(lookup)) return null;
  const matches = db.prepare(`
    SELECT ${columns}
    FROM short_video_catalog
    WHERE id GLOB ?
       OR aweme_id GLOB ?
    ORDER BY
      CASE WHEN COALESCE(aweme_id, '') GLOB '[0-9]*' THEN LENGTH(aweme_id) ELSE 0 END DESC,
      id DESC
    LIMIT 2
  `).all(`${lookup}*`, `${lookup}*`);
  return matches.length === 1 ? matches[0] : null;
}

function normalizeAuthorSort(value) {
  const sort = String(value || "followed").trim().toLowerCase();
  return ["followed", "count", "liked"].includes(sort) ? sort : "followed";
}

function normalizeAuthorFilter(value) {
  const filter = String(value || "all").trim().toLowerCase();
  return ["unliked", "banned"].includes(filter) ? filter : "all";
}

function authorComparator(sort) {
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh-CN");
  if (sort === "liked") {
    return (a, b) => Number(b.likedCount || 0) - Number(a.likedCount || 0)
      || Number(b.count || 0) - Number(a.count || 0)
      || Number(b.followedTime || 0) - Number(a.followedTime || 0)
      || byName(a, b);
  }
  if (sort === "count") {
    return (a, b) => Number(b.count || 0) - Number(a.count || 0)
      || Number(b.likedCount || 0) - Number(a.likedCount || 0)
      || Number(b.followedTime || 0) - Number(a.followedTime || 0)
      || byName(a, b);
  }
  return (a, b) => Number(b.followedTime || 0) - Number(a.followedTime || 0)
    || Number(b.count || 0) - Number(a.count || 0)
    || byName(a, b);
}

function downloadManagerStatsBackfillIds(db, limit) {
  const safeLimit = clampInt(limit, DEFAULT_DOWNLOAD_MANAGER_STATS_BACKFILL_LIMIT, 0, 100000);
  if (!safeLimit) return [];
  return db.prepare(`
    SELECT COALESCE(NULLIF(aweme_id, ''), id) AS aweme_id
    FROM short_video_catalog
    WHERE COALESCE(NULLIF(aweme_id, ''), id) GLOB '[0-9]*'
      AND (
        COALESCE(digg_count, 0) = 0 AND
        COALESCE(comment_count, 0) = 0 AND
        COALESCE(collect_count, 0) = 0 AND
        COALESCE(share_count, 0) = 0
      )
    ORDER BY published_at DESC, liked_at DESC, id DESC
    LIMIT ?
  `).all(safeLimit)
    .map((row) => String(row.aweme_id || "").trim())
    .filter(Boolean);
}

function chunkArray(values, size) {
  const result = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function galleryAssetType(index, type = "image") {
  const normalizedType = type === "video" ? "video" : "image";
  return `gallery_${normalizedType}:${String(Math.max(0, Number(index) || 0)).padStart(4, "0")}`;
}

function* walkFiles(root) {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of safeReadDirEntries(current)) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.toLowerCase() === SHORT_VIDEO_DELETE_QUARANTINE_DIR.toLowerCase()) continue;
        stack.push(fullPath);
      } else if (entry.isFile()) {
        yield fullPath;
      }
    }
  }
}

function safeReadDirEntries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function safeStat(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function fileFromRow(row, type) {
  if (!row?.source_path) return null;
  return safeStoredFile(row.source_path, type, row.id);
}

function safeStoredFile(filePath, type, id = "") {
  const normalized = path.resolve(filePath);
  if (!fs.existsSync(normalized)) return null;
  return { id: id || hashText(normalized).slice(0, 16), path: normalized, type, ext: path.extname(normalized).toLowerCase() };
}

function normalizeRoots(values) {
  return [...new Set((Array.isArray(values) ? values : [values]).map((item) => String(item || "").trim()).filter(Boolean).map((item) => path.resolve(item)))];
}

function rootStatus(root) {
  return { path: root, exists: fs.existsSync(root) && fs.statSync(root).isDirectory() };
}

function metaValue(db, key) {
  return db.prepare("SELECT value FROM short_video_meta WHERE key = ?").get(key)?.value || "";
}

function normalizeSort(value) {
  const sort = String(value || "published").trim();
  return ["recommended", "liked", "likedAsc", "watched", "published", "publishedAsc", "likes", "likesAsc", "comments", "duration", "size"].includes(sort) ? sort : "published";
}
function runSqliteBusyRetry(fn, attempts = 8) {
  let delayMs = 100;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      if (!isSqliteBusy(error) || attempt >= attempts) throw error;
      sleepSync(delayMs);
      delayMs = Math.min(delayMs * 2, 3000);
    }
  }
  return fn();
}

function isSqliteBusy(error) {
  return Number(error?.errcode) === 5
    || Number(error?.errno) === 5
    || String(error?.code || "").toUpperCase() === "SQLITE_BUSY"
    || /database is locked|database table is locked|SQLITE_BUSY/i.test(String(error?.message || error));
}

function sleepSync(ms) {
  const buffer = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buffer), 0, 0, ms);
}

function clampInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function optionalInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : null;
}

function uniqueTextArray(values, options = {}) {
  const maxItems = clampInt(options.maxItems, 1000, 0, 10000);
  const maxLength = clampInt(options.maxLength, 1000, 1, 10000);
  const seen = new Set();
  const result = [];
  for (const item of values || []) {
    const value = String(item || "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value.length > maxLength ? value.slice(0, maxLength) : value);
    if (result.length >= maxItems) break;
  }
  return result;
}

function isPathInsideRoot(filePath, rootPath) {
  const resolvedFile = path.resolve(filePath).toLowerCase();
  const resolvedRoot = path.resolve(rootPath).toLowerCase();
  return resolvedFile === resolvedRoot || resolvedFile.startsWith(`${resolvedRoot}${path.sep.toLowerCase()}`);
}

function hashText(value) {
  return crypto.createHash("sha1").update(String(value)).digest("hex");
}

function mimeTypeForPath(filePath) {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  if ([".mp4", ".m4v"].includes(ext)) return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".webm") return "video/webm";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".mp3") return "audio/mpeg";
  if (ext === ".m4a") return "audio/mp4";
  if (ext === ".aac") return "audio/aac";
  if (ext === ".wav") return "audio/wav";
  if (ext === ".flac") return "audio/flac";
  return "";
}

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
