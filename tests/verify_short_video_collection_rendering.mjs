import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(project, "public");
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
assert(executablePath, "private Chromium fixture requires Chrome or Edge");
const unexpected = [];
let browser, base;
const linkedRetryVideoId = "v55";
const linkedRetryWatchPath = `/api/short-videos/${linkedRetryVideoId}/watch`;
function entryVideo(index) {
  return { id: `v${index}`, title: `Synthetic ${index}`, author: { name: "Synthetic", secUid: "author" },
    coverUrl: `/synthetic/full-cover-${index}.svg`, streamUrl: `/synthetic/video-${index}.mp4`, durationMs: 10000,
    stats: { likes: 0 }, actions: {} };
}
function entryApi(url) {
  const collection = { id: "A", name: "Synthetic", itemCount: 96 };
  const page = offset => ({ collection, videos: Array.from({ length: 48 }, (_, i) => entryVideo(offset + i)),
    total: 96, hasMore: offset === 0, nextCursor: offset === 0 ? "next" : null });
  if (url.pathname === "/api/modules") return { modules: [{ id: "short-videos", title: "短视频", order: 50,
    client: { web: { href: "/short-videos", view: "shortVideos" } } }] };
  if (url.pathname === "/api/short-videos/collections") return { collections: [collection], total: 1 };
  if (url.pathname === "/api/short-videos/collections/A/videos") return page(url.searchParams.has("cursor") ? 48 : 0);
  if (url.pathname === "/api/short-videos/authors") return { authors: [], total: 0, hasMore: false };
  if (url.pathname === "/api/short-videos/summary") return { totals: {}, authors: [], sources: [] };
  if (url.pathname === "/api/short-videos") return { videos: page(0).videos, total: 48, hasMore: false };
  assert.fail(`Unexpected actual-entry API: ${url.pathname}`);
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://fixture");
    const send = (body, type) => { res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); };
    if (req.method === "PUT" && url.pathname === linkedRetryWatchPath) {
      assert.equal(url.search, "");
      assert.equal(req.headers["content-type"], "application/json");
      let body = "";
      for await (const chunk of req.setEncoding("utf8")) body += chunk;
      const watch = JSON.parse(body);
      assert.deepEqual(watch, { progressMs: 0, completed: true }, "linked gallery checkpoints only its synthetic completion");
      return send(JSON.stringify({ ok: true, videoId: linkedRetryVideoId,
        watch: { ...watch, completedCount: 1, lastWatchedAt: "2026-01-02T00:00:00.000Z" } }), "application/json");
    }
    if (url.pathname.startsWith("/api/")) {
      assert.equal(req.method, "GET", "unmodeled mutations may not reach the actual-entry synthetic API");
      return send(JSON.stringify(entryApi(url)), "application/json");
    }
    if (url.pathname.startsWith("/short-videos")) return send(await fs.promises.readFile(path.join(publicRoot, "index.html")), "text/html");
    if (url.pathname.startsWith("/synthetic/")) return send('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320"><rect width="240" height="320" fill="#739183"/></svg>', "image/svg+xml");
    if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    const file = path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
    assert(file.startsWith(`${publicRoot}${path.sep}`), "private static path stays within public");
    return send(await fs.promises.readFile(file), file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "application/octet-stream");
  } catch (error) {
    unexpected.push(`${req.url}: ${error.message}`);
    if (!res.destroyed) { res.writeHead(500); res.end(error.message); }
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
base = `http://127.0.0.1:${server.address().port}`;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  const linkedVideoRetry = {};
  for (const stage of ["list", "detail"]) linkedVideoRetry[stage] = await verifyActualLinkedVideoRetry(stage);
  assert.deepEqual(unexpected, []);
  console.log(JSON.stringify({ fixture: "short-video-linked-retry", linkedVideoRetry }));
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }

async function verifyActualLinkedVideoRetry(stage) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", error => unexpected.push(`linked video ${stage}: ${error.message}`));
  const collectionPath = "/short-videos/collections/A";
  const videoId = linkedRetryVideoId;
  const linkedPath = `${collectionPath}/videos/${videoId}`;
  const message = stage === "list" ? "合成清单暂不可读" : "合成作品暂不可读";
  let listReads = 0, detailReads = 0;
  await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  await page.route(url => url.pathname === `/api${collectionPath}/videos`, async route => {
    listReads++;
    if (stage === "list" && listReads === 1) return route.fulfill({ status: 502, json: { error: message } });
    return route.continue();
  });
  await page.route(url => url.pathname === `/api${linkedPath}`, async route => {
    detailReads++;
    if (stage === "detail" && detailReads === 1) return route.fulfill({ status: 502, json: { error: message } });
    const poster = entryVideo(55).coverUrl;
    const video = { ...entryVideo(55), mediaType: "gallery", galleryItems: [{ type: "image", url: poster }] };
    return route.fulfill({ json: { collection: { id: "A" }, video, prevId: "", nextId: "" } });
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  try {
    await page.goto(`${base}${linkedPath}`, { waitUntil: "domcontentloaded" });
    assert.equal(new URL(page.url()).pathname, linkedPath, "cold error keeps the original collection video URL");
    const retry = page.getByRole("button", { name: stage === "list" ? "重新加载" : "重试打开作品", exact: true });
    const watchResponse = page.waitForResponse(response => new URL(response.url()).pathname === linkedRetryWatchPath
      && response.request().method() === "PUT");
    void watchResponse.catch(() => {});
    await retry.click();
    await page.locator('.short-video-reel-panel.is-current[data-video-id="v55"]').waitFor({ timeout: 5000 });
    assert.equal(new URL(page.url()).pathname, linkedPath);
    assert.deepEqual([listReads, detailReads], stage === "list" ? [2, 1] : [1, 2], "retry starts at the failed read and opens the same video");
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    assert.equal((await watchResponse).status(), 200, "the linked gallery receives a synthetic watch receipt");
    return { listReads, detailReads, path: linkedPath };
  } finally { await page.close(); }
}
