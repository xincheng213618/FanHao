import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { parsePlaybackTimeInput } from "../public/js/player-time-jump.js";
import { createPlaybackProgressService } from "../src/modules/fanhao/server/playback/playback-progress-service.js";

// Actual standalone player/DOM, private loopback and synthetic play-info only.
// Media callbacks and play promises are controlled; no video bytes are decoded.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");
const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
assert(executablePath, "Chrome or Edge required for the private player fixture");

// Tail moov, two frame rates, signed composition offsets and a leading trim.
// No encoded media is needed to exercise the real range reader in a Worker.
function syntheticKeyframeFile() {
  const words = (...values) => {
    const b = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
    return b;
  };
  const box = (type, ...parts) => Buffer.concat([words(8 + parts.reduce((n, b) => n + b.length, 0)), Buffer.from(type), ...parts]);
  const tables = box("stbl",
    box("stts", words(0, 2, 6000, 1500, 9000, 1000)),
    box("stss", words(0, 60, ...Array.from({ length: 60 }, (_, i) => 1 + 250 * i))),
    box("ctts", words(1 << 24, 2, 6000, 3000, 9000, -3000)));
  const track = box("trak", box("edts", box("elst", words(0, 1, 600000, 3000, 65536))),
    box("mdia", box("mdhd", words(0, 0, 0, 30000)), box("hdlr", words(0, 0), Buffer.from("vide")), box("minf", tables)));
  return Buffer.concat([box("mdat", Buffer.alloc(128 * 1024)), box("moov", box("mvhd", words(0, 0, 0, 1000)), track)]);
}

