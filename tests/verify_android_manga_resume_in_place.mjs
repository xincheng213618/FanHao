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
const id = "fixture-manga-layout-1", chapterIndex = 1, target = 142, total = 180;
const endpoint = `/api/manga/${id}/chapters/${chapterIndex}`;
const poster = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="760"><rect width="360" height="760" fill="#507886"/></svg>';
const images = Array.from({ length: total }, (_, i) => ({
  index: i + 1, name: `合成第 ${i + 1} 页`, width: 360, height: 760, url: `/synthetic/manga-page-${i + 1}.svg`
}));
const payload = { comic: { id, title: "合成长篇漫画" }, chapter: { index: chapterIndex, title: "合成章节", imageCount: total,
  images, navigation: { position: chapterIndex, total: 3, next: { index: 2, title: "下话" } } } };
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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    page.setDefaultTimeout(10000);
    const requests = [], faults = [];
    let phase = "online";
    page.on("pageerror", error => faults.push(error.message));
    await page.route(url => url.origin !== origin, route => route.abort());
    await page.route(url => url.pathname === endpoint, async route => {
      requests.push(phase);
      if (phase === "offline") return route.fulfill({ status: 503, json: { error: "合成离线" } });
      await route.fulfill({ json: payload });
    });
    await page.route(url => url.pathname.startsWith("/synthetic/manga-page-"),
      route => route.fulfill({ contentType: "image/svg+xml", body: poster }));
    await page.addInitScript(({ id, chapterIndex, target, total }) => {
      const runId = location.pathname.split("/")[2];
      localStorage.setItem(`gallery-navigation-fixture:${runId}:fanhao.android.mangaReadingProgress.v1`, JSON.stringify({
        [id]: { chapterIndex, pageIndex: target, pageTotal: total, updatedAt: "2026-10-01", source: location.origin, owner: "guest" }
      }));
    }, { id, chapterIndex, target, total });
    const response = await page.request.post(`${origin}/fixture/new-run?scenario=manga-layout`);
    assert(response.ok(), await response.text());
    const url = new URL((await response.json()).url, origin);
    url.hash = `mangaChapter?id=${id}&chapterIndex=${chapterIndex}`;
    await page.goto(url.href);
    const resume = page.locator(".manga-reader-resume");
    await resume.waitFor();
    await page.waitForFunction(() => document.querySelector(".manga-reader-page img")?.naturalWidth > 0);
    const cacheModule = await page.evaluate(() => performance.getEntriesByType("resource")
      .find(entry => new URL(entry.name).pathname.endsWith("/js/cache.js"))?.name);
    assert(cacheModule);
    await page.waitForFunction(async ({ cacheModule, endpoint, total }) => {
      const { readCachedJson } = await import(cacheModule);
      return (await readCachedJson(location.origin, endpoint))?.payload?.chapter?.images?.length === total;
    }, { cacheModule, endpoint, total });
    assert.equal(requests.length, 1);
    await resume.tap();
    await page.waitForFunction(target => {
      const node = document.querySelector(`[data-manga-page-position="${target}"]`);
      const top = node?.getBoundingClientRect().top;
      const progress = document.querySelector(".manga-reader-progress-track")?.getAttribute("aria-valuenow");
      return top >= 0 && top < innerHeight / 2 && progress === String(target);
    }, target);
    assert.equal(requests.length, 1, "resume request budget");
    assert.deepEqual(faults, []);
    phase = "offline";
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".manga-cache-notice").waitFor();
    await resume.waitFor();
    const offlineReads = requests.length;
    await resume.tap();
    await page.waitForFunction(target => document.querySelector(".manga-reader-progress-track")?.getAttribute("aria-valuenow") === String(target), target);
    assert.equal(requests.length, offlineReads, "resuming cached pages does not repeat a failed refresh");
    assert.deepEqual(faults, []);
  } finally {
    await page.close();
  }
} finally {
  await browser?.close();
  server.kill();
  await serverExit;
}
