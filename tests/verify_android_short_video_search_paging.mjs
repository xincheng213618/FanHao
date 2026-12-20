import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual Android shell and routes on a private server, with synthetic pages.
const www = fileURLToPath(new URL("../android-client/www/", import.meta.url));
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert(executablePath, "installed private Chromium required");
const errors = [];
const server = createServer((request, response) => {
  try {
    const url = new URL(request.url, "http://fixture");
    if (url.pathname === "/favicon.ico") { response.writeHead(204); response.end(); return; }
    const filename = path.resolve(www, `.${url.pathname === "/" ? "/index.html" : url.pathname}`);
    assert(filename.startsWith(www));
    const source = fs.readFileSync(filename);
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(filename)];
    response.writeHead(200, { "Content-Type": type || "application/octet-stream", "Cache-Control": "no-store" });
    response.end(source);
  } catch (error) { errors.push(error.message); response.destroy(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
const videos = Array.from({ length: 31 }, (_, index) => ({ id: `video-${index}`, title: `影片 ${index}`, streamUrl: `/fixture-video/${index}.mp4` }));
const authors = Array.from({ length: 43 }, (_, index) => ({ secUid: `author-${index}`, name: `fixture ${index}`, count: 43 - index }));
const videoCards = ".short-video-mobile-card-wrap";

async function open() {
  const context = await browser.newContext({ viewport: { width: 390, height: 600 }, isMobile: true });
  await context.addInitScript(() => {
    localStorage.setItem("fanhao.serverUrl", location.origin);
    window.__native = [];
    window.Capacitor = { Plugins: { FanHaoPlayer: { async playShortFeed(payload) {
      __native.push(payload);
      return { opened: true, canceled: true };
    } } } };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message));
  await page.route(url => url.origin !== base, route => route.abort());
  const requests = [];
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    const query = url.searchParams;
    if (url.pathname === "/api/short-videos" || url.pathname === "/api/short-videos/authors") {
      const kind = url.pathname.endsWith("/authors") ? "authors" : "videos";
      const offset = Number(query.get("offset") || 0), limit = Number(query.get("limit") || 0);
      const media = query.get("media");
      requests.push({ kind, query: query.get("q"), source: query.get("source"), media, offset, limit });
      const records = kind === "authors" ? authors : videos;
      const envelope = { [kind]: records.slice(offset, offset + limit), total: records.length, hasMore: offset + limit < records.length };
      return route.fulfill({ json: { source: query.get("source") || "all", offset, ...envelope } });
    }
    if (url.pathname === "/api/modules") return route.fulfill({ json: { modules: [] } });
    if (url.pathname === "/api/library") return route.fulfill({ json: { people: [], works: [], totals: {}, user: {}, availableRoots: [], access: { mode: "loopback" } } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`${base}/#shortVideoSearch?source=all&query=fixture&tab=all`);
  await rows(page, videoCards, 12);
  await page.waitForLoadState("networkidle");
  return { page, requests, close: () => context.close() };
}

const rows = (page, selector, count) => page.waitForFunction(({ selector, count }) => document.querySelectorAll(selector).length >= count, { selector, count });
const offsets = (fixture, kind) => fixture.requests.filter(item => item.kind === kind && item.limit !== 6).map(item => item.offset);
const scrollEnd = page => page.evaluate(async () => {
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
});

try {
  browser = await chromium.launch({ executablePath, headless: true });
  const after = await open();
  try {
    const { page } = after;
    await page.locator(`${videoCards}[data-video-id="video-0"] button`).click();
    await page.waitForFunction(() => __native.length === 1);
    const firstLaunch = await page.evaluate(() => __native[0]);
    assert.equal(firstLaunch.nextOffset, 12);
    assert.equal(firstLaunch.hasMore, true);
    await scrollEnd(page); await rows(page, videoCards, 24);
    await scrollEnd(page); await rows(page, videoCards, 31);
    assert.deepEqual(await page.locator(videoCards).evaluateAll(cards => cards.map(card => card.dataset.videoId)), videos.map(video => video.id));
    assert.deepEqual(offsets(after, "videos"), [0, 12, 24]);
    assert(after.requests.every(request => request.query === "fixture"));
    await page.locator(`${videoCards}[data-video-id="video-30"] button`).click();
    await page.waitForFunction(() => __native.length === 2);
    const launch = await page.evaluate(() => __native[1]);
    assert.equal(launch.startId, "video-30");
    assert.equal(launch.nextOffset, 31);
    assert.equal(launch.hasMore, false);
    assert.equal(new URL(launch.feedUrl).searchParams.get("q"), "fixture");
    console.log("Current all tab: 31/31 videos, 3 list requests at offsets 0/12/24, native handoff at EOF.");
  } finally { await after.close(); }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
