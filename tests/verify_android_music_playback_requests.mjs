import assert from "node:assert/strict";
import fs from "node:fs";
import { createMusicAudioSourceStore } from "../android-client/www/modules/music/music-audio-source.js";
import { createMusicProgressSession, createMusicPlayedReport } from "../android-client/www/modules/music/progress-session.js";
import { captureMusicProgressOwner, createMusicResumePositions } from "../android-client/www/modules/music/progress-transport.js";
import { accountPayloadOwner, captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner, registerAccountSessionResolver,
  rememberAccountPayload, setAccountOwner } from "../android-client/www/js/account-owner.js";
import { createMusicTrackPreferences } from "../android-client/www/modules/music/music-track-preferences.js";

const sourcePath = new URL("../android-client/www/modules/music/music-views.js", import.meta.url);
const currentSource = fs.readFileSync(sourcePath, "utf8");
const progressError = currentSource.match(/^    onError\(error, record\) \{[\s\S]*?^    \},/m)?.[0];
assert(progressError, "use the playback writer's actual error handler");
const args = process.argv.slice(2);
const selectedCase = args.find(arg => arg.startsWith("--case="))?.slice(7);
const withoutSelectionGuards = args.includes("--without-selection-guards");
assert(args.every(arg => arg.startsWith("--case=") || arg === "--without-selection-guards"), "known fixture arguments");
const CLOCK = 1800000000000;
const BASE = "http://android-music-playback-a.invalid:19111";
const OTHER_BASE = "http://android-music-playback-b.invalid:19112";
const tick = () => new Promise(resolve => setImmediate(resolve));

// Like verify_music_progress_clients, this runs actual named function bodies.
// Only HTTP, Audio and presentation surfaces are controlled. The imported audio
// source store and progress/account helpers are actual modules. All bytes are
// synthetic in-memory Blobs; no service, media, browser or database is accessed.
function sourceFunction(source, name) {
  const start = source.search(new RegExp("^  (?:async )?function " + name + "\\(", "m"));
  assert(start >= 0, "actual source function exists: " + name);
  const end = source.slice(start + 1).search(/\n  (?:async )?function /);
  assert(end >= 0, "actual function has a following boundary: " + name);
  return source.slice(start, start + 1 + end);
}

function deferred() {
  let resolvePromise, rejectPromise;
  const item = { settled: false };
  item.promise = new Promise((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject; });
  item.resolve = value => { assert(!item.settled, "deferred settles once"); item.settled = true; resolvePromise(value); };
  item.reject = error => { assert(!item.settled, "deferred settles once"); item.settled = true; rejectPromise(error); };
  return item;
}

