import { createHash, randomUUID } from "node:crypto";
import { parseWorkCode } from "../../../../../lib/code-parser.js";
import { classifyWorkCategory, normalizeWorkCategory, summarizeWorkCategories, WORK_CATEGORY_OPTIONS } from "./work-category.js";
import { createPersonWorkMatcher, isVrWork as isIntakeVrWork, peopleCountChineseSidecar, peopleCountEmbeddedChinese, peopleCountVr } from "../../../../../public/modules/fanhao/file-workflows/intake-work-matches.js";
import { baseWorkFilter, hasWorkSummaryOrFiles } from "../../../../../public/modules/fanhao/work-filter-condition.js";
import { prepareJasnaFilters } from "../../../../../public/modules/fanhao/jasna.js";
import { createWorkSorter } from "./work-sorter.js";
import { createWorkSortMetadata } from "./work-sort-metadata.js";
import { createWeightedCacheBudget, normalizeWorkSortMode } from "./work-cache-budget.js";
import { createWorkTitleMatcher } from "./work-title-search.js";
import { deriveWorkTraits, isWorkTraitFilter as isTraitFilter, matchesWorkTraitFilter, mediaClassificationSearch, prepareWorkTagFilters, summarizeWorkTraits } from "../../../../../lib/work-traits.js";

const LIST_PAGE_CACHE_LIMIT = 96;
const SEARCH_PAGE_CACHE_LIMIT = 192;
const WORK_PAYLOAD_CACHE_LIMIT = 4096;
const PEOPLE_COUNT_PAGE_LIMIT = 4096;
const FILTER_SOURCE_CACHE_LIMIT = 96;
const SORTED_SOURCE_CACHE_LIMIT = 64;
// Reference counts bound copied source/filter/order arrays without retaining
// their source identities. Normal 48/64-row response pages retain their usual
// count limits; large API pages can still be returned without being cached.
const DERIVED_WORK_REFERENCE_BUDGET = 4_000_000;
const LIST_PAGE_WORK_BUDGET = 8192;
const SEARCH_PAGE_WORK_BUDGET = 12288;
const PREWARM_PAGE_SIZES = [48, 64];
const LEGACY_MOBILE_PROGRESS_LIMIT = 720;
const LEGACY_MOBILE_PREWARM_BATCH_SIZE = 48;
const LEGACY_MOBILE_PREWARM_DELAY_MS = 500;

