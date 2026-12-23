import { filterViewKeys, filterViewUrl, installFilterViews, writeFilterViewUrl } from "./filter-views.js?v=20261218-jasna";
import { createJasnaCounter, jasnaDetails, jasnaFilterLabel, prepareJasnaFilters } from "../jasna.js";
import { fullLtxCatalogRejection } from "./catalog-validation.js";
import { decodeLocalFilters, encodeLocalFilters, installLocalFilterControls } from "./local-status-filters.js";
import { installSeriesCards } from "./series-cards.js?v=20261209-series-cards";
import { baseWorkFilter } from "../work-filter-condition.js";

const $ = (id) => document.getElementById(id);
function catalogScope(params) {
  if (params.get("source") !== "clm") return "ltx";
  return params.get("quality") === "all" ? "clm-all" : "clm-4k";
}
const defaultFilterFor = (scope) => scope === "clm-4k" ? "non4k" : "all";
const sourceParams = new URLSearchParams(location.search);
const currentScope = catalogScope(sourceParams);
const clmSource = currentScope !== "ltx";
const clm4kOnly = currentScope === "clm-4k";
const catalogEndpoint = clmSource ? "/api/fanhao/clm" : "/api/fanhao/ltx";
const defaultLocalFilter = defaultFilterFor(currentScope);
const localFilterKey = `fanhao.ltx.localFilters.${currentScope}`;
let localFilters = [];
let jasnaFilters = [];
let jasnaOptionsSource;
const includesLocalFilter = (key) => localFilters.includes(key);
const checksLocalCatalog = () => !clmSource &&
  (includesLocalFilter("ltx-local") || includesLocalFilter("not:ltx-local"));
const defaultSort = "score";
const scope = { header: "db15c80d", sort: "276abc24", side: "e8550fad", avatar: "190f65b8", main: "ff5b15bf", card: "289703c3" };
const BATCH_SIZE = 20;
const ACTOR_BATCH_SIZE = 40;
const RECENT_SYNC_OVERLAP_MS = 2 * 24 * 60 * 60 * 1000;
const SYNC_LOCAL_READ_FAILED = "暂时无法重新读取本地目录，请点击「重读本地目录」重试。";
const SYNC_BASE_UNAVAILABLE = "尚未确认本地快照版本，请先重读本地目录。";
const collator = new Intl.Collator("zh-CN", { numeric: true });
const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai"
});
const relativeFormatter = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });
const displayKey = "fanhao.ltx.display";
const positionKey = "fanhao.ltx.positions";
const catalogSyncKey = "fanhao.ltx.sync-recovery.v1";
const positions = new Map();
try {
  for (const [key, position] of JSON.parse(sessionStorage.getItem(positionKey) || "[]")) {
    if (typeof key === "string" && Number.isFinite(position?.top) && position.top >= 0
      && Number.isSafeInteger(position.shown) && position.shown >= 0
      && Number.isFinite(position.offset) && typeof position.code === "string") positions.set(key, position);
  }
} catch { /* Positions are optional when session storage is unavailable. */ }
history.scrollRestoration = "manual";
const display = { original: true, added: true, detail: true, subtitle: true };
try {
  const saved = JSON.parse(localStorage.getItem(displayKey) || "{}");
  for (const key of Object.keys(display)) if (typeof saved?.[key] === "boolean") display[key] = saved[key];
} catch { /* Keep the display defaults. */ }
const iconPaths = {
  people: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-2-12a4 4 0 0 1 0 8M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  popularity: "M12 22c4.4 0 8-3.3 8-7.5 0-3.1-1.5-5.5-3.3-7-.2 2.1-1.3 3.2-2.2 3.8C14.4 7.4 12.4 4.3 10 2c.4 3.5-1.7 6.4-3.5 8.6C5.1 12.3 4 14 4 16c0 3.3 3.6 6 8 6Z",
  score: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9Z",
  date: "M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
  recent: "M12 8v4l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  size: "M4 13h16l-2-7H6Zm0 0v5h16v-5m-3 2.5h1",
  layers: "m12 3 9 5-9 5-9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5",
  expand: "M9 4H4v5m11-5h5v5m0 6v5h-5M4 15v5h5",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  drive: "M4 11l2-6h12l2 6M4 11h16v8H4zM16 15h.01",
  localLtx: "M12 3v10m-4-4 4 4 4-4M5 15v5h14v-5",
  remoteLarger: "M12 20V9m-3 3 3-3 3 3m-8 4H6a4 4 0 0 1-.5-8 6.5 6.5 0 0 1 12.2 1A3.5 3.5 0 0 1 18 16h-1",
  code: "M4 9h16M4 15h16M10 3 8 21M16 3l-2 18",
  up: "M12 18V6m-4 4 4-4 4 4",
  down: "M12 6v12m-4-4 4 4 4-4"
};
const hasScore = (item) => Number.isFinite(item.score) && item.score > 0;

function workRating({ rawScore, score }) {
  if (Number.isFinite(rawScore)) return rawScore;
  return Number.isFinite(score) ? score : null;
}

function workVotes({ votes }) {
  return Number.isFinite(votes) && votes > 0 ? votes : 0;
}

function comparePopularityTies(a, b) {
  const votes = workVotes(b) - workVotes(a);
  if (votes) return votes;
  const left = workRating(a);
  const right = workRating(b);
  return left === right ? 0 : (right ?? -Infinity) - (left ?? -Infinity);
}

const sortOptions = [
  {
    id: "popularity", label: "热度", value: (item) => (workRating(item) ?? 0) * workVotes(item),
    direction: -1, compareTies: comparePopularityTies
  },
  { id: "score", label: "评分", value: (item) => hasScore(item) ? item.score : 0, direction: -1 },
  { id: "date", label: "发行日期", value: (item) => item.date || "", direction: 1 },
  { id: "recent", label: clmSource ? "种子创建时间" : "最近收录", value: (item) => item.addedAt, direction: -1 },
  { id: "size", label: "文件大小", value: (item) => item.maxSize, direction: -1 },
  { id: "code", label: "番号", value: (item) => item.code, direction: 1 }
];
const BATCH_PREVIEW_LIMIT = 50;
const CLIPBOARD_INTERVAL_MS = 2000;
const BATCH_FOCUS_LOST = "页面失去焦点。回到本页可继续剩余链接。";
const copiedBatchUrls = new Set();
let batchModePreference = $("batchMode").value;
let batchLoading = false;
let batchReady = false;
let batchReadingLocalCatalog = false;
let batchPendingResolutions = [];
let batchFailedResolutions = [];
let batchRun = null;
const state = {
  items: [], localItems: [], results: [], actors: [], actorItemCount: 0, avatars: {}, actorPersonIds: new Map(),
  query: "", actor: "", status: "all", sort: defaultSort, direction: -1, shown: 0,
  libraryChecked: false, downloadsChecked: false, localPending: false, fetchedAt: "", snapshotVersion: undefined,
  fullSyncBaseVersion: undefined, latestAddedAt: 0
};
let localCatalogRequest;
let localCatalogError = "";
let localCatalogRevision = 0;
const removedLocalIndexCodes = new Map();
let catalogLoad;
let detailsController;
let detailsError = "";
let catalogSyncStorage = true;
let catalogSyncState = clmSource ? null : readCatalogSyncState();
let localRevisionForCatalogCopies = null;
let catalogReadFailed = false;
let clmScoreUnavailable = false;
let actorView;
let recentPreview;
let partialCatalogTotal = null;
let catalogReady = false;
let growthCatalog;
let renderedLocalResults = false;
let activePositionKey;
let pendingPosition;
let pendingScrollTop = 0;
const actorSentinel = element("div", "sentinel", "", "main");
actorSentinel.setAttribute("aria-hidden", "true");
const actorObserver = new IntersectionObserver((entries) => {
  if (entries.some(({ isIntersecting }) => isIntersecting)) appendActors();
}, { root: $("actors"), rootMargin: "160px 0px" });
const coverImages = createViewportImageLoader({ rootMargin: "200px 0px" });
const avatarImages = createViewportImageLoader();
const visibleMedia = new Map();
const resolutionQueue = new Map();
let catalogMediaReads = createMediaReads();
let libraryMediaReads = createMediaReads();
let mediaRenderTimer;
const mediaObserver = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) visibleMedia.set(target, target.dataset.code);
    else visibleMedia.delete(target);
  }
  loadVisibleMedia();
});

function element(tag, className = "", text = "", component) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  if (component) node.setAttribute(`data-v-${scope[component]}`, "");
  return node;
}

function button(text, handler, className = "", component) {
  const node = element("button", className, text, component);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
}

function icon(name, size = 16) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const stroke = document.createElementNS(namespace, "path");
  stroke.setAttribute("d", iconPaths[name]);
  svg.append(stroke);
  return svg;
}

function selectText(node) {
  node.focus({ preventScroll: true });
  window.getSelection()?.selectAllChildren(node);
}

async function copyText(text, status, fallback = null, isCurrent = () => true) {
  try {
    await navigator.clipboard.writeText(text);
    if (isCurrent()) status.textContent = "已复制";
    return true;
  } catch {
    if (!isCurrent()) return false;
    if (fallback) {
      selectText(fallback);
      status.textContent = "已选中文本，可以按 Ctrl+C 复制。";
    } else {
      status.textContent = "剪贴板不可用。";
    }
    return false;
  }
}

let codeCopyRevision = 0;
function copyCardCode(text, button) {
  const revision = ++codeCopyRevision;
  const focused = document.activeElement;
  return copyText(text, $("feedback"), button, () =>
    revision === codeCopyRevision && button.isConnected && document.activeElement === focused);
}

function isResourceLink(link) {
  return typeof link?.url === "string" && !/[\r\n]/.test(link.url)
    && (link.type === "magnet" ? /^magnet:\?/i.test(link.url)
      : link.type === "ed2k" && /^ed2k:\/\/\|file\|/i.test(link.url));
}

const normalize = (text) => String(text || "").normalize("NFKC").trim().toLowerCase();
const normalizeCode = (text) => normalize(text).replace(/[-_.\s]+/g, "");
const searchIndex = new WeakMap();
const mergedLocalCards = new WeakMap();
const hasLocal = ({ local }) => Boolean(local.library || local.downloads);
const hasDimensions = ({ width, height }) => Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
const is4kCopy = (copy) => hasDimensions(copy)
  && (Math.max(copy.width, copy.height) >= 3840 || Math.min(copy.width, copy.height) >= 2160);
