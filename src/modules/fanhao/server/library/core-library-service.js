import fs from "node:fs";
import path from "node:path";
import { parseInfoMetadataImageUrl } from "../../../../../lib/info-metadata.js";
import { canonicalPersonId, createCanonicalPersonReader, hasIdentityTable, personLocations, personPathKey } from "../people/person-identity.js";
import { LOCAL_WORK_PATH_IS_NOT_WEB_URL } from "./library-paths.js";
import { recalculateLibraryTotals } from "./local-library-index-service.js";

const personNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const FOLDER_NAME_BUCKET_INDEX_THRESHOLD = 16;

// Keep person IDs for the index so it can resolve all empty folders in one
// read, including works stored in another cast member's folder.
export function linkedLocalWorkPairsForPeople(db, personIds) {
  const ids = [...new Set(personIds.map(Number).filter(Number.isSafeInteger))];
  if (!ids.length) return [];
  return db.prepare(`
    SELECT DISTINCT CAST(wp.person_id AS TEXT) AS personId, CAST(wp.work_id AS TEXT) AS workId
    FROM work_people wp
    JOIN local_works lw ON lw.work_id = wp.work_id
    WHERE wp.role = 'actor' AND wp.person_id IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify(ids));
}

export function linkedLocalWorkIdsForPeople(db, personIds = []) {
  const ids = [...new Set((personIds || [])
    .map((personId) => Number(personId))
    .filter(Number.isFinite))];
  if (!ids.length) return [];

  const placeholders = ids.map(() => "?").join(", ");
  return db
    .prepare(
      `
      SELECT DISTINCT CAST(wp.work_id AS TEXT) AS work_id
      FROM work_people wp
      JOIN local_works lw ON lw.work_id = wp.work_id
      WHERE wp.role = 'actor'
        AND wp.person_id IN (${placeholders})
      ORDER BY wp.work_id
      `
    )
    .all(...ids)
    .map((row) => String(row.work_id || ""))
    .filter(Boolean);
}

function videoSizeKey(filePath, size, modifiedAt) {
  return JSON.stringify([filePath, size, modifiedAt]);
}

function cachedVideoInfo(db) {
  const sizes = new Map();
  const columns = new Set(db.prepare("PRAGMA table_info(video_probe_cache)").all().map(({ name }) => name));
  if (!["file_id", "file_path", "source_size", "source_mtime", "probe_json", "schema_version", "status", "updated_at"]
    .every((name) => columns.has(name))) return sizes;
  for (const probe of db.prepare(`
    SELECT file_path, source_size, source_mtime, json_extract(probe_json, '$.width') AS width,
      json_extract(probe_json, '$.height') AS height, json_extract(probe_json, '$.jasna') AS jasna,
      json_type(probe_json, '$.jasna') AS jasnaType
    FROM video_probe_cache WHERE schema_version=1 AND status='ok' AND source_mtime LIKE 'library:%'
      AND json_valid(probe_json) ORDER BY updated_at, file_id
  `).all()) {
    if (Number.isSafeInteger(probe.width) && probe.width > 0 && Number.isSafeInteger(probe.height) && probe.height > 0) {
      // Cache entries can use a runtime video ID rather than the stored file ID.
      const key = videoSizeKey(probe.file_path, probe.source_size, probe.source_mtime);
      const info = sizes.get(key) ?? {};
      info.width = probe.width;
      info.height = probe.height;
      if (probe.jasnaType === "object") info.jasna = JSON.parse(probe.jasna);
      else if (probe.jasnaType === "null") info.jasna = null;
      sizes.set(key, info);
    }
  }
  return sizes;
}

function folderLocationsByPerson(db) {
  const locations = new Map();
  try {
    if (!hasIdentityTable(db, "person_library_locations")) return locations;
    if (db.prepare("SELECT 1 FROM temp.sqlite_schema WHERE name = 'person_library_locations' COLLATE NOCASE").get()) return null;
    const columns = db.prepare("PRAGMA main.table_info(person_library_locations)").all();
    if (!columns.some((column) => column.name === "id" && column.type === "INTEGER" && column.pk === 1)
      || columns.some((column) => column.pk > 1)
      || !columns.some((column) => column.name === "person_id" && column.type === "INTEGER")) return null;
    for (const row of db.prepare(`
      SELECT id, person_id, path FROM main.person_library_locations ORDER BY person_id, id
    `).all()) {
      if (!Number.isSafeInteger(row.id) || !Number.isSafeInteger(row.person_id)) return null;
      if (!locations.has(row.person_id)) locations.set(row.person_id, []);
      locations.get(row.person_id).push(row);
    }
    return locations;
  } catch {
    // Keep the original per-person reads for unusual schemas or bulk read failures.
    return null;
  }
}

export function createCoreLibraryService({
  chooseCover,
  compareNaturalName,
  combinedLocalWorkCodeKeys,
  createId,
  dbBoolOrNull,
  emptyLibrary,
  fileBase,
  getCoreDb,
  hasCoreDb,
  libraryRoots,
  looseWorkCodeKey,
  normalizeExt,
  normalizePersonSearchValue,
  normalizeWorkCode,
  pathWithinRoot,
  parseJsonTextArray,
  personRecordFromWorks,
  proxiedRemoteImageUrl,
  publicRemoteUrl,
  registerFiles,
  relativeFromRoot,
  sourcePathToAbsolute,
  storedWorkCodeKey,
  uniquePersonNames,
  uniqueTextArray
}) {
  const LOCAL_CODE_BATCH_SIZE = 200;

  function localCodeKeysForRows(rows = [], extraKeys = new Set()) {
    const candidates = [...new Set(rows
      .map((row) => storedWorkCodeKey(row?.code_key) || looseWorkCodeKey(row?.code))
      .filter(Boolean))];
    const keys = new Set([...extraKeys]
      .map((value) => storedWorkCodeKey(value))
      .filter(Boolean));
    for (let offset = 0; offset < candidates.length; offset += LOCAL_CODE_BATCH_SIZE) {
      const batch = candidates.slice(offset, offset + LOCAL_CODE_BATCH_SIZE);
      try {
        const placeholders = batch.map(() => "?").join(", ");
        for (const row of getCoreDb()
          .prepare(`
            SELECT DISTINCT w.code_search AS code_key
            FROM works w
            WHERE w.code_search IN (${placeholders})
              AND EXISTS (
                SELECT 1
                FROM local_works lw
                WHERE lw.work_id = w.id
                  AND ${LOCAL_WORK_PATH_IS_NOT_WEB_URL}
              )
          `)
          .all(...batch)) {
          const codeKey = storedWorkCodeKey(row.code_key);
          if (codeKey) keys.add(codeKey);
        }
      } catch (error) {
        console.warn("[core-missing-local-codes]", error.message);
        return combinedLocalWorkCodeKeys(extraKeys);
      }
    }
    return keys;
  }

  function personRow(personId) {
    if (!hasCoreDb()) return null;
    const coreId = Number(canonicalPersonId(getCoreDb(), personId));
    if (!Number.isSafeInteger(coreId) || coreId <= 0) return null;
    try {
      return getCoreDb().prepare("SELECT * FROM people WHERE id = ?").get(coreId) || null;
    } catch (error) {
      console.warn("[core-person]", error.message);
      return null;
    }
  }

  function personFallbackRecord(personId) {
    const row = personRow(personId);
    if (!row?.id) return null;
    const sourcePaths = uniqueTextArray([...personLocations(getCoreDb(), row.id).map((location) => location.path), row.folder_path], { maxLength: 32767, maxItems: 100 });
    return {
      id: String(row.id),
      name: row.display_name || row.name || String(row.id),
      relativePath: sourcePaths[0] || "",
      sourcePaths,
      sourceCount: sourcePaths.length,
      coverId: null,
      workCount: 0,
      videoCount: 0,
      playableCount: 0,
      imageCount: 0,
      infoCount: 0,
      modifiedAt: row.updated_at || row.created_at || null,
      works: []
    };
  }

  function createMatchingRootFinder() {
    const rootsByLength = [...libraryRoots].sort((a, b) => b.length - a.length);
    return (fullPath) => fullPath && rootsByLength.find((rootPath) => pathWithinRoot(fullPath, rootPath));
  }

  function personNameFromAbsolutePath(fullPath, matchingRoot) {
    if (!fullPath) return "";
    if (!matchingRoot) {
      return path.basename(path.dirname(fullPath)) || path.basename(fullPath);
    }
    const relative = path.relative(matchingRoot, fullPath);
    return relative.split(/[\\/]+/).filter(Boolean)[0] || path.basename(fullPath);
  }

  function absolutePersonSourcePath(fullPath, matchingRoot) {
    const personName = personNameFromAbsolutePath(fullPath, matchingRoot);
    if (!personName) return fullPath;
    return matchingRoot ? path.join(matchingRoot, personName) : path.dirname(fullPath);
  }

  function localPathPersonName(localPath) {
    const fullPath = sourcePathToAbsolute(localPath);
    return personNameFromAbsolutePath(fullPath, createMatchingRootFinder()(fullPath));
  }

  function localPersonSourcePath(localPath) {
    const fullPath = sourcePathToAbsolute(localPath);
    return relativeFromRoot(absolutePersonSourcePath(fullPath, createMatchingRootFinder()(fullPath)));
  }

  function peopleByFolderName(db) {
    const people = new Map();
    const largeBuckets = new WeakMap();
    const rows = db.prepare("SELECT id, name, display_name, folder_path FROM people").all();
    people.locations = [];
    people.locationOwners = new Map();
    if (!rows.length) return people;
    const resolvePersonId = createCanonicalPersonReader(db);
    const locationsByPerson = folderLocationsByPerson(db);
    for (const row of rows) {
      if (resolvePersonId(row.id) !== String(row.id)) continue;
      const personId = Number(row.id);
      const locations = locationsByPerson ? locationsByPerson.get(personId) || [] : personLocations(db, row.id);
      if (!locations.length && row.folder_path) locations.push({ path: row.folder_path });
      for (const location of locations) {
        const entry = { id: row.id, name: row.name, displayName: row.display_name || row.name,
          path: sourcePathToAbsolute(location.path) };
        people.locations.push(entry);
        const locationKey = personPathKey(entry.path);
        if (!people.locationOwners.has(locationKey)) people.locationOwners.set(locationKey, []);
        people.locationOwners.get(locationKey).push(entry);
      }
      const declaredFolderPath = sourcePathToAbsolute(row.folder_path);
      const declaredFolderName = declaredFolderPath ? path.basename(declaredFolderPath) : "";
      const names = [
        ...uniquePersonNames([row.name, row.display_name]).map((name) => ({ name, declaredFolderPath: "" })),
        ...(declaredFolderName ? [{ name: declaredFolderName, declaredFolderPath }] : [])
      ];
      for (const candidate of names) {
        const name = candidate.name;
        const key = normalizePersonSearchValue(name);
        if (!key) continue;
        let entries = people.get(key);
        if (!entries) people.set(key, entries = []);
        let byId;
        if (entries.length >= FOLDER_NAME_BUCKET_INDEX_THRESHOLD) {
          byId = largeBuckets.get(entries);
          if (!byId) {
            byId = new Map(entries.map((entry) => [Number(entry.id), entry]));
            largeBuckets.set(entries, byId);
          }
        }
        const existing = byId ? byId.get(personId) : entries.find((entry) => Number(entry.id) === personId);
        if (existing) {
          if (candidate.declaredFolderPath && !existing.declaredFolderPaths.includes(candidate.declaredFolderPath)) {
            existing.declaredFolderPaths.push(candidate.declaredFolderPath);
          }
        } else {
          const entry = {
            id: row.id,
            name: row.name || "",
            displayName: row.display_name || row.name || "",
            declaredFolderPaths: candidate.declaredFolderPath ? [candidate.declaredFolderPath] : []
          };
          entries.push(entry);
          byId?.set(personId, entry);
        }
      }
    }
    return people;
  }

  function personFromAbsolutePath(peopleByFolderNameMap, absolutePath, rootForPath) {
    const bound = [];
    // O(path depth), not O(all directories) for each of tens of thousands of works.
    for (let key = personPathKey(absolutePath); key; ) {
      bound.push(...(peopleByFolderNameMap.locationOwners?.get(key) || []));
      const separator = key.lastIndexOf("/");
      if (separator < 0) break;
      key = key.slice(0, separator);
    }
    const owners = new Set(bound.map((location) => location.id));
    if (owners.size === 1) return bound[0];
    if (owners.size > 1) return null;
    const folderName = personNameFromAbsolutePath(absolutePath, rootForPath());
    const matches = peopleByFolderNameMap.get(normalizePersonSearchValue(folderName)) || [];
    const declaredMatches = matches.filter((person) => (person.declaredFolderPaths || [])
      .some((folderPath) => pathWithinRoot(absolutePath, folderPath)));
    if (declaredMatches.length === 1) return declaredMatches[0];
    if (declaredMatches.length > 1) return null;
    return matches.length === 1 ? matches[0] : null;
  }

  function personFromLocalPath(peopleByFolderNameMap, localPath) {
    const absolutePath = sourcePathToAbsolute(localPath);
    return personFromAbsolutePath(peopleByFolderNameMap, absolutePath, () => createMatchingRootFinder()(absolutePath));
  }

  function backfillLocalWorkPeopleFromFolders(db, findMatchingRoot = createMatchingRootFinder()) {
    const people = peopleByFolderName(db);
    const rows = db
      .prepare(
        `
        SELECT lw.work_id, lw.local_path
        FROM local_works lw
        WHERE lw.local_path IS NOT NULL
          AND lw.local_path <> ''
          AND ${LOCAL_WORK_PATH_IS_NOT_WEB_URL}
          AND NOT EXISTS (
            SELECT 1
            FROM work_people wp
            WHERE wp.work_id = lw.work_id
              AND wp.role = 'actor'
          )
        `
      )
      .all();
    if (!rows.length) return people;

    const now = new Date().toISOString();
    const insert = db.prepare(
      `
      INSERT INTO work_people (work_id, person_id, role, sort_order, source, created_at, updated_at)
      VALUES (?, ?, 'actor', 0, 'local_folder', ?, ?)
      ON CONFLICT(work_id, person_id, role) DO NOTHING
      `
    );

    db.exec("BEGIN");
    try {
      for (const row of rows) {
        const absolutePath = sourcePathToAbsolute(row.local_path);
        const person = personFromAbsolutePath(people, absolutePath, () => findMatchingRoot(absolutePath));
        if (!person?.id) continue;
        insert.run(Number(row.work_id), Number(person.id), now, now);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return people;
  }

  function fileToMediaFile(row, videoInfo) {
    const filePath = String(row.file_path || "");
    const name = String(row.name || path.basename(filePath));
    const type = String(row.file_type || "");
    return {
      id: String(row.file_id || createId(type[0] || "f", filePath)),
      type,
      name,
      title: String(row.title || fileBase(name)),
      ext: String(row.ext || normalizeExt(name)),
      path: filePath,
      relativePath: String(row.relative_path || relativeFromRoot(filePath)),
      size: Number(row.size || 0),
      modifiedAt: row.modified_at || null,
      ...videoInfo,
      playable: type === "video" ? Boolean(row.playable) : undefined
    };
  }

  function workInfoFallback(row, imageUrl) {
    return {
      code: row.code || "",
      title: row.work_title || "",
      releaseDate: row.release_date || "",
      durationMinutes: row.duration_minutes ?? null,
      rating: row.rating ?? null,
      ratingCount: row.rating_count ?? null,
      hasMagnet: dbBoolOrNull(row.has_magnet),
      isStreamable: dbBoolOrNull(row.is_streamable),
      hasSubtitles: dbBoolOrNull(row.has_subtitles),
      javdbTags: parseJsonTextArray(row.javdb_tags_json),
      director: row.director || "",
      imageUrl,
      actors: [],
      tags: [],
      fields: []
    };
  }

  function loadLibrary() {
    if (!hasCoreDb()) return null;

    const db = getCoreDb();
    const findMatchingRoot = createMatchingRootFinder();
    const peopleByFolderNameMap = backfillLocalWorkPeopleFromFolders(db, findMatchingRoot);
    const index = emptyLibrary();
    for (const rootPath of libraryRoots) {
      if (fs.existsSync(rootPath)) {
        index.availableRoots.push(rootPath);
      } else {
        index.missingRoots.push(rootPath);
      }
    }

    const videoInfo = cachedVideoInfo(db);
    const pinnedVideoIds = new Map();
    if (hasIdentityTable(db, "intake_video_playback_ids")) {
      for (const { local_work_id, work_id, file_id, public_id } of db.prepare("SELECT * FROM intake_video_playback_ids").all()) {
        const key = `${local_work_id}:${work_id}`;
        if (!pinnedVideoIds.has(key)) pinnedVideoIds.set(key, new Map());
        pinnedVideoIds.get(key).set(file_id, public_id);
      }
    }
    const filesByLocalWorkId = new Map();
    for (const row of db
      .prepare(
        `
        SELECT local_work_id, file_id, file_type, file_path, name, title, ext,
               relative_path, size, modified_at, playable, sort_order
        FROM local_files
        ORDER BY local_work_id, file_type, sort_order, name
        `
      )
      .all()) {
      const localWorkId = String(row.local_work_id || "");
      if (!localWorkId) continue;
      const probe = videoInfo.size && row.file_type === "video"
        ? videoInfo.get(videoSizeKey(row.file_path, row.size, `library:${row.modified_at}`)) : undefined;
      if (!filesByLocalWorkId.has(localWorkId)) filesByLocalWorkId.set(localWorkId, []);
      filesByLocalWorkId.get(localWorkId).push(fileToMediaFile(row, probe));
    }

    const hasMatchMethod = db.prepare("SELECT 1 FROM pragma_table_info('local_works') WHERE name='matched_by'").get();
    const personBuckets = new Map();
    const relativeSources = new Map();
    const relativePersonSource = (absolutePath) => {
      if (!relativeSources.has(absolutePath)) relativeSources.set(absolutePath, relativeFromRoot(absolutePath));
      return relativeSources.get(absolutePath);
    };
    const localRows = db
      .prepare(
        `
        SELECT
          lw.id AS local_work_id,
          lw.work_id AS core_work_id,
          lw.local_path,
          lw.source_mtime,
          ${hasMatchMethod ? "lw.matched_by" : "NULL"} AS local_match_method,
          fallback_person.id AS fallback_person_id,
          fallback_person.name AS fallback_person_name,
          fallback_person.display_name AS fallback_person_display_name,
          w.code,
          w.title AS work_title,
          w.release_date,
          w.duration_minutes,
          w.rating,
          w.rating_count,
          w.has_magnet,
          w.is_streamable,
          w.has_subtitles,
          w.javdb_tags_json,
          w.director,
          CASE WHEN instr(w.raw_text, '://') > 0 AND NOT EXISTS (
            SELECT 1 FROM local_files f WHERE f.local_work_id = lw.id AND f.file_type = 'image'
          ) THEN w.raw_text END AS info_raw_text,
          w.updated_at AS work_updated_at
        FROM local_works lw
        JOIN works w ON w.id = lw.work_id
        LEFT JOIN people fallback_person
          ON fallback_person.id = (
            SELECT wp.person_id
            FROM work_people wp
            WHERE wp.work_id = w.id
              AND wp.role = 'actor'
            ORDER BY
              wp.sort_order ASC,
              wp.person_id ASC
            LIMIT 1
          )
        WHERE lw.local_path IS NOT NULL
          AND lw.local_path <> ''
          AND ${LOCAL_WORK_PATH_IS_NOT_WEB_URL}
        ORDER BY lw.local_path
        `
      )
      .all();

    for (const row of localRows) {
      const absolutePath = sourcePathToAbsolute(row.local_path);
      let matchingRoot;
      const rootForPath = () => {
        if (matchingRoot === undefined) matchingRoot = findMatchingRoot(absolutePath) || null;
        return matchingRoot;
      };
      const folderPerson = personFromAbsolutePath(peopleByFolderNameMap, absolutePath, rootForPath);
      const fallbackPerson = row.fallback_person_id
        ? {
            id: row.fallback_person_id,
            name: row.fallback_person_name || "",
            displayName: row.fallback_person_display_name || row.fallback_person_name || ""
          }
        : null;
      const displayPerson = folderPerson || fallbackPerson;
      const corePersonId = displayPerson?.id ? String(displayPerson.id) : "";
      if (!corePersonId) continue;
      const personName = displayPerson.displayName || displayPerson.name || "";
      if (!personName) continue;
      const personId = corePersonId;
      const sourcePath = relativePersonSource(folderPerson?.path || absolutePersonSourcePath(absolutePath, rootForPath()));
      if (!personBuckets.has(personId)) {
        personBuckets.set(personId, {
          id: personId,
          name: personName,
          sourcePaths: [],
          works: []
        });
      }
      const bucket = personBuckets.get(personId);
      if (sourcePath && !bucket.sourcePaths.includes(sourcePath)) bucket.sourcePaths.push(sourcePath);

      const files = filesByLocalWorkId.get(String(row.local_work_id)) || [];
      const videos = files.filter((file) => file.type === "video");
      if (row.local_match_method !== "intake_ordered") videos.sort(compareNaturalName);
      const images = files.filter((file) => file.type === "image").sort(compareNaturalName);
      const infos = files.filter((file) => file.type === "info").sort(compareNaturalName);
      const playbackIds = pinnedVideoIds.get(`${row.local_work_id}:${row.core_work_id}`);
      videos.forEach((video, index) => {
        video.id = playbackIds ? playbackIds.get(video.id) || `${row.core_work_id}-file-${video.id}` : `${row.core_work_id}-${index + 1}`;
      });
      const directoryName = path.basename(absolutePath);
      const title = row.work_title || directoryName || row.code || "";
      const cover = chooseCover(images, fileBase(title), absolutePath);
      // The intake sidecar's cover can be displayed even if there is no local image file.
      const imageUrl = row.info_raw_text ? publicRemoteUrl(parseInfoMetadataImageUrl(row.info_raw_text)) : "";
      const modifiedAt = [...videos, ...images, ...infos]
        .map((file) => file.modifiedAt)
        .filter(Boolean)
        .sort()
        .at(-1) || row.source_mtime || row.work_updated_at || null;
      const work = {
        id: String(row.core_work_id),
        personId,
        title,
        directoryName,
        relativePath: relativeFromRoot(absolutePath),
        coverId: cover?.id || null,
        videoCount: videos.length,
        playableCount: videos.filter((video) => video.playable).length,
        imageCount: images.length,
        infoCount: infos.length,
        modifiedAt,
        videos,
        images,
        infos,
        infoSummary: workInfoFallback(row, imageUrl)
      };
      bucket.works.push(work);
      index.worksById.set(work.id, work);
      registerFiles(index, [...videos, ...images, ...infos]);
    }

    // A declared directory remains a person even when offline or temporarily empty.
    if (hasIdentityTable(db, "person_library_locations")) {
      for (const location of peopleByFolderNameMap.locations) {
        const id = String(location.id);
        if (!personBuckets.has(id)) personBuckets.set(id, { id, name: location.displayName, sourcePaths: [], works: [] });
        const bucket = personBuckets.get(id);
        const sourcePath = relativePersonSource(location.path);
        if (!bucket.sourcePaths.includes(sourcePath)) bucket.sourcePaths.push(sourcePath);
      }
    }
    for (const bucket of personBuckets.values()) {
      const person = personRecordFromWorks(bucket, bucket.sourcePaths, bucket.works);
      index.people.push(person);
      index.peopleById.set(person.id, person);
    }

    index.people.sort((a, b) => personNameCollator.compare(a.name, b.name));
    recalculateLibraryTotals(index);
    return index;
  }

  function missingWorkFromRow(person, row) {
    const code = normalizeWorkCode(row.code) || row.code || "";
    const title = row.title && row.title !== row.code ? row.title : code || row.title || "未下载作品";
    return {
      id: String(row.work_id || row.id || ""),
      personId: person.id,
      personName: person.name,
      title,
      directoryName: code,
      relativePath: "",
      coverId: null,
      remoteCoverUrl: proxiedRemoteImageUrl(row.image_url),
      videoCount: 0,
      playableCount: 0,
      imageCount: 0,
      infoCount: 0,
      videos: [],
      images: [],
      infos: [],
      modifiedAt: row.updated_at || "",
      missingLocal: true,
      javdbUrl: publicRemoteUrl(row.detail_url),
      actorUrl: row.actor_url || "",
      infoSummary: {
        code,
        title: row.title || "",
        javdbUrl: publicRemoteUrl(row.detail_url),
        releaseDate: row.release_date || "",
        durationMinutes: row.duration_minutes ?? null,
        rating: row.rating ?? null,
        ratingCount: row.rating_count ?? null,
        hasMagnet: dbBoolOrNull(row.has_magnet),
        isStreamable: dbBoolOrNull(row.is_streamable),
        hasSubtitles: dbBoolOrNull(row.has_subtitles),
        javdbTags: parseJsonTextArray(row.javdb_tags_json)
      }
    };
  }

  function missingWorksForPerson(person, excludedCodeKeys = new Set()) {
    if (!person?.id || !hasCoreDb()) return [];
    const corePersonId = Number(person.id);
    if (!Number.isFinite(corePersonId)) return [];

    try {
      const rows = getCoreDb()
        .prepare(
          `
          SELECT
            w.id AS work_id,
            w.code,
            w.code_search AS code_key,
            w.title,
            w.release_date,
            w.duration_minutes,
            w.rating,
            w.rating_count,
            w.has_magnet,
            w.is_streamable,
            w.has_subtitles,
            w.javdb_tags_json,
            w.updated_at,
            wref.url AS detail_url,
            pref.url AS actor_url
          FROM work_people wp
          JOIN works w ON w.id = wp.work_id
          LEFT JOIN work_external_refs wref
            ON wref.work_id = w.id
           AND wref.provider = 'javdb-video'
          LEFT JOIN person_external_refs pref
            ON pref.id = (
              SELECT pref2.id
              FROM person_external_refs pref2
              WHERE pref2.person_id = wp.person_id
                AND pref2.provider = 'javdb-actor'
              ORDER BY pref2.id ASC
              LIMIT 1
            )
          WHERE wp.person_id = ?
            AND wp.role = 'actor'
            AND NOT EXISTS (
              SELECT 1
              FROM local_works lw
              WHERE lw.work_id = w.id
                AND ${LOCAL_WORK_PATH_IS_NOT_WEB_URL}
            )
          ORDER BY COALESCE(w.release_date, '') DESC, w.id DESC
          `
        )
        .all(corePersonId);
      const localKeys = localCodeKeysForRows(rows, excludedCodeKeys);
      return rows
        .filter((row) => {
          const codeKey = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code);
          return !codeKey || !localKeys.has(codeKey);
        })
        .map((row) => missingWorkFromRow(person, row));
    } catch (error) {
      console.warn("[core-missing-works]", error.message);
      return [];
    }
  }

  function localWorkIdsForPeople(personIds = []) {
    if (!hasCoreDb()) return [];
    try {
      return linkedLocalWorkIdsForPeople(getCoreDb(), personIds);
    } catch (error) {
      console.warn("[core-local-work-people]", error.message);
      return [];
    }
  }

  return {
    backfillLocalWorkPeopleFromFolders,
    fileToMediaFile,
    localWorkLinksForPeople: ids => hasCoreDb() ? linkedLocalWorkPairsForPeople(getCoreDb(), ids) : [],
    localWorkIdsForPeople,
    loadLibrary,
    localPathPersonName,
    localPersonSourcePath,
    missingWorkFromRow,
    missingWorksForPerson,
    peopleByFolderName,
    personFallbackRecord,
    personFromLocalPath,
    personRow,
    workInfoFallback
  };
}
