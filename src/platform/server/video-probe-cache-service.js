const VIDEO_PROBE_CACHE_SCHEMA_VERSION = 1;
const FAILED_PROBE_RETRY_MS = 30_000;

export function createVideoProbeCacheService({
  getDb,
  now = () => new Date().toISOString(),
  warn = console.warn
}) {
  let initialized = false;
  let readStatement = null;
  let writeStatement = null;
  let cacheDatabase = null;

  function resetPreparedOwner() {
    initialized = false;
    readStatement = null;
    writeStatement = null;
    cacheDatabase = null;
  }

  function withoutLockWait(db, callback) {
    const previous = Number(db.prepare("PRAGMA busy_timeout").get().timeout);
    db.exec("PRAGMA busy_timeout = 0");
    try { return callback(); }
    finally { db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(previous || 0))}`); }
  }

  function initialize() {
    try {
      const db = getDb();
      if (initialized && db === cacheDatabase) return true;
      // Prepared statements belong to this connection. A replacement must
      // initialize independently, including after its first attempt fails.
      resetPreparedOwner();
      withoutLockWait(db, () => initializeDatabase(db));
      cacheDatabase = db;
      initialized = true;
      return true;
    } catch (error) {
      warn("[video-probe-cache]", error?.message || error);
      return false;
    }
  }

  function initializeDatabase(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS video_probe_cache (
          file_id TEXT NOT NULL,
          file_path TEXT NOT NULL,
          source_size INTEGER NOT NULL,
          source_mtime TEXT NOT NULL,
          schema_version INTEGER NOT NULL,
          status TEXT NOT NULL,
          probe_json TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (file_id, file_path)
        );
        CREATE INDEX IF NOT EXISTS idx_video_probe_cache_updated_at
          ON video_probe_cache(updated_at);
    `);
    readStatement = db.prepare(`
        SELECT file_id, file_path, source_size, source_mtime, schema_version, status, probe_json, updated_at
        FROM video_probe_cache
        WHERE file_id = ? AND file_path = ?
    `);
    writeStatement = db.prepare(`
        INSERT INTO video_probe_cache (
          file_id, file_path, source_size, source_mtime,
          schema_version, status, probe_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(file_id, file_path) DO UPDATE SET
          source_size = excluded.source_size,
          source_mtime = excluded.source_mtime,
          schema_version = excluded.schema_version,
          status = excluded.status,
          probe_json = excluded.probe_json,
          updated_at = excluded.updated_at
    `);
  }

  function get(file, stat) {
    if (!file?.id || !file?.path || !stat || !initialize()) return { hit: false, value: null };
    try {
      // Parsed hot probes are bounded by the caller's cache. Keep cold reads
      // authoritative without loading every persistent record into memory.
      const row = withoutLockWait(cacheDatabase, () => readStatement.get(String(file.id), String(file.path)));
      if (!row || Number(row.schema_version) !== VIDEO_PROBE_CACHE_SCHEMA_VERSION) return { hit: false, value: null };
      if (Number(row.source_size) !== Number(stat.size) || String(row.source_mtime) !== sourceMtime(stat)) {
        return { hit: false, value: null };
      }
      if (row.status !== "ok") {
        const age = Date.parse(now()) - Date.parse(row.updated_at);
        return { hit: age >= 0 && age < FAILED_PROBE_RETRY_MS, value: null };
      }
      const value = JSON.parse(String(row.probe_json || "null"));
      return value && typeof value === "object" ? { hit: true, value } : { hit: false, value: null };
    } catch (error) {
      if (error?.code === "ERR_INVALID_STATE") resetPreparedOwner();
      warn("[video-probe-cache-read]", error?.message || error);
      return { hit: false, value: null };
    }
  }

  function set(file, stat, value) {
    if (!file?.id || !file?.path || !stat || !initialize()) return false;
    try {
      withoutLockWait(cacheDatabase, () => writeStatement.run(
        String(file.id),
        String(file.path),
        Number(stat.size) || 0,
        sourceMtime(stat),
        VIDEO_PROBE_CACHE_SCHEMA_VERSION,
        value ? "ok" : "unavailable",
        value ? JSON.stringify(value) : null,
        String(now())
      ));
      return true;
    } catch (error) {
      if (error?.code === "ERR_INVALID_STATE") resetPreparedOwner();
      warn("[video-probe-cache-write]", error?.message || error);
      return false;
    }
  }

  function sourceMtime(stat) {
    if (stat?.cacheMtime) return String(stat.cacheMtime);
    return JSON.stringify(["disk", Number(stat.mtimeMs) || 0, String(stat.dev ?? ""), String(stat.ino ?? "")]);
  }

  return { get, set, start: initialize };
}
