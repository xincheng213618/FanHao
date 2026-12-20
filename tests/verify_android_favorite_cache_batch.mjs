import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert(executablePath, "installed Chromium required");
const foldersPath = "android-client/www/modules/fanhao/features/works/favorite-folders.js";
const cachePath = "android-client/www/js/cache.js";
const frozen = path => execFileSync("git", ["show", `f110040d02b1eb579461248da9960e97370fa4d2:${path}`], { cwd: root, encoding: "utf8" });
const read = path => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const invalidatePrefixes = /^  async function invalidatePrefixes\([\s\S]*?^  \}/m;
const currentFolders = read(foldersPath), previousInvalidate = frozen(foldersPath).match(invalidatePrefixes)?.[0];
assert(previousInvalidate && invalidatePrefixes.test(currentFolders));
const previousFolders = currentFolders.replace("import { clearCachedJsonByPrefixes }", "import { clearCachedJsonByPrefix }")
  .replace(invalidatePrefixes, () => previousInvalidate.replace("clearCache(", "(clearCachePrefix || clearCachedJsonByPrefix)("));
const singleClear = /^export async function clearCachedJsonByPrefix\([\s\S]*?^\}/m;
const currentCache = read(cachePath), previousClear = frozen(cachePath).match(singleClear)?.[0];
assert(previousClear && singleClear.test(currentCache));
const previousCache = currentCache.replace(singleClear, () => previousClear);
const server = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"],
  { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
const serverExit = once(server, "exit");
const nameBefore = "稍后观看", nameAfter = "周末合成清单", folderId = "synthetic-later";
const nameOffline = "离线合成名称";
const workId = "synthetic-favorite";
const affected = ["/api/favorite-folders", "/api/favorites", "/api/works", "/api/history", "/api/library", "/api/search",
  "/api/fanhao/search", "/api/people", "/api/studios", "/api/code-prefixes", "/api/rankings"];
const rowCount = 320, payloadBytes = 64 * 1024;
const args = process.argv.slice(2);
assert(args.every(arg => ["--baseline-only", "--current-first", "--marker-detail-only"].includes(arg)));
const markerDetailOnly = args.includes("--marker-detail-only");
const variants = args.includes("--baseline-only") ? [true] : args.includes("--current-first") ? [false, true] : [true, false];
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(Error("private fixture startup timed out")), 10000);
    server.stdout.on("data", bytes => {
      output += bytes;
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(output);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    });
    server.once("error", error => { clearTimeout(timer); reject(error); });
    server.once("exit", code => { clearTimeout(timer); reject(Error(`private fixture exited (${code})`)); });
  });
  browser = await chromium.launch({ executablePath, headless: true });
  if (markerDetailOnly || variants.includes(false)) {
    await verifyLocalMarkerDetailReceipt(browser, origin, false);
    await verifyLocalMarkerDetailReceipt(browser, origin, true);
  }
  if (!markerDetailOnly && variants.includes(false)) {
    await verifyFavoriteDetailOwnership(browser, origin);
    await verifyFavoriteCardPersonRefresh(browser, origin);
    await verifyFavoriteDetailPendingAcrossRefresh(browser, origin);
    await verifyFavoriteAcrossDetailReturn(browser, origin);
    await assert.rejects(() => verifyFavoriteAcrossDetailReturn(browser, origin, true),
      /a reopened list must drop a work removed by an accepted detail action/);
    await verifyFavoriteReadRetry(browser, origin, false);
    await verifyFavoriteReadRetry(browser, origin, true);
  }
  for (const previous of markerDetailOnly ? [] : variants) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(10000);
    const faults = [], mutations = [], favoriteMutations = [];
    let folderName = nameBefore, offline = false, favorite = true;
    const folders = () => [{ id: "default", name: "默认收藏", count: 0 }, { id: folderId, name: folderName, count: Number(favorite) }];
    const work = () => ({ id: workId, title: "合成收藏作品", directoryName: "SYN-101", category: "censored",
      favorite, favoriteFolderId: favorite ? folderId : "", favoriteFolderName: favorite ? folderName : "",
      videos: [], images: [], infoMetadata: { fields: [{ label: "来源", value: "合成测试" }] } });
    page.on("pageerror", error => faults.push(error.message));
    await page.route(url => url.origin !== origin, route => route.abort());
    if (previous) await page.route(url => url.pathname.endsWith("/features/works/favorite-folders.js"),
      route => route.fulfill({ contentType: "text/javascript", body: previousFolders }));
    if (previous) await page.route(url => url.pathname.endsWith("/js/cache.js"),
      route => route.fulfill({ contentType: "text/javascript", body: previousCache }));
    await page.route(url => url.pathname === "/api/favorites", route => route.fulfill({ json: {
      folders: folders(), selectedFolderId: folderId, total: Number(favorite), works: favorite ? [work()] : []
    } }));
    await page.route(url => url.pathname === `/api/works/${workId}`, route => route.fulfill({ json: { work: work() } }));
    await page.route(url => url.pathname === `/api/works/${workId}/move-job`, route => route.fulfill({ json: { ok: true, job: null } }));
    await page.route(url => url.pathname === `/api/favorites/${workId}`, route => {
      assert.equal(route.request().method(), "POST");
      favoriteMutations.push(route.request().method());
      favorite = !favorite;
      return route.fulfill({ json: { favorite, favoriteFolder: null, folders: folders() } });
    });
    await page.route(url => url.pathname.startsWith("/api/favorite-folders"), route => {
      const request = route.request();
      if (request.method() === "GET") return route.fulfill({ json: { folders: folders() } });
      assert.equal(request.method(), "PATCH");
      assert.equal(new URL(request.url()).pathname, `/api/favorite-folders/${folderId}`);
      const body = request.postDataJSON();
      assert.deepEqual(body, { name: offline ? nameOffline : nameAfter });
      mutations.push(body);
      if (offline) return route.fulfill({ status: 503, json: { error: "合成连接中断" } });
      folderName = body.name;
      return route.fulfill({ json: { folder: folders()[1], folders: folders() } });
    });
    await page.addInitScript(() => {
      const getAll = IDBIndex.prototype.getAll;
      IDBIndex.prototype.getAll = function(...args) {
        const request = getAll.apply(this, args);
        const stats = window.favoriteCacheProbe;
        if (stats && this.name === "baseUrl" && this.objectStore.name === "responses" && this.objectStore.transaction.mode === "readwrite") {
          stats.scans++;
          request.addEventListener("success", () => {
            stats.rows += request.result.length;
            stats.bytes += request.result.reduce((bytes, entry) => bytes + Number(entry.bytes || 0), 0);
          });
        }
        return request;
      };
      document.addEventListener("submit", event => {
        if (!event.target.matches(".favorite-folder-form")) return;
        const start = performance.now();
        const stats = window.favoriteCacheProbe = { scans: 0, rows: 0, bytes: 0 };
        const observer = new MutationObserver(() => {
          if (document.querySelector(".favorite-folder-sheet")) return;
          stats.closeMs = Math.round(performance.now() - start);
          observer.disconnect();
        });
        observer.observe(document.body, { childList: true });
      }, { capture: true });
      document.addEventListener("click", event => {
        const button = event.target.closest(".work-detail-hero .favorite-action");
        if (!button) return;
        const start = performance.now();
        const stats = window.favoriteCacheProbe = { scans: 0, rows: 0, bytes: 0 };
        const observer = new MutationObserver(() => {
          if (button.classList.contains("pending")) return;
          stats.closeMs = Math.round(performance.now() - start);
          observer.disconnect();
        });
        observer.observe(button, { attributes: true, attributeFilter: ["class"] });
      }, { capture: true });
    });
    try {
      const run = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
      assert(run.ok(), await run.text());
      const url = new URL((await run.json()).url, origin);
      url.hash = `works?favorite=1&folder=${folderId}`;
      await page.goto(url.href);
      await page.locator(".favorite-folder-strip").waitFor();
      await page.locator(".work-card").waitFor();
      const seeded = await page.evaluate(async ({ affected, rowCount, payloadBytes }) => {
        const open = indexedDB.open("fanhao-android-cache");
        const db = await new Promise((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
        const read = db.transaction("responses").objectStore("responses").getAll();
        const records = await new Promise((resolve, reject) => { read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error); });
        const version = records.find(entry => entry.path?.startsWith("/api/favorites?"))?.version;
        if (!version) throw Error("favorite response must enter the real cache before measurement");
        const tx = db.transaction("responses", "readwrite"), store = tx.objectStore("responses");
        const at = new Date().toISOString();
        const body = "x".repeat(payloadBytes);
        const keyFor = (base, path, owner) => `${base} ${version}${owner === "guest" ? "" : ` ${owner}`} ${path}`;
        const put = (base, path, owner, payload) => store.put({ key: keyFor(base, path, owner), baseUrl: base,
          path, accountOwner: owner, version, payload, updatedAt: at, accessedAt: at, bytes: payload?.body?.length || 1024 });
        const retired = affected.map(path => path + "?seed=1");
        for (const path of retired) put(location.origin, path, "guest", { body, path });
        for (let index = retired.length; index < rowCount; index++) put(location.origin, `/api/music/tracks?seed=${index}`, "guest", { body, index });
        put(location.origin, retired[0], "account:other-fixture", { sentinel: "other account" });
        put("http://other-favorite-fixture.invalid", retired[0], "guest", { sentinel: "other server" });
        await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
        db.close();
        return { retired: retired.map(path => keyFor(location.origin, path, "guest")),
          keep: [keyFor(location.origin, retired[0], "account:other-fixture"), keyFor("http://other-favorite-fixture.invalid", retired[0], "guest"),
            keyFor(location.origin, `/api/music/tracks?seed=${rowCount - 1}`, "guest")] };
      }, { affected, rowCount, payloadBytes });

      await page.getByRole("button", { name: "管理收藏夹", exact: true }).tap();
      const dialog = page.getByRole("dialog", { name: "管理收藏夹", exact: true });
      const input = dialog.getByLabel("收藏夹新名称");
      await input.waitFor();
      await input.fill(nameAfter);
      await dialog.getByRole("button", { name: "保存名称", exact: true }).tap();
      await dialog.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: `${nameAfter}，1 个作品` }).waitFor();
      const stats = await page.evaluate(() => window.favoriteCacheProbe);
      assert.equal(stats.scans, previous ? affected.length : 1);
      assert(stats.closeMs >= 0);
      const stored = await page.evaluate(async ({ retired, keep }) => {
        const open = indexedDB.open("fanhao-android-cache");
        const db = await new Promise((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
        const request = db.transaction("responses").objectStore("responses").getAllKeys();
        const keys = new Set(await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }));
        db.close();
        return { removed: retired.every(key => !keys.has(key)), kept: keep.every(key => keys.has(key)) };
      }, seeded);
      assert.deepEqual(stored, { removed: true, kept: true });
      assert.equal(mutations.length, 1);
      console.log(JSON.stringify({ action: "rename", variant: previous ? "baseline" : "current", ...stats, mutations: mutations.length }));

      await page.locator(".work-card").tap();
      const favoriteButton = page.locator(".work-detail-hero .favorite-action");
      await favoriteButton.waitFor();
      await favoriteButton.tap();
      await page.waitForFunction(() => Number.isFinite(window.favoriteCacheProbe?.closeMs)
        && document.querySelector(".work-detail-hero .favorite-action")?.getAttribute("aria-pressed") === "false");
      const favoriteStats = await page.evaluate(() => window.favoriteCacheProbe);
      assert.equal(favoriteStats.scans, previous ? 3 : 1);
      assert.equal(favoriteMutations.length, 1);
      console.log(JSON.stringify({ action: "toggle", variant: previous ? "baseline" : "current",
        ...favoriteStats, mutations: favoriteMutations.length }));
      if (!previous) {
        offline = true;
        await page.getByRole("button", { name: "返回上一页", exact: true }).tap();
        await page.getByRole("button", { name: "管理收藏夹", exact: true }).tap();
        await input.waitFor();
        await input.fill(nameOffline);
        await dialog.getByRole("button", { name: "保存名称", exact: true }).tap();
        await dialog.getByText("合成连接中断", { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.favoriteCacheProbe.scans), 0, "a failed PATCH does not start cache invalidation");
        assert.equal(await dialog.getAttribute("aria-busy"), "false");
        assert.equal(folderName, nameAfter);
        await verifyFavoriteSearch(page, url);
      }
      assert.deepEqual(faults, []);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  server.kill();
  await serverExit;
}

