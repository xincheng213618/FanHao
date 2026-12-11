import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createShortVideoWatchResumeController } from "../public/modules/short-videos/watch-resume-controller.js";
import { createShortVideoPlayerSourceLifecycle } from "../public/modules/short-videos/player-source-lifecycle.js";
import { createShortVideoWatchWriteController } from "../public/modules/short-videos/watch-write-controller.js";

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
function fixture({ watch = { progressMs: 12000 }, resume = true, queue = null, pendingSeek = null, gated = false } = {}) {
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
    activePlayer: () => active, shortVideoWatchWriteController: queue,
    shortVideoSeekCheckpoints: { read: () => pendingSeek === null ? null : { checkpoint: { progressMs: pendingSeek } } },
    shortVideoOpenRequestId: 1, shortVideoNavigationState: {}, shortVideoNavigationScope: () => scope,
    persistShortVideoWatch: (item, media, options) => writes.push({ video: item, time: media.currentTime, options }),
    stopShortVideoSoundPreview() {}, cancelShortVideoAutoNext() {}, syncActiveControlBar() {}, showKeyboardSeekFeedback() {},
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
  const handlers = vm.runInNewContext(`${takeFunction("shortVideoPlaybackWatch", "persistShortVideoWatch")}\n${takeFunction("waitForVideoFirstFrame", "resumeActiveSound")}\n${takeFunction("seekActiveVideo", "showKeyboardSeekFeedback")}\n({ bind: bindShortVideoWatchTracking, hold: holdShortVideoWatchPresentation, wait: waitForVideoFirstFrame, seek: seekActiveVideo, replaceWait(fn) { waitForVideoFirstFrame = fn; } });`, env);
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
    setPendingSeek: value => { pendingSeek = value; },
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
  assert.deepEqual(f.toasts, ["已续播至 12"]);
  assert.equal(f.writes.at(-1).time, 12);
  f.dispose();
}

for (const hasFrameCallback of [false, true]) {
  const f = fixture({ gated: true });
  if (!hasFrameCallback) f.player.requestVideoFrameCallback = undefined;
  f.state.shortVideo.muted = true;
  f.loadMetadata(); f.targetReady();
  if (hasFrameCallback) {
    await f.tick(100);
    assert.equal(f.player.dataset.shortVideoWatchGated, "1", "give a native target frame time to arrive first");
    await f.tick(150);
  }
  assert.equal(f.player.dataset.shortVideoWatchGated, undefined);
  assert.equal(f.player.muted, true, "temporary hold honors the latest selected mute state when released");
  assert.equal(f.player.paused, false, "muted viewing still starts at the equal saved point");
  assert.deepEqual(f.toasts, ["已续播至 12"]);
  assert.equal(f.writes.at(-1).time, 12);
  f.dispose();
}

{
  const f = fixture({ gated: true });
  f.loadMetadata();
  f.player.shortVideoRecoveryPlaybackIntent = () => true;
  assert.equal(f.handlers.seek(5), true);
  assert.deepEqual(f.writes.map(write => write.time), [17]);
  assert.deepEqual(f.playbackStarts, [{ time: 17, wasPaused: true, showRestoredFrame: undefined }]);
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
  assert.deepEqual(f.toasts, []);
  f.dispose();
}

for (const action of ["pause", "seek", "source replacement", "dispose"]) {
  const f = fixture({ gated: true });
  f.loadMetadata();
  const staleFrames = [...f.player.frames.values()];
  if (action === "pause") {
    f.player.paused = true;
    f.player.shortVideoCancelWatchResume();
  }
  if (action === "seek") assert.equal(f.handlers.seek(5), true);
  if (action === "source replacement") f.lifecycle.ensureShortVideoPlayerSource(f.player, f.state.shortVideo.current, { source: "/fixture/replacement.mp4", forceReload: true });
  if (action === "dispose") { f.setActive(new Media()); f.dispose(); }
  const time = f.player.currentTime;
  const muted = f.player.muted;
  staleFrames.forEach(callback => callback(0, { mediaTime: 12 }));
  await settle();
  assert.equal(f.player.currentTime, time, `${action}: a stale presentation cannot seek`);
  assert.equal(f.player.muted, muted, `${action}: a stale presentation cannot change audio`);
  assert.deepEqual(f.soundResumes, [], `${action}: a canceled owner cannot restart sound`);
  assert.deepEqual(f.writes.map(write => write.time), action === "seek" ? [17] : []);
  assert.deepEqual(f.toasts, []);
  if (action === "pause" || action === "seek") {
    assert.equal(f.player.dataset.shortVideoWatchGated, undefined);
    assert.equal(f.player.muted, false, "canceling the temporary hold restores the chosen mute state without restarting");
  }
  f.dispose();
}