const usesIndexedMedia = (item) => item.libraryOnly || item.indexedLocalMedia;
const isPending = (item) => !item.libraryOnly && Boolean(item.pending || item.waiting || item.missing || !item.links.length);
const hasMediaUrl = (url) => typeof url === "string" && /^\/media\/(?:remote-image\?|image\/[^/?#]+$|core-image\/\d+\?|work\/\d+\/cover$)/.test(url);
const coverSources = (item) => [item.coverUrl, ...(item.coverFallbacks || [])].filter(hasMediaUrl);
const seriesCards = installSeriesCards({ getItems: () => state.items, getCover: (item) => coverSources(item)[0] });

function prepareItem(item) {
  item.links = item.links.filter((link) => isResourceLink(link) && (!clm4kOnly || link.is4k === true));
  let maxSize = item.libraryOnly ? largestLocalSize(item) : 0;
  for (const { size } of item.links) maxSize = Math.max(maxSize, size || 0);
  item.maxSize = maxSize;
  return item;
}

function matchesSearch(item, query, codeQuery) {
  let search = searchIndex.get(item);
  if (!search) {
    search = {
      code: normalizeCode(item.code),
      aliases: clmSource ? [...new Set(item.links.map(({ originalCode }) => normalizeCode(originalCode)).filter(Boolean))] : [],
      text: normalize([item.code, item.title, item.originalTitle, item.maker, ...item.actors, ...(item.genres || []),
        ...(clmSource ? item.links.flatMap(({ title, releaseTag }) => [title, releaseTag]) : [])].join(" "))
    };
    searchIndex.set(item, search);
  }
  return search.text.includes(query) || Boolean(codeQuery && (search.code.includes(codeQuery)
    || search.aliases.some((alias) => alias.includes(codeQuery))));
}

async function readLibraryJson(url, { allowMissing = false, signal } = {}) {
  const response = await fetch(url, { cache: "no-store", signal });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error("读取本机 LTX 馆藏失败，请重读本地状态。");
  return response.json();
}

async function readLocalCatalog(signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const items = await readLocalCatalogPages(signal);
    if (items) return items;
  }
  throw new Error("本机 LTX 馆藏在读取期间发生变化，请重读本地状态。");
}

async function readLocalCatalogPages(signal) {
  const params = new URLSearchParams({ q: "class:ltx-local", filter: "localOnly", limit: "24", offset: "0", indexRevision: "1" });
  const items = new Map();
  const seenWorkIds = new Set();
  let offset = 0;
  let expectedTotal;
  let expectedRevision;
  for (;;) {
    params.set("offset", String(offset));
    const { works, total, indexRevision } = await readLibraryJson(`/api/fanhao/search?${params}`, { signal });
    signal.throwIfAborted();
    if (!Array.isArray(works) || !Number.isSafeInteger(total) || total < 0
        || offset + works.length > total || (!works.length && offset < total)) return null;
    if (indexRevision === null || (offset > 0 && (total !== expectedTotal || indexRevision !== expectedRevision))) return null;
    expectedTotal = total;
    expectedRevision = indexRevision;
    // An index reordering can overlap two pages without changing the total.
    for (const { id } of works) {
      const workId = String(id);
      if (seenWorkIds.has(workId)) return null;
      seenWorkIds.add(workId);
    }
    const localWorks = await Promise.all(works.map(({ id }) =>
      readLibraryJson(`/api/works/${encodeURIComponent(id)}`, { allowMissing: true, signal })));
    signal.throwIfAborted();
    for (const detail of localWorks) {
      if (!detail) continue;
      const { work } = detail;
      const info = work.infoSummary || {};
      const code = info.code;
      const key = normalizeCode(code);
      if (!key) continue;
      const flags = work.traits?.flags;
      const markedA = work.localMarkers?.includes("A") === true;
      const copies = work.videos.filter(({ name, size }) => /\[LTX 本地\]\.[^.]+$/i.test(name) && size > 0)
        .map(({ id, size, jasna }) => ({ videoId: id, source: "library", size, jasna, marked: true, ltxLocal: true, markedA,
          hasSidecar: work.videos.length === 1 && flags?.hasSidecar,
          hasChineseSidecar: work.videos.length === 1 && flags?.hasChineseSidecar }));
      if (!copies.length) continue;
      const actor = work.personDisplayName || work.personName;
      const libraryWorkId = libraryRouteId(work.id);
      const existing = items.get(key);
      if (existing) {
        if (actor && !existing.actors.includes(actor)) existing.actors.push(actor);
        if (existing.libraryWorkId !== libraryWorkId) existing.libraryWorkId = "";
        for (const copy of copies) if (!existing.local.copies.some(({ videoId }) => videoId === copy.videoId)) existing.local.copies.push(copy);
      } else {
        items.set(key, { code, libraryWorkId, title: work.title, actors: actor ? [actor] : [], maker: info.maker,
          date: info.releaseDate, score: info.rating, votes: info.ratingCount, addedAt: 0,
          coverUrl: work.coverId ? `/media/image/${encodeURIComponent(work.coverId)}` : "",
          links: [], libraryOnly: true, local: { downloads: 0, copies } });
      }
    }
    offset += works.length;
    if (offset === total) break;
  }
  // The final page's detail requests can outlive the index revision that supplied its IDs.
  if (offset && expectedRevision !== undefined) {
    params.set("offset", "0");
    params.set("limit", "1");
    const { total, indexRevision } = await readLibraryJson(`/api/fanhao/search?${params}`, { signal });
    signal.throwIfAborted();
    if (total !== expectedTotal || indexRevision !== expectedRevision) return null;
  }
  return [...items.values()].map((item) => {
    const count = item.local.copies.length;
    const markedA = item.local.copies.filter((copy) => copy.markedA).length;
    Object.assign(item.local, { library: count, marked: count, ltxLocal: count, markedA });
    return prepareItem(item);
  });
}

function resetLocalCatalogRequest() {
  localCatalogRequest?.controller.abort();
  localCatalogRequest = null;
}

function loadLocalCatalog({ refresh = false } = {}) {
  if (clmSource || localCatalogRequest) return;
  const request = { pending: true, refresh, controller: new AbortController() };
  localCatalogRequest = request;
  localCatalogError = "";
  readLocalCatalog(request.controller.signal).then((items) => {
    if (localCatalogRequest !== request) return;
    request.pending = false;
    libraryMediaReads = resetMediaReads(libraryMediaReads);
    const revision = ++localCatalogRevision;
    const indexedCodes = new Set(items.map(({ code }) => normalizeCode(code)));
    for (const { code } of state.localItems) {
      const key = normalizeCode(code);
      if (!indexedCodes.has(key)) removedLocalIndexCodes.set(key, revision);
    }
    for (const key of indexedCodes) removedLocalIndexCodes.delete(key);
    state.localItems = items;
    if (checksLocalCatalog()) renderResults(false, true);
  }, (error) => {
    if (localCatalogRequest !== request) return;
    resetLocalCatalogRequest();
    localCatalogError = error.message;
    if (checksLocalCatalog()) renderResults(false, true);
  });
}

function localCardWithIndexedCopies(catalogItem, indexedItem, includeDownloads) {
  const cacheKey = indexedItem || catalogItem;
  const previous = mergedLocalCards.get(cacheKey);
  if (previous?.catalogItem === catalogItem && previous.includeDownloads === includeDownloads) return previous.card;
  const indexedLocal = indexedItem?.local;
  const downloads = includeDownloads ? catalogItem.local.copies?.filter(({ source }) => source === "download") || [] : [];
  const local = { ...indexedLocal, library: indexedLocal?.library ?? 0, downloads: downloads.length,
    marked: (indexedLocal?.marked ?? 0) + downloads.filter(({ marked }) => marked).length,
    ltxLocal: (indexedLocal?.ltxLocal ?? 0) + downloads.filter(({ ltxLocal }) => ltxLocal).length,
    markedA: (indexedLocal?.markedA ?? 0) + downloads.filter((copy) => copy.markedA).length,
    copies: [...(indexedLocal?.copies || []), ...downloads] };
  const sizes = new Set(local.copies.map(({ size }) => size));
  const card = { ...catalogItem, local, indexedLocalMedia: true,
    actors: indexedItem ? [...new Set([...catalogItem.actors, ...indexedItem.actors])] : catalogItem.actors,
    coverUrl: catalogItem.coverUrl || indexedItem?.coverUrl,
    links: catalogItem.links.map((link) => ({ ...link, sizeMatch: sizes.has(link.size) })) };
  if (indexedItem && libraryRouteId(catalogItem.libraryWorkId) !== indexedItem.libraryWorkId) card.libraryWorkId = "";
  mergedLocalCards.set(cacheKey, { catalogItem, includeDownloads, card });
  return card;
}

function localFilterItems() {
  if (clmSource) return state.items;
  const indexed = new Map(state.localItems.map((item) => [normalizeCode(item.code), item]));
  const revision = localRevisionForCatalogCopies ?? catalogLoad?.localRevisionBeforeReload ?? null;
  const useRefreshedCopies = revision !== null && localCatalogRevision > revision;
  const includeDownloads = !catalogReadFailed;
  const items = [];
  for (const catalogItem of state.items) {
    const displayKey = normalizeCode(catalogItem.code);
    const catalogKey = typeof catalogItem.key === "string" && catalogItem.key ? catalogItem.key : displayKey;
    const indexKey = indexed.has(catalogKey) ? catalogKey : displayKey;
    const indexedItem = indexed.get(indexKey);
    indexed.delete(indexKey);
    if (indexedItem && (useRefreshedCopies || !catalogItem.local.ltxLocal)) {
      items.push(localCardWithIndexedCopies(catalogItem, indexedItem, includeDownloads));
    } else if (!indexedItem && useRefreshedCopies &&
      (removedLocalIndexCodes.get(catalogKey) > revision || removedLocalIndexCodes.get(displayKey) > revision)) {
      const remaining = localCardWithIndexedCopies(catalogItem, null, includeDownloads);
      if (remaining.local.ltxLocal) items.push(remaining);
    } else if (catalogItem.local.ltxLocal) items.push(catalogItem);
  }
  return [...items, ...indexed.values()];
}

function formatSize(size) {
  const gib = size / 1024 ** 3;
  if (gib >= 1024) return `${(gib / 1024).toFixed(2)} TiB`;
  return gib >= 1 ? `${gib.toFixed(2)} GiB` : `${(size / 1024 ** 2).toFixed(1)} MiB`;
}

function linkLabel(link) {
  if (clmSource && link.type === "magnet" && link.sizeLabel) return `磁力 · ${link.sizeLabel}`;
  return link.type === "magnet" ? "磁力" : `eD2k\u00a0· ${formatSize(link.size).replace(" ", "\u00a0")}`;
}

const hasSubtitledLtx = (item) => item.links.some(({ subtitledLtx }) => subtitledLtx);

function linksForSubtitleFilter(item, filter) {
  return filter === "ltx-c" || (filter === "available" && !item.subtitleUrl)
    ? item.links.filter(({ subtitledLtx }) => subtitledLtx) : item.links;
}

function largestLocalSize(item) {
  return Math.max(0, ...(item.local.copies ?? []).map(({ size }) => size));
}

function findBatchLink(item, mode, localSize, candidates) {
  if (mode === "missing" ? hasLocal(item) : !localSize) return null;
  if (mode === "unmarked" && (item.local.marked || candidates.some(({ sizeMatch }) => sizeMatch))) return null;
  const links = candidates.filter(({ size, sizeMatch }) => !sizeMatch &&
    (mode === "missing" || size > (mode === "larger" ? localSize : 0)));
  return links.reduce((best, next) => !best || (next.size || 0) > (best.size || 0) ? next : best, null);
}

function findLargerRemoteLink(item, subtitle) {
  return findBatchLink(item, "larger", largestLocalSize(item), linksForSubtitleFilter(item, subtitle));
}

function batchCandidate(item, mode, subtitle) {
  const localSize = largestLocalSize(item);
  const link = findBatchLink(item, mode, localSize, linksForSubtitleFilter(item, subtitle));
  return link && !copiedBatchUrls.has(link.url) ? { code: item.code, link, localSize } : null;
}

function batchCandidates(mode, subtitle) {
  const seen = new Set();
  const candidates = [];
  const checked = state.libraryChecked && state.downloadsChecked;
  if (mode === "missing" && !checked) return candidates;
  for (const item of state.results) {
    const candidate = batchCandidate(item, mode, subtitle);
    if (!candidate || seen.has(candidate.link.url)) continue;
    seen.add(candidate.link.url);
    candidates.push(candidate);
  }
  return candidates;
}

function hasBatchResolutionPending(mode, subtitle) {
  return batchPendingResolutions.some((item) => batchCandidate(item, mode, subtitle));
}

function renderBatch() {
  const mode = $("batchMode").value;
  const subtitle = $("subtitleFilter").value;
  const canEnterBatch = (item) => Boolean(batchCandidate(item, mode, subtitle));
  const filterPending = batchReadingLocalCatalog || hasBatchResolutionPending(mode, subtitle);
  const localIndexFailed = checksLocalCatalog() && Boolean(localCatalogError);
  const candidates = batchReady && !filterPending && !localIndexFailed ? batchCandidates(mode, subtitle) : [];
  const preview = candidates.slice(0, BATCH_PREVIEW_LIMIT);
  const resolutionFailures = batchFailedResolutions.filter(canEnterBatch).length;
  const resolutionNote = resolutionFailures ? ` · ${resolutionFailures} 部作品的分辨率读取失败，未纳入本批` : "";
  $("batchSummary").textContent = batchLoading ? "正在重读本地状态…" :
    !batchReady ? "本地状态读取失败，请关闭后重试。" :
    localIndexFailed ? "本机 LTX 馆藏读取失败，请关闭后重试。" :
    filterPending ? "正在读取当前筛选的本地状态…" :
    mode === "missing" && !(state.libraryChecked && state.downloadsChecked) ? "本地检查不完整，暂时无法确认哪些作品没有本地视频。" :
    `当前筛选 ${state.results.length} 部 · 可添加 ${candidates.length} 条${candidates.length > preview.length ? ` · 预览前 ${preview.length} 条` : ""}${state.libraryChecked && state.downloadsChecked ? "" : " · 部分本地目录不可读"}${resolutionNote}`;
  $("batchList").replaceChildren(...preview.map(({ code, link, localSize }) => {
    const row = element("li");
    row.append(element("strong", "", code), element("span", "",
      `${localSize ? `本地最大 ${formatSize(localSize)}` : "本地无视频"} · 远端 ${linkLabel(link)}${link.subtitledLtx ? " · LTX-C" : ""}`));
    return row;
  }));
  $("batchMode").disabled = !batchReady || Boolean(batchRun);
  const submit = $("submitBatch");
  submit.disabled = Boolean(batchRun) || !candidates.length;
  submit.textContent = candidates.length ? `逐条添加 ${candidates.length} 条` : "逐条添加";
  $("stopBatch").hidden = !batchRun;
  $("stopBatch").disabled = Boolean(batchRun?.stopped);
  return candidates;
}

async function openBatchLinks() {
  if (!batchRun) $("batchStatus").textContent = "";
  $("batchMode").value = includesLocalFilter("remote-larger") ? "larger" : batchModePreference;
  $("batchDialog").showModal();
  if (batchLoading || batchRun) { renderBatch(); return; }
  batchReady = false;
  batchLoading = true;
  renderBatch();
  // Wait for confirmed copies before offering batch links. The CLM endpoint
  // can verify pending changes without starting a forced full scan.
  batchReady = await (clmSource ? readClmChanges({ verified: true }) : load({ refresh: true }));
  batchLoading = false;
  renderBatch();
}

function stopBatch(reason = "") {
  if (!batchRun || batchRun.stopped) return;
  batchRun.stopped = true;
  batchRun.reason = reason;
  batchRun.resume?.();
  $("stopBatch").disabled = true;
}

function pauseBatchAfterFocusLoss() {
  stopBatch(BATCH_FOCUS_LOST);
}

async function submitBatch() {
  const candidates = renderBatch();
  if ($("submitBatch").disabled) return;
  const run = { stopped: false, resume: null, reason: "" };
  batchRun = run;
  renderBatch();
  const status = $("batchStatus");
  const total = candidates.length;
  let copied = 0;
  for (const { code, link } of candidates) {
    if (run.stopped || !$("batchDialog").open) break;
    if (!document.hasFocus() || document.visibilityState === "hidden") {
      pauseBatchAfterFocusLoss();
      break;
    }
    status.textContent = `正在处理 ${code} · ${copied + 1}/${total}`;
    if (!await copyText(link.url, status)) {
      run.reason ||= "浏览器未能写入剪贴板。可继续剩余链接。";
      break;
    }
    copiedBatchUrls.add(link.url);
    copied++;
    status.textContent = `已写入剪贴板 ${copied}/${total} 条`;
    if (copied < total && !run.stopped) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, CLIPBOARD_INTERVAL_MS);
        run.resume = () => { clearTimeout(timer); resolve(); };
      });
      run.resume = null;
    }
  }
  batchRun = null;
  renderBatch();
  const outcome = copied === total ? "请在 115 查看接收结果。" : run.reason || "已停止，可继续剩余链接。";
  status.textContent = `已写入剪贴板 ${copied}/${total} 条。${outcome}`;
}

function loadImageSources(image, urls, onFailure) {
  let index = 0;
  const next = () => {
    if (index < urls.length) image.src = urls[index++];
    else {
      image.onerror = null;
      image.removeAttribute("src");
      onFailure();
    }
  };
  image.onerror = next;
  next();
}

function createViewportImageLoader(options) {
  const pending = new WeakMap();
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue;
      observer.unobserve(target);
      const sources = pending.get(target);
      pending.delete(target);
      if (sources) loadImageSources(target, sources, () => target.remove());
    }
  }, options);
  return {
    observe(image, sources) {
      pending.set(image, sources);
      observer.observe(image);
    },
    unobserve(image) {
      pending.delete(image);
      observer.unobserve(image);
    },
    disconnect() {
      observer.disconnect();
    }
  };
}

function appendImage(parent, urls, alt, cover = false) {
  const sources = (Array.isArray(urls) ? urls : [urls]).filter(hasMediaUrl);
  if (!sources.length) return;
  const image = element("img", "", "", cover ? "card" : "avatar");
  image.alt = alt;
  image.decoding = "async";
  if (cover) image.addEventListener("load", () => image.classList.add("in"), { once: true });
  parent.append(image);
  (cover ? coverImages : avatarImages).observe(image, sources);
}

function showCover(item) {
  $("coverTitle").textContent = item.code;
  $("coverPreview").alt = `${item.code} 封面`;
  loadImageSources($("coverPreview"), coverSources(item), () => {});
  $("coverDialog").showModal();
}

function setActor(actor) {
  state.actor = actor;
  toggleActors(false);
  updateFilters();
}

function localStateView(item) {
  const row = element("div", "fanhao-local-state");
  const { library, downloads, marked, ltxLocal = 0, folderMarked } = item.local;
  if (!hasLocal(item)) {
    row.append(element("span", "", state.localPending ? "本地待核对"
      : state.libraryChecked && state.downloadsChecked ? "本地未发现" : "本地状态不完整"));
    return row;
  }
  if (library) row.append(element("span", "fanhao-present", `馆藏 ${library}`));
  if (downloads) row.append(element("span", "fanhao-present", `下载盘 ${downloads}`));
  if (!ltxLocal || marked > ltxLocal) {
    const otherMarked = marked - ltxLocal;
    const status = element("span", otherMarked ? "fanhao-present" : "fanhao-pending",
      otherMarked ? `已标 LTX ${otherMarked}` : folderMarked ? "仅目录标 LTX" : "未标 LTX");
    status.title = otherMarked ? `${otherMarked} 份本地视频的文件名含 LTX 标记`
      : folderMarked ? "视频文件名未标 LTX，目录带 LTX 标记" : "同番号本地视频的文件名未标 LTX";
    row.append(status);
  }
  if (ltxLocal) {
    const badge = element("span", "fanhao-present", `LTX 本地 ${ltxLocal}`);
    badge.title = "本机 Jasna LTX 已完成的输出";
    row.append(badge);
  }
  return row;
}

function renderLocalMedia(row, copies, pending = false) {
  row.replaceChildren(...copies.map(({ source, size, marked, ltxLocal, width, height, probeBusy, hasSidecar, hasChineseSidecar, jasna }) => {
    const location = source === "library" ? "馆藏" : "下载盘";
    const resolution = width && height ? `${width}×${height}` : state.localPending ? "分辨率待核对" : pending ? "读取分辨率…"
      : probeBusy ? "分辨率检测繁忙" : "分辨率暂不可读";
    const copy = element("div", "", `${location} · ${resolution} · ${formatSize(size)}`);
    if (ltxLocal || marked) copy.append(" ", element("span", "fanhao-local-marker", ltxLocal ? "LTX 本地" : "LTX"));
    if (display.subtitle && (hasSidecar || hasChineseSidecar)) {
      const badge = element("span", "fanhao-local-subtitle", hasChineseSidecar ? "外挂中字" : "外挂字幕");
      badge.title = hasChineseSidecar ? "这份馆藏视频有已入库的独立中文字幕文件" : "这份馆藏视频有已入库的独立字幕文件";
      copy.append(" ", badge);
    }
    if (jasna) copy.append(jasnaDetails(jasna));
    return copy;
  }));
  if (!copies.length) row.textContent = "本地文件已无法读取";
}

function createMediaReads() {
  return { cache: new Map(), active: new Map(), controller: new AbortController() };
}

function resetMediaReads(previous) {
  previous.controller.abort();
  return createMediaReads();
}

function seedCatalogMediaReads(items) {
  for (const { code, local: { copies } } of items) {
    if (copies?.length && copies.every(hasDimensions)) catalogMediaReads.cache.set(code, copies);
  }
}

