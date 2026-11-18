import assert from "node:assert/strict";
import fs from "node:fs";
import { createShortVideoAutoNextController } from "../public/modules/short-videos/auto-next-controller.js";

// Run the actual gallery with controlled DOM geometry, native play promises,
// RAF and timers. Counts describe issued work, not a browser timing benchmark.
const helpersFile = new URL("./verify_short_video_gallery_metadata.mjs", import.meta.url);
let helpers = fs.readFileSync(helpersFile, "utf8");
helpers = helpers.slice(0, helpers.indexOf("\n{\n  const f = fixture();"));
helpers = helpers.replace(/from "(\.\.\/public\/[^\"]+)"/g, (_, relative) => `from "${new URL(relative, helpersFile).href}"`);
helpers = helpers.replace("autoNext = false } = {})", "autoNext = false, canvasHandlers = {}, renderOptions = {} } = {})")
  .replace("wasClearScreenJustRevealed: () => false, writeMutedPreference() {}", "$&,\n    ...canvasHandlers")
  .replace("render(video, { ghost, stage })", "render(video, { ghost, stage, ...renderOptions })");
const { fixture } = await import(`data:text/javascript;base64,${Buffer.from(`${helpers}\nexport { fixture };`).toString("base64")}`);
const settle = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const progressFrames = f => [...f.frames.entries()].filter(([, callback]) => callback.name === "tick");
function geometry(f, initialWidth = 400) {
  let width = initialWidth, reads = 0, writes = 0;
  const operations = [];
  Object.defineProperty(f.gallery, "clientWidth", { get() { reads++; operations.push("read"); return width; } });
  const track = f.gallery.querySelector(".short-video-gallery-track");
  track.style.setProperty = name => { if (name === "--short-video-gallery-drag-x") { writes++; operations.push("write"); } };
  return { get reads() { return reads; }, get writes() { return writes; }, operations,
    resize(value) { width = value; }, reset() { reads = 0; writes = 0; operations.length = 0; } };
}
function settleDrag(f) {
  const duration = Number(f.gallery.dataset.gallerySettleDuration) + 10;
  const found = [...f.timers.entries()].find(([, timer]) => timer.delay === duration);
  assert(found, "drag schedules its settle completion");
  f.timers.delete(found[0]); found[1].callback(); return found[1].callback;
}
function expireMediaReads(f) {
  const deadlines = [...f.timers].filter(([, timer]) => timer.delay === 12000);
  assert(deadlines.length, "pending media must have a deadline");
  for (const [id, timer] of deadlines) {
    if (f.timers.delete(id)) timer.callback();
  }
}
function runTimer(f, delay) {
  const timer = [...f.timers].find(([, pending]) => pending.delay === delay);
  assert(timer, `expected a ${delay}ms timer`);
  f.timers.delete(timer[0]); timer[1].callback();
}
function videoFrameFixture(clip) {
  const videoFrames = new Map();
  const cancelled = [];
  let handle = 0;
  clip.requestVideoFrameCallback = callback => { const id = handle++; videoFrames.set(id, callback); return id; };
  clip.cancelVideoFrameCallback = id => { cancelled.push(id); videoFrames.delete(id); };
  return {
    videoFrames,
    cancelled,
    present(mediaTime) {
      assert.equal(videoFrames.size, 1, "expected one submitted video frame callback");
      const [id, callback] = videoFrames.entries().next().value;
      videoFrames.delete(id);
      callback(0, { mediaTime });
    }
  };
}
function liveSeek(clip, { compositor = true } = {}) {
  let position = clip.currentTime;
  clip.seeking = false;
  Object.defineProperty(clip, "currentTime", {
    get() { return position; },
    set(seconds) {
      if (position === seconds) return;
      position = seconds;
      clip.seeking = true;
      clip.readyState = 1;
    }
  });
  return {
    ...(compositor ? videoFrameFixture(clip) : {}),
    metadata(duration = 8) {
      clip.duration = duration;
      clip.videoWidth = 800;
      clip.videoHeight = 1200;
      clip.readyState = 1;
      clip.dispatchEvent(new Event("loadedmetadata"));
    },
    finish() {
      clip.readyState = 3;
      clip.seeking = false;
      clip.dispatchEvent(new Event("seeked"));
      clip.dispatchEvent(new Event("canplay"));
    }
  };
}

{
  const f = fixture(); await f.readyAll(); await f.flushFrames();
  const g = geometry(f); assert(f.gallery.shortVideoGalleryDragStart()); g.reset();
  for (let i = 1; i <= 60; i++) f.gallery.shortVideoGalleryDragMove(-i);
  assert.equal(g.reads, 0, "pointer packets do not synchronously read layout");
  assert.equal(g.writes, 0, "pointer packets do not synchronously write transforms");
  assert.equal(f.frames.size, 1, "60 moves coalesce into one visual frame");
  await f.flushFrames();
  assert.equal(g.reads, 1); assert.equal(g.writes, 1);
  assert.deepEqual(g.operations, ["read", "write"], "measure once before the frame's transform write");
  assert.equal(f.gallery.dataset.galleryDragX, "-60", "the frame consumes the latest pointer position");
  await f.dispose();
}

{
  const f = fixture(); await f.readyAll(); await f.flushFrames();
  const g = geometry(f); f.gallery.shortVideoGalleryDragStart(); g.reset();
  f.gallery.shortVideoGalleryDragMove(-20);
  const staleFrame = [...f.frames.values()][0];
  assert(f.gallery.shortVideoGalleryDragEnd(-250));
  assert.equal(g.reads, 1, "release measures fresh geometry and consumes its final position synchronously");
  assert.equal(f.frames.size, 0, "release cancels the queued drag frame");
  assert.equal(f.gallery.dataset.galleryDragX, "-400", "the final release delta crosses the threshold even before the first frame");
  staleFrame(); assert.equal(f.gallery.dataset.galleryDragX, "-400", "an already queued old frame cannot overwrite settling");
  settleDrag(f); await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  await f.dispose();
}

{
  const now = Date.now;
  let time = 1000;
  try {
    Date.now = () => time;
    const f = fixture(); await f.readyAll(); await f.flushFrames();
    time += 1500;
    const g = geometry(f, 300); f.gallery.shortVideoGalleryDragStart();
    f.gallery.shortVideoGalleryDragMove(-80); await f.flushFrames();
    g.resize(1000); g.reset();
    f.gallery.shortVideoGalleryDragEnd(-80);
    assert.equal(g.reads, 1, "release does not reuse the previous frame's width after a resize");
    assert.equal(f.gallery.dataset.galleryDragX, "0", "80px rebounds at the new 1000px width");
    time += 1000;
    settleDrag(f); await settle(); assert.equal(f.gallery.dataset.galleryIndex, "0");
    assert([...f.timers.values()].some(timer => timer.delay === 2500), "rebound resumes the remaining dwell time");
    await f.dispose();
  } finally { Date.now = now; }
}

{
  const f = fixture(); await f.readyAll(); await f.flushFrames();
  const g = geometry(f); f.gallery.shortVideoGalleryDragStart();
  f.gallery.shortVideoGalleryDragMove(-200); await f.flushFrames();
  f.gallery.shortVideoGalleryDragEnd(0);
  assert.equal(f.gallery.dataset.galleryDragX, "0", "returning the pointer exactly to the origin consumes zero rather than an old nonzero delta");
  settleDrag(f); await settle(); assert.equal(f.gallery.dataset.galleryIndex, "0");
  f.gallery.shortVideoGalleryDragStart(); g.reset();
  f.gallery.shortVideoGalleryDragMove(-30); const frame = [...f.frames.values()][0];
  f.gallery.shortVideoGalleryDragCancel();
  assert.equal(g.reads, 1); assert.equal(f.frames.size, 0);
  frame(); assert.equal(f.gallery.dataset.galleryDragX, "0");
  settleDrag(f); await f.dispose();
}

{
  const f = fixture(); await f.ready(f.gallery.querySelector(".short-video-gallery-image")); await f.flushFrames();
  geometry(f); assert(f.gallery.shortVideoGalleryDragStart());
  f.gallery.shortVideoGalleryDragMove(-40); await f.flushFrames();
  const preview = f.elements.find(node => node.src === "/fixture/item/1"); assert(preview);
  f.gallery.shortVideoGallerySetActive(false); await f.ready(preview);
  assert.equal(f.gallery.querySelector(".is-drag-preview"), null, "a preview decode cannot append to a demoted gallery");
  assert.equal(f.gallery.classList.contains("is-gallery-dragging"), false);
  assert.equal(f.gallery.classList.contains("is-gallery-settling"), false);
  f.gallery.shortVideoGallerySetActive(true);
  assert.equal(f.gallery.shortVideoGalleryDragStart(), true, "a reactivated gallery can immediately start a fresh drag");
  await f.dispose();
}

