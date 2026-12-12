import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

const DEFAULT_TREE_LIMIT = 1400;
const MAX_TREE_LIMIT = 4000;
const MAX_SEARCH_LIMIT = 200;
const TREEMAP_CHILD_LIMIT = 320;
const TREEMAP_MAX_DEPTH = 7;
const TREEMAP_NODE_BUDGET = 12000;
const CACHED_NODE_SQL = "SELECT * FROM nodes WHERE path = ?";
const POINT_READER_IDLE_MS = 1500;
const CAPACITY_READ_LIMIT = 2;
const CAPACITY_READ_TIMEOUT_MS = 2_000;
const ROOT_CHECK_TIMEOUT_MS = 2_000;
const UNAVAILABLE_CAPACITY = Object.freeze({ available: false, free: 0, total: 0, used: 0 });

export function createDiskUsageStore({
  cacheDir, excludedNames = [], sources = [], warn = console.warn,
  createWorker = (file, options) => new Worker(file, options),
  statCapacity = (root) => fs.promises.statfs(root, { bigint: true }),
  capacityTimeoutMs = CAPACITY_READ_TIMEOUT_MS,
  statScanRoot = (root) => fs.promises.stat(root, { bigint: true }),
  rootCheckTimeoutMs = ROOT_CHECK_TIMEOUT_MS
} = {}) {
  const drives = createDriveCatalog(sources, excludedNames);
  const drivesById = new Map(drives.map((drive) => [drive.id, drive]));
  const lastTasks = new Map();
  const pointReaders = new Map();
  const capacityReads = new Map();
  let activeCapacityReads = 0;
  let active = null;
  let rootCheck = null;
  let stopping = false;
  let stopPromise = null;

  function start() {
    if (stopPromise || (stopping && active)) throw publicError("磁盘扫描尚未停止", 503);
    fs.mkdirSync(cacheDir, { recursive: true });
    cleanupInterruptedCaches();
    stopping = false;
  }

  function beginStop() {
    stopping = true;
    for (const task of lastTasks.values()) {
      clearTimeout(task.cleanupTimer);
      task.cleanupTimer = null;
    }
    rootCheck?.interrupt(publicError("服务正在停止，暂时不能扫描", 503));
    for (const request of capacityReads.values()) releaseCapacityWaiters(request);
  }

  function stop() {
    if (stopPromise) return stopPromise;
    beginStop();
    stopPromise = Promise.resolve().then(closeResources).finally(() => { stopPromise = null; });
    return stopPromise;
  }

  async function closeResources() {
    const task = active;
    try {
      for (const driveId of pointReaders.keys()) closePointReader(driveId);
    } finally {
      if (task) {
        // Keep the scan slot and its output until the worker has stopped writing.
        await task.worker.terminate();
        failTask(task, "服务停止，磁盘扫描已取消");
      }
    }
  }

  async function summary() {
    const capacities = await Promise.all(drives.map((drive) => readCapacity(drive.root)));
    return {
      cacheOnly: true,
      drives: drives.map((drive, index) => driveSummary(drive, capacities[index])),
      generatedAt: new Date().toISOString(),
      scanning: Boolean(active)
    };
  }

  function readCapacity(root) {
    if (stopping) return Promise.resolve(UNAVAILABLE_CAPACITY);
    const pending = capacityReads.get(root);
    if (pending) return pending.result;
    const { promise: result, resolve } = Promise.withResolvers();
    const request = { root, result, resolve, started: false, timer: null };
    capacityReads.set(root, request);
    request.timer = setTimeout(() => releaseCapacityWaiters(request), capacityTimeoutMs);
    drainCapacityReads();
    return result;
  }

  function releaseCapacityWaiters(request) {
    clearTimeout(request.timer);
    request.resolve(UNAVAILABLE_CAPACITY);
    if (!request.started) capacityReads.delete(request.root);
  }

  function drainCapacityReads() {
    if (stopping) return;
    for (const request of capacityReads.values()) {
      if (activeCapacityReads >= CAPACITY_READ_LIMIT) break;
      if (request.started) continue;
      request.started = true;
      activeCapacityReads++;
      // A response deadline cannot cancel the underlying filesystem request.
      diskCapacity(request.root, statCapacity).then(request.resolve).finally(() => {
        clearTimeout(request.timer);
        capacityReads.delete(request.root);
        activeCapacityReads--;
        drainCapacityReads();
      });
    }
  }

  function status() {
    return {
      active: active ? publicTask(active) : null,
      tasks: drives.map((drive) => lastTasks.get(drive.id)).filter(Boolean).map(publicTask)
    };
  }

  function tree(driveId, requestedPath, requestedLimit, requestedDepth = 1, { offset: requestedOffset, scanId } = {}) {
    const drive = requireDrive(driveId);
    const targetPath = normalizeTargetPath(drive, requestedPath || drive.root);
    const manifest = readManifest(drive);
    if (scanId && scanId !== manifest?.scanId) throw publicError("磁盘缓存已更新，请重新读取目录", 409);
    if (!manifest) return { cache: null, children: [], drive: publicDrive(drive), node: null };
    const limit = clampInteger(requestedLimit, DEFAULT_TREE_LIMIT, 1, MAX_TREE_LIMIT);
    const offset = clampInteger(requestedOffset, 0, 0, Number.MAX_SAFE_INTEGER);
    return withCacheDatabase(drive, manifest, (database) => {
      const node = database.prepare("SELECT * FROM nodes WHERE path = ?").get(targetPath);
      if (!node) throw publicError("缓存中没有这个路径，请手动刷新磁盘缓存", 404);
      if (!node.is_directory) throw publicError("该路径不是文件夹", 400);
      const parent = publicNode(node);
      const readChildren = createChildReader(database);
      const { visible, childCount, hiddenCount, remainder } = readChildren(parent, limit, offset);
      if (Number(requestedDepth) >= 2) {
        attachTreemapDescendants(readChildren, visible, parent.size, requestedDepth);
      }
      return {
        cache: publicManifest(manifest),
        childCount,
        children: visible,
        drive: publicDrive(drive),
        hiddenCount,
        node: parent,
        offset,
        path: targetPath,
        ...(remainder && { treemapRemainder: remainder })
      };
    });
  }

  function createChildReader(database) {
    const statement = database.prepare(`
      SELECT * FROM nodes
      WHERE parent_path = ?
      ORDER BY size_bytes DESC, is_directory DESC, name COLLATE NOCASE, rowid
      LIMIT ? OFFSET ?
    `);
    let count;
    return (parent, limit, offset = 0) => {
      const rows = statement.all(parent.path, limit + 1, offset);
      if (rows.length <= limit && (!offset || rows.length)) {
        return { visible: rows.map(publicNode), childCount: offset + rows.length, hiddenCount: 0 };
      }
      // A truncated or out-of-range page needs a count of direct children.
      // Folder counters also include descendants.
      count ??= database.prepare("SELECT count(*) AS total FROM nodes WHERE parent_path = ?");
      const visible = rows.slice(0, limit).map(publicNode);
      const childCount = count.get(parent.path).total;
      const hiddenCount = Math.max(0, childCount - offset - visible.length);
      const remainder = offset ? undefined : treemapRemainder(parent, visible, hiddenCount);
      return { visible, childCount, hiddenCount, remainder };
    };
  }

  function attachTreemapDescendants(readChildren, topNodes, size, requestedDepth) {
    const parentSize = Math.max(1, size);
    const maxDepth = clampInteger(requestedDepth, TREEMAP_MAX_DEPTH, 2, TREEMAP_MAX_DEPTH);
    let budget = TREEMAP_NODE_BUDGET;
    const queue = topNodes
      .filter((node) => node.isDirectory && node.size > 0)
      .map((node) => ({ level: 1, node }))
      .sort(compareTreemapCandidates);

    while (queue.length && budget > 0) {
      const candidate = queue.shift();
      const node = candidate.node;
      if (candidate.level >= maxDepth || node.size / parentSize < 0.00001) continue;
      const limit = Math.min(TREEMAP_CHILD_LIMIT, budget);
      const { visible: visibleRows, remainder } = readChildren(node, limit);
      budget -= visibleRows.length;
      if (!visibleRows.length) continue;
      if (remainder) visibleRows.push(remainder);
      node.treemapChildren = visibleRows;
      for (const child of visibleRows) {
        if (!child.aggregate && child.isDirectory && child.size > 0) {
          insertTreemapCandidate(queue, { level: candidate.level + 1, node: child });
        }
      }
    }
  }

  function search(driveId, rawQuery, requestedLimit) {
    const drive = requireDrive(driveId);
    const query = String(rawQuery || "").trim();
    if (query.length < 2) return { drive: publicDrive(drive), items: [], query };
    const manifest = readManifest(drive);
    if (!manifest) return { drive: publicDrive(drive), items: [], query };
    const limit = clampInteger(requestedLimit, 80, 1, MAX_SEARCH_LIMIT);
    return withCacheDatabase(drive, manifest, (database) => ({
      cache: publicManifest(manifest),
      drive: publicDrive(drive),
      items: database.prepare(`
        WITH matches AS MATERIALIZED (
          SELECT rowid AS node_id, size_bytes, name FROM nodes
          WHERE name LIKE ? ESCAPE '\\'
          ORDER BY size_bytes DESC, name COLLATE NOCASE, rowid
          LIMIT ?
        )
        SELECT nodes.* FROM matches JOIN nodes ON nodes.rowid = matches.node_id
        ORDER BY matches.size_bytes DESC, matches.name COLLATE NOCASE, matches.node_id
      `).all(`%${escapeLike(query)}%`, limit).map(publicNode),
      query
    }));
  }

  function cachedNode(driveId, requestedPath) {
    const drive = requireDrive(driveId);
    const targetPath = normalizeTargetPath(drive, requestedPath);
    const snapshot = readCacheSnapshot(drive);
    const manifest = snapshot?.manifest;
    if (!manifest && targetPath === drive.root) {
      return {
        drive,
        manifest: null,
        node: {
          depth: 0,
          directoryCount: 0,
          errorCount: 0,
          extension: "",
          fileCount: 0,
          isDirectory: true,
          modifiedMs: 0,
          name: drive.name,
          parentPath: "",
          path: drive.root,
          size: 0
        }
      };
    }
    if (!manifest) throw publicError("该磁盘还没有缓存，请先手动刷新", 404);
    let row;
    if (stopping) {
      row = withCacheDatabase(drive, manifest, database => database.prepare(CACHED_NODE_SQL).get(targetPath));
    } else {
      let reader = pointReaders.get(drive.id);
      if (!reader) {
        reader = { identity: snapshot.identity, database: new DatabaseSync(manifest.databasePath, { readOnly: true }) };
        pointReaders.set(drive.id, reader);
      }
      try {
        reader.statement ??= reader.database.prepare(CACHED_NODE_SQL);
        row = reader.statement.get(targetPath);
        refreshPointReaderIdleClose(drive.id, reader);
      } catch (error) {
        closePointReader(drive.id);
        if (error?.statusCode) throw error;
        throw publicError(`无法读取 ${drive.name} 的磁盘缓存`, 500);
      }
    }
    if (!row) throw publicError("缓存中没有这个路径，请手动刷新磁盘缓存", 404);
    return { drive, manifest, node: publicNode(row) };
  }

  async function refresh(driveId) {
    if (stopping) throw publicError("服务正在停止，暂时不能扫描", 503);
    if (active) throw publicError(`正在扫描 ${active.drive.name}，请完成后再刷新其他磁盘`, 409);
    if (rootCheck) {
      throw publicError(`磁盘 ${rootCheck.drive.name} 的可用性检查尚未结束，请稍后重试`, rootCheck.requestPending ? 409 : 503);
    }
    const drive = requireDrive(driveId);
    const { promise: interrupted, reject } = Promise.withResolvers();
    const check = {
      drive, requestPending: true, statPending: true, failure: null,
      interrupt(error) { check.failure ??= error; reject(check.failure); }
    };
    rootCheck = check;
    const release = () => {
      if (!check.requestPending && !check.statPending) rootCheck = null;
    };
    // A timed-out or stopped request may still occupy the filesystem slot.
    const stat = Promise.resolve().then(() => {
      if (check.failure) throw check.failure;
      return statScanRoot(drive.root);
    }).catch(error => {
      if (["ENOENT", "ENOTDIR"].includes(error?.code)) return null;
      throw error;
    }).finally(() => {
      check.statPending = false;
      release();
    });
    const timer = setTimeout(() => check.interrupt(publicError(`检查磁盘 ${drive.name} 超时，请稍后重试`, 503)), rootCheckTimeoutMs);
    try {
      const rootStat = await Promise.race([stat, interrupted]);
      if (check.failure) throw check.failure;
      if (!rootStat?.isDirectory()) throw publicError(`磁盘 ${drive.name} 当前不可访问`, 404);
      return startScan(drive, rootStat);
    } finally {
      clearTimeout(timer);
      check.requestPending = false;
      release();
    }
  }

  function startScan(drive, rootStat) {
    fs.mkdirSync(cacheDir, { recursive: true });
    cleanupDriveCaches(drive);
    const scanId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const outputPath = path.join(cacheDir, `${drive.id.toLocaleLowerCase("en-US")}-${scanId}.sqlite`);
    const worker = createWorker(new URL("./scan-worker.js", import.meta.url), {
      workerData: {
        allowedLinkedRoots: [...(drive.linkedRoots || [])],
        excludedNames: [...excludedNames],
        outputPath,
        root: drive.root,
        rootIdentity: { dev: rootStat.dev, ino: rootStat.ino },
        scanId
      }
    });
    const task = {
      drive,
      error: "",
      outputPath,
      progress: { bytes: 0, currentPath: drive.root, directories: 0, errors: 0, files: 0, nodes: 0, skipped: 0 },
      scanId,
      startedAt: new Date().toISOString(),
      state: "scanning",
      worker
    };
    active = task;
    lastTasks.set(drive.id, task);

    const ownsScan = () => !stopping && active === task;
    worker.on("message", (message) => {
      if (!ownsScan()) return;
      if (message?.type === "progress") {
        task.progress = { ...task.progress, ...message.progress };
        return;
      }
      if (message?.type === "complete") publishCompletedScan(task, message.result);
      if (message?.type === "failed") failTask(task, message.error);
    });
    worker.once("error", (error) => {
      if (ownsScan()) failTask(task, error?.message || error);
    });
    worker.once("exit", (code) => {
      if (!ownsScan()) return;
      failTask(task, code === 0 ? "扫描线程退出前没有返回结果" : `扫描线程异常退出（${code}）`);
    });
    return publicTask(task);
  }

  function publishCompletedScan(task, result) {
    if (task.state !== "scanning") return;
    task.state = "publishing";
    task.progress = { ...task.progress, ...result, currentPath: task.drive.root };
    try {
      if (result?.scanId !== task.scanId || result.outputPath !== task.outputPath
        || !fs.statSync(task.outputPath, { throwIfNoEntry: false })?.isFile()) {
        throw new Error("扫描结果文件不可用，缓存未更新");
      }
      const manifest = {
        bytes: Number(result.bytes || 0),
        completedAt: result.completedAt,
        databaseFile: path.basename(result.outputPath),
        directories: Number(result.directories || 0),
        driveId: task.drive.id,
        errors: Number(result.errors || 0),
        files: Number(result.files || 0),
        linkedRoots: [...(task.drive.linkedRoots || [])],
        nodes: Number(result.nodes || 0),
        root: task.drive.root,
        scanId: task.scanId,
        schemaVersion: 1,
        skipped: Number(result.skipped || 0),
        startedAt: result.startedAt
      };
      closePointReader(task.drive.id);
      writeManifest(task.drive, manifest);
      task.completedAt = manifest.completedAt;
      task.state = "complete";
      active = active === task ? null : active;
      task.cleanupTimer = setTimeout(() => {
        if (!task.cleanupTimer || lastTasks.get(task.drive.id) !== task) return;
        task.cleanupTimer = null;
        cleanupDriveCaches(task.drive);
      }, 3000);
      task.cleanupTimer.unref?.();
    } catch (error) {
      failTask(task, error?.message || error);
    }
  }

  function failTask(task, error) {
    if (!["scanning", "publishing"].includes(task.state)) return;
    task.error = String(error || "磁盘扫描失败");
    task.completedAt = new Date().toISOString();
    task.state = "failed";
    active = active === task ? null : active;
    try {
      if (fs.statSync(task.outputPath, { throwIfNoEntry: false })?.isFile()) fs.rmSync(task.outputPath, { force: true });
    } catch (cleanupError) {
      warn("[disk-usage-cleanup]", cleanupError?.message || cleanupError);
    }
  }

  function driveSummary(drive, capacity) {
    const manifest = readManifest(drive);
    const task = active?.drive.id === drive.id ? active : lastTasks.get(drive.id);
    return {
      ...publicDrive(drive),
      cache: manifest ? publicManifest(manifest) : null,
      cacheNeedsRefresh: Boolean(manifest && !cacheCoversLinkedRoots(drive, manifest)),
      capacity,
      task: task ? publicTask(task) : null
    };
  }

  function requireDrive(driveId) {
    const id = String(driveId || "").trim().toLocaleUpperCase("en-US");
    const drive = drivesById.get(id);
    if (!drive) throw publicError("未知的监控磁盘", 404);
    return drive;
  }

  function normalizeTargetPath(drive, rawPath) {
    const value = String(rawPath || "").trim();
    if (!value) throw publicError("缺少路径", 400);
    const target = path.resolve(value);
    const relative = path.relative(drive.root, target);
    if (relative && (relative.startsWith("..") || path.isAbsolute(relative))) {
      throw publicError("路径不在所选监控磁盘内", 403);
    }
    return target === path.resolve(drive.root) ? drive.root : target;
  }

  function readManifest(drive) {
    return readCacheSnapshot(drive)?.manifest || null;
  }

  function readCacheSnapshot(drive) {
    let identity;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath(drive), "utf8"));
      const databaseFile = path.basename(String(manifest.databaseFile || ""));
      if (!databaseFile || !databaseFile.startsWith(`${drive.id.toLocaleLowerCase("en-US")}-`) || !databaseFile.endsWith(".sqlite")) return null;
      const databasePath = path.join(cacheDir, databaseFile);
      const stat = fs.statSync(databasePath, { throwIfNoEntry: false });
      if (!stat?.isFile()) return null;
      identity = JSON.stringify([databasePath, manifest.scanId, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
      return { manifest: { ...manifest, databaseFile, databasePath }, identity };
    } catch {
      return null;
    } finally {
      // Summary, search and cleanup can discover a retired snapshot too.
      const reader = pointReaders.get(drive.id);
      if (reader && reader.identity !== identity) closePointReader(drive.id);
    }
  }

  function refreshPointReaderIdleClose(driveId, reader) {
    if (reader.idleClose) {
      reader.idleClose.refresh();
      return;
    }
    reader.idleClose = setTimeout(() => {
      if (pointReaders.get(driveId) !== reader) return;
      try { closePointReader(driveId); }
      catch (error) { warn("[disk-usage-reader-close]", error?.message || error); }
    }, POINT_READER_IDLE_MS).unref();
  }

  function closePointReader(driveId) {
    const reader = pointReaders.get(driveId);
    if (!reader) return;
    reader.database.close();
    clearTimeout(reader.idleClose);
    pointReaders.delete(driveId);
  }

  function writeManifest(drive, manifest) {
    const target = manifestPath(drive);
    const staged = `${target}.${manifest.scanId}.tmp`;
    let written = false;
    try {
      fs.writeFileSync(staged, JSON.stringify(manifest, null, 2), { encoding: "utf8", flag: "wx", flush: true });
      written = true;
      fs.renameSync(staged, target);
    } catch (error) {
      if (written || error?.code !== "EEXIST") {
        try { fs.rmSync(staged, { force: true }); }
        catch (cleanupError) { warn("[disk-usage-cleanup]", cleanupError?.message || cleanupError); }
      }
      throw error;
    }
  }

  function manifestPath(drive) {
    return path.join(cacheDir, `${drive.id.toLocaleLowerCase("en-US")}.json`);
  }

  function withCacheDatabase(drive, manifest, action) {
    const database = new DatabaseSync(manifest.databasePath, { readOnly: true });
    try {
      return action(database);
    } catch (error) {
      if (error?.statusCode) throw error;
      throw publicError(`无法读取 ${drive.name} 的磁盘缓存`, 500);
    } finally {
      database.close();
    }
  }

  function cleanupInterruptedCaches() {
    for (const drive of drives) cleanupDriveCaches(drive);
  }

  function cleanupDriveCaches(drive) {
    if (active?.drive.id === drive.id) return;
    const current = readManifest(drive)?.databaseFile || "";
    let entries = [];
    try {
      entries = fs.readdirSync(cacheDir, { withFileTypes: true });
    } catch {
      return;
    }
    const prefix = `${drive.id.toLocaleLowerCase("en-US")}-`;
    const stagingPrefix = `${drive.id.toLocaleLowerCase("en-US")}.json.`;
    for (const entry of entries) {
      if (!entry.isFile() || entry.name === current) continue;
      const obsoleteDatabase = entry.name.startsWith(prefix) && entry.name.endsWith(".sqlite");
      const interruptedManifest = entry.name.startsWith(stagingPrefix)
        && /^\d+-[a-z0-9]+\.tmp$/u.test(entry.name.slice(stagingPrefix.length));
      if (!obsoleteDatabase && !interruptedManifest) continue;
      const target = path.join(cacheDir, entry.name);
      try {
        fs.rmSync(target, { force: true });
      } catch (error) {
        warn("[disk-usage-cleanup]", error?.message || error);
      }
    }
  }

  return {
    beginStop,
    cachedNode,
    refresh,
    search,
    start,
    status,
    stop,
    summary,
    tree
  };
}