export async function runWebPlayerFixture({ sourceOverride = null, sourceOverrides = {}, casePattern = "", realPlyr = false } = {}) {
  const held = new Set(), faults = [], writes = [];
  let seekFixture;
  const progressReceivers = new Set();
  const waitForProgressWrite = predicate => new Promise((resolve, reject) => {
    const receiver = { predicate, resolve: write => { clearTimeout(receiver.timer); resolve(write); } };
    receiver.timer = setTimeout(() => {
      progressReceivers.delete(receiver);
      reject(new assert.AssertionError({ message: "the final progress snapshot must reach the private server after navigation" }));
    }, 5000);
    progressReceivers.add(receiver);
  });
  let checks = 0;
  let historyFixture = null;
  const adminHeaders = { "X-FanHao-Account-Owner": "account:fixture-admin", "X-FanHao-Library-Admin": "1" };
  const guestHeaders = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "0" };
  const work = { id: "fixture-work", title: "Synthetic player", relativePath: "fixture", videos: ["A", "B", "C"].map((id, index) => ({ id, name: `Video ${id}`, ext: ".mp4", playable: true, progress: { videoId: id, position: 31 + 42 * index, duration: 600 } })) };
  const info = (id, extra = {}) => ({ mode: "direct", streamUrl: `/synthetic/${id}`, fallbackStreamUrl: `/synthetic/${id}-compat`, duration: 600, label: `Direct ${id}`, ...extra });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    const json = (payload, status = 200) => {
      const roleHeaders = historyFixture || req.headers["x-fanhao-account-owner"] === "guest" ? guestHeaders : adminHeaders;
      res.writeHead(status, { "content-type": "application/json", ...roleHeaders });
      res.end(JSON.stringify(payload));
    };
    try {
      const gate = [...held].find(value => !value.used && value.path === url.pathname);
      if (gate) {
        gate.used = true; gate.requestedResolve(); await gate.promise;
        if (res.destroyed) return;
        json(gate.payload || { error: "Synthetic play-info failure" }, gate.status); return;
      }
      if (historyFixture) {
        if (url.pathname === "/api/library") { json({ people: [], totals: {}, user: {}, access: { mode: "local" } }); return; }
        if (url.pathname === "/api/modules") { json({ modules: [] }); return; }
        if (url.pathname === "/api/history") {
          const fixture = historyFixture;
          fixture.reads.push(url.searchParams);
          const watch = url.searchParams.get("watch"), query = url.searchParams.get("q");
          if (fixture.rejectHistoryQuery && query === fixture.rejectHistoryQuery) {
            fixture.rejectHistoryQuery = "";
            json({ error: "Synthetic history read unavailable" }, 503);
            return;
          }
          const { progress } = fixture;
          const finished = progress.position >= progress.duration;
          const works = watch === "finished" && !finished || watch === "unfinished" && finished
            ? [] : [{ ...work, progress, videoCount: work.videos.length, playableCount: work.videos.length }];
          if (fixture.hold && watch === "unfinished") {
            const pending = fixture.hold;
            fixture.hold = null;
            pending.arrived.resolve();
            await pending.release.promise;
            if (res.destroyed) return;
          }
          json({ works, total: works.length, ...(watch ? { watch } : {}), ...(query ? { query } : {}) });
          return;
        }
      }
      if (url.pathname === "/api/works/fixture-work") { json({ work }); return; }
      if (url.pathname === "/api/gallery-media/media-fixture") { json({ item: { id: "media-fixture", title: "Synthetic media", mediaKind: "movie", videos: work.videos } }); return; }
      if (url.pathname === "/api/disk-usage/item") { json({ work: { ...work, diskUsage: true, videos: work.videos.map(video => ({ ...video, diskDrive: url.searchParams.get("drive"), diskPath: `fixture/${video.id}.mp4` })) } }); return; }
      if (url.pathname === "/api/disk-usage/playinfo") { const id = /([ABC])\.mp4$/.exec(url.searchParams.get("path") || "")?.[1] || "A"; json(info(id)); return; }
      if (url.pathname === "/api/works/fixture-work/move-job") { json({ job: null }); return; }
      const play = /^\/api\/playinfo\/([ABC])$/.exec(url.pathname);
      if (play) { json(info(play[1])); return; }
      if (url.pathname.startsWith("/api/progress/")) {
        let body = ""; for await (const chunk of req) body += chunk;
        const write = { path: url.pathname, body: JSON.parse(body) };
        writes.push(write);
        for (const receiver of progressReceivers) if (receiver.predicate(write)) {
          progressReceivers.delete(receiver); receiver.resolve(write);
        }
        if (historyFixture && url.pathname === "/api/progress/A") {
          if (write.body.position === historyFixture.rejectedPosition) { json({ error: "Synthetic progress write rejected" }, 409); return; }
          historyFixture.progress = {
            workId: work.id, videoId: "A", position: write.body.position, duration: write.body.duration,
            percent: write.body.position / write.body.duration * 100, updatedAt: new Date().toISOString()
          };
          json({ ok: true, progress: historyFixture.progress }); return;
        }
        json({}); return;
      }
      if (url.pathname === "/api/works/fixture-work/subtitles") {
        const id = url.searchParams.get("videoId");
        json({ tracks: realPlyr ? [{ id: `sub-${id}`, url: "/synthetic/subtitle.vtt", label: "Synthetic 中文", language: "zh", autoSelect: true }] : [] }); return;
      }
      if (seekFixture && /^\/synthetic\/[ABC]$/.test(url.pathname)) {
        const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
        assert(match, "the index reader must bound every read");
        const { data, ranges } = seekFixture;
        const start = Number(match[1]), end = Math.min(data.length - 1, Number(match[2]));
        ranges.push([start, end]);
        if (url.pathname.endsWith("/C")) { res.writeHead(200); res.end("range unsupported"); return; }
        const etag = url.pathname.endsWith("/B") && start ? '"changed"' : '"same"';
        res.writeHead(206, { "Content-Type": "video/mp4", "Content-Range": "bytes " + start + "-" + end + "/" + data.length,
          "Content-Length": end - start + 1, ETag: etag });
        res.end(data.subarray(start, end + 1)); return;
      }
      if (url.pathname === "/synthetic/subtitle.vtt") { res.writeHead(200, { "content-type": "text/vtt" }); res.end("WEBVTT\n\n00:00:00.000 --> 00:10:00.000\nSynthetic subtitle\n"); return; }
      if (url.pathname.startsWith("/api/")) { faults.push(`unexpected API ${req.method} ${url.pathname}`); json({}, 404); return; }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      if (url.pathname === "/fixture-away") { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>Away</title><p>Private navigation target</p>"); return; }
      if (sourceOverrides[url.pathname] !== undefined) {
        res.writeHead(200, { "content-type": url.pathname.endsWith(".html") ? "text/html" : "text/javascript" });
        res.end(sourceOverrides[url.pathname]); return;
      }
      // Plyr is a UI boundary here; the real player page, controls and subtitle
      // module still run. Native media is controlled by the browser init script.
      if (!realPlyr && url.pathname === "/vendor/plyr/plyr.min.js") { res.writeHead(200, { "content-type": "text/javascript" }); res.end(""); return; }
      if (url.pathname === "/js/player-page.js") {
        const source = sourceOverride || await fs.promises.readFile(path.join(publicRoot, "js/player-page.js"), "utf8");
        res.writeHead(200, { "content-type": "text/javascript" });
        res.end(source + "\nwindow.__stopPlayerForFixture = stopCurrentPlayback;\n"
          + `\nwindow.__refreshPlayerFilesForFixture = ({ remove = "", replaceOwner = false } = {}) => {
            const videos = currentWork.videos.filter(video => video.id !== remove).map(video => ({ ...video,
              name: video.id === "B" ? "Video B revised" : video.name,
              progress: video.id === "B" ? { videoId: "B", position: 166, duration: 600, percent: 27.6 } : video.progress }));
            if (replaceOwner) currentWork = { ...currentWork, videos }; else currentWork.videos = videos;
            renderFiles(currentWork);
          };\n`
          + (realPlyr ? "\nwindow.__playerHostVideo = () => els.video;\nwindow.__playerProgressConfirmed = () => lastProgressCheckpoint?.confirmed;\n" : "")); return;
      }
      const pathname = historyFixture && url.pathname === "/fanhao/history" ? "/index.html" : url.pathname;
      const target = path.resolve(publicRoot, pathname.replace(/^\/+/, ""));
      assert(target.startsWith(`${publicRoot}${path.sep}`), "fixture static paths stay in public");
      const content = await fs.promises.readFile(target);
      res.writeHead(200, { "content-type": target.endsWith(".html") ? "text/html" : target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "image/svg+xml" });
      res.end(content);
    } catch (error) { faults.push(error.message); if (!res.destroyed) json({ error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath, headless: true,
    args: ["--no-proxy-server", "--host-resolver-rules=MAP fanhao.example.test 127.0.0.1"] });
  const holdPath = (path, payload, status = 200) => {
    const response = Promise.withResolvers(), request = Promise.withResolvers();
    const gate = {
      path, payload, status, used: false, promise: response.promise, requestedResolve: request.resolve,
      get requested() {
        const timer = setTimeout(() => request.reject(new Error(`No request for ${path}`)), 10_000);
        return request.promise.finally(() => clearTimeout(timer));
      },
      release() { held.delete(gate); response.resolve(); }
    };
    held.add(gate); return gate;
  };
  const hold = (id, payload, status) => holdPath(`/api/playinfo/${id}`, payload, status);
  const run = async (name, task) => { if (casePattern && !name.includes(casePattern)) return; await task(); checks++; console.log(`PASS ${name}`); };
  async function open(ignoreAbort = true, query = "", { waitForSource = true, waitForShell = true, beforeNavigate, context = browser, origin = base } = {}) {
    const page = await context.newPage();
    page.on("pageerror", error => faults.push(String(error)));
    await page.addInitScript(({ ignoreAbort }) => {
      const states = new WeakMap();
      const state = media => { if (!states.has(media)) states.set(media, { src: "", paused: true, ready: 0, time: 0 }); return states.get(media); };
      window.__media = { seeks: [], plays: [], pending: [], holdPlay: false, duration: 600 };
      window.__copiedLinks = [];
      window.__clipboardPending = [];
      window.__clipboardDenied = false;
      window.__holdClipboard = false;
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText(value) {
        __copiedLinks.push(value);
        if (__holdClipboard) return new Promise((resolve, reject) => __clipboardPending.push({ resolve, reject }));
        return __clipboardDenied ? Promise.reject(new DOMException("Synthetic clipboard denial", "NotAllowedError")) : Promise.resolve();
      } } });
      Object.defineProperties(HTMLMediaElement.prototype, {
        src: { configurable: true, get() { return state(this).src; }, set(value) { Object.assign(state(this), { src: new URL(value, location.href).href, ready: 0, time: 0 }); } },
        currentSrc: { configurable: true, get() { return state(this).src; } },
        duration: { configurable: true, get() { return state(this).ready >= 1 ? __media.duration : NaN; } },
        readyState: { configurable: true, get() { return state(this).ready; } },
        paused: { configurable: true, get() { return state(this).paused; } },
        ended: { configurable: true, get() { return state(this).ready >= 1 && state(this).time >= __media.duration; } },
        currentTime: { configurable: true, get() { return state(this).time; }, set(value) { state(this).time = value; __media.seeks.push(value); } }
      });
      HTMLMediaElement.prototype.pause = function () { const s = state(this), changed = !s.paused; s.paused = true; if (changed) setTimeout(() => this.dispatchEvent(new Event("pause")), 0); };
      HTMLMediaElement.prototype.load = function () { Object.assign(state(this), { ready: 0, time: 0 }); };
      HTMLMediaElement.prototype.play = function () {
        if (this.ended) state(this).time = 0;
        state(this).paused = false; __media.plays.push(this.src); this.dispatchEvent(new Event("play"));
        if (!__media.holdPlay) return Promise.resolve();
        return new Promise((resolve, reject) => __media.pending.push({ resolve, reject }));
      };
      const removeAttribute = HTMLMediaElement.prototype.removeAttribute;
      HTMLMediaElement.prototype.removeAttribute = function (name) { if (name === "src") Object.assign(state(this), { src: "", ready: 0, time: 0 }); return removeAttribute.call(this, name); };
      window.__emitMedia = (type, dispatch = true) => {
        const video = document.querySelector("#playerVideo");
        if (type === "loadedmetadata") state(video).ready = 1;
        if (type === "canplay") state(video).ready = 4;
        if (dispatch) video.dispatchEvent(new Event(type));
      };
      const fetch = window.fetch.bind(window);
      window.__readSignals = [];
      window.__readFinished = [];
      window.__progressSends = [];
      window.fetch = (url, init = {}) => {
        if (String(url).includes("/api/progress/")) __progressSends.push({ path: String(url), body: JSON.parse(init.body),
          keepalive: init.keepalive === true, checkpoint: new Headers(init.headers).get("X-FanHao-Progress-Checkpoint") });
        const playInfo = String(url).includes("/api/playinfo/");
        if (playInfo) {
          __readSignals.push(init.signal);
          if (ignoreAbort) { init = { ...init }; delete init.signal; }
        }
        const reading = fetch(url, init);
        if (!playInfo) return reading;
        return reading.then(async response => {
          await response.clone().arrayBuffer();
          __readFinished.push(String(url));
          return response;
        }, error => { __readFinished.push(String(url)); throw error; });
      };
    }, { ignoreAbort });
    await beforeNavigate?.(page);
    await page.goto(`${origin}/player.html?workId=fixture-work${query}`, { waitUntil: "domcontentloaded" });
    if (waitForShell) await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"));
    const initialId = new URLSearchParams(query).get("videoId");
    if (waitForSource) await sourceIs(page, ["A", "B", "C"].includes(initialId) ? initialId : "A");
    if (realPlyr && waitForSource) await page.waitForFunction(() => document.querySelector("#playerVideo")?.plyr?.ready);
    return page;
  }
  const sourceIs = (page, id) => page.waitForFunction(id => document.querySelector("#playerVideo").src.endsWith(`/synthetic/${id}`), id);
  async function installEpisodeCatalog(page, fixture) {
    await page.route(/\/api\/gallery-media\/episode-\d+$/, route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      const item = fixture.episodes.find(entry => entry.id === id);
      return route.fulfill({ json: { item: { ...item, category: "Synthetic region", seriesName: "Synthetic series", playable: true } } });
    });
    await page.route(/\/api\/playinfo\/episode-\d+\?source=gallery$/, route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({ json: info(id) });
    });
    await page.route(/\/api\/image-library\/items\?/, async route => {
      const params = new URL(route.request().url()).searchParams;
      const offset = Number(params.get("offset")), limit = Number(params.get("limit"));
      const query = params.get("q") || "";
      const call = { offset, limit, query, mode: params.get("mode"), kind: params.get("kind"), category: params.get("category"), seriesKey: params.get("seriesKey"), sort: params.get("sort") };
      fixture.calls.push(call);
      const matching = query ? fixture.episodes.filter(item => item.title.toLowerCase().includes(query.toLowerCase())) : fixture.episodes;
      const items = matching.slice(offset, offset + limit);
      const revision = await fixture.revisionFor?.(call);
      const data = { offset, query, total: matching.length, seriesKey: "series-fixture", listRevision: revision || "revision-one",
        scannedAt: "fixture-snapshot", items };
      return route.fulfill(await fixture.responseFor?.(call, data) || { json: data });
    });
  }
  function episodeFixture(mediaKind) {
    return { calls: [], episodes: Array.from({ length: 242 }, (_, index) => ({ id: `episode-${index + 1}`,
      title: `Synthetic episode ${index + 1}`, mediaKind, seriesKey: "series-fixture",
      progress: { videoId: `episode-${index + 1}`, position: 39, duration: 600 } })) };
  }
  const choose = (page, id) => page.locator(".player-file-button").filter({ hasText: `Video ${id}` }).click();
  const tick = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 20)));
  async function probeFileList(page) {
    await page.evaluate(() => {
      window.__fileRows = [...document.querySelectorAll("#playerFiles .player-file-button")];
      window.__fileAddedElements = 0; window.__fileBlurs = 0;
      __fileRows[1].addEventListener("blur", () => __fileBlurs++);
      window.__fileObserver = new MutationObserver(records => { for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) __fileAddedElements += 1 + node.querySelectorAll("*").length; });
      __fileObserver.observe(document.querySelector("#playerFiles"), { childList: true, subtree: true });
    });
  }
  async function measureFileSelection(page) {
    await page.evaluate(() => {
      const rows = new Set(__fileRows), metadata = new Set(__fileRows.flatMap(row => [...row.children]));
      const classList = Object.getOwnPropertyDescriptor(Element.prototype, "classList");
      const textContent = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
      const list = document.querySelector("#playerFiles");
      const profile = { classes: 0, metadata: 0, ms: 0 };
      let started;
      list.addEventListener("click", () => {
        Object.defineProperty(Element.prototype, "classList", { ...classList, get() {
          if (rows.has(this)) profile.classes++;
          return classList.get.call(this);
        } });
        Object.defineProperty(Node.prototype, "textContent", { ...textContent, get() {
          if (metadata.has(this)) profile.metadata++;
          return textContent.get.call(this);
        } });
        started = performance.now();
      }, { once: true, capture: true });
      list.addEventListener("click", () => {
        profile.ms = Number((performance.now() - started).toFixed(2));
        Object.defineProperty(Element.prototype, "classList", classList);
        Object.defineProperty(Node.prototype, "textContent", textContent);
        window.__fileSelectionProfile = profile;
      }, { once: true });
    });
  }
  async function withWatchHistory(task) {
    const context = await browser.newContext();
    const fixture = { reads: [], rejectedPosition: 315, hold: null, progress: {
      workId: work.id, videoId: "A", position: 240, duration: 600, percent: 40, updatedAt: "2026-11-19T12:00:00Z"
    } };
    historyFixture = fixture;
    try {
      const player = await open(true, "&videoId=A", { context });
      const historyPage = await context.newPage();
      await historyPage.addInitScript(() => {
        window.__historyNotices = [];
        window.addEventListener("storage", event => {
          if (event.key?.startsWith("fanhao.web.watchHistoryRevision.v1:")) __historyNotices.push(event.key);
        });
      });
      await historyPage.goto(base + "/fanhao/history?days=7&watch=unfinished");
      // Playwright emulates focus for every page by default.
      for (const page of [player, historyPage]) {
        const target = await context.newCDPSession(page);
        await target.send("Emulation.setFocusEmulationEnabled", { enabled: false });
      }
      historyPage.setDefaultTimeout(8000);
      const card = historyPage.locator('.work-card[data-work-id="fixture-work"] .work-history-playback');
      await card.waitFor();
      assert.equal(await card.locator("progress").evaluate(node => node.value), 40);
      await historyPage.waitForLoadState("networkidle");
      assert(fixture.reads.some(params => params.get("days") === "30" && params.get("watch") === "unfinished"), "another history range is warmed before playback");
      const jump = async (time, position) => {
        const response = player.waitForResponse(value => new URL(value.url()).pathname === "/api/progress/A"
          && value.request().postDataJSON()?.position === position);
        await player.locator("#playerTimeJumpButton").click();
        const input = player.getByRole("dialog", { name: "跳到时间", exact: true }).getByLabel("播放位置", { exact: true });
        await input.fill(time);
        await input.press("Enter");
        return response;
      };
      await task({ player, historyPage, card, fixture, jump });
    } finally {
      fixture.hold?.release.resolve();
      await context.close();
      historyFixture = null;
    }
  }
  try {
    await run("watch history follows accepted player receipt after closing and drops warmed ranges", async () => {
      await withWatchHistory(async ({ player, historyPage, card, fixture, jump }) => {
        const search = historyPage.getByRole("searchbox", { name: "观看记录内查找" });
        await search.fill("unsubmitted history draft");
        await search.evaluate(node => { window.__historyDraft = node; node.setSelectionRange(5, 5); });
        const initialReads = fixture.reads.length;

        await player.bringToFront();
        await historyPage.waitForFunction(() => document.hidden || !document.hasFocus(), null, { polling: 25 });
        await player.evaluate(() => __emitMedia("loadedmetadata"));
        const rejected = await jump("5:15", 315);
        assert.equal(rejected.status(), 409);
        await rejected.finished();
        await historyPage.bringToFront();
        await tick(historyPage);
        assert.equal(fixture.progress.position, 240);
        assert.equal(fixture.reads.length, initialReads, "rejected writes must neither invalidate history nor read it");
        assert.equal(await historyPage.evaluate(() => __historyNotices.length), 0);

        await player.evaluate(async () => {
          const { publishWatchHistoryChange } = await import("/js/watch-history-change.js");
          publishWatchHistoryChange({ owner: "account:other-fixture", revision: "" });
        });
        await historyPage.waitForFunction(() => __historyNotices.length === 1, null, { polling: 25 });
        await tick(historyPage);
        assert.equal(fixture.reads.length, initialReads, "another owner's invalidation cannot read the current account");

        await player.bringToFront();
        const accepted = await jump("10:00", 600);
        assert.equal(accepted.status(), 200);
        assert.equal((await accepted.json()).progress.position, 600);
        await historyPage.waitForFunction(() => __historyNotices.length >= 2, null, { polling: 25 });
        assert.equal(fixture.reads.length, initialReads, "hidden history defers its read until foreground");
        await player.close();
        await historyPage.bringToFront();
        await historyPage.getByText("当前范围内暂无未看完的作品。", { exact: true }).waitFor();
        assert.equal(await card.count(), 0, "a confirmed completion must leave the unfinished history without reloading the tab");
        assert.equal(await search.evaluate(node => node === __historyDraft && document.activeElement === node
          && node.value === "unsubmitted history draft" && node.selectionStart === 5), true, "refresh keeps focused draft and caret");
        assert.equal(new URL(historyPage.url()).search, "?days=7&watch=unfinished");

        const reentered = historyPage.waitForResponse(resp => {
          const url = new URL(resp.url());
          return url.pathname === "/api/history" && url.searchParams.get("days") === "30" && url.searchParams.get("watch") === "unfinished";
        });
        await historyPage.getByRole("button", { name: "30 天", exact: true }).click();
        await (await reentered).finished();
        await historyPage.getByText("当前范围内暂无未看完的作品。", { exact: true }).waitFor();
      });
    });
    await run("watch history background read cannot overwrite a newer explicit status filter", async () => {
      await withWatchHistory(async ({ player, historyPage, card, fixture, jump }) => {
        await player.bringToFront();
        await historyPage.waitForFunction(() => document.hidden || !document.hasFocus(), null, { polling: 25 });
        await player.evaluate(() => __emitMedia("loadedmetadata"));
        const response = await jump("10:00", 600);
        assert.equal(response.status(), 200);
        await historyPage.waitForFunction(() => __historyNotices.length > 0, null, { polling: 25 });
        const hold = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
        fixture.hold = hold;
        try {
          await historyPage.bringToFront();
          await hold.arrived.promise;
          assert.equal(await card.locator("progress").evaluate(node => node.value), 40, "waiting in the background keeps old rows visible");
          await historyPage.getByRole("button", { name: "已看完", exact: true }).click();
          await historyPage.waitForURL(url => url.searchParams.get("watch") === "finished");
          await historyPage.waitForFunction(() => document.querySelector(".work-history-playback progress")?.value === 100);
          hold.release.resolve();
          await historyPage.waitForLoadState("networkidle");
          assert.equal(await card.locator("progress").evaluate(node => node.value), 100);
          assert.equal(await historyPage.getByRole("button", { name: "已看完", exact: true }).getAttribute("aria-pressed"), "true");
        } finally { hold.release.resolve(); }
      });
    });
    await run("watch history keeps explicit retry after a failed search and another tab's playback update", async () => {
      await withWatchHistory(async ({ player, historyPage, card, fixture, jump }) => {
        const search = historyPage.getByRole("searchbox", { name: "观看记录内查找" });
        fixture.rejectHistoryQuery = "Synthetic";
        await search.fill("Synthetic");
        await search.press("Enter");
        const retry = historyPage.getByRole("button", { name: "重新读取", exact: true });
        await retry.waitFor();
        const reads = fixture.reads.length;
        await player.bringToFront();
        await player.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal((await jump("8:00", 480)).status(), 200);
        await historyPage.waitForFunction(() => __historyNotices.length > 0, null, { polling: 25 });
        await historyPage.bringToFront();
        await historyPage.waitForLoadState("networkidle");
        assert.equal(fixture.reads.length, reads, "a progress update must not replace an explicit retry");
        await retry.click();
        await card.waitFor();
        assert.equal(fixture.reads.length, reads + 1);
        assert.equal(fixture.reads.at(-1).get("q"), "Synthetic");
        assert.equal(await card.locator("progress").evaluate(node => node.value), 80);
      });
    });
    await run("watch history queues one current-filter read behind a pending explicit search and handles its failure", async () => {
      await withWatchHistory(async ({ player, historyPage, card, fixture, jump }) => {
        const hold = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
        fixture.hold = hold;
        try {
          const search = historyPage.getByRole("searchbox", { name: "观看记录内查找" });
          await search.fill("Synthetic");
          await search.press("Enter");
          await hold.arrived.promise;
          const readStart = fixture.reads.length;

          await player.bringToFront();
          await historyPage.waitForFunction(() => document.hidden || !document.hasFocus(), null, { polling: 25 });
          await player.evaluate(() => __emitMedia("loadedmetadata"));
          assert.equal((await jump("10:00", 600)).status(), 200);
          await historyPage.waitForFunction(() => __historyNotices.length > 0, null, { polling: 25 });
          await historyPage.bringToFront();
          await tick(historyPage);
          assert.equal(fixture.reads.length, readStart, "a receipt should not displace the pending explicit search");

          fixture.rejectHistoryQuery = "Synthetic";
          const failure = historyPage.waitForResponse(resp => resp.status() === 503 && new URL(resp.url()).pathname === "/api/history");
          hold.release.resolve();
          await (await failure).finished();
          await historyPage.waitForLoadState("networkidle");
          assert.equal(fixture.reads.length, readStart + 1, "a failed background read must not loop");
          assert.equal(fixture.reads.at(-1).get("q"), "Synthetic");
          assert.equal(await card.locator("progress").evaluate(node => node.value), 40, "background failure keeps the last usable view");
          assert.equal(await historyPage.getByText("Synthetic history read unavailable", { exact: true }).count(), 0);

          const earlier = await historyPage.evaluate(() => __historyNotices.length);
          await player.bringToFront();
          assert.equal((await jump("9:00", 540)).status(), 200);
          await historyPage.waitForFunction(earlier => __historyNotices.length > earlier, earlier, { polling: 25 });
          await historyPage.bringToFront();
          await historyPage.waitForFunction(() => document.querySelector(".work-history-playback progress")?.value === 90);
          assert.equal(await search.inputValue(), "Synthetic");
          assert.equal(fixture.reads.at(-1).get("q"), "Synthetic");
        } finally { hold.release.resolve(); }
      });
    });
    if (realPlyr) for (const action of ["passive", "Home", "ArrowRight", "0", "5", "click", "unrelated"]) {
      await run(`real Plyr direct progress ${action} then next episode`, async () => {
        const fixture = episodeFixture("tv");
        const id = "episode-1";
        const linked = action !== "Home" && action !== "passive";
        const progress = createPlaybackProgressService({
          getLibrary: () => ({ worksById: new Map() }),
          userState: { progress: { [id]: { position: 39, duration: 600 } } },
          userStateService: { save() {} }
        });
        const updates = [];
        const page = await open(true, `&mediaId=${id}&episodePosition=1${linked ? "&t=143" : ""}`, {
          waitForSource: false, beforeNavigate: async page => {
            await installEpisodeCatalog(page, fixture);
            await page.route("**/api/progress/episode-1", route => {
              const body = route.request().postDataJSON();
              updates.push(body);
              return route.fulfill({ json: { ok: true, progress: progress.saveVideoProgress(id, body) } });
            });
          }
        });
        try {
          await sourceIs(page, id);
          await page.waitForFunction(() => document.querySelector("#playerVideo")?.plyr?.ready);
          const next = page.getByRole("group", { name: "剧集切换" }).getByRole("button", { name: "下一集" });
          await next.waitFor();
          await page.evaluate(() => {
            HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("Synthetic autoplay denial", "NotAllowedError"));
            __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("timeupdate");
            __emitMedia("seeking"); __emitMedia("seeked");
          });
          await page.waitForFunction(() => document.querySelector("#playerVideo").dataset.playbackError?.includes("NotAllowedError"));
          const video = page.locator("#playerVideo");
          const seek = page.locator('[data-plyr="seek"]');
          assert.deepEqual(await video.evaluate(node => [node.currentTime, node.paused]), [linked ? 143 : 39, true]);
          const active = !["passive", "unrelated"].includes(action);
          if (!active) {
            progress.saveVideoProgress(id, { position: 218, duration: 600 });
            if (action === "unrelated") {
              await seek.press("ArrowUp");
              await seek.press("m");
            }
          } else if (action === "click") {
            const box = await seek.boundingBox();
            await page.mouse.click(box.x + box.width * 0.55, box.y + box.height / 2);
          } else await seek.press(action);
          const position = await video.evaluate(node => node.currentTime);
          if (active) {
            assert.equal(await video.evaluate(node => node.paused), true);
            if (action === "click") assert(Math.abs(position - 330) < 5);
            else assert.equal(position, { ArrowRight: 153, Home: 0, 0: 0, 5: 300 }[action]);
            assert.equal(await page.evaluate(() => __progressSends.length), 1, "a native Plyr seek must save the selected frame once");
            await page.waitForFunction(() => __playerProgressConfirmed());
            assert.equal(updates.length, 1);
            assert.equal(updates[0].position, position);
            assert.equal(updates[0].resetAtStart, position === 0 ? true : undefined);
          }
          await page.evaluate(() => {
            __emitMedia("seeking"); __emitMedia("seeked"); __emitMedia("timeupdate");
            window.dispatchEvent(new Event("beforeunload"));
          });
          assert.equal(await page.evaluate(() => __progressSends.length), active ? 1 : 0,
            "passive restoration, unrelated controls and settled seeks must not add progress writes");
          await next.click();
          await sourceIs(page, "episode-2");
          assert.equal(progress.getVideoProgress(id).position, active ? position : 218);
        } finally { await page.close(); }
      });
    }
    if (realPlyr) for (const playing of [true, false]) {
      await run(`real Plyr direct drag previews then seeks once while ${playing ? "playing" : "paused"}`, async () => {
        const page = await open();
        try {
          await page.evaluate(playing => {
            __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("timeupdate");
            if (!playing) __playerHostVideo().pause();
            __media.seeks.length = 0;
          }, playing);
          const seek = page.locator('[data-plyr="seek"]');
          const box = await seek.boundingBox();
          const move = (fraction, steps = 1) => page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2, { steps });
          const snapshot = () => page.evaluate(() => {
            const video = __playerHostVideo(), { display, inputs } = video.plyr.elements;
            return { time: video.currentTime, paused: video.paused, seeks: __media.seeks, saves: __progressSends.map(p => p.body.position),
              value: inputs.seek.value, label: display.currentTime.textContent, tooltip: display.seekTooltip.textContent,
              preview: Number(inputs.seek.getAttribute("aria-valuenow")) };
          });
          await move(0.15);
          await page.mouse.down();
          await move(0.82, 18);
          await move(0.64, 9);
          const drag = await snapshot();
          assert.deepEqual(drag.seeks, [], "dragging must not seek the decoder on every input");
          assert.deepEqual(drag.saves, []);
          assert.equal(drag.paused, true);
          assert.equal(drag.time, 31);
          assert(Math.abs(drag.preview - 384) < 3 && Math.abs(Number(drag.value) - 64) < 0.5);
          assert.equal(drag.label, drag.tooltip, "preview must match the precise time under the pointer");
          await page.evaluate(() => { __emitMedia("timeupdate"); __emitMedia("seeked"); });
          assert.deepEqual(await snapshot(), drag, "late events from pausing must not snap the preview back");
          await page.mouse.up();
          const result = await snapshot();
          assert.deepEqual(result.seeks, [drag.preview]);
          assert.deepEqual(result.saves, [drag.preview]);
          assert.equal(result.time, drag.preview);
          assert.equal(result.paused, !playing);
          await page.evaluate(() => __emitMedia("timeupdate"));
          assert.equal((await snapshot()).label, drag.label);
        } finally { await page.close(); }
      });
    }
    if (realPlyr) await run("real Plyr keyframes snap only pointer seeks and reject changed ranges", async () => {
      const context = await browser.newContext({ hasTouch: true });
      seekFixture = { data: syntheticKeyframeFile(), ranges: [] };
      try {
        const page = await open(true, "", { context, beforeNavigate: page => page.addInitScript(() => {
          window.__indexes = [];
          window.Worker = class extends Worker {
            constructor(...args) {
              super(...args);
              this.addEventListener("message", ({ data }) => __indexes.push(data?.length ?? null));
            }
          };
        }) });
        const ready = async expected => {
          await page.evaluate(() => {
            __emitMedia("loadedmetadata"); __emitMedia("loadeddata"); __emitMedia("canplay"); __emitMedia("timeupdate");
          });
          await page.waitForFunction(n => __indexes.length >= n, expected.length, { timeout: 5000 });
          assert.deepEqual(await page.evaluate(() => __indexes), expected);
        };
        const seek = page.locator('[data-plyr="seek"]');
        const time = () => page.evaluate(() => __playerHostVideo().currentTime);
        await ready([60]);
        assert.equal(await time(), 31, "resume stays precise");
        assert.equal(seekFixture.ranges.length, 2, "skip the payload between the first header and the tail index");
        assert.equal(seekFixture.ranges[1][0], 128 * 1024 + 8);
        const box = await seek.boundingBox(), x = f => box.x + box.width * f, y = box.y + box.height / 2;
        await page.mouse.click(x(0.64), y);
        const target = 300 + 2500 / 30 - 0.2;
        assert(Math.abs(await time() - target) < 0.002, "click uses presentation timestamps including the edit");
        assert.equal(await page.evaluate(() => __progressSends.at(-1).body.position), await time());
        const snapped = await time();
        await seek.press("ArrowRight");
        assert.equal(await time(), snapped + 10, "focused keyboard seek stays precise");
        await page.locator("#playerTimeJumpButton").click();
        const input = page.getByRole("dialog", { name: "跳到时间", exact: true }).getByLabel("播放位置", { exact: true });
        await input.fill("1:23.5"); await input.press("Enter");
        assert.equal(await time(), 83.5, "manual time input stays precise");
        await page.mouse.move(x(0.3), y);
        await page.mouse.down();
        await page.mouse.move(x(0.12), y, { steps: 6 });
        assert.equal(await time(), 83.5);
        await page.mouse.up();
        assert(Math.abs(await time() - 75) < 0.002, "drag can snap forward to the closer keyframe");
        await page.touchscreen.tap(x(0.17), y);
        assert(Math.abs(await time() - 100) < 0.002, "touch snaps to the nearest keyframe");
        for (const id of ["B", "C"]) {
          await choose(page, id); await sourceIs(page, id);
          await ready(id === "B" ? [60, null] : [60, null, null]);
          const next = await seek.boundingBox();
          await page.mouse.click(next.x + next.width * 0.64, next.y + next.height / 2);
          assert(Math.abs(await time() - target) > 0.1 && Math.abs(await time() - 384) < 3,
            "unusable index must fall back without reusing the previous file's times");
        }
      } finally { seekFixture = null; await context.close(); }
    });
    if (realPlyr) await run("real Plyr direct drag touch cancel and release at the end", async () => {
      const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 820 } });
      try {
        const page = await open(true, "", { context });
        await page.evaluate(() => {
          __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("timeupdate");
          __media.seeks.length = 0;
        });
        const box = await page.locator('[data-plyr="seek"]').boundingBox();
        const session = await context.newCDPSession(page);
        const touch = (type, fraction) => session.send("Input.dispatchTouchEvent", {
          type, touchPoints: fraction == null ? [] : [{ x: box.x + box.width * fraction, y: box.y + box.height / 2 }]
        });
        const state = () => page.evaluate(() => [__playerHostVideo().paused, __playerHostVideo().currentTime,
          __media.seeks, __progressSends.map(p => p.body.position), __playerHostVideo().plyr.elements.display.currentTime.textContent]);
        await touch("touchStart", 0.15);
        await touch("touchMove", 0.70);
        assert.deepEqual((await state()).slice(0, 4), [true, 31, [], []]);
        await touch("touchCancel");
        assert.deepEqual(await state(), [false, 31, [], [], "00:31"]);
        await touch("touchStart", 0.25);
        await touch("touchMove", 0.995);
        await touch("touchEnd");
        assert.deepEqual(await state(), [true, 600, [600], [600], "10:00"], "touching the end must not restart playback");
        await touch("touchStart", 0.18);
        await page.locator("#playerFileNext").evaluate(button => button.click());
        await sourceIs(page, "B");
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("timeupdate"); });
        await touch("touchMove", 0.62);
        await touch("touchEnd");
        assert.deepEqual((await state()).slice(0, 3), [false, 73, [600, 73]], "an old touch cannot seek the next file");
      } finally { await context.close(); }
    });
    if (realPlyr) await run("real Plyr direct drag cannot follow a file switch", async () => {
      const page = await open();
      try {
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("timeupdate"); });
        const box = await page.locator('[data-plyr="seek"]').boundingBox();
        await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
        await page.mouse.down();
        await page.locator("#playerFileNext").evaluate(button => button.click());
        await sourceIs(page, "B");
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("timeupdate"); __playerHostVideo().pause(); });
        await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2);
        await page.mouse.up();
        assert.deepEqual(await page.evaluate(() => [__playerHostVideo().paused, __media.seeks, __progressSends.map(p => p.body.position)]),
          [true, [31, 73], []], "a retired press cannot seek, save or resume the next file");
      } finally { await page.close(); }
    });
    if (realPlyr) await run("real Plyr YouTube-style playback chrome stays in sync", async () => {
      const page = await open();
      const remux = hold("B", info("B", { mode: "remux" }));
      const stage = page.locator(".player-stage");
      const controls = stage.locator(".plyr__controls");
      const speed = controls.locator("#playerPlaybackRate");
      const waitForChrome = visible => page.waitForFunction(expected => {
        const overlays = [document.querySelector(".player-page-header"), document.querySelector(".player-stage .plyr__controls")];
        return overlays.every(node => node && Number(getComputedStyle(node).opacity) === Number(expected));
      }, visible, { timeout: 5500 });
      const assertBottomLayout = async progressSelector => {
        const placement = await controls.evaluate((bar, progressSelector) => {
          const progress = bar.querySelector(progressSelector).getBoundingClientRect();
          const play = bar.querySelector('[data-plyr="play"]').getBoundingClientRect();
          const fullscreen = bar.querySelector('[data-plyr="fullscreen"]').getBoundingClientRect();
          const group = bar.querySelector("#playerBottomControls");
          const right = group.getBoundingClientRect();
          const tools = ["#playerSubtitles", "#playerPlaybackRate", "#toggleSidebarButton"];
          return {
            progressesAcrossBar: progress.width >= bar.clientWidth * 0.9 && progress.bottom <= play.top + 2,
            actionsOnRight: right.left >= play.right && fullscreen.right <= bar.getBoundingClientRect().right,
            toolsAreGrouped: tools.every(selector => group.querySelector(selector)?.getBoundingClientRect().width > 0)
          };
        }, progressSelector);
        assert.deepEqual(placement, { progressesAcrossBar: true, actionsOnRight: true, toolsAreGrouped: true });
      };
      try {
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __emitMedia("canplay"); });
        await assertBottomLayout(".plyr__progress__container");
        await page.evaluate(async () => { await document.querySelector("#playerVideo").play(); __emitMedia("playing"); });
        await waitForChrome(false);
        assert.equal(await speed.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return node === document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        }), false, "visually hidden controls must not capture pointer input");

        await stage.hover({ position: { x: 30, y: 100 } });
        await waitForChrome(true);
        await waitForChrome(false);
        await page.keyboard.press("Shift");
        await speed.focus();
        assert.equal(await speed.evaluate(node => node.matches(":focus-visible")), true);
        await waitForChrome(true);
        await speed.selectOption("1.5");
        assert.equal(await page.locator("#playerVideo").evaluate(node => node.playbackRate), 1.5);
        await speed.blur();
        await waitForChrome(false);
        await page.locator("#playerVideo").evaluate(video => video.pause());
        await waitForChrome(true);

        await choose(page, "B");
        await remux.requested;
        remux.release();
        await controls.locator("#playerSeekControl").waitFor({ state: "visible" });
        await assertBottomLayout("#playerSeekControl");
        await page.setViewportSize({ width: 320, height: 460 });
        await assertBottomLayout("#playerSeekControl");
        await controls.locator("#playerSubtitles summary").click();
        const subtitlePanel = controls.getByLabel("字幕设置", { exact: true });
        await subtitlePanel.waitFor();
        const panel = await subtitlePanel.boundingBox();
        assert.ok(panel.x >= 0 && panel.y >= 0 && panel.x + panel.width <= 320 && panel.y + panel.height <= 460,
          `the bottom subtitle panel must fit the narrow viewport, got ${JSON.stringify(panel)}`);
        await subtitlePanel.getByRole("button", { name: "重新读取" }).click();
      } finally {
        remux.release();
        await page.close();
      }
    });
    if (realPlyr) await run("real Plyr details float over the video at desktop and mobile widths", async () => {
      const page = await open();
      try {
        const stage = page.locator(".player-stage");
        const sidebar = page.locator("#playerSidebar");
        const toggle = page.locator("#toggleSidebarButton");
        const video = page.locator("#playerVideo");
        const subtitleButton = page.locator(".subtitle-controls > summary");
        assert.equal(await toggle.getAttribute("aria-expanded"), "true");
        assert.equal(await sidebar.evaluate(node => node.offsetParent === node.closest(".player-stage")), true);
        assert.equal(await stage.evaluate(node => node.clientWidth), 1264);
        const videoBounds = await video.boundingBox();
        await subtitleButton.click();
        assert.equal(await subtitleButton.evaluate(node => node.parentElement.open), true);
        await page.waitForFunction(() => document.getElementById("playerSidebar").inert);
        await toggle.click();
        assert.equal(await subtitleButton.evaluate(node => node.parentElement.open), false);
        await page.locator("#playerFiles button").first().focus();
        await page.keyboard.press("Escape");
        assert.equal(await toggle.getAttribute("aria-expanded"), "false");
        assert.equal(await toggle.evaluate(node => node === document.activeElement), true);
        assert.equal(await sidebar.evaluate(node => node.inert), true);
        assert.deepEqual(await video.boundingBox(), videoBounds, "closing details must keep the video geometry");

        await page.keyboard.press("f");
        await page.waitForFunction(() => document.fullscreenElement?.matches(".player-stage"));
        await page.keyboard.press("i");
        await sidebar.waitFor({ state: "visible" });
        assert.equal(await sidebar.evaluate(node => document.fullscreenElement.contains(node) && !node.inert), true);
        await toggle.click();
        await page.evaluate(() => document.exitFullscreen());

        await page.setViewportSize({ width: 320, height: 390 });
        await toggle.click();
        await page.waitForFunction(() => {
          const panel = document.getElementById("playerSidebar");
          const bounds = panel.getBoundingClientRect();
          return bounds.right <= innerWidth && bounds.bottom <= innerHeight && panel.scrollHeight > panel.clientHeight;
        });
        await page.locator("#playerShortcutsButton").click();
        await page.getByRole("dialog", { name: "播放快捷键" }).waitFor({ state: "visible" });
      } finally { await page.close(); }
    });
    if (realPlyr) await run("real Plyr startup overlaps the host module download", async () => {
      const starts = { controls: [], module: [] };
      let controlsReleasedAt = 0;
      const page = await open(true, "&videoId=B", { async beforeNavigate(page) {
        await page.route(url => ["/vendor/plyr/plyr.min.js", "/js/player-page.js"].includes(url.pathname), async route => {
          const asset = new URL(route.request().url()).pathname === "/js/player-page.js" ? "module" : "controls";
          starts[asset].push(performance.now());
          await new Promise(resolve => setTimeout(resolve, 300));
          if (asset === "controls") controlsReleasedAt = performance.now();
          await route.continue();
        });
      } });
      try {
        assert.equal(starts.controls.length, 1);
        assert.equal(starts.module.length, 1, "the import must reuse its preloaded player module");
        const firstRequestAt = Math.min(starts.controls[0], starts.module[0]);
        const elapsed = value => Math.round(value - firstRequestAt);
        console.log(`MEASURE standalone player cold asset starts: ${JSON.stringify({
          controlsMs: elapsed(starts.controls[0]), moduleMs: elapsed(starts.module[0]),
          controlsReleasedMs: elapsed(controlsReleasedAt), readyMs: elapsed(performance.now())
        })}`);
        assert(starts.module[0] < controlsReleasedAt, "player module must request while Plyr is still downloading");
        assert.equal(await page.locator("#playerFilePosition").textContent(), "2 / 3");
        assert.equal(await page.evaluate(() => document.querySelector("#playerVideo").plyr?.ready), true);
      } finally { await page.close(); }
    });

    await run("episode picker jumps across pages at phone width and keeps playback until selection", async () => {
      const fixture = episodeFixture("tv");
      const returnTo = "/tv?seriesKey=series-fixture&category=Synthetic%20region";
      const page = await open(true, `&mediaId=episode-240&episodePosition=240&returnTo=${encodeURIComponent(returnTo)}`, { waitForSource: false,
        beforeNavigate: async page => { await page.setViewportSize({ width: 320, height: 720 }); await installEpisodeCatalog(page, fixture); }
      });
      const nav = page.getByRole("group", { name: "剧集切换" });
      const trigger = nav.getByRole("button", { name: "选集", exact: true });
      const dialog = page.getByRole("dialog", { name: "选集", exact: true });
      const input = dialog.getByRole("searchbox");
      try {
        await sourceIs(page, "episode-240");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 240 / 242 集");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.waitForFunction(() => !document.querySelector("#playerVideo").paused);
        assert.equal(fixture.calls.filter(call => call.limit === 30).length, 0, "the picker must load only on demand");
        const historySize = await page.evaluate(() => history.length);
        await trigger.click();
        await dialog.getByRole("button", { name: /episode 240 正在播放/ }).waitFor();
        const box = await dialog.boundingBox();
        assert(box.x >= 0 && box.x + box.width <= 320);
        assert.equal(await dialog.locator('[aria-current="true"]').count(), 1);
        assert(await dialog.locator('[aria-current="true"]').evaluate(button => {
          const row = button.getBoundingClientRect(), viewport = button.closest("ul").getBoundingClientRect();
          return row.top >= viewport.top && row.bottom <= viewport.bottom;
        }));
        assert.equal(await dialog.getByRole("status").textContent(), "第 211–240 / 242 集");
        await dialog.getByRole("button", { name: /episode 240 正在播放/ }).click();
        assert.equal(await dialog.count(), 0);
        assert(await trigger.evaluate(button => button === document.activeElement));
        assert.equal(new URL(page.url()).searchParams.get("mediaId"), "episode-240");

        await trigger.click();
        await dialog.getByRole("button", { name: /episode 240 正在播放/ }).waitFor();
        await dialog.getByRole("button", { name: "下一页" }).press("Enter");
        await dialog.getByRole("button", { name: "241. Synthetic episode 241", exact: true }).waitFor();
        await dialog.getByRole("button", { name: "上一页" }).press("Enter");
        await dialog.getByRole("button", { name: /episode 240 正在播放/ }).waitFor();
        await input.fill("第 ２４２ 集");
        await input.press("Enter");
        const target = dialog.getByRole("button", { name: "242. Synthetic episode 242", exact: true });
        await target.waitFor();
        await page.waitForFunction(() => document.activeElement?.textContent === "242. Synthetic episode 242");
        assert.equal(await dialog.getByRole("status").textContent(), "第 241–242 / 242 集");
        assert.equal(await dialog.getByRole("button", { name: "下一页" }).isDisabled(), true);
        assert.deepEqual(fixture.calls.filter(call => call.limit === 30).map(call => [call.offset, call.query]),
          [[210, ""], [210, ""], [240, ""], [210, ""], [240, ""]]);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), false);
        await target.press("Enter");
        await page.waitForURL(url => url.searchParams.get("mediaId") === "episode-242");
        await sourceIs(page, "episode-242");
        assert.equal(new URL(page.url()).searchParams.get("episodePosition"), "242");
        assert.equal(new URL(page.url()).searchParams.get("returnTo"), returnTo);
        assert.equal(await page.evaluate(() => history.length), historySize);
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 39);
      } finally { await page.close(); }
    });

    for (const intent of ["untouched directory", "held first page", "unsubmitted draft", "submitted search", "selected page"]) await run(`episode picker during the initial position read preserves ${intent}`, async () => {
      const fixture = episodeFixture("tv");
      const positionRead = Promise.withResolvers(), release = Promise.withResolvers();
      const firstPage = Promise.withResolvers(), releaseFirstPage = Promise.withResolvers();
      fixture.revisionFor = async ({ limit, offset }) => {
        if (limit === 240) {
          positionRead.resolve();
          await release.promise;
        }
        if (intent === "held first page" && limit === 30 && offset === 0) {
          firstPage.resolve();
          await releaseFirstPage.promise;
        }
        return "revision-one";
      };
      const page = await open(true, "&mediaId=episode-87", { waitForSource: false,
        beforeNavigate: async page => {
          await installEpisodeCatalog(page, fixture);
          if (intent === "held first page") await page.addInitScript(() => {
            const fetchNormally = window.fetch.bind(window);
            window.fetch = (url, options) => {
              const address = new URL(String(url), location.href);
              if (address.pathname !== "/api/image-library/items" || address.searchParams.get("limit") !== "30"
                  || address.searchParams.get("offset") !== "0") return fetchNormally(url, options);
              const { signal, ...transport } = options;
              window.__obsoletePickerRead = signal;
              return fetchNormally(url, transport);
            };
          });
        } });
      const dialog = page.getByRole("dialog", { name: "选集", exact: true });
      const input = dialog.getByRole("searchbox");
      try {
        await positionRead.promise;
        await sourceIs(page, "episode-87");
        await page.getByRole("button", { name: "选集", exact: true }).click();
        if (intent === "held first page") await firstPage.promise;
        else await dialog.getByRole("button", { name: "1. Synthetic episode 1", exact: true }).waitFor();
        assert.equal(await input.evaluate(node => node === document.activeElement), true);
        let visible = "第 1–30 / 242 集";
        if (intent === "unsubmitted draft" || intent === "submitted search") await input.fill("Synthetic episode 204");
        if (intent === "submitted search") {
          await input.press("Enter");
          await dialog.getByRole("button", { name: "Synthetic episode 204", exact: true }).waitFor();
          visible = "匹配 1 集";
        }
        if (intent === "selected page") {
          await dialog.getByRole("button", { name: "下一页" }).press("Enter");
          await dialog.getByRole("button", { name: "31. Synthetic episode 31", exact: true }).waitFor();
          visible = "第 31–60 / 242 集";
        }

        release.resolve();
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 87 / 242 集");
        const offsets = () => fixture.calls.filter(call => call.limit === 30).map(call => [call.offset, call.query]);
        if (intent === "untouched directory" || intent === "held first page") {
          const current = dialog.getByRole("button", { name: /episode 87 正在播放/ });
          await current.waitFor({ timeout: 2500 });
          assert.deepEqual(offsets(), [[0, ""], [60, ""]]);
          assert.equal(await input.evaluate(node => node === document.activeElement), true, "centering the current episode does not steal focus");
          assert(await current.evaluate(button => {
            const row = button.getBoundingClientRect(), viewport = button.closest("ul").getBoundingClientRect();
            return row.top >= viewport.top && row.bottom <= viewport.bottom;
          }));
          if (intent === "held first page") {
            assert.equal(await page.evaluate(() => window.__obsoletePickerRead.aborted), true);
            const late = page.waitForResponse(response => new URL(response.url()).searchParams.get("limit") === "30");
            releaseFirstPage.resolve();
            await (await late).finished();
            await tick(page);
            assert.equal(await current.count(), 1, "an obsolete first-page response cannot replace the positioned picker");
          }
        } else {
          await tick(page);
          assert.equal(await dialog.getByRole("status").textContent(), visible);
          assert.equal(offsets().some(([offset]) => offset === 60), false, "an automatic lookup must not replace a newer picker action");
          if (intent.includes("draft") || intent.includes("search")) {
            assert.equal(await input.inputValue(), "Synthetic episode 204");
            assert.equal(await input.evaluate(node => node === document.activeElement), true);
          }
        }
        assert.equal(new URL(page.url()).searchParams.get("mediaId"), "episode-87", "directory reads alone cannot switch playback");
      } finally { release.resolve(); releaseFirstPage.resolve(); await page.close(); }
    });

    await run("episode picker keeps the last page available after a paging failure", async () => {
      const fixture = episodeFixture("tv");
      const pickerCalls = () => fixture.calls.filter(call => call.limit === 30);
      fixture.responseFor = call => call.limit === 30 && [2, 4].includes(pickerCalls().length)
        ? { status: 503, json: { error: "合成剧集读取失败" } } : null;
      const page = await open(true, "&mediaId=episode-240&episodePosition=240", { waitForSource: false,
        beforeNavigate: page => installEpisodeCatalog(page, fixture)
      });
      const dialog = page.getByRole("dialog", { name: "选集", exact: true });
      const retry = dialog.getByRole("button", { name: "重试", exact: true });
      try {
        await sourceIs(page, "episode-240");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 240 / 242 集");
        await page.getByRole("button", { name: "选集", exact: true }).click();
        const oldRow = dialog.getByRole("button", { name: "239. Synthetic episode 239", exact: true });
        await oldRow.waitFor();
        const oldHandle = await oldRow.elementHandle();
        await dialog.getByRole("button", { name: "下一页" }).click();
        await retry.waitFor();
        assert.equal(await dialog.getByRole("status").textContent(), "合成剧集读取失败");
        assert.equal(await oldHandle.evaluate(row => row.isConnected), true, "the last successful rows stay mounted after failure");

        await retry.click();
        const currentRow = dialog.getByRole("button", { name: "241. Synthetic episode 241", exact: true });
        await currentRow.waitFor();
        assert.equal(await oldRow.count(), 0);
        assert.equal(await retry.count(), 0);
        await dialog.getByRole("button", { name: "上一页" }).click();
        await retry.waitFor();
        await currentRow.click();
        await page.waitForURL(url => url.searchParams.get("mediaId") === "episode-241");
        await sourceIs(page, "episode-241");
        assert.deepEqual(pickerCalls().map(call => call.offset), [210, 240, 240, 210]);
      } finally { await page.close(); }
    });

    await run("episode picker shares a pending page and applies the latest ordinal intent", async () => {
      const fixture = episodeFixture("tv");
      const requested = Promise.withResolvers(), release = Promise.withResolvers(), releaseDuplicates = Promise.withResolvers();
      const staleRequested = Promise.withResolvers(), releaseStale = Promise.withResolvers();
      let sharedReads = 0;
      fixture.revisionFor = async ({ offset, limit }) => {
        if (limit !== 30) return;
        if (offset === 60) {
          if (++sharedReads === 1) { requested.resolve(); await release.promise; }
          else await releaseDuplicates.promise;
        } else if (offset === 120) { staleRequested.resolve(); await releaseStale.promise; }
      };
      const page = await open(true, "&mediaId=episode-240&episodePosition=240", { waitForSource: false,
        beforeNavigate: async page => {
          await installEpisodeCatalog(page, fixture);
          await page.addInitScript(() => {
            const fetch = window.fetch.bind(window);
            window.__ordinalPicker = { aborts: [], staleSettled: false };
            window.fetch = (url, init = {}) => {
              const params = new URL(url, location.href).searchParams;
              if (params.get("limit") !== "30") return fetch(url, init);
              const offset = Number(params.get("offset"));
              const { signal, ...options } = init;
              signal?.addEventListener("abort", () => __ordinalPicker.aborts.push(offset), { once: true });
              if (offset !== 120) return fetch(url, init);
              return fetch(url, options).then(async response => {
                await response.clone().arrayBuffer();
                __ordinalPicker.staleSettled = true;
                return response;
              });
            };
          });
        }
      });
      const dialog = page.getByRole("dialog", { name: "选集", exact: true });
      const input = dialog.getByRole("searchbox");
      const submit = async ordinal => { await input.fill(ordinal); await input.press("Enter"); };
      try {
        await sourceIs(page, "episode-240");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 240 / 242 集");
        await page.getByRole("button", { name: "选集", exact: true }).click();
        await dialog.getByRole("button", { name: /episode 240 正在播放/ }).waitFor();
        await submit("61"); await requested.promise;
        for (const ordinal of ["65", "68", "72", "80", "第 ８９ 集"]) { await submit(ordinal); await tick(page); }
        assert.equal(sharedReads, 1, "changing ordinals within one pending page must keep its single read");
        assert.deepEqual(await page.evaluate(() => __ordinalPicker.aborts), []);
        assert.equal(await dialog.getAttribute("aria-busy"), "true");
        release.resolve();
        await page.waitForFunction(() => document.activeElement?.textContent === "89. Synthetic episode 89");
        assert.equal(await dialog.getByRole("listitem").count(), 30);

        await submit("121"); await staleRequested.promise;
        await submit("151");
        await page.waitForFunction(() => document.activeElement?.textContent === "151. Synthetic episode 151");
        releaseStale.resolve();
        await page.waitForFunction(() => __ordinalPicker.staleSettled);
        await tick(page);
        assert.deepEqual(await page.evaluate(() => __ordinalPicker.aborts), [120]);
        assert.equal(await dialog.getByRole("status").textContent(), "第 151–180 / 242 集");
        assert.equal(await dialog.getByRole("button", { name: "121. Synthetic episode 121", exact: true }).count(), 0);
        assert.equal(new URL(page.url()).searchParams.get("mediaId"), "episode-240");
        await sourceIs(page, "episode-240");
      } finally {
        for (const gate of [release, releaseDuplicates, releaseStale]) gate.resolve();
        await page.close();
      }
    });
    await run("episode picker searches anime titles, rejects wrong responses and preserves the latest query", async () => {
      const fixture = episodeFixture("anime");
      fixture.episodes[4].title = "Obsolete Special";
      fixture.episodes[204].title = "S02E17 The Ark";
      for (let index = 40; index < 75; index++) fixture.episodes[index].title = `Bonus episode ${index + 1}`;
      const pending = Promise.withResolvers(), release = Promise.withResolvers();
      const pendingClose = Promise.withResolvers(), releaseClose = Promise.withResolvers();
      fixture.revisionFor = async ({ query }) => {
        if (query === "Obsolete") { pending.resolve(); await release.promise; }
        if (query === "Close now") { pendingClose.resolve(); await releaseClose.promise; }
      };
      let freshCount = 0;
      fixture.responseFor = (call, data) => call.query === "S02E17" && ++freshCount === 1 ? { json: { ...data, query: "ignored" } } : null;
      const page = await open(true, "&mediaId=episode-10&episodePosition=10", { waitForSource: false,
        beforeNavigate: async page => {
          await installEpisodeCatalog(page, fixture);
          await page.addInitScript(() => {
            const fetch = window.fetch.bind(window);
            window.__pickerQueries = [];
            window.fetch = (url, init = {}) => {
              if (!String(url).startsWith("/api/image-library/items?") || !String(url).includes("q=")) return fetch(url, init);
              const { signal, ...options } = init;
              return fetch(url, options).then(async response => {
                await response.clone().arrayBuffer();
                __pickerQueries.push({ query: new URL(url, location.href).searchParams.get("q"), aborted: signal.aborted });
                return response;
              });
            };
          });
        }
      });
      const trigger = page.getByRole("button", { name: "选集", exact: true });
      const dialog = page.getByRole("dialog", { name: "选集", exact: true });
      const input = dialog.getByRole("searchbox");
      try {
        await sourceIs(page, "episode-10");
        await trigger.click();
        await input.dispatchEvent("compositionstart");
        await input.fill("Bonus"); await input.press("Enter");
        assert.equal(fixture.calls.filter(call => call.query === "Bonus").length, 0);
        await input.dispatchEvent("compositionend"); await input.press("Enter");
        await dialog.getByRole("button", { name: "Bonus episode 41", exact: true }).waitFor();
        assert.equal(await dialog.getByRole("status").textContent(), "匹配 35 集 · 第 1–30 条");
        await dialog.getByRole("button", { name: "下一页" }).press("Enter");
        await dialog.getByRole("button", { name: "Bonus episode 75", exact: true }).waitFor();
        assert.equal(await dialog.getByRole("status").textContent(), "匹配 35 集 · 第 31–35 条");
        assert.deepEqual(fixture.calls.filter(call => call.query === "Bonus").map(call => call.offset), [0, 30]);
        await input.fill("Obsolete"); await input.press("Enter"); await pending.promise;
        await input.fill("S02E17"); await input.press("Enter");
        await dialog.getByRole("button", { name: "重试" }).waitFor();
        assert.equal(await dialog.getByRole("listitem").count(), 0);
        await dialog.getByRole("button", { name: "重试" }).press("Enter");
        const target = dialog.getByRole("button", { name: "S02E17 The Ark", exact: true });
        await target.waitFor();
        release.resolve();
        await page.waitForFunction(() => __pickerQueries.some(entry => entry.query === "Obsolete" && entry.aborted));
        assert.equal(await dialog.getByRole("status").textContent(), "匹配 1 集");
        assert.equal(await dialog.getByText("Obsolete Special", { exact: true }).count(), 0);
        assert(fixture.calls.every(call => call.kind === "anime" && call.seriesKey === "series-fixture" && call.category === "Synthetic region"));
        await input.fill("Close now"); await input.press("Enter"); await pendingClose.promise;
        await input.press("Escape");
        releaseClose.resolve();
        await page.waitForFunction(() => __pickerQueries.some(entry => entry.query === "Close now" && entry.aborted));
        assert.equal(await dialog.count(), 0);
        assert(await trigger.evaluate(button => button === document.activeElement));
        await trigger.click();
        await input.fill("S02E17"); await input.press("Enter"); await target.waitFor();
        await target.click();
        await page.waitForURL(url => url.searchParams.get("mediaId") === "episode-205");
        assert.equal(new URL(page.url()).searchParams.has("episodePosition"), false, "a filtered row must not be used as a directory ordinal");
        await sourceIs(page, "episode-205");
      } finally { release.resolve(); releaseClose.resolve(); await page.close(); }
    });

    await run("series episodes load independently, cross a directory boundary and keep one Back route", async () => {
      const fixture = episodeFixture("tv");
      const first = Promise.withResolvers(), release = Promise.withResolvers();
      fixture.revisionFor = async () => { if (fixture.calls.length === 1) { first.resolve(); await release.promise; } };
      const returnTo = "/tv?seriesKey=series-fixture&category=Synthetic%20region";
      const page = await open(true, `&mediaId=episode-240&returnTo=${encodeURIComponent(returnTo)}`, { waitForSource: false,
        beforeNavigate: async page => {
          await page.setViewportSize({ width: 320, height: 720 });
          await installEpisodeCatalog(page, fixture);
          await page.route(/\/tv\?/, route => route.fulfill({ contentType: "text/html", body: "<title>Synthetic series list</title>" }));
        }
      });
      const nav = page.getByRole("group", { name: "剧集切换" });
      const status = nav.getByRole("status");
      const previous = nav.getByRole("button", { name: "上一集" });
      const next = nav.getByRole("button", { name: "下一集" });
      try {
        await first.promise;
        await sourceIs(page, "episode-240");
        assert.equal(await next.isDisabled(), true);
        assert.equal(await status.textContent(), "正在读取集数…");
        release.resolve();
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 240 / 242 集");
        assert.deepEqual(fixture.calls.map(({ offset, limit }) => [offset, limit]), [[0, 240], [240, 1]]);
        assert(fixture.calls.every(call => call.mode === "tv" && call.category === "Synthetic region" && call.sort === "title"));
        assert.match(await previous.getAttribute("title"), /episode 239/);
        assert.match(await next.getAttribute("title"), /episode 241/);
        const rect = await nav.boundingBox();
        assert(rect.x >= 0 && rect.x + rect.width <= 320);
        const historySize = await page.evaluate(() => history.length);
        await next.click();
        await page.waitForURL(url => url.searchParams.get("mediaId") === "episode-241");
        await sourceIs(page, "episode-241");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 241 / 242 集");
        assert.equal(new URL(page.url()).searchParams.get("returnTo"), returnTo);
        assert.equal(new URL(page.url()).searchParams.get("episodePosition"), "241");
        assert.equal(await page.evaluate(() => history.length), historySize);
        assert.deepEqual(fixture.calls.map(({ offset, limit }) => [offset, limit]), [[0, 240], [240, 1], [238, 3], [239, 3]]);
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 39);
        await next.click();
        await page.waitForURL(url => url.searchParams.get("mediaId") === "episode-242");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 242 / 242 集");
        assert.equal(await next.isDisabled(), true);
        await page.locator("#backButton").evaluate(button => button.click());
        await page.waitForURL(url => url.pathname === "/tv" && url.searchParams.get("category") === "Synthetic region");
      } finally { release.resolve(); await page.close(); }
    });
    await run("series episodes retry an inconsistent anime directory and recover from a stale position", async () => {
      const fixture = episodeFixture("anime");
      fixture.revisionFor = ({ offset }) => offset === 240 || fixture.calls.length >= 4 ? "revision-two" : "revision-one";
      const page = await open(true, "&mediaId=episode-240&episodePosition=237", { waitForSource: false,
        beforeNavigate: async page => {
          await installEpisodeCatalog(page, fixture);
          await page.route(/\/media\?/, route => route.fulfill({ contentType: "text/html", body: "<title>Synthetic anime list</title>" }));
        }
      });
      const nav = page.getByRole("group", { name: "剧集切换" });
      const retry = nav.getByRole("button", { name: "重试" });
      try {
        await sourceIs(page, "episode-240");
        await retry.waitFor();
        assert.equal(await nav.getByRole("status").textContent(), "剧集目录已变化，请重试。");
        assert.equal(await nav.getByRole("button", { name: "下一集" }).isDisabled(), true);
        assert.deepEqual(fixture.calls.map(({ offset, limit }) => [offset, limit]), [[235, 3], [0, 240], [240, 1]]);
        await retry.press("Enter");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 240 / 242 集");
        assert(fixture.calls.every(call => call.mode === "media" && call.kind === "anime" && call.seriesKey === "series-fixture"));
        await page.waitForFunction(() => document.activeElement?.dataset.episodeStep === "next");
        await page.locator("#backButton").evaluate(button => button.click());
        await page.waitForURL(url => url.pathname === "/media" && url.searchParams.get("kind") === "anime"
          && url.searchParams.get("seriesKey") === "series-fixture");
      } finally { await page.close(); }
    });
    await run("series episodes recheck a next episode after the directory inserts a new neighbor", async () => {
      const fixture = episodeFixture("tv");
      const page = await open(true, "&mediaId=episode-240&episodePosition=240", { waitForSource: false,
        beforeNavigate: page => installEpisodeCatalog(page, fixture)
      });
      const nav = page.getByRole("group", { name: "剧集切换" });
      const next = nav.getByRole("button", { name: "下一集" });
      try {
        await sourceIs(page, "episode-240");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 240 / 242 集");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.waitForFunction(() => !document.querySelector("#playerVideo").paused);
        assert.match(await next.getAttribute("title"), /episode 241/u);
        fixture.episodes.splice(240, 0, { ...fixture.episodes[240], id: "episode-999", title: "Synthetic inserted episode", progress: null });
        fixture.revisionFor = () => "revision-two";
        await next.press("Enter");
        await page.waitForFunction(() => new URL(location.href).searchParams.get("mediaId") !== "episode-240"
          || document.querySelector("[data-episode-step='next']")?.title.includes("Synthetic inserted episode"));
        assert.equal(new URL(page.url()).searchParams.get("mediaId"), "episode-240", "a stale Next click must stay on the current episode");
        await sourceIs(page, "episode-240");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), false);
        assert.match(await nav.getByRole("status").textContent(), /目录已更新/u);
        assert.equal(await next.evaluate(button => button === document.activeElement), true);
        await next.press("Enter");
        await page.waitForURL(url => url.searchParams.get("mediaId") === "episode-999");
        await sourceIs(page, "episode-999");
        assert.equal(new URL(page.url()).searchParams.get("episodePosition"), "241");
      } finally { await page.close(); }
    });
    await run("series episodes recover from a failed adjacent episode check without interrupting playback", async () => {
      const fixture = episodeFixture("anime");
      const arrived = Promise.withResolvers(), release = Promise.withResolvers();
      fixture.responseFor = async () => {
        if (fixture.calls.length !== 2) return null;
        arrived.resolve();
        await release.promise;
        return { status: 503, json: { error: "合成核对失败" } };
      };
      const page = await open(true, "&mediaId=episode-240&episodePosition=240", { waitForSource: false,
        beforeNavigate: page => installEpisodeCatalog(page, fixture)
      });
      const nav = page.getByRole("group", { name: "剧集切换" });
      const previous = nav.getByRole("button", { name: "上一集" });
      const retry = nav.getByRole("button", { name: "重试" });
      const picker = nav.getByRole("button", { name: "选集" });
      try {
        await sourceIs(page, "episode-240");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 240 / 242 集");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.waitForFunction(() => !document.querySelector("#playerVideo").paused);
        await previous.press("Enter");
        await arrived.promise;
        assert.equal(await nav.getAttribute("aria-busy"), "true");
        assert(await previous.isDisabled());
        assert(await nav.getByRole("button", { name: "下一集" }).isDisabled());
        assert(await picker.isDisabled());
        release.resolve();
        await retry.waitFor();
        assert(!(await picker.isDisabled()));
        assert.equal(await nav.getByRole("status").textContent(), "合成核对失败");
        assert.equal(await retry.evaluate(button => button === document.activeElement), true);
        assert.equal(new URL(page.url()).searchParams.get("mediaId"), "episode-240");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), false);
        await retry.press("Enter");
        await page.waitForFunction(() => document.querySelector("[data-episode-status]")?.textContent === "第 240 / 242 集");
        await previous.press("Enter");
        await page.waitForURL(url => url.searchParams.get("mediaId") === "episode-239");
        await sourceIs(page, "episode-239");
        assert.equal(new URL(page.url()).searchParams.get("episodePosition"), "239");
      } finally { release.resolve(); await page.close(); }
    });
    await run("series episodes ignore a directory response retired by pagehide", async () => {
      const fixture = episodeFixture("tv");
      const first = Promise.withResolvers(), release = Promise.withResolvers();
      fixture.revisionFor = async () => {
        if (fixture.calls.length !== 1) return "revision-two";
        first.resolve();
        await release.promise;
        return "revision-one";
      };
      const page = await open(true, "&mediaId=episode-10", { waitForSource: false,
        beforeNavigate: async page => {
          await installEpisodeCatalog(page, fixture);
          await page.addInitScript(() => {
            const fetch = window.fetch.bind(window);
            window.__episodeSignals = [];
            window.__episodeReceipts = 0;
            window.fetch = (url, options = {}) => {
              if (!String(url).startsWith("/api/image-library/items?")) return fetch(url, options);
              const { signal, ...rest } = options;
              __episodeSignals.push(signal);
              return fetch(url, rest).then(async response => {
                await response.clone().arrayBuffer();
                __episodeReceipts += 1;
                return response;
              });
            };
          });
        }
      });
      const next = page.getByRole("button", { name: "下一集" });
      try {
        await first.promise;
        await sourceIs(page, "episode-10");
        fixture.episodes[10] = { ...fixture.episodes[10], title: "Current snapshot episode" };
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await page.waitForFunction(() => document.querySelector("[data-episode-step='next']")?.title.includes("Current snapshot episode"));
        assert.equal(await page.evaluate(() => __episodeSignals[0].aborted && !__episodeSignals[1].aborted), true);
        release.resolve();
        await page.waitForFunction(() => __episodeReceipts === 2);
        await tick(page);
        assert.match(await next.getAttribute("title"), /Current snapshot episode/);
        assert.equal(fixture.calls.length, 2);
      } finally { release.resolve(); await page.close(); }
    });
    await run("adjacent files navigate from the collapsed player with bounded native controls", async () => {
      const page = await open();
      try {
        await page.setViewportSize({ width: 320, height: 820 });
        assert.equal(await page.locator("#playerFileNavigation").count(), 1, "the standalone player must expose adjacent-file controls outside its sidebar");
        if (await page.locator("#toggleSidebarButton").getAttribute("aria-expanded") === "true") await page.locator("#toggleSidebarButton").click();
        const previous = page.locator("#playerFilePrevious"), next = page.locator("#playerFileNext");
        assert.equal(await previous.getAttribute("aria-disabled"), "true");
        await page.evaluate(() => { __emitMedia("loadedmetadata"); document.querySelector("#playerVideo").currentTime = 185; });
        await next.click();
        assert.equal(await page.locator("#playerFilePosition").textContent(), "2 / 3", "next-file action must select the following file synchronously");
        await sourceIs(page, "B"); await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 73);
        assert.equal(await page.evaluate(() => __progressSends.some(write => write.path.endsWith("/A") && write.body.position === 185)), true, "file navigation must flush the departing file's progress");
        assert.equal(await next.evaluate(button => document.activeElement === button), true);
        const boxes = await page.locator("#playerFileNavigation button").evaluateAll(buttons => buttons.map(button => { const box = button.getBoundingClientRect(); return [box.left >= 0 && box.right <= innerWidth, box.width >= 44 && box.height >= 44]; }));
        assert.deepEqual(boxes, [[true, true], [true, true]], "320px adjacent-file buttons must remain usable outside the hidden sidebar");
        await page.waitForFunction(() => document.querySelector("#playerSidebar").getBoundingClientRect().left >= innerWidth);
        await page.screenshot({ path: path.join(process.env.TEMP, "fanhao-player-adjacent-320.png") });
        await next.click(); await sourceIs(page, "C");
        assert.equal(await next.getAttribute("aria-disabled"), "true");
        assert.equal(await next.evaluate(button => document.activeElement === button), true, "a final-file boundary must retain keyboard focus");
        const reads = await page.evaluate(() => __readSignals.length);
        await page.evaluate(() => { __emitMedia("loadedmetadata"); const video = document.querySelector("#playerVideo"); video.muted = true; video.dataset.autoplayMuted = "1"; });
        await page.keyboard.press("Space"); await tick(page);
        assert.equal(await page.evaluate(() => __readSignals.length), reads, "the last file must not wrap to the first file");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.muted), true, "an unavailable adjacent-file action must not restore autoplay audio");
        await previous.click(); await sourceIs(page, "B");
        await previous.click(); await sourceIs(page, "A");
        assert.equal(await previous.getAttribute("aria-disabled"), "true");
        await page.keyboard.press("Space"); await tick(page);
        assert.equal(await page.locator("#playerFilePosition").textContent(), "1 / 3");
        await page.evaluate(() => { __refreshPlayerFilesForFixture({ remove: "B" }); __refreshPlayerFilesForFixture({ remove: "C" }); });
        assert.equal(await page.locator("#playerFileNavigation").evaluate(group => group.hidden), true, "single-file works do not need file navigation controls");
      } finally { await page.close(); }
    });
    await run("adjacent files replace a pending gallery file without accepting its late response", async () => {
      const page = await open(true, "&mediaId=media-fixture"); const pending = hold("B");
      try {
        await page.locator("#playerFileNext").click(); await pending.requested;
        await page.locator("#playerFileNext").click(); await sourceIs(page, "C");
        pending.release(); await page.waitForFunction(() => __readFinished.some(path => path.includes("/playinfo/B"))); await tick(page);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.src.endsWith("/synthetic/C")), true, "late preparation of the previous adjacent file must not replace the newer selection");
        assert.equal(await page.locator("#playerFilePosition").textContent(), "3 / 3");
        assert.equal(await page.locator(".player-file-button[aria-current='true']").textContent(), "Video C");
      } finally { pending.release(); await page.close(); }
    });
    await run("adjacent files use refreshed disk descriptors and current membership", async () => {
      const page = await open(true, "&diskDrive=C%3A&diskPath=fixture%2FA.mp4");
      try {
        await page.evaluate(() => __refreshPlayerFilesForFixture());
        await page.locator("#playerFileNext").click(); await sourceIs(page, "B"); await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 166, "adjacent navigation must use the latest descriptor and saved position");
        await page.locator("#playerFilePrevious").click(); await sourceIs(page, "A");
        await page.evaluate(() => __refreshPlayerFilesForFixture({ remove: "B", replaceOwner: true }));
        await page.locator("#playerFileNext").click(); await sourceIs(page, "C");
        assert.equal(await page.locator("#playerFilePosition").textContent(), "2 / 2", "removed files must not remain in adjacent navigation");
      } finally { await page.close(); }
    });
    await run("adjacent files autoplay is opt-in and skips duplicate identities without resetting earlier progress", async () => {
      const original = work.videos;
      work.videos = [original[0], { ...original[0], name: "Alternate A" }, ...original.slice(1)];
      const page = await open();
      try {
        await page.setViewportSize({ width: 320, height: 740 });
        const option = page.getByRole("checkbox", { name: "播完自动播放下一个文件" });
        assert.equal(await option.evaluate(input => {
          const rect = input.closest("label").getBoundingClientRect();
          return rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth;
        }), true, "the autoplay toggle has a reachable narrow-screen touch target");
        const end = async (seek = false) => page.evaluate(seek => {
          const video = document.querySelector("#playerVideo");
          video.currentTime = video.duration;
          if (seek) __emitMedia("seeking");
          __emitMedia("ended");
        }, seek);
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await option.isChecked(), false);
        await end();
        assert.equal(await page.evaluate(() => __readSignals.length), 1, "default playback stops at the end of the selected file");
        await page.evaluate(() => {
          const video = document.querySelector("#playerVideo");
          video.currentTime = 500;
          video.muted = true;
          video.dataset.autoplayMuted = "1";
        });
        const plays = await page.evaluate(() => __media.plays.length);
        await option.check();
        await page.getByRole("checkbox", { name: "按当前时间切换" }).check();
        assert.equal(await page.evaluate(() => __media.plays.length), plays, "setting autoplay does not start or unmute the current video");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.muted), true);
        await end(true);
        assert.equal(await page.evaluate(() => __readSignals.length), 1, "seeking to the end must not autoplay the next file");
        await page.evaluate(() => {
          document.querySelector("#playerVideo").currentTime = 590;
          __emitMedia("seeking");
        });
        await end();
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 0, "the following file starts from its beginning");
        assert.equal(await page.locator("#playerFilePosition").textContent(), "3 / 4");
        assert.equal(await page.evaluate(() => __progressSends.some(write => write.path.endsWith("/A") && write.body.position === 600)), true);
        await end();
        await sourceIs(page, "C");
        assert.equal(await page.evaluate(() => __progressSends.filter(write => write.path.endsWith("/B") && write.body.position === 600).length),
          1, "switching on completion must save the previous file only once");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await end();
        assert.equal(await page.evaluate(() => __readSignals.length), 3, "autoplay stops at the end of the file list");
        assert.equal(await page.evaluate(() => __progressSends.filter(write => write.path.endsWith("/C") && write.body.position === 600).length),
          1, "the final file must also be saved immediately");
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"));
        const sidebar = page.locator("#toggleSidebarButton");
        if (await sidebar.getAttribute("aria-expanded") === "false") await sidebar.click();
        await option.waitFor();
        assert.equal(await option.isChecked(), true, "the opt-in setting persists in this browser");
      } finally { work.videos = original; await page.close(); }
    });
    await run("adjacent files autoplay rejects a truncated stream and a duplicate ended event while the next file loads", async () => {
      const remux = hold("B", info("B", { mode: "remux" }));
      const page = await open(true, "", { waitForSource: true });
      let next;
      try {
        await page.getByRole("checkbox", { name: "播完自动播放下一个文件" }).check();
        await choose(page, "B");
        await remux.requested;
        remux.release();
        await page.waitForFunction(() => document.querySelector("#playerVideo")?.src.endsWith("/synthetic/B?t=73"));
        await page.evaluate(() => {
          __media.duration = 80;
          __emitMedia("loadedmetadata");
          document.querySelector("#playerVideo").currentTime = 80;
          __emitMedia("ended");
        });
        assert.equal(await page.evaluate(() => __readSignals.length), 2, "a stream ending far before the reported full duration must stay on that file");
        assert.equal(await page.evaluate(() => __progressSends.some(write => write.path.endsWith("/B"))), false,
          "a truncated stream must not issue a completion save");
        next = hold("C", info("C"));
        const nextRequest = page.waitForRequest(request => new URL(request.url()).pathname === "/api/playinfo/C", { timeout: 5000 });
        await page.evaluate(() => {
          __media.duration = 527;
          document.querySelector("#playerVideo").currentTime = 527;
          __emitMedia("ended");
        });
        await nextRequest;
        await next.requested;
        await page.evaluate(() => __emitMedia("ended"));
        assert.equal(await page.evaluate(() => __readSignals.length), 3, "the retiring file cannot start a second read");
        next.release();
        await sourceIs(page, "C");
      } finally { remux.release(); next?.release(); await page.close(); }
    });
    await run("file list switching retains 1000 native rows and keyboard focus", async () => {
      const original = work.videos;
      work.videos = [...original, ...Array.from({ length: 997 }, (_, index) => ({ id: `extra-${index}`, name: `Extra file ${index}`, ext: ".mp4", playable: true }))];
      const page = await open();
      try {
        await probeFileList(page);
        await measureFileSelection(page);
        const button = page.locator(".player-file-button").filter({ hasText: "Video B" });
        await button.focus(); await page.keyboard.press("Enter"); await sourceIs(page, "B"); await tick(page);
        const measured = await page.evaluate(() => ({ retained: __fileRows.filter(row => row.isConnected).length, added: __fileAddedElements,
          focus: document.activeElement === __fileRows[1], blurs: __fileBlurs, selection: __fileSelectionProfile }));
        console.log(`MEASURE file list ${realPlyr ? "bundled Plyr" : "controlled UI"}: ${JSON.stringify(measured)}`);
        assert.equal(measured.retained, 1000, "choosing one file must preserve all 1000 existing file rows");
        assert.deepEqual([measured.added, measured.focus, measured.blurs], [0, true, 0], "file switching must retain its native button focus without rebuilding or transient blur");
        assert.deepEqual([measured.selection.classes, measured.selection.metadata], [2, 0], "file switching must update only the outgoing and incoming rows without rereading file metadata");
        assert.equal(await button.getAttribute("aria-current"), "true", "the selected file must be exposed as the current item");
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(".player-file-button").filter({ hasText: "Video C" }).evaluate(button => document.activeElement === button), true, "Tab must continue from the chosen file to its next row");
        await page.keyboard.press("Enter"); await sourceIs(page, "C");
        assert.equal(await button.getAttribute("aria-current"), null);
        assert.equal(await page.locator(".player-file-button[aria-current='true']").textContent(), "Video C");
      } finally { work.videos = original; await page.close(); }
    });
    await run("file list search finds late paths without disturbing playback and locates the current row", async () => {
      const original = work.videos;
      const target = { ...original[1], name: "VOL-600 第 18 话.mkv", relativePath: "档案\\Series\\S2\\VOL-600.mkv",
        jasna: { version: "0.13.1", model: "alpha2", steps: 4, cq: 28, largeCanvas: false } };
      work.videos = [original[0], ...Array.from({ length: 997 }, (_, index) => ({ id: `extra-${index}`, name: `Extra file ${index}` })), target, original[2]];
      const page = await open();
      try {
        await page.setViewportSize({ width: 320, height: 740 });
        await probeFileList(page);
        const input = page.getByRole("searchbox", { name: "搜索视频文件" });
        assert.equal(await input.evaluate(node => {
          const box = node.getBoundingClientRect();
          return box.height >= 44 && box.left >= 0 && box.right <= innerWidth;
        }), true, "the file search remains reachable on a narrow player");
        const status = page.locator("#playerFileSearchCount");
        const visible = page.locator("#playerFiles .player-file-button:visible");
        const snapshot = () => page.evaluate(() => {
          const video = document.querySelector("#playerVideo");
          return { src: video.src, time: video.currentTime, muted: video.muted, paused: video.paused, reads: __readSignals.length, plays: __media.plays.length };
        });
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.pause();
          video.currentTime = 58;
          video.muted = true;
          video.dataset.autoplayMuted = "1";
        });
        const before = await snapshot();
        await input.fill("Jasna 0.13.1");
        assert.deepEqual(await visible.locator("strong").allTextContents(), [target.name]);
        await input.fill("s2 ６００");
        assert.equal(await status.textContent(), "1 / 1000 个文件");
        assert.deepEqual(await visible.locator("strong").allTextContents(), [target.name]);
        await input.evaluate(node => {
          node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          node.value = "拼音候选";
          node.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
        });
        assert.equal(await visible.count(), 1, "an uncommitted IME draft leaves the previous match visible");
        await input.evaluate(node => {
          node.value = "SERIES\\S2 600";
          node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        });
        await input.press("ArrowDown");
        assert.equal(await visible.first().evaluate(node => node === document.activeElement), true);
        assert.deepEqual(await snapshot(), before, "typing and focusing a search match keep the active video, time and mute intent");
        await page.keyboard.press("Enter");
        await sourceIs(page, "B");
        assert.equal(await page.locator("#playerFilePosition").textContent(), "999 / 1000");
        assert.match(await page.locator("#playerJasna summary").textContent(), /Alpha 2 · 4 步 · CQ 28/);
        assert.equal(await page.evaluate(() => __fileRows.every(row => row.isConnected) && __fileAddedElements === 0), true);
        await page.locator("#playerFileNext").click();
        await sourceIs(page, "C");
        assert.equal(await page.locator("#playerJasna").isHidden(), true);
        assert.equal(await visible.first().locator("strong").textContent(), target.name, "adjacent playback still follows the full list");
        await page.evaluate(() => __refreshPlayerFilesForFixture({ remove: "B", replaceOwner: true }));
        assert.equal(await input.inputValue(), "SERIES\\S2 600");
        assert.equal(await status.textContent(), "没有匹配的文件");
        const reads = await page.evaluate(() => __readSignals.length);
        await page.getByRole("button", { name: "定位当前" }).click();
        assert.equal(await input.inputValue(), "");
        const current = page.locator("#playerFiles [aria-current='true']");
        assert.equal(await current.locator("strong").textContent(), "Video C");
        assert.equal(await current.evaluate(row => {
          const box = row.getBoundingClientRect();
          const tool = document.querySelector("#playerFilesTools").getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return row === document.activeElement && box.top >= tool.bottom && row.contains(hit);
        }), true, "the located file is focused and visible below the sticky toolbar");
        assert.equal(await page.evaluate(() => __readSignals.length), reads, "locating the current file does not restart playback");
      } finally { work.videos = original; await page.close(); }
    });
    await run("file list duplicate IDs keep their shared selection and first position", async () => {
      const original = work.videos;
      work.videos = [original[0], original[1], { ...original[1], name: "Alternate B" }, original[2]];
      const page = await open();
      try {
        await choose(page, "B"); await sourceIs(page, "B");
        const currentRows = page.locator(".player-file-button[aria-current='true'] strong");
        assert.deepEqual(await currentRows.allTextContents(), ["Video B", "Alternate B"]);
        assert.equal(await page.locator("#playerFilePosition").textContent(), "2 / 4");
        await choose(page, "C"); await sourceIs(page, "C");
        assert.deepEqual(await currentRows.allTextContents(), ["Video C"]);
        assert.equal(await page.locator("#playerFilePosition").textContent(), "4 / 4");
      } finally { work.videos = original; await page.close(); }
    });
    await run("file list pending keyboard selection keeps the latest file owner", async () => {
      const page = await open(), pending = hold("B", info("B"));
      try {
        await probeFileList(page); await page.locator(".player-file-button").filter({ hasText: "Video B" }).focus();
        await page.keyboard.press("Enter"); await pending.requested;
        assert.equal(await page.evaluate(() => document.activeElement === __fileRows[1]), true, "a pending file selection must keep the current file-list button focused");
        await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); await sourceIs(page, "C");
        pending.release(); await page.waitForFunction(() => __readFinished.some(path => path.endsWith("/B"))); await tick(page);
        assert.equal(await page.evaluate(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/C")), true);
        assert.equal(await page.locator(".player-file-button").filter({ hasText: "Video C" }).getAttribute("aria-current"), "true");
      } finally { pending.release(); await page.close(); }
    });
    await run("file list synchronized switching preserves the time, playback intent and unwatched progress", async () => {
      const page = await open();
      try {
        const option = page.getByRole("checkbox", { name: "按当前时间切换" });
        const video = page.locator("#playerVideo");
        const snapshot = () => video.evaluate(node => [node.currentTime, node.paused]);
        const ready = () => page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.setViewportSize({ width: 320, height: 740 });
        assert.equal(await option.evaluate(input => {
          const rect = input.closest("label").getBoundingClientRect();
          return rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth;
        }), true, "synchronized switching has a reachable phone-width touch target");
        assert.equal(await option.isChecked(), false);
        await ready();
        await choose(page, "B"); await sourceIs(page, "B"); await ready();
        assert.deepEqual(await snapshot(), [73, false], "normal file switching still uses the target resume position");
        await video.evaluate(node => { node.currentTime = 137.25; });
        await option.check();
        await page.locator("#playerFilePrevious").click(); await sourceIs(page, "A"); await ready();
        assert.deepEqual(await snapshot(), [137.25, false], "adjacent synchronized switching keeps the playing timestamp");
        await video.evaluate(node => {
          node.pause();
          node.currentTime = 178.5;
          node.muted = true;
          node.dataset.autoplayMuted = "1";
        });
        await page.locator(".player-file-button").filter({ hasText: "Video B" }).press("Enter");
        await sourceIs(page, "B"); await ready();
        assert.deepEqual(await snapshot(), [178.5, true], "a manual file-row switch preserves a paused comparison");
        assert.equal(await video.evaluate(node => node.muted), true, "a paused comparison preserves its audio intent");
        const reads = await page.evaluate(() => __readSignals.length);
        await choose(page, "B");
        assert.equal(await page.evaluate(() => __readSignals.length), reads, "the active file does not restart in synchronized mode");
        await choose(page, "C"); await sourceIs(page, "C");
        await page.evaluate(() => { __media.duration = 102; __emitMedia("loadedmetadata"); });
        assert.deepEqual(await snapshot(), [102, true], "a shorter target is bounded by decoded duration");
        assert.equal(await page.evaluate(() => __progressSends.some(write =>
          (write.path.endsWith("/B") && write.body.position === 178.5)
          || (write.path.endsWith("/C") && write.body.position === 102))), false, "opening or leaving an unwatched comparison must not record target progress");
        await video.evaluate(async node => { node.currentTime = 90; await node.play(); __emitMedia("canplay"); __emitMedia("playing"); });
        await option.uncheck();
        await choose(page, "B"); await sourceIs(page, "B");
        await page.evaluate(() => { __media.duration = 600; __emitMedia("loadedmetadata"); });
        assert.deepEqual(await snapshot(), [137.25, false], "returning to B uses its last watched position rather than the unwatched comparison");
        assert.equal(await page.evaluate(() => __progressSends.some(write => write.path.endsWith("/C") && write.body.position === 90)),
          true, "playing a comparison target restores normal progress reporting");
      } finally { await page.close(); }
    });
    await run("file list synchronized switching retains a pending paused timestamp through a late source response", async () => {
      const page = await open();
      const old = hold("B", info("B"));
      const transcode = hold("C", info("C", { mode: "remux" }));
      try {
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.pause();
          video.currentTime = 211.75;
        });
        const plays = await page.evaluate(() => __media.plays.length);
        await page.getByRole("checkbox", { name: "按当前时间切换" }).check();
        await choose(page, "B"); await old.requested;
        await choose(page, "C"); await transcode.requested;
        transcode.release();
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/C?t=211"));
        old.release();
        await page.waitForFunction(() => __readFinished.some(url => url.endsWith("/B")));
        assert.deepEqual(await page.locator("#playerVideo").evaluate(node => [node.src.endsWith("/synthetic/C?t=211"), node.paused, __media.plays.length]),
          [true, true, plays], "a superseded play-info response cannot lose the paused comparison or activate its generated stream");
        await page.locator("#playerStreamStart").click();
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(node => node.currentTime), 0.75, "generated sources retain the fractional offset once activated");
      } finally { old.release(); transcode.release(); await page.close(); }
    });
    await run("file list synchronized switching retries failed preparation of the current file", async () => {
      const page = await open();
      const failed = hold("B", null, 503);
      const retry = hold("B", info("B"));
      try {
        const video = page.locator("#playerVideo");
        await video.evaluate(node => {
          __emitMedia("loadedmetadata");
          node.pause();
          node.currentTime = 211.75;
        });
        await page.getByRole("checkbox", { name: "按当前时间切换" }).check();
        await choose(page, "B");
        await failed.requested;
        const reads = await page.evaluate(() => __readSignals.length);
        await choose(page, "B");
        assert.equal(await page.evaluate(() => __readSignals.length), reads, "an in-flight synchronized selection must not duplicate preparation");
        failed.release();
        await page.locator("#playerNotice").filter({ hasText: "Synthetic play-info failure" }).waitFor();

        await choose(page, "B");
        assert.equal(await page.evaluate(() => __readSignals.length), reads + 1, "reselecting the failed synchronized file must request preparation again");
        await retry.requested;
        retry.release();
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await video.evaluate(node => [node.currentTime, node.paused]), [211.75, true], "retry must retain the original comparison timestamp and pause intent");
        await choose(page, "B");
        assert.equal(await page.evaluate(() => __readSignals.length), reads + 1, "a recovered synchronized file must not restart when selected again");
        assert.equal(await page.evaluate(() => __progressSends.some(write => write.path.endsWith("/B"))), false, "a paused retry must not report an unwatched checkpoint");
      } finally { failed.release(); retry.release(); await page.close(); }
    });
    await run("file list synchronized switching is available only for multi-file FanHao works", async () => {
      for (const query of ["&preview=1&videoId=B", "&mediaId=media-fixture", "&diskDrive=fixture&diskPath=fixture%2FA.mp4"]) {
        const page = await open(true, query);
        try { assert.equal(await page.locator("#playerFileSwitchTime").isVisible(), false); }
        finally { await page.close(); }
      }
      const original = work.videos;
      work.videos = [original[0]];
      let page;
      try {
        page = await open();
        assert.equal(await page.locator("#playerFileSwitchTime").isVisible(), false);
      } finally { work.videos = original; await page?.close(); }
    });
    await run("file list snapshot metadata refreshes descriptors and retires removed controls", async () => {
      const page = await open();
      try {
        await probeFileList(page); await page.evaluate(() => __refreshPlayerFilesForFixture());
        assert.equal(await page.evaluate(() => __fileRows.every(row => row.isConnected)), true, "same-order metadata refresh must retain file rows");
        assert.equal(await page.locator(".player-file-button").filter({ hasText: "Video B revised" }).count(), 1);
        const before = await page.evaluate(() => __readSignals.length);
        await choose(page, "B");
        assert.equal(await page.evaluate(() => __readSignals.length), before + 1, "a retained file button must prepare its refreshed descriptor");
        await sourceIs(page, "B"); await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 166, "a retained file button must use the refreshed video descriptor and progress");
        const old = await page.locator(".player-file-button").filter({ hasText: "Video B revised" }).elementHandle();
        await choose(page, "C"); await sourceIs(page, "C");
        await page.evaluate(() => __refreshPlayerFilesForFixture({ remove: "B", replaceOwner: true }));
        const reads = await page.evaluate(() => __readSignals.length);
        await old.evaluate(button => button.click()); await tick(page);
        assert.equal(await page.evaluate(() => __readSignals.length), reads, "a retired file-list row must not prepare playback under a newer work snapshot");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.src.endsWith("/synthetic/C")), true);
      } finally { await page.close(); }
    });
    for (const mode of ["direct", "remux"]) for (const paused of [false, true]) await run(`time jump ${mode} keeps ${paused ? "paused" : "playing"} intent and fractional seconds`, async () => {
      const page = await open();
      const gate = mode === "remux" ? hold("B", info("B", { mode })) : null;
      try {
        if (gate) {
          await choose(page, "B"); await gate.requested; gate.release();
          await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
        }
        await page.evaluate(paused => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          if (paused) video.pause();
          video.muted = true; video.dataset.autoplayMuted = "1";
        }, paused);
        const plays = await page.evaluate(() => __media.plays.length);
        await page.locator("#playerTimeJumpButton").click();
        const dialog = page.getByRole("dialog", { name: "跳到时间", exact: true });
        await dialog.waitFor({ state: "visible" });
        assert.equal(await page.evaluate(() => __media.plays.length), plays, "opening time jump must not activate autoplay-muted media");
        const input = dialog.getByLabel("播放位置", { exact: true });
        await input.fill("1:23.5"); await input.press("Enter");
        await dialog.waitFor({ state: "detached" });
        if (mode === "remux") await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=83"));
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await page.locator("#playerVideo").evaluate(video => [video.currentTime, video.paused, video.muted]), [mode === "direct" ? 83.5 : 0.5, paused, true], "manual positioning must preserve fractional absolute time and playback intent");
        const id = mode === "direct" ? "A" : "B";
        assert.equal(await page.evaluate(id => __progressSends.some(write => write.path.endsWith(`/${id}`) && write.body.position === 83.5), id), true, "time jump must reuse the current file's progress writer");
      } finally { gate?.release(); await page.close(); }
    });
    await run("time jump validates input and latest decoded range without moving media", async () => {
      const page = await open();
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.locator("#playerTimeJumpButton").click();
        const dialog = page.getByRole("dialog", { name: "跳到时间", exact: true });
        const input = dialog.getByLabel("播放位置", { exact: true });
        for (const value of ["", "-1", "1:99", "1:60:00", "abc", "Infinity", "1e2", "601"]) {
          const before = await page.evaluate(() => [__media.seeks.length, __media.plays.length]);
          await input.fill(value); await dialog.getByRole("button", { name: "跳转", exact: true }).click();
          assert.equal(await dialog.getByRole("alert").isVisible(), true, `invalid ${value} must remain editable`);
          assert.equal(await input.evaluate(node => node === document.activeElement), true);
          assert.deepEqual(await page.evaluate(() => [__media.seeks.length, __media.plays.length]), before, "invalid input must not change playback");
        }
        await input.fill("1:30");
        await page.evaluate(() => { __media.duration = 60; __emitMedia("durationchange"); });
        await input.press("Enter");
        assert.match(await dialog.getByRole("alert").textContent(), /1:00/);
        await input.fill("0"); await input.press("Enter");
        await dialog.waitFor({ state: "detached" });
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 0, "zero is an explicit valid target");
      } finally { await page.close(); }
    });
    await run("time jump before direct metadata retains a target beyond a short probe hint", async () => {
      const page = await open();
      const gate = hold("B", info("B", { duration: 60 }));
      try {
        await choose(page, "B"); await gate.requested; gate.release(); await sourceIs(page, "B");
        await page.locator("#playerTimeJumpButton").click();
        const dialog = page.getByRole("dialog", { name: "跳到时间", exact: true });
        await dialog.getByLabel("播放位置", { exact: true }).fill("1:23.5");
        await dialog.getByRole("button", { name: "跳转", exact: true }).click();
        await dialog.waitFor({ state: "detached" });
        await page.evaluate(() => { __media.duration = 90; __emitMedia("loadedmetadata"); });
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 83.5, "unknown direct duration must not reject a valid target based on a short probe hint");
      } finally { gate.release(); await page.close(); }
    });
    await run("time jump retires stale forms across file selection page return and stop", async () => {
      const page = await open();
      try {
        for (const transition of ["file", "return", "stop"]) {
          await page.locator("#playerTimeJumpButton").click();
          await page.getByRole("dialog", { name: "跳到时间", exact: true }).waitFor({ state: "visible" });
          await page.evaluate(transition => {
            const form = document.querySelector(".player-time-jump-dialog form");
            window.__oldTimeJumpForm = form;
            form.querySelector("input").value = "222";
            if (transition === "file") document.querySelectorAll(".player-file-button")[1].click();
            else if (transition === "return") {
              window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
              window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
            } else __stopPlayerForFixture();
          }, transition);
          await page.getByRole("dialog", { name: "跳到时间", exact: true }).waitFor({ state: "detached" });
          if (transition !== "stop") await sourceIs(page, "B");
          const before = await page.evaluate(() => [__media.seeks.length, __media.plays.length]);
          await page.evaluate(() => __oldTimeJumpForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
          assert.deepEqual(await page.evaluate(() => [__media.seeks.length, __media.plays.length]), before, "a stale time form must not affect a new file/source");
        }
        assert.equal(await page.locator("#playerTimeJumpButton").isDisabled(), true);
      } finally { await page.close(); }
    });
    await run("time jump G opens at 320px and cancel or composition leaves media unchanged", async () => {
      const page = await open();
      try {
        await page.setViewportSize({ width: 320, height: 640 });
        await page.locator("#toggleSidebarButton").focus();
        const expanded = await page.locator("#toggleSidebarButton").getAttribute("aria-expanded");
        const before = await page.evaluate(() => [__media.seeks.length, __media.plays.length]);
        await page.keyboard.press("g");
        const dialog = page.getByRole("dialog", { name: "跳到时间", exact: true });
        const input = dialog.getByLabel("播放位置", { exact: true });
        await input.fill("42");
        await input.evaluate(node => {
          node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
          node.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
          node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        });
        assert.equal(await dialog.isVisible(), true);
        assert.deepEqual(await page.evaluate(() => [__media.seeks.length, __media.plays.length]), before);
        assert.equal(await dialog.evaluate(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && node.scrollWidth <= node.clientWidth; }), true);
        if (process.argv.includes("--screenshots")) {
          const output = path.join(root, ".codex-artifacts", "player");
          fs.mkdirSync(output, { recursive: true });
          await dialog.screenshot({ path: path.join(output, "time-jump-320.png") });
        }
        await dialog.getByRole("button", { name: "取消", exact: true }).click();
        await dialog.waitFor({ state: "detached" });
        assert.equal(await page.locator("#toggleSidebarButton").evaluate(node => node === document.activeElement), true);
        assert.equal(await page.locator("#toggleSidebarButton").getAttribute("aria-expanded"), expanded);
        assert.deepEqual(await page.evaluate(() => [__media.seeks.length, __media.plays.length]), before);
        await page.keyboard.press("g");
        await page.getByRole("dialog", { name: "跳到时间", exact: true }).waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "跳到时间", exact: true }).waitFor({ state: "detached" });
        assert.equal(await page.locator("#toggleSidebarButton").getAttribute("aria-expanded"), expanded);
        assert.deepEqual(await page.evaluate(() => [__media.seeks.length, __media.plays.length]), before);
      } finally { await page.close(); }
    });
    for (const paused of [false, true]) await run(`shortcut help keeps ${paused ? "paused" : "playing"} media and restores button focus`, async () => {
      const page = await open();
      try {
        await page.evaluate(paused => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          if (paused) video.pause();
          video.muted = true;
          video.dataset.autoplayMuted = "1";
        }, paused);
        const snapshot = () => page.evaluate(() => {
          const video = document.querySelector("#playerVideo");
          return { paused: video.paused, time: video.currentTime, volume: video.volume, muted: video.muted, plays: __media.plays.length, seeks: __media.seeks.length };
        });
        const before = await snapshot();
        const button = page.locator("#playerShortcutsButton");
        await button.click();
        const dialog = page.getByRole("dialog", { name: "播放快捷键" });
        await dialog.waitFor({ state: "visible" });
        assert.equal(await dialog.getByRole("button", { name: "关闭", exact: true }).evaluate(node => node === document.activeElement), true);
        for (const key of ["ArrowRight", "ArrowUp", "k", "m", "i", "?"]) await page.keyboard.press(key);
        for (const key of ["Tab", "Shift+Tab"]) {
          await page.keyboard.press(key);
          assert.equal(await dialog.evaluate(node => document.activeElement === document.body || node.contains(document.activeElement)), true, "native modal Tab may reach browser chrome but must not focus background controls");
        }
        await page.keyboard.press("Escape");
        assert.equal(await dialog.isVisible(), false);
        assert.equal(await button.evaluate(node => node === document.activeElement), true, "Escape must return focus to the help opener");
        assert.deepEqual(await snapshot(), before, "reading or closing help must not activate autoplay-muted media or change playback");
        await button.click();
        await page.keyboard.press("Space");
        assert.equal(await dialog.isVisible(), false, "Space activates the focused close button");
        assert.deepEqual(await snapshot(), before);
      } finally { await page.close(); }
    });
    await run("shortcut help question mark opens a bounded modal at 320px", async () => {
      const page = await open();
      try {
        await page.setViewportSize({ width: 320, height: 640 });
        await page.locator("#toggleSidebarButton").focus();
        const expanded = await page.locator("#toggleSidebarButton").getAttribute("aria-expanded");
        await page.keyboard.press("?");
        const dialog = page.getByRole("dialog", { name: "播放快捷键" });
        await dialog.waitFor({ state: "visible" });
        assert.equal(await dialog.evaluate(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && node.scrollWidth <= node.clientWidth; }), true, "help must fit the 320px viewport without horizontal overflow");
        await dialog.getByRole("button", { name: "关闭", exact: true }).click({ trial: true });
        if (process.argv.includes("--screenshots")) {
          const output = path.join(root, ".codex-artifacts", "player");
          fs.mkdirSync(output, { recursive: true });
          await dialog.screenshot({ path: path.join(output, "shortcut-help-320.png") });
        }
        await page.keyboard.press("Escape");
        assert.equal(await page.locator("#toggleSidebarButton").getAttribute("aria-expanded"), expanded, "Escape must close help without toggling the mobile sidebar");
        assert.equal(await page.locator("#toggleSidebarButton").evaluate(node => node === document.activeElement), true);
      } finally { await page.close(); }
    });
    await run("shortcut help ignores text input composition modifiers and other dialogs", async () => {
      const page = await open();
      try {
        await page.evaluate(() => {
          const input = document.createElement("input"); input.id = "fixture-shortcut-input";
          document.body.append(input); input.focus();
        });
        await page.keyboard.type("?");
        assert.equal(await page.locator("#fixture-shortcut-input").inputValue(), "?");
        assert.equal(await page.locator("#playerShortcutsDialog").evaluate(node => node.open), false);
        const before = await page.evaluate(() => [__media.plays.length, __media.seeks.length, document.querySelector("#playerVideo").paused]);
        await page.evaluate(() => {
          for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
            for (const key of ["?", "g", "k", "ArrowRight"]) document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
          }
        });
        assert.equal(await page.locator("#playerShortcutsDialog").evaluate(node => node.open), false);
        assert.equal(await page.locator(".player-time-jump-dialog").count(), 0);
        assert.deepEqual(await page.evaluate(() => [__media.plays.length, __media.seeks.length, document.querySelector("#playerVideo").paused]), before, "composition and modified keys must not seek or toggle playback");
        await page.evaluate(() => { document.querySelector("#fixture-shortcut-input").remove(); __clipboardDenied = true; });
        await page.locator("#copyTimeLinkButton").click();
        await page.getByRole("dialog", { name: "复制时间链接" }).waitFor({ state: "visible" });
        await page.getByRole("dialog", { name: "复制时间链接" }).getByRole("button", { name: "关闭", exact: true }).focus();
        await page.keyboard.press("?");
        assert.equal(await page.locator("#playerShortcutsDialog").evaluate(node => node.open), false, "another dialog must keep ownership of its keyboard interaction");
      } finally { await page.close(); }
    });
    for (const { name, manualSelection, moveFails } of [
      { name: "respects manual selection", manualSelection: true },
      { name: "preserves the linked file and time" },
      { name: "keeps manual playback visible after a move lookup error", manualSelection: true, moveFails: true }
    ]) await run(`player startup ${name} during move recovery`, async () => {
      const moveRequested = Promise.withResolvers();
      const releaseMove = Promise.withResolvers();
      let detailReads = 0;
      let page;
      try {
        page = await open(true, "&videoId=B&t=125.75", { waitForShell: false, waitForSource: false, beforeNavigate: async page => {
          if (!manualSelection) await page.route("**/api/works/fixture-work", async route => {
            if (++detailReads === 1) return route.fallback();
            return route.fulfill({ json: { work: { ...work, videos: work.videos.map(video => ({ ...video, name: `${video.name} refreshed` })) } } });
          });
          await page.route("**/api/works/fixture-work/move-job", async route => {
            moveRequested.resolve();
            await releaseMove.promise;
            await route.fulfill(moveFails ? { status: 503, json: { error: "Synthetic move lookup unavailable" } } : {
              json: { job: manualSelection ? null : { id: "fixture-completed-move", workId: work.id, status: "completed" } }
            });
          });
        } });
        await moveRequested.promise;
        assert.equal(await page.locator("body").evaluate(body => getComputedStyle(body).visibility), "visible",
          "the player shell must be usable while the secondary move lookup is held");
        assert.equal(await page.locator("#moveToPersonButton").isDisabled(), true, "a pending startup lookup must hold the Move action");
        assert.equal(await page.evaluate(() => __readSignals.length), 0, "the fixture must hold the initial selection until move recovery settles");
        if (manualSelection) {
          await choose(page, "C");
          await sourceIs(page, "C");
        }
        releaseMove.resolve();
        await page.waitForFunction(() => typeof window.__stopPlayerForFixture === "function");
        assert.equal(await page.evaluate(() => __readSignals.length), 1, "late move recovery must not start a second file after a manual selection");
        const expectedId = manualSelection ? "C" : "B";
        await sourceIs(page, expectedId);
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator(".player-file-button[aria-current='true'] strong").textContent(), `Video ${expectedId}${manualSelection ? "" : " refreshed"}`);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), manualSelection ? 115 : 125.75);
        assert.equal(await page.locator("#playerVideo").isVisible(), true);
        assert.equal(await page.locator("#moveToPersonButton").isDisabled(), false);
        if (!manualSelection) assert.equal(detailReads, 2, "the default linked file must come from refreshed work details for a completed move");
        if (moveFails) assert.equal(await page.locator("#moveToPersonButton").getAttribute("title"), "Synthetic move lookup unavailable");
      } finally { releaseMove.resolve(); await page?.close(); }
    });

    for (const phase of ["playing", "preparing"]) await run(`player retires a ${phase} file removed by a late move refresh`, async () => {
      const moveRequested = Promise.withResolvers();
      const releaseMove = Promise.withResolvers();
      const playInfo = phase === "preparing" ? hold("C", info("C")) : null;
      let reads = 0;
      let page;
      try {
        page = await open(true, "", { waitForShell: false, waitForSource: false, beforeNavigate: async page => {
          await page.route("**/api/works/fixture-work", route => {
            if (++reads === 1) return route.fallback();
            return route.fulfill({ json: { work: { ...work, videos: work.videos.filter(item => item.id !== "C") } } });
          });
          await page.route("**/api/works/fixture-work/move-job", async route => {
            moveRequested.resolve(); await releaseMove.promise;
            await route.fulfill({ json: { job: { id: "fixture-completed-move", workId: work.id, status: "completed" } } });
          });
        } });
        await moveRequested.promise;
        await choose(page, "C");
        if (playInfo) await playInfo.requested;
        else {
          await sourceIs(page, "C");
          await page.evaluate(() => {
            __emitMedia("loadedmetadata");
            document.querySelector("#playerVideo").currentTime = 187.25;
          });
        }
        releaseMove.resolve();
        await page.waitForFunction(() => typeof window.__stopPlayerForFixture === "function");
        playInfo?.release(); await tick(page);
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        const writes = await page.evaluate(() => __progressSends.map(write => [write.path, write.body.position]));
        assert.deepEqual(writes, playInfo ? [] : [["/api/progress/C", 187.25]],
          "the active stream must retire without writing its position to a remaining file");
        assert.equal(await page.locator(".player-file-button[aria-current='true']").count(), 0);
        assert.equal(await page.locator("#playerVideo").isVisible(), false);
        await choose(page, "A"); await sourceIs(page, "A");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 31);
      } finally { playInfo?.release(); releaseMove.resolve(); await page?.close(); }
    });
    await run("player recovers a remembered move receipt after its startup lookup fails", async () => {
      const requestKey = "fixture-unconfirmed-move-request";
      const lookups = [], mutations = [];
      const page = await open(true, "", { beforeNavigate: async page => {
        await page.addInitScript(key => localStorage.setItem("fanhao.work-move-request.fixture-work", key), requestKey);
        await page.route(url => url.pathname === "/api/works/fixture-work/move-job", route => {
          lookups.push(new URL(route.request().url()).searchParams.get("idempotencyKey"));
          if (lookups.length === 1) return route.fulfill({ status: 503, json: { error: "Synthetic lookup unavailable" } });
          return route.fulfill({ json: { ok: true, job: { id: "fixture-recovered-move", workId: work.id, status: "completed" } } });
        });
        page.on("request", request => {
          if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/move-to-person")) mutations.push(request.url());
        });
      } });
      try {
        const button = page.locator("#moveToPersonButton");
        assert.equal(await button.textContent(), "核对迁移", "a retained submission key must offer receipt lookup after a failed startup read");
        await button.click();
        await page.waitForFunction(() => document.querySelector("#moveToPersonButton")?.textContent === "迁移演员");
        assert.deepEqual(lookups, [requestKey, requestKey]);
        assert.deepEqual(mutations, [], "recovering the remembered submission must only read its receipt");
        assert.equal(await page.evaluate(() => localStorage.getItem("fanhao.work-move-request.fixture-work")), null);
      } finally { await page.close(); }
    });

    await run("player recovers a remembered move job ID even after a failed startup read", async () => {
      const jobId = "fixture-known-move";
      const requests = [];
      let workReads = 0;
      const page = await open(true, "", { beforeNavigate: async page => {
        await page.addInitScript(id => localStorage.setItem("fanhao.work-move.fixture-work", id), jobId);
        await page.route("**/api/works/fixture-work", route => {
          if (++workReads === 2) return route.fulfill({ status: 503, json: { error: "Synthetic work refresh unavailable" } });
          return route.fallback();
        });
        await page.route(`**/api/work-move-jobs/${jobId}`, route => {
          requests.push(route.request().method());
          if (requests.length === 1) return route.fulfill({ status: 503, json: { error: "Synthetic move unavailable" } });
          return route.fulfill({ json: { ok: true, job: { id: jobId, workId: work.id, status: "completed" } } });
        });
      } });
      try {
        const button = page.locator("#moveToPersonButton");
        assert.equal(await button.textContent(), "恢复迁移");
        await button.click();
        await page.waitForFunction(() => {
          const button = document.querySelector("#moveToPersonButton");
          return button.textContent === "刷新作品资料" && !button.disabled;
        });
        assert.equal(await page.evaluate(() => localStorage.getItem("fanhao.work-move.fixture-work")), jobId,
          "a completed move must stay available when only its details refresh fails");
        await button.click();
        await page.waitForFunction(() => document.querySelector("#moveToPersonButton")?.textContent === "迁移演员");
        assert.deepEqual(requests, ["GET", "GET"]);
        assert.equal(workReads, 3, "refreshing the completed move must only reload its work details");
        assert.equal(await page.evaluate(() => localStorage.getItem("fanhao.work-move.fixture-work")), null);
      } finally { await page.close(); }
    });

    for (const receipt of ["completed", "cleanup_pending", "different job"]) await run(`player cleanup retry handles ${receipt} receipts`, async () => {
      const jobId = "fixture-final-cleanup";
      const storageKey = "fanhao.work-move.fixture-work";
      const job = { id: jobId, workId: work.id, status: "cleanup_pending", phase: "cleanup" };
      const completed = { ...job, status: "completed" };
      const calls = [];
      let workReads = 0;
      const page = await open(true, "", { beforeNavigate: async page => {
        await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: storageKey, value: jobId });
        await page.route("**/api/works/fixture-work", route => {
          if (++workReads === 1) return route.fallback();
          return route.fulfill({ json: { work: { ...work, title: "Synthetic player after cleanup" } } });
        });
        await page.route(/\/api\/work-move-jobs\//, route => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          calls.push([request.method(), path]);
          if (path.endsWith("/retry")) {
            const retried = receipt === "completed" ? completed : receipt === "cleanup_pending" ? job : { ...completed, id: "another-move" };
            return route.fulfill({ status: 202, json: { job: retried } });
          }
          if (calls.length === 1) return route.fulfill({ json: { job: { ...job, retryRequired: true } } });
          if (receipt === "cleanup_pending" && path.endsWith(`/${jobId}`)) return route.fulfill({ json: { job: completed } });
          return route.fulfill({ status: 500, json: { error: "Synthetic status read unavailable" } });
        });
      } });
      try {
        const expectedPath = `/api/work-move-jobs/${jobId}`;
        const expected = [["GET", expectedPath], ["POST", `${expectedPath}/retry`]];
        if (receipt === "cleanup_pending") expected.push(["GET", expectedPath]);
        assert.deepEqual(calls, expected, "the cleanup receipt must be applied without polling a settled or different job");
        assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), receipt === "different job" ? jobId : null);
        assert.equal(workReads, receipt === "different job" ? 1 : 2, "only a completed receipt for the owned job can refresh work details");
        assert.equal(await page.locator("#moveToPersonButton").textContent(), receipt === "different job" ? "恢复迁移" : "迁移演员");
      } finally { await page.close(); }
    });

    for (const heldStage of ["retry", "poll"]) await run(`player cleanup retry ignores a late ${heldStage} receipt after pagehide`, async () => {
      const jobId = "fixture-hidden-move";
      const storageKey = "fanhao.work-move.fixture-work";
      const jobPath = `/api/work-move-jobs/${jobId}`;
      const heldPath = heldStage === "retry" ? `${jobPath}/retry` : jobPath;
      const cachedJob = { id: jobId, workId: work.id, status: "cleanup_pending", phase: "cleanup" };
      const release = Promise.withResolvers();
      let workReads = 0, jobReads = 0, page;
      try {
        page = await open(true, "", { waitForSource: false, beforeNavigate: async page => {
          await page.addInitScript(({ storageKey, jobId, heldPath, heldStage }) => {
            localStorage.setItem(storageKey, jobId);
            const fetch = window.fetch.bind(window);
            let reads = 0;
            window.fetch = (url, init = {}) => {
              // Startup and progress reads share the job ID URL.
              if (url !== heldPath || !init.signal || ++reads !== (heldStage === "poll" ? 2 : 1)) return fetch(url, init);
              window.__moveReceiptSignal = init.signal;
              return fetch(url, { ...init, signal: undefined });
            };
          }, { storageKey, jobId, heldPath, heldStage });
          await page.route("**/api/works/fixture-work", route => { workReads++; return route.fallback(); });
          await page.route(`**${jobPath}`, async route => {
            if (++jobReads === 1) return route.fulfill({ json: { job: { ...cachedJob, retryRequired: true } } });
            await release.promise;
            return route.fulfill({ json: { job: { ...cachedJob, status: "completed" } } });
          });
          await page.route(`**${jobPath}/retry`, async route => {
            if (heldStage !== "retry") return route.fulfill({ status: 202, json: { job: cachedJob } });
            await release.promise;
            return route.fulfill({ status: 202, json: { job: { ...cachedJob, status: "completed" } } });
          });
        } });
        await page.waitForFunction(() => window.__moveReceiptSignal instanceof AbortSignal);
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
        assert.equal(await page.evaluate(() => __moveReceiptSignal.aborted), true);
        const button = page.locator("#moveToPersonButton");
        const retiredLabel = await button.textContent();
        release.resolve();
        await page.waitForFunction(() => typeof window.__stopPlayerForFixture === "function");
        assert.equal(workReads, 1, "a retired migration receipt must not reload player metadata");
        assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), jobId);
        assert.equal(await button.textContent(), retiredLabel, "a retired migration receipt must not replace the remembered status");
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
        await page.waitForFunction(() => document.querySelector("#moveToPersonButton")?.textContent === "迁移演员");
        assert.equal(workReads, 2, "restoring the page must verify and refresh the remembered work once");
        assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), null);
      } finally { release.resolve(); await page?.close(); }
    });

    for (const lookup of ["remembered job", "current work"]) await run(`player move recovery retires a late ${lookup} lookup on page return`, async () => {
      const jobId = "fixture-move-after-return";
      const storageKey = "fanhao.work-move.fixture-work";
      const jobPath = `/api/work-move-jobs/${jobId}`;
      const lookupPath = lookup === "remembered job" ? jobPath : "/api/works/fixture-work/move-job";
      const oldJob = { id: jobId, workId: work.id, status: "cleanup_pending", retryRequired: true };
      const completed = { ...oldJob, status: "completed", retryRequired: false };
      const release = Promise.withResolvers(), releaseDetails = Promise.withResolvers();
      let lookupReads = 0, workReads = 0, retryPosts = 0, page;
      try {
        page = await open(true, "&videoId=B&t=125.75", { waitForSource: false, beforeNavigate: async page => {
          await page.addInitScript(({ jobId, storageKey, jobPath, lookupPath }) => {
            if (lookupPath === jobPath) localStorage.setItem(storageKey, jobId);
            const fetch = window.fetch.bind(window);
            let captured = false;
            window.fetch = (url, init = {}) => {
              if (url !== lookupPath || captured) return fetch(url, init);
              captured = true;
              window.__startupMoveSignal = init.signal;
              return fetch(url, { ...init, signal: undefined });
            };
          }, { jobId, storageKey, jobPath, lookupPath });
          await page.route("**/api/works/fixture-work", async route => {
            if (++workReads === 1) return route.fallback();
            await releaseDetails.promise;
            const videos = work.videos.map(video => ({ ...video, name: `${video.name} refreshed` }));
            return route.fulfill({ json: { work: { ...work, videos, title: "Synthetic player after return" } } });
          });
          await page.route(`**${lookupPath}`, async route => {
            if (++lookupReads !== 1) return route.fulfill({ json: { job: completed } });
            await release.promise;
            return route.fulfill({ json: { job: oldJob } });
          });
          await page.route(`**${jobPath}/retry`, route => {
            retryPosts++;
            return route.fulfill({ status: 202, json: { job: completed } });
          });
        } });
        await page.waitForFunction(() => Object.hasOwn(window, "__startupMoveSignal"));
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
        assert.equal(await page.evaluate(() => __startupMoveSignal?.aborted), true);
        const refreshedWork = page.waitForRequest(request => new URL(request.url()).pathname === "/api/works/fixture-work");
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
        await refreshedWork;
        assert.equal(await page.evaluate(() => __readSignals.length), 0,
          "return during the initial move recovery must wait for refreshed work details before play-info");
        releaseDetails.resolve();
        await page.waitForFunction(() => document.querySelector("#playerTitle")?.textContent === "Synthetic player after return"
          && document.querySelector("#moveToPersonButton")?.disabled === false);
        release.resolve();
        await page.waitForFunction(() => typeof window.__stopPlayerForFixture === "function");
        assert.equal(lookupReads, 2, "page return must read the status in its own recovery");
        assert.equal(retryPosts, 0, "a retired lookup must not retry after a newer recovery completes");
        assert.equal(workReads, 2, "only the current recovery may refresh work metadata");
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 125.75,
          "return during the initial move recovery must keep the unconsumed time link");
        assert.equal(await page.locator(".player-file-button[aria-current='true'] strong").textContent(), "Video B refreshed");
        assert.equal(await page.evaluate(() => __readSignals.length), 1, "only the returning startup may prepare the linked file");
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.equal(await page.evaluate(() => __progressSends.length), 0, "loading the linked frame alone must not write playback progress");
        assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), null);
      } finally { release.resolve(); releaseDetails.resolve(); await page?.close(); }
    });

    for (const phase of ["work lookup", "remembered job", "submission lookup", "completed details"]) await run(`player move timeout releases a stalled ${phase} without replaying a command`, async () => {
      const storageKey = "fanhao.work-move.fixture-work";
      const job = { id: "fixture-timeout", workId: work.id, status: "completed" };
      const jobPath = `/api/work-move-jobs/${job.id}`;
      const detailPath = "/api/works/fixture-work";
      const currentPath = `${detailPath}/move-job`;
      const firstPath = phase === "remembered job" ? jobPath : currentPath;
      const byKey = phase === "submission lookup";
      const keyStorage = "fanhao.work-move-request.fixture-work";
      const requestKey = "fixture-pending-submission";
      const delayedDetails = phase === "completed details";
      const retiredJob = { ...job, status: "cleanup_pending", retryRequired: true };
      const first = holdPath(firstPath, { job: delayedDetails ? job : retiredJob });
      let details, retry;
      const page = await open(true, "&videoId=B&t=125.75", { waitForSource: false, beforeNavigate: async page => {
        await page.clock.install();
        await page.addInitScript(({ phase, storageKey, jobId, firstPath, detailPath, keyStorage, requestKey }) => {
          if (phase === "remembered job") localStorage.setItem(storageKey, jobId);
          if (phase === "submission lookup") localStorage.setItem(keyStorage, requestKey);
          const fetch = window.fetch.bind(window);
          let workReads = 0;
          window.__moveWrites = [];
          window.__moveKeys = [];
          window.fetch = (url, init = {}) => {
            if (String(url).includes("move") && init.method === "POST") __moveWrites.push(url);
            const target = new URL(url, location.href);
            if (target.pathname === firstPath) __moveKeys.push(target.searchParams.get("idempotencyKey"));
            const delayed = phase === "completed details" ? url === detailPath && ++workReads === 2 : target.pathname === firstPath;
            if (!delayed || window.__oldLookupSignal) return fetch(url, init);
            window.__oldLookupSignal = init.signal;
            return fetch(url, { ...init, signal: undefined });
          };
        }, { phase, storageKey, jobId: job.id, firstPath, detailPath, keyStorage, requestKey });
      } });
      try {
        await first.requested;
        if (delayedDetails) {
          await page.clock.fastForward(12_000);
          details = holdPath(detailPath, { work: { ...work, title: "Retired refresh", videos: [] } });
          first.release();
          await details.requested;
        }
        const action = page.locator("#moveToPersonButton");
        assert.equal(await action.isDisabled(), true);
        await page.clock.fastForward(delayedDetails ? 3001 : 15_001);
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B"), null, { timeout: 3500 });
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.evaluate(() => __oldLookupSignal.aborted), true);
        const byId = phase === "remembered job" || delayedDetails;
        assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), byId ? job.id : null);
        if (byKey) assert.equal(await page.evaluate(key => localStorage.getItem(key), keyStorage), requestKey);
        assert.equal(await action.textContent(), "核对迁移");
        assert.match(await action.getAttribute("title"), /超时/);
        retry = holdPath(byId ? jobPath : currentPath, { job: byId || byKey ? job : null });
        await action.click();
        await retry.requested;
        assert.equal(await action.isDisabled(), true);
        const obsolete = page.waitForResponse(response => new URL(response.url()).pathname === (details || first).path);
        (details || first).release();
        await (await obsolete).finished();
        await tick(page);
        assert.equal(await action.isDisabled(), true, "a late response must not release the next lookup");
        assert.equal(await page.locator("#playerTitle").textContent(), work.title);
        retry.release();
        await page.waitForFunction(() => !document.querySelector("#moveToPersonButton").disabled);
        assert.equal(await action.textContent(), "迁移演员");
        assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), null);
        if (byKey) {
          assert.deepEqual(await page.evaluate(() => __moveKeys), [requestKey, requestKey]);
          assert.equal(await page.evaluate(key => localStorage.getItem(key), keyStorage), null);
        }
        assert.deepEqual(await page.evaluate(() => __moveWrites), []);
        assert.deepEqual(await page.locator("#playerVideo").evaluate(node => [node.hidden, node.currentTime, __readSignals.length]), [false, 125.75, 1]);
      } finally { first.release(); details?.release(); retry?.release(); await page.close(); }
    });

    await run("player move recovery retires a late completed work refresh on page return", async () => {
      const releaseOld = Promise.withResolvers(), releaseStatus = Promise.withResolvers();
      const job = { id: "fixture-held-completed", workId: work.id, status: "completed" };
      const detailPath = "/api/works/fixture-work", statusPath = `/api/work-move-jobs/${job.id}`;
      let workReads = 0, page;
      try {
        page = await open(true, "&videoId=B&t=125.75", { waitForSource: false, beforeNavigate: async page => {
          await page.addInitScript(path => {
            const fetchNormally = window.fetch.bind(window);
            let reads = 0;
            window.fetch = (url, options = {}) => {
              if (new URL(String(url), location.href).pathname !== path || ++reads !== 2) return fetchNormally(url, options);
              const { signal, ...transport } = options;
              window.__retiredMoveDetailsSignal = signal;
              return fetchNormally(url, transport);
            };
          }, detailPath);
          await page.route(`**${detailPath}`, async route => {
            if (++workReads === 1) return route.fallback();
            await releaseOld.promise;
            const stale = { ...work, title: "Retired move refresh", videos: work.videos.filter(video => video.id !== "B") };
            return route.fulfill({ json: { work: stale } });
          });
          await page.route(`**${detailPath}/move-job`, route => route.fulfill({ json: { job } }));
          await page.route(`**${statusPath}`, async route => {
            await releaseStatus.promise;
            return route.fulfill({ status: 503, json: { error: "Synthetic move status unavailable" } });
          });
        } });
        await page.waitForFunction(() => Object.hasOwn(window, "__retiredMoveDetailsSignal"));
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
        const returningStatus = page.waitForRequest(request => new URL(request.url()).pathname === statusPath);
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
        await returningStatus;
        const obsolete = page.waitForResponse(response => new URL(response.url()).pathname === detailPath);
        releaseOld.resolve();
        await (await obsolete).finished();
        await tick(page);
        assert.equal(await page.locator("#playerTitle").textContent(), work.title,
          "a retired completed work refresh must not replace the resumed player details");
        assert.equal(await page.evaluate(() => __retiredMoveDetailsSignal?.aborted), true);
        assert.equal(await page.evaluate(() => localStorage.getItem("fanhao.work-move.fixture-work")), job.id);
        assert.equal(await page.evaluate(() => __readSignals.length), 0);
        releaseStatus.resolve();
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 125.75);
        assert.equal(workReads, 2);
      } finally { releaseOld.resolve(); releaseStatus.resolve(); await page?.close(); }
    });

    await run("player retries an unconfirmed move only with its original command after reload", async () => {
      const target = { id: "fixture-target-person", name: "Synthetic destination", relativePath: "E:/fixture/destination" };
      const commands = [], keyedReads = [], confirms = [];
      const page = await open(true, "", { beforeNavigate: async page => {
        await page.route("**/api/library", route => route.fulfill({ json: { people: [target] } }));
        await page.route("**/api/library/roots", route => route.fulfill({ json: { roots: ["E:/fixture"] } }));
        await page.route(url => url.pathname === "/api/works/fixture-work/move-job", route => {
          const key = new URL(route.request().url()).searchParams.get("idempotencyKey");
          if (!key) return route.fulfill({ json: { ok: true, job: null } });
          keyedReads.push(key);
          if (keyedReads.length === 1) return route.fulfill({ status: 503, json: { error: "Synthetic receipt lookup unavailable" } });
          if (keyedReads.length === 3) return route.fulfill({ contentType: "text/html", body: "<p>Not a receipt</p>" });
          return route.fulfill({ json: { ok: true, job: null } });
        });
        await page.route("**/api/works/fixture-work/move-to-person", route => {
          assert.equal(route.request().method(), "POST");
          commands.push(route.request().postDataJSON());
          if (commands.length === 1) return route.abort();
          return route.fulfill({ json: { ok: true, job: { id: "fixture-reissued-move", workId: work.id, status: "completed" } } });
        });
        page.on("dialog", dialog => {
          confirms.push(dialog.message());
          if (confirms.length === 2) return dialog.dismiss();
          return dialog.accept();
        });
      } });
      try {
        const button = page.locator("#moveToPersonButton");
        const readyToCheck = () => page.waitForFunction(() => {
          const button = document.querySelector("#moveToPersonButton");
          return button && !button.disabled && button.textContent === "核对迁移";
        });
        await button.click();
        const dialog = page.getByRole("dialog", { name: "迁移演员" });
        await dialog.getByRole("combobox", { name: "搜索人物" }).fill(target.name);
        await dialog.getByRole("button", { name: "迁移", exact: true }).click();
        await readyToCheck();
        assert.equal(commands.length, 1);
        assert.equal(commands[0].personId, target.id);
        await page.reload();
        await readyToCheck();

        // A malformed success response provides no authority to offer or send a retry.
        await button.click(); await readyToCheck();
        assert.equal(confirms.length, 1);
        assert.equal(commands.length, 1);
        await button.click(); await readyToCheck();
        assert.equal(confirms.length, 2);
        assert.match(confirms[1], /使用原目标和原提交编号重试/);
        assert.equal(commands.length, 1, "dismissing recovery must not send the command again");

        await button.click();
        await page.waitForFunction(() => document.querySelector("#moveToPersonButton")?.textContent === "迁移演员");
        assert.deepEqual(commands, [commands[0], commands[0]], "the approved retry must reuse the exact target and idempotency key");
        assert.deepEqual(keyedReads, Array(5).fill(commands[0].idempotencyKey));
        assert.equal(confirms.length, 3);
      } finally { await page.close(); }
    });

    await run("player startup shows a primary work detail error", async () => {
      const page = await open(true, "", { waitForSource: false, beforeNavigate: page =>
        page.route("**/api/works/fixture-work", route => route.fulfill({ status: 503, json: { error: "Synthetic work detail unavailable" } }))
      });
      try {
        const notice = page.locator("#playerNotice").filter({ hasText: "Synthetic work detail unavailable" });
        await notice.waitFor();
        assert.equal(await page.evaluate(() => __readSignals.length), 0);
      } finally { await page.close(); }
    });

    for (const [source, endpoint, location] of [
      ["work", "/api/works/fixture-work", ""],
      ["gallery", "/api/gallery-media/media-fixture", "&mediaId=media-fixture"],
      ["disk", "/api/disk-usage/item", "&diskDrive=Q&diskPath=fixture%2FB.mp4"]
    ]) await run(`player startup retries the original ${source} after a source read failure`, async () => {
      const reads = [];
      const arrived = Promise.withResolvers(), release = Promise.withResolvers();
      const query = `&videoId=B&t=101.25${location}`;
      const page = await open(true, query, { waitForSource: false, beforeNavigate: page => page.route(url => url.pathname === endpoint, async route => {
        reads.push(new URL(route.request().url()).pathname + new URL(route.request().url()).search);
        if (reads.length === 1) return route.fulfill({ status: 503, json: { error: "Synthetic source unavailable" } });
        if (reads.length === 2) {
          arrived.resolve();
          await release.promise;
        }
        return route.continue();
      }) });
      try {
        const notice = page.locator("#playerNotice");
        await notice.getByText("Synthetic source unavailable", { exact: true }).waitFor();
        const retry = notice.getByRole("button", { name: "重试读取", exact: true });
        assert.equal(await retry.isVisible(), true, "a cold source failure must offer an in-place retry");
        assert.equal(await page.evaluate(() => __readSignals.length), 0);
        const originalUrl = page.url();
        const originalHistory = await page.evaluate(() => history.length);
        await retry.press("Enter");
        await arrived.promise;
        await retry.evaluate(button => { button.click(); button.click(); });
        assert.equal(await retry.getAttribute("aria-disabled"), "true");
        assert.equal(await retry.evaluate(button => button === document.activeElement), true, "a held retry must keep native keyboard focus");
        assert.deepEqual(reads, [reads[0], reads[0]], "repeat activation cannot duplicate the original retry");
        release.resolve();
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 101.25);
        assert.equal(await notice.isVisible(), false);
        assert.equal(page.url(), originalUrl);
        assert.equal(await page.evaluate(() => history.length), originalHistory);
      } finally { release.resolve(); await page.close(); }
    });

    for (const [source, endpoint, location] of [
      ["work", "/api/works/fixture-work", ""],
      ["gallery", "/api/gallery-media/media-fixture", "&mediaId=media-fixture"],
      ["disk", "/api/disk-usage/item", "&diskDrive=Q&diskPath=fixture%2FB.mp4"]
    ]) await run(`player read recovers a stalled ${source} source before any selection`, async () => {
      const old = holdPath(endpoint, { error: "retired source" }, 503);
      const page = await open(true, `&videoId=B&t=86.75${location}`, {
        waitForShell: false, waitForSource: false, beforeNavigate: page => page.clock.install()
      });
      try {
        await old.requested;
        assert.equal(await page.locator("#playerNoticeMessage").isVisible(), true, "show the reading status while the initial response is pending");
        await page.clock.fastForward(30_001);
        await page.locator("#playerNoticeMessage").filter({ hasText: "超时" }).waitFor({ timeout: 3500 });
        assert.equal(await page.evaluate(() => document.documentElement.classList.contains("app-module-loading")), false);
        const originalUrl = page.url();
        await page.getByRole("button", { name: "重试读取" }).press("Enter");
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 86.75);
        assert.equal(page.url(), originalUrl);
      } finally { old.release(); await page.close(); }
    });

    await run("player read retries a stalled play-info without waiting for the obsolete response", async () => {
      const old = hold("B", info("obsolete"));
      const retry = hold("B", info("B"));
      const page = await open(true, "&videoId=B&t=86.75", {
        waitForShell: false, waitForSource: false, beforeNavigate: page => page.clock.install()
      });
      try {
        await old.requested;
        await page.clock.fastForward(30_001);
        await page.locator("#playerNoticeMessage").filter({ hasText: "超时" }).waitFor({ timeout: 3500 });
        assert.equal(await page.evaluate(() => __readSignals[0].aborted), true);
        const button = page.getByRole("button", { name: "重试读取" });
        const originalUrl = page.url();
        await button.press("Enter");
        await retry.requested;
        await button.evaluate(node => { node.click(); node.click(); });
        assert.equal(await button.getAttribute("aria-disabled"), "true");
        assert.equal(await button.evaluate(node => node === document.activeElement), true);
        assert.equal(await page.evaluate(() => __readSignals.length), 2);
        retry.release();
        await sourceIs(page, "B");
        assert.equal(await page.evaluate(() => __progressSends.length), 0);
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        old.release();
        await page.waitForFunction(() => __readFinished.length === 2);
        await tick(page);
        assert.deepEqual(await page.locator("#playerVideo").evaluate(video => [video.src.endsWith("/synthetic/B"), video.currentTime, __media.plays.length]),
          [true, 86.75, 1], "late play-info must not override a successful retry of the same file");
        assert.equal(await page.locator("#playerNotice").isVisible(), false);
        assert.equal(page.url(), originalUrl);
      } finally { old.release(); retry.release(); await page.close(); }
    });

    await run("player read rejects a missing stream and retries the paused comparison in place", async () => {
      const page = await open();
      const invalid = hold("B", { mode: "direct", streamUrl: "  " });
      try {
        const video = page.locator("#playerVideo");
        await video.evaluate(node => { __emitMedia("loadedmetadata"); node.pause(); node.currentTime = 211.75; });
        await page.getByRole("checkbox", { name: "按当前时间切换" }).check();
        await choose(page, "B");
        await invalid.requested;
        invalid.release();
        await page.locator("#playerNoticeMessage").filter({ hasText: "不完整" }).waitFor({ timeout: 3500 });
        await page.getByRole("button", { name: "重试读取" }).click();
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await video.evaluate(node => [node.currentTime, node.paused]), [211.75, true]);
        assert.equal(await page.evaluate(() => __progressSends.some(write => write.path.endsWith("/B"))), false);
      } finally { invalid.release(); await page.close(); }
    });

    await run("player startup retires a held source retry on page return", async () => {
      let reads = 0;
      const old = Promise.withResolvers(), release = Promise.withResolvers();
      const endpoint = "/api/works/fixture-work";
      const page = await open(true, "&videoId=B&t=101.25", { waitForSource: false, beforeNavigate: async page => {
        await page.addInitScript(path => {
          const fetchNormally = window.fetch.bind(window);
          window.__startupSourceSignals = [];
          window.fetch = (url, options) => {
            if (new URL(String(url), location.href).pathname !== path) return fetchNormally(url, options);
            const { signal, ...transport } = options;
            __startupSourceSignals.push(signal);
            return fetchNormally(url, transport);
          };
        }, endpoint);
        await page.route(url => url.pathname === endpoint, async route => {
          reads += 1;
          if (reads === 1) return route.fulfill({ status: 503, json: { error: "Synthetic first source failure" } });
          if (reads === 2) {
            old.resolve();
            await release.promise;
            return route.fulfill({ status: 503, json: { error: "Synthetic obsolete retry failure" } });
          }
          return route.continue();
        });
      } });
      try {
        const retry = page.getByRole("button", { name: "重试读取", exact: true });
        await retry.click();
        await old.promise;
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await sourceIs(page, "B");
        assert.equal(reads, 3, "page return restarts only the interrupted source read");
        assert.equal(await page.evaluate(() => __startupSourceSignals[1].aborted), true);
        const late = page.waitForResponse(response => new URL(response.url()).pathname === endpoint && response.status() === 503);
        release.resolve();
        await (await late).finished();
        await tick(page);
        assert.equal(await page.locator("#playerNotice").isVisible(), false);
        assert.equal(await page.locator("#playerVideo").isVisible(), true);
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 101.25);
      } finally { release.resolve(); await page.close(); }
    });

    await run("player management uses the server role on public and localhost origins", async () => {
      const remote = await open(true, "", { origin: `http://fanhao.example.test:${server.address().port}` });
      try {
        for (const selector of ["#correctTagsButton", "#moveToPersonButton", "#deleteLocalButton"]) {
          assert.equal(await remote.locator(selector).isVisible(), true, `${selector} must be available to a remote administrator`);
        }
        assert.equal(await remote.locator("#openFileButton").isVisible(), false, "desktop file opening is still local/LAN");
      } finally { await remote.close(); }

      const guest = await open(true, "", { beforeNavigate: page =>
        page.route("**/api/works/fixture-work", route => route.fulfill({ headers: guestHeaders, json: { work } }))
      });
      try {
        for (const selector of ["#correctTagsButton", "#moveToPersonButton", "#deleteLocalButton", "#openFileButton"]) {
          assert.equal(await guest.locator(selector).isVisible(), false, `${selector} must not be available to an anonymous localhost visitor`);
        }
      } finally { await guest.close(); }
    });

    await run("time link starts the selected file once and leaves later selections normal", async () => {
      const page = await open(true, "&videoId=B&t=101.25");
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 101.25, "a URL time position must override the selected file saved progress");
        await choose(page, "C"); await sourceIs(page, "C"); await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.evaluate(() => __progressSends.some(write => write.path.endsWith("/B"))), false, "loading a linked position alone must not generate a checkpoint");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 115, "a consumed URL start must not leak into another file");
        await choose(page, "B"); await sourceIs(page, "B"); await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 73, "later ordinary selection uses its saved resume position");
      } finally { await page.close(); }
    });
    for (const action of ["playing", "seeking"]) await run(`time link can save progress after ${action}`, async () => {
      const page = await open(true, "&videoId=B&t=101.25");
      const video = page.locator("#playerVideo");
      const ready = () => page.evaluate(() => __emitMedia("loadedmetadata"));
      try {
        await ready();
        if (action === "playing") await video.evaluate(node => {
          __emitMedia("canplay"); __emitMedia("playing"); node.currentTime = 111.25;
        });
        else await page.keyboard.press("ArrowRight");
        await choose(page, "C"); await sourceIs(page, "C");
        await choose(page, "B"); await sourceIs(page, "B"); await ready();
        assert.equal(await video.evaluate(node => node.currentTime), 111.25, `a normal selection must resume progress after ${action} a linked file`);
        assert.equal(await page.evaluate(() => __progressSends.some(write => write.path.endsWith("/B") && write.body.position === 111.25)), true);
      } finally { await page.close(); }
    });
    await run("time link explicit zero overrides saved progress", async () => {
      const page = await open(true, "&t=0");
      try { await page.evaluate(() => __emitMedia("loadedmetadata")); assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 0); }
      finally { await page.close(); }
    });
    await run("time link unavailable file does not retarget its timestamp", async () => {
      const page = await open(true, "&videoId=removed-file&t=101.25");
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 31, "a missing explicit file must not apply its timestamp to the fallback file");
        await page.locator("#copyTimeLinkButton").click();
        const copied = new URL(await page.evaluate(() => __copiedLinks.at(-1)));
        assert.equal(copied.searchParams.get("videoId"), "A");
      } finally { await page.close(); }
    });
    await run("time link invalid positions retain ordinary saved progress", async () => {
      for (const value of ["", "-1", "Infinity", "abc", "1e3"]) {
        const page = await open(true, `&t=${encodeURIComponent(value)}`);
        try { await page.evaluate(() => __emitMedia("loadedmetadata")); assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 31, `invalid link position ${value} must retain saved progress`); }
        finally { await page.close(); }
      }
    });
    await run("time link read failure can retry the original requested position", async () => {
      const failure = hold("B", null, 503), opening = open(true, "&videoId=B&t=101.25", { waitForSource: false });
      await failure.requested; failure.release();
      const page = await opening;
      try {
        assert.equal(await page.locator("#copyTimeLinkButton").isDisabled(), true);
        await choose(page, "B"); await sourceIs(page, "B"); await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 101.25, "retry must retain the unconsumed URL start intent");
      } finally { failure.release(); await page.close(); }
    });
    await run("time link copies the current selected file and precise position", async () => {
      const page = await open(true, "&t=9&returnTo=%2Ffixture-private&nonce=fixture#old");
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await choose(page, "B"); await sourceIs(page, "B"); await page.evaluate(() => { __emitMedia("loadedmetadata"); document.querySelector("#playerVideo").currentTime = 87.25; });
        await page.locator("#copyTimeLinkButton").click();
        await page.waitForFunction(() => !document.querySelector("#playerTimeLinkStatus").hidden);
        const copied = new URL(await page.evaluate(() => __copiedLinks.at(-1)));
        assert.equal(copied.origin, base);
        assert.deepEqual(Object.fromEntries(copied.searchParams), { workId: "fixture-work", videoId: "B", t: "87.25" }, "copied link must use the current file and omit unrelated query/hash data");
        assert.equal(copied.hash, "");
      } finally { await page.close(); }
    });
    for (const paused of [false, true]) for (const denied of [false, true]) await run(`time link copying preserves ${paused ? "paused" : "playing"} muted media with ${denied ? "manual" : "clipboard"} copy`, async () => {
      const page = await open();
      try {
        await page.evaluate(({ paused, denied }) => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          if (paused) video.pause();
          video.muted = true; video.dataset.autoplayMuted = "1";
          __clipboardDenied = denied;
        }, { paused, denied });
        const snapshot = () => page.evaluate(() => {
          const video = document.querySelector("#playerVideo");
          return { paused: video.paused, time: video.currentTime, volume: video.volume, muted: video.muted, autoMuted: video.dataset.autoplayMuted, plays: __media.plays.length, seeks: __media.seeks.length };
        });
        const before = await snapshot(), button = page.locator("#copyTimeLinkButton");
        if (denied) { await button.focus(); await page.keyboard.press("Enter"); }
        else await button.click();
        if (denied) {
          const dialog = page.getByRole("dialog", { name: "复制时间链接", exact: true });
          await dialog.waitFor({ state: "visible" });
          assert.deepEqual(await snapshot(), before, "opening a time link must not activate autoplay-muted playback");
          const input = dialog.getByLabel("定位链接");
          await input.focus(); await page.keyboard.press("Control+c");
          await input.press("ArrowLeft");
          await dialog.getByRole("button", { name: "关闭", exact: true }).click();
          assert.equal(await button.evaluate(node => node === document.activeElement), true);
          assert.deepEqual(await snapshot(), before, "manual copy keys and closing its dialog must not activate autoplay-muted playback");
        } else {
          await page.waitForFunction(() => !document.querySelector("#playerTimeLinkStatus").hidden);
          assert.deepEqual(await snapshot(), before, "copying a time link must not activate autoplay-muted playback");
        }
        await page.locator(".player-stage").click({ position: { x: 10, y: 10 } });
        assert.equal(await page.locator("#playerVideo").evaluate(video => !video.muted && video.dataset.autoplayMuted !== "1"), true, "explicit interaction with the video still restores autoplay audio");
      } finally { await page.close(); }
    });
    await run("time link denied clipboard offers a reachable manual copy at 320px", async () => {
      const page = await open();
      try {
        await page.setViewportSize({ width: 320, height: 844 });
        if (await page.locator("#toggleSidebarButton").getAttribute("aria-expanded") === "false") await page.locator("#toggleSidebarButton").click();
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __clipboardDenied = true; });
        await page.locator("#copyTimeLinkButton").click();
        const dialog = page.getByRole("dialog", { name: "复制时间链接" });
        await dialog.waitFor({ state: "visible" });
        const input = dialog.getByLabel("定位链接");
        const selection = await input.evaluate(node => [node.readOnly, node.selectionStart, node.selectionEnd, node.value.length]);
        assert.deepEqual(selection, [true, 0, selection[3], selection[3]]);
        const before = await page.evaluate(() => __media.seeks.length);
        await dialog.getByRole("button", { name: "关闭", exact: true }).focus(); await page.keyboard.press("ArrowRight");
        assert.equal(await page.evaluate(() => __media.seeks.length), before, "dialog keys must not seek the player behind it");
        assert.equal(await dialog.evaluate(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }), true);
        if (process.argv.includes("--screenshots")) {
          const output = path.join(root, ".codex-artifacts", "player");
          fs.mkdirSync(output, { recursive: true });
          await dialog.screenshot({ path: path.join(output, "time-link-copy-320.png") });
        }
        await page.keyboard.press("Escape");
        assert.equal(await dialog.count(), 0);
        assert.equal(await page.locator("#toggleSidebarButton").getAttribute("aria-expanded"), "true", "Escape closes only the manual-copy dialog");
        await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }));
        await page.locator("#copyTimeLinkButton").click();
        await page.getByRole("dialog", { name: "复制时间链接" }).waitFor({ state: "visible" });
        assert.equal(await page.getByRole("dialog").getByLabel("定位链接").inputValue(), await page.evaluate(() => __copiedLinks.at(-1)), "HTTP contexts without Clipboard API retain the same manual-copy URL");
        await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
      } finally { await page.close(); }
    });
    for (const fail of [false, true]) await run(`time link clipboard ${fail ? "failure" : "success"} cannot replace a newer file UI`, async () => {
      const page = await open();
      try {
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __holdClipboard = true; });
        await page.locator("#copyTimeLinkButton").click(); await page.locator("#copyTimeLinkButton").click({ force: true });
        assert.equal(await page.evaluate(() => __copiedLinks.length), 1, "a pending clipboard write must remain single flight");
        await choose(page, "B"); await sourceIs(page, "B");
        await page.evaluate(fail => { __holdClipboard = false; fail ? __clipboardPending[0].reject(new Error("Synthetic late clipboard error")) : __clipboardPending[0].resolve(); }, fail);
        await tick(page);
        assert.equal(await page.locator(".player-time-link-dialog").count(), 0, "an old clipboard failure must not open a dialog on a newer file");
        assert.equal(await page.locator("#playerTimeLinkStatus").isVisible(), false);
        await page.locator("#copyTimeLinkButton").click();
        assert.equal(new URL(await page.evaluate(() => __copiedLinks.at(-1))).searchParams.get("videoId"), "B");
      } finally { await page.close(); }
    });
    await run("time link page return retires a pending clipboard dialog", async () => {
      const page = await open(true, "&t=42");
      try {
        await page.evaluate(() => { __holdClipboard = true; }); await page.locator("#copyTimeLinkButton").click();
        await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
        await page.waitForFunction(() => __readFinished.length === 2); await tick(page);
        await page.evaluate(() => __clipboardPending[0].reject(new Error("Late after return"))); await tick(page);
        assert.equal(await page.locator(".player-time-link-dialog").count(), 0, "an exited copy intent stays retired even after returning to the same file");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 42);
      } finally { await page.close(); }
    });
    for (const fail of [false, true]) await run(`time link released playback ${fail ? "failure" : "success"} retires its copy UI`, async () => {
      const page = await open();
      try {
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __holdClipboard = true; });
        await page.locator("#copyTimeLinkButton").click();
        await page.evaluate(() => __stopPlayerForFixture());
        assert.equal(await page.locator("#copyTimeLinkButton").evaluate(button => button.disabled), true, "released playback must disable its time-link control");
        await page.evaluate(fail => { fail ? __clipboardPending[0].reject(new Error("Late released copy")) : __clipboardPending[0].resolve(); }, fail);
        await tick(page);
        assert.equal(await page.locator(".player-time-link-dialog").count(), 0, "a released player's clipboard result must not restore a stale dialog");
        assert.equal(await page.locator("#playerTimeLinkStatus").isVisible(), false);
        await choose(page, "B"); await sourceIs(page, "B");
        assert.equal(await page.locator("#copyTimeLinkButton").isDisabled(), false);
      } finally { await page.close(); }
    });
    for (const kind of ["media", "disk"]) await run(`time link ${kind} source opens and copies its active locator`, async () => {
      const page = await open(true, `&videoId=B&t=101.25${kind === "media" ? "&mediaId=media-fixture" : "&diskDrive=Q&diskPath=fixture%2FA.mp4"}`);
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 101.25);
        await page.locator("#copyTimeLinkButton").click();
        const copied = new URL(await page.evaluate(() => __copiedLinks.at(-1)));
        assert.equal(copied.searchParams.has("workId"), false);
        assert.equal(copied.searchParams.get("videoId"), "B");
        assert.equal(copied.searchParams.get("t"), "101.25");
        if (kind === "media") assert.equal(copied.searchParams.get("mediaId"), "media-fixture");
        else { assert.equal(copied.searchParams.get("diskDrive"), "Q"); assert.equal(copied.searchParams.get("diskPath"), "fixture/B.mp4"); }
      } finally { await page.close(); }
    });
    await run("time link beyond metadata stops at the actual end", async () => {
      const page = await open(true, "&t=1200");
      try { await page.evaluate(() => __emitMedia("loadedmetadata")); assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 600); assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true); }
      finally { await page.close(); }
    });
    await run("time link compatibility mode keeps a fractional absolute position", async () => {
      const remux = hold("B", info("B", { mode: "remux" }));
      const opening = open(true, "&videoId=B&t=101.25", { waitForSource: false });
      await remux.requested; remux.release();
      const page = await opening;
      try {
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=101"));
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), .25, "the fractional part of a compatibility link must remain inside its generated segment");
        await page.locator("#copyTimeLinkButton").click();
        assert.equal(new URL(await page.evaluate(() => __copiedLinks.at(-1))).searchParams.get("t"), "101.25");
      } finally { remux.release(); await page.close(); }
    });
    await run("playback bookmarks capture exact positions, preserve playback intent and persist notes", async () => {
      const page = await open();
      const dialog = page.getByRole("dialog", { name: "播放书签", exact: true });
      const input = dialog.getByRole("textbox", { name: "备注（可选）" });
      const save = dialog.getByRole("button", { name: "保存书签", exact: true });
      const video = page.locator("#playerVideo");
      const state = () => video.evaluate(node => ({ src: node.src, paused: node.paused, muted: node.muted, plays: __media.plays.length }));
      try {
        await page.setViewportSize({ width: 320, height: 700 });
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.pause(); video.currentTime = 42.25; video.muted = true; video.dataset.autoplayMuted = "1";
        });
        const before = await state();
        await page.keyboard.press("b");
        await dialog.waitFor();
        assert.equal(await input.evaluate(node => node === document.activeElement), true);
        assert.equal(await dialog.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
        }), true, "bookmarks must fit at 320px");
        await video.evaluate(node => { node.currentTime = 95.75; });
        await input.fill("开场 <检查>"); await save.click();
        await dialog.getByRole("status").getByText("已保存 0:42.25 的书签").waitFor();
        assert.equal(await dialog.locator("ul li").count(), 1);
        await input.fill("开场 <检查>"); await save.click();
        await dialog.getByRole("status").getByText("这个时间和备注已保存").waitFor();
        assert.equal(await dialog.locator("ul li").count(), 1);
        await dialog.getByRole("button", { name: "使用当前时间" }).click();
        await input.fill("对照段"); await save.click();
        assert.deepEqual(await dialog.locator("li button:first-child").allTextContents(), ["0:42.25 · 开场 <检查>", "1:35.75 · 对照段"]);
        assert.deepEqual(await state(), before, "opening and saving bookmarks cannot restart paused or muted media");
        await dialog.getByRole("button", { name: "跳到 0:42.25 · 开场 <检查>", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        assert.equal(await video.evaluate(node => node.currentTime), 42.25);
        assert.deepEqual(await state(), before, "direct bookmark jumps must seek in place and retain pause/mute");

        await page.reload({ waitUntil: "domcontentloaded" }); await sourceIs(page, "A");
        await page.keyboard.press("b"); await dialog.waitFor();
        assert.deepEqual(await dialog.locator("li button:first-child").allTextContents(), ["0:42.25 · 开场 <检查>", "1:35.75 · 对照段"]);
        await dialog.getByRole("button", { name: "删除 0:42.25 · 开场 <检查> 书签", exact: true }).click();
        assert.deepEqual(await dialog.locator("li button:first-child").allTextContents(), ["1:35.75 · 对照段"]);
        await page.evaluate(() => { __media.duration = 20; __emitMedia("loadedmetadata"); });
        const seeks = await page.evaluate(() => __media.seeks.length);
        await dialog.getByRole("button", { name: "跳到 1:35.75 · 对照段", exact: true }).click();
        await dialog.getByRole("status").getByText("书签超出当前视频时长").waitFor();
        assert.equal(await page.evaluate(() => __media.seeks.length), seeks, "a shorter replacement file cannot turn an old bookmark into a different seek");
      } finally { await page.close(); }
    });
    await run("playback bookmarks are scoped to the selected file and account", async () => {
      let account = "fixture-one";
      const page = await open(true, "", { beforeNavigate: page => page.route(url => url.pathname.startsWith("/api/"), async route => {
        const response = await route.fetch();
        await route.fulfill({ response, headers: { ...response.headers(), "x-fanhao-account-owner": account } });
      }) });
      const dialog = page.getByRole("dialog", { name: "播放书签", exact: true });
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.locator("#playerBookmarksButton").click();
        await dialog.getByRole("button", { name: "保存书签", exact: true }).click();
        await dialog.locator("li button:first-child").evaluate(node => { window.__oldBookmark = node; });
        await page.locator(".player-file-button").filter({ hasText: "Video B" }).evaluate(node => node.click());
        await sourceIs(page, "B"); await dialog.waitFor({ state: "hidden" });
        const seeks = await page.evaluate(() => __media.seeks.length);
        await page.evaluate(() => __oldBookmark.click());
        assert.equal(await page.evaluate(() => __media.seeks.length), seeks, "retired bookmark controls cannot seek another file");
        await page.keyboard.press("b"); await dialog.waitFor();
        assert.equal(await dialog.locator("li").count(), 0);
        await page.keyboard.press("Escape");
        account = "fixture-two";
        await page.reload({ waitUntil: "domcontentloaded" }); await sourceIs(page, "A");
        await page.keyboard.press("b"); await dialog.waitFor();
        assert.equal(await dialog.locator("li").count(), 0, "a different account on the same browser must have an independent bookmark list");
        account = "fixture-one";
        await page.reload({ waitUntil: "domcontentloaded" }); await sourceIs(page, "A");
        await page.keyboard.press("b"); await dialog.waitFor();
        assert.equal(await dialog.locator("li").count(), 1);
        const galleryUrl = new URL(page.url());
        galleryUrl.searchParams.set("mediaId", "media-fixture");
        await page.goto(galleryUrl.href, { waitUntil: "domcontentloaded" }); await sourceIs(page, "A");
        await page.keyboard.press("b"); await dialog.waitFor();
        assert.equal(await dialog.locator("li").count(), 0, "matching video IDs from different sources must keep separate bookmarks");
      } finally { await page.close(); }
    });
    for (const delayEvent of [false, true]) await run(`playback bookmarks ${delayEvent ? "reject a removed mark before storage delivery" : "follow writes from another tab without replacing the draft"}`, async () => {
      const context = await browser.newContext();
      try {
        const main = await open(true, "", { context, beforeNavigate: page => page.addInitScript(() => {
          window.__bookmarkStorageEvents = 0;
          window.addEventListener("storage", event => {
            if (!event.key?.startsWith("fanhao.player.bookmarks.v1:")) return;
            window.__bookmarkStorageEvents++;
            if (window.__holdBookmarkStorage) event.stopImmediatePropagation();
          }, { capture: true });
        }) });
        const peer = await open(true, "", { context });
        const openBookmarks = async (page, at) => {
          await page.locator("#playerVideo").evaluate((video, position) => {
            __emitMedia("loadedmetadata"); video.pause(); video.currentTime = position;
          }, at);
          await page.locator("#playerBookmarksButton").click();
          return page.getByRole("dialog", { name: "播放书签", exact: true });
        };
        const dialog = await openBookmarks(main, 42.25);
        const note = dialog.getByRole("textbox", { name: "备注（可选）" });
        await note.fill("原书签");
        await dialog.getByRole("button", { name: "保存书签", exact: true }).click();
        const peerDialog = await openBookmarks(peer, 10);
        if (!delayEvent) {
          await note.fill("未提交的书签备注");
          await note.evaluate(input => { input.focus(); input.setSelectionRange(2, 5); });
          await peerDialog.getByRole("textbox", { name: "备注（可选）" }).fill("另一个标签页");
          await peerDialog.getByRole("button", { name: "保存书签", exact: true }).click();
          const newer = dialog.getByRole("button", { name: "跳到 0:10 · 另一个标签页", exact: true });
          await newer.waitFor({ timeout: 2500 });
          assert.deepEqual(await note.evaluate(input => [input.value, input.selectionStart, input.selectionEnd, document.activeElement === input]),
            ["未提交的书签备注", 2, 5, true], "cross-tab changes preserve draft, selection and focus");
          assert.equal(await dialog.locator("[data-bookmark-position]").textContent(), "取点 0:42.25");
          await dialog.getByRole("button", { name: "删除 0:42.25 · 原书签 书签", exact: true }).focus();
          await peerDialog.getByRole("button", { name: "删除 0:42.25 · 原书签 书签", exact: true }).click();
          await dialog.getByRole("button", { name: "跳到 0:42.25 · 原书签", exact: true }).waitFor({ state: "detached", timeout: 2500 });
          assert.equal(await dialog.getByRole("button", { name: "删除 0:10 · 另一个标签页 书签", exact: true })
            .evaluate(button => button === document.activeElement), true, "removing the focused mark moves focus to the surviving remove action");
        } else {
          await main.evaluate(() => { window.__holdBookmarkStorage = true; });
          await peerDialog.getByRole("button", { name: "删除 0:42.25 · 原书签 书签", exact: true }).click();
          await main.waitForFunction(() => __bookmarkStorageEvents === 1);
          const seeks = await main.evaluate(() => __media.seeks.length);
          await dialog.getByRole("button", { name: "跳到 0:42.25 · 原书签", exact: true }).click();
          assert.equal(await main.evaluate(() => __media.seeks.length), seeks, "a removed bookmark must not seek before its storage event is delivered");
          assert.equal(await dialog.isVisible(), true);
          assert.equal(await dialog.locator("li").count(), 0);
        }
      } finally { await context.close(); }
    });
    await run("playback bookmarks seek the fractional position of a paused compatibility stream", async () => {
      const remux = hold("B", info("B", { mode: "remux" }));
      const page = await open();
      const dialog = page.getByRole("dialog", { name: "播放书签", exact: true });
      try {
        await choose(page, "B"); await remux.requested; remux.release();
        const video = page.locator("#playerVideo");
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.pause(); video.currentTime = 3.25;
        });
        await page.keyboard.press("b");
        await dialog.getByRole("button", { name: "保存书签", exact: true }).click();
        await video.evaluate(node => { node.currentTime = 25; });
        const plays = await page.evaluate(() => __media.plays.length);
        await dialog.getByRole("button", { name: "跳到 1:16.25", exact: true }).click();
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=76"));
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await video.evaluate(node => ({ time: node.currentTime, paused: node.paused, plays: __media.plays.length })),
          { time: 0.25, paused: true, plays });
      } finally { remux.release(); await page.close(); }
    });
    await run("tag correction distinguishes the selected video from the work and restores playback", async () => {
      const workPath = "/api/works/fixture-work";
      const videoPath = `${workPath}/video-markers`;
      const aPath = `${workPath}/local-marker`;
      const tagWork = structuredClone({ ...work, localMarkers: ["A"] });
      tagWork.videos[0].name = "Video A-C.mp4";
      tagWork.videos[1].name = "Video B-LTX-U.mp4";
      const tags = { A: { ltx: false, c: true, u: false }, B: { ltx: true, c: false, u: true } };
      const requests = [];
      let failA = true;
      let finishRename;
      const rename = new Promise(resolve => { finishRename = resolve; });
      const page = await open(true, "&videoId=B", { beforeNavigate: async page => {
        await page.route(url => url.pathname === workPath, route => route.fulfill({ headers: adminHeaders, json: { work: tagWork } }));
        await page.route(url => url.pathname === videoPath, async route => {
          const request = route.request();
          if (request.method() === "POST") {
            const body = request.postDataJSON();
            requests.push({ path: videoPath, body });
            return route.fulfill({ status: 202, json: {
              job: { id: "retag-b", state: "pending", active: true, error: "" },
              videoId: "B", name: "Video B-LTXC.mp4", tags: body.tags, changed: true
            } });
          }
          const query = new URL(request.url()).searchParams;
          if (query.get("jobId") === "retag-b") {
            await rename;
            tagWork.videos[1].name = "Video B-LTXC.mp4";
            tags.B = requests.find(item => item.path === videoPath).body.tags;
            return route.fulfill({ json: { job: { id: "retag-b", state: "completed", active: false, error: "" } } });
          }
          const id = query.get("videoId");
          return route.fulfill({ json: { videoId: id, name: tagWork.videos.find(video => video.id === id)?.name, tags: tags[id] } });
        });
        await page.route(url => url.pathname === aPath, route => {
          requests.push({ path: aPath, body: route.request().postDataJSON() });
          if (failA) return route.fulfill({ status: 409, json: { error: "Synthetic A correction conflict" } });
          tagWork.localMarkers = [];
          return route.fulfill({ json: { ok: true, changed: true, work: tagWork } });
        });
      } });
      const video = page.locator("#playerVideo");
      const launch = page.locator("#correctTagsButton");
      const dialog = page.locator("#playerTagsDialog");
      const marker = key => dialog.getByRole("checkbox", { name: new RegExp(`^${key}(?:\\b|[（( ])`) });
      const save = dialog.getByRole("button", { name: "保存", exact: true });
      const waitForChecked = key => page.waitForFunction(value => {
        const input = document.querySelector(`#playerTagsDialog input[value="${value}"]`);
        return input?.checked && !input.matches(":disabled");
      }, key);
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await video.evaluate(node => { node.currentTime = 87.25; node.pause(); node.muted = true; node.volume = 0.42; });
        assert.equal(await page.locator("#markerAButton").count(), 0, "A is edited with the other tags");
        await launch.click();
        await dialog.waitFor();
        await waitForChecked("LTX");
        assert.equal(await marker("A").isChecked(), true);
        assert.equal(await marker("LTX").isChecked(), true);
        assert.equal(await marker("C").isChecked(), false, "C from video A must not appear on video B");
        assert.equal(await marker("U").isChecked(), true);
        assert.equal(await save.isDisabled(), true, "unchanged tags need no write");
        await marker("A").uncheck();
        await marker("C").check();
        await marker("U").uncheck();
        const queued = page.waitForResponse(response => new URL(response.url()).pathname === videoPath && response.request().method() === "POST");
        queued.catch(() => {});
        await save.click();
        await queued;
        assert.equal(await dialog.locator('button[type="submit"]').isDisabled(), true, "saving must not allow another tag write");
        finishRename();
        await dialog.getByText(/Synthetic A correction conflict/).waitFor();
        assert.equal(await marker("A").isChecked(), false, "the failed edit stays available for retry");
        assert.equal(await marker("C").isChecked(), true, "the completed file edit remains committed");
        assert.equal(await marker("U").isChecked(), false);
        failA = false;
        await save.click();
        await dialog.waitFor({ state: "hidden" });
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await video.evaluate(node => [node.currentTime, node.paused, node.muted, node.volume]), [87.25, true, true, 0.42]);
        assert.deepEqual(requests, [
          { path: videoPath, body: { videoId: "B", name: "Video B-LTX-U.mp4", tags: { ltx: true, c: true, u: false } } },
          { path: aPath, body: { marker: "A", enabled: false } },
          { path: aPath, body: { marker: "A", enabled: false } }
        ], "retry only the failed work-level edit");

        await launch.click();
        await waitForChecked("C");
        assert.equal(await marker("A").isChecked(), false);
        assert.equal(await marker("C").isChecked(), true);
        assert.equal(await marker("U").isChecked(), false);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await choose(page, "A");
        await sourceIs(page, "A");
        await launch.click();
        await waitForChecked("C");
        assert.equal(await marker("C").isChecked(), true);
        assert.equal(await marker("LTX").isChecked(), false, "LTX on video B must not appear on video A");
        await page.keyboard.press("Escape");
        const gallery = new URL(page.url());
        gallery.searchParams.delete("videoId");
        gallery.searchParams.set("mediaId", "media-fixture");
        await page.goto(gallery.href);
        await sourceIs(page, "A");
        assert.equal(await launch.isVisible(), false, "gallery videos do not expose FanHao tag correction");
      } finally { finishRename(); await page.close(); }
    });
    async function openPendingTagCorrection() {
      const workPath = "/api/works/fixture-work", videoPath = workPath + "/video-markers";
      const job = { id: "original-edit", state: "committed", active: false };
      const pending = { ...job, libraryRefresh: { state: "pending", pending: true } };
      const done = { ...job, state: "completed" };
      const replies = {
        job: pending, continuation: done, work: structuredClone({ ...work, localMarkers: [] }),
        tags: { ltx: false, c: false, u: false }
      };
      const writes = [], reads = [];
      const page = await open(true, "&videoId=B", { beforeNavigate: async page => {
        await page.route(url => url.pathname === workPath, route =>
          route.fulfill({ headers: adminHeaders, json: { work: replies.work } }));
        await page.route(url => url.pathname === videoPath, route => {
          const request = route.request(), query = new URL(request.url()).searchParams;
          const jobId = query.get("jobId");
          if (request.method() === "POST") {
            const body = request.postDataJSON();
            writes.push({ jobId, body });
            return route.fulfill({ json: jobId ? { job: replies.continuation }
              : { videoId: "B", changed: true, name: "B-C.mp4", tags: body.tags, job: replies.job } });
          }
          if (jobId) {
            reads.push(jobId);
            if (!replies.job) return route.fulfill({ status: 404, json: { error: "Missing job" } });
            return route.fulfill({ json: { job: replies.job } });
          }
          return route.fulfill({ json: { videoId: query.get("videoId"), name: replies.tags.c ? "B-C.mp4" : "B.mp4", tags: replies.tags } });
        });
        await page.route(url => url.pathname === workPath + "/local-marker", route => {
          writes.push({ marker: route.request().postDataJSON() });
          return route.fulfill({ json: { work: replies.work } });
        });
      } });
      const dialog = page.locator("#playerTagsDialog");
      const click = name => dialog.getByRole("button", { name, exact: true }).click();
      const ready = () => dialog.locator('button[type="submit"]:enabled').waitFor();
      const launch = () => page.locator("#correctTagsButton").click();
      async function save(withA = false) {
        await launch();
        await dialog.locator('input[value="C"]').check();
        if (withA) await dialog.locator('input[value="A"]').check();
        await click("保存");
      }
      return { page, dialog, job, pending, done, replies, writes, reads, click, ready, launch, save };
    }
    await run("tag correction only refreshes the original job and verifies the file before a separate A edit", async () => {
      const { page, dialog, job, pending, replies, writes, reads, click, ready, launch, save } = await openPendingTagCorrection();
      try {
        await save(true);
        await dialog.getByText(/仅刷新馆藏不会再次改名/).waitFor();
        await click("关闭");
        await launch();
        replies.job = { ...pending, id: "different-edit" };
        await click("仅刷新馆藏");
        await dialog.getByText(/原任务的有效回执/).waitFor();
        assert.equal(writes.length, 1, "a different receipt must not trigger a continuation");
        replies.job = pending;
        await click("继续查看");
        await click("仅刷新馆藏");
        await dialog.getByText(/读回的视频标签/).waitFor();
        assert.deepEqual(writes, [
          { jobId: null, body: { videoId: "B", name: "B.mp4", tags: { ltx: false, c: true, u: false } } },
          { jobId: job.id, body: { action: "refresh", videoId: "B" } }
        ]);
        replies.tags = { c: true, u: false }; // missing false is not a confirmed value
        await click("继续查看");
        await ready();
        assert.match(await dialog.innerText(), /读回的视频标签/);
        replies.tags.ltx = false;
        await click("继续查看");
        await dialog.getByText(/请单独确认/).waitFor();
        assert.equal(writes.length, 2, "confirming a library refresh must not rename the work folder");
        assert(reads.length > 0 && reads.every(id => id === job.id));
        await click("继续设置 A 标记");
        await dialog.getByText(/尚未确认 A 标记/).waitFor();
        delete replies.work.localMarkers;
        await click("核对 A 标记");
        await ready();
        assert.match(await dialog.innerText(), /尚未确认 A 标记/);
        replies.work.localMarkers = ["A"];
        await click("核对 A 标记");
        await dialog.waitFor({ state: "hidden" });
        assert.deepEqual(writes.slice(2), [{ marker: { marker: "A", enabled: true } }], "rechecking A is read-only");
        await sourceIs(page, "B");
      } finally { await page.close(); }
    });
    await run("tag correction never changes a refresh into file cleanup or adopts another job", async () => {
      const { page, dialog, job, pending, done, replies, writes, reads, click, save } = await openPendingTagCorrection();
      try {
        await save();
        await dialog.getByText(/仅刷新馆藏不会再次改名/).waitFor();
        replies.job = job;
        await click("仅刷新馆藏");
        await dialog.getByText(/仍需完成文件收尾/).waitFor();
        assert.equal(writes.length, 1, "the observed state changed, so a fresh choice is required");
        replies.continuation = pending;
        await click("继续收尾");
        await dialog.getByText(/仅刷新馆藏不会再次改名/).waitFor();
        replies.job = pending;
        replies.continuation = { ...done, id: "newer-edit" };
        await click("仅刷新馆藏");
        await dialog.getByText(/原任务的有效回执/).waitFor();
        replies.job = done;
        replies.tags.c = true;
        await click("继续查看");
        await dialog.waitFor({ state: "hidden" });
        assert.deepEqual(writes.slice(1), [
          { jobId: job.id, body: { action: "resume", videoId: "B" } },
          { jobId: job.id, body: { action: "refresh", videoId: "B" } }
        ]);
        assert(reads.every(id => id === job.id));
      } finally { await page.close(); }
    });
    await run("tag correction can close an interrupted job without starting another edit", async () => {
      const { page, dialog, job, pending, replies, writes, click, launch, save } = await openPendingTagCorrection();
      try {
        replies.job = { ...job, state: "interrupted" };
        await save();
        await dialog.getByText(/视频洗版的执行队列/).waitFor();
        assert(await dialog.locator('button[type="submit"]').isDisabled());
        await click("关闭");
        await launch();
        await dialog.locator('input[value="C"]:enabled').waitFor();
        assert.equal(await dialog.locator('input[value="C"]').isChecked(), false);
        assert.equal(writes.length, 1);
        replies.job = pending;
        await dialog.locator('input[value="C"]').check();
        await click("保存");
        await dialog.getByText(/仅刷新馆藏不会再次改名/).waitFor();
        replies.job = null;
        await click("仅刷新馆藏");
        await dialog.getByText(/找不到原订正任务/).waitFor();
        await click("关闭");
        await launch();
        await dialog.locator('input[value="C"]:enabled').waitFor();
        assert.equal(writes.length, 2, "a missing receipt must not initiate another write");
      } finally { await page.close(); }
    });
    await run("tag correction resumes the remaining file at its own position", async () => {
      const page = await open(true, "&videoId=B", { beforeNavigate: async page => {
        await page.route("**/api/works/fixture-work/video-markers?*", route => route.fulfill({
          json: { videoId: "B", name: "Video B", tags: {} }
        }));
        await page.route("**/api/works/fixture-work/local-marker", route => route.fulfill({
          json: { ok: true, work: { ...work, localMarkers: ["A"], videos: work.videos.filter(item => item.id !== "B") } }
        }));
      } });
      const video = page.locator("#playerVideo");
      const dialog = page.locator("#playerTagsDialog");
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await video.evaluate(node => { node.currentTime = 187.25; node.pause(); });
        await page.locator("#correctTagsButton").click();
        await dialog.locator('input[value="A"]').check();
        await dialog.getByRole("button", { name: "保存", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        await sourceIs(page, "A"); await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await video.evaluate(node => [node.currentTime, node.paused]), [31, true],
          "a remaining video must resume its own checkpoint while retaining the user's paused intent");
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => [write.path, write.body.position])),
          [["/api/progress/B", 187.25]], "a paused replacement must not claim an unplayed frame");
        await video.evaluate(async node => {
          await node.play(); __emitMedia("canplay"); __emitMedia("playing");
          node.currentTime = 42.75;
          window.dispatchEvent(new Event("beforeunload"));
        });
        assert.deepEqual(await page.evaluate(() => {
          const latest = __progressSends.at(-1);
          return [latest.path, latest.body.position];
        }), ["/api/progress/A", 42.75], "flushing the replacement must save its own checkpoint under its own ID");
      } finally { await page.close(); }
    });
    await run("playback progress updates only changed timeline controls", async () => {
      const page = await open(), remux = hold("B", info("B", { mode: "remux", label: "Synthetic remux" }));
      const measure = () => page.evaluate(() => {
        __emitMedia("loadedmetadata");
        __emitMedia("canplay");
        const video = document.querySelector("#playerVideo");
        video.currentTime = 0;
        __emitMedia("timeupdate");
        const observer = new MutationObserver(() => {});
        for (const id of ["playerSeekControl", "playerSeekRange", "playerCurrentTime", "playerDurationTime", "playerModeText",
          "playerStatusText", "playerTools", "skipBackButton", "skipForwardButton", "reloadStreamButton"]) {
          observer.observe(document.getElementById(id), { attributes: true, childList: true });
        }
        for (let tick = 1; tick <= 120; tick += 1) {
          video.currentTime = tick / 8;
          __emitMedia("timeupdate");
        }
        const updates = observer.takeRecords();
        observer.disconnect();
        const counts = {};
        for (const { target, attributeName } of updates) {
          const key = `${target.id}:${attributeName || "text"}`;
          counts[key] = (counts[key] || 0) + 1;
        }
        const seek = document.querySelector("#playerSeekRange");
        return { counts, current: document.querySelector("#playerCurrentTime").textContent,
          duration: document.querySelector("#playerDurationTime").textContent, value: seek.value, max: seek.max, disabled: seek.disabled };
      });
      try {
        const direct = await measure();
        assert.deepEqual(direct.counts, {}, "direct playback time updates must leave stable custom controls untouched");
        assert.deepEqual([direct.current, direct.duration, direct.value, direct.max, direct.disabled], ["0:00", "10:00", "0", "0", true]);
        await choose(page, "B");
        await remux.requested;
        remux.release();
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
        const compatibility = await measure();
        assert.deepEqual(compatibility.counts, { "playerCurrentTime:text": 15, "playerDurationTime:text": 15 },
          "compatibility playback must update labels only when their visible seconds change");
        assert.deepEqual([compatibility.current, compatibility.duration, compatibility.value, compatibility.max, compatibility.disabled],
          ["1:28", "1:28 / 10:00", "88", "600", false]);
        assert.equal(await page.locator("#playerModeText").textContent(), "MP4 · Synthetic remux");
        await page.evaluate(() => {
          __emitMedia("waiting");
          document.querySelector("#playerVideo").currentTime = 15.2;
          __emitMedia("timeupdate");
        });
        assert.equal(await page.locator("#playerSeekRange").inputValue(), "88.2", "the range must still follow fractional playback time");
        assert.equal(await page.locator("#playerCurrentTime").textContent(), "1:28");
        assert.equal(await page.locator("#playerStatusText").textContent(), "缓冲中");
        await page.evaluate(() => __emitMedia("playing"));
        assert.equal(await page.locator("#playerStatusText").textContent(), "");
        await choose(page, "C");
        await sourceIs(page, "C");
        assert.equal(await page.locator("#playerSeekRange").isDisabled(), true);
        assert.equal(await page.locator("#playerModeText").textContent(), "MP4 · Direct C");
        console.log("PLAYER_TIMEUPDATE_DOM", JSON.stringify({ direct: direct.counts, compatibility: compatibility.counts }));
      } finally { remux.release(); await page.close(); }
    });
    await run("playback rate changes in place and survives compatibility stream reload and page return", async () => {
      const page = await open(), remux = hold("B", info("B", { mode: "remux" }));
      const rate = page.getByRole("combobox", { name: "播放倍速" });
      try {
        await page.evaluate(() => {
          const load = HTMLMediaElement.prototype.load;
          HTMLMediaElement.prototype.load = function () {
            this.playbackRate = this.defaultPlaybackRate;
            load.call(this);
          };
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.pause();
          video.currentTime = 99.5;
        });
        const snapshot = () => page.locator("#playerVideo").evaluate(video => ({
          src: video.src, time: video.currentTime, paused: video.paused, plays: __media.plays.length
        }));
        const before = await snapshot();
        await rate.selectOption("1.5");
        assert.deepEqual(await snapshot(), before, "speed changes must not seek, reload or resume the video");
        assert.deepEqual(await page.locator("#playerVideo").evaluate(video => [video.defaultPlaybackRate, video.playbackRate]), [1.5, 1.5]);
        await page.locator("#playerFileSearch").press("BracketRight");
        assert.equal(await rate.inputValue(), "1.5", "typing in file search must leave the speed alone");
        await page.locator("#playerFileSearch").fill("");
        await page.evaluate(() => document.activeElement.blur());
        await page.keyboard.press("BracketRight");
        assert.equal(await rate.inputValue(), "1.75");
        await page.keyboard.press("BracketLeft");
        assert.equal(await rate.inputValue(), "1.5");
        await choose(page, "B"); await remux.requested;
        await rate.waitFor({ state: "hidden" });
        remux.release();
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await rate.inputValue(), "1.5");
        await rate.selectOption("2");
        await page.locator("#reloadStreamButton").click();
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await page.locator("#playerVideo").evaluate(video => [video.defaultPlaybackRate, video.playbackRate]), [2, 2]);
        await page.setViewportSize({ width: 320, height: 700 });
        const bounds = await rate.boundingBox();
        assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320, "rate control must fit the narrow player header");
        await page.reload({ waitUntil: "domcontentloaded" });
        await sourceIs(page, "A");
        assert.equal(await rate.inputValue(), "2", "returning to the player must restore the saved speed");
        assert.deepEqual(await page.locator("#playerVideo").evaluate(video => [video.defaultPlaybackRate, video.playbackRate]), [2, 2]);
      } finally { remux.release(); await page.close(); }
    });
    if (realPlyr) {
      await run("real Plyr mode changes preserve the visible owned video", async () => {
        const page = await open(), remux = hold("B", info("B", { mode: "remux" }));
        try {
          await page.locator('#playerVideo track[data-subtitle-id="sub-A"]').waitFor({ state: "attached" });
          await page.evaluate(() => { window.__originalVideo = document.querySelector("#playerVideo"); __originalVideo.muted = true; __originalVideo.volume = 0.37; __originalVideo.playbackRate = 1.5; });
          await page.waitForFunction(() => document.querySelector("#playerPlaybackRate").value === "1.5");
          await choose(page, "B"); await remux.requested; remux.release();
          await page.waitForFunction(() => __readFinished.some(url => url.includes("/api/playinfo/B"))); await tick(page);
          assert.equal(await page.evaluate(() => __playerHostVideo().isConnected && document.querySelector("#playerVideo") === __playerHostVideo() && __playerHostVideo().plyr.media === __playerHostVideo()), true, "Plyr mode changes must keep the host's owned video connected and visible");
          assert.match(await page.locator("#playerVideo").evaluate(video => video.src), /\/synthetic\/B\?t=73$/, `visible video must receive the compatibility stream; notice: ${await page.locator("#playerNotice").textContent()}; browser errors: ${faults.join("; ")}`);
          await page.locator('#playerVideo track[data-subtitle-id="sub-B"]').waitFor({ state: "attached" });
          assert.match(await page.locator('#playerVideo track[data-subtitle-id="sub-B"]').getAttribute("src"), /offsetSeconds=-73/);
          assert.equal(await page.locator('.plyr__controls #playerSeekControl').count(), 1, "the custom timeline must be attached exactly once to the current controls");
          await page.evaluate(() => { window.__compatVideo = document.querySelector("#playerVideo"); });
          await page.evaluate(() => __emitMedia("loadedmetadata"));
          await page.getByRole("combobox", { name: "播放倍速" }).selectOption("1.75");
          await choose(page, "C"); await sourceIs(page, "C");
          assert.equal(await page.evaluate(() => document.querySelector("#playerVideo") === __playerHostVideo() && __playerHostVideo().plyr.media === __playerHostVideo()), true, "switching back to direct must retain the current video and its real Plyr instance");
          await page.evaluate(() => __emitMedia("loadedmetadata"));
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 115);
          assert.equal(await page.locator(".player-stage video").count(), 1);
          assert.equal(await page.locator(".player-stage .plyr").count(), 1);
          assert.equal(await page.locator(".player-stage > #playerSeekControl").count(), 1, "direct mode must return the single custom timeline to its host");
          assert.deepEqual(await page.locator("#playerVideo").evaluate(video => ({ muted: video.muted, volume: video.volume, rate: video.playbackRate, defaultRate: video.defaultPlaybackRate })), { muted: true, volume: 0.37, rate: 1.75, defaultRate: 1.75 });
          await page.locator('#playerVideo track[data-subtitle-id="sub-C"]').waitFor({ state: "attached" });
          assert.match(await page.locator('#playerVideo track[data-subtitle-id="sub-C"]').getAttribute("src"), /offsetSeconds=0/);
          const source = await page.locator("#playerVideo").evaluate(video => video.src);
          await page.evaluate(() => { for (const video of [__originalVideo, __compatVideo]) for (const type of ["error", "waiting", "loadedmetadata", "canplay"]) video.dispatchEvent(new Event(type)); });
          await page.waitForTimeout(230);
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.src), source, "detached media errors must not change the current source");
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 115);
          assert.equal(await page.evaluate(() => __playerHostVideo().plyr.ready && __playerHostVideo().plyr.media === __playerHostVideo()), true, "old Plyr cleanup must not clear the newly constructed player");
        } finally { remux.release(); await page.close(); }
      });
      await run("real Plyr late compatibility read cannot replace a newer direct player", async () => {
        const page = await open(), remux = hold("B", info("B", { mode: "remux" }));
        try {
          await choose(page, "B"); await remux.requested;
          await choose(page, "C"); await sourceIs(page, "C");
          await page.evaluate(() => { window.__latestPlyr = document.querySelector("#playerVideo").plyr; });
          remux.release();
          await page.waitForFunction(() => __readFinished.some(url => url.includes("/api/playinfo/B"))); await tick(page);
          assert.equal(await page.evaluate(() => __playerHostVideo() === document.querySelector("#playerVideo") && __playerHostVideo().plyr === __latestPlyr), true, "an obsolete mode read cannot rebuild or detach the new direct player");
          assert.match(await page.locator("#playerVideo").evaluate(video => video.src), /\/synthetic\/C$/);
          assert.equal(await page.locator(".player-stage.stream-controls").count(), 0);
          assert.equal(await page.locator(".player-stage .plyr").count(), 1);
        } finally { remux.release(); await page.close(); }
      });
      await run("real Plyr deferred compatibility control and paused return keep current intent", async () => {
        const page = await open();
        try {
          await page.locator('#playerVideo track[data-subtitle-id="sub-A"]').waitFor({ state: "attached" });
          await page.evaluate(() => __emitMedia("error"));
          await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/A-compat?t=31"));
          assert.equal(await page.evaluate(() => __playerHostVideo() === document.querySelector("#playerVideo")), true);
          await page.locator('.plyr__controls [data-plyr="play"]').click();
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true);
          await page.evaluate(() => {
            const range = document.querySelector("#playerSeekRange"); range.value = "90";
            range.dispatchEvent(new Event("input")); range.dispatchEvent(new Event("change"));
          });
          assert.equal(await page.locator(".player-stage.stream-pending").count(), 1);
          await page.locator('.plyr__controls [data-plyr="play"]').click();
          assert.equal(await page.locator(".player-stage.stream-pending").count(), 0, "native play must activate the deferred compatibility source");
          await page.locator('.plyr__controls [data-plyr="play"]').click();
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true);
          await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
            window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
          });
          await page.waitForFunction(() => __readFinished.length === 2); await tick(page);
          await page.evaluate(() => { __emitMedia("loadedmetadata"); __emitMedia("canplay"); });
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true, "native pause intent must survive deferred playback and a mode-changing return");
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 90);
          assert.equal(await page.evaluate(() => __media.plays.length), 2);
          assert.equal(await page.evaluate(() => __playerHostVideo() === document.querySelector("#playerVideo") && __playerHostVideo().plyr.media === __playerHostVideo()), true);
          assert.equal(await page.locator("#playerSeekControl").count(), 1);
        } finally { await page.close(); }
      });
      for (const mode of ["direct", "remux"]) for (const interaction of ["button click", "focused k", "focused Space"]) await run(`real Plyr ${mode} ${interaction} pause before metadata remains paused`, async () => {
        const page = await open(), remux = mode === "remux" ? hold("B", info("B", { mode: "remux" })) : null;
        try {
          if (remux) { await choose(page, "B"); await remux.requested; remux.release(); await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73")); }
          const button = page.locator('.plyr__controls [data-plyr="play"]');
          const activate = async () => {
            if (interaction === "button click") { await button.click(); return; }
            await button.focus();
            await button.press(interaction === "focused k" ? "k" : "Space");
          };
          if (!remux) await activate();
          await activate();
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true);
          assert.equal(await page.evaluate(() => __media.plays.length), 1, "the real control must start one play attempt before its explicit pause");
          await page.evaluate(() => { __emitMedia("loadedmetadata"); __emitMedia("canplay"); });
          assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true, "real Plyr pause intent must survive delayed metadata");
          assert.equal(await page.evaluate(() => __media.plays.length), 1);
        } finally { remux?.release(); await page.close(); }
      });
    }
    for (const ignoreAbort of [true, false]) for (const fail of [false, true]) await run(`latest play-info ${ignoreAbort ? "ignores" : "honors"} abort ${fail ? "old failure" : "old success"}`, async () => {
      const page = await open(ignoreAbort), old = hold("B", fail ? null : info("B"), fail ? 503 : 200);
      try {
        await choose(page, "B"); await old.requested;
        await choose(page, "C"); await sourceIs(page, "C");
        old.release();
        await page.waitForFunction(() => __readFinished.some(url => url.includes("/api/playinfo/B")));
        await tick(page);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.src.endsWith("/synthetic/C")), true, "late play-info must not replace the selected source");
        assert.equal(await page.evaluate(() => __readSignals.at(-2).aborted), true, "the superseded read receives AbortSignal");
        assert.equal(await page.locator("#playerNotice").isVisible(), false, "late failures must not hide the current player");
        assert.match(await page.locator(".player-file-button.active").textContent(), /Video C/);
      } finally { old.release(); await page.close(); }
    });
    await run("metadata belongs to latest file", async () => {
      const page = await open();
      try {
        await choose(page, "B"); await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await page.evaluate(() => __media.seeks), [73], "replaced source must not apply its old resume position");
        assert.equal(await page.evaluate(() => __media.plays.length), 1, "metadata must only start the current file once");
      } finally { await page.close(); }
    });
    await run("pending direct keyboard seeks accumulate and survive metadata", async () => {
      const page = await open();
      try {
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowLeft");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 0, "the unready media need not seek until metadata exists");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.deepEqual(await page.evaluate(() => __media.seeks), [41], "pending keyboard seeks must accumulate from the requested resume position and apply after metadata");
      } finally { await page.close(); }
    });
    await run("direct terminal seek before metadata stays at the end until replay", async () => {
      const page = await open(), short = hold("B", info("B", { duration: 90 }));
      try {
        await choose(page, "B"); await short.requested; short.release(); await sourceIs(page, "B");
        await page.evaluate(() => { __media.duration = 90; });
        await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 90, "a pending seek to the end must apply the terminal position");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true, "reaching the end while loading must not restart playback");
        assert.equal(await page.evaluate(() => __media.plays.length), 0);
        // The focused file button owns Space; move to the page shortcut context.
        await page.mouse.click(2, 2);
        await page.keyboard.press("Space");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 0, "an explicit replay can start again from the end");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), false);
      } finally { short.release(); await page.close(); }
    });
    await run("direct terminal seek uses actual shorter metadata and corrects progress", async () => {
      const page = await open();
      try {
        await choose(page, "B"); await sourceIs(page, "B");
        await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
        const corrected = page.waitForResponse(response => response.url().endsWith("/api/progress/B")
          && response.request().postDataJSON()?.position === 80 && response.request().postDataJSON()?.duration === 80);
        await page.evaluate(() => { __media.duration = 80; __emitMedia("loadedmetadata"); });
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 80, "shorter metadata must clamp a pending seek to the actual end");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true);
        await corrected;
      } finally { await page.close(); }
    });
    await run("direct terminal seek after metadata uses the decoded duration", async () => {
      const page = await open();
      try {
        await choose(page, "B"); await sourceIs(page, "B");
        await page.evaluate(() => { __media.duration = 90; __emitMedia("loadedmetadata"); });
        await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 90, "ready direct seeks must clamp to decoded duration instead of stale probe hints");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true, "an explicit seek to the end must stop rather than queue a future seek");
      } finally { await page.close(); }
    });
    await run("direct shorter duration hint preserves pending resume across page return", async () => {
      const page = await open(), shortHint = hold("B", info("B", { duration: 60 }));
      let restored;
      try {
        await choose(page, "B"); await shortHint.requested; shortHint.release(); await sourceIs(page, "B");
        const beforeWrites = writes.length;
        await page.keyboard.press("ArrowLeft");
        await tick(page);
        assert.equal(writes.slice(beforeWrites).some(write => write.body.position > write.body.duration), false,
          "a pending position beyond an unverified hint must not write an invalid duration");
        restored = hold("B", info("B", { duration: 60 }));
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await restored.requested; restored.release();
        await page.waitForFunction(() => __readFinished.length === 3); await tick(page);
        const corrected = page.waitForResponse(response => response.url().endsWith("/api/progress/B")
          && response.request().postDataJSON()?.position === 63 && response.request().postDataJSON()?.duration === 90);
        await page.evaluate(() => { __media.duration = 90; __emitMedia("loadedmetadata"); });
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 63, "a short probe hint must not discard the saved position or its pending keyboard adjustment");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), false);
        await corrected;
      } finally { shortHint.release(); restored?.release(); await page.close(); }
    });
    await run("direct keyboard seek wins while metadata event is queued", async () => {
      const page = await open();
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata", false));
        await page.keyboard.press("ArrowRight");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 41, "the pending resume remains the seek base before its metadata callback");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 41, "metadata must not rewind an already accepted keyboard seek");
      } finally { await page.close(); }
    });
    await run("direct fallback before metadata keeps pending resume and autoplay", async () => {
      const page = await open();
      try {
        await page.evaluate(() => __emitMedia("error"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.src.endsWith("/synthetic/A-compat?t=31")), true, "compatibility fallback must keep the pending direct resume position");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), false);
      } finally { await page.close(); }
    });
    await run("paused direct fallback stays paused until explicit start", async () => {
      const page = await open();
      try {
        await page.evaluate(() => { __emitMedia("loadedmetadata"); document.querySelector("#playerVideo").pause(); __emitMedia("error"); });
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true, "a paused direct source must not autoplay merely because compatibility fallback is available");
        assert.equal(await page.locator("#playerStreamStart").isVisible(), true);
        assert.equal(await page.evaluate(() => __media.plays.length), 1);
        await page.locator("#playerStreamStart").click();
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), false);
        assert.equal(await page.evaluate(() => __media.plays.length), 2);
      } finally { await page.close(); }
    });
    await run("deferred compatibility start resumes the live position on return", async () => {
      const page = await open();
      try {
        await page.evaluate(() => { __emitMedia("loadedmetadata"); document.querySelector("#playerVideo").pause(); __emitMedia("error"); });
        await page.locator("#playerStreamStart").click();
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          document.querySelector("#playerVideo").currentTime = 5;
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await page.waitForFunction(() => __readFinished.length === 2); await tick(page);
        await sourceIs(page, "A");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 36, "live position after deferred compatibility metadata must replace its initial pending position");
      } finally { await page.close(); }
    });
    await run("current read failure remains visible and file retry works", async () => {
      const page = await open(), failed = hold("B", null, 503);
      try {
        await choose(page, "B"); await failed.requested; failed.release();
        await page.waitForFunction(() => document.querySelector("#playerNotice").textContent.includes("Synthetic play-info failure"));
        assert.equal(await page.locator("#playerNotice").isVisible(), true);
        await choose(page, "B"); await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerNotice").isVisible(), false);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 73);
      } finally { failed.release(); await page.close(); }
    });
    await run("old play promise cannot mute or change new source", async () => {
      const page = await open();
      try {
        await page.evaluate(() => { __media.holdPlay = true; __emitMedia("loadedmetadata"); });
        await choose(page, "B"); await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.evaluate(() => __media.pending[0].reject(new DOMException("Old blocked audio", "NotAllowedError"))); await tick(page);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.muted), false, "an old rejection must not mute the selected video");
        assert.equal(await page.evaluate(() => __media.plays.length), 2, "old policy failures must not start a third play attempt");
        await page.evaluate(() => __media.pending[1].reject(new Error("Current failure"))); await tick(page);
        assert.match(await page.locator("#playerVideo").getAttribute("data-playback-error"), /Current failure/);
      } finally { await page.close(); }
    });
    await run("old success cannot clear latest play error on the same source", async () => {
      const page = await open();
      try {
        await page.evaluate(() => {
          __media.holdPlay = true;
          __emitMedia("loadedmetadata");
          document.querySelector("#playerVideo").pause();
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
        });
        assert.equal(await page.evaluate(() => __media.pending.length), 2);
        await page.evaluate(() => __media.pending[1].reject(new Error("Latest attempt failed"))); await tick(page);
        await page.evaluate(() => __media.pending[0].resolve()); await tick(page);
        assert.match(await page.locator("#playerVideo").getAttribute("data-playback-error"), /Latest attempt failed/, "earlier success must not clear a later play failure");
      } finally { await page.close(); }
    });
    await run("current blocked autoplay retains muted fallback and trusted audio restore", async () => {
      const page = await open();
      try {
        await page.evaluate(() => { __media.holdPlay = true; __emitMedia("loadedmetadata"); });
        await page.evaluate(() => __media.pending[0].reject(new DOMException("Current blocked audio", "NotAllowedError"))); await tick(page);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.muted), true);
        assert.equal(await page.locator("#playerVideo").getAttribute("data-autoplay-muted"), "1");
        assert.equal(await page.evaluate(() => __media.pending.length), 2);
        await page.evaluate(() => __media.pending[1].resolve()); await tick(page);
        await page.locator("#toggleSidebarButton").click();
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.muted), true, "opening or closing a toolbar panel keeps autoplay muted");
        assert.equal(await page.evaluate(() => __media.pending.length), 2);
        await page.locator("#playerVideo").click();
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.muted), false);
        assert.equal(await page.locator("#playerVideo").getAttribute("data-autoplay-muted"), null);
        assert.equal(await page.evaluate(() => __media.pending.length), 3);
        await page.evaluate(() => __media.pending[2].resolve());
      } finally { await page.close(); }
    });
    await run("segmented seek keeps latest source and ignores queued old pause", async () => {
      const page = await open(), remux = hold("B", info("B", { mode: "remux", label: "Synthetic remux" }));
      try {
        await choose(page, "B"); await remux.requested; remux.release();
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
        await page.evaluate(() => {
          __media.holdPlay = true;
          const range = document.querySelector("#playerSeekRange");
          range.value = "150"; range.dispatchEvent(new Event("input")); range.dispatchEvent(new Event("change"));
        });
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=150"));
        // The old pause task is delivered after the new source's immediate play.
        await tick(page);
        await page.evaluate(() => __media.pending[0].reject(new DOMException("Current remux autoplay blocked", "NotAllowedError"))); await tick(page);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.muted), true, "queued old pause must not invalidate the new source's autoplay recovery");
        assert.match(await page.locator("#playerDurationTime").textContent(), /2:30 \/ 10:00/);
        await page.evaluate(() => __media.pending[1].resolve());
      } finally { remux.release(); await page.close(); }
    });
    await run("page exit cancels pending file and persisted return restores selection", async () => {
      const page = await open(), old = hold("B", info("B"));
      try {
        await choose(page, "B"); await old.requested;
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
        assert.equal(await page.evaluate(() => __readSignals.at(-1).aborted), true);
        old.release(); await tick(page);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.src), "", "a page that left must not acquire a source from late play-info");
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 73);
      } finally { old.release(); await page.close(); }
    });
    for (const mode of ["direct", "remux"]) await run(`passive resume ${mode} survives denied autoplay, backgrounding and persisted return`, async () => {
      const fixture = { reads: [] };
      historyFixture = fixture;
      const remux = mode === "remux" && hold("A", info("A", { mode }));
      const page = await open(true, "", { waitForSource: false, beforeNavigate: async page => {
        await page.clock.install();
        await page.addInitScript(() => {
          HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("Synthetic autoplay denial", "NotAllowedError"));
        });
      } });
      try {
        if (remux) { await remux.requested; remux.release(); }
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.includes("/synthetic/A"));
        const before = await page.request.post(base + "/api/progress/A", {
          data: { workId: work.id, position: 218, duration: 600 }
        });
        assert.equal(before.ok(), true);
        await page.evaluate(() => {
          __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("seeking"); __emitMedia("seeked");
        });
        await page.waitForFunction(() => document.querySelector("#playerVideo").dataset.playbackError?.includes("NotAllowedError"));
        await page.clock.fastForward(5200);
        assert.deepEqual(await page.evaluate(() => __progressSends), [], "an unplayed resume must not replace progress from another session");
        await page.evaluate(() => {
          window.dispatchEvent(new Event("beforeunload"));
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await page.waitForFunction(() => __readFinished.length === 2);
        await sourceIs(page, "A");
        await page.evaluate(() => {
          __emitMedia("loadedmetadata"); __emitMedia("timeupdate");
          window.dispatchEvent(new Event("beforeunload"));
        });
        assert.deepEqual(await page.locator("#playerVideo").evaluate(video => [video.currentTime, video.paused]), [31, true]);
        await choose(page, "B"); await sourceIs(page, "B");
        assert.deepEqual(await page.evaluate(() => __progressSends), [], "page restoration and file selection keep passive checkpoints silent");
        assert.equal(fixture.progress.position, 218);
      } finally { if (remux) remux.release(); await page.close(); historyFixture = null; }
    });
    await run("passive resume preserves an explicit seek back to the same frame", async () => {
      const page = await open();
      try {
        await page.keyboard.press("Space"); await page.keyboard.press("Space");
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          window.dispatchEvent(new Event("beforeunload"));
        });
        assert.deepEqual(await page.evaluate(() => __progressSends), [], "pausing before metadata cannot claim the restored frame");
        await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowLeft");
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => write.body.position)), [41, 31]);
      } finally { await page.close(); }
    });
    for (const accepted of [false, true]) await run(`passive resume on file return respects a ${accepted ? "confirmed" : "rejected"} checkpoint`, async () => {
      const fixture = { reads: [], rejectedPosition: accepted ? null : 82.25 };
      historyFixture = fixture;
      const page = await open();
      try {
        await page.evaluate(() => {
          __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("playing");
          const video = document.querySelector("#playerVideo");
          video.currentTime = 82.25;
          video.pause();
        });
        const saved = page.waitForResponse(response => response.url().endsWith("/api/progress/A"));
        await choose(page, "B"); await sourceIs(page, "B");
        const response = await saved;
        assert.equal(response.status(), accepted ? 200 : 409);
        await response.finished();
        if (accepted) await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith("fanhao.web.watchHistoryRevision.v1:")));
        fixture.rejectedPosition = null;
        if (accepted) {
          const remote = await page.request.post(base + "/api/progress/A", {
            data: { workId: work.id, position: 218, duration: 600 }
          });
          assert.equal(remote.ok(), true);
        }
        await choose(page, "A"); await sourceIs(page, "A");
        await page.evaluate(() => {
          HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("Synthetic autoplay denial", "NotAllowedError"));
          __emitMedia("loadedmetadata");
        });
        await page.waitForFunction(() => document.querySelector("#playerVideo").dataset.playbackError?.includes("NotAllowedError"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 82.25);
        const retry = !accepted && page.waitForResponse(response => response.url().endsWith("/api/progress/A") && response.ok());
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.deepEqual(await page.evaluate(() => __progressSends.map(item => item.body.position)), accepted ? [82.25] : [82.25, 82.25],
          "returning without playback must retry only an unconfirmed local checkpoint");
        if (retry) await (await retry).finished();
        assert.equal(fixture.progress.position, accepted ? 218 : 82.25);
      } finally { await page.close(); historyFixture = null; }
    });
    for (const outcome of ["confirmed", "rounded", "rejected", "account revision"]) await run(`passive resume delayed file receipt: ${outcome}`, async () => {
      const progress = createPlaybackProgressService({
        getLibrary: () => ({ worksById: new Map([[work.id, work]]) }),
        userState: { progress: { A: { workId: work.id, position: 31, duration: 600 } } },
        userStateService: { save() {} }
      });
      const page = await open(true, "", { beforeNavigate: page => page.clock.install() });
      const receipt = Promise.withResolvers();
      const historyChanged = () => Object.keys(localStorage).some(key => key.startsWith("fanhao.web.watchHistoryRevision.v1:"));
      try {
        await page.route("**/api/progress/A", async route => {
          const body = route.request().postDataJSON();
          const first = body.progressOrder.sequence === 1;
          const saved = first && outcome === "rejected" ? null : progress.saveVideoProgress("A", body);
          if (first) await receipt.promise;
          return saved ? route.fulfill({ json: { ok: true, progress: saved } })
            : route.fulfill({ status: 503, json: { error: "Synthetic progress write unavailable" } });
        });
        await page.evaluate(() => {
          __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("playing");
          document.querySelector("#playerVideo").currentTime = 82.25;
        });
        await choose(page, "B"); await sourceIs(page, "B");
        if (outcome === "account revision") await page.evaluate(async () => {
          const { publishWebAccountChange } = await import("/platform/accounts/session-context.js");
          publishWebAccountChange("account:fixture-admin");
        });
        await choose(page, "A"); await sourceIs(page, "A");
        await page.keyboard.press("k"); await page.keyboard.press("k");
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __emitMedia("canplay"); });
        assert.deepEqual(await page.locator("#playerVideo").evaluate(video => [video.currentTime, video.paused]),
          [outcome === "account revision" ? 31 : 82.25, true], "a local resume must belong to the same account revision");
        const response = page.waitForResponse(res => res.url().endsWith("/api/progress/A"));
        receipt.resolve();
        const reply = await response;
        await reply.finished();
        assert.equal(reply.status(), outcome === "rejected" ? 503 : 200);
        assert.equal(progress.getVideoProgress("A").position, outcome === "rejected" ? 31 : 82.25);
        if (outcome === "confirmed" || outcome === "rounded") await page.waitForFunction(historyChanged);
        if (outcome === "rounded") await page.locator("#playerVideo").evaluate(video => { video.currentTime = 82.249999; });
        if (outcome !== "rejected") progress.saveVideoProgress("A", {
          workId: work.id, position: 218, duration: 600, progressOrder: { sessionId: "b".repeat(32), sequence: 1 }
        });
        const retry = outcome === "rejected" && page.waitForResponse(res => res.url().endsWith("/api/progress/A") && res.ok());
        await page.clock.fastForward(5100);
        if (retry) {
          await (await retry).finished();
          await page.waitForFunction(historyChanged);
        }
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => write.body.position)),
          retry ? [82.25, 82.25] : [82.25], "a late receipt must settle the restored frame without swallowing a rejected write");
        assert.equal(progress.getVideoProgress("A").position, retry ? 82.25 : 218);
        if (outcome === "account revision") assert.equal(await page.evaluate(historyChanged), false,
          "a previous account revision must not publish a watch history update for the new session");
      } finally { receipt.resolve(); await page.close(); }
    });
    await run("unready file does not overwrite saved progress with zero", async () => {
      const page = await open();
      try {
        const before = await page.evaluate(() => __progressSends.length);
        await choose(page, "B"); await sourceIs(page, "B");
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload"))); await tick(page);
        assert.equal(await page.evaluate(() => __progressSends.length), before, "metadata-free navigation must not report a fake zero progress");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.equal(await page.evaluate(() => __progressSends.length), before, "metadata alone must not claim the restored frame");
        await page.evaluate(() => { __emitMedia("canplay"); __emitMedia("playing"); });
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload"))); await tick(page);
        assert.equal(await page.evaluate(() => __progressSends.at(-1).body.position), 73);
        assert.equal(await page.evaluate(() => __progressSends.at(-1).path), "/api/progress/B");
      } finally { await page.close(); }
    });
    const superseded = { ok: true, progressSuperseded: true, progress: { workId: work.id, videoId: "A", position: 218, duration: 600 } };
    async function deliverProgressReply(page, gate) {
      await gate.requested;
      const received = page.waitForResponse(response => response.url().endsWith(gate.path));
      gate.release();
      await (await received).finished();
      await tick(page);
    }
    for (const zero of [false, true]) await run(`final progress superseded ${zero ? "zero and keepalive" : "pause and timer"}`, async () => {
      const page = await open(true, "", { beforeNavigate: page => page.clock.install() });
      const initial = holdPath("/api/progress/A", superseded);
      const copy = holdPath("/api/progress/A", superseded);
      const position = zero ? 0 : 82.25;
      try {
        await page.evaluate(zero => {
          __emitMedia("loadedmetadata"); __emitMedia("canplay"); __emitMedia("playing");
          const video = document.querySelector("#playerVideo");
          video.currentTime = zero ? 5 : 82.25;
          if (zero) video.pause();
        }, zero);
        await page.keyboard.press(zero ? "ArrowLeft" : "k");
        await initial.requested;
        if (zero) await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        else await page.clock.fastForward(5100);
        await deliverProgressReply(page, copy);
        await page.clock.fastForward(5100);
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.deepEqual(await page.evaluate(() => __progressSends.map(row => [row.body.position, row.keepalive])),
          [[position, false], [position, zero]], "superseded frames must stay settled on timers and exit");
        assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("fanhao.web.watchHistoryRevision.v1:"))),
          false, "a skipped write must not publish a history update");

        // The first receipt is still pending. A new jump to the very same
        // point must retain its own retry even when the old reply arrives.
        const rejected = holdPath("/api/progress/A", { error: "Synthetic write unavailable" }, 503);
        await page.locator("#playerTimeJumpButton").click();
        const field = page.getByRole("dialog", { name: "跳到时间", exact: true }).getByLabel("播放位置", { exact: true });
        await field.fill(String(position)); await field.press("Enter");
        await deliverProgressReply(page, rejected);
        await deliverProgressReply(page, initial);
        await page.clock.fastForward(5100);
        assert.deepEqual(await page.evaluate(() => __progressSends.slice(2).map(row => [row.body.position, !!row.body.resetAtStart])),
          [[position, zero], [position, zero]], "an older superseded reply cannot swallow a new explicit seek or reset");
        const writes = await page.evaluate(() => __progressSends);
        for (const first of [0, 2]) {
          const { sessionId, sequence } = writes[first].body.progressOrder;
          assert.equal(writes[first].checkpoint, sessionId + ":" + sequence);
          assert.equal(writes[first + 1].checkpoint, writes[first].checkpoint, "the same checkpoint retains its identity across copies");
          assert.ok(writes[first + 1].body.progressOrder.sequence > sequence);
        }
        assert.notEqual(writes[2].checkpoint, writes[0].checkpoint, "a new seek owns a new checkpoint at the same frame");
      } finally { initial.release(); copy.release(); await page.close(); }
    });
    await run("final progress checks the identity and values of superseded replies", async () => {
      const page = await open(true, "", { beforeNavigate: page => page.clock.install() });
      try {
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.currentTime = 82.25; video.pause();
        });
        let count = 0;
        for (const patch of [{ videoId: "B" }, { workId: "other" }, { workId: null }, { position: null }, { position: -1 },
          { position: 601 }, { duration: 601 }, {}]) {
          const gate = holdPath("/api/progress/A", { ...superseded, progress: { ...superseded.progress, ...patch } });
          await page.keyboard.press("k"); await page.keyboard.press("k");
          assert.equal(await page.evaluate(() => __progressSends.length), ++count, "an invalid superseded receipt cannot settle a frame");
          await deliverProgressReply(page, gate);
        }
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.equal(await page.evaluate(() => __progressSends.length), count, "only a valid superseded reply may retire the retry");
      } finally { await page.close(); }
    });
    for (const canonical of [true, false]) await run(`final progress gallery superseded ${canonical ? "episode" : "wrong file"}`, async () => {
      const mediaId = canonical ? "episode-1" : "media-fixture";
      const videoId = canonical ? mediaId : "A";
      const page = await open(true, "&mediaId=" + mediaId, { waitForSource: false, beforeNavigate: async page => {
        await page.clock.install();
        if (canonical) await installEpisodeCatalog(page, episodeFixture("tv"));
      } });
      try {
        await sourceIs(page, videoId);
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.currentTime = 82.25; video.pause();
        });
        let count = 0;
        for (const workId of [undefined, "other", mediaId, null]) {
          const progress = { ...superseded.progress, videoId, workId };
          const gate = holdPath("/api/progress/" + videoId, { ...superseded, progress });
          await page.keyboard.press("k"); await page.keyboard.press("k");
          assert.equal(await page.evaluate(() => __progressSends.length), ++count, "a mismatched gallery reply cannot settle a frame");
          await deliverProgressReply(page, gate);
        }
        await page.clock.fastForward(5100);
        assert.equal(await page.evaluate(() => __progressSends.length), count + (canonical ? 0 : 1),
          "only an explicit null for the matching gallery video settles the retry");
        await page.keyboard.press("ArrowLeft");
        assert.equal(await page.evaluate(() => __progressSends.at(-1).body.position), 72.25, "gallery seek remains available");
      } finally { await page.close(); }
    });
    await run("final progress natural ending saves immediately with autoplay off", async () => {
      const fixture = { reads: [] };
      historyFixture = fixture;
      const page = await open(true, "", { beforeNavigate: page => page.clock.install() });
      try {
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.currentTime = video.duration;
          video.pause();
          __emitMedia("ended");
          __emitMedia("ended");
        });
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => write.body.position)), [600],
          "natural completion must save once without waiting for the next timer");
        await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith("fanhao.web.watchHistoryRevision.v1:")));
        assert.equal(fixture.progress.position, 600);
        await page.clock.fastForward(5100);
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.equal(await page.evaluate(() => __progressSends.length), 1, "an acknowledged completion must remain settled");
      } finally { await page.close(); historyFixture = null; }
    });
    await run((realPlyr ? "real Plyr " : "") + "final progress replay restarts the full generated stream", async () => {
      const page = await open(), stream = hold("B", info("B", { mode: realPlyr ? "transcode" : "remux" }));
      try {
        await choose(page, "B"); await stream.requested; stream.release();
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
        const plays = await page.evaluate(() => {
          __media.duration = 527;
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.currentTime = 527;
          video.pause();
          __emitMedia("ended");
          document.activeElement.blur();
          return __media.plays.length;
        });
        if (realPlyr) await page.locator('.plyr__controls [data-plyr="play"]').click();
        else await page.keyboard.press("k");
        assert.equal(await page.locator("#playerVideo").evaluate(video => new URL(video.src).search), "",
          "replay must discard the old generated stream offset");
        assert.equal(await page.evaluate(() => __media.plays.length), plays + 1, "replay must start exactly one fresh stream");
        await page.evaluate(() => {
          __media.duration = 600;
          __emitMedia("loadedmetadata");
          __emitMedia("canplay");
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        });
        const last = await page.evaluate(() => __progressSends.at(-1));
        assert.equal(last.path, "/api/progress/B");
        assert.equal(last.body.position, 0, "a full replay must report the beginning of the file");
        assert.equal(last.body.resetAtStart, true, "a generated replay must carry the deliberate reset");
      } finally { stream.release(); await page.close(); }
    });
    await run("final progress keyboard pause immediately saves the new position", async () => {
      const fixture = { reads: [] };
      historyFixture = fixture;
      const page = await open(true, "", { beforeNavigate: page => page.clock.install() });
      try {
        if (await page.locator("#playerVideo").evaluate(video => video.paused)) await page.keyboard.press("k");
        await page.keyboard.press("k");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true);
        assert.equal(await page.evaluate(() => __progressSends.length), 0, "pausing an unready source must not save its starting frame");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.keyboard.press("Space");
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith("fanhao.web.watchHistoryRevision.v1:")));
        await page.evaluate(() => { document.querySelector("#playerVideo").currentTime = 41.75; });
        await page.keyboard.press("k");
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => write.body.position)), [41, 41.75],
          "a keyboard pause must save the new frame without waiting for the next timer");
        if (fixture.progress?.position !== 41.75) await waitForProgressWrite(write => write.body.position === 41.75);
        assert.equal(fixture.progress.position, 41.75, "the new position must reach the private server on pause");
      } finally { await page.close(); historyFixture = null; }
    });
    await run("final progress pause reuses the same pending seek and retries a failed save", async () => {
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      const page = await open(true, "", { beforeNavigate: async page => {
        await page.clock.install();
        await page.route("**/api/progress/A", async route => {
          await pending;
          await route.fulfill({ status: 503, json: { error: "Synthetic failure" } });
        });
      } });
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Space");
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => write.body.position)), [41],
          "a pause at the active seek must not duplicate the same pending POST");
        const failed = page.waitForResponse(response => response.url().endsWith("/api/progress/A") && response.status() === 503);
        release();
        await (await failed).finished();
        await tick(page);
        await page.keyboard.press("Space");
        await page.keyboard.press("Space");
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => write.body.position)), [41, 41],
          "a failed seek must be eligible for another save on pause");
      } finally { release(); await page.close(); }
    });
    if (realPlyr) await run("real Plyr final progress pause button saves the remux position immediately", async () => {
      const page = await open(), remux = hold("B", info("B", { mode: "remux" }));
      try {
        await choose(page, "B"); await remux.requested; remux.release();
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          document.querySelector("#playerVideo").currentTime = 8.25;
        });
        await page.locator('.plyr__controls [data-plyr="play"]').click();
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => write.body.position)), [81.25],
          "the pause button must publish elapsed remux time plus the source offset");
      } finally { remux.release(); await page.close(); }
    });
    await run("final progress leaves a newer device checkpoint intact after pause", async () => {
      const fixture = { reads: [] };
      historyFixture = fixture;
      const page = await open(true, "", { beforeNavigate: page => page.clock.install() });
      try {
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          const video = document.querySelector("#playerVideo");
          video.currentTime = 72.5;
          video.pause();
        });
        await page.clock.fastForward(5100);
        await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith("fanhao.web.watchHistoryRevision.v1:")));
        assert.equal(fixture.progress.position, 72.5, "the first paused checkpoint must reach the server");
        const remote = await page.request.post(base + "/api/progress/A", {
          data: { workId: work.id, position: 218, duration: 600 }
        });
        assert.equal(remote.ok(), true);
        for (let tick = 0; tick < 3; tick++) await page.clock.fastForward(5100);
        await page.evaluate(() => {
          window.dispatchEvent(new Event("beforeunload"));
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        });
        assert.deepEqual(await page.evaluate(() => __progressSends.map(write => write.body.position)), [72.5],
          "an acknowledged paused checkpoint must not be sent again by the timer or on exit");
        assert.equal(fixture.progress.position, 218, "a paused player must not roll back another device's progress");
      } finally { await page.close(); historyFixture = null; }
    });
    await run("final progress retries mismatched receipts and preserves a repeated explicit seek", async () => {
      let calls = 0;
      const page = await open(true, "", { beforeNavigate: async page => {
        await page.clock.install();
        await page.route("**/api/progress/A", route => {
          const { position, duration } = route.request().postDataJSON();
          calls++;
          if (calls === 3) return route.fulfill({ status: 503, json: { error: "Retry this seek" } });
          return route.fulfill({ json: { ok: true, progress: {
            workId: work.id, videoId: "A", position: calls === 1 ? position - 1 : position, duration
          } } });
        });
      } });
      try {
        const receive = async action => {
          const received = page.waitForResponse(response => new URL(response.url()).pathname === "/api/progress/A");
          await action();
          const response = await received;
          await response.finished();
          return response.status();
        };
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await receive(() => page.keyboard.press("ArrowRight")), 200);
        assert.equal(await receive(() => page.clock.fastForward(5100)), 200);
        await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith("fanhao.web.watchHistoryRevision.v1:")));
        await page.evaluate(() => { document.querySelector("#playerVideo").currentTime = 31; });
        assert.equal(await receive(() => page.keyboard.press("ArrowRight")), 503);
        assert.equal(await receive(() => page.evaluate(() => window.dispatchEvent(new Event("beforeunload")))), 200);
        await page.evaluate(() => {
          __media.duration = 601;
          window.dispatchEvent(new Event("beforeunload"));
          document.querySelector("#playerVideo").currentTime = 42.75;
          window.dispatchEvent(new Event("beforeunload"));
        });
        assert.deepEqual(await page.evaluate(() => __progressSends.map(({ body, keepalive }) =>
          [body.position, body.duration, keepalive])), [
          [41, 600, false], [41, 600, false], [41, 600, false], [41, 600, true], [41, 601, true], [42.75, 601, true]
        ], "only an unchanged, acknowledged checkpoint can be skipped");
      } finally { await page.close(); }
    });
    await run("final progress bypasses throttle and uses teardown-safe delivery", async () => {
      const page = await open();
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.keyboard.press("ArrowRight");
        await page.evaluate(() => { document.querySelector("#playerVideo").currentTime = 42.5; window.dispatchEvent(new Event("beforeunload")); });
        const last = await page.evaluate(() => __progressSends.at(-1));
        assert.equal(last.body.position, 42.5, "final progress must bypass the recent periodic or seek report throttle");
        assert.equal(last.keepalive, true, "final progress must request delivery that survives document teardown");
        await page.evaluate(() => {
          const wallClock = Date.now;
          Date.now = () => wallClock() + 60000;
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        });
        assert.equal(await page.evaluate(() => __progressSends.filter(send => send.keepalive).length), 1, "paired exit events must not duplicate an identical final snapshot when the wall clock changes");
      } finally { await page.close(); }
    });
    await run("final progress pagehide alone preserves replay zero and skips unready", async () => {
      const page = await open(), short = hold("B", info("B", { duration: 90 }));
      try {
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        assert.equal(await page.evaluate(() => __progressSends.length), 0, "unready pagehide must not save a fabricated zero");
        await page.waitForFunction(() => __readFinished.length === 2); await tick(page);
        await choose(page, "B"); await short.requested; short.release(); await sourceIs(page, "B");
        await page.evaluate(() => { __media.duration = 90; __emitMedia("loadedmetadata"); });
        await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
        await page.mouse.click(2, 2); await page.keyboard.press("Space");
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
        const last = await page.evaluate(() => __progressSends.at(-1));
        assert.equal(last.body.position, 0, "a genuine replay at zero must replace completed progress on pagehide");
        assert.equal(last.body.resetAtStart, true, "replaying a completed file must signal a deliberate reset");
        assert.equal(last.body.duration, 90);
        assert.equal(last.keepalive, true);
      } finally { short.release(); await page.close(); }
    });
    await run("ordered progress distinguishes loaded zero from an explicit seek to zero", async () => {
      const page = await open(true, "&t=0");
      try {
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          window.dispatchEvent(new Event("beforeunload"));
          document.querySelector("#playerVideo").currentTime = 5;
        });
        await page.keyboard.press("ArrowLeft");
        const [loaded, seek] = await page.evaluate(() => __progressSends.slice(-2));
        assert.equal(loaded.body.position, 0);
        assert.equal(loaded.body.resetAtStart, undefined, "initial zero must keep its legacy no-op semantics");
        assert.equal(seek.body.position, 0);
        assert.equal(seek.body.resetAtStart, true);
        assert.match(loaded.body.progressOrder.sessionId, /^[0-9a-f]{32}$/);
        assert.equal(seek.body.progressOrder.sessionId, loaded.body.progressOrder.sessionId);
        assert.ok(seek.body.progressOrder.sequence > loaded.body.progressOrder.sequence);
      } finally { await page.close(); }
    });
    await run("final progress carries a deliberate zero after its seek report fails", async () => {
      let persisted = 150;
      const checkpointWrites = [];
      const page = await open(true, "", { beforeNavigate: page => page.route("**/api/progress/A", route => {
        const body = route.request().postDataJSON();
        checkpointWrites.push(body);
        if (checkpointWrites.length === 1) return route.fulfill({ status: 503, json: { error: "Synthetic write unavailable" } });
        if (body.position > 0 || body.resetAtStart) persisted = body.position;
        return route.fulfill({ json: { ok: true, progress: { workId: work.id, videoId: "A", position: persisted, duration: body.duration } } });
      }) });
      try {
        const received = () => page.waitForResponse(response => new URL(response.url()).pathname === "/api/progress/A");
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          document.querySelector("#playerVideo").currentTime = 5;
        });
        const failed = received();
        await page.keyboard.press("ArrowLeft");
        assert.equal((await failed).status(), 503);
        assert.equal(checkpointWrites[0].position, 0);
        assert.equal(checkpointWrites[0].resetAtStart, true);

        const flush = received();
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        await (await flush).finished();
        await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith("fanhao.web.watchHistoryRevision.v1:")));
        assert.equal(persisted, 0, "a rejected explicit zero must survive the final report's handoff to the server");
        assert.equal(checkpointWrites[1].resetAtStart, true);
        assert.equal(checkpointWrites[1].progressOrder.sessionId, checkpointWrites[0].progressOrder.sessionId);
        assert.ok(checkpointWrites[1].progressOrder.sequence > checkpointWrites[0].progressOrder.sequence);

        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        assert.equal(await page.evaluate(() => __progressSends.length), 2, "a confirmed zero must not be posted again on exit");
        const afterReceipt = received();
        await page.evaluate(() => {
          __media.duration = 601;
          window.dispatchEvent(new Event("beforeunload"));
        });
        await (await afterReceipt).finished();
        assert.equal(checkpointWrites[2].position, 0);
        assert.equal(checkpointWrites[2].duration, 601);
        assert.equal(checkpointWrites[2].resetAtStart, undefined, "an acknowledged reset must retire the explicit intent");
      } finally { await page.close(); }
    });
    for (const mode of ["direct", "remux"]) await run(`final progress retries a failed explicit seek while ${mode} is unready`, async () => {
      let received = 0;
      const page = await open(true, "", { waitForSource: mode === "direct", beforeNavigate: async page => {
        if (mode === "remux") await page.route("**/api/playinfo/A", route => route.fulfill({ json: info("A", { mode }) }));
        await page.route("**/api/progress/A", route => {
          const body = route.request().postDataJSON();
          received++;
          if (received === 1 || mode === "remux") return route.fulfill({ status: 503, json: { error: "Synthetic seek checkpoint unavailable" } });
          return route.fulfill({ json: { ok: true, progress: { workId: work.id, videoId: "A", position: body.position, duration: body.duration } } });
        });
      } });
      try {
        if (mode === "remux") {
          await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/A?t=31"));
          await page.evaluate(() => __emitMedia("loadedmetadata"));
        }
        const failed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/progress/A");
        await page.keyboard.press("ArrowRight");
        assert.equal((await failed).status(), 503);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.readyState), 0);

        const retried = page.waitForResponse(response => new URL(response.url()).pathname === "/api/progress/A");
        retried.catch(() => {});
        if (mode === "direct") await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        else { await choose(page, "B"); await sourceIs(page, "B"); }
        const sends = await page.evaluate(() => __progressSends);
        assert.equal(sends.length, 2, "the final report must retry the explicitly chosen position before metadata");
        assert.deepEqual(sends.map(send => [send.path, send.body.position, send.body.duration, send.keepalive]), [
          ["/api/progress/A", 41, 600, false], ["/api/progress/A", 41, 600, mode === "direct"]
        ]);
        assert.equal(sends[1].body.progressOrder.sessionId, sends[0].body.progressOrder.sessionId);
        assert.ok(sends[1].body.progressOrder.sequence > sends[0].body.progressOrder.sequence);
        const retryResponse = await retried;
        assert.equal(retryResponse.status(), mode === "direct" ? 200 : 503);
        await retryResponse.finished(); await tick(page);
        if (mode === "direct") {
          await choose(page, "B"); await sourceIs(page, "B");
          assert.equal(await page.evaluate(() => __progressSends.length), 2, "an acknowledged seek must stop retrying");
        } else {
          await choose(page, "A");
          await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/A?t=41"));
          await choose(page, "B"); await sourceIs(page, "B");
          assert.equal(await page.evaluate(() => __progressSends.length), 2, "a reselected file must start a fresh playback scope");
        }
      } finally { await page.close(); }
    });
    await run("final progress ignores an older explicit seek receipt at the same position", async () => {
      const firstRequest = Promise.withResolvers();
      const releaseReceipt = Promise.withResolvers();
      let received = 0;
      let persisted = 31;
      const page = await open(true, "", { beforeNavigate: page => page.route("**/api/progress/A", async route => {
        const { position, duration } = route.request().postDataJSON();
        received++;
        if (received === 3) return route.fulfill({ status: 503, json: { error: "Synthetic checkpoint unavailable" } });
        persisted = position;
        if (received === 1) {
          firstRequest.resolve();
          await releaseReceipt.promise;
        }
        return route.fulfill({ json: { ok: true, progress: { workId: work.id, videoId: "A", position, duration } } });
      }) });
      try {
        const receipt = (position, status) => page.waitForResponse(response => new URL(response.url()).pathname === "/api/progress/A"
          && response.request().postDataJSON()?.position === position && response.status() === status);
        const first = receipt(41, 200);
        first.catch(() => {});
        await page.keyboard.press("ArrowRight");
        await firstRequest.promise;
        const second = receipt(51, 200);
        await page.keyboard.press("ArrowRight");
        await (await second).finished();
        const rejected = receipt(41, 503);
        await page.keyboard.press("ArrowLeft");
        await (await rejected).finished();
        releaseReceipt.resolve();
        await (await first).finished(); await tick(page);
        assert.equal(persisted, 51);

        const accepted = receipt(41, 200);
        accepted.catch(() => {});
        await choose(page, "B"); await sourceIs(page, "B");
        const positions = await page.evaluate(() => __progressSends.map(send => send.body.position));
        assert.deepEqual(positions, [41, 51, 41, 41], "the older acknowledgement must not retire the latest seek");
        await (await accepted).finished();
        assert.equal(persisted, 41);
      } finally { releaseReceipt.resolve(); await page.close(); }
    });
    await run("final progress actual navigation delivers the latest current snapshot", async () => {
      const page = await open();
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.keyboard.press("ArrowRight");
        await page.evaluate(() => { document.querySelector("#playerVideo").currentTime = 52.75; });
        const delivered = waitForProgressWrite(write => write.path === "/api/progress/A" && write.body.position === 52.75);
        await page.goto(`${base}/fixture-away`);
        const final = await delivered;
        const { progressOrder, ...checkpoint } = final.body;
        assert.deepEqual(checkpoint, { workId: "fixture-work", position: 52.75, duration: 600 });
        assert.match(progressOrder.sessionId, /^[0-9a-f]{32}$/);
        assert.ok(progressOrder.sequence >= 2, "the teardown-safe checkpoint follows the earlier seek in this document");
        assert.equal(new URL(page.url()).pathname, "/fixture-away");
      } finally { await page.close(); }
    });
    await run("final progress hidden document flushes the current position once", async () => {
      const page = await open();
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.keyboard.press("ArrowRight");
        await page.evaluate(() => {
          document.querySelector("#playerVideo").currentTime = 43.75;
          Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
          document.dispatchEvent(new Event("visibilitychange"));
        });
        assert.equal(await page.evaluate(() => __progressSends.at(-1).body.position), 43.75, "backgrounding must flush the current position despite a recent seek report");
        assert.equal(await page.evaluate(() => __progressSends.filter(send => send.keepalive).length), 1);
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        assert.equal(await page.evaluate(() => __progressSends.filter(send => send.keepalive).length), 1, "returning to visibility does not send a second exit record");
      } finally { await page.close(); }
    });
    await run("final progress file switching captures the old file latest position", async () => {
      const page = await open();
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.keyboard.press("ArrowRight");
        await page.evaluate(() => { document.querySelector("#playerVideo").currentTime = 42.25; });
        await choose(page, "B"); await sourceIs(page, "B");
        const last = await page.evaluate(() => __progressSends.at(-1));
        assert.equal(last.path, "/api/progress/A");
        assert.equal(last.body.position, 42.25, "switching files must flush the old file before updating its identity");
        assert.equal(last.keepalive, false);
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
        assert.equal(await page.evaluate(() => __progressSends.at(-1).path), "/api/progress/A", "the unready new file cannot overwrite progress with its unloaded zero");
      } finally { await page.close(); }
    });
    await run("file switching resumes the latest position for direct and generated sources", async () => {
      const page = await open(true, "", { beforeNavigate: page => page.route(/\/api\/playinfo\/B$/, route =>
        route.fulfill({ json: info("B", { mode: "remux" }) })) });
      const video = page.locator("#playerVideo");
      const resume = () => page.evaluate(() => __emitMedia("loadedmetadata"));
      const waitForGeneratedSource = () => page.waitForFunction(() => new URL(document.querySelector("#playerVideo").src || location.href).pathname === "/synthetic/B");
      try {
        await resume();
        await video.evaluate(node => { node.currentTime = 42.25; });
        await choose(page, "B"); await waitForGeneratedSource();
        await choose(page, "A"); await sourceIs(page, "A"); await resume();
        assert.equal(await video.evaluate(node => node.currentTime), 42.25, "a return to the direct file must apply its latest playback position");

        await choose(page, "B"); await waitForGeneratedSource();
        assert.equal(await video.evaluate(node => new URL(node.src).searchParams.get("t")), "73", "an unready generated file cannot replace its saved checkpoint");
        await resume();
        await video.evaluate(node => { node.currentTime = 8.5; });
        await choose(page, "A"); await sourceIs(page, "A");
        await choose(page, "B"); await waitForGeneratedSource(); await resume();
        assert.deepEqual(await video.evaluate(node => [new URL(node.src).searchParams.get("t"), node.currentTime]),
          ["81", 0.5], "a return to the generated file must preserve its absolute position and fractional offset");

        await choose(page, "A"); await sourceIs(page, "A"); await resume();
        await video.evaluate(node => { node.currentTime = 0; });
        await choose(page, "B"); await waitForGeneratedSource();
        await choose(page, "A"); await sourceIs(page, "A"); await resume();
        assert.equal(await video.evaluate(node => node.currentTime), 42.25, "an incidental zero must not replace the checkpoint");

        await page.locator("#playerTimeJumpButton").click();
        const position = page.getByRole("dialog", { name: "跳到时间", exact: true }).getByLabel("播放位置", { exact: true });
        await position.fill("0"); await position.press("Enter");
        assert.equal(await video.evaluate(node => node.currentTime), 0);
        await choose(page, "B"); await waitForGeneratedSource();
        await choose(page, "A"); await sourceIs(page, "A"); await resume();
        assert.equal(await video.evaluate(node => node.currentTime), 0, "an explicit restart at zero must replace the checkpoint");

        await page.getByRole("checkbox", { name: "播完自动播放下一个文件" }).check();
        await video.evaluate(node => { node.currentTime = node.duration; __emitMedia("ended"); });
        await waitForGeneratedSource();
        assert.equal(await video.evaluate(node => new URL(node.src).searchParams.has("t")), false, "auto-next must start at zero even when the next file has a session checkpoint");
      } finally { await page.close(); }
    });
    await run("file switching restores a precise checkpoint near the start", async () => {
      const page = await open();
      const video = page.locator("#playerVideo");
      try {
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        await page.locator("#playerTimeJumpButton").click();
        const position = page.getByRole("dialog", { name: "跳到时间", exact: true }).getByLabel("播放位置", { exact: true });
        await position.fill("3.25"); await position.press("Enter");
        assert.equal(await video.evaluate(node => node.currentTime), 3.25);
        await choose(page, "B"); await sourceIs(page, "B");
        await choose(page, "A"); await sourceIs(page, "A");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await video.evaluate(node => node.currentTime), 3.25,
          "an exact checkpoint recorded in this player must retain its position near the start");
      } finally { await page.close(); }
    });
    await run("persisted return preserves a pending direct resume position", async () => {
      const page = await open();
      try {
        await choose(page, "B"); await sourceIs(page, "B");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 0);
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await page.waitForFunction(() => __readSignals.length === 3);
        await sourceIs(page, "B");
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 73, "leaving before metadata must not turn a pending resume into zero");
        assert.equal(await page.evaluate(() => __media.plays.length), 1, "leaving before metadata must preserve the pending autoplay intent");
      } finally { await page.close(); }
    });
    await run("persisted return keeps an explicitly paused pending source paused", async () => {
      const page = await open();
      try {
        await page.evaluate(() => {
          __emitMedia("loadedmetadata");
          document.querySelector("#playerVideo").pause();
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await page.waitForFunction(() => __readFinished.length === 2); await tick(page);
        // Leave again while the explicitly paused restore still awaits metadata.
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await page.waitForFunction(() => __readFinished.length === 3); await tick(page);
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 31);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true);
        assert.equal(await page.evaluate(() => __media.plays.length), 1, "an explicitly paused restore must not become autoplay while waiting for metadata");
      } finally { await page.close(); }
    });
    await run("keyboard pause before metadata survives persisted return", async () => {
      const page = await open();
      try {
        await page.keyboard.press("Space");
        await page.keyboard.press("Space");
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true);
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await page.waitForFunction(() => __readFinished.length === 2); await tick(page);
        await page.evaluate(() => __emitMedia("loadedmetadata"));
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.currentTime), 31);
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true, "explicit keyboard pause while loading must survive page return");
        assert.equal(await page.evaluate(() => __media.plays.length), 1);
      } finally { await page.close(); }
    });
    await run("keyboard pause prevents late remux metadata and canplay autoplay", async () => {
      const page = await open(), remux = hold("B", info("B", { mode: "remux", label: "Synthetic remux" }));
      try {
        await choose(page, "B"); await remux.requested; remux.release();
        await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
        await page.keyboard.press("k");
        await page.evaluate(() => { __emitMedia("loadedmetadata"); __emitMedia("canplay"); });
        assert.equal(await page.locator("#playerVideo").evaluate(video => video.paused), true, "late readiness events must not undo explicit keyboard pause");
        assert.equal(await page.evaluate(() => __media.plays.length), 1);
      } finally { remux.release(); await page.close(); }
    });
    assert(checks > 0, `no player fixture cases matched: ${casePattern}`);
    assert.deepEqual(faults, []);
    console.log(`Web player lifecycle fixture passed (${checks} cases; ${realPlyr ? "actual bundled Plyr, " : ""}controlled media, synthetic API; no real decoding)`);
    return { checks };
  } finally {
    for (const receiver of progressReceivers) clearTimeout(receiver.timer);
    for (const gate of held) gate.release();
    await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [input, seconds] of [["0", 0], ["90.25", 90.25], ["1:23.5", 83.5], ["1:02:03.25", 3723.25], ["1：23", 83], ["120:00", 7200]]) assert.equal(parsePlaybackTimeInput(input), seconds);
  for (const input of [null, "", "-1", "1e2", "Infinity", "1:60", "1:60:00", "0:0:0:0", "9007199254740992", "1: 3"]) assert.equal(parsePlaybackTimeInput(input), null);
  const caseOption = process.argv.find(value => value.startsWith("--case="));
  await runWebPlayerFixture({ casePattern: caseOption?.slice(7) || "" });
  if (!caseOption) {
    const source = fs.readFileSync(path.join(publicRoot, "js", "player-page.js"), "utf8").replace(/\r\n/g, "\n");
    for (const negative of [
      { name: "player startup respects manual selection", marker: 'document.documentElement.classList.remove("app-module-loading");', replacement: "", failure: /player shell must be usable while the secondary move lookup is held/ },
      { name: "player startup respects manual selection", marker: "if (!initialSelection.isCurrent()) return;", replacement: "", failure: /late move recovery must not start a second file after a manual selection/ },
      { name: "player cleanup retry handles completed receipts", marker: "        rememberMoveJob(job);\n        continue;", replacement: "        rememberMoveJob(job);", failure: /the cleanup receipt must be applied without polling/ },
      { name: "player cleanup retry ignores a late poll receipt", marker: "      controller.signal.throwIfAborted();\n      job = requireMoveJob", replacement: "      job = requireMoveJob", failure: /a retired migration receipt must not replace the remembered status/ },
      { name: "player move recovery retires a late remembered job lookup", marker: "  startupWorkInterrupted ||= Boolean(initialWorkSelection?.isCurrent());\n", replacement: "", failure: /must wait for refreshed work details before play-info/ },
      { name: "player move recovery retires a late completed work refresh", marker: "applyCompletedMoveJob(job, request.signal)", replacement: "applyCompletedMoveJob(job)", failure: /a retired completed work refresh must not replace/ },
      { name: "latest play-info ignores abort old success", marker: "const request = playInfoRequests.begin();", replacement: "const request = createLatestRequestGate().begin();", failure: /late play-info must not replace/ },
      { name: "metadata belongs to latest file", marker: "const sourceEvents = { once: true, signal: controller.signal };", replacement: "const sourceEvents = { once: true };", failure: /replaced source must not apply/ },
      { name: "old success cannot clear latest play error", marker: " && attemptId === playbackAttempt", replacement: "", failure: /earlier success must not clear/ },
      { name: "pending direct keyboard seeks", marker: "const seekTarget = pendingSourcePosition ?? target;", replacement: "const seekTarget = target;", failure: /pending keyboard seeks must accumulate/ },
      { name: "direct fallback before metadata", marker: "if (pendingSourcePosition != null) return clampSeekTime(pendingSourcePosition);", replacement: "", failure: /compatibility fallback must keep the pending direct resume/ },
      { name: "paused direct fallback", marker: "const autoPlay = pendingSourceAutoPlay ?? (!els.video.paused && !els.video.ended);", replacement: "const autoPlay = true;", failure: /a paused direct source must not autoplay/ },
      { name: "deferred compatibility start resumes the live position", marker: "      pendingSourcePosition = null;\n      pendingSourceAutoPlay = null;", replacement: "      if (mode === 'direct') pendingSourcePosition = null;\n      pendingSourceAutoPlay = null;", failure: /live position after deferred compatibility metadata/ },
      { name: "persisted return preserves a pending direct resume", marker: "pendingSourceAutoPlay ?? (hasPreparedPlayback ? (!els.video.paused && !els.video.ended) : true)", replacement: "hasPreparedPlayback ? (!els.video.paused && !els.video.ended) : true", failure: /leaving before metadata must preserve the pending autoplay/ },
      { name: "keyboard pause before metadata survives", marker: "if (pendingSourcePosition != null) pendingSourceAutoPlay = false;", replacement: "", failure: /explicit keyboard pause while loading must survive/ },
      { name: "direct terminal seek before metadata", marker: "if (bounded && appliedTarget >= directDuration) pauseVideoPlayback();", replacement: "", failure: /a pending seek to the end must apply the terminal position/ },
      { name: "direct terminal seek after metadata", marker: "&& Number.isFinite(elementDuration) && elementDuration > 0) return elementDuration;", replacement: "&& false) return elementDuration;", failure: /ready direct seeks must clamp to decoded duration/ },
      { name: "direct terminal seek after metadata", marker: "if (target >= els.video.duration) pauseVideoPlayback();", replacement: "", failure: /an explicit seek to the end must stop/ },
      { name: "passive resume direct", marker: "passiveResumePosition = passive ? resumePosition : null;", replacement: "passiveResumePosition = null;", failure: /an unplayed resume must not replace progress/ },
      { name: "passive resume delayed file receipt: rounded", marker: "Boolean(sessionCheckpoint || savedPosition > 5)", replacement: "(sessionCheckpoint?.confirmed ?? savedPosition > 5)", failure: /a late receipt must settle the restored frame/ },
      { name: "passive resume delayed file receipt: account revision", marker: 'JSON.stringify([account.owner, account.revision, currentWork?.id || "", videoId])', replacement: "videoId", failure: /a local resume must belong to the same account revision/ },
      { name: "final progress replay restarts", marker: "setVideoSourceAt(0, { autoPlay: true, replay: true });", replacement: "els.video.play();", failure: /replay must discard the old generated stream offset/ },
      { name: "final progress natural ending", marker: "\n  reportProgress(null, { force: true, skipPending: true });", replacement: "", failure: /natural completion must save once/ },
      { name: "final progress keyboard pause", marker: "\n    reportProgress(null, { force: true, skipPending: true });", replacement: "", failure: /a keyboard pause must save the new frame/ },
      { name: "final progress pause reuses", marker: "if (options.skipPending && checkpoint.inFlight) return;", replacement: "", failure: /a pause at the active seek must not duplicate/ },
      { name: "final progress leaves", marker: "else if (checkpoint.confirmed) return;", replacement: "", failure: /an acknowledged paused checkpoint must not be sent again/ },
      { name: "final progress bypasses", marker: "reportProgress(null, { force: true, keepalive: true });", replacement: "reportProgress(null, { keepalive: true });", failure: /final progress must bypass/ },
      { name: "final progress bypasses", marker: "...(options.keepalive ? { keepalive: true } : {}),", replacement: "", failure: /final progress must request delivery/ },
      { name: "final progress bypasses", marker: "if (options.keepalive && lastKeepaliveProgress?.source === playbackSourceController", replacement: "if (false && lastKeepaliveProgress?.source === playbackSourceController", failure: /paired exit events must not duplicate/ },
      { name: "final progress pagehide alone", marker: 'window.addEventListener("pagehide", () => {\n  flushPlaybackProgress();', replacement: 'window.addEventListener("pagehide", () => {', failure: /a genuine replay at zero must replace/ },
      { name: "final progress hidden document", marker: 'if (document.visibilityState === "hidden") flushPlaybackProgress();', replacement: "", failure: /backgrounding must flush/ },
      { name: "final progress file switching", marker: "async function playVideo(video, options = {}) {\n  reportProgress(null, { force: true });", replacement: "async function playVideo(video, options = {}) {\n  reportProgress();", failure: /switching files must flush the old file/ }
    ]) {
      assert(source.includes(negative.marker), `negative must change the current implementation: ${negative.name}`);
      await assert.rejects(() => runWebPlayerFixture({ casePattern: negative.name, sourceOverride: source.replaceAll(negative.marker, negative.replacement) }), { name: "AssertionError", message: negative.failure });
      console.log(`PASS negative control detects missing ${negative.name}`);
    }
  }
}
