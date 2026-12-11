import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createArchiveTaskPool } from "../../../platform/server/archive-task-pool.js";
import { createMangaDatabaseReader } from "./manga-database.js";
import { streamStoredZip, validateZipSource } from "./stored-zip-stream.js";

const MANGA_DIMENSION_CACHE_LIMIT = 20000;
const MANGA_CHAPTER_READ_CONCURRENCY = 2;
const MANGA_CHAPTER_READ_CAPACITY = 16;
const MANGA_PAGE_IO_CONCURRENCY = 2;
const MANGA_DOWNLOAD_PREFLIGHT_CONCURRENCY = 2;
const MANGA_DOWNLOAD_PREFLIGHT_CAPACITY = 8;
const MANGA_DOWNLOAD_CHAPTER_BATCH = 64;
const MANGA_JOB_HISTORY_SCHEMA_VERSION = 1;
const MANGA_JOB_ID_PATTERN = /^manga-update-\d+-\d+$/u;
const MAX_MANGA_JOB_HISTORY = 50;
const MANGA_METADATA_CACHE_MAX_ENTRIES = 2048;
const MANGA_METADATA_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const MANGA_METADATA_CACHE_MAX_ENTRY_BYTES = 256 * 1024;
const MANGA_MANIFEST_SUMMARY_CACHE_LIMIT = 2048;
const MANGA_NAVIGATION_CACHE_MIN_CHAPTERS = 128;
const MANGA_NAVIGATION_CACHE_MAX_CHAPTERS = 10000;
const MANGA_NAVIGATION_CACHE_MAX_TEXT_UNITS = 256 * 1024;
const MANGA_IMAGE_CHAPTER_CACHE_MAX_IMAGES = 512;
const MANGA_IMAGE_CHAPTER_CACHE_MAX_TEXT_UNITS = 128 * 1024;
const mangaDirectoryCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const mangaCatalogMetadataFields = ["description", "author", "status", "cover_url", "cover_path", "region"];

function imageDimensionStamp(stat) {
  if (!stat.isFile() || stat.size < 10) return null;
  return `${stat.dev}:${stat.ino}:${stat.ctimeNs ?? stat.ctimeMs}:${stat.mtimeNs ?? stat.mtimeMs}:${stat.size}`;
}

async function readMangaPages(images, signal, readPage) {
  const pages = new Array(images.length);
  let next = 0;
  const readPages = async () => {
    while (next < images.length && !signal.aborted) {
      const index = next++;
      pages[index] = await readPage(images[index], index);
    }
  };
  // A read that fails must not release another lane's outstanding disk I/O.
  const readers = await Promise.allSettled(Array.from({ length: Math.min(images.length, MANGA_PAGE_IO_CONCURRENCY) }, readPages));
  const failed = readers.find(reader => reader.status === "rejected");
  if (failed) throw failed.reason;
  return pages;
}

async function readImageDimensions(filePath, signal, cache, closeFailed) {
  if (!filePath || signal.aborted) return null;
  let handle, signature, dimensions;
  try {
    signature = imageDimensionStamp(await fs.promises.stat(filePath, { bigint: true }));
    if (!signature || signal.aborted) return null;
    const cached = cache.get(filePath);
    if (cached?.signature === signature) return cached.dimensions;

    handle = await fs.promises.open(filePath, "r");
    if (signal.aborted) return null;
    const opened = await handle.stat({ bigint: true });
    if (signal.aborted || imageDimensionStamp(opened) !== signature) return null;
    dimensions = await readImageHeader(handle, Number(opened.size), signal);
  } catch {
    return null;
  } finally {
    if (handle) {
      try { await handle.close(); }
      catch (error) { throw closeFailed(error); }
    }
  }

  if (signal.aborted) return null;
  // A rename can leave the opened descriptor valid after the path has changed.
  try {
    const current = imageDimensionStamp(await fs.promises.stat(filePath, { bigint: true }));
    if (signal.aborted || current !== signature) return null;
  } catch {
    return null;
  }

  cache.set(filePath, { signature, dimensions });
  if (cache.size > MANGA_DIMENSION_CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return dimensions;
}

async function readImageHeader(handle, size, signal) {
  const limit = Math.min(size, 64 * 1024);
  let buffer = Buffer.allocUnsafe(Math.min(limit, 4096));
  let bytesRead = 0;
  while (bytesRead < buffer.length && !signal.aborted) {
    const { bytesRead: count } = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
    if (!count || signal.aborted) break;
    bytesRead += count;
    if (bytesRead < buffer.length) continue;
    const dimensions = parseImageDimensions(buffer);
    // Only JPEG can place its dimensions beyond the first block.
    if (dimensions || buffer.length === limit || buffer[0] !== 0xff || buffer[1] !== 0xd8) return dimensions;
    const extended = Buffer.allocUnsafe(limit);
    buffer.copy(extended);
    buffer = extended;
  }
  return signal.aborted ? null : parseImageDimensions(buffer.subarray(0, bytesRead));
}

function parseImageDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 10) return null;

  if (buffer.length >= 24 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return validImageDimensions(buffer.readUInt32BE(16), buffer.readUInt32BE(20));
  }

  const header = buffer.subarray(0, 6).toString("ascii");
  if ((header === "GIF87a" || header === "GIF89a") && buffer.length >= 10) {
    return validImageDimensions(buffer.readUInt16LE(6), buffer.readUInt16LE(8));
  }

  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker === 0xd8 || marker === 0xd9) {
        offset += 2;
        continue;
      }
      if (offset + 4 > buffer.length) break;
      const segmentLength = buffer.readUInt16BE(offset + 2);
      if (segmentLength < 2 || offset + 2 + segmentLength > buffer.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return validImageDimensions(buffer.readUInt16BE(offset + 7), buffer.readUInt16BE(offset + 5));
      }
      offset += 2 + segmentLength;
    }
  }

  if (buffer.length >= 30 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    const chunk = buffer.subarray(12, 16).toString("ascii");
    if (chunk === "VP8X") {
      const width = 1 + buffer[24] + (buffer[25] << 8) + (buffer[26] << 16);
      const height = 1 + buffer[27] + (buffer[28] << 8) + (buffer[29] << 16);
      return validImageDimensions(width, height);
    }
    if (chunk === "VP8 " && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
      return validImageDimensions(buffer.readUInt16LE(26) & 0x3fff, buffer.readUInt16LE(28) & 0x3fff);
    }
    if (chunk === "VP8L" && buffer[20] === 0x2f) {
      const width = 1 + buffer[21] + ((buffer[22] & 0x3f) << 8);
      const height = 1 + ((buffer[22] & 0xc0) >> 6) + (buffer[23] << 2) + ((buffer[24] & 0x0f) << 10);
      return validImageDimensions(width, height);
    }
  }

  return null;
}

function validImageDimensions(width, height) {
  const resolvedWidth = Number(width || 0);
  const resolvedHeight = Number(height || 0);
  if (!Number.isInteger(resolvedWidth) || !Number.isInteger(resolvedHeight) || resolvedWidth <= 0 || resolvedHeight <= 0) return null;
  return { width: resolvedWidth, height: resolvedHeight };
}

function createId(prefix, value) {
  return `${prefix}_${Buffer.from(value).toString("base64url")}`;
}

function stableMangaId(sourceUrl, dirPath) {
  const value = String(sourceUrl || path.resolve(dirPath)).trim();
  return `manga_${createHash("sha256").update(value).digest("base64url").slice(0, 18)}`;
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/<br\s*\/?\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function matchValue(html, patterns) {
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    const value = decodeHtml(match?.[1] || "");
    if (value) return value;
  }
  return "";
}

function cleanComicTitle(value, fallback) {
  const title = decodeHtml(value);
  const quoted = /《([^》]+)》/.exec(title)?.[1];
  return String(quoted || title || fallback).replace(/\s*[-–—]\s*(?:色漫天堂|禁漫岛|污污漫畫|汙汙漫畫).*$/i, "").trim();
}

function readMangaMetadataInputs(cacheDir) {
  let catalog = {}, cacheable = true;
  try { catalog = JSON.parse(fs.readFileSync(path.join(cacheDir, "catalog.json"), "utf8")); } catch { cacheable = false; }
  // Keep null/primitives and unusual field values: the existing DB short
  // circuits still own their conversion and exception behavior.
  if (catalog && typeof catalog === "object") {
    catalog = Object.fromEntries(mangaCatalogMetadataFields.map(key => [key, catalog[key]]));
  }
  let html = "";
  try { html = fs.readFileSync(path.join(cacheDir, "catalog.html"), "utf8"); } catch { cacheable = false; }
  return { catalog, html: parseMangaHtmlMetadata(html), cacheable };
}

function parseMangaHtmlMetadata(html) {
  const description = matchValue(html, [
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i,
    /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i,
    /(?:简介|剧情)\s*[：:]\s*([\s\S]{1,500}?)(?:<\/li>|<\/div>)/i
  ]);
  const author = matchValue(html, [
    /sp-book-author[^>]*>\s*作者\s*[：:]\s*([\s\S]*?)<\/p>/i,
    /作者\s*[：:]\s*[\s\S]{0,180}?<a[^>]*>([\s\S]*?)<\/a>/i,
    /video-info-itemtitle[^>]*>\s*作者\s*[：:]\s*<\/span>[\s\S]{0,160}?<div[^>]*>([\s\S]*?)<\/div>/i
  ]);
  const status = matchValue(html, [
    /(?:状态|狀態)\s*[：:]\s*<span[^>]*>([\s\S]*?)<\/span>/i,
    /状态\s*[：:]\s*<\/em>\s*<span[^>]*>([\s\S]*?)<\/span>/i,
    /video-info-itemtitle[^>]*>\s*更新\s*[：:]\s*<\/span>[\s\S]{0,120}?<div[^>]*>([\s\S]*?)<\/div>/i
  ]);
  const coverUrl = matchValue(html, [
    /sp-book-cover[\s\S]{0,500}?data-src=["']([^"']+)["']/i,
    /hl-dc-pic[\s\S]{0,500}?data-original=["']([^"']+)["']/i,
    /module-item-cover[\s\S]{0,500}?data-original=["']([^"']+)["']/i,
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i
  ]);
  const tagBlock = /<div[^>]+class=["'][^"']*sp-book-tags[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(html)?.[1]
    || /(?:TAG|分类|分類)\s*[：:]([\s\S]{0,600}?)(?:<\/li>|<\/div>\s*<div)/i.exec(html)?.[1]
    || "";
  const tags = [...tagBlock.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/gi)].map((match) => decodeHtml(match[1])).filter(Boolean);
  return { description, author, status, coverUrl, tags };
}

function metadataForCache(cacheDir, dbComic = null, readInputs = readMangaMetadataInputs) {
  const { catalog, html } = readInputs(cacheDir);
  const description = String(dbComic?.description || catalog.description || html.description)
    .replace(/^《[^》]+》在线阅读，剧情介绍：?/, "").trim();
  const author = String(dbComic?.author || catalog.author || html.author).trim();
  const status = String(dbComic?.publication_status || dbComic?.status_text || catalog.status || html.status).trim();
  const coverUrl = String(dbComic?.cover_url || catalog.cover_url || html.coverUrl).trim();
  const tags = html.tags;
  const localCover = String(dbComic?.cover_path || catalog.cover_path || "").trim();
  return {
    author,
    category: tags[0] || "韩漫",
    coverUrl,
    description,
    localCover,
    region: tags.some((tag) => tag.includes("韩漫")) ? "韩国" : String(catalog.region || "").trim(),
    status,
    tags: [...new Set(tags)]
  };
}

