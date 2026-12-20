import assert from "node:assert/strict";
import { mangaCollectorSchema } from "./fixtures/manga-collector-schema.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createMangaService } from "../src/modules/photos/server/manga-service.js";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-manga-metadata-cache-"));
const dbPath = path.join(root, "private.sqlite"), directories = new Set(), files = new Set(), handles = new Set();
const originals = { read: fs.readFileSync, stat: fs.statSync, prepare: DatabaseSync.prototype.prepare };
let fault = null, afterRead = null;
const owned = file => typeof file === "string" && file.startsWith(root + path.sep);
fs.readFileSync = function (file, ...args) {
  if (fault?.operation === "read" && file === fault.file) throw Object.assign(new Error("controlled metadata read failure"), { code: "EACCES" });
  const result = originals.read.call(this, file, ...args);
  if (afterRead?.file === file) { const pending = afterRead; afterRead = null; pending.run(); }
  return result;
};
fs.statSync = function (file, ...args) {
  if (fault?.operation === "stat" && file === fault.file) throw Object.assign(new Error("controlled metadata identity failure"), { code: "EACCES" });
  return originals.stat.call(this, file, ...args);
};
DatabaseSync.prototype.prepare = function (sql, ...args) {
  handles.add(this);
  return originals.prepare.call(this, sql, ...args);
};

let writer;
try {
  writer = new DatabaseSync(dbPath); handles.add(writer);
  const schema = mangaCollectorSchema();
  writer.exec("PRAGMA journal_mode=WAL"); writer.exec(schema);
  const current = service(createMangaService);
  const first = addBook("smtt6_cache_contract", 1);
  verifyContracts(current, first);
  verifyFailures(current, first);
  verifyIdentity(current, first);
  verifyDirectoryIdentity(current, first);
    console.log("PASS manga metadata errors, rewrites and directory replacement");
} finally {
  fault = null; afterRead = null;
  fs.readFileSync = originals.read; fs.statSync = originals.stat;
  DatabaseSync.prototype.prepare = originals.prepare;
  for (const database of handles) try { database.close(); } catch {}
  // Named owned fixture files only; refuse recursive cleanup or unknown data.
  assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
  for (const suffix of ["", "-wal", "-shm"]) files.add(dbPath + suffix);
  for (const file of files) { assert(owned(file)); if (fs.existsSync(file)) fs.unlinkSync(file); }
  for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
    assert(owned(directory)); if (fs.existsSync(directory)) fs.rmdirSync(directory);
  }
  fs.rmdirSync(root);
}

