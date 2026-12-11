import { openMobileActionSheet } from "../../js/mobile-action-sheet.js?v=assets-c54e60da5230";
import { createNovelViews } from "./novel-views.js?v=assets-c54e60da5230";

export function createAndroidModule({ host }) {
  const novelViews = createNovelViews({
    els: host.els,
    getActiveUrl: host.getActiveUrl,
    showView: host.navigation.showView,
    goBack: host.navigation.goBack,
    setActiveBottom: host.ui.setActiveBottom,
    renderCurrentView: host.ui.renderCurrentView,
    renderCurrentViewPreservingScroll: host.ui.renderCurrentViewPreservingScroll,
    setStatus: host.ui.setStatus
  });
  let stopChrome = () => {};
  const deactivateChrome = () => {
    stopChrome();
    stopChrome = () => {};
  };
  window.addEventListener("fanhaoNovelSourceChanged", host.ui.refreshChrome);
  return {
    bottomKey: "novels",
    rootViews: ["novels"],
    routes: [
      { view: "novels", render: (_params, guard) => novelViews.renderNovelList(guard) },
      { view: "novelSearch", render: (params, guard) => novelViews.renderNovelSearch(params, guard) },
      { view: "novelDetail", render: (params, guard) => novelViews.renderNovelDetail(params.id, guard, params) },
      { view: "novelReader", render: (params, guard) => novelViews.renderNovelReader(params.id, params.chapterIndex, guard, params) }
    ],
    renderChrome(context) {
      deactivateChrome();
      const nav = renderNovelChrome(context, host, novelViews);
      if (!nav) return false;
      stopChrome = watchNovelCategoryWidth(nav, context.container);
      return true;
    },
    deactivate: deactivateChrome,
    handleBack(view, params) {
      if (novelViews.closeBookTextSearch?.({ restoreFocus: true })) return true;
      if (view !== "novelReader") return false;
      if (novelViews.closeReaderSearch?.({ restoreFocus: true })) return true;
      if (novelViews.closeReaderPanel()) return true;
      if (host.navigation.hasBackStack()) return false;
      host.navigation.showView("novels", {}, { skipHistory: true, replaceHistory: true });
      return true;
    },
    api: { novelViews }
  };
}

function renderNovelChrome({ container, view }, host, novelViews) {
  if (view !== "novels") return false;
  const state = novelViews.getNovelNavigationState?.() || {};
  container.dataset.module = "novels";
  const nav = document.createElement("nav");
  nav.className = "module-chrome-tabs novel-chrome-tabs";
  nav.setAttribute("aria-label", "小说分类");
  const categories = [{ name: "all", label: "全部" }, ...(state.categories || [])];
  if (state.category && state.category !== "all" && !categories.some((item) => item.name === state.category)) {
    categories.push({ name: state.category, label: state.category });
  }
  for (const item of categories) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.label;
    button.classList.toggle("active", item.name === (state.category || "all"));
    button.setAttribute("aria-pressed", String(item.name === (state.category || "all")));
    button.addEventListener("click", () => {
      if (!novelViews.setNovelCategory?.(item.name)) return;
      host.ui.renderCurrentView();
      host.ui.scrollToTop();
    });
    nav.append(button);
  }
  const sort = document.createElement("button");
  sort.type = "button";
  sort.className = "novel-chrome-action novel-chrome-sort";
  const activeSort = (novelViews.getNovelSortOptions?.() || []).find((option) => option.value === state.sort);
  sort.setAttribute("aria-label", `小说排序，当前${activeSort?.label || "最近更新"}`);
  sort.textContent = "排序";
  sort.addEventListener("click", () => openNovelSortDialog(host, novelViews));
  const search = document.createElement("button");
  search.type = "button";
  search.className = "module-chrome-search novel-chrome-action";
  search.setAttribute("aria-label", "搜索小说");
  search.textContent = "搜索";
  search.addEventListener("click", () => {
    host.navigation.showView("novelSearch", { query: "" }, { push: true });
    host.ui.scrollToTop();
  });
  container.append(nav, sort, search);
  return nav;
}

function watchNovelCategoryWidth(nav, container) {
  let active = true;
  let frame = 0;
  let lastWidth = null;
  const isCurrent = () => active && nav.isConnected && nav.parentNode === container;
  const reveal = () => {
    frame = 0;
    if (!isCurrent()) return;
    const width = nav.clientWidth;
    if (width <= 0) { lastWidth = 0; return; }
    if (width === lastWidth) return;
    lastWidth = width;
    const selected = nav.querySelector('[aria-pressed="true"]');
    if (!selected) return;
    const bounds = nav.getBoundingClientRect();
    const current = selected.getBoundingClientRect();
    const left = bounds.left + nav.clientLeft;
    const right = left + nav.clientWidth;
    const delta = current.left < left ? current.left - left
      : current.right > right ? current.right - right : 0;
    if (delta) nav.scrollLeft += delta;
  };
  const scheduleReveal = () => {
    if (!isCurrent()) return;
    const width = nav.clientWidth;
    if (width <= 0) { lastWidth = 0; return; }
    if (width === lastWidth || frame) return;
    frame = window.requestAnimationFrame(reveal);
  };
  const observer = typeof window.ResizeObserver === "function" ? new window.ResizeObserver(scheduleReveal) : null;
  if (observer) observer.observe(nav);
  else window.addEventListener("resize", scheduleReveal, { passive: true });
  scheduleReveal();
  return () => {
    active = false;
    observer?.disconnect();
    if (!observer) window.removeEventListener("resize", scheduleReveal);
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
  };
}

function openNovelSortDialog(host, novelViews) {
  const state = novelViews.getNovelNavigationState?.() || {};
  openMobileActionSheet({
    title: "小说排序",
    value: state.sort || "updated",
    options: (novelViews.getNovelSortOptions?.() || []).map((option) => ({
      ...option,
      select: () => {
        if (!novelViews.setNovelSort?.(option.value)) return;
        host.ui.renderCurrentView();
        host.ui.scrollToTop();
      }
    }))
  });
}
