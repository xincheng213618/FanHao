import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { shouldHandleShortVideoShortcut } from "../public/modules/short-videos/playback-keyboard-policy.js";
import { disposeShortVideoMedia } from "../public/modules/short-videos/player-source-lifecycle.js";

// Reuse the controlled DOM/media factory while running the actual lazy page
// wrapper, modal lifecycle and gallery module. No service or media is used.
const helpersFile = new URL("./verify_short_video_gallery_metadata.mjs", import.meta.url);
let helpers = fs.readFileSync(helpersFile, "utf8");
helpers = helpers.slice(0, helpers.indexOf("\n{\n  const f = fixture();"));
helpers = helpers.replace(/from "(\.\.\/public\/[^\"]+)"/g, (_, relative) => `from "${new URL(relative, helpersFile).href}"`);
const oldReturn = "return { root, stage, video, state, gallery, timers, frames, elements, watches, intents, advances, ready, readyAll, flushFrames, dispose };";
assert(helpers.includes(oldReturn));
helpers = helpers.replace(oldReturn, oldReturn.replace("return {", "return { render,"));
const { fixture: galleryFixture, Element } = await import(`data:text/javascript;base64,${Buffer.from(`${helpers}\nexport { fixture, Element };`).toString("base64")}`);
Element.prototype.replaceWith = function (...nodes) {
  const parent = this.parent;
  if (!parent) return;
  const index = parent.children.indexOf(this);
  nodes.forEach(node => { node.remove(); node.parent = parent; });
  parent.children.splice(index, 1, ...nodes); this.parent = null;
};
Element.prototype.hasAttribute = function (name) { return this.attributes.has(name); };
Object.defineProperty(Element.prototype, "parentElement", { get() { return this.parent || null; } });

