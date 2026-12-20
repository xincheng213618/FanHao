import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// This local administrator API also queues while the collector is stopped.
// Keep the file adapter confined to this operation. A locked queue is reported
// before acknowledging anything and the caller can retry the same selection.
export function queueLocalQualityUpgrades({ videoIds, managerPath, withDatabase }) {
  const ids = [...new Set((videoIds || []).map(item => String(item || "").trim()).filter(Boolean))].slice(0, 100);
  if (!ids.length) throw Object.assign(new Error("请选择要高清重下的视频"), { statusCode: 400 });
  if (!managerPath || !existsSync(managerPath)) {
    throw Object.assign(new Error("下载管理器数据库不可用"), { statusCode: 503 });
  }

  return withDatabase(local => {
    const videos = local.prepare(`
      SELECT id, aweme_id, digg_count FROM short_videos
      WHERE id IN (${ids.map(() => "?").join(",")}) AND visibility='local_only' AND media_type='video'
    `).all(...ids);
    const found = new Set(videos.map(video => video.id));
    const missing = ids.filter(id => !found.has(id));
    const queued = [], alreadyQueued = [];
    const now = new Date().toISOString();
    let manager;
    try {
      manager = new DatabaseSync(managerPath);
      manager.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
      const findLink = manager.prepare(`
        SELECT id, profile_id, status, download_intent FROM links
        WHERE aweme_id = ? ORDER BY CASE WHEN status = 'downloaded' THEN 0 ELSE 1 END, id DESC LIMIT 1
      `);
      const requeue = manager.prepare(`
        UPDATE links SET status='pending', download_intent='quality_upgrade',
          failed_at=NULL, last_started_at=NULL, last_error='从 FanHao 内容洞察加入高清重下',
          digg_count=MAX(COALESCE(digg_count, 0), ?)
        WHERE id=?
      `);
      const enableProfile = manager.prepare(`
        INSERT INTO profile_download_queue(profile_id, sort_order, enabled, created_at, updated_at)
        VALUES(?, COALESCE((SELECT MAX(sort_order) + 1 FROM profile_download_queue), 0), 1, ?, ?)
        ON CONFLICT(profile_id) DO UPDATE SET enabled=1, updated_at=excluded.updated_at
      `);
      for (const video of videos) {
        const link = video.aweme_id && findLink.get(video.aweme_id);
        if (!link?.profile_id) {
          missing.push(video.id);
          continue;
        }
        if (link.download_intent === "quality_upgrade" && ["pending", "downloading"].includes(link.status)) {
          alreadyQueued.push(video.id);
        } else {
          requeue.run(Math.max(0, Number(video.digg_count || 0)), link.id);
          queued.push(video.id);
        }
        enableProfile.run(link.profile_id, now, now);
      }
      if (queued.length) {
        const fields = new Set(manager.prepare("PRAGMA table_info(events)").all().map(row => row.name));
        if (["ts", "level", "message"].every(field => fields.has(field))) {
          manager.prepare("INSERT INTO events(ts, level, message) VALUES(?, 'info', ?)")
            .run(now, "FanHao 内容洞察加入高清重下 " + queued.length + " 条");
        }
      }
      manager.exec("COMMIT");
      return { ok: true, queued, alreadyQueued, missing, total: queued.length + alreadyQueued.length };
    } catch (cause) {
      if (manager?.isTransaction) manager.exec("ROLLBACK");
      throw Object.assign(cause, { statusCode: 503 });
    } finally {
      manager?.close();
    }
  });
}
