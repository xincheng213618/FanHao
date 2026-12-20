import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createSubtitleService } from "../src/modules/fanhao/server/playback/subtitle-service.js";
import { createSubtitleRuntime } from "../src/modules/fanhao/server/playback/subtitle-runtime.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson } from "../src/platform/server/responses.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const temporary = createVerifiedTempDir("fanhao-subtitles-service-");
const directory = fs.realpathSync(temporary.tempDir);
const media = path.join(directory, "media"), cacheDir = path.join(directory, "cache");
fs.mkdirSync(media);
const srt = "1\r\n00:00:02,000 --> 00:00:05,000\r\n字幕验证\r\n\r\n2\r\n00:00:12,000 --> 00:00:15,000\r\n第二句\r\n";
const raw = Buffer.concat([Buffer.from([255, 254]), Buffer.from(srt, "utf16le")]);
const expectedDownload = srt.replace("字幕验证", "Fixture");
const providerSrt = expectedDownload.replaceAll(" --> ", "->").replaceAll(":", "：");
const file = (id, name, type = "info") => ({ id, name, path: path.join(media, name), type });
const video = file("v/1", "ABC-001.mp4", "video");
const local = file("s/1", "ABC-001.zh-CN.srt");
fs.writeFileSync(local.path, raw);
const work = { id: "w/1", code: "ABC-001", videos: [video], infos: [local] };
const other = { id: "w/2", code: "ABC-002", videos: [file("v/2", "ABC-002.mp4", "video")], infos: [] };
fs.writeFileSync(video.path, "synthetic fixture video");
fs.writeFileSync(other.videos[0].path, "synthetic fixture video two");
const provider = {
  search: async query => ({ source: "SubtitleCat", query, results: [{ id: "result", title: "Synthetic fixture" }] }),
  files: async resultId => { assert.equal(resultId, "result"); return { files: [{ id: "english", name: "fixture.en.srt", language: "en" }] }; },
  download: async (resultId, fileId) => { assert.equal(resultId, "result"); assert.equal(fileId, "english"); return { bytes: Buffer.from(providerSrt), name: "fixture.en.srt", language: "en", sourceUrl: "https://www.subtitlecat.com/subs/1/fixture-en.srt" }; },
  beginStop() {}, stop: async () => {}
};
const options = { cacheDir, roots: [media], resolveWork: id => [work, other].find(item => item.id === id), provider };
let service = createSubtitleService(options), runtime, server;
let checks = 0;
const reject = async (promise, code) => { await assert.rejects(promise, error => code === undefined || error.code === code); checks++; };

