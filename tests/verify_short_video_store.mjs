import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createVerificationAdvisories } from "./verification_advisories.mjs";
import { installFixtureSyncJournal } from "./fixtures/short-video-sync-journal.mjs";

import { SQLITE_SHORT_VIDEO_COVER_SOURCE } from "../src/modules/short-videos/server/cover-database.js";
import { createShortVideoStore } from "../src/modules/short-videos/server/store.js";
import { routeShortVideoApi } from "../src/modules/short-videos/server/routes.js";
import { createDownloadManagerSyncService } from "../src/modules/short-videos/server/download-manager-sync-service.js";
import { createShortVideoPublicVideoMapper, shortVideoStatisticsKnown } from "../src/modules/short-videos/server/public-video-mapper.js";
import { createShortVideoListPageQueries } from "../src/modules/short-videos/server/list-page-queries.js";
import * as navigationQueries from "../src/modules/short-videos/server/navigation-queries.js";
import { videoFilter } from "../src/modules/short-videos/server/query-contract.js";
import { recreateShortVideoCatalogView } from "../src/modules/short-videos/server/schema.js";

const shortVideoStoreSource = fs.readFileSync(new URL("../src/modules/short-videos/server/store.js", import.meta.url), "utf8");
const advisories = createVerificationAdvisories("short-video-store");
const shortVideoImportItemMapperSource = fs.readFileSync(
  new URL("../src/modules/short-videos/server/import-item-mapper.js", import.meta.url),
  "utf8"
);
const shortVideoListPageQueriesSource = fs.readFileSync(
  new URL("../src/modules/short-videos/server/list-page-queries.js", import.meta.url),
  "utf8"
);
const shortVideoNavigationQueriesSource = fs.readFileSync(
  new URL("../src/modules/short-videos/server/navigation-queries.js", import.meta.url),
  "utf8"
);
const shortVideoLibraryInsightsSource = fs.readFileSync(
  new URL("../src/modules/short-videos/server/library-insights.js", import.meta.url),
  "utf8"
);
const shortVideoPublicVideoMapperSource = fs.readFileSync(
  new URL("../src/modules/short-videos/server/public-video-mapper.js", import.meta.url),
  "utf8"
);
assert.match(shortVideoStoreSource, /createShortVideoListPageQueries/, "store should delegate list-page query planning to the query component");
assert.match(shortVideoStoreSource, /createShortVideoImportItemMapper/, "store should delegate filesystem and download-manager item mapping");
assert.doesNotMatch(
  shortVideoStoreSource,
  /^function (?:parseVideoFile|parseGalleryDirectory|downloadManagerRowToItem)\b/m,
  "store should not reintroduce import item parsing"
);
assert.match(
  shortVideoImportItemMapperSource,
  /return Object\.freeze\(\{\s*downloadManagerRowToItem,\s*parseGalleryDirectory,\s*parseVideoFile\s*\}\)/,
  "import item mapper should expose the three canonical import entry points"
);
assert.match(shortVideoStoreSource, /createShortVideoPublicVideoMapper/, "store should delegate public video presentation mapping");
assert.doesNotMatch(
  shortVideoStoreSource,
  /^function (?:publicVideo|publicVideoMedia|publicShortVideoRecommendation|publicShortVideoSound|shortVideoActionMetricDelta)\b/m,
  "store should not reintroduce public video presentation mapping"
);
assert.match(
  shortVideoPublicVideoMapperSource,
  /return Object\.freeze\(\{ publicVideo, publicVideoMedia \}\)/,
  "public video mapper should expose the canonical row and media mapping entry points"
);
const { publicVideo: mapPublicVideoFixture } = createShortVideoPublicVideoMapper({
  clampInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Math.round(Number(value ?? fallback) || fallback))),
  optionalInteger: (value) => Number.isFinite(Number(value)) ? Math.round(Number(value)) : null,
  parseJsonArray: (value) => {
    try {
      const parsed = typeof value === "string" ? JSON.parse(value) : value;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },
  parseJsonObject: (value) => {
    try {
      const parsed = typeof value === "string" ? JSON.parse(value) : value;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
});
const singleLiveFixtureId = "7666424537071935673";
const singleLiveFixture = mapPublicVideoFixture({
  id: singleLiveFixtureId,
  aweme_id: singleLiveFixtureId,
  media_type: "gallery",
  source_path: `C:\\media\\${singleLiveFixtureId}_1.jpg`,
  metadata_json: JSON.stringify({
    is_live_photo: 1,
    images: [{
      width: 1080,
      height: 1920,
      live_photo_type: 1,
      video: { duration: 4967, play_addr: { url_list: ["https://example.invalid/live.mp4"] } }
    }],
    fanhaoMedia: { type: "gallery", galleryCount: 2, galleryItems: ["image", "video"] }
  })
});
assert.equal(singleLiveFixture.galleryPresentation, "live-photo");
assert.equal(singleLiveFixture.galleryCount, 1, "a single live photo should expose one logical playback item");
assert.deepEqual(singleLiveFixture.galleryItems.map((item) => item.type), ["video"]);
assert.equal(singleLiveFixture.galleryItems[0]?.sourceIndex, 1);
assert.equal(singleLiveFixture.galleryItems[0]?.posterIndex, 0);
assert.equal(singleLiveFixture.galleryItems[0]?.url, `/media/short-video-gallery/${singleLiveFixtureId}/1`);
assert.equal(singleLiveFixture.galleryItems[0]?.posterUrl, `/media/short-video-gallery/${singleLiveFixtureId}/0`);
const multiLiveFixtureId = "7665938053522214858";
const multiLiveFixture = mapPublicVideoFixture({
  id: multiLiveFixtureId,
  aweme_id: multiLiveFixtureId,
  media_type: "gallery",
  source_path: `C:\\media\\${multiLiveFixtureId}_1.jpg`,
  metadata_json: JSON.stringify({
    images: Array.from({ length: 3 }, () => ({
      live_photo_type: 1,
      video: { duration: 3000, play_addr: { url_list: ["https://example.invalid/live.mp4"] } }
    })),
    fanhaoMedia: {
      type: "gallery",
      galleryCount: 6,
      galleryItems: ["image", "video", "image", "video", "image", "video"]
    }
  })
});
assert.equal(multiLiveFixture.galleryPresentation, "live-photo");
assert.equal(multiLiveFixture.galleryCount, 3, "three live-photo pairs should expose three logical playback items");
assert.deepEqual(multiLiveFixture.galleryItems.map((item) => item.type), ["video", "video", "video"]);
assert.deepEqual(multiLiveFixture.galleryItems.map((item) => item.sourceIndex), [1, 3, 5]);
assert.deepEqual(multiLiveFixture.galleryItems.map((item) => item.posterIndex), [0, 2, 4]);
const mixedLiveFixture = mapPublicVideoFixture({
  id: "7675202366409522161",
  aweme_id: "7675202366409522161",
  media_type: "gallery",
  source_path: "C:\\media\\7675202366409522161_1.jpg",
  metadata_json: JSON.stringify({
    images: [
      { live_photo_type: 1, video: { duration: 3000 } },
      {},
      { live_photo_type: 1, video: { duration: 3000 } },
      {}
    ],
    fanhaoMedia: {
      type: "gallery",
      galleryCount: 6,
      galleryItems: ["image", "video", "image", "video", "image", "image"]
    }
  })
});
assert.equal(mixedLiveFixture.galleryPresentation, "live-photo");
assert.deepEqual(mixedLiveFixture.galleryItems.map((item) => item.type), ["video", "image", "video", "image"]);
assert.deepEqual(mixedLiveFixture.galleryItems.map((item) => item.sourceIndex), [1, 2, 3, 5]);
assert.deepEqual(mixedLiveFixture.galleryItems.map((item) => item.posterIndex), [0, undefined, 4, undefined]);
advisories.check(shortVideoStoreSource.split(/\r?\n/).length <= 4950, "short-video store is over 4950 lines; review its responsibilities");
advisories.check(shortVideoImportItemMapperSource.split(/\r?\n/).length <= 650, "short-video import item mapper is over 650 lines; review its responsibilities");
advisories.check(shortVideoPublicVideoMapperSource.split(/\r?\n/).length <= 280, "short-video public video mapper is over 280 lines; review its responsibilities");
assert.doesNotMatch(
  shortVideoStoreSource,
  /^function (?:fastHistoryVideoPage|fastFilteredVideoPage|fastPublishedVideoPage|shortVideoRelationshipTotal)\b/m,
  "store should not reintroduce list-page SQL strategies"
);
assert.match(
  shortVideoListPageQueriesSource,
  /function orderedCatalogRows\(/,
  "list-page query component should centralize ordered catalog hydration"
);
assert.match(shortVideoStoreSource, /createShortVideoNavigationQueries/, "store should delegate adjacent-video navigation to the query component");
assert.match(shortVideoStoreSource, /shortVideoLibraryInsights/, "store should delegate personal-value and data-health analytics to a dedicated component");
assert.match(shortVideoLibraryInsightsSource, /function authorEfficiency\(/, "library insights should quantify author input against explicit-like hits");
assert.match(shortVideoLibraryInsightsSource, /lowYieldAuthors[\s\S]*authors,/, "author efficiency should retain the complete eligible relationship table instead of only eight dashboard rows");
assert.match(shortVideoLibraryInsightsSource, /function managerQualityAudit\(/, "library insights should read the real quality-audit state instead of hard-coding a likes band");
assert.doesNotMatch(
  shortVideoStoreSource,
  /^function (?:adjacentOrder|adjacentRows|fastHistoryAdjacentRows|fastLikedAdjacentRows|fastPublishedAdjacentRows|fastMetricAdjacentRows)\b/m,
  "store should not reintroduce adjacent-video SQL strategies"
);
assert.match(
  shortVideoNavigationQueriesSource,
  /function multiColumnAdjacentRows\(/,
  "navigation query component should own multi-column cursor traversal"
);
const contentStructureStart = shortVideoStoreSource.indexOf("  function contentStructureInsights(database) {");
const contentStructureEnd = shortVideoStoreSource.indexOf("\n  function ", contentStructureStart + 12);
const contentStructureSource = shortVideoStoreSource.slice(contentStructureStart, contentStructureEnd);
assert.ok(contentStructureStart >= 0 && contentStructureEnd > contentStructureStart, "content-structure analytics implementation should remain discoverable");
assert.doesNotMatch(contentStructureSource, /PERCENT_RANK\s*\(/, "content-structure analytics must avoid SQLite's full-result window materialization");
assert.doesNotMatch(contentStructureSource, /v\.(?:title|share_url|published_at|liked_at|actual_width|actual_height|actual_long_edge)/, "content-structure analytics must not load unused presentation columns for every video");
assert.match(contentStructureSource, /rows\.sort\(\(left, right\) => Number\(left\.engagement_score/, "content-structure analytics must compute the equivalent tied percentile in one in-memory numeric sort");
assert.match(contentStructureSource, /medianSorted\(collectRatios\)/, "content-structure analytics must reuse its sorted ratio arrays instead of repeatedly sorting the full sample");

if (process.argv.includes("--related-only")) {
  await verifyRelatedCandidates();
  process.exit(0);
}
if (process.argv.includes("--recommendation-only")) {
  await verifyRecommendationDislikeSelection();
  process.exit(0);
}
await verifyAdjacentCursor();
if (process.argv.includes("--adjacent-cursor-only")) process.exit(0);
await verifyNavigationListOrder();
if (process.argv.includes("--navigation-only")) {
  console.log("short-video-store: navigation-only ok");
  process.exit(0);
}
await verifySuggestionQueryBudget();
verifyShortSuggestionCache();
await verifyShortQueryEmptyPage();
await verifyFallbackCountQueries();
await verifyRecommendationDislikeSelection();
await verifyFollowingAuthorSeeks();
await verifyAuthorMentionCounts();
await verifyRelatedCandidates();

async function verifyRecommendationDislikeSelection() {
  const nativePrepare = DatabaseSync.prototype.prepare;
  let database, tracing = false, stamp = 0;
  const selectedQueries = [];
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    database = this;
    const statement = nativePrepare.call(this, sql, ...args);
    if (!tracing || sql.startsWith("EXPLAIN") || !sql.includes("AS recommendation_group_score")) return statement;
    return { all: (...input) => {
      const covering = sql.includes("INDEXED BY idx_short_videos_recommendation_covering");
      const plan = nativePrepare.call(this, `EXPLAIN QUERY PLAN ${sql}`).all(...input);
      const videoScan = plan.find(row => /^SEARCH v USING/u.test(row.detail))?.detail || "";
      if (covering) {
        assert.match(videoScan, /USING COVERING INDEX idx_short_videos_recommendation_covering/u);
        const table = nativePrepare.call(this, "SELECT rootpage FROM sqlite_schema WHERE name='short_videos'").get();
        const operations = nativePrepare.call(this, `EXPLAIN ${sql}`).all(...input);
        const tableCursor = operations.find(row => row.opcode === "OpenRead" && row.p2 === table.rootpage)?.p1;
        assert(!operations.some(row => row.opcode === "Column" && row.p1 === tableCursor),
          "ranking must avoid reading wide video table rows");
      } else {
        assert.doesNotMatch(videoScan, /idx_short_videos_recommendation_covering/u, "the partial index must leave legacy SQL plans alone");
      }
      const kind = covering ? (sql.includes("ROW_NUMBER()") ? "covering" : "coveringGroup")
        : sql.includes("v.id NOT IN") ? "set" : "join";
      selectedQueries.push({ kind, videoScan });
      return statement.all(...input);
    } };
  };
  const store = createShortVideoStore({ dbPath: ":memory:", roots: [], skipStartupMaintenance: true, coverGenerateLimit: 0,
    coverDbPath: path.join(os.tmpdir(), "fanhao-recommendation-unopened-" + process.pid + ".sqlite") });
  try {
    store.prepareSchema();
    database.exec(`
      INSERT INTO short_videos(id,owner_user_id,author_sec_uid,author_name,visibility,published_at,create_time,source_path) VALUES
        ('tie-a-123456789','tied','tie','Tied','local_only','2026-09-03',100,''),
        ('tie-b-123456789','tied','tie','Tied','local_only','2026-09-04',100,''),
        ('active-1','active','sec-active','Active','local_only','2026-09-03',110,''),
        ('inactive-1','inactive','sec-inactive','Inactive','local_only','2026-09-03',90,''),
        ('other-1','other','sec-other','Other','local_only','2026-09-03',120,''),
        ('hidden-1','hidden','sec-hidden','Hidden','download_pending','2026-09-03',120,''),
        (NULL,'tied','tie','Tied','local_only','2026-09-05',100,''),
        (NULL,'only-null','sec-null','No ID','local_only','2026-09-05',100,'');
    `);
    const request = async (params = {}, former = false) => {
      const url = new URL("http://fixture.invalid/api/short-videos");
      url.search = new URLSearchParams({ source: "recommended", stats: "0", facets: "0", users: "0", limit: "30", ...params });
      let response;
      if (former) database.exec("BEGIN");
      tracing = true;
      try {
        assert.equal(await routeShortVideoApi({ method: "GET" }, {}, url, {
          shortVideoStore: store, sendJson(_res, status, data) { response = { status, data }; }
        }), true);
      } finally {
        tracing = false;
        if (former) database.exec("COMMIT");
      }
      assert.equal(response.status, 200, JSON.stringify(response.data));
      return response.data;
    };
    const invalidate = () => database.prepare("INSERT OR REPLACE INTO short_video_meta(key,value) VALUES('scanned_at',?)").run(String(++stamp));
    async function compare(params = {}, optimized = "coveringGroup", legacyIndex = "") {
      invalidate();
      const former = await request(params, true);
      invalidate();
      const current = await request(params);
      assert.deepEqual(current, former, "public recommendation payload and ordered IDs retain old SQL semantics");
      const scans = selectedQueries.splice(0);
      assert.deepEqual(scans.map(query => query.kind), ["join", optimized]);
      if (legacyIndex) assert(scans[0].videoScan.includes(legacyIndex), `expected the legacy fixture to use ${legacyIndex}`);
      return current;
    }
    const distribution = await compare({}, "covering", "idx_short_videos_distribution");
    assert.equal(distribution.total, 4, "tied scores still choose one representative per author");
    assert(distribution.videos.some(video => video.id === "tie-a-123456789"));
    database.exec("DELETE FROM short_videos WHERE id IS NULL");
    const grouped = await compare({}, "coveringGroup", "idx_short_videos_distribution");
    assert.deepEqual(grouped, distribution, "nullable-ID fallback and proven grouped scan retain the same tied winner");
    const coveringIndex = database.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name='idx_short_videos_recommendation_covering'").get().sql;
    const reorderedCoveringIndex = coveringIndex.replace(
      "visibility, media_type, actual_pixels, digg_count, id,", "visibility, id, media_type, actual_pixels, digg_count,"
    );
    assert.notEqual(reorderedCoveringIndex, coveringIndex);
    database.exec(`DROP INDEX idx_short_videos_recommendation_covering; ${reorderedCoveringIndex}`);
    await compare({}, "covering", "idx_short_videos_distribution");
    database.exec(`DROP INDEX idx_short_videos_recommendation_covering; ${coveringIndex}`);
    database.exec(`
      INSERT INTO short_video_user_actions(local_user_id,video_id,action_type,active) VALUES
        ('local:self','active-1','dislike',2), ('local:self','inactive-1','dislike',0),
        ('other-account','other-1','dislike',1), ('local:self','other-1','like',1);
    `);
    const sparse = await compare();
    const ids = sparse.videos.map(video => video.id);
    assert(!ids.includes("active-1") && !ids.includes("hidden-1"));
    assert(ids.includes("inactive-1") && ids.includes("other-1"));
    assert.equal(ids.filter(id => id.startsWith("tie-")).length, 1);
    assert.deepEqual(await request(), sparse);
    assert.equal(selectedQueries.length, 0, "the repeated page retains its existing cached rank");
    store.setUserAction("inactive-1", "dislike", { active: true });
    const disliked = await request();
    assert(!disliked.videos.some(video => video.id === "inactive-1"), "a local dislike invalidates a cached ranking");
    assert.deepEqual(selectedQueries.splice(0).map(query => query.kind), ["coveringGroup"]);
    store.setUserAction("inactive-1", "dislike", { active: false });
    const restored = await request();
    assert.deepEqual(restored.videos.map(video => video.id), ids, "clearing a dislike restores the video to its original rank");
    assert.deepEqual(selectedQueries.splice(0).map(query => query.kind), ["coveringGroup"]);
    assert.deepEqual((await compare({ limit: "1", offset: "1" })).videos.map(video => video.id), ids.slice(1, 2));
    assert.equal((await compare({ author: "sec-inactive" }, "join")).total, 1, "author queries keep their indexed join");

    database.exec("DROP INDEX idx_short_videos_distribution; DROP INDEX idx_short_videos_summary;");
    const size = await compare({}, "covering", "idx_short_videos_size");
    assert(size.videos.some(video => video.id === "tie-b-123456789"), "the descending legacy traversal must retain its different tied winner");

    database.exec(`
      WITH RECURSIVE source(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM source WHERE x<8193)
      INSERT INTO short_video_user_actions(local_user_id,video_id,action_type,active)
      SELECT 'local:self', 'synthetic-orphan-'||x, 'dislike',1 FROM source;
    `);
    await compare({}, "join");
    database.exec("DELETE FROM short_video_user_actions WHERE video_id LIKE 'synthetic-orphan-%'");
    database.exec("CREATE TEMP TABLE short_video_user_actions AS SELECT * FROM main.short_video_user_actions");
    await compare({}, "join");
    database.exec("DROP TABLE temp.short_video_user_actions; DELETE FROM short_videos;");
    assert.equal((await compare({}, "covering")).total, 0);
    database.exec("DROP INDEX idx_short_videos_recommendation_covering");
    await compare({}, "set", "idx_short_videos_size");
    assert.equal(database.isTransaction, false);
    console.log("short-video recommendation: grouped covering scan parity, tied/fallback paths, public dislike invalidation and cache reuse");
  } finally {
    DatabaseSync.prototype.prepare = nativePrepare;
    store.close();
  }
}

async function verifyFollowingAuthorSeeks() {
  const nativePrepare = DatabaseSync.prototype.prepare;
  let database, tracing = false, stamp = 0;
  const statements = [];
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    database = this;
    const statement = nativePrepare.call(this, sql, ...args);
    if (!tracing || sql.startsWith("EXPLAIN") || !sql.includes("WITH followed AS")) return statement;
    return { all(...input) {
      statements.push(!sql.includes("local_video_stats"));
      return statement.all(...input);
    } };
  };
  const store = createShortVideoStore({ dbPath: ":memory:", roots: [], skipStartupMaintenance: true,
    coverDbPath: path.join(os.tmpdir(), "fanhao-following-facet-unopened-" + process.pid + ".sqlite") });
  try {
    store.prepareSchema();
    database.exec(`
      WITH RECURSIVE fixture(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM fixture WHERE x<1200)
      INSERT INTO short_video_users(id,sec_uid,nickname,account_status)
      SELECT 'owner-'||x, 'sec-'||x, CASE WHEN x<4 THEN 'Tied' ELSE 'Fixture '||x END,
        CASE WHEN x=4 THEN 'banned' ELSE 'active' END FROM fixture;
      INSERT INTO short_videos(id,owner_user_id,aweme_id,visibility,is_liked,source_path) VALUES
        ('video-a','owner-1','duplicate','local_only',1,''),
        ('video-b','owner-1','duplicate','local_only',1,''),
        ('video-c','owner-1','','local_only',1,''),
        ('video-d','owner-1','','download_pending',1,''),
        ('video-e','owner-1','','local_only',0,''),
        ('video-f','owner-5','','local_only',1,'');
    `);
    const request = async (params = {}, former = false) => {
      const url = new URL("http://fixture.invalid/api/short-videos/authors");
      url.search = new URLSearchParams({ scope: "following", limit: "3", ...params });
      let result;
      if (former) database.exec("BEGIN");
      tracing = true;
      try {
        assert.equal(await routeShortVideoApi({ method: "GET" }, {}, url, {
          shortVideoStore: store, sendJson(_res, status, data) { result = { status, data }; }
        }), true);
      } finally {
        tracing = false;
        if (former) database.exec("COMMIT");
      }
      assert.equal(result.status, 200, JSON.stringify(result.data));
      return result.data;
    };
    const invalidate = () => database.prepare("INSERT OR REPLACE INTO short_video_meta(key,value) VALUES('scanned_at',?)").run(String(++stamp));
    async function compare(params = {}, optimized = true) {
      invalidate();
      const before = await request(params, true);
      invalidate();
      const after = await request(params);
      assert.deepEqual(after, before, "following list response, including stable ties, retains its grouped-query semantics");
      assert.deepEqual(statements.splice(0), [false, optimized]);
      assert.deepEqual(await request(params), after);
      assert.deepEqual(statements.splice(0), [], "warm requests still reuse the same author facet");
      return after;
    }
    assert.equal((await compare({}, false)).total, 0);
    const insert = database.prepare(`
      INSERT INTO short_video_follows(local_user_id,target_user_id,active,followed_at)
      SELECT 'local:self',id,1,'2026-09-01' FROM short_video_users WHERE id=?
    `);
    for (const id of [1, 2, 3, 4, 5]) insert.run("owner-" + id);
    const sparse = await compare({ sort: "liked" }, false);
    assert.deepEqual(sparse.authors.map(author => [author.id, author.count, author.likedCount]),
      [["owner-1", 4, 2], ["owner-5", 1, 1], ["owner-4", 0, 0]]);
    assert.equal(sparse.unlikedTotal, 3);
    assert.equal(sparse.bannedTotal, 1);
    assert.equal((await compare({ filter: "banned", q: "Fixture", offset: "0" }, false)).total, 1);
    for (let id = 6; id <= 1200; id++) insert.run("owner-" + id);
    assert.equal((await compare({ sort: "count", offset: "84" })).scopeTotal, 1200);

    database.exec(`
      CREATE TEMP TABLE short_video_follows AS SELECT * FROM main.short_video_follows;
      INSERT INTO temp.short_video_follows SELECT * FROM main.short_video_follows WHERE target_user_id='owner-1';
    `);
    const duplicate = await compare({ sort: "count" }, false);
    assert.equal(duplicate.scopeTotal, 1201);
    assert.equal(duplicate.authors[0]?.count, 8, "noncanonical duplicate follows must retain the old multiplied count");
    assert.equal(duplicate.authors[0]?.likedCount, 2, "liked IDs remain deduplicated even when the grouped join multiplies rows");
    assert.equal(database.isTransaction, false);
    console.log("short-video following authors: public parity, warm reuse, deduplication and legacy duplicate fallback passed");
  } finally {
    DatabaseSync.prototype.prepare = nativePrepare;
    store.close();
  }
}

async function verifyAdjacentCursor() {
  const storeUrl = new URL("../src/modules/short-videos/server/store.js", import.meta.url);
  const lookup = 'current = videoCatalogRowByAnyId(database, id, SHORT_VIDEO_NAVIGATION_CURSOR_COLUMNS);';
  const legacyLookup = `current = videoCatalogRowByAnyId(database, id, "id, liked_at");
      if (current) current = database.prepare("SELECT * FROM short_video_catalog WHERE id = ?").get(current.id);`;
  assert.equal(shortVideoStoreSource.split(lookup).length, 2);
  const legacySource = shortVideoStoreSource.replace(lookup, legacyLookup)
    .replace(/from "(\.\.?\/[^"\n]+)"/gu, (_, relative) => "from " + JSON.stringify(new URL(relative, storeUrl).href));
  const { createShortVideoStore: createLegacyStore } = await import(
    "data:text/javascript;base64," + Buffer.from(legacySource).toString("base64"));
  const anchorMetadata = JSON.stringify({ raw: "x".repeat(256 * 1024) });
  const prepare = DatabaseSync.prototype.prepare;
  const owners = [];
  function open(factory) {
    const store = factory({ dbPath: ":memory:", roots: [], skipStartupMaintenance: true });
    const owner = { store, db: null, anchorReads: 0, bytes: 0 };
    owners.push(owner);
    DatabaseSync.prototype.prepare = function (sql) { owner.db = this; return prepare.call(this, sql); };
    try { store.prepareSchema(); } finally { DatabaseSync.prototype.prepare = prepare; }
    const seed = owner.db.prepare(`INSERT INTO short_videos(id,aweme_id,source_path,title,published_at,liked_at,liked_sort_at,liked_sort_time,
      digg_count,comment_count,duration_ms,size_bytes,metadata_json,author_name,media_type,is_liked)
      VALUES (?,?,'','Fixture',?,?,?,?,?,?,?,?,?,'Fixture',?,1)`);
    for (const [id, alias, order] of [["before", "12345678901234001", 1], ["anchor", "22345678901234001", 2], ["after", "32345678901234001", 3]]) {
      seed.run(id, alias, `2026-01-0${order}`, `2026-01-0${order}`, `2026-01-0${order}`,
        order, order, order, order, order, order === 2 ? anchorMetadata : "{}", order === 1 ? "gallery" : "video");
      owner.db.prepare("INSERT INTO short_video_watch_history(local_user_id,video_id,last_watched_at) VALUES ('local:self',?,?)")
        .run(id, `2026-02-0${order}`);
    }
    owner.db.prepare = sql => {
      const statement = prepare.call(owner.db, sql);
      if (!/^SELECT .* FROM short_video_catalog WHERE id = \?$/u.test(sql)) return statement;
      return { get(id) {
        const row = statement.get(id);
        if (id === "anchor") {
          owner.anchorReads++;
          owner.bytes += Buffer.byteLength(row?.metadata_json || "");
        }
        return row;
      } };
    };
    return owner;
  }
  async function request(owner, id, query) {
    const response = {};
    const url = new URL(`http://fixture.invalid/api/short-videos/${encodeURIComponent(id)}/adjacent?${query}`);
    assert(await routeShortVideoApi({ method: "GET" }, response, url, {
      shortVideoStore: owner.store,
      sendJson: (res, status, data) => Object.assign(res, { status, body: JSON.stringify(data) }),
      notFound: res => { res.status = 404; }
    }));
    return response;
  }

  try {
    const before = open(createLegacyStore);
    const after = open(process.argv.includes("--legacy-adjacent-cursor") ? createLegacyStore : createShortVideoStore);
    const benchmarkQuery = "source=all&sort=published";
    const expected = await request(before, "anchor", benchmarkQuery);
    assert.equal(expected.status, 200);
    assert.deepEqual(await request(after, "anchor", benchmarkQuery), expected);
    assert.equal(before.anchorReads, 2);
    assert.equal(after.anchorReads, 1, "the neighbor request must read its anchor only once");
    assert.equal(before.bytes, Buffer.byteLength(anchorMetadata));
    assert.equal(after.bytes, 0, "the anchor read must not copy raw metadata from SQLite");
    const sorts = ["published", "publishedAsc", "likes", "likesAsc", "comments", "size", "duration"];
    const contexts = [...sorts.map(sort => `source=all&sort=${sort}`), "source=liked&sort=published", "source=liked&sort=publishedAsc",
      "source=history&sort=watched", "source=recommended", "source=all&sort=published&author=name:Fixture"];
    for (const query of contexts) for (const direction of ["prev", "next"]) {
      const params = `${query}&direction=${direction}`;
      assert.deepEqual(await request(after, "anchor", params), await request(before, "anchor", params), params);
    }
    for (const id of ["22345678901234001", "2234567890", "missing"]) {
      const expectedLookup = id === "missing" ? { status: 404 } : expected;
      assert.deepEqual(await request(after, id, benchmarkQuery), expectedLookup, id);
    }

    for (const owner of [before, after]) {
      const columns = owner.db.prepare("PRAGMA main.table_info(short_video_catalog)").all()
        .map(row => row.name).filter(name => name !== "recommendation_order_score").join(", ");
      owner.db.exec(`CREATE TEMP VIEW short_video_catalog AS SELECT ${columns} FROM main.short_video_catalog`);
    }
    const legacyView = "source=all&sort=published&author=name:Fixture";
    const expectedView = await request(before, "anchor", legacyView);
    assert.equal(expectedView.status, 200);
    assert.deepEqual(await request(after, "anchor", legacyView), expectedView, "legacy catalog view can omit an unrelated sort key");
    console.log("short-video-store: adjacent route parity and anchor SQL transfer checks passed");
  } finally {
    for (const owner of owners) owner.store.close();
  }
}

async function verifyRelatedCandidates() {
  const moduleUrl = new URL("../src/modules/short-videos/server/store.js", import.meta.url);
  const optimized = /indexedRelatedCandidates\(database, \{\s+currentTags, authorSecUid, id: current\.id, candidateLimit, candidateColumns, affinity, affinityArgs\s+\}\) \?\? /u;
  assert.match(shortVideoStoreSource, optimized);
  const oldSource = shortVideoStoreSource.replace(optimized, "")
    .replace(/from "(\.\.?\/[^"\n]+)"/gu, (_, relative) => "from " + JSON.stringify(new URL(relative, moduleUrl).href));
  const { createShortVideoStore: previous } = await import("data:text/javascript;base64," + Buffer.from(oldSource).toString("base64"));
  const engagementSlot = "boundedRelatedEngagementCandidates(database, current.id, fallbackLimit, candidateColumns) ?? ";
  assert.equal(shortVideoStoreSource.split(engagementSlot).length, 2);
  const previousEngagementSource = shortVideoStoreSource.replace(engagementSlot, "")
    .replace(/from "(\.\.?\/[^"\n]+)"/gu, (_, relative) => "from " + JSON.stringify(new URL(relative, moduleUrl).href));
  const { createShortVideoStore: previousEngagement } = await import("data:text/javascript;base64," + Buffer.from(previousEngagementSource).toString("base64"));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-related-"));
  const dbPath = path.join(directory, "catalog.sqlite");
  const options = { dbPath, coverDbPath: path.join(directory, "unopened.sqlite"), roots: [], skipStartupMaintenance: true };
  const bootstrap = createShortVideoStore(options);
  const owners = [];
  let writer;
  function open(factory) {
    const owner = { store: factory({ ...options, readOnly: true }), work: null };
    owners.push(owner);
    const native = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function (sql) { owner.db = this; return native.call(this, sql); };
    try { owner.store.prepareSchema(); } finally { DatabaseSync.prototype.prepare = native; }
    const prepare = owner.db.prepare.bind(owner.db);
    owner.db.prepare = sql => {
      const statement = prepare(sql);
      const engagement = sql.includes("WITH best AS MATERIALIZED") ? "datePrefix"
        : sql.includes("WHERE (digg_count, comment_count) = (") ? "tieProbe"
        : sql.includes("FROM short_video_stats s INDEXED BY idx_short_video_stats_engagement") ? "originalEngagement" : null;
      const work = owner.work?.engagement;
      if (engagement && work) {
        const method = engagement === "tieProbe" ? "get" : "all";
        return { [method](...args) {
          work.operations.push(engagement);
          if (work.failure === engagement) throw new Error("synthetic engagement read failed");
          if (engagement === "datePrefix") work.beforePrefix?.();
          const plan = text => prepare("EXPLAIN QUERY PLAN " + text).all(...args).map(row => row.detail);
          work.plans.set(engagement, plan(sql));
          if (!work.visits || engagement === "tieProbe") return statement[method](...args);
          owner.db.function("fixture_related_visit", column => {
            work.visits.set(engagement, (work.visits.get(engagement) || 0) + 1);
            return column;
          });
          const instrumented = engagement === "datePrefix"
            ? sql.replace("ORDER BY v.published_at DESC LIMIT ?", "WHERE fixture_related_visit(v.published_at) IS v.published_at ORDER BY v.published_at DESC LIMIT ?")
            : sql.replace("WHERE v.visibility =", "WHERE fixture_related_visit(s.video_id) IS s.video_id AND v.visibility =");
          assert.deepEqual(plan(instrumented), work.plans.get(engagement), "candidate counters preserve the native scan plan");
          return prepare(instrumented).all(...args);
        } };
      }
      const kind = sql.includes("WITH tag_ids AS MATERIALIZED") ? "indexed"
        : sql.includes("FROM short_videos v") && sql.includes("v.tags_text LIKE") ? "original" : null;
      if (!kind || !owner.work) return statement;
      return { all(...args) {
        owner.work.operations.push(kind);
        if (owner.work.failure === kind) throw new Error("synthetic related read failed");
        if (kind === "indexed") owner.work.beforeIndexed?.();
        if (owner.work.explain && kind === "indexed") owner.work.plan = prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail);
        const rows = statement.all(...args);
        if (kind === "indexed") owner.work.total = rows[0].total;
        return rows;
      } };
    };
    return owner;
  }
  async function route(owner, id, limit = 24, work = null) {
    owner.work = work;
    const response = {};
    try {
      const url = new URL(`http://fixture/api/short-videos/${id}/related?limit=${limit}`);
      assert(await routeShortVideoApi({ method: "GET" }, response, url, {
        shortVideoStore: owner.store,
        sendJson: (res, status, data) => Object.assign(res, { status, data }),
        notFound: res => { res.status = 404; }
      }));
      return response;
    } finally { owner.work = null; }
  }
  const median = values => +values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2);
  try {
    bootstrap.prepareSchema();
    bootstrap.close();
    writer = new DatabaseSync(dbPath);
    writer.prepare(`WITH RECURSIVE rows(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM rows WHERE i<70000)
      INSERT INTO short_videos(id,aweme_id,author_sec_uid,author_name,title,description,tags_json,tags_text,
        visibility,media_type,published_at,liked_at,source_path,digg_count)
      SELECT 'v-'||i,'a-'||i,'author-'||(i%2000),'Author '||(i%2000),'Title '||i,?,
        CASE WHEN i%131=0 THEN '["RareTopic"]' ELSE '["普通视频"]' END,
        CASE WHEN i%131=0 THEN 'prefixraretopicsuffix' ELSE '普通视频' END,
        CASE WHEN i%17=0 THEN 'download_pending' ELSE 'local_only' END,
        CASE WHEN i%5=0 THEN 'gallery' ELSE 'video' END,printf('%08d',i),printf('%08d',i),'synthetic/'||i,i%15000 FROM rows
    `).run("合成元数据".repeat(50));
    const factories = [previous, createShortVideoStore];
    const cold = [[], []];
    for (let pair = 0; pair < 3; pair++) {
      const replies = [];
      for (const mode of pair % 2 ? [1, 0] : [0, 1]) {
        const owner = open(factories[mode]);
        const start = performance.now();
        replies[mode] = await route(owner, "v-131");
        cold[mode].push(performance.now() - start);
        owner.store.close();
      }
      assert.deepEqual(replies[0], replies[1]);
    }
    const [before, after] = factories.map(open);
    const equivalent = async (id, limit, operations, extra = {}) => {
      const work = { operations: [], ...extra };
      const response = await route(after, id, limit, work);
      assert.deepEqual(response, await route(before, id, limit));
      assert.deepEqual(work.operations, operations);
      return { response, work };
    };
    const sparse = await equivalent("v-131", 24, ["indexed"], { explain: true });
    assert.equal(sparse.response.status, 200);
    assert.equal(sparse.response.data.videos.length, 24);
    assert(sparse.work.plan.some(line => line.includes("short_video_search VIRTUAL TABLE INDEX")));
    assert(sparse.work.plan.some(line => /COVERING INDEX idx_short_videos_author_published.*author_sec_uid=\?/u.test(line)));
    const dense = await equivalent("v-132", 24, ["indexed", "original"]);
    assert.equal(dense.work.total, 1025);
    await equivalent("v-131", 24, ["indexed", "original"], { failure: "indexed" });
    assert.equal((await equivalent("missing", 24, [])).response.status, 404);
    const warm = {};
    for (const [name, id, limit] of [["sparse", "v-131", 24], ["sparse72", "v-131", 72], ["dense", "v-132", 24]]) {
      const samples = [[], []];
      for (let pair = 0; pair < 5; pair++) {
        const replies = [];
        for (const mode of pair % 2 ? [1, 0] : [0, 1]) {
          const start = performance.now();
          replies[mode] = await route([before, after][mode], id, limit);
          samples[mode].push(performance.now() - start);
        }
        assert.deepEqual(replies[0], replies[1]);
      }
      warm[name] = samples.map(median);
    }
    writer.exec(`UPDATE short_videos SET tags_json='["RareTopic","少见词"]' WHERE id='v-131';
      UPDATE short_videos SET tags_json='["少见词"]',tags_text='前少见词后',media_type='video',digg_count=100000000 WHERE id='v-70000';
      UPDATE short_videos SET published_at='00070000',liked_at='00070000' WHERE id='v-69823';
      DELETE FROM short_videos WHERE id='v-69954';
      UPDATE short_videos SET tags_json='["短词"]',tags_text='短词' WHERE id='v-133';
      UPDATE short_videos SET tags_json='["literal%"]',tags_text='literal%' WHERE id='v-134';
      UPDATE short_videos SET author_sec_uid='',tags_json='["RareTopic"]' WHERE id='v-135';`);
    assert((await equivalent("v-131", 24, ["indexed"])).response.data.videos.some(row => row.id === "v-70000"));
    await equivalent("v-133", 24, ["original"]);
    await equivalent("v-134", 24, ["original"]);
    await equivalent("v-135", 24, ["original"]);
    await equivalent("v-131", 24, ["indexed", "original"], { beforeIndexed() {
      writer.exec(`DROP TRIGGER short_video_search_au;
        UPDATE short_videos SET tags_json='["少见词"]',tags_text='少见词' WHERE id='v-69999';`);
    } });
    await equivalent("v-131", 24, ["original"]);
    for (const owner of [before, after]) await assert.rejects(route(owner, "v-131", 24, { operations: [], failure: "original" }),
      { name: "Error", message: "synthetic related read failed" });
    console.log(JSON.stringify({ check: "short-video-related-candidates", videos: 70000, coldMedianMs: cold.map(median), warmMedianMs: warm }));

    const oldEngagement = open(previousEngagement);
    const measureEngagement = async (owner, id, limit, extra = {}) => {
      const engagement = { operations: [], plans: new Map(), visits: new Map(), ...extra };
      const response = await route(owner, id, limit, { operations: [], engagement });
      assert.equal(owner.db.isTransaction, false, "the related read releases its own snapshot");
      return { response, ...engagement };
    };
    const sameEngagement = async (id, limit, operations, extra = {}) => {
      const next = await measureEngagement(after, id, limit, extra);
      const former = await measureEngagement(oldEngagement, id, limit);
      assert.equal(JSON.stringify(next.response), JSON.stringify(former.response), "original engagement response bytes");
      assert.equal(next.response.status, 200);
      assert.equal(next.response.data.total, limit);
      assert.deepEqual(next.operations, operations);
      assert.deepEqual(former.operations, ["originalEngagement"]);
      return { next, former };
    };
    writer.exec(`INSERT INTO short_video_stats(video_id, digg_count, comment_count, collect_count)
        SELECT id, 0, 0, 0 FROM short_videos;
      UPDATE short_videos SET author_sec_uid='', author_name='', tags_json='[]', tags_text='' WHERE id='v-1';
      UPDATE short_videos SET author_sec_uid='fixture-author', author_name='Fixture Author', tags_json='["fixturetag"]', tags_text='fixturetag'
        WHERE id IN ('v-2','v-69998','v-69999');
      UPDATE short_videos SET published_at='00070000' WHERE id IN ('v-69998','v-69999');`);
    const fullProbe = ["tieProbe", "datePrefix"];
    const fullFallback = [...fullProbe, "originalEngagement"];
    const tied = await sameEngagement("v-1", 24, fullProbe);
    assert(tied.next.plans.get("tieProbe").some(line => /USING COVERING INDEX idx_short_video_stats_engagement \(digg_count=\? AND comment_count=\?\)/u.test(line)));
    const datePlan = tied.next.plans.get("datePrefix");
    const datePrefixStart = datePlan.indexOf("MATERIALIZE recent");
    const datePrefixEnd = datePlan.findIndex((line, index) => index > datePrefixStart && line.startsWith("MATERIALIZE "));
    assert.deepEqual(datePlan.slice(datePrefixStart, datePrefixEnd), ["MATERIALIZE recent", "SCAN v USING INDEX idx_short_videos_published"], "the raw prefix uses the existing date order with no sort");
    assert.equal(tied.next.visits.get("datePrefix"), 960);
    assert(tied.former.visits.get("originalEngagement") > 69000, "old engagement query scans the entire highest pair");
    const combined = await sameEngagement("v-2", 72, fullProbe);
    assert.equal(combined.next.visits.get("datePrefix"), 2880);
    assert.equal(new Set(combined.next.response.data.videos.map(row => row.id)).size, 72, "affinity candidates and fallback remain deduplicated");
    await sameEngagement("v-1", 24, fullFallback, { failure: "datePrefix" });

    // A write between the schema check and the date read cannot alter the
    // selected cutoff or rank halfway through the proof.
    const beforeExternal = await route(oldEngagement, "v-1");
    const snapshot = await measureEngagement(after, "v-1", 24, { beforePrefix() {
      writer.exec("UPDATE short_video_stats SET digg_count=1000000 WHERE video_id='v-60000'");
    } });
    assert.equal(JSON.stringify(snapshot.response), JSON.stringify(beforeExternal));
    const changed = await sameEngagement("v-1", 24, ["tieProbe", "originalEngagement"]);
    assert(changed.next.response.data.videos.some(row => row.id === "v-60000"));

    writer.exec(`UPDATE short_video_stats SET digg_count=0;
      UPDATE short_videos SET published_at='z' WHERE id GLOB 'v-69*';`);
    const cutoff = await sameEngagement("v-1", 24, fullFallback);
    assert.equal(cutoff.next.visits.get("datePrefix"), 960, "a cutoff tie keeps the raw proof bounded");
    writer.exec(`UPDATE short_videos SET published_at=printf('%08d',CAST(substr(id,3) AS INTEGER)) WHERE published_at='z';
      UPDATE short_video_stats SET digg_count=CASE WHEN CAST(substr(video_id,3) AS INTEGER)<5000 THEN 10 ELSE 0 END;`);
    await sameEngagement("v-1", 24, fullFallback);
    writer.exec("UPDATE short_video_stats SET digg_count=CAST(substr(video_id,3) AS INTEGER) / 40");
    await sameEngagement("v-1", 24, ["tieProbe", "originalEngagement"]);
    writer.exec("UPDATE short_video_stats SET digg_count=CAST(substr(video_id,3) AS INTEGER)");
    await sameEngagement("v-1", 24, ["tieProbe", "originalEngagement"]);
    writer.exec(`UPDATE short_video_stats SET digg_count=0;
      DROP INDEX idx_short_videos_published;
      CREATE INDEX idx_short_videos_published ON short_videos(published_at, id);`);
    await sameEngagement("v-1", 24, ["tieProbe", "originalEngagement"]);
    console.log(JSON.stringify({ check: "short-video-related-engagement", videos: 70000,
      beforeVisits: tied.former.visits.get("originalEngagement"), afterDateVisits: tied.next.visits.get("datePrefix") }));
  } finally {
    writer?.close();
    bootstrap.close();
    for (const { store } of owners) store.close();
    const owned = fs.realpathSync(directory);
    assert.equal(path.dirname(owned), fs.realpathSync(os.tmpdir()));
    assert(path.basename(owned).startsWith("fanhao-short-related-"));
    for (const item of fs.readdirSync(owned, { withFileTypes: true })) {
      assert(item.isFile());
      fs.unlinkSync(path.join(owned, item.name));
    }
    fs.rmdirSync(owned);
  }
}

async function verifyAuthorMentionCounts() {
  const moduleUrl = new URL("../src/modules/short-videos/server/store.js", import.meta.url);
  const optimized = "exactSecUid ? database.prepare(sql) : prepareAuthorMentionQuery(database, sql, countSql, queryArgs)";
  assert.equal(shortVideoStoreSource.split(optimized).length, 2);
  const legacySource = shortVideoStoreSource.replace(optimized, "database.prepare(sql)")
    .replace(/from "(\.\.?\/[^"\n]+)"/gu, (_match, relative) => `from ${JSON.stringify(new URL(relative, moduleUrl).href)}`);
  const { createShortVideoStore: previous } = await import(`data:text/javascript;base64,${Buffer.from(legacySource).toString("base64")}`);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-author-mention-"));
  const dbPath = path.join(directory, "catalog.sqlite"), coverDbPath = path.join(directory, "unopened.sqlite"), owners = [];
  let observe = false, failRead = false;
  function open(factory = createShortVideoStore, readOnly = true) {
    const owner = { store: factory({ dbPath, coverDbPath, roots: [], readOnly, skipStartupMaintenance: true }) };
    owners.push(owner);
    const original = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function(sql) { owner.db = this; return original.call(this, sql); };
    try { owner.store.prepareSchema(); } finally { DatabaseSync.prototype.prepare = original; }
    const prepare = owner.db.prepare.bind(owner.db);
    owner.db.prepare = sql => {
      const statement = prepare(sql);
      if (!(observe || failRead) || /^EXPLAIN/u.test(sql) || !sql.includes("FROM short_video_users users") || !sql.includes("AS following")) return statement;
      return { get(...args) {
        if (failRead) throw new Error("private synthetic mention read failure");
        owner.plan = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(row => row.detail);
        return statement.get(...args);
      } };
    };
    return owner;
  }
  async function route(owner, mention, expected = 200) {
    const response = {};
    const url = new URL(`http://fixture/api/short-videos/authors/resolve?mention=${encodeURIComponent(mention)}`);
    assert(await routeShortVideoApi({ method: "GET" }, response, url, {
      shortVideoStore: owner.store, sendJson: (res, status, data) => Object.assign(res, { status, data })
    }));
    assert.equal(response.status, expected);
    return response;
  }
  const median = samples => +samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)].toFixed(3);
  try {
    const writer = open(createShortVideoStore, false);
    writer.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1000)
      INSERT INTO short_video_users(id,sec_uid,nickname) SELECT 'u'||i,'sec'||i,CASE WHEN i<=40 THEN 'Shared Name' ELSE 'Author '||i END FROM n;
      UPDATE short_video_users SET nickname_history_json='[{"value":"Earlier Name"}]', unique_id='legacy-handle', short_id='1234' WHERE id='u500';
      INSERT INTO short_video_users(id,sec_uid,nickname) VALUES('','empty-sec','Empty Owner'),('u-exact','MS4wLjABfixture','Exact');
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100000)
      INSERT INTO short_videos(id,aweme_id,owner_user_id,author_sec_uid,title,source_path,visibility)
      SELECT 'v'||i,'v'||i,CASE WHEN i%7=0 THEN '' ELSE 'u'||(i%1000+1) END,'sec'||(i%1000+1),'Synthetic '||i,'',
        CASE WHEN i%41=0 THEN 'download_pending' ELSE 'local_only' END FROM n;`);
    writer.store.close();
    const factories = [previous, createShortVideoStore], cold = [[], []];
    for (let round = 0; round < 3; round++) {
      const responses = [];
      for (const i of (round % 2 ? [1, 0] : [0, 1])) {
        const owner = open(factories[i]), start = performance.now();
        responses[i] = await route(owner, "Shared Name"); cold[i].push(performance.now() - start); owner.store.close();
      }
      assert.deepEqual(responses[1], responses[0]);
    }
    const before = open(previous), after = open();
    for (const [mention, status] of [["Shared Name",200],["@Author 500",200],["Earlier Name",200],["legacy-handle",200],
      ["1234",200],["MS4wLjABfixture",200],["not present",404]]) assert.deepEqual(await route(after, mention, status), await route(before, mention, status));
    observe = true;
    assert.deepEqual(await route(after, "Shared Name"), await route(before, "Shared Name"));
    observe = false;
    assert(before.plan.some(line => /idx_short_videos_author_facet \(visibility=\?\)/u.test(line)));
    assert(after.plan.some(line => /owner_user_id=\?/u.test(line)) && after.plan.some(line => /author_sec_uid=\?/u.test(line)));
    const warm = {};
    for (const mention of ["Author 500", "Shared Name"]) {
      const samples = [[], []];
      for (let round = 0; round < 7; round++) for (const i of (round % 2 ? [1, 0] : [0, 1])) {
        const start = performance.now(); await route([before, after][i], mention); samples[i].push(performance.now() - start);
      }
      warm[mention] = samples.map(median);
    }
    const mutation = new DatabaseSync(dbPath), log = console.error;
    try {
      console.error = () => {}; failRead = true;
      assert.deepEqual(await route(after, "Shared Name", 500), await route(before, "Shared Name", 500));
      failRead = false;
      mutation.exec(`UPDATE short_video_users SET nickname_history_json='["bad item"]' WHERE id='u1000'`);
      assert.deepEqual(await route(after, "Shared Name", 503), await route(before, "Shared Name", 503));
      mutation.exec(`UPDATE short_video_users SET nickname_history_json='[]' WHERE id='u1000';
        DROP INDEX idx_short_videos_owner; DROP INDEX idx_short_videos_owner_visibility; DROP INDEX idx_short_videos_following_stats;`);
      before.store.close(); after.store.close();
      const legacyBefore = open(previous), legacyAfter = open();
      observe = true;
      assert.deepEqual(await route(legacyAfter, "Shared Name"), await route(legacyBefore, "Shared Name"));
      assert.deepEqual(legacyAfter.plan, legacyBefore.plan, "legacy storage without an owner seek retains the original statement");
      observe = false;
    } finally { failRead = false; console.error = log; mutation.close(); }
    const nullable = factories.map(factory => open(factory, false));
    for (const { db } of nullable) db.exec(`CREATE TEMP TABLE short_videos(owner_user_id TEXT, author_sec_uid TEXT, visibility TEXT);
      CREATE INDEX temp.fixture_owner ON short_videos(owner_user_id,visibility);
      CREATE INDEX temp.fixture_sec ON short_videos(author_sec_uid,visibility);
      INSERT INTO short_videos VALUES(NULL,'empty-sec','local_only'),('','empty-sec','local_only'),
        ('','other','local_only'),(NULL,'other','local_only'),('other','empty-sec','local_only'),('','empty-sec','download_pending');`);
    observe = true;
    const old = await route(nullable[0], "Empty Owner"), next = await route(nullable[1], "Empty Owner");
    assert.deepEqual(next, old); assert.equal(next.data.author.count, 3);
    assert(nullable[1].plan.some(line => line.includes("fixture_owner")) && nullable[1].plan.some(line => line.includes("fixture_sec")));
    console.log(JSON.stringify({ check: "short-video-author-mention-counts", videos: 100000, sameNameAuthors: 40,
      completeRouteOracles: 13, errorOracles: 2, coldSameNameMedianMs: cold.map(median), warmMedianMs: warm }));
  } finally {
    for (const { store } of owners) store.close();
    assert(!fs.existsSync(coverDbPath));
    for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name));
    fs.rmdirSync(directory);
  }
}

async function verifySuggestionQueryBudget() {
  const moduleUrl = new URL("../src/modules/short-videos/server/store.js", import.meta.url);
  const normalizedSource = shortVideoStoreSource.replace(/\r\n/g, "\n");
  const start = normalizedSource.indexOf("  function searchSuggestions(");
  const end = normalizedSource.indexOf("\nfunction summary()", start);
  assert(start >= 0 && end > start, "actual suggestion implementation must be discoverable");
  const actualFunction = normalizedSource.slice(start, end);
  const fallbackStart = actualFunction.indexOf("    const authorWhere = author ?");
  assert(fallbackStart > 0, "restore only the LIKE fallback for the old response oracle");
  const prefix = actualFunction.slice(0, fallbackStart)
    .replace(/^      let schemaVersion;\n      if \(isShortVideoTrigramLiteral\(query\)\) \{[\s\S]*?^      \}\n/mu, "")
    .replace(/^      if \(!indexedRows\.length && Number\.isInteger\(schemaVersion\)\) \{[\s\S]*?^      \}\n/mu, "");
  assert(!prefix.includes("schemaVersion"), "the old response oracle must execute the LIKE fallback after a trigram miss");
  let fallback = actualFunction.slice(fallbackStart);
  const guard = "    if (suggestions.length >= limit) return { query, media, author, suggestions };\n";
  assert.equal(fallback.split(guard).length, 3, "both deferred stages must be available for the old eager negative control");
  const tagStart = fallback.indexOf("    const tagRows = database.prepare(");
  const tagEnd = fallback.indexOf("    const tagCounts = new Map();", tagStart);
  const titleStart = fallback.indexOf("    const titleRows = database.prepare(");
  const titleEnd = fallback.indexOf("    for (const row of titleRows)", titleStart);
  assert(tagStart >= 0 && tagEnd > tagStart && titleStart > tagEnd && titleEnd > titleStart);
  const tagSql = fallback.slice(tagStart, tagEnd);
  const titleSql = fallback.slice(titleStart, titleEnd);
  fallback = fallback.replace(titleSql, "").replace(tagSql, "").replaceAll(guard, "");
  fallback = fallback.replace("    const suggestions = [];", `${tagSql}${titleSql}    const suggestions = [];`);
  const oldSource = normalizedSource.replace(actualFunction, prefix + fallback)
    .replace(/from "(\.\.?\/[^"\n]+)"/g, (_match, relative) => `from ${JSON.stringify(new URL(relative, moduleUrl).href)}`);
  const { createShortVideoStore: createOldStore } = await import(`data:text/javascript;base64,${Buffer.from(oldSource).toString("base64")}`);
  const createTestedStore = process.argv.includes("--legacy-suggestion-eager") ? createOldStore : createShortVideoStore;
  const originalPrepare = DatabaseSync.prototype.prepare;
  const originalParse = JSON.parse;
  let capturedDatabase;
  let observing = false;
  let sqlReads = [];
  let parses = 0;
  DatabaseSync.prototype.prepare = function(sql) {
    capturedDatabase = this;
    const statement = originalPrepare.call(this, sql);
    if (!observing) return statement;
    const kind = sql === "PRAGMA main.schema_version" ? "schema"
      : sql.includes("FROM main.sqlite_schema") && sql.includes("'short_video_search_au'") ? "trigramProof"
      : sql.includes("short_video_search MATCH") ? "fts"
      : sql.includes("SELECT tags_json") ? "tags"
      : sql.includes("SELECT title, author_name") ? "titles"
      : sql.includes("author_name AS label") ? "authors"
      : sql.includes("SUM(video_count)") ? "indexedAuthors" : "other";
    return new Proxy(statement, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== "function") return value;
        return (...args) => {
          const result = value.apply(target, args);
          if (key === "all" || key === "get") sqlReads.push({ kind, rows: Array.isArray(result) ? result.length : result ? 1 : 0 });
          return result;
        };
      }
    });
  };
  JSON.parse = function(...args) {
    if (observing) parses++;
    return originalParse.apply(this, args);
  };
  const unopenedCoverPath = path.join(os.tmpdir(), `fanhao-suggestions-unopened-${process.pid}.sqlite`);
  const options = { dbPath: ":memory:", coverDbPath: unopenedCoverPath, roots: [], skipStartupMaintenance: true, trustExplicitInvalidation: true, coverGenerateLimit: 0 };
  let store;
  let oldStore;
  let checks = 0;
  const count = 3000;
  try {
    assert(!fs.existsSync(unopenedCoverPath), "suggestion setup must never reuse an existing cover database");
    store = createTestedStore(options);
    store.prepareSchema();
    const db = capturedDatabase;
    oldStore = createOldStore(options);
    oldStore.prepareSchema();
    const oldDb = capturedDatabase;
    const databases = [db, oldDb];
    const insertSql = "INSERT INTO short_videos(id,aweme_id,owner_user_id,author_sec_uid,author_name,title,tags_json,tags_text,source_path,published_at,media_type,visibility) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)";
    function insertVideo(database, { id, owner = "private-user", author = "privateAuthor", name = "Legacy Creator", title = `美食 标题 ${id}`, tags = [], media = "video", published = "zzzzzzz", visibility = "local_only" }) {
      database.prepare(insertSql).run(id, `aw:${id}`, owner, author, name, title, JSON.stringify(tags), tags.join(" "), `synthetic-${id}.mp4`, published, media, visibility);
    }
    const tags = ["美食烹饪", "美食家常", "美食探店", "美食甜品", "美食烧烤", "美食面食", "美食素食", "美食汤饭"];
    for (const database of databases) {
      database.exec("BEGIN");
      database.prepare("INSERT INTO short_video_users(id,sec_uid,nickname) VALUES('private-user','privateAuthor','Current Creator')").run();
      for (let i = 0; i < count; i++) insertVideo(database, { id: `v${i}`, tags, media: i % 5 === 0 ? "gallery" : "video", published: String(i).padStart(6, "0") });
      insertVideo(database, { id: "pending", tags, published: "zzzzzzzzz", visibility: "download_pending" });
      database.exec("COMMIT");
    }
    function run(owner, params) {
      sqlReads = [];
      parses = 0;
      observing = true;
      try {
        const response = owner.searchSuggestions({ searchParams: new URLSearchParams(params) });
        return { response, json: JSON.stringify(response), reads: [...sqlReads], parses };
      } finally { observing = false; }
    }
    function compare(params, budget) {
      const old = run(oldStore, params);
      const current = run(store, params);
      assert.equal(current.json, old.json, `complete suggestion response must equal the old eager oracle: ${JSON.stringify(params)}`);
      if (budget) {
        assert.deepEqual(current.reads.map(row => [row.kind, row.rows]), budget.reads, `unused suggestion SQL budget: ${JSON.stringify(params)}`);
        assert.equal(current.parses, budget.parses, `suggestion JSON parse budget: ${JSON.stringify(params)}`);
      }
      checks++;
      return { old, current };
    }
    const normal = compare({ q: "美食", limit: "8" }, { reads: [["indexedAuthors", 0], ["authors", 0], ["tags", 160]], parses: 160 });
    assert.equal(normal.old.reads.at(-1).kind, "titles");
    assert.equal(normal.old.reads.at(-1).rows, 16);
    assert.equal(normal.current.response.suggestions.length, 8);
    assert(normal.current.response.suggestions.every(item => item.detail === "160 条相关作品"), "tag detail must retain the complete 160-row sample");
    compare({ q: "食", limit: "1" }, { reads: [["indexedAuthors", 0], ["authors", 0], ["tags", 160]], parses: 160 });
    compare({ q: "美食", limit: "8", author: "privateAuthor" }, { reads: [["authors", 0], ["tags", 160]], parses: 160 });
    compare({ q: "美食", limit: "8", author: "privateAuthor", media: "gallery" }, { reads: [["authors", 0], ["tags", 160]], parses: 160 });
    compare({ q: "美食", limit: "8", media: "gallery" }, { reads: [["indexedAuthors", 0], ["authors", 0], ["tags", 160]], parses: 160 });
    compare({ q: "美食", limit: "8", media: "video" }, { reads: [["indexedAuthors", 0], ["authors", 0], ["tags", 160]], parses: 160 });
    compare({ search: "美食", limit: "8", type: "gallery" });
    const shortage = compare({ q: "美食", limit: "12" }, { reads: [["indexedAuthors", 0], ["authors", 0], ["tags", 160], ["titles", 24]], parses: 160 });
    assert.equal(shortage.current.response.suggestions.length, 12);
    const verifiedMiss = [["schema", 1], ["fts", 0], ["trigramProof", 7], ["schema", 1]];
    for (const q of ["NoSuchNeedle", "缺字连输", "123缺字"]) {
      const miss = compare({ q, limit: "8" }, { reads: [["indexedAuthors", 0], ...verifiedMiss], parses: 0 });
      assert.deepEqual(miss.old.reads.slice(-3).map(row => row.kind), ["authors", "tags", "titles"]);
    }
    compare({ q: "No-Such-Needle" }, { reads: [["indexedAuthors", 0], ["fts", 0], ["authors", 0], ["tags", 0], ["titles", 0]], parses: 0 });
    for (const database of databases) {
      insertVideo(database, { id: "scope-pending", title: "UnscopedPending", visibility: "download_pending" });
      insertVideo(database, { id: "scope-video", owner: "", title: "ScopePhrase", name: "Scope Name", author: "scope-author" });
      database.exec("UPDATE short_videos SET description = 'DescriptionOnly' WHERE id = 'v0'");
    }
    compare({ q: "UnscopedPending" }, { reads: [["indexedAuthors", 0], ...verifiedMiss], parses: 0 });
    compare({ q: "ScopePhrase", media: "gallery" }, { reads: [["indexedAuthors", 0], ...verifiedMiss], parses: 0 });
    compare({ q: "ScopePhrase", author: "wrong-author" }, { reads: verifiedMiss, parses: 0 });
    compare({ q: "ScopePhrase", author: "name:Wrong Name" }, { reads: verifiedMiss, parses: 0 });
    const mixedCase = compare({ q: "scopephrase", media: "video", author: "name:Scope Name" }, { reads: [["schema", 1], ["fts", 1]], parses: 1 });
    assert.equal(mixedCase.current.response.suggestions[0].label, "ScopePhrase");
    compare({ q: "DescriptionOnly" }, { reads: [["indexedAuthors", 0], ["schema", 1], ["fts", 1], ["authors", 0], ["tags", 0], ["titles", 0]], parses: 1 });
    for (const database of databases) {
      database.exec(`CREATE VIRTUAL TABLE temp.short_video_search USING fts5(
        video_id, media_type, visibility, published_at, author_sec_uid, tags_json, title, author_name, tags_text
      );
      INSERT INTO temp.short_video_search VALUES('legacy', 'video', 'local_only', 'now', '', '[]', 'prefixNeedleSuffix', '', '');`);
    }
    try {
      const unverified = compare({ q: "Needle" }, { reads: [["indexedAuthors", 0], ["schema", 1], ["fts", 0], ["trigramProof", 0], ["authors", 0], ["tags", 0], ["titles", 1]], parses: 0 });
      assert.equal(unverified.current.response.suggestions[0].label, "prefixNeedleSuffix");
    } finally {
      for (const database of databases) database.exec("DROP TABLE temp.short_video_search");
    }
    compare({ q: "   ", limit: "8" }, { reads: [], parses: 0 });
    compare({ q: "美食烹饪", limit: "8" }, { reads: [["indexedAuthors", 0], ["schema", 1], ["fts", 160]], parses: 160 });
    compare({ q: "美食烹饪", limit: "8", author: "privateAuthor", media: "gallery" }, { reads: [["schema", 1], ["fts", 160]], parses: 160 });
    for (const database of databases) database.exec("UPDATE short_videos SET author_name='美食作者 ' || (CAST(substr(id,2) AS INTEGER)%8) WHERE id LIKE 'v%'");
    const authorFilled = compare({ q: "美食", limit: "8" }, { reads: [["indexedAuthors", 0], ["authors", 8]], parses: 0 });
    assert.equal(authorFilled.old.parses, 160);
    assert.deepEqual(authorFilled.current.response.suggestions.map(item => item.kind), Array(8).fill("author"));
    compare({ q: "美食", limit: "1", media: "gallery" }, { reads: [["indexedAuthors", 0], ["authors", 1]], parses: 0 });
    compare({ q: "美食", limit: "12", author: "name:美食作者 0" }, { reads: [["authors", 1], ["tags", 160], ["titles", 24]], parses: 160 });
    for (const database of databases) {
      for (const [i, literal] of ["%", "_", "\\"].entries()) insertVideo(database, { id: `literal${i}`, author: "special-author", name: `Literal${literal}Author`, title: `Literal${literal}Title`, tags: [`Literal${literal}Tag`], media: i === 1 ? "gallery" : "video" });
      insertVideo(database, { id: "long-title", title: `${"长".repeat(120)} trailing`, tags: [] });
      insertVideo(database, { id: "long-author", author: "a".repeat(1000), title: "界面标题", tags: ["界面标签"] });
    }
    for (const q of ["%", "_", "\\"]) for (const media of ["all", "gallery"]) {
      const literal = compare({ q, limit: "8", media });
      const matches = media === "all" || q === "_";
      assert.equal(literal.current.response.suggestions.length, matches ? 3 : 0, "LIKE escape must match only the literal row within its media scope");
    }
    const longQuery = compare({ q: `  ${"长".repeat(140)}  `, limit: "8" }, { reads: [["indexedAuthors", 0], ["schema", 1], ["fts", 1]], parses: 1 });
    assert.equal(longQuery.current.response.query.length, 120);
    assert.equal(longQuery.current.response.suggestions[0].label, `${"长".repeat(56)}…`);
    const longAuthor = compare({ q: "界面", author: `  ${"a".repeat(1005)}  `, limit: "8" }, { reads: [["authors", 0], ["tags", 1], ["titles", 1]], parses: 1 });
    assert.equal(longAuthor.current.response.author.length, 1000);
    for (const database of databases) database.exec("UPDATE short_videos SET author_name=CASE WHEN CAST(substr(id,2) AS INTEGER)%2=0 THEN '美食Alias' ELSE '美食alias' END WHERE id LIKE 'v%'");
    const duplicate = compare({ q: "美食", limit: "2" }, { reads: [["indexedAuthors", 0], ["authors", 2], ["tags", 160]], parses: 160 });
    assert.deepEqual(duplicate.current.response.suggestions.map(item => item.kind), ["author", "tag"], "capacity must use appended unique suggestions, not author row count");
    for (const database of databases) {
      const update = database.prepare("UPDATE short_videos SET tags_json=?, tags_text=? WHERE id=?");
      for (let i = count - 160; i < count; i++) {
        const tag = i >= count - 10 ? "慢食先到" : "慢食后到";
        update.run(JSON.stringify([tag]), tag, `v${i}`);
      }
    }
    const lateTag = compare({ q: "慢食", limit: "1" }, { reads: [["indexedAuthors", 0], ["authors", 0], ["tags", 160]], parses: 160 });
    assert.equal(lateTag.current.response.suggestions[0].label, "#慢食后到");
    assert.equal(lateTag.current.response.suggestions[0].detail, "150 条相关作品", "rank and count must include later rows even when the first tag already fills the limit");
    for (const database of databases) {
      database.prepare("UPDATE short_video_users SET nickname='美食当前' WHERE id='private-user'").run();
      database.prepare("INSERT INTO short_video_users(id,sec_uid,nickname) VALUES('private-user-2','privateAuthor2','美食当前')").run();
      database.exec("UPDATE short_videos SET owner_user_id='private-user-2' WHERE id LIKE 'v%' AND CAST(substr(id,2) AS INTEGER)%2=0");
    }
    const indexed = compare({ q: "美食", limit: "8" }, { reads: [["indexedAuthors", 1]], parses: 0 });
    assert.equal(indexed.current.response.suggestions.length, 1, "nonempty indexed-author results retain their existing early return even below the limit");
    assert.equal(indexed.current.response.suggestions[0].detail, `${(count + 5).toLocaleString("zh-CN")} 条作品`);
    assert(!fs.existsSync(unopenedCoverPath), "suggestion verification must never open a cover database");
    console.log(`short-video-store: ${checks} suggestion response/query-budget cases ok (verified trigram miss: 3→0 LIKE scans)`);
  } finally {
    observing = false;
    DatabaseSync.prototype.prepare = originalPrepare;
    JSON.parse = originalParse;
    oldStore?.close();
    store?.close();
  }
}

function verifyShortSuggestionCache() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-suggestion-cache-"));
  const options = { dbPath: path.join(directory, "catalog.sqlite"), roots: [], skipStartupMaintenance: true };
  const baseline = createShortVideoStore(options);
  const cached = createShortVideoStore({ ...options, readOnly: true });
  const originalPrepare = DatabaseSync.prototype.prepare;
  let writer;
  let observed;
  let afterCatalogRead;
  DatabaseSync.prototype.prepare = function(sql) {
    const statement = originalPrepare.call(this, sql);
    const version = sql === "PRAGMA main.data_version";
    const catalog = sql.includes("FROM short_video_search v") || sql.includes("SUM(video_count)");
    if (!version && !catalog) return statement;
    return new Proxy(statement, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== "function") return value;
        return (...args) => {
          const result = value.apply(target, args);
          if (observed && (key === "get" || key === "all")) {
            if (version) observed.versions++;
            if (catalog) {
              observed.reads++;
              afterCatalogRead?.();
            }
          }
          return result;
        };
      }
    });
  };
  try {
    baseline.prepareSchema();
    writer = new DatabaseSync(options.dbPath);
    writer.exec(`
      INSERT INTO short_video_users(id, sec_uid, nickname) VALUES ('owner', 'known-author', '明星作者');
      WITH RECURSIVE fixture(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM fixture WHERE i<400)
      INSERT INTO short_videos(id, aweme_id, source_path, title, author_name, author_sec_uid, owner_user_id, tags_json, tags_text,
        media_type, visibility, published_at)
      SELECT 'v'||i,'aw'||i,'path-'||i,'音乐标题'||i,'本地作者',
        'known-author','owner','["音乐标签","热门"]','音乐标签 热门',
        CASE WHEN i%5=0 THEN 'gallery' ELSE 'video' END,'local_only',printf('%04d',i) FROM fixture;
      INSERT INTO short_videos(id, aweme_id, source_path, title, visibility, media_type, author_name, author_sec_uid, published_at)
        VALUES ('rare','aw-rare','path-rare','罕见 Take%_\\','local_only','gallery','冷门作者','rare-author','5000'),
          ('pending','aw-pending','path-pending','罕见 Take pending','download_pending','gallery','冷门作者','rare-author','6000'),
          ('race','aw-race','path-race','旧标题','local_only','video','其他作者','plain-author','7000');
    `);
    const params = text => ({ searchParams: new URLSearchParams(text) });
    const sample = (text, onRead) => {
      observed = { reads: 0, versions: 0 };
      afterCatalogRead = onRead;
      try { return { data: cached.searchSuggestions(params(text)), ...observed }; }
      finally { observed = afterCatalogRead = null; }
    };
    const compare = (text) => {
      const expected = baseline.searchSuggestions(params(text));
      const initial = sample(text);
      const repeated = sample(text);
      assert(initial.reads > 0, `fresh data must run the suggestion query: ${text}`);
      assert.equal(initial.versions, 2, "cache fill must bracket query work with the commit clock");
      assert.deepEqual(initial.data, expected);
      assert.deepEqual(repeated, { data: expected, reads: 0, versions: 1 }, `cached response parity: ${text}`);
      return repeated.data;
    };
    for (const text of [
      "q=缺字", "q=音乐&media=video&limit=2", "q=音乐&media=gallery&author=known-author",
      "q=音乐&author=name:本地作者", "q=音乐&limit=1", "q=明星", "q=罕见&author=rare-author",
      "q=Ta", "q=ta", "q=%25", "q=%5F", "q=%5C"
    ]) compare(text);
    const aliased = sample("search=音乐&type=video&limit=02");
    assert.equal(aliased.reads, 0, "aliases share a cache entry after normalization");
    aliased.data.suggestions[0].label = "changed by caller";
    assert.notEqual(sample("q=音乐&media=video&limit=2").data.suggestions[0].label, "changed by caller");

    writer.exec(`UPDATE short_videos SET title='罕见新版', author_name='变更作者', tags_json='["罕见标签"]', tags_text='罕见标签'
      WHERE id='rare';
      UPDATE short_video_users SET nickname='明星新名' WHERE id='owner';`);
    assert.equal(compare("q=罕见&author=rare-author").suggestions[0].label, "#罕见标签");
    assert.equal(compare("q=明星").suggestions[0].label, "明星新名");
    writer.exec("DELETE FROM short_videos WHERE id='rare'");
    assert.deepEqual(compare("q=罕见&author=rare-author").suggestions, [], "pending rows must stay hidden after the cached hit is deleted");

    let raced = false;
    sample("q=竞态", () => {
      if (raced) return;
      raced = true;
      writer.exec("UPDATE short_videos SET title='竞态新结果' WHERE id='race'");
    });
    assert(raced, "the external commit must land during the actual query, after reading its first version");
    assert.equal(compare("q=竞态").suggestions[0].label, "竞态新结果", "a result crossing a commit must be read again");

    writer.prepare("UPDATE short_videos SET title=? WHERE id='race'").run("超长" + "长".repeat(8200));
    const oversized = baseline.searchSuggestions(params("q=超长"));
    assert(oversized.suggestions[0].query.length > 8192);
    for (let repeat = 0; repeat < 2; ++repeat) {
      const result = sample("q=超长");
      assert(result.reads > 0, "large results must not persist in the worker cache");
      assert.deepEqual(result.data, oversized);
    }
    compare("q=无果");
    const distinct = Array.from({ length: 64 }, (_, index) => String.fromCharCode(0x4e00 + index) + "%");
    for (const query of distinct) sample(new URLSearchParams({ q: query }).toString());
    assert.equal(sample(new URLSearchParams({ q: distinct.at(-1) }).toString()).reads, 0);
    assert(sample("q=无果").reads > 0, "the oldest of 65 entries must be evicted");
    console.log("short-video-store: cached short suggestion parity, commit/version races, size, and LRU bounds passed");
  } finally {
    DatabaseSync.prototype.prepare = originalPrepare;
    writer?.close();
    cached.close();
    baseline.close();
    for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name));
    fs.rmdirSync(directory);
  }
}


async function verifyShortQueryEmptyPage() {
  const store = createShortVideoStore({ dbPath: ":memory:", coverDbPath: ":memory:", roots: [],
    skipStartupMaintenance: true, coverGenerateLimit: 0 });
  const original = DatabaseSync.prototype.prepare;
  let db, legacy = false, scans = 0, searchReads = 0, prefixRows = 0, combinedReads = 0;
  DatabaseSync.prototype.prepare = function (sql, ...args) { db = this; return original.call(this, sql, ...args); };
  try { store.prepareSchema(); } finally { DatabaseSync.prototype.prepare = original; }
  try {
    const seed = db.prepare(`INSERT INTO short_videos
      (id, visibility, media_type, title, description, author_name, tags_text, aweme_id, source_path, published_at, liked_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    for (let index = 0; index < 192; index++) {
      const id = `query-fixture-${index}`;
      const title = index === 13 ? "罕见 %" : index === 153 ? "末命" : "短词";
      seed.run(id, index % 4 ? "local_only" : "pending", index % 3 ? "video" : "gallery",
        title, index === 17 ? "罕见" : "描述", index === 21 ? "罕见" : "作者",
        index === 25 ? "罕见" : "标签", String(index), `synthetic/${id}`, index % 2 ? "2026-10-01" : "", "2026-10-01");
    }
    db.exec(`INSERT INTO short_video_search(video_id, visibility, title)
      VALUES ('no-local-video', 'local_only', '罕见'), ('query-fixture-13', 'local_only', '罕见')`);
    db.prepare = function (sql, ...args) {
      if (legacy && sql.startsWith("SELECT sql FROM main.sqlite_schema") && sql.includes("name='short_videos' COLLATE NOCASE")) {
        throw new Error("fixture chooses the original short-query page");
      }
      if (!sql.includes("FROM short_video_search")) return original.call(this, sql, ...args);
      const prefix = sql.includes("WITH short_query_prefix AS MATERIALIZED");
      const combined = sql.includes(", page AS MATERIALIZED (");
      if (prefix) this.function("fixture_short_query_prefix", id => { prefixRows++; return id; });
      const measured = prefix ? sql.replace("SELECT video_id, visibility",
        "SELECT fixture_short_query_prefix(video_id) AS video_id, visibility") : sql;
      const statement = original.call(this, measured, ...args);
      const countScans = args => {
        const plan = original.call(this, `EXPLAIN QUERY PLAN ${sql}`).all(...args);
        searchReads++;
        if (prefix) {
          assert.match(sql, /FROM short_video_search LIMIT 128/u);
          assert(!plan.some(row => row.detail.includes("TEMP B-TREE")));
          assert.deepEqual(original.call(this, `EXPLAIN QUERY PLAN ${measured}`).all(...args).map(row => row.detail),
            plan.map(row => row.detail));
        } else {
          scans += plan.filter(row => row.detail.startsWith("SCAN short_video_search VIRTUAL TABLE INDEX")).length;
          if (combined) combinedReads++;
        }
      };
      return {
        all(...args) { countScans(args); return statement.all(...args); },
        get(...args) { countScans(args); return statement.get(...args); }
      };
    };
    async function page(options) {
      const query = new URLSearchParams({ source: "all", stats: "0", users: "0", facets: "0", limit: "12",
        sort: "published", ...options });
      const url = new URL(`http://fixture/api/short-videos?${query}`);
      let wire;
      scans = 0;
      searchReads = 0;
      prefixRows = 0;
      combinedReads = 0;
      assert(await routeShortVideoApi({ method: "GET" }, {}, url, {
        shortVideoStore: store, sendJson(_res, status, body) { assert.equal(status, 200, body.error); wire = JSON.stringify(body); }
      }));
      return { wire, scans, searchReads, prefixRows, combinedReads };
    }
    for (const [options, oldScans, combinedReads] of [
      [{ q: "未中" }, 2, 1], [{ q: "罕见" }, 1, 0], [{ q: "罕见", offset: "99" }, 2, 1],
      [{ q: "罕见", offset: "99", includePending: "1" }, 2, 1],
      [{ q: "短词" }, 1, 0], [{ q: "短词", sort: "publishedAsc", offset: "16" }, 1, 0],
      [{ q: "短词", sort: "publishedAsc", offset: "999999" }, 2, 1], [{ q: "%" }, 1, 0], [{ q: "末命" }, 1, 1]
    ]) {
      legacy = true;
      const before = await page(options);
      legacy = false;
      const after = await page(options);
      assert.equal(after.wire, before.wire);
      assert.deepEqual([before.scans, after.scans], [oldScans, 1]);
      assert.equal(after.prefixRows, Number(options.offset || 0) < 128 ? 128 : 0);
      assert.equal(after.combinedReads, combinedReads);
    }
    const first = JSON.parse((await page({ q: "罕见" })).wire);
    const empty = JSON.parse((await page({ q: "罕见", offset: "99" })).wire);
    assert.deepEqual([first.total, empty.total, empty.videos], [5, 6, []],
      "the empty page keeps the raw matches, including the orphan and duplicate FTS entries");
    db.exec("CREATE TEMP VIEW short_video_search AS SELECT * FROM main.short_video_search");
    assert.equal((await page({ q: "未中" })).searchReads, 2, "a temporary search view keeps the original queries");
  } finally {
    store.close();
  }
}