async function verifyLocalMarkerDetailReceipt(browser, origin, receiptFirst) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  const title = "缓存作品", freshTitle = "新资料作品";
  const initialPath = "Synthetic/SYN-606", markedPath = "Synthetic/SYN-606 [A]";
  const work = { id: "local-marker-race", title, directoryName: "SYN-606", relativePath: initialPath,
    localMarkers: [], videos: [], images: [] };
  const detailPath = `/api/works/${work.id}`, markerPath = `${detailPath}/local-marker`;
  const readStarted = Promise.withResolvers(), releaseRead = Promise.withResolvers();
  const releaseWrite = Promise.withResolvers();
  let holdRead = false, writes = 0;
  try {
    await page.route(url => url.origin !== origin, route => route.abort());
    await page.route(url => url.pathname === detailPath, async route => {
      const result = { ...work };
      if (holdRead) {
        readStarted.resolve();
        await releaseRead.promise;
      }
      await route.fulfill({ json: { work: result } });
    });
    await page.route(url => url.pathname === markerPath, async route => {
      assert.deepEqual(route.request().postDataJSON(), { marker: "A", enabled: true });
      writes += 1;
      await releaseWrite.promise;
      work.localMarkers = ["A"];
      work.relativePath = markedPath;
      await route.fulfill({ json: { ok: true, work: { ...work, title } } });
    });
    const response = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
    assert(response.ok(), await response.text());
    const url = new URL((await response.json()).url, origin);
    url.hash = `workDetail?workId=${work.id}`;
    await page.goto(url.href);
    const hero = page.locator(".work-detail-hero"), marker = hero.locator(".local-marker-action");
    const cachedDetail = (expectedTitle, relativePath, marked) => page.waitForFunction(async ({ detailPath, expectedTitle, relativePath, marked }) => {
      const cache = performance.getEntriesByType("resource").find(entry => new URL(entry.name).pathname.endsWith("/js/cache.js"));
      const { readCachedJson } = await import(cache.name);
      const stored = (await readCachedJson(location.origin, detailPath))?.payload?.work;
      return stored?.title === expectedTitle && stored.relativePath === relativePath && stored.localMarkers.includes("A") === marked;
    }, { detailPath, expectedTitle, relativePath, marked });
    await hero.getByText(title, { exact: true }).waitFor();
    await cachedDetail(title, initialPath, false);

    holdRead = true;
    work.title = freshTitle;
    await page.reload({ waitUntil: "domcontentloaded" });
    await readStarted.promise;
    await hero.getByText(title, { exact: true }).waitFor();
    const sent = page.waitForRequest(request => new URL(request.url()).pathname === markerPath);
    await marker.tap();
    await sent;
    if (!receiptFirst) {
      releaseRead.resolve();
      await hero.getByText(freshTitle, { exact: true }).waitFor();
      assert.equal(await marker.isDisabled(), true, "the replacement marker button must retain its pending write");
      await marker.dispatchEvent("click");
    }
    releaseWrite.resolve();
    await marker.filter({ hasText: "A 已标记" }).waitFor();
    if (receiptFirst) {
      const lateRead = page.waitForResponse(result => new URL(result.url()).pathname === detailPath);
      releaseRead.resolve();
      await (await lateRead).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await marker.textContent(), "A 已标记", "a detail read issued before the receipt must not revert the saved marker");
    }
    await cachedDetail(receiptFirst ? title : freshTitle, markedPath, true);
    assert.equal(writes, 1);
    console.log(`Android local marker detail: ${receiptFirst ? "late read" : "fresh detail replacement"} keeps the receipt`);
  } finally {
    releaseRead.resolve();
    releaseWrite.resolve();
    await page.close();
  }
}