function fixture() {
  const reads = [], blobs = [], plays = [], renders = [], remembered = [], preloads = [], fades = [], revoked = [];
  const sourceLoads = [], audioObjects = [], frames = [];
  const saved = [], exits = [], reports = [], claims = [];
  setAccountOwner(BASE, "account:playback_fixture_a");
  setAccountOwner(OTHER_BASE, "account:playback_fixture_b");
  const deps = { reads, blobs, plays, renders, remembered, preloads, fades, sourceLoads, audioObjects, frames, saved, exits, reports, claims,
    createMusicProgressSession, createMusicPlayedReport, captureMusicProgressOwner, createMusicTrackPreferences,
    resumePositions: createMusicResumePositions(),
    accountPayloadOwner, captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner, rememberAccountPayload, setAccountOwner, BASE, CLOCK };
  const audioSourceStore = createMusicAudioSourceStore({
    fetchImpl(url, options) {
      const request = deferred();
      const body = deferred();
      // The transport deliberately ignores AbortSignal; actual source-store
      // cancellation/ownership must still retire a response after settlement.
      blobs.push(Object.assign(request, { body, url, options }));
      return request.promise;
    },
    revokeObjectURL(url) { revoked.push(url); URL.revokeObjectURL(url); }
  });
  deps.audioSourceStore = audioSourceStore;
  const setup = `
    const {reads,blobs,plays,renders,remembered,preloads,fades,sourceLoads,audioObjects,frames,saved,exits,reports,claims,
      createMusicProgressSession,createMusicPlayedReport,captureMusicProgressOwner,createMusicTrackPreferences,audioSourceStore,
      accountPayloadOwner,captureAccountOwner,isAccountOwnerCurrent,prepareAccountOwner,rememberAccountPayload,setAccountOwner,BASE,CLOCK,resumePositions}=deps;
    const old={id:"P",title:"prior",streamUrl:"/media/P",durationMs:200000};
    const neighbour={id:"Q",title:"neighbour",streamUrl:"/media/Q"};
    const primaryData={tracks:[old,neighbour],total:2};
    const state={data:primaryData,current:old,queue:[old,neighbour],lyrics:{lines:[],raw:"prior"},
      loading:false,status:"",prevId:"",nextId:"",playbackSpeed:1.25,volume:0.8,fadeSeconds:0.25,
      fullscreen:false,fullPanel:"cover",playing:false,playReportedTrackId:"P",lyricFollowPaused:true};
    let selectedUrl=BASE,moduleActive=true,audio=null,audioPlayback=null,openTrackGeneration=0,pendingTrackSelection=0;
    let trackAudioPreparation=null,gaplessPreloadTrackId="",mountedSearchController=null;
    // The list and receipt lifecycles are covered through the full factory in the browser fixture.
    let playbackQueueOwner=null, batchListOwner=null, previewQueue=null;
    const retireBatchList=()=>{},ownsBatchPlaybackQueue=()=>false,cancelCollectionSearch=()=>{},closeQueuePosition=()=>{},closeQueueSearch=()=>{};
    const playlistReceipts={cancel(){},confirmAccount(){}},refreshPlaylistReceiptUi=()=>{};
    let playReportSession=7,currentPlaybackUrl=BASE,progressSession=createMusicProgressSession("P",BASE,CLOCK),
      progressClaimRequired=false,playedReport={prior:true},currentLyricIndex=3,gaplessHandoffPending=false;
    let progressHidden=false,miniFullscreenSession=null,pendingSearchFocus=null;
    const mountedFullPlayer=null;
    const audioEventTargets=new WeakSet();
    const progressWriter={save(record){if(record)saved.push(record);},flushKeepalive(record){if(record)exits.push(record);},reportPlayed(record){reports.push(record);},resume(){}};
    const els={viewContent:{querySelector(){return null;}}};
    let audioLoadHook=null;
    const getActiveUrl=()=>selectedUrl;
    const trackPreferences=createMusicTrackPreferences({send(){throw new Error("Playback-request fixture never sends track preference writes");}});
    trackPreferences.preparePayload({track:state.current,tracks:state.queue},trackPreferences.owner(BASE));
    const window=new EventTarget(), document=new EventTarget();
    window.requestAnimationFrame=callback=>frames.push(callback);
    const absoluteUrl=(url,path)=>new URL(path,url).href;
    const musicListQuery=()=>"sort=updated&favorite=0";
    const fetchJson=(url,path,options)=>{
      const item=deps.deferred(),owner=trackPreferences.owner(url);
      reads.push(Object.assign(item,{url,path,options}));
      return item.promise.then(data=>trackPreferences.preparePayload(rememberAccountPayload(data,owner.accountScope),owner));
    };
    class Audio extends EventTarget {
      constructor(){super();this.src="";this.paused=true;this.readyState=3;this.currentTime=0;this.duration=200;
        this.volume=state.volume;this.playbackRate=1;audioObjects.push(this);}
      pause(){this.paused=true;}
      removeAttribute(name){if(name==="src")this.src="";}
      get currentSrc(){return this.src;}
      load(){sourceLoads.push({audio:this,src:this.src});if(this.src)audioLoadHook?.(this);}
      play(){
        const item=deps.deferred();
        const owner=progressSession?.capture({trackId:state.current?.id,positionMs:this.currentTime*1000,
          durationMs:this.duration*1000,...captureMusicProgressOwner(currentPlaybackUrl)});
        plays.push(Object.assign(item,{audio:this,id:state.current?.id,src:this.src,session:playReportSession,
          selection:openTrackGeneration,url:currentPlaybackUrl,owner}));
        this.paused=false;return item.promise;
      }
    }
    const ensureAudio=()=>{audio ||= new Audio();installAudioEvents(audio);};
    const renderShell=()=>renders.push({current:state.current,loading:state.loading,status:state.status,
      pendingTrackSelection,playReportSession,currentPlaybackUrl});
    const cancelCrossfade=()=>{gaplessHandoffPending=false;};
    const cancelProgressClock=()=>{};
    const refreshProgressClock=()=>claims.push(state.current?.id);
    const cancelAudioFade=()=>{};
    const fadeAudioVolume=(target,to,duration)=>{fades.push({target,to,duration});return Promise.resolve(true);};
    const rememberLastTrack=track=>remembered.push(track);
    const scheduleGaplessPreload=()=>preloads.push(state.current);
    const hasLyrics=()=>Boolean(state.lyrics?.lines?.length);
    const updateLyricHighlight=()=>{};
    const updatePlaybackUi=()=>{},maybePromoteGaplessPreload=()=>{};
    const sleepAfterCurrentTimerActive=()=>false,tryPromoteGaplessPreload=()=>false;
  `;
  deps.deferred = deferred;
  let bodies = ["openTrack", "requireTrackDetail", "retireTrackAudioPreparation", "mergeTrackIntoQueue", "markMixedQueue", "loadAudioTrack", "installAudioEvents", "playAudio",
    "createAudioPlayback", "currentAudioPlayback", "attachedAudioPlayback", "seekCurrentAudio",
    "reportPlayedOnce", "saveProgressSoon", "saveProgress", "currentProgressRecord", "seekToLyric", "setLyricFollowPaused", "installLifecycle"]
    .map(name => sourceFunction(currentSource, name)).join("\n");
  if (withoutSelectionGuards) {
    // A deliberate in-memory negative control. It preserves source-store slot
    // cancellation, URL/DOM guards and the actual business bodies otherwise.
    bodies = bodies.replace("generation === openTrackGeneration && ", "")
      .replace("&& playReportSession === playbackSession &&", "&&")
      .replace("&& currentPlaybackUrl === playbackUrl && playReportSession === session", "&& currentPlaybackUrl === playbackUrl")
      .replace("&& openTrackGeneration === selection", "");
  }
  const expose = `{
    ${progressError}
    state,open:openTrack,load:loadAudioTrack,merge:mergeTrackIntoQueue,play:playAudio,
    inspect:()=>({audio,openTrackGeneration,pendingTrackSelection,playReportSession,currentPlaybackUrl,
      progressSession,progressClaimRequired,playedReport,moduleActive}),
    source(url){selectedUrl=url;window.dispatchEvent(new Event("fanhaoActiveServerChanged"));},
    account(owner){setAccountOwner(selectedUrl,owner);window.dispatchEvent(new Event("fanhaoAccountOwnerChanged"));},
    background(){moduleActive=false;},
    session(){playReportSession++;},
    hint(track,source=selectedUrl){mergeTrackIntoQueue(trackPreferences.preparePayload({track},trackPreferences.owner(source)).track);},
    gapless(trackId){gaplessPreloadTrackId=trackId;},
    playbackSource(url){currentPlaybackUrl=url;},
    audioLoadHook(callback){audioLoadHook=callback;},
    capture:currentProgressRecord, seek:seekToLyric,
    hide(){window.dispatchEvent(new Event("pagehide"));},
    dispose(){openTrackGeneration++;playReportSession++;trackAudioPreparation?.controller.abort();audioSourceStore.cancel("current");
      audioLoadHook=null;audioSourceStore.release(audio);}
  }`;
  const actual = new Function("deps", '"use strict";\n' + setup + "\n" + bodies + "\ninstallLifecycle(); return " + expose + ";")(deps);
  return { ...actual, reads, blobs, plays, renders, remembered, preloads, fades, revoked, sourceLoads, audioObjects, frames, saved, exits, reports, claims, resumePositions: deps.resumePositions,
    close() {
      actual.dispose();
      for (const item of reads) if (!item.settled) item.reject(new Error("fixture disposed"));
      for (const item of blobs) {
        if (!item.settled) item.resolve({ ok: true, status: 200, blob: () => item.body.promise });
        if (!item.body.settled) item.body.resolve(new Blob([new Uint8Array([73, 68, 51])], { type: "audio/mpeg" }));
      }
      for (const item of plays) if (!item.settled) item.resolve();
    }
  };
}

