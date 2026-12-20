import assert from "node:assert/strict";
import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const publicRoot = fileURLToPath(new URL("../public/", import.meta.url));
const executablePath = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"
].find(candidate => candidate && fs.existsSync(candidate));
assert(executablePath, "private Chromium fixture requires Chrome or Edge");

const coverUrl = "/fixture-cover.svg";
const count = 144;
const pageSize = 48;
const unexpected = [];

function video(index) {
  const galleryItems = Array.from({ length: index === 0 ? 6 : 1 }, (_, item) => ({
    type: "image", url: index === 0 ? `${coverUrl}?frame=${item}` : coverUrl
  }));
  return {
    id: `fixture-${index}`, title: `Synthetic post ${index}`,
    author: { name: "Synthetic author", secUid: "fixture-author" }, coverUrl,
    mediaType: "gallery", galleryItems,
    stats: {}, actions: {}
  };
}

function api(url, method) {
  const watch = url.pathname.match(/^\/api\/short-videos\/(fixture-\d+)\/watch$/);
  if (method === "PUT" && watch) return { videoId: watch[1], watch: { progressMs: 0, completed: true } };
  assert.equal(method, "GET");
  if (url.pathname === "/api/modules") return { modules: [] };
  if (url.pathname === "/api/short-videos/collections") return { collections: [] };
  if (url.pathname === "/api/short-videos/summary") return { totals: {}, authors: [], sources: [] };
  if (url.pathname === "/api/short-videos/authors") return { authors: [], total: 0, hasMore: false };
  if (url.pathname === "/api/short-videos/authors/resolve") return { author: video(0).author };
  if (url.pathname === "/api/short-videos") {
    const offset = Number(url.searchParams.get("cursor") || url.searchParams.get("offset") || 0);
    const end = Math.min(count, offset + pageSize);
    return {
      videos: Array.from({ length: end - offset }, (_, i) => video(offset + i)),
      total: count, hasMore: end < count, nextCursor: end < count ? String(end) : null
    };
  }
  const detail = url.pathname.match(/^\/api\/short-videos\/fixture-(\d+)(\/adjacent)?$/);
  assert(detail, `unexpected private API ${url.pathname}`);
  const index = Number(detail[1]);
  const previous = index > 0 ? video(index - 1) : null;
  const next = index < count - 1 ? video(index + 1) : null;
  if (detail[2]) return { video: url.searchParams.get("direction") === "prev" ? previous : next };
  return { video: video(index), prevId: previous?.id || "", nextId: next?.id || "", prevVideo: previous, nextVideo: next };
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://fixture");
    const send = (body, type) => {
      response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
      response.end(body);
    };
    if (url.pathname.startsWith("/api/")) return send(JSON.stringify(api(url, request.method)), "application/json");
    if (url.pathname === "/fixture-cover.svg") {
      return send('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320"><rect width="240" height="320" fill="#718d86"/></svg>', "image/svg+xml");
    }
    if (url.pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    const pathname = url.pathname.startsWith("/short-videos") ? "/index.html" : url.pathname;
    const file = path.resolve(publicRoot, `.${pathname}`);
    assert(file.startsWith(publicRoot), "private static request stays under public");
    const type = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript", ".svg": "image/svg+xml" };
    return send(await fs.promises.readFile(file), type[path.extname(file)] || "application/octet-stream");
  } catch (error) {
    unexpected.push(`${request.method} ${request.url}: ${error.message}`);
    if (!response.destroyed) {
      response.writeHead(500);
      response.end(error.message);
    }
  }
});

let browser;
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-features=BackForwardCache"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", error => unexpected.push(error.message));
  await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  const galleryUrl = `${origin}/short-videos/fixture-0`;
  const gallerySelector = '.short-video-reel-panel.is-current .short-video-gallery-player[data-gallery-count="6"]';
  const gallery = page.locator(gallerySelector);
  await page.goto(galleryUrl);
  await gallery.waitFor();
  await page.getByRole("button", { name: "暂停图集", exact: true }).click();
  await gallery.getByRole("tab", { name: "查看第 6 项，共 6 项，图片" }).click();
  const verifyGalleryReturn = async () => {
    const restored = page.locator(`${gallerySelector}[data-gallery-index="5"][aria-busy="false"]`);
    await restored.waitFor();
    assert.equal(await restored.getAttribute("data-gallery-playback-paused"), "1");
    assert.equal(await restored.locator(".short-video-gallery-track > img").getAttribute("src"), `${coverUrl}?frame=5`);
  };
  await verifyGalleryReturn();
  await page.reload();
  await verifyGalleryReturn();
  const freshTab = await context.newPage();
  await freshTab.goto(galleryUrl);
  await freshTab.locator(`${gallerySelector}[data-gallery-index="0"][aria-busy="false"]`).waitFor();
  await freshTab.close();
  assert.deepEqual(unexpected, []);
  console.log("Short-video gallery reload and isolated tab playback passed.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
