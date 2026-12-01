import fs from "node:fs/promises";
import path from "node:path";
import { workCodeKey } from "../../../../../lib/code-parser.js";
import { deriveWorkTraits } from "../../../../../lib/work-traits.js";
import { intakeCode } from "../workflows/intake-catalog.js";
import { inside, PARTIAL, pathKey, VIDEO } from "../workflows/intake-files.js";
import { ltxSyncError, importLtxSnapshot, mergeLtxNewItems } from "./ltx-snapshot-import.js";

const ED2K = /^ed2k:\/\/\|file\|([^|]+)\|(\d+)\|[a-f0-9]{32}\|/i;
const MAGNET = /^magnet:\?/i;
const SIDECAR_SUFFIX = /\.(?:(zh(?:-(?:cn|tw|hans|hant))?|en|ja|und)\.)?(?:srt|ass|ssa|vtt)$/i;
const SKIP_DIRECTORY = /^(?:[.$]|CVTest$|Organized$|Recovery$|System Volume Information$)/i;
const HIDDEN_GENRES = new Set(["c7=28", "c7=348", "c7=83", "c7=390"]);
const LOCAL_STAT_BATCH_SIZE = 24;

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
      hostname === "javbus.com" && /^\/[a-z0-9]+(?:-[a-z0-9]+)+\/?$/i.test(url.pathname)) {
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

function projectItem(raw, genres) {
  if (typeof raw?.code !== "string" || !Array.isArray(raw.links)) return null;
  const code = raw.code.trim();
  if (!code) return null;
  const pendingLinks = new Set(Array.isArray(raw.pending_links) ? raw.pending_links : []);
  const links = [];
  for (const url of new Set(raw.links)) {
    if (typeof url !== "string" || /[\r\n]/.test(url) || pendingLinks.has(url)) continue;
    const ed2k = ED2K.exec(url);
    const size = Number(ed2k?.[2]);
    if (ed2k && Number.isSafeInteger(size) && size > 0) {
      const name = ed2kFilename(ed2k[1]);
      links.push({ type: "ed2k", url, size, subtitledLtx: isSubtitledLtx(name) });
    }
    else if (MAGNET.test(url)) links.push({ type: "magnet", url });
  }
  const genreNames = [];
  for (const id of Array.isArray(raw.genres) ? raw.genres : []) {
    if (typeof id !== "string" || HIDDEN_GENRES.has(id)) continue;
    const translations = genres?.[id];
    if (Array.isArray(translations) && typeof translations[0] === "string" && translations[0]) {
      genreNames.push(translations[0]);
    }
  }
  return {
    code,
    key: workCodeKey(code) || code.replace(/[^a-z0-9]/gi, "").toLowerCase(),
    title: raw.title_zh || raw.title || "",
    originalTitle: raw.title || "",
    actors: Array.isArray(raw.actors) ? raw.actors.filter((actor) => typeof actor === "string") : [],
    maker: raw.maker || "",
    cover: raw.cover || "",
    detailUrl: catalogLink(raw.url, "detail"),
    subtitleUrl: catalogLink(raw.subtitle, "subtitle"),
    addedAt: Number(raw.added_at) || 0,
    date: typeof raw.date === "string" ? raw.date : "",
    rawScore: Number.isFinite(raw.score) ? raw.score : null,
    votes: Number.isSafeInteger(raw.votes) && raw.votes > 0 ? raw.votes : 0,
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

function catalogCovers(db, keys, resolveCovers) {
  if (!db || !resolveCovers || !keys.size) return new Map();
  const rows = db.prepare(`
    SELECT wanted.value AS key, w.id
    FROM json_each(?) wanted
    CROSS JOIN works w ON w.code_search = wanted.value
    ORDER BY w.id
  `).all(JSON.stringify([...keys]));
  const covers = resolveCovers(rows.map(({ id }) => id));
  const byCode = new Map();
  for (const { key, id } of rows) {
    if (!byCode.has(key)) byCode.set(key, []);
    byCode.get(key).push(...(covers.get(String(id)) || []));
  }
  return byCode;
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

function addLocal(files, { key, file, size, source, indexedFile, indexedSidecars, subtitleFlags }) {
  if (!files.has(key)) files.set(key, new Map());
  const group = files.get(key);
  const id = pathKey(file);
  if (group.has(id)) return;
  const name = path.basename(file);
  const { ltx: marked, ltxLocal } = deriveWorkTraits({ videos: [{ name }] }).flags;
  const folderMarked = !marked && deriveWorkTraits({ directoryName: path.basename(path.dirname(file)) }).flags.ltx;
  group.set(id, { file, indexedFile, size, source, marked, ltxLocal, folderMarked, indexedSidecars, ...subtitleFlags });
}

function localStemKey(row, suffix) {
  if (row.localWorkId == null || !suffix) return null;
  const stem = path.resolve(row.file.slice(0, -suffix.length));
  return JSON.stringify([row.workId, row.localWorkId, process.platform === "win32" ? stem.toLowerCase() : stem]);
}

async function availableSidecars(sidecars = []) {
  let hasSidecar = false;
  for (const { file, chinese } of sidecars) {
    if (!await getLocalFile(file).catch(() => null)) continue;
    if (chinese) return { hasSidecar: true, hasChineseSidecar: true };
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

async function collectLibrary(files, keys, db, libraryRoots) {
  if (!db) return { complete: false, rootAvailability: new Map() };
  const rows = db.prepare(`
    SELECT wanted.value AS key, f.file_path AS file, f.file_id AS id, f.size, f.modified_at AS modifiedAt,
      f.work_id AS workId, f.local_work_id AS localWorkId, f.file_type AS fileType
    FROM json_each(?) wanted
    JOIN works w ON w.code_search = wanted.value
    JOIN local_files f ON f.work_id = w.id
    WHERE f.file_type = 'video' OR (f.file_type = 'info' AND lower(f.ext) IN ('.srt','.ass','.ssa','.vtt'))
  `).all(JSON.stringify([...keys])).filter(({ file }) => typeof file === "string" && path.isAbsolute(file));
  const videos = [];
  const videoStems = new Map();
  const sidecars = new Map();
  const indexedRoots = new Set();
  for (const row of rows) {
    if (row.fileType === "video") {
      const stem = localStemKey(row, path.extname(row.file));
      videos.push({ ...row, stem });
      if (stem) videoStems.set(stem, (videoStems.get(stem) || 0) + 1);
      const root = libraryRoots.find((root) => inside(row.file, root));
      if (root) indexedRoots.add(root);
    } else {
      const suffix = SIDECAR_SUFFIX.exec(row.file);
      const stem = localStemKey(row, suffix?.[0]);
      if (!stem) continue;
      if (!sidecars.has(stem)) sidecars.set(stem, []);
      sidecars.get(stem).push({ file: row.file, chinese: /^zh(?:-|$)/i.test(suffix[1] || "") });
    }
  }
  const before = await readLibraryRootAvailability(indexedRoots);
  let complete = true;
  for (let offset = 0; offset < videos.length; offset += LOCAL_STAT_BATCH_SIZE) {
    await Promise.all(videos.slice(offset, offset + LOCAL_STAT_BATCH_SIZE).map(async (row) => {
      try {
        const stat = await getLocalFile(row.file);
        if (!stat) return;
        const indexedSidecars = videoStems.get(row.stem) === 1 ? sidecars.get(row.stem) : undefined;
        addLocal(files, {
          ...row, size: stat.size, source: "library",
          indexedSidecars, subtitleFlags: await availableSidecars(indexedSidecars),
          indexedFile: { id: row.id, path: row.file, size: row.size, modifiedAt: row.modifiedAt }
        });
      } catch { complete = false; }
    }));
  }
  const rootAvailability = await readLibraryRootAvailability(indexedRoots);
  // Individual file misses are inconclusive if their root changed during the scan.
  if (!sameLibraryRootAvailability(before, rootAvailability)) return { complete: false, rootAvailability: null };
  return { complete: complete && [...rootAvailability.values()].every(Boolean), rootAvailability };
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

async function collectDownloads(files, keys, incomingRoots, libraryRoots) {
  if (!incomingRoots.length) return false;
  let complete = true;
  const checkedFiles = [];
  async function collect(directory, visitChildren) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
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
          const stat = await getLocalFile(file);
          if (stat && !PARTIAL.test(name)) return { key, file, name, size: stat.size, directoryCheck };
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
      try { directoryCheck.markerOwners = downloadMarkerOwners(await fs.readdir(directory)); }
      catch { complete = false; }
    }
  }
  for (const root of incomingRoots) {
    if (!libraryRoots.some((libraryRoot) => inside(root, libraryRoot))) await collect(root, true);
  }
  for (const { key, file, name, size, directoryCheck } of checkedFiles) {
    if (directoryCheck.markerOwners && !directoryCheck.markerOwners.has(name)) {
      addLocal(files, { key, file, size, source: "download" });
    }
  }
  return complete;
}

export function createLtxCatalogService({ snapshotPath, getDb, getLibraryStamp, incomingRoots, libraryRoots = [], coverUrl, resolveCovers,
  videoProbeService }) {
  const libraryRootsBySpecificity = libraryRoots.map((root) => path.resolve(root)).sort((a, b) => b.length - a.length);
  let cached;
  let loading;
  let syncing;
  let intakeSnapshotIndex;
  const activeDownloadMarkerReads = new Map();
  const shutdown = new AbortController();

  async function syncSnapshot(response, recent) {
    let added;
    if (recent) {
      const baseChanged = () => ltxSyncError("本地目录已变化，请刷新页面后重新拉取新增。", 409);
      const version = await currentSnapshotVersion();
      const snapshot = await loadSnapshotVersion(version);
      if (!snapshot || !Number.isFinite(Date.parse(snapshot.fetched_at)) || response?.baseFetchedAt !== snapshot.fetched_at) throw baseChanged();
      async function validateBase() {
        if ((await currentSnapshotVersion().catch(() => null)) !== version) throw baseChanged();
      }
      added = await mergeLtxNewItems(snapshotPath, snapshot, response.catalog, { signal: shutdown.signal, validateBase });
      if (added === 0) {
        await validateBase();
        return { ok: true, added };
      }
    } else {
      await importLtxSnapshot(snapshotPath, response, { signal: shutdown.signal });
    }
    // An earlier read may still be scanning local files against the old snapshot.
    cached = null;
    loading = null;
    intakeSnapshotIndex = null;
    return recent ? { ok: true, added } : { ok: true };
  }

  function snapshotReadError(error) {
    const message = error?.code === "ENOENT" ? "尚无 LTX 本地快照，请点击「更新目录」。" : "无法读取 LTX 本地快照，请检查文件或重新同步。";
    return Object.assign(new Error(message, { cause: error }), { publicMessage: message });
  }

  async function loadSnapshot(readContents = () => fs.readFile(snapshotPath, "utf8")) {
    let snapshot;
    try {
      const contents = await readContents();
      if (contents === null) return null;
      snapshot = JSON.parse(contents);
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

  async function currentSnapshotVersion() {
    try { return snapshotVersion(await fs.stat(snapshotPath, { bigint: true })); }
    catch (error) { throw snapshotReadError(error); }
  }

  function loadSnapshotVersion(version) {
    return loadSnapshot(async () => {
      // Bind the JSON to the file we opened, even if another process replaces the path.
      const handle = await fs.open(snapshotPath, "r");
      try {
        if (snapshotVersion(await handle.stat({ bigint: true })) !== version) return null;
        const contents = await handle.readFile("utf8");
        return snapshotVersion(await handle.stat({ bigint: true })) === version ? contents : null;
      } finally { await handle.close(); }
    });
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

  async function readSnapshot() {
    const snapshot = await loadSnapshot();
    const items = snapshot.items.map((item) => projectItem(item, snapshot.genres)).filter(Boolean);
    const prior = ratingPrior(items);
    const actors = new Set(items.flatMap((item) => item.actors));
    const avatars = Object.fromEntries([...actors].flatMap((actor) => {
      const value = snapshot.avatars?.[actor];
      const url = typeof value === "string" ? coverUrl(value) : "";
      return url ? [[actor, url]] : [];
    }));
    const keys = new Set(items.map((item) => item.key).filter(Boolean));
    const files = new Map();
    const db = getDb();
    const details = catalogDetails(db, keys);
    const covers = catalogCovers(db, keys, resolveCovers);
    const { complete: libraryChecked, rootAvailability } = await collectLibrary(files, keys, db, libraryRootsBySpecificity);
    const downloadsChecked = await collectDownloads(files, keys, incomingRoots, libraryRoots);
    const payload = {
      fetchedAt: snapshot.fetched_at,
      libraryChecked,
      downloadsChecked,
      avatars,
      items: items.map(({ key, links, cover, ...item }) => {
        const copies = [...(files.get(key)?.values() || [])];
        const sizes = new Set(copies.map((file) => file.size));
        const libraryCovers = covers.get(key) || [];
        const embedded = libraryCovers.filter((url) => !url.startsWith("/media/remote-image?"));
        const originals = libraryCovers.filter((url) => url.startsWith("/media/remote-image?"));
        const [primaryCover = "", ...coverFallbacks] = [...new Set([...embedded, coverUrl(cover), ...originals].filter(Boolean))];
        return {
          ...item,
          detailUrl: item.detailUrl || details.get(key) || "",
          score: item.rawScore === null ? null : (item.votes * item.rawScore + prior.votes * prior.score) / (item.votes + prior.votes),
          coverUrl: primaryCover,
          ...(coverFallbacks.length ? { coverFallbacks } : {}),
          local: {
            library: copies.filter((file) => file.source === "library").length,
            downloads: copies.filter((file) => file.source === "download").length,
            marked: copies.filter((file) => file.marked).length,
            ltxLocal: copies.filter((file) => file.ltxLocal).length,
            folderMarked: copies.filter((file) => file.folderMarked).length,
            copies: copies.map(({ source, size, marked, ltxLocal, hasSidecar = false, hasChineseSidecar = false }) =>
              ({ source, size, marked, ltxLocal, hasSidecar, hasChineseSidecar }))
          },
          links: links.map((link) => ({ ...link, sizeMatch: sizes.has(link.size) }))
        };
      })
    };
    return { payload, files, rootAvailability };
  }

  async function readCatalog({ refresh = false, checkLibraryAvailability = false } = {}) {
    // The on-disk snapshot can also be replaced by the sync script.
    const stat = await fs.stat(snapshotPath).catch(() => null);
    const libraryStamp = stat && getLibraryStamp?.();
    const version = stat && JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, libraryStamp]);
    if (loading?.version === version) return loading.request;
    if (!refresh && version && cached?.version === version) {
      const previous = cached;
      const { catalog } = previous;
      if (checkLibraryAvailability && catalog.rootAvailability.size) {
        const current = await readLibraryRootAvailability(catalog.rootAvailability.keys());
        if (cached !== previous || loading || getLibraryStamp?.() !== libraryStamp) return readCatalog({ checkLibraryAvailability });
        if (!sameLibraryRootAvailability(catalog.rootAvailability, current)) return readCatalog({ refresh: true });
      }
      return catalog;
    }

    const request = readSnapshot().then((catalog) => {
      if (loading?.request === request) cached = catalog.rootAvailability ? { version, catalog } : null;
      return catalog;
    }).finally(() => { if (loading?.request === request) loading = null; });
    loading = { version, request };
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
    for (const { file, indexedFile, source, marked, ltxLocal, indexedSidecars } of catalog.files.get(key)?.values() ?? []) {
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
        probe = await videoProbeService.probeCachedAsync(indexedFile ?? { path: file }, {
          verifiedStat: stat, background: true
        });
      } catch (error) {
        if (!allowPartial || error.code !== "PROBE_BUSY") throw error;
        probeBusy = true;
      }
      copies.push({ source, size: stat.size, marked, ltxLocal, width: probe?.width ?? null, height: probe?.height ?? null,
        ...(probeBusy ? { probeBusy: true } : {}),
        ...await availableSidecars(indexedSidecars) });
    }
    return { copies };
  }

  return {
    async findIntakeMetadata(code, localFile) {
      const key = workCodeKey(code);
      if (!key) return null;
      const { byCode, genres } = await readIntakeIndex();
      const item = projectItem(byCode.get(key), genres);
      if (!item) return null;
      const matchesFile = localFile ? item.links.some((link) => {
        if (link.type !== "ed2k" || link.size !== localFile.size) return false;
        const [, encoded] = ED2K.exec(link.url);
        return ed2kFilename(encoded).toLowerCase() === localFile.name.toLowerCase();
      }) : false;
      return { code: item.code, title: item.originalTitle || item.title, actors: item.actors, date: item.date,
        maker: item.maker, rating: item.rawScore, imageUrl: item.cover, subtitleUrl: item.subtitleUrl, matchesFile };
    },
    sync(catalog, { recent = false } = {}) {
      shutdown.signal.throwIfAborted();
      if (syncing) throw ltxSyncError("正在导入另一份目录，请稍后重试。", 409);
      syncing = syncSnapshot(catalog, recent).finally(() => { syncing = null; });
      return syncing;
    },
    beginStop() { shutdown.abort(ltxSyncError("FanHao 正在停止，目录同步已取消。")); },
    async stop() { await syncing?.catch(() => {}); },
    readLocalMedia,
    async read(options) { return (await readCatalog({ ...options, checkLibraryAvailability: true })).payload; }
  };
}
