import { classificationQuery, parseClassificationQuery } from "../modules/fanhao/browse-traits.js?v=20261112-classification-01";

export const URL_VIEW_NAMES = new Set(["people", "codes", "studios", "vr", "favorites", "history", "rankings", "gallery", "manga", "novels", "shortVideos", "music"]);
export const GALLERY_MODE_NAMES = new Set(["photo", "manga", "western", "media", "movie", "tv"]);
export const PEOPLE_SCOPE_NAMES = new Set(["main", "western"]);
export const DEFAULT_GALLERY_PHOTO_CATEGORY = "all";

const PHOTO_CATEGORY_IDS = new Map([
  ["sites", "catalog:sites"],
  ["xiuren", "catalog:xiuren"],
  ["yituyu", "catalog:yituyu"],
  ["mslass", "catalog:mslass"],
  ["korean-entertainment", "catalog:korean-entertainment"],
  ["japan", "catalog:japan"],
  ["korea", "catalog:korea"],
  ["ys-web", "catalog:ys-web"],
  ["maxi-247", "catalog:maxi-247"],
  ["make-model", "catalog:make-model"],
  ["korean-other", "catalog:korean-other"],
  ["street", "catalog:street"],
  ["mojing", "catalog:mojing"],
  ["fetish", "catalog:fetish"],
  ["bobosocks", "catalog:bobosocks"],
  ["bololi", "publisher:bololi"],
  ["girlt", "catalog:girlt"],
  ["qingdouke", "catalog:qingdouke"],
  ["ugirls", "catalog:ugirls"],
  ["ligui", "catalog:ligui"],
  ["iess", "catalog:iess"],
  ["beautyleg", "catalog:beautyleg"],
  ["rosi-arts", "catalog:rosi-arts"],
  ["ssa", "catalog:ssa"],
  ["toutiao", "catalog:toutiao"],
  ["emergency-project", "catalog:emergency-project"],
  ["zhimeng", "catalog:zhimeng"],
  ["partycat", "catalog:partycat"],
  ["tuigirl", "catalog:tuigirl"],
  ["slady", "catalog:slady"],
  ["senluo", "catalog:senluo"],
  ["fzhly", "catalog:fzhly"],
  ["mtcos", "catalog:mtcos"],
  ["qinglan", "catalog:qinglan"],
  ["tuwan", "catalog:tuwan"],
  ["snzx", "catalog:snzx"],
  ["yaojing", "catalog:yaojing"],
  ["galli", "catalog:galli"],
  ["kitty-wawa", "catalog:kitty-wawa"],
  ["lady-antebellum", "catalog:lady-antebellum"],
  ["loli-series", "catalog:loli-series"],
  ["niche", "catalog:niche"],
  ["leeheeexpress", "catalog:leeheeexpress"],
  ["likes", "catalog:likes"],
  ["miscellaneous", "catalog:miscellaneous"],
  ["portraits", "catalog:portraits"],
  ["cos", "[COS]"]
]);
const PHOTO_CATEGORY_SLUGS = new Map([...PHOTO_CATEGORY_IDS].map(([slug, id]) => [id, slug]));
const LEGACY_PHOTO_BROWSE_CATEGORIES = new Map([
  ["名站套图", "catalog:sites"],
  ["[XIUREN] 秀人网", "catalog:xiuren"],
  ["[YITUYU艺图语]", "catalog:yituyu"],
  ["[MSLASS梦丝女神]", "catalog:mslass"],
  ["恋足恋物", "catalog:fetish"],
  ["丝袜恋足", "catalog:fetish"],
  ["萝莉系列", "catalog:loli-series"],
  ["小众系列", "catalog:niche"],
  ["[BoBoSocks袜啵啵]", "catalog:bobosocks"],
  ["[BoLoli]波萝社", "publisher:bololi"],
  ["[Girlt] 果团网", "catalog:girlt"],
  ["[QingDouKe] 青豆客", "catalog:qingdouke"],
  ["[Ugirls] 尤果网", "catalog:ugirls"],
  ["[Ligui丽柜]", "catalog:ligui"],
  ["[IESS异思趣向]", "catalog:iess"],
  ["[Beautyleg]", "catalog:beautyleg"],
  ["[ROSI艺学妹]", "catalog:rosi-arts"],
  ["[SSA] 丝社", "catalog:ssa"],
  ["[TouTiao] 头条女神", "catalog:toutiao"],
  ["[紧急企划]", "catalog:emergency-project"],
  ["织梦映像", "catalog:zhimeng"],
  ["[Partycat]", "catalog:partycat"],
  ["[TuiGirl] 推女郎", "catalog:tuigirl"],
  ["[SLADY]猎女神", "catalog:slady"],
  ["[LeeheeExpress]", "catalog:leeheeexpress"],
  ["我喜欢的", "catalog:likes"],
  ["[零散]", "catalog:miscellaneous"],
  ["[]", "catalog:portraits"],
  ["韩国演艺圈", "catalog:korean-entertainment"],
  ["日本写真集", "catalog:japan"],
  ["韩国写真集", "catalog:korea"],
  ["YS Web", "catalog:ys-web"],
  ["Maxi-247 - 301 Rei", "catalog:maxi-247"],
  ["[Make model]", "catalog:make-model"],
  ["韩国", "catalog:korean-other"],
  ["精选街拍", "catalog:street"],
  ["魔镜街拍", "catalog:mojing"]
]);

const GALLERY_MODE_PATHS = {
  photo: "/photo",
  manga: "/photo/manga",
  western: "/western",
  media: "/media",
  movie: "/movies",
  tv: "/tv"
};

const PATH_GALLERY_MODES = new Map([
  ["/gallery", "photo"],
  ["/photo", "photo"],
  ["/photos", "photo"],
  ["/photo-sets", "photo"],
  ["/manga", "manga"],
  ["/western", "western"],
  ["/media", "media"],
  ["/video", "media"],
  ["/videos", "media"],
  ["/movie", "movie"],
  ["/movies", "movie"],
  ["/tv", "tv"]
]);

const VIEW_PATHS = {
  codes: "/fanhao/codes",
  studios: "/fanhao/studios",
  vr: "/fanhao/vr",
  favorites: "/fanhao/favorites",
  history: "/fanhao/history",
  rankings: "/fanhao/rankings",
  manga: "/manga",
  novels: "/novels",
  shortVideos: "/short-videos",
  music: "/music"
};

const PATH_VIEWS = new Map(Object.entries(VIEW_PATHS).map(([view, pathname]) => [pathname, view]));
const LEGACY_PATH_VIEWS = new Map([
  ["/codes", "codes"],
  ["/studios", "studios"],
  ["/vr", "vr"],
  ["/favorites", "favorites"],
  ["/history", "history"],
  ["/rankings", "rankings"]
]);

