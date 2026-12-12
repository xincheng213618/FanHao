import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createMusicListPagination } from "../android-client/www/modules/music/music-list-pagination.js";
import { createMusicControlFocus } from "../android-client/www/modules/music/music-control-focus.js";
import { createMusicTrackPreferences } from "../android-client/www/modules/music/music-track-preferences.js";
import { createMusicResumePositions } from "../android-client/www/modules/music/progress-transport.js";
import { accountPayloadOwner, captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner } from "../android-client/www/js/account-owner.js";

// Actual Android page function bodies with controlled transport, Audio and RAF.
// This fixture does not start a server, read a library or decode media. Blob
// transport and play-promise ownership have separate browser/source fixtures.
const sourcePath = new URL("../android-client/www/modules/music/music-views.js", import.meta.url);
const currentSource = fs.readFileSync(sourcePath, "utf8");

function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, `negative control source boundary: ${before}`);
  return source.replace(before, after);
}

function selectionLegacy(source) {
  for (const [before, after] of [
    ["loadMusic(isListCurrent)", "loadMusic(isCurrent)"],
    ["if (!isListCurrent()) return;", "if (!isCurrent()) return;"],
    ["if (!isCurrent() || openTrackGeneration !== restoringSelection) return;", "if (!isCurrent()) return;"],
    ["const isCurrent = () => generation === openTrackGeneration && getActiveUrl() === activeUrl", "const isCurrent = () => getActiveUrl() === activeUrl"],
    ["if (pendingTrackSelection === generation) pendingTrackSelection = 0;", "pendingTrackSelection = 0;"],
    ["if (pendingTrackSelection) return;", "// Previous ended path had no pending-selection gate."],
    ["if (pendingTrackSelection || !transitionPreloadEnabled()", "if (!transitionPreloadEnabled()"],
    ["&& openTrackGeneration === handoffSelection;", ";"],
    ["&& playReportSession === session && openTrackGeneration === selection;", "&& playReportSession === session;"]
  ]) source = replaceOnce(source, before, after);
  return source;
}

function body(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert(first >= 0 && last > first, `actual function boundary: ${start}`);
  return source.slice(first, last);
}

