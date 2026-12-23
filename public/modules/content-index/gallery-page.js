import { PHOTO_CATALOG_LOCALE } from "./photo-catalog.js?v=20260810-photo-catalog-01";
import { addQueryParam } from "../../js/api.js?v=20260701-gallery-merge-01";
import { readWithTimeout } from "../../js/read-timeout.js";

const DEFAULT_GALLERY_PHOTO_CATEGORY = "all";
const IMAGE_LIBRARY_PAGE_LIMIT = 5000;
const IMAGE_LIBRARY_REBASE_ATTEMPTS = 3;
const PHOTO_LIST_BATCH = 80;
const PHOTO_READER_LIMITS = {
  local: 160,
  lan: 160,
  remote: 24,
  fallback: 48
};

export function createGalleryPage(deps) {
  const {
    api,
    clearPersonSelection,
    els,
    formatDateTime,
    galleryListRoute,
    galleryModeLabel,
    hidePersonProfile,
    normalizeUiConfig,
    pushRoute,
    renderGalleryStats,
    renderGalleryView,
    replaceRoute,
    setMainHeader,
    state,
    syncRouteAfterNavigation
  } = deps;

  let imageListRequestVersion = 0;
  let imageListRequest = null;
  let listRefreshHandler = null;
  let librarySummaryTimer = 0;
  let librarySummaryRequest = null;
  let librarySummaryFailure = null;
  let loadedSummaryEndpoint = "";
  let readerGeneration = 0;
  let readerOwner = null;
  let readerStatusRequest = null;
  let photoPageRequest = null;
  let photoFullRequest = null;
  let photoAdjacentRequest = null;
  const contiguousPhotoPrefixes = new WeakSet();
  const imageListItemPositions = new WeakMap();

  // Each list or album outlives an individual read so it can offer retry
  // without discarding the cards or images already on screen.
  function readGallery(path, options) {
    return readWithTimeout(new AbortController(), signal => api(path, { ...options, signal }), {
      parentSignal: options.signal, timeoutMessage: "图库读取超时，请重试"
    });
  }

  function enter(options = {}) {
    if (state.gallery.mode === "cache") state.gallery.mode = "photo";
    clearPersonSelection();
    hidePersonProfile();
    const imageModule = ["photo", "manga"].includes(state.gallery.mode);
    setMainHeader(imageModule ? "图库" : galleryModeLabel(state.gallery.mode), imageModule ? "套图和韩漫" : "本地媒体");
    renderGalleryStats();
    renderGalleryView();
    window.clearTimeout(librarySummaryTimer);
    if (imageModule) {
      // The list and reader own their own queries. Don't put a catalog-wide
      // summary ahead of the first page on the same local server.
      if (!options.openingReader && imageLibraryListNeedsLoad() && !isImageLibraryListLoading()) {
        void loadImageLibraryItems({ renderStart: false });
      }
      librarySummaryTimer = window.setTimeout(() => {
        librarySummaryTimer = 0;
        void loadImageLibrary();
      }, 100);
    } else {
      librarySummaryTimer = window.setTimeout(() => {
        librarySummaryTimer = 0;
        void loadImageLibrary();
      }, 1000);
    }
    syncRouteAfterNavigation(options);
  }

  function applyRouteState(route, listPosition) {
    state.gallery.mode = route.galleryMode || "photo";
    state.gallery.photoView = state.gallery.mode !== "photo" ? "albums"
      : ["albums", "people"].includes(route.galleryPhotoView) ? route.galleryPhotoView : "collections";
    state.gallery.photoCollection = state.gallery.photoView === "people" ? null : route.galleryPhotoCollection || null;
    state.gallery.query = route.galleryQuery || "";
    const search = els?.workGrid?.querySelector(".gallery-search");
    if (search && search.value !== state.gallery.query) search.value = state.gallery.query;
    state.gallery.mediaKind = state.gallery.mode === "media" ? route.galleryMediaKind || "all" : "all";
    state.gallery.category = route.galleryCategory || (state.gallery.mode === "photo" ? DEFAULT_GALLERY_PHOTO_CATEGORY : "all");
    state.gallery.subCategory = route.gallerySubCategory || "all";
    state.gallery.person = route.galleryPerson || "all";
    state.gallery.seriesKey = ["media", "tv"].includes(state.gallery.mode) ? route.gallerySeriesKey || "" : "";
    state.gallery.episodeQuery = route.galleryEpisodeQuery || "";
    state.gallery.photoDate = route.galleryPhotoDate || "all";
    state.gallery.photoSite = route.galleryPhotoSite || "";
    state.gallery.sort = state.gallery.query ? "updated"
      : state.gallery.photoView === "people" ? photoPeopleSort(route.gallerySort)
        : route.gallerySort || (state.gallery.photoCollection ? "issue" : "updated");
    state.gallery.sortDirection = !state.gallery.query && state.gallery.mode === "photo" && ["asc", "desc"].includes(route.gallerySortDirection)
      ? route.gallerySortDirection : "";
    const restoring = state.gallery.mode === "photo" && listPosition?.key === imageLibraryListKey() && Number.isSafeInteger(listPosition.limit);
    state.gallery.visibleLimit = restoring ? Math.max(PHOTO_LIST_BATCH, listPosition.limit) : PHOTO_LIST_BATCH;
    // Two rapid Forward actions can target the exact same list read. Keep only
    // that request, never a reader-owned continuation or a forced reload.
    if (!route.galleryAlbumId || !restoring || imageListRequest?.key !== listPosition.key
        || imageListRequest.historyLimit !== state.gallery.visibleLimit) cancelImageLibraryListRequest();
    resetReader();
  }

  async function openRouteTarget(route) {
    // A visit to a later album can cover more rows than the list entry it
    // came from. Fill the missing range without delaying the album itself.
    const list = state.gallery.list;
    if (route.galleryMode === "photo" && state.gallery.visibleLimit > PHOTO_LIST_BATCH && list?.key === imageLibraryListKey() && list.hasMore
        && list.rawLoaded < state.gallery.visibleLimit && !isImageLibraryListLoading()) {
      void loadImageLibraryItems({ resumePrefix: true, renderStart: false });
    }
    if (route.galleryMode === "photo" && route.galleryAlbumId) {
      await openPhotoSet(route.galleryAlbumId, { skipRoute: true });
      return;
    }
    if (route.galleryMode === "manga" && route.galleryComicId) {
      await openMangaComic(route.galleryComicId, {
        chapterIndex: route.galleryChapterIndex,
        skipRoute: true
      });
      return;
    }
    if (["western", "media", "movie", "tv"].includes(route.galleryMode) && route.galleryMediaId) {
      await openGalleryMedia(route.galleryMediaId, { skipRoute: true });
    }
  }

  function setStatus(message) {
    state.gallery.status = message || "";
    const node = els.workGrid.querySelector(".gallery-status");
    if (node) node.textContent = state.gallery.status;
    syncReaderOpenRecovery();
  }

  function setLibraryStatus(message) {
    if (state.activeView === "gallery" && !hasReaderIntent()) setStatus(message);
  }

  function hasUnsubmittedGallerySearchDraft() {
    const active = document.activeElement;
    if (!active?.classList?.contains("gallery-search")) return false;
    return String(active.value || "").trim() !== String(state.gallery.query || "").trim();
  }

  function refreshGalleryAfterLibraryChange(options = {}) {
    if (state.activeView !== "gallery") return;
    renderGalleryStats();
    if (hasReaderIntent()) {
      listRefreshHandler?.({ loading: false, readerActive: true, listChanged: options.listChanged });
      setStatus(state.gallery.status);
      return;
    }
    if (listRefreshHandler?.(options)) {
      setStatus(state.gallery.status);
      return;
    }
    if (!hasUnsubmittedGallerySearchDraft()) {
      renderGalleryView(options);
    } else {
      setStatus(state.gallery.status);
    }
  }

  function hasReaderIntent() {
    return Boolean(state.gallery.album || state.gallery.comic || state.gallery.media
      || readerStatusRequest && readerRequestCurrent(readerOwner));
  }

  function isPhotoSetOpening() {
    return readerOwner?.type === "photo" && Boolean(readerOwner.openRead?.pending) && readerRequestCurrent(readerOwner);
  }

  function setListRefreshHandler(handler) {
    listRefreshHandler = typeof handler === "function" ? handler : null;
  }

  function cancelImageLibraryListRequest() {
    imageListRequest?.controller.abort();
    imageListRequest = null;
    imageListRequestVersion += 1;
    state.gallery.listLoadingKey = "";
  }

  function summaryEndpoint() {
    if (state.gallery.mode === "photo") return "/api/image-library/summary?mode=photo";
    return isImageLibraryMode() ? "/api/image-library/summary" : "/api/image-library/summary?cache=0";
  }

  function getSummaryReadFailure() {
    return state.activeView === "gallery" && !state.gallery.data && !hasReaderIntent()
      && librarySummaryFailure?.endpoint === summaryEndpoint() ? librarySummaryFailure : null;
  }

  function retrySummaryRead(failure) {
    if (!failure || failure !== getSummaryReadFailure()) return Promise.resolve(null);
    const generation = readerGeneration;
    return loadImageLibrary({ reload: true }).then(data => ({
      data,
      isCurrent: () => state.activeView === "gallery" && readerGeneration === generation && !hasReaderIntent()
    }));
  }

  async function loadImageLibrary(options = {}) {
    if (state.activeView !== "gallery") return;
    const endpoint = options.refresh ? "/api/image-library/rescan" : summaryEndpoint();
    if (librarySummaryRequest) {
      if (librarySummaryRequest.endpoint === endpoint || options.refresh || librarySummaryRequest.endpoint === "/api/image-library/rescan") return librarySummaryRequest.promise;
      librarySummaryRequest.controller.abort();
    }
    if (state.gallery.data && (!loadedSummaryEndpoint || loadedSummaryEndpoint === endpoint)
      && !options.refresh && !options.reload && !librarySummaryRequest) {
      setLibraryStatus(state.gallery.data.scannedAt ? `索引 ${formatDateTime(state.gallery.data.scannedAt)}` : state.gallery.status);
      refreshGalleryAfterLibraryChange({ preserveScroll: true });
      return;
    }
    const request = { endpoint, controller: new AbortController(), promise: null };
    librarySummaryRequest = request;
    state.gallery.loading = true;
    setLibraryStatus(options.refresh ? "正在刷新图像资料库索引" : "正在读取图像资料库");
    request.promise = readLibrarySummary(request, options);
    refreshGalleryAfterLibraryChange({ preserveScroll: true, summaryChanged: true });
    return request.promise;
  }

  async function readLibrarySummary(request, options) {
    const isCurrent = () => librarySummaryRequest === request && !request.controller.signal.aborted;
    try {
      const signal = request.controller.signal;
      const data = await (options.refresh
        ? api(request.endpoint, { method: "POST", signal })
        : readGallery(request.endpoint, { method: "GET", signal }));
      if (!isCurrent()) return null;
      state.gallery.data = data;
      loadedSummaryEndpoint = request.endpoint;
      state.gallery.cache = data.cache || null;
      state.uiConfig = normalizeUiConfig({ ...state.uiConfig, ...(data.config || {}), ...(data.cache ? { imageReaderCacheMaxBytes: data.cache.maxBytes } : {}) });
      librarySummaryFailure = null;
      setLibraryStatus(data.scannedAt ? `索引 ${formatDateTime(data.scannedAt)}` : "");
      state.gallery.loading = false;
      refreshGalleryAfterLibraryChange({ preserveScroll: true, summaryChanged: true });
      return data;
    } catch (error) {
      if (!isCurrent()) return null;
      state.gallery.loading = false;
      librarySummaryFailure = { endpoint: request.endpoint, message: error.message || "图像资料库读取失败" };
      setLibraryStatus(librarySummaryFailure.message);
      refreshGalleryAfterLibraryChange({ preserveScroll: true, summaryChanged: true });
      return null;
    } finally {
      if (librarySummaryRequest === request) {
        librarySummaryRequest = null;
        state.gallery.loading = false;
      }
    }
  }

  function isImageLibraryMode() {
    return ["photo", "manga"].includes(state.gallery.mode);
  }

  function effectivePhotoView(query) {
    if (state.gallery.mode !== "photo") return "";
    return query || state.gallery.photoCollection ? "albums" : state.gallery.photoView || "collections";
  }

  function photoPeopleSort(sort) {
    return sort === "title" ? "title" : "count";
  }

  function imageLibraryListKey() {
    if (!["photo", "manga", "western", "media", "movie", "tv"].includes(state.gallery.mode)) return "";
    const query = String(state.gallery.query || "").trim();
    const scope = query ? {} : state.gallery;
    const photoView = effectivePhotoView(query);
    const episodeQuery = selectedSeries(scope) ? scope.episodeQuery : "";
    return JSON.stringify({
      mode: state.gallery.mode,
      mediaKind: state.gallery.mode === "media" ? scope.mediaKind || "all" : "",
      photoView,
      collection: state.gallery.mode === "photo" ? scope.photoCollection || "" : "",
      category: state.gallery.mode === "manga" ? "" : scope.category || "all",
      subCategory: state.gallery.mode === "photo" ? scope.subCategory || "all" : "",
      person: ["photo", "western", "media", "tv"].includes(state.gallery.mode) ? scope.person || "all" : "",
      seriesKey: ["media", "tv"].includes(state.gallery.mode) ? scope.seriesKey || "" : "",
      date: state.gallery.mode === "photo" ? scope.photoDate || "all" : "",
      ...(photoView && scope.photoSite ? { site: scope.photoSite } : {}),
      query,
      ...(episodeQuery ? { episodeQuery } : {}),
      sort: query ? "relevance" : photoView === "people" ? photoPeopleSort(state.gallery.sort)
        : ["photo", "media", "movie"].includes(state.gallery.mode) ? state.gallery.sort || "updated" : "",
      ...(!query && photoView && state.gallery.sortDirection ? { sortDirection: state.gallery.sortDirection } : {})
    });
  }

  function imageLibraryListPath(options = {}) {
    const query = String(state.gallery.query || "").trim();
    const scope = query ? {} : state.gallery;
    const photoView = effectivePhotoView(query);
    const episodic = selectedSeries(scope);
    const params = new URLSearchParams({
      mode: state.gallery.mode,
      limit: String(Math.max(1, Number(options.limit || state.gallery.visibleLimit || 80))),
      offset: String(Math.max(0, Number(options.offset || 0))),
      sort: query ? "relevance" : episodic ? "title" : state.gallery.sort || "updated"
    });
    if (query) params.set("q", query);
    if (episodic && scope.episodeQuery) params.set("q", scope.episodeQuery);
    if (state.gallery.mode === "photo") {
      params.set("photoView", photoView);
      if (photoView === "people") params.set("sort", photoPeopleSort(state.gallery.sort));
      if (!query && state.gallery.sortDirection) params.set("direction", state.gallery.sortDirection);
      if (photoView === "collections" && !query) {
        params.set("collectionPage", "1");
        params.set("collectionLocale", PHOTO_CATALOG_LOCALE);
        if (scope.category && scope.category !== "all") params.set("categoryContents", "1");
      }
      if (scope.category && scope.category !== "all") params.set("category", scope.category);
      if (scope.subCategory && scope.subCategory !== "all") params.set("subCategory", scope.subCategory);
      if (scope.person && scope.person !== "all") params.set("person", scope.person);
      if (scope.photoDate && scope.photoDate !== "all") params.set("date", scope.photoDate);
      if (scope.photoSite) params.set("site", scope.photoSite);
      if (scope.photoCollection) params.set("collection", scope.photoCollection);
    } else if (["western", "media", "movie", "tv"].includes(state.gallery.mode)) {
      if (state.gallery.mode === "media" && scope.mediaKind && scope.mediaKind !== "all") params.set("kind", scope.mediaKind);
      if (scope.category && scope.category !== "all") params.set("category", scope.category);
      if (["media", "tv"].includes(state.gallery.mode) && scope.seriesKey) {
        params.set("seriesKey", scope.seriesKey);
      } else if (["western", "media", "tv"].includes(state.gallery.mode) && scope.person && scope.person !== "all") {
        params.set("person", scope.person);
      }
    }
    return `/api/image-library/items?${params.toString()}`;
  }

  function selectedSeries(scope) {
    return ["media", "tv"].includes(state.gallery.mode) && Boolean(scope.seriesKey || scope.person && scope.person !== "all");
  }

  function imageLibraryListNeedsLoad() {
    const key = imageLibraryListKey();
    if (!key || state.gallery.list?.key !== key) return Boolean(key);
    const loaded = Array.isArray(state.gallery.list.items) ? state.gallery.list.items.length : 0;
    if (state.gallery.list.hasMore === false || Number(state.gallery.list.rawLoaded ?? loaded) >= Number(state.gallery.list.total ?? Infinity)) return false;
    const target = Math.min(Math.max(1, Number(state.gallery.visibleLimit || 80)), Number(state.gallery.list.total || loaded));
    return loaded < target;
  }

  function isImageLibraryListLoading() {
    return Boolean(state.gallery.listLoadingKey && state.gallery.listLoadingKey === imageLibraryListKey());
  }

  function sameImageLibraryRevision(left, right) {
    if ((left?.collectionPage === true) !== (right?.collectionPage === true)) return false;
    const leftRevision = String(left?.listRevision || "");
    const rightRevision = String(right?.listRevision || "");
    if (leftRevision || rightRevision) return Boolean(leftRevision && leftRevision === rightRevision);
    return String(left?.scannedAt || "") === String(right?.scannedAt || "");
  }

  function matchesPageValue(value, expected) {
    return value == null || value === expected || value === String(expected);
  }

  function checkImageLibraryPage(data, offset) {
    // The cursor describes server rows, including repeated cards. Check it
    // before merging or replacing the index of the last accepted list.
    const items = data?.items;
    const total = Number(data?.total ?? 0);
    if (!Array.isArray(items) || items.some(item => !item || typeof item !== "object" || Array.isArray(item))
        || !matchesPageValue(data.offset, offset) || !matchesPageValue(data.count, items.length)
        || !matchesPageValue(data.nextOffset, offset + items.length)
        || !Number.isSafeInteger(total) || total < 0 || !matchesPageValue(data.total, total)) {
      throw new Error("图库分页数据不完整，请重试。");
    }
  }

  async function reloadImageLibraryPrefix(path, target, request, isCurrent, firstPage = null, acceptedOffset = 0) {
    const [endpoint, query] = path.split("?");
    for (let attempt = 0; attempt < IMAGE_LIBRARY_REBASE_ATTEMPTS; attempt += 1) {
      let prefix = null;
      let offset = 0;
      let items = [];
      let hasMore = true;
      if (attempt === 0 && firstPage) {
        items = acceptedOffset ? firstPage.items : mergeImageLibraryListItems([], firstPage.items);
        offset = acceptedOffset || firstPage.items.length;
        const total = Number(firstPage.total ?? offset);
        hasMore = offset > 0 && offset < total;
        prefix = { ...firstPage, items, rawLoaded: offset, total, hasMore };
        if (offset >= target || !hasMore) return prefix;
      }
      while (offset < target && hasMore) {
        if (!isCurrent()) return null;
        const params = new URLSearchParams(query);
        params.set("offset", String(offset));
        params.set("limit", String(Math.min(IMAGE_LIBRARY_PAGE_LIMIT, target - offset)));
        const data = await readGallery(`${endpoint}?${params}`, { signal: request.controller.signal });
        if (!isCurrent()) return null;
        checkImageLibraryPage(data, offset);
        if (prefix && !sameImageLibraryRevision(prefix, data)) break;
        items = mergeImageLibraryListItems(items, data.items);
        offset += data.items.length;
        const total = Number(data.total ?? offset);
        hasMore = data.items.length > 0 && offset < total;
        prefix = { ...data, items, rawLoaded: offset, total, hasMore };
        if (offset >= target || !hasMore) return prefix;
      }
    }
    throw new Error("图库列表持续变化，请稍后重试");
  }

  async function loadImageLibraryItems(options = {}) {
    const key = imageLibraryListKey();
    if (!key || options.signal?.aborted) return null;
    const currentList = state.gallery.list?.key === key ? state.gallery.list : null;
    const targetCount = Math.max(1, Number(options.targetCount || state.gallery.visibleLimit || PHOTO_LIST_BATCH));
    const loadedCount = Array.isArray(currentList?.items) ? currentList.items.length : 0;
    const rawLoaded = Math.max(loadedCount, Number(currentList?.rawLoaded || 0));
    const knownTotal = Number(currentList?.total || 0);
    const hasKnownTotal = currentList && Number.isFinite(Number(currentList.total));
    if (!options.force && currentList && (loadedCount >= targetCount || currentList.hasMore === false || (hasKnownTotal && rawLoaded >= knownTotal))) return currentList;
    if (!options.force && !options.signal && state.gallery.listLoadingKey === key) return null;

    const offset = options.force ? 0 : rawLoaded;
    const requestLimit = Math.min(IMAGE_LIBRARY_PAGE_LIMIT, Math.max(1, targetCount - (options.force ? 0 : loadedCount)));
    const requestPath = imageLibraryListPath({ limit: requestLimit, offset });

    imageListRequest?.controller.abort();
    const requestVersion = ++imageListRequestVersion;
    const request = { controller: new AbortController(), key, version: requestVersion,
      historyLimit: options.signal || options.force ? null : targetCount };
    const cancel = () => request.controller.abort();
    options.signal?.addEventListener("abort", cancel, { once: true });
    imageListRequest = request;
    const isCurrent = () => imageListRequest === request && requestVersion === imageListRequestVersion
      && !request.controller.signal.aborted && key === imageLibraryListKey() && state.activeView === "gallery";
    state.gallery.listLoadingKey = key;
    state.gallery.listError = "";
    state.gallery.listErrorKey = "";
    if (!listRefreshHandler?.({ loading: true }) && options.renderStart !== false && !hasUnsubmittedGallerySearchDraft()) renderGalleryView({ preserveScroll: true });

    try {
      const resume = options.resumePrefix && offset > 0;
      let data = resume ? currentList : await readGallery(requestPath, {
        signal: request.controller.signal, ...(state.gallery.mode === "photo" ? { priority: "high" } : {})
      });
      if (!isCurrent()) return null;
      if (!resume) checkImageLibraryPage(data, offset);
      const prefixTarget = Math.max(targetCount, rawLoaded);
      const reloadingPrefix = resume || offset === 0 && data.items.length > 0 && data.items.length < prefixTarget
        && data.items.length < Number(data.total ?? Infinity);
      const rebased = reloadingPrefix || offset > 0 && !sameImageLibraryRevision(currentList, data);
      if (rebased) {
        data = await reloadImageLibraryPrefix(requestPath, reloadingPrefix ? prefixTarget : offset + requestLimit,
          request, isCurrent, reloadingPrefix ? data : null, resume ? rawLoaded : 0);
        if (!data || !isCurrent()) return null;
      }
      const incoming = data.items;
      const items = rebased ? incoming : mergeImageLibraryListItems(offset > 0 ? currentList?.items : [], incoming);
      const nextRawLoaded = rebased ? data.rawLoaded : offset + incoming.length;
      const nextTotal = Number(data.total ?? currentList?.total ?? nextRawLoaded);
      state.gallery.list = {
        ...(currentList || {}),
        ...data,
        collectionPage: data.collectionPage === true,
        categoryDirect: data.categoryDirect === true,
        categoryCoverUrl: data.categoryCoverUrl || "",
        items,
        count: items.length,
        limit: items.length,
        offset: 0,
        rawLoaded: nextRawLoaded,
        total: nextTotal,
        hasMore: (rebased ? data.hasMore : incoming.length > 0) && nextRawLoaded < nextTotal,
        key
      };
      state.gallery.listLoadingKey = "";
      state.gallery.listError = "";
      state.gallery.listErrorKey = "";
      if (!hasReaderIntent()) state.gallery.status = data.scannedAt ? `索引 ${formatDateTime(data.scannedAt)}` : state.gallery.status;
      refreshGalleryAfterLibraryChange({ preserveScroll: true, listChanged: true, previousList: currentList });
      return state.gallery.list;
    } catch (error) {
      if (!isCurrent()) return null;
      state.gallery.listLoadingKey = "";
      state.gallery.listError = error.message || "图库列表读取失败";
      state.gallery.listErrorKey = key;
      if (hasReaderIntent()) {
        listRefreshHandler?.({ loading: false });
        return null;
      }
      setStatus(state.gallery.listError);
      if (!listRefreshHandler?.({ loading: false }) && !hasUnsubmittedGallerySearchDraft()) renderGalleryView({ preserveScroll: true });
      return null;
    } finally {
      options.signal?.removeEventListener("abort", cancel);
      if (imageListRequest === request) {
        imageListRequest = null;
        state.gallery.listLoadingKey = "";
      }
    }
  }

  function mergeImageLibraryListItems(existing = [], incoming = []) {
    const previousIndex = imageListItemPositions.get(existing);
    const positions = previousIndex || new Map();
    const items = previousIndex ? existing.slice() : [];
    // Transfer the index when publishing a new array. The old snapshot can
    // remain mounted while the renderer checks the accepted list.
    if (previousIndex) imageListItemPositions.delete(existing);
    const append = (rows) => {
      for (const item of rows || []) {
        const id = String(item?.id || item?.collectionId || item?.routePath || "");
        // Missing identity retains the response and uses the renderer's full fallback.
        const key = id ? `${String(item?.type || "")}:${id}` : item;
        const position = positions.get(key);
        if (position === undefined) {
          positions.set(key, items.length);
          items.push(item);
        } else items[position] = item;
      }
    };
    if (!previousIndex) append(existing);
    append(incoming);
    imageListItemPositions.set(items, positions);
    return items;
  }

  function clearReaderState() {
    state.gallery.album = null;
    state.gallery.comic = null;
    state.gallery.chapter = null;
    state.gallery.media = null;
  }

  function beginReaderRequest(type, id) {
    cancelPhotoAdjacentRequest();
    readerOwner?.controller.abort();
    const owner = { generation: ++readerGeneration, mode: state.gallery.mode, type, id, controller: new AbortController() };
    readerOwner = owner;
    photoPageRequest = null;
    photoFullRequest = null;
    readerStatusRequest = null;
    return owner;
  }

  function readerRequestCurrent(owner, albumId = "") {
    return Boolean(owner && owner === readerOwner && owner.generation === readerGeneration && !owner.controller.signal.aborted
      && state.activeView === "gallery" && state.gallery.mode === owner.mode
      && (!albumId || owner.type === "photo" && owner.id === albumId && state.gallery.album?.id === albumId));
  }

  function setReaderRequestStatus(owner, request, message) {
    if (!readerRequestCurrent(owner)) return;
    readerStatusRequest = request;
    setStatus(message);
  }

  function clearReaderRequestStatus(owner, request) {
    if (!readerRequestCurrent(owner) || readerStatusRequest !== request) return;
    readerStatusRequest = null;
    setStatus("");
  }

  function resetReader() {
    cancelPhotoAdjacentRequest();
    readerOwner?.controller.abort();
    readerGeneration += 1;
    readerOwner = null;
    photoPageRequest = null;
    photoFullRequest = null;
    if (readerStatusRequest) setStatus("");
    readerStatusRequest = null;
    clearReaderState();
  }

  function syncRoute(mode = "push") {
    if (state.activeView !== "gallery") return;
    if (mode === "replace") replaceRoute();
    else pushRoute();
  }

  function galleryListReturnPath() {
    if (galleryListRoute) return galleryListRoute();
    if (state.gallery.mode === "movie") return "/movies";
    if (state.gallery.mode === "tv") return "/tv";
    if (state.gallery.mode === "media") return "/media";
    return "/media";
  }

  function openPhotoSet(albumId, options = {}) {
    const replacePending = readerRequestCurrent(readerOwner) && readerOwner.pendingPhotoRoute;
    const owner = beginReaderRequest("photo", albumId);
    if (options.listReturn) owner.listReturn = { ...options.listReturn, key: imageLibraryListKey() };
    return openReaderTarget(owner, "套图", async signal => {
      if (options.listReturn && !options.skipRoute && !owner.pendingPhotoRoute) {
        // Browser Back must be able to cancel the open before the archive responds.
        owner.pendingPhotoRoute = true;
        syncRouteAfterNavigation({ ...options, replaceRoute: options.replaceRoute || replacePending,
          routeOverrides: { ...options.routeOverrides, galleryAlbumId: albumId } });
      }
      const data = await readGallery(photoSetPath(albumId, { imageLimit: photoReaderInitialLimit() }), { signal });
      return { album: photoReaderAlbum(data, albumId), cache: data.cache };
    }, ({ album, cache }) => {
      const routeOptions = owner.pendingPhotoRoute ? { skipRoute: true } : options;
      owner.pendingPhotoRoute = false;
      return showPhotoSet(album, cache, routeOptions);
    });
  }

  function openReaderTarget(owner, label, load, show) {
    const opening = { label, pending: false, error: "", retry: read };
    owner.openRead = opening;
    return read();

    async function read() {
      if (!readerRequestCurrent(owner) || owner.openRead !== opening || opening.pending) return null;
      opening.pending = true;
      setReaderRequestStatus(owner, owner, `正在读取${label}`);
      try {
        const data = await load(owner.controller.signal);
        if (!readerRequestCurrent(owner)) return null;
        const moveFocus = els.workGrid.querySelector(".gallery-reader-open-retry") === document.activeElement;
        owner.openRead = null;
        clearReaderRequestStatus(owner, owner);
        const opened = show(data);
        if (moveFocus) els.workGrid.querySelector(".gallery-reader-back")?.focus({ preventScroll: true });
        return opened;
      } catch (error) {
        if (readerRequestCurrent(owner)) {
          opening.pending = false;
          opening.error = error.message || `${label}读取失败`;
          owner.openRead = opening;
          setReaderRequestStatus(owner, owner, opening.error);
        }
        return null;
      }
    }
  }

  function syncReaderOpenRecovery() {
    const shell = els.workGrid.querySelector(".gallery-shell");
    if (!shell) return;
    const owner = readerOwner;
    const failure = readerRequestCurrent(owner) && owner.openRead;
    let panel = shell.querySelector(":scope > .gallery-reader-open-recovery");
    if (!failure?.error) { panel?.remove(); return; }
    if (!panel) {
      panel = document.createElement("div");
      panel.className = "empty-state gallery-list-state gallery-summary-recovery gallery-reader-open-recovery";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "text-button gallery-reader-open-retry";
      retry.textContent = `重试读取${failure.label}`;
      retry.addEventListener("click", () => {
        if (retry.isConnected) void failure.retry();
      });
      panel.append(document.createElement("span"), retry);
      shell.insertBefore(panel, shell.querySelector(":scope > .gallery-content"));
      if (!failure.pending && owner.listReturn?.restoreFocus && document.activeElement?.dataset.galleryAlbumId === String(owner.id)) {
        retry.focus({ preventScroll: true });
      }
    }
    panel.setAttribute("role", failure.pending ? "status" : "alert");
    panel.firstElementChild.textContent = failure.pending ? `正在重新读取${failure.label}` : failure.error;
    panel.lastElementChild.setAttribute("aria-disabled", String(failure.pending));
    panel.lastElementChild.setAttribute("aria-busy", String(failure.pending));
  }

  function showPhotoSet(album, cache, routeOptions) {
    clearReaderState();
    state.gallery.album = album;
    state.gallery.cache = cache || state.gallery.cache;
    renderGalleryStats();
    renderGalleryView();
    syncRouteAfterNavigation(routeOptions);
    window.scrollTo({ top: 0, behavior: "instant" });
    return album;
  }

  function photoReaderNeighbors(albumId) {
    if (!readerRequestCurrent(readerOwner, albumId)) return null;
    const list = state.gallery.list;
    if (!list || list.key !== imageLibraryListKey()) return null;
    const index = list.items.findIndex(item => item.type === "photo" && String(item.id) === albumId);
    if (index < 0) return null;
    const previous = list.items[index - 1];
    const next = list.items[index + 1];
    return {
      previous: previous?.type === "photo" && previous.id ? previous : null,
      next: next?.type === "photo" && next.id ? next : null,
      canLoadNext: Boolean(list.hasMore && index === list.items.length - 1)
    };
  }

  function cancelPhotoAdjacentRequest() {
    photoAdjacentRequest?.abort();
    photoAdjacentRequest = null;
  }

  async function openAdjacentPhotoSet(albumId, direction) {
    const from = readerOwner;
    let neighbors = photoReaderNeighbors(albumId);
    if (!neighbors || photoAdjacentRequest) return null;
    const request = new AbortController();
    photoAdjacentRequest = request;
    const key = imageLibraryListKey();
    const isCurrent = () => photoAdjacentRequest === request && !request.signal.aborted
      && readerRequestCurrent(from, albumId) && key === imageLibraryListKey();
    try {
      if (direction === "next" && !neighbors.next && neighbors.canLoadNext) {
        const list = await loadImageLibraryItems({
          targetCount: state.gallery.list.items.length + PHOTO_LIST_BATCH, signal: request.signal, renderStart: false
        });
        if (!isCurrent()) return null;
        if (!list) throw new Error(state.gallery.listError || "下一页套图读取失败");
        neighbors = photoReaderNeighbors(albumId);
        if (!neighbors) throw new Error("原套图已不在当前列表，请返回列表查看");
      }
      const item = direction === "previous" ? neighbors.previous : neighbors.next;
      if (!item) return null;
      const id = String(item.id);
      const data = await readGallery(photoSetPath(id, { imageLimit: photoReaderInitialLimit() }), { signal: request.signal });
      if (!isCurrent()) return null;
      const album = photoReaderAlbum(data, id);
      photoAdjacentRequest = null;
      const owner = beginReaderRequest("photo", id);
      owner.listReturn = from.listReturn;
      setStatus("");
      // Replace the album entry so one Back still reaches the originating list.
      return showPhotoSet(album, data.cache, { replaceRoute: true });
    } catch (error) {
      if (isCurrent()) throw error;
      return null;
    } finally {
      if (photoAdjacentRequest === request) photoAdjacentRequest = null;
    }
  }

  function closePhotoSet(albumId) {
    if (!readerRequestCurrent(readerOwner, albumId)) return null;
    const anchor = readerOwner.listReturn;
    resetReader();
    const generation = readerGeneration;
    return {
      ...anchor,
      isCurrent: () => readerGeneration === generation && state.activeView === "gallery" && !hasReaderIntent()
        && anchor?.key === imageLibraryListKey()
    };
  }

  function photoSetPath(albumId, options = {}) {
    const params = new URLSearchParams();
    if (options.imageLimit === "all") {
      params.set("imageLimit", "all");
    } else if (Number.isFinite(Number(options.imageLimit)) && Number(options.imageLimit) > 0) {
      params.set("imageLimit", String(Math.floor(Number(options.imageLimit))));
    }
    if (Number(options.imageOffset) > 0) params.set("imageOffset", String(Math.floor(Number(options.imageOffset))));
    const query = params.toString();
    return `/api/photo-sets/${encodeURIComponent(albumId)}${query ? `?${query}` : ""}`;
  }

  function photoReaderInitialLimit() {
    const mode = String(state.accessMode || "").trim();
    if (mode === "local" || mode === "lan") return PHOTO_READER_LIMITS[mode];
    if (mode === "remote") return PHOTO_READER_LIMITS.remote;
    return PHOTO_READER_LIMITS.fallback;
  }

  function samePhotoArchive(left, right) {
    if (left.imageRevision && right.imageRevision) return left.imageRevision === right.imageRevision;
    if (left.archiveIdentity && right.archiveIdentity) return left.archiveIdentity === right.archiveIdentity;
    return !left.updatedAt || !right.updatedAt || left.updatedAt === right.updatedAt;
  }

  function photoImageRevision(album) {
    return /^[a-f0-9]{24}$/u.test(album?.imageRevision || "") ? album.imageRevision : "";
  }

  function photoReaderAlbum(data, id, offset = 0) {
    const album = data?.album;
    if (album?.id !== id || !Array.isArray(album.images)) throw new Error("套图读取响应无效，请重试");
    const length = album.images.length;
    const count = Number(album.imageCount ?? offset + length);
    const limit = Number(album.imageLimit ?? length);
    const remaining = Math.max(0, count - offset);
    // Older responses can omit paging metadata and use irregular member
    // indexes. A declared range must match the archive before we publish it.
    if (!matchesPageValue(album.imageOffset, offset) || !matchesPageValue(album.imageCount, count)
        || !Number.isSafeInteger(count) || count < 0
        || !matchesPageValue(album.imageLimit, limit) || !Number.isSafeInteger(limit) || limit < 0
        || (remaining > 0 && !length) || length !== Math.min(limit, remaining)
        || (album.imagesTruncated != null && album.imagesTruncated !== (length < remaining))
        || album.images.some((image, index) => typeof image?.url !== "string" || !image.url.trim()
          || (album.imageLimit != null && Number(image.index) !== offset + index + 1))) {
      throw new Error("套图图片数据不完整，请重试");
    }
    const revision = photoImageRevision(album);
    const previewThreshold = Number(album.previewThresholdBytes) || 0;
    if (!revision && !previewThreshold) return album;
    return { ...album, images: album.images.map(image => {
      const url = revision ? addQueryParam(image.url, "archive", revision) : image.url;
      const preview = previewThreshold > 0 && Number(image.bytes) > previewThreshold;
      return { ...image, url, ...(preview ? { previewUrl: addQueryParam(url, "preview", "1") } : {}) };
    }) };
  }

  function replacePhotoReaderArchive(owner, album, cache, renderOptions) {
    const replacement = beginReaderRequest("photo", album.id);
    replacement.listReturn = owner.listReturn;
    state.gallery.album = album;
    state.gallery.cache = cache || state.gallery.cache;
    setStatus("");
    renderGalleryStats();
    renderGalleryView(renderOptions);
    window.scrollTo({ top: 0, behavior: "instant" });
    return album;
  }

  async function refreshPhotoReaderArchive(albumId, revision, isCurrent, beforeReplace) {
    const owner = readerOwner;
    const ownsArchive = () => readerRequestCurrent(owner, albumId) && photoImageRevision(state.gallery.album) === revision;
    if (!revision || !ownsArchive() || !isCurrent()) return null;
    // Share the read, while each retry keeps ownership of its own UI intent.
    owner.photoArchiveRefresh ||= (async () => {
      let limit = Math.max(photoReaderInitialLimit(), state.gallery.album.images.length);
      const options = { signal: owner.controller.signal, cache: "no-store" };
      for (;;) {
        const data = await readGallery(photoSetPath(albumId, { imageLimit: limit }), options);
        if (!ownsArchive()) return null;
        const album = photoReaderAlbum(data, albumId);
        const nextRevision = photoImageRevision(album);
        if (!nextRevision || nextRevision === revision) return null;
        const mounted = state.gallery.album.images.length;
        const total = Number(album.imageCount ?? album.images.length);
        // The old reader can finish appending while the refresh is in flight.
        if (mounted <= limit || album.images.length >= Math.min(mounted, total)) return { album, cache: data.cache };
        limit = mounted;
      }
    })().finally(() => { owner.photoArchiveRefresh = null; });
    const replacement = await owner.photoArchiveRefresh;
    if (!replacement || !ownsArchive() || !isCurrent()) return null;
    beforeReplace?.();
    return replacePhotoReaderArchive(owner, replacement.album, replacement.cache);
  }

  function hasContiguousPhotoPrefix(images) {
    if (contiguousPhotoPrefixes.has(images)) return true;
    if (!images.every((image, index) => Number(image?.index) === index + 1)) return false;
    contiguousPhotoPrefixes.add(images);
    return true;
  }

  function mergePhotoReaderImages(existing = [], incoming = []) {
    // The regular archive API returns successive one-based ranges. Keep
    // earlier snapshots intact and only index/sort irregular legacy pages.
    if (hasContiguousPhotoPrefix(existing)
        && incoming.every((image, index) => Number(image?.index) === existing.length + index + 1)) {
      const images = existing.concat(incoming);
      contiguousPhotoPrefixes.add(images);
      return images;
    }
    const merged = new Map();
    for (const image of [...existing, ...incoming]) {
      const key = Number(image?.index || 0) > 0 ? `index:${Number(image.index)}` : `url:${String(image?.url || image?.name || "")}`;
      if (key !== "url:") merged.set(key, image);
    }
    return [...merged.values()].sort((a, b) => Number(a.index || 0) - Number(b.index || 0));
  }

  function cachedPhotoReaderPage(album, prefix, limit, total) {
    const revision = photoImageRevision(album);
    const directory = album.fullImages;
    if (!revision || revision !== album.fullImagesRevision || !Array.isArray(directory) || directory.length !== total) return null;
    if (!hasContiguousPhotoPrefix(prefix)) return null;
    const offset = prefix.length;
    const page = directory.slice(offset, offset + limit);
    // The offset must still refer to the same contiguous version-bound member range.
    return page.length === limit && page.every((image, index) => Number(image?.index) === offset + index + 1) ? page : null;
  }

  function loadPhotoReaderImages(limit) {
    const owner = readerOwner;
    const album = state.gallery.album;
    if (!album?.id || !readerRequestCurrent(owner, album.id)) return Promise.resolve(null);
    if (photoPageRequest?.owner === owner) return photoPageRequest.promise;
    const currentImages = Array.isArray(album.images) ? album.images : [];
    const totalCount = Math.max(Number(album.imageCount || 0), currentImages.length);
    if (currentImages.length >= totalCount) return Promise.resolve(album);
    const batchSize = photoReaderInitialLimit();
    const requestedTotal = Math.max(currentImages.length + batchSize, Math.floor(Number(limit || 0)) || 0);
    const nextLimit = Math.min(totalCount - currentImages.length, requestedTotal - currentImages.length);
    const request = { owner, albumId: album.id, promise: null };
    photoPageRequest = request;
    setReaderRequestStatus(owner, request, "正在继续读取图片");
    request.promise = (async () => {
      try {
        const options = { signal: owner.controller.signal, cache: "no-store" };
        if (!owner.restartPhotoArchive) {
          const cached = cachedPhotoReaderPage(album, currentImages, nextLimit, totalCount);
          if (cached) {
            // Let simultaneous calls share this continuation before publishing the next prefix.
            await Promise.resolve();
            if (!readerRequestCurrent(owner, album.id) || state.gallery.album !== album) return null;
            const images = currentImages.concat(cached);
            contiguousPhotoPrefixes.add(images);
            state.gallery.album = { ...album, images, imageOffset: 0, imageLimit: images.length, imagesTruncated: images.length < totalCount };
            return state.gallery.album;
          }
          const data = await readGallery(photoSetPath(album.id, { imageLimit: nextLimit, imageOffset: currentImages.length }), options);
          if (!readerRequestCurrent(owner, album.id)) return null;
          const nextAlbum = photoReaderAlbum(data, album.id, currentImages.length);
          if (samePhotoArchive(album, nextAlbum) && Number(nextAlbum.imageCount ?? totalCount) === totalCount) {
            const images = mergePhotoReaderImages(currentImages, nextAlbum.images);
            if (images.length <= currentImages.length) throw new Error("没有读到更多图片，点一下重试");
            const knownRevision = state.gallery.album.fullImagesRevision;
            const fullImagesRevision = knownRevision && knownRevision === photoImageRevision(nextAlbum) ? knownRevision : "";
            state.gallery.album = { ...state.gallery.album, ...nextAlbum, images, imageOffset: 0, imageLimit: images.length,
              imagesTruncated: images.length < totalCount, fullImagesRevision };
            state.gallery.cache = data.cache || state.gallery.cache;
            return state.gallery.album;
          }
          owner.restartPhotoArchive = true;
          photoFullRequest = null;
        }
        const fresh = await readGallery(photoSetPath(album.id, { imageLimit: batchSize }), options);
        if (!readerRequestCurrent(owner, album.id)) return null;
        const firstPage = photoReaderAlbum(fresh, album.id);
        return replacePhotoReaderArchive(owner, firstPage, fresh.cache);
      } catch (error) {
        if (!readerRequestCurrent(owner, album.id)) return null;
        throw error;
      } finally {
        if (photoPageRequest === request) photoPageRequest = null;
        clearReaderRequestStatus(owner, request);
      }
    })();
    return request.promise;
  }

  function fullPhotoReaderImages(album = state.gallery.album) {
    const owner = readerOwner;
    if (!album?.id || !readerRequestCurrent(owner, album.id)) return Promise.resolve([]);
    if (owner.restartPhotoArchive) return Promise.reject(new Error("套图已变化，请继续读取以刷新目录"));
    const currentAlbum = state.gallery.album;
    const images = Array.isArray(currentAlbum.images) ? currentAlbum.images : [];
    const total = Number(currentAlbum.imageCount || images.length || 0);
    if (images.length >= total) return Promise.resolve(images);
    if (Array.isArray(currentAlbum.fullImages) && currentAlbum.fullImages.length >= total) return Promise.resolve(currentAlbum.fullImages);
    if (photoFullRequest?.owner === owner) return photoFullRequest.promise;
    const request = { owner, promise: null };
    photoFullRequest = request;
    request.promise = (async () => {
      try {
        const data = await readGallery(photoSetPath(album.id, { imageLimit: "all" }), { signal: owner.controller.signal, cache: "no-store" });
        if (photoFullRequest !== request || !readerRequestCurrent(owner, album.id)) return [];
        const nextAlbum = photoReaderAlbum(data, album.id);
        const fullImages = nextAlbum.images;
        const fullImagesRevision = photoImageRevision(nextAlbum);
        const count = Number(nextAlbum.imageCount ?? fullImages.length);
        if (count !== fullImages.length) throw new Error("套图完整目录响应无效");
        if (!samePhotoArchive(currentAlbum, nextAlbum) || count !== total) {
          const firstPage = fullImages.slice(0, photoReaderInitialLimit());
          replacePhotoReaderArchive(owner, { ...nextAlbum, images: firstPage, fullImages, fullImagesRevision, imageOffset: 0,
            imageLimit: firstPage.length, imagesTruncated: firstPage.length < count }, data.cache, { reopenPhotoPager: true });
          return [];
        }
        state.gallery.album.fullImages = fullImages;
        state.gallery.album.fullImagesRevision = fullImagesRevision;
        return fullImages;
      } catch (error) {
        if (photoFullRequest !== request || !readerRequestCurrent(owner, album.id)) return [];
        throw error;
      } finally {
        if (photoFullRequest === request) photoFullRequest = null;
      }
    })();
    return request.promise;
  }

  async function openMangaComic(comicId, options = {}) {
    const owner = beginReaderRequest("manga", comicId);
    setReaderRequestStatus(owner, owner, "正在读取漫画目录");
    try {
      const data = await api(`/api/manga/${encodeURIComponent(comicId)}`, { signal: owner.controller.signal });
      if (!readerRequestCurrent(owner)) return;
      clearReaderState();
      state.gallery.comic = data.comic;
      state.gallery.cache = data.cache || state.gallery.cache;
      const firstChapter = data.comic?.chapters?.[0]?.index;
      const chapterIndex = options.chapterIndex || firstChapter;
      if (chapterIndex !== undefined && chapterIndex !== null && String(chapterIndex) !== "") {
        await openMangaChapter(chapterIndex, { keepComic: true, skipRoute: options.skipRoute, replaceRoute: options.replaceRoute, readerOwner: owner });
      } else {
        clearReaderRequestStatus(owner, owner);
        renderGalleryView();
        syncRouteAfterNavigation(options);
      }
      if (readerRequestCurrent(owner)) window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      if (readerRequestCurrent(owner)) setReaderRequestStatus(owner, owner, error.message || "漫画读取失败");
    }
  }

  async function openMangaChapter(chapterIndex, options = {}) {
    const comic = state.gallery.comic;
    if (!comic) return;
    const owner = options.readerOwner || beginReaderRequest("manga", comic.id);
    if (!readerRequestCurrent(owner)) return;
    const request = {};
    setReaderRequestStatus(owner, request, "正在读取章节");
    try {
      const data = await api(`/api/manga/${encodeURIComponent(comic.id)}/chapters/${encodeURIComponent(String(chapterIndex))}`, { signal: owner.controller.signal });
      if (!readerRequestCurrent(owner) || state.gallery.comic?.id !== comic.id) return;
      if (!options.keepComic) state.gallery.comic = { ...comic, ...(data.comic || {}) };
      state.gallery.chapter = data.chapter;
      state.gallery.cache = data.cache || state.gallery.cache;
      clearReaderRequestStatus(owner, request);
      renderGalleryStats();
      renderGalleryView();
      syncRouteAfterNavigation(options);
    } catch (error) {
      if (readerRequestCurrent(owner) && state.gallery.comic?.id === comic.id) setReaderRequestStatus(owner, request, error.message || "章节读取失败");
    }
  }

  function openGalleryMedia(mediaId, options = {}) {
    const owner = beginReaderRequest("media", mediaId);
    return openReaderTarget(owner, "媒体", async signal => {
      const data = await readGallery(`/api/gallery-media/${encodeURIComponent(mediaId)}`, { signal });
      if (!mediaId || data?.item?.id !== mediaId) throw new Error("媒体详情响应无效，请重试");
      return data.item;
    }, item => {
      if (["movie", "tv", "anime"].includes(item.mediaKind)) {
        const params = new URLSearchParams({ mediaId: String(mediaId) });
        params.set("returnTo", galleryListReturnPath());
        window.location.href = `/player.html?${params.toString()}`;
        return;
      }
      clearReaderState();
      state.gallery.media = item;
      renderGalleryView();
      syncRouteAfterNavigation(options);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  return {
    applyRouteState,
    enter,
    imageLibraryListKey,
    imageLibraryListNeedsLoad,
    isImageLibraryListLoading,
    isPhotoSetOpening,
    getSummaryReadFailure,
    retrySummaryRead,
    loadImageLibrary,
    loadImageLibraryItems,
    loadPhotoReaderImages,
    fullPhotoReaderImages,
    refreshPhotoReaderArchive,
    openGalleryMedia,
    openMangaChapter,
    openMangaComic,
    openPhotoSet,
    syncReaderOpenRecovery,
    photoReaderNeighbors,
    openAdjacentPhotoSet,
    closePhotoSet,
    openRouteTarget,
    resetReader,
    setStatus,
    setListRefreshHandler,
    syncRoute
  };
}
