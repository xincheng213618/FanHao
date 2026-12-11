import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createShortVideoWheelController } from "../public/modules/short-videos/wheel-controller.js";

// Exercise actual wheel state and event dispatch with an explicit clock. Timer
// callbacks can be delivered after cancellation to reproduce queued callbacks
// racing a pointer gesture, route replacement or controller disposal.
const source = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function sourceFunction(name) {
  const match = new RegExp(`^  (?:async )?function ${name}\\(`, "m").exec(source);
  assert(match, `missing current page function: ${name}`);
  const end = source.indexOf("\n  }", match.index);
  assert(end > match.index, `missing function boundary: ${name}`);
  return source.slice(match.index, end + 4);
}
const event = (extra = {}) => ({ deltaX: 0, deltaY: 0, deltaMode: 0, defaultPrevented: false,
  preventDefault() { this.defaultPrevented = true; }, ...extra });

function fixture({ gallery = false } = {}) {
  let time = 1000, timerId = 0, key = "a", scope = "feed:a", connected = true, locked = false, pointer = false, ignoreUntil = 0;
  let navigationResult = Promise.resolve();
  const calls = [], pending = new Map(), history = new Map();
  const owner = () => ({ key, scope });
  const controller = createShortVideoWheelController({
    captureOwner: () => connected ? owner() : null,
    ownsOwner: value => Boolean(value && connected && value.key === key && value.scope === scope),
    clearOwner: (...args) => calls.push({ name: "clear-owner", args }),
    onDrag: (...args) => calls.push({ name: "drag", args }),
    onSnap: (...args) => calls.push({ name: "snap", args }),
    onCancelDrag: (...args) => calls.push({ name: "cancel-drag", args }),
    onFlushDrag: (...args) => calls.push({ name: "flush-drag", args }),
    onNavigate: (...args) => { calls.push({ name: "navigate", args }); return navigationResult; },
    canStepGallery: () => gallery,
    onStepGallery: (...args) => calls.push({ name: "step-gallery", args }),
    queueDirection: (...args) => calls.push({ name: "queue", args }),
    onError: error => calls.push({ name: "error", error }),
    isLocked: () => locked, getIgnoreUntil: () => ignoreUntil, getScope: () => scope,
    hasPointerSession: () => pointer, now: () => time,
    pageHeight: () => 640,
    setTimer(callback, delay) {
      const id = ++timerId, timer = { callback, at: time + delay, delay };
      pending.set(id, timer); history.set(id, timer); return id;
    },
    clearTimer(id) { pending.delete(id); }
  });
  const advance = (milliseconds, run = true) => {
    time += milliseconds;
    if (!run) return;
    for (let count = 0; count < 100; count++) {
      const due = [...pending].filter(([, timer]) => timer.at <= time).sort((a, b) => a[1].at - b[1].at);
      if (!due.length) return;
      const [id, timer] = due[0]; pending.delete(id); timer.callback();
    }
    assert.fail("wheel timers did not reach a stable future deadline");
  };
  return { controller, calls, pending, history, advance,
    input: (deltaY, extra = {}) => controller.handle(event({ deltaY, ...extra })),
    setOwner: value => { key = value; }, setScope: value => { scope = value; },
    setGallery: value => { gallery = value; },
    setPointer: value => { pointer = value; }, setLocked: value => { locked = value; },
    setConnected: value => { connected = value; }, setIgnoreUntil: value => { ignoreUntil = value; },
    setNavigationResult: value => { navigationResult = value; },
    now: () => time,
    count: name => calls.filter(call => call.name === name).length
  };
}

