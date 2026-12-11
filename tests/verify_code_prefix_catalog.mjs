import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { createCodePrefixService } from "../src/modules/fanhao/server/catalog/code-prefix-service.js";
import { routeCatalogApi } from "../src/modules/fanhao/server/catalog/routes.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { createStudioService } from "../src/modules/fanhao/server/catalog/studio-service.js";
import { createWorkClassificationService } from "../src/modules/fanhao/server/works/work-classification-service.js";
import { createWorkFilterService } from "../src/modules/fanhao/server/works/work-filter-service.js";
import { createMissingCodeSearchService } from "../src/modules/fanhao/server/works/missing-code-search-service.js";
import { createWorkPresenterService } from "../src/modules/fanhao/server/works/presenter-service.js";
import {
  codePrefixMatches,
  normalizeRequestedCodePrefix,
  workCodePrefix
} from "../src/modules/fanhao/server/works/work-code-prefix.js";

for (const [value, expected] of [
  ["IPX-735", "IPX"],
  ["FC2-PPV-3253595", "FC2-PPV"],
  ["FC2-1064996", "FC2"],
  ["300MIUM-123", "300MIUM"],
  ["[A].START-585 标题", "START"],
  ["IPX123", "IPX"]
]) {
  assert.equal(workCodePrefix(value), expected, `prefix parser should normalize ${value}`);
}
assert.equal(normalizeRequestedCodePrefix("fc2_ppv"), "FC2-PPV");
assert.equal(codePrefixMatches({ infoSummary: { code: "FC2-PPV-123" } }, "FC2", true), true);
assert.equal(codePrefixMatches({ infoSummary: { code: "IPXVR-123" } }, "IPX", false), false);

const localWorks = [
  localWork("1", "IPX-001"),
  localWork("2", "IPX-002"),
  localWork("3", "SONE-001"),
  localWork("4", "FC2-PPV-100001"),
  localWork("5", "300MIUM-123")
];
const makerRows = [
  { work_id: "1", maker_id: "10", maker_name: "IDEA POCKET" },
  { work_id: "2", maker_id: "10", maker_name: "IDEA POCKET" },
  { work_id: "3", maker_id: "11", maker_name: "S1 NO.1 STYLE" }
];
const missingByPrefix = {
  IPX: [
    missingWork("101", "IPX-003"),
    missingWork("102", "IPXVR-001")
  ],
  FC2: [missingWork("103", "FC2-PPV-100002")]
};
const lookupMissingReads = [];

