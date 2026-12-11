import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createShortVideoWatchWriteController } from "../public/modules/short-videos/watch-write-controller.js";
import { createShortVideoWatchSeekCheckpoint } from "../public/modules/short-videos/watch-seek-checkpoint.js";
import { mergeShortVideoWatchPayload } from "../public/modules/short-videos/watch-write-payload.js";

// Controlled acknowledgements exercise the production queue and page adapters.
// No network, service, account, database or real media is accessed.
const settle = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
const receipt = (id, progressMs, extra = {}) => ({ videoId: id, watch: {
  progressMs, completed: false, completedCount: 0, lastWatchedAt: "2026-10-27T01:00:00.000Z", ...extra
} });
function fixture(options = {}) {
  let time = 1000;
  const entries = new Map(), requests = [], updates = [], errors = [];
  const queue = createShortVideoWatchWriteController({
    entries, now: () => time,
    write(id, payload, requestOptions) {
      return new Promise((resolve, reject) => requests.push({ id, payload, options: requestOptions, resolve, reject }));
    },
    onUpdate: (id, watch, flags) => updates.push({ id, watch: { ...watch }, flags }),
    onError: (error, context) => errors.push({ error, ...context }), ...options
  });
  return { queue, entries, requests, updates, errors, advance: milliseconds => { time += milliseconds; },
    submit: (progressMs, options = {}, id = "A") => queue.submit(id, { progressMs, completed: false, ...options.payload }, options) };
}

for (const progressMs of [NaN, Infinity, -Infinity, -5]) {
  assert.deepEqual(mergeShortVideoWatchPayload(null, { progressMs, completed: false }), { progressMs: 0, completed: false });
}
assert.deepEqual(mergeShortVideoWatchPayload({ completed: true }, { progressMs: 0, completed: false }),
  { progressMs: 0, completed: true }, "a backward seek to zero retains completion");

{
  let now = 1000, raw = "";
  let account = { owner: "first-account", revision: "1" };
  const storage = { getItem: () => raw, setItem: (_, value) => { raw = value; } };
  const options = { getAccount: () => account, getStorage: () => storage, now: () => now };
  const seekCheckpoints = createShortVideoWatchSeekCheckpoint(options);
  const f = fixture({ seekCheckpoints });
  f.submit(1000, { force: true });
  f.submit(1700, { force: true, exact: true });
  const readFromReload = () => createShortVideoWatchSeekCheckpoint(options).read("A")?.checkpoint.progressMs;
  assert.equal(f.requests.length, 1, "a seek still waits behind the previous write");
  assert.equal(readFromReload(), 1700, "a new document can see a committed seek before its request is dispatched");
  f.requests[0].resolve(receipt("A", 1000));
  await settle();
  assert.equal(readFromReload(), 1700, "a previous request's receipt cannot clear a later seek");
  assert.equal(f.requests[1].payload.progressMs, 1700);
  f.submit(2100, { force: true, exact: true });
  f.requests[1].resolve(receipt("A", 1700));
  await settle();
  assert.equal(readFromReload(), 2100, "an earlier seek receipt cannot clear a newer seek");
  f.requests[2].resolve(receipt("A", 2100));
  await settle();
  assert.equal(readFromReload(), undefined, "a saved seek clears its session checkpoint");
  f.submit(2250, { force: true, exact: true });
  assert.equal(f.requests[3].payload.progressMs, 2250, "even a small deliberate seek bypasses force deduplication");
  account = { owner: "first-account", revision: "2" };
  assert.equal(readFromReload(), undefined, "another account revision cannot load the pending seek");
  account = { owner: "second-account", revision: "1" };
  assert.equal(readFromReload(), undefined, "another account cannot load the pending seek");
  account = { owner: "first-account", revision: "1" };
  now += 6 * 60_000;
  assert.equal(readFromReload(), undefined, "stale pending seeks expire");
}

