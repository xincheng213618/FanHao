import { fetchJson } from "../../../../js/api.js?v=assets-bb5b49de7182";
import { cacheAgeText, captureCachedJsonFence, isCachedJsonFenceCurrent, readCachedJson, writeCachedJson } from "../../../../js/cache.js?v=assets-bb5b49de7182";
import { formatDate, formatNumber } from "../../../../js/format.js";
import { nextFilterMode } from "../../../../js/work-filtering.js?v=assets-bb5b49de7182";
import { absoluteUrl, imageUrlForWork, precacheImage } from "../../../../js/image.js?v=assets-bb5b49de7182";
import { accountPayloadOwner, captureAccountOwner, isAccountOwnerCurrent } from "../../../../js/account-owner.js";

const STORAGE_KEY = "fanhao.android.rankingKey";
const DEFAULT_KEY = "y2025";
const PAGE_SIZE = 48;
const IMAGE_CACHE_LIMIT = 48;
const RANKING_WARM_LIMIT = 4;
let requestedLimit = PAGE_SIZE;

export function createRankingViews(deps) {
  const { els, getActiveUrl, refreshChrome = () => {}, renderCurrentView, renderCurrentViewPreservingScroll, renderMessage, renderWorks, setActiveBottom, workListState } = deps;
  let lists = [];
  let selectedKey = readStoredKey();
  let filterMode = "all";
  let sortMode = "ranking";
  let renderSequence = 0;
  let activeSignal;
  let activeGuard;
  let mountedRanking = null;
  const rankingDataByKey = new Map();
  const responseCacheFences = new WeakMap();

  const renderData = (summary, data, dataCache = null, options = {}) => {
    const activeUrl = getActiveUrl();
    const account = accountPayloadOwner(data) || captureAccountOwner(activeUrl);
    const summaryAccount = accountPayloadOwner(summary);
    if (!isAccountOwnerCurrent(account) || (summaryAccount && !isAccountOwnerCurrent(summaryAccount))) return false;
    const hadLists = Boolean(lists.length);
    lists = summary?.lists || [];
    const dataKey = chooseKey(lists, rankingDataKey(data, selectedKey));
    const activeKey = options.displayKey === undefined ? dataKey : normalizeKey(options.displayKey);
    const fence = options.cacheFence || responseCacheFences.get(data) || captureCachedJsonFence(activeUrl, account);
    if (dataKey) rememberRankingData(dataKey, data, fence);
    if (options.persistSelection !== false) {
      selectedKey = dataKey;
      localStorage.setItem(STORAGE_KEY, selectedKey);
    } else {
      selectedKey = activeKey;
    }
    const next = { activeUrl, account, fence, data, dataCache, sequence: renderSequence, notice: "" };
    const previous = mountedRanking;
    if (!dataCache && previous?.dataCache && !previous.notice && ownsRanking(previous)
      && hadLists === Boolean(lists.length) && isCachedJsonFenceCurrent(previous.fence) && isCachedJsonFenceCurrent(fence)
      && JSON.stringify(previous.data) === JSON.stringify(data)) {
      // Mounted controls retain this presentation as their owner.
      Object.assign(previous, next);
      paintRankingHeader(previous);
      refreshChrome();
    } else {
      paintRanking(next);
    }
    return true;
  };

  function ownsRanking(presentation) {
    return presentation === mountedRanking && presentation.sequence === renderSequence
      && activeGuard?.() && !activeSignal?.aborted && presentation.activeUrl === getActiveUrl()
      && isAccountOwnerCurrent(presentation.account);
  }

  function paintRankingHeader(presentation) {
    const { data, dataCache } = presentation;
    const count = data?.works?.length || 0;
    const suffix = dataCache ? ` · 缓存 ${cacheAgeText(dataCache.updatedAt)}` : "";
    els.viewTitle.textContent = data?.label || "JavDB TOP250";
    els.viewMeta.textContent = metaText(data, count, suffix);
    if (els.rankingsCount) els.rankingsCount.textContent = compactCount(data?.rankingTotal || data?.total || count);
    els.viewContent.removeAttribute("aria-busy");
  }

  function paintRanking(presentation) {
    mountedRanking = presentation;
    const { data } = presentation;
    const works = data?.works || [];
    const resultTotal = Number(data?.total || data?.rankingTotal || works.length);
    paintRankingHeader(presentation);
    els.viewContent.innerHTML = "";
    renderWorks(works, lists.length ? "这个榜单没有匹配项目。" : "还没有缓存排行榜。", {
      compactMeta: true,
      coverGrid: true,
      showRatingMeta: true,
      allowRankingSort: true,
      filterMode,
      sortMode,
      onFilterChange: value => setFilterMode(value, presentation),
      onSortChange: setSortMode,
      total: resultTotal,
      hasServerMore: works.length < resultTotal,
      onLoadMore: () => {
        if (!ownsRanking(presentation)) return;
        requestedLimit = Math.min(resultTotal, requestedLimit + PAGE_SIZE);
        return renderCurrentViewPreservingScroll();
      }
    });
    if (presentation.notice) renderMessage(presentation.notice, "quiet", false);
    refreshChrome();
  }

  function showRankingNotice(message) {
    if (mountedRanking?.sequence === renderSequence) mountedRanking.notice = message;
    renderMessage(message, "quiet", false);
  }

  async function renderRankings(isActive = () => true) {
    const sequence = ++renderSequence;
    activeSignal = isActive.signal;
    activeGuard = isActive;
    mountedRanking = null;
    setActiveBottom("rankings");
    els.viewKicker.textContent = "排行榜";
    els.viewTitle.textContent = "JavDB TOP250";
    els.viewMeta.textContent = "正在读取榜单";
    els.viewContent.innerHTML = `<div class="loading-row">正在加载排行榜</div>`;
    const activeUrl = getActiveUrl();
    const cacheFence = captureCachedJsonFence(activeUrl);
    const isCurrent = () => isActive() && sequence === renderSequence && getActiveUrl() === activeUrl;
    let renderedCache = false;

    const anticipatedKey = normalizeKey(selectedKey || DEFAULT_KEY);
    const [cachedSummary, anticipatedCache] = await Promise.all([
      readCachedJson(activeUrl, "/api/rankings").catch(() => null),
      readCachedJson(activeUrl, topPath(anticipatedKey)).catch(() => null)
    ]);
    const requestedKey = chooseKey(cachedSummary?.payload?.lists || [], selectedKey);
    const cachedData = requestedKey === anticipatedKey
      ? anticipatedCache
      : await readCachedJson(activeUrl, topPath(requestedKey)).catch(() => null);
    if (!isCurrent()) return;
    if (cachedData?.payload) {
      renderedCache = renderData(cachedSummary?.payload || { lists: [] }, cachedData.payload, cachedData, { cacheFence });
    }
    try {
      const fresh = await fetchBundle(activeUrl, requestedKey, isActive.signal);
      if (!isCurrent() || !renderData(fresh.summary, fresh.data)) return;
      precacheImages(fresh.data?.works || [], activeUrl, isActive.signal).catch(() => {});
      warmRankingYears(activeUrl, fresh.summary?.lists || [], selectedKey, isActive.signal).catch(() => {});
    } catch (error) {
      if (!isCurrent()) return;
      if (renderedCache) {
        showRankingNotice("电脑端暂时连不上，当前显示的是本地缓存排行榜。");
      } else {
        const fallback = await readFallback(activeUrl, cachedSummary, requestedKey);
        if (!isCurrent()) return;
        if (fallback?.data?.payload && renderData(fallback.summary?.payload || { lists: [] }, fallback.data.payload, fallback.data, {
          displayKey: rankingDataKey(fallback.data.payload, ""),
          persistSelection: false,
          cacheFence
        })) {
          showRankingNotice("当前榜单还没有缓存，已显示其它本地缓存排行榜。");
        } else {
          renderMessage(error.message || "排行榜读取失败", "error");
        }
      }
    }
  }

  async function refreshRankingCache() {
    const activeUrl = getActiveUrl();
    const fresh = await fetchBundle(activeUrl, selectedKey);
    lists = fresh.summary?.lists || [];
    selectedKey = chooseKey(lists, rankingDataKey(fresh.data, selectedKey));
    localStorage.setItem(STORAGE_KEY, selectedKey);
    const cachedLists = await cacheLists(activeUrl, lists, selectedKey);
    const cachedImages = await precacheImages(fresh.data?.works || [], activeUrl);
    if (els.rankingsCount) els.rankingsCount.textContent = compactCount(fresh.data?.rankingTotal || fresh.data?.total || fresh.data?.works?.length || 0);
    return { ...fresh, cachedImages, cachedLists };
  }

  function selectYear(value) {
    const key = normalizeKey(value);
    if (!hasKey(lists, key) || key === selectedKey) return false;
    const previousKey = selectedKey;
    selectedKey = key;
    requestedLimit = PAGE_SIZE;
    localStorage.setItem(STORAGE_KEY, selectedKey);
    refreshChrome();
    void loadRankingYear(key, previousKey);
    return true;
  }

  async function loadRankingYear(key, previousKey) {
    const previousPresentation = mountedRanking;
    const sequence = ++renderSequence;
    const signal = activeSignal;
    const activeUrl = getActiveUrl();
    const cacheFence = captureCachedJsonFence(activeUrl);
    const isCurrent = () => !signal?.aborted && sequence === renderSequence && getActiveUrl() === activeUrl && activeGuard?.();
    const summary = { lists };
    let rendered = false;
    els.viewContent.setAttribute("aria-busy", "true");
    els.viewMeta.textContent = `正在切换至 ${rankingLabelForKey(lists, key)} 榜单`;

    const remembered = rememberedRankingData(key);
    if (remembered) {
      rendered = renderData(summary, remembered.data, null, { cacheFence: remembered.fence });
    } else {
      const cached = await readCachedJson(activeUrl, topPath(key)).catch(() => null);
      if (!isCurrent()) return;
      if (cached?.payload) {
        rendered = renderData(summary, cached.payload, cached, { cacheFence });
      }
    }

    try {
      const data = await fetchTop(activeUrl, key, signal);
      if (!isCurrent() || !renderData(summary, data)) return;
      precacheImages(data?.works || [], activeUrl, signal).catch(() => {});
      warmRankingYears(activeUrl, lists, key, signal).catch(() => {});
    } catch (error) {
      if (!isCurrent()) return;
      if (rendered) {
        showRankingNotice("网络刷新稍慢，当前先显示已缓存的年代榜单。");
      } else {
        selectedKey = previousKey;
        localStorage.setItem(STORAGE_KEY, selectedKey);
        if (previousPresentation && previousPresentation === mountedRanking) previousPresentation.sequence = sequence;
        refreshChrome();
        els.viewContent.removeAttribute("aria-busy");
        renderMessage(error.message || "年代榜单切换失败", "error", false);
      }
    }
  }

  async function warmRankingYears(activeUrl, items, activeKey, signal) {
    let warmed = 0;
    for (const item of items || []) {
      if (warmed >= RANKING_WARM_LIMIT) break;
      const key = itemKey(item);
      if (!key || key === activeKey || rememberedRankingData(key) || signal?.aborted) continue;
      try {
        const data = await fetchTop(activeUrl, key, signal, PAGE_SIZE);
        if (signal?.aborted) return;
        rememberRankingData(key, data);
        warmed += 1;
      } catch {}
    }
  }

  async function fetchBundle(activeUrl, preferredKey = selectedKey, signal = undefined) {
    const anticipatedKey = normalizeKey(preferredKey || DEFAULT_KEY);
    const summaryFence = captureCachedJsonFence(activeUrl);
    const summaryRequest = fetchJson(activeUrl, "/api/rankings", { timeoutMs: 12000, signal })
      .then((summary) => {
        writeCachedJson(activeUrl, "/api/rankings", summary, { fence: summaryFence }).catch(() => {});
        return summary;
      });
    const [summary, anticipatedData] = await Promise.all([
      summaryRequest,
      fetchTop(activeUrl, anticipatedKey, signal)
    ]);
    const key = chooseKey(summary.lists || [], preferredKey);
    const data = key === anticipatedKey ? anticipatedData : await fetchTop(activeUrl, key, signal);
    return { summary, data };
  }

  async function fetchTop(activeUrl, key, signal = undefined, limit = requestedLimit) {
    const path = topPath(key, limit);
    const fence = captureCachedJsonFence(activeUrl);
    const data = await fetchJson(activeUrl, path, { timeoutMs: 16000, signal });
    responseCacheFences.set(data, fence);
    await writeCachedJson(activeUrl, path, data, { fence }).catch(() => {});
    return data;
  }

  function rememberRankingData(key, data, fence = responseCacheFences.get(data) || captureCachedJsonFence(getActiveUrl())) {
    rankingDataByKey.set(key, { data, fence });
  }

  function rememberedRankingData(key) {
    const entry = rankingDataByKey.get(key);
    if (!entry) return null;
    if (entry.fence.baseUrl !== String(getActiveUrl() || "").replace(/\/+$/u, "") || !isCachedJsonFenceCurrent(entry.fence)) {
      rankingDataByKey.delete(key);
      return null;
    }
    return entry;
  }

  async function cacheLists(activeUrl, items, alreadyCachedKey) {
    const seen = new Set();
    let cached = 0;
    const add = (key) => {
      const normalized = normalizeKey(key);
      if (seen.has(normalized)) return false;
      seen.add(normalized);
      return true;
    };
    if (add(alreadyCachedKey)) cached += 1;
    for (const item of items || []) {
      const key = itemKey(item);
      if (!add(key)) continue;
      try {
        await fetchTop(activeUrl, key);
        cached += 1;
      } catch {}
    }
    return cached;
  }

  async function readFallback(activeUrl, summaryEntry = null, excludedKey = "") {
    const summary = summaryEntry || await readCachedJson(activeUrl, "/api/rankings").catch(() => null);
    for (const key of candidateKeys(summary?.payload?.lists || [])) {
      if (key === normalizeKey(excludedKey)) continue;
      const data = await readCachedJson(activeUrl, topPath(key)).catch(() => null);
      if (data?.payload) return { summary, data };
    }
    return null;
  }

  function setFilterMode(value, presentation) {
    if (!ownsRanking(presentation)) return;
    const next = nextFilterMode(filterMode, value);
    if (next === filterMode) return;
    filterMode = next;
    if (!isCachedJsonFenceCurrent(presentation.fence)) {
      renderCurrentView();
      return;
    }
    paintRanking({ ...presentation });
  }

  function setSortMode(value) {
    if (!workListState.getSortOptions({ allowRankingSort: true }).some((option) => option.value === value) || sortMode === value) return false;
    sortMode = value;
    renderCurrentView();
    return true;
  }

  function leaveRankingSort() {
    mountedRanking = null;
    requestedLimit = PAGE_SIZE;
    if (workListState.getSortMode() === "ranking") workListState.setSortMode("updated", { rerender: false });
  }

  return {
    getYearMenu: () => ({
      value: selectedKey,
      options: lists.map((item) => {
        const shortLabel = compactRankingLabel(item);
        return {
          value: itemKey(item),
          label: `${shortLabel} · ${formatNumber(item.localTotal || 0)}/${formatNumber(item.total || 0)}`,
          shortLabel
        };
      }),
      select: selectYear
    }),
    getSortMode: () => sortMode,
    leaveRankingSort,
    refreshRankingCache,
    renderRankings,
    selectYear,
    setSortMode
  };
}