let sortCalls = 0;
let catalogStamp = "makers-v1";
let metadataStamp = "metadata-v1";
let ownerStamp = "account:alice:1";
let visibilityStamp = "visibility-v1";
let favoriteId = "1";
const hydratedPages = [];
const service = createCodePrefixService({
  clampInteger(value, fallback, min, max) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.floor(number))) : fallback;
  },
  dedupeWorksForDisplay(works) {
    return [...new Map(works.map((work) => [String(work.id), work])).values()];
  },
  defaultWorkLimit: 48,
  fastMissingCodeSearch(prefix, options) {
    if (prefix === "IPX-003") {
      assert.equal(options?.exact, true);
      return [missingWork("104", "IPX-0034"), missingWork("101", "IPX-003")];
    }
    if (prefix === "FC2-100002") {
      assert.equal(options?.exact, true);
      return [missingWork("103", "FC2-100002")];
    }
    if (prefix === "300MIUM-124") return [{ ...missingWork("105", "MIUM-124"), indexedCode: "300MIUM-124" }];
    if (/\d/.test(prefix)) lookupMissingReads.push(prefix);
    return missingByPrefix[prefix] || [];
  },
  filterWorkList(works, filter) {
    if (filter === "favorite") return works.filter((work) => work.id === favoriteId);
    if (filter === "localOnly") return works.filter((work) => !work.missingLocal);
    if (filter === "missingLocal") return works.filter((work) => work.missingLocal);
    return works;
  },
  getCoreDb() {
    return { prepare: () => ({ all: () => makerRows }) };
  },
  getLibrary() {
    return {
      scannedAt: "test",
      worksById: new Map(localWorks.map((work) => [work.id, work]))
    };
  },
  getStamp: () => catalogStamp,
  workQueryStamp: () => metadataStamp,
  hydrateMissingSearchWorks(works) { hydratedPages.push(works.map((work) => work.id)); },
  localWorkByCodeKey: () => new Map([
    ["ipx001", localWorks[0]], ["fc2ppv100001", localWorks[3]], ["mium123", localWorks[4]]
  ]),
  localSearchWorkByCodeKey: () => new Map([["300mium123", localWorks[4]]]),
  maxWorkLimit: 1000,
  pagedWorksPayload(works, url, extra) {
    const limit = Number(url.searchParams.get("limit") || 48);
    const offset = Number(url.searchParams.get("offset") || 0);
    return {
      ...extra,
      count: works.slice(offset, offset + limit).length,
      total: works.length,
      limit,
      offset,
      sort: url.searchParams.get("sort") || "releaseDesc",
      works: works.slice(offset, offset + limit)
    };
  },
  sortWorkList(works) {
    sortCalls += 1;
    return [...works];
  },
  userStateStamp: () => ownerStamp,
  workClassificationService: {
    filterForRequest(works, url, filter) {
      const includeMissing = url.searchParams.get("includeMissingLocal") !== "0";
      if (includeMissing || filter === "missingLocal") return works;
      return works.filter((work) => !work.missingLocal);
    },
    visibilityStamp: () => visibilityStamp
  },
  workFacets(works) {
    return {
      all: works.length,
      localOnly: works.filter((work) => !work.missingLocal).length,
      missingLocal: works.filter((work) => work.missingLocal).length
    };
  }
});

const lookupInput = [
  "X:\\Synthetic\\IPX_001 [1080p].mp4", "ipx-001", "IPX-003", "FC2 100002",
  "MIUM-123", "300MIUM-123", "", "无番号", "IPX-999", "300MIUM-124"
].join("\r\n");
const lookup = service.lookupPayload(lookupInput);
assert.deepEqual(lookup.items.map(({ line, code, status }) => [line, code, status]), [
  [1, "IPX-001", "local"], [3, "IPX-003", "known"], [4, "FC2-PPV-100002", "known"],
  [5, "MIUM-123", "unknown"], [6, "300MIUM-123", "local"], [8, undefined, "invalid"], [9, "IPX-999", "unknown"],
  [10, "300MIUM-124", "known"]
]);
assert.equal(lookup.items.at(-1).searchCode, "300MIUM-124");
assert.equal(lookup.duplicateCount, 1);
assert.ok(lookupMissingReads.includes("IPX-999"));
assert.ok(!JSON.stringify(lookup).includes("Synthetic"), "the API must not echo a pasted path");
const compactLookup = service.lookupPayload([
  "MIUM-123", "X:\\Synthetic\\300MIUM123-CD2.mkv", "300MIUM_123", "300ＭＩＵＭ１２４", "300mium—124"
].join("\n"));
assert.deepEqual(compactLookup.items.map(({ line, code, status }) => [line, code, status]), [
  [1, "MIUM-123", "unknown"], [2, "300MIUM-123", "local"], [4, "300MIUM-124", "known"]
], "compact and separator variants may alias each other but must keep the numeric prefix distinct");
assert.equal(compactLookup.duplicateCount, 2);
assert.throws(() => service.lookupPayload(Array(101).fill("IPX-001").join("\n")), { statusCode: 400 });
assert.throws(() => service.lookupPayload("x".repeat(16_001)), { statusCode: 400 });
let response;
const catalogDeps = { codePrefixService: service, readJsonBody, sendJson: (_res, status, body) => { response = { status, body }; } };
const lookupUrl = new URL("http://fixture/api/code-prefixes/lookup");
for (const [body, status, expected] of [[JSON.stringify({ input: lookupInput }), 200, lookup],
  [JSON.stringify({ input: "300mium123\n300mium—124" }), 200, { items: compactLookup.items.slice(1).map((item, index) => ({ ...item, line: index + 1 })), duplicateCount: 0 }],
  ["{", 400], [JSON.stringify({ input: "" }), 400], ["x".repeat(65_537), 413]]) {
  const request = Readable.from([body]); request.method = "POST";
  assert.equal(await routeCatalogApi(request, {}, lookupUrl, catalogDeps), true);
  assert.equal(response.status, status);
  if (status === 200) assert.deepEqual(response.body, expected);
}

