import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import * as normalizers from "../public/modules/short-videos/state.js";
import { isCurrentShortVideoLoadRequest, settleShortVideoLoad, SHORT_VIDEO_LOAD_STALE } from "../public/modules/short-videos/author-navigation.js";
import { runShortVideoRead } from "../public/modules/short-videos/read-request.js";

// A pending feed page must not reintroduce a confirmed deletion.
const source = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function take(name) {
  const start = new RegExp(`^  (?:async )?function ${name}\\(`, "m").exec(source)?.index;
  assert(start != null, name);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}
const names = ["shortVideoNavigationScope", "shortVideoFeedParams", "shortVideoListScope", "needsAuthorFirstPageRetry",
  "captureShortVideoListOwner", "ownsShortVideoListOwner", "shortVideoListHasViewer", "staleShortVideoListResult", "handleShortVideoListFailure",
  "cancelShortVideoListRead", "readShortVideoList", "loadVideos", "cancelSearchUsers"];
const implementation = names.map(take).join("\n");
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const video = id => ({ id, title: id, streamUrl: `/fixture/${id}` });
const page = (ids, options = {}) => ({ videos: ids.map(video), total: ids.length, source: "liked", hasMore: false, ...options });

function fixture() {
  const requests = [], deleted = new Set();
  const state = { activeView: "shortVideos", shortVideo: {
    mode: "feed", collectionId: "", authorPage: "", author: "all", source: "liked", query: "", sort: "likes",
    authorSort: "followed", authorFilter: "all", media: "all", quality: "all", deleted: "all", authorAccountStatus: "all", current: null,
    loading: false, loadingMore: false, authorLoadingMore: false, authorHasMore: true, authors: [{ id: "author-old" }],
    data: page(["A", "B"], { hasMore: true, nextCursor: "cursor-1" })
  } };
  const env = vm.createContext({
    ...normalizers, state, Date, Promise, URLSearchParams, AbortController, runShortVideoRead, console,
    document: { documentElement: { dataset: {} } },
    acceptedAuthorScope: null, failedVideoSearchScope: null,
    shortVideoListRequestId: 0, shortVideoListReadController: null, searchUsersRequest: null,
    shortVideoOpeningId: "", appendVideoLimit: 48,
    ensureState() {}, syncAuthorCollectorRouteLifecycle() {},
    preserveShortVideoHomeDuringLoad: () => true,
    isShortVideoAuthorIndexPage: () => ["authors", "following"].includes(state.shortVideo.source) && !state.shortVideo.authorPage,
    isShortVideoAuthorDetailPage: () => Boolean(state.shortVideo.authorPage),
    shortVideoApiSource: () => state.shortVideo.source,
    isCurrentShortVideoLoadRequest, settleShortVideoLoad, SHORT_VIDEO_LOAD_STALE,
    isDeletedShortVideo: value => deleted.has(String(value?.id || value)),
    renderStats() {},
    renderShortVideoWindow() {},
    scheduleShortVideoWindowUpdate() {}, scheduleShortVideoAppendContinuation() {},
    api: (url, options) => { const request = { url, options, ...deferred() }; requests.push(request); return request.promise; }
  });
  vm.runInContext(implementation, env);
  return { env, state, requests, deleted };
}

{
  const f = fixture(), append = f.env.loadVideos({ append: true, keepCurrent: true, skipRoute: true });
  f.deleted.add("A"); f.state.shortVideo.data.videos = [video("B")];
  f.requests[0].resolve(page(["A", "C"], { nextCursor: "cursor-2" })); await append;
  assert.deepEqual(f.state.shortVideo.data.videos.map(item => item.id), ["B", "C"], "accepted deletes are filtered without discarding legitimate in-flight pagination");
}
console.log("short-video-list-lifecycle: deleted videos filtered during append");
