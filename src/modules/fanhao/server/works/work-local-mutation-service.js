import fs from "node:fs";
import path from "node:path";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";
import { localPathLookup } from "../library/core-db-service.js";
import { createWorkDeleteJournal } from "./work-delete-journal.js";

function deletePathKey(value) {
  return path.resolve(value.trim().replaceAll("/", path.sep)).toLowerCase();
}

// SQLite lower() only folds ASCII. Widen the indexed range before a non-ASCII
// letter with case variants and compare the complete path in JavaScript.
function ownershipRange(key) {
  const normalized = key.replaceAll("\\", "/");
  let length = 0;
  for (const letter of normalized) {
    if (letter > "\x7f" && letter.toUpperCase() !== letter.toLowerCase()) {
      const prefix = normalized.slice(0, length);
      return [prefix, prefix + "\u{10ffff}"];
    }
    length += letter.length;
  }
  // '0' immediately follows '/' in SQLite's binary ordering.
  return [normalized, normalized + "0"];
}

function readDeleteOwnership(db, workIds) {
  const byWork = new Map();
  const subtrees = new Map();
  const exact = new Map();
  const removed = new Set();
  const rows = db.prepare(`SELECT id, work_id, local_path FROM local_works
    WHERE work_id IN (SELECT value FROM json_each(?)) AND local_path <> '' ORDER BY id`).all(JSON.stringify(workIds));
  for (const row of rows) {
    if (!byWork.has(row.work_id)) byWork.set(row.work_id, []);
    byWork.get(row.work_id).push(row);
    subtrees.set(deletePathKey(row.local_path), []);
  }

  function record(row, value) {
    const key = deletePathKey(value);
    for (let end = key.length; end > 0; end = key.lastIndexOf(path.sep, end - 1)) {
      const owners = subtrees.get(key.slice(0, end));
      if (!owners) continue;
      owners.push(row);
      if (!exact.has(key)) exact.set(key, new Set());
      exact.get(key).add(row);
    }
  }
  let loaded = false;
  function loadClaims() {
    if (loaded) return;
    const ranges = new Map([...subtrees.keys()].map(ownershipRange));
    for (const [select, column] of [
      ["SELECT id, work_id, local_path FROM local_works", "local_path"],
      ["SELECT local_work_id AS id, work_id, file_path FROM local_files", "file_path"]
    ]) {
      const { key, irregular } = localPathLookup(column);
      const scoped = db.prepare(`${select} WHERE ${key} >= ? AND ${key} < ? AND NOT (${irregular})`);
      for (const [start, end] of ranges) {
        for (const row of scoped.iterate(start, end)) record(row, row[column]);
      }
      for (const row of db.prepare(`${select} WHERE ${irregular}`).iterate()) {
        if (row[column]) record(row, row[column]);
      }
    }
    loaded = true;
  }

  return {
    rowsFor: workId => (byWork.get(workId) || []).filter(row => !removed.has(row.id)),
    at(file) {
      loadClaims();
      return [...(exact.get(deletePathKey(file)) || [])].filter(row => !removed.has(row.id));
    },
    shared(folder, workId) {
      loadClaims();
      return subtrees.get(deletePathKey(folder)).some(row => row.work_id !== workId && !removed.has(row.id));
    },
    forget: rows => rows.forEach(row => removed.add(row.id))
  };
}

export function assertWorkTagCorrectionIdle(db, workId) {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='media_intake_jobs'").get();
  if (!table) return;
  const job = db.prepare(`SELECT id FROM media_intake_jobs
    WHERE state IN ('working','committed') AND json_extract(plan_json,'$.workId')=?
      AND json_extract(plan_json,'$.correction.videoId') IS NOT NULL LIMIT 1`).get(Number(workId));
  if (!job) return;
  const error = new Error(`该作品的视频标签订正尚未完成，请在洗版工作台的迁移记录中定位任务 ${job.id}，完成后再修改 A 标记`);
  error.statusCode = 409;
  throw error;
}

