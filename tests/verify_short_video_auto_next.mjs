import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createShortVideoAutoNextController } from "../public/modules/short-videos/auto-next-controller.js";

// Run the page's real ended/mode/control handlers with the real controller.
// Navigation promises, DOM and media are controlled; no service, files or
// database are used, and there is no polling clock to drive indefinitely.
const source = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8");
const pageFunction = (name) => {
  const start = source.indexOf(`  function ${name}(`), end = source.indexOf("\n  }", start);
  assert(start >= 0 && end > start, `missing current page function: ${name}`);
  return source.slice(start, end + 4);
};
const names = ["handleAutoNextEnded", "handleGalleryAutoNext", "resumeShortVideoAutoNextAfterOverlay",
  "captureShortVideoAutoNextOwner", "ownsShortVideoAutoNextOwner",
  "renderShortVideoAutoNextState", "ensureShortVideoAutoNextController", "cancelShortVideoAutoNext", "flushShortVideoAutoNext",
  "syncActivePlaybackMode", "createAutoNextControl", "isCurrentShortVideoNavigation"];
class Element extends EventTarget {
  constructor() {
    super(); this.dataset = {}; this.attributes = new Map(); this.children = []; this.isConnected = true; this.className = "";
    this.classList = { contains: (name) => this.className.split(/\s+/).includes(name),
      toggle: (name, on) => { const values = this.className.split(/\s+/).filter(Boolean); this.className = values.filter((item) => item !== name).concat(on ? [name] : []).join(" "); } };
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((node) => node !== this); this.parentElement = null; }
  querySelector(selector) { return this.children.find((node) => node.className === selector.slice(1)) || null; }
}
const flush = async () => { for (let count = 0; count < 12; count += 1) await Promise.resolve(); };
function fixture({ gallery = false, known = false, next = "", enabled = true, overlay = false, cachedNext = true } = {}) {
  const stage = new Element(), controls = [], toasts = [], advances = [], requests = [], preferences = [];
  const detailRequests = [], submissions = [];
  const cache = new Map(cachedNext ? [["B", { id: "B" }]] : []);
  let modal = overlay, activePlayer, activeGallery = null, handlers, completedGallery;
  const player = new Element();
  player.dataset = { videoId: "A", shortVideoSourceGeneration: "1", shortVideoPlaybackIntentGeneration: "0", shortVideoPromotedAt: "1" };
  player.setAttribute("src", "/fixture/A"); player.ended = true; player.paused = true; player.loop = true; player.currentTime = 10;
  player.playCalls = 0; player.pauseCalls = 0;
  player.play = async () => { player.playCalls += 1; player.paused = false; player.ended = false; };
  player.pause = () => { player.pauseCalls += 1; player.paused = true; };
  player.closest = () => stage;
  activePlayer = player;
  const galleryPlayer = new Element();
  galleryPlayer.dataset = { galleryIndex: "2", shortVideoPlaybackIntentGeneration: "0" }; galleryPlayer.paused = false;
  galleryPlayer.shortVideoGalleryIsPaused = () => galleryPlayer.paused;
  galleryPlayer.closest = () => stage;
  galleryPlayer.pauseCalls = 0;
  galleryPlayer.autoNextRechecks = 0;
  galleryPlayer.shortVideoGalleryAutoNextChanged = () => {
    galleryPlayer.autoNextRechecks += 1;
    if (completedGallery && completedGallery.index === galleryPlayer.dataset.galleryIndex) handlers.galleryEnded(completedGallery.video);
  };
  galleryPlayer.shortVideoGalleryPause = (_, { atFeedBoundary = false } = {}) => {
    if (atFeedBoundary) completedGallery = null;
    galleryPlayer.pauseCalls += 1; galleryPlayer.paused = true;
    galleryPlayer.dataset.shortVideoPlaybackIntentGeneration = String(Number(galleryPlayer.dataset.shortVideoPlaybackIntentGeneration) + 1);
    handlers?.cancel();
  };
  if (gallery) { activeGallery = galleryPlayer; activePlayer = null; }
  const state = { activeView: "shortVideos", shortVideo: { current: { id: "A", gallery }, autoNext: enabled, nextId: next, playbackRate: 1, query: "" } };
  const navigation = { id: "A", scope: "scope:", openRequestId: 0, nextKnown: known, status: known ? "ready" : "pending" };
  const context = vm.createContext({
    createShortVideoAutoNextController, AbortController, state, shortVideoAutoNextController: null, shortVideoAutoNextStatus: null,
    shortVideoNavigationState: navigation, shortVideoOpenRequestId: 0, wheelLocked: false, queuedAdjacentDirection: 0,
    shortVideoNavigationScope: () => `scope:${state.shortVideo.query}`,
    activePlayer: () => activePlayer, activeGalleryPlayer: () => activeGallery,
    hasShortVideoBrowseOverlay: () => modal, isGalleryPost: (video) => Boolean(video?.gallery),
    isCurrentShortVideo: (video) => video?.id === state.shortVideo.current?.id,
    normalizePlaybackRate: Number, createIcon: () => new Element(), writeAutoNextPreference: (value) => preferences.push(value),
    showBrowserToast: (text) => toasts.push(text),
    els: { workGrid: { querySelectorAll: () => controls } }, document: { createElement: () => new Element() },
    hydratePromotedShortVideo: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
    cachedShortVideo: (id) => cache.get(id), isDeletedShortVideo: () => false,
    runShortVideoRead: (read, { signal }) => read(signal),
    contextualShortVideoDetail: (id, options) => new Promise((resolve, reject) => detailRequests.push({ id, options, resolve, reject })),
    openAdjacent: async (direction, options) => {
      advances.push(direction);
      submissions.push({ options, currentAtSubmission: options?.autoNext?.isCurrent?.() });
      handlers.cancel();
    }
  });
  handlers = vm.runInContext(`${names.map(pageFunction).join("\n")}\n({ ended: handleAutoNextEnded, galleryEnded: handleGalleryAutoNext,
    resumeAfterOverlay: resumeShortVideoAutoNextAfterOverlay, sync: syncActivePlaybackMode, flush: flushShortVideoAutoNext,
    cancel: cancelShortVideoAutoNext, createControl: createAutoNextControl });`, context);
  const control = handlers.createControl(); controls.push(control);
  return { handlers, context, player, galleryPlayer, state, navigation, control, toasts, advances, requests, preferences, stage,
    detailRequests, submissions,
    setOverlay: (value) => { modal = value; }, setPlayer: (value) => { activePlayer = value; },
    status: () => stage.children.find((node) => node.className === "short-video-auto-next-status"),
    toggle: () => control.dispatchEvent(new Event("click")),
    completeGallery() {
      completedGallery = { video: state.shortVideo.current, index: galleryPlayer.dataset.galleryIndex };
      return handlers.galleryEnded(completedGallery.video);
    },
    ready(nextId = "B") { state.shortVideo.nextId = nextId; navigation.nextKnown = true; navigation.status = "ready"; }
  };
}