const FANHAO_SEARCH_SORTS = new Set([
  "releaseDesc", "updated", "title", "ranking", "releaseAsc", "ratingDesc",
  "ratingCountDesc", "popularityDesc", "progress", "sizeDesc", "durationDesc", "videos"
]);
const FANHAO_CLASSIFICATION_SORTS = new Set(["ratingAsc", "sizeAsc", "durationAsc", "codeAsc", "codeDesc"]);
export const DEFAULT_FANHAO_WORK_SORT = "popularityDesc";

export function normalizeFanhaoSearchSort(value, classification = false) {
  return FANHAO_SEARCH_SORTS.has(value) || (classification && FANHAO_CLASSIFICATION_SORTS.has(value)) ? value : DEFAULT_FANHAO_WORK_SORT;
}

function readFlagParam(params, key) {
  const value = params.get(key);
  return value === "1" ? true : value === "0" ? false : undefined;
}

export function routeFromUrl(url = window.location.href) {
  const parsed = new URL(url, window.location.href);
  const params = parsed.searchParams;
  const rawView = params.get("view");
  const routePath = normalizeRoutePath(parsed.pathname);
  const textQuery = params.get("q") || params.get("search") || "";
  const query = (routePath === "/fanhao" && classificationQuery(params.get("classification"), textQuery)) || textQuery;
  const peopleRoute = peopleRouteFromPath(routePath, params);
  if (peopleRoute) return peopleRoute;
  const mangaRoute = mangaRouteFromPath(routePath, params);
  if (mangaRoute) return mangaRoute;
  const galleryRoute = galleryRouteFromPath(routePath, params);
  if (galleryRoute) return galleryRoute;
  const novelRoute = novelRouteFromPath(routePath, params);
  if (novelRoute) return novelRoute;
  const shortVideoRoute = shortVideoRouteFromPath(routePath, params);
  if (shortVideoRoute) return shortVideoRoute;
  const musicRoute = musicRouteFromPath(routePath, params);
  if (musicRoute) return musicRoute;
  const pathView = PATH_VIEWS.get(routePath) || LEGACY_PATH_VIEWS.get(routePath);
  if (pathView) {
    return {
      view: pathView,
      galleryMode: "",
      novelBookId: "",
      novelChapterIndex: "",
      novelQuery: "",
      novelCategory: "all",
      novelSort: "updated",
      shortVideoId: "",
      shortVideoAuthorPage: "",
      shortVideoMode: "feed",
      shortVideoQuery: "",
      shortVideoAuthor: "all",
      shortVideoMedia: "all",
      shortVideoQuality: "all",
      shortVideoDeleted: "all",
      shortVideoSource: "liked",
      shortVideoSort: "published",
      musicTrackId: "",
      musicArtistId: "",
      musicAlbumId: "",
      musicGenre: "",
      musicLanguage: "",
      musicMode: "library",
      musicPlaylistId: "",
      musicSmartId: "",
      musicQuery: "",
      musicSort: "album",
      musicArtistSort: "count",
      musicAlbumSort: "updated",
      musicFavorite: false,
      codePrefix: pathView === "codes" ? params.get("prefix") || "" : "",
      codePrefixFamily: pathView === "codes" && params.get("family") === "1",
      ...(pathView === "favorites" ? favoritesFromParams(params) : {}),
      ...(pathView === "history" ? historyFromParams(params) : {}),
      personId: "",
      q: "",
      workId: "",
      videoId: ""
    };
  }
  return {
    view: query ? "search" : URL_VIEW_NAMES.has(rawView) ? rawView : "people",
    galleryMode: GALLERY_MODE_NAMES.has(params.get("mode")) ? params.get("mode") : "",
    peopleScope: PEOPLE_SCOPE_NAMES.has(params.get("scope")) ? params.get("scope") : "main",
    codePrefix: rawView === "codes" ? params.get("prefix") || "" : "",
    codePrefixFamily: rawView === "codes" && params.get("family") === "1",
    ...(rawView === "favorites" && !query ? favoritesFromParams(params) : {}),
    ...(rawView === "history" && !query ? historyFromParams(params) : {}),
    ...(params.has("workQuery") ? { personWorkQuery: params.get("workQuery") } : {}),
    personId: params.get("personId") || params.get("person") || "",
    q: query,
    ...(query ? {
      searchFilters: params.get("filter") || "",
      searchSort: params.get("sort") || "",
      searchShowMissing: readFlagParam(params, "missing"),
      searchShowCompilations: readFlagParam(params, "compilations")
    } : {}),
    workId: params.get("workId") || params.get("work") || "",
    videoId: params.get("videoId") || params.get("video") || ""
  };
}

function favoritesFromParams(params) {
  return { favoriteFolderId: params.get("folder"), favoriteQuery: params.get("q") };
}

function historyFromParams(params) {
  return { historyRange: params.get("days"), historyWatch: params.get("watch"), historyQuery: params.get("q") };
}

