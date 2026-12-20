import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createLocalLibraryIndexService } from "../src/modules/fanhao/server/library/local-library-index-service.js";
import {
  createLibraryRefresh, libraryRefreshStatus, markLibraryRefresh, readLibraryRefreshStatus, refreshPendingLibrary, tryRefreshLibrary
} from "../src/modules/fanhao/server/library/refresh-receipts.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const scratch = createVerifiedTempDir("fanhao-refresh-receipts-");
const filename = path.join(scratch.tempDir, "core.sqlite");
const frame = "frame-order", cleanup = "duplicates";
let db, worker;
function change(connection, scope, id) {
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection.prepare("INSERT INTO changes VALUES(?)").run(id);
    markLibraryRefresh(connection, scope, id);
    connection.exec("COMMIT");
  } catch (error) {
    if (connection.isTransaction) connection.exec("ROLLBACK");
    throw error;
  }
}

try {
  assert.equal(readLibraryRefreshStatus(filename, frame).state, "unavailable");
  assert.equal(fs.existsSync(filename), false);
  db = new DatabaseSync(filename);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE changes(id INTEGER PRIMARY KEY)");
  const old = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(libraryRefreshStatus(old, frame).state, "current");
    assert.equal(readLibraryRefreshStatus(filename, frame).state, "current");
    assert.equal(old.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='library_refresh_receipts'").get().n, 0);
  } finally { old.close(); }
  assert.equal(libraryRefreshStatus(old, frame).state, "unavailable");
  assert.throws(() => markLibraryRefresh(db, frame, 1), /事务/);
  db.exec("BEGIN; INSERT INTO changes VALUES(0)");
  markLibraryRefresh(db, frame, 0);
  db.exec("ROLLBACK");
  assert.equal(libraryRefreshStatus(db, frame).revision, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM changes").get().n, 0);

  // A burst of updates keeps a single pending record per workflow.
  for (let i = 1; i <= 100; i++) change(db, frame, i);
  change(db, cleanup, 101);
  assert.equal(db.prepare("SELECT count(*) AS n FROM library_refresh_receipts").get().n, 2);
  const initial = libraryRefreshStatus(db, frame);
  assert.deepEqual(readLibraryRefreshStatus(filename, frame), initial);
  assert.equal(initial.revision, 100);
  assert.equal(initial.reference, "100");
  assert(initial.pending && initial.state === "pending");
  db.exec(`CREATE TRIGGER ignore_refresh BEFORE UPDATE ON library_refresh_receipts
    BEGIN SELECT RAISE(IGNORE); END`);
  assert.throws(() => change(db, frame, 102), /未能保存/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM changes").get().n, 101);
  db.exec("DROP TRIGGER ignore_refresh");
  db.exec("BEGIN; UPDATE library_refresh_receipts SET confirmed=revision+1");
  assert.equal(libraryRefreshStatus(db, frame).state, "unavailable");
  db.exec("ROLLBACK");
  let writes = 0;
  const offline = createLibraryRefresh({ dbPath: filename, getCoreDb() {
    writes++;
    throw new Error("offline");
  } }, frame);
  assert.deepEqual(offline.read(), initial);
  assert.deepEqual(offline.retry(initial.revision - 1), initial);
  assert.equal(writes, 0, "polling and stale retries cannot open the writable store");
  assert.equal(offline.retry(initial.revision).state, "unavailable");
  assert.equal(writes, 1);
  assert.deepEqual(offline.read(), initial);
  assert.deepEqual(refreshPendingLibrary(db, frame, () => { throw new Error("not public"); }), initial);
  assert.deepEqual(refreshPendingLibrary(db, frame, undefined), initial);
  assert.equal(tryRefreshLibrary(() => null), false);
  assert.equal(tryRefreshLibrary(() => false), false);
  assert.equal(tryRefreshLibrary(() => {}), true);
  assert.equal(tryRefreshLibrary(async () => { throw new Error("no async confirmation"); }), false);

  // The production loader may return null even after updating the in-memory
  // snapshot when a dependent cache fails. Never confirm a partial refresh.
  let loads = 0, visible = 0, lastError;
  const index = createLocalLibraryIndexService({
    coreLibraryService: { loadLibrary() {
      loads++;
      return { totals: { works: db.prepare("SELECT count(*) AS n FROM changes").get().n } };
    } },
    setLibrary: next => { visible = next.totals.works; },
    invalidateDerivedCaches() { if (loads === 1) throw new Error("failed refresh"); },
    setLastScanError: error => { lastError = error; },
    log() {}, errorLog() {}
  });
  assert.deepEqual(refreshPendingLibrary(db, frame, index.refreshLibrary), initial);
  assert.equal(lastError.message, "failed refresh");
  db.close();
  db = new DatabaseSync(filename);
  assert.deepEqual(libraryRefreshStatus(db, frame), initial);
  const restored = refreshPendingLibrary(db, frame, index.refreshLibrary, initial.revision);
  assert.deepEqual(restored, { ...initial, pending: false, state: "current" });
  assert.equal(visible, 101);
  assert.equal(lastError, null);
  assert.deepEqual(refreshPendingLibrary(db, frame, index.refreshLibrary), restored);
  assert.equal(loads, 2, "a confirmed retry must not reload the library again");
  assert.equal(libraryRefreshStatus(db, cleanup).pending, true);

  worker = new DatabaseSync(filename);
  change(worker, frame, 102);
  const pending = libraryRefreshStatus(db, frame);
  assert.deepEqual(refreshPendingLibrary(db, frame, index.refreshLibrary, initial.revision), pending);
  assert.equal(loads, 2, "a stale button cannot refresh a newer operation");
  const newer = refreshPendingLibrary(db, frame, () => {
    const snapshot = index.refreshLibrary();
    change(worker, frame, 103);
    return snapshot;
  });
  assert.equal(visible, 102);
  assert.equal(newer.revision, pending.revision + 1);
  assert.equal(newer.reference, "103");
  assert.equal(newer.state, "pending", "a later commit must survive the old acknowledgement");

  db.exec("PRAGMA busy_timeout=5000");
  const start = performance.now();
  const locked = refreshPendingLibrary(db, frame, () => {
    worker.exec("BEGIN IMMEDIATE");
    return index.refreshLibrary();
  });
  const lockMs = Math.round(performance.now() - start);
  assert.deepEqual(locked, newer);
  assert.equal(db.prepare("PRAGMA busy_timeout").get().timeout, 5000);
  assert(lockMs < 1000, "acknowledgement must not wait for the connection's five-second write timeout");
  worker.exec("ROLLBACK");
  db.exec("BEGIN");
  assert.deepEqual(refreshPendingLibrary(db, frame, index.refreshLibrary), newer);
  db.exec("ROLLBACK");
  assert.equal(refreshPendingLibrary(db, frame, index.refreshLibrary).state, "current");
  assert.equal(visible, 103);
  assert.equal(refreshPendingLibrary(db, cleanup, index.refreshLibrary).state, "current");
  assert.equal(loads, 6);
  assert.equal(db.prepare("SELECT count(*) AS n FROM changes").get().n, 103);
  console.log(JSON.stringify({ check: "library-refresh-receipts", changes: visible, loads, lockMs, ok: true }));
} finally {
  worker?.close();
  if (db?.isOpen) db.close();
  scratch.cleanup();
}
