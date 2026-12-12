import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createNovelStore } from "../src/modules/novels/server/store.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { createNovelTextSearch } from "../src/modules/novels/server/text-search-service.js";
import { routeNovelApi } from "../src/modules/novels/server/routes.js";
import { paginateNovelCollectionHistory } from "../public/modules/novels/collection-admin.js";

const root = path.resolve(import.meta.dirname, "..");
const storePath = path.join(root, "src", "modules", "novels", "server", "store.js");
const rescanPath = path.join(root, "tools", "rescan_novel_library.py");
const clientPath = path.join(root, "public", "modules", "novels", "novel-page.js");
const collectionClientPath = path.join(root, "public", "modules", "novels", "collection-admin.js");
const clientStylesPath = path.join(root, "public", "modules", "novels", "styles.css");
const routerPath = path.join(root, "public", "js", "router.js");
const dbPath = path.join(root, "data", "novels.sqlite");
const storeSource = fs.readFileSync(storePath, "utf8");
const rescanSource = fs.readFileSync(rescanPath, "utf8");
const clientSource = fs.readFileSync(clientPath, "utf8");
const collectionClientSource = fs.readFileSync(collectionClientPath, "utf8");
const clientStyles = fs.readFileSync(clientStylesPath, "utf8");
const routerSource = fs.readFileSync(routerPath, "utf8");

assert.ok(!storeSource.includes("CREATE VIRTUAL TABLE IF NOT EXISTS novel_search"), "server must not recreate the retired novel FTS table");
assert.ok(!storeSource.includes("INSERT INTO novel_search"), "browser uploads must not maintain the retired novel FTS table");
assert.ok(!storeSource.includes("novel_search MATCH"), "book listing must not query the retired chapter-title FTS index");
assert.ok(!rescanSource.includes("CREATE VIRTUAL TABLE novel_search"), "full rescans must not recreate the retired novel FTS table");
assert.ok(!rescanSource.includes("INSERT INTO novel_search"), "full rescans must not populate the retired novel FTS table");
assert.ok(clientSource.includes('correct.textContent = "校正信息"'), "book details must expose metadata correction");
assert.ok(clientSource.includes('["books", "书库"], ["mine", "我的"], ["rankings", "排行榜"], ["manage", "管理"]'), "novel navigation must keep only primary library destinations");
assert.ok(!clientSource.includes('["authors", "作者"]') && !clientSource.includes('["search", "搜索"]'), "author index and standalone search must not remain as navigation destinations");
assert.ok(clientSource.includes('search.className = "novel-section-search"') && clientSource.includes('input.setAttribute("aria-label", "搜索小说")'), "novel navigation must expose a direct search field");
assert.match(clientSource, /renderHomeLoading\((?:state\.novel\.status \|\| )?"正在读取小说书库"(?:, staging)?\)/, "novel section loading must keep the home shell instead of replacing it with a bare loading state");
assert.match(clientSource, /function renderHomeLoading\(message(?:, target = els\.workGrid)?\)[\s\S]*?shell\.append\(renderNovelMenu\(\)\)/, "novel section loading must preserve the top menu");
assert.ok(routerSource.includes('/novels/authors/${encodeRouteSegment(route.novelAuthor)}'), "author profiles must use standalone paths");
assert.ok(clientSource.includes("new IntersectionObserver"), "novel lists must continue loading near the bottom");
assert.ok(clientSource.includes('table.className = "novel-ranking-table"'), "rankings must use a compact list table");
assert.ok(clientSource.includes('["updated", "按日期"') && clientSource.includes('["chars", "按字数"'), "rankings must support date and character-count sorting");
assert.ok(clientSource.includes("rankingPaginationPages(pageCount, page)"), "rankings must expose numbered list pagination");
assert.ok(routerSource.includes('params.set("page", String(next.novelPage + 1))'), "novel list pages must persist in the URL");
assert.ok(clientSource.includes('font: ["yahei", "simsun", "kaiti"].includes(input.font) ? input.font : "yahei"'), "reader font must default to Microsoft YaHei");
assert.ok(clientSource.includes('["yahei", "雅黑"]'), "reader settings must expose the YaHei font choice");
assert.ok(clientSource.includes('stepper("width", 760, 1080, 20'), "reader settings must expose the wider desktop reading range");
assert.ok(clientSource.includes("legacyWidth + 140") && clientSource.includes("widthVersion: 2"), "legacy reader widths must migrate to the wider layout");
assert.ok(clientStyles.includes("var(--novel-font-family"), "reader content must apply the selected font family");
assert.ok(clientStyles.includes("position: sticky"), "novel section navigation must behave like a sticky menu bar");
assert.ok(clientStyles.includes("width: 100vw"), "novel section navigation must span the viewport");
assert.ok(clientStyles.includes("overflow: visible"), "novel view must not trap the sticky menu inside a non-scrolling container");
assert.ok(clientSource.includes('deleteButton.textContent = "删除小说"'), "book correction dialog must expose deletion");
assert.ok(clientSource.includes('deleteButton.textContent = "确认删除"'), "book deletion must require a second confirmation");
assert.ok(clientSource.includes('reimport.textContent = "重新导入"'), "book details must expose single-book reimport");
assert.ok(clientSource.includes('/reimport`'), "the reimport dialog must call the single-book endpoint");
assert.ok(clientSource.includes('all: "1"'), "book details must request the complete catalog");
assert.ok(!clientSource.includes('range.setAttribute("aria-label", "目录分段")'), "chapter catalogs must not expose segmented pagination");
assert.ok(!clientSource.includes('previous.textContent = "上一段"'), "chapter catalogs must not render previous-segment controls");
assert.ok(!clientSource.includes('next.textContent = "下一段"'), "chapter catalogs must not render next-segment controls");
assert.ok(rescanSource.includes('parser.add_argument("--file"'), "the scanner must support a non-destructive single-file reimport mode");
assert.ok(rescanSource.includes("def write_record("), "single-file reimport must update one book without rebuilding the library");
assert.ok(rescanSource.includes("DELETE FROM novel_books WHERE id IN (SELECT book_id FROM novel_book_deletions)"), "full rescans must preserve manual deletions");
assert.ok(clientSource.includes('row.addEventListener("click", () => openBook(book.id))'), "clicking a novel row must open book details");
assert.ok(clientSource.includes("openChapter(book.id, book.chapterCount, { restoreProgress: false })"), "latest chapter links must open the newest chapter");
assert.ok(!clientSource.includes('row.addEventListener("dblclick"'), "novel rows must not require a double click");
assert.ok(!clientSource.includes('state.novel.mode === "books" ? renderRecent'), "library home must not show continue reading");
assert.ok(clientSource.includes('state.novel.mode === "mine" ? renderRecent(entries)'), "mine page must own continue reading");
assert.ok(collectionClientSource.includes("const TASK_HISTORY_PAGE_SIZE = 8"), "collection history must use a bounded page size");
assert.ok(collectionClientSource.includes("activeTasks") && collectionClientSource.includes("historyTasks"), "active collection tasks must stay separate from paged history");
assert.ok(collectionClientSource.includes('section.className = "novel-collection-task-page"'), "collection management must keep creation above the task list");
assert.ok(collectionClientSource.includes('listPanel.className = "novel-collection-panel novel-collection-task-list-panel"'), "collection history must use a dedicated bounded list panel");
assert.ok(collectionClientSource.includes("renderTaskListItem(task)"), "collection history must use compact task list records");
assert.ok(collectionClientSource.includes("expandedTaskIds: new Set()"), "collection state must remember expanded task details");
assert.ok(collectionClientSource.includes("details.open = Boolean(taskId && collection.expandedTaskIds.has(taskId))"), "task detail expansion must survive polling renders");
assert.ok(collectionClientSource.includes('details.addEventListener("toggle"'), "task detail toggles must update persistent collection state");
assert.ok(collectionClientSource.includes("taskLogViews: new Map()"), "collection state must remember each task log viewport");
assert.ok(collectionClientSource.includes("followLatest: maxScrollTop - log.scrollTop <= 24"), "task logs must follow new lines only while the reader remains near the bottom");
assert.ok(collectionClientSource.includes("queueMicrotask(restoreTaskLogView)"), "expanded task logs must restore their viewport after polling renders");
assert.ok(collectionClientSource.includes("function patchPolledTaskRows(collection,"), "collection polling must patch existing task rows");
assert.ok(collectionClientSource.includes("log.append(document.createTextNode(nextText.slice(currentText.length)))"), "collection polling must append new log text when the tail is continuous");
assert.ok(collectionClientSource.includes("function updateFactValue(item, value)"), "collection polling must update progress facts without rebuilding task details");
assert.match(collectionClientSource, /patchPolledTaskRows\(collection, \{ rebuildTaskList: !canPatchPolledTasks\(previousTasks, collection\.tasks\) \}\)/, "collection polling must rebuild only the task list when task structure changes");
assert.ok(collectionClientSource.includes('listDescription.textContent = `共 ${formatNumber(collection.tasks.length)} 条任务记录'), "task list must show the total record count");
assert.ok(collectionClientSource.includes('aria-label", "任务记录分页"'), "collection history must expose accessible pagination");
assert.ok(collectionClientSource.includes('actionButton("打开验证页"'), "AliceSW captcha failures must expose the manual verification page");
assert.ok(collectionClientSource.includes('openAliceswCredentialEditor({') && collectionClientSource.includes("retryTaskId: task.id")
  && collectionClientSource.includes("retryRunId: task.runId"), "AliceSW captcha failures must connect credential setup to the chosen task run");
