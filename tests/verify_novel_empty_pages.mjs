import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createNovelStore } from "../src/modules/novels/server/store.js";

// Current and prior page strategies read the same private SQLite file.
// Keep cache and snapshot behavior real for each comparison.
const sourceUrl = new URL("../src/modules/novels/server/store.js", import.meta.url);
const currentSource = fs.readFileSync(sourceUrl, "utf8");
const authorWindow = "const countFromPage = offset === 0;";
assert.equal(currentSource.split(authorWindow).length, 2);
const countFirstSource = currentSource.replace(authorWindow, "const countFromPage = false;");
let source = countFirstSource;
let zeroOnlySource = source;
for (const guard of [
  '${where}${Number(countRow?.count || 0) <= offset ? " AND 0" : ""}',
  '${where}${!countFromPage && Number(total?.count || 0) <= offset ? " AND 0" : ""}'
]) {
  assert.equal(source.split(guard).length, 2);
  source = source.replace(guard, "${where}");
  zeroOnlySource = zeroOnlySource.replace(guard, guard.replace("<= offset", "=== 0"));
}
async function factoryFromSource(text) {
  text = text.replace(/from "(\.\/[^"]+)"/gu, (_, relative) => `from ${JSON.stringify(new URL(relative, sourceUrl).href)}`);
  return (await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`)).createNovelStore;
}
const previousFactory = await factoryFromSource(source), zeroOnlyFactory = await factoryFromSource(zeroOnlySource);
const countFirstFactory = await factoryFromSource(countFirstSource);
const recentPageChoice = "? prepareRecentBookPage(database, pageSql, limit, offset) : null";
const searchTailChoice = "? prepareRecentBookPage(database, pageSql, limit, offset, { where, params }) : null";
assert.equal(currentSource.split(recentPageChoice).length, 2);
assert.equal(currentSource.split(searchTailChoice).length, 2);
const unrankedFactory = await factoryFromSource(currentSource.replace(recentPageChoice, "? null : null").replace(searchTailChoice, "? null : null"));
assert.ok(process.argv.slice(2).every(value => ["--legacy", "--legacy-zero-only"].includes(value)));
const factory = process.argv.includes("--legacy") ? previousFactory : process.argv.includes("--legacy-zero-only") ? zeroOnlyFactory : createNovelStore;
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-novel-empty-pages-"));
const dbPath = path.join(temporary, "private.sqlite");
const current = factory({ dbPath }), previous = previousFactory({ dbPath }), zeroOnly = zeroOnlyFactory({ dbPath });
const countFirst = countFirstFactory({ dbPath });
const unranked = unrankedFactory({ dbPath });
const originalPrepare = DatabaseSync.prototype.prepare;
const originalUuid = crypto.randomUUID;
let writer = null, work = null, beforePage = null, fault = null;
let responseOracles = 0, errorOracles = 0;
const metrics = [];
DatabaseSync.prototype.prepare = function (sql, ...args) {
  const ranked = sql.includes("WITH page AS MATERIALIZED (") && sql.includes("FROM page CROSS JOIN novel_books b");
  const page = !sql.startsWith("EXPLAIN") && (ranked || /SELECT b\.\*,[\s\S]*LIMIT \? OFFSET \?/u.test(sql)
    || /TRIM\(author\) AS name,[\s\S]*LIMIT \? OFFSET \?/u.test(sql));
  const authorCount = /SELECT COUNT\(DISTINCT TRIM\(author\)\) AS count FROM novel_books /u.test(sql);
  const count = authorCount || /SELECT COUNT\(\*\) AS count FROM (?:novel_books b|novel_reading_state rs CROSS JOIN novel_books b)/u.test(sql);
  if (page && beforePage) { const run = beforePage; beforePage = null; run(); }
  if (page && fault === "compile") sql = sql.replace("SELECT", "SELECT fixture_missing_column,");
  if (sql.startsWith("EXPLAIN QUERY PLAN") && fault === "ranked-plan") throw new Error("controlled unavailable query plan");
  const originalSql = sql;
  const database = this;
  if (authorCount && work) {
    this.function("fixture_author_count_visit", value => { if (work) work.countVisits++; return value; });
    sql = sql.replace("status = 'ok'", "status = 'ok' AND fixture_author_count_visit(status) = 'ok'");
  }
  if (page && work) {
    work.prepared++;
    work.pageSql = sql;
    this.function("fixture_empty_page_visit", value => { if (work) work.visits++; return value; });
    sql = sql.replace(/((?:b\.)?status) = 'ok'/u, "$1 = 'ok' AND fixture_empty_page_visit($1) = 'ok'");
    if (work.probeProgress) {
      this.function("fixture_novel_progress_probe", value => { work.progressLookups++; return value; });
      sql = sql.replace("s.book_id = b.id", "s.book_id = fixture_novel_progress_probe(b.id)");
      work.ranked = ranked;
    }
  }
  const statement = originalPrepare.call(this, sql, ...args);
  if (!page && !count) return statement;
  return new Proxy(statement, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (typeof value !== "function") return value;
    return (...parameters) => {
      if (count && key === "get" && work) work.counts++;
      if (page && key === "all") {
        if (work) { work.executed++; work.pageArgs = parameters; }
        if (work?.probeProgress) {
          const plan = text => originalPrepare.call(database, `EXPLAIN QUERY PLAN ${text}`).all(...parameters);
          assert.deepEqual(plan(sql).map(row => row.detail), plan(originalSql).map(row => row.detail), "measurement preserves the page query plan");
        }
        if (fault === "execute") throw Object.assign(new Error("controlled page execution failure"), { code: "SQLITE_BUSY" });
        if (fault === "bind") parameters[parameters.length - 1] = Symbol("invalid fixture offset");
      }
      return value.apply(target, parameters);
    };
  } });
};

try {
  current.bookMeta("missing"); // Initialize only this fixture's database.
  writer = new DatabaseSync(dbPath);
  seed(512);
  for (const method of ["listBooks", "listAuthors"]) {
    const sorts = method === "listBooks" ? ["updated", "title", "size", "chars", "chapters", "progress", "unknown"] : ["books", "name", "chapters", "size", "updated", "unknown"];
    for (const sort of sorts) for (const q of ["NoSuchNovel", "Literal", "%", "_", "\\", "'", "中文", ""]) {
      compare(method, { q, sort, limit: "7", offset: "2" });
    }
    for (const offset of ["0", "1000", "-1", "bad", String(Number.MAX_SAFE_INTEGER)]) {
      for (const q of ["NoSuchNovel", ""]) compare(method, { q, offset, limit: "1" });
    }
    for (const limit of ["0", "-1", "bad", "99999"]) compare(method, { q: "NoSuchNovel", limit });
    for (const search of ["Literal", "NoSuchNovel", "%"]) compare(method, { search });
  }
  for (const reading of ["1", "true", "yes", "0"]) for (const filter of [
    { q: "NoSuchNovel" }, { q: "Literal" }, { author: "NoSuchAuthor" },
    { category: "NoSuchCategory" }, { category: "分类1", author: "Author 1" }, {}
  ]) compare("listBooks", { ...filter, reading, sort: "progress", limit: "7", offset: "1" });
  const readingPage = compare("listBooks", { reading: "1", sort: "progress", limit: "7" });
  assert.ok(readingPage.total > 0 && readingPage.books.some(book => book.progress), "sparse reading controls include resolved progress");
  assert.ok(readingPage.books.some(book => book.progressRecovery), "sparse reading controls also retain recovery state");
  for (const q of ["NoSuchNovel", "Literal", ""]) compare("authorDetail", { q, limit: "2" });
  for (const method of ["listBooks", "listAuthors"]) {
    const match = compare(method, { q: "Literal", limit: "30" });
    assert.ok(match.total > 0 && (match.books || match.authors).length > 0, "nonempty controls really return rows");
    for (const offset of [match.total - 1, match.total, match.total + 1, Number.MAX_SAFE_INTEGER]) {
      const response = compare(method, { q: "Literal", limit: "1", offset: String(offset) });
      assert.equal((response.books || response.authors).length, offset < match.total ? 1 : 0, "nonzero totals retain their last row and empty boundary pages");
    }
    for (const kind of ["compile", "bind", "execute"]) for (const params of [
      { q: "NoSuchNovel" }, { q: "Literal", offset: String(match.total) }, { q: "Literal", offset: String(match.total + 1) }
    ]) {
      fault = kind;
      assert.deepEqual(errorFrom(() => call(current, method, params)), errorFrom(() => call(previous, method, params)));
      errorOracles++;
      fault = null; compare(method, params);
    }
  }
  writer.exec("ALTER TABLE novel_reading_state RENAME COLUMN chapter_id TO fixture_hidden_chapter_id");
  assert.deepEqual(errorFrom(() => call(current, "listBooks", { q: "NoSuchNovel" })), errorFrom(() => call(previous, "listBooks", { q: "NoSuchNovel" })));
  errorOracles++;
  writer.exec("ALTER TABLE novel_reading_state RENAME COLUMN fixture_hidden_chapter_id TO chapter_id");
  compare("listBooks", { q: "NoSuchNovel" });

  // A real WAL writer commits after COUNT but before the page SELECT. Both
  // responses must keep the already-established snapshot, then see the write
  // on the next request. Fix only the one-use revision nonce for the oracle.
  for (const method of ["listBooks", "listAuthors"]) {
    crypto.randomUUID = () => "11111111-1111-4111-8111-111111111111";
    const responses = [];
    for (const target of [current, previous]) {
      writer.prepare("DELETE FROM novel_books WHERE id='interleaved'").run();
      beforePage = () => insertBook("interleaved", "Interleaved Match", "Interleaved Match", 1);
      responses.push(call(target, method, { q: "Interleaved Match" }));
      assert.equal(beforePage, null, "the page is still compiled after its zero count");
      assert.equal(responses.at(-1).total, 0);
    }
    assert.deepEqual(responses[0], responses[1]); responseOracles++;
    crypto.randomUUID = originalUuid;
    const visible = compare(method, { q: "Interleaved Match" });
    assert.equal(visible.total, 1);
    writer.prepare("DELETE FROM novel_books WHERE id='interleaved'").run();
    assert.equal(compare(method, { q: "Interleaved Match" }).total, 0);
  }

  // A nonzero count also belongs to the pinned snapshot: inserting a matching
  // row before page preparation must not make the already-out-of-range page
  // visible until the next request.
  for (const method of ["listBooks", "listAuthors"]) {
    insertBook("offset-base", "Offset Snapshot Base", "Offset Snapshot Base", 1);
    crypto.randomUUID = () => "11111111-1111-4111-8111-111111111111";
    const responses = [];
    for (const target of [current, previous]) {
      writer.prepare("DELETE FROM novel_books WHERE id='offset-added'").run();
      beforePage = () => insertBook("offset-added", "Offset Snapshot New", "Offset Snapshot New", 2);
      responses.push(call(target, method, { q: "Offset Snapshot", offset: "1", limit: "1" }));
      assert.equal(beforePage, null, "nonzero out-of-range pages still compile their SQL");
      assert.equal(responses.at(-1).total, 1);
      assert.equal((responses.at(-1).books || responses.at(-1).authors).length, 0);
    }
    assert.deepEqual(responses[0], responses[1]); responseOracles++;
    crypto.randomUUID = originalUuid;
    const visible = compare(method, { q: "Offset Snapshot", offset: "1", limit: "1" });
    assert.equal(visible.total, 2);
    assert.equal((visible.books || visible.authors).length, 1);
    writer.prepare("DELETE FROM novel_books WHERE id IN ('offset-base','offset-added')").run();
  }

  seed(50000);
  for (const [method, params] of [
    ["listBooks", { q: "NoSuchNovel", limit: "30" }],
    ["listBooks", { q: "NoSuchNovel", reading: "1", limit: "30" }]
  ]) {
    const next = measure(current, method, params), old = measure(previous, method, params);
    assert.deepEqual(next.result, old.result); responseOracles++;
    assert.equal(next.result.total, 0);
    assert.equal(next.counts, 1); assert.equal(old.counts, 1);
    assert.equal(next.prepared, 1); assert.equal(next.executed, 1, "retain page SQL compilation/execution and their errors");
    assert.deepEqual(next.pageArgs, old.pageArgs);
    assert.equal(next.pageSql.replace(" AND 0", ""), old.pageSql, "only the impossible predicate may change");
    assert.ok(old.visits > 10000, "the former empty page must exercise catalogue-sized work");
    assert.equal(next.visits, 0, `${method}/${params.reading || "all"}: no repeated empty-page scan`);
    metrics.push({ method, reading: params.reading || "0", previousVisits: old.visits, currentVisits: next.visits });
  }
  for (const params of [
    { q: "NoSuchNovel", limit: "30" }, { q: "Author", sort: "books", limit: "4" },
    { q: "Literal", sort: "updated", limit: "30" }, { sort: "name", limit: "30" }
  ]) {
    const next = measure(current, "listAuthors", params), old = measure(countFirst, "listAuthors", params);
    assert.deepEqual(next.result, old.result); responseOracles++;
    assert.equal(next.counts, 0, "the first author page must get its total from the grouped rows");
    assert.equal(old.counts, 1);
    assert.equal(next.prepared, 1);
    assert.equal(next.executed, 1);
    assert.deepEqual(next.pageArgs, old.pageArgs);
    assert.equal(next.pageSql.replace(", COUNT(*) OVER () AS author_total", ""), old.pageSql.replace(" AND 0", ""));
    assert.equal(old.visits, next.result.total === 0 ? 0 : next.visits, "only the former empty page skips its grouping scan");
    assert.ok(old.countVisits > 10000, "the prior separate count traversed the catalogue");
    assert.equal(next.visits, old.countVisits, "one grouping scan supplies the same author total");
    assert.equal(next.countVisits, 0);
    metrics.push({ method: "listAuthors", query: params.q || "", previousVisits: old.countVisits + old.visits, currentVisits: next.visits });
  }
  for (const [method, params] of [
    ["listBooks", { q: "Literal", sort: "title", limit: "30" }],
    ["listBooks", { reading: "1", sort: "progress", limit: "30" }],
    ["listAuthors", { q: "Author", sort: "books", limit: "30" }]
  ]) {
    const total = compare(method, params).total;
    assert.ok(total > 0, "offset budgets require a nonzero count");
    for (const offset of [total, total + 1, Number.MAX_SAFE_INTEGER]) {
      const request = { ...params, offset: String(offset) };
      const next = measure(current, method, request), old = measure(zeroOnly, method, request);
      assert.deepEqual(next.result, old.result); responseOracles++;
      assert.equal((next.result.books || next.result.authors).length, 0);
      assert.equal(next.counts, 1); assert.equal(old.counts, 1);
      assert.equal(next.prepared, 1); assert.equal(next.executed, 1);
      assert.deepEqual(next.pageArgs, old.pageArgs, "out-of-range pages retain every original binding");
      assert.equal(next.pageSql.replace(" AND 0", ""), old.pageSql);
      assert.ok(old.visits > 10000, "zero-total-only guard still scans nonzero out-of-range pages");
      assert.equal(next.visits, 0, `${method}/${params.reading || "all"}: nonzero out-of-range page scan budget`);
      metrics.push({ method, reading: params.reading || "0", total, offset, previousZeroOnlyVisits: old.visits, currentVisits: next.visits });
    }
    const lastRequest = { ...params, offset: String(total - 1) };
    const next = measure(current, method, lastRequest), old = measure(zeroOnly, method, lastRequest);
    assert.deepEqual(next.result, old.result); responseOracles++;
    assert.equal((next.result.books || next.result.authors).length, 1);
    assert.equal(next.pageSql, old.pageSql, "the last nonempty page must keep its original SQL");
    assert.deepEqual(next.pageArgs, old.pageArgs);
    assert.equal(next.visits, old.visits, "nonempty pages must retain their original SQLite work");
  }
  const recentPages = verifyRecentPages();
  const searchTail = verifySearchTails();
  console.log(JSON.stringify({ ok: true, responseOracles, errorOracles, books: 50000, metrics, recentPages, searchTail }, null, 2));
} finally {
  work = null; beforePage = null; fault = null;
  DatabaseSync.prototype.prepare = originalPrepare; crypto.randomUUID = originalUuid;
  current.invalidate(); previous.invalidate(); zeroOnly.invalidate(); countFirst.invalidate(); unranked.invalidate(); writer?.close();
  // Delete only known fixture-owned files, then the empty directory; never
  // recursively remove an inferred path or touch an application database.
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = path.resolve(dbPath + suffix);
    assert.equal(path.dirname(file), path.resolve(temporary));
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  fs.rmdirSync(temporary);
}

function insertBook(id, title, author, index) {
  writer.prepare("INSERT INTO novel_books(id,title,author,category,source_root,source_path,relative_path,file_name,size_bytes,char_count,chapter_count,summary,tags_json,status,updated_at,catalog_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, title, author, `分类${index % 3}`, "synthetic", `synthetic/${id}`, id, `${id}.txt`, index % 31, index % 23, index % 13, "", "[]", index % 37 === 0 ? "missing" : "ok", `2026-${String(index % 12 + 1).padStart(2, "0")}-01`, "revision");
}
function seed(count) {
  writer.exec("BEGIN;DELETE FROM novel_reading_state;DELETE FROM novel_books");
  const progress = writer.prepare("INSERT INTO novel_reading_state(book_id,chapter_id,chapter_index,scroll_ratio,updated_at,catalog_revision,status,reason,anchor_json,candidate_json) VALUES(?,?,1,.5,'2026','revision',?,'fixture',?,?)");
  for (let index = 0; index < count; index++) {
    const title = index % 17 ? `Book ${String(index).padStart(6, "0")}` : "Literal % _ \\ ' 中文";
    const author = index % 17 ? (index % 29 ? `Author ${index % 9}` : "  ") : "Literal % _ \\ ' 中文";
    insertBook(`b${index}`, title, author, index);
    if (index % 97 === 0) progress.run(`b${index}`, `c${index}`, index % 2 ? "resolved" : "needs_review", '{"chapterIndex":1}', '{"chapterIndex":2}');
  }
  progress.run("orphan", "missing", "unresolved", null, null);
  writer.exec("COMMIT");
  current.summary(); previous.summary(); zeroOnly.summary();
}
function call(target, method, params) {
  const url = new URL(`http://fixture.invalid/?${new URLSearchParams(params)}`);
  return method === "authorDetail" ? target.authorDetail("Author 1", url) : target[method](url);
}
function compare(method, params) {
  const next = call(current, method, params), old = call(previous, method, params);
  assert.deepEqual(next, old, `${method}/${JSON.stringify(params)}`); responseOracles++;
  return next;
}
function errorFrom(run) {
  try { run(); } catch (error) { return { name: error.name, message: error.message, code: error.code, errcode: error.errcode }; }
  assert.fail("the original page error must remain visible");
}
function measure(target, method, params, probeProgress = false) {
  work = { visits: 0, countVisits: 0, counts: 0, prepared: 0, executed: 0, probeProgress, progressLookups: 0 };
  try { return { result: call(target, method, params), ...work }; }
  finally { work = null; }
}

