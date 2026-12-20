import assert from "node:assert/strict";
import { createImageGalleryDbService } from "../src/modules/content-index/server/image-gallery-db-service.js";
import { DatabaseSync } from "node:sqlite";
import { ensureGalleryMetadataClocks } from "../lib/gallery-metadata-revision.js";
import { performance } from "node:perf_hooks";
import { createImageLibraryService } from "../src/modules/content-index/server/image-library-service.js";
import { createGalleryMetadataService } from "../src/modules/media/server/gallery-metadata-service.js";

const index = createProductionShapeIndex();

verifyPreparedPhotoFacetCache();
await verifyPhotoPeopleSearchWork();
await verifyTvNormalizationWork();
await verifyMetadataConnectionRecovery();

const optimizedService = createService(createImageLibraryService, index);
const summaryCold = measure(() => optimizedService.summaryPayload({ includeCache: false }));
const summaryWarm = measure(() => optimizedService.summaryPayload({ includeCache: false }));
const albumsCold = measure(() => optimizedService.itemsPayload(request({ mode: "photo", photoView: "albums", limit: "48" })));
const albumsWarm = measure(() => optimizedService.itemsPayload(request({ mode: "photo", photoView: "albums", limit: "48" })));

assert(summaryWarm.elapsedMs <= summaryCold.elapsedMs, "warm summary must reuse the static index projection");
assert(albumsWarm.elapsedMs < albumsCold.elapsedMs, "warm default albums must reuse their prepared sort");

console.log(
  `image-library-performance: 50k-photo/18k-media diagnostic sample, summary cold=${summaryCold.elapsedMs.toFixed(1)}ms warm=${summaryWarm.elapsedMs.toFixed(1)}ms, albums cold=${albumsCold.elapsedMs.toFixed(1)}ms warm=${albumsWarm.elapsedMs.toFixed(1)}ms`
);
console.log("image-library-performance: ok");

