import { captureCachedJsonFence, isCachedJsonFenceCurrent } from "../android-client/www/js/cache.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SHORT_VIDEO_RESERVED_DETAIL_SEGMENT_NAMES } from "../src/modules/short-videos/server/reserved-routes.js";
import { createApiClient } from "../public/js/api.js";
import { retryShortVideoCollectionRequest } from "../public/modules/short-videos/collection-request.js";
import { normalizeRoute as normalizeWebShortVideoRoute, routeFromUrl as webShortVideoRouteFromUrl, routeUrl as webShortVideoRouteUrl, shortVideoDeleteApiPath, shortVideoDetailApiPath } from "../public/modules/short-videos/router.js";
import {
  AUTHOR_INDEX_WINDOW_MAX_AUTHORS,
  AUTHOR_INDEX_WINDOW_TTL_MS,
  authorIndexReturnState,
  canReturnThroughShortVideoHistory,
  captureAuthorIndexReturnContext,
  captureAuthorIndexWindow,
  discardAuthorIndexWindowAfterRouteChange,
  isCurrentShortVideoLoadRequest,
  matchesAuthorIndexWindow,
  restoreAuthorIndexWindow,
  settleShortVideoLoad,
  SHORT_VIDEO_LOAD_STALE
} from "../public/modules/short-videos/author-navigation.js";
import { createAuthorCollectorPoll } from "../public/modules/short-videos/author-collector-poll.js";
import { shortVideoAuthorCardAccessibility } from "../public/modules/short-videos/list-cards.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readNormalized = (filePath) => fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
const webOnly = process.argv.includes("--web-only");
const moduleDir = path.join(root, "android-client", "www", "modules", "short-videos");

async function verifyAndroidShortVideoCacheIdentity() {
  const { assertAndroidCacheVersion } = await import("../android-client/scripts/android-cache-version.mjs");
  const wwwDir = path.join(root, "android-client", "www");
  assertAndroidCacheVersion(wwwDir);
}

async function verifyAndroidAuthorAccountRoutes() {
  const { canonicalShortVideoViewParams, normalizeAuthorAccountStatus } = await import("../android-client/www/modules/short-videos/shared.js");
  assert.equal(normalizeAuthorAccountStatus("BANNED"), "banned", "Android must accept the canonical banned account state case-insensitively");
  assert.equal(normalizeAuthorAccountStatus("unknown"), "all", "Android must collapse unknown account states to all");
  const canonical = canonicalShortVideoViewParams("shortVideos", {
    account: "banned",
    authorFilter: "unliked",
    query: "okaymm",
    source: "authors"
  });
  assert.deepEqual(canonical, { query: "okaymm", source: "authors", account: "banned" }, "Android author routes must keep account status independent from the following-only filter");
  const roundTripped = canonicalShortVideoViewParams("shortVideos", Object.fromEntries(new URLSearchParams(new URLSearchParams(canonical).toString())));
  assert.deepEqual(roundTripped, canonical, "Android banned-author state must survive its canonical hash query round trip");
  assert.deepEqual(
    canonicalShortVideoViewParams("shortVideoSearch", { source: "authors", account: "banned", query: "蔓蔓", tab: "authors" }),
    { query: "蔓蔓", source: "authors", account: "banned", tab: "authors" },
    "Android banned-author search routes must preserve account state and author result scope"
  );
  assert.deepEqual(
    canonicalShortVideoViewParams("shortVideos", { source: "following", account: "banned", authorFilter: "unliked" }),
    { source: "following", authorFilter: "unliked" },
    "Android following routes must never reuse the author account-status filter"
  );
}

