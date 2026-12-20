import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkSearchIndexService } from "../../src/modules/fanhao/server/works/work-search-index-service.js";
import { createMissingCodeSearchService } from "../../src/modules/fanhao/server/works/missing-code-search-service.js";
import { createWorkQueryService } from "../../src/modules/fanhao/server/works/work-query-service.js";
import { createWorkFilterService } from "../../src/modules/fanhao/server/works/work-filter-service.js";
import { createCodePrefixService } from "../../src/modules/fanhao/server/catalog/code-prefix-service.js";
import { createFanhaoDependencies } from "../../src/modules/fanhao/server/composition.js";
import { createWorkInfoCacheFixture, codeKey, parseJson, clampInteger } from "./work-info-cache-recovery.mjs";

function serverFunction(name) {
  const source = readFileSync(new URL("../../server.js", import.meta.url), "utf8");
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `actual server ${name} adapter exists`);
  const body = source.indexOf(") {", start) + 2;
  let depth = 0, end = body;
  for (; end < source.length; end++) {
    if (source[end] === "{") depth++;
    else if (source[end] === "}" && --depth === 0) { end++; break; }
  }
  return source.slice(start, end);
}

export function createWorkSearchCacheFixture({ count = 6, localCount = 2, nativeWorkRows = false } = {}) {
  const base = createWorkInfoCacheFixture({ count, nativeWorkRows });
  const state = { ...base.state, counts: { text: 0, actors: 0, makers: 0, series: 0, cover: 0, prefix: 0, hydrate: 0 },
    failure: null, warnings: [], onRead: null };
  base.state.db.exec(`DELETE FROM local_works WHERE work_id > ${localCount};
    UPDATE works SET title=title||' needle phrase',raw_text=raw_text||' raw phrase';
    INSERT INTO makers VALUES(2,'Label phrase','labelphrase','fixture');
    INSERT INTO work_makers VALUES(1,2,'label');
    UPDATE people SET name='Actor phrase';`);
  base.works.splice(localCount);
  for (const work of base.works) { work.code = `AA-${work.id.padStart(3, "0")}`; work.directoryName = work.code; }
  for (const [id] of base.library.worksById) if (Number(id) > localCount) base.library.worksById.delete(id);
  base.person.works = base.works.map(work => work.id);
  base.person.workCount = localCount;
  const owners = new WeakMap();
  function getCoreDb() {
    if (owners.has(state.db)) return owners.get(state.db);
    const db = state.db;
    const owner = { prepare(sql) {
      const reader = sql.includes("SELECT image.owner_id") ? "cover" : sql.includes("w.code_search LIKE") ? "prefix"
        : sql.includes("w.javdb_tags_json") ? "hydrate" : sql.includes("FROM work_people wp\n") ? "actors"
          : sql.includes("FROM work_makers wm\n") ? "makers" : sql.includes("FROM work_series ws\n") ? "series" : "text";
      state.counts[reader]++;
      failed(reader, "prepare");
      const statement = db.prepare(sql);
      return new Proxy(statement, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key !== "all") return value.bind(target);
        return (...params) => { failed(reader, "all", params); return value.apply(target, params); };
      } });
    } };
    owners.set(db, owner);
    return owner;
  }
  function failed(reader, phase, params = []) {
    state.onRead?.(reader, phase, params);
    const failure = state.failure;
    if (!failure || failure.reader !== reader || failure.phase !== phase
      || (failure.at && failure.at !== state.counts[reader])) return;
    if (failure.once) state.failure = null;
    throw Object.assign(new Error(`controlled ${reader} ${phase} failure`), { code: "SQLITE_BUSY" });
  }
  const text = createWorkSearchIndexService({ getCoreDb: nativeWorkRows ? () => state.db : getCoreDb,
    getLibrary: () => base.library, getSourceStamp: () => state.stamp, getWorkInfoStamp: () => state.stamp,
    normalizeSearchValue: codeKey, parseJsonArray: parseJson, parseJsonTextArray: parseJson });
  const missingOptions = { getCoreDb,
    getCoverStamp: () => state.stamp, getSourceStamp: () => state.stamp, normalizeWorkCode: String,
    parseJsonTextArray: parseJson, storedWorkCodeKey: codeKey, publicRemoteUrl: value => value || "",
    proxiedRemoteImageUrl: value => value || "", dbBoolOrNull: value => value == null ? null : Boolean(Number(value)),
    warn: (...args) => state.warnings.push(args) };
  const missing = createMissingCodeSearchService(missingOptions);
  const adapters = new Function("workSearchIndexService", "missingCodeSearchService",
    serverFunction("withWorkSearchReadStatus") + "\n" + serverFunction("workSearchReadCacheable")
    + "\nreturn { withWorkSearchReadStatus, workSearchReadCacheable };")(text, missing);
  const dependencies = { ...base.dependencies, ...adapters, createWorkSearchMatcher: text.createMatcher,
    prewarmWorkSearch: text.prewarm, fastMissingCodeSearch: missing.search, hydrateMissingSearchWorks: missing.hydrate };
  const grouped = createFanhaoDependencies(new Proxy(dependencies, {
    get: (object, field) => Object.hasOwn(object, field) ? object[field] : () => {}
  }));
  const query = createWorkQueryService({ ...grouped.works, library: base.library });
  assert.equal(grouped.works.withWorkSearchReadStatus, adapters.withWorkSearchReadStatus, "actual composition forwards the optional status adapter");
  assert.equal(grouped.works.workSearchReadCacheable, adapters.workSearchReadCacheable, "actual composition forwards the optional getter");
  const workFilterService = createWorkFilterService(dependencies);
  const pageAdapter = new Function("clampInteger", "DEFAULT_WORK_LIMIT", "MAX_WORK_LIMIT", "prewarmCoreWorkCovers", "prewarmWorkInfoDetails", "publicWork", "prewarmRemoteImagesForWorks", "workFilterService",
    serverFunction("pagedWorksPayload") + "\nreturn pagedWorksPayload;")(
    clampInteger, 48, 1000, () => {}, dependencies.prewarmWorkInfoDetails, base.presenter.publicWork, () => {}, workFilterService);
  const prefixDependencies = {
    createCodePrefixService, ...adapters, withWorkInfoReadStatus: base.info.withReadStatus, workInfoReadCacheable: base.info.readCacheable,
    clampInteger, dedupeWorksForDisplay: rows => rows, DEFAULT_WORK_LIMIT: 48, MAX_WORK_LIMIT: 1000,
    missingCodeSearchService: missing, workFilterService,
    javdbPrefixMetadata: { revision: () => 0, readPrefix: () => [] },
    getCoreDb: () => state.db, library: base.library, studioCatalogStamp: () => state.stamp,
    pagedWorksPayload: pageAdapter, sortWorkList: dependencies.sortWorkList,
    accountUserStateService: { revision: () => "private user" }, workClassificationService: dependencies.workClassificationService,
    workFacets: dependencies.workFacets, workQueryStamp: () => state.stamp
  };
  const server = readFileSync(new URL("../../server.js", import.meta.url), "utf8");
  const constructorStart = server.indexOf("const codePrefixService = createCodePrefixService({");
  const constructorEnd = server.indexOf("\n});", constructorStart) + 4;
  assert.ok(constructorStart > 0 && constructorEnd > constructorStart, "actual server prefix constructor exists");
  const prefix = new Function(...Object.keys(prefixDependencies), server.slice(constructorStart, constructorEnd)
    + "\nreturn codePrefixService;")(...Object.values(prefixDependencies));
  return { ...base, state, text, missing, query, prefix, dependencies, grouped, adapters,
    close() { if (state.db.isOpen) state.db.close(); } };
}

export function searchUrl(query = "needle phrase", filter = "all", sort = "releaseDesc", limit = 48, offset = 0, category = "all") {
  const url = new URL("http://fixture.test/api/works/search");
  for (const [key, value] of Object.entries({ q: query, filter, sort, limit, offset, category })) url.searchParams.set(key, value);
  return url;
}