{
  const f = fixture();
  for (const detail of [
    { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { defaultPrevented: true },
    { deltaX: 140, deltaY: 90 }, { deltaY: NaN }, { deltaY: Infinity }, { deltaY: -Infinity }
  ]) {
    assert.equal(f.input(100, detail), false, "native modified, handled, horizontal or invalid wheel input must stay unconsumed");
  }
  assert.deepEqual(f.calls, [], "ignored wheel events must not start a drag or navigate");
  f.controller.dispose();
}

{
  const f = fixture();
  assert.equal(f.input(3, { deltaMode: 1 }), true);
  assert.equal(f.count("navigate"), 0);
  f.advance(20);
  assert.equal(f.input(36), true);
  assert.equal(f.count("navigate"), 1, "three line-mode steps must contribute 48 pixels to navigation");
  f.controller.dispose();
}

{
  const f = fixture({ gallery: true });
  assert.equal(f.input(9, { deltaX: 42 }), true);
  assert.equal(f.count("step-gallery"), 0);
  f.advance(30);
  f.input(8, { deltaX: 48 });
  assert.equal(f.count("step-gallery"), 1);
  assert.deepEqual(f.calls.find(call => call.name === "step-gallery").args, [1, { key: "a", scope: "feed:a" }]);
  for (const [deltaX, deltaY] of [[110, 25], [28, 130], [-65, 40], [18, 100]]) {
    f.advance(40);
    assert.equal(f.input(deltaY, { deltaX }), true);
  }
  assert.equal(f.count("step-gallery"), 1, "one horizontal gesture moves one gallery item even when momentum reverses");
  assert.equal(f.count("navigate"), 0, "the Y-dominant tail of a horizontal gesture cannot switch works");
  assert.equal(f.count("drag"), 0, "horizontal swipes do not move the vertical reel stack");
  f.advance(230);
  f.input(0, { deltaX: -1, deltaMode: 2 });
  assert.deepEqual(f.calls.filter(call => call.name === "step-gallery").map(call => call.args[0]), [1, -1]);
  f.advance(230);
  f.input(90);
  assert.equal(f.count("navigate"), 1, "a deliberate vertical gesture after a horizontal one still switches works");
  f.controller.dispose();
}

{
  const f = fixture({ gallery: true });
  f.input(95);
  for (const [gap, deltaX, deltaY] of [[80, 110, 25], [80, 130, 28], [90, 100, 18], [40, 18, 100]]) {
    f.advance(gap);
    f.input(deltaY, { deltaX });
  }
  assert.equal(f.count("navigate"), 1, "diagonal tails keep the vertical gesture consumed across its momentum packets");
  assert.equal(f.count("step-gallery"), 0, "the X-dominant tail of a vertical gesture cannot turn a gallery page");
  f.advance(230);
  f.input(0, { deltaX: -90 });
  assert.equal(f.count("step-gallery"), 1);
  f.controller.dispose();
}

{
  const f = fixture({ gallery: true });
  f.input(9, { deltaX: 48 });
  f.setOwner("replacement");
  f.advance(20);
  assert.equal(f.input(6, { deltaX: 95 }), true);
  assert.equal(f.count("step-gallery"), 0, "a replacement gallery cannot inherit a partially accumulated swipe");
  f.setGallery(false);
  f.advance(20);
  f.input(115, { deltaX: 18 });
  assert.equal(f.count("navigate"), 0, "mixed momentum from a replaced gallery cannot navigate its successor");
  f.advance(230);
  assert.equal(f.input(4, { deltaX: 95 }), false, "horizontal wheel stays native outside a multi-page gallery");
  f.input(115);
  assert.equal(f.count("navigate"), 1);
  f.controller.dispose();
}

{
  const f = fixture({ gallery: true });
  for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { defaultPrevented: true }]) {
    assert.equal(f.input(5, { deltaX: 100, ...extra }), false);
  }
  f.setPointer(true);
  assert.equal(f.input(5, { deltaX: 100 }), false, "wheel cannot take over an active pointer drag");
  f.setPointer(false);
  f.setLocked(true);
  assert.equal(f.input(5, { deltaX: 100 }), true);
  assert.equal(f.count("step-gallery"), 0, "horizontal swipes cannot step during video handoff");
  f.setLocked(false);
  f.advance(230);
  f.input(0, { deltaX: 41 });
  f.controller.cancel();
  f.input(0, { deltaX: 42 });
  assert.equal(f.count("step-gallery"), 0, "cancellation resets an incomplete horizontal gesture");
  f.controller.dispose();
}

{
  const f = fixture();
  assert.equal(f.input(40), true);
  assert.equal(f.count("navigate"), 0);
  assert.equal(f.count("drag"), 1);
  f.advance(20);
  f.input(45);
  assert.equal(f.count("navigate"), 1, "ordinary pixel deltas accumulate into one navigation");
  assert.equal(f.calls.find(call => call.name === "navigate").args[0], 1);
  f.controller.dispose();
}

