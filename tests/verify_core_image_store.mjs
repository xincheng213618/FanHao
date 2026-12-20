import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createCoreDbService } from "../src/modules/fanhao/server/library/core-db-service.js";
import { readTableStampRow } from "../src/modules/fanhao/server/library/table-stamp-query.js";
import { createManualCoverStateService } from "../src/modules/fanhao/server/works/manual-cover-state-service.js";
import { createMissingCodeSearchService } from "../src/modules/fanhao/server/works/missing-code-search-service.js";
import { assertPackageUnindexed, assertUnindexed } from "../src/modules/fanhao/server/workflows/intake-catalog.js";
import { attachCoreImageStore } from "../src/platform/server/core-image-store.js";
import { verifyActorProfileAtomicity } from "./verify_actor_profile_atomicity.mjs";
import { verifyDestructiveImageMigrations } from "./verify_destructive_image_migrations.mjs";
import { removeVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-core-images-"));
const corePath = path.join(tempDir, "core.sqlite");
const imagePath = path.join(tempDir, "images.sqlite");

try {
  const db = new DatabaseSync(corePath);
  try {
    db.exec(`
      CREATE TABLE Images (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_type TEXT NOT NULL,
        owner_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        source_type TEXT NOT NULL,
        local_path TEXT,
        remote_url TEXT,
        storage_path TEXT,
        mime TEXT,
        image_blob BLOB,
        width INTEGER,
        height INTEGER,
        byte_size INTEGER,
        sort_order INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ok',
        error TEXT,
        source TEXT NOT NULL DEFAULT 'migration',
        legacy_table TEXT,
        legacy_key TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO Images (id, owner_type, owner_id, kind, source_type, mime, image_blob, byte_size)
      VALUES (1, 'work', 10, 'cover', 'remote', 'image/jpeg', X'0102', 2);
      CREATE TABLE Local_Image_Cache (file_id TEXT PRIMARY KEY);
      CREATE TABLE Remote_Image_Cache (url TEXT PRIMARY KEY);
    `);

    attachCoreImageStore(db, { dbPath: imagePath, allowLegacyMainTables: true });
    db.exec("INSERT INTO fanhao_images.images SELECT * FROM main.images");
    assert.equal(db.prepare("SELECT hex(image_blob) AS value FROM fanhao_images.images WHERE id = 1").get().value, "0102");
    assert.throws(
      () => attachCoreImageStore(db, { dbPath: imagePath }),
      /Legacy image tables in main would shadow fanhao_images: images, local_image_cache, remote_image_cache/
    );

    db.exec("DROP TABLE main.images; DROP TABLE main.local_image_cache; DROP TABLE main.remote_image_cache;");
    assert.equal(attachCoreImageStore(db, { dbPath: imagePath }), true);
    const resolved = db.prepare("SELECT owner_id, hex(image_blob) AS value FROM fanhao_images.images WHERE id = 1").get();
    assert.equal(resolved.owner_id, 10);
    assert.equal(resolved.value, "0102");

    db.prepare(`
      INSERT INTO fanhao_images.remote_image_cache (url, url_hash, content_type, image_blob, byte_length, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("https://example.com/cover.jpg", "hash", "image/jpeg", Buffer.from([3, 4]), 2, "2026-07-18T00:00:00Z");
    assert.equal(db.prepare("SELECT hex(image_blob) AS value FROM fanhao_images.remote_image_cache").get().value, "0304");
  } finally {
    db.close();
  }

  const imageDb = new DatabaseSync(imagePath, { readOnly: true });
  assert.equal(imageDb.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(imageDb.prepare("SELECT COUNT(*) AS count FROM images").get().count, 1);
  imageDb.close();
  verifyImageSchemaInitializationRetry(tempDir);
  verifyCoreDbInitializationRetry(tempDir);
  verifyManualAvatarRollback(tempDir);
  await verifyActorProfileAtomicity();
  verifyDestructiveImageMigrations();
  console.log("core image store verification passed");
} finally {
  removeVerifiedTempDir(tempDir);
}

function verifyImageSchemaInitializationRetry(directory) {
  const corePath = path.join(directory, "schema-retry-core.sqlite");
  const imagePath = path.join(directory, "schema-retry-images.sqlite");
  const fixture = new DatabaseSync(imagePath);
  fixture.exec("CREATE TABLE idx_local_image_cache_status (id INTEGER PRIMARY KEY)");
  fixture.close();

  const db = new DatabaseSync(corePath);
  try {
    assert.throws(
      () => attachCoreImageStore(db, { dbPath: imagePath }),
      /idx_local_image_cache_status|already a table/i,
      "a late image-schema index failure must surface"
    );
    for (const table of ["images", "local_image_cache", "remote_image_cache"]) {
      assert.equal(db.prepare("SELECT type FROM fanhao_images.sqlite_schema WHERE name = ?").get(table), undefined, `a late image-schema failure must roll back ${table}`);
    }
    for (const index of [
      "idx_images_owner",
      "idx_images_remote_url",
      "idx_images_local_path",
      "idx_images_updated_at",
      "idx_images_unique_asset",
      "idx_remote_image_cache_hash",
      "idx_remote_image_cache_status",
      "idx_local_image_cache_path"
    ]) {
      assert.equal(db.prepare("SELECT type FROM fanhao_images.sqlite_schema WHERE name = ?").get(index), undefined, `a late image-schema failure must roll back ${index}`);
    }
    assert.equal(db.prepare("SELECT type FROM fanhao_images.sqlite_schema WHERE name = 'idx_local_image_cache_status'").get().type, "table", "the failure fixture must survive image-schema rollback");
    assert.equal(db.isTransaction, false, "image-schema rollback must release its savepoint");

    db.exec("DROP TABLE fanhao_images.idx_local_image_cache_status");
    assert.equal(attachCoreImageStore(db, { dbPath: imagePath }), true, "image schema creation must be retryable after removing the conflict");
    for (const table of ["images", "local_image_cache", "remote_image_cache"]) {
      assert.equal(db.prepare("SELECT type FROM fanhao_images.sqlite_schema WHERE name = ?").get(table).type, "table", `a repaired retry must create ${table}`);
    }
    assert.equal(db.prepare("SELECT type FROM fanhao_images.sqlite_schema WHERE name = 'idx_local_image_cache_status'").get().type, "index", "a repaired retry must create the final image index");
    assert.equal(db.isTransaction, false, "a successful image schema retry must release its savepoint");
  } finally {
    db.close();
  }
}

function verifyCoreDbInitializationRetry(directory) {
  const corePath = path.join(directory, "retry-core.sqlite");
  const imagePath = path.join(directory, "retry-images.sqlite");
  const fixture = new DatabaseSync(corePath);
  fixture.exec(`
    CREATE TABLE works (
      id INTEGER PRIMARY KEY,
      status TEXT,
      code TEXT,
      code_search TEXT,
      title TEXT,
      release_date TEXT,
      duration_minutes REAL,
      rating REAL,
      rating_count INTEGER,
      updated_at TEXT
    );
    CREATE TABLE work_people (updated_at TEXT, work_id INTEGER);
    CREATE INDEX fixture_partial_person ON work_people(work_id) WHERE updated_at IS NOT NULL;
    CREATE TABLE collection_items (updated_at TEXT);
    CREATE TABLE local_works (id INTEGER PRIMARY KEY, local_path TEXT, work_id INTEGER REFERENCES works(id));
    CREATE INDEX fixture_local_work_id ON local_works(work_id);
    CREATE TABLE person_external_refs (id INTEGER PRIMARY KEY);
    CREATE TABLE work_external_refs (id INTEGER PRIMARY KEY);
    CREATE TABLE person_aliases (id INTEGER PRIMARY KEY);
    CREATE TABLE people (id INTEGER PRIMARY KEY, folder_path TEXT, updated_at TEXT);
    CREATE TABLE idx_local_files_video_name_size (id INTEGER PRIMARY KEY);
  `);
  fixture.close();

  let opened = 0;
  let closed = 0;
  const options = {
    createDatabase(filePath) {
      opened += 1;
      const connection = new DatabaseSync(filePath);
      return new Proxy(connection, {
        get(target, property) {
          if (property === "close") {
            return () => {
              closed += 1;
              return target.close();
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
      });
    },
    dbPath: corePath,
    ensureDataDir() {},
    imageDbPath: imagePath,
    refreshTableStampRow: async () => null,
    warn() {}
  };
  const service = createCoreDbService(options);

  assert.throws(() => service.tableDataStamp("actor_profiles"), /idx_local_files_video_name_size|already a table/i);
  assert.equal(opened, 1);
  assert.equal(closed, 1, "a failed schema migration must close its connection");

  const rolledBack = new DatabaseSync(corePath);
  const columnNames = (table) => rolledBack.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
  assert.equal(columnNames("people").includes("gender"), false, "a late DDL failure must roll back earlier people migrations");
  for (const column of ["has_magnet", "is_streamable", "has_subtitles", "javdb_tags_json"]) {
    assert.equal(columnNames("works").includes(column), false, `a late DDL failure must roll back works.${column}`);
  }
  for (const table of ["person_external_refs", "work_external_refs", "person_aliases"]) {
    assert.equal(columnNames(table).includes("updated_at"), false, `a late DDL failure must roll back ${table}.updated_at`);
  }
  assert.equal(rolledBack.prepare("SELECT type FROM sqlite_schema WHERE name = 'local_files'").get(), undefined, "a late DDL failure must roll back local_files creation");
  for (const index of [
    "idx_works_updated_at",
    "idx_works_status_code_search",
    "idx_works_status_code_search_nocase",
    "idx_work_people_updated_at",
    "idx_work_people_work_id",
    "idx_people_updated_at",
    "idx_person_external_refs_updated_at",
    "idx_work_external_refs_updated_at",
    "idx_person_aliases_updated_at",
    "idx_collection_items_updated_at",
    "idx_local_files_work",
    "idx_local_files_local_work",
    "idx_local_files_path",
    "idx_local_files_normalized_path",
    "idx_local_works_normalized_path"
  ]) {
    assert.equal(rolledBack.prepare("SELECT type FROM sqlite_schema WHERE type = 'index' AND name = ?").get(index), undefined, `a late DDL failure must roll back ${index}`);
  }
  assert.equal(rolledBack.prepare("SELECT type FROM sqlite_schema WHERE name = 'idx_local_files_video_name_size'").get().type, "table", "the pre-existing failure fixture must survive rollback");
  assert.equal(rolledBack.prepare("PRAGMA integrity_check").get().integrity_check, "ok", "a rolled-back schema migration must leave the core database healthy");
  rolledBack.exec("DROP TABLE idx_local_files_video_name_size");
  rolledBack.close();

  const stamp = service.tableDataStamp("actor_profiles");
  assert.equal(stamp.includes("unavailable"), false, "a retry must not reuse a failed stamp fallback");
  assert.equal(opened, 2, "a failed initialization must be retried with a new connection");
  const retried = service.getDb();
  assert.equal(service.getDb(), retried, "only a fully initialized connection may be cached");
  assert.equal(retried.isTransaction, false, "schema initialization must release its savepoint before publishing the connection");
  const indexes = (db, table) => db.prepare("SELECT name FROM pragma_index_list(?) WHERE partial = 0").all(table).map(row => row.name);
  assert(!indexes(retried, "local_works").includes("idx_local_works_work_id"), "reuse the existing custom-named index");
  assert(indexes(retried, "work_people").includes("idx_work_people_work_id"), "a partial index cannot cover all actors");
  assert.equal(retried.prepare("SELECT type FROM sqlite_schema WHERE name = 'local_files'").get().type, "table", "a repaired retry must create local_files");
  assert.equal(retried.prepare("SELECT type FROM sqlite_schema WHERE name = 'idx_local_files_video_name_size'").get().type, "index", "a repaired retry must complete the final core index");
  retried.exec("INSERT INTO works(id, code) VALUES (1, 'TST-001')");
  const add = retried.prepare("INSERT INTO local_files(work_id, file_id, file_type, file_path, name, size) VALUES (1, ?, ?, ?, ?, ?)");
  add.run("legacy-video", "video", "F:\\Fixture\\TST-001.MP4", "TST-001.MP4", 420);
  add.run("duplicate-video", "video", "f:/fixture/tst-001.mp4", "tst-001.mp4", 420);
  add.run("other-size", "video", "F:/Fixture/other-size/tst-001.mp4", "tst-001.mp4", 421);
  add.run("other-type", "info", "F:/Fixture/other-type/tst-001.mp4", "tst-001.mp4", 420);
  const addLocation = retried.prepare("INSERT INTO local_works(id, local_path) VALUES (?, ?)");
  addLocation.run(1, "F:\\Fixture\\目录\\INTAKE");
  addLocation.run(2, "f:/fixture/目录/intake0");
  retried.prepare(`INSERT INTO local_files(work_id, local_work_id, file_id, file_type, file_path, name)
    VALUES (1, 1, 'owned-file', 'info', ?, 'owned.txt')`).run("F:/Fixture/目录/INTAKE/owned.txt");
  retried.exec("DROP INDEX idx_local_files_normalized_path; DROP INDEX idx_local_files_video_name_size; DROP INDEX idx_local_works_normalized_path;");
  retried.exec(`DROP INDEX fixture_local_work_id;
    DROP INDEX idx_work_people_work_id;
    CREATE INDEX fixture_cast ON work_people(work_id,updated_at);`);
  retried.close();
  assert.equal(closed, 2);

  const upgraded = createCoreDbService(options).getDb();
  try {
    assert(!indexes(upgraded, "work_people").includes("idx_work_people_work_id"), "reuse a composite leading key");
    assert(indexes(upgraded, "local_works").includes("idx_local_works_work_id"));
    for (const table of ["local_works", "work_people"]) {
      const plan = upgraded.prepare(`EXPLAIN QUERY PLAN SELECT rowid FROM ${table} WHERE work_id=?`).all(1);
      assert.match(plan[0].detail, /SEARCH .*INDEX .*\(work_id=\?\)/i);
    }
    verifyIntakeLookupIndexes(upgraded);
    verifyMissingCodeSearchPlan(upgraded);
  }
  finally { upgraded.close(); }
}

function verifyMissingCodeSearchPlan(db) {
  db.exec(`
    INSERT INTO works(id, code_search, code, title, status) VALUES
      (10, 'FIX000', 'FIX-000', 'Legacy uppercase', 'ok'),
      (11, 'fix001', 'FIX-001', 'Missing work', 'ok'),
      (12, 'fix0012', 'FIX-0012', 'Another missing work', 'ok'),
      (13, 'fix002', 'FIX-002', 'Local work', 'ok'),
      (14, 'fix003', 'FIX-003', 'Inactive work', 'pending'),
      (15, CAST('fix00blob' AS BLOB), 'FIX-004', 'Legacy BLOB', 'ok');
    INSERT INTO local_works(work_id, local_path) VALUES (13, 'F:/fixture/local');
    WITH RECURSIVE generated(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM generated WHERE n<9000)
    INSERT INTO works(code_search, code, title, status)
      SELECT printf('wide%05d', n), printf('WIDE-%05d', n), 'Synthetic work', 'ok' FROM generated;
  `);
  const queries = [["FIX-00"], ["ABSENT"], ["WIDE"], ["FIX-001", { exact: true }]];
  const prepare = db.prepare.bind(db);
  const plans = new Map();
  db.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.includes("AS trait_fields_json")) return statement;
    return { all(...params) {
      plans.set(params[0], prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map(row => row.detail).join("\n"));
      return statement.all(...params);
    } };
  };
  function read() {
    const missing = createMissingCodeSearchService({
      dbBoolOrNull: value => value == null ? null : Boolean(value),
      getCoreDb: () => db,
      normalizeWorkCode: String,
      parseJsonTextArray: () => [],
      storedWorkCodeKey: value => value.replaceAll("-", "").toLowerCase()
    });
    return queries.map(params => missing.search(...params));
  }
  try {
    const current = read();
    const narrow = plans.get("fix00%");
    assert.match(narrow, /SEARCH w USING INDEX idx_works_status_code_search_nocase \(status=\? AND code_search>\? AND code_search<\?\)/);
    assert.doesNotMatch(plans.get("wide%"), /TEMP B-TREE FOR ORDER BY/, "broad prefixes must retain the streaming order");
    assert.deepEqual(current[0].map(({ id }) => id), ["11", "12"]);
    assert.equal(current[1].length, 0);
    assert.equal(current[2].length, 9000);
    assert.equal(current[3][0].indexedCode, "FIX-001");
    db.exec("DROP INDEX idx_works_status_code_search_nocase");
    assert.deepEqual(read(), current, "the index and ordered fallback must preserve the full DTOs on an older schema");
  } finally {
    db.prepare = prepare;
  }
}

function verifyIntakeLookupIndexes(db) {
  const normalizedPath = "SELECT 1 FROM local_files WHERE lower(replace(file_path,char(92),'/'))=lower(?) LIMIT 1";
  const duplicatePaths = "SELECT id FROM local_files WHERE lower(replace(file_path,char(92),'/'))=lower(?)";
  const videoByName = "SELECT file_path FROM local_files WHERE file_type='video' AND name=? COLLATE NOCASE AND size=?";
  const targetPath = "f:/FIXTURE/tst-001.mp4";
  const explain = (query, ...params) => db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...params).map(row => row.detail).join("\n");
  assert.match(explain(normalizedPath, targetPath), /SEARCH.*idx_local_files_normalized_path/);
  assert.match(explain(duplicatePaths, targetPath), /SEARCH.*idx_local_files_normalized_path/);
  assert.match(explain(videoByName, "TsT-001.Mp4", 420), /SEARCH.*idx_local_files_video_name_size/);
  assert.throws(() => assertUnindexed(db, "f:\\FIXTURE\\tst-001.mp4"), /文件已被馆藏索引引用/);
  assert.doesNotThrow(() => assertUnindexed(db, "F:/Incoming/TST-001.MP4"));
  assert.equal(db.prepare(duplicatePaths).all(targetPath).length, 2, "ambiguous file ownership must remain visible");
  assert.deepEqual(db.prepare(videoByName).all("TsT-001.Mp4", 420).map(row => row.file_path).sort(),
    ["F:\\Fixture\\TST-001.MP4", "f:/fixture/tst-001.mp4"].sort());

  const plans = [];
  const tracedDb = { prepare: (query) => ({
    get(...params) {
      plans.push(explain(query, ...params));
      return db.prepare(query).get(...params);
    }
  }) };
  assert.doesNotThrow(() => assertPackageUnindexed(tracedDb, "f:/fixture/目录/intake", 1));
  assert.equal(plans.length, 2);
  for (const [plan, table] of [[plans[0], "local_files"], [plans[1], "local_works"]]) {
    const index = `idx_${table}_normalized_path`;
    assert.match(plan, new RegExp(`SEARCH.*${index}.*<expr>=`));
    assert.match(plan, new RegExp(`SEARCH.*${index}.*<expr>>.*<expr><`));
    assert.doesNotMatch(plan, new RegExp(`SCAN ${table}`));
  }
  assert.throws(() => assertPackageUnindexed(db, "F:/Fixture/目录/Intake0"), /目录包含已入库文件/);
  assert.throws(() => assertPackageUnindexed(db, "F:/Fixture/目录", 2), /馆藏目录与其他作品共用/);
  assert.throws(() => assertPackageUnindexed(db, "F:/Fixture", 1), /馆藏目录与其他作品共用/);

  const utf16 = new DatabaseSync(":memory:");
  try {
    utf16.exec(`PRAGMA encoding='UTF-16le';
      CREATE TABLE local_files(file_path TEXT, local_work_id INTEGER);
      CREATE TABLE local_works(id INTEGER PRIMARY KEY, local_path TEXT);
      INSERT INTO local_works(local_path) VALUES ('f:/fixture/intakeį');`);
    assert.doesNotThrow(() => assertPackageUnindexed(utf16, "F:/Fixture/Intake"), "a UTF-16 range candidate outside the folder must be ignored");
    utf16.exec("INSERT INTO local_works(local_path) VALUES ('f:/fixture/intake/目录')");
    assert.throws(() => assertPackageUnindexed(utf16, "F:/Fixture/Intake"), /目录包含已入库文件/);
  } finally { utf16.close(); }
}

function verifyManualAvatarRollback(directory) {
  const corePath = path.join(directory, "avatar-core.sqlite");
  const imagePath = path.join(directory, "avatar-images.sqlite");
  const db = new DatabaseSync(corePath);
  try {
    attachCoreImageStore(db, { dbPath: imagePath });
    db.exec(`
      INSERT INTO fanhao_images.images (
        id, owner_type, owner_id, kind, source_type, mime, image_blob, byte_size,
        source, legacy_table, legacy_key, created_at, updated_at
      ) VALUES (
        7, 'person', 42, 'avatar', 'local', 'image/jpeg', X'010203', 3,
        'manual_upload', 'manual_person_avatar', 'old-avatar', '2026-08-11T00:00:00Z', '2026-08-11T00:00:00Z'
      );
      CREATE TRIGGER fanhao_images.fail_new_manual_avatar
      BEFORE INSERT ON images
      WHEN NEW.legacy_key = 'new-avatar'
      BEGIN
        SELECT RAISE(ABORT, 'forced avatar insert failure');
      END;
      CREATE TABLE main.images (
        id INTEGER PRIMARY KEY,
        owner_type TEXT,
        owner_id INTEGER,
        kind TEXT,
        source TEXT
      );
      INSERT INTO main.images VALUES (99, 'person', 42, 'avatar', 'manual_upload');
    `);
    assert.equal(readTableStampRow(db, "images").row_count, 1);
    assert.equal(readTableStampRow(db, "work_covers").row_count, 1);
    assert.equal(readTableStampRow(db, "local_image_cache").row_count, 0);
    assert.equal(readTableStampRow(db, "remote_image_cache").row_count, 0);

    let invalidations = 0;
    const service = createManualCoverStateService({
      getCoreDb: () => db,
      invalidateActorProfiles: () => {
        invalidations += 1;
      }
    });
    assert.throws(
      () => service.replaceManualPersonAvatar(42, {
        sourceType: "local",
        localPath: "",
        remoteUrl: "",
        mime: "image/png",
        blob: Buffer.from([9, 8, 7]),
        byteSize: 3,
        source: "manual_upload",
        legacyKey: "new-avatar",
        now: "2026-08-11T01:00:00Z"
      }),
      /forced avatar insert failure/
    );

    const oldAvatar = db.prepare(`
      SELECT id, hex(image_blob) AS blob, source, legacy_key
      FROM fanhao_images.images
      WHERE owner_type = 'person' AND owner_id = 42
    `).get();
    assert.deepEqual({ ...oldAvatar }, {
      id: 7,
      blob: "010203",
      source: "manual_upload",
      legacy_key: "old-avatar"
    });
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM fanhao_images.images WHERE owner_type = 'person' AND owner_id = 42").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM fanhao_images.images WHERE legacy_key = 'new-avatar'").get().count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM main.images WHERE id = 99").get().count, 1);
    assert.equal(invalidations, 0, "a rolled-back replacement must not invalidate committed profile state");
  } finally {
    db.close();
  }
}
