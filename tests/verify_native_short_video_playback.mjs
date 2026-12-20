import assert from "node:assert/strict";
import { createShortVideoNativeFeed } from "../android-client/www/modules/short-videos/player/native-feed.js";

async function captureNativeFeedUrls() {
  const base = "http://127.0.0.1:29998";
  const selected = {
    id: "selected", streamUrl: "/media/short-video/selected", mobileStreamUrl: "/media/short-video-smooth/selected",
    author: { name: "Fixture author" }, actions: { liked: true }, stats: { likes: 17 }
  };
  const listState = {
    query: "A+B & C", author: "author-fixture", sort: "likes",
    data: { hasMore: true, videos: [{ id: "unplayable" }, selected, { id: "next", streamUrl: "/media/short-video/next" }] }
  };
  const calls = [], originalWindow = globalThis.window;
  globalThis.window = { Capacitor: { Plugins: { FanHaoPlayer: { playShortFeed(payload) { calls.push(payload); } } } } };
  try {
    const feed = createShortVideoNativeFeed({
      listState, getActiveUrl: () => base, shortVideoApiSource: () => "liked", shortVideoToast: assert.fail
    });
    assert.equal(await feed.openNativeShortVideoFeed(selected), true);
    assert.equal(await feed.openNativeShortVideoFeed(selected, {
      videos: listState.data.videos, hasMore: true, query: "", author: "author-entry",
      sort: "published", source: "all", openAuthorPanel: true
    }), true);
    assert.equal(calls.length, 2);
    const [standard, author] = calls;
    const generated = new URL(standard.feedUrl);
    assert.equal(generated.origin, base);
    assert.equal(generated.pathname, "/api/short-videos");
    assert.deepEqual(Object.fromEntries(generated.searchParams), {
      q: "A+B & C", author: "author-fixture", source: "liked", sort: "likes", facets: "0", stats: "0", users: "0"
    });
    const authorFeed = new URL(author.feedUrl);
    assert.equal(authorFeed.pathname, "/api/short-videos");
    assert.deepEqual(Object.fromEntries(authorFeed.searchParams), {
      author: "author-entry", source: "all", sort: "published", facets: "0", stats: "0", users: "0"
    });
    assert.equal(author.openAuthorPanel, true);
    const { startId, startIndex, nextOffset, hasMore } = standard;
    assert.deepEqual({ startId, startIndex, nextOffset, hasMore }, {
      startId: "selected", startIndex: 0, nextOffset: 3, hasMore: true
    });
    const seed = JSON.parse(standard.videos);
    assert.deepEqual(seed.videos.map(item => item.id), ["selected", "next"]);
    assert.equal(seed.videos[0].streamUrl, selected.mobileStreamUrl);
    assert.equal(seed.videos[0].stats.likes, selected.stats.likes);
    assert.equal(seed.videos[0].actions.liked, true);
    assert.equal(seed.videos[0].author.name, selected.author.name);
    assert.deepEqual(JSON.parse(author.videos), seed);

    const videos = Array.from({ length: 1440 }, (_, index) => ({
      id: `video-${index}`, streamUrl: "/media/synthetic.mp4"
    }));
    videos.at(-1).streamUrl = "";
    listState.data.videos = videos;
    assert.equal(await feed.openNativeShortVideoFeed(videos[1420]), true);
    const tail = calls.at(-1);
    assert.equal(tail.nextOffset, 1439);
    assert.equal(tail.hasMore, true);
    assert.equal(tail.startIndex, 20);
    assert.deepEqual(JSON.parse(tail.videos).videos.map(({ id }) => id),
      Array.from({ length: 39 }, (_, index) => `video-${1400 + index}`));

    assert.equal(await feed.openNativeShortVideoFeed(videos[0]), true);
    assert.equal(calls.at(-1).nextOffset, 31);
    assert.equal(JSON.parse(calls.at(-1).videos).videos.length, 31);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
}

await captureNativeFeedUrls();