function createDriveCatalog(sources, excludedNames) {
  const byRoot = new Map();
  const excludedDirectories = new Set(Array.from(excludedNames, (name) => String(name).toLocaleLowerCase("en-US")));
  for (const source of sources || []) {
    const sourcePath = String(source?.path || source || "").trim();
    const root = path.parse(sourcePath).root;
    if (!root || !/^[a-z]:[\\/]$/i.test(root)) continue;
    const key = root.toLocaleLowerCase("en-US");
    const record = byRoot.get(key) || {
      id: root.slice(0, 1).toLocaleUpperCase("en-US"),
      labels: new Set(),
      linkedRoots: new Set(),
      name: root.slice(0, 2).toLocaleUpperCase("en-US"),
      root
    };
    const label = String(source?.label || "").trim();
    if (label) record.labels.add(label);
    byRoot.set(key, record);

    const linkedRoot = linkedDirectoryRoot(sourcePath, root, excludedDirectories);
    if (linkedRoot) record.linkedRoots.add(linkedRoot);
  }
  return [...byRoot.values()]
    .map((drive) => ({ ...drive, labels: [...drive.labels], linkedRoots: [...drive.linkedRoots] }))
    .sort((a, b) => a.id.localeCompare(b.id, "en"));
}

function publicDrive(drive) {
  return { id: drive.id, labels: drive.labels, monitoredLinks: [...(drive.linkedRoots || [])], name: drive.name, root: drive.root };
}

