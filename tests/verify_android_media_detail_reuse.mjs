import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert(executablePath, "installed Chromium required");
const server = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"],
  { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
const serverExit = once(server, "exit");
const onlyEpisodeEntry = process.argv.includes("--episode-list-entry-only");
const seriesKey = "synthetic-detail-reuse-series";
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
  for (const episodeEntryOnly of onlyEpisodeEntry ? [true] : [false, true]) {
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
    let phase = "cold";
    page.on("pageerror", error => faults.push(error.message));
    await page.route(url => url.origin !== origin, route => route.abort());
    await page.route(url => url.pathname === endpoint, async route => {
      const currentPhase = phase;
      details.push(currentPhase);
      if (["cold-offline", "offline"].includes(currentPhase)) {
        return route.fulfill({ status: 503, json: { error: "合成离线" } });
      }
      return route.fulfill({ json: { item: detailItem } });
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
        scans.push({ phase: currentPhase, offset, count: items.length });
        if (currentPhase === "offline") {
          return route.fulfill({ status: 503, json: { error: "合成目录暂不可用" } });
        }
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
        const ready = page.locator(".media-episode-nav[data-state=ready]");
        phase = "episode-list-stable";
        await selected.evaluate(card => card.click());
        await ready.waitFor();
        assert.equal(details.filter(value => value === "episode-list-stable").length, 1);
        phase = "episode-list-browse";
        await page.locator(".media-back-action").tap();
        await selected.waitFor();
        await page.waitForLoadState("networkidle");
        phase = "episode-list-shifted";
        await selected.evaluate(card => card.click());
        await ready.waitFor();
        assert.deepEqual(faults, []);
        continue;
      }
      url.hash = `channel?mode=tv&tvView=episodes&seriesKey=${seriesKey}&q=250`;
      await page.goto(url.href);
      const card = page.locator(".media-episode-card");
      const readyNav = page.locator(".media-episode-nav[data-state=ready]");
      phase = "cold-offline";
      await card.tap();
      const retry = page.getByRole("button", { name: "重新读取详情", exact: true });
      await retry.waitFor();
      const failedUrl = page.url();
      const historyLength = await page.evaluate(() => history.length);
      phase = "cold";
      await retry.tap();
      await readyNav.waitFor();
      assert.equal(page.url(), failedUrl);
      assert.equal(await page.evaluate(() => history.length), historyLength);
      assert.deepEqual(details.slice(0, 2), ["cold-offline", "cold"]);
      console.log("Android Chromium cold detail retries the selected episode in place without adding a history entry");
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
      const phaseOffsets = (name) => scans.filter(scan => scan.phase === name).map(scan => scan.offset);
      await reopen("offline");
      await page.locator(".media-episode-nav[data-state=error]").waitFor();
      assert.deepEqual(phaseOffsets("offline"), [0], "offline detail cannot trigger an automatic scan retry");
      assert.deepEqual(faults, []);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  server.kill();
  await serverExit;
}