const page = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8");
function takeFunction(name, next) {
  const start = page.indexOf(`  function ${name}(`);
  const end = next ? page.indexOf(`  function ${next}(`, start) : page.indexOf("\n  }", start) + 4;
  assert(start >= 0 && end > start); return page.slice(start, end);
}
const wrapperSource = takeFunction("renderGalleryPlayer", "applyVideoOrientation");
const modalSource = takeFunction("isolateShortVideoTransientModal", "focusShortVideoTransientModal");
const toolbarSource = takeFunction("renderGalleryControlBar", "renderControlBar");
const keyboardStart = page.indexOf('    window.addEventListener("keydown", (event) => {');
const keyboardEnd = page.indexOf('    document.addEventListener("visibilitychange",', keyboardStart);
const muteStart = page.indexOf("  async function toggleActiveMute(");
const muteEnd = page.indexOf("  function toggleClearScreen(", muteStart);
assert(keyboardStart >= 0 && keyboardEnd > keyboardStart && muteStart >= 0 && muteEnd > muteStart);
const toolbarBindings = `${takeFunction("createClearScreenControl")}\n${toolbarSource}\n${page.slice(muteStart, muteEnd)}\n${page.slice(keyboardStart, keyboardEnd)}`;
const settle = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };
const sound = { localAvailable: true, previewUrl: "/fixture/latest-sound" };
async function fixture({ ghost = false, initialSound = null, checkpoint = null, live = false, withToolbar = false } = {}) {
  const f = galleryFixture({ ghost: true, live });
  f.gallery.shortVideoGalleryDispose(); f.gallery.remove(); f.frames.clear(); f.timers.clear();
  f.state.activeView = "shortVideos";
  if (initialSound) f.video.sound = initialSound;
  let releaseModule, rejectModule, moduleRequests = 0, autoCancels = 0, controlSyncs = 0;
  let toolbar, keydown;
  const checkpoints = [], toasts = [], muteWrites = [];
  const module = new Promise((resolve, reject) => { releaseModule = resolve; rejectModule = reject; });
  const document = { ...globalThis.document, activeElement: f.stage,
    createTextNode: (text) => Object.assign(new Element("span"), { textContent: text }) };
  const env = { window: { ...globalThis.window, addEventListener: (type, listener) => {
    if (type === "keydown") keydown = listener;
  } }, document, state: f.state,
    captureWebAccount: () => ({ owner: "fixture", revision: "1" }), galleryImageEntries: video => video.images,
    galleryCheckpointStore: { read: () => checkpoint, save: (_id, _entries, _account, value) => checkpoints.push(value) },
    ensureShortVideoGalleryPlayer: () => { moduleRequests++; return module; },
    markShortVideoPerformance() {}, isCurrentShortVideo: video => f.state.shortVideo.current?.id === video.id,
    syncActiveControlBar: () => { controlSyncs++; toolbar?.shortVideoSync(); },
    showBrowserToast: (message) => toasts.push(message), showError: (error) => { throw error; },
    activePlayer: () => f.stage.querySelector(".short-video-gallery-audio"),
    syncShortVideoModalPlayback() {}, cancelShortVideoPanelLoading() {},
    activeGalleryPlayer: () => f.stage.querySelector(".short-video-gallery-player"),
    waitForVideoFirstFrame: () => Promise.resolve(true), SHORT_VIDEO_FIRST_FRAME_TIMEOUT_MS: 1000,
    shortVideoWheelController: null, cancelShortVideoAutoNext: () => { autoCancels++; }, cancelShortVideoBrowseGestures() {},
    els: { workGrid: { querySelector: selector => f.root.querySelector(selector === ".short-video-control-bar.is-gallery"
      ? ".short-video-control-bar" : selector) } },
    createAutoNextControl: () => new Element("button"), toggleActivePlayer() {}, toggleClearScreen() {},
    syncShortVideoFullscreenControl() {}, setIconButton: (control, _icon, label) => control.setAttribute("aria-label", label),
    shortVideoSoundPreviewAudio: null, currentShortVideoVolume: () => 0.5, clearPlayerSoundBlocked() {},
    writeMutedPreference: (muted) => muteWrites.push(muted), shouldHandleShortVideoShortcut,
    isShortVideoOverlayTarget: () => false, isGalleryPost: (video) => Array.isArray(video?.images) };
  const handlers = vm.runInNewContext(`${wrapperSource}\n${modalSource}\n${withToolbar ? toolbarBindings : ""}\n({
    renderGalleryPlayer, isolateShortVideoTransientModal, restoreShortVideoTransientModalIsolation${withToolbar ? ", renderGalleryControlBar" : ""}
  });`, env);
  const placeholder = handlers.renderGalleryPlayer(f.video, { ghost, stage: f.stage }); f.stage.append(placeholder);
  let soundButton;
  if (withToolbar) {
    toolbar = handlers.renderGalleryControlBar(f.video);
    f.root.append(toolbar);
    soundButton = toolbar.querySelector(".short-video-gallery-sound-toggle");
    soundButton.focus = () => { document.activeElement = soundButton; };
  }
  await f.flushFrames(); await settle();
  const release = async () => { releaseModule(f.render); await settle(); };
  const overlay = () => {
    const node = new Element("section"); f.root.append(node); handlers.isolateShortVideoTransientModal(node); return node;
  };
  const pressMute = () => {
    const event = { target: document.activeElement, key: "m", defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; } };
    keydown(event);
    return event.defaultPrevented;
  };
  return { ...f, placeholder, handlers, release, rejectModule, overlay, checkpoints, toolbar, soundButton, document, pressMute, toasts, muteWrites,
    mounted: () => f.stage.querySelector(".short-video-gallery-player"),
    get moduleRequests() { return moduleRequests; }, get autoCancels() { return autoCancels; }, get controlSyncs() { return controlSyncs; } };
}