function createMangaMetadataInputCache() {
  const entries = new Map();
  let retainedBytes = 0;
  function drop(key) {
    const previous = entries.get(key);
    if (previous) retainedBytes -= previous.bytes;
    entries.delete(key);
  }
  function signature(cacheDir) {
    return JSON.stringify(["catalog.json", "catalog.html"].map(name => {
      const file = path.resolve(cacheDir, name), stat = fs.statSync(file, { bigint: true });
      if (!stat.isFile()) throw new Error("Manga metadata source is not a file");
      return [file, stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.mtimeNs, stat.size].map(String);
    }));
  }
  function detach(value) {
    // JSON string roundtrips preserve lone surrogates while severing a small
    // regex match from a potentially huge HTML source's backing storage.
    return typeof value === "string" ? JSON.parse(JSON.stringify(value)) : value;
  }
  function retainedInputs(inputs) {
    const raw = inputs.catalog;
    if (raw && typeof raw === "object" && Object.values(raw).some(value => value !== null && typeof value === "object")) return null;
    const catalog = raw && typeof raw === "object"
      ? Object.fromEntries(mangaCatalogMetadataFields.map(key => [key, detach(raw[key])])) : detach(raw);
    return { catalog, html: { description: detach(inputs.html.description), author: detach(inputs.html.author),
      status: detach(inputs.html.status), coverUrl: detach(inputs.html.coverUrl), tags: [...new Set(inputs.html.tags)].map(detach) }, cacheable: true };
  }
  function read(cacheDir) {
    const key = path.resolve(cacheDir);
    let before;
    try { before = signature(key); } catch { drop(key); return readMangaMetadataInputs(cacheDir); }
    const cached = entries.get(key);
    if (cached?.signature === before) {
      entries.delete(key); entries.set(key, cached);
      return cached.inputs;
    }
    drop(key);
    const inputs = readMangaMetadataInputs(cacheDir);
    if (!inputs.cacheable) return inputs;
    try {
      if (signature(key) !== before) return inputs;
      const retained = retainedInputs(inputs);
      if (!retained) return inputs;
      // Retain only projected inputs, including paths/signatures in the text
      // estimate. No source HTML, catalog chapter arrays or merged DB DTOs.
      const bytes = 1024 + 64 * retained.html.tags.length + 2 * (key.length + before.length + JSON.stringify(retained).length);
      if (bytes > MANGA_METADATA_CACHE_MAX_ENTRY_BYTES || bytes > MANGA_METADATA_CACHE_MAX_BYTES) return inputs;
      while (entries.size && (entries.size >= MANGA_METADATA_CACHE_MAX_ENTRIES || retainedBytes + bytes > MANGA_METADATA_CACHE_MAX_BYTES)) drop(entries.keys().next().value);
      entries.set(key, { signature: before, inputs: retained, bytes });
      retainedBytes += bytes;
      return retained;
    } catch { return inputs; }
  }
  return read;
}

