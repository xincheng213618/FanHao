import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { deriveWorkTraits, isVrMediaWork } from "../../../../../lib/work-traits.js";
import { workCodeKey } from "../../../../../lib/code-parser.js";
import { hasLocalWorkMarkerPrefix } from "../../../../../lib/local-work-marker.js";
import { isSubtitleFile } from "../../../../../lib/subtitles.js";
import {
  INTAKE_PATH_LIMIT, compactIntakeName, fitsIntakeName,
  VIDEO, assertFinished, checkedPath, collectIntakeFiles, exactIntakeIdentity, identity, inside, intakeDetailUrl, intakeError, is4kOrHigher, lstat,
  nameForIntake, nameWithIntakeMarks, openIntakePath, pathKey, regular, same, sameIntakeFileContent, signature, stageIntakeFile, subtitleFiles,
  subtitleSuffix, videoMarkerName
} from "./intake-files.js";
import {
  assertNoIntakeConflict, assertPackageUnindexed, assertUnambiguousVrReplacement, assertUnindexed, catalogForIntake, cleanIntakeMetadata,
  commitIntakeCatalog, describeIntakeFile, extractIntakeCodes, findIntakePersonRelink, indexIntakeSubtitle, indexedMarkFile, intakeCode, intakeLibraryFolder, intakeLibraryPartGroups, intakeNameCode,
  intakeVideoPart, intakeVrTriples, matchesVrTripleDuration, libraryFilesForLocal, metadataInfo, packageHasOtherIndex, personIntakeTargets
} from "./intake-catalog.js";
import { sharedRemovalSnapshot, verifyDiscardFile } from "./intake-shared-removal.js";
import {
  classifyIntakeVideoAds, inspectIntakePackage, inspectLooseIntakeParts, matchesIntakePackageFingerprint, packageSubtitles, packageSummary,
  removeIntakePackage, removeMigratedIntakePackage, requireIntakePackage, requireIntakePackageFolder, snapshotIntakeDirectory
} from "./intake-packages.js";
import { hasIdentityTable } from "../people/person-identity.js";
import { ensureVideoPlaybackIdTable } from "../library/video-playback-ids.js";
import {
  createLibraryRefresh, libraryRefreshStatus, markLibraryRefresh, refreshPendingLibrary, tryRefreshLibrary
} from "../library/refresh-receipts.js";
import { createSubtitlecatProvider } from "../playback/subtitlecat-provider.js";
import { writeSubtitleBesideVideo } from "../playback/subtitle-sidecars.js";
import { importedIntakeSubtitle, intakeSubtitleChoices, intakeSubtitleLanguage, MAX_INTAKE_SUBTITLE_BYTES, validateIntakeSubtitle } from "./intake-subtitles.js";

const unusableSubtitle = new Set(["SUBTITLECAT_CONTENT", "SUBTITLE_NO_CUES", "SUBTITLE_FORMAT", "SUBTITLE_ENCODING", "SUBTITLE_TIME"]);

const ACTIONS = new Set(["replace", "keep", "new", "discard", "discardBoth", "discardLibraryVideo", "mark"]);
const DISCARD_REASONS = {
  "keep-4k": "保留 4K 馆藏",
  "keep-subtitled": "保留中字馆藏",
  "keep-uncensored": "保留无码馆藏",
  "quality": "画质或版本不合适",
  "other": "其他"
};
const DISCARD_PAGE_SIZE = 30;
const BLOCKED_PAGE_SIZE = 30;
const CANCEL_RECEIPT_LIMIT = 256;
const STOP_RECEIPT_WAIT_MS = 1000;
const STOP_RECEIPT_RETRY_MS = 50;
const SUBTITLE_INDEX_RETRY_MS = 1000;
const SUBTITLE_REFRESH_SCOPE = "intake-subtitles";
const SUBTITLE_SIBLING_LIMIT = 20_000;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PREPARE_KEY = /^[0-9a-f]{32}$/;
const EXISTING_LIBRARY_VIDEO = /\.(?:iso|vob)$/i;
const EXISTING_LIBRARY_IMAGE = /\.(?:jpe?g|png|webp|bmp|gif)$/i;
const EXISTING_LIBRARY_INFO = /\.(?:nfo|txt|json|xml|html?|csv|md)$/i;
const stamp = () => new Date().toISOString();
const exactDirectoryIdentity = (stat) => stat?.isDirectory() && stat.ino > 0n ? identity(stat).map(String) : null;
function plannedActorShare(plan) {
  const key = plan.actorShareKey ?? plan.disk?.key;
  return key?.startsWith("smb:") ? key : "";
}
const filenameFlags = (file) => deriveWorkTraits({ videos: [{ name: path.basename(file) }] }).flags;
const subtitleFolderNameKey = (name) => name.replace(/^(?:\[(?:[AT]\.?|4K)\][.\s_-]*)+/i, "").normalize("NFC").toLowerCase();
function sourceIsLtx(source, folder) {
  const name = path.basename(source).replace(/(\p{Script=Han})(?=LTXC?[_.-]restored(?:[_.-]|$))/giu, "$1 ");
  return deriveWorkTraits({ directoryName: folder ? path.basename(folder) : "", videos: [{ name }] }).flags.ltx;
}
const sqliteBusy = (error) => [5, 6].includes(error.errcode & 255);
const usesVolumeQueue = (plan) => ["replace", "keep", "new"].includes(plan.action);
const hasPublishedFilesToClean = (plan) => usesVolumeQueue(plan) && !plan.cleaned;
const pendingLibraryRefresh = ({ state, plan }) => state === "committed" && plan.cleaned === true && !plan.libraryRefreshed;
// Legacy finishDiscard emitted this error only after removing quarantined
// files. Require the matching committed result and never override new flags.
function isLegacyDiscardAwaitingRefresh(row, plan, result) {
  if (row.state !== "committed" || row.owner || Object.hasOwn(plan, "cleaned") || Object.hasOwn(plan, "libraryRefreshed")
      || row.error !== "删除已写入数据库，馆藏刷新失败，可重试收尾"
      || result?.discarded !== true || plan.workId == null || String(result.workId) !== String(plan.workId)) return false;
  if (plan.action === "discardBoth") return plan.localId != null && result.localId === plan.localId;
  return plan.action === "discardLibraryVideo" && plan.videoRowId != null && !!result.videoId &&
    Array.isArray(plan.bindings) && plan.bindings.some(file => file?.id === plan.videoRowId && file.publicId === result.videoId);
}

const oldFiles = (plan) => plan.old ? [plan.old, ...(plan.additionalOld || [])] : [];
const existingFolderJob = (plan) => (plan.action === "replace" || plan.action === "keep") && !plan.flatReplacement;
function libraryInputs(plan) {
  return [
    ...(plan.retained ? [plan.retained] : oldFiles(plan)).map((file) => [file, file.path, file.signature]),
    ...plan.files.filter((item) => item.retainedSubtitle).map((item) => [item, item.source, item.sourceSignature]),
    ...(plan.subtitleConflicts || []).map((item) => [item, item.target, item.targetSignature])
  ];
}
const displacedSubtitles = (plan) => (plan.subtitleConflicts || []).filter(({ backup }) => backup)
  .map(({ target, targetSignature, backup }) => ({ path: target, signature: targetSignature, backup }));

const processStarts = new Map();

