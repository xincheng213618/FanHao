import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-subtitles-browser-"));
const mediaPath = path.join(temporary, "neutral.mp4");
const ffmpeg = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=0x263d36:s=320x180:r=2", "-t", "60", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-y", mediaPath], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
assert.equal(ffmpeg.status, 0, `synthetic neutral media generation failed: ${ffmpeg.stderr || ffmpeg.error || ""}`);
const media = fs.readFileSync(mediaPath);
const work = { id: "subtitle-work", title: "中性字幕验证视频", relativePath: "fixture", videos: ["a", "b"].map((id) => ({ id: `subtitle-${id}`, name: `TEST-001 中性片段 ${id}.mp4`, playable: true, ext: ".mp4", size: media.length, relativePath: `fixture/${id}.mp4` })), infos: [], images: [], infoSummary: { code: "错误的人物资料" }, people: [] };
const uploaded = [];
const extraTracks = new Map();
function track(id, label, language = "zh", autoSelect = false) { return { id, label, language, autoSelect, format: "srt", match: "exact", source: "local", url: `/api/works/subtitle-work/subtitles/vtt/${id}?videoId=subtitle-a`, downloadUrl: `/api/works/subtitle-work/subtitles/original/${id}?videoId=subtitle-a` }; }
function tracks(videoId) { return (videoId === "subtitle-a" ? [track("zh", "简体中文 · 精确匹配", "zh-Hans", true), track("en", "English", "en"), { ...track("ambiguous", "中文 · 待核对"), match: "manual" }, ...extraTracks.values()] : []); }
function time(seconds) { const value = Math.max(0, seconds); return `00:00:${String(Math.floor(value)).padStart(2, "0")}.000`; }
function vtt(id, offset) {
  const text = id === "en" ? "English subtitle fixture" : id === "uploaded" ? "本地字幕验证" : "中文字幕测试";
  const cues = [[5, 9], [21, 29], [40, 49]].filter(([, end]) => end + offset > 0).map(([start, end]) => `${time(start + offset)} --> ${time(end + offset)}\n${text}\n`);
  return `WEBVTT\n\n${cues.join("\n")}`;
}
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture");
  if (url.pathname === "/fixture-media.mp4") {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
    const start = Number(range?.[1] || 0), end = range?.[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
    res.writeHead(range ? 206 : 200, { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": end - start + 1, ...(range ? { "Content-Range": `bytes ${start}-${end}/${media.length}` } : {}) }); res.end(media.subarray(start, end + 1)); return;
  }
  if (url.pathname.includes("/subtitles/vtt/")) { res.writeHead(200, { "Content-Type": "text/vtt; charset=utf-8" }); res.end(vtt(url.pathname.split("/").at(-1), Number(url.searchParams.get("offsetSeconds")) || 0)); return; }
  if (url.pathname.includes("/subtitles/original/")) { res.writeHead(200, { "Content-Type": "application/x-subrip", "Content-Disposition": 'attachment; filename="fixture.srt"' }); res.end("1\n00:00:05,000 --> 00:00:09,000\nneutral fixture\n"); return; }
  if (url.pathname.startsWith("/api/")) {
    let payload = {};
    if (url.pathname === "/api/works/subtitle-work") payload = { work };
    else if (url.pathname.startsWith("/api/playinfo/")) payload = { mode: "direct", streamUrl: "/fixture-media.mp4", duration: 60 };
    else if (url.pathname.endsWith("/subtitles")) payload = { query: "TEST-001", tracks: tracks(url.searchParams.get("videoId")) };
    else if (url.pathname.endsWith("/subtitles/search")) {
      payload = { source: "SubtitleCat", query: url.searchParams.get("query"), results: [{ id: "result-1", title: 'TEST-001 <img> 中性测试字幕', pageUrl: "https://www.subtitlecat.com/subs/fixture.html" }] };
    } else if (url.pathname.endsWith("/files")) payload = { files: [{ id: "file-zh", name: "Chinese.srt", language: "Chinese" }] };
    else if (url.pathname.endsWith("/download") || url.pathname.endsWith("/upload")) {
      let body = ""; for await (const chunk of req) body += chunk;
      const data = JSON.parse(body); const upload = url.pathname.endsWith("/upload");
      if (upload) uploaded.push(data);
      const saved = track(upload ? "uploaded" : "online", upload ? "本地导入字幕" : "在线下载中文");
      extraTracks.set(saved.id, saved);
      payload = { track: saved, tracks: tracks(data.videoId), sidecarName: saved.name || `${saved.id}.srt`, savedBesideVideo: true };
    } else if (url.pathname.startsWith("/api/progress/")) payload = { progress: {} };
    if (res.destroyed) return;
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(payload)); return;
  }
  const target = path.resolve(root, `.${url.pathname}`);
  if (!target.startsWith(`${path.resolve(root)}${path.sep}`) || !fs.statSync(target, { throwIfNoEntry: false })?.isFile()) { res.writeHead(404); res.end(); return; }
  const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }[path.extname(target)] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }); fs.createReadStream(target).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  const executablePath = process.env.FANHAO_CHROME_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].find((candidate) => fs.existsSync(candidate));
  assert(executablePath, "a Chromium browser is required");
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = []; page.on("pageerror", (error) => errors.push(error.message));
  const address = `http://127.0.0.1:${server.address().port}`;
  async function waitTrack(id, offset = 0) {
    await page.waitForFunction(({ id, offset }) => {
      const track = document.querySelector("video track[data-subtitle-id]");
      return track?.dataset.subtitleId === id && track.readyState === 2 && Number(new URL(track.src).searchParams.get("offsetSeconds")) === offset;
    }, { id, offset });
  }
  async function pauseAt(time) { await page.locator("video").evaluate((video, at) => { video.pause(); video.currentTime = at; }, time); }
  async function openControls() {
    const details = page.locator(".subtitle-controls");
    if (!await details.evaluate(element => element.open)) {
      await clickPlayerControl(details.locator("summary"), page.locator(".player-stage"));
    }
  }
  async function checkCaption(text) { await page.waitForFunction((value) => document.querySelector(".fanhao-subtitle-cues")?.textContent.includes(value), text); }
  async function clickPlayerControl(button, surface) {
    // Wake the same hover/idle lifecycle a person uses before targeting controls.
    await surface.hover({ position: { x: 40, y: 40 } });
    await button.hover();
    await button.click();
  }

  await page.goto(`${address}/player.html?workId=subtitle-work`); await waitTrack("zh");
  await pauseAt(6); await checkCaption("中文字幕测试");
  await openControls();
  await page.getByRole("combobox", { name: "字幕轨道" }).selectOption("en"); await waitTrack("en");
  await pauseAt(6); await checkCaption("English subtitle fixture");
  const before = await page.locator("video").evaluate((video) => video.currentTime);
  await page.getByRole("searchbox", { name: "字幕搜索番号" }).fill("TEST-001");
  await page.getByRole("button", { name: "搜索字幕", exact: true }).click();
  await page.getByRole("button", { name: "查看语言与文件" }).click();
  assert.equal(await page.locator(".subtitle-online-results img").count(), 0);
  await page.getByRole("button", { name: /下载并使用/ }).click(); await waitTrack("online");
  assert.equal(await page.locator("video").evaluate((video) => video.currentTime), before, "search/download do not seek or restart playback");
  const gbBytes = Buffer.from([49, 10, 48, 48, 58, 48, 48, 58, 48, 53, 44, 48, 48, 48, 32, 45, 45, 62, 32, 48, 48, 58, 48, 48, 58, 48, 57, 44, 48, 48, 48, 10, 0xd6, 0xd0, 0xce, 0xc4]);
  await page.getByLabel("加载本地字幕", { exact: true }).setInputFiles({ name: "local-gb.srt", mimeType: "application/x-subrip", buffer: gbBytes }); await waitTrack("uploaded");
  assert.deepEqual(Buffer.from(uploaded.at(-1).contentBase64, "base64"), gbBytes, "uploads preserve original bytes for legacy encoding conversion");
  assert.equal(await page.locator("video").evaluate((video) => video.currentTime), before);
  const downloadEvent = page.waitForEvent("download"); await page.getByRole("link", { name: "下载原字幕" }).click();
  assert.match((await downloadEvent).suggestedFilename(), /fixture.srt/);
  const preview = await browser.newPage();
  try {
    const writes = [];
    preview.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/progress/")) writes.push(request.url());
    });
    await preview.goto(`${address}/player.html?workId=subtitle-work&videoId=subtitle-a&preview=1&t=0`);
    await preview.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
    await preview.locator("video").evaluate((video) => { video.pause(); video.currentTime = 6; });
    await preview.waitForFunction(() => document.querySelector(".fanhao-subtitle-cues")?.textContent.includes("中文字幕测试"));
    await preview.goto(`${address}/player.html?workId=subtitle-work&videoId=missing&preview=1&t=0`);
    await preview.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"));
    assert.equal(await preview.locator("#playerVideo").getAttribute("src"), null, "preview must not substitute another segment for a missing file");
    assert.deepEqual(writes, [], "preview must not write viewing progress, including on exit");
  } finally { await preview.close(); }

  assert.deepEqual(errors, []);
  console.log("Standalone player: decoded MP4, VTT playback, download, original upload bytes and read-only preview passed.");
} finally {
  await browser?.close(); await new Promise((resolve) => server.close(resolve));
  fs.unlinkSync(mediaPath); fs.rmdirSync(temporary);
}