for (const localAvailable of [false, true]) {
  const f = await fixture({ initialSound: { ...sound, localAvailable }, withToolbar: true });
  const { soundButton: button } = f;
  const label = () => button.getAttribute("aria-label");
  button.focus();
  assert.equal(f.mounted(), f.placeholder);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(label(), "图集声音就绪后静音", "pending controls advertise the real preference action even before local metadata is known");
  button.dispatchEvent(new Event("click")); await settle();
  assert.equal(f.state.shortVideo.muted, true);
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.equal(label(), "图集声音就绪后开启");
  assert.deepEqual(f.toasts, ["已静音"]);
  assert.equal(f.pressMute(), true);
  await settle();
  assert.equal(f.state.shortVideo.muted, false);
  assert.equal(label(), "图集声音就绪后静音");
  assert.deepEqual(f.toasts, ["已静音", "图集声音就绪后开启"]);
  assert.deepEqual(f.muteWrites, [true, false], "click and M share the immediate preference update");
  assert.equal(f.moduleRequests, 1, "a pending sound action cannot request another module load");
  assert.equal(f.stage.querySelector("audio"), null, "a pending sound action does not attempt playback");

  button.dispatchEvent(new Event("click")); await settle();
  if (!localAvailable) {
    f.placeholder.shortVideoGalleryUpdateMetadata({ id: f.video.id, sound });
    f.toolbar.shortVideoEnableGallerySound(sound);
  }
  await f.release(); await f.flushFrames();
  const player = f.mounted(), audio = player.querySelector("audio");
  assert.notEqual(player, f.placeholder);
  assert.equal(audio.muted, true, "audio created during mounting uses the most recent pending sound preference");
  assert.equal(label(), "开启图集音乐");
  assert.equal(f.toolbar.querySelector(".short-video-gallery-sound-toggle"), button);
  assert.equal(f.document.activeElement, button, "mounting synchronizes the same focused button");
  assert.equal(button.disabled, false);
  await f.ready(player.querySelector(".short-video-gallery-image"));
  button.dispatchEvent(new Event("click")); await settle();
  assert.equal(audio.muted, false, "the same sound button can open audio after mounting");
  assert.equal(audio.paused, false);
  await f.dispose();
}
{
  const f = await fixture({ initialSound: sound, withToolbar: true });
  f.rejectModule(new Error("fixture module failed")); await settle();
  assert.equal(f.soundButton.getAttribute("aria-label"), "图集播放器载入失败");
  assert.deepEqual(f.toasts, ["图集播放器载入失败"]);
  assert.equal(f.soundButton.disabled, true);
  assert.equal(f.pressMute(), true); await settle();
  assert.equal(f.toasts.at(-1), "图集播放器载入失败");
  assert.deepEqual(f.muteWrites, []);
  assert.equal(f.state.shortVideo.muted, false, "failed module loading cannot toggle the preference or announce success");
  assert(!f.toasts.includes("已静音") && !f.toasts.includes("声音已开启"));
  await f.dispose();
}
{
  const f = await fixture({ initialSound: sound, withToolbar: true });
  f.state.shortVideo.current = { id: "another", images: [] };
  f.placeholder.shortVideoGallerySetActive(false);
  f.soundButton.dispatchEvent(new Event("click"));
  f.pressMute(); await settle();
  assert.equal(f.state.shortVideo.muted, false);
  assert.deepEqual(f.muteWrites, []);
  assert.deepEqual(f.toasts, []);
  await f.release(); await f.flushFrames();
  assert.equal(f.mounted().querySelector("audio"), null, "retired sound control cannot start a demoted gallery's audio");
  await f.dispose();
}

