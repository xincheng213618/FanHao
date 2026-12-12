import assert from "node:assert/strict";
import { createImageGalleryDbService } from "../src/modules/content-index/server/image-gallery-db-service.js";
import { createImageLibraryService, photoShelfCollectionScope } from "../src/modules/content-index/server/image-library-service.js";
import { createPhotoBrowseCategoryStore } from "../src/modules/content-index/server/photo-browse-category-store.js";
import { BOBO_SOCKS_CATEGORY } from "../src/modules/content-index/server/photo-album-number.js";
import { createPhotoLibraryStore } from "../src/modules/content-index/server/photo-library-store.js";
import { createPhotoSetService } from "../src/modules/photos/server/photo-set-service.js";

const root = "T:\\";
const loli = "萝莉系列";
const others = "小众系列";
const fetish = "恋足恋物";
const galli = "[GALLI嘉丽]舞蹈生日记";
const kitty = "kittyWawa袜小喵";
const likes = "我喜欢的";
const issueCategory = "期号样例";
const favorites = [
  ["Milena D (Sunna)_33Sets", "Milena D"],
  ["paloma b", "Paloma B"],
  ["Emily Bloom", "Emily Bloom"]
];
const folders = ["[战前女神]", "风之领域", "喵糖映画", "喵写真", "纳丝摄影", "轻兰映画", "森萝财团", "少女映画", "少女秩序", "兔玩映画", "妖精视觉"];
const coverUrl = id => `/fixture-cover/${id}`;
const timestamp = "2026-11-08T00:00:00Z";
const album = (id, category, subCategory, inner = "") => ({
  id, category, subCategory, title: `Test ${id}`, personName: `Person ${id}`, sourceRoot: root, rootLabel: root,
  relativePath: [category, subCategory, inner, `${id}.zip`].filter(Boolean).join("/"),
  size: 10, imageCount: 1, coverUrl: coverUrl(id), updatedAt: timestamp
});
const photoSets = [
  ...folders.map((folder, i) => album(`base-${i}`, loli, folder)),
  album("rabbit-a", loli, "兔玩映画", "1301-1400"),
  album("rabbit-b", loli, "兔玩映画", "1301-1400/1380"),
  album("rabbit-c", loli, "兔玩映画", "1401-1500/1440"),
  album("qinglan", loli, "轻兰映画", "Grand"),
  album("galli-a", others, galli, "Folder A"), album("galli-b", others, galli, "Folder B"),
  album("other-a", others, "Others A"), album("other-b", others, "Others B"),
  album("kitty", fetish, kitty), album("fetish", fetish, "现有合集"),
  ...favorites.flatMap(([folder], index) => ["Met-Art", "FemJoy/2011"].map((site, siteIndex) => ({
    ...album(`person-${index}-${siteIndex}`, likes, folder, site),
    personName: site
  }))),
  album("ungrouped", likes, ""),
  ...["VOL.2 作品", "VOL.010 作品", "NO.100 作品", "VOL.010 另一份", "没有期号"].map((title, index) => ({
    ...album(`issue-${index}`, issueCategory, "单个合集"),
    title, updatedAt: `2026-11-0${index + 1}T00:00:00Z`
  }))
];
const db = createImageGalleryDbService({ dbPath: ":memory:", ensureDataDir() {} });
const browse = createPhotoBrowseCategoryStore({ getDb: db.getDb });
const baseOptions = { photoCollectionRootValue: "__root__", photoSetService: { coverUrl }, maxItemLimit: 100,
  clampInteger: (value, fallback) => value === null ? fallback : Number(value) };
const store = createPhotoLibraryStore({ getDb: db.getDb, archiveExts: [".zip"], photoSetRoots: [root],
  project: createImageLibraryService(baseOptions).projectPhotoIndex });
const service = createImageLibraryService({ ...baseOptions, photoLibraryStore: store, photoBrowseCategoryStore: browse,
  cachePreparedQueries: true, getImageLibraryRevision: store.revision,
  getImageLibraryIndex: () => assert.fail("shelf browsing must use the SQLite publication") });

