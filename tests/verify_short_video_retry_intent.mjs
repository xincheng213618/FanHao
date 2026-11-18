import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createShortVideoFirstFrameController } from "../public/modules/short-videos/first-frame-controller.js";
import { createShortVideoPlayerSourceLifecycle, disposeShortVideoMedia } from "../public/modules/short-videos/player-source-lifecycle.js";
import { createShortVideoPlaybackRenditionPolicy } from "../public/modules/short-videos/playback-rendition-policy.js";
import { createShortVideoSoundPreviewController } from "../public/modules/short-videos/sound-preview-controller.js";

// Reuse the existing controlled media/clock fixture, executing current page
// status, lifecycle and actual policy. No API, service, media or DB is accessed.
const source = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function take(name) {
  const start = source.indexOf(`  function ${name}(`), end = source.indexOf("\n  }", start);
  assert(start >= 0 && end > start); return source.slice(start, end + 4);
}
const previousFixture = fs.readFileSync(new URL("./verify_short_video_first_frame.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const helpers = previousFixture.slice(previousFixture.indexOf("class Element extends EventTarget"), previousFixture.indexOf("\n{\n  const f = fixture("))
  .replace("return { player, stage, video, controller", "return { env, player, stage, video, controller");
const fixtureContext = vm.createContext({ EventTarget, Event, AbortController, assert, vm,
  createShortVideoFirstFrameController, createShortVideoPlayerSourceLifecycle, disposeShortVideoMedia,
  statusSource: take("bindShortVideoPlaybackStatus"), waitSource: take("waitForVideoFirstFrame"),
  playbackOwnerSource: ["captureShortVideoPlaybackOwner", "ownsShortVideoPlaybackOwner", "shortVideoNavigationScope", "stopShortVideoSoundPreview"].map(take).join("\n") });
vm.runInContext(`${helpers}\nglobalThis.make = fixture;`, fixtureContext);
function fixture({ paused = false, smooth = false } = {}) {
  const f = fixtureContext.make({ bind: false, media: { currentTime: 30, autoplay: !paused, paused,
    dataset: { videoId: "clip", shortVideoSlot: "current", shortVideoFrameReady: "1" } } });
  globalThis.window = f.env.window;
  f.video.streamUrl = "/media/short-video/clip?v=fixture";
  f.player.src = f.video.streamUrl; f.player.dataset.streamUrl = f.player.src;
  const reports = [], policy = createShortVideoPlaybackRenditionPolicy({ api: async (...args) => { reports.push(args); return {}; } });
  if (smooth) { f.player.src = policy.smoothPlaybackUrl(f.video); f.player.dataset.streamUrl = f.player.src; }
  f.env.playbackRenditionPolicy = policy;
  Object.assign(f.env, { releaseUnusedShortVideoPreloads() {}, cancelShortVideoPanelLoading() {}, shortVideoWheelController: null,
    shortVideoOpeningId: "", shortVideoOpenError: "", els: { workGrid: null },
    cancelShortVideoNavigation() {}, collectionsController: { cancelReads() {} },
    cancelShortVideoBrowseGestures() {}, clearPendingPlayerClick() {}, syncActiveControlBar() {}, warmVisibleAdjacentVideoPlayers() {},
    clearPlayerSoundBlocked() {}, currentShortVideoVolume: () => f.player.volume });
  f.player.closest = () => f.stage;
  vm.runInNewContext(`${take("handleShortVideoPageHide")}\n${take("handleShortVideoPageShow")}`, f.env);
  const togglePlayback = vm.runInContext(`${take("toggleActivePlayer")}\ntoggleActivePlayer`, f.context);
  const acquirePreview = vm.runInContext(`${take("acquireShortVideoSoundPreviewPlayback")}\nacquireShortVideoSoundPreviewPlayback`, f.context);
  f.handlers.bindShortVideoPlaybackStatus(f.stage, f.player, f.video);
  const status = f.stage.children.find(child => child?.className === "short-video-playback-status"), retry = status.children[2];
  return { ...f, status, retry, policy, reports, togglePlayback, acquirePreview,
    metadata() { f.player.readyState = 1; f.player.emit("loadedmetadata"); } };
}

function soundPreview(f) {
  const audio = new f.player.constructor();
  audio.tagName = "audio";
  audio.paused = true;
  const preview = f.env.document.createElement("button");
  const cover = f.env.document.createElement("span");
  const panel = { isConnected: true };
  const playedAt = [];
  const play = f.player.play.bind(f.player);
  const load = f.player.load.bind(f.player);
  f.player.play = () => {
    assert.equal(audio.paused, true, "the video and preview must never start together");
    playedAt.push(f.player.currentTime);
    return play();
  };
  f.player.load = () => { f.player.paused = true; load(); };
  const controller = createShortVideoSoundPreviewController({
    audio, preview, cover, isCurrent: () => panel.isConnected,
    acquirePlayback: () => f.acquirePreview(audio, panel)
  });
  return { audio, controller, playedAt };
}

let groups = 0;
for (const target of [0, 5, 45]) {
  for (const seekEvent of ["seeking", "seeked"]) {
    const f = fixture({ paused: true });
    f.player.currentTime = target; f.player.readyState = 1; f.player.emit(seekEvent);
    f.player.error = { code: 2 }; f.player.emit("error");
    f.retry.dispatchEvent(new Event("click")); f.metadata();
    assert.equal(f.player.currentTime, target, "manual retry preserves the newest seek before data became available, including backward seeks and zero");
    assert.equal(f.player.playCalls, 0); assert.equal(f.player.paused, true); assert.equal(f.reports.length, 0);
    f.cleanup(); groups++;
  }
}
for (const hasMetadata of [false, true]) {
  const f = fixture({ paused: true });
  f.player.currentTime = 5; f.player.readyState = 1; f.player.emit("seeking");
  f.player.error = { code: 2 }; f.player.emit("error");
  f.retry.dispatchEvent(new Event("click"));
  if (hasMetadata) f.metadata();
  await f.tick(7999);
  assert.equal(f.status.dataset.state, "retrying", "paused reload waits for the same deadline as playing reload");
  await f.tick(1);
  assert.equal(f.status.dataset.state, "error", "a stalled paused reload must offer another retry");
  assert.equal(f.player.playCalls, 0);
  assert.equal(f.reports.length, 0);

  f.retry.dispatchEvent(new Event("click"));
  f.metadata();
  f.player.readyState = 2; f.player.emit("loadeddata");
  assert.equal(f.status.classList.contains("is-visible"), false);
  assert.equal(f.player.currentTime, 5);
  assert.equal(f.player.paused, true);
  assert.equal(f.player.playCalls, 0);
  f.cleanup(); groups++;
}
{
  const f = fixture();
  f.player.currentTime = 5; f.player.readyState = 1; f.player.emit("seeking");
  f.player.error = { code: 3 }; f.player.emit("error"); f.metadata();
  assert.equal(f.player.currentTime, 5, "automatic compatible recovery uses the same last seek intent");
  assert.equal(f.player.playCalls, 1); assert.equal(f.reports.length, 1); assert.match(f.player.src, /short-video-smooth/);
  f.cleanup(); groups++;
}
{
  const f = fixture({ paused: true });
  f.player.readyState = 0; f.player.currentTime = 0; f.player.emit("loadstart"); f.player.emit("seeking"); f.player.emit("timeupdate");
  f.player.error = { code: 2 }; f.player.emit("error"); f.retry.dispatchEvent(new Event("click")); f.metadata();
  assert.equal(f.player.currentTime, 30, "source reset events without metadata cannot erase the last playable position");
  assert.equal(f.player.playCalls, 0); f.cleanup(); groups++;
}
{
  const f = fixture();
  f.player.currentTime = 5; f.player.readyState = 1; f.player.emit("seeking");
  f.player.readyState = 2; f.player.currentTime = 8; f.player.emit("timeupdate");
  f.player.error = { code: 2 }; f.player.emit("error"); f.retry.dispatchEvent(new Event("click")); f.metadata();
  assert.equal(f.player.currentTime, 8, "real subsequent progress replaces an earlier seek target");
  f.cleanup(); groups++;
}
for (const invalidate of ["pagehide", "role", "source-generation"]) {
  const f = fixture({ smooth: true });
  f.player.error = { code: 2 }; f.player.emit("error");
  assert.equal(f.player.dataset.shortVideoSmoothRetryCount, "1");
  const before = f.player.dataset.shortVideoSourceGeneration || "0";
  if (invalidate === "pagehide") f.env.handleShortVideoPageHide();
  if (invalidate === "role") f.player.dataset.shortVideoPromotedAt = "new-owner";
  if (invalidate === "source-generation") f.player.dataset.shortVideoSourceGeneration = "999";
  await f.tick(1300); f.metadata();
  assert.equal(f.player.playCalls, 0, `${invalidate}: the retired retry cannot play`);
  assert.equal(f.player.dataset.shortVideoSourceGeneration || "0", invalidate === "source-generation" ? "999" : before,
    `${invalidate}: the retired timer cannot reload`);
  f.cleanup(); groups++;
}
{
  const f = fixture(); f.env.handleShortVideoPageHide();
  f.player.error = { code: 3 }; f.player.emit("error");
  f.retry.dispatchEvent(new Event("click")); await f.tick(10000); f.metadata();
  assert.equal(f.player.src, f.video.streamUrl); assert.equal(f.reports.length, 0);
  assert.equal(f.player.playCalls, 0, "late errors, old retry controls and metadata stay inert while pagehide owns the player");
  f.env.handleShortVideoPageShow(); f.player.shortVideoSetPlaybackIntent(true); f.player.emit("error"); f.metadata();
  assert.equal(f.reports.length, 1, "a new explicit intent after pageshow can still recover a real decode failure");
  assert.equal(f.player.playCalls, 1); f.cleanup(); groups++;
}
{
  const f = fixture(); f.player.error = { code: 2 }; f.player.emit("error");
  f.retry.dispatchEvent(new Event("click")); f.env.handleShortVideoPageHide(); f.env.handleShortVideoPageShow(); f.metadata();
  assert.equal(f.player.playCalls, 0, "a pre-pagehide manual metadata listener cannot revive after pageshow");
  f.cleanup(); groups++;
}
{
  const f = fixture({ smooth: true }); f.player.error = { code: 2 }; f.player.emit("error"); await f.tick(1200); f.metadata();
  assert.equal(f.player.currentTime, 30); assert.equal(f.player.playCalls, 1);
  assert.match(f.player.src, /retry=1$/); f.cleanup(); groups++;
}

for (const recovery of ["manual", "fallback", "smooth retry"]) {
  for (const resumeBeforeMetadata of [false, true]) {
    const f = fixture({ smooth: recovery === "smooth retry" });
    const load = f.player.load.bind(f.player), play = f.player.play.bind(f.player);
    const autoplayAtLoad = [], playedAt = [];
    f.player.load = () => {
      autoplayAtLoad.push(f.player.autoplay);
      f.player.paused = true;
      load();
    };
    f.player.play = () => { playedAt.push(f.player.currentTime); return play(); };

    f.player.error = { code: recovery === "fallback" ? 3 : 2 };
    f.player.emit("error");
    if (recovery === "manual") f.retry.dispatchEvent(new Event("click"));
    if (recovery === "smooth retry") await f.tick(1200);
    f.player.emit("pause");
    assert.deepEqual(autoplayAtLoad, [false], `${recovery}: native autoplay is disabled before reloading`);
    assert.equal(f.player.readyState, 0);
    assert.equal(f.player.currentTime, 0);
    assert.equal(f.player.paused, true, "a native load resets the player before data returns");

    f.togglePlayback();
    assert.equal(f.player.dataset.shortVideoExplicitPlaybackIntent, "pause",
      `${recovery}: first toggle pauses the pending play intent despite the native pause`);
    if (resumeBeforeMetadata) f.togglePlayback();
    assert.deepEqual(playedAt, [], `${recovery}: a toggle must wait for the saved position`);
    f.metadata();
    assert.equal(f.player.currentTime, 30, `${recovery}: the same source restores its position after a pause`);
    if (!resumeBeforeMetadata) assert.deepEqual(playedAt, []);
    if (recovery === "manual") assert.deepEqual(playedAt, [], "manual retry waits for canplay after restoring metadata");
    f.player.readyState = 2;
    f.player.emit("canplay");
    if (!resumeBeforeMetadata) {
      assert.equal(f.player.paused, true, `${recovery}: restored media stays quiet until requested`);
      assert.deepEqual(playedAt, []);
      f.togglePlayback();
    }
    assert.deepEqual(playedAt, [30], `${recovery}: resume starts only once, at the restored position`);
    f.cleanup(); groups++;
  }
}

{
  const f = fixture({ smooth: true });
  const sourceBefore = f.player.src;
  f.player.error = { code: 2 }; f.player.emit("error");
  assert.equal(f.player.dataset.shortVideoSmoothRetryCount, "1");
  f.togglePlayback();
  assert.equal(f.player.dataset.shortVideoExplicitPlaybackIntent, "pause");
  await f.tick(1300);
  assert.equal(f.player.src, sourceBefore, "pause cancels an automatic retry whose source has not yet been rebound");
  assert.equal(f.player.currentTime, 30);
  assert.equal(f.player.playCalls, 0);
  f.cleanup(); groups++;
}

for (const recovery of ["manual", "fallback"]) {
  for (const close of ["early", "late", "without restore"]) {
    const f = fixture();
    const { audio, controller, playedAt } = soundPreview(f);
    f.player.error = { code: recovery === "fallback" ? 3 : 2 };
    f.player.emit("error");
    if (recovery === "manual") f.retry.dispatchEvent(new Event("click"));
    assert.equal(f.player.readyState, 0);
    assert.equal(f.player.currentTime, 0);
    assert.equal(f.player.shortVideoRecoveryPlaybackIntent(), true);
    let acknowledgePreview;
    if (close === "early") {
      const playPreview = audio.play.bind(audio);
      audio.play = () => {
        playPreview();
        return new Promise(resolve => { acknowledgePreview = resolve; });
      };
    }
    const start = controller.toggle();
    if (close !== "early") await start;
    assert.equal(audio.paused, false);
    assert.equal(f.player.paused, true);
    assert.equal(f.player.dataset.shortVideoExplicitPlaybackIntent, "pause");
    if (close !== "late") controller.stop({ restorePlayback: close === "early" });
    assert.deepEqual(playedAt, [], `${recovery}: closing ahead of metadata does not play from zero`);
    f.metadata();
    assert.equal(f.player.currentTime, 30, `${recovery}: preview holds the video without discarding its seek`);
    f.player.readyState = 2;
    f.player.emit("canplay");
    if (close === "late") {
      assert.equal(audio.paused, false);
      assert.equal(f.player.paused, true);
      assert.deepEqual(playedAt, [], `${recovery}: loaded media stays quiet until the preview closes`);
      controller.stop();
    }
    acknowledgePreview?.();
    await start;
    assert.equal(audio.paused, true);
    assert.deepEqual(playedAt, close === "without restore" ? [] : [30],
      `${recovery}: preview release resumes the recorded position only when allowed`);
    controller.dispose({ restorePlayback: false });
    f.cleanup(); groups++;
  }
}

{
  const f = fixture({ paused: true });
  const { audio, controller, playedAt } = soundPreview(f);
  f.player.error = { code: 2 }; f.player.emit("error");
  f.retry.dispatchEvent(new Event("click"));
  await controller.toggle();
  controller.stop();
  f.metadata();
  f.player.readyState = 2;
  f.player.emit("canplay");
  assert.equal(audio.paused, true);
  assert.equal(f.player.paused, true, "a preview does not turn a paused retry into a play request");
  assert.equal(f.player.currentTime, 30);
  assert.deepEqual(playedAt, []);
  controller.dispose({ restorePlayback: false });
  f.cleanup(); groups++;
}

for (const restorePlayback of [true, false]) {
  const f = fixture({ smooth: true });
  const { audio, controller, playedAt } = soundPreview(f);
  f.player.error = { code: 2 }; f.player.emit("error");
  f.player.paused = true;
  assert.equal(f.player.dataset.shortVideoSmoothRetryCount, "1");
  const originalSource = f.player.src;
  const originalGeneration = f.player.dataset.shortVideoSourceGeneration;
  await controller.toggle();
  await f.tick(1200);
  assert.equal(audio.paused, false);
  assert.equal(f.player.src, originalSource, "the preview must hold a scheduled retry before it replaces the bound source");
  assert.equal(f.player.dataset.shortVideoSourceGeneration, originalGeneration);
  assert.deepEqual(playedAt, [], "a scheduled compatible retry cannot play through the active preview");
  controller.stop({ restorePlayback });
  await f.tick(1200);
  if (restorePlayback) {
    assert.match(f.player.src, /retry=1$/, "a temporary preview holds but does not cancel the scheduled recovery");
    f.metadata();
    f.player.readyState = 2;
    f.player.emit("canplay");
    assert.equal(f.player.currentTime, 30);
    assert.deepEqual(playedAt, [30]);
  } else {
    assert.equal(f.player.src, originalSource, "closing without restore must keep the held retry from replacing the source");
    assert.deepEqual(playedAt, []);
  }
  controller.dispose({ restorePlayback: false });
  f.cleanup(); groups++;
}

for (const changedSound of [false, true]) {
  const f = fixture({ paused: true });
  f.player.muted = true;
  f.player.volume = .5;
  f.player.error = { code: 2 }; f.player.emit("error");
  f.retry.dispatchEvent(new Event("click"));
  f.player.muted = false;
  f.player.volume = .75;
  if (changedSound) f.player.dataset.shortVideoSoundIntentGeneration = "1";
  f.metadata();
  assert.equal(f.player.currentTime, 30);
  assert.equal(f.player.muted, !changedSound, "a new sound intent must win over the manual retry snapshot");
  assert.equal(f.player.volume, changedSound ? .75 : .5);
  assert.equal(f.player.playCalls, 0);
  f.cleanup(); groups++;
}
console.log(`short-video-retry-intent: ${groups} actual status/policy/source lifecycle groups passed`);