async function verifyTvNormalizationWork() {
  const db = createImageGalleryDbService({ dbPath: ":memory:", ensureDataDir() {} }).getDb();
  try {
    let sql = { bulk: 0, point: 0 }, publicTvCalls = 0;
    const connection = { prepare(query) {
      const statement = db.prepare(query);
      return {
        get(...args) {
          if (/^SELECT \* FROM (?:tv_series_metadata|movie_metadata) WHERE /u.test(query)) sql.point++;
          return statement.get(...args);
        },
        all(...args) {
          if (/^SELECT .+ FROM "(?:tv_series_metadata|movie_metadata)"$/u.test(query)) sql.bulk++;
          return statement.all(...args);
        }
      };
    } };
    const metadata = createGalleryMetadataService({
      createId: (prefix, value) => prefix + "_" + Buffer.from(value).toString("base64url"),
      getImageGalleryDb: () => connection, notFound: () => assert.fail("list checks must never read a cover")
    });
    const publicTv = metadata.publicTvSeries;
    metadata.publicTvSeries = row => { publicTvCalls++; return publicTv(row); };
    const insert = db.prepare("INSERT OR REPLACE INTO tv_series_metadata(series_key,category,series_name,douban_id,douban_title,status,updated_at,year,rating,info_json) VALUES(?,?,?,?,?,?,?,?,?,?)");
    let privateIndex, revision = 0;
    const create = () => createImageLibraryService({
      cachePreparedQueries: true,
      clampInteger: (value, fallback, min, max) => { const n = Number.parseInt(value, 10); return Math.min(max, Math.max(min, Number.isFinite(n) ? n : fallback)); },
      galleryMediaRootStatuses: () => [], getImageLibraryIndex: () => privateIndex, getImageLibraryRevision: () => revision,
      imageReaderCacheStatus: () => ({}), mangaService: { cacheDirs: () => [], publicSummary: value => value, rootStatus: () => ({ root: "", exists: false }) }, maxItemLimit: 100,
      metadataService: metadata, photoCollectionRootValue: "synthetic", photoSetRootStatuses: () => [], photoSetService: { coverUrl: () => "" }
    });
    const makeIndex = (count = 10000, seriesCount = 200) => {
      db.exec("DELETE FROM tv_series_metadata");
      const rows = Array.from({ length: count }, (_, n) => {
        const series = n % seriesCount, category = "分类 " + series % 5, name = "Synthetic Show " + series + " S01E01";
        return { id: "tv-" + n, type: "media", mediaKind: "tv", title: "Episode " + n, seriesName: name, personName: name, subCategory: name,
          category, rootLabel: "synthetic", sourceRoot: "synthetic-root", relativePath: "s" + series + "/e" + n + ".mkv",
          size: n + 1, updatedAt: "2026-10-04", playable: n % 2 === 0 };
      });
      for (let series = 0; series < seriesCount; series++) {
        const category = "分类 " + series % 5, name = "Synthetic Show " + series + " S01E01";
        insert.run(metadata.tvSeriesKey(category, name), category, name, String(1000000 + series), "Synthetic Metadata " + series,
          "ok", "synthetic", "2026", 8.1, '{"集数":"50"}');
      }
      return { scannedAt: "synthetic", photoSets: [], mediaItems: rows };
    };
    privateIndex = makeIndex();
    const current = create();
    function read(params = {}) {
      const url = request({ mode: "tv", limit: "48", ...params });
      return current.itemsPayload(url, { refresh: true });
    }
    const unchanged = structuredClone(privateIndex);
    read();
    assert.deepEqual(sql, { bulk: 1, point: 0 });
    assert.equal(publicTvCalls, 200);
    assert.deepEqual(privateIndex, unchanged, "request-local string derivation must not mutate the source catalog");
    // A base64 source key can be equal for different category/name tuples.
    // These rows share the actual memoized TV DTO but must derive distinct keys.
    const shared = [
      { id: "shared-a", mediaKind: "tv", category: "x|Shared S01E01", seriesName: "Shared S02E01", title: "A", size: 1 },
      { id: "shared-b", mediaKind: "tv", category: "x", seriesName: "Shared S01E01|Shared S02E01", title: "B", size: 2 }
    ];
    const sharedKey = metadata.tvSeriesKey(shared[0].category, shared[0].seriesName);
    assert.equal(sharedKey, metadata.tvSeriesKey(shared[1].category, shared[1].seriesName));
    insert.run(sharedKey, "x", "Shared", "7654321", "One metadata object", "ok", "v", "2026", 8, "{}");
    privateIndex = { ...privateIndex, mediaItems: shared }; revision++;
    publicTvCalls = 0;
    const sharedResponse = read();
    assert.equal(publicTvCalls, 1, "shared source TV metadata is published only once");
    assert.equal(sharedResponse.total, 2); assert.notEqual(sharedResponse.items[0].seriesKey, sharedResponse.items[1].seriesKey);
    const cross = [
      { id: "cross-a", mediaKind: "tv", category: "a", seriesName: "Shared S01E01", title: "A", size: 5, rootLabel: "A", playable: true },
      { id: "cross-b", mediaKind: "tv", category: "b", seriesName: "Shared S01E02", title: "B", size: 7, rootLabel: "B", playable: true }
    ];
    for (const row of cross) insert.run(metadata.tvSeriesKey(row.category, row.seriesName), row.category, row.seriesName, "1234567", "Shared Metadata", "ok", "v", "2026", 8, "{}");
    privateIndex = { ...privateIndex, mediaItems: cross }; revision++;
    const categoryB = read({ category: "b" }), allCategories = read();
    assert.equal(categoryB.total, 1); assert.equal(categoryB.items[0].size, 7); assert.equal(categoryB.items[0].firstEpisodeId, "cross-b");
    assert.equal(allCategories.total, 1); assert.equal(allCategories.items[0].size, 12); assert.equal(allCategories.items[0].category, "a");

    const held = new Error("private TV conversion error");
    const normalize = String.prototype.normalize;
    privateIndex = { ...privateIndex, mediaItems: [{ id: "bad-title", mediaKind: "tv", category: "errors", seriesName: "Bad S01E01", title: "Bad" }] }; revision++;
    insert.run(metadata.tvSeriesKey("errors", "Bad S01E01"), "errors", "Bad S01E01", "12345678", "Normalize error", "ok", "v", "2026", 8, "{}");
    for (const failingString of ["Normalize error", "Bad"]) {
      const owner = create();
      String.prototype.normalize = function(...args) { if (String(this) === failingString) throw held; return normalize.apply(this, args); };
      try { assert.throws(() => owner.itemsPayload(request({ mode: "tv" })), error => error === held); }
      finally { String.prototype.normalize = normalize; }
      assert.equal(owner.itemsPayload(request({ mode: "tv" })).items[0].title, "Normalize error", "failed pure normalization must not admit a result");
    }
  } finally { db.close(); }
}