function mediaReadsFor(item) {
  return usesIndexedMedia(item) ? libraryMediaReads : catalogMediaReads;
}

function itemMediaKey(item) {
  return usesIndexedMedia(item) ? item : item.code;
}

function activeMediaCount() {
  return catalogMediaReads.active.size + libraryMediaReads.active.size;
}

function cancelMediaOutsideSelection(needed) {
  for (const { active } of [catalogMediaReads, libraryMediaReads]) {
    for (const [key, request] of active) {
      if (needed.has(key)) continue;
      active.delete(key);
      request.controller.abort();
    }
  }
}

function localMediaView(item) {
  const row = element("div", "fanhao-local-media");
  const { cache } = mediaReadsFor(item);
  const key = itemMediaKey(item);
  const cached = cache.get(key);
  const pending = !cache.has(key);
  renderLocalMedia(row, cached ?? item.local.copies, pending);
  if (pending) {
    row.dataset.code = item.code;
    mediaObserver.observe(row);
  }
  return row;
}

function readCatalogMedia(code, signal) {
  return readLibraryJson(`${catalogEndpoint}/local-media?${new URLSearchParams({ code, partial: "1" })}`, { signal })
    .then(({ copies }) => copies);
}

function readIndexedMedia(item, signal) {
  const knownDownloads = item.local.copies.filter(({ source }) => source === "download");
  const library = Promise.all(item.local.copies.filter(({ source }) => source === "library").map(async (copy) => {
    const info = await readLibraryJson(`/api/playinfo/${encodeURIComponent(copy.videoId)}`, { signal }).catch(() => ({}));
    return { ...copy, width: info.width, height: info.height, jasna: info.jasna ?? copy.jasna };
  }));
  if (!knownDownloads.length) return { result: library };
  const downloads = readCatalogMedia(item.code, signal)
    .then((copies) => copies.filter(({ source }) => source === "download"))
    .catch(() => knownDownloads);
  return {
    preview: library.then((copies) => [...copies, ...knownDownloads]),
    result: Promise.all([library, downloads]).then(([libraryCopies, downloadCopies]) => [...libraryCopies, ...downloadCopies])
  };
}

function readItemMedia(item, { cache, active, controller }) {
  const { code } = item;
  const requestController = new AbortController();
  const signal = AbortSignal.any([controller.signal, requestController.signal]);
  const indexed = usesIndexedMedia(item);
  const key = itemMediaKey(item);
  const { preview, result } = indexed ? readIndexedMedia(item, signal) : { result: readCatalogMedia(code, signal) };
  let jasnaMatchChanged = false;
  const promise = result.catch(() => null).then((copies) => {
    if (!signal.aborted && (copies != null || resolutionQueue.has(key))) {
      const match = jasnaFilters.length ? prepareJasnaFilters(jasnaFilters) : null;
      const before = match?.(jasnaProfiles(item), jasnaFilters[0]);
      cache.set(key, copies);
      jasnaMatchChanged = before !== match?.(jasnaProfiles(item), jasnaFilters[0]);
    }
    return copies;
  }).finally(() => {
    if (signal.aborted) return;
    active.delete(key);
    if ((resolutionQueue.delete(key) || jasnaMatchChanged) && !mediaRenderTimer) {
      mediaRenderTimer = setTimeout(() => renderResults(false, true), 250);
    }
    loadVisibleMedia();
  });
  const request = { controller: requestController, signal, preview, promise };
  active.set(key, request);
  return request;
}

function loadVisibleMedia() {
  // A per-card probe would otherwise start a second catalog scan before the
  // background verification has populated the server's media cache.
  if (recentPreview?.visible || state.localPending) return;
  for (const [row, code] of visibleMedia) {
    const item = row.isConnected ? state.results.find((item) => item.code === code) : undefined;
    const reads = item && mediaReadsFor(item);
    const key = item && itemMediaKey(item);
    const request = reads?.active.get(key);
    if (reads && !reads.cache.has(key) && !request && activeMediaCount() >= 3) break;
    visibleMedia.delete(row);
    mediaObserver.unobserve(row);
    if (!item) continue;
    if (reads.cache.has(key)) {
      renderLocalMedia(row, reads.cache.get(key) ?? item.local.copies);
    } else {
      const { signal, preview, promise } = request ?? readItemMedia(item, reads);
      preview?.then((copies) => {
        if (!signal.aborted && row.isConnected) renderLocalMedia(row, copies, true);
      });
      promise.then((copies) => {
        if (!signal.aborted && row.isConnected) renderLocalMedia(row, copies ?? item.local.copies);
      });
    }
  }
  for (const [key, item] of resolutionQueue) {
    if (activeMediaCount() >= 3) break;
    const reads = mediaReadsFor(item);
    if (!reads.active.has(key) && !reads.cache.has(key)) readItemMedia(item, reads);
  }
}

function libraryRouteId(value) {
  if (typeof value === "string") return value.trim();
  return Number.isSafeInteger(value) && value > 0 ? String(value) : "";
}

function bindLibraryWorkLink(link, workId) {
  const updateHref = () => {
    const params = new URLSearchParams({ workId, returnTo: location.pathname + location.search });
    link.href = `/player.html?${params}`;
  };
  updateHref();
  link.addEventListener("click", updateHref);
  link.addEventListener("auxclick", updateHref);
}

function javdbSearchUrl(code) {
  return `https://javdb.com/search?${new URLSearchParams({ q: code, f: "all" })}`;
}

function javdbWorkDestination(item) {
  for (const value of [item.javdbDetailUrl, item.detailUrl]) {
    if (typeof value !== "string" || !value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && /^(?:www\.)?javdb(?:\d+)?\.com$/i.test(url.hostname)
        && !url.port && !url.username && !url.password && /^\/v\/[a-z0-9]+\/?$/i.test(url.pathname)) {
        return { href: url.href, label: "JavDB 详情 ↗", description: `在 JavDB 查看 ${item.code} 的作品详情` };
      }
    } catch { /* A malformed detail URL falls back to the search page. */ }
  }
  return { href: javdbSearchUrl(item.code), label: "JavDB 搜索 ↗", description: `在 JavDB 搜索 ${item.code}` };
}

function bindCardWorkLink(link, workId, javdb) {
  if (workId) bindLibraryWorkLink(link, workId);
  else {
    link.href = javdb.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = javdb.description;
  }
}

function createCover(item, workId, javdb) {
  const cover = element("div", "cover", "", "card");
  cover.append(element("span", "ph", "", "card"));
  const sources = coverSources(item);
  if (workId || javdb) {
    const detail = element("a", "cover-btn fanhao-cover-detail", "", "card");
    detail.setAttribute("aria-label", javdb?.description ?? `查看 ${item.code} 的馆藏影片`);
    bindCardWorkLink(detail, workId, javdb);
    appendImage(detail, sources, `${item.code} 封面`, true);
    cover.append(detail);
    if (sources.length) {
      const tools = element("div", "tools", "", "card");
      const preview = button("", () => showCover(item), "tool", "card");
      preview.title = "预览封面";
      preview.setAttribute("aria-label", `查看 ${item.code} 的完整封面`);
      preview.append(icon("expand", 15));
      tools.append(preview);
      cover.append(tools);
    }
  } else if (sources.length) {
    const preview = button("", () => showCover(item), "cover-btn", "card");
    preview.setAttribute("aria-label", `查看 ${item.code} 的完整封面`);
    appendImage(preview, sources, `${item.code} 封面`, true);
    cover.append(preview);
  }
  const code = item.unresolved ? element("span", "code", "番号待核对", "card")
    : button(item.code, () => copyCardCode(item.code, code), "code", "card");
  if (!item.unresolved) code.title = `复制番号 ${item.code}`;
  cover.append(code);
  if (isPending(item)) cover.append(element("span", "badge", "待确认", "card"));
  if (hasScore(item)) {
    const score = element("span", "score", `★ ${item.score.toFixed(2)}`, "card");
    score.append(element("small", "", item.votes >= 1000 ? `${(item.votes / 1000).toFixed(1)}k` : String(item.votes || 0), "card"));
    if (item.rawScore) score.title = `原始评分 ${item.rawScore.toFixed(2)} · ${item.votes} 票`;
    cover.append(score);
  }
  return cover;
}

function createOpenLink(link) {
  const action = element("a", "btn copy-btn", "", "card");
  action.href = link.url;
  action.target = "_blank";
  action.rel = "noopener noreferrer";
  const magnetName = link.type === "magnet" ? resourceFilename(link) : "";
  action.title = magnetName || (link.sizeMatch ? "在新标签页打开，本地已有同体积文件" : "在新标签页打开，由 115 浏览器接管");
  if (magnetName) action.setAttribute("aria-description", magnetName);
  action.addEventListener("dragstart", (event) => {
    if (!event.dataTransfer) return;
    event.dataTransfer.setData("text/uri-list", link.url);
    event.dataTransfer.setData("text/plain", link.url);
    event.dataTransfer.effectAllowed = "link";
  });
  action.append(element("span", "", `打开 ${linkLabel(link)}`));
  if (display.subtitle && link.subtitledLtx) {
    const badge = element("small", "", "LTX-C", "card");
    badge.title = "资源文件名标有 LTX 和中字";
    action.append(badge);
  }
  return action;
}

function resourceFilename(link) {
  if (link.type === "magnet") {
    const title = typeof link.title === "string" ? link.title.trim() : "";
    return title || new URLSearchParams(link.url.slice("magnet:".length)).get("dn")?.trim() || "";
  }
  if (clmSource && link.title) return link.title;
  const filename = link.url.split("|", 3)[2];
  if (!filename) return "";
  try { return decodeURIComponent(filename); }
  catch { return filename; }
}

let resourceLinksButton;
function showResourceLinks(item, primaryLink, launcher) {
  const dialog = $("resourceLinksDialog");
  resourceLinksButton = launcher;
  dialog.dataset.code = item.code;
  $("resourceLinksTitle").textContent = `${item.unresolved ? "番号待核对" : item.code} · 资源链接`;
  const rows = document.createDocumentFragment();
  const selectMagnets = clmSource && item.links.filter(({ type }) => type === "magnet").length > 1;
  for (const [index, link] of item.links.entries()) {
    const row = element("li");
    const details = element("div", "fanhao-resource-details");
    details.append(element("div", "fanhao-resource-name", resourceFilename(link) || `第 ${index + 1} 条链接`));
    if (clmSource) {
      const metadata = [link.releaseTag && `@${link.releaseTag}`, link.is4k && "4K", link.frameRate && `${link.frameRate} fps`, link.createdAt].filter(Boolean);
      if (metadata.length) details.append(element("span", "fanhao-resource-note", metadata.join(" · ")));
    }
    if (link === primaryLink) details.append(element("span", "fanhao-resource-note", "卡片默认"));
    if (link.sizeMatch) details.append(element("span", "fanhao-resource-note", "本地已有同体积文件"));
    if (selectMagnets && link.type === "magnet") {
      const choice = element("input", "clm-link-picker");
      choice.type = "checkbox";
      choice.value = link.url;
      choice.setAttribute("aria-label", `选择 ${resourceFilename(link) || `第 ${index + 1} 条磁力`}`);
      row.append(choice);
    }
    row.append(details, createOpenLink(link));
    rows.append(row);
  }
  $("resourceLinksList").replaceChildren(rows);
  if (clmSource) {
    $("clm-resource-copy").hidden = !selectMagnets;
    updateClmResourceCopy();
  }
  dialog.showModal();
}

function selectedClmLinks() {
  return [...new Set(Array.from($("resourceLinksList").querySelectorAll(".clm-link-picker:checked"), (choice) => choice.value))];
}

function updateClmResourceCopy() {
  const count = selectedClmLinks().length;
  $("clm-resource-copy-selected").disabled = count === 0;
  $("clm-resource-copy-status").textContent = count ? `已选 ${count} 条` : "";
  $("clm-resource-copy-fallback").hidden = true;
}

function focusResourceLinksButton(code) {
  const index = state.results.findIndex((item) => item.code === code);
  const launcher = $("grid").children[index]?.querySelector(".fanhao-link-count");
  (launcher || $("search")).focus({ preventScroll: true });
}

function closeDetachedResourceLinks(keepOpen = false) {
  const dialog = $("resourceLinksDialog");
  if (!dialog.open || !resourceLinksButton || resourceLinksButton.isConnected) return;
  if (keepOpen) {
    const index = state.results.findIndex((item) => item.code === dialog.dataset.code);
    const launcher = $("grid").children[index]?.querySelector(".fanhao-link-count");
    if (launcher) {
      resourceLinksButton = launcher;
      return;
    }
  }
  dialog.close();
  focusResourceLinksButton(dialog.dataset.code);
}

function createActions(item) {
  if (item.libraryOnly) return document.createDocumentFragment();
  const actions = element("div", "actions expanded fanhao-card-actions", "", "card");
  const { links } = item;
  if (!links.length) {
    const pending = button("待确认", () => {}, "btn", "card");
    pending.disabled = true;
    actions.append(pending);
    return actions;
  }
  const subtitle = $("subtitleFilter").value;
  const larger = includesLocalFilter("remote-larger") ? findLargerRemoteLink(item, subtitle) : null;
  const primaryLink = larger ?? linksForSubtitleFilter(item, subtitle)[0] ?? links[0];
  actions.append(createOpenLink(primaryLink));
  if (links.length > 1) {
    actions.classList.add("has-multiple-links");
    const more = button(String(links.length), (event) => showResourceLinks(item, primaryLink, event.currentTarget), "btn fanhao-link-count", "card");
    more.prepend(icon("layers", 14));
    more.title = `查看全部 ${links.length} 条资源链接`;
    more.setAttribute("aria-label", `查看${item.unresolved ? "" : ` ${item.code} 的`} ${links.length} 条资源链接`);
    more.setAttribute("aria-haspopup", "dialog");
    more.setAttribute("aria-controls", "resourceLinksDialog");
    actions.append(more);
  }
  return actions;
}

function cardLink(url, label, title, className = "fanhao-card-link") {
  const anchor = element("a", className, label);
  anchor.href = url;
  anchor.title = title;
  anchor.setAttribute("aria-label", title);
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  return anchor;
}

function clmSourceLink(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const detail = new URL(value);
    if (detail.protocol === "https:" && /^clm\d+\.top$/i.test(detail.hostname) && !detail.username && !detail.password) {
      return cardLink(detail.href, "磁力来源 ↗", "查看磁力猫来源");
    }
  } catch { /* A missing or invalid source link does not hide the card. */ }
  return null;
}

function cardSources(item, javdb) {
  const sources = element("div", "fanhao-card-sources");
  if (display.added && item.addedAt > 0 && Number.isFinite(new Date(item.addedAt).valueOf())) {
    const elapsed = Math.max(0, Date.now() - item.addedAt);
    const [unit, length] = elapsed >= 86_400_000 ? ["day", 86_400_000] : ["hour", 3_600_000];
    const time = element("time", "fanhao-added", elapsed < 3_600_000 ? (clmSource ? "刚创建" : "刚入库") : relativeFormatter.format(-Math.floor(elapsed / length), unit));
    time.dateTime = new Date(item.addedAt).toISOString();
    time.title = `${clmSource ? "种子创建时间" : "LTX 入库时间"} ${dateFormatter.format(item.addedAt)}`;
    sources.append(time);
  }
  if (display.detail && !item.unresolved && !javdb) {
    sources.append(cardLink(item.detailUrl || javdbSearchUrl(item.code), item.detailUrl ? "详情 ↗" : "查详情 ↗", `查看 ${item.code} 的作品资料`));
  }
  if (display.detail && clmSource) {
    const release = item.links[0];
    const source = clmSourceLink(release?.detailUrl);
    if (source) sources.append(source);
    if (release?.releaseTag) sources.append(element("span", "fanhao-resource-note", `@${release.releaseTag}`));
  }
  if (display.subtitle && item.subtitleUrl) {
    const subtitle = cardLink(item.subtitleUrl, "字", `下载 ${item.code} 的中文字幕（SubtitleCat）`, "fanhao-subtitle-badge");
    subtitle.download = `${item.code}.srt`;
    sources.append(subtitle);
  } else if (display.subtitle && !item.unresolved) {
    sources.append(cardLink(`https://www.subtitlecat.com/index.php?${new URLSearchParams({ search: item.code })}`,
      "找字幕 ↗", `在 SubtitleCat 查找 ${item.code} 的字幕`));
  }
  return sources;
}

