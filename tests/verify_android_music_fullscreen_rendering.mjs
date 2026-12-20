import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Full Android index/app/adapter/current CSS and native DOM/images. Only Audio
// and synthetic loopback API bytes are controlled; no real service/media/DB.
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const www = path.join(project, "android-client/www");
assert.ok(process.argv.slice(2).every(value => value.startsWith("--case=")));
const pattern = process.argv.find(value => value.startsWith("--case="))?.slice(7) || "";
assert.ok(!pattern || ["updates", "lyrics", "long-lyrics", "retirement", "owner"].includes(pattern), "known bounded case");
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert.ok(executablePath, "installed private Chromium required");
let browser, sequence = 0;
const failures = [], surfaces = [];
function track(index, prefix = "") {
  return { id: `${prefix}T${index + 1}`, title: `合成歌曲 ${String(index + 1).padStart(4, "0")}`, artist: `合成歌手 ${index % 2}`,
    artistId: `S${index % 2}`, album: "合成专辑", albumId: "A", fileName: `T${index + 1}.mp3`, durationMs: 180000,
    streamUrl: `/synthetic/audio/T${index + 1}`, coverUrl: `/synthetic/cover-${index}.svg`, favorite: false, rating: 0 };
}
function startup() {
  localStorage.setItem("fanhao.serverUrl", location.origin);
  localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "music", params: { mode: "library", dashboard: "0" } }));
  window.__musicAudit = { realm: crypto.randomUUID(), audios: [], host: null, read: null };
  class AudioDouble extends EventTarget {
    constructor() { super(); this.src = ""; this.paused = true; this.currentTime = 0; this.duration = 180; this.readyState = 4; this.volume = .8; this.playbackRate = 1; __musicAudit.audios.push(this); }
    load() { this.currentTime = 0; this.paused = true; queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata"))); }
    play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
    pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
    removeAttribute(name) { if (name === "src") this.src = ""; }
    get currentSrc() { return this.src; }
  }
  window.Audio = AudioDouble; window.AudioContext = undefined; window.webkitAudioContext = undefined;
}
function instrument(source, url) {
  if (url === "/app.js") {
    const marker = "function createAndroidModuleHost() {\n  return Object.freeze({";
    assert.equal(source.split(marker).length, 2);
    return source.replace(marker, "function createAndroidModuleHost() {\n  window.__musicAudit.updateServer = updateServer;\n  return window.__musicAudit.host = Object.freeze({");
  }
  const start = "export function createMusicViews(deps) {";
  assert.equal(source.split(start).length, 2);
  source = source.replace(start, `${start}\n  window.__musicAudit.read = () => ({ state, audio, progressBindings });`);
  const error = "    onError(error, record) {";
  assert.equal(source.split(error).length, 2);
  return source.replace(error, "    onError: window.__musicAudit.reportError = function (error, record) {");
}
async function surface() {
  const cases = new Map(), held = new Set(); let otherServer;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), f = cases.get(req.headers["x-fixture-case"]), p = url.pathname.replace(/^\/source-two/, "");
    const sourceTwo = req.socket.localPort === otherServer?.address()?.port;
    const send = (body, type = "application/json", status = 200) => { if (!res.destroyed) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] || "*" }); res.end(body); } };
    try {
      if (req.method === "OPTIONS") return send("", "text/plain", 204);
      if (p.startsWith("/api/")) {
        assert.ok(f); const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
        const record = { path: p, query: Object.fromEntries(url.searchParams), method: req.method, body, rows: 0 }; f.requests.push(record);
        const summary = { totals: { tracks: f.tracks.length, artists: 2, albums: 1, durationMs: f.tracks.length * 180000 }, roots: [], recent: [], topPlayed: [] };
        let payload = {};
        if (p === "/api/music/tracks") {
          assert.equal(req.method, "GET");
          let tracks = f.tracks;
          if (sourceTwo) tracks = tracks.map(value => ({ ...value, title: `另一来源 ${value.title}` }));
          if (url.searchParams.get("q")) tracks = tracks.filter(value => value.title.includes(url.searchParams.get("q")));
          if (url.searchParams.get("artist")) tracks = tracks.filter(value => value.artistId === url.searchParams.get("artist"));
          if (url.searchParams.get("favorite")) tracks = tracks.filter(value => value.favorite);
          const limit = Number(url.searchParams.get("limit") || 80), offset = Number(url.searchParams.get("offset") || 0);
          payload = { tracks: tracks.slice(offset, offset + limit), summary, total: tracks.length, offset, limit, nextOffset: Math.min(tracks.length, offset + limit),
            hasMore: offset + limit < tracks.length, artists: [], albums: [], genres: [], languages: [] }; record.rows = payload.tracks.length;
        } else if (/^\/api\/music\/tracks\/T\d+$/.test(p)) { assert.equal(req.method, "GET"); payload = { track: f.tracks.find(value => value.id === p.split("/").at(-1)), lyrics: f.lyrics || { lines: [], raw: "" } }; }
        else if (/^\/api\/music\/tracks\/T\d+\/(?:favorite|rating|progress|progress-session)$/.test(p)) {
          assert.equal(req.method, "POST"); const id = p.split("/").at(-2), value = f.tracks.find(value => value.id === id);
          if (p.endsWith("/favorite")) value.favorite = Boolean(body.favorite);
          if (p.endsWith("/rating")) value.rating = Number(body.rating || 0);
          payload = p.endsWith("/progress-session") ? { progressSessionStartedAt: Date.UTC(2026, 10, 5), progressSessionId: `synthetic-session-${++f.sessions}` } : { track: value, ok: true };
        } else if (p === "/api/music/smart-playlists") payload = { smartPlaylists: [] };
        else if (p === "/api/music/playlists") payload = { playlists: [] };
        else if (p === "/api/music/artists") payload = { artists: [], total: 0, summary };
        else if (p === "/api/music/albums") payload = { albums: [], total: 0, summary };
        else if (p === "/api/music/summary") payload = summary;
        else if (p === "/api/library") payload = { people: [], works: [], totals: { people: 0, works: 0, videos: 0, infoFiles: 0 }, user: { favorites: [], historyCount: 0 }, availableRoots: [], access: { mode: "loopback" } };
        else if (p === "/api/modules") payload = { modules: [] };
        else if (p === "/api/accounts/status") payload = { user: f.accountId ? { id: f.accountId, username: "Synthetic" } : null, accountLoginRequired: false, registrationEnabled: true };
        else if (p === "/api/auth/status") payload = { authenticated: Boolean(f.accountId), user: f.accountId ? { id: f.accountId, username: "Synthetic" } : null };
        else if (p === "/api/history") payload = { works: [], total: 0 };
        else if (p === "/api/favorites/folders") payload = { folders: [] };
        else if (p === "/api/system/control") payload = { ok: true, platform: "unsupported", actions: [] };
        else if (p === "/api/android/update") payload = { available: false, versionCode: 0 };
        else if (p.endsWith("/summary")) payload = { totals: {}, items: [], channels: [] };
        else failures.push(`unmodelled API ${req.method} ${p}`);
        const gate = f.holds.find(value => !value.used && value.match(url));
        if (gate) { gate.used = true; held.add(gate); gate.requested(); await gate.promise; held.delete(gate); }
        return send(JSON.stringify(payload));
      }
      if (p.startsWith("/synthetic/audio/")) return send("controlled AudioDouble bytes", "audio/mpeg");
      if (p.startsWith("/synthetic/")) return send('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#888"/></svg>', "image/svg+xml");
      if (p === "/favicon.ico") return send("", "image/x-icon", 204);
      const relative = url.pathname === "/" ? "/index.html" : url.pathname, target = path.resolve(www, `.${relative}`); assert.ok(target.startsWith(`${www}${path.sep}`));
      let code = fs.readFileSync(target);
      if (relative === "/app.js" || relative === "/modules/music/music-views.js") code = instrument(code.toString().replaceAll("\r\n", "\n"), relative);
      if (relative === "/index.html") code = code.toString().replace("<head>", `<head><script>(${startup.toString()})()</script>`);
      send(code, relative.endsWith(".js") ? "text/javascript" : relative.endsWith(".css") ? "text/css" : relative.endsWith(".html") ? "text/html" : "application/octet-stream");
    } catch (error) { failures.push(`${url.pathname}: ${error.message}`); send(error.message, "text/plain", 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  otherServer = createServer(server.listeners("request")[0]);
  await new Promise(resolve => otherServer.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const result = { base, otherBase: `http://127.0.0.1:${otherServer.address().port}`, async open(count = 160) {
    const id = `case-${++sequence}`, f = { id, tracks: Array.from({ length: count }, (_, index) => track(index)), requests: [], sessions: 0, holds: [] };
    cases.set(id, f); f.context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, extraHTTPHeaders: { "X-Fixture-Case": id } });
    f.page = await f.context.newPage(); f.page.on("pageerror", error => failures.push(error.message));
    await f.page.route(new RegExp(`^https?://(?!127\\.0\\.0\\.1:(?:${server.address().port}|${otherServer.address().port})(?:/|$))`), route => route.abort());
    await f.page.goto(base, { waitUntil: "networkidle" }); await ready(f.page, Math.min(80, count));
    for (let visible = Math.min(80, count); visible < count;) {
      await f.page.evaluate(() => document.querySelector(".music-mobile-load-more").click()); visible = Math.min(count, visible + 80); await ready(f.page, visible);
    }
    return f;
  }, async close() { for (const gate of held) gate.release(); for (const value of [server, otherServer]) { value.closeAllConnections(); await new Promise(resolve => value.close(resolve)); } } };
  surfaces.push(result); return result;
}
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function ready(page, count) {
  await page.waitForFunction(count => document.querySelectorAll("#viewContent .music-mobile-list .music-mobile-track").length === count
    && !document.querySelector("#viewContent .music-mobile-load-more:disabled"), count, { timeout: 30000 }); await frames(page);
}
async function fullscreen(f, open) {
  await f.page.locator(open ? ".music-mobile-mini-open" : ".music-mobile-full-dismiss").focus(); await f.page.keyboard.press("Enter");
  await f.page.waitForFunction(open => Boolean(document.querySelector("#viewContent .music-mobile-full-player")) === open, open); await frames(f.page);
}
async function snapshot(page) {
  return page.evaluate(() => {
    const { state, audio } = __musicAudit.read();
    return { route: __musicAudit.host.navigation.currentParams(), title: document.querySelector("#viewTitle").textContent, meta: document.querySelector("#viewMeta").textContent,
      current: state.current, queue: state.queue.map(value => value.id), playing: state.playing, fullscreen: state.fullscreen,
      lyricFollowPaused: state.lyricFollowPaused, fullPanel: state.fullPanel, queueOpen: state.queueOpen,
      audio: { count: __musicAudit.audios.length, paused: audio.paused, time: audio.currentTime, rate: audio.playbackRate } };
  });
}
async function select(f, id = "T1") {
  await f.page.locator(`.music-mobile-list .music-mobile-track[data-track-id="${id}"]`).press("Enter");
  await f.page.waitForFunction(id => { const { state, audio } = __musicAudit.read(); return state.current?.id === id && !state.loading && !audio.paused; }, id);
  await frames(f.page);
}
async function press(f, selector) { await f.page.locator(selector).focus(); await f.page.keyboard.press("Enter"); await frames(f.page); }
async function updates(surface) {
  const f = await surface.open(120);
  try {
    f.lyrics = { raw: "[00:00]合成歌词\n[00:01]下一句", lines: [{ timeMs: 0, text: "合成歌词" }, { timeMs: 1000, text: "下一句" }] };
    await select(f);
    await fullscreen(f, true);
    await f.page.locator(".music-mobile-progress.full input").evaluate(node => { node.value = "250"; node.dispatchEvent(new Event("input", { bubbles: true })); });
    await f.page.waitForFunction(() => __musicAudit.read().audio.currentTime === 45);
    await press(f, ".music-mobile-full-quick-actions .favorite");
    await f.page.waitForFunction(() => __musicAudit.read().state.current.favorite === true);
    await press(f, ".music-mobile-full-settings");
    await press(f, '.music-mobile-playback-settings-sheet button[aria-label="设为 4 星"]');
    await f.page.waitForFunction(() => __musicAudit.read().state.current.rating === 4);
    await press(f, ".music-mobile-playback-settings-close");
    await press(f, ".music-mobile-full-queue");
    assert.equal(await f.page.getByRole("button", { name: "搜索播放队列", exact: true }).isEnabled(), true);
    const receiptPanel = f.page.locator(".music-mobile-queue-sheet .music-mobile-playlist-receipts");
    assert.equal(await receiptPanel.count(), 1, "queue includes the receipt recovery panel");
    assert.equal(await receiptPanel.isVisible(), false, "receipt recovery is hidden without pending receipts");
    await press(f, ".music-mobile-queue-sheet .music-mobile-sheet-close");
    await press(f, '.music-mobile-full-controls button[aria-label="下一首"]');
    await f.page.waitForFunction(() => __musicAudit.read().state.current?.id === "T2" && !__musicAudit.read().state.loading);
    await frames(f.page);
    await fullscreen(f, false);
    await f.page.evaluate(() => __musicAudit.reportError({ code: "MUSIC_PROGRESS_CAPACITY", message: "合成进度容量已满" }));
    await fullscreen(f, true);
    await fullscreen(f, false);
    assert.equal(await f.page.locator("#viewMeta").textContent(), "合成进度容量已满");
    await f.page.evaluate(() => { window.__audioBefore = __musicAudit.read().audio; });
    for (let round = 0; round < 4; round++) { await fullscreen(f, true); await fullscreen(f, false); }
    const lifecycle = await f.page.evaluate(() => ({ same: window.__audioBefore === __musicAudit.read().audio,
      bindings: __musicAudit.read().progressBindings.length,
      connected: __musicAudit.read().progressBindings.every(binding => Object.values(binding).some(node => node?.isConnected)),
      full: document.querySelectorAll("#viewContent .music-mobile-full-player").length }));
    assert.deepEqual(lifecycle, { same: true, bindings: 1, connected: true, full: 0 }, "repeat close prunes removed full bindings without replacing audio");
    console.log("Music fullscreen current-state updates and audio/binding lifetime passed");
  } finally { await f.context.close(); }
}
async function longLyricsFollow(surface) {
  const f = await surface.open(12);
  try {
    f.lyrics = { lines: Array.from({ length: 1000 }, (_, index) => ({ timeMs: index * 1000, text: `Lyric ${index}` })) };
    await select(f);
    await fullscreen(f, true);
    await press(f, 'button[aria-label="切换到歌词"]');
    const lines = f.page.locator(".music-mobile-full-lyric-lines");
    const active = lines.locator("[data-index].active");
    const previous = '.music-mobile-lyric-pages [data-lyric-page="previous"]';
    const next = '.music-mobile-lyric-pages [data-lyric-page="next"]';
    const tick = async seconds => {
      await f.page.evaluate(seconds => {
        const { audio } = __musicAudit.read();
        audio.duration = 1000;
        audio.currentTime = seconds;
        audio.dispatchEvent(new Event("timeupdate"));
      }, seconds);
      await frames(f.page);
    };
    const activeIndices = () => active.evaluateAll(rows => rows.map(row => Number(row.dataset.index)));
    const assertRange = async (start, count = 180) => {
      const indices = await lines.locator("[data-index]").evaluateAll(rows => rows.map(row => Number(row.dataset.index)));
      assert.deepEqual(indices, Array.from({ length: count }, (_, index) => start + index), "only the requested lyric section is mounted");
    };
    await tick(179);
    assert.deepEqual(await activeIndices(), [179]);
    await assertRange(0);
    await tick(180);
    assert.deepEqual(await activeIndices(), [180], "the first lyric beyond the old 180-row display follows playback");
    await assertRange(180);

    await f.page.locator(next).evaluate(button => { window.__lyricNext = button; });
    await press(f, next);
    await assertRange(360);
    assert.equal(await f.page.locator(next).evaluate(button => button === __lyricNext && button === document.activeElement), true,
      "manual section navigation keeps its keyboard trigger focused");
    assert.equal(await f.page.evaluate(() => __musicAudit.read().state.lyricFollowPaused), true);
    await tick(900);
    await assertRange(360);
    assert.deepEqual(await activeIndices(), [], "playback elsewhere does not replace the section being browsed");

    const scrollTop = await lines.evaluate(panel => { panel.scrollTop = 140; return panel.scrollTop; });
    assert.ok(scrollTop > 0);
    await press(f, ".music-mobile-full-queue");
    await assertRange(360);
    await press(f, '.music-mobile-queue-sheet [aria-label="关闭队列"]');
    await assertRange(360);
    assert.equal(await lines.evaluate(panel => panel.scrollTop), scrollTop, "a remount during manual browse preserves lyric scroll");
    await lines.locator('[data-index="360"]').evaluate(row => { window.__retiredLyricRow = row; });
    await press(f, ".music-mobile-lyric-follow");
    assert.deepEqual(await activeIndices(), [900], "resuming follow jumps from the browsed section to playback");
    await assertRange(900, 100);
    assert.equal(await lines.evaluate(panel => panel === document.activeElement), true,
      "resuming with the keyboard moves focus to the visible lyric panel");
    assert.equal(await f.page.locator(".music-mobile-lyric-follow").evaluate(button => button.tabIndex), -1,
      "the hidden follow control leaves the Tab order");
    assert.equal(await f.page.locator(next).getAttribute("aria-disabled"), "true");
    assert.equal(await f.page.evaluate(() => {
      const { audio } = __musicAudit.read();
      __retiredLyricRow.click();
      return audio.currentTime;
    }), 900, "retired lyric rows cannot seek the active track");

    await f.page.waitForFunction(() => {
      const lines = document.querySelector(".music-mobile-full-lyric-lines");
      const row = lines?.querySelector('[data-index="900"].active');
      if (!row) return false;
      const bounds = lines.getBoundingClientRect();
      const line = row.getBoundingClientRect();
      return line.top < bounds.bottom && line.bottom > bounds.top;
    }, null, { timeout: 5000 });
    const row = lines.locator('[data-index="901"]');
    assert.equal(await row.count(), 1, "nearby late lines can be activated");
    await row.click();
    await frames(f.page);
    assert.equal(await f.page.evaluate(() => __musicAudit.read().audio.currentTime), 901, "a late lyric button seeks the attached audio");
    assert.deepEqual(await activeIndices(), [901]);
    await fullscreen(f, false);
    await fullscreen(f, true);
    await press(f, 'button[aria-label="切换到歌词"]');
    assert.deepEqual(await activeIndices(), [901], "reopening lyrics restores follow at the current playback time");
    await tick(999);
    assert.deepEqual(await activeIndices(), [999], "the final line remains reachable");
    await tick(42);
    assert.deepEqual(await activeIndices(), [42], "following can return to the beginning after a late seek");
    await assertRange(0);
    assert.equal(await f.page.locator(previous).getAttribute("aria-disabled"), "true");
    console.log("Music long lyrics follow and real row seek passed (1,000 lines)");
  } finally { await f.context.close(); }
}

