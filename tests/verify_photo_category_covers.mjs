import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createImageGalleryDbService } from "../src/modules/content-index/server/image-gallery-db-service.js";
import { createPhotoCategoryCoverStore, PHOTO_CATEGORY_COVER_MAX_BYTES, PHOTO_CATEGORY_COVER_ROUTE } from "../src/modules/content-index/server/photo-category-cover-store.js";
import { createPhotoLibraryStore } from "../src/modules/content-index/server/photo-library-store.js";
import { routeContentIndexApi } from "../src/modules/content-index/server/routes.js";
import { ARCHIVE_IMAGE_INDEXER_VERSION } from "../src/platform/server/archive-image-service.js";
import { sendJson } from "../src/platform/server/responses.js";
import { removeVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const fixtureRoot = mkdtempSync(path.join(tmpdir(), "fanhao-photo-category-cover-"));
const dbPath = path.join(fixtureRoot, "gallery.sqlite");
const galleryDb = createImageGalleryDbService({ dbPath, ensureDataDir() {} });
const photoLibraryStore = createPhotoLibraryStore({ getDb: galleryDb.getDb, photoSetRoots: [fixtureRoot], archiveExts: [".zip"],
  project: snapshot => ({ archives: snapshot.photoSets.map(album => ({ album, collectionId: album.collectionId })),
    pages: [], overview: {}, facets: {}, scopes: {} }) });
const photoSetCoverUrl = (id, stamp = "") => `/media/gallery-cover/${encodeURIComponent(id)}${stamp ? `?v=${encodeURIComponent(stamp)}` : ""}`;
const store = createPhotoCategoryCoverStore({ getDb: galleryDb.getDb, getPhotoRevision: photoLibraryStore.revision, photoSetCoverUrl });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMJ8AAAAASUVORK5CYII=", "base64");
const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8Af3//2Q==";
const webp = "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/vz0AAA=";
const admin = { "X-Fixture-Admin": "yes" };
let formerStore;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture");
  const routed = await routeContentIndexApi(req, res, url, {
    photoCategoryCoverStore: req.headers["x-fixture-former"] === "yes" ? formerStore : store, photoLibraryStore, sendJson,
    requireLocalAdmin(request, response) {
      if (request.headers["x-fixture-admin"] === "yes") return true;
      sendJson(response, 403, { error: "admin required" });
      return false;
    }
  });
  if (!routed) sendJson(res, 404, {});
});

