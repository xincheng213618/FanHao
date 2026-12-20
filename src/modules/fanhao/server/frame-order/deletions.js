import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";
import { createWorkDeleteJournal } from "../works/work-delete-journal.js";
import { markLibraryRefresh } from "../library/refresh-receipts.js";
import { atomic, driveOf, signature } from "./store.js";
import { confirmUnplayable } from "./unplayable.js";

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), {statusCode:409});
}

// Commit the durable redownload receipt in the same transaction as the
// catalog change. The normal work deletion journal handles file recovery.
export function initDeletionLog(core) {
  core.exec(`CREATE TABLE IF NOT EXISTS frame_order_deletions(
    id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, code TEXT NOT NULL, file TEXT NOT NULL,
    signature TEXT NOT NULL, bytes INTEGER NOT NULL, reason TEXT NOT NULL, deleted_at TEXT NOT NULL,
    UNIQUE(file,signature))`);
}

// Deletion receipts in the catalog are immutable. The working list has its
// own lifetime, including when a deleted path later receives a new file.
function historyRows(corePath) {
  if (!corePath || !fs.existsSync(corePath)) return [];
  const core = new DatabaseSync(corePath,{readOnly:true});
  try {
    if (!core.prepare("SELECT 1 FROM sqlite_master WHERE name='frame_order_deletions'").get()) return [];
    return core.prepare("SELECT * FROM frame_order_deletions ORDER BY deleted_at DESC,id DESC").all();
  } finally { core.close(); }
}

function listed(db, rows, remove) {
  db.exec(`CREATE TABLE IF NOT EXISTS removed_history(
    receipt INTEGER NOT NULL, signature TEXT NOT NULL, deleted_at TEXT NOT NULL,
    PRIMARY KEY(receipt,signature,deleted_at)) WITHOUT ROWID`);
  const deleted = [];
  const hidden = db.prepare("SELECT 1 FROM removed_history WHERE receipt=? AND signature=? AND deleted_at=?");
  const forget = remove && db.prepare("INSERT OR IGNORE INTO removed_history VALUES(?,?,?)");
  let removed = 0;
  for (const {id,signature,code,file,bytes,reason,deleted_at} of rows) {
    if (remove?.has(id)) removed += forget.run(id,signature,deleted_at).changes;
    else if (!hidden.get(id,signature,deleted_at)) deleted.push({id,code,file,bytes,reason,deletedAt:deleted_at});
  }
  return {removed,deleted};
}

export function deletionLog(corePath, db) {
  const rows = historyRows(corePath);
  if (!rows.length) return [];
  const mark = db.prepare("UPDATE files SET state='deleted',eligible=0,note=? WHERE file=? AND signature=? AND state='damaged'");
  for (const r of rows) mark.run("已删除 · 已记入重下清单 · " + r.reason, r.file,r.signature);
  return listed(db,rows).deleted;
}

export function removeHistory(corePath, db, ids) {
  const rows = historyRows(corePath);
  const known = new Set(rows.map(row => row.id));
  check(ids.every(id => known.has(id)), "重下清单已变化，请刷新后重新选择");
  return atomic(db, () => listed(db,rows,new Set(ids)));
}