async function verifyFavoriteDetailOwnership(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const workA = { id: "favorite-detail-a", title: "合成收藏甲", directoryName: "SYN-201", category: "censored",
    favorite: true, favoriteFolderId: folderId, favoriteFolderName: nameBefore, videos: [], images: [] };
  const workB = { ...workA, id: "favorite-detail-b", title: "合成收藏乙", directoryName: "SYN-202" };
  const entries = () => [workA, workB].filter(work => work.favorite);
  const folders = () => [{ id: "default", name: "默认收藏", count: 0 }, { id: folderId, name: nameBefore, count: entries().length }];
  const release = Promise.withResolvers();
  const faults = [];
  let writes = 0;
  try {
    page.on("pageerror", error => faults.push(error.message));
    await page.route(url => url.origin !== origin, route => route.abort());
    await page.route(url => url.pathname === "/api/favorite-folders", route => route.fulfill({ json: { folders: folders() } }));
    await page.route(url => url.pathname === "/api/favorites", route => route.fulfill({ json: {
      folders: folders(), selectedFolderId: folderId, total: entries().length, works: entries()
    } }));
    await page.route(url => [workA, workB].some(work => url.pathname === `/api/works/${work.id}`), route => route.fulfill({ json: {
      work: new URL(route.request().url()).pathname.endsWith(workA.id) ? workA : workB
    } }));
    await page.route(url => url.pathname === `/api/favorites/${workA.id}`, async route => {
      assert.equal(route.request().method(), "POST");
      writes += 1;
      if (writes === 1) await release.promise;
      if (writes < 3) return route.fulfill({ status: 503, json: { error: "合成收藏更新失败" } });
      workA.favorite = false;
      workA.favoriteFolderId = workA.favoriteFolderName = "";
      return route.fulfill({ json: { workId: workA.id, favorite: false, favoriteFolder: null, folders: folders() } });
    });

    const run = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
    assert(run.ok(), await run.text());
    const url = new URL((await run.json()).url, origin);
    url.hash = `works?favorite=1&folder=${folderId}`;
    await page.goto(url.href);
    const card = work => page.locator(`[data-work-detail-id="${work.id}"]`);
    const hero = page.locator(".work-detail-hero");
    const favorite = hero.locator(".favorite-action");
    const back = page.getByRole("button", { name: "返回上一页", exact: true });
    await card(workA).tap();
    await hero.getByText(workA.title, { exact: true }).waitFor();
    await favorite.evaluate(node => { window.__oldFavoriteDetailAction = node; });
    const requested = page.waitForRequest(request => request.method() === "POST"
      && new URL(request.url()).pathname === `/api/favorites/${workA.id}`);
    await favorite.tap();
    await requested;
    await back.tap();
    await card(workB).tap();
    await hero.getByText(workB.title, { exact: true }).waitFor();
    release.resolve();
    await page.waitForFunction(() => !__oldFavoriteDetailAction.classList.contains("pending"));
    assert.equal(await page.getByText("合成收藏更新失败", { exact: true }).count(), 0,
      "a late favorite failure from another work must not be shown in the current detail");
    assert.equal(await favorite.getAttribute("aria-pressed"), "true");

    await back.tap();
    await card(workA).tap();
    await hero.getByText(workA.title, { exact: true }).waitFor();
    await favorite.tap();
    await page.getByText("合成收藏更新失败", { exact: true }).waitFor();
    assert.equal(await favorite.isEnabled(), true);
    assert.equal(await favorite.getAttribute("aria-pressed"), "true", "the active detail must keep the original favorite state after rejection");
    await favorite.tap();
    await page.waitForFunction(() => document.querySelector(".work-detail-hero .favorite-action")?.getAttribute("aria-pressed") === "false"
      && !document.querySelector(".work-detail-hero .favorite-action")?.classList.contains("pending"));
    assert.equal(writes, 3, "one deliberate retry must send one favorite mutation");
    assert.deepEqual(faults, []);
    console.log("Android favorite detail: late failure yields to the next work; current failure can be retried");
  } finally {
    release.resolve();
    await page.close();
  }
}