async function lyricFollowControls(surface) {
  const f = await surface.open(12);
  try {
    f.lyrics = { lines: [
      { timeMs: 2000, text: "First" }, { timeMs: 3400, text: "Tie first" }, { timeMs: "3400", text: "Tie last" },
      { timeMs: 5000, text: " " }, { timeMs: 5500, text: "Next" }, { timeMs: 4000, text: "Out of order" },
      { timeMs: 6000, text: "End" }
    ] };
    await select(f);
    await fullscreen(f, true);
    const tick = async ms => {
      await f.page.evaluate(ms => {
        const { audio } = __musicAudit.read();
        audio.currentTime = ms / 1000;
        audio.dispatchEvent(new Event("timeupdate"));
      }, ms);
      await frames(f.page);
    };
    const peek = f.page.locator(".music-mobile-cover-lyric");
    assert.equal(await peek.locator("strong").textContent(), "First", "initial time before the first timestamp selects the first line");
    await tick(3219);
    assert.equal(await peek.locator("strong").textContent(), "First");
    await tick(3220);
    assert.equal(await peek.locator("strong").textContent(), "Tie last", "the 180 ms lead includes the last row at an equal timestamp");
    assert.equal(await peek.locator("small").textContent(), "Next", "cover preview skips blank lines without changing lyric row indices");

    await press(f, 'button[aria-label="切换到歌词"]');
    const activeRows = () => f.page.locator(".music-mobile-full-lyric-lines [data-index].active").evaluateAll(rows => rows.map(row => Number(row.dataset.index)));
    assert.deepEqual(await activeRows(), [2], "switching to the full lyrics panel paints the current row");
    await f.page.evaluate(() => {
      document.querySelector(".music-mobile-full-lyric-lines").dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 50 }));
    });
    await tick(5200);
    assert.deepEqual(await activeRows(), [3], "an out-of-order row stays behind the next future timestamp");
    await f.page.evaluate(() => {
      __musicAudit.read().audio.dispatchEvent(new Event("timeupdate"));
      document.querySelector(".music-mobile-lyric-follow").click();
    });
    await frames(f.page);
    await tick(5320);
    assert.deepEqual(await activeRows(), [5], "once the blocking timestamp is reached the out-of-order row becomes eligible");
    await f.page.locator('.music-mobile-full-lyric-lines [data-index="1"]').evaluate(row => row.click());
    await frames(f.page);
    assert.equal(await f.page.evaluate(() => __musicAudit.read().audio.currentTime), 3.4);
    assert.deepEqual(await activeRows(), [2], "seeking backward leaves one active row at the duplicate timestamp");
    await press(f, ".music-mobile-full-queue");
    assert.deepEqual(await activeRows(), [2], "a replacement full-player mount paints the current row again");
  } finally { await f.context.close(); }
}