export function createWorkLocalMutationService({
  ensureLibraryDirectoryPath,
  getCoreDb,
  getWorkById,
  hasCoreDb,
  invalidateLibraryDerivedCaches,
  invalidateTableStamp,
  invalidateWorkCodeIndex,
  libraryOpenRoots,
  localWorkMarkerKey,
  markerDirectoryName,
  pathWithinRoot,
  publicWork,
  reconcileDeletedLocalWorks,
  relativeFromRoot,
  replacePathPrefix,
  resolveLibraryPersonByPublicId,
  resolveLibraryWorkByPublicId,
  safeStat,
  resetWorkSearch,
  uniqueTextArray,
  workHasLocalMarker
}) {
  const deleteJournal = createWorkDeleteJournal({ ensureLibraryDirectoryPath, removeEmptyLibraryParents });

  function recoverLocalDeletes() {
    // A temporarily unavailable core database must not prevent cached browsing.
    try { if (hasCoreDb()) deleteJournal.recover(getCoreDb()); }
    catch (error) { console.warn("[FanHao] 无法检查作品删除恢复记录", error.message); }
  }
  function updateMemoryWorkPath(work, oldDir, newDir) {
    work.directoryName = path.basename(newDir);
    work.relativePath = relativeFromRoot(newDir);
    for (const file of [...(work.videos || []), ...(work.images || []), ...(work.infos || [])]) {
      file.path = replacePathPrefix(file.path, oldDir, newDir);
      file.relativePath = relativeFromRoot(file.path);
    }
  }

  function assertLocalPathsNotReserved(db, rows) {
    const hasReservations = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'work_move_path_reservations'")
      .get();
    if (!hasReservations) return;
    const findReservation = db.prepare(`
      SELECT job_id FROM work_move_path_reservations r
      WHERE r.released_at = ''
        AND (
          r.work_id = CAST(? AS TEXT)
          OR r.local_work_id = ?
          OR r.old_path_key = lower(rtrim(replace(COALESCE(?, ''), char(92), '/'), '/'))
          OR r.new_path_key = lower(rtrim(replace(COALESCE(?, ''), char(92), '/'), '/'))
        )
      ORDER BY created_at, job_id LIMIT 1
    `);
    for (const row of rows || []) {
      const reservation = findReservation.get(row.work_id, Number(row.id), row.local_path, row.local_path);
      if (!reservation) continue;
      const error = new Error(`作品正在迁移，暂时不能修改本地文件：${reservation.job_id}`);
      error.statusCode = 409;
      throw error;
    }
  }

  function setWorkLocalMarker(workId, marker, enabled) {
    const key = localWorkMarkerKey(marker);
    if (!key) {
      const error = new Error("暂时只支持 A 标记");
      error.statusCode = 400;
      throw error;
    }
    const work = resolveLibraryWorkByPublicId(workId);
    if (!work || work.missingLocal) {
      const error = new Error("作品不存在");
      error.statusCode = 404;
      throw error;
    }
    if (!hasCoreDb()) {
      const error = new Error("core DB 不可用");
      error.statusCode = 500;
      throw error;
    }

    const db = getCoreDb();
    const row = db
      .prepare(
        `
        SELECT id, local_path, source_info_path
        FROM local_works
        WHERE work_id = ?
          AND local_path IS NOT NULL
          AND local_path <> ''
        ORDER BY id
        LIMIT 1
        `
      )
      .get(Number(work.id));
    if (!row?.local_path) {
      const error = new Error("这个作品没有本地文件夹");
      error.statusCode = 404;
      throw error;
    }

    // Preserve the exact indexed directory name, including trailing spaces.
    const oldDir = path.resolve(row.local_path);
    const stat = safeStat(oldDir);
    if (!stat?.isDirectory()) {
      const error = new Error("本地作品文件夹不存在");
      error.statusCode = 404;
      throw error;
    }
    const roots = libraryOpenRoots();
    ensureRealPathWithinRoots(oldDir, roots, "作品文件夹");

    const oldBase = path.basename(oldDir);
    const newBase = markerDirectoryName(oldBase, key, Boolean(enabled));
    if (!newBase || newBase === oldBase) {
      return { changed: false, marker: key, enabled: workHasLocalMarker(work, key), work: publicWork(work, true) };
    }

    const newDir = path.join(path.dirname(oldDir), newBase);
    ensureRealPathWithinRoots(newDir, roots, "目标文件夹");
    if (fs.existsSync(newDir)) {
      const error = new Error(`目标文件夹已存在：${relativeFromRoot(newDir)}`);
      error.statusCode = 409;
      throw error;
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      const localWorkId = Number(row.id);
      const lockedRow = db.prepare("SELECT id, work_id, local_path, source_info_path FROM local_works WHERE id = ? AND work_id = ?").get(localWorkId, Number(work.id));
      if (!lockedRow || path.resolve(String(lockedRow.local_path || "")).toLowerCase() !== path.resolve(oldDir).toLowerCase()) {
        const error = new Error("作品本地路径已被其他操作修改");
        error.statusCode = 409;
        throw error;
      }
      assertLocalPathsNotReserved(db, [lockedRow]);
      assertWorkTagCorrectionIdle(db, work.id);
      try {
        fs.renameSync(oldDir, newDir);
      } catch (error) {
        const wrapped = new Error(`重命名文件夹失败：${error.message}`);
        wrapped.statusCode = 500;
        throw wrapped;
      }

      const now = new Date().toISOString();
      const fileRows = db.prepare("SELECT id, file_path FROM local_files WHERE local_work_id = ?").all(localWorkId);
      const imageRows = db
        .prepare("SELECT id, local_path FROM fanhao_images.images WHERE owner_type = 'work' AND owner_id = ? AND local_path IS NOT NULL AND local_path <> ''")
        .all(Number(work.id));
      db
        .prepare(
          `
          UPDATE local_works
          SET local_path = ?,
              source_info_path = CASE
                WHEN source_info_path IS NOT NULL AND source_info_path <> '' THEN ?
                ELSE source_info_path
              END,
              updated_at = ?
          WHERE id = ?
          `
        )
        .run(newDir, replacePathPrefix(lockedRow.source_info_path || "", oldDir, newDir), now, localWorkId);
      const updateFile = db.prepare("UPDATE local_files SET file_path = ?, relative_path = ?, updated_at = ? WHERE id = ?");
      for (const fileRow of fileRows) {
        const nextPath = replacePathPrefix(fileRow.file_path, oldDir, newDir);
        updateFile.run(nextPath, relativeFromRoot(nextPath), now, fileRow.id);
      }
      const updateImage = db.prepare("UPDATE fanhao_images.images SET local_path = ?, updated_at = ? WHERE id = ?");
      for (const imageRow of imageRows) {
        updateImage.run(replacePathPrefix(imageRow.local_path, oldDir, newDir), now, imageRow.id);
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      try {
        if (fs.existsSync(newDir) && !fs.existsSync(oldDir)) fs.renameSync(newDir, oldDir);
      } catch {}
      throw error;
    }

    updateMemoryWorkPath(work, oldDir, newDir);
    invalidateLibraryDerivedCaches();
    return { changed: true, marker: key, enabled: workHasLocalMarker(work, key), work: publicWork(work, true) };
  }

  const parentRetries = new Map();
  const retryDelays = [250, 1000, 3000, 8000, 15000];

  function retryParentCleanup(current, directory, attempt, error) {
    if (error.code === "ENOENT") return;
    const notEmpty = error.code === "ENOTEMPTY" || error.code === "EEXIST";
    const busy = ["EBUSY", "EPERM", "EACCES"].includes(error.code);
    if (!directory || attempt >= retryDelays.length || !(notEmpty || busy)) {
      if (notEmpty) {
        try { if (fs.readdirSync(current).length) return; }
        catch (readError) { if (readError.code === "ENOENT") return; }
      }
      console.warn(`[FanHao] 作品上级目录清理失败：${current} (${error.code || error.message})`);
      return;
    }
    const key = deletePathKey(current);
    // A share can report ENOTEMPTY *and* list the just-deleted child. Only
    // atomic rmdir decides emptiness. The last sibling gets a fresh retry
    // window even if an earlier deletion already scheduled this directory.
    clearTimeout(parentRetries.get(key));
    const timer = setTimeout(() => {
      parentRetries.delete(key);
      pruneEmptyDirectory(current, directory, attempt + 1);
    }, retryDelays[attempt]).unref();
    parentRetries.set(key, timer);
  }

  function removeEmptyLibraryParents(filePath, expected) {
    return pruneEmptyDirectory(path.dirname(path.resolve(filePath)), expected);
  }

  function pruneEmptyDirectory(current, expected, attempt = 0) {
    const roots = libraryOpenRoots().map(root => path.resolve(root));
    const removed = [];
    while (current !== path.dirname(current)) {
      // A configured root may itself be inside a second, broader library.
      if (roots.some(root => path.relative(root, current) === "" || pathWithinRoot(root, current))) break;
      const root = roots.find(root => pathWithinRoot(current, root));
      if (!root) break;
      let directory;
      try {
        directory = fs.lstatSync(current, { bigint: true, throwIfNoEntry: false });
        if (!directory?.isDirectory() || directory.isSymbolicLink() || !directory.ino) break;
        if (expected && (expected.dev !== directory.dev || expected.ino !== directory.ino ||
          expected.birthtimeNs !== directory.birthtimeNs)) break;
        // Mapped drives resolve to UNC paths. Reject redirects below the root.
        const physical = path.resolve(fs.realpathSync.native(root), path.relative(root, current));
        if (path.relative(physical, fs.realpathSync.native(current)) !== "") break;
        // Let the filesystem decide atomically. A share can return a cached
        // directory listing after the last staged child has been removed.
        fs.rmdirSync(current);
      } catch (error) {
        retryParentCleanup(current, directory, attempt, error);
        break;
      }
      const key = deletePathKey(current);
      clearTimeout(parentRetries.get(key));
      parentRetries.delete(key);
      removed.push(relativeFromRoot(current));
      current = path.dirname(current);
      expected = null;
      attempt = 0;
    }
    return removed;
  }

  function clearLocalDbRows(db, localWorkRows) {
    const rows = [...new Map(localWorkRows.map(row => [row.id, row])).values()];
    const deleteFiles = db.prepare("DELETE FROM local_files WHERE local_work_id = ?");
    const deleteLocalWork = db.prepare("DELETE FROM local_works WHERE id = ?");
    const updateWork = db.prepare("UPDATE works SET updated_at = ? WHERE id = ?");
    const now = new Date().toISOString();
    for (const row of rows) {
      deleteFiles.run(row.id);
      if (deleteLocalWork.run(row.id).changes !== 1) throw new Error("作品索引已改变，停止删除");
    }
    for (const workId of new Set(rows.map(row => row.work_id))) updateWork.run(now, workId);
  }

  function planLocalDelete(db, coreWorkId, ownership, stage, rowsToClear, deletedPaths, missingPaths) {
    const rows = ownership.rowsFor(coreWorkId);
    if (!rows.length) throw Object.assign(new Error("这个作品没有本地文件夹"), { statusCode: 404 });
    assertLocalPathsNotReserved(db, rows);
    const workFiles = db.prepare(`SELECT file_path FROM local_files
      WHERE local_work_id=? AND file_path IS NOT NULL AND file_path<>'' ORDER BY id`);
    const roots = libraryOpenRoots();
    const statOf = file => fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
    const stageFile = file => {
      if (ownership.at(file).some(row => row.work_id !== coreWorkId)) return;
      const stat = statOf(file);
      if (!stat) return missingPaths.push(file);
      if (!stat.isFile()) throw Object.assign(new Error("作品文件记录不是普通文件"), { statusCode: 400 });
      stage(file, stat);
      deletedPaths.push(relativeFromRoot(file));
    };

    rowsToClear.push(...rows);
    const stagedFolders = [];
    const targets = rows.map(row => ({ row, target: ensureLibraryDirectoryPath(row.local_path, "作品文件夹") }));
    for (const { row, target } of targets.sort((a, b) => a.target.length - b.target.length)) {
      if (stagedFolders.some(folder => pathWithinRoot(target, folder))) continue;
      if (roots.some(root => path.relative(root, target) === "" || pathWithinRoot(root, target))) {
        throw Object.assign(new Error("拒绝删除资料库根目录"), { statusCode: 400 });
      }
      const stat = statOf(target);
      if (!stat) {
        missingPaths.push(target);
        rowsToClear.push(...ownership.at(target).filter(owner => owner.local_path));
      } else if (stat.isDirectory() && ownership.shared(target, coreWorkId)) {
        for (const { file_path } of workFiles.all(row.id)) {
          const file = ensureLibraryDirectoryPath(file_path, "作品文件");
          if (!pathWithinRoot(file, target)) {
            throw Object.assign(new Error("作品文件不在作品文件夹内"), { statusCode: 400 });
          }
          stageFile(file);
        }
      } else if (stat.isDirectory()) {
        stage(target, stat);
        stagedFolders.push(target);
        deletedPaths.push(relativeFromRoot(target));
      } else stageFile(target);
    }
    if (rowsToClear.length > rows.length) assertLocalPathsNotReserved(db, rowsToClear.slice(rows.length));
  }

  function deleteWorkLocalFiles(workId, options = {}, batch) {
    const work = resolveLibraryWorkByPublicId(workId);
    if (!work || work.missingLocal) {
      const error = new Error("作品本地文件不存在");
      error.statusCode = 404;
      throw error;
    }
    if (!hasCoreDb()) {
      const error = new Error("core DB 不可用");
      error.statusCode = 500;
      throw error;
    }

    const coreWorkId = Number(work.id);
    if (!Number.isFinite(coreWorkId)) {
      const error = new Error("作品编号无效");
      error.statusCode = 400;
      throw error;
    }

    const db = getCoreDb();
    const deletedPaths = [];
    const missingPaths = [];
    const localWorkRowsToClear = [];
    let ownership;
    const emptyRemovedPaths = deleteJournal.execute(db, coreWorkId, stage => {
      if (batch) {
        const version = db.prepare("PRAGMA main.data_version").get().data_version;
        if (batch.version !== version) {
          batch.ownership = readDeleteOwnership(db, batch.ids);
          batch.version = version;
        }
      }
      ownership = batch?.ownership ?? readDeleteOwnership(db, [coreWorkId]);
      planLocalDelete(db, coreWorkId, ownership, stage, localWorkRowsToClear, deletedPaths, missingPaths);
    }, () => clearLocalDbRows(db, localWorkRowsToClear));
    // Missing targets have no staged entry, so the journal cannot prune their
    // parents. Only do this once the catalog transaction has committed.
    for (const file of missingPaths) emptyRemovedPaths.push(...removeEmptyLibraryParents(file));
    ownership.forget(localWorkRowsToClear);
    invalidateWorkCodeIndex();
    resetWorkSearch();
    invalidateTableStamp("local_works", "local_files", "work_info");
    const clearedWorkIds = [...new Set(localWorkRowsToClear.map((row) => String(row.work_id)))];
    if (options.refresh !== false) reconcileDeletedLocalWorks(clearedWorkIds);

    const missingWork = {
      ...work,
      missingLocal: true,
      relativePath: "",
      videos: [],
      images: [],
      infos: [],
      videoCount: 0,
      playableCount: 0,
      imageCount: 0,
      infoCount: 0
    };

    return {
      deleted: localWorkRowsToClear.length > 0,
      deletedPaths,
      missingPaths: missingPaths.map(file => relativeFromRoot(file)),
      emptyRemovedPaths: uniqueTextArray(emptyRemovedPaths, { maxLength: 260, maxItems: 80 }),
      clearedWorkIds,
      work: publicWork(missingWork, true)
    };
  }

  function deletePersonLocalFiles(personId, options = {}) {
    const person = resolveLibraryPersonByPublicId(personId);
    if (!person) {
      const error = new Error("人物不存在或没有本地作品");
      error.statusCode = 404;
      throw error;
    }
    if (!hasCoreDb()) {
      const error = new Error("core DB 不可用");
      error.statusCode = 500;
      throw error;
    }

    const hasRequestedWorkIds = Object.prototype.hasOwnProperty.call(options, "workIds");
    if (hasRequestedWorkIds && !Array.isArray(options.workIds)) {
      const error = new Error("workIds 必须是数组");
      error.statusCode = 400;
      throw error;
    }
    const requestedWorkIds = Array.isArray(options.workIds)
      ? [...new Set(options.workIds.map((workId) => String(workId || "").trim()).filter(Boolean))]
      : [];
    if (hasRequestedWorkIds && !requestedWorkIds.length) {
      const error = new Error("请选择要删除的作品");
      error.statusCode = 400;
      throw error;
    }
    const candidateWorkIds = requestedWorkIds.length
      ? requestedWorkIds
      : [...new Set([...(person.works || [])].map((workId) => String(workId)))];
    const workIds = candidateWorkIds.filter((workId) => {
      const work = getWorkById(workId);
      return work && !work.missingLocal;
    });
    if (!workIds.length) {
      const error = new Error("这个人物没有可删除的本地作品");
      error.statusCode = 404;
      throw error;
    }

    const deleted = [];
    const failed = [];
    const emptyRemovedPaths = [];
    const clearedWorkIds = new Set();
    const batch = { ids: workIds.map(id => Number(getWorkById(id).id)) };
    for (const workId of workIds) {
      if (clearedWorkIds.has(String(workId))) continue;
      const work = getWorkById(workId);
      try {
        const result = deleteWorkLocalFiles(workId, { refresh: false }, batch);
        for (const clearedWorkId of result.clearedWorkIds || []) clearedWorkIds.add(String(clearedWorkId));
        deleted.push({
          workId: String(workId),
          title: work?.title || work?.directoryName || String(workId),
          deletedPaths: result.deletedPaths || [],
          missingPaths: result.missingPaths || [],
          clearedWorkIds: result.clearedWorkIds || [String(workId)]
        });
        emptyRemovedPaths.push(...(result.emptyRemovedPaths || []));
      } catch (error) {
        failed.push({
          workId: String(workId),
          title: work?.title || work?.directoryName || String(workId),
          error: error.message || "删除失败"
        });
      }
    }

    reconcileDeletedLocalWorks([...clearedWorkIds]);
    const successfulRequestedCount = workIds.filter((workId) => clearedWorkIds.has(String(workId))).length;
    return {
      requestedCount: workIds.length,
      deletedCount: successfulRequestedCount,
      failedCount: failed.length,
      deleted,
      failed,
      emptyRemovedPaths: uniqueTextArray(emptyRemovedPaths, { maxLength: 260, maxItems: 80 })
    };
  }

  return {
    recoverLocalDeletes,
    deletePersonLocalFiles,
    deleteWorkLocalFiles,
    setWorkLocalMarker
  };
}
