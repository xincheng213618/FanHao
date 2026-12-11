import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createWorkLocalMutationService } from "../src/modules/fanhao/server/works/work-local-mutation-service.js";
import { ensureRealPathWithinRoots } from "../src/platform/server/library-path-safety.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

function mutations(db, root) {
  return createWorkLocalMutationService({
    getCoreDb: () => db, hasCoreDb: () => true, libraryOpenRoots: () => [root],
    ensureLibraryDirectoryPath: value => ensureRealPathWithinRoots(value, [root]),
    pathWithinRoot: (file, folder) => file.startsWith(folder + path.sep),
    relativeFromRoot: value => path.relative(root, value),
    resolveLibraryWorkByPublicId: id => ({ id }), publicWork: work => work,
    invalidateWorkCodeIndex() {}, resetWorkSearch() {}, invalidateTableStamp() {},
    reconcileDeletedLocalWorks() {}, uniqueTextArray: values => [...new Set(values)]
  });
}

// Terminate after rename but before SQLite commit, without modifying production code.
if (process.argv[2] === "--interrupt") {
  const root = process.argv[3];
  const db = new DatabaseSync(path.join(root, "fixture.sqlite"), { readOnly: false });
  db.function("interrupt", () => process.exit(37));
  db.exec("CREATE TEMP TRIGGER interrupt_delete BEFORE DELETE ON local_works BEGIN SELECT interrupt(); END");
  mutations(db, root).deleteWorkLocalFiles("1");
  assert.fail("expected interruption before commit");
}

const fixture = createVerifiedTempDir("fanhao-work-delete-");
const root = fixture.tempDir;
const db = new DatabaseSync(path.join(root, "fixture.sqlite"));
try {
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE works (id INTEGER PRIMARY KEY, updated_at TEXT);
    CREATE TABLE local_works (id INTEGER PRIMARY KEY,work_id INTEGER,local_path TEXT);
    CREATE TABLE local_files (id INTEGER PRIMARY KEY,work_id INTEGER,local_work_id INTEGER,file_path TEXT);
    INSERT INTO works(id) VALUES (1),(2),(3),(4);`);
  const folder = path.join(root, "shared");
  fs.mkdirSync(folder);
  const single = path.join(root, "single.mp4");
  const first = path.join(folder, "first.mp4");
  const second = path.join(folder, "second.mp4");
  const shared = path.join(folder, "shared.jpg");
  const exclusive = path.join(root, "exclusive");
  fs.mkdirSync(exclusive);
  for (const file of [first, second, single, shared, path.join(exclusive, "only.mp4")]) fs.writeFileSync(file, path.basename(file));
  const local = db.prepare("INSERT INTO local_works VALUES (?,?,?)");
  local.run(1, 1, single);
  local.run(2, 2, folder);
  local.run(3, 3, folder);
  local.run(4, 4, exclusive);
  const add = db.prepare("INSERT INTO local_files VALUES (NULL,?,?,?)");
  for (const file of [first, second, shared]) add.run(2, 2, file);
  add.run(3, 3, shared);
  add.run(1, 1, single);
  const service = mutations(db, root);
  const pending = () => db.prepare("SELECT * FROM work_delete_journal").all();
  const read = file => fs.readFileSync(file, "utf8");
  const fault = `BEGIN SELECT RAISE(ABORT,'fixture failure'); END`;
  db.exec(`CREATE TRIGGER reject_delete BEFORE DELETE ON local_works ${fault}`);
  for (const id of ["1", "2", "4"]) {
    assert.throws(() => service.deleteWorkLocalFiles(id), /fixture failure/);
    assert.equal(db.isTransaction, false);
    assert.deepEqual(pending(), []);
    assert.equal(db.prepare("SELECT count(*) n FROM local_works").get().n, 4);
    assert.equal(db.prepare("SELECT count(*) n FROM local_files").get().n, 5);
    for (const file of [first, second, single, shared, path.join(exclusive, "only.mp4")]) assert.equal(read(file), path.basename(file));
  }
  db.exec(`DROP TRIGGER reject_delete;
    CREATE TRIGGER reject_next BEFORE UPDATE ON work_delete_journal WHEN old.source LIKE '%second.mp4' ${fault}`);
  assert.throws(() => service.deleteWorkLocalFiles("2"), /fixture failure/);
  assert.equal(read(first), "first.mp4");
  assert.equal(read(second), "second.mp4");
  assert.deepEqual(pending(), []);
  db.exec("DROP TRIGGER reject_next");
  service.deleteWorkLocalFiles("2");
  assert(!fs.existsSync(first) && !fs.existsSync(second));
  assert.equal(read(shared), "shared.jpg");

  const interrupt = () => {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--interrupt", root],
      { encoding: "utf8", timeout: 20000, windowsHide: true });
    assert.equal(child.status, 37, child.stderr);
    assert(!fs.existsSync(single));
    assert.equal(pending().length, 1);
    assert.equal(pending()[0].committed, 0);
    return path.join(root, ".fanhao-delete-" + pending()[0].id);
  };
  const staged = interrupt();
  fs.writeFileSync(single, "replacement");
  const reopened = mutations(db, root);
  reopened.recoverLocalDeletes();
  assert.equal(read(single), "replacement");
  assert.equal(read(staged), "single.mp4");
  assert.throws(() => reopened.deleteWorkLocalFiles("1"), /待恢复/);
  fs.unlinkSync(single);
  reopened.recoverLocalDeletes();
  reopened.recoverLocalDeletes();
  assert.equal(read(single), "single.mp4");
  assert.deepEqual(pending(), []);

  const committed = interrupt();
  db.exec(`BEGIN IMMEDIATE;
    DELETE FROM local_files WHERE work_id=1;
    DELETE FROM local_works WHERE work_id=1;
    UPDATE work_delete_journal SET committed=1;
    COMMIT;`);
  fs.writeFileSync(single, "new file");
  reopened.recoverLocalDeletes();
  assert(!fs.existsSync(committed));
  assert.equal(read(single), "new file");
  assert.deepEqual(pending(), []);
  console.log("work-local-delete: transaction rollback, shared ownership, interruption, replacement and committed cleanup passed");
} finally {
  db.close();
  fixture.cleanup();
}