const exactDb = new DatabaseSync(":memory:");
try {
  exactDb.exec(`
    ATTACH ':memory:' AS fanhao_images;
    CREATE TABLE fanhao_images.images(owner_type TEXT, owner_id INTEGER, kind TEXT);
    CREATE TABLE local_works(work_id INTEGER);
    CREATE TABLE works(id INTEGER PRIMARY KEY, code_search TEXT, code TEXT, title TEXT, status TEXT,
      release_date TEXT, duration_minutes INTEGER, rating REAL, rating_count INTEGER, has_magnet INTEGER,
      is_streamable INTEGER, has_subtitles INTEGER, updated_at TEXT, javdb_tags_json TEXT, fields_json TEXT);
    CREATE INDEX idx_fixture_status_code ON works(status, code_search, id);
    INSERT INTO works(id, code_search, code, title, status) VALUES
      (1, 'fix001', 'FIX-001', 'Fixture one', 'ok'),
      (2, 'fix0012', 'FIX-0012', 'Fixture twelve', 'ok');
  `);
  const reads = [];
  let failOneExactRead = false;
  const exactOwner = {
    prepare(sql) {
      reads.push(sql);
      const statement = exactDb.prepare(sql);
      return sql.includes("w.code_search = ?") ? {
        all(needle) {
          if (failOneExactRead && needle === "batch101") {
            failOneExactRead = false;
            throw new Error("held exact statement read");
          }
          return statement.all(needle);
        }
      } : statement;
    }
  };
  const warnings = [];
  const missing = createMissingCodeSearchService({
    dbBoolOrNull: (value) => value === null ? null : Boolean(value),
    getCoreDb: () => exactOwner,
    normalizeWorkCode: (value) => value,
    parseJsonTextArray: () => [],
    storedWorkCodeKey: (value) => value.replaceAll("-", "").toLowerCase(),
    warn: (...args) => warnings.push(args)
  });
  const ids = (works) => works.map(({ id }) => id);
  assert.deepEqual(ids(missing.search("FIX-001", { exact: true })), ["1"]);
  assert.ok(reads.some((sql) => sql.includes("w.code_search = ?")), "a cold exact lookup must use the full index key");
  assert.deepEqual(ids(missing.search("FIX-001")), ["1", "2"], "the exact lookup cannot populate the prefix cache");
  const cachedReads = reads.length;
  const fromCache = missing.search("FIX-001", { exact: true });
  assert.deepEqual(ids(fromCache), ["1"], "exact lookup can read a warm prefix cache");
  assert.equal(fromCache[0].indexedCode, "FIX-001", "exact results preserve the original indexed code");
  assert.equal(reads.length, cachedReads);

  const numbered = Array.from({ length: 100 }, (_, index) => `BATCH-${100 + index}`);
  const insert = exactDb.prepare("INSERT INTO works(id, code_search, code, title, status) VALUES (?, ?, ?, ?, 'ok')");
  for (const [index, code] of numbered.entries()) insert.run(100 + index, code.replace("-", "").toLowerCase(), code, `Numbered work ${index}`);
  const exactLookup = createCodePrefixService({
    withWorkSearchReadStatus: missing.withReadStatus,
    fastMissingCodeSearch: missing.search,
    localWorkByCodeKey: () => new Map(),
    localSearchWorkByCodeKey: () => new Map()
  });
  const input = numbered.join("\n");
  const lookupSql = () => reads.filter(sql => sql.includes("w.code_search = ?")).length;
  const expected = numbered.map((code, index) => ({ line: index + 1, code, status: "known", title: `Numbered work ${index}`, searchCode: code }));
  const preparesBeforeLookup = lookupSql();
  assert.deepEqual(exactLookup.lookupPayload(input), { items: expected, duplicateCount: 0 });
  assert.equal(lookupSql() - preparesBeforeLookup, 1, "100 exact lookups reuse one query within the batch");

  exactDb.exec("ALTER TABLE works DROP COLUMN fields_json; ALTER TABLE works DROP COLUMN javdb_tags_json;");
  const preparesBeforeLegacy = lookupSql();
  assert.deepEqual(exactLookup.lookupPayload(input), { items: expected, duplicateCount: 0 });
  assert.equal(lookupSql() - preparesBeforeLegacy, 3, "the next batch rediscovers optional legacy columns once");

  failOneExactRead = true;
  const shortInput = numbered.slice(0, 3).join("\n");
  const preparesBeforeFailure = lookupSql();
  assert.throws(() => exactLookup.lookupPayload(shortInput), { statusCode: 503 });
  assert.equal(lookupSql() - preparesBeforeFailure, 6, "discard a failed statement before reading the next code");
  assert.deepEqual(warnings, [["[fast-code-search]", "held exact statement read"]]);
  assert.deepEqual(exactLookup.lookupPayload(shortInput), { items: expected.slice(0, 3), duplicateCount: 0 });
} finally { exactDb.close(); }

