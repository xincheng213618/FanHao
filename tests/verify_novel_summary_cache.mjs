import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createNovelStore } from "../src/modules/novels/server/store.js";
import { routeNovelApi } from "../src/modules/novels/server/routes.js";
import { createNovelWriteWorkerClient } from "../src/modules/novels/server/write-worker-client.js";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-novel-summary-"));
const dbPath = path.join(temporary, "novels.sqlite");
const replacementPath = path.join(temporary, "replacement.sqlite");
const store = createNovelStore({ dbPath });
const replacement = createNovelStore({ dbPath: replacementPath });
const originalPrepare = DatabaseSync.prototype.prepare;
let beforeQuery = null;
let beforeBookPage = null;
let external = null;
DatabaseSync.prototype.prepare = function (sql) {
  const count = /SELECT COUNT\(\*\) AS count FROM (?:novel_books b|novel_reading_state rs CROSS JOIN novel_books b)/u.test(sql);
  const authorCount = /SELECT COUNT\(DISTINCT TRIM\(author\)\) AS count FROM novel_books /u.test(sql)
    || sql.includes("COUNT(*) OVER () AS author_total");
  if (beforeQuery && (count || authorCount)) {
    const callback = beforeQuery;
    beforeQuery = null;
    callback();
  }
  const page = /FROM novel_books b\s+LEFT JOIN novel_reading_state s/u.test(sql);
  if (beforeBookPage && page) {
    const callback = beforeBookPage;
    beforeBookPage = null;
    callback();
  }
  return originalPrepare.call(this, sql);
};

try {
  const first = store.uploadBook({ fileName: "first.txt", category: "分类一", text: "第一章 测试\n第一本书的测试正文。" });
  const second = store.uploadBook({ fileName: "second.txt", category: "分类二", text: "第一章 测试\n第二本书的测试正文。" });
  const url = new URL("http://fixture/api/novels?limit=1");
  const initial = store.listBooks(url);
  assert.deepEqual(initial.facets, initial.summary.categories);
  assert.match(initial.listRevision, /^[0-9a-f]{64}$/);
  assert.equal(initial.nextOffset, 1);
  const next = store.listBooks(new URL("http://fixture/api/novels?limit=1&offset=1"));
  assert.equal(next.summary.totals.books, 2);
  assert.equal(next.listRevision, initial.listRevision, "unchanged pages must share a list revision across reopened connections");
  assert.equal(next.nextOffset, 2);

  store.saveProgress(first.book.id, { chapterIndex: 1, scrollRatio: 0.4 });
  const reading = store.summary();
  assert.equal(reading.recent[0].id, first.book.id);
  assert.equal(reading.recent[0].progress.scrollRatio, 0.4);
  store.updateBookMetadata(second.book.id, { title: "更新后的书名", category: "新的分类" });
  assert.ok(store.summary().categories.some((item) => item.name === "新的分类"));

  external = new DatabaseSync(dbPath);
  external.exec(`UPDATE novel_books SET category = '外部分类', chapter_count = 7 WHERE id = '${first.book.id}';`);
  const externallyUpdated = store.summary();
  assert.ok(externallyUpdated.categories.some((item) => item.name === "外部分类"));
  assert.equal(externallyUpdated.totals.chapters, 8);
  beforeBookPage = () => external.exec(`UPDATE novel_books SET category = '快照后分类' WHERE id = '${first.book.id}'; INSERT OR REPLACE INTO novel_meta (key,value) VALUES ('scanned_at','new-scan');`);
  const snapshot = store.listBooks(url);
  assert.ok(snapshot.summary.categories.some((item) => item.name === "外部分类"), "the response must keep the snapshot pinned before an external commit");
  assert.notEqual(snapshot.summary.scannedAt, "new-scan");
  const afterSnapshot = store.listBooks(url);
  assert.equal(afterSnapshot.summary.scannedAt, "new-scan");
  assert.ok(afterSnapshot.summary.categories.some((item) => item.name === "快照后分类"), "the next snapshot must see the external commit");
  assert.notEqual(snapshot.listRevision, afterSnapshot.listRevision, "a writer committing within the pinned read must invalidate the next append");
  assert.equal(store.listBooks(url).listRevision, afterSnapshot.listRevision, "a later stable snapshot can reuse its revision");

  store.invalidate();
  assert.equal(store.summary().totals.books, 2, "invalidated connections must reopen normally");
  external.close();
  external = null;
  replacement.uploadBook({ fileName: "replacement.txt", text: "第一章 替换\n替换后的独立书库。" });
  const replacementRealm = replacement.summary().sourceRealm;
  replacement.invalidate();
  fs.renameSync(dbPath, path.join(temporary, "retired.sqlite"));
  fs.renameSync(replacementPath, dbPath);
  const replaced = store.summary();
  assert.equal(replaced.sourceRealm, replacementRealm, "a replaced database file must not reuse the old source identity/cache");
  assert.equal(replaced.totals.books, 1);
  store.invalidate();
  assert.equal(store.summary().totals.books, 1);
  assert.notEqual(store.listBooks(url).listRevision, afterSnapshot.listRevision, "database replacement cannot reuse the retired list revision");
  await verifyPaginationRevision();
  await verifyReadingCount();
  await verifyAuthorSummaryCache();
  await verifyCatalogEmptySearch();
  await verifyCatalogSearchPage();
  await verifyBookListSummaryCount();
  console.log("novel-summary-cache: ok (author pages/optional probes, catalog search, progress, local/external writes, snapshots, reopen, database replacement, pagination revisions and actual write Worker)");
} finally {
  DatabaseSync.prototype.prepare = originalPrepare;
  store.invalidate();
  replacement.invalidate();
  external?.close();
  const resolved = fs.realpathSync(temporary);
  assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith("fanhao-novel-summary-"));
  for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
    assert.ok(entry.isFile(), "the owned fixture should only contain SQLite files");
    fs.unlinkSync(path.join(resolved, entry.name));
  }
  fs.rmdirSync(resolved);
}