function cardView(item) {
  const card = element("article", "card", "", "card");
  card.setAttribute(`data-v-${scope.main}`, "");
  const body = element("div", "body", "", "card");
  const hasLocalWork = hasLocal(item);
  const confirmedMissing = !hasLocalWork && state.libraryChecked && state.downloadsChecked;
  const workId = item.unresolved || confirmedMissing ? "" : libraryRouteId(item.libraryWorkId);
  const javdb = !item.unresolved && !workId && !hasLocalWork ? javdbWorkDestination(item) : null;
  const preferredTitle = clmSource ? item.title || item.originalTitle : (display.original && item.originalTitle) || item.title;
  const titleText = preferredTitle || (item.unresolved ? "番号待核对" : item.code);
  const title = element("h3", "title", workId || javdb ? "" : titleText, "card");
  title.title = titleText;
  if (workId || javdb) {
    const link = element("a", "fanhao-work-detail", titleText, "card");
    bindCardWorkLink(link, workId, javdb);
    title.append(link);
  }
  const tags = element("div", "tags", "", "card");
  for (const actor of item.actors) tags.append(button(actor, () => setActor(actor), "tag", "card"));
  const sub = element("div", "sub", "", "card");
  const meta = element("span", "meta", [item.date, item.maker].filter(Boolean).join(" · "), "card");
  meta.title = meta.textContent;
  sub.append(meta);
  if (!item.unresolved) {
    const details = element("a", "feedback", javdb?.label ?? (workId ? "馆藏详情" : "查馆藏"), "card");
    if (workId || javdb) bindCardWorkLink(details, workId, javdb);
    else details.href = `/fanhao?${new URLSearchParams({ q: item.code })}`;
    sub.append(details);
  }
  body.append(title, tags, sub, cardSources(item, javdb), localStateView(item));
  if (item.local.copies?.length) body.append(localMediaView(item));
  body.append(createActions(item));
  card.append(createCover(item, workId, javdb), body);
  return card;
}

function actorRow(actor, label, count) {
  const row = button("", () => setActor(actor), "actor", "side");
  setActorRowSelected(row, state.actor === actor);
  const marker = element("span", actor ? "avatar" : "all-mark", "", actor ? "avatar" : "side");
  if (actor) {
    marker.setAttribute(`data-v-${scope.side}`, "");
    marker.append(element("span", "", Array.from(actor)[0]));
    appendImage(marker, state.avatars[actor], "");
  } else {
    marker.append(icon("people"));
  }
  row.append(marker, element("span", "name", label, "side"), element("i", "", count === null ? "—" : String(count), "side"));
  return row;
}

function setActorRowSelected(row, selected) {
  row.classList.toggle("on", selected);
  row.setAttribute("aria-pressed", String(selected));
}

function appendActors() {
  const { matching, rows, shown } = actorView;
  const next = matching.slice(shown, shown + ACTOR_BATCH_SIZE);
  const fragment = document.createDocumentFragment();
  for (const [actor, count] of next) {
    const row = actorRow(actor, actor, count);
    rows.set(actor, row);
    fragment.append(row);
  }
  actorSentinel.before(fragment);
  actorView.shown += next.length;
  actorObserver.unobserve(actorSentinel);
  if (actorView.shown < matching.length) actorObserver.observe(actorSentinel);
}

function renderActors() {
  const nav = $("actors");
  const query = normalize($("actorSearch").value);
  const extraActor = !query && state.actor && !state.actors.some(([actor]) => actor === state.actor) ? state.actor : "";
  if (actorView?.facets !== state.actors || actorView.query !== query || actorView.extraActor !== extraActor
    || actorView.itemCount !== state.actorItemCount || actorView.avatars !== state.avatars) {
    const top = actorView ? nav.scrollTop : 0;
    const keepTop = actorView?.query === query;
    const matching = query ? state.actors.filter(([actor]) => normalize(actor).includes(query)) : state.actors;
    avatarImages.disconnect();
    const all = actorRow("", "全部", state.actorItemCount);
    const rows = new Map([["", all]]);
    const fragment = document.createDocumentFragment();
    fragment.append(all);
    if (extraActor) {
      const row = actorRow(extraActor, extraActor, state.actorItemCount === null ? null : 0);
      rows.set(extraActor, row);
      fragment.append(row);
    }
    fragment.append(actorSentinel);
    nav.replaceChildren(fragment);
    actorView = { facets: state.actors, avatars: state.avatars, itemCount: state.actorItemCount,
      query, extraActor, selected: state.actor, matching, rows, shown: 0 };
    appendActors();
    if (top) nav.scrollTop = keepTop ? top : 0;
    $("actorCount").textContent = `${matching.length} 人`;
  } else if (actorView.selected !== state.actor) {
    const previous = actorView.rows.get(actorView.selected);
    const selected = actorView.rows.get(state.actor);
    if (previous) setActorRowSelected(previous, false);
    if (selected) setActorRowSelected(selected, true);
    actorView.selected = state.actor;
  }
  $("actorChip").hidden = !state.actor;
  $("actorChip").textContent = state.actor ? `${state.actor} ×` : "";
  const libraryLink = $("actorLibraryLink");
  const personId = state.actor && libraryRouteId(state.actorPersonIds.get(state.actor));
  libraryLink.hidden = !personId;
  if (personId) {
    libraryLink.href = `/fanhao?${new URLSearchParams({ personId })}`;
    libraryLink.setAttribute("aria-label", `查看馆藏人物 ${state.actor}`);
  } else {
    libraryLink.removeAttribute("href");
    libraryLink.removeAttribute("aria-label");
  }
}

function updateActorFacets(items, countPending = false) {
  const counts = new Map();
  for (const { actors } of items) {
    for (const actor of new Set(actors)) counts.set(actor, (counts.get(actor) || 0) + 1);
  }
  state.actorItemCount = items.length || (countPending ? null : 0);
  if (counts.size !== state.actors.length || state.actors.some(([actor, count]) => counts.get(actor) !== count)) {
    state.actors = [...counts].sort(([left, leftCount], [right, rightCount]) =>
      rightCount - leftCount || collator.compare(left, right));
  }
  renderActors();
}

function resultSort() {
  const id = clmScoreUnavailable && state.sort === "score" ? "code" : state.sort;
  const sort = sortOptions.find((option) => option.id === id);
  return { ...sort, direction: id === state.sort ? state.direction : sort.direction };
}

function renderSort() {
  const active = resultSort();
  $("sort").replaceChildren(...sortOptions.map((option) => {
    const selectedSort = active.id === option.id;
    const unavailable = clmScoreUnavailable && option.id === "score";
    const node = button("", () => {
      if (unavailable) return;
      state.direction = selectedSort ? -active.direction : option.direction;
      state.sort = option.id;
      renderSort();
      updateFilters();
    }, selectedSort ? "opt on" : "opt", "sort");
    node.dataset.tip = unavailable ? "当前结果暂无评分" : option.label;
    node.setAttribute("aria-label", option.label);
    node.setAttribute("aria-pressed", String(selectedSort));
    if (unavailable) {
      node.setAttribute("aria-disabled", "true");
      node.setAttribute("aria-description", node.dataset.tip);
    }
    node.append(icon(option.id));
    if (selectedSort) {
      const direction = icon(active.direction > 0 ? "up" : "down", 12);
      direction.classList.add("dir");
      direction.setAttribute(`data-v-${scope.sort}`, "");
      node.append(direction);
    }
    return node;
  }));
}

function renderStatus(total, pending, countPending = false) {
  const bar = $("status");
  const labels = [["all", "全部", total], ["confirmed", "已确认", total - pending], ["pending", "待确认", pending]];
  if (!bar.childElementCount) {
    bar.append(...labels.map(([status, label]) => {
      const node = button(label, () => { state.status = status; updateFilters(); }, `seg ${status}`, "main");
      node.append(element("i", "", "", "main"));
      return node;
    }));
  }
  labels.forEach(([status, , count], index) => {
    const node = bar.children[index];
    node.classList.toggle("on", status === state.status);
    node.setAttribute("aria-pressed", String(status === state.status));
    node.lastElementChild.textContent = countPending ? "—" : String(count);
  });
}

function appendResults(count = BATCH_SIZE) {
  const next = state.results.slice(state.shown, state.shown + count);
  if (next.length) $("grid").append(...next.map(cardView));
  state.shown += next.length;
  updateResultPagination();
}

function updateResultPagination() {
  const hasMore = state.shown < state.results.length;
  $("loadMore").hidden = !hasMore;
  const sentinel = $("sentinel");
  pagination.unobserve(sentinel);
  if (hasMore) pagination.observe(sentinel);
}

function replaceResultCards(count) {
  state.shown = 0;
  mediaObserver.disconnect();
  coverImages.disconnect();
  visibleMedia.clear();
  $("grid").replaceChildren();
  appendResults(count);
}

function reconcileResultCards(previousResults, count, applyingDetails) {
  const previous = previousResults.slice(0, state.shown);
  if (previous.every((item, index) => item === state.results[index])) {
    appendResults(count - state.shown);
    return;
  }

  const grid = $("grid");
  const next = state.results.slice(0, count);
  const retained = new Set(next);
  const loadedCovers = new Map();
  const cards = new Map(previous.map((item, index) => [item, grid.children[index]]));
  for (const [item, card] of cards) {
    if (retained.has(item)) continue;
    const image = card.querySelector(".cover img");
    if (image) {
      coverImages.unobserve(image);
      if (applyingDetails && image.complete && image.naturalWidth) loadedCovers.set(item.code, image);
    }
    const media = card.querySelector(".fanhao-local-media");
    if (media) {
      visibleMedia.delete(media);
      mediaObserver.unobserve(media);
    }
    card.remove();
  }
  let cursor = grid.firstElementChild;
  for (const item of next) {
    const card = cards.get(item);
    if (card === cursor && card) cursor = card.nextElementSibling;
    else {
      const node = card ?? cardView(item);
      const loaded = loadedCovers.get(item.code);
      const image = loaded && node.querySelector(".cover img");
      if (image && (loaded.getAttribute("src") === item.coverUrl ||
        (loaded.getAttribute("src")?.startsWith("/media/work/") && item.coverUrl?.startsWith("/media/core-image/")))) {
        coverImages.unobserve(image);
        image.replaceWith(loaded);
      }
      grid.insertBefore(node, cursor);
    }
  }
  state.shown = next.length;
  updateResultPagination();
}

function renderLocalVolume(results, filterByResolution) {
  const volume = $("localVolume");
  const marked = includesLocalFilter("marked");
  const ltxLocal = includesLocalFilter("ltx-local");
  volume.hidden = !filterByResolution && !marked && !ltxLocal && !includesLocalFilter("not:marked");
  if (volume.hidden) return;
  let count = 0, size = 0;
  for (const { local } of results) {
    for (const copy of local.copies ?? []) {
      if (marked && !copy.marked || ltxLocal && !copy.ltxLocal) continue;
      count++;
      size += copy.size;
    }
  }
  volume.textContent = `本地体积 ${size ? formatSize(size) : "0 B"} · ${count} 份`;
}

function currentResultPosition() {
  const top = window.scrollY;
  const cards = $("grid").children;
  const headerBottom = document.querySelector(".header").getBoundingClientRect().bottom;
  let start = 0;
  let end = cards.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (cards[middle].getBoundingClientRect().bottom <= headerBottom) start = middle + 1;
    else end = middle;
  }
  const card = top > 0 ? cards[start] : null;
  return {
    top, shown: state.shown, code: card ? state.results[start].code : "",
    offset: card?.getBoundingClientRect().top ?? 0
  };
}

function cancelRestoreAfterScroll() {
  if (pendingPosition && state.shown && window.scrollY !== pendingScrollTop) pendingPosition = null;
}

function rememberPosition() {
  cancelRestoreAfterScroll();
  if (activePositionKey === undefined || (!catalogReady && !renderedLocalResults) || pendingPosition || !state.shown) return;
  const position = currentResultPosition();
  positions.delete(activePositionKey);
  positions.set(activePositionKey, position);
  if (positions.size > 24) positions.delete(positions.keys().next().value);
  try { sessionStorage.setItem(positionKey, JSON.stringify([...positions])); }
  catch { /* Keep the in-memory position for this page. */ }
}

function setPendingPosition(key) {
  pendingPosition = positions.get(key);
  pendingScrollTop = window.scrollY;
}

function selectPosition() {
  const key = getFilterParams().toString();
  if (key === activePositionKey) return;
  rememberPosition();
  activePositionKey = key;
  setPendingPosition(key);
}

function restoreCurrentPositionOnRender() {
  if ((!catalogReady && !renderedLocalResults) || pendingPosition) return;
  rememberPosition();
  setPendingPosition(activePositionKey);
}

function jasnaProfiles(item) {
  const copies = mediaReadsFor(item).cache.get(itemMediaKey(item)) ?? item.local.copies;
  return copies?.map(copy => copy.jasna).filter(Boolean);
}

function refreshJasnaOptions(items, force = false) {
  if (clmSource) return;
  // Counts depend on the catalogs, not on each keystroke in the search box.
  const local = includesLocalFilter("ltx-local") ? state.localItems : null;
  if (!force && jasnaOptionsSource?.catalog === state.items && jasnaOptionsSource.local === local
    && jasnaOptionsSource.filters === jasnaFilters) return;
  if (jasnaOptionsSource?.filters !== jasnaFilters) renderJasnaChips();
  jasnaOptionsSource = { catalog: state.items, local, filters: jasnaFilters };
  const counter = createJasnaCounter();
  items ??= local ? localFilterItems() : state.items;
  for (const item of items) if (hasLocal(item)) counter.add(jasnaProfiles(item));
  const { jasna = [{ key: "jasna", name: "有 LTX 参数", count: 0 }] } = counter.result();
  $("jasnaFilter").replaceChildren(new Option(jasnaFilters.length ? "添加参数" : "LTX 参数", ""),
    ...jasna.filter(({ key }) => !jasnaFilters.includes(key)).map(({ key, name, count }) => new Option(`${name} · ${count} 部`, key)));
}

function renderJasnaChips() {
  $("jasnaChips").replaceChildren(...jasnaFilters.map(filter => button(jasnaFilterLabel(filter) + " ×", () => {
    jasnaFilters = jasnaFilters.filter(value => value !== filter);
    updateFilters();
    $("jasnaFilter").focus();
  }, "chip", "main")));
}

