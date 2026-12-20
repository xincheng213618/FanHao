import assert from "node:assert/strict";
import { mangaCollectorSchema } from "./fixtures/manga-collector-schema.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { createMangaService } from "../src/modules/photos/server/manga-service.js";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-manga-summary-reads-"));
const dbPath = path.join(root, "private.sqlite"), directories = [], handles = new Set();
const saved = { prepare: DatabaseSync.prototype.prepare, get: StatementSync.prototype.get,
  all: StatementSync.prototype.all };
const statements = new WeakMap();
let afterComic = null, afterBatch = null, fault = null;
DatabaseSync.prototype.prepare = function (sql, ...args) {
  handles.add(this);
  const statement = saved.prepare.call(this, sql, ...args);
  statements.set(statement, { sql, db: this }); return statement;
};
for (const method of ["get", "all"]) StatementSync.prototype[method] = function (...args) {
  const { sql = "", db } = statements.get(this) || {};
  const kind = sql.includes("__summary_ordinal") ? "batch" : sql.includes("__first_image_eligible") ? "coverBatch"
    : sql.includes("FROM manga_comics WHERE cache_key") ? "comic"
    : sql.includes("FROM manga_images WHERE cache_key") ? "cover" : "other";
  if (fault?.kind === kind) { if (fault.remaining-- > 0) throw new Error("controlled " + kind + " read failure"); }
  const result = saved[method].call(this, ...args);
  if (kind === "comic" && afterComic) { const action = afterComic; afterComic = null; action.run(result, db); }
  if (kind === "batch" && afterBatch) { const action = afterBatch; afterBatch = null; action(); }
  return result;
};
let writer;
try {
  writer = new DatabaseSync(dbPath); handles.add(writer);
  const schema = mangaCollectorSchema();
  writer.exec("PRAGMA journal_mode=WAL"); writer.exec(schema);
  writer.exec("BEGIN");
  for (let index = 0; index < 1000; index++) addBook(index);
  writer.exec("COMMIT");

  const current = service(createMangaService), directory = directories[0];
  verifyBatchedSummary(current, directory);
  verifyCoverSelection(current, directory);
  verifyFreshFacts(current, directory);
  verifyJsonFallback(current, directory);
  verifyDuplicateKeys(current, directory);
    console.log("PASS manga summary WAL snapshots, cover fallbacks and legacy keys");
} finally {
  afterComic = null; afterBatch = null; fault = null;
  DatabaseSync.prototype.prepare = saved.prepare; StatementSync.prototype.get = saved.get; StatementSync.prototype.all = saved.all;
  for (const database of handles) try { database.close(); } catch {}
  assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
  for (const directory of directories) {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(root));
    for (const name of ["catalog.json", "catalog.html", "manifest.json"]) fs.unlinkSync(path.join(directory, name));
    fs.rmdirSync(directory);
  }
  for (const suffix of ["", "-wal", "-shm"]) { const file = dbPath + suffix; if (fs.existsSync(file)) fs.unlinkSync(file); }
  fs.rmdirSync(root);
}

