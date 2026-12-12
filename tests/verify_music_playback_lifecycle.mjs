import assert from "node:assert/strict";
import test from "node:test";
import { createMusicPlayer } from "../public/modules/music/player/engine.js";
import { createMusicPage } from "../public/modules/music/music-page.js";

// Real client modules with controlled media/DOM surfaces only. No HTTP, database,
// media file, browser profile, or running music service is used by this fixture.
function createFixture(t, { page = false } = {}) {
  const originals = new Map(["Audio", "window", "document", "history"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const attempts = [];
  const errors = [];
  const timers = new Map();
  const mediaActions = new Map();
  const windowListeners = new Map();
  const events = { play: 0, pause: 0 };
  let nextTimer = 1;
  class ControlledAudio {
    constructor() {
      this.src = "";
      this.paused = true;
      this.currentTime = 0;
      this.duration = 180;
      this.listeners = new Map();
      this.loads = 0;
    }
    addEventListener(name, callback) {
      const listeners = this.listeners.get(name) || [];
      listeners.push(callback);
      this.listeners.set(name, listeners);
    }
    emit(name) {
      for (const callback of this.listeners.get(name) || []) callback();
    }
    load() {
      this.loads += 1;
      this.paused = true;
    }
    play() {
      this.paused = false;
      return new Promise((resolve, reject) => attempts.push({ audio: this, source: this.src, resolve, reject }));
    }
    pause() {
      this.paused = true;
      this.emit("pause");
    }
    removeAttribute(name) {
      if (name === "src") this.src = "";
    }
  }
  globalThis.Audio = ControlledAudio;
  globalThis.window = {
    location: { href: "http://music-fixture.invalid/music/library" },
    localStorage: { getItem() { return null; }, setItem() {} },
    navigator: { mediaSession: { setActionHandler(name, handler) { mediaActions.set(name, handler); } } },
    addEventListener(name, handler) { windowListeners.set(name, handler); },
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    setTimeout(callback) { const id = nextTimer++; timers.set(id, callback); return id; },
    setInterval(callback) { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    clearInterval(id) { timers.delete(id); }
  };
  globalThis.document = {
    hidden: false,
    querySelector() { return null; },
    addEventListener() {},
    body: { classList: { toggle() {} } }
  };
  const state = { activeView: "music", music: { current: null, playbackSpeed: 1, playing: false, playbackError: "", data: { tracks: [] } } };
  const player = createMusicPlayer({
    getState: () => state,
    callbacks: {
      onError(message) { state.music.playbackError = message; errors.push(message); },
      onPlay() { events.play += 1; state.music.playbackError = ""; },
      onPause() { events.pause += 1; }
    }
  });
  const fixture = {
    state, player, attempts, errors, timers, events, mediaActions, windowListeners,
    get audio() { return player.getAudio(); },
    load(id, autoplay = true, streamUrl = `/fixture/${id}.mp3`) {
      const track = { id, title: id, streamUrl, durationMs: 180000 };
      state.music.current = track;
      player.load(track, autoplay);
      return track;
    }
  };
  if (page) {
    globalThis.history ??= { state: null };
    fixture.page = createMusicPage({
      state, els: {}, formatNumber: String, formatBytes: String,
      api: async (path) => {
        const match = path.match(/^\/api\/music\/tracks\/([^?]+)\?/);
        assert(match, `unexpected fixture API: ${path}`);
        const id = match[1];
        return { track: { id, title: id, streamUrl: `/fixture/${id}.mp3`, durationMs: 180000 }, lyrics: { lines: [{ text: id }] } };
      },
      pushRoute() {}, replaceRoute() {}, hidePersonProfile() {},
      disconnectPeopleIndexAutoload() {}, cancelScheduledWorkRendering() {},
      resetProgressiveCoverLoading() {}, setMainHeader() {}, syncRouteAfterNavigation() {}
    });
  }
  return fixture;
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const interrupted = () => new DOMException("The play() request was interrupted by a new load request.", "AbortError");

test("a cancelled autoplay cannot leave its error on a new paused route track", async t => {
  const fixture = createFixture(t, { page: true });
  await fixture.page.openTrack("A", { autoplay: true });
  fixture.page.applyRouteState({ musicTrackId: "B", musicMode: "library" });
  await fixture.page.openRouteTarget({ musicTrackId: "B" });
  assert.equal(fixture.state.music.current.id, "B");
  assert.equal(fixture.state.music.trackPageOpen, true);
  assert.equal(fixture.attempts.length, 1, "route restoration must preserve autoplay=false");
  fixture.attempts[0].reject(interrupted());
  await settle();
  assert.equal(fixture.state.music.playbackError, "", "the actual page error state must belong to B");
  assert.equal(fixture.state.music.playing, false);
});

for (const [command, expectedTracks] of [
  ["Space", ["A"]], ["MediaSession pause", ["A"]], ["pause then play", ["A", "B"]],
  ["new selection", ["A", "C"]], ["natural end", ["A", "B"]]
]) {
  test(`a pending song switch respects the latest playback command: ${command}`, async t => {
    const f = createFixture(t, { page: true });
    f.page.applyRouteState({ musicMode: "library" });
    await f.page.openTrack("A");
    const audio = f.attempts[0].audio;
    assert.equal(audio.paused, false);
    const opening = f.page.openTrack("B");
    assert.equal(f.state.music.openingTrackId, "B");
    if (command === "Space") f.windowListeners.get("keydown")({ code: "Space", preventDefault() {} });
    else if (command === "natural end") {
      audio.ended = true;
      audio.pause();
      audio.emit("ended");
    } else f.mediaActions.get("pause")();
    assert.equal(audio.paused, true);
    if (command === "pause then play") f.mediaActions.get("play")();
    if (command === "new selection") await f.page.openTrack("C");
    await opening;
    assert.equal(f.state.music.current.id, command === "new selection" ? "C" : "B");
    assert.equal(f.state.music.openingTrackId, "");
    assert.deepEqual(f.attempts.map(attempt => new URL(attempt.source).pathname), expectedTracks.map(id => `/fixture/${id}.mp3`));
    assert.equal(audio.paused, expectedTracks.length === 1);
  });
}

for (const previous of ["no previous song", "paused A"]) {
  test(`MediaSession play targets the pending song with ${previous}`, async t => {
    const f = createFixture(t, { page: true });
    f.page.applyRouteState({ musicMode: "library" });
    f.state.music.queue = [{ id: "A" }, { id: "B" }];
    if (previous === "paused A") await f.page.openTrack("A", { autoplay: false });
    const opening = f.page.openTrack("B", { autoplay: false });
    f.mediaActions.get("play")();
    assert.equal(f.state.music.openingTrackId, "B", "play must not replace the requested song with the queue head");
    assert.equal(f.attempts.length, 0, "play must not restart the previous song");
    await opening;
    assert.equal(f.state.music.current.id, "B");
    assert.deepEqual(f.attempts.map(attempt => new URL(attempt.source).pathname), ["/fixture/B.mp3"]);
  });
}

test("late old autoplay failure cannot overwrite a newer successful play", async t => {
  const fixture = createFixture(t);
  fixture.load("A");
  fixture.load("B");
  fixture.audio.emit("play");
  fixture.attempts[1].resolve();
  await settle();
  const errors = [...fixture.errors];
  fixture.attempts[0].reject(interrupted());
  await settle();
  assert.deepEqual(fixture.errors, errors);
  assert.equal(fixture.state.music.current.id, "B");
  assert.equal(fixture.state.music.playing, true);
  assert.equal(fixture.state.music.playbackError, "");
});

test("late old autoplay success cannot restart or rewrite a new paused track", async t => {
  const fixture = createFixture(t);
  fixture.load("A");
  fixture.load("B", false);
  const errors = [...fixture.errors];
  fixture.attempts[0].resolve();
  await settle();
  assert.equal(fixture.audio.paused, true);
  assert.equal(fixture.state.music.playing, false);
  assert.equal(fixture.state.music.current.id, "B");
  assert.deepEqual(fixture.errors, errors);
  assert.equal(fixture.attempts.length, 1);
});

test("a new load owns playback even when two track IDs share the source URL", async t => {
  const fixture = createFixture(t);
  fixture.load("A", true, "/fixture/shared.mp3");
  fixture.load("B", false, "/fixture/shared.mp3");
  assert.equal(fixture.audio.loads, 1, "same-source load behavior must stay unchanged");
  fixture.attempts[0].reject(interrupted());
  await settle();
  assert.equal(fixture.state.music.current.id, "B");
  assert.equal(fixture.state.music.playbackError, "");
});

for (const name of ["NotAllowedError", "AbortError"]) {
  test(`a current ${name} remains visible and retryable`, async t => {
    const fixture = createFixture(t);
    fixture.load("A");
    fixture.audio.paused = true;
    fixture.attempts[0].reject(new DOMException("current playback failed", name));
    await settle();
    assert.equal(fixture.state.music.playbackError, "current playback failed");
    fixture.player.play();
    fixture.audio.emit("play");
    fixture.attempts[1].resolve();
    await settle();
    assert.equal(fixture.state.music.playbackError, "");
    assert.equal(fixture.state.music.playing, true);
  });
}

test("a current rejection without a message preserves the fallback error", async t => {
  const fixture = createFixture(t);
  fixture.load("A");
  fixture.attempts[0].reject({});
  await settle();
  assert.equal(fixture.state.music.playbackError, "浏览器阻止了自动播放");
});

test("a newer play attempt on the same track owns errors", async t => {
  const fixture = createFixture(t);
  fixture.load("A");
  fixture.player.play();
  fixture.attempts[0].reject(new Error("old attempt"));
  await settle();
  assert.equal(fixture.state.music.playbackError, "");
  fixture.attempts[1].reject(new Error("current attempt"));
  await settle();
  assert.equal(fixture.state.music.playbackError, "current attempt");
});

for (const route of ["player.pause", "native audio.pause", "sleep timer"]) {
  test(`${route} cancels pending playback errors without a late playing write`, async t => {
    const fixture = createFixture(t);
    fixture.load("A");
    if (route === "player.pause") fixture.player.pause();
    if (route === "native audio.pause") fixture.audio.pause();
    if (route === "sleep timer") {
      fixture.player.setSleepTimer(10);
      fixture.timers.values().next().value();
      assert.equal(fixture.state.music.sleepMinutes, 0);
      assert.equal(fixture.state.music.sleepUntil, 0);
    }
    fixture.attempts[0].reject(interrupted());
    await settle();
    assert.equal(fixture.audio.paused, true);
    assert.equal(fixture.state.music.playing, false);
    assert.equal(fixture.state.music.playbackError, "");
    assert.equal(fixture.events.pause, 1);
  });
}

for (const check of ["synchronization", "interval"]) {
  test(`an overdue timed sleep still pauses during ${check}`, t => {
    const fixture = createFixture(t);
    const originalNow = Date.now;
    let time = originalNow();
    Date.now = () => time;
    t.after(() => { Date.now = originalNow; });
    fixture.load("A");
    fixture.player.setSleepTimer(10);
    const interval = [...fixture.timers.values()][1];
    time += 10 * 60000 + 1;
    if (check === "synchronization") fixture.player.syncSleepTimer();
    else interval();
    assert.equal(fixture.audio.paused, true);
    assert.equal(fixture.state.music.sleepMinutes, 0);
    assert.equal(fixture.timers.size, 0);
  });
}

test("an obsolete minute timeout cannot stop end-of-track sleep", t => {
  const fixture = createFixture(t);
  fixture.load("A");
  fixture.player.setSleepTimer(10);
  const oldTimeout = fixture.timers.values().next().value;
  fixture.player.setSleepTimer(-1);
  oldTimeout();
  assert.equal(fixture.audio.paused, false);
  assert.equal(fixture.player.sleepTimerActive(), true);
  assert.equal(fixture.state.music.sleepMinutes, -1);
});

test("releasing the source makes an outstanding play promise obsolete", async t => {
  const fixture = createFixture(t);
  fixture.load("A");
  fixture.audio.removeAttribute("src");
  fixture.audio.load();
  fixture.attempts[0].reject(interrupted());
  await settle();
  assert.equal(fixture.audio.src, "");
  assert.equal(fixture.audio.paused, true);
  assert.equal(fixture.state.music.playbackError, "");
});

test("an already changed current track cannot receive an old play error", async t => {
  const fixture = createFixture(t);
  fixture.load("A");
  fixture.state.music.current = { id: "B", streamUrl: "/fixture/B.mp3" };
  fixture.attempts[0].reject(interrupted());
  await settle();
  assert.equal(fixture.state.music.playbackError, "");
});

test("queued media events respect a later pause or play intent", async t => {
  const fixture = createFixture(t);
  fixture.load("A");
  fixture.player.pause();
  fixture.audio.emit("play");
  assert.equal(fixture.state.music.playing, false, "a queued play event must not undo pause");
  assert.equal(fixture.events.play, 0);
  fixture.player.play();
  fixture.audio.emit("pause");
  assert.equal(fixture.events.pause, 1, "a queued pause event must not cancel the latest play");
  fixture.attempts[1].reject(new Error("latest playback failed"));
  await settle();
  assert.equal(fixture.state.music.playbackError, "latest playback failed");
  fixture.attempts[0].resolve();
  await settle();
  assert.equal(fixture.state.music.playbackError, "latest playback failed");
});