function service(create) {
  return create({ root, databasePath: dbPath, mimeTypes: {}, normalizeExt: path.extname,
    safeStat(file) { try { return fs.statSync(file); } catch { return null; } },
    spawnProcess() { assert.fail("fixture must not start a collector"); } });
}
function write(file, value) { assert(owned(file)); files.add(file); fs.writeFileSync(file, value); }
function addBook(name, index) {
  const dir = path.join(root, name); assert(owned(dir)); fs.mkdirSync(dir); directories.add(dir);
  write(path.join(dir, "catalog.json"), JSON.stringify({ title: `Synthetic ${index}`, url: `https://synthetic.invalid/book/${index}`,
    author: "Catalog author", region: "Catalog region", chapters: Array.from({ length: 200 }, (_, chapter) => ({ index: chapter + 1, title: `Synthetic chapter ${chapter}`, url: `https://synthetic.invalid/chapter/${chapter}` })) }));
  write(path.join(dir, "manifest.json"), '{"chapters":[]}');
  write(path.join(dir, "catalog.html"), html("HTML description", "HTML author", "韩漫") + "<!-- synthetic -->".repeat(900));
  writer.prepare(`INSERT INTO manga_comics(cache_key,dir_name,site,title,source_url,chapter_count,done_chapter_count,image_count,downloaded_count,
    author,description,publication_status,cover_url,cover_path,region,tags_json,updated_at)
    VALUES(?,?,'smtt6',?,?,200,200,6000,6000,'DB author','DB description','DB status','https://synthetic.invalid/cover','cover.png','DB region','["DB tag"]','2026-01-01')`)
    .run(dir, name, `Synthetic ${index}`, `https://synthetic.invalid/book/${index}`);
  writer.prepare("INSERT INTO manga_chapters(cache_key,chapter_index,title) VALUES(?,1,'Synthetic chapter')").run(dir);
  writer.prepare("INSERT INTO manga_images(cache_key,chapter_index,image_index,local_path) VALUES(?,1,1,'synthetic.png')").run(dir);
  return dir;
}
function html(description, author, tag) {
  return `<meta name="description" content="${description}"><p class="sp-book-author">作者：${author}</p><div>状态：<span>HTML status</span></div><div class="sp-book-tags"><a>${tag}</a><a>Synthetic tag</a></div>`;
}
function verifyContracts(current, directory) {
  const catalogFile = path.join(directory, "catalog.json"), htmlFile = path.join(directory, "catalog.html");
  const original = fs.readFileSync(catalogFile, "utf8"), originalHtml = fs.readFileSync(htmlFile, "utf8");
  const warm = current.publicSummary(directory);
  assert.equal(warm.author, "DB author"); assert.equal(warm.region, "韩国"); assert(!warm.tags.includes("DB tag"));
  warm.tags.push("caller mutation"); assert(!current.publicSummary(directory).tags.includes("caller mutation"));
  writer.prepare("UPDATE manga_comics SET author='Changed DB author',description='Changed DB description' WHERE cache_key=?").run(directory);
  assert.equal(current.publicSummary(directory).author, "Changed DB author");
  write(catalogFile, "null");
  writer.prepare("UPDATE manga_comics SET author='' WHERE cache_key=?").run(directory);
  assert.throws(() => current.publicSummary(directory), TypeError, "valid JSON null is not a read-error fallback");
  write(catalogFile, original);
  writer.prepare("UPDATE manga_comics SET author='DB author',description='DB description' WHERE cache_key=?").run(directory);
  write(htmlFile, html("new description", "new author", "File category"));
  const altered = current.publicSummary(directory);
  assert.equal(altered.category, "File category"); assert.equal(altered.region, "Catalog region", "DB region/tags were never the former file fallback authority");
  write(htmlFile, originalHtml);
}

function verifyFailures(current, directory) {
  for (const name of ["catalog.json", "catalog.html"]) for (const operation of ["stat", "read"]) {
    const file = path.join(directory, name);
    const expected = current.publicSummary(directory);
    // A read fault must run on a new signature, rather than a valid cache hit.
    if (operation === "read") write(file, fs.readFileSync(file, "utf8") + (name.endsWith("html") ? " " : "\n"));
    fault = { file, operation }; current.publicSummary(directory); fault = null;
    assert.deepEqual(current.publicSummary(directory), expected, "failed metadata reads must recover");
  }
  const file = path.join(directory, "catalog.json"), original = fs.readFileSync(file, "utf8");
  write(file, "{"); current.publicSummary(directory);
  write(file, original); current.publicSummary(directory);
  for (const name of ["catalog.json", "catalog.html"]) {
    const missing = path.join(directory, name), content = fs.readFileSync(missing, "utf8");
    fs.unlinkSync(missing); current.publicSummary(directory); current.publicSummary(directory);
    write(missing, content);
    current.publicSummary(directory);
  }
}

