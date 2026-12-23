import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToServer } from "node:timers/promises";
import { matchesIndexedVideo } from "../../../../platform/server/video-probe-service.js";
import { workCodeKey } from "../../../../../lib/code-parser.js";
import { hasLocalWorkMarkerPrefix } from "../../../../../lib/local-work-marker.js";
import { deriveWorkTraits } from "../../../../../lib/work-traits.js";
import { LTX_MAGNET_LINK, parseLtxEd2kLink } from "../../../../../public/modules/fanhao/ltx/catalog-validation.js";
import { intakeCode } from "../workflows/intake-catalog.js";
import { inside, PARTIAL, pathKey, VIDEO } from "../workflows/intake-files.js";
import { resolveLtxActorPersonIds, resolveLtxLibraryWorkIds } from "./ltx-library-links.js";
import { createClmLocalCache } from "./clm-local-cache.js";
import { ltxSyncError, importLtxSnapshot, mergeLtxNewItems, readCommittedLtxSyncReceipts } from "./ltx-snapshot-import.js";

const SIDECAR_SUFFIX = /\.(?:(zh(?:-(?:cn|tw|hans|hant))?|en|ja|und)\.)?(?:srt|ass|ssa|vtt)$/i;
const SKIP_DIRECTORY = /^(?:[.$]|CVTest$|Organized$|Recovery$|System Volume Information$)/i;
const HIDDEN_GENRES = new Set(["c7=28", "c7=348", "c7=83", "c7=390"]);
const LOCAL_STAT_BATCH_SIZE = 24;
const MIN_LTX_ADDED_AT = 1_000_000_000_000;

function catalogLink(value, type) {
  if (typeof value !== "string" || value.length > 1500) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return "";
    const hostname = url.hostname.replace(/^www\./, "");
    if (type === "subtitle") {
      const pathname = decodeURIComponent(url.pathname);
      if (hostname === "subtitlecat.com" && !url.search && !url.hash &&
        /^\/subs\/\d{1,8}\/[^/\\\x00-\x1f\x7f]+\.(?:srt|ass|ssa|vtt)$/i.test(pathname)) return url.href;
    } else if (/^javdb(?:\d+)?\.com$/.test(hostname) && /^\/v\/[a-z0-9]+\/?$/i.test(url.pathname) ||
      (type === "detail" && hostname === "javbus.com" && /^\/[a-z0-9]+(?:-[a-z0-9]+)+\/?$/i.test(url.pathname))) {
      url.search = "";
      url.hash = "";
      return url.href;
    }
  } catch { /* An optional upstream URL may be malformed. */ }
  return "";
}

function isSubtitledLtx(name) {
  const { ltx, subtitled } = deriveWorkTraits({ videos: [{ name }] }).flags;
  return ltx && subtitled;
}

function ed2kFilename(encoded) {
  try { return decodeURIComponent(encoded); }
  catch { return encoded; }
}

function projectItem(raw, genres, latestAddedAt = Date.now()) {
  if (typeof raw?.code !== "string" || !Array.isArray(raw.links)) return null;
  const code = raw.code.trim();
  if (!code) return null;
  const pendingLinks = new Set(Array.isArray(raw.pending_links) ? raw.pending_links : []);
  const magnetDetails = raw.magnetDetails instanceof Map ? raw.magnetDetails : null;
  const links = [];
  for (const url of new Set(raw.links)) {
    if (typeof url !== "string" || /[\r\n]/.test(url) || pendingLinks.has(url)) continue;
    const ed2k = parseLtxEd2kLink(url);
    if (ed2k) {
      const name = ed2kFilename(ed2k.encodedName);
      links.push({ type: "ed2k", url, size: ed2k.size, subtitledLtx: isSubtitledLtx(name) });
    }
    else if (LTX_MAGNET_LINK.test(url)) links.push({ ...magnetDetails?.get(url), type: "magnet", url });
  }
  const genreNames = [];
  for (const id of Array.isArray(raw.genres) ? raw.genres : []) {
    if (typeof id !== "string" || HIDDEN_GENRES.has(id)) continue;
    const translations = genres?.[id];
    if (Array.isArray(translations) && typeof translations[0] === "string" && translations[0]) {
      genreNames.push(translations[0]);
    }
  }
  const addedAt = typeof raw.added_at === "number" || typeof raw.added_at === "string" ? Number(raw.added_at) : NaN;
  return {
    code,
    key: raw.unresolved ? "" : workCodeKey(code) || code.replace(/[^a-z0-9]/gi, "").toLowerCase(),
    ...(raw.unresolved ? { unresolved: true } : {}),
    title: raw.title_zh || raw.title || "",
    originalTitle: raw.title || "",
    actors: Array.isArray(raw.actors) ? raw.actors.filter((actor) => typeof actor === "string" && actor.trim()) : [],
    maker: raw.maker || "",
    cover: raw.cover || "",
    detailUrl: catalogLink(raw.url, "detail"),
    subtitleUrl: catalogLink(raw.subtitle, "subtitle"),
    addedAt: Number.isSafeInteger(addedAt) && addedAt >= MIN_LTX_ADDED_AT && addedAt <= latestAddedAt ? addedAt : 0,
    date: typeof raw.date === "string" ? raw.date : "",
    rawScore: Number.isFinite(raw.score) ? raw.score : null,
    votes: ratingVotes(raw.votes),
    genres: [...new Set(genreNames)],
    pending: raw.pending === true,
    waiting: raw.waiting === true,
    missing: raw.missing === true,
    links
  };
}

