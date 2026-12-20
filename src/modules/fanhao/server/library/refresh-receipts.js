import { DatabaseSync } from "node:sqlite";

// A full library reload covers every older change in the same workflow.
// Keep one counter per workflow. Acknowledging an older snapshot must never
// erase a later commit made by a Worker or another service process.
export function markLibraryRefresh(db, scope, reference) {
  if (!db.isTransaction) throw new Error("请在资料变更事务中写入馆藏待刷新记录");
  db.exec(`CREATE TABLE IF NOT EXISTS main.library_refresh_receipts (
    scope TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    confirmed INTEGER NOT NULL DEFAULT 0,
    reference TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) WITHOUT ROWID`);
  const { changes } = db.prepare(`INSERT INTO main.library_refresh_receipts (scope,revision,reference,updated_at)
    VALUES (?,1,?,?)
    ON CONFLICT(scope) DO UPDATE SET revision=revision+1,
      reference=excluded.reference,updated_at=excluded.updated_at`)
    .run(scope, String(reference ?? ""), new Date().toISOString());
  if (changes !== 1) throw new Error("未能保存馆藏待刷新记录");
}

function emptyStatus(state) {
  return { state, pending: false, revision: 0, reference: "", updatedAt: "" };
}

// GET must not acquire a writable core handle: opening it can bootstrap the
// schema and image store. A read-only connection also won't create a lost DB.
export function readLibraryRefreshStatus(file, scope) {
  if (!file) return emptyStatus("unavailable");
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return libraryRefreshStatus(db, scope); }
    finally { db.close(); }
  } catch {
    return emptyStatus("unavailable");
  }
}

// Only a matching pending request needs a writable handle. Check the revision
// again on that connection in case a Worker committed between the two reads.
export function createLibraryRefresh({ dbPath, getCoreDb, onIndexChanged }, scope) {
  const read = () => readLibraryRefreshStatus(dbPath, scope);
  function retry(revision) {
    const status = read();
    if (!status.pending || (revision !== undefined && revision !== status.revision)) return status;
    try {
      if (getCoreDb) return refreshPendingLibrary(getCoreDb(), scope, onIndexChanged, revision);
      // Standalone Workers may use the queue database as their catalog.
      const db = new DatabaseSync(dbPath);
      try { return refreshPendingLibrary(db, scope, onIndexChanged, revision); }
      finally { db.close(); }
    } catch {
      return emptyStatus("unavailable");
    }
  }
  return { read, retry };
}

export function libraryRefreshStatus(db, scope) {
  if (!db) return emptyStatus("unavailable");
  try {
    // Reading an existing library (including a read-only snapshot from an
    // older release) must never initialize or upgrade the database.
    if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='library_refresh_receipts'").get()) {
      return emptyStatus("current");
    }
    const row = db.prepare(`SELECT revision,confirmed,reference,updated_at AS updatedAt
      FROM main.library_refresh_receipts WHERE scope=?`).get(scope);
    if (!row) return emptyStatus("current");
    const { revision, confirmed, reference, updatedAt } = row;
    if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(confirmed)
        || confirmed < 0 || confirmed > revision) return emptyStatus("unavailable");
    const pending = revision !== confirmed;
    return { state: pending ? "pending" : "current", pending, revision, reference, updatedAt };
  } catch {
    return emptyStatus("unavailable");
  }
}

// refreshLibrary() is synchronous: null signals a failed reload. Hooks that
// only invalidate a cache can also return void. Never acknowledge a Promise.
export function tryRefreshLibrary(onIndexChanged) {
  if (typeof onIndexChanged !== "function") return false;
  try {
    const result = onIndexChanged();
    if (typeof result?.then === "function") {
      Promise.resolve(result).catch(() => {});
      return false;
    }
    return result !== null && result !== false;
  } catch {
    return false;
  }
}

export function refreshPendingLibrary(db, scope, onIndexChanged, expectedRevision) {
  const before = libraryRefreshStatus(db, scope);
  if (!before.pending || (expectedRevision !== undefined && before.revision !== expectedRevision)) return before;
  if (db.isTransaction || !tryRefreshLibrary(onIndexChanged)) return before;

  // Reloading can take time, so don't hold a transaction while it runs. If
  // another writer now owns the lock, leave the receipt retryable immediately.
  try {
    if (db.isTransaction) return before;
    const { timeout } = db.prepare("PRAGMA busy_timeout").get();
    db.exec("PRAGMA busy_timeout=0");
    try {
      db.prepare(`UPDATE main.library_refresh_receipts SET confirmed=?
        WHERE scope=? AND revision=? AND confirmed<?`).run(before.revision, scope, before.revision, before.revision);
    } finally {
      db.exec(`PRAGMA busy_timeout=${timeout}`);
    }
    return libraryRefreshStatus(db, scope);
  } catch {
    // The file/index mutation already committed. Retrying a refresh is safe.
    return before;
  }
}