function metadata(id, label = "fresh") {
  return { track: { id, title: `${id}:${label}`, streamUrl: `/media/${encodeURIComponent(id)}/${label}`, durationMs: 200000,
    positionMs: 42000 }, lyrics: { lines: [{ timeMs: 0, text: `${id}:${label}` }], raw: `${id}:${label}` },
  prevId: `${id}:prev`, nextId: `${id}:next`, serverClockMs: CLOCK };
}

function hintedMetadata(id) {
  const data = metadata(id);
  data.track.streamUrl = `/media/music/${encodeURIComponent(id)}`;
  return data;
}

async function startBody(f, index) {
  const item = f.blobs[index];
  assert(item, "actual metadata continuation issued the audio fetch");
  item.resolve({ ok: true, status: 200, blob: () => item.body.promise });
  await tick();
  return item;
}

async function releaseBody(f, index, outcome = "success") {
  const item = f.blobs[index];
  if (!item.settled) await startBody(f, index);
  if (outcome === "error") item.body.reject(new Error("synthetic Blob failure"));
  else item.body.resolve(new Blob([new Uint8Array([73, 68, 51, index])], { type: "audio/mpeg" }));
  await tick();
}

async function complete(f, pending, readIndex, id, label = "fresh") {
  f.reads[readIndex].resolve(metadata(id, label));
  await tick();
  const blobIndex = f.blobs.length - 1;
  await releaseBody(f, blobIndex);
  await pending;
  return blobIndex;
}

function snapshot(f) {
  const owner = f.inspect();
  return { current: f.state.current, data: f.state.data, queue: f.state.queue, lyrics: f.state.lyrics,
    loading: f.state.loading, status: f.state.status, prevId: f.state.prevId, nextId: f.state.nextId,
    audioSrc: owner.audio?.src || "", audioTime: owner.audio?.currentTime, audioVolume: owner.audio?.volume,
    ...owner, renders: f.renders.length, remembered: f.remembered.length, preloads: f.preloads.length,
    plays: f.plays.length, fades: f.fades.length };
}

function unchanged(f, before, message) {
  const after = snapshot(f);
  for (const key of Object.keys(before)) assert.equal(after[key], before[key], `${message}: ${key}`);
}

const cases = [];
function scenario(name, run) { cases.push({ name, run }); }
async function withFixture(run) {
  const f = fixture();
  try { await run(f); }
  finally { f.close(); await tick(); }
}

