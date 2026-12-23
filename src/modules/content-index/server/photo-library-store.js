import { randomUUID } from "node:crypto";
import path from "node:path";
import { ARCHIVE_IMAGE_INDEXER_VERSION } from "../../../platform/server/archive-image-service.js";
import { safeChildPath } from "../../../platform/server/request-io.js";
import { imageLibraryCacheIdentity } from "./image-library-index-contract.js";
import { PHOTO_COLLECTION_SORTS, photoShelfCollectionScope, photoSortIsReversed } from "./image-library-service.js";
import { BOBO_SOCKS_CATEGORY } from "./photo-album-number.js";
import { PHOTO_PERSON_SHELF_CATEGORY } from "../../../../lib/photo-person-shelf.js";

const defaultLocale = new Intl.Collator().resolvedOptions().locale;
const collectionLocales = ["zh-CN", "en-US"];
const LARGE_COLLECTION_DIRECTORY = 192 * 1024;
const largeCollectionDirectory = `typeof(scopes_json) = 'text' AND substr(scopes_json, 1, 1) = '{'
  AND length(CAST(scopes_json AS BLOB)) >= ${LARGE_COLLECTION_DIRECTORY}`;
const PERSON_POSITION_LIMIT = 4096;
const CONTENT_COUNT_CACHE_PAGE_SIZE = 100;
const CONTENT_COUNT_CACHE_REQUEST_SIZE = 16_384;
const CONTENT_COUNT_CACHE_ENTRIES = 1_600;
const CONTENT_COUNT_CACHE_KEY_BUDGET = 262_144;
const contentCountTables = "'photo_library_snapshot', 'photo_library_archives', 'photo_set_image_indexes'";
const mediaPublicationRevision = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function scopeInCollectionDirectory(scopesJson, category) {
  const scopes = JSON.parse(scopesJson);
  return Object.hasOwn(scopes, category) ? scopes[category] : null;
}

function personCandidateName(album) {
  // Like the SQL prefilter, always pass derived credits and non-text names
  // through to the service's exact match.
  const raw = album?.personName;
  if (album?.category === BOBO_SOCKS_CATEGORY || album?.category === PHOTO_PERSON_SHELF_CATEGORY
    || (raw != null && typeof raw !== "string")) return true;
  return raw;
}

function contentImageCount(row) {
  if (!Number.isSafeInteger(row.image_count) || row.image_count < 0 || !Number.isFinite(row.archive_mtime_ms)) return null;
  try {
    const signature = JSON.parse(row.archive_identity);
    if (!Array.isArray(signature) || signature.length !== 5 || signature[0] !== row.archive_path
      || signature[1] !== row.archive_size || signature[2] !== row.archive_mtime_ms
      || typeof signature[3] !== "string" || typeof signature[4] !== "string") return null;

    const images = JSON.parse(row.images_json);
    if (!Array.isArray(images) || images.length !== row.image_count) return null;
    let count = images.length;
    for (const image of images) {
      if (typeof image?.path !== "string" || image.path.includes("\0")) return null;
      const basename = image.path.split(/[\\/]/).at(-1);
      if (!basename?.trim() || basename === "." || basename === "..") return null;
      if (basename.toLowerCase() === "cover.jpg") count--;
    }
    return count;
  } catch {
    return null;
  }
}

function contentCountStamp(db) {
  try {
    // data_version pins the main read snapshot and covers other connections.
    // total_changes accounts for writes made on this connection.
    // Archive IDs must use exact equality so SQL and cache lookups agree.
    const state = db.prepare(`SELECT data_version, total_changes() AS own_changes,
      (SELECT schema_version FROM pragma_schema_version) AS schema_version,
      (SELECT count(*) FROM main.sqlite_schema WHERE name COLLATE NOCASE IN (${contentCountTables})
        AND type='table' AND sql LIKE 'CREATE TABLE %'
        AND (name COLLATE NOCASE <> 'photo_library_archives' OR sql NOT LIKE '%COLLATE%')) AS main_tables,
      EXISTS(SELECT 1 FROM temp.sqlite_schema WHERE name COLLATE NOCASE IN (${contentCountTables})) AS temp_shadow
      FROM pragma_data_version`).get();
    if (state?.main_tables === 3 && state.temp_shadow === 0) {
      return `${state.data_version}:${state.own_changes}:${state.schema_version}`;
    }
  } catch { /* The normal lookup remains available when the optional stamp cannot be read. */ }
  return null;
}

