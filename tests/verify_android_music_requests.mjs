import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { setAccountOwner } from "../android-client/www/js/account-owner.js";
import { createMusicListRequestBuilder } from "../android-client/www/modules/music/music-list-request.js";
import { createMusicListPagination } from "../android-client/www/modules/music/music-list-pagination.js";

const source = fs.readFileSync(new URL("../android-client/www/modules/music/music-views.js", import.meta.url), "utf8");

test("all music list transitions cancel pending pagination before changing list state or awaiting requests", () => {
  for (const name of ["renderMusicList", "loadMusic", "refreshMountedSearchResults", "focusSearchDiscoveryScope", "switchSearchScope", "updateListParams", "deactivate"]) {
    const body = new RegExp(`(?:async )?function ${name}\\([^\\n]*\\) \\{([\\s\\S]*?)\\r?\\n  \\}`).exec(source)?.[1];
    assert(body, `${name} must exist`);
    const cancel = body.indexOf("cancelMusicPagination();");
    assert(cancel >= 0, `${name} must cancel pending pagination`);
    // Focus-intent setup may precede cancellation; list mutations and work may not.
    const beforeCancel = body.slice(0, cancel);
    assert.doesNotMatch(beforeCancel, /\bstate(?:\.[\w$]+|\[[^\]]+\])+\s*(?:=(?!=)|\+\+|--|[+*/-]=)|\bmoduleActive\s*=(?!=)|\bawait\b|\b(?:fetchJson|postJson|putJson|deleteJson|renderShell|refreshMountedSearchUi|showView)\s*\(/,
      `${name} must cancel pagination before changing the list or starting asynchronous work`);
  }
  assert.match(source, /cancelPending: cancelMusicPagination, loadMoreTracks \} = createMusicListPagination\(/);
  assert.match(source, /isActive: \(\) => moduleActive/);
});

function createFixture(overrides = {}, reply) {
  const first = { id: "first" };
  const state = {
    mode: "library", query: "", searchScope: "all", sort: "updated",
    artistSort: "count", albumSort: "updated", smartId: "",
    data: { tracks: [first], rawTracks: [first], rawLoaded: 1, total: 3 },
    queue: [first], summary: { marker: "initial" },
    hasMore: true, loading: false, loadingMore: false,
    ...overrides
  };
  const requests = [];
  let activeUrl = "http://music-a.test";
  let active = true;
  let renders = 0;
  const { musicListQuery } = createMusicListRequestBuilder({
    autoCollectionLimit: 300, defaultLimit: 80, defaultSort: "updated", state
  });
  const pagination = createMusicListPagination({
    state,
    getActiveUrl: () => activeUrl,
    isActive: () => active,
    musicListQuery,
    render: () => { renders += 1; },
    collapseDuplicateTracks: (tracks) => Array.from(new Map(tracks.map((track) => [track.id, track])).values()),
    fetchJson(url, path, options) {
      return new Promise((resolve, reject) => {
        // Intentionally ignore abort: a completed body/native bridge may still settle.
        requests.push({ url, path, options, resolve, reject });
        if (reply) resolve(reply(requests.length - 1));
      });
    }
  });
  return {
    state, requests, ...pagination,
    get renders() { return renders; },
    setActive(value) { active = value; },
    setUrl(value) { activeUrl = value; }
  };
}

function stalePage() {
  return { tracks: [{ id: "stale" }], artists: [{ id: "stale-artist" }], albums: [{ id: "stale-album" }], summary: { marker: "stale" }, hasMore: false };
}

for (const mode of ["library", "artists", "albums", "smart"]) {
  test(`${mode}: current pages append with correct endpoint and offset`, async () => {
    const key = mode === "artists" ? "artists" : mode === "albums" ? "albums" : "tracks";
    const fixture = createFixture({ mode, ...(key !== "tracks" ? { data: { [key]: [{ id: "first" }] } } : {}) });
    const pending = fixture.loadMoreTracks();
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.state.loadingMore, true);
    const request = fixture.requests[0];
    assert.equal(new URL(request.path, request.url).pathname, `/api/music/${key}`);
    assert.equal(new URL(request.path, request.url).searchParams.get("offset"), "1");
    request.resolve({ [key]: [{ id: "second" }], summary: { marker: "next" }, hasMore: false });
    await pending;
    assert.deepEqual(fixture.state.data[key].map((item) => item.id), ["first", "second"]);
    assert.equal(fixture.state.loadingMore, false);
    assert.equal(fixture.state.hasMore, false);
    assert.equal(fixture.state.summary.marker, "next");
    if (key === "tracks") assert.equal(fixture.state.queue, fixture.state.data.tracks);
  });
}