const summaries = service.summaries(new URL("http://fanhao.local/api/code-prefixes?sort=count"));
const ipx = summaries.prefixes.find((item) => item.prefix === "IPX");
const fc2 = summaries.prefixes.find((item) => item.prefix === "FC2-PPV");
assert.equal(ipx.localCount, 2, "prefix counts must use local works only");
assert.equal(ipx.maker.name, "IDEA POCKET", "prefix rows must expose their dominant maker");
assert.equal(fc2.maker.name, "FC2 内容市场", "FC2 prefixes must be represented as a platform");
assert.equal(fc2.maker.kind, "platform");

const ipxWithMissing = service.detailPayload(
  "IPX",
  new URL("http://fanhao.local/api/code-prefixes/IPX?limit=48&includeMissingLocal=1")
);
assert.equal(ipxWithMissing.total, 3, "exact prefixes must include matching missing works");
assert.equal(ipxWithMissing.codePrefix.localCount, 2);
assert.equal(ipxWithMissing.codePrefix.missingCount, 1);

const ipxLocalOnly = service.detailPayload(
  "IPX",
  new URL("http://fanhao.local/api/code-prefixes/IPX?limit=48&includeMissingLocal=0")
);
assert.equal(ipxLocalOnly.total, 2, "the missing-local toggle must preserve the local prefix count");

const fc2Family = service.detailPayload(
  "FC2",
  new URL("http://fanhao.local/api/code-prefixes/FC2?family=1&limit=48&includeMissingLocal=1")
);
assert.equal(fc2Family.total, 2, "the FC2 family shortcut must include every FC2 sub-prefix");
assert.equal(fc2Family.codePrefix.maker.kind, "platform");