{
  const legacyKey = JSON.stringify(["shared-session", "1", "legacy"]);
  let raw = JSON.stringify([[legacyKey, { progressMs: 900, savedAt: 1900 }]]);
  const storage = { getItem: () => raw, setItem: (_, value) => { raw = value; } };
  const options = { getAccount: () => ({ owner: "shared-session", revision: "1" }), getStorage: () => storage, now: () => 2000 };
  const restoredDocument = createShortVideoWatchSeekCheckpoint(options);
  const legacy = restoredDocument.read("legacy");
  assert.equal(legacy.checkpoint.progressMs, 900, "pending positions saved by older versions continue to load");
  const old = fixture({ seekCheckpoints: restoredDocument });
  old.submit(1000, { force: true, exact: true });
  old.submit(2000, { force: true, exact: true }, "B");
  old.submit(3000, { force: true, exact: true }, "C");

  const newerDocument = createShortVideoWatchSeekCheckpoint(options);
  const latest = fixture({ seekCheckpoints: newerDocument });
  latest.submit(1500, { force: true, exact: true });
  latest.submit(2000, { force: true, exact: true }, "B");
  latest.submit(4000, { force: true, exact: true }, "D");
  restoredDocument.save("E", 5000);
  for (const request of old.requests) request.resolve(receipt(request.id, request.payload.progressMs));
  await settle();
  restoredDocument.acknowledge(legacy);

  const reload = createShortVideoWatchSeekCheckpoint(options);
  assert.equal(reload.read("A")?.checkpoint.progressMs, 1500, "a restored document's receipt cannot remove a newer seek from the same tab");
  assert.equal(reload.read("B")?.checkpoint.progressMs, 2000, "a separate seek at the same time and position has its own receipt");
  assert.equal(reload.read("C"), null, "an exact acknowledgement still clears its own seek after another document writes");
  assert.equal(reload.read("D")?.checkpoint.progressMs, 4000, "acknowledgement must retain unrelated seeks from the newer document");
  assert.equal(reload.read("E")?.checkpoint.progressMs, 5000, "saving another video from a restored document must merge the shared checkpoints");
  assert.equal(reload.read("legacy"), null, "older checkpoint formats can still be acknowledged");
  assert.equal(restoredDocument.read("A")?.checkpoint.progressMs, 1500, "a restored document reads the latest shared checkpoint");

  for (const request of latest.requests) request.resolve(receipt(request.id, request.payload.progressMs));
  await settle();
  assert.equal(reload.read("A"), null);
  assert.equal(reload.read("B"), null);
  assert.equal(reload.read("D"), null);
  assert.equal(reload.read("E")?.checkpoint.progressMs, 5000);
}

{
  let raw = null;
  const storage = { getItem: () => raw, setItem: (_, value) => { raw = value; } };
  const options = { getAccount: () => ({ owner: "shared-watch-queue", revision: "1" }), getStorage: () => storage };
  const old = fixture({ seekCheckpoints: createShortVideoWatchSeekCheckpoint(options), maxInFlight: 1 });
  old.submit(1000, { force: true }, "blocker");
  old.submit(2000, { force: true });

  const currentSeeks = createShortVideoWatchSeekCheckpoint(options);
  const current = fixture({ seekCheckpoints: currentSeeks });
  current.submit(9000, { force: true, exact: true });
  assert.equal(old.requests.length, 1);
  old.requests[0].resolve(receipt("blocker", 1000));
  await settle();
  assert.equal(old.requests[1].payload.progressMs, 2000);
  old.requests[1].resolve(receipt("A", 2000));
  await settle();
  assert.equal(currentSeeks.read("A")?.checkpoint.progressMs, 9000,
    "an older queued write dispatched after a newer seek cannot clear a checkpoint it did not save");

  const recovered = fixture({ seekCheckpoints: createShortVideoWatchSeekCheckpoint(options) });
  recovered.submit(9000, { force: true });
  recovered.requests[0].resolve(receipt("A", 9000));
  await settle();
  assert.equal(currentSeeks.read("A"), null, "a fresh player that reached the saved position can settle a recovered checkpoint");

  recovered.submit(12000, { force: true });
  recovered.submit(17000, { force: true, exact: true });
  recovered.submit(18000, { force: true });
  recovered.requests[1].resolve(receipt("A", 12000));
  await settle();
  assert.equal(recovered.requests[2].payload.progressMs, 18000);
  assert.equal(currentSeeks.read("A")?.checkpoint.progressMs, 17000);
  recovered.requests[2].resolve(receipt("A", 18000));
  await settle();
  assert.equal(currentSeeks.read("A"), null, "a newer playback sample in the seeking document settles its own checkpoint");

  recovered.submit(24000, { force: true, exact: true });
  recovered.submit(24000, { force: true, exact: true });
  recovered.requests[3].resolve(receipt("A", 24000));
  await settle();
  assert.equal(recovered.requests[4]?.payload.progressMs, 24000, "a repeated explicit seek still gets its own acknowledgement");
  recovered.requests[4].resolve(receipt("A", 24000));
  await settle();
  assert.equal(currentSeeks.read("A"), null);
}

