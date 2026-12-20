import assert from "node:assert/strict";
import { mangaCollectorSchema } from "./fixtures/manga-collector-schema.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { createMangaDatabaseReader } from "../src/modules/photos/server/manga-database.js";

const schema = mangaCollectorSchema();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-manga-comic-statements-"));
const files = new Set(), handles = new Set(), statementSql = new WeakMap();
const originals = { prepare: DatabaseSync.prototype.prepare, get: StatementSync.prototype.get };
const comicSql = "SELECT * FROM manga_comics WHERE cache_key = ?";
const pointQueries = new Map([
  ["SELECT * FROM manga_chapters WHERE cache_key = ? AND chapter_index = ?", "chapter"],
  ["SELECT * FROM manga_images WHERE cache_key = ? AND chapter_index = ? AND image_index = ?", "image"]
]);
let opening = null, fault = null;
DatabaseSync.prototype.prepare = function (sql, ...args) {
  handles.add(this); if (opening) opening.db = this;
  if (sql === comicSql) {
    if (fault?.db === this && !fault.point && fault.phase === "prepare") { fault.reached = true; throw fault.error; }
  }
  const point = pointQueries.get(sql);
  if (point) {
    if (fault?.db === this && fault.point === point && fault.phase === "prepare") { fault.reached = true; throw fault.error; }
  }
  const statement = originals.prepare.call(this, sql, ...args); statementSql.set(statement, { db: this, sql }); return statement;
};
StatementSync.prototype.get = function (...args) {
  const owner = statementSql.get(this);
  if (owner?.sql === comicSql) {
    if (fault?.db === owner.db && !fault.point && fault.phase === "get") { fault.reached = true; throw fault.error; }
  }
  const point = pointQueries.get(owner?.sql);
  if (point) {
    if (fault?.db === owner.db && fault.point === point && fault.phase === "get") { fault.reached = true; throw fault.error; }
  }
  return originals.get.apply(this, args);
};
function database(name, legacy = false) {
  const file = path.join(root, name + ".sqlite"); files.add(file);
  const writer = new DatabaseSync(file); handles.add(writer);
  writer.exec("PRAGMA journal_mode=WAL");
  writer.exec(legacy ? schema.replace("cache_key TEXT PRIMARY KEY", "cache_key TEXT COLLATE NOCASE") : schema);
  // Older databases may lack the parent's unique constraint. Keep their rows
  // readable without requiring the current collector's child FK to be valid.
  if (legacy) writer.exec("PRAGMA foreign_keys=OFF");
  return { file, writer };
}
function add(db, key, title) {
  db.prepare("INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url) VALUES(?,?,'synthetic',?,?)")
    .run(key, "synthetic", title, "https://synthetic.invalid/" + title);
}
function owner(file) {
  const result = { reader: createMangaDatabaseReader({ dbPath: file }), db: null, file };
  opening = result;
  try { assert(result.reader.lookupStamp()); } finally { opening = null; }
  assert(result.db); return result;
}
function addPoints(db, title, imagePath) {
  db.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title) VALUES('key',1,?)").run(title);
  db.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES('key',1,1,?)").run(imagePath);
}
function verifyImagePoints() {
  const fixture = database("chapter-image-points"); add(fixture.writer, "key", "point fixture");
  addPoints(fixture.writer, "Chapter", "image.png");
  const readers = owner(fixture.file);
  assert(readers.reader.chapter("key", 1));
  assert(readers.reader.image("key", 1, 1));
  fixture.writer.exec("UPDATE manga_chapters SET title = 'Fresh Chapter'; UPDATE manga_images SET local_path='fresh.png'");
  assert.equal(readers.reader.chapter("key", 1).title, "Fresh Chapter");
  const image = readers.reader.image("key", 1, 1);
  assert.equal(image.local_path, "fresh.png");
  image.local_path = "caller edit";
  assert.equal(readers.reader.image("key", 1, 1).local_path, "fresh.png");
  fixture.writer.exec("ALTER TABLE manga_images ADD COLUMN extra TEXT DEFAULT 'new column'");
  assert.equal(readers.reader.image("key", 1, 1).extra, "new column");
  fixture.writer.exec("UPDATE manga_images SET bytes=9223372036854775807");
  assert.equal(readers.reader.image("key", 1, 1), null);
  fixture.writer.exec("UPDATE manga_images SET bytes=24");
  assert.equal(readers.reader.image("key", 1, 1).bytes, 24);

  for (const [point, args, other, otherArgs] of [
    ["chapter", ["key", 1], "image", ["key", 1, 1]], ["image", ["key", 1, 1], "chapter", ["key", 1]]
  ]) {
    for (const phase of ["get", "prepare"]) {
      fault = { db: readers.db, point, phase, reached: false, error: new Error(`fixture ${point} ${phase} failure`) };
      assert.equal(readers.reader[point](...args), null);
      assert(fault.reached); fault = null;
    }
    assert(readers.reader[point](...args));
    assert(readers.reader[other](...otherArgs));
  }
}
try {
  const large = database("scale");
  for (let index = 0; index < 200; index++) add(large.writer, "key-" + index, "title-" + index);
  const scale = owner(large.file);
  const first = scale.reader.comic("key-0"), second = scale.reader.comic("key-0");
  assert.notStrictEqual(first, second, "reuse the statement, never its returned row object");
  first.title = "caller mutation"; assert.equal(scale.reader.comic("key-0").title, "title-0");
  large.writer.prepare("UPDATE manga_comics SET title='WAL published' WHERE cache_key='key-0'").run();
  assert.equal(scale.reader.comic("key-0").title, "WAL published", "each execution sees external WAL commits");
  large.writer.exec("ALTER TABLE manga_comics ADD COLUMN fixture_extra TEXT DEFAULT 'new column'");
  assert.equal(scale.reader.comic("key-0").fixture_extra, "new column", "SELECT * recompiles after external schema publication");
  large.writer.exec("ALTER TABLE manga_comics RENAME COLUMN title TO original_title");
  assert.equal(scale.reader.comic("key-0").original_title, "WAL published");
  large.writer.exec("ALTER TABLE manga_comics RENAME COLUMN original_title TO title");
  large.writer.exec("UPDATE manga_comics SET image_count=9223372036854775807 WHERE cache_key='key-0'");
  assert.equal(scale.reader.comic("key-0"), null, "native unsafe integer decoding keeps the established fallback");
  large.writer.exec("UPDATE manga_comics SET image_count=1 WHERE cache_key='key-0'");
  assert(scale.reader.comic("key-0"));

  for (const phase of ["prepare", "get"]) {
    const native = database("failure-" + phase); add(native.writer, "key", "recoverable");
    native.writer.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title) VALUES('key',1,'chapter')").run();
    native.writer.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES('key',1,1,'synthetic.png')").run();
        const reader = owner(native.file);
    assert(reader.reader.firstImage("key"));
    if (phase === "get") assert(reader.reader.comic("key"));
    const error = Object.assign(new Error("controlled comic " + phase), { code: "SQLITE_BUSY" });
    fault = { db: reader.db, phase, error, reached: false };
    assert.equal(reader.reader.comic("key"), null); assert(fault.reached); fault = null;
    assert.equal(reader.reader.comic("key").title, "recoverable");
    assert(reader.reader.firstImage("key"));
  }
  large.writer.exec("DROP TABLE manga_comics");
  assert.equal(scale.reader.comic("key-0"), null, "a cached statement cannot return rows from a dropped table");
  large.writer.exec(schema); add(large.writer, "key-0", "restored table");
  assert.equal(scale.reader.comic("key-0").title, "restored table");

  const duplicate = database("legacy-duplicates", true); add(duplicate.writer, "Key", "first"); add(duplicate.writer, "key", "second");
  const legacy = owner(duplicate.file);
  assert.equal(legacy.reader.comic("KEY").title, "first", "preserve the original SQL comparison and legacy first-row behavior");
  duplicate.writer.prepare("DELETE FROM manga_comics WHERE title='first'").run();
  assert.equal(legacy.reader.comic("KEY").title, "second");

  const original = database("replacement"); add(original.writer, "key", "before replacement");
  addPoints(original.writer, "before chapter", "before.png");
  original.writer.close();
  const fixed = new Date("2026-01-01T00:00:00.000Z"); fs.utimesSync(original.file, fixed, fixed);
  const replacement = database("next-file"); add(replacement.writer, "key", "after replacement");
  addPoints(replacement.writer, "after chapter", "after.png"); replacement.writer.close();
  fs.utimesSync(replacement.file, fixed, fixed);
  const replacing = owner(original.file); replacing.reader.comic("key");
  assert.equal(replacing.reader.chapter("key", 1).title, "before chapter");
  assert.equal(replacing.reader.image("key", 1, 1).local_path, "before.png");
  const oldIdentity = fs.statSync(original.file, { bigint: true });
  // Windows cannot rename SQLite's live handles. Close only captured fixture
  // connections; keep the owners and their prepared statement fields intact.
  replacing.db.close();
  const retired = path.join(root, "retired.sqlite"); files.add(retired);
  for (const file of [retired, original.file, replacement.file]) assert.equal(path.dirname(path.resolve(file)), path.resolve(root));
  fs.renameSync(original.file, retired); fs.renameSync(replacement.file, original.file);
  const newIdentity = fs.statSync(original.file, { bigint: true });
  assert.equal(newIdentity.mtimeNs, oldIdentity.mtimeNs); assert.notEqual(newIdentity.ino, oldIdentity.ino);
  assert.equal(replacing.reader.comic("key").title, "after replacement", "a new file uses a new connection and statement");
  assert.equal(replacing.reader.chapter("key", 1).title, "after chapter");
  assert.equal(replacing.reader.image("key", 1, 1).local_path, "after.png");
  const missing = database("disappearing"); add(missing.writer, "key", "returns later"); missing.writer.close();
  const missingReaders = owner(missing.file); missingReaders.reader.comic("key");
  missingReaders.db.close();
  const away = path.join(root, "away.sqlite"); files.add(away);
  for (const file of [missing.file, away]) assert.equal(path.dirname(path.resolve(file)), path.resolve(root));
  fs.renameSync(missing.file, away); assert.equal(missingReaders.reader.comic("key"), null);
  fs.renameSync(away, missing.file); assert.equal(missingReaders.reader.comic("key").title, "returns later");
    verifyImagePoints();
  console.log("PASS manga comic and image point reads, WAL, failure recovery and replacement");
} finally {
  fault = null; opening = null;
  DatabaseSync.prototype.prepare = originals.prepare; StatementSync.prototype.get = originals.get;
  for (const db of handles) try { db.close(); } catch {}
  assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
  for (const file of files) for (const suffix of ["", "-wal", "-shm"]) {
    const owned = path.resolve(file + suffix); assert.equal(path.dirname(owned), path.resolve(root));
    if (fs.existsSync(owned)) fs.unlinkSync(owned);
  }
  fs.rmdirSync(root);
}