async function verifyFallbackCountQueries() {
  const moduleUrl = new URL("../src/modules/short-videos/server/store.js", import.meta.url);
  const normalizedSource = shortVideoStoreSource.replace(/\r\n/g, "\n");
  const start = normalizedSource.indexOf("  function listVideos(");
  const end = normalizedSource.indexOf("\n  function videoDetail(", start);
  assert(start >= 0 && end > start, "the complete listVideos implementation must remain discoverable");
  const currentFunction = normalizedSource.slice(start, end);
  const countSource = '    const countSource = !filter.author && filter.deleted === "all" && filter.source !== "history"\n      ? "short_videos"\n      : "short_video_catalog";\n    // Preserve the catalog expression\'s affinity for legacy TEXT flags.\n    const countWhere = countSource === "short_videos" && filter.source === "following"\n      ? where.replace("author_following = 1", "COALESCE(author_following, 0) = 1")\n      : where;\n';
  const currentCount = "SELECT COUNT(*) AS count FROM " + String.fromCharCode(36) + "{countSource} " + String.fromCharCode(36) + "{countWhere}";
  const formerCount = "SELECT COUNT(*) AS count FROM short_video_catalog " + String.fromCharCode(36) + "{where}";
  assert.equal(currentFunction.split(countSource).length, 2, "restore the precise count-source condition");
  assert.equal(currentFunction.split(currentCount).length, 2, "restore the precise fallback COUNT");
  const previousFunction = currentFunction.replace(countSource, "").replace(currentCount, formerCount);
  const totalMarker = "    const total = recommendationIds\n";
  assert.equal(previousFunction.replace(formerCount, currentCount).replace(totalMarker, countSource + totalMarker),
    currentFunction, "the complete old list function differs only in this round's count source");
  const previousSource = normalizedSource.replace(currentFunction, previousFunction);
  assert.equal(previousSource.replace(previousFunction, currentFunction), normalizedSource,
    "the old full-function oracle preserves every other store implementation");
  const importableSource = previousSource.replace(/from "(\.\.?\/[^"\n]+)"/g,
    (_match, relative) => "from " + JSON.stringify(new URL(relative, moduleUrl).href));
  const { createShortVideoStore: createPreviousStore } = await import("data:text/javascript;base64," + Buffer.from(importableSource).toString("base64"));
  const createTestedStore = process.argv.includes("--legacy-fallback-count") ? createPreviousStore : createShortVideoStore;
  const originalPrepare = DatabaseSync.prototype.prepare;
  const originalParse = JSON.parse;
  const unopenedCoverPath = path.join(os.tmpdir(), "fanhao-fallback-count-unopened-" + process.pid + ".sqlite");
  const options = { dbPath: ":memory:", coverDbPath: unopenedCoverPath, roots: [],
    skipStartupMaintenance: true, trustExplicitInvalidation: true, coverGenerateLimit: 0 };
  const owners = [];
  let capturedDatabase;
  let observing = false;
  let probing = false;
  let injectedError = null;
  let reads = [];
  let parses = 0;
  let lookupCounts = {};
  let checks = 0;
  const selectionEvidence = [];
  const recommendationEvidence = [];
  const quote = value => '"' + String(value).replaceAll('"', '""') + '"';
  const countQuery = /^SELECT COUNT\(\*\) AS count FROM (short_video_catalog|short_videos)\b/;
  const aliases = ["u", "s", "user_like", "user_collect", "user_dislike", "watch_history",
    "video_asset", "native_cover_asset", "ffmpeg_cover_asset", "legacy_cover_asset", "music_asset", "sound_index"];
  DatabaseSync.prototype.prepare = function(sql) {
    capturedDatabase = this;
    const count = countQuery.exec(sql);
    if (observing && count && injectedError) throw injectedError;
    const actualSql = observing && probing && count?.[1] === "short_video_catalog"
      ? sql.replace("FROM short_video_catalog", "FROM short_video_catalog_count_probe") : sql;
    const statement = originalPrepare.call(this, actualSql);
    if (!observing) return statement;
    return new Proxy(statement, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== "function") return value;
        return (...args) => {
          const startedAt = performance.now();
          const result = value.apply(target, args);
          if (key === "all" || key === "get") reads.push({ sql, actualSql, args,
            elapsedMs: performance.now() - startedAt });
          return result;
        };
      }
    });
  };
  JSON.parse = function(...args) {
    if (observing) parses++;
    return originalParse.apply(this, args);
  };

  function createOwner(factory, { legacyNullable = false, followingType = "INTEGER" } = {}) {
    const owner = factory(options);
    owners.push(owner);
    owner.prepareSchema();
    const database = capturedDatabase;
    // The read scenarios use actual tables, indexes and views. Ingestion
    // triggers stay covered by the original disk fixture below this verifier.
    const schema = originalPrepare.call(database, "SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid").all();
    for (const item of schema.filter(row => row.type === "trigger")) database.exec("DROP TRIGGER " + quote(item.name));
    if (legacyNullable) {
      database.exec("PRAGMA foreign_keys = OFF");
      for (const item of schema.filter(row => row.type === "view")) database.exec("DROP VIEW " + quote(item.name));
      database.exec("DROP TABLE short_videos");
      let tableSql = schema.find(row => row.type === "table" && row.name === "short_videos").sql;
      for (const column of ["visibility", "media_type", "is_liked", "author_following", "owner_user_id", "published_at", "liked_at"]) {
        tableSql = tableSql.replace(new RegExp("(" + column + " (?:TEXT|INTEGER)) NOT NULL"), "$1");
      }
      tableSql = tableSql.replace("author_following INTEGER", "author_following " + followingType);
      database.exec(tableSql);
      for (const item of schema.filter(row => row.type === "index" && /\bON short_videos\b/.test(row.sql))) database.exec(item.sql);
      for (const item of schema.filter(row => row.type === "view")) database.exec(item.sql);
      database.exec("PRAGMA foreign_keys = ON");
    }
    assert.equal(originalPrepare.call(database, "PRAGMA table_info(short_videos)").all()
      .find(row => row.name === "author_following").type, followingType, "exercise the actual legacy flag affinity");
    const baseSql = schema.find(row => row.type === "view" && row.name === "short_video_catalog_base").sql;
    let markers = 0;
    const probeSql = baseSql.replace("CREATE VIEW short_video_catalog_base", "CREATE VIEW short_video_catalog_base_count_probe")
      .replace(/ON ([a-z_]+)\.(id|video_id) = v\.(id|owner_user_id)/g, (_match, alias, key, field) => {
        markers++;
        assert(aliases.includes(alias), "every native lookup probe must correspond to an actual catalog join");
        return "ON " + alias + "." + key + " = fanhao_count_lookup('" + alias + "',v." + field + ")";
      });
    assert.equal(markers, aliases.length, "probe every actual catalog association");
    database.function("fanhao_count_lookup", { deterministic: true }, (alias, value) => {
      lookupCounts[alias] = (lookupCounts[alias] || 0) + 1;
      return value;
    });
    database.exec(probeSql);
    database.exec("CREATE VIEW short_video_catalog_count_probe AS SELECT short_video_catalog_base_count_probe.*, " +
      "1 AS recommendation_author_rank, recommendation_score AS recommendation_order_score FROM short_video_catalog_base_count_probe");
    return { owner, database };
  }

  function seed(database, count, { boundary = false, nullable = false, followingText = false } = {}) {
    database.exec("BEGIN");
    const user = database.prepare("INSERT INTO short_video_users(id,sec_uid,nickname) VALUES(?,?,?)");
    for (let index = 0; index < 24; index++) user.run("user" + index, "sec" + index, "作者 " + index);
    const video = database.prepare("INSERT INTO short_videos(id,aweme_id,owner_user_id,author_sec_uid,author_name,title,description,tags_json,tags_text,source_path,published_at,liked_at,media_type,visibility,is_liked,author_following,actual_pixels,digg_count,comment_count,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const search = database.prepare("INSERT INTO short_video_search(video_id,title,description,author_name,aweme_id,tags_text,visibility) VALUES(?,?,?,?,?,?,?)");
    const membership = database.prepare("INSERT INTO short_video_source_memberships(source_profile_id,source_type,aweme_id,is_missing_from_profile) VALUES(?,?,?,?)");
    const stats = database.prepare("INSERT INTO short_video_stats(video_id,digg_count,comment_count) VALUES(?,?,?)");
    const action = database.prepare("INSERT INTO short_video_user_actions(local_user_id,video_id,action_type,active) VALUES(?,?,?,?)");
    const watch = database.prepare("INSERT INTO short_video_watch_history(local_user_id,video_id,progress_ms,last_watched_at) VALUES(?,?,?,?)");
    const asset = database.prepare("INSERT INTO short_video_assets(id,video_id,asset_type,local_path,file_name,size_bytes) VALUES(?,?,?,?,?,?)");
    const sound = database.prepare("INSERT INTO short_video_sounds(video_id,sound_key,title) VALUES(?,?,?)");
    for (let index = 0; index < count; index++) {
      const id = boundary && index < 2 ? null : "V" + String(index).padStart(6, "0");
      const aweme = "A" + index;
      const title = index % 4 === 0 ? "目标测试 " + index % 27 : "普通_测试%\\ " + index % 27;
      const author = "作者 " + index % 24;
      const media = nullable && index % 13 === 0 ? null : index % 3 === 0 ? "gallery" : "video";
      const visibility = nullable && index % 11 === 0 ? null : index % 7 === 0 ? "download_pending" : "local_only";
      const owner = nullable && index % 13 === 0 ? null : boundary && index % 9 === 0 ? "orphan" : "user" + index % 24;
      const published = nullable && index % 10 === 0 ? null : index % 19 === 0 ? "" : String(index % 1000).padStart(6, "0");
      const likedAt = nullable && index % 4 === 0 ? null : "same-liked";
      const liked = nullable && index % 6 === 0 ? null : index % 2;
      const followingValues = [1, 0, null, "1", "0", "1.0", "01", "not-number", 1.5];
      const following = nullable ? followingValues[index % followingValues.length] : index % 3 ? 1 : 0;
      const storedFollowing = followingText && following !== null ? String(following) : following;
      const metadata = media === "gallery" ? '{"fanhaoMedia":{"type":"gallery","galleryCount":2,"galleryItems":["image","video"]}}' : "{}";
      video.run(id, aweme, owner, "sec" + index % 24, author, title, "描_述%\\", boundary && index % 5 === 0 ? "invalid" : '["tag"]',
        "tag", "", published, likedAt, media, visibility, liked, storedFollowing, index % 2 ? 8294400 : 0, index % 97, index % 3, metadata);
      search.run(id, title, "描_述%\\", author, aweme, "tag", visibility);
      if (index % 5 === 0) membership.run("private-profile", "post", aweme, index % 25 === 0 ? 1 : 0);
      if (id === null) continue;
      stats.run(id, index % 97, index % 3);
      for (const type of ["like", "collect", "dislike"]) action.run("local:self", id, type, 0);
      action.run("other-account", id, "like", 1);
      watch.run("local:self", id, 100, boundary && index % 3 === 0 ? "" : "2026-10-04");
      watch.run("other-account", id, 900, "2026-10-05");
      for (const type of ["video", "native_cover", "ffmpeg_cover", "cover", "music"]) asset.run(id + type, id, type, "synthetic-not-read.mp4", "synthetic.mp4", 1);
      sound.run(id, "private-key", "private sound");
    }
    if (boundary) {
      stats.run(null, 999999, 0);
      stats.run(null, 888888, 0);
    }
    database.exec("COMMIT");
  }

  function run(owner, params, { probe = false } = {}) {
    reads = [];
    parses = 0;
    lookupCounts = {};
    probing = probe;
    observing = true;
    const startedAt = performance.now();
    try {
      const response = owner.listVideos({ searchParams: new URLSearchParams({
        source: "all", stats: "0", facets: "0", users: "0", limit: "48", ...params
      }) });
      return { response, reads: [...reads], parses, lookups: { ...lookupCounts }, elapsedMs: performance.now() - startedAt };
    } finally { observing = false; probing = false; }
  }

  function compare(previous, current, params) {
    const before = run(previous, params), after = run(current, params);
    assert.deepEqual(after.response, before.response, "the complete former listVideos response remains unchanged");
    assert.equal(JSON.stringify(after.response), JSON.stringify(before.response), "complete response bytes and field order remain unchanged");
    const oldCount = before.reads.find(row => countQuery.test(row.sql));
    if (oldCount) selectionEvidence.push({ params, previous: oldCount,
      actual: after.reads.find(row => countQuery.test(row.sql)) });
    if (params.source === "recommended") recommendationEvidence.push({ total: after.response.total,
      countReads: [...before.reads, ...after.reads].filter(row => countQuery.test(row.sql)).length });
    checks++;
    return { before, after };
  }

  try {
    assert(!fs.existsSync(unopenedCoverPath), "fallback COUNT setup must never reuse a cover database");
    const previous = createOwner(createPreviousStore), current = createOwner(createTestedStore);
    const count = 6000;
    seed(previous.database, count);
    seed(current.database, count);
    const largeCases = [
      { q: "目标测试", sort: "published" }, { q: "目标测试", sort: "likes" }, { q: "目标测试", sort: "publishedAsc" },
      { q: "普通", sort: "likes" }, { q: "目标", sort: "likes", media: "gallery" },
      { q: "目标", sort: "comments", source: "liked" }, { q: "目标测试", sort: "size", includePending: "1" },
      { q: "目标测试", sort: "duration", quality: "4k" }, { q: "目标测试", sort: "likes", source: "posts" },
      { q: "目标测试", sort: "likes", source: "local" }, { q: "NoSuchMatch", sort: "size" },
      { q: "目标测试", sort: "likes", author: "sec0" }, { q: "目标测试", sort: "likes", author: "name:作者 0" },
      { q: "目标测试", sort: "likes", deleted: "deleted" }, { q: "目标测试", sort: "likes", source: "history" },
      { q: "目标测试", sort: "likes", source: "following" },
      { q: "目标测试", sort: "likes", source: "recommended" },
      { q: "NoSuchMatch", sort: "likes", source: "recommended" },
      { q: "目标测试", sort: "likes", stats: "1", facets: "1", users: "1" }
    ];
    for (const params of largeCases) for (const offset of ["0", "48", "999999"]) {
      compare(previous.owner, current.owner, { ...params, offset });
    }
    const boundaryCases = [
      { source: "all", sort: "watched" }, { source: "liked", sort: "watched" },
      { source: "following", sort: "watched" }, { source: "posts", sort: "watched" }, { source: "local", sort: "watched" },
      { q: "目标测试", sort: "likes" }, { q: "_", sort: "likes" }, { q: "%", sort: "likes" }, { q: "\\", sort: "likes" },
      { q: '"目标"', sort: "likes" }, { q: "目标测试", sort: "comments", media: "gallery" },
      { q: "目标测试", sort: "size", quality: "4k" }, { q: "目标测试", sort: "likes", users: "1" },
      { q: "目标测试", sort: "likes", author: "sec0" }, { q: "目标测试", sort: "likes", author: "name:作者 0" },
      { q: "目标测试", sort: "likes", deleted: "deleted" }, { q: "目标测试", sort: "likes", source: "history" },
      { q: "none", sort: "duration" }, { sort: "likes", topic: "tag" },
      { sort: "likes", sound: Buffer.from("no-key").toString("base64url") }
    ];
    for (const [nullable, followingType] of [[false, "INTEGER"], [true, "INTEGER"], [true, "TEXT"]]) {
      const oldBoundary = createOwner(createPreviousStore, { legacyNullable: nullable, followingType });
      const newBoundary = createOwner(createTestedStore, { legacyNullable: nullable, followingType });
      seed(oldBoundary.database, 84, { boundary: true, nullable, followingText: followingType === "TEXT" });
      seed(newBoundary.database, 84, { boundary: true, nullable, followingText: followingType === "TEXT" });
      for (const params of boundaryCases) for (const includePending of ["0", "1"]) for (const offset of ["0", "3", "999"]) {
        compare(oldBoundary.owner, newBoundary.owner, { ...params, includePending, offset, limit: "7" });
      }
    }
    const markerError = new Error("private fallback COUNT marker");
    injectedError = markerError;
    for (const owner of [previous.owner, current.owner]) assert.throws(() => run(owner, { q: "目标测试", sort: "likes" }),
      error => error === markerError, "native prepare failures retain their original Error object");
    injectedError = null;

    // Every response oracle runs before the budget, including the old-code
    // negative control. Instrument only native COUNT join keys, not the DTO.
    const params = { q: "目标测试", sort: "likes" };
    const raw = compare(previous.owner, current.owner, params);
    const oldProbe = run(previous.owner, params, { probe: true });
    const newProbe = run(current.owner, params, { probe: true });
    assert.deepEqual(oldProbe.response, raw.before.response);
    assert.deepEqual(newProbe.response, raw.after.response);
    const rawCount = raw.before.reads.find(row => countQuery.test(row.sql));
    const probeCount = oldProbe.reads.find(row => countQuery.test(row.sql));
    const plan = (database, sql, args) => originalPrepare.call(database, "EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail);
    assert.deepEqual(plan(previous.database, probeCount.actualSql, probeCount.args),
      plan(previous.database, rawCount.sql, rawCount.args), "the native probe preserves the original COUNT query plan");
    assert.equal(raw.before.response.total, 1285, "the synthetic visibility/search intersection stays fixed");
    assert.equal(raw.after.parses, raw.before.parses, "COUNT optimization does not change public JSON parsing");
    console.log("short-video-store: fallback COUNT response oracles passed (" + checks + " complete DTOs)");
    assert.equal(Object.values(newProbe.lookups).reduce((sum, value) => sum + value, 0), 0,
      "fallback COUNT must not read unrelated catalog joins");
    for (const alias of aliases) assert.equal(oldProbe.lookups[alias], 1285, "the original COUNT exercises every native catalog join");
    assert.equal(Object.values(oldProbe.lookups).reduce((sum, value) => sum + value, 0), 15420,
      "the original COUNT exceeds the exact native lookup budget");
    let bareCountQueries = 0, guardedCountQueries = 0;
    for (const { params, previous: oldCount, actual } of selectionEvidence) {
      const useBare = !params.author && params.deleted !== "deleted" && params.source !== "history";
      assert(actual, "fallback count queries must stay observable");
      assert(countQuery.exec(actual.sql)?.[1] === (useBare ? "short_videos" : "short_video_catalog"),
        "author/deleted/history counts must retain their required catalog source");
      let expectedSql = useBare ? oldCount.sql.replace("FROM short_video_catalog", "FROM short_videos") : oldCount.sql;
      if (useBare && params.source === "following") expectedSql = expectedSql.replace("author_following = 1", "COALESCE(author_following, 0) = 1");
      assert.equal(actual.sql, expectedSql, "only the COUNT source and following affinity expression may change");
      assert.deepEqual(actual.args, oldCount.args, "the original filter arguments remain unchanged");
      if (useBare) bareCountQueries++; else guardedCountQueries++;
    }
    assert(bareCountQueries > 0 && guardedCountQueries > 0, "both COUNT paths must be exercised");
    assert.equal(recommendationEvidence.length, 6, "exercise nonempty and empty recommended arrays across paging");
    assert(recommendationEvidence.some(row => row.total > 0) && recommendationEvidence.some(row => row.total === 0));
    assert(recommendationEvidence.every(row => row.countReads === 0),
      "recommended results, including an empty array, must never enter fallback COUNT");
    assert(!fs.existsSync(unopenedCoverPath), "fallback COUNT verification must never open a cover database");
    console.log("short-video-store: fallback COUNT native lookups 15420→0; guarded queries " + guardedCountQueries +
      "; bare queries " + bareCountQueries + "; diagnostic list ms " +
      raw.before.elapsedMs.toFixed(1) + "→" + raw.after.elapsedMs.toFixed(1));
  } finally {
    observing = false;
    probing = false;
    injectedError = null;
    DatabaseSync.prototype.prepare = originalPrepare;
    JSON.parse = originalParse;
    for (const owner of owners.reverse()) owner.close();
  }
}


async function verifyNavigationListOrder() {
  let module = navigationQueries;
  if (process.argv.includes("--legacy-navigation-order")) {
    const declaration = "function keyset(keys, movingNext) {";
    assert.equal(shortVideoNavigationQueriesSource.split(declaration).length, 2);
    const source = shortVideoNavigationQueriesSource.replace(declaration, `${declaration}\n    keys = keys.map(key => /(?:^|\\.)id$/.test(key.expression) ? { ...key, direction: keys[0].direction } : key);`)
      .replace(/from "(\.\.?\/[^"\n]+)"/g, (_match, relative) => `from ${JSON.stringify(new URL(relative, new URL("../src/modules/short-videos/server/navigation-queries.js", import.meta.url)).href)}`);
    module = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  }
  const normalizeSortSource = shortVideoStoreSource.slice(shortVideoStoreSource.indexOf("function normalizeSort("), shortVideoStoreSource.indexOf("function runSqliteBusyRetry("));
  const normalizeSort = new Function(`${normalizeSortSource}; return normalizeSort;`)();
  const listOrderSource = /const orderBy = (\{[\s\S]+?\}\[sort\] \|\| "published_at DESC, liked_at DESC");/.exec(shortVideoStoreSource.slice(shortVideoStoreSource.indexOf("  function listVideos(")))?.[1];
  assert(listOrderSource, "read the actual store's fallback list order");
  const listOrder = new Function("sort", `return ${listOrderSource};`);
  const columns = "id,published_at,liked_at,liked_sort_at,liked_sort_time,digg_count,comment_count,collect_count,share_count,duration_ms,size_bytes,last_watched_at";
  const originalPrepare = DatabaseSync.prototype.prepare;
  let schemaDatabase;
  DatabaseSync.prototype.prepare = function(sql) { schemaDatabase = this; return originalPrepare.call(this,sql); };
  const unopenedCoverPath = path.join(os.tmpdir(),`fanhao-navigation-unopened-${process.pid}.sqlite`);
  const schemaStore = createShortVideoStore({ dbPath: ":memory:", coverDbPath: unopenedCoverPath, roots: [], skipStartupMaintenance: true });
  let schema;
  try {
    schemaStore.prepareSchema();
    schema = originalPrepare.call(schemaDatabase,"SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid").all();
    assert(!fs.existsSync(unopenedCoverPath),"navigation setup must not create a cover database");
  } finally { DatabaseSync.prototype.prepare=originalPrepare; schemaStore.close(); }
  let checks = 0;
  for (const nullableLegacy of [false, true]) {
    const db = new DatabaseSync(":memory:");
    const queries = [];
    const observed = { prepare(sql) { queries.push(sql); return db.prepare(sql); } };
    const list = createShortVideoListPageQueries({ listVideoColumns: columns });
    const navigation = module.createShortVideoNavigationQueries({ listVideoColumns: columns, normalizeSort, statisticsKnown: shortVideoStatisticsKnown });
    try {
      for (const item of schema.filter(item=>item.type === "table")) {
        if (item.name.startsWith("sqlite_") || item.name.startsWith("short_video_search_")) continue;
        let sql=item.sql;
        if (nullableLegacy && item.name === "short_videos") for (const column of ["published_at","liked_at","liked_sort_at","size_bytes","visibility"]) {
          sql=sql.replace(new RegExp(`(${column} (?:TEXT|INTEGER)) NOT NULL`),"$1");
        }
        db.exec(sql);
      }
      for (const item of schema.filter(item=>item.type === "index" || item.type === "view")) db.exec(item.sql);
      // As in the quality fixture, ingestion/search maintenance triggers are
      // outside these read scenarios. Tables, indexes and views are actual.
      const seed = db.prepare("INSERT INTO short_videos(id,aweme_id,source_path,visibility,media_type,is_liked,author_following,author_sec_uid,author_name,published_at,liked_at,liked_sort_at,liked_sort_time,digg_count,comment_count,collect_count,share_count,duration_ms,size_bytes,actual_pixels) VALUES(?,?,'',?,?,1,1,'actor','actor',?,?,?,?,?,?,0,0,?,?,?)");
      const rows = [
        ["A","2026-01-02","2026-01-03",10,10,1,5,5], ["B","2026-01-02","2026-01-03",10,10,1,5,5], ["C","2026-01-02","2026-01-03",10,10,1,5,5],
        ["D","2026-01-01","2026-01-01",9,9,1,4,4], ["E","2026-01-03","2026-01-04",11,11,1,6,6],
        ["F","","",null,null,null,null,null], ["G","","",null,0,0,0,0], ["H",null,null,-1,null,null,null,null],
        ["I",null,null,null,0,0,0,0], ["J","2026-01-02",null,1000000000000,0,0,0,0],
        ["P","2026-01-02","2026-01-03",10,10,1,5,5], ["O","2026-01-02","2026-01-03",10,10,1,5,5]
      ];
      for (const [id,published,liked,time,likes,comments,duration,size] of rows) {
        seed.run(id,id,id === "P" ? "download_pending" : "local_only",["F","G"].includes(id) ? "gallery" : "video",nullableLegacy ? published : published ?? "",nullableLegacy ? liked : liked ?? "",nullableLegacy ? liked : liked ?? "",time,likes,comments,duration,nullableLegacy ? size : size ?? 0,id === "E" ? 8294400 : ["F","G"].includes(id) ? 0 : 921600);
        db.prepare("INSERT INTO short_video_watch_history(local_user_id,video_id,last_watched_at) VALUES('local:self',?,'2026-02-01')").run(id);
        db.prepare("INSERT INTO short_video_topics(video_id,topic,topic_key) VALUES(?,'chosen','chosen')").run(id);
        if (["A","B","D","F","H","O"].includes(id)) db.prepare("INSERT INTO short_video_source_memberships(aweme_id,source_type,source_profile_id) VALUES(?,'post','fixture')").run(id);
      }
      db.exec("INSERT INTO short_video_users(id,platform,sec_uid,nickname) VALUES('author:actor','douyin','actor','actor'); UPDATE short_videos SET owner_user_id='author:actor',author_sec_uid='',author_name='old name' WHERE id='O';");
      db.exec("INSERT INTO short_video_stats(video_id,digg_count,comment_count) VALUES('B',99,88); INSERT INTO short_video_assets(id,video_id,asset_type,local_path,size_bytes) VALUES('asset:B','B','video','',99);");
      db.exec("INSERT INTO short_video_search(video_id,title,author_name,visibility,published_at,author_sec_uid,media_type,tags_json) SELECT id,'xy xyz',author_name,visibility,published_at,author_sec_uid,media_type,'[]' FROM short_video_catalog;");
      const page = (filter, sort) => list.fastHistoryVideoPage(db,filter,sort,300,0)
        ?? list.fastShortQueryVideoPage(db,filter,sort,300,0)
        ?? list.fastFilteredVideoPage(db,filter,sort,300,0)
        ?? list.fastPublishedVideoPage(db,filter,sort,300,0)
        ?? { rows: db.prepare(`SELECT ${columns} FROM short_video_catalog WHERE ${filter.where} ORDER BY ${listOrder(sort)},id DESC`).all(...filter.args) };
      const scenarios = [
        ...["published","publishedAsc","likes","likesAsc","comments","duration","size"].map(sort => ({ source: "all", sort })),
        { source: "liked", sort: "published" }, { source: "liked", sort: "publishedAsc" }, { source: "history", sort: "watched" },
        { source: "following", sort: "publishedAsc" }, { source: "all", sort: "publishedAsc", author: "all" },
        ...["actor","name:actor"].flatMap(author=>["published","publishedAsc","likesAsc"].map(sort=>({source:"all",sort,author}))),
        ...["posts","local"].flatMap(source=>["published","publishedAsc","likesAsc"].map(sort=>({source,sort}))),
        ...["video","gallery"].flatMap(media=>["publishedAsc","likesAsc"].map(sort=>({source:"all",sort,media}))),
        { source: "all", sort: "size", media: "video" }, { source: "all", sort: "size", quality: "4k" },
        ...["4k","unknown"].flatMap(quality=>["published","publishedAsc","likesAsc"].map(sort=>({source:"all",sort,quality}))),
        ...["x","xy","xyz"].flatMap(q=>["published","publishedAsc"].map(sort=>({source:"all",sort,q}))),
        {origin:"liked",sort:"publishedAsc"}, {source:"all",sort:"publishedAsc",search:"xy"},
        ...[{media:"video"},{author:"all"},{topic:"chosen"}].map(extra=>({source:"all",sort:"publishedAsc",q:"xy",...extra})),
        ...["published","publishedAsc","likes","likesAsc","duration","size"].map(sort => ({ source: "all", sort, topic: "chosen" })),
        { source: "liked", sort: "published", topic: "chosen" }, { source: "liked", sort: "publishedAsc", topic: "chosen" }
      ];
      for (const scenario of scenarios) {
        const params = new URLSearchParams(scenario), filter = videoFilter(params), order = navigation.adjacentOrder({ searchParams: params });
        const sort = filter.source === "liked" && scenario.sort === "published" ? "liked" : filter.source === "liked" && scenario.sort === "publishedAsc" ? "likedAsc" : scenario.sort;
        const visible = new Set(page(filter,sort).rows.map(row => row.id));
        const allFilter = videoFilter(new URLSearchParams({ ...scenario, includePending: "1" }));
        const all = page(allFilter,sort).rows;
        for (const anchor of all) for (const direction of [-1,1]) for (const limit of [1,6]) {
          const index = all.findIndex(row => row.id === anchor.id);
          const expected = (direction > 0 ? all.slice(index+1) : all.slice(0,index).reverse()).filter(row => visible.has(row.id)).slice(0,limit).map(row => row.id);
          const actual = navigation.fastHistoryAdjacentRows(observed,anchor,direction,filter,order,limit)
            ?? navigation.fastLikedAdjacentRows(observed,anchor,direction,filter,order,limit)
            ?? navigation.fastPublishedAdjacentRows(observed,anchor,direction,filter,order,limit)
            ?? navigation.fastMetricAdjacentRows(observed,anchor,direction,filter,order,limit)
            ?? navigation.adjacentRows(observed,anchor,direction,order,true,filter,limit);
          assert.deepEqual(actual.map(row => row.id),expected,`${nullableLegacy ? "nullable" : "current"} ${params} anchor=${anchor.id} direction=${direction} limit=${limit}`);
          checks++;
        }
      }
      assert.equal(queries.filter(sql => sql === "PRAGMA table_info(short_videos)").length,1,"column metadata is checked once per connection");
      const sizeAnchor = db.prepare(`SELECT ${columns} FROM short_video_catalog WHERE id='B'`).get();
      for (const [extra, seek] of [
        [{}, !nullableLegacy], [{ media: "video" }, !nullableLegacy], [{ includePending: "1" }, false],
        [{ quality: "4k" }, false], [{ source: "liked" }, false]
      ]) {
        const searchParams = new URLSearchParams({ source: "all", sort: "size", ...extra });
        const filter = videoFilter(searchParams), order = navigation.adjacentOrder({ searchParams });
        for (const direction of [-1, 1]) {
          queries.length = 0;
          navigation.fastMetricAdjacentRows(observed, sizeAnchor, direction, filter, order, 6);
          const select = queries.find(sql => /SELECT v\.id/u.test(sql));
          const tuple = /\(v\.size_bytes, v\.liked_at, v\.id\) [<>] \(\?, \?, \?\)/u;
          if (seek) {
            assert.match(select, tuple);
            const plan = db.prepare(`EXPLAIN QUERY PLAN ${select}`).all(5, "2026-01-03", "B", 6).map(row => row.detail).join("\n");
            const operator = direction > 0 ? "<" : ">";
            assert(plan.includes(`idx_short_videos_size (visibility=? AND (size_bytes,liked_at,id)${operator}(?,?,?))`), plan);
            assert.doesNotMatch(plan, /TEMP B-TREE/u);
          } else assert.doesNotMatch(select, tuple, "legacy and scoped size paths keep their established keyset");
        }
      }
      if (!nullableLegacy) {
        const filter = videoFilter(new URLSearchParams({ source: "all", sort: "published" }));
        const order = navigation.adjacentOrder({ searchParams: new URLSearchParams({ source: "all", sort: "published" }) });
        queries.length=0; navigation.fastPublishedAdjacentRows(observed,page(filter,"published").rows[0],1,filter,order,6);
        assert.match(queries[0],/\(v\.published_at, v\.liked_at, v\.id\) < \(\?, \?, \?\)/,"normal DESC publication retains its tuple seek");
        const publishedPlan=db.prepare(`EXPLAIN QUERY PLAN ${queries[0]}`).all(...Array((queries[0].match(/\?/g)||[]).length).fill(0)).map(row=>row.detail).join("\n");
        assert.match(publishedPlan,/SEARCH v USING INDEX idx_short_videos_published \(published_at<\?\)/,"actual DESC publication retains its index range seek");
        assert(!queries.some(sql=>/AS value FROM short_videos/.test(sql)),"publication navigation has no extra scalar anchor read");
        const likedFilter=videoFilter(new URLSearchParams({ source: "liked" }));
        const likedOrder=navigation.adjacentOrder({ searchParams: new URLSearchParams({ source: "liked" }) });
        queries.length=0; navigation.fastLikedAdjacentRows(observed,page(likedFilter,"liked").rows[0],1,likedFilter,likedOrder,6);
        const select=queries.find(sql=>/SELECT v\.id/.test(sql));
        const paramsCount=(select.match(/\?/g)||[]).length;
        const plan=db.prepare(`EXPLAIN QUERY PLAN ${select}`).all(...Array(paramsCount).fill(0)).map(row=>row.detail).join("\n");
        assert.match(plan,/idx_short_videos_liked_sort_all/); assert.doesNotMatch(plan,/TEMP B-TREE/);
        assert(!queries.some(sql=>/AS value FROM short_videos/.test(sql)),"default liked navigation has no extra scalar anchor read");
        const metricParams=new URLSearchParams({source:"all",sort:"likes"});
        queries.length=0; navigation.fastMetricAdjacentRows(observed,db.prepare(`SELECT ${columns} FROM short_video_catalog WHERE id='B'`).get(),1,videoFilter(metricParams),navigation.adjacentOrder({searchParams:metricParams}),6);
        assert.equal(queries.filter(sql=>/AS value FROM short_videos/.test(sql)).length,1,"overlaid metric anchor needs one bounded scalar read");
      }
      verifyLikedFeedCounts(db, list, nullableLegacy);
      verifyDeletedAuthorPages(db, list, columns, listOrder);
    } finally { db.close(); }
  }
  console.log(`short-video-store: ${checks} in-memory navigation/list order checks passed`);
}