{
  const checkpoint = createShortVideoWatchSeekCheckpoint({ getAccount: () => ({ owner: "memory-only", revision: "1" }),
    getStorage: () => ({ getItem: () => null, setItem: () => { throw new Error("storage unavailable"); } }) });
  checkpoint.save("A", 7000);
  const pending = checkpoint.read("A");
  assert.equal(pending?.checkpoint.progressMs, 7000, "an unavailable storage write keeps the seek in memory");
  checkpoint.acknowledge(pending);
  assert.equal(checkpoint.read("A"), null);
}

{
  const f = fixture();
  f.submit(12000, { force: true });
  assert.equal(f.entries.get("A").lastSavedAt, null, "an attempt is not a successful save");
  f.requests[0].reject(new Error("offline"));
  await settle();
  assert.equal(f.requests.length, 1, "failed writes must not automatically loop");
  assert.equal(f.entries.get("A").lastSavedAt, null);
  f.advance(100);
  f.submit(12100);
  assert.equal(f.requests.length, 1, "routine timeupdates must not retry a sustained failure at media-event frequency");
  f.submit(12000, { force: true });
  assert.equal(f.requests.length, 2, "the same forced position must be retryable immediately after failure");
  f.requests[1].resolve(receipt("A", 12000));
  await settle();
  assert.equal(f.entries.get("A").lastSavedAt, 1100);
  f.submit(12000, { force: true });
  assert.equal(f.requests.length, 2, "a successfully acknowledged duplicate is deduplicated");
  f.submit(12500);
  assert.equal(f.requests.length, 2, "ordinary playback retains the periodic write throttle");
  assert.equal(f.queue.latestWatch("A").progressMs, 12500, "throttled local progress remains available for resume");
  f.advance(4000);
  f.submit(16500);
  assert.equal(f.requests.length, 3);
}

{
  const f = fixture();
  f.submit(1000);
  f.requests[0].reject(new Error("offline"));
  await settle();
  for (let index = 0; index < 15; index++) {
    f.advance(250);
    f.submit(1250 + index * 250);
  }
  assert.equal(f.requests.length, 1);
  f.advance(250);
  f.submit(5000);
  assert.equal(f.requests.length, 2, "a subsequent playback event retries only after the normal save interval");
  assert.equal(f.requests[1].payload.progressMs, 5000);
}

{
  const f = fixture();
  f.submit(60000, { force: true, payload: { completed: true } });
  f.submit(14000, { force: true });
  f.submit(0, { force: true });
  assert.equal(f.requests.length, 1, "same-video requests remain serial");
  assert.equal(f.queue.latestWatch("A").progressMs, 0);
  f.requests[0].resolve(receipt("A", 60000, { completed: true, completedCount: 1 }));
  await settle();
  assert.equal(f.queue.latestWatch("A").progressMs, 0, "an old receipt cannot overwrite the latest backward seek");
  assert.equal(f.updates.at(-1).watch.progressMs, 0);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.requests[1].payload, { progressMs: 0, completed: true });
  f.requests[1].resolve(receipt("A", 0, { completed: true, completedCount: 1 }));
  await settle();
  assert.equal(f.queue.latestWatch("A").progressMs, 0, "a zero acknowledgement stays zero");
  assert.equal(f.queue.stats().dirty, 0);
  assert.equal(f.queue.latestWatch("A", { lastWatchedAt: "2026-10-28T01:00:00.000Z" }), null,
    "a newer external watch record wins over a clean local cache");
}