{
  const f = fixture();
  assert.equal(f.input(1, { deltaMode: 2 }), true);
  assert.equal(f.count("navigate"), 1, "page-mode input must not be dropped by a pixel-noise threshold");
  f.controller.dispose();
}

{
  const f = fixture();
  f.input(100);
  assert.equal(f.count("navigate"), 1);
  f.setOwner("b");
  for (const delta of [45, 30, 20, 12, 6]) { f.advance(25); f.input(delta); }
  assert.equal(f.count("navigate"), 1, "momentum after promotion remains part of the consumed gesture");
  f.advance(240);
  f.input(100);
  assert.equal(f.count("navigate"), 2, "a new gesture after the quiet window is accepted");
  f.controller.dispose();
}

{
  const f = fixture();
  f.input(100);
  f.advance(170, false);
  f.input(-100);
  assert.deepEqual(f.calls.filter(call => call.name === "navigate").map(call => call.args[0]), [1, -1], "a clear reverse gesture must be accepted without waiting for old inertia to time out");
  f.controller.dispose();
}

{
  const f = fixture();
  f.input(100);
  f.setLocked(true);
  f.advance(170, false);
  f.input(-100);
  assert.equal(f.count("navigate"), 1);
  assert.equal(f.calls.find(call => call.name === "queue")?.args[0], -1, "an explicit reverse during handoff retains the latest direction");
  f.controller.dispose();
}

for (const { gap, amount, side = 0, queued } of [
  { gap: 79, amount: -100, queued: false },
  { gap: 80, amount: -82, queued: true },
  { gap: 90, amount: -81, queued: false },
  { gap: 90, amount: -100, side: 12, queued: true },
  { gap: 90, amount: -100, side: 13, queued: false },
  { gap: 119, amount: 105, queued: false },
  { gap: 120, amount: 100, queued: true },
  { gap: 120, amount: 99, queued: false }
]) {
  const f = fixture();
  f.input(100);
  f.setLocked(true);
  f.setIgnoreUntil(f.now() + 180);
  f.advance(gap);
  assert.equal(f.input(amount, { deltaX: side }), true);
  assert.equal(f.count("navigate"), 1);
  assert.deepEqual(f.calls.filter(call => call.name === "queue").map(call => call.args[0]), queued ? [Math.sign(amount)] : [],
    `${gap}ms, (${side}, ${amount}): deliberate wheel packets can cut through an active handoff`);
  f.controller.dispose();
}

{
  const f = fixture();
  f.input(120);
  f.setLocked(true);
  f.setIgnoreUntil(f.now() + 180);
  f.advance(90); f.input(-100);
  for (const amount of [-86, 105, -82, 78, 76, 74]) {
    f.advance(70);
    f.input(amount);
  }
  assert.deepEqual(f.calls.filter(call => call.name === "queue").map(call => call.args[0]), [-1],
    "continuous old-direction or rebound packets cannot overwrite the deliberate queued reverse, even after 400ms");
  f.advance(90); f.input(100);
  assert.deepEqual(f.calls.filter(call => call.name === "queue").map(call => call.args[0]), [-1, 1],
    "a second deliberate reversal wins before animation completes");
  f.controller.dispose();
}

{
  const f = fixture();
  f.input(120);
  f.setOwner("b");
  for (const amount of [108, 100, 94, 88, 85, 83, 82]) {
    f.advance(70);
    f.input(amount);
  }
  assert.equal(f.count("navigate"), 1, "continuous same-direction momentum cannot start a second work after promotion at any gesture age");
  f.advance(170); f.input(100);
  assert.equal(f.count("navigate"), 2, "a genuinely separated packet retains the normal new-gesture path");
  f.controller.dispose();
}

{
  const f = fixture();
  f.input(100);
  f.setLocked(true);
  f.setIgnoreUntil(f.now() + 180);
  f.setScope("another-feed");
  f.advance(95); f.input(-100);
  assert.equal(f.count("queue"), 0, "a replacement scope cannot borrow the prior gesture's fast reverse exception");
  f.setLocked(false);
  f.advance(230); f.input(-100);
  assert.equal(f.count("navigate"), 2, "the new scope accepts its own gesture after idle");
  f.controller.dispose();
}

