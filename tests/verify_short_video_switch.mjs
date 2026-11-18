import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// Execute the page's actual switch/prime functions. Media preparation and
// animation completion are independently controlled; no media, service or
// database is used, and a cold preparation deliberately never resolves.
const source = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = source.indexOf("  function shortVideoNavigationScope(");
const end = source.indexOf("  function adjacentPlayer(", start);
const overlayStart = source.indexOf("  function hasShortVideoBrowseOverlay(");
const overlayEnd = source.indexOf("  function captureShortVideoBrowseGesture(", overlayStart);
const modalStart = source.indexOf("  function isolateShortVideoTransientModal(");
const modalEnd = source.indexOf("\n  }", modalStart);
assert(start >= 0 && end > start && overlayStart >= 0 && overlayEnd > overlayStart && modalStart >= 0 && modalEnd > modalStart,
  "the current page must expose its adjacent-switch and overlay implementation");
const switchSource = source.slice(start, end) + source.slice(overlayStart, overlayEnd) + source.slice(modalStart, modalEnd + 4);

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush() { for (let index = 0; index < 24; index++) await Promise.resolve(); }
function observe(promise) {
  const result = { state: "pending" };
  promise.then((value) => { result.state = "fulfilled"; result.value = value; }, (error) => { result.state = "rejected"; result.error = error; });
  return result;
}

function dragStack(stack, offset) {
  stack.classList.add("is-dragging");
  stack.style.setProperty("--short-video-drag-y", `${offset}px`);
}

function assertStackAtRest(stack) {
  for (const name of ["is-dragging", "is-snap-next", "is-snap-prev", "is-rebasing"]) {
    assert.equal(stack.classList.contains(name), false, `a retained stage must clear ${name}`);
  }
  assert.equal(stack.style.getPropertyValue("--short-video-drag-y"), "0px", "a retained stage must reset its swipe offset");
}