scenario("normal-play-queue-owner-and-options", () => withFixture(async f => {
  const primary = f.state.data;
  const neighbour = f.state.queue[1];
  f.merge({ id: "A", title: "queued old", rating: 4 });
  const signal = new AbortController().signal;
  const guard = Object.assign(() => true, { signal });
  const pending = f.open(" A ", { renderGuard: guard, seekMs: 12300, openLyrics: true });
  assert.equal(f.reads.length, 1);
  assert.equal(f.reads[0].url, BASE);
  assert.equal(f.reads[0].path, "/api/music/tracks/A?sort=updated&favorite=0");
  assert.equal(f.reads[0].options.timeoutMs, 18000);
  assert.equal(f.reads[0].options.signal, signal);
  await complete(f, pending, 0, "A");
  const owner = f.inspect();
  assert.equal(f.state.current.id, "A"); assert.equal(f.state.data, primary);
  assert.equal(f.state.queue.filter(track => track.id === "A").length, 1);
  assert.equal(f.state.queue.find(track => track.id === "A").rating, 4);
  assert.equal(f.state.queue.find(track => track.id === "Q"), neighbour);
  assert.equal(f.state.fullPanel, "lyrics"); assert.equal(f.state.loading, false); assert.equal(f.state.status, "");
  assert.equal(owner.pendingTrackSelection, 0); assert.equal(owner.playReportSession, 8);
  assert.equal(owner.audio.currentTime, 12.3); assert.equal(owner.audio.playbackRate, 1.25);
  assert.match(owner.audio.src, /^blob:/); assert.equal(f.blobs[0].url, `${BASE}/media/A/fresh`);
  assert.equal(f.blobs[0].options.cache, "no-store"); assert(f.blobs[0].options.signal instanceof AbortSignal);
  assert.equal(f.plays.length, 1); assert.equal(f.plays[0].owner.accountOwner, "account:playback_fixture_a");
  assert.equal(f.plays[0].owner.progressSessionId, owner.progressSession.id);
  assert.equal(f.plays[0].owner.progressSessionStartedAt, CLOCK); assert.equal(f.plays[0].owner.progressSequence, 1);
  assert.equal(owner.progressSession.trackId, "A"); assert.equal(owner.progressSession.activeUrl, BASE);
  assert.equal(f.preloads.length, 1); assert.equal(f.frames.length, 1);
  f.plays[0].resolve(); await tick(); assert.equal(f.fades.length, 1);
}));

scenario("progress: outgoing audio and unloaded zero cannot become the incoming song's checkpoint", () => withFixture(async f => {
  const first = f.open("A", { autoplay: false });
  await complete(f, first, 0, "A");
  const audio = f.inspect().audio;
  audio.dispatchEvent(new Event("loadedmetadata"));
  audio.currentTime = 64;
  const second = f.open("B", { autoplay: false });
  f.reads[1].resolve(metadata("B"));
  await tick();
  assert.equal(f.state.current.id, "B");
  assert.equal(f.inspect().audio.src, "", "the replacement bytes are still held");
  audio.dispatchEvent(new Event("pause"));
  f.hide();
  assert.equal(f.exits.length, 0, "while B bytes are held pagehide must not label A's 64 seconds as B");
  assert.deepEqual(f.saved.map(record => [record.trackId, record.positionMs]), [["A", 64000]], "commit the outgoing position under its own track before clearing its audio");
  audio.readyState = 0;
  audio.currentTime = 0;
  await releaseBody(f, 1);
  await second;
  f.hide();
  assert.equal(f.exits.length, 0, "pagehide before B metadata must not overwrite its saved position with zero");
  audio.readyState = 3;
  audio.dispatchEvent(new Event("loadedmetadata"));
  f.hide();
  assert.deepEqual(f.exits.map(record => [record.trackId, record.positionMs]), [["B", 42000]]);
}));

scenario("progress: a quick return retains the latest outgoing cursor while its save is unconfirmed", () => withFixture(async f => {
  await complete(f, f.open("A", { autoplay: false }), 0, "A");
  const audio = f.inspect().audio;
  audio.dispatchEvent(new Event("loadedmetadata"));
  audio.currentTime = 64;
  await complete(f, f.open("B", { autoplay: false }), 1, "B");
  assert.deepEqual(f.saved.map(record => [record.trackId, record.positionMs]), [["A", 64000]]);
  audio.dispatchEvent(new Event("loadedmetadata"));
  await complete(f, f.open("A", { autoplay: false }), 2, "A");
  audio.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(audio.currentTime, 64, "the older track detail must not rewind an unconfirmed local cursor");
}));

for (const [condition, position] of [["ack-before-GET", 42], ["ack-during-GET", 64], ["rejected-before-GET", 42],
  ["rejected-during-GET", 42], ["older-rejected-during-GET", 70], ["unchanged-during-GET", 64],
  ["expired-before-GET", 42], ["expired-during-GET", 42], ["older-session-expired-during-GET", 70],
  ["new-account", 42], ["explicit-seek", 0], ["ended", 0]]) {
  scenario(`progress: quick return cursor ownership with ${condition}`, () => withFixture(async f => {
    await complete(f, f.open("A", { autoplay: false }), 0, "A");
    const audio = f.inspect().audio;
    audio.dispatchEvent(new Event("loadedmetadata"));
    audio.currentTime = condition === "ended" ? audio.duration : 64;
    audio.ended = condition === "ended";
    await complete(f, f.open("B", { autoplay: false }), 1, "B");
    const outgoing = f.saved[0];
    assert.equal(outgoing.positionMs, condition === "ended" ? 0 : 64000);
    audio.ended = false;
    audio.dispatchEvent(new Event("loadedmetadata"));
    const rejected = condition.includes("rejected-");
    const confirm = () => condition.includes("expired-")
      ? f.onError({ code: "MUSIC_PROGRESS_SESSION_EXPIRED", status: 409 }, outgoing)
      : f.resumePositions.confirm(outgoing, {
        ok: true, track: { id: "A", positionMs: rejected ? 42000 : outgoing.positionMs },
        progressApplied: !rejected && condition !== "unchanged-during-GET"
      });
    if (condition.endsWith("before-GET")) confirm();
    if (condition === "new-account") f.account("account:playback_fixture_other");
    const pending = f.open("A", { autoplay: false, ...(condition === "explicit-seek" ? { seekMs: 0 } : {}) });
    if (condition === "older-rejected-during-GET") f.resumePositions.remember({ ...outgoing, positionMs: 70000, progressSequence: outgoing.progressSequence + 1 });
    if (condition === "older-session-expired-during-GET") {
      f.resumePositions.remember({ ...outgoing, positionMs: 70000, progressSessionId: crypto.randomUUID() });
    }
    if (condition.endsWith("during-GET")) confirm();
    assert.deepEqual(f.claims, [], "an outgoing track cannot renew the current track's session");
    await complete(f, pending, 2, "A");
    audio.dispatchEvent(new Event("loadedmetadata"));
    assert.equal(audio.currentTime, position, "restore only the scoped pending cursor or the explicit user seek");
  }));
}