const prefixUrl = (query) => new URL(`http://fanhao.local/api/code-prefixes/IPX?${query}`);
const beforePages = sortCalls;
const firstPage = service.detailPayload("IPX", prefixUrl("sort=videos&limit=1&offset=0"));
const secondPage = service.detailPayload("IPX", prefixUrl("offset=1&limit=1&sort=videos"));
assert.equal(sortCalls, beforePages + 1, "pagination and query parameter order must share one sorted source");
assert.notEqual(firstPage.works[0].id, secondPage.works[0].id);
assert.deepEqual(hydratedPages.at(-1), secondPage.works.map((work) => work.id), "every page must still hydrate its visible slice");
for (const change of [
  () => { metadataStamp = "metadata-v2"; },
  () => { visibilityStamp = "visibility-v2"; },
  () => { catalogStamp = "makers-v2"; }
]) {
  const before = sortCalls;
  change();
  service.detailPayload("IPX", prefixUrl("sort=videos&limit=1&offset=0"));
  assert.equal(sortCalls, before + 1, "metadata, visibility and library changes invalidate derived ordering");
}
const alice = service.detailPayload("IPX", prefixUrl("filter=favorite"));
ownerStamp = "account:bob:1";
favoriteId = "2";
const bob = service.detailPayload("IPX", prefixUrl("filter=favorite"));
assert.deepEqual(alice.works.map((work) => work.id), ["1"]);
assert.deepEqual(bob.works.map((work) => work.id), ["2"], "equal account revisions must not share personal filtered results");
service.detailPayload("IPX", prefixUrl("sort=videos&probe=oldest"));
for (let index = 0; index < 96; index += 1) service.detailPayload("IPX", prefixUrl(`sort=videos&probe=${index}`));
const beforeEviction = sortCalls;
service.detailPayload("IPX", prefixUrl("sort=videos&probe=oldest"));
assert.equal(sortCalls, beforeEviction + 1, "derived result cache remains bounded");
service.invalidate();
const beforeInvalidation = sortCalls;
service.detailPayload("IPX", prefixUrl("sort=videos&probe=oldest"));
assert.equal(sortCalls, beforeInvalidation + 1);
verifyStudioVisibility();
verifyStudioCacheBounds();
verifyRemotePrefixCatalogue();
console.log("code-prefix-catalog: ok (paging reuse, fresh metadata/visibility/library, account isolation, bounded invalidation, studio visibility and bounded sources)");

