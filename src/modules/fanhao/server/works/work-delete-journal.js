import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
const lookup = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });

function identity(stat) {
  if (!stat?.ino || (!stat.isDirectory() && !stat.isFile())) throw conflict("无法确认作品文件身份");
  const kind = stat.isDirectory() ? "directory" : "file";
  return [kind, stat.dev, stat.ino, stat.birthtimeNs, ...(stat.isFile() ? [stat.size, stat.mtimeNs] : [])].join(":");
}

function beginJournal(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS work_delete_journal (
    id TEXT PRIMARY KEY, work_id INTEGER NOT NULL, source TEXT NOT NULL,
    identity TEXT NOT NULL, committed INTEGER NOT NULL DEFAULT 0 CHECK(committed IN (0,1))
  )`);
}

export function createWorkDeleteJournal({ ensureLibraryDirectoryPath, removeEmptyLibraryParents }) {
  function paths(entry) {
    const source = ensureLibraryDirectoryPath(entry.source, "作品删除路径");
    if (source !== entry.source || !/^[a-f0-9-]{36}$/.test(entry.id)) throw conflict("作品删除记录无效");
    const staged = path.join(path.dirname(source), `.fanhao-delete-${entry.id}`);
    ensureLibraryDirectoryPath(staged, "作品删除隔离路径");
    return { source, staged };
  }

  function forget(db, entry) {
    db.prepare("DELETE FROM work_delete_journal WHERE id=?").run(entry.id);
  }

  function warn(entry, error) {
    console.warn(`[FanHao] 作品 ${entry.work_id} 删除收尾待恢复 (${entry.id})：${error.message}`);
  }

  // The journal survives a process exit on either side of the catalog commit.
  // Never infer ownership from a filename or touch a replacement at the old path.
  function finish(db, entry) {
    const { source, staged } = paths(entry);
    const stat = lookup(staged);
    if (!stat && !lookup(path.dirname(staged))) throw conflict("隔离文件所在目录不可用");
    if (stat && identity(stat) !== entry.identity) throw conflict("隔离文件身份已改变");
    if (!entry.committed) {
      const original = lookup(source);
      if (original && identity(original) !== entry.identity) throw conflict("原路径已被占用，保留隔离文件");
      if (!stat && !original) throw conflict("原文件和隔离文件都不可用");
      if (stat?.isDirectory()) {
        if (original) throw conflict("原目录已被占用，保留隔离目录");
        fs.renameSync(staged, source);
      } else if (stat) {
        // linkSync cannot replace an occupied file. A crash before unlink leaves
        // two names for the same file, which the next pass can safely finish.
        if (!original) fs.linkSync(staged, source);
        fs.unlinkSync(staged);
      }
      forget(db, entry);
      return [];
    }
    if (stat?.isDirectory()) {
      // Large exclusive directories must not block the request loop.
      const parent = lookup(path.dirname(staged));
      fs.promises.rm(staged, { recursive: true, force: false, maxRetries: 5, retryDelay: 100 })
        .then(() => {
          if (db.isOpen) forget(db, entry);
          if (parent) removeEmptyLibraryParents(staged, parent);
        }).catch(error => warn(entry, error));
      return [];
    }
    if (stat) fs.unlinkSync(staged);
    forget(db, entry);
    return removeEmptyLibraryParents(staged);
  }

  function recover(db, entries) {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='work_delete_journal'").get()) return [];
    const removed = [];
    db.exec("BEGIN IMMEDIATE");
    try {
      const read = db.prepare("SELECT * FROM work_delete_journal WHERE id=?");
      const pending = entries ? entries.map(entry => read.get(entry.id)).filter(Boolean)
        : db.prepare("SELECT * FROM work_delete_journal ORDER BY rowid DESC").all();
      for (const entry of pending) {
        try { removed.push(...finish(db, entry)); }
        catch (error) { warn(entry, error); }
      }
      db.exec("COMMIT");
      return removed;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  function execute(db, workId, plan, clearRows) {
    const entries = [];
    db.exec("BEGIN IMMEDIATE");
    try {
      beginJournal(db);
      const blocked = db.prepare("SELECT work_id,source FROM work_delete_journal WHERE committed=0").all();
      if (blocked.some(row => row.work_id === workId)) throw conflict("作品上一次删除仍待恢复");
      const targets = new Set();
      plan((source, stat) => {
        const key = process.platform === "win32" ? source.toLowerCase() : source;
        if (targets.has(key)) return;
        const entry = { id: randomUUID(), source, identity: identity(stat), work_id: workId };
        const { staged } = paths(entry);
        if (lookup(staged)) throw conflict("作品隔离路径已被占用");
        if (blocked.some(row => {
          const relative = path.relative(source, row.source);
          return !relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
        })) throw conflict("目录内有其他作品等待恢复");
        targets.add(key);
        entries.push(entry);
      });
      if (entries.length) {
        const version = () => db.prepare("PRAGMA main.data_version").get().data_version;
        const before = version();
        const insert = db.prepare("INSERT INTO work_delete_journal(id, work_id, source, identity) VALUES(?,?,?,?)");
        for (const entry of entries) insert.run(entry.id, workId, entry.source, entry.identity);
        // Publish intent before moving anything. Reject a concurrent writer
        // (including another process recovering this intent) in the brief gap.
        db.exec("COMMIT");
        db.exec("BEGIN IMMEDIATE");
        if (version() !== before) throw conflict("馆藏发生变化，请刷新后重新删除");
        const mark = db.prepare("UPDATE work_delete_journal SET committed=1 WHERE id=? AND committed=0");
        for (const entry of entries) {
          const { source, staged } = paths(entry);
          if (identity(lookup(source)) !== entry.identity || lookup(staged)) throw conflict("作品文件已改变");
          if (mark.run(entry.id).changes !== 1) throw conflict("作品删除记录已改变");
          fs.renameSync(source, staged);
          if (identity(lookup(staged)) !== entry.identity) throw conflict("隔离文件已改变");
        }
      }
      clearRows();
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      if (entries.length) recover(db, entries.reverse());
      throw error;
    }
    if (!entries.length) return [];
    try { return recover(db, entries); }
    catch (error) {
      // The catalog already committed. Keep the receipt for the next startup.
      warn(entries[0], error);
      return [];
    }
  }

  return { execute, recover };
}