{
  const f = fixture();
  f.submit(1000);
  f.advance(200);
  f.submit(1200);
  f.requests[0].resolve(receipt("A", 1000));
  await settle();
  assert.equal(f.requests.length, 1, "a fast success does not turn every timeupdate into a new request");
  assert.equal(f.queue.latestWatch("A").progressMs, 1200, "even an unforced local point survives an older acknowledgement");
  f.queue.flush({ keepalive: true });
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].payload.progressMs, 1200, "inactive flush includes the latest throttled point");
}

{
  const f = fixture();
  f.submit(1000);
  f.advance(4500);
  f.submit(9000);
  f.submit(10000);
  f.requests[0].resolve(receipt("A", 1000));
  await settle();
  assert.equal(f.requests.length, 2, "a slow in-flight request coalesces the latest eligible periodic point");
  assert.equal(f.requests[1].payload.progressMs, 10000);
}

{
  const f = fixture();
  f.submit(59000, { force: true });
  f.submit(2000, { force: true });
  f.requests[0].reject(new Error("ambiguous transport failure"));
  await settle();
  assert.equal(f.requests.length, 2, "one newer queued intent may follow a failure");
  assert.equal(f.requests[1].payload.progressMs, 2000);
  f.requests[1].reject(new Error("still offline"));
  await settle();
  assert.equal(f.requests.length, 2, "the newer failure must also stop without a retry timer");
  f.queue.flush();
  assert.equal(f.requests.length, 3, "explicit flush retries the retained inactive intent");
  assert.equal(f.requests[2].payload.progressMs, 2000);
}

{
  const f = fixture();
  f.submit(59000, { force: true });
  f.requests[0].resolve(receipt("A", 59000, { completed: true, completedCount: 1 }));
  await settle();
  assert.equal(f.queue.latestWatch("A").completed, true, "server-derived near-end completion is retained locally");
  f.advance(1000);
  f.submit(2000, { force: true });
  assert.equal(f.requests[1].payload.completed, true);
  f.requests[1].resolve(receipt("other-video", 2000));
  await settle();
  assert.equal(f.errors.at(-1).error.code, "SHORT_VIDEO_WATCH_RECEIPT_INVALID");
  f.submit(2000, { force: true });
  assert.equal(f.requests.length, 3, "an invalid acknowledgement cannot poison duplicate suppression");
}

{
  const f = fixture({ maxEntries: 6, maxInFlight: 2 });
  for (const id of ["A", "B", "C", "D", "E", "F"]) f.submit(2000, { force: true }, id);
  assert.equal(f.requests.length, 2);
  assert.equal(f.queue.stats().size, 6);
  const count = f.updates.length;
  assert.equal(f.submit(2000, { force: true }, "G"), false, "a saturated queue explicitly rejects a new video");
  assert.equal(f.updates.length, count, "capacity rejection must not publish a fake saved/local resume snapshot");
  assert.equal(f.errors.at(-1).error.code, "SHORT_VIDEO_WATCH_QUEUE_FULL");
  assert.equal(f.queue.stats().size, 6, "dirty and in-flight writes are bounded without silent eviction");
  f.requests[0].resolve(receipt("A", 2000));
  await settle();
  assert.equal(f.requests.length, 3, "success releases one ordinary concurrency slot");
  assert.equal(f.submit(2000, { force: true }, "G"), true, "only an acknowledged inactive entry may be evicted");
  assert.equal(f.queue.stats().size, 6);
  f.queue.flush({ keepalive: true });
  assert.equal(f.requests.length, 7, "pagehide dispatches bounded unsent videos before its callback returns");
  assert(f.requests.every(request => request.options.keepalive === true));
  f.queue.flush({ keepalive: true });
  assert.equal(f.requests.length, 7, "repeated flush does not duplicate requests already in flight");
}

{
  const f = fixture({ write() { throw new Error("synchronous transport failure"); } });
  f.submit(1000, { force: true });
  await settle();
  assert.equal(f.queue.stats().inFlight, 0);
  assert.equal(f.queue.stats().dirty, 1);
  assert.equal(f.errors.length, 1);
}

