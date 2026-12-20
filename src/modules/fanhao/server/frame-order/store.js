import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export function openStore(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL");
    return db;
  } catch (error) {
    try { db.close(); } catch { /* Preserve the initialization error. */ }
    throw error;
  }
}

// New repair workers can be started by a server that predates this table.
// They must never run the global startup recovery in initStore.
export function ensureRepairRetries(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS repair_retries(
    id INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    reason TEXT NOT NULL, readyAt INTEGER NOT NULL
  )`);
}

const missingNote = "源文件不存在，已跳过。文件恢复后请重新发现。";

// Match the complete source path. ENOENT can also come from a temporary
// file or an SMB write, neither of which says the source is missing.
function missingSourceError(file, note) {
  const exact = op => {
    const error = "ENOENT: no such file or directory, " + op + " '" + file + "'";
    const retried = "重试 1 次仍失败，未替换原片 · " + error;
    return note === error || note === retried || note?.startsWith(retried + " · 首次失败原因 ");
  };
  return exact("lstat") || exact("open");
}

function retireMissingSources(db) {
  const missing = db.prepare(`SELECT f.id,f.file,f.signature,f.note FROM files f
    WHERE f.original IS NOT NULL AND f.state='error' AND instr(f.note,'ENOENT: no such file or directory, ')>0
    AND NOT EXISTS(SELECT 1 FROM files r WHERE r.file=f.file AND r.signature=f.signature
      AND r.original IS NOT NULL AND (r.id>f.id OR r.state IN ('pending','verified','saved')))`).all();
  for (const row of missing) {
    if (missingSourceError(row.file,row.note)) skipMissingSource(db, row, "error");
  }
}

// Called inside a transaction. Keep recovery records intact. Only retire scans
// that predate the failed repair, so rediscovery can inspect a restored file
// even when it retains exactly the same signature. Review rows aren't reused.
export function skipMissingSource(db, row, state = "pending") {
  const { changes } = db.prepare(`UPDATE files SET state='skip',note=?
    WHERE id=? AND state=? AND original IS NOT NULL AND output IS NULL AND outputSig IS NULL
      AND temp IS NULL AND tempId IS NULL AND NOT EXISTS(SELECT 1 FROM swaps WHERE id=files.id)`)
    .run(missingNote,row.id,state);
  if (changes) {
    db.prepare(`UPDATE files SET state='review',eligible=0,
      note=CASE WHEN length(note)>0 THEN note||' · ' ELSE '' END || ?
      WHERE file=? AND signature=? AND id<? AND original IS NULL AND state='risk' AND eligible=1`)
      .run(missingNote,row.file,row.signature,row.id);
  }
  return !!changes;
}

export function frameDrive(root) {
  return path.win32.parse(root).root.replaceAll("/", "\\").replace(/\\+$/, "").toUpperCase();
}

const matchedFile = "r.file=f.file AND r.signature=f.signature AND r.original IS NOT NULL";
export const matchedRepair = matchedFile + " AND r.state IN ('pending','verified','saved')";

function initResultViews(db) {
  db.function("frame_drive", {deterministic:true}, frameDrive);
  db.function("frame_source_missing", {deterministic:true}, (state,file,note) => {
    if (!note) return 0;
    if (state === "error") return Number(missingSourceError(file,note));
    if (state === "skip") return Number(note === missingNote);
    return Number(state === "review" && (note === missingNote || note.endsWith(" · " + missingNote)));
  });
  const uncommitted = alias => `(${alias}.output IS NULL
    AND ${alias}.outputSig IS NULL AND ${alias}.temp IS NULL AND ${alias}.tempId IS NULL
    AND NOT EXISTS(SELECT 1 FROM swaps WHERE id=${alias}.id))`;
  const missing = alias => `(${alias}.state IN ('error','review','skip') AND ${uncommitted(alias)}
    AND frame_source_missing(${alias}.state,${alias}.file,${alias}.note))`;
  // A positive resolution identifies the exact successful repair. Zero is a
  // confirmed missing source. NULL keeps unfinished or unresolved rows visible.
  // Losing a copy invalidates its removal, and a new success gets a new ID.
  db.exec(`
    CREATE TEMP VIEW IF NOT EXISTS frame_results AS
    SELECT f.*, CASE
      WHEN f.state IN ('pending','verified','index') THEN NULL
      WHEN f.state='saved' THEN f.id
      WHEN f.state='deleted' THEN 0
      WHEN f.original IS NOT NULL THEN CASE WHEN f.state IN ('error','skip') AND ${uncommitted("f")} THEN COALESCE(
        CASE WHEN f.state='error' THEN (
          SELECT r.id FROM files r WHERE r.original=f.original AND r.file=f.file AND r.id>f.id
            AND r.state='saved' ORDER BY r.id DESC LIMIT 1) END,
        -- In-place replacement updates every matching discovery row. A
        -- different scan is authoritative only if BOTH records prove it.
        (SELECT r.id FROM files s JOIN files r ON r.file=s.file AND r.signature=s.signature
          WHERE s.id=f.original AND s.original IS NULL AND s.file=f.file AND s.state='fixed' AND s.output=s.file
            AND r.id>f.id AND r.original IS NOT NULL AND r.state='saved' AND r.output=r.file
          ORDER BY r.id DESC LIMIT 1),
        -- Do not inherit a missing marker from another scan or file version,
        -- or from an older attempt superseded by a different result.
        CASE WHEN (frame_source_missing(f.state,f.file,f.note) OR (f.state='error' AND (
          SELECT r.signature=f.signature AND ${missing("r")} FROM files r
            WHERE r.original=f.original AND r.file=f.file AND r.id>f.id ORDER BY r.id DESC LIMIT 1)))
          AND NOT EXISTS(
          SELECT 1 FROM files r WHERE r.original=f.original AND r.file=f.file AND r.id>f.id
            AND r.state IN ('pending','verified')) THEN 0 END) END
      ELSE COALESCE(
        (SELECT r.id FROM files r WHERE ${matchedFile} AND r.state='saved' ORDER BY r.id DESC LIMIT 1),
        CASE WHEN f.state='fixed' AND NOT EXISTS(
          SELECT 1 FROM files r WHERE ${matchedFile} AND r.state='lost') THEN f.id
        WHEN (${missing("f")} OR (f.state IN ('risk','review') AND (
          SELECT r.signature=f.signature AND ${missing("r")} FROM files r WHERE r.original=f.id AND r.file=f.file
            ORDER BY r.id DESC LIMIT 1)))
          AND NOT EXISTS(SELECT 1 FROM files r WHERE ${matchedFile} AND r.state IN ('pending','verified'))
          THEN 0 END)
      END AS resolution
    FROM files f;
    CREATE TEMP VIEW IF NOT EXISTS visible_frame_results AS
    SELECT f.* FROM frame_results f WHERE NOT EXISTS(
      SELECT 1 FROM removed_resolved a WHERE a.entry=f.id AND a.receipt=f.resolution);
  `);
}

export function initStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs(
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL, root TEXT NOT NULL, folder TEXT NOT NULL,
      drive TEXT NOT NULL, only4k INTEGER NOT NULL, quick INTEGER NOT NULL, parent INTEGER,
      state TEXT NOT NULL DEFAULT 'queued', created INTEGER NOT NULL, message TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS dirs(job INTEGER, path TEXT, PRIMARY KEY(job,path));
    CREATE TABLE IF NOT EXISTS swaps(id INTEGER PRIMARY KEY, backup TEXT NOT NULL,before TEXT NOT NULL,after TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files(
      id INTEGER PRIMARY KEY, job INTEGER NOT NULL, file TEXT NOT NULL, quality INTEGER DEFAULT 0,
      width INTEGER, height INTEGER, codec TEXT, signature TEXT, bytes INTEGER, state TEXT,
      note TEXT DEFAULT '', backwards INTEGER, maxMs REAL, eligible INTEGER DEFAULT 0,
      output TEXT, original INTEGER, temp TEXT, tempId TEXT, UNIQUE(job,file)
    );
    CREATE INDEX IF NOT EXISTS queue ON files(job,state,quality DESC,id);
    CREATE INDEX IF NOT EXISTS source ON files(original);
    CREATE INDEX IF NOT EXISTS receipts ON files(file,signature,state);
    CREATE TABLE IF NOT EXISTS removed_resolved(
      entry INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE, receipt INTEGER NOT NULL,
      PRIMARY KEY(entry,receipt)
    ) WITHOUT ROWID;
    UPDATE jobs SET state='paused',message='服务已重启，继续时从未完成的文件开始'
      WHERE state IN ('running','queued','pausing');
  `);
  ensureRepairRetries(db);
  for (const [table, column, type] of [
    ["jobs","automatic","INTEGER NOT NULL DEFAULT 0"],
    ["jobs","autoDeleteDamaged","INTEGER NOT NULL DEFAULT 0"],
    ["jobs","replaceSource","INTEGER NOT NULL DEFAULT 0"],
    ["jobs","recheckOf","INTEGER"],
    ["jobs","driveRetry","INTEGER NOT NULL DEFAULT 0"],
    ["files","reused","INTEGER NOT NULL DEFAULT 0"],
    ["files","outputSig","TEXT"]
  ]) {
    if (!db.prepare("PRAGMA table_info(" + table + ")").all().some(row => row.name === column)) {
      db.exec("ALTER TABLE " + table + " ADD COLUMN " + column + " " + type);
    }
  }
  atomic(db, () => retireMissingSources(db));
  initResultViews(db);
}

export function atomic(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// SMB junctions can expose several different volumes through one drive letter.
// Follow the explicitly configured root only. Never traverse nested junctions.
export function driveOf(root, folder = root) {
  const base = fs.statSync(root, { bigint:true });
  if (!base.isDirectory()) throw new Error("资料库根目录不可用");
  const relative = path.relative(root, folder);
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) {
    throw new Error("目录不在资料库内");
  }
  let current = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { bigint:true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== base.dev) {
      throw new Error("请从资料库盘符中选择挂载目录，不能穿过子目录链接");
    }
  }
  return base.dev ? "volume:" + base.dev : path.parse(root).root.toLowerCase();
}

export function signature(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(":");
}

export function copyPath(source) {
  return path.join(path.dirname(source), ".fanhao-frame-order", path.basename(source));
}