export function normalizeRoute(route = {}) {
  const explicitView = URL_VIEW_NAMES.has(route.view) ? route.view : "";
  const searchQuery = String(route.q || "").trim();
  const view = explicitView || (searchQuery ? "search" : "people");
  const galleryMode = view === "gallery" && GALLERY_MODE_NAMES.has(route.galleryMode) ? route.galleryMode : "";
  const galleryQuery = view === "gallery" ? String(route.galleryQuery || "").trim() : "";
  const galleryBrowse = view === "gallery" && !galleryQuery;
  const galleryPerson = galleryBrowse ? String(route.galleryPerson || "all").trim() || "all" : "all";
  const episodicGallery = galleryBrowse && ["tv", "media"].includes(galleryMode);
  const gallerySeriesKey = episodicGallery ? String(route.gallerySeriesKey || "").trim() : "";
  const galleryEpisodeQuery = episodicGallery && (gallerySeriesKey || galleryPerson !== "all")
    ? String(route.galleryEpisodeQuery || "").trim().slice(0, 120).toWellFormed() : "";
  const galleryPhotoView = galleryBrowse && galleryMode === "photo" ? normalizeGalleryPhotoView(route.galleryPhotoView) : "albums";
  const galleryPhotoCollection = galleryBrowse && galleryPhotoView !== "people" ? String(route.galleryPhotoCollection || "").trim() : "";
  const peopleScope = view === "people" && PEOPLE_SCOPE_NAMES.has(route.peopleScope) ? route.peopleScope : "main";
  const codePrefix = view === "codes" ? String(route.codePrefix || "").trim().toUpperCase() : "";
  return {
    view,
    galleryMode,
    peopleScope,
    codePrefix,
    codePrefixFamily: Boolean(codePrefix && route.codePrefixFamily),
    ...(view === "favorites" ? {
      favoriteFolderId: String(route.favoriteFolderId || "all").trim().slice(0, 128).toWellFormed() || "all",
      favoriteQuery: String(route.favoriteQuery || "").trim().slice(0, 120).toWellFormed()
    } : {}),
    ...(view === "history" ? {
      historyRange: ["7", "all"].includes(route.historyRange) ? route.historyRange : "30",
      historyWatch: ["unfinished", "finished"].includes(route.historyWatch) ? route.historyWatch : "all",
      historyQuery: String(route.historyQuery || "").trim().slice(0, 120).toWellFormed()
    } : {}),
    galleryPhotoView,
    galleryPhotoCollection,
    galleryAlbumId: view === "gallery" ? String(route.galleryAlbumId || "").trim() : "",
    galleryComicId: view === "gallery" ? String(route.galleryComicId || "").trim() : "",
    galleryChapterIndex: view === "gallery" ? String(route.galleryChapterIndex || "").trim() : "",
    galleryMediaId: view === "gallery" ? String(route.galleryMediaId || "").trim() : "",
    galleryQuery,
    galleryMediaKind: galleryBrowse && galleryMode === "media" ? normalizeGalleryMediaKind(route.galleryMediaKind) : "all",
    galleryCategory: galleryBrowse ? normalizeGalleryCategory(route) : "all",
    gallerySubCategory: galleryBrowse ? String(route.gallerySubCategory || "all").trim() || "all" : "all",
    galleryPerson,
    gallerySeriesKey,
    ...(galleryEpisodeQuery ? { galleryEpisodeQuery } : {}),
    galleryPhotoDate: galleryBrowse ? String(route.galleryPhotoDate || "all").trim() || "all" : "all",
    galleryPhotoSite: galleryBrowse && galleryMode === "photo" ? String(route.galleryPhotoSite || "").trim() : "",
    gallerySort: galleryBrowse ? normalizeGallerySort(route.gallerySort, galleryPhotoView, galleryMode === "photo" && galleryPhotoCollection ? "issue" : "updated") : "updated",
    gallerySortDirection: galleryBrowse && galleryMode === "photo" ? normalizeGallerySortDirection(route.gallerySortDirection) : "",
    ...(view === "manga" && route.mangaUser === true ? { mangaUser: true } : {}),
    mangaComicId: view === "manga" && route.mangaUser !== true ? String(route.mangaComicId || "").trim() : "",
    mangaChapterIndex: view === "manga" && route.mangaUser !== true ? String(route.mangaChapterIndex || "").trim() : "",
    mangaQuery: view === "manga" ? String(route.mangaQuery || route.q || "").trim() : "",
    mangaSort: view === "manga" && ["updated", "title", "chapters"].includes(route.mangaSort) ? route.mangaSort : "updated",
    ...(view === "manga" && route.mangaFavorites === true ? { mangaFavorites: true } : {}),
    ...(view === "manga" && ["started", "unread"].includes(route.mangaReading) ? { mangaReading: route.mangaReading } : {}),
    novelBookId: view === "novels" ? String(route.novelBookId || "").trim() : "",
    novelChapterIndex: view === "novels" ? String(route.novelChapterIndex || "").trim() : "",
    ...(view === "novels" && route.novelChapterIndex && /^[1-9]\d{0,9}$/.test(route.novelParagraph)
      ? { novelParagraph: Number(route.novelParagraph) } : {}),
    ...(view === "novels" && route.novelBookId && !route.novelChapterIndex && route.novelGuide ? { novelGuide: true } : {}),
    novelQuery: view === "novels" ? String(route.novelQuery || route.q || "").trim() : "",
    novelCategory: view === "novels" ? String(route.novelCategory || "all").trim() || "all" : "all",
    ...(view === "novels" && !["mine", "rankings", "manage"].includes(route.novelMode)
      && ["unread", "reading", "finished", "review"].includes(route.novelReadingStatus) ? { novelReadingStatus: route.novelReadingStatus } : {}),
    novelSort: view === "novels" ? normalizeNovelSort(route.novelSort) : "updated",
    novelMode: view === "novels" && ["mine", "author", "rankings", "manage"].includes(route.novelMode) ? route.novelMode : "books",
    novelAuthor: view === "novels" ? String(route.novelAuthor || "").trim() : "",
    novelPage: view === "novels" ? normalizeNovelPage(route.novelPage) : 0,
    shortVideoId: view === "shortVideos" ? String(route.shortVideoId || "").trim() : "",
    shortVideoAuthorPage: view === "shortVideos" ? String(route.shortVideoAuthorPage || "").trim() : "",
    shortVideoMode: view === "shortVideos" && route.shortVideoMode === "likes" ? "likes" : "feed",
    shortVideoQuery: view === "shortVideos" ? String(route.shortVideoQuery || route.q || "").trim() : "",
    shortVideoTopic: view === "shortVideos" ? normalizeShortVideoTopic(route.shortVideoTopic || route.topic || route.tag) : "",
    shortVideoSound: view === "shortVideos" ? normalizeShortVideoSound(route.shortVideoSound || route.sound || route.music) : "",
    shortVideoAuthor: view === "shortVideos" ? String(route.shortVideoAuthor || "all").trim() || "all" : "all",
    shortVideoMedia: view === "shortVideos" ? normalizeShortVideoMedia(route.shortVideoMedia || route.media) : "all",
    shortVideoQuality: view === "shortVideos" ? normalizeShortVideoQuality(route.shortVideoQuality || route.quality || route.resolution) : "all",
    shortVideoDeleted: view === "shortVideos" ? normalizeShortVideoDeleted(route.shortVideoDeleted || route.deleted) : "all",
    shortVideoSource: view === "shortVideos" ? normalizeShortVideoSource(route.shortVideoSource || route.source) : "liked",
    shortVideoSort: view === "shortVideos" ? normalizeShortVideoSort(route.shortVideoSort) : "published",
    musicTrackId: view === "music" ? String(route.musicTrackId || "").trim() : "",
    musicArtistId: view === "music" ? String(route.musicArtistId || "").trim() : "",
    musicAlbumId: view === "music" ? String(route.musicAlbumId || "").trim() : "",
    musicGenre: view === "music" ? String(route.musicGenre || route.genre || "").trim() : "",
    musicLanguage: view === "music" ? String(route.musicLanguage || route.language || "").trim() : "",
    musicMode: view === "music" ? normalizeMusicMode(route.musicMode) : "library",
    musicPlaylistId: view === "music" ? String(route.musicPlaylistId || "").trim() : "",
    musicSmartId: view === "music" ? String(route.musicSmartId || "").trim() : "",
    musicQuery: view === "music" ? String(route.musicQuery || route.q || "").trim() : "",
    musicSort: view === "music" ? normalizeMusicSort(route.musicSort) : "album",
    musicArtistSort: view === "music" ? normalizeMusicArtistSort(route.musicArtistSort || route.artistSort) : "count",
    musicAlbumSort: view === "music" ? normalizeMusicAlbumSort(route.musicAlbumSort || route.albumSort) : "updated",
    musicFavorite: view === "music" ? Boolean(route.musicFavorite) : false,
    personId: view === "people" ? route.personId || "" : "",
    ...(view === "people" && route.personId ? {
      personWorkQuery: String(route.personWorkQuery || "").trim().slice(0, 120).toWellFormed()
    } : {}),
    q: view === "search" ? searchQuery : "",
    ...(view === "search" ? {
      searchFilters: String(route.searchFilters || "").trim(),
      searchSort: normalizeFanhaoSearchSort(route.searchSort, Boolean(parseClassificationQuery(searchQuery))),
      searchShowMissing: typeof route.searchShowMissing === "boolean" ? route.searchShowMissing : undefined,
      searchShowCompilations: typeof route.searchShowCompilations === "boolean" ? route.searchShowCompilations : undefined
    } : {}),
    workId: route.workId || "",
    videoId: route.videoId || ""
  };
}

