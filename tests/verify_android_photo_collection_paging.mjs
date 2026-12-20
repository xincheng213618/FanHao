import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import { createImageLibraryService } from "../src/modules/content-index/server/image-library-service.js";

const executable = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
assert(executable, "Chrome or Edge is required for the Android collection fixture");
const count = 5600;
const rows = Array.from({ length: count * 2 }, (_, i) => {
  const index = Math.floor(i / 2), collection = `合成收藏 ${String(index + 1).padStart(4, "0")}`;
  return { id: `synthetic-album-${i + 1}`, title: `${collection} 第 ${i % 2 + 1} 期`,
    sourceRoot: "synthetic-root", rootLabel: "合成目录", relativePath: `${collection}/第 ${i % 2 + 1} 期`, collectionId: `synthetic-root|${collection}`,
    category: index % 3 ? "国模" : "我喜欢的", subCategory: "合成子分类", personName: "合成人物",
    size: 2000 + index, imageCount: 12, coverUrl: "/fixture/poster/photo-one.svg",
    updatedAt: new Date(Date.UTC(2026, 9, 5) - i * 60000).toISOString() };
});
const revision = 1;
const snapshot = { scannedAt: "synthetic-library", photoSets: rows, mediaItems: [] };
const oracle = createImageLibraryService({
  cachePreparedQueries: true,
  clampInteger(value, fallback, min, max) {
    const number = Number.parseInt(String(value ?? ""), 10);
    return Math.min(max, Math.max(min, Number.isFinite(number) ? number : fallback));
  },
  getImageLibraryIndex: () => snapshot, getImageLibraryRevision: () => revision,
  maxItemLimit: 5000,
  galleryMediaRootStatuses: () => [], photoSetRootStatuses: () => [], imageReaderCacheStatus: () => ({}),
  mangaService: { cacheDirs: () => [], publicSummary: value => value, rootStatus: () => ({ root: "", exists: false }) },
  metadataService: {}, photoSetService: { coverUrl: () => "" }, photoCollectionRootValue: "synthetic"
});
const service = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"], { cwd: new URL("../", import.meta.url), stdio: ["ignore", "pipe", "inherit"] });
const exited = new Promise(resolve => service.once("exit", resolve));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Synthetic service start timed out")), 15000);
    service.once("error", error => { clearTimeout(timer); reject(error); });
    service.once("exit", code => { clearTimeout(timer); reject(new Error(`Synthetic service exited ${code}`)); });
    let output = "";
    service.stdout.on("data", data => { output += data; const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output); if (url) { clearTimeout(timer); resolve(url[0]); } });
  });
  const created = await fetch(`${origin}/fixture/new-run?scenario=photo-categories`, { method: "POST" });
  assert.equal(created.status, 200);
  const run = await created.json();
  const entry = `${origin}${run.url}#channel?mode=photo&photoView=collections&category=all`;
  browser = await chromium.launch({ executablePath: executable, headless: true });
  await verifyPagingAndCompatibility(origin, entry);
} finally {
  await browser?.close(); service.kill("SIGTERM"); await Promise.race([exited, delay(3000)]);
}

async function verifyPagingAndCompatibility(origin, entry) {
  for (const scenario of ["old server and offline cache", "flat offline append"]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const requests = [], errors = [];
    let protocol = scenario === "old server and offline cache" ? "reject" : "flat";
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.route("**/*", async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin || !["GET", "HEAD"].includes(request.method())) {
          errors.push(`${request.method()} ${url.origin}${url.pathname}`);
          return route.abort();
        }
        if (url.pathname !== "/api/image-library/items" || url.searchParams.get("mode") !== "photo") return route.continue();
        requests.push(url);
        if (protocol === "offline") return route.abort();
        const dtoUrl = new URL(url);
        if (protocol === "reject" && dtoUrl.searchParams.has("collectionPage")) return route.fulfill({ status: 400, json: { error: "不支持合集分页参数" } });
        return route.fulfill({ json: oracle.itemsPayload(dtoUrl) });
      });
      await page.goto(entry);
      const cards = page.locator(".photo-collection-card");
      await cards.first().waitFor();
      const initial = requests[0], limit = Number(initial.searchParams.get("limit"));
      const titles = () => cards.locator("strong").allTextContents();
      const offset = url => Number(url.searchParams.get("offset"));
      const opted = url => url.searchParams.get("collectionPage") === "1";
      const expected = visible => {
        const url = new URL(initial);
        url.searchParams.set("limit", String(visible));
        return oracle.itemsPayload(url).items.map(item => item.title);
      };
      const waitForCount = count => page.waitForFunction(count => document.querySelectorAll(".photo-collection-card").length === count, count);
      const cached = (url, flat) => page.waitForFunction(async ({ path, flat }) => {
        const { readCachedJson } = await import(new URL("./js/cache.js", location.href));
        const entry = await readCachedJson(location.origin, path);
        return Boolean(entry?.payload) && (entry.payload.collectionPage === true) === flat;
      }, { path: url.pathname + url.search, flat });
      const more = page.locator(".channel-more");
      assert.deepEqual(await titles(), expected(limit));
      if (scenario === "old server and offline cache") {
        assert.deepEqual(requests.map(opted), [true, false], "an explicit legacy rejection retries once without the opt-in");
        await cached(requests[1], false);
        const { pathname, search } = initial;
        assert.equal(await page.evaluate(async path => {
          const { readCachedJson } = await import(new URL("./js/cache.js", location.href));
          return await readCachedJson(location.origin, path);
        }, pathname + search), null, "legacy response must not contaminate the flat key");
        protocol = "offline";
        await page.reload(); await waitForCount(limit);
        await page.locator("[data-channel-cache-notice]").waitFor();
        assert.deepEqual(await titles(), expected(limit));
        assert.deepEqual(requests.map(opted), [true, false, true], "offline network failure does not probe the legacy endpoint");
      } else if (scenario === "flat offline append") {
        await more.click(); await waitForCount(limit * 2);
        await cached(requests[0], true); await cached(requests[1], true);
        protocol = "offline";
        await page.reload(); await waitForCount(limit);
        await page.locator("[data-channel-cache-notice]").waitFor();
        await more.click(); await waitForCount(limit * 2);
        assert.deepEqual(await titles(), expected(limit * 2));
        assert.deepEqual(requests.map(offset), [0, limit, 0, limit]);
        assert(requests.every(opted), "modern offline page cache retains the flat cursor namespace");
      }
      assert.deepEqual(errors, []);
      console.log(`PASS ${scenario}`);
    } finally {
      await page.close();
    }
  }
}