{
  const f = fixture({ onUpdate() { throw new Error("cache synchronization failed"); } });
  f.submit(1000, { force: true });
  assert.equal(f.requests.length, 1, "a cache callback failure cannot strand an accepted intent");
  f.requests[0].resolve(receipt("A", 1000));
  await settle();
  assert.equal(f.queue.stats().dirty, 0, "a successful write stays acknowledged even if local cache synchronization fails");
  f.submit(1000, { force: true });
  assert.equal(f.requests.length, 1, "a cache failure cannot trigger duplicate writes of a committed point");
}

{
  const originalWarn = console.warn, warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const f = fixture({ maxInFlight: 1, onError() { throw new Error("notification failed"); } });
    f.submit(1000, { force: true }, "A");
    f.submit(2000, { force: true }, "B");
    f.requests[0].reject(new Error("offline"));
    await settle();
    assert.equal(f.requests.length, 2, "a broken notification cannot stop the next video's queued write");
    assert.equal(f.requests[1].id, "B");
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = originalWarn;
  }
}

const source = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function pageFunction(name) {
  const match = new RegExp(`^  function ${name}\\(`, "m").exec(source);
  assert(match, `missing current page function: ${name}`);
  const end = source.indexOf("\n  }", match.index);
  return source.slice(match.index, end + 4);
}
function pageFixture({ seekCheckpoints } = {}) {
  let time = 1000;
  const video = { id: "A", watch: { progressMs: 5000, completed: false } };
  const copies = Array.from({ length: 4 }, () => ({ id: "A", watch: { ...video.watch } }));
  const requests = [], notices = [], warnings = [], windowEvents = new Map();
  const context = vm.createContext({
    Date: { now: () => time }, createShortVideoWatchWriteController,
    shortVideoWatchWrites: new Map(), shortVideoWatchWriteController: null, shortVideoWatchWriteNoticeAt: null,
    shortVideoSeekCheckpoints: seekCheckpoints,
    SHORT_VIDEO_WATCH_WRITE_CACHE_LIMIT: 128, SHORT_VIDEO_WATCH_SAVE_INTERVAL: 4000,
    state: { activeView: "shortVideos", shortVideo: { current: video, prevVideo: copies[0], data: { videos: [copies[1]] } } },
    document: { hidden: false }, console: { warn: (...args) => warnings.push(args) },
    window: { addEventListener(type, listener) { windowEvents.set(type, listener); } },
    isCurrentShortVideo: (a, b) => a.id === b.id,
    isDeletedShortVideo: () => false,
    cachedShortVideo: () => copies[2], resolvedShortVideoDetail: () => ({ video: copies[3] }),
    showBrowserToast: value => notices.push(value),
    api: (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }))
  });
  vm.runInContext(["persistShortVideoWatch", "ensureShortVideoWatchWriteController", "dispatchShortVideoWatchWrite", "syncShortVideoWatchVideo"]
    .map(pageFunction).concat(source.split("\n").filter(line => /^\s+window\.addEventListener\("online",/.test(line))).join("\n"), context);
  return { context, video, copies, requests, notices, warnings, advance: ms => { time += ms; },
    online: () => windowEvents.get("online")?.() };
}

{
  const f = pageFixture();
  assert.equal(f.context.persistShortVideoWatch(f.video, { currentTime: 32.5 }, { force: true }), true);
  assert.match(f.requests[0].url, /\/A\/watch$/);
  assert.equal(f.requests[0].options.method, "PUT");
  assert.equal(f.requests[0].options.keepalive, true);
  assert.equal(f.requests[0].options.body.progressMs, 32500);
  assert([f.video, ...f.copies].every(video => video.watch.progressMs === 32500), "accepted progress updates current and cached resume objects");
  f.context.persistShortVideoWatch(f.video, { currentTime: 0 }, { force: true });
  f.requests[0].resolve(receipt("A", 32500));
  await settle();
  assert([f.video, ...f.copies].every(video => video.watch.progressMs === 0), "an old response cannot rewind a newer cached seek");
  assert.equal(f.requests[1].options.body.progressMs, 0);
  f.requests[1].reject(new Error("offline"));
  await settle();
  assert.deepEqual(f.notices, ["部分观看进度尚未保存"]);
  f.context.persistShortVideoWatch(f.video, { currentTime: 0 }, { force: true });
  assert.equal(f.requests.length, 3, "the actual page adapter retries a failed identical force");
  f.requests[2].reject(new Error("offline again"));
  await settle();
  assert.equal(f.notices.length, 1, "repeated errors do not flood playback with toasts");
  f.advance(31000);
  f.context.document.hidden = true;
  f.context.persistShortVideoWatch(f.video, { currentTime: 1 }, { force: true });
  f.requests[3].reject(new Error("hidden"));
  await settle();
  assert.equal(f.notices.length, 1, "inactive keepalive failures do not show playback UI");
  assert.equal(f.warnings.length, 3, "every failure remains observable in diagnostics");
}

