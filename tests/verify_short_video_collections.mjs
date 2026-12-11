import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

import { routeShortVideoApi } from "../src/modules/short-videos/server/routes.js";
import { ensureShortVideoCollectionSchema } from "../src/modules/short-videos/server/schema.js";
import { createShortVideoStore as createCurrentShortVideoStore } from "../src/modules/short-videos/server/store.js";
import { createRequestHandler } from "../src/platform/server/http-app.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson, sendText } from "../src/platform/server/responses.js";

const args = process.argv.slice(2);
assert(args.every((arg) => arg === "--legacy-page-total"), "known arguments");
const createLegacyCountStore = await legacyCountStoreFactory();
const createShortVideoStore = args.includes("--legacy-page-total")
  ? createLegacyCountStore
  : createCurrentShortVideoStore;

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-video-collections-"));
const dbPath = path.join(tempRoot, "short-videos.sqlite");
const collectionSummarySelect = `
  SELECT
    collection.id,
    collection.name,
    collection.sort_order,
    collection.created_at,
    collection.updated_at,
    COUNT(video.id) AS item_count,
    COALESCE(MAX(CASE WHEN video.id IS NOT NULL THEN item.added_at ELSE '' END), '') AS latest_added_at
  FROM short_video_collections collection
  LEFT JOIN short_video_collection_items item ON item.collection_id = collection.id
`;
const legacyCollectionSummaryJoin = "LEFT JOIN short_video_catalog video ON video.id = item.video_id";
const optimizedCollectionSummaryJoin = "LEFT JOIN short_videos video ON video.id = item.video_id";
const store = createShortVideoStore({
  dbPath,
  coverDbPath: path.join(tempRoot, "short-video-covers.sqlite"),
  roots: [],
  skipStartupMaintenance: true
});

