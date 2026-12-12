import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { types } from "node:util";
import {
  GALLERY_METADATA_CLOCK_CONTRACT_SQL,
  GALLERY_METADATA_CLOCK_TABLE,
  galleryMetadataClockKinds,
  trustedGalleryMetadataClockKinds,
  validGalleryMetadataClock
} from "../../../../lib/gallery-metadata-revision.js";

const movieListTextColumns = new Set(("media_id category movie_title douban_id douban_url douban_title original_title aka_json official_site year "
  + "rating_stars_json rating_better_than_json directors_json writers_json genres_json actors_json countries_json languages_json pubdate "
  + "release_dates_json episode_duration durations_json imdb_id info_json json_ld_json summary cover_url cover_mime source detail_source status error fetched_at updated_at").split(" "));
const movieListOtherColumns = { rating: "REAL", rating_count: "INTEGER", season_count: "INTEGER", episode_count: "INTEGER", cover_blob: "BLOB", cover_bytes: "INTEGER" };
const movieListHeadColumns = new Set("media_id status movie_title douban_title aka_json year rating rating_count genres_json season_count episode_count episode_duration info_json json_ld_json updated_at cover_blob".split(" "));
const coverResponseColumns = new Set(["status", "cover_mime", "cover_blob"]);
const movieCoverEvidenceColumns = new Set(["season_count", "episode_count", "episode_duration", "info_json", "json_ld_json"]);

function safeJsonArray(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeJsonObject(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function positiveEpisodeCount(value) {
  if (typeof value !== "string" && typeof value !== "number") return false;
  const match = /^(?:共\s*)?(\d+)(?:\.0+)?\s*(?:集|季|episodes?|seasons?)?$/iu.exec(String(value).trim());
  const count = match ? Number(match[1]) : 0;
  return Number.isSafeInteger(count) && count > 0;
}

function positiveEpisodeDuration(value) {
  if (typeof value !== "string" && typeof value !== "number") return false;
  const text = String(value).trim();
  const positiveFinite = value => Number.isFinite(value) && value > 0;
  if (/^\d+(?:\.\d+)?$/u.test(text)) return positiveFinite(Number(text));
  const iso = /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/iu.exec(text);
  if (iso) return positiveFinite(Number(iso[1] || 0) * 3600 + Number(iso[2] || 0) * 60 + Number(iso[3] || 0));
  const clock = /^(\d+):([0-5]\d):([0-5]\d)$/u.exec(text);
  if (clock) return positiveFinite(Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]));
  const unit = /^(?:约\s*)?(\d+(?:\.\d+)?)\s*(分钟|小时|秒钟|分|秒|hours?|hrs?|minutes?|mins?|seconds?|secs?)$/iu.exec(text);
  if (!unit) return false;
  const scale = /^(?:小时|hours?|hrs?)$/iu.test(unit[2]) ? 3600 : /^(?:分钟|分|minutes?|mins?)$/iu.test(unit[2]) ? 60 : 1;
  return positiveFinite(Number(unit[1]) * scale);
}

function jsonLdHasTvType(value) {
  let parsed;
  try { parsed = typeof value === "string" ? JSON.parse(value) : value; } catch { return false; }
  const pending = [parsed];
  const seen = new Set();
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    if (Array.isArray(node)) { pending.push(...node); continue; }
    const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
    if (types.some(type => typeof type === "string" && /^(?:https?:\/\/schema\.org\/)?TV(?:Series|Season|Episode)$/iu.test(type.trim()))) return true;
    if (node["@graph"]) pending.push(node["@graph"]);
  }
  return false;
}

// Publication guard only: retain the source record and its local classification.
// A title/year mismatch alone is not proof that a movie is actually television.
function movieMetadataHasTvEvidence(row) {
  if (!row) return false;
  const info = safeJsonObject(row.info_json);
  return positiveEpisodeCount(row.episode_count) || positiveEpisodeCount(row.season_count)
    || positiveEpisodeDuration(row.episode_duration)
    || positiveEpisodeCount(info["集数"]) || positiveEpisodeCount(info["季数"])
    || positiveEpisodeDuration(info["单集片长"])
    || jsonLdHasTvType(row.json_ld_json);
}