function renderResults(resetScroll = false, reuseCards = false, { prioritizeProbes = resetScroll, applyingDetails = false } = {}) {
  cancelRestoreAfterScroll();
  updateCatalogControls();
  if (clmSource && !catalogReady) return;
  const scrollToTop = resetScroll && window.scrollY > 0;
  const isLocalFilter = includesLocalFilter("ltx-local");
  const awaitingFullCatalog = Boolean(recentPreview && !isLocalFilter);
  if (awaitingFullCatalog && catalogLoad) $("feedback").textContent = "正在读取完整目录…";
  if (awaitingFullCatalog && canShowRecentPreview()) {
    if (!recentPreview.visible) renderRecentPreview();
    if (resetScroll) cancelMediaOutsideSelection(new Set());
    if (scrollToTop) window.scrollTo({ top: 0 });
    if (pendingPosition) pendingScrollTop = window.scrollY;
    return;
  }
  if (recentPreview) recentPreview.visible = false;
  const visiblePosition = reuseCards && !pendingPosition && state.shown && window.scrollY > 0 ? currentResultPosition() : null;
  clearTimeout(mediaRenderTimer);
  mediaRenderTimer = undefined;
  resolutionQueue.clear();
  const query = normalize(state.query);
  const codeQuery = normalizeCode(query);
  const filterByResolution = includesLocalFilter("uhd") || includesLocalFilter("not:uhd");
  const excludeLtxLocal = includesLocalFilter("not:ltx-local");
  const subtitle = $("subtitleFilter").value;
  const matchesActor = ({ actors }) => !state.actor || actors.includes(state.actor);
  const matchesStatus = (item) => state.status === "all" || (state.status === "pending") === isPending(item);
  const matchesSelection = (item) => matchesActor(item) && matchesStatus(item);
  const batchMode = $("batchDialog").open ? $("batchMode").value : "";
  const deferredResolutions = [];
  const selectedProbeKeys = new Set();
  const selectedResolutionPending = [];
  const selectedResolutionFailures = [];
  let pendingResultProbes = 0;
  let failedResultProbes = 0;
  const localItems = isLocalFilter || (excludeLtxLocal && !clmSource) ? localFilterItems() : null;
  const items = isLocalFilter ? localItems : state.items;
  refreshJasnaOptions(items);
  const matchJasna = prepareJasnaFilters(jasnaFilters);
  const indexedLocalCodes = excludeLtxLocal && localItems ? new Set(localItems.map(({ code }) => code)) : null;
  const localPredicates = {
    video: hasLocal,
    marked: (item) => item.local.marked > 0,
    a: (item) => item.local.markedA > 0,
    "ltx-local": (item) => indexedLocalCodes?.has(item.code) ?? item.local.ltxLocal > 0,
    "remote-larger": (item) => Boolean(findLargerRemoteLink(item, subtitle))
  };
  const localConditions = localFilters.filter((filter) => baseWorkFilter(filter) !== "uhd").map((filter) => {
    const key = baseWorkFilter(filter);
    return { matches: localPredicates[key], include: key === filter };
  });
  const matching = items.filter((item) => {
    if (query && !matchesSearch(item, query, codeQuery)) return false;
    if (subtitle === "available" && !item.subtitleUrl && !hasSubtitledLtx(item)
      && !item.local.copies?.some(({ hasChineseSidecar }) => hasChineseSidecar)) return false;
    if (subtitle === "ltx-c" && !hasSubtitledLtx(item)) return false;
    if (!localConditions.every(({ matches, include }) => matches(item) === include)) return false;
    if (jasnaFilters.length && !matchJasna(jasnaProfiles(item), jasnaFilters[0])) return false;
    if (!filterByResolution) return true;
    if (!hasLocal(item)) return includesLocalFilter("not:uhd");
    const key = itemMediaKey(item);
    const { cache } = mediaReadsFor(item);
    const measured = cache.has(key);
    const copies = measured ? cache.get(key) : clmSource ? item.local.copies : null;
    if (copies?.some(is4kCopy)) return includesLocalFilter("uhd");
    if (measured && copies?.length && copies.every((copy) => !copy.probeBusy && hasDimensions(copy))) {
      return includesLocalFilter("not:uhd");
    }
    const selected = matchesSelection(item);
    if (!measured) {
      if (selected && (!batchMode || batchCandidate(item, batchMode, subtitle))) {
        resolutionQueue.set(key, item);
        selectedProbeKeys.add(key);
      } else deferredResolutions.push(item);
      if (selected) {
        pendingResultProbes++;
        if (item.links.length) selectedResolutionPending.push(item);
      }
    } else if (selected) {
      failedResultProbes++;
      if (item.links.length) selectedResolutionFailures.push(item);
    }
    return false;
  });
  for (const item of deferredResolutions) resolutionQueue.set(itemMediaKey(item), item);
  const eligible = state.actor ? matching.filter(matchesActor) : matching;
  const countPending = clmSource && pendingResultProbes > 0;
  renderStatus(eligible.length, eligible.filter(isPending).length, countPending && !eligible.length);
  updateActorFacets(matching.filter(matchesStatus), countPending);
  const results = eligible.filter(matchesStatus);
  const resultsPending = countPending && !results.length;
  const scoreUnavailable = clmSource && !results.some(hasScore);
  if (scoreUnavailable !== clmScoreUnavailable) {
    clmScoreUnavailable = scoreUnavailable;
    renderSort();
  }
  const sort = resultSort();
  const sortByClmScore = clmSource && sort.id === "score";
  results.sort((a, b) => {
    const left = sort.value(a), right = sort.value(b);
    if (sortByClmScore && Boolean(left) !== Boolean(right)) return left ? -1 : 1;
    const primary = typeof left === "number" ? left - right : collator.compare(left, right);
    const votes = sortByClmScore && left && left === right ? (b.votes || 0) - (a.votes || 0) : 0;
    return sort.direction * primary || sort.compareTies?.(a, b) || votes || collator.compare(a.code, b.code);
  });
  const previousResults = state.results;
  state.results = results;
  if (prioritizeProbes) {
    const needed = new Set(results.map(itemMediaKey));
    for (const key of selectedProbeKeys.size ? selectedProbeKeys : resolutionQueue.keys()) needed.add(key);
    cancelMediaOutsideSelection(needed);
  }
  if (resultsPending) $("localVolume").hidden = true;
  else renderLocalVolume(results, filterByResolution);
  const readingLocalCatalog = checksLocalCatalog() && localCatalogRequest?.pending;
  renderedLocalResults = isLocalFilter && localCatalogRequest?.pending === false;
  batchReadingLocalCatalog = Boolean(readingLocalCatalog);
  batchPendingResolutions = selectedResolutionPending;
  batchFailedResolutions = selectedResolutionFailures;
  const localError = checksLocalCatalog() ? localCatalogError : "";
  const waitingForFilterData = (!isLocalFilter && !catalogReady) || readingLocalCatalog || pendingResultProbes > 0;
  const savedPosition = catalogReady || renderedLocalResults ? pendingPosition : null;
  const savedAnchorIndex = savedPosition?.code ? results.findIndex(({ code }) => code === savedPosition.code) : -1;
  const restoringPosition = savedPosition && (!waitingForFilterData || (pendingResultProbes > 0 && savedAnchorIndex >= 0));
  const position = restoringPosition ? savedPosition : visiblePosition;
  const anchorIndex = position?.code ? results.findIndex(({ code }) => code === position.code) : -1;
  const count = Math.max(BATCH_SIZE, reuseCards ? state.shown : 0, position?.shown ?? 0,
    anchorIndex < 0 ? 0 : anchorIndex + BATCH_SIZE);
  const notes = [];
  if (detailsError) notes.push(detailsError);
  else if (state.localPending) notes.push("正在核对视频和字幕…");
  if (readingLocalCatalog) notes.push("正在读取本机馆藏…");
  if (pendingResultProbes && !state.localPending) notes.push(`正在读取 ${pendingResultProbes} 部的分辨率…`);
  if (failedResultProbes) notes.push(`${failedResultProbes} 部分辨率读取失败，可重读本地状态`);
  if (localError) notes.push(localError);
  if (jasnaFilters.length) notes.push("仅筛选已读取参数的本地文件");
  const partialCatalog = partialCatalogTotal !== null;
  if (partialCatalog) notes.push(`目录只载入 ${state.items.length} / ${partialCatalogTotal} 部，请重读本地状态`);
  if (!resultsPending) notes.unshift(`${results.length} 部 · 本地 ${results.filter(hasLocal).length} · LTX ${results.filter(({ local }) => local.marked).length}`);
  $("results").textContent = awaitingFullCatalog ? "" : notes.join(" · ");
  $("batchLinks").disabled = partialCatalog || !results.some(({ links }) => links.length);
  $("batchCount").textContent = resultsPending ? "—" : String(results.length);
  $("empty").hidden = results.length !== 0 || partialCatalog || waitingForFilterData || state.localPending || Boolean(localError || failedResultProbes);
  if (reuseCards) {
    reconcileResultCards(previousResults, count, applyingDetails);
  } else {
    replaceResultCards(count);
  }
  closeDetachedResourceLinks(applyingDetails);
  loadVisibleMedia();
  if ($("batchDialog").open && batchReady) renderBatch();
  if (position) {
    if (restoringPosition) pendingPosition = null;
    const anchor = $("grid").children[anchorIndex];
    const top = anchor ? window.scrollY + anchor.getBoundingClientRect().top - position.offset : position.top;
    window.scrollTo({ top, behavior: "instant" });
  } else if (scrollToTop) window.scrollTo({ top: 0 });
  if (pendingPosition) pendingScrollTop = window.scrollY;
}

function toggleActors(open) {
  const menu = $("actor-panel");
  const scrim = $("actorScrim");
  menu.classList.toggle("open", open);
  scrim.hidden = !open;
  scrim.classList.toggle("open", open);
  $("openActors").setAttribute("aria-expanded", String(open));
  if (open) $("actorSearch").focus();
}

function showClmChecks({ availability, localPending }) {
  if (!clmSource) return;
  const { checkedFiles, reusedFiles } = availability ?? {};
  $("results").title = !localPending && isCatalogCount(checkedFiles) && isCatalogCount(reusedFiles)
    ? `本次核对 ${checkedFiles} 个文件，复用 ${reusedFiles} 个文件的核对结果。` : "";
}

function applyCatalogMetadata(payload) {
  detailsController?.abort();
  detailsError = "";
  state.localPending = payload.localPending === true;
  state.libraryChecked = payload.libraryChecked;
  state.downloadsChecked = payload.downloadsChecked;
  state.snapshotVersion = isCatalogSnapshotVersion(payload.snapshotVersion) ? payload.snapshotVersion : undefined;
  state.fullSyncBaseVersion = state.snapshotVersion;
  const avatars = payload.avatars || {};
  const sameAvatars = recentPreview && Object.keys(avatars).length === Object.keys(state.avatars).length
    && Object.entries(avatars).every(([actor, url]) => state.avatars[actor] === url);
  if (!sameAvatars) state.avatars = avatars;
  state.actorPersonIds = new Map(isCatalogRecord(payload.actorPersonIds) ? Object.entries(payload.actorPersonIds) : []);
  const date = new Date(payload.fetchedAt);
  const snapshot = $("snapshot");
  snapshot.textContent = Number.isFinite(date.valueOf()) ? `本地快照 · ${dateFormatter.format(date)}` : "本地快照";
  if (clmSource) {
    const info = payload.clm ?? {};
    const counts = [isCatalogCount(info.totalStored) && `种子库 ${info.totalStored} 条`,
      isCatalogCount(info.pagesFetched) && info.pagesFetched > 0 && `上次读取 ${info.pagesFetched} 页`,
      info.complete === false && info.pagesFetched > 0 && "抓取未覆盖全部结果"].filter(Boolean);
    if (counts.length) snapshot.textContent = counts.join(" · ");
    $("empty").firstElementChild.textContent = info.totalStored === 0
      ? "种子库暂无记录。输入关键词或搜索链接即可抓取。" : "没有符合条件的作品。";
  }
  $("reload").title = clmSource ? `${snapshot.textContent}。点击后全量核对视频、字幕和下载目录。` : snapshot.textContent;
  showClmChecks(payload);
}

function showRecentPreview(payload) {
  const items = payload.items.map(prepareItem);
  applyCatalogMetadata(payload);
  recentPreview = { items: new Map(items.map((item) => [item.code, item])), actors: payload.actors,
    counts: payload.counts, display: JSON.stringify(display), visible: false };
  renderRecentPreview();
}

function canShowRecentPreview() {
  return getFilterParams().toString() === "sort=recent";
}

function renderRecentPreview() {
  const { total, local, marked, pending } = recentPreview.counts;
  recentPreview.visible = true;
  renderedLocalResults = false;
  state.actors = recentPreview.actors;
  state.actorItemCount = total;
  state.results = [...recentPreview.items.values()];
  renderStatus(total, pending);
  renderActors();
  $("results").textContent = `${total} 部 · 本地 ${local} · LTX ${marked}${state.localPending ? " · 本地待核对" : ""}`;
  $("batchCount").textContent = String(total);
  $("batchLinks").disabled = true;
  $("localVolume").hidden = true;
  $("empty").hidden = total !== 0;
  replaceResultCards();
}

async function readCatalogResponse(url) {
  const response = await fetch(url);
  return { ok: response.ok, payload: await response.json() };
}

async function completeCatalog(items) {
  const controller = new AbortController();
  detailsController = controller;
  const { signal } = controller;
  let payload, updated;
  try {
    const response = await fetch(`${catalogEndpoint}?view=details`, { signal });
    if (!response.ok) throw new Error();
    payload = await response.json();
    if (signal.aborted || items !== state.items) return;
    if (!state.snapshotVersion || payload.snapshotVersion !== state.snapshotVersion || !Array.isArray(payload.details)
      || typeof payload.libraryChecked !== "boolean" || typeof payload.downloadsChecked !== "boolean") throw new Error();
    const byCode = new Map(payload.details.map((detail) => [detail.code, detail]));
    updated = items.map((item) => {
      const detail = byCode.get(item.code);
      if (!detail || (detail.coverFallbacks != null && !Array.isArray(detail.coverFallbacks)) ||
        (detail.local !== null && (!Array.isArray(detail.local?.copies) || !detail.local.copies.every(isCatalogRecord)
          || ![detail.local.library, detail.local.downloads, detail.local.marked].every(isCatalogCount)))) throw new Error();
      const local = detail.local ?? { library: 0, downloads: 0, marked: 0, ltxLocal: 0, markedA: 0, folderMarked: 0, copies: [] };
      const sizes = new Set(local.copies.map(({ size }) => size));
      return { ...item, local, coverUrl: detail.coverUrl, coverFallbacks: detail.coverFallbacks,
        links: item.links.map((link) => ({ ...link, sizeMatch: sizes.has(link.size) })) };
    });
  } catch {
    if (signal.aborted || items !== state.items) return;
    detailsError = "本地核对未完成，当前显示索引记录，请重读本地状态。";
    renderResults(false, true);
    return;
  } finally {
    if (detailsController === controller) detailsController = null;
  }
  state.items = updated;
  state.libraryChecked = payload.libraryChecked;
  state.downloadsChecked = payload.downloadsChecked;
  state.localPending = false;
  showClmChecks(payload);
  if (!state.libraryChecked || !state.downloadsChecked) detailsError = "部分本地目录或索引暂不可读，结果可能不完整。";
  growthCatalog = { items: updated, fetchedAt: state.fetchedAt };
  seriesCards.update();
  if (clmSource) {
    catalogMediaReads = resetMediaReads(catalogMediaReads);
    seedCatalogMediaReads(updated);
  }
  renderResults(false, true, { applyingDetails: true });
}

const isCatalogRecord = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
const isCatalogCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isCatalogSnapshotVersion = (value) => typeof value === "string" && /^(?:[a-f0-9]{64}|missing)$/.test(value);

function hasCatalogItems(payload) {
  return Array.isArray(payload?.items) && payload.items.every((item) => {
    const local = item?.local;
    return typeof item?.code === "string" && Boolean(item.code.trim()) && Array.isArray(item.links)
      && Array.isArray(item.actors) && item.actors.every((actor) => typeof actor === "string")
      && isCatalogRecord(local) && [local.library, local.downloads, local.marked].every(isCatalogCount)
      && (local.copies == null || Array.isArray(local.copies) && local.copies.every(isCatalogRecord))
      && (item.genres == null || Array.isArray(item.genres)) && (item.coverFallbacks == null || Array.isArray(item.coverFallbacks))
      && (!item.rawScore || typeof item.rawScore === "number");
  });
}

function hasRecentPreview(payload) {
  const { total, local, marked, pending } = payload.counts ?? {};
  return hasCatalogItems(payload) && [total, local, marked, pending].every(isCatalogCount) && total >= payload.items.length
    && Array.isArray(payload.actors) && payload.actors.every((entry) => Array.isArray(entry)
      && typeof entry[0] === "string" && isCatalogCount(entry[1]));
}

function syncRecoveryHint(recovery) {
  if (recovery?.confirmed) return `目录已同步。${SYNC_LOCAL_READ_FAILED}`;
  if (recovery?.pending) return "尚未收到本次同步回执，可重读本地目录或结束核对。";
  return recovery ? SYNC_LOCAL_READ_FAILED : "";
}

function recentSyncReadHint() {
  if (!state.fullSyncBaseVersion) return SYNC_BASE_UNAVAILABLE;
  return state.snapshotVersion !== state.fullSyncBaseVersion
    ? "当前本地目录暂不可读，请重读本地目录，或使用完整同步。" : "";
}