async function verifyPaginationRevision() {
  const paginationPath = path.join(temporary, "pagination.sqlite");
  const paginationStore = createNovelStore({ dbPath: paginationPath });
  const worker = createNovelWriteWorkerClient({ dbPath: paginationPath });
  let writer;
  try {
    const templateBook = paginationStore.uploadBook({ fileName: "synthetic.txt", text: "第一章 合成\n合成正文。" });
    writer = new DatabaseSync(paginationPath);
    const columns = writer.prepare("PRAGMA table_info(novel_books)").all().map(row => row.name);
    const template = writer.prepare("SELECT * FROM novel_books WHERE id=?").get(templateBook.book.id);
    const insertBook = writer.prepare(`INSERT INTO novel_books (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`);
    const insertChapter = writer.prepare("INSERT INTO novel_chapters(id,book_id,chapter_index,title,content,char_count,updated_at) VALUES(?,?,?,?,?,?,?)");
    const insertProgress = writer.prepare("INSERT INTO novel_reading_state(book_id,chapter_id,chapter_index,scroll_ratio,updated_at,catalog_revision,status) VALUES(?,?,?,?,?,?,?)");
    const ids = Array.from({ length: 50 }, (_, index) => `synthetic-${String(index).padStart(2, "0")}`);
    writer.exec("BEGIN IMMEDIATE");
    for (const [index, id] of ids.entries()) {
      const chapterId = `chapter-${id}`;
      const row = { ...template, id, title: `合成${index}`, author: "合成作者", category: index % 2 ? "分类一" : "分类二",
        source_path: `upload://${id}`, updated_at: "2000-01-01T00:00:00.000Z", first_chapter_id: chapterId, latest_chapter_id: chapterId };
      insertBook.run(...columns.map(key => row[key]));
      insertChapter.run(chapterId, id, 1, "合成", "合成", 2, row.updated_at);
      insertProgress.run(id, chapterId, 1, 0, new Date(Date.UTC(2000, 0, 1, 0, 0, index)).toISOString(), row.catalog_revision, "resolved");
    }
    writer.prepare("DELETE FROM novel_chapters WHERE book_id=?").run(templateBook.book.id);
    writer.prepare("DELETE FROM novel_books WHERE id=?").run(templateBook.book.id);
    writer.exec("COMMIT");
    const pageUrl = new URL("http://fixture/api/novels?sort=progress&reading=1&limit=48");
    const page = (offset = 0, limit = 48) => {
      const url = new URL(pageUrl);
      url.searchParams.set("offset", String(offset));
      url.searchParams.set("limit", String(limit));
      return paginationStore.listBooks(url);
    };
    const first = page();
    assert.deepEqual(first.books.map(book => book.id), ids.slice(2).reverse());
    assert.equal(first.nextOffset, 48);
    assert.equal(page().listRevision, first.listRevision);
    writer.exec("BEGIN IMMEDIATE");
    try {
      const locked = page(48);
      assert.equal(locked.listRevision, first.listRevision, "an external writer lock must not force writes or prevent list reads");
      assert.equal(locked.nextOffset, 50);
    } finally { writer.exec("ROLLBACK"); }

    paginationStore.saveProgress(ids[1], { chapterIndex: 1, scrollRatio: 0.5 });
    const shifted = page(first.nextOffset);
    const oldAppend = [...first.books, ...shifted.books];
    assert.equal(oldAppend.length, 50);
    assert.equal(new Set(oldAppend.map(book => book.id)).size, 49, "the original offset append actually duplicates a book after progress reorders the list");
    assert.ok(!oldAppend.some(book => book.id === ids[1]));
    assert.notEqual(shifted.listRevision, first.listRevision, "the client must replace the prefix instead of deduplicating and silently missing the shifted book");
    const rebase = page(0, first.nextOffset + 48);
    assert.equal(rebase.nextOffset, 50);
    assert.equal(rebase.books.length, 50);
    assert.equal(new Set(rebase.books.map(book => book.id)).size, 50);
    assert.equal(rebase.books[0].id, ids[1]);
    assert.equal(rebase.listRevision, shifted.listRevision);
    assert.equal(page(100).nextOffset, 100, "an empty page reports its raw requested offset");

    const authorUrl = new URL("http://fixture/api/novels/authors/name?sort=progress&reading=1&limit=48");
    const authorPage = paginationStore.authorDetail("合成作者", authorUrl);
    assert.equal(authorPage.listRevision, rebase.listRevision);
    assert.equal(authorPage.nextOffset, 48);
    assert.deepEqual(authorPage.books.map(book => book.id), rebase.books.slice(0, 48).map(book => book.id));
    paginationStore.updateBookMetadata(ids[0], { title: "本地校正标题" });
    const localEdit = page();
    assert.notEqual(localEdit.listRevision, rebase.listRevision);
    assert.equal(paginationStore.authorDetail("合成作者", authorUrl).listRevision, localEdit.listRevision);

    // Use the real write Worker without an onCommitted invalidation callback:
    // the read store must detect independently committed progress itself.
    await worker.start();
    await worker.saveProgress(ids[0], { chapterIndex: 1, scrollRatio: 0.7 });
    await worker.stop();
    const workerEdit = page();
    assert.notEqual(workerEdit.listRevision, localEdit.listRevision);
    assert.equal(workerEdit.books[0].id, ids[0]);
    assert.equal(workerEdit.books[0].progress.scrollRatio, 0.7);
    assert.equal(page().listRevision, workerEdit.listRevision);

    writer.prepare("UPDATE novel_reading_state SET updated_at=? WHERE book_id=?").run("2999-01-01T00:00:00.000Z", ids[2]);
    const externalProgress = page();
    assert.notEqual(externalProgress.listRevision, workerEdit.listRevision);
    assert.equal(externalProgress.books[0].id, ids[2]);
    writer.prepare("UPDATE novel_books SET category=? WHERE id=?").run("外部分组", ids[2]);
    const externalEdit = page();
    assert.notEqual(externalEdit.listRevision, externalProgress.listRevision);
    assert.equal(externalEdit.books[0].category, "外部分组");
    writer.prepare("DELETE FROM novel_books WHERE id=?").run(ids[3]);
    const externalDelete = page();
    assert.notEqual(externalDelete.listRevision, externalEdit.listRevision);
    assert.equal(externalDelete.total, 49);
    const additionalId = "synthetic-added";
    const additional = { ...template, id: additionalId, source_path: `upload://${additionalId}`, title: "外部新增", author: "合成作者" };
    insertBook.run(...columns.map(key => additional[key]));
    const externalInsert = paginationStore.listBooks(new URL("http://fixture/api/novels?limit=48"));
    assert.notEqual(externalInsert.listRevision, externalDelete.listRevision);
    assert.equal(externalInsert.total, 50);

    // The reading driver must retain the same snapshot when a new state row
    // commits after source identity has pinned this request's read transaction.
    const addedChapterId = "chapter-synthetic-added";
    insertChapter.run(addedChapterId, additionalId, 1, "外部新增", "合成", 2, "2000-01-01");
    writer.prepare("UPDATE novel_books SET first_chapter_id=?,latest_chapter_id=? WHERE id=?").run(addedChapterId, addedChapterId, additionalId);
    beforeQuery = () => insertProgress.run(additionalId, addedChapterId, 1, 0, "1999-01-01", additional.catalog_revision, "resolved");
    const readingSnapshot = page(0, 96);
    assert.equal(beforeQuery, null, "the concurrent count hook executes for the reading-state driver too");
    assert.equal(readingSnapshot.total, 49);
    assert.ok(!readingSnapshot.books.some(book => book.id === additionalId));
    const readingAfterCommit = page(0, 96);
    assert.equal(readingAfterCommit.total, 50);
    assert.ok(readingAfterCommit.books.some(book => book.id === additionalId));
    assert.notEqual(readingSnapshot.listRevision, readingAfterCommit.listRevision);

    beforeQuery = () => writer.prepare("UPDATE novel_books SET title=? WHERE id=?").run("快照提交后标题", ids[2]);
    const race = page();
    assert.notEqual(race.books[0].title, "快照提交后标题", "list rows keep their pinned snapshot while another connection commits");
    const afterRace = page();
    assert.notEqual(race.listRevision, afterRace.listRevision, "the race token cannot describe the newer file stamp");
    assert.equal(afterRace.books[0].title, "快照提交后标题");
    assert.equal(page().listRevision, afterRace.listRevision);
  } finally {
    beforeQuery = null;
    await worker.stop();
    paginationStore.invalidate();
    if (writer?.isTransaction) writer.exec("ROLLBACK");
    writer?.close();
  }
}