for (const available of [true, false]) {
  const f = fixture(), current = f.gallery.querySelector(".short-video-gallery-image");
  await f.ready(current);
  await f.flushFrames();
  const outgoing = f.gallery.querySelector(".short-video-gallery-outgoing"), outgoingStyles = new Map();
  outgoing.style.setProperty = (key, value) => outgoingStyles.set(key, value);
  geometry(f, 800);
  assert(f.gallery.shortVideoGalleryDragStart());
  f.gallery.shortVideoGalleryDragMove(-160);
  await f.flushFrames();
  const heldX = Number(f.gallery.dataset.galleryDragX);
  assert(heldX < 0 && heldX > -80, "an unready neighbor keeps the current photo close");
  const next = f.elements.find(element => element.src === "/fixture/item/1");
  assert(f.gallery.shortVideoGalleryDragEnd(-160));
  assert.equal(f.gallery.dataset.galleryRequestedIndex, "1", "the request starts at accepted release");
  assert.equal(f.gallery.getAttribute("aria-busy"), "true");
  assert.equal(Number(f.gallery.dataset.galleryDragX), heldX, "the accepted drag does not rebound");
  assert(!f.gallery.classList.contains("is-gallery-settling"));
  if (available) {
    await f.ready(next);
    assert.equal(f.gallery.dataset.galleryIndex, "1");
    assert.equal(outgoing.children[0], current);
    assert.equal(Math.round(parseFloat(outgoingStyles.get("--short-video-gallery-outgoing-x"))), heldX,
      "the outgoing frame fades from the release position");
  } else {
    next.dispatchEvent(new Event("error")); await settle();
    assert.equal(f.gallery.dataset.galleryIndex, "0");
    assert.equal(f.gallery.querySelector(".short-video-gallery-image"), current);
    assert.equal(f.gallery.querySelector(".short-video-gallery-load-retry").hidden, false);
  }
  assert.equal(f.gallery.dataset.galleryDragX, "0");
  await f.dispose();
}

{
  const f = fixture();
  await f.ready(f.gallery.querySelector(".short-video-gallery-image"));
  await f.flushFrames();
  geometry(f, 800);
  f.gallery.querySelector(".short-video-gallery-track").clientHeight = 600;
  f.gallery.shortVideoGalleryDragStart();
  f.gallery.shortVideoGalleryDragMove(-160);
  await f.flushFrames();
  const heldX = f.gallery.dataset.galleryDragX;
  await f.ready(f.elements.find(element => element.src === "/fixture/item/1"));
  await f.flushFrames();
  assert.equal(f.gallery.dataset.galleryDragX, heldX, "a late preview cannot jump the visible photo away from the finger");
  f.gallery.shortVideoGalleryDragMove(-260);
  await f.flushFrames();
  assert.equal(Number(f.gallery.dataset.galleryDragX), Number(heldX) - 100,
    "after a late decode, further drag follows the pointer at the normal rate");
  f.gallery.shortVideoGalleryDragMove(-160);
  await f.flushFrames();
  assert.equal(f.gallery.dataset.galleryDragX, heldX, "returning to the decode point restores the original offset");
  f.gallery.shortVideoGalleryDragMove(-80);
  await f.flushFrames();
  assert.equal(Number(f.gallery.dataset.galleryDragX), Math.round(Number(heldX) / 2),
    "reversing before the decode point continues smoothly toward the origin");
  f.gallery.shortVideoGalleryDragEnd(-160);
  assert.equal(f.gallery.dataset.galleryDragX, "-416", "settle uses the artwork span after a late decode");
  settleDrag(f); await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  await f.dispose();
}

for (const reverseDirection of [false, true]) {
  const f = fixture();
  await f.ready(f.gallery.querySelector(".short-video-gallery-image"));
  await f.flushFrames();
  geometry(f, 800);
  f.gallery.querySelector(".short-video-gallery-track").clientHeight = 600;
  f.gallery.shortVideoGalleryDragStart();
  f.gallery.shortVideoGalleryDragMove(-160);
  await f.flushFrames();
  for (const index of [1, 2]) await f.ready(f.elements.find(element => element.src === `/fixture/item/${index}`));
  await f.flushFrames();
  if (reverseDirection) {
    f.gallery.shortVideoGalleryDragMove(100);
    await f.flushFrames();
    assert.equal(f.gallery.dataset.galleryDragTarget, "2");
    assert.equal(f.gallery.dataset.galleryDragX, "100", "changing direction starts from the opposite ready preview without the late offset");
  }
  f.gallery.shortVideoGalleryDragCancel();
  settleDrag(f);
  await f.flushFrames();
  assert.equal(f.gallery.dataset.galleryDragX, "0");
  f.gallery.shortVideoGalleryDragStart();
  f.gallery.shortVideoGalleryDragMove(-160);
  await f.flushFrames();
  assert.equal(f.gallery.dataset.galleryDragX, "-160", "a new drag has no offset inherited from the canceled gesture");
  await f.dispose();
}

{
  const f = fixture(); await f.readyAll(); await f.flushFrames(); geometry(f);
  f.gallery.shortVideoGalleryDragStart(); f.gallery.shortVideoGalleryDragMove(-200); f.gallery.shortVideoGalleryDragEnd(-200);
  assert(f.gallery.shortVideoGalleryMove(1), "a relative selection can queue while the swipe settles");
  assert(f.gallery.shortVideoGalleryDragStart(), "a gesture can begin while the prior swipe settles");
  const duration = Number(f.gallery.dataset.gallerySettleDuration) + 10;
  const oldSettle = [...f.timers.values()].find(timer => timer.delay === duration).callback;
  f.gallery.shortVideoGallerySetActive(false); f.gallery.shortVideoGallerySetActive(true);
  assert(f.gallery.shortVideoGalleryDragStart()); f.gallery.shortVideoGalleryDragMove(30); await f.flushFrames();
  oldSettle();
  assert.equal(f.gallery.dataset.galleryIndex, "0", "a queued completion from the old role cannot commit its pending page");
  assert.equal(f.gallery.dataset.galleryDragX, "30", "old settling cannot reset the new role's live drag");
  assert.equal(f.gallery.classList.contains("is-gallery-dragging"), true);
  await f.dispose();
}

for (const [input, expected] of [
  [gallery => { assert(gallery.shortVideoGalleryMove(1)); assert(gallery.shortVideoGalleryMove(1)); }, 3],
  [gallery => { assert(gallery.shortVideoGalleryMove(-1)); }, 0],
  [gallery => {
    assert(gallery.shortVideoGalleryMove(1));
    gallery.querySelector(".short-video-gallery-progress").children[4].dispatchEvent(new Event("click"));
    assert(gallery.shortVideoGalleryMove(1));
  }, 0],
  [gallery => {
    assert(gallery.shortVideoGalleryDragStart());
    assert(gallery.shortVideoGalleryDragMove(-38));
    assert(gallery.shortVideoGalleryDragEnd(undefined, -.8));
  }, 2],
  [gallery => {
    assert(gallery.shortVideoGalleryDragStart());
    assert(gallery.shortVideoGalleryDragMove(-38));
    assert(gallery.shortVideoGalleryDragCancel());
  }, 1]
]) {
  const f = fixture({ count: 5 }); await f.readyAll(); geometry(f);
  f.gallery.shortVideoGalleryDragStart();
  f.gallery.shortVideoGalleryDragEnd(-200, -1);
  input(f.gallery);
  assert.equal(f.gallery.dataset.galleryIndex, "0", "queued input preserves the in-flight landing");
  settleDrag(f); await settle();
  assert.equal(f.gallery.dataset.galleryIndex, String(expected), "the buffered intent follows the accepted swipe");
  await f.dispose();
}

{
  const f = fixture(); await f.readyAll(); geometry(f);
  f.gallery.shortVideoGalleryDragStart();
  f.gallery.shortVideoGalleryDragMove(-50);
  f.gallery.shortVideoGalleryDragCancel();
  assert(f.gallery.shortVideoGalleryMove(1));
  settleDrag(f); await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "1", "a relative selection during rebound uses the current page");
  f.gallery.shortVideoGalleryDragStart();
  f.gallery.shortVideoGalleryDragEnd(200, 1);
  assert(f.gallery.shortVideoGalleryDragStart());
  f.gallery.shortVideoGalleryDragMove(-50);
  settleDrag(f); await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "0");
  assert(f.gallery.shortVideoGalleryDragMove(-200), "a held second gesture can track the finger after the first settle");
  f.gallery.shortVideoGalleryDragEnd(-200);
  settleDrag(f); await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  await f.dispose();
}

{
  const f = fixture({ live: true }), first = f.gallery.querySelector(".short-video-gallery-image"), oldPlay = deferred();
  first.play = () => { first.paused = false; first.playCalls++; return oldPlay.promise; }; first.duration = 10;
  await f.readyAll(); f.gallery.shortVideoGalleryMove(1); await settle();
  const current = f.gallery.querySelector(".short-video-gallery-image"); current.duration = 10; current.currentTime = 3;
  await f.flushFrames(); const activeFrame = progressFrames(f)[0]; assert(activeFrame);
  assert.equal(f.gallery.dataset.galleryVideoProgress, "0.3000");
  oldPlay.resolve(); await settle();
  assert.equal(f.gallery.dataset.galleryVideoProgress, "0.3000", "old native play completion cannot paint progress for the previous item");
  assert.equal(progressFrames(f)[0][0], activeFrame[0], "old native completion cannot stop or replace the current item's progress loop");
  assert.equal(current.paused, false); await f.dispose();
}