function currentCatalogSyncHint() {
  return syncRecoveryHint(catalogSyncState?.recovery) || recentSyncReadHint();
}

function syncAddedCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function readCatalogSyncState() {
  if (!catalogSyncStorage) return null;
  try {
    const entry = JSON.parse(sessionStorage.getItem(catalogSyncKey) || "null");
    if (typeof entry?.id !== "string" || !entry.id) return null;
    const saved = entry.recovery;
    const recovery = saved?.confirmed === true ? { confirmed: true, added: syncAddedCount(saved.added) }
      : typeof saved?.base === "string" ? { base: saved.base, pending: saved.pending === true,
        operationId: typeof saved.operationId === "string" ? saved.operationId : undefined,
        baseVersion: typeof saved.baseVersion === "string" ? saved.baseVersion
          : typeof saved.fullBase === "string" ? saved.fullBase : undefined,
        full: saved.full === true || typeof saved.fullBase === "string",
        manual: saved.manual === true,
        conflict: typeof saved.conflict === "string" ? saved.conflict : "" } : null;
    return { id: entry.id, recovery };
  } catch { return null; }
}

function newCatalogSyncId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, "0")).join("");
}

async function readCatalogSyncReceipt(operationId) {
  if (!operationId) return null;
  try {
    const response = await fetch(`/api/fanhao/ltx/sync-status?id=${encodeURIComponent(operationId)}`, {
      cache: "no-store", signal: AbortSignal.timeout(3000)
    });
    if (!response.ok) return null;
    const receipt = await response.json();
    if (receipt?.state === "succeeded") return { confirmed: true, added: syncAddedCount(receipt.added) };
    if (receipt?.state === "failed" && typeof receipt.error === "string" && receipt.error) {
      return { error: receipt.error, code: receipt.code };
    }
  } catch { /* Keep the pending check available if the local receipt is unavailable. */ }
  return null;
}

function updateCatalogSyncState(recovery, expectedId) {
  const current = readCatalogSyncState() ?? catalogSyncState;
  if (expectedId !== undefined && current?.id !== expectedId) {
    catalogSyncState = current;
    return null;
  }
  // Keep the settled revision so an older document cannot restore or clear a newer receipt.
  const id = newCatalogSyncId();
  catalogSyncState = { id, recovery };
  if (catalogSyncStorage) {
    try { sessionStorage.setItem(catalogSyncKey, JSON.stringify(catalogSyncState)); }
    catch { catalogSyncStorage = false; }
  }
  return id;
}

function showNewerCatalogSyncHint(expectedId) {
  if (clmSource) return false;
  const current = readCatalogSyncState() ?? catalogSyncState;
  if (current?.id === expectedId) return false;
  catalogSyncState = current;
  $("catalogImportStatus").textContent = $("feedback").textContent = currentCatalogSyncHint();
  return true;
}

function updateCatalogControls() {
  const busy = Boolean(catalogLoad);
  const recovery = catalogSyncState?.recovery;
  const pending = recovery?.pending === true;
  const needsBase = !state.fullSyncBaseVersion;
  $("reload").disabled = busy && (clmSource || catalogLoad.sync || !includesLocalFilter("ltx-local"));
  if (clmSource) return;
  const sync = $("syncCatalog");
  const caption = catalogLoad?.sync ? "导入中…" : "更新目录";
  sync.disabled = busy;
  if (sync.textContent !== caption) sync.textContent = caption;
  const recentSync = $("openRecentSync");
  const recentCaption = recovery || recentSyncReadHint() ? "重读本地目录" : "只拉新增";
  if (recentSync.textContent !== recentCaption) recentSync.textContent = recentCaption;
  recentSync.disabled = busy || Boolean(catalogPopup);
  $("openCatalogSync").disabled = pending || needsBase || recentSync.disabled;
  $("catalogImportChoose").disabled = pending || needsBase;
  $("catalogImportClipboard").disabled = pending || needsBase || Boolean(catalogInputRead && !catalogInputRead.file);
  $("catalogImportSubmit").disabled = pending || needsBase || Boolean(catalogLoad?.sync || catalogInputRead?.file || catalogDraft?.needsRecheck);
  const finishCheck = $("finishCatalogSyncCheck");
  finishCheck.hidden = !pending;
  finishCheck.disabled = recentSync.disabled;
}

async function readClmChanges({ verified = false } = {}) {
  if (catalogLoad) await catalogLoad.promise;
  return load({ initialUrl: verified ? catalogEndpoint : `${catalogEndpoint}?view=index` });
}

function reloadLocalState() {
  const localFilter = !clmSource && includesLocalFilter("ltx-local");
  if (localFilter && localCatalogRequest?.refresh && localCatalogRequest.pending) return;
  if (!catalogLoad || !localFilter) {
    void load({ refresh: true });
    return;
  }
  if (catalogLoad.sync) return;
  catalogLoad.localRevisionBeforeReload ??= localCatalogRevision;
  restoreCurrentPositionOnRender();
  resetLocalCatalogRequest();
  loadLocalCatalog({ refresh: true });
  renderResults(false, true);
}

function load(options = {}) {
  if (catalogLoad) {
    if (!options.refresh) return Promise.resolve(false);
    if (catalogLoad.refresh) return catalogLoad.promise;
    return catalogLoad.promise.then(() => load(options));
  }
  const reading = { refresh: options.refresh, sync: options.catalogJson !== undefined, localRevisionBeforeReload: null, promise: null };
  if (reading.sync) {
    catalogSyncState = readCatalogSyncState() ?? catalogSyncState;
    if (catalogSyncState?.recovery?.pending) {
      $("catalogImportStatus").textContent = syncRecoveryHint(catalogSyncState.recovery);
      updateCatalogControls();
      return Promise.resolve(false);
    }
    if (!isCatalogSnapshotVersion(options.baseVersion)) {
      $("catalogImportStatus").textContent = SYNC_BASE_UNAVAILABLE;
      updateCatalogControls();
      return Promise.resolve(false);
    }
  }
  catalogLoad = reading;
  updateCatalogControls();
  reading.promise = readAndApplyCatalog(options, reading).finally(() => {
    catalogLoad = null;
    updateCatalogControls();
  });
  return reading.promise;
}

async function loadGrowthCatalog(signal) {
  if (catalogLoad) await catalogLoad.promise;
  else if (!growthCatalog) await load();
  signal.throwIfAborted();
  if (!growthCatalog) throw new Error("暂时无法读取完整 LTX 目录，请重试。");
  return growthCatalog;
}

async function readAndApplyCatalog({ refresh = false, catalogJson, recentBase, baseVersion, manualDraft,
  initialUrl = catalogEndpoint }, reading) {
  const feedback = $("feedback");
  const { sync } = reading;
  feedback.textContent = sync ? "正在校验并导入目录…" : "";
  if (!clmSource) catalogSyncState = readCatalogSyncState() ?? catalogSyncState;
  const previousRecovery = catalogSyncState?.recovery;
  let receiptId = catalogSyncState?.id;
  let synced = false;
  let added;
  let recovery = sync ? null : previousRecovery;
  let receiptError = "";
  let unreadableSnapshotVersion;
  try {
    if (sync) {
      const body = recentBase ? JSON.stringify({ baseFetchedAt: recentBase, catalog: JSON.parse(catalogJson) }) : catalogJson;
      const operationId = newCatalogSyncId();
      const pending = { base: recentBase ?? state.fetchedAt ?? "", baseVersion, full: !recentBase,
        manual: Boolean(manualDraft), pending: true, operationId };
      if (manualDraft) submittedCatalogDraft = { operationId, draft: manualDraft };
      receiptId = updateCatalogSyncState(pending);
      const headers = {
        "Content-Type": "application/json", "X-FanHao-Ltx-Sync-Id": operationId, "X-FanHao-Ltx-Base-Version": baseVersion
      };
      let result;
      try {
        result = await fetch(recentBase ? "/api/fanhao/ltx/sync/recent" : "/api/fanhao/ltx/sync", {
          method: "POST", headers, body
        });
      } catch {
        // A dropped connection can hide the response after the server saves the snapshot.
        recovery = pending;
      }
      // A server error can replace the response after the import has committed.
      const serverError = result?.status >= 500;
      const failure = result && !result.ok && !serverError ? await result.json().catch(() => null) : null;
      const message = typeof failure?.error === "string" ? failure.error.trim() : "";
      const reply = result?.ok ? await result.json().catch(() => null) : null;
      const needsReceiptCheck = serverError || (result?.status === 409 && !message)
        || (result?.ok && !recentBase && reply?.ok !== true);
      if (result && !needsReceiptCheck && submittedCatalogDraft?.operationId === operationId) submittedCatalogDraft = null;
      if (needsReceiptCheck) {
        recovery = pending;
      } else if (result && !result.ok) {
        const error = message || "同步请求失败，请重试。";
        if (result.status !== 409 || (!recentBase && failure?.code !== "ltx-snapshot-changed")) {
          receiptId = updateCatalogSyncState(previousRecovery ?? null, receiptId);
          throw new Error(error);
        }
        recovery = { base: pending.base, baseVersion, full: pending.full, manual: pending.manual, conflict: error };
      } else if (result) {
        if (recentBase) {
          if (reply?.ok === true) added = syncAddedCount(reply.added);
          if (added === undefined) {
            if (showNewerCatalogSyncHint(receiptId)) return false;
            const savedReceipt = await readCatalogSyncReceipt(operationId);
            if (savedReceipt?.confirmed) added = savedReceipt.added;
          }
        }
        const noNewItems = added === 0;
        receiptId = updateCatalogSyncState(noNewItems ? null : { confirmed: true, added }, receiptId);
        if (!receiptId) {
          $("catalogImportStatus").textContent = feedback.textContent = currentCatalogSyncHint();
          return false;
        }
        if (noNewItems) {
          showCatalogSyncResult("没有新收录作品。");
          return true;
        }
        synced = true;
        $("catalogImportStatus").textContent = feedback.textContent = "目录已同步，正在读取本地状态…";
        clearSubmittedCatalogDraft(manualDraft);
      }
      if (recovery) {
        receiptId = updateCatalogSyncState(recovery, receiptId);
        if (!receiptId) {
          $("catalogImportStatus").textContent = feedback.textContent = currentCatalogSyncHint();
          return false;
        }
        $("catalogImportStatus").textContent = "正在重新读取本地目录…";
        feedback.textContent = "正在重新读取本地目录…";
      }
    }
    if (recovery?.pending) {
      const operationId = recovery.operationId;
      const receipt = await readCatalogSyncReceipt(operationId);
      if (receipt) {
        if (receipt.code === "ltx-snapshot-changed") {
          recovery = { base: recovery.base, baseVersion: recovery.baseVersion, full: recovery.full,
            manual: recovery.manual, conflict: receipt.error };
        } else {
          receiptError = receipt.error || "";
          recovery = receipt.confirmed ? receipt : null;
        }
        receiptId = updateCatalogSyncState(recovery, receiptId);
      }
      if (showNewerCatalogSyncHint(receiptId)) return false;
      if (receipt && submittedCatalogDraft?.operationId === operationId) {
        manualDraft ??= submittedCatalogDraft.draft;
        submittedCatalogDraft = null;
      }
      if (receipt?.confirmed) clearSubmittedCatalogDraft(manualDraft);
    }
    if (matchesCatalogConflictBase(recovery, catalogDraft?.baseVersion)) {
      catalogDraft.needsRecheck = true;
      $("catalogImportManual").open = true;
    }
    growthCatalog = undefined;
    const url = refresh ? `${catalogEndpoint}?refresh=1` : initialUrl;
    let { ok, payload } = await readCatalogResponse(url);
    if (showNewerCatalogSyncHint(receiptId)) return false;
    if (!clmSource && ok && payload?.preview === "recent" && new URL(url, location.href).searchParams.get("preview") === "recent") {
      if (canShowRecentPreview() && hasRecentPreview(payload)) showRecentPreview(payload);
      ({ ok, payload } = await readCatalogResponse(payload.localPending ? "/api/fanhao/ltx?view=index" : "/api/fanhao/ltx"));
      if (showNewerCatalogSyncHint(receiptId)) return false;
    }
    if (!ok) {
      if (isCatalogSnapshotVersion(payload?.snapshotVersion)) {
        unreadableSnapshotVersion = payload.snapshotVersion;
        state.fullSyncBaseVersion = unreadableSnapshotVersion;
        if (unreadableSnapshotVersion === "missing") state.snapshotVersion = "missing";
      }
      throw new Error(payload?.error || (clmSource ? "读取种子库失败。" : "读取本地 LTX 目录失败。"));
    }
    if (payload?.preview != null || !hasCatalogItems(payload)) {
      throw new Error(`${clmSource ? "种子库" : "LTX 完整目录"}响应异常，请重读本地状态。`);
    }
    const reuseCards = Boolean(recentPreview && !includesLocalFilter("remote-larger") && recentPreview.display === JSON.stringify(display)
      && state.libraryChecked === payload.libraryChecked && state.downloadsChecked === payload.downloadsChecked);
    const previewItems = reuseCards ? recentPreview.items : null;
    const records = clm4kOnly ? payload.items.filter((item) => item.links.some((link) => link?.is4k && isResourceLink(link))) : payload.items;
    const items = records.map((item) => {
      const prepared = prepareItem(item);
      const previous = previewItems?.get(item.code);
      return previous && JSON.stringify(previous) === JSON.stringify(prepared) ? previous : prepared;
    });
    restoreCurrentPositionOnRender();
    applyCatalogMetadata(payload);
    state.items = items;
    seriesCards.update();
    state.fetchedAt = payload.fetchedAt;
    growthCatalog = { items: state.items, fetchedAt: state.fetchedAt };
    state.latestAddedAt = state.items.reduce((latest, { addedAt }) =>
      Number.isSafeInteger(addedAt) ? Math.max(latest, addedAt) : latest, 0);
    recentPreview = null;
    partialCatalogTotal = null;
    if ((refresh || sync) && reading.localRevisionBeforeReload === null) {
      resetLocalCatalogRequest();
      libraryMediaReads = resetMediaReads(libraryMediaReads);
    }
    if (checksLocalCatalog()) loadLocalCatalog({ refresh: refresh || sync });
    catalogMediaReads = resetMediaReads(catalogMediaReads);
    if (clmSource) seedCatalogMediaReads(items);
    localRevisionForCatalogCopies = reading.localRevisionBeforeReload;
    catalogReadFailed = false;
    catalogReady = true;
    renderResults(false, reuseCards && !refresh && !sync);
    if (state.localPending) void completeCatalog(items);
    const note = [!state.localPending && (!state.libraryChecked || !state.downloadsChecked) ? "部分本地目录或索引暂不可读，结果可能不完整。" : "",
      ...(clmSource && Array.isArray(payload.clm?.warnings) ? payload.clm.warnings.filter((warning) => typeof warning === "string") : [])].filter(Boolean).join(" ");
    const snapshotChanged = recovery?.baseVersion ? Boolean(state.snapshotVersion && state.snapshotVersion !== recovery.baseVersion)
      : Boolean(state.fetchedAt && state.fetchedAt !== recovery?.base);
    const stillPending = recovery?.pending === true;
    const manualConflict = recovery?.manual && recovery.conflict;
    const manualBaseReady = manualConflict && state.snapshotVersion;
    if ((manualConflict || catalogDraft?.needsRecheck) && state.snapshotVersion) rebaseCatalogDraft(recovery);
    if (receiptId && (recovery || synced) && !stillPending && (!manualConflict || manualBaseReady)) {
      updateCatalogSyncState(null, receiptId);
    }
    if (receiptError) {
      $("catalogImportStatus").textContent = feedback.textContent = `更新失败：${receiptError}`;
      return false;
    }
    if (recovery) {
      const updated = recovery.conflict
        ? recovery.full ? "已读取最新本地目录，请重新进行完整同步。" : "已读取最新本地目录，可以再次拉取新增。"
        : "已读取最新本地目录，同步回执未收到。";
      let status = recovery.conflict || "已重读本地目录，尚未确认本次同步。";
      if (recovery.confirmed) {
        status = recovery.added === 0 ? "没有新收录作品。" : "目录已同步，已重读本地目录。";
        if (recovery.added > 0) status += `本次新增 ${recovery.added} 部。`;
      } else if (manualBaseReady) status = "已读取最新本地目录，可核对 JSON 后重新导入。";
      else if (snapshotChanged) status = stillPending ? "已读取最新本地目录，尚未确认本次同步。" : updated;
      $("catalogImportStatus").textContent = status;
      feedback.textContent = `${status}${note}`;
      return !sync;
    }
    if (synced) {
      let caption = "目录已更新";
      if (recentBase) caption = added === undefined ? "已重新读取本地目录" : `已新增 ${added} 部`;
      showCatalogSyncResult(`${caption}，共 ${state.items.length} 部。${note}`);
    } else feedback.textContent = note;
    return true;
  } catch (error) {
    if (showNewerCatalogSyncHint(receiptId)) return false;
    if (unreadableSnapshotVersion && recovery?.manual && recovery.conflict) {
      rebaseCatalogDraft(recovery);
      if (receiptId) updateCatalogSyncState(null, receiptId);
      $("catalogImportStatus").textContent = feedback.textContent = unreadableSnapshotVersion === "missing"
        ? "本地快照已不存在，可核对 JSON 后重新导入。"
        : "本地快照仍无法读取，可核对 JSON 后重新导入。";
    } else if (receiptError) {
      $("catalogImportStatus").textContent = feedback.textContent = `更新失败：${receiptError} 本地目录也暂时无法读取。`;
    } else if (recovery || synced) {
      const hint = recovery?.pending ? `本次同步尚未确认。${SYNC_LOCAL_READ_FAILED}` : syncRecoveryHint(recovery ?? { confirmed: true });
      $("catalogImportStatus").textContent = feedback.textContent = hint;
    } else {
      if (sync) $("catalogImportStatus").textContent = error.message;
      feedback.textContent = sync ? `更新失败：${error.message}` : error.message;
    }
    if (!sync || synced) {
      localRevisionForCatalogCopies ??= reading.localRevisionBeforeReload ?? localCatalogRevision;
      catalogReadFailed = true;
      const hadPreview = Boolean(recentPreview);
      const localFilter = includesLocalFilter("ltx-local");
      if (localFilter) restoreCurrentPositionOnRender();
      if (hadPreview) {
        state.items = [...recentPreview.items.values()];
        if (state.localPending) void completeCatalog(state.items);
        seriesCards.update();
        const { total } = recentPreview.counts;
        partialCatalogTotal = total > state.items.length ? total : null;
        recentPreview = null;
      } else if (!state.items.length && !catalogReady) {
        $("snapshot").textContent = "本地快照暂不可用";
      }
      catalogReady = true;
      if ((refresh || synced) && reading.localRevisionBeforeReload === null) resetLocalCatalogRequest();
      if (checksLocalCatalog()) loadLocalCatalog({ refresh: refresh || synced });
      if (hadPreview || checksLocalCatalog()) renderResults(false, true);
    }
    return false;
  }
}