export function createWorkQueryService({
  actorMovieInfoStamp,
  actorMovieStamp,
  actorMissingSearchResult = null,
  actorMissingSearchResultForPeople = null,
  actorMissingSearchWorks,
  actorMissingSearchWorksForPeople = () => [],
  clampInteger,
  coreLocalWorkIdsForPeople = () => [],
  createWorkSearchMatcher,
  dedupeWorksForDisplay,
  defaultWorkLimit,
  displayWorkTitle = (value) => String(value || ""),
  enrichLocalWorksWithActorMovieIndex,
  enrichLocalWorksWithActorMovieIndexResult = null,
  enrichLocalWorksWithActorMovieInfo = (works) => works,
  fastMissingCodeSearch,
  favoriteStateService,
  hydrateMissingSearchWorks = () => {},
  isVrWork,
  library,
  localSearchWorkByCodeKey,
  localWorksByCodePrefix,
  maxWorkLimit,
  mergedActorMovieRowsResult = null,
  mergedActorMovieRows = () => [],
  peoplePayloadStamp = () => "",
  peopleScopeService,
  playbackProgressService,
  prewarmCoreWorkCovers = () => {},
  prewarmLocalWorkCodeKeys,
  prewarmPersonMerge = () => {},
  prewarmWorkSearch = () => {},
  prewarmWorkInfoDetails = () => {},
  prewarmRemoteImagesForWorks,
  prewarmVideoProbesForWorks = () => {},
  createPublicPersonPresenter,
  publicPerson,
  publicWork,
  publicWorkAvailability = () => ({}),
  createWorkPeopleCountPresenter,
  rankingMissingSearchResult = null,
  rankingMissingSearchWorks,
  recordPerformanceSpan = null,
  scheduleBackground = (callback, delay = 0) => setTimeout(callback, delay),
  searchPeople,
  storedWorkCodeKey,
  userStateStamp = () => "",
  workHasCoreCover,
  workHasLocalMarker,
  workInfoFacetRow = () => null,
  withWorkInfoReadStatus = (callback) => ({ value: callback(), cacheable: true }),
  workInfoReadCacheable = () => true,
  withWorkSearchReadStatus = (callback) => ({ value: callback(), cacheable: true }),
  workSearchReadCacheable = () => true,
  workQueryStamp,
  workClassificationService = {
    filterForRequest: (works) => works,
    visibilityStamp: () => ""
  },
}) {
  let enrichedWorksCache = null;
  let prewarmEnrichmentScope = null;
  let categorySourcesCache = null;
  const listSourceCache = new Map();
  let listPageCache = new Map();
  let listPageCacheStamp = "";
  let workPayloadCache = new Map();
  let workPayloadCacheStamp = "";
  const searchSourceCache = new Map();
  let searchSourceCacheStamp = "";
  let searchPageCache = new Map();
  let searchPageCacheStamp = "";
  const searchRevisionRealm = randomUUID();
  const cacheableFilters = new Set([
    "all",
    "favorite",
    "hasMagnet",
    "highRating",
    "info",
    "localMarkedA",
    "localOnly",
    "missingCover",
    "missingLocal",
    "playable",
    "progress",
    "rated",
    "vr"
  ]);
  const userStateFilters = new Set(["favorite", "progress"]);
  let staticFacetCache = new WeakMap();
  let dynamicFacetCache = new WeakMap();
  let sortedWorksCache = new WeakMap();
  let derivedCacheStamp = "";
  let traitCache = new WeakMap();
  let traitFacetCache = new WeakMap();
  let compactFacetCache = new WeakMap();
  const derivedBudget = createWeightedCacheBudget(DERIVED_WORK_REFERENCE_BUDGET);
  const listPageBudget = createWeightedCacheBudget(LIST_PAGE_WORK_BUDGET);
  const searchPageBudget = createWeightedCacheBudget(SEARCH_PAGE_WORK_BUDGET);
  const sharedWorkSorter = createWorkSorter({
    displayWorkTitle,
    metadataForWork: createWorkSortMetadata({
      infoForWork: (work, options) => options.lightweightInfo ? null : compactFacetRow(work, options.workStamp),
      firstNumber: optionalNumber,
      releaseDateFor: (row, work) => String(row?.release_date || work.infoSummary?.releaseDate || "")
    }),
    progressForWork: (work) => playbackProgressService.getWorkProgress(work)
  });
  const currentActorMovieInfoStamp = actorMovieInfoStamp || actorMovieStamp;

  function scopedWorkInfoResult(callback) {
    const result = withWorkInfoReadStatus(callback);
    return { ...result.value, cacheable: result.value.cacheable !== false && result.cacheable !== false };
  }

  function measure(label, callback) {
    if (!recordPerformanceSpan) return callback();
    const started = performance.now();
    try {
      return callback();
    } finally {
      recordPerformanceSpan(label, performance.now() - started);
    }
  }

  function currentStamp() {
    return `${library.scannedAt || ""}:${library.worksById.size}:${workQueryStamp()}:${workClassificationService.visibilityStamp()}:${currentActorMovieInfoStamp()}`;
  }

  function listResponseStamp() {
    return `${currentStamp()}:${actorMovieStamp()}:${peoplePayloadStamp()}:${userStateStamp()}`;
  }

  function allWorks() {
    return [...library.worksById.values()];
  }

  function enrichedWorks() {
    return enrichedWorksResult().works;
  }

  function enrichedWorksResult() {
    return scopedWorkInfoResult(loadEnrichedWorksResult);
  }

  function loadEnrichedWorksResult() {
    const stamp = `${library.scannedAt || ""}:${library.worksById.size}:${currentActorMovieInfoStamp()}`;
    if (enrichedWorksCache?.stamp === stamp) return { works: enrichedWorksCache.works, cacheable: true };
    if (prewarmEnrichmentScope?.has(stamp)) return prewarmEnrichmentScope.get(stamp);
    const loaded = measure("enrich", () => enrichLocalWorksWithActorMovieIndexResult
      ? enrichLocalWorksWithActorMovieIndexResult(allWorks())
      : { works: enrichLocalWorksWithActorMovieIndex(allWorks()), cacheable: true });
    const result = { ...loaded, cacheable: loaded.cacheable !== false && workInfoReadCacheable() };
    if (prewarmEnrichmentScope) prewarmEnrichmentScope.set(stamp, result);
    if (result.cacheable !== false && workInfoReadCacheable()) enrichedWorksCache = { stamp, works: result.works };
    return result;
  }

  function prepareWorkFilters(filters, lightweight = false) {
    const matchTags = prepareWorkTagFilters(filters.map(baseWorkFilter));
    const matchJasna = prepareJasnaFilters(filters);
    const matches = lightweight ? lightweightWorkMatchesFilter : workMatchesFilter;
    return (work, filter, stamp) => isTraitFilter(filter)
      ? matchesWorkTraitFilter(traitsForWork(work, stamp), filter, matchTags, matchJasna) === true
      : matches(work, filter, stamp);
  }

  function workMatchesFilter(work, filter, stamp) {
    switch (filter) {
      case "localOnly":
        return !work.missingLocal;
      case "missingLocal":
        return Boolean(work.missingLocal);
      case "playable":
        return Number(work.playableCount || 0) > 0;
      case "favorite":
        return favoriteStateService.isFavoriteWork(work.id);
      case "progress":
        return Boolean(playbackProgressService.getWorkProgress(work));
      case "info":
        return Boolean(workInfoFacetRow(work.id)) || Number(work.infoCount || 0) > 0;
      case "rated":
        return workListRating(work, stamp) !== null;
      case "highRating": {
        const rating = workListRating(work, stamp);
        return rating !== null && rating >= 4;
      }
      case "vr":
        return isVrWork(work);
      case "localMarkedA":
        return workHasLocalMarker(work, "A");
      case "hasMagnet":
        return publicWorkAvailability(work).hasMagnet === true;
      case "missingCover":
        return isMissingLocalCover(work);
      case "all":
      default:
        return true;
    }
  }

  function isMissingLocalCover(work) {
    return !work.missingLocal && !work.coverId && !work.infoSummary?.imageUrl && !workHasCoreCover(work.id);
  }

  function sortWorkList(works, sort, options = {}) {
    return withWorkInfoReadStatus(() => sortedWorkList(works, sort, options)).value;
  }

  function sortedWorkList(works, sort, options) {
    ensureDerivedCacheStamp();
    sort = normalizeWorkSortMode(sort);
    const workStamp = currentStamp();
    const stamp = sort === "progress" ? `${workStamp}:${userStateStamp()}` : workStamp;
    const cacheKey = `${sort}:${options.lightweightInfo ? "light" : "full"}`;
    const cachedBySort = sortedWorksCache.get(works);
    const cached = cachedBySort ? derivedBudget.read(cachedBySort, cacheKey) : null;
    if (cached?.stamp === stamp) return cached.works;

    const sortStarted = recordPerformanceSpan ? performance.now() : 0;
    const reused = sort === "releaseDesc" && options.lightweightInfo
      ? releaseOrderForSubset(works, options.releaseOrderSource, stamp) : null;
    const list = reused || sharedWorkSorter(works, sort, { ...options, workStamp });
    const nextCachedBySort = cachedBySort || new Map();
    if (workInfoReadCacheable() && workSearchReadCacheable()) {
      derivedBudget.write(nextCachedBySort, cacheKey, { stamp, works: list }, list.length, SORTED_SOURCE_CACHE_LIMIT);
      if (!cachedBySort) sortedWorksCache.set(works, nextCachedBySort);
    }
    if (recordPerformanceSpan) recordPerformanceSpan("sort", performance.now() - sortStarted);
    return list;
  }

  function releaseOrderForSubset(works, source, stamp) {
    if (!source || source === works || works.length < 1000 || works.length * 4 < source.length) return null;
    const sorted = sortedWorksCache.get(source);
    const cached = sorted && derivedBudget.read(sorted, "releaseDesc:light");
    if (cached?.stamp !== stamp) return null;
    // Filtering preserves source order, including rows tied by the stable sorter.
    const included = new Set(works);
    const ordered = cached.works.filter((work) => included.has(work));
    return ordered.length === works.length ? ordered : null;
  }

  function numericSummaryRating(work) {
    return optionalNumber(work.infoSummary?.rating);
  }

  function optionalNumber(...values) {
    for (const value of values) {
      if (value === null || value === undefined || value === "") continue;
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
    return null;
  }

  function workListRating(work, stamp) {
    return optionalNumber(compactFacetRow(work, stamp)?.rating, work.infoSummary?.rating);
  }

  function lightweightWorkMatchesFilter(work, filter, stamp) {
    switch (filter) {
      case "localOnly": return !work.missingLocal;
      case "missingLocal": return Boolean(work.missingLocal);
      case "playable": return Number(work.playableCount || 0) > 0;
      case "favorite": return favoriteStateService.isFavoriteWork(work.id);
      case "progress": return Boolean(playbackProgressService.getWorkProgress(work));
      case "info": return hasWorkSummaryOrFiles(work);
      case "rated": return numericSummaryRating(work) !== null;
      case "highRating": return (numericSummaryRating(work) ?? -Infinity) >= 4;
      case "vr": return isVrWork(work);
      case "localMarkedA": return workHasLocalMarker(work, "A");
      case "hasMagnet": return work.infoSummary?.hasMagnet === true;
      case "missingCover": return isMissingLocalCover(work);
      case "all":
      default: return true;
    }
  }

  function staticWorkFacets(works) {
    return withWorkInfoReadStatus(() => loadStaticWorkFacets(works)).value;
  }

  function loadStaticWorkFacets(works) {
    const stamp = currentStamp();
    const cached = staticFacetCache.get(works);
    if (cached?.stamp === stamp) return cached.facets;

    const facetStarted = recordPerformanceSpan ? performance.now() : 0;
    const facets = {
      all: works.length,
      playable: 0,
      info: 0,
      localOnly: 0,
      missingLocal: 0,
      rated: 0,
      highRating: 0,
      vr: 0,
      hasMagnet: 0,
      missingCover: 0
    };

    for (const work of works) {
      const missingLocal = Boolean(work.missingLocal);
      const infoRow = compactFacetRow(work, stamp);
      const rating = optionalNumber(infoRow?.rating, work.infoSummary?.rating);
      if (Number(work.playableCount || 0) > 0) facets.playable += 1;
      if (infoRow || Number(work.infoCount || 0) > 0) facets.info += 1;
      if (missingLocal) facets.missingLocal += 1;
      else facets.localOnly += 1;
      if (rating !== null) facets.rated += 1;
      if (rating !== null && rating >= 4) facets.highRating += 1;
      if (isVrWork(work)) facets.vr += 1;
      if (publicWorkAvailability(work).hasMagnet === true) facets.hasMagnet += 1;
      if (isMissingLocalCover(work)) facets.missingCover += 1;
    }

    if (workInfoReadCacheable()) staticFacetCache.set(works, { stamp, facets });
    if (recordPerformanceSpan) recordPerformanceSpan("facets", performance.now() - facetStarted);
    return facets;
  }

  function workFacets(works = allWorks()) {
    return withWorkInfoReadStatus(() => loadWorkFacets(works)).value;
  }

  function loadWorkFacets(works) {
    const stamp = `${currentStamp()}:${userStateStamp()}`;
    const cached = dynamicFacetCache.get(works);
    if (cached?.stamp === stamp) return cached.facets;
    const facets = withUserFacets(works, staticWorkFacets(works));
    if (workInfoReadCacheable()) dynamicFacetCache.set(works, { stamp, facets });
    return facets;
  }

  function withUserFacets(works, base) {
    const facets = { ...base, favorite: 0, progress: 0 };
    for (const work of works) {
      if (favoriteStateService.isFavoriteWork(work.id)) facets.favorite += 1;
      if (playbackProgressService.getWorkProgress(work)) facets.progress += 1;
    }
    return facets;
  }

  function lightweightWorkFacets(works = []) {
    return withUserFacets(works, lightweightStaticFacets(works));
  }

  function lightweightStaticFacets(works) {
    const facets = {
      all: works.length,
      playable: 0,
      favorite: 0,
      progress: 0,
      info: 0,
      localOnly: 0,
      missingLocal: 0,
      rated: 0,
      highRating: 0,
      vr: 0,
      hasMagnet: 0,
      missingCover: 0
    };

    for (const work of works) {
      const missingLocal = Boolean(work.missingLocal);
      const rating = numericSummaryRating(work);
      if (Number(work.playableCount || 0) > 0) facets.playable += 1;
      if (hasWorkSummaryOrFiles(work)) facets.info += 1;
      if (missingLocal) facets.missingLocal += 1;
      else facets.localOnly += 1;
      if (rating !== null) facets.rated += 1;
      if (rating !== null && rating >= 4) facets.highRating += 1;
      if (isVrWork(work)) facets.vr += 1;
      if (work.infoSummary?.hasMagnet === true) facets.hasMagnet += 1;
      if (isMissingLocalCover(work)) facets.missingCover += 1;
    }

    return facets;
  }

  function pagedWorksPayload(works, url, extra = {}, options = {}) {
    return withWorkInfoReadStatus(() => loadPagedWorksPayload(works, url, extra, options)).value;
  }

  function loadPagedWorksPayload(works, url, extra, options) {
    const pageStarted = recordPerformanceSpan ? performance.now() : 0;
    ensureListResponseCache();
    const limit = clampInteger(url.searchParams.get("limit"), defaultWorkLimit, 1, maxWorkLimit);
    const offset = clampInteger(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const sort = url.searchParams.get("sort") || "releaseDesc";
    const total = works.length;
    const pageSource = works.slice(offset, offset + limit);
    if (options.hydrateMissingSearchResults) hydrateMissingSearchWorks(pageSource);
    const missing = pageSource.filter((work) => !preparedWorkEntry(work, options));
    if (missing.length) {
      const coverBatch = options.lightweightInfo && !options.includeCoreCovers
        ? missing.filter((work) => work.missingLocal ? !work.cachedCover?.coverUrl : !work.coverId)
        : missing;
      if (coverBatch.length) prewarmCoreWorkCovers(coverBatch);
      if (!options.lightweightInfo) {
        prewarmVideoProbesForWorks(missing);
        prewarmWorkInfoDetails(missing);
      }
    }
    // Use the same trait projection as the list facets instead of building a
    // separate version in the card presenter and immediately replacing it.
    const cardOptions = { ...options, includeTraits: false };
    const traitStamp = missing.length ? currentStamp() : undefined;
    const page = pageSource.map((work) => preparedPublicWork(work, cardOptions, traitStamp));
    prewarmRemoteImagesForWorks(page);
    const traitFacets = options.traitFacetSource
      ? workTraitFacets(options.traitFacetSource, url)
      : workTraitFacets(works);
    const payload = { ...extra, count: page.length, total, limit, offset, sort, traitFacets, works: page };
    if (recordPerformanceSpan) recordPerformanceSpan("page-hydrate", performance.now() - pageStarted);
    return payload;
  }

  function readPreparedWork(work, options = {}) {
    const cached = preparedWorkEntry(work, options);
    if (!cached) return null;
    const stateStamp = userStateStamp();
    if (cached.userStateStamp !== stateStamp) {
      cached.payload = { ...cached.payload, ...publicWorkUserState(work) };
      cached.userStateStamp = stateStamp;
    }
    const cacheKey = preparedWorkCacheKey(work, options);
    workPayloadCache.delete(cacheKey);
    workPayloadCache.set(cacheKey, cached);
    return cached.payload;
  }

  function preparedWorkEntry(work, options = {}) {
    const cacheKey = preparedWorkCacheKey(work, options);
    if (!cacheKey || !workPayloadCache.has(cacheKey)) return null;
    const cached = workPayloadCache.get(cacheKey);
    return cached.work === work ? cached : null;
  }

  function publicWorkUserState(work) {
    const favorite = favoriteStateService.publicFavoriteForWork?.(work.id) || null;
    return {
      favorite: Boolean(favorite),
      favoriteFolderId: favorite?.folderId || "",
      favoriteFolderName: favorite?.folderName || "",
      progress: playbackProgressService.getWorkProgress(work)
    };
  }

  function preparedPublicWork(work, options, traitStamp) {
    return withWorkInfoReadStatus(() => loadPreparedPublicWork(work, options, traitStamp)).value;
  }

  function loadPreparedPublicWork(work, options, traitStamp) {
    const cached = readPreparedWork(work, options);
    if (cached) return cached;
    const payload = { ...publicWork(work, false, options), traits: traitsForWork(work, traitStamp) };
    const cacheKey = preparedWorkCacheKey(work, options);
    if (!cacheKey || !workInfoReadCacheable() || !workSearchReadCacheable()) return payload;
    workPayloadCache.set(cacheKey, { work, payload, userStateStamp: userStateStamp() });
    while (workPayloadCache.size > WORK_PAYLOAD_CACHE_LIMIT) {
      workPayloadCache.delete(workPayloadCache.keys().next().value);
    }
    return payload;
  }

  function preparedWorkCacheKey(work, options = {}) {
    const workId = String(work?.id || "");
    const mode = options.lightweightInfo
      ? options.includeCoreCovers ? "light-cover" : "light"
      : "full";
    return workId ? `${mode}:${workId}` : "";
  }

  function listFromWorksPayload(sourceWorks, url, extra = {}, options = {}, filterContext = null) {
    return withWorkInfoReadStatus(() => loadListFromWorksPayload(sourceWorks, url, extra, options, filterContext)).value;
  }

  function loadListFromWorksPayload(sourceWorks, url, extra, options, filterContext) {
    const filter = extra.filter || url.searchParams.get("filter") || "all";
    const sort = url.searchParams.get("sort") || "releaseDesc";
    const cached = filterContext ? derivedBudget.read(filterContext.cache, filterContext.key) : null;
    let matchedWorks = cached && cached.sourceWorks === sourceWorks ? cached.works : null;
    let cacheable = false;
    if (!matchedWorks) {
      const visibleWorks = workClassificationService.filterForRequest(sourceWorks, url, filter);
      const filters = requestedFilters(filter);
      const matchesFilter = prepareWorkFilters(filters, options.lightweightInfo);
      const stamp = filters.length || options.titleQuery ? currentStamp() : "";
      const matchesTitle = options.titleQuery
        ? createWorkTitleMatcher(options.titleQuery, work => compactFacetRow(work, stamp)?.code)
        : null;
      matchedWorks = filters.length || matchesTitle
        ? visibleWorks.filter(work => filters.every((item) => matchesFilter(work, item, stamp))
          && (!matchesTitle || matchesTitle(work)))
        : visibleWorks;
      cacheable = Boolean(filterContext) && filters.every((item) => cacheableFilters.has(item) || isTraitFilter(item));
    }
    const works = sortWorkList(matchedWorks, sort, options);
    const payload = pagedWorksPayload(works, url, {
      ...extra,
      filter,
      facets: extra.facets || workFacets(sourceWorks)
    }, options);
    if (filterContext && cacheable && workInfoReadCacheable()) {
      // A person source keeps one successful selection. Count both the year
      // and filtered arrays, so retaining their identity cannot bypass the
      // shared reference budget or keep every filter/year combination alive.
      derivedBudget.write(filterContext.cache, filterContext.key,
        { sourceWorks, works: matchedWorks }, sourceWorks.length + matchedWorks.length, 1);
    }
    return payload;
  }

  function listPayload(url) {
    return withWorkInfoReadStatus(() => loadListPayload(url)).value;
  }

  function peopleCountPage(works, url, lightweightInfo = false) {
    const offset = clampInteger(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = clampInteger(url.searchParams.get("limit"), PEOPLE_COUNT_PAGE_LIMIT, 1, PEOPLE_COUNT_PAGE_LIMIT);
    const end = Math.min(offset + limit, works.length);
    const personQuery = (url.searchParams.get("personQuery") || "").trim();
    const matchPerson = createPersonWorkMatcher(personQuery);
    const presentWork = createWorkPeopleCountPresenter({ lightweightInfo, includeMatchFields: Boolean(personQuery) });
    const stamp = currentStamp();
    const rows = [];
    for (let index = offset; index < end; index++) {
      const work = works[index];
      if (work.missingLocal || !(work.videoCount > 0)) continue;
      const record = presentWork(work);
      const traits = traitsForWork(work, stamp);
      const flags = (traits.flags.embeddedChinese ? peopleCountEmbeddedChinese : 0)
        | (traits.flags.hasChineseSidecar ? peopleCountChineseSidecar : 0)
        | (isIntakeVrWork({ ...record, traits }) ? peopleCountVr : 0);
      rows.push([String(work.id), matchPerson(record) ? String(record.personId || "") : "", flags]);
    }
    // Browse offsets index the original list, including items without video.
    return { rows, nextOffset: end < works.length ? end : null };
  }

  function loadListPayload(url) {
    const scope = peopleScopeService.normalize(url.searchParams.get("scope"));
    const excludeWestern = url.searchParams.get("excludeWestern") === "1";
    const category = normalizeWorkCategory(url.searchParams.get("category"));
    const filter = url.searchParams.get("filter") || "all";
    const sort = url.searchParams.get("sort") || "releaseDesc";
    const limit = clampInteger(url.searchParams.get("limit"), defaultWorkLimit, 1, maxWorkLimit);
    const offset = clampInteger(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const peopleCounts = url.searchParams.get("projection") === "people-counts";
    const pageCacheKey = JSON.stringify([scope, category, filter, sort, limit, offset, excludeWestern]);
    const cachedPage = peopleCounts ? null : readListPage(pageCacheKey);
    if (cachedPage) return cachedPage;

    const stamp = currentStamp();
    const source = cachedListSourceResult(scope, filter, stamp, category, excludeWestern);
    const filtered = source.works;
    const works = sortWorkList(filtered, sort);
    if (peopleCounts) return peopleCountPage(works, url);
    const payload = pagedWorksPayload(works, url, {
      category,
      categories: category === "all" ? undefined : categorySummaryItems(stamp).map(option =>
        excludeWestern && option.value === "western" ? { ...option, count: 0 } : option),
      filter,
      facets: workFacets(filtered)
    });
    return source.cacheable !== false && workInfoReadCacheable() ? cacheListPage(pageCacheKey, payload) : payload;
  }

  function categorySummaryPayload() {
    const stamp = currentStamp();
    return { count: WORK_CATEGORY_OPTIONS.length, categories: categorySummaryItems(stamp) };
  }

  function categorySummaryForWorks(works = []) {
    return summarizeWorkCategories(works, {
      isWestern: (work) => peopleScopeService.workMatchesDirect?.(work, "western")
        ?? peopleScopeService.workMatches(work, "western")
    });
  }

  function readListPage(cacheKey) {
    ensureListResponseCache();
    return listPageBudget.read(listPageCache, cacheKey);
  }

  function cacheListPage(cacheKey, payload) {
    ensureListResponseCache();
    listPageBudget.write(listPageCache, cacheKey, payload, payload.count, LIST_PAGE_CACHE_LIMIT);
    return payload;
  }

  function ensureListResponseCache() {
    ensureWorkPayloadCache();
    const stamp = listResponseStamp();
    if (listPageCacheStamp === stamp) return;
    listPageCacheStamp = stamp;
    listPageBudget.clear(listPageCache);
    listPageCache = new Map();
    dynamicFacetCache = new WeakMap();
  }

  function ensureWorkPayloadCache() {
    const stamp = `${currentStamp()}:${actorMovieStamp()}:${peoplePayloadStamp()}`;
    if (workPayloadCacheStamp === stamp) return;
    workPayloadCacheStamp = stamp;
    workPayloadCache = new Map();
  }

  function cachedListSource(scope, filter, stamp = currentStamp(), requestedCategory = "all") {
    return cachedListSourceResult(scope, filter, stamp, requestedCategory).works;
  }

  function cachedListSourceResult(scope, filter, stamp = currentStamp(), requestedCategory = "all", excludeWestern = false) {
    return scopedWorkInfoResult(() => loadListSourceResult(scope, filter, stamp, requestedCategory, excludeWestern));
  }

  function loadListSourceResult(scope, filter, stamp, requestedCategory, excludeWestern) {
    ensureDerivedCacheStamp();
    const category = normalizeWorkCategory(requestedCategory);
    const filters = requestedFilters(filter);
    const filterKey = filters.length ? filters.join(",") : "all";
    const scopeKey = excludeWestern ? `${scope}:nonWestern` : scope;
    const cacheKey = `${scopeKey}:${category}:${filterKey}`;
    const cached = readFilterCache(listSourceCache, cacheKey);
    const filterStamp = filters.some((item) => userStateFilters.has(item)) ? `${stamp}:${userStateStamp()}` : stamp;
    let filtered = cached?.stamp === filterStamp ? cached.works : null;
    let cacheable = true;

    if (!filtered) {
      const scopedCacheKey = `${scopeKey}:${category}:all`;
      const scopedCached = readFilterCache(listSourceCache, scopedCacheKey);
      const scoped = scopedCached?.stamp === stamp
        ? { works: scopedCached.works, cacheable: true }
        : worksForScopeAndCategoryResult(scope, category, stamp, excludeWestern);
      const scopedWorks = scoped.works;
      cacheable = scoped.cacheable !== false;
      if (cacheable && workInfoReadCacheable()) writeFilterCache(listSourceCache, scopedCacheKey, { stamp, works: scopedWorks });
      const matchesFilter = prepareWorkFilters(filters);
      filtered = filters.length
        ? measure("filter", () => scopedWorks.filter((work) => filters.every((item) => matchesFilter(work, item, stamp))))
        : scopedWorks;
      if (cacheable && workInfoReadCacheable() && filters.every((item) => cacheableFilters.has(item) || isTraitFilter(item))) {
        writeFilterCache(listSourceCache, cacheKey, { stamp: filterStamp, works: filtered });
      }
    }
    return { works: filtered, cacheable };
  }

  function worksForScopeAndCategoryResult(scope, category, stamp, excludeWestern) {
    if (excludeWestern && (scope === "western" || category === "western")) return { works: [], cacheable: true };
    if (scope === "main" && category !== "all") {
      const loaded = categorySourcesResult(stamp);
      return { works: loaded.sources.get(category) || [], cacheable: loaded.cacheable };
    }
    if (scope === "western" && (category === "all" || category === "western")) {
      const loaded = categorySourcesResult(stamp);
      return { works: loaded.sources.get("western") || [], cacheable: loaded.cacheable };
    }
    const loaded = enrichedWorksResult();
    const matchesScope = workMatcher(scope);
    const matchesWestern = workMatcher("western");
    return { works: loaded.works.filter((work) =>
      matchesScope(work) && (!excludeWestern || !matchesWestern(work))
        && (category === "all" || workCategory(work, matchesWestern) === category)), cacheable: loaded.cacheable };
  }

  function categorySources(stamp = currentStamp()) {
    return categorySourcesResult(stamp).sources;
  }

  function categorySourcesResult(stamp = currentStamp()) {
    return scopedWorkInfoResult(() => loadCategorySourcesResult(stamp));
  }

  function loadCategorySourcesResult(stamp) {
    if (categorySourcesCache?.stamp === stamp) return { sources: categorySourcesCache.sources, cacheable: true };
    const sources = new Map(WORK_CATEGORY_OPTIONS.map((option) => [option.value, []]));
    const loaded = enrichedWorksResult();
    const matchesMain = workMatcher("main");
    const matchesWestern = workMatcher("western");
    measure("category", () => {
      for (const work of loaded.works) {
        if (!matchesMain(work)) continue;
        const category = workCategory(work, matchesWestern);
        sources.get(category)?.push(work);
      }
    });
    if (loaded.cacheable !== false && workInfoReadCacheable()) categorySourcesCache = { stamp, sources };
    return { sources, cacheable: loaded.cacheable };
  }

  function workMatcher(scope) {
    return peopleScopeService.workMatcher?.(scope) || ((work) => peopleScopeService.workMatches(work, scope));
  }

  function withoutWesternWorks(works) {
    const matchesWestern = workMatcher("western");
    return works.filter(work => !matchesWestern(work));
  }

  function workCategory(work, matchesWestern) {
    return classifyWorkCategory(work, { isWestern: matchesWestern(work) });
  }

  function categorySummaryItems(stamp = currentStamp()) {
    const sources = categorySources(stamp);
    return WORK_CATEGORY_OPTIONS.map((option) => ({
      ...option,
      count: sources.get(option.value)?.length || 0
    }));
  }

  function prewarm() {
    return withWorkInfoReadStatus(prewarmWithEnrichmentScope).value;
  }

  function prewarmWithEnrichmentScope() {
    const previousScope = prewarmEnrichmentScope;
    prewarmEnrichmentScope = new Map();
    try {
      prewarmSources();
    } finally {
      // Failed fallback rows belong only to this synchronous operation. A
      // nested prewarm restores its caller; timers and new requests retry.
      prewarmEnrichmentScope = previousScope;
    }
  }

  function prewarmSources() {
    enrichedWorks();
    prewarmLocalWorkCodeKeys();
    prewarmPersonMerge();
    const rankingMissingWorks = rankingMissingSearchWorks();
    const rankingMissingKeys = new Set(rankingMissingWorks
      .map((work) => storedWorkCodeKey(work.infoSummary?.code || work.directoryName || work.title))
      .filter(Boolean));
    const actorMissingWorks = actorMissingSearchWorks(rankingMissingKeys);
    prewarmWorkSearch([...rankingMissingWorks, ...actorMissingWorks]);
    const scope = peopleScopeService.normalize("main");
    const stamp = currentStamp();
    const works = cachedListSource(scope, "all", stamp);
    categorySummaryPayload();
    // Compact facet indexes are cheap to hydrate and keep the first list
    // request from paying synchronous catalog-query costs.
    staticWorkFacets(works);
    sortWorkList(works, "updated");
    sortWorkList(works, "releaseDesc");
    for (const filter of ["playable", "info", "rated", "highRating", "vr"]) {
      const filtered = cachedListSource(scope, filter, stamp);
      const releaseSorted = sortWorkList(filtered, "releaseDesc");
      if (filter === "rated" || filter === "highRating") sortWorkList(filtered, "ratingDesc");
    }
    const variants = [
      ["all", "updated"],
      ["all", "releaseDesc"],
      ["vr", "updated"],
      ["vr", "releaseDesc"],
      ["rated", "ratingDesc"]
    ];
    for (const limit of PREWARM_PAGE_SIZES) {
      for (const [filter, sort] of variants) {
        listPayload(new URL(`http://fanhao.local/api/works?limit=${limit}&offset=0&sort=${sort}&filter=${filter}`));
      }
    }
    scheduleLegacyMobileProgressPrewarm();
  }

  function scheduleLegacyMobileProgressPrewarm() {
    const targetLimit = Math.min(LEGACY_MOBILE_PROGRESS_LIMIT, maxWorkLimit);
    let offset = 0;
    const prepareNextBatch = () => {
      try {
        const page = listPayload(new URL(`http://fanhao.local/api/works?limit=${LEGACY_MOBILE_PREWARM_BATCH_SIZE}&offset=${offset}&sort=updated&filter=progress`));
        offset += page.count;
        if (page.count > 0 && offset < Math.min(page.total, targetLimit)) {
          scheduleBackground(prepareNextBatch, 0);
          return;
        }
        listPayload(new URL(`http://fanhao.local/api/works?limit=${targetLimit}&offset=0&sort=updated&filter=progress`));
      } catch (error) {
        console.warn("[fanhao] legacy mobile progress prewarm failed:", error.message);
      }
    };
    scheduleBackground(prepareNextBatch, LEGACY_MOBILE_PREWARM_DELAY_MS);
  }

  function searchPayload(url) {
    const search = withWorkSearchReadStatus(() => withWorkInfoReadStatus(() => loadSearchPayload(url)));
    const { value, cacheable } = search.value;
    if (url.searchParams.get("indexRevision") !== "1" || url.searchParams.get("q") !== "class:ltx-local") return value;
    const indexRevision = search.cacheable && cacheable
      ? createHash("sha256").update(searchRevisionRealm).update(listResponseStamp()).digest("hex") : null;
    return { ...value, indexRevision };
  }

  function loadSearchPayload(url) {
    const startedAt = performance.now();
    const timings = {};
    const mark = (name) => {
      timings[name] = Math.round(performance.now() - startedAt);
    };
    const rawQuery = (url.searchParams.get("q") || "").trim();
    const excludeWestern = url.searchParams.get("excludeWestern") === "1";
    const category = normalizeWorkCategory(url.searchParams.get("category"));
    const filter = url.searchParams.get("filter") || "all";
    const sort = url.searchParams.get("sort") || "releaseDesc";
    const limit = clampInteger(url.searchParams.get("limit"), defaultWorkLimit, 1, maxWorkLimit);
    const offset = clampInteger(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const peopleCounts = url.searchParams.get("projection") === "people-counts";
    const pageCacheKey = JSON.stringify([rawQuery, category, filter, sort, limit, offset, excludeWestern]);
    const cachedPage = peopleCounts ? null : readSearchPage(pageCacheKey);
    mark("pageCache");
    if (cachedPage) {
      timings.pageCacheHit = true;
      return searchPayloadWithTimings(cachedPage, url, rawQuery, timings, mark);
    }
    const source = cachedSearchSource(rawQuery, timings, mark, excludeWestern);
    mark("source");
    const categoryWorks = cachedSearchCategory(source, category);
    mark("category");
    const facets = peopleCounts ? null : cachedSearchFacets(source, category, categoryWorks);
    mark("facets");
    const filteredWorks = cachedSearchFilter(source, category, categoryWorks, filter);
    mark("filter");
    const works = sortWorkList(filteredWorks, sort, { lightweightInfo: true, releaseOrderSource: categoryWorks });
    mark("sort");
    if (peopleCounts) return peopleCountPage(works, url, true);
    const categories = source.categories ??= categorySummaryForWorks(source.works);
    const payload = pagedWorksPayload(works, url, {
      category,
      categories,
      filter,
      q: rawQuery,
      facets,
      people: source.people,
      ...(source.codeMatch ? { codeMatch: source.codeMatch } : {}),
      ...(/^class:/i.test(rawQuery) ? { supportsFilterExclusion: true } : {})
    }, { hydrateMissingSearchResults: true, lightweightInfo: true });
    mark("payload");
    if (source.cacheable !== false && workInfoReadCacheable() && workSearchReadCacheable()) cacheSearchPage(pageCacheKey, payload);
    return searchPayloadWithTimings(payload, url, rawQuery, timings, mark);
  }

  function searchPayloadWithTimings(payload, url, rawQuery, timings, mark) {
    mark("total");
    if (timings.total >= 500) {
      console.warn("[fanhao-search-slow]", JSON.stringify({ query: rawQuery, count: payload?.total || 0, ...timings }));
    }
    return url.searchParams.get("timing") === "1" ? { ...payload, timings } : payload;
  }

  function readSearchPage(cacheKey) {
    ensureSearchResponseCache();
    return searchPageBudget.read(searchPageCache, cacheKey);
  }

  function cacheSearchPage(cacheKey, payload) {
    ensureSearchResponseCache();
    searchPageBudget.write(searchPageCache, cacheKey, payload, payload.count, SEARCH_PAGE_CACHE_LIMIT);
    return payload;
  }

  function ensureSearchResponseCache() {
    const stamp = listResponseStamp();
    if (searchPageCacheStamp === stamp) return;
    searchPageCacheStamp = stamp;
    searchPageBudget.clear(searchPageCache);
    searchPageCache = new Map();
  }

  function cachedSearchSource(rawQuery, timings = {}, mark = () => {}, excludeWestern = false) {
    return withWorkSearchReadStatus(() => withWorkInfoReadStatus(() => loadSearchSource(rawQuery, timings, mark, excludeWestern)).value).value;
  }

  function loadSearchSource(rawQuery, timings, mark, excludeWestern) {
    ensureDerivedCacheStamp();
    const workStamp = currentStamp();
    const stamp = `${workStamp}:${peoplePayloadStamp()}`;
    mark("sourceStamp");
    if (searchSourceCacheStamp !== stamp) {
      searchSourceCacheStamp = stamp;
      derivedBudget.clear(searchSourceCache);
    }

    const cacheKey = JSON.stringify([String(rawQuery || "").toLowerCase(), excludeWestern]);
    if (searchSourceCache.has(cacheKey)) {
      const cached = derivedBudget.read(searchSourceCache, cacheKey);
      timings.sourceCacheHit = true;
      return cached;
    }

    const classification = mediaClassificationSearch(rawQuery);
    if (classification) {
      const nextClassification = mediaClassificationSearch(classification.query, { nested: true });
      const base = classification.query && !nextClassification
        ? loadSearchSource(classification.query, timings, mark, true) : null;
      const matchesMain = workMatcher("main");
      const candidates = base?.works || withoutWesternWorks(allWorks());
      const works = candidates.filter((work) => !work.missingLocal
        && matchesMain(work)
        && (classification.key === "all" || matchesWorkTraitFilter(traitsForWork(work, workStamp), classification.key))
        && (!nextClassification || nextClassification.key === "all" || matchesWorkTraitFilter(traitsForWork(work, workStamp), nextClassification.key)));
      const source = makeSearchSource(works, [], base?.cacheable !== false);
      source.cacheable = source.cacheable && workInfoReadCacheable() && workSearchReadCacheable();
      if (source.cacheable) derivedBudget.write(searchSourceCache, cacheKey, source, works.length, 48);
      return source;
    }

    const query = rawQuery.toLowerCase();
    const localMarkerQuery = localMarkerFromSearchQuery(rawQuery);
    const codeSearch = localMarkerQuery ? null : searchByCode(rawQuery, excludeWestern);
    const peopleSearch = localMarkerQuery || codeSearch
      ? { exact: [], matchedPersonIds: [], people: [] }
      : searchPeople(rawQuery);
    mark("peopleSearch");
    const exactPersonIds = new Set(peopleSearch.matchedPersonIds || peopleSearch.exact.map((person) => person.id));
    const exactPersonSearch = peopleSearch.exact.length > 0;
    const exactPersonLocalWorkIds = exactPersonSearch
      ? new Set(coreLocalWorkIdsForPeople([...exactPersonIds]))
      : new Set();
    if (exactPersonSearch) {
      for (const personId of exactPersonIds) {
        const person = library.peopleById?.get(String(personId));
        for (const workId of person?.works || []) exactPersonLocalWorkIds.add(String(workId));
      }
    }
    mark("localRelations");
    const actorRowResults = exactPersonSearch
      ? peopleSearch.exact.map((person) => mergedActorMovieRowsResult
          ? mergedActorMovieRowsResult(person.id)
          : { rows: mergedActorMovieRows(person.id), cacheable: true })
      : [];
    const exactPersonLocalWorks = exactPersonSearch
      ? enrichLocalWorksWithActorMovieInfo(
          [...exactPersonLocalWorkIds].map((workId) => library.worksById.get(String(workId))).filter(Boolean),
          actorRowResults.flatMap((result) => result.rows)
        )
      : [];
    mark("actorEnrich");
    const matchesExactPerson = (work) => exactPersonIds.has(work.personId)
      || exactPersonLocalWorkIds.has(String(work.id || ""));
    const rankingResult = localMarkerQuery || codeSearch || exactPersonSearch
      ? { works: [], cacheable: true }
      : rankingMissingSearchResult ? rankingMissingSearchResult() : { works: rankingMissingSearchWorks(), cacheable: true };
    const rankingMissingWorks = rankingResult.works;
    const rankingMissingKeys = new Set(rankingMissingWorks
      .map((work) => storedWorkCodeKey(work.infoSummary?.code || work.directoryName || work.title))
      .filter(Boolean));
    const actorResult = localMarkerQuery || codeSearch
      ? { works: [], cacheable: true }
      : exactPersonSearch
        ? actorMissingSearchResultForPeople
          ? actorMissingSearchResultForPeople([...exactPersonIds], rankingMissingKeys)
          : { works: actorMissingSearchWorksForPeople([...exactPersonIds], rankingMissingKeys), cacheable: true }
        : actorMissingSearchResult
          ? actorMissingSearchResult(rankingMissingKeys)
          : { works: actorMissingSearchWorks(rankingMissingKeys), cacheable: true };
    const actorMissingWorks = actorResult.works;
    mark("missingWorks");
    const usesTextMatcher = !localMarkerQuery && !codeSearch && !exactPersonSearch;
    if (usesTextMatcher) prewarmWorkSearch([...rankingMissingWorks, ...actorMissingWorks]);
    const matchesQuery = usesTextMatcher ? createWorkSearchMatcher(query) : null;
    const matches = localMarkerQuery
      ? allWorks().filter((work) => workHasLocalMarker(work, localMarkerQuery))
      : codeSearch ? codeSearch.works
        : exactPersonSearch
          ? exactPersonLocalWorks.filter(matchesExactPerson)
          : allWorks().filter((work) => exactPersonIds.has(work.personId) || matchesQuery(work));
    const rankingMissingMatches = usesTextMatcher ? rankingMissingWorks.filter(matchesQuery) : [];
    const actorMissingMatches = actorMissingWorks.filter((work) => exactPersonSearch
      ? exactPersonIds.has(work.personId) : matchesQuery(work));
    mark("workMatches");
    const candidates = [
      ...matches,
      ...rankingMissingMatches,
      ...actorMissingMatches
    ];
    const matchedWorks = dedupeWorksForDisplay(excludeWestern ? withoutWesternWorks(candidates) : candidates).filter(workMatcher("main"));
    mark("dedupe");
    // Person chips open the full person endpoint on selection.
    const { readProfile } = peopleSearch;
    const presentPerson = readProfile && peopleSearch.people.length && createPublicPersonPresenter
      ? createPublicPersonPresenter(readProfile) : publicPerson;
    const personScopes = ["main", "western"].map(scope => [scope,
      peopleScopeService.personMatcher?.(scope)
        || ((person) => peopleScopeService.personMatches?.(person, scope) ?? (scope === "main"))
    ]);
    const searchPeopleInScope = excludeWestern ? peopleSearch.people.filter(personScopes[0][1]) : peopleSearch.people;
    const people = searchPeopleInScope.map(person => ({
      ...presentPerson(person, { skipFallbackAvatar: true }),
      searchScopes: personScopes.filter(([, matches]) => matches(person)).map(([scope]) => scope)
    }));
    const source = makeSearchSource(matchedWorks, people,
      readProfile?.cacheable !== false && rankingResult.cacheable !== false && actorResult.cacheable !== false
        && actorRowResults.every((result) => result.cacheable !== false));
    if (codeSearch?.codeMatch) source.codeMatch = codeSearch.codeMatch;
    mark("publicPeople");
    source.cacheable = source.cacheable !== false && workInfoReadCacheable() && workSearchReadCacheable();
    if (source.cacheable) derivedBudget.write(searchSourceCache, cacheKey, source, source.works.length, 48);
    return source;
  }

  function makeSearchSource(works, people, cacheable) {
    return {
      works, people, cacheable, categories: null,
      categoryWorks: new Map(), staticFacetsByCategory: new Map(),
      facetsByCategory: new Map(), facetsStamp: userStateStamp(),
      filteredByMode: new Map()
    };
  }

  function cachedSearchCategory(source, category) {
    if (category === "all") return source.works;
    const cached = derivedBudget.read(source.categoryWorks, category);
    if (cached) return cached;
    const matchesWestern = workMatcher("western");
    const filtered = source.works.filter((work) => workCategory(work, matchesWestern) === category);
    return derivedBudget.write(source.categoryWorks, category, filtered, filtered.length);
  }

  function cachedSearchFacets(source, category, categoryWorks) {
    const stamp = userStateStamp();
    if (source.facetsStamp !== stamp) {
      source.facetsStamp = stamp;
      source.facetsByCategory.clear();
    }
    if (source.facetsByCategory.has(category)) return source.facetsByCategory.get(category);
    const base = source.staticFacetsByCategory.get(category) ?? lightweightStaticFacets(categoryWorks);
    const facets = withUserFacets(categoryWorks, base);
    if (workInfoReadCacheable() && workSearchReadCacheable()) {
      source.staticFacetsByCategory.set(category, base);
      source.facetsByCategory.set(category, facets);
    }
    return facets;
  }

  function cachedSearchFilter(source, category, categoryWorks, filter) {
    const filters = requestedFilters(filter);
    if (!filters.length) return categoryWorks;
    const filterKey = `${category}:${filters.join(",")}`;
    const workStamp = currentStamp();
    const conditions = filters.map((item) => {
      const key = baseWorkFilter(item);
      return { key, excluded: item !== key, known: cacheableFilters.has(key) || isTraitFilter(key) };
    });
    const matchesFilter = prepareWorkFilters(filters, true);
    const matchesFilters = (work) => conditions.every(({ key, excluded, known }) =>
      !known || Boolean(matchesFilter(work, key, workStamp)) !== excluded);
    if (!conditions.every(({ known }) => known)) return categoryWorks.filter(matchesFilters);
    // Catalogue changes replace the source. Only personal conditions (including
    // exclusions) need a revision here, so static arrays retain their sort cache.
    const stamp = conditions.some(({ key }) => userStateFilters.has(key)) ? userStateStamp() : null;
    const cached = readFilterCache(source.filteredByMode, filterKey);
    if (cached && cached.stamp === stamp) return cached.works;
    const filtered = measure("filter", () => categoryWorks.filter(matchesFilters));
    if (workInfoReadCacheable() && workSearchReadCacheable()) {
      writeFilterCache(source.filteredByMode, filterKey, { stamp, works: filtered });
    }
    return filtered;
  }

  function readFilterCache(cache, key) {
    return derivedBudget.read(cache, key);
  }

  function writeFilterCache(cache, key, value) {
    return derivedBudget.write(cache, key, value, value.works.length, FILTER_SOURCE_CACHE_LIMIT);
  }

  function ensureDerivedCacheStamp() {
    const stamp = currentStamp();
    if (derivedCacheStamp === stamp) return;
    derivedCacheStamp = stamp;
    traitCache = new WeakMap();
    traitFacetCache = new WeakMap();
    compactFacetCache = new WeakMap();
    derivedBudget.clear();
    sortedWorksCache = new WeakMap();
    listSourceCache.clear();
    searchSourceCache.clear();
    searchSourceCacheStamp = "";
  }

  function traitsForWork(work, stamp = currentStamp()) {
    const cached = traitCache.get(work);
    if (cached?.stamp === stamp) return cached.traits;
    const traits = deriveWorkTraits(work, compactFacetRow(work, stamp) || {});
    // Compact prefix DTOs carry complete labels before their detail hydration.
    // Other pending providers must not freeze an incomplete label snapshot.
    if ((!work.missingCodeSearchPending || work.missingCodeSearchTraitsReady)
      && workInfoReadCacheable() && workSearchReadCacheable()) {
      traitCache.set(work, { stamp, traits });
    }
    return traits;
  }

  function workTraitFacets(works, visibilityUrl = null) {
    const stamp = currentStamp();
    const cached = traitFacetCache.get(works);
    const byVisibility = cached?.stamp === stamp ? cached.byVisibility : new Map();
    const key = visibilityUrl ? ["includeMissingLocal", "includeCompilation"]
      .map((name) => !visibilityUrl.searchParams.has(name) || visibilityUrl.searchParams.get(name) === "1" ? "1" : "0").join("") : "";
    if (byVisibility.has(key)) return byVisibility.get(key);
    const source = visibilityUrl ? workClassificationService.filterForRequest(works, visibilityUrl) : works;
    const facets = summarizeWorkTraits(source, (work) => traitsForWork(work, stamp));
    if (workInfoReadCacheable() && workSearchReadCacheable()
      && !source.some((work) => work.missingCodeSearchPending && !work.missingCodeSearchTraitsReady)) {
      byVisibility.set(key, facets);
      traitFacetCache.set(works, { stamp, byVisibility });
    }
    return facets;
  }

  function compactFacetRow(work, stamp) {
    const cached = compactFacetCache.get(work);
    if (cached?.stamp === stamp) return cached.row;
    const row = workInfoFacetRow(work.id);
    if (workInfoReadCacheable() && workSearchReadCacheable()) compactFacetCache.set(work, { stamp, row });
    return row;
  }

  function searchByCode(rawQuery, excludeWestern) {
    // Only parse a complete code. Extracting a code from a filename or title
    // here would lose the rest of the user's search (part, suffix, etc.).
    const input = rawQuery.normalize("NFKC");
    const prefixOnly = input.endsWith("*");
    const value = prefixOnly ? input.slice(0, -1).trimEnd() : input;
    const parts = /^([a-z]{2,12})[-_\s.–—]*(\d+)$/i.exec(value);
    if (!parts && !/^[a-z][a-z0-9_-]*$/i.test(value)) return null;
    const prefix = storedWorkCodeKey(value);
    if (!prefixOnly && parts && parts[2].length >= 2) {
      const series = parts[1].toUpperCase();
      const digits = parts[2];
      const rawCode = `${series}-${digits}`;
      const parsed = parseWorkCode(rawCode);
      // Keep the catalog's original key ahead of any padded alias. Do not
      // reinterpret special families (FC2, HEYZO, etc.) as standard codes.
      const codes = [rawCode];
      if (parsed?.type === "standard" && parsed.key !== prefix) codes.push(parsed.code);
      for (const code of codes) {
        const key = storedWorkCodeKey(code);
        const local = findExactLocalWork(key, excludeWestern);
        const rows = local ? [local] : fastMissingCodeSearch(key, { exact: true });
        if (rows.length) {
          // A scope filter may hide an exact hit. Never broaden that request
          // to unrelated prefixes just because the matching row was hidden.
          const works = excludeWestern ? withoutWesternWorks(rows) : rows;
          if (!works.length) return { works };
          const shortDigits = digits.replace(/^0+(?=\d{2})/, "");
          return { works, codeMatch: { code, prefix: `${series}-${shortDigits}` } };
        }
      }
    }
    // A trailing star always means a literal prefix, including any zeros.
    // A complete number with no hit must not trigger a full metadata scan
    // or pick up a different work whose description mentions that number.
    const works = [...findLocalWorksByCodePrefix(prefix), ...fastMissingCodeSearch(prefix)];
    return works.length || prefixOnly || parts?.[2].length >= 2 ? { works } : null;
  }

  function findExactLocalWork(codeKey, excludeWestern) {
    const first = localSearchWorkByCodeKey().get(codeKey);
    if (!first || !excludeWestern) return first || null;
    const matchesWestern = workMatcher("western");
    if (!matchesWestern(first)) return first;
    return findLocalWorksByCodePrefix(codeKey).find(work =>
      !matchesWestern(work) && [work.infoSummary?.code, work.directoryName, work.title]
        .some(value => storedWorkCodeKey(value || "") === codeKey)) || first;
  }

  function findLocalWorksByCodePrefix(codePrefix) {
    return localWorksByCodePrefix(codePrefix);
  }

  return {
    categorySummaryForWorks,
    categorySummaryPayload,
    facets: workFacets,
    lightweightFacets: lightweightWorkFacets,
    listPayload,
    listFromWorksPayload,
    prewarm,
    prewarmLocalMetadata: enrichedWorks,
    searchPayload,
    visibilityStamp: workClassificationService.visibilityStamp
  };
}

function localMarkerFromSearchQuery(value) {
  const match = String(value || "").trim().match(/^\[\s*([a-z0-9]+)\s*\]$/i);
  const marker = String(match?.[1] || "").toUpperCase();
  return marker === "A" ? marker : "";
}

function requestedFilters(value) {
  return [...new Set(String(value || "all")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item && item !== "all"))].sort();
}
