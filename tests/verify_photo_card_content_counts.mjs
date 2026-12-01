import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createImageGalleryDbService } from "../src/modules/content-index/server/image-gallery-db-service.js";
import { createPhotoLibraryStore } from "../src/modules/content-index/server/photo-library-store.js";
import { ARCHIVE_IMAGE_INDEXER_VERSION } from "../src/platform/server/archive-image-service.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const sourceRoot = path.resolve("synthetic-counts-root");
const archiveSize = 29;
const mtimeMs = Date.parse("2026-10-01T09:30:00.123Z") + 0.5;
const dbService = createImageGalleryDbService({ dbPath: ":memory:", ensureDataDir() {} });
const store = createPhotoLibraryStore({ getDb: dbService.getDb, photoSetRoots: [sourceRoot], archiveExts: [".zip"],
  project: snapshot => ({ archives: snapshot.photoSets.map(album => ({ album, collectionId: "fixture" })),
    pages: [], overview: {}, facets: {}, scopes: {} }) });

function signature(archivePath, inode = "12", size = archiveSize, timestamp = mtimeMs) {
  return JSON.stringify([archivePath, size, timestamp, "1", inode]);
}

function album(id, { legacy = false, relativePath = `${id}.zip` } = {}) {
  return { id, sourceRoot, relativePath, size: archiveSize, updatedAt: new Date(mtimeMs).toISOString(),
    ...(legacy ? {} : { archiveIdentity: signature(path.resolve(sourceRoot, relativePath)) }) };
}

try {
  const db = dbService.getDb();
  const rows = [album("complete"), album("zero"), album("legacy", { legacy: true }), album("replacement"),
    album("old", { legacy: true }), album("mtime", { legacy: true }), album("size", { legacy: true }),
    album("malformed", { legacy: true }), album("truncated"), album("bad-member"), album("bad-identity", { legacy: true }),
    album("outside", { relativePath: "../outside.zip" }), album("unknown")];
  store.publish({ photoSets: rows });
  const revision = store.revision();
  const put = db.prepare(`INSERT INTO photo_set_image_indexes
    (archive_path, archive_size, archive_mtime_ms, archive_identity, indexer_version, image_count, images_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '')`);

  function measure(id, members, overrides = {}) {
    const row = rows.find(album => album.id === id);
    const archivePath = path.resolve(row.sourceRoot, row.relativePath);
    const size = overrides.size ?? archiveSize;
    const timestamp = overrides.mtime ?? mtimeMs;
    put.run(archivePath, size, timestamp, overrides.signature ?? signature(archivePath, "12", size, timestamp),
      overrides.version ?? ARCHIVE_IMAGE_INDEXER_VERSION, overrides.count ?? members.length,
      overrides.json ?? JSON.stringify(members.map(member => typeof member === "string" ? { path: member } : member)));
  }

  measure("complete", ["cover.jpg", "folder/COVER.JPG", "folder\\CoVeR.JpG", "uncover.jpg", "cover.jpeg", "封面.jpg"]);
  measure("zero", ["folder/cover.jpg"]);
  measure("legacy", ["cover.jpg", "chapter/photo.png"]);
  measure("replacement", ["photo.jpg"], { signature: signature(path.resolve(sourceRoot, "replacement.zip"), "13") });
  measure("old", ["photo.jpg"], { version: ARCHIVE_IMAGE_INDEXER_VERSION - 1 });
  measure("mtime", ["photo.jpg"], { mtime: mtimeMs + 1 });
  measure("size", ["photo.jpg"], { size: archiveSize + 1 });
  measure("malformed", ["photo.jpg"], { json: "[" });
  measure("truncated", ["photo.jpg"], { count: 2 });
  measure("bad-member", [{ name: "photo.jpg" }]);
  measure("bad-identity", ["photo.jpg"], { signature: "opaque" });
  measure("outside", ["photo.jpg"]);

  const prepare = db.prepare.bind(db), plans = [];
  db.prepare = sql => {
    const statement = prepare(sql);
    if (!sql.includes("json_each(?)")) return statement;
    return { iterate(...args) {
      plans.push(prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(row => row.detail));
      return statement.iterate(...args);
    } };
  };
  const wanted = rows.map(row => row.id);
  const initialCounts = store.contentImageCounts(wanted, revision);
  assert.deepEqual(Object.fromEntries(initialCounts), { complete: 3, zero: 0, legacy: 1 });
  assert.equal(plans.length, 2);
  assert.ok(plans[0].some(detail => /SEARCH a USING .*\(id=\?\)/.test(detail)));
  assert.ok(plans[1].some(detail => /SEARCH i USING .*\(archive_path=\?\)/.test(detail)));
  initialCounts.clear();
  assert.deepEqual(Object.fromEntries(store.contentImageCounts(wanted, revision)), { complete: 3, zero: 0, legacy: 1 });
  assert.equal(plans.length, 2, "an exact warm page must not query album rows or image manifests again");
  assert.deepEqual([...store.contentImageCounts(["malformed", "zero", "unknown", "complete"], revision)], [["zero", 0], ["complete", 3]]);
  assert.equal(plans.length, 2, "the cache distinguishes zero from absent or unusable counts across pages");
  assert.deepEqual(store.contentImageCounts(["complete", "complete", "missing"]), new Map([["complete", 3]]));
  assert.equal(store.contentImageCounts(["complete"], "old publication").size, 0);
  db.prepare = prepare;
  const update = db.prepare("UPDATE photo_set_image_indexes SET image_count=2, images_json=? WHERE archive_path=?");
  const updateComplete = () => update.run(JSON.stringify([{ path: "cover.jpg" }, { path: "photo.jpg" }]), path.resolve(sourceRoot, "complete.zip"));
  db.exec("BEGIN");
  try {
    updateComplete();
    assert.equal(store.contentImageCounts(wanted, revision).get("complete"), 1, "a caller-owned transaction sees its own uncommitted writes");
    assert.equal(db.isTransaction, true);
  } finally { db.exec("ROLLBACK"); }
  assert.equal(store.contentImageCounts(wanted, revision).get("complete"), 3, "rolled-back counts must not enter the shared cache");
  updateComplete();
  assert.equal(store.contentImageCounts(["complete"], revision).get("complete"), 1, "counts follow member-index updates without a photo rescan");
  assert.equal(store.contentImageCounts(wanted, revision).get("complete"), 1, "a same-connection write invalidates a previously cached page");
  measure("unknown", ["cover.jpg", "newly-indexed.png"]);
  assert.equal(store.contentImageCounts(["unknown"], revision).get("unknown"), 1, "a new member index invalidates a cached absence");
  assert.equal(store.contentImageCounts([]).size, 0);
  console.log("photo card counts: batched primary-key reads, cover basename exclusion, zero, freshness and malformed cases passed");
} finally {
  dbService.close();
}

