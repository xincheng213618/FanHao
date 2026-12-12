import { captureAccountOwner, isAccountOwnerCurrent } from "../../js/account-owner.js";

const MAX_CATALOGUE_REBASE_ATTEMPTS = 3;

export function createMusicListPagination(deps) {
  const { state, getActiveUrl, isActive, musicListQuery, fetchJson, collapseDuplicateTracks, render, setLoadingState, appendPage,
    replaceQueue = tracks => { state.queue = tracks; } } = deps;
  let pendingController = null;

  function cancelPending() {
    const controller = pendingController;
    pendingController = null;
    controller?.abort();
    state.loadingMore = false;
    state.loadingMoreFailed = false;
  }

  async function loadMoreTracks() {
    if (!isActive() || state.loading || state.loadingMore || !state.hasMore || !state.data
      || !["library", "artists", "albums", "smart"].includes(state.mode)) return;
    if (state.mode === "smart" && state.collectionQuery && !state.smartId) return;
    const controller = new AbortController();
    const activeUrl = getActiveUrl();
    const accountScope = captureAccountOwner(activeUrl);
    const mode = state.mode;
    const query = state.query;
    const smartId = mode === "smart" ? state.smartId : "";
    const collectionQuery = state.collectionQuery;
    const searchScope = state.searchScope;
    const listQuery = musicListQuery();
    const sourceData = state.data;
    const resource = mode === "artists" || mode === "albums" ? mode : "tracks";
    const previous = sourceData[resource] || [];
    const offset = sourceData.rawLoaded ?? previous.length;
    const ownsRequest = () => pendingController === controller
      && !controller.signal.aborted
      && isActive()
      && getActiveUrl() === activeUrl
      && isAccountOwnerCurrent(accountScope)
      && state.mode === mode
      && state.query === query
      && (mode !== "smart" || (state.smartId === smartId && state.collectionQuery === collectionQuery))
      && state.searchScope === searchScope
      && musicListQuery() === listQuery;
    const isCurrent = () => ownsRequest() && state.data === sourceData;
    const params = new URLSearchParams(listQuery);
    const requestedQuery = (params.get("q") || "").trim();
    const readPage = async pageOffset => {
      params.set("offset", String(pageOffset));
      const page = await fetchJson(activeUrl, `/api/music/${resource}?${params}`, { timeoutMs: 18000, signal: controller.signal });
      // Check the requested mix on the continuation and every replayed page.
      // Older responses can omit the top-level ID and original query.
      if (smartId && (page?.smartPlaylist?.id !== smartId || (page.smartId !== undefined && page.smartId !== smartId)
          || (page.query !== undefined && page.query !== requestedQuery) || (page.offset != null && page.offset !== pageOffset))) {
        throw new Error("智能歌单分页信息不一致，请重试");
      }
      return page;
    };
    let applied = false;
    let rebased = false;
    let incomingData = null;
    pendingController = controller;
    state.loadingMoreFailed = false;
    state.loadingMore = true;
    if (!setLoadingState?.(true)) render();
    try {
      let data = await readPage(offset);
      // Abort is best-effort: a completed response can still settle after navigation.
      if (!isCurrent()) return;
      const continuation = pageRows(data, resource);
      if (catalogueChanged(sourceData, data)) {
        const pageSize = Number(params.get("limit")) || continuation.length || 1;
        data = await readCataloguePrefix(readPage, resource, offset + pageSize, isCurrent);
        if (!data || !isCurrent()) return;
        rebased = true;
      }
      incomingData = data;
      const incoming = data[resource];
      const baseOffset = rebased ? 0 : offset;
      const baseRows = rebased ? [] : previous;
      // Overlap after a catalog refresh still consumes rows in the server's range.
      const rawLoaded = baseOffset + incoming.length;
      const hasMore = rawLoaded > baseOffset && data.hasMore;
      if (resource !== "tracks") {
        state.data = { ...data, [resource]: mergeById(baseRows, incoming), rawLoaded, hasMore };
      } else {
        const rawTracks = rebased ? incoming : [...(sourceData.rawTracks || previous), ...incoming];
        const tracks = mode === "library" && query
          ? collapseDuplicateTracks(rawTracks, rebased ? null : sourceData, incoming)
          : mergeById(baseRows, incoming);
        state.data = { ...data, tracks, rawTracks, rawLoaded, hasMore };
        if (!query && !state.collectionQuery && (!rebased || !state.current)) replaceQueue(tracks, previous);
      }
      state.summary = data.summary || state.summary;
      state.hasMore = hasMore;
      applied = true;
    } catch (error) {
      if (isCurrent()) {
        state.loadingMoreFailed = true;
        throw error;
      }
    } finally {
      // A cancelled request must not clear a newer page's loading indicator.
      if (pendingController === controller) {
        const shouldRender = ownsRequest() && (applied || state.data === sourceData);
        pendingController = null;
        state.loadingMore = false;
        if (shouldRender) {
          const appended = applied && !rebased && appendPage?.({ mode, sourceData, data: state.data, incomingData });
          const resetLoading = !applied && setLoadingState?.(false);
          if (!appended && !resetLoading) render();
        }
      }
    }
  }

  return { cancelPending, loadMoreTracks };
}

function pageRows(data, resource) {
  const rows = data?.[resource];
  if (!Array.isArray(rows) || typeof data.hasMore !== "boolean") throw new Error("未收到完整的分页结果");
  return rows;
}

function catalogueRevision(data) {
  return typeof data?.catalogueRevision === "string" ? data.catalogueRevision : "";
}

function catalogueScannedAt(data) {
  return typeof data?.summary?.scannedAt === "string" ? data.summary.scannedAt : "";
}

function catalogueChanged(before, after) {
  const left = catalogueRevision(before), right = catalogueRevision(after);
  if (left || right) return left !== right;
  const oldScan = catalogueScannedAt(before), newScan = catalogueScannedAt(after);
  return Boolean(oldScan && newScan && oldScan !== newScan);
}

async function readCataloguePrefix(readPage, resource, target, isCurrent) {
  // Keep the previous list mounted until we have the complete prefix from one scan.
  for (let attempt = 0; attempt < MAX_CATALOGUE_REBASE_ATTEMPTS; attempt++) {
    const rows = [];
    let revision = "";
    while (isCurrent()) {
      const offset = rows.length;
      const page = await readPage(offset);
      if (!isCurrent()) return null;
      const incoming = pageRows(page, resource);
      const opaque = catalogueRevision(page), scannedAt = catalogueScannedAt(page);
      const stamp = opaque ? `revision:${opaque}` : scannedAt ? `scan:${scannedAt}` : "";
      if (!stamp) throw new Error("无法确认音乐目录版本，请重试");
      if (revision && revision !== stamp) break;
      revision = stamp;
      if ((page.offset != null && page.offset !== offset) || (page.hasMore && !incoming.length)) {
        throw new Error("未收到完整的分页结果");
      }
      rows.push(...incoming);
      if (!page.hasMore || rows.length >= target) return { ...page, [resource]: rows };
    }
    if (!isCurrent()) return null;
  }
  throw new Error("音乐目录仍在更新，请重试");
}

function mergeById(previous, incoming) {
  const items = [], positions = new Map();
  for (const item of [...previous, ...incoming]) {
    const position = positions.get(item.id);
    if (position === undefined) {
      positions.set(item.id, items.length);
      items.push(item);
    } else items[position] = item;
  }
  return items;
}