async function verifyFavoriteCardPersonRefresh(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  const work = { id: "favorite-reassigned-person", title: "合成收藏作品", directoryName: "SYN-301", favorite: true,
    favoriteFolderId: folderId, favoriteFolderName: nameBefore, personId: "previous-person", personDisplayName: "旧归属人物",
    relativePath: "G:/Synthetic/SYN-301", infoSummary: { actors: ["合成后备人物"] } };
  const folders = [{ id: "default", name: "默认收藏", count: 0 }, { id: folderId, name: nameBefore, count: 1 }];
  const fresh = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  let holdFresh = false;
  try {
    await page.route(url => url.origin !== origin, route => route.abort());
    await page.route(url => url.pathname === "/api/favorites", async route => {
      if (holdFresh) {
        fresh.arrived.resolve();
        await fresh.release.promise;
      }
      return route.fulfill({ json: { folders, selectedFolderId: folderId, total: 1, works: [work] } });
    });
    const run = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
    assert(run.ok(), await run.text());
    const url = new URL((await run.json()).url, origin);
    url.hash = `works?favorite=1&folder=${folderId}`;
    await page.goto(url.href);
    const person = page.locator(`[data-work-detail-id="${work.id}"] .work-card-grid-person`);
    await person.filter({ hasText: /^旧归属人物$/u }).waitFor();
    await page.waitForFunction(async () => {
      const request = performance.getEntriesByType("resource").map(entry => new URL(entry.name)).find(url => url.pathname === "/api/favorites");
      const cache = performance.getEntriesByType("resource").find(entry => new URL(entry.name).pathname.endsWith("/js/cache.js"));
      const { readCachedJson } = await import(cache.name);
      return (await readCachedJson(location.origin, request.pathname + request.search))?.payload?.works?.[0]?.personId === "previous-person";
    });

    holdFresh = true;
    Object.assign(work, { personId: "current-person", personDisplayName: "新归属人物", relativePath: "R:/Synthetic/SYN-301" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await fresh.arrived.promise;
    await person.filter({ hasText: /^旧归属人物$/u }).waitFor();
    const response = page.waitForResponse(result => new URL(result.url()).pathname === "/api/favorites" && result.ok());
    fresh.release.resolve();
    await (await response).finished();
    await person.filter({ hasText: /^新归属人物$/u }).waitFor();
    await person.tap();
    await page.waitForFunction(() => {
      const [view, query] = location.hash.slice(1).split("?");
      const params = new URLSearchParams(query);
      return view === "personDetail" && params.get("personId") === "current-person" && params.get("scope") === "western";
    });
    console.log("Android favorite cached card: fresh person assignment updates the visible label and navigation");
  } finally {
    fresh.release.resolve();
    await page.close();
  }
}

async function verifyFavoriteDetailPendingAcrossRefresh(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  const originalTitle = "缓存的合成收藏作品";
  const work = { id: "favorite-pending-detail", title: originalTitle, directoryName: "SYN-401",
    favorite: true, favoriteFolderId: folderId, favoriteFolderName: nameBefore, videos: [], images: [] };
  const folders = () => [{ id: folderId, name: nameBefore, count: Number(work.favorite) }];
  const detailPath = `/api/works/${work.id}`;
  const detail = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  const mutation = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  let holdDetail = false, writes = 0;
  try {
    await page.route(url => url.origin !== origin, route => route.abort());
    await page.route(url => url.pathname === "/api/favorites", route => route.fulfill({ json: {
      folders: folders(), selectedFolderId: folderId, total: Number(work.favorite), works: work.favorite ? [work] : []
    } }));
    await page.route(url => url.pathname === detailPath, async route => {
      if (holdDetail) {
        detail.arrived.resolve();
        await detail.release.promise;
      }
      return route.fulfill({ json: { work } });
    });
    await page.route(url => url.pathname === `/api/favorites/${work.id}`, async route => {
      assert.equal(route.request().method(), "POST");
      writes++;
      mutation.arrived.resolve();
      await mutation.release.promise;
      work.favorite = !work.favorite;
      return route.fulfill({ json: { workId: work.id, favorite: work.favorite, favoriteFolder: null, folders: folders() } });
    });
    const run = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
    assert(run.ok(), await run.text());
    const url = new URL((await run.json()).url, origin);
    url.hash = `works?favorite=1&folder=${folderId}`;
    await page.goto(url.href);
    await page.locator(`[data-work-detail-id="${work.id}"]`).tap();
    const hero = page.locator(".work-detail-hero");
    const favorite = hero.locator(".favorite-action");
    const waitForCachedDetail = (title, expectedFavorite) => page.waitForFunction(async ({ detailPath, title, expectedFavorite }) => {
      const cache = performance.getEntriesByType("resource").find(entry => new URL(entry.name).pathname.endsWith("/js/cache.js"));
      const { readCachedJson } = await import(cache.name);
      const cached = (await readCachedJson(location.origin, detailPath))?.payload?.work;
      return cached?.title === title && cached.favorite === expectedFavorite;
    }, { detailPath, title, expectedFavorite });
    await hero.getByText(originalTitle, { exact: true }).waitFor();
    await waitForCachedDetail(originalTitle, true);

    holdDetail = true;
    work.title = "服务器更新的合成收藏作品";
    await page.reload({ waitUntil: "domcontentloaded" });
    await detail.arrived.promise;
    await hero.getByText(originalTitle, { exact: true }).waitFor();
    await favorite.evaluate(button => { window.__cachedFavoriteAction = button; });
    await favorite.tap();
    await mutation.arrived.promise;
    detail.release.resolve();
    await hero.getByText(work.title, { exact: true }).waitFor();
    assert.equal(await favorite.evaluate(button => button === window.__cachedFavoriteAction), false);
    assert.equal(await favorite.isDisabled(), true, "the new detail button must inherit the pending favorite action");
    await favorite.dispatchEvent("click");
    mutation.release.resolve();
    await page.waitForFunction(() => {
      const button = document.querySelector(".work-detail-hero .favorite-action");
      return button && !button.disabled && button.getAttribute("aria-pressed") === "false";
    });
    assert.equal(writes, 1, "the replacement button cannot toggle again before the first receipt");
    await hero.getByText(work.title, { exact: true }).waitFor();
    await waitForCachedDetail(work.title, false);
    console.log("Android favorite detail: replacement inherits the in-flight action and receives its one receipt");
  } finally {
    detail.release.resolve();
    mutation.release.resolve();
    await page.close();
  }
}

async function verifyFavoriteAcrossDetailReturn(browser, origin, restoreOldReceiptHandling = false) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  const work = { id: "favorite-return-detail", title: "返回清单合成作品", directoryName: "SYN-501", favorite: true,
    favoriteFolderId: folderId, favoriteFolderName: nameBefore, videos: [], images: [] };
  const release = Promise.withResolvers();
  const folders = () => [{ id: "default", name: "默认收藏", count: 0 }, { id: folderId, name: nameBefore, count: Number(work.favorite) }];
  try {
    await page.route(url => url.origin !== origin, route => route.abort());
    if (restoreOldReceiptHandling) {
      const marker = "        syncTrackedWork(mutation, work);";
      assert(currentFolders.includes(marker));
      await page.route(url => url.pathname.endsWith("/features/works/favorite-folders.js"), route =>
        route.fulfill({ contentType: "text/javascript", body: currentFolders.replace(marker, "") }));
    }
    await page.route(url => url.pathname === "/api/favorites", route => route.fulfill({ json: {
      folders: folders(), selectedFolderId: folderId, total: Number(work.favorite), works: work.favorite ? [work] : []
    } }));
    await page.route(url => url.pathname === `/api/works/${work.id}`, route => route.fulfill({ json: { work } }));
    await page.route(url => url.pathname === "/api/favorite-folders", route => route.fulfill({ json: { folders: folders() } }));
    await page.route(url => url.pathname === `/api/favorites/${work.id}`, async route => {
      assert.equal(route.request().method(), "POST");
      await release.promise;
      work.favorite = false;
      work.favoriteFolderId = work.favoriteFolderName = "";
      return route.fulfill({ json: { workId: work.id, favorite: false, favoriteFolder: null, folders: folders() } });
    });
    const run = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
    assert(run.ok(), await run.text());
    const url = new URL((await run.json()).url, origin);
    url.hash = `works?favorite=1&folder=${folderId}`;
    await page.goto(url.href);
    const card = page.locator(`[data-work-detail-id="${work.id}"]`);
    await card.tap();
    const favorite = page.locator(".work-detail-hero .favorite-action");
    await favorite.evaluate(button => { window.__returnedFavoriteAction = button; });
    const requested = page.waitForRequest(request => request.method() === "POST"
      && new URL(request.url()).pathname === `/api/favorites/${work.id}`);
    await favorite.tap(); await requested;
    const refreshed = page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === "/api/favorites");
    await page.getByRole("button", { name: "返回上一页", exact: true }).tap();
    await (await refreshed).finished();
    await page.waitForFunction(() => /个收藏/u.test(document.querySelector("#viewMeta").textContent)
      && !document.querySelector("#viewMeta").textContent.includes("缓存"));
    await card.locator(".work-cover-badge.favorite").waitFor();
    assert.equal(await card.locator(".work-card-folder-button").count(), 0);
    release.resolve();
    await page.waitForFunction(() => !window.__returnedFavoriteAction.classList.contains("pending"));
    assert.equal(await card.count(), 0, "a reopened list must drop a work removed by an accepted detail action");
    await page.getByText(/里还没有收藏/).waitFor();
    console.log("Android favorite list: a detail receipt refreshes the reopened folder");
  } finally { release.resolve(); await page.close(); }
}