async function verifyAndroidSearchHintRequests(createShortVideoListController) {
  const requests = [];
  const waiting = [];
  const state = { data: null, query: "", author: "all", source: "all", sort: "published", searchPage: true, searchTab: "all", searchAuthors: [], authorSort: "followed", authorFilter: "all", authorAccountStatus: "all" };
  const controller = createShortVideoListController({
    api: { fetchCached: async (_base, requestPath) => {
      const url = new URL(requestPath, "http://fixture");
      requests.push(url);
      if (url.pathname.endsWith("/authors")) return new Promise((resolve) => waiting.push(resolve));
      return { videos: [{ id: url.searchParams.get("q") }], total: 1, hasMore: false, source: "all" };
    } },
    getActiveUrl: () => "http://fixture", listState: state,
    renderListShell() {}, showView() {}, shortVideoToast() {}
  });
  controller.applyListParams({ source: "all", query: "first", searchTab: "all" });
  await controller.loadList();
  assert.equal(state.data.videos[0].id, "first", "a pending author hint must not delay the video page");
  assert.equal(requests[0].pathname, "/api/short-videos", "videos must enter the shared worker queue before author hints");
  assert.equal(requests[0].searchParams.get("users"), "0", "Android must not duplicate the author aggregate inside the video request");
  controller.applyListParams({ source: "all", query: "second", searchTab: "all" });
  await controller.loadList();
  waiting[0]({ authors: [{ secUid: "stale", name: "旧提示" }] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.searchAuthors, [], "a stale hint must not overwrite the newer search");
  waiting[1]({ authors: [{ secUid: "current", name: "当前提示" }] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.searchAuthors[0].secUid, "current", "current hints must arrive independently");
  assert.equal(state.data.videos[0].id, "second", "applying hints must preserve the current video results");
}

async function verifyAndroidAuthorAccountRequests(createShortVideoListController) {
  const requests = [];
  const listState = {
    data: null,
    query: "",
    author: "all",
    source: "liked",
    sort: "published",
    authorSort: "followed",
    authorFilter: "all",
    authorAccountStatus: "all",
    loading: false,
    loadingMore: false,
    status: "",
    searchPage: false,
    searchTab: "all",
    searchAuthors: [],
    allowLoadMore: false
  };
  const controller = createShortVideoListController({
    api: {
      fetchCached: async (_base, requestPath) => {
        requests.push(requestPath);
        const url = new URL(requestPath, "http://127.0.0.1:29998");
        const offset = Number(url.searchParams.get("offset") || 0);
        return {
          authors: [{ secUid: `author-${offset + 1}`, name: `作者${offset + 1}`, accountStatus: "banned" }],
          total: 2,
          scopeTotal: 5,
          bannedTotal: 2,
          hasMore: offset === 0
        };
      }
    },
    getActiveUrl: () => "http://127.0.0.1:29998",
    listState,
    // This request-contract fixture replaces rendering with a no-op. The
    // author rendering fixture separately verifies actual mount ownership.
    isAuthorIndexMounted: () => true,
    renderListShell() {},
    showView() {},
    shortVideoToast() {}
  });
  controller.applyListParams({ source: "authors", account: "banned", query: "okaymm" });
  await controller.loadList();
  await controller.loadList(null, { append: true });
  const authorRequests = requests.map((value) => new URL(value, "http://127.0.0.1:29998"));
  assert(authorRequests.every((url) => url.pathname === "/api/short-videos/authors" && url.searchParams.get("filter") === "banned"), "Android author search and pagination must send filter=banned to the author API");
  assert.equal(authorRequests[0].searchParams.get("q"), "okaymm", "Android banned-author search must preserve its query");
  assert.equal(authorRequests[1].searchParams.get("offset"), "1", "Android banned-author pagination must continue after the loaded filtered authors");
  controller.applyListParams({ source: "following", authorFilter: "unliked" });
  await controller.loadList();
  const followingRequest = new URL(requests.at(-1), "http://127.0.0.1:29998");
  assert.equal(followingRequest.searchParams.get("filter"), "unliked", "Android following requests must retain their own author filter");
  assert.equal(controller.getSearchState().authorAccountStatus, "banned", "Android must preserve the independent banned state while another author source is active");
  controller.applyListParams({ source: "authors", account: "all" });
  assert.equal(controller.getSearchState().authorAccountStatus, "all", "Android canonical author routes without account=banned must reset the filter to all");
}

function verifyWebAuthorRouteLifecycle() {
  const captured = captureAuthorIndexReturnContext({
    authorAccountStatus: "banned",
    authorFilter: "unliked",
    authorSort: "liked",
    query: "蔓蔓",
    sort: "likes",
    source: "following"
  });
  assert.deepEqual(
    authorIndexReturnState(captured),
    {
      source: "following",
      query: "蔓蔓",
      sort: "likes",
      authorSort: "liked",
      authorFilter: "unliked",
      authorAccountStatus: "all"
    },
    "author-page fallback must restore the following index query, sort, and filter context"
  );
  assert.equal(authorIndexReturnState({ source: "authors", accountStatus: "banned" }).authorAccountStatus, "banned", "author-page fallback must restore the banned-account index context");
  assert.equal(authorIndexReturnState({}).source, "authors", "a direct author URL must always have an in-app author-index fallback");
  assert(canReturnThroughShortVideoHistory({ enteredWithinApp: true }), "an author page opened inside the short-video app must use browser history");
  assert(canReturnThroughShortVideoHistory({ referrer: "http://127.0.0.1/short-videos?source=authors", currentHref: "http://127.0.0.1/short-videos/authors/1" }), "a same-origin short-video referrer must use browser history");
  assert(!canReturnThroughShortVideoHistory({ referrer: "", currentHref: "http://127.0.0.1/short-videos/authors/1" }), "a direct author URL without a referrer must use the in-app author-index fallback");
  assert(!canReturnThroughShortVideoHistory({ referrer: "https://example.com/", currentHref: "http://127.0.0.1/short-videos/authors/1" }), "an external referrer must use the in-app fallback instead of leaving the site");
  const snapshotNow = Date.now();
  const windowSnapshot = captureAuthorIndexWindow({
    source: "authors",
    authors: [{ secUid: "a" }, { secUid: "b" }],
    authorTotal: 12,
    authorScopeTotal: 12,
    authorBannedTotal: 1,
    authorHasMore: true
  }, 4200, "author-a", snapshotNow);
  const restoredWindow = { source: "authors", authors: [] };
  assert(!matchesAuthorIndexWindow(undefined, restoredWindow), "a missing author snapshot must never suppress the initial author request");
  assert(!matchesAuthorIndexWindow({}, restoredWindow), "an empty author snapshot must never suppress the initial author request");
  assert(matchesAuthorIndexWindow(windowSnapshot, restoredWindow, snapshotNow), "a matching author route must accept its saved loaded window");
  assert.equal(restoreAuthorIndexWindow(restoredWindow, windowSnapshot), 4200, "author window restore must retain the saved scroll position");
  assert.deepEqual(restoredWindow.authors, [{ secUid: "a" }, { secUid: "b" }], "author window restore must retain all loaded author pages");
  const contextCases = [
    ["source", { source: "following" }],
    ["query", { query: "different" }],
    ["sort", { sort: "likes" }],
    ["author account", { authorAccountStatus: "banned" }]
  ];
  for (const [label, changes] of contextCases) {
    assert(!matchesAuthorIndexWindow(windowSnapshot, { ...restoredWindow, ...changes }, snapshotNow), `${label} changes must not restore a stale author window`);
  }
  const followingSnapshot = captureAuthorIndexWindow({
    source: "following",
    query: "蔓蔓",
    sort: "likes",
    authorSort: "liked",
    authorFilter: "unliked",
    authors: [{ secUid: "a" }]
  }, 4200, "author-a", snapshotNow);
  assert(matchesAuthorIndexWindow(followingSnapshot, {
    source: "following",
    query: "蔓蔓",
    sort: "likes",
    authorSort: "liked",
    authorFilter: "unliked"
  }, snapshotNow), "the matching following context must restore its saved window");
  assert(!matchesAuthorIndexWindow(followingSnapshot, {
    source: "following",
    query: "蔓蔓",
    sort: "likes",
    authorSort: "liked",
    authorFilter: "all"
  }, snapshotNow), "following filter changes must not restore a stale author window");
  assert(matchesAuthorIndexWindow(windowSnapshot, restoredWindow, snapshotNow + AUTHOR_INDEX_WINDOW_TTL_MS), "a snapshot must remain usable at its exact TTL boundary");
  assert(!matchesAuthorIndexWindow(windowSnapshot, restoredWindow, snapshotNow + AUTHOR_INDEX_WINDOW_TTL_MS + 1), "a snapshot must expire immediately after its TTL boundary");
  assert(captureAuthorIndexWindow({ source: "authors", authors: Array.from({ length: AUTHOR_INDEX_WINDOW_MAX_AUTHORS }) }, 0, "author-a", snapshotNow), "a 768-author window must remain eligible for restore");
  assert.equal(captureAuthorIndexWindow({ source: "authors", authors: Array.from({ length: AUTHOR_INDEX_WINDOW_MAX_AUTHORS + 1 }) }, 0, "author-a", snapshotNow), null, "a 769-author window must fall back to the network");
  const staleRouteState = { ...restoredWindow, authorIndexWindow: windowSnapshot };
  assert(!discardAuthorIndexWindowAfterRouteChange(staleRouteState, "different-author"), "a route that did not return from the captured detail must discard its snapshot");
  assert.equal(staleRouteState.authorIndexWindow, null, "discarded snapshots must not revive after a later context match");
  const mismatchedRouteState = { ...restoredWindow, query: "different", authorIndexWindow: windowSnapshot };
  assert(!discardAuthorIndexWindowAfterRouteChange(mismatchedRouteState, "author-a"), "a context mismatch must discard its snapshot immediately");
  assert.equal(mismatchedRouteState.authorIndexWindow, null, "context-mismatched snapshots must not revive after a later route change");
  assert.deepEqual(
    shortVideoAuthorCardAccessibility({ name: "蔓蔓", accountStatus: "banned", accountStatusReason: "主页不可访问" }),
    { label: "查看 蔓蔓 的短视频，账号已封禁", description: "封禁原因：主页不可访问" },
    "banned author cards must expose both status and reason to assistive technology"
  );
}

async function verifyWebShortVideoLoadContract() {
  assert(isCurrentShortVideoLoadRequest(7, 7, "author-a", "author-a", true), "an active author-detail request must remain current");
  assert(!isCurrentShortVideoLoadRequest(7, 8, "author-a", "author-a", true), "a superseded author-detail request must become stale");
  assert(!isCurrentShortVideoLoadRequest(7, 7, "author-a", "", false), "leaving the author route must make its detail request stale");
  const staleError = new Error("delayed stale rejection");
  assert.equal(await settleShortVideoLoad(Promise.reject(staleError), () => false), SHORT_VIDEO_LOAD_STALE, "a stale detail rejection must resolve to the explicit stale result");
  const currentError = new Error("current detail rejection");
  await assert.rejects(() => settleShortVideoLoad(Promise.reject(currentError), () => true), currentError, "a current detail rejection must remain visible to its error handler");
}

async function verifyWebAuthorCollectorPollLifecycle() {
  let currentAuthor = "author-a";
  let progressReady;
  const progressSeen = new Promise((resolve) => { progressReady = resolve; });
  const requests = [];
  const polling = createAuthorCollectorPoll({
    api: async (requestPath, options) => {
      requests.push({ requestPath, signal: options.signal });
      return { job: { status: "queued", processed: 0, total: 1 }, progress: { status: "running", processed: 12, total: 100 } };
    },
    delayMs: 60_000,
    isCurrentAuthorPage: (authorId) => authorId === currentAuthor,
    maxAttempts: 2
  });
  const waiting = polling.wait({ authorId: currentAuthor, jobId: 17, onProgress: progressReady });
  assert.deepEqual(await progressSeen, { status: "queued", processed: 0, total: 1 }, "queued author feedback must ignore the progress of a different running task");
  currentAuthor = "";
  polling.sync("");
  assert.equal(await waiting, null, "leaving an author route must finish the browser-side poll without an error");
  assert.equal(requests.length, 1, "route cancellation must clear the pending delay before another status request starts");
  assert(requests[0].signal.aborted, "route cancellation must abort the poll signal");
  assert.match(requests[0].requestPath, /\/collector\?jobId=17$/, "polling must only call the read-only collector status endpoint");

  let routeActive = true;
  let requestStarted;
  let requestAborted = false;
  const started = new Promise((resolve) => { requestStarted = resolve; });
  const inFlightPolling = createAuthorCollectorPoll({
    api: async (_requestPath, options) => new Promise((_resolve, reject) => {
      requestStarted();
      options.signal.addEventListener("abort", () => {
        requestAborted = true;
        reject(new Error("aborted"));
      }, { once: true });
    }),
    isCurrentAuthorPage: (authorId) => routeActive && authorId === "author-b"
  });
  const inFlight = inFlightPolling.wait({ authorId: "author-b", jobId: 18 });
  await started;
  routeActive = false;
  inFlightPolling.sync("author-b");
  assert.equal(await inFlight, null, "the same author id must still stop polling after its detail route becomes inactive");
  assert(requestAborted, "an in-flight status request must receive its AbortSignal when the route becomes inactive");

  routeActive = true;
  const completedPolling = createAuthorCollectorPoll({
    api: async () => ({ job: { status: "complete", message: "done" } }),
    isCurrentAuthorPage: (authorId) => routeActive && authorId === "author-c"
  });
  const completed = await completedPolling.wait({ authorId: "author-c", jobId: 19 });
  assert.equal(completed.job.status, "complete", "a completed collector job must be returned to the author-page orchestrator");
  assert(completedPolling.isCurrent("author-c"), "the caller may refresh only while the completed job still belongs to the active author page");
  routeActive = false;
  assert(!completedPolling.isCurrent("author-c"), "the completion guard must reject refresh after leaving the author page");
}

async function verifyNativeFeedContract() {
  const { NATIVE_SHORT_VIDEO_FEED_SCHEMA_VERSION, createNativeShortVideoFeedPayload, stringifyNativeShortVideoFeed } =
    await import("../android-client/www/modules/short-videos/player/native-feed-contract.js");
  const source = {
    id: "video-1",
    mobileStreamUrl: "/media/mobile.mp4",
    streamUrl: "/media/original.mp4",
    width: 720,
    height: 1280,
    actualVideo: { width: 2160, height: 3840, longEdge: 3840, codec: "h265" },
    galleryPresentation: "live-photo",
    galleryItems: [{ type: "video", url: "/media/live.mp4", posterUrl: "/media/live.jpg" }],
    sound: { id: "sound-1", key: "local:sound-1", localAvailable: true },
    author: { id: "author-1", following: true },
    actions: { liked: true }
  };
  const payload = createNativeShortVideoFeedPayload([source, { streamUrl: "/missing-id.mp4" }]);
  assert.equal(payload.schemaVersion, NATIVE_SHORT_VIDEO_FEED_SCHEMA_VERSION, "native feed payload must declare its schema version");
  assert.equal(payload.videos.length, 1, "native feed payload must drop entries without a stable identity");
  assert.deepEqual(
    {
      streamUrl: payload.videos[0].streamUrl,
      width: payload.videos[0].width,
      height: payload.videos[0].height,
      codec: payload.videos[0].actualVideo.codec,
      galleryPresentation: payload.videos[0].galleryPresentation,
      galleryPosterUrl: payload.videos[0].galleryItems[0].posterUrl,
      soundId: payload.videos[0].sound.id,
      following: payload.videos[0].author.following,
      liked: payload.videos[0].actions.liked
    },
    {
      streamUrl: "/media/mobile.mp4",
      width: 2160,
      height: 3840,
      codec: "h265",
      galleryPresentation: "live-photo",
      galleryPosterUrl: "/media/live.jpg",
      soundId: "sound-1",
      following: true,
      liked: true
    },
    "native feed serialization must preserve playback, probe, sound, author, and action fields"
  );
  assert.deepEqual(JSON.parse(stringifyNativeShortVideoFeed([source])), payload, "native feed JSON must serialize the versioned envelope without drift");
}

async function verifyNativeFeedActionResults() {
  const { createShortVideoNativeFeed } = await import("../android-client/www/modules/short-videos/player/native-feed.js");
  const universe = Array.from({ length: 192 }, (_, index) => ({
    id: `collection-video-${String(index).padStart(3, "0")}`,
    streamUrl: `/media/collection-video-${index}.mp4`
  }));
  const loaded = universe.slice(0, 144);
  const originalWindow = globalThis.window;
  const calls = [];
  let activeUrl = "http://127.0.0.1:29998/";
  globalThis.window = {
    Capacitor: {
      Plugins: {
        FanHaoPlayer: {
          async playShortFeed(payload) {
            calls.push(payload);
            return { serverBase: new URL(payload.baseUrl).origin, snapshots: [] };
          }
        }
      }
    }
  };
  const listState = { data: { videos: loaded, hasMore: true } };
  const nativeFeed = createShortVideoNativeFeed({
    getActiveUrl: () => activeUrl,
    listState,
    shortVideoApiSource: () => "all",
    shortVideoToast: () => {}
  });
  try {
    const actionId = loaded[70].id;
    const listVideo = {
      ...loaded[70],
      actions: { liked: false, collected: false },
      stats: { likes: 10, collects: 3, comments: 2 }
    };
    const explicitVideo = {
      ...loaded[70],
      actions: { liked: false, collected: false },
      stats: { likes: 10, collects: 3, comments: 2 }
    };
    const listVideos = loaded.map((item) => item.id === actionId ? listVideo : item);
    const explicitVideos = loaded.map((item) => item.id === actionId ? explicitVideo : item);
    listState.data = { videos: listVideos, hasMore: true };
    const canonicalListData = listState.data;
    const launchFence = captureCachedJsonFence(activeUrl);
    globalThis.window.Capacitor.Plugins.FanHaoPlayer.playShortFeed = async (payload) => {
      calls.push(payload);
      return {
        serverBase: "http://127.0.0.1:29998",
        snapshots: [{ videoId: actionId, liked: true, collected: true, likes: 11, collects: 4 }]
      };
    };
    assert.equal(await nativeFeed.openNativeShortVideoFeed(explicitVideo, { videos: explicitVideos }), true,
      "an acknowledged Native result must return through the existing bridge Promise");
    assert.equal(listState.data, canonicalListData, "Native results must merge into listState without replacing its canonical data object");
    assert.equal(listState.data.videos.find(({ id }) => id === actionId), listVideo,
      "Native results must update the existing listState video model in place");
    assert.deepEqual(listVideo.actions, { liked: true, collected: true });
    assert.deepEqual(listVideo.stats, { likes: 11, collects: 4, comments: 2 });
    assert.deepEqual(explicitVideo.actions, { liked: true, collected: true },
      "Native results must also update an explicit feed array that is not listState.data.videos");
    assert.deepEqual(explicitVideo.stats, { likes: 11, collects: 4, comments: 2 });
    assert.equal(isCachedJsonFenceCurrent(launchFence), false,
      "an acknowledged Native result must invalidate the launch server's WebView response cache");

    globalThis.window.Capacitor.Plugins.FanHaoPlayer.playShortFeed = async (payload) => {
      calls.push(payload);
      return { serverBase: "http://127.0.0.1:29998", snapshots: [] };
    };
    await nativeFeed.openNativeShortVideoFeed(explicitVideo, { videos: explicitVideos });
    const reopened = JSON.parse(calls.at(-1).videos).videos.find(({ id }) => id === actionId);
    assert.deepEqual(reopened.actions, { liked: true, collected: true },
      "immediately reopening the same video must serialize the acknowledged action state");
    assert.equal(reopened.stats.likes, 11);
    assert.equal(reopened.stats.collects, 4);

    const otherServerVideo = {
      ...loaded[70],
      actions: { liked: false, collected: false },
      stats: { likes: 20, collects: 6 }
    };
    activeUrl = "http://127.0.0.1:39999/library";
    listState.data = { videos: [otherServerVideo], hasMore: false };
    const oldServerFence = captureCachedJsonFence(new URL(activeUrl).origin);
    const newServerFence = captureCachedJsonFence("http://127.0.0.1:40000/");
    globalThis.window.Capacitor.Plugins.FanHaoPlayer.playShortFeed = async (payload) => {
      calls.push(payload);
      activeUrl = "http://127.0.0.1:40000/";
      listState.data = { videos: [otherServerVideo], hasMore: false };
      return {
        serverBase: "http://127.0.0.1:39999",
        snapshots: [{ videoId: actionId, liked: true, likes: 21 }]
      };
    };
    await nativeFeed.openNativeShortVideoFeed(otherServerVideo, { videos: [otherServerVideo] });
    assert.deepEqual(otherServerVideo.actions, { liked: false, collected: false },
      "returning after the active server changes must not merge the old server snapshot into current models");
    assert.deepEqual(otherServerVideo.stats, { likes: 20, collects: 6 });
    assert.equal(isCachedJsonFenceCurrent(oldServerFence), false, "the result still invalidates its launch server's cache");
    assert.equal(isCachedJsonFenceCurrent(newServerFence), true, "the new server keeps its own cache fence");

    activeUrl = "http://127.0.0.1:40000/";
    const activeFence = captureCachedJsonFence(activeUrl);
    const mismatchedFence = captureCachedJsonFence("http://127.0.0.1:49999/");
    globalThis.window.Capacitor.Plugins.FanHaoPlayer.playShortFeed = async (payload) => {
      calls.push(payload);
      return { serverBase: "http://127.0.0.1:49999", snapshots: [{ videoId: actionId, liked: true }] };
    };
    await nativeFeed.openNativeShortVideoFeed(otherServerVideo, { videos: [otherServerVideo] });
    assert.equal(otherServerVideo.actions.liked, false, "a result tagged for a different server must be ignored");
    assert.equal(isCachedJsonFenceCurrent(activeFence), true, "a mismatched result must preserve the active server cache");
    assert.equal(isCachedJsonFenceCurrent(mismatchedFence), true, "a mismatched result must preserve the reported server cache");
    activeUrl = "http://127.0.0.1:29998/";
    globalThis.window.Capacitor.Plugins.FanHaoPlayer.playShortFeed = async (payload) => {
      calls.push(payload);
      return { serverBase: new URL(payload.baseUrl).origin, snapshots: [] };
    };

    const stateBeforeOffline = listState.data;
    globalThis.window.Capacitor.Plugins.FanHaoPlayer.playShortFeed = async () => {
      throw new Error("offline fixture with private endpoint");
    };
    assert.equal(await nativeFeed.openNativeShortVideoFeed(loaded[70], { videos: loaded }), false, "a rejected/offline Native plugin call must remain recoverable by the Web client");
    assert.equal(listState.data, stateBeforeOffline, "an offline Native callback must not replace the current Web feed state");
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
}

function verifyWebShortVideoRouter() {
  const stats = webShortVideoRouteFromUrl("http://127.0.0.1/short-videos/stats/likes");
  assert.equal(stats.shortVideoMode, "likes", "the dedicated web router must parse the like statistics route");
  assert.equal(webShortVideoRouteUrl(stats, { initialParams: new URLSearchParams(), hash: "" }), "/short-videos/stats/likes", "the dedicated web router must preserve the stable statistics URL");
  const transcoding = webShortVideoRouteFromUrl("http://127.0.0.1/short-videos/transcoding");
  assert.equal(transcoding.shortVideoMode, "transcoding", "the web router must parse the dedicated transcode management route");
  assert.equal(webShortVideoRouteUrl(transcoding, { initialParams: new URLSearchParams(), hash: "" }), "/short-videos/transcoding", "the transcode management page must keep a stable URL");
  const author = webShortVideoRouteFromUrl("http://127.0.0.1/short-videos/authors/sec%20uid?source=all&sort=likes");
  assert.deepEqual(
    { page: author.shortVideoAuthorPage, source: author.shortVideoSource, sort: author.shortVideoSort },
    { page: "sec uid", source: "all", sort: "likes" },
    "the dedicated web router must parse author routes and filters"
  );
  const sizeSorted = webShortVideoRouteFromUrl("http://127.0.0.1/short-videos?source=all&sort=size");
  assert.equal(sizeSorted.shortVideoSort, "size", "the dedicated web router must preserve file-size sorting");
  assert.equal(webShortVideoRouteUrl(sizeSorted, { initialParams: new URLSearchParams(), hash: "" }), "/short-videos?source=all&sort=size");
  const detailUrl = webShortVideoRouteUrl(normalizeWebShortVideoRoute({
    view: "shortVideos",
    shortVideoId: "7576602172642822266",
    shortVideoMedia: "video",
    shortVideoQuality: "4k",
    shortVideoSource: "all",
    shortVideoSort: "likes"
  }), { initialParams: new URLSearchParams("client=android"), hash: "" });
  assert.equal(detailUrl, "/short-videos/7576602172642822266?client=android&media=video&quality=4k&source=all&sort=likes", "the dedicated web router must serialize direct video filters and client context");
  const diagnosticUrl = webShortVideoRouteUrl(stats, { initialParams: new URLSearchParams("perf=1"), hash: "" });
  assert.equal(diagnosticUrl, "/short-videos/stats/likes?perf=1", "the dedicated web router must preserve opt-in performance capture across history updates and defensive reloads");
  const bannedAuthors = webShortVideoRouteFromUrl("http://127.0.0.1/short-videos?source=authors&account=banned&q=okaymm");
  assert.equal(bannedAuthors.shortVideoAuthorAccountStatus, "banned", "the author index route must parse the banned-account filter");
  assert.equal(
    webShortVideoRouteUrl(bannedAuthors, { initialParams: new URLSearchParams(), hash: "" }),
    "/short-videos?q=okaymm&account=banned&source=authors",
    "the banned-account author search must keep a stable shareable URL"
  );
  const collection = webShortVideoRouteFromUrl("http://127.0.0.1/short-videos/collections/svc_fixture/videos/fixture-video-1#saved");
  assert.deepEqual(
    { mode: collection.shortVideoMode, collectionId: collection.shortVideoCollectionId, videoId: collection.shortVideoId },
    { mode: "collection", collectionId: "svc_fixture", videoId: "fixture-video-1" },
    "the dedicated web router must parse nested collection playback routes"
  );
  assert.equal(
    webShortVideoRouteUrl(collection, { initialParams: new URLSearchParams(), hash: "#saved" }),
    "/short-videos/collections/svc_fixture/videos/fixture-video-1#saved",
    "collection playback routes must preserve stable history and hash state"
  );
  const reservedVideo = webShortVideoRouteFromUrl("http://127.0.0.1/short-videos/videos/collections");
  assert.deepEqual(
    { mode: reservedVideo.shortVideoMode, videoId: reservedVideo.shortVideoId, collectionId: reservedVideo.shortVideoCollectionId },
    { mode: "feed", videoId: "collections", collectionId: "" },
    "the explicit detail namespace must keep a video named collections distinct from the collection index"
  );
  assert.equal(
    webShortVideoRouteUrl(normalizeWebShortVideoRoute({ view: "shortVideos", shortVideoId: "collections" }), { initialParams: new URLSearchParams(), hash: "" }),
    "/short-videos/videos/collections",
    "reserved video IDs must serialize through the explicit detail namespace"
  );
  assert.equal(shortVideoDetailApiPath("collections"), "/api/short-videos/videos/collections", "reserved video IDs must use the non-conflicting detail API alias");
  assert.equal(shortVideoDetailApiPath("summary"), "/api/short-videos/videos/summary", "reserved API resource names must use the explicit video detail alias");
  assert.equal(shortVideoDetailApiPath("fixture-video"), "/api/short-videos/fixture-video", "ordinary video IDs must preserve the legacy detail API");
  assert.equal(shortVideoDeleteApiPath("fixture-video"), "/api/short-videos/videos/fixture-video", "deletion must always use the explicit video detail alias");
  assert(SHORT_VIDEO_RESERVED_DETAIL_SEGMENT_NAMES.includes("delete-jobs"));
  for (const name of SHORT_VIDEO_RESERVED_DETAIL_SEGMENT_NAMES) {
    assert.equal(shortVideoDetailApiPath(name), `/api/short-videos/videos/${name}`, "server resource names must use the explicit detail namespace");
  }
  assert.equal(shortVideoDeleteApiPath("collections"), "/api/short-videos/videos/collections", "reserved deletion IDs must remain unambiguous");
}

async function verifyAndroidStructure() {
  // The JVM tests exercise the state machines separately. Keep only their Android
  // transport, result and lifecycle connections that the standalone classes cannot observe.
  const androidApiSource = readNormalized(path.join(moduleDir, "api.js"));
  const androidTransportSource = readNormalized(path.join(root, "android-client", "www", "js", "api.js"));
  const androidPlayerPluginSource = readNormalized(path.join(root, "android-client", "android", "app", "src", "main", "java", "local", "fanhao", "library", "FanHaoPlayerPlugin.java"));
  const androidNativePlayerSource = readNormalized(path.join(root, "android-client", "android", "app", "src", "main", "java", "local", "fanhao", "library", "NativeShortVideoActivity.java"));
  const androidNativeCommentsSource = readNormalized(path.join(root, "android-client", "android", "app", "src", "main", "java", "local", "fanhao", "library", "NativeShortVideoCommentsController.java"));
  const androidNativeDeleteTransportSource = readNormalized(path.join(root, "android-client", "android", "app", "src", "main", "java", "local", "fanhao", "library", "NativeShortVideoDeleteTransport.java"));
  assert(androidApiSource.includes("fetchJson") && androidTransportSource.includes('"X-FanHao-Client": "android"') && androidTransportSource.includes("JSON.stringify(requestOptions.body)"), "Android short-video requests must keep the authenticated WebView transport");
  assert(androidNativePlayerSource.match(/NativeShortVideoHttpResponse\.readUtf8\(connection, status >= 200 && status < 300\)/g)?.length === 1 && androidNativeDeleteTransportSource.includes("NativeShortVideoHttpResponse.readUtf8(connection, status >= 200 && status < 300)") && !androidNativePlayerSource.includes("readConnectionBody") && !androidNativeDeleteTransportSource.includes("readConnectionBody") && androidNativeCommentsSource.includes("NativeShortVideoHttpResponse.readUtf8(connection, status >= 200 && status < 300)") && !androidNativeCommentsSource.includes("readConnectionBody"), "Android native mutation and comment JSON must share bounded success and error response decoding across their controller transports");
  assert(androidPlayerPluginSource.includes('startActivityForResult(call, intent, "playShortFeedResult")') && androidPlayerPluginSource.includes("@ActivityCallback") && androidPlayerPluginSource.includes("resultCode == Activity.RESULT_OK && data != null") && androidPlayerPluginSource.includes('shortFeedResult(expectedBase, activityResult == null ? Activity.RESULT_CANCELED : activityResult.getResultCode(), data)'), "Android short-video bridge must keep its Plugin Promise pending until the native Activity returns through its guarded result helper");
  assert(androidPlayerPluginSource.includes("expectedBase.length() > 0 && expectedBase.equals(returnedBase)") && androidPlayerPluginSource.includes('result.put("snapshots", snapshots)') && androidPlayerPluginSource.includes('result.put("canceled", !completed)'), "Android short-video results must fail closed to an empty snapshot array for canceled, missing, malformed, invalid-base, or cross-server Activity results");
  assert(androidNativePlayerSource.match(/acknowledgedActionResult\.accept\(/g)?.length === 1 && androidNativePlayerSource.includes("if (!completion.accepted) return;\n    applyServerActionSnapshot") && !androidNativePlayerSource.includes("acknowledgedActionResult.accept(videoId, item.currentActionSnapshot"), "only a completion accepted by the server action state machine may enter the Activity result");
  assert(androidNativePlayerSource.includes("finishWithActionResult()") && androidNativePlayerSource.includes("Intent result = acknowledgedActionResult.intent(") && androidNativePlayerSource.includes("setResult(RESULT_OK, result);"), "normal native-feed exits must return an empty or acknowledged action result without reloading the WebView");
  assert(androidNativePlayerSource.includes("NativeShortVideoActionState") && androidNativePlayerSource.includes('payload.put("active", mutation.active)') && androidNativePlayerSource.includes("completeFailure(mutation)") && !androidNativePlayerSource.includes("item.likes + (!item.libraryLiked"), "Android action mutations must send explicit active values and roll back through the generation state machine without double-counting metrics");

  const { createShortVideoViews } = await import("../android-client/www/modules/short-videos/index.js");
  const views = createShortVideoViews({
    els: {},
    getActiveUrl: () => "http://127.0.0.1:29998",
    goBack() {},
    setActiveBottom() {},
    showView() {}
  });
  assert.equal(views.getSearchState().authorAccountStatus, "all", "Android short-video state must initialize account status independently from following filters");
}

async function verifyWebCollectionRetry() {
  const api = createApiClient();
  const originalFetch = globalThis.fetch;
  try {
    for (const [status, payload, retry] of [
      [503, { error: "busy", retryable: true }, true],
      [503, { retryable: false }, false],
      [503, { retryable: "true" }, false],
      [503, null, false],
      [500, { retryable: true }, false]
    ]) {
      let attempts = 0;
      globalThis.fetch = async () => ++attempts === 1
        ? Response.json(payload, { status })
        : Response.json({ collections: [] });
      const read = retryShortVideoCollectionRequest(() => api("/api/short-videos/collections"), { delaysMs: [0] });
      if (retry) assert.deepEqual(await read, { collections: [] });
      else await assert.rejects(read, { status, retryable: false });
      assert.equal(attempts, retry ? 2 : 1, "only a 503 with an explicit boolean retry hint can repeat a collection read");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function verifyWebDedicatedEntry() {
  const shortVideoRuntimeSource = readNormalized(path.join(root, "src", "modules", "short-videos", "server", "runtime.js"));
  const shortVideoListWorkerSource = readNormalized(path.join(root, "src", "modules", "short-videos", "server", "list-worker.js"));
  const launcherSource = readNormalized(path.join(root, "start-fanhao.ps1"));

  // Cross-process contracts not exercised by the browser and isolated worker fixtures.
  assert(launcherSource.includes('$ShortVideoBuildScript = Join-Path $ProjectDir "tools\\build_short_video_web.mjs"') && launcherSource.includes("& node $ShortVideoBuildScript"), "the primary launcher must rebuild the production short-video bundle before serving it");
  assert(!shortVideoRuntimeSource.includes("copyFileSync") && !shortVideoRuntimeSource.includes("fs.promises.copyFile") && shortVideoRuntimeSource.includes("copyVideoStartupToSharedCache"), "short-video playback may cache only the bounded startup prefix, never a hidden full-video copy");
  assert(shortVideoRuntimeSource.includes('child.kill("SIGKILL")') && shortVideoRuntimeSource.includes("job.stoppedByUser = true") && shortVideoRuntimeSource.includes("function stopSmoothVideoQueue"), "tracked FFmpeg processes may be killed only by an explicit user stop or runtime shutdown, never by ordinary playback");
  assert(shortVideoRuntimeSource.includes("createSmoothVideoInputAlias(job.file.path)") && shortVideoRuntimeSource.includes("fs.promises.link(resolvedSource, aliasPath)") && shortVideoRuntimeSource.includes("cleanupSmoothVideoInputAlias(inputAlias)"), "Windows FFmpeg jobs must use and clean up a short same-volume hard link when the real Unicode source path exceeds the legacy path limit");
  assert(shortVideoListWorkerSource.includes("new DatabaseSync(workerData.dbPath, { readOnly: true })")
    && shortVideoListWorkerSource.includes("PRAGMA query_only = ON"), "the list worker must not write to the catalog");
  assert(shortVideoRuntimeSource.includes("skipStartupMaintenance: true") && shortVideoRuntimeSource.includes("store.prepareSchema();") && !shortVideoRuntimeSource.includes("store.warm();"), "the HTTP runtime must run only the required writable schema preflight and must not prewarm the multi-gigabyte catalog or stats worker");
}

if (!webOnly) await verifyAndroidShortVideoCacheIdentity();
verifyWebDedicatedEntry();
await verifyWebCollectionRetry();
verifyWebShortVideoRouter();
verifyWebAuthorRouteLifecycle();
await verifyWebShortVideoLoadContract();
await verifyWebAuthorCollectorPollLifecycle();
if (webOnly) {
  console.log("short-video-web-structure: routing, author lifecycle, loading and collection retries verified");
} else {
  await verifyNativeFeedContract();
  await verifyNativeFeedActionResults();
  await verifyAndroidAuthorAccountRoutes();
  const { createShortVideoListController } = await import("../android-client/www/modules/short-videos/list/controller.js");
  await verifyAndroidAuthorAccountRequests(createShortVideoListController);
  await verifyAndroidSearchHintRequests(createShortVideoListController);
  await verifyAndroidStructure();
  console.log("short-video-client: routing, native handoff, action results and list requests verified");
}
await import("./verify_short_video_delete_clients.mjs");
