import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual music page + native Chromium Audio decoding an in-memory silent WAV.
// Every API, stream and progress write belongs to this private loopback server.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");

export async function runMusicPlaybackRecoveryFixture({ casePattern = "" } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
  assert(executablePath, "Chrome or Edge required for native music recovery fixture");
  const wav = silentWav(60), faults = [], unexpected = [], failures = new Set();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    try {
      if (url.pathname === "/probe") { respond(res, harness(), "text/html; charset=utf-8"); return; }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const stream = /^\/synthetic\/audio\/([AB])\.wav$/.exec(url.pathname);
      if (stream) {
        if (failures.has(stream[1])) { respond(res, "Synthetic temporary outage", "text/plain", 503); return; }
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
        const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
        assert(start <= end && end < wav.length, "native WAV fixture range must be valid");
        res.writeHead(range ? 206 : 200, { "Content-Type": "audio/wav", "Cache-Control": "no-store", "Accept-Ranges": "bytes", "Content-Length": end - start + 1, ...(range ? { "Content-Range": `bytes ${start}-${end}/${wav.length}` } : {}) });
        res.end(wav.subarray(start, end + 1)); return;
      }
      const detail = /^\/api\/music\/tracks\/([AB])$/.exec(url.pathname);
      if (detail && req.method === "GET") {
        const id = detail[1];
        json(res, { track: { ...track(id), positionMs: 0 }, lyrics: { raw: "", lines: [] }, serverClockMs: Date.now() }); return;
      }
      const progress = /^\/api\/music\/tracks\/([AB])\/(progress|progress-session|progress-clock)$/.exec(url.pathname);
      if (progress) {
        if (progress[2] === "progress-clock") assert.equal(req.method, "GET");
        else { assert.equal(req.method, "POST"); await readBody(req); }
        json(res, progress[2] === "progress-session" ? { trackId: progress[1], progressSessionId: randomUUID(), progressSessionStartedAt: Date.now(), serverClockMs: Date.now() } : { ok: true, serverClockMs: Date.now() }); return;
      }
      if (req.method === "GET" && /\.(js|css|svg|png)$/.test(url.pathname)) {
        const filename = path.resolve(publicRoot, `.${decodeURIComponent(url.pathname)}`);
        assert(filename.startsWith(`${publicRoot}${path.sep}`), "static fixture path must stay in public");
        respond(res, fs.readFileSync(filename), url.pathname.endsWith(".css") ? "text/css" : url.pathname.endsWith(".svg") ? "image/svg+xml" : url.pathname.endsWith(".png") ? "image/png" : "text/javascript"); return;
      }
      unexpected.push(`${req.method} ${url.pathname}`); respond(res, "Unmodelled fixture endpoint", "text/plain", 404);
    } catch (error) { unexpected.push(error.message); respond(res, error.message, "text/plain", 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath, headless: true });
  let checks = 0;
  const run = async (name, task) => { if (casePattern && !name.includes(casePattern)) return; await task(); checks++; console.log(`PASS ${name}`); };
  try {
    await run("native queue loop-all next and previous wrap the boundaries", async () => {
      const page = await newPage();
      try {
        await page.locator('.music-track-table [data-music-track-id="B"] .music-track-title').click();
        await page.waitForFunction(() => fixture.state.music.current?.id === "B" && __audios[0].readyState >= 1 && !__audios[0].paused);
        await page.locator(".music-player-controls").getByRole("button", { name: "下一首", exact: true }).click();
        await page.waitForFunction(() => fixture.state.music.current?.id === "A" && __audios[0].readyState >= 1 && !__audios[0].paused);
        await page.locator(".music-player-controls").getByRole("button", { name: "上一首", exact: true }).click();
        await page.waitForFunction(() => fixture.state.music.current?.id === "B" && __audios[0].readyState >= 1 && !__audios[0].paused);
        await page.locator(".music-progress input").fill("1000");
        await page.waitForFunction(() => fixture.state.music.current?.id === "A" && __audios[0].readyState >= 1 && !__audios[0].paused);
        assert.deepEqual(await page.evaluate(() => fixture.state.music.queue.map(item => item.id)), ["A", "B"], "manual and automatic looping must keep queue order");
      } finally { await page.close(); }
    });
    await run("native failed stream retries the same song", async () => {
      failures.add("A");
      const page = await newPage();
      try {
        await page.locator('.music-track-table [data-music-track-id="A"] .music-track-title').click();
        await page.waitForFunction(() => __audios[0].error && fixture.state.music.playbackError);
        const failed = await page.evaluate(() => ({ error: __audios[0].error.code, source: __audios[0].currentSrc, paused: __audios[0].paused }));
        assert(failed.error > 0 && failed.paused, `the failed native element must be ready for a new play intent: ${JSON.stringify(failed)}`);
        failures.delete("A");
        await page.locator(".music-now-panel").getByRole("button", { name: "播放", exact: true }).click();
        await page.waitForFunction(() => !__audios[0].paused && !__audios[0].error && __audios[0].readyState >= 2 && !fixture.state.music.playbackError);
        assert.deepEqual(await page.evaluate(() => ({ current: fixture.state.music.current.id, queue: fixture.state.music.queue.map(item => item.id) })), { current: "A", queue: ["A", "B"] });
      } finally { failures.clear(); await page.close(); }
    });
    assert(checks > 0, `no recovery cases matched: ${casePattern}`);
    assert.deepEqual(faults, [], "native recovery must not hide page errors");
    assert.deepEqual(unexpected, [], "recovery must only use synthetic fixture endpoints");
    console.log(`Music playback recovery fixture passed (${checks} cases; private Chromium, native synthetic WAV)`);
    return { checks };
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }

  async function newPage() {
    const page = await browser.newPage(); page.on("pageerror", error => faults.push(error.message));
    await page.addInitScript(() => {
      const OriginalAudio = window.Audio; window.__audios = [];
      window.Audio = function (...args) { const audio = new OriginalAudio(...args); audio.muted = true; __audios.push(audio); return audio; };
    });
    await page.goto(`${base}/probe`); await page.waitForFunction(() => Boolean(window.fixture?.ready)); return page;
  }
}