async function verifyFavoriteReadRetry(browser, origin, warm) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  const entry = { id: "favorite-retry-first", title: "缓存收藏作品", directoryName: "SYN-601", favorite: true,
    favoriteFolderId: folderId, favoriteFolderName: nameBefore, videos: [], images: [] };
  const reads = [], gate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  let response = warm ? "seed" : "offline";
  try {
    await page.route(url => url.origin !== origin, route => route.abort());
    await page.route(url => url.pathname === "/api/favorites", async route => {
      const params = new URL(route.request().url()).searchParams;
      reads.push([params.get("folder"), params.get("q")]);
      const attempt = response;
      if (attempt === "offline") return route.fulfill({ status: 503, json: { error: "合成收藏离线" } });
      if (attempt === "retry") { gate.arrived.resolve(); await gate.release.promise; }
      const works = attempt === "retry" ? [{ ...entry, id: "favorite-retry-current", title: "恢复后的收藏作品" }] : [entry];
      return route.fulfill({ json: { selectedFolderId: folderId, folders: [{ id: folderId, name: nameBefore, count: 1 }], total: 1, works } });
    });
    const run = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
    assert(run.ok(), await run.text());
    const url = new URL((await run.json()).url, origin);
    url.hash = `works?favorite=1&folder=${folderId}`;
    await page.goto(url.href);
    const cachedCard = page.locator(`[data-work-detail-id="${entry.id}"]`);
    if (warm) {
      await cachedCard.waitFor();
      await page.waitForFunction(async () => {
        const resources = performance.getEntriesByType("resource").map(entry => new URL(entry.name));
        const path = resources.find(url => url.pathname === "/api/favorites");
        const cache = resources.find(url => url.pathname.endsWith("/js/cache.js"));
        if (!path || !cache) return false;
        const { readCachedJson } = await import(cache.href);
        return Boolean((await readCachedJson(location.origin, path.pathname + path.search))?.payload);
      });
      response = "offline";
      await page.reload({ waitUntil: "domcontentloaded" });
    }
    await page.getByText(warm ? /当前显示的是本地缓存收藏/ : "合成收藏离线").waitFor();
    const retry = page.getByRole("button", { name: "重试读取收藏", exact: true });
    assert.equal(await retry.count(), 1, "an unavailable favorites page must offer retry with or without cached cards");
    const input = page.getByRole("searchbox", { name: "搜索收藏" });
    await input.fill("尚未提交的查找词");
    await input.evaluate(node => { window.__favoriteRetryInput = node; });
    const historyLength = await page.evaluate(() => history.length);
    const before = reads.length;
    response = "retry";
    await retry.press("Enter");
    await gate.arrived.promise;
    const retrying = page.locator(".favorite-batch-retry");
    await retrying.dispatchEvent("click");
    assert.deepEqual(reads.slice(before), [[folderId, null]], "retry repeats the same read once without submitting the draft");
    if (warm) assert.equal(await cachedCard.isVisible(), true, "retry leaves the usable cached list mounted while waiting");
    gate.release.resolve();
    await page.locator('[data-work-detail-id="favorite-retry-current"]').waitFor();
    assert.equal(await input.evaluate(node => node === window.__favoriteRetryInput && node === document.activeElement), true);
    assert.equal(await input.inputValue(), "尚未提交的查找词");
    assert.equal(await page.evaluate(() => history.length), historyLength);
    console.log(`Android favorite read retry: ${warm ? "cached" : "cold"} page keeps its folder, input and history`);
  } finally { gate.release.resolve(); await page.close(); }
}

