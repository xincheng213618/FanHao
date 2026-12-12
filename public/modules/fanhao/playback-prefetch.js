import { createPrefetchCache } from "./prefetch-cache.js?v=20261004-fanhao-requests-01";

const DEFAULT_HOVER_DELAY_MS = 90;
const DEFAULT_CACHE_TTL_MS = 30_000;
const DEFAULT_CACHE_LIMIT = 24;

export function createPlaybackPrefetch({
  api,
  cacheLimit = DEFAULT_CACHE_LIMIT,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  clearTimer = globalThis.clearTimeout,
  hoverDelayMs = DEFAULT_HOVER_DELAY_MS,
  setTimer = globalThis.setTimeout
}) {
  const prepared = createPrefetchCache({ limit: cacheLimit, ttlMs: cacheTtlMs, concurrency: 2 });
  let hoverTarget = "";
  let hoverTimer = null;

  function prepare(workId) {
    const key = String(workId || "").trim();
    if (!key) return Promise.resolve(null);
    clearHover();
    // Do not replay a queue of skipped cards when a slow server recovers.
    return prepared.prefetch(key, signal => api(`/api/works/${encodeURIComponent(key)}/playback-prewarm`, { signal }),
      { latestOnly: true }).then(({ data }) => data);
  }

  function schedule(workId) {
    const key = String(workId || "").trim();
    if (!key) return;
    cancel();
    hoverTarget = key;
    hoverTimer = setTimer(() => {
      hoverTimer = null;
      hoverTarget = "";
      void prepare(key);
    }, hoverDelayMs);
  }

  function clearHover() {
    if (hoverTimer != null) clearTimer(hoverTimer);
    hoverTimer = null;
    hoverTarget = "";
  }

  function cancel(workId = "") {
    const key = String(workId || "").trim();
    if (!key || hoverTarget === key) clearHover();
    prepared.clear((id, entry) => !entry.started && (!key || id === key));
  }

  function clear() {
    clearHover();
    prepared.clear();
  }

  function bindContainer(container) {
    if (!container) return () => {};

    const findIntentTarget = (target) => {
      const intentTarget = target?.closest?.("[data-playback-work-id]");
      return intentTarget && container.contains(intentTarget) ? intentTarget : null;
    };
    const workIdFor = (target) => target?.dataset?.playbackWorkId || "";
    const handlePointerOver = (event) => {
      const intentTarget = findIntentTarget(event.target);
      if (!intentTarget || findIntentTarget(event.relatedTarget) === intentTarget) return;
      schedule(workIdFor(intentTarget));
    };
    const handlePointerOut = (event) => {
      const intentTarget = findIntentTarget(event.target);
      if (!intentTarget || findIntentTarget(event.relatedTarget) === intentTarget) return;
      cancel(workIdFor(intentTarget));
    };
    const handleFocusIn = (event) => {
      const intentTarget = findIntentTarget(event.target);
      if (intentTarget) void prepare(workIdFor(intentTarget));
    };
    const handlePointerDown = (event) => {
      const intentTarget = findIntentTarget(event.target);
      if (intentTarget) void prepare(workIdFor(intentTarget));
    };

    container.addEventListener("pointerover", handlePointerOver, { passive: true });
    container.addEventListener("pointerout", handlePointerOut, { passive: true });
    container.addEventListener("focusin", handleFocusIn);
    container.addEventListener("pointerdown", handlePointerDown, { passive: true });
    return () => {
      cancel();
      container.removeEventListener("pointerover", handlePointerOver);
      container.removeEventListener("pointerout", handlePointerOut);
      container.removeEventListener("focusin", handleFocusIn);
      container.removeEventListener("pointerdown", handlePointerDown);
    };
  }

  return { bindContainer, cancel, clear, prepare, schedule };
}
