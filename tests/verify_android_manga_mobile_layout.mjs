import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";

// Real launcher/index/app/modules/styles and browser navigation. All content
// and image responses come from the synthetic-only, run-scoped loopback server.
const root = path.resolve(import.meta.dirname, "..");
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
assert(executablePath, "Chrome or Edge required for the actual Android manga fixture");
const caseFilter = process.argv.find(value => value.startsWith("--case="))?.slice(7) || "";
const measureSerialChapter = process.argv.includes("--measure-serial-chapter");
const negative = ["description", "touch", "reader-width", "title-wrap", "panels-touch", "panels-wrap", "panels-focus", "panels-label", "panels-poll-focus", "panels-stale-error",
  "recovery-form", "recovery-readonly", "recovery-alert", "recovery-submit-focus", "recovery-shell-retain", "recovery-final-retain"].find(key => process.argv.includes(`--legacy-${key}`));
const panelsOnly = process.argv.includes("--panels-only") || negative?.startsWith("panels-");
const recoveryOnly = Boolean(process.argv.includes("--recovery-only") || negative?.startsWith("recovery-"));
const sourceNegative = ["panels-focus", "panels-label", "panels-poll-focus", "panels-stale-error"].includes(negative) || negative?.startsWith("recovery-");
const recoveryUrl = "https://manga-recovery.invalid/comic/synthetic-recovery";
const recoveryProfiles = ["immediate-failure", "delayed-failure", "retry-complete"];
const service = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
const serviceExit = new Promise(resolve => service.once("exit", resolve));
const faults = [], profiles = [], frozenRuns = [], frozenFixtureUrls = new Map(), network = new WeakMap();
const viewports = [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 568, height: 320 }];
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
let browser, origin, checks = 0;
async function run(name, task) {
  if (caseFilter && !name.includes(caseFilter)) return;
  if (recoveryOnly !== name.startsWith("recovery:")) return;
  if (panelsOnly && !name.startsWith("panels:")) return;
  if (negative && !name.startsWith(negative.startsWith("recovery-") ? "recovery:" : negative.startsWith("panels-") ? "panels:" : negative === "reader-width" ? "reader:" : "details:")) return;
  await task(); checks++; console.log(`PASS ${name}`);
}