function chooseKey(lists = [], preferredKey = "") {
  if (preferredKey !== undefined && preferredKey !== null && hasKey(lists, preferredKey)) return normalizeKey(preferredKey);
  if (hasKey(lists, DEFAULT_KEY)) return DEFAULT_KEY;
  return lists.length ? itemKey(lists[0]) : normalizeKey(preferredKey);
}

function candidateKeys(lists = []) {
  const keys = [];
  const seen = new Set();
  for (const key of [DEFAULT_KEY, ...(lists || []).map(itemKey)]) {
    const normalized = normalizeKey(key);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      keys.push(normalized);
    }
  }
  return keys;
}

function hasKey(lists, key) {
  const normalized = normalizeKey(key);
  return (lists || []).some((item) => itemKey(item) === normalized);
}

function itemKey(item = {}) { return normalizeKey(item.key); }
function rankingDataKey(data, fallback = "") { return data && Object.hasOwn(data, "key") ? normalizeKey(data.key) : normalizeKey(fallback); }
function normalizeKey(key) { return key === undefined || key === null ? "" : String(key); }
function readStoredKey() { const stored = localStorage.getItem(STORAGE_KEY); return stored === null ? DEFAULT_KEY : stored; }
function topPath(key = "", limit = requestedLimit) { return `/api/rankings/top?${new URLSearchParams({ key, limit: String(limit), offset: "0" })}`; }
function compactCount(value) { const number = Number(value || 0); return number > 0 ? formatNumber(number) : "TOP"; }