{
  const f = fixture(); f.handlers.sync();
  assert.equal(f.player.loop, false, "unknown neighbors must not turn auto-next into a full-video replay");
  f.handlers.ended(f.player);
  assert.equal(f.requests.length, 1); assert.equal(f.player.currentTime, 10); assert.equal(f.player.playCalls, 0);
  assert.equal(f.control.getAttribute("aria-busy"), "true"); assert.match(f.status().textContent, /准备下一条/);
  f.handlers.ended(f.player); f.handlers.ended(f.player); assert.equal(f.requests.length, 1, "duplicate ended events share one navigation request");
  f.ready(); f.handlers.flush(); await flush();
  assert.deepEqual(f.advances, [1]); assert.equal(f.control.getAttribute("aria-busy"), "false"); assert.equal(f.status(), undefined);
  f.handlers.ended(f.player); assert.deepEqual(f.advances, [1], "the navigation callback's synchronous cancel cannot permit duplicate completion");
  f.requests[0].resolve(true); await flush(); assert.deepEqual(f.advances, [1]);
}
{
  const f = fixture(); f.handlers.ended(f.player); f.handlers.cancel();
  f.handlers.sync(); f.handlers.sync();
  assert.equal(f.requests.length, 1, "mode/control synchronization must not recreate a cancelled ended request");
  assert.equal(f.control.getAttribute("aria-busy"), "false");
  f.ready(); f.requests[0].resolve(true); await flush(); f.handlers.sync();
  assert.equal(f.advances.length, 0, "a cancelled completion stays cancelled even though the media remains ended");
}
{
  const f = fixture({ known: true, next: "B" });
  f.state.shortVideo.nextVideo = { id: "obsolete" };
  f.handlers.ended(f.player); f.handlers.ended(f.player);
  assert.deepEqual(f.advances, [1]); assert.equal(f.requests.length, 0, "known-next completion does not fetch navigation again");
  assert.equal(f.detailRequests.length, 0, "a matching cache record can use the warm handoff immediately");
  assert.equal(f.submissions[0].options.autoNext.id, "B");
  assert.equal(f.submissions[0].options.autoNext.video, undefined);
  assert.equal(f.submissions[0].currentAtSubmission, true);
}

