import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { parentPort, workerData } from "node:worker_threads";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";
import { atomic, copyPath, driveOf, openStore, signature, skipMissingSource } from "./store.js";
import { describe, hasNewShortLead, rebuild, UNSUPPORTED_SEGMENT_TIMING } from "./mp4.js";
import { UnsupportedFrameOrder } from "./picture-order.js";
import { inspect, SourceDecodeMismatch, verifyDecodedTimeline, verifySourceSamples } from "./probe.js";
import { recoveryInputs, replaceVerified } from "./replace.js";
import { deleteDamaged } from "./deletions.js";
import { missingIndex } from "./unplayable.js";
import { createRepairQueue, manualRetryCategory } from "./retry.js";

const { job, dbFile, ffprobePath, control } = workerData;
const db = openStore(dbFile);
// The advanced clock path is only available after an explicit single-file
// recheck of an earlier timing skip. Ordinary scans and automatic retries
// keep the conservative parser, even when the same folder is scanned again.
const recoverTiming = job.kind === "repair" && !!job.parent && !!db.prepare(
  "SELECT 1 FROM jobs j JOIN files f ON f.id=j.recheckOf WHERE j.id=? AND j.kind='scan' AND j.state='done' " +
  "AND j.automatic=0 AND f.state='skip' AND f.note=?").get(job.parent,"已保留原片 · " + UNSUPPORTED_SEGMENT_TIMING);
const flags = new Int32Array(control);
const stopped = new Error("任务停止");
let last = 0, current = {}, transfer;
function checkpoint() {
  if (Atomics.load(flags, 0) === 1) {
    transfer = null;
    parentPort.postMessage({ paused: true });
    while (Atomics.load(flags, 0) === 1) Atomics.wait(flags, 0, 1);
  }
  if (Atomics.load(flags, 0) === 2) throw stopped;
}

function progress(stage, n, total, unit = "bytes") {
  checkpoint();
  if (current.retry) stage = "重试 1/1 · " + stage;
  const now = Date.now();
  if (now - last < 250 && n !== 0 && stage === current.stage) return;
  current.stage = stage;
  last = now;
  if (!total || !transfer || transfer.stage !== stage) transfer = { stage, time: now, start: n };
  const rate = total && now > transfer.time ? 1000 * (n - transfer.start) / (now - transfer.time) : 0;
  parentPort.postMessage({ ...current, stage, n, total, rate, unit });
}

function validate(location, directory = false) {
  ensureRealPathWithinRoots(location, [job.folder]);
  const stat = directory && location === job.root
    ? fs.statSync(location, { bigint: true }) : fs.lstatSync(location, { bigint: true });
  if (job.drive.startsWith("volume:") && "volume:" + stat.dev !== job.drive) throw new Error("文件所在卷已改变");
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) throw new Error("目标已改变或为链接");
  return stat;
}

const insert = db.prepare("INSERT OR IGNORE INTO files(job,file,state,note) VALUES(?,?,?,?)");
function inventory() {
  const next = db.prepare("SELECT path FROM dirs WHERE job=? LIMIT 1");
  const folder = db.prepare("INSERT OR IGNORE INTO dirs VALUES(?,?)");
  const remove = db.prepare("DELETE FROM dirs WHERE job=? AND path=?");
  for (let dir; (dir = next.get(job.id)?.path);) {
    current = { file: dir };
    progress("枚举目录");
    let entries;
    try {
      ensureRealPathWithinRoots(dir, [job.root]);
      validate(dir, true);
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (dir === job.folder) throw error;
      insert.run(job.id, dir, "error", error.message);
      remove.run(job.id, dir);
      continue;
    }
    atomic(db, () => {
      for (const item of entries) {
        if (item.isSymbolicLink() || /^[.$]|^(System Volume Information|Recovery)$/i.test(item.name)) continue;
        const file = path.join(dir, item.name);
        if (item.isDirectory()) folder.run(job.id, file);
        else if (item.isFile() && /\.(mp4|m4v)$/i.test(item.name)) insert.run(job.id, file, "index", "");
      }
      remove.run(job.id, dir);
    });
  }
}