{
  const f = fixture({ autoNext: true });
  const first = f.gallery.querySelector(".short-video-gallery-image");
  await f.ready(first); await f.flushFrames();
  f.gallery.shortVideoGalleryUpdateMetadata({ id: f.video.id, sound: { localAvailable: true, previewUrl: "/fixture/sound" } });
  await f.flushFrames();
  const [timerId, oldAdvance] = [...f.timers].find(([, timer]) => timer.delay === 4000);
  f.gallery.shortVideoGalleryMove(1);
  assert.equal(f.timers.has(timerId), false, "a pending manual page owns navigation before the previous timer fires");
  assert.equal(f.gallery.classList.contains("is-gallery-timing-paused"), true);
  assert.equal(f.gallery.querySelector("audio").paused, false, "waiting for the next image keeps the soundtrack playing");
  oldAdvance.callback();
  assert.equal(f.gallery.dataset.galleryRequestedIndex, "1", "a stale timer cannot skip a still-loading choice");
  assert.equal(f.gallery.querySelector(".short-video-gallery-image"), first);
  await f.ready(f.elements.find(element => element.src === "/fixture/item/1"));
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  assert.equal(f.gallery.classList.contains("is-gallery-timing-paused"), false);
  assert([...f.timers.values()].some(timer => timer.delay === 4000), "the newly displayed item receives a full dwell time");
  await f.dispose();
}

{
  const f = fixture({ live: true }); await f.readyAll(); await f.flushFrames(); geometry(f);
  const clip = f.gallery.querySelector("video");
  clip.duration = 10; clip.currentTime = 3;
  const oldEnded = clip.onended;
  assert(f.gallery.shortVideoGalleryDragStart());
  assert.equal(clip.paused, true, "Live Photo motion waits during a drag");
  oldEnded(); assert.equal(f.gallery.dataset.galleryRequestedIndex, "0");
  f.gallery.shortVideoGalleryDragCancel(); settleDrag(f); await settle();
  assert.equal(clip.paused, false);
  assert.equal(clip.currentTime, 3, "a canceled drag continues the clip from its paused frame");
  await f.dispose();
}

for (const live of [false, true]) {
  const f = fixture({ live });
  const first = f.gallery.querySelector(".short-video-gallery-image");
  await f.ready(first); await f.flushFrames();
  f.gallery.shortVideoGalleryUpdateMetadata({ id: f.video.id, sound: { localAvailable: true, previewUrl: "/fixture/sound" } });
  await f.flushFrames();
  f.gallery.shortVideoGalleryMove(1);
  const attempt = f.elements.find(element => element.src === "/fixture/item/1");
  expireMediaReads(f); await settle();
  assert.equal(attempt.src, "", "deadline releases stalled native requests");
  assert.equal(f.gallery.getAttribute("aria-busy"), "false");
  assert.match(f.gallery.querySelector(".short-video-gallery-load-copy").textContent, /第 2 项载入超时/);
  assert.equal(f.gallery.querySelector(".short-video-gallery-image"), first, "deadline keeps the visible item");
  assert.equal(f.gallery.classList.contains("is-gallery-timing-paused"), true);
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false, "a failed read does not overwrite explicit playback intent");
  assert.equal(f.gallery.querySelector("audio").paused, false, "the accepted soundtrack survives a failed item");
  const retry = f.gallery.querySelector(".short-video-gallery-load-retry");
  assert.equal(retry.hidden, false);
  retry.dispatchEvent(new Event("click"));
  const replacement = f.elements.find(element => element.src === "/fixture/item/1");
  assert(replacement && replacement !== attempt, "retry starts a fresh media request");
  await f.ready(attempt);
  assert.equal(f.gallery.dataset.galleryIndex, "0", "stale readiness cannot replace the committed frame");
  await f.ready(replacement);
  assert.equal(f.gallery.querySelector(".short-video-gallery-image"), replacement);
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  assert.equal(retry.hidden, true);
  assert.equal(f.gallery.classList.contains("is-gallery-timing-paused"), false);
  await f.dispose();
  assert.equal(f.timers.size, 0, "disposal cancels pending media deadlines");
}

{
  const f = fixture(); await f.ready(f.gallery.querySelector(".short-video-gallery-image"));
  const [id, advance] = [...f.timers].find(([, timer]) => timer.delay === 4000);
  f.timers.delete(id); advance.callback();
  const failed = f.elements.find(element => element.src === "/fixture/item/1");
  failed.dispatchEvent(new Event("error")); await settle();
  assert.equal(f.gallery.classList.contains("is-gallery-timing-paused"), true, "automatic failure leaves the timing indicator frozen");
  const retry = f.gallery.querySelector(".short-video-gallery-load-retry");
  retry.dispatchEvent(new Event("click"));
  const pendingRetry = f.elements.find(element => element.src === "/fixture/item/1");
  geometry(f); f.gallery.shortVideoGalleryDragStart(); f.gallery.shortVideoGalleryDragCancel(); settleDrag(f);
  assert.equal(retry.hidden, false, "a canceled drag restores the available retry");
  await f.ready(pendingRetry);
  assert.equal(f.gallery.dataset.galleryIndex, "0", "a canceled retry never commits after the gesture");
  assert.equal(f.gallery.classList.contains("is-gallery-timing-paused"), true);
  assert(![...f.timers.values()].some(timer => timer.delay === 0 || timer.delay === 4000), "failure cannot start another automatic attempt");
  const skip = f.gallery.querySelector(".short-video-gallery-load-skip");
  assert.equal(skip.getAttribute("aria-label"), "跳过第 2 项，查看第 3 项");
  skip.dispatchEvent(new Event("click"));
  await f.ready(f.elements.find(element => element.src === "/fixture/item/2"));
  assert.equal(f.gallery.dataset.galleryIndex, "2", "skip advances past the failed item");
  assert.equal(skip.hidden, true);
  await f.dispose();
}

{
  const f = fixture({ count: 1 });
  const first = f.gallery.querySelector(".short-video-gallery-image");
  const decode = deferred(); first.decode = () => decode.promise;
  await f.ready(first);
  expireMediaReads(f); await settle();
  assert.equal(await f.gallery.shortVideoGalleryReady, false, "a pending decode cannot hold initial readiness indefinitely");
  assert.equal(f.gallery.querySelector(".short-video-gallery-load-skip").hidden, true, "a single-item gallery only offers retry");
  f.gallery.querySelector(".short-video-gallery-load-retry").dispatchEvent(new Event("click"));
  const prepared = f.gallery.shortVideoGalleryPrepare();
  const replacement = f.elements.find(element => element.src === "/fixture/item/0");
  decode.resolve(); await settle(); await f.ready(replacement);
  assert.equal(await prepared, true, "initial readiness can recover after explicit retry");
  assert.equal(f.gallery.querySelector(".short-video-gallery-image"), replacement);
  await f.dispose();
}

{
  const f = fixture({ count: 1, ghost: true, live: true });
  assert(![...f.timers.values()].some(timer => timer.delay === 12000), "metadata-only previews do not time out waiting for canplay");
  const clip = f.gallery.querySelector("video");
  const prepared = f.gallery.shortVideoGalleryPrepare();
  assert.equal(clip.preload, "auto");
  expireMediaReads(f); await settle();
  assert.equal(await prepared, false, "explicit foreground preparation waits only for the media deadline");
  await f.dispose();
}

{
  const f = fixture({ live: true, posters: true });
  const clipAt = index => f.elements.find(element => element.src === `/fixture/item/${index}`);
  const coverAt = index => f.elements.find(element => element.src === `/fixture/poster/${index}`);
  const firstClip = clipAt(0);
  await f.ready(coverAt(0));
  assert.equal(await f.gallery.shortVideoGalleryReady, true, "the first picture is ready without the clip");
  assert.equal(f.gallery.getAttribute("aria-busy"), "false");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), coverAt(0));
  assert.equal(coverAt(0).getAttribute("aria-hidden"), null);
  assert.equal(firstClip.playCalls, 0, "presentation readiness alone cannot start native playback");

  f.gallery.shortVideoGalleryPause("user");
  f.gallery.shortVideoGalleryMove(1);
  await f.ready(coverAt(1));
  assert.equal(f.gallery.dataset.galleryIndex, "1", "a paused selection commits as soon as its poster decodes");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), coverAt(1));
  await f.ready(firstClip);
  assert.equal(firstClip.playCalls, 0, "a late clip for the previous page cannot play behind the new poster");
  const secondClip = clipAt(1);
  f.gallery.shortVideoGalleryResume("user");
  assert.equal(secondClip.playCalls, 0);
  await f.ready(secondClip);
  assert.equal(secondClip.playCalls, 1, "only the current clip takes over when it becomes playable");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), null);
  await f.dispose();
}