function fixture({ galleryIds = [], current = "a" } = {}) {
  const videos = new Map(["a", "b", "c", "d"].map((id) => [id, { id, gallery: galleryIds.includes(id) }]));
  const ids = [...videos.keys()];
  const panels = new Map();
  const animations = [], warms = [], preparations = [], calls = [], errors = [], timers = new Map();
  let stack, timerId = 0;
  const state = { activeView: "shortVideos", shortVideo: { current: videos.get(current), playbackRate: 1, muted: false } };
  const panelFor = (id) => {
    if (!id) return null;
    if (panels.has(id)) return panels.get(id);
    const video = videos.get(id);
    const player = video.gallery ? null : {
      dataset: { videoId: id }, currentTime: 0, currentSrc: `/fixture/${id}`, readyState: 0,
      isConnected: true, muted: true, volume: 0.5, playbackRate: 1, playCalls: 0,
      classes: new Set(["is-ghost"]),
      classList: { contains: (name) => panels.get(id)?.player.classes.has(name) || false },
      getAttribute: () => `/fixture/${id}`,
      play() { this.playCalls += 1; return Promise.resolve(); }
    };
    const gallery = video.gallery ? {
      shortVideoGallerySetActive() {},
      shortVideoGalleryPrepare() { const pending = deferred(); preparations.push({ ...pending, id }); return pending.promise; }
    } : null;
    const panel = {
      dataset: { videoId: id }, isConnected: true, player, gallery,
      querySelector(selector) {
        if (selector === ".short-video-gallery-player") return gallery;
        if (selector.includes("short-video-player")) return player;
        return null;
      }
    };
    panels.set(id, panel);
    return panel;
  };
  const makeStack = () => {
    const classes = new Set(), styles = new Map();
    return {
      current: null, prev: null, next: null,
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name)
      },
      style: { setProperty: (name, value) => styles.set(name, value), getPropertyValue: name => styles.get(name) },
      querySelector(selector) {
        return selector.includes("is-prev") ? this.prev : selector.includes("is-next") ? this.next : this.current;
      }
    };
  };
  stack = makeStack();
  const update = (video) => {
    const index = ids.indexOf(video.id);
    state.shortVideo.current = video;
    state.shortVideo.prevId = ids[index - 1] || "";
    state.shortVideo.nextId = ids[index + 1] || "";
    state.shortVideo.prevVideo = videos.get(state.shortVideo.prevId) || null;
    state.shortVideo.nextVideo = videos.get(state.shortVideo.nextId) || null;
    stack.current = panelFor(video.id);
    stack.prev = panelFor(state.shortVideo.prevId);
    stack.next = panelFor(state.shortVideo.nextId);
    stack.current?.player?.classes.delete("is-ghost");
    stack.prev?.player?.classes.add("is-ghost");
    stack.next?.player?.classes.add("is-ghost");
  };
  update(videos.get(current));
  const context = vm.createContext({
    state, Date, Promise, AbortController,
    document: {},
    wheelLocked: false, wheelDeltaY: 0, wheelIgnoreUntil: 0, wheelResetTimer: 0,
    shortVideoWheelController: null, cancelShortVideoAutoNext() {}, flushShortVideoAutoNext() {},
    queuedAdjacentDirection: 0, shortVideoAdjacentWarmDirection: 1, shortVideoLastNavigationAt: 0,
    shortVideoAdjacentWarmScheduleId: 0, SHORT_VIDEO_SWITCH_PRIME_TIMEOUT_MS: 1200,
    shortVideoWatchWrites: new Map(),
    holdShortVideoWatchPresentation(player, video) {
      player.dataset.shortVideoWatchGated = "1";
      calls.push({ name: "hold-watch-presentation", id: video.id });
      return true;
    },
    ensureShortVideoPlayerSource: (player, video, options) => calls.push({ name: "prepare-resume-source", id: video.id, ...options }),
    shortVideoNavigationState: null, shortVideoOpenRequestId: 0, shortVideoAdjacentRequestId: 0, shortVideoOpenReadController: null,
    isDeletedShortVideo: () => false,
    window: {
      setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id; },
      clearTimeout(id) { timers.delete(id); }
    },
    els: { workGrid: { querySelector: () => null } },
    activeReelStack: () => stack,
    activePlayer: () => stack.current?.player || null,
    activeGalleryPlayer: () => stack.current?.gallery || null,
    cancelShortVideoBrowseGestures() {}, cancelShortVideoPanelLoading() {}, stopShortVideoSoundPreview() {},
    adjacentPlayer: (direction) => (direction < 0 ? stack.prev : stack.next)?.player || null,
    cachedShortVideo: (id) => videos.get(id),
    shortVideoFeedParams: () => "",
    hydratePromotedShortVideo: async () => {},
    syncCurrentNavigationDom() {}, showBrowserToast() {},
    isGalleryPost: (video) => Boolean(video?.gallery),
    markShortVideoPerformance: (name, detail) => calls.push({ name, detail }),
    markShortVideoCacheState: () => calls.push({ name: "cache" }),
    clearPendingPlayerClick() {}, closeTransientPlayerControls() {},
    flushActiveShortVideoWatch: () => calls.push({ name: "flush-watch" }),
    pulseBoundaryStack: (direction) => calls.push({ name: "boundary", direction }),
    snapStackBack() {
      calls.push({ name: "snap-back", stack });
      stack.classList.remove("is-dragging", "is-snap-next", "is-snap-prev", "is-rebasing");
      stack.style.setProperty("--short-video-drag-y", "0px");
    },
    animateActiveStack: (direction, motion) => {
      stack.classList.remove("is-dragging");
      stack.classList.add(direction > 0 ? "is-snap-next" : "is-snap-prev");
      stack.style.setProperty("--short-video-drag-y", "0px");
      const pending = deferred(); animations.push({ ...pending, direction, motion }); return pending.promise;
    },
    warmAdjacentVideoPlayer: (player, video, options) => {
      const pending = deferred(); warms.push({ ...pending, player, video, options }); return pending.promise;
    },
    currentShortVideoVolume: () => 0.5,
    normalizePlaybackRate: (value) => Number(value || 1),
    promoteAdjacentPanelDom: (direction, video) => { calls.push({ name: "promote-panel", direction, id: video.id }); return Promise.resolve(); },
    promoteAdjacentMedia: (video, direction, options = {}) => {
      calls.push({ name: "promote-media", direction, id: video.id, renderCurrent: Boolean(options.renderCurrent) });
      update(video);
    },
    openVideo: async (id, options) => { calls.push({ name: "open-video", id, options }); update({ id }); return true; },
    scheduleWheelGestureRelease: () => calls.push({ name: "gesture-release" }),
    showError: (error) => errors.push(error)
  });
  vm.runInContext(`${switchSource}\nglobalThis.switchApi = {
    openAdjacent, prepareAdjacentGallery, primeAdjacentSound, cancelShortVideoNavigation, isolateShortVideoTransientModal
  };`, context);
  return {
    context, state, videos, panels, calls, errors, animations, warms, preparations, timers,
    get stack() { return stack; },
    replaceStack() {
      const { current, prev, next } = stack;
      stack = Object.assign(makeStack(), { current, prev, next });
    },
    navigate: (direction, options) => observe(context.switchApi.openAdjacent(direction, options)),
    prime: (direction) => context.switchApi.primeAdjacentSound(direction, direction < 0 ? state.shortVideo.prevVideo : state.shortVideo.nextVideo)
  };
}