function verifyCharacterRanking() {
  const file = path.join(temporary, "character-ranking.sqlite");
  const actual = createNovelStore({ dbPath: file });
  actual.bookMeta("missing");
  const writer = new DatabaseSync(file);
  const inheritedPrepare = DatabaseSync.prototype.prepare;
  let probe;
  DatabaseSync.prototype.prepare = function (sql) {
    if (!probe) return inheritedPrepare.call(this, sql);
    if (sql.startsWith("EXPLAIN QUERY PLAN") && probe.fault === "plan") throw new Error("plan unavailable");
    if (/^\s*SELECT b\.(?:\*|rowid)/u.test(sql) && sql.includes("FROM novel_books b")) {
      if (probe.fault === "lookup" && sql.includes("b.rowid IN (")) throw new Error("lookup unavailable");
    }
    return inheritedPrepare.call(this, sql);
  };
  function ranked(params = {}, fault) {
    const url = new URL("http://fixture/api/novels?" + new URLSearchParams({ sort: "chars", limit: 48, ...params }));
        probe = fault && { fault };
        try { return actual.listBooks(url); } finally { probe = null; }
  }
  try {
    writer.exec(`WITH RECURSIVE rows(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM rows WHERE i<5000)
      INSERT INTO novel_books(rowid,id,title,author,category,source_root,source_path,relative_path,file_name,
        char_count,chapter_count,status,updated_at,catalog_revision)
      SELECT CASE i WHEN 1 THEN -9223372036854775808 WHEN 2 THEN 9007199254740993 WHEN 3 THEN 9223372036854775807 ELSE i END,
        'id-'||i,CASE i%2 WHEN 0 THEN 'tie' ELSE 'Tie' END,'Author','Main','fixture','fixture/'||i,'x','x.txt',
        CASE WHEN i<=3 THEN 201 WHEN i<5000 THEN 200 END,1,CASE WHEN i%17=0 THEN 'error' ELSE 'ok' END,'2026','rev' FROM rows;
      INSERT INTO novel_chapters(id,book_id,chapter_index,title,content,char_count,updated_at)
        VALUES('c1','id-1',1,'fixture','text',4,'2026')`);
        const first = ranked();
    assert.deepEqual(first.books.slice(0, 3).map(book => book.id), ["id-1", "id-2", "id-3"]);
    for (const fault of ["plan", "lookup"]) {
      assert.deepEqual(ranked({}, fault), first);
    }
    actual.saveProgress("id-1", { chapterIndex: 1, scrollRatio: 0.7 });
    assert.equal(ranked().books[0].progress.scrollRatio, 0.7);
    assert.equal(ranked({ readingStatus: "unread" }).books[0].id, "id-2");
    // Move a book from outside the entire cached prefix onto the first page.
    actual.updateBookMetadata("id-4700", { title: "AAA" });
    assert.equal(ranked().books[3].id, "id-4700");
    const previous = ranked();
    beforeBookPage = () => writer.exec("UPDATE novel_books SET char_count=500 WHERE id='id-100'");
    const pinned = actual.listBooks(new URL("http://fixture/api/novels?sort=chars&limit=48"));
    assert.equal(beforeBookPage, null);
    assert.notEqual(pinned.listRevision, previous.listRevision);
    assert.deepEqual({ ...pinned, listRevision: previous.listRevision }, previous);
    assert.equal(ranked().books[0].id, "id-100");
    writer.exec("CREATE INDEX custom_rank_fixture ON novel_books(size_bytes)");
    actual.summary();
    assert.equal(ranked().books[0].id, "id-100");
    writer.exec("DROP INDEX custom_rank_fixture; ALTER TABLE novel_books ADD COLUMN legacy_tag TEXT");
    actual.summary();
    assert.equal(ranked().books[0].id, "id-100");
    writer.exec("ALTER TABLE novel_reading_state RENAME COLUMN chapter_id TO legacy_chapter_id");
    const url = new URL("http://fixture/api/novels?sort=chars&limit=48");
    assert.throws(() => actual.listBooks(url), /no such column: s.chapter_id/u);
  } finally {
    beforeBookPage = null;
    DatabaseSync.prototype.prepare = inheritedPrepare;
    actual.invalidate();
    writer.close();
  }
}