scenario("progress: expiry renews only the active playback session", () => withFixture(async f => {
  await complete(f, f.open("A", { autoplay: false }), 0, "A");
  f.inspect().audio.dispatchEvent(new Event("loadedmetadata"));
  const record = f.capture();
  const expired = { code: "MUSIC_PROGRESS_SESSION_EXPIRED", status: 409 };
  f.onError(expired, { ...record, progressSessionId: crypto.randomUUID() });
  assert.deepEqual(f.claims, []);
  f.onError(expired, record);
  assert.deepEqual(f.claims, ["A"]);
}));

for (const target of [0, 7.25]) scenario(`progress: explicit seek to ${target} survives delayed audio metadata`, () => withFixture(async f => {
  const selected = f.open("A", { autoplay: false });
  f.reads[0].resolve(metadata("A"));
  await tick();
  const audio = f.inspect().audio;
  audio.readyState = 0;
  if (target === 0) f.seek(0);
  await releaseBody(f, 0);
  await selected;
  if (target !== 0) f.seek(target * 1000);
  f.hide();
  assert.deepEqual(f.exits.map(record => [record.trackId, record.positionMs]), [["A", target * 1000]]);
  audio.readyState = 3;
  audio.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(audio.currentTime, target, "metadata must preserve the explicit seek over the server position");
}));

for (const first of ["play", "metadata"]) scenario(`progress: ${first} first retains the played receipt and owned position`, () => withFixture(async f => {
  const selected = f.open("A", { autoplay: false });
  await complete(f, selected, 0, "A");
  const audio = f.inspect().audio;
  audio.readyState = 0;
  audio.paused = false;
  if (first === "play") {
    audio.dispatchEvent(new Event("play"));
    assert.deepEqual(f.claims, ["A"]);
    assert.deepEqual(f.reports, []);
  }
  audio.readyState = 3;
  audio.dispatchEvent(new Event("loadedmetadata"));
  if (first === "metadata") {
    assert.deepEqual(f.claims, [], "ready metadata must not claim another clock");
    audio.dispatchEvent(new Event("play"));
  }
  assert.deepEqual(f.claims, ["A"]);
  assert.equal(new Set(f.reports.map(record => record.playedReportId)).size, 1);
  assert(f.reports.every(record => record.trackId === "A" && record.positionMs === 42000));
  f.account("account:replacement");
  f.hide();
  assert.deepEqual(f.exits, [], "an attached old-account source must not save using a new account");
}));

scenario("invalid-initial-guard-and-empty-id-no-get", () => withFixture(async f => {
  const before = snapshot(f);
  await f.open("A", { renderGuard: () => false }); await f.open("   ");
  assert.equal(f.reads.length, 0); assert.equal(f.blobs.length, 0); unchanged(f, before, "invalid initial intent");
}));

for (const [kind, track] of [
  ["missing", undefined], ["missing-stream", { id: "A" }], ["empty-stream", { id: "A", streamUrl: "  " }],
  ["wrong-id", hintedMetadata("Z").track], ["wrong-path", { id: "A", streamUrl: "/media/music/Z?token=fixture" }],
  ["bad-encoding", { id: "A", streamUrl: "/media/music/%ZZ" }]
]) scenario("invalid-detail-preserves-playing-source-" + kind, () => withFixture(async f => {
  await complete(f, f.open("P", { autoplay: false }), 0, "P");
  const audio = f.inspect().audio;
  audio.dispatchEvent(new Event("loadedmetadata"));
  audio.paused = false;
  audio.currentTime = 37;
  const prefetch = kind !== "missing";
  if (prefetch) f.hint(hintedMetadata("A").track);
  const before = snapshot(f), saves = f.saved.length;
  const pending = f.open("A");
  await tick();
  if (prefetch) await releaseBody(f, 1);
  f.reads[1].resolve(track ? { ...metadata("A"), track } : {});
  await tick();
  assert.equal(f.blobs.length, prefetch ? 2 : 1, "invalid detail cannot start another audio read");
  await pending;
  const after = snapshot(f);
  for (const key of ["current", "queue", "lyrics", "prevId", "nextId", "remembered", "plays", "audioSrc",
    "playReportSession", "progressSession"]) assert.equal(after[key], before[key], key);
  assert.equal(f.state.loading, false);
  assert.match(f.state.status, /歌曲资料/);
  assert.equal(f.inspect().pendingTrackSelection, 0);
  if (prefetch) assert.equal(f.blobs[1].options.signal.aborted, true);
  assert.equal(f.saved.length, saves);
  audio.currentTime = 48; audio.dispatchEvent(new Event("timeupdate"));
  assert.equal(f.saved.at(-1).trackId, "P");
  assert.equal(f.saved.at(-1).positionMs, 48000);
}));