{
  const f = fixture({ watch: { progressMs: 200 }, pendingSeek: 32000 });
  await f.restore();
  assert.equal(f.player.currentTime, 32, "opening another document can restore the pending seek ahead of older server progress");
  f.dispose();
}

for (const progressMs of [0, 850]) {
  const f = fixture({ watch: { progressMs: 4000 }, pendingSeek: progressMs });
  f.player.time = .2;
  await f.restore();
  assert.equal(f.player.currentTime, progressMs / 1000, "reopening must restore an explicit unsaved seek inside the ordinary start threshold");
  assert.equal(f.writes.at(-1)?.options.recoveredSeekTarget, progressMs / 1000, "the resumed write confirms the exact stored seek");
  f.dispose();
}

for (const target of [.85, 59.3]) {
  const f = fixture({ watch: { progressMs: 4000 }, pendingSeek: Math.round(target * 1000), gated: true });
  f.loadMetadata();
  assert.equal(f.player.currentTime, target, "an explicit unsaved seek near either edge must survive reopening");
  f.player.time = target + .017;
  f.targetReady(); await f.paint(target + .02);
  assert.equal(f.writes.at(-1)?.time, target + .017);
  assert.equal(f.writes.at(-1)?.options.recoveredSeekTarget, target, "frame timing must not replace the seek position awaiting confirmation");
  f.dispose();
}

for (const next of [0, .85]) {
  const f = fixture({ gated: true, pendingSeek: 12000 });
  f.loadMetadata();
  assert.equal(f.player.currentTime, 12);
  f.setPendingSeek(Math.round(next * 1000));
  f.targetReady(); await f.paint(12);
  assert.equal(f.player.currentTime, next, "a gated restore must reread a newer pending seek before publishing its first frame");
  assert.deepEqual(f.writes, [], "the earlier session position must not be written or confirmed");
  assert.deepEqual(f.toasts, []);
  assert.equal(f.player.paused, true);
  f.targetReady(); await f.paint(next);
  assert.deepEqual(f.writes.map(write => [write.time, write.options.recoveredSeekTarget]), [[next, next]]);
  f.dispose();
}

for (const gated of [false, true]) {
  const f = fixture({ gated, watch: { progressMs: 850 }, pendingSeek: 850 });
  if (gated) f.loadMetadata(); else f.metadata();
  f.setPendingSeek(null);
  if (gated) { f.targetReady(); await f.paint(.85); }
  else { await f.paint(); await f.raf(); }
  assert.equal(f.player.currentTime, .85, "acknowledgement of the same explicit seek must not reset the pending presentation");
  assert.deepEqual(f.writes.map(write => write.time), [.85]);
  f.dispose();
}