function readJsonFile(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function readMangaManifest(cacheDir, context) {
  // publicSummary is also used directly as an Array.map callback.
  const shared = context && typeof context === "object" ? context : null;
  if (shared && Object.hasOwn(shared, "manifest")) return shared.manifest;
  const manifest = readJsonFile(path.join(cacheDir, "manifest.json"), {});
  if (shared) shared.manifest = manifest;
  return manifest;
}

function manifestFileStamp(filePath) {
  try {
    const stat = fs.statSync(filePath, { bigint: true });
    return stat.isFile() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.ctimeNs}:${stat.mtimeNs}:${stat.size}` : null;
  } catch {
    return null;
  }
}

function retainManifestImageChapter(chapter) {
  if (!Array.isArray(chapter?.images) || chapter.images.length > MANGA_IMAGE_CHAPTER_CACHE_MAX_IMAGES) return null;
  const { html_path } = chapter;
  if (html_path && typeof html_path === "object") return null;
  let textUnits = typeof html_path === "string" ? html_path.length : 0;
  if (textUnits > MANGA_IMAGE_CHAPTER_CACHE_MAX_TEXT_UNITS) return null;
  const images = [];
  for (const image of chapter.images) {
    const { index, local_path, content_type } = image ?? {};
    for (const field of [index, local_path, content_type]) {
      if (field && typeof field === "object") return null;
      if (typeof field === "string") textUnits += field.length;
    }
    if (textUnits > MANGA_IMAGE_CHAPTER_CACHE_MAX_TEXT_UNITS) return null;
    images.push({ index, local_path, content_type });
  }
  // Sever short strings from the full manifest's backing storage.
  return structuredClone({ html_path, images });
}

function safeChildPath(rootDir, relativePath) {
  const root = path.resolve(rootDir);
  const normalizedRelative = String(relativePath || "").replace(/[\\/]+/g, path.sep);
  const target = path.resolve(root, normalizedRelative);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return target;
}

function isMangaCacheDirName(name) {
  return /^(?:smtt6|jmd9|55comic)_cache_[A-Za-z0-9_-]+$/i.test(String(name || ""));
}

function mangaSiteFromDirName(name) {
  const lower = String(name || "").toLowerCase();
  if (lower.startsWith("smtt6_")) return "smtt6";
  if (lower.startsWith("jmd9_")) return "jmd9";
  if (lower.startsWith("55comic_")) return "55comic";
  return "local";
}

export function mangaWholeDownloadReady(comic = {}) {
  const chapterCount = Math.max(0, Number(comic.chapterCount || 0));
  const doneChapterCount = Math.max(0, Number(comic.doneChapterCount || 0));
  const imageCount = Math.max(0, Number(comic.imageCount || 0));
  const downloadedCount = Math.max(0, Number(comic.downloadedCount || 0));
  const failedCount = Math.max(0, Number(comic.failedCount || 0));
  return chapterCount > 0
    && doneChapterCount >= chapterCount
    && imageCount > 0
    && downloadedCount >= imageCount
    && failedCount === 0;
}

export function createMangaCatalogueReader({ root, databasePath, safeStat }) {
  return createMangaService({ root, databasePath, safeStat, catalogueOnly: true });
}

export function createMangaService({
  root,
  databasePath,
  catalogueOnly = false,
  projectRoot = process.cwd(),
  pythonPath = "python",
  spawnProcess = spawn,
  mimeTypes,
  normalizeExt,
  notFound,
  safeStat,
  serveArchiveMemberImage,
  serveWholeFile
}) {
  const database = createMangaDatabaseReader({ dbPath: databasePath });
  const metadataInputs = createMangaMetadataInputCache();
  const resolvedRoot = path.resolve(root);
  let directoryLookup = null;
  const manifestSummaries = new Map();
  // The list worker owns only reads. Restoring job history can persist repairs.
  if (catalogueOnly) return { cacheDirs, listRevision, publicSummaries };

  const imageDimensionCache = new Map();
  const chapterReads = createArchiveTaskPool({ concurrency: MANGA_CHAPTER_READ_CONCURRENCY, capacity: MANGA_CHAPTER_READ_CAPACITY });
  const downloadPreflights = createArchiveTaskPool({ concurrency: MANGA_DOWNLOAD_PREFLIGHT_CONCURRENCY, capacity: MANGA_DOWNLOAD_PREFLIGHT_CAPACITY });
  let chapterCloseError = null;
  let readLifecycle = 0;
  const resolvedDatabasePath = path.resolve(databasePath || path.join(root, "manga.sqlite"));
  const updateJobs = new Map();
  const jobsById = new Map();
  const jobHistoryPath = path.join(resolvedRoot, ".manga-jobs.json");
  let updateSequence = 0;
  let lastJobHistorySave = 0;
  let storageSnapshot = null;
  let chapterNavigationCache = null;
  let manifestImageChapterCache = null;

  restoreJobHistory();

  function updateError(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
  }

  function recordChapterCloseFailure(error) {
    if (!chapterCloseError) {
      chapterCloseError = Object.assign(new Error("漫画图片句柄未确认关闭", { cause: error }), {
        code: "MANGA_DIMENSIONS_CLOSE_INCOMPLETE", statusCode: 503
      });
      chapterReads.beginStop();
    }
    return chapterCloseError;
  }

  async function startChapterReads() {
    if (chapterCloseError) throw chapterCloseError;
    const intent = ++readLifecycle;
    const started = await Promise.allSettled([chapterReads.start(), downloadPreflights.start()]);
    if (intent !== readLifecycle) throw updateError("漫画读取状态已变化", 503);
    const failed = started.find(result => result.status === "rejected");
    if (chapterCloseError || failed) {
      beginStopChapterReads();
      throw chapterCloseError || failed.reason;
    }
  }

  function beginStopChapterReads() {
    readLifecycle++;
    chapterReads.beginStop();
    downloadPreflights.beginStop();
  }

  async function stopChapterReads() {
    readLifecycle++;
    const stopped = await Promise.allSettled([chapterReads.stop(), downloadPreflights.stop()]);
    const errors = stopped.filter(result => result.status === "rejected").map(result => result.reason);
    if (chapterCloseError) errors.push(chapterCloseError);
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Manga disk operations have not finished stopping");
  }

  function restoreJobHistory() {
    const payload = readJsonFile(jobHistoryPath, null);
    if (payload?.schemaVersion !== MANGA_JOB_HISTORY_SCHEMA_VERSION || !Array.isArray(payload.jobs)) return;
    let repairedJob = false;
    const restored = payload.jobs
      .slice(0, MAX_MANGA_JOB_HISTORY * 2)
      .map(restoreJobHistoryRecord)
      .filter(Boolean)
      .sort(compareMangaJobRecency);
    for (const job of restored) {
      if (jobsById.has(job.id)) continue;
      if (job.status === "running") {
        job.status = "failed";
        job.finishedAt = new Date().toISOString();
        job.exitCode = null;
        job.error = indexPublicationMessage(job) || "后台重启，任务已中断，请重新采集";
        job.message = job.error;
        repairedJob = true;
      } else if (job.status === "complete") {
        if (job.currentChapterIndex && job.failedImages > 0) markIncompleteChapter(job, job.currentChapterIndex);
        const recoveredError = indexPublicationMessage(job) || incompleteJobMessage(job);
        if (recoveredError) {
          job.status = "failed";
          job.error = job.message = recoveredError;
          job.progressPercent = Math.min(99, job.progressPercent);
          repairedJob = true;
        }
      }
      jobsById.set(job.id, job);
      const cacheKey = databaseKey(job.cacheDir);
      if (!updateJobs.has(cacheKey)) updateJobs.set(cacheKey, job);
      const sequence = mangaJobSequence(job);
      if (Number.isSafeInteger(sequence)) updateSequence = Math.max(updateSequence, sequence);
    }
    trimJobHistory();
    if (repairedJob) persistJobHistory(true);
  }

  function restoreJobHistoryRecord(record) {
    if (!record || typeof record !== "object") return null;
    const id = String(record.id || "").trim();
    if (!MANGA_JOB_ID_PATTERN.test(id)) return null;
    const cacheDirectory = String(record.cacheDirectory || "").trim();
    if (!cacheDirectory || path.basename(cacheDirectory) !== cacheDirectory || !isMangaCacheDirName(cacheDirectory)) return null;
    const cacheDir = safeChildPath(resolvedRoot, cacheDirectory);
    if (!cacheDir || path.dirname(cacheDir) !== resolvedRoot) return null;
    const sourceUrl = validPersistedSourceUrl(record.sourceUrl);
    if (!sourceUrl) return null;
    const status = ["running", "complete", "failed"].includes(String(record.status || "")) ? String(record.status) : "failed";
    const startedAt = validIsoTime(record.startedAt);
    if (!startedAt) return null;
    const finishedAt = validIsoTime(record.finishedAt) || "";
    const failed = historyIndexSet(record.failed);
    const completed = historyIndexSet(record.completed);
    for (const index of failed) completed.delete(index);
    const retryJobId = typeof record.retryJobId === "string" && record.retryJobId !== id
      && MANGA_JOB_ID_PATTERN.test(record.retryJobId) ? record.retryJobId : "";
    return {
      id,
      ...(retryJobId ? { retryJobId } : {}),
      kind: record.kind === "add" ? "add" : "update",
      comicId: stableMangaId(sourceUrl, cacheDir),
      cacheDir,
      sourceUrl,
      status,
      startedAt,
      finishedAt,
      totalChapters: optionalHistoryCount(record.totalChapters),
      cachedChapters: optionalHistoryCount(record.cachedChapters),
      pendingChapters: optionalHistoryCount(record.pendingChapters),
      processed: historyIndexSet(record.processed),
      completed,
      failed,
      reportedFailedChapters: historyCount(record.reportedFailedChapters),
      currentChapterIndex: optionalHistoryCount(record.currentChapterIndex),
      currentChapterTitle: boundedHistoryText(record.currentChapterTitle, 300),
      completedImages: historyCount(record.completedImages),
      totalImages: historyCount(record.totalImages),
      downloadedImages: historyCount(record.downloadedImages),
      failedImages: historyCount(record.failedImages),
      downloadedBytes: historyCount(record.downloadedBytes),
      progressPercent: Math.min(100, historyCount(record.progressPercent)),
      exitCode: Number.isInteger(record.exitCode) ? record.exitCode : null,
      indexError: boundedHistoryText(record.indexError, 700),
      error: boundedHistoryText(record.error, 1200),
      message: boundedHistoryText(record.message, 1200),
      log: [],
      buffers: { stdout: "", stderr: "" }
    };
  }

  function persistedJobRecord(job) {
    const cacheDir = path.resolve(String(job?.cacheDir || ""));
    if (path.dirname(cacheDir) !== resolvedRoot || !isMangaCacheDirName(path.basename(cacheDir))) return null;
    return {
      id: job.id,
      ...(job.retryJobId ? { retryJobId: job.retryJobId } : {}),
      kind: job.kind,
      cacheDirectory: path.basename(cacheDir),
      sourceUrl: job.sourceUrl,
      status: job.status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt || "",
      totalChapters: job.totalChapters,
      cachedChapters: job.cachedChapters,
      pendingChapters: job.pendingChapters,
      processed: [...job.processed],
      completed: [...job.completed],
      failed: [...job.failed],
      reportedFailedChapters: job.reportedFailedChapters,
      currentChapterIndex: job.currentChapterIndex,
      currentChapterTitle: job.currentChapterTitle,
      completedImages: job.completedImages,
      totalImages: job.totalImages,
      downloadedImages: job.downloadedImages,
      failedImages: job.failedImages,
      downloadedBytes: job.downloadedBytes,
      progressPercent: updateProgressPercent(job),
      exitCode: job.exitCode,
      indexError: job.indexError || "",
      error: job.error || "",
      message: job.message || ""
    };
  }

  function persistJobHistory(force = false) {
    const now = Date.now();
    if (!force && now - lastJobHistorySave < 1000) return false;
    if (!safeStat(resolvedRoot)?.isDirectory()) return false;
    const jobs = [...jobsById.values()]
      .sort(compareMangaJobRecency)
      .slice(0, MAX_MANGA_JOB_HISTORY)
      .map(persistedJobRecord)
      .filter(Boolean);
    const tempPath = `${jobHistoryPath}.tmp-${process.pid}-${now}`;
    try {
      fs.writeFileSync(tempPath, `${JSON.stringify({
        schemaVersion: MANGA_JOB_HISTORY_SCHEMA_VERSION,
        updatedAt: new Date(now).toISOString(),
        jobs
      }, null, 2)}\n`, "utf8");
      fs.renameSync(tempPath, jobHistoryPath);
    } catch {
      try { fs.rmSync(tempPath, { force: true }); } catch {}
      return false;
    }
    lastJobHistorySave = now;
    trimJobHistory();
    return true;
  }

  function trimJobHistory() {
    const ordered = [...jobsById.values()].sort(compareMangaJobRecency);
    for (const job of ordered.slice(MAX_MANGA_JOB_HISTORY)) {
      if (job.status === "running") continue;
      jobsById.delete(job.id);
      const cacheKey = databaseKey(job.cacheDir);
      if (updateJobs.get(cacheKey) === job) updateJobs.delete(cacheKey);
    }
  }

  function compareMangaJobRecency(a, b) {
    return b.startedAt.localeCompare(a.startedAt) || mangaJobSequence(b) - mangaJobSequence(a);
  }

  function mangaJobSequence(job) {
    return Number(job.id.match(/-(\d+)$/u)?.[1] || 0);
  }

  function validPersistedSourceUrl(value) {
    try {
      const parsed = new URL(String(value || "").trim());
      return /^https?:$/.test(parsed.protocol) ? parsed.toString() : "";
    } catch {
      return "";
    }
  }

  function validIsoTime(value) {
    const text = String(value || "").trim();
    return text && Number.isFinite(Date.parse(text)) ? new Date(text).toISOString() : "";
  }

  function boundedHistoryText(value, limit) {
    return String(value || "").trim().slice(0, limit);
  }

  function historyCount(value) {
    const number = Number(value || 0);
    return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : 0;
  }

  function optionalHistoryCount(value) {
    return value === null || value === undefined ? null : historyCount(value);
  }

  function historyIndexSet(value) {
    return new Set((Array.isArray(value) ? value : [])
      .slice(0, 10000)
      .map(historyCount)
      .filter((index) => index > 0));
  }

  function failedChapterCount(job) {
    return Math.max(job.failed.size, job.reportedFailedChapters);
  }

  function incompleteJobMessage(job) {
    const count = failedChapterCount(job);
    return count ? `采集未完成，${count} 章未完整保存` : "";
  }

  function indexPublicationMessage(job) {
    return job.indexError ? `馆藏索引保存失败，请重试。${job.indexError}` : "";
  }

  function markIncompleteChapter(job, index) {
    job.processed.add(index);
    job.completed.delete(index);
    job.failed.add(index);
  }

  function publicUpdateJob(job) {
    if (!job) return { status: "idle" };
    const presentation = jobPresentation(job);
    return {
      id: job.id,
      ...(job.retryJobId ? { retryJobId: job.retryJobId } : {}),
      kind: job.kind,
      comicId: job.comicId,
      comicAvailable: presentation.comicAvailable,
      title: presentation.title,
      site: presentation.site,
      sourceUrl: job.sourceUrl,
      coverUrl: presentation.coverUrl,
      status: job.status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt || "",
      totalChapters: job.totalChapters,
      cachedChapters: job.cachedChapters,
      pendingChapters: job.pendingChapters,
      processedChapters: job.processed.size,
      completedChapters: job.completed.size,
      failedChapters: failedChapterCount(job),
      currentChapterIndex: job.currentChapterIndex,
      currentChapterTitle: job.currentChapterTitle,
      completedImages: job.completedImages,
      totalImages: job.totalImages,
      downloadedImages: job.downloadedImages,
      failedImages: job.failedImages,
      downloadedBytes: job.downloadedBytes,
      progressPercent: updateProgressPercent(job),
      exitCode: job.exitCode,
      message: job.message || ""
    };
  }

  function jobPresentation(job) {
    let source = null;
    try { source = new URL(String(job?.sourceUrl || "")); } catch {}
    const site = source?.hostname?.toLowerCase().replace(/^www\./, "") || mangaSiteFromDirName(path.basename(job?.cacheDir || ""));
    const sourceKey = source?.pathname?.split("/").filter(Boolean).pop()?.replace(/\.html$/i, "") || "";
    const fallbackTitle = [site, sourceKey ? `#${sourceKey}` : ""].filter(Boolean).join(" ") || "漫画任务";
    if (!job?.cacheDir || !safeStat(job.cacheDir)?.isDirectory()) {
      return { comicAvailable: false, title: fallbackTitle, site, coverUrl: "" };
    }
    try {
      const comic = publicSummary(job.cacheDir);
      return {
        comicAvailable: true,
        title: comic.title || fallbackTitle,
        site: comic.site || site,
        coverUrl: comic.coverUrl || ""
      };
    } catch {
      return { comicAvailable: true, title: fallbackTitle, site, coverUrl: "" };
    }
  }

  function updateProgressPercent(job) {
    if (job.status === "complete") return 100;
    if (job.status === "failed") return Math.max(0, Number(job.progressPercent || 0));
    if (job.pendingChapters == null) return 3;
    if (job.pendingChapters === 0) return 92;
    const currentChapterSettled = job.completed.has(job.currentChapterIndex) || job.failed.has(job.currentChapterIndex);
    const imageRatio = !currentChapterSettled && job.totalImages > 0
      ? Math.min(1, job.completedImages / job.totalImages)
      : 0;
    return Math.max(5, Math.min(99, Math.floor(
      ((job.completed.size + job.failed.size + imageRatio) / job.pendingChapters) * 100
    )));
  }

  function updateJobMessage(job) {
    if (job.status === "failed") return job.error || "漫画更新失败";
    if (job.status === "complete") {
      if (job.pendingChapters === 0) return "已是最新，没有新增章节";
      return `更新完成，共处理 ${job.pendingChapters ?? job.processed.size} 个章节`;
    }
    if (job.pendingChapters == null) return "正在读取远程目录";
    if (job.pendingChapters === 0) return "正在确认本地索引";
    const chapterPosition = Math.min(job.pendingChapters, job.completed.size + job.failed.size + 1);
    if (job.totalImages > 0) {
      return `正在更新第 ${chapterPosition}/${job.pendingChapters} 章 · 图片 ${job.completedImages}/${job.totalImages}`;
    }
    return `正在更新章节 ${chapterPosition}/${job.pendingChapters}`;
  }

  function consumeStructuredProgress(job, payload) {
    const event = String(payload?.event || "");
    if (event === "catalog") {
      job.totalChapters = Number(payload.totalChapters || 0);
      job.cachedChapters = Number(payload.cachedChapters || 0);
      job.pendingChapters = Number(payload.pendingChapters || 0);
    } else if (event === "chapter-start") {
      const index = Number(payload.chapterIndex || 0);
      if (index) job.processed.add(index);
      job.currentChapterIndex = index || null;
      job.currentChapterTitle = String(payload.chapterTitle || "");
      job.completedImages = 0;
      job.totalImages = 0;
      job.downloadedImages = 0;
      job.failedImages = 0;
      job.downloadedBytes = 0;
    } else if (event === "chapter-images") {
      job.currentChapterIndex = Number(payload.chapterIndex || job.currentChapterIndex || 0) || null;
      job.currentChapterTitle = String(payload.chapterTitle || job.currentChapterTitle || "");
      job.totalImages = Number(payload.totalImages || 0);
    } else if (event === "image-progress") {
      job.completedImages = Number(payload.completedImages || 0);
      job.totalImages = Number(payload.totalImages || job.totalImages || 0);
      job.downloadedImages = Number(payload.downloadedImages || 0);
      job.failedImages = Number(payload.failedImages || 0);
      job.downloadedBytes = Number(payload.downloadedBytes || 0);
    } else if (event === "chapter-complete") {
      const index = historyCount(payload.chapterIndex);
      const status = String(payload.status || "");
      if (index) {
        if (status === "failed" || status === "skipped_robots" || historyCount(payload.failedImages) || historyCount(payload.skippedImages)) {
          markIncompleteChapter(job, index);
        } else if (!job.failed.has(index)) {
          job.processed.add(index);
          job.completed.add(index);
        }
      }
      job.downloadedImages = historyCount(payload.downloadedImages ?? job.downloadedImages);
      job.failedImages = historyCount(payload.failedImages ?? job.failedImages);
    } else if (event === "index-publication" && ["complete", "failed"].includes(payload.status)) {
      job.indexPublicationReported = true;
      job.indexError = payload.status === "failed" ? boundedHistoryText(payload.error, 700) || "SQLite 写入未完成" : "";
    } else if (event === "complete") {
      job.reportedFailedChapters = historyCount(payload.failedChapters);
    }
    job.progressPercent = updateProgressPercent(job);
  }

  function consumeUpdateLine(job, line) {
    const value = String(line || "").trim();
    if (!value) return;
    if (value.startsWith("MANGA_PROGRESS ")) {
      let progressEvent = "";
      try {
        const payload = JSON.parse(value.slice("MANGA_PROGRESS ".length));
        progressEvent = String(payload?.event || "");
        consumeStructuredProgress(job, payload);
      } catch {
        // Keep the human-readable collector output as a compatibility fallback.
      }
      job.message = updateJobMessage(job);
      persistJobHistory(progressEvent !== "image-progress");
      return;
    }
    job.log.push(value);
    if (job.log.length > 30) job.log.splice(0, job.log.length - 30);
    let match = /^Chapters:\s*(\d+)/i.exec(value);
    if (match) job.totalChapters = Number(match[1]);
    match = /^Cached complete:\s*(\d+)/i.exec(value);
    if (match) job.cachedChapters = Number(match[1]);
    match = /^Need update:\s*(\d+)/i.exec(value);
    if (match) job.pendingChapters = Number(match[1]);
    match = /^\[(\d+)\]\s+Fetch page/i.exec(value);
    if (match) job.processed.add(Number(match[1]));
    match = /^\[(\d+)\]\s+(?:failed:|skipped by robots)/i.exec(value);
    if (match) markIncompleteChapter(job, Number(match[1]));
    match = /^SQLite index warning:\s*(.+)$/i.exec(value);
    if (match && !job.indexPublicationReported) job.indexError = boundedHistoryText(match[1], 700);
    job.message = updateJobMessage(job);
    persistJobHistory();
  }

  function connectUpdateOutput(job, stream, key) {
    if (!stream?.on) return;
    stream.setEncoding?.("utf8");
    stream.on("data", (chunk) => {
      const lines = `${job.buffers[key]}${String(chunk || "")}`.split(/\r?\n/);
      job.buffers[key] = lines.pop() || "";
      lines.forEach((line) => consumeUpdateLine(job, line));
    });
  }

  function finishUpdateJob(job, exitCode, error = null) {
    if (job.finishedAt) return;
    for (const key of ["stdout", "stderr"]) {
      if (job.buffers[key]) consumeUpdateLine(job, job.buffers[key]);
      job.buffers[key] = "";
    }
    job.exitCode = Number.isInteger(exitCode) ? exitCode : null;
    job.finishedAt = new Date().toISOString();
    if (job.currentChapterIndex && job.failedImages > 0) markIncompleteChapter(job, job.currentChapterIndex);
    job.progressPercent = updateProgressPercent(job);
    const publicationError = indexPublicationMessage(job) || incompleteJobMessage(job);
    if (error || job.exitCode !== 0 || publicationError) {
      job.status = "failed";
      job.error = String(error?.message || publicationError || `采集器退出代码 ${job.exitCode ?? "未知"}`);
    } else {
      job.status = "complete";
    }
    job.message = updateJobMessage(job);
    directoryLookup = null;
    persistJobHistory(true);
  }

  function databaseKey(cacheDir) {
    return path.resolve(cacheDir);
  }

  function chapterFromDatabase(row) {
    if (!row) return null;
    return {
      index: Number(row.chapter_index || 0),
      slug: String(row.slug || ""),
      title: String(row.title || ""),
      url: String(row.url || ""),
      html_path: row.html_path || null,
      image_count: Number(row.image_count || 0),
      downloaded_count: Number(row.downloaded_count || 0),
      skipped_count: Number(row.skipped_count || 0),
      failed_count: Number(row.failed_count || 0),
      status: String(row.status || ""),
      error: row.error || null
    };
  }

  function imageFromDatabase(row) {
    if (!row) return null;
    return {
      index: Number(row.image_index || 0),
      source_url: String(row.source_url || ""),
      downloaded_url: row.downloaded_url || null,
      final_url: row.final_url || null,
      local_path: row.local_path || null,
      content_type: row.content_type || null,
      bytes: Number(row.bytes || 0),
      status: String(row.status || ""),
      error: row.error || null
    };
  }

  function sourceUrlForCache(cacheDir, dbComic = null) {
    const catalogUrl = String(dbComic?.source_url || readJsonFile(path.join(cacheDir, "catalog.json"), {})?.url || "").trim();
    if (catalogUrl) return catalogUrl;
    const manifest = readJsonFile(path.join(cacheDir, "manifest.json"), {});
    const chapterUrl = String(manifest?.chapters?.[0]?.url || "").trim();
    const match = /^(https?:\/\/[^/]+)\/man-hua-yue-du\/([^/]+)(?:\/[^/]+)?\.html$/i.exec(chapterUrl);
    return match ? `${match[1]}/man-hua-yue-du/${match[2]}.html` : chapterUrl;
  }

  function rootStatus() {
    const resolvedRoot = path.resolve(root);
    const stat = safeStat(resolvedRoot);
    return {
      root: resolvedRoot,
      exists: Boolean(stat?.isDirectory())
    };
  }

  function scanStorageTree(directory) {
    const resolvedDirectory = path.resolve(directory);
    const result = { bytes: 0, fileCount: 0 };
    if (!safeStat(resolvedDirectory)?.isDirectory()) return result;
    const pending = [resolvedDirectory];
    while (pending.length) {
      const current = pending.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const entryPath = path.join(current, entry.name);
        if (entry.isDirectory()) {
          pending.push(entryPath);
          continue;
        }
        if (!entry.isFile()) continue;
        const stat = safeStat(entryPath);
        if (!stat?.isFile()) continue;
        result.fileCount += 1;
        result.bytes += Math.max(0, Number(stat.size || 0));
      }
    }
    return result;
  }

  function trashEntries() {
    const status = rootStatus();
    const trashRoot = safeChildPath(status.root, ".trash");
    if (!status.exists || !trashRoot || !safeStat(trashRoot)?.isDirectory()) return [];
    let entries = [];
    try {
      entries = fs.readdirSync(trashRoot, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()).map((entry) => {
      const entryPath = safeChildPath(trashRoot, entry.name);
      if (!entryPath) return null;
      const metadata = readJsonFile(path.join(entryPath, "deleted.json"), {});
      const usage = scanStorageTree(entryPath);
      return {
        name: entry.name,
        title: String(metadata.title || metadata.originalDirectory || entry.name).trim(),
        deletedAt: String(metadata.deletedAt || "").trim(),
        bytes: usage.bytes,
        fileCount: usage.fileCount
      };
    }).filter(Boolean).sort((left, right) => String(right.deletedAt).localeCompare(String(left.deletedAt)));
  }

  function storageStatus(force = false) {
    const now = Date.now();
    if (!force && storageSnapshot && now - storageSnapshot.cachedAt < 15000) return storageSnapshot.payload;
    const status = rootStatus();
    const summaries = publicSummaries();
    const trashItems = trashEntries();
    const trash = trashItems.reduce((total, item) => {
      total.bytes += item.bytes;
      total.fileCount += item.fileCount;
      return total;
    }, { itemCount: trashItems.length, bytes: 0, fileCount: 0, items: trashItems.slice(0, 8) });
    const rootUsage = status.exists ? scanStorageTree(status.root) : { bytes: 0, fileCount: 0 };
    const libraryBytes = Math.max(0, rootUsage.bytes - trash.bytes);
    const libraryFiles = Math.max(0, rootUsage.fileCount - trash.fileCount);
    let diskFreeBytes = 0;
    try {
      const disk = status.exists && typeof fs.statfsSync === "function" ? fs.statfsSync(status.root) : null;
      diskFreeBytes = disk ? Number(disk.bavail || 0) * Number(disk.bsize || 0) : 0;
    } catch {}
    const payload = {
      root: status.root,
      exists: status.exists,
      scannedAt: new Date(now).toISOString(),
      comicCount: summaries.length,
      chapterCount: summaries.reduce((sum, comic) => sum + Number(comic.chapterCount || 0), 0),
      imageCount: summaries.reduce((sum, comic) => sum + Number(comic.imageCount || 0), 0),
      downloadedCount: summaries.reduce((sum, comic) => sum + Number(comic.downloadedCount || 0), 0),
      failedCount: summaries.reduce((sum, comic) => sum + Number(comic.failedCount || 0), 0),
      bytes: libraryBytes,
      fileCount: libraryFiles,
      totalBytes: rootUsage.bytes,
      diskFreeBytes,
      trash
    };
    storageSnapshot = { cachedAt: now, payload };
    return payload;
  }

  function purgeTrash() {
    const status = rootStatus();
    const trashRoot = safeChildPath(status.root, ".trash");
    if (!status.exists || !trashRoot || !safeStat(trashRoot)?.isDirectory()) {
      storageSnapshot = null;
      return { ok: true, removedCount: 0, removedBytes: 0, storage: storageStatus(true) };
    }
    const entries = trashEntries();
    let removedCount = 0;
    let removedBytes = 0;
    for (const entry of entries) {
      const target = safeChildPath(trashRoot, entry.name);
      if (!target || path.dirname(target) !== path.resolve(trashRoot) || !safeStat(target)?.isDirectory()) continue;
      fs.rmSync(target, { recursive: true, force: false, maxRetries: 2, retryDelay: 100 });
      removedCount += 1;
      removedBytes += entry.bytes;
    }
    storageSnapshot = null;
    return { ok: true, removedCount, removedBytes, storage: storageStatus(true) };
  }

  function directoryLookupStamp() {
    const stat = safeStat(resolvedRoot);
    return JSON.stringify([
      stat?.isDirectory() ? [stat.dev, stat.ino, stat.birthtimeMs, stat.ctimeMs, stat.mtimeMs] : null,
      database.lookupStamp()
    ]);
  }

  function listRevision() {
    return createHash("sha256").update(directoryLookupStamp()).digest("hex");
  }

  function buildDirectoryLookup(stamp = directoryLookupStamp()) {
    const lookup = { stamp, byId: new Map(), dirs: [], reusable: false };
    directoryLookup = lookup;
    if (!rootStatus().exists) return lookup;

    let entries = [];
    try {
      entries = fs.readdirSync(resolvedRoot, { withFileTypes: true });
    } catch {
      return lookup;
    }

    const directories = entries
      .filter((entry) => entry.isDirectory() && isMangaCacheDirName(entry.name))
      .sort((a, b) => mangaDirectoryCollator.compare(a.name, b.name))
      .map((entry) => path.join(resolvedRoot, entry.name));
    const candidates = directories.filter(dirPath => fs.existsSync(path.join(dirPath, "manifest.json")));
    const rows = database.comics();
    const comicsByKey = new Map();
    for (const row of rows || []) {
      const key = String(row.cache_key || "");
      // Keep comic().get()'s first-row behavior for legacy duplicate keys.
      if (!comicsByKey.has(key)) comicsByKey.set(key, row);
    }
    let sqlSourcesOnly = rows !== null;
    const records = candidates.map(dirPath => {
      const key = databaseKey(dirPath);
      const dbComic = rows === null ? database.comic(key) : comicsByKey.get(key);
      if (!String(dbComic?.source_url || "").trim()) sqlSourcesOnly = false;
      return { dirPath, sourceUrl: sourceUrlForCache(dirPath, dbComic), downloadedCount: Number(dbComic?.downloaded_count || 0) };
    });

    // A failed/restarted crawl can leave two cache folders for the same
    // catalog (for example the old zero-image folder and a later *_full
    // folder). Prefer the copy with more downloaded images so the library
    // does not show duplicate comics.
    const bestBySource = new Map();
    for (const { dirPath, sourceUrl, downloadedCount } of records) {
      if (!sourceUrl) continue;
      const current = bestBySource.get(sourceUrl);
      if (!current || downloadedCount > current.downloadedCount) {
        bestBySource.set(sourceUrl, { dirPath, downloadedCount });
      }
    }
    for (const { dirPath, sourceUrl } of records) {
      if (sourceUrl && bestBySource.get(sourceUrl)?.dirPath !== dirPath) continue;
      lookup.dirs.push(dirPath);
      for (const id of [stableMangaId(sourceUrl, dirPath), createId("mg", path.resolve(dirPath))]) {
        if (!lookup.byId.has(id)) lookup.byId.set(id, dirPath);
      }
    }
    // File-derived identities can change without updating the root directory.
    // Pending folders can likewise acquire a manifest in place. Rebuild those
    // libraries on every lookup so these changes remain immediately visible.
    lookup.reusable = sqlSourcesOnly && candidates.length === directories.length;
    return lookup;
  }

  function cacheDirs() {
    return buildDirectoryLookup().dirs.slice();
  }

  function idForDir(dirPath, dbComic = database.comic(databaseKey(dirPath))) {
    return stableMangaId(sourceUrlForCache(dirPath, dbComic), dirPath);
  }

  function cacheById(id) {
    const targetId = String(id || "");
    if (!targetId) return null;
    const stamp = directoryLookupStamp();
    const reused = directoryLookup?.reusable && directoryLookup.stamp === stamp;
    let lookup = reused ? directoryLookup : buildDirectoryLookup(stamp);
    let dirPath = lookup.byId.get(targetId);
    if (dirPath && safeStat(dirPath)?.isDirectory() && fs.existsSync(path.join(dirPath, "manifest.json"))) return dirPath;
    if (reused) {
      // No negative caching, and a removed winner must expose its next copy.
      lookup = buildDirectoryLookup();
      dirPath = lookup.byId.get(targetId);
      if (dirPath && safeStat(dirPath)?.isDirectory() && fs.existsSync(path.join(dirPath, "manifest.json"))) return dirPath;
    }
    return null;
  }

  function updateStatus(id) {
    const cacheDir = cacheById(id);
    if (!cacheDir) return null;
    return publicUpdateJob(updateJobs.get(databaseKey(cacheDir)));
  }

  function jobStatus(jobId) {
    const job = jobsById.get(String(jobId || ""));
    return job ? publicUpdateJob(job) : null;
  }

  function listJobs(limit = 12) {
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 12));
    return [...jobsById.values()]
      .sort((a, b) => {
        const runningDelta = Number(b.status === "running") - Number(a.status === "running");
        if (runningDelta) return runningDelta;
        return compareMangaJobRecency(a, b);
      })
      .slice(0, safeLimit)
      .map(publicUpdateJob);
  }

  function clearFinishedJobs() {
    let removedCount = 0;
    for (const [jobId, job] of jobsById) {
      if (job.status === "running") continue;
      jobsById.delete(jobId);
      const cacheKey = databaseKey(job.cacheDir);
      if (updateJobs.get(cacheKey) === job) updateJobs.delete(cacheKey);
      removedCount += 1;
    }
    persistJobHistory(true);
    const runningCount = [...jobsById.values()].filter((job) => job.status === "running").length;
    return {
      ok: true,
      removedCount,
      remainingCount: jobsById.size,
      runningCount
    };
  }

  function retryJob(jobId) {
    const previous = jobsById.get(String(jobId || ""));
    if (!previous) throw updateError("没有找到这条漫画任务", 404);
    if (previous.status === "running") {
      return { started: false, job: publicUpdateJob(previous) };
    }
    if (previous.status !== "failed") {
      throw updateError("只有失败的漫画任务可以重试", 409);
    }
    if (previous.retryJobId) {
      const retry = jobsById.get(previous.retryJobId);
      if (!retry || retry.cacheDir !== previous.cacheDir) throw updateError("这条漫画任务已有重试，但重试记录已不在历史中", 409);
      return { started: false, job: publicUpdateJob(retry) };
    }
    if (previous.kind === "update" && !cacheById(previous.comicId)) {
      throw updateError("这本漫画已不在资料库，不能继续更新", 409);
    }
    return startCollectorJob({
      cacheDir: previous.cacheDir,
      sourceUrl: previous.sourceUrl,
      kind: previous.kind,
      recordSource: previous.kind === "add",
      retryOf: previous
    });
  }

  function rememberRetryJob(previous, next) {
    previous.retryJobId = next.id;
    if (persistJobHistory(true)) return;
    delete previous.retryJobId;
    throw updateError("无法保存漫画重试记录，请稍后重试", 503);
  }

  function parseCatalogSource(value) {
    let parsed;
    try {
      parsed = new URL(String(value || "").trim());
    } catch {
      throw updateError("请输入有效的漫画作品链接");
    }
    if (!/^https?:$/.test(parsed.protocol)) throw updateError("只支持 HTTP 或 HTTPS 漫画链接");
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = parsed.pathname.replace(/\/+$/, "");
    let site = "";
    let comicKey = "";
    let catalogPath = "";
    if (host === "smtt6.com") {
      comicKey = /^\/man-hua-yue-du\/([^/.]+)(?:\.html)?$/i.exec(pathname)?.[1] || "";
      site = "smtt6";
      catalogPath = comicKey ? `/man-hua-yue-du/${comicKey}.html` : "";
    } else if (host === "jmd9.com" || host === "91jmd.com") {
      comicKey = /^\/manga\/([^/]+)$/i.exec(pathname)?.[1] || "";
      site = "jmd9";
      catalogPath = comicKey ? `/manga/${comicKey}` : "";
    } else if (host === "55comic.com") {
      comicKey = /^\/book\/([^/]+)$/i.exec(pathname)?.[1] || "";
      site = "55comic";
      catalogPath = comicKey ? `/book/${comicKey}` : "";
    }
    if (!comicKey || !catalogPath) {
      throw updateError("目前只支持 smtt6、jmd9/91jmd 和 55comic 的作品详情链接");
    }
    const sourceUrl = `${parsed.protocol}//${parsed.host}${catalogPath}`;
    return {
      site,
      comicKey,
      sourceUrl,
      cacheDir: path.join(path.resolve(root), `${site}_cache_${comicKey}`)
    };
  }

  function startCollectorJob({ cacheDir, sourceUrl, kind = "update", recordSource = false, retryOf }) {
    const cacheKey = databaseKey(cacheDir);
    const current = updateJobs.get(cacheKey);
    if (current?.status === "running") {
      if (retryOf) rememberRetryJob(retryOf, current);
      return { started: false, job: publicUpdateJob(current) };
    }
    if (!/^https?:\/\//i.test(sourceUrl)) {
      throw updateError("这本漫画没有可用的采集来源地址", 409);
    }
    const collectorPath = path.resolve(projectRoot, "tools", "manga_collector.py");
    if (!fs.existsSync(collectorPath)) {
      throw updateError("漫画采集器不存在", 503);
    }

    const job = {
      id: `manga-update-${Date.now()}-${++updateSequence}`,
      kind,
      comicId: stableMangaId(sourceUrl, cacheDir),
      cacheDir,
      sourceUrl,
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: "",
      totalChapters: null,
      cachedChapters: null,
      pendingChapters: null,
      processed: new Set(),
      completed: new Set(),
      failed: new Set(),
      reportedFailedChapters: 0,
      currentChapterIndex: null,
      currentChapterTitle: "",
      completedImages: 0,
      totalImages: 0,
      downloadedImages: 0,
      failedImages: 0,
      downloadedBytes: 0,
      progressPercent: 0,
      exitCode: null,
      indexError: "",
      indexPublicationReported: false,
      error: "",
      message: "正在启动增量更新",
      log: [],
      buffers: { stdout: "", stderr: "" }
    };
    updateJobs.set(cacheKey, job);
    jobsById.set(job.id, job);
    if (retryOf) {
      try {
        // Record the new job and the original retry before starting the collector.
        rememberRetryJob(retryOf, job);
      } catch (error) {
        jobsById.delete(job.id);
        if (current) updateJobs.set(cacheKey, current);
        else updateJobs.delete(cacheKey);
        throw error;
      }
    } else {
      trimJobHistory();
      persistJobHistory(true);
    }

    const args = [
      collectorPath,
      sourceUrl,
      "--out",
      cacheDir,
      "--database",
      resolvedDatabasePath
    ];
    if (recordSource) {
      args.push("--sources-file", path.join(path.resolve(root), "smtt6_sources.txt"));
    } else {
      args.push("--no-record-source");
    }
    let child;
    try {
      child = spawnProcess(pythonPath, args, {
        cwd: path.resolve(projectRoot),
        env: {
          ...process.env,
          FANHAO_MANGA_ROOT: path.resolve(root),
          PYTHONUTF8: "1"
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
    } catch (error) {
      finishUpdateJob(job, null, error);
      return { started: true, job: publicUpdateJob(job) };
    }
    connectUpdateOutput(job, child.stdout, "stdout");
    connectUpdateOutput(job, child.stderr, "stderr");
    child.once?.("error", (error) => finishUpdateJob(job, null, error));
    child.once?.("close", (code) => finishUpdateJob(job, code));
    return { started: true, job: publicUpdateJob(job) };
  }

  function startUpdate(id) {
    const cacheDir = cacheById(id);
    if (!cacheDir) throw updateError("没有找到这本漫画", 404);
    const cacheKey = databaseKey(cacheDir);
    const sourceUrl = sourceUrlForCache(cacheDir, database.comic(cacheKey));
    return startCollectorJob({ cacheDir, sourceUrl, kind: "update" });
  }

  function startAdd(value) {
    const source = parseCatalogSource(value);
    const existingCache = cacheDirs().find((cacheDir) => (
      sourceIdentity(sourceUrlForCache(cacheDir, database.comic(databaseKey(cacheDir))))
      === sourceIdentity(source.sourceUrl)
    ));
    if (existingCache) {
      const result = startCollectorJob({
        cacheDir: existingCache,
        sourceUrl: source.sourceUrl,
        kind: "update"
      });
      return { ...result, existing: true };
    }
    const result = startCollectorJob({
      cacheDir: source.cacheDir,
      sourceUrl: source.sourceUrl,
      kind: "add",
      recordSource: true
    });
    return { ...result, existing: false };
  }

  function sourceIdentity(value) {
    try {
      const parsed = new URL(String(value || "").trim());
      parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
      if (parsed.hostname === "91jmd.com") parsed.hostname = "jmd9.com";
      parsed.hash = "";
      parsed.search = "";
      parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
      return parsed.toString();
    } catch {
      return String(value || "").trim();
    }
  }

  function removeTrackedSource(sourceUrl) {
    const sourcesPath = path.join(path.resolve(root), "smtt6_sources.txt");
    if (!sourceUrl || !fs.existsSync(sourcesPath)) return false;
    const original = fs.readFileSync(sourcesPath, "utf8");
    const newline = original.includes("\r\n") ? "\r\n" : "\n";
    const hadFinalNewline = /\r?\n$/.test(original);
    const target = sourceIdentity(sourceUrl);
    let removed = false;
    const kept = original.split(/\r?\n/).filter((line, index, lines) => {
      if (index === lines.length - 1 && !line && hadFinalNewline) return false;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return true;
      const trackedUrl = trimmed.split("|", 1)[0].trim();
      if (sourceIdentity(trackedUrl) !== target) return true;
      removed = true;
      return false;
    });
    if (removed) {
      fs.writeFileSync(
        sourcesPath,
        `${kept.join(newline)}${hadFinalNewline ? newline : ""}`,
        "utf8"
      );
    }
    return removed;
  }

  function addTrackedSource(sourceUrl) {
    const normalizedUrl = String(sourceUrl || "").trim();
    if (!normalizedUrl) return false;
    const sourcesPath = path.join(path.resolve(root), "smtt6_sources.txt");
    let original = "";
    try { original = fs.readFileSync(sourcesPath, "utf8"); } catch {}
    const target = sourceIdentity(normalizedUrl);
    const tracked = original.split(/\r?\n/).some((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return false;
      return sourceIdentity(trimmed.split("|", 1)[0].trim()) === target;
    });
    if (tracked) return false;
    const newline = original.includes("\r\n") ? "\r\n" : "\n";
    const prefix = original && !/\r?\n$/.test(original) ? newline : "";
    fs.appendFileSync(sourcesPath, `${prefix}${normalizedUrl}${newline}`, "utf8");
    return true;
  }

  function trashComic(id) {
    const cacheDir = cacheById(id);
    if (!cacheDir) throw updateError("没有找到这本漫画", 404);
    const cacheKey = databaseKey(cacheDir);
    if (updateJobs.get(cacheKey)?.status === "running") {
      throw updateError("这本漫画正在更新，请等待更新结束后再删除", 409);
    }

    const resolvedRoot = path.resolve(root);
    const relative = path.relative(resolvedRoot, cacheDir);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw updateError("漫画目录不在允许删除的资料库中", 400);
    }
    const comic = publicSummary(cacheDir);
    const trashRoot = path.join(resolvedRoot, ".trash");
    fs.mkdirSync(trashRoot, { recursive: true });
    const suffix = new Date().toISOString().replace(/[-:.TZ]/g, "");
    let trashName = `${path.basename(cacheDir)}__${suffix}`;
    let trashPath = path.join(trashRoot, trashName);
    for (let counter = 2; fs.existsSync(trashPath); counter += 1) {
      trashName = `${path.basename(cacheDir)}__${suffix}_${counter}`;
      trashPath = path.join(trashRoot, trashName);
    }
    fs.renameSync(cacheDir, trashPath);
    directoryLookup = null;
    storageSnapshot = null;

    const deletedAt = new Date().toISOString();
    try {
      fs.writeFileSync(path.join(trashPath, "deleted.json"), JSON.stringify({
        id: comic.id,
        title: comic.title,
        sourceUrl: comic.sourceUrl,
        originalDirectory: path.basename(cacheDir),
        deletedAt
      }, null, 2), "utf8");
    } catch {
      // The directory has already been moved safely; metadata is best effort.
    }
    const sourceRemoved = removeTrackedSource(comic.sourceUrl);
    updateJobs.delete(cacheKey);
    return {
      ok: true,
      deleted: true,
      recoverable: true,
      sourceRemoved,
      deletedAt,
      trashName,
      comic: { id: comic.id, title: comic.title }
    };
  }

  function restoreTrashEntry(name) {
    const status = rootStatus();
    const trashRoot = safeChildPath(status.root, ".trash");
    const entryName = String(name || "").trim();
    if (!status.exists || !trashRoot || !entryName || path.basename(entryName) !== entryName) {
      throw updateError("回收站项目无效", 400);
    }
    const entryPath = safeChildPath(trashRoot, entryName);
    if (!entryPath || path.dirname(entryPath) !== path.resolve(trashRoot) || !safeStat(entryPath)?.isDirectory()) {
      throw updateError("没有找到这项回收内容", 404);
    }
    const metadata = readJsonFile(path.join(entryPath, "deleted.json"), {});
    const originalDirectory = String(metadata.originalDirectory || "").trim();
    if (!isMangaCacheDirName(originalDirectory) || !fs.existsSync(path.join(entryPath, "manifest.json"))) {
      throw updateError("回收内容缺少有效的漫画资料", 400);
    }
    const sourceUrl = String(metadata.sourceUrl || "").trim();
    if (sourceUrl) {
      const duplicate = cacheDirs().find((cacheDir) => sourceIdentity(publicSummary(cacheDir).sourceUrl) === sourceIdentity(sourceUrl));
      if (duplicate) throw updateError("资料库中已经存在同源漫画", 409);
    }
    const targetPath = safeChildPath(status.root, originalDirectory);
    if (!targetPath || path.dirname(targetPath) !== path.resolve(status.root)) {
      throw updateError("原漫画目录无效", 400);
    }
    if (fs.existsSync(targetPath)) throw updateError("原漫画目录已经存在，无法覆盖恢复", 409);
    fs.renameSync(entryPath, targetPath);
    directoryLookup = null;
    try { fs.unlinkSync(path.join(targetPath, "deleted.json")); } catch {}
    const sourceTracked = addTrackedSource(sourceUrl);
    storageSnapshot = null;
    return {
      ok: true,
      restored: true,
      sourceTracked,
      comic: publicSummary(targetPath),
      storage: storageStatus(true)
    };
  }

  function chapterImageStats(chapter) {
    const images = Array.isArray(chapter?.images) ? chapter.images : [];
    const downloaded = Number(chapter?.downloaded_count || 0) || images.filter((image) => image?.status === "downloaded").length || images.length;
    return {
      imageCount: Number(chapter?.image_count || 0) || images.length,
      downloadedCount: downloaded,
      failedCount: Number(chapter?.failed_count || 0)
    };
  }

  function chapterIndex(chapter, fallbackIndex = 0) {
    const value = Number(chapter?.index);
    return Number.isFinite(value) && value > 0 ? value : fallbackIndex + 1;
  }

  function firstImage(chapter) {
    const images = Array.isArray(chapter?.images) ? chapter.images : [];
    return images.find((image) => image?.local_path) || images[0] || null;
  }

  function imageUrl(mangaId, chapterNumber, imageIndex) {
    return `/media/manga/${encodeURIComponent(mangaId)}/${encodeURIComponent(String(chapterNumber))}/${encodeURIComponent(String(imageIndex))}`;
  }

  function summarizeManifest(manifest) {
    const chapters = Array.isArray(manifest.chapters) ? manifest.chapters : [];
    const summary = { chapterCount: chapters.length, doneChapterCount: 0, imageCount: 0, downloadedCount: 0, failedCount: 0,
      coverChapter: 0, coverImage: 0, createdAt: manifest.created_at };
    for (let index = 0; index < chapters.length; index += 1) {
      const chapter = chapters[index];
      const stats = chapterImageStats(chapter);
      summary.imageCount += stats.imageCount;
      summary.downloadedCount += stats.downloadedCount;
      summary.failedCount += stats.failedCount;
      if (["done", "repaired"].includes(String(chapter?.status || "").toLowerCase())) summary.doneChapterCount += 1;
      if (!summary.coverChapter) {
        const image = firstImage(chapter);
        if (image) {
          summary.coverChapter = chapterIndex(chapter, index);
          summary.coverImage = Number(image.index || 1);
        }
      }
    }
    return summary;
  }

  function readManifestSummary(cacheDir, context) {
    // Chapter/detail reads must build the summary and body from the same manifest.
    if (context && typeof context === "object") return summarizeManifest(readMangaManifest(cacheDir, context));
    const file = path.join(cacheDir, "manifest.json");
    const stamp = manifestFileStamp(file);
    const cached = manifestSummaries.get(file);
    manifestSummaries.delete(file);
    if (stamp && cached?.stamp === stamp) {
      manifestSummaries.set(file, cached);
      return cached.summary;
    }
    const unreadable = Symbol();
    const manifest = readJsonFile(file, unreadable);
    if (manifest === unreadable) return summarizeManifest({});
    const summary = summarizeManifest(manifest);
    const { createdAt } = summary;
    if (stamp && file.length <= 2048 && (createdAt == null || typeof createdAt !== "object")
        && (typeof createdAt !== "string" || createdAt.length <= 128) && manifestFileStamp(file) === stamp) {
      // Keep only scalar facts. Detach short strings from the parsed file.
      if (manifestSummaries.size >= MANGA_MANIFEST_SUMMARY_CACHE_LIMIT) manifestSummaries.delete(manifestSummaries.keys().next().value);
      manifestSummaries.set(file, { stamp, summary: structuredClone(summary) });
    }
    return summary;
  }

  function publicSummary(cacheDir, manifestContext = null) {
    const dbComic = database.comic(databaseKey(cacheDir));
    return summaryForComic(cacheDir, dbComic, manifestContext);
  }

  function publicSummaries() {
    const directories = cacheDirs();
    const rows = database.comicSummaries?.(directories.map(databaseKey));
    if (!rows) return directories.map(publicSummary);
    const coversPending = [];
    const summaries = directories.map((directory, index) =>
      summaryForComic(directory, rows[index], null, undefined, key => {
        coversPending.push({ key, index });
        return null;
      }));
    if (coversPending.length) {
      const covers = database.summaryFirstImages(coversPending.map(({ key }) => key));
      for (const [ordinal, { key, index }] of coversPending.entries()) {
        const cover = covers ? covers[ordinal] : database.firstImage(key);
        summaries[index].coverUrl = firstImageCoverUrl(summaries[index].id, cover);
      }
    }
    return summaries;
  }

  function firstImageCoverUrl(id, image) {
    return image ? imageUrl(id, Number(image.chapter_index || 1), Number(image.image_index || 1)) : "";
  }

  function summaryForComic(cacheDir, dbComic, manifestContext, id = idForDir(cacheDir, dbComic), readFirstImage = database.firstImage) {
    const dirName = path.basename(cacheDir);
    const metadata = metadataForCache(cacheDir, dbComic, metadataInputs);
    const dbCover = dbComic && !metadata.localCover && !metadata.coverUrl
      ? readFirstImage(databaseKey(cacheDir)) : null;
    if (dbComic) {
      return {
        id,
        title: cleanComicTitle(dbComic.title, dirName),
        dirName,
        site: String(dbComic.site || mangaSiteFromDirName(dirName)),
        sourceUrl: sourceUrlForCache(cacheDir, dbComic),
        author: metadata.author,
        description: metadata.description,
        status: metadata.status,
        region: metadata.region,
        category: metadata.category,
        tags: metadata.tags,
        updatedAt: String(dbComic.updated_at || dbComic.last_sync_at || "").trim(),
        chapterCount: Number(dbComic.chapter_count || 0),
        doneChapterCount: Number(dbComic.done_chapter_count || 0),
        imageCount: Number(dbComic.image_count || 0),
        downloadedCount: Number(dbComic.downloaded_count || 0),
        failedCount: Number(dbComic.failed_count || 0),
        coverUrl: metadata.localCover
          ? `/media/manga-cover/${encodeURIComponent(id)}`
          : metadata.coverUrl || firstImageCoverUrl(id, dbCover)
      };
    }
    const catalog = readJsonFile(path.join(cacheDir, "catalog.json"), {});
    const manifest = readManifestSummary(cacheDir, manifestContext);
    const coverUrl = manifest.coverChapter ? imageUrl(id, manifest.coverChapter, manifest.coverImage) : "";

    return {
      id,
      title: cleanComicTitle(catalog.title, dirName),
      dirName,
      site: mangaSiteFromDirName(dirName),
      sourceUrl: String(catalog.url || "").trim(),
      author: metadata.author,
      description: metadata.description,
      status: metadata.status,
      region: metadata.region,
      category: metadata.category,
      tags: metadata.tags,
      updatedAt: String(catalog.updated_at || manifest.createdAt || "").trim(),
      chapterCount: manifest.chapterCount,
      doneChapterCount: manifest.doneChapterCount,
      imageCount: manifest.imageCount,
      downloadedCount: manifest.downloadedCount,
      failedCount: manifest.failedCount,
      coverUrl: metadata.localCover
        ? `/media/manga-cover/${encodeURIComponent(id)}`
        : metadata.coverUrl || coverUrl
    };
  }

  function publicChapterSummary(mangaId, chapter, index, coverImage = null) {
    const resolvedChapterIndex = chapterIndex(chapter, index);
    const stats = chapterImageStats(chapter);
    const image = coverImage || firstImage(chapter);
    return {
      index: resolvedChapterIndex,
      title: String(chapter?.title || `第 ${resolvedChapterIndex} 话`).trim(),
      slug: String(chapter?.slug || "").trim(),
      status: String(chapter?.status || "").trim(),
      imageCount: stats.imageCount,
      downloadedCount: stats.downloadedCount,
      failedCount: stats.failedCount,
      coverUrl: image ? imageUrl(mangaId, resolvedChapterIndex, Number(image.index || 1)) : ""
    };
  }

  function publicChapterNavigationItem(chapter, index) {
    if (!chapter) return null;
    const resolvedChapterIndex = chapterIndex(chapter, index);
    const stats = chapterImageStats(chapter);
    return {
      index: resolvedChapterIndex,
      title: String(chapter?.title || `第 ${resolvedChapterIndex} 话`).trim(),
      status: String(chapter?.status || "").trim(),
      imageCount: stats.imageCount,
      downloadedCount: stats.downloadedCount
    };
  }

  function publicDetail(cacheDir) {
    const manifestContext = {};
    const summary = publicSummary(cacheDir, manifestContext);
    const dbChapters = database.chapters(databaseKey(cacheDir));
    if (dbChapters.length) {
      const createdAt = String(database.comic(databaseKey(cacheDir))?.created_at || "").trim();
      const chapters = dbChapters.map(chapterFromDatabase);
      const covers = database.detailFirstImages(databaseKey(cacheDir), chapters.map(chapter => chapter.index), { indexOnly: true });
      return {
        ...summary,
        createdAt,
        chapters: chapters.map((chapter, index) => {
          const coverImage = covers ? covers[index] : database.firstImage(databaseKey(cacheDir), chapter.index);
          return publicChapterSummary(summary.id, chapter, index, imageFromDatabase(coverImage));
        })
      };
    }
    const manifest = readMangaManifest(cacheDir, manifestContext);
    const chapters = Array.isArray(manifest.chapters) ? manifest.chapters : [];
    return {
      ...summary,
      createdAt: String(manifest.created_at || "").trim(),
      chapters: chapters.map((chapter, index) => publicChapterSummary(summary.id, chapter, index))
    };
  }

  function findChapter(cacheDir, requestedIndex, { downloadContext = null, manifestContext = null, cacheImageChapter = false } = {}) {
    const dbChapter = database.chapter(databaseKey(cacheDir), requestedIndex);
    if (dbChapter) {
      return {
        chapter: chapterFromDatabase(dbChapter),
        arrayIndex: Math.max(0, Number(dbChapter.chapter_index || 1) - 1),
        chapterIndex: Number(dbChapter.chapter_index || requestedIndex),
        fromDatabase: true
      };
    }
    const target = Number(requestedIndex);
    return cacheImageChapter
      ? findCachedManifestImageChapter(cacheDir, target)
      : findManifestChapter(cacheDir, target, downloadContext, manifestContext);
  }

  function findManifestChapter(cacheDir, target, downloadContext = null, manifestContext = null) {
    if (downloadContext?.chapters) return downloadContext.chapters.get(target) || null;
    const detail = readMangaManifest(cacheDir, manifestContext);
    const chapters = Array.isArray(detail.chapters) ? detail.chapters : [];
    if (downloadContext) {
      downloadContext.chapters = new Map();
      for (let index = 0; index < chapters.length; index += 1) {
        const chapter = chapters[index];
        const resolvedIndex = chapterIndex(chapter, index);
        if (!downloadContext.chapters.has(resolvedIndex)) {
          downloadContext.chapters.set(resolvedIndex, { chapter, arrayIndex: index, chapterIndex: resolvedIndex });
        }
      }
      return downloadContext.chapters.get(target) || null;
    }
    for (let index = 0; index < chapters.length; index += 1) {
      const chapter = chapters[index];
      if (chapterIndex(chapter, index) === target) {
        return { chapter, arrayIndex: index, chapterIndex: target };
      }
    }
    return null;
  }

  function findCachedManifestImageChapter(cacheDir, target) {
    const file = path.join(cacheDir, "manifest.json");
    const stamp = manifestFileStamp(file);
    const cached = manifestImageChapterCache;
    if (stamp && cached?.file === file && cached.stamp === stamp && cached.found.chapterIndex === target) return cached.found;
    manifestImageChapterCache = null;
    const found = findManifestChapter(cacheDir, target);
    if (!stamp || !found) return found;
    const chapter = retainManifestImageChapter(found.chapter);
    if (chapter && manifestFileStamp(file) === stamp) {
      manifestImageChapterCache = { file, stamp, found: { ...found, chapter } };
    }
    return found;
  }

  function chapterNavigation(cacheDir, found, chapterCount, manifestContext) {
    const cacheKey = databaseKey(cacheDir);
    const stamp = found.fromDatabase && chapterCount >= MANGA_NAVIGATION_CACHE_MIN_CHAPTERS
      && chapterCount <= MANGA_NAVIGATION_CACHE_MAX_CHAPTERS ? database.lookupStamp() : null;
    let chapters;
    let positions;
    if (stamp && chapterNavigationCache?.cacheKey === cacheKey && chapterNavigationCache.stamp === stamp) {
      ({ chapters, positions } = chapterNavigationCache);
    } else if (found.fromDatabase) {
      if (chapterNavigationCache?.cacheKey === cacheKey) chapterNavigationCache = null;
      const projected = chapterCount >= MANGA_NAVIGATION_CACHE_MIN_CHAPTERS ? database.navigationChapters(cacheKey) : null;
      chapters = (projected ?? database.chapters(cacheKey)).map(row => ({
        index: Number(row.chapter_index || 0),
        title: String(row.title || ""),
        status: String(row.status || ""),
        image_count: Number(row.image_count || 0),
        downloaded_count: Number(row.downloaded_count || 0)
      }));
      if (stamp && chapters.length >= MANGA_NAVIGATION_CACHE_MIN_CHAPTERS && chapters.length <= MANGA_NAVIGATION_CACHE_MAX_CHAPTERS
        && chapters.reduce((units, chapter) => units + chapter.title.length + chapter.status.length, 0) <= MANGA_NAVIGATION_CACHE_MAX_TEXT_UNITS
        && stamp === database.lookupStamp()) {
        positions = new Map();
        chapters.forEach((chapter, index) => {
          // The old search selects the first normalized index, even if a
          // legacy row uses an ordinal fallback or shares another row's index.
          const key = chapterIndex(chapter, index);
          if (!positions.has(key)) positions.set(key, index);
        });
        chapterNavigationCache = { cacheKey, stamp, chapters, positions };
      }
    } else {
      const manifest = readMangaManifest(cacheDir, manifestContext);
      chapters = Array.isArray(manifest?.chapters) ? manifest.chapters : [];
    }
    const chapterList = chapters.length ? chapters : [found.chapter];
    const chapterPosition = Math.max(0, positions ? positions.get(found.chapterIndex) ?? 0
      : chapterList.findIndex((chapter, index) => chapterIndex(chapter, index) === found.chapterIndex));
    return {
      position: chapterPosition + 1,
      total: chapterList.length,
      previous: chapterPosition > 0 ? publicChapterNavigationItem(chapterList[chapterPosition - 1], chapterPosition - 1) : null,
      next: chapterPosition + 1 < chapterList.length
        ? publicChapterNavigationItem(chapterList[chapterPosition + 1], chapterPosition + 1) : null
    };
  }

  async function publicChapter(cacheDir, requestedIndex, manga, manifestContext = {}, { signal } = {}) {
    try {
      return await chapterReads.run(Symbol(), ({ signal: chapterSignal }) =>
        buildPublicChapter(cacheDir, requestedIndex, manga, manifestContext, chapterSignal), { signal });
    } catch (error) {
      if (error?.code === "ARCHIVE_READER_BUSY") {
        throw Object.assign(updateError("漫画章节读取繁忙，请稍后重试", 503), { code: "MANGA_DIMENSIONS_BUSY" });
      }
      if (error?.code === "ARCHIVE_READER_STOPPED" || (chapterCloseError && error === chapterCloseError)) {
        throw Object.assign(updateError("漫画章节读取已停止，请稍后重试", 503), { code: "MANGA_DIMENSIONS_STOPPED" });
      }
      throw error;
    }
  }

  async function buildPublicChapter(cacheDir, requestedIndex, manga, manifestContext, signal) {
    if (manga === undefined) manga = publicSummary(cacheDir, manifestContext);
    const found = findChapter(cacheDir, requestedIndex, { manifestContext });
    if (!found) return null;
    const cacheKey = databaseKey(cacheDir);
    const navigation = chapterNavigation(cacheDir, found, manga.chapterCount, manifestContext);
    const images = found.fromDatabase
      ? database.images(cacheKey, found.chapterIndex).map(imageFromDatabase)
      : Array.isArray(found.chapter.images) ? found.chapter.images : [];
    const summary = publicChapterSummary(manga.id, found.chapter, found.arrayIndex, found.fromDatabase
      ? imageFromDatabase(database.firstImage(cacheKey, found.chapterIndex)) : null);
    const pages = await readMangaPages(images, signal, async (image, index) => {
      const resolvedImageIndex = Number(image?.index || index + 1);
      const localPath = String(image?.local_path || "");
      const filePath = localPath ? safeChildPath(cacheDir, localPath) : null;
      const dimensions = await readImageDimensions(filePath, signal, imageDimensionCache, recordChapterCloseFailure);
      return {
        index: resolvedImageIndex,
        name: path.basename(localPath) || `${String(resolvedImageIndex).padStart(3, "0")}`,
        localPath,
        contentType: String(image?.content_type || "").trim(),
        bytes: Number(image?.bytes || 0),
        status: String(image?.status || "").trim(),
        ...(dimensions || {}),
        url: imageUrl(manga.id, found.chapterIndex, resolvedImageIndex)
      };
    });
    return { ...summary, images: pages, navigation };
  }

  function imageRecord(cacheDir, chapterNumber, imageIndex) {
    const dbImage = database.image(databaseKey(cacheDir), chapterNumber, imageIndex);
    const dbChapter = database.chapter(databaseKey(cacheDir), chapterNumber);
    if (dbImage && dbChapter) {
      const resolvedImage = imageFromDatabase(dbImage);
      if (!resolvedImage?.local_path) return null;
      return {
        chapter: chapterFromDatabase(dbChapter),
        image: resolvedImage,
        chapterIndex: Number(dbChapter.chapter_index || chapterNumber),
        imageIndex: Number(dbImage.image_index || imageIndex)
      };
    }
    const found = findChapter(cacheDir, chapterNumber, { cacheImageChapter: true });
    if (!found) return null;
    const images = Array.isArray(found.chapter.images) ? found.chapter.images : [];
    const targetImageIndex = Number(imageIndex);
    const image = images.find((item, index) => Number(item?.index || index + 1) === targetImageIndex);
    if (!image?.local_path) return null;
    return { chapter: found.chapter, image, chapterIndex: found.chapterIndex, imageIndex: targetImageIndex || 1 };
  }

  function chapterDirFromRecord(cacheDir, chapter, sourceImagePath) {
    const candidates = [];
    if (chapter?.html_path) candidates.push(path.dirname(String(chapter.html_path)));
    if (sourceImagePath) candidates.push(path.dirname(path.dirname(sourceImagePath)));
    for (const candidate of candidates) {
      if (!candidate || candidate === "." || candidate === path.sep) continue;
      const target = safeChildPath(cacheDir, candidate);
      if (target && path.relative(cacheDir, target)) return target;
    }
    return null;
  }

  async function serveImage(res, mangaId, chapterNumber, imageIndex) {
    const cacheDir = cacheById(decodeURIComponent(mangaId));
    if (!cacheDir) {
      notFound(res);
      return;
    }
    const record = imageRecord(cacheDir, decodeURIComponent(chapterNumber), decodeURIComponent(imageIndex));
    if (!record) {
      notFound(res);
      return;
    }

    const sourceImagePath = safeChildPath(cacheDir, record.image.local_path);
    const chapterDir = chapterDirFromRecord(cacheDir, record.chapter, sourceImagePath);
    if (!chapterDir || !sourceImagePath) {
      notFound(res);
      return;
    }
    const memberPath = path.relative(chapterDir, sourceImagePath).replace(/\\/g, "/");
    const archivePath = `${chapterDir}.zip`;
    await serveArchiveMemberImage(res, {
      sourceType: "manga",
      archivePath,
      memberPath,
      fallbackPath: sourceImagePath,
      contentType: record.image.content_type || mimeTypes[normalizeExt(memberPath)] || ""
    });
  }

  function resolveLocalCover(cacheDir) {
    const dbComic = database.comic(databaseKey(cacheDir));
    const metadata = metadataForCache(cacheDir, dbComic, metadataInputs);
    if (metadata.localCover) {
      const configured = safeChildPath(cacheDir, metadata.localCover);
      if (safeStat(configured)?.isFile()) return configured;
    }
    for (const name of ["cover.webp", "cover.jpg", "cover.jpeg", "cover.png"]) {
      const candidate = path.join(cacheDir, name);
      if (safeStat(candidate)?.isFile()) return candidate;
    }
    return null;
  }

  async function serveCover(req, res, mangaId) {
    const cacheDir = cacheById(decodeURIComponent(mangaId));
    const coverPath = cacheDir ? resolveLocalCover(cacheDir) : null;
    if (!coverPath) {
      notFound(res);
      return;
    }
    await serveWholeFile(req, res, coverPath, (stat) => ({
      "Content-Type": mimeTypes[normalizeExt(coverPath)] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": "private, max-age=86400",
      "Content-Disposition": "inline"
    }));
  }

  function zipPathSegment(value, fallback = "chapter") {
    const cleaned = String(value || "")
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
      .replace(/\s+/g, " ")
      .trim();
    return (cleaned || fallback).slice(0, 120);
  }

  async function realDownloadChild(parent, candidate, signal) {
    if (!candidate || signal.aborted) return null;
    try {
      const target = await fs.promises.realpath(candidate);
      if (signal.aborted) return null;
      const relative = path.relative(parent, target);
      return relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) ? target : null;
    } catch {
      return null;
    }
  }

  async function downloadDirectory(mangaId, signal) {
    if (signal.aborted) return null;
    const cacheDir = cacheById(decodeURIComponent(mangaId));
    if (!cacheDir) return null;
    try {
      const realRoot = await fs.promises.realpath(resolvedRoot);
      const realCacheDir = await realDownloadChild(realRoot, cacheDir, signal);
      return realCacheDir ? { cacheDir, realCacheDir } : null;
    } catch {
      return null;
    }
  }

  async function downloadFile({ cacheDir, realCacheDir }, candidate, signal) {
    if (!candidate || signal.aborted) return null;
    const sourcePath = await realDownloadChild(realCacheDir, safeChildPath(cacheDir, candidate), signal);
    if (!sourcePath || signal.aborted) return null;
    try {
      const stat = await fs.promises.stat(sourcePath);
      return !signal.aborted && stat.isFile() ? { path: sourcePath, expectedStat: stat } : null;
    } catch {
      return null;
    }
  }

  function chapterDownloadRecord(directory, requestedIndex, downloadContext = null) {
    const { cacheDir } = directory;
    const found = findChapter(cacheDir, requestedIndex, { downloadContext, manifestContext: downloadContext?.manifestContext });
    if (!found) return null;
    // Downloads need the stored image paths, not reader navigation, covers or
    // image dimensions. Keep the manifest snapshot local to this download.
    const chapter = publicChapterSummary("", found.chapter, found.arrayIndex);
    const images = found.fromDatabase
      ? database.images(databaseKey(cacheDir), found.chapterIndex).map(imageFromDatabase)
      : Array.isArray(found.chapter.images) ? found.chapter.images : [];
    return { chapter, images };
  }

  async function chapterDownloadFile(directory, image, index, signal) {
    const source = await downloadFile(directory, image?.local_path, signal);
    if (!source) return null;
    const extension = path.extname(String(image.local_path).replace(/[\\/]+/g, path.sep)).toLowerCase();
    const resolvedImageIndex = Number(image?.index || index + 1);
    const imageIndex = Math.max(1, Number(resolvedImageIndex || index + 1));
    return { ...source, name: `${String(imageIndex).padStart(4, "0")}${extension}` };
  }

  async function chapterDownloadFiles(directory, images, signal) {
    const files = await readMangaPages(images, signal, (image, index) => chapterDownloadFile(directory, image, index, signal));
    return files.filter(Boolean);
  }

  function attachmentDisposition(fileName) {
    const name = String(fileName || "漫画.zip").replace(/[\\/\u0000-\u001f]/g, "_");
    const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "manga.zip";
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }

  function sendDownloadJson(req, res, status, body, headers = {}) {
    const payload = Buffer.from(JSON.stringify(body));
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": payload.length,
      "Cache-Control": "no-store",
      ...headers
    });
    if (req.method === "HEAD") return res.end();
    res.end(payload);
  }

  async function prepareDownload(req, res, mangaId, prepare) {
    const controller = new AbortController();
    const unavailable = () => controller.signal.aborted || req.aborted || res.destroyed || res.writableEnded;
    const abort = () => {
      controller.abort();
      if (!res.destroyed && !res.writableEnded) res.destroy();
    };
    const onClose = () => { if (!res.writableEnded) abort(); };
    if (req.aborted) abort();
    if (unavailable()) return null;
    req.once?.("aborted", abort);
    res.once?.("close", onClose);
    try {
      const result = await downloadPreflights.run(Symbol(), async ({ signal }) => {
        const directory = await downloadDirectory(mangaId, signal);
        return directory && !signal.aborted ? prepare(directory, signal) : null;
      }, { signal: controller.signal });
      if (unavailable()) return null;
      if (!result) notFound(res);
      return result;
    } catch (error) {
      if (unavailable()) return null;
      const code = error?.code === "ARCHIVE_READER_BUSY" ? "MANGA_DOWNLOAD_BUSY"
        : error?.code === "ARCHIVE_READER_STOPPED" ? "MANGA_DOWNLOAD_STOPPED" : "";
      if (!code) throw error;
      sendDownloadJson(req, res, 503, { error: "暂时无法准备漫画下载，请稍后重试", code, retryable: true }, { "Retry-After": "1" });
      return null;
    } finally {
      req.off?.("aborted", abort);
      res.off?.("close", onClose);
    }
  }

  async function prepareChapterDownload(directory, chapterNumber, signal) {
    const record = chapterDownloadRecord(directory, decodeURIComponent(chapterNumber));
    if (!record) return null;
    // Prepared chapter ZIPs follow the first stored image's directory layout.
    // A valid ZIP makes loose-page path and stat checks unnecessary.
    const firstImage = record.images[0];
    const firstImagePath = firstImage?.local_path ? safeChildPath(directory.cacheDir, firstImage.local_path) : null;
    const chapterDir = chapterDirFromRecord(directory.cacheDir, null, firstImagePath);
    const archive = chapterDir ? await downloadFile(directory, `${chapterDir}.zip`, signal) : null;
    const files = archive ? [] : await chapterDownloadFiles(directory, record.images, signal);
    if (signal.aborted || (!archive && !files.length)) return null;
    const comic = publicSummary(directory.cacheDir);
    const fileName = `${comic.title} - ${record.chapter.title || `第${record.chapter.index}话`}.zip`;
    return { archive, files, fileName };
  }

  async function serveChapterDownload(req, res, mangaId, chapterNumber) {
    const prepared = await prepareDownload(req, res, mangaId, (directory, signal) => prepareChapterDownload(directory, chapterNumber, signal));
    if (!prepared || req.aborted || res.destroyed || res.writableEnded) return;
    const { archive, files, fileName } = prepared;
    if (archive) {
      await serveWholeFile(req, res, archive.path, (stat) => ({
        "Content-Type": "application/zip",
        "Content-Length": stat.size,
        "Content-Disposition": attachmentDisposition(fileName),
        "Cache-Control": "no-store"
      }), { validateFile: (stat) => validateZipSource(archive, stat) });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": attachmentDisposition(fileName),
      "Cache-Control": "no-store"
    });
    if (req.method === "HEAD") return res.end();
    await streamStoredZip(res, files);
  }

  async function prepareComicDownload(directory, signal) {
    const { cacheDir } = directory;
    const manifestContext = {};
    const comic = publicSummary(cacheDir, manifestContext);
    if (!mangaWholeDownloadReady(comic)) {
      return { error: {
        error: "漫画尚未下载完成，整本下载将在全部章节完成后可用",
        code: "MANGA_DOWNLOAD_INCOMPLETE",
        chapterCount: Number(comic.chapterCount || 0),
        doneChapterCount: Number(comic.doneChapterCount || 0),
        failedCount: Number(comic.failedCount || 0)
      } };
    }
    const cacheKey = databaseKey(cacheDir);
    const expectedFiles = Number(comic.downloadedCount || 0);
    const records = database.downloadChapters(cacheKey, expectedFiles);
    const rows = records ? [] : database.chapters(cacheKey);
    const chapters = records ?? (rows.length ? rows.map(chapterFromDatabase) : readMangaManifest(cacheDir, manifestContext).chapters);
    const chapterList = Array.isArray(chapters) ? chapters : [];
    const downloadContext = { manifestContext };
    const files = [];
    let missingChapter = false;
    for (let start = 0; start < chapterList.length; start += MANGA_DOWNLOAD_CHAPTER_BATCH) {
      if (signal.aborted) return null;
      const tasks = [];
      const chaptersWithPages = new Set();
      const end = Math.min(chapterList.length, start + MANGA_DOWNLOAD_CHAPTER_BATCH);
      for (let index = start; index < end; index++) {
        const record = records ? records[index] : chapterDownloadRecord(directory, chapterIndex(chapterList[index], index), downloadContext);
        if (!record) continue;
        const { index: chapterNumber, title } = record.chapter;
        const folder = `${String(chapterNumber).padStart(4, "0")}_${zipPathSegment(title, `第${chapterNumber}话`)}`;
        record.images.forEach((image, pageIndex) => tasks.push({ image, pageIndex, folder, ordinal: index }));
      }
      const checked = await readMangaPages(tasks, signal, async ({ image, pageIndex, folder, ordinal }) => {
        const file = await chapterDownloadFile(directory, image, pageIndex, signal);
        if (!file) return null;
        chaptersWithPages.add(ordinal);
        return { ...file, name: `${folder}/${file.name}` };
      });
      if (signal.aborted) return null;
      if (chaptersWithPages.size !== end - start) missingChapter = true;
      for (const file of checked) if (file) files.push(file);
    }
    if (missingChapter || files.length !== expectedFiles) {
      return { error: {
        error: "漫画文件不完整，请先更新修复后再下载整本",
        code: "MANGA_DOWNLOAD_FILES_MISSING",
        expectedFiles,
        availableFiles: files.length
      } };
    }
    return { files, fileName: `${comic.title}.zip` };
  }

  async function serveComicDownload(req, res, mangaId) {
    const prepared = await prepareDownload(req, res, mangaId, prepareComicDownload);
    if (!prepared || req.aborted || res.destroyed || res.writableEnded) return;
    if (prepared.error) return sendDownloadJson(req, res, 409, prepared.error);
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": attachmentDisposition(prepared.fileName),
      "Cache-Control": "no-store"
    });
    if (req.method === "HEAD") return res.end();
    await streamStoredZip(res, prepared.files);
  }

  return {
    cacheById,
    cacheDirs,
    clearReaderLookupCaches() {
      chapterNavigationCache = null;
      manifestImageChapterCache = null;
      imageDimensionCache.clear();
    },
    startChapterReads,
    beginStopChapterReads,
    stopChapterReads,
    clearFinishedJobs,
    imageUrl,
    jobStatus,
    listJobs,
    listRevision,
    publicChapter,
    publicDetail,
    publicSummary,
    publicSummaries,
    purgeTrash,
    restoreTrashEntry,
    rootStatus,
    retryJob,
    storageStatus,
    startAdd,
    startUpdate,
    trashComic,
    serveChapterDownload,
    serveComicDownload,
    serveCover,
    serveImage,
    updateStatus,
    databaseStatus: database.status
  };
}