scenario("detail-accepts-encoded-id-and-optional-fields", () => withFixture(async f => {
  const id = "A+歌/曲", streamUrl = "/media/music/" + encodeURIComponent(id) + "?token=fixture";
  const pending = f.open(id, { autoplay: false });
  f.reads[0].resolve({ track: { id, streamUrl } });
  await tick();
  await releaseBody(f, 0); await pending;
  assert.equal(f.state.current.id, id);
  assert.equal(f.blobs[0].url, BASE + streamUrl);
  assert.deepEqual(f.state.lyrics, { lines: [], raw: "" });
}));

scenario("owned-queue-audio-overlaps-detail-and-waits-for-its-resume", () => withFixture(async f => {
  const data = hintedMetadata("A");
  f.hint(data.track);
  const pending = f.open("A", { seekMs: 12000 });
  assert.equal(f.reads.length, 1);
  assert.equal(f.reads[0].options.accountScope, undefined, "detail must retain standard native account preparation");
  await tick();
  assert.equal(f.blobs.length, 1, "the owned queue URL is fetched before detail resolves");
  assert.equal(f.blobs[0].url, BASE + data.track.streamUrl);
  await releaseBody(f, 0);
  assert.equal(f.state.current.id, "P");
  assert.equal(f.plays.length, 0);
  assert.equal(f.sourceLoads.length, 0, "prefetched bytes never mount before details confirm");
  f.reads[0].resolve(data);
  await pending;
  assert.equal(f.blobs.length, 1);
  assert.equal(f.plays[0].id, "A");
  assert.equal(f.inspect().audio.currentTime, 12);
  assert.equal(f.inspect().progressSession.trackId, "A");
}));

scenario("early-audio-waits-for-native-account-preparation", () => withFixture(async f => {
  const data = hintedMetadata("A"), session = deferred();
  f.hint(data.track);
  let authenticationSignal;
  registerAccountSessionResolver((origin, signal) => {
    assert.equal(origin, BASE);
    authenticationSignal = signal;
    return session.promise;
  });
  try {
    const pending = f.open("A");
    await tick();
    assert.equal(f.blobs.length, 0, "queued metadata cannot bypass pending native authentication");
    assert.equal(authenticationSignal, f.reads[0].options.signal);
    session.resolve(); await tick();
    assert.equal(f.blobs.length, 1);
    f.reads[0].resolve(data);
    await releaseBody(f, 0); await pending;
    assert.equal(f.plays.length, 1);
  } finally {
    registerAccountSessionResolver(null);
  }
}));

for (const context of ["foreign-source", "retired-account", "passive-restore", "gapless-candidate"]) {
  scenario(`preparation-skips-${context}`, () => withFixture(async f => {
    const data = hintedMetadata("A");
    f.hint(data.track, context === "foreign-source" ? OTHER_BASE : BASE);
    if (context === "retired-account") setAccountOwner(BASE, "account:replacement");
    if (context === "gapless-candidate") f.gapless("A");
    const pending = f.open("A", { autoplay: context !== "passive-restore" });
    await tick();
    assert.equal(f.blobs.length, 0, "no early GET without an eligible playback hint");
    f.reads[0].resolve(data);
    await tick(); await releaseBody(f, 0); await pending;
    assert.equal(f.blobs.length, 1);
    assert.equal(f.plays.length, context === "passive-restore" ? 0 : 1);
  }));
}

scenario("changed-stream-discards-early-body-and-reads-authoritative-url", () => withFixture(async f => {
  f.hint(hintedMetadata("A").track);
  const pending = f.open("A");
  await tick();
  await startBody(f, 0);
  const data = metadata("A", "different");
  f.reads[0].resolve(data); await tick();
  assert.equal(f.blobs[0].options.signal.aborted, true);
  assert.equal(f.blobs[1].url, BASE + data.track.streamUrl);
  await releaseBody(f, 0);
  assert.equal(f.plays.length, 0);
  await releaseBody(f, 1); await pending;
  assert.equal(f.plays.length, 1);
  assert.equal(f.revoked.length, 0, "discarded early bytes never create an object URL");
}));

scenario("new-selection-aborts-older-preparation-and-ignores-late-detail", () => withFixture(async f => {
  const a = hintedMetadata("A"), b = hintedMetadata("B");
  f.hint(a.track); f.hint(b.track);
  const older = f.open("A");
  await tick();
  await startBody(f, 0);
  const newer = f.open("B");
  assert.equal(f.blobs[0].options.signal.aborted, true);
  assert.equal(f.reads[0].options.signal.aborted, true);
  f.reads[1].resolve(b);
  await tick();
  await releaseBody(f, 1); await newer;
  await releaseBody(f, 0);
  f.reads[0].resolve(a); await older;
  assert.deepEqual(f.plays.map(play => play.id), ["B"]);
}));

scenario("server-switch-immediately-aborts-preparation-and-return-does-not-revive-it", () => withFixture(async f => {
  const data = hintedMetadata("A");
  f.hint(data.track);
  const pending = f.open("A");
  await tick(); await startBody(f, 0);
  f.source(OTHER_BASE);
  assert.equal(f.blobs[0].options.signal.aborted, true);
  assert.equal(f.reads[0].options.signal.aborted, true);
  f.source(BASE);
  f.reads[0].resolve(data); await releaseBody(f, 0); await pending;
  assert.equal(f.state.current.id, "P");
  assert.equal(f.plays.length, 0);
}));