{
  const f = fixture();
  const first = f.navigate(1);
  assert.equal(f.animations.length, 1);
  assert.equal(f.stack.classList.contains("is-snap-next"), true, "a matching adjacent panel still participates in the swipe motion");
  assert.equal(f.warms.length, 1);
  f.animations[0].resolve(); await flush();
  assert.equal(first.state, "fulfilled", "a cold media warmup must not hold the navigation after its animation");
  assert.equal(f.state.shortVideo.current.id, "b");
  assert.equal(f.context.wheelLocked, false);
  assert(f.calls.some((call) => call.name === "adjacent-switch-promoting-unready"), "cold switches retain diagnostics and may show the incoming poster");
  const second = f.navigate(1);
  f.animations[1].resolve(); await flush();
  assert.equal(second.state, "fulfilled");
  assert.equal(f.state.shortVideo.current.id, "c", "another switch must be accepted while the first warmup is still pending");
  assert.equal(f.context.wheelLocked, false);
}

{
  const f = fixture({ current: "b" });
  let automaticIsCurrent = true;
  f.context.cancelShortVideoAutoNext = () => { automaticIsCurrent = false; };
  const automatic = f.navigate(1, { autoNext: { id: "c", isCurrent: () => automaticIsCurrent } });
  assert.equal(f.animations[0].direction, 1);
  f.navigate(-1);
  assert.equal(f.context.queuedAdjacentDirection, -1);
  f.animations[0].resolve(); await flush();
  assert.equal(automatic.state, "fulfilled");
  assert.equal(f.state.shortVideo.current.id, "b", "manual reversal cancels the automatic promotion before commit");
  assert.equal(f.animations[1].direction, -1, "the manual direction is replayed against the original work");
  f.animations[1].resolve(); await flush();
  assert.equal(f.state.shortVideo.current.id, "a");
}

{
  const f = fixture();
  const prepared = f.videos.get("b");
  f.state.shortVideo.nextVideo = null;
  f.videos.delete("b");
  f.stack.next = null;
  const result = f.navigate(1, { autoNext: { id: "b", video: prepared, isCurrent: () => true } });
  await flush();
  assert.equal(result.state, "fulfilled");
  assert.equal(f.state.shortVideo.current, prepared);
  assert(!f.calls.some(call => call.name === "open-video"), "the prepared next work does not start a second detail read");
}

{
  const f = fixture({ galleryIds: ["b"] });
  const result = f.navigate(1);
  assert.equal(f.preparations.length, 1);
  assert.equal(f.animations.length, 1, "gallery decode must run beside the animation rather than before it");
  f.animations[0].resolve(); await flush();
  assert.equal(result.state, "fulfilled", "a gallery with a pending first image must remain navigable");
  assert.equal(f.state.shortVideo.current.id, "b");
  assert(f.calls.some((call) => call.name === "promote-panel" && call.id === "b"), "the prepared gallery node is still promoted for reuse");
  assert.equal(f.timers.size, 0, "gallery decode must not introduce a separate blocking timeout");
}