try {
  origin = await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("synthetic manga fixture startup timed out")), 15000);
    service.stdout.on("data", bytes => { output += bytes; const match = /http:\/\/127\.0\.0\.1:\d+/.exec(output); if (match) { clearTimeout(timer); resolve(match[0]); } });
    service.once("error", error => { clearTimeout(timer); reject(error); });
    service.once("exit", code => { clearTimeout(timer); reject(new Error(`fixture exited before startup (${code})`)); });
  });
  browser = await chromium.launch({ executablePath, headless: true });
  for (const viewport of viewports) {
    const profile = `${viewport.width}x${viewport.height}`;
    if (viewport.width === 390) await run("library resume: one tap restores the saved page and native Back returns to the library", async () => {
      const page = await launch(viewport, "manga-layout", "", { isMobile: true, hasTouch: true });
      const shelf = page.getByRole("region", { name: "继续阅读", exact: true });
      const id = "fixture-manga-layout-1";
      const detailReads = () => network.get(page).filter(record => new URL(record.url).pathname === `/api/manga/${id}`).length;
      try {
        assert.equal(await shelf.count(), 0);
        const firstComic = page.locator(".channel-card.manga").first();
        const title = await firstComic.locator("strong").textContent();
        await firstComic.tap();
        await page.locator(".manga-chapter-open").first().tap();
        await waitReader(page, 1);
        await scrollToSecondPage(page, viewport);
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        await page.locator(".manga-detail-summary").waitFor();
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        const button = shelf.getByRole("button");
        await button.waitFor();
        assert.equal(await button.locator("strong").textContent(), title);
        assert.equal(await button.locator("span").textContent(), "第 1 话 · 第 2 张");
        await assertTargets(page, ".manga-library-resume button", "one-tap manga resume");
        await assertHorizontalBounds(page);
        const before = detailReads();
        const retired = await button.elementHandle();
        await button.tap();
        await waitReader(page, 1);
        await page.waitForFunction(() => document.querySelector("[data-manga-progress-current]")?.textContent === "第 2 / 3 张");
        const restored = await page.locator(".manga-reader-page").nth(1).boundingBox();
        assert(restored.y >= -1 && restored.y < viewport.height / 2, "the saved page is in view");
        assert.equal(detailReads(), before, "the library action opens the chapter without reading comic detail");
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        await button.waitFor();
        assert.match(new URL(page.url()).hash, /^#channel\?mode=manga/);
        const libraryUrl = page.url();
        await retired.evaluate(node => node.click());
        assert.equal(page.url(), libraryUrl, "a detached resume control cannot navigate the new view");

        const chapterPath = `/api/manga/${id}/chapters/1`;
        const cacheModule = await page.evaluate(() => performance.getEntriesByType("resource")
          .find(entry => new URL(entry.name).pathname.endsWith("/js/cache.js"))?.name);
        assert(cacheModule);
        await page.waitForFunction(async ({ cacheModule, chapterPath }) => {
          const { readCachedJson } = await import(cacheModule);
          return (await readCachedJson(location.origin, chapterPath))?.payload?.chapter?.images?.length === 3;
        }, { cacheModule, chapterPath });
        await page.route(url => url.pathname === chapterPath || url.pathname === "/api/image-library/items" && url.searchParams.get("mode") === "manga",
          route => route.fulfill({ status: 503, json: { error: "合成离线" } }));
        await page.evaluate(async cacheModule => {
          const { clearCachedJsonByPrefix } = await import(cacheModule);
          await clearCachedJsonByPrefix(location.origin, "/api/image-library/items?mode=manga");
        }, cacheModule);
        await page.reload();
        await page.getByText("韩漫书库暂时打不开", { exact: true }).waitFor();
        await button.tap();
        await waitReader(page, 1);
        await page.getByText("电脑端暂时未连接，当前章节仍可继续阅读。", { exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector("[data-manga-progress-current]")?.textContent === "第 2 / 3 张");
      } finally { await page.close(); }
    });
    if (viewport.width === 390) await run("reader: chapter entry can render fresh while the response cache is busy", async () => {
      const page = await launch(viewport, "manga-layout", "", { reuseFrozen: true, isMobile: true, hasTouch: true });
      const endpoint = "/api/manga/fixture-manga-layout-1/chapters/1";
      const title = page.locator(".manga-reader-title");
      const open = () => page.locator(".manga-chapter-open").first().tap();
      const reads = () => network.get(page).filter(request => new URL(request.url).pathname === endpoint).length;
      const freshTitle = "隔离测试更新的章节标题";
      let hold = false;
      const release = async () => {
        if (hold) { hold = false; await page.evaluate(() => releaseMangaResponseCache()); }
      };
      const acquire = async () => { await holdMangaResponseCache(page); hold = true; };
      const back = async () => {
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        await page.locator(".manga-chapter-open").first().waitFor();
      };
      try {
        await page.locator(".channel-card.manga").first().tap();
        await open();
        await waitReader(page, 1);
        const cacheModule = await page.evaluate(() => performance.getEntriesByType("resource")
          .find(entry => new URL(entry.name).pathname.endsWith("/js/cache.js"))?.name);
        assert(cacheModule);
        const cached = async wanted => page.waitForFunction(async ({ cacheModule, endpoint, wanted }) => {
          const { readCachedJson } = await import(cacheModule);
          const payload = (await readCachedJson(location.origin, endpoint))?.payload;
          return payload?.chapter?.images?.length === 3 && (!wanted || payload.chapter.title === wanted) ? payload : false;
        }, { cacheModule, endpoint, wanted }).then(handle => handle.jsonValue());
        const initial = await cached();
        await back();
        let response = { comic: initial.comic, chapter: { ...initial.chapter, title: freshTitle } };
        let status = 200;
        await page.route(url => url.pathname === endpoint, route => route.fulfill({ status, json: response }));
        const initialReads = reads();
        await acquire();
        const started = Date.now();
        await open();
        if (measureSerialChapter) {
          await new Promise(resolve => setTimeout(resolve, 750));
          assert.equal(reads(), initialReads, "the baseline sends zero chapter GETs before IndexedDB completes");
          assert.equal(await title.count(), 0);
          console.log(`Chapter baseline had no GET or reader after ${Date.now() - started} ms with IndexedDB held`);
          await release();
        }
        await title.filter({ hasText: freshTitle }).waitFor({ timeout: 6000 });
        const freshPaintMs = Date.now() - started;
        assert.equal(reads(), initialReads + 1);
        const fresh = await title.elementHandle();
        await release();
        await cached(freshTitle);
        await assertSameNode(fresh, ".manga-reader-title", "the late cache read cannot replace the fresh chapter");
        if (measureSerialChapter) return;
        assert(!((await page.locator("#viewMeta").textContent()).includes("缓存")));
        console.log(`Chapter formed its fresh reader in ${freshPaintMs} ms while IndexedDB was held`);

        for (const code of [503, 200]) {
          await back();
          status = code;
          response = code === 503 ? { error: "合成离线" }
            : { comic: initial.comic, chapter: { ...initial.chapter, index: 2, title: "另一话" } };
          const before = reads();
          await acquire();
          const answered = page.waitForResponse(value => new URL(value.url()).pathname === endpoint);
          await open();
          assert.equal((await answered).status(), code);
          assert.equal(await title.count(), 0, "an unusable response waits for the held cache fallback");
          await release();
          await title.filter({ hasText: freshTitle }).waitFor();
          await page.getByText("电脑端暂时未连接，当前章节仍可继续阅读。", { exact: true }).waitFor();
          assert.equal(reads(), before + 1);
        }
      } finally { await release(); await page.close(); }
    });
    if (viewport.width === 320) await run("library resume: legacy positions, source ownership and unseen catalog rows", async () => {
      const page = await launch(viewport);
      const shelf = page.getByRole("region", { name: "继续阅读", exact: true });
      let partial = true;
      try {
        await page.evaluate(() => {
          const progress = (day, source = location.origin, owner = "guest") => ({
            chapterIndex: 2, pageIndex: 3, comicTitle: `合成续读 ${day}`, source, owner, updatedAt: `2026-11-${day}`
          });
          localStorage.setItem("fanhao.android.mangaReadingProgress.v1", JSON.stringify({
            "fixture-manga-layout-1": { chapterIndex: 1, pageIndex: 2, updatedAt: "2026-11-07" },
            "fixture-manga-layout-2": progress("08"),
            "fixture-manga-layout-3": progress("11", "https://another-server.invalid"),
            otherAccount: progress("10", location.origin, "account:somebody"),
            unseenNew: progress("09"),
            unseenSecond: progress("06"),
            unseenThird: progress("05"),
            staleLegacy: { chapterIndex: 1, pageIndex: 2, updatedAt: "2026-11-12" }
          }));
        });
        await page.route(url => url.pathname === "/api/image-library/items" && url.searchParams.get("mode") === "manga", async route => {
          const response = await route.fetch();
          const data = await response.json();
          const limit = Number(new URL(route.request().url()).searchParams.get("limit"));
          const filler = Array.from({ length: 12 }, (_, index) => ({
            type: "manga", id: `filler-${index}`, title: `合成目录 ${index}`, chapterCount: 1, doneChapterCount: 1
          }));
          await route.fulfill({ response, json: partial && !data.query
            ? { ...data, items: [...data.items, ...filler], total: limit + 20, nextOffset: limit }
            : data });
        });
        await page.reload();
        await page.waitForFunction(() => document.querySelectorAll(".manga-library-resume button").length === 4);
        const titles = await page.locator(".channel-card.manga strong").allTextContents();
        assert.deepEqual(await shelf.locator("button strong").allTextContents(), ["合成续读 09", titles[1], "合成续读 06", "合成续读 05"]);
        await assertTargets(page, ".manga-library-resume button", "narrow manga resume");
        await assertHorizontalBounds(page);
        partial = false;
        await page.reload();
        await page.waitForFunction(() => document.querySelectorAll(".manga-library-resume button").length === 1);
        assert.deepEqual(await shelf.locator("button strong").allTextContents(), [titles[1]], "a complete catalog rules out unavailable and unowned records");
        await page.evaluate(() => { location.hash = "#channel?mode=manga&query=不存在的漫画"; });
        await page.getByText("没有搜到「不存在的漫画」。", { exact: true }).waitFor();
        assert.equal(await shelf.count(), 0, "search results remain limited to the query");
      } finally { await page.close(); }
    });
    await run(`details: ${profile} long, short and fallback text remain readable with local-only expansion`, async () => {
      const page = await launch(viewport);
      let retiredToggle;
      try {
        for (let index = 0; index < 3; index++) {
          const title = await page.locator(".channel-card.manga strong").nth(index).textContent();
          await page.locator(".channel-card.manga").nth(index).click();
          await page.locator(".manga-detail-summary").waitFor();
          await page.waitForLoadState("networkidle"); await frames(page);
          const titleLayout = await visibleTail(page.locator(".manga-detail-body > strong"), `${profile} manga detail title`);
          assert.equal(await page.locator(".manga-detail-body > strong").textContent(), title);
          const description = page.locator(".manga-detail-description"), toggle = page.locator(".manga-detail-description-toggle");
          assert.equal(await page.locator(".manga-chapter-card").count(), 3);
          if (index === 0) {
            assert.equal(await toggle.count(), 1); assert.equal(await toggle.getAttribute("aria-expanded"), "false");
            const controlled = await toggle.getAttribute("aria-controls"); assert(controlled);
            assert.equal(await description.getAttribute("id"), controlled);
            assert.equal(await page.locator(`#${controlled}`).count(), 1, "description control names exactly one paragraph");
            const nodes = await Promise.all([".manga-detail-summary", ".manga-detail-body > strong", ".manga-detail-description", ".manga-chapter-list", ".manga-detail-description-toggle"].map(selector => page.locator(selector).elementHandle()));
            const before = await uiSnapshot(page), requests = network.get(page).length;
            await toggle.click(); await frames(page);
            assert.equal(await toggle.getAttribute("aria-expanded"), "true"); assert.equal(await toggle.textContent(), "收起简介");
            const descriptionLayout = await visibleTail(description, `${profile} expanded description`);
            assert.equal(await toggle.evaluate(node => document.activeElement === node), true, "expanding retains native button focus");
            await page.keyboard.press("Enter"); await frames(page);
            assert.equal(await toggle.getAttribute("aria-expanded"), "false"); assert.equal(await toggle.textContent(), "展开简介");
            assert.equal(await toggle.evaluate(node => document.activeElement === node), true, "collapsing retains native button focus");
            const collapsed = await description.evaluate(node => ({ height: node.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(node).lineHeight) }));
            assert(collapsed.height <= 4 * collapsed.lineHeight + 1, "long description returns to four visible lines");
            assert.deepEqual(await uiSnapshot(page), before, "description toggle preserves route, history and browser storage");
            assert.equal(network.get(page).length, requests, "description toggle performs no HTTP requests");
            for (const node of nodes) assert.equal(await node.evaluate(value => value.isConnected), true, "description toggle preserves the mounted nodes");
            retiredToggle = nodes.at(-1);
            profiles.push({ profile, case: "long", title: titleLayout, description: descriptionLayout });
          } else {
            assert.equal(await toggle.count(), 0, "short and fallback descriptions have no expansion control");
            assert.equal(await description.getAttribute("aria-expanded"), null);
            const descriptionLayout = await visibleTail(description, `${profile} ${index === 1 ? "short" : "fallback"} description`);
            if (index === 1) {
              const before = await uiSnapshot(page), requests = network.get(page).length;
              await retiredToggle.evaluate(node => node.click()); await frames(page);
              assert.equal(await retiredToggle.getAttribute("aria-expanded"), "false", "a retired description control cannot toggle its old panel");
              assert.deepEqual(await uiSnapshot(page), before); assert.equal(network.get(page).length, requests);
              assert.equal(await description.evaluate(node => node.classList.contains("is-collapsed")), false);
            } else assert.equal(await description.textContent(), "章节目录与下载状态以电脑端采集结果为准。");
            profiles.push({ profile, case: index === 1 ? "short" : "fallback", title: titleLayout, description: descriptionLayout });
          }
          await assertTargets(page, ".manga-detail-actions button, .manga-detail-actions a, .manga-chapter-open, .manga-chapter-card > a, .manga-detail-description-toggle", `${profile} detail`);
          await assertHorizontalBounds(page);
          assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
          await page.locator(".channel-card.manga").first().waitFor(); assert.equal(await page.locator(".channel-card.manga").count(), 3);
        }
      } finally { await page.close(); }
    });
    if (viewport.width === 320) await run("catalog search: find a deep chapter locally and keep input through revalidation", async () => {
      const page = await launch(viewport, "manga-layout", "", { isMobile: true, hasTouch: true, reuseFrozen: true });
      const id = "fixture-manga-layout-1", detailPath = `/api/manga/${id}`;
      const chapterPath = `${detailPath}/chapters/219`;
      let refreshed = false, hold = null;
      const chapters = () => Array.from({ length: 240 }, (_, offset) => {
        const index = offset + 1, count = index === 41 || index === 220 ? 0 : 3;
        const title = index === 219 ? (refreshed ? "Moonlight 晨雾" : "Moonlight 薄雾") : `合成章节 ${index}`;
        return { index, title, imageCount: count, downloadedCount: count, status: count ? "downloaded" : "pending" };
      });
      await page.route(url => url.pathname === detailPath, async route => {
        const gate = hold;
        if (gate) { gate.started.resolve(); await gate.release.promise; }
        const response = await route.fetch(), data = await response.json();
        await route.fulfill({ json: { ...data, comic: { ...data.comic, chapterCount: 240, chapters: chapters() } } });
      });
      await page.route(url => url.pathname === chapterPath, async route => {
        const source = new URL(route.request().url());
        source.pathname = `${detailPath}/chapters/1`;
        const response = await route.fetch({ url: source.href }), data = await response.json();
        await route.fulfill({ json: { ...data, chapter: { ...data.chapter, ...chapters()[218], navigation: { position: 219, total: 240 } } } });
      });
      const trigger = page.getByRole("button", { name: "搜索章节", exact: true });
      const dialog = page.getByRole("dialog", { name: "搜索漫画章节", exact: true });
      const input = dialog.getByRole("searchbox", { name: "搜索话数或章节标题" });
      const readCount = () => network.get(page).filter(record => new URL(record.url).pathname.startsWith(detailPath)).length;
      try {
        await page.locator(".channel-card.manga").first().tap();
        await trigger.waitFor(); await page.waitForLoadState("networkidle");
        const initialRows = await page.locator(".manga-chapter-card").count();
        assert(initialRows > 0 && initialRows < 219);
        const initialList = await page.locator(".manga-chapter-list").elementHandle();
        const beforeSearch = readCount();
        await trigger.tap();
        await dialog.getByText("可搜索全部 240 话", { exact: true }).waitFor();
        assert.equal(await input.evaluate(node => document.activeElement === node), true);
        await input.fill("第２２０話");
        const unavailable = dialog.getByRole("button", { name: /合成章节 220.*等待下载/ });
        assert.equal(await unavailable.isDisabled(), true);
        const typed = await input.evaluate(node => {
          const panel = node.closest(".manga-catalog-search");
          const normalize = String.prototype.normalize;
          let normalizedTitles = 0;
          String.prototype.normalize = function (...args) {
            if (args[0] === "NFKC" && String(this).startsWith("合成章节 ")) normalizedTitles++;
            return normalize.apply(this, args);
          };
          try {
            const results = ["合", "合成", "合成章", "章节 ２２", "合成章节"].map(query => {
              node.value = query;
              node.dispatchEvent(new Event("input", { bubbles: true }));
              return {
                status: panel.querySelector('[role="status"]').textContent,
                indexes: Array.from(panel.querySelectorAll("li button"), button => Number(button.dataset.chapterIndex))
              };
            });
            return { results, normalizedTitles };
          } finally { String.prototype.normalize = normalize; }
        });
        const initialMatches = { status: "匹配 239 话", indexes: Array.from({ length: 40 }, (_, index) => index + 1) };
        assert.deepEqual(typed.results, [initialMatches, initialMatches, initialMatches,
          { status: "匹配 11 话", indexes: [22, 220, 221, 222, 223, 224, 225, 226, 227, 228, 229] }, initialMatches]);
        assert.equal(typed.normalizedTitles, 239, "different text queries normalize the current catalogue titles only once");
        await dialog.getByText("匹配 239 话", { exact: true }).waitFor();
        assert.equal(await dialog.locator("li").count(), 40);
        const continued = await dialog.locator(".manga-catalog-search-results ul").evaluate(list => {
          const more = list.nextElementSibling, original = [...list.children];
          const create = document.createElement, normalize = String.prototype.normalize;
          const pages = [];
          let rowBuilds = 0, normalizedTitles = 0;
          document.createElement = function (tag, ...args) {
            if (tag === "li") rowBuilds++;
            return create.call(this, tag, ...args);
          };
          String.prototype.normalize = function (...args) {
            if (args[0] === "NFKC" && String(this).startsWith("合成章节 ")) normalizedTitles++;
            return normalize.apply(this, args);
          };
          try {
            for (let page = 0; page < 5; page++) {
              more.focus({ preventScroll: true });
              more.click();
              pages.push({ rows: list.children.length, focused: document.activeElement?.dataset.chapterIndex, eof: more.hidden });
            }
          } finally {
            document.createElement = create;
            String.prototype.normalize = normalize;
          }
          return { pages, rowBuilds, normalizedTitles, retained: original.every((node, index) => node === list.children[index]) };
        });
        assert.deepEqual(continued.pages, [
          { rows: 80, focused: "42", eof: false },
          { rows: 120, focused: "81", eof: false },
          { rows: 160, focused: "121", eof: false },
          { rows: 200, focused: "161", eof: false },
          { rows: 239, focused: "201", eof: true }
        ]);
        assert.equal(continued.rowBuilds, 199, "continuation constructs only newly revealed result rows");
        assert.equal(continued.normalizedTitles, 0, "continuation reuses the current query matches");
        assert.equal(continued.retained, true, "continuation retains the initial result nodes");
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        assert.equal(await dialog.count(), 0);
        assert.equal(await trigger.evaluate(node => document.activeElement === node), true);
        assert.equal(await initialList.evaluate(node => node.isConnected), true);
        assert.equal(await page.locator(".manga-chapter-card").count(), initialRows);
        assert.equal(readCount(), beforeSearch, "search and result paging do not fetch the directory or chapters");

        await trigger.tap(); await input.fill("第２１９話");
        const chapter = dialog.getByRole("button", { name: /Moonlight 薄雾.*第 219 话/ });
        await chapter.waitFor();
        await assertTargets(page, ".manga-catalog-search li button, .manga-catalog-search input", "chapter search");
        await assertHorizontalBounds(page);
        const retired = await chapter.elementHandle();
        await chapter.tap();
        await page.waitForURL(url => new URLSearchParams(url.hash.split("?")[1]).get("chapterIndex") === "219");
        await page.getByText("Moonlight 薄雾", { exact: true }).first().waitFor();
        assert.equal(readCount(), beforeSearch + 1);

        refreshed = true;
        hold = { started: Promise.withResolvers(), release: Promise.withResolvers() };
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        await hold.started.promise;
        await trigger.tap(); await input.fill("薄雾");
        const staleResult = dialog.getByRole("button", { name: /Moonlight 薄雾/ });
        await staleResult.waitFor();
        const retained = await input.elementHandle();
        const replacedTrigger = await trigger.elementHandle();
        await input.dispatchEvent("compositionstart");
        hold.release.resolve();
        await page.waitForFunction(node => !node.isConnected, replacedTrigger);
        await staleResult.evaluate(node => node.click());
        await dialog.getByText("章节目录已更新，请重新选择", { exact: true }).waitFor();
        await input.dispatchEvent("compositionend");
        await dialog.getByText("没有匹配的章节", { exact: true }).waitFor();
        assert.equal(await retained.evaluate(node => node.isConnected && document.activeElement === node), true);
        assert.equal(await input.inputValue(), "薄雾");
        await input.fill("mOonlight 晨雾");
        await dialog.getByRole("button", { name: /Moonlight 晨雾.*第 219 话/ }).waitFor();
        const url = page.url();
        await retired.evaluate(node => node.click());
        assert.equal(page.url(), url, "a retired search result cannot open a chapter");
      } finally { hold?.release.resolve(); await page.close(); }
    });
    if (viewport.width === 320) await run("details: a missing remote manga retires the cached directory while offline fallback stays usable", async () => {
      const page = await launch(viewport, "manga-layout", "", { isMobile: true, hasTouch: true, reuseFrozen: true });
      const detailPath = "/api/manga/fixture-manga-layout-1";
      const card = page.locator(".channel-card.manga").first();
      const chapter = page.locator(".manga-chapter-open").first();
      const offline = page.getByText("电脑端暂时未连接，当前书籍资料和目录来自手机缓存。", { exact: true });
      let gate;
      await page.route(url => url.pathname === detailPath, async route => {
        const held = gate;
        if (!held) { await route.continue(); return; }
        held.started.resolve();
        await held.release.promise;
        await route.fulfill({ status: held.status, json: { error: "Synthetic manga detail unavailable" } });
      });
      const receive = async (status) => {
        gate = { status, started: Promise.withResolvers(), release: Promise.withResolvers() };
        await card.tap(); await gate.started.promise;
        await chapter.waitFor();
      };
      const returnToLibrary = async () => {
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        await card.waitFor();
      };
      try {
        await card.tap(); await chapter.waitFor(); await page.waitForLoadState("networkidle");
        await returnToLibrary();
        await receive(404);
        await page.getByRole("button", { name: "搜索章节", exact: true }).tap();
        const dialog = page.getByRole("dialog", { name: "搜索漫画章节", exact: true });
        await dialog.waitFor();
        const response = page.waitForResponse(result => new URL(result.url()).pathname === detailPath && result.status() === 404);
        gate.release.resolve(); await response; await frames(page);
        assert.equal(await offline.count(), 0, "an authoritative 404 must not be presented as a transient disconnection");
        await page.getByText("这部漫画已从本地书库移除，或书籍资料尚未建立。", { exact: true }).waitFor();
        assert.equal(await chapter.count(), 0, "a missing remote manga must retire its current cached directory");
        assert.equal(await dialog.count(), 0, "the previous directory search must retire with the missing details");
        await page.getByRole("button", { name: "返回书库", exact: true }).click();
        await card.waitFor();

        await receive(503);
        gate.release.resolve();
        await offline.waitFor();
        assert.equal(await chapter.isVisible(), true, "a transient failure must preserve locally cached chapters");
      } finally { gate?.release.resolve(); await page.close(); }
    });
    await run(`reader: ${profile} full chapter heading, real next/catalog and saved-page resume stay usable`, async () => {
      const page = await launch(viewport);
      try {
        await page.locator(".channel-card.manga").first().click(); await page.locator(".manga-chapter-open").first().waitFor();
        const chapterTitle = await page.locator(".manga-chapter-open strong").first().textContent();
        await page.locator(".manga-chapter-open").first().click(); await waitReader(page, 1);
        const heading = await visibleTail(page.locator("h3.manga-reader-title"), `${profile} normal-flow chapter title`);
        assert.equal(await page.locator("h3.manga-reader-title").textContent(), chapterTitle);
        assert.equal(await page.locator(".manga-reader-page img").count(), 3);
        await assertHorizontalBounds(page, true);
        await assertTargets(page, ".manga-chapter-navigation button, .manga-chapter-navigation a", `${profile} reader`);
        const topNav = page.getByRole("navigation", { name: "章节导航", exact: true });
        assert.equal(await topNav.getByRole("button", { name: "上一话", exact: true }).isEnabled(), false);
        await topNav.getByRole("button", { name: /^下一话：/ }).click(); await waitReader(page, 2);
        await assertHorizontalBounds(page, true);
        await topNav.getByRole("button", { name: "返回章节目录", exact: true }).click();
        await page.locator(".manga-chapter-open").first().waitFor(); assert.equal(await page.locator(".manga-chapter-open").count(), 3);
        await page.locator(".manga-chapter-open").first().click(); await waitReader(page, 1);
        await scrollToSecondPage(page, viewport);
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
        const continuation = page.locator(".manga-continue"); await continuation.waitFor();
        assert.match(await continuation.textContent(), /继续第 1 话 · 第 2 张/);
        await assertTargets(page, ".manga-continue", `${profile} saved-page continuation`);
        await continuation.click(); await waitReader(page, 1);
        await page.waitForFunction(() => document.querySelector("[data-manga-progress-current]")?.textContent === "第 2 / 3 张");
        const restored = await page.locator(".manga-reader-page").nth(1).boundingBox();
        assert(restored.y >= -1 && restored.y < viewport.height / 2, `continued page is restored in the viewport: ${JSON.stringify(restored)}`);
        assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true); await page.locator(".manga-chapter-open").first().waitFor();
        await page.locator(".manga-chapter-open").first().click(); await waitReader(page, 1);
        const resume = page.locator(".manga-reader-resume"); await resume.waitFor(); await assertTargets(page, ".manga-reader-resume", `${profile} reader resume`);
        await resume.click();
        await page.waitForFunction(() => document.querySelector("[data-manga-progress-current]")?.textContent === "第 2 / 3 张");
        await assertHorizontalBounds(page, true); profiles.push({ profile, case: "reader", heading, resumedPage: 2 });
      } finally { await page.close(); }
    });
    if (viewport.width === 320) await run("reader: explicit directory return retains the filtered library parent", async () => {
      const page = await launch(viewport, "manga-layout", "", { reuseFrozen: true, isMobile: true, hasTouch: true });
      const cards = page.locator(".channel-card.manga");
      const chapter = page.locator(".manga-chapter-open").last();
      const back = () => page.evaluate(() => window.fanhaoHandleNativeBack());
      const catalog = () => page.getByRole("navigation", { name: "章节导航", exact: true })
        .getByRole("button", { name: "返回章节目录", exact: true }).click();
      try {
        const query = (await cards.first().locator("strong").textContent()).slice(0, 16);
        await page.evaluate(query => { location.hash = `channel?mode=manga&query=${encodeURIComponent(query)}`; }, query);
        await page.waitForURL(url => new URLSearchParams(url.hash.split("?")[1]).get("query") === query);
        await page.waitForFunction(() => document.querySelectorAll(".channel-card.manga").length === 1);
        const libraryUrl = page.url();
        await cards.first().tap(); await chapter.waitFor();
        await chapter.scrollIntoViewIfNeeded(); await frames(page);
        const position = await page.evaluate(() => scrollY);
        assert(position > 0, "the original chapter directory is scrolled");
        await chapter.tap(); await waitReader(page, 3);
        await scrollToSecondPage(page, viewport);
        await catalog(); await chapter.waitFor(); await frames(page);
        assert(Math.abs(await page.evaluate(() => scrollY) - position) < 3, "the directory button must recover the mounted parent's scroll");
        assert.equal(await back(), true);
        await cards.first().waitFor();
        assert.equal(page.url(), libraryUrl, "the next Back must restore the filtered book list");
        assert.equal(await cards.count(), 1);

        await page.evaluate(() => { location.hash = "channel?mode=manga&sort=title"; });
        await page.waitForURL(url => new URLSearchParams(url.hash.split("?")[1]).get("sort") === "title");
        const sortedLibraryUrl = page.url();
        const resume = page.getByRole("region", { name: "继续阅读", exact: true }).getByRole("button");
        await resume.tap(); await waitReader(page, 3);
        await catalog(); await chapter.waitFor();
        assert.equal(await back(), true);
        await cards.first().waitFor();
        assert.equal(page.url(), sortedLibraryUrl, "a chapter opened directly by resume retains its library sort");
      } finally { await page.close(); }
    });
    if (viewport.width === 390) await run("reader: native Back from a cold chapter returns through manga parents", async () => {
      for (const entry of ["direct link", "saved route"]) {
        const page = await launch(viewport, "manga-layout", "", { reuseFrozen: true, isMobile: true, hasTouch: true });
        const id = "fixture-manga-layout-1";
        const back = () => page.evaluate(() => window.fanhaoHandleNativeBack());
        try {
          // The next document starts without an in-memory navigation stack.
          await page.evaluate(({ entry, id }) => {
            const url = new URL(location.href);
            url.hash = entry === "direct link" ? `mangaChapter?id=${id}&chapterIndex=1` : "";
            if (entry === "saved route") localStorage.setItem("fanhao.android.lastView", JSON.stringify({
              view: "mangaChapter", params: { id, chapterIndex: "1" }
            }));
            history.replaceState(null, "", url);
          }, { entry, id });
          await page.reload();
          await waitReader(page, 1);
          assert.equal(await back(), true);
          assert.equal(new URL(page.url()).hash, `#mangaDetail?id=${id}`, `${entry} returns to the same comic`);
          await page.locator(".manga-chapter-open").first().waitFor();
          assert.equal(await back(), true);
          assert.match(new URL(page.url()).hash, /^#channel\?mode=manga(&|$)/, `${entry} returns from the comic to the manga library`);
          await page.locator(".channel-card.manga").first().waitFor();
          assert.equal(await back(), false, "only the manga library hands Back to Android");
        } finally { await page.close(); }
      }
    });
    if (viewport.width === 390) await run("reader: failed continuation only restores the saved page on retry", async () => {
      for (const recovery of ["返回目录", "Android Back", "重新读取"]) {
        const page = await launch(viewport, "manga-layout", "", { reuseFrozen: true, isMobile: true, hasTouch: true });
        try {
          const id = "fixture-manga-layout-1";
          const endpoint = `/api/manga/${id}/chapters/1`;
          let chapterReads = 0;
          await page.route(url => url.pathname === endpoint, route => {
            if (++chapterReads === 1) return route.fulfill({ status: 503, json: { error: "合成离线" } });
            return route.continue();
          });
          await page.evaluate(id => {
            const key = `fanhao.android.mangaReadingProgress.v2:${JSON.stringify([location.origin, "guest"])}`;
            localStorage.setItem(key, JSON.stringify({ [id]: { chapterIndex: 1, pageIndex: 2, pageTotal: 3 } }));
          }, id);
          await page.locator(".channel-card.manga").first().tap();
          await page.locator(".manga-continue").tap();
          const failure = page.locator(".manga-connection-failure");
          await failure.getByText("章节暂时打不开", { exact: true }).waitFor();
          const retry = recovery === "重新读取";
          if (recovery === "Android Back") assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
          else await failure.getByRole("button", { name: recovery, exact: true }).tap();
          if (!retry) await page.locator(".manga-chapter-open").first().tap();
          await waitReader(page, 1);
          assert.equal(await page.locator("[data-manga-progress-current]").textContent(), `第 ${retry ? 2 : 1} / 3 张`, recovery);
          if (!retry) await page.getByRole("button", { name: "回到第 2 张", exact: true }).waitFor();
          assert.equal(chapterReads, 2);
        } finally { await page.close(); }
      }
    });
    if (viewport.width === 390) await run(`reader: ${profile} image retry keeps the current chapter and retires old controls`, async () => {
      const page = await launch(viewport, "manga-layout", "", { isMobile: true, hasTouch: true });
      const held = { 2: Promise.withResolvers(), 3: Promise.withResolvers() };
      const reads = { 2: 0, 3: 0 };
      const chapterReads = () => network.get(page).filter(record => /\/api\/manga\/[^/]+\/chapters\/1$/u.test(new URL(record.url).pathname)).length;
      const figure = index => page.locator(`.manga-reader-page[data-manga-page-position="${index}"]`);
      const retryFor = index => figure(index).locator(".manga-reader-page-retry");
      const imageRequest = index => page.waitForRequest(request => new URL(request.url()).pathname.endsWith(`/1/${index}.svg`));
      const fail = route => route.fulfill({ status: 503, headers: { "Cache-Control": "no-store" }, json: { error: "合成图片暂不可用" } });
      try {
        await page.route(url => /\/fixture\/manga-page\/[^/]+\/[^/]+\/1\/[23]\.svg$/u.test(url.pathname), async route => {
          const index = Number(new URL(route.request().url()).pathname.match(/([23])\.svg$/u)[1]);
          const request = ++reads[index];
          if (request === 1) return fail(route);
          if (request === 2) {
            await held[index].promise;
            if (index === 2) return fail(route);
          }
          await route.continue().catch(() => {});
        });
        await page.locator(".channel-card.manga").first().tap();
        await page.locator(".manga-chapter-open").first().tap();
        await waitReader(page, 1);
        await scrollToSecondPage(page, viewport);
        const retry = retryFor(2), image = figure(2).locator("img");
        await retry.waitFor(); await assertTargets(page, ".manga-reader-page-retry", "manga image retry");
        assert.equal(await image.evaluate(node => node.naturalWidth), 0);
        const before = await page.evaluate(() => ({ url: location.href, history: history.length, scroll: scrollY,
          page: document.querySelector(".manga-reader-progress-track").getAttribute("aria-valuenow") }));
        const first = await figure(1).locator("img").elementHandle(), second = await image.elementHandle();
        assert.equal(chapterReads(), 1);
        await Promise.all([imageRequest(2), retry.press("Enter")]);
        assert.equal(await retry.getAttribute("aria-busy"), "true");
        await retry.evaluate(button => { button.click(); button.click(); });
        await frames(page);
        assert.equal(reads[2], 2, "pending image retry suppresses duplicate activation");
        held[2].resolve();
        await figure(2).getByRole("button", { name: "重试第 2 张", exact: true }).waitFor();
        assert.equal(await retry.evaluate(button => button === document.activeElement), true);
        await Promise.all([imageRequest(2), retry.press("Enter")]);
        await image.evaluate(node => node.decode());
        await retry.waitFor({ state: "detached" });
        assert.equal(await image.evaluate(node => node.naturalWidth), 720);
        assert.equal(await figure(2).evaluate(node => node === document.activeElement), true);
        for (const node of [first, second]) assert.equal(await node.evaluate(img => img.isConnected), true);
        assert.deepEqual(await page.evaluate(() => ({ url: location.href, history: history.length, scroll: scrollY,
          page: document.querySelector(".manga-reader-progress-track").getAttribute("aria-valuenow") })), before);
        assert.equal(chapterReads(), 1, "one recovered image must not refetch chapter metadata");
        assert.equal(reads[2], 3);

        await figure(3).scrollIntoViewIfNeeded();
        const oldRetry = retryFor(3);
        await oldRetry.waitFor();
        await figure(3).evaluate(node => { window.retiredMangaImage = node.querySelector("img"); window.retiredMangaRetry = node.querySelector("button"); });
        await Promise.all([imageRequest(3), oldRetry.press("Enter")]);
        await page.getByRole("navigation", { name: "章节导航", exact: true }).getByRole("button", { name: /^下一话：/ }).click();
        await waitReader(page, 2);
        held[3].resolve();
        await page.evaluate(() => {
          retiredMangaImage.dispatchEvent(new Event("load"));
          retiredMangaImage.dispatchEvent(new Event("error"));
          retiredMangaRetry.click();
        });
        await frames(page);
        assert.equal(reads[3], 2);
        assert.equal(await page.locator(".manga-reader-page-retry").count(), 0, "retired image callbacks cannot change the next chapter");
      } finally {
        held[2].resolve(); held[3].resolve();
        await page.close();
      }
    });
    await run(`panels: ${profile} accessible add controls, full task text and poll focus stay usable without writes`, async () => {
      const page = await launch(viewport, "manga-panels");
      try {
        await page.locator('[data-manga-task-id="fixture-manga-panels-running"]').waitFor();
        await page.waitForLoadState("networkidle"); await frames(page);
        const before = await uiSnapshot(page);
        const add = page.locator("[data-manga-add-toggle]");
        assert.equal(await add.getAttribute("aria-expanded"), "false");
        await add.click(); await frames(page);
        const input = page.locator(".manga-add-form input");
        assert.equal(await page.getByRole("textbox", { name: "漫画作品链接", exact: true }).count(), 1, "add URL input has an explicit accessible name");
        assert.equal(await input.evaluate(node => document.activeElement === node), true, "opening the add form focuses its new input");
        const formId = await add.getAttribute("aria-controls"); assert(formId);
        assert.equal(await input.locator("..").getAttribute("id"), formId); assert.equal(await page.locator(`#${formId}`).count(), 1);
        assert.equal(await add.getAttribute("aria-expanded"), "true");
        const draft = "https://manga-fixture.invalid/comic/layout-only.html";
        await input.fill(draft); await add.click(); await frames(page);
        assert.equal(await add.getAttribute("aria-expanded"), "false"); assert.equal(await input.count(), 0);
        assert.equal(await add.evaluate(node => document.activeElement === node), true, "closing the add form focuses its replacement trigger");
        await add.click(); await frames(page); assert.equal(await input.inputValue(), draft);
        assert.equal(await input.evaluate(node => document.activeElement === node), true);
        const history = page.locator(".manga-task-history-toggle");
        await history.click();
        await page.waitForFunction(() => document.querySelectorAll(".manga-task-card").length === 3);
        await page.waitForLoadState("networkidle"); await frames(page);
        assert.equal(await history.getAttribute("aria-expanded"), "true");
        assert.equal(await page.locator(".manga-task-card").count(), 3, "history renders all three distinct logical comic jobs");
        const textLayouts = [];
        for (const status of ["running", "failed", "complete"]) {
          const card = page.locator(`.manga-task-card.is-${status}`); assert.equal(await card.count(), 1);
          const title = await visibleTail(card.locator(".manga-task-card-head > div > strong"), `${profile} ${status} task title`);
          const message = await visibleTail(card.locator(".manga-job-progress-head > strong"), `${profile} ${status} task message`);
          const chapter = await visibleTail(card.locator(".manga-job-current"), `${profile} ${status} current chapter`);
          assert.equal(await card.getByRole("progressbar").getAttribute("aria-valuenow"), { running: "16", failed: "44", complete: "100" }[status]);
          textLayouts.push({ status, title, message, chapter });
        }
        await assertTargets(page, ".manga-library-actions button, .manga-add-form input, .manga-task-manager button", `${profile} panels`);
        await assertHorizontalBounds(page);
        const taskAction = page.locator('[data-manga-task-id="fixture-manga-panels-running"]').getByRole("button", { name: "书页", exact: true });
        const oldTaskAction = await taskAction.elementHandle(); await taskAction.focus();
        await observePoll(page);
        assert.equal(await oldTaskAction.evaluate(node => node.isConnected), false, "a real successful poll replaces the old task manager");
        assert.equal(await taskAction.evaluate(node => document.activeElement === node), true, "poll hands focus to the same job/action in the replacement manager");
        const inputNode = await input.elementHandle(); await input.click(); await observePoll(page);
        assert.equal(await inputNode.evaluate(node => node.isConnected && document.activeElement === node), true, "task polling preserves the user's newer input focus");
        assert.equal(await input.inputValue(), draft);
        await history.click(); await frames(page);
        assert.equal(await history.getAttribute("aria-expanded"), "false");
        assert.equal(await history.evaluate(node => document.activeElement === node), true);
        assert.equal(await page.locator(".manga-task-card").count(), 2, "collapsed history keeps only running and failed attention records");
        assert.deepEqual(await uiSnapshot(page), before, "read-only form/history interactions preserve route, history and browser storage");
        profiles.push({ profile, case: "panels", taskCount: 3, textLayouts, sameActionFocusAfterPoll: true, newerInputFocusPreserved: true });
      } finally { await page.close(); }
    });
    if (viewport.width === 390 && (!negative || negative === "panels-stale-error")) await run("panels: history keeps the new task list after an older poll fails", async () => {
      const page = await launch(viewport, "manga-panels");
      const release = Promise.withResolvers();
      const jobsPath = url => url.origin === origin && url.pathname === "/api/manga/jobs";
      const job = { id: "fixture-manga-panels-running", status: "running", kind: "update", title: "合成最新进度", progressPercent: 67 };
      let reads = 0;
      try {
        await page.locator(`[data-manga-task-id="${job.id}"]`).waitFor();
        const oldStarted = page.waitForRequest(request => jobsPath(new URL(request.url())));
        await page.route(jobsPath, async route => {
          if (++reads === 1) {
            await release.promise;
            await route.fulfill({ status: 503, json: { error: "合成迟到失败" } });
          } else {
            await route.fulfill({ json: { jobs: [job] } });
          }
        });
        await oldStarted;
        await page.locator(".manga-task-history-toggle").click();
        const acceptedTask = page.getByText(job.title, { exact: true });
        await acceptedTask.waitFor();
        const acceptedPanel = await page.locator(".manga-task-manager").elementHandle();
        const oldResponse = page.waitForResponse(response => jobsPath(new URL(response.url())) && response.status() === 503);
        release.resolve(); await (await oldResponse).finished(); await frames(page);
        assert.equal(await page.getByText("连接中断", { exact: true }).count(), 0, "A status failure from before opening history is obsolete");
        assert.equal(await acceptedTask.count(), 1);
        assert.equal(await acceptedPanel.evaluate(node => node.isConnected), true, "The late status failure cannot rebuild the connected task panel");
      } finally { release.resolve(); await page.close(); }
    });
    if (viewport.width === 390 && !negative) await run("recovery: accepted manga add recovers after a temporary status response", async () => {
      const page = await launch(viewport, "manga-recovery", "retry-complete");
      const job = { id: "fixture-manga-poll-recovery", kind: "add", status: "running", title: "合成断线恢复", progressPercent: 20 };
      const routeIs = pathname => url => url.origin === origin && url.pathname === pathname && !url.search;
      let polls = 0;
      try {
        await page.route(routeIs("/api/manga/add"), async route => {
          assert.equal(route.request().method(), "POST");
          assert.deepEqual(route.request().postDataJSON(), { url: recoveryUrl });
          await route.fulfill({ status: 202, json: { job } });
        });
        await page.route(routeIs(`/api/manga/jobs/${job.id}`), async route => {
          assert.equal(route.request().method(), "GET");
          if (++polls === 1) await route.fulfill({ status: 503, json: { error: "合成任务状态暂不可读" } });
          else await route.fulfill({ status: 200, json: { job: { ...job, status: "complete", progressPercent: 100 } } });
        });
        await page.clock.install();
        await page.locator("[data-manga-add-toggle]").click();
        const form = page.locator(".manga-add-form"), input = form.locator("input"), submit = form.locator('button[type="submit"]');
        await input.fill(recoveryUrl); await submit.click();
        await page.locator(".manga-task-card.is-running").waitFor();
        await page.clock.fastForward(1300);
        const notice = page.getByText("状态暂时无法读取，正在重试。", { exact: true });
        await notice.waitFor();
        assert(await submit.isDisabled());
        assert.equal(await input.evaluate(node => node.readOnly), true);
        assert.equal(await input.inputValue(), recoveryUrl);
        await page.clock.fastForward(4100);
        await page.getByText("《合成断线恢复》下载完成", { exact: true }).waitFor();
        assert.equal(await notice.count(), 0);
        assert.equal(polls, 2);
        assert.equal(network.get(page).filter(request => request.method === "POST" && new URL(request.url).pathname === "/api/manga/add").length, 1);
      } finally { await page.close(); }
    });
    for (const recoveryProfile of recoveryProfiles) await run(`recovery: ${profile} ${recoveryProfile} preserves real form ownership through synthetic receipts`, async () => {
      await verifyRecovery(viewport, recoveryProfile);
    });
  }
  assert(checks > 0); assert.deepEqual(faults, []);
  console.log(JSON.stringify({ result: "PASS", scenarios: checks, profiles, frozenRuns,
    boundary: "Actual Chromium full shell, run-isolated synthetic GET DTOs and geometry SVGs; no production service, archive download or native device claim" }, null, 2));
} finally {
  await browser?.close(); service.kill("SIGTERM"); await Promise.race([serviceExit, new Promise(resolve => setTimeout(resolve, 3000))]);
}