function catalogDetails(db, keys) {
  const details = new Map();
  if (!db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='work_external_refs'").get()) return details;
  // Start with the snapshot keys so SQLite only walks json_each once.
  const rows = db.prepare(`
    SELECT wanted.value AS key, r.url
    FROM json_each(?) wanted
    CROSS JOIN works w ON w.code_search = wanted.value
    CROSS JOIN work_external_refs r ON r.work_id = w.id AND r.provider = 'javdb-video'
  `).all(JSON.stringify([...keys]));
  for (const { key, url } of rows) {
    const detail = catalogLink(url, "detail");
    if (!detail) continue;
    details.set(key, details.has(key) && details.get(key) !== detail ? "" : detail);
  }
  return details;
}

function catalogActors(db, keys) {
  const actors = new Map();
  if (!db || !keys.size || db.prepare(`SELECT count(*) AS count FROM sqlite_schema
    WHERE type = 'table' AND name IN ('work_people', 'people')`).get()?.count !== 2) return actors;
  const rows = db.prepare(`
    WITH matched_works AS (
      SELECT wanted.value AS key, MIN(w.id) AS id
      FROM json_each(?) wanted
      CROSS JOIN works w ON w.code_search = wanted.value
      GROUP BY wanted.value
      HAVING COUNT(*) = 1
    )
    SELECT w.key, p.display_name AS displayName, p.name
    FROM matched_works w
    JOIN work_people wp ON wp.work_id = w.id AND wp.role = 'actor'
    JOIN people p ON p.id = wp.person_id
    ORDER BY w.key, wp.sort_order, p.id
  `).all(JSON.stringify([...keys]));
  for (const { key, displayName, name } of rows) {
    const label = displayName?.trim() || name?.trim();
    if (!label) continue;
    if (!actors.has(key)) actors.set(key, new Set());
    actors.get(key).add(label);
  }
  return actors;
}

async function catalogCovers(db, keys, resolveCovers, indexOnly) {
  if (!db || !resolveCovers || !keys.size) return new Map();
  const rows = db.prepare(`
    SELECT wanted.value AS key, w.id
    FROM json_each(?) wanted
    CROSS JOIN works w ON w.code_search = wanted.value
    ORDER BY w.id
  `).all(JSON.stringify([...keys]));
  const byCode = new Map();
  if (indexOnly) {
    // The image worker can look up one visible work on demand. No image-store
    // query is needed here, and no off-screen images are requested by the grid.
    for (const { key, id } of rows) {
      if (!byCode.has(key)) byCode.set(key, []);
      byCode.get(key).push(`/media/work/${id}/cover`);
    }
    return byCode;
  }
  // Cover metadata lives in a separate, large SQLite store. Leave room for
  // other requests and the asynchronous file checks between synchronous reads.
  const batchSize = 100;
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    if (offset) await yieldToServer();
    const batch = rows.slice(offset, offset + batchSize);
    const covers = resolveCovers(batch.map(({ id }) => id));
    for (const { key, id } of batch) {
      if (!byCode.has(key)) byCode.set(key, []);
      byCode.get(key).push(...(covers.get(String(id)) || []));
    }
  }
  return byCode;
}

function catalogWorkMetadata(db, keys) {
  if (!db || !keys.size) return new Map();
  const rows = db.prepare(`
    SELECT wanted.value AS key, MIN(w.title) AS title, MIN(w.release_date) AS date,
      MIN(w.rating) AS rawScore, MIN(w.rating_count) AS votes
    FROM json_each(?) wanted CROSS JOIN works w ON w.code_search = wanted.value
    GROUP BY wanted.value HAVING COUNT(*) = 1
  `).all(JSON.stringify([...keys]));
  return new Map(rows.map(({ key, ...metadata }) => [key, metadata]));
}

function hasClmRating(value) {
  return Number.isFinite(value) && value > 0 && value <= 5;
}