for (const shouldFail of [false, true]) {
  const f = fixture({ galleryIds: ["a"] });
  let finishes = 0;
  f.stack.current.gallery.shortVideoGallerySuspendTapForNavigation = () => {
    assert.equal(f.animations.length, 0, "the outgoing gallery's tap is canceled before the work animation");
    return () => { finishes += 1; };
  };
  const result = f.navigate(1);
  assert.equal(finishes, 0);
  if (shouldFail) f.animations[0].reject(new Error("switch failed"));
  else f.animations[0].resolve();
  await flush();
  assert.equal(result.state, shouldFail ? "rejected" : "fulfilled");
  assert.equal(finishes, 1, "work navigation releases the captured gallery on success and failure");
  assert.equal(f.context.wheelLocked, false);
}

{
  const f = fixture();
  const player = f.stack.next.player;
  player.currentTime = 7;
  player.muted = false;
  const priming = observe(f.prime(1));
  assert.equal(f.warms.length, 1);
  assert.equal(player.muted, true, "the destination must be silent before asynchronous first-frame preparation starts");
  player.currentTime = 9;
  player.muted = false;
  player.volume = 0.8;
  player.playbackRate = 2;
  const playCalls = player.playCalls;
  f.warms[0].resolve(true); await flush();
  assert.equal(priming.state, "fulfilled");
  assert.equal(player.currentTime, 9, "late priming must not seek a promoted/reused video back to zero");
  assert.equal(player.muted, false, "late priming must not mute the current video");
  assert.equal(player.volume, 0.8);
  assert.equal(player.playbackRate, 2);
  assert.equal(player.playCalls, playCalls, "late priming must not issue another play request");
}

{
  const f = fixture();
  const player = f.stack.next.player;
  f.context.shortVideoWatchWrites.set("b", { progressMs: 8000 });
  player.currentTime = 8;
  player.readyState = 3;
  player.dataset.shortVideoRetainedWatchFrame = "1";
  assert.equal(await f.prime(1), true);
  assert.equal(f.warms.length, 0, "a ready retained watch frame does not run the beginning-of-video warmup");
  assert.equal(player.currentTime, 8);
  assert.equal(player.muted, true);
  assert.equal(player.dataset.shortVideoWatchGated, undefined);

  player.seeking = true;
  await f.prime(1);
  assert.equal(player.dataset.shortVideoWatchGated, "1", "a previously viewed ghost without a settled frame holds its poster");
  assert.equal(player.preload, "auto");
  assert.equal(f.warms.length, 0, "preparing a known resume source does not start or rewind the native video");
  assert.equal(f.calls.find(call => call.name === "prepare-resume-source")?.reason, "adjacent-resume");
}

for (const invalidate of [
  (player) => { player.isConnected = false; },
  (player) => { player.classes.delete("is-ghost"); },
  (player) => { player.dataset.videoId = "another-video"; }
]) {
  const f = fixture();
  const player = f.stack.next.player;
  player.muted = false;
  invalidate(player);
  assert.equal(await f.prime(1), false);
  assert.equal(f.warms.length, 0, "priming must reject an element that no longer owns the requested ghost role");
  assert.equal(player.muted, false, "a rejected prime must not mutate the new owner's sound state");
}

{
  const f = fixture();
  f.stack.next.player.dataset.shortVideoFrameReady = "1";
  f.stack.next.player.readyState = 2;
  const first = f.navigate(1);
  assert.equal(f.animations[0]?.motion.prewarmed, true, "a ready adjacent panel retains the prewarmed animation");
  f.navigate(-1);
  assert.equal(f.context.queuedAdjacentDirection, -1);
  f.animations[0].resolve(); await flush();
  assert.equal(first.state, "fulfilled");
  assert.equal(f.state.shortVideo.current.id, "b");
  assert.equal(f.animations.length, 2, "a queued reverse request must start as soon as the first switch completes");
  assert.equal(f.animations[1].direction, -1);
  f.animations[1].resolve(); await flush();
  assert.equal(f.state.shortVideo.current.id, "a");
  assert.equal(f.context.wheelLocked, false);
  f.warms.forEach((warm) => warm.resolve(true)); await flush();
  assert.equal(f.state.shortVideo.current.id, "a", "late preparations must not reorder completed navigation");
}