async function verifyFavoriteSearch(page, url) {
  // The local title tie-breaker must also place this record at the end of the expanded list.
  const query = "C++ & 合成", deepId = "search-result-73";
  const work = id => ({ id, title: `合成作品 ${id}`, directoryName: id, category: "censored",
    favorite: true, favoriteFolderId: folderId, favoriteFolderName: nameAfter, videos: [], images: [] });
  const folders = [{ id: "default", name: "默认收藏", count: 1 }, { id: folderId, name: nameAfter, count: 73 }];
  const requests = [];
  const delayed = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  await page.route(request => request.pathname === "/api/favorites", async route => {
    const params = new URL(route.request().url()).searchParams;
    const q = params.get("q"), folder = params.get("folder") || "all", limit = Number(params.get("limit"));
    requests.push({ q, folder, limit });
    if (q === "延迟结果") { delayed.started.resolve(); await delayed.release.promise; }
    const candidates = q === query && folder !== "default" ? [...Array.from({ length: 72 }, (_, index) => work(`search-result-${index + 1}`)), work(deepId)]
      : q === "延迟结果" ? [work("retired-result")] : q && q !== "旧服务" ? [] : [work("unfiltered-work")];
    await route.fulfill({ json: { folders, selectedFolderId: folder, total: candidates.length, works: candidates.slice(0, limit),
      ...(q && q !== "旧服务" ? { query: q } : {}) } }).catch(() => {});
  });
  await page.route(request => request.pathname === `/api/works/${deepId}`, route => route.fulfill({ json: { work: work(deepId) } }));
  await page.route(request => request.pathname === `/api/works/${deepId}/move-job`, route => route.fulfill({ json: { ok: true, job: null } }));
  const field = page.getByRole("searchbox", { name: "搜索收藏", exact: true });
  const clear = page.getByRole("button", { name: "清除搜索", exact: true });
  const submit = async value => { await field.fill(value); await field.press("Enter"); };
  const card = id => page.locator(`[data-work-detail-id="${id}"]`);
  try {
    await page.setViewportSize({ width: 320, height: 620 });
    await page.goto(url.href);
    await card("unfiltered-work").waitFor();
    const initialLimit = requests.at(-1).limit;
    assert(initialLimit < 73);
    await field.fill("未提交");
    await field.evaluate(input => {
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      input.form.requestSubmit();
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    assert.equal(requests.some(request => request.q === "未提交"), false);

    await submit("延迟结果");
    await delayed.started.promise;
    await submit(`  ${query}  `);
    await card("search-result-1").waitFor();
    delayed.release.resolve();
    assert.equal(await field.inputValue(), query);
    assert.equal(await card("retired-result").count(), 0);
    assert.equal(await card("unfiltered-work").count(), 0);
    assert.equal(await card(deepId).count(), 0);
    assert.equal(new URLSearchParams(new URL(page.url()).hash.split("?")[1]).get("query"), query);
    assert.deepEqual(requests.at(-1), { q: query, folder: folderId, limit: initialLimit });
    await page.locator(".load-more button").click();
    await card(deepId).waitFor();
    assert(requests.at(-1).limit > initialLimit && requests.at(-1).q === query && requests.at(-1).folder === folderId);
    const expandedLimit = requests.at(-1).limit;
    for (const back of ["app", "browser"]) {
      assert.equal(await card(deepId).evaluate(node => [...node.parentElement.children].indexOf(node)), 72);
      await card(deepId).scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const previousScroll = await page.evaluate(() => scrollY);
      assert(previousScroll > 0, "the opened work must be deep in the expanded favorites list");
      await card(deepId).click();
      await page.locator(".work-detail-hero").waitFor();
      if (back === "app") await page.getByRole("button", { name: "返回上一页", exact: true }).click();
      else await page.goBack();
      await card(deepId).waitFor();
      await page.waitForFunction(previous => Math.abs(scrollY - previous) <= 3, previousScroll);
      assert(await card(deepId).evaluate(node => node.getBoundingClientRect().top < innerHeight && node.getBoundingClientRect().bottom > 0));
      assert.equal(await field.inputValue(), query);
      assert.deepEqual(requests.at(-1), { q: query, folder: folderId, limit: expandedLimit }, `${back} Back restores the expanded query`);
    }

    await page.getByRole("button", { name: "默认收藏，1 个作品", exact: true }).click();
    await page.getByText("没有符合收藏搜索的作品。", { exact: true }).waitFor();
    assert.equal(await field.inputValue(), query);
    assert.equal(requests.at(-1).folder, "default");
    await submit("旧服务");
    await page.getByText("当前服务不支持收藏搜索。可清除搜索继续浏览。", { exact: true }).waitFor();
    assert.equal(await card("unfiltered-work").count(), 0);
    const cached = await page.evaluate(async () => {
      const module = performance.getEntriesByType("resource").find(entry => new URL(entry.name).pathname.endsWith("/js/cache.js"));
      const { readCachedJson } = await import(module.name);
      const path = performance.getEntriesByType("resource").map(entry => new URL(entry.name))
        .findLast(url => url.pathname === "/api/favorites" && url.searchParams.get("q") === "旧服务");
      return Boolean(await readCachedJson(location.origin, path.pathname + path.search));
    });
    assert.equal(cached, false, "an unfiltered legacy response never enters the search cache");
    await clear.click();
    await card("unfiltered-work").waitFor();
    assert.equal(await field.inputValue(), "");
    assert.deepEqual(requests.at(-1), { q: null, folder: "default", limit: initialLimit });
    const sizes = await page.locator(".favorite-search-form :is(input, button:not([hidden]))").evaluateAll(nodes =>
      nodes.map(node => ({ height: node.getBoundingClientRect().height, right: node.getBoundingClientRect().right })));
    assert(sizes.every(box => box.height >= 44 && box.right <= 320));
    console.log("Android favorite search: preserved folder, pagination, navigation, request ownership and old-server recovery");
  } finally { delayed.release.resolve(); }
}