function verifyRemotePrefixCatalogue() {
  let libraryStamp = 0;
  let makerReads = 0;
  let remoteReads = 0;
  let revision = 0;
  const remoteA = { code: "IPX-004", title: "Remote catalogue title", date: "2026-11-24",
    updatedAt: "2026-12-09T01:02:03.000Z", coverUrl: "https://covers.invalid/a.jpg",
    detailUrl: "https://javdb.com/v/test", actors: ["Fixture actor"] };
  const remoteB = { code: "IPX-005", date: "2026-10-24" };
  const native = [localWork("1", "IPX-001"), localWork("2", "IPX-02")];
  const missing = [missingWork("101", "IPX-003")];
  let remote = [{ code: "IPX-002" }, { code: "IPX-003" }, remoteA, { code: "PXV-004" }, remoteB];
  const filters = createWorkFilterService();
  const service = createCodePrefixService({
    clampInteger: (value, fallback) => Number(value || fallback),
    dedupeWorksForDisplay: (works) => works,
    fastMissingCodeSearch: (prefix) => prefix === "IPX" ? missing : [],
    filterWorkList: filters.filter,
    getCoreDb: () => ({ prepare: () => ({ all: () => { makerReads++; return []; } }) }),
    getLibrary: () => ({ worksById: new Map(native.map((work) => [work.id, work])) }),
    getStamp: () => libraryStamp,
    pagedWorksPayload(works, url, extra) {
      const limit = Number(url.searchParams.get("limit") || 48);
      const offset = Number(url.searchParams.get("offset") || 0);
      return { ...extra, total: works.length, works: works.slice(offset, offset + limit) };
    },
    remotePrefixMetadata: {
      revision: () => revision,
      readPrefix(prefix, { family }) {
        remoteReads++;
        if (prefix === "IPX") return remote;
        if (prefix === "SNOS") return [{ code: "SNOS-001" }];
        if (prefix === "FC2" && family) return [{ code: "FC2-PPV-100001" }];
        return [];
      }
    },
    remotePrefixCoverUrl: (url) => url ? `/media/remote-image?url=${encodeURIComponent(url)}` : "",
    sortWorkList: (works) => [...works].sort((a, b) => String(b.infoSummary?.releaseDate || "").localeCompare(a.infoSummary?.releaseDate || "")),
    workClassificationService: createWorkClassificationService({}),
    workFacets: filters.facets
  });
  const index = () => service.summaries(new URL("http://fixture/api/code-prefixes"));
  const detail = (query = "", prefix = "IPX") => service.detailPayload(prefix, new URL(`http://fixture/api/code-prefixes/${prefix}?${query}`));
  assert.deepEqual(index().prefixes.map(({ prefix, localCount }) => [prefix, localCount]), [["IPX", 2]]);
  const available = detail("includeMissingLocal=0");
  assert.deepEqual(available.works.map(({ id }) => id), ["1", "2"]);
  assert.deepEqual([available.codePrefix.localCount, available.codePrefix.missingCount, available.codePrefix.knownCount], [2, 3, 5]);
  assert.deepEqual([available.facets.missingLocal, available.facets.info], [3, 2]);
  const first = detail("includeMissingLocal=0&filter=missingLocal&limit=1");
  const second = detail("includeMissingLocal=0&filter=missingLocal&limit=1&offset=1");
  assert.equal(first.total, 3);
  assert.equal(first.works[0].id, "remote-prefix:ipx004");
  assert.equal(first.works[0].remotePrefixOnly, true);
  assert.equal(first.works[0].missingLocal, true);
  assert.equal(first.works[0].modifiedAt, remoteA.updatedAt);
  assert.deepEqual(first.works[0].infoSummary.actors, remoteA.actors);
  assert.ok(first.works[0].remoteCoverUrl.startsWith("/media/remote-image?"));
  assert.equal(first.works[0].javdbUrl, remoteA.detailUrl);
  assert.equal(second.works[0].javdbUrl, "https://javdb.com/search?q=IPX-005&f=all");
  const presenter = createWorkPresenterService({
    dbBoolOrNull: () => null,
    displayPersonForWork: () => null,
    displayWorkTitle: (value) => value,
    firstPresentValue: (...values) => values.find((value) => value != null) ?? null,
    localWorkMarkers: () => [],
    proxiedRemoteImageUrl: (url) => url,
    publicActorProfile: () => null,
    publicCoreWorkCover: () => assert.fail("a metadata-only prefix card has no local cover ID"),
    uniqueTextArray: () => [],
    workInfoFacetRow: () => assert.fail("a metadata-only prefix card has no core work ID")
  });
  const dto = presenter.publicWork(first.works[0], true);
  assert.equal(dto.remotePrefixOnly, true);
  assert.equal(dto.javdbUrl, remoteA.detailUrl);
  assert.deepEqual(dto.infoSummary.actors, remoteA.actors);
  assert.deepEqual([dto.videoCount, dto.playableCount, dto.canGenerateCover, dto.videos], [0, 0, false, []]);
  assert.deepEqual(detail("filter=info,missingLocal").works.map(({ id }) => id), ["remote-prefix:ipx004", "remote-prefix:ipx005"]);
  assert.equal(remoteReads, 1, "all requests for one prefix share the same source until refresh");
  assert.equal(detail("", "SNOS").codePrefix.localCount, 0);
  assert.equal(detail("family=1", "FC2").codePrefix.missingCount, 1);

  revision++;
  remote = null;
  assert.equal(detail().total, 3, "an unavailable sidecar still shows core results");
  remote = [remoteA, remoteB, { code: "IPX-006" }];
  assert.equal(detail().total, 6, "restore sidecar results on the next read without a cache stamp change");
  assert.match(detail().responseStamp, /:1:/);
  assert.equal(makerReads, 1, "remote refresh must not rebuild the local index");
  assert.equal(index().localWorkCount, 2);

  libraryStamp++;
  native.push(localWork("4", "IPX-004"));
  const downloaded = detail();
  assert.deepEqual([downloaded.codePrefix.localCount, downloaded.codePrefix.missingCount, downloaded.total], [3, 3, 6]);
  assert.ok(downloaded.works.some(({ id }) => id === "4"));
  assert.ok(!downloaded.works.some(({ id }) => id === "remote-prefix:ipx004"));
}