// Never trust a pathname alone. An exchanged source, removed copy or broader
// scan scope must not inherit a successful repair from an earlier run.
function reuse(row, stat) {
  const sig = signature(stat);
  const saved = db.prepare("SELECT * FROM files WHERE file=? AND signature=? AND state='saved' ORDER BY id DESC LIMIT 1")
    .get(row.file, sig);
  if (saved && (saved.output === copyPath(row.file) || saved.output === row.file)) {
    let valid = false;
    try { valid = signature(validate(saved.output)) === saved.outputSig; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (valid) {
      db.prepare("UPDATE files SET state='fixed',signature=?,output=?,width=?,height=?,quality=?,bytes=?,codec=?,reused=1,note=? WHERE id=?")
        .run(sig,saved.output,saved.width,saved.height,saved.quality,saved.bytes,saved.codec,"已修复文件未变化",row.id);
      return true;
    }
    db.prepare("UPDATE files SET state='lost',note='副本缺失或身份变化' WHERE id=?").run(saved.id);
  }
  const seen = db.prepare("SELECT * FROM files WHERE file=? AND signature=? AND job<>? AND original IS NULL AND " +
    "(state IN ('ok','risk','damaged') OR (state='skip' AND note!='不在 4K 范围' AND ?=1)) ORDER BY id DESC LIMIT 1")
    .get(row.file, sig, job.id, job.quick);
  if (!seen) return false;
  const filtered = job.only4k && !seen.quality;
  // A failed repair left the discovery row as risk/eligible=0. Bypass its
  // cache in both identify and scan, never promoting the old row directly.
  const timingSkip = (seen.state === "risk" && !seen.eligible &&
      seen.note?.endsWith(" · 已跳过，保留原片 · " + UNSUPPORTED_SEGMENT_TIMING)) ||
    (seen.state === "skip" && seen.note === "已保留原片 · " + UNSUPPORTED_SEGMENT_TIMING);
  if (!filtered && timingSkip && (job.recheckOf || hasNewShortLead(row.file))) return false;
  db.prepare("UPDATE files SET signature=?,width=?,height=?,quality=?,bytes=?,codec=?,state=?,eligible=?,backwards=?,maxMs=?,note=?,reused=1 WHERE id=?")
    .run(sig,seen.width,seen.height,seen.quality,seen.bytes,seen.codec,filtered ? "skip" : seen.state,filtered ? 0 : seen.eligible,
      filtered ? null : seen.backwards,filtered ? null : seen.maxMs,filtered ? "不在 4K 范围" : seen.note,row.id);
  return true;
}

function identify(row) {
  const stat = validate(row.file);
  if (row.signature && signature(stat) !== row.signature) throw new Error("源文件已变更，请重新发现");
  if (reuse(row,stat)) return;
  db.prepare("UPDATE files SET signature=?,bytes=? WHERE id=?").run(signature(stat), Number(stat.size), row.id);
  let meta;
  try { meta = describe(row.file); }
  catch (error) {
    // Fragmented and multi-track inputs can still be diagnosed without
    // qualifying them for the single-track, non-fragmented copy path.
    const data = execFileSync(ffprobePath, ["-v", "error", "-protocol_whitelist", "file",
      "-select_streams", "V:0", "-show_entries", "stream=codec_name,width,height", "-of", "json", row.file],
      { encoding: "utf8", stdio:["ignore","pipe","pipe"], windowsHide: true, timeout: 15000, maxBuffer: 32768 });
    const stream = JSON.parse(data).streams?.[0];
    if (!stream?.width || !stream?.height) throw error;
    meta = { width: stream.width, height: stream.height, codec: stream.codec_name, reason: error.message };
  }
  const { width, height, codec, reason } = meta;
  const high = Number(Math.max(width, height) >= 3840 || Math.min(width, height) >= 2160);
  const filtered = job.only4k && !high;
  const skip = filtered || (job.quick && reason);
  db.prepare("UPDATE files SET quality=?,width=?,height=?,codec=?,signature=?,bytes=?,state=?,note=? WHERE id=?")
    .run(high, width, height, codec, signature(stat), Number(stat.size), skip ? "skip" : "pending",
      filtered ? "不在 4K 范围" : reason, row.id);
}

function unchanged(row) {
  ensureRealPathWithinRoots(row.file, [job.root]);
  const stat = validate(row.file);
  if (signature(stat) !== row.signature) throw new Error("源文件已变更，请重新发现");
  return stat;
}

async function scan(row) {
  if (reuse(row,unchanged(row))) return;
  const stats = await inspect(row.file, ffprobePath, false, checkpoint);
  unchanged(row);
  const state = stats.backwards ? "risk" : stats.warning || stats.missing || stats.equal ? "review" : "ok";
  const eligible = state === "risk" && !stats.warning && !stats.missing && !stats.equal && !row.note;
  let clockNote;
  if (eligible && job.recheckOf) {
    // A recheck may expose a new clock pattern, but is never itself allowed
    // to write a copy or turn an unverified pattern into a repairable entry.
    const fd = fs.openSync(row.file,"r");
    try {
      if (signature(fs.fstatSync(fd,{bigint:true})) !== row.signature) throw new Error("复查前原片已变更");
      const parsed = rebuild(fd,null,progress,{recoverTiming:true});
      if (parsed.clock) {
        unchanged(row);
        const stage = "原片全片解码";
        progress(stage,0,parsed.count,"frames");
        await verifySourceSamples(row.file,ffprobePath,parsed.count,parsed.audioSamples,
          (n,total) => progress(stage,n,total,"frames"));
        clockNote = "已核对全片编码时钟 · 原片全片解码通过 · 修复时逐帧验证显示时间";
      }
    } catch (error) {
      if (!(error instanceof UnsupportedFrameOrder || error instanceof SourceDecodeMismatch)) throw error;
      unchanged(row);
      db.prepare("UPDATE files SET state='review',eligible=0,backwards=?,maxMs=?,note=? WHERE id=?")
        .run(stats.backwards,stats.maxMs,"已保留原片 · " + error.message,row.id);
      return;
    } finally { fs.closeSync(fd); }
    unchanged(row);
  }
  const note = [stats.first, stats.warning, stats.missing && "缺少时间戳", stats.equal && "相邻时间戳相同",
    state === "risk" && row.note,clockNote].filter(Boolean).join(" · ");
  db.prepare("UPDATE files SET state=?,eligible=?,backwards=?,maxMs=?,note=? WHERE id=?")
    .run(state, Number(eligible), stats.backwards, stats.maxMs, note, row.id);
}

const tempIdentity = stat => [stat.dev, stat.ino].join(":");
function discardOwnTemp(row, dir) {
  if (!row.temp) return;
  if (path.dirname(row.temp) !== dir || !/^[a-f0-9-]{36}\.part$/.test(path.basename(row.temp))) throw new Error("临时文件位置无效");
  try {
    if (tempIdentity(validate(row.temp)) !== row.tempId) throw new Error("临时文件已变更，保留现场");
    fs.unlinkSync(row.temp);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  db.prepare("UPDATE files SET temp=NULL,tempId=NULL WHERE id=?").run(row.id);
  row.temp = row.tempId = null;
}

async function repair(row) {
  unchanged(row);
  const dir = path.join(path.dirname(row.file), ".fanhao-frame-order");
  ensureRealPathWithinRoots(dir, [job.folder]);
  try { fs.mkdirSync(dir); } catch (error) { if (error.code !== "EEXIST") throw error; }
  validate(dir, true);
  const destination = copyPath(row.file);
  const note = "媒体数据一致 · 帧序抽检通过";
  // Recover the interval between linking and recording a copy, including
  // links made by older workers. Identity alone is not proof of its contents.
  const recovering = fs.existsSync(destination);
  if (recovering) {
    if (!row.tempId || tempIdentity(validate(destination)) !== row.tempId) throw new Error("同名副本已存在，未覆盖");
  } else {
    discardOwnTemp(row, dir);
    const free = fs.statfsSync(dir);
    const reserve = Math.min(10 * 1024 ** 3, free.blocks * free.bsize * 0.02);
    current.freeBefore = free.bavail * free.bsize;
    const required = row.bytes + reserve + 256 * 1024 ** 2;
    if (current.freeBefore < required) {
      const short = Math.ceil((required - current.freeBefore) / 1e8) / 10;
      throw Object.assign(new Error("空间不足，已暂停。请再腾出至少 " + short + " GB 后继续，已完成的文件会保留"), { space:true });
    }
    row.temp = path.join(dir, randomUUID() + ".part");
  }
  const candidate = recovering ? destination : row.temp;
  let source, dest, verifiedSig, linked = recovering, recorded = false;
  function closeFiles() {
    const input = source, output = dest;
    source = dest = undefined;
    try { if (output !== undefined) fs.closeSync(output); }
    finally { if (input !== undefined) fs.closeSync(input); }
  }
  function openSource() {
    source = fs.openSync(row.file, "r");
    if (signature(fs.fstatSync(source, { bigint: true })) !== row.signature) throw new Error("源文件身份已变更");
  }
  function checkCopy(file) {
    if (signature(validate(file)) !== verifiedSig) throw new Error("副本复检期间文件已变化，已保留原片");
  }
  function reopen() {
    // Take the size and modification time only after the writer has closed.
    closeFiles();
    dest = fs.openSync(candidate, "r");
    const stat = fs.fstatSync(dest, { bigint:true });
    if (tempIdentity(stat) !== row.tempId) throw new Error("临时文件身份已变更");
    verifiedSig = signature(stat);
    checkCopy(candidate);
    if (job.replaceSource) openSource();
    return { output:dest, source };
  }
  try {
    openSource();
    dest = fs.openSync(candidate, recovering ? "r" : "wx+");
    if (!recovering) {
      row.tempId = tempIdentity(fs.fstatSync(dest, { bigint: true }));
      db.prepare("UPDATE files SET temp=?,tempId=? WHERE id=?").run(row.temp, row.tempId, row.id);
    }
    const lastError = row.retryReason || db.prepare("SELECT note FROM files WHERE original=? AND file=? " +
      "AND signature=? AND id<? AND state='error' ORDER BY id DESC LIMIT 1").get(row.original,row.file,row.signature,row.id)?.note;
    // Check each synced segment before it leaves the staging area on the
    // first replacement attempt too. Never write to a recovered hard link.
    const segmented = !recovering && (!!job.replaceSource || recoverTiming || manualRetryCategory(lastError) === "副本");
    let reported = false;
    const onDifference = (phase,offset) => {
      if (reported && phase==="staged") return;
      reported = true;
      console.warn("[frame-order] copy mismatch", {job:job.id,entry:row.id,phase,offset,segmented,recovering});
    };
    const rebuilt = rebuild(source, dest, progress, { reopen, verifyOnly:recovering, segmented, onDifference, recoverTiming });
    closeFiles();
    checkCopy(candidate);
    progress("抽检副本帧序");
    const result = await inspect(candidate, ffprobePath, false, checkpoint);
    if (result.warning || result.missing || result.equal || result.backwards) throw new Error("副本帧序复检未通过");
    if (rebuilt.timeline) await verifyClockCopy(candidate,rebuilt);
    checkpoint();
    unchanged(row);
    validate(dir, true);
    checkCopy(candidate);
    if (!recovering) {
      fs.linkSync(row.temp, destination);
      linked = true;
      checkCopy(destination);
    }
    db.prepare("UPDATE files SET state=?,output=?,outputSig=?,note=? WHERE id=?")
      .run(job.replaceSource ? "verified" : "saved",destination,verifiedSig,
        rebuilt.timeline ? "媒体数据一致 · 全片逐帧复核通过" :
          row.retryReason ? "重试成功 · " + note + " · 首次失败原因 " + row.retryReason : note, row.id);
    recorded = true;
  } finally {
    // Retain the tracked link on interrupted publication so recovery can
    // verify it again without overwriting anything or creating another copy.
    try { closeFiles(); } finally {
      if (row.tempId && (!linked || recorded)) discardOwnTemp(row, dir);
    }
  }
}

async function verifyClockCopy(candidate,{timeline,audioSamples}) {
  const stage = "逐帧复核显示时间";
  progress(stage,0,timeline.length,"frames");
  try {
    await verifyDecodedTimeline(candidate,ffprobePath,timeline,(n,total) => progress(stage,n,total,"frames"),audioSamples);
  } catch (error) {
    if (error === stopped || error.code) throw error;
    throw new UnsupportedFrameOrder("全片解码或显示时间复核未通过，无法安全替换");
  }
}

// An interrupted worker may have reached "verified" before or after the
// atomic rename. Do this outside the catalog transaction, with read-only
// handles, before any link is removed or the interrupted swap is resumed.
async function verifyResumed(row) {
  if (!job.replaceSource || job.kind !== "repair") throw new Error("此任务不允许原位替换");
  current = {file:row.file,bytes:row.bytes};
  progress("复核待替换副本");
  const {original,candidate} = recoveryInputs(db,job,row);
  const verifyPath = (file,sig) => {
    if (signature(validate(file)) !== sig) throw new Error("恢复时文件身份已变化，已停止替换");
  };
  verifyPath(candidate,row.outputSig);
  let rebuilt;
  if (original) {
    verifyPath(original,row.signature);
    const source = fs.openSync(original,"r");
    try {
      const copy = fs.openSync(candidate,"r");
      try {
        if (signature(fs.fstatSync(source,{bigint:true})) !== row.signature ||
            signature(fs.fstatSync(copy,{bigint:true})) !== row.outputSig) throw new Error("恢复时文件身份已变化");
        rebuilt = rebuild(source,copy,progress,{verifyOnly:true,reopen:()=>({source,output:copy}),recoverTiming});
      } finally { fs.closeSync(copy); }
    } finally { fs.closeSync(source); }
  }
  progress("复核副本帧序");
  const result = await inspect(candidate,ffprobePath,false,checkpoint);
  if (result.warning || result.missing || result.equal || result.backwards) throw new Error("恢复时副本帧序复检未通过");
  if (rebuilt?.timeline) await verifyClockCopy(candidate,rebuilt);
  checkpoint();
  if (original) verifyPath(original,row.signature);
  verifyPath(candidate,row.outputSig);
}

async function cleanDamaged() {
  // Run once discovery is complete, before starting the repair queue. Each
  // row is independently resumable and the catalog receipt survives a crash.
  const candidates = db.prepare("SELECT id,file,quality,signature,bytes FROM files WHERE job=? AND state='damaged' AND original IS NULL ORDER BY id");
  const retain = db.prepare("UPDATE files SET state='review',note=? WHERE id=? AND state='damaged'");
  const mark = db.prepare("UPDATE files SET state='deleted',eligible=0,note=? WHERE file=? AND signature=? AND state='damaged'");
  for (const row of candidates.all(job.id)) {
    current = {file:row.file,bytes:row.bytes};
    progress("复核损坏视频");
    if (job.only4k && !row.quality) {
      retain.run("无法确认达到 4K 分辨率，已保留",row.id);
      continue;
    }
    let receipt;
    try {
      receipt = await deleteDamaged({
        db,corePath:workerData.corePath,roots:[job.root],ffprobePath,entryId:row.id,expectedFile:row.file,
        automatic:{jobId:job.id,ffmpegPath:workerData.ffmpegPath,checkpoint}
      });
    } catch (error) {
      if (error === stopped) throw error;
      retain.run("未自动删除 · " + error.message.slice(0,250),row.id);
      continue;
    }
    parentPort.postMessage({installed:true});
    mark.run("已自动删除 · 已记入重下清单 · " + receipt.reason,row.file,row.signature);
  }
}

async function run() {
  ensureRealPathWithinRoots(job.folder, [job.root]);
  if (driveOf(job.root,job.folder) !== job.drive) throw new Error("任务所在卷已改变，已停止");
  validate(job.folder, true);
  if (job.kind === "scan") inventory();
  const queue = job.kind === "repair" ? createRepairQueue(db, job.id) : null;
  const scanNext = db.prepare("SELECT * FROM files WHERE job=? AND state=? ORDER BY quality DESC,id LIMIT 1");
  function next(phase) {
    checkpoint();
    return queue ? queue.next(phase) : scanNext.get(job.id, phase);
  }
  const failed = db.prepare("UPDATE files SET state='error',note=? WHERE id=? AND state NOT IN ('saved','verified')");
  function install(row) {
    progress("替换已校验文件");
    discardOwnTemp(row,path.dirname(row.output));
    replaceVerified(db,workerData.corePath,job,row);
    parentPort.postMessage({ installed: true });
  }
  for (const phase of ["index", "verified", "pending"]) {
    for (let row; (row = next(phase));) {
      current = { file: row.file, bytes: row.bytes, retry: !!row.retryReason, waiting: false };
      if (phase === "verified") { await verifyResumed(row); install(row); continue; }
      while (row.readyAt > Date.now()) {
        current.waiting = true;
        const remaining = row.readyAt - Date.now();
        progress("等待 " + Math.ceil(remaining / 1000) + " 秒");
        Atomics.wait(flags, 0, 0, Math.min(remaining, 500));
      }
      current.waiting = false;
      progress(phase === "index" ? "识别分辨率" : job.kind === "scan" ? "抽检帧序" : "核对原片");
      try {
        if (phase === "index") identify(row);
        else if (job.kind === "scan") await scan(row);
        else await repair(row);
      } catch (error) {
        if (error === stopped || error.space) throw error;
        if (next("verified")) throw error;
        if (error.code === "ENOSPC") throw Object.assign(new Error("磁盘空间不足，请腾出空间后继续"), { space:true });
        if (queue && phase === "pending" && error.code === "ENOENT" && error.path === row.file &&
            (error.syscall === "lstat" || error.syscall === "open") &&
            atomic(db, () => skipMissingSource(db,row))) continue;
        if (phase === "pending" && queue?.defer(row,error)) continue;
        if (job.kind === "repair" && error instanceof UnsupportedFrameOrder) {
          // Don't put a known unsupported stream back into every automatic
          // queue. A different file at this path has a different signature.
          atomic(db, () => {
            db.prepare("UPDATE files SET state='skip',note=? WHERE id=? AND state='pending'")
              .run("已保留原片 · " + error.message,row.id);
            db.prepare("UPDATE files SET eligible=0,note=note || ? WHERE file=? AND signature=? " +
              "AND original IS NULL AND state='risk' AND eligible=1")
              .run(" · 已跳过，保留原片 · " + error.message,row.file,row.signature);
          });
        } else if (job.kind === "scan" && missingIndex(error)) {
          db.prepare("UPDATE files SET state='damaged',note=? WHERE id=?")
            .run("缺少 MP4 索引（moov），请检查下载是否完整。无法通过帧序修复恢复。",row.id);
        } else {
          const message = error.message.slice(0, 600);
          const first = row.retryReason && row.retryReason !== message ? " · 首次失败原因 " + row.retryReason : "";
          failed.run(row.retryReason ? "重试 1 次仍失败，未替换原片 · " + message + first : message, row.id);
        }
      }
      if (job.replaceSource && job.kind === "repair") {
        const verified = next("verified");
        if (verified) install(verified);
      }
    }
  }
  if (job.kind === "scan" && job.autoDeleteDamaged) await cleanDamaged();
  checkpoint();
}

try {
  await run();
  parentPort.postMessage({ finished: true });
} catch (error) {
  if (error !== stopped) parentPort.postMessage({ failed: error.message, space: error.space });
} finally { db.close(); }