function verifyRecentPages() {
  insertBook("tie-first", "AAA", "Fixture", 1);
  insertBook("tie-second", "aaa", "Fixture", 2);
  writer.exec("UPDATE novel_books SET updated_at='2099-01-01' WHERE id IN ('tie-first','tie-second')");
  const check = (params, ranked) => {
    const previous = measure(unranked, "listBooks", params, true);
    const currentPage = measure(current, "listBooks", params, true);
    assert.equal(JSON.stringify(currentPage.result), JSON.stringify(previous.result), "complete recent list response and order");
    assert.equal(currentPage.ranked, ranked);
    responseOracles++;
    return { previous, currentPage };
  };
  const budgets = [];
  for (const offset of [0, 1, 4000]) {
    const { previous, currentPage } = check({ limit: "48", offset }, true);
    if (offset === 0) assert.deepEqual(currentPage.result.books.slice(0, 2).map(book => book.id), ["tie-second", "tie-first"]);
    assert.equal(currentPage.progressLookups, 48, "reading state should only be joined for returned books");
    assert(previous.progressLookups > currentPage.progressLookups * 50);
    budgets.push({ offset, previousProgressLookups: previous.progressLookups, currentProgressLookups: currentPage.progressLookups });
  }
  for (const guard of [{ q: "Book" }, { author: "Author 1" }, { category: "分类1" }, { reading: "1" }, { sort: "title" }, { limit: "257" }, { offset: "50001" }]) {
    check({ limit: "48", ...guard }, false);
  }
  writer.exec("CREATE INDEX fixture_custom_book_index ON novel_books(chapter_count)");
  try { check({ limit: "48" }, false); }
  finally { writer.exec("DROP INDEX fixture_custom_book_index"); }
  fault = "ranked-plan";
  try { check({ limit: "48" }, false); }
  finally { fault = null; }
  return budgets;
}

