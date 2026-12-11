import { LOCAL_WORK_PATH_IS_NOT_WEB_URL } from "../library/library-paths.js";

const LOCAL_ACTOR_INFO_ROWS = `
  SELECT CAST(wp.person_id AS TEXT) AS person_id,
         w.code, w.code_search AS code_key, w.title, wref.url AS detail_url,
         w.release_date, w.rating, w.rating_count, w.has_magnet, w.is_streamable,
         w.has_subtitles, w.javdb_tags_json, wp.sort_order AS position_index
  FROM works w
  JOIN work_people wp ON wp.work_id = w.id
  LEFT JOIN work_external_refs wref ON wref.work_id = w.id AND wref.provider = 'javdb-video'
`;

function readLocalActorInfoBatch(db, codes) {
  const placeholders = codes.map(() => "?").join(", ");
  const order = "ORDER BY person_id, COALESCE(position_index, 999999), w.code";
  const original = `${LOCAL_ACTOR_INFO_ROWS}
    WHERE w.code_search IN (${placeholders}) AND wp.source = 'actor_movies' ${order}`;
  if (codes.length < 8 || db.isTransaction !== false) return db.prepare(original).all(...codes);

  const selected = `${LOCAL_ACTOR_INFO_ROWS}
    WHERE wp.work_id IN (SELECT candidate.id FROM works candidate WHERE candidate.code_search IN (${placeholders}))
      AND wp.source = 'actor_movies' ${order}`;
  db.exec("BEGIN");
  try {
    const sql = canSeekLocalActorInfoBatch(db, original, selected, codes) ? selected : original;
    const rows = db.prepare(sql).all(...codes);
    db.exec("COMMIT");
    return rows;
  } catch (error) {
    try { if (db.isTransaction) db.exec("ROLLBACK"); } catch { /* Keep the metadata read error. */ }
    throw error;
  }
}

function canSeekLocalActorInfoBatch(db, original, selected, codes) {
  try {
    const column = db.prepare(`SELECT type FROM pragma_table_xinfo('work_people', 'main')
      WHERE name = 'work_id' AND hidden = 0
        AND EXISTS (SELECT 1 FROM main.sqlite_schema WHERE name = 'work_people' AND type = 'table')
        AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema
          WHERE name COLLATE NOCASE IN ('works', 'work_people', 'work_external_refs') AND type IN ('table','view'))`).get();
    if (column?.type !== "INTEGER") return false;
    const explain = sql => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...codes).map(row => row.detail);
    const [driver, ...originalReads] = explain(original);
    const indexName = /^SEARCH wp USING (?:COVERING )?INDEX (.+) \(source=\?\)$/u.exec(driver || "")?.[1];
    if (!indexName || originalReads[0] !== "SEARCH w USING INTEGER PRIMARY KEY (rowid=?)") return false;

    // Keep the same ascending source/work order so rows tied by the public order keep their original priority.
    const indexKeys = db.prepare(`SELECT name, "desc" AS descending FROM pragma_index_xinfo(?, 'main')
      WHERE key = 1 ORDER BY seqno`).all(indexName);
    if (indexKeys[0]?.name !== "source" || indexKeys[1]?.name !== "work_id" || indexKeys[1].descending !== 0) return false;
    const [seek, subquery, candidates, ...selectedReads] = explain(selected);
    return seek === driver.replace("(source=?)", "(source=? AND work_id=?)")
      && /^LIST SUBQUERY \d+$/u.test(subquery || "")
      && /^SEARCH candidate USING (?:COVERING )?INDEX .+ \(code_search=\?\)$/u.test(candidates || "")
      && originalReads.length === selectedReads.length
      && originalReads.every((read, index) => read === selectedReads[index]);
  } catch {
    return false;
  }
}

