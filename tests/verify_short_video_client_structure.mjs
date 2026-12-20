import { captureCachedJsonFence, isCachedJsonFenceCurrent } from "../android-client/www/js/cache.js";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SHORT_VIDEO_RESERVED_DETAIL_SEGMENT_NAMES } from "../src/modules/short-videos/server/reserved-routes.js";
import { createApiClient } from "../public/js/api.js";
import { retryShortVideoCollectionRequest } from "../public/modules/short-videos/collection-request.js";
import { normalizeRoute as normalizeWebShortVideoRoute, routeFromUrl as webShortVideoRouteFromUrl, routeUrl as webShortVideoRouteUrl, shortVideoDeleteApiPath, shortVideoDetailApiPath } from "../public/modules/short-videos/router.js";
import { createAuthorCollectorPoll } from "../public/modules/short-videos/author-collector-poll.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webOnly = process.argv.includes("--web-only");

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
  const transcoding = webShortVideoRouteFromUrl("http://127.0.0.1/short-videos/transcoding");
  assert.equal(transcoding.shortVideoMode, "transcoding", "the web router must parse the dedicated transcode management route");
  assert.equal(webShortVideoRouteUrl(transcoding, { initialParams: new URLSearchParams(), hash: "" }), "/short-videos/transcoding", "the transcode management page must keep a stable URL");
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

if (!webOnly) await verifyAndroidShortVideoCacheIdentity();
await verifyWebCollectionRetry();
verifyWebShortVideoRouter();
await verifyWebAuthorCollectorPollLifecycle();
if (webOnly) {
  console.log("short-video-web-structure: API routes, collector cancellation and collection retries verified");
} else {
  await verifyNativeFeedContract();
  await verifyNativeFeedActionResults();
  await verifyAndroidAuthorAccountRoutes();
  console.log("short-video-client: routing, native handoff and action receipts verified");
}
await import("./verify_short_video_delete_clients.mjs");