async function verifyBookListSummaryCount() {
  verifyCharacterRanking();
  const fixturePath = path.join(temporary, "book-list-count.sqlite");
  const actual = createNovelStore({ dbPath: fixturePath });
  actual.bookMeta("missing");
  const inheritedPrepare = DatabaseSync.prototype.prepare;
  let writer, probe;
  const read = async (query = {}, failAt = null) => {
    const response = {};
    probe = { failAt };
    try {
      assert(await routeNovelApi({ method: "GET" }, {}, new URL("http://fixture/api/novels?" + new URLSearchParams(query)), {
        novelStore: actual,
        sendJson(_res, status, body) { Object.assign(response, { status, body }); }
      }));
      return response;
    } finally { probe = null; }
  };
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    if (probe) {
      const operation = sql.startsWith("SELECT COUNT(*) AS count FROM novel_books b ") ? "count"
        : /FROM novel_books b\s+LEFT JOIN novel_reading_state s/u.test(sql) ? "page"
        : sql === "SELECT hex(?) AS key" ? "category-key"
        : sql === "PRAGMA data_version" ? "probe" : null;
      if (operation && operation === probe.failAt) {
        probe.failAt = null;
        throw new Error("synthetic book list read failed");
      }
    }
    return inheritedPrepare.call(this, sql, ...args);
  };
  const list = async query => {
        const response = await read(query);
    assert.equal(response.status, 200);
    return response;
  };
  try {
    writer = new DatabaseSync(fixturePath);
    writer.prepare(`WITH RECURSIVE rows(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM rows WHERE i < 50000)
      INSERT INTO novel_books(id,title,author,category,source_root,source_path,relative_path,file_name,
        size_bytes,char_count,chapter_count,summary,tags_json,status,updated_at,catalog_revision)
      SELECT 'id-'||i,'Book '||i,'Author '||(i%2000),CASE WHEN i%53=0 THEN 'Sparse' ELSE 'Main' END,
        'synthetic','upload://'||i,'x','x.txt',1024,200,20,?,'[]',
        CASE WHEN i%17=0 THEN 'error' ELSE 'ok' END,printf('%08d',i),'fixture' FROM rows
    `).run("合成简介".repeat(250));
    writer.close();
    writer = null;
    const first = { limit: 48 };
    const cold = await list(first, 1);
    assert.equal(cold.body.total, 47059);
    const outOfRange = await list({ ...first, offset: Number.MAX_SAFE_INTEGER });
    assert.equal(outOfRange.body.nextOffset, Number.MAX_SAFE_INTEGER);
    assert.deepEqual(outOfRange.body.books, []);
    const sparse = { ...first, category: "Sparse" };
    const sparsePage = await list(sparse);
    assert.ok(sparsePage.body.total < cold.body.total && sparsePage.body.total > first.limit);
    const categoryKeyFault = await read(sparse, "category-key");
    assert.deepEqual(categoryKeyFault, sparsePage);
    const pageFault = await read(first, "page");
    assert.deepEqual(pageFault, { status: 500, body: { error: "synthetic book list read failed" } });
    const probeFault = await read(first, "probe");
    assert.deepEqual(probeFault, cold);
    const originalStat = fs.statSync;
    let openingStampChanged = false;
    fs.statSync = function (file, options) {
      const info = originalStat.call(this, file, options);
      if (openingStampChanged || file !== fixturePath || !options?.bigint) return info;
      openingStampChanged = true;
      return { ...info, ino: info.ino + 1n };
    };
    try {
      const openingRace = await read(first);
      assert.equal(openingStampChanged, true);
      assert.deepEqual(openingRace, cold);
    } finally { fs.statSync = originalStat; }
    // The next stable request can safely cache again.
    writer = new DatabaseSync(fixturePath);
    beforeBookPage = () => writer.exec("UPDATE novel_books SET status = 'error' WHERE id = 'id-50000'");
    const concurrent = await read(first);
    assert.equal(beforeBookPage, null);
    assert.notEqual(concurrent.body.listRevision, cold.body.listRevision);
    assert.deepEqual({ ...concurrent.body, listRevision: cold.body.listRevision }, cold.body);
    const updated = await list(first, 1);
    assert.equal(updated.body.total, cold.body.total - 1);
    assert.ok(updated.body.books.every(item => item.id !== "id-50000"));

    const beforeCategoryMove = await list(sparse);
    beforeBookPage = () => writer.exec("UPDATE novel_books SET category = 'Sparse' WHERE id = 'id-49999'");
    const concurrentCategory = await read(sparse);
    assert.equal(beforeBookPage, null);
    assert.deepEqual({ ...concurrentCategory.body, listRevision: beforeCategoryMove.body.listRevision }, beforeCategoryMove.body);
    assert.notEqual(concurrentCategory.body.listRevision, beforeCategoryMove.body.listRevision);
    const movedCategory = await list(sparse, 1);
    assert.equal(movedCategory.body.total, sparsePage.body.total + 1);
    assert.equal(movedCategory.body.books[0].id, "id-49999");

    const setCategory = writer.prepare("UPDATE novel_books SET category = ? WHERE id = ?");
    writer.exec("BEGIN");
    for (const [index, category] of ["Duplicate", "Duplicate\0Tail", null, "", "全部", "\uFFFD", new Uint8Array([0xEF, 0xBF, 0xBD])].entries()) {
      setCategory.run(category, `id-${index + 1}`);
    }
    writer.exec("UPDATE novel_books SET category = CAST(X'FF' AS TEXT) WHERE id = 'id-8'; COMMIT");
    for (const [category, total] of [["Duplicate", 1], ["Duplicate\0Tail", 1], ["全部", 3], ["\uFFFD", 1]]) {
      const response = await list({ ...first, category });
      assert.equal(response.body.total, total, "the count must use the raw SQLite category, not its display label");
    }

    // Simulate an older, additive-compatible producer without the optional author index.
    writer.exec(`DROP INDEX idx_novel_books_author_updated;
      ALTER TABLE novel_books ADD COLUMN legacy_catalog_tag TEXT;
      UPDATE novel_meta SET value = '5' WHERE key = 'schema_version'`);
    writer.close();
    writer = null;
    assert.equal((await read(first, "count")).status, 500);
    await list(first, 1);
  } finally {
    beforeBookPage = null;
    DatabaseSync.prototype.prepare = inheritedPrepare;
    writer?.close();
    actual.invalidate();
  }
}

