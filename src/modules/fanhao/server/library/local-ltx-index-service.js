import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { LOCAL_LTX_LEGACY_SUFFIX, LOCAL_LTX_OUTPUT_SUFFIX, localLtxSourceStem } from "../../../../../lib/local-ltx.js";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";
import { hasIdentityTable } from "../people/person-identity.js";
import { preserveVideoPlaybackIds } from "./video-playback-ids.js";
import { backfillJasna } from "./jasna-backfill.js";
import { tryRefreshLibrary } from "./refresh-receipts.js";

const runFile = promisify(execFile);
const SETTLE_MS = 30_000;
const TICK_MS = 5_000;
const RESCAN_GAP_MS = 15 * 60_000;
const BATCH_SIZE = 64;
const MAX_PENDING = 512;
const pathExpression = "lower(replace(file_path, char(92), '/'))";
const slashPath = (file) => file.replaceAll("\\", "/");
const pathKey = (file) => process.platform === "win32" ? file.toLowerCase() : file;

async function probeVideo(executable, file, signal) {
  try {
    const { stdout } = await runFile(executable, ["-v", "error", "-show_entries",
      "format=duration:format_tags=comment:stream=codec_type,duration,start_time,width,height:stream_disposition=attached_pic",
      "-of", "json", file], { signal, windowsHide: true, timeout: 15_000, maxBuffer: 128 * 1024 });
    const data = JSON.parse(stdout);
    const video = data.streams?.find((stream) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
    if (!video?.width || !video?.height) return null;
    const duration = Number(video.duration) || Number(data.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0) return null;
    return { duration, formatDuration: Number(data.format?.duration) || duration,
      start: Number(video.start_time) || 0, comment: data.format?.tags?.comment };
  } catch (error) {
    if (signal?.aborted || error.code === "ENOENT") throw error;
    return null;
  }
}

function isJasnaLtx(comment) {
  try {
    const metadata = JSON.parse(comment);
    return typeof metadata.jasna === "string" && metadata.jasna.length > 0
      && typeof metadata.ltx?.weights === "string" && metadata.ltx.weights.length > 0;
  } catch { return false; }
}

function sameFile(left, right) {
  return right?.isFile() && left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function isWithin(file, root) {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function outputPaths(stemPath) {
  return [stemPath + LOCAL_LTX_OUTPUT_SUFFIX, stemPath + LOCAL_LTX_LEGACY_SUFFIX];
}

async function statIfPresent(file) {
  try { return await fsp.lstat(file, { bigint: true }); }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
}

function sameIndexedFile(left, right) {
  if (!left || !right) return left === right;
  return left.id === right.id && left.file_id === right.file_id && left.file_path === right.file_path
    && left.work_id === right.work_id && left.local_work_id === right.local_work_id && left.file_type === right.file_type
    && left.size === right.size && left.modified_at === right.modified_at;
}

function cachedSourceDuration(db, source) {
  const modified = Date.parse(source.modified_at);
  if (!Number.isFinite(modified) || !source.size || !hasIdentityTable(db, "video_probe_cache")) return null;
  const rows = db.prepare(`SELECT source_mtime, probe_json FROM video_probe_cache
    WHERE file_path=? AND source_size=? AND schema_version=1 AND status='ok' ORDER BY updated_at DESC`)
    .all(source.file_path, source.size);
  for (const row of rows) {
    try {
      const mtime = row.source_mtime.startsWith("library:") ? Date.parse(row.source_mtime.slice(8))
        : Math.trunc(JSON.parse(row.source_mtime)[0]);
      if (mtime !== modified) continue;
      const duration = Number(JSON.parse(row.probe_json).duration);
      if (Number.isFinite(duration) && duration > 0) return duration;
    } catch { /* An obsolete cache signature is not evidence about the missing file. */ }
  }
  return null;
}

function replaceMissingSource(db, source, target, fields) {
  const { id, work_id: workId, local_work_id: localId, file_id: oldFileId, file_path: oldPath } = source;
  const { fileId, candidate, name, title, relative, size, modified, stamp } = fields;
  const pins = db.prepare("SELECT public_id FROM intake_video_playback_ids WHERE local_work_id=? AND work_id=? AND file_id=?");
  const publicId = pins.get(localId, workId, oldFileId)?.public_id || `${workId}-file-${oldFileId}`;
  if (target) db.prepare("DELETE FROM local_files WHERE id=?").run(target.id);
  db.prepare(`UPDATE local_files SET file_id=?,file_path=?,name=?,title=?,ext='.mp4',relative_path=?,size=?,modified_at=?,playable=1,updated_at=?
    WHERE id=?`).run(fileId, candidate, name, title, relative, size, modified, stamp, id);
  db.prepare(`DELETE FROM intake_video_playback_ids WHERE local_work_id=? AND work_id=? AND file_id IN (?,?)`)
    .run(localId, workId, oldFileId, fileId);
  db.prepare("INSERT INTO intake_video_playback_ids (local_work_id,work_id,file_id,public_id) VALUES (?,?,?,?)")
    .run(localId, workId, fileId, publicId);
  db.prepare(`UPDATE local_works SET local_path=?,source_size=?,source_mtime=?,updated_at=?
    WHERE id=? AND lower(replace(local_path,char(92),'/'))=lower(?)`).run(candidate, size, modified, stamp, localId, slashPath(oldPath));
}

export function createLocalLtxIndexer({ getDb, roots, videoExtensions, relativeFromRoot, ffprobePath = "ffprobe",
  getLibrary, videoProbeService, onMetadataChanged,
  probe = (file, signal) => probeVideo(ffprobePath, file, signal), now = Date.now, onIndexChanged, warn = console.warn }) {
  const extensions = new Set(videoExtensions);
  const rootPaths = [...new Map(roots.map((root) => [pathKey(path.resolve(root)), path.resolve(root)])).values()];
  const watchRoots = rootPaths.filter((root) => !rootPaths.some((other) => other !== root && isWithin(root, other)));
  const extensionArgs = [...extensions].map(() => "lower(?)").join(",");
  const fileColumns = "id, file_id, work_id, local_work_id, file_path, file_type, size, modified_at";
  const targetQuery = `SELECT ${fileColumns} FROM local_files WHERE ${pathExpression} = lower(?) LIMIT 2`;

  function indexedSource(db, candidate, sourceStem) {
    const filenames = [...extensions].map((ext) => slashPath(path.join(path.dirname(candidate), sourceStem + ext)));
    const rows = db.prepare(`SELECT ${fileColumns} FROM local_files
      WHERE file_type='video' AND ${pathExpression} IN (${extensionArgs}) LIMIT 2`).all(...filenames);
    return rows.length === 1 && rows[0].local_work_id != null ? rows[0] : null;
  }

  async function indexOutput(output, { signal } = {}) {
    const candidate = path.resolve(output);
    const sourceStem = localLtxSourceStem(path.basename(candidate));
    if (!sourceStem || !rootPaths.some((root) => isWithin(candidate, root))) return "skipped";
    signal?.throwIfAborted();
    const db = getDb();
    if (!db) return "skipped";
    const source = indexedSource(db, candidate, sourceStem);
    if (!source) return "skipped";
    const targets = db.prepare(targetQuery).all(slashPath(candidate));
    const target = targets[0];
    if (targets.length > 1 || (target && (target.work_id !== source.work_id || target.local_work_id !== source.local_work_id
      || target.file_type !== "video"))) return "skipped";

    const original = path.resolve(source.file_path);
    try {
      const [before, input] = await Promise.all([statIfPresent(candidate), statIfPresent(original)]);
      if (!before?.isFile() || !before.size) return "skipped";
      if (input && (target || !candidate.toLowerCase().endsWith(LOCAL_LTX_OUTPUT_SUFFIX.toLowerCase()) || !input.isFile()
        || !input.size || (source.size > 0 && source.size !== Number(input.size)))) return "skipped";
      ensureRealPathWithinRoots(candidate, rootPaths, "Jasna 成片");
      ensureRealPathWithinRoots(original, rootPaths, "Jasna 原片");
      const realDirectory = fs.realpathSync.native(path.dirname(candidate));
      const stemPath = path.join(path.dirname(candidate), sourceStem);
      const alternatives = [...outputPaths(stemPath), ...[...extensions].map(ext => stemPath + ext)]
        .filter(file => pathKey(file) !== pathKey(candidate) && pathKey(file) !== pathKey(original));
      const haveAlternative = () => alternatives.some(file => fs.lstatSync(file, { throwIfNoEntry: false }));
      if (!input && haveAlternative()) return "skipped";
      if (now() - Number(before.mtimeNs / 1_000_000n) < SETTLE_MS) return "waiting";
      signal?.throwIfAborted();
      const result = await probe(candidate, signal);
      if (!result || (input && !isJasnaLtx(result.comment))) return "skipped";
      if (input) {
        const sourceVideo = await probe(original, signal);
        if (!sourceVideo || Math.abs(sourceVideo.duration - result.duration) > 0.25
          || Math.abs(sourceVideo.start - result.start) > 0.25) return "skipped";
      }
      signal?.throwIfAborted();

      db.exec("BEGIN IMMEDIATE");
      try {
        const current = indexedSource(db, candidate, sourceStem);
        const currentTargets = db.prepare(targetQuery).all(slashPath(candidate));
        const oldDuration = input ? null : cachedSourceDuration(db, source);
        if (!sameIndexedFile(source, current) || currentTargets.length > 1 || !sameIndexedFile(target, currentTargets[0])
          || (oldDuration && Math.abs(oldDuration - (result.formatDuration || result.duration)) > 0.25)) {
          db.exec("ROLLBACK");
          return "skipped";
        }
        ensureRealPathWithinRoots(original, rootPaths, "Jasna 原片");
        ensureRealPathWithinRoots(candidate, rootPaths, "Jasna 成片");
        const currentOriginal = fs.lstatSync(original, { bigint: true, throwIfNoEntry: false });
        const originalChanged = input ? !sameFile(input, currentOriginal) : Boolean(currentOriginal) || haveAlternative();
        if (originalChanged || fs.realpathSync.native(path.dirname(candidate)) !== realDirectory
          || !sameFile(before, fs.lstatSync(candidate, { bigint: true }))) {
          db.exec("ROLLBACK");
          return "waiting";
        }
        const name = path.basename(candidate), title = path.parse(name).name;
        const fileId = target?.file_id || `v_${Buffer.from(candidate).toString("base64url")}`;
        const stamp = new Date(now()).toISOString();
        const relative = relativeFromRoot(candidate), size = Number(before.size);
        const modified = new Date(Number(before.mtimeNs / 1_000_000n)).toISOString();
        preserveVideoPlaybackIds(db, source.work_id, source.local_work_id);
        if (!input) {
          replaceMissingSource(db, source, target, { fileId, candidate, name, title, relative, size, modified, stamp });
          db.exec("COMMIT");
          return "replaced";
        }
        db.prepare(`INSERT INTO local_files (work_id,local_work_id,file_id,file_type,file_path,name,title,ext,
          relative_path,size,modified_at,playable,sort_order,created_at,updated_at)
          VALUES (?,?,?,'video',?,?,?,'.mp4',?,?,?,1,
            (SELECT coalesce(max(sort_order), -1)+1 FROM local_files WHERE local_work_id=? AND file_type='video'),?,?)`)
          .run(source.work_id, source.local_work_id, fileId, candidate, name, title, relative, size, modified, source.local_work_id, stamp, stamp);
        const publicId = `${source.work_id}-ltx-${createHash("sha256").update(fileId).digest("hex").slice(0, 20)}`;
        db.prepare("INSERT INTO intake_video_playback_ids (local_work_id,work_id,file_id,public_id) VALUES (?,?,?,?)")
          .run(source.local_work_id, source.work_id, fileId, publicId);
        db.exec("COMMIT");
        return "indexed";
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code) || error.statusCode === 400) return "skipped";
      throw error;
    }
  }

  const pending = new Map();
  const watchers = new Map();
  const abort = new AbortController();
  let timer, active;
  let backfill, nextBackfill = 0, lastLibrary;
  let cursor = 0, scanAfter = 0, watchAfter = 0;
  let refreshPending = false;

  function enqueue(file) {
    if (abort.signal.aborted || pending.size >= MAX_PENDING || !localLtxSourceStem(path.basename(file))) return;
    if (!pending.has(file)) pending.set(file, 0);
  }

  function watchLibraries() {
    if (process.platform !== "win32" || now() < watchAfter) return;
    watchAfter = now() + 60_000;
    for (const root of watchRoots) {
      if (watchers.has(root)) continue;
      try {
        const watcher = fs.watch(root, { recursive: true, persistent: false }, (event, name) => {
          if (!name) return;
          const changedPath = path.resolve(root, name);
          const file = path.parse(changedPath);
          const sourceStem = localLtxSourceStem(file.base);
          if (sourceStem) enqueue(changedPath);
          if (event === "rename" && (sourceStem || extensions.has(file.ext.toLowerCase()))) {
            // Removing either competing output can make its sibling eligible for indexing.
            for (const output of outputPaths(path.join(file.dir, sourceStem || file.name))) {
              if (pathKey(output) !== pathKey(changedPath)) enqueue(output);
            }
          }
        });
        watchers.set(root, watcher);
        watcher.on("error", () => watcher.close());
        watcher.on("close", () => watchers.delete(root));
      } catch { /* The indexed-path sweep also covers disconnected or unwatched roots. */ }
    }
  }

  async function sweep() {
    if (now() < scanAfter) return;
    const db = getDb();
    if (!db) return;
    const rows = db.prepare(`SELECT id, file_path FROM local_files WHERE id>? AND file_type='video' AND local_work_id IS NOT NULL
      ORDER BY id LIMIT ?`).all(cursor, BATCH_SIZE);
    for (let offset = 0; offset < rows.length && pending.size < MAX_PENDING; offset += 8) {
      abort.signal.throwIfAborted();
      const group = rows.slice(offset, offset + 8);
      await Promise.all(group.map(async ({ file_path }) => {
        if (!path.isAbsolute(file_path) || localLtxSourceStem(path.basename(file_path))
          || !rootPaths.some((root) => isWithin(file_path, root))) return;
        const source = path.parse(file_path);
        for (const output of outputPaths(path.join(source.dir, source.name))) {
          if ((await fsp.lstat(output).catch(() => null))?.isFile()) enqueue(output);
        }
      }));
      cursor = group.at(-1).id;
    }
    if (!rows.length) {
      cursor = 0;
      scanAfter = now() + RESCAN_GAP_MS;
    }
  }

  async function tick() {
    watchLibraries();
    let checked = 0;
    for (const [file, due] of pending) {
      if (due > now()) continue;
      abort.signal.throwIfAborted();
      // Keep a failed or settling path queued without monopolizing the next tick.
      pending.set(file, now() + SETTLE_MS);
      const result = await indexOutput(file, { signal: abort.signal }).catch((error) => {
        if (abort.signal.aborted) throw error;
        warn("[local-ltx] import deferred:", error.code || error.message);
        return "waiting";
      });
      if (result !== "waiting") pending.delete(file);
      if (result === "indexed" || result === "replaced") refreshPending = true;
      if (++checked >= 4) break;
    }
    // Deferred publication must not prevent discovery of the next directory.
    if (refreshPending && !abort.signal.aborted) refreshPending = !tryRefreshLibrary(onIndexChanged);
    await sweep();
  }

  function start() {
    if (timer || abort.signal.aborted) return;
    timer = setInterval(() => {
      if (getLibrary && videoProbeService && !backfill && (getLibrary() !== lastLibrary || now() >= nextBackfill)) {
        lastLibrary = getLibrary();
        backfill = backfillJasna({ getLibrary, roots: rootPaths, videoProbeService, onMetadataChanged, signal: abort.signal })
          .catch((error) => warn("[local-ltx] metadata deferred:", error.code || error.message))
          .then((result) => {
            backfill = null;
            nextBackfill = result?.busy ? now() : now() + RESCAN_GAP_MS;
          });
      }
      if (active) return;
      active = tick().catch((error) => {
        if (!abort.signal.aborted) warn("[local-ltx] scan deferred:", error.code || error.message);
      }).finally(() => { active = null; });
    }, TICK_MS);
    timer.unref();
  }

  function beginStop() {
    abort.abort();
    clearInterval(timer);
    for (const watcher of watchers.values()) watcher.close();
    pending.clear();
  }

  async function stop() {
    beginStop();
    await Promise.all([active, backfill]);
  }

  return { indexOutput, start, beginStop, stop };
}
