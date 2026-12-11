import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert(executablePath, "installed Chromium required");
const path = "android-client/www/platform/content-index/channel-views.js";
const original = execFileSync("git", ["show", `f110040d02b1eb579461248da9960e97370fa4d2:${path}`], { cwd: root, encoding: "utf8" });
const current = fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const method = /^  async function renderMediaDetail\([\s\S]*?(?=^  function renderGalleryMedia\()/m;
const currentMethod = /^  async function renderMediaDetail\([\s\S]*?(?=^  function (?:applyGalleryMediaMeta|renderGalleryMedia)\()/m;
assert(method.test(original) && currentMethod.test(current));
const legacy = current.replace(currentMethod, () => original.match(method)[0]);
const server = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"],
  { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
const serverExit = once(server, "exit");
const measureEpisodeEntry = process.argv.includes("--measure-episode-list-entry");
const onlyEpisodeEntry = measureEpisodeEntry || process.argv.includes("--episode-list-entry-only");
const seriesKey = "synthetic-detail-reuse-series";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const args = process.argv.slice(2);
assert(args.every(arg => ["--baseline-only", "--current-first", "--episode-list-entry-only", "--measure-episode-list-entry"].includes(arg)));
const baselineOnly = args.includes("--baseline-only");
const variants = baselineOnly ? [true] : args.includes("--current-first") ? [false, true] : [true, false];
const cases = onlyEpisodeEntry ? [] : variants.map(previous => ({ previous, episodeEntryOnly: false }));
if (onlyEpisodeEntry || !baselineOnly) cases.push({ previous: false, episodeEntryOnly: true });
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(Error("private fixture startup timed out")), 10000);
    server.stdout.on("data", bytes => {
      output += bytes;
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(output);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    });
    server.once("error", error => { clearTimeout(timer); reject(error); });
    server.once("exit", code => { clearTimeout(timer); reject(Error(`private fixture exited (${code})`)); });
  });
  browser = await chromium.launch({ executablePath, headless: true });
  for (const { previous, episodeEntryOnly } of cases) {
    const total = episodeEntryOnly ? 960 : 480, position = episodeEntryOnly ? 730 : 250;
    const episodes = Array.from({ length: total }, (_, index) => ({
      id: `synthetic-reuse-${index + 1}`, seriesKey, seriesName: "合成影集", type: "tv", mediaKind: "tv",
      title: `合成影集 S01E${String(index + 1).padStart(3, "0")}`, ext: "mkv", size: 40000000, category: "合成",
      coverUrl: "/fixture/poster/movie-one.svg", updatedAt: "2026-11-01T00:00:00Z", playable: false
    }));
    const detailItem = { ...episodes[position - 1], type: "media", exists: false, streamUrl: "", progress: null, relativePath: "synthetic/target.mkv" };
    const endpoint = `/api/gallery-media/${detailItem.id}`;
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(10000);
    const faults = [], scans = [], details = [];
    const allowFresh = Promise.withResolvers(), allowEarlyScan = Promise.withResolvers(),
      allowFailedScan = Promise.withResolvers(), allowRetryConfirmation = Promise.withResolvers(),
      allowChanged = Promise.withResolvers();
    let phase = "cold";
    page.on("pageerror", error => faults.push(error.message));
    await page.route(url => url.origin !== origin, route => route.abort());
    if (previous) await page.route(url => url.pathname.endsWith("/platform/content-index/channel-views.js"),
      route => route.fulfill({ contentType: "text/javascript", body: legacy }));
    await page.route(url => url.pathname === endpoint, async route => {
      const currentPhase = phase;
      details.push(currentPhase);
      if (currentPhase === "warm") await allowFresh.promise;
      if (currentPhase === "retry-after-error") await allowRetryConfirmation.promise;
      if (currentPhase === "changed") await allowChanged.promise;
      if (["cold-offline", "offline", "cache-blocked-offline"].includes(currentPhase)) {
        return route.fulfill({ status: 503, json: { error: "合成离线" } });
      }
      if (currentPhase === "cache-blocked-foreign") {
        return route.fulfill({ json: { item: { ...detailItem, id: "synthetic-foreign-detail" } } });
      }
      const extension = { changed: "mp4", "cache-blocked-online": "webm" }[currentPhase];
      const item = extension ? { ...detailItem, ext: extension } : detailItem;
      return route.fulfill({ json: { item } });
    });
    await page.route(url => url.pathname === "/api/image-library/items" && url.searchParams.get("tvView") === "episodes", async route => {
      const query = new URL(route.request().url()).searchParams;
      const offset = Number(query.get("offset") || 0);
      const limit = Math.min(240, Number(query.get("limit")));
      const forNavigation = episodeEntryOnly ? phase !== "episode-list-browse" : query.get("sort") === "title" && !query.has("q");
      const shifted = phase === "episode-list-shifted";
      const episodeRows = shifted ? [...episodes.slice(1), { ...episodes.at(-1), id: "synthetic-added-tail" }] : episodes;
      const items = (episodeEntryOnly || forNavigation) ? episodeRows.slice(offset, offset + limit) : [episodes[position - 1]];
      const body = JSON.stringify({ mode: "tv", tvView: "episodes", seriesKey, items, offset, limit,
        total: (episodeEntryOnly || forNavigation) ? total : 1, scannedAt: "2026-11-01T00:00:00Z",
        listRevision: shifted ? "synthetic-detail-reuse-v2" : "synthetic-detail-reuse-v1",
        ...(episodeEntryOnly ? { sort: "title", category: "合成", query: "" } : {}),
        facets: { categories: [], people: [] }, seriesSummary: { title: "合成影集", episodeCount: total } });
      if (forNavigation) {
        const currentPhase = phase;
        const scanCount = scans.filter(scan => scan.phase === currentPhase).length + 1;
        scans.push({ phase: currentPhase, offset, count: items.length, bytes: Buffer.byteLength(body) });
        if (scanCount === 1 && currentPhase === "fast-fresh") await allowEarlyScan.promise;
        if (scanCount === 1 && currentPhase === "retry-in-flight") await allowFailedScan.promise;
        if (currentPhase === "offline" || (scanCount === 1 && currentPhase === "retry-in-flight")
          || (scanCount <= 2 && currentPhase === "retry-after-error")) {
          return route.fulfill({ status: 503, json: { error: "合成目录暂不可用" } });
        }
        await delay(70);
      }
      await route.fulfill({ contentType: "application/json", body });
    });
    try {
      const response = await page.request.post(`${origin}/fixture/new-run?scenario=media-layout`);
      assert(response.ok(), await response.text());
      const url = new URL((await response.json()).url, origin);
      if (episodeEntryOnly) {
        url.hash = `channel?mode=tv&tvView=episodes&seriesKey=${seriesKey}&sort=title&category=${encodeURIComponent("合成")}`;
        phase = "episode-list-browse";
        await page.goto(url.href);
        const cards = page.locator(".media-episode-card");
        await cards.first().waitFor();
        while (await cards.count() < position) {
          const previousCount = await cards.count();
          const more = page.locator("#viewContent > .channel-more:enabled");
          await more.evaluate(button => button.click());
          await page.waitForFunction(count => document.querySelectorAll(".media-episode-card").length > count, previousCount);
        }
        const selected = cards.nth(position - 1);
        assert.match(await selected.textContent(), new RegExp(`第 ${position} 集`));
        const ready = page.locator(".media-episode-nav[data-state=ready]");
        phase = "episode-list-stable";
        const start = performance.now();
        await selected.evaluate(card => card.click());
        await ready.waitFor();
        const elapsedMs = Math.round(performance.now() - start);
        assert.match(await ready.textContent(), new RegExp(`第 ${position} / ${total} 集`));
        const measured = scans.filter(scan => scan.phase === "episode-list-stable");
        assert.equal(details.filter(value => value === "episode-list-stable").length, 1);
        console.log(JSON.stringify({ entry: measureEpisodeEntry ? "baseline" : "current", elapsedMs,
          offsets: measured.map(read => read.offset), rows: measured.reduce((sum, read) => sum + read.count, 0),
          bytes: measured.reduce((sum, read) => sum + read.bytes, 0) }));
        if (measureEpisodeEntry) assert.deepEqual(measured.map(read => read.offset), [0, 240, 480, 720]);
        else {
          assert.deepEqual(measured.map(read => [read.offset, read.count]), [[position - 2, 3]]);
          phase = "episode-list-browse";
          await page.locator(".media-back-action").tap();
          await selected.waitFor();
          await page.waitForLoadState("networkidle");
          phase = "episode-list-shifted";
          await selected.evaluate(card => card.click());
          await ready.waitFor();
          assert.match(await ready.textContent(), new RegExp(`第 ${position - 1} / ${total} 集`));
          assert.deepEqual(scans.filter(scan => scan.phase === "episode-list-shifted").map(read => read.offset), [position - 2, 0, 240, 480, 720]);
        }
        assert.deepEqual(faults, []);
        continue;
      }
      url.hash = `channel?mode=tv&tvView=episodes&seriesKey=${seriesKey}&q=250`;
      await page.goto(url.href);
      const card = page.locator(".media-episode-card");
      const readyNav = page.locator(".media-episode-nav[data-state=ready]");
      if (!previous) phase = "cold-offline";
      await card.tap();
      if (!previous) {
        const retry = page.getByRole("button", { name: "重新读取详情", exact: true });
        await retry.waitFor();
        assert.match(await page.getByRole("alert").textContent(), /合成离线/);
        const failedUrl = page.url();
        const historyLength = await page.evaluate(() => history.length);
        phase = "cold";
        await retry.tap();
        await readyNav.waitFor();
        assert.equal(page.url(), failedUrl);
        assert.equal(await page.evaluate(() => history.length), historyLength);
        assert.deepEqual(details.slice(0, 2), ["cold-offline", "cold"]);
        console.log("Android Chromium cold detail retries the selected episode in place without adding a history entry");
      }
      await readyNav.waitFor();
      assert.match(await readyNav.textContent(), /第 250 \/ 480 集/);
      const cacheModule = await page.evaluate(() => performance.getEntriesByType("resource")
        .find(entry => new URL(entry.name).pathname.endsWith("/js/cache.js"))?.name);
      assert(cacheModule);
      await page.waitForFunction(async ({ cacheModule, endpoint }) => {
        const { readCachedJson } = await import(cacheModule);
        return Boolean((await readCachedJson(location.origin, endpoint))?.payload?.item);
      }, { cacheModule, endpoint });
      const reopen = async (next) => {
        await page.locator(".media-back-action").tap();
        await card.waitFor();
        phase = next;
        await card.tap();
      };
      const waitConfirmed = () => page.waitForFunction(() => Boolean(document.querySelector(".media-episode-nav"))
        && !document.getElementById("viewMeta").textContent.includes("缓存"));
      const phaseOffsets = (name) => scans.filter(scan => scan.phase === name).map(scan => scan.offset);
      const holdResponseCache = () => page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
          const open = indexedDB.open("fanhao-android-cache");
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        const started = Promise.withResolvers(), released = Promise.withResolvers();
        const transaction = db.transaction("responses", "readwrite");
        const store = transaction.objectStore("responses");
        let holding = true;
        transaction.oncomplete = () => { db.close(); released.resolve(); };
        transaction.onabort = () => { db.close(); released.reject(transaction.error); };
        window.releaseFixtureResponseCache = () => { holding = false; return released.promise; };
        function keepOpen() {
          store.count("synthetic-held-transaction").onsuccess = () => {
            started.resolve();
            if (holding) keepOpen();
          };
        }
        keepOpen();
        await started.promise;
      });
      await reopen("warm");
      await readyNav.waitFor();
      assert.match(await page.locator("#viewMeta").textContent(), /缓存/u);
      const mounted = await readyNav.elementHandle();
      const playSurface = await page.locator(".media-native-play-surface").elementHandle();
      const started = performance.now();
      allowFresh.resolve();
      await waitConfirmed();
      await readyNav.waitFor();
      const postRefreshMs = Math.round(performance.now() - started);
      const retainedNav = await mounted.evaluate(node => node.isConnected);
      const retainedPlay = await playSurface.evaluate(node => node.isConnected);
      assert.equal(retainedNav, !previous);
      assert.equal(retainedPlay, !previous);
      const reads = scans.filter(scan => scan.phase === "warm");
      assert.deepEqual(reads.map(read => read.offset), previous ? [0, 240, 0, 240] : [0, 240]);
      assert.equal(details.filter(value => value === "warm").length, 1, "fresh detail itself remains required");
      assert.deepEqual(faults, []);
      console.log(JSON.stringify({ variant: previous ? "baseline" : "current", postRefreshMs, retainedNav, retainedPlay,
        requests: reads.length, rows: reads.reduce((sum, item) => sum + item.count, 0),
        bytes: reads.reduce((sum, item) => sum + item.bytes, 0) }));
      if (!previous) {
        await reopen("fast-fresh");
        const pendingNav = await page.locator(".media-episode-nav").elementHandle();
        await waitConfirmed();
        assert.equal(await pendingNav.evaluate(node => node.isConnected), true);
        assert.deepEqual(phaseOffsets("fast-fresh"), [0]);
        allowEarlyScan.resolve();
        await readyNav.waitFor();
        assert.deepEqual(phaseOffsets("fast-fresh"), [0, 240], "early detail shares the pending scan");

        await reopen("retry-in-flight");
        const retryNav = await page.locator(".media-episode-nav").elementHandle();
        await waitConfirmed();
        allowFailedScan.resolve();
        await readyNav.waitFor();
        assert.equal(await retryNav.evaluate(node => node.isConnected), true);
        assert.deepEqual(phaseOffsets("retry-in-flight"), [0, 0, 240], "a pending failure retries once after confirmation");

        await reopen("retry-after-error");
        const failedNav = await page.locator(".media-episode-nav[data-state=error]").elementHandle();
        const failedRetry = page.waitForResponse(response => response.status() === 503
          && new URL(response.url()).pathname === "/api/image-library/items");
        allowRetryConfirmation.resolve();
        await failedRetry;
        await page.locator(".media-episode-nav[data-state=error]").waitFor();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.deepEqual(phaseOffsets("retry-after-error"), [0, 0], "a second failure does not schedule another automatic retry");
        await page.getByRole("button", { name: "重新读取集数" }).tap();
        await readyNav.waitFor();
        assert.equal(await failedNav.evaluate(node => node.isConnected), true);
        assert.deepEqual(phaseOffsets("retry-after-error"), [0, 0, 0, 240], "manual retry remains available after the automatic retry");

        await reopen("offline");
        await page.locator(".media-episode-nav[data-state=error]").waitFor();
        await page.getByText("电脑端暂时连不上，当前显示的是本地缓存媒体信息。", { exact: true }).waitFor();
        assert.match(await page.locator("#viewMeta").textContent(), /缓存/u);
        assert.deepEqual(phaseOffsets("offline"), [0], "offline detail cannot trigger an automatic scan retry");

        await reopen("changed");
        await readyNav.waitFor();
        const oldNav = await readyNav.elementHandle();
        allowChanged.resolve();
        await waitConfirmed();
        await readyNav.waitFor();
        assert.equal(await oldNav.evaluate(node => node.isConnected), false);
        assert.match(await page.locator("#viewMeta").textContent(), /MP4/u);
        assert.deepEqual(phaseOffsets("changed"), [0, 240, 0, 240], "changed detail uses the normal replacement");

        phase = "episode-picker";
        const pickerTrigger = page.getByRole("button", { name: "选集", exact: true });
        const picker = page.getByRole("dialog", { name: "选集", exact: true });
        await pickerTrigger.tap();
        await picker.getByRole("button", { name: "250 · 合成影集 S01E250" }).waitFor();
        assert.equal(await picker.getByRole("button", { name: "250 · 合成影集 S01E250" }).getAttribute("aria-current"), "true");
        const bounds = await picker.boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 844);
        await picker.getByRole("textbox", { name: "目录序号" }).fill("４７０");
        await picker.getByRole("button", { name: "定位" }).tap();
        const target = picker.getByRole("button", { name: "470 · 合成影集 S01E470" });
        await target.waitFor();
        assert.equal(await target.evaluate(node => node === document.activeElement), true);
        assert.deepEqual(phaseOffsets("episode-picker"), [240, 456], "picker jumps directly between bounded directory pages");
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        await picker.waitFor({ state: "detached" });
        assert.equal(await pickerTrigger.evaluate(node => node === document.activeElement), true);
        assert.match(await readyNav.textContent(), /第 250 \/ 480 集/);
        console.log("Android Chromium episode picker displays the current episode, jumps to episode 470 and restores trigger focus");

        const withHeldCache = async (next, inspect) => {
          await page.locator(".media-back-action").tap();
          await card.waitFor();
          await holdResponseCache();
          try {
            phase = next;
            const started = performance.now();
            const response = page.waitForResponse(value => new URL(value.url()).pathname === endpoint, { timeout: 2500 })
              .catch(() => null);
            await card.tap();
            const result = await response;
            assert(result, `${next}: ${details.filter(value => value === next).length} network detail requests with the cache transaction held`);
            return await inspect(result, started);
          } finally {
            await page.evaluate(() => window.releaseFixtureResponseCache());
          }
        };
        const surface = page.locator(".media-native-play-surface");
        const { freshSurface, firstPaintMs } = await withHeldCache("cache-blocked-online", async (online, started) => {
          assert.equal(online.status(), 200);
          await waitConfirmed();
          assert.match(await page.locator("#viewMeta").textContent(), /WEBM/u);
          return { freshSurface: await surface.elementHandle(), firstPaintMs: Math.round(performance.now() - started) };
        });
        await page.waitForFunction(async ({ cacheModule, endpoint }) => {
          const { readCachedJson } = await import(cacheModule);
          return (await readCachedJson(location.origin, endpoint))?.payload?.item?.ext === "webm";
        }, { cacheModule, endpoint });
        assert.equal(await freshSurface.evaluate(node => node.isConnected), true, "late cache cannot replace confirmed detail");
        assert.equal(details.filter(value => value === "cache-blocked-online").length, 1);

        for (const [mode, status] of [["cache-blocked-offline", 503], ["cache-blocked-foreign", 200]]) {
          await withHeldCache(mode, async response => {
            assert.equal(response.status(), status);
            assert.equal(await surface.count(), 0, "an unusable network result waits for local fallback");
          });
          await surface.waitFor();
          await page.getByText("电脑端暂时连不上，当前显示的是本地缓存媒体信息。", { exact: true }).waitFor();
          assert.match(await page.locator("#viewMeta").textContent(), /WEBM.*缓存/u);
          assert.equal(details.filter(value => value === mode).length, 1);
        }
        console.log(`Android Chromium media detail rendered fresh in ${firstPaintMs} ms while IndexedDB was held and fell back to cache on HTTP error or wrong media ID`);
        assert.deepEqual(faults, []);
      }
    } finally {
      for (const gate of [allowFresh, allowEarlyScan, allowFailedScan, allowRetryConfirmation, allowChanged]) gate.resolve();
      await page.close();
    }
  }
} finally {
  await browser?.close();
  server.kill();
  await serverExit;
}
