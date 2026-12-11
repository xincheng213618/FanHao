import { DEFAULT_SORT } from "../shared.js";
import { clearCachedJsonByPrefix } from "../../../js/cache.js?v=assets-c4f42b9a8348";
import { stringifyNativeShortVideoFeed } from "./native-feed-contract.js?v=assets-c4f42b9a8348";

const MAX_ACTION_RESULT_SNAPSHOTS = 512;
const MAX_ACTION_RESULT_VIDEO_ID_CHARS = 512;
const FEED_ITEMS_BEFORE_SELECTION = 20;
const FEED_ITEMS_FROM_SELECTION = 31;

export function createShortVideoNativeFeed(context = {}) {
  const { getActiveUrl, listState } = context;
  const refreshVideoCards = (...args) => context.refreshVideoCards?.(...args);
  const cancelShortVideoNativeOpen = (...args) => context.cancelShortVideoNativeOpen?.(...args);
  const shortVideoApiSource = (...args) => context.shortVideoApiSource(...args);
  const listFeedNextOffset = (...args) => context.listFeedNextOffset?.(...args);
  const shortVideoToast = (...args) => context.shortVideoToast(...args);

  // This module lives for the WebView lifetime. A restored player has no old
  // JavaScript Promise, so its acknowledged actions return through a retained event.
  const restoredPlugin = nativePlayerPlugin();
  if (typeof restoredPlugin?.addListener === "function") {
    try {
      const registration = restoredPlugin.addListener("shortFeedRestored", (result) => {
        if (result?.opened !== true || result?.canceled !== false) return;
        const launchServerBase = normalizeServerBase(result?.serverBase);
        if (!launchServerBase) return;
        applyNativeActionResult(result, launchServerBase).catch(() => {});
      });
      registration?.catch?.(() => {});
    } catch {
      // A missing native listener must not prevent an ordinary user launch.
    }
  }

  async function applyNativeActionResult(result, launchServerBase, options = {}) {
    const resultServerBase = normalizeServerBase(result?.serverBase);
    const snapshots = normalizeActionSnapshots(result?.snapshots);
    if (launchServerBase && resultServerBase === launchServerBase && snapshots.length) {
      if (normalizeServerBase(getActiveUrl()) === launchServerBase) {
        const changedVideos = new Map();
        mergeActionSnapshots(listState.data?.videos, snapshots, changedVideos);
        mergeActionSnapshots(options.videos, snapshots, changedVideos);
        if (changedVideos.size) refreshVideoCards(changedVideos);
      }
      await clearCachedJsonByPrefix(launchServerBase, "/api/short-videos").catch(() => {});
    }
  }

  async function openNativeShortVideoFeed(video, options = {}) {
    if (options.isCurrent?.() === false) return false;
    cancelShortVideoNativeOpen(options.owner);
    const launchServerBase = normalizeServerBase(options.baseUrl || getActiveUrl());
    if (!launchServerBase || normalizeServerBase(getActiveUrl()) !== launchServerBase || options.isCurrent?.() === false) return false;
    const plugin = nativePlayerPlugin();
    if (!plugin?.playShortFeed || !video?.id) return false;
    if (!isNativePlayableItem(video)) {
      shortVideoToast("这条作品缺少本地媒体，暂时无法打开");
      return true;
    }
    const videos = Array.isArray(options.videos) ? options.videos : (listState.data?.videos || []);
    const playableEntries = videos
      .map((item, apiIndex) => ({ item, apiIndex }))
      .filter(({ item }) => isNativePlayableItem(item));
    const index = playableEntries.findIndex(({ item }) => item === video || item.id === video.id);
    if (index < 0) return false;
    const end = Math.min(playableEntries.length, index + FEED_ITEMS_FROM_SELECTION);
    const start = Math.max(0, index - FEED_ITEMS_BEFORE_SELECTION);
    const feedEntries = playableEntries.slice(start, end);
    const lastEntry = feedEntries.at(-1);
    const listOffset = !Array.isArray(options.videos) && lastEntry
      ? listFeedNextOffset(lastEntry.item, end === playableEntries.length) : undefined;
    const feedUrl = nativeShortVideoFeedUrl(options);
    const payload = stringifyNativeShortVideoFeed(feedEntries.map(({ item }) => item));
    const canContinue = options.allowContinuation !== false;
    const hasMoreAtEnd = canContinue && Boolean((options.hasMore ?? listState.data?.hasMore) || end < playableEntries.length);
    try {
      if (options.isCurrent?.() === false || normalizeServerBase(getActiveUrl()) !== launchServerBase) return false;
      const result = await plugin.playShortFeed({
        baseUrl: launchServerBase,
        feedUrl,
        hasMore: hasMoreAtEnd,
        nextOffset: canContinue ? listOffset ?? (lastEntry ? lastEntry.apiIndex + 1 : videos.length) : 0,
        startIndex: index - start,
        startId: video.id,
        openAuthorPanel: Boolean(options.openAuthorPanel),
        videos: payload
      });
      await applyNativeActionResult(result, launchServerBase, options);
      return true;
    } catch {
      return false;
    }
  }

  function isNativePlayableItem(item) {
    if (String(item?.streamUrl || "").trim()) return true;
    if (String(item?.mediaType || "").toLowerCase() !== "gallery") return false;
    const entries = Array.isArray(item?.galleryItems) && item.galleryItems.length
      ? item.galleryItems
      : item.galleryImages;
    return Array.isArray(entries) && entries.some((entry) => String(entry?.url || "").trim());
  }

  function nativeShortVideoFeedUrl(options = {}) {
    const url = new URL("/api/short-videos", getActiveUrl());
    const query = options.query ?? listState.query;
    const author = options.author ?? listState.author;
    const source = options.source ?? shortVideoApiSource();
    const sort = options.sort ?? listState.sort;
    if (query) url.searchParams.set("q", query);
    if (author && author !== "all") url.searchParams.set("author", author);
    url.searchParams.set("source", source || "all");
    url.searchParams.set("sort", sort || DEFAULT_SORT);
    url.searchParams.set("facets", "0");
    url.searchParams.set("stats", "0");
    url.searchParams.set("users", "0");
    return url.toString();
  }

  function nativePlayerPlugin() {
    return globalThis.window?.Capacitor?.Plugins?.FanHaoPlayer || null;
  }
  return {
    openNativeShortVideoFeed
  };
}

