import { DatabaseSync } from "node:sqlite";
import { isProxy } from "node:util/types";

const coverOrder = "CASE WHEN image_blob IS NOT NULL THEN 0 ELSE 1 END, sort_order ASC, id ASC";
const maximumSafeId = Number.MAX_SAFE_INTEGER;

export function readWorkCoverMetadata(db, workIds) {
  const placeholders = workIds.map(() => "?").join(", ");
  const original = db.prepare(`
    SELECT id, CAST(owner_id AS TEXT) AS work_id, owner_id, remote_url, local_path, source, updated_at,
           image_blob IS NOT NULL AS has_image_blob
    FROM fanhao_images.images
    WHERE owner_type = 'work' AND owner_id IN (${placeholders}) AND kind = 'cover'
    ORDER BY owner_id ASC, ${coverOrder}
  `);
  // Keep single cover reads and other short batches on their existing path.
  if (workIds.length < 8 || isProxy(db) || Object.getPrototypeOf(db) !== DatabaseSync.prototype || db.isTransaction !== false) {
    return original.all(...workIds);
  }

  db.exec("BEGIN");
  try {
    const selected = prepareSelectedCovers(db, workIds, placeholders);
    let rows = selected?.all(...workIds);
    if (!rows || rows.some(row => row.unsafe_cover_id)) rows = original.all(...workIds);
    else for (const row of rows) delete row.unsafe_cover_id;
    db.exec("COMMIT");
    return rows;
  } catch (error) {
    try { if (db.isTransaction) db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

function prepareSelectedCovers(db, workIds, placeholders) {
  try {
    // Avoid compiling the winner query when the existing covering index
    // shows little amplification. This scan stops at the first excess row.
    const expanded = db.prepare(`
      SELECT 1 FROM fanhao_images.images INDEXED BY idx_images_owner
      WHERE owner_type = 'work' AND owner_id IN (${placeholders}) AND kind = 'cover'
      LIMIT 1 OFFSET ?
    `).get(...workIds, workIds.length * 4);
    if (!expanded) return null;

    const schema = db.prepare(`
      SELECT EXISTS (SELECT 1 FROM pragma_table_list('images')
                      WHERE schema = 'fanhao_images' AND type = 'table' AND wr = 0)
        AND NOT EXISTS (SELECT 1 FROM pragma_index_list('images','fanhao_images') WHERE origin = 'pk')
        AND (SELECT COUNT(*) FROM pragma_table_xinfo('images','fanhao_images')
             WHERE hidden = 0 AND (
               (name = 'id' AND type = 'INTEGER' AND pk = 1)
               OR (name IN ('owner_id', 'sort_order') AND type = 'INTEGER')
               OR (name IN ('owner_type', 'kind', 'remote_url', 'local_path', 'source', 'updated_at') AND type = 'TEXT')
               OR (name = 'image_blob' AND type = 'BLOB')
             )) = 10 AS eligible
    `).get();
    if (schema?.eligible !== 1) return null;

    // Node's SQLite decoder rejects unsafe integer IDs, even on a losing
    // cover. Detect those using indexed ranges and replay the original read.
    const sql = `
      WITH requested(owner_id) AS (VALUES ${workIds.map(() => "(?)").join(", ")})
      SELECT CASE WHEN cover.id BETWEEN -${maximumSafeId} AND ${maximumSafeId} THEN cover.id END AS id,
             CAST(cover.owner_id AS TEXT) AS work_id, cover.owner_id, cover.remote_url,
             cover.local_path, cover.source, cover.updated_at, cover.image_blob IS NOT NULL AS has_image_blob,
             EXISTS (
               SELECT 1 FROM fanhao_images.images low
               WHERE low.owner_type = 'work' AND low.owner_id = requested.owner_id AND low.kind = 'cover'
                 AND low.id < -${maximumSafeId}
             ) OR EXISTS (
               SELECT 1 FROM fanhao_images.images high
               WHERE high.owner_type = 'work' AND high.owner_id = requested.owner_id AND high.kind = 'cover'
                 AND high.id > ${maximumSafeId}
             ) AS unsafe_cover_id
      FROM requested
      CROSS JOIN fanhao_images.images cover ON cover.id = (
        SELECT candidate.id FROM fanhao_images.images candidate
        WHERE candidate.owner_type = 'work' AND candidate.owner_id = requested.owner_id AND candidate.kind = 'cover'
        ORDER BY ${coverOrder}
        LIMIT 1
      )
      ORDER BY cover.owner_id ASC
    `;
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...workIds);
    const ownerSeeks = plan.filter(({ detail }) =>
      /^SEARCH (?:candidate|low|high) USING (?:COVERING )?INDEX .+ \(owner_type=\? AND owner_id=\? AND kind=\?(?: AND rowid[<>]\?)?\)$/u.test(detail));
    if (ownerSeeks.length !== 3 || !plan.some(({ detail }) => detail === "SEARCH cover USING INTEGER PRIMARY KEY (rowid=?)")) return null;
    return db.prepare(sql);
  } catch {
    return null;
  }
}