function verifyStudioCacheBounds() {
  const works = [localWork("cache-work", "IPX-001")];
  let filters = 0;
  let sorts = 0;
  let sourceQueries = 0;
  let makerQueries = 0;
  const studios = createStudioService({
    clampInteger: (value, fallback, min, max) => Math.max(min, Math.min(max, Number(value ?? fallback))),
    getCoreDb: () => ({
      prepare(sql) {
        if (sql.includes("SELECT COUNT(*) FROM makers")) return { get: () => ({ maker_count: 1, series_count: 0, link_count: 1 }) };
        if (sql.includes("FROM makers m")) return { get: (id) => { makerQueries += 1; return id === 1 ? { maker_id: "1", name: "fixture studio" } : null; } };
        if (sql.includes("FROM series s")) return { all: () => [] };
        if (sql.includes("FROM work_makers wm")) return { all: () => { sourceQueries += 1; return [{ work_id: "cache-work" }]; } };
        throw new Error(`unexpected studio cache fixture query: ${sql}`);
      }
    }),
    getLibrary: () => ({ worksById: new Map(works.map((work) => [work.id, work])) }),
    getStamp: () => "fixture-cache:1",
    filterWorkList: (items) => { filters += 1; return items; },
    pagedWorksPayload: (items) => ({ total: items.length, works: items }),
    publicRemoteUrl: (value) => value,
    sortWorkList: (items) => { sorts += 1; return [...items]; },
    workFacets: (items) => ({ all: items.length })
  });
  const detail = (query, maker = "1") => studios.detailPayload(maker, new URL(`http://fixture/api/studios/${maker}?${query}`));

  for (let index = 0; index < 110; index += 1) assert.equal(detail(`filter=query-${index}`).total, 1);
  const warmFilters = filters;
  detail("filter=query-109&offset=1");
  assert.equal(filters, warmFilters, "recent studio filter sources remain reusable across pages");
  detail("filter=query-0&offset=1");
  assert.equal(filters, warmFilters + 1, "studio filter source cache evicts and rebuilds old query combinations");

  for (let index = 0; index < 40; index += 1) assert.equal(detail(`sort=query-${index}`).total, 1);
  const warmSorts = sorts;
  detail("sort=query-39&offset=1");
  assert.equal(sorts, warmSorts, "recent studio ordering remains reusable across pages");
  detail("sort=query-0&offset=1");
  assert.equal(sorts, warmSorts, "studio unknown sorts share their updated fallback rather than allocating identical copies");
  detail("sort=size&offset=1");
  const beforeAlias = sorts;
  detail("sort=sizeDesc&offset=1");
  assert.equal(sorts, beforeAlias, "studio legacy sort aliases reuse the same ordering");
  detail("filter=info,playable&offset=1");
  const beforeEquivalent = filters;
  detail("filter=playable,info&offset=2");
  assert.equal(filters, beforeEquivalent, "equivalent studio AND filters share their array");

  for (let index = 1; index <= 140; index += 1) assert.equal(detail(`seriesId=${index}`).total, 1);
  const warmSources = sourceQueries;
  detail("seriesId=140&offset=1");
  assert.equal(sourceQueries, warmSources, "recent studio series sources are reused");
  detail("seriesId=1&offset=1");
  assert.equal(sourceQueries, warmSources + 1, "studio source cache evicts old series arrays");

  for (let index = 2; index <= 145; index += 1) assert.equal(detail("", String(index)), null);
  const warmMakers = makerQueries;
  assert.equal(detail("", "145"), null);
  assert.equal(makerQueries, warmMakers, "recent missing studio lookups are cached");
  assert.equal(detail("", "2"), null);
  assert.equal(makerQueries, warmMakers + 1, "missing studio lookup keys have the same bounded lifetime");
}