assert.ok(collectionClientSource.includes('await mutateTask(retryTaskId, "run", { runId: options.retryRunId })'), "successful AliceSW credential checks must resume only the originally chosen run");
assert.ok(collectionClientSource.includes("function aliceswVerificationUrl(task = {})"), "collection tasks must diagnose AliceSW verification failures before offering retry");
assert.ok(collectionClientSource.includes('renderAdapters(collection, { embedded: true })'), "configuration must render adapters in its own primary section");
assert.ok(clientSource.includes('overview.className = "novel-management-overview"'), "novel management maintenance actions must use a compact overview");
assert.ok(clientStyles.includes(".novel-collection-task-list-section.active .novel-collection-task-list-rows"), "active task queues must stay height-bounded");
assert.ok(clientSource.includes('shell.className = "novel-management-console"'), "novel management must use a dedicated console shell");
assert.ok(clientSource.includes("shell.append(sidebar, main)"), "management navigation must stay left of the independently scrolling content pane");
assert.ok(!clientSource.includes('document.createElement("main")'), "novel views must not nest a main landmark inside the shared application main");
assert.ok(clientSource.includes('nav.setAttribute("aria-label", "小说管理功能")'), "novel management must expose accessible primary navigation");
assert.ok(clientSource.includes('["upload", "01", "书库上传"') && clientSource.includes('["collect", "02", "采集任务"') && clientSource.includes('["config", "03", "站点配置"'), "management navigation must separate upload, collection, and configuration");
assert.ok(clientStyles.includes("grid-template-columns: 238px minmax(0, 1fr)"), "desktop management must keep fixed navigation left and flexible content right");
assert.match(clientStyles, /\.novel-management-main\s*\{[\s\S]*?overflow-y: auto;/, "management scrolling must belong to the right content pane");

const historyFixtures = Array.from({ length: 21 }, (_, index) => ({
  id: `task-${index + 1}`,
  name: index === 10 ? "目标任务" : `采集任务 ${index + 1}`,
  adapterName: index % 2 ? "通用适配器" : "内置适配器",
  startUrl: `https://example.com/book/${index + 1}`,
  status: index % 3 === 0 ? "failed" : "succeeded"
}));
historyFixtures.push({ id: "task-active", name: "执行中任务", status: "running" });
const secondHistoryPage = paginateNovelCollectionHistory(historyFixtures, { page: 1 });
assert.equal(secondHistoryPage.total, 21, "active collection tasks must not enter history pagination");
assert.equal(secondHistoryPage.pageCount, 3, "21 history tasks must produce three pages at eight records per page");
assert.equal(secondHistoryPage.tasks.length, 8, "middle history pages must stay bounded to eight records");
const searchedHistory = paginateNovelCollectionHistory(historyFixtures, { query: "目标任务" });
assert.equal(searchedHistory.total, 1, "history search must match task names");
assert.equal(searchedHistory.tasks[0].id, "task-11");
const failedHistory = paginateNovelCollectionHistory(historyFixtures, { filter: "failed" });
assert.equal(failedHistory.total, 7, "history status filters must apply before pagination");

globalThis.window = { location: { href: "http://127.0.0.1:29998/novels", search: "", hash: "" } };
const { routeFromUrl, routeUrl } = await import("../public/js/router.js");
const authorRoute = routeFromUrl("http://127.0.0.1:29998/novels/authors/%E4%B8%81%E5%A2%A8");
assert.equal(authorRoute.novelMode, "author");
assert.equal(authorRoute.novelAuthor, "丁墨");
assert.equal(routeUrl(authorRoute), "/novels/authors/%E4%B8%81%E5%A2%A8");
const removedAuthorIndexRoute = routeFromUrl("http://127.0.0.1:29998/novels/authors");
assert.equal(removedAuthorIndexRoute.novelMode, "books");
assert.equal(removedAuthorIndexRoute.novelAuthor, "");
assert.equal(routeUrl(removedAuthorIndexRoute), "/novels");
const manageRoute = routeFromUrl("http://127.0.0.1:29998/novels/manage");
assert.equal(manageRoute.novelMode, "manage");
assert.equal(routeUrl(manageRoute), "/novels/manage");
const searchRoute = routeFromUrl("http://127.0.0.1:29998/novels/search?q=%E5%A4%A7%E6%98%8E");
assert.equal(searchRoute.novelMode, "books");
assert.equal(searchRoute.novelQuery, "大明");
assert.equal(routeUrl(searchRoute), "/novels?q=%E5%A4%A7%E6%98%8E");
const rankingsRoute = routeFromUrl("http://127.0.0.1:29998/novels/rankings");
assert.equal(rankingsRoute.novelMode, "rankings");
assert.equal(rankingsRoute.novelSort, "chars");
assert.equal(routeUrl(rankingsRoute), "/novels/rankings");
const datedRankingsRoute = routeFromUrl("http://127.0.0.1:29998/novels/rankings?sort=updated&page=34");
assert.equal(datedRankingsRoute.novelMode, "rankings");
assert.equal(datedRankingsRoute.novelSort, "updated");
assert.equal(datedRankingsRoute.novelPage, 33);
assert.equal(routeUrl(datedRankingsRoute), "/novels/rankings?sort=updated&page=34");
const mineRoute = routeFromUrl("http://127.0.0.1:29998/novels/mine");
assert.equal(mineRoute.novelMode, "mine");
assert.equal(mineRoute.novelSort, "progress");
assert.equal(routeUrl(mineRoute), "/novels/mine");
delete globalThis.window;

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-novel-storage-"));
const tempDbPath = path.join(tempDir, "novels.sqlite");
const tempStore = createNovelStore({ dbPath: tempDbPath });
try {
  const uploaded = tempStore.uploadBook({
    fileName: "回归测试.txt",
    author: "测试作者",
    text: "第一章 开始\n\n这是第一章。\n\n第二章 继续\n\n这是第二章。"
  });
  assert.equal(uploaded.book.title, "回归测试");
  assert.equal(uploaded.book.author, "测试作者");
  assert.equal(uploaded.book.chapterCount, 2);
  assert.equal(uploaded.chapters.length, 2);
  tempStore.saveProgress(uploaded.book.id, { chapterIndex: 1, scrollRatio: 0.5 });
  const corrected = tempStore.updateBookMetadata(uploaded.book.id, {
    title: "校正后的书名",
    author: "校正作者",
    category: "校正分类",
    summary: "人工校正简介"
  });
  assert.equal(corrected.title, "校正后的书名");
  assert.equal(corrected.author, "校正作者");
  tempStore.saveProgress(uploaded.book.id, { chapterIndex: 2, scrollRatio: 0.75 });
  const reimported = tempStore.reimportBook(uploaded.book.id, {
    fileName: "回归测试.txt",
    text: "第一章 重新导入\n\n这是重新导入后的正文。"
  });
  assert.equal(reimported.book.id, uploaded.book.id, "browser TXT reimport must keep the original book ID");
  assert.equal(reimported.book.chapterCount, 1);
  assert.equal(reimported.book.title, "校正后的书名", "reimport must retain corrected title");
  assert.equal(reimported.book.author, "校正作者", "reimport must retain corrected author");
  assert.equal(reimported.book.category, "校正分类", "reimport must retain corrected category");
  assert.equal(reimported.book.summary, "人工校正简介", "reimport must retain corrected summary");
  assert.equal(reimported.book.progress, null, "deleted chapter progress must not clamp onto unrelated surviving text");
  assert.equal(reimported.book.progressRecovery.status, "unresolved");
  assert.equal(reimported.book.progressRecovery.previous.chapterId, uploaded.chapters[1].id);
  assert.equal(reimported.book.progressRecovery.previous.chapterIndex, 2);
  assert.equal(reimported.book.progressRecovery.previous.scrollRatio, 0.75, "retain the old anchor until explicit confirmation");
  tempStore.saveProgress(uploaded.book.id, { sourceRealm: reimported.sourceRealm, catalogRevision: reimported.catalogRevision,
    chapterId: reimported.chapters[0].id, chapterIndex: 1, scrollRatio: 0 });
  const authorPage = tempStore.authorDetail("校正作者", new URL("http://127.0.0.1/api/novels/authors/%E6%A0%A1%E6%AD%A3%E4%BD%9C%E8%80%85?limit=48"));
  assert.equal(authorPage.author.bookCount, 1);
  assert.equal(authorPage.books[0].id, uploaded.book.id);
  const download = tempStore.openDownload(uploaded.book.id);
  assert.equal(download.header, "校正后的书名\n\n", "TXT export header must contain only the title");
  let exported = download.header;
  for (let chunk = download.nextChunk(); chunk !== null; chunk = download.nextChunk()) exported += chunk;
  download.close();
  assert.ok(!exported.includes("作者："), "TXT export must not prepend author metadata");
  assert.ok(!exported.includes("分类："), "TXT export must not prepend category metadata");
  const longer = tempStore.uploadBook({
    fileName: "长篇回归.txt",
    author: "长篇作者",
    text: `第一章 长篇\n\n${"较长正文".repeat(500)}`
  });
  const rankings = tempStore.listBooks(new URL("http://127.0.0.1/api/novels?sort=chars&limit=10"));
  assert.equal(rankings.sort, "chars");
  assert.equal(rankings.books[0].id, longer.book.id, "character ranking must put the longest book first");
  const catalogBook = tempStore.uploadBook({
    fileName: "完整目录回归.txt",
    text: Array.from(
      { length: 245 },
      (_, index) => `第 ${index + 1} 章 目录回归 ${index + 1}\n\n这是正文 ${index + 1}。${(index + 1) % 9 === 0 ? "远山晨光" : ""}`
    ).join("\n\n")
  });
  const completeCatalog = tempStore.catalog(
    catalogBook.book.id,
    new URL(`http://127.0.0.1/api/novels/${catalogBook.book.id}/catalog?all=1`)
  );
  assert.equal(completeCatalog.all, true);
  assert.equal(completeCatalog.total, 245);
  assert.equal(completeCatalog.chapters.length, 245, "complete catalog mode must return every chapter without segmentation");
  assert.equal(completeCatalog.offset, 0);
  await verifyBookTextSearch(tempDbPath, tempStore, catalogBook, longer, uploaded);
  verifyBookTextSearchMaterialization(tempDbPath, tempStore, catalogBook.book);
  await verifyChapterCatalogPaging(tempDbPath, tempStore);
  const mine = tempStore.listBooks(new URL("http://127.0.0.1/api/novels?reading=1&sort=progress&limit=10"));
  assert.equal(mine.readingOnly, true);
  assert.equal(mine.total, 1);
  assert.equal(mine.books[0].id, uploaded.book.id, "mine page must include only books with reading progress");

  const localRoot = path.join(tempDir, "local-library");
  const localSource = path.join(localRoot, "本地重新导入.txt");
  fs.mkdirSync(localRoot, { recursive: true });
  fs.writeFileSync(localSource, "第一章 初始\n\n初始正文。\n\n第二章 继续\n\n后续正文。", "utf8");
  const localBookId = crypto
    .createHash("sha1")
    .update(path.resolve(localSource).replaceAll("\\", "/").toLowerCase())
    .digest("hex")
    .slice(0, 20);
  tempStore.invalidate();
  const pythonCommand = process.env.PYTHON || "python";
  const firstImport = spawnSync(
    pythonCommand,
    [
      rescanPath,
      "--db",
      tempDbPath,
      "--file",
      localSource,
      "--source-root",
      localRoot,
      "--book-id",
      localBookId
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      windowsHide: true
    }
  );
  assert.equal(firstImport.status, 0, firstImport.stderr || firstImport.stdout);
  assert.equal(tempStore.bookMeta(localBookId).book.chapterCount, 2);
  const oldLocalChapter = tempStore.chapterDetail(localBookId, 2).chapter;
  tempStore.saveProgress(localBookId, { chapterIndex: 2, scrollRatio: 0.6 });
  tempStore.updateBookMetadata(localBookId, {
    title: "本地校正书名",
    author: "本地校正作者",
    category: "本地校正分类",
    summary: "本地人工简介"
  });
  fs.writeFileSync(localSource, "第一章 更新\n\n更新后的正文。", "utf8");
  tempStore.invalidate();
  const secondImport = spawnSync(
    pythonCommand,
    [
      rescanPath,
      "--db",
      tempDbPath,
      "--file",
      localSource,
      "--source-root",
      localRoot,
      "--book-id",
      localBookId
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      windowsHide: true
    }
  );
  assert.equal(secondImport.status, 0, secondImport.stderr || secondImport.stdout);
  const localReimported = tempStore.bookMeta(localBookId).book;
  assert.equal(localReimported.id, localBookId);
  assert.equal(localReimported.chapterCount, 1, "single-file reimport must replace the old catalog");
  assert.equal(localReimported.title, "本地校正书名", "single-file reimport must retain metadata overrides");
  assert.equal(localReimported.progress, null, "single-file reimport must not clamp a removed chapter onto different text");
  assert.equal(localReimported.progressRecovery.status, "unresolved");
  assert.equal(localReimported.progressRecovery.previous.chapterId, oldLocalChapter.id);
  assert.equal(localReimported.progressRecovery.previous.chapterIndex, 2);
  assert.equal(localReimported.progressRecovery.previous.scrollRatio, 0.6);
  const newLocalChapter = tempStore.chapterDetail(localBookId, 1).chapter;
  tempStore.saveProgress(localBookId, { sourceRealm: localReimported.sourceRealm, catalogRevision: localReimported.catalogRevision,
    chapterId: newLocalChapter.id, chapterIndex: 1, scrollRatio: 0 });
  tempStore.deleteBook(localBookId);

  tempStore.deleteBook(catalogBook.book.id);
  const deleted = tempStore.deleteBook(uploaded.book.id);
  assert.equal(deleted.id, uploaded.book.id);
  assert.equal(tempStore.bookMeta(uploaded.book.id), null, "deleted books must disappear from the library");
  tempStore.deleteBook(longer.book.id);
  assert.equal(tempStore.summary().totals.books, 0, "deleted books must leave summary totals");
  tempStore.invalidate();
  const tempDb = new DatabaseSync(tempDbPath, { readOnly: true });
  assert.equal(tempDb.prepare("SELECT name FROM sqlite_master WHERE name = 'novel_search'").get(), undefined, "new databases must not create the retired FTS table");
  assert.equal(Number(tempDb.prepare("SELECT COUNT(*) AS value FROM novel_books").get().value), 0, "deleted books must be removed");
  assert.equal(Number(tempDb.prepare("SELECT COUNT(*) AS value FROM novel_chapters").get().value), 0, "deleted book chapters must be removed");
  assert.equal(Number(tempDb.prepare("SELECT COUNT(*) AS value FROM novel_book_overrides").get().value), 0, "deleted book corrections must be removed");
  assert.equal(Number(tempDb.prepare("SELECT COUNT(*) AS value FROM novel_book_deletions").get().value), 4, "deleted books must leave rescan tombstones");
  tempDb.close();
} finally {
  tempStore.invalidate();
  const resolved = fs.realpathSync(tempDir), parent = fs.realpathSync(os.tmpdir());
  assert.equal(path.dirname(resolved).toLowerCase(), parent.toLowerCase());
  assert(path.basename(resolved).startsWith("fanhao-novel-storage-"));
  if (process.platform === "win32") {
    const cleanup = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$target=(Resolve-Path -LiteralPath $env:FANHAO_STORAGE_TEST_DIRECTORY).Path; $parent=(Resolve-Path -LiteralPath ([System.IO.Path]::GetTempPath())).Path.TrimEnd('\\'); if ([System.IO.Path]::GetDirectoryName($target) -ne $parent -or -not ([System.IO.Path]::GetFileName($target).StartsWith('fanhao-novel-storage-'))) { throw 'Unsafe cleanup target' }; Remove-Item -LiteralPath $target -Recurse -Force"],
      { windowsHide: true, encoding: "utf8", env: { ...process.env, FANHAO_STORAGE_TEST_DIRECTORY: resolved } });
    assert.ifError(cleanup.error); assert.equal(cleanup.status, 0, cleanup.stderr);
  } else fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

let database = null;
let counts = null;
if (process.env.FANHAO_NOVEL_VERIFY_SYNTHETIC_ONLY !== "1" && fs.existsSync(dbPath)) {
  database = new DatabaseSync(dbPath, { readOnly: true });
  const legacy = database.prepare("SELECT name FROM sqlite_master WHERE name = 'novel_search'").get();
  assert.equal(legacy, undefined, "live novel database must not retain the retired novel FTS table");
  counts = {
    books: Number(database.prepare("SELECT COUNT(*) AS value FROM novel_books").get().value || 0),
    chapters: Number(database.prepare("SELECT COUNT(*) AS value FROM novel_chapters").get().value || 0)
  };
  database.close();
}

console.log(`novel-storage: ok${counts ? ` (${counts.books} books, ${counts.chapters} chapters, no FTS)` : " (synthetic only)"}`);

async function verifyChapterCatalogPaging(dbPath, novelStore) {
  const writer = new DatabaseSync(dbPath);
  const prepare = DatabaseSync.prototype.prepare;
  const bookId = "chapter-page-fixture";
  const total = 12003;
  let visits = 0, oldPath = false, createShadow = false, afterCount = null;
  try {
    writer.prepare(`INSERT INTO novel_books(id,title,source_root,source_path,relative_path,file_name,
      chapter_count,status,updated_at,catalog_revision) VALUES (?,?,'fixture',?,?,?,9,'ok','2026','fixture')`)
      .run(bookId, bookId, bookId, bookId, bookId);
    writer.prepare(`WITH RECURSIVE positions(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM positions WHERE n < ?)
      INSERT INTO novel_chapters(id,book_id,chapter_index,title,content,char_count,updated_at)
      SELECT ? || '-' || n, ?, n + n / 11, 'Chapter ' || n, 'fixture', 7, '2026' FROM positions`)
      .run(total, bookId, bookId);
    const sortedIndexes = writer.prepare("SELECT chapter_index FROM novel_chapters WHERE book_id=? ORDER BY chapter_index")
      .all(bookId).map(row => row.chapter_index);
    DatabaseSync.prototype.prepare = function (sql, ...args) {
      if (oldPath && sql.includes("SELECT sql FROM main.sqlite_schema") && sql.includes("name = 'novel_chapters'")) {
        throw new Error("fixture disables the optional ordered chapter proof");
      }
      if (sql.startsWith("SELECT COUNT(*) AS count") && sql.includes("FROM novel_chapters WHERE book_id = ?")) {
        if (createShadow) {
          this.exec("CREATE TEMP VIEW novel_chapters AS SELECT * FROM main.novel_chapters");
          createShadow = false;
        }
        if (afterCount) {
          const statement = prepare.call(this, sql, ...args);
          return { get(...parameters) {
            const row = statement.get(...parameters);
            const commit = afterCount;
            afterCount = null;
            commit();
            return row;
          } };
        }
      }
      if (sql.includes("SELECT id, book_id, chapter_index, title, '' AS content") && sql.includes("LIMIT ? OFFSET ?")) {
        this.function("fixture_chapter_page_visit", chapterIndex => { visits++; return Number(chapterIndex !== null); });
        const instrumented = sql.replace("WHERE book_id = ?", "WHERE book_id = ? AND fixture_chapter_page_visit(chapter_index)");
        const db = this;
        const statement = prepare.call(db, instrumented, ...args);
        return { all(...parameters) {
          const plan = statementSql => prepare.call(db, `EXPLAIN QUERY PLAN ${statementSql}`)
            .all(...parameters).map(row => row.detail);
          assert.deepEqual(plan(instrumented), plan(sql), "chapter visit instrumentation preserves the actual query plan");
          return statement.all(...parameters);
        } };
      }
      return prepare.call(this, sql, ...args);
    };
    async function page(params) {
      let wire;
      const url = new URL(`http://fixture/api/novels/${bookId}/catalog?${new URLSearchParams({ limit: 120, ...params })}`);
      visits = 0;
      assert.equal(await routeNovelApi({ method: "GET" }, {}, url, {
        novelStore, sendJson(_res, status, value) { assert.equal(status, 200, value.error); wire = JSON.stringify(value); }
      }), true);
      return { wire, visits };
    }
    for (const [params, beforeVisits, afterVisits] of [
      [{ offset: 0 }, 120, 120], [{ offset: 6000 }, 6120, 6120],
      [{ offset: 11000 }, 11120, 1003], [{ offset: 11000, order: "desc" }, 11120, 1003],
      [{ offset: 11990 }, total, 13], [{ offset: 999999 }, total, 3],
      [{ anchor: 11722 }, 10800, 1323], [{ anchor: 134, order: "desc" }, 12000, 123],
      [{ anchor: 999999 }, total, 3], [{ anchor: 999999, order: "desc" }, 120, 120]
    ]) {
      oldPath = true;
      const before = await page(params);
      oldPath = false;
      const after = await page(params);
      assert.equal(after.wire, before.wire);
      const body = JSON.parse(after.wire);
      assert.deepEqual([body.total, body.filteredTotal], [9, total], "offset uses the exact snapshot count, not stale book metadata");
      if (params.anchor) {
        const descending = params.order === "desc";
        const ordered = descending ? sortedIndexes.toReversed() : sortedIndexes;
        const earlier = ordered.filter(index => descending ? index > params.anchor : index < params.anchor).length;
        const expectedOffset = Math.floor(Math.min(earlier, total - 1) / body.limit) * body.limit;
        assert.equal(body.offset, expectedOffset, `the ${params.order || "asc"} anchor page uses the sorted chapter rank`);
        assert.deepEqual(body.chapters.map(chapter => chapter.index), ordered.slice(expectedOffset, expectedOffset + body.limit));
      }
      assert.deepEqual([before.visits, after.visits], [beforeVisits, afterVisits]);
    }
    const lastPage = { offset: 999999 };
    const beforeCommit = await page(lastPage);
    createShadow = true;
    assert.deepEqual(await page(lastPage), { ...beforeCommit, visits: total }, "a temporary chapter view keeps the original scan");
    afterCount = () => writer.prepare(`INSERT INTO novel_chapters
      (id,book_id,chapter_index,title,content,char_count,updated_at) VALUES (?, ?, 999999, 'new', 'fixture', 7, '2026')`)
      .run(`${bookId}-next`, bookId);
    assert.deepEqual(await page(lastPage), beforeCommit, "count and reversed page share the snapshot across a WAL commit");
    const afterCommit = JSON.parse((await page(lastPage)).wire);
    assert.equal(afterCommit.filteredTotal, total + 1);
    assert.equal(afterCommit.chapters.at(-1).index, 999999);

    const anchorPage = { anchor: 135, order: "desc" };
    const beforeRankChange = await page(anchorPage);
    assert.equal(JSON.parse(beforeRankChange.wire).offset, 11880);
    afterCount = () => writer.prepare("DELETE FROM novel_chapters WHERE book_id=? AND id=?").run(bookId, `${bookId}-next`);
    assert.deepEqual(await page(anchorPage), beforeRankChange, "anchor rank and page share the snapshot during a WAL commit");
    const afterRankChange = JSON.parse((await page(anchorPage)).wire);
    assert.equal(afterRankChange.offset, 11760);
    assert.ok(afterRankChange.chapters.some(chapter => chapter.index === anchorPage.anchor));
  } finally {
    DatabaseSync.prototype.prepare = prepare;
    writer.prepare("DELETE FROM novel_chapters WHERE book_id=?").run(bookId);
    writer.prepare("DELETE FROM novel_books WHERE id=?").run(bookId);
    writer.close();
  }
}

function verifyBookTextSearchMaterialization(dbPath, novelStore, book) {
  const prepare = DatabaseSync.prototype.prepare;
  let chapterRows = 0;
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    const statement = prepare.call(this, sql, ...args);
    if (!sql.includes("SELECT id, chapter_index, title, content") || !sql.includes("FROM novel_chapters")) return statement;
    const iterate = statement.iterate;
    statement.iterate = function* (...params) {
      for (const row of iterate.call(this, ...params)) {
        chapterRows++;
        yield row;
      }
    };
    return statement;
  };
  const search = (query, after = 0) => {
    chapterRows = 0;
    return novelStore.searchBookText(book.id, { query, after, sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision });
  };
  try {
    const missing = search("未曾出现");
    assert.deepEqual(missing.matches, []);
    assert.equal(chapterRows, 0, "no-match Han searches must not materialize any chapter bodies in JavaScript");
    const first = search("远山晨光");
    assert.deepEqual(first.matches.map(row => row.index), Array.from({ length: 20 }, (_, index) => (index + 1) * 9));
    assert.equal(first.nextAfter, 180);
    assert.equal(chapterRows, 21, "a sparse first page reads only its matching chapters and one lookahead match");
    const tail = search("远山晨光", first.nextAfter);
    assert.deepEqual(tail.matches.map(row => row.index), [189, 198, 207, 216, 225, 234, 243]);
    assert.equal(tail.nextAfter, null);
    assert.equal(chapterRows, 7);

    assert.deepEqual(search("缺失的第42页").matches, []);
    assert.equal(chapterRows, 0, "a mixed Han and digit miss stays inside SQLite");
    const expected = Array.from({ length: 245 }, (_, i) => i + 1).filter(index => String(index).startsWith("2"));
    const mixed = search("正文 2");
    assert.deepEqual(mixed.matches.map(row => row.index), expected.slice(0, 20));
    assert.equal(mixed.nextAfter, expected[19]);
    assert.equal(chapterRows, 21, "mixed literals still look ahead by one actual match");
    assert.deepEqual(search("正文 2", mixed.nextAfter).matches.map(row => row.index), expected.slice(20, 40));
    assert.equal(chapterRows, 21);

    // Existing SQLite files can contain text with NULs and values stored as BLOBs.
    const db = new DatabaseSync(dbPath);
    try {
      const update = db.prepare("UPDATE novel_chapters SET content = ? WHERE book_id = ? AND chapter_index = ?");
      update.run("入夜　𠀀星 　晴。abc[.+]", book.id, 242);
      update.run("折叠字母 KELVIN ſOUL 以及 1076。", book.id, 243);
      update.run("前缀\0𠀀星 ASCII Marker", book.id, 244);
      update.run(new Uint8Array([65, 0, 66]), book.id, 245);
    } finally { db.close(); }
    const supplementary = search("𠀀星", 241);
    assert.deepEqual(supplementary.matches.map(row => row.index), [242, 244]);
    const [match] = supplementary.matches;
    assert.deepEqual([match.before, match.match, match.after], ["入夜 ", "𠀀星", " 晴。abc[.+]"]);
    assert.equal(chapterRows, 3, "both SQL candidates and the legacy non-text row keep the JavaScript check");
    const mixedCaseLiteral = search("ABC[.+]", 241);
    assert.deepEqual(mixedCaseLiteral.matches.map(row => [row.index, row.match]), [[242, "abc[.+]"]]);
    assert.equal(chapterRows, 2, "ASCII candidates include the literal hit and legacy non-text row");
    const folded = search("kelvin soul", 241);
    assert.deepEqual(folded.matches.map(row => [row.index, row.match]), [[243, "KELVIN ſOUL"]]);
    assert.equal(chapterRows, 2, "Unicode case folds for ASCII K and S stay eligible");
    const mixedFold = search("折叠字母 kelvin soul", 241);
    assert.deepEqual(mixedFold.matches.map(row => [row.index, row.match]), [[243, "折叠字母 KELVIN ſOUL"]]);
    assert.equal(chapterRows, 2, "the uncased part filters candidates without imposing SQL case folding");
    assert.deepEqual(search("折叠字母 nothing", 241).matches, [], "the uncased part alone is never a match");
    assert.equal(chapterRows, 2);
    assert.deepEqual(search("𠀀星 ascii marker", 241).matches.map(row => row.index), [244], "mixed text after NUL is searchable");
    assert.equal(chapterRows, 3, "both occurrences of 𠀀星 and the non-text candidate are checked");
    const numeric = search("1076", 241);
    assert.deepEqual(numeric.matches.map(row => [row.index, row.match]), [[243, "1076"]]);
    assert.equal(chapterRows, 2);
    const nulTail = search("ascii marker", 243);
    assert.deepEqual(nulTail.matches.map(row => row.index), [244]);
    assert.equal(chapterRows, 2, "the SQLite prefilter keeps candidate text after an embedded NUL");
    assert.deepEqual(search("No ASCII value matches").matches, []);
    assert.equal(chapterRows, 1, "an ASCII miss materializes only the legacy non-text row");
    assert.deepEqual(search("Kelvin", 241).matches.map(row => row.index), [243], "non-ASCII queries retain the JavaScript search path");
    assert.equal(chapterRows, 4);
    assert.deepEqual(search("65", 244).matches, [], "raw bytes must not be searched as comma-separated numbers");
    assert.equal(novelStore.chapterDetail(book.id, 245).chapter.content, "A\0B");
    const legacyHit = search("B", 244).matches;
    assert.deepEqual(legacyHit.map(row => [row.index, row.before, row.match]), [[245, "A\0", "B"]]);
    const download = novelStore.openDownload(book.id);
    try {
      let tail = "";
      for (let chunk = download.nextChunk(); chunk !== null; chunk = download.nextChunk()) tail = chunk;
      assert(tail.endsWith("\n\nAB"), "TXT export reads the same text with the embedded NUL removed");
    } finally { download.close(); }
    const legacy = new DatabaseSync(dbPath);
    try {
      const contents = legacy.prepare("SELECT typeof(content) AS kind, hex(content) AS bytes FROM novel_chapters WHERE book_id = ? AND chapter_index = 245").get(book.id);
      assert.deepEqual({ ...contents }, { kind: "blob", bytes: "410042" }, "reading must not rewrite legacy bytes");
      const set = legacy.prepare("UPDATE novel_chapters SET content = ? WHERE book_id = ? AND chapter_index = ?");
      set.run(new Uint8Array([255, 254, 65]), book.id, 244);
      set.run(Buffer.from("第255站。𠀀星", "utf8"), book.id, 245);
    } finally { legacy.close(); }
    assert.deepEqual(search("255", 243).matches.map(row => row.index), [245], "invalid bytes must not hide valid matches");
    assert.deepEqual(search("𠀀星", 243).matches.map(row => row.index), [245]);
    assert.equal(novelStore.chapterDetail(book.id, 245).chapter.content, "第255站。𠀀星");
  } finally {
    DatabaseSync.prototype.prepare = prepare;
  }
}