async function verifyPhotoPeopleSearchWork() {
  const distinctPeople = 96;
  let snapshot = {
    scannedAt: "initial",
    photoSets: index.photoSets.slice(0, distinctPeople * 3).map((item, i) => ({
      ...item, personName: `人物 Ａ-${10 + i % distinctPeople} Fóó`
    }))
  };
  const current = createService(createImageLibraryService, () => snapshot);
  const read = options => current.itemsPayload(request({ mode: "photo", photoView: "people", limit: "6", ...options }));
  const first = read({ q: "人物 FÓÓ" });
  assert.equal(first.total, distinctPeople);
  assert.equal(read({ q: "不存在" }).total, 0);
  snapshot = { ...snapshot, scannedAt: "updated", photoSets: snapshot.photoSets.map((item, i) =>
    i % distinctPeople === 0 ? { ...item, personName: "人物 Ａ-UPDATED Fóó" } : item) };
  const latest = read({ q: "updated" });
  assert.equal(latest.items[0]?.name, "人物 Ａ-UPDATED Fóó");
  assert.notEqual(latest.listRevision, first.listRevision);
}

function verifyPreparedPhotoFacetCache() {
  const current = createService(createImageLibraryService, createSortCacheIndex("first"));
  for (let index = 0; index < 1000; index += 1) {
    const result = current.itemsPayload(request({ mode: "photo", category: `Missing category ${index}`, limit: "24" }));
    assert.equal(result.total, 0);
    assert.deepStrictEqual(result.facets.subCategories, []);
  }
}

function createSortCacheIndex(label) {
  return {
    scannedAt: `2026-08-11T00:00:0${label === "first" ? 1 : 2}.000Z`,
    photoSets: Array.from({ length: 64 }, (_, index) => ({
      id: `${label}-sort-${index}`,
      title: `2026.07.01 VOL.${index + 1} 缓存作品 ${String(63 - index).padStart(2, "0")}`,
      category: `分类 ${index % 4}`,
      subCategory: `文件夹 ${index % 8}`,
      personName: `人物 ${index % 16}`,
      relativePath: `合集 ${index % 6}/album-${index}.zip`,
      sourceRoot: "T:\\[套图]",
      rootLabel: "[套图]",
      size: (index + 1) * 100,
      rating: index % 5,
      year: String(2000 + index % 20),
      updatedAt: new Date(Date.UTC(2026, 6, 1, 0, 0, label === "first" ? index : index + 1000)).toISOString()
    })),
    mediaItems: []
  };
}

function createProductionShapeIndex() {
  const photoSets = Array.from({ length: 50000 }, (_, index) => {
    const month = String(index % 12 + 1).padStart(2, "0");
    const day = String(index % 28 + 1).padStart(2, "0");
    const person = index % 18000;
    return {
      id: `photo-${index}`,
      title: `[分类 ${index % 4}]2026.${month}.${day} VOL.${index + 1} ${index % 500 === 0 ? "特别作品" : "普通作品"} 人物 ${person}`,
      category: `分类 ${index % 4}`,
      subCategory: `文件夹 ${index % 20}`,
      personName: `人物 ${person}`,
      relativePath: `合集 ${index % 250}/文件夹 ${index % 20}/album-${index}.zip`,
      sourceRoot: "T:\\[套图]",
      rootLabel: "[套图]",
      size: index + 1,
      imageCount: index % 30,
      updatedAt: new Date(Date.UTC(2026, 6, 1, 0, 0, index)).toISOString()
    };
  });
  const mediaItems = Array.from({ length: 18000 }, (_, index) => ({
    id: `media-${index}`,
    mediaKind: ["movie", "tv", "western"][index % 3],
    title: `媒体 ${index}`,
    category: `类别 ${index % 30}`,
    personName: `演员 ${index % 3000}`,
    seriesName: `剧集 ${index % 800}`,
    rootLabel: "媒体",
    size: index + 1,
    updatedAt: "2026-07-01T00:00:00.000Z",
    playable: true
  }));
  return { scannedAt: "2026-08-11T00:00:00.000Z", photoSets, mediaItems };
}