for (const stage of ["before-detail", "before-body"]) {
  scenario(`account-switch-${stage}-rejects-prepared-audio`, () => withFixture(async f => {
    const data = hintedMetadata("A");
    f.hint(data.track);
    const pending = f.open("A");
    await tick();
    if (stage === "before-detail") await releaseBody(f, 0);
    else { f.reads[0].resolve(data); await tick(); await startBody(f, 0); }
    f.account("account:replacement");
    assert.equal(f.blobs[0].options.signal.aborted, true, "account changes abort the early read immediately");
    assert.equal(f.reads[0].options.signal.aborted, true);
    if (stage === "before-detail") f.reads[0].resolve(data);
    else await releaseBody(f, 0);
    await pending;
    assert.equal(f.plays.length, 0);
    assert.equal(f.blobs.length, 1);
    assert.equal(f.sourceLoads.filter(load => load.src).length, 0);
    assert.equal(f.revoked.length, 0);
  }));
}

scenario("offline-detail-retires-pending-early-body", () => withFixture(async f => {
  f.hint(hintedMetadata("A").track);
  const pending = f.open("A");
  await tick();
  await startBody(f, 0);
  f.reads[0].reject(Error("offline detail")); await pending;
  assert.equal(f.blobs[0].options.signal.aborted, true);
  await releaseBody(f, 0);
  assert.equal(f.state.current.id, "P");
  assert.equal(f.state.status, "offline detail");
  assert.equal(f.plays.length, 0);
}));

scenario("early-audio-failure-allows-one-normal-read-after-detail", () => withFixture(async f => {
  const data = hintedMetadata("A");
  f.hint(data.track);
  const pending = f.open("A");
  await tick();
  await releaseBody(f, 0, "error");
  assert.equal(f.blobs.length, 1);
  f.reads[0].resolve(data); await tick();
  assert.equal(f.blobs.length, 2);
  await releaseBody(f, 1); await pending;
  assert.deepEqual(f.plays.map(play => play.id), ["A"]);
}));

for (const outcome of ["success", "error"]) {
  for (const newer of ["pending", "complete"]) {
    scenario(`metadata-old-${outcome}-after-B-${newer}`, () => withFixture(async f => {
      const old = f.open("A");
      const next = f.open("B");
      if (newer === "complete") await complete(f, next, 1, "B");
      const before = snapshot(f);
      if (outcome === "success") f.reads[0].resolve(metadata("A", "old"));
      else f.reads[0].reject(new Error("old metadata error"));
      await tick();
      unchanged(f, before, "old metadata cannot publish or clear latest pending token");
      assert.equal(f.blobs.length, newer === "complete" ? 1 : 0);
      await old;
    }));
  }
  scenario(`metadata-same-id-new-selection-${outcome}`, () => withFixture(async f => {
    const old = f.open("A");
    const next = f.open("A");
    await complete(f, next, 1, "A", "new");
    const before = snapshot(f);
    if (outcome === "success") f.reads[0].resolve(metadata("A", "old"));
    else f.reads[0].reject(new Error("same-id old metadata error"));
    await tick(); unchanged(f, before, "same id still has a newer selection");
    assert.equal(f.blobs.length, 1);
    await old;
  }));
  for (const invalidation of ["source", "session", "renderGuard"]) {
    scenario(`metadata-${invalidation}-switch-${outcome}`, () => withFixture(async f => {
      let valid = true;
      const old = f.open("A", { renderGuard: () => valid });
      if (invalidation === "source") f.source(OTHER_BASE);
      if (invalidation === "session") f.session();
      if (invalidation === "renderGuard") valid = false;
      const before = snapshot(f);
      if (outcome === "success") f.reads[0].resolve(metadata("A", "old"));
      else f.reads[0].reject(new Error("retired metadata error"));
      await tick();
      // The finally block owns only its pending token and may release it.
      const after = snapshot(f); before.pendingTrackSelection = after.pendingTrackSelection;
      assert.equal(after.pendingTrackSelection, 0); unchanged(f, before, "retired metadata result");
      assert.equal(f.blobs.length, 0);
      await old;
    }));
  }
  for (const newer of ["pending", "complete"]) {
    scenario(`blob-old-${outcome}-after-B-${newer}`, () => withFixture(async f => {
      const old = f.open("A"); f.reads[0].resolve(metadata("A", "old")); await tick(); await startBody(f, 0);
      const next = f.open("B");
      if (newer === "complete") await complete(f, next, 1, "B");
      const before = snapshot(f);
      await releaseBody(f, 0, outcome); await old;
      unchanged(f, before, "old Blob must not play, render or clear B pending token");
      assert.equal(f.plays.length, newer === "complete" ? 1 : 0);
      if (newer === "pending" && outcome === "success") assert.equal(f.revoked.length, 1, "unpublished old object URL released");
      if (newer === "complete") assert.equal(f.blobs[0].options.signal.aborted, true);
    }));
  }
  scenario(`blob-same-id-new-selection-${outcome}`, () => withFixture(async f => {
    const old = f.open("A"); f.reads[0].resolve(metadata("A", "old")); await tick(); await startBody(f, 0);
    f.open("A");
    const before = snapshot(f);
    await releaseBody(f, 0, outcome); await old;
    unchanged(f, before, "same-id pending selection retires old Blob"); assert.equal(f.plays.length, 0);
  }));
  for (const invalidation of ["source", "session", "renderGuard"]) {
    scenario(`blob-${invalidation}-switch-${outcome}`, () => withFixture(async f => {
      let valid = true;
      const old = f.open("A", { renderGuard: () => valid });
      f.reads[0].resolve(metadata("A", "old")); await tick(); await startBody(f, 0);
      if (invalidation === "source") f.source(OTHER_BASE);
      if (invalidation === "session") f.session();
      if (invalidation === "renderGuard") valid = false;
      const before = snapshot(f);
      await releaseBody(f, 0, outcome); await old;
      before.pendingTrackSelection = f.inspect().pendingTrackSelection;
      assert.equal(before.pendingTrackSelection, 0); unchanged(f, before, "retired Blob result");
      assert.equal(f.plays.length, 0);
    }));
  }
}