function getFilterParams({ explicitLocal = false } = {}) {
  const params = new URLSearchParams();
  if (clmSource) {
    params.set("source", "clm");
    if (!clm4kOnly) params.set("quality", "all");
  }
  const local = encodeLocalFilters(localFilters);
  const values = {
    q: state.query.trim(),
    actor: state.actor,
    status: state.status === "all" ? "" : state.status,
    local: !explicitLocal && local === defaultLocalFilter ? "" : local,
    subtitle: $("subtitleFilter").value === "all" ? "" : $("subtitleFilter").value,
    jasna: jasnaFilters.join(","),
    sort: state.sort === defaultSort ? "" : state.sort
  };
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
  const defaultDirection = sortOptions.find(({ id }) => id === state.sort).direction;
  if (state.direction !== defaultDirection) params.set("order", state.direction > 0 ? "asc" : "desc");
  return params;
}

function setSelectValue(id, value) {
  const select = $(id);
  select.value = value || "all";
  if (select.selectedIndex < 0) select.value = "all";
}

let filterLocationSearch = location.search;
const hasViewParams = (params) => filterViewKeys.some((key) => params.has(key));

function saveLocalFilters() {
  try { localStorage.setItem(localFilterKey, encodeLocalFilters(localFilters)); }
  catch { /* The URL still retains this selection. */ }
}

function restoreLocalFilters(params) {
  const initial = new URLSearchParams(params);
  if (hasViewParams(initial)) return initial;
  let saved = history.state?.ltxLocalFilters;
  if (typeof saved !== "string") {
    try { saved = localStorage.getItem(localFilterKey); }
    catch { /* Use the catalog default. */ }
  }
  if (saved) initial.set("local", saved);
  return initial;
}

function navigateFilters(mode) {
  selectPosition();
  const params = getFilterParams();
  writeFilterViewUrl(params, mode);
  if (!hasViewParams(params) && history.state?.ltxLocalFilters !== defaultLocalFilter) {
    history.replaceState({ ...history.state, ltxLocalFilters: defaultLocalFilter }, "");
  }
  filterLocationSearch = location.search;
  updateClmQualitySwitch();
}

function updateClmQualitySwitch() {
  if (!clmSource) return;
  const url = new URL(location.href);
  if (clm4kOnly) url.searchParams.set("quality", "all");
  else url.searchParams.delete("quality");
  $("clmQualitySwitch").href = `${url.pathname}${url.search}`;
}

function applyFilterParams(params, { render = true, navigate = false } = {}) {
  const sort =
    sortOptions.find(({ id }) => id === params.get("sort")) ?? sortOptions.find(({ id }) => id === defaultSort);
  const order = params.get("order");
  const status = params.get("status");
  $("search").value = params.get("q") || "";
  state.query = $("search").value;
  state.actor = params.get("actor") || "";
  state.status = ["confirmed", "pending"].includes(status) ? status : "all";
  state.sort = sort.id;
  state.direction = order === "asc" ? 1 : order === "desc" ? -1 : sort.direction;
  localFilters = decodeLocalFilters(params.get("local") || defaultLocalFilter);
  renderLocalFilterControls(localFilters);
  setSelectValue("subtitleFilter", params.get("subtitle"));
  jasnaFilters = clmSource ? [] : [...new Set((params.get("jasna") || "").split(",").filter(jasnaFilterLabel))];
  if (navigate) {
    saveLocalFilters();
    navigateFilters();
  }
  else selectPosition();
  if (!render) return;
  if (checksLocalCatalog()) loadLocalCatalog();
  renderSort();
  renderResults(true);
}

function updateFilters(mode = "push") {
  navigateFilters(mode);
  renderResults(true);
}

function applySearchInput() {
  state.query = $("search").value;
  updateFilters("replace");
}

if (clmSource) {
  $("jasnaTool").hidden = true;
  document.title = "种子库 · FanHao";
  const home = document.querySelector(".brand .home");
  home.href = "/fanhao/ltx?source=clm";
  home.setAttribute("aria-label", "种子库首页");
  home.querySelector(".mark").textContent = "CLM";
  $("catalog").querySelector("h2").textContent = "种子目录";
  $("grid").setAttribute("aria-label", "种子库作品");
  $("catalogSourceSwitch").href = "/fanhao/ltx";
  $("catalogSourceSwitch").textContent = "LTX 资源库";
  $("batchCount").textContent = "—";
  $("clmQualitySwitch").hidden = false;
  $("clmQualitySwitch").textContent = clm4kOnly ? "查看全部种子" : "查看 4K 候选";
  updateClmQualitySwitch();
  $("syncCatalog").hidden = true;
  $("openGrowth").hidden = true;
  const displayOptions = $("displayDialog");
  displayOptions.querySelector('[data-display="original"]').parentElement.hidden = true;
  displayOptions.querySelector('[data-display="added"]').parentElement.lastChild.textContent = " 显示种子创建时间";
  $("resourceLinksList").addEventListener("change", updateClmResourceCopy);
  $("clm-resource-copy-selected").addEventListener("click", async () => {
    const magnets = selectedClmLinks();
    if (!magnets.length) return;
    const text = magnets.join("\n");
    const dialog = $("resourceLinksDialog");
    const launcher = resourceLinksButton;
    const isCurrent = () => dialog.open && resourceLinksButton === launcher && selectedClmLinks().join("\n") === text;
    const fallback = $("clm-resource-copy-fallback");
    const status = $("clm-resource-copy-status");
    try {
      await navigator.clipboard.writeText(text);
      if (isCurrent()) status.textContent = `已复制 ${magnets.length} 条磁力`;
    } catch {
      if (!isCurrent()) return;
      fallback.value = text;
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
      status.textContent = "已选中链接，可按 Ctrl+C 复制。";
    }
  });
  void import("./clm-source.js?v=20261209-clm-history").then(({ installClmCapture }) => {
    installClmCapture({ onStored: () => readClmChanges() });
  }).catch(() => { $("feedback").textContent = "抓取控件加载失败，请刷新页面。"; });
}
const renderLocalFilterControls = installLocalFilterControls($("localFilters"), {
  clmSource, createIcon: icon,
  onChange(next) {
    localFilters = next;
    renderLocalFilterControls(localFilters);
    saveLocalFilters();
    if (checksLocalCatalog()) loadLocalCatalog();
    updateFilters();
  }
});
applyFilterParams(restoreLocalFilters(sourceParams), { render: false });
if (!hasViewParams(sourceParams)) navigateFilters("replace");
installFilterViews({
  getParams: getFilterParams,
  applyParams(params) {
    const target = catalogScope(params);
    if (target === currentScope) return applyFilterParams(params, { navigate: true });
    // The endpoint and quality scope are fixed at page load. Pin even an empty
    // saved view so the destination does not restore a newer local preference.
    if (!hasViewParams(params)) params.set("local", defaultFilterFor(target));
    location.assign(filterViewUrl(params, ["source", "quality", ...filterViewKeys]));
  },
  getLinkParams: () => {
    const params = getFilterParams();
    return hasViewParams(params) ? params : getFilterParams({ explicitLocal: true });
  }
});
$("resourceLinksDialog").addEventListener("close", (event) => {
  if (!event.currentTarget.open) resourceLinksButton = null;
});
window.addEventListener("popstate", () => {
  if (filterLocationSearch === location.search) return;
  filterLocationSearch = location.search;
  const resourceDialog = $("resourceLinksDialog");
  const resourceCode = resourceDialog.open ? resourceDialog.dataset.code : "";
  if ($("filterViews").open) $("filterViews").close();
  if ($("batchDialog").open) {
    stopBatch("筛选条件已变更，已停止剩余链接。");
    $("batchDialog").close();
  }
  if (resourceDialog.open) resourceDialog.close();
  applyFilterParams(new URLSearchParams(location.search));
  updateClmQualitySwitch();
  if (resourceCode) focusResourceLinksButton(resourceCode);
});
window.addEventListener("pagehide", rememberPosition);
window.addEventListener("pageshow", (event) => {
  if (event.persisted && clmSource && !catalogLoad) void readClmChanges();
});
window.addEventListener("scroll", cancelRestoreAfterScroll, { passive: true });
$("openActors").append(icon("people", 20));
$("openActors").addEventListener("click", () => toggleActors(true));
$("closeActors").addEventListener("click", () => { toggleActors(false); $("openActors").focus(); });
$("actorScrim").addEventListener("click", () => toggleActors(false));
$("actorChip").addEventListener("click", () => setActor(""));
$("actorSearch").addEventListener("input", renderActors);
$("actors").addEventListener("focusin", (event) => {
  if (event.target === actorSentinel.previousElementSibling && actorView.shown < actorView.matching.length) appendActors();
});
$("search").addEventListener("input", (event) => {
  if (!event.isComposing) applySearchInput();
});
$("search").addEventListener("compositionend", applySearchInput);
$("subtitleFilter").addEventListener("change", () => updateFilters());
$("jasnaFilter").addEventListener("focus", () => refreshJasnaOptions(null, true));
$("jasnaFilter").addEventListener("change", (event) => {
  const value = event.target.value;
  if (!jasnaFilterLabel(value)) return;
  const field = value.split(":")[1];
  jasnaFilters = [...jasnaFilters.filter(key => key.split(":")[1] !== field), value];
  updateFilters();
});
const growthDialog = $("growthDialog");
let growthChart;
$("openGrowth").addEventListener("click", async () => {
  growthDialog.showModal();
  if (!growthChart) {
    const host = $("growthChart");
    host.textContent = "正在加载增长图…";
    try {
      const [{ createGrowthChart }, { buildLtxGrowth }] = await Promise.all([
        import("./growth-chart.js?v=20261127-ltx-growth-time"),
        import("./growth-data.js?v=20261127-ltx-growth-time")
      ]);
      if (growthChart || !growthDialog.open) return;
      growthChart = createGrowthChart(host, {
        load: async ({ signal }) => buildLtxGrowth(await loadGrowthCatalog(signal))
      });
    } catch {
      host.textContent = "增长图加载失败，请刷新页面后重试。";
      return;
    }
  }
  void growthChart.open();
});
growthDialog.addEventListener("close", () => {
  if (!growthDialog.open) growthChart?.close();
});
$("displaySettings").addEventListener("click", () => $("displayDialog").showModal());
for (const control of $("displayDialog").querySelectorAll("[data-display]")) {
  const key = control.dataset.display;
  control.checked = display[key];
  control.addEventListener("change", () => {
    display[key] = control.checked;
    try { localStorage.setItem(displayKey, JSON.stringify(display)); } catch { /* Use this session's settings. */ }
    renderResults();
  });
}
$("loadMore").addEventListener("click", () => appendResults());
$("reload").addEventListener("click", reloadLocalState);
$("syncCatalog").addEventListener("click", () => {
  resetCatalogInputRead();
  closeCatalogPopup();
  catalogSyncState = readCatalogSyncState() ?? catalogSyncState;
  setCatalogDialogBase();
  updateCatalogControls();
  $("catalogImportStatus").textContent = currentCatalogSyncHint();
  $("catalogImport").showModal();
});
const LTX_CATALOG_ORIGIN = "https://ltxlib.dpdns.org";
const CATALOG_POPUP_PROTOCOL = 2;
const CATALOG_POPUP_UPGRADE_HINT = "同步脚本版本过旧。请通过「安装或更新同步脚本」更新后重试。已保留本地快照。";
const CATALOG_POPUP_INCOMPLETE_HINT = "官网回传的目录分页尚未完整，已保留本地快照。请使用新版同步脚本拉取完整目录。";
const CATALOG_POPUP_INVALID_HINT = "官网回传的目录格式无法导入，已保留本地快照。";
const MAX_CATALOG_IMPORT_BYTES = 32 * 1024 * 1024;
const CATALOG_POPUP_IDLE_MS = 5 * 60_000;
let catalogPopup;
let catalogInputRead;
let catalogDialogBase;
let catalogDraft;
let submittedCatalogDraft;

function setCatalogDraft(text, baseVersion) {
  $("catalogImportJson").value = text;
  catalogDraft = text.trim() ? { baseVersion } : null;
}

function clearSubmittedCatalogDraft(draft) {
  if (draft && catalogDraft === draft) setCatalogDraft("");
}

function showCatalogSyncResult(summary) {
  if (catalogDraft) $("catalogImportStatus").textContent = `${summary}当前 JSON 尚未导入。`;
  else $("catalogImport").close();
  $("feedback").textContent = summary;
}

function setCatalogDialogBase() {
  catalogDialogBase = state.fullSyncBaseVersion;
  if (catalogDialogBase && catalogDraft && !catalogDraft.baseVersion) catalogDraft.baseVersion = catalogDialogBase;
}

function matchesCatalogConflictBase(recovery, baseVersion) {
  return recovery?.manual && recovery.conflict && isCatalogSnapshotVersion(recovery.baseVersion)
    && baseVersion === recovery.baseVersion;
}