export async function deleteDamaged({db,corePath,roots,ffprobePath,entryId,expectedFile,automatic}) {
  const get = db.prepare(`SELECT f.*,j.root,j.folder,j.drive FROM files f JOIN jobs j ON j.id=f.job
    WHERE f.id=? AND f.state='damaged' AND j.kind='scan' AND f.original IS NULL
      AND ((? IS NULL AND j.state='done') OR
        (j.id=? AND j.state='running' AND j.autoDeleteDamaged=1 AND (j.only4k=0 OR f.quality=1)))`);
  const currentRow = () => get.get(entryId,automatic?.jobId ?? null,automatic?.jobId ?? null);
  const row = currentRow();
  check(row && roots.includes(row.root) && row.file === expectedFile && /\.(mp4|m4v)$/i.test(row.file), "只能删除已完成扫描中标记损坏的指定文件");
  if (automatic) check(automatic.jobId === row.job && typeof automatic.checkpoint === "function", "自动清理任务不匹配");
  const {file} = row;
  const verify = () => {
    check(ensureRealPathWithinRoots(file,[row.folder]) === file, "文件路径不一致");
    ensureRealPathWithinRoots(file,[row.root]);
    const volume = driveOf(row.root,path.dirname(file));
    const stat = fs.lstatSync(file,{bigint:true});
    check(stat.isFile() && stat.nlink === 1n && stat.ino && signature(stat) === row.signature &&
      (!row.drive.startsWith("volume:") || row.drive === volume), "文件已改变或被其他路径引用");
    check(Date.now() - Number(stat.mtimeMs) > 300000, "文件最近仍在写入，请稍后复查");
    if (automatic) {
      for (const suffix of [".aria2",".part",".crdownload",".download",".td",".xltd",".!qB"]) {
        check(!fs.lstatSync(file + suffix,{throwIfNoEntry:false}),"检测到下载临时文件");
      }
    }
    return stat;
  };
  verify();
  await confirmUnplayable(row,ffprobePath,automatic?.ffmpegPath,automatic?.checkpoint);
  check(currentRow()?.signature === row.signature, "损坏记录已变化");
  check(corePath && fs.statSync(corePath).isFile(), "馆藏数据库不可用");
  const core = new DatabaseSync(corePath);
  try {
    core.exec("PRAGMA busy_timeout=5000");
    initDeletionLog(core);
    const matches = core.prepare(`SELECT f.id,f.work_id,f.file_type,f.local_work_id,f.file_path,f.size,w.code,l.local_path
      FROM local_files f JOIN works w ON f.work_id=w.id
      LEFT JOIN local_works l ON f.local_work_id=l.id AND f.work_id=l.work_id
      WHERE lower(replace(f.file_path,char(92),'/'))=lower(?)`);
    const find = () => matches.all(file.replaceAll("\\","/"));
    const candidates = find(), owner = candidates[0];
    // Single-video collections store the actual file as the local work path.
    // A shared parent directory must never become a deletion target.
    const single = owner?.local_path && path.resolve(owner.local_path) === file;
    check(candidates.length===1 && owner.local_path && owner.file_type==="video" &&
      owner.file_path===file && owner.size===row.bytes && (single || path.resolve(owner.local_path)===path.dirname(file)),
      "未确认唯一馆藏归属，原文件已保留");
    const code = owner.code?.trim() || path.parse(file).name;
    const reason = row.bytes===0 ? "空文件（0 字节）" : "无法读取 MP4 索引（moov）";
    const journal = createWorkDeleteJournal({
      ensureLibraryDirectoryPath: source => ensureRealPathWithinRoots(source,[row.folder]),
      removeEmptyLibraryParents: () => []
    });
    const hasTable = name => core.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    journal.execute(core,owner.work_id,stage => {
      check(currentRow()?.signature === row.signature, "清理任务已变化");
      const current = find();
      check(current.length === 1 && JSON.stringify(current[0]) === JSON.stringify(owner), "馆藏归属不唯一或已改变");
      if (single) check(!core.prepare("SELECT 1 FROM local_files WHERE local_work_id=? AND id<>?").get(owner.local_work_id,owner.id),
        "单文件记录还有其他关联文件，原文件已保留");
      if (hasTable("work_move_path_reservations")) {
        const key = owner.local_path.replaceAll("\\","/");
        check(!core.prepare(`SELECT 1 FROM work_move_path_reservations WHERE released_at='' AND
          (work_id=? OR local_work_id=? OR old_path_key=lower(?) OR new_path_key=lower(?))`)
          .get(String(owner.work_id),owner.local_work_id,key,key), "作品正在迁移，请稍后重试");
      }
      stage(file,verify());
    }, () => {
      const now = new Date().toISOString();
      core.prepare(`INSERT INTO frame_order_deletions(work_id,code,file,signature,bytes,reason,deleted_at)
        VALUES(?,?,?,?,?,?,?)`).run(owner.work_id,code,file,row.signature,row.bytes,reason,now);
      check(core.prepare("DELETE FROM local_files WHERE id=? AND work_id=? AND file_type='video'").run(owner.id,owner.work_id).changes===1,
        "本地视频索引已改变");
      const remaining = core.prepare("SELECT * FROM local_files WHERE local_work_id=?").all(owner.local_work_id);
      if (remaining.every(f=>f.work_id===owner.work_id && ["info","image"].includes(f.file_type) && path.dirname(f.file_path)===owner.local_path)) {
        // The last local video is gone. Detach its catalog entry only.
        // Cover and info files are deliberately never passed to the journal.
        core.prepare("DELETE FROM local_files WHERE local_work_id=?").run(owner.local_work_id);
        core.prepare("DELETE FROM local_works WHERE id=? AND work_id=?").run(owner.local_work_id,owner.work_id);
      }
      if (hasTable("video_probe_cache")) core.prepare("DELETE FROM video_probe_cache WHERE file_path=?").run(file);
      core.prepare("UPDATE works SET updated_at=? WHERE id=?").run(now,owner.work_id);
      markLibraryRefresh(core, "frame-order", row.job);
    });
    return {code, file, bytes:row.bytes, reason};
  } finally { core.close(); }
}