{
  const f = fixture({ live: true, posters: true, count: 40 });
  const videosWithSource = () => f.elements.filter(node => node.tagName === "VIDEO" && node.src).map(node => node.src);
  const coverAt = index => f.elements.find(node => node.src === `/fixture/poster/${index}`);
  f.gallery.shortVideoGalleryPause("user");
  await f.ready(coverAt(0));
  assert.deepEqual(videosWithSource(), ["/fixture/item/0"], "lookahead must not start speculative motions with posters");
  assert(coverAt(1) && coverAt(39) && coverAt(2), "nearby posters must still prefetch");
  await f.ready(coverAt(1));
  geometry(f);
  assert(f.gallery.shortVideoGalleryDragStart());
  f.gallery.shortVideoGalleryDragMove(-180); await f.flushFrames();
  assert.equal(f.gallery.querySelector(".is-drag-preview")?.src, "/fixture/poster/1");
  assert.deepEqual(videosWithSource(), ["/fixture/item/0"], "an uncommitted drag only requests the poster");
  f.gallery.shortVideoGalleryDragEnd(-180); settleDrag(f); await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  assert.deepEqual(videosWithSource(), ["/fixture/item/0", "/fixture/item/1"], "a committed drag must start the selected motion");

  f.gallery.querySelector(".short-video-gallery-progress").children[20].dispatchEvent(new Event("click"));
  await f.ready(coverAt(20));
  assert.equal(f.gallery.dataset.galleryIndex, "20");
  assert.deepEqual(videosWithSource(), ["/fixture/item/0", "/fixture/item/1", "/fixture/item/20"],
    "a distant jump must start only the selected motion and leave the rest as posters");
  await f.dispose();
}

{
  const now = Date.now;
  let time = 1000;
  try {
    Date.now = () => time;
    const f = fixture({ live: true, posters: true });
    const firstClip = f.gallery.querySelector("video");
    const cover = f.elements.find(element => element.src === "/fixture/poster/0");
    assert(![...f.timers.values()].some(timer => timer.delay === 4000), "no poster grace before a cover is usable");
    await f.ready(cover);
    const grace = [...f.timers].find(([, timer]) => timer.delay === 4000);
    assert(grace, "an active poster gives its motion one normal dwell to start");
    time += 1200;
    f.gallery.shortVideoGalleryPause("user");
    assert.equal(f.timers.has(grace[0]), false, "pausing stops the motion grace");
    grace[1].callback();
    assert.equal(firstClip.src, "/fixture/item/0", "a stale grace callback cannot discard motion");
    time += 5000;
    f.gallery.shortVideoGalleryResume("user");
    runTimer(f, 2800);
    await settle();
    assert.equal(firstClip.src, "", "the grace expires after the remaining active time and releases the stalled request");
    assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), cover, "expiry leaves the usable picture on-screen");
    assert.equal(f.gallery.classList.contains("is-gallery-video-item"), false);
    assert.equal(f.gallery.querySelector(".short-video-gallery-load-retry").hidden, true);
    await f.ready(firstClip);
    assert.equal(firstClip.playCalls, 0, "late readiness cannot change the still fallback");
    runTimer(f, 4000);
    await f.ready(f.elements.find(element => element.src === "/fixture/poster/1"));
    assert.equal(f.gallery.dataset.galleryIndex, "1", "the fallback follows the normal still-photo dwell");
    runTimer(f, 260);
    f.gallery.shortVideoGalleryMove(-1);
    assert(f.elements.some(element => element !== firstClip && element.src === "/fixture/item/0"),
      "a subsequent visit retries the original motion");
    await f.dispose();
  } finally {
    Date.now = now;
  }
}

{
  const f = fixture({ ghost: true, live: true, posters: true });
  const clip = f.gallery.querySelector("video");
  await f.ready(f.elements.find(element => element.src === "/fixture/poster/0"));
  assert.equal(await f.gallery.shortVideoGalleryReady, true);
  assert.equal(clip.preload, "metadata");
  assert.equal(clip.playCalls, 0);
  assert(![...f.timers.values()].some(timer => timer.delay === 4000), "a preview has no active motion grace");
  f.gallery.shortVideoGallerySetActive(true);
  assert.equal(clip.preload, "auto");
  const grace = [...f.timers].find(([, timer]) => timer.delay === 4000);
  assert(grace, "promotion starts the motion grace");
  await f.ready(clip);
  assert.equal(f.timers.has(grace[0]), false, "timely readiness cancels the grace");
  grace[1].callback();
  assert.equal(clip.src, "/fixture/item/0", "a stale grace callback cannot release ready motion");
  assert.equal(clip.playCalls, 1, "promoting a poster preview starts the prepared clip once");
  await f.dispose();
}

{
  const f = fixture({ live: true, posters: true });
  const clip = f.gallery.querySelector("video");
  const cover = f.elements.find(element => element.src === "/fixture/poster/0");
  cover.dispatchEvent(new Event("error"));
  await f.ready(clip);
  assert.equal(await f.gallery.shortVideoGalleryReady, true, "a bad poster cannot block a playable clip");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), null);
  assert.equal(clip.playCalls, 1);
  await f.dispose();
}

{
  const f = fixture({ live: true, posters: true });
  const clip = f.gallery.querySelector("video");
  clip.dispatchEvent(new Event("error"));
  const cover = f.elements.find(element => element.src === "/fixture/poster/0");
  cover.dispatchEvent(new Event("error"));
  await settle();
  assert.equal(await f.gallery.shortVideoGalleryReady, false);
  assert.equal(f.gallery.querySelector(".short-video-gallery-load-retry").hidden, false,
    "a page with no playable clip or poster keeps the usual retry action");
  assert.equal(f.gallery.querySelector(".short-video-gallery-load-skip").hidden, false);
  await f.dispose();
}

{
  const f = fixture({ live: true, posters: true }); await f.readyAll();
  f.gallery.shortVideoGalleryMove(1); await settle();
  const clip = f.gallery.querySelector("video"); await f.ready(clip); clip.currentTime = 2.5;
  f.gallery.shortVideoGalleryMove(1); await settle();
  f.gallery.shortVideoGalleryPause("user");
  f.gallery.shortVideoGalleryMove(-1); await settle();
  assert.equal(f.gallery.querySelector("video"), clip);
  assert.equal(clip.currentTime, 0, "a fresh visit resets a cached Live Photo clip");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover")?.src, "/fixture/poster/1");
  assert.equal(clip.classList.contains("is-covered-by-live-poster"), true);
  f.gallery.shortVideoGalleryResume("user"); await settle();
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), null);
  assert.equal(clip.classList.contains("is-covered-by-live-poster"), false);
  clip.currentTime = 1.25;
  f.gallery.shortVideoGalleryPause("user");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), null, "pausing a playing Live Photo preserves its motion frame");
  assert.equal(clip.currentTime, 1.25);
  await f.dispose();
}

{
  const checkpoints = [];
  const f = fixture({ live: true, posters: true, count: 1, renderOptions: {
    onCheckpoint: checkpoint => checkpoints.push(checkpoint)
  } });
  const clip = f.gallery.querySelector("video");
  clip.duration = 8;
  await f.ready(f.elements.find(element => element.src === "/fixture/poster/0"));
  f.gallery.shortVideoGalleryPause("user");
  assert.deepEqual(checkpoints.at(-1), { index: 0, paused: true }, "a poster-only pause has no motion timestamp");
  f.gallery.shortVideoGalleryResume("user");
  await f.ready(clip);
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), null, "the decoded motion is visible");
  clip.currentTime = 1.75;
  f.gallery.shortVideoGalleryPause("visibility");
  assert.equal(checkpoints.some(checkpoint => "motionTime" in checkpoint), false, "temporary holds cannot record a paused frame");
  f.gallery.shortVideoGalleryResume("visibility"); await settle();
  clip.currentTime = 2.25;
  f.gallery.shortVideoGalleryPause("user");
  assert.deepEqual(checkpoints.at(-1), { index: 0, paused: true, motionTime: 2.25 }, "an explicit pause records the visible motion timestamp");
  f.gallery.shortVideoGalleryResume("user"); await settle();
  assert.deepEqual(checkpoints.at(-1), { index: 0, paused: false }, "playing checkpoints only retain the selected item");
  await f.dispose();
}

for (const [delivery, initialPaused] of [["frame", true], ["grace", true], ["seeked", true], ["seeked", false]]) {
  const f = fixture({ live: true, posters: true, renderOptions: {
    initialIndex: 1, initialPaused, initialMotionTime: 2.25
  } });
  const clip = f.gallery.querySelector("video"), seek = liveSeek(clip, { compositor: delivery !== "seeked" });
  const poster = f.elements.find(element => element.src === "/fixture/poster/1");
  await f.ready(poster);
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), poster);
  assert.equal(clip.playCalls, 0, "a checkpoint never advances before the seek, even after resuming during mount");
  seek.metadata();
  await f.ready(clip);
  assert.equal(clip.currentTime, 2.25);
  assert(clip.seeking, "the saved timestamp must issue a native seek");
  assert(clip.classList.contains("is-covered-by-live-poster"), "metadata and pre-seek data must leave the poster up");
  assert.equal(clip.playCalls, 0);
  seek.finish(); await settle();
  if (delivery !== "seeked") {
    assert(clip.classList.contains("is-covered-by-live-poster"), "seeked alone does not prove that the compositor has presented the target");
    seek.present(0); await settle();
    assert(clip.classList.contains("is-covered-by-live-poster"), "a queued zero-time frame cannot replace the poster");
    if (delivery === "frame") seek.present(2.25);
    else {
      runTimer(f, 320);
      assert.equal(seek.videoFrames.size, 0, "native seek readiness retires the missing compositor callback after its grace window");
    }
    await settle();
  }
  assert.equal(clip.classList.contains("is-covered-by-live-poster"), false, "the sought frame replaces the poster");
  if (initialPaused) {
    assert.equal(clip.paused, true);
    assert.equal(clip.playCalls, 0);
    f.gallery.shortVideoGalleryResume("user"); await settle();
  }
  assert.equal(clip.paused, false);
  assert.equal(clip.playCalls, 1, "resuming plays the restored clip once");
  assert.equal(clip.currentTime, 2.25, "resuming never rewinds the restored frame");
  await f.dispose();
}