{
  const f = pageFixture();
  f.context.persistShortVideoWatch(f.video, { currentTime: 32 }, { force: true });
  f.context.persistShortVideoWatch(f.video, { currentTime: 0 });
  f.online();
  assert.equal(f.requests.length, 1, "reconnection must wait for the previous write for that video");
  f.requests[0].reject(new TypeError("connection lost before the response"));
  await settle();
  assert.equal(f.requests.length, 2, "reconnection must remember a write that fails after the online event");
  assert.equal(f.requests[1].options.body.progressMs, 0, "retry must use the latest position, even after a backward seek");
  assert([f.video, ...f.copies].every(video => video.watch.progressMs === 0));
  f.requests[1].reject(new TypeError("server still unreachable"));
  await settle();
  assert.equal(f.requests.length, 2, "one reconnect signal must not loop on another failure");
  f.online();
  assert.equal(f.requests.length, 3, "a later reconnect retries an idle unsaved write without a new media event");
  f.requests[2].resolve(receipt("A", 0));
  await settle();
  f.online();
  assert.equal(f.requests.length, 3, "reconnection must not send acknowledged positions again");
}

for (const accepted of [true, false]) {
  const f = pageFixture();
  f.context.persistShortVideoWatch(f.video, { currentTime: 12 }, { force: true });
  f.online();
  if (accepted) f.requests[0].resolve(receipt("A", 12000));
  else f.requests[0].reject(Object.assign(new Error("access denied"), { status: 403 }));
  await settle();
  f.online();
  assert.equal(f.requests.length, 1, "reconnection must not repeat a saved write or override a definite permission failure");
}

{
  const f = pageFixture();
  f.context.persistShortVideoWatch(f.video, { currentTime: 18 }, { force: true });
  f.context.persistShortVideoWatch(f.video, { currentTime: 5 });
  f.online();
  f.requests[0].resolve(receipt("A", 18000));
  await settle();
  assert.equal(f.requests.length, 2, "a reconnect flushes a newer sample when the prior request is acknowledged");
  assert.equal(f.requests[1].options.body.progressMs, 5000);
  assert([f.video, ...f.copies].every(video => video.watch.progressMs === 5000), "a late acknowledgement cannot change the newer cached position");
  f.requests[1].resolve(receipt("A", 5000));
  await settle();
}

{
  let stored = null;
  const seekCheckpoints = createShortVideoWatchSeekCheckpoint({
    getAccount: () => ({ owner: "reopened-view", revision: "1" }),
    getStorage: () => ({ getItem: () => stored, setItem: (_, value) => { stored = value; } })
  });
  const original = seekCheckpoints.save("A", 850);
  const f = pageFixture({ seekCheckpoints });
  assert.equal(f.context.persistShortVideoWatch(f.video, { currentTime: .877 }, { force: true, recoveredSeekTarget: .85 }), true);
  assert.equal(f.requests[0].options.body.progressMs, 850);
  assert.equal(seekCheckpoints.read("A").checkpoint.id, original.checkpoint.id, "recovery must preserve the original receipt identity until acknowledgement");
  f.requests[0].resolve(receipt("A", 850));
  await settle();
  assert.equal(seekCheckpoints.read("A"), null);
}

console.log("short-video-watch-queue: ok (acknowledgement throttle, latest-position/completion merge, bounded queue, keepalive and actual page/cache adapters)");