try {
  const fixtures = verifyStoreContract();
  await verifyRouteContract(fixtures);
  await verifyBusyContract(fixtures);
  await verifyInjectedBusyPhases();
  verifyLegacyMigration();
  await verifyCreateReplay();
  console.log("short-video-collections: ok (cursor, native offset fallback, detail, constraints, concurrency, busy)");
} finally {
  store.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

function verifyStoreContract() {
  assert.deepEqual(store.listCollections(), { collections: [], total: 0 });
  const db = openFixtureDatabase(dbPath);
  try {
    insertFixtureVideo(db, "fixture-video-a", "10000001", "Fixture A");
    insertFixtureVideo(db, "fixture-video-b", "10000002", "Fixture B");
    insertFixtureVideo(db, "fixture-video-c", "10000003", "Fixture C");
    insertFixtureVideo(db, "fixture-outsider", "10000004", "Fixture outsider");
  } finally {
    db.close();
  }
  verifyCollectionSummaryQueryEquivalence();
  verifyCollectionPageCountReuse();

  assert.throws(() => store.createCollection({ name: "  " }), statusError(400));
  assert.throws(() => store.createCollection({ name: "x".repeat(41) }), statusError(400));

  const watchLater = store.createCollection({ name: "  稍后\u3000看  " }).collection;
  assert.equal(watchLater.name, "稍后 看", "collection names must normalize width and whitespace");
  assert.match(watchLater.id, /^svc_[a-f0-9]{32}$/);
  assert.throws(() => store.createCollection({ name: "稍后 看" }), statusError(409));
  assert.throws(() => store.createCollection({ name: "稍后 看\t" }), statusError(409));

  const favorites = store.createCollection({ name: "Favorites" }).collection;
  assert.throws(() => store.createCollection({ name: "favorites" }), statusError(409));
  assert.equal(store.renameCollection(favorites.id, { name: "FAVORITES" }).collection.name, "FAVORITES");
  assert.equal(store.renameCollection(favorites.id, { name: "旅行" }).collection.name, "旅行");
  assert.throws(() => store.renameCollection("collections", { name: "保留 ID" }), statusError(400));
  assert.throws(() => store.renameCollection("bad/id", { name: "非法" }), statusError(400));
  assert.throws(() => store.renameCollection("missing-list", { name: "不存在" }), statusError(404));

  const firstAdd = store.addCollectionVideo(watchLater.id, "10000001");
  assert.equal(firstAdd.added, true);
  assert.equal(firstAdd.videoId, "fixture-video-a", "aweme ids must resolve to canonical video ids");
  const duplicateAdd = store.addCollectionVideo(watchLater.id, "fixture-video-a");
  assert.equal(duplicateAdd.added, false, "adding the same video twice must be idempotent");
  assert.equal(duplicateAdd.addedAt, firstAdd.addedAt, "idempotent add must preserve the original timestamp");
  store.addCollectionVideo(watchLater.id, "fixture-video-b");
  assert.throws(() => store.addCollectionVideo(watchLater.id, "unknown-video"), statusError(404));
  assert.throws(() => store.addCollectionVideo("unknown-list", "fixture-video-a"), statusError(404));

  verifyCursorSnapshot(watchLater);
  verifyCollectionDetail(watchLater);
  verifyDatabaseConstraints(watchLater);

  const removed = store.removeCollectionVideo(watchLater.id, "fixture-video-a");
  assert.equal(removed.removed, true);
  assert.equal(store.removeCollectionVideo(watchLater.id, "fixture-video-a").removed, false, "remove must be idempotent");
  assert.throws(() => store.removeCollectionVideo(watchLater.id, "unknown-video"), statusError(404));
  store.addCollectionVideo(watchLater.id, "fixture-video-a");

  const cascadeDb = openFixtureDatabase(dbPath);
  try {
    cascadeDb.prepare("DELETE FROM short_videos WHERE id = ?").run("fixture-video-a");
    assert.equal(cascadeDb.prepare(`
      SELECT COUNT(*) AS count FROM short_video_collection_items
      WHERE collection_id = ? AND video_id = ?
    `).get(watchLater.id, "fixture-video-a").count, 0, "video FK must cascade collection membership");
  } finally {
    cascadeDb.close();
  }
  for (const method of ["addCollectionVideo", "removeCollectionVideo"]) {
    assert.throws(() => store[method](watchLater.id, "fixture-video-a"), {
      statusCode: 404, message: "没有找到这个短视频"
    });
  }

  const deleted = store.deleteCollection(watchLater.id);
  assert.equal(deleted.removedItems, 2);
  assert.throws(() => store.listCollectionVideos(watchLater.id), statusError(404));
  assert.throws(() => store.deleteCollection(watchLater.id), statusError(404));
  return { busyCollection: favorites, outsiderId: "fixture-outsider" };
}

function verifyCollectionSummaryQueryEquivalence() {
  const empty = store.createCollection({ name: "摘要空清单" }).collection;
  const first = store.createCollection({ name: "摘要第一清单" }).collection;
  const second = store.createCollection({ name: "摘要第二清单" }).collection;
  assertCollectionSummaryQueriesEquivalent("empty and multiple collections");

  store.addCollectionVideo(first.id, "fixture-video-a");
  store.addCollectionVideo(first.id, "fixture-video-b");
  store.addCollectionVideo(second.id, "fixture-video-c");
  setCollectionItemAddedAt(first.id, "fixture-video-a", "2026-02-01T00:00:00.000Z");
  setCollectionItemAddedAt(first.id, "fixture-video-b", "2026-02-02T00:00:00.000Z");
  assertCollectionSummaryQueriesEquivalent("normal memberships");

  insertOrphanCollectionItem(first.id, "fixture-orphan-video", "2099-01-01T00:00:00.000Z");
  assertCollectionSummaryQueriesEquivalent("orphan membership");

  const db = openFixtureDatabase(dbPath);
  try {
    db.prepare("UPDATE short_video_collections SET sort_order = ? WHERE id = ?").run(20, empty.id);
    db.prepare("UPDATE short_video_collections SET sort_order = ? WHERE id = ?").run(-10, second.id);
  } finally {
    db.close();
  }
  const sorted = assertCollectionSummaryQueriesEquivalent("sort order");
  assert.deepEqual(sorted.map((row) => row.id), [second.id, first.id, empty.id]);

  store.removeCollectionVideo(first.id, "fixture-video-b");
  assertCollectionSummaryQueriesEquivalent("remove membership");
  store.deleteCollection(first.id);
  assertCollectionSummaryQueriesEquivalent("delete collection");
}

async function legacyCountStoreFactory() {
  const root = new URL("../src/modules/short-videos/server/", import.meta.url);
  const dataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  const absoluteImports = (source) => source.replace(/from\s+"(\.{1,2}\/[^\"]+)"/g,
    (_match, relative) => `from ${JSON.stringify(new URL(relative, root).href)}`);
  const sourceRepository = fs.readFileSync(new URL("collections-repository.js", root), "utf8").replaceAll("\r\n", "\n");
  const pageRevision = "const revision = collectionReadRevision(db);\n        const cached = collectionReadSnapshot;";
  assert.equal(sourceRepository.split(pageRevision).length, 2, "the legacy page control must disable only the page revision check");
  const repository = sourceRepository
    .replace(pageRevision, pageRevision.replace("collectionReadRevision(db)", "null"))
    .replace("const total = Number(collection.item_count || 0);", `const total = Number(db.prepare(\`
        SELECT COUNT(*) AS count
        FROM short_video_collection_items item
        JOIN short_video_catalog video ON video.id = item.video_id
        WHERE item.collection_id = ?
      \`).get(id)?.count || 0);`);
  const repositoryUrl = dataUrl(absoluteImports(repository));
  const source = absoluteImports(fs.readFileSync(new URL("store.js", root), "utf8"))
    .replace(JSON.stringify(new URL("collections-repository.js", root).href), JSON.stringify(repositoryUrl));
  return (await import(dataUrl(source))).createShortVideoStore;
}

function countedCollectionPage(work) {
  const prepare = DatabaseSync.prototype.prepare;
  let reads = 0;
  let schemaReads = 0;
  let revisionReads = 0;
  const queries = [];
  DatabaseSync.prototype.prepare = function(sql) {
    const statement = prepare.call(this, sql);
    return new Proxy(statement, {
      get(target, key) {
        const member = target[key];
        if ((key === "get" || key === "all") && typeof member === "function") {
          return (...values) => {
            if (/^\s*PRAGMA\s+(?:main|temp)\.schema_version\s*;?\s*$/i.test(sql)) schemaReads += 1;
            else if (sql.includes("FROM main.pragma_data_version")) revisionReads += 1;
            else reads += 1;
            queries.push(sql);
            return member.apply(target, values);
          };
        }
        return typeof member === "function" ? member.bind(target) : member;
      }
    });
  };
  try {
    return { page: work(), reads, schemaReads, revisionReads, queries };
  } finally {
    DatabaseSync.prototype.prepare = prepare;
  }
}

function verifyCollectionPageCountReuse() {
  const mixed = store.createCollection({ name: "计数混合清单" }).collection;
  const empty = store.createCollection({ name: "计数空清单" }).collection;
  const orphanOnly = store.createCollection({ name: "计数孤儿清单" }).collection;
  const ids = Array.from({ length: 24 }, (_item, index) => `count-video-${String(index).padStart(2, "0")}`);
  const db = openFixtureDatabase(dbPath);
  const legacy = createLegacyCountStore({ dbPath, coverDbPath: path.join(tempRoot, "short-video-covers.sqlite"),
    roots: [], skipStartupMaintenance: true, readOnly: true });
  try {
    const video = db.prepare(`
      INSERT INTO short_videos (id, aweme_id, source_path, title, visibility, status, media_type, metadata_json)
      VALUES (?, ?, '', ?, ?, ?, ?, ?)
    `);
    const membership = db.prepare(`
      INSERT INTO short_video_collection_items (collection_id, video_id, added_at) VALUES (?, ?, ?)
    `);
    db.exec("BEGIN IMMEDIATE");
    for (const [index, id] of ids.entries()) {
      const gallery = index % 3 === 0;
      video.run(id, id, `Count ${index}`, index % 2 ? "pending" : "local_only",
        index % 4 ? "normal" : "missing", gallery ? "gallery" : "video",
        gallery ? '{"fanhaoMedia":{"type":"gallery","galleryCount":1,"galleryItems":["image"]}}' : "{}");
      membership.run(mixed.id, id, `2026-02-${String(index % 4 + 1).padStart(2, "0")}`);
    }
    db.prepare("INSERT INTO short_video_users (id, nickname) VALUES ('count-author', '计数作者')").run();
    db.prepare("UPDATE short_videos SET owner_user_id = 'count-author' WHERE id = ?").run(ids[0]);
    db.prepare("INSERT INTO short_video_stats (video_id, digg_count) VALUES (?, 123)").run(ids[0]);
    for (const action of ["like", "collect", "dislike"]) {
      db.prepare(`INSERT INTO short_video_user_actions (local_user_id, video_id, action_type)
        VALUES ('local:self', ?, ?)`).run(ids[0], action);
    }
    db.prepare(`INSERT INTO short_video_watch_history (local_user_id, video_id, last_watched_at)
      VALUES ('local:self', ?, '2026')`).run(ids[0]);
    for (const type of ["video", "native_cover", "ffmpeg_cover", "cover", "music"]) {
      db.prepare("INSERT INTO short_video_assets (id, video_id, asset_type) VALUES (?, ?, ?)")
        .run(`count-asset-${type}`, ids[0], type);
    }
    db.prepare("INSERT OR REPLACE INTO short_video_sounds (video_id, sound_key) VALUES (?, 'count-sound')").run(ids[0]);
    db.exec("COMMIT");
    db.exec("PRAGMA foreign_keys = OFF");
    membership.run(mixed.id, "count-orphan", "2099");
    membership.run(orphanOnly.id, "count-orphan", "2099");
    db.exec("PRAGMA foreign_keys = ON");

    // Compare actual store responses with only the old total query restored.
    // The page, mapper, cursor and transaction code are shared production code.
    for (const collection of [mixed, empty, orphanOnly]) {
      for (const limit of [1, 7, 120]) for (const offset of [0, 2, 22, 30]) {
        const url = new URL(`http://fixture/collection?limit=${limit}&offset=${offset}`);
        const expected = legacy.listCollectionVideos(collection.id, url);
        const actual = store.listCollectionVideos(collection.id, url);
        assert.deepEqual(actual, expected, "collection count reuse must preserve the full offset response");
        assert.equal(JSON.stringify(actual), JSON.stringify(expected), "offset JSON order must remain unchanged");
        assert.equal(actual.total, collection.id === mixed.id ? 24 : 0, "pending/gallery/missing records count; orphan memberships do not");
        if (expected.nextCursor) {
          const next = new URL("http://fixture/collection?offset=999999");
          next.searchParams.set("limit", String(limit));
          next.searchParams.set("cursor", expected.nextCursor);
          const nextExpected = legacy.listCollectionVideos(collection.id, next);
          const nextActual = store.listCollectionVideos(collection.id, next);
          assert.deepEqual(nextActual, nextExpected, "collection count reuse must preserve cursor continuation");
          assert.equal(JSON.stringify(nextActual), JSON.stringify(nextExpected), "cursor JSON order must remain unchanged");
        }
      }
    }
    const pageUrl = new URL("http://fixture/collection?limit=7");
    legacy.listCollectionVideos(mixed.id, pageUrl);
    const oldCount = countedCollectionPage(() => legacy.listCollectionVideos(mixed.id, pageUrl));
    assert.equal(oldCount.reads, 4, "legacy page count control must perform four reads");
    assert.equal(oldCount.schemaReads, 2, "warm projection keeps both schema identity probes visible");
    // Start a new revision after the equivalence matrix has warmed these IDs.
    db.prepare("UPDATE short_video_collections SET updated_at = ? WHERE id = ?").run("2026-04-30T00:00:00.000Z", mixed.id);
    const collections = [mixed, empty, orphanOnly];
    const coldPages = collections.map(collection => countedCollectionPage(() => store.listCollectionVideos(collection.id, pageUrl)));
    for (const [index, collection] of collections.entries()) {
      const cold = coldPages[index];
      const warm = countedCollectionPage(() => store.listCollectionVideos(collection.id, pageUrl));
      assert.deepEqual(warm.page, cold.page);
      assert.equal(cold.reads, 3, "collection page must use three reads without a second total aggregate");
      assert.equal(warm.reads, 2, "returning to a warm collection skips the remaining aggregate");
      assert.equal(warm.schemaReads, 2, "count reuse retains both projection schema probes");
      assert.equal(warm.revisionReads, 1, "count reuse verifies the main revision and table sources together");
    }
    const duplicate = countedCollectionPage(() => store.addCollectionVideo(mixed.id, ids[0]));
    assert.deepEqual(duplicate.page, { added: false, collectionId: mixed.id, videoId: ids[0], addedAt: "2026-02-01" });
    const removed = countedCollectionPage(() => store.removeCollectionVideo(mixed.id, ids[0]));
    assert.deepEqual(removed.page, { removed: true, collectionId: mixed.id, videoId: ids[0] });
    for (const mutation of [duplicate, removed]) {
      const ownershipReads = mutation.queries.filter(sql => /FROM short_video_collections\b/u.test(sql));
      assert.equal(ownershipReads.length, 1, "membership writes use one collection ownership point read");
      assert.match(ownershipReads[0], /WHERE id = \? AND local_user_id = \?/u);
      assert.doesNotMatch(ownershipReads[0], /JOIN|COUNT|MAX/u, "membership writes never aggregate unrelated items under the writer lock");
    }
    assert.equal(store.listCollectionVideos(mixed.id, pageUrl).total, 23, "the original list still counts live memberships after a write");

    db.exec(`INSERT INTO short_video_collections (id, local_user_id, name, normalized_name)
      VALUES ('private-other-collection', 'local:other', 'Private Other', 'private other')`);
    try {
      for (const method of ["addCollectionVideo", "removeCollectionVideo"]) {
        assert.throws(() => store[method]("private-other-collection", ids[0]), {
          statusCode: 404, message: "没有找到这个清单"
        });
        assert.throws(() => store[method]("missing-collection", "missing-video"), {
          statusCode: 404, message: "没有找到这个清单"
        });
      }
    } finally {
      db.exec("DELETE FROM short_video_collections WHERE id = 'private-other-collection'");
    }
  } finally {
    legacy.close();
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    for (const collection of [mixed, empty, orphanOnly]) store.deleteCollection(collection.id);
    const cleanup = openFixtureDatabase(dbPath);
    try {
      const placeholders = ids.map(() => "?").join(", ");
      for (const [table, key] of [["short_video_stats", "video_id"], ["short_video_user_actions", "video_id"],
        ["short_video_watch_history", "video_id"], ["short_video_assets", "video_id"], ["short_video_sounds", "video_id"], ["short_videos", "id"]]) {
        cleanup.prepare(`DELETE FROM ${table} WHERE ${key} IN (${placeholders})`).run(...ids);
      }
      cleanup.prepare("DELETE FROM short_video_users WHERE id = 'count-author'").run();
    } finally { cleanup.close(); }
  }
}

function assertCollectionSummaryQueriesEquivalent(stage) {
  const db = openFixtureDatabase(dbPath);
  try {
    const legacy = db.prepare(`
      ${collectionSummarySelect}
      ${legacyCollectionSummaryJoin}
      WHERE collection.local_user_id = ?
      GROUP BY collection.id
      ORDER BY collection.sort_order ASC, collection.created_at ASC, collection.id ASC
    `).all("local:self");
    const optimized = db.prepare(`
      ${collectionSummarySelect}
      ${optimizedCollectionSummaryJoin}
      WHERE collection.local_user_id = ?
      GROUP BY collection.id
      ORDER BY collection.sort_order ASC, collection.created_at ASC, collection.id ASC
    `).all("local:self");
    assert.deepEqual(optimized, legacy, `${stage}: optimized list summary must match the catalog query`);
    for (const collection of legacy) {
      const legacyById = db.prepare(`
        ${collectionSummarySelect}
        ${legacyCollectionSummaryJoin}
        WHERE collection.id = ? AND collection.local_user_id = ?
        GROUP BY collection.id
      `).get(collection.id, "local:self");
      const optimizedById = db.prepare(`
        ${collectionSummarySelect}
        ${optimizedCollectionSummaryJoin}
        WHERE collection.id = ? AND collection.local_user_id = ?
        GROUP BY collection.id
      `).get(collection.id, "local:self");
      assert.deepEqual(optimizedById, legacyById, `${stage}: optimized require summary must match the catalog query`);
    }
    return optimized;
  } finally {
    db.close();
  }
}

function setCollectionItemAddedAt(collectionId, videoId, addedAt) {
  const db = openFixtureDatabase(dbPath);
  try {
    db.prepare(`
      UPDATE short_video_collection_items SET added_at = ?
      WHERE collection_id = ? AND video_id = ?
    `).run(addedAt, collectionId, videoId);
  } finally {
    db.close();
  }
}

function insertOrphanCollectionItem(collectionId, videoId, addedAt) {
  const db = openFixtureDatabase(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare(`
      INSERT INTO short_video_collection_items (collection_id, video_id, added_at)
      VALUES (?, ?, ?)
    `).run(collectionId, videoId, addedAt);
  } finally {
    db.close();
  }
}

function verifyCursorSnapshot(collection) {
  const writer = openFixtureDatabase(dbPath);
  try {
    writer.prepare(`
      UPDATE short_video_collection_items SET added_at = ?
      WHERE collection_id = ? AND video_id = ?
    `).run("2026-01-01T00:00:00.000Z", collection.id, "fixture-video-a");
    writer.prepare(`
      UPDATE short_video_collection_items SET added_at = ?
      WHERE collection_id = ? AND video_id = ?
    `).run("2026-01-02T00:00:00.000Z", collection.id, "fixture-video-b");
    let insertedDuringSnapshot = false;
    const prepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function(sql) {
      if (!insertedDuringSnapshot && this !== writer && this.isTransaction && sql.includes("ORDER BY item.added_at DESC")) {
        insertedDuringSnapshot = true;
        writer.prepare(`
          INSERT INTO short_video_collection_items (collection_id, video_id, added_at)
          VALUES (?, ?, ?)
        `).run(collection.id, "fixture-video-c", "2026-01-03T00:00:00.000Z");
      }
      return prepare.call(this, sql);
    };
    let firstPage;
    try {
      firstPage = store.listCollectionVideos(
        collection.id,
        new URL("http://fixture/api/short-videos/collections/list/videos?limit=1")
      );
    } finally {
      DatabaseSync.prototype.prepare = prepare;
    }
    assert.equal(insertedDuringSnapshot, true, "the writer must commit during the read transaction");
    assert.equal(firstPage.total, 2, "COUNT and rows must share the pre-insert read snapshot");
    assert.equal(firstPage.count, 1);
    assert.equal(firstPage.hasMore, true);
    assert.ok(firstPage.nextCursor);
    assert.equal(firstPage.videos[0].id, "fixture-video-b", "a concurrent front insert must not shift the page");

    const secondUrl = new URL("http://fixture/api/short-videos/collections/list/videos?limit=1");
    secondUrl.searchParams.set("cursor", firstPage.nextCursor);
    secondUrl.searchParams.set("offset", "999999");
    const secondPage = store.listCollectionVideos(collection.id, secondUrl);
    assert.equal(secondPage.videos[0].id, "fixture-video-a");
    assert.equal(secondPage.offset, 0, "a valid keyset cursor must take precedence over fallback offset");
    assert.equal(secondPage.hasMore, false);
    assert.equal(new Set([...firstPage.videos, ...secondPage.videos].map((video) => video.id)).size, 2);
    assert.equal(store.listCollectionVideos(collection.id).videos[0].id, "fixture-video-c", "refresh must reveal the concurrent insert");
    assert.throws(() => store.listCollectionVideos(
      collection.id,
      new URL("http://fixture/api/short-videos/collections/list/videos?cursor=not-a-valid-cursor")
    ), statusError(400));
  } finally {
    writer.close();
  }
}

function verifyCollectionDetail(collection) {
  assert.throws(() => store.collectionVideoDetail(collection.id, "fixture-outsider"), statusError(404));
  const many = store.createCollection({ name: "分页详情" }).collection;
  const db = openFixtureDatabase(dbPath);
  try {
    db.exec("BEGIN IMMEDIATE");
    const insertItem = db.prepare(`
      INSERT INTO short_video_collection_items (collection_id, video_id, added_at)
      VALUES (?, ?, ?)
    `);
    for (let index = 0; index < 52; index += 1) {
      const id = `many-video-${String(index).padStart(2, "0")}`;
      insertFixtureVideo(db, id, `2000${String(index).padStart(4, "0")}`, `Many ${index}`);
      insertItem.run(many.id, id, new Date(Date.UTC(2026, 1, 1, 0, 0, index)).toISOString());
    }
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally {
    db.close();
  }
  const firstPage = store.listCollectionVideos(many.id);
  assert.equal(firstPage.videos.length, 48);
  assert.equal(firstPage.videos.some((video) => video.id === "many-video-01"), false);
  const nativeFallback = store.listCollectionVideos(
    many.id,
    new URL("http://fixture/api/short-videos/collections/list/videos?offset=36&limit=10")
  );
  assert.equal(nativeFallback.offset, 36, "Native no-cursor recovery must echo its bounded offset");
  assert.deepEqual(
    nativeFallback.videos.map((video) => video.id),
    Array.from({ length: 10 }, (_, index) => `many-video-${String(15 - index).padStart(2, "0")}`),
    "Native no-cursor recovery must continue from the emitted WebView slice boundary"
  );
  assert.ok(nativeFallback.nextCursor, "a non-final offset fallback page must convert subsequent requests back to keyset pagination");
  const boundedFallback = store.listCollectionVideos(
    many.id,
    new URL("http://fixture/api/short-videos/collections/list/videos?offset=-10&limit=999")
  );
  assert.equal(boundedFallback.offset, 0, "fallback offset must be clamped to the collection start");
  assert.equal(boundedFallback.limit, 120, "fallback requests must retain the collection API page-size ceiling");
  const maximumFallback = store.listCollectionVideos(
    many.id,
    new URL("http://fixture/api/short-videos/collections/list/videos?offset=1000001&limit=1")
  );
  assert.equal(maximumFallback.offset, 1_000_000, "fallback offset must have a finite scan budget");
  assert.equal(maximumFallback.videos.length, 0);
  const afterNativeFallbackUrl = new URL("http://fixture/api/short-videos/collections/list/videos?offset=1&limit=10");
  afterNativeFallbackUrl.searchParams.set("cursor", nativeFallback.nextCursor);
  const afterNativeFallback = store.listCollectionVideos(many.id, afterNativeFallbackUrl);
  assert.equal(afterNativeFallback.offset, 0, "cursor continuation after fallback must ignore any stale offset");
  assert.deepEqual(
    afterNativeFallback.videos.map((video) => video.id),
    ["many-video-05", "many-video-04", "many-video-03", "many-video-02", "many-video-01", "many-video-00"],
    "cursor continuation after fallback must have no gap or duplicate"
  );
  const deepMember = store.collectionVideoDetail(many.id, "many-video-01");
  assert.equal(deepMember.video.id, "many-video-01", "detail must resolve a member beyond the first page");
  assert.equal(deepMember.prevId, "many-video-02");
  assert.equal(deepMember.nextId, "many-video-00");
  assert.equal(deepMember.prevVideo.id, "many-video-02");
  assert.equal(deepMember.nextVideo.id, "many-video-00");

  const cascadeDb = openFixtureDatabase(dbPath);
  try {
    cascadeDb.prepare("DELETE FROM short_video_collections WHERE id = ?").run(many.id);
    assert.equal(cascadeDb.prepare(`
      SELECT COUNT(*) AS count FROM short_video_collection_items WHERE collection_id = ?
    `).get(many.id).count, 0, "collection FK must cascade membership");
  } finally {
    cascadeDb.close();
  }
}

function verifyDatabaseConstraints(collection) {
  const db = openFixtureDatabase(dbPath);
  try {
    assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
    const foreignKeys = db.prepare("PRAGMA foreign_key_list(short_video_collection_items)").all();
    assert.deepEqual(
      new Set(foreignKeys.map((row) => `${row.from}:${row.table}:${row.on_delete}`)),
      new Set(["collection_id:short_video_collections:CASCADE", "video_id:short_videos:CASCADE"])
    );
    assert.throws(() => db.prepare(`
      INSERT INTO short_video_collections (
        id, local_user_id, name, normalized_name, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("svc_duplicate_fixture", "local:self", "duplicate", "稍后 看", 99, "", ""), /UNIQUE constraint failed/i);
    assert.ok(collection.id);
  } finally {
    db.close();
  }
}

async function verifyRouteContract(fixtures) {
  const calls = [];
  const mutationEvents = [];
  const fixtureStore = {
    listCollections() {
      calls.push("list");
      return { collections: [], total: 0 };
    },
    createCollection(body) {
      calls.push(["create", body]);
      return { collection: { id: "svc_fixture", name: body.name } };
    },
    renameCollection(collectionId, body) {
      calls.push(["rename", collectionId, body]);
      return { collection: { id: collectionId, name: body.name } };
    },
    deleteCollection(collectionId) {
      calls.push(["delete", collectionId]);
      return { ok: true, id: collectionId };
    },
    listCollectionVideos(collectionId, url) {
      calls.push([
        "videos",
        collectionId,
        url.searchParams.get("cursor"),
        url.searchParams.get("offset"),
        url.searchParams.get("limit")
      ]);
      return { collection: { id: collectionId }, videos: [], total: 0, offset: 0 };
    },
    collectionVideoDetail(collectionId, videoId) {
      calls.push(["detail", collectionId, videoId]);
      return { collection: { id: collectionId }, video: { id: videoId }, prevId: "", nextId: "" };
    },
    addCollectionVideo(collectionId, videoId) {
      calls.push(["add", collectionId, videoId]);
      return { added: true, collectionId, videoId };
    },
    removeCollectionVideo(collectionId, videoId) {
      calls.push(["remove", collectionId, videoId]);
      return { removed: true, collectionId, videoId };
    },
    videoDetail(videoId) {
      calls.push(["video-detail", videoId]);
      return { video: { id: videoId } };
    }
  };

  const routeOptions = { onMutation: () => mutationEvents.push("mutation") };
  const listed = await invokeRoute({ method: "GET", pathname: "/api/short-videos/collections", store: fixtureStore, ...routeOptions });
  assert.equal(listed.status, 200);
  assert.deepEqual(calls, ["list"]);
  const reservedVideoDetail = await invokeRoute({
    method: "GET",
    pathname: "/api/short-videos/videos/collections",
    store: fixtureStore
  });
  assert.equal(reservedVideoDetail.status, 200);
  assert.deepEqual(calls.at(-1), ["video-detail", "collections"], "the explicit detail API must not collide with the collection index");

  let gateCalls = 0;
  const gate = () => {
    gateCalls += 1;
    return true;
  };
  assert.equal((await invokeRoute({
    method: "POST",
    pathname: "/api/short-videos/collections",
    body: { name: "API fixture" },
    store: fixtureStore,
    requireLocalAdmin: gate,
    ...routeOptions
  })).status, 201);
  assert.equal((await invokeRoute({
    method: "PATCH",
    pathname: "/api/short-videos/collections/svc_fixture",
    body: { name: "Renamed" },
    store: fixtureStore,
    requireLocalAdmin: gate,
    ...routeOptions
  })).status, 200);
  const videos = await invokeRoute({
    method: "GET",
    pathname: "/api/short-videos/collections/svc_fixture/videos?cursor=fixture-cursor&offset=36&limit=48",
    store: fixtureStore,
    ...routeOptions
  });
  assert.equal(videos.status, 200);
  assert.deepEqual(
    calls.at(-1),
    ["videos", "svc_fixture", "fixture-cursor", "36", "48"],
    "the collection route must preserve cursor, bounded offset fallback, and limit for repository precedence"
  );
  const detail = await invokeRoute({
    method: "GET",
    pathname: "/api/short-videos/collections/svc_fixture/videos/fixture-video-b",
    store: fixtureStore,
    ...routeOptions
  });
  assert.equal(detail.status, 200);
  assert.deepEqual(calls.at(-1), ["detail", "svc_fixture", "fixture-video-b"]);
  assert.equal((await invokeRoute({
    method: "PUT",
    pathname: "/api/short-videos/collections/svc_fixture/videos/fixture-video-b",
    store: fixtureStore,
    requireLocalAdmin: gate,
    ...routeOptions
  })).status, 200);
  assert.equal((await invokeRoute({
    method: "DELETE",
    pathname: "/api/short-videos/collections/svc_fixture/videos/fixture-video-b",
    store: fixtureStore,
    requireLocalAdmin: gate,
    ...routeOptions
  })).status, 200);
  assert.equal((await invokeRoute({
    method: "DELETE",
    pathname: "/api/short-videos/collections/svc_fixture",
    store: fixtureStore,
    requireLocalAdmin: gate,
    ...routeOptions
  })).status, 200);
  assert.equal(gateCalls, 5, "every collection mutation must pass through the trusted same-origin gate");
  assert.equal(mutationEvents.length, 5, "only successful collection mutations must retain one mutation event each");

  const outsider = await invokeRoute({
    method: "GET",
    pathname: `/api/short-videos/collections/${fixtures.busyCollection.id}/videos/${fixtures.outsiderId}`,
    store
  });
  assert.equal(outsider.status, 404, "the real route must reject a non-member detail request");
  const membershipRoute = `/api/short-videos/collections/${fixtures.busyCollection.id}/videos/${fixtures.outsiderId}`;
  const added = await invokeRoute({ method: "PUT", pathname: membershipRoute, store });
  assert.equal(added.status, 200);
  assert.deepEqual(added.payload, { added: true, collectionId: fixtures.busyCollection.id,
    videoId: fixtures.outsiderId, addedAt: added.payload.addedAt });
  const removed = await invokeRoute({ method: "DELETE", pathname: membershipRoute, store });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.payload, { removed: true, collectionId: fixtures.busyCollection.id, videoId: fixtures.outsiderId });
  assert.equal((await invokeRoute({
    method: "GET",
    pathname: "/api/short-videos/collections/%ZZ/videos",
    store: fixtureStore
  })).status, 400);

  const blockedCallsBefore = calls.length;
  const blocked = await invokeRoute({
    method: "POST",
    pathname: "/api/short-videos/collections",
    body: { name: "Blocked" },
    store: fixtureStore,
    requireLocalAdmin: (_req, res) => {
      res.blocked = true;
      return false;
    }
  });
  assert.equal(blocked.response.blocked, true);
  assert.equal(blocked.status, null);
  assert.equal(calls.length, blockedCallsBefore);

  const busyError = Object.assign(new Error("短视频数据库正忙，请稍后重试"), {
    statusCode: 503,
    retryable: true
  });
  const busyResponse = await invokeRoute({
    method: "GET",
    pathname: "/api/short-videos/collections",
    store: { listCollections() { throw busyError; } }
  });
  assert.equal(busyResponse.status, 503);
  assert.deepEqual(
    busyResponse.payload,
    { error: "短视频数据库正忙，请稍后重试", retryable: true },
    "only a sanitized BUSY wrapper may advertise retryability"
  );

  for (const fixture of [
    { error: new Error("database disk image is malformed"), status: 503 },
    { error: Object.assign(new Error("permanent service failure"), { statusCode: 503 }), status: 503 },
    { error: Object.assign(new Error("server failure"), { statusCode: 500 }), status: 500 },
    { error: Object.assign(new Error("name conflict"), { statusCode: 409 }), status: 409 }
  ]) {
    const response = await invokeRoute({
      method: "GET",
      pathname: "/api/short-videos/collections",
      store: { listCollections() { throw fixture.error; } }
    });
    assert.equal(response.status, fixture.status);
    assert.equal(Object.hasOwn(response.payload || {}, "retryable"), false, `HTTP ${fixture.status} must not invent retryability`);
  }
}

async function verifyBusyContract({ busyCollection }) {
  const locker = openFixtureDatabase(dbPath);
  locker.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
  const startedAt = performance.now();
  try {
    const response = await invokeRoute({
      method: "PATCH",
      pathname: `/api/short-videos/collections/${busyCollection.id}`,
      body: { name: "锁测试" },
      store,
      requireLocalAdmin: () => true
    });
    assert.equal(response.status, 503);
    assert.equal(response.payload.retryable, true);
    assert.equal(response.payload.error, "短视频数据库正忙，请稍后重试");
    assert.ok(performance.now() - startedAt < 250, "one locked collection mutation must keep a sub-250ms server budget");
  } finally {
    locker.exec("ROLLBACK");
    locker.close();
  }
}

async function verifyInjectedBusyPhases() {
  const phasePath = path.join(tempRoot, "busy-phases.sqlite");
  let failurePhase = "";
  let phaseDatabase = null;
  const phaseStore = createShortVideoStore({
    dbPath: phasePath,
    coverDbPath: path.join(tempRoot, "busy-phases-covers.sqlite"),
    roots: [],
    skipStartupMaintenance: true
  });
  phaseStore.listCollections();
  const { exec, prepare } = DatabaseSync.prototype;
  const isPhaseDatabase = database => path.resolve(database.location() || "") === phasePath;
  DatabaseSync.prototype.exec = function(sql) {
    if (isPhaseDatabase(this)) {
      if (failurePhase === "begin" && sql === "BEGIN IMMEDIATE") {
        phaseDatabase = this;
        throw Object.assign(new Error("SQLITE_BUSY while beginning fixture transaction"), { code: "SQLITE_BUSY" });
      }
      if (failurePhase === "commit" && sql === "COMMIT") {
        phaseDatabase = this;
        throw Object.assign(new Error("database table is locked near short_video_collections fixture SQL"), { errno: 5 });
      }
    }
    return exec.call(this, sql);
  };
  DatabaseSync.prototype.prepare = function(sql) {
    if (failurePhase === "middle" && isPhaseDatabase(this) && /^\s*INSERT INTO short_video_collections\s*\(/.test(sql)) {
      phaseDatabase = this;
      throw Object.assign(new Error("fixture SQL must never cross the HTTP boundary"), { errcode: 5 });
    }
    return prepare.call(this, sql);
  };
  const startedAt = performance.now();
  try {
    for (const phase of ["begin", "middle", "commit"]) {
      failurePhase = phase;
      const response = await invokeRoute({
        method: "POST",
        pathname: "/api/short-videos/collections",
        body: { name: `busy-${phase}` },
        store: phaseStore,
        requireLocalAdmin: () => true
      });
      assert.equal(response.status, 503, `${phase} busy failures must be retryable service-unavailable responses`);
      assert.deepEqual(response.payload, {
        error: "短视频数据库正忙，请稍后重试",
        retryable: true
      });
      assert.equal(phaseDatabase?.isTransaction, false, `${phase} failure must not leave a transaction open`);
      assert.doesNotMatch(JSON.stringify(response.payload), /SELECT|INSERT|UPDATE|DELETE|short_video_collections|fixture SQL/i);
      failurePhase = "";
      assert.equal(phaseStore.listCollections().total, 0, `${phase} failure must roll back all collection writes`);
    }
    assert.ok(performance.now() - startedAt < 2500, "BEGIN/middle/COMMIT busy retries must have a bounded total wait budget");
    const recovered = phaseStore.createCollection({ name: "事务已恢复" }).collection;
    assert.equal(recovered.name, "事务已恢复");
    const writer = openFixtureDatabase(phasePath);
    try { insertFixtureVideo(writer, "fixture-busy-item", "10000101", "Fixture busy item"); }
    finally { writer.close(); }
    const membership = `/api/short-videos/collections/${recovered.id}/videos/fixture-busy-item`;
    failurePhase = "commit";
    assert.equal((await invokeRoute({ method: "PUT", pathname: membership, store: phaseStore })).status, 503);
    assert.equal(phaseDatabase.isTransaction, false);
    failurePhase = "";
    assert.equal(phaseStore.listCollectionVideos(recovered.id).total, 0, "membership rollbacks leave no item");
    assert.equal((await invokeRoute({ method: "PUT", pathname: membership, store: phaseStore })).status, 200);
    assert.equal(phaseStore.listCollectionVideos(recovered.id).total, 1, "successful retry commits once");
  } finally {
    DatabaseSync.prototype.exec = exec;
    DatabaseSync.prototype.prepare = prepare;
    phaseStore.close();
  }
}

function verifyLegacyMigration() {
  const legacyPath = path.join(tempRoot, "legacy-short-videos.sqlite");
  const legacyOptions = {
    dbPath: legacyPath,
    coverDbPath: path.join(tempRoot, "legacy-short-video-covers.sqlite"),
    roots: [],
    skipStartupMaintenance: true
  };
  const freshStore = createShortVideoStore(legacyOptions);
  freshStore.listCollections();
  freshStore.close();
  const legacy = new DatabaseSync(legacyPath);
  try {
    legacy.exec(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE short_video_collection_items;
      DROP TABLE short_video_collections;
      CREATE TABLE short_video_collections (
        id TEXT PRIMARY KEY,
        local_user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE short_video_collection_items (
        collection_id TEXT NOT NULL,
        video_id TEXT NOT NULL,
        added_at TEXT NOT NULL DEFAULT '',
        PRIMARY KEY(collection_id, video_id)
      );
      INSERT INTO short_video_collections VALUES ('legacy-a', 'local:self', '  稍后　看 ', 0, '', '');
      INSERT INTO short_video_collections VALUES ('legacy-b', 'local:self', '稍后 看', 1, '', '');
      INSERT INTO short_video_collection_items VALUES ('legacy-a', 'missing-video', '');
      UPDATE short_video_meta SET value = 'legacy' WHERE key = 'schema_version';
    `);
  } finally {
    legacy.close();
  }
  const migrationDb = new DatabaseSync(legacyPath);
  try {
    migrationDb.exec("PRAGMA foreign_keys = OFF");
    assert.equal(migrationDb.prepare("PRAGMA foreign_keys").get().foreign_keys, 0);
    const exec = migrationDb.exec.bind(migrationDb);
    migrationDb.exec = sql => exec(sql.includes("CREATE TABLE short_video_collections_next")
      ? `${sql}\nCREATE TABLE short_video_collections (id TEXT);` : sql);
    try {
      assert.throws(() => ensureShortVideoCollectionSchema(migrationDb), /short_video_collections already exists/i,
        "a conflicting DDL statement must abort the whole migration");
    } finally {
      delete migrationDb.exec;
    }
    assert.equal(migrationDb.isTransaction, false, "failed collection DDL migration must not leak its transaction");
    assert.equal(migrationDb.prepare("PRAGMA foreign_keys").get().foreign_keys, 0, "failed migration must restore foreign_keys=OFF");
    assert.deepEqual(
      migrationDb.prepare("PRAGMA table_info(short_video_collections)").all().map((row) => row.name),
      ["id", "local_user_id", "name", "sort_order", "created_at", "updated_at"],
      "failed DDL migration must leave the original table intact"
    );
    assert.equal(migrationDb.prepare("SELECT COUNT(*) AS count FROM short_video_collections").get().count, 2);
    assert.equal(migrationDb.prepare("SELECT COUNT(*) AS count FROM short_video_collection_items").get().count, 1);
    assert.equal(migrationDb.prepare(`
      SELECT COUNT(*) AS count FROM sqlite_master
      WHERE type = 'table' AND name IN ('short_video_collections_next', 'short_video_collection_items_next')
    `).get().count, 0, "failed DDL migration must roll back both temporary tables");

    migrationDb.exec("PRAGMA foreign_keys = ON");
    ensureShortVideoCollectionSchema(migrationDb);
    assert.equal(migrationDb.prepare("PRAGMA foreign_keys").get().foreign_keys, 1, "successful migration must restore foreign_keys=ON");
    const finalForeignKeys = migrationDb.prepare("PRAGMA foreign_key_list(short_video_collection_items)").all();
    assert.deepEqual(
      new Set(finalForeignKeys.map((row) => `${row.from}:${row.table}:${row.to}:${row.on_delete}`)),
      new Set([
        "collection_id:short_video_collections:id:CASCADE",
        "video_id:short_videos:id:CASCADE"
      ]),
      "renamed collection item FKs must target the final production table names"
    );
    assert.equal(migrationDb.prepare("PRAGMA foreign_key_check").all().length, 0);
    assert.equal(migrationDb.prepare("SELECT COUNT(*) AS count FROM short_video_collection_items").get().count, 0, "legacy orphan memberships must not survive FK migration");
  } finally {
    migrationDb.close();
  }
  const migratedStore = createShortVideoStore(legacyOptions);
  try {
    const migrated = migratedStore.listCollections().collections;
    assert.equal(migrated.length, 2);
    assert.equal(new Set(migrated.map((collection) => collection.name.toLowerCase())).size, 2, "legacy duplicate names must migrate deterministically");
    const migratedWriter = openFixtureDatabase(legacyPath);
    try { insertFixtureVideo(migratedWriter, "fixture-migrated-item", "10000102", "Fixture migrated item"); }
    finally { migratedWriter.close(); }
    const added = migratedStore.addCollectionVideo("legacy-a", "fixture-migrated-item");
    assert.equal(added.added, true);
    assert.deepEqual(migratedStore.addCollectionVideo("legacy-a", "fixture-migrated-item"), { ...added, added: false });
    assert.deepEqual(migratedStore.removeCollectionVideo("legacy-a", "fixture-migrated-item"), {
      removed: true, collectionId: "legacy-a", videoId: "fixture-migrated-item"
    });
  } finally {
    migratedStore.close();
  }
}

function openFixtureDatabase(filePath) {
  const db = new DatabaseSync(filePath);
  db.exec("PRAGMA busy_timeout = 1000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
  return db;
}

function insertFixtureVideo(db, id, awemeId, title) {
  db.prepare(`
    INSERT INTO short_videos (id, aweme_id, title, source_path, published_at, liked_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, awemeId, title, `${id}.mp4`, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
}

async function invokeRoute({ method, pathname, body = {}, store: fixtureStore, requireLocalAdmin = () => true, onMutation = () => {} }) {
  const response = {};
  let sent = null;
  const handled = await routeShortVideoApi(
    { method },
    response,
    new URL(pathname, "http://fixture"),
    {
      notFound() {},
      onMutation,
      readJsonBody: async () => body,
      requireLocalAdmin,
      sendJson(_response, status, payload) {
        sent = { status, payload };
      },
      shortVideoStore: fixtureStore
    }
  );
  assert.equal(handled, true);
  return { status: sent?.status ?? null, payload: sent?.payload, response };
}

function statusError(statusCode) {
  return (error) => {
    assert.equal(error?.statusCode, statusCode);
    return true;
  };
}

async function verifyCreateReplay() {
  const replayPath = path.join(tempRoot, "create-replay.sqlite");
  const open = () => createShortVideoStore({
    dbPath: replayPath, coverDbPath: path.join(tempRoot, "create-replay-covers.sqlite"), roots: [], skipStartupMaintenance: true
  });
  let replayStore = open();
  const existing = replayStore.createCollection({ name: "旧版清单" });
  replayStore.close();
  const legacy = openFixtureDatabase(replayPath);
  try { legacy.exec("DROP TABLE IF EXISTS short_video_collection_creation_receipts"); } finally { legacy.close(); }
  replayStore = open();
  let physicalWrites = 0, mutations = 0, dropReceipt = true;
  const server = createServer(createRequestHandler({
    attachAccessAnalytics() {}, attachAccessLogger() {}, routeAuth() {}, routeMedia() {},
    requestCorsOrigin: () => "", requestAuthState(req) {
      const id = req.headers["x-fixture-user"];
      return { allowed: true, user: id ? { id, role: "admin" } : null };
    },
    routeApi(req, res, url) {
      return routeShortVideoApi(req, res, url, {
        requireLocalAdmin() {
          if (req.authenticatedUser) return true;
          sendJson(res, 403, { error: "fixture admin required" });
          return false;
        },
        shortVideoStore: replayStore,
        onMutation: () => { mutations++; },
        readJsonBody(request) { physicalWrites++; return readJsonBody(request); },
        sendJson(response, status, value) {
          if (status === 201 && dropReceipt) { dropReceipt = false; response.destroy(); return; }
          sendJson(response, status, value);
        }
      });
    },
    sendJson, sendText
  }));
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = `http://127.0.0.1:${server.address().port}/api/short-videos/collections`;
    const send = (body, owner = "first", expectedOwner = `account:${owner}`) => fetch(address, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", "Connection": "close",
        "X-Fixture-User": owner, "X-FanHao-Account-Owner": expectedOwner }
    });
    const lookup = (key, { videoId, owner = "first", expectedOwner = owner ? `account:${owner}` : "guest" } = {}) => {
      const url = new URL(`${address}/creation-receipts/${key}`);
      if (videoId !== undefined) url.searchParams.set("videoId", videoId);
      return fetch(url, { headers: { "X-Fixture-User": owner, "X-FanHao-Account-Owner": expectedOwner } });
    };
    const request = { name: "断线清单", idempotencyKey: "1".repeat(32) };
    const noDatabasePath = path.join(tempRoot, "missing-creation-receipts.sqlite");
    const unopened = replayStore;
    replayStore = createShortVideoStore({ dbPath: noDatabasePath, roots: [], skipStartupMaintenance: true });
    try {
      assert.equal((await lookup(request.idempotencyKey)).status, 404);
      assert.equal(fs.existsSync(noDatabasePath), false, "receipt lookup must not create a catalog");
    } finally { replayStore.close(); replayStore = unopened; }
    assert.equal((await lookup(request.idempotencyKey)).status, 404);
    const verifyUnmigrated = openFixtureDatabase(replayPath);
    try {
      assert.equal(verifyUnmigrated.prepare("SELECT 1 FROM sqlite_schema WHERE name='short_video_collection_creation_receipts'").get(), undefined,
        "receipt lookup must not migrate the legacy catalog");
    } finally { verifyUnmigrated.close(); }
    await assert.rejects(send(request), TypeError, "the first response must be lost after commit");
    const saved = replayStore.listCollections().collections.find(row => row.name === request.name);
    assert(saved?.id, "the transport failure must leave a committed collection");
    const replay = await send(request);
    assert.equal(replay.status, 201, "replaying the same operation must return its successful receipt");
    assert.deepEqual(await replay.json(), { collection: saved });
    assert.equal(physicalWrites, 2);
    assert.equal(mutations, 1, "an exact replay does not invalidate the collection catalogue again");
    assert.deepEqual(replayStore.listCollections().collections.map(row => row.id), [existing.collection.id, saved.id]);

    replayStore.close();
    replayStore = open();
    const readback = await lookup(request.idempotencyKey);
    assert.equal(readback.status, 200, "read-only lookup finds the committed create after reopen");
    assert.deepEqual(await readback.json(), { collection: saved });
    assert.equal(physicalWrites, 2, "lookup did not accept another mutation body");
    assert.equal(mutations, 1, "lookup did not invalidate the catalogue");
    assert.equal((await lookup(request.idempotencyKey, { owner: "second" })).status, 404);
    assert.equal((await lookup(request.idempotencyKey, { owner: "second", expectedOwner: "account:first" })).status, 409);
    assert.equal((await lookup(request.idempotencyKey, { owner: "" })).status, 403);
    assert.equal((await lookup("invalid")).status, 400);
    assert.equal((await lookup("a".repeat(32))).status, 404);
    const seed = openFixtureDatabase(replayPath);
    try { insertFixtureVideo(seed, "receipt-video", "99999111", "回执中的视频"); }
    finally { seed.close(); }
    const pendingVideo = { id: "receipt-video", title: "回执中的视频", added: false };
    assert.deepEqual(await (await lookup(request.idempotencyKey, { videoId: "receipt-video" })).json(), { collection: saved, video: pendingVideo });
    assert.deepEqual(await (await lookup(request.idempotencyKey, { videoId: "unknown-video" })).json(), { collection: saved, video: null });
    replayStore.addCollectionVideo(saved.id, "receipt-video");
    const locker = openFixtureDatabase(replayPath);
    try {
      locker.exec("BEGIN IMMEDIATE");
      const joined = await lookup(request.idempotencyKey, { videoId: "receipt-video" });
      assert.equal(joined.status, 200, "a committed receipt is readable while another connection holds the writer lock");
      assert.deepEqual((await joined.json()).video, { ...pendingVideo, added: true });
    } finally { locker.close(); }
    const current = replayStore.listCollections().collections.find(row => row.id === saved.id);
    const recovered = await send({ ...request, name: ` ${request.name} ` });
    assert.equal(recovered.status, 201);
    assert.deepEqual(await recovered.json(), { collection: current });
    assert.equal((await send({ ...request, name: "其他清单" })).status, 409, "one operation key cannot create a different collection");
    assert.equal((await send({ name: request.name })).status, 409, "old clients retain duplicate-name validation");
    assert.equal((await send({ ...request, name: "其他清单" }, "second")).status, 201, "one account cannot reserve another account's key");
    assert.equal((await send(request, "second", "account:first")).status, 409, "the stale account fence precedes receipt lookup");
    assert.equal((await send({ name: "无效键", idempotencyKey: "bad" })).status, 400);

    const renamed = replayStore.renameCollection(saved.id, { name: "已改名的清单" });
    assert.deepEqual(await (await send(request)).json(), renamed, "a replay still targets the original collection after a rename");
    replayStore.deleteCollection(saved.id);
    assert.equal((await lookup(request.idempotencyKey)).status, 410, "the old receipt reports a retired collection");
    assert.equal((await send(request)).status, 409, "a replay cannot recreate a deleted collection");
    assert.equal((await send({ ...request, idempotencyKey: "2".repeat(32) })).status, 201, "a new request can reuse the deleted name");
    assert.equal((await lookup(request.idempotencyKey)).status, 410, "the same-name replacement is not mistaken for the original receipt");
    assert.equal((await send(request)).status, 409, "a same-name replacement cannot satisfy the old request");
    const retry = { name: "回滚后重试", idempotencyKey: "3".repeat(32) };
    const faultDb = openFixtureDatabase(replayPath);
    try {
      faultDb.exec(`CREATE TRIGGER fixture_receipt_rollback BEFORE INSERT ON short_video_collection_creation_receipts
        BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END`);
      assert.equal((await send(retry)).status, 500);
      faultDb.exec("DROP TRIGGER fixture_receipt_rollback");
    } finally {
      faultDb.close();
    }
    assert.equal((await send(retry)).status, 201, "a rolled-back write cannot reserve the operation key");
    assert.equal(replayStore.listCollections().collections.filter(row => row.name === retry.name).length, 1);
    console.log("short-video-collection-create-replay: ok (lost HTTP receipt, read-only membership status, account scope, reopen, delete and rollback)");
  } finally {
    await new Promise(resolve => server.close(resolve));
    replayStore.close();
  }
}