for (const failure of ["timeout", "decode"]) {
  const checkpoints = [];
  const f = fixture({ live: true, posters: true, count: 1, renderOptions: {
    initialPaused: true, initialMotionTime: 2.25, onCheckpoint: checkpoint => checkpoints.push(checkpoint)
  } });
  const clip = f.gallery.querySelector("video"), seek = liveSeek(clip);
  const poster = f.elements.find(element => element.src === "/fixture/poster/0");
  await f.ready(poster);
  seek.metadata(); await f.ready(clip);
  assert(clip.seeking);
  const staleFrame = [...seek.videoFrames.values()][0];
  assert(staleFrame);
  if (failure === "timeout") runTimer(f, 2400);
  else {
    clip.error = { code: 3 };
    clip.dispatchEvent(new Event("error"));
  }
  await settle();
  assert.equal(seek.videoFrames.size, 0);
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), poster, "a failed paused seek leaves the poster visible");
  assert.deepEqual(checkpoints.at(-1), { index: 0, paused: true }, "a failed seek drops the unusable motion checkpoint");
  assert.equal(clip.playCalls, 0);
  staleFrame(0, { mediaTime: 2.25 }); await settle();
  assert(clip.classList.contains("is-covered-by-live-poster"), "a late compositor delivery cannot uncover the failed seek");
  if (failure === "timeout") {
    seek.finish();
    f.gallery.shortVideoGalleryResume("user"); await settle();
    assert.equal(clip.playCalls, 1, "a timed-out restore cannot hold later user playback indefinitely");
    assert.equal(clip.currentTime, 0, "later play uses the usable beginning after a failed restore");
  }
  await f.dispose();
}

{
  const f = fixture({ live: true, posters: true, count: 1, renderOptions: {
    initialPaused: true, initialMotionTime: 2.25
  } });
  const clip = f.gallery.querySelector("video"), seek = liveSeek(clip);
  const poster = f.elements.find(element => element.src === "/fixture/poster/0");
  await f.ready(poster);
  seek.metadata(); await f.ready(clip);
  seek.finish(); await settle();
  const oldRoleFrame = [...seek.videoFrames.values()][0];
  assert(oldRoleFrame);
  f.gallery.shortVideoGallerySetActive(false);
  assert.equal(seek.videoFrames.size, 0, "demotion revokes the paused motion callback");
  oldRoleFrame(0, { mediaTime: 2.25 }); await settle();
  assert(clip.classList.contains("is-covered-by-live-poster"));
  f.gallery.shortVideoGallerySetActive(true);
  seek.finish(); await settle();
  oldRoleFrame(0, { mediaTime: 2.25 }); await settle();
  assert(clip.classList.contains("is-covered-by-live-poster"), "the prior role cannot uncover the resumed gallery");
  seek.present(2.25); await settle();
  assert(!clip.classList.contains("is-covered-by-live-poster"));
  assert.equal(clip.currentTime, 2.25);
  assert.equal(clip.playCalls, 0, "only the new visible role restores the paused motion frame");
  await f.dispose();
}

{
  const checkpoints = [];
  const f = fixture({ live: true, posters: true, renderOptions: {
    initialPaused: true, initialMotionTime: 2.25, onCheckpoint: checkpoint => checkpoints.push(checkpoint)
  } });
  const clip = f.gallery.querySelector("video"), seek = liveSeek(clip);
  await f.ready(f.elements.find(element => element.src === "/fixture/poster/0"));
  seek.metadata(); await f.ready(clip);
  seek.finish(); await settle();
  const staleFrame = [...seek.videoFrames.values()][0];
  assert(staleFrame, "restoration arms a compositor callback before selection changes");
  f.gallery.shortVideoGalleryMove(1);
  const nextPoster = f.elements.find(element => element.src === "/fixture/poster/1");
  await f.ready(nextPoster);
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  const selected = checkpoints.at(-1);
  assert.deepEqual(selected, { index: 1, paused: true });
  staleFrame(0, { mediaTime: 2.25 }); await settle();
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), nextPoster, "the prior clip's queued frame cannot remove the new poster");
  assert.equal(checkpoints.at(-1), selected, "a stale frame cannot publish another item's timestamp");
  assert.equal(clip.playCalls, 0);
  await f.dispose();
}

{
  const checkpoints = [];
  const f = fixture({ live: true, posters: true, renderOptions: { onCheckpoint: checkpoint => checkpoints.push(checkpoint) } });
  const clip = f.gallery.querySelector("video"), nativeFrames = videoFrameFixture(clip);
  const { videoFrames, cancelled } = nativeFrames;
  clip.duration = 10;
  await f.readyAll();
  const cover = f.gallery.querySelector(".is-gallery-live-cover");
  assert(cover, "play resolution must leave the cover visible until a video frame arrives");
  assert(clip.classList.contains("is-covered-by-live-poster"));
  const oldCoverFrame = videoFrames.get(0);
  assert(oldCoverFrame);
  f.gallery.shortVideoGalleryPause("user");
  oldCoverFrame(0, { mediaTime: .02 });
  assert.deepEqual(cancelled, [0], "pausing cancels even a zero-valued frame handle");
  assert.equal(videoFrames.size, 0, "a late frame cannot rearm an old paused loop");
  assert(!cover.classList.contains("is-live-cover-leaving"), "an already queued stale frame cannot uncover a paused clip");
  f.gallery.shortVideoGalleryResume("user"); await settle();
  clip.currentTime = .06;
  nativeFrames.present(.05);
  assert(cover.isConnected && cover.classList.contains("is-live-cover-leaving"));
  assert.equal(cover.getAttribute("aria-hidden"), "true");
  assert(!clip.classList.contains("is-covered-by-live-poster"), "fade begins over the moving frame");
  runTimer(f, 150);
  assert(!cover.isConnected);
  assert.equal(progressFrames(f).length, 0, "compositor-enabled motion does not also schedule a progress RAF");
  clip.currentTime = 1.034;
  nativeFrames.present(1);
  clip.currentTime = 1.087;
  clip.dispatchEvent(new Event("timeupdate"));
  const [pausedHandle, oldPaintFrame] = videoFrames.entries().next().value;
  f.gallery.shortVideoGalleryPause("user");
  assert.deepEqual(checkpoints.at(-1), { index: 0, paused: true, motionTime: 1.001 },
    "the checkpoint uses the last painted frame plus one millisecond, even when the playback clock is ahead");
  assert.deepEqual([...videoFrames.keys()], [pausedHandle], "an exposed pause retains only the already requested frame");
  nativeFrames.present(1.067);
  assert.deepEqual(checkpoints.at(-1), { index: 0, paused: true, motionTime: 1.067 + .001 },
    "the final frame submitted before pause corrects the saved position");
  assert.equal(videoFrames.size, 0);
  assert.deepEqual(cancelled, [0]);
  const finalCheckpoint = checkpoints.at(-1);
  oldPaintFrame(0, { mediaTime: 1.08 });
  assert.equal(checkpoints.at(-1), finalCheckpoint, "delivery of a final frame settles its observer once");
  f.gallery.shortVideoGalleryResume("user"); await settle();
  assert.equal(videoFrames.size, 1, "resuming exposed motion restarts sampling without replacing the old poster");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), null);
  assert.equal(clip.currentTime, 1.087);
  const [resumedHandle, interruptedFrame] = videoFrames.entries().next().value;
  f.gallery.shortVideoGalleryPause("user");
  assert(videoFrames.has(resumedHandle));
  f.gallery.shortVideoGalleryResume("user"); await settle();
  assert.deepEqual(cancelled, [0, resumedHandle], "a newer play cancels the pending paused-frame observer");
  const resumedCheckpoint = checkpoints.at(-1);
  interruptedFrame(0, { mediaTime: 1.09 }); await settle();
  assert.equal(checkpoints.at(-1), resumedCheckpoint);
  assert.equal(videoFrames.size, 1, "interrupted pause cannot replace the latest loop");
  const [demotedHandle, demotedFrame] = videoFrames.entries().next().value;
  f.gallery.shortVideoGalleryPause("user");
  assert(videoFrames.has(demotedHandle));
  f.gallery.shortVideoGallerySetActive(false);
  assert.deepEqual(cancelled, [0, resumedHandle, demotedHandle]);
  demotedFrame(0, { mediaTime: 1.1 });
  assert.equal(videoFrames.size, 0, "demotion revokes the paused compositor observer");
  await f.dispose();
}

