import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { MUSIC_LANGUAGES, buildArtistLanguageConsensus, musicLanguageForArtist, musicLanguageFromPath, normalizeMusicLanguage } from "./language.js";
import { buildMusicIdentityKnowledge, isUnknownMusicArtist, resolveMusicTrackIdentity } from "./identity.js";

import { DEFAULT_LIMIT, MAX_LIMIT, MAX_PAGE_LIMIT, MUSIC_FACET_CACHE } from "./constants.js";
import { SMART_MIXES, findSmartMix, isMetadataOnlySmartMix, smartMixCondition, smartMixRequiresState } from "./smart-mix.js";
import {
  canUseShortVocabularyCount,
  createMusicSearchMatchContext,
  findPhoneticCorrection,
  musicSearchIndexCondition,
  musicSearchIndexJoin,
  musicSearchIndexKind,
  musicSearchIndexRank,
  musicSearchIndexTerm,
  musicIndexedSearchDocumentCount,
  musicShortSearchDocumentCount,
  musicSearchValueMatch,
  phoneticEntityCondition,
  searchRankSql
} from "./search.js";
import { createM3uTrackMatcher, describeM3uInput, formatM3uPlaylist, parseM3u, playlistTrackIdsFromInput, readM3uInput, safePlaylistFileName } from "./m3u.js";
import { adjacentTracks, lyricsForTrack, publicAlbum, publicArtist, publicPlaylist, publicReportArtist, publicSmartPlaylist, publicTrack, trackRow } from "./serializers.js";
import { ARTIST_FACET_COLUMNS, prepareArtistFacet, ALBUM_FACET_COLUMNS, prepareAlbumFacet, readTitleOnlyAlbumSuggestions, readUpdatedAlbumPage, albumFacet, artistFacet, cachedMusicFacet, genreFacet, languageFacet, smartMixCount, smartMixListCounts } from "./facets.js";
import { catalogFilter } from "./query.js";
import { listLyricMatches } from "./lyrics-search.js";
import { normalizeRoots, rootStatus, safeStoredFile, safeStoredFileAsync } from "./scan.js";
import { createMusicScanService } from "./scan-service.js";
import { ensureSchema } from "./schema.js";
import { isMusicDatabaseBusyError, musicSchemaBusyError, runMusicWriteTransaction } from "./write-transaction.js";
import { acceptMusicProgress, musicProgressClock, musicProgressIdentity, musicProgressPreviousSession, reserveMusicProgressSession } from "./progress-receipts.js";
import { artistNameForSort, buildLetterCondition, clampInt, escapeLike, hashText, httpError, metaValue, normalizeAlbumSort, normalizeTrackSort, trackOrderSql } from "./helpers.js";
import { playedTrackPageIds, readSparseStatePage } from "./played-track-page.js";
import { TRACK_LIST_COLUMNS, prepareTrackList, readDenseNewestMixPage, readSparseFavoriteAlbumRows, trackPageRevision } from "./track-query.js";
import { sparseMusicReportRankings } from "./report-rankings.js";

const artistNameCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const ARTIST_BROWSER_COLUMNS = "id,name,language,album_count,track_count,duration_ms,size_bytes";
const MAX_CATALOGUE_COUNT_FILTERS = 32;
const MAX_CATALOGUE_COUNT_KEY_LENGTH = 4096;
const PLAYLIST_CREATION_KEY = /^[a-zA-Z0-9_-]{1,80}$/u;

function playlistCreationOwner(accountId) {
  return accountId ? `account:${accountId}` : "guest";
}

function validatePlaylistCreationKey(key) {
  if (typeof key !== "string" || !PLAYLIST_CREATION_KEY.test(key)) throw httpError(400, "歌单创建请求标识无效");
}

function prepareArtistBrowserRows(database, conditions, query) {
  const where = conditions.join(" AND ");
  if (query) return prepareArtistFacet(database, `SELECT ${ARTIST_BROWSER_COLUMNS} FROM music_artists WHERE ${where}`);
  try {
    return database.prepare(`SELECT ${ARTIST_BROWSER_COLUMNS} FROM music_artists WHERE ${where}`);
  } catch (error) {
    // Older tables may omit optional DTO columns. Only a native missing
    // column during preparation restores the former wide read.
    if (error?.code === "ERR_SQLITE_ERROR" && error.errcode === 1
      && /^no such column: (?:language|album_count|duration_ms|size_bytes)$/u.test(error.message)) {
      return database.prepare(`SELECT * FROM music_artists WHERE ${where}`);
    }
    throw error;
  }
}

