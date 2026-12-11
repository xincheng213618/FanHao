import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { extractWorkCodes } from "../../../../../lib/code-parser.js";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";

const INCOMPLETE = /(?:\.aria2|\.part|\.partial|\.crdownload|\.download|\.tmp)$/i;
const MEDIA = /\.(?:mp4|mkv|avi|mov|wmv|flv|m4v|ts|m2ts|webm|iso)$/i;
const EXCLUDED = /^(?:\.|\$|System Volume Information$|Recovery$)/i;
const ACTIVE = new Set(["running", "stopping"]);
const within = (file, root) => { const r = path.relative(root, file); return !r || (!r.startsWith("..") && !path.isAbsolute(r)); };
const signature = (s) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}`;
const temporaryIdentity = (stat) => stat?.isFile() && stat.ino ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null;
const readTemporary = (file) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const sameTemporary = (current, before) => current?.isFile() && temporaryIdentity(current) === temporaryIdentity(before)
  && current.size === before.size && current.mtimeNs === before.mtimeNs;
const fail = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });

export function createFileWorkflowService({ dataDir, roots, indexedPaths = () => [], indexedPathRevision, maxFiles = 5000 }) {
  const stateDir = path.resolve(dataDir, "file-workflows");
  const allowedRoots = [...new Set(roots.map((root) => path.resolve(root)))];
  let active = null;
  let closing = false;
  let running = null;
  let previewing = null;
  const lockPath = path.join(stateDir, "execution.lock");

  function validate(file) {
    const resolved = path.resolve(file);
    if (!allowedRoots.some((root) => within(resolved, root))) throw fail("目录不在允许的整理范围内", 400);
    ensureRealPathWithinRoots(resolved, allowedRoots, "整理路径");
    if (within(resolved, stateDir) || within(stateDir, resolved)) throw fail("任务数据目录不能参与文件整理", 400);
    return resolved;
  }
  function save(job) {
    fs.mkdirSync(stateDir, { recursive: true });
    job.updatedAt = new Date().toISOString();
    const destination = path.join(stateDir, `${job.id}.json`);
    const temporary = `${destination}.${process.pid}.tmp`;
    const fd = fs.openSync(temporary, "w");
    try { fs.writeFileSync(fd, JSON.stringify(job)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, destination);
  }
  function read(id) {
    if (!/^[a-f0-9-]{36}$/.test(String(id))) throw fail("任务不存在", 404);
    if (active?.id === id) return active;
    try {
      const job = JSON.parse(fs.readFileSync(path.join(stateDir, `${id}.json`), "utf8"));
      if (job.version !== 1 || job.id !== id || !Array.isArray(job.items)) throw new Error("Invalid journal");
      return job;
    } catch { throw fail("任务不存在或记录损坏", 404); }
  }
  function summary(job, includeItems = true) {
    const executable = job.items.filter((item) => !item.reason);
    let status = job.status;
    if (ACTIVE.has(status) && active?.id !== job.id && !lockOwnerAlive(job.id)) status = "interrupted";
    return {
      id: job.id, kind: job.kind, status, source: job.source, target: job.target,
      createdAt: job.createdAt, updatedAt: job.updatedAt, error: job.error || "",
      totalFiles: executable.length, completedFiles: executable.filter((item) => item.phase === "done").length,
      totalBytes: executable.reduce((sum, item) => sum + item.bytes, 0),
      skippedFiles: job.items.length - executable.length,
      items: includeItems ? job.items.map(({ source, target, code, bytes, reason, phase }) => ({ source, target, code, bytes, reason, phase })) : undefined
    };
  }
  function lockOwnerAlive(jobId) {
    try {
      const owner = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (typeof owner.jobId === "string" && owner.jobId !== jobId) return false;
      if (!Number.isInteger(owner.pid) || owner.pid <= 0) return true;
      process.kill(owner.pid, 0);
      return true;
    } catch (error) { return !["ENOENT", "ESRCH"].includes(error.code); }
  }
  function list() {
    let entries = [];
    try { entries = fs.readdirSync(stateDir).filter((name) => /^[a-f0-9-]{36}\.json$/.test(name)); } catch {}
    return entries.flatMap((name) => { try { return [summary(read(name.slice(0, -5)), false)]; } catch { return []; } })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100);
  }

  function indexedFileKeys() {
    const keys = new Set();
    for (const file of indexedPaths()) {
      keys.add(path.resolve(file).toLowerCase());
      try { keys.add(fs.realpathSync.native(file).toLowerCase()); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    return keys;
  }
  function isIndexed(file, keys) {
    if (keys.has(path.resolve(file).toLowerCase())) return true;
    try { return keys.has(fs.realpathSync.native(file).toLowerCase()); } catch (error) { if (error.code !== "ENOENT") throw error; return false; }
  }

  function checkPreviewOpen() {
    if (closing) throw fail("服务正在停止，文件预览已取消", 503);
  }

  async function preview(input) {
    let { kind, source, target } = input || {};
    if (closing || active || previewing) throw fail("已有任务正在运行或生成预览，请稍后再试");
    if (!["organize", "migrate"].includes(kind)) throw fail("请选择整理或迁移", 400);
    if (typeof source !== "string" || typeof target !== "string" || !path.isAbsolute(source) || !path.isAbsolute(target)) throw fail("源目录和目标目录必须是完整路径", 400);
    source = validate(source); target = validate(target);
    if (within(source, target) || within(target, source)) throw fail("源目录与目标目录不能相同或互相包含", 400);
    let finishPreview;
    // The caller owns preview errors; shutdown owns the physical I/O drain.
    previewing = new Promise(resolve => { finishPreview = resolve; });
    try {
      const sourceStat = await fsp.stat(source);
      checkPreviewOpen();
      if (!sourceStat.isDirectory()) throw fail("请先创建源目录和目标目录", 400);
      const targetStat = await fsp.stat(target);
      checkPreviewOpen();
      if (!targetStat.isDirectory()) throw fail("请先创建源目录和目标目录", 400);
      const sourceReal = await fsp.realpath(source);
      checkPreviewOpen();
      const targetReal = await fsp.realpath(target);
      checkPreviewOpen();
      if (within(sourceReal, targetReal) || within(targetReal, sourceReal)) throw fail("源目录与目标目录实际指向重叠位置", 400);
      const indexed = indexedFileKeys();
      const items = [], targets = new Set();
      const entries = await fsp.readdir(source, { withFileTypes: true });
      checkPreviewOpen();
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (EXCLUDED.test(entry.name)) continue;
        const base = path.join(source, entry.name);
        const group = [];
        await collect(base, group);
        checkPreviewOpen();
        const unfinished = group.some((file) => INCOMPLETE.test(file.file));
        const codes = extractWorkCodes(entry.name);
        const code = codes.length === 1 ? codes[0] : "";
        for (const item of group) {
          if (items.length >= maxFiles) throw fail(`单次预览最多 ${maxFiles} 个文件，请缩小源目录`, 400);
          const relative = path.relative(source, item.file);
          // Keep the original name (including quality, part and U/UC suffixes).
          const destination = kind === "organize"
            ? path.join(target, code || "unknown", relative)
            : path.join(target, relative);
          const key = destination.toLowerCase();
          let reason = item.reason || (unfinished ? "同组存在未完成下载" : "");
          if (!reason && isIndexed(item.file, indexed)) reason = "已入库文件，请使用作品迁移以同步数据库";
          if (!reason && kind === "organize" && !code) reason = codes.length ? "检测到多个番号" : "未识别番号";
          if (!reason && kind === "organize" && !entry.isDirectory() && !MEDIA.test(entry.name)) reason = "根目录非视频文件，保留原位";
          if (!reason && fs.existsSync(`${item.file}.aria2`)) reason = "下载尚未完成";
          if (!reason && (targets.has(key) || fs.existsSync(destination))) reason = "目标同名文件已存在";
          if (!reason) { validate(item.file); validate(destination); targets.add(key); }
          items.push({ source: item.file, target: destination, code, bytes: item.stat?.size || 0,
            signature: item.stat ? signature(item.stat) : "", reason, phase: "planned" });
        }
      }
      const job = { version: 1, id: crypto.randomUUID(), kind, source, target, sourceReal, targetReal,
        status: "preview", createdAt: new Date().toISOString(), items };
      checkPreviewOpen();
      save(job);
      return summary(job);
    } finally { previewing = null; finishPreview(); }
  }

  async function collect(file, result) {
    checkPreviewOpen();
    if (result.length >= maxFiles) throw fail("目录过大，请缩小扫描范围", 400);
    const stat = await fsp.lstat(file);
    checkPreviewOpen();
    if (stat.isSymbolicLink()) { result.push({ file, reason: "跳过链接或联接目录" }); return; }
    if (stat.isFile()) { result.push({ file, stat }); return; }
    if (!stat.isDirectory()) return;
    validate(file);
    const entries = await fsp.readdir(file, { withFileTypes: true });
    checkPreviewOpen();
    for (const entry of entries) {
      if (!EXCLUDED.test(entry.name)) await collect(path.join(file, entry.name), result);
    }
  }

  function claim(jobId) {
    fs.mkdirSync(stateDir, { recursive: true });
    if (fs.existsSync(lockPath)) {
      let owner;
      try { owner = JSON.parse(fs.readFileSync(lockPath, "utf8")); } catch { throw fail("任务锁损坏，需要检查任务目录"); }
      if (!Number.isInteger(owner.pid) || owner.pid <= 0) throw fail("任务锁无效");
      let alive = true;
      try { process.kill(owner.pid, 0); } catch (error) { if (error.code === "ESRCH") alive = false; }
      if (alive) throw fail("另一个服务正在执行整理任务");
      fs.unlinkSync(lockPath);
    }
    const fd = fs.openSync(lockPath, "wx");
    try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, jobId })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }

  function run(id) {
    if (closing || previewing) throw fail("服务正在停止或生成预览");
    if (active) { if (active.id === id) return summary(active); throw fail("请等待当前文件任务结束"); }
    const job = read(id);
    if (job.status === "completed") return summary(job);
    if (!job.items.some((item) => !item.reason)) throw fail("没有可以执行的文件");
    claim(id);
    active = job;
    job.status = "running"; job.error = "";
    try { save(job); } catch (error) { active = null; fs.unlinkSync(lockPath); throw error; }
    running = execute(job).catch((error) => {
      job.status = "blocked";
      job.error = `任务记录保存失败，已停止：${error.message}`;
      console.error("[file-workflows]", job.id, job.error);
    }).finally(() => {
      active = null; running = null;
      try { fs.unlinkSync(lockPath); } catch {}
    });
    return summary(job);
  }

  async function execute(job) {
    try {
      checkDirectories(job);
      let indexed, indexedRevision;
      function assertSourceUnindexed(file) {
        const revision = indexedPathRevision?.();
        if (revision == null || revision !== indexedRevision || !indexed) {
          indexed = indexedFileKeys();
          indexedRevision = revision;
        }
        if (isIndexed(file, indexed)) throw fail("预览后文件已入库，请改用作品迁移");
      }
      for (let i = 0; i < job.items.length; i += 1) {
        const item = job.items[i];
        if (item.reason) continue;
        if (item.phase === "done") { await cleanupTemporary(job, item, i); continue; }
        if (closing || job.status === "stopping") { job.status = "interrupted"; save(job); return; }
        assertSourceUnindexed(item.source);
        await moveFile(job, item, i, assertSourceUnindexed);
      }
      job.status = "completed"; save(job);
    } catch (error) { job.status = "blocked"; job.error = String(error.message || error); save(job); }
  }

  function temporaryPath(job, item, index) {
    const id = item.temporaryId ?? job.id;
    if (!/^[a-f0-9-]{36}$/.test(id)) throw fail("临时文件记录无效");
    return `${item.target}.fanhao-${id}-${index}.partial`;
  }

  function requireTemporary(temporary, before) {
    if (!sameTemporary(readTemporary(temporary), before)) throw fail("临时文件身份发生变化");
  }

  function withVerifiedTemporary(temporary, before, flags, operation) {
    const fd = fs.openSync(temporary, flags);
    try {
      if (!temporaryIdentity(before) || !sameTemporary(fs.fstatSync(fd, { bigint: true }), before)) throw fail("临时文件身份发生变化");
      operation(fd);
    } finally { fs.closeSync(fd); }
  }

  function setTemporaryMode(temporary, before, sourceMode) {
    const mode = sourceMode & 0o7777;
    if ((before.mode & 0o7777n) !== BigInt(mode)) {
      withVerifiedTemporary(temporary, before, "r", (fd) => fs.fchmodSync(fd, mode));
    }
    requireTemporary(temporary, before);
  }

  function syncTemporary(temporary, before) {
    const mode = Number(before.mode & 0o7777n);
    if (mode & 0o200) {
      withVerifiedTemporary(temporary, before, "r+", fs.fsyncSync);
      return;
    }
    // Windows needs a writable handle to flush a copy of a read-only source.
    withVerifiedTemporary(temporary, before, "r", (fd) => {
      fs.fchmodSync(fd, mode | 0o200);
      try { withVerifiedTemporary(temporary, before, "r+", fs.fsyncSync); }
      finally { fs.fchmodSync(fd, mode); }
    });
  }

  async function copyToTemporary(job, item, temporary) {
    await fsp.mkdir(path.dirname(item.target), { recursive: true });
    checkDirectories(job, item);
    validate(temporary);
    item.phase = "copying";
    item.temporaryIdentity = null;
    save(job);
    // The filesystem copy carries metadata such as NTFS alternate data streams.
    await fsp.copyFile(item.source, temporary, fs.constants.COPYFILE_EXCL);
    const written = readTemporary(temporary);
    if (!written?.isFile()) throw fail("临时文件身份发生变化");
    syncTemporary(temporary, written);
    requireTemporary(temporary, written);
    const hash = await hashFile(temporary);
    if (hash !== await hashFile(item.source) || signature(await fsp.lstat(item.source)) !== item.signature) {
      throw fail("复制期间源文件发生变化，保留源文件");
    }
    checkDirectories(job, item);
    requireTemporary(temporary, written);
    item.temporaryIdentity = temporaryIdentity(written);
    item.hash = hash;
    item.phase = "copied";
    save(job);
    return written;
  }

  async function moveFile(job, item, index, assertSourceUnindexed) {
    checkDirectories(job, item);
    if (fs.lstatSync(item.target, { throwIfNoEntry: false })?.isSymbolicLink()) throw fail("目标文件变成了链接，停止任务");
    if (!within(item.source, job.source) || !within(item.target, job.target)) throw fail("任务路径不属于预览目录");
    let temporary = temporaryPath(job, item, index);
    const sourceExists = fs.existsSync(item.source);
    if (!sourceExists) {
      if (item.phase === "published" && item.hash && await hashFile(item.target) === item.hash) { item.phase = "done"; save(job); await cleanupTemporary(job, item, index); return; }
      throw fail("源文件已不存在，需要检查任务记录");
    }
    const sourceStat = await fsp.lstat(item.source);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || signature(sourceStat) !== item.signature) throw fail("预览后源文件发生变化，请重新预览");
    if (fs.existsSync(`${item.source}.aria2`) || fs.existsSync(`${item.source}.part`)) throw fail("检测到下载中的文件，停止任务");
    if (item.phase === "published") {
      if (await hashFile(item.target) !== item.hash || await hashFile(item.source) !== item.hash) throw fail("恢复校验失败，保留源文件和目标文件");
    } else {
      if (fs.existsSync(item.target)) {
        // A process may stop after linking but before persisting 'published'.
        const identity = temporaryIdentity(readTemporary(temporary));
        if (item.phase !== "copied" || !identity || identity !== temporaryIdentity(readTemporary(item.target))
          || item.temporaryIdentity && identity !== item.temporaryIdentity
          || await hashFile(item.target) !== item.hash) throw fail("目标已存在，未覆盖任何文件");
      } else {
        let stage = readTemporary(temporary);
        if (stage && (!stage.isFile() || item.temporaryIdentity && temporaryIdentity(stage) !== item.temporaryIdentity)) {
          throw fail("临时文件身份发生变化");
        }
        if (stage && item.phase === "planned") throw fail("临时文件路径已被占用，已保留现有文件");
        if (stage && item.phase === "copied") {
          if (!item.hash || await hashFile(temporary) !== item.hash) throw fail("临时文件内容发生变化，已保留现有文件");
          if (await hashFile(item.source) !== item.hash || signature(await fsp.lstat(item.source)) !== item.signature) {
            throw fail("恢复校验失败，保留源文件和临时文件");
          }
          checkDirectories(job, item);
          requireTemporary(temporary, stage);
        } else {
          if (stage) {
            // An incomplete copy may predate identity recording. Keep it and copy beside it.
            item.temporaryId = crypto.randomUUID();
            temporary = temporaryPath(job, item, index);
          }
          stage = await copyToTemporary(job, item, temporary);
        }
        validate(item.target);
        setTemporaryMode(temporary, stage, sourceStat.mode);
        // Atomic no-overwrite publication, also for cross-volume source copies.
        await fsp.link(temporary, item.target);
        requireTemporary(item.target, stage);
      }
      item.phase = "published"; save(job);
    }
    checkDirectories(job, item);
    const targetBeforeHash = fs.lstatSync(item.target);
    if (targetBeforeHash.isSymbolicLink()) throw fail("目标文件变成了链接，保留源文件");
    if (!targetBeforeHash.isFile() || await hashFile(item.target) !== item.hash) throw fail("删除源文件前校验失败，保留两份文件");
    // Recheck ownership and identity after the final asynchronous read.
    assertSourceUnindexed(item.source);
    checkDirectories(job, item);
    const finalSource = fs.lstatSync(item.source, { throwIfNoEntry: false });
    const finalTarget = fs.lstatSync(item.target, { throwIfNoEntry: false });
    if (!finalSource?.isFile() || signature(finalSource) !== item.signature
      || !finalTarget?.isFile() || signature(finalTarget) !== signature(targetBeforeHash)) {
      throw fail("删除源文件前校验失败，保留两份文件");
    }
    fs.unlinkSync(item.source);
    item.phase = "done"; save(job);
    await cleanupTemporary(job, item, index);
  }

  function checkDirectories(job, item) {
    if (fs.realpathSync.native(validate(job.source)) !== job.sourceReal || fs.realpathSync.native(validate(job.target)) !== job.targetReal) throw fail("预览后目录指向发生变化，请重新预览");
    if (item) {
      validate(item.source); validate(item.target);
      ensureRealPathWithinRoots(item.source, [job.source], "源文件");
      ensureRealPathWithinRoots(item.target, [job.target], "目标文件");
    }
  }

  async function cleanupTemporary(job, item, index) {
    const temporary = temporaryPath(job, item, index);
    if (!readTemporary(temporary)) return;
    checkDirectories(job, item);
    const identity = temporaryIdentity(readTemporary(temporary));
    // Only remove our remaining publication link, never a replacement file.
    if (identity && identity === temporaryIdentity(readTemporary(item.target))
      && (!item.temporaryIdentity || identity === item.temporaryIdentity)) fs.unlinkSync(temporary);
  }

  function beginStop() {
    closing = true;
    if (active && ACTIVE.has(active.status)) { active.status = "stopping"; save(active); }
  }

  return {
    preview, run, list, detail: (id) => summary(read(id)),
    config: () => ({ roots: allowedRoots, maxFiles, download: { provider: "115", mode: "external", description: "使用 115 下载到本地后，选择下载目录进行整理。" } }),
    stop(id) {
      const job = read(id);
      if (active?.id === id) { job.status = "stopping"; save(job); }
      return summary(job);
    },
    beginStop,
    async close() { beginStop(); await Promise.all([running, previewing]); }
  };
}

async function hashFile(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