{
  const checkpoints = [];
  const f = fixture({ live: true, count: 1, renderOptions: { onCheckpoint: checkpoint => checkpoints.push(checkpoint) } });
  const clip = f.gallery.querySelector("video"), nativeFrames = videoFrameFixture(clip);
  clip.duration = 10;
  await f.readyAll();
  clip.currentTime = .42;
  nativeFrames.present(.4);
  const [waitingHandle, waitingFrame] = nativeFrames.videoFrames.entries().next().value;
  f.gallery.shortVideoGalleryPause("user");
  const checkpoint = checkpoints.at(-1);
  assert.deepEqual(checkpoint, { index: 0, paused: true, motionTime: .401 });
  assert(nativeFrames.videoFrames.has(waitingHandle));
  runTimer(f, 150);
  assert.deepEqual(nativeFrames.cancelled, [waitingHandle], "a missing final frame expires after the pause grace period");
  waitingFrame(0, { mediaTime: .42 });
  assert.equal(nativeFrames.videoFrames.size, 0);
  assert.equal(checkpoints.at(-1), checkpoint, "an expired final frame cannot correct the checkpoint");
  await f.dispose();
}

{
  const now = Date.now;
  let time = 1000;
  try {
    Date.now = () => time;
    const f = fixture({ live: true, posters: true }), clip = f.gallery.querySelector("video");
    const { videoFrames, cancelled } = videoFrameFixture(clip);
    clip.duration = 10;
    await f.readyAll();
    const cover = f.gallery.querySelector(".is-gallery-live-cover");
    time += 100;
    clip.currentTime = .1;
    clip.dispatchEvent(new Event("timeupdate"));
    assert(!cover.classList.contains("is-live-cover-leaving"), "early clock movement cannot preempt compositor delivery");
    time += 250;
    clip.currentTime = .35;
    clip.dispatchEvent(new Event("timeupdate"));
    assert.deepEqual(cancelled, [], "fallback cover reveal leaves the compositor loop waiting for delivery");
    const lateFrame = videoFrames.get(0);
    assert(lateFrame);
    assert(cover.classList.contains("is-live-cover-leaving"), "an advancing clip can reveal if the compositor callback never arrives");
    assert.equal(f.gallery.dataset.galleryVideoProgress, "0.0350", "timeupdate drives progress when native frame delivery stalls");
    f.gallery.shortVideoGalleryPause("user");
    assert(videoFrames.has(0), "the exposed poster fallback can still receive the pause's final frame");
    f.gallery.shortVideoGalleryMove(1); await settle();
    assert.equal(f.gallery.querySelector(".short-video-gallery-outgoing-frame"), clip,
      "a page change during the handoff retains the motion frame without restoring the old cover");
    assert.deepEqual(cancelled, [0], "changing items cancels the paused observer");
    lateFrame(0, { mediaTime: .34 });
    assert.equal(videoFrames.size, 0, "a stalled callback cannot resume sampling after advancing to another item");
    assert(![...f.timers.values()].some(timer => timer.delay === 150));
    await f.dispose();
  } finally { Date.now = now; }
}

{
  const f = fixture({ live: true, posters: true });
  await f.ready(f.gallery.querySelector("video"));
  f.gallery.shortVideoGalleryPause("user");
  f.gallery.shortVideoGalleryMove(1);
  await f.ready(f.elements.find(element => element.src === "/fixture/item/1"));
  f.gallery.shortVideoGalleryMove(1);
  await f.ready(f.elements.find(element => element.src === "/fixture/item/2"));
  await f.ready(f.elements.find(element => element.src === "/fixture/poster/1"));
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), null, "a late poster leaves the next clip visible");
  await f.ready(f.elements.find(element => element.src === "/fixture/poster/2"));
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover")?.src, "/fixture/poster/2");
  await f.dispose();
}

{
  const f = fixture({ live: true }); await f.readyAll();
  const oldFrame = progressFrames(f)[0]?.[1]; assert(oldFrame);
  f.gallery.shortVideoGalleryMove(1); await settle();
  const current = f.gallery.querySelector(".short-video-gallery-image"); current.duration = 10; current.currentTime = 4;
  await f.flushFrames(); const activeFrame = progressFrames(f)[0]; assert(activeFrame);
  oldFrame();
  assert.equal(f.gallery.dataset.galleryVideoProgress, "0.4000");
  assert.equal(progressFrames(f)[0][0], activeFrame[0], "an already queued old tick cannot steal the new frame handle");
  await f.dispose();
}

{
  const f = fixture({ live: true }); await f.readyAll();
  const clip = f.gallery.querySelector("video");
  clip.duration = 10;
  clip.currentTime = 3;
  await f.flushFrames();
  assert.equal(f.gallery.dataset.galleryVideoProgress, "0.3000");
  clip.currentTime = 4.25;
  f.gallery.shortVideoGalleryPause("user");
  assert.equal(f.gallery.dataset.galleryVideoProgress, "0.4250", "pause samples media time even between progress frames");
  await f.flushFrames();
  assert.equal(f.gallery.dataset.galleryVideoProgress, "0.4250");
  await f.dispose();
}

{
  const f = fixture({ live: true }), clip = f.gallery.querySelector(".short-video-gallery-image");
  const old = deferred(), latest = deferred(); let plays = 0;
  clip.play = () => { clip.paused = false; return (++plays === 1 ? old : latest).promise; };
  await f.readyAll(); f.gallery.shortVideoGallerySetActive(false); f.gallery.shortVideoGallerySetActive(true);
  clip.duration = 10; clip.currentTime = 2; latest.resolve(); await settle();
  const frame = progressFrames(f)[0]; assert(frame);
  old.resolve(); await settle();
  assert.equal(f.gallery.dataset.galleryVideoProgress, "0.2000");
  assert.equal(progressFrames(f)[0][0], frame[0], "a pre-demotion play result cannot restart the new role's loop");
  await f.dispose();
}

for (const close of ["pause", "demote", "dispose"]) {
  const f = fixture({ live: true }), clip = f.gallery.querySelector(".short-video-gallery-image"), pending = deferred();
  clip.play = () => { clip.paused = false; return pending.promise; };
  await f.readyAll();
  const watchdog = [...f.timers].find(([, timer]) => timer.delay === 8000);
  assert(watchdog, "pending play has a recovery deadline");
  if (close === "pause") f.gallery.shortVideoGalleryPause("user");
  if (close === "demote") f.gallery.shortVideoGallerySetActive(false);
  if (close === "dispose") f.gallery.shortVideoGalleryDispose();
  assert.equal(f.timers.has(watchdog[0]), false, `${close} clears the old playback deadline`);
  watchdog[1].callback();
  const progress = f.gallery.dataset.galleryVideoProgress;
  pending.resolve(); await settle();
  assert.equal(progressFrames(f).length, 0, `${close} rejects late native progress-loop start`);
  assert.equal(f.gallery.dataset.galleryVideoProgress, progress, `${close} rejects stale progress DOM writes`);
  if (close === "pause") assert.equal(f.gallery.shortVideoGalleryIsPaused(), true);
  await f.dispose();
}

{
  const f = fixture({ live: true, posters: true }), clip = f.gallery.querySelector("video");
  clip.play = () => Promise.reject(new DOMException("decoder refused playback", "NotSupportedError"));
  f.gallery.shortVideoGalleryUpdateMetadata({ id: "gallery", sound: { localAvailable: true, previewUrl: "/fixture/sound" } });
  const cover = f.elements.find(element => element.src === "/fixture/poster/0");
  await f.ready(cover); await f.ready(clip); await f.flushFrames();
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), cover, "native start rejection keeps the decoded poster");
  assert.equal(clip.src, "", "the rejected native motion request is released");
  assert.equal(f.gallery.querySelector("audio").paused, false, "recovery keeps the soundtrack playing");
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false, "recovering an item keeps the user's play intent");
  runTimer(f, 4000);
  await f.ready(f.elements.find(element => element.src === "/fixture/poster/1"));
  assert.equal(f.gallery.dataset.galleryIndex, "1", "a rejected clip advances after its still-photo dwell");
  await f.dispose();
}

{
  const now = Date.now;
  let time = 1000;
  try {
    Date.now = () => time;
    const f = fixture({ live: true }), clip = f.gallery.querySelector("video"), pending = deferred();
    clip.play = () => pending.promise;
    await f.readyAll();
    time += 8000;
    runTimer(f, 8000);
    pending.resolve(); await settle();
    assert.equal(f.gallery.querySelector("video"), clip, "an available frame stays mounted even without a poster");
    assert.equal(clip.paused, true);
    assert.equal(progressFrames(f).length, 0, "a late play result cannot take over a recovered still");
    assert.equal(f.gallery.classList.contains("is-gallery-video-item"), false);
    runTimer(f, 4000); await settle();
    assert.equal(f.gallery.dataset.galleryIndex, "1");
    await f.dispose();
  } finally { Date.now = now; }
}