function linkedDirectoryRoot(sourcePath, driveRoot, excludedDirectories) {
  const resolved = path.resolve(sourcePath);
  const relative = path.relative(driveRoot, resolved);
  if (!relative || relative.split(path.sep).some((name) => excludedDirectories.has(name.toLocaleLowerCase("en-US")))) return "";
  try {
    const link = fs.lstatSync(resolved, { throwIfNoEntry: false });
    return link?.isSymbolicLink() ? resolved : "";
  } catch {
    return "";
  }
}

function publicManifest(manifest) {
  return {
    bytes: Number(manifest.bytes || 0),
    completedAt: manifest.completedAt || "",
    directories: Number(manifest.directories || 0),
    errors: Number(manifest.errors || 0),
    files: Number(manifest.files || 0),
    linkedRoots: Array.isArray(manifest.linkedRoots) ? manifest.linkedRoots.map(String) : [],
    nodes: Number(manifest.nodes || 0),
    scanId: manifest.scanId || "",
    skipped: Number(manifest.skipped || 0),
    startedAt: manifest.startedAt || ""
  };
}

function cacheCoversLinkedRoots(drive, manifest) {
  const cached = new Set((manifest.linkedRoots || []).map((value) => path.resolve(String(value)).toLocaleLowerCase("en-US")));
  return (drive.linkedRoots || []).every((value) => cached.has(path.resolve(value).toLocaleLowerCase("en-US")));
}