for (const stage of ["metadata", "blob"]) {
  scenario(`current-${stage}-failure-can-retry`, () => withFixture(async f => {
    const failed = f.open("A");
    if (stage === "metadata") f.reads[0].reject(new Error("current metadata failed"));
    else { f.reads[0].resolve(metadata("A")); await tick(); await releaseBody(f, 0, "error"); }
    await failed;
    assert.equal(f.state.loading, false); assert.match(f.state.status, stage === "metadata" ? /current metadata failed/ : /Blob failure/);
    assert.equal(f.inspect().pendingTrackSelection, 0); assert.equal(f.plays.length, 0);
    const retry = f.open("A"); await complete(f, retry, 1, "A", "retry");
    assert.equal(f.state.current.title, "A:retry"); assert.equal(f.state.status, "");
    assert.equal(f.plays.length, 1); assert.equal(f.inspect().pendingTrackSelection, 0);
  }));
}

scenario("manual-background-without-render-guard-can-play", () => withFixture(async f => {
  f.background();
  const pending = f.open("A"); await complete(f, pending, 0, "A");
  assert.equal(f.inspect().moduleActive, false); assert.equal(f.state.current.id, "A");
  assert.equal(f.plays.length, 1); assert.equal(f.preloads.length, 1);
}));

scenario("new-selection-in-audio-load-blocks-post-await-autoplay", () => withFixture(async f => {
  let latest;
  f.audioLoadHook(() => { f.audioLoadHook(null); latest = f.open("B"); });
  const old = f.open("A"); f.reads[0].resolve(metadata("A")); await tick(); await releaseBody(f, 0); await old;
  assert.equal(f.reads.length, 2); assert.equal(f.state.loading, true); assert.equal(f.state.status, "正在打开歌曲");
  assert.equal(f.inspect().pendingTrackSelection, 2); assert.equal(f.plays.length, 0); assert.equal(f.preloads.length, 0);
  assert.equal(f.renders.length, 2, "only the two starting intents render while B is pending");
  await complete(f, latest, 1, "B"); assert.equal(f.plays.length, 1); assert.equal(f.plays[0].id, "B");
}));

for (const outcome of ["success", "error"]) {
  for (const invalidation of ["selection", "source", "session"]) {
    scenario(`play-late-${outcome}-after-${invalidation}`, () => withFixture(async f => {
      const opening = f.open("A"); await complete(f, opening, 0, "A");
      assert.equal(f.plays.length, 1);
      if (invalidation === "selection") f.open("A");
      if (invalidation === "source") f.playbackSource(OTHER_BASE);
      if (invalidation === "session") f.session();
      const before = snapshot(f);
      if (outcome === "success") f.plays[0].resolve(); else f.plays[0].reject(new Error("late play blocked"));
      await tick(); unchanged(f, before, "late Audio.play receipt cannot fade or overwrite newer owner");
    }));
  }
}

scenario("current-play-error-and-manual-retry", () => withFixture(async f => {
  const pending = f.open("A"); await complete(f, pending, 0, "A");
  f.plays[0].reject(new Error("current play blocked")); await tick();
  assert.equal(f.state.status, "current play blocked"); assert.equal(f.fades.length, 0);
  assert.equal(f.inspect().audio.volume, f.state.volume);
  f.inspect().audio.paused = true;
  f.play(); assert.equal(f.plays.length, 2); f.plays[1].resolve(); await tick();
  assert.equal(f.fades.length, 1, "current retry completion can apply its fade");
}));

export async function runAndroidMusicPlaybackRequests({ caseName = selectedCase } = {}) {
  const chosen = caseName ? cases.filter(item => item.name === caseName) : cases;
  assert(chosen.length, "known --case name: " + caseName);
  // Keep account-owner persistence in memory even if the invoking Node process
  // happens to configure a localstorage file. Restore the host surface afterward.
  const priorStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value))
  } });
  try {
    for (const item of chosen) { await item.run(); console.log(`PASS ${item.name}`); }
    console.log(`Android music playback requests: ${chosen.length} cases PASS${withoutSelectionGuards ? " (negative control unexpectedly passed)" : ""}`);
    return chosen.length;
  } finally {
    if (priorStorage) Object.defineProperty(globalThis, "localStorage", priorStorage);
    else delete globalThis.localStorage;
  }
}

if (process.argv[1] && new URL(`file:///${process.argv[1].replace(/\\/g, "/")}`).href === import.meta.url) {
  await runAndroidMusicPlaybackRequests();
}
