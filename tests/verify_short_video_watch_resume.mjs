import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createShortVideoWatchResumeController } from "../public/modules/short-videos/watch-resume-controller.js";
import { createShortVideoPlayerSourceLifecycle } from "../public/modules/short-videos/player-source-lifecycle.js";

// Exercise the production page adapter, frame waiter and source lifecycle with
// controlled media events/paint/RAF. No service, database or media is accessed.
const source = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8");
function takeFunction(name, next) {
  const start = source.indexOf(`  function ${name}(`), end = source.indexOf(`  function ${next}(`, start);
  assert(start >= 0 && end > start);
  return source.slice(start, end);
}
const settle = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
class Media extends EventTarget {
  constructor() {
    super(); this.dataset = { videoId: "A", shortVideoSlot: "current", shortVideoSourceGeneration: "1" };
    this.isConnected = true; this.src = "/fixture/A.mp4"; this.readyState = 2; this.duration = 60;
    this.time = 0; this.paused = false; this.ended = false; this.error = null; this.ghost = false;
    this.muted = false; this.seeking = false;
    this.frameId = 0; this.frames = new Map(); this.listeners = new Map();
    this.classList = { contains: name => name === "is-ghost" && this.ghost };
  }
  addEventListener(name, callback, options) { super.addEventListener(name, callback, options); this.listeners.set(callback, name); }
  removeEventListener(name, callback, options) { super.removeEventListener(name, callback, options); this.listeners.delete(callback); }
  getAttribute(name) { return name === "src" ? this.src : null; }
  pause() { this.paused = true; this.emit("pause"); }
  get currentSrc() { return this.src; }
  get currentTime() { return this.time; }
  set currentTime(value) {
    if (this.rejectSeek) throw new Error("fixture cannot seek");
    this.time = value;
    this.seeking = true;
    if (this.dropReadinessOnSeek) this.readyState = 1;
    if (!this.delaySeekingEvent) this.emit("seeking");
  }
  emit(name) {
    if (name === "seeked") this.seeking = false;
    this.dispatchEvent(new Event(name));
  }
  requestVideoFrameCallback(callback) { const id = ++this.frameId; this.frames.set(id, callback); return id; }
  cancelVideoFrameCallback(id) { this.frames.delete(id); }
  paint(mediaTime = this.currentTime) {
    const callbacks = [...this.frames.values()];
    this.frames.clear();
    callbacks.forEach(callback => callback(0, { mediaTime }));
  }
  load() { this.readyState = 0; this.time = 0; this.error = null; this.seeking = false; this.emit("emptied"); this.emit("loadstart"); }
}
function fixture({ watch = { progressMs: 12000 }, resume = true, pendingSeek = null, gated = false } = {}) {
  let now = 1000, sequence = 0, active, scope = "scope-a";
  const frames = new Map(), cancelledFrames = new Map(), timers = new Map(), writes = [], toasts = [], soundResumes = [], playbackStarts = [];
  const clock = {
    requestAnimationFrame(callback) { const id = ++sequence; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { if (frames.has(id)) cancelledFrames.set(id, frames.get(id)); frames.delete(id); },
    setTimeout(callback, delay = 0) { const id = ++sequence; timers.set(id, { callback, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  globalThis.window = clock;
  const player = new Media(), stage = { isConnected: true }, surfaceAbort = new AbortController();
  const video = { id: "A", ...(watch === undefined ? {} : { watch }) };
  const state = { activeView: "shortVideos", shortVideo: { current: video, muted: false } };
  active = player;
  const env = { window: clock, Event, AbortController, state, createShortVideoWatchResumeController,
    activePlayer: () => active, shortVideoWatchWriteController: null,
    shortVideoSeekCheckpoints: { read: () => pendingSeek === null ? null : { checkpoint: { progressMs: pendingSeek } } },
    shortVideoOpenRequestId: 1, shortVideoNavigationState: {}, shortVideoNavigationScope: () => scope,
    persistShortVideoWatch: (item, media, options) => writes.push({ video: item, time: media.currentTime, options }),
    resumeActiveSound({ startPlayer, showRestoredFrame } = {}) {
      soundResumes.push({ time: player.currentTime, held: player.dataset.shortVideoWatchGated === "1" });
      player.muted = state.shortVideo.muted;
      if (startPlayer === player) {
        playbackStarts.push({ time: player.currentTime, wasPaused: player.paused, showRestoredFrame });
        player.paused = false;
      }
    },
    showBrowserToast: message => toasts.push(message), formatSeconds: seconds => String(seconds), markShortVideoPerformance() {} };
  player.closest = () => stage;
  const handlers = vm.runInNewContext(`${takeFunction("shortVideoPlaybackWatch", "persistShortVideoWatch")}\n${takeFunction("waitForVideoFirstFrame", "resumeActiveSound")}\n({ bind: bindShortVideoWatchTracking, hold: holdShortVideoWatchPresentation, wait: waitForVideoFirstFrame });`, env);
  if (gated) {
    assert.equal(handlers.hold(player, video), true);
    player.dropReadinessOnSeek = true;
  }
  handlers.bind(stage, player, video, { resume });
  const lifecycle = createShortVideoPlayerSourceLifecycle({ markPerformance() {}, playbackUrl: () => player.src, waitForFirstFrame: handlers.wait });
  const raf = async () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); await settle(); };
  const paint = async mediaTime => { player.paint(mediaTime); await settle(); };
  const tick = async delay => {
    const end = now + delay;
    for (;;) {
      const next = [...timers].filter(([, value]) => value.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at; timers.delete(next[0]); next[1].callback(); await settle();
    }
    now = end; await settle();
  };
  const metadata = () => {
    player.readyState = 2; player.emit("loadedmetadata"); player.emit("loadeddata");
    // The page also observes painted frames independently of resume eligibility.
    void handlers.wait(player, 1800, { signal: surfaceAbort.signal });
  };
  const restore = async () => { metadata(); await paint(); await raf(); player.emit("seeked"); };
  return { player, stage, state, env, handlers, lifecycle, writes, toasts, soundResumes, playbackStarts, frames, cancelledFrames, timers,
    raf, paint, tick, metadata, restore, setActive: value => { active = value; }, setScope: value => { scope = value; },
    loadMetadata() { player.readyState = 1; player.emit("loadedmetadata"); },
    targetReady() { player.readyState = 2; player.emit("seeked"); player.emit("canplay"); },
    hydrate(next) { state.shortVideo.current = next; handlers.bind(stage, player, next, { resume }); },
    dispose: () => { player.shortVideoDisposeWatchResume(); surfaceAbort.abort(); } };
}

for (const paintBeforeSeeked of [false, true]) {
  const f = fixture({ gated: true });
  assert.equal(f.player.dataset.shortVideoWatchGated, "1");
  assert.equal(f.player.muted, true, "a saved point holds sound before any source metadata or play event");
  f.loadMetadata();
  assert.equal(f.player.currentTime, 12, "gated playback seeks on metadata before any paint");
  assert.equal(f.player.paused, true, "the native clock does not advance before showing the saved frame");
  f.player.paused = false;
  f.player.emit("play");
  assert.equal(f.player.paused, true, "a stale startup play cannot move the clock during the saved seek");
  f.player.dataset.shortVideoFrameReady = "1";
  f.player.emit("shortvideoframeready");
  await f.paint(0);
  if (paintBeforeSeeked) await f.paint(12.04);
  else f.targetReady();
  assert.equal(f.player.dataset.shortVideoWatchGated, "1", "neither a matching paint nor seeked alone releases the gate");
  assert.equal(f.player.muted, true);
  assert.deepEqual(f.soundResumes, []);
  assert.deepEqual(f.writes, [], "initial frame readiness must not overwrite the saved time");
  assert.deepEqual(f.toasts, []);
  if (paintBeforeSeeked) f.targetReady();
  else {
    await f.paint(0);
    assert.equal(f.player.dataset.shortVideoWatchGated, "1", "a stale zero frame after seeked cannot release presentation");
    await f.paint(12.04);
  }
  assert.equal(f.player.dataset.shortVideoWatchGated, undefined);
  assert.equal(f.player.muted, false);
  assert.deepEqual(f.soundResumes, [{ time: 12, held: false }], "normal sound resumes only after the gate releases at the target");
  assert.deepEqual(f.playbackStarts, [{ time: 12, wasPaused: true, showRestoredFrame: true }]);
  assert.equal(f.writes.at(-1).time, 12);
  f.dispose();
}

for (const failure of ["deadline", "seek rejected"]) {
  const f = fixture({ gated: true });
  f.player.rejectSeek = failure === "seek rejected";
  f.loadMetadata();
  if (failure === "deadline") {
    await f.tick(2900);
    assert.equal(f.player.dataset.shortVideoWatchGated, "1");
    f.player.time = 0;
    await f.tick(200);
  }
  assert.equal(f.player.dataset.shortVideoWatchGated, undefined, "a failed resume cannot trap the viewer behind the poster");
  assert.deepEqual(f.soundResumes, [{ time: 0, held: false }]);
  f.player.rejectSeek = false;
  f.targetReady(); f.player.emit("playing"); f.player.emit("timeupdate");
  assert.equal(f.player.shortVideoFlushWatch(), false);
  assert.deepEqual(f.writes, [], "a failed resume keeps the earlier saved viewing position");
  f.dispose();
}

{
  const f = fixture({ watch: { progressMs: 200 }, pendingSeek: 32000 });
  await f.restore();
  assert.equal(f.player.currentTime, 32, "opening another document can restore the pending seek ahead of older server progress");
  f.dispose();
}

for (const change of [
  f => { f.player.src = "/fixture/new-source.mp4"; },
  f => { f.state.shortVideo.current = { id: "B" }; },
  f => { f.setScope("scope-b"); },
]) {
  const f = fixture(); f.metadata(); await f.paint();
  change(f); f.player.time = 7;
  await f.raf();
  assert.equal(f.player.currentTime, 7, "old restore RAF cannot seek a different source/role/navigation owner");
  assert.equal(f.writes.length, 0);
  f.dispose();
}

for (const change of [
  f => { f.player.ghost = true; f.player.dataset.shortVideoSlot = "prev"; },
  f => { f.player.dataset.shortVideoSourceGeneration = "2"; },
  f => { f.player.dataset.shortVideoPromotedAt = "2"; },
  f => { f.env.shortVideoNavigationState = {}; },
  f => { f.state.shortVideo.current = { id: "B" }; }
]) {
  const f = fixture(); await f.restore(); const before = f.writes.length;
  f.player.readyState = 1; f.player.currentTime = 20; change(f);
  f.player.time = 0; f.player.readyState = 2; f.player.emit("seeked");
  assert.equal(f.writes.length, before, "late seeked cannot save zero for a different source/role/navigation owner");
  f.dispose();
}
{
  const f = fixture(); f.metadata(); await f.paint();
  f.player.shortVideoCancelWatchResume(); f.player.paused = true; f.player.emit("pause");
  await f.raf();
  assert.equal(f.player.shortVideoFlushWatch(), false, "pausing an initial zero frame is not a seek to zero");
  assert.equal(f.writes.length, 0);
  f.player.currentTime = 0;
  assert.equal(f.player.shortVideoFlushWatch(), true, "an explicit seek to zero is a valid new position");
  assert.equal(f.writes.at(-1).time, 0);
  f.dispose();
}
{
  const f = fixture(); f.metadata(); await f.paint();
  f.player.shortVideoCancelWatchResume(); f.player.paused = true; f.player.emit("pause");
  f.lifecycle.ensureShortVideoPlayerSource(f.player, f.state.shortVideo.current, { forceReload: true });
  f.metadata(); await f.paint(); await f.raf();
  assert.equal(f.player.currentTime, 0, "source reload cannot revive a resume choice cancelled by the user");
  assert.equal(f.writes.length, 0, "the cancelled initial zero also stays protected after reload");
  f.dispose();
}

{
  const f = fixture(); await f.restore();
  f.player.currentTime = 25; f.player.emit("timeupdate");
  const count = f.writes.length;
  f.player.ghost = true; f.player.dataset.shortVideoSlot = "prev"; f.player.time = 0;
  f.player.emit("pause"); f.player.emit("timeupdate"); f.player.emit("ended");
  assert.equal(f.writes.length, count, "offscreen warmup pause/reset/ended cannot overwrite active progress");
  f.dispose();
}
{
  const f = fixture({ watch: null });
  // A minimal incoming item can receive its watch metadata after promotion.
  delete f.state.shortVideo.current.watch;
  f.metadata(); await f.raf();
  assert.equal(f.player.dataset.watchRestored, undefined); assert.equal(f.writes.length, 0);
  f.hydrate({ id: "A", watch: { progressMs: 12000 } }); await f.paint(); await f.raf();
  assert.equal(f.player.currentTime, 12, "late detail watch metadata resumes the still untouched item");
  f.dispose();
}
{
  const f = fixture(); delete f.state.shortVideo.current.watch;
  f.metadata(); await f.raf(); f.player.currentTime = 7;
  f.hydrate({ id: "A", watch: { progressMs: 12000 } }); await f.raf();
  assert.equal(f.player.currentTime, 7, "late metadata cannot undo the user's earlier seek");
  f.player.dataset.shortVideoFrameReady = "1"; f.player.emit("shortvideoframeready");
  assert.equal(f.writes.at(-1).time, 7);
  f.dispose();
}

for (const resume of [true, false]) {
  const f = fixture({ resume }); await f.restore();
  f.player.currentTime = 25; f.player.emit("timeupdate");
  const before = f.writes.length;
  // Invoke the production lifecycle, including its pre-load resume hook.
  f.lifecycle.ensureShortVideoPlayerSource(f.player, f.state.shortVideo.current, { forceReload: true });
  assert.equal(f.player.currentTime, 0); assert.equal(f.player.shortVideoFlushWatch(), false);
  f.metadata(); f.player.emit("playing"); f.player.emit("pause");
  f.hydrate({ id: "A", watch: { progressMs: 3000 } });
  assert.equal(f.writes.length, before, "new-source zero cannot persist while its restore awaits a frame");
  await f.paint();
  f.player.emit("timeupdate");
  assert.equal(f.writes.length, before, "even a real frame at source time zero cannot bypass the restore RAF");
  await f.raf();
  assert.equal(f.player.currentTime, 25, "reload recovers the last valid current position even for resume:false promotion");
  assert.deepEqual(f.writes.slice(before).map(write => write.time), [25]);
  f.dispose();
}

console.log("Short-video watch resume verification passed.");
