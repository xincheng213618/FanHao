import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";
import { markLibraryRefresh } from "../library/refresh-receipts.js";
import { atomic, copyPath, signature } from "./store.js";

function check(ok, message = "文件身份发生变化，已停止替换") {
  if (!ok) throw new Error(message);
}

function regular(file) {
  const s = fs.lstatSync(file, {bigint:true, throwIfNoEntry:false});
  if (s) check(s.isFile() && !s.isSymbolicLink());
  return s;
}

function matches(file, sig) {
  const stat = regular(file);
  return stat && signature(stat) === sig;
}

function updateCatalog(core, source, oldSize, verified) {
  const rows = core.prepare("SELECT * FROM local_files WHERE lower(replace(file_path,char(92),'/'))=lower(?)")
    .all(source.replaceAll("\\","/"));
  check(rows.length < 2, "多个馆藏索引指向此文件，请先核对");
  const row = rows[0];
  if (!row) return;
  const size = Number(verified.size), time = verified.mtime.toISOString(), now = new Date().toISOString();
  check(row.file_type === "video" && (row.size === oldSize || row.size === size), "文件大小与馆藏索引不符");
  core.prepare("UPDATE local_files SET size=?,modified_at=?,updated_at=? WHERE id=? AND file_id=?")
    .run(size,time,now,row.id,row.file_id);
  core.prepare("UPDATE local_works SET source_size=?,source_mtime=?,updated_at=? WHERE id=? AND work_id=? AND source_size=?")
    .run(size,time,now,row.local_work_id,row.work_id,oldSize);
  if (core.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='video_probe_cache'").get()) {
    core.prepare("DELETE FROM video_probe_cache WHERE file_path=? OR file_path=?").run(source,row.file_path);
  }
}

function installPaths(job,row) {
  const source = path.resolve(row.file), output = copyPath(source), dir = path.dirname(output);
  check(source === row.file && row.original && row.output === output && row.outputSig);
  ensureRealPathWithinRoots(source,[job.root]);
  ensureRealPathWithinRoots(output,[job.folder]);
  ensureRealPathWithinRoots(output,[job.root]);
  const parent = fs.lstatSync(dir);
  check(parent.isDirectory() && !parent.isSymbolicLink());
  return {source,output,dir};
}

function checkSwap(dir,row,{backup,before,after}) {
  check(path.dirname(backup) === dir && /^[0-9a-f-]{36}\.rollback$/.test(path.basename(backup)));
  check(before === row.signature && after === row.outputSig && before !== after);
}

// On startup only, locate the exact pair recorded in the pending swap.
// A missing backup after a committed rename leaves only the receipt to finish.
export function recoveryInputs(db,job,row) {
  const {source,output,dir} = installPaths(job,row);
  const swap = db.prepare("SELECT * FROM swaps WHERE id=?").get(row.id);
  if (swap) {
    checkSwap(dir,row,swap);
    if (matches(source,swap.after)) {
      const original = regular(swap.backup) ? swap.backup : null;
      if (original) check(matches(original,swap.before));
      return { original, candidate:source };
    }
  }
  check(matches(source,row.signature) && matches(output,row.outputSig));
  return { original:source,candidate:output };
}

// The validated output and source are on the same volume. Hold a hard link
// to the old inode only until the catalog commit; no third video copy is made.
export function replaceVerified(db, corePath, job, row) {
  const {source,output,dir} = installPaths(job,row);
  let pending = db.prepare("SELECT * FROM swaps WHERE id=?").get(row.id);
  if (!pending) {
    check(matches(source,row.signature) && matches(output,row.outputSig));
    pending = { backup:path.join(dir,randomUUID()+".rollback"), before:row.signature, after:row.outputSig };
    db.prepare("INSERT INTO swaps(id,backup,before,after) VALUES(?,?,?,?)")
      .run(row.id,pending.backup,pending.before,pending.after);
  }
  const { backup,before,after } = pending;
  checkSwap(dir,row,pending);
  const installed = matches(source,after);
  const verified = regular(installed ? source : output);
  check(verified && signature(verified) === after && verified.size > row.bytes);
  if (!installed) check(matches(source,before));
  if (regular(backup)) check(matches(backup,before));
  let core;
  try {
    if (corePath) {
      check(fs.statSync(corePath).isFile(), "资料库数据库不可用");
      core = new DatabaseSync(corePath);
      core.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
      updateCatalog(core,source,row.bytes,verified);
      // Record the obligation in the catalog transaction, before the Worker
      // can exit between the filesystem swap and the queue acknowledgement.
      markLibraryRefresh(core, "frame-order", job.id);
    }
    if (!installed) {
      if (!regular(backup)) fs.linkSync(source,backup);
      check(matches(source,before) && matches(backup,before) && matches(output,after));
      fs.renameSync(output,source);
    }
    check(matches(source,after));
    core?.exec("COMMIT");
  } catch (error) {
    if (core?.isTransaction) core.exec("ROLLBACK");
    // Recover the pre-commit state whenever the original and copy still match.
    if (!installed && matches(source,after) && matches(backup,before) && !regular(output)) {
      fs.linkSync(source,output);
      fs.renameSync(backup,source);
    }
    if (matches(source,before) && matches(output,after)) {
      if (matches(backup,before)) fs.unlinkSync(backup);
      db.prepare("DELETE FROM swaps WHERE id=?").run(row.id);
    }
    throw error;
  } finally { core?.close(); }
  check(matches(source,after));
  if (regular(backup)) {
    check(matches(backup,before));
    fs.unlinkSync(backup);
  }
  atomic(db, () => {
    if (!corePath) markLibraryRefresh(db, "frame-order", job.id);
    db.prepare("UPDATE files SET state='fixed',eligible=0,output=?,signature=?,bytes=?,note='已原位修复 · 已校验' " +
      "WHERE file=? AND signature=? AND original IS NULL AND state IN ('risk','fixed')")
      .run(source,after,Number(verified.size),source,before);
    const note = "已校验并替换 · 原文件已清理";
    db.prepare("UPDATE files SET state='saved',output=?,signature=?,bytes=?,note=? WHERE id=?")
      .run(source,after,Number(verified.size),
        row.retryReason ? "重试成功 · " + note + " · 首次失败原因 " + row.retryReason : note, row.id);
    db.prepare("DELETE FROM swaps WHERE id=?").run(row.id);
  });
  try { fs.rmdirSync(dir); } catch { /* A sibling repair may still use it. */ }
}
