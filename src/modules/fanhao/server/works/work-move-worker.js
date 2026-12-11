import fs from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";

const RETRYABLE_CODES = new Set(["EPERM", "EBUSY", "ENOTEMPTY", "EACCES"]);
const VERIFY_SAMPLE_BYTES = 64 * 1024;
const VERIFY_BUFFER_BYTES = 1024 * 1024;

function validateWorkerPaths(...paths) {
  const roots = Array.isArray(workerData.allowedRoots) ? workerData.allowedRoots : [];
  if (!roots.length) throw new Error("文件移动计划缺少可信资料库根目录，拒绝执行");
  for (const filePath of paths.filter(Boolean)) ensureRealPathWithinRoots(filePath, roots, "文件移动路径");
}

function delay(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

async function pathType(filePath) {
  try {
    validateWorkerPaths(filePath);
    const stat = await fs.promises.stat(filePath);
    return stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "other";
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
}

async function renameWithRetry(sourcePath, targetPath, attempts = 8, delayMs = 450, preflight) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      validateWorkerPaths(sourcePath, targetPath);
      preflight?.();
      await fs.promises.rename(sourcePath, targetPath);
      return attempt;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE_CODES.has(String(error?.code || "").toUpperCase()) || attempt >= attempts) throw error;
      await delay(delayMs);
    }
  }
  throw lastError;
}

async function collectTree(rootPath) {
  validateWorkerPaths(rootPath);
  const directories = [""];
  const files = [];
  const pending = [""];
  while (pending.length) {
    const relativeDirectory = pending.pop();
    const absoluteDirectory = path.join(rootPath, relativeDirectory);
    validateWorkerPaths(absoluteDirectory);
    const entries = await fs.promises.readdir(absoluteDirectory, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = path.join(relativeDirectory, entry.name);
      if (entry.isDirectory()) {
        directories.push(relativePath);
        pending.push(relativePath);
      } else if (entry.isFile()) {
        const absoluteFile = path.join(rootPath, relativePath);
        validateWorkerPaths(absoluteFile);
        const stat = await fs.promises.stat(absoluteFile);
        files.push({ relativePath, size: Number(stat.size || 0), mtimeMs: Number(stat.mtimeMs || 0) });
      } else {
        throw new Error(`不支持移动特殊文件：${relativePath}`);
      }
    }
  }
  directories.sort((left, right) => left.length - right.length);
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  return {
    directories,
    files,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0)
  };
}