function normalizeActionSnapshots(value) {
  if (!Array.isArray(value) || value.length > MAX_ACTION_RESULT_SNAPSHOTS) return [];
  const snapshots = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const videoId = String(entry?.videoId || "").trim();
    if (!videoId || videoId.length > MAX_ACTION_RESULT_VIDEO_ID_CHARS) return [];
    const snapshot = { videoId };
    if (Object.hasOwn(entry, "liked")) {
      if (typeof entry.liked !== "boolean") return [];
      snapshot.liked = entry.liked;
    }
    if (Object.hasOwn(entry, "collected")) {
      if (typeof entry.collected !== "boolean") return [];
      snapshot.collected = entry.collected;
    }
    for (const key of ["likes", "collects"]) {
      if (!Object.hasOwn(entry, key)) continue;
      if (!Number.isSafeInteger(entry[key]) || entry[key] < 0) return [];
      snapshot[key] = entry[key];
    }
    if (Object.keys(snapshot).length === 1) return [];
    snapshots.push(snapshot);
  }
  return snapshots;
}

function mergeActionSnapshots(videos, snapshots, changedVideos) {
  if (!Array.isArray(videos)) return;
  const byId = new Map(snapshots.map((snapshot) => [snapshot.videoId, snapshot]));
  for (const video of videos) {
    const snapshot = byId.get(String(video?.id || "").trim());
    if (!snapshot || !video) continue;
    if ("liked" in snapshot || "collected" in snapshot) video.actions ||= {};
    if ("liked" in snapshot) video.actions.liked = snapshot.liked;
    if ("collected" in snapshot) video.actions.collected = snapshot.collected;
    if ("likes" in snapshot || "collects" in snapshot) video.stats ||= {};
    if ("likes" in snapshot) video.stats.likes = snapshot.likes;
    if ("collects" in snapshot) video.stats.collects = snapshot.collects;
    changedVideos?.set(snapshot.videoId, video);
  }
}

function normalizeServerBase(value) {
  try {
    const url = new URL(String(value || "").trim());
    return ["http:", "https:"].includes(url.protocol) ? url.origin : "";
  } catch {
    return "";
  }
}
