import { cacheAgeText } from "../../../../js/cache.js?v=assets-afc67189f320";
import { formatNumber } from "../../../../js/format.js";
import { browseSettings } from "../../../../js/work-browse.js?v=assets-afc67189f320";

export const CATEGORY_OPTIONS = Object.freeze([
  { value: "censored", label: "番号" },
  { value: "western", label: "欧美" }
]);

export function normalizeCategory(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return CATEGORY_OPTIONS.some((option) => option.value === normalized) ? normalized : "censored";
}

export function categoryWorksPath(category, options = {}) {
  const params = new URLSearchParams({
    category: normalizeCategory(category),
    filter: String(options.filter || "all"),
    sort: String(options.sort || "updated"),
    limit: String(options.limit || 48),
    offset: String(options.offset || 0)
  });
  return `/api/works?${params}`;
}

export function createCategoryViews(context) {
  const {
    els,
    getActiveUrl,
    getWorksLimit,
    getCurrentParams,
    pageDataService,
    renderMessage,
    renderBrowseGrid,
    setActiveBottom,
    workListState
  } = context;

  async function renderCategories(requestedCategory = "censored", isActive = () => true) {
    const category = normalizeCategory(requestedCategory);
    const label = categoryLabel(category);
    setActiveBottom("works");
    els.viewKicker.textContent = "片库";
    els.viewTitle.textContent = label;
    els.viewMeta.textContent = "正在加载";
    els.viewContent.innerHTML = `<div class="loading-row">正在加载${label}作品</div>`;
    const { sort, filter } = browseSettings("categories", getCurrentParams(), workListState.getServerSortMode());
    const requestPath = (limit, offset) => categoryWorksPath(category, { sort, filter, limit, offset });
    const path = requestPath(getWorksLimit(), 0);
    const activeUrl = getActiveUrl();
    let renderedCache = false;

    const applyHeader = (data, cacheEntry = null) => {
      const works = data.works || [];
      const total = Number(data.total || works.length);
      const suffix = cacheEntry ? ` · 缓存 ${cacheAgeText(cacheEntry.updatedAt)}` : "";
      els.viewTitle.textContent = label;
      els.viewMeta.textContent = `${formatNumber(works.length)} / ${formatNumber(total)} 个作品${suffix}`;
    };

    const renderData = (data, cacheEntry = null) => {
      applyHeader(data, cacheEntry);
      els.viewContent.replaceChildren();
      const empty = filter === "all" ? `还没有${label}作品。` : "没有符合筛选的作品，试试移除上方条件。";
      renderBrowseGrid({ data, empty, container: els.viewContent, requestPath, isActive, activeUrl });
    };

    try {
      const result = await pageDataService.load(activeUrl, path, {
        signal: isActive.signal,
        isActive,
        onCached(data, cacheEntry) {
          renderedCache = true;
          renderData(data, cacheEntry);
        }
      });
      if (!result || !isActive()) return;
      if (result.unchanged) applyHeader(result.data);
      else renderData(result.data);
    } catch (error) {
      if (!isActive()) return;
      if (renderedCache) renderMessage("电脑端暂时连不上，当前显示的是本地缓存分类。", "quiet", false);
      else renderMessage(error.message, "error");
    }
  }

  return { renderCategories };
}

function categoryLabel(value) {
  return CATEGORY_OPTIONS.find((option) => option.value === value)?.label || CATEGORY_OPTIONS[0].label;
}