{
  const f = fixture({ known: true, next: "B", cachedNext: false });
  f.state.shortVideo.nextVideo = { id: "B" };
  f.handlers.ended(f.player);
  assert.deepEqual(f.advances, [1], "an exact feed neighbor also uses the warm handoff");
  assert.equal(f.detailRequests.length, 0);
}

for (const gallery of [false, true]) {
  const f = fixture({ gallery, known: !gallery, next: gallery ? "" : "B", cachedNext: false });
  f.state.shortVideo.nextVideo = { id: "obsolete" };
  const complete = () => gallery ? f.completeGallery() : f.handlers.ended(f.player);
  complete();
  const status = f.status();
  assert.equal(f.control.getAttribute("aria-busy"), "true", "a cold neighbor keeps auto-next busy");
  assert.match(status.textContent, /准备下一条/);
  if (gallery) {
    assert.equal(f.requests.length, 1);
    f.ready(); f.requests[0].resolve(true); await flush();
    assert.equal(f.status(), status, "discovering the ID must not drop the current stage's waiting status");
  }
  assert.equal(f.requests.length, gallery ? 1 : 0);
  assert.equal(f.detailRequests.length, 1);
  const request = f.detailRequests[0];
  assert.equal(request.id, "B");
  assert.equal(request.options.signal.aborted, false);
  assert.equal(request.options.isCurrent(), true);
  complete(); f.handlers.flush(); f.handlers.sync(); await flush();
  assert.equal(f.detailRequests.length, 1, "repeated completion and control sync share the same detail read");
  assert.equal(f.control.getAttribute("aria-busy"), "true");
  assert.equal(f.status(), status);
  assert.equal(f.advances.length, 0, "the visible work remains selected until the matching detail is ready");
  assert.equal(f.state.shortVideo.current.id, "A");
  assert.equal(f.player.currentTime, 10);
  assert.equal(f.player.playCalls, 0);

  const video = { id: "B", title: "Prepared detail" };
  request.resolve({ video }); await flush();
  assert.deepEqual(f.advances, [1]);
  assert.equal(f.submissions[0].options.autoNext.id, "B");
  assert.equal(f.submissions[0].options.autoNext.video, video);
  assert.equal(f.submissions[0].currentAtSubmission, true);
  assert.equal(f.control.getAttribute("aria-busy"), "false");
  assert.equal(f.status(), undefined);
  complete(); f.handlers.flush(); await flush();
  assert.equal(f.detailRequests.length, 1, "a prepared completion advances only once");
  assert.deepEqual(f.advances, [1]);
}

for (const failDetail of [
  (request) => request.reject(new Error("next detail unavailable")),
  (request) => request.resolve({ video: { id: "C" } })
]) {
  const f = fixture({ known: true, next: "B", cachedNext: false });
  f.handlers.ended(f.player);
  failDetail(f.detailRequests[0]);
  await flush();
  assert.equal(f.control.getAttribute("aria-busy"), "false");
  assert.match(f.status().textContent, /无法读取/);
  assert.equal(f.state.shortVideo.current.id, "A");
  assert.equal(f.advances.length, 0);
  f.handlers.flush(); f.handlers.ended(f.player); await flush();
  assert.equal(f.detailRequests.length, 1, "a failed preparation does not automatically retry");
}

for (const oldResult of ["late rejection after flush", "resolution", "rejection"]) {
  const f = fixture({ known: true, next: "B", cachedNext: false });
  f.handlers.ended(f.player);
  const oldRequest = f.detailRequests[0], status = f.status();
  f.ready("C");
  if (oldResult === "late rejection after flush") {
    f.handlers.flush();
    assert.equal(oldRequest.options.signal.aborted, true, "retargeting aborts the previous detail request");
    assert.equal(oldRequest.options.isCurrent(), false);
    assert.equal(f.detailRequests[1]?.id, "C", "flushing immediately starts the new neighbor read");
  }
  if (oldResult === "resolution") oldRequest.resolve({ video: { id: "B" } });
  else oldRequest.reject(new Error("obsolete detail request failed"));
  await flush();
  const currentRequest = f.detailRequests[1];
  assert.equal(currentRequest?.id, "C", `an old ${oldResult} cannot advance or fail the replacement neighbor`);
  assert.equal(f.status(), status);
  assert.equal(f.control.getAttribute("aria-busy"), "true");
  assert.equal(f.advances.length, 0);
  const video = { id: "C" };
  currentRequest.resolve({ video }); await flush();
  assert.deepEqual(f.advances, [1]);
  assert.equal(f.submissions[0].options.autoNext.id, "C");
  assert.equal(f.submissions[0].options.autoNext.video, video);
}