export function createGalleryMetadataService({
  createId,
  getImageGalleryDb,
  notFound
}) {
  const metadataProjections = new WeakMap();
  const coverProjections = new WeakMap();
  const listRevisions = new WeakMap();
  const revisionRealm = randomUUID();
  let connectionSequence = 0;
  let unavailableSequence = 0;
  const bulkFailureEpochs = { movie: 0, tv: 0 };
  let movieListReadSequence = 0;

  function readWithFinalizedRecovery(db, states, read) {
    try {
      return read();
    } catch (error) {
      // A reopened native connection keeps its object identity but finalizes
      // prior statements. Ordinary errors, closed DBs and facades keep their
      // existing fallback; a second failure propagates to the caller.
      if (error.code !== "ERR_INVALID_STATE" || !(db instanceof DatabaseSync)
        || types.isProxy(db) || db.isOpen !== true) throw error;
      states.delete(db);
      return read();
    }
  }

  function listRevision(mode = "media") {
    try {
      const db = getImageGalleryDb();
      return readWithFinalizedRecovery(db, listRevisions, () => readListRevision(db, mode));
    } catch {
      // A failed source probe must never authorize an append to an older page.
      return JSON.stringify([revisionRealm, "unavailable", ++unavailableSequence]);
    }
  }

  function readListRevision(db, mode) {
    let state = listRevisions.get(db);
    if (!state) {
      state = {
        identity: ++connectionSequence,
        schemaChanges: db.prepare("PRAGMA schema_version"),
        contract: db.prepare(GALLERY_METADATA_CLOCK_CONTRACT_SQL),
        schemaVersion: null,
        trustedKinds: new Set()
      };
      listRevisions.set(db, state);
    }
    const schemaVersion = state.schemaChanges.get().schema_version;
    if (schemaVersion !== state.schemaVersion) {
      // Schema changes can remove or replace a trigger under its original
      // name. Trust its complete contract, rather than just its presence.
      state.trustedKinds = trustedGalleryMetadataClockKinds(state.contract.all());
      state.schemaVersion = schemaVersion;
    }
    const kinds = galleryMetadataClockKinds(mode);
    const failureEpochs = kinds.map(kind => bulkFailureEpochs[kind]);
    if (kinds.every(kind => state.trustedKinds.has(kind))) {
      state.clock ||= db.prepare(`SELECT epoch, revision FROM ${GALLERY_METADATA_CLOCK_TABLE} WHERE kind = ?`);
      const clocks = kinds.map(kind => state.clock.get(kind));
      if (clocks.every(validGalleryMetadataClock)) {
        return JSON.stringify([revisionRealm, state.identity, schemaVersion, kinds, clocks, failureEpochs]);
      }
    }
    state.localChanges ||= db.prepare("SELECT total_changes() AS changes");
    state.externalChanges ||= db.prepare("PRAGMA data_version");
    return JSON.stringify([revisionRealm, state.identity, schemaVersion, "fallback",
      state.localChanges.get().changes, state.externalChanges.get().data_version, failureEpochs]);
  }

  function metadataStatement(table, forPublication = false, pointKey = "", db = getImageGalleryDb()) {
    let state = metadataProjections.get(db);
    if (!state) {
      state = { schemaVersion: db.prepare("PRAGMA schema_version"), version: null, tables: new Map() };
      metadataProjections.set(db, state);
    }
    const version = state.schemaVersion.get().schema_version;
    if (version !== state.version) {
      state.tables.clear();
      state.version = version;
    }
    const quote = name => `"${String(name).replaceAll('"', '""')}"`;
    let tableProjection = state.tables.get(table);
    if (!tableProjection) {
      const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all().map(row => row.name);
      tableProjection = { columns, rows: null, publication: null };
    }
    const mode = forPublication && table === "tv_series_metadata" ? "publication" : "rows";
    const statementKey = pointKey ? `${mode}ByKey` : mode;
    let statement = tableProjection[statementKey];
    if (!statement) {
      // TV publication never consumes JSON-LD. Keep the raw bulk mode and
      // movie identity validation complete, using the same discovered schema.
      const projection = tableProjection.columns
        .filter(name => mode !== "publication" || name !== "json_ld_json")
        .map(name => name === "cover_blob"
        // node:sqlite reads TEXT through its first NUL; SQLite length() has
        // the same boundary. Empty BLOBs still become truthy Uint8Arrays.
        ? `CASE typeof("cover_blob") WHEN 'blob' THEN 1 WHEN 'text' THEN length("cover_blob") > 0 WHEN 'integer' THEN "cover_blob" != 0 WHEN 'real' THEN "cover_blob" != 0 ELSE NULL END AS "cover_blob"`
        : quote(name)).join(", ");
      statement = db.prepare(`SELECT ${projection || "*"} FROM ${quote(table)}${pointKey ? ` WHERE ${quote(pointKey)} = ?` : ""}`);
      tableProjection[statementKey] = statement;
      state.tables.set(table, tableProjection);
    }
    return statement;
  }

  function metadataRowsMap(table, key, forPublication = false) {
    const db = getImageGalleryDb();
    return readWithFinalizedRecovery(db, metadataProjections,
      () => new Map(metadataStatement(table, forPublication, "", db).all().map(row => [row[key], row])));
  }

  function metadataPublicationRow(db, table, key, value) {
    try {
      return metadataStatement(table, true, key, db).get(value) || null;
    } catch (error) {
      // Reopening the same native connection finalizes its cached statements.
      if (error.code !== "ERR_INVALID_STATE" || db.isOpen !== true) throw error;
      metadataProjections.delete(db);
      return metadataStatement(table, true, key, db).get(value) || null;
    }
  }

  function tvSeriesKey(category, seriesName) {
    return createId("tvs", `${String(category || "").trim()}|${String(seriesName || "").trim()}`);
  }

  function tvSeriesCoverUrl(seriesKey, updatedAt = "") {
    if (!seriesKey) return "";
    const suffix = updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : "";
    return `/media/tv-series-cover/${encodeURIComponent(seriesKey)}${suffix}`;
  }

  function movieCoverUrl(mediaId, updatedAt = "") {
    if (!mediaId) return "";
    const suffix = updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : "";
    return `/media/movie-cover/${encodeURIComponent(mediaId)}${suffix}`;
  }

  function tvSeriesRowsMap(options = {}) {
    try {
      return metadataRowsMap("tv_series_metadata", "series_key", options?.forPublication === true);
    } catch (error) {
      bulkFailureEpochs.tv += 1;
      console.warn("[tv-series-metadata-db]", error.message || error);
      return new Map();
    }
  }

  function tvSeriesRow(seriesKey, options = {}) {
    if (!seriesKey) return null;
    try {
      const db = getImageGalleryDb();
      // Facades and native proxies may swap their backing connection.
      if (options?.forPublication === true && !types.isProxy(db) && db instanceof DatabaseSync && db.isOpen) return metadataPublicationRow(db, "tv_series_metadata", "series_key", seriesKey);
      return db.prepare("SELECT * FROM tv_series_metadata WHERE series_key = ?").get(seriesKey) || null;
    } catch (error) {
      console.warn("[tv-series-metadata-db]", error.message || error);
      return null;
    }
  }

  function movieRowsMap(options) {
    if (options?.facetsOnly === true) {
      try {
        const read = beginMovieListRead();
        if (read) {
          read.release();
          return read.rows;
        }
      } catch { /* A failed optional proof/read retains the complete bulk behavior below. */ }
    }
    try {
      return metadataRowsMap("movie_metadata", "media_id");
    } catch (error) {
      bulkFailureEpochs.movie += 1;
      console.warn("[movie-metadata-db]", error.message || error);
      return new Map();
    }
  }

  // This optional read belongs to one uncached list request. Raw/publication
  // APIs and their bulk-failure epochs remain the fallback for every failure.
  function beginMovieListRead() {
    let db, savepoint, active = false;
    function release() {
      if (!active) return;
      active = false;
      try { db.exec(`RELEASE SAVEPOINT ${savepoint}`); }
      catch (error) {
        try { db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`); db.exec(`RELEASE SAVEPOINT ${savepoint}`); }
        catch {
          // No caller transaction existed when this read started.
          if (db.isOpen && db.isTransaction) db.exec("ROLLBACK");
        }
        throw error;
      }
    }
    try {
      db = getImageGalleryDb();
      if (types.isProxy(db) || !(db instanceof DatabaseSync) || !db.isOpen || db.isTransaction !== false) return null;
      savepoint = `movie_list_read_${++movieListReadSequence}`;
      db.exec(`SAVEPOINT ${savepoint}`); active = true;
      const schema = db.prepare(`SELECT
        (SELECT sql FROM main.sqlite_schema WHERE type = 'table' AND name = 'movie_metadata' COLLATE NOCASE) AS declaration,
        EXISTS(SELECT 1 FROM temp.sqlite_schema WHERE name = 'movie_metadata' COLLATE NOCASE) AS shadowed`).get();
      if (schema?.shadowed !== 0 || typeof schema.declaration !== "string"
        || !/^CREATE\s+TABLE\s+movie_metadata\s*\(\s*media_id\s+TEXT\s+PRIMARY\s+KEY\s*,/iu.test(schema.declaration)
        || /WITHOUT\s+ROWID/iu.test(schema.declaration)) { release(); return null; }
      // table_info deliberately remains unchanged for the raw API. This
      // stronger optional proof also sees generated columns that can shadow
      // _rowid_ without appearing in that original projection.
      const columnInfo = db.prepare('PRAGMA main.table_xinfo("movie_metadata")').all();
      if (columnInfo.length !== movieListTextColumns.size + Object.keys(movieListOtherColumns).length
        || !columnInfo.every(column => Number(column.hidden) === 0 && String(column.type).trim().toUpperCase()
          === (movieListTextColumns.has(column.name) ? "TEXT" : movieListOtherColumns[column.name])
          && Number(column.pk) === (column.name === "media_id" ? 1 : 0))) { release(); return null; }
      metadataStatement("movie_metadata", false, "", db);
      const table = metadataProjections.get(db).tables.get("movie_metadata");
      if (table.columns.some((name, index) => name !== columnInfo[index].name)) { release(); return null; }
      const quote = name => `"${name.replaceAll('"', '""')}"`;
      const cover = `CASE typeof("cover_blob") WHEN 'blob' THEN 1 WHEN 'text' THEN length("cover_blob") > 0 WHEN 'integer' THEN "cover_blob" != 0 WHEN 'real' THEN "cover_blob" != 0 ELSE NULL END AS "cover_blob"`;
      const locator = expression => `CAST(${expression} AS TEXT) AS "__movie_list_rowid"`;
      if (!table.movieListHead) {
        const projection = [], integerChecks = [];
        for (const name of table.columns) {
          if (name === "cover_blob") projection.push(cover);
          else if (movieListHeadColumns.has(name) || !movieListTextColumns.has(name)) projection.push(quote(name));
          else integerChecks.push(`typeof(${quote(name)}) = 'integer'`);
        }
        // Check omitted TEXT columns inside SQLite instead of copying a NULL
        // placeholder for each. A NULL address requests the full bulk path,
        // retaining native integer decoding (including unsafe-value errors).
        const address = integerChecks.length ? `CASE WHEN ${integerChecks.join(" OR ")} THEN NULL ELSE _rowid_ END` : "_rowid_";
        table.movieListHead = db.prepare(`SELECT ${projection.join(", ")}, ${locator(address)} FROM "movie_metadata"`);
      }
      const byId = new Map();
      for (const row of table.movieListHead.all()) {
        // Native TEXT decoding can collapse distinct keys (NUL/invalid UTF-8).
        // Use the full traversal's last-wins behavior in that case.
        if (row.__movie_list_rowid === null || byId.has(row.media_id)) { release(); return null; }
        byId.set(row.media_id, row);
      }
      const addresses = new WeakMap();
      return {
        rows: byId,
        publicHead(row) {
          if (row?.status !== "ok" || movieMetadataHasTvEvidence(row)) return null;
          const value = {
            movieTitle: row.movie_title || "", title: row.douban_title || row.movie_title || "",
            aliases: safeJsonArray(row.aka_json), year: row.year || "",
            rating: row.rating === null || row.rating === undefined ? null : Number(row.rating || 0),
            ratingCount: Number(row.rating_count || 0), genres: safeJsonArray(row.genres_json),
            coverUrl: row.cover_blob ? movieCoverUrl(row.media_id, row.updated_at || "") : ""
          };
          addresses.set(value, row.__movie_list_rowid);
          return value;
        },
        hydrate(items) {
          const ids = [...new Set(items.map(item => addresses.get(item.movieMetadata)).filter(value => value !== undefined))];
          if (!ids.length) return;
          const fullProjection = table.columns.map(name => name === "cover_blob" ? cover : quote(name));
          const fullRows = db.prepare(`SELECT ${fullProjection.join(", ")}, ${locator("_rowid_")} FROM "movie_metadata" WHERE _rowid_ IN (${ids.map(() => "?").join(", ")})`)
            .all(...ids.map(value => BigInt(value)));
          const byAddress = new Map(fullRows.map(row => [row.__movie_list_rowid, row]));
          if (byAddress.size !== ids.length) throw new Error("Movie list snapshot changed before hydration");
          for (const item of items) {
            const address = addresses.get(item.movieMetadata);
            if (address !== undefined) {
              item.movieMetadata = publicMovie(byAddress.get(address));
              // The original list exposes this same array at both levels;
              // structuredClone also preserves that within-response alias.
              item.genres = item.movieMetadata.genres;
            }
          }
        },
        release
      };
    } catch {
      release();
      return null;
    }
  }

  function movieRow(mediaId, options = {}) {
    if (!mediaId) return null;
    try {
      const db = getImageGalleryDb();
      if (options?.forPublication === true && !types.isProxy(db) && db instanceof DatabaseSync && db.isOpen) return metadataPublicationRow(db, "movie_metadata", "media_id", mediaId);
      return db.prepare("SELECT * FROM movie_metadata WHERE media_id = ?").get(mediaId) || null;
    } catch (error) {
      console.warn("[movie-metadata-db]", error.message || error);
      return null;
    }
  }

  function publicMovie(row) {
    if (!row || row.status !== "ok" || movieMetadataHasTvEvidence(row)) return null;
    return {
      mediaId: row.media_id || "",
      category: row.category || "",
      movieTitle: row.movie_title || "",
      doubanId: row.douban_id || "",
      doubanUrl: row.douban_url || "",
      title: row.douban_title || row.movie_title || "",
      originalTitle: row.original_title || "",
      aliases: safeJsonArray(row.aka_json),
      officialSite: row.official_site || "",
      year: row.year || "",
      rating: row.rating === null || row.rating === undefined ? null : Number(row.rating || 0),
      ratingCount: Number(row.rating_count || 0),
      ratingStars: safeJsonObject(row.rating_stars_json),
      ratingBetterThan: safeJsonArray(row.rating_better_than_json),
      directors: safeJsonArray(row.directors_json),
      writers: safeJsonArray(row.writers_json),
      genres: safeJsonArray(row.genres_json),
      actors: safeJsonArray(row.actors_json),
      countries: safeJsonArray(row.countries_json),
      languages: safeJsonArray(row.languages_json),
      pubdate: row.pubdate || "",
      releaseDates: safeJsonArray(row.release_dates_json),
      seasonCount: row.season_count === null || row.season_count === undefined ? null : Number(row.season_count || 0),
      episodeCount: row.episode_count === null || row.episode_count === undefined ? null : Number(row.episode_count || 0),
      episodeDuration: row.episode_duration || "",
      durations: safeJsonArray(row.durations_json),
      imdbId: row.imdb_id || "",
      info: safeJsonObject(row.info_json),
      detailSource: row.detail_source || "",
      summary: row.summary || "",
      coverUrl: row.cover_blob ? movieCoverUrl(row.media_id, row.updated_at || "") : "",
      fetchedAt: row.fetched_at || "",
      updatedAt: row.updated_at || ""
    };
  }

  function publicTvSeries(row) {
    if (!row || row.status !== "ok") return null;
    return {
      seriesKey: row.series_key || "",
      category: row.category || "",
      seriesName: row.series_name || "",
      doubanId: row.douban_id || "",
      doubanUrl: row.douban_url || "",
      title: row.douban_title || row.series_name || "",
      originalTitle: row.original_title || "",
      aliases: safeJsonArray(row.aka_json),
      officialSite: row.official_site || "",
      year: row.year || "",
      rating: row.rating === null || row.rating === undefined ? null : Number(row.rating || 0),
      ratingCount: Number(row.rating_count || 0),
      ratingStars: safeJsonObject(row.rating_stars_json),
      ratingBetterThan: safeJsonArray(row.rating_better_than_json),
      directors: safeJsonArray(row.directors_json),
      writers: safeJsonArray(row.writers_json),
      genres: safeJsonArray(row.genres_json),
      actors: safeJsonArray(row.actors_json),
      countries: safeJsonArray(row.countries_json),
      languages: safeJsonArray(row.languages_json),
      pubdate: row.pubdate || "",
      releaseDates: safeJsonArray(row.release_dates_json),
      seasonCount: row.season_count === null || row.season_count === undefined ? null : Number(row.season_count || 0),
      episodeCount: row.episode_count === null || row.episode_count === undefined ? null : Number(row.episode_count || 0),
      episodeDuration: row.episode_duration || "",
      durations: safeJsonArray(row.durations_json),
      imdbId: row.imdb_id || "",
      info: safeJsonObject(row.info_json),
      detailSource: row.detail_source || "",
      summary: row.summary || "",
      coverUrl: row.cover_blob ? tvSeriesCoverUrl(row.series_key, row.updated_at || "") : "",
      fetchedAt: row.fetched_at || "",
      updatedAt: row.updated_at || ""
    };
  }

  function metadataCoverRow(db, table, key, value) {
    if (types.isProxy(db) || !(db instanceof DatabaseSync) || !db.isOpen) return undefined;
    try {
      return readWithFinalizedRecovery(db, coverProjections, () => {
        const state = coverProjections.get(db) ?? new Map();
        const cached = state.get(table);
        if (cached) {
          const row = cached.statement.get(cached.version, value);
          if (row) return row[key] === null ? null : row;
          state.delete(table);
        }
        const version = db.prepare("PRAGMA main.schema_version").get()?.schema_version;
        const shape = db.prepare(`SELECT sql FROM main.sqlite_schema
          WHERE type='table' AND name = ? COLLATE NOCASE
            AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name = ? COLLATE NOCASE)`).get(table, table);
        const keyDeclaration = new RegExp(`^CREATE\\s+TABLE\\s+${table}\\s*\\(\\s*${key}\\s+TEXT\\s+PRIMARY\\s+KEY\\s*,`, "iu");
        if (!Number.isSafeInteger(version) || !keyDeclaration.test(shape?.sql || "")) return undefined;
        const columns = db.prepare(`PRAGMA main.table_xinfo("${table}")`).all();
        if (columns.some(column => column.hidden !== 0)) return undefined;
        const projection = columns.map(({ name }) => {
          const quoted = `"${name.replaceAll('"', '""')}"`;
          if (name === key || coverResponseColumns.has(name)
            || table === "movie_metadata" && movieCoverEvidenceColumns.has(name)) return `c.${quoted}`;
          // Keep native INTEGER decoding failures for legacy values in unused columns.
          return `CASE typeof(c.${quoted}) WHEN 'integer' THEN c.${quoted} ELSE NULL END AS ${quoted}`;
        });
        const statement = db.prepare(`WITH cover_schema AS (
          SELECT 1 FROM main.pragma_schema_version WHERE schema_version = ?
            AND NOT EXISTS (SELECT 1 FROM main.sqlite_schema WHERE name='pragma_schema_version' COLLATE NOCASE)
            AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name='${table}' COLLATE NOCASE)
          ) SELECT ${projection.join(", ")} FROM cover_schema LEFT JOIN main."${table}" c ON c."${key}" = ?`);
        const row = statement.get(version, value);
        if (!row) return undefined;
        state.set(table, { statement, version });
        coverProjections.set(db, state);
        return row[key] === null ? null : row;
      });
    } catch {
      return undefined;
    }
  }

  function readPosterCover(table, key, value, logPrefix) {
    if (!value) return null;
    try {
      const db = getImageGalleryDb();
      const row = metadataCoverRow(db, table, key, value);
      return row === undefined ? db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).get(value) || null : row;
    } catch (error) {
      console.warn(logPrefix, error.message || error);
      return null;
    }
  }

  function sendCover(res, row) {
    if (!row?.cover_blob || row.status !== "ok") {
      notFound(res);
      return;
    }
    const buffer = Buffer.from(row.cover_blob);
    res.writeHead(200, {
      "Content-Type": row.cover_mime || "image/jpeg",
      "Content-Length": buffer.length,
      "Cache-Control": "public, max-age=86400",
      "Content-Disposition": "inline"
    });
    res.end(buffer);
  }

  function serveTvSeriesCover(res, seriesKey) {
    sendCover(res, readPosterCover("tv_series_metadata", "series_key", seriesKey, "[tv-series-metadata-db]"));
  }

  function serveMovieCover(res, mediaId) {
    const row = readPosterCover("movie_metadata", "media_id", mediaId, "[movie-metadata-db]");
    if (movieMetadataHasTvEvidence(row)) {
      notFound(res);
      return;
    }
    sendCover(res, row);
  }

  return {
    beginMovieListRead,
    listRevision,
    movieRow,
    movieRowsMap,
    publicMovie,
    publicTvSeries,
    serveMovieCover,
    serveTvSeriesCover,
    tvSeriesKey,
    tvSeriesRow,
    tvSeriesRowsMap
  };
}