{
  const f = await fixture();
  assert.equal(f.placeholder.shortVideoGalleryTogglePlayback(), true);
  assert.equal(f.placeholder.shortVideoGalleryIsPaused(), true);
  assert.equal(f.placeholder.shortVideoGalleryUpdateMetadata({ id: "gallery", sound }), true);
  assert.equal(f.placeholder.shortVideoGalleryUpdateMetadata({ id: "other", sound: { ...sound, previewUrl: "/wrong" } }), false);
  await f.release(); await f.flushFrames();
  const actual = f.mounted(), audio = actual.querySelector("audio");
  assert.notEqual(actual, f.placeholder); assert.equal(f.placeholder.isConnected, false);
  assert.equal(f.placeholder.shortVideoGalleryResolve(), actual);
  assert.equal(actual.shortVideoGalleryIsPaused(), true); assert.equal(actual.dataset.shortVideoPlaybackIntentGeneration, "1");
  assert.equal(audio.src, sound.previewUrl); assert.equal(audio.autoplay, false); assert.equal(audio.playCalls, 0);
  assert.equal(f.autoCancels, 1, "a user action during module loading still cancels post-level auto-next");
  f.placeholder.shortVideoGalleryResume("user"); await settle(); assert.equal(actual.shortVideoGalleryIsPaused(), false);
  assert.equal(audio.playCalls, 0, "a forwarded resume still waits for visible artwork");
  await f.ready(actual.querySelector(".short-video-gallery-image"));
  assert.equal(audio.paused, false, "saved placeholder references must forward after mounting");
  await f.dispose();
}
{
  const f = await fixture({ checkpoint: { index: 2, paused: true }, initialSound: sound });
  assert.equal(f.placeholder.shortVideoGalleryIsPaused(), true, "restored pause is available during the lazy import");
  await f.release(); await f.flushFrames();
  const actual = f.mounted();
  assert.equal(actual.querySelector(".short-video-gallery-image").src, "/fixture/item/2");
  assert.equal(actual.shortVideoGalleryIsPaused(), true);
  assert.equal(actual.querySelector("audio").playCalls, 0);
  assert.equal(f.checkpoints.length, 0, "an item that has not been shown is not written as progress");
  await f.ready(actual.querySelector(".short-video-gallery-image"));
  assert.deepEqual(f.checkpoints.map(value => [value.index, value.paused]), [[2, true]]);
  actual.shortVideoGalleryMove(1);
  assert.equal(f.checkpoints.length, 1, "a pending page request leaves the committed checkpoint alone");
  await f.ready(f.elements.find(element => element.src === "/fixture/item/0"));
  assert.deepEqual(f.checkpoints.map(value => [value.index, value.paused]), [[2, true], [0, true]]);
  actual.shortVideoGalleryResume("user");
  assert.deepEqual(f.checkpoints.map(value => [value.index, value.paused]), [[2, true], [0, true], [0, false]]);
  await f.dispose();
}
{
  const f = await fixture({ checkpoint: { index: 1, paused: true } });
  f.placeholder.shortVideoGalleryResume("user");
  await f.release(); await f.flushFrames();
  assert.equal(f.mounted().querySelector(".short-video-gallery-image").src, "/fixture/item/1");
  assert.equal(f.mounted().shortVideoGalleryIsPaused(), false, "a newer playback intent takes precedence over saved pause");
  await f.dispose();
}
{
  const f = await fixture({ live: true, checkpoint: { index: 1, paused: true, motionTime: 1.25 } });
  f.placeholder.shortVideoGalleryResume("user");
  await f.release();
  const actual = f.mounted(), clip = actual.querySelector("video");
  clip.duration = 3;
  await f.ready(clip);
  assert.equal(actual.dataset.galleryIndex, "1");
  assert.equal(clip.currentTime, 1.25, "the lazy wrapper forwards the selected item's motion checkpoint");
  assert.equal(clip.playCalls, 0, "a pre-mount user resume waits for paused seeking to finish");
  clip.dispatchEvent(new Event("seeked"));
  await settle();
  assert.equal(clip.playCalls, 1);
  assert.equal(clip.currentTime, 1.25);
  assert.equal(actual.shortVideoGalleryIsPaused(), false);
  await f.dispose();
}
{
  const f = await fixture(); const overlay = f.overlay();
  assert.equal(overlay._shortVideoPausedGallery, f.placeholder);
  f.placeholder.shortVideoGalleryUpdateMetadata({ id: "gallery", sound });
  await f.release(); await f.flushFrames();
  const actual = f.mounted(), audio = actual.querySelector("audio");
  assert.equal(actual.classList.contains("is-gallery-timing-paused"), true); assert.equal(audio.playCalls, 0);
  await f.ready(actual.querySelector(".short-video-gallery-image"));
  assert.equal(actual.classList.contains("is-gallery-timing-paused"), true, "media readiness must not override the modal pause");
  f.handlers.restoreShortVideoTransientModalIsolation(overlay); await settle();
  assert.equal(overlay._shortVideoPausedGallery, null);
  assert.equal(actual.classList.contains("is-gallery-timing-paused"), false);
  assert.equal(audio.paused, false, "the actual restore hook resolves the detached placeholder before its connection check");
  await f.dispose();
}
{
  const f = await fixture({ initialSound: sound }); const overlay = f.overlay();
  f.placeholder.shortVideoGalleryPause("user");
  await f.release(); await f.flushFrames(); const actual = f.mounted(), audio = actual.querySelector("audio");
  f.handlers.restoreShortVideoTransientModalIsolation(overlay); await settle();
  assert.equal(actual.shortVideoGalleryIsPaused(), true); assert.equal(audio.playCalls, 0);
  f.placeholder.shortVideoGalleryResume("user"); await settle();
  await f.ready(actual.querySelector(".short-video-gallery-image"));
  assert.equal(audio.paused, false);
  await f.dispose();
}
{
  const f = await fixture({ initialSound: sound });
  f.placeholder.shortVideoGalleryPause("visibility"); await f.release(); await f.flushFrames();
  const actual = f.mounted(), audio = actual.querySelector("audio");
  assert.equal(audio.playCalls, 0); assert.equal(actual.classList.contains("is-gallery-timing-paused"), true);
  f.placeholder.shortVideoGalleryResume("visibility"); await settle();
  await f.ready(actual.querySelector(".short-video-gallery-image"));
  assert.equal(audio.paused, false);
  await f.dispose();
}
{
  const f = await fixture({ initialSound: sound }); const overlay = f.overlay();
  f.handlers.restoreShortVideoTransientModalIsolation(overlay);
  await f.release(); await f.flushFrames();
  await f.ready(f.mounted().querySelector(".short-video-gallery-image"));
  assert.equal(f.mounted().classList.contains("is-gallery-timing-paused"), false);
  assert.equal(f.mounted().querySelector("audio").paused, false, "closing before mount must not leave a stale modal pause");
  await f.dispose();
}
{
  const f = await fixture({ initialSound: sound });
  f.placeholder.shortVideoGallerySetActive(false); await f.release(); await f.flushFrames();
  const actual = f.mounted(); assert(actual.classList.contains("is-ghost")); assert.equal(actual.querySelector("audio"), null);
  assert.equal(f.watches.length, 0, "demotion before module readiness must render a quiet preview");
  actual.shortVideoGallerySetActive(true); await f.flushFrames();
  await f.ready(actual.querySelector(".short-video-gallery-image"));
  assert.equal(actual.querySelector("audio").paused, false);
  await f.dispose();
}
{
  const f = await fixture({ ghost: true, initialSound: sound });
  f.placeholder.shortVideoGallerySetActive(true); await f.release(); await f.flushFrames();
  assert.equal(f.mounted().classList.contains("is-ghost"), false);
  await f.ready(f.mounted().querySelector(".short-video-gallery-image"));
  assert.equal(f.mounted().querySelector("audio").paused, false, "promotion during module loading must use the latest active role");
  assert.equal(f.moduleRequests, 1, "prepare/promotion share the pending lazy import");
  await f.dispose();
}
for (const invalidate of [f => f.placeholder.shortVideoGalleryDispose(), f => disposeShortVideoMedia(f.root), f => f.placeholder.remove()]) {
  const f = await fixture({ initialSound: sound }); invalidate(f);
  await f.release(); await f.flushFrames();
  assert.equal(f.stage.querySelector("audio"), null);
  assert.equal(f.placeholder.shortVideoGalleryResolve(), f.placeholder, "a disposed/detached loading view cannot mount after its module arrives");
  await f.dispose();
}

delete globalThis.window; delete globalThis.document;
console.log("short-video-gallery-loading: checkpoint, lazy playback and sound intent, role handoff, modal isolation and stale mount cancellation passed");
