import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createImageGalleryDbService } from "../src/modules/content-index/server/image-gallery-db-service.js";
import { createImageLibraryService } from "../src/modules/content-index/server/image-library-service.js";
import { createPhotoBrowseCategoryStore } from "../src/modules/content-index/server/photo-browse-category-store.js";
import { createPhotoPublisherStore } from "../src/modules/content-index/server/photo-publisher-store.js";
import { routeContentIndexApi } from "../src/modules/content-index/server/routes.js";
import { removeVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-photo-browse-category-"));
const service = createImageGalleryDbService({ dbPath: path.join(root, "gallery.sqlite"), ensureDataDir() {} });
const store = createPhotoBrowseCategoryStore({ getDb: service.getDb });
try {
  const xiuren = { id: "xiuren", name: "秀人网", parentId: "sites", sourceCategory: "[XIUREN] 秀人网" };
  assert.deepEqual(store.byId("xiuren"), xiuren);
  assert.deepEqual(store.bySourceCategory(xiuren.sourceCategory), xiuren);
  assert.equal(store.bySourceCategory("秀人网"), null);
  assert.equal(store.byId("missing"), null);
  assert.equal(store.children("yituyu"), null);
  assert.equal(store.children("missing"), null);
  assert.equal(store.children("sites").stats.albumCount, 0);
  assert.equal(store.children("sites").total, 0);
  assert.equal(store.byPublisherId("bololi"), null);
  for (const [id, name, parentId, sourceCategory] of [
    ["japan", "日本", null, "日本写真集"],
    ["ys-web", "YS Web", "japan", "YS Web"],
    ["maxi-247", "Maxi-247", "japan", "Maxi-247 - 301 Rei"],
    ["korea", "韩国", null, "韩国写真集"],
    ["make-model", "Make Model", "korea", "[Make model]"],
    ["korean-entertainment", "韩国演艺圈", "korea", "韩国演艺圈"],
    ["korean-other", "其他韩国写真", "korea", "韩国"],
    ["street", "精选街拍", null, "精选街拍"],
    ["mojing", "魔镜街拍", "street", "魔镜街拍"],
    ["leeheeexpress", "LeeheeExpress", "korea", "[LeeheeExpress]"],
    ["partycat", "轰趴猫", "sites", "[Partycat]"],
    ["tuigirl", "推女郎", "sites", "[TuiGirl] 推女郎"],
    ["slady", "猎女神", "sites", "[SLADY]猎女神"],
    ["fetish", "丝袜恋足", null, "恋足恋物"],
    ["likes", "我喜欢的", null, "我喜欢的"],
    ["miscellaneous", "零散", "likes", "[零散]"],
    ["portraits", "人物", null, "[]"]
  ]) assert.deepEqual(store.bySourceCategory(sourceCategory), { id, name, parentId, sourceCategory });
  assert.deepEqual(store.children("japan").items, []);
  assert.deepEqual(store.children("korea").items, []);
  assert.deepEqual(store.children("street").items, []);

  const db = service.getDb();
  const scopes = Object.fromEntries([
    ["xiuren", 2, 11, 100], ["yituyu", 1, 6, 200], ["mslass", 1, 4, 300], ["korean-entertainment", 1, 8, 400],
    ["girlt", 1, 3, 50], ["qingdouke", 1, 2, 100], ["bololi", 3, 9, 150],
    ["japan", 2, 12, 500], ["ys-web", 3, 16, 600], ["maxi-247", 1, 2, 50],
    ["korea", 2, 10, 300], ["make-model", 1, 4, 150], ["korean-other", 1, 1, 25],
    ["street", 2, 6, 40], ["mojing", 1, 3, 30],
    ["likes", 2, 12, 75], ["miscellaneous", 1, 1, 10]
  ].map(([id, total, albumCount, totalBytes]) => [store.byId(id).sourceCategory, { counts: { updated: { total, albumCount, totalBytes } } }]));
  db.prepare("INSERT INTO photo_library_snapshot VALUES (1,?,?,?,?,?,?,?)")
    .run("fixture", "revision-a", "2026-11-08", "[]", "{}", "{}", JSON.stringify(scopes));
  const put = db.prepare("INSERT INTO photo_library_collections (category,sort,locale,position,data_json) VALUES (?, 'count', 'zh-CN', 0, ?)");
  for (const id of ["xiuren", "yituyu", "mslass", "korean-entertainment", "girlt", "qingdouke", "bololi"]) {
    put.run(store.byId(id).sourceCategory, JSON.stringify({ collectionId: `fixture|${id}`, coverUrl: `/cover/${id}`, updatedAt: "2026-11-07" }));
  }

  const first = store.children("sites", { limit: 1, sort: "title", locale: "en-US" });
  const rest = store.children("sites", { offset: 1 });
  assert.equal(first.total, 6);
  assert.equal(first.scannedAt, "2026-11-08");
  assert.deepEqual(first.stats, { ratedCount: 0, totalBytes: 900, albumCount: 35 });
  assert.equal(first.listRevision, rest.listRevision);
  assert.deepEqual(first.items.map(item => [item.id, item.browseCategoryId, item.albumCount, item.coverUrl]),
    [["browse:xiuren", "xiuren", 11, "/cover/xiuren"]]);
  assert.deepEqual(rest.items.map(item => item.browseCategoryId), ["yituyu", "mslass", "girlt", "qingdouke", "bololi"]);
  assert.equal(rest.items.at(-1).browsePublisherId, undefined, "taxonomy does not invent a missing publisher");
  assert.equal(store.byId("girlt").sourceCategory, "[Girlt] 果团网");
  assert.equal(store.byId("qingdouke").sourceCategory, "[QingDouKe] 青豆客");
  assert.equal(store.byId("ugirls").parentId, "sites");
  assert.deepEqual(store.children("sites", { offset: 6 }).items, [], "empty seed entries do not consume page slots");
  const own = store.children("fetish", { offset: 2, limit: 1, loadSource({ category, limit, offset }) {
    assert.deepEqual({ category, limit, offset }, { category: "恋足恋物", limit: 1, offset: 2 });
    return { items: [{ id: "own-third" }], total: 3, stats: { totalBytes: 0, albumCount: 3 }, listRevision: "own" };
  } });
  assert.deepEqual(own.items, [{ id: "own-third" }]);
  assert.equal(own.total, 3);

  function loadOwnSource({ category, limit, offset }) {
    const { total, totalBytes, albumCount } = scopes[category].counts.updated;
    const items = Array.from({ length: total }, (_, index) => ({ id: `${category}-${index}` }));
    return { items: items.slice(offset, offset + limit), total, stats: { totalBytes, albumCount }, listRevision: category };
  }
  const japan = store.children("japan", { loadSource: loadOwnSource });
  assert.deepEqual(japan.items.map(item => item.id), ["browse:ys-web", "browse:maxi-247", "日本写真集-0", "日本写真集-1"]);
  assert.deepEqual(japan.stats, { ratedCount: 0, totalBytes: 1150, albumCount: 30 });
  const korea = store.children("korea", { loadSource: loadOwnSource, offset: 2, limit: 2 });
  assert.deepEqual(korea.items.map(item => item.id), ["browse:korean-other", "韩国写真集-0"]);
  assert.equal(korea.total, 5);
  assert.deepEqual(korea.stats, { ratedCount: 0, totalBytes: 875, albumCount: 23 });
  assert.equal(korea.listRevision, store.children("korea", { loadSource: loadOwnSource }).listRevision);
  const street = store.children("street", { loadSource: loadOwnSource });
  assert.deepEqual(street.items.map(item => item.id), ["browse:mojing", "精选街拍-0", "精选街拍-1"]);
  assert.deepEqual(street.stats, { ratedCount: 0, totalBytes: 70, albumCount: 9 });
  const likes = store.children("likes", { loadSource: loadOwnSource });
  assert.deepEqual(likes.items.map(item => item.id), ["browse:miscellaneous", "我喜欢的-0", "我喜欢的-1"]);
  assert.equal(likes.stats.albumCount, 13);

  db.exec(`INSERT INTO photo_publishers VALUES ('bololi', '菠萝社', 'BoLoli');
    INSERT INTO photo_publisher_members VALUES ('bololi', 'video', 'fixture-video', '', 0);
    INSERT INTO photo_publisher_video_items VALUES ('fixture-video', '{}');`);
  const bololi = { id: "bololi", name: "菠萝社", parentId: "sites", sourceCategory: "[BoLoli]波萝社", publisherId: "bololi" };
  assert.deepEqual(store.byId("bololi"), bololi);
  assert.deepEqual(store.bySourceCategory(bololi.sourceCategory), bololi);
  assert.deepEqual(store.byPublisherId("bololi"), bololi);
  const published = store.children("sites", { offset: 5, limit: 1 });
  assert.equal(published.items[0].browsePublisherId, "bololi");
  assert.notEqual(published.listRevision, first.listRevision, "publishing a publisher invalidates the old card URL");

  const definitions = new Map(store.list().map(item => [item.id, item]));
  assert.equal(definitions.get("sites").issueCount, 35);
  assert.equal(definitions.get("sites").collectionCount, 9);
  assert.equal(definitions.get("xiuren").singleCollectionId, undefined);
  assert.equal(definitions.get("yituyu").singleCollectionId, "fixture|yituyu");
  assert.equal(definitions.get("korean-entertainment").issueCount, 8);
  assert.equal(definitions.get("japan").collectionCount, 6);
  assert.equal(definitions.get("korea").collectionCount, 5);
  assert.equal(definitions.get("street").collectionCount, 3);

  delete scopes[bololi.sourceCategory];
  db.prepare("UPDATE photo_library_snapshot SET scopes_json=?").run(JSON.stringify(scopes));
  assert.equal(store.children("sites").items.at(-1).browsePublisherId, "bololi", "a registered video still makes the publisher browsable");
  db.exec("DELETE FROM photo_publisher_video_items WHERE id='fixture-video';");
  assert.equal(store.children("sites").total, 5, "an empty publisher shell consumes no site slot");

  db.exec(`UPDATE photo_library_snapshot SET revision='revision-b';
    UPDATE photo_browse_categories SET name='我的名站' WHERE id='sites';
    UPDATE photo_browse_categories SET name='恋足恋物' WHERE id='fetish';
    UPDATE photo_browse_categories SET parent_id=NULL, name='我的演艺圈' WHERE id='korean-entertainment';`);
  service.close();
  assert.equal(store.byId("sites").name, "我的名站", "reopening preserves local category definitions");
  assert.equal(store.byId("fetish").name, "丝袜恋足");
  assert.equal(store.byId("bobosocks").parentId, "fetish");
  assert.notEqual(store.children("sites").listRevision, first.listRevision);
  assert.equal(store.children("sites").items[0].catalogCategory, "我的名站");
  assert.deepEqual(store.bySourceCategory("韩国演艺圈"), {
    id: "korean-entertainment", name: "我的演艺圈", parentId: "korea", sourceCategory: "韩国演艺圈"
  });
  service.close();
  assert.equal(store.byId("korean-entertainment").parentId, "korea", "legacy reparenting is idempotent");
  await verifyPublisherCollectionPages(service.getDb());
  console.log("photo-browse-category-store: country and street scopes, legacy migration, empty entries, publisher links and paging verified");
} finally {
  service.close();
  removeVerifiedTempDir(root);
}

async function verifyPublisherCollectionPages(db) {
  const sourceUrl = new URL("../src/modules/content-index/server/photo-publisher-store.js", import.meta.url);
  const source = fs.readFileSync(sourceUrl, "utf8").replace(/from "(\.\/[^"]+)"/gu,
    (_, relative) => `from ${JSON.stringify(new URL(relative, sourceUrl).href)}`);
  const selected = "const bounded = readBoundedCollections(db, args, order, limit, offset);";
  assert.equal(source.split(selected).length, 2);
  const formerSource = source.replace(selected, "const bounded = null;");
  const { createPhotoPublisherStore: createFormer } = await import(`data:text/javascript;base64,${Buffer.from(formerSource).toString("base64")}`);
  const current = createPhotoPublisherStore({ getDb: () => db });
  const former = createFormer({ getDb: () => db });
  const totalCollections = 2400;
  const put = db.prepare("INSERT INTO photo_library_collections VALUES('all',?,?,?,?)");
  db.exec("BEGIN");
  for (const [sort, locale] of [["updated", "en-US"], ["updated", "zh-CN"], ["title", "en-US"]]) {
    for (let position = 0; position < totalCollections; position++) {
      const i = sort === "updated" && locale === "en-US" ? position : totalCollections - position - 1;
      put.run(sort, locale, position, JSON.stringify({ id: "photo-" + i, collectionId: "photo-" + i,
        title: "Photo " + i, size: i * 17, albumCount: i % 13, extra: "x".repeat(320) }));
    }
  }
  const collections = [1800, 2100, 2200, 2399].map((i, index) =>
    ({ kind: "collection", targetId: "photo-" + i, label: index % 2 ? "精选 \"名\"" : "" }));
  const video = { id: "publisher-video", title: "Related", ext: ".mp4", size: 42, updatedAt: "date" };
  current.savePublisher({ id: "sparse", name: "Sparse", code: "测试" }, [...collections,
    { kind: "collection", targetId: "missing" }, { kind: "video", targetId: video.id, label: "推荐" }], [video]);
  db.exec("UPDATE photo_publisher_members SET position=1 WHERE publisher_id='sparse' AND kind='collection'");
  current.savePublisher({ id: "dense", name: "Dense" }, Array.from({ length: 700 }, (_, i) =>
    ({ kind: "collection", targetId: "photo-" + i })));
  current.savePublisher({ id: "empty", name: "Empty" }, [{ kind: "collection", targetId: "absent" }]);
  db.exec("COMMIT");

  const image = photoPublisherStore => createImageLibraryService({
    photoPublisherStore, maxItemLimit: 80,
    clampInteger: (value, fallback, min, max) => Math.min(max, Math.max(min, value === null ? fallback : Number(value))),
    getImageLibraryIndex() { assert.fail("publisher SQL must satisfy the request"); }
  });
  const views = { current: image(current), former: image(former) };
  const prepare = db.prepare;
  let observation = null, beforeCombined = null, memberPlan = null;
  db.function("fixture_collection_visit", { deterministic: true }, value => {
    if (observation) observation.visits++;
    return value;
  });
  db.prepare = function (sql, ...args) {
    const combined = sql.includes("WITH matched AS MATERIALIZED");
    if (combined && beforeCombined) beforeCombined();
    if (!memberPlan && sql.includes("SELECT 1 FROM photo_publisher_members WHERE publisher_id=? AND kind='collection' LIMIT 513")) {
      memberPlan = prepare.call(this, "EXPLAIN QUERY PLAN " + sql).all("sparse").map(row => row.detail);
    }
    if (!observation || !sql.includes("json_extract(collection.data_json, '$.collectionId')")) return prepare.call(this, sql, ...args);
    if (combined) observation.combined++;
    else observation.separate++;
    const statement = prepare.call(this, sql.replace("json_extract(collection.data_json, '$.collectionId')",
      "json_extract(fixture_collection_visit(collection.data_json), '$.collectionId')"), ...args);
    if (!combined) return statement;
    return { all(...parameters) {
      const rows = statement.all(...parameters);
      observation.candidates = rows[0].total;
      return rows;
    } };
  };
  async function page(imageLibraryService, options = {}) {
    const route = new URL("http://fixture/api/image-library/items");
    route.search = new URLSearchParams({ mode: "photo", photoView: "collections", category: "publisher:sparse",
      collectionPage: "1", collectionLocale: "en-US", sort: "updated", limit: 2, offset: 0, ...options });
    observation = { visits: 0, combined: 0, separate: 0 };
    let response;
    try {
      assert.equal(await routeContentIndexApi({ method: "GET" }, {}, route, {
        imageLibraryService, sendJson(_res, status, payload) { response = { status, body: JSON.stringify(payload) }; }
      }), true);
      return { ...response, ...observation };
    } finally { observation = null; }
  }
  async function pair(options, { combined = 1, separate = 0 } = {}) {
    const before = await page(views.former, options);
    const after = await page(views.current, options);
    assert.deepEqual([after.status, after.body], [before.status, before.body], JSON.stringify(options));
    assert.deepEqual([after.combined, after.separate], [combined, separate]);
    return { before, after };
  }
  try {
    for (const options of [{}, { direction: "asc", offset: 1 }, { direction: "desc", offset: 3 },
      { sort: "curated" }, { sort: "title" }, { collectionLocale: "zh-CN" }, { offset: Number.MAX_SAFE_INTEGER },
      { category: "publisher:empty" }]) await pair(options);
    const { before, after } = await pair({ direction: "asc", offset: 4 });
    assert.deepEqual([before.visits, after.visits], [2 * totalCollections, totalCollections],
      "the EOF page shares one catalog range walk with the revision and count");
    await pair({ category: "publisher:dense" }, { combined: 0, separate: 2 });
    assert.ok(memberPlan.some(step => /^SEARCH photo_publisher_members USING PRIMARY KEY \(publisher_id=\? AND kind=\?\)$/u.test(step)),
      "the admission limit is applied within an indexed membership range");

    db.exec("SAVEPOINT publisher_legacy_shapes");
    try {
      db.exec("UPDATE photo_library_collections SET data_json=json_set(data_json, '$.size', -1.5) WHERE category='all' AND sort='updated' AND locale='en-US' AND position=1800");
      await pair({}, { combined: 1, separate: 2 });
      db.exec("CREATE TEMP VIEW photo_library_collections AS SELECT * FROM main.photo_library_collections");
      await pair({}, { combined: 0, separate: 2 });
    } finally { db.exec("ROLLBACK TO publisher_legacy_shapes; RELEASE publisher_legacy_shapes"); }

    db.exec("SAVEPOINT publisher_duplicate_projections");
    try {
      db.exec(`UPDATE photo_library_collections SET data_json=json_set(data_json,'$.collectionId','photo-1800')
        WHERE category='all' AND sort='updated' AND locale='en-US' AND position<515`);
      const overLimit = await pair({}, { combined: 1, separate: 2 });
      assert.ok(JSON.parse(overLimit.after.body).total > 512);
      assert.equal(overLimit.after.candidates, 513, "a legacy duplicate projection cannot expand materialization beyond the sentinel");
      db.exec("UPDATE photo_library_collections SET data_json='malformed' WHERE category='all' AND sort='updated' AND locale='en-US' AND position=2399");
      assert.equal((await pair({}, { combined: 1, separate: 1 })).after.status, 500);
    } finally { db.exec("ROLLBACK TO publisher_duplicate_projections; RELEASE publisher_duplicate_projections"); }

    const writer = new DatabaseSync(path.join(root, "gallery.sqlite"));
    try {
      const oldSnapshot = await page(views.former, { sort: "curated" });
      beforeCombined = () => {
        beforeCombined = null;
        writer.exec("UPDATE photo_publisher_members SET label='Committed' WHERE publisher_id='sparse' AND target_id='photo-1800'");
      };
      assert.equal((await page(views.current, { sort: "curated" })).body, oldSnapshot.body,
        "membership, rows, and hash share the snapshot even when a writer commits between reads");
      const next = await pair({ sort: "curated" });
      assert.notEqual(JSON.parse(next.after.body).listRevision, JSON.parse(oldSnapshot.body).listRevision);
    } finally { writer.close(); }
    console.log("photo-publisher: full route byte parity, EOF 4800 -> 2400 catalog evaluations, bounded fallback and WAL snapshot verified");
  } finally { db.prepare = prepare; }
}
