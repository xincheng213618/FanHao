import { createLatestRequestGate } from "./latest-request.js?v=20260717-fanhao-latest-request-01";
import { createPrefetchCache } from "./prefetch-cache.js?v=20261004-fanhao-requests-01";
import { baseWorkFilter } from "./work-filter-condition.js";

const PREFETCH_TTL_MS = 60 * 1000;
const PREFETCH_LIMIT = 8;
const SEARCH_TIMEOUT_MS = 15_000;

export function createSearchRequestService({ api, filter, pageSize, sort, onWorkRead = () => null }) {
  const requests = createLatestRequestGate();
  const prefetchCache = createPrefetchCache({ limit: PREFETCH_LIMIT, ttlMs: PREFETCH_TTL_MS });
  let favoriteRevision = 0;

  function requestFor(query, offset = 0, overrides = {}) {
    const params = new URLSearchParams({
      q: String(query || "").trim(),
      limit: String(pageSize()),
      offset: String(offset || 0),
      sort: overrides.sort ?? sort(),
      filter: overrides.filter ?? filter()
    });
    const path = `/api/search?${params}`;
    return { key: path, path, favoriteFiltered: params.get("filter").split(",").some((item) => baseWorkFilter(item) === "favorite") };
  }

  function prefetch(query, overrides) {
    const normalized = String(query || "").trim();
    if (!normalized) return Promise.resolve(null);
    const request = requestFor(normalized, 0, overrides);
    return prefetchCache.prefetch(request.key, (signal) => api(request.path, { signal }), { latestOnly: true })
      .then((result) => result.data);
  }

  function consumePrefetch(key, signal) {
    return prefetchCache.consume(key, signal);
  }

  async function fetchPage(query, offset = 0, refresh = null) {
    const request = requests.begin();
    const target = requestFor(query, offset);
    const finishWorkRead = onWorkRead(target.path, () => request.isCurrent(), refresh);
    // A consumed warmup and any refresh after a favorite change share one
    // foreground deadline. The speculative cache can still live for a minute.
    const deadline = Date.now() + SEARCH_TIMEOUT_MS;
    const read = (load) => request.read(load, {
      timeoutMs: Math.max(1, deadline - Date.now()),
      timeoutMessage: "搜索超时，请重试"
    });
    const loadPage = () => api(target.path, { signal: request.signal });
    try {
      let readRevision = favoriteRevision;
      const warmed = Number(offset || 0) === 0 ? consumePrefetch(target.key, request.signal) : null;
      prefetchCache.clear();
      let data = warmed ? (await read(() => warmed)).data : null;
      if (!request.isCurrent()) return null;
      if (data == null) {
        readRevision = favoriteRevision;
        data = await read(loadPage);
      }
      while (request.isCurrent() && readRevision !== favoriteRevision) {
        if (offset > 0 && target.favoriteFiltered && refresh) {
          // A favorite write can shift every offset in the previous list.
          await refresh();
          return null;
        }
        readRevision = favoriteRevision;
        data = await read(loadPage);
      }
      return request.isCurrent() ? data : null;
    } catch (error) {
      if (!request.isCurrent()) return null;
      throw error;
    } finally {
      finishWorkRead?.();
      request.finish();
    }
  }

  function cancel() {
    requests.cancel();
    prefetchCache.clear();
  }

  function invalidatePrefetches() {
    prefetchCache.clear();
  }

  function invalidateFavoriteSnapshots() {
    favoriteRevision += 1;
    invalidatePrefetches();
  }

  return { cancel, fetchPage, invalidateFavoriteSnapshots, invalidatePrefetches, prefetch };
}
