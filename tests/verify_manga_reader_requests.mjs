import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Private loopback server, actual /manga index/host/module and Chromium.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");

export async function runMangaReaderFixture() {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"]
    .filter(Boolean).find(value => fs.existsSync(value));
  assert(executablePath, "Chrome or Edge required for the private manga browser fixture");
  const faults = [], unexpected = [];
  let browser;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), key = `${url.pathname}${url.search}`;
    if (url.pathname.startsWith("/api/")) {
      const owner = String(req.headers["x-fixture-owner"] || "guest");
      // The default synthetic guest represents a trusted loopback connection.
      res.setHeader("X-FanHao-Account-Owner", owner);
      res.setHeader("X-FanHao-Account-Role", owner === "guest" ? "guest" : "user");
      res.setHeader("X-FanHao-Library-Admin", owner === "guest" ? "1" : "0");
    }
    try {
      assert.equal(req.method, "GET", `unexpected fixture mutation: ${req.method} ${key}`);
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      if (url.pathname === "/api/accounts/status") {
        sendJson(res, { user: null });
        return;
      }
      if (url.pathname === "/api/manga/jobs") { sendJson(res, { jobs: [] }); return; }
      const chapterMatch = /^\/api\/manga\/([^/]+)\/chapters\/([^/]+)$/.exec(url.pathname);
      if (chapterMatch) { sendJson(res, { comic: comic(chapterMatch[1]), chapter: chapter(chapterMatch[1], Number(chapterMatch[2])) }); return; }
      const comicMatch = /^\/api\/manga\/([^/]+)$/.exec(url.pathname);
      if (comicMatch) { sendJson(res, { comic: comic(comicMatch[1]), update: { status: "idle" } }); return; }
      if (url.pathname === "/api/manga") { sendJson(res, { comics: [comic("C"), comic("D")] }); return; }
      if (url.pathname === "/api/modules") { sendJson(res, { product: { id: "suite" }, modules: [] }); return; }
      if (url.pathname.startsWith("/api/")) { unexpected.push(key); sendJson(res, { error: "unexpected synthetic API" }, 404); return; }
      if (url.pathname.startsWith("/synthetic/")) {
        sendText(res, `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1400"><rect width="100%" height="100%" fill="#729b7c"/></svg>`, "image/svg+xml", "public, max-age=86400"); return;
      }
      const target = /^\/manga(?:\/|$)/.test(url.pathname) ? path.join(publicRoot, "index.html") : path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
      assert(target.startsWith(`${publicRoot}${path.sep}`), "static fixture paths must stay inside public");
      const type = target.endsWith(".html") ? "text/html; charset=utf-8" : target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : target.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
      sendText(res, await fs.promises.readFile(target), type);
    } catch (error) { unexpected.push(`${key}: ${error.message}`); if (!res.destroyed) sendJson(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", error => faults.push(error.message));
    await page.goto(`${base}/manga`);
    await page.locator('.manga-card').filter({ hasText: 'Comic C' }).locator('.manga-card-open').click();
    await detailTitle(page, "Comic C");
    await page.locator('.manga-chapter-row button').nth(1).click();
    await readerTitle(page, "Comic C", "Chapter 2");
    await fitImagesReady(page);
    assert.equal(await progress(page, "C"), 2);

    await page.goto(`${base}/manga/C`);
    await detailTitle(page, "Comic C");
    await page.locator('.manga-detail [data-action="read"]').click();
    await readerTitle(page, "Comic C", "Chapter 2");
    await fitImagesReady(page);
    assert.deepEqual(faults, []);
    assert.deepEqual(unexpected, []);
    console.log("PASS manga opens a chapter and resumes it after reopening the comic");
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

async function detailTitle(page, title) { await page.waitForFunction(value => document.querySelector(".manga-detail h1")?.textContent === value, title, { timeout: 5000 }); }
async function readerTitle(page, title, chapterTitle) { await page.waitForFunction(([title, chapter]) => document.querySelector(".manga-reader-identity strong")?.textContent === title && document.querySelector(".manga-reader-identity span")?.textContent === chapter, [title, chapterTitle], { timeout: 5000 }); }
async function progress(page, id) { return page.evaluate(id => JSON.parse(localStorage.getItem("fanhao.manga.progress:guest") || "{}")[id] ?? null, id); }
async function fitImagesReady(page) {
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('.manga-reader-pages img')];
    return images.length > 1 && images.slice(0, 2).every(image => image.complete && image.naturalWidth > 0);
  }, null, { timeout: 5000 });
}
function sendText(res, body, type, cache = "no-store") { if (res.destroyed) return; res.writeHead(200, { "Content-Type": type, "Cache-Control": cache }); res.end(body); }
function sendJson(res, body, status = 200) { if (res.destroyed) return; res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); }
function comic(id) {
  return { id, title: `Comic ${id}`, site: "fixture", author: "Synthetic", sourceUrl: `https://example.invalid/${id}`, coverUrl: `/synthetic/${id}/cover.svg`, chapterCount: 2, doneChapterCount: 2, imageCount: 6, downloadedCount: 6, failedCount: 0, updatedAt: "2026-01-01T00:00:00Z",
    chapters: [1, 2].map(index => ({ index, title: `Chapter ${index}`, status: "done", imageCount: 3, downloadedCount: 3 })) };
}
function chapter(id, index, imageCount = 3) { return { index, title: `Chapter ${index}`, images: Array.from({ length: imageCount }, (_, page) => ({ url: `/synthetic/${id}/${index}/${page + 1}.svg` })) }; }

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runMangaReaderFixture();
