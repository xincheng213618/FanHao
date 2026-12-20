import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { LOCAL_SHORT_VIDEO_USER_ID } from "./constants.js";
import { refreshShortVideoAuthorFollowingFlags } from "./schema.js";

// One row per author, including the last acknowledgement. Replacing a row
// issues a new revision even after deletion. Its old response cannot settle it.
export function ensureFollowOutbox(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS short_video_follow_sync (
      revision INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      manager_id TEXT NOT NULL,
      target_user_id TEXT NOT NULL REFERENCES short_video_users(id) ON UPDATE CASCADE ON DELETE CASCADE,
      sec_uid TEXT NOT NULL UNIQUE,
      active INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reason TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_short_video_follow_sync_pending
      ON short_video_follow_sync(retry_at, revision) WHERE status = 'pending';
  `);
}

function managerIdentity(dbPath) {
  if (!dbPath) return "";
  // manager_core.config resolves the data directory, including junctions.
  // A fresh install may not have created that directory yet.
  let resolved = path.resolve(dbPath);
  try {
    resolved = path.join(realpathSync.native(path.dirname(resolved)), path.basename(resolved));
  } catch {
    // The receiver must still confirm its identity before making any write.
  }
  return createHash("sha256").update(process.platform === "win32" ? resolved.toLowerCase() : resolved).digest("hex");
}

export function createShortVideoFollows({ withDatabase, downloadManagerDbPath, resolveVideo, publicVideo, onChanged }) {
  const managerId = managerIdentity(downloadManagerDbPath);

  function author(db, id) {
    const key = String(id || "").trim();
    const user = db.prepare(`
      SELECT u.id, u.sec_uid, u.nickname, f.active
      FROM short_video_users u LEFT JOIN short_video_follows f
        ON f.target_user_id = u.id AND f.local_user_id = ?
      WHERE u.id = ? OR u.sec_uid = ? LIMIT 1
    `).get(LOCAL_SHORT_VIDEO_USER_ID, key, key);
    if (!key || !user?.id) throw Object.assign(new Error("关注账号不存在"), { statusCode: 404 });
    return user;
  }

  function result(db, user, active) {
    const secUid = String(user.sec_uid || "").trim();
    const row = db.prepare(`
      SELECT manager_id, status, reason, active, source_id || ':' || revision AS operationId
      FROM short_video_follow_sync WHERE sec_uid = ? AND target_user_id = ?
    `).get(secUid, user.id);
    // Video-level interest is local only. A previous explicit author command
    // may legitimately have requested a different state from this manager.
    let managerSync;
    if (!managerId) managerSync = { status: "not_configured" };
    else if (!row) managerSync = { status: secUid ? "local_only" : "unmatched" };
    else if (row.manager_id !== managerId) managerSync = { status: "attention", reason: "target_changed" };
    else managerSync = {
      status: row.status, reason: row.reason, operationId: row.operationId,
      active: Boolean(row.active), matchesLocal: Boolean(row.active) === active
    };
    return {
      ok: true, targetUserId: user.id, secUid, name: user.nickname || "未知作者", active,
      managerUpdated: managerSync.status === "synced" && managerSync.matchesLocal,
      managerSync
    };
  }

  function get(id) {
    return withDatabase(db => {
      const user = author(db, id);
      return result(db, user, Boolean(user.active));
    });
  }

  function commit(write) {
    const data = withDatabase(db => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = write(db);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    });
    onChanged(data);
    return data;
  }

  function saveLocal(db, targetUserId, active, now, preserveSince) {
    db.prepare(`
      INSERT INTO short_video_follows (local_user_id, target_user_id, active, followed_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(local_user_id, target_user_id) DO UPDATE SET
        active = excluded.active,
        followed_at = CASE
          WHEN excluded.active = 0 THEN short_video_follows.followed_at
          WHEN ? THEN COALESCE(NULLIF(short_video_follows.followed_at, ''), excluded.followed_at)
          ELSE excluded.followed_at
        END,
        updated_at = excluded.updated_at
    `).run(LOCAL_SHORT_VIDEO_USER_ID, targetUserId, Number(active), active ? now : "", now, Number(preserveSince));
    refreshShortVideoAuthorFollowingFlags(db, targetUserId);
  }

  // The legacy video action resets the follow date on re-follow and never
  // changes the last explicit command to the download manager.
  function setByVideo(id, options) {
    return commit(db => {
      const video = resolveVideo(db, id, "id, owner_user_id");
      if (!video?.id) throw Object.assign(new Error("短视频不存在"), { statusCode: 404 });
      const targetUserId = String(video.owner_user_id || "").trim();
      if (!targetUserId) throw Object.assign(new Error("当前作品没有可关注的作者资料"), { statusCode: 400 });
      const active = Object.hasOwn(options || {}, "active") ? Boolean(options.active)
        : !db.prepare("SELECT active FROM short_video_follows WHERE local_user_id=? AND target_user_id=?")
          .get(LOCAL_SHORT_VIDEO_USER_ID, targetUserId)?.active;
      saveLocal(db, targetUserId, active, new Date().toISOString(), false);
      const updated = resolveVideo(db, video.id);
      return { ok: true, videoId: video.id, targetUserId, active, video: publicVideo(updated, { detail: true }) };
    });
  }

  function setByUser(id, options) {
    return commit(db => {
      const user = author(db, id);
      const active = Object.hasOwn(options || {}, "active") ? Boolean(options.active) : !user.active;
      const now = new Date().toISOString();
      saveLocal(db, user.id, active, now, true);
      db.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('download_manager_following_imported_at', ?)").run(now);
      const secUid = String(user.sec_uid || "").trim();
      if (managerId && secUid) {
        db.prepare("INSERT OR IGNORE INTO short_video_meta (key, value) VALUES ('follow_sync_source', ?)")
          .run(randomUUID().replaceAll("-", ""));
        db.prepare(`
          INSERT OR REPLACE INTO short_video_follow_sync (source_id, manager_id, target_user_id, sec_uid, active)
          VALUES ((SELECT value FROM short_video_meta WHERE key = 'follow_sync_source'), ?, ?, ?, ?)
        `).run(managerId, user.id, secUid, Number(active));
      } else {
        db.prepare("DELETE FROM short_video_follow_sync WHERE target_user_id = ?").run(user.id);
      }
      return result(db, user, active);
    });
  }

  function next() {
    return withDatabase(db => db.prepare(`
      SELECT revision, source_id || ':' || revision AS operationId, manager_id AS managerId,
             sec_uid AS secUid, active, attempts, retry_at AS retryAt
      FROM short_video_follow_sync WHERE status = 'pending' ORDER BY retry_at, revision LIMIT 1
    `).get());
  }

  function settle(revision, status, reason = "", retryAt = 0) {
    return withDatabase(db => db.prepare(`
      UPDATE short_video_follow_sync SET status = ?, reason = ?, attempts = attempts + 1, retry_at = ?
      WHERE revision = ? AND status = 'pending'
    `).run(status, reason, retryAt, revision).changes);
  }

  function summary() {
    return withDatabase(db => db.prepare(`
      SELECT COUNT(*) FILTER (WHERE status='pending') AS pending,
             COUNT(*) FILTER (WHERE status='attention') AS attention,
             COUNT(*) FILTER (WHERE reason='upgrade_required') AS upgradeRequired
      FROM short_video_follow_sync WHERE status IN ('pending', 'attention')
    `).get());
  }

  return { get, setByUser, setByVideo, outbox: { managerId, next, settle, summary } };
}
