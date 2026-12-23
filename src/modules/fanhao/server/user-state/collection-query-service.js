import { createWeightedCacheBudget } from "../works/work-cache-budget.js";
import { deriveWorkTraits, summarizeWorkTraits } from "../../../../../lib/work-traits.js";
import { createWorkTitleMatcher } from "../works/work-title-search.js";

const COLLECTION_PAGE_CACHE_LIMIT = 64;
const COLLECTION_PAGE_WORK_BUDGET = 4096;
const COLLECTION_QUERY_WORK_BUDGET = 50_000;
const COLLECTION_QUERY_CACHE_LIMIT = 32;
const COLLECTION_QUERY_KEY_LIMIT = 1024;
const COLLECTION_WORK_CACHE_LIMIT = 4096;
const COLLECTION_PREWARM_PAGE_SIZES = [8, 48, 64];

export function createCollectionQueryService({
  clampInteger,
  favoriteStateService,
  filterWorkList = (works) => works,
  getLibrary,
  maxWorkLimit,
  playbackProgressService,
  primeWorkInfoFacets,
  prewarmCoreWorkCovers,
  prewarmRemoteImagesForWorks,
  prewarmVideoProbesForWorks,
  prewarmWorkInfoDetails,
  publicWork,
  recentWatchedDays,
  sortWorkList = (works) => works,
  userStateStamp = () => "",
  withWorkInfoReadStatus = null,
  workInfoReadCacheable = () => true,
  workFacets = (works) => ({ all: works.length }),
  workInfoFacetRow = () => null,
  workQueryStamp = () => ""
}) {
  const queryBudget = createWeightedCacheBudget(COLLECTION_QUERY_WORK_BUDGET, COLLECTION_QUERY_CACHE_LIMIT);
  const queryCache = new Map();
  const historyPageWindows = new WeakMap();
  const pageBudget = createWeightedCacheBudget(COLLECTION_PAGE_WORK_BUDGET);
  let cacheStamp = "";
  let hasUserStateStamp = false;
  let favoriteFolders = null;
  let pageCache = new Map();
  let workPayloadCache = new Map();

  function favoritesPayload(url) {
    return readWorkInfo(() => readFavoritesPayload(url)).value;
  }

  function readWorkInfo(callback) {
    return withWorkInfoReadStatus ? withWorkInfoReadStatus(callback) : { value: callback(), cacheable: true };
  }

  function readFavoritesPayload(url) {
    const rawFolderId = url.searchParams.get("folder") || "";
    const selectedFolderId = rawFolderId ? favoriteStateService.normalizeFavoriteFolderId(rawFolderId) : "";
    const limit = clampInteger(url.searchParams.get("limit"), 0, 0, maxWorkLimit);
    const offset = clampInteger(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const filter = requestFilter(url);
    const sort = requestSort(url);
    const query = String(url.searchParams.get("q") || "").trim().slice(0, 120);
    const cacheKey = JSON.stringify(["favorites", selectedFolderId, filter, sort, query, limit, offset]);
    const cached = readPage(cacheKey);
    if (cached) return cached;

    const queried = preparedQuery(["favorites", selectedFolderId, filter, query], () => {
      const favorites = favoriteStateService.favoriteWorks(selectedFolderId);
      if (query) primeWorkInfoFacets?.(favorites);
      const matches = query ? favorites.filter(createWorkTitleMatcher(query, work => workInfoFacetRow(work.id)?.code)) : favorites;
      return queryWorks(matches, filter);
    }, sort);
    const page = limit ? queried.works.slice(offset, offset + limit) : queried.works.slice(offset);
    const works = preparePage(page);
    return cachePage(cacheKey, {
      count: works.length,
      total: queried.works.length,
      limit,
      offset,
      filter,
      sort,
      ...(query ? { query } : {}),
      works,
      traitFacets: queried.traitFacets,
      facets: queried.facets,
      folders: favoriteFolderSummaries(),
      selectedFolderId: selectedFolderId || "all"
    });
  }

  function favoriteFolderSummaries() {
    if (favoriteFolders) return favoriteFolders.map(folder => ({ ...folder }));
    const folders = favoriteStateService.publicFavoriteFolders();
    if (hasUserStateStamp && workInfoReadCacheable() !== false) {
      favoriteFolders = folders.map(folder => ({ ...folder }));
    }
    return folders;
  }

  function historyPayload(url) {
    return readWorkInfo(() => readHistoryPayload(url)).value;
  }

  function readHistoryPayload(url) {
    const rawDays = String(url.searchParams.get("days") || "").trim().toLowerCase();
    const days = rawDays && rawDays !== "all" ? clampInteger(rawDays, 0, 1, 3650) : 0;
    const limit = clampInteger(url.searchParams.get("limit"), 0, 0, maxWorkLimit);
    const offset = clampInteger(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const filter = requestFilter(url);
    const sort = requestSort(url);
    const requestedWatch = url.searchParams.get("watch");
    const watch = ["unfinished", "finished"].includes(requestedWatch) ? requestedWatch : "all";
    const query = String(url.searchParams.get("q") || "").trim().slice(0, 120).toWellFormed();
    const cacheKey = JSON.stringify(["history", days, watch, filter, sort, query, limit, offset]);
    const now = days ? Date.now() : 0;
    const cached = readPage(cacheKey);
    if (cached) {
      const window = historyPageWindows.get(cached);
      if (!window || currentHistoryWindow(window, now)) return cached;
      pageBudget.drop(pageCache, cacheKey);
    }

    const loadSelection = () => queryWorks(historyWorks(playbackProgressService.historyEntries({ days }), watch, query), filter);
    // Providers without a timed snapshot keep their existing per-page reads.
    let queried;
    if (!days) queried = preparedQuery(["history", days, watch, filter, query], loadSelection, sort);
    else if (typeof playbackProgressService.historySnapshot === "function") queried = preparedHistoryQuery(days, { filter, sort, watch, query }, now);
    else queried = orderSelection(loadSelection(), sort);
    const page = limit ? queried.works.slice(offset, offset + limit) : queried.works.slice(offset);
    const works = preparePage(page);
    const payload = {
      count: works.length,
      total: queried.works.length,
      days,
      limit,
      offset,
      filter,
      sort,
      ...(watch === "all" ? {} : { watch }),
      ...(query ? { query } : {}),
      recentWatchedDays,
      works,
      traitFacets: queried.traitFacets,
      facets: queried.facets
    };
    if (queried.historyWindow) {
      historyPageWindows.set(payload, queried.historyWindow);
      if (!currentHistoryWindow(queried.historyWindow, Date.now())) return payload;
    }
    return cachePage(cacheKey, payload);
  }

  function currentHistoryWindow(window, now) {
    return Number.isFinite(now) && Number.isFinite(window.observedAt)
      && (Number.isFinite(window.expiresAt) || window.expiresAt === Infinity)
      && now >= window.observedAt && now <= window.expiresAt;
  }

  function historyWorks(entries, watch, query) {
    let works = entries.map(entry => entry.work);
    if (watch !== "all") works = works.filter(work => {
      const progress = playbackProgressService.getWorkProgress(work);
      if (!progress || progress.position <= 0) return false;
      return watch === "finished" ? progress.percent >= 100 : progress.percent < 100;
    });
    if (query) primeWorkInfoFacets?.(works);
    return query ? works.filter(createWorkTitleMatcher(query, work => workInfoFacetRow(work.id)?.code)) : works;
  }

  function preparedHistoryQuery(days, { watch, filter, query, sort }, now) {
    return preparedQuery(["history", days, watch, filter, query], () => {
      const snapshot = playbackProgressService.historySnapshot({ days });
      const result = queryWorks(historyWorks(snapshot.entries, watch, query), filter);
      result.historyWindow = { observedAt: snapshot.observedAt, expiresAt: snapshot.expiresAt };
      return result;
    }, sort, now);
  }

  function readQuery(key, now) {
    const cached = queryBudget.read(queryCache, key);
    if (!cached?.historyWindow || currentHistoryWindow(cached.historyWindow, now)) return cached;
    queryBudget.drop(queryCache, key);
  }

  function preparedQuery(parts, loadSelection, sort, now) {
    ensureCache();
    const key = JSON.stringify([...parts, sort]);
    const cached = readQuery(key, now);
    if (cached) return cached;

    // Always sort from the original collection order so ties survive a sort change.
    const naturalKey = sort ? JSON.stringify([...parts, ""]) : key;
    const natural = sort ? readQuery(naturalKey, now) : null;
    const selection = natural ?? loadSelection();
    const result = orderSelection(selection, sort);
    const count = selection.works.length;
    if (key.length <= COLLECTION_QUERY_KEY_LIMIT && count <= COLLECTION_QUERY_WORK_BUDGET && workInfoReadCacheable() !== false
      && (!selection.historyWindow || currentHistoryWindow(selection.historyWindow, Date.now()))) {
      // Both arrays use the same reference budget. Prefer the requested order
      // when the pair would exceed it, so large collections still page cheaply.
      if (!natural && (!sort || count * 2 <= COLLECTION_QUERY_WORK_BUDGET)) {
        queryBudget.write(queryCache, naturalKey, { ...selection, works: selection.works.slice() }, count);
      }
      if (sort) queryBudget.write(queryCache, key, result, result.works.length);
    }
    return result;
  }

  function orderSelection(selection, sort) {
    if (!sort) return selection;
    const filtered = selection.works.slice();
    return { ...selection, works: sortWorkList(filtered, sort) };
  }

  function queryWorks(sourceWorks, filter) {
    const source = Array.isArray(sourceWorks) ? sourceWorks : [];
    let traitFacets;
    const filtered = filterWorkList(source, filter, {
      onTraitFacets(summary) { traitFacets = summary; }
    });
    return {
      works: filtered,
      traitFacets: traitFacets ?? summarizeWorkTraits(filtered, (work) => deriveWorkTraits(work, workInfoFacetRow(work.id) || {})),
      facets: workFacets(source)
    };
  }

  function requestFilter(url) {
    return String(url.searchParams.get("filter") || "all").trim() || "all";
  }

  function requestSort(url) {
    return String(url.searchParams.get("sort") || "").trim();
  }

  function preparePage(sourceWorks) {
    ensureCache();
    const source = Array.isArray(sourceWorks) ? sourceWorks : [];
    const missing = source.filter((work) => {
      const key = String(work?.id || "");
      return !key || !workPayloadCache.has(key);
    });
    if (missing.length) {
      prewarmCollectionWorkPage(missing, {
        prewarmCoreWorkCovers,
        prewarmVideoProbesForWorks,
        prewarmWorkInfoDetails
      });
    }

    const works = source.map((work) => preparedWork(work));
    prewarmRemoteImagesForWorks(works);
    return works;
  }

  function preparedWork(work) {
    const key = String(work?.id || "");
    if (key && workPayloadCache.has(key)) {
      const cached = workPayloadCache.get(key);
      workPayloadCache.delete(key);
      workPayloadCache.set(key, cached);
      return cached;
    }

    const result = readWorkInfo(() => publicWork(work));
    const payload = result.value;
    if (!key || result.cacheable === false) return payload;
    workPayloadCache.set(key, payload);
    while (workPayloadCache.size > COLLECTION_WORK_CACHE_LIMIT) {
      workPayloadCache.delete(workPayloadCache.keys().next().value);
    }
    return payload;
  }

  function readPage(cacheKey) {
    ensureCache();
    return pageBudget.read(pageCache, cacheKey) || null;
  }

  function cachePage(cacheKey, payload) {
    if (workInfoReadCacheable() === false) return payload;
    ensureCache();
    return pageBudget.write(pageCache, cacheKey, payload, payload.works.length, COLLECTION_PAGE_CACHE_LIMIT);
  }

  function ensureCache() {
    const library = getLibrary();
    const dataStamp = `${library.scannedAt || ""}:${library.worksById?.size || 0}:${workQueryStamp()}`;
    const userStamp = userStateStamp();
    const nextStamp = `${dataStamp}:${userStamp}`;
    if (cacheStamp === nextStamp) return;
    hasUserStateStamp = typeof userStamp === "string" && userStamp.length > 0;
    favoriteFolders = null;
    cacheStamp = nextStamp;
    pageBudget.clear();
    queryBudget.clear();
    pageCache = new Map();
    workPayloadCache = new Map();
  }

  function prewarm() {
    return readWorkInfo(prewarmCollection).value;
  }

  function prewarmCollection() {
    const historyDays = [...new Set([0, 7, Number(recentWatchedDays || 0)].filter((days) => days >= 0))];
    for (const limit of COLLECTION_PREWARM_PAGE_SIZES) {
      favoritesPayload(new URL(`http://fanhao.local/api/favorites?limit=${limit}&offset=0`));
      for (const days of historyDays) {
        const query = days ? `days=${days}&` : "";
        historyPayload(new URL(`http://fanhao.local/api/history?${query}limit=${limit}&offset=0`));
      }
    }
  }

  return {
    favoritesPayload,
    historyPayload,
    prewarm
  };
}

function prewarmCollectionWorkPage(page, {
  prewarmCoreWorkCovers = () => {},
  prewarmVideoProbesForWorks = () => {},
  prewarmWorkInfoDetails = () => {}
}) {
  prewarmCoreWorkCovers(page);
  prewarmVideoProbesForWorks(page);
  prewarmWorkInfoDetails(page);
}