async function verifyCatalogSearchPage() {
  const catalogPath = path.join(temporary, "wide-catalog.sqlite");
  const actual = createNovelStore({ dbPath: catalogPath });
  const book = actual.uploadBook({ fileName: "wide-catalog.txt", text: "第一章 合成\n合成正文。" }).book;
  const writer = new DatabaseSync(catalogPath);
  const inheritedPrepare = DatabaseSync.prototype.prepare;
  let probe;
  const read = async (query, id = book.id, failAt = "") => {
    const response = {};
    probe = { failAt };
    try {
      const url = new URL(`http://fixture/api/novels/${id}/catalog?${new URLSearchParams(query)}`);
      assert.equal(await routeNovelApi({ method: "GET" }, {}, url, {
        novelStore: actual,
        sendJson(_res, status, body) { Object.assign(response, { status, body }); },
        notFound() { response.status = 404; }
      }), true);
      return response;
    } finally {
      probe = null;
    }
  };
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    const statement = inheritedPrepare.call(this, sql, ...args);
        if (probe?.failAt && sql.startsWith("WITH matched AS MATERIALIZED")) statement.all = () => { throw new Error("synthetic chapter read failed"); };
        return statement;
  };
  const sparse = { q: "needle", limit: 120 };
  const deep = { q: "chapter", limit: 120, offset: 15000 };
  try {
    const body = "合成正文".repeat(1200);
    writer.exec("BEGIN; DELETE FROM novel_chapters");
    const insert = writer.prepare("INSERT INTO novel_chapters(id,book_id,chapter_index,title,content,char_count,updated_at) VALUES(?,?,?,?,?,?,?)");
    for (let index = 1; index <= 16000; index++) {
      const suffix = index % 149 === 0 ? " Needle" : index === 7 ? " %_\\" : "";
      insert.run(`chapter-${index}`, book.id, index, `Chapter ${index}${suffix}`, body, body.length, "2026");
    }
    writer.prepare("UPDATE novel_books SET chapter_count = 16000 WHERE id = ?").run(book.id);
    writer.exec("UPDATE novel_chapters SET _rowid_ = 9007199254740993 WHERE id = 'chapter-149'; COMMIT");
    const sparsePage = await read(sparse);
    assert.equal(sparsePage.body.filteredTotal, 107);
    assert.equal(sparsePage.body.chapters[0].id, "chapter-149");
    assert.equal((await read({ ...sparse, catalogRevision: "stale" })).status, 409);
    assert.equal((await read({ ...sparse, sourceRealm: "elsewhere" })).status, 409);
    assert.equal((await read(sparse, "missing")).status, 404);
    const newFault = await read(deep, book.id, true);
    assert.deepEqual(newFault, { status: 500, body: { error: "synthetic chapter read failed" } });

    writer.exec("BEGIN");
    const insertWithRowid = writer.prepare("INSERT INTO novel_chapters(_rowid_,id,book_id,chapter_index,title,content,char_count,updated_at) VALUES(?,?,?,?,?,?,?,?)");
    for (let index = 16001; index <= 20001; index++) {
      insertWithRowid.run(index, `chapter-${index}`, book.id, index, `Chapter ${index}`, "合成", 2, "2026");
    }
    writer.exec("COMMIT");
    const deepPage = await read(deep);
    writer.exec("ALTER TABLE novel_chapters ADD COLUMN _rowid_ TEXT GENERATED ALWAYS AS (title) VIRTUAL");
    assert.deepEqual(await read(sparse), sparsePage);
    assert.deepEqual(await read(deep), deepPage);
  } finally {
    DatabaseSync.prototype.prepare = inheritedPrepare;
    writer.close();
    actual.invalidate();
  }
}