export function createActorMovieService({
  createId,
  dbBoolOrNull,
  getCoreDb,
  getInfoStamp,
  getLibrary,
  getSearchStamp,
  getStamp,
  localWorkCodeKeys,
  looseWorkCodeKey,
  mergedPersonMembers,
  normalizeWorkCode,
  parseJsonTextArray,
  proxiedRemoteImageUrl,
  publicRemoteUrl,
  storedWorkCodeKey,
  withWorkInfoReadStatus = (callback) => ({ value: callback(), cacheable: true }),
  workInfoReadCacheable = () => true,
  workCodeKeys
}) {
  const LOCAL_CODE_BATCH_SIZE = 900;
  let actorMovieCache = null;
  let actorMovieByCodeKeyCache = null;
  let actorMissingSearchCache = null;
  let actorMoviePersonCache = null;
  let actorMoviePersonIdCache = null;
  let actorMovieInfoByCodeKeyCache = null;
  const currentInfoStamp = typeof getInfoStamp === "function" ? getInfoStamp : getStamp;

  function scopedWorkInfoResult(callback) {
    const result = withWorkInfoReadStatus(callback);
    return { ...result.value, cacheable: result.value.cacheable !== false && result.cacheable !== false };
  }

  function normalizePersonIds(personIds = []) {
    return [...new Set((personIds || [])
      .map((personId) => Number(personId))
      .filter((personId) => Number.isSafeInteger(personId) && personId > 0))]
      .map(String);
  }

  function actorMovieRowsSql(personCount = 0) {
    const personFilter = personCount > 0
      ? `AND wp.person_id IN (${Array.from({ length: personCount }, () => "?").join(", ")})`
      : "";
    return `
          SELECT
            CAST(p.id AS TEXT) AS person_id,
            p.name AS person_name,
            pref.external_key AS javdb_actor_id,
            pref.url AS actor_url,
            CAST(w.id AS TEXT) AS work_id,
            w.code,
            w.code_search AS code_key,
            w.title,
            wref.url AS detail_url,
            cover.id AS cover_image_id,
            cover.remote_url AS image_url,
            cover.local_path AS cover_local_path,
            cover.source AS cover_source,
            cover.updated_at AS cover_updated_at,
            cover.image_blob IS NOT NULL AS cover_has_image_blob,
            w.release_date,
            w.rating,
            w.rating_count,
            w.has_magnet,
            w.is_streamable,
            w.has_subtitles,
            w.javdb_tags_json,
            0 AS page_index,
            wp.sort_order AS position_index,
            wp.created_at AS fetched_at,
            wp.updated_at
          FROM work_people wp
          JOIN people p ON p.id = wp.person_id
          JOIN works w ON w.id = wp.work_id
          LEFT JOIN person_external_refs pref
            ON pref.id = (
              SELECT pref2.id
              FROM person_external_refs pref2
              WHERE pref2.person_id = p.id
                AND pref2.provider = 'javdb-actor'
              ORDER BY pref2.id ASC
              LIMIT 1
            )
          LEFT JOIN work_external_refs wref
            ON wref.work_id = w.id
           AND wref.provider = 'javdb-video'
          LEFT JOIN fanhao_images.images cover
            ON cover.id = (
              SELECT i.id
              FROM fanhao_images.images i
              WHERE i.owner_type = 'work'
                AND i.owner_id = w.id
                AND i.kind = 'cover'
              ORDER BY CASE WHEN i.image_blob IS NOT NULL THEN 0 ELSE 1 END, i.sort_order ASC, i.id ASC
              LIMIT 1
            )
          WHERE wp.source = 'actor_movies'
            ${personFilter}
          ORDER BY person_id, COALESCE(position_index, 999999), code
          `;
  }

  function groupRowsByPerson(rows = []) {
    const rowsByPersonMap = new Map();
    for (const row of rows) {
      const personId = String(row.person_id || "");
      if (!rowsByPersonMap.has(personId)) rowsByPersonMap.set(personId, []);
      rowsByPersonMap.get(personId).push({ ...row, person_id: personId });
    }
    return rowsByPersonMap;
  }

  function rowsByPerson() {
    return rowsByPersonResult().rows;
  }

  function rowsByPersonResult() {
    const stamp = getStamp();
    if (actorMovieCache?.stamp === stamp) return { rows: actorMovieCache.rows, cacheable: true };

    let rowsByPersonMap = new Map();
    try {
      const db = getCoreDb();
      rowsByPersonMap = groupRowsByPerson(db.prepare(actorMovieRowsSql()).all());
    } catch (error) {
      console.warn("[core-actor-movies]", error.message);
      return { rows: actorMovieCache?.rows || rowsByPersonMap, cacheable: false };
    }

    actorMovieCache = { stamp, rows: rowsByPersonMap };
    actorMoviePersonCache = { stamp, rows: new Map(rowsByPersonMap) };
    actorMoviePersonIdCache = { stamp, ids: new Set(rowsByPersonMap.keys()) };
    return { rows: rowsByPersonMap, cacheable: true };
  }

  function rowsForPeople(personIds = []) {
    return rowsForPeopleResult(personIds).rows;
  }

  function rowsForPeopleResult(personIds = []) {
    const ids = normalizePersonIds(personIds);
    if (!ids.length) return { rows: new Map(), cacheable: true };
    const stamp = getStamp();
    if (actorMovieCache?.stamp === stamp) {
      return { rows: new Map(ids.map((personId) => [personId, actorMovieCache.rows.get(personId) || []])), cacheable: true };
    }
    const cache = actorMoviePersonCache?.stamp === stamp ? actorMoviePersonCache : { stamp, rows: new Map() };
    let cacheable = true;

    const missingIds = ids.filter((personId) => !cache.rows.has(personId));
    if (missingIds.length) {
      try {
        const loaded = groupRowsByPerson(
          getCoreDb()
            .prepare(actorMovieRowsSql(missingIds.length))
            .all(...missingIds.map(Number))
        );
        for (const personId of missingIds) {
          cache.rows.set(personId, loaded.get(personId) || []);
        }
        actorMoviePersonCache = cache;
      } catch (error) {
        console.warn("[core-actor-movies-person]", error.message);
        cacheable = false;
      }
    }
    return { rows: new Map(ids.map((personId) => [personId, cache.rows.get(personId) || []])), cacheable };
  }

  function rows(personId) {
    const id = normalizePersonIds([personId])[0];
    return id ? rowsForPeople([id]).get(id) || [] : [];
  }

  function mergedRows(personId) {
    return mergedRowsResult(personId).rows;
  }

  function mergedRowsResult(personId) {
    const result = [];
    const seen = new Set();
    const members = mergedPersonMembers(personId);
    const loaded = rowsForPeopleResult(members.map((person) => person?.id));
    const memberRows = loaded.rows;
    for (const person of members) {
      for (const row of memberRows.get(String(person.id || "")) || []) {
        const key = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code) || row.detail_url || `${row.person_id}:${row.code}:${row.title}`;
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        result.push(row);
      }
    }
    return { rows: result, cacheable: loaded.cacheable };
  }

  function actorMoviePersonIdsResult() {
    const stamp = getStamp();
    if (actorMoviePersonIdCache?.stamp === stamp) return { ids: actorMoviePersonIdCache.ids, cacheable: true };
    if (actorMovieCache?.stamp === stamp) {
      actorMoviePersonIdCache = { stamp, ids: new Set(actorMovieCache.rows.keys()) };
      return { ids: actorMoviePersonIdCache.ids, cacheable: true };
    }

    let ids = new Set();
    try {
      ids = new Set(getCoreDb()
        .prepare(`
          SELECT DISTINCT CAST(person_id AS TEXT) AS person_id
          FROM work_people
          WHERE source = 'actor_movies'
        `)
        .all()
        .map((row) => String(row.person_id || ""))
        .filter(Boolean));
    } catch (error) {
      console.warn("[core-actor-movie-people]", error.message);
      return { ids: actorMoviePersonIdCache?.ids || ids, cacheable: false };
    }
    actorMoviePersonIdCache = { stamp, ids };
    return { ids, cacheable: true };
  }

  function hasMergedRows(personId) {
    return hasMergedRowsResultForPeople([personId]).matches.has(String(personId));
  }

  function hasMergedRowsResultForPeople(personIds = []) {
    const requested = new Map();
    for (const personId of personIds || []) {
      const key = String(personId);
      if (!requested.has(key)) requested.set(key, personId);
    }
    if (!requested.size) return { matches: new Set(), cacheable: true };
    const loaded = actorMoviePersonIdsResult();
    const matches = new Set();
    for (const [key, personId] of requested) {
      if (mergedPersonMembers(personId).some(person => loaded.ids.has(String(person?.id || "")))) matches.add(key);
    }
    return { matches, cacheable: loaded.cacheable };
  }

  function rowsByCodeKey() {
    const stamp = getStamp();
    if (actorMovieByCodeKeyCache?.stamp === stamp) return actorMovieByCodeKeyCache.rows;

    const rowsByCode = new Map();
    const loaded = rowsByPersonResult();
    for (const personRows of loaded.rows.values()) {
      for (const row of personRows) {
        const codeKey = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code);
        if (codeKey && !rowsByCode.has(codeKey)) rowsByCode.set(codeKey, row);
      }
    }

    if (loaded.cacheable) actorMovieByCodeKeyCache = { stamp, rows: rowsByCode };
    return rowsByCode;
  }

  function rowsForWorks(works = []) {
    if (!works.length) return [];
    const byCodeKey = rowsByCodeKey();
    if (!byCodeKey.size) return [];

    const result = [];
    const seen = new Set();
    for (const work of works) {
      for (const codeKey of workCodeKeys(work)) {
        if (!codeKey || seen.has(codeKey)) continue;
        const row = byCodeKey.get(codeKey);
        if (!row) continue;
        seen.add(codeKey);
        result.push(row);
        break;
      }
    }
    return result;
  }

  function infoRowsForWorks(works = []) {
    if (!works.length) return { rows: [], cacheable: true };
    const stamp = currentInfoStamp();
    if (actorMovieInfoByCodeKeyCache?.stamp !== stamp) {
      const previousRows = actorMovieInfoByCodeKeyCache?.rows;
      actorMovieInfoByCodeKeyCache = {
        stamp,
        rows: new Map(),
        staleRows: previousRows?.size ? previousRows : actorMovieInfoByCodeKeyCache?.staleRows || null
      };
    }

    const rowsByCodeKey = actorMovieInfoByCodeKeyCache.rows;
    const codeKeys = [...new Set(works
      .flatMap((work) => workCodeKeys(work))
      .map((value) => storedWorkCodeKey(value))
      .filter(Boolean))];
    const pending = codeKeys.filter((codeKey) => !rowsByCodeKey.has(codeKey));
    let queryFailed = false;
    let queryError = null;

    for (let offset = 0; offset < pending.length; offset += LOCAL_CODE_BATCH_SIZE) {
      const batch = pending.slice(offset, offset + LOCAL_CODE_BATCH_SIZE);
      const loaded = new Map();
      try {
        const rows = readLocalActorInfoBatch(getCoreDb(), batch);
        for (const row of rows) {
          const codeKey = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code);
          if (codeKey && !loaded.has(codeKey)) loaded.set(codeKey, row);
        }
      } catch (error) {
        console.warn("[core-actor-movies-local-info]", error.message);
        queryFailed = true;
        queryError = error;
        break;
      }
      for (const codeKey of batch) rowsByCodeKey.set(codeKey, loaded.get(codeKey) || null);
    }

    if (!queryFailed && pending.length) {
      try {
        const looseRows = legacyLooseInfoRowsByCodeKey(actorMovieInfoByCodeKeyCache);
        for (const codeKey of codeKeys) {
          const directRow = rowsByCodeKey.get(codeKey);
          const legacyRow = looseRows.get(codeKey);
          if (legacyRow && (!directRow || compareActorMovieInfoRowOrder(legacyRow, directRow) < 0)) {
            rowsByCodeKey.set(codeKey, legacyRow);
          }
        }
      } catch (error) {
        console.warn("[core-actor-movies-local-info-legacy-code]", error.message);
        queryFailed = true;
        queryError = error;
        for (const codeKey of pending) {
          if (rowsByCodeKey.get(codeKey) === null) rowsByCodeKey.delete(codeKey);
        }
      }
    }

    if (queryFailed) {
      const staleRows = actorMovieInfoByCodeKeyCache.staleRows;
      // Discard every row loaded during the failed refresh. This both avoids
      // partial negative caching and preserves the last complete usable map
      // across repeated stamp changes until a refresh succeeds.
      actorMovieInfoByCodeKeyCache.rows = new Map();
      if (staleRows && codeKeys.every((codeKey) => staleRows.has(codeKey))) {
        return { rows: selectedInfoRowsForWorks(works, staleRows), cacheable: false };
      }
      // An unavailable database is not proof that the requested metadata is
      // absent. Without a complete prior value, fail explicitly and let the
      // next request retry instead of publishing or caching an empty result.
      throw queryError || new Error("actor movie metadata query failed");
    }

    return { rows: selectedInfoRowsForWorks(works, rowsByCodeKey), cacheable: true };
  }

  function compareActorMovieInfoRowOrder(left, right) {
    const personResult = compareSqliteBinaryText(left?.person_id, right?.person_id);
    if (personResult) return personResult;
    const leftPosition = left?.position_index == null ? 999999 : Number(left.position_index);
    const rightPosition = right?.position_index == null ? 999999 : Number(right.position_index);
    if (leftPosition !== rightPosition) return leftPosition - rightPosition;
    return compareSqliteBinaryText(left?.code, right?.code);
  }

  function compareSqliteBinaryText(left, right) {
    return Buffer.compare(Buffer.from(String(left ?? ""), "utf8"), Buffer.from(String(right ?? ""), "utf8"));
  }

  function legacyLooseInfoRowsByCodeKey(cache) {
    if (cache.looseRows) return cache.looseRows;
    const rowsByCodeKey = new Map();
    // For a canonical stored key, the indexed lookup already sees the row
    // even when the display code disagrees. GLOB can stop at an embedded NUL,
    // so those keys still need the original display-code check.
    const rows = getCoreDb()
      .prepare(`
        ${LOCAL_ACTOR_INFO_ROWS}
        WHERE wp.source = 'actor_movies'
          AND (
            w.code_search IS NULL
            OR TRIM(w.code_search) = ''
            OR w.code_search NOT GLOB '*[A-Za-z0-9]*'
            OR w.code_search GLOB '*[^A-Za-z0-9]*'
            OR w.code_search <> LOWER(w.code_search)
            OR (INSTR(w.code_search, CHAR(0)) > 0 AND LOWER(
              REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
                w.code, '-', ''), '_', ''), '.', ''), ' ', ''), '﹣', ''), '－', ''), '–', ''), '—', ''), '/', '')
            ) != LOWER(w.code_search))
          )
        ORDER BY person_id, COALESCE(position_index, 999999), w.code
      `)
      .all();
    for (const row of rows) {
      const codeKey = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code);
      if (codeKey && !rowsByCodeKey.has(codeKey)) rowsByCodeKey.set(codeKey, row);
    }
    cache.looseRows = rowsByCodeKey;
    return rowsByCodeKey;
  }

  function selectedInfoRowsForWorks(works, rowsByCodeKey) {
    const result = [];
    const seen = new Set();
    for (const work of works) {
      for (const value of workCodeKeys(work)) {
        const codeKey = storedWorkCodeKey(value);
        if (!codeKey || seen.has(codeKey)) continue;
        const row = rowsByCodeKey.get(codeKey);
        if (!row) continue;
        seen.add(codeKey);
        result.push(row);
        break;
      }
    }
    return result;
  }

  function infoSummary(row, fallbackCode = "") {
    return {
      code: normalizeWorkCode(row?.code) || fallbackCode || row?.code || "",
      title: row?.title || "",
      javdbUrl: publicRemoteUrl(row?.detail_url),
      releaseDate: row?.release_date || "",
      durationMinutes: null,
      rating: row?.rating ?? null,
      ratingCount: row?.rating_count ?? null,
      hasMagnet: dbBoolOrNull(row?.has_magnet),
      isStreamable: dbBoolOrNull(row?.is_streamable),
      hasSubtitles: dbBoolOrNull(row?.has_subtitles),
      javdbTags: parseJsonTextArray(row?.javdb_tags_json)
    };
  }

  function enrichLocalWorks(localWorks, actorRows = []) {
    if (!actorRows.length || !localWorks.length) return localWorks;

    const localByCodeKey = new Map();
    for (const work of localWorks) {
      for (const codeKey of workCodeKeys(work)) {
        if (!localByCodeKey.has(codeKey)) localByCodeKey.set(codeKey, work);
      }
    }

    const fallbackByWorkId = new Map();
    for (const row of actorRows) {
      const codeKey = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code);
      const work = codeKey ? localByCodeKey.get(codeKey) : null;
      if (!work || fallbackByWorkId.has(work.id)) continue;
      fallbackByWorkId.set(work.id, infoSummary(row, codeKey));
    }

    if (!fallbackByWorkId.size) return localWorks;
    return localWorks.map((work) => {
      const fallback = fallbackByWorkId.get(work.id);
      if (!fallback) return work;
      return {
        ...work,
        infoSummary: {
          ...fallback,
          ...(work.infoSummary || {})
        }
      };
    });
  }

  function enrichLocalWorksWithIndex(localWorks) {
    return enrichLocalWorksWithIndexResult(localWorks).works;
  }

  function enrichLocalWorksWithIndexResult(localWorks) {
    return scopedWorkInfoResult(() => loadEnrichedLocalWorks(localWorks));
  }

  function loadEnrichedLocalWorks(localWorks) {
    const loaded = infoRowsForWorks(localWorks);
    return { works: enrichLocalWorks(localWorks, loaded.rows), cacheable: loaded.cacheable };
  }

  function missingWorkFromRow(person, row, codeKey = "") {
    const code = normalizeWorkCode(row.code) || row.code || "";
    const title = row.title && row.title !== row.code ? row.title : code || row.title || "未下载作品";
    const coverImageId = Number(row.cover_image_id);
    const sourceCoverUrl = row.image_url || row.cover_local_path || "";
    const cachedCoverUrl = Number.isSafeInteger(coverImageId) && coverImageId > 0 && Boolean(row.cover_has_image_blob)
      ? `/media/core-image/${encodeURIComponent(String(coverImageId))}?v=${encodeURIComponent(row.cover_updated_at || "")}`
      : proxiedRemoteImageUrl(row.image_url) || row.cover_local_path || "";
    const cachedCover = cachedCoverUrl ? {
      workId: String(row.work_id || ""),
      coverUrl: cachedCoverUrl,
      sourceCoverUrl,
      source: row.cover_source || "",
      updatedAt: row.cover_updated_at || ""
    } : null;
    return {
      id: createId("m", `${person.id}|${row.detail_url || codeKey}`),
      personId: person.id,
      personName: person.name,
      title,
      directoryName: code,
      relativePath: "",
      coverId: null,
      cachedCover,
      remoteCoverUrl: cachedCoverUrl || proxiedRemoteImageUrl(row.image_url),
      videoCount: 0,
      playableCount: 0,
      imageCount: 0,
      infoCount: 0,
      videos: [],
      images: [],
      infos: [],
      modifiedAt: "",
      missingLocal: true,
      javdbUrl: row.detail_url || "",
      actorUrl: row.actor_url || "",
      infoSummary: infoSummary(row, code)
    };
  }

  function combinedLocalCodeKeys(extraKeys = new Set()) {
    const keys = new Set(localWorkCodeKeys());
    for (const key of extraKeys || []) {
      const codeKey = storedWorkCodeKey(key);
      if (codeKey) keys.add(codeKey);
    }
    return keys;
  }

  function localCodeKeysForRows(rows = [], extraKeys = new Set()) {
    return localCodeKeysForRowsResult(rows, extraKeys).keys;
  }

  function localCodeKeysForRowsResult(rows = [], extraKeys = new Set()) {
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
        console.warn("[core-actor-movies-local-codes]", error.message);
        return { keys: combinedLocalCodeKeys(extraKeys), cacheable: false };
      }
    }
    return { keys, cacheable: true };
  }

  function filterExcludedMissingWorks(works, excludedCodeKeys = new Set()) {
    if (!excludedCodeKeys?.size) return works;
    return works.filter((work) => {
      const codeKey = storedWorkCodeKey(work.infoSummary?.code || work.directoryName || work.title);
      return !codeKey || !excludedCodeKeys.has(codeKey);
    });
  }

  function cachedSearchExclusions(source, excludedCodeKeys) {
    if (!(excludedCodeKeys instanceof Set) || !excludedCodeKeys.size || excludedCodeKeys.size >= source.works.length) {
      return filterExcludedMissingWorks(source.works, excludedCodeKeys);
    }
    const selection = source.filtered;
    if (selection && sameCodeKeys(selection.keys, excludedCodeKeys)) return selection.works.slice();
    const works = filterExcludedMissingWorks(source.works, excludedCodeKeys);
    // Keep one selection on the current catalog. Snapshot the inputs and
    // retain a separate array so callers can edit their returned results.
    source.filtered = { keys: new Set(excludedCodeKeys), works: works.slice() };
    return works;
  }

  function sameCodeKeys(left, right) {
    if (left.size !== right.size) return false;
    for (const key of right) {
      if (!left.has(key)) return false;
    }
    return true;
  }

  function missingSearchWorks(excludedCodeKeys = new Set()) {
    return missingSearchResult(excludedCodeKeys).works;
  }

  function missingSearchResult(excludedCodeKeys = new Set()) {
    return scopedWorkInfoResult(() => loadMissingSearchResult(excludedCodeKeys));
  }

  function loadMissingSearchResult(excludedCodeKeys) {
    const stamp = getSearchStamp();
    if (actorMissingSearchCache?.stamp === stamp) {
      return { works: cachedSearchExclusions(actorMissingSearchCache, excludedCodeKeys), cacheable: true };
    }

    const library = getLibrary();
    const localKeys = localWorkCodeKeys();
    const seen = new Set();
    const works = [];
    const loaded = rowsByPersonResult();
    const byPerson = loaded.rows;

    for (const person of library.people) {
      const personRows = byPerson.get(person.id) || [];
      for (const row of personRows) {
        const codeKey = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code);
        if (!codeKey || seen.has(codeKey) || localKeys.has(codeKey)) continue;
        seen.add(codeKey);
        works.push(missingWorkFromRow(person, row, codeKey));
      }
    }

    const cacheable = loaded.cacheable && workInfoReadCacheable();
    if (cacheable) actorMissingSearchCache = { stamp, works };
    return { works: cacheable ? cachedSearchExclusions(actorMissingSearchCache, excludedCodeKeys)
      : filterExcludedMissingWorks(works, excludedCodeKeys), cacheable };
  }

  function missingSearchWorksForPeople(personIds = [], excludedCodeKeys = new Set()) {
    return missingSearchResultForPeople(personIds, excludedCodeKeys).works;
  }

  function missingSearchResultForPeople(personIds = [], excludedCodeKeys = new Set()) {
    return scopedWorkInfoResult(() => loadMissingSearchResultForPeople(personIds, excludedCodeKeys));
  }

  function loadMissingSearchResultForPeople(personIds, excludedCodeKeys) {
    const ids = normalizePersonIds(personIds);
    if (!ids.length) return { works: [], cacheable: true };
    const library = getLibrary();
    const loaded = rowsForPeopleResult(ids);
    const byPerson = loaded.rows;
    const personRows = ids.flatMap((personId) => byPerson.get(personId) || []);
    // Exact-person searches only need to test the selected filmography's codes.
    // Query those codes through the compact works/local_works indexes instead of
    // synchronously building the full filesystem-derived code index.
    const localResult = localCodeKeysForRowsResult(personRows);
    const localKeys = localResult.keys;
    const seen = new Set();
    const works = [];

    for (const personId of ids) {
      const person = library.peopleById?.get(personId);
      if (!person) continue;
      for (const row of byPerson.get(personId) || []) {
        const codeKey = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code);
        if (!codeKey || seen.has(codeKey) || localKeys.has(codeKey)) continue;
        seen.add(codeKey);
        works.push(missingWorkFromRow(person, row, codeKey));
      }
    }
    return { works: filterExcludedMissingWorks(works, excludedCodeKeys), cacheable: loaded.cacheable && localResult.cacheable };
  }

  function missingWorksForPerson(person, personRows, excludedCodeKeys = new Set()) {
    return missingWorksResultForPerson(person, personRows, excludedCodeKeys).works;
  }

  function missingWorksResultForPerson(person, personRows, excludedCodeKeys = new Set()) {
    return scopedWorkInfoResult(() => loadMissingWorksResultForPerson(person, personRows, excludedCodeKeys));
  }

  function loadMissingWorksResultForPerson(person, personRows, excludedCodeKeys) {
    const loaded = personRows === undefined ? rowsForPeopleResult([person.id]) : null;
    const id = loaded ? normalizePersonIds([person.id])[0] : "";
    const actualRows = loaded ? loaded.rows.get(id) || [] : personRows;
    const localResult = localCodeKeysForRowsResult(actualRows, excludedCodeKeys);
    const localKeys = localResult.keys;
    const seen = new Set();
    const missing = [];

    for (const row of actualRows) {
      const codeKey = storedWorkCodeKey(row.code_key) || looseWorkCodeKey(row.code);
      if (!codeKey || seen.has(codeKey) || localKeys.has(codeKey)) continue;
      seen.add(codeKey);
      missing.push(missingWorkFromRow(person, row, codeKey));
    }

    return { works: missing, cacheable: (loaded?.cacheable ?? true) && localResult.cacheable };
  }

  function invalidate() {
    actorMovieCache = null;
    actorMovieByCodeKeyCache = null;
    actorMissingSearchCache = null;
    actorMoviePersonCache = null;
    actorMoviePersonIdCache = null;
    actorMovieInfoByCodeKeyCache = null;
  }

  function invalidateSearch() {
    actorMissingSearchCache = null;
  }

  function setRowsCache(value) {
    actorMovieCache = value;
    actorMovieByCodeKeyCache = null;
    actorMissingSearchCache = null;
    actorMoviePersonCache = null;
    actorMoviePersonIdCache = null;
    actorMovieInfoByCodeKeyCache = null;
  }

  return {
    enrichLocalWorks,
    enrichLocalWorksWithIndex,
    enrichLocalWorksWithIndexResult,
    infoSummary,
    invalidate,
    invalidateSearch,
    missingSearchWorks,
    missingSearchWorksForPeople,
    missingSearchResult,
    missingSearchResultForPeople,
    missingWorkFromRow,
    missingWorksForPerson,
    missingWorksResultForPerson,
    mergedRows,
    mergedRowsResult,
    hasMergedRows,
    hasMergedRowsResultForPeople,
    rows,
    rowsByCodeKey,
    rowsByPerson,
    rowsForPeople,
    rowsForWorks,
    setRowsCache
  };
}