function verifyStudioVisibility() {
  const works = [localWork("local-1", "IPX-001"), missingWork("missing", "IPX-002"), missingWork("compilation", "COMP-001"), localWork("local-2", "IPX-003")];
  let prefixes = ["COMP"];
  let owner = "alice:1";
  let favorite = "local-1";
  let sorts = 0;
  const classification = createWorkClassificationService({ appConfigService: { current: () => ({ compilationPrefixes: prefixes, compilationKeywords: [] }) } });
  const studios = createStudioService({
    clampInteger: (value, fallback, min, max) => Math.max(min, Math.min(max, Number(value ?? fallback))),
    getCoreDb: () => ({
      prepare(sql) {
        if (sql.includes("SELECT COUNT(*) FROM makers")) return { get: () => ({ maker_count: 1, series_count: 0, link_count: works.length }) };
        if (sql.includes("FROM makers m")) return { get: () => ({ maker_id: "1", name: "fixture studio" }) };
        if (sql.includes("FROM series s")) return { all: () => [] };
        if (sql.includes("FROM work_makers wm")) return { all: () => works.map((work) => ({ work_id: work.id })) };
        throw new Error(`unexpected studio fixture query: ${sql}`);
      }
    }),
    getLibrary: () => ({ worksById: new Map(works.map((work) => [work.id, work])) }),
    getStamp: () => "fixture-library:1",
    filterWorkList: (items, filter) => filter === "missingLocal" ? items.filter((work) => work.missingLocal) : filter === "favorite" ? items.filter((work) => work.id === favorite) : items,
    pagedWorksPayload(items, url, extra) {
      const limit = Number(url.searchParams.get("limit") || 48);
      const offset = Number(url.searchParams.get("offset") || 0);
      return { ...extra, total: items.length, works: items.slice(offset, offset + limit), limit, offset };
    },
    publicRemoteUrl: (value) => value,
    sortWorkList: (items) => { sorts += 1; return [...items]; },
    userStateStamp: () => owner,
    workClassificationService: classification,
    workFacets: (items) => ({ all: items.length })
  });
  const detail = (query) => studios.detailPayload("1", new URL(`http://fixture/api/studios/1?${query}`));
  assert.equal(detail("includeCompilation=1&includeMissingLocal=1").total, 4);
  const first = detail("includeCompilation=0&includeMissingLocal=1&limit=1&offset=1");
  const beforeNext = sorts;
  const second = detail("includeCompilation=0&includeMissingLocal=1&limit=1&offset=2");
  assert.equal(first.total, 3);
  assert.deepEqual(first.works.map((work) => work.id), ["missing"]);
  assert.deepEqual(second.works.map((work) => work.id), ["local-2"], "studio visibility must apply before pagination so hidden compilations do not leave missing cards");
  assert.equal(sorts, beforeNext, "studio pages with the same visibility must share derived ordering");
  assert.equal(first.facets.all, 4, "studio facets retain the complete maker source");
  const onlyLocal = detail("includeCompilation=1&includeMissingLocal=0");
  assert.deepEqual(onlyLocal.works.map((work) => work.id), ["local-1", "local-2"]);
  assert.deepEqual(detail("filter=missingLocal&includeCompilation=0&includeMissingLocal=0").works.map((work) => work.id), ["missing"], "an explicit missing-local chip retains the shared visibility override semantics");
  assert.equal(detail("includeCompilation=1&includeMissingLocal=1").total, 4, "visibility toggles must not reuse a narrower page cache");
  prefixes = ["COMP", "IPX"];
  assert.equal(detail("includeCompilation=0&includeMissingLocal=1&limit=1&offset=1").total, 2, "a compilation configuration change invalidates page and sorted-result caches");
  assert.deepEqual(detail("filter=favorite").works.map((work) => work.id), ["local-1"]);
  owner = "bob:1";
  favorite = "local-2";
  assert.deepEqual(detail("filter=favorite").works.map((work) => work.id), ["local-2"]);
}

function localWork(id, code) {
  return {
    id,
    title: code,
    directoryName: code,
    infoSummary: { code },
    missingLocal: false,
    videoCount: 1,
    playableCount: 1
  };
}

function missingWork(id, code) {
  return {
    id,
    title: code,
    directoryName: code,
    infoSummary: { code },
    missingLocal: true,
    videoCount: 0,
    playableCount: 0
  };
}