export function createPhotoLibraryStore({ getDb, archiveExts, photoSetRoots, directVideoExts, galleryMediaSources, videoExts, project }) {
  const identity = imageLibraryCacheIdentity({ archiveExts, photoSetRoots });
  const mediaIdentity = imageLibraryCacheIdentity({ directVideoExts, galleryMediaSources, videoExts });
  let cachedIndex = null;
  let cachedCollection = null;
  let cachedCategory = null;
  let cachedPerson = null;
  let cachedMedia = null;
  const mediaPointReads = new WeakMap();
  let countCacheDb = null;
  let countCacheStamp = null;
  let countCacheKeySize = 0;
  const countEntries = new Map();

  function header(db, fields) {
    return db.prepare(`SELECT ${fields} FROM photo_library_snapshot WHERE id=1 AND identity=?`).get(identity);
  }

  function readRevision(db) {
    return header(db, "revision")?.revision;
  }

  function readSnapshot(read) {
    const db = getDb();
    if (db.isTransaction) return read(db, false);
    db.exec("BEGIN");
    try {
      const result = read(db, true);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function hasSnapshot() {
    return Boolean(revision());
  }

  function revision() {
    return readRevision(getDb()) || "";
  }

  function analysisSource() {
    const db = getDb();
    const path = !db.isTransaction && db.location?.("main");
    const revision = path && readRevision(db);
    return revision ? { path, revision, archiveExts, photoSetRoots } : null;
  }

  function mediaRevision() {
    return getDb().prepare("SELECT revision FROM gallery_media_library_snapshot WHERE id=1 AND identity=?").get(mediaIdentity)?.revision || "";
  }

  function rescanBaseline({ photo, media, includeMediaItems }) {
    return readSnapshot(db => {
      const photos = photo ? db.prepare("SELECT revision, roots_json FROM photo_library_snapshot WHERE id=1").get() : null;
      const videos = media ? db.prepare("SELECT revision, roots_json FROM gallery_media_library_snapshot WHERE id=1").get() : null;
      return {
        photoRevision: photos?.revision || "", mediaRevision: videos?.revision || "",
        photoRoots: photos ? JSON.parse(photos.roots_json) : [], mediaRoots: videos ? JSON.parse(videos.roots_json) : [],
        mediaItems: videos && includeMediaItems ? readMediaItems(db) : []
      };
    });
  }

  function indexedPhotoRoots() {
    return getDb().prepare(`SELECT DISTINCT json_extract(data_json, '$.sourceRoot') AS root
      FROM photo_library_snapshot CROSS JOIN photo_library_archives WHERE photo_library_snapshot.id=1`).all();
  }

  function indexedMediaRoots() {
    return getDb().prepare(`SELECT DISTINCT item.media_kind AS kind, json_extract(item.data_json, '$.sourceRoot') AS root
      FROM gallery_media_library_snapshot snapshot CROSS JOIN gallery_media_library_items item
      WHERE snapshot.id=1`).all();
  }

  function publish(index, { expectedRevision, expectedMediaRevision, expectedPublication, photo = true, media = false } = {}) {
    if (!photo && !media) return;
    const projection = photo ? project(index, collectionLocales) : null;
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      // A rescan replaces the singleton publications even when its configuration
      // differs, so its comparison must observe the previous physical rows.
      const expectedPhoto = expectedPublication?.photoRevision ?? expectedRevision;
      const expectedMedia = expectedPublication?.mediaRevision ?? expectedMediaRevision;
      const actualPhoto = photo && expectedPhoto !== undefined && (expectedPublication
        ? db.prepare("SELECT revision FROM photo_library_snapshot WHERE id=1").get()?.revision || "" : revision());
      const actualMedia = media && expectedMedia !== undefined && (expectedPublication
        ? db.prepare("SELECT revision FROM gallery_media_library_snapshot WHERE id=1").get()?.revision || "" : mediaRevision());
      if ((photo && expectedPhoto !== undefined && actualPhoto !== expectedPhoto)
        || (media && expectedMedia !== undefined && actualMedia !== expectedMedia)) {
        throw new Error("扫描期间图库索引已更新，请重新扫描");
      }
      const publication = randomUUID();
      if (photo) writePhotos(db, index, projection, publication);
      if (media) writeMedia(db, index, publication);
      db.exec("COMMIT");
      if (photo) cachedIndex = cachedCollection = null;
      if (media) cachedMedia = null;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function writePhotos(db, index, projection, publication) {
    db.exec("DELETE FROM photo_library_archives; DELETE FROM photo_library_collections;");
    const putArchive = db.prepare("INSERT INTO photo_library_archives(id, position, collection_id, data_json) VALUES (?, ?, ?, ?)");
    for (const [position, { album, collectionId }] of projection.archives.entries()) {
      putArchive.run(album.id, position, collectionId, JSON.stringify(album));
    }
    const putCollection = db.prepare(`INSERT INTO photo_library_collections
      (category, sort, locale, position, data_json) VALUES (?, ?, ?, ?, ?)`);
    for (const { category, sort, locale, items } of projection.pages) {
      for (const [position, item] of items.entries()) {
        putCollection.run(category, sort, locale, position, JSON.stringify(item));
      }
    }
    db.prepare(`INSERT OR REPLACE INTO photo_library_snapshot
      (id, identity, revision, scanned_at, roots_json, overview_json, facets_json, scopes_json)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?)`).run(identity, publication, index.scannedAt || "", JSON.stringify(index.roots || []),
      JSON.stringify(projection.overview), JSON.stringify(projection.facets), JSON.stringify(projection.scopes));
  }

  function writeMedia(db, index, publication) {
    db.exec("DELETE FROM gallery_media_library_items");
    const put = db.prepare("INSERT INTO gallery_media_library_items(id, position, media_kind, data_json) VALUES (?, ?, ?, ?)");
    for (const [position, item] of index.mediaItems.entries()) {
      put.run(item.id, position, item.mediaKind, JSON.stringify(item));
    }
    db.prepare(`INSERT OR REPLACE INTO gallery_media_library_snapshot (id, identity, revision, scanned_at, roots_json)
      VALUES (1, ?, ?, ?, ?)`).run(mediaIdentity, publication, index.scannedAt || "", JSON.stringify(index.mediaRoots || []));
  }

  function summary({ allCategories = false } = {}) {
    const state = getDb().prepare(`SELECT scanned_at, roots_json, overview_json${allCategories ? ", facets_json" : ""}
      FROM photo_library_snapshot WHERE id=1 AND identity=?`).get(identity);
    if (!state) return null;
    const overview = JSON.parse(state.overview_json);
    if (allCategories) overview.facets.categories = JSON.parse(state.facets_json).categories;
    return {
      scannedAt: state.scanned_at,
      photoRoots: JSON.parse(state.roots_json),
      ...overview
    };
  }

  function collectionHeader(db, category) {
    if (typeof category === "string" && category.isWellFormed()
      && !category.includes("\0") && !category.includes("\uFFFD")) {
      let state;
      try {
        // Keep the normal one-row read for small directories. For large ones, return
        // only this category. Duplicate or unsupported values use JSON.parse's legacy behavior.
        state = db.prepare(`SELECT revision, scanned_at, facets_json,
          (${largeCollectionDirectory}) AS scope_projected,
          CASE
            WHEN NOT (${largeCollectionDirectory}) THEN scopes_json
            WHEN json_valid(scopes_json) THEN (
              SELECT CASE
                WHEN count(*) = 0 THEN NULL
                WHEN count(*) = 1 AND type = 'object' THEN value
                ELSE ''
              END
              FROM json_each(scopes_json) WHERE key = ? COLLATE BINARY
            )
            ELSE ''
          END AS scope_data
          FROM main.photo_library_snapshot
          WHERE id=1 AND identity=?
            AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name COLLATE NOCASE='photo_library_snapshot')
            AND EXISTS (SELECT 1 FROM main.sqlite_schema WHERE name='photo_library_snapshot'
              AND type='table' AND sql GLOB 'CREATE TABLE *')`).get(category, identity);
      } catch { /* Optional JSON projection. */ }
      if (state?.scope_projected === 0) {
        return { ...state, scope: scopeInCollectionDirectory(state.scope_data, category) };
      }
      if (state?.scope_projected === 1 && state.scope_data !== "") {
        try {
          return { ...state, scope: state.scope_data === null ? null : JSON.parse(state.scope_data) };
        } catch { /* Preserve the original parser and error behavior. */ }
      }
    }
    const state = header(db, "revision, scanned_at, facets_json, scopes_json");
    return state && { ...state, scope: scopeInCollectionDirectory(state.scopes_json, category) };
  }

  function collectionPage({ category, sort, direction, locale, limit, offset, excludedSubCategories = [] }) {
    if (!PHOTO_COLLECTION_SORTS.includes(sort)) return null;
    let resolvedLocale = defaultLocale;
    try { if (locale) resolvedLocale = new Intl.Collator(locale).resolvedOptions().locale; }
    catch { /* The list uses the default collation for invalid locales. */ }
    if (!collectionLocales.includes(resolvedLocale)) return null;
    return readSnapshot(db => {
      const state = collectionHeader(db, category);
      if (!state) return null;
      const args = [category, sort, resolvedLocale];
      const { scope } = state;
      let counts = scope?.counts[sort];
      const reverse = photoSortIsReversed(sort, direction);
      const source = "FROM photo_library_collections WHERE category=? AND sort=? AND locale=?";
      let rows;
      if (excludedSubCategories.length) {
        const remaining = `${source} AND coalesce(json_extract(data_json, '$.subCategory'), '') NOT IN (SELECT value FROM json_each(?))`;
        const scopeArgs = [...args, JSON.stringify(excludedSubCategories)];
        counts = db.prepare(`SELECT count(*) total, sum(json_extract(data_json, '$.size')) totalBytes,
          sum(json_extract(data_json, '$.albumCount')) albumCount ${remaining}`).get(...scopeArgs);
        rows = db.prepare(`SELECT data_json ${remaining} ORDER BY position ${reverse ? "DESC" : "ASC"} LIMIT ? OFFSET ?`)
          .all(...scopeArgs, limit, offset);
      } else {
        const position = reverse ? (counts?.total || 0) - offset - 1 : offset;
        const positionOrder = reverse ? "position<=? ORDER BY position DESC" : "position>=? ORDER BY position";
        rows = db.prepare(`SELECT data_json ${source} AND ${positionOrder} LIMIT ?`).all(...args, position, limit);
      }
      const items = rows.map(row => JSON.parse(row.data_json));
      return {
        scannedAt: state.scanned_at, listRevision: excludedSubCategories.length ? `${state.revision}:${JSON.stringify(excludedSubCategories)}` : state.revision,
        total: counts?.total || 0, items,
        facets: { ...JSON.parse(state.facets_json), subCategories: (scope?.subCategories || [])
          .filter(entry => !excludedSubCategories.includes(entry.value)) },
        stats: { ratedCount: 0, totalBytes: counts?.totalBytes || 0, albumCount: counts?.albumCount || 0 }
      };
    });
  }

  function coverWarmPlan() {
    return readSnapshot(db => {
      if (!header(db, "revision")) return null;
      const groups = new Map(db.prepare(`SELECT json_extract(data_json, '$.id') AS id,
        json_extract(data_json, '$.title') AS title FROM photo_library_collections
        WHERE category='all' AND sort='count' AND locale='zh-CN' ORDER BY position`).all()
        .map(({ id, title }) => [id, { title, albums: [] }]));
      for (const row of db.prepare(`SELECT id, collection_id, json_extract(data_json, '$.subCategory') AS sub_category,
        json_extract(data_json, '$.category') AS category FROM photo_library_archives ORDER BY position`).iterate()) {
        if (!groups.has(row.collection_id)) {
          groups.set(row.collection_id, { title: row.sub_category || row.category || "未归类套图", albums: [] });
        }
        groups.get(row.collection_id).albums.push(row.id);
      }
      return [...groups.values()].filter(group => group.albums.length);
    });
  }

  function index(collectionId = "") {
    return readSnapshot(db => {
      const cached = collectionId ? cachedCollection : cachedIndex?.value;
      if (cached && cached.collectionId === collectionId && cached.revision === readRevision(db)) return cached;
      const state = header(db, "revision, scanned_at, roots_json");
      if (!state) return null;
      const shelf = photoShelfCollectionScope(collectionId);
      // Only compare ordinals with array offsets. REAL avoids asking Node to
      // decode out-of-range legacy integers and leaves the original order intact.
      const full = collectionId ? null : db.prepare(`SELECT data_json,
        CASE WHEN typeof(position)='integer' THEN CAST(position AS REAL) END AS ordinal
        FROM photo_library_archives ORDER BY position`);
      const arrayRows = typeof full?.setReturnArrays === "function";
      if (arrayRows) full.setReturnArrays(true);
      const rows = shelf ? db.prepare(`SELECT data_json FROM photo_library_archives
        WHERE json_extract(data_json, '$.category')=? AND json_extract(data_json, '$.subCategory')=?
          AND json_extract(data_json, '$.sourceRoot')=? ORDER BY position`).all(shelf.category, shelf.subCategory, shelf.sourceRoot)
        : collectionId
        ? db.prepare("SELECT data_json FROM photo_library_archives WHERE collection_id=? ORDER BY position").all(collectionId)
        : full.all();
      // The returned rows are mutable. Keep the original names privately and
      // only use array offsets for a dense, zero-based publication.
      let personNames = collectionId ? null : new Array(rows.length);
      const value = {
        revision: state.revision, collectionId, scannedAt: state.scanned_at, roots: JSON.parse(state.roots_json),
        photoSets: rows.map((row, position) => {
          const album = JSON.parse(arrayRows ? row[0] : row.data_json);
          if (personNames && (arrayRows ? row[1] : row.ordinal) !== position) personNames = null;
          if (personNames) personNames[position] = personCandidateName(album);
          return shelf ? { ...album, collectionId } : album;
        })
      };
      if (collectionId) cachedCollection = value;
      else cachedIndex = { value, revision: state.revision, personNames };
      return value;
    });
  }

  function indexForCategory(category) {
    return readSnapshot(db => {
      if (cachedCategory && cachedCategory.category === category && cachedCategory.revision === readRevision(db)) return cachedCategory;
      const state = header(db, "revision, scanned_at, facets_json, scopes_json");
      if (!state) return null;
      const photoSets = db.prepare(`SELECT data_json FROM photo_library_archives
        WHERE json_extract(data_json, '$.category')=? ORDER BY position`).all(category).map(row => JSON.parse(row.data_json));
      const scopes = JSON.parse(state.scopes_json);
      const subCategories = Object.hasOwn(scopes, category) ? scopes[category].subCategories : [];
      cachedCategory = { category, revision: state.revision, scannedAt: state.scanned_at, photoSets,
        facets: { ...JSON.parse(state.facets_json), subCategories } };
      return cachedCategory;
    });
  }

  function loadedPersonPositions(person, revision) {
    const names = cachedIndex?.revision === revision && cachedIndex.personNames;
    if (!names || typeof person !== "string") return null;
    const limit = Math.min(PERSON_POSITION_LIMIT, Math.ceil(names.length / 3));
    const positions = [];
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (name !== true && !name?.includes(person)) continue;
      // Bound the JSON parameter and keep the scan for broad selections.
      if (positions.length >= limit) return null;
      positions.push(i);
    }
    return positions;
  }

  function indexForPerson(person) {
    return readSnapshot(db => {
      if (cachedPerson && cachedPerson.person === person && cachedPerson.revision === readRevision(db)) return cachedPerson;
      const state = header(db, "revision, scanned_at, facets_json, scopes_json");
      if (!state) return null;
      const facets = JSON.parse(state.facets_json);
      const subCategories = JSON.parse(state.scopes_json)?.all?.subCategories;
      if (!Array.isArray(facets?.categories) || !Array.isArray(facets.people) || !Array.isArray(subCategories)) return null;

      // Look up published rows in the same snapshot as the revision check.
      // A direct person link must never load the full index just to filter it.
      const positions = loadedPersonPositions(person, state.revision);
      const rows = positions
        ? db.prepare(`SELECT data_json FROM photo_library_archives
          WHERE position IN (SELECT value FROM json_each(?)) ORDER BY position`).all(JSON.stringify(positions))
        : db.prepare(`SELECT data_json FROM photo_library_archives
          WHERE instr(json_extract(data_json, '$.personName'), ?) > 0
            OR json_type(data_json, '$.personName') NOT IN ('text', 'null')
            OR json_extract(data_json, '$.category') IN (?, ?) ORDER BY position`)
          .all(person, BOBO_SOCKS_CATEGORY, PHOTO_PERSON_SHELF_CATEGORY);
      cachedPerson = { person, collectionId: "", revision: state.revision, scannedAt: state.scanned_at,
        photoSets: rows.map(row => JSON.parse(row.data_json)), personFacets: { ...facets, subCategories } };
      return cachedPerson;
    });
  }

  function readMediaItems(db) {
    return db.prepare("SELECT data_json FROM gallery_media_library_items ORDER BY position").all().map(row => JSON.parse(row.data_json));
  }

  function mediaIndex() {
    return readSnapshot(db => {
      const state = db.prepare("SELECT revision, scanned_at, roots_json FROM gallery_media_library_snapshot WHERE id=1 AND identity=?").get(mediaIdentity);
      if (!state) return null;
      if (cachedMedia?.revision === state.revision) return cachedMedia;
      cachedMedia = {
        revision: state.revision, scannedAt: state.scanned_at, mediaRoots: JSON.parse(state.roots_json),
        mediaItems: readMediaItems(db)
      };
      return cachedMedia;
    });
  }

  function publishedMediaById(id, lookupLoadedIndex) {
    const db = getDb();
    const loadedRevision = cachedMedia?.revision ?? null;
    let row;
    try {
      let read = mediaPointReads.get(db);
      if (!read) {
        read = db.prepare(`SELECT s.revision, CASE WHEN item.id IS NOT NULL THEN s.roots_json END AS roots_json, item.data_json
          FROM main.gallery_media_library_snapshot s
          LEFT JOIN main.gallery_media_library_items item ON item.id=? AND s.revision IS NOT ?
          WHERE s.id=1 AND s.identity=?
            AND (SELECT count(*) FROM main.sqlite_schema
              WHERE type='table' AND sql NOT LIKE '%COLLATE%' AND (
                (name='gallery_media_library_snapshot' AND sql LIKE 'CREATE TABLE gallery_media_library_snapshot (% id INTEGER PRIMARY KEY CHECK(id=1),%')
                OR (name='gallery_media_library_items' AND sql LIKE 'CREATE TABLE gallery_media_library_items (% id TEXT PRIMARY KEY NOT NULL,%')
              ))=2
            AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema
              WHERE name COLLATE NOCASE IN ('gallery_media_library_snapshot', 'gallery_media_library_items'))`);
        mediaPointReads.set(db, read);
      }
      row = read.get(id, loadedRevision, mediaIdentity);
    } catch {
      mediaPointReads.delete(db);
      return undefined;
    }
    if (!row) return undefined;
    if (cachedMedia && row.revision === loadedRevision) return lookupLoadedIndex(cachedMedia) ?? null;
    if (!mediaPublicationRevision.test(row.revision) || row.data_json == null) return undefined;
    // Publication writes the same ID to the primary key and the DTO. A miss
    // or a legacy mismatch still goes through the former JSON-backed lookup.
    JSON.parse(row.roots_json);
    const item = JSON.parse(row.data_json);
    return item?.id === id ? item : undefined;
  }

  function byId(id) {
    const row = getDb().prepare(`SELECT a.data_json FROM photo_library_snapshot s
      LEFT JOIN photo_library_archives a ON a.id=? WHERE s.id=1 AND s.identity=?`).get(id, identity);
    if (!row) return undefined;
    return row.data_json ? JSON.parse(row.data_json) : null;
  }

  function archiveMarks(ids) {
    if (!ids.length) return new Set();
    const rows = getDb().prepare(`SELECT mark.album_id FROM json_each(?) requested
      CROSS JOIN photo_library_archive_marks mark ON mark.album_id=requested.value`);
    return new Set(rows.all(JSON.stringify(ids)).map(row => row.album_id));
  }

  function setArchiveMarkedA(id, markedA) {
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const exists = db.prepare(`SELECT a.id FROM photo_library_snapshot s
        CROSS JOIN photo_library_archives a ON a.id=? WHERE s.id=1 AND s.identity=?`).get(id, identity);
      if (exists) {
        const sql = markedA
          ? "INSERT OR IGNORE INTO photo_library_archive_marks(album_id) VALUES(?)"
          : "DELETE FROM photo_library_archive_marks WHERE album_id=?";
        db.prepare(sql).run(id);
      }
      db.exec("COMMIT");
      return exists ? { id, markedA } : null;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function contentImageCounts(ids, expectedRevision = null) {
    const wanted = [...new Set(ids)].filter(id => typeof id === "string" && id.length > 0);
    if (!wanted.length) return new Map();

    return readSnapshot((db, ownsSnapshot) => {
      // Caller-owned transactions can see uncommitted or older data.
      const canCache = ownsSnapshot && wanted.length <= CONTENT_COUNT_CACHE_PAGE_SIZE
        && (expectedRevision === null || typeof expectedRevision === "string")
        && JSON.stringify([expectedRevision, wanted]).length <= CONTENT_COUNT_CACHE_REQUEST_SIZE;
      const stamp = canCache ? contentCountStamp(db) : null;
      if (stamp === null) return readContentImageCounts(db, wanted, expectedRevision);
      if (db !== countCacheDb || stamp !== countCacheStamp) {
        countCacheDb = db;
        countCacheStamp = stamp;
        countCacheKeySize = 0;
        countEntries.clear();
      }

      const revisionKey = JSON.stringify(expectedRevision);
      const keys = wanted.map(id => `${revisionKey}:${id}`);
      const missing = wanted.filter((_, index) => !countEntries.has(keys[index]));
      const loaded = missing.length ? readContentImageCounts(db, missing, expectedRevision) : null;
      const counts = new Map();
      for (const [index, id] of wanted.entries()) {
        const key = keys[index];
        const cached = countEntries.get(key);
        // An absent or invalid manifest is cached as null until the database changes.
        const count = cached === undefined ? loaded?.get(id) ?? null : cached;
        if (cached === undefined) countCacheKeySize += key.length;
        else countEntries.delete(key);
        countEntries.set(key, count);
        if (count !== null) counts.set(id, count);
      }
      while (countEntries.size > CONTENT_COUNT_CACHE_ENTRIES || countCacheKeySize > CONTENT_COUNT_CACHE_KEY_BUDGET) {
        const oldest = countEntries.keys().next().value;
        countCacheKeySize -= oldest.length;
        countEntries.delete(oldest);
      }
      return counts;
    });
  }

  function readContentImageCounts(db, wanted, expectedRevision) {
    const counts = new Map();
    const archives = db.prepare(`SELECT a.id, a.data_json FROM photo_library_snapshot s
      CROSS JOIN json_each(?) requested JOIN photo_library_archives a ON a.id=requested.value
      WHERE s.id=1 AND s.identity=? AND (? IS NULL OR s.revision=?)`);
    const targets = [];
    for (const row of archives.iterate(JSON.stringify(wanted), identity, expectedRevision, expectedRevision)) {
      let album;
      try { album = JSON.parse(row.data_json); } catch { continue; }
      const { sourceRoot, relativePath, archiveIdentity, size, updatedAt } = album ?? {};
      if (typeof sourceRoot !== "string" || !path.isAbsolute(sourceRoot) || typeof relativePath !== "string"
        || !relativePath || path.isAbsolute(relativePath) || !Number.isSafeInteger(size) || size < 0
        || (archiveIdentity != null && typeof archiveIdentity !== "string") || typeof updatedAt !== "string") continue;
      const archivePath = safeChildPath(sourceRoot, relativePath);
      const modifiedAt = Date.parse(updatedAt);
      if (archivePath && !archivePath.includes("\0") && Number.isFinite(modifiedAt)) {
        targets.push([row.id, archivePath, archiveIdentity || "", size, modifiedAt]);
      }
    }
    if (!targets.length) return counts;

    // Both joins are key lookups for the current page. The fallback is for
    // imported snapshots that only recorded file size and an ISO mtime.
    const indexed = db.prepare(`SELECT json_extract(target.value,'$[0]') AS id,
        i.archive_path, i.archive_identity, i.archive_size, i.archive_mtime_ms, i.image_count, i.images_json
      FROM json_each(?) target JOIN photo_set_image_indexes i ON i.archive_path=json_extract(target.value,'$[1]')
      WHERE i.indexer_version=? AND i.archive_size=json_extract(target.value,'$[3]')
        AND cast(i.archive_mtime_ms AS INTEGER)=json_extract(target.value,'$[4]')
        AND (json_extract(target.value,'$[2]')='' OR i.archive_identity=json_extract(target.value,'$[2]'))`);
    for (const row of indexed.iterate(JSON.stringify(targets), ARCHIVE_IMAGE_INDEXER_VERSION)) {
      const count = contentImageCount(row);
      if (count !== null) counts.set(row.id, count);
    }
    return counts;
  }

  return { analysisSource, archiveMarks, byId, collectionPage, contentImageCounts, coverWarmPlan, hasSnapshot, index, indexForCategory, indexForPerson,
    indexedMediaRoots, indexedPhotoRoots, mediaIndex, mediaRevision, publish, publishedMediaById, rescanBaseline, revision, setArchiveMarkedA, summary };
}