try {
  const listed = await service.list(work.id, video.id);
  assert.equal(listed.tracks.length, 1);
  assert.equal(listed.tracks[0].language, "zh-CN");
  assert.equal(listed.tracks[0].autoSelect, true);
  assert(!JSON.stringify(listed).includes(media), "responses must not expose filesystem paths"); checks++;
  const track = listed.tracks[0];
  assert.equal((await service.content(work.id, video.id, track.id, { download: true })).bytes.equals(raw), true);
  const converted = await service.content(work.id, video.id, track.id);
  assert.match(converted.bytes.toString(), /WEBVTT\n/);
  assert.match(converted.bytes.toString(), /字幕验证/);
  assert.equal(converted.cueCount, 2); checks++;
  const shifted = await service.content(work.id, video.id, track.id, { offsetSeconds: -10 });
  assert.equal(shifted.cueCount, 1);
  assert.match(shifted.bytes.toString(), /00:00:02\.000 --> 00:00:05\.000/); checks++;
  await reject(service.list(other.id, video.id), "SUBTITLE_VIDEO_MISSING");
  await reject(service.list("missing", video.id), "SUBTITLE_WORK_MISSING");
  await reject(service.content(work.id, video.id, "cache:forged"), "SUBTITLE_TRACK_MISSING");
  assert.equal((await service.search(work.id, video.id)).query, "ABC-001");
  work.infoSummary = { code: "人物名称" }; work.directoryName = "人物名称";
  assert.equal((await service.list(work.id, video.id)).query, "ABC-001", "the selected filename wins over invalid metadata codes");
  assert.equal((await service.search(work.id, video.id, "The Matrix 1999")).query, "The Matrix 1999", "explicit title queries remain available");
  assert.equal((await service.files(work.id, video.id, "result")).files.length, 1); checks++;

  const uploadBody = { videoId: video.id, name: "../../导入.zh-CN.srt", contentBase64: raw.toString("base64") };
  const uploaded = await service.upload(work.id, uploadBody);
  assert.equal(uploaded.tracks.length, 2);
  assert.equal(uploaded.track.name, "导入.zh-CN.srt");
  assert.equal(uploaded.track.source, "upload");
  assert.equal((await service.content(work.id, video.id, uploaded.track.id, { download: true })).bytes.equals(raw), true); checks++;
  const duplicated = await Promise.all([service.upload(work.id, uploadBody), service.upload(work.id, uploadBody)]);
  assert(duplicated.every(value => value.track.id === uploaded.track.id && value.tracks.length === 2), "uploads are serialized and content-idempotent"); checks++;
  const downloaded = await service.download(work.id, { videoId: video.id, resultId: "result", fileId: "english" });
  assert.equal(downloaded.savedBesideVideo, true);
  assert.equal(fs.readFileSync(path.join(media, downloaded.sidecarName), "utf8"), expectedDownload);
  assert.equal(downloaded.track.language, "en"); checks++;
  const oldDownloadId = "cache:" + crypto.createHash("sha256").update(expectedDownload).digest("hex");
  assert.equal((await service.content(work.id, video.id, oldDownloadId, { download: true })).bytes.toString(), expectedDownload);
  const replay = await service.download(work.id, { videoId: video.id, resultId: "result", fileId: "english" });
  assert.equal(replay.sidecarName, downloaded.sidecarName);
  assert.equal((await service.content(work.id, video.id, oldDownloadId)).cueCount, 2, "cache URLs remain valid when a sidecar becomes visible"); checks++;
  assert.equal((await service.list(other.id, other.videos[0].id)).tracks.length, 0, "saved tracks are video-scoped"); checks++;

  const source = other.videos[0];
  const ltx = file("v/ltx", "ABC-002-LTX [LTX 本地].mp4", "video");
  const inherited = file("s/source", "ABC-002.zh-CN.srt");
  const specific = file("s/ltx", "ABC-002-LTX [LTX 本地].zh-CN.srt");
  fs.writeFileSync(ltx.path, "synthetic LTX video");
  fs.writeFileSync(inherited.path, raw);
  other.videos.push(ltx);
  // The original subtitle can be used even if it was added since the last scan.
  const inheritedTrack = (await service.list(other.id, ltx.id)).tracks[0];
  assert.equal(inheritedTrack.match, "source");
  assert.equal(inheritedTrack.autoSelect, true);
  assert.deepEqual((await service.content(other.id, ltx.id, inheritedTrack.id, { download: true })).bytes, raw);
  fs.writeFileSync(specific.path, raw);
  const ltxTracks = (await service.list(other.id, ltx.id)).tracks;
  assert.deepEqual(ltxTracks.map(({ match, autoSelect }) => [match, autoSelect]), [["language", true], ["source", false]]);
  assert.equal((await service.list(other.id, source.id)).tracks.find(({ name }) => name === inherited.name).autoSelect, true);
  fs.unlinkSync(specific.path);
  other.videos.shift();
  fs.unlinkSync(source.path);
  const afterReplacement = (await service.list(other.id, ltx.id)).tracks[0];
  assert.equal(afterReplacement.match, "source");
  assert.equal(afterReplacement.autoSelect, true);
  assert.deepEqual((await service.content(other.id, ltx.id, afterReplacement.id, { download: true })).bytes, raw);
  other.videos[0] = source;
  fs.writeFileSync(source.path, "synthetic fixture video two");
  fs.unlinkSync(inherited.path); fs.unlinkSync(ltx.path); checks++;

  await service.stop();
  await reject(service.list(work.id, video.id), "SUBTITLE_STOPPING");
  service = createSubtitleService(options);
  assert.equal((await service.list(work.id, video.id)).tracks.length, 3, "cache survives restart"); checks++;
  const workCache = path.join(cacheDir, crypto.createHash("sha256").update(work.id).digest("hex"));
  const savedFile = path.join(workCache, fs.readdirSync(workCache)[0], uploaded.track.id.slice(6) + ".srt");
  const oldId = video.id; video.id = "v/reordered";
  assert.equal((await service.list(work.id, video.id)).tracks.length, 3, "rescan sort ids cannot move subtitles to a different file"); checks++;
  const oldPath = video.path;
  video.name = "different-video.mp4"; video.path = path.join(media, video.name); fs.writeFileSync(video.path, "replacement fixture video");
  assert.equal((await service.list(work.id, video.id)).tracks.length, 1, "replacement video cannot inherit saved subtitles"); checks++;
  video.id = oldId; video.name = "ABC-001.mp4"; video.path = oldPath;
  fs.writeFileSync(savedFile, "replaced");
  await reject(service.content(work.id, video.id, uploaded.track.id), "SUBTITLE_CACHE_CHANGED");
  await reject(service.upload(work.id, uploadBody), "SUBTITLE_CACHE_CHANGED");
  fs.writeFileSync(savedFile, raw);
  await reject(service.upload(work.id, { videoId: video.id, name: "bad.srt", text: "<html>provider error</html>" }), "SUBTITLE_NO_CUES");
  await reject(service.upload(work.id, { videoId: video.id, name: "file.exe", text: srt }));
  await reject(service.upload(work.id, { videoId: video.id, name: "file.srt", contentBase64: "a===" }));
  await reject(service.upload(work.id, null));
  await reject(service.upload(work.id, { videoId: video.id, name: "big.srt", text: "x".repeat(2097153) }), "SUBTITLE_TOO_LARGE");
  const before = fs.readFileSync(local.path);
  await reject(service.content(work.id, video.id, "local:unknown"));
  assert(fs.readFileSync(local.path).equals(before), "imports/downloads leave original subtitles intact"); checks++;

  const outside = path.join(directory, "outside"); fs.mkdirSync(outside);
  const escaped = { ...local, id: "outside", path: path.join(outside, local.name) };
  fs.writeFileSync(escaped.path, raw); work.infos.push(escaped);
  const outsideTrack = (await service.list(work.id, video.id)).tracks.find(item => item.id === "local:" + Buffer.from(escaped.id).toString("base64url"));
  await reject(service.content(work.id, video.id, outsideTrack.id)); work.infos.pop();
  const junction = path.join(media, "linked"); fs.symlinkSync(outside, junction, "junction");
  work.infos.push({ ...escaped, id: "junction", path: path.join(junction, local.name) });
  await reject(service.content(work.id, video.id, "local:" + Buffer.from("junction").toString("base64url")));
  work.infos.pop(); fs.unlinkSync(junction);

  let bodyReads = 0;
  runtime = createSubtitleRuntime({ ...options, sendJson,
    async resolveVideo(id, signal) { signal.throwIfAborted(); return [video, other.videos[0]].find(item => item.id === id); },
    readJsonBody: (...args) => { bodyReads++; return readJsonBody(...args); },
    requireLocalAdmin: (req, res) => { if (req.headers["x-fixture-denied"]) { sendJson(res, 403, { error: "denied" }); return false; } return true; }
  });
  server = http.createServer(async (req, res) => {
    if (req.url === "/health") { res.end("healthy"); return; }
    try { if (!await runtime.routeApi(req, res, new URL(req.url, "http://localhost"))) { res.writeHead(404); res.end(); } }
    catch { res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const endpoint = origin + `/api/works/${encodeURIComponent(work.id)}/subtitles`;
  const response = await fetch(endpoint + "?videoId=" + encodeURIComponent(video.id));
  assert.equal(response.status, 200); checks++;
  const fromApi = await response.json();
  await verifyListingDuringMediaCheck(`${endpoint}?videoId=${encodeURIComponent(video.id)}`, origin, fromApi);
  const head = await fetch(origin + fromApi.tracks[0].url, { method: "HEAD" });
  assert.equal(head.status, 200); assert.match(head.headers.get("content-type"), /text\/vtt/);
  assert.equal((await head.arrayBuffer()).byteLength, 0); checks++;
  const downloadResponse = await fetch(origin + fromApi.tracks.find(item => item.id === track.id).downloadUrl);
  assert.match(downloadResponse.headers.get("content-disposition"), /attachment/);
  assert.deepEqual(Buffer.from(await downloadResponse.arrayBuffer()), raw); checks++;
  assert.equal((await fetch(origin + fromApi.tracks[0].url + "&offsetSeconds=NaN")).status, 400); checks++;
  assert.equal((await fetch(origin + "/api/works/%ZZ/subtitles?videoId=x")).status, 400); checks++;
  const post = async (suffix, body, headers = {}) => fetch(endpoint + "/" + suffix, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
  assert.equal((await post("upload", JSON.stringify(uploadBody), { "x-fixture-denied": "1" })).status, 403);
  assert.equal(bodyReads, 0, "authorization precedes body parsing"); checks++;
  assert.equal((await post("upload", "{")).status, 400);
  assert.equal((await post("upload", "null")).status, 400);
  assert.equal((await post("upload", JSON.stringify(uploadBody))).status, 200); checks++;
  assert.equal((await post("upload", JSON.stringify({ text: "x".repeat(3 * 1024 * 1024) }))).status, 413); checks++;
  assert.equal((await fetch(endpoint, { method: "DELETE" })).status, 405); checks++;
  await runtime.stop();
  assert.equal((await fetch(endpoint + "?videoId=" + encodeURIComponent(video.id))).status, 503); checks++;

  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const blocking = createSubtitleService({ ...options, provider: { ...provider, search: async (query, { signal }) => {
    entered(); await new Promise((resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason), { once: true }); });
  } } });
  const waiting = blocking.search(work.id, video.id).catch(error => error);
  await started; await blocking.stop();
  assert.equal((await waiting).name, "AbortError", "shutdown cancels and owns in-flight requests"); checks++;
  let release, enteredHeld;
  const heldStarted = new Promise(resolve => { enteredHeld = resolve; });
  const held = createSubtitleService({ ...options, stopWaitMs: 20, provider: { ...provider, search: () => {
    enteredHeld(); return new Promise(resolve => { release = resolve; });
  } } });
  const heldRequest = held.search(work.id, video.id);
  await heldStarted; await reject(held.stop(), "SUBTITLE_STOP_TIMEOUT");
  await reject(held.list(work.id, video.id), "SUBTITLE_STOPPING");
  release({ results: [] }); await heldRequest; await held.stop(); checks++;
  const freshCache = path.join(directory, "first-upload-cache");
  const pair = createSubtitleService({ ...options, cacheDir: freshCache, resolveWork: () => ({ ...work, videos: [video, other.videos[0]] }) });
  const concurrent = await Promise.all([pair.upload(work.id, uploadBody), pair.upload(work.id, { ...uploadBody, videoId: other.videos[0].id })]);
  assert(concurrent.every(value => value.track), "first uploads to two videos share parent creation safely"); checks++;
  await pair.stop();

  const german = Buffer.from(srt.replace("字幕验证", "Untertitel"));
  const limited = createSubtitleService({ ...options, cacheDir: path.join(directory, "full-upload-cache"),
    provider: { ...provider, download: async (_resultId, fileId) => ({
      bytes: fileId === "conflict" ? Buffer.from(srt.replace("字幕验证", "Konflikt")) : german,
      name: "fixture.de.srt", language: "de"
    }) }
  });
  try {
    const targetVideo = other.videos[0];
    for (let index = 0; index < 32; index++) {
      await limited.upload(other.id, { videoId: targetVideo.id, name: `upload-${index}.srt`, text: srt.replace("字幕验证", `Upload ${index}`) });
    }
    const overflow = { videoId: targetVideo.id, name: "overflow.srt", text: srt.replace("字幕验证", "Overflow") };
    await reject(limited.upload(other.id, overflow), "SUBTITLE_CACHE_LIMIT");
    const request = { videoId: targetVideo.id, resultId: "result", fileId: "german" };
    const download = await limited.download(other.id, request);
    assert.equal(download.savedBesideVideo, true);
    assert.equal(download.track.name, "ABC-002.de.srt");
    assert.equal(download.track.source, "local");
    assert.equal(download.track.language, "de");
    assert.equal(download.tracks.length, 33);
    assert.deepEqual((await limited.content(other.id, targetVideo.id, download.track.id, { download: true })).bytes, german);
    assert.equal((await limited.download(other.id, request)).track.id, download.track.id);
    assert.deepEqual((await service.list(other.id, targetVideo.id)).tracks, [download.track], "discovery works with an independent cache");
    await reject(limited.download(other.id, { ...request, fileId: "conflict" }), "SUBTITLE_SIDECAR_CONFLICT");
    assert.deepEqual(fs.readFileSync(path.join(media, download.sidecarName)), german);
    await reject(limited.upload(other.id, overflow), "SUBTITLE_CACHE_LIMIT");
    checks++;
  } finally {
    await limited.stop();
  }
  console.log(`Subtitle service verified: ${checks} behavior checks (temporary media/cache and HTTP server).`);
} finally {
  await service.stop(); await runtime?.stop();
  if (server) await new Promise(resolve => server.close(resolve));
  temporary.cleanup();
}

async function verifyListingDuringMediaCheck(url, origin, expected) {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const nativeLstat = fs.lstatSync, asyncLstat = fsp.lstat;
  let rootReads = 0;
  fs.lstatSync = (filePath, ...args) => {
    assert.notEqual(filePath, media, "subtitle discovery must not inspect a media root synchronously");
    return nativeLstat(filePath, ...args);
  };
  fsp.lstat = async (filePath, ...args) => {
    if (filePath === media && ++rootReads === 1) {
      started.resolve();
      await release.promise;
    }
    return asyncLstat(filePath, ...args);
  };
  try {
    const listing = fetch(url);
    await Promise.race([started.promise, listing.then(res => assert.fail(`listing returned HTTP ${res.status} before the asynchronous media check`))]);
    const start = performance.now();
    const health = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1000) });
    assert.equal(await health.text(), "healthy");
    console.log(`subtitle discovery: health=${Math.round(performance.now() - start)}ms while the media check was held`);
    release.resolve();
    const result = await listing;
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), expected);
    assert.equal(rootReads, 3, "additional subtitle candidates must not recheck the entire media directory chain");
    checks++;
  } finally {
    release.resolve();
    fs.lstatSync = nativeLstat;
    fsp.lstat = asyncLstat;
  }
}