for (const [progressMs, target] of [[24000, 24], [59000, 0]]) {
  const f = fixture({ gated: true });
  f.loadMetadata();
  const retired = [...f.player.frames.values()];
  f.hydrate({ id: "A", watch: { progressMs } });
  assert.equal(f.player.currentTime, target, "fresh details can retarget a gated resume without waiting for the old frame");
  retired.forEach(callback => callback(0, { mediaTime: 12 }));
  await settle();
  assert.deepEqual(f.writes, []);
  f.targetReady(); await f.paint(target);
  assert.deepEqual(f.writes.map(write => write.time), [target]);
  assert.deepEqual(f.toasts, target ? [`已续播至 ${target}`] : []);
  f.dispose();
}
{
  const f = fixture({ watch: { progressMs: 12000, completed: true, completedCount: 1 } });
  f.metadata();
  assert.equal(f.player.shortVideoWatchCanPersist(), false);
  assert.equal(f.player.shortVideoFlushWatch(), false, "leaving before resume cannot overwrite the saved point with zero");
  await f.paint(); await f.raf();
  assert.equal(f.player.currentTime, 12, "sticky historical completion does not suppress the latest middle position");
  assert.deepEqual(f.writes.map(write => write.time), [12]);
  assert.equal(f.toasts.length, 1);
  assert.equal(f.player.shortVideoWatchCanPersist(), true);
  f.dispose();
}
for (const progressMs of [0, 1499, 59000, 60000, NaN, Infinity]) {
  const f = fixture({ watch: { progressMs, completed: true } });
  f.metadata(); await f.raf();
  assert.equal(f.player.currentTime, 0, `ineligible saved point ${progressMs} starts at zero`);
  assert.equal(f.toasts.length, 0);
  assert.equal(f.writes.length, 0, "unpainted bootstrap must not persist zero");
  f.player.dataset.shortVideoFrameReady = "1"; f.player.emit("shortvideoframeready");
  assert.equal(f.writes[0].time, 0);
  f.dispose();
}
for (const progressMs of [1500, 58500]) {
  const f = fixture({ watch: { progressMs } }); await f.restore();
  assert.equal(f.player.currentTime, progressMs / 1000, "the existing inclusive 1.5s bounds remain unchanged");
  f.dispose();
}
{
  const f = fixture(); f.player.duration = NaN; f.metadata(); await f.paint(); await f.raf();
  assert.equal(f.player.dataset.watchRestored, undefined); assert.equal(f.writes.length, 0);
  f.player.duration = 60; f.player.emit("loadedmetadata"); await settle(); await f.raf();
  assert.equal(f.player.currentTime, 12, "unknown duration waits for valid metadata instead of accepting zero");
  f.dispose();
}
for (const change of [
  f => { f.player.src = "/fixture/new-source.mp4"; },
  f => { f.player.dataset.shortVideoSourceGeneration = "2"; },
  f => { f.player.dataset.shortVideoPlaybackIntentGeneration = "2"; },
  f => { f.player.dataset.shortVideoPromotedAt = "2"; },
  f => { f.player.dataset.shortVideoWarmScheduleToken = "2"; },
  f => { f.player.dataset.shortVideoSlot = "prev"; f.player.ghost = true; },
  f => { f.player.isConnected = false; },
  f => { f.stage.isConnected = false; },
  f => { f.state.activeView = "library"; },
  f => { f.state.shortVideo.current = { id: "B" }; },
  f => { f.env.shortVideoOpenRequestId = 2; },
  f => { f.env.shortVideoNavigationState = {}; },
  f => { f.setScope("scope-b"); },
  f => { f.setActive(new Media()); }
]) {
  const f = fixture(); f.metadata(); await f.paint();
  change(f); f.player.time = 7;
  await f.raf();
  assert.equal(f.player.currentTime, 7, "old restore RAF cannot seek a different source/role/navigation owner");
  assert.equal(f.writes.length, 0); assert.equal(f.toasts.length, 0);
  f.dispose();
}
{
  const f = fixture(); f.metadata(); await f.paint();
  f.player.currentTime = 7; // Actual seeking listener cancels the pending restore.
  await f.raf();
  for (const callback of f.cancelledFrames.values()) callback();
  await settle();
  assert.equal(f.player.currentTime, 7);
  assert.equal(f.toasts.length, 0);
  f.player.dataset.shortVideoFrameReady = "1";
  assert.equal(f.player.shortVideoFlushWatch(), true);
  assert.equal(f.writes.at(-1).time, 7);
  f.dispose();
}
{
  const f = fixture(); await f.restore(); f.player.paused = true;
  const before = f.writes.length;
  // Chrome may drop to HAVE_METADATA when a paused range/keyboard seek is
  // assigned, with timeupdate preceding the final seeked/HAVE_CURRENT_DATA.
  f.player.readyState = 1; f.player.currentTime = 20;
  f.player.shortVideoCancelWatchResume(); // Simulate playback controls settling the initial resume decision.
  assert.equal(f.player.shortVideoFlushWatch({ force: true }), false);
  f.player.emit("timeupdate");
  assert.equal(f.writes.length, before);
  f.player.readyState = 2; f.player.emit("seeked");
  assert.deepEqual(f.writes.slice(before).map(write => write.time), [20]);
  assert.equal(f.writes.at(-1).options.force, true);
  assert.equal(f.player.paused, true, "saving a paused seek must not resume playback");
  f.dispose();
}
{
  const f = fixture(); f.player.dropReadinessOnSeek = true;
  f.metadata(); await f.paint(); await f.raf();
  assert.equal(f.player.currentTime, 12); assert.equal(f.player.readyState, 1); assert.equal(f.writes.length, 0);
  f.player.readyState = 2; f.player.emit("seeked");
  assert.deepEqual(f.writes.map(write => write.time), [12], "the initial automatic restore also saves after its seek becomes readable");
  f.dispose();
}
for (const leave of ["dispose", "demote"]) {
  const f = fixture(); await f.restore();
  f.player.paused = true;
  f.player.dropReadinessOnSeek = true;
  f.player.delaySeekingEvent = true;
  const before = f.writes.length;
  assert.equal(f.handlers.seek(5), true);
  assert.equal(f.player.readyState, 1);
  assert.equal(f.player.paused, true);
  assert.deepEqual(f.writes.slice(before).map(write => write.time), [17], "a committed seek saves before the browser can emit seeking or seeked");
  assert.equal(f.writes.at(-1).options.force, true);
  assert.equal(f.writes.at(-1).options.seekTarget, 17);
  if (leave === "dispose") f.dispose();
  else { f.player.ghost = true; f.player.dataset.shortVideoSlot = "prev"; f.state.shortVideo.current = { id: "B" }; }
  f.player.readyState = 2;
  f.player.emit("seeking"); f.player.emit("seeked");
  assert.deepEqual(f.writes.slice(before).map(write => write.time), [17], `${leave}: a late native event cannot change the committed position`);
  f.dispose();
}
{
  const f = fixture(); f.metadata();
  f.player.paused = true;
  f.player.time = 5;
  f.player.dropReadinessOnSeek = f.player.delaySeekingEvent = true;
  assert.equal(f.handlers.seek(-5), true);
  assert.deepEqual(f.writes.map(write => write.time), [0], "requesting zero before the first painted frame is valid user intent");
  await f.paint(); await f.raf();
  assert.equal(f.player.currentTime, 0, "the old restore cannot undo the explicit zero");
  assert.equal(f.toasts.length, 0);
  f.dispose();
}
for (const [name, invalidate, target] of [
  ["disposed", f => f.dispose(), 20],
  ["ghost", f => { f.player.ghost = true; }, 20],
  ["replaced", f => f.setActive(new Media()), 20],
  ["unavailable metadata", f => f.player.load(), 20],
  ["unknown duration", f => { f.player.duration = NaN; }, 20],
  ["invalid position", () => {}, Infinity]
]) {
  const f = fixture(); await f.restore();
  const before = f.writes.length;
  const commit = f.player.shortVideoCommitWatchSeek;
  invalidate(f);
  assert.equal(commit(target), false, `${name}: a rejected seek must not write progress`);
  assert.equal(f.writes.length, before);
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
  assert.equal(f.writes.length, 0); assert.equal(f.toasts.length, 0);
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
  const f = fixture(); f.metadata();
  await f.tick(1800); await f.raf();
  assert.equal(f.player.currentTime, 0);
  assert.equal(f.player.dataset.watchRestored, undefined, "first-frame timeout does not claim a successful resume");
  assert.equal(f.toasts.length, 0); assert.equal(f.writes.length, 0);
  f.player.emit("playing"); await f.paint(); await f.raf();
  assert.equal(f.player.currentTime, 12, "a later real painted frame can retry recovery");
  f.dispose();
}
{
  const f = fixture(); f.handlers.replaceWait(() => Promise.reject(new Error("no painted frame")));
  f.metadata(); await settle(); await f.raf();
  assert.equal(f.player.currentTime, 0); assert.equal(f.toasts.length, 0); assert.equal(f.writes.length, 0);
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
{
  const queue = createShortVideoWatchWriteController({ write: () => new Promise(() => {}) });
  queue.submit("A", { progressMs: 24000, completed: false }, { force: true, watch: { progressMs: 3000 } });
  const f = fixture({ watch: { progressMs: 3000 }, queue });
  await f.restore();
  assert.equal(f.player.currentTime, 24, "accepted local progress resumes while the server acknowledgement is still pending");
  f.dispose();
}
for (const updateAfterPaint of [false, true]) {
  const f = fixture(); f.metadata();
  if (updateAfterPaint) await f.paint();
  f.hydrate({ id: "A", watch: { progressMs: 24000, completed: true } });
  if (!updateAfterPaint) await f.paint();
  await f.raf();
  assert.equal(f.player.currentTime, 24, "late same-item detail supersedes a cached target before the restore commits");
  assert.deepEqual(f.writes.map(write => write.time), [24]);
  assert.deepEqual(f.toasts, ["已续播至 24"]);
  f.dispose();
}
{
  const queue = createShortVideoWatchWriteController({ write: () => new Promise(() => {}) });
  const f = fixture({ queue }); f.metadata(); await f.paint();
  queue.submit("A", { progressMs: 24000, completed: false }, { force: true });
  await f.raf();
  assert.equal(f.player.currentTime, 24, "a newer accepted local position also replaces the pending target");
  assert.deepEqual(f.writes.map(write => write.time), [24]);
  f.dispose();
}
for (const progressMs of [0, 59000]) {
  const f = fixture(); f.metadata(); await f.paint();
  f.hydrate({ id: "A", watch: { progressMs } }); await f.raf();
  assert.equal(f.player.currentTime, 0, "eligibility is recalculated when the latest saved point changes");
  assert.equal(f.toasts.length, 0);
  assert.deepEqual(f.writes.map(write => write.time), [0]);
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
{
  const f = fixture(); await f.restore(); f.player.currentTime = 25; f.player.emit("timeupdate");
  f.lifecycle.ensureShortVideoPlayerSource(f.player, f.state.shortVideo.current, { forceReload: true });
  f.metadata();
  // Playback recovery/status may restore the point at metadata before paint.
  f.player.currentTime = 25;
  assert.equal(f.player.shortVideoFlushWatch(), false);
  await f.paint(); await f.raf();
  assert.equal(f.player.currentTime, 25);
  assert.equal(f.writes.at(-1).time, 25);
  f.dispose();
}
{
  const f = fixture(); f.metadata(); await f.paint();
  const oldCallbacks = [...f.frames.values()];
  f.player.shortVideoCancelWatchResume({ settle: false });
  f.player.dataset.shortVideoSourceGeneration = "2"; delete f.player.dataset.shortVideoFrameReady;
  f.metadata(); await f.paint();
  const newFrameIds = [...f.frames.keys()];
  oldCallbacks.forEach(callback => callback());
  assert.deepEqual([...f.frames.keys()], newFrameIds, "an old completion must not clear the new restore frame");
  await f.raf(); assert.equal(f.player.currentTime, 12);
  assert.equal(f.toasts.length, 1);
  f.dispose();
}
{
  const f = fixture(); f.metadata(); await f.paint();
  const listeners = f.player.listeners.size;
  f.handlers.bind(f.stage, f.player, f.state.shortVideo.current);
  assert.equal(f.player.listeners.size, listeners, "rebinding the same item updates metadata without duplicate listeners");
  await f.raf(); assert.equal(f.toasts.length, 1); assert.equal(f.writes.length, 1);
  f.dispose();
}
{
  const f = fixture(); f.metadata(); await f.paint();
  const oldCallbacks = [...f.frames.values()];
  f.dispose(); oldCallbacks.forEach(callback => callback()); await settle();
  f.player.emit("playing"); f.player.emit("pause");
  assert.equal(f.player.currentTime, 0); assert.equal(f.writes.length, 0);
  assert.equal(f.player.shortVideoWatchCanPersist(), false);
  assert.equal(f.frames.size, 0); assert.equal(f.timers.size, 0); assert.equal(f.player.frames.size, 0);
  assert.equal(f.player.listeners.size, 0, "dispose releases all controller/waiter listeners");
}

// Author-panel outgoing flush and late metadata are exercised with the shared
// navigation/hydration functions in verify_short_video_author_handoff.mjs.

console.log("Short-video watch resume verification passed.");