function track(id) { return { id, title: `Synthetic ${id}`, artist: "Fixture", album: "Recovery", durationMs: 60000, streamUrl: `/synthetic/audio/${id}.wav`, fileName: `${id}.wav`, coverUrl: "" }; }
function harness() {
  return `<!doctype html><meta charset=utf-8><link rel=stylesheet href=/css/foundation.css><link rel=stylesheet href=/modules/music/styles/foundation.css><link rel=stylesheet href=/modules/music/styles/library.css><link rel=stylesheet href=/modules/music/styles/player.css><link rel=stylesheet href=/modules/music/styles/responsive.css><main><div id=statsRow></div><div id=workGrid></div></main><script type=module>
import {createMusicPage} from '/modules/music/music-page.js';
const tracks=${JSON.stringify([track("A"), track("B")])};
const state={activeView:'music',music:{mode:'library',data:{tracks,total:2,hasMore:false},summary:{totals:{tracks:2},roots:[]},artists:[],albums:[],hasMore:false,playlistsLoadedAt:Date.now(),smartPlaylistsLoadedAt:Date.now()}};
const api=async(url,options={})=>{const init={...options};if(init.body&&typeof init.body!=='string'){init.body=JSON.stringify(init.body);init.headers={'Content-Type':'application/json'};}const response=await fetch(url,init),data=await response.json();if(!response.ok)throw new Error(data.error||'Synthetic API failure');return data;};
const noop=()=>{};
const page=createMusicPage({api,state,els:{workGrid:document.querySelector('#workGrid'),statsRow:document.querySelector('#statsRow')},formatNumber:String,formatBytes:String,cancelScheduledWorkRendering:noop,disconnectPeopleIndexAutoload:noop,resetProgressiveCoverLoading:noop,hidePersonProfile:noop,setMainHeader:noop,openAdminScript:noop,pushRoute:noop,replaceRoute:noop,syncRouteAfterNavigation:noop});
window.fixture={state,page,ready:true};page.enter({skipRoute:true,deferInitialLoad:true});
</script>`;
}
function silentWav(seconds) {
  const rate = 8000, bytes = seconds * rate * 2, data = Buffer.alloc(44 + bytes);
  data.write("RIFF", 0); data.writeUInt32LE(36 + bytes, 4); data.write("WAVEfmt ", 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write("data", 36); data.writeUInt32LE(bytes, 40); return data;
}
function respond(res, body, type, status = 200) { if (!res.destroyed) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } }
function json(res, body) { respond(res, JSON.stringify(body), "application/json"); }
async function readBody(req) { let body = ""; for await (const chunk of req) body += chunk; return JSON.parse(body || "{}"); }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const caseOption = process.argv.find(value => value.startsWith("--case="));
  await runMusicPlaybackRecoveryFixture({ casePattern: caseOption?.slice(7) || "" });
}
