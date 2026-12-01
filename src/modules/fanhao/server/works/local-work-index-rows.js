import { DatabaseSync } from "node:sqlite";
import { isProxy } from "node:util/types";

const localMembership = /EXISTS\s*\(\s*SELECT 1\s+FROM local_works lw\s+WHERE lw\.work_id = (w|works)\.id\s*\)/u;
const sparseMembershipProbe = `
  WITH local_budget AS MATERIALIZED (SELECT COUNT(*) * 8 AS threshold FROM local_works)
  SELECT CASE WHEN (SELECT COUNT(*) FROM works) > threshold
    THEN EXISTS (
      SELECT 1 FROM works WHERE status = 'ok'
      LIMIT 1 OFFSET (SELECT threshold FROM local_budget)
    ) ELSE 0 END AS sparse
  FROM local_budget
`;

export function readLocalWorkIndexRows(db, original) {
  if (isProxy(db) || Object.getPrototypeOf(db) !== DatabaseSync.prototype || db.isTransaction !== false) return original.all();
  const sql = original.sourceSQL;
  const membership = localMembership.exec(sql);
  if (!membership) return original.all();

  db.exec("BEGIN");
  try {
    const rows = seekStatement(db, original, sql, membership[1]).all();
    db.exec("COMMIT");
    return rows;
  } catch (error) {
    try { if (db.isTransaction) db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

function seekStatement(db, original, sql, worksAlias) {
  try {
    // Both sides have ordinary integer keys. Views, TEMP overrides and legacy
    // column affinities preserve the original comparisons and row traversal.
    const tables = db.prepare(`
      SELECT COUNT(*) = 2 AND COUNT(*) FILTER (WHERE schema = 'main' AND type = 'table' AND wr = 0) = 2
        AND EXISTS (SELECT 1 FROM pragma_table_xinfo('works', 'main')
                    WHERE name COLLATE NOCASE = 'id' AND type COLLATE NOCASE = 'INTEGER' AND pk = 1 AND hidden = 0)
        AND NOT EXISTS (SELECT 1 FROM pragma_index_list('works', 'main') WHERE origin = 'pk')
        AND NOT EXISTS (SELECT 1 FROM pragma_table_xinfo('works', 'main') WHERE hidden <> 0)
        AND EXISTS (SELECT 1 FROM pragma_table_xinfo('local_works', 'main')
                    WHERE name COLLATE NOCASE = 'work_id' AND type COLLATE NOCASE = 'INTEGER' AND hidden = 0)
        AS eligible
      FROM pragma_table_list()
      WHERE name COLLATE NOCASE IN ('works', 'local_works')
    `).get();
    if (tables?.eligible !== 1) return original;

    let seekSql = sql.replace(localMembership, `${worksAlias}.id IN (SELECT lw.work_id FROM local_works lw)`);
    if (!usesRowidSeeks(db, seekSql, worksAlias)) {
      // Without planner statistics, SQLite can prefer scanning the entire
      // status range. Force local-first seeks only when that indexed range
      // is demonstrably much larger than the number of local file links.
      const probePlan = db.prepare(`EXPLAIN QUERY PLAN ${sparseMembershipProbe}`).all();
      if (!probePlan.some(({ detail }) => /^SEARCH works USING COVERING INDEX .+ \(status=\?\)$/u.test(detail))
        || db.prepare(sparseMembershipProbe).get()?.sparse !== 1) return original;
      seekSql = seekSql.replace(/FROM works(?: w)?(?=\s+WHERE)/u, "$& NOT INDEXED");
      if (!usesRowidSeeks(db, seekSql, worksAlias)) return original;
    }
    return db.prepare(seekSql);
  } catch {
    // Preparation of the old SQL already validated its schema. If the
    // optional plan cannot be proven, execute that same prepared statement.
    return original;
  }
}

function usesRowidSeeks(db, sql, alias) {
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).get();
  return plan?.detail === `SEARCH ${alias} USING INTEGER PRIMARY KEY (rowid=?)`;
}
