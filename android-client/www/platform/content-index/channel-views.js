import { fetchJson } from "../../js/api.js?v=assets-2c92feb6e13b";
import { enhanceAutoLoadMore } from "../../js/auto-load.js?v=assets-2c92feb6e13b";
import { cacheAgeText, captureCachedJsonFence, readCachedJson, writeCachedJson } from "../../js/cache.js?v=assets-2c92feb6e13b";
import { accountPayloadOwner, captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner } from "../../js/account-owner.js";
import { isChannelFavorite, toggleChannelFavorite } from "../../js/channel-favorites.js";
import { formatBytes, formatDate, formatNumber, formatTime } from "../../js/format.js";
import { absoluteUrl, loadPreviewImage } from "../../js/image.js";
import { createImagePageJump } from "../../js/image-page-jump.js";
import { photoCatalogCollections } from "./photo-catalog.js";
import { openMediaEpisodePicker } from "./media-episode-picker.js";

const CHANNELS = {
  photo: { label: "套图", path: "/photo", empty: "还没有索引到套图。", unit: "套" },
  manga: { label: "韩漫", path: "/photo/manga", empty: "还没有缓存漫画。", unit: "部" },
  western: { label: "欧美", path: "/western", empty: "还没有索引到欧美视频。", unit: "视频" },
  media: { label: "影视作品", path: "/media", empty: "还没有索引到影视作品。", unit: "部" },
  movie: { label: "电影", path: "/movies", empty: "还没有索引到电影。", unit: "影片" },
  tv: { label: "电视剧", path: "/tv", empty: "还没有索引到电视剧。", unit: "剧" },
  anime: { label: "动漫", path: "/media?kind=anime", empty: "还没有索引到动漫。", unit: "部" }
};
const EAGER_PHOTO_COVER_COUNT = 4;
const EAGER_PHOTO_DETAIL_IMAGE_COUNT = 4;
const PHOTO_VIEWER_INDEX_LIMIT = 10000;
const PHOTO_BROWSE_PAGE_SIZE = 48;
const PHOTO_DETAIL_IMAGE_CONCURRENCY = 4;
const EAGER_CHANNEL_COVER_COUNT = 14;
const LAZY_PHOTO_PREVIEW_ROOT_MARGIN = "180px 0px 420px 0px";
const LAZY_PHOTO_DETAIL_ROOT_MARGIN = "240px 0px 560px 0px";
const LAZY_CHANNEL_PREVIEW_ROOT_MARGIN = "900px 0px 1200px 0px";
const PLAY_OPEN_COOLDOWN_MS = 1400;
const NATIVE_EPISODE_DIRECTORY_WAIT_MS = 800;
let mediaPlaybackSessionSequence = 0;
const MANGA_READING_PROGRESS_STORAGE_KEY = "fanhao.android.mangaReadingProgress.v1";
const MANGA_READING_SCOPE_PREFIX = "fanhao.android.mangaReadingProgress.v2:";
const MANGA_RESUME_REQUEST_STORAGE_KEY = "fanhao.android.mangaResumeRequest.v1";
const MAX_MANGA_READING_PROGRESS = 60;
const MANGA_LIBRARY_RESUME_LIMIT = 4;
const MANGA_JOB_POLL_MS = 1200;
const MANGA_JOB_RETRY_MS = 4000;

export function mediaResumePosition(progress = {}, endMargin = 8) {
  const position = Number(progress?.position);
  const duration = Number(progress?.duration);
  return Number.isFinite(position) && Number.isFinite(duration)
    && position > 5 && duration > 0 && position < duration - endMargin ? position : 0;
}

export function mediaPlaybackLabel(item = {}) {
  const position = mediaResumePosition(item.progress);
  return position > 0 ? `继续播放 · ${formatTime(position)}` : "点击播放";
}

export function mediaPlaybackUrl(sourceUrl, value) {
  if (!value) return "";
  try {
    const source = new URL(sourceUrl);
    const url = new URL(absoluteUrl(sourceUrl, value));
    return ["http:", "https:"].includes(url.protocol) && url.origin === source.origin
      && !url.username && !url.password ? url.toString() : "";
  } catch {
    return "";
  }
}

function isMangaReadingScopeCurrent(scope) {
  return Boolean(scope?.owner && scope.owner !== "pending" && isAccountOwnerCurrent(scope));
}

function mangaReadingScopeKey(scope) {
  return MANGA_READING_SCOPE_PREFIX + JSON.stringify([scope.origin, scope.owner]);
}

function mangaReadingRecords(scope) {
  if (!isMangaReadingScopeCurrent(scope)) return {};
  try {
    const current = localStorage.getItem(mangaReadingScopeKey(scope));
    const records = JSON.parse(current ?? localStorage.getItem(MANGA_READING_PROGRESS_STORAGE_KEY) ?? "{}");
    if (!records || typeof records !== "object" || Array.isArray(records)) return {};
    if (current !== null) return records;
    // Keep old records readable until the next write, when only this scope is copied.
    return Object.fromEntries(Object.entries(records).filter(([, row]) => row?.source === scope.origin && row.owner === scope.owner));
  } catch {
    return {};
  }
}

function validMangaProgress(progress) {
  return Number.isSafeInteger(Number(progress?.chapterIndex)) && Number(progress.chapterIndex) > 0
    && Number.isSafeInteger(Number(progress.pageIndex)) && Number(progress.pageIndex) > 0;
}

function readMangaReadingProgress(mangaId, scope) {
  const progress = mangaReadingRecords(scope)[String(mangaId || "").trim()];
  return validMangaProgress(progress) ? progress : null;
}