async function verifyBookTextSearch(dbPath, novelStore, catalog, longer, replaced) {
  const service = createNovelTextSearch({ dbPath });
  const server = createServer((req, res) => routeNovelApi(req, res, new URL(req.url, "http://fixture"), {
    searchBookText: service.search,
    novelStore,
    sendJson: (response, code, data) => response.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(data)),
    notFound: response => response.writeHead(404).end()
  })).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const search = (book, q, after = 0) => fetch(`${base}/api/novels/${encodeURIComponent(book.id)}/search-text?${new URLSearchParams({
    q, after: String(after), sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision
  })}`);
  try {
    const lookup = (ids, sourceRealm = catalog.book.sourceRealm) => fetch(`${base}/api/novels/bookmarks/books?${new URLSearchParams([
      ["sourceRealm", sourceRealm], ...ids.map(id => ["id", id])
    ])}`);
    const books = await (await lookup([catalog.book.id, longer.book.id, catalog.book.id, "missing"])).json();
    assert.equal(books.sourceRealm, catalog.book.sourceRealm);
    assert.deepEqual(books.books.sort((a, b) => a.id.localeCompare(b.id)), [catalog.book, longer.book]
      .map(({ id, title, catalogRevision }) => ({ id, title, catalogRevision })).sort((a, b) => a.id.localeCompare(b.id)));
    assert.equal((await lookup([catalog.book.id], "server:another-realm")).status, 409);
    assert.equal((await lookup([])).status, 400);
    assert.equal((await lookup(Array(51).fill(catalog.book.id))).status, 400);
    const response = await search(catalog.book, "这是正文");
    assert.equal(response.status, 200);
    const first = await response.json();
    assert.equal(first.bookId, catalog.book.id);
    assert.equal(first.catalogRevision, catalog.book.catalogRevision);
    assert.deepEqual(first.matches.map(row => row.index), Array.from({ length: 20 }, (_, index) => index + 1));
    assert(first.matches.every(row => row.match === "这是正文" && !Object.hasOwn(row, "content")));
    assert.equal(first.nextAfter, 20);
    const second = await (await search(catalog.book, "这是正文", first.nextAfter)).json();
    assert.equal(second.matches[0].index, 21);
    assert.equal(second.nextAfter, 40);
    const tail = await (await search(catalog.book, "这是正文", 240)).json();
    assert.equal(tail.matches.length, 5);
    assert.equal(tail.nextAfter, null);
    const snippet = await (await search(longer.book, "较长正文")).json();
    assert.equal(snippet.matches.length, 1);
    assert(snippet.matches[0].after.endsWith("…") && snippet.matches[0].after.length <= 65);
    assert.deepEqual((await (await search(catalog.book, ".*[ABC]+")).json()).matches, []);
    assert.equal((await search(replaced.book, "正文")).status, 409);
    assert.equal((await search({ ...catalog.book, sourceRealm: "server:changed" }, "正文")).status, 409);
    assert.equal((await search({ ...catalog.book, id: "missing" }, "正文")).status, 404);
    assert.equal((await search(catalog.book, "")).status, 400);
    assert.equal((await search(catalog.book, "正文", -1)).status, 400);
  } finally {
    await service.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }

  const limited = createNovelTextSearch({ dbPath, capacity: 1 });
  const abort = new AbortController();
  const pending = limited.search(catalog.book.id, { query: "这是正文" }, { signal: abort.signal });
  const canceled = assert.rejects(pending, { statusCode: 503 });
  await assert.rejects(limited.search(catalog.book.id, { query: "正文" }), { statusCode: 503 });
  abort.abort();
  await canceled;
  await limited.stop();
  await assert.rejects(limited.search(catalog.book.id, { query: "正文" }), { statusCode: 503 });
  limited.start();
  try { assert.equal((await limited.search(catalog.book.id, { query: "正文" })).matches.length, 20); }
  finally { await limited.stop(); }
  console.log("novel whole-book search: worker, HTTP, identity, pagination, snippets, cancellation and capacity passed");
}
