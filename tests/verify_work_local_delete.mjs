import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { ensureLocalPathIndexes, localPathLookup } from "../src/modules/fanhao/server/library/core-db-service.js";
import { createWorkLocalMutationService } from "../src/modules/fanhao/server/works/work-local-mutation-service.js";
import { ensureRealPathWithinRoots } from "../src/platform/server/library-path-safety.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

function mutations(db, root, overrides = {}) {
  return createWorkLocalMutationService({
    getCoreDb: () => db, hasCoreDb: () => true, libraryOpenRoots: () => [root],
    ensureLibraryDirectoryPath: value => ensureRealPathWithinRoots(value, [root]),
    pathWithinRoot: (file, folder) => file.startsWith(folder + path.sep),
    relativeFromRoot: value => path.relative(root, value),
    resolveLibraryWorkByPublicId: id => ({ id }), publicWork: work => work,
    invalidateWorkCodeIndex() {}, resetWorkSearch() {}, invalidateTableStamp() {},
    resolveLibraryPersonByPublicId: () => ({ id: "fixture" }), getWorkById: id => ({ id }),
    reconcileDeletedLocalWorks() {}, uniqueTextArray: values => [...new Set(values)],
    ...overrides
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

  // Migrate existing rows after exercising the same service without optional indexes.
  ensureLocalPathIndexes(db);
  ensureLocalPathIndexes(db);
  const irregular = db.prepare(`SELECT (${localPathLookup("local_path").irregular}) AS value FROM (SELECT ? AS local_path)`);
  assert.equal(irregular.get("//server/资料/Shared").value, 0);
  assert.equal(irregular.get("//server/资料/other/../Shared").value, 1);
  const protectedFiles = [];
  const selected = [];
  function sharedDirectory(id, name, otherPath) {
    const parent = path.join(root, name);
    const child = path.join(parent, "child");
    fs.mkdirSync(child, { recursive: true });
    const keep = path.join(child, "keep.txt");
    const remove = path.join(parent, "selected.txt");
    fs.writeFileSync(keep, "preserve");
    fs.writeFileSync(remove, "selected");
    db.prepare("INSERT INTO works(id) VALUES (?),(?)").run(id, id + 1);
    local.run(id, id, parent);
    add.run(id, id, remove);
    otherPath({ parent, child, keep, owner: id + 1 });
    selected.push(String(id));
    protectedFiles.push({ keep, remove });
  }
  sharedDirectory(5, "shared-alias", ({ parent, owner }) => local.run(owner, owner, parent + path.sep + "."));
  sharedDirectory(7, "nested", ({ child, owner }) => local.run(owner, owner, child));
  sharedDirectory(9, "Ä-目录", ({ parent, owner }) => local.run(owner, owner, parent.replace("Ä", "ä")));
  sharedDirectory(11, "files-only", ({ keep, owner }) => {
    const alias = root + "/other/../files-only//child/./keep.txt";
    add.run(owner, null, alias);
    add.run(11, 11, keep);
  });
  const batch = service.deletePersonLocalFiles("fixture", { workIds: selected });
  assert.deepEqual(batch.failed, []);
  assert.equal(batch.deletedCount, selected.length);

  // The first transaction has already indexed both targets when a second
  // connection registers a new owner for the later directory.
  sharedDirectory(13, "first-in-batch", ({ parent, owner }) => local.run(owner, owner, parent));
  sharedDirectory(15, "late-claim", () => {});
  const concurrent = new DatabaseSync(path.join(root, "fixture.sqlite"));
  try {
    const changing = mutations(db, root, {
      resolveLibraryWorkByPublicId(id) {
        if (id === "15") concurrent.prepare("INSERT INTO local_works VALUES (16, 16, ?)").run(path.join(root, "late-claim"));
        return { id };
      }
    });
    const result = changing.deletePersonLocalFiles("fixture", { workIds: ["13", "15"] });
    assert.deepEqual(result.failed, []);
    assert.equal(result.deletedCount, 2);
  } finally {
    concurrent.close();
  }
  for (const { keep, remove } of protectedFiles) {
    assert.equal(read(keep), "preserve");
    assert(!fs.existsSync(remove));
  }
  assert.deepEqual(pending(), []);
  console.log("work-local-delete: rollback, shared and nested ownership, alias paths, interruption and committed cleanup passed");
} finally {
  db.close();
  fixture.cleanup();
}