function hasOrdinaryAlbumSearchTables(database) {
  try {
    const schema = database.prepare(`
      SELECT COUNT(*) = 4 AND COUNT(*) FILTER (WHERE schema = 'main' AND (
        (name COLLATE NOCASE = 'music_search_phonetic' AND type = 'virtual')
        OR (name COLLATE NOCASE <> 'music_search_phonetic' AND type = 'table'
          AND NOT EXISTS (SELECT 1 FROM pragma_table_xinfo(tables.name, 'main') WHERE hidden <> 0))
      )) = 4
        AND NOT EXISTS (SELECT 1 FROM pragma_function_list()
          WHERE name IN ('like','glob','substr','upper','coalesce') AND builtin = 0)
        AND NOT EXISTS (SELECT 1 FROM pragma_collation_list() WHERE name NOT IN ('BINARY','NOCASE','RTRIM'))
        AS eligible,
        (SELECT sql FROM main.sqlite_schema WHERE name = 'music_search_phonetic' COLLATE NOCASE
          AND type = 'table') AS phonetic_ddl
      FROM pragma_table_list() tables
      WHERE name COLLATE NOCASE IN ('music_albums','music_artists','music_tracks','music_search_phonetic')
    `).get();
    return schema?.eligible === 1 && /\bUSING\s+fts5\s*\(/iu.test(schema.phonetic_ddl || "");
  } catch {
    return false;
  }
}

function readAlbumSearchPage(database, countSql, pageSql, args, limit, offset) {
  const ownsSnapshot = database.isTransaction === false;
  if (ownsSnapshot) {
    try { database.exec("BEGIN"); }
    catch { return null; }
  } else if (database.isTransaction !== true) return null;
  try {
    const total = Number(database.prepare(countSql).get(...args)?.count || 0);
    // Search count and page use the same join and filters. Prepare the page
    // even at EOF, so missing columns still report the existing error.
    const page = prepareAlbumFacet(database, pageSql);
    const rows = offset >= total && hasOrdinaryAlbumSearchTables(database) ? [] : page.all(...args, limit, offset);
    if (ownsSnapshot) database.exec("COMMIT");
    return { total, rows };
  } catch (error) {
    try { if (ownsSnapshot && database.isTransaction) database.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

function canSeekPlayedHistory(database) {
  try {
    // The bound uses the same binary comparison as the original COALESCE.
    // Legacy storage with a value below the empty text key retains the scan.
    return Boolean(database.prepare(`
      SELECT 1 FROM main.sqlite_schema
      WHERE type = 'table' AND name = 'music_track_state' AND sql GLOB 'CREATE TABLE *'
        AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name = 'music_track_state' COLLATE NOCASE)
        AND EXISTS (SELECT 1 FROM pragma_table_xinfo('music_track_state', 'main')
          WHERE name = 'last_played_at' AND type = 'TEXT' COLLATE NOCASE AND hidden = 0)
        AND EXISTS (SELECT 1 FROM pragma_index_xinfo('idx_music_track_state_played', 'main')
          WHERE seqno = 0 AND name = 'last_played_at' AND coll = 'BINARY' AND "key" = 1)
        AND NOT EXISTS (SELECT 1 FROM main.music_track_state INDEXED BY idx_music_track_state_played
          WHERE last_played_at COLLATE BINARY < '' LIMIT 1)
    `).get());
  } catch {
    return false;
  }
}

function readSummaryRecentRows(database, original, inCatalogueSnapshot = false) {
  // Only reuse the store's own page snapshot. Other callers keep their
  // existing transaction and query untouched.
  if (!inCatalogueSnapshot) {
    if (database.isTransaction !== false) return original.all();
    try { database.exec("BEGIN"); }
    catch { return original.all(); }
  }
  try {
    let bounded;
    try {
      if (canSeekPlayedHistory(database)) {
        const played = "COALESCE(s.last_played_at, '') <> ''";
        const sql = original.sourceSQL.replace(played, `s.last_played_at COLLATE BINARY > '' AND ${played}`);
        const plan = text => database.prepare(`EXPLAIN QUERY PLAN ${text}`).all().map(row => row.detail);
        const before = plan(original.sourceSQL);
        const after = plan(sql);
        // The original query leaves equal timestamps in index traversal order.
        // Keep that index and every join step when adding the lower bound.
        if (before[0] === "SCAN s USING INDEX idx_music_track_state_played"
          && after[0] === "SEARCH s USING INDEX idx_music_track_state_played (last_played_at>?)"
          && before.length === after.length
          && before.every((detail, index) => !detail.includes("TEMP B-TREE") && (index === 0 || detail === after[index]))) {
          bounded = database.prepare(sql);
        }
      }
    } catch { /* Unavailable bounds keep the original statement. */ }
    const rows = (bounded ?? original).all();
    if (!inCatalogueSnapshot) database.exec("COMMIT");
    return rows;
  } catch (error) {
    try { if (!inCatalogueSnapshot && database.isTransaction) database.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

function readMusicHistoryRows(database, limit) {
  const playedCondition = "COALESCE(s.last_played_at, '') <> ''";
  const joinedTracks = `
    JOIN music_tracks t ON t.id = s.track_id
    LEFT JOIN music_artists a ON a.id = t.artist_id
    LEFT JOIN music_albums al ON al.id = t.album_id
    WHERE t.status = 'ok' AND ${playedCondition}
    ORDER BY s.last_played_at DESC
    LIMIT ?
  `;
  const from = "FROM music_track_state s";
  const original = prepareTrackList(database, `
    SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name, al.title AS album_name, al.cover_path,
           s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms,
           s.play_count, s.last_played_at
    ${from} ${joinedTracks}
  `);
  if (database.isTransaction !== false) return original.all(limit);

  try { database.exec("BEGIN"); }
  catch { return original.all(limit); }
  try {
    const stateFirst = `${from} INDEXED BY idx_music_track_state_played CROSS`;
    let statePage;
    try {
      const boundedCondition = canSeekPlayedHistory(database)
        ? `s.last_played_at COLLATE BINARY > '' AND ${playedCondition}` : playedCondition;
      const stateTracks = joinedTracks.replace(playedCondition, boundedCondition);
      // Check all joined rows, including one past the page, before changing
      // traversal. The original order leaves equal timestamps implicit.
      const prefix = database.prepare(`
        SELECT COUNT(*) = COUNT(DISTINCT last_played_at) AS unique_order
        FROM (SELECT s.last_played_at ${stateFirst} ${stateTracks})
      `).get(limit + 1);
      if (prefix?.unique_order === 1) statePage = database.prepare(original.sourceSQL.replace(from, stateFirst)
        .replace(playedCondition, boundedCondition));
    } catch { /* An unavailable optional plan leaves the original read in charge. */ }
    const rows = (statePage || original).all(limit);
    database.exec("COMMIT");
    return rows;
  } catch (error) {
    try { if (database.isTransaction) database.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

export function createMusicStore(options = {}) {
  const dbPath = options.dbPath;
  const roots = normalizeRoots(options.roots || []);
  const ffprobePath = options.ffprobePath || "ffprobe";
  if (!dbPath) throw new Error("music dbPath is required");
  let scanStop = null;
  const scanService = createMusicScanService({
    dbPath,
    roots,
    ffprobePath,
    ffprobeTimeoutMs: options.ffprobeTimeoutMs,
    ffprobeArgsPrefix: options.ffprobeArgsPrefix,
    busyTimeoutMs: options.busyTimeoutMs,
    scanWorker: options.scanWorker,
    scanWorkerFactory: options.scanWorkerFactory,
    scanWorkerUrl: options.scanWorkerUrl,
    scanWorkerReadyTimeoutMs: options.scanWorkerReadyTimeoutMs,
    scanWorkerData: options.scanWorkerData,
    onPublished() {
      // A cancelled scan can also report publication uncertainty. During
      // shutdown the final stop owns invalidation after cover I/O drains.
      if (!scanStop) invalidate();
    }
  });

  let db = null;
  let schemaReady = false;
  let summaryCache = null;
  let summaryCachedAt = 0;
  let catalogueTrackCounts = null;
  let trackCountStampStatement = null;
  let dataVersionStatement = null;
  let scanPublicationStatement = null;
  let progressStateStatement = null;
  let scanPublication = null;
  const coverFileTasks = new Map();

  function database() {
    if (!db) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const nextDb = new DatabaseSync(dbPath);
      try {
        if (!schemaReady) {
          ensureSchema(nextDb, { busyTimeoutMs: options.schemaBusyTimeoutMs ?? 5000 });
          schemaReady = true;
        }
        nextDb.exec("PRAGMA busy_timeout = 0");
        db = nextDb;
      } catch (error) {
        try { nextDb.close(); } catch {}
        if (isMusicDatabaseBusyError(error)) throw musicSchemaBusyError(error);
        throw error;
      }
    }
    return db;
  }

  function invalidate() {
    if (!db) return;
    clearCatalogueReadCaches(db);
    try {
      db.close();
    } catch {}
    db = null;
    trackCountStampStatement = null;
    dataVersionStatement = null;
    scanPublicationStatement = null;
    progressStateStatement = null;
    scanPublication = null;
  }

  function clearCatalogueReadCaches(database) {
    MUSIC_FACET_CACHE.delete(database);
    summaryCache = null;
    summaryCachedAt = 0;
    catalogueTrackCounts = null;
  }

  function catalogueDatabase() {
    const database = dbOrOpen();
    if (!database.isTransaction) refreshCatalogueReadCaches(database);
    return database;
  }

  function readScanPublication(database) {
    scanPublicationStatement ||= database.prepare(`
      SELECT (SELECT value FROM main.music_meta WHERE key = 'scan_publication') AS revision,
             (SELECT value FROM main.music_meta WHERE key = 'scanned_at') AS scanned_at
    `);
    const { revision, scanned_at: scannedAt } = scanPublicationStatement.get();
    return { revision, scannedAt };
  }

  function refreshCatalogueReadCaches(database) {
    // An independent scanner can publish to the same file. Other SQLite
    // commits still use the existing summary and facet cache lifetimes.
    try {
      dataVersionStatement ||= database.prepare("PRAGMA main.data_version");
      const version = dataVersionStatement.get().data_version;
      if (scanPublication?.version !== version) {
        const { revision, scannedAt } = readScanPublication(database);
        if (!scanPublication || scanPublication.revision !== revision || scanPublication.scannedAt !== scannedAt) {
          clearCatalogueReadCaches(database);
        }
        scanPublication = { version, revision, scannedAt };
      }
      return scanPublication;
    } catch (error) {
      if (!isMusicDatabaseBusyError(error)) throw error;
      return null;
    }
  }

  // State changes can move songs across a page boundary without a new scan.
  // Keep these tokens in the writer's transaction so other connections and
  // existing WAL snapshots observe the same order as the rows they return.
  function publishTrackPages(database, { filtered = true, played = true, priority = true, rediscover = true } = {}) {
    if (!filtered && !played && !priority && !rediscover) return;
    const stamp = crypto.randomUUID();
    const publish = database.prepare("INSERT OR REPLACE INTO music_meta (key, value) VALUES (?, ?)");
    if (filtered) publish.run("tracks_filtered", stamp);
    if (played) publish.run("tracks_played", stamp);
    if (priority) publish.run("tracks_priority", stamp);
    if (rediscover) publish.run("tracks_rediscover", stamp);
  }

  function pageCatalogueRevision(database, ownsSnapshot) {
    // data_version pins the same main WAL snapshot as subsequent page reads.
    // Callers' transactions may roll back and cannot publish cached state.
    const publication = (ownsSnapshot ? refreshCatalogueReadCaches(database) : null) || readScanPublication(database);
    return JSON.stringify([publication.revision ?? "", publication.scannedAt ?? ""]);
  }

  function readCataloguePage(read, urlOrOptions) {
    const database = dbOrOpen();
    const ownsSnapshot = !database.isTransaction;
    if (ownsSnapshot) database.exec("SAVEPOINT music_catalogue_page");
    try {
      const catalogueRevision = pageCatalogueRevision(database, ownsSnapshot);
      const page = read(database, urlOrOptions, ownsSnapshot);
      // Uncached facets and totals must see the same scan as the page.
      return { ...page, catalogueRevision, languages: languageFacet(database), summary: readSummary(database, ownsSnapshot) };
    } finally {
      if (ownsSnapshot) database.exec("RELEASE music_catalogue_page");
    }
  }

  function mutate(operation, invalidatesSummary = true) {
    const result = runMusicWriteTransaction(dbOrOpen(), operation);
    if (typeof invalidatesSummary === "function" ? invalidatesSummary(result) : invalidatesSummary) {
      summaryCache = null;
      summaryCachedAt = 0;
    }
    return result;
  }

  function summary() {
    return readSummary(catalogueDatabase());
  }

  function readSummary(database, inCatalogueSnapshot = false) {
    if (summaryCache && Date.now() - summaryCachedAt < 5000) return summaryCache;
    const totals =
      database
        .prepare(
          `
          SELECT
            COALESCE(SUM(track_count), 0) AS tracks,
            COUNT(*) AS artists,
            COALESCE(SUM(size_bytes), 0) AS bytes,
            COALESCE(SUM(duration_ms), 0) AS durationMs
          FROM music_artists
          WHERE status = 'ok'
        `
        )
        .get() || {};
    const albumTotal = Number(database.prepare("SELECT COUNT(*) AS count FROM music_albums").get()?.count || 0);
    const listening =
      database
        .prepare(
          `
          SELECT
            COUNT(*) AS listenedTracks,
            COALESCE(SUM(s.play_count), 0) AS plays
          FROM music_track_state s
          WHERE COALESCE(s.play_count, 0) > 0
        `
        )
        .get() || {};
    const recent = readSummaryRecentRows(database, prepareTrackList(database,
        `
        SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name, al.title AS album_name, al.cover_path,
               s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms,
               s.play_count, s.last_played_at
        FROM music_track_state s
        CROSS JOIN music_tracks t ON t.id = s.track_id
        LEFT JOIN music_artists a ON a.id = t.artist_id
        LEFT JOIN music_albums al ON al.id = t.album_id
        WHERE COALESCE(s.last_played_at, '') <> ''
        ORDER BY s.last_played_at DESC
        LIMIT 8
      `
      ), inCatalogueSnapshot)
      .map(publicTrack);
    const topPlayed = prepareTrackList(database,
        `
        SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name, al.title AS album_name, al.cover_path,
               ranked.favorite, ranked.rating, ranked.position_ms, ranked.state_duration_ms,
               ranked.play_count, ranked.last_played_at
        FROM (
          SELECT s.track_id, s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms,
                 s.play_count, s.last_played_at
          FROM music_track_state s
          CROSS JOIN music_tracks t ON t.id = s.track_id
          WHERE COALESCE(s.play_count, 0) > 0
          ORDER BY COALESCE(s.play_count, 0) DESC, COALESCE(s.last_played_at, '') DESC, t.title COLLATE NOCASE ASC
          LIMIT 8
        ) ranked
        CROSS JOIN music_tracks t ON t.id = ranked.track_id
        LEFT JOIN music_artists a ON a.id = t.artist_id
        LEFT JOIN music_albums al ON al.id = t.album_id
        ORDER BY COALESCE(ranked.play_count, 0) DESC, COALESCE(ranked.last_played_at, '') DESC, t.title COLLATE NOCASE ASC
      `
      )
      .all()
      .map(publicTrack);
    summaryCache = {
      dbPath,
      roots: roots.map(rootStatus),
      scannedAt: metaValue(database, "scanned_at"),
      totals: {
        tracks: Number(totals.tracks || 0),
        artists: Number(totals.artists || 0),
        albums: albumTotal,
        bytes: Number(totals.bytes || 0),
        durationMs: Number(totals.durationMs || 0),
        listenedTracks: Number(listening.listenedTracks || 0),
        plays: Number(listening.plays || 0)
      },
      languages: languageFacet(database),
      recent,
      topPlayed
    };
    summaryCachedAt = Date.now();
    return summaryCache;
  }

  function facets() {
    const database = catalogueDatabase();
    return {
      summary: readSummary(database),
      artists: artistFacet(database),
      albums: albumFacet(database),
      genres: genreFacet(database),
      languages: languageFacet(database)
    };
  }

  function report() {
    const database = catalogueDatabase();
    const overview = readSummary(database);
    const favorites = Number(
      database
        .prepare(
          `
          SELECT COUNT(*) AS count
          FROM music_track_state s
          JOIN music_tracks t ON t.id = s.track_id
          WHERE t.status = 'ok' AND COALESCE(s.favorite, 0) = 1
        `
        )
        .get()?.count || 0
    );
    const rankings = sparseMusicReportRankings(database, trackCountBoundsPageRows);
    const topArtists = (rankings?.artists ?? database
      .prepare(
        `
        SELECT
          a.id,
          a.name,
          COUNT(DISTINCT t.id) AS track_count,
          COALESCE(SUM(s.play_count), 0) AS plays,
          MAX(COALESCE(s.last_played_at, '')) AS last_played_at
        FROM music_tracks t
        LEFT JOIN music_artists a ON a.id = t.artist_id
        LEFT JOIN music_track_state s ON s.track_id = t.id
        WHERE t.status = 'ok'
        GROUP BY a.id
        HAVING plays > 0
        ORDER BY plays DESC, last_played_at DESC, a.name COLLATE NOCASE
        LIMIT 8
      `
      )
      .all())
      .map(publicReportArtist);
    const topAlbums = (rankings?.albums ?? prepareAlbumFacet(database,
        `
        SELECT
          ${ALBUM_FACET_COLUMNS},
          a.name AS artist_name,
          COALESCE(SUM(s.play_count), 0) AS plays,
          MAX(COALESCE(s.last_played_at, '')) AS last_played_at
        FROM music_tracks t
        LEFT JOIN music_albums al ON al.id = t.album_id
        LEFT JOIN music_artists a ON a.id = t.artist_id
        LEFT JOIN music_track_state s ON s.track_id = t.id
        WHERE t.status = 'ok'
        GROUP BY al.id
        HAVING plays > 0
        ORDER BY plays DESC, last_played_at DESC, al.title COLLATE NOCASE
        LIMIT 8
      `
      )
      .all())
      .map((row) => ({
        ...publicAlbum(row),
        plays: Number(row.plays || 0),
        lastPlayedAt: row.last_played_at || ""
      }));
    const topTracks = prepareTrackList(database,
        `
        SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name, al.title AS album_name, al.cover_path,
               s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms,
               s.play_count, s.last_played_at
        FROM music_track_state s
        JOIN music_tracks t ON t.id = s.track_id
        LEFT JOIN music_artists a ON a.id = t.artist_id
        LEFT JOIN music_albums al ON al.id = t.album_id
        WHERE t.status = 'ok' AND COALESCE(s.play_count, 0) > 0
        ORDER BY COALESCE(s.play_count, 0) DESC, COALESCE(s.last_played_at, '') DESC, t.title COLLATE NOCASE ASC
        LIMIT 12
      `
      )
      .all()
      .map(publicTrack);
    const activityMonths = database
      .prepare(
        `
        SELECT
          substr(s.last_played_at, 1, 7) AS month,
          COUNT(*) AS track_count,
          COALESCE(SUM(s.play_count), 0) AS plays
        FROM music_track_state s
        JOIN music_tracks t ON t.id = s.track_id
        WHERE t.status = 'ok' AND COALESCE(s.last_played_at, '') <> ''
        GROUP BY month
        ORDER BY month DESC
        LIMIT 12
      `
      )
      .all()
      .reverse()
      .map((row) => ({
        month: row.month || "",
        trackCount: Number(row.track_count || 0),
        plays: Number(row.plays || 0)
      }));
    return {
      summary: overview,
      counts: {
        ...(overview.totals || {}),
        favorites
      },
      topArtists,
      topAlbums,
      topTracks,
      recent: overview.recent || [],
      activityMonths,
      tracks: topTracks,
      total: topTracks.length,
      artists: artistFacet(database),
      albums: albumFacet(database),
      genres: genreFacet(database)
    };
  }

  function suggest(queryOrUrl = "") {
    const params = queryOrUrl?.searchParams;
    const query = String(params ? params.get("q") || params.get("search") || "" : queryOrUrl || "").trim();
    if (!query) return { query, tracks: [], artists: [], albums: [] };
    const database = dbOrOpen();
    const like = `%${escapeLike(query)}%`;
    let searchKind = musicSearchIndexKind(query);
    let searchTerm = query;
    let tracks = suggestTracks(database, query, searchKind, searchTerm);
    if (!tracks.length && searchKind !== "phonetic") {
      searchKind = "phonetic";
      tracks = suggestTracks(database, query, searchKind, query);
    }
    let correctedQuery = "";
    if (!tracks.length) {
      correctedQuery = findPhoneticCorrection(database, query);
      if (correctedQuery) {
        searchKind = "phonetic";
        searchTerm = correctedQuery;
        tracks = suggestTracks(database, query, searchKind, searchTerm);
      }
    }
    const directArtists = prepareArtistFacet(database,
        `
        SELECT ${ARTIST_FACET_COLUMNS}
        FROM music_artists
        WHERE track_count > 0 AND name LIKE ? ESCAPE '\\'
        ORDER BY track_count DESC, name COLLATE NOCASE
        LIMIT 5
      `
      )
      .all(like)
      .map(publicArtist);
    const directAlbumStatement = prepareAlbumFacet(database,
        `
        SELECT ${ALBUM_FACET_COLUMNS}, a.name AS artist_name
        FROM music_albums al
        LEFT JOIN music_artists a ON a.id = al.artist_id
        WHERE al.track_count > 0 AND (
          al.title LIKE ? ESCAPE '\\' OR
          a.name LIKE ? ESCAPE '\\'
        )
        ORDER BY al.track_count DESC, al.title COLLATE NOCASE
        LIMIT 5
      `
      );
    const titleOnly = directArtists.length ? null : readTitleOnlyAlbumSuggestions(database, directAlbumStatement, like);
    const directAlbums = (titleOnly ?? directAlbumStatement.all(like, like)).map(publicAlbum);
    const artistLookup = prepareArtistFacet(database, `SELECT ${ARTIST_FACET_COLUMNS} FROM music_artists WHERE id = ? AND track_count > 0`);
    const albumLookup = prepareAlbumFacet(database, `
      SELECT ${ALBUM_FACET_COLUMNS}, a.name AS artist_name
      FROM music_albums al
      LEFT JOIN music_artists a ON a.id = al.artist_id
      WHERE al.id = ? AND al.track_count > 0
    `);
    const artists = mergeSuggestionEntities(
      [...new Set(tracks.map((track) => track.artistId))].map((id) => artistLookup.get(id)).filter(Boolean).map(publicArtist),
      directArtists,
      5
    );
    const albums = mergeSuggestionEntities(
      [...new Set(tracks.map((track) => track.albumId))].map((id) => albumLookup.get(id)).filter(Boolean).map(publicAlbum),
      directAlbums,
      5
    );
    const matchQuery = correctedQuery || searchTerm || query;
    const matchContext = matchQuery && (tracks.length || artists.length || albums.length)
      ? createMusicSearchMatchContext(matchQuery) : null;
    return {
      query,
      tracks: tracks.map((track) => decorateTrackSearchMatch(track, matchQuery, matchContext)),
      artists: artists.map((artist) => decorateArtistSearchMatch(artist, matchQuery, matchContext)),
      albums: albums.map((album) => decorateAlbumSearchMatch(album, matchQuery, matchContext)),
      searchMode: searchKind,
      correctedQuery
    };
  }

  function suggestTracks(database, query, searchKind, searchTerm) {
    const indexed = Boolean(searchKind);
    const like = `%${escapeLike(query)}%`;
    const trackSearch = indexed
      ? musicSearchIndexCondition(searchKind)
      : `(t.title LIKE ? ESCAPE '\\' OR t.display_artist LIKE ? ESCAPE '\\' OR t.album_title LIKE ? ESCAPE '\\' OR t.file_name LIKE ? ESCAPE '\\')`;
    const trackArgs = indexed ? [musicSearchIndexTerm(searchKind, searchTerm)] : [like, like, like, like];
    const rank = indexed ? musicSearchIndexRank(searchKind, searchTerm) : searchRankSql(query);
    return prepareTrackList(database,
        `
        SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name, al.title AS album_name, al.cover_path,
               s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms,
               s.play_count, s.last_played_at
        FROM music_tracks t
        ${musicSearchIndexJoin(searchKind)}
        LEFT JOIN music_artists a ON a.id = t.artist_id
        LEFT JOIN music_albums al ON al.id = t.album_id
        LEFT JOIN music_track_state s ON s.track_id = t.id
        WHERE t.status = 'ok' AND ${trackSearch}
        ORDER BY ${rank.sql}
        LIMIT 8
      `
      )
      .all(...trackArgs, ...rank.args)
      .map(publicTrack);
  }

  function listArtists(urlOrOptions = {}) {
    return readCataloguePage(readArtistPage, urlOrOptions);
  }

  function readArtistPage(database, urlOrOptions, ownsSnapshot) {
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const query = String(params.get("q") || params.get("search") || "").trim();
    const language = normalizeMusicLanguage(params.get("language") || params.get("lang"));
    const sort = String(params.get("sort") || "count").trim().toLowerCase() === "name" ? "name" : "count";
    const limit = clampInt(params.get("limit"), 80, 1, MAX_PAGE_LIMIT);
    const offset = clampInt(params.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const conditions = ["track_count > 0"];
    const args = [];
    const searchMode = musicSearchIndexKind(query);
    let correctedQuery = "";
    let matchQuery = query;
    if (language) {
      conditions.push("language = ?");
      args.push(language);
    }
    if (query) {
      if (searchMode === "phonetic") {
        let phonetic = phoneticEntityCondition("artist", query);
        const hasPhoneticMatch = Boolean(database.prepare(`SELECT 1 FROM music_search_phonetic WHERE ${phonetic.sql} LIMIT 1`).get(phonetic.term));
        correctedQuery = hasPhoneticMatch ? "" : findPhoneticCorrection(database, query);
        if (correctedQuery) {
          matchQuery = correctedQuery;
          phonetic = phoneticEntityCondition("artist", correctedQuery);
        }
        conditions.push(`(
          name LIKE ? ESCAPE '\\' OR
          id IN (SELECT DISTINCT artist_id FROM music_search_phonetic WHERE ${phonetic.sql})
        )`);
        args.push(`%${escapeLike(query)}%`, phonetic.term);
      } else {
        conditions.push("name LIKE ? ESCAPE '\\'");
        args.push(`%${escapeLike(query)}%`);
      }
    }
    const letter = String(params.get("letter") || "").trim();
    let effectiveLetter = "";
    if (letter) {
      const lc = buildLetterCondition(letter, "name", "name");
      if (lc) {
        effectiveLetter = /^[A-Za-z]$/.test(letter) ? letter.toUpperCase() : /^[0-9]$/.test(letter) ? "0-9" : letter;
        conditions.push(lc.sql);
        if (lc.args.length) args.push(...lc.args);
      }
    }
    let total;
    let rows;
    if (sort === "name") {
      const buildSortedRows = () => prepareArtistBrowserRows(database, conditions, query)
          .all(...args)
          .map(row => query ? row : {
            id: row.id,
            name: row.name,
            language: row.language,
            album_count: row.album_count,
            track_count: row.track_count,
            duration_ms: row.duration_ms,
            size_bytes: row.size_bytes
          })
          .map(row => ({ row, key: artistNameForSort(row.name) }))
          .sort((left, right) => artistNameCollator.compare(left.key, right.key))
          .map(entry => entry.row);
      const sortedRows = query || !ownsSnapshot
        ? buildSortedRows()
        : cachedMusicFacet(database, JSON.stringify(["artist-browser", language, effectiveLetter, "name"]), buildSortedRows);
      total = sortedRows.length;
      rows = sortedRows.slice(offset, offset + limit);
    } else {
      total = Number(database.prepare(`SELECT COUNT(*) AS count FROM music_artists WHERE ${conditions.join(" AND ")}`).get(...args)?.count || 0);
      rows = prepareArtistFacet(database,
          `
          SELECT ${ARTIST_FACET_COLUMNS} FROM music_artists
          WHERE ${conditions.join(" AND ")}
          ORDER BY track_count DESC, name COLLATE NOCASE ASC
          LIMIT ? OFFSET ?
        `
        )
        .all(...args, limit, offset);
    }
    const matchContext = matchQuery && rows.length ? createMusicSearchMatchContext(matchQuery) : null;
    return {
      artists: rows.map(publicArtist).map((artist) => decorateArtistSearchMatch(artist, matchQuery, matchContext)),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
      query,
      language,
      letter,
      sort,
      searchMode,
      correctedQuery
    };
  }

  function listAlbums(urlOrOptions = {}) {
    return readCataloguePage(readAlbumPage, urlOrOptions);
  }

  function readAlbumPage(database, urlOrOptions, ownsSnapshot) {
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const filter = catalogFilter(params);
    const letter = String(params.get("letter") || "").trim();
    let albumWhere = filter.albumWhere;
    let albumArgs = filter.albumArgs ? [...filter.albumArgs] : [];
    if (letter) {
      const lc = buildLetterCondition(letter, "al.title", "a.name");
      if (lc) {
        albumWhere = albumWhere ? `${albumWhere} AND ${lc.sql}` : lc.sql;
        if (lc.args.length) albumArgs.push(...lc.args);
      }
    }
    const limit = clampInt(params.get("limit"), 80, 1, MAX_PAGE_LIMIT);
    const offset = clampInt(params.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const sort = normalizeAlbumSort(params.get("sort"));
    const where = albumWhere ? `WHERE ${albumWhere}` : "";
    const order = {
      title: "al.title COLLATE NOCASE ASC",
      year: "COALESCE(al.year, '') DESC, al.title COLLATE NOCASE ASC",
      tracks: "al.track_count DESC, al.title COLLATE NOCASE ASC",
      updated: "al.updated_at DESC, al.title COLLATE NOCASE ASC"
    }[sort] || "al.updated_at DESC, al.title COLLATE NOCASE ASC";
    // Search can match the artist name, language belongs to the artist, and
    // the 待 letter checks its name. Other album count filters only use al.
    const countArtistJoin = filter.q || filter.language || letter === "待"
      ? "LEFT JOIN music_artists a ON a.id = al.artist_id"
      : "";
    const countSql = `
        SELECT COUNT(*) AS count
        FROM music_albums al
        ${countArtistJoin}
        ${where}
      `;
    const pageSql = `
        SELECT ${ALBUM_FACET_COLUMNS}, a.name AS artist_name
        FROM music_albums al
        LEFT JOIN music_artists a ON a.id = al.artist_id
        ${where}
        ORDER BY ${order}
        LIMIT ? OFFSET ?
      `;
    const searchPage = filter.q ? readAlbumSearchPage(database, countSql, pageSql, albumArgs, limit, offset) : null;
    const total = searchPage?.total ?? Number(database.prepare(countSql).get(...albumArgs)?.count || 0);
    const rankedPage = !where && sort === "updated" && total >= 4096
      ? readUpdatedAlbumPage(database, pageSql, order, limit, offset, ownsSnapshot) : null;
    const rows = searchPage?.rows ?? rankedPage ?? prepareAlbumFacet(database, pageSql).all(...albumArgs, limit, offset);
    const matchQuery = filter.searchTerm || filter.q;
    const matchContext = matchQuery && rows.length ? createMusicSearchMatchContext(matchQuery) : null;
    return {
      albums: rows.map(publicAlbum).map((album) => decorateAlbumSearchMatch(album, matchQuery, matchContext)),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
      query: filter.q,
      artistId: filter.artistId,
      genre: filter.genre,
      language: filter.language,
      letter,
      sort,
      searchMode: filter.searchKind
    };
  }

  function listTracks(urlOrOptions = {}) {
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const database = dbOrOpen();
    // A caller's outer transaction can roll back after this savepoint. A
    // count from such a snapshot must never enter the connection's cache.
    const reusableCount = !database.isTransaction;
    // Search counts, ID selection, hydration and the response's uncached reads
    // share one WAL snapshot. Cached summary/facet values keep their existing
    // lifetimes; a writer cannot make an already-empty page become nonempty.
    database.exec("SAVEPOINT music_track_page");
    try {
      const scanRevision = pageCatalogueRevision(database, reusableCount);
      const resolvedSearch = resolveTrackSearch(database, params, catalogFilter(params), reusableCount);
      const filter = resolvedSearch.filter;
      const smartMix = findSmartMix(filter.smartId);
      const sort = normalizeTrackSort(params.get("sort"));
      const limit = clampInt(params.get("limit"), DEFAULT_LIMIT, 1, MAX_PAGE_LIMIT);
      const offset = clampInt(params.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
      const where = filter.trackWhere ? `WHERE ${filter.trackWhere}` : "";
      const rank = filter.q && !smartMix && !params.has("sort")
        ? (filter.searchKind ? musicSearchIndexRank(filter.searchKind, filter.searchTerm) : searchRankSql(filter.q))
        : { sql: "", args: [] };
      const order = smartMix ? smartMix.order : rank.sql || trackOrderSql(sort);
      const catalogueRevision = trackPageRevision(database, scanRevision, resolvedSearch.total, smartMix, sort, filter);
      const stateJoin = filter.needsState ? "LEFT JOIN music_track_state s ON s.track_id = t.id" : "";
      const searchJoin = musicSearchIndexJoin(filter.searchKind);
      const total = resolvedSearch.total;
      const emptyPage = total === 0 || (offset >= total && trackCountBoundsPageRows(database));
      const indexedPlayedPage = sort === "played" && !smartMix && !rank.sql;
      let rows;
      const playedIds = indexedPlayedPage
        ? playedTrackPageIds(database, emptyPage ? { ...filter, trackWhere: `${filter.trackWhere} AND 0` } : filter, limit, offset)
        : null;
      const pageSql = `
        SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name, al.title AS album_name, al.cover_path,
               s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms,
               s.play_count, s.last_played_at
        FROM music_tracks t
        ${searchJoin}
        LEFT JOIN music_artists a ON a.id = t.artist_id
        LEFT JOIN music_albums al ON al.id = t.album_id
        LEFT JOIN music_track_state s ON s.track_id = t.id
        ${playedIds ? `WHERE t.id IN (${playedIds.map(() => "?").join(", ")})` : `${where}${emptyPage ? " AND 0" : ""}`}
        ${playedIds ? "" : `ORDER BY ${order}`}
        LIMIT ? OFFSET ?
      `;
      const pageArgs = [...(playedIds || [...filter.trackArgs, ...rank.args]), limit, playedIds ? 0 : offset];
      if (!playedIds && !emptyPage && !smartMix && !rank.sql && filter.trackWhere === "t.status = 'ok'") {
        rows = readSparseStatePage(database, pageSql, { sort, order, total, limit, offset }, trackCountBoundsPageRows);
      }
      if (rows == null && offset < total && !playedIds) rows = readSparseFavoriteAlbumRows(database, filter, order, pageSql, pageArgs, prepareTrackList);
      if (rows == null) rows = prepareTrackList(database, pageSql).all(...pageArgs);
      if (playedIds) {
        const positions = new Map(playedIds.map((id, index) => [id, index]));
        rows.sort((left, right) => positions.get(left.id) - positions.get(right.id));
      }
      const matchQuery = resolvedSearch.correctedQuery || filter.searchTerm || filter.q;
      const matchContext = matchQuery && rows.length ? createMusicSearchMatchContext(matchQuery) : null;
      return {
        tracks: rows
          .map(publicTrack)
          .map((track) => decorateTrackSearchMatch(track, matchQuery, matchContext)),
        total: Number(total || 0),
        limit,
        offset,
        hasMore: offset + rows.length < Number(total || 0),
        catalogueRevision,
        query: filter.q,
        artistId: filter.artistId,
        albumId: filter.albumId,
        genre: filter.genre,
        language: filter.language,
        favorite: filter.favorite,
        lyrics: filter.lyrics,
        minRating: filter.minRating,
        quality: filter.quality,
        searchMode: filter.searchKind,
        correctedQuery: resolvedSearch.correctedQuery,
        smartId: filter.smartId,
        smartPlaylist: smartMix ? publicSmartPlaylist(smartMix, total) : null,
        sort,
        relevance: Boolean(rank.sql),
        summary: readSummary(database),
        languages: languageFacet(database),
        artists: artistFacet(database, filter.language, filter.artistId),
        albums: albumFacet(database, filter.artistId, filter.genre, filter.language, filter.albumId),
        genres: genreFacet(database, filter.artistId)
      };
    } finally {
      database.exec("RELEASE music_track_page");
    }
  }

  function trackCountBoundsPageRows(database) {
    // Legacy key affinities or collations may multiply a LEFT JOIN that COUNT
    // legitimately omits. Only the normal, single-column BINARY text keys can
    // prove a nonzero count bounds that page. Other schemas retain their SQL.
    try {
      const declarations = new Map(database.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name IN ('music_tracks', 'music_artists', 'music_albums', 'music_track_state')")
        .all().map(row => [row.name, row.sql]));
      const textPrimaryKeys = ["music_tracks", "music_artists", "music_albums", "music_track_state"].every(table => {
        const key = table === "music_track_state" ? "track_id" : "id";
        return new RegExp(`^\\s*CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?"?${table}"?\\s*\\(\\s*"?${key}"?\\s+TEXT\\s+PRIMARY\\s+KEY\\s*,`, "iu").test(declarations.get(table) || "");
      });
      if (!textPrimaryKeys) return false;
      // A NUMERIC reference can equate separate TEXT keys such as '1'/'01'.
      // Inspect native declarations instead of searching later DDL text.
      const trackColumns = database.prepare("PRAGMA table_info(music_tracks)").all();
      return ["artist_id", "album_id"].every(key => trackColumns.some(column => column.name === key && column.type.toUpperCase() === "TEXT"));
    } catch {
      return false;
    }
  }

  function searchLyrics(urlOrOptions = {}) {
    return listLyricMatches(dbOrOpen(), urlOrOptions);
  }

  function resolveTrackSearch(database, params, initialFilter, reusableCount) {
    let filter = initialFilter;
    let total = reusableCount && !filter.q && !filter.needsState && !filter.smartId
      ? catalogueTrackTotal(database, filter)
      : trackFilterTotal(database, filter);
    let correctedQuery = "";
    if (filter.q && total === 0 && filter.searchKind !== "phonetic") {
      const phoneticFilter = catalogFilter(params, { searchKind: "phonetic", searchTerm: filter.q });
      const phoneticTotal = trackFilterTotal(database, phoneticFilter);
      if (phoneticTotal > 0) {
        filter = phoneticFilter;
        total = phoneticTotal;
      }
    }
    if (filter.q && total === 0) {
      const correction = findPhoneticCorrection(database, filter.q);
      if (correction) {
        const correctedFilter = catalogFilter(params, { searchKind: "phonetic", searchTerm: correction });
        const correctedTotal = trackFilterTotal(database, correctedFilter);
        if (correctedTotal > 0) {
          filter = correctedFilter;
          total = correctedTotal;
          correctedQuery = correction;
        }
      }
    }
    return { filter, total, correctedQuery };
  }

  function catalogueTrackTotal(database, filter) {
    const key = JSON.stringify([filter.trackWhere, filter.trackArgs]);
    if (key.length > MAX_CATALOGUE_COUNT_KEY_LENGTH) return trackFilterTotal(database, filter);
    let stamp;
    try {
      // This read starts the page's WAL snapshot. Include local changes and
      // schema identity, and leave views or TEMP shadows on the original path.
      trackCountStampStatement ||= database.prepare(`
        SELECT data_version, total_changes() AS local_changes,
               (SELECT schema_version FROM pragma_schema_version()) AS schema_version
        FROM pragma_data_version()
        WHERE EXISTS (
          SELECT 1 FROM main.sqlite_schema
          WHERE type = 'table' AND name = 'music_tracks' COLLATE NOCASE AND substr(sql, 1, 13) = 'CREATE TABLE '
        ) AND NOT EXISTS (
          SELECT 1 FROM temp.sqlite_schema WHERE name = 'music_tracks' COLLATE NOCASE
        ) AND (? = 0 OR NOT EXISTS (
          SELECT 1 FROM pragma_function_list WHERE name IN ('coalesce', 'lower') AND builtin = 0
        ))
      `);
      stamp = trackCountStampStatement.get(filter.quality || filter.lyrics ? 1 : 0);
    } catch {
      trackCountStampStatement = null;
    }
    if (!stamp) return trackFilterTotal(database, filter);
    if (catalogueTrackCounts?.data_version !== stamp.data_version
      || catalogueTrackCounts.local_changes !== stamp.local_changes || catalogueTrackCounts.schema_version !== stamp.schema_version) {
      catalogueTrackCounts = { ...stamp, counts: new Map() };
    }
    const counts = catalogueTrackCounts.counts;
    const cached = counts.get(key);
    if (cached !== undefined) return cached;
    const total = trackFilterTotal(database, filter);
    if (counts.size >= MAX_CATALOGUE_COUNT_FILTERS) counts.delete(counts.keys().next().value);
    counts.set(key, total);
    return total;
  }

  function trackFilterTotal(database, filter) {
    if (canUseShortVocabularyCount(filter)) return musicShortSearchDocumentCount(database, filter.q);
    const indexedTotal = musicIndexedSearchDocumentCount(database, filter);
    if (indexedTotal !== null) return indexedTotal;
    const searchJoin = musicSearchIndexJoin(filter.searchKind);
    const stateJoin = filter.needsState ? "LEFT JOIN music_track_state s ON s.track_id = t.id" : "";
    const where = filter.trackWhere ? `WHERE ${filter.trackWhere}` : "";
    // Positive state predicates cannot match a track without a state row.
    // Probe at most 1025 rows before choosing that smaller driver; dense state,
    // searches and indexed catalogue subsets retain their existing plan.
    const requiresState = filter.favorite || filter.minRating > 0 || smartMixRequiresState({ id: filter.smartId });
    const sparseState = requiresState && !filter.q && !filter.artistId && !filter.albumId && !filter.genre && !filter.language
      && Number(database.prepare("SELECT COUNT(*) AS count FROM (SELECT 1 FROM music_track_state LIMIT 1025)").get()?.count || 0) <= 1024;
    const from = sparseState
      ? "music_track_state s CROSS JOIN music_tracks t ON s.track_id = t.id"
      : `music_tracks t ${searchJoin} ${stateJoin}`;
    return Number(database.prepare(`SELECT COUNT(*) AS count FROM ${from} ${where}`).get(...filter.trackArgs)?.count || 0);
  }

  function trackDetail(trackId, urlOrOptions = {}) {
    const database = dbOrOpen();
    const row = trackRow(database, trackId);
    if (!row) return null;
    const lyrics = lyricsForTrack(database, row.id);
    const adjacent = adjacentTracks(database, row.id, urlOrOptions);
    return {
      serverClockMs: musicProgressClock(database),
      track: publicTrack(row, { detail: true }),
      lyrics,
      prevId: adjacent.prevId,
      nextId: adjacent.nextId
    };
  }

  function saveProgress(trackId, body = {}) {
    return saveProgressOutcome(trackId, body)?.track || null;
  }

  function progressClock(trackId) {
    const database = dbOrOpen();
    if (!database.prepare("SELECT id FROM music_tracks WHERE id=? AND status='ok'").get(trackId)) return null;
    return { trackId, serverClockMs: musicProgressClock(database) };
  }

  function claimProgressSession(trackId, body = {}) {
    const previous = musicProgressPreviousSession(body);
    return mutate((database) => {
      if (!database.prepare("SELECT id FROM music_tracks WHERE id=? AND status='ok'").get(trackId)) return null;
      return reserveMusicProgressSession(database, trackId, previous);
    }, false);
  }

  function saveProgressOutcome(trackId, body = {}) {
    body = body || {};
    const identity = musicProgressIdentity(body);
    const outcome = mutate((database) => {
      const row = database.prepare("SELECT id, duration_ms FROM music_tracks WHERE id = ? AND status = 'ok'").get(trackId);
      if (!row) return null;
      const accepted = acceptMusicProgress(database, row.id, identity);
      if (accepted.error) return accepted;
      const { progressApplied } = accepted;
      const positionMs = clampInt(body.positionMs ?? body.position_ms, 0, 0, Number.MAX_SAFE_INTEGER);
      const durationMs = clampInt(body.durationMs ?? body.duration_ms, Number(row.duration_ms || 0), 0, Number.MAX_SAFE_INTEGER);
      const playedApplied = Boolean(body.played) && accepted.playedAccepted;
      if (!progressApplied && !playedApplied) return { track: publicTrack(trackRow(database, row.id), { detail: true }), progressApplied, playedApplied };
      const now = new Date().toISOString();
      // Position saves also update the priority tie-breaker. A song already
      // strictly newest in both groups cannot move on another forward update.
      // Probe the two existing (priority, updated_at) indexes, including NULLs
      // because both priority sorts treat a missing value as zero.
      // Rediscover breaks equal last-play timestamps by updated_at, including
      // tracks with different ratings and favorite flags.
      const rediscover = smartMixCondition("rediscover");
      progressStateStatement ||= database.prepare(`
        SELECT play_count, position_ms, duration_ms, last_played_at IS NULL AS no_history,
               (${rediscover.where}) AS rediscover,
               updated_at IS NULL OR updated_at > ? OR EXISTS (
                 SELECT 1 FROM music_track_state p
                 WHERE (p.favorite = COALESCE(s.favorite, 0) OR p.favorite IS NULL)
                   AND p.updated_at >= s.updated_at AND p.track_id IS NOT s.track_id
                 UNION ALL
                 SELECT 1 FROM music_track_state p
                 WHERE (p.rating = COALESCE(s.rating, 0) OR p.rating IS NULL)
                   AND p.updated_at >= s.updated_at AND p.track_id IS NOT s.track_id
               ) AS can_move
        FROM music_track_state s WHERE track_id = ?
      `);
      const current = progressStateStatement.get(...rediscover.args, now, row.id);
      database
        .prepare(
          `
          INSERT INTO music_track_state (track_id, favorite, position_ms, duration_ms, play_count, last_played_at, updated_at)
          VALUES (?, 0, ?, ?, ?, ?, ?)
          ON CONFLICT(track_id) DO UPDATE SET
            position_ms = CASE WHEN ? THEN excluded.position_ms ELSE music_track_state.position_ms END,
            duration_ms = CASE WHEN ? THEN excluded.duration_ms ELSE music_track_state.duration_ms END,
            play_count = CASE WHEN ? THEN COALESCE(music_track_state.play_count, 0) + 1 ELSE COALESCE(music_track_state.play_count, 0) END,
            last_played_at = CASE WHEN ? THEN excluded.last_played_at ELSE COALESCE(music_track_state.last_played_at, '') END,
            updated_at = excluded.updated_at
        `
        )
        .run(row.id, progressApplied ? positionMs : Number(current?.position_ms || 0), progressApplied ? durationMs : Number(current?.duration_ms || row.duration_ms || 0),
          Number(current?.play_count || 0) + (playedApplied ? 1 : 0), playedApplied ? now : "", now,
          progressApplied ? 1 : 0, progressApplied ? 1 : 0, playedApplied ? 1 : 0, playedApplied ? 1 : 0);
      publishTrackPages(database, {
        filtered: false, played: playedApplied || !current || current.no_history, priority: !current || current.can_move,
        rediscover: playedApplied || Boolean(current?.rediscover)
      });
      return { track: publicTrack(trackRow(database, row.id), { detail: true }), progressApplied, playedApplied };
    }, result => Boolean(result?.track && (result.progressApplied || result.playedApplied)));
    if (outcome?.error) throw outcome.error;
    return outcome;
  }

  function toggleFavorite(trackId, body = {}) {
    return mutate((database) => {
      const row = database.prepare("SELECT id, duration_ms FROM music_tracks WHERE id = ? AND status = 'ok'").get(trackId);
      if (!row) return null;
      const current = database.prepare("SELECT favorite FROM music_track_state WHERE track_id = ?").get(row.id);
      const favorite = Object.prototype.hasOwnProperty.call(body, "favorite") ? Boolean(body.favorite) : !Boolean(current?.favorite);
      const now = new Date().toISOString();
      database
        .prepare(
          `
          INSERT INTO music_track_state (track_id, favorite, position_ms, duration_ms, play_count, last_played_at, updated_at)
          VALUES (?, ?, 0, ?, 0, '', ?)
          ON CONFLICT(track_id) DO UPDATE SET
            favorite = excluded.favorite,
            updated_at = excluded.updated_at
        `
        )
        .run(row.id, favorite ? 1 : 0, Number(row.duration_ms || 0), now);
      publishTrackPages(database);
      return publicTrack(trackRow(database, row.id), { detail: true });
    });
  }

  function setRating(trackId, body = {}) {
    return mutate((database) => {
      const row = database.prepare("SELECT id, duration_ms FROM music_tracks WHERE id = ? AND status = 'ok'").get(trackId);
      if (!row) return null;
      const rating = clampInt(body.rating ?? body.stars ?? body.value, 0, 0, 5);
      const now = new Date().toISOString();
      database
        .prepare(
          `
          INSERT INTO music_track_state (track_id, favorite, rating, position_ms, duration_ms, play_count, last_played_at, updated_at)
          VALUES (?, 0, ?, 0, ?, 0, '', ?)
          ON CONFLICT(track_id) DO UPDATE SET
            rating = excluded.rating,
            updated_at = excluded.updated_at
        `
        )
        .run(row.id, rating, Number(row.duration_ms || 0), now);
      publishTrackPages(database);
      return publicTrack(trackRow(database, row.id), { detail: true });
    });
  }

  function listHistory(urlOrOptions = {}) {
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const limit = clampInt(params.get("limit"), 100, 1, MAX_LIMIT);
    const database = catalogueDatabase();
    const rows = readMusicHistoryRows(database, limit);
    return {
      tracks: rows.map(publicTrack),
      total: rows.length,
      limit,
      summary: readSummary(database),
      artists: artistFacet(database),
      albums: albumFacet(database),
      genres: genreFacet(database)
    };
  }

  function clearHistory() {
    mutate((database) => {
      const result = database.prepare(`
        UPDATE music_track_state
        SET last_played_at = '', play_count = 0, updated_at = ?
        WHERE COALESCE(last_played_at, '') <> '' OR COALESCE(play_count, 0) > 0
      `).run(new Date().toISOString());
      if (result.changes) publishTrackPages(database, { filtered: false });
    });
    return { ok: true };
  }

  function listPlaylists() {
    const database = dbOrOpen();
    // Count each membership range before grouping so the outer aggregate
    // only processes playlist rows. SUM preserves the original group count.
    const rows = database
      .prepare(
        `
        SELECT p.*, SUM((
          SELECT COUNT(i.track_id)
          FROM music_playlist_items i
          WHERE i.playlist_id = p.id
        )) AS track_count
        FROM music_playlists p
        GROUP BY p.id
        ORDER BY p.updated_at DESC, p.created_at DESC
      `
      )
      .all();
    return { playlists: rows.map(publicPlaylist), total: rows.length };
  }

  function listSmartPlaylists() {
    const database = catalogueDatabase();
    const counts = smartMixListCounts(database);
    const smartPlaylists = SMART_MIXES.map((mix) => publicSmartPlaylist(mix,
      counts.has(mix.id) ? counts.get(mix.id) : smartMixCount(database, mix)));
    return {
      smartPlaylists,
      total: smartPlaylists.length,
      summary: readSummary(database)
    };
  }

  function smartPlaylistDetail(smartPlaylistId, urlOrOptions = {}) {
    const mix = findSmartMix(smartPlaylistId);
    if (!mix) return null;
    const params = urlOrOptions?.searchParams || new URLSearchParams();
    const limit = clampInt(params.get("limit"), mix.limit || DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = clampInt(params.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const database = dbOrOpen();
    const ownsSnapshot = !database.isTransaction;
    if (ownsSnapshot) database.exec("SAVEPOINT music_smart_playlist_page");
    try {
      const scanRevision = pageCatalogueRevision(database, ownsSnapshot);
      return readSmartPlaylistDetail(database, mix, limit, offset, scanRevision, ownsSnapshot);
    } finally {
      if (ownsSnapshot) database.exec("RELEASE music_smart_playlist_page");
    }
  }

  function canDriveSmartPlaylistFromState(database, mix, condition) {
    try {
      if (!trackCountBoundsPageRows(database) || database.prepare(`SELECT 1 FROM temp.sqlite_schema
        WHERE name COLLATE NOCASE IN ('music_tracks', 'music_track_state', 'music_artists', 'music_albums') LIMIT 1`).get()) return false;
      const sample = database.prepare("SELECT COUNT(*) AS count FROM (SELECT 1 FROM music_track_state LIMIT 1025)").get();
      if (!Number.isInteger(sample?.count) || sample.count > 1024) return false;
      // Each eligible mix excludes absent state. An unambiguous state sort key
      // also keeps ties from depending on which table drives the native plan.
      const order = database.prepare(`SELECT COUNT(*) AS count, COUNT(DISTINCT ${mix.uniqueStateOrder}) AS order_keys
        FROM music_track_state s WHERE ${condition.where}`).get(...condition.args);
      return Number.isInteger(order?.count) && order.count === order.order_keys;
    } catch {
      return false;
    }
  }

  function readSmartPlaylistDetail(database, mix, limit, offset, scanRevision, ownsSnapshot) {
    const condition = smartMixCondition(mix);
    const where = `WHERE t.status = 'ok' AND ${condition.where}`;
    const countFrom = smartMixRequiresState(mix)
      ? "music_track_state s CROSS JOIN music_tracks t ON t.id = s.track_id"
      : isMetadataOnlySmartMix(mix)
        ? "music_tracks t"
        : "music_tracks t LEFT JOIN music_track_state s ON s.track_id = t.id";
    const newestPage = mix.id === "newest" && countFrom === "music_tracks t" && !condition.args.length
      && ownsSnapshot ? readDenseNewestMixPage(database, where, mix.order, limit, offset,
        () => prepareSmartPlaylistPage(database, where, mix.order, false), trackCountBoundsPageRows)
      : null;
    const total = newestPage?.total ?? (database.prepare(`SELECT COUNT(*) AS count FROM ${countFrom} ${where}`).get(...condition.args)?.count || 0);
    const qualifyState = ownsSnapshot && Boolean(mix.uniqueStateOrder);
    const sparseState = qualifyState && canDriveSmartPlaylistFromState(database, mix, condition);
    const rows = newestPage?.rows ?? (newestPage?.original ?? prepareSmartPlaylistPage(database, where, mix.order, sparseState))
      .all(...condition.args, limit, offset);
    return {
      smartPlaylist: publicSmartPlaylist(mix, total),
      catalogueRevision: trackPageRevision(database, scanRevision, total, mix),
      tracks: rows.map(publicTrack),
      total: Number(total || 0),
      limit,
      offset,
      hasMore: offset + rows.length < Number(total || 0),
      summary: readSummary(database),
      artists: artistFacet(database),
      albums: albumFacet(database),
      genres: genreFacet(database)
    };
  }

  function prepareSmartPlaylistPage(database, where, order, sparseState) {
    const pageFrom = sparseState ? "music_track_state s CROSS JOIN music_tracks t ON t.id = s.track_id" : "music_tracks t";
    const stateJoin = sparseState ? "" : "LEFT JOIN music_track_state s ON s.track_id = t.id";
    return prepareTrackList(database, `
      SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name, al.title AS album_name, al.cover_path,
             s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms,
             s.play_count, s.last_played_at
      FROM ${pageFrom}
      LEFT JOIN music_artists a ON a.id = t.artist_id
      LEFT JOIN music_albums al ON al.id = t.album_id
      ${stateJoin}
      ${where}
      ORDER BY ${order}
      LIMIT ? OFFSET ?
    `);
  }

  function createPlaylist(input = {}, { accountId } = {}) {
    const name = String(typeof input === "string" ? input : input.name || "").trim().slice(0, 80);
    if (!name) throw httpError(400, "歌单名称不能为空");
    const description = String(input.description || "").trim().slice(0, 300);
    const trackIds = playlistTrackIdsFromInput(input);
    const key = input.idempotencyKey;
    if (key !== undefined) validatePlaylistCreationKey(key);
    const owner = playlistCreationOwner(accountId);
    const requestHash = key ? crypto.createHash("sha256").update(JSON.stringify([name, description, trackIds])).digest("hex") : "";
    return mutate((database) => {
      if (key) {
        const receipt = database.prepare("SELECT request_hash, playlist_id FROM music_playlist_creation_receipts WHERE owner = ? AND idempotency_key = ?").get(owner, key);
        if (receipt) {
          if (receipt.request_hash !== requestHash) throw httpError(409, "歌单创建请求已用于其他内容");
          const playlist = playlistDetail(receipt.playlist_id);
          if (!playlist) throw httpError(409, "此请求创建的歌单已删除，请重新创建");
          return playlist;
        }
      }
      const now = new Date().toISOString();
      const id = hashText(`playlist:${now}:${name}:${crypto.randomBytes(8).toString("hex")}`).slice(0, 20);
      const insertPlaylist = database.prepare("INSERT INTO music_playlists (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
      const insertItem = database.prepare("INSERT OR IGNORE INTO music_playlist_items (playlist_id, track_id, sort_order, added_at) VALUES (?, ?, ?, ?)");
      const findTrack = database.prepare("SELECT id FROM music_tracks WHERE id = ? AND status = 'ok'");
      let addedTracks = 0;
      insertPlaylist.run(id, name, description, now, now);
      for (const trackId of trackIds) {
        const track = findTrack.get(trackId);
        if (!track?.id) continue;
        addedTracks += 1;
        insertItem.run(id, track.id, addedTracks, now);
      }
      if (trackIds.length && !addedTracks) throw httpError(400, "没有可加入歌单的歌曲");
      if (key) {
        database.prepare("INSERT INTO music_playlist_creation_receipts (owner, idempotency_key, request_hash, playlist_id) VALUES (?, ?, ?, ?)").run(owner, key, requestHash, id);
      }
      return playlistDetail(id);
    });
  }

  function playlistCreationReceipt(key, { accountId } = {}) {
    validatePlaylistCreationKey(key);
    const current = db;
    if (!current && !fs.existsSync(dbPath)) throw httpError(404, "暂未找到歌单创建回执");
    // A receipt can be the first request after restart, including for a legacy database.
    const reader = current || new DatabaseSync(dbPath, { readOnly: true });
    try {
      if (!current && !reader.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'music_playlist_creation_receipts'").get()) {
        throw httpError(404, "暂未找到歌单创建回执");
      }
      const row = reader.prepare(`
        SELECT p.*, r.*, (
          SELECT COUNT(*) FROM music_playlist_items AS i
          JOIN music_tracks AS t ON t.id = i.track_id AND t.status = 'ok'
          WHERE i.playlist_id = p.id
        ) AS track_count
        FROM music_playlist_creation_receipts AS r
        LEFT JOIN music_playlists AS p ON p.id = r.playlist_id
        WHERE r.owner = ? AND r.idempotency_key = ?
      `).get(playlistCreationOwner(accountId), key);
      if (!row) throw httpError(404, "暂未找到歌单创建回执");
      if (!row.id) throw httpError(410, "此请求创建的歌单已删除，请重新创建");
      const result = { playlist: publicPlaylist(row) };
      // Older keyed-creation tables lack this column. The row still supports a cold read.
      if (row.import_summary_json) {
        const { matched, missing, total } = JSON.parse(row.import_summary_json);
        result.importSummary = { matched, missing, total };
      }
      return result;
    } finally {
      if (!current) reader.close();
    }
  }

  function updatePlaylist(playlistId, input = {}) {
    const updated = mutate((database) => {
      const row = database.prepare("SELECT * FROM music_playlists WHERE id = ?").get(playlistId);
      if (!row) return false;
      const name = String(input.name ?? row.name ?? "").trim().slice(0, 80);
      if (!name) throw httpError(400, "歌单名称不能为空");
      const description = String(input.description ?? row.description ?? "").trim().slice(0, 300);
      database
        .prepare("UPDATE music_playlists SET name = ?, description = ?, updated_at = ? WHERE id = ?")
        .run(name, description, new Date().toISOString(), playlistId);
      return playlistDetail(playlistId);
    });
    return updated || null;
  }

  function replayM3uImport(database, { owner, key, requestHash, source }) {
    const receipt = database.prepare(`
      SELECT request_hash, playlist_id, import_summary_json
      FROM music_playlist_creation_receipts WHERE owner = ? AND idempotency_key = ?
    `).get(owner, key);
    if (!receipt) return null;
    if (receipt.request_hash !== requestHash) throw httpError(409, "歌单创建请求已用于其他内容");
    const detail = playlistDetail(receipt.playlist_id);
    if (!detail) throw httpError(409, "此请求创建的歌单已删除，请重新创建");
    return { ...detail, importSummary: { source, ...JSON.parse(receipt.import_summary_json) } };
  }

  function importM3uPlaylist(input = {}, { accountId } = {}) {
    const key = input.idempotencyKey;
    if (key !== undefined) validatePlaylistCreationKey(key);
    const requestedName = String(input.name || "").trim().slice(0, 80);
    const description = String(input.description || "M3U 导入").trim().slice(0, 300);
    let intent;
    if (key) {
      const source = describeM3uInput(input);
      // Fingerprint the submitted source so replay does not reopen a moved or edited file.
      const requestHash = `m3u:${crypto.createHash("sha256").update(JSON.stringify([
        source.source, source.content ?? null, requestedName, description
      ])).digest("hex")}`;
      intent = { owner: playlistCreationOwner(accountId), key, requestHash, source: source.source };
      const replay = replayM3uImport(dbOrOpen(), intent);
      if (replay) return replay;
    }
    let source, parsed;
    try {
      source = readM3uInput(input);
      parsed = parseM3u(source.content);
      if (!parsed.entries.length) throw httpError(400, "M3U 文件里没有可导入的歌曲路径");
    } catch (error) {
      // The file can disappear just after another writer commits the same import.
      const replay = intent && replayM3uImport(dbOrOpen(), intent);
      if (replay) return replay;
      throw error;
    }
    const now = new Date().toISOString();
    const name = (requestedName || parsed.name || source.name || "导入歌单").slice(0, 80);
    const id = hashText(`playlist:${now}:${name}:${crypto.randomBytes(8).toString("hex")}`).slice(0, 20);
    return mutate((database) => {
      if (intent) {
        const replay = replayM3uImport(database, intent);
        if (replay) return replay;
      }
      const matcher = createM3uTrackMatcher(database, parsed.entries, source.baseDir);
      const matched = [];
      const missing = [];
      const seenTrackIds = new Set();
      for (const entry of parsed.entries) {
        const match = matcher.match(entry, source.baseDir);
        if (match?.id && !seenTrackIds.has(match.id)) {
          seenTrackIds.add(match.id);
          matched.push(match.id);
        } else {
          missing.push(entry);
        }
      }
      if (!matched.length) throw httpError(400, "没有匹配到音乐库里的歌曲");
      const insertPlaylist = database.prepare("INSERT INTO music_playlists (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
      const insertItem = database.prepare("INSERT OR IGNORE INTO music_playlist_items (playlist_id, track_id, sort_order, added_at) VALUES (?, ?, ?, ?)");
      insertPlaylist.run(id, name, description, now, now);
      matched.forEach((trackId, index) => insertItem.run(id, trackId, index + 1, now));
      const summary = {
        matched: matched.length,
        missing: missing.length,
        total: parsed.entries.length,
        missingEntries: missing.slice(0, 20)
      };
      if (intent) {
        database.prepare(`
          INSERT INTO music_playlist_creation_receipts (owner, idempotency_key, request_hash, playlist_id, import_summary_json)
          VALUES (?, ?, ?, ?, ?)
        `).run(intent.owner, intent.key, intent.requestHash, id, JSON.stringify(summary));
      }
      return { ...playlistDetail(id), importSummary: { source: source.source, ...summary } };
    });
  }

  function playlistDetail(playlistId) {
    const database = catalogueDatabase();
    const row = database.prepare("SELECT * FROM music_playlists WHERE id = ?").get(playlistId);
    if (!row) return null;
    const tracks = prepareTrackList(database,
        `
        SELECT ${TRACK_LIST_COLUMNS}, a.name AS artist_name, al.title AS album_name, al.cover_path,
               s.favorite, s.rating, s.position_ms, s.duration_ms AS state_duration_ms,
               s.play_count, s.last_played_at,
               i.sort_order, i.added_at
        FROM music_playlist_items i
        JOIN music_tracks t ON t.id = i.track_id
        LEFT JOIN music_artists a ON a.id = t.artist_id
        LEFT JOIN music_albums al ON al.id = t.album_id
        LEFT JOIN music_track_state s ON s.track_id = t.id
        WHERE i.playlist_id = ? AND t.status = 'ok'
        ORDER BY i.sort_order ASC, i.added_at ASC
      `
      )
      .all(row.id)
      .map(publicTrack);
    return {
      playlist: publicPlaylist({ ...row, track_count: tracks.length }),
      tracks,
      total: tracks.length,
      summary: readSummary(database),
      artists: artistFacet(database),
      albums: albumFacet(database),
      genres: genreFacet(database)
    };
  }

  function playlistM3u(playlistId, options = {}) {
    const database = dbOrOpen();
    const row = database.prepare("SELECT * FROM music_playlists WHERE id = ?").get(playlistId);
    if (!row) return null;
    const mode = String(options.pathMode || options.path || "").trim().toLowerCase() === "relative" ? "relative" : "absolute";
    const tracks = database
      .prepare(
        `
        SELECT t.title, t.display_artist, t.duration_ms, t.source_path, t.relative_path, t.file_name,
               i.sort_order, i.added_at
        FROM music_playlist_items i
        JOIN music_tracks t ON t.id = i.track_id
        WHERE i.playlist_id = ? AND t.status = 'ok'
        ORDER BY i.sort_order ASC, i.added_at ASC
      `
      )
      .all(row.id);
    return {
      fileName: `${safePlaylistFileName(row.name)}.m3u8`,
      content: formatM3uPlaylist(row, tracks, mode),
      trackCount: tracks.length,
      pathMode: mode
    };
  }

  // A playlist receipt changes neither catalogue metadata nor listening state.
  // Keep the existing summary lifetime and publication checks for those writes.
  function deletePlaylist(playlistId) {
    const deleted = mutate((database) => {
      const row = database.prepare("SELECT id FROM music_playlists WHERE id = ?").get(playlistId);
      if (!row) return false;
      database.prepare("DELETE FROM music_playlist_items WHERE playlist_id = ?").run(playlistId);
      database.prepare("DELETE FROM music_playlists WHERE id = ?").run(playlistId);
      return true;
    }, false);
    return deleted ? { ok: true } : null;
  }

  function addToPlaylist(playlistId, trackId, { receiptOnly = false } = {}) {
    const added = mutate((database) => {
      const playlist = database.prepare("SELECT id FROM music_playlists WHERE id = ?").get(playlistId);
      if (!playlist) return false;
      const track = database.prepare("SELECT id FROM music_tracks WHERE id = ? AND status = 'ok'").get(trackId);
      if (!track) throw httpError(404, "歌曲不存在");
      const now = new Date().toISOString();
      const nextOrder = Number(database.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS value FROM music_playlist_items WHERE playlist_id = ?").get(playlistId)?.value || 1);
      database
        .prepare("INSERT OR IGNORE INTO music_playlist_items (playlist_id, track_id, sort_order, added_at) VALUES (?, ?, ?, ?)")
        .run(playlistId, track.id, nextOrder, now);
      database.prepare("UPDATE music_playlists SET updated_at = ? WHERE id = ?").run(now, playlistId);
      return receiptOnly ? { ok: true } : playlistDetail(playlistId);
    }, !receiptOnly);
    return added || null;
  }

  function playlistBatchTrackIds(trackIds, action) {
    if (!Array.isArray(trackIds) || !trackIds.length || trackIds.some(id => typeof id !== "string" || !id.trim())) {
      throw httpError(400, "缺少有效的歌曲 ID");
    }
    const requested = new Set(trackIds.map(id => id.trim()));
    if (requested.size > MAX_LIMIT) throw httpError(400, `每次最多${action} ${MAX_LIMIT} 首歌曲`);
    return requested;
  }

  function addTracksToPlaylist(playlistId, trackIds) {
    const requested = playlistBatchTrackIds(trackIds, "加入");
    return mutate((database) => {
      const playlist = database.prepare("SELECT id FROM music_playlists WHERE id = ?").get(playlistId);
      if (!playlist) return null;
      const findItem = database.prepare("SELECT 1 FROM music_playlist_items WHERE playlist_id = ? AND track_id = ?");
      const findTrack = database.prepare("SELECT 1 FROM music_tracks WHERE id = ? AND status = 'ok'");
      const receipt = { ok: true, addedCount: 0, alreadyPresentCount: 0, unavailableCount: 0 };
      const available = [];
      for (const id of requested) {
        if (findItem.get(playlistId, id)) {
          receipt.alreadyPresentCount += 1;
        } else if (!findTrack.get(id)) {
          receipt.unavailableCount += 1;
        } else {
          available.push(id);
        }
      }
      if (!available.length) return receipt;

      const order = database.prepare(`
        SELECT typeof(MAX(sort_order)) AS type, CAST(MAX(0, COALESCE(MAX(sort_order), 0)) AS INTEGER) AS value
        FROM music_playlist_items WHERE playlist_id = ?
      `);
      order.setReadBigInts(true);
      const last = order.get(playlistId);
      let lastOrder = last.value;
      // Preserve legacy text/blob ordering and keep the resulting positions safe for playlist readers.
      if (last.type === "text" || last.type === "blob" || lastOrder + BigInt(available.length) > BigInt(Number.MAX_SAFE_INTEGER)) {
        database.prepare(`
          WITH ranked AS MATERIALIZED (
            SELECT track_id, ROW_NUMBER() OVER (ORDER BY sort_order, added_at, track_id) AS position
            FROM music_playlist_items WHERE playlist_id = ?
          )
          UPDATE music_playlist_items SET sort_order = (SELECT position FROM ranked WHERE ranked.track_id = music_playlist_items.track_id)
          WHERE playlist_id = ?
        `).run(playlistId, playlistId);
        lastOrder = order.get(playlistId).value;
      }
      const insert = database.prepare("INSERT INTO music_playlist_items (playlist_id, track_id, sort_order, added_at) VALUES (?, ?, ?, ?)");
      const now = new Date().toISOString();
      for (const id of available) {
        lastOrder += 1n;
        insert.run(playlistId, id, lastOrder, now);
      }
      database.prepare("UPDATE music_playlists SET updated_at = ? WHERE id = ?").run(now, playlistId);
      receipt.addedCount = available.length;
      return receipt;
    }, false);
  }

  function removeFromPlaylist(playlistId, trackId, { receiptOnly = false } = {}) {
    const removed = mutate((database) => {
      const playlist = database.prepare("SELECT id FROM music_playlists WHERE id = ?").get(playlistId);
      if (!playlist) return false;
      database.prepare("DELETE FROM music_playlist_items WHERE playlist_id = ? AND track_id = ?").run(playlistId, trackId);
      database.prepare("UPDATE music_playlists SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), playlistId);
      return receiptOnly ? { ok: true } : playlistDetail(playlistId);
    }, !receiptOnly);
    return removed || null;
  }

  function removeTracksFromPlaylist(playlistId, trackIds) {
    const requested = playlistBatchTrackIds(trackIds, "移出");
    return mutate((database) => {
      const playlist = database.prepare("SELECT id FROM music_playlists WHERE id = ?").get(playlistId);
      if (!playlist) return null;
      const remove = database.prepare("DELETE FROM music_playlist_items WHERE playlist_id = ? AND track_id = ?");
      let removedCount = 0;
      for (const trackId of requested) removedCount += remove.run(playlistId, trackId).changes;
      if (removedCount) database.prepare("UPDATE music_playlists SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), playlistId);
      return { ok: true, removedCount, alreadyAbsentCount: requested.size - removedCount };
    }, false);
  }

  function reorderPlaylist(playlistId, input = {}, { receiptOnly = false } = {}) {
    const reordered = mutate((database) => {
      const playlist = database.prepare("SELECT * FROM music_playlists WHERE id = ?").get(playlistId);
      if (!playlist) return false;
      // Imported playlists and playlists grown by individual adds can exceed
      // the batch creation limit. The order route already bounds its body size.
      const requested = playlistTrackIdsFromInput(input, { limit: Infinity });
      if (!requested.length) throw httpError(400, "缺少歌曲排序");
      // Keep unavailable items in storage. The Web receipt needs only the IDs
      // playlistDetail would display, from the same transaction as the reorder.
      const availability = receiptOnly
        ? ", EXISTS(SELECT 1 FROM music_tracks t WHERE t.id = music_playlist_items.track_id AND t.status = 'ok') AS available" : "";
      const existingRows = database
        .prepare(
          `
          SELECT track_id,
                 CASE WHEN typeof(sort_order) = 'integer' AND sort_order BETWEEN 1 AND 9007199254740991
                      THEN sort_order END AS current_order${availability}
          FROM music_playlist_items
          WHERE playlist_id = ?
          ORDER BY sort_order ASC, added_at ASC
        `
        )
        .all(playlistId);
      const existing = new Map();
      for (const row of existingRows) existing.set(row.track_id, row);
      const nextOrder = requested.filter(trackId => existing.has(trackId));
      if (!nextOrder.length) throw httpError(400, "没有可排序的歌曲");
      const orderedSet = new Set(nextOrder);
      for (const trackId of existing.keys()) if (!orderedSet.has(trackId)) nextOrder.push(trackId);
      const now = new Date().toISOString();
      const updateItem = database.prepare("UPDATE music_playlist_items SET sort_order = ? WHERE playlist_id = ? AND track_id = ?");
      // Read and update under the same write transaction. Invalid legacy order
      // values still normalize, without decoding unsafe SQLite integers in JS.
      nextOrder.forEach((trackId, index) => {
        if (existing.get(trackId).current_order !== index + 1) updateItem.run(index + 1, playlistId, trackId);
      });
      database.prepare("UPDATE music_playlists SET updated_at = ? WHERE id = ?").run(now, playlistId);
      if (receiptOnly) {
        const trackIds = nextOrder.filter(id => existing.get(id).available);
        return { playlist: publicPlaylist({ ...playlist, updated_at: now, track_count: trackIds.length }), trackIds, total: trackIds.length };
      }
      return playlistDetail(playlistId);
    }, !receiptOnly);
    return reordered || null;
  }

  function trackFile(trackId) {
    const row = dbOrOpen().prepare("SELECT id, source_path, ext FROM music_tracks WHERE id = ? AND status = 'ok'").get(trackId);
    if (!row?.source_path) return null;
    return safeStoredFile(row.source_path, "audio", row.id);
  }

  function coverFile(albumId) {
    const row = dbOrOpen().prepare("SELECT id, cover_path FROM music_albums WHERE id = ?").get(albumId);
    if (!row?.cover_path) return null;
    return safeStoredFile(row.cover_path, "image", row.id);
  }

  function coverFileAsync(albumId) {
    const database = dbOrOpen();
    const query = "SELECT id, cover_path, updated_at FROM music_albums WHERE id = ?";
    const row = database.prepare(query).get(albumId);
    if (!row?.cover_path) return Promise.resolve(null);
    const stamp = value => JSON.stringify([value?.id, value?.cover_path, value?.updated_at]);
    const key = stamp(row), previous = coverFileTasks.get(key);
    if (previous?.database === database) return previous.promise;
    const isCurrentSource = () => db === database && stamp(database.prepare(query).get(albumId)) === key;
    const promise = (async () => {
      const file = await safeStoredFileAsync(row.cover_path, "image", row.id, { statFile: options.coverStatFile });
      return file && isCurrentSource() ? { ...file, isCurrentSource } : null;
    })();
    const task = { database, promise };
    coverFileTasks.set(key, task);
    const settled = () => { if (coverFileTasks.get(key) === task) coverFileTasks.delete(key); };
    promise.then(settled, settled);
    return promise;
  }

  function dbOrOpen() {
    return database();
  }

  async function start() {
    if (scanStop) throw httpError(503, "音乐服务正在停止");
    database();
    await scanService.start();
  }

  function beginStop() {
    return scanStop ??= scanService.stop();
  }

  async function stop() {
    try { await beginStop(); }
    finally {
      scanStop = null;
      invalidate();
    }
  }

  return {
    beginStop,
    coverFile,
    coverFileAsync,
    dbPath,
    facets,
    report,
    suggest,
    invalidate,
    addToPlaylist,
    addTracksToPlaylist,
    clearHistory,
    createPlaylist,
    deletePlaylist,
    listHistory,
    searchLyrics,
    listAlbums,
    listArtists,
    listPlaylists,
    listSmartPlaylists,
    listTracks,
    importM3uPlaylist,
    playlistCreationReceipt,
    playlistDetail,
    playlistM3u,
    progressClock,
    claimProgressSession,
    reorderPlaylist,
    removeFromPlaylist,
    removeTracksFromPlaylist,
    saveProgress,
    saveProgressOutcome,
    scan: scanService.scan,
    scanDiagnostics: scanService.diagnostics,
    smartPlaylistDetail,
    start,
    stop,
    setRating,
    summary,
    toggleFavorite,
    trackDetail,
    trackFile,
    updatePlaylist
  };
}

function mergeSuggestionEntities(primary = [], secondary = [], limit = 5) {
  const result = [];
  const seen = new Set();
  for (const item of [...primary, ...secondary]) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
    if (result.length >= limit) break;
  }
  return result;
}

function decorateTrackSearchMatch(track, query, context) {
  if (!track || !query) return track;
  return {
    ...track,
    searchMatch: buildEntitySearchMatch({
      title: track.title,
      artist: track.artist,
      album: track.album,
      fileName: track.fileName
    }, query, context)
  };
}

function decorateArtistSearchMatch(artist, query, context) {
  if (!artist || !query) return artist;
  return {
    ...artist,
    searchMatch: buildEntitySearchMatch({ name: artist.name }, query, context)
  };
}

function decorateAlbumSearchMatch(album, query, context) {
  if (!album || !query) return album;
  return {
    ...album,
    searchMatch: buildEntitySearchMatch({ title: album.title, artist: album.artistName }, query, context)
  };
}

function buildEntitySearchMatch(fields, query, context) {
  const scores = {};
  const highlights = {};
  let field = "";
  let score = 0;
  for (const [name, value] of Object.entries(fields || {})) {
    const match = musicSearchValueMatch(value, query, context);
    scores[name] = match.score;
    highlights[name] = match.highlights;
    if (match.score > score) {
      field = name;
      score = match.score;
    }
  }
  return { field, score, scores, highlights };
}