export function routeUrl(route, options = {}) {
  const next = normalizeRoute(route);
  const params = new URLSearchParams();
  const initialParams = options.initialParams || new URLSearchParams(window.location.search);
  for (const key of ["client", "returnTo"]) {
    const value = initialParams.get(key);
    if (value) params.set(key, value);
  }
  const pathname = routePath(next);
  if (next.view && !VIEW_PATHS[next.view] && !["people", "search", "gallery", "manga", "novels", "shortVideos", "music"].includes(next.view)) {
    params.set("view", next.view);
  }
  if (next.personId) params.set("personId", next.personId);
  if (next.personWorkQuery) params.set("workQuery", next.personWorkQuery);
  if (next.codePrefix) {
    params.set("prefix", next.codePrefix);
    if (next.codePrefixFamily) params.set("family", "1");
  }
  if (next.view === "history") {
    if (next.historyRange !== "30") params.set("days", next.historyRange);
    if (next.historyWatch !== "all") params.set("watch", next.historyWatch);
    if (next.historyQuery) params.set("q", next.historyQuery);
  }
  if (next.view === "favorites") {
    if (next.favoriteFolderId !== "all") params.set("folder", next.favoriteFolderId);
    if (next.favoriteQuery) params.set("q", next.favoriteQuery);
  }
  if (next.view === "gallery") {
    if (next.galleryQuery) params.set("q", next.galleryQuery);
    if (next.galleryMode === "media" && next.galleryMediaKind !== "all") params.set("kind", next.galleryMediaKind);
    const photo = next.galleryMode === "photo";
    if (next.galleryCategory !== "all" && !pathname.startsWith("/photo/categories/")) {
      if (photo) writePhotoFilter(params, "category", next.galleryCategory);
      else params.set("category", next.galleryCategory);
    }
    if (next.gallerySubCategory !== "all") {
      if (photo) writePhotoFilter(params, "subCategory", next.gallerySubCategory);
      else params.set("subCategory", next.gallerySubCategory);
    }
    if (next.galleryPerson && next.galleryPerson !== "all") {
      if (photo) writePhotoFilter(params, "person", next.galleryPerson);
      else params.set(["tv", "media"].includes(next.galleryMode) ? "series" : "person", next.galleryPerson);
    }
    if (next.gallerySeriesKey) params.set("seriesKey", next.gallerySeriesKey);
    if (next.galleryEpisodeQuery) params.set("episode", next.galleryEpisodeQuery);
    if (photo && next.galleryPhotoDate !== "all") params.set("date", next.galleryPhotoDate);
    if (next.galleryPhotoSite) params.set("site", next.galleryPhotoSite);
    const defaultGallerySort = photo && next.galleryPhotoCollection ? "issue" : photo && (next.galleryPhotoView === "people"
      || (next.galleryPhotoView === "collections" && !next.galleryPhotoCollection && !next.galleryQuery))
      ? "count"
      : "updated";
    if (next.gallerySort && next.gallerySort !== defaultGallerySort) params.set("sort", next.gallerySort);
    if (photo && next.gallerySortDirection) params.set("dir", next.gallerySortDirection);
  } else if (next.view === "manga" && !next.mangaUser) {
    if (next.mangaQuery) params.set("q", next.mangaQuery);
    if (next.mangaSort && next.mangaSort !== "updated") params.set("sort", next.mangaSort);
    if (next.mangaFavorites) params.set("favorites", "1");
    if (next.mangaReading) params.set("reading", next.mangaReading);
  } else if (next.view === "novels") {
    if (next.novelGuide) params.set("guide", "1");
    if (next.novelParagraph) params.set("paragraph", String(next.novelParagraph));
    if (next.novelQuery) params.set("q", next.novelQuery);
    if (next.novelCategory && next.novelCategory !== "all") params.set("category", next.novelCategory);
    if (next.novelReadingStatus) params.set("readingStatus", next.novelReadingStatus);
    const defaultNovelSort = next.novelMode === "mine" ? "progress" : next.novelMode === "rankings" ? "chars" : next.novelMode === "author" ? "title" : "updated";
    if (next.novelSort && next.novelSort !== defaultNovelSort) params.set("sort", next.novelSort);
    if (next.novelPage > 0) params.set("page", String(next.novelPage + 1));
    if (next.novelAuthor && next.novelMode !== "author") params.set("author", next.novelAuthor);
  } else if (next.view === "shortVideos") {
    if (next.shortVideoMode !== "likes") {
      if (next.shortVideoQuery) params.set("q", next.shortVideoQuery);
      if (next.shortVideoTopic) params.set("topic", next.shortVideoTopic);
      if (next.shortVideoSound) params.set("sound", next.shortVideoSound);
      if (next.shortVideoId && next.shortVideoAuthor && next.shortVideoAuthor !== "all") {
        params.set("author", next.shortVideoAuthor);
      } else if (!next.shortVideoAuthorPage && next.shortVideoAuthor && next.shortVideoAuthor !== "all") {
        params.set("author", next.shortVideoAuthor);
      }
      if (next.shortVideoMedia && next.shortVideoMedia !== "all") params.set("media", next.shortVideoMedia);
      if (next.shortVideoQuality && next.shortVideoQuality !== "all") params.set("quality", next.shortVideoQuality);
      if (next.shortVideoDeleted === "deleted") params.set("deleted", "1");
      const defaultSource = next.shortVideoAuthorPage && !next.shortVideoId ? "all" : "liked";
      if (next.shortVideoSource && next.shortVideoSource !== defaultSource) params.set("source", next.shortVideoSource);
      if (next.shortVideoSort && next.shortVideoSort !== "published") params.set("sort", next.shortVideoSort);
    }
  } else if (next.view === "music") {
    if (next.musicMode === "artists") {
      if (next.musicQuery) params.set("q", next.musicQuery);
      if (next.musicLanguage) params.set("language", next.musicLanguage);
      if (next.musicArtistSort === "name") params.set("sort", "name");
    } else if (next.musicMode === "albums") {
      if (next.musicQuery) params.set("q", next.musicQuery);
      if (next.musicLanguage) params.set("language", next.musicLanguage);
      if (next.musicAlbumSort && next.musicAlbumSort !== "updated") params.set("sort", next.musicAlbumSort);
    } else {
      if (next.musicQuery) params.set("q", next.musicQuery);
      if (next.musicSort && next.musicSort !== "album") params.set("sort", next.musicSort);
      if (next.musicFavorite) params.set("favorite", "1");
    }
  } else if (next.q) {
    const classification = parseClassificationQuery(next.q);
    if (classification) {
      params.set("classification", classification.key);
      if (classification.query) params.set("q", classification.query);
    } else params.set("q", next.q);
    if (next.searchFilters) params.set("filter", next.searchFilters);
    if (next.searchSort && next.searchSort !== DEFAULT_FANHAO_WORK_SORT) params.set("sort", next.searchSort);
    if (next.searchShowMissing !== undefined) params.set("missing", next.searchShowMissing ? "1" : "0");
    if (next.searchShowCompilations !== undefined) params.set("compilations", next.searchShowCompilations ? "1" : "0");
  }
  if (next.workId) params.set("workId", next.workId);
  if (next.videoId) params.set("videoId", next.videoId);

  const query = params.toString();
  const hash = options.hash === undefined ? window.location.hash || "" : options.hash || "";
  return `${pathname}${query ? `?${query}` : ""}${hash}`;
}

