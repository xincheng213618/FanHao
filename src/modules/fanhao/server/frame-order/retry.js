import { MEDIA_HASH_MISMATCH } from "./mp4.js";
import { atomic, ensureRepairRetries } from "./store.js";

const networkErrors = new Set(["ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "EPIPE",
  "ENOTCONN", "ENETDOWN", "ENETRESET", "ENETUNREACH", "EHOSTDOWN", "EHOSTUNREACH"]);

export function canRetryCopy(error) {
  return error.message === MEDIA_HASH_MISMATCH ||
    (networkErrors.has(error.code) && (error.syscall === "write" || error.syscall === "fsync"));
}

// Older workers saved only the message. Accept the complete Node I/O error,
// never text from a path, a probe failure, or a read/rename/unlink error.
function previousFailure(note) {
  const match = /^([A-Z]+): [^\r\n]+, (write|fsync)$/.exec(note);
  return canRetryCopy({ message: note, code: match?.[1], syscall: match?.[2] });
}

// A manual retry can also pick up cases supported by newer frame parsers.
// Automatic retries remain restricted to transient write/verification errors.
export function manualRetryCategory(message) {
  const prefix = "重试 1 次仍失败，未替换原片 · ";
  const note = message?.startsWith(prefix) ? message.slice(prefix.length).split(" · 首次失败原因 ",1)[0] : message;
  if (note === "帧头不支持或显示序号不连续，无法安全重建") return "帧头";
  if (note === "帧时长变化较大，跳过可变帧率文件") return "帧时长";
  if (note === "副本校验失败" || previousFailure(note)) return "副本";
}

export function createRepairQueue(db, jobId) {
  ensureRepairRetries(db);
  const next = db.prepare(
    "SELECT f.*,t.reason AS retryReason,t.readyAt FROM files f LEFT JOIN repair_retries t ON t.id=f.id " +
    "WHERE f.job=? AND f.state=? ORDER BY (t.id IS NOT NULL),f.quality DESC,f.id LIMIT 1");
  const reserve = db.prepare("INSERT INTO repair_retries(id,reason,readyAt) VALUES(?,?,?)");
  const mark = db.prepare("UPDATE files SET state='pending',note=? WHERE id=? AND job=? AND state IN ('pending','error')");
  function schedule(row, reason, readyAt) {
    reserve.run(row.id, reason, readyAt);
    mark.run("等待队尾重试 · 原片已保留 · " + reason, row.id, jobId);
  }

  // Only revisit errors from this unfinished queue. Claim one at a time at
  // the tail, checking for manual retries and changes since the original scan.
  const previous = db.prepare(
    "SELECT f.id,f.note FROM files f WHERE f.job=? AND f.state='error' AND f.output IS NULL " +
    "AND NOT EXISTS(SELECT 1 FROM repair_retries WHERE id=f.id) ORDER BY f.quality DESC,f.id")
    .all(jobId).filter(row => previousFailure(row.note)).values();
  const eligible = db.prepare(
    "SELECT 1 FROM files f JOIN files s ON s.id=f.original WHERE f.id=? AND f.job=? AND f.state='error' " +
    "AND f.note=? AND f.output IS NULL AND s.state='risk' AND s.eligible=1 AND s.file=f.file AND s.signature=f.signature " +
    "AND NOT EXISTS(SELECT 1 FROM files r WHERE r.file=f.file AND r.signature=f.signature AND r.original IS NOT NULL " +
    "AND (r.id>f.id OR r.state IN ('pending','verified','saved')))");
  return {
    next(phase) {
      const row = next.get(jobId, phase);
      if (row || phase !== "pending") return row;
      for (let item; (item = previous.next().value);) {
        const claimed = atomic(db, () => {
          if (!eligible.get(item.id, jobId, item.note)) return false;
          schedule(item, item.note, 0);
          return true;
        });
        if (claimed) return next.get(jobId, phase);
      }
    },
    defer(row, error) {
      if (row.retryReason || !canRetryCopy(error)) return false;
      // Stay pending so even older servers exclude this file from manual
      // repair selection. A pause or restart does not grant a second retry.
      atomic(db, () => schedule(row, error.message.slice(0, 600), Date.now() + 30_000));
      return true;
    }
  };
}