function verifyDeletedAuthorPages(db, list, columns, listOrder) {
  db.exec(`
    INSERT INTO short_video_users(id,platform,sec_uid,nickname) VALUES
      ('other:actor','fixture','actor','actor'), ('author:other','douyin','other','other');
    UPDATE short_videos SET owner_user_id = 'author:other', visibility = 'local_only' WHERE id = 'A';
    UPDATE short_videos SET owner_user_id = 'author:actor', visibility = 'local_only' WHERE id = 'B';
    UPDATE short_videos SET owner_user_id = 'other:actor', author_sec_uid = 'old-actor' WHERE id = 'D';
    UPDATE short_video_source_memberships SET is_missing_from_profile = 1;
    INSERT INTO short_video_source_memberships(aweme_id,source_type,is_missing_from_profile) VALUES ('P','post',1);
  `);
  const scenarios = [
    {}, { source: "posts" }, { source: "local" }, { source: "liked" },
    { media: "gallery" }, { includePending: "1" }, { q: "xyz", topic: "chosen" }
  ];
  for (const scenario of scenarios) for (const sort of ["published", "publishedAsc", "likes"]) {
    const filter = videoFilter(new URLSearchParams({ source: "all", author: "actor", deleted: "1", ...scenario }));
    const orderBy = listOrder(sort);
    const expected = db.prepare(`SELECT ${columns} FROM short_video_catalog WHERE ${filter.where} ORDER BY ${orderBy}, id DESC`).all(...filter.args);
    for (const offset of [0, 1, expected.length]) {
      const actual = list.fastDeletedAuthorVideoPage(db, filter, orderBy, 2, offset);
      assert.deepEqual(actual, { total: expected.length, rows: expected.slice(offset, offset + 2) });
    }
  }
  const exact = videoFilter(new URLSearchParams("source=all&author=actor&deleted=1"));
  const queries = [];
  const observed = { prepare(sql) { queries.push(sql); return db.prepare(sql); } };
  const rows = list.fastDeletedAuthorVideoPage(observed, exact, listOrder("published"), 48, 0).rows;
  assert.deepEqual(new Set(rows.map(row => row.id)), new Set(["B", "D", "F", "H", "O"]), "owner sec_uid takes precedence and an owner from another platform still matches");
  const pageSql = queries.find(sql => sql.includes("author_video_ids") && sql.includes("LIMIT"));
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${pageSql}`).all("actor", "actor", "actor", "actor", 48, 0).map(row => row.detail).join("\n");
  assert.match(plan, /idx_short_videos_author_published \(author_sec_uid=\?\)/);
  assert.match(plan, /idx_short_videos_owner \(owner_user_id=\?\)/);
  const name = videoFilter(new URLSearchParams("source=all&author=name:actor&deleted=1"));
  assert.equal(list.fastDeletedAuthorVideoPage(db, name, listOrder("published"), 48, 0), null);
  db.exec("CREATE TEMP VIEW short_video_catalog AS SELECT * FROM main.short_video_catalog");
  assert.equal(list.fastDeletedAuthorVideoPage(db, exact, listOrder("published"), 48, 0), null);
}

function verifyLikedFeedCounts(db, list, nullableLegacy) {
  db.exec("UPDATE short_videos SET visibility = 'z-hidden' WHERE id = 'A'");
  if (nullableLegacy) db.exec("UPDATE short_videos SET visibility = NULL WHERE id = 'B'");
  const local = db.prepare("SELECT COUNT(*) AS count FROM short_videos WHERE is_liked = 1 AND visibility = 'local_only'").get().count;
  const all = db.prepare("SELECT COUNT(*) AS count FROM short_videos WHERE is_liked = 1").get().count;
  assert.equal(all - local, nullableLegacy ? 3 : 2, "pending, hidden and legacy NULL rows are distinct from visible likes");
  let visits = 0;
  db.function("fixture_liked_count_visit", () => { visits++; return 1; });
  function read(includePending, offset, legacy = false) {
    visits = 0;
    let plan;
    const observed = { prepare(sql) {
      if (sql.startsWith("EXPLAIN QUERY PLAN") && sql.includes("AS relationship_total")) {
        if (legacy) throw new Error("no optional plan");
        const rows = db.prepare(sql).all();
        plan = rows.map(row => row.detail);
        return { all: () => rows };
      }
      if (sql.startsWith("EXPLAIN") || !sql.includes("COUNT(*)")) return db.prepare(sql);
      return db.prepare(sql.replaceAll(/\bis_liked = 1\b/gu, "$& AND fixture_liked_count_visit()"));
    } };
    const filter = videoFilter(new URLSearchParams({ source: "liked", includePending: includePending ? "1" : "0" }));
    const page = list.fastFilteredVideoPage(observed, filter, "liked", 2, offset);
    const relationshipTotal = (legacy ? null : page.relationshipTotal) ?? list.shortVideoRelationshipTotal(observed, "liked");
    return { data: { ...page, relationshipTotal }, visits, plan };
  }
  for (const includePending of [false, true]) for (const offset of [0, 4, 100]) {
    const old = read(includePending, offset, true), current = read(includePending, offset);
    assert.deepEqual(current.data, old.data, "complete liked page and both totals must match the separate queries");
    assert.equal(current.data.total, includePending ? all : local);
    assert.equal(current.data.relationshipTotal, all);
    assert.equal(old.visits, all + current.data.total, "the previous count path revisits all visible likes");
    assert.equal(current.visits, all, `each liked row is counted in only one range (${JSON.stringify(current.plan)})`);
  }
  const normal = read(false, 0);
  db.exec(`DROP INDEX idx_short_videos_liked_sort_all;
    CREATE INDEX idx_short_videos_liked_sort_all ON short_videos(is_liked, liked_sort_time DESC, liked_sort_at DESC, published_at DESC, id DESC, visibility)`);
  const legacyIndex = read(false, 0);
  assert.deepEqual(legacyIndex.data, normal.data);
  assert(legacyIndex.visits > all, "an index without the visibility prefix must use the separate counts");
}

async function verifyLikedFeedRoute(store) {
  const url = new URL("http://fixture/api/short-videos?source=liked&limit=10&stats=0&facets=0");
  const prepare = DatabaseSync.prototype.prepare;
  let separateCounts = 0, forceFallback = false;
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    if (forceFallback && sql.startsWith("EXPLAIN QUERY PLAN") && sql.includes("AS relationship_total")) throw new Error("controlled plan failure");
    if (sql === "SELECT COUNT(*) AS count FROM short_videos WHERE is_liked = 1") separateCounts++;
    return prepare.call(this, sql, ...args);
  };
  const read = async () => {
    let response;
    assert(await routeShortVideoApi({ method: "GET" }, {}, url, {
      shortVideoStore: store,
      sendJson(_res, status, body) { assert.equal(status, 200); response = body; }
    }));
    return response;
  };
  try {
    const current = await read();
    assert.equal(separateCounts, 0, "the route must consume the relationship total from its page query");
    forceFallback = true;
    assert.equal(JSON.stringify(await read()), JSON.stringify(current));
    assert.equal(separateCounts, 1, "the legacy route still reads its separate relationship total");
    return current;
  } finally { DatabaseSync.prototype.prepare = prepare; }
}

function verifyVideoFileLookup(tempDir) {
  const dbPath = path.join(tempDir, "video-file-lookup.sqlite");
  const store = createShortVideoStore({ dbPath, roots: [], skipStartupMaintenance: true });
  const id = "fixture-video-file";
  const awemeId = "1234567890123456789";
  const prefix = awemeId.slice(0, 12);
  const original = path.join(tempDir, "first-source.mp4");
  const replacement = path.join(tempDir, "replacement-source.mp4");
  const allowMissing = { allowMissing: true };
  const prepare = DatabaseSync.prototype.prepare;
  const readers = [];
  DatabaseSync.prototype.prepare = function(sql, ...args) {
    if (sql.includes("actual_frame_rate FROM short_video_catalog WHERE id = ?")) readers.push(this);
    return prepare.call(this, sql, ...args);
  };
  let writer;
  try {
    store.prepareSchema();
    writer = new DatabaseSync(dbPath);
    const insert = writer.prepare(`INSERT INTO short_videos(id, aweme_id, source_path, visibility, size_bytes, mtime_ms)
      VALUES (?, ?, ?, 'local_only', ?, ?)`);
    insert.run(id, awemeId, original, 10, 1000);
    assert.equal(store.videoFile(id, allowMissing)?.path, original);
    assert.equal(store.videoFile(awemeId, allowMissing)?.id, id);
    assert.equal(store.videoFile(prefix, allowMissing)?.id, id);
    assert.equal(store.videoFile(id), null, "default file lookup still requires an existing path");
    assert.equal(store.videoFile("unknown", allowMissing), null);
    assert.equal(readers.length, 1, "all exact-id probes use one prepared statement on the live connection");

    writer.prepare("UPDATE short_videos SET source_path = ?, size_bytes = ?, mtime_ms = ? WHERE id = ?")
      .run(replacement, 20, 2000, id);
    recreateShortVideoCatalogView(writer);
    const current = store.videoFile(id, allowMissing);
    assert.equal(current?.path, replacement);
    assert.equal(current?.size, 20);
    assert.equal(current?.cacheVersion, "2000");
    assert.deepEqual(store.videoFile(awemeId, allowMissing), current);
    insert.run("fixture-video-ambiguous", `${prefix}9999999`, original, 10, 1000);
    assert.equal(store.videoFile(prefix, allowMissing), null, "the numeric alias stays ambiguous when a second match appears");
    assert.equal(readers.length, 1, "view recreation uses the existing JavaScript statement");

    assert.equal(store.close(), true);
    assert.equal(readers[0].isOpen, false);
    assert.deepEqual(store.videoFile(id, allowMissing), current);
    assert.equal(readers.length, 2);
    assert.notEqual(readers[1], readers[0], "reopen prepares against the new owner");
    console.log("short-video-store: video file statement reuse, aliases and live catalog changes passed");
  } finally {
    DatabaseSync.prototype.prepare = prepare;
    writer?.close();
    store.close();
  }
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-video-store-"));
const root = path.join(tempDir, "likes");
const authorDir = path.join(root, "测试作者_MS4wTestAuthor");
const galleryId = "7660219617974484837";
const liveId = "7660744527430769851";
const galleryDir = path.join(authorDir, `2026-07-09_测试图集_${galleryId}`);
const liveDir = path.join(authorDir, `2026-07-10_测试实况_${liveId}`);
const targetDbPath = path.join(tempDir, "short-videos.sqlite");
const sourceDbPath = path.join(tempDir, "douyin-downloads.sqlite");
const followingManagerDbPath = path.join(tempDir, "following-manager.sqlite");
let store;
let explicitStore;

async function runSyncWorker(workerData) {
  installFixtureSyncJournal(workerData.sourceDbPath);
  const service = createDownloadManagerSyncService({
    sourceDbPath: workerData.sourceDbPath,
    intervalMs: 60_000,
    dbPath: workerData.dbPath,
    ffmpegPath: workerData.ffmpegPath,
    roots: workerData.roots
  });
  try {
    let result;
    do { result = await service.sync({ force: true }); } while (result?.hasMore);
    return { ok: Boolean(result?.ok), result };
  } finally {
    service.stop();
  }
}

try {
  verifyVideoFileLookup(tempDir);
  fs.mkdirSync(galleryDir, { recursive: true });
  const galleryPaths = [1, 2, 3].map((index) => path.join(galleryDir, `gallery_${galleryId}_${index}.jpg`));
  for (const filePath of galleryPaths) fs.writeFileSync(filePath, Buffer.from(`image:${filePath}`));
  fs.writeFileSync(path.join(galleryDir, `gallery_${galleryId}_data.json`), JSON.stringify({
    aweme_id: galleryId,
    aweme_type: 68,
    create_time: Math.floor(Date.parse("2026-07-09T08:00:00.000Z") / 1000),
    desc: "三张图片测试",
    images: galleryPaths.map(() => ({ width: 1080, height: 1440 })),
    author: { sec_uid: "MS4wTestAuthor", nickname: "测试作者" }
  }));

  const followingManagerDb = new DatabaseSync(followingManagerDbPath);
  followingManagerDb.exec(`
    CREATE TABLE profiles (
      id INTEGER PRIMARY KEY,
      sec_uid TEXT,
      tab TEXT,
      is_following INTEGER NOT NULL DEFAULT 0,
      following_discovered_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE links (
      id INTEGER PRIMARY KEY,
      aweme_id TEXT,
      kind TEXT,
      status TEXT,
      download_intent TEXT
    );
    CREATE TABLE video_quality_audit_runs (
      id INTEGER PRIMARY KEY,
      generated_at TEXT,
      downloaded_count INTEGER,
      probe_error_count INTEGER
    );
    CREATE TABLE video_quality_audit_items (
      id INTEGER PRIMARY KEY,
      run_id INTEGER,
      audit_status TEXT,
      redownload_status TEXT,
      verification_status TEXT
    );
  `);
  followingManagerDb.prepare(`
    INSERT INTO profiles (id, sec_uid, tab, is_following, following_discovered_at, updated_at)
    VALUES (1, 'MS4wTestAuthor', 'post', 1, '2026-07-10T00:00:00.000Z', '2026-07-10T00:00:00.000Z')
  `).run();
  followingManagerDb.prepare(`
    INSERT INTO profiles (id, sec_uid, tab, is_following, following_discovered_at, updated_at)
    VALUES (2, 'MS4wNoLikedVideos', 'post', 1, '2026-07-12T00:00:00.000Z', '2026-07-12T00:00:00.000Z')
  `).run();
  followingManagerDb.prepare("INSERT INTO links VALUES (1, 'distribution-video', 'video', 'downloaded', '')").run();
  followingManagerDb.prepare("INSERT INTO video_quality_audit_runs VALUES (7, '2026-07-15T12:00:00.000Z', 1, 0)").run();
  followingManagerDb.prepare("INSERT INTO video_quality_audit_items VALUES (1, 7, 'skipped_threshold', 'not_needed', 'not_checked')").run();
  followingManagerDb.prepare("INSERT INTO video_quality_audit_items VALUES (2, 7, 'upgrade_available', 'completed', 'passed')").run();
  followingManagerDb.close();

  store = createShortVideoStore({
    dbPath: targetDbPath,
    downloadManagerDbPath: followingManagerDbPath,
    roots: [root]
  });
  const scan = store.scan(root);
  assert.equal(scan.imported, 1, "pure image gallery should be imported by the filesystem scanner");
  const legacyGeneratedId = "legacy-generated-cover";
  const legacyGeneratedVideo = path.join(root, `${legacyGeneratedId}.mp4`);
  const legacyCoverDir = path.join(tempDir, "short-video-covers");
  const legacyGeneratedCover = path.join(legacyCoverDir, `${legacyGeneratedId}-legacy.jpg`);
  const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  fs.mkdirSync(legacyCoverDir, { recursive: true });
  fs.writeFileSync(legacyGeneratedVideo, Buffer.from("legacy-video"));
  fs.writeFileSync(legacyGeneratedCover, jpegBuffer);
  const legacyCoverDb = new DatabaseSync(targetDbPath);
  legacyCoverDb.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, visibility, media_type, title, source_path, cover_path, cover_source,
      metadata_json, size_bytes, mtime_ms
    ) VALUES (?, ?, 'local_only', 'video', '旧封面迁移测试', ?, ?, 'ffmpeg', '{}', ?, ?)
  `).run(legacyGeneratedId, legacyGeneratedId, legacyGeneratedVideo, legacyGeneratedCover, 12, 1234);
  legacyCoverDb.prepare(`
    INSERT INTO short_video_assets (id, video_id, asset_type, local_path, size_bytes, mime_type)
    VALUES (?, ?, 'ffmpeg_cover', ?, ?, 'image/jpeg')
  `).run(`${legacyGeneratedId}:ffmpeg_cover`, legacyGeneratedId, legacyGeneratedCover, jpegBuffer.length);
  legacyCoverDb.close();
  const legacyMigration = store.migrateLegacyCoverFiles();
  assert.equal(legacyMigration.migrated, 1, "legacy generated covers should migrate into the dedicated cover database");
  assert.equal(fs.existsSync(legacyGeneratedCover), true, "migration must retain legacy files until the caller completes verification");
  const migratedCover = store.coverFile(legacyGeneratedId);
  assert.equal(migratedCover?.buffer?.equals(jpegBuffer), true, "migrated covers should be read directly from SQLite BLOB storage");
  const asyncMigratedCover = await store.coverFileAsync(legacyGeneratedId);
  assert.deepEqual(asyncMigratedCover?.buffer, jpegBuffer);
  migratedCover.buffer[2] = 0;
  assert.deepEqual(asyncMigratedCover.buffer, jpegBuffer, "cover responses should own independent bytes");
  assert.deepEqual(store.coverFile(legacyGeneratedId)?.buffer, jpegBuffer, "response changes should not reach SQLite");
  assert.equal(store.close(), true);
  assert.deepEqual((await store.coverFileAsync(legacyGeneratedId))?.buffer, jpegBuffer, "cover reads should reopen with a new statement");
  const migratedCoverDb = new DatabaseSync(targetDbPath, { readOnly: true });
  const migratedCoverRow = migratedCoverDb.prepare("SELECT cover_path, cover_source FROM short_videos WHERE id = ?").get(legacyGeneratedId);
  migratedCoverDb.close();
  assert.equal(migratedCoverRow?.cover_path, "");
  assert.equal(migratedCoverRow?.cover_source, SQLITE_SHORT_VIDEO_COVER_SOURCE);
  assert.match(
    store.videoDetail(legacyGeneratedId)?.video?.coverUrl || "",
    /^\/media\/short-video-cover\/legacy-generated-cover\?v=/,
    "SQLite-backed generated covers must keep the public media contract"
  );
  const storedCoverDelete = await store.deleteVideos([legacyGeneratedId], { deleteFiles: false });
  assert.equal(storedCoverDelete.deletedStoredCovers, 1, "deleting a short video should delete its linked SQLite cover");
  assert.equal(store.coverStorageStatus().count, 0, "cover storage should not retain deleted-video orphans");
  fs.rmSync(legacyGeneratedVideo, { force: true });
  const gallery = store.videoDetail(galleryId)?.video;
  assert.equal(gallery?.mediaType, "gallery");
  assert.equal(gallery?.galleryCount, 3);
  assert.equal(gallery?.stats?.known, false, "all-zero placeholder statistics should be exposed as unknown");
  assert.deepEqual(gallery?.galleryItems.map((item) => item.type), ["image", "image", "image"]);
  assert.equal(store.galleryFile(galleryId, 2)?.path, galleryPaths[2]);
  const indexedTitleSuggestions = store.searchSuggestions({
    searchParams: new URLSearchParams("q=三张图片&media=gallery&limit=8")
  });
  assert.equal(indexedTitleSuggestions.suggestions[0]?.kind, "title", "trigram search should serve matching titles from the incremental index");
  const indexedTitleResults = store.listVideos({
    searchParams: new URLSearchParams("q=三张图片&source=all&sort=published&limit=10&stats=0&facets=0")
  });
  assert.equal(indexedTitleResults.videos[0]?.id, galleryId, "list search should use the same trigram index as suggestions");
  const shortTitleResults = store.listVideos({
    searchParams: new URLSearchParams("q=图片&source=all&sort=published&limit=10&stats=0&facets=0")
  });
  assert.equal(shortTitleResults.videos[0]?.id, galleryId, "one- and two-character searches should use the compact search table without losing substring matches");
  assert.equal(shortTitleResults.total, 1, "short-query paging should preserve the exact total");
  assert.equal(indexedTitleResults.videos[0]?.galleryCount, 3, "narrow list reads must retain gallery item metadata");
  assert.deepEqual(indexedTitleResults.videos[0]?.galleryItems.map((item) => item.type), ["image", "image", "image"]);
  const aggregateSearch = store.listVideos({
    searchParams: new URLSearchParams("q=测试作者&source=all&sort=published&limit=10&stats=0&facets=0")
  });
  assert.equal(aggregateSearch.usersTotal, 1, "aggregate search should report matching users with matching works");
  assert.equal(aggregateSearch.users[0]?.name, "测试作者");
  assert.equal(aggregateSearch.videos[0]?.id, galleryId);
  const aggregateAppend = store.listVideos({
    searchParams: new URLSearchParams("q=测试作者&source=all&sort=published&limit=10&stats=0&facets=0&users=0")
  });
  assert.deepEqual(aggregateAppend.users, [], "append requests should be able to skip repeated user matches");
  assert.equal(aggregateAppend.usersTotal, 0);
  const galleryWithoutRawMetadata = store.videoDetail(galleryId, {
    searchParams: new URLSearchParams("metadata=0&neighbors=1")
  })?.video;
  assert.equal(galleryWithoutRawMetadata?.galleryCount, 3, "metadata=0 details must still retain gallery playback structure");
  assert.equal(Object.prototype.hasOwnProperty.call(galleryWithoutRawMetadata || {}, "metadata"), false);
  const scannedLikes = store.listVideos({
    searchParams: new URLSearchParams("source=liked&limit=10&stats=0&facets=0")
  });
  assert.equal(scannedLikes.total, 0, "filesystem location must not imply a liked relationship");
  const firstAuthorPage = store.listAuthors({
    searchParams: new URLSearchParams("limit=1&offset=0")
  });
  assert.equal(firstAuthorPage.total, 1, "author pagination should report the complete matching author count");
  assert.equal(firstAuthorPage.authors.length, 1, "author pagination should return only the requested page");
  assert.equal(firstAuthorPage.authors[0]?.name, "测试作者");
  assert.equal(firstAuthorPage.hasMore, false);
  const compactFacets = store.facets();
  assert.equal(compactFacets.authors.length, 1, "facets should return a bounded author preview instead of the complete author catalog");
  assert.equal(compactFacets.authorsTotal, 1);
  assert.equal(compactFacets.authorsTruncated, false);
  const defaultListWithoutFacets = store.listVideos({
    searchParams: new URLSearchParams("source=all&limit=1&stats=0")
  });
  assert.equal(defaultListWithoutFacets.summary, null, "list requests should opt in before computing aggregate facets");
  assert.deepEqual(defaultListWithoutFacets.authors, []);
  const emptyFollowingAuthorPage = store.listAuthors({
    searchParams: new URLSearchParams("scope=following&limit=10")
  });
  assert.equal(emptyFollowingAuthorPage.scope, "following");
  assert.equal(emptyFollowingAuthorPage.total, 0, "My Following must not include authors without an active follow relation");
  store.setAuthorFollow(galleryId, { active: true });
  const followingDb = new DatabaseSync(targetDbPath);
  followingDb.prepare(`
    INSERT INTO short_video_users (
      id, platform, sec_uid, nickname, unique_id, short_id, signature,
      follower_count, following_count, aweme_count, profile_collected_at,
      created_at, updated_at
    )
    VALUES (
      'douyin:MS4wNoLikedVideos', 'douyin', 'MS4wNoLikedVideos', '零点赞关注',
      'zero_like_author', '10086', '@测试作者', 1234, 56, 78,
      '2026-07-12T00:00:00.000Z', '2026-07-12T00:00:00.000Z', '2026-07-12T00:00:00.000Z'
    )
  `).run();
  followingDb.prepare(`
    INSERT INTO short_video_follows (local_user_id, target_user_id, active, followed_at, updated_at)
    VALUES ('local:self', 'douyin:MS4wNoLikedVideos', 1, '2026-07-12T00:00:00.000Z', '2026-07-12T00:00:00.000Z')
  `).run();
  followingDb.prepare(`
    UPDATE short_video_follows
    SET followed_at = '2026-07-10T00:00:00.000Z'
    WHERE local_user_id = 'local:self' AND target_user_id <> 'douyin:MS4wNoLikedVideos'
  `).run();
  followingDb.prepare(`
    INSERT INTO short_video_users (id, platform, sec_uid, nickname, unique_id, created_at, updated_at)
    VALUES (
      'douyin:MS4wRenamedMention', 'douyin', 'MS4wRenamedMention', '改名作者-', 'renamed_author',
      '2026-07-12T00:00:00.000Z', '2026-07-12T00:00:00.000Z'
    )
  `).run();
  followingDb.close();
  const mentionedAuthor = store.resolveAuthorMention("@零点赞关注");
  assert.equal(mentionedAuthor?.secUid, "MS4wNoLikedVideos", "@nickname should resolve through the author profile table");
  assert.equal(mentionedAuthor?.count, 0, "mentioned authors must resolve even when they have no local videos");
  assert.equal(mentionedAuthor?.following, true);
  assert.equal(mentionedAuthor?.followerCount, 1234);
  assert.equal(store.resolveAuthorMention("zero_like_author")?.name, "零点赞关注", "Douyin ID should resolve to the same local author");
  assert.equal(store.resolveAuthorMention("@改名作者")?.name, "改名作者-", "mentions should tolerate trailing nickname decorations added after the signature was saved");
  assert.equal(store.resolveAuthorMention("@不存在的作者"), null);
  const followingAuthorPage = store.listAuthors({
    searchParams: new URLSearchParams("scope=following&sort=followed&limit=10")
  });
  assert.equal(followingAuthorPage.total, 2, "My Following should include followed profiles that do not have local videos");
  assert.equal(followingAuthorPage.scopeTotal, 2);
  assert.equal(followingAuthorPage.unlikedTotal, 2);
  assert.equal(followingAuthorPage.authors[0]?.name, "零点赞关注", "recent follow sorting should use followed_at descending");
  assert.equal(followingAuthorPage.authors[0]?.count, 0);
  assert.equal(followingAuthorPage.authors[1]?.following, true);
  const followingVideoPage = store.listVideos({
    searchParams: new URLSearchParams("source=following&media=gallery&sort=likes&limit=10&stats=0&facets=0")
  });
  assert.deepEqual(
    followingVideoPage.videos.map((item) => item.id),
    [galleryId],
    "following-video metric pages must preserve the active author-follow relationship on the indexed path"
  );
  const followingByVideoCount = store.listAuthors({
    searchParams: new URLSearchParams("scope=following&sort=count&limit=10")
  });
  assert.equal(followingByVideoCount.authors[0]?.name, "测试作者", "video count sorting should be server-backed before pagination");
  store.setUserAction(galleryId, "like", { active: true });
  const followingByLikedCount = store.listAuthors({
    searchParams: new URLSearchParams("scope=following&sort=liked&limit=10")
  });
  assert.equal(followingByLikedCount.authors[0]?.name, "测试作者");
  assert.equal(followingByLikedCount.authors[0]?.likedCount, 1);
  assert.equal(followingByLikedCount.unlikedTotal, 1, "local like changes should invalidate the cached following statistics");
  const unlikedFollowing = store.listAuthors({
    searchParams: new URLSearchParams("scope=following&filter=unliked&limit=10")
  });
  assert.equal(unlikedFollowing.total, 1);
  assert.equal(unlikedFollowing.authors[0]?.name, "零点赞关注");
  const removedNoLikeAuthor = store.setAuthorFollowByUser("douyin:MS4wNoLikedVideos", { active: false });
  assert.equal(removedNoLikeAuthor.active, false);
  assert.equal(removedNoLikeAuthor.managerUpdated, false, "local commit alone cannot confirm a manager write");
  assert.equal(removedNoLikeAuthor.managerSync.status, "pending");
  const afterNoLikeRemoval = store.listAuthors({
    searchParams: new URLSearchParams("scope=following&limit=10")
  });
  assert.equal(afterNoLikeRemoval.total, 1, "removed authors should disappear from My Following without deleting media");
  const removedDownloadedAuthor = store.setAuthorFollowByUser("douyin:MS4wTestAuthor", { active: false });
  assert.equal(removedDownloadedAuthor.active, false);
  assert.equal(removedDownloadedAuthor.managerSync.status, "pending");
  assert.notEqual(removedDownloadedAuthor.managerSync.operationId, removedNoLikeAuthor.managerSync.operationId);
  assert.equal(store.videoDetail(galleryId)?.video?.id, galleryId, "removing a follow must preserve downloaded videos");
  // The standalone store does not start a sender. The real HTTP delivery and
  // both profiles' final states are covered by verify_short_video_follow_sync.
  const queueCheck = new DatabaseSync(targetDbPath, { readOnly: true });
  assert.deepEqual(queueCheck.prepare(`
    SELECT sec_uid FROM short_video_follow_sync WHERE active=0 AND status='pending' ORDER BY revision
  `).all().map(row => row.sec_uid), ["MS4wNoLikedVideos", "MS4wTestAuthor"]);
  queueCheck.close();
  const managerCheck = new DatabaseSync(followingManagerDbPath, { readOnly: true });
  assert.equal(
    managerCheck.prepare("SELECT is_following FROM profiles WHERE sec_uid='MS4wNoLikedVideos' AND tab='post'").get()?.is_following,
    1
  );
  assert.equal(
    managerCheck.prepare("SELECT is_following FROM profiles WHERE sec_uid='MS4wTestAuthor' AND tab='post'").get()?.is_following,
    1
  );
  managerCheck.close();
  store.setUserAction(galleryId, "like", { active: false });
  const missingAuthorPage = store.listAuthors({
    searchParams: new URLSearchParams("q=不存在的作者&limit=1")
  });
  assert.equal(missingAuthorPage.total, 0, "author pagination should filter by author name or secUid");
  assert.deepEqual(missingAuthorPage.authors, []);

  fs.mkdirSync(liveDir, { recursive: true });
  const liveImage = path.join(liveDir, `live_${liveId}_1.jpg`);
  const liveImage2 = path.join(liveDir, `live_${liveId}_2.jpg`);
  const liveVideo = path.join(liveDir, `live_${liveId}_live_1.mp4`);
  const liveMusic = path.join(liveDir, `live_${liveId}_music.mp3`);
  const liveData = path.join(liveDir, `live_${liveId}_data.json`);
  fs.writeFileSync(liveImage, Buffer.from("live-photo-image"));
  fs.writeFileSync(liveImage2, Buffer.from("second-gallery-image"));
  fs.writeFileSync(liveVideo, Buffer.from("live-photo-video"));
  fs.writeFileSync(liveMusic, Buffer.from("gallery-background-music"));
  fs.writeFileSync(liveData, JSON.stringify({
    aweme_id: liveId,
    aweme_type: 68,
    create_time: Math.floor(Date.parse("2026-07-10T08:00:00.000Z") / 1000),
    desc: "实况视频测试",
    images: [{
      width: 1080,
      height: 1920,
      live_photo_type: 1,
      video: { duration: 3000, play_addr: { url_list: ["https://example.invalid/live.mp4"] } }
    }, { width: 1080, height: 1440 }],
    music: { id_str: "music-test", title: "测试背景音乐", author: "测试作者" },
    author: { sec_uid: "MS4wTestAuthor", nickname: "测试作者" }
  }));

  const sourceDb = new DatabaseSync(sourceDbPath);
  sourceDb.exec(`
    CREATE TABLE profiles (
      id INTEGER PRIMARY KEY,
      tab TEXT,
      sec_uid TEXT,
      url TEXT,
      nickname TEXT,
      following_count INTEGER,
      follower_count INTEGER,
      total_favorited INTEGER,
      nickname_history_json TEXT NOT NULL DEFAULT '[]',
      total_favorited_history_json TEXT NOT NULL DEFAULT '[]',
      aweme_count INTEGER,
      profile_collected_at TEXT,
      updated_at TEXT,
      account_status TEXT NOT NULL DEFAULT 'active',
      account_status_reason TEXT,
      account_status_detected_at TEXT
    );
    CREATE TABLE links (
      id INTEGER PRIMARY KEY,
      profile_id INTEGER,
      aweme_id TEXT,
      status TEXT,
      kind TEXT,
      media_type TEXT,
      output_dir TEXT,
      local_file_paths TEXT,
      local_cover_path TEXT,
      duration_ms INTEGER,
      downloaded_at TEXT,
      last_seen_at TEXT,
      digg_count INTEGER,
      comment_count INTEGER,
      collect_count INTEGER,
      share_count INTEGER,
      is_missing_from_profile INTEGER NOT NULL DEFAULT 0,
      missing_from_profile_at TEXT
    );
  `);
  sourceDb.prepare(`
    INSERT INTO profiles (
      id, tab, sec_uid, url, nickname, following_count, follower_count,
      total_favorited, aweme_count, profile_collected_at, updated_at
    ) VALUES (1, 'like', 'MS4wTestAuthor', '', '测试作者', 10, 20, 30, 1,
      '2026-07-10T00:00:00+08:00', '2026-07-10T00:00:00+08:00')
  `).run();
  sourceDb.prepare(`
    INSERT INTO profiles (
      id, tab, sec_uid, url, nickname, following_count, follower_count,
      total_favorited, aweme_count, profile_collected_at, updated_at
    ) VALUES (2, 'post', 'MS4wTestAuthor', '', '测试作者', 11, 21, 31, 2,
      '2026-07-11T00:00:00+08:00', '2026-07-11T00:00:00+08:00')
  `).run();
  sourceDb.prepare(`
    UPDATE profiles
    SET account_status = 'banned',
        account_status_reason = '该用户被禁言',
        account_status_detected_at = '2026-07-11T00:05:00+08:00'
    WHERE id = 2
  `).run();
  sourceDb.prepare(`
    INSERT INTO links (
      id, profile_id, aweme_id, status, kind, media_type, output_dir,
      local_file_paths, downloaded_at, last_seen_at, digg_count, comment_count, collect_count, share_count
    ) VALUES (1, 1, ?, 'downloaded', 'note', 'gallery', ?, ?,
      '2026-07-10T19:16:44+08:00', '2026-07-10T19:16:44+08:00', 0, 0, 0, 0)
  `).run(liveId, liveDir, JSON.stringify([liveImage, liveImage2, liveVideo, liveMusic, liveData]));
  sourceDb.prepare(`
    INSERT INTO links (
      id, profile_id, aweme_id, status, kind, media_type, output_dir,
      local_file_paths, downloaded_at, last_seen_at, digg_count, comment_count, collect_count, share_count
    ) VALUES (2, 2, ?, 'downloaded', 'note', 'gallery', ?, ?,
      '2026-07-11T10:00:00+08:00', '2026-07-11T10:00:00+08:00', 12840, 321, 456, 78)
  `).run(liveId, liveDir, JSON.stringify([liveImage, liveImage2, liveVideo, liveMusic, liveData]));
  sourceDb.close();

  store.importDownloadManagerDb(sourceDbPath, { incremental: true, includePosts: true });
  const bannedAuthorPage = store.listAuthors({
    searchParams: new URLSearchParams("filter=banned&q=测试作者&limit=10")
  });
  assert.equal(bannedAuthorPage.scopeTotal, 1);
  assert.equal(bannedAuthorPage.bannedTotal, 1, "download-manager account bans must reach the local author facet");
  assert.equal(bannedAuthorPage.total, 1, "banned authors must be independently searchable");
  assert.equal(bannedAuthorPage.authors[0]?.accountStatus, "banned");
  assert.equal(bannedAuthorPage.authors[0]?.accountStatusReason, "该用户被禁言");
  const live = store.videoDetail(liveId)?.video;
  assert.equal(live?.mediaType, "gallery", "a note with an image and live MP4 should stay an ordered mixed gallery");
  assert.equal(live?.galleryPresentation, "live-photo");
  assert.equal(live?.galleryCount, 2);
  assert.deepEqual(live?.galleryItems.map((item) => item.type), ["video", "image"]);
  assert.equal(live?.galleryItems[0]?.posterUrl, `/media/short-video-gallery/${liveId}/0`);
  const legacyStatsDb = new DatabaseSync(targetDbPath);
  legacyStatsDb.prepare("DELETE FROM short_video_meta WHERE key = 'download_manager_stats_seen_watermark'").run();
  legacyStatsDb.close();
  const legacyStatsSeed = store.importDownloadManagerDb(sourceDbPath, { incremental: true, includePosts: true });
  assert.equal(legacyStatsSeed.statsRefreshRows, 0, "legacy databases must seed the current watermark without replaying history");
  const seededStatsDb = new DatabaseSync(targetDbPath, { readOnly: true });
  assert.equal(
    seededStatsDb.prepare("SELECT value FROM short_video_meta WHERE key = 'download_manager_stats_seen_watermark'").get()?.value,
    "2026-07-11T10:00:00+08:00"
  );
  seededStatsDb.close();
  assert.equal(store.galleryFile(liveId, 0)?.path, liveImage);
  assert.equal(store.galleryFile(liveId, 0)?.type, "image");
  assert.equal(store.galleryFile(liveId, 1)?.path, liveVideo);
  assert.equal(store.galleryFile(liveId, 1)?.type, "video");
  assert.equal(store.galleryFile(liveId, 2)?.path, liveImage2);
  assert.equal(store.coverFile(liveId)?.path, liveImage);
  assert.equal(store.musicFile(liveId)?.path, liveMusic);
  assert.equal(live?.sound?.localAvailable, true);
  assert.equal(live?.sound?.previewUrl, `/media/short-video-music/${liveId}`);
  assert.equal(live?.stats?.likes, 12840, "duplicate profile rows should prefer complete statistics");
  assert.equal(live?.stats?.comments, 321);
  assert.equal(live?.stats?.known, true);
  const authorSuggestions = store.searchSuggestions({
    searchParams: new URLSearchParams("q=测试作者&media=gallery&limit=8")
  });
  assert.equal(authorSuggestions.suggestions[0]?.kind, "author", "indexed author suggestions should take the fast path");
  assert.equal(authorSuggestions.suggestions[0]?.label, "测试作者");
  const importedLikes = await verifyLikedFeedRoute(store);
  assert.equal(importedLikes.total, 1, "only the downloader like profile should populate My Likes");
  assert.equal(importedLikes.relationshipTotal, 1);
  assert.equal(importedLikes.videos[0]?.id, liveId);
  const refreshedSourceDb = new DatabaseSync(sourceDbPath);
  refreshedSourceDb.prepare(`
    UPDATE profiles
    SET nickname = '更新后的测试作者',
        following_count = 295,
        follower_count = 892000,
        total_favorited = 8439000,
        nickname_history_json = '[{"value":"测试作者","first_seen_at":"2026-07-11T00:00:00+08:00","last_seen_at":"2026-07-11T00:00:00+08:00"},{"value":"更新后的测试作者","first_seen_at":"2026-07-20T04:32:03+08:00","last_seen_at":"2026-07-20T04:32:03+08:00"}]',
        total_favorited_history_json = '[{"value":31,"first_seen_at":"2026-07-11T00:00:00+08:00","last_seen_at":"2026-07-11T00:00:00+08:00"},{"value":8439000,"first_seen_at":"2026-07-20T04:32:03+08:00","last_seen_at":"2026-07-20T04:32:03+08:00"}]',
        aweme_count = 509,
        profile_collected_at = '2026-07-20T04:32:03+08:00',
        updated_at = '2026-07-20T04:32:03+08:00',
        account_status = 'active',
        account_status_reason = NULL,
        account_status_detected_at = NULL
    WHERE id = 2
  `).run();
  refreshedSourceDb.prepare(`
    UPDATE links
    SET digg_count = 13840,
        comment_count = 421,
        collect_count = 556,
        share_count = 88,
        last_seen_at = '2026-07-20T04:32:03+08:00',
        is_missing_from_profile = 1,
        missing_from_profile_at = '2026-07-20T04:32:03+08:00'
    WHERE id = 2
  `).run();
  refreshedSourceDb.close();
  const zeroRowProfileSync = store.importDownloadManagerDb(sourceDbPath, { incremental: true, includePosts: true });
  assert.equal(zeroRowProfileSync.incrementalRows, 0, "full scans without new downloads should still synchronize profiles");
  assert.equal(zeroRowProfileSync.statsRefreshRows, 1, "refreshed statistics must sync without changing downloaded_at");
  assert.equal(zeroRowProfileSync.profilesSeen, 1);
  assert.ok(zeroRowProfileSync.profilesChanged > 0, "nickname and account-state edits must report real profile changes");
  assert.ok(zeroRowProfileSync.membershipsChanged > 0, "missing-from-profile metadata must report a membership change");
  assert.equal(zeroRowProfileSync.catalogChanged, true);
  const refreshedLive = store.videoDetail(liveId)?.video;
  assert.equal(refreshedLive?.stats?.likes, 13840, "existing works must receive refreshed likes");
  assert.equal(refreshedLive?.stats?.comments, 421, "existing works must receive refreshed comments");
  assert.equal(refreshedLive?.stats?.collects, 556, "existing works must receive refreshed collects");
  assert.equal(refreshedLive?.stats?.shares, 88, "existing works must receive refreshed shares");
  const refreshedAuthor = store.resolveAuthorMention("MS4wTestAuthor");
  assert.equal(refreshedAuthor?.name, "更新后的测试作者", "profile nickname changes must reach the local author page");
  assert.deepEqual(new Set(refreshedAuthor?.nameHistory.map((item) => item.name)), new Set(["更新后的测试作者", "测试作者"]), "author detail must retain current and previous profile names");
  assert.deepEqual(new Set(refreshedAuthor?.totalFavoritedHistory.map((item) => item.value)), new Set([8439000, 31]), "author detail must retain observed total-like values");
  assert.equal(store.resolveAuthorMention("测试作者")?.name, "更新后的测试作者", "a previous nickname must resolve to the current author identity");
  assert.equal(store.listAuthors({ searchParams: new URLSearchParams("q=测试作者&limit=10") }).total, 1, "author search must match previous nicknames");
  const renamedAuthorSearch = store.listVideos({
    searchParams: new URLSearchParams("q=更新后的测试作者&source=all&sort=published&limit=10&stats=0&facets=0")
  });
  assert.equal(renamedAuthorSearch.usersTotal, 1, "aggregate search must find a current profile nickname without building the full author facet");
  assert.equal(renamedAuthorSearch.users[0]?.name, "更新后的测试作者");
  assert.equal(refreshedAuthor?.awemeCount, 509, "official profile work totals must refresh without a new download");
  assert.equal(refreshedAuthor?.followingCount, 295);
  assert.equal(refreshedAuthor?.profileCollectedAt, "2026-07-20T04:32:03+08:00");
  assert.equal(refreshedAuthor?.count, 2, "exact sec_uid resolution must count canonical-owner works through the indexed author scope");
  assert.equal(refreshedAuthor?.accountStatus, "active", "manual recovery in the manager must clear the local banned marker");
  assert.equal(
    store.listAuthors({ searchParams: new URLSearchParams("filter=banned&limit=10") }).total,
    0,
    "recovered authors must leave the banned-only author view"
  );
  const nicknameSyncDb = new DatabaseSync(targetDbPath, { readOnly: true });
  assert.equal(
    nicknameSyncDb.prepare("SELECT author_name FROM short_videos WHERE id=?").get(liveId)?.author_name,
    "更新后的测试作者",
    "profile-only sync must also replace stale per-work author names"
  );
  nicknameSyncDb.close();
  const unchangedStatsSync = store.importDownloadManagerDb(sourceDbPath, { incremental: true, includePosts: true });
  assert.equal(unchangedStatsSync.incrementalRows, 0);
  assert.equal(unchangedStatsSync.statsRefreshRows, 0, "statistics watermark must avoid replaying unchanged works");
  assert.equal(unchangedStatsSync.profilesSeen, 1);
  assert.equal(unchangedStatsSync.profilesChanged, 0, "identical profile rows must not rewrite users or per-video author names");
  assert.equal(unchangedStatsSync.membershipsChanged, 0, "identical memberships must not rewrite their timestamps");
  assert.equal(unchangedStatsSync.actionsChanged, 0, "identical imported likes must not rewrite user actions");
  assert.equal(unchangedStatsSync.originsChanged, 0, "identical memberships must not rewrite video origins");
  assert.equal(unchangedStatsSync.relationshipFlagsChanged, 0, "identical memberships must not rewrite relationship flags");
  assert.equal(unchangedStatsSync.catalogChanges, 0);
  assert.equal(unchangedStatsSync.catalogChanged, false);
  const authorAllWorks = store.listVideos({
    searchParams: new URLSearchParams("source=all&author=MS4wTestAuthor&limit=10&stats=0&facets=0")
  });
  assert.equal(authorAllWorks.total, 2, "indexed author pages must merge direct sec_uid and canonical owner matches without duplicates");
  assert.equal(authorAllWorks.deletedTotal, 1);
  const authorDeletedWorks = store.listVideos({
    searchParams: new URLSearchParams("source=all&author=MS4wTestAuthor&deleted=1&limit=10&stats=0&facets=0")
  });
  assert.equal(authorDeletedWorks.total, 1, "history minus the latest deduplicated full scan should be filterable");
  assert.equal(authorDeletedWorks.videos[0]?.deletedFromAuthor, true);
  store.recordWatch(galleryId, { progressMs: 600, completed: false });
  store.recordWatch(liveId, { progressMs: 1200, completed: false });
  const historyDb = new DatabaseSync(targetDbPath);
  historyDb.prepare("UPDATE short_video_watch_history SET last_watched_at='2026-07-12T00:00:00.000Z' WHERE video_id=?").run(galleryId);
  historyDb.prepare("UPDATE short_video_watch_history SET last_watched_at='2026-07-12T00:00:01.000Z' WHERE video_id=?").run(liveId);
  historyDb.close();
  const watchedHistory = store.listVideos({
    searchParams: new URLSearchParams("source=history&media=gallery&sort=watched&limit=10&stats=0&facets=0")
  });
  assert.deepEqual(
    watchedHistory.videos.map((item) => item.id),
    [liveId, galleryId],
    "watch-history pages must preserve recency order on the indexed history path"
  );
  const watchedHistoryDetail = store.videoDetail(liveId, {
    searchParams: new URLSearchParams("source=history&media=gallery&sort=watched&neighbors=2&metadata=0")
  });
  assert.equal(watchedHistoryDetail?.nextId, galleryId, "watch-history detail neighbors must reuse the indexed recency cursor");
  store.setUserAction(galleryId, "like", { active: true });
  const manualLikes = store.listVideos({
    searchParams: new URLSearchParams("source=liked&limit=10&stats=0&facets=0")
  });
  assert.equal(manualLikes.total, 2, "manual likes should remain visible alongside imported likes");
  assert.equal(manualLikes.relationshipTotal, 2);
  const targetDb = new DatabaseSync(targetDbPath);
  targetDb.prepare("UPDATE short_videos SET imported_at = '', liked_at = '' WHERE id = ?").run(galleryId);
  targetDb.prepare(`
    UPDATE short_video_source_memberships
    SET first_seen_at = '2026-07-10T19:16:44+08:00'
    WHERE aweme_id = ? AND source_type = 'like'
  `).run(liveId);
  targetDb.close();
  const likedByIngestDesc = store.listVideos({
    searchParams: new URLSearchParams("source=liked&sort=published&limit=10&stats=0&facets=0")
  });
  assert.equal(likedByIngestDesc.sort, "liked", "My Likes descending time should resolve to ingestion order");
  assert.deepEqual(
    likedByIngestDesc.videos.map((item) => item.id),
    [liveId, galleryId],
    "source ingestion time should sort first, with published time filling missing ingestion timestamps"
  );
  const likedByIngestAsc = store.listVideos({
    searchParams: new URLSearchParams("source=liked&sort=publishedAsc&limit=10&stats=0&facets=0")
  });
  assert.equal(likedByIngestAsc.sort, "likedAsc", "My Likes ascending time should use the same ingestion field");
  assert.deepEqual(
    likedByIngestAsc.videos.map((item) => item.id),
    [galleryId, liveId],
    "ascending My Likes order should be the exact reverse of descending ingestion order"
  );
  const likedGalleryDetail = store.videoDetail(liveId, {
    searchParams: new URLSearchParams("source=liked&media=gallery&sort=published&neighbors=2&metadata=0")
  });
  assert.equal(likedGalleryDetail?.nextId, galleryId, "published gallery detail navigation should keep the liked feed order");
  assert.deepEqual(
    likedGalleryDetail?.neighbors?.next?.map((item) => item.id),
    [galleryId],
    "fast gallery detail navigation should return the same visible neighbor records"
  );
  const likedGalleryAscendingDetail = store.videoDetail(galleryId, {
    searchParams: new URLSearchParams("source=liked&media=gallery&sort=publishedAsc&neighbors=2&metadata=0")
  });
  assert.equal(likedGalleryAscendingDetail?.nextId, liveId, "ascending detail navigation should match the liked list order");
  const likedByLikes = store.listVideos({
    searchParams: new URLSearchParams("source=liked&sort=likes&limit=10&stats=0&facets=0")
  });
  assert.deepEqual(
    likedByLikes.videos.map((item) => item.id),
    [liveId, galleryId],
    "likes-sorted My Likes should include imported and manual relationships in metric order"
  );
  const likedByLikesDetail = store.videoDetail(liveId, {
    searchParams: new URLSearchParams("source=liked&sort=likes&neighbors=2&metadata=0")
  });
  assert.equal(
    likedByLikesDetail?.nextId,
    galleryId,
    "likes-sorted My Likes detail navigation should use the same relationship filter and metric order"
  );
  const likedByLikesAdjacent = store.adjacentVideo(liveId, 1, {
    searchParams: new URLSearchParams("source=liked&sort=likes")
  });
  assert.equal(
    likedByLikesAdjacent?.id,
    galleryId,
    "background adjacent prefetch should reuse the fast My Likes metric order"
  );
  const likedByIngestAdjacent = store.adjacentVideo(liveId, 1, {
    searchParams: new URLSearchParams("source=liked&media=gallery&sort=published")
  });
  assert.equal(
    likedByIngestAdjacent?.id,
    galleryId,
    "background adjacent prefetch should reuse the fast My Likes ingestion order"
  );
  const related = store.relatedVideos(liveId, {
    searchParams: new URLSearchParams("limit=10")
  });
  assert.equal(related?.videos[0]?.id, galleryId, "related recommendations should hydrate selected narrow-index candidates");

  store.scan(root);
  const rescannedLive = store.videoDetail(liveId)?.video;
  assert.equal(rescannedLive?.stats?.likes, 13840, "filesystem scans must not replace known statistics with zero placeholders");
  assert.equal(rescannedLive?.stats?.comments, 421);
  const likesAscending = store.listVideos({
    searchParams: new URLSearchParams("source=all&sort=likesAsc&limit=10&stats=0&facets=0")
  });
  assert.equal(likesAscending.videos[0]?.id, liveId, "known low-like statistics should sort before unknown placeholders");
  assert.equal(likesAscending.videos.at(-1)?.id, galleryId, "unknown statistics should sort last instead of masquerading as zero likes");
  const likesDetail = store.videoDetail(liveId, {
    searchParams: new URLSearchParams("source=all&sort=likes&neighbors=2&metadata=0")
  });
  assert.equal(likesDetail?.nextId, galleryId, "likes-sorted detail navigation should use the same metric order as the list");
  const lowestLikesDetail = store.videoDetail(galleryId, {
    searchParams: new URLSearchParams("source=all&sort=likes&neighbors=2&metadata=0")
  });
  assert.equal(lowestLikesDetail?.prevId, liveId, "metric navigation must preserve the previous neighbor at the end of the feed");
  const likesAscendingDetail = store.videoDetail(liveId, {
    searchParams: new URLSearchParams("source=all&sort=likesAsc&neighbors=2&metadata=0")
  });
  assert.equal(likesAscendingDetail?.nextId, galleryId, "ascending likes navigation must keep unknown statistics after known values");
  const sizeDescending = store.listVideos({
    searchParams: new URLSearchParams("source=all&sort=size&limit=10&stats=0&facets=0")
  });
  const expectedSizeOrder = [gallery, live].sort((left, right) => right.size - left.size).map((item) => item.id);
  assert.equal(sizeDescending.sort, "size", "file-size sorting must survive request normalization");
  assert.deepEqual(sizeDescending.videos.map((item) => item.id), expectedSizeOrder, "file-size sorting must order aggregate gallery or video bytes from largest to smallest");
  const largestSizeDetail = store.videoDetail(expectedSizeOrder[0], {
    searchParams: new URLSearchParams("source=all&sort=size&neighbors=2&metadata=0")
  });
  assert.equal(largestSizeDetail?.nextId, expectedSizeOrder[1], "file-size detail navigation must match the list order");
  const publishedAscendingDetail = store.videoDetail(galleryId, {
    searchParams: new URLSearchParams("source=all&sort=publishedAsc&neighbors=2&metadata=0")
  });
  assert.equal(publishedAscendingDetail?.nextId, liveId, "ascending publication navigation must match the list chronology");

  const remoteImport = store.importRemoteComments(liveId, [{
    cid: "comment-1",
    text: "远程评论测试",
    create_time: Math.floor(Date.parse("2026-07-14T00:00:00.000Z") / 1000),
    digg_count: 12,
    reply_comment_total: 3,
    ip_label: "浙江",
    user: {
      uid: "user-1",
      sec_uid: "sec-user-1",
      nickname: "评论用户",
      avatar_thumb: { url_list: ["https://example.com/avatar.jpg"] }
    }
  }], { availableTotal: 321 });
  assert.equal(remoteImport.imported, 1, "remote comment sync should import fetched Douyin comments");
  assert.equal(remoteImport.remoteTotal, 1);
  assert.equal(remoteImport.remoteComments[0]?.body, "远程评论测试");
  assert.equal(remoteImport.remoteComments[0]?.likes, 12);
  assert.equal(remoteImport.remoteComments[0]?.replyCount, 3);
  assert.equal(remoteImport.remoteComments[0]?.userName, "评论用户");
  const localComment = store.createLocalComment(liveId, { body: "本地评论测试" });
  assert.equal(localComment.comments[0]?.body, "本地评论测试", "local comments must remain separate from synced Douyin comments");
  assert.equal(localComment.remoteTotal, 1);
  const accountComment = store.createLocalComment(liveId, { body: "账号评论测试" }, "account:owner");
  assert.deepEqual(accountComment.comments.map(comment => comment.body), ["账号评论测试"]);
  assert.deepEqual(store.localComments(liveId).comments.map(comment => comment.body), ["本地评论测试"]);
  assert.throws(() => store.deleteLocalComment(liveId, accountComment.comment.id, "account:another"), { statusCode: 404 });
  assert.equal(store.deleteLocalComment(liveId, accountComment.comment.id, "account:owner").comments.length, 0);

  const distributionDb = new DatabaseSync(targetDbPath);
  distributionDb.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, visibility, title, source_path, metadata_json,
      author_sec_uid, author_name, is_liked, size_bytes, duration_ms,
      digg_count, actual_width, actual_height, actual_codec, actual_frame_rate,
      actual_pixels, actual_long_edge
    ) VALUES (?, ?, 'local_only', '点赞分布测试视频', ?, '{}',
      'MS4wDistributionAuthor', '分布测试作者', 1, 4096, 12000,
      750000, 2160, 3840, 'hevc', 60, 8294400, 3840)
  `).run("distribution-video", "distribution-video", path.join(root, "distribution-video.mp4"));
  distributionDb.prepare(`
    INSERT INTO short_video_assets (id, video_id, asset_type, local_path)
    VALUES (?, ?, 'video', ?)
  `).run("distribution-video:video", "distribution-video", path.join(root, "distribution-video.mp4"));
  distributionDb.close();
  const videoOnly = store.listVideos({
    searchParams: new URLSearchParams("source=all&media=video&sort=published&limit=10&stats=0&facets=0")
  });
  assert.deepEqual(videoOnly.videos.map((item) => item.id), ["distribution-video"], "indexed video assets should drive the video-only filter");
  assert.equal(videoOnly.videos[0]?.actualVideo?.codec, "hevc", "stored codec must be exposed to the playback client");
  assert.equal(videoOnly.videos[0]?.actualVideo?.frameRate, 60, "stored frame rate must be exposed to the playback client");
  const distributionFile = store.videoFile("distribution-video", { allowMissing: true });
  assert.equal(distributionFile?.actualCodec, "hevc", "video file lookup must carry codec metadata into the smooth-cache queue");
  assert.equal(distributionFile?.actualFrameRate, 60, "video file lookup must carry frame rate metadata into the smooth-cache queue");
  store.updateActualVideoPlaybackMetadata("distribution-video", { codec: "h264", frameRate: 30, width: 2160, height: 3840, bitRate: 8000000 });
  assert.equal(store.videoDetail("distribution-video")?.video?.actualVideo?.codec, "h264", "runtime probe results must persist back to short_videos");
  const smoothCandidateDb = new DatabaseSync(targetDbPath);
  smoothCandidateDb.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, visibility, media_type, title, source_path, metadata_json,
      digg_count, mtime_ms, size_bytes, actual_width, actual_height,
      actual_codec, actual_frame_rate, actual_pixels, actual_long_edge
    ) VALUES (?, ?, 'local_only', 'video', '长边平滑播放测试', ?, '{}', 800000, 1234, 4096, 1080, 2160, 'hevc', 60, 2332800, 2160)
  `).run("smooth-long-edge-video", "smooth-long-edge-video", path.join(root, "smooth-long-edge-video.mp4"));
  smoothCandidateDb.close();
  assert.equal(store.smoothPlaybackCandidateCount(), 0, "resolution and codec alone must not create transcode candidates");
  assert.equal(store.smoothPlaybackCandidates(10).length, 0, "unobserved videos must stay out of the transcode queue");
  assert.equal(store.reportSmoothPlaybackIssue("smooth-long-edge-video", "first-frame-timeout"), true);
  const smoothCandidates = store.smoothPlaybackCandidates(10);
  assert.deepEqual(smoothCandidates.map((item) => item.id), ["smooth-long-edge-video"], "only videos with an observed playback issue may enter the transcode queue");
  assert.equal(smoothCandidates[0]?.actualVideo?.longEdge, 2160);
  assert.match(smoothCandidates[0]?.streamUrl || "", /v=1234$/);
  assert.equal(store.smoothPlaybackCandidateCount(), 1);
  assert.equal(store.smoothPlaybackCandidates(1, 1).length, 0, "observed playback issue pages must remain bounded");
  const smoothCandidateCleanupDb = new DatabaseSync(targetDbPath);
  smoothCandidateCleanupDb.prepare("DELETE FROM short_videos WHERE id = ?").run("smooth-long-edge-video");
  smoothCandidateCleanupDb.close();
  const galleryOnly = store.listVideos({
    searchParams: new URLSearchParams("source=all&media=gallery&sort=published&limit=10&stats=0&facets=0")
  });
  assert.equal(galleryOnly.videos.some((item) => item.id === "distribution-video"), false, "gallery filtering must exclude indexed video assets");
  const unknownQualityVideos = store.listVideos({
    searchParams: new URLSearchParams("source=all&quality=unknown&sort=published&limit=10&stats=0&facets=0")
  });
  assert.equal(unknownQualityVideos.total, 0, "unknown video quality must not accidentally include galleries");
  const comparisonDb = new DatabaseSync(targetDbPath);
  comparisonDb.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, visibility, media_type, title, source_path, metadata_json,
      author_sec_uid, author_name, is_liked, size_bytes, duration_ms,
      digg_count, comment_count, collect_count, share_count,
      actual_width, actual_height, actual_pixels, actual_long_edge
    ) VALUES (
      'distribution-other', 'distribution-other', 'local_only', 'video', '同作者其他作品', ?, '{}',
      'MS4wDistributionAuthor', '分布测试作者', 0, 2048, 20000,
      30000, 300, 3000, 1500, 1080, 1920, 2073600, 1920
    )
  `).run(path.join(root, "distribution-other.mp4"));
  comparisonDb.close();
  store.setUserAction("distribution-video", "like", { active: true });
  store.recordWatch("distribution-video", { progressMs: 12000, completed: true });
  const distribution = store.likeDistribution();
  assert.equal(distribution.total, 2, "like distribution must count videos but exclude galleries");
  assert.equal(Object.prototype.hasOwnProperty.call(distribution, "fourKTotal"), false, "likes density should no longer carry a redundant 4K total");
  assert.equal(distribution.bins.some((item) => Object.prototype.hasOwnProperty.call(item, "fourKCount")), false, "likes-density bins should not mix in file-quality counts");
  assert.equal(distribution.bins.length, 33, "multiscale like distribution should keep low-like detail without flooding the tail");
  assert.deepEqual(distribution.bins.slice(0, 10).map((item) => item.label), ["0-1千", "1-2千", "2-3千", "3-4千", "4-5千", "5-6千", "6-7千", "7-8千", "8-9千", "9千-1万"]);
  assert.deepEqual(distribution.bins.slice(10, 19).map((item) => item.label), ["1-2万", "2-3万", "3-4万", "4-5万", "5-6万", "6-7万", "7-8万", "8-9万", "9-10万"]);
  assert.equal(distribution.bins.find((item) => item.minLikes === 700000)?.videoCount, 1, "750k likes must land in the 70-80万 bin");
  assert.equal(distribution.shape, "right_skewed_long_tail");
  assert.equal(distribution.binning?.boundary, "[min,max)", "distribution boundaries must be explicit and non-overlapping");
  assert.equal(distribution.binning?.microBinWidth, 1000);
  assert.equal(distribution.binning?.lowBinWidth, 10000);
  assert.equal(distribution.binning?.denseBinWidth, 100000);
  assert.equal(distribution.binning?.tailBinWidth, 1000000);
  assert.equal(distribution.insights?.valueMap?.eligibleTotal, 2, "content insights must include every video with known interaction data");
  assert.equal(distribution.insights?.valueMap?.ratioComparableTotal, 2, "videos with likes must contribute to the interaction-structure comparison");
  assert.equal(
    distribution.insights?.valueMap?.cells?.reduce((total, item) => total + Number(item.count || 0), 0),
    2,
    "the structure-map cells must preserve the complete ratio-comparable sample"
  );
  assert.equal(distribution.insights?.valueMap?.types?.reduce((total, item) => total + Number(item.count || 0), 0), 2, "interaction-type totals must preserve the comparable sample");
  assert.equal(Object.prototype.hasOwnProperty.call(distribution.insights || {}, "highRes"), false, "content analytics must not infer quality-upgrade work from local pixel dimensions");
  assert.equal(distribution.insights?.personal?.authorEfficiency?.likedVideos, 1, "personal author efficiency must use explicit likes as hits");
  assert.equal(distribution.insights?.personal?.preferenceComparison?.comparableAuthorTotal, 1, "personal comparisons must stay within authors that have liked and other works");
  assert.equal(distribution.insights?.personal?.watch?.watchedTotal, 1);
  assert.equal(distribution.insights?.personal?.watch?.completedTotal, 1, "watch completion must mean at least one completed play");
  assert.equal(distribution.insights?.health?.likesCoverageRate, 1);
  assert.equal(distribution.insights?.health?.qualityCoverageRate, 1);
  assert.equal(distribution.insights?.health?.playCoverageRate, 0);
  assert.equal(distribution.insights?.health?.qualityAudit?.available, true);
  assert.equal(distribution.insights?.health?.qualityAudit?.alreadyHighest, 1);
  assert.equal(distribution.insights?.health?.qualityAudit?.upgradePassed, 1);
  assert.equal(distribution.insights?.method?.limitation, "当前没有播放量，不能计算官方口径的互动率、完播率或流量转化");
  const cursorDb = new DatabaseSync(targetDbPath);
  const insertCursorVideoSql = `
    INSERT INTO short_videos (
      id, aweme_id, visibility, media_type, title, source_path, metadata_json,
      digg_count, liked_at, actual_width, actual_height, actual_pixels, actual_long_edge
    ) VALUES (?, ?, 'local_only', 'video', ?, ?, '{}', ?, ?, 2160, 3840, 8294400, 3840)
  `;
  cursorDb.prepare(insertCursorVideoSql).run("cursor-high", "cursor-high", "游标高赞", path.join(root, "cursor-high.mp4"), 900000, "2026-07-15T00:00:00.000Z");
  cursorDb.prepare(insertCursorVideoSql).run("cursor-low", "cursor-low", "游标低赞", path.join(root, "cursor-low.mp4"), 700000, "2026-07-14T00:00:00.000Z");
  cursorDb.close();
  const cursorFirstPage = store.listVideos({
    searchParams: new URLSearchParams("source=all&media=video&quality=4k&sort=likes&limit=2&stats=0&facets=0")
  });
  assert.deepEqual(cursorFirstPage.videos.map((item) => item.id), ["cursor-high", "distribution-video"]);
  assert.equal(cursorFirstPage.total, 3);
  assert.ok(cursorFirstPage.nextCursor, "likes pagination must expose an opaque stable cursor");
  const cursorMutationDb = new DatabaseSync(targetDbPath);
  cursorMutationDb.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, visibility, media_type, title, source_path, metadata_json,
      digg_count, liked_at, actual_width, actual_height, actual_pixels, actual_long_edge
    ) VALUES (?, ?, 'local_only', 'video', '游标期间新增高赞', ?, '{}', 950000, '2026-07-16T00:00:00.000Z', 2160, 3840, 8294400, 3840)
  `).run("cursor-new-top", "cursor-new-top", path.join(root, "cursor-new-top.mp4"));
  cursorMutationDb.close();
  const cursorSecondPage = store.listVideos({
    searchParams: new URLSearchParams(`source=all&media=video&quality=4k&sort=likes&limit=2&stats=0&facets=0&cursor=${encodeURIComponent(cursorFirstPage.nextCursor)}`)
  });
  assert.deepEqual(cursorSecondPage.videos.map((item) => item.id), ["cursor-low"], "a newly measured high-like video must not shift or duplicate the active pagination session");
  assert.equal(cursorSecondPage.total, 3, "cursor pages must retain the initial quality-filtered total");
  assert.equal(cursorSecondPage.hasMore, false);
  const cursorCleanupDb = new DatabaseSync(targetDbPath);
  cursorCleanupDb.prepare("DELETE FROM short_videos WHERE id IN ('cursor-high', 'cursor-low', 'cursor-new-top')").run();
  cursorCleanupDb.close();
  const workerSync = await runSyncWorker({
    dbPath: targetDbPath,
    ffmpegPath: "ffmpeg",
    roots: [root],
    sourceDbPath
  });
  assert.equal(workerSync?.ok, true, "download-manager synchronization should run outside the request thread");

  explicitStore = createShortVideoStore({
    dbPath: targetDbPath,
    downloadManagerDbPath: followingManagerDbPath,
    roots: [root],
    skipStartupMaintenance: true,
    trustExplicitInvalidation: true
  });
  explicitStore.warm({ recommendations: true });
  const explicitAuthorTotal = explicitStore.listAuthors({
    searchParams: new URLSearchParams("limit=240")
  }).total;
  const externalCatalogDb = new DatabaseSync(targetDbPath);
  externalCatalogDb.prepare(`
    INSERT INTO short_videos (
      id, aweme_id, visibility, media_type, title, author_sec_uid, author_name,
      source_path, metadata_json, digg_count
    ) VALUES (?, ?, 'local_only', 'video', '显式失效测试', ?, '显式失效作者', ?, '{}', 1)
  `).run("explicit-invalidation-video", "explicit-invalidation-video", "explicit-author", path.join(root, "explicit-invalidation-video.mp4"));
  externalCatalogDb.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('download_manager_imported_at', ?)")
    .run("2099-01-01T00:00:00.000Z");
  externalCatalogDb.close();
  assert.equal(explicitStore.listAuthors({ searchParams: new URLSearchParams("limit=240") }).total, explicitAuthorTotal, "explicitly invalidated stores must keep their coherent warm snapshot until reset");
  explicitStore.close();
  explicitStore = createShortVideoStore({
    dbPath: targetDbPath,
    downloadManagerDbPath: followingManagerDbPath,
    roots: [root],
    skipStartupMaintenance: true,
    trustExplicitInvalidation: true
  });
  explicitStore.warm({ recommendations: true });
  const refreshedAuthors = explicitStore.listAuthors({ searchParams: new URLSearchParams("q=显式失效作者&limit=240") });
  assert.equal(refreshedAuthors.total, 1, "closing and warming after an explicit reset must expose the new catalog snapshot");
  assert.equal(JSON.stringify(refreshedAuthors).includes("_searchText"), false, "normalized author search indexes must remain private in API payloads");

  const singleWriterRoot = path.join(tempDir, "single-writer");
  const singleWriterMedia = path.join(singleWriterRoot, "actual-video.mp4");
  const singleWriterSourceDbPath = path.join(tempDir, "single-writer-manager.sqlite");
  const singleWriterTargetDbPath = path.join(tempDir, "single-writer-fanhao.sqlite");
  fs.mkdirSync(singleWriterRoot, { recursive: true });
  fs.writeFileSync(singleWriterMedia, Buffer.from("actual-video"));
  const singleWriterSource = new DatabaseSync(singleWriterSourceDbPath);
  singleWriterSource.exec(`
    CREATE TABLE profiles (
      id INTEGER PRIMARY KEY,
      tab TEXT,
      sec_uid TEXT,
      url TEXT,
      nickname TEXT,
      profile_collected_at TEXT,
      updated_at TEXT,
      account_status TEXT NOT NULL DEFAULT 'active',
      account_status_reason TEXT,
      account_status_detected_at TEXT
    );
    CREATE TABLE links (
      id INTEGER PRIMARY KEY,
      profile_id INTEGER,
      aweme_id TEXT,
      status TEXT,
      kind TEXT,
      media_type TEXT,
      output_dir TEXT,
      local_file_paths TEXT,
      downloaded_at TEXT,
      actual_width INTEGER,
      actual_height INTEGER,
      actual_bit_rate INTEGER,
      actual_codec TEXT,
      actual_frame_rate REAL,
      actual_pixels INTEGER,
      actual_long_edge INTEGER,
      actual_probed_at TEXT,
      actual_probe_error TEXT,
      digg_count INTEGER,
      comment_count INTEGER,
      collect_count INTEGER,
      share_count INTEGER
    );
  `);
  singleWriterSource.prepare(`
    INSERT INTO profiles (
      id, tab, sec_uid, url, nickname, profile_collected_at, updated_at
    ) VALUES (
      1, 'like', 'single-writer-author', '', '单写作者',
      '2026-07-16T12:00:00+08:00', '2026-07-16T12:00:00+08:00'
    )
  `).run();
  singleWriterSource.prepare(`
    INSERT INTO links (
      id, profile_id, aweme_id, status, kind, media_type, output_dir,
      local_file_paths, downloaded_at, actual_width, actual_height, actual_bit_rate,
      actual_codec, actual_frame_rate, actual_pixels, actual_long_edge,
      actual_probed_at, actual_probe_error
    ) VALUES (1, 1, 'single-writer-video', 'downloaded', 'video', 'video', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
  `).run(
    singleWriterRoot,
    JSON.stringify([singleWriterMedia]),
    "2026-07-16T12:00:00+08:00",
    2160,
    3840,
    8_000_000,
    "hevc",
    60,
    8_294_400,
    3840,
    "2026-07-16T12:00:01+08:00"
  );
  singleWriterSource.close();
  const singleWriterStore = createShortVideoStore({
    dbPath: singleWriterTargetDbPath,
    downloadManagerDbPath: singleWriterSourceDbPath,
    roots: [singleWriterRoot],
    skipStartupMaintenance: true
  });
  try {
    const importResult = singleWriterStore.importDownloadManagerDb(singleWriterSourceDbPath, { incremental: true });
    assert.equal(importResult.imported, 1, "the Node sync boundary must own manager-to-catalog writes");
    const importedActual = singleWriterStore.videoDetail("single-writer-video")?.video?.actualVideo;
    assert.deepEqual(
      importedActual,
      {
        width: 2160,
        height: 3840,
        bitRate: 8_000_000,
        codec: "hevc",
        frameRate: 60,
        pixels: 8_294_400,
        longEdge: 3840,
        probedAt: "2026-07-16T12:00:01+08:00",
        probeError: ""
      },
      "the manager-owned probe metadata must cross the single-writer import boundary intact"
    );

    let catalogChangeCalls = 0;
    let itemImportCalls = 0;
    installFixtureSyncJournal(singleWriterSourceDbPath);
    while (singleWriterStore.importDownloadManagerDb(singleWriterSourceDbPath, {
      incremental: true, includePosts: true, skipSummary: true
    }).hasMore) {}
    const observedSync = createDownloadManagerSyncService({
      sourceDbPath: singleWriterSourceDbPath,
      intervalMs: 60_000,
      dbPath: singleWriterTargetDbPath,
      ffmpegPath: "ffmpeg",
      roots: [singleWriterRoot],
      onCatalogChanged: () => {
        catalogChangeCalls += 1;
      },
      onItemsImported: () => {
        itemImportCalls += 1;
      }
    });
    try {
      const noOpSync = await observedSync.sync({ force: true });
      assert.equal(noOpSync?.profilesSeen, 0, "an acknowledged journal must not read unchanged profiles");
      assert.equal(noOpSync?.profilesChanged, 0);
      assert.equal(noOpSync?.membershipsChanged, 0);
      assert.equal(noOpSync?.catalogChanges, 0);
      assert.equal(noOpSync?.catalogChanged, false);
      assert.equal(catalogChangeCalls, 0, "a forced no-op sync must not reset the catalog worker");
      assert.equal(itemImportCalls, 0);

      const changedProfileDb = new DatabaseSync(singleWriterSourceDbPath);
      changedProfileDb.prepare(`
        UPDATE profiles
        SET nickname = '刷新后的单写作者',
            profile_collected_at = '2026-07-17T12:00:00+08:00',
            updated_at = '2026-07-17T12:00:00+08:00',
            account_status = 'banned',
            account_status_reason = '测试封禁',
            account_status_detected_at = '2026-07-17T12:05:00+08:00'
        WHERE id = 1
      `).run();
      changedProfileDb.close();

      const changedProfileSync = await observedSync.sync({ force: true });
      assert.equal(changedProfileSync?.profilesSeen, 1);
      assert.ok(changedProfileSync?.profilesChanged > 0);
      assert.equal(changedProfileSync?.membershipsChanged, 0);
      assert.equal(changedProfileSync?.catalogChanged, true);
      assert.equal(catalogChangeCalls, 1, "nickname and account-state changes must reset the catalog exactly once");
      assert.equal(itemImportCalls, 0, "profile-only changes must not be reported as imported videos");

      const repeatedProfileSync = await observedSync.sync({ force: true });
      assert.equal(repeatedProfileSync?.profilesChanged, 0);
      assert.equal(repeatedProfileSync?.catalogChanged, false);
      assert.equal(catalogChangeCalls, 1, "repeating the same profile state must not reset the catalog again");

      const membershipOnlyDb = new DatabaseSync(singleWriterSourceDbPath);
      membershipOnlyDb.prepare(`
        INSERT INTO profiles (
          id, tab, sec_uid, url, nickname, profile_collected_at, updated_at
        ) VALUES (
          2, 'post', 'single-writer-author', '', '刷新后的单写作者',
          '2026-07-15T12:00:00+08:00', '2026-07-15T12:00:00+08:00'
        )
      `).run();
      membershipOnlyDb.prepare(`
        INSERT INTO links (id, profile_id, aweme_id, status, kind, media_type)
        VALUES (2, 2, 'single-writer-video', 'pending', 'video', 'video')
      `).run();
      membershipOnlyDb.close();

      const membershipOnlySync = await observedSync.sync({ force: true });
      assert.equal(membershipOnlySync?.incrementalRows, 0, "a pending membership must not masquerade as a downloaded video update");
      assert.equal(membershipOnlySync?.profilesChanged, 0);
      assert.ok(membershipOnlySync?.membershipsChanged > 0);
      assert.equal(membershipOnlySync?.catalogChanged, true);
      assert.equal(catalogChangeCalls, 2, "membership-only changes must still reset the catalog exactly once");
      assert.equal(itemImportCalls, 0);
    } finally {
      await observedSync.stop();
    }
  } finally {
    singleWriterStore.close();
  }

  advisories.flush();
  console.log("short-video-store: ok");
} finally {
  explicitStore?.close();
  store?.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