try {
  const db = galleryDb.getDb();
  db.exec(`INSERT INTO photo_browse_categories (id, name, parent_id, source_category, position) VALUES
    ('fixture-group', 'Group', NULL, '[Own]', 0),
    ('fixture-child', 'Child', 'fixture-group', '[Child]', 0),
    ('fixture-grandchild', 'Grandchild', 'fixture-child', '[Grandchild]', 0);
    INSERT INTO photo_publishers VALUES ('fixture', 'Publisher', '');
    INSERT INTO photo_publisher_members VALUES ('fixture', 'collection', 'owned', '', 0);`);
  const updatedAt = "2026-11-08T00:00:00.000Z";
  const longCollectionId = `fixture|${"分组目录/".repeat(60)}利世 + #`;
  const photoSets = [
    { id: "a", title: "Alpha", category: "[Own]", collectionId: "owned" },
    { id: "b", title: "Beta 套图", category: "[Child]", collectionId: "other" },
    { id: "c", title: "Gamma 套图", category: "[Grandchild]", collectionId: "owned" },
    { id: "d", title: "Other", category: "[Other]", collectionId: "other" },
    { id: "e", title: "Long collection", category: "[Grandchild]", collectionId: longCollectionId }
  ].map(album => ({ ...album, updatedAt, sourceRoot: fixtureRoot, relativePath: `${album.id}.zip`, size: 42,
    coverUrl: `${photoSetCoverUrl(album.id, updatedAt)}&sig=fixture` }));
  photoLibraryStore.publish({ photoSets });
  const defaultCoverUrl = `${photoSets[0].coverUrl}&representative=1`;
  db.prepare(`INSERT INTO photo_library_collections (category, sort, locale, position, data_json)
    VALUES ('[Own]', 'count', 'zh-CN', 0, ?)`).run(JSON.stringify({ coverUrl: defaultCoverUrl }));
  const collectionDefaultCoverUrl = photoSets[2].coverUrl;
  db.prepare(`INSERT INTO photo_library_collections (category, sort, locale, position, data_json)
    VALUES ('all', 'count', 'zh-CN', 0, ?)`).run(JSON.stringify({ collectionId: "owned", coverUrl: collectionDefaultCoverUrl }));
  const archivePath = path.join(fixtureRoot, "a.zip");
  const timestamp = Date.parse(updatedAt);
  db.prepare(`INSERT INTO photo_set_image_indexes (archive_path, archive_size, archive_mtime_ms, archive_identity,
    indexer_version, image_count, images_json, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, '')`)
    .run(archivePath, 42, timestamp, JSON.stringify([archivePath, 42, timestamp, "1", "9"]), ARCHIVE_IMAGE_INDEXER_VERSION,
      JSON.stringify([{ path: "folder/COVER.JPG" }]));

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const group = "catalog:fixture-group";
  const publisher = "publisher:fixture";
  const collection = "collection:owned";
  const longCollection = `collection:${longCollectionId}`;
  const endpoint = (category, options = {}) => `${base}${PHOTO_CATEGORY_COVER_ROUTE}?${new URLSearchParams({ category, ...options })}`;
  const get = async (category, options, status = 200) => json(await fetch(endpoint(category, options), { headers: admin }), status);
  const put = async (category, body, status = 200, headers = admin) => json(await fetch(endpoint(category), {
    method: "PUT", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body)
  }), status);

  assert.equal((await fetch(endpoint(group))).status, 403);
  await put(group, { source: "default" }, 403, {});
  const first = await get(group, { limit: 2 });
  assert.deepEqual(first.settings, { source: "default", coverUrl: defaultCoverUrl });
  assert.deepEqual(first.choices, photoSets.slice(0, 2).map(({ id, title, coverUrl }) => ({ id, title, coverUrl })));
  assert.equal(first.total, 4);
  assert.equal(first.nextOffset, 2);
  assert.deepEqual((await get(group, { offset: 2 })).choices.map(album => album.id), ["c", "e"]);
  assert.equal((await get(group, { offset: 2 })).nextOffset, null);
  assert.deepEqual((await get(group, { q: "套图" })).choices.map(album => album.id), ["b", "c"]);
  assert.deepEqual((await get(group, { q: "ALPHA" })).choices.map(album => album.id), ["a"]);
  assert.deepEqual((await get(publisher)).choices.map(album => album.id), ["a", "c"]);
  assert.deepEqual((await get("[Other]")).choices.map(album => album.id), ["d"]);
  await get("catalog:missing", {}, 404);
  await put("all", { source: "default" }, 400);
  await put(group, { source: "album", albumId: "d" }, 400);
  await put(publisher, { source: "album", albumId: "b" }, 400);

  const ownCollection = await get(collection);
  assert.deepEqual(ownCollection.settings, { source: "default", coverUrl: collectionDefaultCoverUrl });
  assert.deepEqual(ownCollection.choices.map(album => album.id), ["a", "c"]);
  const longScope = await get(longCollection);
  assert.ok(longCollection.length > 256);
  assert.deepEqual(longScope.settings, { source: "default", coverUrl: photoSets[4].coverUrl });
  assert.deepEqual(longScope.choices.map(album => album.id), ["e"]);
  await get("collection:", {}, 400);
  await get("collection:missing", {}, 404);
  await get(`collection:${"a".repeat(4096)}`, {}, 400);
  await put(collection, { source: "album", albumId: "e" }, 400);
  await put(longCollection, { source: "album", albumId: "c" }, 400);

  const defaultRevision = store.revision();
  const { settings: selected } = await put("[Own]", { source: "album", albumId: "c" });
  assert.deepEqual(selected, { source: "album", albumId: "c", coverUrl: photoSets[2].coverUrl });
  assert.notEqual(store.revision(), defaultRevision);
  assert.deepEqual((await get(group)).settings, selected);
  assert.deepEqual(store.overrides(["[Own]", group, "[Other]", "all"]), new Map([["[Own]", selected], [group, selected]]));
  await put(publisher, { source: "album", albumId: "c" });
  db.exec("DELETE FROM photo_publisher_members WHERE publisher_id='fixture'");
  assert.equal((await get(publisher)).settings.source, "default");
  assert.equal(store.overrides([publisher]).size, 0);

  const { settings: uploaded } = await put(group, { source: "upload", data: png.toString("base64") });
  assert.equal(uploaded.source, "upload");
  assert.deepEqual(store.overrides([group]).get(group), uploaded);
  galleryDb.close();
  assert.deepEqual((await get("[Own]")).settings, uploaded, "upload settings persist after closing and reopening SQLite");
  const image = await fetch(`${base}${uploaded.coverUrl}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(image.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  const cached = await fetch(`${base}${uploaded.coverUrl}`, { headers: { "If-None-Match": image.headers.get("etag") } });
  assert.equal(cached.status, 304);
  assert.equal((await fetch(`${base}${uploaded.coverUrl}`, { method: "HEAD" })).headers.get("content-length"), String(png.length));
  await put(group, { source: "upload", data: "not base64" }, 400);
  await put(group, { source: "upload", data: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64") }, 415);
  await put(group, { source: "upload", data: Buffer.alloc(PHOTO_CATEGORY_COVER_MAX_BYTES + 1).toString("base64") }, 413);
  assert.deepEqual((await get(group)).settings, uploaded, "failed writes preserve the prior override");
  const { settings: replaced } = await put(group, { source: "upload", data: webp });
  assert.notEqual(replaced.coverUrl, uploaded.coverUrl);
  assert.equal((await fetch(`${base}${uploaded.coverUrl}`)).status, 404);
  assert.equal((await fetch(`${base}${replaced.coverUrl}`, { method: "HEAD" })).headers.get("content-type"), "image/webp");
  const { settings: publisherUpload } = await put(publisher, { source: "upload", data: jpeg });
  assert.equal((await fetch(`${base}${publisherUpload.coverUrl}`, { method: "HEAD" })).headers.get("content-type"), "image/jpeg");
  const revisionBeforeReset = store.revision();
  assert.deepEqual((await put("[Own]", { source: "default" })).settings, first.settings);
  assert.notEqual(store.revision(), revisionBeforeReset);
  assert.equal(store.overrides([group]).size, 0);
  assert.equal((await fetch(`${base}${replaced.coverUrl}`)).status, 404);

  const { settings: collectionSelection } = await put(collection, { source: "album", albumId: "a" });
  const { settings: collectionUpload } = await put(longCollection, { source: "upload", data: png.toString("base64") });
  assert.deepEqual(collectionSelection, { source: "album", albumId: "a", coverUrl: photoSets[0].coverUrl });
  assert.deepEqual(store.overrides([collection, longCollection, group]), new Map([[collection, collectionSelection], [longCollection, collectionUpload]]));
  assert.deepEqual((await get(group)).settings, first.settings, "collection covers do not change their category setting");
  assert.equal((await fetch(`${base}${collectionUpload.coverUrl}`, { method: "HEAD" })).headers.get("content-type"), "image/png");
  assert.deepEqual((await put(longCollection, { source: "default" })).settings, longScope.settings);
  assert.equal((await fetch(`${base}${collectionUpload.coverUrl}`)).status, 404);
  assert.deepEqual((await put(collection, { source: "default" })).settings, ownCollection.settings);

  const counts = `${base}/api/image-library/photo-card-counts`;
  assert.deepEqual(await json(await fetch(`${counts}?ids=a&ids=a&ids=b&ids=missing`), 200), { counts: { a: 0 } });
  assert.deepEqual(await json(await fetch(counts), 200), { counts: {} });
  const excessIds = new URLSearchParams(Array.from({ length: 25 }, (_, index) => ["ids", String(index)]));
  await json(await fetch(`${counts}?${excessIds}`), 400);

  const insertFolderAlbum = galleryDb.getDb().prepare("INSERT INTO photo_library_archives VALUES (?, ?, ?, ?)");
  for (const [position, id, subCategory] of [[100, "rabbit-one", "兔玩映画"], [101, "rabbit-two", "兔玩映画"], [102, "other-folder", "喵写真"]]) {
    const collectionId = `${fixtureRoot}|萝莉系列/${subCategory}/${id}`;
    insertFolderAlbum.run(id, position, collectionId, JSON.stringify({ id, sourceRoot: fixtureRoot, category: "萝莉系列", subCategory, title: id }));
  }
  const shelf = `collection:shelf:${Buffer.from(JSON.stringify([fixtureRoot, "萝莉系列", "兔玩映画"])).toString("base64url")}`;
  assert.deepEqual((await get("catalog:tuwan")).choices.map(album => album.id), ["rabbit-one", "rabbit-two"]);
  assert.deepEqual((await get("catalog:loli-series")).choices.map(album => album.id), ["other-folder"]);
  assert.deepEqual((await get(shelf)).choices.map(album => album.id), ["rabbit-one", "rabbit-two"]);
  await put(shelf, { source: "album", albumId: "other-folder" }, 400);
  const { settings: shelfCover } = await put(shelf, { source: "album", albumId: "rabbit-two" });
  assert.equal(shelfCover.albumId, "rabbit-two");
  await verifyFolderChoiceRanges(endpoint);
  console.log("photo covers: category and collection scopes, authorization, image validation, persistence, revision and card counts verified");
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  galleryDb.close();
  removeVerifiedTempDir(fixtureRoot);
}

async function verifyFolderChoiceRanges(endpoint) {
  const moduleUrl = new URL("../src/modules/content-index/server/photo-category-cover-store.js", import.meta.url);
  const source = readFileSync(moduleUrl, "utf8").replaceAll("\r\n", "\n");
  const slot = "const narrowed = narrowChoices && folders.length > 1 ? narrowFolderCoverScope(db, categories, folders) : null;";
  assert.equal(source.split(slot).length, 2);
  const formerSource = source.replace(slot, "const narrowed = null;").replace(/from "(\.\/[^"\n]+)"/gu,
    (_, relative) => `from ${JSON.stringify(new URL(relative, moduleUrl).href)}`);
  const { createPhotoCategoryCoverStore: createFormer } = await import(`data:text/javascript;base64,${Buffer.from(formerSource).toString("base64")}`);
  formerStore = createFormer({ getDb: galleryDb.getDb, getPhotoRevision: photoLibraryStore.revision, photoSetCoverUrl });
  const db = galleryDb.getDb();
  db.exec(`BEGIN;
    INSERT INTO photo_browse_categories(id,name,parent_id,source_category,position) VALUES
      ('indexed-cover','Indexed',NULL,'Narrow 0',0),('indexed-one','Indexed child','indexed-cover','',1),
      ('indexed-two','Indexed child two','indexed-cover','',2),('dense-cover','Dense',NULL,'Wide 0',1),
      ('dense-one','Dense child','dense-cover','',1),('dense-two','Dense child two','dense-cover','',2),
      ('folder-only-cover','Folders only',NULL,'',3),('folder-only-one','Folder one','folder-only-cover','',1),
      ('folder-only-two','Folder two','folder-only-cover','',2);
    INSERT INTO photo_browse_category_folders(category_id,source_category,sub_category) VALUES
      ('indexed-one','Narrow 1','1'),('indexed-two','Narrow 2','2'),('dense-one','Wide 0','4'),('dense-two','Wide 1','3'),
      ('folder-only-one','Narrow 1','3'),('folder-only-two','Narrow 2','4');
    WITH RECURSIVE ids(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM ids WHERE n<19999)
    INSERT INTO photo_library_archives(id,position,collection_id,data_json)
      SELECT 'opt'||n,n+1000,'opt-collection-'||(n%200), json_object('title',printf('Cover %05d',n),
        'category',CASE WHEN n<19600 THEN 'Wide '||(n%2) ELSE 'Narrow '||(n%3) END,
        'subCategory',CAST(n%5 AS TEXT),'updatedAt','fixture','pad',printf('%0350d',n)) FROM ids;
    UPDATE photo_library_archives SET data_json=json_set(data_json, '$.title', '限定 TITLE late') WHERE id='opt19998';
    COMMIT;`);
  const writer = new DatabaseSync(dbPath);
  const prepare = db.prepare.bind(db);
  let work = null;
  db.function("fixture_cover_range_visit", value => { if (work) work.rangeVisits++; return value; });
  db.function("fixture_cover_count_visit", value => { if (work) work.countVisits++; return value; });
  db.prepare = sql => {
    const statement = prepare(sql);
    const range = sql.includes("AS archive INDEXED BY idx_photo_library_archive_category") && sql.includes("LIMIT 1 OFFSET ?");
    const count = sql.includes("SELECT count(*) AS total FROM photo_library_archives AS archive WHERE ");
    if (!work || (!range && !count)) return statement;
    return { get(...args) {
      const plan = query => prepare("EXPLAIN QUERY PLAN " + query).all(...args).map(row => row.detail);
      const kind = range ? "range" : "count";
      work.operations.push(kind);
      if (range && work.failure) throw new Error("optional archive range query failed");
      const observed = range ? sql.replace("WHERE json_extract", "WHERE fixture_cover_range_visit(1)=1 AND json_extract")
        : sql.replace("WHERE ", "WHERE fixture_cover_count_visit(archive.position) IS archive.position AND ");
      work.plans[kind] = plan(sql);
      assert.deepEqual(plan(observed), work.plans[kind], "the work counter preserves the original native plan");
      const row = prepare(observed).get(...args);
      if (range) work.afterRange?.();
      return row;
    } };
  };
  async function call(category, options, former = false, extra = {}) {
    work = { operations: [], plans: {}, countVisits: 0, rangeVisits: 0, ...extra };
    try {
      const response = await fetch(endpoint(category, options), { headers: { ...admin, "X-Fixture-Former": former ? "yes" : "no" } });
      assert.equal(response.status, 200);
      return { body: await response.text(), ...work };
    } finally { work = null; }
  }
  async function same(category, options, operations, extra) {
    const before = await call(category, options, true);
    const after = await call(category, options, false, extra);
    assert.equal(after.body, before.body, "identical cover settings, choices, total and pager response bytes");
    assert.deepEqual(before.operations, ["count"]);
    assert.deepEqual(after.operations, operations);
    return { before, after };
  }
  try {
    const category = "catalog:indexed-cover", seek = ["range", "count"];
    const sparse = await same(category, { limit: 16 }, seek);
    assert(sparse.before.countVisits >= 20000);
    assert.equal(sparse.after.countVisits, 400);
    assert.equal(sparse.after.rangeVisits, 400);
    assert.equal(sparse.before.plans.count[0], "SCAN archive");
    assert.match(sparse.after.plans.count[0], /SEARCH archive USING INDEX idx_photo_library_archive_category/u);
    assert.match(sparse.after.plans.range[0], /SEARCH archive USING COVERING INDEX idx_photo_library_archive_category/u);
    assert(JSON.parse(sparse.after.body).settings.coverUrl.includes("opt"), "default cover uses the same first archive in position order");
    await same(category, { limit: 7, offset: 6 }, seek);
    await same(category, { offset: 9007199254740991 }, seek);
    const hit = await same(category, { q: "  限定 title  " }, seek);
    assert.deepEqual(JSON.parse(hit.after.body).choices.map(row => row.id), ["opt19998"]);
    await same(category, { q: "missing title" }, seek);
    await same(category, { q: "missing title" }, seek, { failure: true });
    await same("catalog:folder-only-cover", { limit: 6 }, seek);
    const dense = await same("catalog:dense-cover", { q: "missing title" }, seek);
    assert.deepEqual(dense.after.plans.count, dense.before.plans.count, "dense scopes keep the native scan plan");
    assert.equal(dense.after.rangeVisits, Math.floor(dense.before.countVisits / 8) + 1, "dense admission stops at the first row past the budget");
    await same("catalog:indexed-one", {}, ["count"]);
    await same("collection:opt-collection-7", {}, ["count"]);

    const beforeWrite = await call(category, { q: "moved-album" }, true);
    const pinned = await call(category, { q: "moved-album" }, false, { afterRange() {
      writer.exec(`UPDATE photo_library_archives SET data_json=json_set(data_json, '$.category', 'Narrow 0',
        '$.title', 'moved-album') WHERE id='opt0'`);
    } });
    assert.equal(pinned.body, beforeWrite.body, "the range proof and choice read share one SQLite snapshot");
    const committed = await same(category, { q: "moved-album" }, seek);
    assert.equal(JSON.parse(committed.after.body).total, 1);

    db.exec("CREATE TEMP VIEW photo_library_archives AS SELECT * FROM main.photo_library_archives");
    await same(category, { q: "moved-album" }, ["count"]);
    db.exec("DROP VIEW temp.photo_library_archives");
    db.exec("DROP INDEX idx_photo_library_archive_category");
    await same(category, { q: "moved-album" }, ["count"]);
    console.log(JSON.stringify({ check: "photo-cover-folder-ranges", afterRangeVisits: sparse.after.rangeVisits,
      beforeCountVisits: sparse.before.countVisits, afterCountVisits: sparse.after.countVisits, denseRangeVisits: dense.after.rangeVisits }));
  } finally {
    delete db.prepare;
    writer.close();
  }
}

async function json(response, status) {
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}
