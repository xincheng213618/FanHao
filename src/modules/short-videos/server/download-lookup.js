import { DatabaseSync } from "node:sqlite";

// A combined visibility + (work OR primary key) predicate can walk the whole
// local library. Keep the two index probes independent and check visibility
// only for the candidates. A direct player ID wins over an older work alias.
export function localVideoIdsForDownloads(database, workIds) {
  const ids = [...new Set(workIds.filter(Boolean))];
  if (!ids.length) return new Map();
  if (ids.length > 100) throw new RangeError("Too many download records");
  const slots = ids.map(() => "?").join(",");
  const rows = database.prepare(`
    SELECT id, aweme_id, visibility FROM short_videos WHERE aweme_id IN (${slots})
    UNION ALL
    SELECT id, aweme_id, visibility FROM short_videos WHERE id IN (${slots})
    ORDER BY id
  `).all(...ids, ...ids).filter(row => row.visibility === "local_only");
  const matches = new Map(rows.filter(row => row.aweme_id).map(row => [row.aweme_id, row.id]));
  for (const row of rows) matches.set(row.id, row.id);
  return new Map(ids.filter(id => matches.has(id)).map(id => [id, matches.get(id)]));
}

// The manager's general text search runs multiple LIKE scans. Use its
// existing work index only for an exact numeric ID, off the request thread.
// Close every snapshot so a manager restart or file replacement is safe.
export function downloadLookup(dbPath, id) {
  if (!dbPath || !/^\d{16,22}$/.test(id)) return null;
  const database = new DatabaseSync(dbPath, { readOnly: true });
  try {
    database.exec("PRAGMA busy_timeout = 250; PRAGMA query_only = ON;");
    return database.prepare(`SELECT id, aweme_id, kind, media_type, desc, author_nickname,
      status, attempts, discovered_at, last_seen_at, last_started_at, downloaded_at,
      failed_at, substr(last_error, 1, 2048) AS last_error, download_intent
      FROM links INDEXED BY idx_links_aweme WHERE aweme_id = ? ORDER BY id DESC LIMIT 21`).all(id);
  } finally {
    database.close();
  }
}