function processStartedAt(pid, expectedStart = 0) {
  const checkedAt = performance.now();
  const cached = processStarts.get(pid);
  // A new claim can already exist after a PID was reused within the cache window.
  if (cached?.expires > checkedAt && (cached.startedAt === null || cached.startedAt >= expectedStart)) return cached.startedAt;
  const options = { encoding: "utf8", timeout: 3000, windowsHide: true };
  const windows = process.platform === "win32";
  const result = windows
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction Stop; if ($p) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() }`], options)
    : spawnSync("ps", ["-p", String(pid), "-o", "lstart="], { ...options, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  const output = result.status === 0 ? result.stdout.trim() : "";
  const timestamp = windows ? Number(output) : Date.parse(`${output} UTC`);
  const startedAt = Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : null;
  processStarts.delete(pid);
  processStarts.set(pid, { startedAt, expires: pid === process.pid && startedAt ? Infinity : performance.now() + 5000 });
  if (processStarts.size > 64) processStarts.delete(processStarts.keys().next().value);
  return startedAt;
}

function discardDecision(input) {
  if (input === undefined) return null;
  if (!Array.isArray(input?.reasons) || input.reasons.length > Object.keys(DISCARD_REASONS).length
    || input.reasons.some((reason) => typeof reason !== "string" || !Object.hasOwn(DISCARD_REASONS, reason))
    || typeof input.ltx !== "boolean") throw intakeError("丢弃原因或 LTX 标记无效", 400);
  return { reasons: [...new Set(input.reasons)], ltx: input.ltx };
}

function volumeDevice(folder) {
  for (let current = folder; ; current = path.dirname(current)) {
    const stat = fs.statSync(current, { throwIfNoEntry: false });
    if (stat) return stat.dev;
    if (current === path.dirname(current)) return null;
  }
}

function volumeCapacity(folder) {
  const { bsize, blocks } = fs.statfsSync(folder, { bigint: true });
  return bsize * blocks;
}

function volumeShare(folder) {
  if (process.platform !== "win32") return "";
  let resolved;
  try { resolved = fs.realpathSync.native(path.parse(folder).root); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return "";
    throw error;
  }
  return /^\\\\(?![?.]\\)[^\\]+\\[^\\]+/.exec(resolved)?.[0] || "";
}

export function createMediaIntakeService({ getDb, dbPath, sourceRoots, libraryRoots, relativeFromRoot,
  probeVideo, fetchMetadata, fetchMetadataBatch, findLocalMetadata, searchRoots, classifyAds = async () => [], openPath = openIntakePath,
  onIndexChanged = () => {}, markFavorite = () => {}, targetDevice = volumeDevice, targetShare = volumeShare, resolveWork,
  targetCapacity = volumeCapacity,
  isWesternPath = () => false, isVrLibraryPath = (file) => /^V:[\\/]/i.test(file),
  subtitleProvider = createSubtitlecatProvider({ maxDownloadBytes: MAX_INTAKE_SUBTITLE_BYTES }), subtitleBackupRoot }) {
  const incomingRoots = sourceRoots.map((value) => path.resolve(value));
  const targetRoots = libraryRoots.map((value) => path.resolve(value));
  const nonVrRoots = targetRoots.filter((root) => !isVrLibraryPath(root));
  const metadata = new Map(), probes = new Map(), pending = new Set(), initialized = new WeakSet();
  const ownerId = randomUUID();
  const endedOwners = new Map();
  const active = new Map();
  const completions = new Map();
  const subtitleSearches = new Map(), subtitleWrites = new Map(), subtitleCodeConfirmations = new Map();
  const subtitleRefresh = dbPath && dbPath !== ":memory:"
    ? createLibraryRefresh({ dbPath, getCoreDb: getDb, onIndexChanged }, SUBTITLE_REFRESH_SCOPE)
    : {
      read: () => libraryRefreshStatus(getDb(), SUBTITLE_REFRESH_SCOPE),
      retry: revision => refreshPendingLibrary(getDb(), SUBTITLE_REFRESH_SCOPE, onIndexChanged, revision)
    };
  let subtitleIndexRefreshTimer;
  let owner, closing = false, retryTimer, metadataLookup, metadataBatch;

  function volumeLabel(folder) {
    if (!folder) return "";
    const root = targetRoots.filter((candidate) => inside(folder, candidate)).sort((a, b) => b.length - a.length)[0];
    return root || path.parse(folder).root;
  }

  function shareKey(folder) {
    const share = targetShare(folder);
    return share ? `smb:${share.toLowerCase()}` : "";
  }

  const deviceKey = (folder) => String(targetDevice(folder) || "");

  function withShareVolume(disk, volumes = new Map()) {
    if (!disk?.key?.startsWith("smb:") || disk.volume || !disk.label) return disk;
    const label = pathKey(disk.label);
    if (!volumes.has(label)) {
      let volume = null;
      try {
        const device = deviceKey(disk.label);
        const capacity = targetCapacity(disk.label);
        if (device && capacity > 0) volume = { device, capacity: String(capacity) };
      } catch { /* Keep unknown backing volumes in a shared lane. */ }
      volumes.set(label, volume);
    }
    return { ...disk, volume: volumes.get(label) };
  }

  function diskFor(plan) {
    if (!usesVolumeQueue(plan)) return null;
    return withShareVolume({ key: shareKey(plan.folder) || deviceKey(plan.folder), label: volumeLabel(plan.folder) });
  }

  function sameDisk(a, b) {
    if (!a || !b) return false;
    if (!a.key || !b.key) return true;
    const shared = a.key.startsWith("smb:");
    if (a.key === b.key) {
      // Require distinct device numbers and capacities before splitting a share. A device number alone can fluctuate on SMB.
      return !shared || !a.volume || !b.volume || pathKey(a.label) === pathKey(b.label)
        || a.volume.device === b.volume.device || a.volume.capacity === b.volume.capacity;
    }
    // Keep jobs with a legacy device key in the same lane as newer jobs on the same mapped drive.
    if (shared === b.key.startsWith("smb:")) return false;
    const drive = /^[a-z]:/i.exec(a.label || "")?.[0];
    return a.label === b.label || Boolean(drive && b.label?.toLowerCase().startsWith(drive.toLowerCase()));
  }

  function database() {
    const db = getDb();
    if (!initialized.has(db)) {
      db.exec(`CREATE TABLE IF NOT EXISTS media_intake_jobs (
        id TEXT PRIMARY KEY, state TEXT NOT NULL, plan_json TEXT NOT NULL, result_json TEXT,
        error TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS media_intake_queue (
        sequence INTEGER PRIMARY KEY, job_id TEXT NOT NULL UNIQUE REFERENCES media_intake_jobs(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS media_intake_cancel_receipts (
        sequence INTEGER PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, receipt_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS media_intake_prepare_receipts (
        owner TEXT NOT NULL, request_key TEXT NOT NULL, request_hash TEXT NOT NULL, job_id TEXT NOT NULL,
        PRIMARY KEY(owner, request_key)
      );
      CREATE INDEX IF NOT EXISTS media_intake_jobs_recent_activity ON media_intake_jobs (updated_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS media_intake_jobs_unfinished ON media_intake_jobs (updated_at DESC, id DESC)
        WHERE state IN ('working','committed') OR owner<>'';
      CREATE INDEX IF NOT EXISTS media_intake_jobs_blocked ON media_intake_jobs (updated_at DESC, id DESC)
        WHERE state='blocked';
      CREATE INDEX IF NOT EXISTS media_intake_video_marker_jobs ON media_intake_jobs (
        json_extract(plan_json,'$.workId'), json_extract(plan_json,'$.correction.videoId'), created_at DESC
      ) WHERE json_extract(plan_json,'$.correction.videoId') IS NOT NULL`);
      ensureVideoPlaybackIdTable(db);
      initialized.add(db);
    }
    return db;
  }

  function checkOpen() { if (closing) throw intakeError("服务正在停止", 503); }
  function track(operation) {
    checkOpen();
    if (pending.size >= 10) throw intakeError("正在处理多项读取，请稍后重试", 503);
    const promise = Promise.resolve().then(operation);
    pending.add(promise);
    void promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return promise;
  }

  function sourcePathRoots(file) {
    if (typeof file !== "string" || !path.isAbsolute(file)) return incomingRoots;
    const fullPath = path.resolve(file);
    return incomingRoots.some((root) => inside(fullPath, root)) ? incomingRoots : [path.parse(fullPath).root];
  }

  function incomingPath(file) {
    const source = checkedPath(file, sourcePathRoots(file));
    if (!VIDEO.test(source)) throw intakeError("请选择视频文件", 400);
    if (targetRoots.some((root) => inside(source, root))) throw intakeError("馆藏盘内的文件请在作品详情操作", 400);
    return source;
  }

  function incoming(file, { missing = false } = {}) {
    const source = incomingPath(file);
    const stat = lstat(source);
    if (stat || !missing) {
      regular(source);
      const real = fs.realpathSync.native(source);
      for (const root of targetRoots) if (lstat(root) && inside(real, fs.realpathSync.native(root))) throw intakeError("该路径实际指向馆藏", 400);
      assertUnindexed(database(), source);
      assertFinished(source);
    }
    return source;
  }

  function packageFolder(file) {
    const folder = checkedPath(file, incomingRoots);
    if (incomingRoots.some((root) => pathKey(folder) === pathKey(root)) || /^[.$]/.test(path.basename(folder))) {
      throw intakeError("请选择下载盘里的单个作品目录", 400);
    }
    const real = lstat(folder) && fs.realpathSync.native(folder);
    const overlaps = (a, b) => inside(a, b) || inside(b, a);
    if (targetRoots.some((root) => overlaps(folder, root) || (real && lstat(root) && overlaps(real, fs.realpathSync.native(root))))) {
      throw intakeError("下载包目录与馆藏重叠", 400);
    }
    return folder;
  }

  function packageCode(folder) {
    return incomingRoots.some((root) => inside(folder, root) && pathKey(root) !== pathKey(folder))
      ? intakeNameCode(path.basename(folder)) : "";
  }

  function matchingPackageParent(source) {
    const parent = path.dirname(source);
    const code = packageCode(parent);
    return code && workCodeKey(code) === workCodeKey(intakeNameCode(path.basename(source))) ? parent : "";
  }

  function enclosingPackage(source) {
    for (let folder = path.dirname(source); incomingRoots.some((root) => inside(folder, root) && pathKey(folder) !== pathKey(root)); folder = path.dirname(folder)) {
      if (packageCode(folder)) return folder;
    }
    return "";
  }

  function isActiveSubtitleTemporary(file) {
    const key = pathKey(file);
    return [...subtitleWrites.values()].some((write) => write.temporaryKey === key);
  }

  async function selectedPackage(input, source, { ignoreTemporaryFile, allowLoose = false } = {}) {
    const candidate = input.packageFolder || (allowLoose && input.looseParts === true ? "" : matchingPackageParent(source));
    if (candidate) {
      const folder = packageFolder(candidate);
      if (!inside(source, folder)) throw intakeError("视频不在所选下载包内", 400);
      const bundle = await inspectIntakePackage(folder, incomingRoots, classifyAds, ignoreTemporaryFile);
      if (bundle || input.packageFolder) {
        if (!bundle || pathKey(bundle.videos[0].path) !== pathKey(source)) throw intakeError("下载包正片已改变，请重新拖入核对");
        return bundle;
      }
    }
    const enclosing = enclosingPackage(source);
    const name = path.basename(source), code = intakeNameCode(name);
    if (enclosing && workCodeKey(code) !== workCodeKey(packageCode(enclosing))
        && (await classifyIntakeVideoAds([{ path: source, name, code }], classifyAds)).has(source)) {
      throw intakeError("这是下载包中的广告，请重新加入文件夹并选择正片", 400);
    }
    const parts = allowLoose ? inspectLooseIntakeParts(source, incoming) : null;
    if (allowLoose && input.looseParts === true && !parts) throw intakeError("源视频分段已改变，请重新拖入核对");
    if (parts && pathKey(parts.videos[0].path) !== pathKey(source)) throw intakeError("这份视频已归入分段，请重新拖入核对");
    return parts;
  }

  function requiresFileRemoval(plan) {
    const { folder, localId, workId } = plan;
    if (targetRoots.some((root) => inside(root, folder))) throw intakeError("拒绝删除包含资料库根目录的文件夹");
    const db = database();
    assertNoIntakeConflict(db, folder, workId);
    const local = db.prepare("SELECT work_id,local_path FROM local_works WHERE id=?").get(localId);
    if (local?.work_id !== workId || pathKey(local.local_path) !== pathKey(plan.flatVideo ? plan.old.path : folder)
      || db.prepare("SELECT work_id,file_path FROM local_files WHERE local_work_id=?").all(localId)
        .some(({ work_id, file_path }) => work_id !== workId || !file_path || !inside(pathKey(file_path), pathKey(folder)))) {
      throw intakeError("馆藏文件夹或索引已改变，请重新核对");
    }
    if (plan.flatVideo || packageHasOtherIndex(db, folder, localId)) return true;
    const prefix = folder.replaceAll("\\", "/").toLowerCase();
    for (const [table, column] of [["people", "folder_path"], ["person_library_locations", "path"]]) {
      if (!hasIdentityTable(db, table)) continue;
      const normalized = `lower(replace(${column},char(92),'/'))`;
      if (db.prepare(`SELECT 1 FROM ${table} WHERE ${normalized}=? OR instr(${normalized},?)=1 LIMIT 1`).get(prefix, `${prefix}/`)) {
        return true;
      }
    }
    return false;
  }

  function bounded(map, key, value, limit) {
    map.set(key, value);
    while (map.size > limit) map.delete(map.keys().next().value);
  }

  async function probe(file) {
    const before = signature(regular(file));
    const key = JSON.stringify([file, before]);
    if (!probes.has(key)) bounded(probes, key, Promise.resolve().then(() => probeVideo(file)), 160);
    const result = await probes.get(key);
    if (!result) probes.delete(key);
    if (!same(signature(regular(file)), before)) throw intakeError("读取时视频发生变化，请稍后重试");
    return result;
  }

  function fileDetails(file, fileProbe, directoryName = "") {
    const details = describeIntakeFile(file, fileProbe);
    const traits = deriveWorkTraits({ directoryName, relativePath: file, videos: [{ name: details.name, ...fileProbe }] });
    return { ...details, labels: traits.editions.map((edition) => edition.label), flags: traits.flags };
  }

  function subtitleWorkFolders(code) {
    return database().prepare(`SELECT l.id AS localId,l.work_id AS workId,l.local_path AS folder,w.code
      FROM works w JOIN local_works l ON l.work_id=w.id
      WHERE w.code_search=? OR w.code=? COLLATE NOCASE`).all(workCodeKey(code), code)
      .filter(({ folder }) => typeof folder === "string" && path.isAbsolute(folder)
        && targetRoots.some((root) => inside(folder, root) && pathKey(folder) !== pathKey(root)));
  }

  function movedSubtitleWorkFolder({ folder, localId }) {
    const name = subtitleFolderNameKey(path.basename(folder));
    if (!name || VIDEO.test(folder) || isWesternPath(folder)) return "";
    let candidate = "";
    try {
      if (lstat(folder)) return "";
      const parent = checkedPath(path.dirname(folder), targetRoots);
      const entries = fs.opendirSync(parent);
      try {
        let visited = 0;
        for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
          if (++visited > SUBTITLE_SIBLING_LIMIT) return "";
          if (subtitleFolderNameKey(entry.name) !== name) continue;
          if (entry.isSymbolicLink()) return "";
          if (!entry.isDirectory()) continue;
          if (candidate) return "";
          candidate = path.join(parent, entry.name);
        }
      } finally { entries.closeSync(); }
      if (!candidate || isWesternPath(candidate) || lstat(folder)
        || !lstat(checkedPath(candidate, targetRoots))?.isDirectory()) return "";
    } catch { return ""; }
    try { assertPackageUnindexed(database(), candidate, localId); }
    catch (error) {
      if (error.statusCode === 409) return "";
      throw error;
    }
    return candidate;
  }

  function findLibrarySubtitleFiles(name, size) {
    const indexed = database().prepare(
      "SELECT file_path FROM local_files WHERE file_type='video' AND name=? COLLATE NOCASE AND size=?"
    ).all(name, size).map((row) => row.file_path);
    const code = intakeNameCode(path.parse(name).name);
    if (!code) return indexed;
    return indexed.concat(subtitleWorkFolders(code).map(({ folder }) => path.join(folder, name)));
  }

  function findRelocatedLibrarySubtitleFiles(name) {
    const code = intakeNameCode(path.parse(name).name);
    if (!code) return [];
    return subtitleWorkFolders(code).map(movedSubtitleWorkFolder).filter(Boolean).map((folder) => path.join(folder, name));
  }

  async function scan(input = {}) {
    const subtitleMode = input.subtitleMode === true;
    const findIndexed = subtitleMode ? findLibrarySubtitleFiles : undefined;
    const findRelocated = subtitleMode ? findRelocatedLibrarySubtitleFiles : undefined;
    if (subtitleMode) assertSubtitlePath(input.path);
    const found = await collectIntakeFiles(input, input.path ? sourcePathRoots(input.path) : incomingRoots,
      { searchRoots, excludedRoots: targetRoots, findIndexed, findRelocated, excludePath: subtitleMode ? isWesternPath : undefined });
    const packages = new Map(), looseGroups = new Map(), items = new Map();
    const downloadOrigins = new Map([...found.folderOrigins].filter(([, folder]) => incomingRoots.some((root) => inside(folder, root))));
    const videos = found.files.filter((file) => downloadOrigins.has(pathKey(file))
      || (!matchingPackageParent(file) && enclosingPackage(file))).map((file) => {
      const name = path.basename(file);
      return { path: file, name, code: intakeNameCode(path.parse(name).name) };
    });
    const ads = await classifyIntakeVideoAds(videos, classifyAds);
    const skippedAds = [];
    for (const file of found.files) {
      try {
        checkOpen();
        if (subtitleMode && targetRoots.some((root) => inside(file, root))) {
          const checked = checkedPath(file, targetRoots);
          const source = input.locateReplacement === true && input.path && !lstat(checked)
            ? findMissingLibrarySubtitleVideo(checked) : checked;
          const stat = regular(source);
          const exactPath = Boolean(input.path && !input.locateReplacement && pathKey(input.path) === pathKey(source));
          const binding = librarySubtitleVideo(source, { exactPath });
          items.set(pathKey(source), { path: source, name: path.basename(source), size: stat.size,
            code: binding.code || intakeCode(source), library: true, indexed: binding.id != null });
          continue;
        }
        const origin = downloadOrigins.get(pathKey(file)) || matchingPackageParent(file);
        let bundle = null;
        if (origin) for (let dir = path.dirname(file); inside(dir, origin); dir = path.dirname(dir)) {
          if (packageCode(dir)) {
            const key = pathKey(dir);
            if (!packages.has(key)) packages.set(key, inspectIntakePackage(packageFolder(dir), incomingRoots, classifyAds, isActiveSubtitleTemporary));
            bundle = await packages.get(key);
            if (bundle) break;
          }
          if (pathKey(dir) === pathKey(origin)) break;
        }
        if (!bundle && ads.has(file)) {
          const enclosing = enclosingPackage(file);
          if (!enclosing || workCodeKey(intakeNameCode(path.parse(file).name)) !== workCodeKey(packageCode(enclosing))) {
            skippedAds.push(file);
            continue;
          }
        }
        if (!bundle && !subtitleMode) {
          bundle = looseGroups.get(pathKey(file)) || inspectLooseIntakeParts(file, incoming);
          if (bundle) for (const part of bundle.videos) looseGroups.set(pathKey(part.path), bundle);
        }
        const source = incoming(bundle?.videos[0].path || file);
        const stat = regular(source);
        items.set(pathKey(source), { path: source, name: path.basename(source), size: stat.size, code: bundle?.code || intakeCode(source),
          signature: !bundle && !subtitleMode ? signature(stat) : undefined,
          package: packageSummary(bundle) });
      } catch (error) { items.set(pathKey(file), { path: file, name: path.basename(file), error: error.statusCode ? error.message : "文件无法读取" }); }
    }
    return { unmatched: found.unmatched, items: [...items.values()], skippedAds };
  }

  function currentMetadata(code, catalog) {
    const cached = metadata.get(workCodeKey(code));
    if (cached?.expiresAt > Date.now() && cached.value) return cached.value;
    return catalog.works.length === 1 && catalog.works[0].actors.length
      ? cleanIntakeMetadata(catalog.works[0], "本地目录资料") : null;
  }

  function intakeMetadataResult(db, source, value) {
    const vr = isVrMediaWork(value, [{ name: path.basename(source), path: source }])
      || value.tags.some((tag) => /^vr$/i.test(tag));
    const roots = vr ? targetRoots : nonVrRoots;
    return { metadata: value, actors: personIntakeTargets(db, value.actors, roots).filter(({ folder }) => vr || !isVrLibraryPath(folder)) };
  }

  function sourceMigration(source, code, stat) {
    if (!code) return null;
    const rows = database().prepare(`SELECT j.id,j.state,j.owner,j.updated_at,j.plan_json,j.result_json,q.job_id AS queued
      FROM media_intake_jobs j LEFT JOIN media_intake_queue q ON q.job_id=j.id
      WHERE json_extract(j.plan_json,'$.code')=? COLLATE NOCASE
      AND json_extract(j.plan_json,'$.action') IN ('replace','keep','new')
      ORDER BY j.updated_at DESC`).all(code);
    const key = pathKey(source);
    let sourceVersion = signature(stat), latest = null;
    for (const row of rows) {
      const plan = JSON.parse(row.plan_json);
      const part = plan.files.find((item) => item.type === "video" && item.source && pathKey(item.source) === key);
      const expected = part?.sourceSignature || (pathKey(plan.source) === key ? plan.sourceSignature
        : plan.files[0]?.concat?.find((part) => pathKey(part.path) === key)?.signature);
      if (!expected || sourceVersion && !same(sourceVersion, expected)) continue;
      // A missing source can fall back within the last recorded file identity.
      sourceVersion ??= expected;
      const result = JSON.parse(row.result_json);
      const plannedTarget = result && (part?.target || result.target);
      const targets = [plannedTarget];
      if (plan.markFavorite && part?.target && result?.target) {
        const finalPart = path.join(path.dirname(result.target), path.basename(part.target));
        if (pathKey(finalPart) !== pathKey(plannedTarget)) targets.unshift(finalPart);
      }
      const staged = part?.staged || plan.files[0]?.staged;
      const target = staged && targets.find((file) => {
        if (!file) return false;
        try {
          return same(signature(regular(checkedPath(file, targetRoots))), staged);
        }
        catch { /* The recorded target can be offline, moved, or changed. */ }
        return false;
      });
      const state = row.queued ? "queued" : row.state === "working" && !ownerAlive(row.owner, row.updated_at) ? "interrupted" : row.state;
      const receipt = { jobId: row.id, state, target: target || "" };
      if (target || stat) return receipt;
      latest ??= receipt;
    }
    return latest;
  }

  async function compare(input = {}, { signal } = {}) {
    signal?.throwIfAborted();
    const { phase } = input;
    const indexOnly = phase === "index", libraryOnly = phase === "library";
    if (phase !== undefined && !indexOnly && !libraryOnly && phase !== "source") throw intakeError("对照读取阶段无效", 400);
    const sourcePath = incomingPath(input.path);
    if (!libraryOnly && !lstat(sourcePath)) {
      const migration = sourceMigration(sourcePath, intakeCode(sourcePath, input.code), null);
      if (migration?.target) throw intakeError(`源视频已从原路径移除，已核实迁移目标：${migration.target}`, 409);
      throw intakeError("源视频不在原路径，未核实迁移目标。请检查文件是否已移动或改名。", 404);
    }
    const source = indexOnly || libraryOnly ? sourcePath : incoming(sourcePath);
    const bundle = indexOnly || libraryOnly ? null : await selectedPackage(input, source, {
      ignoreTemporaryFile: isActiveSubtitleTemporary, allowLoose: !input.subtitleMode
    });
    signal?.throwIfAborted();
    const sourceFolder = bundle?.folder || (indexOnly && typeof input.packageFolder === "string"
      && inside(source, input.packageFolder) ? input.packageFolder : "");
    const directoryName = path.basename(sourceFolder);
    const indexDetails = indexOnly ? fileDetails(source, null, directoryName) : null;
    const staleDraftCode = indexDetails && input.draftCodeSignature !== undefined && !same(input.draftCodeSignature, indexDetails.signature);
    const code = intakeCode(source, (staleDraftCode ? "" : input.code) || bundle?.code);
    const db = database();
    const catalog = catalogForIntake(db, code);
    const meta = currentMetadata(code, catalog);
    const actors = () => meta && !catalog.videos.length ? intakeMetadataResult(db, source, meta).actors : [];
    const sourceDetails = indexDetails ?? (libraryOnly ? null : fileDetails(source, await probe(source), directoryName));
    signal?.throwIfAborted();
    if (!indexOnly && !libraryOnly) {
      const sides = bundle ? packageSubtitles(bundle).filter((item) => item.video === 0) : subtitleFiles(source, { exclusive: true });
      sourceDetails.subtitles = sides.map(({ file }) => path.basename(file));
      sourceDetails.migration = sourceMigration(source, code, regular(source));
    }
    if (phase === "source") return { source: sourceDetails, package: packageSummary(bundle), metadata: meta, actors: actors() };
    const candidates = catalog.videos.slice(0, 40);
    const groups = intakeLibraryPartGroups(catalog.videos);
    const indexedFiles = candidates.map((row) => ({ id: Number(row.id), workId: row.work.id, title: row.work.title, name: row.name,
      path: row.file_path, folder: row.folder, size: row.size, a: hasLocalWorkMarkerPrefix(path.basename(row.folder || "")),
      partIds: groups.get(Number(row.id)) }));
    const moreFiles = catalog.videos.length > indexedFiles.length;
    if (indexOnly) {
      const subtitleCodeConfirmation = input.confirmSubtitleCode === true && !staleDraftCode && input.code && code && !isWesternPath(source)
        ? confirmSubtitleCode(incoming(source), code, sourceDetails.signature) : undefined;
      return { code, source: { ...sourceDetails, probePending: true }, works: catalog.works,
        files: indexedFiles.map((file) => ({ ...file, probePending: true })), moreFiles, metadata: meta, actors: [], subtitleCodeConfirmation };
    }
    const files = [];
    // Bounded batches avoid opening a stack of remote media simultaneously.
    for (let index = 0; index < indexedFiles.length; index += 4) {
      checkOpen();
      signal?.throwIfAborted();
      files.push(...await Promise.all(indexedFiles.slice(index, index + 4).map(async (base) => {
        const unavailable = (missing = false) => {
          let personRelink;
          try { personRelink = findIntakePersonRelink(db, base, targetRoots); }
          catch { /* An unreadable or already indexed location cannot be suggested safely. */ }
          return { ...base, available: false, ...(missing ? { missing: true } : {}),
            ...(personRelink ? { personRelink } : {}), labels: [], probe: null };
        };
        try {
          const file = checkedPath(base.path, targetRoots);
          if (!libraryVideoStat(file)) return unavailable(true);
          const measured = await probe(file);
          const details = fileDetails(file, measured, path.basename(base.folder || ""));
          let subtitles = [];
          try { subtitles = subtitleFiles(file, { exclusive: true }).map((sidecar) => path.basename(sidecar.file)); }
          catch { /* A directory listing failure does not invalidate the video. */ }
          return { ...base, ...details, subtitles, folder: base.folder, marks: filenameFlags(file), protected4k: is4kOrHigher(measured), available: true };
        } catch { return unavailable(); }
      })));
    }
    const triples = intakeVrTriples(catalog.videos, groups);
    if (triples.length && !input.looseParts && !(bundle?.videos.length > 1) && !intakeVideoPart(path.parse(source).name, code)) {
      // The web client requests source and library details independently.
      // probe() shares the same signature-keyed promise between these reads.
      let duration = sourceDetails?.probe?.duration;
      if (libraryOnly) {
        try { duration = (await probe(incoming(source)))?.duration; }
        catch { /* Without a verified source the normal ambiguity guard remains in force. */ }
      }
      signal?.throwIfAborted();
      for (const ids of triples) {
        const parts = ids.map((id) => files.find((file) => file.id === id));
        if (!matchesVrTripleDuration(duration, parts.map((part) => part?.probe?.duration))) continue;
        for (const part of parts) part.partIds = ids;
        const third = parts[2];
        third.labels = third.labels.filter((label) => label !== "中字");
        third.marks = { ...third.marks, subtitled: false, embeddedChinese: false };
      }
    }
    if (libraryOnly) return { files, moreFiles };
    return { code, source: sourceDetails, package: packageSummary(bundle), works: catalog.works, files, moreFiles, metadata: meta, actors: actors() };
  }

  async function readRemoteMetadata(code, key, detailUrl, read = fetchMetadata) {
    try {
      const raw = await read(code, detailUrl);
      if (raw?.accessBlocked === "login") {
        throw intakeError(detailUrl ? "这个详情页需要 JavDB 登录，后台会话当前不可用"
          : "JavDB 把后台搜索跳到了登录页，可以尝试粘贴详情页网址读取", 502);
      }
      if (raw?.accessBlocked === "blocked") throw intakeError("JavDB 限制了后台访问，请稍后重试", 502);
      if (detailUrl) {
        const status = raw?.upstreamStatus;
        if (Number.isInteger(status) && status >= 400 && status <= 599) {
          throw intakeError(`JavDB 详情页返回 HTTP ${status}，请确认网址或稍后重试`, 502);
        }
        const resolvedUrl = intakeDetailUrl(raw?.detailUrl);
        if (!raw?.code || !resolvedUrl) throw intakeError("详情页未读到作品番号，请检查网址或 115Chrome 登录状态", 422);
        if (workCodeKey(raw.code) !== key) throw intakeError(`详情页的番号与 ${code} 不一致`, 409);
        raw.detailUrl = resolvedUrl;
      } else if (!raw || workCodeKey(raw.code) !== key) {
        throw intakeError("115Chrome／JavDB 没有查到相同番号，可以粘贴详情页网址读取", 404);
      }
      const value = cleanIntakeMetadata(raw, "115Chrome / JavDB");
      if (!value.title || !value.actors.length) throw intakeError("查到了番号，但缺少标题或演员，暂无法自动归档");
      return value;
    } catch (error) {
      if (error.statusCode) throw error;
      if (detailUrl) throw intakeError("无法读取 JavDB 详情页，请检查网址、代理或 115Chrome 登录状态", 502);
      throw intakeError("115Chrome／JavDB 查询失败。请检查 115 登录、代理或浏览器配置后重试", 502);
    }
  }

  async function findIntakeMetadata(code, detailUrl, read) {
    const key = workCodeKey(code);
    const value = await readRemoteMetadata(code, key, detailUrl, read).catch(async (error) => {
      if (detailUrl || !findLocalMetadata) throw error;
      const raw = await findLocalMetadata(code).catch(() => null);
      if (!raw || workCodeKey(raw.code) !== key) throw error;
      const value = cleanIntakeMetadata(raw, "LTX 本地目录");
      if (!value.title || !value.actors.length) throw error;
      return value;
    });
    bounded(metadata, key, { value, expiresAt: Date.now() + 30 * 60_000 }, 120);
    return value;
  }

  async function lookupMetadata(input = {}) {
    const source = incoming(input.path);
    const code = intakeCode(source, input.code);
    if (!code) throw intakeError("请先填写番号", 400);
    const detailUrl = intakeDetailUrl(input.detailUrl);
    if (input.detailUrl !== undefined && !detailUrl) throw intakeError("请粘贴 JavDB 作品详情页网址（javdb.com/v/…）", 400);
    const key = workCodeKey(code);
    if (metadataBatch) throw intakeError("115Chrome 正在批量查询资料，请稍后重试");
    if (metadataLookup) {
      if (metadataLookup.key === key && metadataLookup.detailUrl === detailUrl) {
        return intakeMetadataResult(database(), source, await metadataLookup.promise);
      }
      throw intakeError("115Chrome 正在读取资料，请稍后重试");
    }
    const promise = findIntakeMetadata(code, detailUrl).finally(() => {
      metadataLookup = undefined;
    });
    metadataLookup = { key, detailUrl, promise };
    return intakeMetadataResult(database(), source, await promise);
  }

  async function lookupMetadataBatch({ items } = {}) {
    if (!Array.isArray(items) || !items.length || items.length > 120) throw intakeError("请选择 1 到 120 项待核对视频", 400);
    if (metadataLookup || metadataBatch) throw intakeError("115Chrome 正在读取资料，请稍后重试");
    if (!fetchMetadataBatch) throw intakeError("批量查询资料当前不可用", 503);
    const requests = new Map(), results = [];
    const db = database();
    for (const item of items) {
      try {
        const source = incoming(item?.path);
        const code = intakeCode(source, item?.code);
        if (!code) throw intakeError("请先确认番号", 400);
        const key = workCodeKey(code);
        if (!requests.has(key)) requests.set(key, { code, sources: [] });
        requests.get(key).sources.push(source);
      } catch (error) {
        results.push({ path: typeof item?.path === "string" ? item.path : "", error: error.statusCode ? error.message : "无法读取待核对视频" });
      }
    }
    function addResults({ code, sources }, value, error) {
      for (const source of sources) {
        try {
          if (error) throw error;
          results.push({ path: source, code, ...intakeMetadataResult(db, source, value) });
        } catch (failure) {
          results.push({ path: source, code, error: failure.statusCode ? failure.message : "查询资料失败，请重试" });
        }
      }
    }
    const missing = [];
    for (const request of requests.values()) {
      const { code } = request;
      const value = currentMetadata(code, catalogForIntake(db, code));
      if (value) addResults(request, value);
      else missing.push(request);
    }
    if (!missing.length) return { results };
    const controller = new AbortController();
    metadataBatch = controller;
    try {
      const fromBrowser = await fetchMetadataBatch(missing.map(({ code }) => code), { signal: controller.signal }).catch(() => new Map());
      const read = (code) => {
        if (!fromBrowser.has(code)) throw new Error("Browser lookup did not return this code");
        return fromBrowser.get(code);
      };
      for (const request of missing) {
        checkOpen();
        try { addResults(request, await findIntakeMetadata(request.code, "", read)); }
        catch (error) { addResults(request, null, error); }
      }
      return { results };
    } finally {
      metadataBatch = undefined;
    }
  }

  function decodeJob(row) {
    const plan = JSON.parse(row.plan_json);
    const result = row.result_json ? JSON.parse(row.result_json) : null;
    // Project on read. Only the next successful claim persists the flag.
    if (isLegacyDiscardAwaitingRefresh(row, plan, result)) plan.cleaned = true;
    return { id: row.id, state: row.state, owner: row.owner, plan, result,
      error: row.error, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  function readJob(id) {
    if (!JOB_ID.test(String(id))) throw intakeError("迁移记录不存在", 404);
    const row = database().prepare("SELECT * FROM media_intake_jobs WHERE id=?").get(id);
    if (!row) throw intakeError("迁移记录不存在", 404);
    return decodeJob(row);
  }

  function jobDetail(id, { cancelReceipt = false } = {}) {
    if (!cancelReceipt) return present(readJob(id));
    if (!JOB_ID.test(String(id))) throw intakeError("迁移记录不存在", 404);
    const row = database().prepare(`SELECT job.*, receipt.receipt_json
      FROM (SELECT ? AS id) AS requested
      LEFT JOIN media_intake_jobs AS job ON job.id=requested.id
      LEFT JOIN media_intake_cancel_receipts AS receipt ON receipt.job_id=requested.id`).get(id);
    if (row.receipt_json) return JSON.parse(row.receipt_json);
    if (!row.id) throw intakeError("迁移记录不存在", 404);
    return present(decodeJob(row));
  }

  function readQueue(db = database()) {
    const volumes = new Map();
    return db.prepare(`SELECT j.id,j.plan_json FROM media_intake_queue q JOIN media_intake_jobs j ON j.id=q.job_id
      ORDER BY q.sequence`).all().map(({ id, plan_json }) => {
      const plan = JSON.parse(plan_json);
      return { id, disk: usesVolumeQueue(plan) ? withShareVolume(plan.disk, volumes) : null };
    });
  }

  function present(job, waiting = readQueue()) {
    const { plan } = job;
    const files = plan.files ?? [];
    const index = waiting.findIndex((entry) => entry.id === job.id);
    const position = index < 0 ? 0 : waiting.slice(0, index).filter((entry) => sameDisk(entry.disk, waiting[index].disk)).length + 1;
    const running = active.get(job.id);
    const live = position > 0 || Boolean(running) || ownerAlive(job.owner, job.updatedAt);
    const cancelling = Boolean(running?.cancellation);
    const canCancel = Boolean(running?.controller && !cancelling && !completions.has(job.id)
      && !["publish", "cleanup"].includes(running.progress.phase));
    const canRemove = ["prepared", "working", "blocked"].includes(job.state) && (!live || position > 0 || canCancel);
    const originals = oldFiles(plan);
    return { id: job.id, state: position ? "queued" : job.state === "working" && !live ? "interrupted" : job.state,
      libraryRefresh: pendingLibraryRefresh(job) ? { state: "pending", pending: true }
        : plan.libraryRefreshed ? { state: "current", pending: false } : undefined,
      favoritePending: job.state === "committed" && plan.libraryRefreshed && plan.markFavorite ? true : undefined,
      copyRetryQueued: position > 0 && Boolean(plan.copyRetryAt),
      active: live, position, cancelling, canCancel, canRemove, progress: progressView(running?.progress), targetVolume: volumeLabel(plan.folder), action: plan.action, code: plan.code, source: plan.source, old: plan.old?.path || "",
      target: job.result?.target || files[0]?.target || "", tags: plan.tags, result: job.result,
      oldPaths: plan.action === "replace" ? originals.map((old) => old.path) : undefined,
      workId: plan.action === "discardLibraryVideo" ? String(plan.workId) : undefined,
      missingSource: plan.missingSource || undefined,
      replaces4k: originals.some((old) => old.quality4k), oldQualityUnknown: originals.some((old) => old.qualityUnknown),
      items: files.map((file) => ({ source: file.source, target: file.target, retainedSubtitle: file.retainedSubtitle })), package: packageSummary(plan.bundle || plan.looseParts),
      subtitleConflicts: plan.subtitleConflicts?.map(({ source, target, backup }) => ({
        source, target, disposition: backup ? "preserved" : "deduplicated", ...(backup ? { backup } : {})
      })),
      discardSubtitles: plan.action === "discard"
        ? (plan.bundle ? packageSubtitles(plan.bundle).map(({ file }) => file) : plan.discardSubtitles?.map(({ source }) => source)) : undefined,
      libraryRemoval: plan.libraryRemoval ? { folder: plan.folder, videos: plan.libraryRemoval.videos, files: plan.libraryRemoval.files,
        ...(plan.libraryRemoval.mode === "files" ? { mode: "files",
          paths: plan.libraryRemoval.targets.map(item => item.original),
          sourceCompanions: plan.libraryRemoval.incoming.slice(1).map(item => item.original) } : {}) } : null,
      discardLtx: plan.action === "discard" ? plan.discardDecision?.ltx ?? sourceIsLtx(plan.source, plan.bundle?.folder) : undefined,
      discardReasons: plan.discardDecision?.reasons,
      createdAt: job.createdAt, updatedAt: job.updatedAt, error: job.error };
  }

  function blockedJobs(page) {
    // A failed attempt may leave staging files, or fail before it touches a file.
    // A failed reclaim can retain a dead owner's ID. Exclude queued retries,
    // which already have a live queue row, regardless of their previous owner.
    const db = database();
    const where = `FROM media_intake_jobs j WHERE state='blocked'
      AND NOT EXISTS (SELECT 1 FROM media_intake_queue q WHERE q.job_id=j.id)`;
    const { total } = db.prepare(`SELECT count(*) AS total ${where}`).get();
    const pages = Math.max(1, Math.ceil(total / BLOCKED_PAGE_SIZE));
    const current = Math.min(pages, Math.max(1, Math.trunc(Number(page)) || 1));
    const records = db.prepare(`SELECT id,error,updated_at AS updatedAt,
      json_extract(plan_json,'$.code') AS code, json_extract(plan_json,'$.action') AS action,
      json_extract(plan_json,'$.source') AS source, json_type(plan_json,'$.bundle')='object' AS package
      ${where} ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?`).all(BLOCKED_PAGE_SIZE, (current - 1) * BLOCKED_PAGE_SIZE);
    return { page: current, pages, total, records };
  }

  function discardStats({ reason = "", ltxOnly = false, page = 1 } = {}) {
    if (reason && reason !== "unrecorded" && !Object.hasOwn(DISCARD_REASONS, reason)) throw intakeError("未知丢弃原因", 400);
    const rows = database().prepare(`SELECT updated_at AS completedAt, json_extract(plan_json,'$.code') AS code,
        json_extract(plan_json,'$.source') AS source, json_extract(plan_json,'$.bundle.folder') AS folder,
        json_extract(plan_json,'$.discardDecision') AS decision
      FROM media_intake_jobs WHERE state='completed' AND json_extract(plan_json,'$.action')='discard'
      ORDER BY updated_at DESC, id DESC`).all().map(({ decision: stored, ...row }) => {
      const decision = stored && JSON.parse(stored);
      return { ...row, reasons: decision?.reasons || [], ltx: decision?.ltx ?? sourceIsLtx(row.source, row.folder), inferred: !decision };
    });
    const ltxCount = rows.filter((row) => row.ltx).length;
    const scope = ltxOnly ? rows.filter((row) => row.ltx) : rows;
    const counts = Object.fromEntries(Object.keys(DISCARD_REASONS).map((key) => [key, 0]));
    let unrecorded = 0;
    for (const row of scope) {
      if (!row.reasons.length) unrecorded += 1;
      for (const key of row.reasons) if (Object.hasOwn(counts, key)) counts[key] += 1;
    }
    const filtered = !reason ? scope : scope.filter((row) => reason === "unrecorded" ? !row.reasons.length : row.reasons.includes(reason));
    const pages = Math.max(1, Math.ceil(filtered.length / DISCARD_PAGE_SIZE));
    const current = Math.min(pages, Math.max(1, Math.trunc(Number(page)) || 1));
    return { total: rows.length, ltxCount, counts, unrecorded, matched: filtered.length, page: current, pages,
      records: filtered.slice((current - 1) * DISCARD_PAGE_SIZE, current * DISCARD_PAGE_SIZE) };
  }

  function setPhase(progress, phase) {
    if (progress.phase === phase) return;
    progress.phase = phase;
    progress.phaseStart = Date.now();
    progress.phaseBytes = 0;
  }

  function progressView(progress) {
    if (!progress) return null;
    const { phase, copied, verified, total, phaseStart, phaseBytes } = progress;
    const elapsed = (Date.now() - phaseStart) / 1000;
    const rate = elapsed >= 1 ? phaseBytes / elapsed : 0;
    const remaining = 2 * total - copied - verified;
    return { phase, copied, verified, total, rate, percent: total ? Math.min(100, (copied + verified) / (2 * total) * 100) : null,
      eta: rate && remaining > 0 ? remaining / rate : null };
  }

  function sharesSourceIdentity(plan, other) {
    const reported = plan.sourceSignature?.slice(0, 2);
    if (!reported?.[1] || !same(reported, other.sourceSignature?.slice(0, 2))) return false;
    if (reported.every(Number.isSafeInteger)) return true;
    // Some NTFS file IDs differ only in bits that the Number stat loses.
    // Separate the plans only if both paths still prove their identity.
    const exactStat = (file) => {
      const roots = targetRoots.some(root => inside(file, root)) ? targetRoots : sourcePathRoots(file);
      return fs.lstatSync(checkedPath(file, roots), { bigint: true });
    };
    try {
      const current = exactStat(plan.source);
      const pending = exactStat(other.source);
      if (!current.isFile() || !pending.isFile()
          || !same(reported, [Number(current.dev), Number(current.ino)])
          || !same(reported, [Number(pending.dev), Number(pending.ino)])) return true;
      return current.dev === pending.dev && current.ino === pending.ino;
    } catch {
      return true;
    }
  }

  function hasConfirmedReplacement(plan) {
    let candidates;
    for (const { type, target, staged } of plan.files) {
      if (type !== "video" || !Array.isArray(staged)) continue;
      let file, current;
      try {
        file = checkedPath(target, targetRoots);
        current = signature(regular(file));
      } catch { continue; }
      if (same(current, staged)) continue;
      // A disk change is not enough. Follow completed replacements at this
      // path until their staged identity matches the actual published file.
      candidates ??= database().prepare(`SELECT j.plan_json FROM media_intake_jobs j
        WHERE j.state='completed' AND j.result_json IS NOT NULL AND json_extract(j.plan_json,'$.action')='replace'
        AND EXISTS (SELECT 1 FROM json_each(j.plan_json,'$.files') AS item
          WHERE lower(replace(json_extract(item.value,'$.target'),char(92),'/'))=lower(?))`);
      const key = pathKey(file);
      const replacements = new Map();
      for (const { plan_json } of candidates.all(file.replaceAll("\\", "/"))) {
        const successor = JSON.parse(plan_json);
        const previous = oldFiles(successor).find((old) => old.path && pathKey(old.path) === key && Array.isArray(old.signature));
        const replacement = successor.files.find((item) => item.target && pathKey(item.target) === key && Array.isArray(item.staged));
        if (!previous || !replacement) continue;
        const from = JSON.stringify(previous.signature);
        if (!replacements.has(from)) replacements.set(from, []);
        replacements.get(from).push(replacement);
      }
      const pending = [JSON.stringify(staged)];
      const visited = new Set(pending);
      for (const previous of pending) {
        for (const replacement of replacements.get(previous) || []) {
          if (same(replacement.staged, current)) {
            try { requireStaged(file, replacement); return true; }
            catch { /* A replacement changed again or is no longer readable. */ }
          }
          const next = JSON.stringify(replacement.staged);
          if (!visited.has(next)) {
            visited.add(next);
            pending.push(next);
          }
        }
      }
    }
    return false;
  }

  function assertSeparatePlans(plan, other, waitingForCleanup = false, otherId = "") {
    const pathsFor = (value) => [value.source, ...oldFiles(value).map((old) => old.path), value.retained?.path, value.bundle?.folder,
      ...(value.libraryRemoval?.targets || []).map(item => item.original),
      ...(value.libraryRemoval?.incoming || []).map(item => item.original),
      ...(value.discardSubtitles || []).map(({ source }) => source),
      ...(value.subtitleConflicts || []).flatMap(({ source, target, backup }) => [source, target, backup]),
      ...(value.files ?? []).flatMap((item) => [item.source, item.target, ...(item.concat || []).map(({ path }) => path)])].filter(Boolean).map(pathKey);
    const paths = pathsFor(plan), otherPaths = pathsFor(other);
    const sharedPath = otherPaths.some((file) => paths.includes(file) || (plan.bundle && inside(file, pathKey(plan.bundle.folder))))
      || (other.bundle && paths.some((file) => inside(file, pathKey(other.bundle.folder)))) || sharesSourceIdentity(plan, other);
    const sharedCode = plan.action !== "discard" && other.action !== "discard" && workCodeKey(other.code) === workCodeKey(plan.code);
    if (!sharedPath && !sharedCode) return;
    const hint = otherId ? `。请在迁移记录中定位任务 ${otherId}` : "";
    if (waitingForCleanup) {
      if (hasConfirmedReplacement(other)) return;
      throw intakeError("该视频的迁移尚未收尾，请先重试原任务" + hint);
    }
    throw intakeError((sharedPath ? "这个视频已在执行队列中" : `${plan.code} 已有任务在执行队列中，等它完成后再提交`) + hint);
  }

  function assertNotPending(plan, jobId, resumeCleanup = false) {
    for (const write of subtitleWrites.values()) {
      try { assertSeparatePlans(plan, write); }
      catch { throw intakeError("该视频正在保存外挂字幕，请等字幕保存完成后重试"); }
    }
    const rows = database().prepare(`SELECT j.id,j.plan_json,j.state,j.owner,j.updated_at,q.job_id AS queued FROM media_intake_jobs j
      LEFT JOIN media_intake_queue q ON q.job_id=j.id WHERE q.job_id IS NOT NULL OR j.owner<>'' OR j.state='committed'`).all();
    for (const row of rows) {
      if (row.id === jobId) continue;
      const running = row.queued || ownerAlive(row.owner, row.updated_at);
      // Published files must stay intact through cleanup. Older committed
      // jobs may already overlap; allow their cleanup, but no new publication.
      if (!running && (resumeCleanup || row.state !== "committed")) continue;
      const other = JSON.parse(row.plan_json);
      if (running || hasPublishedFilesToClean(other)) assertSeparatePlans(plan, other, !running, row.id);
    }
  }

  function indexedSubtitleVideo(source, { allowMissing = false } = {}) {
    const rows = database().prepare(`SELECT f.id,f.work_id AS workId,f.local_work_id AS localId,w.code
      FROM local_files f JOIN works w ON w.id=f.work_id
      WHERE f.file_type='video' AND lower(replace(f.file_path,char(92),'/'))=lower(?)`).all(source.replaceAll("\\", "/"));
    if (!rows.length && allowMissing) return null;
    if (rows.length !== 1 || rows[0].localId == null) throw intakeError("未找到唯一的馆藏视频记录", 404);
    return rows[0];
  }

  function librarySubtitleVideo(source, { exactPath = false } = {}) {
    assertSubtitlePath(source);
    if (!VIDEO.test(source)) throw intakeError("请选择视频文件", 400);
    const indexed = indexedSubtitleVideo(source, { allowMissing: true });
    if (indexed) return indexed;
    const code = intakeNameCode(path.parse(source).name);
    const currentFolder = path.dirname(source);
    const currentKey = pathKey(currentFolder);
    const bindings = code ? subtitleWorkFolders(code) : [];
    let folders = bindings.filter(({ folder }) => pathKey(folder) === currentKey);
    if (!folders.length && !exactPath) {
      const parentKey = pathKey(path.dirname(currentFolder));
      const nameKey = subtitleFolderNameKey(path.basename(currentFolder));
      folders = bindings.filter((binding) => {
        if (pathKey(path.dirname(binding.folder)) !== parentKey || subtitleFolderNameKey(path.basename(binding.folder)) !== nameKey) return false;
        const moved = movedSubtitleWorkFolder(binding);
        return moved && pathKey(moved) === currentKey;
      });
    }
    if (folders.length !== 1 && !exactPath) throw intakeError("未找到唯一的馆藏视频记录", 404);
    assertUnindexed(database(), source);
    assertFinished(source);
    if (folders.length === 1) return { id: null, ...folders[0] };
    return { id: null, localId: null, workId: null, code: intakeCode(source) };
  }

  function findMissingLibrarySubtitleVideo(missing) {
    const indexed = indexedSubtitleVideo(missing);
    let folder = path.dirname(missing);
    const binding = subtitleWorkFolders(indexed.code).find(({ localId }) => localId === indexed.localId);
    const unresolved = () => intakeError("馆藏记录指向的文件已不存在，请拖入要处理的视频或粘贴完整路径");
    if (!binding || pathKey(binding.folder) !== pathKey(folder)) throw unresolved();
    if (!lstat(folder)?.isDirectory()) folder = movedSubtitleWorkFolder(binding);
    if (!folder) throw unresolved();
    const count = database().prepare("SELECT count(*) AS total FROM local_files WHERE local_work_id=? AND file_type='video'")
      .get(indexed.localId).total;
    if (count !== 1) throw unresolved();
    const key = workCodeKey(indexed.code);
    const matches = fs.readdirSync(folder, { withFileTypes: true }).filter((entry) =>
      entry.isFile() && VIDEO.test(entry.name) && workCodeKey(intakeNameCode(path.parse(entry.name).name)) === key);
    if (matches.length !== 1) throw unresolved();
    const candidate = checkedPath(path.join(folder, matches[0].name), targetRoots);
    assertUnindexed(database(), candidate);
    return candidate;
  }

  function confirmSubtitleCode(source, code, sourceSignature) {
    assertSubtitlePath(source);
    requireSame(source, sourceSignature);
    const key = pathKey(source);
    const previous = subtitleCodeConfirmations.get(key);
    if (previous?.code === code && same(previous.sourceSignature, sourceSignature)) return previous.id;
    for (const write of subtitleWrites.values()) {
      if (pathKey(write.source) === key && write.code !== code) write.controller?.abort();
    }
    const id = randomUUID();
    bounded(subtitleCodeConfirmations, key, { id, code, sourceSignature }, 512);
    return id;
  }

  function subtitleTarget(input, { allowMissingCode = false, confirmSourceCode = false } = {}) {
    assertSubtitlePath(input.path);
    const indexed = input.subtitleMode === true && typeof input.path === "string" && path.isAbsolute(input.path)
      && targetRoots.some((root) => inside(path.resolve(input.path), root));
    const source = indexed ? checkedPath(input.path, targetRoots) : incoming(input.path);
    const library = indexed ? librarySubtitleVideo(source, { exactPath: true }) : null;
    const detected = library?.code || intakeCode(source);
    const code = input.code ? intakeCode(source, input.code) : detected;
    if (!code && !allowMissingCode) throw intakeError("请先确认视频番号", 400);
    const sourceSignature = signature(regular(source));
    const canConfirmCode = library?.localId == null;
    const saved = canConfirmCode ? subtitleCodeConfirmations.get(pathKey(source)) : null;
    const current = saved && same(saved.sourceSignature, sourceSignature) ? saved : null;
    const confirmation = input.subtitleCodeConfirmation;
    const confirmed = Boolean(confirmation && current?.id === confirmation && current.code === code);
    if (confirmation && !confirmed) throw intakeError("视频或已确认的番号已改变，请重新确认番号", 409);
    if (!confirmed && !(confirmSourceCode && canConfirmCode) && detected && workCodeKey(detected) !== workCodeKey(code)) {
      throw intakeError("源视频番号与当前输入不一致，请重新核对", 422);
    }
    if (input.automatic === true && current && current.code !== code) throw intakeError("视频番号已经重新确认", 409);
    return { source, code, sourceSignature, library, confirmation, action: "subtitle", files: [],
      key: JSON.stringify([pathKey(source), workCodeKey(code), sourceSignature]) };
  }

  function requireSubtitleSource(target) {
    const { source, library, sourceSignature, code, confirmation } = target;
    const file = library ? checkedPath(source, targetRoots) : incoming(source);
    assertSubtitlePath(file);
    requireSame(file, sourceSignature);
    if (library?.localId == null) {
      const current = subtitleCodeConfirmations.get(pathKey(file));
      if ((confirmation && current?.id !== confirmation)
        || (current && same(current.sourceSignature, sourceSignature) && current.code !== code)) {
        throw intakeError("视频的已确认番号已改变，请重新确认番号", 409);
      }
    }
    if (library) {
      const current = librarySubtitleVideo(file, { exactPath: true });
      if (current.id !== library.id || current.workId !== library.workId || current.localId !== library.localId) {
        throw intakeError("馆藏索引已改变，请重新加入字幕工作台");
      }
    }
  }

  function subtitleSource(input = {}) {
    const confirmSourceCode = input.confirmSubtitleCode === true && Boolean(input.code);
    const { source, code, sourceSignature, library } = subtitleTarget(input, { allowMissingCode: true, confirmSourceCode });
    const canConfirmCode = library?.localId == null;
    const subtitleCodeConfirmation = canConfirmCode && confirmSourceCode && code
      ? confirmSubtitleCode(source, code, sourceSignature) : undefined;
    return { code, canConfirmCode, subtitleCodeConfirmation, source: { path: source, name: path.basename(source),
      subtitles: subtitleFiles(source, { exclusive: true }).map(({ file }) => path.basename(file)) } };
  }

  function subtitleChoice(target, resultId) {
    const selection = subtitleSearches.get(target.key);
    const result = selection?.expires > Date.now() && selection.results.get(resultId);
    if (!result) throw intakeError("请为当前视频重新搜索并选择字幕", 409);
    return result;
  }

  async function subtitleSearch(input = {}, { signal } = {}) {
    const target = subtitleTarget(input);
    const search = await subtitleProvider.search(target.code, { signal });
    const codeKey = workCodeKey(target.code);
    const results = search.results.filter((result) => extractIntakeCodes(result.title).some((code) => workCodeKey(code) === codeKey));
    bounded(subtitleSearches, target.key, { expires: Date.now() + 5 * 60_000,
      results: new Map(results.map((result) => [result.id, { files: new Set() }])) }, 40);
    return { results };
  }

  async function subtitleLanguageFiles(input = {}, { signal } = {}) {
    const target = subtitleTarget(input);
    const result = subtitleChoice(target, input.resultId);
    const listing = await subtitleProvider.files(input.resultId, { signal });
    const files = intakeSubtitleChoices(listing.files);
    result.files = new Set(files.map((file) => file.id));
    return { files };
  }

  function hasSourceSubtitle(source) {
    return filenameFlags(source).subtitled || subtitleFiles(source, { exclusive: true, legacy: true })
      .some(({ file }) => !/\.(?:en|eng|ja|jpn)\.(?:srt|ass|ssa|vtt)$/i.test(file));
  }

  function refreshSubtitleIndex(db, { unindexedRemoval = false } = {}) {
    clearTimeout(subtitleIndexRefreshTimer);
    subtitleIndexRefreshTimer = undefined;
    // A sidecar may have been on disk before it was ever indexed. Preserve its
    // cache invalidation without creating a receipt for a nonexistent SQL change.
    const transient = unindexedRemoval && !libraryRefreshStatus(db, SUBTITLE_REFRESH_SCOPE).pending;
    const status = transient ? undefined : refreshPendingLibrary(db, SUBTITLE_REFRESH_SCOPE, onIndexChanged);
    const failed = transient ? !tryRefreshLibrary(onIndexChanged) : status.pending;
    if (failed && !closing) {
      subtitleIndexRefreshTimer = setTimeout(() => {
        subtitleIndexRefreshTimer = undefined;
        if (closing) return;
        if (transient) tryRefreshLibrary(onIndexChanged);
        else refreshPendingLibrary(db, SUBTITLE_REFRESH_SCOPE, onIndexChanged, status.revision);
      }, SUBTITLE_INDEX_RETRY_MS).unref();
    }
    return status;
  }

  function saveSubtitleIndex(library, file, reference) {
    const db = database();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (indexIntakeSubtitle(db, library, file, relativeFromRoot)) {
        markLibraryRefresh(db, SUBTITLE_REFRESH_SCOPE, reference);
      }
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
    // Replaying identical bytes may retry an outstanding refresh, never create another revision.
    return refreshSubtitleIndex(db);
  }

  function retrySubtitleRefresh(input) {
    checkOpen();
    if (!Number.isSafeInteger(input?.revision) || input.revision <= 0 || Object.keys(input).length !== 1 || !Object.hasOwn(input, "revision")) {
      throw intakeError("仅可提交正整数的字幕刷新版本号", 400);
    }
    return { libraryRefresh: subtitleRefresh.retry(input.revision) };
  }

  async function saveSourceSubtitle(target, file, signal, { automatic = false, copySource } = {}) {
    const { source, code, sourceSignature, key, library } = target;
    // Use the checked source selected in the workbench even after an online request.
    const bundle = library ? null : await selectedPackage({}, incoming(source));
    signal?.throwIfAborted();
    const language = file.languageCode || file.language || intakeSubtitleLanguage(file.name);
    const validatedBytes = validateIntakeSubtitle(file, code);
    checkOpen();
    const expectedVideoStat = fs.lstatSync(source, { bigint: true, throwIfNoEntry: false });
    requireSubtitleSource(target);
    if (!expectedVideoStat?.isFile()) throw intakeError("视频已发生变化，请重新扫描");
    assertNoIntakeConflict(database(), source, library?.workId || 0);
    const controller = library?.localId != null ? null : new AbortController();
    const write = { ...target, controller, bundle: copySource?.bundle || bundle };
    if (copySource) {
      requireSubtitleSource(copySource.video);
      requireSame(checkedPath(copySource.sidecar, sourcePathRoots(copySource.video.source)), copySource.sidecarSignature);
      assertNoIntakeConflict(database(), copySource.video.source, 0);
      write.files = [{ source: copySource.video.source }, { source: copySource.sidecar }];
    }
    assertNotPending(write);
    if (automatic && hasSourceSubtitle(source)) return { available: false, reason: "existing-subtitle" };
    subtitleWrites.set(key, write);
    try {
      const roots = library ? targetRoots : sourcePathRoots(source);
      const writeSignal = controller ? AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]) : signal;
      const result = await writeSubtitleBesideVideo({ path: source, size: sourceSignature[2] }, copySource ? file.bytes : validatedBytes,
        { language, name: file.name, roots, signal: writeSignal, expectedVideoStat,
          beforePublish: library && library.localId == null ? (target) => assertUnindexed(database(), target) : undefined,
          onTemporaryFile: (file) => { write.temporaryKey = pathKey(file); } });
      if (library) {
        requireSubtitleSource(target);
        if (library.id != null) {
          result.libraryRefresh = saveSubtitleIndex(library, checkedPath(result.path, roots), copySource ? "字幕复制" : "字幕保存");
        }
      } else if (automatic && result.created) {
        result.signature = signature(regular(checkedPath(result.path, roots)));
      }
      return result;
    } finally { subtitleWrites.delete(key); }
  }

  async function subtitleDownload(input = {}, { signal } = {}) {
    const target = subtitleTarget(input);
    if (!subtitleChoice(target, input.resultId).files.has(input.fileId)) throw intakeError("请选择当前结果中的字幕", 400);
    const file = await subtitleProvider.download(input.resultId, input.fileId, { signal });
    return saveSourceSubtitle(target, file, signal);
  }

  async function subtitleDownloadDirect(input = {}, { signal } = {}) {
    const target = subtitleTarget(input);
    const automatic = input.automatic === true;
    if (automatic && hasSourceSubtitle(target.source)) {
      return { available: false, reason: "existing-subtitle" };
    }
    const entry = await findLocalMetadata?.(target.code).catch(() => null);
    signal?.throwIfAborted();
    if (!entry?.subtitleUrl || workCodeKey(entry.code) !== workCodeKey(target.code)) {
      return { available: false, reason: "no-direct-link" };
    }
    // Automatic downloads already retry once below, after checking for a new sidecar.
    const download = () => subtitleProvider.downloadDirect(entry.subtitleUrl, { signal, retryOnTimeout: !automatic });
    try {
      let file;
      try { file = await download(); }
      catch (error) {
        if (!automatic || !error.retryable || error.code === "SUBTITLECAT_RATE_LIMIT" || error.code === "SUBTITLECAT_STOPPED"
          || unusableSubtitle.has(error.code)) throw error;
        await delay(800, undefined, { signal });
        checkOpen();
        if (hasSourceSubtitle(target.source)) return { available: false, reason: "existing-subtitle" };
        file = await download();
      }
      return await saveSourceSubtitle(target, file, signal, { automatic });
    } catch (error) {
      if (!unusableSubtitle.has(error.code)) throw error;
      const file = await findAlternativeSubtitle(target.code, entry.subtitleUrl, signal);
      if (!file) throw error;
      return saveSourceSubtitle(target, file, signal, { automatic });
    }
  }

  async function findAlternativeSubtitle(code, oldUrl, signal) {
    const codeKey = workCodeKey(code);
    const matchesCode = (name) => extractIntakeCodes(name).some((value) => workCodeKey(value) === codeKey);
    const { results } = await subtitleProvider.search(code, { signal });
    const candidates = [];
    for (const result of results.filter(({ title }) => matchesCode(title)).slice(0, 3)) {
      const { files } = await subtitleProvider.files(result.id, { signal });
      candidates.push(...files.filter((file) => matchesCode(file.name)).map((file) => ({ ...file, resultId: result.id })));
    }
    for (const candidate of intakeSubtitleChoices(candidates).slice(0, 6)) {
      try {
        const file = await subtitleProvider.download(candidate.resultId, candidate.id, { signal });
        if (file.sourceUrl === oldUrl) continue;
        validateIntakeSubtitle(file, code);
        return file;
      } catch (error) {
        if (!unusableSubtitle.has(error.code)) throw error;
      }
    }
    return null;
  }

  function subtitleImport(input = {}, { signal } = {}) {
    return saveSourceSubtitle(subtitleTarget(input), importedIntakeSubtitle(input), signal);
  }

  async function subtitleCopy(input = {}, { signal } = {}) {
    const video = subtitleTarget({ path: input.path, code: input.code, subtitleCodeConfirmation: input.subtitleCodeConfirmation });
    const { selected, oldPath, oldSignature } = targetForExisting(catalogForIntake(database(), video.code), input, "subtitle-copy");
    if (!same(video.sourceSignature, input.sourceSignature) || !same(oldSignature, input.oldSignature)) {
      throw intakeError("待迁移或馆藏视频已改变，请重新对照");
    }
    const target = subtitleTarget({ path: oldPath, code: video.code, subtitleMode: true });
    if (target.library.id !== selected.id || !same(target.sourceSignature, oldSignature)) {
      throw intakeError("馆藏视频已改变，请重新对照");
    }
    const bundle = await selectedPackage(input, video.source, { ignoreTemporaryFile: isActiveSubtitleTemporary });
    const candidates = bundle ? packageSubtitles(bundle).filter(({ video }) => video === 0) : subtitleFiles(video.source, { exclusive: true });
    const matches = candidates.filter(({ file }) => path.basename(file) === input.name && isSubtitleFile(file));
    if (matches.length !== 1) throw intakeError("未找到唯一的源字幕，请重新匹配", 404);
    const sidecar = checkedPath(matches[0].file, sourcePathRoots(video.source));
    const sidecarSignature = signature(regular(sidecar));
    const size = sidecarSignature[2];
    if (size < 1 || size > MAX_INTAKE_SUBTITLE_BYTES) throw intakeError("请选择不超过 2 MiB 的字幕文件", 422);
    const handle = await fs.promises.open(sidecar, "r");
    let bytes;
    try {
      if (!same(signature(await handle.stat()), sidecarSignature)) throw intakeError("源字幕已改变，请重新核对");
      bytes = Buffer.alloc(size);
      let position = 0;
      while (position < size) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(bytes, position, size - position, position);
        if (!bytesRead) throw intakeError("源字幕读取不完整，请重新核对");
        position += bytesRead;
      }
    } finally { await handle.close(); }
    return saveSourceSubtitle(target, { name: input.name, bytes, language: intakeSubtitleLanguage(input.name) }, signal,
      { copySource: { video, sidecar, sidecarSignature, bundle } });
  }

  async function subtitleRemove(input = {}, { signal } = {}) {
    const target = subtitleTarget(input);
    const { source, key, library } = target;
    const roots = library ? targetRoots : sourcePathRoots(source);
    const sidecar = subtitleFiles(source, { exclusive: true }).find(({ file }) => path.basename(file) === input.name);
    if (!sidecar) throw intakeError("未找到这份源视频的外挂字幕，请重新匹配", 404);
    if (!subtitleBackupRoot) throw intakeError("字幕备份目录不可用", 503);
    const file = checkedPath(sidecar.file, roots);
    const original = signature(regular(file));
    const bundle = library ? null : await selectedPackage({}, incoming(source));
    requireSubtitleSource(target);
    assertNoIntakeConflict(database(), source, library?.workId || 0);
    if (library?.localId != null) indexedMarkFile(database(), file, library.localId, "info");
    else assertUnindexed(database(), file);
    const write = { ...target, bundle, files: [{ source: file }] };
    assertNotPending(write);
    subtitleWrites.set(key, write);
    try {
      const backupDir = path.join(subtitleBackupRoot, randomUUID());
      await fs.promises.mkdir(backupDir, { recursive: true });
      const backup = path.join(backupDir, path.basename(file));
      requireSame(file, original);
      await fs.promises.copyFile(file, backup, fs.constants.COPYFILE_EXCL);
      const checksum = async (value) => {
        const digest = createHash("sha256");
        for await (const chunk of fs.createReadStream(value, { signal })) digest.update(chunk);
        return digest.digest("hex");
      };
      const [before, after] = await Promise.all([checksum(file), checksum(backup)]);
      if (before !== after) throw intakeError("字幕备份校验失败，原文件已保留");
      signal?.throwIfAborted();
      checkOpen();
      requireSubtitleSource(target);
      const result = { name: path.basename(file), backupPath: backup };
      if (library?.localId != null) {
        const db = database();
        db.exec("BEGIN IMMEDIATE");
        let removed = false, indexed;
        try {
          indexed = indexedMarkFile(db, file, library.localId, "info");
          if (indexed) {
            if (!db.prepare("DELETE FROM local_files WHERE id=?").run(indexed.id).changes) throw intakeError("字幕索引已改变，请重新核对");
            markLibraryRefresh(db, SUBTITLE_REFRESH_SCOPE, "字幕移除");
          }
          removeOwned(file, original, roots);
          removed = true;
          db.exec("COMMIT");
        } catch (error) {
          if (db.isTransaction) db.exec("ROLLBACK");
          if (removed) fs.copyFileSync(backup, file, fs.constants.COPYFILE_EXCL);
          throw error;
        }
        result.libraryRefresh = refreshSubtitleIndex(db, { unindexedRemoval: !indexed });
      } else {
        assertUnindexed(database(), file);
        removeOwned(file, original, roots);
      }
      return result;
    } finally { subtitleWrites.delete(key); }
  }

  function assertSubtitlesPlanned(plan) {
    if (!usesVolumeQueue(plan)) return;
    const planned = [...plan.files.filter((item) => item.type === "info" && item.source && !item.retainedSubtitle), ...(plan.subtitleConflicts || [])];
    const listed = new Set(planned.map(({ source }) => pathKey(source)));
    const current = new Set();
    for (const item of plan.files.filter((file) => file.type === "video")) {
      const sources = item.concat ? item.concat.map(({ path }) => path) : [item.source];
      for (const source of sources) {
        for (const { file } of subtitleFiles(source, { exclusive: true, preferLongestStem: Boolean(item.concat) })) {
          const key = pathKey(file);
          if (!listed.has(key)) throw intakeError("源视频增加了外挂字幕，请返回核对并重新提交，让字幕一起迁移");
          current.add(key);
        }
      }
    }
    if (!plan.bundle && !plan.looseParts && planned.some(({ source }) => !current.has(pathKey(source)) && lstat(source))) {
      throw intakeError("源外挂字幕的归属已改变，请重新核对");
    }
  }

  function save(job, { db = database(), releaseOwner = false } = {}) {
    job.updatedAt = stamp();
    const values = [job.state, JSON.stringify(job.plan), job.result ? JSON.stringify(job.result) : null, job.error || "", job.updatedAt, job.id];
    if (releaseOwner) {
      return db.prepare(`UPDATE media_intake_jobs SET state=?,plan_json=?,result_json=?,error=?,updated_at=?,owner=''
        WHERE id=? AND owner=?`).run(...values, owner).changes;
    } else db.prepare("UPDATE media_intake_jobs SET state=?,plan_json=?,result_json=?,error=?,updated_at=? WHERE id=?").run(...values);
  }

  function targetForExisting(catalog, input, action) {
    const selected = catalog.videos.find((row) => Number(row.id) === Number(input.oldId));
    if (!selected) throw intakeError("请选择需要对照的馆藏视频", 400);
    return targetForIndexedVideo(selected, action);
  }

  function replacementParts(catalog, source, oldPath, oldId, tripleIds) {
    assertUnambiguousVrReplacement(source);
    const groups = intakeLibraryPartGroups(catalog.videos);
    if (tripleIds?.length === 3 && tripleIds.includes(Number(oldId))) {
      const triple = intakeVrTriples(catalog.videos, groups).find((ids) => same(ids, tripleIds));
      if (triple) return { ids: triple, vrTriple: true };
    }
    assertUnambiguousVrReplacement(oldPath);
    return { ids: groups.get(Number(oldId)) };
  }

  function targetForIndexedVideo(selected, action) {
    const oldPath = checkedPath(selected.file_path, targetRoots);
    const indexedPath = checkedPath(selected.folder, targetRoots);
    const flat = pathKey(indexedPath) === pathKey(oldPath);
    const parent = intakeLibraryFolder(selected);
    if (!parent || (flat && action !== "replace" && action !== "discardBoth")) throw intakeError("视频和作品文件夹的索引不一致");
    const folder = checkedPath(parent, targetRoots);
    const stat = regular(oldPath);
    assertVideoOwner(oldPath, selected.id);
    if (stat.nlink !== 1 || stat.size !== selected.size) throw intakeError("馆藏视频的身份或索引归属已变，请先刷新馆藏");
    if (action !== "keep" && !selected.file_id) throw intakeError("馆藏视频缺少索引身份");
    return { selected, folder, flat, oldPath, oldSignature: signature(stat) };
  }

  function assertVideoOwner(file, id) {
    const owners = database().prepare("SELECT id FROM local_files WHERE lower(replace(file_path,char(92),'/'))=lower(?)").all(file.replaceAll("\\", "/"));
    if (owners.length !== 1 || owners[0].id !== id) throw intakeError("馆藏视频的身份或索引归属已变，请先刷新馆藏");
  }

  function libraryVideoStat(source) {
    const stat = lstat(checkedPath(source, targetRoots));
    if (stat) {
      if (!stat.isFile()) throw intakeError("所选路径已变成链接或其他类型，馆藏记录已保留");
      return stat;
    }
    const parent = checkedPath(path.dirname(source), targetRoots);
    let names;
    try { names = fs.readdirSync(parent); }
    catch { throw intakeError("无法读取视频所在目录，馆藏记录已保留"); }
    if (names.some((name) => pathKey(path.join(parent, name)) === pathKey(source))) {
      throw intakeError("无法确认视频是否缺失，馆藏记录已保留");
    }
    return null;
  }

  function verifyLibraryVideoDiscard(plan) {
    const { source, folder, localId, workId, bindings } = plan;
    const db = database();
    assertNoIntakeConflict(db, folder, workId);
    const local = db.prepare("SELECT work_id,local_path FROM local_works WHERE id=?").get(localId);
    if (local?.work_id !== workId || !same(identity(lstat(checkedPath(folder, targetRoots))), plan.folderIdentity)
      || pathKey(local.local_path) !== pathKey(folder)) throw intakeError("馆藏文件夹已改变，请重新选择视频");
    const rows = libraryFilesForLocal(db, localId);
    const byId = new Map(rows.map((row) => [row.id, row]));
    if (rows.length !== bindings.length || bindings.some(({ id, fileId, file }) => {
      const row = byId.get(id);
      return row?.file_id !== fileId || pathKey(row.file_path) !== pathKey(file);
    })) throw intakeError("馆藏文件列表已改变，请重新选择视频");
    assertVideoOwner(source, plan.videoRowId);
    assertFinished(source);
    if (!bindings.some(({ file }) => {
      if (pathKey(file) === pathKey(source)) return false;
      try { return regular(checkedPath(file, targetRoots)).size > 0; }
      catch { return false; }
    })) throw intakeError("作品必须至少保留一份可读取的馆藏视频");
  }

  function prepareLibraryVideoDiscard(input, receipt) {
    if (!resolveWork) throw intakeError("单文件删除不可用", 503);
    const work = resolveWork(input.workId);
    const video = work?.videos?.find((item) => String(item.id) === input.videoId);
    const source = checkedPath(input.path, targetRoots);
    if (!video || typeof input.modifiedAt !== "string" || (video.modifiedAt || "") !== input.modifiedAt
      || !Number.isSafeInteger(input.size) || video.size !== input.size || pathKey(video.path) !== pathKey(source)) {
      throw intakeError("所选馆藏视频已改变，请重新选择");
    }
    const stat = libraryVideoStat(source);
    if (stat) {
      const indexedMtime = video.modifiedAt ? Date.parse(video.modifiedAt) : stat.mtimeMs;
      if (stat.nlink !== 1 || stat.size !== video.size || !(Math.abs(stat.mtimeMs - indexedMtime) < 2)) {
        throw intakeError("馆藏视频的身份或大小已改变，请先刷新馆藏");
      }
    }
    const { id: videoRowId, workId, localId, code } = indexedSubtitleVideo(source);
    if (String(workId) !== String(work.id)) throw intakeError("视频已不属于所选作品");
    const db = database();
    const local = db.prepare("SELECT local_path FROM local_works WHERE id=? AND work_id=?").get(localId, workId);
    if (!local) throw intakeError("未找到馆藏目录");
    const folder = checkedPath(local.local_path, targetRoots);
    if (!inside(source, folder) || pathKey(source) === pathKey(folder)) throw intakeError("视频不在登记的馆藏目录内");
    const indexed = new Map(libraryFilesForLocal(db, localId).map((row) => [pathKey(row.file_path), row]));
    const bindings = work.videos.map((item) => {
      const row = indexed.get(pathKey(item.path));
      if (!row?.file_id || !item.id) throw intakeError("馆藏文件缺少索引身份，请先刷新馆藏");
      return { id: row.id, fileId: row.file_id, file: row.file_path, publicId: String(item.id) };
    });
    const id = randomUUID();
    const plan = { action: "discardLibraryVideo", source, sourceSignature: signature(stat), missingSource: !stat, videoRowId, workId, localId, code,
      folder, folderIdentity: identity(lstat(folder)), bindings, files: [], tags: {},
      sourceTrash: path.join(path.dirname(source), `.fh-${id}.discard`) };
    verifyLibraryVideoDiscard(plan);
    return registerPlan(id, plan, stamp(), receipt);
  }

  async function planSubtitleConflict(db, plan, subtitle, target, jobId) {
    if (plan.action !== "replace") throw intakeError("目标有同名字幕，请先核对字幕再迁移");
    const owners = oldFiles(plan).filter(({ path: file }) => pathKey(path.dirname(file)) === pathKey(path.dirname(target))
      && subtitleSuffix(path.basename(target), path.basename(file), true));
    if (owners.length !== 1) throw intakeError("目标有同名字幕，请先核对字幕再迁移");
    assertSubtitleConflictUnshared(plan, target);
    const row = indexedMarkFile(db, target, plan.localId, "info");
    const previous = regular(target);
    if (previous.nlink !== 1) throw intakeError("馆藏字幕已有多个硬链接，请先核对归属");
    const sourceSignature = subtitle.signature || signature(regular(subtitle.file));
    const targetSignature = signature(previous);
    const conflict = { source: subtitle.file, target, sourceSignature, targetSignature, indexId: row?.id ?? null, fileId: row?.file_id ?? null };
    if (await sameIntakeFileContent(conflict.source, target, { leftSignature: sourceSignature, rightSignature: targetSignature })) return conflict;
    const earlier = plan.subtitleConflicts || [];
    const reserved = new Set(earlier.filter((item) => item.backup).map((item) => pathKey(item.backup)));
    const pathTooLong = (file) => process.platform === "win32" && (file.length >= 260 || path.basename(file).length > 255);
    const compact = path.join(plan.folder, `.fh-${jobId.slice(0, 8)}-sub${earlier.length + 1}`);
    for (let index = 1; index <= 100; index++) {
      const suffix = `.library-backup${index === 1 ? "" : `.${index}`}`;
      const readable = target + suffix;
      const backup = checkedPath(pathTooLong(readable) ? compact + suffix : readable, targetRoots);
      if (pathTooLong(backup)) throw intakeError("备份馆藏字幕的路径过长，请先缩短作品文件夹名");
      if (lstat(backup) || reserved.has(pathKey(backup))) continue;
      assertUnindexed(db, backup);
      return { ...conflict, backup };
    }
    throw intakeError("馆藏字幕的备份名已用完，请先核对已有备份");
  }

  function assertSubtitleConflictUnshared(plan, target) {
    const replaced = new Set(oldFiles(plan).map((old) => pathKey(old.path)));
    if (fs.readdirSync(plan.folder).some((name) => VIDEO.test(name) && subtitleSuffix(path.basename(target), name, true)
      && !replaced.has(pathKey(path.join(plan.folder, name))))) {
      throw intakeError("目标同名字幕仍有其他馆藏视频使用，请先核对字幕");
    }
  }

  async function prepareWithReceipt(input = {}, { accountId } = {}) {
    if (input.idempotencyKey === undefined) return prepare(input);
    const { idempotencyKey: key, ...request } = input;
    const reference = prepareReceiptReference(key, accountId);
    const body = JSON.stringify(request, (_name, value) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((name) => [name, value[name]])) : value);
    const receipt = { ...reference, hash: createHash("sha256").update(body).digest("hex") };
    let accepted = preparedJobId(database(), receipt);
    if (accepted) return presentPreparedJob(accepted);
    try { return await prepare(request, receipt); }
    catch (error) {
      // Another prepare may have registered while this request inspected the files.
      accepted = preparedJobId(database(), receipt);
      if (accepted) return presentPreparedJob(accepted);
      throw error;
    }
  }

  async function prepare(input, receipt) {
    const action = input.action;
    if (!ACTIONS.has(action)) throw intakeError("请选择处理方式", 400);
    if (action === "discardLibraryVideo") return prepareLibraryVideoDiscard(input, receipt);
    if (action === "mark") return prepareMark(input, receipt);
    const source = incoming(input.path);
    const sourceStat = regular(source);
    if (sourceStat.nlink !== 1) throw intakeError("源文件已有多个硬链接，请先核对归属");
    const bundle = await selectedPackage(input, source, { allowLoose: true });
    if (!bundle && (input.packageFingerprint || input.packageMediaFingerprint)) throw intakeError("源视频分段已改变，请重新拖入核对");
    const code = intakeCode(source, input.code || bundle?.code);
    if (input.sourceSignature && !same(signature(sourceStat), input.sourceSignature)) throw intakeError("视频已改变，请重新对照后确认");
    const id = randomUUID(), createdAt = stamp();
    const plan = { action, source, sourceSignature: signature(sourceStat), code, files: [], tags: {} };
    if (bundle) {
      if (bundle.loose && !usesVolumeQueue(plan)) throw intakeError("散放分段可整组迁移，丢弃请核对各个源文件");
      if (bundle.loose && !input.packageFingerprint && !input.packageMediaFingerprint) throw intakeError("请重新匹配并核对源视频分段");
      if (!input.packageFingerprint && (!usesVolumeQueue(plan) || input.supportsPackageConfirmation !== true)) {
        throw intakeError("此视频属于下载包，请重新匹配并确认整个文件夹");
      }
      const mediaOnly = Boolean(usesVolumeQueue(plan) && input.packageMediaFingerprint);
      const expected = mediaOnly ? input.packageMediaFingerprint : input.packageFingerprint;
      if (expected && !matchesIntakePackageFingerprint(bundle, expected, { mediaOnly, source, subtitle: input.automaticSubtitle })) {
        if (bundle.loose) throw intakeError("源视频分段或字幕已改变，请重新核对整组");
        throw intakeError(mediaOnly ? "下载包的正片或字幕已改变，请重新核对" : "下载包内容已改变，请重新对照后确认");
      }
      if (bundle.loose) plan.looseParts = bundle;
      else {
        assertPackageUnindexed(database(), bundle.folder);
        bundle.quarantine = checkedPath(path.join(path.dirname(bundle.folder), `.fh-${id}.discard`), incomingRoots);
        plan.bundle = bundle;
      }
    }
    if (action === "discard" && !bundle) {
      const roots = sourcePathRoots(source);
      plan.discardSubtitles = subtitleFiles(source, { exclusive: true }).map(({ file }) => {
        const sidecar = checkedPath(file, roots);
        assertUnindexed(database(), sidecar);
        return { source: sidecar, signature: signature(regular(sidecar)) };
      });
    }
    if (action === "discardBoth") {
      const { selected, folder, flat, oldPath, oldSignature } = targetForExisting(catalogForIntake(database(), code), input, action);
      if (!same(plan.sourceSignature, input.sourceSignature) || !same(oldSignature, input.oldSignature)) {
        throw intakeError("待迁移或馆藏视频已改变，请重新对照");
      }
      Object.assign(plan, { folder, localId: Number(selected.local_work_id), workId: Number(selected.work.id),
        old: { id: Number(selected.id), path: oldPath, fileId: selected.file_id, signature: oldSignature } });
      if (flat) plan.flatVideo = true;
      const manifest = requiresFileRemoval(plan) ? null : snapshotIntakeDirectory(folder, targetRoots, "馆藏目录");
      const files = manifest?.entries.filter((item) => !item.directory);
      // A second work can already be on disk before the next library scan.
      const otherVideo = files?.some(({ relative }) => (VIDEO.test(relative) || EXISTING_LIBRARY_VIDEO.test(relative))
        && pathKey(path.join(folder, relative)) !== pathKey(oldPath)
        && workCodeKey(intakeNameCode(path.basename(relative))) !== workCodeKey(code));
      if (!manifest || otherVideo) {
        plan.libraryRemoval = sharedRemovalSnapshot(database(), plan, id, targetRoots, sourcePathRoots(source));
      } else {
        plan.libraryRemoval = { ...manifest, folder, label: "馆藏目录",
          quarantine: path.join(path.dirname(folder), `.fh-${id}.discard`),
          videos: files.filter((item) => VIDEO.test(item.relative)).length, files: files.length };
        if (!bundle) plan.sourceTrash = path.join(path.dirname(source), `.fh-${id}.discard`);
      }
      return registerPlan(id, plan, createdAt, receipt);
    }
    if (action !== "discard") {
      if (!code) throw intakeError("请先确认番号", 400);
      const db = database();
      let catalog = catalogForIntake(db, code);
      const measured = await probe(source);
      if (!measured) throw intakeError("新视频的分辨率或视频流无法读取，请先在播放器里检查文件");
      plan.probe = measured;
      const tags = input.tags || {};
      plan.tags = { ltx: tags.ltx !== false, u: tags.u === true, c: tags.c === true, a: tags.a === true };
      if (action === "new") {
        if (catalog.videos.length || catalog.works.length > 1) throw intakeError("这个番号已有馆藏或多个索引归属，请先对照已有记录");
        const hasActorChoice = Boolean(input.actorFolder || input.actorName);
        const reviewedDetailUrl = intakeDetailUrl(input.detailUrl);
        plan.meta = currentMetadata(code, catalog);
        if (reviewedDetailUrl && intakeDetailUrl(plan.meta?.detailUrl) !== reviewedDetailUrl) plan.meta = null;
        if (!plan.meta && (hasActorChoice || reviewedDetailUrl)) {
          const detailUrl = reviewedDetailUrl || intakeDetailUrl(metadata.get(workCodeKey(code))?.value.detailUrl);
          const refreshed = await lookupMetadata({ path: source, code, detailUrl: detailUrl || undefined });
          plan.meta = refreshed.metadata;
          catalog = catalogForIntake(db, code);
          if (catalog.videos.length || catalog.works.length > 1) throw intakeError("这个番号已有馆藏或多个索引归属，请先对照已有记录");
        }
        if (!plan.meta) throw intakeError("请先查询标题和人物资料，可用 115Chrome 搜索或粘贴详情页网址");
        const options = intakeMetadataResult(db, source, plan.meta).actors;
        plan.actor = hasActorChoice ? options.find((item) => item.folder === input.actorFolder && item.name === input.actorName)
          : options.length === 1 ? options[0] : null;
        if (!plan.actor && hasActorChoice) throw intakeError("归档选项已变化，请重新查询资料并选择归档目录");
        if (!plan.actor) throw intakeError("请选择要归档的人物目录", 400);
        plan.actorShareKey = shareKey(plan.actor.folder);
        const actorStat = fs.lstatSync(plan.actor.folder, { bigint: true, throwIfNoEntry: false });
        plan.actorIdentity = identity(actorStat)?.map(Number) ?? null;
        plan.actorExactIdentity = exactDirectoryIdentity(actorStat);
        plan.workId = catalog.works[0]?.id || null;
        const base = nameForIntake(plan.actor.folder, code, plan.meta.title, {}, ".mp4").slice(0, -4);
        plan.folder = checkedPath(path.join(plan.actor.folder, `${plan.tags.a ? "[A]." : ""}${base.slice(0, 115)}`), targetRoots);
        const folderStat = fs.lstatSync(plan.folder, { bigint: true, throwIfNoEntry: false });
        if (folderStat) {
          assertNotPending(plan, id);
          plan.folderExactIdentity = exactDirectoryIdentity(folderStat);
          if (!plan.folderExactIdentity) throw targetFolderConflict(plan);
          plan.folderIdentity = identity(folderStat).map(Number);
          plan.reuseFolder = true;
          plan.retainedInfo = reusableTargetAssets(db, plan).find(({ target }) => path.basename(target).toLowerCase() === "info.txt")?.target;
        }
      } else {
        const { selected, folder, flat, oldPath, oldSignature } = targetForExisting(catalog, input, action);
        plan.folder = folder; plan.workId = selected.work.id; plan.localId = Number(selected.local_work_id); plan.meta = selected.work;
        const folderStat = fs.lstatSync(folder, { bigint: true });
        plan.folderIdentity = identity(folderStat).map(Number);
        const share = !flat && shareKey(folder);
        if (share) {
          plan.libraryDisk = withShareVolume({ key: share, label: volumeLabel(folder) });
          plan.folderExactIdentity = exactDirectoryIdentity(folderStat);
        }
        if (input.oldSignature && !same(oldSignature, input.oldSignature)) throw intakeError("馆藏视频已改变，请重新对照");
        if (action === "replace") {
          const parts = input.oldParts;
          const { ids: partIds, vrTriple } = replacementParts(catalog, source, oldPath, selected.id,
            Array.isArray(parts) ? parts.map((part) => part?.id) : null);
          const sourceParts = bundle?.videos || [{ part: intakeVideoPart(path.parse(source).name, code) }];
          const numberedSource = sourceParts.some(({ part }) => part);
          if (partIds && (sourceParts.length > 1 || numberedSource)
            && (sourceParts.length !== partIds.length || (numberedSource && !sourceParts.every(({ part }, index) => part === index + 1)))) {
            throw intakeError("源视频分段和馆藏分段不完整对应，请加入整组源视频后再替换");
          }
          if (partIds ? !Array.isArray(parts) || !same(partIds, parts.map((part) => part?.id)) : parts !== undefined) {
            throw intakeError("馆藏分段已改变，请重新匹配后确认整组替换");
          }
          const originals = [];
          const durations = [];
          for (const [index, oldId] of (partIds || [Number(selected.id)]).entries()) {
            const entry = oldId === selected.id ? { selected, oldPath, oldSignature } : targetForExisting(catalog, { oldId }, action);
            if (parts && !same(entry.oldSignature, parts[index].signature)) throw intakeError("馆藏分段已改变，请重新核对");
            const oldProbe = await probe(entry.oldPath);
            durations.push(oldProbe?.duration);
            originals.push({ id: oldId, localId: entry.selected.local_work_id, path: entry.oldPath,
              dbPath: entry.selected.file_path, fileId: entry.selected.file_id,
              signature: entry.oldSignature, quality4k: is4kOrHigher(oldProbe), qualityUnknown: !oldProbe });
          }
          if (vrTriple) {
            if (sourceParts.length !== 1 || numberedSource || !matchesVrTripleDuration(measured.duration, durations)) {
              throw intakeError("A、B、C 合计时长与整片不符，无法确认 C 是第三段，已保留全部馆藏");
            }
            plan.vrTripleDurations = durations;
          }
          [plan.old] = originals;
          if (originals.length > 1) plan.additionalOld = originals.slice(1);
        } else plan.retained = { id: Number(selected.id), path: oldPath, fileId: selected.file_id, signature: oldSignature };
        if (flat) {
          plan.localId = plan.old.localId;
          plan.flatReplacement = { parent: folder, parentIdentity: plan.folderIdentity };
          const base = nameForIntake(folder, code, plan.meta.title, {}, ".mp4").slice(0, -4);
          plan.folder = checkedPath(path.join(folder, `${plan.tags.a ? "[A]." : ""}${base.slice(0, 115)}`), targetRoots);
          plan.folderIdentity = null;
          assertFlatReplacementFolderFree(db, plan);
        } else if (plan.tags.a && !hasLocalWorkMarkerPrefix(path.basename(folder))) {
          const first = db.prepare("SELECT id FROM local_works WHERE work_id=? ORDER BY id LIMIT 1").get(plan.workId);
          if (first?.id !== plan.localId) throw intakeError("该作品有多个目录，请在目标作品详情中单独设置 [A]");
          plan.markFavorite = true;
        }
      }
      const sources = bundle?.videos || [{ path: source, signature: plan.sourceSignature }];
      const keepNames = sources.length > 1;
      const sides = bundle ? packageSubtitles(bundle) : subtitleFiles(source, { exclusive: true }).map((side) => ({ ...side, video: 0 }));
      const retained = plan.old && !plan.additionalOld && !keepNames
        ? subtitleFiles(plan.old.path, { legacy: true, exclusive: true }) : [];
      const suffixes = sources.map((_, i) => sides.filter((side) => side.video === i).map((side) => side.suffix));
      suffixes[0].push(...retained.map((side) => side.suffix));
      // An existing folder may gain the favorite prefix after the files are committed.
      const finalFolder = plan.markFavorite ? path.join(path.dirname(plan.folder), "[A]." + path.basename(plan.folder)) : plan.folder;
      const compactParts = keepNames && sources.some((entry, i) => !fitsIntakeName(finalFolder, path.basename(entry.path), suffixes[i]));
      const videoTargets = new Set();
      for (const [index, entry] of sources.entries()) {
        const video = incoming(entry.path);
        requireSame(video, entry.signature);
        if (regular(video).nlink !== 1) throw intakeError("源文件已有多个硬链接，请先核对归属");
        const videoProbe = index ? await probe(video) : measured;
        if (!videoProbe) throw intakeError("下载包中有视频无法读取，请先在播放器里检查文件");
        const classification = deriveWorkTraits({ relativePath: plan.folder, directoryName: path.basename(plan.folder),
          infoSummary: { code, tags: plan.meta.tags || [] }, videos: [{ name: path.basename(video), ...videoProbe }] });
        const videoTags = { ...plan.tags, quality4k: classification.flags.quality4k };
        if (!index) plan.tags.quality4k = videoTags.quality4k;
        let name = keepNames
          ? compactIntakeName(finalFolder, path.basename(video), code, suffixes[index], compactParts ? index + 1 : 0)
          : nameForIntake(finalFolder, code, plan.meta.title, videoTags, path.extname(video), 0, suffixes[index]);
        if (!keepNames && action === "keep" && lstat(path.join(plan.folder, name))) {
          name = nameForIntake(finalFolder, code, plan.meta.title, videoTags, path.extname(video), 0, suffixes[index], " 版本 2");
        }
        const target = checkedPath(path.join(plan.folder, name), targetRoots);
        const old = oldFiles(plan).find((file) => pathKey(file.path) === pathKey(target));
        if (videoTargets.has(pathKey(target)) || (lstat(target) && !old)) {
          throw intakeError(keepNames ? "原名分段在目标目录有重名，请先核对文件" : "目标文件已存在，请选择不同的版本标签");
        }
        videoTargets.add(pathKey(target));
        if (old) old.backup = path.join(plan.folder, old === plan.old ? `.fh-${id}.old` : `.fh-${id}-${old.id}.old`);
        plan.files.push({ type: "video", source: video, target, sourceSignature: entry.signature, probe: videoProbe });
      }
      const target = plan.files[0].target;
      const subtitleTargets = new Set(plan.files.map((item) => pathKey(item.target)));
      for (const side of sides) {
        checkedPath(side.file, sourcePathRoots(source));
        assertUnindexed(db, side.file);
        const name = path.parse(plan.files[side.video].target).name + side.suffix;
        const destination = checkedPath(path.join(plan.folder, name), targetRoots);
        if (destination.length > INTAKE_PATH_LIMIT) throw intakeError("配套字幕路径超过 240 个字符，请缩短字幕后缀");
        const key = pathKey(destination);
        if (subtitleTargets.has(key)) throw intakeError("目标有同名字幕，请先核对字幕再迁移");
        subtitleTargets.add(key);
        if (lstat(destination)) {
          if (plan.reuseFolder) throw intakeError(`目标有同名字幕，请核对 ${destination}`);
          const conflict = await planSubtitleConflict(db, plan, side, destination, id);
          (plan.subtitleConflicts ||= []).push(conflict);
          if (!conflict.backup) continue;
        }
        plan.files.push({ type: "info", source: side.file, target: destination, sourceSignature: side.signature || signature(regular(side.file)) });
      }
      if (plan.old && !plan.additionalOld && sources.length === 1) {
        for (const side of retained) {
          const destination = checkedPath(path.join(plan.folder, path.parse(target).name + side.suffix), targetRoots);
          if (lstat(destination) || plan.files.some((item) => pathKey(item.target) === pathKey(destination))) continue;
          const file = checkedPath(side.file, targetRoots);
          const row = indexedMarkFile(db, file, plan.localId, "info");
          plan.files.push({ type: "info", source: file, target: destination, sourceSignature: signature(regular(file)),
            retainedSubtitle: true, linkOnly: true, indexId: row?.id ?? null, fileId: row?.file_id ?? null });
        }
      }
      if (action === "new" && !plan.retainedInfo) {
        plan.files.push({ type: "info", target: path.join(plan.folder, "info.txt"), content: metadataInfo(plan.meta, code) });
      }
      for (const [index, item] of plan.files.entries()) item.temp = path.join(plan.folder, `.fh-${id}-${index}.part`);
      if (plan.libraryDisk) {
        for (const [item, file, expected] of libraryInputs(plan)) {
          const exact = exactIntakeIdentity(fs.lstatSync(file, { bigint: true }));
          if (!exact || !same(exact.map(Number), expected.slice(0, 2))) throw intakeError("馆藏文件已改变，请重新核对");
          item.libraryExactIdentity = exact;
        }
      }
      assertNoIntakeConflict(db, plan.folder, plan.workId);
    }
    return registerPlan(id, plan, createdAt, receipt);
  }

  function prepareMark(input, receipt) {
    const db = database();
    const code = intakeCode("", input.code);
    const target = targetForExisting(catalogForIntake(db, code), input, "mark");
    if (!same(target.oldSignature, input.oldSignature)) throw intakeError("馆藏视频已改变，请重新对照");
    const name = nameWithIntakeMarks(target.oldPath, input.tags || {}, filenameFlags(target.oldPath));
    return prepareMarkPlan(target, code, name, null, receipt);
  }

  function prepareMarkPlan({ selected, folder, oldPath, oldSignature }, code, name, correction = null, receipt) {
    const db = database();
    const localId = Number(selected.local_work_id), workId = Number(selected.work.id);
    const subtitles = subtitleFiles(oldPath);
    const suffixes = subtitles.map((side) => side.suffix);
    if (!fitsIntakeName(folder, name, suffixes)) {
      name = compactIntakeName(folder, name, code, suffixes, intakeVideoPart(path.parse(oldPath).name, code));
    }
    const newStem = path.parse(name).name;
    const oldStem = path.parse(oldPath).name.toLowerCase();
    if (subtitles.length && fs.readdirSync(folder).some((file) => VIDEO.test(file) && file.toLowerCase() !== path.basename(oldPath).toLowerCase()
        && path.parse(file).name.toLowerCase() === oldStem)) throw intakeError("这份外挂字幕与其他视频共用，请先核对字幕");
    if (correction && subtitles.length !== subtitleFiles(oldPath, { exclusive: true }).length) {
      throw intakeError("这份外挂字幕与其他视频共用，请先核对字幕");
    }
    const id = randomUUID();
    const items = [{ source: oldPath, name, type: "video" }, ...subtitles.map(({ file, suffix }) => ({ source: file, name: newStem + suffix, type: "info" }))];
    const files = items.map(({ source, name: leaf, type }, index) => {
      checkedPath(source, targetRoots);
      const target = checkedPath(path.join(folder, leaf), targetRoots);
      if (target.length > INTAKE_PATH_LIMIT) throw intakeError("目标路径超过 240 个字符，请缩短作品文件夹名");
      if (lstat(target)) throw intakeError("目标文件名已存在，请先核对馆藏");
      assertUnindexed(db, target);
      const row = indexedMarkFile(db, source, localId, type);
      return { source, target, type, sourceSignature: signature(regular(source)), indexId: row?.id ?? null, fileId: row?.file_id ?? null,
        temp: path.join(folder, `.fh-${id}-${index}.part`), linkOnly: true };
    });
    assertNoIntakeConflict(db, folder, workId);
    const old = { id: Number(selected.id), path: oldPath, fileId: selected.file_id, signature: oldSignature };
    return registerPlan(id, { action: "mark", code, source: oldPath, sourceSignature: oldSignature, folder, folderIdentity: identity(lstat(folder)),
      localId, workId, old, files, tags: correction?.tags || {}, ...(correction ? { correction } : {}) }, stamp(), receipt);
  }

  function resolveMarkerVideo(workId, videoId) {
    const work = resolveWork?.(workId);
    const video = work?.videos?.find((item) => String(item.id) === videoId);
    if (!video || work.missingLocal) throw intakeError("找不到要订正标签的本地视频", 404);
    return { work, video };
  }

  function readVideoMarkers(workId, videoId) {
    const { video } = resolveMarkerVideo(workId, videoId);
    const source = checkedPath(video.path, targetRoots);
    return { videoId, ...videoMarkerName(path.basename(source)) };
  }

  function videoMarkerJob(workId, jobId, videoId) {
    const job = readJob(jobId);
    const { plan } = job;
    if (plan.action !== "mark" || !plan.correction || String(plan.workId) !== workId ||
        (videoId !== undefined && plan.correction.videoId !== videoId)) throw intakeError("标签订正任务不存在", 404);
    return job;
  }

  function readVideoMarkerJob(workId, jobId) {
    const { id, state, active, error, libraryRefresh } = present(videoMarkerJob(workId, jobId));
    return { job: { id, state, active, error, ...(libraryRefresh?.pending ? { libraryRefresh } : {}) } };
  }

  // An older player dialog may outlive another rename of the same video.
  // Continue its original job without resolving a path or preparing a new one.
  function resumeVideoMarkerJob(workId, jobId, input) {
    checkOpen();
    const { action, videoId } = input || {};
    if (!["refresh", "resume"].includes(action) || typeof videoId !== "string" || !videoId || Object.keys(input).length !== 2) {
      throw intakeError("请指定原订正任务和视频", 400);
    }
    const job = videoMarkerJob(workId, jobId, videoId);
    if (job.state !== "completed") {
      if (job.state !== "committed") throw intakeError("标签订正尚未提交，请先核对任务状态。");
      if (action === "refresh") refresh(job.id);
      else run(job.id);
    }
    return readVideoMarkerJob(workId, job.id);
  }

  function reusableVideoMarkerJob(job, correction, source) {
    const previous = job.plan.correction;
    if (previous.name !== correction.name || Object.keys(correction.tags).some((key) => previous.tags[key] !== correction.tags[key])) return false;
    if (active.has(job.id) || ownerAlive(job.owner, job.updatedAt)) return true;
    const oldPath = pathKey(job.plan.source) === pathKey(source);
    const targetPath = pathKey(job.plan.files[0].target) === pathKey(source);
    if (job.state === "completed") return targetPath;
    if (job.state === "committed") return oldPath || targetPath;
    return ["prepared", "working", "blocked"].includes(job.state) && oldPath
      && same(job.plan.sourceSignature, signature(lstat(source)));
  }

  function correctVideoMarkers(workId, input) {
    checkOpen();
    const { videoId, name, tags } = input || {};
    if (typeof videoId !== "string" || !videoId || typeof name !== "string" || !name || /[\\/\u0000]/.test(name)
      || !tags || Object.keys(tags).length !== 3 || [tags.ltx, tags.c, tags.u].some((value) => typeof value !== "boolean")) {
      throw intakeError("请选择视频并提交完整的 LTX、C、U 标签", 400);
    }
    const { work, video } = resolveMarkerVideo(workId, videoId);
    const source = checkedPath(video.path, targetRoots);
    const currentName = path.basename(source);
    const wanted = videoMarkerName(name, tags);
    const db = database();
    const correction = { videoId, name, tags: { ltx: tags.ltx, c: tags.c, u: tags.u } };
    const priorRow = db.prepare(`SELECT * FROM media_intake_jobs
      WHERE json_extract(plan_json,'$.workId')=? AND json_extract(plan_json,'$.correction.videoId')=?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(Number(work.id), videoId);
    if (priorRow) {
      const prior = decodeJob(priorRow);
      if (reusableVideoMarkerJob(prior, correction, source)) {
        run(prior.id);
        return { videoId, ...wanted, name: path.basename(prior.plan.files[0].target), changed: true, ...readVideoMarkerJob(workId, prior.id) };
      }
    }
    if (currentName !== name) throw intakeError("馆藏视频文件名已改变，请重新读取标签");
    if (wanted.name === name) return { videoId, ...wanted, changed: false };
    const selected = db.prepare(`SELECT f.*,l.local_path AS folder FROM local_files f
      JOIN local_works l ON l.id=f.local_work_id AND l.work_id=f.work_id
      WHERE f.work_id=? AND f.file_type='video' AND lower(replace(f.file_path,char(92),'/'))=lower(?)`)
      .get(Number(work.id), source.replaceAll("\\", "/"));
    if (!selected) throw intakeError("找不到馆藏视频所属目录", 404);
    const target = targetForIndexedVideo({ ...selected, work }, "mark");
    assertFinished(target.oldPath);
    if (video.modifiedAt && !(Math.abs(target.oldSignature[3] - Date.parse(video.modifiedAt)) < 2)) {
      throw intakeError("馆藏视频的索引时间已改变，请先刷新馆藏");
    }
    const code = db.prepare("SELECT code FROM works WHERE id=?").get(selected.work_id)?.code || "";
    const job = prepareMarkPlan(target, code, wanted.name, correction);
    run(job.id);
    return { videoId, ...wanted, name: path.basename(job.target), changed: true, ...readVideoMarkerJob(workId, job.id) };
  }

  function prepareReceiptReference(key, accountId) {
    if (typeof key !== "string" || !PREPARE_KEY.test(key)) throw intakeError("入库预览请求标识无效", 400);
    return { account: accountId ? `account:${accountId}` : "guest", key };
  }

  function prepareReceipt(key, { accountId } = {}) {
    checkOpen();
    const { account } = prepareReceiptReference(key, accountId);
    // A receipt check can be the first intake request to a legacy database.
    const db = getDb();
    if (!initialized.has(db) && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='media_intake_prepare_receipts'").get()) {
      throw intakeError("未找到入库预览回执", 404);
    }
    const row = db.prepare(`SELECT job.* FROM media_intake_prepare_receipts AS receipt
      LEFT JOIN media_intake_jobs AS job ON job.id = receipt.job_id
      WHERE receipt.owner = ? AND receipt.request_key = ?`).get(account, key);
    if (!row) throw intakeError("未找到入库预览回执", 404);
    if (!row.id) throw intakeError("原入库预览已移除，请重新预览", 410);
    return present(decodeJob(row), readQueue(db));
  }

  function preparedJobId(db, { account, key, hash }) {
    const row = db.prepare(`SELECT request_hash,job_id FROM media_intake_prepare_receipts
      WHERE owner=? AND request_key=?`).get(account, key);
    if (!row) return null;
    if (row.request_hash !== hash) throw intakeError("入库预览请求已用于其他内容");
    return row.job_id;
  }

  function presentPreparedJob(id) {
    const row = database().prepare("SELECT * FROM media_intake_jobs WHERE id=?").get(id);
    if (!row) throw intakeError("原入库预览已移除，请重新预览");
    return present(decodeJob(row));
  }

  function registerPlan(id, plan, createdAt, receipt) {
    checkOpen();
    if (!plan.missingSource) requireSame(plan.source, plan.sourceSignature);
    assertNotPending(plan, id);
    const db = database();
    const insert = () => db.prepare("INSERT INTO media_intake_jobs (id,state,plan_json,created_at,updated_at) VALUES (?,'prepared',?,?,?)")
      .run(id, JSON.stringify(plan), createdAt, createdAt);
    if (!receipt) {
      insert();
      return present(readJob(id));
    }
    let accepted;
    db.exec("BEGIN IMMEDIATE");
    try {
      accepted = preparedJobId(db, receipt);
      if (!accepted) {
        insert();
        db.prepare(`INSERT INTO media_intake_prepare_receipts (owner,request_key,request_hash,job_id)
          VALUES (?,?,?,?)`).run(receipt.account, receipt.key, receipt.hash, id);
      }
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    return presentPreparedJob(accepted || id);
  }

  function requireSame(file, expected) {
    if (!same(signature(regular(file)), expected)) throw intakeError("文件身份已改变，请重新核对");
  }

  function targetFolderConflict({ code, folder }, reason = "目标作品目录已存在") {
    return intakeError(`${code} 的${reason}，请核对 ${folder}`);
  }

  function reusableTargetAssets(db, plan) {
    const { folder } = plan;
    const actual = exactDirectoryIdentity(fs.lstatSync(folder, { bigint: true, throwIfNoEntry: false }));
    if (!same(actual, plan.folderExactIdentity)) throw intakeError("目标作品目录已改变");
    assertPackageUnindexed(db, folder);
    const targets = new Map(plan.files.map((item) => [pathKey(item.target), item]));
    const temps = new Set(plan.files.filter(({ temp }) => temp).map(({ temp }) => pathKey(temp)));
    const { entries } = snapshotIntakeDirectory(folder, targetRoots, "目标作品", (file) => temps.has(pathKey(file)));
    const assets = [];
    for (const { relative, directory } of entries) {
      if (directory) continue;
      const target = path.join(folder, relative);
      const planned = targets.get(pathKey(target));
      if (planned) {
        if (!planned.staged) throw targetFolderConflict(plan);
        // An interrupted publication can leave this job's own links in place.
        requireStaged(target, planned);
        continue;
      }
      if (VIDEO.test(relative) || EXISTING_LIBRARY_VIDEO.test(relative)) throw targetFolderConflict(plan);
      if (path.dirname(relative) !== ".") continue;
      if (EXISTING_LIBRARY_IMAGE.test(relative)) assets.push({ type: "image", target });
      else if (EXISTING_LIBRARY_INFO.test(relative) || isSubtitleFile(relative)) assets.push({ type: "info", target });
    }
    if (plan.retainedInfo && !assets.some(({ target }) => target === plan.retainedInfo)) {
      throw intakeError("目标目录的原资料文件已改变，请重新核对");
    }
    return assets;
  }

  function assertFlatReplacementFolderFree(db, plan, { created = false } = {}) {
    const { folder } = plan;
    if ((!created && lstat(folder)) || db.prepare("SELECT 1 FROM local_works WHERE lower(replace(local_path,char(92),'/'))=lower(?)")
      .get(folder.replaceAll("\\", "/"))) throw targetFolderConflict(plan, "目标作品目录已存在或已有馆藏记录");
  }

  function revalidate(job) {
    const plan = job.plan;
    const marking = plan.action === "mark";
    if (!marking) incoming(plan.source);
    requireSame(plan.source, plan.sourceSignature);
    assertSubtitlesPlanned(plan);
    if (plan.looseParts && inspectLooseIntakeParts(plan.source, incoming)?.fingerprint !== plan.looseParts.fingerprint) {
      throw intakeError("源视频分段或字幕已改变，请重新核对整组");
    }
    if (plan.bundle) {
      assertPackageUnindexed(database(), packageFolder(plan.bundle.folder));
      requireIntakePackageFolder(plan.bundle, incomingRoots);
    }
    checkedPath(plan.folder, targetRoots);
    if (plan.disk) {
      const expected = plan.disk.key;
      if (expected.startsWith("smb:")) {
        if (shareKey(plan.folder) !== expected) throw intakeError("目标网络共享已改变，请重新核对");
      } else if (deviceKey(plan.folder) !== expected) throw intakeError("目标卷已改变，请重新核对");
    }
    if (plan.folderIdentity && !same(identity(lstat(plan.folder)), plan.folderIdentity)) throw intakeError("目标作品目录已改变");
    assertNoIntakeConflict(database(), plan.folder, plan.workId);
    if (plan.localId) {
      const db = database();
      const binding = db.prepare("SELECT work_id,local_path FROM local_works WHERE id=?");
      const current = binding.get(plan.localId);
      const indexedPath = plan.flatReplacement ? plan.old.path : plan.folder;
      if (current?.work_id !== plan.workId || pathKey(current.local_path || "") !== pathKey(indexedPath)) throw intakeError("目标作品目录已改变");
      if (plan.flatReplacement) {
        const parent = checkedPath(plan.flatReplacement.parent, targetRoots);
        if (!same(identity(lstat(parent)), plan.flatReplacement.parentIdentity)) throw intakeError("原馆藏视频的所在目录已改变");
        assertFlatReplacementFolderFree(db, plan, { created: Boolean(plan.folderIdentity) });
      }
      const originals = plan.retained ? [plan.retained] : oldFiles(plan);
      for (const original of originals) {
        const localId = original.localId ?? plan.localId;
        const local = localId === plan.localId ? current : binding.get(localId);
        const indexed = libraryFilesForLocal(db, localId);
        if (local?.work_id !== plan.workId || (plan.flatReplacement && pathKey(local.local_path || "") !== pathKey(original.path))
            || !indexed.some((row) => row.id === original.id && row.file_id === original.fileId && pathKey(row.file_path) === pathKey(original.path))) {
          throw intakeError("馆藏视频索引已改变");
        }
      }
      if (plan.action === "replace") {
        const originalIds = originals.map((old) => old.id);
        const parts = replacementParts(catalogForIntake(db, plan.code), plan.source, plan.old.path, plan.old.id,
          plan.vrTripleDurations ? originalIds : null);
        if (!same(parts.ids || [plan.old.id], originalIds) || (plan.vrTripleDurations
          && (!parts.vrTriple || !matchesVrTripleDuration(plan.probe?.duration, plan.vrTripleDurations)))) {
          throw intakeError("馆藏分段已改变，请重新核对");
        }
      }
    }
    if (plan.retained) requireSame(checkedPath(plan.retained.path, targetRoots), plan.retained.signature);
    for (const old of oldFiles(plan)) {
      const original = old.backup && lstat(old.backup) ? old.backup : old.path;
      checkedPath(original, targetRoots);
      requireSame(original, old.signature);
    }
    for (const { source, target, backup, sourceSignature, targetSignature, indexId, fileId } of plan.subtitleConflicts || []) {
      const db = database();
      requireSame(checkedPath(source, sourcePathRoots(plan.source)), sourceSignature);
      assertUnindexed(db, source);
      checkedPath(target, targetRoots);
      assertSubtitleConflictUnshared(plan, target);
      const row = indexedMarkFile(db, target, plan.localId, "info");
      if ((row?.id ?? null) !== indexId || (row?.file_id ?? null) !== fileId) throw intakeError("馆藏字幕索引已改变，请重新核对");
      if (backup) {
        checkedPath(backup, targetRoots);
        assertUnindexed(db, backup);
      }
      if (backup && lstat(backup)) {
        requireSame(backup, targetSignature);
        const current = signature(lstat(target));
        const staged = plan.files.find((item) => pathKey(item.target) === pathKey(target))?.staged;
        if (current && !same(current, targetSignature) && !same(current, staged)) throw intakeError("馆藏字幕已改变，请重新核对");
      } else requireSame(target, targetSignature);
    }
    for (const item of plan.files) {
      checkedPath(item.target, targetRoots);
      checkedPath(item.temp, targetRoots);
      if (item.source) {
        const librarySource = marking || item.retainedSubtitle;
        checkedPath(item.source, librarySource ? targetRoots : sourcePathRoots(plan.source));
        requireSame(item.source, item.sourceSignature);
        if (!librarySource) assertUnindexed(database(), item.source);
      }
    }
    return plan.reuseFolder ? reusableTargetAssets(database(), plan) : [];
  }

  function createTargetFolder(job) {
    const plan = job.plan;
    if ((plan.action === "new" || plan.flatReplacement) && !plan.folderIdentity) {
      if (!plan.flatReplacement) {
        const actorFolder = checkedPath(plan.actor.folder, targetRoots);
        let actorStat = fs.lstatSync(actorFolder, { bigint: true, throwIfNoEntry: false });
        if (plan.actorIdentity) {
          const actual = exactDirectoryIdentity(actorStat);
          const unchanged = plan.actorExactIdentity ? same(actual, plan.actorExactIdentity)
            : same(identity(actorStat)?.map(Number), plan.actorIdentity);
          if (!unchanged) {
            // A reconnect can change the device number while preserving the share and directory file ID.
            const expectedShare = plannedActorShare(plan);
            if (!actual || actual[1] !== plan.actorExactIdentity?.[1] || !expectedShare || shareKey(actorFolder) !== expectedShare) {
              throw intakeError("人物目录已改变");
            }
          }
        }
        if (!actorStat) {
          fs.mkdirSync(actorFolder);
          actorStat = fs.lstatSync(actorFolder, { bigint: true });
        } else if (!actorStat.isDirectory()) throw intakeError("人物目录不可用");
        plan.actorIdentity = identity(actorStat).map(Number);
        plan.actorExactIdentity = exactDirectoryIdentity(actorStat);
      }
      try { fs.mkdirSync(plan.folder); }
      catch (error) {
        if (error.code === "EEXIST") throw targetFolderConflict(plan);
        throw error;
      }
      const stat = fs.lstatSync(plan.folder, { bigint: true });
      plan.folderIdentity = identity(stat).map(Number);
      plan.folderExactIdentity = exactDirectoryIdentity(stat);
      save(job);
    } else if (!lstat(plan.folder)?.isDirectory() || (plan.folderIdentity && !same(identity(lstat(plan.folder)), plan.folderIdentity))) {
      throw intakeError("目标作品目录已改变");
    }
  }

  function assertUnpublishedNewJob(job) {
    const { plan } = job;
    if (plan.action !== "new" || job.result) throw intakeError("任务已有入库结果，请先核对迁移记录");
    const db = database();
    const folder = checkedPath(plan.folder, targetRoots);
    assertNoIntakeConflict(db, folder, plan.workId);
    assertPackageUnindexed(db, folder);
    requireSame(incoming(plan.source), plan.sourceSignature);
    for (const item of plan.files) {
      if (lstat(checkedPath(item.target, targetRoots))) throw intakeError("目标已有文件，请核对目录后再处理任务");
      if (item.source) requireSame(checkedPath(item.source, sourcePathRoots(plan.source)), item.sourceSignature);
    }
  }

  function recordedInode(previous, exact) {
    return exact?.[1] ?? (Number.isSafeInteger(previous?.[1]) && previous[1] > 0 ? String(previous[1]) : "");
  }

  function sameNetworkFolder(file, previous, exact) {
    const previousInode = recordedInode(previous, exact);
    const current = fs.lstatSync(checkedPath(file, targetRoots), { bigint: true, throwIfNoEntry: false });
    const actual = exactDirectoryIdentity(current);
    return actual && actual[1] === previousInode ? actual : null;
  }

  // An SMB junction can report either the share's device or its backing volume.
  // Rebind only before staging. Publication, rollback and cleanup retain strict identities.
  function revalidateBeforeStaging(job) {
    const { plan } = job;
    const disk = plan.libraryDisk;
    if (!existingFolderJob(plan) || !disk?.key?.startsWith("smb:") || !plan.folderIdentity
      || !disk.volume?.capacity || !disk.label || !plan.disk?.label || plan.disk.key !== disk.key || shareKey(plan.folder) !== disk.key
      || pathKey(plan.disk.label) !== pathKey(disk.label)
      || plan.files.some((item) => item.tempIdentity || item.tempExactIdentity || item.staged)) return revalidate(job);
    const folder = sameNetworkFolder(plan.folder, plan.folderIdentity, plan.folderExactIdentity);
    if (!folder) throw intakeError("目标作品目录已改变");
    if (same(folder.map(Number), plan.folderIdentity)) return revalidate(job);
    if (String(targetCapacity(plan.folder)) !== disk.volume.capacity
      || ![String(plan.folderIdentity[0]), folder[0]].includes(disk.volume.device)
      || plan.files.some((item) => lstat(checkedPath(item.temp, targetRoots)))
      || [...oldFiles(plan), ...displacedSubtitles(plan)].some((item) => item.backup && lstat(checkedPath(item.backup, targetRoots)))) {
      throw intakeError("目标作品目录已改变");
    }
    const candidate = structuredClone(plan);
    candidate.folderExactIdentity = folder;
    candidate.folderIdentity = folder.map(Number);
    for (const [item, file, expected] of libraryInputs(candidate)) {
      const stat = fs.lstatSync(checkedPath(file, targetRoots), { bigint: true, throwIfNoEntry: false });
      const exact = exactIntakeIdentity(stat);
      if (!exact || stat.nlink !== 1n || exact[0] !== folder[0] || exact[1] !== recordedInode(expected, item.libraryExactIdentity)
        || (expected[0] !== plan.folderIdentity[0] && expected[0] !== candidate.folderIdentity[0])
        || pathKey(path.dirname(file)) !== pathKey(plan.folder)) throw intakeError("馆藏文件已改变，请重新核对");
      item.libraryExactIdentity = exact;
      expected[0] = Number(exact[0]);
    }
    // Verify original sizes, timestamps, source package and catalog bindings before adopting any new device number.
    revalidate({ ...job, plan: candidate });
    Object.assign(plan, candidate);
    save(job);
  }

  async function recoverNetworkStage(job, progress, signal) {
    const { plan } = job;
    if (plan.action !== "new" || !plan.folderIdentity || !plan.disk?.key?.startsWith("smb:")
      || shareKey(plan.folder) !== plan.disk.key) return;
    const folder = sameNetworkFolder(plan.folder, plan.folderIdentity, plan.folderExactIdentity);
    if (!folder || same(folder.map(Number), plan.folderIdentity)) return;
    const actor = sameNetworkFolder(plan.actor.folder, plan.actorIdentity, plan.actorExactIdentity);
    if (!actor || actor[0] !== folder[0]) return;
    assertUnpublishedNewJob(job);
    const recovered = [];
    let verified = 0;
    for (const item of plan.files) {
      signal?.throwIfAborted();
      const staged = checkedPath(item.temp, targetRoots);
      const stat = lstat(staged);
      if (!stat && !item.tempIdentity && !item.staged) continue;
      const exact = stat && exactIntakeIdentity(fs.lstatSync(staged, { bigint: true }));
      const previousDevice = plan.folderExactIdentity?.[0] ?? String(plan.folderIdentity[0]);
      if (!exact || item.tempExactIdentity?.[0] !== previousDevice
        || exact[0] !== folder[0] || exact[1] !== item.tempExactIdentity[1]) {
        throw intakeError("网络盘重新连接后无法确认暂存文件，请放弃并重新核对");
      }
      const stagedSignature = signature(stat);
      setPhase(progress, "verify");
      if (item.source) progress.copied = Math.min(progress.total, verified + stat.size);
      const matches = item.source
        ? await sameIntakeFileContent(item.source, staged, {
          leftSignature: item.sourceSignature, rightSignature: stagedSignature,
          changedMessage: "校验期间源文件或暂存文件已改变，请重新核对",
          onProgress: (size) => { progress.verified += size; progress.phaseBytes += size; }, signal
        })
        : stat.size === Buffer.byteLength(item.content) && fs.readFileSync(staged).equals(Buffer.from(item.content));
      if (!matches || !same(signature(regular(staged)), stagedSignature)
        || !same(exactIntakeIdentity(fs.lstatSync(staged, { bigint: true })), exact)) {
        throw intakeError("网络盘上的暂存文件未通过内容校验，请放弃并重新核对");
      }
      if (item.source) {
        verified += stat.size;
        progress.verified = verified;
      }
      recovered.push({ item, exact, stagedSignature });
    }
    if (shareKey(plan.folder) !== plan.disk.key
      || !same(sameNetworkFolder(plan.folder, plan.folderIdentity, plan.folderExactIdentity), folder)
      || !same(sameNetworkFolder(plan.actor.folder, plan.actorIdentity, plan.actorExactIdentity), actor)) {
      throw intakeError("目标作品目录已改变");
    }
    assertUnpublishedNewJob(job);
    for (const { item, exact, stagedSignature } of recovered) {
      item.tempIdentity = stagedSignature.slice(0, 2);
      item.tempExactIdentity = exact;
      item.staged = stagedSignature;
    }
    plan.actorExactIdentity = actor;
    plan.folderExactIdentity = folder;
    plan.actorIdentity = actor.map(Number);
    plan.folderIdentity = folder.map(Number);
    save(job);
  }

  function requireStaged(file, item) {
    requireSame(file, item.staged);
    if (item.tempExactIdentity && !same(exactIntakeIdentity(fs.lstatSync(file, { bigint: true })), item.tempExactIdentity)) {
      throw intakeError("暂存文件身份已改变，需检查任务记录");
    }
  }

  function publish(job) {
    const { plan } = job, db = database();
    const published = [];
    const backups = [];
    db.exec("BEGIN IMMEDIATE");
    try {
      const retainedFiles = revalidate(job);
      const originals = oldFiles(plan);
      const displaced = [...originals, ...displacedSubtitles(plan)];
      if (plan.action === "replace") for (const old of originals) assertVideoOwner(old.path, old.id);
      for (const item of plan.files) requireStaged(item.temp, item);
      for (const item of plan.files) {
        if (!displaced.some((old) => old.backup && pathKey(old.path) === pathKey(item.target))) assertUnindexed(db, item.target);
      }
      for (const old of displaced) {
        if (!old.backup) continue;
        if (!lstat(old.backup)) fs.linkSync(old.path, old.backup);
        requireSame(old.backup, old.signature);
        backups.push(old);
        if (same(signature(lstat(old.path)), old.signature)) fs.unlinkSync(old.path);
      }
      for (const item of plan.files) {
        if (!lstat(item.target)) fs.linkSync(item.temp, item.target);
        requireSame(item.target, item.staged);
        published.push(item);
      }
      job.result = commitIntakeCatalog(db, plan, relativeFromRoot, retainedFiles);
      job.state = "committed";
      save(job);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      job.result = null; job.state = "working";
      for (const item of published.reverse()) if (same(signature(lstat(item.target)), item.staged)) fs.unlinkSync(item.target);
      for (const old of backups.reverse()) {
        if (!same(signature(lstat(old.backup)), old.signature)) continue;
        if (!lstat(old.path)) fs.linkSync(old.backup, old.path);
        if (same(signature(lstat(old.path)), old.signature)) fs.unlinkSync(old.backup);
      }
      throw error;
    }
  }

  function removeOwned(file, expected, roots, exact = null) {
    checkedPath(file, roots);
    if (!lstat(file)) return;
    requireSame(file, expected);
    if (exact && !same(exactIntakeIdentity(fs.lstatSync(file, { bigint: true })), exact)) {
      throw intakeError("暂存文件归属无法确认，已保留文件，请核对后重试取消");
    }
    fs.unlinkSync(file);
  }

  function finishCommitted(job) {
    const plan = job.plan;
    if (!plan.cleaned) {
      const sourceRoots = sourcePathRoots(plan.source);
      const standalone = usesVolumeQueue(plan) && !plan.bundle && !plan.looseParts && !plan.files[0]?.concat;
      let exclusiveSubtitles;
      const keepSharedSourceSubtitle = (file) => {
        if (!standalone) return false;
        const source = checkedPath(file, sourceRoots);
        if (!lstat(source)?.isFile() || pathKey(path.dirname(source)) !== pathKey(path.dirname(plan.source))
          || !subtitleSuffix(path.basename(source), path.basename(plan.source))) return false;
        exclusiveSubtitles ??= new Set(subtitleFiles(plan.source, { exclusive: true }).map(({ file }) => pathKey(file)));
        return !exclusiveSubtitles.has(pathKey(source));
      };
      assertNoIntakeConflict(database(), plan.folder, job.result.workId);
      for (const item of plan.files) requireSame(checkedPath(item.target, targetRoots), item.staged);
      for (const { target, backup, targetSignature } of plan.subtitleConflicts || []) {
        requireSame(checkedPath(backup || target, targetRoots), targetSignature);
      }
      if (plan.bundle) cleanPackage(job);
      else for (const { source, backup, sourceSignature } of plan.subtitleConflicts || []) {
        if (backup || keepSharedSourceSubtitle(source)) continue;
        assertUnindexed(database(), source);
        removeOwned(source, sourceSignature, sourceRoots);
      }
      for (const item of plan.files) {
        if (item.source && (!plan.bundle || item.retainedSubtitle)
          && (item.type !== "info" || item.retainedSubtitle || !keepSharedSourceSubtitle(item.source))) {
          assertUnindexed(database(), item.source);
          removeOwned(item.source, item.sourceSignature, plan.action === "mark" || item.retainedSubtitle ? targetRoots : sourceRoots);
        }
        removeOwned(item.temp, item.staged, targetRoots);
      }
      for (const { path: source, signature } of plan.files[0]?.concat || []) {
        assertUnindexed(database(), source);
        removeOwned(source, signature, sourcePathRoots(source));
      }
      if (plan.action === "replace") {
        for (const old of oldFiles(plan)) {
          const file = old.backup || old.path;
          assertUnindexed(database(), file);
          removeOwned(file, old.signature, targetRoots);
        }
      }
    }
    finishIndexChange(job);
  }

  function finishIndexChange(job, { refreshOnly = false } = {}) {
    const { plan } = job;
    // Persist the file boundary before refreshing, including for quarantined deletions.
    if (!plan.cleaned) {
      plan.cleaned = true;
      save(job);
    }
    if (!plan.libraryRefreshed) {
      if (!tryRefreshLibrary(onIndexChanged)) throw intakeError("文件操作已完成，馆藏刷新失败，可仅重试馆藏刷新。");
      plan.libraryRefreshed = true;
    }
    if (plan.markFavorite) {
      // Setting A can rename a directory and needs its own explicit continuation.
      if (refreshOnly) return;
      markFavorite(job.result.workId);
      const current = database().prepare("SELECT local_path FROM local_works WHERE id=?").get(job.result.localId);
      if (current?.local_path) job.result.target = path.join(current.local_path, path.basename(job.result.target));
    }
    job.state = "completed";
    job.error = "";
  }

  function cleanPackage(job) {
    const bundle = job.plan.bundle;
    const db = database();
    assertPackageUnindexed(db, packageFolder(bundle.folder));
    assertPackageUnindexed(db, bundle.quarantine);
    if (usesVolumeQueue(job.plan)) {
      job.result.sourceFolderRemaining = removeMigratedIntakePackage(bundle, incomingRoots, () => save(job));
    } else removeIntakePackage(bundle, incomingRoots, () => save(job));
  }

  function discardSourceVideo(job) {
    const { plan } = job;
    const source = incoming(plan.source, { missing: true });
    const roots = sourcePathRoots(source);
    const subtitles = plan.discardSubtitles || [];
    if (lstat(source)) requireSame(source, plan.sourceSignature);
    const exclusive = subtitles.length ? new Set(subtitleFiles(source, { exclusive: true }).map(({ file }) => pathKey(file))) : null;
    for (const sidecar of subtitles) {
      const file = checkedPath(sidecar.source, roots);
      if (!lstat(file)) continue;
      if (!exclusive.has(pathKey(file))) throw intakeError("源外挂字幕的归属已改变，请重新核对");
      assertUnindexed(database(), file);
      requireSame(file, sidecar.signature);
    }
    if (job.state !== "committed") {
      // After the first unlink, cancellation cannot restore the original files.
      const committed = { ...job, state: "committed" };
      save(committed);
      job.state = committed.state;
    }
    removeOwned(source, plan.sourceSignature, roots);
    for (const sidecar of subtitles) removeOwned(sidecar.source, sidecar.signature, roots);
  }

  function moveDiscardPair(plan, restore = false) {
    const directory = (bundle, roots) => ({ original: bundle.folder, quarantine: bundle.quarantine, roots,
      verify: (file) => requireIntakePackage(bundle, roots, file) });
    const removal = plan.libraryRemoval;
    if (removal.mode === "files") {
      const files = (items, roots) => items.map(item => ({ ...item, roots, verify: file => verifyDiscardFile(file, item) }));
      const incoming = plan.bundle ? [directory(plan.bundle, incomingRoots)] : files(removal.incoming, sourcePathRoots(plan.source));
      moveDiscardEntries([...incoming, ...files(removal.targets, targetRoots)], restore);
      return;
    }
    const entries = [plan.bundle ? directory(plan.bundle, incomingRoots) : {
      original: plan.source, quarantine: plan.sourceTrash, roots: sourcePathRoots(plan.source),
      verify: (file) => requireSame(file, plan.sourceSignature)
    }, directory(plan.libraryRemoval, targetRoots)];
    moveDiscardEntries(entries, restore);
  }

  function moveDiscardEntries(entries, restore) {
    for (const { original, quarantine, roots, verify } of restore ? entries.reverse() : entries) {
      const from = checkedPath(restore ? quarantine : original, roots);
      const to = checkedPath(restore ? original : quarantine, roots);
      if (restore && !lstat(from)) continue;
      if (lstat(to)) {
        if (restore || lstat(from)) throw intakeError("删除隔离路径已被占用，请核对后重试");
        verify(to);
        continue;
      }
      verify(from);
      fs.renameSync(from, to);
      verify(to);
    }
  }

  function moveLibraryVideoDiscard(plan, restore = false) {
    moveDiscardEntries([{ original: plan.source, quarantine: plan.sourceTrash, roots: targetRoots, verify(file) {
      requireSame(file, plan.sourceSignature);
      if (regular(file).nlink !== 1) throw intakeError("馆藏视频已有多个硬链接，请先核对归属");
    } }], restore);
  }

  function commitLibraryVideoDiscard(job) {
    const { plan } = job, db = database();
    db.exec("BEGIN IMMEDIATE");
    try {
      verifyLibraryVideoDiscard(plan);
      assertUnindexed(db, plan.sourceTrash);
      const missingSource = !libraryVideoStat(plan.source) && !lstat(checkedPath(plan.sourceTrash, targetRoots));
      if (plan.missingSource && !missingSource) throw intakeError("视频已重新出现，请刷新后重新选择");
      if (!missingSource) moveLibraryVideoDiscard(plan);
      const pin = db.prepare(`INSERT INTO intake_video_playback_ids (local_work_id,work_id,file_id,public_id) VALUES (?,?,?,?)
        ON CONFLICT(local_work_id,work_id,file_id) DO UPDATE SET public_id=excluded.public_id`);
      for (const { id, fileId, publicId } of plan.bindings) {
        if (id !== plan.videoRowId) pin.run(plan.localId, plan.workId, fileId, publicId);
      }
      const deleted = plan.bindings.find(({ id }) => id === plan.videoRowId);
      db.prepare("DELETE FROM intake_video_playback_ids WHERE local_work_id=? AND work_id=? AND file_id=?")
        .run(plan.localId, plan.workId, deleted.fileId);
      if (db.prepare("DELETE FROM local_files WHERE id=? AND local_work_id=? AND file_id=? AND file_type='video'")
        .run(deleted.id, plan.localId, deleted.fileId).changes !== 1) throw intakeError("馆藏视频索引已改变");
      if (hasIdentityTable(db, "video_probe_cache")) {
        db.prepare("DELETE FROM video_probe_cache WHERE file_path=? OR file_path=?").run(plan.source, deleted.file);
      }
      job.result = { discarded: true, missingSource, workId: String(plan.workId), videoId: deleted.publicId };
      job.state = "committed";
      save(job);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      job.result = null;
      job.state = "working";
      if (!plan.missingSource) moveLibraryVideoDiscard(plan, true);
      throw error;
    }
  }

  function commitDiscardPair(job) {
    const { plan } = job, db = database();
    const byFile = plan.libraryRemoval.mode === "files";
    let moving = false;
    db.exec("BEGIN IMMEDIATE");
    try {
      const shared = requiresFileRemoval(plan);
      if (!byFile && shared) throw intakeError("馆藏目录已共用，请重新核对删除清单");
      const indexed = indexedMarkFile(db, plan.old.path, plan.localId, "video");
      if (indexed?.id !== plan.old.id || indexed.file_id !== plan.old.fileId) throw intakeError("所选馆藏索引已改变");
      // An interrupted, uncommitted attempt may already have isolated a subset.
      // Put those exact files back before checking the original confirmation.
      if (byFile && job.state !== "prepared") moveDiscardPair(plan, true);
      if (plan.bundle) {
        assertPackageUnindexed(db, packageFolder(plan.bundle.folder));
        assertPackageUnindexed(db, plan.bundle.quarantine);
      } else {
        incoming(plan.source, { missing: true });
        if (!byFile) assertUnindexed(db, plan.sourceTrash);
      }
      if (byFile) {
        const current = sharedRemovalSnapshot(db, plan, job.id, targetRoots, sourcePathRoots(plan.source));
        if (!isDeepStrictEqual(current, plan.libraryRemoval)) throw intakeError("共用目录的删除清单已改变，请重新核对");
      } else assertPackageUnindexed(db, plan.libraryRemoval.quarantine);
      moving = true;
      moveDiscardPair(plan);
      if (hasIdentityTable(db, "video_probe_cache")) {
        if (byFile) {
          const removeProbe = db.prepare("DELETE FROM video_probe_cache WHERE file_path=?");
          for (const item of plan.libraryRemoval.targets) if (item.video) removeProbe.run(item.original);
        } else db.prepare("DELETE FROM video_probe_cache WHERE file_id IN (SELECT file_id FROM local_files WHERE local_work_id=?)").run(plan.localId);
      }
      db.prepare("DELETE FROM intake_video_playback_ids WHERE local_work_id=? AND work_id=?").run(plan.localId, plan.workId);
      db.prepare("DELETE FROM local_files WHERE local_work_id=? AND work_id=?").run(plan.localId, plan.workId);
      if (db.prepare("DELETE FROM local_works WHERE id=? AND work_id=?").run(plan.localId, plan.workId).changes !== 1) {
        throw intakeError("馆藏索引已改变，请重新核对");
      }
      db.prepare("UPDATE works SET updated_at=? WHERE id=?").run(stamp(), plan.workId);
      job.result = { discarded: true, workId: plan.workId, localId: plan.localId };
      job.state = "committed";
      save(job);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      job.result = null;
      job.state = "working";
      if (moving || !byFile) moveDiscardPair(plan, true);
      throw error;
    }
  }

  function finishDiscardPair(job) {
    const { plan } = job;
    const cleanup = (bundle, roots) => {
      if (!lstat(checkedPath(bundle.quarantine, roots))) return;
      assertPackageUnindexed(database(), bundle.quarantine);
      removeIntakePackage(bundle, roots, () => save(job));
    };
    if (plan.bundle) cleanup(plan.bundle, incomingRoots);
    if (plan.libraryRemoval.mode === "files") {
      const removeFiles = (items, roots) => {
        for (const item of items) {
          const file = checkedPath(item.quarantine, roots);
          if (!lstat(file)) continue;
          assertUnindexed(database(), file);
          verifyDiscardFile(file, item);
          removeOwned(file, item.signature, roots, item.exact);
        }
      };
      removeFiles(plan.libraryRemoval.incoming, sourcePathRoots(plan.source));
      removeFiles(plan.libraryRemoval.targets, targetRoots);
    } else {
      if (!plan.bundle) {
        assertUnindexed(database(), plan.sourceTrash);
        removeOwned(plan.sourceTrash, plan.sourceSignature, sourcePathRoots(plan.source));
      }
      cleanup(plan.libraryRemoval, targetRoots);
    }
    finishIndexChange(job);
  }

  async function execute(job, progress, signal) {
    const { plan } = job;
    if (pendingLibraryRefresh(job)) {
      setPhase(progress, "refresh");
      return finishIndexChange(job, { refreshOnly: true });
    }
    if (plan.action === "discardLibraryVideo") {
      setPhase(progress, "delete");
      if (job.state !== "committed") commitLibraryVideoDiscard(job);
      if (!job.result?.missingSource) {
        assertUnindexed(database(), plan.sourceTrash);
        removeOwned(plan.sourceTrash, plan.sourceSignature, targetRoots);
      }
      finishIndexChange(job);
      return;
    }
    if (plan.action === "discardBoth") {
      setPhase(progress, "delete");
      if (job.state !== "committed") commitDiscardPair(job);
      finishDiscardPair(job);
      return;
    }
    if (plan.action === "discard") {
      setPhase(progress, "delete");
      if (job.state !== "committed") {
        job.state = "working";
        save(job);
      }
      if (plan.bundle) cleanPackage(job);
      else discardSourceVideo(job);
      job.result = { discarded: true };
      job.state = "completed";
      job.error = "";
      return;
    }
    if (job.state !== "committed") {
      if (plan.files.some((item) => item.concat)) throw intakeError("这是旧拼接任务，请移除后重新提交原名分段");
      signal?.throwIfAborted();
      const interrupted = job.state === "working";
      job.state = "working";
      save(job);
      await recoverNetworkStage(job, progress, signal);
      signal?.throwIfAborted();
      revalidateBeforeStaging(job);
      createTargetFolder(job);
      let finished = 0;
      for (const item of plan.files) {
        await stageIntakeFile(item, () => save(job), (phase, size) => {
          setPhase(progress, phase);
          progress.phaseBytes += size;
          progress[phase === "copy" ? "copied" : "verified"] += size;
        }, undefined, signal, { verifyExisting: interrupted });
        finished += item.source ? item.sourceSignature[2] : 0;
        progress.copied = progress.verified = finished;
      }
      signal?.throwIfAborted();
      setPhase(progress, "publish");
      publish(job);
    }
    progress.copied = progress.verified = progress.total;
    setPhase(progress, "cleanup");
    finishCommitted(job);
  }

  function start(id, disk, { fromQueue = false, decision = null, refreshOnly = false } = {}) {
    owner ??= `${process.pid}:${ownerId}:${processStartedAt(process.pid) ?? ""}`;
    const db = database();
    let job, total = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (fromQueue || refreshOnly) {
        const queued = db.prepare("SELECT 1 FROM media_intake_queue WHERE job_id=?").get(id);
        if (Boolean(queued) !== fromQueue) { db.exec("COMMIT"); return true; }
      }
      job = readJob(id);
      if (refreshOnly && !pendingLibraryRefresh(job)) { db.exec("COMMIT"); return true; }
      if (job.state === "completed" || ownerAlive(job.owner, job.updatedAt)) {
        db.prepare("DELETE FROM media_intake_queue WHERE job_id=?").run(id);
        db.exec("COMMIT"); return true;
      }
      // Avoid a tight retry loop when the failed file is alone on its volume.
      if (fromQueue && job.plan.copyRetryAt > Date.now()) { db.exec("COMMIT"); return false; }
      delete job.plan.copyRetryAt;
      // A refresh claims just this receipt. Its old sources, signatures and
      // volume can already be gone or in use by a different transfer.
      if (!pendingLibraryRefresh(job)) {
        assertNotPending(job.plan, id, job.state === "committed");
        if (disk) {
          const claims = db.prepare("SELECT owner,updated_at,plan_json FROM media_intake_jobs WHERE owner<>''").all();
          const volumes = new Map();
          for (const claim of claims) {
            if (!ownerAlive(claim.owner, claim.updated_at)) continue;
            const other = JSON.parse(claim.plan_json);
            if (usesVolumeQueue(other) && sameDisk(disk, withShareVolume(other.disk, volumes) ?? diskFor(other))) {
              db.exec("COMMIT"); return false;
            }
          }
        }
        if (job.state === "prepared" && job.plan.action === "discard" && decision) job.plan.discardDecision = decision;
        job.plan.disk = disk;
        if (job.state !== "committed") {
          total = job.plan.files.reduce((sum, item) => sum + (item.source ? item.sourceSignature[2] : 0), 0);
        }
      }
      db.prepare("UPDATE media_intake_jobs SET owner=?,state=?,plan_json=?,updated_at=?,error='' WHERE id=?")
        .run(owner, job.state === "committed" ? "committed" : "working", JSON.stringify(job.plan), stamp(), id);
      db.prepare("DELETE FROM media_intake_queue WHERE job_id=?").run(id);
      db.exec("COMMIT");
      job.owner = owner; job.error = "";
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    const progress = { phase: "prepare", copied: 0, verified: 0, total, phaseStart: Date.now(), phaseBytes: 0 };
    const controller = usesVolumeQueue(job.plan) && job.state !== "committed" ? new AbortController() : null;
    const promise = Promise.resolve().then(() => execute(job, progress, controller?.signal)).catch((failure) => {
      const error = controller?.signal.aborted ? controller.signal.reason : failure;
      if (disk && job.state === "working" && error.code === "INTAKE_COPY_MISMATCH") {
        job.plan.copyRetryAt = Date.now() + 1000;
      }
      if (job.state !== "committed") job.state = "blocked";
      job.error = error.statusCode ? error.message : error.code === "ENOSPC" ? "目标盘空间不足，释放空间后可从此任务重试。"
        : "文件操作失败。请检查目标磁盘空间、文件占用或目录权限后重试。";
      if (!error.statusCode) console.warn("[media-intake]", job.id, error.code || error.message);
    }).finally(() => {
      completions.set(id, { job, warned: false });
      pump();
    });
    active.set(id, { disk, progress, promise, controller });
    return true;
  }

  function saveCompletion(db, job) {
    if (!job.plan.copyRetryAt) return save(job, { db, releaseOwner: true });
    // Release the old claim and append the same job ID at the tail in one commit.
    db.exec("BEGIN IMMEDIATE");
    try {
      if (save(job, { db, releaseOwner: true })) {
        db.prepare("INSERT INTO media_intake_queue(job_id) VALUES (?)").run(job.id);
      }
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  function flushCompletions() {
    for (const [id, completion] of completions) {
      try {
        // Keep the disk lane until the receipt (including a possible requeue) is durable.
        const db = database();
        const { timeout } = db.prepare("PRAGMA busy_timeout").get();
        // Retry the receipt from the queue timer without blocking unrelated
        // requests for the connection's usual synchronous busy timeout.
        if (timeout) db.exec("PRAGMA busy_timeout=0");
        try { saveCompletion(db, completion.job); }
        finally { if (timeout) db.exec(`PRAGMA busy_timeout=${timeout}`); }
        completions.delete(id);
        const cancellation = active.get(id)?.cancellation;
        active.delete(id);
        if (cancellation) queueMicrotask(() => {
          try { cancellation.resolve(cancelInactive(id, { remove: true })); }
          catch (error) { cancellation.reject(error); }
        });
      } catch (error) {
        if (!completion.warned) console.warn("[media-intake-receipt]", id, error.code || error.message);
        completion.warned = true;
        if (sqliteBusy(error)) return false;
      }
    }
    return true;
  }

  function drainQueue() {
    const occupied = [...active.values()].map(({ disk }) => disk);
    let retry = false;
    for (const { id, disk } of readQueue()) {
      if (occupied.some((other) => sameDisk(disk, other))) continue;
      try {
        if (!start(id, disk, { fromQueue: true })) { occupied.push(disk); retry = true; continue; }
        if (active.has(id)) occupied.push(disk);
      }
      catch (error) {
        if (sqliteBusy(error)) { occupied.push(disk); retry = true; continue; }
        const db = database();
        try {
          db.exec("BEGIN IMMEDIATE");
          try {
            if (db.prepare("DELETE FROM media_intake_queue WHERE job_id=?").run(id).changes) {
              const job = readJob(id);
              if (job.state !== "committed") job.state = "blocked";
              job.error = error.statusCode ? error.message : "任务未能启动，请重试。";
              save(job);
            }
            db.exec("COMMIT");
          } catch (failure) { db.exec("ROLLBACK"); throw failure; }
        } catch (receipt) {
          retry = true;
          occupied.push(disk);
          console.warn("[media-intake-start]", id, receipt.code || receipt.message);
        }
      }
    }
    return retry;
  }

  function pump() {
    const writerAvailable = flushCompletions();
    if (closing) return;
    let retry = true;
    try { if (writerAvailable) retry = drainQueue() || completions.size > 0; }
    catch (error) { if (!sqliteBusy(error)) console.warn("[media-intake-queue]", error.code || error.message); }
    if (retry && !retryTimer) retryTimer = setTimeout(() => { retryTimer = undefined; pump(); }, 1000).unref();
  }

  function refresh(id) {
    checkOpen();
    const job = readJob(id);
    if (job.plan.libraryRefreshed) return present(job);
    if (!pendingLibraryRefresh(job)) throw intakeError("任务尚未完成文件收尾，不能仅刷新馆藏。");
    if (!active.has(id) && !ownerAlive(job.owner, job.updatedAt)) start(id, null, { refreshOnly: true });
    return present(readJob(id));
  }

  function run(id, input = {}) {
    checkOpen();
    const job = readJob(id);
    if (job.state === "completed" || active.has(id) || ownerAlive(job.owner, job.updatedAt)) return present(job);
    const db = database();
    const queued = db.prepare("SELECT 1 FROM media_intake_queue WHERE job_id=?");
    // An accepted queue entry is already a receipt and does not need a new write claim.
    if (queued.get(id)) {
      const waiting = readQueue();
      return present(readJob(id), waiting);
    }
    if (pendingLibraryRefresh(job)) return refresh(id);
    const disk = diskFor(job.plan);
    if (disk) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const current = readJob(id);
        if (current.state !== "completed" && !ownerAlive(current.owner, current.updatedAt) && !queued.get(id)) {
          assertNotPending(current.plan, id, current.state === "committed");
          if (current.plan.action === "new") {
            const expectedShare = plannedActorShare(current.plan);
            if (expectedShare && expectedShare !== disk.key) {
              throw intakeError("目标网络共享已改变，请放弃并重新核对");
            }
            current.plan.actorShareKey = expectedShare;
          }
          if (existingFolderJob(current.plan)) {
            // Legacy blocked jobs only recorded the original share on first submission.
            if (!Object.hasOwn(current.plan, "libraryDisk")) current.plan.libraryDisk = current.plan.disk ?? null;
            const original = current.plan.libraryDisk;
            if (original && (original.key.startsWith("smb:") || disk.key.startsWith("smb:")) && original.key !== disk.key) {
              throw intakeError("目标网络共享已改变，请放弃并重新核对");
            }
          }
          if (current.state !== "committed") assertSubtitlesPlanned(current.plan);
          delete current.plan.copyRetryAt;
          current.plan.disk = disk;
          save(current);
          db.prepare("INSERT INTO media_intake_queue(job_id) VALUES (?)").run(id);
        }
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
      pump();
    } else start(id, null, { decision: job.plan.action === "discard" ? discardDecision(input?.discardDecision) : null });
    return present(readJob(id));
  }

  // Nothing is committed in these states, so the job's own staged files are safe to remove.
  function abandon(job) {
    const { plan } = job;
    if (plan.action === "discardLibraryVideo") {
      if (!plan.missingSource) moveLibraryVideoDiscard(plan, true);
      return;
    }
    if (plan.action === "discardBoth") {
      moveDiscardPair(plan, true);
      return;
    }
    if (plan.bundle && (plan.bundle.isolated || lstat(checkedPath(plan.bundle.quarantine, incomingRoots)))) {
      throw intakeError("下载包已隔离，请重试清理");
    }
    if ([...oldFiles(plan), ...displacedSubtitles(plan)].some((old) => old.backup && lstat(old.backup))) {
      throw intakeError("旧文件的备份还未恢复，这个任务只能重试");
    }
    const cleanup = [];
    const retained = [];
    let uncertain = false;
    const db = database();
    for (const item of plan.files) {
      let expectedIdentity = item.tempExactIdentity;
      const legacyIdentity = item.tempIdentity || item.staged?.slice(0, 2);
      if (!Object.hasOwn(item, "tempExactIdentity") && legacyIdentity?.every(Number.isSafeInteger)) expectedIdentity = legacyIdentity.map(String);
      if (item.temp) {
        const temp = checkedPath(item.temp, targetRoots);
        const stat = lstat(temp);
        if (stat) {
          retained.push(temp);
          const exact = exactIntakeIdentity(fs.lstatSync(temp, { bigint: true }));
          if (!same(exact, expectedIdentity) || (item.staged && !same(signature(stat), item.staged))) {
            if (plan.action !== "new") throw intakeError("暂存文件归属无法确认，已保留文件，请核对后重试取消");
            uncertain = true;
          } else cleanup.push({ file: temp, expected: signature(stat), exact });
        }
      }
      if (item.staged && same(signature(lstat(checkedPath(item.target, targetRoots))), item.staged)) {
        const exact = exactIntakeIdentity(fs.lstatSync(item.target, { bigint: true }));
        if (!same(exact, expectedIdentity)) throw intakeError("目标文件归属无法确认，已保留文件，请核对后重试取消");
        cleanup.push({ file: item.target, expected: item.staged, exact });
      }
    }
    if (uncertain) {
      assertUnpublishedNewJob(job);
      return retained;
    }
    for (const { file } of cleanup) assertUnindexed(db, file);
    for (const { file, expected, exact } of cleanup) removeOwned(file, expected, targetRoots, exact);
    if (!plan.reuseFolder && (plan.action === "new" || plan.flatReplacement) && plan.folderIdentity
      && same(identity(lstat(plan.folder)), plan.folderIdentity)) {
      try { fs.rmdirSync(plan.folder); } catch (error) { if (error.code !== "ENOTEMPTY") throw error; }
    }
  }

  function cancel(id, { remove = false, preparedOnly = false } = {}) {
    checkOpen();
    if (preparedOnly === true) return cancelInactive(id, { remove: true, preparedOnly: true });
    const running = active.get(id);
    if (running?.cancellation) return running.cancellation.promise;
    if (running) {
      const job = present(readJob(id));
      if (!job.canCancel) throw intakeError("这个任务已进入写入或收尾阶段，不能取消");
      running.cancellation = Promise.withResolvers();
      running.controller.abort(intakeError("任务已取消，可重新核对源文件"));
      return running.cancellation.promise;
    }
    return cancelInactive(id, { remove: remove === true });
  }

  function cancelInactive(id, { remove, preparedOnly = false }) {
    if (!JOB_ID.test(String(id))) throw intakeError("迁移记录不存在", 404);
    const db = database();
    const receiptForJob = db.prepare("SELECT receipt_json FROM media_intake_cancel_receipts WHERE job_id=?");
    const saved = receiptForJob.get(id);
    if (saved) return JSON.parse(saved.receipt_json);

    db.exec("BEGIN IMMEDIATE");
    let job, receipt;
    try {
      // A concurrent cancellation may have published its receipt before this write claim.
      const recorded = receiptForJob.get(id);
      if (recorded) {
        receipt = JSON.parse(recorded.receipt_json);
        db.exec("COMMIT");
        return receipt;
      }
      job = readJob(id);
      if (preparedOnly && (job.state !== "prepared" || db.prepare("SELECT 1 FROM media_intake_queue WHERE job_id=?").get(id))) {
        throw intakeError("预览已不处于待确认状态，原任务已保留。");
      }
      if (active.has(id) || ownerAlive(job.owner, job.updatedAt)) throw intakeError("任务已开始执行，不能取消");
      const wasQueued = db.prepare("DELETE FROM media_intake_queue WHERE job_id=?").run(id).changes;
      if (remove || !wasQueued || job.state === "prepared") {
        if (job.state === "committed" && job.plan.action === "discard") throw intakeError("源视频丢弃已开始，只能重试收尾");
        if (!["prepared", "blocked", "working"].includes(job.state)) throw intakeError("这个任务已写入馆藏，不能取消");
        const retainedFiles = job.state !== "prepared" ? abandon(job) : undefined;
        db.prepare("DELETE FROM media_intake_jobs WHERE id=?").run(id);
        const { action, bundle, looseParts, source, code, sourceSignature } = job.plan;
        const standaloneSource = !bundle && !looseParts && action !== "mark" && action !== "discardLibraryVideo";
        receipt = { id, cancelled: true, ...(retainedFiles ? { retainedFiles } : {}),
          ...(standaloneSource && sourceSignature ? { source, code, sourceSignature } : {}) };
        db.prepare("INSERT INTO media_intake_cancel_receipts (job_id,receipt_json) VALUES (?,?)").run(id, JSON.stringify(receipt));
        db.prepare(`DELETE FROM media_intake_cancel_receipts WHERE sequence <= (
          SELECT sequence FROM media_intake_cancel_receipts ORDER BY sequence DESC LIMIT 1 OFFSET ?
        )`).run(CANCEL_RECEIPT_LIMIT);
      }
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    pump();
    return receipt || present(job);
  }

  function ownerAlive(value, updatedAt) {
    if (value && value === owner) return true;
    if (endedOwners.has(value)) return false;
    const [rawPid, , rawStart] = String(value || "").split(":");
    const pid = Number(rawPid);
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); }
    catch (error) {
      if (error.code === "ESRCH") {
        processStarts.delete(pid);
        bounded(endedOwners, value, true, 128);
        return false;
      }
    }
    const claimedStart = Number(rawStart) || 0;
    const startedAt = processStartedAt(pid, claimedStart);
    if (startedAt === null) return true;
    // Older records only stored a PID. A process born after the last
    // journal update cannot own that claim.
    const replaced = claimedStart > 0 ? startedAt !== claimedStart : startedAt > Date.parse(updatedAt);
    if (replaced) bounded(endedOwners, value, true, 128);
    return !replaced;
  }

  async function open(input = {}) {
    const file = input.path;
    if (input.subtitleMode === true) assertSubtitlePath(file);
    let target;
    if (targetRoots.some((root) => typeof file === "string" && path.isAbsolute(file) && inside(path.resolve(file), root))) {
      target = checkedPath(file, targetRoots);
      regular(target);
      if (input.subtitleMode === true) librarySubtitleVideo(target, { exactPath: true });
      else if (!database().prepare("SELECT 1 FROM local_files WHERE lower(replace(file_path,char(92),'/'))=lower(?) AND file_type='video'")
        .get(target.replaceAll("\\", "/"))) throw intakeError("未找到这个馆藏视频", 404);
    } else target = incoming(file);
    try { await openPath(input.folder === true ? path.dirname(target) : target); }
    catch { throw intakeError("系统未能打开这个文件或文件夹，请检查默认应用", 502); }
    return { ok: true };
  }

  function assertSubtitlePath(file) {
    if (typeof file === "string" && path.isAbsolute(file) && isWesternPath(path.resolve(file))) {
      throw intakeError("欧美作品请在欧美栏目查看", 422);
    }
  }

  return {
    config: () => ({ roots: incomingRoots, maxFiles: 120, discardReasons: DISCARD_REASONS, subtitleRemoval: Boolean(subtitleBackupRoot), subtitleCopy: true,
      subtitleLibraryRefresh: subtitleRefresh.read(),
      libraryVideoDeletion: Boolean(resolveWork), metadataBatch: Boolean(fetchMetadataBatch) }),
    blockedJobs, discardStats,
    scan: (input) => track(() => scan(input)), compare: (input, options) => track(() => compare(input, options)),
    metadata: (input) => track(() => lookupMetadata(input)),
    "metadata-batch": (input) => track(() => lookupMetadataBatch(input)), prepare: (input, options) => track(() => prepareWithReceipt(input, options)),
    "subtitle-source": (input) => track(() => subtitleSource(input)),
    "subtitle-search": (input, options) => track(() => subtitleSearch(input, options)),
    "subtitle-files": (input, options) => track(() => subtitleLanguageFiles(input, options)),
    "subtitle-download": (input, options) => track(() => subtitleDownload(input, options)),
    "subtitle-download-direct": (input, options) => track(() => subtitleDownloadDirect(input, options)),
    "subtitle-import": (input, options) => track(() => subtitleImport(input, options)),
    "subtitle-copy": (input, options) => track(() => subtitleCopy(input, options)),
    "subtitle-remove": (input, options) => track(() => subtitleRemove(input, options)),
    "subtitle-refresh": retrySubtitleRefresh,
    open: (input) => track(() => open(input)), run, refresh, cancel,
    readVideoMarkers, readVideoMarkerJob, resumeVideoMarkerJob, correctVideoMarkers,
    list: ({ includeId = "" } = {}) => {
      if (includeId && !JOB_ID.test(includeId)) throw intakeError("任务编号无效", 400);
      const db = database();
      // Keep older jobs visible after a recent transition while preserving the history's creation order.
      const recent = db.prepare(`SELECT id FROM (
        SELECT id,created_at FROM media_intake_jobs ORDER BY updated_at DESC,id DESC LIMIT 30
      ) ORDER BY created_at DESC,id DESC`).all().map(({ id }) => id);
      const waiting = readQueue();
      // An interrupted 'working' claim can still block folder organization and
      // tag changes. Keep it visible even after the owner's process has exited.
      const owned = [], unfinished = [];
      for (const row of db.prepare(`SELECT id,state,owner,updated_at FROM media_intake_jobs
        WHERE state IN ('working','committed') OR owner<>'' ORDER BY updated_at DESC,id DESC`).all()) {
        if (ownerAlive(row.owner, row.updated_at)) owned.push(row.id);
        else if (row.state === "working" || row.state === "committed") unfinished.push(row.id);
      }
      const ids = new Set([...active.keys(), ...owned, ...waiting.map((entry) => entry.id), ...recent, ...unfinished]);
      // Only the explicitly selected historical failure joins the live queue view.
      if (includeId && db.prepare("SELECT 1 FROM media_intake_jobs WHERE id=? AND state='blocked'").get(includeId)) ids.add(includeId);
      const read = db.prepare("SELECT * FROM media_intake_jobs WHERE id=?");
      return [...ids].map((id) => read.get(id)).filter(Boolean).map((row) => present(decodeJob(row), waiting));
    },
    detail: jobDetail, prepareReceipt, start: pump, beginStop,
    async close() {
      beginStop();
      await Promise.allSettled([...active.values()].map(({ promise }) => promise).concat([...pending, subtitleProvider.stop?.()]));
      const deadline = performance.now() + STOP_RECEIPT_WAIT_MS;
      while (completions.size && !flushCompletions()) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) break;
        await delay(Math.min(remaining, STOP_RECEIPT_RETRY_MS));
      }
      if (completions.size) throw new Error("洗版任务终态回执未保存，重启后请核对迁移记录");
    }
  };

  function beginStop() {
    if (closing) return;
    closing = true;
    clearTimeout(retryTimer);
    clearTimeout(subtitleIndexRefreshTimer);
    metadataBatch?.abort();
    subtitleProvider.beginStop?.();
  }
}