function createService(factory, index) {
  const getIndex = typeof index === "function" ? index : () => index;
  return factory({
    clampInteger(value, fallback, min, max) {
      const parsed = Number.parseInt(String(value ?? ""), 10);
      return Math.min(max, Math.max(min, Number.isFinite(parsed) ? parsed : fallback));
    },
    galleryMediaRootStatuses: () => [],
    getImageLibraryIndex: getIndex,
    imageReaderCacheStatus: () => ({ root: "", exists: true, maxBytes: 0, currentBytes: 0, overBytes: 0, fileCount: 0, cleanupIntervalMs: 0 }),
    mangaService: {
      cacheDirs: () => [],
      publicSummary: (value) => value,
      rootStatus: () => ({ root: "", exists: false })
    },
    maxItemLimit: 12000,
    metadataService: {
      movieRowsMap: () => new Map(),
      publicMovie: (value) => value,
      publicTvSeries: (value) => value,
      movieRow: () => null,
      tvSeriesKey: (category, seriesName) => `${category}|${seriesName}`,
      tvSeriesRow: () => null,
      tvSeriesRowsMap: () => new Map()
    },
    photoCollectionRootValue: "__fanhao_photo_collection_root__",
    photoSetRootStatuses: () => [],
    photoSetService: { coverUrl: (id) => `/cover/${id}` }
  });
}

function measure(run) {
  const startedAt = performance.now();
  const value = run();
  return { elapsedMs: performance.now() - startedAt, value };
}

function request(params) {
  const value = new URL("http://localhost/api/image-library/items");
  for (const [key, item] of Object.entries(params)) value.searchParams.set(key, item);
  return value;
}