function publicTask(task) {
  return {
    completedAt: task.completedAt || "",
    driveId: task.drive.id,
    driveName: task.drive.name,
    error: task.error || "",
    progress: { ...task.progress },
    scanId: task.scanId,
    startedAt: task.startedAt,
    state: task.state
  };
}

function publicNode(row) {
  return {
    depth: Number(row.depth || 0),
    directoryCount: Number(row.directory_count || 0),
    errorCount: Number(row.error_count || 0),
    extension: String(row.extension || ""),
    fileCount: Number(row.file_count || 0),
    isDirectory: Boolean(row.is_directory),
    modifiedMs: Number(row.modified_ms || 0),
    name: String(row.name || ""),
    parentPath: String(row.parent_path || ""),
    path: String(row.path || ""),
    size: Number(row.size_bytes || 0)
  };
}

function treemapRemainder(parent, visible, hiddenCount) {
  let { size, fileCount, directoryCount } = parent;
  for (const child of visible) {
    size -= child.size;
    fileCount -= child.fileCount;
    directoryCount -= child.directoryCount + Number(child.isDirectory);
  }
  if (size <= 0) return;
  return {
    aggregate: true,
    aggregateCount: hiddenCount,
    depth: parent.depth + 1,
    directoryCount: Math.max(0, directoryCount),
    errorCount: 0,
    extension: "",
    fileCount: Math.max(0, fileCount),
    isDirectory: true,
    modifiedMs: 0,
    name: `其他 ${hiddenCount} 项`,
    parentPath: parent.path,
    path: parent.path,
    size
  };
}

function compareTreemapCandidates(left, right) {
  return Number(right.node.size || 0) - Number(left.node.size || 0) || left.level - right.level;
}

function insertTreemapCandidate(queue, candidate) {
  let low = 0;
  let high = queue.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (compareTreemapCandidates(candidate, queue[middle]) < 0) high = middle;
    else low = middle + 1;
  }
  queue.splice(low, 0, candidate);
}

async function diskCapacity(root, statCapacity) {
  try {
    const stat = await statCapacity(root);
    const blockSize = stat.bsize || 0n;
    const total = Number(stat.blocks * blockSize);
    const free = Number(stat.bavail * blockSize);
    return { available: true, free, total, used: Math.max(0, total - free) };
  } catch {
    return UNAVAILABLE_CAPACITY;
  }
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (match) => `\\${match}`);
}

function clampInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function publicError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}