function ratingVotes(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function ratingPrior(items) {
  const rated = items.filter((item) => item.rawScore !== null);
  const voteCounts = rated.map((item) => item.votes).sort((a, b) => a - b);
  return {
    score: rated.length ? rated.reduce((sum, item) => sum + item.rawScore, 0) / rated.length : 0,
    votes: Math.max(1, voteCounts[Math.floor(voteCounts.length / 4)] ?? 0)
  };
}

async function getLocalFile(file) {
  try {
    const stat = await fs.lstat(file);
    return stat.isFile() && stat.size > 0 ? stat : null;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
    throw error;
  }
}

function addLocal(files, { key, file, stat, source, workPath, indexedFile, indexedSidecars, subtitleFlags }) {
  if (!files.has(key)) files.set(key, new Map());
  const group = files.get(key);
  const id = pathKey(file);
  if (group.has(id)) return;
  const name = path.basename(file);
  const folder = path.dirname(file);
  const { ltx: marked, ltxLocal } = deriveWorkTraits({ videos: [{ name }] }).flags;
  const folderMarked = !marked && deriveWorkTraits({ directoryName: path.basename(folder) }).flags.ltx;
  const markedA = hasLocalWorkMarkerPrefix(path.basename(workPath || folder));
  group.set(id, { file, indexedFile, stat, size: stat.size, source, marked, ltxLocal, markedA, folderMarked, indexedSidecars, ...subtitleFlags });
}

function videoProbeFile({ indexedFile, file }, persistDownloads) {
  return indexedFile ?? { path: file, ...(persistDownloads ? { id: "clm-download" } : {}) };
}

function localStemKey(row, suffix) {
  if (row.localWorkId == null || !suffix) return null;
  const stem = path.resolve(row.file.slice(0, -suffix.length));
  return JSON.stringify([row.workId, row.localWorkId, process.platform === "win32" ? stem.toLowerCase() : stem]);
}

function readIndexedFile(row, scan) {
  if (!scan) return getLocalFile(row.file);
  const identity = JSON.stringify([row.workId, row.localWorkId, row.id, row.size, row.modifiedAt]);
  return scan.file(row.file, identity, getLocalFile);
}

async function availableSidecars(sidecars = [], scan) {
  let hasSidecar = false;
  for (const row of sidecars) {
    if (!await readIndexedFile(row, scan).catch(() => null)) continue;
    if (row.chinese) return { hasSidecar: true, hasChineseSidecar: true };
    hasSidecar = true;
  }
  return { hasSidecar, hasChineseSidecar: false };
}

async function readLibraryRootAvailability(roots) {
  return new Map(await Promise.all([...roots].map(async (root) => [
    root, await fs.stat(root).then((stat) => stat.isDirectory(), () => false)
  ])));
}

function sameLibraryRootAvailability(before, after) {
  return [...before].every(([root, available]) => after.get(root) === available);
}

async function readLibraryIndex(keys, db, libraryRoots) {
  if (!db) return null;
  const filesForKeys = db.prepare(`
    SELECT wanted.value AS key, f.file_path AS file, f.file_id AS id, f.size, f.modified_at AS modifiedAt,
      f.work_id AS workId, f.local_work_id AS localWorkId, f.file_type AS fileType, lw.local_path AS workPath
    FROM json_each(?) wanted
    JOIN works w ON w.code_search = wanted.value
    JOIN local_files f ON f.work_id = w.id
    LEFT JOIN local_works lw ON lw.id = f.local_work_id
    WHERE f.file_type = 'video' OR (f.file_type = 'info' AND lower(f.ext) IN ('.srt','.ass','.ssa','.vtt'))
  `);
  const videos = [];
  const videoStems = new Map();
  const sidecars = new Map();
  const indexedRoots = new Set();
  // Each batch uses the code and work indexes. Finish its SQLite statement
  // before yielding so a large catalog never holds a cursor across requests.
  const codes = [...keys];
  const batchSize = 1000;
  for (let offset = 0; offset < codes.length; offset += batchSize) {
    if (offset) await yieldToServer();
    const rows = filesForKeys.all(JSON.stringify(codes.slice(offset, offset + batchSize)));
    for (const row of rows) {
      if (typeof row.file !== "string" || !path.isAbsolute(row.file)) continue;
      indexRow(row);
    }
  }
  function indexRow(row) {
    if (row.fileType === "video") {
      const stem = localStemKey(row, path.extname(row.file));
      const root = libraryRoots.find((root) => inside(row.file, root));
      videos.push({ ...row, stem, root });
      if (stem) videoStems.set(stem, (videoStems.get(stem) || 0) + 1);
      if (root) indexedRoots.add(root);
    } else {
      const suffix = SIDECAR_SUFFIX.exec(row.file);
      const stem = localStemKey(row, suffix?.[0]);
      if (!stem) return;
      if (!sidecars.has(stem)) sidecars.set(stem, []);
      sidecars.get(stem).push({ ...row, chinese: /^zh(?:-|$)/i.test(suffix[1] || "") });
    }
  }
  for (const row of videos) {
    if (videoStems.get(row.stem) === 1) row.indexedSidecars = sidecars.get(row.stem);
  }
  return { videos, indexedRoots };
}

function addLibraryVideo(files, row, stat, getLibraryWork, subtitleFlags) {
  const video = getLibraryWork?.(row.workId)?.videos?.find((file) => file.path === row.file && matchesIndexedVideo(file, stat));
  addLocal(files, {
    ...row, stat, source: "library", subtitleFlags,
    indexedFile: video ?? { id: row.id, path: row.file, size: row.size, modifiedAt: row.modifiedAt }
  });
}

async function collectLibrary(files, index, getLibraryWork, indexOnly, scan, online) {
  if (!index) return false;
  const { videos } = index;
  if (indexOnly) {
    for (const [i, row] of videos.entries()) {
      if (i && i % 500 === 0) await yieldToServer();
      if (!(row.size > 0)) continue;
      const { indexedSidecars = [] } = row;
      addLibraryVideo(files, row, { size: row.size, mtimeMs: Date.parse(row.modifiedAt) }, getLibraryWork, {
        hasSidecar: indexedSidecars.length > 0, hasChineseSidecar: indexedSidecars.some(({ chinese }) => chinese)
      });
    }
    return false;
  }
  let complete = true;
  for (let offset = 0; offset < videos.length; offset += LOCAL_STAT_BATCH_SIZE) {
    const batch = videos.slice(offset, offset + LOCAL_STAT_BATCH_SIZE);
    const checked = await Promise.all(batch.map(async (row) => {
      if (scan && online.get(row.root) === false) return;
      try {
        const stat = await readIndexedFile(row, scan);
        if (!stat) return;
        return { row, stat, flags: await availableSidecars(row.indexedSidecars, scan) };
      } catch { complete = false; }
      finally { if (row.indexedSidecars) scan?.retainSidecars(row.indexedSidecars); }
    }));
    // Cached siblings finish before freshly inspected copies. Preserve the
    // index order regardless of disk latency or which copy changed.
    for (const copy of checked) {
      if (!copy) continue;
      try { addLibraryVideo(files, copy.row, copy.stat, getLibraryWork, copy.flags); }
      catch { complete = false; }
    }
  }
  return complete;
}

function downloadMarkerOwners(names) {
  const owners = new Set();
  for (const entry of names) {
    const name = entry.toLowerCase();
    if (!PARTIAL.test(name)) continue;
    for (let end = name.lastIndexOf("."); end > 0; end = name.lastIndexOf(".", end - 1)) {
      const prefix = name.slice(0, end);
      if (VIDEO.test(prefix)) owners.add(prefix);
    }
  }
  return owners;
}

const readEntries = directory => fs.readdir(directory, { withFileTypes: true });
const readMarkers = async directory => downloadMarkerOwners(await fs.readdir(directory));

async function collectDownloads(files, keys, incomingRoots, libraryRoots, scan) {
  if (!incomingRoots.length) return false;
  let complete = true;
  const checkedFiles = [];
  async function collect(directory, visitChildren) {
    let entries;
    try {
      entries = await (scan ? scan.entries(directory, readEntries) : readEntries(directory));
    } catch {
      complete = false;
      return;
    }
    const directoryCheck = { markerOwners: null };
    const candidates = [];
    let hasCheckedFiles = false;
    async function flush() {
      const checked = await Promise.all(candidates.map(async ({ key, file, name }) => {
        try {
          const stat = await (scan ? scan.file(file, "download", getLocalFile) : getLocalFile(file));
          if (stat && !PARTIAL.test(name)) return { key, file, name, stat, directoryCheck };
        } catch { complete = false; }
        return null;
      }));
      for (const copy of checked) {
        if (!copy) continue;
        checkedFiles.push(copy);
        hasCheckedFiles = true;
      }
      candidates.length = 0;
    }
    for (const entry of entries) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory() && visitChildren && !SKIP_DIRECTORY.test(entry.name)
        && !libraryRoots.some((root) => inside(file, root))) {
        if (candidates.length) await flush();
        await collect(file, false);
      } else if (entry.isFile() && VIDEO.test(entry.name)) {
        const key = workCodeKey(intakeCode(file));
        if (!keys.has(key)) continue;
        candidates.push({ key, file, name: entry.name.toLowerCase() });
        if (candidates.length === LOCAL_STAT_BATCH_SIZE) await flush();
      }
    }
    if (candidates.length) await flush();
    // A download can start while the file stats are being read. Recheck all markers together.
    if (hasCheckedFiles) {
      try { directoryCheck.markerOwners = await (scan ? scan.markers(directory, readMarkers) : readMarkers(directory)); }
      catch { complete = false; }
    }
  }
  for (const root of incomingRoots) {
    if (!libraryRoots.some((libraryRoot) => inside(root, libraryRoot))) await collect(root, true);
  }
  for (const { key, file, name, stat, directoryCheck } of checkedFiles) {
    if (directoryCheck.markerOwners && !directoryCheck.markerOwners.has(name)) {
      addLocal(files, { key, file, stat, source: "download" });
    }
  }
  return complete;
}

