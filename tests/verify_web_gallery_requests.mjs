import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual Web host/modules and Chromium; all API responses/images are synthetic.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");

export async function runGalleryReaderFixture() {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
  assert(executablePath, "Chrome or Edge required for the private browser fixture");
  const faults = [];
  let browser;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname.startsWith("/api/")) {
      const owner = req.headers["x-fixture-owner"] || "guest";
      // The default fixture session is a guest connecting directly over loopback.
      res.setHeader("X-FanHao-Account-Owner", owner);
      res.setHeader("X-FanHao-Library-Admin", owner === "guest" ? "1" : "0");
    }
    try {
      if (url.pathname === "/api/photo-sets/A") {
        sendJson(res, { album: { ...album("A", 0, 6), imageRevision: "1".repeat(24) } });
        return;
      }
      if (url.pathname === "/api/image-library/items") {
        sendJson(res, { items: [listItem("A"), listItem("B")], count: 2, total: 2, facets: {} });
        return;
      }
      if (url.pathname === "/api/modules") { sendJson(res, { product: { id: "suite" }, modules: [] }); return; }
      if (url.pathname === "/api/image-library/summary") { sendJson(res, { totals: { photoSets: 2, manga: 1 }, facets: {}, scannedAt: "synthetic", cache: null }); return; }
      if (url.pathname.startsWith("/synthetic/")) {
        sendText(res, `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="#729b7c"/></svg>`, "image/svg+xml", "public, max-age=86400"); return;
      }
      const target = /^\/photo(?:\/|$)/.test(url.pathname) ? path.join(publicRoot, "index.html")
        : path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
      assert(target.startsWith(`${publicRoot}${path.sep}`));
      sendText(res, await fs.promises.readFile(target), target.endsWith(".html") ? "text/html; charset=utf-8" : target.endsWith(".js") ? "text/javascript" : "text/css");
    } catch (error) { if (!res.destroyed) { res.writeHead(500); res.end(error.message); } }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", error => faults.push(error.message));
    await page.goto(`${base}/photo?photoView=albums`);
    await clickAlbum(page, "A");
    await readerTitle(page, "Album A");
    const resume = page.locator(".gallery-photo-resume-button");
    await page.locator(".gallery-reader-open").click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    await resume.waitFor();

    await page.locator(".gallery-reader-back").click();
    await page.goto(`${base}/photo?photoView=albums`);
    await clickAlbum(page, "A");
    await readerTitle(page, "Album A");
    await resume.click();
    const image = page.locator('.gallery-image-pager-stage img[src*="/synthetic/A/3.svg"]');
    await image.evaluate(img => img.decode());
    assert.deepEqual(faults, []);
    console.log("PASS gallery opens an album and resumes the saved image");
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

async function clickAlbum(page, id) { await page.getByRole("button").filter({ hasText: `Album ${id}` }).click(); }
async function readerTitle(page, title) { await page.waitForFunction(text => document.querySelector(".gallery-reader-title strong")?.textContent === text, title, { timeout: 5000 }); }
function sendText(res, body, type, cache = "no-store") { res.writeHead(200, { "Content-Type": type, "Cache-Control": cache }); res.end(body); }
function sendJson(res, body, status = 200) { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); }
function listItem(id) { return { id, type: "photo", title: `Album ${id}`, category: "fixture", imageCount: 6, coverUrl: `/synthetic/${id}/cover.svg` }; }
function album(id, offset, limit) { return { ...listItem(id), images: Array.from({ length: limit }, (_, i) => ({ index: offset + i + 1, name: `synthetic ${offset + i + 1}`, url: `/synthetic/${id}/${offset + i + 1}.svg` })) }; }

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runGalleryReaderFixture();