{
  const now = Date.now;
  let time = 1000;
  try {
    Date.now = () => time;
    const f = fixture({ live: true, posters: true }), clip = f.gallery.querySelector("video");
    await f.readyAll();
    assert.equal(f.gallery.querySelector(".is-gallery-live-cover"), null, "normal motion takes over its poster");
    time += 6000;
    clip.currentTime = 1;
    clip.dispatchEvent(new Event("timeupdate"));
    time += 2000;
    runTimer(f, 8000);
    assert.equal(f.gallery.classList.contains("is-gallery-video-item"), true, "recent progress extends the motion deadline");
    time += 6000;
    runTimer(f, 6000);
    assert.equal(f.gallery.querySelector(".is-gallery-live-cover")?.src, "/fixture/poster/0", "stalled playback returns to the poster");
    assert.equal(progressFrames(f).length, 0);
    runTimer(f, 4000);
    await f.ready(f.elements.find(element => element.src === "/fixture/poster/1"));
    assert.equal(f.gallery.dataset.galleryIndex, "1");
    await f.dispose();
  } finally { Date.now = now; }
}

{
  const f = fixture({ live: true }), clip = f.gallery.querySelector("video");
  await f.readyAll();
  clip.readyState = 0;
  clip.dispatchEvent(new Event("error"));
  const retry = f.gallery.querySelector(".short-video-gallery-load-retry");
  assert.equal(retry.hidden, false, "without any usable pixels the same item exposes Retry");
  assert.equal(clip.src, "");
  retry.dispatchEvent(new Event("click", { cancelable: true }));
  const freshClip = f.elements.find(element => element.src === "/fixture/item/0");
  assert.notEqual(freshClip, clip, "Retry starts a fresh native attempt");
  await f.ready(freshClip);
  assert.equal(f.gallery.querySelector("video"), freshClip);
  assert.equal(retry.hidden, true);
  await f.dispose();
}

{
  const f = fixture({ live: true, posters: true });
  const progress = f.gallery.querySelector(".short-video-gallery-progress");
  const starts = [];
  for (const button of progress.children) {
    button.style.setProperty = (key, value) => {
      if (key === "--short-video-gallery-media-progress") starts.push(value);
    };
  }
  const clip = f.gallery.querySelector("video");
  await f.readyAll();
  clip.duration = 8;
  clip.currentTime = 3;
  await f.flushFrames();
  assert.equal(f.gallery.dataset.galleryVideoProgress, "0.3750");
  clip.readyState = 0;
  clip.duration = NaN;
  clip.currentTime = 0;
  clip.dispatchEvent(new Event("error"));
  assert.equal(starts.at(-1), "0.375", "the restored cover inherits the last painted progress even if the decoder resets its clock");
  assert.equal(clip.src, "", "the failed source is released immediately");
  assert.equal(f.gallery.querySelector(".is-gallery-live-cover")?.src, "/fixture/poster/0");
  assert.equal(f.gallery.querySelector(".is-gallery-recovery-frame"), null, "a removed decoder frame leaves the cover directly visible");
  assert([...f.timers.values()].some(timer => timer.delay === 4000), "the restored cover receives a full still dwell");
  f.gallery.shortVideoGalleryPause("user");
  f.gallery.shortVideoGalleryResume("user");
  assert.equal(starts.at(-1), "0.375", "pausing the still preserves the inherited progress");
  f.gallery.shortVideoGalleryMove(1);
  await settle();
  assert.equal(starts.at(-1), "0", "a new item gets its own clean progress");
  await f.dispose();
}

function queueCanvasTap(f) {
  f.gallery.dispatchEvent(new Event("click"));
  const pending = [...f.timers].find(([, timer]) => timer.delay === 200);
  assert(pending, "a canvas tap waits for the second tap window");
  return pending;
}

{
  let gestureClickBlocked = false;
  let justRevealed = false;
  let likes = 0;
  const f = fixture({ canvasHandlers: {
    isShortVideoGestureClickBlocked: () => gestureClickBlocked,
    revealShortVideoClearScreen: () => {
      if (!f.root.classList.contains("is-clear-screen")) return false;
      f.root.classList.remove("is-clear-screen");
      justRevealed = true;
      return true;
    },
    wasClearScreenJustRevealed: () => justRevealed,
    toggleShortVideoAction: () => { likes += 1; }
  } });
  await f.readyAll();
  geometry(f);
  f.root.classList.add("is-clear-screen");
  assert(f.gallery.shortVideoGalleryDragStart());
  f.gallery.shortVideoGalleryDragMove(-200);
  assert(f.gallery.shortVideoGalleryDragEnd(-200));
  gestureClickBlocked = true;
  f.gallery.dispatchEvent(new Event("click"));
  assert(f.root.classList.contains("is-clear-screen"), "the click emitted after a drag must leave the gallery in clear screen");
  assert.equal(f.stage.dispatchEvent(new Event("dblclick", { cancelable: true })), false, "the drag guard also suppresses double-click");
  assert.equal(likes, 0);
  settleDrag(f);
  await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "1");

  gestureClickBlocked = false;
  f.gallery.dispatchEvent(new Event("click"));
  assert(!f.root.classList.contains("is-clear-screen"), "an independent click after the drag guard restores the controls");
  f.gallery.dispatchEvent(new Event("click"));
  assert.equal(f.stage.dispatchEvent(new Event("dblclick", { cancelable: true })), false, "a double-click that reveals controls must not also like the work");
  assert.equal(likes, 0);
  assert.equal([...f.timers.values()].some(timer => timer.delay === 200), false, "reveal clicks must not schedule a playback toggle");
  await f.dispose();
}

{
  const f = fixture();
  await f.readyAll();
  f.gallery.shortVideoGalleryUpdateMetadata({ id: f.video.id, sound: { localAvailable: true, previewUrl: "/fixture/sound" } });
  await f.flushFrames();
  const audio = f.gallery.querySelector("audio");
  const [id, tap] = queueCanvasTap(f);
  const finishSwitch = f.gallery.shortVideoGallerySuspendTapForNavigation();
  assert.equal(f.timers.has(id), false);
  tap.callback();
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false, "an older canvas tap cannot pause an outgoing gallery");
  assert.equal(audio.paused, false, "canceling the tap leaves the established soundtrack running until handoff");
  f.gallery.shortVideoGallerySetActive(false);
  finishSwitch();
  f.gallery.shortVideoGallerySetActive(true);
  await settle();
  assert.equal(f.gallery.classList.contains("is-gallery-timing-paused"), false, "returning to the same node releases the switch's temporary pause");
  assert.equal(audio.paused, false);
  await f.dispose();
}

{
  const f = fixture({ autoNext: true });
  await f.readyAll();
  f.gallery.shortVideoGalleryMove(-1);
  queueCanvasTap(f);
  runTimer(f, 4000);
  assert.equal(f.advances.length, 0);
  const failSwitch = f.gallery.shortVideoGallerySuspendTapForNavigation();
  failSwitch();
  await settle();
  assert.equal(f.advances.length, 0, "a canceled tap cannot open another work when the explicit switch fails");
  assert.equal(f.gallery.classList.contains("is-gallery-timing-paused"), false);
  runTimer(f, 4000);
  assert.equal(f.advances.length, 1, "after a failed switch the gallery gets a new dwell before auto-next");
  await f.dispose();
}

{
  const f = fixture(); await f.readyAll();
  const [tapId, tap] = queueCanvasTap(f);
  runTimer(f, 4000);
  assert.equal(f.gallery.dataset.galleryIndex, "0", "automatic completion waits for canvas tap arbitration");
  f.timers.delete(tapId);
  tap.callback();
  assert.equal(f.gallery.dataset.galleryIndex, "0");
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), true, "a tap at the boundary pauses the clicked item");
  f.gallery.shortVideoGalleryResume("user");
  assert.equal(f.gallery.dataset.galleryIndex, "1", "resuming continues the completed boundary");
  await f.dispose();
}

{
  const f = fixture({ live: true }); await f.readyAll();
  f.gallery.shortVideoGalleryUpdateMetadata({ id: f.video.id, sound: { localAvailable: true, previewUrl: "/fixture/sound" } });
  await f.flushFrames();
  const audio = f.gallery.querySelector("audio"), clip = f.gallery.querySelector("video");
  const audioPlays = audio.playCalls;
  queueCanvasTap(f);
  clip.onended();
  assert.equal(f.gallery.dataset.galleryIndex, "0", "native motion completion also waits for a pending tap");
  f.gallery.dispatchEvent(new Event("click"));
  f.stage.dispatchEvent(new Event("dblclick"));
  assert.equal(f.gallery.dataset.galleryIndex, "1", "a double-click releases the deferred boundary once");
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false);
  assert.equal(audio.paused, false, "the double-click keeps playback of the soundtrack continuous");
  assert.equal(audio.playCalls, audioPlays);
  await f.dispose();
}

{
  const f = fixture();
  await f.ready(f.gallery.querySelector(".short-video-gallery-image"));
  runTimer(f, 4000);
  assert.equal(f.gallery.dataset.galleryRequestedIndex, "1", "the next item is already loading automatically");
  const [tapId, tap] = queueCanvasTap(f);
  await f.ready(f.elements.find(element => element.src === "/fixture/item/1"));
  f.timers.delete(tapId);
  tap.callback();
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), true, "a decode finishing during arbitration cannot swallow gallery pause intent");
  await f.dispose();
}