for (const invalidate of [
  (f) => { f.state.activeView = "home"; f.state.shortVideo.current = null; },
  (f) => { f.state.shortVideo.current = f.videos.get("c"); },
  (f) => { f.replaceStack(); }
]) {
  const f = fixture();
  const result = f.navigate(1);
  f.context.queuedAdjacentDirection = 1;
  invalidate(f);
  dragStack(f.stack, 32);
  f.animations[0].resolve(); await flush();
  assert.equal(result.state, "fulfilled");
  assert(!f.calls.some((call) => ["promote-panel", "promote-media", "open-video"].includes(call.name)), "an obsolete animation must not navigate a different view or stack");
  assert.equal(f.context.wheelLocked, false);
  assert.equal(f.context.queuedAdjacentDirection, 0, "obsolete scene requests must not leak into the replacement scene");
  assert(!f.calls.some((call) => call.name === "snap-back"), "an obsolete animation must leave the new owner's motion alone");
  assert.equal(f.stack.classList.contains("is-dragging"), true);
  assert.equal(f.stack.style.getPropertyValue("--short-video-drag-y"), "32px");
}

{
  const f = fixture();
  const result = f.navigate(1);
  const oldPanel = f.stack.next;
  oldPanel.isConnected = false;
  f.stack.next = { ...oldPanel, isConnected: true, dataset: { videoId: "c" } };
  f.animations[0].resolve(); await flush();
  assert.equal(result.state, "fulfilled");
  assert(!f.calls.some((call) => call.name === "promote-panel"), "a replaced adjacent panel cannot stand in for the originally requested video");
  assert(f.calls.some((call) => call.name === "promote-media" && call.id === "b" && call.renderCurrent), "cached requested content must render safely if its original panel disappeared");
}

for (const invalidateTarget of [
  (stack) => { stack.next = null; },
  (stack) => { stack.next = { ...stack.next, dataset: { videoId: "c" } }; },
  (stack) => { stack.next.isConnected = false; }
]) {
  const f = fixture();
  invalidateTarget(f.stack);
  dragStack(f.stack, -45);
  const result = f.navigate(1);
  await flush();
  assert.equal(f.animations.length, 0, "an absent, mismatched or disconnected destination cannot animate the outgoing stage away");
  assertStackAtRest(f.stack);
  assert.equal(result.state, "fulfilled");
  assert.equal(f.state.shortVideo.current.id, "b");
  assert(!f.calls.some((call) => call.name === "promote-panel"));
  assert(f.calls.some((call) => call.name === "promote-media" && call.id === "b" && call.renderCurrent));
}

for (const detailThrows of [false, true]) {
  const f = fixture();
  const outgoingPanel = f.stack.current;
  f.state.shortVideo.nextVideo = null;
  f.videos.delete("b");
  f.stack.next = null;
  dragStack(f.stack, -44);
  const details = deferred();
  f.context.openVideo = (id, options) => {
    assert.equal(id, "b");
    assert.equal(options.renderLoading, false);
    assert.equal(options.preserveWheelGesture, true);
    assertStackAtRest(f.stack);
    return details.promise;
  };
  const result = f.navigate(1);
  await flush();
  assert.equal(result.state, "pending");
  assert.equal(f.animations.length, 0, "cold detail waits without animating the visible stage offscreen");
  assert.equal(f.stack.current, outgoingPanel);
  assert.equal(f.state.shortVideo.current.id, "a");
  assert.equal(f.context.wheelLocked, true);

  const failure = new Error("cold detail request failed");
  if (detailThrows) details.reject(failure);
  else details.resolve(false);
  await flush();
  assert.equal(result.state, detailThrows ? "rejected" : "fulfilled");
  if (detailThrows) assert.equal(result.error, failure);
  assert.equal(f.stack.current, outgoingPanel);
  assert.equal(f.state.shortVideo.current.id, "a");
  assertStackAtRest(f.stack);
  assert.equal(f.context.wheelLocked, false);
}

{
  const f = fixture();
  f.state.shortVideo.nextVideo = null;
  f.videos.delete("b");
  const result = f.navigate(1);
  f.animations[0].resolve(); await flush();
  assert.equal(result.state, "fulfilled");
  assert(f.calls.some((call) => call.name === "open-video" && call.id === "b"), "uncached neighbors must still use normal detail loading");
  assert.equal(f.context.wheelLocked, false);
}

