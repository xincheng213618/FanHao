import assert from "node:assert/strict";
import { createShortVideoMediaCache } from "../public/modules/short-videos/media-cache.js";

// Controlled requests can still resolve after their owners are retired.
const detail = (id, title = id) => ({ video: { id, title }, prevId: "", nextId: "", neighbors: { previous: [], next: [] } });
const flush = async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); };
const result = promise => {
  const state = { status: "pending" };
  state.done = promise.then(data => { state.status = "fulfilled"; state.data = data; }, error => { state.status = "rejected"; state.error = error; });
  return state;
};
function fixture() {
  const requests = [];
  const cache = createShortVideoMediaCache({
    api(url, options = {}) {
      return new Promise(resolve => {
        requests.push({ signal: options.signal, resolve(value = detail(decodeURIComponent(/\/([^/?]+)\?/.exec(url)[1]))) { resolve(value); } });
      });
    },
    cacheAuthorPanelVideo() {}, cachedAuthorPanelVideo: () => null,
    getFeedParams: () => "source=liked", markPerformance() {},
    isGalleryPost: () => true, galleryImageEntries: () => [], shortVideoCardCoverUrl: () => "", canSpeculate: () => true
  });
  return { cache, requests,
    async close() {
      cache.releaseDetails({ force: true });
      for (const request of requests) request.resolve();
      await flush();
    } };
}

{
  const f = fixture(); let scope = "old";
  try {
    const old = result(f.cache.fetchDetail("A", "source=liked", { owner: "old", isCurrent: () => scope === "old" }));
    scope = "new"; f.cache.releaseDetails(); await old.done; assert.equal(old.error.name, "AbortError");
    const current = f.cache.fetchDetail("A", "source=history", { owner: "new", isCurrent: () => scope === "new" });
    f.requests[1].resolve(detail("A", "new-scope")); await current;
    f.requests[0].resolve(detail("A", "old-scope")); await flush();
    assert.equal(f.cache.resolvedDetail("A", "source=liked"), null);
    assert.equal(f.cache.cachedVideo("A").title, "new-scope");
  } finally { await f.close(); }
}
{
  const f = fixture();
  try {
    const survivor = f.cache.fetchDetail("survivor"), removed = result(f.cache.fetchDetail("deleted"));
    f.cache.forgetVideos(["deleted"]); await removed.done;
    assert.equal(removed.error.code, "SHORT_VIDEO_DELETED"); assert(f.requests[1].signal.aborted); assert(!f.requests[0].signal.aborted);
    assert.equal(f.cache.fetchDetail("survivor"), survivor, "unrelated deletion retains the current viewer's pending detail");
    f.requests[0].resolve({ ...detail("survivor"), prevId: "deleted", prevVideo: { id: "deleted" } });
    const metadata = await survivor;
    assert.equal(metadata.prevId, ""); assert.equal(metadata.video.id, "survivor");
    assert.equal(metadata.shortVideoNavigationInvalidated, true, "surviving metadata explicitly marks its old neighbor membership for page consumers");
    assert.equal(f.cache.resolvedDetail("survivor"), null, "old membership is returned sanitized without being cached");
    const refresh = f.cache.fetchDetail("survivor"); assert.notEqual(refresh, survivor); f.requests.at(-1).resolve(); await refresh;
    f.requests[1].resolve(detail("deleted")); await flush(); assert.equal(f.cache.cachedVideo("deleted"), null);
  } finally { await f.close(); }
}
console.log("short-video-detail-requests: stale scope and deleted video cache isolation passed");
