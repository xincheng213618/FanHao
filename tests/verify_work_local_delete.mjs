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
  function register(id, target) {
    db.prepare("INSERT INTO works(id) VALUES (?)").run(id);
    local.run(id, id, target);
  }
  const personDir = path.join(root, "empty-person");
  fs.mkdirSync(personDir);
  const absent = path.join(personDir, "already-removed");
  register(17, absent);
  db.exec(`CREATE TRIGGER reject_missing BEFORE DELETE ON local_works ${fault}`);
  assert.throws(() => service.deleteWorkLocalFiles("17"), /fixture failure/);
  assert(fs.existsSync(personDir), "a failed transaction must not prune the parent");
  db.exec("DROP TRIGGER reject_missing");
  const stale = service.deletePersonLocalFiles("fixture", { workIds: ["17"] });
  assert.deepEqual(stale.deleted[0].missingPaths, [path.relative(root, absent)]);
  assert(!fs.existsSync(personDir), "an already missing work must still prune its empty parent");
  assert.deepEqual(stale.emptyRemovedPaths, [path.basename(personDir)]);

  const nestedRoot = path.join(root, "another-library");
  fs.mkdirSync(nestedRoot);
  const nestedFile = path.join(nestedRoot, "only.mp4");
  fs.writeFileSync(nestedFile, "test");
  register(18, nestedFile);
  const nestedService = mutations(db, root, { libraryOpenRoots: () => [root, nestedRoot] });
  nestedService.deleteWorkLocalFiles("18");
  assert.deepEqual(fs.readdirSync(nestedRoot), [], "a configured root inside another library must survive");

  const siblings = path.join(root, "preserve-person");
  fs.mkdirSync(siblings);
  fs.writeFileSync(path.join(siblings, ".keep"), "unrelated");
  fs.mkdirSync(path.join(siblings, "unrelated"));
  register(19, path.join(siblings, "absent"));
  service.deleteWorkLocalFiles("19");
  assert.deepEqual(fs.readdirSync(siblings).sort(), [".keep", "unrelated"]);

  const asyncParent = path.join(root, "batch-person");
  for (const id of [20, 21]) {
    const target = path.join(asyncParent, "work-" + id);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "only.mp4"), "fixture");
    register(id, target);
  }
  const deleted = service.deletePersonLocalFiles("fixture", { workIds: ["20", "21"] });
  assert.equal(deleted.deletedCount, 2);
  for (let i = 0; i < 200 && fs.existsSync(asyncParent); i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert(!fs.existsSync(asyncParent), "the last completed directory cleanup must remove the empty person folder");
  assert.deepEqual(pending(), []);
  // Model a share that briefly holds its last child open or serves a stale
  // directory listing. Only the temporary fixture directories are affected.
  const [busy, replaced, refilled, cached] = ["busy", "replaced", "refilled", "cached"].map(name => path.join(root, name));
  const delays = new Map([[busy, "EBUSY"], [replaced, "EPERM"], [refilled, "ENOTEMPTY"]]);
  const { rmdirSync, readdirSync } = fs;
  try {
    fs.rmdirSync = (dir, ...args) => {
      const code = delays.get(dir);
      if (!code) return rmdirSync(dir, ...args);
      delays.delete(dir);
      throw Object.assign(new Error("temporary fixture lock"), { code });
    };
    fs.readdirSync = (dir, ...args) => dir === cached ? ["old-name.mp4"] : readdirSync(dir, ...args);
    for (const [index, dir] of [busy, replaced, refilled, cached].entries()) {
      fs.mkdirSync(dir);
      const file = path.join(dir, "last.mp4");
      fs.writeFileSync(file, "fixture");
      register(22 + index, file);
      service.deleteWorkLocalFiles(String(22 + index));
    }
  } finally {
    fs.rmdirSync = rmdirSync;
    fs.readdirSync = readdirSync;
  }
  assert.equal(delays.size, 0);
  assert(!fs.existsSync(cached), "a stale listing must not suppress atomic empty-directory removal");
  assert(fs.existsSync(busy));
  fs.rmdirSync(replaced);
  fs.mkdirSync(replaced);
  fs.writeFileSync(path.join(refilled, "new.txt"), "keep");
  for (let i = 0; i < 100 && fs.existsSync(busy); i++) await new Promise(resolve => setTimeout(resolve, 25));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert(!fs.existsSync(busy), "a transient lock must be retried after commit");
  assert(fs.existsSync(replaced), "a retry must leave a different directory at the old path alone");
  assert.equal(read(path.join(refilled, "new.txt")), "keep");

  // After a batch on an SMB share both rmdir and the directory listing can
  // still report the last staged folder, even after rm has resolved.
  const delayedParent = path.join(root, "delayed-person");
  const delayedWork = path.join(delayedParent, "work");
  fs.mkdirSync(delayedWork, { recursive: true });
  fs.writeFileSync(path.join(delayedWork, "part.mp4"), "fixture");
  register(27, delayedWork);
  let attempts = 0;
  try {
    fs.rmdirSync = (dir, ...args) => {
      if (dir === delayedParent && ++attempts <= 2) {
        throw Object.assign(new Error("share still busy"), { code: "ENOTEMPTY" });
      }
      return rmdirSync(dir, ...args);
    };
    fs.readdirSync = (dir, ...args) => dir === delayedParent ? [".fanhao-delete-stale"] : readdirSync(dir, ...args);
    const batch = service.deletePersonLocalFiles("fixture", { workIds: ["27"] });
    assert.equal(batch.deletedCount, 1);
    for (let i = 0; i < 140 && fs.existsSync(delayedParent); i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert(!fs.existsSync(delayedParent), "a stale nonempty listing must not cancel retries after asynchronous deletion");
    assert.equal(attempts, 3);
  } finally {
    fs.rmdirSync = rmdirSync;
    fs.readdirSync = readdirSync;
  }

  const redirected = path.join(root, "redirected"), actual = path.join(root, "actual");
  fs.mkdirSync(path.join(actual, "empty"), { recursive: true });
  fs.symlinkSync(actual, redirected, process.platform === "win32" ? "junction" : "dir");
  try {
    register(26, path.join(redirected, "empty", "missing.mp4"));
    service.deleteWorkLocalFiles("26");
    assert(fs.existsSync(path.join(actual, "empty")), "parent cleanup must not follow a redirected ancestor");
  } finally {
    fs.unlinkSync(redirected);
  }
  assert.deepEqual(pending(), []);
  console.log("work-local-delete: rollback, ownership, interruption, empty parents, stale paths and safe retries passed");
} finally {
  db.close();
  fixture.cleanup();
}