for (const outgoingTail of [false, true]) {
  const f = fixture();
  f.input(108);
  if (outgoingTail) {
    f.setLocked(true);
    f.advance(158);
    assert.equal(f.input(14, { deltaX: 100 }), false, "horizontal input over an ordinary video stays native");
    f.advance(111);
    f.setLocked(false);
  } else {
    f.advance(65);
  }
  f.setOwner("gallery");
  f.setGallery(true);
  assert.equal(f.input(8, { deltaX: 105 }), true);
  assert.equal(f.count("step-gallery"), 0, "an X-dominant tail of the ordinary reel's vertical gesture cannot turn the incoming gallery");
  f.advance(230);
  assert.equal(f.input(8, { deltaX: 105 }), true);
  assert.equal(f.count("step-gallery"), 1, "an independent X gesture can page the incoming gallery after idle");
  assert.equal(f.count("navigate"), 1);
  f.controller.dispose();
}

{
  const f = fixture();
  f.setPointer(true);
  assert.equal(f.input(100), false, "wheel input cannot take over an active pointer/touch drag");
  assert.equal(f.count("navigate"), 0);
  assert.equal(f.count("drag"), 0);
  f.controller.dispose();
}

for (const takeover of ["pointer", "owner", "scope", "disconnect", "dispose"]) {
  const f = fixture();
  f.input(40);
  const late = [...f.history.values()].map(timer => timer.callback);
  if (takeover === "pointer") { f.setPointer(true); f.controller.cancel(); }
  if (takeover === "owner") f.setOwner("replacement");
  if (takeover === "scope") f.setScope("new feed");
  if (takeover === "disconnect") f.setConnected(false);
  if (takeover === "dispose") f.controller.dispose();
  const mark = f.calls.length;
  f.advance(500, false);
  late.forEach(callback => callback());
  const newCalls = f.calls.slice(mark);
  assert(!newCalls.some(call => ["snap", "cancel-drag", "flush-drag", "navigate", "drag"].includes(call.name)), `${takeover}: a cancelled or obsolete reset cannot alter a new interaction`);
  f.controller.dispose();
}

{
  const f = fixture();
  f.input(40);
  const oldCallbacks = [...f.history.values()].map(timer => timer.callback);
  f.controller.cancel();
  f.advance(20);
  f.input(40);
  const pending = f.pending.size, mark = f.calls.length;
  oldCallbacks.forEach(callback => callback());
  assert.equal(f.pending.size, pending, "a queued cancelled callback cannot clear a newer wheel timer");
  assert.equal(f.calls.length, mark, "a queued cancelled callback cannot snap a newer wheel gesture");
  f.controller.dispose();
  assert.equal(f.pending.size, 0);
  assert.equal(f.input(100), false, "disposed wheel controllers ignore later native events");
}

{
  const f = fixture();
  let finish;
  f.setNavigationResult(new Promise(resolve => { finish = resolve; }));
  f.input(100);
  f.controller.cancel();
  f.advance(20);
  f.input(40);
  assert.equal(f.pending.size, 1);
  finish();
  for (let index = 0; index < 8; index++) await Promise.resolve();
  assert.equal(f.pending.size, 1, "a late navigation completion cannot clear a replacement gesture's reset timer");
  f.controller.dispose();
}

{
  const f = fixture();
  let fail;
  f.setNavigationResult(new Promise((resolve, reject) => { fail = reject; }));
  f.input(100);
  f.controller.cancel();
  f.advance(20); f.input(40);
  fail(new Error("superseded navigation"));
  for (let index = 0; index < 8; index++) await Promise.resolve();
  assert.equal(f.count("error"), 0, "a cancelled navigation cannot surface an obsolete playback error");
  assert.equal(f.pending.size, 1, "an obsolete navigation rejection cannot clear the current reset timer");
  f.controller.dispose();
}

{
  const f = fixture();
  let fail;
  f.setNavigationResult(new Promise((resolve, reject) => { fail = reject; }));
  f.input(100);
  f.controller.cancel({ preserveConsumed: true });
  fail(new Error("current fallback navigation failed"));
  for (let index = 0; index < 8; index++) await Promise.resolve();
  assert.equal(f.count("error"), 1, "a preserved current navigation must still report its own failure");
  assert.equal(f.count("navigate"), 1, "reporting the original navigation failure cannot repeat the action");
  f.controller.dispose();
}