{
  const f = fixture({ autoNext: true });
  await f.readyAll();
  f.gallery.shortVideoGalleryMove(-1);
  runTimer(f, 4000);
  assert.equal(f.advances.length, 1);
  const intentCount = f.intents.length;
  queueCanvasTap(f);
  assert.equal(f.intents.length, intentCount + 1, "the first tap cancels an outstanding next-work request");
  f.stage.dispatchEvent(new Event("dblclick"));
  assert.equal(f.advances.length, 2, "a double-click rechecks the interrupted last-item boundary");
  await f.dispose();
}

{
  const f = fixture({ autoNext: true }); await f.readyAll(); geometry(f);
  f.gallery.shortVideoGalleryMove(-1);
  runTimer(f, 4000);
  queueCanvasTap(f);
  f.gallery.shortVideoGalleryDragStart();
  f.gallery.shortVideoGalleryDragCancel();
  f.gallery.shortVideoGalleryMove(1);
  settleDrag(f); await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "0");
  assert.equal(f.advances.length, 1, "an explicit turn queued through rebound wins over the completed post boundary");
  await f.dispose();
}

{
  const f = fixture(); await f.readyAll();
  const [id, tap] = queueCanvasTap(f);
  f.gallery.shortVideoGalleryMove(1);
  assert.equal(f.gallery.dataset.galleryIndex, "1");
  assert.equal(f.timers.has(id), false, "gesture navigation cancels the old canvas tap");
  tap.callback();
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false, "an expired tap cannot pause the new item");

  const [jumpId, oldTap] = queueCanvasTap(f);
  f.gallery.querySelector(".short-video-gallery-progress").children[2].dispatchEvent(new Event("click"));
  assert.equal(f.gallery.dataset.galleryIndex, "2");
  assert.equal(f.timers.has(jumpId), false, "jumping directly supersedes the old canvas tap");
  oldTap.callback();
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false);
  await f.dispose();
}

{
  const f = fixture(); await f.readyAll();
  const [id, tap] = queueCanvasTap(f);
  f.gallery.shortVideoGallerySetActive(false);
  f.gallery.shortVideoGallerySetActive(true);
  assert.equal(f.timers.has(id), false, "demotion cancels the old canvas tap");
  tap.callback();
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false, "a delivered old event cannot pause a promoted gallery");

  const [validId, validTap] = queueCanvasTap(f);
  f.timers.delete(validId); validTap.callback(); validTap.callback();
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), true, "a current tap toggles playback exactly once");
  await f.dispose();
}

{
  const f = fixture(); await f.readyAll();
  const [id, tap] = queueCanvasTap(f);
  const overlay = {};
  f.gallery.shortVideoGalleryPause(overlay);
  f.gallery.shortVideoGalleryResume(overlay);
  assert.equal(f.timers.has(id), false, "opening an overlay cancels a pending tap");
  tap.callback();
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false);
  await f.dispose();
}

{
  const f = fixture({ live: true, count: 1 });
  await f.readyAll();
  f.gallery.shortVideoGalleryUpdateMetadata({ id: f.video.id, sound: { localAvailable: true, previewUrl: "/fixture/sound" } });
  await f.flushFrames();
  const clip = f.gallery.querySelector("video");
  const audio = f.gallery.querySelector("audio");
  const clipPlays = clip.playCalls;
  const audioPlays = audio.playCalls;
  const ended = clip.onended;
  clip.duration = 2;
  clip.currentTime = 2;
  clip.ended = true;
  clip.paused = true;
  ended();
  await settle();
  assert.equal(clip.playCalls, clipPlays + 1, "a single Live Photo repeats its motion when auto-next is off");
  assert.equal(clip.currentTime, 0);
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false);
  assert.equal(audio.paused, false);
  assert.equal(audio.playCalls, audioPlays, "repeating motion keeps the existing soundtrack");
  ended();
  assert.equal(clip.playCalls, clipPlays + 1, "a stale clip end cannot repeat the new playback attempt");
  assert.equal(f.intents.length, 0);
  await f.dispose();
}

for (const pauseDuringWait of [false, true]) {
  let autoNext = true;
  const f = fixture({ autoNext: () => autoNext });
  await f.readyAll();
  f.gallery.shortVideoGalleryMove(1);
  await settle();
  f.gallery.shortVideoGalleryMove(1);
  await settle();
  runTimer(f, 4000);
  assert.equal(f.gallery.dataset.galleryIndex, "2");
  assert.equal(f.advances.length, 1);
  const intents = f.intents.length;
  if (pauseDuringWait) f.gallery.shortVideoGalleryPause("user");
  autoNext = false;
  f.gallery.shortVideoGalleryAutoNextChanged();
  if (pauseDuringWait) {
    assert.equal(f.gallery.dataset.galleryIndex, "2", "changing auto-next keeps a paused photo in place");
    f.gallery.shortVideoGalleryResume("user");
  }
  await settle();
  assert.equal(f.gallery.dataset.galleryIndex, "0", "a completed final photo loops immediately after auto-next is disabled and playback is allowed");
  assert([...f.timers.values()].some(timer => timer.delay === 4000));
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false);
  assert.equal(f.intents.length, intents + (pauseDuringWait ? 2 : 0));
  await f.dispose();
}

{
  let overlayOpen = false;
  const f = fixture({ autoNext: () => overlayOpen || controller.ended("gallery", f.gallery) });
  const reads = [];
  const navigations = [];
  let nextId = null;
  const controller = createShortVideoAutoNextController({
    capture: (kind, target) => ({ kind, target, id: f.video.id }),
    owns: owner => owner.target === f.gallery && !f.gallery.shortVideoGalleryIsPaused(),
    getNavigation: () => ({ nextId, known: Boolean(nextId) }),
    loadNavigation: () => { const request = deferred(); reads.push(request); return request.promise; },
    advance: (_, id) => navigations.push(id)
  });
  await f.readyAll();
  f.gallery.shortVideoGalleryMove(-1);
  await settle();
  runTimer(f, 4000);
  assert.equal(reads.length, 1);
  const overlay = {};
  f.gallery.shortVideoGalleryPause("user");
  f.gallery.shortVideoGalleryPause(overlay);
  overlayOpen = true;
  controller.cancel();
  f.gallery.shortVideoGalleryResume("user");
  assert.equal(reads.length, 1, "a pause owner still holding playback blocks the completed advance");
  f.gallery.shortVideoGalleryResume(overlay);
  overlayOpen = false;
  await settle();
  assert.equal(reads.length, 2, "final resume restores the enabled auto-next wait immediately");
  assert(![...f.timers.values()].some(timer => timer.delay === 4000), "a completed photo must not schedule another dwell");
  nextId = "next-work";
  reads[0].resolve();
  await settle();
  assert.deepEqual(navigations, [], "the old navigation read cannot claim the newer completion");
  reads[1].resolve();
  await settle();
  assert.deepEqual(navigations, ["next-work"]);
  controller.dispose();
  await f.dispose();
}

{
  const f = fixture({ live: true, count: 1, autoNext: () => {
    f.gallery.shortVideoGalleryPause("user", { atFeedBoundary: true });
    return true;
  } });
  await f.readyAll();
  f.gallery.shortVideoGalleryUpdateMetadata({ id: f.video.id, sound: { localAvailable: true, previewUrl: "/fixture/sound" } });
  await f.flushFrames();
  const clip = f.gallery.querySelector("video"), audio = f.gallery.querySelector("audio");
  const clipPlays = clip.playCalls, audioPlays = audio.playCalls;
  clip.currentTime = clip.duration = 2;
  clip.ended = clip.paused = true;
  clip.onended();
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), true);
  assert.equal(audio.paused, true);
  f.gallery.shortVideoGalleryResume("user");
  await settle();
  assert.equal(clip.playCalls, clipPlays + 1, "play at the feed boundary replays the ended single Live Photo");
  assert.equal(audio.playCalls, audioPlays + 1, "the existing soundtrack resumes once on replay");
  assert.equal(f.advances.length, 1);
  assert.equal(f.gallery.shortVideoGalleryIsPaused(), false);
  await f.dispose();
}

{
  let autoNext = false;
  const f = fixture({ count: 1, autoNext: () => autoNext });
  await f.readyAll();
  runTimer(f, 4000);
  assert(![...f.timers.values()].some(timer => timer.delay === 4000), "a single still photo has no repeating dwell");
  autoNext = true;
  f.gallery.shortVideoGalleryAutoNextChanged();
  assert.equal(f.advances.length, 2, "enabling auto-next after the final dwell rechecks the next work");
  f.gallery.shortVideoGalleryPause("user");
  f.gallery.shortVideoGalleryAutoNextChanged();
  assert.equal(f.advances.length, 2, "an explicit pause blocks rechecking auto-next");
  await f.dispose();
}

console.log("short-video-gallery-frames: passed drag geometry, recovery, poster-first readiness, clip fallback and playback ownership");