function smartPage(revision, offset, ids, hasMore = false) {
  return { tracks: ids.map(id => ({ id })), offset, hasMore, catalogueRevision: revision, smartPlaylist: { id: "favorites" } };
}

function smartFixture(reply, options = {}) {
  return createFixture({ mode: "smart", smartId: "favorites", collectionQuery: "",
    data: smartPage("A", 0, ["old"], true), ...options }, reply);
}

test("smart page drift retries the complete prefix and preserves an active queue", async () => {
  const pages = [smartPage("B", 1, ["old"]), smartPage("B", 0, ["discard"], true),
    smartPage("C", 1, ["changed"]), smartPage("C", 0, ["promoted", "old"], true), smartPage("C", 2, ["last"])];
  const current = { id: "playing" };
  const f = smartFixture(i => pages[i], { current, playing: true });
  const queue = f.state.queue;
  await f.loadMoreTracks();
  assert.deepEqual(f.requests.map(r => new URL(r.path, r.url).searchParams.get("offset")), ["1", "0", "1", "0", "2"]);
  assert.deepEqual(f.state.data.tracks.map(row => row.id), ["promoted", "old", "last"]);
  assert.equal(f.state.data.catalogueRevision, "C");
  assert.equal(f.state.data.rawLoaded, 3);
  assert.equal(f.state.hasMore, false);
  assert.equal(f.state.current, current);
  assert.equal(f.state.queue, queue);
});

test("smart search replays its original query across old and new catalogue versions", async () => {
  const legacy = (offset, ids, hasMore) => ({ ...smartPage(undefined, offset, ids, hasMore), summary: { scannedAt: "legacy" } });
  for (const upgrade of [true, false]) {
    const before = upgrade ? legacy(0, ["old"], true) : smartPage("A", 0, ["old"], true);
    const page = upgrade ? (offset, ids) => ({ ...smartPage("B", offset, ids), query: "a+b", smartId: "favorites" }) : legacy;
    const f = smartFixture(i => i ? page(0, ["new"]) : page(1, []), { data: before, collectionQuery: "a+b" });
    const queue = f.state.queue;
    await f.loadMoreTracks();
    assert.deepEqual(f.requests.map(r => {
      const params = new URL(r.path, r.url).searchParams;
      return [params.get("smart"), params.get("q"), params.get("offset")];
    }), [["favorites", "a+b", "1"], ["favorites", "a+b", "0"]]);
    assert.deepEqual(f.state.data.tracks, [{ id: "new" }]);
    assert.equal(f.state.queue, queue);
  }
});

test("a smart continuation or replay cannot publish a mismatched playlist, query or offset", async () => {
  for (const [step, invalid] of [[0, { smartPlaylist: null }], [1, { smartPlaylist: { id: "recent" } }],
    [2, { smartId: "recent" }], [2, { query: "different" }], [2, { query: null }], [2, { offset: 0 }]]) {
    const pages = [smartPage("B", 1, []), smartPage("B", 0, ["new"], true), smartPage("B", 1, ["last"])];
    Object.assign(pages[step], invalid);
    const f = smartFixture(i => pages[i], { collectionQuery: "exact" });
    const { data, summary, queue } = f.state;
    await assert.rejects(f.loadMoreTracks(), /智能歌单/);
    assert.equal(f.requests.length, step + 1);
    assert.equal(f.state.data, data);
    assert.equal(f.state.queue, queue);
    assert.equal(f.state.summary, summary);
    assert.equal(f.state.loadingMoreFailed, true);
    assert.equal(f.state.loadingMore, false);
  }
});