function pageFixture({ galleryCount = 0 } = {}) {
  const calls = [], listeners = new Map(), timers = new Map(), frames = new Map();
  let handle = 0, now = 1000, modal = "", stack, scrubbing = false;
  const state = { activeView: "shortVideos", shortVideo: { current: { id: "a" }, query: "", dragging: false } };
  function node(tagName = "div", names = [], parentElement = null) {
    const classes = new Set(names);
    const styles = new Map(), events = new Map();
    const result = { nodeType: 1, tagName: tagName.toUpperCase(), classes, parentElement, isConnected: true, dataset: {}, attrs: {},
      scrollTop: 0, scrollHeight: 100, clientHeight: 100,
      classList: { add: (...items) => items.forEach(item => classes.add(item)), remove: (...items) => items.forEach(item => classes.delete(item)),
        contains: item => classes.has(item), toggle(item, force) { if (force ?? !classes.has(item)) classes.add(item); else classes.delete(item); } },
      style: {
        setProperty(name, value) { styles.set(name, value); calls.push({ name: "style", node: result, property: name, value }); },
        getPropertyValue: name => styles.get(name) || ""
      },
      addEventListener(name, callback) { events.set(name, callback); },
      removeEventListener(name, callback) { if (events.get(name) === callback) events.delete(name); },
      dispatchEvent(event) { events.get(event.type)?.(event); },
      getAttribute(name) { return this.attrs[name] ?? null; },
      contains(candidate) { for (let current = candidate; current; current = current.parentElement) if (current === this) return true; return false; },
      closest(selector) {
        for (let current = this; current; current = current.parentElement) for (const part of selector.split(",").map(item => item.trim())) {
          const requested = [...part.matchAll(/\.([\w-]+)/g)].map(match => match[1]);
          const tag = /^([a-z]+)/i.exec(part)?.[1];
          const attribute = /^\[([\w-]+)=["']?([^"'\]]+)/.exec(part);
          if (requested.length && requested.every(value => current.classes?.has(value))) return current;
          if (!requested.length && tag && tag.toUpperCase() === current.tagName) return current;
          if (attribute && current.attrs?.[attribute[1]] === attribute[2]) return current;
        }
        return null;
      }, querySelector: () => null
    };
    return result;
  }
  const browser = node("div", ["short-video-browser"]);
  const controlBar = { shortVideoIsScrubbing: () => scrubbing };
  const drawer = node("section", ["short-video-author-panel"], browser);
  browser.matches = selector => selector === ".short-video-browser.is-clear-screen" && browser.classes.has("is-clear-screen");
  const player = node("video", ["short-video-player"]);
  player.dataset = { videoId: "a", shortVideoSourceGeneration: "1", shortVideoSlot: "current" };
  player.attrs.src = "/fixture/a";
  const replaceStack = () => { stack = node("div", ["short-video-reel-stack"], browser); player.parentElement = stack; };
  replaceStack();
  const galleryStage = galleryCount ? node("div", ["short-video-stage", "is-gallery-stage"], stack) : null;
  const gallery = galleryStage ? node("div", ["short-video-gallery-player"], galleryStage) : null;
  if (gallery) {
    gallery.dataset.galleryCount = String(galleryCount);
    gallery.shortVideoGalleryMove = direction => { calls.push({ name: "step-gallery", direction }); return true; };
  }
  const windowDouble = {
    innerHeight: 640, innerWidth: 1280,
    addEventListener(name, callback) { const list = listeners.get(name) || []; list.push(callback); listeners.set(name, list); },
    setTimeout(callback, delay) { const id = ++handle; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(callback) { const id = ++handle; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); }
  };
  const context = vm.createContext({
    state, Math, Number, String, Boolean, Map, Set, Array, Date: { now: () => now },
    window: windowDouble,
    document: { addEventListener() {}, querySelector: selector => modal === "short-video-collection-picker" && selector === ".short-video-collection-picker" ? {} : null },
    els: { workGrid: { querySelector(selector) {
      if (selector === ".short-video-browser") return browser;
      if (selector === ".short-video-control-bar") return controlBar;
      if (modal && modal !== "short-video-collection-picker" && selector.split(",").some(part => part.trim() === `.${modal}`)) {
        return modal === "short-video-author-panel" ? drawer : {};
      }
      return null;
    } } },
    createShortVideoWheelController: options => createShortVideoWheelController({ ...options, now: () => now, setTimer: windowDouble.setTimeout, clearTimer: windowDouble.clearTimeout }),
    shortVideoWheelController: null, wheelLocked: false, wheelIgnoreUntil: 0, queuedAdjacentDirection: 0,
    eventsInstalled: false, touchGestureOwner: null, pointerGestureOwner: null, touchIdentifier: null, pointerIdentifier: null,
    touchBlockedUntilLift: false, touchControlInteraction: false, touchHorizontalDragging: false, pointerHorizontalDragging: false, pointerDragging: false,
    touchStartX: 0, touchStartY: 0, touchDeltaX: 0, touchDeltaY: 0, touchLastX: 0, touchLastY: 0, touchLastAt: 0, touchVelocityX: 0, touchVelocityY: 0,
    pointerStartX: 0, pointerStartY: 0, pointerDeltaX: 0, pointerDeltaY: 0, pointerLastX: 0, pointerLastY: 0, pointerLastAt: 0, pointerVelocityX: 0, pointerVelocityY: 0,
    suppressNextPlayerClick: false, holdSpeedGestureConsumed: false, holdSpeedGestureBlockUntil: 0,
    reelDragRaf: 0, reelDragDeltaY: 0, reelDragOwner: null, reelDragToken: 0, clearReelRebound: null,
    shortVideoNavigationState: null, shortVideoOpenRequestId: 0,
    SHORT_VIDEO_WHEEL_DISTANCE: 82, WHEEL_GESTURE_IDLE_MS: 220, WHEEL_NEW_GESTURE_GAP_MS: 160,
    activeReelStack: () => stack, activePlayer: () => player, activeGalleryPlayer: () => gallery,
    isGalleryPost: () => Boolean(gallery),
    stepActiveGallery: direction => gallery?.shortVideoGalleryMove(direction),
    shortVideoNavigationScope: () => state.shortVideo.query,
    openAdjacent: direction => { calls.push({ name: "navigate", direction }); return Promise.resolve(); },
    applyDragDelta: delta => { stack.style.setProperty("--short-video-drag-y", `${delta}px`); },
    clearBoundaryPulse() {}, handleShortVideoVisibilityChange() {}, syncShortVideoFullscreenControls() {}, flushActiveShortVideoWatch() {},
    handleShortVideoFullscreenChange() {}, handleShortVideoPictureInPictureChange() {},
    shortVideoFullscreenController: null, cancelShortVideoFullscreen() {},
    cancelShortVideoNativePlaybackModes() {},
    handleShortVideoPageHide() {}, handleShortVideoPageShow() {},
    clearPendingPlayerClick() {}, showError: error => { throw error; },
    isShortVideoAuthorIndexPage: () => false, shouldHandleShortVideoShortcut: () => false
  });
  const ownerStart = source.indexOf("  function hasShortVideoBrowseOverlay(");
  const ownerEnd = source.indexOf("  function installBrowseEvents(", ownerStart);
  assert(ownerStart >= 0 && ownerEnd > ownerStart);
  vm.runInContext([source.slice(ownerStart, ownerEnd), ...[
    "installBrowseEvents", "getShortVideoWheelController", "handleWheelSwipe", "scheduleWheelGestureRelease",
    "isShortVideoOverlayTarget", "isShortVideoKeyboardControl", "isHorizontalSwipe",
    "scheduleReelDragDelta", "flushReelDragDelta", "cancelReelDragDelta", "snapStackBack"
  ].map(sourceFunction), "installBrowseEvents();"].join("\n"), context);
  const dispatch = (name, extra = {}) => {
    const value = event({ target: player, pointerType: "mouse", pointerId: 1, isPrimary: true, button: 0, clientX: 180, clientY: 500, ...extra });
    for (const callback of listeners.get(name) || []) callback(value);
    return value;
  };
  return { context, calls, state, node, player, browser, gallery, timers, frames, dispatch, replaceStack,
    get stack() { return stack; },
    setModal(value, ariaModal = "false") { modal = value; drawer.attrs["aria-modal"] = ariaModal; },
    setScrubbing: value => { scrubbing = value; },
    advance: value => { now += value; },
    dispose() { context.shortVideoWheelController?.dispose(); }
  };
}

for (const boundary of [false, true]) {
  const f = pageFixture();
  const mode = boundary ? "is-boundary-rebounding" : "is-rebounding";
  f.stack.classes.add("is-dragging");
  if (boundary) f.stack.classes.add("is-boundary-start");
  f.stack.style.setProperty("--short-video-drag-y", "24px");
  f.context.snapStackBack();
  assert(f.stack.classes.has(mode), "the progress strip remains protected while a displaced reel returns");
  const oldFallback = [...f.timers.values()][0].callback;
  assert.equal(f.stack.style.getPropertyValue("--short-video-drag-y"), "0px");
  f.context.snapStackBack();
  f.stack.dispatchEvent({ type: "transitionend", target: f.stack, propertyName: "right" });
  assert(f.stack.classes.has(mode), "repeated cancellation and unrelated transitions cannot end a return");
  f.stack.dispatchEvent({ type: "transitionend", target: f.stack, propertyName: "transform" });
  assert.equal(f.stack.classes.has(mode), false, "the transform reaching its origin immediately restores the strip");
  assert.equal(f.context.clearReelRebound, null);
  assert.equal(f.timers.size, 0, "finishing the transform cancels its fallback timer");
  if (!boundary) {
    f.stack.style.setProperty("--short-video-drag-y", "-16px");
    f.context.snapStackBack();
    oldFallback();
    assert(f.stack.classes.has(mode), "an overdue callback cannot expose the segments during a newer return");
    [...f.timers.values()][0].callback();
    assert.equal(f.stack.classes.has(mode), false, "the fallback restores the strip when the end event is missing");
  }
  f.dispose();
}

for (const extra of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { deltaX: 140, deltaY: 90 }, { defaultPrevented: true }]) {
  const f = pageFixture();
  const input = f.dispatch("wheel", { deltaY: 100, ...extra });
  assert.equal(input.defaultPrevented, Boolean(extra.defaultPrevented), "the installed native handler must leave zoom, horizontal and previously handled events to their owners");
  assert(!f.calls.some(call => call.name === "navigate"));
  f.dispose();
}

for (const kind of ["input", "caption", "picker"]) {
  const f = pageFixture();
  let target = f.player;
  if (kind === "input") target = f.node("input", [], f.browser);
  if (kind === "caption") {
    const copy = f.node("div", ["short-video-caption-copy", "is-expanded"], f.browser);
    target = f.node("p", [], copy); target.scrollHeight = 500; target.clientHeight = 100;
    copy.querySelector = selector => selector === "p" ? target : null;
  }
  if (kind === "picker") f.setModal("short-video-collection-picker");
  const input = f.dispatch("wheel", { target, deltaY: 100 });
  assert.equal(input.defaultPrevented, false, `${kind}: native scrolling is preserved before preventDefault`);
  assert(!f.calls.some(call => call.name === "navigate"));
  f.dispose();
}

{
  const f = pageFixture({ galleryCount: 6 });
  const target = f.node("img", ["short-video-gallery-image"], f.gallery);
  assert.equal(f.dispatch("wheel", { target, deltaX: 90, deltaY: 10 }).defaultPrevented, true);
  f.advance(20);
  assert.equal(f.dispatch("wheel", { target, deltaX: 16, deltaY: 115 }).defaultPrevented, true);
  assert.deepEqual(f.calls.filter(call => call.name === "step-gallery").map(call => call.direction), [1]);
  assert.equal(f.calls.some(call => call.name === "navigate"), false);
  f.advance(230);
  const copy = f.node("div", ["short-video-caption-copy", "is-expanded"], f.gallery);
  const paragraph = f.node("p", [], copy);
  paragraph.scrollHeight = 500;
  copy.querySelector = selector => selector === "p" ? paragraph : null;
  assert.equal(f.dispatch("wheel", { target: paragraph, deltaX: 100, deltaY: 9 }).defaultPrevented, false,
    "gallery wheel routing must preserve an expanded caption's native scrolling");
  f.setModal("short-video-collection-picker");
  assert.equal(f.dispatch("wheel", { target, deltaX: 100, deltaY: 9 }).defaultPrevented, false,
    "a gallery underneath a picker must never receive wheel navigation");
  assert.equal(f.calls.filter(call => call.name === "step-gallery").length, 1);
  f.dispose();
}

{
  const f = pageFixture({ galleryCount: 1 });
  assert.equal(f.dispatch("wheel", { target: f.gallery, deltaX: 100, deltaY: 9 }).defaultPrevented, false,
    "a single-image gallery has no horizontal wheel action");
  assert.equal(f.calls.some(call => call.name === "step-gallery"), false);
  f.dispose();
}

for (const { label, modal = "short-video-author-panel", clear = true, galleryCount = 6, ariaModal = "false", allowed = false } of [
  { label: "concealed desktop drawer", allowed: true },
  { label: "visible desktop drawer", clear: false },
  { label: "modal drawer", ariaModal: "true" },
  { label: "ordinary video's concealed desktop drawer", galleryCount: 0, allowed: true },
  { label: "search overlay", modal: "short-video-search-overlay" },
  { label: "settings overlay", modal: "short-video-more-overlay" },
  { label: "share overlay", modal: "short-video-share-panel" },
  { label: "collection picker", modal: "short-video-collection-picker" }
]) {
  const f = pageFixture({ galleryCount });
  if (clear) f.browser.classes.add("is-clear-screen");
  f.setModal(modal, ariaModal);
  const target = f.gallery || f.player;
  const canFlipGallery = allowed && galleryCount > 1;
  assert.equal(f.dispatch("wheel", { target, deltaX: 100, deltaY: 0 }).defaultPrevented, canFlipGallery, `${label}: horizontal wheel`);
  f.advance(230);
  assert.equal(f.dispatch("wheel", { target, deltaX: 0, deltaY: 100 }).defaultPrevented, allowed, `${label}: vertical wheel`);
  assert.deepEqual(f.calls.filter(call => call.name === "step-gallery").map(call => call.direction), canFlipGallery ? [1] : [],
    `${label}: horizontal wheel stays within the gallery`);
  assert.deepEqual(f.calls.filter(call => call.name === "navigate").map(call => call.direction), allowed ? [1] : [],
    `${label}: vertical wheel hands off to the next work`);
  f.dispose();
}

{
  const f = pageFixture();
  const input = f.dispatch("wheel", { deltaY: 1, deltaMode: 2 });
  assert.equal(input.defaultPrevented, true);
  assert.equal(f.calls.filter(call => call.name === "navigate").length, 1, "page-mode input reaches the current page's navigation callback");
  f.dispose();
}

{
  const f = pageFixture();
  f.setScrubbing(true);
  for (const extra of [{ deltaY: 125 }, { deltaY: -125 }, { deltaY: 125, ctrlKey: true }]) {
    assert.equal(f.dispatch("wheel", extra).defaultPrevented, false, "captured seeks reserve the reel without stealing native wheel gestures");
  }
  assert.equal(f.stack.classes.has("is-dragging"), false);
  assert.equal(f.calls.some(call => call.name === "navigate"), false, "wheel over the stage cannot switch the work during a seek");
  f.setScrubbing(false);
  assert.equal(f.dispatch("wheel", { deltaY: 125 }).defaultPrevented, true);
  assert.equal(f.calls.filter(call => call.name === "navigate").length, 1, "a wheel gesture can switch works after the seek releases capture");
  f.dispose();
}

for (const takeover of ["pointer", "route"]) {
  const f = pageFixture();
  f.dispatch("wheel", { deltaY: 40 });
  const oldReset = [...f.timers.values()][0].callback;
  if (takeover === "route") { f.replaceStack(); f.state.shortVideo.current = { id: "b" }; }
  f.dispatch("pointerdown"); f.advance(40); f.dispatch("pointermove", { clientY: 300 });
  assert.equal(f.stack.classes.has("is-dragging"), true);
  const frameCount = f.frames.size;
  oldReset();
  assert.equal(f.stack.classes.has("is-dragging"), true, `${takeover}: a queued old wheel reset cannot snap a current pointer drag`);
  assert.equal(f.frames.size, frameCount, `${takeover}: a queued old wheel reset cannot cancel the pointer frame`);
  f.dispose();
}

console.log("short-video-wheel: native event gates, axis ownership, one-step gallery momentum, vertical handoff and timer ownership passed");
