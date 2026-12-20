// Optional real-codec pass for verify_short_video_management.mjs --with-playback.
// Only synthetic frames created under the disposable manager fixture are served.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createFileServer } from "../../src/platform/server/file-server.js";
import { createStaticFileServer } from "../../src/platform/server/static-files.js";
import { notFound, sendJson } from "../../src/platform/server/responses.js";

export function createMediaFixture(media) {
  assert(path.basename(path.dirname(media)).startsWith("fanhao-sv-management-"));
  const files = createFileServer({ mimeTypes: { ".mp4": "video/mp4" }, normalizeExt: ext => ext, notFound });
  const assets = createStaticFileServer({
    publicDir: fileURLToPath(new URL("../../public/", import.meta.url)),
    normalizeExt: file => path.extname(file).toLowerCase(), notFound,
    mimeTypes: { ".svg": "image/svg+xml", ".js": "text/javascript", ".html": "text/html", ".css": "text/css",
      ".png": "image/png", ".mp4": "video/mp4" }
  });
  function finishDownload(db, id, day) {
    assert.match(id, /^\d+$/);
    const video = path.join(media, id + ".mp4");
    const cover = path.join(media, id + ".jpg");
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-n", "-f", "lavfi",
      "-i", "testsrc2=size=180x320:rate=15:duration=20", "-an", "-c:v", "libx264", "-preset", "ultrafast",
      "-threads", "1", "-pix_fmt", "yuv420p", "-movflags", "+faststart", video, "-frames:v", "1", cover
    ], { windowsHide: true, timeout: 20000 });
    const result = db.prepare(`UPDATE links SET status='downloaded',downloaded_at=?,local_file_paths=?,
      desc='本地入库测试',author_nickname='模拟作者',metadata_json='{}',duration_ms=20000,
      actual_width=180,actual_height=320,actual_codec='h264',actual_frame_rate=15
      WHERE aweme_id=?`).run(`2026-01-0${day}T03:04:05+08:00`, JSON.stringify([video, cover]), id);
    assert.equal(result.changes, 1);
  }
  return {
    finishDownload,
    services: {
      mediaStreamService: { serveVideo: files.serveRangedFile },
      mediaResponseService: { serveImageAsync: (res, file) => files.serveInlineFile(res, file.path, "image/jpeg") }
    },
    async handle(req, res, url, runtime) {
      res.setHeader("X-FanHao-Account-Owner", "guest");
      res.setHeader("X-FanHao-Library-Admin", "1");
      if (url.pathname === "/api/modules") { sendJson(res, 200, { modules: [] }); return true; }
      if (url.pathname.startsWith("/api/")) return false;
      if (await runtime.routeMedia(req, res, url)) return true;
      await assets.serveStatic(req, res, url.pathname);
      return true;
    },
    async stop() { await Promise.all([assets.stop(), files.stop()]); }
  };
}

export async function verifyImportedPlayback(origin, ids) {
  const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(file => file && fs.existsSync(file));
  assert(executablePath, "This test requires Chromium");
  const browser = await chromium.launch({ executablePath, headless: true });
  const issues = [];
  const streams = new Set();
  const writes = [];
  try {
    const context = await browser.newContext({ extraHTTPHeaders: { "X-Fixture-Role": "host" } });
    context.setDefaultTimeout(10000);
    await context.route("**/*", route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      issues.push("Unexpected external request");
      return route.abort();
    });
    context.on("page", tab => tab.on("pageerror", error => issues.push(error.message)));
    context.on("response", res => {
      const path = new URL(res.url()).pathname;
      if (path.startsWith("/media/short-video/") && res.status() === 206) streams.add(path.split("/").at(-1));
      if (path.endsWith("/watch") && res.ok()) writes.push(path);
      if (res.status() >= 400 && path !== "/favicon.ico") issues.push(`${path} ${res.status()}`);
    });
    const admin = await context.newPage();
    await admin.goto(origin + "/short-videos/manage/downloads");
    await admin.locator('[data-status="downloaded"]').click();
    // While the filter is in flight, the previous first page can already
    // contain one playable record. Wait for the accepted filter itself.
    await admin.locator('[data-status="downloaded"][aria-pressed="true"]').waitFor();
    const links = admin.getByRole("link", { name: /^播放 / });
    await links.first().waitFor();
    assert.equal(await links.count(), 2);
    const [fromQueue] = await Promise.all([context.waitForEvent("page"), links.first().click()]);
    const playing = tab => tab.waitForFunction(() => {
      const player = document.querySelector(".short-video-reel-panel.is-current video.short-video-player");
      return player && !player.paused && player.videoWidth === 180 && player.videoHeight === 320 && player.currentTime > 0.1;
    });
    await playing(fromQueue);
    await fromQueue.close();
    await admin.close();
    const page = await context.newPage();
    await page.goto(origin + "/short-videos");
    await page.getByRole("button", { name: "开始刷" }).click();
    await playing(page);
    const first = new URL(page.url()).pathname;
    const other = ids.find(id => !first.endsWith("/" + id));
    assert(ids.some(id => first.endsWith("/" + id)));
    await page.keyboard.press("ArrowDown");
    await page.waitForURL(url => url.pathname === "/short-videos/" + other);
    await playing(page);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector(".is-current video.short-video-player")?.currentTime > 3);
    await page.locator(".short-video-browser .short-video-close").click();
    await page.getByRole("button", { name: "接着刷" }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "接着刷" }).click();
    await page.waitForURL(url => url.pathname === "/short-videos/" + other);
    await playing(page);
    const time = await page.locator(".is-current video.short-video-player").evaluate(el => el.currentTime);
    assert(time > 3, `Expected resumed video progress, got ${time}`);
    assert(writes.some(path => path.endsWith(`/${other}/watch`)), "the watch writer confirms the seek");
    assert.deepEqual(streams, new Set(ids));
    assert.deepEqual(issues, []);
    console.log("Two synthetic H.264 works passed HTTP ranged playback, admin handoff, next, seek and reload resume.");
  } catch (error) {
    console.error({ issues, streams, writes });
    throw error;
  } finally {
    await browser.close();
  }
}
