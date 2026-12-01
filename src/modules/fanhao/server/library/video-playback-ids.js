const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function ensureVideoPlaybackIdTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS intake_video_playback_ids (
    local_work_id INTEGER NOT NULL REFERENCES local_works(id) ON DELETE CASCADE,
    work_id INTEGER NOT NULL, file_id TEXT NOT NULL, public_id TEXT NOT NULL,
    PRIMARY KEY (local_work_id, work_id, file_id)
  )`);
}

export function preserveVideoPlaybackIds(db, workId, localId) {
  ensureVideoPlaybackIdTable(db);
  if (db.prepare("SELECT 1 FROM intake_video_playback_ids WHERE local_work_id=? AND work_id=? LIMIT 1").get(localId, workId)) return;
  const rows = db.prepare(`SELECT file_id, name FROM local_files WHERE local_work_id=? AND file_type='video'
    ORDER BY sort_order, name`).all(localId);
  const work = db.prepare("SELECT * FROM local_works WHERE id=?").get(localId);
  if (work?.matched_by !== "intake_ordered") rows.sort((left, right) => naturalOrder.compare(left.name, right.name));
  const pin = db.prepare("INSERT INTO intake_video_playback_ids (local_work_id,work_id,file_id,public_id) VALUES (?,?,?,?)");
  for (const [index, row] of rows.entries()) pin.run(localId, workId, row.file_id, `${workId}-${index + 1}`);
}
