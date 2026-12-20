import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createNovelStore } from "../src/modules/novels/server/store.js";
import { routeNovelApi } from "../src/modules/novels/server/routes.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

// Actual Android index/app/registry/adapter, IndexedDB, full factory and CSS.
// The private HTTP server supplies synthetic JSON only. Covers are the actual
// text-based novel covers; this suite makes no image decoding claim.
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const www = path.join(project, "android-client/www");
const casePattern = process.argv.find(value => value.startsWith("--case="))?.slice(7) || "";
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert.ok(executablePath, "installed private Chromium required");
const realm = "server:00000000-0000-4000-8000-000000000001";
const failures = [], surfaces = [];
let browser, sequence = 0;
function book(index, changes = {}) {
  return { id: `book-${String(index).padStart(5, "0")}`, title: `合成小说 ${String(index).padStart(5, "0")}`,
    author: `合成作者 ${index % 30}`, category: index % 2 ? "科幻" : "历史", chapterCount: 20 + index,
    charCount: 200000 + index * 1000, sizeBytes: 600000 + index * 3000,
    updatedAt: new Date(Date.UTC(2026, 10, 5) - index * 1000).toISOString(), sourceRealm: realm,
    catalogRevision: `synthetic-${index}`, summary: "合成故事简介。".repeat(24), status: "ok", ...changes };
}
const pool = count => Array.from({ length: count }, (_, index) => book(index));
function startup() {
  localStorage.setItem("fanhao.serverUrl", location.origin);
  localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "novels", params: {} }));
  window.__novelAudit = {};
}
function instrument(source, url) {
  if (url === "/app.js") {
    const marker = "function createAndroidModuleHost() {\n  return Object.freeze({";
    assert.equal(source.split(marker).length, 2);
    return source.replace(marker, "function createAndroidModuleHost() {\n  return window.__novelAudit.host = Object.freeze({");
  }
  if (url !== "/modules/novels/novel-views.js") return source;
  const start = "export function createNovelViews(context) {";
  assert.equal(source.split(start).length, 2);
  return source.replace(start, `${start}\n  window.__novelAudit.read = () => ({ page: novelPage, listState });`);
}
async function surface() {
  const cases = new Map();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), f = cases.get(req.headers["x-fixture-case"]);
    const send = (body, type = "application/json", status = 200) => { if (!res.destroyed) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } };
    try {
      const apiPath = url.pathname;
      if (apiPath.startsWith("/api/")) {
        assert.ok(f); const record = { path: apiPath, query: Object.fromEntries(url.searchParams), rows: 0 };
        f.requests.push(record); let payload = {};
        if (apiPath === "/api/novels" && f.novelStore) {
          await routeNovelApi(req, res, url, { novelStore: f.novelStore, sendJson(_res, status, data) {
            assert.equal(status, 200);
            record.rows = data.books.length;
            payload = data;
          } });
        } else if (apiPath === "/api/novels") {
          const books = f.books;
          const limit = Math.min(5000, Number(url.searchParams.get("limit") || 80)), offset = Number(url.searchParams.get("offset") || 0);
          payload = { books: books.slice(offset, offset + limit), total: books.length, limit, offset, nextOffset: Math.min(books.length, offset + limit),
            sourceRealm: f.realm, listRevision: f.revision,
            summary: { totals: { books: f.books.length }, categories: [{ name: "科幻", count: Math.floor(f.books.length / 2) }, { name: "历史", count: Math.ceil(f.books.length / 2) }] },
            facets: [{ name: "科幻", count: Math.floor(f.books.length / 2) }, { name: "历史", count: Math.ceil(f.books.length / 2) }] };
          payload.books = payload.books.map(item => ({ ...item, sourceRealm: payload.sourceRealm }));
          record.rows = payload.books.length;
        } else if (/^\/api\/novels\/[^/]+(?:\/catalog|\/chapters\/\d+)?$/.test(apiPath)) {
          const id = decodeURIComponent(apiPath.split("/")[3]), item = f.books.find(item => item.id === id) || book(0);
          const chapters = Array.from({ length: item.chapterCount }, (_, index) => ({ id: `${id}-c${index + 1}`, index: index + 1, title: `章节 ${index + 1}`, charCount: 500 }));
          const index = Number(apiPath.split("/")[5] || 1), chapter = { ...chapters[index - 1], content: "合成正文。\n".repeat(30) };
          payload = { book: item, chapters, chapter, prev: chapters[index - 2] || null, next: chapters[index] || null, sourceRealm: f.realm, catalogRevision: item.catalogRevision };
        } else if (apiPath === "/api/library") payload = { people: [], works: [], totals: { people: 0, works: 0, videos: 0, infoFiles: 0 }, user: { favorites: [], historyCount: 0 }, availableRoots: [], access: { mode: "loopback" } };
        else if (apiPath === "/api/modules") payload = { modules: [] };
        else if (apiPath === "/api/accounts/status") payload = { user: f.accountId ? { id: f.accountId, username: "Synthetic" } : null, accountLoginRequired: false, registrationEnabled: true };
        else if (apiPath === "/api/auth/status") payload = { authenticated: Boolean(f.accountId), user: f.accountId ? { id: f.accountId, username: "Synthetic" } : null };
        else if (apiPath === "/api/history") payload = { works: [], total: 0 };
        else if (apiPath === "/api/favorites/folders") payload = { folders: [] };
        else if (apiPath === "/api/system/control") payload = { ok: true, platform: "unsupported", actions: [] };
        else if (apiPath === "/api/android/update") payload = { available: false, versionCode: 0 };
        else if (apiPath.endsWith("/summary")) payload = { totals: {}, items: [], channels: [] };
        else failures.push(`unexpected API ${apiPath}`);
        send(JSON.stringify(payload)); return;
      }
      if (url.pathname === "/favicon.ico") return send("", "image/x-icon", 204);
      const relative = url.pathname === "/" ? "/index.html" : url.pathname, target = path.resolve(www, `.${relative}`);
      assert.ok(target.startsWith(`${www}${path.sep}`));
      let body = fs.readFileSync(target);
      if (relative === "/app.js" || relative === "/modules/novels/novel-views.js") body = instrument(body.toString().replaceAll("\r\n", "\n"), relative);
      if (relative === "/index.html") body = body.toString().replace("<head>", `<head><script>(${startup.toString()})()</script>`);
      send(body, relative.endsWith(".js") ? "text/javascript" : relative.endsWith(".css") ? "text/css" : relative.endsWith(".html") ? "text/html" : "application/octet-stream");
    } catch (error) { failures.push(`${url.pathname}: ${error.message}`); send(error.message, "text/plain", 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const result = { base, async open(count = 240, prepareBooks) {
    const id = `case-${++sequence}`, f = { id, books: pool(count), realm, revision: "synthetic-1", requests: [] };
    prepareBooks?.(f.books);
    cases.set(id, f); f.context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, extraHTTPHeaders: { "X-Fixture-Case": id } });
    f.page = await f.context.newPage(); f.page.on("pageerror", error => failures.push(error.message));
    await f.page.route(new RegExp(`^https?://(?!127\\.0\\.0\\.1:${server.address().port}(?:/|$))`), route => route.abort());
    await f.page.goto(base, { waitUntil: "networkidle" }); await ready(f.page, Math.min(80, count)); return f;
  }, async close() { await new Promise(resolve => server.close(resolve)); } };
  surfaces.push(result); return result;
}
async function ready(page, count) {
  await page.waitForFunction(count => document.querySelectorAll("#viewContent .novel-mobile-list > .novel-mobile-card").length === count
    && !document.querySelector("#viewContent .novel-mobile-load-more:disabled") && !__novelAudit.read().page?.collectionPending, count, { timeout: 30000 });
  await frames(page);
}
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const listRequests = f => f.requests.filter(record => record.path === "/api/novels");
async function more(f, count) { await f.page.locator("#viewContent .novel-mobile-load-more").click(); await ready(f.page, count); }
async function navigate(f, view, params = {}) {
  await f.page.evaluate(({ view, params }) => __novelAudit.host.navigation.showView(view, params), { view, params });
  await f.page.waitForFunction(view => __novelAudit.host.navigation.currentView() === view, view);
}
async function largeLibrary(surface) {
  const fixture = createVerifiedTempDir("fanhao-android-novel-list-");
  const dbPath = path.join(fixture.tempDir, "library.sqlite");
  const f = await surface.open();
  try {
    f.novelStore = createNovelStore({ dbPath });
    f.novelStore.summary();
    const database = new DatabaseSync(dbPath);
    try {
      database.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<5001)
        INSERT INTO novel_books(id,title,author,source_root,source_path,relative_path,file_name,updated_at)
        SELECT printf('book-%05d',n),printf('Title %05d',n),'Fixture','Test','src'||n,'rel'||n,'file'||n,'2026-01' FROM seq`);
    } finally { database.close(); }
    // Jump to the last complete page using the same range restored on return from a reader.
    await navigate(f, "history");
    await f.page.evaluate(() => { __novelAudit.read().listState.remoteLimit = 4960; });
    await navigate(f, "novels");
    await ready(f.page, 4960);
    await more(f, 5001);
    const check = async () => {
      const ids = await f.page.evaluate(() => __novelAudit.read().page.remoteData.books.map(book => book.id));
      assert.equal(new Set(ids).size, 5001);
      assert.equal(ids.at(-1), "book-05001");
      assert.equal(await f.page.locator(".novel-mobile-load-more").count(), 0);
    };
    await check();
    assert.equal(listRequests(f).at(-1).query.offset, "4960");
    assert.equal(listRequests(f).at(-1).rows, 41);
    await navigate(f, "history");
    await navigate(f, "novels");
    await ready(f.page, 5001);
    await check();
    assert.deepEqual(listRequests(f).slice(-2).map(item => item.rows), [5000, 1]);
  } finally {
    await f.context.close();
    f.novelStore?.invalidate();
    fixture.cleanup();
  }
}
async function localReadingState(surface) {
  const f = await surface.open(2);
  const { page } = f;
  const source = name => page.getByRole("button", { name, exact: true });
  const filter = page.getByRole("combobox", { name: "阅读进度" });
  const cards = page.locator(".novel-mobile-list .novel-mobile-card-body strong");
  async function titles(expected) {
    await ready(page, expected.length);
    assert.deepEqual((await cards.allTextContents()).sort(), [...expected].sort());
  }
  try {
    await page.evaluate(async () => {
      const { saveLocalNovelEntry, saveLocalNovelProgress } = await import("/js/local-novels.js");
      window.__shelfFixture = new Map();
      for (const [key, title, category, index, ratio] of [
        ["unread", "本机未读", "历史", 0, 0],
        ["early", "读完首章", "历史", 1, 1],
        ["late", "在读末章", "历史", 2, .999],
        ["finished", "整本读完", "科幻", 2, 1],
        ["review", "等待确认", "科幻", 2, .9]
      ]) {
        const id = `local:reading-state-${key}`;
        const entry = { book: { id, title, category, sourceType: "local-file" }, chapters: [
          { index: 1, title: "合成首章", content: "唯一的首章正文。" },
          { index: 2, title: "合成末章", content: "唯一的末章正文。" }
        ] };
        const saved = await saveLocalNovelEntry(entry);
        __shelfFixture.set(key, { id, generation: saved.generation, saveLocalNovelProgress });
        if (index) {
          const progress = await saveLocalNovelProgress(id, { chapterIndex: index, scrollRatio: ratio }, { expectedGeneration: saved.generation });
          if (!progress?.book.progress) throw new Error("Synthetic reading progress was not saved");
        }
        if (key === "review") {
          entry.chapters[1].content = "重新导入后，正文有变化。";
          const replacement = await saveLocalNovelEntry(entry, { expectedGeneration: saved.generation });
          if (replacement?.book.progressRecovery?.status !== "needs_review") throw new Error("Synthetic reading recovery was not created");
        }
      }
    });
    await source("手机离线").click();
    await titles(["本机未读", "读完首章", "在读末章", "整本读完", "等待确认"]);
    const requests = listRequests(f).length;
    await filter.selectOption("unread"); await titles(["本机未读"]);
    await filter.selectOption("reading"); await titles(["读完首章", "在读末章"]);
    await filter.selectOption("finished"); await titles(["整本读完"]);
    await filter.selectOption("review"); await titles(["等待确认"]);
    assert.equal(listRequests(f).length, requests, "offline filters never request the bookstore");

    await filter.selectOption("finished"); await titles(["整本读完"]);
    await source("电脑书库").click(); await ready(page, 2);
    await page.evaluate(async () => {
      const { id, generation, saveLocalNovelProgress } = __shelfFixture.get("late");
      await saveLocalNovelProgress(id, { chapterIndex: 2, scrollRatio: 1 }, { expectedGeneration: generation });
    });
    await source("手机离线").click(); await titles(["整本读完", "在读末章"]);
  } finally { await f.context.close(); }
}
async function nativeSurface(surface) {
  const f = await surface.open(160, ([first]) => {
    first.progress = { chapterIndex: 7, chapterId: `${first.id}-c7`, scrollRatio: 0.4, catalogRevision: first.catalogRevision };
  });
  try {
    await f.page.locator(".novel-mobile-book-read").first().click();
    await f.page.waitForFunction(() => __novelAudit.host.navigation.currentView() === "novelReader");
    const params = await f.page.evaluate(() => __novelAudit.host.navigation.currentParams());
    assert.equal(params.id, "book-00000");
    assert.equal(params.chapterIndex, "7", "the separate reading control must open the saved chapter");
  } finally {
    await f.context.close();
  }
}
try {
  browser = await chromium.launch({ headless: true, executablePath });
  const nextSurface = await surface();
  let groups = 0;
  for (const [name, run] of [
    ["large-library", () => largeLibrary(nextSurface)],
    ["local-reading-state", () => localReadingState(nextSurface)],
    ["native", () => nativeSurface(nextSurface)]
  ]) if (!casePattern || name.includes(casePattern)) { await run(); groups++; console.log(`PASS ${name}`); }
  assert.ok(groups > 0, "case selector must execute an actual-entry group");
  assert.deepEqual(failures, []);
  console.log(`Android novel list rendering passed (${groups} actual-entry groups; synthetic data only)`);
} finally {
  await browser?.close();
  for (const owner of surfaces) await owner.close();
}
