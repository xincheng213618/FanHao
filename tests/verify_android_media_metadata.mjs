import assert from "node:assert/strict";
import { movieMetadataHasSeriesConflict, normalizeMediaMetadataItem, normalizeMediaMetadataPayload } from "../android-client/www/platform/content-index/channel-views.js";
const ORIGIN = "https://synthetic.invalid";
const ID = "gf_synthetic movie/3#%";
const LOCAL_TITLE = "唐顿庄园3 Downton Abbey The Grand Finale";
const BAD_TITLE = "唐顿庄园 第一季";
const plain = value => JSON.parse(JSON.stringify(value));
function conflictItem({ detail = false } = {}) {
  return { id: ID, type: detail ? "media" : "movie", mediaKind: "movie", title: detail ? LOCAL_TITLE : `${BAD_TITLE} (2010)`, category: "本地电影目录",
    ext: "mkv", size: 2048, updatedAt: "2026-08-01T00:00:00Z", exists: true,
    streamUrl: `/media/gallery-video/${encodeURIComponent(ID)}`, coverUrl: `/media/movie-cover/${encodeURIComponent(ID)}`,
    year: "2010", rating: 9.4, ratingCount: 700, genres: ["剧情"], progress: { position: 73, duration: 7200 },
    movieMetadata: { mediaId: ID, movieTitle: LOCAL_TITLE, title: BAD_TITLE, year: "2010", rating: 9.4, genres: ["剧情"],
      seasonCount: null, episodeCount: null, episodeDuration: "", info: { 首播: "2010-09-26(英国)", 季数: "1", 集数: "7", 单集片长: "50分钟" } }
  };
}
function validMovie() {
  const item = conflictItem(); item.title = "合成电影 (2025)"; item.year = "2025"; item.rating = 7.6; item.genres = ["科幻"];
  item.movieMetadata = { movieTitle: "合成电影", title: "合成电影", year: "2025", rating: 7.6, genres: ["科幻"], info: { 上映日期: "2025", 片长: "123分钟" } };
  return item;
}
const tests = [], test = (name, run) => tests.push({ name, run });
test("info-only legacy movie/series conflict is recognized despite null structured fields", () => {
  const original = conflictItem(), before = structuredClone(original);
  assert.equal(movieMetadataHasSeriesConflict(original.movieMetadata), true);
  const result = normalizeMediaMetadataItem(original);
  assert.equal(result.title, LOCAL_TITLE); assert.equal(result.movieMetadata, null); assert.equal(result.rating, null); assert.equal(result.ratingCount, null); assert.equal(result.year, ""); assert.deepEqual(plain(result.genres), []);
  assert.equal(new URL(result.coverUrl, ORIGIN).pathname, `/media/gallery-media-cover/${encodeURIComponent(ID)}`);
  for (const key of ["id", "type", "mediaKind", "streamUrl", "progress"]) assert.deepEqual(plain(result[key]), plain(original[key]));
  assert.notEqual(result, original); assert.deepEqual(original, before, "Guard must not mutate a cached/source object");
});
test("movie title/year alone never establish a series conflict or reclassify the item", () => {
  const item = validMovie(); item.title = "第一季的电影 2010"; item.movieMetadata.title = "第一季的电影"; item.movieMetadata.year = "2010";
  item.movieMetadata.info = { 上映日期: "2010", 片长: "123分钟" };
  assert.equal(movieMetadataHasSeriesConflict(item.movieMetadata), false);
  const next = normalizeMediaMetadataItem(item); assert(next.movieMetadata); assert.equal(next.type, "movie"); assert.equal(next.mediaKind, "movie");
  assert.equal(next.metadataWarning, undefined);
});
test("structured and literal-info evidence is sufficient independently", () => {
  for (const fields of [{ seasonCount: 1 }, { episodeCount: 7 }, { episodeDuration: "50分钟" },
    { info: { 季数: "1" } }, { info: { 集数: "7 集" } }, { info: { 单集片长: "50分钟" } },
    { subjectType: "TVSeries" }, { "@type": ["Movie", "https://schema.org/TVSeason"] }, { episodeDuration: "PT50M" }]) {
    assert.equal(movieMetadataHasSeriesConflict({ movieTitle: LOCAL_TITLE, ...fields }), true, JSON.stringify(fields));
  }
});
test("non-evidence and malformed metadata do not reject a movie", () => {
  for (const metadata of [null, false, [], "first season", {}, { title: BAD_TITLE, year: "2010" }, { info: { 首播: "2010" } },
    { seasonCount: 0, episodeCount: -1, episodeDuration: "未知" }, { seasonCount: true, episodeCount: "N/A" },
    { episodeCount: Infinity }, { episodeDuration: "00:00" }, { subjectType: "Movie", info: { 片长: "120分钟" } }]) {
    assert.equal(movieMetadataHasSeriesConflict(metadata), false, JSON.stringify(metadata));
  }
});
test("payload guard is pure, idempotent and limited to movie-bearing list items", () => {
  const valid = validMovie(), bad = conflictItem(), tv = { ...conflictItem(), id: "gt-synthetic", type: "tv", mediaKind: "tv" };
  const payload = { mode: "media", total: 3, items: [bad, valid, tv] }, before = structuredClone(payload), next = normalizeMediaMetadataPayload(payload);
  assert.notEqual(next, payload); assert.equal(next.total, 3); assert.equal(next.items[0].movieMetadata, null);
  assert.deepEqual(plain(next.items[1]), valid); assert.deepEqual(plain(next.items[2]), tv); assert.deepEqual(payload, before);
  assert.deepEqual(plain(normalizeMediaMetadataPayload(next)), plain(next), "Already-corrected cache does not resurrect metadata");
  assert.equal(normalizeMediaMetadataPayload(payload, "tv"), payload);
});
test("Western photo and manga data are not normalized as movies", () => {
  for (const mode of ["western", "photo", "manga"]) {
    const item = { ...conflictItem(), type: mode, mediaKind: mode }; assert.equal(normalizeMediaMetadataItem(item, "movie"), item);
  }
});
test("count and duration formatting accepts bounded equivalents and rejects malformed or overflowing values", () => {
  for (const metadata of [{ info: { 集数: "共 7 集" } }, { seasonCount: "1.0" }, { episodeCount: "7.00 episodes" },
    { episodeDuration: "约 50分钟" }, { info: { 单集片长: "50秒钟" } }, { episodeDuration: "00:50:00" }]) {
    assert.equal(movieMetadataHasSeriesConflict(metadata), true, JSON.stringify(metadata));
  }
  for (const metadata of [{ episodeCount: "7.5集" }, { seasonCount: "9".repeat(400) }, { episodeDuration: `${"9".repeat(400)}分钟` },
    { episodeDuration: `PT${"9".repeat(400)}M` }, { episodeDuration: "01:99:00" }, { episodeDuration: "01:20:99" }]) {
    assert.equal(movieMetadataHasSeriesConflict(metadata), false, "Non-finite or malformed evidence must not re-label a movie");
  }
});

let passed = 0, failed = 0;
for (const item of tests) { try { await item.run(); passed++; console.log(`PASS ${item.name}`); } catch (error) { failed++; console.error(`FAIL ${item.name}\n${error.stack}`); } }
console.log(`Media metadata: ${passed}/${tests.length} scenarios passed.`);
process.exitCode = failed ? 1 : 0;