function verifySearchTails() {
  const query = "Sparse 100%_\\合成";
  const update = writer.prepare("UPDATE novel_books SET summary=?, title=?, updated_at='2099-01-01' WHERE id=?");
  update.run(query, "AA Search Tie", "b1067");
  update.run(query, "aa search tie", "b1164");
  const check = (params, ranked) => {
    const before = measure(unranked, "listBooks", params, true);
    const after = measure(current, "listBooks", params, true);
    assert.equal(JSON.stringify(after.result), JSON.stringify(before.result), "complete book search response and previous sort ties");
    assert.equal(Boolean(after.ranked), ranked, "only a bounded final search page may use table-order selection");
    if (ranked) {
      assert.match(after.pageSql, /FROM novel_books b NOT INDEXED/u);
      assert.deepEqual(after.pageArgs, before.pageArgs, "search parameters and pagination bindings are unchanged");
      assert.equal(after.progressLookups, after.result.books.length, "the tail joins reading state only for returned books");
    }
    responseOracles++;
    return { before, after };
  };
  const { after } = check({ q: query, limit: 48 }, true);
  assert.deepEqual(after.result.books.map(book => book.id), ["b1164", "b1067"]);
  assert.ok(after.result.books[0].progressRecovery && after.result.books[1].progress);
  const tail = check({ q: query, offset: 1, limit: 48 }, true);
  assert.equal(tail.before.progressLookups, 2);
  assert.deepEqual(check({ q: query, category: "分类2", limit: 48 }, true).after.result.books.map(book => book.id), ["b1067"]);
  for (const params of [
    { q: query, limit: 2 }, { q: query, offset: 2, limit: 48 },
    { q: "Book", limit: 48 }, { q: query, sort: "title", limit: 48 },
    { q: query, limit: 257 }, { q: query, reading: "1", limit: 48 }
  ]) check(params, false);
  writer.exec("CREATE INDEX fixture_custom_book_index ON novel_books(chapter_count)");
  try { check({ q: query, limit: 48 }, false); }
  finally { writer.exec("DROP INDEX fixture_custom_book_index"); }
  fault = "ranked-plan";
  try { check({ q: query, limit: 48 }, false); }
  finally { fault = null; }
  return { total: after.result.total, previousTailProgressLookups: tail.before.progressLookups,
    currentTailProgressLookups: tail.after.progressLookups };
}