async function verifyCatalogEmptySearch() {
  const catalogPath = path.join(temporary, "catalog.sqlite");
  const current = createNovelStore({ dbPath: catalogPath });
  const inheritedPrepare = DatabaseSync.prototype.prepare;
  let writer = null;
  let heldFailure = null;
  let afterCount = null;
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    const count = /SELECT COUNT\(\*\) AS count FROM novel_chapters/u.test(sql);
    const page = /SELECT id, book_id, chapter_index, title, '' AS content, char_count, updated_at(?:, CASE [^\n]+ END AS divider)?\s+FROM novel_chapters/u.test(sql);
    if (page && heldFailure?.stage === "prepare") throw heldFailure.error;
    const statement = inheritedPrepare.call(this, sql, ...args);
    if (!heldFailure && !afterCount) return statement;
    return new Proxy(statement, { get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return (...parameters) => {
        if (page && heldFailure?.stage === key) throw heldFailure.error;
        const result = value.apply(target, parameters);
        if (count && key === "get" && afterCount) {
          const callback = afterCount;
          afterCount = null;
          callback(result);
        }
        return result;
      };
    } });
  };
  const urlFor = (params = {}) => new URL("http://fixture/api/novels/catalog?" + new URLSearchParams(params));
    const read = (id, params) => current.catalog(id, urlFor(params));
  try {
    current.bookMeta("__fixture_init");
    writer = new DatabaseSync(catalogPath);
    writer.exec("PRAGMA temp_store=MEMORY");
    const insertBook = writer.prepare("INSERT INTO novel_books(id,title,author,category,source_root,source_path,relative_path,file_name,size_bytes,char_count,chapter_count,summary,tags_json,status,updated_at,catalog_revision)VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const addBook = (id, total, status = "ok") => insertBook.run(id, id || "empty identifier", "合成作者", "分类",
      "synthetic", "synthetic://" + id, "x", "x.txt", 40000, 40000, total, "合成简介", '["synthetic"]', status, "2026", "private-revision");
    addBook("private", 0);
    for (const [id, total, status] of [["empty", 0, "ok"], ["stale", 99, "ok"], ["inactive", 99, "error"], ["", 0, "ok"], ["0", 0, "ok"]]) addBook(id, total, status);
    const insertChapter = writer.prepare("INSERT INTO novel_chapters(id,book_id,chapter_index,title,content,char_count,updated_at)VALUES(?,?,?,?,?,?,?)");
    const chapterCount = 20;
    writer.exec("BEGIN IMMEDIATE");
    writer.exec("DELETE FROM novel_chapters");
    writer.prepare("UPDATE novel_books SET chapter_count=? WHERE id='private'").run(chapterCount);
    for (let i = 1; i <= chapterCount; i++) insertChapter.run("c" + i, "private", i, i % 7 ? "章" + i : "%_\\", "文".repeat(200), 200, "2026");
    writer.exec("COMMIT");
          for (const wrong of [{ sourceRealm: "wrong" }, { catalogRevision: "wrong" }]) assert.throws(() => read("empty", wrong));
    for (const stage of ["prepare", "all"]) {
      const error = Object.assign(new Error("fixture held catalog page " + stage), { code: "ERR_SQLITE_ERROR", errcode: 5 });
      heldFailure = { stage, error };
              assert.throws(() => read("private", { q: "notfound" }), caught => caught === error);
      heldFailure = null;
    }
    writer.exec("ALTER TABLE novel_chapters RENAME COLUMN updated_at TO fixture_renamed");
    assert.throws(() => read("private", { q: "notfound" }));
    assert.throws(() => read("empty"));
    writer.exec("ALTER TABLE novel_chapters RENAME COLUMN fixture_renamed TO updated_at");
    assert.equal(read("private", { q: "notfound" }).filteredTotal, 0);
    writer.prepare("INSERT INTO novel_reading_state(book_id,chapter_id,chapter_index,updated_at,catalog_revision,status,anchor_json)VALUES(?,?,?,?,?,?,?)")
      .run("private", "c2", 2, "2026", "private-revision", "needs_review", "{invalid");
    assert.throws(() => read("private", { q: "notfound" }));
    writer.exec("DELETE FROM novel_reading_state");
    writer.exec("UPDATE novel_books SET tags_json='{invalid',chapter_count=NULL WHERE id='private'");
    assert.equal(read("private", { q: "notfound" }).filteredTotal, 0);
    assert.ok(read("private", { q: "章" }).filteredTotal > 0);
    writer.exec("UPDATE novel_books SET tags_json='[]',chapter_count=20 WHERE id='private'");
    writer.prepare("UPDATE novel_chapters SET char_count=? WHERE chapter_index=2").run(9223372036854775807n);
    assert.throws(() => read("private", { q: "2" }));
    assert.equal(read("private", { q: "notfound" }).filteredTotal, 0);
    writer.exec("UPDATE novel_chapters SET char_count=200 WHERE chapter_index=2");
    for (const value of [new Uint8Array([65, 66]), "invalid"]) {
      writer.prepare("UPDATE novel_chapters SET title=?,char_count=? WHERE chapter_index IN(1,2,3)").run(new Uint8Array([65, 66]), value);
      assert.equal(read("private", { q: "notfound" }).filteredTotal, 0);
    }
    writer.exec("UPDATE novel_chapters SET title='恢复标题',char_count=200 WHERE chapter_index IN(1,2,3)");
    const mutable = read("private", { q: "恢复标题" });
    mutable.chapters[0].title = "caller mutation";
    assert.equal(read("private", { q: "恢复标题" }).chapters[0].title, "恢复标题");

    assert.equal(writer.prepare("PRAGMA journal_mode").get().journal_mode, "wal", "this branch must use an actual private file/WAL writer");
    writer.exec("BEGIN IMMEDIATE");
    insertChapter.run("held", "private", 21, "held-writer-token", "合成", 2, "2026");
    const held = read("private", { q: "held-writer-token" });
    assert.equal(held.filteredTotal, 0, "a reader cannot see the independent writer's uncommitted chapter");
    writer.exec("ROLLBACK");
    assert.equal(read("private", { q: "held-writer-token" }).filteredTotal, 0);
    const baseline = read("private", { q: "postcount-token" });
    afterCount = count => {
      assert.equal(count.count, 0);
      // This is a second native file connection committing after the reader's
      // COUNT step, while its already-pinned read transaction remains open.
      writer.exec("BEGIN IMMEDIATE");
      insertChapter.run("committed", "private", 21, "postcount-token", "合成", 2, "2026");
      writer.exec("UPDATE novel_books SET chapter_count=21 WHERE id='private'");
      writer.exec("COMMIT");
    };
    const pinned = read("private", { q: "postcount-token" });
    assert.equal(afterCount, null, "the external commit hook must run after the actual COUNT step");
    assert.deepEqual(pinned, baseline, "the complete response retains its pre-commit empty snapshot");
    const refreshed = read("private", { q: "postcount-token" });
    assert.equal(refreshed.filteredTotal, 1);
    assert.equal(refreshed.chapters[0].title, "postcount-token");
    assert.equal(refreshed.total, 21);
  } finally {
    heldFailure = null;
    afterCount = null;
    DatabaseSync.prototype.prepare = inheritedPrepare;
    current.invalidate();
    if (writer) { try { writer.exec("ROLLBACK"); } catch {} writer.close(); }
  }
}