async function projectInBatches(items, project) {
  const projected = [];
  for (let i = 0; i < items.length; i++) {
    if (i && i % 500 === 0) await yieldToServer();
    projected.push(project(items[i]));
  }
  return projected;
}

export function createLtxCatalogService({ snapshotPath, getDb, getLibraryStamp, getLibraryWork, incomingRoots = [], libraryRoots = [], watchRoot, coverUrl, resolveCovers,
  videoProbeService, loadCatalogSnapshot, readSourceRevision, remoteMetadata, hasLibraryWork, normalizePersonName, createPersonLinkCheck, readStoredActors }) {
  const libraryRootsBySpecificity = libraryRoots.map((root) => path.resolve(root)).sort((a, b) => b.length - a.length);
  const downloadRoots = incomingRoots.filter(root => !libraryRoots.some(library => inside(root, library)));
  const localCache = loadCatalogSnapshot ? createClmLocalCache({ libraryRoots, incomingRoots: downloadRoots, watchRoot }) : null;
  let cached;
  let loading;
  let staged;
  let syncing;
  let intakeSnapshotIndex;
  let syncReceiptCache;
  const activeDownloadMarkerReads = new Map();
  const shutdown = new AbortController();

  async function syncSnapshot(response, recent, baseVersion, operationId) {
    const baseChanged = () => Object.assign(ltxSyncError(recent
      ? "本地目录已变化，请刷新页面后重新拉取新增。" : "本地目录已变化，请重新进行完整同步。", 409),
    { publicCode: "ltx-snapshot-changed" });
    let added;
    if (recent) {
      const version = await currentSnapshotVersion();
      if (baseVersion !== undefined && snapshotToken(version) !== baseVersion) throw baseChanged();
      const snapshot = await loadSnapshotVersion(version);
      if (!snapshot || !Number.isFinite(Date.parse(snapshot.fetched_at)) || response?.baseFetchedAt !== snapshot.fetched_at) throw baseChanged();
      async function validateBase() {
        if ((await currentSnapshotVersion().catch(() => null)) !== version) throw baseChanged();
      }
      added = await mergeLtxNewItems(snapshotPath, snapshot, response.catalog, { signal: shutdown.signal, validateBase, operationId });
      if (added === 0) {
        await validateBase();
        return { ok: true, added };
      }
    } else {
      const expectedVersion = baseVersion ?? await readSnapshotToken();
      const validateBase = async () => {
        if ((await readSnapshotToken()) !== expectedVersion) throw baseChanged();
      };
      if (baseVersion !== undefined) await validateBase();
      const receipts = await readCommittedSyncReceipts({ preserveHistory: true });
      await importLtxSnapshot(snapshotPath, response, { signal: shutdown.signal, validateBase, operationId, receipts });
    }
    // An earlier read may still be scanning local files against the old snapshot.
    cached = null;
    loading = null;
    staged = null;
    intakeSnapshotIndex = null;
    return recent ? { ok: true, added } : { ok: true };
  }

  function snapshotReadError(error) {
    const message = error?.code === "ENOENT" ? "尚无 LTX 本地快照，请点击「更新目录」。" : "无法读取 LTX 本地快照，请检查文件或重新同步。";
    return Object.assign(new Error(message, { cause: error }), { publicMessage: message });
  }

  async function loadSnapshot(readContents) {
    let snapshot;
    try {
      const contents = await readContents();
      if (contents === null) return null;
      snapshot = typeof contents === "string" ? JSON.parse(contents) : contents;
    } catch (error) { throw snapshotReadError(error); }
    if (snapshot?.schema_version !== 1 || !Array.isArray(snapshot.items)) {
      const message = "LTX 本地快照的格式不受支持，请重新同步。";
      throw Object.assign(new Error(message), { publicMessage: message });
    }
    return snapshot;
  }

  function snapshotVersion(stat) {
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  }

  function snapshotToken(version) {
    return createHash("sha256").update(version).digest("hex");
  }

  async function currentSnapshotVersion() {
    try {
      const version = snapshotVersion(await fs.stat(snapshotPath, { bigint: true }));
      return readSourceRevision ? JSON.stringify([version, await readSourceRevision()]) : version;
    }
    catch (error) { throw snapshotReadError(error); }
  }

  async function readSnapshotToken() {
    try { return snapshotToken(await currentSnapshotVersion()); }
    catch (error) {
      if (error.cause?.code === "ENOENT") return "missing";
      throw error;
    }
  }

  async function loadSnapshotVersion(version) {
    const snapshot = await loadSnapshot(async () => {
      if (loadCatalogSnapshot) {
        if (await currentSnapshotVersion() !== version) return null;
        const loaded = await loadCatalogSnapshot();
        return await currentSnapshotVersion() === version ? loaded : null;
      }
      // Bind the JSON to the file we opened, even if another process replaces the path.
      const handle = await fs.open(snapshotPath, "r");
      try {
        if (snapshotVersion(await handle.stat({ bigint: true })) !== version) return null;
        const contents = await handle.readFile("utf8");
        return snapshotVersion(await handle.stat({ bigint: true })) === version ? contents : null;
      } finally { await handle.close(); }
    });
    if (snapshot) syncReceiptCache = { version, receipts: readCommittedLtxSyncReceipts(snapshot) };
    return snapshot;
  }

  async function readCommittedSyncReceipts({ preserveHistory = false } = {}) {
    const readFailed = () => ltxSyncError("暂时无法读取原目录的同步回执，请稍后重试。");
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const version = await currentSnapshotVersion();
        if (syncReceiptCache?.version === version) return syncReceiptCache.receipts;
        const snapshot = await loadSnapshotVersion(version);
        if (snapshot) return syncReceiptCache?.version === version ? syncReceiptCache.receipts : readCommittedLtxSyncReceipts(snapshot);
      }
    } catch (error) {
      // Missing and malformed snapshots can still be replaced. An I/O failure may hide valid receipts.
      if (!preserveHistory || !error.cause?.code || error.cause.code === "ENOENT") return [];
      throw readFailed();
    }
    if (preserveHistory) throw readFailed();
    return [];
  }

  async function buildIntakeIndex(version) {
    const snapshot = await loadSnapshotVersion(version);
    if (!snapshot) return null;
    const byCode = new Map();
    for (const item of snapshot.items) {
      const key = workCodeKey(item?.code);
      if (key) byCode.set(key, byCode.has(key) ? null : item);
    }
    return { byCode, genres: snapshot.genres };
  }

  async function readIntakeIndex() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const version = await currentSnapshotVersion();
      if (intakeSnapshotIndex?.version !== version) {
        intakeSnapshotIndex = { version, request: buildIntakeIndex(version) };
      }
      const reading = intakeSnapshotIndex;
      try {
        const index = await reading.request;
        if (index) return index;
      } catch (error) {
        if (intakeSnapshotIndex === reading) intakeSnapshotIndex = null;
        throw error;
      }
      if (intakeSnapshotIndex === reading) intakeSnapshotIndex = null;
    }
    throw snapshotReadError();
  }

  async function readSnapshot(version) {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0 || version == null) version = await currentSnapshotVersion();
        const snapshot = await loadSnapshotVersion(version);
        if (snapshot) return await prepareSnapshotCatalog(snapshot, version);
      }
      throw snapshotReadError();
    } catch (error) {
      if (version) error.snapshotVersion = snapshotToken(version);
      throw error;
    }
  }

  async function prepareSnapshotCatalog(snapshot, version) {
    const snapshotTime = typeof snapshot.fetched_at === "string" ? Date.parse(snapshot.fetched_at) : NaN;
    const now = Date.now();
    const latestAddedAt = snapshotTime >= MIN_LTX_ADDED_AT ? Math.min(snapshotTime, now) : now;
    const items = (await projectInBatches(snapshot.items, (item) => projectItem(item, snapshot.genres, latestAddedAt))).filter(Boolean);
    const db = getDb();
    const keys = new Set(items.map((item) => item.key).filter(Boolean));
    const workMetadata = snapshot.clm ? catalogWorkMetadata(db, keys) : null;
    const prior = snapshot.clm ? null : ratingPrior(items);
    const remote = remoteMetadata?.read(keys);
    await yieldToServer();
    const missingActorKeys = new Set(items.filter(({ key, actors }) => key && !actors.length).map(({ key }) => key));
    const localActors = catalogActors(db, missingActorKeys);
    const unresolvedActorKeys = new Set([...missingActorKeys].filter((key) => !localActors.get(key)?.size && !remote?.get(key)?.actors?.length));
    const storedActors = unresolvedActorKeys.size ? await readStoredActors?.(unresolvedActorKeys) : null;
    const actors = new Set();
    for (const item of items) {
      const remoteActors = remote?.get(item.key)?.actors;
      const fallback = localActors.get(item.key) || (remoteActors?.length ? remoteActors : storedActors?.get(item.key));
      if (!item.actors.length && fallback) item.actors = [...fallback];
      for (const actor of item.actors) actors.add(actor);
    }
    const actorPersonIds = resolveLtxActorPersonIds(db, actors, normalizePersonName, createPersonLinkCheck);
    const libraryWorkIds = resolveLtxLibraryWorkIds(db, keys, hasLibraryWork);
    const avatars = Object.fromEntries([...actors].flatMap((actor) => {
      const value = snapshot.avatars?.[actor];
      const url = typeof value === "string" ? coverUrl(value) : "";
      return url ? [[actor, url]] : [];
    }));
    const details = catalogDetails(db, keys);
    await yieldToServer();
    const index = await readLibraryIndex(keys, db, libraryRootsBySpecificity);
    await yieldToServer();
    return { keys, index, items, workMetadata, prior, remote, libraryWorkIds, avatars, actorPersonIds, details,
      fetchedAt: snapshot.fetched_at, clm: snapshot.clm, snapshotVersion: snapshotToken(version) };
  }

  async function projectCatalog(prepared, indexOnly, scan, cachedCovers) {
    const { keys, index, items, workMetadata, prior, remote, libraryWorkIds, avatars, actorPersonIds, details,
      fetchedAt, clm, snapshotVersion } = prepared;
    const files = new Map();
    const indexed = [...(index?.indexedRoots ?? [])];
    const roots = scan ? [...indexed, ...downloadRoots] : indexed;
    const before = indexOnly ? null : await readLibraryRootAvailability(roots);
    const [covers, libraryComplete] = await Promise.all([
      cachedCovers ?? catalogCovers(getDb(), keys, resolveCovers, indexOnly),
      collectLibrary(files, index, getLibraryWork, indexOnly, scan, before)
    ]);
    const incoming = scan ? downloadRoots.filter(root => before.get(root)) : incomingRoots;
    const downloadsComplete = !indexOnly && await collectDownloads(files, keys, incoming, libraryRoots, scan);
    const after = indexOnly ? null : await readLibraryRootAvailability(roots);
    const libraryChecked = libraryComplete && indexed.every(root => before.get(root) && after.get(root));
    const downloadsChecked = downloadsComplete && (!scan || downloadRoots.every(root => before.get(root) && after.get(root)));
    // Do not publish a mixture of two mount states. Only affected roots need
    // a new pass, even when the SQLite version changed at the same time.
    const rootAvailability = after && sameLibraryRootAvailability(before, after) ? after : null;
    if (scan && !rootAvailability) {
      for (const root of roots) if (before.get(root) !== after.get(root)) localCache.invalidate(root);
    }
    const payload = {
      fetchedAt,
      ...(clm ? { clm } : {}),
      snapshotVersion,
      ...(indexOnly ? { localPending: true } : {}),
      ...(scan ? { availability: scan.availability } : {}),
      libraryChecked,
      downloadsChecked,
      avatars,
      actorPersonIds,
      items: await projectInBatches(items, ({ key, links, cover, ...item }) => {
        const copies = [...(files.get(key)?.values() || [])];
        const sizes = new Set(copies.map((file) => file.size));
        const metadata = workMetadata?.get(key);
        const rawScore = clm ? (hasClmRating(metadata?.rawScore) ? metadata.rawScore : null) : item.rawScore;
        const votes = clm ? (rawScore !== null ? ratingVotes(metadata.votes) : 0) : item.votes;
        const remoteWork = remote?.get(key);
        const coreDetail = details.get(key);
        const detailUrl = item.detailUrl || coreDetail || remoteWork?.detailUrl || "";
        const javdbDetailUrl = catalogLink(detailUrl, "javdb") ? "" :
          (catalogLink(coreDetail, "javdb") || catalogLink(remoteWork?.detailUrl, "javdb"));
        const libraryCovers = covers.get(key) || [];
        const embedded = libraryCovers.filter((url) => !url.startsWith("/media/remote-image?"));
        const originals = libraryCovers.filter((url) => url.startsWith("/media/remote-image?"));
        const remoteCover = remoteWork?.coverUrl ? coverUrl(remoteWork.coverUrl) : "";
        const [primaryCover = "", ...coverFallbacks] = [...new Set([...embedded, cover && coverUrl(cover), ...originals, remoteCover].filter(Boolean))];
        const libraryWorkId = libraryWorkIds.get(key);
        return {
          ...item,
          key,
          ...(libraryWorkId ? { libraryWorkId } : {}),
          title: metadata?.title || (clm ? remoteWork?.title : item.title) || item.title || remoteWork?.title || "",
          date: metadata?.date || item.date || remoteWork?.date || "",
          detailUrl,
          ...(javdbDetailUrl ? { javdbDetailUrl } : {}),
          rawScore,
          votes,
          score: !prior || rawScore === null ? rawScore :
            (votes * rawScore + prior.votes * prior.score) / (votes + prior.votes),
          coverUrl: primaryCover,
          ...(coverFallbacks.length ? { coverFallbacks } : {}),
          local: {
            library: copies.filter((file) => file.source === "library").length,
            downloads: copies.filter((file) => file.source === "download").length,
            marked: copies.filter((file) => file.marked).length,
            ltxLocal: copies.filter((file) => file.ltxLocal).length,
            markedA: copies.filter((file) => file.markedA).length,
            folderMarked: copies.filter((file) => file.folderMarked).length,
            copies: copies.map((copy) => {
              const { source, size, marked, ltxLocal, markedA, hasSidecar = false, hasChineseSidecar = false } = copy;
              const indexed = copy.indexedFile;
              const probe = indexOnly && indexed?.width > 0 && indexed.height > 0 ? indexed
                : clm && videoProbeService?.peekCached?.(videoProbeFile(copy, true), indexOnly ? {} : { verifiedStat: copy.stat });
              return { source, size, marked, ltxLocal, markedA, hasSidecar, hasChineseSidecar,
                ...(copy.indexedFile?.jasna ? { jasna: copy.indexedFile.jasna } : {}),
                ...(probe?.width > 0 && probe?.height > 0 ? { width: probe.width, height: probe.height } : {}) };
            })
          },
          links: links.map((link) => ({ ...link, sizeMatch: sizes.has(link.size) }))
        };
      })
    };
    return { payload, files, rootAvailability, covers };
  }

  function reuseVerified(previous) {
    const { catalog } = previous;
    if (!localCache) return catalog;
    // Preserve payload identity so the HTTP sender can reuse its encoded body.
    const { checkedFiles, reusedFiles, checkedDirectories, reusedDirectories } = catalog.payload.availability;
    return previous.reused ??= { ...catalog, payload: { ...catalog.payload, availability: {
      checkedFiles: 0, reusedFiles: checkedFiles + reusedFiles,
      checkedDirectories: 0, reusedDirectories: checkedDirectories + reusedDirectories
    } } };
  }

  async function readCatalog({ refresh = false, checkLibraryAvailability = false, view } = {}) {
    // The on-disk snapshot can also be replaced by the sync script.
    const fileVersion = await currentSnapshotVersion().catch(() => null);
    const libraryStamp = fileVersion && getLibraryStamp?.();
    const remoteRevision = remoteMetadata?.revision();
    const version = fileVersion && JSON.stringify([fileVersion, libraryStamp, remoteRevision]);
    const indexOnly = view === "index";
    if (localCache) shutdown.signal.throwIfAborted();
    if (refresh && !indexOnly && view !== "details") staged = null;
    if (!indexOnly && loading?.version === version) {
      if (!localCache || !refresh || loading.refresh) return loading.request;
      // The explicit reload must not silently join an incremental scan.
      await loading.request.catch(() => {});
      return readCatalog({ refresh, checkLibraryAvailability, view });
    }
    if (!refresh && version && cached?.version === version && !loading) {
      const previous = cached;
      const { catalog } = previous;
      let rootsChanged = false;
      if (checkLibraryAvailability) localCache?.listen();
      if (checkLibraryAvailability && catalog.rootAvailability.size) {
        const current = await readLibraryRootAvailability(catalog.rootAvailability.keys());
        const currentFileVersion = await currentSnapshotVersion().catch(() => null);
        if (currentFileVersion !== fileVersion || cached !== previous || loading || getLibraryStamp?.() !== libraryStamp
          || remoteMetadata?.revision() !== remoteRevision) {
          return readCatalog({ checkLibraryAvailability, view });
        }
        if (!sameLibraryRootAvailability(catalog.rootAvailability, current)) {
          if (!localCache) return readCatalog({ refresh: true, view });
          rootsChanged = true;
          for (const [root, online] of current) {
            if (catalog.rootAvailability.get(root) !== online) localCache.invalidate(root);
          }
        }
      }
      if (!rootsChanged && !localCache?.pending) return reuseVerified(previous);
      if (indexOnly) return { payload: { ...catalog.payload, availability: undefined, localPending: true } };
    }

    // Share the database reads across the two page requests. An index preview
    // must never serve local-media, batch actions or explicit full refreshes.
    if (indexOnly && version && staged?.version === version) return staged.request;
    const draft = (view === "details" || (localCache && !refresh)) && version && staged?.version === version ? staged : null;
    const previous = localCache && !refresh && !indexOnly && version && cached?.version === version ? cached : null;
    const prepared = draft?.prepared ?? previous?.prepared ?? readSnapshot(fileVersion);
    const scan = !indexOnly && localCache ? localCache.begin(refresh) : null;
    const projection = prepared.then(async (data) => {
      try { return await projectCatalog(data, indexOnly, scan, previous?.catalog.covers); }
      catch (error) { error.snapshotVersion = data.snapshotVersion; throw error; }
    });
    if (indexOnly) {
      const request = projection.catch((error) => {
        if (staged?.request === request) staged = null;
        throw error;
      });
      staged = { version, prepared, request };
      return request;
    }
    let publish = false;
    const request = projection.then((catalog) => {
      if (loading?.request === request && !shutdown.signal.aborted) {
        publish = Boolean(catalog.rootAvailability);
        cached = publish ? { version, catalog, prepared: localCache ? prepared : null } : null;
      }
      return catalog;
    }).finally(() => {
      scan?.finish(publish);
      if (loading?.request === request) loading = null;
      if (staged?.version === version && (!localCache || publish)) staged = null;
    });
    loading = { version, request, refresh };
    return request;
  }

  function readActiveDownloadMarkers(directory) {
    let request = activeDownloadMarkerReads.get(directory);
    if (!request) {
      request = fs.readdir(directory).then(downloadMarkerOwners).finally(() => activeDownloadMarkerReads.delete(directory));
      activeDownloadMarkerReads.set(directory, request);
    }
    return request;
  }

  async function readLocalMedia(code, { allowPartial = false } = {}) {
    const key = workCodeKey(code);
    if (!key) return { copies: [] };
    const catalog = await readCatalog();
    const copies = [];
    for (const copy of catalog.files.get(key)?.values() ?? []) {
      const { file, source, marked, ltxLocal, markedA, indexedSidecars } = copy;
      let stat;
      try {
        stat = await getLocalFile(file);
        if (!stat) continue;
        if (source === "download") {
          const name = path.basename(file).toLowerCase();
          if (PARTIAL.test(name) || (await readActiveDownloadMarkers(path.dirname(file))).has(name)) continue;
        }
      } catch {
        continue;
      }
      let probe, probeBusy = false;
      try {
        probe = await videoProbeService.probeCachedAsync(videoProbeFile(copy, Boolean(catalog.payload.clm)), {
          verifiedStat: stat, background: true
        });
      } catch (error) {
        if (!allowPartial || error.code !== "PROBE_BUSY") throw error;
        probeBusy = true;
      }
      const jasna = !probe && copy.indexedFile?.jasna && matchesIndexedVideo(copy.indexedFile, stat)
        ? copy.indexedFile.jasna : probe?.jasna;
      copies.push({ source, size: stat.size, marked, ltxLocal, markedA, width: probe?.width ?? null, height: probe?.height ?? null,
        ...(jasna ? { jasna } : {}),
        ...(probeBusy ? { probeBusy: true } : {}),
        ...await availableSidecars(indexedSidecars) });
    }
    return { copies };
  }

  return {
    readSnapshotToken,
    async readStoredActors(keys) {
      const matches = new Map();
      if (!keys.size) return matches;
      let index;
      try { index = await readIntakeIndex(); }
      catch { return matches; }
      for (const key of keys) {
        const actors = index.byCode.get(key)?.actors;
        if (!Array.isArray(actors)) continue;
        const names = [...new Set(actors.filter((name) => typeof name === "string").map((name) => name.trim()).filter(Boolean))];
        if (names.length) matches.set(key, names);
      }
      return matches;
    },
    async findIntakeMetadata(code, localFile) {
      const key = workCodeKey(code);
      if (!key) return null;
      const { byCode, genres } = await readIntakeIndex();
      const item = projectItem(byCode.get(key), genres);
      if (!item) return null;
      const matchesFile = localFile ? item.links.some((link) => {
        if (link.type !== "ed2k" || link.size !== localFile.size) return false;
        const { encodedName } = parseLtxEd2kLink(link.url);
        return ed2kFilename(encodedName).toLowerCase() === localFile.name.toLowerCase();
      }) : false;
      return { code: item.code, title: item.originalTitle || item.title, actors: item.actors, date: item.date,
        maker: item.maker, rating: item.rawScore, imageUrl: item.cover, subtitleUrl: item.subtitleUrl, matchesFile };
    },
    async findCommittedSyncReceipt(id) {
      const receipt = (await readCommittedSyncReceipts()).find((entry) => entry.id === id);
      return receipt ? { state: "succeeded", added: receipt.added } : null;
    },
    sync(catalog, { recent = false, baseVersion, operationId } = {}) {
      shutdown.signal.throwIfAborted();
      if (loadCatalogSnapshot) throw ltxSyncError("此资源来源使用自己的抓取入口。", 405);
      if (syncing) throw ltxSyncError("正在导入另一份目录，请稍后重试。", 409);
      syncing = syncSnapshot(catalog, recent, baseVersion, operationId).finally(() => { syncing = null; });
      return syncing;
    },
    beginStop() { shutdown.abort(ltxSyncError("FanHao 正在停止，目录同步已取消。")); localCache?.close(); },
    async stop() { localCache?.close(); await syncing?.catch(() => {}); },
    readLocalMedia,
    async read(options) {
      const { payload } = await readCatalog({ ...options, checkLibraryAvailability: true });
      if (options?.view !== "details") return payload;
      const { snapshotVersion, libraryChecked, downloadsChecked, items } = payload;
      return { snapshotVersion, libraryChecked, downloadsChecked, ...(payload.availability ? { availability: payload.availability } : {}),
        details: items.map(({ code, coverUrl, coverFallbacks, local }) => ({
          code, coverUrl, coverFallbacks, local: local.copies.length ? local : null
        })) };
    }
  };
}