function addBook(index) {
  const directory = path.join(root, "smtt6_cache_" + String(index).padStart(5, "0"));
  fs.mkdirSync(directory); directories.push(directory);
  fs.writeFileSync(path.join(directory, "catalog.json"), JSON.stringify({ title: "Catalog " + index, author: "Catalog author", url: `https://synthetic.invalid/book/${index}` }));
  fs.writeFileSync(path.join(directory, "catalog.html"), '<div class="sp-book-tags"><a>韩漫</a></div>');
  fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({ chapters: [{ index: 1, status: "done", images: [{ index: 1, local_path: "synthetic.png", status: "downloaded" }] }] }));
  writer.prepare("INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url,chapter_count,done_chapter_count,image_count,downloaded_count,author,updated_at) VALUES(?,?,'smtt6',?,?,1,1,1,1,'DB author','2026-01-01')")
    .run(directory, path.basename(directory), "DB " + index, `https://synthetic.invalid/book/${index}`);
  writer.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title) VALUES(?,1,'Synthetic chapter')").run(directory);
  writer.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES(?,1,1,'synthetic.png')").run(directory);
}
function service(create) {
  return create({ root, databasePath: dbPath, mimeTypes: {}, normalizeExt: path.extname,
    safeStat(file) { try { return fs.statSync(file); } catch { return null; } }, spawnProcess() { assert.fail("no collector in fixture"); } });
}
function verifyBatchedSummary(current, directory) {
  const findBook = comics => comics.find(comic => comic.dirName === path.basename(directory));
  const baseline = findBook(current.publicSummaries());
  afterBatch = () => writer.prepare("UPDATE manga_comics SET title='Batched WAL update' WHERE cache_key=?").run(directory);
  assert.deepEqual(findBook(current.publicSummaries()), baseline, "one SQL batch uses its original snapshot for every selected row");
  assert.equal(afterBatch, null);
  assert.equal(findBook(current.publicSummaries()).title, "Batched WAL update", "the next list observes the new commit");
  const expected = current.cacheDirs().map(current.publicSummary);
  fault = { kind: "batch", remaining: 1 };
  const fallback = current.publicSummaries();
  fault = null;
  assert.deepEqual(fallback, expected, "a failed batch retries the point reader without losing healthy comics");
  fault = { kind: "coverBatch", remaining: 1 };
  const coverFallback = current.publicSummaries();
  fault = null;
  assert.deepEqual(coverFallback, expected, "a failed cover batch keeps every original point fallback");
  writer.prepare("UPDATE manga_images SET bytes=? WHERE cache_key=?").run(9007199254740993n, directory);
  try {
    const pointCovers = current.cacheDirs().map(current.publicSummary);
    const unsafe = current.publicSummaries();
    assert.equal(findBook(unsafe).coverUrl, "", "an unsafe row still fails only its own cover");
    assert.deepEqual(unsafe, pointCovers, "a malformed first image cannot suppress other comic covers");
  } finally { writer.prepare("UPDATE manga_images SET bytes=0 WHERE cache_key=?").run(directory); }
}
function verifyCoverSelection(current, directory) {
  const update = writer.prepare("UPDATE manga_comics SET cover_path=?,cover_url=? WHERE cache_key=?");
  for (const [local, remote, needed] of [["missing.png", "", false], ["", "https://synthetic.invalid/cover", false], [" ", " ", true], ["", "", true]]) {
    update.run(local, remote, directory);
    const result = current.publicSummary(directory);
    fault = { kind: "cover", remaining: 1 };
    const failed = current.publicSummary(directory); fault = null;
    if (needed) assert.equal(failed.coverUrl, "");
    else assert.equal(failed.coverUrl, result.coverUrl);
  }
  writer.prepare("DELETE FROM manga_images WHERE cache_key=?").run(directory);
  assert.equal(current.publicSummary(directory).coverUrl, "");
  writer.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES(?,1,7,'new-synthetic.png')").run(directory);
  assert(current.publicSummary(directory).coverUrl.endsWith("/1/7"), "null image results are not cached across external commits");
}
function verifyFreshFacts(current, directory) {
  writer.prepare("UPDATE manga_comics SET cover_path='local.png',title='Old title',source_url='https://synthetic.invalid/old',author='Old author' WHERE cache_key=?").run(directory);
  const before = current.publicSummary(directory);
  afterComic = { run() { writer.prepare("UPDATE manga_comics SET title='New title',source_url='https://synthetic.invalid/new',author='New author' WHERE cache_key=?").run(directory); } };
  const coherent = current.publicSummary(directory); assert.equal(afterComic, null);
  assert.deepEqual(coherent, before, "ID and fields consume the very same row despite a WAL commit immediately after reading it");
  const next = current.publicSummary(directory);
  assert.notEqual(next.id, before.id); assert.equal(next.sourceUrl, "https://synthetic.invalid/new"); assert.equal(next.title, "New title"); assert.equal(next.author, "New author");
  fault = { kind: "comic", remaining: 1 };
  const failed = current.publicSummary(directory); fault = null;
  assert.equal(failed.title, "Catalog 0"); assert.equal(failed.author, "Catalog author");
  assert.equal(current.publicSummary(directory).title, "New title", "the next summary retries a failed comic read");
  const file = path.join(directory, "catalog.html");
  fs.writeFileSync(file, '<div class="sp-book-tags"><a>Updated file category</a></div>');
  assert.equal(current.publicSummary(directory).category, "Updated file category");
}
function verifyJsonFallback(current, directory) {
  writer.prepare("DELETE FROM manga_comics WHERE cache_key=?").run(directory);
  const result = current.publicSummary(directory); assert.equal(result.author, "Catalog author"); assert.equal(result.chapterCount, 1);
  assert.deepEqual(current.publicSummaries().find(comic => comic.dirName === result.dirName), result, "a missing batched row uses the current file fallback");
  const file = path.join(directory, "catalog.json");
  const catalog = JSON.parse(fs.readFileSync(file, "utf8")); catalog.author = "Updated JSON author";
  fs.writeFileSync(file, JSON.stringify(catalog)); assert.equal(current.publicSummary(directory).author, "Updated JSON author");
}
function verifyDuplicateKeys(current, directory) {
  writer.exec("PRAGMA foreign_keys=OFF");
  const columns = writer.prepare("PRAGMA table_info(manga_comics)").all();
  writer.exec("ALTER TABLE manga_comics RENAME TO previous_comics;CREATE TABLE manga_comics("
    + columns.map(column => `"${column.name}" ${column.type}`).join(",") + ");INSERT INTO manga_comics SELECT * FROM previous_comics;DROP TABLE previous_comics");
  writer.prepare("INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url) VALUES(?,?,'smtt6','First duplicate','https://synthetic.invalid/first')").run(directory, path.basename(directory));
  writer.prepare("INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url) VALUES(?,?,'smtt6','Second duplicate','https://synthetic.invalid/second')").run(directory, path.basename(directory));
  assert.equal(current.publicSummary(directory).title, "First duplicate", "legacy nonunique cache keys retain native .get first-row behavior");
  const legacy = current.publicSummaries();
  assert.deepEqual(legacy, current.cacheDirs().map(current.publicSummary), "legacy duplicates bypass the batch");
}