for (const failurePhase of ["animation", "promotion"]) {
  const f = fixture();
  const outgoingPanel = f.stack.current;
  const failure = new Error(`${failurePhase} fixture`);
  if (failurePhase === "promotion") f.context.promoteAdjacentPanelDom = () => { throw failure; };
  const result = f.navigate(1);
  f.navigate(1);
  f.animations[0][failurePhase === "animation" ? "reject" : "resolve"](failure);
  await flush();
  assert.equal(result.state, "rejected");
  assert.equal(result.error, failure);
  assert.equal(f.context.wheelLocked, false, "navigation errors must release the input lock");
  assert.equal(f.context.queuedAdjacentDirection, 0, "a failed animation or promotion discards its queued direction");
  assert.equal(f.animations.length, 1, "failure must not replay the queued input against the outgoing work");
  assert(f.calls.some((call) => call.name === "gesture-release"));
  assert.equal(f.stack.current, outgoingPanel);
  assertStackAtRest(f.stack);
}

for (const coldResult of ["selected", "failed", "replaced", "threw"]) {
  const f = fixture();
  f.state.shortVideo.nextVideo = null;
  f.videos.delete("b");
  const details = deferred(), openVideo = f.context.openVideo;
  f.context.openVideo = async (id, options) => {
    assert.equal(options.preserveWheelGesture, true);
    f.context.switchApi.cancelShortVideoNavigation({ preserveWheelGesture: options.preserveWheelGesture });
    await details.promise;
    if (coldResult === "failed") return false;
    return openVideo(coldResult === "replaced" ? "c" : id, options);
  };
  const result = f.navigate(1);
  f.navigate(-1);
  f.animations[0].resolve(); await flush();
  assert.equal(f.context.queuedAdjacentDirection, -1, "the cold open must keep the reverse requested during the first animation");
  if (coldResult === "threw") details.reject(new Error("cold detail request failed"));
  else details.resolve();
  await flush();
  assert.equal(result.state, coldResult === "threw" ? "rejected" : "fulfilled");
  if (coldResult === "selected") {
    assert.equal(f.state.shortVideo.current.id, "b");
    assert.equal(f.animations[1]?.direction, -1, "the quick reverse is replayed against the selected cold work");
    f.animations[1].resolve(); await flush();
    assert.equal(f.state.shortVideo.current.id, "a");
  } else {
    assert.equal(f.animations.length, 1, "a failed or superseded detail open must not replay the reverse");
    if (coldResult === "replaced") assert(!f.calls.some((call) => call.name === "snap-back"));
    else assertStackAtRest(f.stack);
  }
  assert.equal(f.context.wheelLocked, false);
  assert.equal(f.context.queuedAdjacentDirection, 0);
}

{
  const f = fixture({ galleryIds: ["a"] });
  const result = f.navigate(1);
  f.navigate(-1);
  const browser = { children: [] };
  const modal = { parentElement: browser };
  browser.children.push(modal);
  f.context.switchApi.isolateShortVideoTransientModal(modal);
  assert.equal(f.context.queuedAdjacentDirection, 0);
  browser.children.length = 0;
  modal.parentElement = null;
  f.animations[0].resolve(); await flush();
  assert.equal(result.state, "fulfilled");
  assert.equal(f.animations.length, 1, "closing a modal during the same snap cannot revive the old wheel request");
}

{
  const f = fixture();
  f.context.queuedAdjacentDirection = 1;
  f.context.switchApi.cancelShortVideoNavigation();
  assert.equal(f.context.queuedAdjacentDirection, 0, "standalone navigation cancellation still drops a queued turn");
}

{
  const f = fixture();
  const result = f.navigate(1);
  f.warms[0].reject(new Error("unavailable warmup")); await flush();
  f.animations[0].resolve(); await flush();
  assert.equal(result.state, "fulfilled", "failed warmup must not prevent reaching or leaving a failed item");
  assert.equal(f.state.shortVideo.current.id, "b");
}

{
  const f = fixture();
  const result = f.navigate(-1);
  await flush();
  assert.equal(result.state, "fulfilled");
  assert(f.calls.some((call) => call.name === "boundary" && call.direction === -1));
  assert.equal(f.animations.length, 0);
  assert.equal(f.context.wheelLocked, false);
}

console.log("short-video-switch: cold preparation, destination validation, queued reversal, ownership and motion recovery passed");