for (const settles of ["resolves", "rejects"]) {
  const f = fixture({ known: true, next: "B", cachedNext: false });
  f.handlers.ended(f.player);
  const request = f.detailRequests[0];
  f.player.dataset.shortVideoSourceGeneration = "2";
  if (settles === "resolves") request.resolve({ video: { id: "B" } });
  else request.reject(new Error("old source read failed"));
  await flush();
  assert.equal(f.advances.length, 0);
  assert.equal(f.control.getAttribute("aria-busy"), "false", `a detail read that ${settles} after ownership changes clears its waiting state`);
  assert.equal(f.status(), undefined);
  assert.deepEqual(f.toasts, []);
}

for (const [label, gallery, interrupt] of [
  ["explicit cancellation", false, (f) => f.handlers.cancel()],
  ["turning off auto-next", false, (f) => f.toggle()],
  ["a video playback action", false, (f) => { f.player.dataset.shortVideoPlaybackIntentGeneration = "1"; }],
  ["a gallery item change", true, (f) => { f.galleryPlayer.dataset.galleryIndex = "1"; }]
]) {
  const f = fixture({ gallery, known: true, next: "B", cachedNext: false });
  if (gallery) f.completeGallery();
  else f.handlers.ended(f.player);
  const request = f.detailRequests[0];
  interrupt(f); f.handlers.flush();
  assert.equal(request.options.signal.aborted, true, `${label} aborts detail preparation`);
  assert.equal(request.options.isCurrent(), false);
  assert.equal(f.control.getAttribute("aria-busy"), "false");
  assert.equal(f.status(), undefined);
  request.resolve({ video: { id: "B" } }); await flush();
  assert.equal(f.advances.length, 0, `${label} invalidates any late detail result`);
  assert.equal(f.status(), undefined);
}

