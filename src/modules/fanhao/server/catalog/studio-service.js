import { DatabaseSync } from "node:sqlite";
import { isProxy } from "node:util/types";
import { createWeightedCacheBudget, normalizeWorkSortMode } from "../works/work-cache-budget.js";
import { studioMarkFields } from "../../../../../lib/studio-marks.js";

const DEFAULT_STUDIO_SORT = "releaseDesc";
const STUDIO_DETAIL_PREWARM_PAGE_SIZE = 48;
const STUDIO_DETAIL_PREWARM_LIMIT = 12;
const STUDIO_PAGE_CACHE_LIMIT = 256;
const STUDIO_SUMMARY_CACHE_LIMIT = 32;
const STUDIO_SOURCE_CACHE_LIMIT = 128;
const STUDIO_FILTER_CACHE_LIMIT = 96;
const STUDIO_SORT_CACHE_LIMIT = 32;
// Source, filtered, and ordered arrays share one reference budget. The page
// budget fits 256 ordinary 48-row responses while excluding oversized pages.
const STUDIO_DERIVED_WORK_REFERENCE_BUDGET = 4_000_000;
const STUDIO_PAGE_WORK_BUDGET = 12288;

function prepareRankedMakerSummaries(db, original, args, summary, order, { limit, linkCount }) {
  try {
    const shape = db.prepare(`
      SELECT COUNT(*) = 5
        AND COUNT(*) FILTER (WHERE schema = 'main' AND type = 'table' AND wr = 0) = 5
        AND EXISTS (SELECT 1 FROM pragma_table_xinfo('makers','main')
                    WHERE name = 'id' AND type = 'INTEGER' AND pk = 1 AND hidden = 0)
        AND (SELECT COUNT(*) FROM pragma_table_xinfo('work_makers','main')
             WHERE name IN ('maker_id','work_id') AND type = 'INTEGER' AND hidden = 0) = 2
        AND EXISTS (SELECT 1 FROM pragma_table_xinfo('local_works','main')
                    WHERE name = 'work_id' AND type = 'INTEGER' AND hidden = 0)
        AS eligible
      FROM pragma_table_list()
      WHERE name COLLATE NOCASE IN ('makers','maker_external_refs','work_makers','works','local_works')
    `).get();
    if (shape?.eligible !== 1) return null;

    // The existing grouped query returns a bare ref.url. Keep the same
    // reference and work traversal when multiple rows tie on release date.
    const originalPlan = db.prepare(`EXPLAIN QUERY PLAN ${original.sourceSQL}`).all(...args).map(row => row.detail);
    if (originalPlan[0] !== "SCAN m" || originalPlan.includes("USE TEMP B-TREE FOR GROUP BY")) return null;
    const outerJoins = originalPlan.slice(1);

    for (const seek of [true, false]) {
      // Without a persistent reverse index, scan the link table against a
      // small local set and retain the original maker scan and autoindexes.
      if (!seek && db.prepare("SELECT COUNT(*) * 8 > ? AS dense FROM local_works").get(linkCount)?.dense !== 0) break;
      const sql = `
        WITH local_counts AS MATERIALIZED (
          SELECT local_link.maker_id, COUNT(DISTINCT local.work_id) AS work_count
          FROM (SELECT DISTINCT work_id FROM local_works) local
          ${seek ? "CROSS JOIN" : "JOIN"} work_makers local_link ON local.work_id = local_link.work_id
          GROUP BY local_link.maker_id
        ), ranked_makers AS MATERIALIZED (
          SELECT m.id FROM makers m LEFT JOIN local_counts local ON local.maker_id = m.id
          ORDER BY COALESCE(local.work_count, 0) DESC, m.name, m.id
          LIMIT ?
        )
        ${summary} WHERE ${seek ? "m.id" : "m.id + 0"} IN (SELECT id FROM ranked_makers) ${order}
      `;
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(limit).map(row => row.detail);
      const matchesRankPath = seek
        ? plan[0] === "SEARCH m USING INTEGER PRIMARY KEY (rowid=?)"
          && plan.some(detail => /^SEARCH local_link USING (?:COVERING )?INDEX .+ \(work_id=\?\)$/u.test(detail))
        : plan[0] === "SCAN m"
          && plan.includes("SEARCH local USING AUTOMATIC COVERING INDEX (work_id=?)");
      if (matchesRankPath && outerJoins.every((detail, index) => detail === plan.at(index - outerJoins.length))) return db.prepare(sql);
    }
  } catch {
    return null;
  }
  return null;
}