async function verifyAuthorSummaryCache() {
  const authorPath = path.join(temporary, "authors.sqlite");
  const replacementAuthorPath = path.join(temporary, "authors-replacement.sqlite");
  const originalStat = fs.statSync;
  const current = createNovelStore({ dbPath: authorPath });
  let writer = null;
  let replacementStore = null;
  let replacementWriter = null;
    let denyStat = false;
  const heldStatError = Object.assign(new Error("fixture storage probe denied"), { code: "EACCES" });
  fs.statSync = function (file, ...args) {
    const selected = String(file) === authorPath || String(file) === `${authorPath}-wal`;
    if (!selected) return originalStat.call(this, file, ...args);
    if (denyStat) throw heldStatError;
    return originalStat.call(this, file, ...args);
  };
  const urlFor = (params = {}) => new URL(`http://fixture/api/novels/authors?${new URLSearchParams(params)}`);
    const authors = params => current.listAuthors(urlFor(params));
  const mutate = (sql, ...args) => {
    writer.prepare(sql).run(...args);
  };
  try {
    current.bookMeta("__fixture_init");
    writer = new DatabaseSync(authorPath);
    writer.exec("PRAGMA temp_store=MEMORY");
    const insert = writer.prepare(`INSERT INTO novel_books
      (id,title,author,category,source_root,source_path,relative_path,file_name,size_bytes,char_count,chapter_count,tags_json,status,updated_at,catalog_revision)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const aliases = ["Alice", "alice", " ALICE ", "中文作者", "中 2", "Émile", "emile", "É 2", "12", "１２", "%_\\", "", null, new Uint8Array([65, 66])];
    writer.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 20000; index++) insert.run(`author-book-${index}`, `Book ${index}`,
      index < aliases.length ? aliases[index] : index % 17 ? `Author ${index % 200}` : null,
      index % 7 ? `cat${index % 4}` : null, `synthetic${index % 3}`, `synthetic://${index}`, "x", "x.txt",
      index, index * 2, index % 10, '["tag"]', index % 29 ? "ok" : "inactive", "2026", "catalog-v1");
    writer.exec("COMMIT");
    mutate("INSERT INTO novel_chapters(id,book_id,chapter_index,title,content,char_count,updated_at) VALUES(?,?,?,?,?,?,?)",
      "author-chapter", "author-book-1", 1, "合成", "合成", 2, "2026");
    mutate(`INSERT INTO novel_reading_state(book_id,chapter_id,chapter_index,scroll_ratio,updated_at,catalog_revision,status)
      VALUES(?,?,?,?,?,?,?)`, "author-book-1", "author-chapter", 1, 0.2, "2026-01-01", "catalog-v1", "resolved");
    assert.equal(authors().summary.recent[0].progress.scrollRatio, 0.2);
    mutate("UPDATE novel_reading_state SET scroll_ratio=?,updated_at=? WHERE book_id=?", 0.7, "2026-02-01", "author-book-1");
    assert.equal(authors().summary.recent[0].progress.scrollRatio, 0.7);
    current.saveProgress("author-book-1", { chapterIndex: 1, scrollRatio: 0.8 });
    assert.equal(authors().summary.recent[0].progress.scrollRatio, 0.8);
    const changed = authors();
    changed.summary.totals.books = -1;
    changed.summary.categories[0].name = "caller mutation";
    changed.summary.roots[0].path = "caller mutation";
    changed.summary.recent[0].title = "caller mutation";
    assert.notEqual(authors().summary.totals.books, -1);
    current.updateBookMetadata("author-book-2", { author: "Alice", category: "本地修改" });
    authors();
    mutate("UPDATE novel_books SET author=?,category=?,chapter_count=? WHERE id=?", "外部作者", "外部修改", 44, "author-book-3");
    authors();
    mutate("INSERT OR REPLACE INTO novel_meta(key,value)VALUES('scanned_at','authors-next-scan')");
    assert.equal(authors().summary.scannedAt, "authors-next-scan");
    mutate("UPDATE novel_meta SET value=? WHERE key='library_id'", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    assert.equal(authors().sourceRealm, "server:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    writer.exec("ALTER TABLE novel_books ADD COLUMN fixture_legacy_value BLOB");
    current.invalidate();
    writer.exec("BEGIN IMMEDIATE");
    try {
      writer.prepare("UPDATE novel_books SET author=? WHERE id=?").run("未提交作者", "author-book-4");
      authors();
    } finally { writer.exec("ROLLBACK"); }
    // Both author rows and summary retain their first source read while a
    // real external WAL writer commits inside the author-count prepare hook.
    const pinned = current.listAuthors(urlFor({ limit: 5000 }));
    beforeQuery = () => writer.prepare("UPDATE novel_books SET author=?,category=? WHERE id=?")
      .run("快照后作者", "快照后分类", "author-book-5");
    const snapshot = current.listAuthors(urlFor({ limit: 5000 }));
    assert.equal(beforeQuery, null, "the authors count participates in the concurrent hook");
    assert.equal(JSON.stringify(snapshot), JSON.stringify(pinned));
    const committed = authors({ limit: 5000 });
    assert.ok(committed.authors.some(row => row.name === "快照后作者"));
    assert.ok(committed.summary.categories.some(row => row.name === "快照后分类"));
    current.invalidate();
    denyStat = true;
    authors();
    for (const [method, args] of [
      ["summary", []], ["listBooks", [new URL("http://fixture/api/novels?limit=1")]],
      ["authorDetail", ["Alice", new URL("http://fixture/api/novels?limit=1")]]
    ]) {
      assert.throws(() => current[method](...args), error => error === heldStatError);
    }
        denyStat = false;
    mutate("UPDATE novel_reading_state SET status=?,reason=?,anchor_json=?,candidate_json=? WHERE book_id=?",
      "needs_review", "changed", '{"chapterIndex":9}', '{"chapterIndex":2}', "author-book-1");
    const recovery = authors().summary.recent[0].progressRecovery;
    assert.equal(recovery.previous.chapterIndex, 9);
    assert.equal(recovery.candidate.chapterIndex, 2);
    mutate("UPDATE novel_reading_state SET anchor_json=? WHERE book_id=?", "{invalid", "author-book-1");
    assert.throws(() => authors());
    mutate("UPDATE novel_reading_state SET anchor_json=? WHERE book_id=?", '{"chapterIndex":4}', "author-book-1");
    authors();
    const stateSchema = writer.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='novel_reading_state'").get().sql;
    writer.exec("DROP TABLE novel_reading_state");
    assert.throws(() => authors());
    writer.exec(stateSchema);
    authors();
    mutate("UPDATE novel_meta SET value='7' WHERE key='schema_version'");
    assert.throws(() => authors());
    mutate("UPDATE novel_meta SET value='6' WHERE key='schema_version'");
    authors();
    mutate("UPDATE novel_meta SET value='invalid' WHERE key='library_id'");
    assert.throws(() => authors());
    mutate("UPDATE novel_meta SET value=? WHERE key='library_id'", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    authors();
    current.invalidate();
    writer.close(); writer = null;
    replacementStore = createNovelStore({ dbPath: replacementAuthorPath });
    replacementStore.bookMeta("__fixture_init");
    replacementWriter = new DatabaseSync(replacementAuthorPath);
    replacementWriter.prepare(`INSERT INTO novel_books(id,title,author,source_root,source_path,relative_path,file_name,status,updated_at)
      VALUES('replacement','替换','替换作者','synthetic','synthetic://replacement','x','x.txt','ok','2026')`).run();
    const replacementRealm = replacementStore.summary().sourceRealm;
    replacementStore.invalidate();
    replacementWriter.close(); replacementWriter = null;
    fs.renameSync(authorPath, path.join(temporary, "authors-retired.sqlite"));
    fs.renameSync(replacementAuthorPath, authorPath);
    const replaced = authors();
    assert.equal(replaced.sourceRealm, replacementRealm);
    assert.equal(replaced.summary.totals.books, 1);
    assert.equal(replaced.authors[0].name, "替换作者");
  } finally {
    beforeQuery = null;
    fs.statSync = originalStat;
    current.invalidate(); replacementStore?.invalidate();
    if (writer?.isTransaction) writer.exec("ROLLBACK");
    if (writer?.isOpen) writer.close();
    if (replacementWriter?.isOpen) replacementWriter.close();
  }
}

async function verifyReadingCount() {
  const readingPath = path.join(temporary, "reading.sqlite");
  const current = createNovelStore({ dbPath: readingPath });
  let writer;
  try {
    const uploaded = current.uploadBook({ fileName: "synthetic.txt", title: "合成书", text: "第一章 合成\n合成正文。" });
    writer = new DatabaseSync(readingPath);
    const columns = writer.prepare("PRAGMA table_info(novel_books)").all().map(row => row.name);
    const template = writer.prepare("SELECT * FROM novel_books WHERE id=?").get(uploaded.book.id);
    const insertBook = writer.prepare(`INSERT INTO novel_books (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`);
    const insertChapter = writer.prepare("INSERT INTO novel_chapters(id,book_id,chapter_index,title,content,char_count,updated_at) VALUES(?,?,1,'合成','合成',2,'2026')");
    const insertProgress = writer.prepare("INSERT INTO novel_reading_state(book_id,chapter_id,chapter_index,scroll_ratio,updated_at,catalog_revision,status,reason) VALUES(?,?,1,0.5,?,?,?,?)");
    writer.exec("BEGIN IMMEDIATE");
    for (let i = 0; i < 18000; i++) {
      const row = { ...template, id: `reading-${i}`, title: i < 10 ? "并列书名" : `书${String(i).padStart(5, "0")}`,
        author: `作者${i % 4}`, category: `分类${i % 3}`, source_path: `synthetic://${i}`,
        first_chapter_id: `reading-chapter-${i}`, latest_chapter_id: `reading-chapter-${i}`,
        status: i % 37 === 0 ? "missing" : "ok", updated_at: `2026-${String(i % 12 + 1).padStart(2, "0")}-01` };
      insertBook.run(...columns.map(key => row[key]));
      insertChapter.run(row.first_chapter_id, row.id);
    }
    for (let i = 0; i < 120; i++) insertProgress.run(`reading-${i * 131}`, `reading-chapter-${i * 131}`,
      `2026-${String(i % 12 + 1).padStart(2, "0")}-02`, i % 7 === 0 ? "stale-revision" : template.catalog_revision,
      ["needs_review", "unresolved", "resolved"][i % 3], "test");
    insertProgress.run("reading-orphan", "reading-orphan-chapter", "2026", template.catalog_revision, "resolved", "");
    writer.prepare("DELETE FROM novel_chapters WHERE book_id=?").run(uploaded.book.id);
    writer.prepare("DELETE FROM novel_books WHERE id=?").run(uploaded.book.id);
    writer.exec("COMMIT");

    for (const limit of [1, 48, 5000]) {
      const url = new URL(`http://fixture/api/novels?reading=1&sort=progress&limit=${limit}&offset=30`);
      const actual = current.listBooks(url);
      assert.equal(actual.total, 116, "all retained state statuses count, excluding missing books and an orphan");
    }
    const completeUrl = new URL("http://fixture/api/novels?reading=1&sort=progress&limit=5000");
    for (const sql of [
      "UPDATE novel_reading_state SET scroll_ratio=0.75,updated_at='2999-01-01' WHERE book_id='reading-131'",
      "UPDATE novel_books SET status='error' WHERE id='reading-131'",
      "UPDATE novel_books SET status='ok' WHERE id='reading-131'",
      "DELETE FROM novel_reading_state WHERE book_id='reading-131'"
    ]) {
      writer.exec(sql);
      const page = current.listBooks(completeUrl);
      assert.equal(page.total, page.books.length);
      assert.equal(page.nextOffset, page.books.length);
    }
    insertProgress.run("reading-131", "reading-chapter-131", "3000-01-01", template.catalog_revision, "resolved", "");
    const restored = current.listBooks(completeUrl);
    assert.equal(restored.books[0].id, "reading-131");
    assert.equal(restored.total, 116);
  } finally {
    current.invalidate();
    if (writer?.isTransaction) writer.exec("ROLLBACK");
    writer?.close();
  }
}