async function launch(viewport, scenario = "manga-layout", profile = "", { reuseFrozen = scenario !== "manga-recovery", ...options } = {}) {
  const page = await browser.newPage({ viewport, ...options }); network.set(page, []);
  page.on("pageerror", error => faults.push(error.message));
  page.on("request", request => network.get(page).push({ method: request.method(), url: request.url() }));
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin && !["data:", "blob:"].includes(url.protocol)) { faults.push(`external ${url.origin}${url.pathname}`); return route.abort(); }
    const exactRecoveryPost = scenario === "manga-recovery" && recoveryProfiles.includes(profile) && request.method() === "POST"
      && url.pathname === "/api/manga/add" && !url.search && request.postData() === JSON.stringify({ url: recoveryUrl });
    if (!["GET", "HEAD"].includes(request.method()) && url.pathname !== "/fixture/new-run" && !exactRecoveryPost) { faults.push(`unexpected write ${request.method()} ${url.pathname}`); return route.abort(); }
    if (/^\/media\//.test(url.pathname) || /\/download$/.test(url.pathname)) { faults.push(`unexpected media/download ${url.pathname}`); return route.abort(); }
    await route.continue();
  });
  if (negative && !sourceNegative) await page.route(url => url.pathname.endsWith("/modules/photos/styles.css"), async route => {
    const response = await route.fetch(); let body = (await response.text()).replaceAll("\r\n", "\n");
    const rules = {
      description: '.content-panel[data-view="mangaDetail"] .manga-detail-description {\n  display: block;\n  overflow: visible;\n  overflow-wrap: anywhere;\n  -webkit-line-clamp: unset;\n  -webkit-box-orient: initial;\n}',
      touch: '.content-panel[data-view="mangaDetail"] .manga-detail-actions button,\n.content-panel[data-view="mangaDetail"] .manga-detail-actions a,\n.content-panel[data-view="mangaDetail"] .manga-chapter-card > a,\n.content-panel[data-view="mangaChapter"] .manga-chapter-navigation button,\n.content-panel[data-view="mangaChapter"] .manga-chapter-navigation a,\n.content-panel[data-view="mangaChapter"] .manga-reader-resume {\n  min-height: 44px;\n}',
      "title-wrap": '.content-panel[data-view="mangaDetail"] .manga-detail-body > strong {\n  overflow: visible;\n  overflow-wrap: anywhere;\n}',
      "reader-width": '@media (max-width: 390px) {\n  .content-panel[data-view="mangaChapter"] {\n    width: calc(100% + 24px);\n    margin-inline: -12px;\n  }\n}',
      "panels-touch": '.content-panel[data-channel-mode="manga"] .manga-library-actions button,\n.content-panel[data-channel-mode="manga"] .manga-add-form input,\n.content-panel[data-channel-mode="manga"] .manga-task-manager button,\n.content-panel .manga-cache-notice button {\n  min-width: 44px;\n  min-height: 44px;\n}'
    };
    if (negative === "panels-wrap") {
      const prefix = '.content-panel:is([data-channel-mode="manga"], [data-view="mangaDetail"])';
      const marker = [
        `${prefix} :is(.manga-task-manager, .manga-task-list, .manga-task-card, .manga-job-progress) {\n  min-width: 0;\n  max-width: 100%;\n  grid-template-columns: minmax(0, 1fr);\n}`,
        `${prefix} :is(.manga-task-manager-head, .manga-task-card-head, .manga-job-progress-head) {\n  min-width: 0;\n  max-width: 100%;\n  align-items: flex-start;\n}`,
        `${prefix} :is(.manga-task-manager-head, .manga-task-card-head) > div:first-child,\n${prefix} .manga-job-progress-head > strong {\n  flex: 1 1 0;\n  min-width: 0;\n}`,
        `${prefix} :is(.manga-task-manager-head strong, .manga-task-manager-head span, .manga-task-card-head strong, .manga-task-card-head span, .manga-job-progress-head strong, .manga-job-current, .manga-operation-error, .manga-job-progress-meta > span, .manga-task-notice strong, .manga-task-notice small) {\n  min-width: 0;\n  max-width: 100%;\n  overflow: visible;\n  overflow-wrap: anywhere;\n  text-overflow: clip;\n  white-space: normal;\n}`,
        `${prefix} .manga-job-progress-head > span {\n  flex: 0 0 auto;\n  white-space: nowrap;\n}`
      ].join("\n\n");
      assert.equal(body.split(marker).length, 2, "task text negative removes the exact actual scoped wrap block");
      body = body.replace(marker, "/* task text wrapping omitted */");
    } else {
      const marker = rules[negative]; assert(marker); assert.equal(body.split(marker).length, 2, `negative removes one actual ${negative} product rule`);
      body = body.replace(marker, `/* ${negative} layout rule omitted */`);
    }
    await route.fulfill({ response, body });
  });
  if (sourceNegative) await page.route(url => url.pathname.endsWith("/platform/content-index/channel-views.js"), async route => {
    const response = await route.fetch(); let body = await response.text();
    if (negative === "recovery-readonly") {
      const marker = "    input.readOnly = mangaJobRunning(mangaAddJob);";
      assert.equal(body.split(marker).length, 3, "pending negative replaces both actual readonly assignments");
      body = body.replaceAll(marker, "    input.disabled = mangaJobRunning(mangaAddJob);");
    } else {
      const changes = {
        "panels-focus": ["      target?.focus({ preventScroll: true });", "/* add-toggle focus omitted */"],
        "panels-label": ['    input.setAttribute("aria-label", "漫画作品链接");', "/* URL accessible name omitted */"],
        "panels-poll-focus": ["      if (target?.isConnected && !target.disabled && els.viewContent.contains(target)) target.focus({ preventScroll: true });", "/* task poll focus omitted */"],
        "panels-stale-error": ["      if (!ownsRead()) return false;", "      if (!isMangaTaskScopeCurrent(scope)) return false;"],
        "recovery-form": ["    if (view.open === mangaAddOpen) {", "    if (false && view.open === mangaAddOpen) {"],
        "recovery-alert": ['        view.error.setAttribute("role", "alert");', "/* error alert role omitted */"],
        "recovery-submit-focus": ["      input.focus({ preventScroll: true });", "/* explicit submit input focus omitted */"],
        "recovery-final-retain": ['    const retainedActions = mode === "manga" && retainMangaLibraryActions();', '    const retainedActions = mode === "manga" && Boolean(cacheEntry) && retainMangaLibraryActions();'],
        "recovery-shell-retain": ["      await renderCurrentViewPreservingScroll({ preserveMangaLibraryActions });", "      await renderCurrentViewPreservingScroll({ preserveMangaLibraryActions: false });"]
      };
      const [marker, replacement] = changes[negative];
      assert.equal(body.split(marker).length, 2, `negative changes one actual ${negative} product hook`); body = body.replace(marker, replacement);
    }
    await route.fulfill({ response, body });
  });
  const launcherLabel = scenario === "manga-recovery" ? { "immediate-failure": "漫画采集失败恢复（立即失败）", "delayed-failure": "漫画采集失败恢复（延迟失败）", "retry-complete": "漫画采集失败恢复（失败后重试完成）" }[profile]
    : scenario === "manga-panels" ? "漫画添加与下载记录面板（长任务信息）" : "漫画详情与阅读布局（长简介与章节）";
  // Each new page has its own browser context. Only the read-only server
  // snapshot can be shared, so recovery scenarios still get distinct runs.
  const frozenUrl = reuseFrozen && frozenFixtureUrls.get(scenario);
  if (frozenUrl) {
    await page.goto(frozenUrl, { waitUntil: "domcontentloaded" });
    await page.locator(".channel-card.manga").first().waitFor(); await frames(page); return page;
  }
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const [launchResponse] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.origin === origin && url.pathname === "/fixture/new-run" && response.request().method() === "POST";
    }),
    page.getByRole("button", { name: launcherLabel, exact: true }).click()
  ]);
  if (!launchResponse.ok()) {
    assert.fail(`Fixture launcher failed (${launchResponse.status()}): ${await launchResponse.text()}`);
  }
  await page.waitForURL(url => url.pathname.startsWith("/run/"), { waitUntil: "domcontentloaded" });
  const runId = new URL(page.url()).pathname.split("/")[2];
  const frozen = (await (await page.request.get(`${origin}/fixture/requests?run=${runId}`)).json()).runs[0];
  if (reuseFrozen) frozenFixtureUrls.set(scenario, new URL(frozen.url, origin).href);
  frozenRuns.push({ runId, scenario: frozen.scenario, ...(frozen.profile ? { profile: frozen.profile } : {}), files: frozen.files.filter(file => ["app.js", "modules/photos/styles.css", "platform/content-index/channel-views.js"].includes(file.name)).map(file => ({ name: file.name, sha256: file.servedSha256 })) });
  await page.locator(".channel-card.manga").first().waitFor(); await frames(page); return page;
}
async function uiSnapshot(page) {
  return page.evaluate(() => {
    const storage = value => Object.fromEntries(Array.from({ length: value.length }, (_, index) => value.key(index)).sort().map(key => [key, value.getItem(key)]));
    return { url: location.href, history: history.length, local: storage(localStorage), session: storage(sessionStorage) };
  });
}
async function visibleTail(locator, label) {
  const geometry = await locator.evaluate(node => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), texts = [];
    while (walker.nextNode()) if (walker.currentNode.textContent) texts.push(walker.currentNode);
    const last = texts.at(-1), range = document.createRange(); range.setStart(last, Math.max(0, last.textContent.length - 12)); range.setEnd(last, last.textContent.length);
    return { text: node.textContent, box: node.getBoundingClientRect().toJSON(), tails: [...range.getClientRects()].map(rect => rect.toJSON()),
      width: node.clientWidth, scrollWidth: node.scrollWidth, viewport: document.documentElement.clientWidth };
  });
  assert(geometry.tails.length > 0, `${label}: trailing text has real layout`);
  for (const tail of geometry.tails) assert(tail.left >= geometry.box.left - 1 && tail.right <= geometry.box.right + 1
    && tail.top >= geometry.box.top - 1 && tail.bottom <= geometry.box.bottom + 1 && tail.left >= -1 && tail.right <= geometry.viewport + 1,
  `${label}: trailing text fits its visible box and viewport: ${JSON.stringify(geometry)}`);
  assert(geometry.scrollWidth <= geometry.width + 1, `${label}: no internal horizontal overflow: ${JSON.stringify(geometry)}`);
  return { length: geometry.text.length, height: geometry.box.height };
}
async function assertTargets(page, selector, label) {
  const controls = await page.locator(selector).evaluateAll(nodes => nodes.filter(node => node.getClientRects().length).map(node => ({ text: node.textContent.trim(), width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })));
  assert(controls.length > 0);
  for (const control of controls) assert(control.width >= 44 && control.height >= 44, `${label}: 44px target: ${JSON.stringify(control)}`);
}
async function assertHorizontalBounds(page, reader = false) {
  const geometry = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
    bodyScroll: document.body.scrollWidth, panel: document.querySelector("#contentPanel").getBoundingClientRect().toJSON() }));
  assert(geometry.scroll <= geometry.client + 1 && geometry.bodyScroll <= geometry.client + 1, `page has no horizontal overflow: ${JSON.stringify(geometry)}`);
  if (reader) assert(geometry.panel.left >= -1 && geometry.panel.right <= geometry.client + 1, `reader panel fits the document: ${JSON.stringify(geometry)}`);
}
async function waitReader(page, index) {
  await page.waitForURL(url => new URLSearchParams(url.hash.split("?")[1]).get("chapterIndex") === String(index));
  await page.locator("h3.manga-reader-title").waitFor();
  await page.waitForFunction(() => { const image = document.querySelector(".manga-reader-page img"); return image?.complete && image.naturalWidth === 720 && image.naturalHeight === 1080; });
  await frames(page);
}
async function holdMangaResponseCache(page) {
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open("fanhao-android-cache");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const started = Promise.withResolvers(), released = Promise.withResolvers();
    const transaction = db.transaction("responses", "readwrite");
    const store = transaction.objectStore("responses");
    let holding = true;
    transaction.oncomplete = () => { db.close(); released.resolve(); };
    transaction.onabort = () => { db.close(); released.reject(transaction.error); };
    window.releaseMangaResponseCache = () => { holding = false; return released.promise; };
    function keepOpen() {
      store.count("synthetic-held-transaction").onsuccess = () => {
        started.resolve();
        if (holding) keepOpen();
      };
    }
    keepOpen();
    await started.promise;
  });
}
async function scrollToSecondPage(page, viewport) {
  const box = await page.locator(".manga-reader-page").nth(1).boundingBox();
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.wheel(0, box.y + box.height / 2 - viewport.height * .44);
  await page.waitForFunction(() => document.querySelector("[data-manga-progress-current]")?.textContent === "第 2 / 3 张");
}
async function observePoll(page) {
  const response = await page.waitForResponse(value => new URL(value.url()).pathname === "/api/manga/jobs" && value.request().method() === "GET");
  assert.equal(response.status(), 200); await response.finished(); await frames(page);
}
async function recoveryResponse(page) {
  const response = await page.waitForResponse(value => new URL(value.url()).pathname === "/api/manga/add" && value.request().method() === "POST");
  const payload = await response.json(); await frames(page); return { status: response.status(), payload };
}
async function assertSameNode(handle, selector, label) {
  assert.equal(await handle.evaluate((node, selector) => node.isConnected && document.querySelector(selector) === node, selector), true, label);
}
async function verifyRecovery(viewport, profile) {
  const page = await launch(viewport, "manga-recovery", profile);
  let releaseRefresh = () => {};
  try {
    await page.waitForLoadState("networkidle");
    const before = await uiSnapshot(page), postCount = () => network.get(page).filter(request => request.method === "POST" && new URL(request.url).pathname === "/api/manga/add").length;
    await page.locator("[data-manga-add-toggle]").click();
    const input = page.getByRole("textbox", { name: "漫画作品链接", exact: true }), form = page.locator(".manga-add-form"), submit = form.locator('button[type="submit"]');
    await input.fill(recoveryUrl); await input.press("ArrowLeft"); await input.press("ArrowLeft");
    const selection = await input.evaluate(node => ({ start: node.selectionStart, end: node.selectionEnd }));
    assert.equal(selection.start, recoveryUrl.length - 2, "native URL caret is positioned before submission"); assert.equal(selection.end, selection.start);
    const inputNode = await input.elementHandle(), formNode = await form.elementHandle(), submitNode = await submit.elementHandle();
    const firstResponse = recoveryResponse(page);
    void firstResponse.catch(() => {}); // Negative controls may close a still-pending synthetic response.
    await submit.click();
    let outside;
    if (profile === "delayed-failure") {
      await frames(page);
      await assertSameNode(inputNode, ".manga-add-form input", "pending request keeps the exact URL input mounted");
      assert.deepEqual(await input.evaluate(node => ({ readonly: node.readOnly, disabled: node.disabled, focused: document.activeElement === node })),
        { readonly: true, disabled: false, focused: true }, "pending URL is readonly and focusable while submit is disabled");
      assert.equal(await submit.isDisabled(), true);
      await input.press("Enter"); await frames(page); assert.equal(postCount(), 1, "pending native Enter cannot dispatch duplicate add requests");
      await page.keyboard.press("Tab"); outside = await page.locator(":focus").elementHandle();
      assert(outside && await outside.evaluate(node => node.tagName !== "BODY" && !node.closest(".manga-add-form")), "native Tab moves focus outside the pending form");
    }
    const failed = await firstResponse;
    assert.equal(failed.status, 503); assert.equal(Object.hasOwn(failed.payload, "job"), false);
    await assertSameNode(formNode, ".manga-add-form", "HTTP failure patches the same mounted form");
    await assertSameNode(inputNode, ".manga-add-form input", "HTTP failure keeps the exact URL input");
    await assertSameNode(submitNode, '.manga-add-form button[type="submit"]', "HTTP failure keeps the exact submit control");
    assert.equal(await input.inputValue(), recoveryUrl); assert.equal(await input.evaluate(node => node.readOnly || node.disabled), false);
    assert.deepEqual(await input.evaluate(node => ({ start: node.selectionStart, end: node.selectionEnd })), selection, "pending/failure patches preserve native URL caret position");
    if (outside) assert.equal(await outside.evaluate(node => node.isConnected && document.activeElement === node), true, "late HTTP failure cannot steal the user's newer outside focus");
    else assert.equal(await input.evaluate(node => document.activeElement === node), true, "submitted failure keeps focus on its same URL input");
    const error = page.locator(".manga-library-actions .manga-operation-error");
    await error.waitFor(); assert.equal(await error.getAttribute("role"), "alert", "HTTP failure has alert semantics");
    const errorId = await error.getAttribute("id"); assert(errorId, "failure alert has an ID");
    assert((await input.getAttribute("aria-describedby") || "").split(/\s+/).includes(errorId), "URL input references its failure alert");
    assert([null, "false"].includes(await input.getAttribute("aria-invalid")), "HTTP 503 does not mark a valid URL invalid");
    await visibleTail(error, `${viewport.width}x${viewport.height} recovery alert`);
    assert.equal(await submit.textContent(), "重新采集"); assert.equal(await submit.isEnabled(), true);
    assert.equal(await page.locator(".manga-task-card").count(), 0, "a rejected start never creates an accepted task card");
    const readHeaders = { Referer: page.url() };
    assert.equal((await (await page.request.get(`${origin}/api/manga/jobs`, { headers: readHeaders })).json()).jobs.length, 0);
    await assertTargets(page, ".manga-library-actions button, .manga-add-form input", `${viewport.width}x${viewport.height} recovery`);
    await assertHorizontalBounds(page);
    assert.deepEqual(await uiSnapshot(page), before, "failed synthetic start preserves route, history and browser storage");
    await input.fill(recoveryUrl);
    assert.equal(await error.count(), 0, "editing clears the old alert"); assert.equal(await input.getAttribute("aria-describedby"), null, "editing clears the stale alert association");
    if (profile === "retry-complete") {
      let markRefresh, refreshedTitle; const refreshStarted = new Promise(resolve => { markRefresh = resolve; });
      const refreshGate = new Promise(resolve => { releaseRefresh = resolve; });
      await page.route(url => url.origin === origin && url.pathname === "/api/image-library/items" && url.searchParams.get("mode") === "manga", async route => {
        const response = await route.fetch(), data = await response.json(); assert.equal(data.items.length, 3);
        // A fresh synthetic catalogue keeps the same three known IDs/images.
        // Changed title/order proves that the final accepted response renders,
        // rather than taking the identical-cache signature shortcut.
        const completedItem = { ...data.items[2], title: `${data.items[2].title}（合成回执已刷新）`, updatedAt: "2026-08-31T00:00:02.000Z" };
        refreshedTitle = completedItem.title;
        const freshData = { ...data, items: [completedItem, ...data.items.slice(0, 2)] };
        markRefresh(); await refreshGate; await route.fulfill({ response, body: JSON.stringify(freshData) });
      });
      const secondResponse = recoveryResponse(page);
      await submit.click(); const completed = await secondResponse; assert.equal(completed.status, 202); assert.equal(completed.payload.job.status, "complete");
      await refreshStarted;
      await page.waitForFunction(() => !document.querySelector(".manga-add-form"));
      const closedPanel = await page.locator(".manga-library-actions").elementHandle(), closedToggle = await page.locator("[data-manga-add-toggle]").elementHandle();
      const cachedCard = await page.locator(".channel-card.manga").first().elementHandle();
      const cachedList = await page.locator(".channel-list.manga-list").elementHandle();
      const completionFocus = await closedToggle.evaluate(node => ({ focused: document.activeElement === node, connected: node.isConnected,
        activeTag: document.activeElement.tagName, activeClass: document.activeElement.className, activeText: document.activeElement.textContent.slice(0, 80),
        view: document.querySelector("#contentPanel").dataset.view, mode: document.querySelector("#contentPanel").dataset.channelMode,
        markup: document.querySelector(".manga-library-actions")?.outerHTML.slice(0, 300) }));
      assert.equal(completionFocus.focused, true, `completion initially focuses its closed add trigger: ${JSON.stringify(completionFocus)}`);
      const finishedRefresh = page.waitForResponse(value => new URL(value.url()).pathname === "/api/image-library/items" && new URL(value.url()).searchParams.get("mode") === "manga");
      releaseRefresh(); const fresh = await finishedRefresh; await fresh.finished(); await page.waitForLoadState("networkidle"); await frames(page);
      assert.equal(await page.locator(".channel-card.manga strong").first().textContent(), refreshedTitle, "the accepted fresh catalogue title and ordering are actually rendered");
      assert.equal(await cachedCard.evaluate(node => node.isConnected), false, "the prior cached card is retired by the final accepted render");
      assert.equal(await cachedList.evaluate(node => node.isConnected), false, "the final accepted response rebuilds the real catalogue list");
      await assertSameNode(closedPanel, ".manga-library-actions", "final accepted library render preserves the closed add panel");
      await assertSameNode(closedToggle, "[data-manga-add-toggle]", "final accepted library render preserves the focused add trigger");
      assert.equal(await closedToggle.evaluate(node => document.activeElement === node), true, "focus survives the actual final library GET and render");
      assert.equal(await page.locator(".manga-add-form").count(), 0); assert.equal(await error.count(), 0);
      assert.equal(await page.locator(".channel-card.manga").count(), 3);
      await page.locator(".manga-task-history-toggle").click(); await page.locator(".manga-task-card.is-complete").waitFor();
      const jobs = (await (await page.request.get(`${origin}/api/manga/jobs`, { headers: readHeaders })).json()).jobs;
      assert.equal(jobs.length, 1); assert.equal(jobs[0].id, completed.payload.job.id); assert.equal(jobs[0].progressPercent, 100);
      assert.equal(postCount(), 2); await assertHorizontalBounds(page);
    } else if (profile === "immediate-failure") {
      const again = recoveryResponse(page); await submit.click(); assert.equal((await again).status, 503);
      await assertSameNode(inputNode, ".manga-add-form input", "another failure still keeps the same input");
      assert.equal(await input.inputValue(), recoveryUrl); assert.equal(await page.locator(".manga-task-card").count(), 0); assert.equal(postCount(), 2);
    } else assert.equal(postCount(), 1);
    profiles.push({ profile: `${viewport.width}x${viewport.height}`, case: "recovery", recoveryProfile: profile, syntheticAddPosts: postCount(), nativeCaret: selection, preservedFailureForm: true, acceptedJobOnlyAfterRetry: profile === "retry-complete" });
  } finally { releaseRefresh(); await page.close(); }
}
