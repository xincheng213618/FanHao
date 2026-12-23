import { normalizeFanhaoSearchSort, normalizeRoute, routeFromUrl, routeUrl } from "../../js/router.js?v=20261209-work-browse";
import { captureWebAccount } from "../../platform/accounts/session-context.js";

const prefix = "fanhao.lastWorkBrowse:";

export function isWorkBrowseRoute(route) {
  return !route.workId && !route.videoId && (route.view === "search" || route.view === "codes"
    || (route.view === "people" && (route.peopleScope || "main") === "main"));
}

export function createWorkBrowsePreferences({ isAndroidClient, state }) {
  const revision = isAndroidClient ? null : captureWebAccount().revision;

  // Only an API response can establish the current owner. A page being hidden
  // after a session switch must never write the previous view under a new owner.
  function storageKey() {
    if (isAndroidClient) return null;
    const account = captureWebAccount();
    return account.owner && account.revision === revision ? prefix + account.owner : null;
  }

  function canRestore() {
    if (isAndroidClient || !/^\/fanhao\/?$/.test(location.pathname) || location.search || location.hash) return false;
    return hasSaved();
  }

  function hasSaved() {
    // Legacy entries had no owner and cannot be attributed to the current user.
    try { return Object.keys(localStorage).some(key => key.startsWith(prefix)); }
    catch { return false; }
  }

  function read() {
    try {
      const key = storageKey();
      if (!key) return null;
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      if (typeof saved?.url !== "string") return null;
      const url = new URL(saved.url, location.origin);
      if (url.origin !== location.origin || !["/fanhao", "/fanhao/codes"].includes(url.pathname)) return null;
      const route = normalizeRoute(routeFromUrl(url));
      if (!isWorkBrowseRoute(route)) return null;
      const position = saved.position;
      const workListPosition = position?.view === route.view && Number.isSafeInteger(position.cardCount) && position.cardCount >= 0
        && Number.isFinite(position.scrollTop) && position.scrollTop >= 0 && typeof position.filterMode === "string"
        ? { ...position, sortMode: normalizeFanhaoSearchSort(position.sortMode, true) } : undefined;
      return { url: url.pathname + url.search, route, sort: normalizeFanhaoSearchSort(saved.sort, true),
        filterMode: typeof saved.filterMode === "string" ? saved.filterMode : "all", workListPosition };
    } catch { return null; }
  }

  function remember(route, position) {
    if (!isWorkBrowseRoute(route)) return;
    try {
      const key = storageKey();
      if (!key) return;
      const url = routeUrl(route, { initialParams: new URLSearchParams(), hash: "" });
      const previous = read();
      const sameList = previous?.url === url && previous.sort === state.sortMode && previous.filterMode === state.filterMode;
      const savedPosition = position ?? (sameList ? previous.workListPosition : undefined);
      localStorage.setItem(key, JSON.stringify({
        url, sort: state.sortMode, filterMode: state.filterMode, position: savedPosition
      }));
    } catch { /* Browsing works when browser storage is unavailable. */ }
  }

  return { canRestore, hasSaved, read, remember };
}