function compactRankingLabel(item = {}) {
  return String(item.label || item.key || "榜单").replace(/^TOP250\s*/i, "") || "全部";
}

function rankingLabelForKey(lists, key) {
  return compactRankingLabel((lists || []).find((item) => itemKey(item) === normalizeKey(key)) || { key });
}

function metaText(data = {}, visibleCount = 0, suffix = "") {
  const total = data.rankingTotal || data.total || visibleCount;
  const updated = data.updatedAt ? ` · 更新 ${formatDate(data.updatedAt) || data.updatedAt}` : "";
  return `${formatNumber(data.localTotal || 0)} 本地 / ${formatNumber(total)} 榜单 · 缺 ${formatNumber(data.missingTotal || 0)}${updated}${suffix}`;
}

async function precacheImages(works, activeUrl, signal = undefined) {
  const urls = [];
  const seen = new Set();
  for (const work of works || []) {
    const imagePath = imageUrlForWork(work);
    const url = imagePath ? absoluteUrl(activeUrl, imagePath) : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
    if (urls.length >= IMAGE_CACHE_LIMIT) break;
  }
  let index = 0;
  let cached = 0;
  const workers = Array.from({ length: Math.min(4, urls.length) }, async () => {
    while (index < urls.length && !signal?.aborted) {
      const url = urls[index++];
      if (await precacheImage(url, { cacheBaseUrl: activeUrl, signal, timeoutMs: 5000 })) cached += 1;
    }
  });
  await Promise.all(workers);
  return cached;
}