function actualFunctions(source) {
  return [
    ["  async function renderMusicList(", "  function applyRouteParams("],
    ["  async function loadMusic(", "  function applyLoadedMusicData("],
    ["  function applyLoadedMusicData(", "  async function loadSearchOverview("],
    ["  function collectionScope(", "  function cancelCollectionSearch("],
    ["  async function openTrack(", "  function ensureAudio("],
    ["  function installAudioEvents(", "  function renderShell("],
    ["  function crossfadeAudioPair(", "  function cancelAudioFade("],
    ["  function cancelCrossfade(", "  function setVolume("],
    ["  function nextQueueCandidate(", "  function maybePromoteGaplessPreload("],
    ["  function tryPromoteGaplessPreload(", "  function playVisibleCollection("],
    ["const SAVED_QUEUE_LIMIT =", "\n"],
    ["  async function restoreLastTrack(", "  function rememberLastTrack("],
    ["  function captureQueueEdit(", "  function appendBatchTracks("]
  ].map(([start, end]) => body(source, start, end)).join("\n");
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function ticks() {
  for (let index = 0; index < 16; index += 1) await Promise.resolve();
}

function fixture(source, { restore = false } = {}) {
  const api = [], loads = [], plays = [], frames = [], rendered = [], remembered = [], retired = [];
  let url = "http://synthetic.invalid", adjacentCalls = 0, preloadCalls = 0, progressSaves = 0;
  class AudioDouble extends EventTarget {
    constructor(name) {
      super(); this.name = name; this.src = `blob:synthesis/${name}`; this.readyState = 3; this.currentTime = 52;
      this.duration = 180; this.paused = false; this.volume = 0.86; this.playbackRate = 1;
    }
    play() { const gate = deferred(); plays.push({ target: this, ...gate }); return gate.promise; }
    pause() { this.paused = true; }
  }
  const outgoing = new AudioDouble("P"), incoming = new AudioDouble("A");
  const state = {
    mode: "library", query: "", collectionQuery: "", sort: "updated", current: restore ? null : { id: "P", positionMs: 52000 },
    queue: restore ? [] : [{ id: "P" }, { id: "A", streamUrl: "/A" }],
    summary: {}, playing: true, playbackSpeed: 1, volume: 0.86, crossfadeSeconds: 0,
    resumeQueue: restore, repeat: "off", lyrics: { lines: [], raw: "" }
  };
  const trackPreferences = createMusicTrackPreferences({
    send() { throw new Error("Transition-request fixture never sends track preference writes"); }
  });
  trackPreferences.preparePayload({ track: state.current, tracks: state.queue }, trackPreferences.owner(url));
  let context;
  const bindings = {
    state, outgoing, incoming, console, URL, URLSearchParams, encodeURIComponent, trackPreferences,
    resumePositions: createMusicResumePositions(),
    accountPayloadOwner, captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner,
    DEFAULT_SORT: "updated", document: { body: { dataset: {} } },
    window: { performance: { now: () => 10 }, requestAnimationFrame: callback => { frames.push(callback); return frames.length; } },
    els: { viewTitle: {}, viewMeta: {}, viewKicker: {}, viewContent: {} },
    getActiveUrl: () => url,
    ensureAudio() { context.installAudioEvents(context.inspect().audio); },
    cancelMusicPagination() {}, applyRouteParams() {}, setActiveBottom() {},
    playlistReceipts: { cancel() {} },
    // These fixtures exercise unfiltered startup and playback transitions. The
    // full factory fixture drives scoped searches and batch selections.
    cancelCollectionSearch() {}, retireBatchList() {}, ownsBatchPlaybackQueue: () => false,
    batchListKey: () => "library",
    renderShell() { rendered.push({ kind: "shell", loading: state.loading, status: state.status, current: state.current?.id }); },
    renderMusicUiPreservingSearch() { rendered.push({ kind: "refresh", loading: state.loading, status: state.status, current: state.current?.id }); },
    emptySearchOverview: () => ({}), emptyLyricSearch: () => ({}), musicListPath: () => "/api/music/tracks",
    musicListQuery: () => "", selectedSmartPlaylist: () => null, selectedPlaylist: () => null,
    musicTitle: () => "", musicMeta: () => "", focusedLibraryView: { emptyMessage: () => "" },
    loadSmartPlaylists: async () => {}, loadPlaylists: async () => {},
    fetchJson(activeUrl, endpoint, options) {
      const gate = deferred(), owner = trackPreferences.owner(activeUrl);
      api.push({ activeUrl, endpoint, options, ...gate });
      return gate.promise.then(data => trackPreferences.preparePayload(data, owner));
    },
    cancelProgressClock() {}, createMusicProgressSession: (trackId, activeUrl, startedAt) => ({ trackId, activeUrl, startedAt }),
    hasLyrics: () => false, rememberLastTrack(track) { remembered.push(track.id); },
    absoluteUrl: (activeUrl, stream) => activeUrl + stream,
    audioSourceStore: { load(slot, target, targetUrl, options) {
      const gate = deferred(); loads.push({ slot, target, targetUrl, options, ...gate });
      return gate.promise.then(loaded => {
        if (loaded) { target.src = targetUrl; options.onAttach?.(target.src); }
        return loaded;
      });
    } },
    playAudio() { context.inspect().audio.play(); }, cancelAudioFade() {},
    scheduleGaplessPreload() { preloadCalls += 1; }, updatePlaybackUi() {}, updateLyricHighlight() {},
    transitionPreloadEnabled: () => true, reportPlayedOnce() {},
    saveProgress() {}, saveProgressSoon() { progressSaves += 1; }, maybePromoteGaplessPreload() {},
    sleepAfterCurrentTimerActive: () => false, expireSleepTimer() {},
    async playAdjacent() { adjacentCalls += 1; },
    retireAudioElement(target) { if (target) { retired.push(target.name); target.pause(); } },
    readPlaybackQueuePreference: () => ({ activeUrl: url, accountOwner: captureAccountOwner(url).owner, currentTrackId: "A", queue: [{ id: "A" }, { id: "C" }] }),
    normalizeQueueTrack: track => track,
    readLastTrackPreference: () => ({ activeUrl: url, accountOwner: captureAccountOwner(url).owner, trackId: "last-C", track: { id: "last-C" } })
  };
  // These transition cases have no user control-focus intent. Retain the real
  // helper's no-intent contract; it must never need a rendered DOM target.
  bindings.controlFocus = createMusicControlFocus({
    getActiveUrl: () => url, getStateKey: () => "", isActive: () => true,
    resolveTarget() { throw new Error("Transition-request fixture must not resolve a control-focus target without an intent"); }
  });
  context = vm.createContext(bindings);
  vm.runInContext(`
    let moduleActive=false, musicRenderGeneration=0, openTrackGeneration=0, pendingTrackSelection=0, routeControlFocus=null;
    let trackAudioPreparation=null, mountedSearchController=null, musicRenderGuard=null;
    let batchListOwner=null, collectionDataOwner=null, collectionSearchError="";
    let playbackQueueOwner=null, queueEditOwner=null, previewQueue=null;
    let playReportSession=0, currentPlaybackUrl="http://synthetic.invalid";
    let gaplessPreloadAudio=incoming, gaplessPreloadTrackId="A", gaplessPreloadActiveUrl=currentPlaybackUrl;
    let gaplessPreloadAccount=captureAccountOwner(currentPlaybackUrl);
    let audio=outgoing, gaplessHandoffPending=false, progressSession=null, progressClaimRequired=false, playedReport=null;
    let currentLyricIndex=-1, crossfadeToken=0, crossfadeOutgoingAudio=null;
    const audioEventTargets=new WeakSet();
    ${actualFunctions(source)}
    let audioPlayback=createAudioPlayback(audio,"P",currentPlaybackUrl,captureAccountOwner(currentPlaybackUrl));
    audioPlayback.source=audio.src;audioPlayback.metadataReady=true;
    function inspect() { return { audio, openTrackGeneration, pendingTrackSelection, playReportSession, gaplessHandoffPending }; }
    function queueOwner() { return playbackQueueOwner; }
    function setEditedQueue(queue) { state.queue = queue; queueEditOwner = captureQueueEdit(); }
  `, context, { filename: fileURLToPath(sourcePath) });
  context.installAudioEvents(outgoing);
  const trackBody = (id, overrides = {}) => ({ track: { id, streamUrl: `/${id}`, positionMs: 52000, ...overrides }, lyrics: { lines: [], raw: "" }, serverClockMs: 123 });
  async function finishTrack(index, id) {
    assert(api[index], `expected detail request for ${id} (${state.status || "no playback error"})`);
    api[index].resolve(trackBody(id)); await ticks();
    const load = loads.at(-1); assert(load, "current track must reach the guarded source transport");
    load.resolve(load.options.guard()); await ticks();
  }
  return { state, context, api, loads, plays, frames, rendered, remembered, retired, outgoing, incoming,
    trackBody, finishTrack, setUrl(value) { url = value; },
    counts: () => ({ adjacentCalls, preloadCalls, progressSaves }) };
}

const cases = [];
const add = (name, run) => cases.push({ name, run });

for (const failure of [false, true]) add(`primary:${failure ? "late-error" : "late-success"}-preserves-pending-selection`, async source => {
  const f = fixture(source), page = f.context.renderMusicList({});
  const chosen = f.context.openTrack("B", { autoplay: false });
  if (failure) f.api[0].reject(new Error("old primary failure"));
  else f.api[0].resolve({ tracks: [{ id: "L" }] });
  await page;
  assert.equal(f.state.loading, true); assert.equal(f.state.status, "正在打开歌曲");
  assert.deepEqual(Array.from(f.state.queue, track => track.id), ["P", "A"]);
  await f.finishTrack(1, "B"); await chosen; assert.equal(f.state.current.id, "B");
});

add("pagination:only-the-current-catalogue-queue-follows-an-unchanged-page", async source => {
  for (const choice of ["restored", "selected", "shuffled", "edited", "catalogue"]) {
    const restoring = choice === "restored";
    const f = fixture(source, { restore: restoring });
    const initial = f.context.renderMusicList({});
    f.api[0].resolve({ tracks: [{ id: "A" }, { id: "C" }], hasMore: true, catalogueRevision: "same" });
    if (restoring) { await ticks(); await f.finishTrack(1, "A"); }
    await initial;
    const more = deferred();
    const pending = createMusicListPagination({
      state: f.state, isActive: () => true, getActiveUrl: f.context.getActiveUrl,
      musicListQuery: () => "limit=2", fetchJson: () => more.promise, render() {},
      replaceQueue: f.context.replacePreviewQueue
    }).loadMoreTracks();
    if (!restoring) {
      const selected = f.state.queue.slice();
      if (choice === "edited") f.context.setEditedQueue(selected);
      if (choice === "selected") f.context.replaceListQueue(selected);
      if (choice === "shuffled") f.context.replaceListQueue(selected.reverse());
      const id = f.state.queue[0].id;
      const opened = f.context.openTrack(id, { autoplay: false });
      await f.finishTrack(1, id); await opened;
    }
    const { current, queue } = f.state;
    const owner = f.context.queueOwner();
    more.resolve({ tracks: [{ id: "D" }], offset: 2, hasMore: false, catalogueRevision: "same" });
    await pending;
    assert.deepEqual(Array.from(f.state.data.tracks, row => row.id), ["A", "C", "D"]);
    assert.equal(f.state.current, current);
    if (choice === "catalogue") assert.deepEqual(Array.from(f.state.queue, row => row.id), ["A", "C", "D"]);
    else {
      assert.equal(f.state.queue, queue, choice + " queue must survive a late page");
      assert.equal(f.context.queueOwner(), owner, choice + " queue keeps its source");
    }
  }
});

add("restore:normal-saved-queue-keeps-position-and-no-autoplay", async source => {
  const f = fixture(source, { restore: true }), page = f.context.renderMusicList({});
  f.api[0].resolve({ tracks: [{ id: "L" }] }); await ticks();
  assert.equal(f.api[1].endpoint, "/api/music/tracks/A");
  await f.finishTrack(1, "A"); await page;
  assert.equal(f.state.current.id, "A"); assert.equal(f.state.current.positionMs, 52000);
  assert.equal(f.plays.length, 0); assert.deepEqual(f.remembered, ["A"]);
});

add("restore:held-catalogue-and-saved-queue-yield-to-a-manual-queue", async source => {
  const f = fixture(source, { restore: true }), page = f.context.renderMusicList({});
  const queue = [{ id: "manual" }];
  f.context.setEditedQueue(queue);
  f.api[0].resolve({ tracks: [{ id: "L" }] });
  await page;
  assert.equal(f.api.length, 1, "a later catalogue must not trigger a saved-queue detail read");
  assert.equal(f.state.data.tracks[0].id, "L");
  assert.strictEqual(f.state.queue, queue);
  assert.equal(f.state.current, null);
});

add("restore:pending-saved-track-yields-to-user-without-last-track-fallback", async source => {
  const f = fixture(source, { restore: true }), page = f.context.renderMusicList({});
  f.api[0].resolve({ tracks: [{ id: "L" }] }); await ticks();
  const chosen = f.context.openTrack("B", { autoplay: false });
  f.api[1].resolve(f.trackBody("A")); await ticks();
  assert.equal(f.state.current, null); assert.equal(f.state.loading, true);
  assert.equal(f.api.length, 3); assert.equal(f.loads.length, 0); assert.deepEqual(f.remembered, []);
  await page;
  await f.finishTrack(2, "B"); await chosen; assert.equal(f.state.current.id, "B");
  assert.deepEqual(f.remembered, ["B"]);
});

add("gapless:pending-user-selection-blocks-automatic-promotion", async source => {
  const f = fixture(source), chosen = f.context.openTrack("B", { autoplay: false });
  assert.equal(f.context.tryPromoteGaplessPreload(), false);
  assert.equal(f.state.current.id, "P"); assert.equal(f.plays.length, 0);
  await f.finishTrack(0, "B"); await chosen; assert.equal(f.state.current.id, "B");
});

for (const result of ["success", "failure", "crossfade"]) add(`gapless:started-handoff-${result}-cannot-override-later-user-selection`, async source => {
  const f = fixture(source); if (result === "crossfade") f.state.crossfadeSeconds = 5;
  assert.equal(f.context.tryPromoteGaplessPreload({ crossfade: result === "crossfade" }), true);
  assert.equal(f.state.current.id, "A"); assert.equal(f.plays.length, 1);
  if (result === "crossfade") { f.plays[0].resolve(); await ticks(); assert.equal(f.frames.length, 1); }
  const chosen = f.context.openTrack("B", { autoplay: false }), renderCount = f.rendered.length;
  if (result === "failure") f.plays[0].reject(new Error("old incoming play rejected"));
  else if (result === "success") f.plays[0].resolve();
  else f.frames.shift()(5010);
  await ticks();
  assert.equal(f.state.current.id, "A", "old failure must not restore outgoing P over the pending selection");
  assert.equal(f.state.loading, true); assert.equal(f.state.status, "正在打开歌曲");
  assert.equal(f.context.inspect().audio, f.incoming);
  assert.equal(f.context.inspect().gaplessHandoffPending, false, "discard must release its own handoff marker");
  assert.equal(f.api.length, 1, "obsolete handoff must not hydrate or reopen A");
  assert.equal(f.rendered.length, renderCount); assert.equal(f.counts().preloadCalls, 0);
  await f.finishTrack(0, "B"); await chosen; assert.equal(f.state.current.id, "B");
});

for (const failure of [false, true]) add(`hydrate:${failure ? "late-error" : "late-success"}-preserves-pending-selection`, async source => {
  const f = fixture(source); f.state.current = { id: "A", positionMs: 52000 };
  const hydration = f.context.hydratePromotedTrack("A"), chosen = f.context.openTrack("B", { autoplay: false });
  const current = f.state.current, queue = f.state.queue, renderCount = f.rendered.length;
  if (failure) f.api[0].reject(new Error("old promoted metadata failed"));
  else f.api[0].resolve(f.trackBody("A", { title: "old hydrated title" }));
  await hydration;
  assert.strictEqual(f.state.current, current); assert.strictEqual(f.state.queue, queue);
  assert.equal(f.state.loading, true); assert.equal(f.state.status, "正在打开歌曲");
  assert.equal(f.rendered.length, renderCount); assert.deepEqual(f.remembered, []);
  await f.finishTrack(1, "B"); await chosen; assert.equal(f.state.current.id, "B");
});

add("selection:old-finally-cannot-release-new-pending-token", async source => {
  const f = fixture(source), old = f.context.openTrack("A", { autoplay: false });
  const chosen = f.context.openTrack("B", { autoplay: false }), owner = f.context.inspect().pendingTrackSelection;
  f.api[0].reject(new Error("obsolete A failed")); await old;
  assert.equal(f.context.inspect().pendingTrackSelection, owner); assert(owner > 0);
  assert.equal(f.state.status, "正在打开歌曲"); assert.equal(f.context.tryPromoteGaplessPreload(), false);
  await f.finishTrack(1, "B"); await chosen; assert.equal(f.context.inspect().pendingTrackSelection, 0);
});

add("ended:pending-user-selection-prevents-automatic-next", async source => {
  const f = fixture(source), chosen = f.context.openTrack("B", { autoplay: false });
  f.outgoing.dispatchEvent(new Event("ended")); await ticks();
  assert.equal(f.counts().progressSaves, 1, "ended still captures outgoing progress");
  assert.equal(f.counts().adjacentCalls, 0); assert.equal(f.plays.length, 0); assert.equal(f.state.current.id, "P");
  assert.equal(f.state.loading, true); assert.equal(f.state.status, "正在打开歌曲");
  await f.finishTrack(0, "B"); await chosen; assert.equal(f.state.current.id, "B");
});

add("hydrate:invalid-details-preserve-the-promoted-song", async source => {
  for (const track of [undefined, { id: "P" }, { id: "Z", streamUrl: "/Z" }, { id: "P", streamUrl: "/media/music/Z" }]) {
    const f = fixture(source);
    const { current, queue, lyrics } = f.state;
    const pending = f.context.hydratePromotedTrack("P");
    f.api[0].resolve({ track, lyrics: { raw: "wrong" }, prevId: "X", nextId: "Y" });
    await pending;
    assert.equal(f.state.current, current); assert.equal(f.state.queue, queue);
    assert.equal(f.state.lyrics, lyrics); assert.equal(f.state.nextId, undefined);
    assert.equal(f.context.attachedAudioPlayback()?.trackId, "P");
    assert.deepEqual(f.remembered, []);
    assert.match(f.state.status, /播放未中断/);
  }
  const f = fixture(source), pending = f.context.hydratePromotedTrack("P");
  f.api[0].resolve({ track: { id: "P", streamUrl: "/proxy/audio" } });
  await pending;
  assert.equal(f.state.current.streamUrl, "/proxy/audio");
  assert.deepEqual(f.remembered, ["P"]);
});

export async function runAndroidMusicTransitionRequestsFixture({ caseName = "", legacy = false } = {}) {
  const source = legacy ? selectionLegacy(currentSource) : currentSource;
  const selected = cases.filter(test => !caseName || test.name === caseName);
  assert(selected.length, `unknown case: ${caseName}`);
  // Real account-owner capture must stay inside this synthetic fixture even if
  // the invoking Node process configures persistent host localStorage.
  const priorStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value))
  } });
  try {
    for (const test of selected) {
      await test.run(source);
      console.log(`android-music-transition-requests: PASS ${test.name}`);
    }
    console.log(`android-music-transition-requests: ${selected.length} cases PASS`);
  } finally {
    if (priorStorage) Object.defineProperty(globalThis, "localStorage", priorStorage);
    else delete globalThis.localStorage;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const caseName = process.argv.find(arg => arg.startsWith("--case="))?.slice(7) || "";
  await runAndroidMusicTransitionRequestsFixture({ caseName, legacy: process.argv.includes("--legacy-selection") });
}
