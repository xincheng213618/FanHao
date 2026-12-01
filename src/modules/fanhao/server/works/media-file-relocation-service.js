import fs from "node:fs";
import path from "node:path";
import { createArchiveTaskPool } from "../../../../platform/server/archive-task-pool.js";

const UNREADABLE = Symbol("unreadable relocation path");

export function createMediaFileRelocationService({
  safeStat: statFileSync = fs.statSync,
  readRootDirectoryNames = defaultRootDirectoryNames,
  statFile = fs.promises.stat,
  readRootDirectoryNamesAsync = defaultRootDirectoryNamesAsync,
  warn = console.warn
} = {}) {
  const relocatedPaths = new Map();
  const searches = createArchiveTaskPool({ concurrency: 4, capacity: 64 });

  function resolve(file) {
    const originalPath = String(file?.path || "");
    if (!file || !originalPath) return null;
    const indexed = candidateStatSync(originalPath);
    if (indexed === UNREADABLE) return null;
    if (isFile(indexed)) return useResolvedPath(file, originalPath, originalPath);

    const expectedSize = Number(file.size || 0);
    const cached = relocatedPaths.get(originalPath);
    if (cached?.expectedSize === expectedSize) {
      const stat = candidateStatSync(cached.path);
      if (stat === UNREADABLE || matchingFile(stat, expectedSize)) {
        const alternate = stat === UNREADABLE ? null : cached.path;
        if (!alternate) relocatedPaths.delete(originalPath);
        const target = indexedOrAlternate(candidateStatSync(originalPath), originalPath, alternate);
        return useResolvedPath(file, originalPath, target, expectedSize);
      }
    }
    relocatedPaths.delete(originalPath);

    const location = relocationLocation(originalPath);
    if (!location) return null;
    const { pathApi, root, relativeTail } = location;
    let match = null;
    for (const directoryName of readRootDirectoryNames(root)) {
      const candidate = pathApi.join(root, directoryName, ...relativeTail);
      if (!pathApi.relative(originalPath, candidate)) continue;
      const stat = candidateStatSync(candidate);
      if (stat === UNREADABLE) { match = null; break; }
      if (!matchingFile(stat, expectedSize)) continue;
      if (match) { match = null; break; }
      match = candidate;
    }
    const target = indexedOrAlternate(candidateStatSync(originalPath), originalPath, match);
    return useResolvedPath(file, originalPath, target, expectedSize);
  }

  async function resolveMissingSource(file, signal) {
    const originalPath = String(file?.path || "");
    if (!originalPath || signal?.aborted) return null;
    const expectedSize = Number(file.size || 0);

    const cached = relocatedPaths.get(originalPath);
    if (cached?.expectedSize === expectedSize) {
      const stat = await candidateStat(cached.path);
      if (signal?.aborted) return null;
      if (stat === UNREADABLE || matchingFile(stat, expectedSize)) {
        const alternate = stat === UNREADABLE ? null : cached.path;
        if (!alternate && relocatedPaths.get(originalPath) === cached) relocatedPaths.delete(originalPath);
        const target = await preferIndexedPath(originalPath, alternate, signal);
        if (signal?.aborted) return null;
        if (target === cached.path) return { ...file, path: cached.path };
        return useResolvedPath(file, originalPath, target, expectedSize);
      }
    }
    if (relocatedPaths.get(originalPath) === cached) relocatedPaths.delete(originalPath);

    const location = relocationLocation(originalPath);
    if (!location) return null;
    const key = JSON.stringify([originalPath, String(expectedSize)]);
    try {
      const match = await searches.run(key, ({ signal: searchSignal }) => findRelocation(originalPath, location, expectedSize, searchSignal), {
        signal, waitForCloseOnAbort: true
      });
      return signal?.aborted ? null : useResolvedPath(file, originalPath, match, expectedSize);
    } catch (error) {
      if (signal?.aborted) return null;
      throw error;
    }
  }

  async function findRelocation(originalPath, location, expectedSize, signal) {
    if (signal.aborted) return null;
    const { pathApi, root, relativeTail } = location;
    const directoryNames = await readRootDirectoryNamesAsync(root);
    let match = null;
    for (const directoryName of directoryNames) {
      if (signal.aborted) return null;
      const candidate = pathApi.join(root, directoryName, ...relativeTail);
      if (!pathApi.relative(originalPath, candidate)) continue;
      const stat = await candidateStat(candidate);
      if (signal.aborted) return null;
      if (stat === UNREADABLE) { match = null; break; }
      if (!matchingFile(stat, expectedSize)) continue;
      if (match) { match = null; break; }
      match = candidate;
    }
    return preferIndexedPath(originalPath, match, signal);
  }

  async function preferIndexedPath(originalPath, alternate, signal) {
    if (signal?.aborted) return null;
    const indexed = await candidateStat(originalPath);
    if (signal?.aborted) return null;
    return indexedOrAlternate(indexed, originalPath, alternate);
  }

  function candidateStatSync(filePath) {
    try { return statFileSync(filePath); }
    catch (error) { return failedStat(error); }
  }

  async function candidateStat(filePath) {
    try { return await statFile(filePath); }
    catch (error) { return failedStat(error); }
  }

  function useResolvedPath(file, originalPath, target, expectedSize) {
    if (!target) return null;
    if (target === originalPath) {
      relocatedPaths.delete(originalPath);
      return file;
    }
    const cached = relocatedPaths.get(originalPath);
    // Uniqueness was checked against the indexed size used by this lookup.
    if (cached?.path !== target || cached.expectedSize !== expectedSize) {
      relocatedPaths.set(originalPath, { path: target, expectedSize });
      warn(`[fanhao-media-relocated] ${originalPath} -> ${target}`);
    }
    return { ...file, path: target };
  }

  return { resolve, resolveMissingSource };
}

function defaultRootDirectoryNames(root) {
  try {
    return directoryNames(fs.readdirSync(root, { withFileTypes: true }));
  } catch {
    return [];
  }
}

async function defaultRootDirectoryNamesAsync(root) {
  try {
    return directoryNames(await fs.promises.readdir(root, { withFileTypes: true }));
  } catch {
    return [];
  }
}

function directoryNames(entries) {
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function matchingFile(stat, expectedSize) {
  if (!isFile(stat)) return false;
  return expectedSize <= 0 || Number(stat.size || 0) === expectedSize;
}

function isFile(stat) {
  return Boolean(stat && stat !== UNREADABLE && (typeof stat.isFile !== "function" || stat.isFile()));
}

function failedStat(error) {
  return ["ENOENT", "ENOTDIR"].includes(error?.code) ? null : UNREADABLE;
}

function indexedOrAlternate(indexed, originalPath, alternate) {
  if (indexed === UNREADABLE) return null;
  return isFile(indexed) ? originalPath : alternate;
}

function relocationLocation(originalPath) {
  const pathApi = /^[a-z]:[\\/]/i.test(originalPath) ? path.win32 : path;
  const root = pathApi.parse(originalPath).root;
  const parts = pathApi.relative(root, originalPath).split(pathApi.sep).filter(Boolean);
  return root && parts.length >= 2 ? { pathApi, root, relativeTail: parts.slice(1) } : null;
}