const temp = createVerifiedTempDir("fanhao-photo-card-count-cache-");
const dbPath = path.join(temp.tempDir, "gallery.sqlite");
const saved = createImageGalleryDbService({ dbPath, ensureDataDir() {} });
const writer = new DatabaseSync(dbPath);
try {
  const db = saved.getDb();
  const library = createPhotoLibraryStore({ getDb: saved.getDb, photoSetRoots: [sourceRoot], archiveExts: [".zip"],
    project: snapshot => ({ archives: snapshot.photoSets.map(album => ({ album, collectionId: "large" })),
      pages: [], overview: {}, facets: {}, scopes: {} }) });
  const albums = Array.from({ length: 73 }, (_, index) => album(`large-${index}`));
  const ids = albums.slice(0, 48).map(row => row.id);
  const overlap = albums.slice(24, 72).map(row => row.id);
  const coldAlbum = albums.at(-1);
  library.publish({ photoSets: albums });
  const revision = library.revision();
  const content = Array.from({ length: 256 }, (_, index) => ({ path: `作品/章节/未压缩图片-${index}.jpg`, width: 1000, height: 2000 }));
  const imagesJson = JSON.stringify([{ path: "cover.jpg" }, ...content]);
  const insert = db.prepare(`INSERT INTO photo_set_image_indexes
    (archive_path, archive_size, archive_mtime_ms, archive_identity, indexer_version, image_count, images_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '')`);
  db.exec("BEGIN");
  for (const row of albums) {
    insert.run(path.resolve(row.sourceRoot, row.relativePath), archiveSize, mtimeMs, row.archiveIdentity,
      ARCHIVE_IMAGE_INDEXER_VERSION, content.length + 1, imagesJson);
  }
  db.exec("COMMIT");
  const update = writer.prepare("UPDATE photo_set_image_indexes SET image_count=1, images_json=? WHERE archive_path=?");
  let bytesRead = 0;
  let onManifestRead;
  const prepare = db.prepare;
  db.prepare = function (sql, ...args) {
    const statement = prepare.call(this, sql, ...args);
    if (!sql.includes("i.images_json")) return statement;
    return { *iterate(...params) {
      onManifestRead?.();
      for (const row of statement.iterate(...params)) {
        bytesRead += Buffer.byteLength(row.images_json);
        yield row;
      }
    } };
  };
  const expected = new Map(ids.map(id => [id, content.length]));
  assert.deepEqual(library.contentImageCounts(ids, revision), expected);
  assert.equal(bytesRead, ids.length * Buffer.byteLength(imagesJson));
  bytesRead = 0;
  assert.deepEqual(library.contentImageCounts(ids, revision), expected);
  assert.equal(bytesRead, 0, "revisiting an indexed page does not transfer member JSON");

  const reversed = [...ids].reverse();
  assert.deepEqual([...library.contentImageCounts(reversed, revision)], reversed.map(id => [id, content.length]));
  const reorderedBytes = bytesRead;
  bytesRead = 0;
  assert.deepEqual([...library.contentImageCounts(overlap, revision)], overlap.map(id => [id, content.length]));
  assert.deepEqual({ reorderedBytes, overlapBytes: bytesRead }, {
    reorderedBytes: 0,
    overlapBytes: (overlap.length - 24) * Buffer.byteLength(imagesJson)
  }, "reordered and overlapping pages transfer only previously unseen manifests");

  onManifestRead = () => {
    onManifestRead = null;
    writer.exec("BEGIN");
    update.run('[{"path":"cover.jpg"}]', path.resolve(sourceRoot, albums[0].relativePath));
    update.run('[{"path":"cover.jpg"}]', path.resolve(sourceRoot, coldAlbum.relativePath));
    writer.exec("COMMIT");
  };
  const mixed = [...reversed, coldAlbum.id];
  const pinned = library.contentImageCounts(mixed, revision);
  assert.deepEqual([...pinned], mixed.map(id => [id, content.length]), "the pinned read preserves both values and requested order");
  assert.equal(library.contentImageCounts([coldAlbum.id], revision).get(coldAlbum.id), 0, "a cold lookup from the earlier snapshot does not survive the commit");
  assert.equal(library.contentImageCounts(reversed, revision).get(ids[0]), 0, "a later read observes an external WAL commit");
  assert.equal(library.contentImageCounts(ids, revision).get(ids[0]), 0, "external commits discard other previously warmed pages too");

  for (let page = 0; page < 16; page++) {
    const absent = Array.from({ length: 100 }, (_, index) => `absent-${page}-${index}`);
    library.contentImageCounts(absent, revision);
  }
  bytesRead = 0;
  assert.equal(library.contentImageCounts(ids, revision).get(ids[0]), 0);
  assert(bytesRead > 0, "older album counts are evicted after the entry budget is filled");

  db.exec("CREATE TEMP VIEW photo_set_image_indexes AS SELECT * FROM main.photo_set_image_indexes WHERE 0");
  assert.equal(library.contentImageCounts(ids, revision).size, 0, "temporary shadows use the original lookup path");
  db.exec("DROP VIEW temp.photo_set_image_indexes");
  assert.equal(library.contentImageCounts(ids, revision).get(ids[0]), 0);

  db.exec(`ALTER TABLE photo_library_archives RENAME TO saved_photo_archives;
    CREATE TABLE photo_library_archives (id TEXT PRIMARY KEY COLLATE NOCASE, data_json TEXT NOT NULL);
    INSERT INTO photo_library_archives SELECT id, data_json FROM saved_photo_archives;`);
  assert.deepEqual([...library.contentImageCounts([ids[0].toUpperCase()], revision)], [[ids[0], 0]], "legacy ID collations keep their SQLite lookup semantics");
  db.exec(`DROP TABLE photo_library_archives;
    ALTER TABLE saved_photo_archives RENAME TO photo_library_archives;`);

  db.exec(`ALTER TABLE photo_set_image_indexes RENAME TO legacy_image_indexes;
    CREATE VIEW photo_set_image_indexes AS SELECT * FROM legacy_image_indexes;`);
  bytesRead = 0;
  assert.equal(library.contentImageCounts(ids, revision).size, ids.length, "legacy view schemas remain readable");
  assert.equal(library.contentImageCounts(ids, revision).size, ids.length);
  assert(bytesRead > ids.length * Buffer.byteLength(imagesJson), "unsupported schemas use the authoritative wide read each time");
  console.log("photo card counts: warm transfer budget, external WAL snapshot and legacy schema bypass passed");
} finally {
  writer.close();
  saved.close();
  temp.cleanup();
}