async function verifyMetadataConnectionRecovery() {
  const schema = createImageGalleryDbService({ dbPath: ":memory:", ensureDataDir() {} });
  const tables = schema.getDb().prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name IN ('movie_metadata', 'tv_series_metadata')").all();
  schema.close();
  const owners = [], warnings = [], originalWarn = console.warn;
  let oracles = 0;
  console.warn = (...args) => warnings.push(args);
  const freshDb = () => { const db = new DatabaseSync(":memory:"); owners.push(db); return db; };
  const total = 1000;
  const privateIndex = { scannedAt: "synthetic", photoSets: [], mediaItems: [
    ...Array.from({ length: total }, (_, index) => ({ id: `M${index}`, mediaKind: "movie", title: `Local ${index}`, category: "fixture", size: index + 1, updatedAt: "2026-01-01" })),
    ...Array.from({ length: 6 }, (_, index) => ({ id: `T${index}`, mediaKind: "tv", title: `Show ${Math.floor(index / 3)} 第 ${index % 3 + 1} 集`, seriesName: `Show ${Math.floor(index / 3)}`, category: "fixture", size: index + 1, updatedAt: "2026-01-01" }))
  ] };
  function seed(db, prefix) {
    for (const { sql } of tables) db.exec(sql);
    ensureGalleryMetadataClocks(db);
    const jsonColumns = ["aka_json", "rating_better_than_json", "directors_json", "writers_json", "genres_json", "actors_json", "countries_json", "languages_json", "release_dates_json", "durations_json"];
    const values = { status: "ok", category: "fixture", original_title: "Original", official_site: "https://synthetic.invalid/official",
      year: "2026", rating_count: 25, rating_stars_json: '{"5":25}', info_json: '{"来源":"synthetic"}',
      cover_blob: Buffer.from([7, 8]), cover_mime: "image/png", cover_bytes: 2, fetched_at: "same", updated_at: "same",
      detail_source: "synthetic", pubdate: "2026-01-01", imdb_id: "synthetic", summary: "Synthetic description" };
    for (const column of jsonColumns) values[column] = '["synthetic"]';
    const insert = (table, key) => {
      const columns = [key, table === "movie_metadata" ? "movie_title" : "series_name", "douban_title", "rating", "json_ld_json", ...Object.keys(values)];
      const statement = db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`);
      return (id, title, rating, jsonLd) => statement.run(id, title, title, rating, jsonLd, ...Object.values(values));
    };
    const movie = insert("movie_metadata", "media_id"), tv = insert("tv_series_metadata", "series_key");
    db.exec("BEGIN");
    try {
      for (let index = 0; index < total; index++) movie(`M${index}`, `${prefix} ${index}`, 10 - index % 10, '{"@type":"Movie"}');
      for (let index = 0; index < 2; index++) tv(`fixture|Show ${index}`, `${prefix} TV ${index}`, 9 - index, '{"@type":"TVSeries"}');
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function createLibrary(metadata) {
    return createImageLibraryService({ cachePreparedQueries: true, maxItemLimit: total, getImageLibraryIndex: () => privateIndex,
      getImageLibraryRevision: () => "same", metadataService: metadata, mangaService: {}, photoSetService: {},
      clampInteger: (value, fallback, min, max) => Math.max(min, Math.min(max, value === null ? fallback : Number(value))) });
  }
  function fixture() {
    const state = { db: freshDb() }, metrics = { publications: 0, bulkCalls: 0 };
    const metadata = createGalleryMetadataService({ getImageGalleryDb: () => state.db, createId: (_prefix, key) => key });
    const publicMovie = metadata.publicMovie, movieRowsMap = metadata.movieRowsMap;
    metadata.publicMovie = row => { metrics.publications++; return publicMovie(row); };
    metadata.movieRowsMap = () => { metrics.bulkCalls++; return movieRowsMap(); };
    const library = createLibrary(metadata);
    return { state, metadata, metrics, library, read: (mode = "movie", offset = 0) => library.itemsPayload(request({ mode, sort: "rating", limit: "24", offset: String(offset) })) };
  }
  function comparable(response) { const { listRevision, ...value } = response; return value; }
  function compare(fixture, mode = "movie", offset = 0) {
    const freshMetadata = createGalleryMetadataService({ getImageGalleryDb: () => fixture.state.db, createId: (_prefix, key) => key });
    const freshLibrary = createLibrary(freshMetadata);
    const actual = fixture.read(mode, offset);
    const expected = freshLibrary.itemsPayload(request({ mode, sort: "rating", limit: "24", offset: String(offset) }));
    assert.deepEqual(comparable(actual), comparable(expected), "the complete reopened list response must match a fresh native owner");
    assert.equal(JSON.stringify(comparable(actual)), JSON.stringify(comparable(expected)), "all serialized fields except the private revision realm must match");
    for (const [method, args] of [["movieRowsMap", []], ["tvSeriesRowsMap", []], ["tvSeriesRowsMap", [{ forPublication: true }]]]) {
      const rows = [...fixture.metadata[method](...args)], wanted = [...freshMetadata[method](...args)];
      assert.deepEqual(rows, wanted, "complete movie/TV metadata rows retain their projection contract");
      assert.equal(JSON.stringify(rows), JSON.stringify(wanted));
    }
    oracles++;
    return actual;
  }
  try {
    const current = fixture();
    seed(current.state.db, "Before"); current.metadata.tvSeriesRowsMap(); current.metadata.tvSeriesRowsMap({ forPublication: true });
    current.read("movie"); current.read("tv");
    const beforeRevision = current.metadata.listRevision("movie");
    current.state.db.close(); current.state.db.open(); seed(current.state.db, "Reopened");
    assert.equal(current.metadata.movieRowsMap().size, total, "finalized bulk statements must recover on the reopened native DB");
    const recovered = compare(current);
    assert.equal(recovered.items[0].movieMetadata.title, "Reopened 0", "a reopened owner must restore movie metadata");
    assert.notEqual(current.metadata.listRevision("movie"), beforeRevision, "reopening advances the native connection identity even if SQLite counters match");
    for (const mode of ["tv", "media"]) compare(current, mode);
    for (const offset of [24, 48, 96]) {
      assert.equal(compare(current, "movie", offset).listRevision, recovered.listRevision, "successful reopened pagination has a stable revision");
    }
    current.read();
    Object.assign(current.metrics, { publications: 0, bulkCalls: 0 });
    for (let round = 0; round < 31; round++) current.read("movie", round * 24);
    const afterProbe = current.read();
    assert.equal(current.read().listRevision, afterProbe.listRevision);
    assert.equal(current.metrics.publications, 0, "warm reopened pages must retain their successful query snapshot");
    assert.equal(current.metrics.bulkCalls, 0);
    current.state.db.prepare("UPDATE movie_metadata SET douban_title='Updated movie' WHERE media_id='M0'").run();
    compare(current);
    assert.equal(current.library.itemsPayload(request({ mode: "movie", q: "Updated movie" })).items[0].movieMetadata.title, "Updated movie");
    current.state.db.prepare("UPDATE tv_series_metadata SET douban_title='Updated TV' WHERE series_key='fixture|Show 0'").run();
    compare(current, "tv");
    current.state.db.exec("ALTER TABLE movie_metadata ADD COLUMN fixture_added TEXT DEFAULT 'added'");
    compare(current); assert.equal(current.metadata.movieRowsMap().get("M0").fixture_added, "added");
    const replacement = freshDb(); seed(replacement, "New owner"); current.state.db = replacement;
    assert.equal(compare(current).items[0].movieMetadata.title, "New owner 0"); compare(current, "tv");
    current.state.db.exec("DELETE FROM movie_metadata; DELETE FROM tv_series_metadata");
    compare(current); compare(current, "tv");
    assert.equal(current.metadata.movieRowsMap().size, 0); assert.equal(current.metadata.tvSeriesRowsMap().size, 0);
    const emptyRevision = current.metadata.listRevision(); assert.equal(current.metadata.listRevision(), emptyRevision);
    current.state.db.close();
    const closedRevision = current.metadata.listRevision(); assert.notEqual(current.metadata.listRevision(), closedRevision);
    assert.equal(current.metadata.movieRowsMap().size, 0); assert.equal(current.metadata.tvSeriesRowsMap().size, 0);
    current.state.db.open(); seed(current.state.db, "Second reopen"); compare(current); compare(current, "tv");
    const tvFirst = fixture();
    seed(tvFirst.state.db, "Before TV");
    tvFirst.metadata.tvSeriesRowsMap(); tvFirst.metadata.tvSeriesRowsMap({ forPublication: true });
    const oldTvRevision = tvFirst.metadata.listRevision("tv");
    tvFirst.state.db.close(); tvFirst.state.db.open(); seed(tvFirst.state.db, "Reopened TV");
    compare(tvFirst, "tv");
    assert.notEqual(tvFirst.metadata.listRevision("tv"), oldTvRevision, "TV-first reads also recover their finalized schema/revision statements");
    // Controlled native/facade/proxy faults prove both retry boundaries and
    // propagation of the second failure without introducing an infinite loop.
    for (const kind of ["ordinary", "native-finalized", "facade-finalized", "proxy-finalized", "closed-finalized"]) {
      const db = freshDb(); let prepareCalls = 0;
      const fault = Object.assign(new Error(`controlled ${kind}`), { code: kind === "ordinary" ? "ERR_SQLITE_ERROR" : "ERR_INVALID_STATE" });
      db.prepare = () => { prepareCalls++; throw fault; };
      if (kind === "closed-finalized") db.close();
      const connection = kind === "facade-finalized" ? { isOpen: true, prepare: db.prepare }
        : kind === "proxy-finalized" ? new Proxy(db, { get(target, key) { return Reflect.get(target, key, target); } }) : db;
      const metadata = createGalleryMetadataService({ getImageGalleryDb: () => connection });
      assert.equal(metadata.movieRowsMap().size, 0);
      assert.equal(prepareCalls, kind === "native-finalized" ? 2 : 1, `${kind}: bulk recovery retries at most once and only for an open native DB`);
      prepareCalls = 0;
      const failedRevision = metadata.listRevision(); assert.equal(JSON.parse(failedRevision)[1], "unavailable");
      assert.equal(prepareCalls, kind === "native-finalized" ? 2 : 1, `${kind}: revision recovery follows the same bounded native rule`);
    }
    console.log(JSON.stringify({ check: "gallery-native-reopen-contract", completeResponseOracles: oracles, nativeReopen: true,
      ownerChange: true, movieAndTvRawAndPublicationRows: true, emptyResults: true, liveWritesAndSchema: true, closedFallback: true,
      ordinaryAndFacadeAndProxyFallback: true, boundedRetry: true }));
  } finally {
    console.warn = originalWarn;
    for (const db of owners) if (db.isOpen) db.close();
  }
}