for (const gallery of [false, true]) {
  for (const [gate, value] of [["wheelLocked", true], ["queuedAdjacentDirection", -1]]) {
    const f = fixture({ gallery, known: true, next: "B", cachedNext: false });
    f.context[gate] = value;
    if (gallery) assert.equal(f.completeGallery(), true, "manual reel navigation must not fall through to gallery wraparound");
    else f.handlers.ended(f.player);
    assert.equal(f.requests.length, 0);
    assert.equal(f.detailRequests.length, 0, `${gate} prevents automatic detail preparation`);
    assert.equal(f.advances.length, 0);
    assert.equal(f.control.getAttribute("aria-busy"), "false");
  }
}
{
  const f = fixture(); f.player.dataset.shortVideoExplicitPlaybackIntent = "pause";
  f.handlers.ended(f.player);
  assert.equal(f.requests.length, 0, "an ended event queued before an explicit pause cannot create a newer completion request");
  f.player.dataset.shortVideoExplicitPlaybackIntent = "play"; f.handlers.ended(f.player);
  assert.equal(f.requests.length, 1, "natural ended remains eligible after explicit play intent");
}
for (const gallery of [false, true]) {
  const f = fixture({ gallery, known: true });
  if (gallery) { assert.equal(f.handlers.galleryEnded(f.state.shortVideo.current), true); f.handlers.galleryEnded(f.state.shortVideo.current); }
  else { f.handlers.sync(); f.handlers.ended(f.player); }
  assert.equal(f.toasts.filter((text) => text === "已经是最后一条").length, 1, "a true boundary is announced once without a repeated slideshow timer");
  assert.equal(f.advances.length, 0);
  assert.equal(gallery ? f.galleryPlayer.paused : f.player.paused, true);
  assert.equal(f.player.currentTime, 10); assert.equal(f.player.playCalls, 0, "end of feed must not rewind/restart the video");
}
{
  const f = fixture(); f.handlers.ended(f.player);
  f.requests[0].reject(new Error("navigation unavailable")); await flush();
  assert.equal(f.control.getAttribute("aria-busy"), "false"); assert.match(f.status().textContent, /无法读取/);
  f.handlers.ended(f.player); f.handlers.flush(); await flush();
  assert.equal(f.requests.length, 1, "failed completion must not enter an automatic fetch loop"); assert.equal(f.toasts.length, 1);
}
{
  const f = fixture(); f.handlers.ended(f.player);
  f.requests[0].resolve(true); await flush();
  f.handlers.flush(); f.handlers.ended(f.player); await flush();
  assert.equal(f.requests.length, 1, "a settled request that still lacks neighbor knowledge must terminate with feedback rather than poll forever");
  assert.match(f.status().textContent, /无法读取/); assert.equal(f.advances.length, 0);
}
for (const invalidate of [
  (f) => { f.player.dataset.shortVideoPlaybackIntentGeneration = "1"; },
  (f) => { f.player.setAttribute("src", "/fixture/replaced"); },
  (f) => { f.player.dataset.shortVideoSourceGeneration = "2"; },
  (f) => { f.player.dataset.shortVideoPromotedAt = "2"; },
  (f) => { f.player.isConnected = false; },
  (f) => { f.player.ended = false; },
  (f) => { f.setOverlay(true); },
  (f) => { f.state.activeView = "home"; },
  (f) => { f.state.shortVideo.current = { id: "B" }; },
  (f) => { f.state.shortVideo.query = "new"; },
  (f) => { f.context.shortVideoNavigationState = { ...f.navigation }; },
  (f) => { f.context.shortVideoOpenRequestId += 1; },
  (f) => { f.toggle(); },
  (f) => { f.handlers.cancel(); }
]) {
  const f = fixture(); f.handlers.ended(f.player); invalidate(f); f.ready(); f.requests[0].resolve(true); await flush();
  assert.equal(f.advances.length, 0, "a late ended continuation cannot navigate after user/source/route/modal cancellation");
  assert.equal(f.control.getAttribute("aria-busy"), "false"); assert.equal(f.status(), undefined);
}
{
  const f = fixture({ gallery: true }); assert.equal(f.handlers.galleryEnded(f.state.shortVideo.current), true);
  assert.match(f.status().textContent, /准备下一条/);
  const music = new Element(); music.loop = true; music.dataset = {}; f.setPlayer(music);
  f.ready(); f.requests[0].resolve(true); await flush();
  assert.deepEqual(f.advances, [1], "late background-audio attachment must not invalidate a gallery's ended owner");
}
for (const invalidate of [
  (f) => { f.galleryPlayer.dataset.shortVideoPlaybackIntentGeneration = "1"; },
  (f) => { f.galleryPlayer.dataset.galleryIndex = "1"; },
  (f) => { f.galleryPlayer.shortVideoGalleryPause(); f.galleryPlayer.paused = false; f.galleryPlayer.dataset.shortVideoPlaybackIntentGeneration = "2"; }
]) {
  const f = fixture({ gallery: true }); f.handlers.galleryEnded(f.state.shortVideo.current); invalidate(f);
  f.ready(); f.requests[0].resolve(true); await flush();
  assert.equal(f.advances.length, 0, "gallery user pause/resume or manual image changes cancel pending completion");
}
{
  const f = fixture({ overlay: true }); f.handlers.ended(f.player); assert.equal(f.requests.length, 0);
  const g = fixture({ gallery: true, overlay: true }); assert.equal(g.handlers.galleryEnded(g.state.shortVideo.current), true, "blocked auto-next must not fall through to gallery wraparound");
  assert.equal(g.requests.length, 0);
}
{
  const f = fixture({ enabled: false }); f.handlers.sync(); assert.equal(f.player.loop, true); assert.equal(f.requests.length, 0);
  f.toggle(); assert.equal(f.requests.length, 1, "explicitly enabling auto-next on an ended video may start one new completion request");
  const g = fixture({ gallery: true, enabled: false }); assert.equal(g.handlers.galleryEnded(g.state.shortVideo.current), false, "auto-next off retains ordinary gallery cycling");
}

for (const [gate, block] of [
  ["outside short videos", (f) => { f.state.activeView = "home"; }],
  ["no current work", (f) => { f.state.shortVideo.current = null; }],
  ["auto-next disabled", (f) => { f.state.shortVideo.autoNext = false; }],
  ["a reel transition", (f) => { f.context.wheelLocked = true; }],
  ["queued manual navigation", (f) => { f.context.queuedAdjacentDirection = -1; }],
  ["another overlay", (f) => { f.setOverlay(true); }]
]) {
  const f = fixture({ gallery: true, overlay: true, known: true, next: "B" });
  assert.equal(f.completeGallery(), true);
  f.setOverlay(false);
  block(f);
  f.handlers.resumeAfterOverlay();
  assert.equal(f.galleryPlayer.autoNextRechecks, 0, `${gate} prevents rechecking gallery completion`);
  assert.deepEqual(f.advances, []);
}

