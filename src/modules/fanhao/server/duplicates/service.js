import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Worker } from "node:worker_threads";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";
import { checkDuplicateAvailability } from "./availability.js";
import { databaseFileRevision } from "../library/database-revision.js";
import { createDuplicateChanges } from "./changes.js";

const failure = (message, statusCode = 409, code = "DUPLICATE_CHANGED") => Object.assign(new Error(message), { statusCode, code });
const normalized = value => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const equalStat = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const signature = file => JSON.stringify([normalized(file.path), file.name, Number(file.size), file.modifiedAt || ""]);
const safeError = error => error.statusCode ? error.message : "文件不可访问，请检查磁盘或重新扫描。";
const searchText = value => String(value || "").normalize("NFKC").toLowerCase();

function matchesGroup(group, files, query) {
  return searchText(group.code).includes(query) || searchText(group.title).includes(query)
    || files.some(file => searchText(file.name).includes(query) || searchText(file.path).includes(query));
}

function fileTotals(files) {
  let largest = 0, totalBytes = 0;
  for (const file of files) {
    largest = Math.max(largest, Number(file.size) || 0);
    totalBytes += file.size;
  }
  return { largest, totalBytes, potentialExtraBytes: Math.max(0, totalBytes - largest) };
}

export function createDuplicateService({ dbPath, roots, resolveWork, resolveVideo, videoProbeService,
  cleanupMissing = null, libraryRefresh = null, watchRoot,
  cacheMs = 30_000, workerTimeoutMs = 30_000, stopTimeoutMs = 5000,
  workerFactory = options => new Worker(new URL("./worker.js", import.meta.url), options), snapshotLoader = null } = {}) {
  let closing = false, cached = null, pending = null, workerOwner = null, checkOwner = null, probeTask = null, recheckTask = null;
  const jobs = new Map(), probes = new Map(), targets = new WeakMap(), missing = new Map();
  const pageIndexes = new WeakMap();
  const changes = snapshotLoader ? null : createDuplicateChanges(roots || [], { watch: watchRoot, retryMs: cacheMs });
  let missingRevision = 0;
  const unavailable = () => failure("重复文件索引暂时不可用，请重试。", 503, "DUPLICATE_UNAVAILABLE");
  const accepting = () => { if (closing) throw unavailable(); };
  function publish(key, snapshot) {
    const value = { ...snapshot, revision: crypto.randomUUID() };
    cached = { key, at: Date.now(), value };
    return value;
  }

  async function verifyChanges(key, value) {
    const files = changes.pendingFiles().map(({ path, size, modifiedAt }) => ({ path, size, modifiedAt }));
    changes.beginRead();
    const result = await readWorkerSnapshot(false, { groups: [{ files }] });
    accepting();
    const checked = new Map(result.groups[0].files.map(file => [file.path, file]));
    if (checked.size !== files.length || files.some(file => !checked.get(file.path)?.availabilityStatus)) throw unavailable();
    const groups = value.groups.map(group => ({ ...group, files: group.files.map(file => {
      const update = checked.get(file.path);
      return update ? { ...file, availabilityStatus: update.availabilityStatus, availabilityError: update.availabilityError } : file;
    }) }));
    const updated = { ...value, groups, availability: result.availability };
    changes.replace(updated, true);
    return publish(key, updated);
  }

  async function snapshot({ refresh = false, indexOnly = false, continuation = false, allowPrevious = false } = {}) {
    accepting();
    if (pending) {
      if (indexOnly && !refresh && pending.preview) return pending.preview;
      // A manual reload may share a full scan, but must never settle for an
      // in-flight subset. Keep the single worker slot until that read exits.
      if ((!indexOnly && pending.indexOnly) || (refresh && pending.incremental) || (!allowPrevious && pending.allowPrevious)) {
        await pending.task;
        return snapshot({ refresh, indexOnly, continuation, allowPrevious });
      }
      if (refresh) pending.refresh = true;
      return pending.task;
    }
    // A timed-out worker can still be unwinding native I/O.
    if (workerOwner) throw unavailable();
    const operation = { indexOnly, refresh, allowPrevious };
    pending = operation;
    operation.task = (async () => {
      const stamps = await Promise.all([databaseFileRevision(dbPath), databaseFileRevision(`${dbPath}-wal`, true)]);
      accepting();
      const key = stamps.join("|");
      const prior = !operation.refresh && cached?.key === key ? cached : null;
      if (snapshotLoader) {
        if (prior && Date.now() - prior.at < cacheMs) return prior.value;
        const loaded = await snapshotLoader();
        accepting();
        return publish(key, loaded);
      }
      // Offset pages belong to the same revision. Apply later notifications
      // on the next visit, never in the middle of assembling this catalog.
      if (continuation && prior?.value.revision) return prior.value;
      if (!indexOnly || cached?.value.revision) changes.listen();
      if (prior?.value.revision && !changes.pending) return prior.value;
      if (!prior) {
        // While regrouping changed database rows the UI can already show
        // the last verified titles. Never serve these to an action or cleanup.
        if (allowPrevious && !operation.refresh && cached?.key && cached.value.revision) {
          return { ...cached.value, previewOnly: true, indexChanged: true };
        }
        const onlyRows = indexOnly || Boolean(cached && !operation.refresh);
        operation.incremental = onlyRows;
        changes.beginRead();
        const loaded = await readWorkerSnapshot(onlyRows);
        accepting();
        changes.replace(loaded, !onlyRows);
        if (!onlyRows || !changes.pending) return publish(key, loaded);
        cached = { key, value: loaded };
      }
      operation.preview = { ...cached.value, previewOnly: true };
      if (indexOnly) return operation.preview;
      operation.incremental = true;
      return verifyChanges(key, cached.value);
    })();
    try { return await operation.task; } finally { changes?.endRead(); pending = null; }
  }

  function readWorkerSnapshot(indexOnly, index) {
    return new Promise((resolve, reject) => {
      const worker = workerFactory({ workerData: { dbPath, roots, indexOnly, index } });
      let result, terminating = false, resolveExit;
      const exited = new Promise(resolve => { resolveExit = resolve; });
      const owner = { exited, terminate };
      workerOwner = owner;
      const timer = setTimeout(() => {
        reject(unavailable());
        terminate();
      }, workerTimeoutMs);

      function terminate() {
        if (terminating) return;
        terminating = true;
        result = null;
        void worker.terminate().catch(() => {});
      }

      worker.once("message", message => { if (!terminating) result = message?.snapshot; });
      worker.once("error", () => reject(unavailable()));
      worker.once("exit", code => {
        clearTimeout(timer);
        if (workerOwner === owner) workerOwner = null;
        resolveExit();
        if (closing || terminating || code !== 0 || !result) reject(unavailable());
        else resolve(result);
      });
    });
  }
  function enrich(group) {
    const files = group.files.map(file => {
      const probe = probes.get(signature(file)) || file.probe;
      return { ...file, ...(probe ? { probe, duration: Number(probe.duration) || null,
        resolutionLabel: probe.width && probe.height ? `${probe.width} × ${probe.height}` : file.resolutionLabel } : {}) };
    });
    const longest = Math.max(0, ...files.map(file => Number(file.duration) || 0));
    return { ...group, files: files.map(file => ({ ...file, isLongest: longest > 0 && file.duration === longest })) };
  }
  function withFiles(group, files, { largest, totalBytes, potentialExtraBytes } = fileTotals(files)) {
    return enrich({ ...group, files: files.map(file => ({ ...file, isLargest: largest > 0 && file.size === largest })),
      totalBytes, potentialExtraBytes });
  }
  function visibleFiles(group, absent) {
    const hasManualMissing = missing.size > 0;
    if (!hasManualMissing && !group.files.some(file => file.availabilityStatus === "missing")) return group.files;
    return group.files.filter(file => {
      if (file.availabilityStatus === "missing") {
        if (absent) absent.add(signature(file));
        return false;
      }
      return !hasManualMissing || !missing.has(signature(file));
    });
  }
  function present(group) { return withFiles(group, visibleFiles(group)); }
  async function rootOnline(row) {
    for (const root of roots || []) {
      const relative = path.relative(path.resolve(root), path.resolve(row.path));
      if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
      try { if ((await fs.stat(root)).isDirectory()) return true; } catch { /* An offline root cannot prove deletion. */ }
    }
    return false;
  }
  function removeMissing(key) {
    if (missing.delete(key)) missingRevision += 1;
  }
  function rememberMissing(row) {
    const key = signature(row);
    if (!missing.has(key)) missingRevision += 1;
    missing.set(key, { row, at: Date.now() });
  }
  async function restoreMissing(value) {
    if (!missing.size) return;
    // The live index already tracks missing paths, including restorations.
    // The manual overlay is only needed until the group recheck completes.
    if (changes) {
      if (!recheckTask && value === cached?.value && cached.key) {
        for (const key of missing.keys()) removeMissing(key);
      }
      return;
    }
    const current = pageIndexes.get(value)?.missingRevision === missingRevision
      ? null : new Set(value.groups.flatMap(group => group.files.map(signature)));
    for (const [key, record] of missing) {
      if (current && !current.has(key)) { removeMissing(key); continue; }
      if (Date.now() - record.at < cacheMs) continue;
      try { await fs.lstat(record.row.path); removeMissing(key); }
      catch (error) { if (error.code !== "ENOENT" || !await rootOnline(record.row)) removeMissing(key); else record.at = Date.now(); }
    }
  }
  async function list({ q = "", offset = 0, limit = 20, refresh = false, preview = false } = {}) {
    const query = String(q).normalize("NFKC").trim().toLowerCase();
    if (query.length > 120 || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw failure("搜索或分页参数无效。", 400, "DUPLICATE_QUERY_INVALID");
    const previous = cached?.value;
    const indexOnly = preview && !refresh && offset === 0;
    const value = await snapshot({ refresh, indexOnly, allowPrevious: indexOnly, continuation: offset > 0 });
    if (value.previewOnly) {
      // No file handles, action IDs or definitive totals until the disk pass.
      const index = buildPageIndex(value, query);
      return { availabilityPending: true, previouslyChecked: Boolean(value.revision),
        ...(value.indexChanged ? { indexChanged: true } : { pendingFiles: changes.pending }),
        summary: index.summary, total: index.groups.length,
        groups: index.groups.slice(0, Math.min(limit, 10)).map(({ code, partLabel, title }) => ({ code, partLabel, title })) };
    }
    await restoreMissing(value);
    const catalogRevision = `${value.revision}:${missingRevision}`;
    // Keep only the latest query per snapshot. Probes can change without a
    // new revision, so project and detach only the requested page.
    let index = pageIndexes.get(value);
    if (index?.missingRevision !== missingRevision || index.query !== query) {
      index = buildPageIndex(value, query);
      pageIndexes.set(value, index);
    }
    const total = index.groups.length;
    const page = structuredClone({ summary: index.summary, total, offset, hasMore: offset + limit < total, catalogRevision,
      groups: index.groups.slice(offset, offset + limit).map(present) });
    if (offset === 0 && libraryRefresh) page.libraryRefresh = libraryRefresh.read();
    if (offset === 0 && changes) {
      const checkedFiles = value === previous ? 0 : value.availability?.checkedFiles || 0;
      page.availability = { checkedFiles, reusedFiles: changes.count - checkedFiles };
    }
    return page;
  }
  function refresh(body) {
    accepting();
    const { revision } = body;
    if (Object.keys(body).length !== 1 || !Number.isSafeInteger(revision) || revision < 1) {
      throw failure("馆藏刷新记录无效。", 400, "DUPLICATE_REFRESH_INVALID");
    }
    if (!libraryRefresh) throw unavailable();
    return { libraryRefresh: libraryRefresh.retry(revision) };
  }
  function buildPageIndex(value, query) {
    const absent = new Set(missing.keys());
    const groups = [];
    let candidateGroups = 0, candidateFiles = 0, potentialExtraBytes = 0;
    for (const group of value.groups) {
      const files = visibleFiles(group, absent);
      if (files.length < 2) continue;
      const totals = fileTotals(files);
      candidateGroups += 1;
      candidateFiles += files.length;
      potentialExtraBytes += totals.potentialExtraBytes;
      if (query && !matchesGroup(group, files, query)) continue;
      groups.push(group);
    }
    const summary = absent.size ? { ...value.summary, indexedFiles: Math.max(0, value.summary.indexedFiles - absent.size),
      candidateGroups, candidateFiles, potentialExtraBytes } : value.summary;
    return { summary, groups, query, missingRevision };
  }
  async function groupFor(id, includeMissing = false) {
    if (!/^[a-f0-9]{64}$/.test(String(id || ""))) throw failure("比对组标识无效。", 400);
    const group = (await snapshot({ indexOnly: includeMissing })).groups.find(group => group.id === id);
    if (!group) throw failure("比对组已变化，请重新读取列表。", 404);
    return includeMissing ? enrich(group) : present(group);
  }
  function indexedFile(row) {
    const work = resolveWork(row.workId);
    const indexed = work?.videos?.find(file => normalized(file.path) === normalized(row.path));
    if (!indexed || signature(indexed) !== signature(row)) throw failure("视频记录已变化，请重新扫描后比对。");
    return indexed;
  }
  function currentFile(row) {
    const indexed = indexedFile(row);
    const file = resolveVideo ? resolveVideo(indexed.id) : indexed;
    if (!file || signature(file) !== signature(indexed)) throw failure("视频位置已变化，请重新读取列表。");
    ensureRealPathWithinRoots(file.path, roots, "比对视频");
    return file;
  }
  async function inspect(row, { indexedOnly = false } = {}) {
    const file = indexedOnly ? indexedFile(row) : currentFile(row);
    if (indexedOnly) ensureRealPathWithinRoots(file.path, roots, "比对视频");
    const stat = await fs.lstat(file.path, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink()) throw failure("比对目标不是普通视频文件。");
    // Indexed dates have millisecond precision; native Windows timestamps can
    // round across that boundary. Full reads still compare exact native stats.
    if (Number(stat.size) !== Number(row.size) || row.modifiedAt && Math.abs(Number(stat.mtimeNs / 1000000n) - Date.parse(row.modifiedAt)) > 1) throw failure("视频文件已变化，请重新扫描后比对。");
    const canonical = await fs.realpath(file.path);
    ensureRealPathWithinRoots(file.path, roots, "比对视频");
    return { file, stat, canonical };
  }
  async function resolve(groupId, fileId) {
    const group = await groupFor(groupId), row = group.files.find(file => file.id === String(fileId));
    if (!row) throw failure("视频不属于当前比对组。", 404);
    const { file } = await inspect(row);
    return { url: `/player.html?${new URLSearchParams({ workId: row.workId, videoId: file.id, returnTo: "/fanhao/duplicates" })}` };
  }
  async function recheck(groupId) {
    accepting(); if (recheckTask) throw failure("正在检查文件位置，请稍后。", 429);
    if (cleanupMissing && (checkOwner || probeTask)) throw failure("正在读取媒体，请结束比对后再清理索引。", 409);
    const task = (async () => {
    const group = await groupFor(groupId, true), missingFileIds = [], warnings = [];
    for (const row of group.files) {
      accepting();
      // Playback resolution returns null (or a relocated path) after manual
      // deletion. Check the owned indexed path itself to establish absence.
      try { await inspect(row, { indexedOnly: true }); removeMissing(signature(row)); }
      catch (error) {
        if (error.code === "ENOENT" && await rootOnline(row)) {
          rememberMissing(row); missingFileIds.push(row.id);
        } else {
          removeMissing(signature(row)); warnings.push({ fileId: row.id, error: safeError(error) });
        }
      }
    }
    accepting();
    if (cleanupMissing && (checkOwner || probeTask)) throw failure("正在读取媒体，请结束比对后再清理索引。", 409);
    const cleanup = cleanupMissing ? await cleanupMissing(group.files.filter(file => missingFileIds.includes(file.id))) : null;
    if (cleanup) warnings.push(...cleanup.warnings);
    const files = group.files.map(file => ({ ...file,
      availabilityStatus: missingFileIds.includes(file.id) ? "missing" : warnings.some(warning => warning.fileId === file.id) ? "unknown" : "available",
      availabilityError: warnings.find(warning => warning.fileId === file.id)?.error || "" }));
    changes?.reconcile(files);
    if (cached && (!changes || cleanup?.removedFileIds?.length)) cached.key = null;
    return { group: present({ ...group, files }), missingFileIds, warnings, ...(cleanup ? { cleanup } : {}) };
    })();
    recheckTask = task;
    try { return await task; } finally { if (recheckTask === task) recheckTask = null; }
  }
  async function cleanup({ groupId, q = "" } = {}) {
    accepting();
    if (!cleanupMissing) throw unavailable();
    if (recheckTask || checkOwner || probeTask) throw failure("正在检查或读取文件，请任务结束后再清理索引。", 409);
    const query = String(q).normalize("NFKC").trim().toLowerCase();
    if (query.length > 120 || groupId !== undefined && !/^[a-f0-9]{64}$/.test(String(groupId))) throw failure("清理范围无效。", 400);
    const task = (async () => {
      // Reload database ownership but inspect only the selected scope below.
      const value = await snapshot({ refresh: true, indexOnly: true });
      const groups = value.groups.filter(group => (groupId === undefined || group.id === groupId)
        && (!query || matchesGroup(group, group.files, query)));
      const checked = await checkDuplicateAvailability({ groups }, roots);
      accepting();
      const files = checked.groups.flatMap(group => group.files);
      const result = await cleanupMissing(files.filter(file => file.availabilityStatus === "missing"));
      changes?.reconcile(files);
      if (cached && (!changes || result.removedFileIds.length)) cached.key = null;
      return { ...result, checkedFiles: files.length, uncertainFiles: files.filter(file => file.availabilityStatus === "unknown").length };
    })();
    recheckTask = task;
    try { return await task; } finally { if (recheckTask === task) recheckTask = null; }
  }
  function chosenFiles(group, fileIds) {
    if (fileIds === undefined) return group.files;
    if (!Array.isArray(fileIds) || fileIds.length < 2 || fileIds.length > 64 || fileIds.some(id => typeof id !== "string")) throw failure("请选择本组的 2 至 64 份文件。", 400);
    const ids = new Set(fileIds);
    if (ids.size !== fileIds.length || fileIds.some(id => !group.files.some(file => file.id === id))) throw failure("所选文件不属于当前比对组。", 400);
    return group.files.filter(file => ids.has(file.id));
  }
  async function probe(groupId, fileIds) {
    accepting(); if (probeTask) throw failure("正在读取媒体参数，请稍后。", 429);
    if (cleanupMissing && recheckTask) throw failure("正在检查并清理索引，请稍后。", 409);
    const task = (async () => {
      const group = await groupFor(groupId);
      const chosen = chosenFiles(group, fileIds);
      if (chosen.length > 64) throw failure("本组文件超过 64 份，请先选两份重点对比。", 422);
      const results = new Map();
      for (const row of chosen) {
        accepting();
        try {
          const before = await inspect(row);
          const value = await videoProbeService.probeCachedAsync(before.file);
          const after = await inspect(row);
          if (!equalStat(before.stat, after.stat) || before.canonical !== after.canonical) throw failure("读取期间文件已变化。");
          if (!value) throw failure("未能取得媒体参数。", 422);
          probes.set(signature(row), value); while (probes.size > 2000) probes.delete(probes.keys().next().value);
        } catch (error) { results.set(row.id, safeError(error)); }
      }
      const value = enrich(group);
      return { group: { ...value, files: value.files.map(file => ({ ...file, ...(results.has(file.id) ? { probeError: results.get(file.id) } : {}) })) } };
    })();
    probeTask = task;
    try { return await task; } finally { if (probeTask === task) probeTask = null; }
  }
  const publicJob = job => {
    const value = structuredClone(job);
    if (value.status === "complete") {
      for (const row of targets.get(job) || []) {
        const indexed = resolveWork(row.workId)?.videos?.find(file => normalized(file.path) === normalized(row.path));
        if (!indexed || signature(indexed) !== signature(row)) {
          const file = value.files.find(file => file.id === row.id);
          Object.assign(file, { status: "changed", error: "校验后视频索引已变化，请重新校验。" }); delete file.sha256;
        }
      }
      value.matches = value.matches.filter(match => match.fileIds.every(id => value.files.some(file => file.id === id && file.status === "hashed")));
    }
    return value;
  };
  function check(id) {
    const job = jobs.get(String(id)); if (!job) throw failure("校验记录已过期，请重新校验。", 404);
    return { job: publicJob(job) };
  }
  function cancel(id) {
    const job = jobs.get(String(id)); if (!job) throw failure("校验记录不存在。", 404);
    if (checkOwner?.job === job) { job.cancelRequested = true; checkOwner.controller.abort(); }
    return { job: publicJob(job) };
  }
  async function startCheck(groupId, fileIds) {
    accepting();
    if (cleanupMissing && recheckTask) throw failure("正在检查并清理索引，请稍后。", 409);
    if (checkOwner) {
      if (checkOwner.job.groupId === groupId) return { job: publicJob(checkOwner.job) };
      throw failure("已有内容校验正在运行，请等待或先取消。", 409, "DUPLICATE_CHECK_BUSY");
    }
    const whole = await groupFor(groupId), group = { ...whole, files: chosenFiles(whole, fileIds) }; accepting();
    if (cleanupMissing && recheckTask) throw failure("正在检查并清理索引，请稍后。", 409);
    if (checkOwner) throw failure("已有内容校验正在运行，请等待或先取消。", 409, "DUPLICATE_CHECK_BUSY");
    if (group.files.length > 64) throw failure("本组文件超过 64 份，请先选两份重点对比。", 422);
    while (jobs.size >= 20) jobs.delete(jobs.keys().next().value);
    const job = { id: crypto.randomUUID(), groupId, status: "running", startedAt: new Date().toISOString(),
      progressBytes: 0, totalBytes: 0, files: group.files.map(file => ({ id: file.id, status: "pending" })), matches: [] };
    targets.set(job, group.files);
    const owner = { job, controller: new AbortController(), task: null }; checkOwner = owner; jobs.set(job.id, job);
    owner.task = runCheck(owner, group).catch(error => {
      job.status = owner.controller.signal.aborted ? "cancelled" : "failed";
      if (job.status === "failed") job.error = safeError(error);
    }).finally(() => {
      job.finishedAt = new Date().toISOString(); if (checkOwner === owner) checkOwner = null;
    });
    return { job: publicJob(job) };
  }
  async function runCheck(owner, group) {
    const { job, controller } = owner, signal = controller.signal, contexts = new Map(), physical = new Map(), buckets = new Map();
    for (const [index, row] of group.files.entries()) {
      signal.throwIfAborted();
      try {
        const context = await inspect(row); signal.throwIfAborted(); contexts.set(row.id, context);
        // SMB servers may reuse device/inode numbers across shares. Only an
        // identical canonical path can bypass a full content read.
        const key = normalized(context.canonical);
        if (physical.has(key)) { Object.assign(job.files[index], { status: "same_file", sameAs: physical.get(key) }); continue; }
        physical.set(key, row.id);
        const size = String(context.stat.size); if (!buckets.has(size)) buckets.set(size, []); buckets.get(size).push({ row, result: job.files[index] });
      } catch (error) { signal.throwIfAborted(); Object.assign(job.files[index], { status: error.code === "DUPLICATE_CHANGED" ? "changed" : "unavailable", error: safeError(error) }); }
    }
    for (const bucket of buckets.values()) {
      if (bucket.length < 2) {
        const item = bucket[0], alias = job.files.find(file => file.sameAs === item.row.id);
        Object.assign(item.result, alias ? { status: "same_file" } : { status: "size_distinct" }); continue;
      }
      job.totalBytes += bucket.reduce((sum, item) => sum + item.row.size, 0);
    }
    const buffer = Buffer.alloc(1024 * 1024);
    for (const bucket of buckets.values()) for (const { row, result } of bucket) {
      signal.throwIfAborted(); if (result.status !== "pending") continue;
      let handle;
      try {
        const before = contexts.get(row.id); currentFile(row);
        handle = await fs.open(row.path, "r");
        if (!equalStat(before.stat, await handle.stat({ bigint: true }))) throw failure("校验前文件已变化。");
        result.status = "hashing"; const hash = crypto.createHash("sha256"); let position = 0;
        while (position < row.size) {
          signal.throwIfAborted();
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, row.size - position), position);
          signal.throwIfAborted(); if (!bytesRead) throw failure("校验期间文件已变化。");
          hash.update(buffer.subarray(0, bytesRead)); position += bytesRead; job.progressBytes += bytesRead; await yieldTurn();
        }
        const after = await inspect(row);
        if (!equalStat(before.stat, await handle.stat({ bigint: true })) || !equalStat(before.stat, after.stat) || before.canonical !== after.canonical) throw failure("校验期间文件已变化。");
        Object.assign(result, { status: "hashed", sha256: hash.digest("hex") });
      } catch (error) {
        signal.throwIfAborted(); Object.assign(result, { status: error.code === "DUPLICATE_CHANGED" ? "changed" : "unavailable", error: safeError(error) });
      } finally { if (handle) await handle.close(); }
    }
    signal.throwIfAborted();
    for (const result of job.files.filter(file => file.status === "hashed")) {
      const row = group.files.find(file => file.id === result.id), before = contexts.get(result.id);
      try {
        const after = await inspect(row);
        if (!equalStat(before.stat, after.stat) || before.canonical !== after.canonical) throw failure("校验结束前文件已变化。");
      } catch (error) { Object.assign(result, { status: "changed", error: safeError(error) }); delete result.sha256; }
    }
    for (const result of job.files.filter(file => file.status === "same_file")) {
      signal.throwIfAborted();
      const referenceId = result.sameAs || job.files.find(file => file.sameAs === result.id)?.id;
      try {
        if (!referenceId) throw failure("文件别名引用已变化，请重新校验。");
        const pairs = [result.id, referenceId].map(id => ({ row: group.files.find(file => file.id === id), before: contexts.get(id) }));
        const inspected = [];
        for (const { row, before } of pairs) {
          const after = await inspect(row);
          if (!equalStat(before.stat, after.stat) || before.canonical !== after.canonical) throw failure("文件别名在校验期间已变化。");
          inspected.push(after);
        }
        if (normalized(inspected[0].canonical) !== normalized(inspected[1].canonical)) throw failure("文件别名已不再指向同一文件。");
      } catch (error) { Object.assign(result, { status: "changed", error: safeError(error) }); }
    }
    signal.throwIfAborted(); const hashes = new Map();
    for (const file of job.files.filter(file => file.status === "hashed")) {
      if (!hashes.has(file.sha256)) hashes.set(file.sha256, []); hashes.get(file.sha256).push(file.id);
    }
    job.matches = [...hashes.values()].filter(ids => ids.length > 1).map(fileIds => ({ fileIds, bytes: group.files.find(file => file.id === fileIds[0]).size }));
    job.status = "complete";
  }
  function beginStop() { closing = true; cached = null; changes?.close(); checkOwner?.controller.abort(); }
  async function stop() {
    beginStop();
    const owner = workerOwner;
    owner?.terminate();
    const tasks = [owner?.exited, pending?.task, checkOwner?.task, probeTask, recheckTask].filter(Boolean); let timer;
    try { await Promise.race([Promise.allSettled(tasks), new Promise((_, reject) => { timer = setTimeout(() => reject(failure("比对读取尚未结束。", 503, "DUPLICATE_STOP_INCOMPLETE")), stopTimeoutMs); })]); }
    finally { clearTimeout(timer); }
  }
  function prewarm() {
    return snapshot({ indexOnly: true }).then(() => {});
  }
  return { list, prewarm, resolve, recheck, cleanup, refresh, probe, startCheck, check, cancel, beginStop, stop };
}
