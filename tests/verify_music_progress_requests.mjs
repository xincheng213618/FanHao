import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { createMusicStore } from "../src/modules/music/server/store.js";
import { ensureSchema } from "../src/modules/music/server/schema.js";
import { writeScanRecords } from "../src/modules/music/server/scan.js";
import { routeMusicApi } from "../src/modules/music/server/routes.js";

// Actual music page/host, HTTP routes and store in a private Chromium context
// and SQLite. Audio events/time are controlled; no audio is fetched or decoded.
// --legacy loads the verified old revision's client modules against the current store.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");
const legacyRevision = "1f6ddf213f0fbab4d417fdf61636b957d1909338";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function runMusicProgressFixture({ legacy = false, sourceOverrides = {}, casePattern = "" } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
  assert(executablePath, "private music progress fixture requires Chromium");
  const overrides = new Map(sourceOverrides instanceof Map ? sourceOverrides : Object.entries(sourceOverrides));
  if (legacy) for (const name of ["music-page.js", "actions.js", "api.js", "music-progress-writer.js"]) {
    const result = spawnSync("git", ["show", `${legacyRevision}:public/modules/music/${name}`], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr); overrides.set(`/modules/music/${name}`, result.stdout);
  }
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-music-progress-browser-"));
  const cases = [], gates = new Set(), faults = [], unexpected = [];
  let current = null, browser = null, checks = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    const test = cases.find(value => value.number === Number(req.headers["x-fixture-case"])) || current;
    try {
      const progress = /^\/api\/music\/tracks\/([^/]+)\/progress$/.exec(url.pathname);
      const claim = /^\/api\/music\/tracks\/([^/]+)\/progress-session$/.exec(url.pathname);
      assert(req.method === "GET" || (req.method === "POST" && (progress || claim)), `unmodelled mutation: ${req.method} ${url.pathname}`);
      if (url.pathname.startsWith("/api/music/")) {
        assert(test, "music API must belong to a private case");
        let input = "";
        if (req.method === "POST") for await (const chunk of req) input += chunk;
        const body = input ? JSON.parse(input) : {};
        const trackMatch = /^\/api\/music\/tracks\/([^/]+)(?:\/(?:progress|progress-clock|progress-session))?$/.exec(url.pathname);
        const entry = { method: req.method, path: url.pathname, trackId: trackMatch ? decodeURIComponent(trackMatch[1]) : "", body, committed: false, status: 0, result: null, closed: false };
        test.requests.push(entry); if (progress) test.received.push(entry);
        const gate = [...gates].find(value => value.test === test && !value.used && value.match(entry));
        res.once("close", () => { entry.closed = true; });
        if (gate) { gate.used = true; gate.entry = entry; await gate.promise; }
        const handled = await routeMusicApi(req, res, url, {
          musicStore: timedStore(test), readJsonBody: async () => body,
          requireLocalAdmin: () => assert.fail("fixture does not authorize admin mutations"),
          notFound: target => sendJson(target, { error: "missing synthetic music" }, 404),
          sendJson(target, status, data) {
            entry.status = status; entry.result = data;
            if (progress && status === 200) { entry.committed = true; test.committed.push(entry); }
            sendJson(target, data, status);
          }
        });
        assert(handled, `actual music route must handle ${url.pathname}`); return;
      }
      if (url.pathname === "/probe") { sendText(res, harness(test.store.listTracks(new URL("http://fixture/api/music/tracks?limit=120"))), "text/html; charset=utf-8"); return; }
      if (url.pathname === "/left") { sendText(res, "<!doctype html><title>Left synthetic music</title>", "text/html"); return; }
      if (url.pathname === "/api/modules") { sendJson(res, { product: { id: "suite" }, modules: [] }); return; }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/music")) throw new Error(`unmodelled private endpoint: ${url.pathname}`);
      if (url.pathname === "/assets/music/turntable-dark-v1.png") { sendText(res, '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#729b7c"/></svg>', "image/svg+xml"); return; }
      if (overrides.has(url.pathname)) { sendText(res, overrides.get(url.pathname), "text/javascript"); return; }
      const target = /^\/music(?:\/|$)/.test(url.pathname) ? path.join(publicRoot, "index.html") : path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
      assert(target.startsWith(publicRoot + path.sep), "static fixture paths must stay inside public");
      sendText(res, await fs.promises.readFile(target), target.endsWith(".html") ? "text/html; charset=utf-8" : target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "application/octet-stream");
    } catch (error) { unexpected.push(`${url.pathname}: ${error.message}`); sendJson(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  async function run(name, task) {
    if (casePattern && !name.includes(casePattern)) return;
    const number = cases.length + 1, dbPath = path.join(temporary, `case-${number}.sqlite`);
    const database = new DatabaseSync(dbPath);
    try { ensureSchema(database); writeScanRecords(database, syntheticCatalog(temporary, number), [], "2026-10-04T00:00:00.000Z"); } finally { database.close(); }
    const store = createMusicStore({ dbPath, roots: [] }), context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const test = { number, dbPath, store, context, received: [], committed: [], requests: [] }; cases.push(test); current = test;
    try { await task(test); checks++; console.log(`PASS ${name}`); }
    catch (error) {
      console.error(JSON.stringify({ case: name, saved: Object.fromEntries(["A", "B"].map(id => { const value = saved(test, id); return [id, { positionMs: value.positionMs, playCount: value.playCount }]; })), packets: test.received.slice(-8).map(entry => ({ trackId: entry.trackId, body: entry.body, status: entry.status, progressApplied: entry.result?.progressApplied, playedApplied: entry.result?.playedApplied, code: entry.result?.code })), clocks: test.requests.filter(entry => /\/(?:progress-clock|progress-session)$/.test(entry.path)).slice(-6).map(entry => ({ trackId: entry.trackId, status: entry.status, serverClockMs: entry.result?.serverClockMs, sessionStartedAt: entry.result?.progressSessionStartedAt, closed: entry.closed })), faults, unexpected }, null, 2));
      throw error;
    }
    finally { for (const gate of gates) if (gate.test === test) gate.release(); await context.close(); }
  }
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    await run("actual host late normal cannot roll back pagehide latest position", async test => {
      const page = await newPage(test, { real: true }); let older;
      try {
        await play(page, 10); await until(() => saved(test, "A").playCount === 1, "normal played report must commit");
        older = hold(test, entry => entry.method === "POST" && entry.path.endsWith("/progress") && entry.trackId === "A" && !entry.body.played);
        await position(page, 10, true); await requested(older);
        await position(page, 90); await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide")));
        await until(() => saved(test, "A").positionMs === 90000, "latest pagehide packet must commit while older normal is held");
        const latest = test.committed.find(entry => entry.body.positionMs === 90000); assert(latest); fence(latest.body);
        older.release(); await completed(older);
        assert.equal(saved(test, "A").positionMs, 90000, "older normal packet must not roll back the actual SQLite position");
        assert.equal(saved(test, "A").playCount, 1); assert.equal(older.entry.result.progressApplied, false);
        assert.equal(latest.body.progressSessionId, older.entry.body.progressSessionId);
        assert(latest.body.progressSequence > older.entry.body.progressSequence);
        assert((await packets(page)).some(value => value.keepalive && value.body.positionMs === 90000));
      } finally { older?.release(); await page.close(); }
    });

    await run("real document leave saves pending played token before its timer turn", async test => {
      const page = await newPage(test, { real: true });
      try {
        await play(page, 21, { holdTimers: true });
        await page.waitForFunction(() => __blockedWriteTimers.size > 0);
        assert.equal(test.received.length, 0, "controlled writer timer has not sent a normal played/progress request");
        await page.goto(`${base}/left`);
        await until(() => saved(test, "A").positionMs === 21000 && saved(test, "A").playCount === 1, "real document leave must persist the pending position and played token through private loopback");
        assert(test.received.some(entry => entry.body.played));
        assert((await packets(page)).some(value => value.keepalive && value.body.played));
      } finally { await page.close(); }
    });

    await run("opening then leaving before initial metadata preserves stored music progress", async test => {
      test.store.saveProgress("A", { positionMs: 56000, durationMs: 180000 });
      const page = await newPage(test, { real: true, deferMetadata: true });
      try {
        assert.deepEqual(await page.evaluate(() => [__audios[0].readyState, __audios[0].currentTime]), [0, 0]);
        await page.goto(`${base}/left`);
        await stable(test);
        assert.equal(saved(test, "A").positionMs, 56000, "leaving before metadata must not turn stored progress into zero");
        assert.equal(test.received.length, 0, "an untouched open must not claim a newer progress position");
      } finally { await page.close(); }
    });

    await run("a paused preview cannot take progress from the playing document after metadata", async test => {
      test.serverNow = Date.now();
      const active = await newPage(test);
      let preview;
      try {
        await open(active, "A"); await play(active, 15);
        await until(() => saved(test, "A").positionMs === 15000 && saved(test, "A").playCount === 1, "the playing document must save its first position");
        await stable(test);
        test.serverNow += 5000;
        preview = await newPage(test, { real: true, deferMetadata: true });
        await active.evaluate(() => { __holdWriteTimers = true; });
        await position(active, 90); await releaseTimers(active);
        await until(() => saved(test, "A").positionMs === 90000, "playback must advance while preview metadata is pending");
        const before = test.received.length;
        await preview.evaluate(() => {
          __holdWriteTimers = true;
          __audios[0].metadata();
          __audios[0].dispatchEvent(new Event("timeupdate"));
        });
        const restored = await audioState(preview);
        assert.deepEqual([restored.paused, restored.currentTime], [true, 15], "the preview restores its snapshot for display only");
        await releaseTimers(preview);
        await preview.goto(`${base}/left`);
        await stable(test);
        assert.equal(saved(test, "A").positionMs, 90000, "passive restore and leave cannot rewind the playing document");
        assert.equal(test.received.length, before, "a preview must not publish an untouched position");
        await position(active, 120, true);
        await until(() => saved(test, "A").positionMs === 120000, "the original document must retain its right to save on pause");
        assert.equal(saved(test, "A").playCount, 1);
      } finally { await active.close(); await preview?.close(); }
    });

    await run("a paused preview can explicitly seek to its displayed position", async test => {
      test.store.saveProgress("A", { positionMs: 10000, durationMs: 180000 });
      const page = await newPage(test, { real: true });
      try {
        assert.equal((await audioState(page)).currentTime, 10);
        const owner = test.store.claimProgressSession("A");
        test.store.saveProgressOutcome("A", { ...owner, progressSequence: 1, positionMs: 61000, durationMs: 180000 });
        assert.equal(saved(test, "A").positionMs, 61000);
        await page.locator('.music-lyric-lines button[data-time-ms="10000"]').click();
        await until(() => saved(test, "A").positionMs === 10000, "explicit lyric selection must reclaim the position even without a time change");
        assert.equal(saved(test, "A").playCount, 0);
      } finally { await page.close(); }
    });

    await run("explicit zero before initial metadata persists on real document exit", async test => {
      test.store.saveProgress("A", { positionMs: 56000, durationMs: 180000 });
      const page = await newPage(test, { real: true, deferMetadata: true });
      try {
        await page.locator('.music-lyric-lines button[data-time-ms="0"]').click();
        assert.equal(await page.evaluate(() => __audios[0].readyState), 0);
        await page.goto(`${base}/left`);
        await until(() => saved(test, "A").positionMs === 0, "a deliberate seek to zero must still replace the stored checkpoint");
        assert(test.committed.some(entry => entry.trackId === "A" && entry.body.positionMs === 0));
      } finally { await page.close(); }
    });

    for (const seconds of [92, 0]) await run(`rapid switch back to a song retains a pending position of ${seconds}s`, async test => {
      test.store.saveProgress("A", { positionMs: 56000, durationMs: 180000 });
      const pending = hold(test, entry => entry.method === "POST" && entry.trackId === "A" && entry.body.positionMs === seconds * 1000);
      const page = await newPage(test);
      try {
        await open(page, "A");
        await position(page, seconds);
        await open(page, "B");
        await requested(pending);
        assert.equal(saved(test, "A").positionMs, 56000, "the departure write is still pending");
        await open(page, "A");
        assert.equal((await audioState(page)).currentTime, seconds, "returning to A must restore its latest sampled position");
        pending.release();
        await completed(pending);
        await stable(test);
        assert.equal(saved(test, "A").positionMs, seconds * 1000);
      } finally { pending.release(); await page.close(); }
    });

    for (const outcome of ["accepted", "superseded", "expired"]) await run(`rapid switch back while the ${outcome} receipt arrives during the detail read`, async test => {
      test.store.saveProgress("A", { positionMs: 56000, durationMs: 180000 });
      const pending = hold(test, entry => entry.method === "POST" && entry.trackId === "A" && entry.body.positionMs === 92000);
      const read = Promise.withResolvers(), releaseDetail = Promise.withResolvers();
      const page = await newPage(test);
      let reopen;
      try {
        await page.evaluate(() => {
          const fetcher = window.fetch;
          window.fetch = async (url, options) => {
            const response = await fetcher(url, options);
            const path = new URL(String(url), location.href).pathname;
            if (path !== "/api/music/tracks/A/progress" || JSON.parse(options.body).positionMs !== 92000) return response;
            const parse = response.json.bind(response);
            response.json = async () => { const body = await parse(); window.__heldProgressReceipt = body; return body; };
            return response;
          };
        });
        await open(page, "A");
        await position(page, 92);
        await open(page, "B");
        await requested(pending);
        if (outcome === "superseded") {
          const newOwner = test.store.claimProgressSession("A");
          const received = test.store.saveProgressOutcome("A", { ...newOwner, progressSequence: 1, positionMs: 61000, durationMs: 180000 });
          assert.equal(received.progressApplied, true);
        } else if (outcome === "expired") {
          advanceClock(test, pending.entry.body.progressSessionStartedAt + 24 * 60 * 60 * 1000 + 1);
        }
        const serverSeconds = outcome === "superseded" ? 61 : 56;
        await page.route(url => url.pathname === "/api/music/tracks/A", async route => {
          try {
            const response = await route.fetch();
            const json = await response.json();
            read.resolve(json.track.positionMs);
            await releaseDetail.promise;
            await route.fulfill({ response, json });
          } catch (error) { read.reject(error); }
        });
        reopen = open(page, "A");
        assert.equal(await read.promise, serverSeconds * 1000);
        pending.release();
        await page.waitForFunction(() => Boolean(window.__heldProgressReceipt));
        if (outcome === "expired") assert.equal(pending.entry.result.code, "MUSIC_PROGRESS_SESSION_EXPIRED");
        else assert.equal(pending.entry.result.progressApplied, outcome === "accepted");
        releaseDetail.resolve();
        await reopen;
        assert.equal((await audioState(page)).currentTime, outcome === "accepted" ? 92 : serverSeconds);
      } finally { pending.release(); releaseDetail.resolve(); await page.close(); await reopen?.catch(() => {}); }
    });

    for (const first of ["play", "metadata"]) await run(`switching unready songs preserves both positions and counts playback once with ${first} first`, async test => {
      test.store.saveProgress("A", { positionMs: 56000, durationMs: 180000 });
      test.store.saveProgress("B", { positionMs: 21000, durationMs: 180000 });
      const clock = hold(test, entry => entry.trackId === "B" && entry.path.endsWith("/progress-session"));
      const page = await newPage(test, { deferMetadata: true });
      try {
        await open(page, "A");
        await open(page, "B");
        await stable(test);
        assert.deepEqual(test.received, [], "replacing an unready source must not write a discarded position");
        assert.deepEqual([saved(test, "A").positionMs, saved(test, "B").positionMs], [56000, 21000]);
        if (first === "metadata") {
          await page.evaluate(() => { const audio = __audios[0]; audio.paused = false; audio.metadata(); });
          await until(() => saved(test, "B").playCount === 1, "a ready and unpaused source can report before its queued play event");
          assert.equal(clock.used, false, "metadata callback must not claim a second playback clock");
          await play(page, 21);
          await requested(clock);
        } else {
          await play(page, 0);
          await requested(clock);
          await stable(test);
          assert.deepEqual(test.received, [], "play must not overwrite the stored position while initial metadata is held");
          await page.evaluate(() => __audios[0].metadata());
        }
        await until(() => saved(test, "B").playCount === 1, "playback must report when the position is ready even while the clock request is held");
        assert.deepEqual(await page.evaluate(() => [fixture.state.music.current.id, __audios[0].currentTime]), ["B", 21]);
        clock.release();
        await until(() => clock.entry.status === 200 && test.committed.some(entry =>
          entry.body.progressSessionId === clock.entry.result.progressSessionId && entry.result.progressApplied), "the granted clock must continue saving the established position");
        await stable(test);
        assert.equal(saved(test, "B").playCount, 1, "callback order and a clock handoff must not count playback twice");
        assert.equal(saved(test, "B").positionMs, 21000);
        assert.equal(saved(test, "A").positionMs, 56000);
        if (first === "play") {
          await page.evaluate(() => {
            const audio = __audios[0]; audio.currentTime = 42; audio.error = { code: 2 }; audio.dispatchEvent(new Event("error"));
          });
          await page.locator(".music-stage-player").getByRole("button", { name: "播放", exact: true }).click();
          assert.deepEqual(await page.evaluate(() => [__audios[0].readyState, __audios[0].currentTime]), [0, 42], "same-source retry must carry its known position before metadata");
          await page.evaluate(() => __audios[0].metadata());
          await until(() => saved(test, "B").positionMs === 42000, "same-source retry must keep the latest position");
          await stable(test);
          assert.equal(saved(test, "B").playCount, 1, "metadata after retry must not duplicate an acknowledged played receipt");
        }
      } finally { clock.release(); await page.close(); }
    });

    await run("normal played and document leave duplicate receipt count once", async test => {
      const older = hold(test, entry => entry.method === "POST" && entry.trackId === "A" && entry.body.played), page = await newPage(test, { real: true });
      try {
        await play(page, 10); await requested(older); await position(page, 42); await page.goto(`${base}/left`);
        await until(() => saved(test, "A").positionMs === 42000 && saved(test, "A").playCount === 1, "leave must commit the final pending played receipt once");
        const duplicate = test.committed.find(entry => entry.body.played); assert(duplicate);
        assert.match(duplicate.body.playedReportId, uuid); assert.equal(duplicate.body.playedReportId, older.entry.body.playedReportId);
        older.release(); await completed(older);
        assert.equal(saved(test, "A").playCount, 1, "normal and leave packets must share one actual SQLite played receipt");
        assert.equal(saved(test, "A").positionMs, 42000);
      } finally { older.release(); await page.close(); }
    });

    await run("new document owns position while old played remains independent and explicit resume reclaims", async test => {
      const older = hold(test, entry => entry.method === "POST" && entry.trackId === "A" && entry.body.played), oldPage = await newPage(test);
      let newPageValue;
      try {
        await open(oldPage, "A"); await play(oldPage, 10); await requested(older);
        newPageValue = await newPage(test); await open(newPageValue, "A"); await play(newPageValue, 90);
        await until(() => saved(test, "A").positionMs === 90000 && saved(test, "A").playCount === 1, "new document must commit its distinct owner and played intent");
        const fresh = test.committed.find(entry => entry.body.played); fence(fresh.body);
        assert.notEqual(fresh.body.progressSessionId, older.entry.body.progressSessionId);
        assert(fresh.body.progressSessionStartedAt > older.entry.body.progressSessionStartedAt);
        older.release(); await completed(older);
        assert.equal(saved(test, "A").positionMs, 90000); assert.equal(saved(test, "A").playCount, 2, "a stale position owner must still contribute its distinct played receipt once");
        assert.equal(older.entry.result.progressApplied, false);
        await oldPage.evaluate(() => __audios[0].pause()); await play(oldPage, 30); await position(oldPage, 30, true);
        await until(() => saved(test, "A").positionMs === 30000, "an explicit old-tab resume must claim a fresh server-clock owner");
        const reclaimed = test.committed.findLast(entry => entry.body.positionMs === 30000);
        assert(reclaimed.body.progressSessionStartedAt > fresh.body.progressSessionStartedAt);
        assert.notEqual(reclaimed.body.progressSessionId, older.entry.body.progressSessionId);
        assert.equal(saved(test, "A").playCount, 2, "resuming the same loaded track must not invent another played intent");
      } finally { older.release(); await oldPage.close(); await newPageValue?.close(); }
    });

    await run("actual host route navigation preserves playing source and progress writes", async test => {
      const page = await newPage(test, { real: true });
      try {
        await play(page, 12); await until(() => saved(test, "A").playCount === 1, "playing report must persist");
        const before = await audioState(page);
        for (const target of ["/music/library", "/music/library?q=Track", "/music/artist/artist-A"]) {
          await page.evaluate(target => { history.pushState(null, "", target); dispatchEvent(new PopStateEvent("popstate")); }, target);
          await page.locator(".music-library-page").waitFor({ state: "visible" }); assert.deepEqual(await audioState(page), before);
        }
        await position(page, 55, true); await until(() => saved(test, "A").positionMs === 55000, "navigation must keep the playing track's progress writer alive");
        assert.equal(saved(test, "A").playCount, 1); assert.equal(new URL(page.url()).pathname, "/music/artist/artist-A");
      } finally { await page.close(); }
    });

    await run("late ignored-abort owner clock cannot attach old owner to new source", async test => {
      const oldClock = hold(test, entry => entry.method === "POST" && entry.path === "/api/music/tracks/A/progress-session"), page = await newPage(test, { ignoreAbort: true });
      try {
        await open(page, "A"); await play(page, 12); await requested(oldClock);
        await open(page, "B"); await play(page, 66); await until(() => saved(test, "B").playCount === 1, "new source must independently claim and save its playback owner");
        await stable(test);
        const newOwner = test.committed.findLast(entry => entry.trackId === "B"); fence(newOwner.body);
        const beforeLateClock = test.received.length;
        oldClock.release(); await until(() => oldClock.entry.status === 200, "obsolete source clock must eventually settle");
        await position(page, 70, true); await until(() => saved(test, "B").positionMs === 70000, "new source must remain writable after stale clock settles");
        assert.equal((await audioState(page)).current, "B");
        assert(test.committed.filter(entry => entry.trackId === "B" && test.received.indexOf(entry) >= beforeLateClock).every(entry => entry.body.progressSessionId === newOwner.body.progressSessionId));
        assert.equal(saved(test, "B").playCount, 1, "the old source clock must not invent another played intent for B");
      } finally { oldClock.release(); await page.close(); }
    });

    await run("hidden playback keeps saving on its original session through a delayed keepalive and a song switch", async test => {
      const page = await newPage(test);
      let leave;
      try {
        await open(page, "A"); await play(page, 15);
        await until(() => saved(test, "A").playCount === 1, "playing must be confirmed before hiding");
        await stable(test);
        const owner = test.committed.at(-1).body.progressSessionId;
        leave = hold(test, entry => entry.path.endsWith("/progress"));
        await hidden(page, true); await requested(leave);
        const before = test.received.length;
        await page.evaluate(() => { __holdWriteTimers = true; });
        await position(page, 15); await position(page, 15);
        assert.equal(await page.evaluate(() => __blockedWriteTimers.size), 0, "stationary media events cannot restart the hidden writer");
        await position(page, 95); await releaseTimers(page);
        await until(() => saved(test, "A").positionMs === 95000, "continuing playback must save while visibility remains hidden");
        assert.equal(test.received.length, before + 1);
        assert.equal(test.received.at(-1).body.progressSessionId, owner);
        assert.equal((await packets(page)).at(-1).keepalive, false);
        leave.release(); await completed(leave);
        assert.equal(leave.entry.result.progressApplied, false, "a late keepalive must not rewind background playback");
        await position(page, 102, true);
        await until(() => saved(test, "A").positionMs === 102000, "hidden pause must save immediately");
        await open(page, "B"); await play(page, 35); await position(page, 39, true);
        await open(page, "A");
        await until(() => saved(test, "B").positionMs === 39000 && saved(test, "B").playCount === 1, "the background song must retain its own progress and play count");
        assert.equal((await audioState(page)).currentTime, 102);
        await hidden(page, false); await stable(test);
        assert.equal(saved(test, "A").playCount, 1);
        assert.equal(saved(test, "B").playCount, 1);
        assert.equal(test.requests.filter(entry => entry.path.endsWith("/progress-session")).length, 1, "background playback must not reserve another owner");
      } finally { leave?.release(); await page.close(); }
    });

    await run("hidden playback cannot reclaim a retired session or resume a departed document before pageshow", async test => {
      const page = await newPage(test);
      let newer;
      try {
        await open(page, "A"); await play(page, 12);
        await until(() => saved(test, "A").playCount === 1, "the first player must own the song");
        await stable(test);
        const oldOwner = test.committed.at(-1).body.progressSessionId;
        await hidden(page, true);
        newer = await newPage(test); await open(newer, "A"); await play(newer, 90);
        await until(() => saved(test, "A").positionMs === 90000 && saved(test, "A").playCount === 2, "a second player must take ownership");
        await stable(test);
        await play(page, 25); await position(page, 33, true);
        await until(() => test.committed.some(entry => entry.body.positionMs === 33000), "the old player must submit its own captured position");
        const stale = test.committed.find(entry => entry.body.positionMs === 33000);
        assert.equal(stale.body.progressSessionId, oldOwner); assert.equal(stale.result.progressApplied, false);
        assert.equal(saved(test, "A").positionMs, 90000);
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
        await stable(test);
        const before = test.requests.length;
        await hidden(page, false); await play(page, 45); await position(page, 46, true);
        await stable(test);
        assert.equal(test.requests.length, before, "visibility and late media events cannot undo pagehide");
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
        await play(page, 55); await position(page, 55, true);
        await until(() => saved(test, "A").positionMs === 55000, "explicit playback after pageshow can reclaim the song");
        assert.equal(saved(test, "A").playCount, 2);
      } finally { await page.close(); await newer?.close(); }
    });

    await run("hidden playback cannot acquire a newer cursor by reopening songs", async test => {
      test.serverNow = Date.now();
      const page = await newPage(test);
      try {
        await open(page, "A"); await play(page, 15);
        await until(() => saved(test, "A").playCount === 1, "establish the original player");
        await stable(test);
        const first = test.committed.at(-1).body;
        await hidden(page, true); await stable(test);
        for (const trackId of ["A", "B"]) {
          const owner = test.store.claimProgressSession(trackId);
          const updated = test.store.saveProgressOutcome(trackId, { ...owner, progressSequence: 1, positionMs: 90000, durationMs: 180000 });
          assert.equal(updated.progressApplied, true);
        }
        test.serverNow += 5000;
        for (const trackId of ["B", "A"]) {
          await open(page, trackId); await play(page, 42); await position(page, 42, true);
          await until(() => test.committed.some(entry => entry.trackId === trackId && entry.body.positionMs === 42000), "the background player must submit a fenced sample");
          const stale = test.committed.find(entry => entry.trackId === trackId && entry.body.positionMs === 42000);
          fence(stale.body);
          assert.equal(stale.result.progressApplied, false, "a later track GET is not permission to take ownership");
          assert(stale.body.progressSessionStartedAt <= first.progressSessionStartedAt);
          if (trackId === "A") {
            assert.equal(stale.body.progressSessionId, first.progressSessionId);
            assert(stale.body.progressSequence > first.progressSequence);
          }
          assert.equal(saved(test, trackId).positionMs, 90000);
        }
        await hidden(page, false); await position(page, 48, true); await stable(test);
        assert.equal(saved(test, "A").positionMs, 90000, "visibility alone must not reclaim the song");
        assert.deepEqual([saved(test, "A").playCount, saved(test, "B").playCount], [2, 1]);
      } finally { await page.close(); }
    });

    await run("hidden playback starting a delayed song cannot reclaim it when visibility returns mid-read", async test => {
      const page = await newPage(test), detail = hold(test, entry => entry.path === "/api/music/tracks/B");
      try {
        await open(page, "A"); await play(page, 15);
        await until(() => saved(test, "A").playCount === 1, "the outgoing song must be playing");
        await stable(test); await hidden(page, true);
        const opening = page.evaluate(() => fixture.page.openTrack("B", { autoplay: true, skipRoute: true }));
        await requested(detail);
        const owner = test.store.claimProgressSession("B");
        test.store.saveProgressOutcome("B", { ...owner, progressSequence: 1, positionMs: 90000, durationMs: 180000 });
        await hidden(page, false); detail.release(); await opening;
        await position(page, 42, true);
        await until(() => saved(test, "B").playCount === 1, "the delayed autoplay still contributes its own played receipt");
        await stable(test);
        assert.equal(saved(test, "B").positionMs, 90000, "the background autoplay must not acquire a new owner on return");
        assert(!test.requests.some(entry => entry.path === "/api/music/tracks/B/progress-session"));
        await play(page, 48); await position(page, 48, true);
        await until(() => saved(test, "B").positionMs === 48000, "a later explicit play must still be able to claim the song");
        assert.equal(saved(test, "B").playCount, 1);
      } finally { detail.release(); await page.close(); }
    });

    for (const identity of ["owner", "revision"]) await run(`hidden playback ignores late metadata after an account ${identity} change`, async test => {
      const page = await newPage(test, { deferMetadata: true });
      try {
        await open(page, "A"); await play(page, 0); await hidden(page, true);
        await page.evaluate(identity => {
          const account = window.__fanhaoWebAccountContext;
          account[identity] = "new-synthetic-account";
          if (identity === "revision") localStorage.setItem("fanhao.web.accountRevision.v1", account.revision);
          __audios[0].metadata();
        }, identity);
        await position(page, 42, true);
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide")));
        await stable(test);
        assert.equal(test.received.length, 0, "an unready song still belongs to the account that hid it");
      } finally { await page.close(); }
    });

    await run("hidden playback cannot renew an expired cursor from a late response on return", async test => {
      const page = await newPage(test);
      let expired;
      try {
        await open(page, "A"); await play(page, 15);
        await until(() => saved(test, "A").playCount === 1, "play must precede the background interval");
        await stable(test); await hidden(page, true); await stable(test);
        advanceClock(test, test.committed.at(-1).body.progressSessionStartedAt + 24 * 60 * 60 * 1000 + 1);
        const owner = test.store.claimProgressSession("A");
        test.store.saveProgressOutcome("A", { ...owner, progressSequence: 1, positionMs: 90000, durationMs: 180000 });
        expired = hold(test, entry => entry.body.positionMs === 70000);
        await position(page, 70, true); await requested(expired);
        await hidden(page, false); expired.release();
        await until(() => expired.entry.result?.code === "MUSIC_PROGRESS_SESSION_EXPIRED", "the old cursor must retain its original expiry");
        await position(page, 72, true); await stable(test);
        assert.equal(saved(test, "A").positionMs, 90000, "a late expiration must not reclaim a newer document's progress");
        await play(page, 73); await position(page, 73, true);
        await until(() => saved(test, "A").positionMs === 73000, "explicit playback must still renew the expired cursor");
        assert.equal(saved(test, "A").playCount, 1);
      } finally { expired?.release(); await page.close(); }
    });

    await run("pageshow resumes bounded writer work without replaying played receipt", async test => {
      const page = await newPage(test);
      try {
        await open(page, "A"); await play(page, 11); await until(() => saved(test, "A").playCount === 1, "initial played receipt must commit");
        await page.waitForFunction(() => Boolean(window.__lastClaimOwner));
        const initialOwner = await page.evaluate(() => __lastClaimOwner);
        await until(() => test.committed.some(entry => entry.body.progressSessionId === initialOwner), "initial claim cursor must commit before measuring pageshow work");
        await stable(test);
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
        const before = test.received.length;
        await page.evaluate(() => { dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
        await position(page, 61, true); await until(() => saved(test, "A").positionMs === 61000, "pageshow must release the writer for later visible saves");
        await stable(test); assert(test.received.length - before <= 3, "pageshow must not duplicate listeners or replay an unbounded write backlog");
        assert.equal(saved(test, "A").playCount, 1);
      } finally { await page.close(); }
    });

    await run("expired owner renews latest position without counting old played again", async test => {
      const page = await newPage(test); let clock;
      try {
        await open(page, "A"); await play(page, 15); await until(() => saved(test, "A").playCount === 1, "initial played receipt must persist");
        await stable(test);
        const initial = test.committed.findLast(entry => entry.trackId === "A").body;
        advanceClock(test, initial.progressSessionStartedAt + 24 * 60 * 60 * 1000 + 1);
        clock = hold(test, entry => entry.method === "POST" && entry.path === "/api/music/tracks/A/progress-session");
        await position(page, 35, true); await requested(clock); await position(page, 83, true); clock.release();
        await until(() => saved(test, "A").positionMs === 83000, "fresh expired-owner claim must retain the latest position sampled while POST waits");
        const renewed = test.committed.findLast(entry => entry.body.positionMs === 83000); fence(renewed.body);
        assert.notEqual(renewed.body.progressSessionId, initial.progressSessionId);
        assert(renewed.body.progressSessionStartedAt >= initial.progressSessionStartedAt + 24 * 60 * 60 * 1000 + 1);
        assert.equal(saved(test, "A").playCount, 1, "clock renewal must not re-mark the already acknowledged played intent");
      } finally { clock?.release(); await page.close(); }
    });

    await run("frozen server time reserves distinct document births and reuses active claims within slots", async test => {
      // Only synchronous actual store calls see the controlled server clock;
      // browser clocks, request scheduling and fixture deadlines remain real.
      test.serverNow = Date.now();
      const older = hold(test, entry => entry.method === "POST" && entry.trackId === "A" && entry.body.played);
      const oldPage = await newPage(test); let newerPage;
      try {
        await open(oldPage, "A"); await play(oldPage, 10, { holdTimers: true });
        await oldPage.waitForFunction(() => __blockedWriteTimers.size > 0);
        await until(() => test.requests.some(entry => entry.path.endsWith("/progress-session") && entry.status === 200), "first document must reserve its real server session");
        const oldClaim = test.requests.find(entry => entry.path.endsWith("/progress-session")).result;
        await untilBrowserOwner(oldPage, oldClaim.progressSessionId); await releaseTimers(oldPage); await requested(older);
        assert.equal(older.entry.body.progressSessionId, oldClaim.progressSessionId);
        newerPage = await newPage(test); await open(newerPage, "A"); await play(newerPage, 90, { holdTimers: true });
        await until(() => test.requests.filter(entry => entry.path.endsWith("/progress-session") && entry.status === 200).length === 2, "second document must reserve a fresh real server session");
        const newClaim = test.requests.filter(entry => entry.path.endsWith("/progress-session")).at(-1).result;
        assert.match(newClaim.progressSessionId, uuid); assert.notEqual(newClaim.progressSessionId, oldClaim.progressSessionId);
        assert(newClaim.progressSessionStartedAt > oldClaim.progressSessionStartedAt, "durable reserve must allocate distinct born values while Date.now is unchanged");
        await untilBrowserOwner(newerPage, newClaim.progressSessionId); await releaseTimers(newerPage);
        await until(() => saved(test, "A").positionMs === 90000 && saved(test, "A").playCount === 1, "the later reserved document must own the current position");
        older.release(); await completed(older); await stable(test);
        assert.equal(saved(test, "A").positionMs, 90000, "older reserved packet must not reclaim the later position under equal wall clock");
        assert.equal(saved(test, "A").playCount, 2); assert.equal(older.entry.result.progressApplied, false);
        const before = sessionCount(test);
        const reused = await newerPage.evaluate(async sessionId => {
          const values = [];
          for (let index = 0; index < 140; index++) {
            const response = await fetch('/api/music/tracks/A/progress-session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ previousSessionId: sessionId }) });
            values.push({ status: response.status, ...await response.json() });
          }
          return values;
        }, newClaim.progressSessionId);
        assert(reused.every(value => value.status === 200 && value.progressSessionId === newClaim.progressSessionId && value.progressSessionStartedAt === newClaim.progressSessionStartedAt), "active owner claims must return the existing server identity");
        assert.equal(sessionCount(test), before, "more than 128 active reclaims must not consume additional retained session slots");
        assert.equal(saved(test, "A").positionMs, 90000); assert.equal(saved(test, "A").playCount, 2);
      } finally { older.release(); await oldPage.close(); await newerPage?.close(); }
    });
    assert(checks > 0, `no music progress cases matched: ${casePattern}`); assert.deepEqual(faults, [], "actual client errors must not be hidden"); assert.deepEqual(unexpected, []);
    console.log(`Music progress fixture passed (${checks} cases; actual Chromium/page/HTTP/store/private SQLite, controlled Audio without decoding)`); return { checks };
  } finally {
    for (const gate of gates) gate.release(); if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    for (const test of cases) await test.store.stop();
    const resolved = fs.realpathSync(temporary); assert.equal(path.dirname(resolved).toLowerCase(), fs.realpathSync(os.tmpdir()).toLowerCase()); assert(path.basename(resolved).startsWith("fanhao-music-progress-browser-"));
    for (const name of fs.readdirSync(resolved)) { const file = path.resolve(resolved, name); assert.equal(path.dirname(file), resolved); assert(fs.lstatSync(file).isFile()); fs.unlinkSync(file); } fs.rmdirSync(resolved);
  }

  function hold(test, match) { let release; const gate = { test, match, used: false, entry: null, promise: new Promise(resolve => { release = resolve; }), release }; gates.add(gate); return gate; }
  async function newPage(test, { real = false, ignoreAbort = false, deferMetadata = false } = {}) {
    const page = await test.context.newPage(); page.on("pageerror", error => faults.push(error.message));
    await page.route(url => url.origin !== base, route => { unexpected.push(`blocked outside fixture: ${new URL(route.request().url()).origin}`); return route.abort(); });
    await page.addInitScript(({ number, ignoreAbort, deferMetadata }) => {
      window.__audios = []; window.__packetsKey = `fixture.music.packets.${number}`; window.__blockedWriteTimers = new Map(); window.__holdWriteTimers = false;
      const nativeSetTimeout = window.setTimeout.bind(window), nativeClearTimeout = window.clearTimeout.bind(window); let blockedId = -1;
      window.setTimeout = (callback, delay, ...args) => {
        if (__holdWriteTimers && new Error().stack.includes("music-progress-writer.js")) { const id = blockedId--; __blockedWriteTimers.set(id, { callback, delay, args }); return id; }
        return nativeSetTimeout(callback, delay, ...args);
      };
      window.clearTimeout = id => { if (id < 0) __blockedWriteTimers.delete(id); else nativeClearTimeout(id); };
      class ControlledAudio extends EventTarget {
        constructor() { super(); this.src = ""; this.paused = true; this.currentTime = 0; this.duration = 180; this.loads = 0; this.volume = .82; this.playbackRate = 1; this.readyState = 4; this.preload = "metadata"; __audios.push(this); }
        load() { this.loads++; this.currentTime = 0; this.paused = true; this.error = null; this.readyState = 0; if (!deferMetadata) queueMicrotask(() => this.metadata()); }
        metadata() { this.readyState = 4; this.dispatchEvent(new Event("loadedmetadata")); }
        play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
        pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
        removeAttribute(name) { if (name === "src") this.src = ""; }
        get currentSrc() { return this.src; }
      }
      window.Audio = ControlledAudio; window.AudioContext = undefined; window.webkitAudioContext = undefined;
      const original = window.fetch.bind(window);
      window.fetch = async (url, options = {}) => {
        const target = new URL(String(url), location.href), headers = new Headers(options.headers); headers.set("X-Fixture-Case", String(number));
        if (/\/progress$/.test(target.pathname)) {
          const packets = JSON.parse(localStorage.getItem(__packetsKey) || "[]"); packets.push({ body: typeof options.body === "string" ? JSON.parse(options.body) : options.body, keepalive: Boolean(options.keepalive) }); localStorage.setItem(__packetsKey, JSON.stringify(packets));
        }
        const response = await original(url, { ...options, headers, ...(ignoreAbort ? { signal: undefined } : {}) });
        if (response.ok && /\/progress-session$/.test(target.pathname)) {
          const readJson = response.json.bind(response);
          response.json = async () => { const data = await readJson(); window.__lastClaimOwner = data.progressSessionId; return data; };
        }
        return response;
      };
    }, { number: test.number, ignoreAbort, deferMetadata });
    await page.goto(real ? `${base}/music/track/A` : `${base}/probe`);
    await page.waitForFunction(real ? () => !document.documentElement.classList.contains("app-module-loading") && document.querySelector(".music-stage-meta h2")?.textContent === "Track A" : () => window.fixture?.ready);
    return page;
  }
}

function saved(test, id) { const track = test.store.trackDetail(id)?.track; assert(track, "private synthetic track must exist"); return track; }
function timedStore(test) {
  if (!Number.isSafeInteger(test.serverNow)) return test.store;
  return new Proxy(test.store, { get(target, name) {
    const value = target[name]; if (typeof value !== "function") return value;
    return (...args) => { const original = Date.now; Date.now = () => test.serverNow; try { return value.apply(target, args); } finally { Date.now = original; } };
  } });
}
function sessionCount(test) { const db = new DatabaseSync(test.dbPath, { readOnly: true }); try { return db.prepare("SELECT COUNT(*) AS count FROM music_progress_sessions WHERE track_id='A'").get().count; } finally { db.close(); } }
function fence(body) { assert.match(body.progressSessionId, uuid); assert(Number.isSafeInteger(body.progressSessionStartedAt)); assert(Number.isSafeInteger(body.progressSequence) && body.progressSequence > 0); }
async function open(page, id) { await page.evaluate(id => fixture.page.openTrack(id, { autoplay: false, skipRoute: true, openPage: true }), id); }
async function play(page, seconds, { holdTimers = false } = {}) { await page.evaluate(({ seconds, holdTimers }) => { __holdWriteTimers = holdTimers; __audios[0].currentTime = seconds; return __audios[0].play(); }, { seconds, holdTimers }); }
async function releaseTimers(page) { await page.evaluate(() => { __holdWriteTimers = false; const timers = [...__blockedWriteTimers.values()]; __blockedWriteTimers.clear(); for (const value of timers) value.callback(...value.args); }); }
async function untilBrowserOwner(page, id) { await page.waitForFunction(id => window.__lastClaimOwner === id, id); }
async function position(page, seconds, pause = false) { await page.evaluate(({ seconds, pause }) => { __audios[0].currentTime = seconds; __audios[0].dispatchEvent(new Event("timeupdate")); if (pause) __audios[0].pause(); }, { seconds, pause }); }
async function hidden(page, value) {
  await page.evaluate(value => {
    Object.defineProperty(document, "hidden", { value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
}
async function audioState(page) { return page.evaluate(() => ({ current: window.fixture?.state.music.current?.id || new URL(__audios[0].src).pathname.split("/").at(-1), src: __audios[0].src, currentTime: __audios[0].currentTime, paused: __audios[0].paused, loads: __audios[0].loads })); }
async function packets(page) { return page.evaluate(() => JSON.parse(localStorage.getItem(__packetsKey) || "[]")); }
async function requested(gate) { await until(() => gate.used, "controlled actual music request did not arrive"); }
async function completed(gate) { await until(() => gate.entry.committed || gate.entry.status >= 400, "held actual music progress route did not finish"); assert.equal(gate.entry.status, 200); }
async function until(predicate, message) { const deadline = Date.now() + 7000; while (!predicate()) { assert(Date.now() < deadline, message); await new Promise(resolve => setTimeout(resolve, 10)); } }
async function stable(test) { let count = test.received.length, last = Date.now(); const deadline = Date.now() + 5000; while (Date.now() - last < 350) { assert(Date.now() < deadline, "writer queue must drain in bounded time"); await new Promise(resolve => setTimeout(resolve, 20)); if (test.received.length !== count) { count = test.received.length; last = Date.now(); } } }
function advanceClock(test, value) { const db = new DatabaseSync(test.dbPath); try { db.prepare("INSERT INTO music_meta(key,value) VALUES ('progress_clock_ms',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(value)); } finally { db.close(); } }
function sendText(res, body, type) { if (res.destroyed) return; res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); }
function sendJson(res, body, status = 200) { if (res.destroyed) return; res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); }
function syntheticCatalog(directory, number) {
  const result = { artists: [], albums: [], tracks: [], lyrics: [] }, updatedAt = "2026-10-04T00:00:00.000Z";
  for (const id of ["A", "B"]) {
    result.artists.push({ id: `artist-${id}`, name: `Artist ${id}`, sortName: id, language: "中文", sourceRoot: directory, sourcePath: path.join(directory, `case-${number}-artist-${id}`), relativePath: id, albumCount: 1, trackCount: 1, durationMs: 180000, sizeBytes: 1, updatedAt });
    result.albums.push({ id: `album-${id}`, artistId: `artist-${id}`, title: `Album ${id}`, sortTitle: id, year: "2026", coverPath: "", introPath: "", introText: "", sourceRoot: directory, sourcePath: path.join(directory, `case-${number}-album-${id}`), relativePath: id, trackCount: 1, durationMs: 180000, sizeBytes: 1, updatedAt });
    result.tracks.push({ id, artistId: `artist-${id}`, albumId: `album-${id}`, title: `Track ${id}`, sortTitle: id, displayArtist: `Artist ${id}`, albumTitle: `Album ${id}`, trackNo: 1, discNo: 1, genre: "Synthetic", language: "中文", sourceRoot: directory, sourcePath: path.join(directory, `case-${number}-${id}.synthetic`), relativePath: `${id}.synthetic`, fileName: `${id}.synthetic`, ext: ".synthetic", sizeBytes: 1, mtimeMs: 1, durationMs: 180000, codec: "synthetic", sampleRate: 44100, bitDepth: 16, channels: 2, lrcPath: "", hasLrc: 1, status: "ok", error: "", updatedAt });
    result.lyrics.push({ trackId: id, lrcPath: "", rawText: `Lyric ${id}`, parsedJson: JSON.stringify([{ timeMs: 0, text: `Lyric ${id}` }, { timeMs: 10000, text: `Second ${id}` }]), updatedAt });
  }
  return result;
}
function harness(data) {
  return `<!doctype html><meta charset=utf-8><link rel=stylesheet href=/css/foundation.css><link rel=stylesheet href=/modules/music/styles/foundation.css><link rel=stylesheet href=/modules/music/styles/library.css><link rel=stylesheet href=/modules/music/styles/player.css><link rel=stylesheet href=/modules/music/styles/responsive.css><main><div id=statsRow></div><div id=workGrid></div></main><script type=module>
import {createMusicPage} from '/modules/music/music-page.js';import {routeUrl} from '/js/router.js';
const state={activeView:'music',music:{mode:'library',data:${JSON.stringify(data)},summary:${JSON.stringify(data.summary)},artists:${JSON.stringify(data.artists)},albums:${JSON.stringify(data.albums)},playlistsLoadedAt:Date.now(),smartPlaylistsLoadedAt:Date.now()}},noop=()=>{};
const api=async(url,options={})=>{const init={...options};if(init.body&&typeof init.body!=='string'){init.body=JSON.stringify(init.body);init.headers={'Content-Type':'application/json'}}const res=await fetch(url,init),data=await res.json();if(!res.ok)throw Object.assign(new Error(data.error||'controlled error'),{status:res.status,statusCode:res.status,code:data.code,retryable:data.retryable,payload:data});return data};
const route=(overrides={})=>history.replaceState(null,'',routeUrl({view:'music',musicMode:state.music.mode,musicTrackId:state.music.trackPageOpen?state.music.current?.id:'',...overrides}));
const page=createMusicPage({api,state,els:{workGrid:document.querySelector('#workGrid'),statsRow:document.querySelector('#statsRow')},formatNumber:String,formatBytes:String,cancelScheduledWorkRendering:noop,disconnectPeopleIndexAutoload:noop,resetProgressiveCoverLoading:noop,hidePersonProfile:noop,setMainHeader:noop,openAdminScript:noop,pushRoute:route,replaceRoute:route,syncRouteAfterNavigation:options=>{if(!options?.skipRoute)route(options?.routeOverrides)}});window.fixture={state,page,ready:true};page.enter({skipRoute:true,deferInitialLoad:true});</script>`;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runMusicProgressFixture({ legacy: process.argv.includes("--legacy"), casePattern: process.argv.find(value => value.startsWith("--case="))?.slice(7) || "" });