function page(category, filters = {}) {
  const params = new URLSearchParams({ mode: "photo", photoView: "collections", collectionPage: 1,
    collectionLocale: "zh-CN", category, ...filters });
  return service.itemsPayload(new URL(`http://fixture/api/image-library/items?${params}`));
}

try {
  store.publish({ scannedAt: timestamp, roots: [], photoSets });
  const sqlite = db.getDb();
  const mappings = sqlite.prepare("SELECT * FROM photo_browse_category_folders WHERE source_category=?").all(loli);
  assert.equal(mappings.length, 8);
  sqlite.prepare("DELETE FROM photo_browse_category_folders WHERE source_category=?").run(loli);
  const original = page(loli, { sort: "count" });
  assert.equal(original.total, 11);
  assert.equal(original.stats.albumCount, 15);
  const rabbit = original.items.find(item => item.title === "兔玩映画");
  assert.equal(rabbit.albumCount, 4);
  assert.deepEqual(photoShelfCollectionScope(rabbit.collectionId), { sourceRoot: root, category: loli, subCategory: "兔玩映画" });
  const bufferFrom = Buffer.from;
  const collator = Intl.Collator;
  let shelfDecodes = 0, shelfSorts = 0;
  Buffer.from = function (value, encoding, ...args) {
    if (encoding === "base64url") shelfDecodes++;
    return bufferFrom.call(this, value, encoding, ...args);
  };
  Intl.Collator = new Proxy(collator, { construct(target, args) {
    shelfSorts++;
    return Reflect.construct(target, args);
  } });
  try {
    const next = page(loli, { sort: "count", offset: 3, limit: 2 });
    assert.deepEqual(next.items, original.items.slice(3, 5));
    assert.deepEqual(next.stats, original.stats);
    assert.deepEqual(next.facets, original.facets);
    assert.equal(next.listRevision, original.listRevision);
    const reverse = page(loli, { sort: "count", direction: "asc", offset: 10, limit: 1 });
    assert.equal(reverse.items[0].id, rabbit.id);
    assert.deepEqual(page(loli, { sort: "count", direction: "asc", offset: 100, limit: 1 }).items, []);
    assert.equal(shelfDecodes, 0, "warm continuation and reversed pages must reuse matching shelf order and totals");
    assert.equal(shelfSorts, 0, "warm continuation must not prepare a new shelf sort for the same locale");
    next.stats.albumCount = 0;
    next.facets.subCategories.length = 0;
    const repeated = page(loli, { sort: "count", offset: 3, limit: 2 });
    assert.deepEqual(repeated.stats, original.stats);
    assert.deepEqual(repeated.facets, original.facets);
  } finally {
    Buffer.from = bufferFrom;
    Intl.Collator = collator;
  }
  const detail = page(loli, { collection: rabbit.collectionId, sort: "title" });
  assert.deepEqual(detail.items.map(item => item.id), ["base-9", "rabbit-a", "rabbit-b", "rabbit-c"]);
  assert.equal(detail.collectionSummary.title, "兔玩映画");
  const legacyId = `${root}|${loli}/兔玩映画/1301-1400/1380`;
  assert.deepEqual(page(loli, { collection: legacyId }).items.map(item => item.id), ["rabbit-b"]);
  assert.equal(page("all", { collection: "shelf:invalid" }).total, 0);

  const peopleShelves = page("catalog:likes", { sort: "title" });
  assert.equal(peopleShelves.total, 4, "each person appears once, including when sites nest further");
  assert.equal(peopleShelves.stats.albumCount, 7);
  assert(peopleShelves.items.some(item => item.albumCount === 1), "archives directly under the category still have a collection");
  for (const [index, [folder, person]] of favorites.entries()) {
    const shelf = peopleShelves.items.find(item => item.title === person);
    assert.deepEqual(photoShelfCollectionScope(shelf.collectionId), { sourceRoot: root, category: likes, subCategory: folder });
    const detail = page("catalog:likes", { collection: shelf.collectionId });
    assert.equal(detail.collectionSummary.title, person);
    assert.equal(detail.total, 2);
    assert(detail.items.every(item => item.personName === person));
    const siteLink = page("catalog:likes", { collection: `${root}|${likes}/${folder}/Met-Art` });
    assert.equal(siteLink.collectionSummary.title, person);
    assert.deepEqual(siteLink.items.map(item => item.id), [`person-${index}-0`], "old publisher links keep their original contents");
    assert.equal(page("catalog:likes", { photoView: "albums", person }).total, 2);
  }
  const people = page("catalog:likes", { photoView: "people" });
  for (const [, name] of favorites) assert(people.items.some(item => item.name === name && item.count === 2));
  const reader = createPhotoSetService({
    safeChildPath: (_root, relativePath) => relativePath,
    archiveImagesPayload: async () => ({ images: [] })
  });
  const albumDetail = await reader.publicDetail(store.byId("person-0-0"));
  assert.equal(albumDetail.personName, "Milena D");

  const issueCollection = `${root}|${issueCategory}/单个合集`;
  const issues = filters => page(issueCategory, { photoView: "albums", collection: issueCollection, ...filters });
  const issueIds = result => result.items.map(item => item.id);
  assert.equal(issues().sort, "issue");
  assert.deepEqual(issueIds(issues({ limit: 2 })), ["issue-2", "issue-3"]);
  assert.deepEqual(issueIds(issues({ offset: 2 })), ["issue-1", "issue-0", "issue-4"]);
  assert.deepEqual(issueIds(issues({ sort: "issue", direction: "asc" })), ["issue-0", "issue-3", "issue-1", "issue-2", "issue-4"]);
  assert.deepEqual(issueIds(issues({ sort: "updated" })), ["issue-4", "issue-3", "issue-2", "issue-1", "issue-0"]);
  const directIssues = page(issueCategory, { sort: "issue", direction: "asc", categoryContents: "1" });
  assert.equal(directIssues.categoryDirect, true);
  assert.equal(directIssues.direction, "asc");
  assert.deepEqual(issueIds(directIssues), issueIds(issues({ sort: "issue", direction: "asc" })));

  const restore = sqlite.prepare("INSERT INTO photo_browse_category_folders(category_id, source_category, sub_category) VALUES(?,?,?)");
  for (const row of mappings) restore.run(row.category_id, row.source_category, row.sub_category);
  const remaining = page("catalog:loli-series");
  assert.equal(remaining.total, 3);
  assert.equal(remaining.stats.albumCount, 3);
  assert.deepEqual(remaining.items.map(item => item.title).sort(), ["喵写真", "纳丝摄影", "少女映画"].sort());
  assert.equal(page(loli, { photoView: "albums" }).total, 3);
  assert.equal(page(loli, { photoView: "people" }).total, 3);
  assert.deepEqual(page(loli, { collection: legacyId }).items.map(item => item.id), ["rabbit-b"], "old bookmarks survive a taxonomy move");
  const oldShelf = page("all", { collection: rabbit.collectionId });
  assert.equal(oldShelf.collectionSummary.browseCategory.id, "tuwan");
  assert.equal(oldShelf.collectionSummary.browseParent.id, "sites");
  const routed = page("catalog:tuwan", { sort: "title", direction: "desc", offset: 1, limit: 2 });
  assert.equal(routed.categoryDirect, true);
  assert.equal(routed.collection, rabbit.collectionId);
  assert.equal(routed.total, 4);
  assert.deepEqual(routed.items.map(item => item.id), ["rabbit-b", "rabbit-a"]);

  const sites = page("catalog:sites");
  const siteCards = new Map(sites.items.map(item => [item.browseCategoryId, item]));
  assert.equal(siteCards.get("tuwan").albumCount, 4);
  assert(siteCards.get("tuwan").coverUrl);
  assert.equal(siteCards.get("galli").albumCount, 2);
  assert.equal(siteCards.get("kitty-wawa").albumCount, 1);
  assert.equal(page("catalog:galli").collectionSummary.title, "嘉丽");
  assert.equal(page("catalog:sites", { photoView: "albums" }).total, 14);
  assert.equal(page("catalog:sites", { photoView: "people" }).total, 14);
  assert.deepEqual(page(others, { sort: "title", direction: "desc", offset: 1, limit: 1 }).items.map(item => item.title), ["Others A"]);
  assert.equal(page(others).stats.albumCount, 2);
  const fetishPage = page("catalog:fetish");
  assert.equal(fetishPage.total, 2);
  assert.equal(fetishPage.stats.albumCount, 2);
  assert.equal(fetishPage.items[0].browseCategoryId, "lady-antebellum");
  assert.deepEqual(page("catalog:fetish", { photoView: "albums" }).items.map(item => item.id).sort(), ["base-0", "fetish"]);

  const personAlbums = [
    { ...album("western-credit", likes, "Faina Bona"), personName: "Faina Bona",
      title: "SexArt - 2018-10-11 - Faina Bona & Lena Raz - Girlfriends" },
    { ...album("direct-credit", "其他", "无别名"), personName: "\u3000Lena Raz " },
    { ...album("partial-credit", "其他", "无别名"), personName: "Lena Razer" },
    { ...album("derived-credit", BOBO_SOCKS_CATEGORY, "样例"), personName: undefined },
    { ...album("nontext-credit", "其他", "样例"), personName: false },
    { ...album("null-credit", "其他", "样例"), personName: null }
  ];
  store.publish({ scannedAt: timestamp, roots: [], photoSets: [...photoSets, ...personAlbums] });
  const options = { ...baseOptions, cachePreparedQueries: true, getImageLibraryRevision: store.revision };
  const scoped = createImageLibraryService({ ...options, photoLibraryStore: { ...store, index: () => assert.fail("direct person lists should not load the full catalog") } });
  const full = createImageLibraryService({ ...options, photoLibraryStore: { ...store, indexForPerson: undefined } });
  const personUrl = new URL("http://fixture/api/image-library/items?mode=photo&photoView=albums&person=Lena+Raz&sort=title");
  const result = scoped.itemsPayload(personUrl);
  const cold = store.indexForPerson("Lena Raz");
  assert.deepEqual(cold.photoSets.filter(item => item.id.endsWith("-credit")).map(item => item.id),
    ["western-credit", "direct-credit", "partial-credit", "derived-credit", "nontext-credit"]);
  const { listRevision: _scopedRevision, ...scopedPage } = result;
  const { listRevision: _fullRevision, ...fullPage } = full.itemsPayload(personUrl);
  assert.deepEqual(scopedPage, fullPage, "scope keeps exact credits and the full gallery facets");
  assert.deepEqual(result.items.map(item => item.id).sort(), ["direct-credit", "western-credit"]);

  const alternate = new URL(personUrl);
  alternate.searchParams.set("person", "Lena Razer");
  assert.deepEqual(scoped.itemsPayload(alternate).items.map(item => item.id), ["partial-credit"]);
  const warm = scoped.itemsPayload(personUrl);
  assert.deepEqual(store.indexForPerson("Lena Raz"), cold, "hot selection keeps the SQL candidates and their publication order");
  assert.equal(JSON.stringify(warm), JSON.stringify(result), "switching back preserves the entire direct-link response");

  const beforePublish = page("catalog:likes", { sort: "title", limit: 1 });
  const newShelf = album("fresh-shelf", likes, "A Fresh Person");
  store.publish({ scannedAt: timestamp, roots: [], photoSets: [...photoSets, personAlbums[0], newShelf] });
  assert.deepEqual(scoped.itemsPayload(personUrl).items.map(item => item.id), ["western-credit"]);
  const afterPublish = page("catalog:likes", { sort: "title", limit: 1 });
  assert.equal(afterPublish.total, beforePublish.total + 1, "a new publication replaces the prepared shelf page");
  assert.notEqual(afterPublish.listRevision, beforePublish.listRevision);
  console.log("photo shelf collections: first-level groups, nested issues, taxonomy membership, reverse pages and old links verified");
} finally {
  db.close();
}