function normalizeRoutePath(pathname) {
  const value = String(pathname || "/").replace(/\/+$/g, "");
  return value || "/";
}

function encodeRouteSegment(value) {
  return encodeURIComponent(String(value || ""));
}

function decodeRouteSegment(value) {
  try {
    return decodeURIComponent(String(value || ""));
  } catch {
    return String(value || "");
  }
}

export function normalizePhotoBrowseCategory(value) {
  const category = String(value || "").trim() || DEFAULT_GALLERY_PHOTO_CATEGORY;
  return LEGACY_PHOTO_BROWSE_CATEGORIES.get(category) || category;
}

function encodePhotoToken(value) {
  const bytes = new TextEncoder().encode(value);
  const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join("");
  return `raw-${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")}`;
}

function decodePhotoToken(token) {
  if (!/^raw-[A-Za-z0-9_-]+$/.test(token || "")) return "";
  try {
    const binary = atob(token.slice(4).replace(/-/g, "+").replace(/_/g, "/"));
    const value = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
    return encodePhotoToken(value) === token ? value : "";
  } catch {
    return "";
  }
}

function writePhotoFilter(params, key, value) {
  if (/^[A-Za-z0-9_.:-]+$/.test(value)) params.set(key, value);
  else params.set(`${key}Key`, encodePhotoToken(value));
}

function normalizeGalleryCategory(route = {}) {
  const category = String(route.galleryCategory || "").trim();
  if (category) return category;
  return route.galleryMode === "photo" ? DEFAULT_GALLERY_PHOTO_CATEGORY : "all";
}

function normalizeGalleryMediaKind(value) {
  const kind = String(value || "").trim().toLowerCase();
  if (["movie", "__fanhao_media_kind_movie__"].includes(kind)) return "movie";
  if (["tv", "__fanhao_media_kind_tv__"].includes(kind)) return "tv";
  if (["anime", "__fanhao_media_kind_anime__"].includes(kind)) return "anime";
  return "all";
}

function peopleRouteFromPath(routePath, params = new URLSearchParams()) {
  if (routePath !== "/western") return null;
  return {
    view: "people",
    galleryMode: "",
    peopleScope: "western",
    galleryPhotoView: "collections",
    galleryPhotoCollection: "",
    galleryAlbumId: "",
    galleryComicId: "",
    galleryChapterIndex: "",
    galleryMediaId: "",
    galleryQuery: "",
    galleryCategory: "all",
    gallerySubCategory: "all",
    galleryPerson: "all",
    gallerySort: "updated",
    novelBookId: "",
    novelChapterIndex: "",
    novelQuery: "",
    novelCategory: "all",
    novelSort: "updated",
    ...(params.has("workQuery") ? { personWorkQuery: params.get("workQuery") } : {}),
    personId: params.get("personId") || params.get("person") || "",
    q: params.get("q") || params.get("search") || "",
    workId: params.get("workId") || params.get("work") || "",
    videoId: params.get("videoId") || params.get("video") || ""
  };
}

function normalizeGalleryPhotoView(value) {
  return value === "albums" || value === "people" ? value : "collections";
}

function normalizeGallerySort(value, photoView, fallback = "updated") {
  const sort = String(value || fallback).trim();
  if (photoView === "people") return sort === "title" ? "title" : "count";
  return ["updated", "count", "rating", "year", "size", "title", "issue"].includes(sort) ? sort : fallback;
}

function normalizeGallerySortDirection(value) {
  return value === "asc" || value === "desc" ? value : "";
}

function normalizeNovelSort(value) {
  const sort = String(value || "updated").trim();
  return ["updated", "title", "size", "chars", "chapters", "progress", "books", "name"].includes(sort) ? sort : "updated";
}

function normalizeNovelPage(value) {
  const page = Number(value);
  return Number.isFinite(page) ? Math.max(0, Math.floor(page)) : 0;
}

function normalizeShortVideoSort(value) {
  const sort = String(value || "published").trim();
  return ["recommended", "liked", "watched", "published", "publishedAsc", "likes", "likesAsc", "comments", "duration"].includes(sort) ? sort : "published";
}

function normalizeShortVideoMedia(value) {
  const media = String(value || "all").trim().toLowerCase();
  return ["video", "gallery"].includes(media) ? media : "all";
}

function normalizeShortVideoQuality(value) {
  const quality = String(value || "all").trim().toLowerCase();
  return ["4k", "1440p", "1080p", "720p", "below720p", "unknown"].includes(quality) ? quality : "all";
}

function normalizeShortVideoDeleted(value) {
  const normalized = String(value || "all").trim().toLowerCase();
  return ["1", "true", "yes", "deleted"].includes(normalized) ? "deleted" : "all";
}