async function retirement(surface) {
  const f = await surface.open(120);
  try {
    f.lyrics = { raw: "合成歌词", lines: [{ timeMs: 0, text: "合成歌词" }, { timeMs: 1000, text: "下一句" }] };
    await select(f); await fullscreen(f, true); await press(f, 'button[aria-label="切换到歌词"]');
    await f.page.evaluate(() => { window.__oldFull = document.querySelector("#viewContent .music-mobile-full-player"); });
    await fullscreen(f, false); await fullscreen(f, true);
    const before = await snapshot(f.page), requests = f.requests.length;
    await f.page.evaluate(() => {
      const current = document.querySelector("#viewContent .music-mobile-full-player"), retired = window.__oldFull;
      retired.hidden = true; current.parentElement.append(retired);
      const lines = retired.querySelector(".music-mobile-full-lyric-lines");
      lines.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 }));
      lines.dispatchEvent(new Event("touchstart", { bubbles: true, cancelable: true }));
      const input = retired.querySelector(".music-mobile-progress.full input"); input.value = "900"; input.dispatchEvent(new Event("input", { bubbles: true }));
      retired.querySelector('.music-mobile-full-controls button[aria-label="下一首"]').click();
      retired.querySelector(".music-mobile-full-dismiss").click();
      retired.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      retired.remove();
    });
    await frames(f.page); assert.deepEqual(await snapshot(f.page), before, "retired full reinserted under current shell cannot seek, navigate, close or pause lyric follow");
    assert.equal(f.requests.length, requests, "retired full sends no request");
    await f.page.evaluate(() => { window.__retiredShell = document.querySelector("#viewContent .music-mobile-shell"); __musicAudit.host.navigation.showView("history", {}); });
    await f.page.waitForFunction(() => __musicAudit.host.navigation.currentView() === "history" && !document.querySelector("#viewContent .music-mobile-shell"));
    assert.equal(await f.page.evaluate(() => __musicAudit.read().progressBindings.length), 0, "deactivate releases DOM bindings");
    await f.page.evaluate(() => __musicAudit.host.navigation.showView("music", { mode: "library", dashboard: "0" })); await ready(f.page, 80);
    const reopened = await snapshot(f.page), afterRoute = f.requests.length;
    await f.page.evaluate(() => {
      const old = window.__retiredShell; old.hidden = true; document.querySelector("#viewContent").append(old);
      old.querySelector(".music-mobile-mini-open").click(); old.querySelector(".music-mobile-track").click();
      old.querySelector(".music-mobile-full-controls button")?.click(); old.remove();
    });
    await frames(f.page); assert.deepEqual(await snapshot(f.page), reopened, "route retirement prevents reinserted old background controls from reopening or selecting");
    assert.equal(f.requests.length, afterRoute);
    console.log("Music fullscreen retired full/shell events and deactivate passed");
  } finally { await f.context.close(); }
}
async function owner(surface) {
  const f = await surface.open(120);
  try {
    await fullscreen(f, true);
    await f.page.evaluate(source => { window.__oldShell = document.querySelector("#viewContent .music-mobile-shell"); __musicAudit.updateServer(source); __musicAudit.host.ui.renderCurrentView(); }, surface.otherBase);
    await ready(f.page, 80);
    await f.page.waitForFunction(() => document.querySelector("#viewContent .music-mobile-list .music-mobile-track")?.textContent.includes("另一来源"));
    const current = await snapshot(f.page), sent = f.requests.length;
    await f.page.evaluate(() => { const old = window.__oldShell; old.hidden = true; document.querySelector("#viewContent").append(old); old.querySelector(".music-mobile-mini-open").click(); old.querySelector(".music-mobile-full-dismiss").click(); old.remove(); });
    await frames(f.page); assert.deepEqual(await snapshot(f.page), current, "source replacement retires connected old full/background controls"); assert.equal(f.requests.length, sent);
    await f.page.evaluate(() => { __musicAudit.updateServer(location.origin); __musicAudit.host.ui.renderCurrentView(); }); await ready(f.page, 80);
    await f.page.waitForFunction(() => !document.querySelector("#viewContent .music-mobile-list .music-mobile-track")?.textContent.includes("另一来源"));
    const realm = await f.page.evaluate(() => __musicAudit.realm);
    const auth = () => { globalThis.Capacitor = { Plugins: { FanHaoAuth: {
      getSession: async () => ({ token: localStorage.getItem("synthetic.fixture.session") || "" }),
      loginAccount: async () => { localStorage.setItem("synthetic.fixture.session", "usr.synthetic_A"); return { token: "usr.synthetic_A" }; }
    } } }; };
    await f.context.addInitScript(auth); await f.page.evaluate(auth); f.accountId = "syntheticA";
    const navigation = f.page.waitForNavigation({ waitUntil: "networkidle" });
    const login = f.page.evaluate(async () => { const { authenticateAccount } = await import("/js/server-auth.js"); const { fetchJson } = await import("/js/api.js"); await authenticateAccount(location.origin, "login", { username: "Synthetic" }); await fetchJson(location.origin, "/api/accounts/status"); })
      .catch(error => assert.match(error.message, /Execution context was destroyed|navigation/));
    await Promise.all([navigation, login]); await ready(f.page, 80);
    assert.notEqual(await f.page.evaluate(() => __musicAudit.realm), realm, "actual account switch destroys prior DOM/JS owner");
    await fullscreen(f, true); await fullscreen(f, false);
    console.log("Music fullscreen source and native-account document ownership passed");
  } finally { await f.context.close(); }
}
try {
  browser = await chromium.launch({ headless: true, executablePath });
  const nextSurface = await surface();
  if (!pattern || pattern === "updates") await updates(nextSurface);
  if (!pattern || pattern === "long-lyrics") await longLyricsFollow(nextSurface);
  if (!pattern || pattern === "lyrics") {
    await lyricFollowControls(nextSurface);
  }
  if (!pattern || pattern === "retirement") await retirement(nextSurface);
  if (!pattern || pattern === "owner") await owner(nextSurface);
  assert.deepEqual(failures, []);
  console.log("Android music fullscreen passed (synthetic APIs and controlled Audio only)");
} finally { await browser?.close(); for (const owner of surfaces) await owner.close(); }