test("retiring a smart replay during the last read preserves the original list", async () => {
  for (const change of [f => { f.state.collectionQuery = "new"; }, f => { f.state.smartId = "recent"; },
    () => setAccountOwner("http://smart-retired.test", "pending", { force: true })]) {
    const f = smartFixture(i => {
      if (i === 2) change(f);
      return i === 1 ? smartPage("B", 0, ["new"], true) : smartPage("B", 1, ["last"]);
    }, { collectionQuery: "old" });
    f.setUrl("http://smart-retired.test");
    const { data, queue } = f.state;
    await f.loadMoreTracks();
    assert.equal(f.requests.length, 3);
    assert.equal(f.state.data, data);
    assert.equal(f.state.queue, queue);
    assert.equal(f.state.loadingMore, false);
    assert.equal(f.state.loadingMoreFailed, false);
  }
});

test("search pagination uses raw offset and keeps the playback queue", async () => {
  const fixture = createFixture({ query: "same", data: { tracks: [{ id: "first" }], rawTracks: [{ id: "first" }, { id: "first" }], rawLoaded: 2 } });
  const queue = fixture.state.queue;
  const pending = fixture.loadMoreTracks();
  const request = fixture.requests[0];
  assert.equal(new URL(request.path, request.url).searchParams.get("offset"), "2");
  request.resolve({ tracks: [{ id: "first" }, { id: "second" }], hasMore: false });
  await pending;
  assert.deepEqual(fixture.state.data.tracks.map((track) => track.id), ["first", "second"]);
  assert.equal(fixture.state.data.rawLoaded, 4);
  assert.equal(fixture.state.queue, queue);
});

for (const transition of ["mode", "query", "server", "replacement", "deactivate"]) {
  test(`late page cannot mutate a list after ${transition} changes`, async () => {
    const fixture = createFixture();
    const pending = fixture.loadMoreTracks();
    if (transition === "mode") fixture.state.mode = "albums";
    if (transition === "query") fixture.state.query = "new search";
    if (transition === "server") fixture.setUrl("http://music-b.test");
    if (transition === "replacement") fixture.state.data = { tracks: [{ id: "new-first" }], rawLoaded: 1 };
    if (transition === "deactivate") fixture.setActive(false);
    const data = fixture.state.data;
    const queue = fixture.state.queue;
    const summary = fixture.state.summary;
    const renders = fixture.renders;
    fixture.requests[0].resolve(stalePage());
    await pending;
    assert.equal(fixture.state.data, data, "stale response must preserve the current data object");
    assert.equal(fixture.state.queue, queue, "stale response must not change the playback queue");
    assert.equal(fixture.state.summary, summary, "stale response must not change summary");
    assert.equal(fixture.state.hasMore, true, "stale response must not change hasMore");
    assert.equal(fixture.renders, renders, "stale response must not render into the active view");
    assert.equal(fixture.state.loadingMore, false);
  });
}

test("cancel frees a new page immediately and old finally does not clear its busy state", async () => {
  const fixture = createFixture();
  const old = fixture.loadMoreTracks();
  fixture.cancelPending();
  assert.equal(fixture.state.loadingMore, false, "cancel must immediately release loadingMore");
  assert.equal(fixture.requests[0].options.signal?.aborted, true, "cancel must abort transport");
  fixture.state.data = { tracks: [{ id: "new-first" }], rawTracks: [{ id: "new-first" }], rawLoaded: 1 };
  const current = fixture.loadMoreTracks();
  assert.equal(fixture.requests.length, 2);
  const renders = fixture.renders;
  fixture.requests[0].resolve(stalePage());
  await old;
  assert.equal(fixture.state.loadingMore, true, "old finally must not clear a newer page's loading flag");
  assert.equal(fixture.renders, renders);
  fixture.requests[1].resolve({ tracks: [{ id: "new-second" }], hasMore: false });
  await current;
  assert.deepEqual(fixture.state.data.tracks.map((track) => track.id), ["new-first", "new-second"]);
  assert.equal(fixture.state.loadingMore, false);
});