function normalizeShortVideoTopic(value) {
  return String(value || "").trim().replace(/^#+/, "").slice(0, 48);
}

function normalizeShortVideoSound(value) {
  const sound = String(value || "").trim();
  return /^[A-Za-z0-9_-]{1,1000}$/.test(sound) ? sound : "";
}

function normalizeShortVideoSource(value) {
  const source = String(value || "liked").trim().toLowerCase();
  return ["recommended", "liked", "following", "history", "posts", "authors", "all", "local"].includes(source) ? source : "liked";
}

function normalizeMusicSort(value) {
  const sort = String(value || "album").trim();
  return ["album", "title", "artist", "duration", "played", "favorite", "rating"].includes(sort) ? sort : "album";
}

function normalizeMusicMode(value) {
  const mode = String(value || "library").trim();
  return ["home", "library", "artists", "albums", "history", "playlist", "smart", "report"].includes(mode) ? mode : "library";
}

function normalizeMusicArtistSort(value) {
  return String(value || "count").trim() === "name" ? "name" : "count";
}

function normalizeMusicAlbumSort(value) {
  const sort = String(value || "updated").trim();
  return ["updated", "title", "year", "tracks"].includes(sort) ? sort : "updated";
}

function galleryRouteFromPath(routePath, params = new URLSearchParams()) {
  const segments = normalizeRoutePath(routePath).split("/").filter(Boolean);
  if (!segments.length) return null;

  let galleryMode = PATH_GALLERY_MODES.get(`/${segments[0]}`);
  let rest = segments.slice(1);
  if (segments[0] === "gallery" && rest.length) {
    const nestedMode = PATH_GALLERY_MODES.get(`/${rest[0]}`);
    if (nestedMode) {
      galleryMode = nestedMode;
      rest = rest.slice(1);
    }
  }
  if (galleryMode === "photo" && rest[0] === "manga") {
    galleryMode = "manga";
    rest = rest.slice(1);
  }
  if (!galleryMode) return null;
  const photo = galleryMode === "photo";
  const searchPage = rest.length === 1 && rest[0] === "search";
  const photoFilter = key => photo ? decodePhotoToken(params.get(`${key}Key`)) : "";
  const encodedCategory = photoFilter("category");
  const category = encodedCategory || params.get("category");
  const galleryQuery = params.get("q") || params.get("search") || "";
  const photoSearch = photo && Boolean(String(galleryQuery).trim());
  const galleryPhotoView = photo && (photoSearch && !params.has("photoView"))
    ? "albums" : normalizeGalleryPhotoView(photo ? params.get("photoView") : "");

  const route = {
    view: "gallery",
    galleryMode,
    galleryPhotoView,
    galleryPhotoCollection: params.get("collection") || "",
    galleryAlbumId: "",
    galleryComicId: "",
    galleryChapterIndex: "",
    galleryMediaId: "",
    galleryQuery,
    galleryMediaKind: galleryMode === "media" ? normalizeGalleryMediaKind(params.get("kind") || params.get("mediaKind") || params.get("category")) : "all",
    galleryCategory: category && !["__fanhao_media_kind_movie__", "__fanhao_media_kind_tv__", "__fanhao_media_kind_anime__"].includes(category) ? category : "all",
    gallerySubCategory: photoFilter("subCategory") || params.get("subCategory") || params.get("folder") || "all",
    galleryPerson: ["tv", "media"].includes(galleryMode) ? params.get("series") || params.get("person") || "all" : photoFilter("person") || params.get("person") || "all",
    gallerySeriesKey: ["tv", "media"].includes(galleryMode) ? params.get("seriesKey") || "" : "",
    galleryEpisodeQuery: params.get("episode") || "",
    galleryPhotoDate: galleryMode === "photo" ? params.get("date") || "all" : "all",
    galleryPhotoSite: photo ? params.get("site") || "" : "",
    gallerySort: normalizeGallerySort(params.get("sort")),
    gallerySortDirection: photo ? normalizeGallerySortDirection(params.get("dir")) : "",
    personId: "",
    q: "",
    workId: "",
    videoId: ""
  };

  if (photo) {
    const section = rest[0] || "";
    if (searchPage) {
      route.galleryPhotoView = photoSearch ? "albums" : "collections";
    } else if (section === "categories") {
      const slug = rest[1] || "";
      route.galleryPhotoView = "collections";
      route.galleryCategory = PHOTO_CATEGORY_IDS.get(slug) || normalizePhotoBrowseCategory(decodePhotoToken(slug));
    } else if (section === "collections") {
      route.galleryPhotoView = "collections";
    } else if (section === "albums" && !rest[1]) {
      route.galleryPhotoView = "albums";
    } else if (section === "people" && !rest[1]) {
      route.galleryPhotoView = "people";
    } else if (section === "collection") {
      route.galleryPhotoView = "collections";
      const collection = rest.slice(1).join("/");
      route.galleryPhotoCollection = decodePhotoToken(collection) || decodeRouteSegment(collection);
    } else if (["set", "sets", "album", "albums", "photo-set"].includes(section)) {
      route.galleryAlbumId = decodeRouteSegment(rest[1] || "");
    } else if (section) {
      route.galleryAlbumId = decodeRouteSegment(section);
    }
    if (section !== "categories" && !photoSearch && !encodedCategory && route.galleryPhotoView === "collections"
      && !route.galleryPhotoCollection && !route.galleryAlbumId) {
      route.galleryCategory = normalizePhotoBrowseCategory(route.galleryCategory);
    }
    if (route.galleryPhotoView === "people" && !photoSearch) {
      route.galleryPhotoCollection = "";
      route.gallerySort = normalizeGallerySort(params.get("sort"), "people");
    } else if (route.galleryPhotoCollection && !photoSearch) {
      route.gallerySort = normalizeGallerySort(params.get("sort"), route.galleryPhotoView, "issue");
    } else if (!params.get("sort") && route.galleryPhotoView === "collections" && !route.galleryPhotoCollection && !photoSearch) {
      route.gallerySort = "count";
    }
  } else if (!searchPage && galleryMode === "manga") {
    route.galleryComicId = decodeRouteSegment(rest[0] || "");
    route.galleryChapterIndex = decodeRouteSegment(rest[1] || "");
  } else if (!searchPage && ["western", "media", "movie", "tv"].includes(galleryMode)) {
    route.galleryMediaId = decodeRouteSegment(rest[0] || "");
  }

  return route;
}

function mangaRouteFromPath(routePath, params = new URLSearchParams()) {
  const segments = normalizeRoutePath(routePath).split("/").filter(Boolean);
  const direct = segments[0] === "manga";
  const legacy = ["photo", "gallery"].includes(segments[0]) && segments[1] === "manga";
  if (!direct && !legacy) return null;
  const rest = segments.slice(direct ? 1 : 2);
  const userPage = direct && rest.length === 1 && rest[0] === "user";
  const searchPage = rest.length === 1 && rest[0] === "search";
  const reader = rest[1] === "read";
  return {
    view: "manga",
    galleryMode: "",
    ...(userPage ? { mangaUser: true } : {}),
    mangaComicId: searchPage || userPage ? "" : decodeRouteSegment(rest[0] || ""),
    mangaChapterIndex: decodeRouteSegment(reader ? rest[2] || "" : legacy ? rest[1] || "" : ""),
    mangaQuery: params.get("q") || params.get("search") || "",
    mangaSort: ["updated", "title", "chapters"].includes(params.get("sort")) ? params.get("sort") : "updated",
    ...(params.get("favorites") === "1" ? { mangaFavorites: true } : {}),
    ...(["started", "unread"].includes(params.get("reading")) ? { mangaReading: params.get("reading") } : {}),
    personId: "",
    q: "",
    workId: "",
    videoId: ""
  };
}

function novelRouteFromPath(routePath, params = new URLSearchParams()) {
  const segments = normalizeRoutePath(routePath).split("/").filter(Boolean);
  if (!segments.length || !["novel", "novels"].includes(segments[0])) return null;
  const rest = segments.slice(1);
  const authorPage = rest[0] === "authors" ? decodeRouteSegment(rest[1] || "") : "";
  const legacyAuthor = params.get("author") || "";
  const retiredAuthorList = rest[0] === "authors" && !authorPage;
  const manage = rest[0] === "manage";
  const mine = ["mine", "my"].includes(rest[0]);
  const retiredSearchPage = rest[0] === "search";
  const rankings = ["rankings", "ranking", "rank"].includes(rest[0]);
  const readingStatus = params.get("readingStatus");
  const specialRoute = retiredAuthorList || retiredSearchPage || Boolean(authorPage) || manage || mine || rankings;
  const chapterSegment = specialRoute ? "" : rest[1] === "read" ? rest[2] || "" : rest[1] || "";
  return {
    view: "novels",
    galleryMode: "",
    galleryPhotoView: "collections",
    galleryPhotoCollection: "",
    galleryAlbumId: "",
    galleryComicId: "",
    galleryChapterIndex: "",
    galleryMediaId: "",
    galleryQuery: "",
    galleryCategory: "all",
    gallerySubCategory: "all",
    galleryPerson: "all",
    gallerySort: "updated",
    novelBookId: specialRoute ? "" : decodeRouteSegment(rest[0] || ""),
    novelChapterIndex: decodeRouteSegment(chapterSegment),
    ...(chapterSegment && /^[1-9]\d{0,9}$/.test(params.get("paragraph")) ? { novelParagraph: Number(params.get("paragraph")) } : {}),
    ...(!specialRoute && rest[0] && !chapterSegment && params.get("guide") === "1" ? { novelGuide: true } : {}),
    novelQuery: params.get("q") || params.get("search") || "",
    novelCategory: params.get("category") || "all",
    ...(!mine && !rankings && !manage && ["unread", "reading", "finished", "review"].includes(readingStatus) ? { novelReadingStatus: readingStatus } : {}),
    novelSort: normalizeNovelSort(params.get("sort") || (mine ? "progress" : rankings ? "chars" : authorPage || legacyAuthor ? "title" : "updated")),
    novelMode: manage ? "manage" : mine ? "mine" : rankings ? "rankings" : authorPage || legacyAuthor ? "author" : "books",
    novelAuthor: authorPage || legacyAuthor,
    novelPage: Math.max(0, Number(params.get("page") || 1) - 1),
    personId: "",
    q: "",
    workId: "",
    videoId: ""
  };
}

function shortVideoRouteFromPath(routePath, params = new URLSearchParams()) {
  const segments = normalizeRoutePath(routePath).split("/").filter(Boolean);
  if (!segments.length || !["short-videos", "short-video", "douyin"].includes(segments[0])) return null;
  const likesStatsPage = segments[1] === "stats" && segments[2] === "likes";
  const pathAuthorPage = segments[1] === "authors" ? decodeRouteSegment(segments[2] || "") : "";
  const requestedAuthor = params.get("author") || "all";
  const requestedSource = params.get("source") || params.get("origin") || "";
  const legacyAuthorPage = !segments[1] && requestedSource === "authors" && requestedAuthor !== "all" ? requestedAuthor : "";
  const authorPage = pathAuthorPage || legacyAuthorPage;
  return {
    view: "shortVideos",
    galleryMode: "",
    galleryPhotoView: "collections",
    galleryPhotoCollection: "",
    galleryAlbumId: "",
    galleryComicId: "",
    galleryChapterIndex: "",
    galleryMediaId: "",
    galleryQuery: "",
    galleryCategory: "all",
    gallerySubCategory: "all",
    galleryPerson: "all",
    gallerySort: "updated",
    novelBookId: "",
    novelChapterIndex: "",
    novelQuery: "",
    novelCategory: "all",
    novelSort: "updated",
    shortVideoId: pathAuthorPage || likesStatsPage ? "" : decodeRouteSegment(segments[1] || ""),
    shortVideoAuthorPage: authorPage,
    shortVideoMode: likesStatsPage ? "likes" : "feed",
    shortVideoQuery: params.get("q") || params.get("search") || "",
    shortVideoTopic: normalizeShortVideoTopic(params.get("topic") || params.get("tag")),
    shortVideoSound: normalizeShortVideoSound(params.get("sound") || params.get("music")),
    shortVideoAuthor: authorPage || requestedAuthor,
    shortVideoMedia: normalizeShortVideoMedia(params.get("media") || params.get("type")),
    shortVideoQuality: normalizeShortVideoQuality(params.get("quality") || params.get("resolution")),
    shortVideoDeleted: normalizeShortVideoDeleted(params.get("deleted")),
    shortVideoSource: authorPage
      ? normalizeShortVideoSource(requestedSource === "authors" ? "all" : requestedSource || "all")
      : normalizeShortVideoSource(requestedSource),
    shortVideoSort: normalizeShortVideoSort(params.get("sort")),
    personId: "",
    q: "",
    workId: "",
    videoId: ""
  };
}

function musicRouteFromPath(routePath, params = new URLSearchParams()) {
  const segments = normalizeRoutePath(routePath).split("/").filter(Boolean);
  if (!segments.length || !["music", "musics", "songs"].includes(segments[0])) return null;
  const section = segments[1] || "";
  return {
    view: "music",
    galleryMode: "",
    galleryPhotoView: "collections",
    galleryPhotoCollection: "",
    galleryAlbumId: "",
    galleryComicId: "",
    galleryChapterIndex: "",
    galleryMediaId: "",
    galleryQuery: "",
    galleryCategory: "all",
    gallerySubCategory: "all",
    galleryPerson: "all",
    gallerySort: "updated",
    novelBookId: "",
    novelChapterIndex: "",
    novelQuery: "",
    novelCategory: "all",
    novelSort: "updated",
    shortVideoId: "",
    shortVideoAuthorPage: "",
    shortVideoMode: "feed",
    shortVideoQuery: "",
    shortVideoAuthor: "all",
    shortVideoSource: "liked",
    shortVideoSort: "published",
    shortVideoDeleted: "all",
    musicTrackId: section === "track" ? decodeRouteSegment(segments[2] || "") : "",
    musicArtistId: section === "artist" ? decodeRouteSegment(segments[2] || "") : "",
    musicAlbumId: section === "album" ? decodeRouteSegment(segments[2] || "") : "",
    musicGenre: section === "genre" ? decodeRouteSegment(segments[2] || "") : params.get("genre") || "",
    musicLanguage: section === "language" ? decodeRouteSegment(segments[2] || "") : params.get("language") || "",
    musicMode: section === "history" ? "history" : section === "report" ? "report" : section === "artists" ? "artists" : section === "albums" ? "albums" : section === "playlist" ? "playlist" : section === "smart" ? "smart" : section ? "library" : "home",
    musicPlaylistId: section === "playlist" ? decodeRouteSegment(segments[2] || "") : "",
    musicSmartId: section === "smart" ? decodeRouteSegment(segments[2] || "") : "",
    musicQuery: params.get("q") || params.get("search") || "",
    musicSort: ["artists", "albums"].includes(section) ? "album" : normalizeMusicSort(params.get("sort")),
    musicArtistSort: normalizeMusicArtistSort(params.get("artistSort") || params.get("sort")),
    musicAlbumSort: normalizeMusicAlbumSort(params.get("albumSort") || params.get("sort")),
    musicFavorite: ["1", "true", "yes"].includes(String(params.get("favorite") || "").toLowerCase()),
    personId: "",
    q: "",
    workId: "",
    videoId: ""
  };
}

function routePath(route) {
  if (route.view === "manga") {
    if (route.mangaUser) return "/manga/user";
    if (route.mangaComicId && route.mangaChapterIndex) {
      return `/manga/${encodeRouteSegment(route.mangaComicId)}/read/${encodeRouteSegment(route.mangaChapterIndex)}`;
    }
    if (route.mangaComicId) return `/manga/${encodeRouteSegment(route.mangaComicId)}`;
    return route.mangaQuery ? "/manga/search" : "/manga";
  }
  if (route.view === "gallery") {
    const mode = route.galleryMode || "photo";
    const base = GALLERY_MODE_PATHS[mode] || "/photo";
    if (mode === "photo") {
      if (route.galleryAlbumId) return `${base}/set/${encodeRouteSegment(route.galleryAlbumId)}`;
      if (route.galleryQuery) return `${base}/search`;
      if (route.galleryPhotoCollection) return `${base}/collection/${encodePhotoToken(route.galleryPhotoCollection)}`;
      if (route.galleryPhotoView === "people") return `${base}/people`;
      if (route.galleryPhotoView === "collections") {
        const category = normalizePhotoBrowseCategory(route.galleryCategory);
        if (category === DEFAULT_GALLERY_PHOTO_CATEGORY) return `${base}/collections`;
        return `${base}/categories/${PHOTO_CATEGORY_SLUGS.get(category) || encodePhotoToken(category)}`;
      }
      return `${base}/albums`;
    }
    if (mode === "manga" && route.galleryComicId) {
      const chapter = route.galleryChapterIndex ? `/${encodeRouteSegment(route.galleryChapterIndex)}` : "";
      return `${base}/${encodeRouteSegment(route.galleryComicId)}${chapter}`;
    }
    if (["western", "media", "movie", "tv"].includes(mode) && route.galleryMediaId) {
      return `${base}/${encodeRouteSegment(route.galleryMediaId)}`;
    }
    if (route.galleryQuery) return `${mode === "movie" ? "/movie" : mode === "manga" ? "/manga" : base}/search`;
    if (mode === "western") return "/gallery/western";
    return base;
  }
  if (route.view === "novels") {
    if (route.novelBookId && route.novelChapterIndex) {
      return `/novels/${encodeRouteSegment(route.novelBookId)}/${encodeRouteSegment(route.novelChapterIndex)}`;
    }
    if (route.novelBookId) return `/novels/${encodeRouteSegment(route.novelBookId)}`;
    if (route.novelMode === "author" && route.novelAuthor) return `/novels/authors/${encodeRouteSegment(route.novelAuthor)}`;
    if (route.novelMode === "mine") return "/novels/mine";
    if (route.novelMode === "rankings") return "/novels/rankings";
    if (route.novelMode === "manage") return "/novels/manage";
    return "/novels";
  }
  if (route.view === "shortVideos") {
    if (route.shortVideoMode === "likes") return "/short-videos/stats/likes";
    if (route.shortVideoId) return `/short-videos/${encodeRouteSegment(route.shortVideoId)}`;
    if (route.shortVideoAuthorPage) return `/short-videos/authors/${encodeRouteSegment(route.shortVideoAuthorPage)}`;
    return "/short-videos";
  }
  if (route.view === "music") {
    if (route.musicTrackId) return `/music/track/${encodeRouteSegment(route.musicTrackId)}`;
    if (route.musicMode === "history") return "/music/history";
    if (route.musicMode === "report") return "/music/report";
    if (route.musicMode === "artists") return "/music/artists";
    if (route.musicMode === "albums") return "/music/albums";
    if (route.musicMode === "playlist" && route.musicPlaylistId) return `/music/playlist/${encodeRouteSegment(route.musicPlaylistId)}`;
    if (route.musicMode === "smart" && route.musicSmartId) return `/music/smart/${encodeRouteSegment(route.musicSmartId)}`;
    if (route.musicGenre) return `/music/genre/${encodeRouteSegment(route.musicGenre)}`;
    if (route.musicAlbumId) return `/music/album/${encodeRouteSegment(route.musicAlbumId)}`;
    if (route.musicArtistId) return `/music/artist/${encodeRouteSegment(route.musicArtistId)}`;
    if (route.musicLanguage) return `/music/language/${encodeRouteSegment(route.musicLanguage)}`;
    if (route.musicMode === "library") return "/music/library";
    return "/music";
  }
  if (route.view === "people" && route.peopleScope === "western") return "/western";
  if (VIEW_PATHS[route.view]) return VIEW_PATHS[route.view];
  return "/fanhao";
}
