import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright-core";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const www = path.join(project, "android-client/www");
const pattern = process.argv.find(value => value.startsWith("--case="))?.slice(7) || "";
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert.ok(executablePath, "installed Chrome or Edge required");
const failures = [], surfaces = []; let browser, sequence = 0, comparisons = 0, groups = 0;
function comic(count = 1000, id = "comic-a") {
  return { id, title: `合成漫画 ${id}`, site: "synthetic", category: "合成", chapterCount: count, doneChapterCount: count, imageCount: count * 12,
    description: "合成长简介。".repeat(30), updatedAt: "2026-11-05", coverUrl: "/synthetic/cover.svg",
    chapters: Array.from({ length: count }, (_, i) => ({ index: i + 1, title: `合成章节 ${String(i + 1).padStart(5, "0")}`,
      imageCount: 12, downloadedCount: i % 7 ? 12 : 0, status: i % 7 ? "complete" : "pending", coverUrl: `/synthetic/${i}.svg` })) };
}
function startup() {
  localStorage.setItem("fanhao.serverUrl", location.origin);
  localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "mangaDetail", params: { id: "comic-a" } }));
  const records = {};
  for (let i = 0; i < 60; i++) records[i ? `synthetic-${i}` : "comic-a"] = { chapterIndex: 1 + i, chapterTitle: `合成进度 ${i}`, pageIndex: 7, pageTotal: 12, updatedAt: "2026-11-05", source: location.origin, owner: "guest" };
  localStorage.setItem("fanhao.android.mangaReadingProgress.v1", JSON.stringify(records));
  window.__mangaAudit = { realm: `${Date.now()}:${Math.random()}`, host: null, comic: null };
  const fetch = window.fetch.bind(window);
  window.fetch = (input, options = {}) => fetch(input, __mangaAudit.ignoreAbort ? { ...options, signal: undefined } : options);
}
function instrument(source, url) {
  if (url === "/app.js") {
    const marker = "function createAndroidModuleHost() {\n  return Object.freeze({";
    assert.equal(source.split(marker).length, 2);
    return source.replace(marker, "function createAndroidModuleHost() {\n  window.__mangaAudit.updateServer = updateServer;\n  return window.__mangaAudit.host = Object.freeze({");
  }
  const render = /  function renderMangaComic\(comic = \{\}, cacheEntry = null, update = null(?:, owner = mountedMangaDetail)?\) \{/g;
  assert.equal([...source.matchAll(render)].length, 1);
  source = source.replace(render, value => `${value}\n    window.__mangaAudit.comic = comic;`);
  return source;
}
async function surface() {
  const cases = new Map(), held = new Set();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), f = cases.get(req.headers["x-fixture-case"]);
    const send = (body, type = "application/json", status = 200) => { if (!res.destroyed) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } };
    try {
      const p = url.pathname.replace(/^\/source-two/, "");
      if (p.startsWith("/api/")) {
        assert.ok(f); assert.equal(req.method, "GET", "stale controls cannot dispatch a mutation through the synthetic API");
        const record = { path: p, query: Object.fromEntries(url.searchParams), chapters: 0 }; f.requests.push(record); let payload = {};
        if (/^\/api\/manga\/comic-[ab]$/.test(p)) {
          const value = p.endsWith("comic-b") ? f.other : f.comic;
          payload = { comic: value, update: f.update }; record.chapters = value.chapters.length;
        } else if (/^\/api\/manga\/comic-[ab]\/chapters\/\d+$/.test(p)) {
          const index = Number(p.split("/").at(-1)); payload = { comic: f.comic, chapter: { ...f.comic.chapters[index - 1], images: [{ index: 1, name: "合成页", url: "/synthetic/page.svg" }], navigation: { position: index, total: f.comic.chapters.length } } };
        } else if (p === "/api/library") payload = { people: [], works: [], totals: { people: 0, works: 0, videos: 0, infoFiles: 0 }, user: { favorites: [], historyCount: 0 }, availableRoots: [], access: { mode: "loopback" } };
        else if (p === "/api/modules") payload = { modules: [] };
        else if (p === "/api/accounts/status") payload = { user: f.accountId ? { id: f.accountId, username: "Synthetic" } : null, accountLoginRequired: false, registrationEnabled: true };
        else if (p === "/api/auth/status") payload = { authenticated: Boolean(f.accountId), user: f.accountId ? { id: f.accountId, username: "Synthetic" } : null };
        else if (p === "/api/history") payload = { works: [], total: 0 };
        else if (p === "/api/favorites/folders") payload = { folders: [] };
        else if (p === "/api/system/control") payload = { ok: true, platform: "unsupported", actions: [] };
        else if (p === "/api/android/update") payload = { available: false, versionCode: 0 };
        else if (p.endsWith("/summary")) payload = { totals: {}, items: [], channels: [] };
        else failures.push(`unexpected API ${p}`);
        const body = JSON.stringify(payload); if (record.chapters) record.bytes = Buffer.byteLength(body);
        const gate = f.holds.find(gate => !gate.used && gate.match(url));
        if (gate) { gate.used = true; held.add(gate); gate.requested(); await gate.promise; held.delete(gate); if (gate.error) return send(JSON.stringify({ error: gate.error }), "application/json", 503); }
        if (f.offline && record.chapters) return send(JSON.stringify({ error: "合成持续离线" }), "application/json", 503);
        return send(body);
      }
      if (p.startsWith("/synthetic/")) return send('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="340"><rect width="240" height="340" fill="#759477"/></svg>', "image/svg+xml");
      if (p === "/favicon.ico") return send("", "image/x-icon", 204);
      const relative = url.pathname === "/" ? "/index.html" : url.pathname, target = path.resolve(www, `.${relative}`); assert.ok(target.startsWith(`${www}${path.sep}`));
      let body = fs.readFileSync(target);
      if (relative === "/app.js" || relative === "/platform/content-index/channel-views.js") body = instrument(body.toString().replaceAll("\r\n", "\n"), relative);
      if (relative === "/index.html") body = body.toString().replace("<head>", `<head><script>(${startup.toString()})()</script>`);
      send(body, relative.endsWith(".js") ? "text/javascript" : relative.endsWith(".css") ? "text/css" : relative.endsWith(".html") ? "text/html" : "application/octet-stream");
    } catch (error) { failures.push(`${url.pathname}: ${error.message}`); send(error.message, "text/plain", 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const result = { base, async open(count = 1000) {
    const id = `case-${++sequence}`, f = { id, comic: comic(count), other: comic(count, "comic-b"), update: { status: "idle" }, requests: [], holds: [] };
    cases.set(id, f); f.context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, extraHTTPHeaders: { "X-Fixture-Case": id } });
    f.page = await f.context.newPage(); f.page.on("pageerror", error => failures.push(error.message));
    await f.page.route(new RegExp(`^https?://(?!${host.replaceAll(".", "\\.")}:${server.address().port}(?:/|$))`), route => route.abort());
    await f.page.goto(base, { waitUntil: "networkidle" }); await ready(f.page, Math.min(count, 120)); return f;
  }, async close() { for (const gate of held) gate.release(); await new Promise(resolve => server.close(resolve)); } };
  surfaces.push(result); return result;
}
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function ready(page, count, cached = false) {
  await page.waitForFunction(({ count, cached }) => document.querySelectorAll("#viewContent .manga-chapter-card").length === count
    && !document.querySelector("#viewContent .channel-more:disabled") && (cached || !document.querySelector("#viewMeta").textContent.includes("缓存")), { count, cached }, { timeout: 30000 });
  await frames(page);
  await page.waitForFunction(() => { const cover = document.querySelector("#viewContent .manga-detail-cover"); return !cover
    || cover.tagName === "IMG" && cover.complete && cover.naturalWidth > 0; }, null, { timeout: 10000 });
}
async function snapshot(page) {
  return page.evaluate(() => ({
    view: __mangaAudit.host.navigation.currentView(), params: __mangaAudit.host.navigation.currentParams(), comic: __mangaAudit.comic,
    more: Boolean(document.querySelector("#viewContent .channel-more"))
  }));
}
function compare(actual, expected, label) {
  const same = isDeepStrictEqual(actual, expected);
  assert.ok(same, label); comparisons++;
}
const details = f => f.requests.filter(request => request.chapters);
async function more(f, count) { await f.page.evaluate(() => document.querySelector("#viewContent .channel-more").click()); await ready(f.page, count); }
function hold(f, match, error = "") { let release, requested; const gate = { match, error, used: false, promise: new Promise(resolve => { release = resolve; }), request: new Promise(resolve => { requested = resolve; }) }; gate.release = release; gate.requested = requested; f.holds.push(gate); return gate; }
async function navigate(f, view, params = {}) { await f.page.evaluate(({ view, params }) => __mangaAudit.host.navigation.showView(view, params), { view, params }); }
async function cacheAndRetry(surface) {
  const f = await surface.open();
  try {
    const gate = hold(f, url => url.pathname === "/api/manga/comic-a", "合成离线");
    await f.page.evaluate(() => document.querySelector(".channel-more").focus()); await f.page.keyboard.press(" "); await gate.request;
    await f.page.waitForFunction(() => document.querySelectorAll("#viewContent .manga-chapter-card").length === 840);
    assert.equal(await f.page.locator("#viewContent .channel-more").isDisabled(), true, "cached reveal keeps the fresh request pending fence");
    gate.release(); await ready(f.page, 840, true);
    assert.match(await f.page.locator(".manga-cache-notice").textContent(), /当前书籍资料和目录来自手机缓存/);
    await more(f, 1000); assert.equal(await f.page.locator(".manga-cache-notice").count(), 0, "a new successful reveal removes an obsolete offline notice");
  } finally { for (const gate of f.holds) gate.release(); await f.context.close(); }
  const fresh = await surface.open();
  try {
    await fresh.page.evaluate(async () => { const { clearCachedJsonByPrefix } = await import("/js/cache.js"); await clearCachedJsonByPrefix(location.origin, "/api/manga/comic-a"); });
    const gate = hold(fresh, url => url.pathname === "/api/manga/comic-a", "合成纯失败");
    await fresh.page.evaluate(() => document.querySelector(".channel-more").click()); await gate.request; gate.release();
    await fresh.page.waitForFunction(() => document.querySelector(".channel-more")?.textContent.includes("重试"));
    assert.equal(await fresh.page.locator(".manga-chapter-card").count(), 120);
    await more(fresh, 840); assert.equal(details(fresh).length, 3, "a pure failure retries the same reveal target and still performs its original GET");
  } finally { for (const gate of fresh.holds) gate.release(); await fresh.context.close(); }
}
async function networkBeforeCache(surface) {
  for (const offline of [false, true]) {
    const f = await surface.open(200);
    const path = "/api/manga/comic-a", cachedTitle = f.comic.title;
    try {
      await f.page.waitForFunction(async ({ path, cachedTitle }) => {
        const resource = performance.getEntriesByType("resource").find(entry => new URL(entry.name).pathname === "/js/cache.js");
        const { readCachedJson } = await import(resource.name);
        return (await readCachedJson(location.origin, path))?.payload?.comic?.title === cachedTitle;
      }, { path, cachedTitle });
      f.comic.title = "电脑端当前漫画标题";
      f.offline = offline;
      await f.page.evaluate(path => {
        const get = IDBObjectStore.prototype.get;
        const gate = new Promise(resolve => { __mangaAudit.releaseCacheRead = resolve; });
        IDBObjectStore.prototype.get = function (key) {
          const request = get.call(this, key);
          if (this.transaction.db.name !== "fanhao-android-cache" || !String(key).endsWith(` ${path}`)) return request;
          IDBObjectStore.prototype.get = get;
          const held = {};
          request.addEventListener("success", async () => {
            held.result = request.result;
            __mangaAudit.cacheReadHeld = Boolean(held.result);
            await gate;
            held.onsuccess?.();
          });
          return held;
        };
      }, path);
      await navigate(f, "history");
      const network = f.page.waitForResponse(response => new URL(response.url()).pathname === path, { timeout: 5000 });
      await f.page.evaluate(() => { __mangaAudit.host.navigation.showView("mangaDetail", { id: "comic-a" }); });
      const response = await network.catch(error => { throw new Error("manga detail must request the server before its cached read is released", { cause: error }); });
      await f.page.waitForFunction(() => __mangaAudit.cacheReadHeld);
      const title = f.page.locator(".manga-detail-body > strong");
      if (offline) {
        assert.equal(response.status(), 503);
        await f.page.evaluate(() => __mangaAudit.releaseCacheRead());
        await ready(f.page, 120, true);
        assert.equal(await title.textContent(), cachedTitle);
        assert.match(await f.page.locator(".manga-cache-notice").textContent(), /当前书籍资料和目录来自手机缓存/);
      } else {
        assert.equal(response.status(), 200);
        await ready(f.page, 120);
        assert.equal(await title.textContent(), f.comic.title);
        await f.page.evaluate(() => __mangaAudit.releaseCacheRead());
        await frames(f.page);
        assert.equal(await title.textContent(), f.comic.title, "late cache must not replace a published manga detail");
      }
      assert.equal(details(f).length, 2, "each manga detail opening makes one GET");
    } finally {
      await f.page.evaluate(() => __mangaAudit.releaseCacheRead?.());
      await f.context.close();
    }
  }
}
async function fullResetIntent(surface) {
  const f = await surface.open();
  try {
    await f.page.evaluate(() => {
      window.scrollTo({ top: 500, behavior: "instant" }); document.querySelector(".channel-more").focus({ preventScroll: true });
      __mangaAudit.oldCard = document.querySelector(".manga-chapter-card"); __mangaAudit.oldMore = document.querySelector(".channel-more"); __mangaAudit.oldSummary = document.querySelector(".manga-detail-summary");
    });
    f.comic.chapters[0].title = "响应更新旧章节";
    const gate = hold(f, url => url.pathname === "/api/manga/comic-a");
    await f.page.keyboard.press("Enter"); await gate.request;
    await f.page.mouse.wheel(0, -180); await frames(f.page);
    const y = await f.page.evaluate(() => scrollY);
    gate.release(); await ready(f.page, 840);
    assert.ok(Math.abs(await f.page.evaluate(() => scrollY) - y) <= 1, "a fresh changed snapshot preserves the current viewport after a held-request gesture");
    const requests = details(f).length, state = await snapshot(f.page);
    await f.page.evaluate(() => {
      __mangaAudit.oldCard.hidden = true; document.querySelector(".manga-chapter-list").append(__mangaAudit.oldCard);
      const holder = document.createElement("div"); holder.hidden = true; holder.append(__mangaAudit.oldMore, __mangaAudit.oldSummary); document.body.append(holder);
      __mangaAudit.oldCard.querySelector("button").click(); __mangaAudit.oldCard.querySelector("a")?.click();
      __mangaAudit.oldMore.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      for (const button of __mangaAudit.oldSummary.querySelectorAll("button")) button.click();
    });
    assert.equal(await f.page.evaluate(() => __mangaAudit.oldCard.isConnected && __mangaAudit.oldCard.parentElement === document.querySelector(".manga-chapter-list")), true);
    await f.page.evaluate(() => __mangaAudit.oldCard.remove()); await frames(f.page);
    assert.equal(details(f).length, requests); compare(await snapshot(f.page), state, "retired chapters/anchors/More/summary cannot revive after reset");
  } finally { for (const gate of f.holds) gate.release(); await f.context.close(); }
}
async function retirement(surface) {
  for (const change of ["comic", "reopen", "source"]) {
    const f = await surface.open();
    try {
      await f.page.evaluate(() => { __mangaAudit.ignoreAbort = true; __mangaAudit.oldList = document.querySelector(".manga-chapter-list"); __mangaAudit.oldMore = document.querySelector(".channel-more"); });
      const gate = hold(f, url => url.pathname === "/api/manga/comic-a");
      const requested = f.page.waitForRequest(request => new URL(request.url()).pathname === "/api/manga/comic-a");
      await f.page.evaluate(() => document.querySelector(".channel-more").click()); await gate.request;
      const request = await requested;
      const finished = Promise.race(["requestfinished", "requestfailed"].map(event => f.page.waitForEvent(event, { predicate: value => value === request, timeout: 10000 })));
      if (change === "comic") await navigate(f, "mangaDetail", { id: "comic-b" });
      if (change === "reopen") { await navigate(f, "history"); await navigate(f, "mangaDetail", { id: "comic-a" }); }
      if (change === "source") await f.page.evaluate(base => { __mangaAudit.updateServer(`${base}/source-two`); __mangaAudit.host.ui.renderCurrentView(); }, surface.base);
      await ready(f.page, 120); const state = await snapshot(f.page), requests = details(f).length;
      await f.page.evaluate(() => {
        const holder = document.createElement("div"); holder.hidden = true;
        holder.append(__mangaAudit.oldList, __mangaAudit.oldMore); document.body.append(holder);
        __mangaAudit.oldList.querySelector("button").click(); __mangaAudit.oldList.querySelector("a")?.click();
        __mangaAudit.oldMore.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      gate.release(); await finished; await frames(f.page);
      assert.equal(details(f).length, requests); compare(await snapshot(f.page), state, `${change} fences old controls and an ignored-abort response`);
    } finally { for (const gate of f.holds) gate.release(); await f.context.close(); }
  }
}
async function automaticRecovery(surface) {
  const failed = await surface.open();
  try {
    await failed.page.evaluate(async () => { const { clearCachedJsonByPrefix } = await import("/js/cache.js"); await clearCachedJsonByPrefix(location.origin, "/api/manga/comic-a"); });
    failed.offline = true;
    const gate = hold(failed, url => url.pathname === "/api/manga/comic-a", "合成自动离线");
    await failed.page.evaluate(() => window.scrollTo({ top: document.querySelector(".channel-more").offsetTop - 300, behavior: "instant" }));
    await gate.request; gate.release();
    await failed.page.waitForFunction(() => document.querySelector(".channel-more")?.textContent.includes("重试"));
    assert.equal(await failed.page.locator(".manga-chapter-card").count(), 120);
    assert.equal(await failed.page.evaluate(() => document.querySelector(".channel-more").getBoundingClientRect().top < innerHeight + 1600), true);
    const requests = details(failed).length;
    // Observe the real 120/420/900ms auto-load rechecks while More remains in range.
    await failed.page.waitForTimeout(1200);
    assert.equal(details(failed).length, requests, "a pure failed reveal pauses automatic retries");
    failed.offline = false; await more(failed, 840);
    assert.equal(details(failed).length, requests + 1, "manual retry keeps the original target after automatic failure");
  } finally { for (const gate of failed.holds) gate.release(); await failed.context.close(); }
  const pending = await surface.open();
  try {
    await pending.page.evaluate(() => { const key = "fanhao.android.mangaReadingProgress.v1", values = JSON.parse(localStorage.getItem(key)); values["comic-a"].chapterIndex = 2; localStorage.setItem(key, JSON.stringify(values)); });
    const gate = hold(pending, url => url.pathname === "/api/manga/comic-a");
    await pending.page.evaluate(() => document.querySelector(".channel-more").click()); await gate.request;
    await pending.page.waitForFunction(() => document.querySelectorAll("#viewContent .manga-chapter-card").length === 840);
    await pending.page.evaluate(() => window.scrollTo({ top: document.querySelector(".channel-more").offsetTop - 300, behavior: "instant" }));
    await pending.page.waitForTimeout(1100);
    assert.equal(details(pending).length, 2, "a cached-reset More waits on the existing slow request");
    assert.equal(await pending.page.locator(".channel-more").isDisabled(), true);
    gate.release(); await ready(pending.page, 1000);
    assert.equal(details(pending).length, 3, "normal auto reveal resumes after a slow same-signature fresh response without another gesture");
  } finally { for (const gate of pending.holds) gate.release(); await pending.context.close(); }
}
async function accountChange(surface) {
  const f = await surface.open();
  try {
    const previousRealm = await f.page.evaluate(() => __mangaAudit.realm);
    const nativeAuth = () => { globalThis.Capacitor = { Plugins: { FanHaoAuth: {
      getSession: async () => ({ token: localStorage.getItem("synthetic.fixture.session") || "" }),
      loginAccount: async () => { localStorage.setItem("synthetic.fixture.session", "usr.synthetic_A"); return { token: "usr.synthetic_A" }; }
    } } }; };
    await f.context.addInitScript(nativeAuth); await f.page.evaluate(nativeAuth);
    await f.page.evaluate(() => { __mangaAudit.ignoreAbort = true; });
    const gate = hold(f, url => url.pathname === "/api/manga/comic-a");
    await f.page.evaluate(() => document.querySelector(".channel-more").click()); await gate.request;
    f.accountId = "syntheticA"; f.comic.title = "新账号的合成漫画";
    const navigation = f.page.waitForNavigation({ waitUntil: "networkidle" });
    const auth = f.page.evaluate(async () => {
      const { authenticateAccount } = await import("/js/server-auth.js"); const { fetchJson } = await import("/js/api.js");
      await authenticateAccount(location.origin, "login", { username: "Synthetic" }); await fetchJson(location.origin, "/api/accounts/status");
    }).catch(error => assert.match(error.message, /Execution context was destroyed|navigation/));
    await Promise.all([navigation, auth]); await ready(f.page, 120);
    assert.notEqual(await f.page.evaluate(() => __mangaAudit.realm), previousRealm);
    assert.equal((await snapshot(f.page)).comic.title, f.comic.title);
    gate.release(); await frames(f.page); await more(f, 840);
    assert.equal((await snapshot(f.page)).comic.title, f.comic.title, "native account preparation leaves the new account's More usable");
  } finally { for (const gate of f.holds) gate.release(); await f.context.close(); }
}
try {
  browser = await chromium.launch({ headless: true, executablePath });
  const nextLan = await surface();
  for (const [name, run] of [
    ["cache", () => cacheAndRetry(nextLan)], ["network-before-cache", () => networkBeforeCache(nextLan)],
    ["intent", () => fullResetIntent(nextLan)], ["retirement", () => retirement(nextLan)],
    ["auto", () => automaticRecovery(nextLan)], ["account", () => accountChange(nextLan)]]) {
    if (!pattern || name === pattern) { await run(); groups++; console.log(`PASS ${name}`); }
  }
  assert.ok(groups > 0, "case selector must execute an actual-entry group");
  assert.deepEqual(failures, []);
  console.log(`Android manga detail rendering passed (${groups} groups, ${comparisons} complete comparisons; actual index, synthetic data only)`);
} finally { await browser?.close(); for (const owner of surfaces) await owner.close(); }