function writeMangaReadingProgress(mangaId, progress, comicTitle, scope) {
  const id = String(mangaId || "").trim();
  if (!id || !validMangaProgress(progress) || !isMangaReadingScopeCurrent(scope)) return;
  try {
    const record = {
      chapterIndex: Number(progress.chapterIndex),
      chapterTitle: String(progress.chapterTitle || ""),
      chapterPosition: Math.max(1, Number(progress.chapterPosition || 1)),
      chapterTotal: Math.max(1, Number(progress.chapterTotal || 1)),
      pageIndex: Math.max(1, Number(progress.pageIndex || 1)),
      pageTotal: Math.max(1, Number(progress.pageTotal || 1)),
      comicTitle: String(comicTitle || ""),
      source: scope.origin,
      owner: scope.owner,
      updatedAt: new Date().toISOString()
    };
    const entries = Object.entries({ ...mangaReadingRecords(scope), [id]: record })
      .sort((a, b) => String(b[1]?.updatedAt || "").localeCompare(String(a[1]?.updatedAt || "")))
      .slice(0, MAX_MANGA_READING_PROGRESS);
    localStorage.setItem(mangaReadingScopeKey(scope), JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

function requestMangaResume(mangaId, chapterIndex, pageIndex, scope) {
  if (!isMangaReadingScopeCurrent(scope)) return;
  try {
    sessionStorage.setItem(MANGA_RESUME_REQUEST_STORAGE_KEY, JSON.stringify({
      mangaId: String(mangaId || ""),
      chapterIndex: Number(chapterIndex || 0),
      pageIndex: Math.max(1, Number(pageIndex || 1)),
      source: scope.origin,
      owner: scope.owner,
      revision: scope.revision
    }));
  } catch {}
}

function consumeMangaResume(mangaId, chapterIndex, scope) {
  if (!isMangaReadingScopeCurrent(scope)) return null;
  try {
    const request = JSON.parse(sessionStorage.getItem(MANGA_RESUME_REQUEST_STORAGE_KEY) || "null");
    if (!request) return null;
    const matches = matchingMangaPosition(request, mangaId, chapterIndex, scope);
    if (!matches && isMangaPositionOwner(request, scope)) return null;
    sessionStorage.removeItem(MANGA_RESUME_REQUEST_STORAGE_KEY);
    return matches;
  } catch {
    return null;
  }
}

function isMangaPositionOwner(position, scope) {
  return isMangaReadingScopeCurrent(scope) && position?.source === scope.origin
    && position.owner === scope.owner && position.revision === scope.revision;
}

function matchingMangaPosition(position, mangaId, chapterIndex, scope) {
  return position?.mangaId === mangaId && Number(position.chapterIndex) === Number(chapterIndex)
    && isMangaPositionOwner(position, scope) ? position : null;
}

function channelDataSignature(data = {}) {
  const items = Array.isArray(data.items) ? data.items : [];
  return JSON.stringify({
    total: Number(data.total || items.length),
    mode: data.mode || "",
    query: data.query || "",
    photoView: data.photoView || "",
    collectionPage: data.collectionPage === true,
    category: data.category || "",
    person: data.person || "",
    collection: data.collection || "",
    tvView: data.tvView || "",
    seriesKey: data.seriesKey || "",
    sort: data.sort || "",
    rawLoaded: data.rawLoaded,
    hasMore: data.hasMore,
    searchTerms: data.searchTerms || [],
    facets: data.facets || null,
    items: items.map((item) => [
      item.id || "",
      item.type || "",
      item.title || "",
      item.coverUrl || "",
      item.routePath || "",
      item.updatedAt || "",
      item.size || 0,
      item.collectionId || "",
      item.albumCount ?? "",
      item.catalogCategory || "",
      item.catalogRootLabel || "",
      item.matchFields || [],
      item.seriesKey || "",
      item.chapterCount ?? "",
      item.imageCount ?? "",
      item.doneChapterCount ?? "",
      item.year ?? "",
      item.rating ?? "",
      item.genres ?? [],
      item.movieMetadata ?? null,
      item.tvSeries ?? null,
      item.episodeCount ?? "",
      item.mediaKind || "",
      item.category || "",
      item.ext || "",
      item.collections?.map((collection) => [collection.id, collection.title, collection.albumCount, collection.size, collection.updatedAt, collection.coverUrl])
    ])
  });
}

function photoAlbumDataSignature(album = {}) {
  const images = Array.isArray(album.images) ? album.images : [];
  return JSON.stringify({
    id: album.id || "",
    archiveIdentity: album.archiveIdentity || "",
    imageRevision: album.imageRevision || "",
    updatedAt: album.updatedAt || "",
    imageCount: Number(album.imageCount || images.length || 0),
    imageOffset: Number(album.imageOffset || 0),
    imageLimit: Number(album.imageLimit || images.length || 0),
    coverUrl: album.coverUrl || "",
    images: images.map((image) => [image.index || 0, image.url || "", image.name || "", Number(image.bytes || 0)])
  });
}

function photoArchiveRevision(album) {
  return typeof album?.imageRevision === "string" && album.imageRevision
    || typeof album?.archiveIdentity === "string" && album.archiveIdentity || "";
}

function samePhotoArchive(left, right) {
  const leftRevision = photoArchiveRevision(left), rightRevision = photoArchiveRevision(right);
  if (leftRevision || rightRevision) return leftRevision === rightRevision;
  return !left.updatedAt || !right.updatedAt || left.updatedAt === right.updatedAt;
}

export function normalizeChannelMode(value) {
  const mode = String(value || "").trim();
  if (mode === "movies") return "movie";
  if (["video", "videos", "screen", "film", "films"].includes(mode)) return "media";
  return CHANNELS[mode] ? mode : "photo";
}

export function channelConfig(mode) {
  return CHANNELS[normalizeChannelMode(mode)] || CHANNELS.photo;
}

export function mangaWholeDownloadReady(comic = {}) {
  const chapterCount = Math.max(0, Number(comic.chapterCount || 0));
  const doneChapterCount = Math.max(0, Number(comic.doneChapterCount || 0));
  const imageCount = Math.max(0, Number(comic.imageCount || 0));
  const downloadedCount = Math.max(0, Number(comic.downloadedCount || 0));
  const failedCount = Math.max(0, Number(comic.failedCount || 0));
  return chapterCount > 0
    && doneChapterCount >= chapterCount
    && imageCount > 0
    && downloadedCount >= imageCount
    && failedCount === 0;
}

export function mangaJobChapterStats(job = {}) {
  const total = Math.max(0, Number(job.totalChapters || 0));
  const cached = Math.max(0, Number(job.cachedChapters || 0));
  const completedThisRun = Math.max(0, Number(job.completedChapters || 0));
  const completed = total > 0 ? Math.min(total, cached + completedThisRun) : cached + completedThisRun;
  return {
    total,
    completed,
    remaining: Math.max(0, total - completed)
  };
}

export function tvSeriesCardNavigation(mode, item = {}) {
  const normalizedMode = normalizeChannelMode(mode);
  if (!["tv", "anime", "media"].includes(normalizedMode)) return null;
  if (!["tvSeries", "tvSeriesWork"].includes(String(item?.type || ""))) return null;
  const params = {
    tvView: "episodes",
    seriesKey: item.seriesKey || item.id,
    category: item.category || "",
    query: "",
    sort: "title"
  };
  if (normalizedMode === "media" || normalizedMode === "anime") params.mode = normalizedMode;
  return params;
}

// Catalog posters and episode rows have different jobs. Keep technical filenames
// in the detail disclosure, and never invent ratings, seasons or watched state.
export function movieMetadataHasSeriesConflict(metadata = {}) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const info = metadata.info && typeof metadata.info === "object" && !Array.isArray(metadata.info) ? metadata.info : {};
  const positiveCount = (value) => {
    if (typeof value === "number") return Number.isSafeInteger(value) && value > 0;
    if (typeof value !== "string") return false;
    const match = value.trim().match(/^(?:共\s*)?(\d+)(?:\.0+)?\s*(?:集|季|episodes?|seasons?)?$/i);
    return Boolean(match && Number.isSafeInteger(Number(match[1])) && Number(match[1]) > 0);
  };
  const positiveDuration = (value) => {
    if (typeof value === "number") return Number.isFinite(value) && value > 0;
    if (typeof value !== "string") return false;
    const text = value.trim();
    const simple = text.match(/^(?:约\s*)?(\d+(?:\.\d+)?)\s*(?:分钟|分|秒钟|秒|小时|minutes?|mins?|seconds?|secs?|hours?|hrs?)?$/i);
    if (simple) return Number.isFinite(Number(simple[1])) && Number(simple[1]) > 0;
    const iso = text.match(/^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
    if (iso) return iso.slice(1).every((part) => part === undefined || Number.isFinite(Number(part)))
      && iso.slice(1).some((part) => Number(part) > 0);
    if (!/^\d{1,3}:\d{2}(?::\d{2})?$/.test(text)) return false;
    const clock = text.split(":").map(Number);
    return clock.slice(1).every((part) => part < 60) && clock.some((part) => part > 0);
  };
  const subjectTypes = [metadata.subjectType, metadata["@type"]].flat().filter((value) => typeof value === "string");
  return subjectTypes.some((value) => /^(?:https?:\/\/schema\.org\/)?TV(?:Series|Season|Episode)$/i.test(value.trim()))
    || [metadata.seasonCount, metadata.episodeCount, info["季数"], info["集数"]].some(positiveCount)
    || [metadata.episodeDuration, info["单集片长"]].some(positiveDuration);
}

export function normalizeMediaMetadataItem(item = {}, mode = "") {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  if (String(item.mediaKind || item.type || mode) !== "movie" || !movieMetadataHasSeriesConflict(item.movieMetadata)) return item;
  // Legacy servers already promote matched titles/ratings into the list fields.
  // movieTitle is the stored local title, not the remote subject title. Never
  // reclassify a file, rewrite its identity or infer a replacement remote match.
  const title = String(item.movieMetadata.movieTitle || item.title || "影片").trim() || "影片";
  const suffix = item.updatedAt ? `?v=${encodeURIComponent(item.updatedAt)}` : "";
  return {
    ...item,
    title,
    movieMetadata: null,
    year: "",
    rating: null,
    ratingCount: null,
    genres: [],
    coverUrl: item.id ? `/media/gallery-media-cover/${encodeURIComponent(item.id)}${suffix}` : "",
    metadataWarning: "电影资料与剧集信息不符，已显示本地信息。"
  };
}

export function normalizeMediaMetadataPayload(data = {}, mode = data.mode, cachedRows = null) {
  if (!["movie", "media"].includes(mode) || !Array.isArray(data.items)) return data;
  const project = item => {
    const cached = cachedRows?.get(item);
    if (cached) return cached;
    const normalized = normalizeMediaMetadataItem(item, mode);
    if (cachedRows && item && typeof item === "object") cachedRows.set(item, normalized);
    return normalized;
  };
  return { ...data, items: data.items.map(project) };
}

export function mediaCardPresentation(mode, item = {}) {
  if (!["movie", "tv", "anime", "media"].includes(mode)) return null;
  item = normalizeMediaMetadataItem(item, mode);
  const series = ["tvSeries", "tvSeriesWork"].includes(String(item.type || ""));
  const episode = !series && (["tv", "anime"].includes(mode) || ["tv", "anime"].includes(item.type) || ["tv", "anime"].includes(item.mediaKind));
  const metadata = episode || series ? item.tvSeries || {} : item.movieMetadata || {};
  const year = String(item.year || metadata.year || "").trim();
  const rating = Number(item.rating ?? metadata.rating);
  const rawTitle = String(item.title || (series ? metadata.title : "") || (episode ? "剧集" : "影片")).trim();
  let title = !episode && !series ? String(metadata.title || rawTitle).trim() : rawTitle;
  if (!episode && !series && /[\u3400-\u9fff]/u.test(title)) {
    // Match the server's moviePrimaryDisplayTitle: retain the localized title,
    // not the trailing translated title that crowds a narrow poster caption.
    const parts = title.split(/\s+/u);
    const lastCjk = parts.reduce((last, part, index) => /[\u3400-\u9fff]/u.test(part) ? index : last, -1);
    if (/[a-z]/iu.test(parts.slice(lastCjk + 1).join(" "))) title = parts.slice(0, lastCjk + 1).join(" ");
  }
  if (!episode && /^\d{4}$/.test(year)) title = title.replace(new RegExp(`\\s*[（(]${year}[）)]$`), "").trim() || rawTitle;
  if (episode) {
    const match = rawTitle.match(/S(\d{1,2})E(\d{1,3})/i);
    if (match) title = `${Number(match[1]) > 1 ? `第 ${Number(match[1])} 季 · ` : ""}第 ${Number(match[2])} 集`;
  }
  const count = Number(item.episodeCount ?? item.chapterCount);
  const genre = (Array.isArray(item.genres) ? item.genres : Array.isArray(metadata.genres) ? metadata.genres : []).find((value) => typeof value === "string" && value.trim());
  const secondary = String(genre || item.category || "").trim();
  const meta = item.metadataWarning ? ["资料待核对"] : episode
    ? [item.ext ? String(item.ext).toUpperCase() : "", Number(item.size) > 0 ? formatBytes(item.size) : ""].filter(Boolean)
    : [year, series && Number.isFinite(count) && count > 0 ? `${formatNumber(count)} 集在库` : secondary !== title ? secondary : ""].filter(Boolean);
  return { episode, series, title, meta: [...new Set(meta)].join(" · "), rating: !episode && Number.isFinite(rating) && rating > 0 && rating <= 10 ? rating.toFixed(1) : "" };
}

export function selectMangaTaskDisplayJobs(jobs = [], activeJob = null, limit = 6) {
  const byId = new Map();
  for (const job of [activeJob, ...(Array.isArray(jobs) ? jobs : [])]) {
    const id = String(job?.id || "").trim();
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, job);
  }
  const newestByComic = new Map();
  for (const job of [...byId.values()].sort(compareMangaTaskRecency)) {
    const key = mangaTaskLogicalKey(job);
    if (!newestByComic.has(key)) newestByComic.set(key, job);
  }
  return [...newestByComic.values()]
    .sort((a, b) => {
      const runningDelta = Number(mangaTaskIsRunning(b)) - Number(mangaTaskIsRunning(a));
      const failureDelta = Number(b.status === "failed") - Number(a.status === "failed");
      return runningDelta || failureDelta || compareMangaTaskRecency(a, b);
    })
    .slice(0, Math.max(0, Number(limit || 0)));
}

export function mangaTaskMonitorDelayMs(jobs = [], options = {}) {
  if (options.hidden === true) return 60_000;
  if ((Array.isArray(jobs) ? jobs : []).some(mangaTaskIsRunning)) return 1_400;
  if (options.connectionError === true) return 10_000;
  return 30_000;
}

export function mergeMangaTaskState(previous, incoming = {}) {
  if (!previous) return incoming;
  const sameJob = previous.id && String(previous.id) === String(incoming.id || "");
  if (!sameJob) {
    if (previous.status === "starting" && !previous.id) return mangaTaskIsRunning(incoming) ? incoming : previous;
    return compareMangaTaskRecency(previous, incoming) < 0 ? previous : incoming;
  }
  // A late list response must not resurrect a task already settled by its detail poll.
  const settled = previous.status === "complete" || (previous.status === "failed" && previous.finishedAt);
  if (settled && mangaTaskIsRunning(incoming)) return previous;
  return { ...previous, ...incoming };
}

function mangaTaskLogicalKey(job = {}) {
  const comicId = String(job.comicId || "").trim();
  if (comicId) return `comic:${comicId}`;
  const source = canonicalMangaTaskSource(job.sourceUrl);
  if (source) return `source:${source}`;
  return `task:${String(job.site || "").trim().toLowerCase()}:${String(job.title || job.id || "").trim().toLowerCase()}`;
}

function canonicalMangaTaskSource(value) {
  try {
    const url = new URL(String(value || "").trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    url.hostname = ["jmd9.com", "91jmd.com"].includes(host) ? "jmd9.com" : host;
    url.hash = "";
    url.search = "";
    return `${url.hostname}${url.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return "";
  }
}

function mangaTaskStartedAt(job = {}) {
  const parsed = Date.parse(String(job.startedAt || ""));
  if (Number.isFinite(parsed)) return parsed;
  const idTimestamp = Number(String(job.id || "").match(/(\d{10,})/u)?.[1] || 0);
  return Number.isFinite(idTimestamp) ? idTimestamp : 0;
}

function compareMangaTaskRecency(a, b) {
  const time = mangaTaskStartedAt(b) - mangaTaskStartedAt(a);
  if (time) return time;
  const sequence = /^manga-update-\d+-(\d+)$/u;
  return Number(sequence.exec(b.id)?.[1] || 0) - Number(sequence.exec(a.id)?.[1] || 0);
}

function mangaTaskIsRunning(job = {}) {
  return ["starting", "running"].includes(String(job.status || ""));
}

export function createChannelViews(context) {
  const {
    els,
    getActiveUrl,
    getChannelLimit,
    increaseChannelLimit,
    getPhotoImageLimit = () => 24,
    increasePhotoImageLimit = () => {},
    getMangaImageLimit = () => 12,
    increaseMangaImageLimit = () => {},
    openInLibrary,
    showPhotoDetail = null,
    showPhotoCatalog = null,
    showMangaDetail = null,
    showMangaCatalog = showMangaDetail,
    showMangaLibrary = null,
    showMangaChapter = null,
    showMediaDetail = null,
    setActiveBottom,
    renderCurrentView,
    renderCurrentViewPreservingScroll = renderCurrentView,
    requestConfirmation = async (options = {}) => window.confirm(options.message || "确认继续吗？"),
    goBack = () => window.history.back(),
    getMediaViewer = () => null,
    photoPositions = null,
    openMangaCatalogSearch,
    recordRecentContent = () => {},
    onChannelFavoriteChange = () => {},
    openMediaSearch = null,
    mediaContinueWatching = null,
    mediaWatchlist = null,
    updateModuleChrome = () => {},
    updateChannelQuery = () => {},
    updateChannelParams = () => {}
  } = context;
  let previewImageObservers = new Map();
  let photoDetailImageObserver = null;
  let photoDetailImageQueue = [];
  let activePhotoDetailImageLoads = 0;
  let photoDetailImageGeneration = 0;
  let photoDetailStartupImage = null;
  let photoViewerGeneration = 0;
  const photoViewerRanges = new WeakMap();
  let photoViewerRequestController = null;
  let photoResumeRequest = null;
  let photoBrowse = null;
  let photoBrowseSequence = 0;
  let photoAdjacentController = null;
  let nextEpisodeNavigation = null;
  let closeOpenEpisodePicker = null;
  let nextMediaResume = null;
  let channelPageState = null;
  // Paging reuses immutable prefix DTOs. New response objects get new projections.
  const mediaListRows = { movie: new WeakMap(), media: new WeakMap() };
  let channelRequestGeneration = 0;
  let channelRequestController = null;
  let channelRenderingKey = "";
  let channelRenderScope = null;
  let mountedChannelList = null;
  let channelMetaHeader = null;
  let mangaAddOpen = false;
  let mangaAddUrl = "";
  let mangaAddJob = null;
  let mangaAddError = "";
  let mangaAddPoll = null;
  let mangaAddGeneration = 0;
  let mangaTaskJobs = [];
  let mangaTaskLoaded = false;
  let mangaTaskError = "";
  let mangaTaskHistoryOpen = false;
  let mangaTaskClearing = false;
  let mangaTaskActionError = "";
  let mangaTaskMonitor = null;
  let mangaTaskListGeneration = 0;
  let mangaTaskNotice = null;
  let mangaTaskNoticeTimer = 0;
  let mangaTaskScope = null;
  const mangaTaskRetrying = new Set();
  const mangaTaskActionErrors = new Map();
  const mangaLibraryActionViews = new WeakMap();
  const mangaTaskManagerScopes = new WeakMap();
  const mangaUpdateJobs = new Map();
  const mangaUpdatePolls = new Map();
  let mangaReaderProgressTracker = null;
  let mountedMangaDetail = null;

  function ownsChannelMount(mounted) {
    return Boolean(mounted && mounted === mountedChannelList && !mounted.life.signal.aborted
      && mounted.list?.isConnected && mounted.list.parentElement === els.viewContent
      && mounted.key === channelRenderingKey && mounted.activeUrl === getActiveUrl()
      && isAccountOwnerCurrent(mounted.accountScope) && mounted.guard());
  }

  function retireChannelMount(mounted = mountedChannelList) {
    if (!mounted || mounted !== mountedChannelList) return;
    mountedChannelList = null;
    mounted.life.abort();
    mounted.moreLife?.abort();
    mounted.guard.signal?.removeEventListener("abort", mounted.onAbort);
    mounted.list = mounted.more = null;
    mounted.rows = mounted.controls = [];
    for (const observer of previewImageObservers.values()) observer.disconnect();
    previewImageObservers = new Map();
  }

  function preserveChannelMount(mounted, retain = true) {
    if (!retain) {
      if (mounted?.handoff) {
        mounted.handoff = false;
        if (!mounted.guard()) retireChannelMount(mounted);
      }
      return false;
    }
    if (!ownsChannelMount(mounted)) return false;
    mounted.handoff = true;
    return true;
  }

  function adoptChannelMount(scope) {
    const mounted = mountedChannelList;
    if (!mounted) return;
    if (mounted.key !== scope.key || mounted.activeUrl !== scope.activeUrl || !isAccountOwnerCurrent(mounted.accountScope)
      || !mounted.list?.isConnected || !mounted.handoff && !mounted.guard()) {
      retireChannelMount(mounted);
      return;
    }
    mounted.handoff = false;
    mounted.guard.signal?.removeEventListener("abort", mounted.onAbort);
    mounted.guard = scope.guard;
    mounted.guard.signal?.addEventListener("abort", mounted.onAbort, { once: true });
  }

  function bindChannelControls(node, mounted) {
    const guard = (event) => {
      if (ownsChannelMount(mounted) && mounted.controls.includes(node) && node.parentElement === els.viewContent) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    node.addEventListener("click", guard, { capture: true });
    node.addEventListener("change", guard, { capture: true });
  }

  function channelCardOptions(mounted, index, watchMembership) {
    return { index, watchMembership, isCurrent: mounted
      ? (node) => ownsChannelMount(mounted) && mounted.nodes.has(node) && mounted.list.contains(node) : undefined };
  }

  function restoreChannelMoreFocus(mounted) {
    if (!mounted?.restoreMoreFocus || !ownsChannelMount(mounted)) return;
    if (document.activeElement === document.body) {
      const row = mounted.rows.at(-1)?.node;
      const target = mounted.more || row?.querySelector(".channel-card") || row;
      if (!target?.isConnected || target.disabled) return;
      target.focus({ preventScroll: true });
    }
    mounted.restoreMoreFocus = false;
  }

  function isMangaTaskScopeCurrent(scope) {
    return Boolean(scope && scope === mangaTaskScope && getActiveUrl() === scope.activeUrl
      && isAccountOwnerCurrent(scope.accountScope));
  }

  function ensureMangaTaskScope() {
    if (isMangaTaskScopeCurrent(mangaTaskScope)) return mangaTaskScope;
    const activeUrl = getActiveUrl();
    mangaTaskScope = { activeUrl, accountScope: captureAccountOwner(activeUrl) };
    // These are front-end snapshots only. Accepted server jobs keep running and
    // will be rediscovered from that server's task list when it is reopened.
    ++mangaAddGeneration;
    ++mangaTaskListGeneration;
    mangaAddOpen = false;
    mangaAddUrl = "";
    mangaAddJob = null;
    mangaAddError = "";
    mangaAddPoll = null;
    mangaTaskJobs = [];
    mangaTaskLoaded = false;
    mangaTaskError = "";
    mangaTaskHistoryOpen = false;
    mangaTaskClearing = false;
    mangaTaskActionError = "";
    mangaTaskMonitor = null;
    mangaTaskNotice = null;
    window.clearTimeout(mangaTaskNoticeTimer);
    mangaTaskNoticeTimer = 0;
    mangaTaskRetrying.clear();
    mangaTaskActionErrors.clear();
    mangaUpdateJobs.clear();
    mangaUpdatePolls.clear();
    return mangaTaskScope;
  }

  async function renderChannel(params = {}, isActive = () => true) {
    nextMediaResume = null;
    photoResumeRequest = null;
    cancelPhotoViewerRequest();
    cancelPhotoAdjacentRead();
    releaseMangaDetail();
    const generation = ++channelRequestGeneration;
    channelRequestController?.abort();
    const controller = new AbortController();
    channelRequestController = controller;
    const cancel = () => controller.abort();
    if (isActive.signal?.aborted) cancel();
    else isActive.signal?.addEventListener("abort", cancel, { once: true });
    resetMangaReaderProgressTracker();
    const normalizedMode = normalizeChannelMode(typeof params === "string" ? params : params.mode);
    const query = String(typeof params === "object" ? params.query || "" : "").trim();
    const rawPhotoView = String(typeof params === "object" ? params.photoView || "" : "").trim();
    const photoView = normalizedMode === "photo" && rawPhotoView !== "albums" ? "collections" : "albums";
    const category = String(typeof params === "object" ? params.category || "" : "").trim();
    const person = String(typeof params === "object" ? params.person || "" : "").trim();
    const collection = String(typeof params === "object" ? params.collection || "" : "").trim();
    const tvView = String(typeof params === "object" ? params.tvView || "" : "").trim() === "episodes" ? "episodes" : "series";
    const seriesKey = String(typeof params === "object" ? params.seriesKey || "" : "").trim();
    const mediaMode = ["movie", "tv", "anime", "media"].includes(normalizedMode);
    const photoCollection = normalizedMode === "photo" && Boolean(collection) && !query;
    const defaultSort = photoCollection ? "issue"
      : normalizedMode === "photo" && photoView === "collections" && !collection && !query ? "count"
        : mediaMode && query ? "relevance" : "updated";
    const requestedSort = normalizeChannelSort(typeof params === "object" ? params.sort || defaultSort : defaultSort);
    const sort = mediaMode && !query && requestedSort === "relevance" ? "updated" : requestedSort;
    const channel = channelConfig(normalizedMode);
    const limit = getChannelLimit();
    const collectionPage = normalizedMode === "photo" && photoView === "collections" && !collection && !query;
    const direction = photoCollection && sort === "issue" && params.direction === "asc" ? "asc" : "";
    const filters = { query, photoView, category, person, collection, tvView, seriesKey, sort, direction, collectionPage };
    const activeUrl = getActiveUrl();
    const startedAccount = captureAccountOwner(activeUrl);
    let accountScope = null;
    let cacheFence = null;
    let preparationScope = startedAccount;
    const isCurrent = () => generation === channelRequestGeneration && !controller.signal.aborted && isActive() && getActiveUrl() === activeUrl
      && (!accountScope || isAccountOwnerCurrent(accountScope));
    if (!isCurrent()) {
      isActive.signal?.removeEventListener("abort", cancel);
      if (channelRequestController === controller) channelRequestController = null;
      return;
    }
    const pageKey = channelPageKey(normalizedMode, filters, activeUrl, startedAccount);
    channelRenderingKey = pageKey;
    channelRenderScope = { key: pageKey, activeUrl, accountScope: startedAccount, guard: isActive, filters };
    mediaContinueWatching?.select(normalizedMode, channelRenderScope, (id, scope) => {
      nextMediaResume = { id, sourceUrl: activeUrl, accountScope: scope };
      showMediaDetail?.(id, normalizedMode);
    });
    adoptChannelMount(channelRenderScope);
    const currentPage = channelPageState?.key === pageKey ? channelPageState.data : null;
    const retryPage = currentPage && channelPageState.retry?.targetLimit === limit ? channelPageState.retry : null;
    const basePage = retryPage ? retryPage.base : currentPage;
    const loadedCount = Array.isArray(currentPage?.items) ? currentPage.items.length : 0;
    const rawLoaded = Math.max(loadedCount, Number(currentPage?.rawLoaded || 0));
    const rangeReduced = currentPage && loadedCount > limit;
    const knownTotal = Number(currentPage?.total || 0);
    const hasKnownTotal = currentPage && Number.isFinite(Number(currentPage.total));
    const pageComplete = currentPage && (loadedCount >= limit || currentPage.hasMore === false || (hasKnownTotal && rawLoaded >= knownTotal));
    const offset = retryPage ? retryPage.offset : pageComplete ? 0 : rawLoaded;
    const requestLimit = retryPage ? retryPage.limit : Math.max(1, limit - (pageComplete ? 0 : loadedCount));
    const path = channelItemsPath(normalizedMode, requestLimit, filters, offset);
    const legacyAppend = collectionPage && offset > 0 && basePage?.collectionPage !== true;
    const loadingMore = Boolean(currentPage && offset > 0);
    const pendingPaging = loadingMore ? { status: "loading" } : {};
    let displayedData = currentPage;
    let displayedCache = null;
    let renderedCache = false;
    let renderedCacheSignature = "";

    setActiveBottom(normalizedMode);
    if (normalizedMode === "photo") updateModuleChrome("photo", { category });
    else if (["media", "movie", "tv", "anime"].includes(normalizedMode)) updateModuleChrome("media", { mode: normalizedMode });
    else updateModuleChrome("none");
    if (pageComplete || loadingMore) {
      renderChannelData(normalizedMode, currentPage, null, pendingPaging);
      renderedCache = true;
      if (!loadingMore) renderedCacheSignature = channelDataSignature(currentPage);
    } else {
      resetPreviewImageObserver();
      els.viewKicker.textContent = query ? "频道搜索" : "内容频道";
      els.viewTitle.textContent = query ? `${channel.label}：${query}` : channel.label;
      setChannelMeta(normalizedMode, query ? "正在筛选" : "正在读取");
      if (normalizedMode === "manga") {
        const loading = createMangaLoading(query ? "正在筛选韩漫书库" : "正在读取韩漫书库");
        if (retainMangaLibraryActions()) els.viewContent.append(loading);
        else els.viewContent.replaceChildren(loading);
      } else {
        els.viewContent.innerHTML = `<div class="loading-row">正在加载${channel.label}</div>`;
      }
    }

    const slowTimer = normalizedMode === "manga" && !renderedCache ? window.setTimeout(() => {
      if (renderedCache || !isCurrent()) return;
      const detail = els.viewContent.querySelector("[data-manga-loading-detail]");
      if (detail) detail.textContent = "电脑端响应较慢，最多再等待 10 秒";
    }, 2200) : 0;

    try {
      try {
        let prepared = await prepareAccountOwner(activeUrl, { signal: controller.signal });
        const firstNativeAccount = startedAccount.owner === "guest" && !startedAccount.tokenKnown && startedAccount.revision === 0
          && prepared.owner === "pending" && prepared.revision === startedAccount.revision + 1;
        if (!isCurrent() || !isAccountOwnerCurrent(prepared) || !isAccountOwnerCurrent(startedAccount) && !firstNativeAccount) return;
        preparationScope = prepared;
        if (prepared.owner === "pending") {
          const authentication = await fetchJson(activeUrl, "/api/auth/status", {
            timeoutMs: 12000, signal: controller.signal, accountScope: prepared
          });
          if (!isCurrent()) return;
          prepared = accountPayloadOwner(authentication);
          if (!prepared || prepared.owner === "pending" || !isAccountOwnerCurrent(prepared)) throw new Error("请先确认登录账号");
        }
        accountScope = prepared;
        channelRenderScope.accountScope = prepared;
        mediaContinueWatching?.load(channelRenderScope);
        // Capture once before cache/page awaits. Merged prefixes lose the API
        // payload's WeakMap owner and must not adopt a later login or cache epoch.
        cacheFence = captureCachedJsonFence(activeUrl, accountScope);
      } catch (error) {
        if (error?.code === "ACCOUNT_CHANGED" || !isCurrent() || !isAccountOwnerCurrent(preparationScope)) return;
        if (preparationScope.owner !== "pending") accountScope = preparationScope;
        // Keep the existing offline/cache fallback when session preparation fails;
        // an unconfirmed operation cannot publish a complete aggregate cache.
      }
      const cachePath = legacyAppend ? channelItemsPath(normalizedMode, requestLimit, filters, offset, false) : path;
      let cached = pageComplete && !loadingMore ? null : await readCachedJson(activeUrl, cachePath).catch(() => null);
      if (!cached && offset === 0 && requestLimit > 5000 && !pageComplete && isCurrent()) {
        cached = await readCachedJson(activeUrl, channelItemsPath(normalizedMode, 5000, filters, 0)).catch(() => null);
      }
      if (collectionPage && cached?.payload && (legacyAppend
        ? cached.payload.collectionPage === true : !isFlatPhotoCollectionPage(cached.payload))) cached = null;
      if (!cached && collectionPage && offset === 0 && !pageComplete && isCurrent()) {
        // Older servers populate the original grouped key. An offset in that
        // cache counts groups and cannot be used with a flat prefix.
        cached = await readCachedJson(activeUrl, channelItemsPath(normalizedMode, requestLimit, filters, 0, false)).catch(() => null);
        if (!cached && requestLimit > 5000 && isCurrent()) {
          cached = await readCachedJson(activeUrl, channelItemsPath(normalizedMode, 5000, filters, 0, false)).catch(() => null);
        }
        if (cached?.payload?.collectionPage === true) cached = null;
      }
      if (!isCurrent()) return;
      if (cached?.payload && !(offset > 0 && channelRevisionChanged(basePage, cached.payload))) {
        renderedCache = true;
        const mergedCache = mergeChannelPageData(basePage, cached.payload, offset);
        channelPageState = { key: pageKey, data: mergedCache, ...(retryPage ? { retry: retryPage } : {}) };
        displayedData = mergedCache;
        displayedCache = cached;
        if (!loadingMore) renderedCacheSignature = channelDataSignature(mergedCache);
        renderChannelData(normalizedMode, mergedCache, cached, pendingPaging);
      }

      const mergedData = await loadConsistentChannelPage(normalizedMode, filters, {
        activeUrl, basePage, offset, requestLimit,
        targetRaw: offset > 0 ? offset + requestLimit : rangeReduced ? requestLimit : Math.max(rawLoaded, requestLimit),
        signal: controller.signal, isCurrent, accountScope, cacheFence
      });
      if (!isCurrent()) return;
      if (cacheFence && (offset === 0 || channelRevisionChanged(basePage, mergedData))) {
        const aggregatePath = channelItemsPath(normalizedMode, limit, filters, 0, mergedData.collectionPage === true);
        writeCachedJson(activeUrl, aggregatePath, mergedData, { fence: cacheFence }).catch(() => {});
      }
      channelPageState = { key: pageKey, data: mergedData };
      if (!loadingMore && renderedCache && channelDataSignature(mergedData) === renderedCacheSignature) {
        applyChannelHeader(normalizedMode, mergedData);
        syncPhotoResumeShelf(normalizedMode);
        return;
      }
      renderChannelData(normalizedMode, mergedData);
    } catch (error) {
      if (!isCurrent()) return;
      if (loadingMore) {
        // Keep the readable page and retry the outstanding range. Advancing
        // the limit again or auto-retrying here causes runaway offline loads.
        // Cached tail rows do not confirm that range: retry from its original
        // base even when the cached merge already satisfies the target limit.
        channelPageState = { key: pageKey, data: displayedData,
          retry: { offset, limit: requestLimit, targetLimit: limit, base: basePage } };
        renderChannelData(normalizedMode, displayedData, displayedCache, {
          status: "error",
          retry: (options = {}) => isCurrent() ? renderCurrentViewPreservingScroll(options) : undefined
        });
        return;
      }
      if (renderedCache) {
        setChannelMeta(normalizedMode, "离线缓存");
        if (normalizedMode === "manga") {
          prependMangaCacheNotice("电脑端暂时未连接，当前书库来自手机缓存。");
        } else {
          const notice = renderMessage("电脑端暂时连不上，当前显示的是本地缓存。", "quiet", false);
          notice.dataset.channelCacheNotice = "";
        }
      } else {
        if (normalizedMode === "manga") {
          renderMangaLibraryFailure(error, query);
        } else {
          setChannelMeta(normalizedMode, "读取失败");
          renderMessage(error.message || `${channel.label}读取失败`, "error");
        }
      }
    } finally {
      if (slowTimer) window.clearTimeout(slowTimer);
      isActive.signal?.removeEventListener("abort", cancel);
      if (channelRequestController === controller) channelRequestController = null;
      mediaContinueWatching?.mount();
    }
  }

  function channelRevisionChanged(existing, incoming) {
    if (!existing || !incoming) return false;
    if ((existing.collectionPage === true) !== (incoming.collectionPage === true)) return true;
    if (existing.listRevision || incoming.listRevision) return existing.listRevision !== incoming.listRevision;
    const previous = existing.scannedAt || "";
    const next = incoming.scannedAt || "";
    return String(previous) !== String(next);
  }

  async function loadConsistentChannelPage(mode, filters, request) {
    let offset = request.offset;
    let base = offset > 0 ? request.basePage : null;
    let limit = Math.min(5000, request.requestLimit);
    let prefixAttempts = offset === 0 ? 1 : 0;
    let rebuilding = offset === 0;
    let collectionPage = filters.collectionPage;
    while (request.isCurrent()) {
      const path = channelItemsPath(mode, limit, filters, offset, collectionPage);
      let data;
      try {
        data = await fetchJson(request.activeUrl, path, {
          timeoutMs: mode === "manga" ? 10000 : 12000, signal: request.signal,
          ...(request.accountScope ? { accountScope: request.accountScope } : {})
        });
      } catch (error) {
        if (!collectionPage || ![400, 404, 422, 501].includes(error?.status ?? error?.statusCode) || !request.isCurrent()) throw error;
        collectionPage = false;
        continue;
      }
      if (!request.isCurrent()) return null;
      if (data.collectionPage === true && (!collectionPage || !isFlatPhotoCollectionPage(data))) throw new Error("合集目录响应无效，请重新加载");
      const cachePath = collectionPage && data.collectionPage !== true ? channelItemsPath(mode, limit, filters, offset, false) : path;
      writeCachedJson(request.activeUrl, cachePath, data, request.cacheFence ? { fence: request.cacheFence } : {}).catch(() => {});
      if (offset > 0 && channelRevisionChanged(base, data)) {
        if (++prefixAttempts > 3) throw new Error("目录正在更新，请重新加载");
        // Offset pages from different snapshots cannot reconstruct a prefix.
        // Keep the displayed page until a complete replacement is ready.
        base = null;
        rebuilding = true;
        offset = 0;
        limit = Math.min(5000, request.targetRaw);
        continue;
      }
      base = mergeChannelPageData(offset > 0 ? base : null, data, offset);
      if (!rebuilding || base.hasMore === false || base.rawLoaded >= request.targetRaw) return base;
      offset = base.rawLoaded;
      limit = Math.min(5000, Math.max(1, request.targetRaw - base.rawLoaded));
    }
    return null;
  }

  function isFlatPhotoCollectionPage(data) {
    return data.collectionPage === true && data.photoView === "collections" && !data.collection
      && Number.isSafeInteger(data.total) && data.total >= 0 && Array.isArray(data.items)
      && data.items.every(item => item?.type === "photoCollection" && Boolean(item.collectionId));
  }

  function renderMangaLibraryFailure(error, query) {
    els.viewMeta.textContent = "读取失败";
    els.viewContent.innerHTML = "";
    if (!query) {
      const resumeShelf = createMangaResumeShelf({ hasMore: true });
      if (resumeShelf) els.viewContent.append(resumeShelf);
    }
    els.viewContent.append(createMangaFailurePanel({
      title: "韩漫书库暂时打不开",
      message: mangaConnectionFailureMessage(error, "电脑端没有返回韩漫书库，请稍后重新读取。"),
      primaryLabel: "重新读取",
      primaryAction: () => renderCurrentView()
    }));
  }

  function channelPageKey(mode, filters = {}, sourceUrl = getActiveUrl(), account = captureAccountOwner(sourceUrl)) {
    return JSON.stringify({
      sourceUrl,
      account: account.owner,
      accountRevision: account.revision,
      mode,
      query: String(filters.query || "").trim(),
      photoView: filters.photoView || "",
      category: filters.category || "",
      person: filters.person || "",
      collection: filters.collection || "",
      tvView: filters.tvView || "",
      seriesKey: filters.seriesKey || "",
      sort: normalizeChannelSort(filters.sort),
      ...(filters.direction ? { direction: filters.direction } : {})
    });
  }

  function mergeChannelPageData(existing = null, incoming = {}, offset = 0) {
    const rawItems = Array.isArray(incoming.items) ? incoming.items : [];
    const suppliedOffset = Number(incoming.nextOffset);
    const rawLoaded = Number.isSafeInteger(suppliedOffset) && suppliedOffset >= offset + rawItems.length
      ? suppliedOffset : offset + rawItems.length;
    const total = Number(incoming.total ?? existing?.total ?? rawLoaded);
    const merged = new Map();
    for (const item of [...(offset > 0 ? existing?.items || [] : []), ...rawItems]) {
      const key = channelItemKey(item) || Symbol("unidentified");
      merged.set(key, item);
    }
    const items = [...merged.values()];
    return {
      ...existing,
      ...incoming,
      items,
      count: items.length,
      limit: items.length,
      offset: 0,
      total,
      rawLoaded,
      hasMore: rawItems.length > 0 && rawLoaded > offset && rawLoaded < total
    };
  }

  function channelItemKey(item) {
    const id = item?.id || item?.collectionId || item?.routePath;
    return id ? `${String(item?.type || "")}:${String(id)}` : "";
  }

  function applyChannelHeader(mode, data = {}, cacheEntry = null) {
    data = photoCatalogDisplayData(mode, data);
    const channel = channelConfig(mode);
    const items = data.items || [];
    const total = Number(data.total || items.length);
    const query = String(data.query || "").trim();
    const photoView = String(data.photoView || "") === "collections" ? "collections" : "albums";
    const category = String(data.category || "").trim();
    const person = String(data.person || "").trim();
    const collection = String(data.collection || "").trim();
    const tvView = String(data.tvView || "") === "episodes" ? "episodes" : "series";
    const seriesKey = String(data.seriesKey || "").trim();
    const seriesSummary = data.seriesSummary || null;
    const sort = normalizeChannelSort(data.sort);
    const collectionTitle = data.collectionSummary?.title || "";
    const suffix = mode === "photo" ? "" : cacheEntry ? ` · 缓存 ${cacheAgeText(cacheEntry.updatedAt)}` : data.scannedAt ? ` · 更新 ${cacheAgeText(data.scannedAt)}` : "";
    const unit = mode === "tv" || mode === "anime" || mode === "media" ? (seriesKey ? "集" : "部") : photoView === "collections" && mode === "photo" ? "合集" : channel.unit;
    if (mode === "photo") updateModuleChrome("photo", { category, facets: data.facets || {} });
    else if (["media", "movie", "tv", "anime"].includes(mode)) updateModuleChrome("media", { mode });
    else updateModuleChrome("none");
    els.viewTitle.textContent = channelTitle(channel, { query, mode, photoView, collectionTitle, category, seriesSummary });
    setChannelMeta(mode, ["movie", "tv", "anime", "media"].includes(mode)
      ? `${query ? `找到 ${formatNumber(total)} ${unit}` : `共 ${formatNumber(total)} ${unit}`}${items.length < total ? ` · 已显示 ${formatNumber(items.length)}` : ""}${cacheEntry ? suffix : ""}`
      : query
      ? `${formatNumber(total)} 个匹配 · 已显示 ${formatNumber(items.length)}${sort === "relevance" ? " · 相关性排序" : ""}${suffix}`
      : `${formatNumber(items.length)} / ${formatNumber(total)} ${unit}${suffix}`);
  }

  function setChannelMeta(mode, text) {
    const mediaMode = ["movie", "tv", "anime", "media"].includes(mode);
    const header = channelMetaHeader;
    if (mediaMode && openMediaSearch && header?.mode === mode && header.handler === openMediaSearch
      && els.viewMeta.children.length === 2 && els.viewMeta.children[0] === header.count && els.viewMeta.children[1] === header.search) {
      if (header.count.textContent !== text) header.count.textContent = text;
      return;
    }
    channelMetaHeader = null;
    els.viewMeta.textContent = text;
    if (mediaMode && openMediaSearch) {
      const count = document.createElement("span");
      count.className = "media-list-count";
      count.textContent = els.viewMeta.textContent;
      const search = document.createElement("button");
      search.type = "button";
      search.className = "module-chrome-search media-list-search icon-only";
      search.setAttribute("aria-label", mode === "tv" ? "搜索电视剧" : mode === "anime" ? "搜索动漫" : mode === "movie" ? "搜索电影" : "搜索影视");
      search.innerHTML = '<span aria-hidden="true">⌕</span>';
      search.addEventListener("click", openMediaSearch);
      els.viewMeta.replaceChildren(count, search);
      channelMetaHeader = { mode, handler: openMediaSearch, count, search };
    }
  }

  function renderChannelData(mode, data = {}, cacheEntry = null, paging = {}) {
    data = normalizeMediaMetadataPayload(data, mode, mediaListRows[mode]);
    els.viewContent.querySelectorAll(":scope > [data-channel-cache-notice]").forEach(node => node.remove());
    applyChannelHeader(mode, data, cacheEntry);
    if (refreshChannelList(mode, data, paging)) {
      syncPhotoResumeShelf(mode);
      return;
    }
    const pendingCategoryGroups = mode === "photo" && data.photoView === "collections" && data.collectionPage !== true
      && (data.items || []).length < Number(data.total || 0);
    data = photoCatalogDisplayData(mode, data);
    const channel = channelConfig(mode);
    const items = data.items || [];
    const query = String(data.query || "").trim();
    const photoView = String(data.photoView || "") === "collections" ? "collections" : "albums";
    const photoAlbums = mode === "photo" && photoView !== "collections";
    const seriesKey = String(data.seriesKey || "").trim();
    const restoreMoreFocus = Boolean(mountedChannelList?.restoreMoreFocus
      || mountedChannelList?.more && (document.activeElement === mountedChannelList.more
        || document.activeElement === document.body && mountedChannelList.focusedMore === mountedChannelList.more));
    if (mountedChannelList?.collectionPage) retireChannelMount();
    resetPreviewImageObserver();
    const retainedActions = mode === "manga" && retainMangaLibraryActions();
    if (!retainedActions) els.viewContent.innerHTML = "";
    syncPhotoResumeShelf(mode);
    mediaContinueWatching?.mount();

    if (mode === "manga") {
      if (!retainedActions) els.viewContent.append(createMangaLibraryActions());
      if (!query) {
        const resumeShelf = createMangaResumeShelf(data);
        if (resumeShelf) els.viewContent.insertBefore(resumeShelf, els.viewContent.firstChild);
      }
      els.viewContent.append(createMangaTaskManager());
      void ensureMangaTaskMonitor();
    }

    const watchMembership = mediaWatchlist?.captureMembership(mediaWatchScope());
    const controls = createChannelListControls(mode, data, watchMembership);
    els.viewContent.append(...controls);

    if (!items.length) {
      renderMessage(query ? `没有搜到「${query}」。` : channel.empty, "quiet", false);
      return;
    }

    const keys = items.map(channelItemKey);
    const mounted = mode !== "manga" && (photoView !== "collections" || data.collectionPage === true)
      && keys.every(Boolean) && new Set(keys).size === keys.length
      ? { ...channelRenderScope, mode, photoAlbums, collectionPage: data.collectionPage === true, life: new AbortController(), moreLife: null, more: null, focusedMore: null,
        restoreMoreFocus, handoff: false, nodes: new WeakSet(), list: null, controls, rows: [],
        layout: channelListLayout(mode, data), controlsSignature: channelControlsSignature(data) } : null;
    const createCard = (item, index) => {
      const node = createChannelCard(mode, item, channelCardOptions(mounted, index, watchMembership));
      mounted?.nodes.add(node);
      return node;
    };
    let list;
    if (photoAlbums) {
      list = createPhotoMasonryList(items, createCard);
    } else {
      const grid = document.createElement("div");
      const mediaLayout = ["movie", "tv", "anime", "media"].includes(mode) ? (seriesKey || data.tvView === "episodes" ? " media-episode-list" : " media-poster-grid") : "";
      grid.className = `channel-list ${mode}-list${mode === "photo" ? " photo-catalog-grid" : ""}${mediaLayout}`;
      items.forEach((item, index) => grid.append(createCard(item, index)));
      list = grid;
    }
    els.viewContent.append(list);
    if (mounted) {
      const nodes = photoAlbums
        ? items.map((_item, index) => list.children[index % list.children.length].children[Math.floor(index / list.children.length)])
        : [...list.children];
      mounted.list = list;
      mounted.rows = items.map((item, index) => ({ key: keys[index], item, signature: JSON.stringify(item), node: nodes[index] }));
      mounted.onAbort = () => { if (!mounted.handoff) retireChannelMount(mounted); };
      mounted.guard.signal?.addEventListener("abort", mounted.onAbort, { once: true });
      mountedChannelList = mounted;
      for (const node of controls) bindChannelControls(node, mounted);
      document.addEventListener("focusin", (event) => {
        mounted.focusedMore = event.target === mounted.more ? event.target : null;
        if (!mounted.focusedMore) mounted.restoreMoreFocus = false;
      }, { signal: mounted.life.signal });
    }
    renderChannelPaging(mode, data, paging, pendingCategoryGroups);
  }

  function syncPhotoResumeShelf(mode) {
    if (mode !== "photo" || !photoPositions) return;
    const scope = channelRenderScope;
    const account = scope?.accountScope;
    const previous = els.viewContent.querySelector(":scope > .photo-resume-shelf");
    const records = scope?.filters?.collectionPage ? photoPositions.read(account).slice(0, 4) : [];
    if (!records.length) { previous?.remove(); return; }
    const signature = JSON.stringify([scope.key, account.revision, records]);
    if (previous?.dataset.resumeSignature === signature) return;
    const shelf = document.createElement("section");
    shelf.className = "photo-resume-shelf";
    shelf.dataset.resumeSignature = signature;
    shelf.setAttribute("aria-labelledby", "photoResumeShelfTitle");
    const header = document.createElement("header");
    const heading = document.createElement("h2");
    heading.id = "photoResumeShelfTitle";
    heading.textContent = "继续浏览套图";
    const showHistory = document.createElement("button");
    showHistory.type = "button";
    showHistory.className = "photo-resume-history-trigger";
    showHistory.textContent = "浏览记录";
    showHistory.setAttribute("aria-haspopup", "dialog");
    header.append(heading, showHistory);
    const current = () => channelRenderScope?.key === scope.key && channelRenderScope.guard()
      && getActiveUrl() === scope.activeUrl && isAccountOwnerCurrent(account);
    const open = record => {
      if (!current()) return;
      photoResumeRequest = { record, activeUrl: scope.activeUrl, account };
      showPhotoDetail?.(record.id);
    };
    showHistory.addEventListener("click", () => {
      if (!showHistory.isConnected || !current()) return;
      photoPositions.openHistory({
        trigger: () => current() ? els.viewContent.querySelector(".photo-resume-history-trigger, .photo-collection-card") : null,
        isCurrent: current,
        read: () => photoPositions.read(account),
        discard: record => photoPositions.discard(account, record),
        open,
        onChange: () => syncPhotoResumeShelf(mode)
      });
    });
    const list = document.createElement("ul");
    for (const record of records) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      const title = document.createElement("strong");
      title.textContent = record.title;
      const page = document.createElement("span");
      page.textContent = `第 ${formatNumber(record.page)} 张`;
      button.append(title, page);
      button.addEventListener("click", () => {
        if (button.isConnected) open(record);
      });
      item.append(button);
      list.append(item);
    }
    shelf.append(header, list);
    if (previous) previous.replaceWith(shelf);
    else els.viewContent.prepend(shelf);
  }

  function createMangaResumeShelf(data) {
    const scope = channelRenderScope;
    const account = scope?.accountScope;
    if (!account || account.owner === "pending" || !isAccountOwnerCurrent(account) || !showMangaChapter) return null;
    const records = Object.entries(mangaReadingRecords(account));
    if (!records.length) return null;
    const comics = new Map((data.items || []).map(item => [String(item.id), item]));
    const entries = records.flatMap(([id, progress]) => {
      if (!validMangaProgress(progress)) return [];
      const comic = comics.get(id);
      const title = comic?.title || (data.hasMore && progress.source ? progress.comicTitle : "");
      if (!title || comic?.downloadedCount === 0) return [];
      return [{ id, title, progress }];
    }).sort((a, b) => String(b.progress.updatedAt || "").localeCompare(String(a.progress.updatedAt || "")))
      .slice(0, MANGA_LIBRARY_RESUME_LIMIT);
    if (!entries.length) return null;

    const shelf = document.createElement("section");
    shelf.className = "manga-library-resume";
    shelf.setAttribute("aria-labelledby", "mangaLibraryResumeTitle");
    const heading = document.createElement("h2");
    heading.id = "mangaLibraryResumeTitle";
    heading.textContent = "继续阅读";
    const list = document.createElement("ul");
    for (const { id, title, progress } of entries) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      const name = document.createElement("strong");
      name.textContent = title;
      const position = document.createElement("span");
      position.textContent = `第 ${formatNumber(progress.chapterIndex)} 话 · 第 ${formatNumber(progress.pageIndex)} 张`;
      button.append(name, position);
      button.addEventListener("click", () => {
        if (!shelf.isConnected || scope !== channelRenderScope || !scope.guard()
          || scope.activeUrl !== getActiveUrl() || !isAccountOwnerCurrent(account)) return;
        requestMangaResume(id, progress.chapterIndex, progress.pageIndex, account);
        showMangaChapter(id, progress.chapterIndex);
      });
      item.append(button);
      list.append(item);
    }
    shelf.append(heading, list);
    return shelf;
  }

  function createChannelListControls(mode, data, watchMembership) {
    const { category = "", person = "", collection = "", seriesKey = "", seriesSummary = null, query = "", photoView = "albums", sort = "updated" } = data;
    const controls = [];
    if (mode === "photo") {
      if (collection) controls.push(createCollectionContextRow(data.collectionSummary, { category }));
      const filters = createPhotoFilterStrip(data.facets || {}, { category, person, collection, photoView });
      if (filters.childElementCount) controls.push(filters);
    } else if (["tv", "anime", "media"].includes(mode)) {
      if (seriesKey) controls.push(createTvSeriesContextRow(seriesSummary, { total: Number(data.total || data.items?.length || 0), mode }));
      else controls.push(mode === "media"
        ? createMediaFilterStrip(data.facets || {}, { category, sort, query }, [
          { value: "updated", label: "最近" }, { value: "rating", label: "评分" }, { value: "title", label: "标题" }, { value: "size", label: "大小" }
        ]) : createTvFilterStrip(data.facets || {}, { category, sort, seriesKey, query }));
    } else if (["western", "movie"].includes(mode)) controls.push(createMediaFilterStrip(data.facets || {}, { category, sort, query: mode === "movie" ? query : "" }));
    if (query) controls.push(createChannelQueryRow(channelConfig(mode), query, data.searchTerms || [], sort));
    if (mediaWatchlist && ["media", "movie", "tv", "anime"].includes(mode)) {
      const scope = mediaWatchScope();
      const entry = mediaWatchlist.createEntry(scope, item => {
        if (item.kind === "movie") showMediaDetail?.(item.id, "media");
        else updateChannelParams({ mode: "media", tvView: "episodes", seriesKey: item.seriesKey, category: item.category,
          person: "", query: "", sort: "title" }, { push: true, skipHistory: false, replaceHistory: false });
      });
      if (entry) {
        if (seriesKey) {
          const first = data.items?.[0], title = seriesSummary?.title || first?.seriesName;
          const kind = mode === "anime" || seriesSummary?.mediaKind === "anime" || first?.mediaKind === "anime" ? "anime" : "tv";
          const toggle = mediaWatchlist.createToggle({ kind, title, seriesKey, category }, scope, watchMembership);
          if (toggle) entry.prepend(toggle);
        }
        controls.push(entry);
      }
    }
    return controls;
  }

  function mediaWatchScope(isCurrent = () => true) {
    const scope = channelRenderScope;
    if (!scope) return null;
    return { activeUrl: scope.activeUrl, accountScope: scope.accountScope,
      isCurrent: () => channelRenderScope?.key === scope.key && channelRenderScope.guard() && isCurrent() };
  }

  function channelListLayout(mode, data) {
    return JSON.stringify([mode, data.photoView || "albums", Boolean(data.seriesKey || data.tvView === "episodes"), data.collectionPage === true]);
  }

  function channelControlsSignature(data) {
    return JSON.stringify([data.facets, data.category, data.person, data.collection, data.photoView,
      data.sort, data.query, data.searchTerms, data.seriesKey, data.seriesSummary, data.collectionSummary,
      data.seriesKey ? data.total : null]);
  }

  function refreshChannelList(mode, data, paging = {}) {
    const mounted = mountedChannelList;
    const items = data.items || [];
    if (!ownsChannelMount(mounted) || mounted.mode !== mode
      || mounted.layout !== channelListLayout(mode, data) || items.length < mounted.rows.length) return false;
    if (mounted.photoAlbums && mounted.list.children.length !== 2) return false;
    const keys = items.map(channelItemKey);
    if (!keys.every(Boolean) || new Set(keys).size !== keys.length || mounted.rows.some((row, index) => row.key !== keys[index])) return false;
    const watchMembership = mediaWatchlist?.captureMembership(mediaWatchScope());
    for (let index = 0; index < items.length; index += 1) {
      const previous = mounted.rows[index];
      // Private list DTOs are read-only in this factory. Stable page merges keep
      // the same prefix objects; replacement payloads still compare their value.
      if (previous?.item === items[index]) continue;
      const signature = JSON.stringify(items[index]);
      if (previous?.signature === signature) { previous.item = items[index]; continue; }
      const node = createChannelCard(mode, items[index], channelCardOptions(mounted, index, watchMembership));
      mounted.nodes.add(node);
      if (previous) {
        mounted.nodes.delete(previous.node);
        const active = document.activeElement;
        const focused = previous.node === active || previous.node.contains(active);
        for (const target of previous.node.querySelectorAll("[data-preview-url]")) {
          for (const observer of previewImageObservers.values()) observer.unobserve(target);
        }
        previous.node.replaceWith(node);
        if (focused) {
          const target = node.matches(".media-watch-card")
            ? node.querySelector(active.classList.contains("media-watch-toggle") ? ".media-watch-toggle" : ".channel-card") : node;
          target?.focus({ preventScroll: true });
        }
      } else if (mounted.photoAlbums) mounted.list.children[index % mounted.list.children.length].append(node);
      else mounted.list.append(node);
      mounted.rows[index] = { key: keys[index], item: items[index], signature, node };
    }
    const controlsSignature = channelControlsSignature(data);
    if (controlsSignature !== mounted.controlsSignature) {
      const focused = document.activeElement;
      const restoreFocus = mounted.controls.some(node => node === focused || node.contains(focused));
      const controls = createChannelListControls(mode, data, watchMembership);
      mounted.controls.forEach(node => node.remove());
      mounted.list.before(...controls);
      if (restoreFocus) {
        const candidates = controls.flatMap(node => [node, ...node.querySelectorAll("button,input,select,a")]);
        const replacement = candidates.find(node => node.tagName === focused.tagName && node.className === focused.className
          && node.getAttribute("aria-label") === focused.getAttribute("aria-label") && node.textContent === focused.textContent);
        replacement?.focus({ preventScroll: true });
      }
      mounted.controls = controls;
      for (const node of controls) bindChannelControls(node, mounted);
      mounted.controlsSignature = controlsSignature;
    }
    renderChannelPaging(mode, data, paging);
    return true;
  }

  function renderChannelPaging(mode, data, paging = {}, pendingCategoryGroups = false) {
    const mounted = ownsChannelMount(mountedChannelList) ? mountedChannelList : null;
    if (mounted) {
      mounted.restoreMoreFocus ||= Boolean(mounted.more && (document.activeElement === mounted.more
        || document.activeElement === document.body && mounted.focusedMore === mounted.more));
      mounted.moreLife?.abort();
      mounted.moreLife = new AbortController();
    }
    els.viewContent.querySelectorAll(":scope > .channel-more").forEach(node => node.remove());
    const items = data.items || [];
    const total = Number(data.total ?? items.length);
    let more = null;
    if (paging.status === "loading") {
      const pending = document.createElement("button");
      pending.type = "button";
      pending.className = "text-button channel-more";
      pending.disabled = true;
      pending.setAttribute("aria-live", "polite");
      pending.textContent = "正在接着加载";
      els.viewContent.append(pending);
      more = pending;
    } else if (paging.status === "error") {
      more = createLoadMoreButton("加载失败，点击重试", () => {
        if (mounted && (!ownsChannelMount(mounted) || mounted.more !== more)) return;
        return paging.retry({ preserveChannelList: mounted ? (retain) => preserveChannelMount(mounted, retain) : null });
      }, { auto: false, signal: mounted?.moreLife.signal });
      els.viewContent.append(more);
    } else if ((data.hasMore !== false && Number(data.rawLoaded ?? items.length) < total) || pendingCategoryGroups
      || (mode === "photo" && data.photoView === "collections" && data.collectionPage !== true && items.length < total)) {
      more = createLoadMoreButton(`向下滑动继续加载 ${formatNumber(items.length)} / ${formatNumber(total)}`, () => {
        if (mounted && (!ownsChannelMount(mounted) || mounted.more !== more)) return;
        increaseChannelLimit(48);
        return renderCurrentViewPreservingScroll({ preserveChannelList: mounted ? (retain) => preserveChannelMount(mounted, retain) : null });
      }, { requireScrollIntent: mode === "photo", signal: mounted?.moreLife.signal });
      els.viewContent.append(more);
    }
    if (mounted) {
      mounted.more = more;
      restoreChannelMoreFocus(mounted);
    }
  }

  function photoCatalogDisplayData(mode, data) {
    if (mode !== "photo" || data.photoView !== "collections" || data.collection || data.collectionPage === true) return data;
    const collections = photoCatalogCollections(data.items, data.sort || "count");
    return { ...data, items: collections.slice(0, getChannelLimit()), total: collections.length };
  }

  function channelEpisodeHint(mode, item, index) {
    const detailMode = normalizeChannelMode(item.mediaKind || item.type);
    const scope = channelRenderScope;
    if (!["tv", "anime"].includes(detailMode) || !scope?.guard() || scope.activeUrl !== getActiveUrl()
      || scope.accountScope.owner === "pending" || !isAccountOwnerCurrent(scope.accountScope)
      || channelPageState?.key !== scope.key) return null;
    const data = channelPageState.data;
    const filters = episodeListFilters(item);
    const { seriesKey } = filters;
    const position = index + 1;
    // A consecutive catalog prefix supplies an ordinal; the detail still
    // confirms that ordinal and its two neighbors against the server revision.
    if (!seriesKey || data.seriesKey !== seriesKey || !data.listRevision || data.items?.[index]?.id !== item.id
      || data.rawLoaded !== data.items.length || !Number.isSafeInteger(data.total) || position > data.total) return null;
    const listKey = channelItemsPath(detailMode, 1, filters);
    if (listKey !== channelItemsPath(mode, 1, scope.filters)) return null;
    return { id: item.id, listKey, sourceUrl: scope.activeUrl, accountScope: scope.accountScope, position,
      total: data.total, listRevision: data.listRevision, scannedAt: String(data.scannedAt || "") };
  }

  function createChannelCard(mode, item, options = {}) {
    const { index, isCurrent, watchMembership } = options;
    if (["movie", "media"].includes(mode)) item = normalizeMediaMetadataItem(item, mode);
    const channel = channelConfig(mode);
    const itemType = String(item?.type || "");
    const photoCollection = mode === "photo" && itemType.startsWith("photoCollection");
    const card = document.createElement("button");
    let node = card;
    card.type = "button";
    card.className = `channel-card ${mode}`;
    if (mode === "photo") card.classList.add(photoCollection ? "photo-collection-card" : "photo-album-card");
    card.addEventListener("click", () => {
      if (isCurrent && !isCurrent(node)) return;
      if (photoCollection) {
        updateChannelParams({ photoView: "albums", collection: item.collectionId || item.id, person: "", query: "", sort: "issue", direction: "" },
          { push: true, skipHistory: false, replaceHistory: false });
        return;
      }
      const tvSeriesNavigation = tvSeriesCardNavigation(mode, item);
      if (tvSeriesNavigation) {
        updateChannelParams(
          tvSeriesNavigation,
          { skipHistory: false, replaceHistory: false, push: true }
        );
        return;
      }
      if (mode === "photo" && item.id && showPhotoDetail) {
        showPhotoDetail(item.id, { browseToken: rememberPhotoBrowse(item.id) });
        return;
      }
      if (mode === "manga" && item.id && showMangaDetail) {
        showMangaDetail(item.id);
        return;
      }
      if ((["western", "movie", "tv", "anime", "media"].includes(mode)) && item.id && showMediaDetail) {
        nextEpisodeNavigation = channelEpisodeHint(mode, item, index);
        showMediaDetail(item.id, mediaDetailModeForItem(mode, item));
        return;
      }
      openInLibrary(item.routePath || channel.path);
    });

    const presentation = mediaCardPresentation(mode, item);
    if (presentation) {
      card.classList.add(presentation.episode ? "media-episode-card" : "media-poster-card");
      const frame = document.createElement("div");
      frame.className = "media-card-cover";
      frame.setAttribute("aria-hidden", "true");
      const thumb = document.createElement("div");
      thumb.className = "channel-thumb";
      thumb.textContent = item.coverUrl ? "封面加载中" : "暂无封面";
      if (item.coverUrl) thumb.dataset.imageErrorText = "封面加载失败";
      frame.append(thumb);
      if (item.coverUrl) loadChannelPreviewImage(thumb, absoluteUrl(getActiveUrl(), item.coverUrl), mode, index);
      if (presentation.rating) {
        const rating = document.createElement("span");
        rating.className = "media-poster-rating";
        rating.textContent = presentation.rating;
        frame.append(rating);
      }
      const body = document.createElement("div");
      body.className = "channel-summary";
      const title = document.createElement("strong");
      title.textContent = presentation.title;
      const meta = document.createElement("span");
      meta.className = "media-card-meta";
      meta.textContent = presentation.meta;
      body.append(title, meta);
      card.setAttribute("aria-label", [presentation.title, presentation.meta, presentation.rating ? `评分 ${presentation.rating}` : ""].filter(Boolean).join("，"));
      card.append(frame, body);
      if (!mediaWatchlist || presentation.episode) return card;
      const series = tvSeriesCardNavigation(mode, item);
      const kind = series ? mode === "anime" || item.mediaKind === "anime" ? "anime" : "tv" : "movie";
      const toggle = mediaWatchlist.createToggle({ kind, id: item.id, title: presentation.title,
        seriesKey: series?.seriesKey, category: series?.category }, mediaWatchScope(() => !isCurrent || isCurrent(node)), watchMembership);
      if (!toggle) return card;
      node = document.createElement("article");
      node.className = "media-watch-card";
      node.append(card, toggle);
      return node;
    }

    const thumb = document.createElement("div");
    thumb.className = "channel-thumb";
    thumb.textContent = thumbFallbackText(item.title || channel.label);
    // The image loader replaces the placeholder and applies the source aspect ratio.
    // Keep a stable frame around collection covers; album masonry stays intrinsic.
    const coverFrame = photoCollection ? document.createElement("div") : null;
    if (coverFrame) {
      coverFrame.className = "photo-collection-cover";
      coverFrame.append(thumb);
    }
    const cover = item.coverUrl ? absoluteUrl(getActiveUrl(), item.coverUrl) : "";
    if (cover) loadChannelPreviewImage(thumb, cover, mode, index);

    const body = document.createElement("div");
    body.className = "channel-summary";

    const label = document.createElement("span");
    label.className = "channel-label";
    label.textContent = channelCardLabel(mode, item);

    const title = document.createElement("strong");
    title.textContent = channelCardTitle(mode, item, channel);
    const subtitle = channelCardSubtitle(mode, item);
    const subtitleNode = subtitle ? document.createElement("span") : null;
    if (subtitle) {
      subtitleNode.className = "channel-subtitle";
      subtitleNode.textContent = subtitle;
    }

    const facts = document.createElement("div");
    facts.className = "channel-facts";
    for (const fact of channelFacts(mode, item).filter(Boolean).slice(0, 3)) {
      const node = document.createElement("span");
      node.textContent = fact;
      facts.append(node);
    }

    if (!photoCollection) body.append(label);
    body.append(title);
    if (subtitleNode) body.append(subtitleNode);
    body.append(facts);
    card.append(coverFrame || thumb, body);
    return card;
  }

  function createPhotoMasonryList(items = [], createCard = (item, index) => createChannelCard("photo", item, { index })) {
    const wrap = document.createElement("div");
    wrap.className = "photo-masonry-list";

    const columns = [document.createElement("div"), document.createElement("div")];
    for (const column of columns) {
      column.className = "photo-masonry-column";
      wrap.append(column);
    }

    items.forEach((item, index) => {
      columns[index % columns.length].append(createCard(item, index));
    });
    return wrap;
  }

  function loadChannelPreviewImage(thumb, cover, mode, index = 0) {
    const activeUrl = getActiveUrl();
    if (shouldEagerLoadCover(mode, index) || !("IntersectionObserver" in window)) {
      loadPreviewImage(thumb, cover, { cacheBaseUrl: activeUrl });
      return;
    }

    thumb.dataset.previewUrl = cover;
    thumb.dataset.previewCacheBaseUrl = activeUrl;
    getPreviewImageObserver(mode).observe(thumb);
  }

  function shouldEagerLoadCover(mode, index = 0) {
    const safeIndex = Math.max(0, Number(index) || 0);
    if (mode === "photo") return safeIndex < EAGER_PHOTO_COVER_COUNT;
    return safeIndex < EAGER_CHANNEL_COVER_COUNT;
  }

  function getPreviewImageObserver(mode = "") {
    const key = mode === "photo" ? "photo" : "default";
    const existing = previewImageObservers.get(key);
    if (existing) return existing;
    const observer = new IntersectionObserver((entries) => {
      if (previewImageObservers.get(key) !== observer) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const target = entry.target;
        observer.unobserve(target);
        loadPendingPreviewImage(target);
      }
    }, {
      root: null,
      rootMargin: key === "photo" ? LAZY_PHOTO_PREVIEW_ROOT_MARGIN : LAZY_CHANNEL_PREVIEW_ROOT_MARGIN,
      threshold: 0
    });
    previewImageObservers.set(key, observer);
    return observer;
  }

  function loadPendingPreviewImage(target) {
    const cover = target.dataset.previewUrl || "";
    const cacheBaseUrl = target.dataset.previewCacheBaseUrl || getActiveUrl();
    delete target.dataset.previewUrl;
    delete target.dataset.previewCacheBaseUrl;
    if (!cover || !target.isConnected) return;
    loadPreviewImage(target, cover, { cacheBaseUrl });
  }

  function resetPreviewImageObserver() {
    retireChannelMount();
    for (const observer of previewImageObservers.values()) observer.disconnect();
    previewImageObservers = new Map();
    if (photoDetailImageObserver) {
      photoDetailImageObserver.disconnect();
      photoDetailImageObserver = null;
    }
    photoDetailImageQueue = [];
    activePhotoDetailImageLoads = 0;
    photoDetailStartupImage = null;
    photoDetailImageGeneration += 1;
  }

  function cancelChannelRequest() {
    channelRequestGeneration += 1;
    channelRequestController?.abort();
    channelRequestController = null;
    mediaContinueWatching?.clear();
    retireChannelMount();
  }

  function createChannelQueryRow(channel, query, terms = [], sort = "") {
    const row = document.createElement("div");
    row.className = "channel-query-row";

    const text = document.createElement("span");
    text.textContent = [
      `${channel.label}内搜索：${query}`,
      terms.length > 1 ? `同时包含 ${terms.join(" + ")}` : "",
      sort === "relevance" ? "按相关性排序" : ""
    ].filter(Boolean).join(" · ");

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "清除";
    button.addEventListener("click", () => updateChannelQuery(""));

    row.append(text, button);
    return row;
  }

  function createMangaLibraryActions() {
    const scope = ensureMangaTaskScope();
    const panel = document.createElement("section");
    panel.className = "manga-library-actions";
    const view = { panel, scope, key: channelRenderingKey, open: mangaAddOpen,
      toggle: null, history: null, input: null, submit: null, error: null };
    mangaLibraryActionViews.set(panel, view);

    const head = document.createElement("div");
    head.className = "manga-library-actions-head";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = "漫画书库";
    const hint = document.createElement("span");
    hint.textContent = "支持 smtt6、55comic、jmd9 / 91jmd";
    copy.append(title, hint);

    const toggle = document.createElement("button");
    view.toggle = toggle;
    toggle.type = "button";
    toggle.dataset.mangaAddToggle = "";
    toggle.textContent = mangaAddOpen ? "收起" : mangaJobRunning(mangaAddJob) ? "采集中" : "添加漫画";
    toggle.setAttribute("aria-expanded", String(mangaAddOpen));
    toggle.setAttribute("aria-controls", "mangaAddForm");
    toggle.addEventListener("click", () => {
      if (!isMangaLibraryActionViewCurrent(view)) return;
      mangaAddOpen = !mangaAddOpen;
      syncMangaLibraryActions();
      const current = els.viewContent.querySelector(".manga-library-actions");
      if (!isMangaLibraryActionViewCurrent(mangaLibraryActionViews.get(current))) return;
      const input = mangaAddOpen ? current.querySelector(".manga-add-form input") : null;
      const target = input && !input.disabled ? input : current.querySelector("[data-manga-add-toggle]");
      target?.focus({ preventScroll: true });
    });
    const actions = document.createElement("div");
    actions.className = "manga-library-head-actions";
    const history = document.createElement("button");
    view.history = history;
    history.type = "button";
    history.className = "manga-task-history-toggle";
    history.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 11a9 9 0 1 1 2.7 7M3 5v6h6m3-4v5l3 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    updateMangaTaskHistoryControl(history);
    history.addEventListener("click", () => { if (isMangaLibraryActionViewCurrent(view)) toggleMangaTaskHistory(); });
    actions.append(history, toggle);
    head.append(copy, actions);
    panel.append(head);

    if (!mangaAddOpen) return panel;

    const form = document.createElement("form");
    form.className = "manga-add-form";
    form.id = "mangaAddForm";
    const input = document.createElement("input");
    view.input = input;
    input.type = "url";
    input.setAttribute("aria-label", "漫画作品链接");
    input.required = true;
    input.placeholder = "粘贴漫画作品链接";
    input.value = mangaAddUrl;
    input.disabled = false;
    input.readOnly = mangaJobRunning(mangaAddJob);
    input.addEventListener("input", () => {
      if (!isMangaLibraryActionViewCurrent(view) || input.readOnly) return;
      mangaAddUrl = input.value;
      if (!mangaAddError) return;
      mangaAddError = "";
      panel.querySelector(".manga-operation-error")?.remove();
      view.error = null;
      input.removeAttribute("aria-describedby");
    });
    const submit = document.createElement("button");
    view.submit = submit;
    submit.type = "submit";
    submit.disabled = mangaJobRunning(mangaAddJob);
    submit.textContent = mangaJobRunning(mangaAddJob) ? "采集中" : mangaAddJob?.status === "failed" ? "重新采集" : "开始采集";
    form.append(input, submit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!isMangaLibraryActionViewCurrent(view) || mangaJobRunning(mangaAddJob)) return;
      input.focus({ preventScroll: true });
      void startMangaAdd(input.value);
    });
    panel.append(form);

    patchMangaLibraryActions(view);
    return panel;
  }

  function isMangaLibraryActionViewCurrent(view) {
    return Boolean(view && view.key === channelRenderingKey && isMangaTaskScopeCurrent(view.scope)
      && view.panel.isConnected && els.viewContent.querySelector(".manga-library-actions") === view.panel
      && (!els.contentPanel || els.contentPanel.dataset.view === "channel" && els.contentPanel.dataset.channelMode === "manga"));
  }

  function patchMangaLibraryActions(view) {
    view.toggle.textContent = mangaAddOpen ? "收起" : mangaJobRunning(mangaAddJob) ? "采集中" : "添加漫画";
    view.toggle.setAttribute("aria-expanded", String(mangaAddOpen));
    updateMangaTaskHistoryControl(view.history);
    const input = view.input;
    if (!input) return;
    if (input.value !== mangaAddUrl) input.value = mangaAddUrl;
    input.readOnly = mangaJobRunning(mangaAddJob);
    view.submit.disabled = mangaJobRunning(mangaAddJob);
    view.submit.textContent = mangaJobRunning(mangaAddJob) ? "采集中" : mangaAddJob?.status === "failed" ? "重新采集" : "开始采集";
    if (mangaAddError) {
      if (!view.error) {
        view.error = document.createElement("p");
        view.error.className = "manga-operation-error";
        view.error.id = "mangaAddError";
        view.error.setAttribute("role", "alert");
        view.error.setAttribute("aria-atomic", "true");
        view.panel.append(view.error);
      }
      if (view.error.textContent !== mangaAddError) view.error.textContent = mangaAddError;
      input.setAttribute("aria-describedby", view.error.id);
    } else {
      view.error?.remove();
      view.error = null;
      input.removeAttribute("aria-describedby");
    }
  }

  function retainMangaLibraryActions() {
    const panel = els.viewContent.querySelector(".manga-library-actions");
    const view = mangaLibraryActionViews.get(panel);
    if (!isMangaLibraryActionViewCurrent(view) || view.open !== mangaAddOpen) return false;
    patchMangaLibraryActions(view);
    for (const sibling of [...els.viewContent.children]) if (sibling !== panel) sibling.remove();
    return true;
  }

  async function startMangaAdd(url) {
    const scope = ensureMangaTaskScope();
    const value = String(url || "").trim();
    if (!value || mangaJobRunning(mangaAddJob)) return;
    const generation = ++mangaAddGeneration;
    mangaAddOpen = true;
    mangaAddUrl = value;
    mangaAddError = "";
    mangaAddJob = { status: "starting", message: "正在启动采集", progressPercent: 1 };
    syncMangaLibraryActions();
    try {
      const result = await fetchJson(scope.activeUrl, "/api/manga/add", {
        method: "POST",
        accountScope: scope.accountScope,
        body: { url: value },
        timeoutMs: 22000
      });
      if (!isMangaTaskScopeCurrent(scope) || generation !== mangaAddGeneration) return;
      const changed = updateMangaAddState(mergeMangaTaskJob(result.job || { status: "running", message: "正在读取远程目录" }));
      if (mangaJobRunning(mangaAddJob) && mangaAddJob.id) void watchMangaAdd(mangaAddJob.id, generation, scope);
      if (changed) await refreshMangaLibrary();
    } catch (error) {
      if (!isMangaTaskScopeCurrent(scope) || generation !== mangaAddGeneration) return;
      updateMangaAddState({ status: "failed", message: error.message || "漫画采集启动失败" });
    }
  }

  function syncMangaLibraryActions() {
    const current = els.viewContent.querySelector(".manga-library-actions");
    const view = mangaLibraryActionViews.get(current);
    if (!isMangaLibraryActionViewCurrent(view)) return false;
    if (view.open === mangaAddOpen) {
      patchMangaLibraryActions(view);
      return true;
    }
    const restoreCloseFocus = view.open && !mangaAddOpen && current.contains(document.activeElement);
    const next = createMangaLibraryActions();
    current.replaceWith(next);
    const nextView = mangaLibraryActionViews.get(next);
    if (restoreCloseFocus && isMangaLibraryActionViewCurrent(nextView)) nextView.toggle.focus({ preventScroll: true });
    return true;
  }

  function updateMangaAddState(job) {
    const previous = mangaAddJob;
    const controlsChanged = previous?.status !== job.status || previous?.id !== job.id;
    const libraryChanged = Boolean(job.comicAvailable && !previous?.comicAvailable)
      || (mangaJobRunning(previous) && !mangaJobRunning(job));
    mangaAddJob = job;
    if (job.status === "complete" && controlsChanged) {
      mangaAddOpen = false;
      mangaAddUrl = "";
      mangaAddError = "";
      if (mangaJobRunning(previous) && mangaTaskNotice?.jobId !== job.id) showMangaTaskNotice(job);
    } else if (job.status === "failed" && controlsChanged) {
      mangaAddError = job.message || "漫画采集失败";
    }
    if (controlsChanged) syncMangaLibraryActions();
    syncMangaTaskManager();
    return libraryChanged;
  }

  function watchMangaAdd(jobId, generation = mangaAddGeneration, scope = ensureMangaTaskScope()) {
    if (!isMangaTaskScopeCurrent(scope)) return Promise.resolve(null);
    if (mangaAddPoll?.jobId === jobId && mangaAddPoll.generation === generation && mangaAddPoll.scope === scope) return mangaAddPoll.promise;
    const poll = { jobId, generation, scope, promise: null };
    const isCurrent = () => isMangaTaskScopeCurrent(scope) && generation === mangaAddGeneration && mangaAddJob?.id === jobId;
    const isRunning = () => isCurrent() && mangaJobRunning(mangaAddJob);
    mangaAddPoll = poll;
    poll.promise = (async () => {
      while (isRunning()) {
        const data = await readRunningMangaJob(scope, `/api/manga/jobs/${encodeURIComponent(jobId)}`, isRunning, () => {
          poll.readInterrupted = true;
          syncMangaTaskManager();
        });
        if (!data || !isRunning()) break;
        poll.readInterrupted = false;
        const changed = updateMangaAddState(mergeMangaTaskJob(data.job || mangaAddJob));
        if (changed) await refreshMangaLibrary();
      }
      return mangaAddJob;
    })().catch((error) => {
      if (!isCurrent() || !mangaJobRunning(mangaAddJob)) return mangaAddJob;
      updateMangaAddState(mergeMangaTaskJob({ ...mangaAddJob, status: "failed", message: error.message || "漫画采集状态读取失败" }));
      return mangaAddJob;
    }).finally(() => { if (mangaAddPoll === poll) mangaAddPoll = null; });
    return poll.promise;
  }

  async function refreshMangaLibrary() {
    channelPageState = null;
    if (els.viewContent.querySelector("[data-manga-task-manager]")) {
      const panel = els.viewContent.querySelector(".manga-library-actions");
      const view = mangaLibraryActionViews.get(panel);
      const preserveMangaLibraryActions = isMangaLibraryActionViewCurrent(view) && view.open === mangaAddOpen;
      await renderCurrentViewPreservingScroll({ preserveMangaLibraryActions });
    }
  }

  function mergeMangaTaskJob(job = {}) {
    const jobId = String(job.id || "").trim();
    if (!jobId) return job;
    const index = mangaTaskJobs.findIndex((item) => String(item.id || "") === jobId);
    const previous = index >= 0 ? mangaTaskJobs[index] : null;
    const merged = mergeMangaTaskState(previous, job);
    if (index >= 0) mangaTaskJobs.splice(index, 1, merged);
    else mangaTaskJobs.unshift(merged);
    mangaTaskJobs.sort((a, b) => Number(mangaJobRunning(b)) - Number(mangaJobRunning(a)) || compareMangaTaskRecency(a, b));
    mangaTaskJobs = mangaTaskJobs.slice(0, 12);
    rememberMangaUpdateJob(merged);
    if (mangaJobRunning(previous) && merged.status === "complete") showMangaTaskNotice(merged);
    return merged;
  }

  function rememberMangaUpdateJob(job = {}) {
    const mangaId = String(job.comicId || "");
    if (!mangaId) return job;
    const current = mergeMangaTaskState(mangaUpdateJobs.get(mangaId), job);
    mangaUpdateJobs.set(mangaId, current);
    return current;
  }

  function showMangaTaskNotice(job = {}) {
    const chapterStats = mangaJobChapterStats(job);
    mangaTaskNotice = {
      jobId: String(job.id || ""),
      comicId: String(job.comicId || ""),
      kind: String(job.kind || ""),
      title: String(job.title || "漫画").trim() || "漫画",
      message: job.kind === "update" && job.pendingChapters === 0
        ? `已是最新 · 已缓存 ${formatNumber(chapterStats.completed)} 章`
        : chapterStats.total > 0 ? `已完成 ${formatNumber(chapterStats.completed)} 章` : mangaJobMessage(job)
    };
    window.clearTimeout(mangaTaskNoticeTimer);
    mangaTaskNoticeTimer = window.setTimeout(() => {
      mangaTaskNotice = null;
      mangaTaskNoticeTimer = 0;
      els.viewContent.querySelectorAll("[data-manga-completion-notice]").forEach((node) => node.remove());
      syncMangaTaskManager();
    }, 5200);
    syncMangaTaskManager();
    syncMangaDetailCompletionNotice();
  }

  function createMangaCompletionNotice() {
    const notice = document.createElement("aside");
    notice.className = "manga-task-notice";
    notice.dataset.mangaCompletionNotice = "";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-atomic", "true");
    const mark = document.createElement("i");
    mark.textContent = "✓";
    mark.setAttribute("aria-hidden", "true");
    const noticeCopy = document.createElement("span");
    const noticeTitle = document.createElement("strong");
    const action = mangaTaskNotice?.kind === "update" ? "更新完成" : "下载完成";
    noticeTitle.textContent = `《${mangaTaskNotice?.title || "漫画"}》${action}`;
    const noticeMeta = document.createElement("small");
    noticeMeta.textContent = mangaTaskNotice?.message || "任务已完成";
    noticeCopy.append(noticeTitle, noticeMeta);
    notice.append(mark, noticeCopy);
    return notice;
  }

  function mangaTaskNoticeMatchesComic(comic = {}) {
    if (!mangaTaskNotice) return false;
    const comicId = String(comic.id || "");
    const currentJob = mangaUpdateJobs.get(comicId);
    if (mangaJobRunning(currentJob) || (currentJob?.id && currentJob.id !== mangaTaskNotice.jobId)) return false;
    if (mangaTaskNotice.comicId) return mangaTaskNotice.comicId === comicId;
    return String(comic.title || "").trim() === mangaTaskNotice.title;
  }

  function syncMangaDetailCompletionNotice() {
    const panel = els.viewContent.querySelector(".manga-detail-summary");
    const slot = panel?.querySelector(".manga-job-slot");
    if (!panel || !slot || !mangaTaskNoticeMatchesComic({ id: panel.dataset.mangaId })) return;
    slot.querySelector("[data-manga-completion-notice]")?.remove();
    slot.append(createMangaCompletionNotice());
  }

  function mangaTaskDisplayJobs() {
    return selectMangaTaskDisplayJobs(mangaTaskJobs, mangaAddJob, 6);
  }

  function updateMangaTaskHistoryControl(button) {
    button.setAttribute("aria-label", mangaTaskHistoryOpen ? "收起下载记录" : "下载记录");
    button.setAttribute("aria-expanded", String(mangaTaskHistoryOpen));
    button.title = mangaTaskHistoryOpen ? "收起下载记录" : "下载与更新记录";
  }

  function toggleMangaTaskHistory() {
    const scope = ensureMangaTaskScope();
    mangaTaskHistoryOpen = !mangaTaskHistoryOpen;
    syncMangaTaskManager();
    if (!mangaTaskHistoryOpen) {
      els.viewContent.querySelector(".manga-task-history-toggle")?.focus({ preventScroll: true });
      return;
    }
    void refreshMangaTaskJobs(scope).then(refreshMangaLibraryAfterTaskChange);
  }

  function createMangaTaskManager() {
    const scope = ensureMangaTaskScope();
    const panel = document.createElement("section");
    panel.className = "manga-task-manager";
    panel.dataset.mangaTaskManager = "";
    mangaTaskManagerScopes.set(panel, scope);
    const jobs = mangaTaskDisplayJobs();
    const running = jobs.filter(mangaJobRunning).length;
    const failed = jobs.filter((job) => job.status === "failed").length;
    const finished = jobs.filter((job) => !mangaJobRunning(job)).length;
    const connectionError = Boolean(mangaTaskError);
    const hasAttention = running > 0 || failed > 0;
    panel.hidden = !mangaTaskHistoryOpen && !hasAttention && !mangaTaskNotice && !connectionError && !mangaTaskActionError;
    panel.classList.toggle("is-idle", !hasAttention && !mangaTaskHistoryOpen);
    panel.classList.toggle("has-notice", Boolean(mangaTaskNotice));

    // Completion is a temporary acknowledgement, not a permanent empty panel.
    if (!mangaTaskHistoryOpen && !hasAttention && !connectionError && !mangaTaskActionError && mangaTaskNotice) {
      panel.append(createMangaCompletionNotice());
      return panel;
    }

    const head = document.createElement("div");
    head.className = "manga-task-manager-head";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = "下载与更新";
    const meta = document.createElement("span");
    meta.textContent = connectionError
      ? "显示上次任务状态"
      : running ? `${formatNumber(running)} 个任务进行中` : failed ? `${formatNumber(failed)} 个任务需要处理` : "暂无进行中任务";
    copy.append(title, meta);
    const indicator = document.createElement("button");
    indicator.type = "button";
    indicator.dataset.mangaTaskAction = "history";
    indicator.className = `manga-task-manager-indicator${running && !connectionError ? " is-running" : ""}`;
    indicator.textContent = connectionError ? "连接中断" : mangaTaskHistoryOpen ? "收起记录" : running ? "查看全部" : "任务记录";
    indicator.disabled = connectionError;
    indicator.setAttribute("aria-expanded", mangaTaskHistoryOpen ? "true" : "false");
    indicator.addEventListener("click", toggleMangaTaskHistory);
    if (connectionError || (failed && !running)) indicator.classList.add("has-failure");
    const headActions = document.createElement("div");
    headActions.className = "manga-task-manager-actions";
    headActions.append(indicator);
    if (mangaTaskHistoryOpen && finished > 0) {
      const clear = document.createElement("button");
      clear.type = "button";
      clear.dataset.mangaTaskAction = "clear";
      clear.className = "manga-task-clear";
      clear.textContent = mangaTaskClearing ? "清理中" : "清理记录";
      clear.disabled = mangaTaskClearing || connectionError;
      clear.addEventListener("click", () => void clearFinishedMangaTaskHistory());
      headActions.append(clear);
    }
    head.append(copy, headActions);
    panel.append(head);

    if (mangaTaskActionError) {
      const error = document.createElement("p");
      error.className = "manga-operation-error";
      error.textContent = mangaTaskActionError;
      panel.append(error);
    }

    if (!mangaTaskLoaded && !jobs.length) {
      const loading = document.createElement("div");
      loading.className = "manga-task-manager-empty";
      loading.textContent = "正在读取下载任务";
      panel.append(loading);
      return panel;
    }

    if (mangaTaskError && !jobs.length) {
      panel.append(createMangaTaskConnectionNotice());
      return panel;
    }

    if (!jobs.length) {
      if (mangaTaskHistoryOpen) {
        const empty = document.createElement("div");
        empty.className = "manga-task-manager-empty";
        empty.textContent = "暂无下载与更新记录";
        panel.append(empty);
      }
      return panel;
    }

    if (mangaTaskNotice) {
      panel.append(createMangaCompletionNotice());
    }

    const list = document.createElement("div");
    list.className = "manga-task-list";
    const attentionJobs = jobs.filter((job) => mangaJobRunning(job) || job.status === "failed");
    const visibleJobs = mangaTaskHistoryOpen
      ? jobs
      : attentionJobs;
    visibleJobs.forEach((job) => list.append(createMangaTaskCard(job, {
      compact: !mangaTaskHistoryOpen && !mangaJobRunning(job) && job.status !== "failed"
    })));
    if (mangaTaskError) panel.append(createMangaTaskConnectionNotice());
    if (visibleJobs.length) panel.append(list);
    return panel;
  }

  function createMangaTaskConnectionNotice() {
    const scope = ensureMangaTaskScope();
    const notice = document.createElement("aside");
    notice.className = "manga-task-connection";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = "电脑端暂时未连接";
    const detail = document.createElement("span");
    detail.textContent = "当前显示上次任务状态";
    copy.append(title, detail);
    const retry = document.createElement("button");
    retry.type = "button";
    retry.dataset.mangaTaskAction = "connect";
    retry.textContent = "重试";
    retry.addEventListener("click", async () => {
      if (!isMangaTaskScopeCurrent(scope)) return;
      retry.disabled = true;
      retry.textContent = "连接中";
      await refreshMangaLibraryAfterTaskChange(await refreshMangaTaskJobs(scope));
    });
    notice.append(copy, retry);
    return notice;
  }

  function createMangaTaskCard(job = {}, options = {}) {
    const scope = ensureMangaTaskScope();
    const card = document.createElement("article");
    card.className = `manga-task-card is-${String(job.status || "idle")}${options.compact ? " is-compact" : ""}`;
    card.dataset.mangaTaskId = String(job.id || "");

    const head = document.createElement("div");
    head.className = "manga-task-card-head";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = job.title || job.currentChapterTitle || "漫画任务";
    const meta = document.createElement("span");
    meta.textContent = options.compact
      ? [mangaJobMessage(job), Number(job.totalChapters || 0) > 0 ? `${formatNumber(job.totalChapters)} 章` : ""].filter(Boolean).join(" · ")
      : [job.kind === "add" ? "新增采集" : "增量更新", job.site].filter(Boolean).join(" · ");
    copy.append(title, meta);
    head.append(copy);

    const actions = document.createElement("div");
    actions.className = "manga-task-card-actions";
    if (job.comicAvailable && job.comicId) {
      const open = document.createElement("button");
      open.type = "button";
      open.dataset.mangaTaskAction = "open";
      open.textContent = "书页";
      open.addEventListener("click", () => showMangaDetail?.(job.comicId));
      actions.append(open);
    }
    if (job.status === "failed" && job.id && !job.retryJobId) {
      const retrying = mangaTaskRetrying.has(String(job.id));
      const retry = document.createElement("button");
      retry.type = "button";
      retry.dataset.mangaTaskAction = "retry";
      retry.className = "primary";
      retry.textContent = retrying ? "重试中" : "重试";
      retry.disabled = retrying || mangaTaskClearing;
      retry.addEventListener("click", () => { if (isMangaTaskScopeCurrent(scope)) void retryMangaTask(job); });
      actions.append(retry);
    }
    if (actions.childElementCount) head.append(actions);

    card.append(head);
    if (!options.compact) card.append(createMangaJobProgress(job));
    const actionError = mangaTaskActionErrors.get(String(job.id || ""));
    if (actionError) {
      const error = document.createElement("p");
      error.className = "manga-operation-error";
      error.textContent = actionError;
      card.append(error);
    }
    return card;
  }

  async function retryMangaTask(job = {}) {
    const scope = ensureMangaTaskScope();
    const jobId = String(job.id || "").trim();
    const previous = mangaTaskJobs.find(item => String(item.id || "") === jobId);
    if (!jobId || job.status !== "failed" || job.retryJobId || previous?.retryJobId || mangaTaskRetrying.has(jobId)) return;
    mangaTaskRetrying.add(jobId);
    mangaTaskActionErrors.delete(jobId);
    mangaTaskActionError = "";
    syncMangaTaskManager();
    try {
      const result = await fetchJson(scope.activeUrl, `/api/manga/jobs/${encodeURIComponent(jobId)}/retry`, {
        method: "POST",
        accountScope: scope.accountScope,
        timeoutMs: 22000
      });
      if (!isMangaTaskScopeCurrent(scope)) return;
      const next = result?.job;
      if (!next?.id) throw new Error("未收到重试结果，请刷新查看任务");
      if (next.id !== jobId) {
        const original = mangaTaskJobs.find(item => String(item.id || "") === jobId);
        if (original) original.retryJobId = next.id;
      }
      mergeMangaTaskJob(next);
      if (mangaAddJob?.id === jobId) {
        const generation = ++mangaAddGeneration;
        updateMangaAddState(next);
        if (mangaJobRunning(next) && next.id) void watchMangaAdd(next.id, generation, scope);
      }
      syncMangaTaskManager();
      ensureMangaTaskMonitor();
    } catch (error) {
      if (isMangaTaskScopeCurrent(scope)) mangaTaskActionErrors.set(jobId, error.message || "漫画任务重试失败");
    } finally {
      if (isMangaTaskScopeCurrent(scope)) {
        mangaTaskRetrying.delete(jobId);
        syncMangaTaskManager();
      }
    }
  }

  async function clearFinishedMangaTaskHistory() {
    const scope = ensureMangaTaskScope();
    if (mangaTaskClearing) return;
    const finishedCount = mangaTaskJobs.filter((job) => !mangaJobRunning(job)).length;
    if (!finishedCount) return;
    const runningCount = mangaTaskJobs.filter(mangaJobRunning).length;
    const confirmed = await requestConfirmation({
      title: "清理漫画任务记录",
      message: runningCount
        ? `将清理 ${formatNumber(finishedCount)} 条已结束记录，${formatNumber(runningCount)} 个进行中任务会继续保留。漫画文件不会被删除。`
        : `将清理 ${formatNumber(finishedCount)} 条已结束记录，漫画文件不会被删除。`,
      confirmLabel: "清理记录",
      danger: false
    });
    if (!confirmed || !isMangaTaskScopeCurrent(scope)) return;
    mangaTaskListGeneration += 1;
    mangaTaskClearing = true;
    mangaTaskActionError = "";
    syncMangaTaskManager();
    try {
      await fetchJson(scope.activeUrl, "/api/manga/jobs/history", {
        method: "DELETE",
        accountScope: scope.accountScope,
        timeoutMs: 12000
      });
      if (!isMangaTaskScopeCurrent(scope)) return;
      mangaTaskJobs = mangaTaskJobs.filter(mangaJobRunning);
      if (mangaAddJob && !mangaJobRunning(mangaAddJob)) mangaAddJob = null;
      for (const [mangaId, update] of mangaUpdateJobs) {
        if (!mangaJobRunning(update)) mangaUpdateJobs.delete(mangaId);
      }
      mangaTaskActionErrors.clear();
      if (!mangaTaskJobs.length) mangaTaskHistoryOpen = false;
    } catch (error) {
      if (isMangaTaskScopeCurrent(scope)) mangaTaskActionError = error.message || "漫画任务记录清理失败";
      return;
    } finally {
      if (isMangaTaskScopeCurrent(scope)) {
        mangaTaskClearing = false;
        syncMangaTaskManager();
      }
    }
    await refreshMangaLibraryAfterTaskChange(await refreshMangaTaskJobs(scope));
  }

  function syncMangaTaskManager() {
    els.viewContent.querySelectorAll(".manga-task-history-toggle").forEach(updateMangaTaskHistoryControl);
    const current = els.viewContent.querySelector("[data-manga-task-manager]");
    if (!current) return false;
    const scope = mangaTaskManagerScopes.get(current);
    const active = document.activeElement;
    const focused = isMangaTaskScopeCurrent(scope) && current.isConnected && current.contains(active)
      && active.matches?.("button[data-manga-task-action]") ? active : null;
    const action = focused?.dataset.mangaTaskAction;
    const taskId = focused?.closest("[data-manga-task-id]")?.dataset.mangaTaskId || "";
    const next = createMangaTaskManager();
    current.replaceWith(next);
    if (focused && isMangaTaskScopeCurrent(scope) && mangaTaskManagerScopes.get(next) === scope
      && next.isConnected && els.viewContent.querySelector("[data-manga-task-manager]") === next) {
      let target = [...next.querySelectorAll("button[data-manga-task-action]")].find((button) =>
        button.dataset.mangaTaskAction === action && !button.disabled
        && (button.closest("[data-manga-task-id]")?.dataset.mangaTaskId || "") === taskId);
      if (!target || target.closest("[hidden]")) target = els.viewContent.querySelector(".manga-task-history-toggle");
      if (target?.isConnected && !target.disabled && els.viewContent.contains(target)) target.focus({ preventScroll: true });
    }
    return true;
  }

  async function refreshMangaTaskJobs(scope = ensureMangaTaskScope()) {
    if (!isMangaTaskScopeCurrent(scope) || mangaTaskClearing) return false;
    const generation = ++mangaTaskListGeneration;
    const ownsRead = () => isMangaTaskScopeCurrent(scope) && generation === mangaTaskListGeneration && !mangaTaskClearing;
    const requestedIds = new Set(mangaTaskJobs.map((job) => String(job.id || "")));
    let data;
    try {
      data = await fetchJson(scope.activeUrl, "/api/manga/jobs?limit=12", { timeoutMs: 12000, accountScope: scope.accountScope });
    } catch (error) {
      if (!ownsRead()) return false;
      mangaTaskLoaded = true;
      mangaTaskError = error.message || "漫画任务读取失败";
      syncMangaTaskManager();
      return false;
    }
    if (!ownsRead()) return false;
    const incoming = Array.isArray(data.jobs) ? data.jobs : [];
    const incomingIds = new Set(incoming.map((job) => String(job.id || "")));
    let settled = false;
    mangaTaskLoaded = true;
    mangaTaskError = "";
    for (const job of incoming) {
      const previous = mangaTaskJobs.find((item) => String(item.id || "") === String(job.id || ""));
      const merged = mergeMangaTaskJob(job);
      if ((mangaJobRunning(previous) && !mangaJobRunning(merged)) || (merged.comicAvailable && !previous?.comicAvailable)) settled = true;
      if (merged.id && merged.id === mangaAddJob?.id) updateMangaAddState(merged);
    }
    // Keep tasks created while this request was in flight, but honor removed history.
    mangaTaskJobs = mangaTaskJobs.filter((job) => incomingIds.has(String(job.id || "")) || !requestedIds.has(String(job.id || "")));
    syncMangaTaskManager();
    return settled;
  }

  async function refreshMangaLibraryAfterTaskChange(changed) {
    if (changed && els.viewContent.querySelector("[data-manga-task-manager]")) await refreshMangaLibrary();
  }

  function ensureMangaTaskMonitor() {
    const scope = ensureMangaTaskScope();
    if (mangaTaskMonitor) return mangaTaskMonitor;
    const monitor = (async () => {
      while (isMangaTaskScopeCurrent(scope) && els.viewContent.querySelector("[data-manga-task-manager]")) {
        const shouldRefreshLibrary = await refreshMangaTaskJobs(scope);
        if (!isMangaTaskScopeCurrent(scope)) return;
        await refreshMangaLibraryAfterTaskChange(shouldRefreshLibrary);
        if (!isMangaTaskScopeCurrent(scope)) return;
        const delay = mangaTaskMonitorDelayMs(mangaTaskJobs, {
          connectionError: Boolean(mangaTaskError),
          hidden: document.visibilityState === "hidden"
        });
        await new Promise((resolve) => window.setTimeout(resolve, delay));
      }
    })().finally(() => { if (mangaTaskMonitor === monitor) mangaTaskMonitor = null; });
    mangaTaskMonitor = monitor;
    return monitor;
  }

  function mangaPollDelay(delay = MANGA_JOB_POLL_MS) {
    return new Promise(resolve => window.setTimeout(resolve, delay));
  }

  async function readRunningMangaJob(scope, path, isRunning, showRetry) {
    let delay = MANGA_JOB_POLL_MS;
    while (isRunning()) {
      await mangaPollDelay(delay);
      if (!isRunning()) break;
      try {
        return await fetchJson(scope.activeUrl, path, { timeoutMs: 12000, accountScope: scope.accountScope });
      } catch (error) {
        if (!isRunning()) break;
        const status = Number(error?.status || error?.statusCode || 0);
        if (status && status !== 408 && status !== 429 && status < 500) throw error;
        if (delay === MANGA_JOB_POLL_MS) showRetry();
        delay = MANGA_JOB_RETRY_MS;
      }
    }
    return null;
  }

  function mangaJobRunning(job) {
    return ["starting", "running"].includes(String(job?.status || ""));
  }

  function mangaJobMessage(job = {}) {
    if (mangaJobRunning(job)) {
      const updatePoll = mangaUpdatePolls.get(String(job.comicId || ""));
      if ((mangaAddPoll?.readInterrupted && mangaAddPoll.jobId === job.id)
        || (updatePoll?.readInterrupted && updatePoll.interruptedJobId === job.id)) {
        return "状态暂时无法读取，正在重试。";
      }
    }
    if (job.message) return String(job.message);
    if (job.status === "starting") return "正在启动";
    if (job.status === "running") return "正在处理章节";
    if (job.status === "complete") return "处理完成";
    if (job.status === "failed") return "处理失败";
    return "等待开始";
  }

  function createMangaJobProgress(job = {}) {
    const wrap = document.createElement("div");
    wrap.className = `manga-job-progress is-${String(job.status || "idle")}`;
    wrap.setAttribute("role", "status");
    const percent = Math.max(0, Math.min(100, Number(job.progressPercent || (job.status === "complete" ? 100 : 0))));
    const chapterStats = mangaJobChapterStats(job);
    const hasChapterTotal = job.totalChapters !== null && job.totalChapters !== undefined;

    const head = document.createElement("div");
    head.className = "manga-job-progress-head";
    const label = document.createElement("strong");
    label.textContent = mangaJobMessage(job);
    const value = document.createElement("span");
    value.textContent = `${Math.round(percent)}%`;
    head.append(label, value);

    const track = document.createElement("div");
    track.className = "manga-job-progress-track";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", String(Math.round(percent)));
    const fill = document.createElement("i");
    fill.style.width = `${percent}%`;
    track.append(fill);

    const meta = document.createElement("div");
    meta.className = "manga-job-progress-meta";
    for (const text of [
      hasChapterTotal ? `目录 ${formatNumber(job.totalChapters)} 章` : "",
      hasChapterTotal ? `已完成 ${formatNumber(chapterStats.completed)} 章` : "",
      hasChapterTotal ? `剩余 ${formatNumber(chapterStats.remaining)} 章` : "",
      Number(job.totalImages || 0) > 0 ? `本章 ${formatNumber(job.completedImages || 0)}/${formatNumber(job.totalImages)} 张` : "",
      Number(job.downloadedBytes || 0) > 0 ? formatBytes(job.downloadedBytes) : ""
    ].filter(Boolean)) {
      const item = document.createElement("span");
      item.textContent = text;
      meta.append(item);
    }

    wrap.append(head, track);
    if (job.currentChapterTitle) {
      const current = document.createElement("span");
      current.className = "manga-job-current";
      current.textContent = job.currentChapterTitle;
      wrap.append(current);
    }
    if (meta.childElementCount) wrap.append(meta);
    return wrap;
  }

  function channelCardLabel(mode, item) {
    if (mode === "photo" && item.type === "photoCollection") return [item.category, item.rootLabel].filter(Boolean).join(" · ") || "合集";
    if (mode === "manga") return [item.category, chapterProgressText(item)].filter(Boolean).join(" · ") || "漫画";
    if (mode === "photo") return [item.photoSite || item.category, item.personName, item.photoRegion === "western" ? item.archiveDate : ""].filter(Boolean).join(" · ") || "套图";
    if (mode === "media" && item.type === "tvSeries") return ["电视剧", item.category, item.year].filter(Boolean).join(" · ");
    if (mode === "media" && item.type === "movie") return ["电影", item.category, item.year].filter(Boolean).join(" · ");
    if (mode === "media" && item.type === "tv") return [item.tvSeries?.title || item.seriesName, item.category].filter(Boolean).slice(0, 2).join(" · ") || "电视剧";
    if (mode === "tv" && item.type === "tvSeries") return [item.category, item.year].filter(Boolean).join(" · ") || "电视剧";
    if (mode === "tv") return [item.tvSeries?.title, item.seriesName].filter(Boolean).slice(0, 1).join(" · ") || "电视剧";
    return [item.category, item.seriesName || item.personName].filter(Boolean).join(" · ") || channelConfig(mode).label;
  }

  function channelCardTitle(mode, item, channel) {
    if (mode === "photo" && item.type !== "photoCollection") return photoAlbumCardTitle(item);
    if (mode === "media" && item.type === "tv") return tvEpisodeTitle(item);
    if (mode === "tv" && item.type !== "tvSeries") return tvEpisodeTitle(item);
    return item.title || channel.label;
  }

  function channelCardSubtitle(mode, item) {
    if (mode === "media" && item.type === "tv") return tvEpisodeFileLabel(item);
    if (mode === "tv" && item.type !== "tvSeries") return tvEpisodeFileLabel(item);
    return "";
  }

  function tvEpisodeTitle(item = {}) {
    const match = String(item.title || "").match(/S(\d{1,2})E(\d{1,3})/i);
    if (!match) return item.title || "播放";
    const season = Number(match[1] || 0);
    const episode = Number(match[2] || 0);
    if (season > 1) return `第 ${season} 季 第 ${episode} 集`;
    return `第 ${episode} 集`;
  }

  function tvEpisodeFileLabel(item = {}) {
    return String(item.title || "").replace(/\s+/g, " ").trim();
  }

  function photoAlbumCardTitle(item = {}) {
    const raw = String(item.title || "").replace(/\s+/g, " ").trim();
    const person = String(item.personName || "").replace(/[[\]]/g, "").trim();
    if (item.photoRegion === "western" || !raw || !person) return raw || "套图";
    return raw
      .replace(new RegExp(`^${escapeRegExp(person)}\\s*[–—-]\\s*`, "i"), "")
      .replace(new RegExp(`^${escapeRegExp(person)}\\s+`, "i"), "")
      .trim() || raw;
  }

  function escapeRegExp(value) {
    return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function channelFacts(mode, item) {
    if (mode === "manga") {
      return [
        item.chapterCount !== null ? `${formatNumber(item.chapterCount)} 话` : "",
        item.imageCount !== null ? `${formatNumber(item.imageCount)} 张` : "",
        formatDate(item.updatedAt)
      ];
    }
    if (mode === "photo") {
      const match = channelSearchMatchText(item);
      if (item.type === "photoCollection") {
        return [
          match,
          item.albumCount !== null ? `${formatNumber(item.albumCount)} 期` : "",
          Number(item.imageCount || 0) > 0 ? `${formatNumber(item.imageCount)} 张` : "",
          formatBytes(item.size)
        ];
      }
      return [
        match,
        item.ext ? item.ext.toUpperCase() : "",
        formatBytes(item.size),
        formatDate(item.updatedAt)
      ];
    }
    if (mode === "tv" && item.type === "tvSeries") {
      return [
        item.chapterCount !== null ? `${formatNumber(item.chapterCount)} 集` : "",
        item.rating ? `豆瓣 ${Number(item.rating).toFixed(1)}` : "",
        formatBytes(item.size)
      ];
    }
    if (mode === "media" && item.type === "tvSeries") {
      return [
        item.chapterCount !== null ? `${formatNumber(item.chapterCount)} 集` : "",
        item.rating ? `豆瓣 ${Number(item.rating).toFixed(1)}` : "",
        formatBytes(item.size)
      ];
    }
    if (mode === "media" && item.type === "movie") {
      return [
        item.rating ? `豆瓣 ${Number(item.rating).toFixed(1)}` : "",
        item.year || "",
        formatBytes(item.size)
      ];
    }
    return [
      item.ext ? item.ext.toUpperCase() : "",
      formatBytes(item.size),
      formatDate(item.updatedAt)
    ];
  }

  function channelSearchMatchText(item = {}) {
    const labels = {
      title: "标题",
      person: "人物",
      collection: "合集",
      category: "分类",
      folder: "文件夹",
      metadata: "资料"
    };
    const fields = (Array.isArray(item.matchFields) ? item.matchFields : []).map((field) => labels[field]).filter(Boolean);
    return fields.length ? `匹配 ${fields.slice(0, 2).join("/")}` : "";
  }

  function chapterProgressText(item) {
    if (item.doneChapterCount === null || item.chapterCount === null) return "";
    return `${formatNumber(item.doneChapterCount)}/${formatNumber(item.chapterCount)} 话`;
  }

  function thumbFallbackText(value) {
    return String(value || "?").trim().slice(0, 2) || "?";
  }

  function channelItemsPath(mode, limit, filters = {}, offset = 0, collectionPage = filters.collectionPage) {
    const text = String(filters.query || "").trim();
    const mediaMode = ["movie", "tv", "anime", "media"].includes(mode);
    const mediaSort = normalizeChannelSort(filters.sort || (text ? "relevance" : "updated"));
    const params = new URLSearchParams({
      mode: mode === "anime" ? "media" : mode,
      limit: String(limit),
      offset: String(Math.max(0, Number(offset || 0))),
      sort: mediaMode ? (!text && mediaSort === "relevance" ? "updated" : mediaSort)
        : text ? "relevance" : normalizeChannelSort(filters.sort)
    });
    if (mode === "anime") params.set("kind", "anime");
    if (text) params.set("q", text);
    if (mode === "photo") {
      if (filters.photoView === "collections" && !filters.collection) params.set("photoView", "collections");
      if (collectionPage && filters.photoView === "collections" && !filters.collection && !text) {
        params.set("collectionPage", "1");
        params.set("collectionLocale", new Intl.Collator().resolvedOptions().locale);
      }
      if (filters.category && filters.category !== "all") params.set("category", filters.category);
      if (filters.person && filters.person !== "all") params.set("person", filters.person);
      if (filters.collection) {
        params.set("collection", filters.collection);
        if (params.get("sort") === "issue" && filters.direction === "asc") params.set("direction", "asc");
      }
    } else if (["western", "media", "movie", "tv", "anime"].includes(mode)) {
      if (filters.category && filters.category !== "all") params.set("category", filters.category);
      if (mode === "tv" || mode === "anime" || mode === "media") {
        if (filters.seriesKey) {
          params.set("tvView", "episodes");
          params.set("seriesKey", filters.seriesKey);
        } else if (mode === "tv" && filters.tvView === "episodes") {
          params.set("tvView", "episodes");
        }
      }
    }
    return `/api/image-library/items?${params}`;
  }

  function channelTitle(channel, filters = {}) {
    if (filters.mode === "photo" && filters.collectionTitle) {
      return filters.query ? `${filters.collectionTitle}：${filters.query}` : filters.collectionTitle;
    }
    if (filters.mode === "photo" && filters.photoView === "collections") {
      return filters.query ? `按合集浏览：${filters.query}` : "按合集浏览";
    }
    if (filters.mode === "photo") {
      return filters.query ? `全部套图：${filters.query}` : "全部套图";
    }
    if ((filters.mode === "tv" || filters.mode === "anime" || filters.mode === "media") && filters.seriesSummary?.title) {
      return filters.query ? `${filters.seriesSummary.title}：${filters.query}` : filters.seriesSummary.title;
    }
    if (filters.mode !== "photo" && filters.category && filters.category !== "all") {
      return filters.query ? `${channel.label}：${filters.category}：${filters.query}` : `${channel.label}：${filters.category}`;
    }
    return filters.query ? `${channel.label}：${filters.query}` : channel.label;
  }

  function normalizeChannelSort(value) {
    const sort = String(value || "").trim();
    return ["updated", "count", "title", "size", "rating", "relevance", "issue"].includes(sort) ? sort : "updated";
  }

  function createCollectionContextRow(summary = null, state = {}) {
    const row = document.createElement("div");
    row.className = "channel-context-row";
    const copy = document.createElement("div");
    copy.className = "photo-collection-context-copy";
    const title = document.createElement("strong");
    title.textContent = summary?.title || "当前合集";
    const text = document.createElement("span");
    const parts = [
      summary?.count ? `${formatNumber(summary.count)} 期` : "",
      summary?.imageCount ? `${formatNumber(summary.imageCount)} 张` : "",
      formatBytes(summary?.size)
    ].filter(Boolean);
    text.textContent = parts.length ? parts.join(" · ") : "合集内容";
    copy.append(title, text);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "返回分类";
    button.addEventListener("click", () => {
      const category = state.category || summary?.category || "";
      if (showPhotoCatalog) showPhotoCatalog(category);
      else updateChannelParams({ photoView: "collections", collection: "", category, person: "", query: "", sort: "count" });
    });
    row.append(copy, button);
    return row;
  }

  function createPhotoFilterStrip(facets = {}, state = {}) {
    const wrap = document.createElement("div");
    wrap.className = "channel-filter-wrap photo-filter-wrap";

    const row = document.createElement("div");
    row.className = "channel-filter-select-row";
    if (!state.collection && state.photoView !== "collections" && (facets.people || []).length) {
      row.append(createFacetSelect("人物", facets.people || [], state.person || "all", (value) => updateChannelParams({ person: value === "all" ? "" : value, collection: "" })));
    }
    if (row.children.length) wrap.append(row);
    return wrap;
  }

  function createMediaFilterStrip(facets = {}, state = {}, sortOptions = null) {
    const wrap = document.createElement("div");
    wrap.className = "channel-filter-wrap";
    const categories = facets.categories || [];
    if (categories.length) {
      wrap.append(createFacetRow("分类", categories, state.category || "all", (value) => updateChannelParams({ category: value === "all" ? "" : value })));
    }
    wrap.append(createSortRow(state.sort || "updated", sortOptions || [
      { value: "updated", label: "最近" },
      { value: "title", label: "标题" },
      { value: "size", label: "大小" }
    ], Boolean(state.query)));
    return wrap;
  }

  function createTvFilterStrip(facets = {}, state = {}) {
    const wrap = document.createElement("div");
    wrap.className = "channel-filter-wrap channel-tv-filter-wrap";
    wrap.append(createSortRow(state.sort || "updated", [
      { value: "updated", label: "最近" },
      { value: "rating", label: "评分" },
      { value: "title", label: "标题" }
    ], Boolean(state.query)));
    return wrap;
  }

  function createTvSeriesContextRow(summary = null, state = {}) {
    const row = document.createElement("div");
    row.className = "channel-context-row channel-tv-series-row media-series-context";
    const text = document.createElement("div");
    text.className = "media-series-copy";
    const parts = [
      summary?.category || "",
      summary?.year || "",
      summary?.rating ? `豆瓣 ${Number(summary.rating).toFixed(1)}` : "",
      `${formatNumber(state.total || summary?.chapterCount || 0)} 集在库`
    ].filter(Boolean);
    const title = document.createElement("strong");
    title.textContent = summary?.title || "当前剧集";
    const metadata = document.createElement("span");
    metadata.textContent = parts.join(" · ");
    text.append(title, metadata);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = state.mode === "media" ? "返回影视" : state.mode === "anime" ? "返回动漫" : "返回剧集";
    button.addEventListener("click", () => {
      if (context.returnToMediaCatalog?.()) return;
      updateChannelParams({ mode: state.mode || "tv", tvView: "series", seriesKey: "", query: "" });
    });
    row.append(text, button);
    return row;
  }

  function createSortRow(activeSort, options = [
    { value: "updated", label: "最近" },
    { value: "title", label: "标题" },
    { value: "size", label: "大小" }
  ], searching = false) {
    const row = document.createElement("div");
    row.className = "channel-filter-row channel-sort-row";
    const title = document.createElement("span");
    title.textContent = "排序";
    row.append(title);
    const choices = searching ? [{ value: "relevance", label: "相关" }, ...options] : options;
    for (const option of choices) {
      const chip = createFacetChip(option.label, option.value, option.value === activeSort,
        (value) => updateChannelParams({ sort: value === "updated" && !searching ? "" : value }));
      chip.setAttribute("aria-pressed", String(option.value === activeSort));
      row.append(chip);
    }
    return row;
  }

  function createFacetRow(label, items, activeValue, onSelect, allLabel = "全部") {
    const row = document.createElement("div");
    row.className = "channel-filter-row";
    const title = document.createElement("span");
    title.textContent = label;
    row.append(title, createFacetChip(allLabel, "all", activeValue === "all" || !activeValue, onSelect));
    for (const item of items.slice(0, 10)) {
      row.append(createFacetChip(item.value, item.value, item.value === activeValue, onSelect, item.count));
    }
    return row;
  }

  function createFacetSelect(label, items, activeValue, onSelect, allLabel = "全部") {
    const field = document.createElement("label");
    field.className = "channel-filter-select";

    const title = document.createElement("span");
    title.textContent = label;

    const select = document.createElement("select");
    select.setAttribute("aria-label", label);
    appendSelectOption(select, allLabel, "all");

    const values = new Set(["all"]);
    for (const item of items.slice(0, 80)) {
      const value = String(item.value || "").trim();
      if (!value || values.has(value)) continue;
      values.add(value);
      appendSelectOption(select, value, value, item.count);
    }

    if (activeValue && !values.has(activeValue)) appendSelectOption(select, activeValue, activeValue);
    select.value = activeValue || "all";
    select.addEventListener("change", () => onSelect(select.value));

    field.append(title, select);
    return field;
  }

  function appendSelectOption(select, label, value, count = undefined) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    if (count !== undefined) option.title = `${label} · ${formatNumber(count || 0)}`;
    select.append(option);
  }

  function createFacetChip(label, value, active, onSelect, count = undefined) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = active ? "active" : "";
    button.textContent = label;
    if (count !== undefined) {
      button.title = `${label} · ${formatNumber(count || 0)}`;
      button.setAttribute("aria-label", `${label}，${formatNumber(count || 0)} 项`);
    }
    button.addEventListener("click", () => onSelect(value));
    return button;
  }

  function createLoadMoreButton(text, handler, options = {}) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "text-button channel-more";
    button.textContent = text;
    return enhanceAutoLoadMore(button, handler, {
      idleText: text,
      getIdleText: options.getIdleText,
      canAutoLoad: options.canAutoLoad,
      loadingText: "正在接着加载",
      retryText: "加载停住了，点一下重试",
      auto: options.auto,
      signal: options.signal,
      requireScrollIntent: options.requireScrollIntent === true
    });
  }

  function renderMessage(message, tone = "quiet", replace = true) {
    const node = document.createElement("div");
    node.className = `loading-row ${tone}`;
    node.textContent = message;
    if (replace) els.viewContent.innerHTML = "";
    els.viewContent.append(node);
    return node;
  }

  function rememberPhotoBrowse(id) {
    const scope = channelRenderScope;
    if (!scope?.guard() || scope.activeUrl !== getActiveUrl() || scope.accountScope.owner === "pending"
      || !isAccountOwnerCurrent(scope.accountScope)) return "";
    const page = channelPageState?.key === scope.key ? channelPageState.data : null;
    if (photoBrowseIndex(page, id) < 0) return "";
    const token = `${Date.now().toString(36)}-${++photoBrowseSequence}`;
    photoBrowse = { token, activeUrl: scope.activeUrl, account: scope.accountScope, filters: scope.filters, page, prepared: null };
    return token;
  }

  function ownsPhotoBrowse(browse) {
    return Boolean(browse && browse === photoBrowse && browse.activeUrl === getActiveUrl() && isAccountOwnerCurrent(browse.account));
  }

  function photoBrowseIndex(page, id) {
    return (page?.items || []).findIndex(item => item?.type === "photo" && String(item.id) === String(id));
  }

  function photoAdjacentAlbums(browse, id) {
    if (!ownsPhotoBrowse(browse)) return null;
    const { page } = browse;
    const index = photoBrowseIndex(page, id);
    if (index < 0) return null;
    const previous = page.items[index - 1];
    const next = page.items[index + 1];
    return {
      previous: previous?.type === "photo" && previous.id ? previous : null,
      next: next?.type === "photo" && next.id ? next : null,
      more: page.hasMore && index === page.items.length - 1
    };
  }

  function cancelPhotoAdjacentRead() {
    photoAdjacentController?.abort();
    photoAdjacentController = null;
  }

  function createPhotoAdjacentControls(album, scope) {
    const browse = scope.browse;
    const neighbors = photoAdjacentAlbums(browse, album.id);
    if (!neighbors || !(neighbors.previous || neighbors.next || neighbors.more)) return null;

    const group = document.createElement("div");
    group.className = "photo-album-navigation";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "切换套图");
    const status = document.createElement("span");
    status.className = "photo-album-navigation-status";
    status.setAttribute("role", "status");
    const buttons = {};
    const current = () => group.isConnected && scope.isCurrent() && ownsPhotoBrowse(browse);
    const sync = () => {
      const available = photoAdjacentAlbums(browse, album.id);
      const pending = Boolean(photoAdjacentController);
      for (const [direction, button] of Object.entries(buttons)) {
        button.disabled = !(available?.[direction] || direction === "next" && available?.more);
        button.title = available?.[direction]?.title || button.textContent;
        if (pending) button.setAttribute("aria-disabled", "true");
        else button.removeAttribute("aria-disabled");
      }
    };
    for (const [direction, label] of [["previous", "上一套"], ["next", "下一套"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "text-button";
      button.dataset.photoAlbumStep = direction;
      button.textContent = label;
      button.addEventListener("click", async (event) => {
        if (!current() || button.disabled || photoAdjacentController) return;
        const focus = event.detail === 0 && document.activeElement === button;
        const controller = new AbortController();
        photoAdjacentController = controller;
        const cancel = () => controller.abort();
        scope.signal?.addEventListener("abort", cancel, { once: true });
        const isCurrent = () => current() && photoAdjacentController === controller && !controller.signal.aborted;
        status.textContent = "正在读取套图…";
        sync();
        const cacheFence = captureCachedJsonFence(scope.activeUrl, scope.account);
        try {
          let available = photoAdjacentAlbums(browse, album.id);
          if (direction === "next" && !available.next && available.more) {
            const offset = browse.page.rawLoaded;
            const page = await loadConsistentChannelPage("photo", browse.filters, {
              activeUrl: scope.activeUrl, accountScope: scope.account, cacheFence,
              basePage: browse.page, offset, requestLimit: PHOTO_BROWSE_PAGE_SIZE, targetRaw: offset + PHOTO_BROWSE_PAGE_SIZE,
              signal: controller.signal, isCurrent
            });
            if (!isCurrent()) return;
            if (photoBrowseIndex(page, album.id) < 0) throw new Error("列表已更新，请返回列表重新选择。");
            browse.page = page;
            available = photoAdjacentAlbums(browse, album.id);
          }
          const target = available[direction];
          if (!target) {
            status.textContent = available.more ? "未读到下一套，请重试。" : "已经是最后一套。";
            return;
          }
          const id = String(target.id);
          const path = photoDetailPath(id, { imageLimit: scope.imageLimit });
          const data = await fetchJson(scope.activeUrl, path, {
            timeoutMs: 20000, signal: controller.signal, accountScope: scope.account
          });
          if (!isCurrent()) return;
          if (String(data?.album?.id) !== id || !Array.isArray(data.album.images)) throw new Error("套图读取失败，请重试。");
          writeCachedJson(scope.activeUrl, path, data, { fence: cacheFence }).catch(() => {});
          browse.prepared = { id, data, focus: focus && document.activeElement === button ? direction : "" };
          showPhotoDetail(id, { browseToken: browse.token, replace: true });
        } catch (error) {
          if (isCurrent()) status.textContent = error.message || "套图读取失败，请重试。";
        } finally {
          scope.signal?.removeEventListener("abort", cancel);
          if (photoAdjacentController === controller) photoAdjacentController = null;
          if (current()) sync();
        }
      });
      buttons[direction] = button;
      group.append(button);
    }
    group.append(status);
    sync();
    return group;
  }

  async function renderPhotoDetail(id, isActive = () => true, browseToken = "") {
    releaseMangaDetail();
    cancelChannelRequest();
    cancelPhotoAdjacentRead();
    cancelPhotoViewerRequest();
    resetMangaReaderProgressTracker();
    const albumId = String(id || "").trim();
    const imageLimit = getPhotoImageLimit();
    const path = photoDetailPath(albumId, { imageLimit });
    const activeUrl = getActiveUrl();
    let resume = photoResumeRequest?.record.id === albumId && photoResumeRequest.activeUrl === activeUrl
      && isAccountOwnerCurrent(photoResumeRequest.account) ? photoResumeRequest : null;
    photoResumeRequest = null;
    const viewerGeneration = photoViewerGeneration;
    const browse = photoBrowse?.token === browseToken && ownsPhotoBrowse(photoBrowse) ? photoBrowse : null;
    let cachedAlbum = null;
    let cachedScope = null;
    let renderedCacheSignature = "";
    let albumRevision = 0;
    const ownsPayload = (payload) => {
      const account = accountPayloadOwner(payload);
      return isActive() && getActiveUrl() === activeUrl && (!account || isAccountOwnerCurrent(account));
    };
    function verifyAlbum(scope, album) {
      scope.verified = true;
      scope.revealPageJump?.();
      if (scope.lastLoadedPage) recordPhotoLoadedPage(album, scope, scope.lastLoadedPage);
      scope.refreshResume?.();
      const request = resume;
      resume = null;
      if (request && viewerGeneration === photoViewerGeneration && isAccountOwnerCurrent(request.account)) scope.openResume?.();
    }
    function showAlbum(data, cacheEntry) {
      const revision = ++albumRevision;
      const account = accountPayloadOwner(data) || captureAccountOwner(activeUrl);
      const scope = {
        activeUrl, account, signal: isActive.signal, showAlbum, browse, imageLimit,
        isCurrent: () => revision === albumRevision && ownsPayload(data) && isAccountOwnerCurrent(account)
      };
      renderPhotoAlbum(data.album, cacheEntry, scope);
      if (!cacheEntry) verifyAlbum(scope, data.album);
      return scope;
    }

    setActiveBottom("photo");
    els.viewKicker.textContent = "套图";
    els.viewTitle.textContent = "套图详情";
    els.viewMeta.textContent = "正在读取";
    if (browse?.prepared?.id === albumId) {
      const prepared = browse.prepared;
      browse.prepared = null;
      if (ownsPayload(prepared.data)) {
        rememberPhotoViewerRange(prepared.data.album, prepared.data, activeUrl);
        showAlbum(prepared.data);
        if (prepared.focus) {
          const next = els.viewContent.querySelector(`[data-photo-album-step="${prepared.focus}"]:not([disabled])`)
            || els.viewContent.querySelector("[data-photo-album-step]:not([disabled])");
          next?.focus({ preventScroll: true });
        }
        return;
      }
    }
    els.viewContent.innerHTML = `<div class="loading-row">正在读取套图</div>`;

    if (!albumId) {
      renderMessage("套图 ID 无效。", "error");
      return;
    }

    const cached = await readCachedJson(activeUrl, path).catch(() => null);
    if (!ownsPayload()) return;
    if (String(cached?.payload?.album?.id ?? "") === albumId && ownsPayload(cached.payload)) {
      cachedAlbum = cached.payload.album;
      renderedCacheSignature = photoAlbumDataSignature(cachedAlbum);
      cachedScope = showAlbum(cached.payload, cached);
    }

    const initialRevision = albumRevision;
    try {
      const data = await fetchJson(activeUrl, path, { timeoutMs: 20000, signal: isActive.signal });
      if (initialRevision !== albumRevision || !ownsPayload(data)) return;
      if (String(data.album?.id ?? "") !== albumId || !Array.isArray(data.album.images)) throw new Error("套图读取失败，请重试。");
      writeCachedJson(activeUrl, path, data).catch(() => {});
      const unchanged = cachedAlbum && photoAlbumDataSignature(data.album) === renderedCacheSignature;
      rememberPhotoViewerRange(unchanged ? cachedAlbum : data.album, data, activeUrl);
      if (unchanged) {
        applyPhotoAlbumHeader(data.album);
        verifyAlbum(cachedScope, cachedAlbum);
        return;
      }
      showAlbum(data);
    } catch (error) {
      if (initialRevision !== albumRevision || !ownsPayload()) return;
      if (resume && Number(error.status) === 404 && isAccountOwnerCurrent(resume.account)) {
        photoPositions.discard(resume.account, resume.record);
        renderMessage("套图已移除，已清除旧的浏览位置。", "quiet");
      } else if (cachedAlbum) {
        renderMessage("电脑端暂时连不上，当前显示的是本地缓存套图。", "quiet", false);
      } else {
        els.viewMeta.textContent = "读取失败";
        const failure = renderMessage("", "error");
        const detail = document.createElement("span");
        detail.setAttribute("role", "alert");
        detail.textContent = error.message || "套图读取失败";
        const retryAccount = captureAccountOwner(activeUrl);
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "text-button";
        retry.textContent = "重新读取套图";
        retry.addEventListener("click", () => {
          if (retry.disabled || !els.viewContent.contains(retry) || !ownsPayload() || !isAccountOwnerCurrent(retryAccount)) return;
          retry.disabled = true;
          if (resume && viewerGeneration === photoViewerGeneration && isAccountOwnerCurrent(resume.account)) photoResumeRequest = resume;
          return renderCurrentView();
        });
        failure.append(detail, retry);
      }
    }
  }

  function renderPhotoAlbum(album = {}, cacheEntry = null, scope) {
    cancelPhotoAdjacentRead();
    const loadedImages = Array.isArray(album.images) ? album.images.slice() : [];
    const totalImages = Number(album.imageCount || loadedImages.length || 0);
    applyPhotoAlbumHeader(album, cacheEntry);
    resetPreviewImageObserver();
    els.viewContent.innerHTML = "";
    recordPhotoRecent(album);
    els.viewContent.append(createPhotoSummary(album, photoContentItem(album)));
    if (photoPositions) els.viewContent.append(createPhotoResumeControl(album, loadedImages, scope));
    if (loadedImages.length && Number.isSafeInteger(totalImages) && totalImages > 1) {
      const jump = createImagePageJump({
        getPageCount: () => totalImages,
        onJump: (page, trigger) => openPhotoPage(album, loadedImages, scope, page, trigger),
        isCurrent: () => scope.isCurrent() && scope.verified
      });
      jump.form.classList.add("photo-detail-page-jump");
      jump.form.hidden = true;
      scope.revealPageJump = () => { jump.form.hidden = false; };
      els.viewContent.append(jump.form);
    }
    const navigation = createPhotoAdjacentControls(album, scope);
    if (navigation) els.viewContent.append(navigation);

    if (!loadedImages.length) {
      renderMessage("这套图暂时没有可预览图片。", "quiet", false);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "photo-preview-grid";
    loadedImages.forEach((image, index) => grid.append(createPhotoTile(album, image, loadedImages, { index, scope })));
    els.viewContent.append(grid);

    appendPhotoDetailLoadMore(album, loadedImages, grid, totalImages, scope);
  }

  function applyPhotoAlbumHeader(album = {}, cacheEntry = null) {
    const images = Array.isArray(album.images) ? album.images : [];
    const totalImages = Number(album.imageCount || images.length || 0);
    const suffix = cacheEntry ? ` · 缓存 ${cacheAgeText(cacheEntry.updatedAt)}` : "";
    els.viewKicker.textContent = [album.photoSite || album.category, album.personName, album.archiveDate].filter(Boolean).join(" · ") || "套图";
    els.viewTitle.textContent = "套图详情";
    els.viewMeta.textContent = `${formatNumber(totalImages)} 张 · ${formatBytes(album.size)}${suffix}`;
  }

  function appendPhotoDetailLoadMore(album, loadedImages, grid, totalImages, scope, sequentialPrefix) {
    if (!grid?.isConnected || loadedImages.length >= totalImages || !album?.id) return;
    sequentialPrefix ??= photoImagesFollowOffset(loadedImages, 0);
    const text = `向下滑动继续显示 ${formatNumber(loadedImages.length)} / ${formatNumber(totalImages)}`;
    const isCurrent = () => grid.isConnected && scope.isCurrent();
    let imageLimit = 0;
    let restartPath = "";
    const more = createLoadMoreButton(text, async () => {
      if (!isCurrent()) return;
      const imageOffset = loadedImages.length;
      if (!imageLimit) {
        increasePhotoImageLimit(24);
        imageLimit = Math.max(1, getPhotoImageLimit() - imageOffset);
      }
      const request = { timeoutMs: 26000, signal: scope.signal, accountScope: scope.account, cache: "no-store" };
      if (!restartPath) {
        const data = await fetchJson(scope.activeUrl, photoDetailPath(album.id, { imageLimit, imageOffset }), request);
        if (!isCurrent()) return;

        const nextAlbum = data.album;
        if (nextAlbum?.id !== album.id || !Array.isArray(nextAlbum.images)) throw new Error("套图分页响应无效");
        if (samePhotoArchive(album, nextAlbum) && Number(nextAlbum.imageCount ?? totalImages) === totalImages) {
          const appendOnly = sequentialPrefix && photoImagesFollowOffset(nextAlbum.images, imageOffset);
          const mergedImages = appendOnly ? null : mergePhotoDetailImages(loadedImages, nextAlbum.images);
          const appendedImages = appendOnly ? nextAlbum.images : mergedImages.slice(imageOffset);
          if (!appendedImages.length) throw new Error("套图分页未返回新图片");
          if (appendOnly) loadedImages.push(...appendedImages);
          else loadedImages.splice(0, loadedImages.length, ...mergedImages);
          Object.assign(album, nextAlbum, { images: loadedImages, imageOffset: 0, imageLimit: loadedImages.length });
          appendedImages.forEach((image, offset) => {
            grid.append(createPhotoTile(album, image, loadedImages, { index: imageOffset + offset, scope }));
          });
          more.remove();
          appendPhotoDetailLoadMore(album, loadedImages, grid, totalImages, scope, appendOnly);
          return;
        }
        restartPath = photoDetailPath(album.id, { imageLimit: imageOffset + imageLimit });
      }

      const fence = captureCachedJsonFence(scope.activeUrl, scope.account);
      const fresh = await fetchJson(scope.activeUrl, restartPath, request);
      if (!isCurrent()) return;
      if (fresh.album?.id !== album.id || !Array.isArray(fresh.album.images) || Number(fresh.album.imageOffset || 0) !== 0) {
        throw new Error("套图首页响应无效");
      }
      rememberPhotoViewerRange(fresh.album, fresh, scope.activeUrl);
      writeCachedJson(scope.activeUrl, restartPath, fresh, { fence }).catch(() => {});
      scope.showAlbum(fresh);
    }, { canAutoLoad: isCurrent, signal: scope.signal, requireScrollIntent: true });
    els.viewContent.append(more);
  }

  function photoImagesFollowOffset(images, offset) {
    for (let index = 0; index < images.length; index += 1) {
      if (Number(images[index]?.index || 0) !== offset + index + 1) return false;
    }
    return true;
  }

  function mergePhotoDetailImages(existing, incoming) {
    const merged = new Map();
    for (const image of [...(existing || []), ...(incoming || [])]) {
      const key = Number(image?.index || 0) > 0 ? `index:${Number(image.index)}` : `url:${String(image?.url || image?.name || "")}`;
      if (key !== "url:") merged.set(key, image);
    }
    return [...merged.values()].sort((a, b) => Number(a.index || 0) - Number(b.index || 0));
  }

  function createPhotoSummary(album = {}, favoriteItem = null) {
    const panel = document.createElement("div");
    panel.className = "photo-detail-summary";

    const main = document.createElement("div");
    main.className = "photo-detail-main";

    const title = document.createElement("strong");
    title.textContent = album.title || album.personName || album.subCategory || album.category || "套图";

    const subtitle = document.createElement("small");
    subtitle.textContent = [album.personName, album.photoSite || album.category, album.archiveDate].filter(Boolean).join(" · ");
    main.append(title);
    if (subtitle.textContent) main.append(subtitle);

    const facts = document.createElement("div");
    facts.className = "photo-detail-facts";
    for (const fact of [
      album.archiveExt ? album.archiveExt.toUpperCase() : "",
      formatBytes(album.size),
      album.imageCount !== null && album.imageCount !== undefined ? `${formatNumber(album.imageCount)} 张` : "",
      formatDate(album.updatedAt)
    ].filter(Boolean)) {
      const node = document.createElement("span");
      node.textContent = fact;
      facts.append(node);
    }

    const side = document.createElement("div");
    side.className = "photo-detail-side";
    side.append(facts);
    const actions = document.createElement("div");
    actions.className = "photo-detail-actions";
    if (favoriteItem) actions.append(createChannelFavoriteButton(favoriteItem));
    if (actions.childElementCount) side.append(actions);

    panel.append(main, side);
    return panel;
  }

  function createPhotoResumeControl(album, images, scope) {
    const region = document.createElement("div");
    region.className = "photo-resume-control";
    region.hidden = true;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "photo-resume-action";
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    region.append(button, status);
    let busy = false;
    const owns = () => region.isConnected && scope.isCurrent();
    scope.refreshResume = () => {
      if (!owns() || !scope.verified) return null;
      const revision = photoArchiveRevision(album);
      let saved = photoPositions.read(scope.account).find(item => item.id === String(album.id));
      if (saved && revision && (saved.revision !== revision || saved.page > Number(album.imageCount))) {
        photoPositions.discard(scope.account, saved);
        status.textContent = "套图已变化，已清除旧的浏览位置。";
        saved = null;
      }
      if (saved && !revision) {
        status.textContent = "当前套图无法核对旧的浏览位置。";
        saved = null;
      }
      button.hidden = !saved;
      if (saved) button.textContent = `继续第 ${formatNumber(saved.page)} 张`;
      region.hidden = button.hidden && !status.textContent;
      return saved;
    };
    scope.openResume = async () => {
      if (busy || !owns() || !scope.verified || getMediaViewer()?.isOpen?.()) return;
      const saved = scope.refreshResume();
      if (!saved) return;
      busy = true;
      button.focus({ preventScroll: true });
      button.setAttribute("aria-disabled", "true");
      button.setAttribute("aria-busy", "true");
      status.textContent = "正在读取浏览位置…";
      try {
        await openPhotoPage(album, images, scope, saved.page, button);
        if (owns()) status.textContent = "";
      } catch (error) {
        if (owns()) status.textContent = error.message || "浏览位置读取失败，请重试。";
      } finally {
        busy = false;
        if (owns()) {
          button.removeAttribute("aria-disabled");
          button.removeAttribute("aria-busy");
          scope.refreshResume();
        }
      }
    };
    button.addEventListener("click", scope.openResume);
    return region;
  }

  async function openPhotoPage(album, images, scope, page, trigger) {
    const viewer = getMediaViewer();
    if (!viewer || viewer.isOpen?.() || !scope.verified || !scope.isCurrent()) return false;
    const sourceKey = photoViewerSourceKey(album);
    const generation = photoViewerGeneration;
    const controller = new AbortController();
    const abort = () => controller.abort();
    scope.signal?.addEventListener("abort", abort, { once: true });
    photoViewerRequestController = controller;
    const isCurrent = () => generation === photoViewerGeneration && scope.isCurrent() && !controller.signal.aborted;
    try {
      const indexed = photoIndexedViewerItems(album, images, scope.activeUrl);
      let items = indexed || photoViewerItemsFromImages(album, images);
      let index = photoViewerPageIndex(items, page);
      if (index < 0) {
        items = await photoViewerItems(album, images, {
          activeUrl: scope.activeUrl, accountScope: scope.account, isCurrent, signal: controller.signal,
          cacheFence: captureCachedJsonFence(scope.activeUrl, scope.account), verifyArchive: true
        });
        if (!isCurrent()) return false;
        index = photoViewerPageIndex(items, page);
      }
      if (!isCurrent() || viewer.isOpen?.()) return false;
      if (index < 0) throw new Error("没有找到这张图片，请重试。");
      trigger.focus({ preventScroll: true });
      const item = items.at(index);
      const opened = viewer.openImage(item.url, item.title, {
        items, index, sourceKey, pageJump: true, onImageReady: ({ page }) => recordPhotoLoadedPage(album, scope, page)
      });
      if (opened && !indexed && items.length < Number(album.imageCount)) hydratePhotoViewerItems(viewer, album, images, sourceKey);
      return opened;
    } catch (error) {
      if (!isCurrent()) return false;
      throw error;
    } finally {
      scope.signal?.removeEventListener("abort", abort);
      if (photoViewerRequestController === controller) photoViewerRequestController = null;
    }
  }

  function recordPhotoLoadedPage(album, scope, page) {
    if (!photoPositions || !scope?.isCurrent()) return;
    if (!scope.verified) {
      scope.lastLoadedPage = page;
      return;
    }
    if (photoPositions.save(scope.account, album, page, photoArchiveRevision(album))) scope.refreshResume();
  }

  function createPhotoTile(album, image = {}, sourceImages = [], options = {}) {
    const activeUrl = getActiveUrl();
    const account = captureAccountOwner(activeUrl);
    const imageUrl = photoViewerImageUrl(album, image.url, activeUrl);
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "photo-preview-tile";
    const previewUrl = Number(options.index || 0) === 0 ? absoluteUrl(getActiveUrl(), album.coverUrl) : "";
    if (previewUrl) {
      tile.dataset.photoPreview = "1";
      tile.style.backgroundImage = `url(${JSON.stringify(previewUrl)})`;
      tile.style.backgroundPosition = "center";
      tile.style.backgroundRepeat = "no-repeat";
      tile.style.backgroundSize = "cover";
    }

    const fallback = document.createElement("span");
    fallback.textContent = formatNumber(image.index || 0);
    tile.append(fallback);

    if (imageUrl) {
      const img = document.createElement("img");
      img.alt = image.name || `${album.title || "套图"} ${image.index || ""}`.trim();
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      if ("fetchPriority" in img) img.fetchPriority = Number(options.index || 0) < EAGER_PHOTO_DETAIL_IMAGE_COUNT ? "high" : "low";
      img.addEventListener("load", () => {
        if (tile.dataset.photoPreview === "1") {
          delete tile.dataset.photoPreview;
          tile.style.removeProperty("background-image");
          tile.style.removeProperty("background-position");
          tile.style.removeProperty("background-repeat");
          tile.style.removeProperty("background-size");
        }
        delete img.dataset.photoReleased;
        delete img.dataset.photoFailed;
        tile.classList.remove("load-failed");
        fallback.textContent = formatNumber(image.index || 0);
        tile.setAttribute("aria-label", `打开第 ${formatNumber(image.index || options.index + 1)} 张`);
      });
      img.addEventListener("error", () => {
        if (img.dataset.photoReleased === "1") return;
        img.dataset.photoFailed = "1";
        tile.classList.add("load-failed");
        fallback.textContent = "加载失败 · 点按重试";
        tile.setAttribute("aria-label", `第 ${formatNumber(image.index || options.index + 1)} 张加载失败，点按重试`);
      });
      loadPhotoDetailImage(img, imageUrl, options.index);
      tile.append(img);
      tile.addEventListener("click", () => {
        if (!tile.isConnected || options.scope && !options.scope.isCurrent() || getActiveUrl() !== activeUrl || !isAccountOwnerCurrent(account)) return;
        if (img.dataset.photoFailed === "1") {
          retryPhotoDetailImage(img, imageUrl, image.index || options.index + 1, fallback);
          return;
        }
        const viewer = getMediaViewer();
        if (!viewer) return;
        const indexedItems = photoIndexedViewerItems(album, sourceImages, activeUrl);
        const items = indexedItems || photoViewerItemsFromImages(album, sourceImages);
        const itemUrl = photoViewerImageUrl(album, image.url, activeUrl);
        const index = indexedItems ? image.index - 1 : items.findIndex((item) => item.url === itemUrl);
        const sourceKey = photoViewerSourceKey(album);
        viewer.openImage(itemUrl, img.alt, {
          items,
          index: index >= 0 ? index : Math.max(0, Number(image.index || options.index + 1 || 1) - 1),
          sourceKey,
          pageJump: true,
          onImageReady: ({ page }) => recordPhotoLoadedPage(album, options.scope, page)
        });
        if (!indexedItems) hydratePhotoViewerItems(viewer, album, sourceImages, sourceKey);
      });
    }

    return tile;
  }

  async function photoViewerItems(album = {}, sourceImages = [], request) {
    if (!request.isCurrent()) return [];
    const currentImages = Array.isArray(sourceImages) ? sourceImages : [];
    const totalImages = Number(album.imageCount || currentImages.length || 0);
    if (!album.id || currentImages.length >= totalImages) return photoViewerItemsFromImages(album, currentImages);

    const activeUrl = request.activeUrl;
    const path = photoDetailPath(album.id, { imageLimit: "all" });
    const range = numberedPhotoViewerRange(album, currentImages);
    const cachedRead = readCachedJson(activeUrl, path).catch(() => null);
    const indexedRead = range ? readCachedJson(activeUrl, photoViewerRangeCachePath(album.id)).catch(() => null) : null;
    const cached = await cachedRead;
    if (!request.isCurrent()) return [];
    const cachedAlbum = cached?.payload?.album;
    if (cachedAlbum?.id === album.id && Array.isArray(cachedAlbum.images)
      && cachedAlbum.images.length === totalImages && samePhotoArchive(album, cachedAlbum)) {
      return photoViewerItemsFromImages(cachedAlbum, cachedAlbum.images);
    }
    if (indexedRead) {
      const saved = (await indexedRead)?.payload;
      if (!request.isCurrent()) return [];
      if (saved?.id === album.id && saved.updatedAt === album.updatedAt && saved.total === range.total
        && (saved.revision || "") === photoArchiveRevision(album)) {
        return photoViewerRangeItems(album, activeUrl, range);
      }
    }

    const data = await fetchJson(activeUrl, path, {
      timeoutMs: 26000, signal: request.signal, accountScope: request.accountScope
    });
    if (!request.isCurrent()) return [];
    if ((request.verifyArchive || photoArchiveRevision(album)) && (data.album?.id !== album.id
      || !samePhotoArchive(album, data.album) || Number(data.album.imageCount) !== totalImages)) {
      throw new Error("套图已变化，请重新打开套图详情。");
    }
    writeCachedJson(activeUrl, path, data, { fence: request.cacheFence }).catch(() => {});
    return photoViewerItemsFromImages(data.album || album, data.album?.images || currentImages);
  }

  function rememberPhotoViewerRange(target, data, activeUrl) {
    const album = data.album;
    if (album?.imageOffset !== 0 || album.imagesTruncated !== true) return;
    const range = numberedPhotoViewerRange(album, album.images);
    if (!range) return;
    const account = accountPayloadOwner(data) || captureAccountOwner(activeUrl);
    if (account.owner === "pending" || !isAccountOwnerCurrent(account)) return;
    photoViewerRanges.set(target, { activeUrl, account, total: range.total, updatedAt: album.updatedAt, saved: false });
  }

  function photoIndexedViewerItems(album, images, activeUrl) {
    const fresh = photoViewerRanges.get(album);
    if (!fresh || fresh.activeUrl !== activeUrl || !isAccountOwnerCurrent(fresh.account) || window.navigator?.onLine === false
      || fresh.updatedAt !== album.updatedAt) return null;
    const range = numberedPhotoViewerRange(album, images);
    if (!range || range.total !== fresh.total) return null;
    if (!fresh.saved) {
      fresh.saved = true;
      const fence = captureCachedJsonFence(activeUrl, fresh.account);
      const revision = photoArchiveRevision(album);
      const payload = { id: album.id, total: range.total, updatedAt: album.updatedAt, ...(revision ? { revision } : {}) };
      writeCachedJson(activeUrl, photoViewerRangeCachePath(album.id), payload, { fence }).then(
        entry => { fresh.saved = Boolean(entry); }, () => { fresh.saved = false; }
      );
    }
    return photoViewerRangeItems(album, activeUrl, range);
  }

  function numberedPhotoViewerRange(album, images) {
    const total = Number(album.imageCount);
    if (!album.id || !album.updatedAt || !Array.isArray(images) || !images.length || !Number.isSafeInteger(total)
      || total <= images.length || total > PHOTO_VIEWER_INDEX_LIMIT) return null;
    // Current album responses address every image by its one-based position.
    // Check the visible prefix so older and custom URL schemes still hydrate.
    const prefix = `/media/gallery/${encodeURIComponent(album.id)}/`;
    if (!images.every((image, index) => image?.index === index + 1 && image.url === prefix + (index + 1))) return null;
    return { total, prefix };
  }

  function photoViewerRangeCachePath(id) {
    return `android:photo-viewer-range/${encodeURIComponent(id)}`;
  }

  function photoViewerRangeItems(album, activeUrl, range) {
    const base = absoluteUrl(activeUrl, range.prefix);
    const title = album.title || album.personName || album.subCategory || album.category || "套图";
    const revision = photoViewerRevisionQuery(album);
    const indexOfPage = page => Number.isSafeInteger(page) && page >= 1 && page <= range.total ? page - 1 : -1;
    return {
      length: range.total,
      at(index) {
        const page = index + 1;
        if (indexOfPage(page) < 0) return undefined;
        return { url: base + page + revision, title, page };
      },
      indexOfPage,
      indexOfUrl(url) {
        if (typeof url !== "string" || !url.startsWith(base) || !url.endsWith(revision)) return -1;
        const value = url.slice(base.length, url.length - revision.length);
        const page = Number(value);
        return String(page) === value ? indexOfPage(page) : -1;
      }
    };
  }

  function photoViewerPageIndex(items, page) {
    return Array.isArray(items) ? items.findIndex(item => item.page === page) : items.indexOfPage(page);
  }

  function hydratePhotoViewerItems(viewer, album = {}, sourceImages = [], sourceKey = "") {
    const currentImages = Array.isArray(sourceImages) ? sourceImages : [];
    const totalImages = Number(album.imageCount || currentImages.length || 0);
    if (!viewer?.updateItems || !album.id || currentImages.length >= totalImages) return;

    const activeUrl = getActiveUrl();
    const accountScope = captureAccountOwner(activeUrl);
    const cacheFence = captureCachedJsonFence(activeUrl, accountScope);
    const generation = photoViewerGeneration;
    const controller = new AbortController();
    photoViewerRequestController = controller;
    const isCurrent = () => generation === photoViewerGeneration && !controller.signal.aborted
      && getActiveUrl() === activeUrl && isAccountOwnerCurrent(accountScope);
    photoViewerItems(album, sourceImages, {
      activeUrl, accountScope, cacheFence, isCurrent, signal: controller.signal
    })
      .then((items) => {
        if (isCurrent() && items.length > currentImages.length) viewer.updateItems(items, { sourceKey });
      })
      .catch(() => {})
      .finally(() => {
        if (photoViewerRequestController === controller) photoViewerRequestController = null;
      });
  }

  function cancelPhotoViewerRequest() {
    photoViewerRequestController?.abort();
    photoViewerRequestController = null;
  }

  function photoViewerSourceKey(album = {}) {
    cancelPhotoViewerRequest();
    return `photo:${getActiveUrl()}:${album.id || ""}:${++photoViewerGeneration}`;
  }

  function photoViewerItemsFromImages(album = {}, images = []) {
    const title = album.title || album.personName || album.subCategory || album.category || "套图";
    return (Array.isArray(images) ? images : [])
      .map((item) => ({
        url: photoViewerImageUrl(album, item.url, getActiveUrl()),
        title,
        page: Number(item.index)
      }))
      .filter((item) => item.url);
  }

  function photoViewerRevisionQuery(album) {
    return /^[a-f0-9]{24}$/u.test(album.imageRevision || "") ? `?archive=${album.imageRevision}` : "";
  }

  function photoViewerImageUrl(album, path, activeUrl) {
    const source = absoluteUrl(activeUrl, path);
    return typeof path === "string" && path.startsWith("/media/gallery/") && !path.includes("?")
      ? source + photoViewerRevisionQuery(album) : source;
  }

  function loadPhotoDetailImage(img, imageUrl, index = 0) {
    if (!img || !imageUrl) return;
    img.dataset.photoRetrySrc = imageUrl;
    img.dataset.photoSrc = imageUrl;
    const safeIndex = Math.max(0, Number(index) || 0);
    if (safeIndex === 0 && !photoDetailStartupImage) photoDetailStartupImage = img;
    const hasObserver = "IntersectionObserver" in window;
    if (hasObserver) getPhotoDetailImageObserver().observe(img);
    if (safeIndex < EAGER_PHOTO_DETAIL_IMAGE_COUNT || !hasObserver) {
      window.requestAnimationFrame(() => loadPendingPhotoDetailImage(img));
    }
  }

  function getPhotoDetailImageObserver() {
    if (photoDetailImageObserver) return photoDetailImageObserver;
    photoDetailImageObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const image = entry.target;
        if (entry.isIntersecting) loadPendingPhotoDetailImage(image);
        else releasePhotoDetailImage(image);
      }
    }, {
      root: null,
      rootMargin: LAZY_PHOTO_DETAIL_ROOT_MARGIN,
      threshold: 0
    });
    return photoDetailImageObserver;
  }

  function loadPendingPhotoDetailImage(image) {
    const imageUrl = image?.dataset?.photoSrc || image?.dataset?.photoRetrySrc || "";
    if (!imageUrl || !image?.isConnected) return;
    delete image.dataset.photoSrc;
    enqueuePhotoDetailImage(image, imageUrl);
  }

  function enqueuePhotoDetailImage(image, imageUrl) {
    if (!image || !imageUrl || image.getAttribute("src") || image.dataset.photoQueued === "1") return;
    image.dataset.photoQueued = "1";
    photoDetailImageQueue.push({
      image,
      imageUrl,
      generation: photoDetailImageGeneration
    });
    drainPhotoDetailImageQueue();
  }

  function retryPhotoDetailImage(image, imageUrl = image?.dataset?.photoRetrySrc || "", index = 0, fallback = null) {
    if (!image || !imageUrl || image.dataset.photoQueued === "1") return;
    image.removeAttribute("src");
    delete image.dataset.photoFailed;
    image.closest(".photo-preview-tile")?.classList.remove("load-failed");
    if (fallback) fallback.textContent = formatNumber(index || 0);
    enqueuePhotoDetailImage(image, imageUrl);
  }

  function drainPhotoDetailImageQueue() {
    const concurrency = photoDetailStartupImage ? 1 : PHOTO_DETAIL_IMAGE_CONCURRENCY;
    while (activePhotoDetailImageLoads < concurrency && photoDetailImageQueue.length) {
      const item = photoDetailImageQueue.shift();
      const { image, imageUrl, generation } = item;
      if (generation !== photoDetailImageGeneration || !image?.isConnected || image.getAttribute("src")) {
        if (image?.dataset) delete image.dataset.photoQueued;
        continue;
      }

      activePhotoDetailImageLoads += 1;
      delete image.dataset.photoQueued;
      delete image.dataset.photoFailed;
      delete image.dataset.photoReleased;
      image.closest(".photo-preview-tile")?.classList.remove("load-failed");
      const settle = (loaded) => {
        image.removeEventListener("load", onLoad);
        image.removeEventListener("error", onError);
        if (generation !== photoDetailImageGeneration) return;
        activePhotoDetailImageLoads = Math.max(0, activePhotoDetailImageLoads - 1);
        if (photoDetailStartupImage === image) photoDetailStartupImage = null;
        if (loaded && !photoDetailImageNearViewport(image)) releasePhotoDetailImage(image);
        drainPhotoDetailImageQueue();
      };
      const onLoad = () => settle(true);
      const onError = () => settle(false);
      image.addEventListener("load", onLoad);
      image.addEventListener("error", onError);
      image.src = imageUrl;
    }
  }

  function photoDetailImageNearViewport(image) {
    const rect = image?.getBoundingClientRect?.();
    if (!rect) return false;
    return rect.bottom >= -240 && rect.top <= window.innerHeight + 560;
  }

  function releasePhotoDetailImage(image) {
    if (!image?.hasAttribute?.("src") || !image.complete || image.naturalWidth <= 0 || image.dataset.photoQueued === "1") return;
    image.dataset.photoReleased = "1";
    image.dataset.photoSrc = image.dataset.photoRetrySrc || image.getAttribute("src") || "";
    image.removeAttribute("src");
    window.requestAnimationFrame(() => {
      if (!image.hasAttribute("src")) delete image.dataset.photoReleased;
    });
  }

  function photoDetailPath(id, options = {}) {
    const params = new URLSearchParams();
    if (options.imageLimit === "all") {
      params.set("imageLimit", "all");
    } else if (Number.isFinite(Number(options.imageLimit)) && Number(options.imageLimit) > 0) {
      params.set("imageLimit", String(Math.floor(Number(options.imageLimit))));
    }
    if (Number.isFinite(Number(options.imageOffset)) && Number(options.imageOffset) > 0) {
      params.set("imageOffset", String(Math.floor(Number(options.imageOffset))));
    }
    const query = params.toString();
    return `/api/photo-sets/${encodeURIComponent(String(id || ""))}${query ? `?${query}` : ""}`;
  }

  async function renderMediaDetail(id, initialMode = "", isActive = () => true) {
    closeEpisodePicker();
    releaseMangaDetail();
    cancelChannelRequest();
    resetMangaReaderProgressTracker();
    const mediaId = String(id || "").trim();
    const activeUrl = getActiveUrl();
    const ownsSelection = selection => selection?.id === mediaId && selection.sourceUrl === activeUrl
      && isAccountOwnerCurrent(selection.accountScope);
    const resume = ownsSelection(nextMediaResume) ? nextMediaResume : null;
    nextMediaResume = null;
    const episodeHint = ownsSelection(nextEpisodeNavigation) ? nextEpisodeNavigation : null;
    nextEpisodeNavigation = null;
    const path = mediaDetailPath(mediaId);
    let accountScope = null;
    const isCurrent = () => isActive() && !isActive.signal?.aborted && getActiveUrl() === activeUrl
      && (!accountScope || isAccountOwnerCurrent(accountScope));
    let playbackRequested = false;
    let detailRetry = null;
    let progressHandler = null;
    let confirmEpisodeNav = null;
    let freshResumeDetail = null;
    // Cache and network renders share one view subscription. Replacing the
    // surface replaces only its handler, not another native listener.
    const progressListenerReady = listenForNativeProgress(isActive.signal, event => {
      if (isCurrent()) progressHandler?.(event);
    });
    const playbackContext = {
      sourceUrl: activeUrl, isActive: isCurrent, signal: isActive.signal, episodeHint,
      takeResumeDetail: () => {
        const detail = freshResumeDetail;
        freshResumeDetail = null;
        return detail;
      },
      onPlayRequested: () => { playbackRequested = true; detailRetry?.remove(); },
      setProgressHandler: handler => { progressHandler = handler; return progressListenerReady; },
      setEpisodeConfirmation: handler => { confirmEpisodeNav = handler; }
    };
    const loadingMode = ["western", "media", "movie", "tv", "anime"].includes(normalizeChannelMode(initialMode))
      ? normalizeChannelMode(initialMode)
      : "movie";
    const loadingChannel = channelConfig(loadingMode);
    let renderedCache = false;
    let renderedCacheSignature = "";
    const startSelectedMedia = item => {
      if (ownsSelection(resume)) {
        const panel = els.viewContent.querySelector(".media-player-panel");
        if (!panel) return;
        if (!["movie", "tv", "anime"].includes(normalizeChannelMode(item.mediaKind || item.type))
          || item.exists === false || !mediaResumePosition(item.progress, 0)) {
          panel.append(createMediaPlayerError(item.exists === false ? "视频文件已移动或离线，请刷新后重试。"
            : "观看进度已变化，可以在详情页重新播放。"));
          return;
        }
        freshResumeDetail = { item, accountScope };
        panel.querySelector(".media-native-play-surface")?.click();
        return;
      }
      if (!episodeHint?.autoplay || !ownsSelection(episodeHint)) return;
      if (normalizeChannelMode(item.mediaKind || item.type) !== episodeHint.mode
        || String(item.seriesKey || item.tvSeries?.seriesKey || "").trim() !== episodeHint.seriesKey) {
        els.viewContent.querySelector(".media-player-panel")?.append(createMediaPlayerError("选集目录有变化，请重新选择要播放的剧集。"));
        return;
      }
      els.viewContent.querySelector(".media-native-play-surface")?.click();
    };

    setActiveBottom(loadingMode);
    if (els.contentPanel) els.contentPanel.dataset.channelMode = loadingMode;
    els.viewKicker.textContent = loadingChannel.label;
    els.viewTitle.textContent = `${loadingChannel.label}详情`;
    els.viewMeta.textContent = "正在读取";
    els.viewContent.innerHTML = `<div class="loading-row">正在读取${loadingChannel.label}</div>`;

    if (!mediaId) {
      renderMessage("媒体 ID 无效。", "error");
      return;
    }

    // A blocked response store should not delay a usable network result.
    const cacheRead = readCachedJson(activeUrl, path).catch(() => null);
    const freshRead = fetchJson(activeUrl, path, { timeoutMs: 16000, signal: isActive.signal,
      ...(ownsSelection(resume)
        ? { accountScope: resume.accountScope, cache: "no-store" } : {}) }).then(data => {
      if (String(data?.item?.id || "") !== mediaId) throw new Error("媒体信息已变化，请返回列表刷新后重试。");
      return { data };
    }).catch(error => ({ error }));
    const first = await Promise.race([cacheRead.then(cached => ({ cached })), freshRead]);
    if (!isCurrent()) return;
    const cacheFirst = "cached" in first;
    if (cacheFirst || first.error) {
      const cached = cacheFirst ? first.cached : await cacheRead;
      if (!isCurrent()) return;
      if (String(cached?.payload?.item?.id || "") === mediaId) {
        const cachedScope = accountPayloadOwner(cached.payload) || captureAccountOwner(activeUrl);
        if (isAccountOwnerCurrent(cachedScope)) {
          accountScope = cachedScope;
          renderedCache = true;
          renderedCacheSignature = JSON.stringify(cached.payload.item);
          renderGalleryMedia(cached.payload.item, cached, playbackContext);
        }
      }
    }

    try {
      const { data, error } = cacheFirst ? await freshRead : first;
      if (error) throw error;
      const freshScope = accountPayloadOwner(data) || captureAccountOwner(activeUrl);
      if (!isAccountOwnerCurrent(freshScope)) return;
      writeCachedJson(activeUrl, path, data).catch(() => {});
      // Once a click owns this detail, even a response arriving after playback
      // settles must not replace its button, error or freshly prepared progress.
      if (!isCurrent() || playbackRequested) return;
      accountScope = freshScope;
      if (renderedCache && JSON.stringify(data.item) === renderedCacheSignature) {
        applyGalleryMediaMeta(data.item);
        confirmEpisodeNav?.();
        startSelectedMedia(data.item);
        return;
      }
      renderGalleryMedia(data.item, null, playbackContext);
      startSelectedMedia(data.item);
    } catch (error) {
      if (!isCurrent() || playbackRequested) return;
      let failure;
      if (renderedCache) {
        failure = renderMessage("电脑端暂时连不上，当前显示的是本地缓存媒体信息。", "quiet", false);
        if (!ownsSelection(resume) && !(episodeHint?.autoplay && ownsSelection(episodeHint))) return;
      } else {
        els.viewMeta.textContent = "读取失败";
        failure = renderMessage(error.message || "媒体读取失败", "error");
        failure.setAttribute("role", "alert");
      }
      const retryAccount = captureAccountOwner(activeUrl);
      const retry = detailRetry = document.createElement("button");
      retry.type = "button";
      retry.className = "text-button media-detail-retry";
      retry.textContent = "重新读取详情";
      retry.addEventListener("click", () => {
        if (retry.disabled || playbackRequested || !els.viewContent.contains(retry)
          || !isCurrent() || !isAccountOwnerCurrent(retryAccount)) return;
        retry.disabled = true;
        nextMediaResume = ownsSelection(resume) ? resume : null;
        nextEpisodeNavigation = ownsSelection(episodeHint) ? episodeHint : null;
        return renderCurrentView();
      });
      failure.append(retry);
    }
  }

  function applyGalleryMediaMeta(item, cacheEntry = null) {
    const meta = [item.ext ? item.ext.toUpperCase() : "", formatBytes(item.size), item.exists === false ? "文件不可用" : ""]
      .filter(Boolean)
      .join(" · ");
    const suffix = cacheEntry ? ` · 缓存 ${cacheAgeText(cacheEntry.updatedAt)}` : "";
    els.viewMeta.textContent = `${meta}${suffix}`;
  }

  function renderGalleryMedia(item = {}, cacheEntry = null, playbackContext = {}) {
    closeEpisodePicker();
    item = normalizeMediaMetadataItem(item);
    const mode = normalizeChannelMode(item.mediaKind || item.type);
    const channel = channelConfig(mode);
    const bottomMode = mode === "movie" || mode === "tv" || mode === "anime" ? "media" : mode;
    const sourceUrl = playbackContext.sourceUrl || getActiveUrl();
    const streamUrl = mediaPlaybackUrl(sourceUrl, item.streamUrl);
    setActiveBottom(bottomMode);
    if (els.contentPanel) els.contentPanel.dataset.channelMode = mode;
    els.viewKicker.textContent = [channel.label, item.seriesName || item.category].filter(Boolean).join(" · ");
    els.viewTitle.textContent = mediaDisplayTitle(item, channel);
    applyGalleryMediaMeta(item, cacheEntry);
    els.viewContent.innerHTML = "";
    recordMediaRecent(item, channel, mode);

    els.viewContent.append(createMediaPlayerPanel(item, streamUrl, channel, { ...playbackContext, sourceUrl }));
    if (item.metadataWarning) {
      const warning = document.createElement("p");
      warning.className = "media-metadata-warning";
      warning.textContent = item.metadataWarning;
      els.viewContent.append(warning);
    }
    els.viewContent.append(createMediaSummary(item, channel));
  }

  function createMediaSummary(item = {}, channel = CHANNELS.movie) {
    const cinematic = ["movie", "tv", "anime", "media"].includes(normalizeChannelMode(item.mediaKind || item.type));
    const panel = document.createElement(cinematic ? "details" : "div");
    panel.className = "media-detail-summary";

    const title = document.createElement(cinematic ? "summary" : "strong");
    title.textContent = "文件信息";
    const content = document.createElement("div");
    content.className = "media-file-content";

    const facts = document.createElement("div");
    facts.className = "media-detail-facts";
    for (const fact of [
      item.ext ? item.ext.toUpperCase() : "",
      formatBytes(item.size),
      formatDate(item.updatedAt),
      item.rootLabel || ""
    ].filter(Boolean)) {
      const node = document.createElement("span");
      node.textContent = fact;
      facts.append(node);
    }

    if (cinematic) {
      content.append(facts);
      panel.append(title, content);
    } else {
      panel.append(title, facts);
    }
    if (item.relativePath) {
      const path = document.createElement("span");
      path.className = "media-detail-path";
      path.textContent = item.relativePath;
      (cinematic ? content : panel).append(path);
    }
    return panel;
  }

  function mediaDisplayTitle(item = {}, channel = CHANNELS.movie) {
    const mode = normalizeChannelMode(item.mediaKind || item.type);
    if (mode === "tv" || mode === "anime") {
      return [mediaSeriesTitle(item, channel), tvEpisodeDisplayTitle(item)].filter(Boolean).join(" · ") || item.title || channel.label;
    }
    if (mode === "movie" || mode === "media") return mediaCardPresentation(mode, item).title;
    return item.seriesName || item.category || item.personName || item.title || channel.label;
  }

  function mediaDetailModeForItem(mode, item = {}) {
    if (mode !== "media") return mode;
    if (item.type === "movie" || item.mediaKind === "movie") return "movie";
    if (item.type === "tv" || item.mediaKind === "tv") return "tv";
    if (item.type === "anime" || item.mediaKind === "anime") return "anime";
    return mode;
  }

  function createMediaPlayerPanel(item = {}, streamUrl = "", channel = CHANNELS.movie, playbackContext = {}) {
    playbackContext = { ...playbackContext, episodeNavigation: {} };
    const panel = document.createElement("div");
    panel.className = "media-player-panel";
    const mode = normalizeChannelMode(item.mediaKind || item.type);
    if (mode === "movie") panel.classList.add("is-movie");

    const head = document.createElement("div");
    head.className = "media-player-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "media-player-title";
    const title = document.createElement("strong");
    title.textContent = mediaDisplayTitle(item, channel);
    const subtitle = document.createElement("span");
    subtitle.textContent = mediaDisplaySubtitle(item, channel);
    titleWrap.append(title);
    if (subtitle.textContent) titleWrap.append(subtitle);

    const actions = document.createElement("div");
    actions.className = "media-action-row";
    actions.append(createBackButton(), createChannelFavoriteButton(mediaContentItem(item, channel, mode)));
    head.append(titleWrap, actions);

    const restart = document.createElement("button");
    restart.type = "button";
    restart.className = "media-native-restart";
    restart.textContent = "从头播放";
    restart.hidden = true;
    panel.append(head, createNativePlaySurface(panel, item, streamUrl, channel, playbackContext, restart), restart,
      createMediaFactRow(item, channel));
    const episodeNav = createTvEpisodeNav(item, playbackContext);
    if (episodeNav) panel.append(episodeNav);
    return panel;
  }

  function createBackButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "media-back-action";
    button.textContent = "返回";
    button.addEventListener("click", goBack);
    return button;
  }

  function createChannelFavoriteButton(item) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "channel-favorite-action favorite-action";
    syncChannelFavoriteButton(button, item);
    button.addEventListener("click", () => {
      const result = toggleChannelFavorite(item);
      syncChannelFavoriteButton(button, item, result.favorite);
      onChannelFavoriteChange(result.items);
    });
    return button;
  }

  function syncChannelFavoriteButton(button, item, forced = null) {
    const favorite = forced === null ? isChannelFavorite(item) : Boolean(forced);
    button.textContent = favorite ? "已收藏" : "收藏";
    button.classList.toggle("active", favorite);
  }

  async function openNativeMediaPlayer(item = {}, streamUrl = "", channel = CHANNELS.movie, playbackContext = {}) {
    const plugin = window.Capacitor?.Plugins?.FanHaoPlayer;
    const sourceUrl = playbackContext.sourceUrl || getActiveUrl();
    const id = String(item.id || "").trim();
    const isActive = playbackContext.isActive || (() => true);
    if (!plugin?.play || !streamUrl || !id || !isActive()) return false;
    // Shelf launch already read the detail under the same account. The one-use
    // snapshot never applies to a later click or a cached detail.
    const resume = playbackContext.resumeDetail;
    if (resume && !isAccountOwnerCurrent(resume.accountScope)) return false;
    const request = { timeoutMs: 12000, signal: playbackContext.signal, cache: "no-store",
      ...(resume ? { accountScope: resume.accountScope } : {}) };
    const [detail, playInfo] = await Promise.all([
      resume || fetchJson(sourceUrl, mediaDetailPath(id), request),
      fetchJson(sourceUrl, `/api/playinfo/${encodeURIComponent(id)}?source=gallery`, request).catch(() => null),
      waitForNativeEpisodeNavigation(playbackContext.episodeNavigation)
    ]);
    if (!isActive() || playbackContext.signal?.aborted || getActiveUrl() !== sourceUrl) return false;
    if (resume && !isAccountOwnerCurrent(resume.accountScope)) return false;
    const fresh = normalizeMediaMetadataItem(detail?.item);
    if (String(fresh?.id || "") !== id) throw new Error("媒体信息已变化，请返回列表刷新后重试。");
    if (fresh.exists === false) throw new Error("视频文件已移动或离线，请刷新后重试。");
    const url = mediaPlaybackUrl(sourceUrl, fresh.streamUrl);
    if (!url) throw new Error("没有可播放地址。");
    const fallback = playInfo?.mode === "direct" ? playInfo.fallbackStreamUrl : playInfo?.streamUrl;
    const fallbackUrl = mediaPlaybackUrl(sourceUrl, fallback);
    const probedDuration = Number(playInfo?.duration);
    const savedDuration = Number(fresh.progress?.duration);
    const duration = Number.isFinite(probedDuration) && probedDuration > 0 ? probedDuration
      : Number.isFinite(savedDuration) && savedDuration > 0 ? savedDuration : 0;
    const episodes = playbackContext.episodeNavigation?.current;
    const navigation = episodes?.matches(fresh) ? {
      previousEpisode: Boolean(episodes.previous), nextEpisode: Boolean(episodes.following)
    } : {};
    const picker = playbackContext.episodeNavigation?.picker;
    if (picker?.matches(fresh)) navigation.episodePicker = true;
    playbackContext.onPrepared?.(fresh);
    let result;
    try {
      result = await plugin.play({
        url,
        // The native fallback owns seek-offset handling. Do not add t here.
        fallbackUrl,
        progressUrl: absoluteUrl(sourceUrl, `/api/progress/${encodeURIComponent(id)}`),
        title: mediaDisplayTitle(fresh, channel),
        subtitle: mediaDisplaySubtitle(fresh, channel),
        mode: "gallery-media",
        videoId: id,
        progressSessionId: playbackContext.progressSessionId,
        position: playbackContext.fromBeginning ? 0 : mediaResumePosition(fresh.progress, resume ? 0 : 8),
        duration,
        ...navigation
      });
    } catch {
      return false;
    }
    if (result?.opened !== false && isActive()) {
      if (result?.episodePicker === true && navigation.episodePicker) picker.open();
      else if ((result?.episodeStep === -1 && navigation.previousEpisode) || (result?.episodeStep === 1 && navigation.nextEpisode)) {
        await episodes.select(result.episodeStep);
      }
    }
    return result?.opened !== false;
  }

  async function waitForNativeEpisodeNavigation(navigation) {
    if (!navigation?.pending) return;
    let timeout;
    try {
      const budget = new Promise(resolve => { timeout = window.setTimeout(resolve, NATIVE_EPISODE_DIRECTORY_WAIT_MS); });
      await Promise.race([navigation.pending, budget]);
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function listenForNativeProgress(signal, onCommitted) {
    const plugin = window.Capacitor?.Plugins?.FanHaoPlayer;
    if (!signal || signal.aborted || !plugin?.addListener) return Promise.resolve();
    let listener = null;
    const remove = handle => {
      try { Promise.resolve(handle?.remove()).catch(() => {}); } catch {}
    };
    signal.addEventListener("abort", () => { remove(listener); listener = null; }, { once: true });
    try {
      return Promise.resolve(plugin.addListener("progressCommitted", onCommitted)).then(handle => {
        if (signal.aborted) remove(handle);
        else listener = handle;
      }, () => {});
    } catch {
      // Older bridges may not expose listeners. Focus/visibility remain a fallback.
      return Promise.resolve();
    }
  }

  function createNativePlaySurface(panel, item = {}, streamUrl = "", channel = CHANNELS.movie, playbackContext = {}, restart) {
    const sourceUrl = playbackContext.sourceUrl || getActiveUrl();
    let currentItem = item;
    let progressRevision = 0;
    let progressSessionId = "";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "media-native-play-surface";
    button.setAttribute("aria-label", "播放");

    const visual = document.createElement("span");
    visual.className = "media-native-play-visual";
    visual.textContent = "";

    const cover = item.coverUrl ? absoluteUrl(sourceUrl, item.coverUrl) : "";
    if (cover) {
      loadPreviewImage(visual, cover, {
        cacheBaseUrl: sourceUrl,
        decorate: (img) => {
          img.className = "media-native-play-image";
        }
      });
    }

    const playMark = document.createElement("span");
    playMark.className = "media-native-play-mark";
    playMark.setAttribute("aria-hidden", "true");
    playMark.textContent = "▶";

    const label = document.createElement("span");
    label.className = "media-native-play-label";
    const isActive = () => document.body.contains(button) && getActiveUrl() === sourceUrl
      && !playbackContext.signal?.aborted && (playbackContext.isActive?.() ?? true);
    const syncLabel = () => {
      label.textContent = streamUrl ? mediaPlaybackLabel(currentItem) : "暂无播放地址";
      button.setAttribute("aria-label", label.textContent);
      const restartFocused = document.activeElement === restart;
      restart.hidden = !streamUrl || currentItem.exists === false || !mediaResumePosition(currentItem.progress);
      if (restart.hidden && restartFocused) button.focus({ preventScroll: true });
    };
    syncLabel();

    // A native Activity can return without rebuilding this WebView detail.
    // Scope listeners to the view's abort signal so old details cannot accumulate.
    let refreshing = false;
    let refreshPending = false;
    const drainProgressRefresh = async () => {
      if (!refreshPending || !isActive() || button.disabled || refreshing || document.visibilityState === "hidden") return;
      refreshPending = false;
      refreshing = true;
      const revision = progressRevision;
      try {
        const data = await fetchJson(sourceUrl, mediaDetailPath(item.id), {
          timeoutMs: 8000, signal: playbackContext.signal, cache: "no-store"
        });
        if (revision === progressRevision && isActive() && !button.disabled && document.visibilityState !== "hidden" && String(data?.item?.id || "") === String(item.id)) {
          currentItem = data.item;
          syncLabel();
        }
      } catch {} finally {
        refreshing = false;
        // Consume only a return event received during the request. A failure
        // without another event must not turn into an automatic retry loop.
        if (refreshPending) void drainProgressRefresh();
      }
    };
    const refreshProgress = () => {
      if (!isActive() || document.visibilityState === "hidden") return;
      // Keep one pending refresh while a prior read or explicit launch owns
      // the surface; focus/visibility events may arrive before either settles.
      refreshPending = true;
      return drainProgressRefresh();
    };
    if (playbackContext.signal) {
      document.addEventListener("visibilitychange", refreshProgress, { signal: playbackContext.signal });
      window.addEventListener("focus", refreshProgress, { signal: playbackContext.signal });
    }
    const progressListenerReady = playbackContext.setProgressHandler?.(event => {
      if (!isActive() || !progressSessionId || event?.mode !== "gallery-media"
        || event.videoId !== String(item.id)
        || event.progressSessionId !== progressSessionId
        || event.progressUrl !== absoluteUrl(sourceUrl, `/api/progress/${encodeURIComponent(item.id)}`)) return;
      // A final POST may finish after every return-triggered GET. Invalidate
      // older reads, then fetch authoritative progress; the event is not data.
      progressRevision += 1;
      refreshPending = true;
      void drainProgressRefresh();
    });

    button.append(visual, playMark, label);
    async function launch(fromBeginning) {
      if (button.disabled || !isActive()) return;
      if (fromBeginning && restart.hidden) return;
      const resumeDetail = playbackContext.takeResumeDetail?.();
      progressRevision += 1;
      progressSessionId = `${Date.now()}-${++mediaPlaybackSessionSequence}`;
      panel.querySelector(".media-player-error")?.remove();
      if (!streamUrl) {
        panel.append(createMediaPlayerError("没有可播放地址。"));
        return;
      }
      playbackContext.onPlayRequested?.();
      const startedAt = performance.now();
      button.disabled = true;
      restart.disabled = true;
      button.setAttribute("aria-busy", "true");
      label.textContent = "正在打开";
      if (fromBeginning) {
        restart.setAttribute("aria-busy", "true");
        restart.textContent = "正在打开…";
      }
      try {
        await progressListenerReady;
        const opened = await openNativeMediaPlayer(currentItem, streamUrl, channel, {
          sourceUrl, signal: playbackContext.signal, isActive, progressSessionId,
          resumeDetail, fromBeginning,
          episodeNavigation: playbackContext.episodeNavigation,
          onPrepared: (fresh) => { currentItem = fresh; }
        });
        if (!opened && isActive()) panel.append(createMediaPlayerError("播放器打开失败。"));
      } catch (error) {
        if (isActive()) panel.append(createMediaPlayerError(error.message || "播放信息读取失败，请重试。"));
      } finally {
        await waitForMinimumOpenTime(startedAt);
        button.removeAttribute("aria-busy");
        restart.removeAttribute("aria-busy");
        restart.textContent = "从头播放";
        button.disabled = false;
        restart.disabled = false;
        syncLabel();
        if (refreshPending) void drainProgressRefresh();
      }
    }
    button.addEventListener("click", () => launch(false));
    restart.addEventListener("click", () => launch(true));
    return button;
  }

  function waitForMinimumOpenTime(startedAt) {
    const elapsed = performance.now() - startedAt;
    const remaining = PLAY_OPEN_COOLDOWN_MS - elapsed;
    if (remaining <= 0) return Promise.resolve();
    return new Promise((resolve) => window.setTimeout(resolve, remaining));
  }

  function createMediaFactRow(item = {}, channel = CHANNELS.movie) {
    const row = document.createElement("div");
    row.className = "media-player-facts";
    for (const fact of mediaDetailFacts(item, channel).filter(Boolean).slice(0, 5)) {
      const node = document.createElement("span");
      node.textContent = fact;
      row.append(node);
    }
    return row;
  }

  function episodeListFilters(item) {
    return { tvView: "episodes", seriesKey: String(item.seriesKey || item.tvSeries?.seriesKey || "").trim(),
      category: item.category || item.tvSeries?.category || "", sort: "title" };
  }

  function createTvEpisodeNav(item = {}, playbackContext = {}) {
    const mode = normalizeChannelMode(item.mediaKind || item.type);
    const filters = episodeListFilters(item);
    const { seriesKey } = filters;
    if (!["tv", "anime"].includes(mode) || !seriesKey || !item.id || !showMediaDetail) return null;

    const row = document.createElement("div");
    row.className = "media-episode-nav";
    const sourceUrl = playbackContext.sourceUrl || getActiveUrl();
    const isCurrent = () => document.body.contains(row) && getActiveUrl() === sourceUrl
      && !playbackContext.signal?.aborted && (playbackContext.isActive?.() ?? true);

    const prev = createEpisodeNavButton("上一集");
    const picker = createEpisodeNavButton("选集");
    picker.disabled = false;
    picker.setAttribute("aria-haspopup", "dialog");
    const next = createEpisodeNavButton("下一集");
    const status = document.createElement("span");
    status.className = "media-episode-nav-status";
    const label = document.createElement("span");
    label.className = "media-episode-nav-label";
    label.textContent = "正在读取集数";
    const retry = createEpisodeNavButton("重试");
    retry.className = "media-episode-nav-retry";
    retry.setAttribute("aria-label", "重新读取集数");
    retry.hidden = true;
    status.append(label, retry);
    row.append(prev, status, picker, next);

    const pageSize = 240;
    const listKey = channelItemsPath(mode, 1, filters);
    let hint = playbackContext.episodeHint;
    if (!hint || hint.listKey !== listKey || hint.sourceUrl !== sourceUrl) hint = null;
    let loading = false;
    let currentPosition = null;
    let retryAfterConfirmation = false;
    const nativeNavigation = playbackContext.episodeNavigation;
    const matchesSeries = fresh => isCurrent() && normalizeChannelMode(fresh.mediaKind || fresh.type) === mode
      && String(fresh.seriesKey || fresh.tvSeries?.seriesKey || "").trim() === seriesKey;
    const openPicker = () => {
      if (!isCurrent()) return;
      closeEpisodePicker();
      const accountScope = captureAccountOwner(sourceUrl);
      const ownsPicker = () => isCurrent() && isAccountOwnerCurrent(accountScope);
      closeOpenEpisodePicker = openMediaEpisodePicker({
        trigger: picker, signal: playbackContext.signal, seriesKey, currentId: item.id, position: currentPosition, isCurrent: ownsPicker,
        read: ({ query, offset, limit, signal }) => fetchJson(sourceUrl, channelItemsPath(mode, limit, { ...filters, query }, offset), {
          timeoutMs: 12000, signal, cache: "no-store", accountScope
        }),
        titleFor: episode => tvEpisodeFileLabel(episode) || "剧集",
        select(episode, data, position) {
          if (!ownsPicker()) return;
          nextEpisodeNavigation = { id: episode.id, mode, seriesKey, sourceUrl, accountScope, autoplay: true,
            ...(position && data.listRevision ? { position, listKey, total: data.total, listRevision: data.listRevision, scannedAt: String(data.scannedAt || "") } : {}) };
          showMediaDetail(episode.id, mode, { replaceEpisode: true });
        },
        onClose: () => { closeOpenEpisodePicker = null; }
      });
    };
    picker.addEventListener("click", openPicker);
    if (nativeNavigation) nativeNavigation.picker = { matches: matchesSeries, open: openPicker };

    function loadEpisodes() {
      if (loading || !isCurrent()) return;
      loading = true;
      const pending = readEpisodes();
      if (nativeNavigation) {
        nativeNavigation.pending = pending;
        void pending.then(() => { if (nativeNavigation.pending === pending) nativeNavigation.pending = null; });
      }
      return pending;
    }
    async function readEpisodes() {
      row.dataset.state = "loading";
      currentPosition = null;
      if (nativeNavigation) nativeNavigation.current = null;
      row.setAttribute("aria-busy", "true");
      label.textContent = "正在读取集数";
      retry.hidden = true;
      retry.disabled = true;
      bindEpisodeNavButton(prev, null);
      bindEpisodeNavButton(next, null);
      let offset = 0, total = null, scanRevision = null, previous = null, current = null;
      const seen = new Set();
      const complete = (following, data) => {
        const accountScope = accountPayloadOwner(data) || captureAccountOwner(sourceUrl);
        const { listRevision, scannedAt } = scanRevision;
        const canNavigate = () => isCurrent() && isAccountOwnerCurrent(accountScope);
        currentPosition = current.position;
        if (nativeNavigation && listRevision) {
          const selection = { id: item.id, listKey, sourceUrl, accountScope, position: current.position, total, listRevision, scannedAt };
          nativeNavigation.current = {
            previous: current.previous,
            following,
            matches: fresh => canNavigate() && matchesSeries(fresh),
            async select(step) {
              if (!canNavigate()) return;
              const expected = step === -1 ? current.previous : following;
              const latest = await fetchEpisodeNavigationWindow(mode, filters, selection, playbackContext.signal);
              if (!canNavigate()) return;
              const episode = step === -1 ? latest?.previous : latest?.following;
              if (!expected || episode?.id !== expected.id) {
                void loadEpisodes();
                throw new Error("选集目录有变化，请重新选择要播放的剧集。");
              }
              nextEpisodeNavigation = { ...selection, id: episode.id, position: current.position + step, mode, seriesKey, autoplay: true };
              showMediaDetail(episode.id, mode, { replaceEpisode: true });
            }
          };
        }
        const bindNeighbor = (button, episode, position) => bindEpisodeNavButton(button, episode, canNavigate, mode, () => {
          nextEpisodeNavigation = listRevision ? { id: episode.id, listKey, sourceUrl, accountScope, position, total, listRevision, scannedAt } : null;
        });
        label.textContent = `第 ${current.position} / ${total} 集`;
        row.dataset.state = "ready";
        bindNeighbor(prev, current.previous, current.position - 1);
        bindNeighbor(next, following, current.position + 1);
      };
      try {
        const candidate = hint;
        hint = null;
        if (candidate && isAccountOwnerCurrent(candidate.accountScope)) {
          // The click provides an ordinal from a verified snapshot. Confirm it
          // against the current directory before offering either neighbour.
          const neighbors = await fetchEpisodeNavigationWindow(mode, filters, candidate, playbackContext.signal);
          if (!isCurrent() || !isAccountOwnerCurrent(candidate.accountScope)) return;
          if (neighbors) {
            total = candidate.total;
            scanRevision = candidate;
            current = { position: candidate.position, previous: neighbors.previous };
            complete(neighbors.following, neighbors.data);
            return;
          }
        }
        while (isCurrent()) {
          const data = await fetchJson(sourceUrl, channelItemsPath(mode, pageSize, filters, offset), {
            timeoutMs: 12000, signal: playbackContext.signal, cache: "no-store"
          });
          if (!isCurrent()) return;
          const episodes = data?.items;
          if (!Array.isArray(episodes) || episodes.length > pageSize || data.offset !== offset
            || !Number.isSafeInteger(data.total) || data.total < 0 || offset + episodes.length > data.total
            || (!episodes.length && offset < data.total) || (total !== null && data.total !== total)
            || (scanRevision !== null && (String(data.scannedAt || "") !== scanRevision.scannedAt || channelRevisionChanged(scanRevision, data)))
            || String(data.seriesKey || "") !== seriesKey) {
            throw new Error("选集目录有变化");
          }
          total = data.total;
          scanRevision = { scannedAt: String(data.scannedAt || ""), listRevision: data.listRevision };
          for (const episode of episodes) {
            const id = String(episode?.id || "").trim();
            if (!id || seen.has(id) || (episode.seriesKey && episode.seriesKey !== seriesKey)) throw new Error("选集目录有变化");
            seen.add(id);
          }
          for (let index = 0; index < episodes.length; index += 1) {
            const episode = episodes[index];
            // Stop as soon as the neighbour is known; long series need only
            // bounded pages up to this episode, never a full-library download.
            if (current) { complete(episode, data); return; }
            if (episode.id === item.id) current = { position: offset + index + 1, previous };
            previous = episode;
          }
          offset += episodes.length;
          if (offset >= total) {
            if (!current) throw new Error("当前集不在目录");
            complete(null, data);
            return;
          }
        }
      } catch (error) {
        if (!isCurrent() || error?.code === "ACCOUNT_CHANGED") return;
        row.dataset.state = "error";
        label.textContent = ["选集目录有变化", "当前集不在目录"].includes(error.message) ? error.message : "集数读取失败";
        retry.hidden = false;
        retry.disabled = false;
      } finally {
        loading = false;
        if (isCurrent()) row.removeAttribute("aria-busy");
        const retryFailedRead = retryAfterConfirmation && row.dataset.state === "error";
        retryAfterConfirmation = false;
        if (retryFailedRead) void loadEpisodes();
      }
    }
    playbackContext.setEpisodeConfirmation?.(() => {
      if (!isCurrent()) return;
      // An identical fresh detail confirms the mounted row. Keep its in-flight
      // scan, but retain one retry if the cached view's first attempt fails.
      if (loading) retryAfterConfirmation = true;
      else if (row.dataset.state === "error") void loadEpisodes();
    });
    retry.addEventListener("click", loadEpisodes);
    // The detail renderer mounts this newly created row synchronously.
    Promise.resolve().then(loadEpisodes);
    return row;
  }

  function closeEpisodePicker(restoreFocus = false) {
    return closeOpenEpisodePicker?.(restoreFocus) || false;
  }

  async function fetchEpisodeNavigationWindow(mode, filters, hint, signal) {
    const offset = Math.max(0, hint.position - 2);
    const limit = Math.min(hint.position + 1, hint.total) - offset;
    const index = hint.position - 1 - offset;
    const data = await fetchJson(hint.sourceUrl, channelItemsPath(mode, limit, filters, offset), {
      timeoutMs: 12000, signal, cache: "no-store", accountScope: hint.accountScope
    });
    const episodes = data?.items;
    if (data?.offset !== offset || data.total !== hint.total || data.seriesKey !== filters.seriesKey
      || String(data.scannedAt || "") !== hint.scannedAt || channelRevisionChanged(hint, data)
      || !Array.isArray(episodes) || episodes.length !== limit || episodes[index]?.id !== hint.id) return null;
    const ids = episodes.map(episode => String(episode?.id || "").trim());
    if (ids.includes("") || new Set(ids).size !== ids.length
      || episodes.some(episode => episode.seriesKey && episode.seriesKey !== filters.seriesKey)) return null;
    return { previous: episodes[index - 1], following: episodes[index + 1], data };
  }

  function createEpisodeNavButton(label) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.disabled = true;
    return button;
  }

  function bindEpisodeNavButton(button, episode, isCurrent, mode, beforeNavigate) {
    if (!episode?.id) {
      button.disabled = true;
      button.onclick = null;
      return;
    }
    button.disabled = false;
    button.onclick = () => {
      if (!button.disabled && isCurrent()) {
        beforeNavigate();
        showMediaDetail(episode.id, mode);
      }
    };
  }

  function mediaDetailFacts(item = {}, channel = CHANNELS.movie) {
    const mode = normalizeChannelMode(item.mediaKind || item.type);
    if (["movie", "tv", "anime", "media"].includes(mode)) {
      const metadata = mode === "tv" || mode === "anime" ? item.tvSeries || {} : item.movieMetadata || {};
      const rating = Number(item.rating ?? metadata.rating);
      return [Number.isFinite(rating) && rating > 0 && rating <= 10 ? `豆瓣 ${rating.toFixed(1)}` : "", ...(Array.isArray(metadata.genres) ? metadata.genres : Array.isArray(item.genres) ? item.genres : [])];
    }
    return [
      channel.label,
      mode === "tv" ? item.category : item.seriesName || item.category,
      item.tvSeries?.year || "",
      item.tvSeries?.rating ? `豆瓣 ${Number(item.tvSeries.rating).toFixed(1)}` : "",
      item.ext ? item.ext.toUpperCase() : "",
      formatBytes(item.size)
    ];
  }

  function mediaDisplaySubtitle(item = {}, channel = CHANNELS.movie) {
    const mode = normalizeChannelMode(item.mediaKind || item.type);
    if (["movie", "tv", "anime", "media"].includes(mode)) {
      const metadata = mode === "tv" || mode === "anime" ? item.tvSeries || {} : item.movieMetadata || {};
      return [...new Set([channel.label, item.year || metadata.year, item.category].filter(Boolean))].join(" · ");
    }
    if (mode === "tv" || mode === "anime") {
      return [item.category, item.tvSeries?.year, item.ext ? item.ext.toUpperCase() : "", formatBytes(item.size)].filter(Boolean).join(" · ");
    }
    return [channel.label, item.seriesName || item.category, item.ext ? item.ext.toUpperCase() : "", formatBytes(item.size)].filter(Boolean).join(" · ");
  }

  function mediaSeriesTitle(item = {}, channel = CHANNELS.movie) {
    return item.tvSeries?.title || item.seriesName || item.category || channel.label;
  }

  function tvEpisodeDisplayTitle(item = {}) {
    const match = String(item.title || "").match(/S(\d{1,2})E(\d{1,3})/i);
    if (!match) return item.title || "";
    const season = Number(match[1] || 0);
    const episode = Number(match[2] || 0);
    if (season > 1) return `第 ${season} 季 第 ${episode} 集`;
    return `第 ${episode} 集`;
  }

  function createMediaPlayerError(message) {
    const error = document.createElement("div");
    error.className = "media-player-error";
    error.textContent = message;
    return error;
  }

  function mediaDetailPath(id) {
    return `/api/gallery-media/${encodeURIComponent(String(id || ""))}`;
  }

  function ownsMangaDetail(owner, presentation = false) {
    return Boolean(owner && owner === mountedMangaDetail && !owner.life.signal.aborted && owner.guard()
      && owner.activeUrl === getActiveUrl() && (!owner.accountReady || isAccountOwnerCurrent(owner.account))
      && (!presentation || owner.list?.isConnected && owner.list.parentElement === els.viewContent));
  }

  function retireMangaDetailPresentation(owner) {
    owner.moreLife?.abort();
    owner.list = owner.more = owner.summary = owner.notice = null;
    owner.comic = null;
    owner.catalogSearchTrigger = null;
    owner.signature = "";
    owner.nodes = new WeakSet();
  }

  function releaseMangaDetail(owner = mountedMangaDetail) {
    if (!owner || owner !== mountedMangaDetail) return;
    mountedMangaDetail = null;
    owner.catalogSearch?.close(false);
    owner.life.abort();
    owner.guard.signal?.removeEventListener("abort", owner.onAbort);
    retireMangaDetailPresentation(owner);
  }

  function restoreMangaDetailFocus(owner) {
    if (!ownsMangaDetail(owner) || !owner.restoreFocus) return;
    if (document.activeElement === document.body) {
      const target = owner.more || [...(owner.list?.querySelectorAll("button:not(:disabled)") || [])].at(-1)
        || owner.summary?.querySelector("button:not(:disabled), a");
      if (!target?.isConnected || target.disabled) return;
      target.focus({ preventScroll: true });
    }
    owner.restoreFocus = false;
  }

  function syncMangaDetailMore(owner) {
    if (!ownsMangaDetail(owner) || !owner.more?.isConnected) return;
    owner.more.disabled = Boolean(owner.pending);
    owner.more.textContent = owner.pending ? "正在接着加载" : owner.retry ? "加载停住了，点一下重试" : owner.moreText;
  }

  async function loadMoreMangaDetail(owner) {
    if (!ownsMangaDetail(owner, true) || !owner.more?.isConnected) return;
    if (owner.pending) return owner.pending;
    owner.restoreFocus = document.activeElement === owner.more
      || document.activeElement === document.body && owner.focusedMore === owner.more;
    if (!owner.retry) increaseChannelLimit(40);
    owner.retry = false;
    owner.notice?.remove();
    owner.notice = null;
    const pending = renderMangaDetail(owner.id, owner.guard, owner);
    owner.pending = pending;
    syncMangaDetailMore(owner);
    try { await pending; }
    finally {
      owner.pending = false;
      syncMangaDetailMore(owner);
      restoreMangaDetailFocus(owner);
    }
  }

  async function renderMangaDetail(id, isActive = () => true, continuation = null) {
    let owner = continuation;
    if (!owner) {
      releaseMangaDetail();
      owner = { id: String(id || "").trim(), activeUrl: getActiveUrl(), guard: isActive,
        account: captureAccountOwner(getActiveUrl()), accountReady: false, life: new AbortController(),
        list: null, more: null, summary: null, comic: null, signature: "", pending: false, retry: false, restoreFocus: false };
      mountedMangaDetail = owner;
      owner.onAbort = () => releaseMangaDetail(owner);
      isActive.signal?.addEventListener("abort", owner.onAbort, { once: true });
      document.addEventListener("focusin", (event) => {
        owner.focusedMore = event.target === owner.more ? event.target : null;
        if (!owner.focusedMore) owner.restoreFocus = false;
      }, { signal: owner.life.signal });
    } else if (!ownsMangaDetail(owner, true)) return;
    isActive = () => ownsMangaDetail(owner);
    isActive.signal = owner.guard.signal;
    cancelChannelRequest();
    resetMangaReaderProgressTracker();
    const mangaId = String(id || "").trim();
    const path = mangaDetailPath(mangaId);
    const activeUrl = getActiveUrl();
    let renderedCache = false;
    let renderedSignature = "";

    setActiveBottom("photo");
    if (!continuation) {
      els.viewKicker.textContent = "韩漫";
      els.viewTitle.textContent = "漫画详情";
      els.viewMeta.textContent = "正在读取";
      els.viewContent.replaceChildren(createMangaLoading("正在读取漫画"));
    }
    const acceptAccount = (data) => {
      if (!owner.accountReady) { owner.account = accountPayloadOwner(data) || captureAccountOwner(activeUrl); owner.accountReady = true; }
    };

    if (!mangaId) {
      renderMessage("漫画 ID 无效。", "error");
      return;
    }

    const slowTimer = window.setTimeout(() => {
      if (renderedCache || !isActive()) return;
      const detail = els.viewContent.querySelector("[data-manga-loading-detail]");
      if (detail) detail.textContent = "电脑端响应较慢，最多再等待 10 秒";
    }, 2200);

    const cacheRead = readCachedJson(activeUrl, path).then(cached => ({ cached }), () => ({ cached: null }));
    const freshRead = fetchJson(activeUrl, path, { timeoutMs: 10000, signal: isActive.signal })
      .then(data => ({ data }), error => ({ error }));
    try {
      const first = await Promise.race([cacheRead, freshRead]);
      if (!isActive()) return;
      const cacheFirst = "cached" in first;
      if (cacheFirst || "error" in first) {
        const { cached } = cacheFirst ? first : await cacheRead;
        if (!isActive()) return;
        if (cached?.payload?.comic) {
          acceptAccount(cached.payload);
          renderedCache = true;
          renderedSignature = mangaRenderSignature(cached.payload.comic, cached.payload.update);
          renderMangaComic(cached.payload.comic, cached, cached.payload.update, owner);
        }
      }
      const result = cacheFirst ? await freshRead : first;
      if ("error" in result) throw result.error;
      if (!isActive()) return;
      const { data } = result;
      acceptAccount(data);
      if (!isActive()) return;
      writeCachedJson(activeUrl, path, data).catch(() => {});
      const nextSignature = mangaRenderSignature(data.comic, data.update);
      if (!renderedCache || nextSignature !== renderedSignature) {
        renderMangaComic(data.comic, null, data.update, owner);
      } else {
        const chapters = Array.isArray(data.comic?.chapters) ? data.comic.chapters : [];
        els.viewMeta.textContent = `${formatNumber(chapters.length || data.comic?.chapterCount || 0)} 话 · ${formatNumber(data.comic?.imageCount || 0)} 张`;
      }
      if (data.comic?.id && data.update?.status) mergeMangaTaskJob({ ...data.update, comicId: data.comic.id });
      if (mangaJobRunning(data.update)) void watchMangaUpdate(data.comic.id, data.comic);
    } catch (error) {
      if (!isActive()) return;
      if (Number(error?.status || error?.statusCode || 0) === 404) {
        releaseMangaDetail(owner);
        renderMangaDetailFailure(error);
        return;
      }
      if (renderedCache) {
        prependMangaCacheNotice("电脑端暂时未连接，当前书籍资料和目录来自手机缓存。");
      } else if (continuation) {
        owner.retry = true;
        prependMangaCacheNotice(mangaDetailFailureMessage(error));
      } else {
        renderMangaDetailFailure(error);
      }
      if (continuation) {
        const notice = els.viewContent.querySelector(".manga-cache-notice");
        owner.notice = notice;
        notice?.addEventListener("click", (event) => {
          if (ownsMangaDetail(owner) && owner.notice === notice && notice.parentElement === els.viewContent) return;
          event.preventDefault(); event.stopImmediatePropagation();
        }, { capture: true });
      }
    } finally {
      window.clearTimeout(slowTimer);
    }
  }

  function renderMangaDetailFailure(error) {
    els.viewMeta.textContent = "读取失败";
    els.viewContent.innerHTML = "";
    els.viewContent.append(createMangaFailurePanel({
      title: "漫画资料暂时打不开",
      message: mangaDetailFailureMessage(error),
      primaryLabel: "重新读取",
      primaryAction: () => renderCurrentView(),
      secondaryLabel: "返回书库",
      secondaryAction: () => {
        if (showMangaLibrary) showMangaLibrary();
        else goBack();
      }
    }));
  }

  function mangaDetailFailureMessage(error) {
    const status = Number(error?.status || error?.statusCode || 0);
    if (status === 404) return "这部漫画已从本地书库移除，或书籍资料尚未建立。";
    return mangaConnectionFailureMessage(error, "电脑端没有返回书籍资料，请稍后重新读取。");
  }

  function mangaRenderSignature(...values) {
    try {
      return JSON.stringify(values);
    } catch {
      return "";
    }
  }

  function appendMountedMangaDetail(owner, comic, signature, visible, readingProgress) {
    if (!ownsMangaDetail(owner, true) || !signature || owner.signature !== signature
      || visible.length < owner.list.children.length || visible.length < (comic.chapters || []).length && !owner.more?.isConnected) return false;
    const start = owner.list.children.length;
    for (let index = start; index < visible.length; index++) owner.list.append(createMangaChapterButton(comic, visible[index], owner, readingProgress));
    owner.comic = comic;
    owner.moreText = `向下滑动继续显示章节 ${formatNumber(visible.length)} / ${formatNumber(comic.chapters.length)}`;
    if (visible.length >= comic.chapters.length) { owner.moreLife?.abort(); owner.more?.remove(); owner.more = null; }
    syncMangaDetailMore(owner);
    return true;
  }

  function renderMangaComic(comic = {}, cacheEntry = null, update = null, owner = mountedMangaDetail) {
    if (owner && !ownsMangaDetail(owner)) return;
    const scope = ensureMangaTaskScope();
    const chapters = Array.isArray(comic.chapters) ? comic.chapters : [];
    const visible = chapters.slice(0, getChannelLimit());
    const suffix = cacheEntry ? ` · 缓存 ${cacheAgeText(cacheEntry.updatedAt)}` : "";
    const currentUpdate = update
      ? rememberMangaUpdateJob({ ...update, comicId: comic.id })
      : mangaUpdateJobs.get(comic.id) || { status: "idle" };
    const readingProgress = readMangaReadingProgress(comic.id, owner?.account || scope.accountScope);
    const signature = mangaRenderSignature(comic, currentUpdate, readingProgress);

    els.viewKicker.textContent = "韩漫";
    els.viewTitle.textContent = "书籍详情";
    els.viewMeta.textContent = `${formatNumber(chapters.length || comic.chapterCount || 0)} 话 · ${formatNumber(comic.imageCount || 0)} 张${suffix}`;
    recordMangaRecent(comic);
    if (owner && appendMountedMangaDetail(owner, comic, signature, visible, readingProgress)) return;
    const top = owner?.list?.isConnected ? window.scrollY : null;
    if (owner) retireMangaDetailPresentation(owner);
    els.viewContent.innerHTML = "";
    const summary = createMangaSummary(comic, currentUpdate, readingProgress);
    if (owner) {
      owner.summary = summary;
      summary.addEventListener("click", (event) => {
        if (ownsMangaDetail(owner) && owner.summary === summary && summary.isConnected) return;
        event.preventDefault(); event.stopImmediatePropagation();
      }, { capture: true });
    }
    els.viewContent.append(summary);

    if (!visible.length) {
      owner?.catalogSearch?.close(false);
      renderMessage("这部漫画暂时没有章节。", "quiet", false);
      return;
    }

    const list = document.createElement("div");
    list.className = "manga-chapter-list";
    if (owner) { owner.list = list; owner.comic = comic; owner.signature = signature; owner.moreLife = new AbortController(); }
    const section = document.createElement("div");
    section.className = "manga-section-title";
    const sectionTitle = document.createElement("strong");
    sectionTitle.textContent = "章节目录";
    const sectionMeta = document.createElement("span");
    sectionMeta.textContent = `${formatNumber(chapters.length || comic.chapterCount || 0)} 话`;
    section.append(sectionTitle, sectionMeta);
    if (owner && openMangaCatalogSearch) {
      const search = document.createElement("button");
      search.type = "button";
      search.className = "manga-catalog-search-trigger";
      search.textContent = "搜索章节";
      search.setAttribute("aria-haspopup", "dialog");
      owner.catalogSearchTrigger = search;
      search.addEventListener("click", () => {
        if (!ownsMangaDetail(owner, true) || !search.isConnected || owner.catalogSearchTrigger !== search) return;
        const account = owner.account;
        const isCurrent = () => ownsMangaDetail(owner, true) && isAccountOwnerCurrent(account);
        owner.catalogSearch = openMangaCatalogSearch({
          trigger: () => isCurrent() ? owner.catalogSearchTrigger : null,
          isCurrent,
          readChapters: () => owner.comic.chapters,
          canOpen: canOpenMangaChapter,
          openChapter: chapter => { if (isCurrent()) showMangaChapter?.(owner.id, chapter.index); }
        });
      });
      section.append(search);
    }
    visible.forEach((chapter) => list.append(createMangaChapterButton(comic, chapter, owner, readingProgress)));
    els.viewContent.append(section, list);
    owner?.catalogSearch?.refresh();

    if (visible.length < chapters.length) {
      const text = `向下滑动继续显示章节 ${formatNumber(visible.length)} / ${formatNumber(chapters.length)}`;
      const more = createLoadMoreButton(text, () => {
        if (owner) return loadMoreMangaDetail(owner);
        increaseChannelLimit(40);
        return renderCurrentViewPreservingScroll();
      }, owner ? { signal: owner.moreLife.signal, canAutoLoad: () => !owner.retry,
        getIdleText: () => owner.retry ? "加载停住了，点一下重试" : owner.moreText } : {});
      if (owner) { owner.more = more; owner.moreText = text; }
      els.viewContent.append(more);
    }
    if (top !== null && ownsMangaDetail(owner, true)) window.scrollTo({ top, behavior: "auto" });
    syncMangaDetailMore(owner);
  }

  function createMangaSummary(comic = {}, update = {}, readingProgress = null) {
    const scope = ensureMangaTaskScope();
    const panel = document.createElement("div");
    panel.className = "manga-detail-summary";
    panel.dataset.mangaId = String(comic.id || "");

    const hero = document.createElement("div");
    hero.className = "manga-detail-hero";

    const cover = document.createElement("div");
    cover.className = "manga-detail-cover";
    cover.textContent = thumbFallbackText(comic.title || "漫画");
    const coverUrl = comic.coverUrl ? absoluteUrl(getActiveUrl(), comic.coverUrl) : "";
    if (coverUrl) loadPreviewImage(cover, coverUrl, {
      cacheBaseUrl: getActiveUrl(),
      decorate: (image) => { image.className = "manga-detail-cover"; }
    });

    const body = document.createElement("div");
    body.className = "manga-detail-body";

    const title = document.createElement("strong");
    title.textContent = comic.title || "漫画详情";

    const source = document.createElement("span");
    source.className = "manga-detail-source";
    source.textContent = [comic.site, comic.category].filter(Boolean).join(" · ") || "本地漫画";

    const facts = document.createElement("div");
    facts.className = "manga-detail-facts";
    for (const fact of [
      comic.chapterCount !== null && comic.chapterCount !== undefined ? `${formatNumber(comic.chapterCount)} 话` : "",
      comic.doneChapterCount !== null && comic.doneChapterCount !== undefined ? `完成 ${formatNumber(comic.doneChapterCount)} 话` : "",
      comic.imageCount !== null && comic.imageCount !== undefined ? `${formatNumber(comic.imageCount)} 张` : "",
      formatDate(comic.updatedAt)
    ].filter(Boolean)) {
      const node = document.createElement("span");
      node.textContent = fact;
      facts.append(node);
    }

    const description = document.createElement("p");
    description.className = "manga-detail-description";
    const descriptionText = String(comic.description || "").trim();
    description.textContent = descriptionText || "章节目录与下载状态以电脑端采集结果为准。";
    let descriptionToggle = null;
    if (descriptionText.length > 80 || (descriptionText.match(/\r\n|\r|\n/g) || []).length > 4) {
      description.id = "mangaDetailDescription";
      description.classList.add("is-collapsed");
      descriptionToggle = document.createElement("button");
      descriptionToggle.type = "button";
      descriptionToggle.className = "manga-detail-description-toggle";
      descriptionToggle.textContent = "展开简介";
      descriptionToggle.setAttribute("aria-expanded", "false");
      descriptionToggle.setAttribute("aria-controls", description.id);
      descriptionToggle.addEventListener("click", () => {
        if (!isMangaTaskScopeCurrent(scope) || !panel.isConnected
          || els.viewContent.querySelector(".manga-detail-summary") !== panel
          || !panel.contains(description) || !panel.contains(descriptionToggle)) return;
        const collapsed = description.classList.toggle("is-collapsed");
        descriptionToggle.textContent = collapsed ? "展开简介" : "收起简介";
        descriptionToggle.setAttribute("aria-expanded", String(!collapsed));
      });
    }

    const actions = document.createElement("div");
    actions.className = "manga-detail-actions";
    const progressChapter = Array.isArray(comic.chapters)
      ? comic.chapters.find((chapter) => Number(chapter.index || 0) === Number(readingProgress?.chapterIndex || 0))
      : null;
    const continueButton = progressChapter ? document.createElement("button") : null;
    if (continueButton) {
      continueButton.type = "button";
      continueButton.className = "manga-continue";
      continueButton.textContent = `继续第 ${formatNumber(progressChapter.index)} 话 · 第 ${formatNumber(readingProgress.pageIndex)} 张`;
      continueButton.addEventListener("click", () => {
        if (!isMangaTaskScopeCurrent(scope) || !continueButton.isConnected) return;
        requestMangaResume(comic.id, progressChapter.index, readingProgress.pageIndex, scope.accountScope);
        showMangaChapter?.(comic.id, progressChapter.index);
      });
    }
    const updateButton = document.createElement("button");
    updateButton.type = "button";
    updateButton.dataset.mangaUpdate = "";
    updateButton.textContent = mangaUpdateButtonLabel(update);
    updateButton.disabled = !comic.sourceUrl || mangaJobRunning(update);
    updateButton.addEventListener("click", () => { if (isMangaTaskScopeCurrent(scope)) void startMangaUpdate(comic); });

    const wholeDownloadReady = mangaWholeDownloadReady(comic);
    const download = document.createElement(wholeDownloadReady ? "a" : "button");
    if (wholeDownloadReady) {
      download.href = absoluteUrl(getActiveUrl(), `/api/manga/${encodeURIComponent(comic.id)}/download`);
      download.textContent = "下载整本";
    } else {
      download.type = "button";
      download.disabled = true;
      download.textContent = "整本待完成";
      download.title = Number(comic.failedCount || 0) > 0
        ? `还有 ${formatNumber(comic.failedCount)} 个文件失败，请先更新重试`
        : `已完成 ${formatNumber(comic.doneChapterCount || 0)}/${formatNumber(comic.chapterCount || 0)} 话，完成后可下载整本`;
      download.setAttribute("aria-label", download.title);
    }

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.dataset.mangaDelete = "";
    remove.textContent = "删除漫画";
    remove.disabled = mangaJobRunning(update);
    remove.addEventListener("click", () => { if (isMangaTaskScopeCurrent(scope)) void deleteMangaComic(comic); });
    const favorite = createChannelFavoriteButton(mangaContentItem(comic));
    favorite.classList.add("manga-favorite");
    if (continueButton) actions.append(continueButton);
    actions.append(favorite, updateButton, download, remove);

    const jobSlot = document.createElement("div");
    jobSlot.className = "manga-job-slot";
    if (mangaDetailJobVisible(update)) jobSlot.append(createMangaJobProgress(update));
    else if (mangaTaskNoticeMatchesComic(comic)) jobSlot.append(createMangaCompletionNotice());

    body.append(title, source, facts, description);
    if (descriptionToggle) body.append(descriptionToggle);
    hero.append(cover, body);
    panel.append(hero, actions, jobSlot);
    return panel;
  }

  function mangaUpdateButtonLabel(job = {}) {
    if (mangaJobRunning(job)) {
      const pending = Number(job.pendingChapters || 0);
      const completed = Number(job.completedChapters || 0);
      return pending > 0 ? `更新中 ${Math.min(pending, completed + 1)}/${pending}` : "正在检查更新";
    }
    if (job.status === "failed") return "重试更新";
    if (job.status === "complete") return "再次更新";
    return "更新漫画";
  }

  function mangaDetailJobVisible(job = {}) {
    return mangaJobRunning(job) || job.status === "failed";
  }

  async function startMangaUpdate(comic = {}) {
    const scope = ensureMangaTaskScope();
    const mangaId = String(comic.id || "");
    if (!mangaId || mangaJobRunning(mangaUpdateJobs.get(mangaId))) return;
    const starting = { status: "starting", comicId: mangaId, title: comic.title, startedAt: new Date().toISOString(), message: "正在启动增量更新", progressPercent: 1 };
    mangaUpdateJobs.set(mangaId, starting);
    updateMangaDetailJob(mangaId, starting);
    try {
      const result = await fetchJson(scope.activeUrl, `/api/manga/${encodeURIComponent(mangaId)}/update`, {
        method: "POST",
        accountScope: scope.accountScope,
        timeoutMs: 22000
      });
      if (!isMangaTaskScopeCurrent(scope)) return;
      const job = mergeMangaTaskJob(result.job || { status: "running", message: "正在检查远程目录" });
      mangaUpdateJobs.set(mangaId, job);
      updateMangaDetailJob(mangaId, job);
      if (mangaJobRunning(job)) void watchMangaUpdate(mangaId, comic, scope);
      else if (mangaJobNeedsDetailRefresh(job)) await refreshMangaDetail(mangaId, scope, job);
    } catch (error) {
      if (!isMangaTaskScopeCurrent(scope)) return;
      const failed = { status: "failed", message: error.message || "漫画更新启动失败" };
      mangaUpdateJobs.set(mangaId, failed);
      updateMangaDetailJob(mangaId, failed);
    }
  }

  function watchMangaUpdate(mangaId, comic = {}, scope = ensureMangaTaskScope()) {
    if (!isMangaTaskScopeCurrent(scope)) return Promise.resolve(null);
    const previous = mangaUpdatePolls.get(mangaId);
    if (previous?.scope === scope) return previous.promise;
    const poll = { scope, promise: null };
    const isCurrent = () => isMangaTaskScopeCurrent(scope) && mangaUpdatePolls.get(mangaId) === poll;
    mangaUpdatePolls.set(mangaId, poll);
    poll.promise = (async () => {
      while (isCurrent() && mangaJobRunning(mangaUpdateJobs.get(mangaId))) {
        const jobId = mangaUpdateJobs.get(mangaId).id;
        const isRunning = () => {
          const current = mangaUpdateJobs.get(mangaId);
          return isCurrent() && mangaJobRunning(current) && current.id === jobId;
        };
        const data = await readRunningMangaJob(scope, `/api/manga/${encodeURIComponent(mangaId)}/update`, isRunning, () => {
          poll.readInterrupted = true;
          poll.interruptedJobId = jobId;
          updateMangaDetailJob(mangaId, mangaUpdateJobs.get(mangaId));
          syncMangaTaskManager();
        });
        if (!data || !isRunning()) continue;
        const recovered = poll.readInterrupted;
        poll.readInterrupted = false;
        const job = mergeMangaTaskJob(data.job || { status: "idle" });
        const currentJob = job.status === "idle" ? job : rememberMangaUpdateJob({ ...job, comicId: mangaId });
        if (job.status === "idle") mangaUpdateJobs.set(mangaId, job);
        updateMangaDetailJob(mangaId, currentJob);
        if (recovered) syncMangaTaskManager();
      }
      if (!isCurrent()) return null;
      const job = mangaUpdateJobs.get(mangaId) || { status: "idle" };
      if (mangaJobNeedsDetailRefresh(job)) {
        mangaUpdatePolls.delete(mangaId);
        await refreshMangaDetail(mangaId, scope, job);
      }
      return job;
    })().catch((error) => {
      if (!isCurrent()) return null;
      const failed = {
        ...(mangaUpdateJobs.get(mangaId) || {}),
        status: "failed",
        message: error.message || `《${comic.title || "漫画"}》更新状态读取失败`
      };
      mangaUpdateJobs.set(mangaId, failed);
      updateMangaDetailJob(mangaId, failed);
      return failed;
    }).finally(() => { if (mangaUpdatePolls.get(mangaId) === poll) mangaUpdatePolls.delete(mangaId); });
    return poll.promise;
  }

  function updateMangaDetailJob(mangaId, job = {}) {
    const panel = els.viewContent.querySelector(".manga-detail-summary");
    if (panel?.dataset.mangaId !== String(mangaId)) return;
    const updateButton = panel.querySelector("[data-manga-update]");
    if (updateButton) {
      updateButton.textContent = mangaUpdateButtonLabel(job);
      updateButton.disabled = mangaJobRunning(job);
    }
    const deleteButton = panel.querySelector("[data-manga-delete]");
    if (deleteButton) deleteButton.disabled = mangaJobRunning(job);
    const slot = panel.querySelector(".manga-job-slot");
    if (slot) {
      slot.replaceChildren();
      if (mangaDetailJobVisible(job)) slot.append(createMangaJobProgress(job));
      else if (job.status === "complete" && mangaTaskNoticeMatchesComic({ id: mangaId })) slot.append(createMangaCompletionNotice());
    }
  }

  function mangaJobNeedsDetailRefresh(job) {
    return job.status === "complete" || (job.status === "failed" && job.comicAvailable
      && (job.failedChapters > 0 || job.completedChapters > 0));
  }

  async function refreshMangaDetail(mangaId, scope = ensureMangaTaskScope(), job = null) {
    if (!isMangaTaskScopeCurrent(scope)) return;
    const panel = els.viewContent.querySelector(".manga-detail-summary");
    const isCurrent = () => {
      if (!isMangaTaskScopeCurrent(scope)) return false;
      if (!job) return true;
      const current = mangaUpdateJobs.get(mangaId);
      return current === job || Boolean(job.id && current?.id === job.id && current.status === job.status);
    };
    channelPageState = null;
    const path = mangaDetailPath(mangaId);
    const cacheFence = captureCachedJsonFence(scope.activeUrl, scope.accountScope);
    const data = await fetchJson(scope.activeUrl, path, { timeoutMs: 16000, accountScope: scope.accountScope }).catch(error => {
      if (!job) throw error;
      const canRetry = () => isMangaTaskScopeCurrent(scope) && panel?.isConnected && panel.dataset.mangaId === String(mangaId)
        && els.viewContent.querySelector(".manga-detail-summary") === panel;
      if (isCurrent() && canRetry()) prependMangaCacheNotice("当前仍显示上次读取的目录。", {
        title: "章节目录暂未刷新", retryLabel: "重新读取目录", canRetry
      });
      return null;
    });
    if (!data || !isCurrent()) return;
    writeCachedJson(scope.activeUrl, path, data, { fence: cacheFence }).catch(() => {});
    if (els.viewContent.querySelector(".manga-detail-summary")?.dataset.mangaId === String(mangaId)) {
      const finished = mangaUpdateJobs.get(mangaId) || data.update;
      renderMangaComic(data.comic, null, finished);
    } else if (els.viewContent.querySelector("[data-manga-task-manager]")) {
      await refreshMangaLibrary();
    }
  }

  async function deleteMangaComic(comic = {}) {
    const scope = ensureMangaTaskScope();
    const mangaId = String(comic.id || "");
    const panel = els.viewContent.querySelector(".manga-detail-summary");
    const isCurrent = () => isMangaTaskScopeCurrent(scope) && panel?.isConnected
      && panel.dataset.mangaId === mangaId && els.viewContent.querySelector(".manga-detail-summary") === panel;
    if (!mangaId || !isCurrent() || mangaJobRunning(mangaUpdateJobs.get(mangaId))) return;
    const confirmed = await requestConfirmation({
      title: "删除漫画",
      message: `确定删除《${comic.title || "这部漫画"}》吗？文件会移入可恢复的回收区。`,
      confirmLabel: "移入回收站",
      danger: true
    });
    if (!confirmed || !isCurrent()) return;
    const button = panel?.querySelector("[data-manga-delete]");
    if (button) {
      button.disabled = true;
      button.textContent = "正在删除";
    }
    try {
      await fetchJson(scope.activeUrl, `/api/manga/${encodeURIComponent(mangaId)}`, {
        method: "DELETE",
        accountScope: scope.accountScope,
        timeoutMs: 22000
      });
      if (!isMangaTaskScopeCurrent(scope)) return;
      mangaUpdateJobs.delete(mangaId);
      channelPageState = null;
      if (isCurrent()) goBack();
    } catch (error) {
      if (!isCurrent()) return;
      if (button) {
        button.disabled = false;
        button.textContent = "删除漫画";
      }
      const slot = panel?.querySelector(".manga-job-slot");
      if (slot) {
        const message = document.createElement("p");
        message.className = "manga-operation-error";
        message.textContent = error.message || "漫画删除失败";
        slot.replaceChildren(message);
      }
    }
  }

  function mangaChapterStatusLabel(status) {
    const value = String(status || "").toLowerCase();
    if (value === "done") return "已完成";
    if (value === "repaired") return "已修复";
    if (value === "partial") return "部分完成";
    if (value === "failed") return "失败";
    if (value === "pending") return "等待下载";
    return status || "";
  }

  function canOpenMangaChapter(chapter) {
    return Number(chapter.downloadedCount || chapter.imageCount || 0) > 0;
  }

  function createMangaChapterButton(comic, chapter = {}, owner = null, readingProgress = null) {
    const card = document.createElement("article");
    card.className = "manga-chapter-card";
    if (owner) owner.nodes.add(card);
    const current = () => !owner || ownsMangaDetail(owner, true) && owner.nodes.has(card) && card.parentElement === owner.list;
    card.addEventListener("click", (event) => {
      if (current()) return;
      event.preventDefault(); event.stopImmediatePropagation();
    }, { capture: true });

    const button = document.createElement("button");
    button.type = "button";
    button.className = "manga-chapter-open";
    const available = canOpenMangaChapter(chapter);
    button.disabled = !available;
    button.addEventListener("click", () => showMangaChapter?.(comic.id, chapter.index));

    const title = document.createElement("strong");
    title.textContent = chapter.title || `第 ${chapter.index || ""} 话`.trim();

    const meta = document.createElement("span");
    const progressText = Number(readingProgress?.chapterIndex || 0) === Number(chapter.index || 0)
      ? `上次读到 ${formatNumber(readingProgress.pageIndex)} / ${formatNumber(readingProgress.pageTotal)} 张`
      : "";
    meta.textContent = [
      chapter.imageCount !== null && chapter.imageCount !== undefined ? `${formatNumber(chapter.imageCount)} 张` : "",
      chapter.downloadedCount !== null && chapter.downloadedCount !== undefined ? `已缓存 ${formatNumber(chapter.downloadedCount)}` : "",
      mangaChapterStatusLabel(chapter.status),
      progressText
    ].filter(Boolean).join(" · ");

    button.append(title, meta);
    card.append(button);
    if (available) {
      const download = document.createElement("a");
      download.href = absoluteUrl(getActiveUrl(), `/api/manga/${encodeURIComponent(comic.id)}/chapters/${encodeURIComponent(chapter.index)}/download`);
      download.textContent = "下载";
      download.setAttribute("aria-label", `下载${title.textContent}`);
      card.append(download);
    } else {
      const pending = document.createElement("span");
      pending.className = "manga-chapter-pending";
      pending.textContent = "等待下载";
      card.append(pending);
    }
    return card;
  }

  async function renderMangaChapter(id, chapterIndex, isActive = () => true) {
    releaseMangaDetail();
    cancelChannelRequest();
    const previousPosition = resetMangaReaderProgressTracker();
    const mangaId = String(id || "").trim();
    const index = String(chapterIndex || "").trim();
    const activeUrl = getActiveUrl();
    const account = captureAccountOwner(activeUrl);
    const resumeRequest = consumeMangaResume(mangaId, index, account)
      || matchingMangaPosition(previousPosition, mangaId, index, account);
    const path = mangaChapterPath(mangaId, index);
    let renderedCache = false;
    let renderedSignature = "";
    let cacheAccount = null;
    const ownsRead = () => isActive() && !isActive.signal?.aborted && activeUrl === getActiveUrl()
      && (!cacheAccount || isAccountOwnerCurrent(cacheAccount));
    const matchesChapter = data => Number(data?.chapter?.index) === Number(index) && Array.isArray(data?.chapter?.images)
      && (!data.comic?.id || String(data.comic.id) === mangaId);

    setActiveBottom("photo");
    els.viewKicker.textContent = "韩漫阅读";
    els.viewTitle.textContent = "章节";
    els.viewMeta.textContent = "正在读取";
    els.viewContent.replaceChildren(createMangaLoading("正在读取章节"));

    if (!mangaId || !index) {
      renderMessage("章节参数无效。", "error");
      return;
    }

    const slowTimer = window.setTimeout(() => {
      if (renderedCache || !ownsRead()) return;
      const detail = els.viewContent.querySelector("[data-manga-loading-detail]");
      if (detail) detail.textContent = "电脑端响应较慢，最多再等待 10 秒";
    }, 2200);

    try {
      const cacheRead = readCachedJson(activeUrl, path).catch(() => null);
      const freshRead = fetchJson(activeUrl, path, { timeoutMs: 10000, signal: isActive.signal }).then(data => {
        if (!matchesChapter(data)) throw new Error("章节资料已变化，请重新读取。");
        return { data };
      }).catch(error => ({ error }));
      const first = await Promise.race([cacheRead.then(cached => ({ cached })), freshRead]);
      if (!ownsRead()) return;
      const cacheFirst = "cached" in first;
      if (cacheFirst || first.error) {
        const cached = cacheFirst ? first.cached : await cacheRead;
        if (!ownsRead()) return;
        if (matchesChapter(cached?.payload)) {
          const owner = accountPayloadOwner(cached.payload) || captureAccountOwner(activeUrl);
          if (isAccountOwnerCurrent(owner)) {
            cacheAccount = owner;
            renderedCache = true;
            renderedSignature = mangaRenderSignature(cached.payload.comic, cached.payload.chapter);
            renderMangaChapterData(mangaId, cached.payload, cached, resumeRequest, isActive.signal);
          }
        }
      }
      const { data, error } = cacheFirst ? await freshRead : first;
      if (!ownsRead()) return;
      if (error) throw error;
      const freshAccount = accountPayloadOwner(data) || captureAccountOwner(activeUrl);
      if (!isAccountOwnerCurrent(freshAccount)) return;
      writeCachedJson(activeUrl, path, data).catch(() => {});
      if (!renderedCache || mangaRenderSignature(data.comic, data.chapter) !== renderedSignature) {
        renderMangaChapterData(mangaId, data, null, resumeRequest, isActive.signal);
      } else {
        const images = Array.isArray(data.chapter?.images) ? data.chapter.images : [];
        const navigation = data.chapter?.navigation || {};
        const chapterPositionText = Number(navigation.total || 0) > 0
          ? ` · 第 ${formatNumber(navigation.position)} / ${formatNumber(navigation.total)} 话`
          : "";
        if (!els.viewMeta.textContent.includes("读到")) {
          els.viewMeta.textContent = `${formatNumber(images.length || data.chapter?.imageCount || 0)} 张${chapterPositionText}`;
        }
      }
    } catch (error) {
      if (!ownsRead()) return;
      if (renderedCache) {
        prependMangaCacheNotice("电脑端暂时未连接，当前章节仍可继续阅读。");
      } else {
        renderMangaChapterFailure(mangaId, error, () => {
          if (!ownsRead()) return;
          if (resumeRequest) requestMangaResume(mangaId, index, resumeRequest.pageIndex, account);
          renderCurrentView();
        });
      }
    } finally {
      window.clearTimeout(slowTimer);
    }
  }

  function createMangaLoading(titleText) {
    const panel = document.createElement("div");
    panel.className = "loading-row manga-reader-loading";
    panel.setAttribute("role", "status");
    panel.setAttribute("aria-live", "polite");
    const indicator = document.createElement("i");
    indicator.setAttribute("aria-hidden", "true");
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = titleText;
    const detail = document.createElement("span");
    detail.dataset.mangaLoadingDetail = "";
    detail.textContent = "正在连接电脑端";
    copy.append(title, detail);
    panel.append(indicator, copy);
    return panel;
  }

  function prependMangaCacheNotice(detailText, { title: headline = "正在使用手机缓存", retryLabel = "重新连接", canRetry = null } = {}) {
    if (els.viewContent.querySelector(".manga-cache-notice")) return;
    const notice = document.createElement("aside");
    notice.className = "manga-cache-notice";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = headline;
    const detail = document.createElement("span");
    detail.textContent = detailText;
    copy.append(title, detail);
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = retryLabel;
    retry.addEventListener("click", () => { if (!canRetry || canRetry()) renderCurrentViewPreservingScroll(); });
    notice.append(copy, retry);
    els.viewContent.prepend(notice);
  }

  function renderMangaChapterFailure(mangaId, error, retry) {
    els.viewMeta.textContent = "读取失败";
    els.viewContent.innerHTML = "";
    els.viewContent.append(createMangaFailurePanel({
      title: "章节暂时打不开",
      message: mangaChapterFailureMessage(error),
      primaryLabel: "重新读取",
      primaryAction: retry,
      secondaryLabel: "返回目录",
      secondaryAction: () => showMangaCatalog?.(mangaId)
    }));
  }

  function createMangaFailurePanel(options = {}) {
    const panel = document.createElement("section");
    panel.className = "manga-connection-failure";
    const mark = document.createElement("span");
    mark.className = "manga-connection-failure-mark";
    mark.textContent = "!";
    mark.setAttribute("aria-hidden", "true");
    const title = document.createElement("strong");
    title.textContent = options.title || "内容暂时打不开";
    const detail = document.createElement("p");
    detail.textContent = options.message || "电脑端暂时没有返回内容。";
    const actions = document.createElement("div");
    actions.className = "manga-connection-failure-actions";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = options.primaryLabel || "重新读取";
    retry.addEventListener("click", () => options.primaryAction?.());
    actions.append(retry);
    if (options.secondaryLabel && options.secondaryAction) {
      const secondary = document.createElement("button");
      secondary.type = "button";
      secondary.textContent = options.secondaryLabel;
      secondary.addEventListener("click", () => options.secondaryAction());
      actions.append(secondary);
    } else {
      actions.classList.add("single");
    }
    panel.append(mark, title, detail, actions);
    return panel;
  }

  function mangaChapterFailureMessage(error) {
    const status = Number(error?.status || error?.statusCode || 0);
    if (status === 404) return "本话尚未下载完成，或本地章节文件已经移除。";
    return mangaConnectionFailureMessage(error, "电脑端没有返回章节内容，请稍后重新读取。");
  }

  function mangaConnectionFailureMessage(error, fallback) {
    const message = String(error?.message || "");
    if (/超时|failed to fetch|network|load failed|fetch failed/i.test(message)) {
      return "无法连接电脑端，请确认后台已启动，并保持手机与电脑的连接。";
    }
    return message || fallback;
  }

  function ensureMangaPageLimit(requiredLimit) {
    // Slow connections increase the window in small steps; include the target now.
    while (getMangaImageLimit() < requiredLimit) {
      const before = getMangaImageLimit();
      increaseMangaImageLimit(requiredLimit - before);
      if (getMangaImageLimit() <= before) break;
    }
    return Math.max(getMangaImageLimit(), requiredLimit);
  }

  function renderMangaChapterData(mangaId, data = {}, cacheEntry = null, requestedPosition = null, signal = null) {
    const previousPosition = resetMangaReaderProgressTracker();
    const comic = data.comic || {};
    const chapter = data.chapter || {};
    const images = Array.isArray(chapter.images) ? chapter.images : [];
    const navigation = chapter.navigation || {};
    const activeUrl = getActiveUrl();
    const account = accountPayloadOwner(data) || captureAccountOwner(activeUrl);
    const previousMatch = matchingMangaPosition(previousPosition, mangaId, chapter.index, account);
    const position = previousMatch || matchingMangaPosition(requestedPosition, mangaId, chapter.index, account);
    const previousJump = previousMatch
      ? els.viewContent.querySelector(".manga-reader-page-jump:not([hidden])") : null;
    const jumpDraft = previousJump ? {
      value: previousJump.querySelector("input").value,
      focused: previousJump.contains(document.activeElement)
    } : null;
    const requestedPage = Math.max(1, Math.floor(Number(position?.pageIndex) || 1));
    const resumeRequest = position ? {
      ...position,
      pageIndex: Math.min(images.length || 1, requestedPage)
    } : null;
    const visible = images.slice(0, ensureMangaPageLimit(resumeRequest?.pageIndex || 1));
    const suffix = cacheEntry ? ` · 缓存 ${cacheAgeText(cacheEntry.updatedAt)}` : "";
    const chapterPositionText = Number(navigation.total || 0) > 0
      ? ` · 第 ${formatNumber(navigation.position)} / ${formatNumber(navigation.total)} 话`
      : "";

    els.viewKicker.textContent = comic.title || "韩漫阅读";
    els.viewTitle.textContent = chapter.title || `第 ${chapter.index || ""} 话`.trim();
    els.viewMeta.textContent = `${formatNumber(images.length || chapter.imageCount || 0)} 张${chapterPositionText}${suffix}`;
    els.viewContent.innerHTML = "";
    recordMangaChapterRecent(mangaId, comic, chapter);
    const title = document.createElement("h3");
    title.className = "manga-reader-title";
    title.textContent = els.viewTitle.textContent;
    els.viewContent.append(title, createMangaChapterNavigation(mangaId, navigation, { chapterIndex: chapter.index }));

    if (!visible.length) {
      renderMessage("这一话暂时没有图片。", "quiet", false);
      return;
    }

    const list = document.createElement("div");
    list.className = "manga-reader-list";
    const viewerItems = images
      .map((image) => ({
        url: absoluteUrl(getActiveUrl(), image.url),
        title: image.name || `${chapter.title || "章节"} ${image.index || ""}`.trim()
      }))
      .filter((item) => item.url);
    visible.forEach((image, position) => list.append(createMangaPage(mangaId, chapter, image, viewerItems, { position: position + 1 })));
    let visibleCount = visible.length;
    let more = null;
    const ownsReader = () => mangaReaderProgressTracker === tracker && list.isConnected && !signal?.aborted
      && activeUrl === getActiveUrl() && isAccountOwnerCurrent(account);
    const appendThrough = (limit) => {
      const nextLimit = Math.min(images.length, limit);
      if (nextLimit <= visibleCount) return;
      const nextPages = images.slice(visibleCount, nextLimit).map((image, offset) =>
        createMangaPage(mangaId, chapter, image, viewerItems, { position: visibleCount + offset + 1 }));
      list.append(...nextPages);
      tracker.observePages(nextPages);
      visibleCount = nextLimit;
      const nextMore = visibleCount < images.length ? makeLoadMore() : null;
      if (nextMore) more?.replaceWith(nextMore);
      else more?.remove();
      more = nextMore;
    };
    const makeLoadMore = () => createLoadMoreButton(
      `向下滑动继续显示 ${formatNumber(visibleCount)} / ${formatNumber(images.length)}`, () => {
        if (!ownsReader()) return;
        increaseMangaImageLimit(12);
        appendThrough(Math.max(visibleCount + 12, getMangaImageLimit()));
      }, { signal }
    );
    const resumeMountedPage = (pageIndex, explicit = false) => {
      if (!ownsReader()) return false;
      if (cacheEntry && Number(pageIndex) > images.length) {
        requestMangaResume(mangaId, chapter.index, pageIndex, account);
        renderCurrentView();
        return true;
      }
      const target = Math.min(images.length, Math.max(1, Math.floor(Number(pageIndex) || 1)));
      if (target > visibleCount) appendThrough(ensureMangaPageLimit(target));
      if (explicit) {
        const row = list.children[target - 1];
        if (!row) return false;
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
      }
      restoreRequestedMangaPage({ pageIndex: target, explicit }, list, tracker);
      return true;
    };
    const progress = createMangaReaderProgress(mangaId, comic, chapter, images, navigation, list, {
      suppressResume: Boolean(resumeRequest),
      onResume: resumeMountedPage,
      onJump: page => resumeMountedPage(page, true),
      isCurrent: ownsReader,
      jumpDraft, account
    });
    els.viewContent.append(progress, list);
    if (visible.length < images.length) {
      more = makeLoadMore();
      els.viewContent.append(more);
    }
    els.viewContent.append(createMangaChapterNavigation(mangaId, navigation, {
      bottom: true,
      chapterIndex: chapter.index
    }));
    const tracker = bindMangaReaderProgress(mangaId, comic, chapter, images, navigation, list, progress, {
      resumeRequest, signal, account, activeUrl,
      pendingResumePage: cacheEntry && requestedPage > images.length ? requestedPage : null
    });
    bindMangaImageRetry(list, ownsReader);
    restoreRequestedMangaPage(resumeRequest, list, tracker);
    if (jumpDraft?.focused) progress.querySelector(".manga-reader-page-jump input")?.focus({ preventScroll: true });
  }

  function createMangaChapterNavigation(mangaId, navigation = {}, options = {}) {
    const row = document.createElement("nav");
    row.className = `manga-chapter-navigation${options.bottom ? " is-bottom" : ""}`;
    row.setAttribute("aria-label", options.bottom ? "章节末尾导航" : "章节导航");

    const previous = document.createElement("button");
    previous.type = "button";
    previous.textContent = "上一话";
    previous.disabled = !navigation.previous?.index;
    if (navigation.previous?.index) {
      previous.setAttribute("aria-label", `上一话：${navigation.previous.title || navigation.previous.index}`);
      previous.addEventListener("click", () => showMangaChapter?.(mangaId, navigation.previous.index, { replace: true }));
    }

    const catalog = document.createElement("button");
    catalog.type = "button";
    catalog.className = "manga-chapter-position";
    catalog.textContent = Number(navigation.total || 0) > 0
      ? `目录 ${formatNumber(navigation.position)}/${formatNumber(navigation.total)}`
      : "目录";
    catalog.setAttribute("aria-label", "返回章节目录");
    catalog.addEventListener("click", () => showMangaCatalog?.(mangaId));

    const download = document.createElement("a");
    download.className = "manga-chapter-download";
    download.href = absoluteUrl(getActiveUrl(), `/api/manga/${encodeURIComponent(mangaId)}/chapters/${encodeURIComponent(options.chapterIndex || "")}/download`);
    download.textContent = "下载";
    download.setAttribute("aria-label", "下载本话");

    const next = document.createElement("button");
    next.type = "button";
    next.textContent = "下一话";
    next.disabled = !navigation.next?.index;
    if (navigation.next?.index) {
      next.setAttribute("aria-label", `下一话：${navigation.next.title || navigation.next.index}`);
      next.addEventListener("click", () => showMangaChapter?.(mangaId, navigation.next.index, { replace: true }));
    }

    row.append(previous, catalog, download, next);
    return row;
  }

  function createMangaReaderProgress(mangaId, comic = {}, chapter = {}, images = [], navigation = {}, list, options = {}) {
    const progress = document.createElement("div");
    progress.className = "manga-reader-progress";
    const copy = document.createElement("div");
    const current = document.createElement("strong");
    current.dataset.mangaProgressCurrent = "";
    current.textContent = `第 1 / ${formatNumber(images.length || chapter.imageCount || 0)} 张`;
    const chapterCopy = document.createElement("span");
    chapterCopy.textContent = Number(navigation.total || 0) > 0
      ? `第 ${formatNumber(navigation.position)} / ${formatNumber(navigation.total)} 话`
      : (chapter.title || "本话");
    copy.append(current, chapterCopy);

    const track = document.createElement("div");
    track.className = "manga-reader-progress-track";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-label", "本话阅读进度");
    track.setAttribute("aria-valuemin", "1");
    track.setAttribute("aria-valuemax", String(Math.max(1, images.length || chapter.imageCount || 1)));
    track.setAttribute("aria-valuenow", "1");
    const fill = document.createElement("i");
    fill.dataset.mangaProgressFill = "";
    fill.style.width = `${images.length ? 100 / images.length : 0}%`;
    track.append(fill);
    progress.append(copy, track);

    const actions = document.createElement("div");
    actions.className = "manga-reader-progress-actions";
    const saved = readMangaReadingProgress(mangaId, options.account);
    if (!options.suppressResume && Number(saved?.chapterIndex || 0) === Number(chapter.index || 0) && Number(saved?.pageIndex || 0) > 1) {
      const resume = document.createElement("button");
      resume.type = "button";
      resume.className = "manga-reader-resume";
      resume.textContent = `回到第 ${formatNumber(saved.pageIndex)} 张`;
      resume.addEventListener("click", () => {
        if (resume.isConnected && options.onResume?.(saved.pageIndex)) resume.remove();
      });
      actions.append(resume);
    }
    if (images.length > 1 && options.onJump) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "manga-reader-page-jump-toggle";
      toggle.textContent = "跳到页码";
      toggle.setAttribute("aria-controls", "mangaReaderPageJump");
      const jump = createImagePageJump({
        getPageCount: () => images.length,
        isCurrent: options.isCurrent,
        onJump: page => {
          if (!options.onJump(page)) return false;
          setOpen(false);
          return true;
        }
      });
      const setOpen = open => {
        jump.form.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
      };
      jump.form.id = "mangaReaderPageJump";
      jump.form.classList.add("manga-reader-page-jump");
      jump.input.value = options.jumpDraft?.value || "";
      setOpen(Boolean(options.jumpDraft));
      toggle.addEventListener("click", () => {
        if (!toggle.isConnected || !options.isCurrent()) return;
        setOpen(jump.form.hidden);
        if (!jump.form.hidden) jump.input.focus({ preventScroll: true });
      });
      actions.append(toggle);
      progress.append(actions, jump.form);
    } else if (actions.childElementCount) progress.append(actions);
    return progress;
  }

  function bindMangaReaderProgress(mangaId, comic = {}, chapter = {}, images = [], navigation = {}, list, progress, options = {}) {
    resetMangaReaderProgressTracker();
    const pages = [...(list?.querySelectorAll(".manga-reader-page") || [])];
    if (!pages.length) return;
    const total = Math.max(1, Number(images.length || chapter.imageCount || pages.length));
    let activePage = 0;
    let recordedPage = 0;
    let pendingProgress = null;
    let timer = 0;
    let observer = null;
    let disposed = false;
    let restoring = Boolean(options.resumeRequest);
    let pendingResumePage = options.pendingResumePage;
    let restoreCleanup = () => {};
    const visiblePages = new Map();
    const { account, activeUrl } = options;

    const flush = () => {
      window.clearTimeout(timer);
      timer = 0;
      if (!pendingProgress) return;
      const readingProgress = pendingProgress;
      pendingProgress = null;
      writeMangaReadingProgress(mangaId, readingProgress, comic.title, account);
      if (activeUrl !== getActiveUrl() || !isMangaReadingScopeCurrent(account)) return;
      recordRecentContent({
        ...mangaChapterContentItem(mangaId, comic, chapter),
        meta: `第 ${formatNumber(navigation.position || chapter.index)} 话 · 读到 ${formatNumber(readingProgress.pageIndex)} / ${formatNumber(total)} 张`
      });
    };

    const update = (pageIndex, persist = true) => {
      if (disposed || !list.isConnected) return;
      const current = Math.min(total, Math.max(1, Number(pageIndex || 1)));
      if (current === activePage && persist && recordedPage === current) return;
      if (!restoring && persist && current !== activePage) pendingResumePage = null;
      activePage = current;
      const label = progress?.querySelector("[data-manga-progress-current]");
      const fill = progress?.querySelector("[data-manga-progress-fill]");
      const track = fill?.parentElement;
      if (label) label.textContent = `第 ${formatNumber(current)} / ${formatNumber(total)} 张`;
      if (fill) fill.style.width = `${Math.min(100, (current / total) * 100)}%`;
      track?.setAttribute("aria-valuenow", String(current));
      const chapterText = Number(navigation.total || 0) > 0
        ? ` · 第 ${formatNumber(navigation.position)} / ${formatNumber(navigation.total)} 话`
        : "";
      els.viewMeta.textContent = `${formatNumber(total)} 张 · 读到第 ${formatNumber(current)} 张${chapterText}`;
      // A short cached chapter may display its last page while the requested
      // saved page is still unavailable. That temporary anchor is not progress.
      if (!persist || pendingResumePage) return;
      recordedPage = current;
      pendingProgress = {
        chapterIndex: chapter.index,
        chapterTitle: chapter.title,
        chapterPosition: navigation.position,
        chapterTotal: navigation.total,
        pageIndex: current,
        pageTotal: total
      };
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, 420);
    };

    const onHidden = () => {
      if (document.visibilityState === "hidden") onPageHide();
    };
    const onPageHide = () => { restoreCleanup(); flush(); };
    const onAbort = () => {
      if (mangaReaderProgressTracker === tracker) resetMangaReaderProgressTracker();
    };
    const tracker = {
      update,
      observePages: (nextPages) => {
        if (disposed) return;
        pages.push(...nextPages);
        nextPages.forEach((page) => observer?.observe(page));
      },
      setRestoring: (value, explicit = false) => {
        if (explicit) pendingResumePage = null;
        restoring = value;
      },
      setRestoreCleanup: (cleanup) => { restoreCleanup(); restoreCleanup = cleanup; },
      snapshot: () => ({
        mangaId, chapterIndex: chapter.index, pageIndex: pendingResumePage || activePage || 1,
        source: account.origin, owner: account.owner, revision: account.revision,
        offset: !pendingResumePage && !restoring && pages[activePage - 1]?.isConnected
          ? pages[activePage - 1].getBoundingClientRect().top
          : Number(options.resumeRequest?.offset ?? 60)
      }),
      dispose: () => {
        restoreCleanup();
        flush();
        disposed = true;
        observer?.disconnect();
        document.removeEventListener("visibilitychange", onHidden);
        window.removeEventListener("pagehide", onPageHide);
        options.signal?.removeEventListener("abort", onAbort);
      }
    };
    mangaReaderProgressTracker = tracker;
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    options.signal?.addEventListener("abort", onAbort, { once: true });

    update(options.resumeRequest?.pageIndex || 1, false);
    if (progress?.querySelector(".manga-reader-resume")) recordedPage = activePage;
    if ("IntersectionObserver" in window) {
      observer = new IntersectionObserver((entries) => {
        if (disposed || !list.isConnected) return;
        for (const entry of entries) {
          if (entry.isIntersecting) visiblePages.set(entry.target, entry);
          else visiblePages.delete(entry.target);
        }
        if (restoring || !visiblePages.size) return;
        const best = [...visiblePages.values()].sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        update(Number(best.target.dataset.mangaPagePosition || 1));
      }, {
        root: null,
        rootMargin: "-38% 0px -46% 0px",
        threshold: [0, 0.01, 0.25, 0.6]
      });
      pages.forEach((page) => observer.observe(page));
    } else update(activePage);
    return tracker;
  }

  function restoreRequestedMangaPage(request, list, tracker) {
    if (!request || !tracker) return;
    const target = list?.querySelector(`[data-manga-page-position="${Number(request.pageIndex)}"]`);
    if (!target) return;
    let frame = 0;
    let stopped = false;
    let resizeObserver = null;
    const offset = Number.isFinite(Number(request.offset)) ? Number(request.offset) : 60;
    const align = () => {
      frame = 0;
      if (stopped || !target.isConnected) return;
      const distance = target.getBoundingClientRect().top - offset;
      if (Math.abs(distance) > 1) window.scrollBy({ top: distance, behavior: "instant" });
    };
    const schedule = () => {
      if (!stopped && !frame) frame = window.requestAnimationFrame(align);
    };
    const onKey = (event) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) stop();
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      resizeObserver?.disconnect();
      list.removeEventListener("load", schedule, true);
      list.removeEventListener("error", schedule, true);
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchstart", stop);
      window.removeEventListener("pointerdown", stop);
      window.removeEventListener("keydown", onKey);
      tracker.setRestoring(false);
    };
    const timeout = window.setTimeout(stop, 10_000);
    tracker.setRestoreCleanup(stop);
    tracker.setRestoring(true, request.explicit);
    tracker.update(request.pageIndex);
    // Keep the anchor stable as slow images expand, but never fight user scrolling.
    list.addEventListener("load", schedule, true);
    list.addEventListener("error", schedule, true);
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchstart", stop, { passive: true });
    window.addEventListener("pointerdown", stop, { passive: true });
    window.addEventListener("keydown", onKey);
    if ("ResizeObserver" in window) {
      resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(els.viewContent);
    }
    schedule();
  }

  function resetMangaReaderProgressTracker() {
    const tracker = mangaReaderProgressTracker;
    const position = tracker?.snapshot() || null;
    mangaReaderProgressTracker = null;
    tracker?.dispose();
    return position;
  }

  function createMangaPage(mangaId, chapter = {}, image = {}, viewerItems = [], options = {}) {
    const imageUrl = absoluteUrl(getActiveUrl(), image.url);
    const page = document.createElement("div");
    page.className = "manga-reader-page";
    page.dataset.mangaPagePosition = String(Math.max(1, Number(options.position || image.index || 1)));

    const fallback = document.createElement("span");
    fallback.textContent = formatNumber(image.index || 0);
    page.append(fallback);

    if (imageUrl) {
      const img = document.createElement("img");
      img.alt = image.name || `${chapter.title || "章节"} ${image.index || ""}`.trim();
      if (Number(image.width || 0) > 0 && Number(image.height || 0) > 0) {
        img.width = Number(image.width);
        img.height = Number(image.height);
      }
      img.loading = Number(image.index || 0) <= 2 ? "eager" : "lazy";
      if (img.loading === "eager") img.fetchPriority = "high";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.src = imageUrl;
      page.append(img);
    }

    return page;
  }

  function bindMangaImageRetry(list, ownsReader) {
    const selector = ".manga-reader-page-retry";
    // Image load/error do not bubble. Capture once on the chapter list, also
    // covering pages that are appended later.
    const settle = ({ target: image, type }) => {
      if (image.tagName !== "IMG" || !ownsReader() || !image.complete) return;
      const page = image.parentElement;
      const loaded = type === "load";
      if (page?.parentElement !== list || loaded !== Boolean(image.naturalWidth)) return;
      let retry = page.querySelector(selector);
      if (loaded) {
        if (!retry) return;
        if (document.activeElement === retry) {
          page.tabIndex = -1;
          page.focus({ preventScroll: true });
        }
        retry.remove();
        return;
      }
      if (!retry) {
        retry = document.createElement("button");
        retry.type = "button";
        retry.className = "manga-reader-page-retry";
        page.append(retry);
      }
      retry.removeAttribute("aria-disabled");
      retry.removeAttribute("aria-busy");
      retry.textContent = `重试第 ${formatNumber(page.dataset.mangaPagePosition)} 张`;
    };
    list.addEventListener("load", settle, true);
    list.addEventListener("error", settle, true);
    list.addEventListener("click", event => {
      const retry = event.target.closest?.(selector);
      if (!retry || retry.getAttribute("aria-disabled") === "true" || !ownsReader()) return;
      const image = retry.parentElement?.querySelector("img[src]");
      if (!image?.complete || image.naturalWidth) return;
      retry.setAttribute("aria-disabled", "true");
      retry.setAttribute("aria-busy", "true");
      retry.textContent = "正在重试…";
      const source = image.getAttribute("src");
      image.removeAttribute("src");
      image.src = source;
    });
  }

  function mangaDetailPath(id) {
    return `/api/manga/${encodeURIComponent(String(id || ""))}`;
  }

  function mangaChapterPath(id, chapterIndex) {
    return `/api/manga/${encodeURIComponent(String(id || ""))}/chapters/${encodeURIComponent(String(chapterIndex || ""))}`;
  }

  function photoContentItem(album = {}) {
    return {
      view: "photoDetail",
      params: { id: album.id },
      type: "photo",
      label: "套图",
      title: album.title || album.personName || "套图详情",
      subtitle: [album.photoSite || album.category, album.personName, album.archiveDate].filter(Boolean).join(" · "),
      meta: [
        album.imageCount !== null && album.imageCount !== undefined ? `${formatNumber(album.imageCount)} 张` : "",
        formatBytes(album.size)
      ].filter(Boolean).join(" · "),
      coverUrl: album.coverUrl || album.images?.[0]?.url || "",
      fallback: album.title || album.personName || "套图"
    };
  }

  function recordPhotoRecent(album = {}) {
    if (!album.id) return;
    recordRecentContent(photoContentItem(album));
  }

  function mangaContentItem(comic = {}) {
    return {
      view: "mangaDetail",
      params: { id: comic.id },
      type: "manga",
      label: "韩漫",
      title: comic.title || "漫画详情",
      subtitle: [comic.site, comic.category].filter(Boolean).join(" · "),
      meta: [
        comic.chapterCount !== null && comic.chapterCount !== undefined ? `${formatNumber(comic.chapterCount)} 话` : "",
        comic.imageCount !== null && comic.imageCount !== undefined ? `${formatNumber(comic.imageCount)} 张` : ""
      ].filter(Boolean).join(" · "),
      coverUrl: comic.coverUrl || "",
      fallback: comic.title || "韩漫"
    };
  }

  function recordMangaRecent(comic = {}) {
    if (!comic.id) return;
    recordRecentContent(mangaContentItem(comic));
  }

  function mangaChapterContentItem(mangaId, comic = {}, chapter = {}) {
    return {
      view: "mangaChapter",
      params: { id: mangaId, chapterIndex: chapter.index },
      type: "manga",
      label: "韩漫阅读",
      title: comic.title || chapter.title || "漫画章节",
      subtitle: chapter.title || "",
      meta: chapter.imageCount !== null && chapter.imageCount !== undefined ? `${formatNumber(chapter.imageCount)} 张` : "",
      coverUrl: chapter.coverUrl || chapter.images?.[0]?.url || comic.coverUrl || "",
      fallback: comic.title || chapter.title || "韩漫"
    };
  }

  function recordMangaChapterRecent(mangaId, comic = {}, chapter = {}) {
    if (!mangaId || !chapter.index) return;
    recordRecentContent(mangaChapterContentItem(mangaId, comic, chapter));
  }

  function mediaContentItem(item = {}, channel = CHANNELS.movie, mode = "movie") {
    return {
      view: "mediaDetail",
      params: { id: item.id, mode },
      type: mode,
      label: channel.label,
      title: mediaDisplayTitle(item, channel),
      subtitle: [item.seriesName, item.category].filter(Boolean).join(" · "),
      meta: [item.ext ? item.ext.toUpperCase() : "", formatBytes(item.size)].filter(Boolean).join(" · "),
      coverUrl: item.coverUrl || "",
      fallback: mediaDisplayTitle(item, channel)
    };
  }

  function recordMediaRecent(item = {}, channel = CHANNELS.movie, mode = "movie") {
    if (!item.id) return;
    recordRecentContent(mediaContentItem(item, channel, mode));
  }

  return {
    deactivate: () => { photoResumeRequest = nextMediaResume = nextEpisodeNavigation = null; closeEpisodePicker(); releaseMangaDetail(); cancelChannelRequest(); cancelPhotoAdjacentRead(); cancelPhotoViewerRequest(); resetPreviewImageObserver(); resetMangaReaderProgressTracker(); },
    closeEpisodePicker,
    renderChannel,
    renderPhotoDetail,
    renderMangaDetail,
    renderMangaChapter,
    renderMediaDetail,
    channelLabel: (mode) => channelConfig(mode).label
  };
}