for (const [field, value, initial] of [
  ["sort", "title", {}],
  ["favorite", true, {}],
  ["artistId", "new-artist", {}],
  ["albumId", "new-album", {}],
  ["genre", "rock", {}],
  ["language", "中文", {}],
  ["smartId", "recent", { mode: "smart" }],
  ["artistSort", "name", { mode: "artists", data: { artists: [{ id: "first" }] } }],
  ["albumSort", "title", { mode: "albums", data: { albums: [{ id: "first" }] } }],
  ["searchScope", "lyrics", { query: "song" }],
  ["searchFavorite", true, { query: "song" }],
  ["searchLyrics", true, { query: "song" }],
  ["searchMinRating", 4, { query: "song" }],
  ["searchQuality", "lossless", { query: "song" }]
]) {
  test(`changing ${field} invalidates the page snapshot`, async () => {
    const fixture = createFixture(initial);
    const pending = fixture.loadMoreTracks();
    const data = fixture.state.data;
    fixture.state[field] = value;
    fixture.requests[0].resolve(stalePage());
    await pending;
    assert.equal(fixture.state.data, data);
    assert.equal(fixture.state.summary.marker, "initial");
    assert.equal(fixture.state.hasMore, true);
    assert.equal(fixture.renders, 1);
  });
}

test("returning to the same list does not revive a cancelled request", async () => {
  const fixture = createFixture();
  const data = fixture.state.data;
  const pending = fixture.loadMoreTracks();
  fixture.cancelPending();
  fixture.state.query = "another query";
  fixture.cancelPending();
  fixture.state.query = "";
  fixture.requests[0].resolve(stalePage());
  await pending;
  assert.equal(fixture.state.data, data);
  assert.equal(fixture.state.summary.marker, "initial");
  assert.equal(fixture.renders, 1);
});

test("an aborted rejection cannot fail or repaint a newer page", async () => {
  const fixture = createFixture();
  const old = fixture.loadMoreTracks();
  fixture.cancelPending();
  const current = fixture.loadMoreTracks();
  const renders = fixture.renders;
  fixture.requests[0].reject(new Error("aborted request"));
  await assert.doesNotReject(old);
  assert.equal(fixture.state.loadingMore, true);
  assert.equal(fixture.renders, renders);
  fixture.requests[1].resolve({ tracks: [{ id: "second" }], hasMore: false });
  await current;
  assert.equal(fixture.state.loadingMore, false);
});

for (const [name, overrides] of [
  ["the first page is loading", { loading: true }],
  ["a page is already loading", { loadingMore: true }],
  ["the last page was reached", { hasMore: false }],
  ["no first page is loaded", { data: null }],
  ["a smart search has no playlist identity", { mode: "smart", collectionQuery: "song" }],
  ["the list does not paginate", { mode: "history" }]
]) {
  test(`paging is blocked while ${name}`, async () => {
    const fixture = createFixture(overrides);
    const pending = fixture.loadMoreTracks();
    fixture.requests[0]?.resolve(stalePage());
    await pending;
    assert.equal(fixture.requests.length, 0);
    assert.equal(fixture.renders, 0);
  });
}

test("an inactive module cannot start a page request", async () => {
  const fixture = createFixture();
  fixture.setActive(false);
  await fixture.loadMoreTracks();
  assert.equal(fixture.requests.length, 0);
});

test("repeated taps coalesce while the page is in flight", async () => {
  const fixture = createFixture();
  const first = fixture.loadMoreTracks();
  await fixture.loadMoreTracks();
  assert.equal(fixture.requests.length, 1);
  fixture.requests[0].resolve({ tracks: [{ id: "second" }], hasMore: false });
  await first;
  assert.equal(fixture.state.data.tracks.length, 2);
});

test("a current failure releases paging and remains retryable", async () => {
  const fixture = createFixture();
  const pending = fixture.loadMoreTracks();
  fixture.requests[0].reject(new Error("offline"));
  await assert.rejects(pending, /offline/);
  assert.equal(fixture.state.loadingMore, false);
  assert.equal(fixture.state.hasMore, true);
  const retry = fixture.loadMoreTracks();
  assert.equal(fixture.requests.length, 2);
  fixture.requests[1].resolve({ tracks: [{ id: "second" }], hasMore: false });
  await retry;
  assert.equal(fixture.state.data.tracks.length, 2);
});