async function sameFile(targetPath, sourcePath, sourceFile) {
  try {
    validateWorkerPaths(targetPath);
    const stat = await fs.promises.stat(targetPath);
    if (!stat.isFile() || Number(stat.size || 0) !== sourceFile.size) return false;
    const [sourceSample, targetSample] = await Promise.all([
      sampleFile(sourcePath, sourceFile.size),
      sampleFile(targetPath, sourceFile.size)
    ]);
    return sourceSample.equals(targetSample) && Boolean(compareFileContents(sourcePath, targetPath, sourceFile.size));
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function sampleFile(filePath, size) {
  validateWorkerPaths(filePath);
  if (size <= 0) return Buffer.alloc(0);
  const sampleLength = Math.min(size, VERIFY_SAMPLE_BYTES);
  const offsets = [...new Set([0, Math.max(0, Math.floor((size - sampleLength) / 2)), Math.max(0, size - sampleLength)])];
  const handle = await fs.promises.open(filePath, "r");
  try {
    const samples = [];
    for (const offset of offsets) {
      const buffer = Buffer.allocUnsafe(sampleLength);
      const { bytesRead } = await handle.read(buffer, 0, sampleLength, offset);
      if (bytesRead !== sampleLength) throw new Error(`文件读取不完整：${filePath}`);
      samples.push(buffer);
    }
    return Buffer.concat(samples);
  } finally {
    await handle.close();
  }
}

function sameVersion(stat, before, relocated = false) {
  return stat?.ino && stat.ino === before.ino && stat.dev === before.dev && stat.size === before.size
    && stat.mtimeNs === before.mtimeNs && (relocated || stat.ctimeNs === before.ctimeNs);
}

function readChunk(handle, buffer, length, position) {
  let offset = 0;
  while (offset < length) {
    const count = fs.readSync(handle, buffer, offset, length - offset, position + offset);
    if (!count) return false;
    offset += count;
  }
  return true;
}

function compareFileContents(sourcePath, targetPath, size) {
  validateWorkerPaths(sourcePath, targetPath);
  const source = fs.openSync(sourcePath, "r");
  let target;
  try {
    target = fs.openSync(targetPath, "r");
    const sourceStat = fs.fstatSync(source, { bigint: true }), targetStat = fs.fstatSync(target, { bigint: true });
    if (!sourceStat.isFile() || !targetStat.isFile() || sourceStat.size !== BigInt(size) || targetStat.size !== sourceStat.size) return null;
    const capacity = Math.min(VERIFY_BUFFER_BYTES, size);
    const sourceBuffer = Buffer.allocUnsafe(capacity), targetBuffer = Buffer.allocUnsafe(capacity);
    for (let position = 0; position < size; position += capacity) {
      const count = Math.min(capacity, size - position);
      if (!readChunk(source, sourceBuffer, count, position) || !readChunk(target, targetBuffer, count, position)
        || !sourceBuffer.subarray(0, count).equals(targetBuffer.subarray(0, count))) return null;
    }
    if (!sameVersion(fs.fstatSync(source, { bigint: true }), sourceStat)
      || !sameVersion(fs.fstatSync(target, { bigint: true }), targetStat)) return null;
    return { sourceStat, targetStat };
  } finally {
    try { if (target !== undefined) fs.closeSync(target); }
    finally { fs.closeSync(source); }
  }
}

async function matchingContent(sourcePath, targetPath, files, targetFiles, proof) {
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  parentPort.postMessage({ type: "progress", phase: "verifying", completedFiles: 0, totalFiles: files.length, completedBytes: 0, totalBytes });
  await delay(Number(workerData.delayBeforeVerificationMs || 0));
  validateWorkerPaths(sourcePath, targetPath);
  let completedBytes = 0;
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const target = targetFiles.get(file.relativePath.toLowerCase());
    if (!target || target.size !== file.size) return false;
    const sourceFile = path.join(sourcePath, file.relativePath), targetFile = path.join(targetPath, target.relativePath);
    if (proof) {
      const state = compareFileContents(sourceFile, targetFile, file.size);
      if (!state) return false;
      proof.push({ sourceRelative: file.relativePath, targetRelative: target.relativePath, ...state });
    } else {
      const [sourceSample, targetSample] = await Promise.all([sampleFile(sourceFile, file.size), sampleFile(targetFile, target.size)]);
      if (!sourceSample.equals(targetSample)) return false;
    }
    completedBytes += file.size;
    parentPort.postMessage({ type: "progress", phase: "verifying", completedFiles: index + 1, totalFiles: files.length, completedBytes, totalBytes });
  }
  validateWorkerPaths(sourcePath, targetPath);
  return true;
}

async function copyTree(sourcePath, stagingPath) {
  const tree = await collectTree(sourcePath);
  let completedFiles = 0;
  let completedBytes = 0;
  parentPort.postMessage({ type: "progress", phase: "copying", completedFiles, completedBytes, totalFiles: tree.files.length, totalBytes: tree.totalBytes });

  for (const relativeDirectory of tree.directories) {
    const targetDirectory = path.join(stagingPath, relativeDirectory);
    validateWorkerPaths(targetDirectory);
    await fs.promises.mkdir(targetDirectory, { recursive: true });
  }
  for (const file of tree.files) {
    const sourceFile = path.join(sourcePath, file.relativePath);
    const targetFile = path.join(stagingPath, file.relativePath);
    if (!(await sameFile(targetFile, sourceFile, file))) {
      const temporaryFile = `${targetFile}.fanhao-part`;
      validateWorkerPaths(sourceFile, targetFile, temporaryFile);
      await fs.promises.rm(temporaryFile, { force: true });
      validateWorkerPaths(sourceFile, targetFile, temporaryFile);
      await fs.promises.copyFile(sourceFile, temporaryFile);
      await renameWithRetry(temporaryFile, targetFile, process.platform === "win32" ? 8 : 2, 100);
      if (file.mtimeMs > 0) {
        const modifiedAt = new Date(file.mtimeMs);
        validateWorkerPaths(targetFile);
        await fs.promises.utimes(targetFile, modifiedAt, modifiedAt);
      }
    }
    completedFiles += 1;
    completedBytes += file.size;
    parentPort.postMessage({ type: "progress", phase: "copying", completedFiles, completedBytes, totalFiles: tree.files.length, totalBytes: tree.totalBytes });
    await delay(Number(workerData.delayPerFileMs || 0));
  }
  return tree;
}

async function verifyTrees(sourcePath, targetPath, { allowExtraTarget = false, sampleOnly = false } = {}) {
  const [source, target] = await Promise.all([collectTree(sourcePath), collectTree(targetPath)]);
  if (!allowExtraTarget && (source.files.length !== target.files.length || source.totalBytes !== target.totalBytes)) return null;
  const targetFiles = new Map(target.files.map((file) => [file.relativePath.toLowerCase(), file]));
  if (targetFiles.size !== target.files.length || new Set(source.files.map((file) => file.relativePath.toLowerCase())).size !== source.files.length) return null;
  const files = sampleOnly ? null : [];
  const directories = sampleOnly ? null : source.directories.map((relative) => ({
    relative, stat: fs.lstatSync(path.join(sourcePath, relative), { bigint: true })
  }));
  const targetRoot = sampleOnly ? null : fs.lstatSync(targetPath, { bigint: true });
  return await matchingContent(sourcePath, targetPath, source.files, targetFiles, files)
    ? { sourcePath, targetPath, targetRoot, directories, files } : null;
}

function assertVerifiedTreeCurrent(proof, targetPath = proof.targetPath, sourcePath = proof.sourcePath) {
  const { directories, files } = proof;
  validateWorkerPaths(sourcePath, targetPath);
  const remaining = new Set([...directories.map(({ relative }) => relative).filter(Boolean), ...files.map(({ sourceRelative }) => sourceRelative)]);
  const changed = () => { throw new Error("文件或目录在校验期间发生变化，已拒绝删除或发布"); };
  const stat = (file) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  const targetDirectory = stat(targetPath);
  if (!targetDirectory?.isDirectory() || !targetDirectory.ino || targetDirectory.ino !== proof.targetRoot.ino
    || targetDirectory.dev !== proof.targetRoot.dev) changed();
  for (const { relative, stat: before } of directories) {
    const directory = path.join(sourcePath, relative), current = stat(directory);
    // Renaming a verified root can advance its ctime without changing its tree.
    if (!current?.isDirectory() || !sameVersion(current, before, relative === "" && sourcePath !== proof.sourcePath)) changed();
    for (const name of fs.readdirSync(directory)) if (!remaining.delete(path.join(relative, name))) changed();
  }
  if (remaining.size) changed();
  for (const { sourceRelative, targetRelative, sourceStat, targetStat } of files) {
    const sourceFile = path.join(sourcePath, sourceRelative), targetFile = path.join(targetPath, targetRelative);
    validateWorkerPaths(sourceFile, targetFile);
    const source = stat(sourceFile), target = stat(targetFile);
    if (!source?.isFile() || !target?.isFile() || !sameVersion(source, sourceStat) || !sameVersion(target, targetStat)) changed();
  }
}

function assertReadyToPublish(proof, destination) {
  assertVerifiedTreeCurrent(proof);
  if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw new Error("发布路径已被其他内容占用，已保留校验后的副本");
}

async function stageMove() {
  const { sourcePath, targetPath, stagingPath } = workerData;
  validateWorkerPaths(sourcePath, targetPath, stagingPath);
  const [sourceType, targetType] = await Promise.all([pathType(sourcePath), pathType(targetPath)]);
  if (targetType === "directory") {
    if (sourceType === "missing") {
      validateWorkerPaths(targetPath);
      return { mode: "rename-resume", sourceRemoved: true };
    }
    if (sourceType === "directory") {
      const proof = await verifyTrees(sourcePath, targetPath);
      if (proof) {
        assertVerifiedTreeCurrent(proof);
        return { mode: "copy-resume", sourceRemoved: false };
      }
    }
    throw new Error("目标作品文件夹已存在且与源目录不一致");
  }
  if (targetType !== "missing") throw new Error("目标作品路径不是可用目录");
  if (sourceType !== "directory") throw new Error("源作品文件夹不存在");

  if (!workerData.forceCopy && await pathType(stagingPath) === "missing") {
    try {
      const attempts = await renameWithRetry(sourcePath, targetPath, process.platform === "win32" ? 8 : 2, 450);
      validateWorkerPaths(targetPath);
      return { mode: attempts > 1 ? "rename-retry" : "rename", sourceRemoved: true };
    } catch (error) {
      if (String(error?.code || "").toUpperCase() !== "EXDEV") throw error;
    }
  }

  const tree = await copyTree(sourcePath, stagingPath);
  const proof = await verifyTrees(sourcePath, stagingPath);
  if (!proof) throw new Error("跨卷复制校验失败");
  parentPort.postMessage({ type: "progress", phase: "publishing", completedFiles: tree.files.length, totalFiles: tree.files.length, completedBytes: tree.totalBytes, totalBytes: tree.totalBytes });
  await delay(Number(workerData.delayBeforePublishMs || 0));
  await renameWithRetry(stagingPath, targetPath, process.platform === "win32" ? 8 : 2, 450, () => assertReadyToPublish(proof, targetPath));
  validateWorkerPaths(sourcePath, targetPath);
  return { mode: "copy", sourceRemoved: false, totalFiles: tree.files.length, totalBytes: tree.totalBytes };
}

function cleanupGuardValue() {
  return `fanhao-work-move-guard:${workerData.jobId}`;
}

async function isOwnedCleanupGuard(sourcePath) {
  validateWorkerPaths(sourcePath);
  if (await pathType(sourcePath) !== "file") return false;
  try {
    return (await fs.promises.readFile(sourcePath, "utf8")) === cleanupGuardValue();
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function ensureCleanupGuard(sourcePath) {
  validateWorkerPaths(sourcePath);
  if (await pathType(sourcePath) === "missing") {
    let handle = null;
    try {
      handle = await fs.promises.open(sourcePath, "wx");
      await handle.writeFile(cleanupGuardValue(), "utf8");
    } finally {
      await handle?.close();
    }
  }
  if (!(await isOwnedCleanupGuard(sourcePath))) {
    throw new Error("源路径在隔离后被重建或替换，隔离目录已保留且拒绝删除");
  }
}

async function removeCleanupGuard(sourcePath) {
  if (!(await isOwnedCleanupGuard(sourcePath))) throw new Error("源路径保护标记已变化，拒绝报告清理完成");
  validateWorkerPaths(sourcePath);
  await fs.promises.unlink(sourcePath);
}

async function cleanupSource({ isolateOnly = false } = {}) {
  const { sourcePath, targetPath } = workerData;
  const quarantinePath = workerData.quarantinePath || path.join(path.dirname(sourcePath), `.${path.basename(sourcePath)}.fanhao-quarantine-${workerData.jobId}`);
  validateWorkerPaths(sourcePath, targetPath, quarantinePath);
  await delay(Number(workerData.delayBeforeCleanupMs || 0));
  if (await pathType(targetPath) !== "directory") throw new Error("目标作品文件夹不存在，拒绝清理源目录");

  const [sourceType, quarantineType] = await Promise.all([pathType(sourcePath), pathType(quarantinePath)]);
  if (sourceType === "directory" && quarantineType === "directory") {
    throw new Error("源目录与隔离目录同时存在，拒绝自动删除任何内容");
  }
  if (quarantineType !== "missing" && quarantineType !== "directory") {
    throw new Error("任务隔离路径不是目录，拒绝清理源目录");
  }
  if (sourceType === "directory") {
    parentPort.postMessage({ type: "progress", phase: "isolating", completedFiles: 0, totalFiles: 0, completedBytes: 0, totalBytes: 0 });
    await renameWithRetry(sourcePath, quarantinePath, process.platform === "win32" ? 8 : 2, 450);
    await ensureCleanupGuard(sourcePath);
  } else if (sourceType === "missing" && quarantineType === "directory") {
    await ensureCleanupGuard(sourcePath);
  } else if (sourceType === "file" && quarantineType === "directory") {
    await ensureCleanupGuard(sourcePath);
  } else if (sourceType === "file" && quarantineType === "missing" && await isOwnedCleanupGuard(sourcePath)) {
    await removeCleanupGuard(sourcePath);
    return { cleaned: true, quarantined: true };
  } else if (sourceType !== "missing") {
    throw new Error("源作品路径不是目录，拒绝清理");
  }

  if (isolateOnly) {
    return {
      isolated: await pathType(quarantinePath) === "directory",
      guarded: await isOwnedCleanupGuard(sourcePath)
    };
  }

  if (await pathType(quarantinePath) === "directory") {
    const restoreOrPreserve = async (reason) => {
      if (await isOwnedCleanupGuard(sourcePath)) await removeCleanupGuard(sourcePath);
      if (await pathType(sourcePath) === "missing") {
        await renameWithRetry(quarantinePath, sourcePath, process.platform === "win32" ? 8 : 2, 450);
      }
      throw new Error(reason);
    };
    if (!(await verifyTrees(quarantinePath, targetPath, { allowExtraTarget: true, sampleOnly: true }))) {
      await restoreOrPreserve("隔离后的源目录仍有目标目录未覆盖的文件，已拒绝删除");
    }
    await delay(Number(workerData.delayAfterCleanupVerificationMs || 0));
    await ensureCleanupGuard(sourcePath);
    const proof = await verifyTrees(quarantinePath, targetPath, { allowExtraTarget: true });
    if (!proof) {
      await restoreOrPreserve("隔离目录仍有目标目录未覆盖的内容，已拒绝删除");
    }
    await ensureCleanupGuard(sourcePath);
    validateWorkerPaths(sourcePath, quarantinePath, targetPath);
    assertVerifiedTreeCurrent(proof);
    await fs.promises.rm(quarantinePath, { recursive: true, force: false, maxRetries: 5, retryDelay: 100 });
    await ensureCleanupGuard(sourcePath);
    await removeCleanupGuard(sourcePath);
    if (await pathType(sourcePath) !== "missing") throw new Error("源路径在清理完成边界重新出现，拒绝报告完成");
    validateWorkerPaths(sourcePath, targetPath);
  }
  return { cleaned: true, quarantined: quarantineType === "directory" || sourceType === "directory" };
}

async function restoreIsolatedSource() {
  const { sourcePath } = workerData;
  const quarantinePath = workerData.quarantinePath || path.join(path.dirname(sourcePath), `.${path.basename(sourcePath)}.fanhao-quarantine-${workerData.jobId}`);
  validateWorkerPaths(sourcePath, quarantinePath);
  if (await pathType(quarantinePath) === "missing") return { restored: false, alreadyRestored: true };
  if (await pathType(quarantinePath) !== "directory") throw new Error("任务隔离路径不是目录，拒绝恢复源目录");
  if (await isOwnedCleanupGuard(sourcePath)) await removeCleanupGuard(sourcePath);
  if (await pathType(sourcePath) !== "missing") throw new Error("源路径已被其他内容占用，隔离目录已保留");
  await renameWithRetry(quarantinePath, sourcePath, process.platform === "win32" ? 8 : 2, 450);
  validateWorkerPaths(sourcePath);
  return { restored: true };
}

async function retireRollbackCopy(proof, restoredSource, quarantinePath) {
  await renameWithRetry(proof.sourcePath, quarantinePath, process.platform === "win32" ? 8 : 2, 450, () => {
    assertVerifiedTreeCurrent(proof, restoredSource);
    if (fs.lstatSync(quarantinePath, { throwIfNoEntry: false })) throw new Error("回滚隔离路径已被占用，已保留目标副本");
  });
  assertVerifiedTreeCurrent(proof, restoredSource, quarantinePath);
  await fs.promises.rm(quarantinePath, { recursive: true, force: false, maxRetries: 5, retryDelay: 100 });
}

async function rollbackMove() {
  const { sourcePath, targetPath, stagingPath } = workerData;
  const quarantinePath = workerData.quarantinePath || path.join(path.dirname(sourcePath), `.${path.basename(sourcePath)}.fanhao-quarantine-${workerData.jobId}`);
  const rollbackQuarantinePath = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.fanhao-rollback-quarantine-${workerData.jobId}`);
  validateWorkerPaths(sourcePath, targetPath, stagingPath, quarantinePath, rollbackQuarantinePath);
  await delay(Number(workerData.delayBeforeRollbackMs || 0));
  const rollbackQuarantineType = await pathType(rollbackQuarantinePath);
  if (rollbackQuarantineType !== "missing") {
    if (rollbackQuarantineType !== "directory" || await pathType(sourcePath) !== "directory"
      || fs.lstatSync(targetPath, { throwIfNoEntry: false })) {
      throw new Error("回滚隔离目录、源目录或目标路径状态异常，已保留所有副本");
    }
    // Only an isolated rollback copy can be partially removed. Check every
    // remaining file against the intact source before finishing removal.
    const proof = await verifyTrees(rollbackQuarantinePath, sourcePath, { allowExtraTarget: true });
    if (!proof) throw new Error("回滚隔离副本与源目录不一致，拒绝自动删除");
    assertVerifiedTreeCurrent(proof);
    await fs.promises.rm(rollbackQuarantinePath, { recursive: true, force: false, maxRetries: 5, retryDelay: 100 });
    return { rolledBack: true, mode: "remove-copy" };
  }
  if (await pathType(quarantinePath) === "directory") {
    if (await pathType(sourcePath) !== "missing") throw new Error("源目录与隔离目录同时存在，拒绝自动回滚");
    await renameWithRetry(quarantinePath, sourcePath, process.platform === "win32" ? 8 : 2, 450);
  }
  if (await pathType(stagingPath) === "directory") {
    validateWorkerPaths(sourcePath, targetPath, stagingPath);
    const exists = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory();
    if (!exists(sourcePath) && !exists(targetPath)) {
      throw new Error("源目录和目标目录均不可用，暂存副本已保留，请恢复目录后重试回滚");
    }
    await fs.promises.rm(stagingPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  const [sourceType, targetType] = await Promise.all([pathType(sourcePath), pathType(targetPath)]);
  if (sourceType === "directory" && targetType === "directory") {
    const proof = await verifyTrees(targetPath, sourcePath);
    if (!proof) throw new Error("目标副本与源目录不一致，拒绝自动删除目标目录");
    await retireRollbackCopy(proof, sourcePath, rollbackQuarantinePath);
    return { rolledBack: true, mode: "remove-copy" };
  }
  if (sourceType === "missing" && targetType === "directory") {
    if (!workerData.forceCopy) {
      try {
        await renameWithRetry(targetPath, sourcePath, process.platform === "win32" ? 8 : 2, 450);
        return { rolledBack: true, mode: "rename" };
      } catch (error) {
        if (String(error?.code || "").toUpperCase() !== "EXDEV") throw error;
      }
    }
    const rollbackStaging = `${sourcePath}.fanhao-rollback-${workerData.jobId}`;
    await copyTree(targetPath, rollbackStaging);
    const proof = await verifyTrees(targetPath, rollbackStaging);
    if (!proof) throw new Error("跨卷回滚校验失败");
    await renameWithRetry(rollbackStaging, sourcePath, process.platform === "win32" ? 8 : 2, 450, () => assertReadyToPublish(proof, sourcePath));
    await retireRollbackCopy(proof, sourcePath, rollbackQuarantinePath);
    return { rolledBack: true, mode: "copy" };
  }
  if (sourceType === "directory" && targetType === "missing") return { rolledBack: true, mode: "already-source" };
  throw new Error("源目录与目标目录都不存在，无法自动回滚");
}

async function run() {
  if (workerData.operation === "stage") return stageMove();
  if (workerData.operation === "isolate") return cleanupSource({ isolateOnly: true });
  if (workerData.operation === "cleanup") return cleanupSource();
  if (workerData.operation === "restore") return restoreIsolatedSource();
  if (workerData.operation === "rollback") return rollbackMove();
  throw new Error(`未知文件移动操作：${workerData.operation}`);
}

run()
  .then((result) => parentPort.postMessage({ type: "done", result }))
  .catch((error) => {
    parentPort.postMessage({ type: "error", error: { message: error?.message || String(error), code: error?.code || "" } });
    process.exitCode = 1;
  });
