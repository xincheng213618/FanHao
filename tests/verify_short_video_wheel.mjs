import assert from "node:assert/strict";
import { createShortVideoWheelController } from "../public/modules/short-videos/wheel-controller.js";

// Exercise actual wheel state and event dispatch with an explicit clock. Timer
// callbacks can be delivered after cancellation to reproduce queued callbacks
// racing a pointer gesture, route replacement or controller disposal.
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

console.log("short-video-wheel: axis ownership, gallery momentum and timer cancellation passed");
