import { DatabaseSync } from "node:sqlite";
import { createWeightedCacheBudget } from "./work-cache-budget.js";
import { parseInfoMetadata } from "../../../../../lib/info-metadata.js";

const MISSING_PREFIX_CACHE_LIMIT = 128;
const MISSING_PREFIX_WORK_BUDGET = 50_000;
const MISSING_PREFIX_MAX_KEY_LENGTH = 128;
const MISSING_PREFIX_SORT_LIMIT = 8_192;

export function createMissingCodeSearchService({
  dbBoolOrNull,
  getCoverStamp = () => "",
  getCoreDb,
  getSourceStamp = () => "",
  normalizeWorkCode,
  parseJsonTextArray,
  proxiedRemoteImageUrl,
  publicRemoteUrl,
  storedWorkCodeKey,
  warn = console.warn
}) {
  // These buckets own missing-work DTOs, rather than references to the local
  // library. Limit both their record count and request-derived metadata.
  const prefixBudget = createWeightedCacheBudget(MISSING_PREFIX_WORK_BUDGET, MISSING_PREFIX_CACHE_LIMIT);
  let coverWorkIdsCache = null;
  let missingWorkIndexCache = { stamp: "", prefixes: new Map() };
  let readScope = null;

  function withReadStatus(callback) {
    const previous = readScope;
    const scope = {
      cacheable: true,
      failures: previous?.failures || new Map(),
      exactStatements: previous?.exactStatements || new Map()
    };
    readScope = scope;
    try {
      return { value: callback(), cacheable: scope.cacheable };
    } catch (error) {
      scope.cacheable = false;
      throw error;
    } finally {
      readScope = previous;
      if (previous && !scope.cacheable) previous.cacheable = false;
    }
  }

  function readCacheable() {
    return readScope?.cacheable !== false;
  }

  function markReadFailure() {
    if (readScope) readScope.cacheable = false;
  }

  function coverWorkIds() {
    const stamp = String(getCoverStamp() || "");
    if (coverWorkIdsCache?.stamp === stamp) return { ids: coverWorkIdsCache.ids, cacheable: true };

    let db;
    try {
      db = getCoreDb();
      const failed = readScope?.failures.get(stamp)?.get(db);
      if (failed) {
        markReadFailure();
        return failed;
      }
      const rows = db.prepare(`
        SELECT image.owner_id
        FROM fanhao_images.images image
        WHERE image.owner_type = 'work'
          AND image.kind = 'cover'
        GROUP BY image.owner_id
      `).all();
      const ids = new Set(rows.map((row) => String(row.owner_id)));
      coverWorkIdsCache = { stamp, ids };
      return { ids, cacheable: true };
    } catch (error) {
      warn("[fast-code-search-covers]", error?.message || error);
      markReadFailure();
      const failed = { ids: coverWorkIdsCache?.ids || new Set(), cacheable: false };
      if (readScope) {
        let owners = readScope.failures.get(stamp);
        if (!owners) readScope.failures.set(stamp, owners = new Map());
        owners.set(db, failed);
      }
      return failed;
    }
  }

  function search(rawQuery, { exact = false } = {}) {
    return withReadStatus(() => loadSearch(rawQuery, exact)).value;
  }

  function loadSearch(rawQuery, exact) {
    const prefix = storedWorkCodeKey(rawQuery);
    if (!prefix) return [];

    try {
      const entries = missingWorkPrefix(prefix, exact);
      const start = lowerBound(entries, prefix);
      const works = [];
      for (let index = start; index < entries.length && entries[index].key.startsWith(prefix); index += 1) {
        const entry = entries[index];
        if (exact && entry.key !== prefix) break;
        works.push(exact ? { ...entry.work, indexedCode: entry.code } : entry.work);
      }
      return works;
    } catch (error) {
      warn("[fast-code-search]", error?.message || error);
      markReadFailure();
      return [];
    }
  }

  function missingWorkPrefix(prefix, exact) {
    const stamp = `${getSourceStamp()}:${getCoverStamp()}`;
    if (missingWorkIndexCache.stamp !== stamp) {
      prefixBudget.clear();
      missingWorkIndexCache = { stamp, prefixes: new Map() };
    }
    for (let length = Math.min(prefix.length, MISSING_PREFIX_MAX_KEY_LENGTH); length > 0; length -= 1) {
      const cached = prefixBudget.read(missingWorkIndexCache.prefixes, prefix.slice(0, length));
      if (cached) return cached;
    }

    const covers = coverWorkIds();
    const owner = getCoreDb();
    const needle = exact ? prefix : `${prefix}%`;
    const exactStatements = exact ? readScope.exactStatements : null;
    let statement = exactStatements?.get(owner);
    if (!statement) {
      const codePredicate = exact ? "w.code_search = ?" : missingPrefixPredicate(owner, needle);
      statement = prepareMissingWorkStatement(owner, codePredicate);
      // An exact statement serves this connection for the batch without
      // retaining the statement or its results beyond the read scope.
      exactStatements?.set(owner, statement);
    }
    let rows;
    try {
      rows = statement.all(needle);
    } catch (error) {
      exactStatements?.delete(owner);
      throw error;
    }
    const entries = rows.map((row) => ({
      key: String(row.code_key || ""),
      code: row.code,
      work: lightweightMissingWork(row, covers.ids.has(String(row.work_id)))
    }));
    if (!exact && covers.cacheable && prefix.length <= MISSING_PREFIX_MAX_KEY_LENGTH) {
      prefixBudget.write(missingWorkIndexCache.prefixes, prefix, entries, entries.length);
    }
    return entries;
  }

  function prepareMissingWorkStatement(owner, codePredicate) {
    const metadataColumns = new Set(["fields_json", "javdb_tags_json"]);
    while (true) {
      try {
        return owner.prepare(`
        SELECT
          CAST(w.id AS TEXT) AS work_id,
          w.code_search AS code_key,
          w.code,
          w.title,
          w.release_date,
          w.duration_minutes,
          w.rating,
          w.rating_count,
          w.has_magnet,
          w.is_streamable,
          w.has_subtitles,
          w.updated_at,
          ${metadataColumns.has("javdb_tags_json") ? "w.javdb_tags_json" : "NULL AS javdb_tags_json"},
          ${metadataColumns.has("fields_json") ? compactTagFieldsSql() : "NULL"} AS trait_fields_json
        FROM works w
        WHERE w.status = 'ok'
          AND ${codePredicate}
          AND NOT EXISTS (
            SELECT 1
            FROM works local_code
            JOIN local_works lw ON lw.work_id = local_code.id
            WHERE local_code.code_search = w.code_search
        )
        ORDER BY w.code_search, w.id
      `);
      } catch (error) {
        const missing = /no such column:\s+(?:w\.)?(fields_json|javdb_tags_json)\b/i.exec(String(error?.message || ""))?.[1];
        if (!missing || !metadataColumns.delete(missing)) throw error;
      }
    }
  }

  function lowerBound(entries, prefix) {
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (entries[middle].key < prefix) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  function hydrate(works = []) {
    return withReadStatus(() => loadHydrate(works)).value;
  }

  function loadHydrate(works) {
    const pending = (Array.isArray(works) ? works : []).filter((work) => work?.missingCodeSearchPending && /^\d+$/.test(String(work.id || "")));
    if (!pending.length) return works;

    try {
      const placeholders = pending.map(() => "?").join(", ");
      const rows = getCoreDb().prepare(`
        SELECT
          CAST(w.id AS TEXT) AS work_id,
          w.javdb_tags_json,
          CAST((
            SELECT wp.person_id
            FROM work_people wp
            WHERE wp.work_id = w.id AND wp.role = 'actor'
            ORDER BY wp.sort_order, wp.person_id
            LIMIT 1
          ) AS TEXT) AS person_id,
          (
            SELECT p.name
            FROM work_people wp
            JOIN people p ON p.id = wp.person_id
            WHERE wp.work_id = w.id AND wp.role = 'actor'
            ORDER BY wp.sort_order, wp.person_id
            LIMIT 1
          ) AS person_name,
          (
            SELECT ref.url
            FROM work_external_refs ref
            WHERE ref.work_id = w.id AND ref.provider = 'javdb-video'
            LIMIT 1
          ) AS detail_url,
          (
            SELECT image.remote_url
            FROM fanhao_images.images image
            WHERE image.owner_type = 'work'
              AND image.owner_id = w.id
              AND image.kind = 'cover'
            ORDER BY image.id
            LIMIT 1
          ) AS image_url
        FROM works w
        WHERE w.id IN (${placeholders})
      `).all(...pending.map((work) => Number(work.id)));
      const detailsById = new Map(rows.map((row) => [String(row.work_id), row]));
      for (const work of pending) hydrateWork(work, detailsById.get(String(work.id)) || null);
    } catch (error) {
      warn("[fast-code-search-hydrate]", error?.message || error);
      markReadFailure();
    }
    return works;
  }

  function lightweightMissingWork(row, hasCover) {
    const code = normalizeWorkCode(row.code) || row.code || "";
    const fields = Object.create(null);
    let tagFields = [];
    try { tagFields = JSON.parse(row.trait_fields_json || "[]"); } catch { /* A confirmed absent optional field carries no tags. */ }
    for (const field of Array.isArray(tagFields) ? tagFields : []) {
      const key = String(field?.label || field?.name || field?.key || "").trim();
      if (!key || field?.value === null || field?.value === undefined) continue;
      fields[key] = Object.hasOwn(fields, key) ? [fields[key], field.value].flat() : field.value;
    }
    const tags = compactLabels(parseInfoMetadata(JSON.stringify(fields)).tags);
    const javdbTags = compactLabels(parseJsonTextArray(row.javdb_tags_json, { maxLength: 80, maxItems: 128 }));
    const retained = new Set(compactLabels([...tags, ...javdbTags]).map((tag) => tag.toLowerCase()));
    return {
      id: row.work_id,
      personId: "",
      personName: "",
      title: row.title && row.title !== row.code ? row.title : code || row.title || "未下载作品",
      directoryName: code,
      relativePath: "",
      coverId: null,
      remoteCoverUrl: "",
      videoCount: 0,
      playableCount: 0,
      imageCount: 0,
      infoCount: 0,
      videos: [],
      images: [],
      infos: [],
      modifiedAt: row.updated_at || "",
      missingLocal: true,
      missingCodeSearchPending: true,
      missingCodeSearchTraitsReady: true,
      searchHasCover: hasCover,
      javdbUrl: "",
      actorUrl: "",
      infoSummary: {
        code,
        title: row.title || "",
        javdbUrl: "",
        releaseDate: row.release_date || "",
        durationMinutes: row.duration_minutes ?? null,
        rating: row.rating ?? null,
        ratingCount: row.rating_count ?? null,
        hasMagnet: dbBoolOrNull(row.has_magnet),
        isStreamable: dbBoolOrNull(row.is_streamable),
        hasSubtitles: dbBoolOrNull(row.has_subtitles),
        tags,
        javdbTags: javdbTags.filter((tag) => retained.has(tag.toLowerCase()))
      }
    };
  }

  function hydrateWork(work, row) {
    delete work.missingCodeSearchPending;
    if (!row) return;
    const detailUrl = publicRemoteUrl(row.detail_url);
    work.personId = row.person_id || "";
    work.personName = row.person_name || "";
    work.remoteCoverUrl = proxiedRemoteImageUrl(row.image_url);
    work.javdbUrl = detailUrl;
    work.infoSummary.javdbUrl = detailUrl;
    if (!work.missingCodeSearchTraitsReady) {
      work.infoSummary.javdbTags = compactLabels(parseJsonTextArray(row.javdb_tags_json, { maxLength: 80, maxItems: 128 }));
    }
  }

  function prewarm() {
    withReadStatus(coverWorkIds);
  }

  return { hydrate, prewarm, search, withReadStatus, readCacheable };
}

function missingPrefixPredicate(db, needle) {
  if (db instanceof DatabaseSync) {
    try {
      // Bound the probe to a small prefix range before sorting projected work rows.
      const broad = db.prepare(`SELECT 1 FROM works INDEXED BY idx_works_status_code_search_nocase
        WHERE status = 'ok' AND code_search LIKE ? LIMIT 1 OFFSET ?`).get(needle, MISSING_PREFIX_SORT_LIMIT);
      // Unary plus keeps the LIKE test while letting the binary index deliver key order.
      if (broad) return "+w.code_search LIKE ?";
    } catch { /* Older schemas can still run the original query. */ }
  }
  return "w.code_search LIKE ?";
}

function compactLabels(values) {
  const labels = [], seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== "string") continue;
    const label = value.replace(/\s+/g, " ").trim();
    const key = label.toLowerCase();
    if (!label || label.length > 80 || seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
    if (labels.length === 128) break;
  }
  return labels;
}

function compactTagFieldsSql() {
  // Project only category fields in SQLite: no synopsis/raw metadata is copied
  // into every prefix DTO. The sidecar parser still owns value/list syntax.
  const field = "CASE WHEN trait_field.type = 'object' THEN trait_field.value ELSE '{}' END";
  const keys = ["label", "name", "key"].map((key) => `NULLIF(NULLIF(json_extract(${field}, '$.${key}'), ''), 0)`);
  let label = `lower(COALESCE(${keys.join(", ")}, ''))`;
  for (const character of ". _-:：/\\()[]【】（）\t\r\n") label = `replace(${label}, '${character}', '')`;
  return `(SELECT json_group_array(json(${field}))
    FROM json_each(CASE WHEN json_valid(w.fields_json)
      THEN CASE WHEN json_type(w.fields_json) = 'array' THEN w.fields_json ELSE '[]' END
      ELSE '[]' END) AS trait_field
    WHERE ${label} IN ('tags','genres','genre','category','categories','类别','類別','分类','分類','カテゴリ'))`;
}
