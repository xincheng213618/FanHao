import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const entryUrl = new URL("../android-client/www/modules/short-videos/index.js", import.meta.url);
const controllerUrl = new URL("../android-client/www/modules/short-videos/list/controller.js", import.meta.url);
const entrySource = (await readFile(entryUrl, "utf8")).replace(/\r\n/g, "\n");
const controllerSource = (await readFile(controllerUrl, "utf8")).replace(/\r\n/g, "\n");
const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
let fixtureId = 0;
let cases = 0;
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const video = (id) => ({ id, streamUrl: `/fixture/${id}.mp4` });
const page = (ids, source = "all", overrides = {}) => ({
  videos: ids.map(video), authors: [], source, total: 20, hasMore: true, ...overrides
});
const importSource = (source, url) => import(`data:text/javascript;base64,${Buffer.from(source.replace(
  /from "(\.\.?\/[^\"]+)"/g, (_match, relative) => `from ${JSON.stringify(new URL(relative, url).href)}`
)).toString("base64")}`);

async function fixture() {
  // Run the actual view factory and its exported deactivate/render methods.
  // The wrapper only captures its private context; API replies and DOM/layout
  // are controlled. No application service, credentials or user media is used.
  const key = `__fanhaoShortVideoListLifecycle${++fixtureId}`;
  const controllerModule = await importSource(controllerSource, controllerUrl);
  const capture = globalThis[key] = { factory: controllerModule.createShortVideoListController, context: null };
  const importLine = /^import \{ createShortVideoListController \} from "[^\"]+";$/m;
  assert(importLine.test(entrySource), "current entry must compose the actual list controller");
  const instrumented = entrySource.replace(importLine, `const createShortVideoListController = context => {
    const capture = globalThis[${JSON.stringify(key)}];
    capture.context = context;
    context.api = capture.api;
    return capture.factory(context);
  };`);
  const module = await importSource(instrumented, entryUrl);
  const requests = [], writes = [], mounts = [];
  let baseUrl = "http://one.fixture:29998", mounted = false;
  globalThis.window = { addEventListener() {} };
  globalThis.document = { querySelector: () => null };
  const els = {
    viewContent: { querySelector: () => mounted ? {} : null, className: "" },
    viewKicker: {}, viewTitle: {}, viewMeta: {}
  };
  capture.api = {
    fetchCached(...args) { const request = { args, ...deferred() }; requests.push(request); return request.promise; },
    fetchCachedRevalidated(...args) { const request = { args, ...deferred() }; requests.push(request); return request.promise; }
  };
  const views = module.createShortVideoViews({ els, getActiveUrl: () => baseUrl, setActiveBottom() {}, showView() {} });
  delete globalThis[key];
  const context = capture.context;
  context.renderListShell = () => {
    mounted = true;
  };
  context.appendListVideos = (rows) => writes.push({ append: rows.map((row) => row.id) });
  context.refreshVideoCards = (videosById) => writes.push({ refresh: [...videosById.keys()] });
  const recordLoadingMore = (...args) => writes.push({ loadingMore: args });
  context.setListLoadingMore = recordLoadingMore;
  context.syncVideoPaging = recordLoadingMore;
  context.setListRefreshing = (...args) => writes.push({ refreshing: args });
  context.shortVideoToast = (message) => writes.push({ toast: message });
  const load = async (source = "all", ids = ["A", "B"], options = {}) => {
    const pending = views.renderList({ source, sort: "published", ...options });
    requests.at(-1).resolve({ data: page(ids, source), revalidation: null });
    await pending;
  };
  const leave = () => { views.deactivate(); mounted = false; };
  return { views, context, state: context.listState, requests, writes, mounts, load, leave,
    setBase(value) { baseUrl = value; }, snapshot: () => ({ data: clone(context.listState.data), writes: clone(writes) }) };
}

function requestedOffset(request) {
  const [baseUrl, route] = request.args;
  return new URL(route, baseUrl).searchParams.get("offset");
}

function captureNativeLaunches() {
  const launches = [];
  globalThis.window.Capacitor = { Plugins: { FanHaoPlayer: {
    async playShortFeed(payload) { launches.push(payload); return { opened: true, canceled: false }; }
  } } };
  return launches;
}

async function verifyOfflineLikedGridRetry() {
  const f = await fixture();
  const cached = page(["offline-first"], "liked", { offset: 0, hasMore: false, offline: true, cacheState: "offline" });
  const opening = f.views.renderList({ source: "liked", sort: "published" });
  f.requests.at(-1).resolve({ data: cached, nonAuthoritative: true, revalidation: null });
  await opening;
  assert.deepEqual(f.state.data.videos.map((row) => row.id), ["offline-first"]);
  const nativeLaunches = captureNativeLaunches();
  assert.equal(await f.context.openShortVideoFromList(f.state.data.videos[0]), true);
  assert.equal(nativeLaunches[0]?.hasMore, false, "an offline prefix cannot authorize native continuation");
  assert.equal(nativeLaunches[0]?.nextOffset, 0, "an offline prefix cannot supply a native offset");

  const failed = f.context.loadList(null, { append: true });
  assert.equal(f.requests.length, 2, "a marked offline false EOF still offers an authoritative first-page retry");
  const firstRetry = f.requests.at(-1);
  assert.equal(requestedOffset(firstRetry) ?? "0", "0");
  assert.equal(firstRetry.args[2].requireAuthoritative, true);
  firstRetry.reject(new Error("still offline"));
  await failed;
  assert.deepEqual(f.state.data.videos.map((row) => row.id), ["offline-first"], "failed retry preserves the visible offline rows");

  const retry = f.context.loadList(null, { append: true });
  assert.equal(f.requests.length, 3);
  const secondRetry = f.requests.at(-1);
  assert.equal(requestedOffset(secondRetry) ?? "0", "0");
  assert.equal(secondRetry.args[2].requireAuthoritative, true);
  secondRetry.resolve(page(["online-first"], "liked", { offset: 0, hasMore: false }));
  await retry;
  assert.deepEqual(f.state.data.videos.map((row) => row.id), ["online-first"], "a successful retry accepts the authoritative prefix");
  cases += 1;
}

try {
  await verifyOfflineLikedGridRetry();
  for (const failure of [false, true]) {
    const f = await fixture(); await f.load();
    const old = f.context.loadList(null, { append: true }), oldRequest = f.requests.at(-1);
    f.setBase("http://two.fixture:29998");
    const before = f.snapshot();
    if (failure) oldRequest.reject(new Error("old server failure"));
    else oldRequest.resolve(page(["old-server-tail"]));
    await old;
    assert.deepEqual(f.snapshot(), before, "old-server success and failure must remain silent");
    f.leave(); await f.load("all", ["new-server"]);
    assert.deepEqual(f.state.data.videos.map((row) => row.id), ["new-server"]);
    cases += 1;
  }
  console.log(`Android short-video list lifecycle verified: ${cases} behavioral cases.`);
} finally {
  globalThis.window = originalWindow;
  globalThis.document = originalDocument;
}