export function createStudioService({
  clampInteger,
  filterWorkList = (works) => works,
  getCoreDb,
  getLibrary,
  getStamp,
  pagedWorksPayload,
  prewarmCoreWorkCovers = () => {},
  prewarmWorkInfoDetails = () => {},
  publicRemoteUrl,
  sortWorkList,
  userStateStamp = () => "",
  workClassificationService = { filterForRequest: (works) => works, visibilityStamp: () => "" },
  workFacets,
  workQueryStamp = () => "",
  withWorkInfoReadStatus = (callback) => ({ value: callback(), cacheable: true }),
  workInfoReadCacheable = () => true
}) {
  let studioHierarchyCache = null;
  let studioDetailCacheStamp = null;
  let studioPageCacheStamp = null;
  let studioSummaryPayloadCacheStamp = null;
  let studioSummaryRowsCache = null;
  const studioMakerCache = new Map();
  const studioPageCache = new Map();
  const studioSummaryPayloadCache = new Map();
  const studioWorksCache = new Map();
  const derivedBudget = createWeightedCacheBudget(STUDIO_DERIVED_WORK_REFERENCE_BUDGET);
  const pageBudget = createWeightedCacheBudget(STUDIO_PAGE_WORK_BUDGET);

  function ensureDetailCaches(stamp) {
    if (studioDetailCacheStamp === stamp) return;
    studioDetailCacheStamp = stamp;
    studioMakerCache.clear();
    derivedBudget.clear();
  }

  function ensureCatalog({ force = false } = {}) {
    const stamp = getStamp();
    ensureDetailCaches(stamp);
    if (!force && studioHierarchyCache?.stamp === stamp) return studioHierarchyCache;
    const db = getCoreDb();
    const counts = db
      .prepare(
        `
        SELECT
          (SELECT COUNT(*) FROM makers) AS maker_count,
          (SELECT COUNT(*) FROM series) AS series_count,
          (SELECT COUNT(*) FROM work_makers) AS link_count
        `
      )
      .get();
    studioHierarchyCache = {
      stamp,
      makerCount: Number(counts?.maker_count || 0),
      seriesCount: Number(counts?.series_count || 0),
      prefixCount: 0,
      linkCount: Number(counts?.link_count || 0),
      syncedAt: new Date().toISOString()
    };
    return studioHierarchyCache;
  }

  function prefixRowsForMaker(makerId) {
    return [];
  }

  function seriesRowsForMaker(makerId) {
    return getCoreDb()
      .prepare(
        `
        SELECT
          CAST(s.id AS TEXT) AS series_id,
          CAST(s.maker_id AS TEXT) AS maker_id,
          s.name,
          s.name_search AS normalized_name,
          s.kind,
          ref.url AS javdb_url,
          '' AS primary_prefix,
          s.source,
          COUNT(DISTINCT ws.work_id) AS work_count,
          COUNT(DISTINCT lw.work_id) AS local_work_count,
          MIN(w.release_date) AS first_release_date,
          MAX(w.release_date) AS latest_release_date
        FROM series s
        LEFT JOIN series_external_refs ref ON ref.series_id = s.id
        LEFT JOIN work_series ws ON ws.series_id = s.id
        LEFT JOIN works w ON w.id = ws.work_id
        LEFT JOIN local_works lw ON lw.work_id = ws.work_id
        WHERE maker_id = ?
        GROUP BY s.id
        ORDER BY work_count DESC, s.name
        `
      )
      .all(Number(makerId));
  }

  function publicSeries(row, prefixRows = []) {
    const prefixes = prefixRows
      .filter((item) => item.series_id === row.series_id)
      .map((item) => ({
        prefix: item.prefix,
        source: item.source || "",
        confidence: item.confidence ?? 1,
        workCount: item.work_count || 0,
        localWorkCount: item.local_work_count || 0
      }));
    return {
      id: row.series_id,
      makerId: row.maker_id,
      name: row.name || "",
      kind: row.kind || "series",
      url: publicRemoteUrl(row.javdb_url),
      primaryPrefix: row.primary_prefix || prefixes[0]?.prefix || "",
      prefixes,
      source: row.source || "",
      workCount: row.work_count || 0,
      localWorkCount: row.local_work_count || 0,
      firstReleaseDate: row.first_release_date || "",
      latestReleaseDate: row.latest_release_date || ""
    };
  }

  function publicMaker(row, seriesRows = [], prefixRows = []) {
    return {
      id: row.maker_id,
      name: row.name || "",
      ...studioMarkFields(row.name),
      url: publicRemoteUrl(row.javdb_url),
      source: row.source || "",
      workCount: row.work_count || 0,
      localWorkCount: row.local_work_count || 0,
      firstReleaseDate: row.first_release_date || "",
      latestReleaseDate: row.latest_release_date || "",
      series: seriesRows.map((seriesRow) => publicSeries(seriesRow, prefixRows)),
      prefixes: prefixRows
        .filter((item) => !item.series_id)
        .map((item) => ({
          prefix: item.prefix,
          source: item.source || "",
          confidence: item.confidence ?? 1,
          workCount: item.work_count || 0,
          localWorkCount: item.local_work_count || 0
        }))
    };
  }

  function publicMakerSummary(row) {
    return {
      id: row.maker_id,
      name: row.name || "",
      ...studioMarkFields(row.name),
      url: publicRemoteUrl(row.javdb_url),
      source: row.source || "",
      workCount: row.work_count || 0,
      localWorkCount: row.local_work_count || 0,
      firstReleaseDate: row.first_release_date || "",
      latestReleaseDate: row.latest_release_date || ""
    };
  }

  function summaries(url) {
    const sync = ensureCatalog();
    const limit = clampInteger(url.searchParams.get("limit"), 120, 1, 1000);
    const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
    const localFirst = url.searchParams.get("sort") === "localCount";
    ensureSummaryPayloadCache(sync.stamp);
    const cacheKey = JSON.stringify([q, limit, localFirst]);
    const cached = readLru(studioSummaryPayloadCache, cacheKey);
    if (cached) return cached;
    const rows = q || localFirst ? querySummaryRows(q, limit, localFirst, sync) : cachedSummaryRows(sync.stamp).slice(0, limit);
    const makers = rows.map(publicMakerSummary);
    const payload = { sync, count: makers.length, makers };
    if (localFirst) payload.total = q ? Number(rows[0]?.matched_count || 0) : sync.makerCount;
    writeLru(studioSummaryPayloadCache, cacheKey, payload, STUDIO_SUMMARY_CACHE_LIMIT);
    return payload;
  }

  function ensureSummaryPayloadCache(stamp) {
    if (studioSummaryPayloadCacheStamp === stamp) return;
    studioSummaryPayloadCacheStamp = stamp;
    studioSummaryPayloadCache.clear();
  }

  function cachedSummaryRows(stamp) {
    if (studioSummaryRowsCache?.stamp === stamp) return studioSummaryRowsCache.rows;
    const rows = querySummaryRows("", 1000);
    studioSummaryRowsCache = { stamp, rows };
    return rows;
  }

  function querySummaryRows(q, limit, localFirst = false, { makerCount = 0, linkCount = 0 } = {}) {
    const like = localFirst ? "LIKE ? ESCAPE '\\'" : "LIKE ?";
    const term = localFirst ? q.replace(/[\\%_]/g, "\\$&") : q;
    const db = getCoreDb();
    const summary = `
        SELECT
          CAST(m.id AS TEXT) AS maker_id,
          m.name,
          m.name_search AS normalized_name,
          ref.url AS javdb_url,
          m.source,
          COUNT(DISTINCT wm.work_id) AS work_count,
          COUNT(DISTINCT lw.work_id) AS local_work_count,
          MIN(w.release_date) AS first_release_date,
          MAX(w.release_date) AS latest_release_date
          ${localFirst && q ? ", COUNT(*) OVER () AS matched_count" : ""}
        FROM makers m
        LEFT JOIN maker_external_refs ref ON ref.maker_id = m.id
        LEFT JOIN work_makers wm ON wm.maker_id = m.id
        LEFT JOIN works w ON w.id = wm.work_id
        LEFT JOIN local_works lw ON lw.work_id = wm.work_id
    `;
    const order = `GROUP BY m.id ORDER BY ${localFirst ? "local_work_count DESC, m.name, m.id" : "work_count DESC, name"}`;
    const args = [q, `%${term}%`, `%${term}%`, limit];
    const original = db.prepare(`${summary} WHERE (? = '' OR m.name_search ${like} OR m.name ${like}) ${order} LIMIT ?`);
    if (!localFirst || q || limit * 2 >= makerCount || isProxy(db)
        || Object.getPrototypeOf(db) !== DatabaseSync.prototype || db.isTransaction !== false) return original.all(...args);

    db.exec("BEGIN");
    try {
      const ranked = prepareRankedMakerSummaries(db, original, args, summary, order, { limit, linkCount });
      const rows = ranked ? ranked.all(limit) : original.all(...args);
      db.exec("COMMIT");
      return rows;
    } catch (error) {
      try { if (db.isTransaction) db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  function prewarm() {
    return withWorkInfoReadStatus(prewarmValue).value;
  }

  function prewarmValue() {
    const sync = ensureCatalog();
    const rows = cachedSummaryRows(sync.stamp);
    summaries(new URL("http://fanhao.local/api/studios?limit=500"));
    prewarmDetails(rows);
  }

  function prewarmDetails(rows) {
    const db = getCoreDb();
    const pageWorks = [];
    const pageWorkIds = new Set();
    for (const row of rows) {
      const makerId = String(row.maker_id || "");
      if (!makerId) continue;
      cachedMakerDetail(makerId, db);
      const workSet = cachedStudioWorks(makerId, "all", db);
      const sorted = cachedSortedStudioWorks(workSet, DEFAULT_STUDIO_SORT);
      for (const work of sorted.slice(0, STUDIO_DETAIL_PREWARM_PAGE_SIZE)) {
        if (!work?.id || pageWorkIds.has(work.id)) continue;
        pageWorkIds.add(work.id);
        pageWorks.push(work);
      }
    }
    prewarmCoreWorkCovers(pageWorks);
    prewarmWorkInfoDetails(pageWorks);
    for (const row of rows.slice(0, STUDIO_DETAIL_PREWARM_LIMIT)) {
      const makerId = String(row.maker_id || "");
      if (!makerId) continue;
      for (const limit of [32, STUDIO_DETAIL_PREWARM_PAGE_SIZE]) {
        detailPayloadValue(makerId, new URL(`http://fanhao.local/api/studios/${makerId}?seriesId=all&sort=${DEFAULT_STUDIO_SORT}&limit=${limit}&offset=0`));
      }
    }
  }

  function detailPayload(makerId, url) {
    return withWorkInfoReadStatus(() => detailPayloadValue(makerId, url)).value;
  }

  function detailPayloadValue(makerId, url) {
    const sync = ensureCatalog();
    ensurePageCache(sync.stamp);
    const db = getCoreDb();
    const requestedSeriesId = String(url.searchParams.get("seriesId") || "all").trim() || "all";
    const selectedSeriesId = requestedSeriesId === "all" || /^\d+$/.test(requestedSeriesId) ? requestedSeriesId : "all";
    const maker = cachedMakerDetail(makerId, db);
    if (!maker) return null;
    const workSet = cachedStudioWorks(makerId, selectedSeriesId, db);
    const filter = String(url.searchParams.get("filter") || "all").trim() || "all";
    const sort = url.searchParams.get("sort") || DEFAULT_STUDIO_SORT;
    const pageCacheKey = detailPageCacheKey(makerId, selectedSeriesId, filter, sort, url);
    const cachedPage = pageBudget.read(studioPageCache, pageCacheKey);
    if (cachedPage) return cachedPage;
    const filteredWorkSet = cachedFilteredStudioWorks(workSet, filter, url);
    const sorted = cachedSortedStudioWorks(filteredWorkSet, sort);
    const payload = {
      sync,
      studio: maker.studio,
      selectedSeriesId,
      ...pagedWorksPayload(sorted, url, { filter, facets: cachedStudioFacets(workSet) })
    };
    if (workInfoReadCacheable() !== false) pageBudget.write(studioPageCache, pageCacheKey, payload, payload.works.length, STUDIO_PAGE_CACHE_LIMIT);
    return payload;
  }

  function cachedSortedStudioWorks(workSet, sort) {
    const key = normalizeWorkSortMode(sort);
    const cached = derivedBudget.read(workSet.sortedByMode, key);
    if (cached) return cached;
    const sorted = sortWorkList(workSet.works, key);
    return workInfoReadCacheable() !== false
      ? derivedBudget.write(workSet.sortedByMode, key, sorted, sorted.length, STUDIO_SORT_CACHE_LIMIT)
      : sorted;
  }

  function ensurePageCache(stamp) {
    const nextStamp = `${stamp}:${queryStamp()}`;
    if (studioPageCacheStamp === nextStamp) return;
    studioPageCacheStamp = nextStamp;
    pageBudget.clear(studioPageCache);
  }

  function detailPageCacheKey(makerId, selectedSeriesId, filter, sort, url) {
    return JSON.stringify([
      String(makerId || ""),
      selectedSeriesId,
      filter,
      sort,
      ...visibilityFlags(url),
      url.searchParams.get("limit") || "",
      url.searchParams.get("offset") || "0"
    ]);
  }

  function cachedStudioFacets(workSet) {
    const stamp = queryStamp();
    if (workSet.facetsCache?.stamp === stamp) return workSet.facetsCache.facets;
    const facets = workFacets(workSet.works);
    if (workInfoReadCacheable() !== false) workSet.facetsCache = { stamp, facets };
    return facets;
  }

  function queryStamp() {
    return JSON.stringify([workQueryStamp(), userStateStamp(), workClassificationService.visibilityStamp?.() || ""]);
  }

  function visibilityFlags(url) {
    return ["includeCompilation", "includeMissingLocal"].map((name) => !url.searchParams.has(name) || url.searchParams.get(name) === "1");
  }

  function cachedFilteredStudioWorks(workSet, filter, url) {
    const stamp = queryStamp();
    if (workSet.queryCacheStamp !== stamp) {
      workSet.queryCacheStamp = stamp;
      for (const filtered of workSet.filteredByMode.values()) derivedBudget.clear(filtered.sortedByMode);
      derivedBudget.clear(workSet.filteredByMode);
      derivedBudget.clear(workSet.sortedByMode);
    }
    const normalizedFilter = [...new Set(filter.split(",").map((item) => item.trim()).filter((item) => item && item !== "all"))].sort().join(",") || "all";
    const key = JSON.stringify([normalizedFilter, ...visibilityFlags(url)]);
    let filtered = derivedBudget.read(workSet.filteredByMode, key);
    if (!filtered) {
      const visible = workClassificationService.filterForRequest(workSet.works, url, filter);
      filtered = {
        works: filterWorkList(visible, filter),
        sortedByMode: normalizedFilter === "all" && visible.length === workSet.works.length ? workSet.sortedByMode : new Map()
      };
      if (workInfoReadCacheable() !== false) derivedBudget.write(workSet.filteredByMode, key, filtered, filtered.works.length, STUDIO_FILTER_CACHE_LIMIT);
    }
    return filtered;
  }

  function cachedMakerDetail(makerId, db) {
    const cacheKey = String(makerId);
    if (studioMakerCache.has(cacheKey)) return readLru(studioMakerCache, cacheKey);
    const row = db
      .prepare(
        `
        SELECT
          CAST(m.id AS TEXT) AS maker_id,
          m.name,
          m.name_search AS normalized_name,
          ref.url AS javdb_url,
          m.source,
          COUNT(DISTINCT wm.work_id) AS work_count,
          COUNT(DISTINCT lw.work_id) AS local_work_count,
          MIN(w.release_date) AS first_release_date,
          MAX(w.release_date) AS latest_release_date
        FROM makers m
        LEFT JOIN maker_external_refs ref ON ref.maker_id = m.id
        LEFT JOIN work_makers wm ON wm.maker_id = m.id
        LEFT JOIN works w ON w.id = wm.work_id
        LEFT JOIN local_works lw ON lw.work_id = wm.work_id
        WHERE m.id = ?
        GROUP BY m.id
        `
      )
      .get(Number(makerId));
    if (!row) {
      writeLru(studioMakerCache, cacheKey, null, STUDIO_SOURCE_CACHE_LIMIT);
      return null;
    }
    const seriesRows = seriesRowsForMaker(makerId);
    const prefixRows = prefixRowsForMaker(makerId);
    const detail = { studio: publicMaker(row, seriesRows, prefixRows) };
    writeLru(studioMakerCache, cacheKey, detail, STUDIO_SOURCE_CACHE_LIMIT);
    return detail;
  }

  function cachedStudioWorks(makerId, selectedSeriesId, db) {
    const cacheKey = `${makerId}:${selectedSeriesId}`;
    const cached = derivedBudget.read(studioWorksCache, cacheKey);
    if (cached) return cached;
    const filterBySeries = selectedSeriesId !== "all";
    const linkRows = filterBySeries
      ? db.prepare("SELECT DISTINCT CAST(wm.work_id AS TEXT) AS work_id FROM work_makers wm JOIN work_series ws ON ws.work_id = wm.work_id JOIN local_works lw ON lw.work_id = wm.work_id WHERE wm.maker_id = ? AND ws.series_id = ?").all(Number(makerId), Number(selectedSeriesId))
      : db.prepare("SELECT DISTINCT CAST(wm.work_id AS TEXT) AS work_id FROM work_makers wm JOIN local_works lw ON lw.work_id = wm.work_id WHERE wm.maker_id = ?").all(Number(makerId));
    const library = getLibrary();
    const works = linkRows.map((item) => library.worksById.get(item.work_id)).filter(Boolean);
    const detail = {
      works,
      facetsCache: null,
      queryCacheStamp: queryStamp(),
      filteredByMode: new Map(),
      sortedByMode: new Map()
    };
    if (workInfoReadCacheable() !== false) derivedBudget.write(studioWorksCache, cacheKey, detail, works.length, STUDIO_SOURCE_CACHE_LIMIT);
    return detail;
  }

  function readLru(cache, key) {
    if (!cache.has(key)) return null;
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  }

  function writeLru(cache, key, value, limit) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit) cache.delete(cache.keys().next().value);
  }

  function invalidate() {
    studioHierarchyCache = null;
    studioDetailCacheStamp = null;
    studioPageCacheStamp = null;
    studioSummaryPayloadCacheStamp = null;
    studioSummaryRowsCache = null;
    studioMakerCache.clear();
    pageBudget.clear();
    studioSummaryPayloadCache.clear();
    derivedBudget.clear();
  }

  return {
    detailPayload,
    ensureCatalog,
    invalidate,
    prewarm,
    prefixRowsForMaker,
    publicMaker,
    publicMakerSummary,
    publicSeries,
    seriesRowsForMaker,
    summaries
  };
}