function verifyIdentity(current, directory) {
  const file = path.join(directory, "catalog.html"), original = fs.readFileSync(file, "utf8");
  const fixedTime = new Date("2026-01-01T00:00:00.000Z");
  fs.utimesSync(file, fixedTime, fixedTime); current.publicSummary(directory);
  const stat = fs.statSync(file, { bigint: true });
  write(file, original.replace("Synthetic tag", "Different tag")); fs.utimesSync(file, fixedTime, fixedTime);
  const rewritten = fs.statSync(file, { bigint: true });
  assert.equal(rewritten.size, stat.size); assert.equal(rewritten.mtimeNs, stat.mtimeNs);
  assert.notEqual(rewritten.ctimeNs, stat.ctimeNs, "same-mtime in-place writes have a fresh change time");
  assert(current.publicSummary(directory).tags.includes("Different tag"));
  const replacement = path.join(directory, "replacement.html"); write(replacement, original);
  fs.utimesSync(replacement, fixedTime, fixedTime);
  assert.equal(path.dirname(path.resolve(replacement)), path.resolve(directory));
  fs.unlinkSync(file); fs.renameSync(replacement, file);
  const replaced = fs.statSync(file, { bigint: true });
  assert.equal(replaced.size, stat.size); assert.equal(replaced.mtimeNs, stat.mtimeNs); assert.notEqual(replaced.ino, stat.ino);
  assert(current.publicSummary(directory).tags.includes("Synthetic tag"));
  const beforeRewrite = current.publicSummary(directory);
  write(file, original + " ");
  afterRead = { file, run: () => write(file, original.replace("Synthetic tag", "Rewritten tag")) };
  assert.deepEqual(current.publicSummary(directory), beforeRewrite, "a mid-read rewrite retains the bytes actually read");
  assert.equal(afterRead, null);
    assert(current.publicSummary(directory).tags.includes("Rewritten tag"));
  current.publicSummary(directory); write(file, original); current.publicSummary(directory);
  const catalogFile = path.join(directory, "catalog.json"), catalog = fs.readFileSync(catalogFile, "utf8");
  writer.prepare("UPDATE manga_comics SET author='' WHERE cache_key=?").run(directory);
  fs.utimesSync(catalogFile, fixedTime, fixedTime); current.publicSummary(directory);
  const catalogStat = fs.statSync(catalogFile, { bigint: true });
  write(catalogFile, catalog.replace("Catalog author", "Changed author")); fs.utimesSync(catalogFile, fixedTime, fixedTime);
  const changedCatalog = fs.statSync(catalogFile, { bigint: true });
  assert.equal(changedCatalog.size, catalogStat.size); assert.equal(changedCatalog.mtimeNs, catalogStat.mtimeNs);
  assert.equal(current.publicSummary(directory).author, "Changed author");
  write(catalogFile, catalog); writer.prepare("UPDATE manga_comics SET author='DB author' WHERE cache_key=?").run(directory);
  current.publicSummary(directory);
}

function verifyDirectoryIdentity(current, directory) {
  const moved = path.join(root, "smtt6_cache_moved_contract");
  const names = ["catalog.json", "catalog.html", "manifest.json"];
  const contents = names.map(name => fs.readFileSync(path.join(directory, name), "utf8"));
  for (const target of [directory, moved]) assert.equal(path.dirname(path.resolve(target)), path.resolve(root));
  assert.equal(fs.realpathSync(path.dirname(directory)), fs.realpathSync(root));
  if (process.platform === "win32") {
    const literal = value => "'" + value.replaceAll("'", "''") + "'";
    execFileSync("powershell.exe", ["-NoProfile", "-Command", `Move-Item -LiteralPath ${literal(directory)} -Destination ${literal(moved)} -ErrorAction Stop`], { windowsHide: true });
  } else fs.renameSync(directory, moved);
  directories.add(moved); for (const name of names) files.add(path.join(moved, name));
  current.publicSummary(directory); current.publicSummary(moved);
  fs.mkdirSync(directory);
  for (let index = 0; index < names.length; index++) write(path.join(directory, names[index]),
    names[index] === "catalog.html" ? contents[index].replace("Synthetic tag", "Directory tag") : contents[index]);
  assert(current.publicSummary(directory).tags.includes("Directory tag"), "a replacement directory cannot reuse the former files' metadata");
  for (const name of names) fs.unlinkSync(path.join(moved, name)); fs.rmdirSync(moved);
  current.publicSummary(moved);
  write(path.join(directory, "catalog.html"), contents[1]); current.publicSummary(directory);
}