{
  const f = fixture({ gallery: true });
  f.completeGallery();
  assert.equal(f.requests.length, 1);
  const oldRequest = f.requests[0];
  f.setOverlay(true);
  f.handlers.flush();
  assert.equal(f.control.getAttribute("aria-busy"), "false");
  const restoredNavigation = { ...f.navigation, openRequestId: 1 };
  f.context.shortVideoNavigationState = restoredNavigation;
  f.context.shortVideoOpenRequestId = 1;
  f.setOverlay(false);
  f.handlers.resumeAfterOverlay();
  f.handlers.resumeAfterOverlay();
  assert.equal(f.requests.length, 2, "drawer close uses one request for the restored feed's neighbors");
  oldRequest.resolve(true);
  await flush();
  assert.deepEqual(f.advances, []);
  assert.equal(f.control.getAttribute("aria-busy"), "true", "the stale request cannot cancel the restored feed's wait");
  f.state.shortVideo.nextId = "B";
  restoredNavigation.nextKnown = true;
  f.requests[1].resolve(true);
  await flush();
  f.handlers.resumeAfterOverlay();
  assert.deepEqual(f.advances, [1], "a finished gallery advances exactly once after the drawer closes");
}

for (const [label, interrupt] of [
  ["explicit pause", (f) => f.galleryPlayer.shortVideoGalleryPause("user")],
  ["a different gallery item", (f) => { f.galleryPlayer.dataset.galleryIndex = "1"; }],
  ["a different work", (f) => { f.state.shortVideo.current = { id: "C", gallery: true }; }],
  ["a detached player", (f) => { f.galleryPlayer.isConnected = false; }]
]) {
  const f = fixture({ gallery: true, overlay: true, known: true, next: "B" });
  f.completeGallery();
  interrupt(f);
  f.setOverlay(false);
  f.handlers.resumeAfterOverlay();
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.advances, [], `${label} blocks an old gallery completion when the drawer closes`);
  assert.deepEqual(f.toasts, []);
}

{
  const f = fixture({ gallery: true, overlay: true, known: true });
  f.completeGallery();
  f.setOverlay(false);
  f.handlers.resumeAfterOverlay();
  f.handlers.resumeAfterOverlay();
  assert.equal(f.galleryPlayer.pauseCalls, 1, "a completed gallery at the actual feed boundary pauses once");
  assert.deepEqual(f.toasts, ["已经是最后一条"]);
  assert.deepEqual(f.advances, []);
}

for (const [ended, explicitPause] of [[true, false], [true, true], [false, false]]) {
  const f = fixture({ overlay: true, known: true, next: "B" });
  f.player.ended = ended;
  if (explicitPause) f.player.dataset.shortVideoExplicitPlaybackIntent = "pause";
  f.setOverlay(false);
  f.handlers.resumeAfterOverlay();
  f.handlers.resumeAfterOverlay();
  assert.deepEqual(f.advances, ended && !explicitPause ? [1] : [], "closing an overlay delegates only eligible ended videos to auto-next");
}

for (const next of ["warm", "cold", "unknown"]) {
  const target = {}, owner = { id: "A", kind: "video", target };
  let controller, cancelled = false, advances = 0, loads = 0, preparations = 0;
  controller = createShortVideoAutoNextController({
    capture: () => owner, owns: () => true,
    getNavigation: () => next === "unknown" ? { known: false } : { nextId: "B", known: true, needsPreparation: next === "cold" },
    loadNavigation: () => { loads += 1; return Promise.resolve(true); },
    prepareNext: () => { preparations += 1; return Promise.resolve({ id: "B" }); },
    advance: () => { advances += 1; }, boundary() {},
    onStateChange: (state) => {
      if (!cancelled && state.owner && (next === "warm" || state.waiting)) { cancelled = true; controller.cancel(); }
    }
  });
  controller.ended("video", target); await flush();
  assert.equal(advances, 0, "a state callback cancellation must be checked before navigation starts");
  assert.equal(loads, 0, "a waiting callback cancellation must be checked before loading starts");
  assert.equal(preparations, 0, "a waiting callback cancellation must be checked before preparing detail");
}

console.log("short-video-auto-next: neighbor discovery, cold detail preparation, manual interruption, overlay resume and feed boundary passed");