function rebaseCatalogDraft(recovery) {
  setCatalogDialogBase();
  if (catalogDraft?.needsRecheck || matchesCatalogConflictBase(recovery, catalogDraft?.baseVersion)) {
    catalogDraft.baseVersion = catalogDialogBase;
    catalogDraft.needsRecheck = false;
  }
  const read = catalogInputRead;
  if (read && matchesCatalogConflictBase(recovery, read.baseVersion)) {
    read.baseVersion = catalogDialogBase;
    if (!read.file) read.requiresConfirmation = true;
  }
}

function resetCatalogInputRead() {
  catalogInputRead = null;
  $("catalogImportClipboard").disabled = false;
  updateCatalogControls();
}

function isCurrentCatalogInputRead(read) {
  return catalogInputRead === read && $("catalogImport").open && !catalogLoad;
}

function closeCatalogPopup({ restoreFocus = false } = {}) {
  const attempt = catalogPopup;
  if (!attempt) return;
  clearInterval(attempt.timer);
  attempt.window.close();
  catalogPopup = null;
  updateCatalogControls();
  if (!restoreFocus || !attempt.focusedLauncher) return;
  const dialog = $("catalogImport");
  const focused = document.activeElement;
  if (!dialog.open || (focused !== document.body && focused !== dialog)) return;
  const target = attempt.importing && catalogSyncState?.recovery ? $("openRecentSync") : attempt.focusedLauncher;
  if (!target.disabled) target.focus();
}

function popupCatalogRejection(json) {
  if (json.length > MAX_CATALOG_IMPORT_BYTES) return "format";
  try { return fullLtxCatalogRejection(JSON.parse(json)); }
  catch { return "format"; }
}

function openCatalogSync(recent) {
  if (catalogLoad || catalogPopup) return;
  const status = $("catalogImportStatus");
  catalogSyncState = readCatalogSyncState() ?? catalogSyncState;
  if (catalogSyncState?.recovery?.pending) {
    status.textContent = syncRecoveryHint(catalogSyncState.recovery);
    updateCatalogControls();
    return;
  }
  if (!["http://127.0.0.1:29998", "http://localhost:29998"].includes(location.origin)) {
    status.textContent = "请在服务电脑的 29998 端口打开 FanHao 再同步。";
    return;
  }
  const recentBase = recent && state.snapshotVersion !== "missing" ? state.fetchedAt : undefined;
  const baseVersion = recent ? state.snapshotVersion : state.fullSyncBaseVersion;
  if (recent && (!recentBase || state.latestAddedAt <= 0)) {
    status.textContent = recentBase ? "本地目录没有有效的收录时间，请使用完整同步。" : "请先完成一次完整同步，再拉取新增。";
    return;
  }
  if (!baseVersion) {
    status.textContent = SYNC_BASE_UNAVAILABLE;
    return;
  }
  const id = crypto.randomUUID();
  const url = new URL(LTX_CATALOG_ORIGIN);
  const params = new URLSearchParams({ fanhaoOrigin: location.origin });
  if (recent) {
    params.set("fanhaoRecent", id);
    params.set("fanhaoSince", String(Math.max(0, state.latestAddedAt - RECENT_SYNC_OVERLAP_MS)));
  } else params.set("fanhaoCatalog", id);
  url.hash = params;
  const launcher = $(recent ? "openRecentSync" : "openCatalogSync");
  const focusedLauncher = document.activeElement === launcher ? launcher : null;
  const popup = window.open(url, "_blank", "popup,width=980,height=720");
  if (!popup) {
    status.textContent = "浏览器拦截了小窗，请允许弹出窗口后重试。";
    return;
  }
  resetCatalogInputRead();
  status.textContent = "已打开官网小窗。若官网要求验证，请在小窗完成。";
  const attempt = { id, window: popup, recentBase, baseVersion, focusedLauncher, loaded: -1, lastActivityAt: Date.now() };
  catalogPopup = attempt;
  updateCatalogControls();
  attempt.timer = setInterval(() => {
    if (catalogPopup !== attempt) return;
    const idle = Date.now() - attempt.lastActivityAt;
    if (!popup.closed && idle < CATALOG_POPUP_IDLE_MS) {
      if (!attempt.connected && !attempt.outdatedReply && idle > 10_000) {
        status.textContent = "尚未收到同步脚本响应。若官网已显示作品，请检查同步脚本是否已安装并启用。";
      }
      return;
    }
    if (attempt.outdatedReply && !attempt.protocolReady) status.textContent = CATALOG_POPUP_UPGRADE_HINT;
    else if (attempt.rejectionHint && attempt.loaded < 0) status.textContent = attempt.rejectionHint;
    else status.textContent = popup.closed ? "官网小窗已关闭，可以重新打开。" : "5 分钟未收到官网新进度，已保留本地快照。";
    closeCatalogPopup({ restoreFocus: true });
  }, 500);
}
$("openCatalogSync").addEventListener("click", () => openCatalogSync(false));
$("openRecentSync").addEventListener("click", async () => {
  catalogSyncState = readCatalogSyncState() ?? catalogSyncState;
  const recovery = catalogSyncState?.recovery;
  const hadBase = Boolean(state.fullSyncBaseVersion);
  const requiredRead = Boolean(recentSyncReadHint());
  if (!recovery && !requiredRead) return openCatalogSync(true);
  const status = $("catalogImportStatus");
  status.textContent = "正在重新读取本地目录…";
  await load();
  if (!requiredRead || !$("catalogImport").open) return;
  setCatalogDialogBase();
  if (recovery) return;
  const unresolved = recentSyncReadHint();
  if (unresolved) status.textContent = unresolved;
  else if (catalogDialogBase === "missing") status.textContent = "本地还没有快照，可以导入目录。";
  else status.textContent = hadBase ? "已读取最新本地目录。" : "已确认本地快照版本，可继续导入。";
});
$("finishCatalogSyncCheck").addEventListener("click", () => {
  catalogSyncState = readCatalogSyncState() ?? catalogSyncState;
  if (catalogLoad || catalogPopup || !catalogSyncState?.recovery?.pending) return;
  if (submittedCatalogDraft?.operationId === catalogSyncState.recovery.operationId) submittedCatalogDraft = null;
  updateCatalogSyncState(null, catalogSyncState.id);
  updateCatalogControls();
  const hint = syncRecoveryHint(catalogSyncState?.recovery) || "已结束本次核对。";
  $("catalogImportStatus").textContent = $("feedback").textContent = hint;
  $("openRecentSync").focus();
});
$("catalogImport").addEventListener("close", (event) => {
  if (event.currentTarget.open) return;
  resetCatalogInputRead();
  closeCatalogPopup();
});
window.addEventListener("pagehide", () => {
  resetCatalogInputRead();
  closeCatalogPopup();
});
window.addEventListener("message", async (event) => {
  const attempt = catalogPopup;
  if (!attempt || !$("catalogImport").open || event.origin !== LTX_CATALOG_ORIGIN || event.source !== attempt.window
    || event.data?.id !== attempt.id || attempt.importing) return;
  const status = $("catalogImportStatus");
  if (event.data.type === "fanhao:ltx:ready") {
    const protocolReady = event.data.catalogProtocol === CATALOG_POPUP_PROTOCOL;
    if (protocolReady ? attempt.protocolReady : attempt.connected || attempt.outdatedReply) return;
    attempt.protocolReady = protocolReady;
    attempt.connected = true;
    attempt.lastActivityAt = Date.now();
    status.textContent = "已连接官网小窗，正在等待官网验证或返回目录。请保持小窗打开。";
    return;
  }
  if (event.data.type === "fanhao:ltx:progress") {
    if (attempt.outdatedReply && !attempt.protocolReady) return;
    const { loaded, total } = event.data;
    if (!Number.isSafeInteger(loaded) || loaded <= attempt.loaded || (total !== null
      && (!Number.isSafeInteger(total) || total < loaded))) return;
    attempt.connected = true;
    attempt.loaded = loaded;
    attempt.lastActivityAt = Date.now();
    const count = total === null ? `${loaded.toLocaleString("zh-CN")} 部（总数待官网返回）`
      : `${loaded.toLocaleString("zh-CN")} / ${total.toLocaleString("zh-CN")} 部`;
    const updatedAt = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    status.textContent = loaded === 0 ? "正在读取官网目录首页…"
      : attempt.recentBase ? `已检查最近收录的 ${loaded.toLocaleString("zh-CN")} 部 · 最近收到数据 ${updatedAt}`
        : `已拉取 ${count} · 最近收到数据 ${updatedAt}`;
    return;
  }
  if (event.data.type === "fanhao:ltx:error") {
    status.textContent = event.data.reading === true ? "读取官网目录时中断，已保留本地快照。可以重新同步。"
      : "未能建立官网会话。请重新打开小窗并按官网提示完成验证。";
    closeCatalogPopup({ restoreFocus: true });
    return;
  }
  const expectedType = attempt.recentBase ? "fanhao:ltx:recent" : "fanhao:ltx:catalog";
  if (event.data.type !== expectedType || typeof event.data.json !== "string") return;
  if (!attempt.recentBase) {
    if (event.data.catalogProtocol !== CATALOG_POPUP_PROTOCOL) {
      attempt.outdatedReply = true;
      if (!attempt.protocolReady) status.textContent = CATALOG_POPUP_UPGRADE_HINT;
      return;
    }
    const rejection = popupCatalogRejection(event.data.json);
    if (rejection) {
      // A rejected capture cannot take over from the collector in the same popup.
      const hint = rejection === "pagination" ? CATALOG_POPUP_INCOMPLETE_HINT : CATALOG_POPUP_INVALID_HINT;
      attempt.connected = true;
      attempt.protocolReady = true;
      if (!attempt.rejectionHint) attempt.lastActivityAt = Date.now();
      attempt.rejectionHint = hint;
      if (attempt.loaded < 0) status.textContent = hint;
      else if (rejection !== "pagination" && !status.textContent.includes(hint)) status.textContent += ` ${hint}`;
      return;
    }
  }
  resetCatalogInputRead();
  attempt.importing = true;
  clearInterval(attempt.timer);
  status.textContent = "已收到目录，正在校验并导入…";
  await load({ catalogJson: event.data.json, recentBase: attempt.recentBase, baseVersion: attempt.baseVersion });
  if (catalogPopup === attempt) closeCatalogPopup({ restoreFocus: true });
});
async function importManualCatalog(text) {
  if (!text || catalogLoad || catalogInputRead?.file || catalogDraft?.needsRecheck) return false;
  catalogDraft ??= { baseVersion: catalogDialogBase };
  const draft = catalogDraft;
  resetCatalogInputRead();
  closeCatalogPopup();
  $("catalogImportStatus").textContent = "正在导入…";
  return load({ catalogJson: text, baseVersion: draft.baseVersion, manualDraft: draft });
}

$("catalogImportClipboard").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const status = $("catalogImportStatus");
  if (!$("catalogImport").open || catalogLoad || !catalogDialogBase) return;
  const read = { baseVersion: catalogDialogBase };
  catalogInputRead = read;
  updateCatalogControls();
  button.disabled = true;
  status.textContent = "正在读取剪贴板…";
  try {
    let text;
    try { text = (await navigator.clipboard.readText()).trim(); }
    catch {
      if (!isCurrentCatalogInputRead(read)) return;
      $("catalogImportManual").open = true;
      $("catalogImportJson").focus();
      status.textContent = "浏览器未允许读取剪贴板，请在文本框中粘贴目录 JSON。";
      return;
    }
    if (!isCurrentCatalogInputRead(read)) return;
    if (new Blob([text]).size > MAX_CATALOG_IMPORT_BYTES) {
      status.textContent = "剪贴板内容超过 32 MiB。";
      return;
    }
    let catalog;
    try { catalog = JSON.parse(text); } catch { /* Report invalid clipboard input below. */ }
    const items = (catalog?.data ?? catalog)?.items;
    if (!Array.isArray(items) || !items.length || !items.some((item) => Array.isArray(item?.links) && item.links.length)) {
      status.textContent = "剪贴板里没有可导入的目录 JSON。请复制完整目录后重试。";
      return;
    }
    setCatalogDraft(text, read.baseVersion);
    if (read.requiresConfirmation) {
      $("catalogImportManual").open = true;
      status.textContent = "已读取剪贴板，核对 JSON 后再点「导入目录」。";
      return;
    }
    const draft = catalogDraft;
    const imported = await importManualCatalog(text);
    if (!imported && catalogDraft === draft && $("catalogImport").open) $("catalogImportManual").open = true;
  } finally {
    if (catalogInputRead === read) resetCatalogInputRead();
  }
});
$("catalogImportChoose").addEventListener("click", () => $("catalogImportFile").click());
$("catalogImportFile").addEventListener("change", async (event) => {
  const input = event.target;
  const [file] = input.files;
  input.value = "";
  if (!file || !$("catalogImport").open || catalogLoad || !catalogDialogBase) return;
  resetCatalogInputRead();
  if (file.size > MAX_CATALOG_IMPORT_BYTES) {
    $("catalogImportStatus").textContent = "目录文件超过 32 MiB。";
    return;
  }
  const read = { file, baseVersion: catalogDialogBase };
  catalogInputRead = read;
  updateCatalogControls();
  $("catalogImportStatus").textContent = `正在读取 ${file.name}…`;
  try {
    const text = await file.text();
    if (!isCurrentCatalogInputRead(read)) return;
    setCatalogDraft(text, read.baseVersion);
    $("catalogImportStatus").textContent = `已选 ${file.name}，点「导入目录」继续。`;
  } catch {
    if (isCurrentCatalogInputRead(read)) $("catalogImportStatus").textContent = "读取 JSON 文件失败。";
  } finally {
    if (catalogInputRead === read) resetCatalogInputRead();
  }
});
$("catalogImportJson").addEventListener("input", () => {
  if (catalogInputRead) $("catalogImportStatus").textContent = "";
  if ($("catalogImportJson").value.trim()) catalogDraft = catalogDraft ? { ...catalogDraft } : { baseVersion: catalogDialogBase };
  else catalogDraft = null;
  resetCatalogInputRead();
});
$("catalogImportForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await importManualCatalog($("catalogImportJson").value.trim());
});
$("batchLinks").addEventListener("click", openBatchLinks);
$("batchMode").addEventListener("change", (event) => {
  batchModePreference = event.currentTarget.value;
  $("batchStatus").textContent = "";
  if (batchReady && hasBatchResolutionPending(batchModePreference, $("subtitleFilter").value)) {
    renderResults(false, true, { prioritizeProbes: true });
  } else renderBatch();
});
$("submitBatch").addEventListener("click", submitBatch);
$("stopBatch").addEventListener("click", () => stopBatch());
$("batchDialog").addEventListener("close", () => {
  stopBatch();
  if (resolutionQueue.size) renderResults(false, true, { prioritizeProbes: true });
});
window.addEventListener("blur", pauseBatchAfterFocusLoss);
window.addEventListener("pagehide", pauseBatchAfterFocusLoss);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") pauseBatchAfterFocusLoss();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("actor-panel").classList.contains("open")) toggleActors(false);
  if (event.key !== "/" || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey
    || event.target.closest("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  $("search").focus();
});
const smallScreen = matchMedia("(max-width: 760px)");
function sizeMobileHeader() {
  const style = document.documentElement.style;
  if (smallScreen.matches) style.setProperty("--header-h", `${Math.ceil(document.querySelector(".header").getBoundingClientRect().height)}px`);
  else style.removeProperty("--header-h");
}
new ResizeObserver(sizeMobileHeader).observe(document.querySelector(".header"));
smallScreen.addEventListener("change", () => { toggleActors(false); sizeMobileHeader(); });
const pagination = new IntersectionObserver((entries) => {
  if (entries.some(({ isIntersecting }) => isIntersecting) && state.shown < state.results.length) appendResults();
}, { rootMargin: "500px" });
renderSort();
if (checksLocalCatalog()) loadLocalCatalog();
if (includesLocalFilter("ltx-local")) renderResults();
// Let styles and controls load before the large index competes for the same server.
const startWithRecent = !clmSource && sourceParams.get("sort") === "recent"
  && !["q", "actor", "status", "local", "subtitle", "jasna", "order"].some(key => sourceParams.has(key));
void load({ initialUrl: `${catalogEndpoint}?${startWithRecent ? "preview=recent&" : ""}view=index` });
