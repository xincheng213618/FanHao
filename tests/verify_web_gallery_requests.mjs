import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { photoCatalogCollections } from "../public/modules/content-index/photo-catalog.js";
import { sendJson as sendCatalogJson } from "../src/platform/server/responses.js";

// Actual Web host/modules and Chromium; all API responses/images are synthetic.
// Ignoring AbortSignal deliberately proves ownership independently of transport.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");
export async function runGalleryReaderFixture({ timings = false, legacy = false, legacyHost = false, sourceOverrides = {}, casePattern = "" } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
  assert(executablePath, "Chrome or Edge required for the private browser fixture");
  const overrides = new Map(sourceOverrides instanceof Map ? sourceOverrides : Object.entries(sourceOverrides)), held = new Set(), requests = new Map(), faults = [];
  const apiMethods = [];
  if (legacy) for (const file of ["gallery-page.js", "gallery-renderer.js"]) {
    const relative = `public/modules/content-index/${file}`;
    const result = spawnSync("git", ["show", `HEAD:${relative}`], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr); overrides.set(`/${relative.slice(7)}`, result.stdout);
  }
  if (legacyHost) {
    const result = spawnSync("git", ["show", "HEAD:public/js/standalone-host.js"], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr); overrides.set("/js/standalone-host.js", result.stdout);
  }
  let browser = null, checks = 0, fullscreenDenied = false, collectionShelf = null;
  let firstPhotoFill = "#729b7c";
  let rejectedPhotoRevision = null;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), key = `${url.pathname}${url.search}`;
    requests.set(key, (requests.get(key) || 0) + 1);
    if (url.pathname.startsWith("/api/")) {
      const owner = req.headers["x-fixture-owner"] || "guest";
      // The default fixture session is a guest connecting directly over loopback.
      res.setHeader("X-FanHao-Account-Owner", owner);
      res.setHeader("X-FanHao-Library-Admin", owner === "guest" ? "1" : "0");
    }
    if (url.pathname.startsWith('/api/')) apiMethods.push({ method: req.method, url: key });
    if (fullscreenDenied) res.setHeader('Permissions-Policy', 'fullscreen=()');
    try {
      const gate = [...held].find(value => !value.used && value.match(url, req.method));
      if (gate) {
        gate.used = true; gate.url = key; res.once("close", () => { gate.closed = true; });
        gate.requestedResolve(); await gate.promise;
        if (gate.error) { sendJson(res, { error: gate.error }, 503); return; }
        if (gate.body !== null) { sendJson(res, gate.body); return; }
      }
      if (url.pathname === "/probe") { sendText(res, harness(), "text/html; charset=utf-8"); return; }
      const albumMatch = /^\/api\/photo-sets\/([^/]+)$/.exec(url.pathname);
      if (albumMatch) {
        const offset = Number(url.searchParams.get("imageOffset") || 0);
        const limit = url.searchParams.get("imageLimit") === "all" ? 10000 : Number(url.searchParams.get("imageLimit") || 160);
        sendJson(res, { album: album(albumMatch[1], offset, limit), cache: null }); return;
      }
      const chapterMatch = /^\/api\/manga\/([^/]+)\/chapters\/([^/]+)$/.exec(url.pathname);
      if (chapterMatch) {
        const comic = manga(chapterMatch[1]), index = Number(chapterMatch[2]);
        sendJson(res, { comic, chapter: { index, title: `Chapter ${index}`, imageCount: 3, images: album(`C-${index}`, 0, 3).images } }); return;
      }
      const comicMatch = /^\/api\/manga\/([^/]+)$/.exec(url.pathname);
      if (comicMatch) { sendJson(res, { comic: manga(comicMatch[1]) }); return; }
      if (url.pathname === "/api/manga") { sendJson(res, { comics: [manga("C")] }); return; }
      if (url.pathname === "/api/gallery-media/continue-watching") { sendJson(res, { items: [] }); return; }
      const mediaMatch = /^\/api\/gallery-media\/([^/]+)$/.exec(url.pathname);
      if (mediaMatch) { sendJson(res, { item: { id: mediaMatch[1], title: `Media ${mediaMatch[1]}`, mediaKind: mediaMatch[1] === "Movie" ? "movie" : "western", streamUrl: "" } }); return; }
      if (url.pathname === "/api/image-library/items") {
        if (collectionShelf) sendCatalogJson(res, 200, collectionShelf(url));
        else sendJson(res, { items: [listItem("A"), listItem("B")], count: 2, total: 2, facets: {} });
        return;
      }
      if (url.pathname === "/api/modules") { sendJson(res, { product: { id: "suite" }, modules: [] }); return; }
      if (url.pathname === "/api/image-library/summary") { sendJson(res, { totals: { photoSets: 2, manga: 1 }, facets: {}, scannedAt: "synthetic", cache: null }); return; }
      if (url.pathname.startsWith("/synthetic/")) {
        if (rejectedPhotoRevision && url.pathname.startsWith("/synthetic/A/") && url.searchParams.get("archive") === rejectedPhotoRevision.token) {
          sendJson(res, { error: "Synthetic archive image unavailable" }, rejectedPhotoRevision.status); return;
        }
        const fill = url.pathname === "/synthetic/A/1.svg" ? firstPhotoFill : "#729b7c";
        sendText(res, `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="${fill}"/></svg>`, "image/svg+xml", "public, max-age=86400"); return;
      }
      const target = url.pathname === "/photo/maintenance" ? path.join(publicRoot, "modules/photos/maintenance/index.html")
        : /^\/(?:photo|manga|media|movies|western|tv)(?:\/|$)/.test(url.pathname) ? path.join(publicRoot, "index.html")
          : path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
      assert(target.startsWith(`${publicRoot}${path.sep}`));
      sendText(res, overrides.get(url.pathname) ?? await fs.promises.readFile(target), target.endsWith(".html") ? "text/html; charset=utf-8" : target.endsWith(".js") ? "text/javascript" : "text/css");
    } catch (error) { if (!res.destroyed) { res.writeHead(500); res.end(error.message); } }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const run = async (name, task) => { if (casePattern && !name.includes(casePattern)) return; await task(); checks++; console.log(`PASS ${name}`); };
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    await run('photo cover warm progress can pause and resume in standalone maintenance', async () => {
      const page = await browser.newPage();
      const actions = [];
      let status = "running", done = 3;
      const draining = Promise.withResolvers();
      try {
        await page.route(/\/api\/photo-cover-warm(?:\/(?:pause|resume))?$/, async route => {
          const pathname = new URL(route.request().url()).pathname;
          if (route.request().method() === "POST") {
            const action = pathname.split("/").at(-1);
            actions.push(action);
            status = action === "pause" ? "pausing" : "running";
          } else if (status === "pausing") {
            await draining.promise;
            status = "paused";
            done++;
          }
          await route.fulfill({ json: {
            status, total: 10, done, remaining: 10 - done, collectionCount: 2,
            counts: { cached: 2, generated: done - 2, skipped: 0, missing: 0, failed: 0 },
            collection: { title: "测试合集", index: 1, done, total: 5 }
          } });
        });
        await page.route('**/api/photo-maintenance/index', route => route.fulfill({ json: {
          task: route.request().method() === "POST" ? {
            status: "running", logs: ['IMAGE_LIBRARY_PROGRESS {"percent":5,"message":"正在准备扫描"}']
          } : null
        } }));
        await page.goto(`${base}/photo`, { waitUntil: "domcontentloaded" });
        const link = page.getByRole("link", { name: "图库维护" });
        await link.waitFor();
        const panel = page.getByRole("region", { name: "图片封面预热" });
        assert.equal(await panel.count(), 0);
        assert.equal(apiMethods.some(item => item.url === "/api/photo-cover-warm"), false);
        await link.click();
        await page.waitForURL(`${base}/photo/maintenance`);
        await panel.getByText(/合集 1\/2 · 测试合集/).waitFor();
        assert.equal(await panel.getByRole("progressbar").getAttribute("value"), "3");
        await panel.getByRole("button", { name: "暂停", exact: true }).click();
        const pausing = panel.getByRole("button", { name: "正在暂停…" });
        await pausing.waitFor({ timeout: 5000 });
        assert.equal(await pausing.isDisabled(), true);
        draining.resolve();
        await panel.getByText(/已处理 4 \/ 10 · 剩余 6/).waitFor();
        await panel.getByRole("button", { name: "继续", exact: true }).click();
        await panel.getByRole("button", { name: "暂停", exact: true }).waitFor();
        assert.deepEqual(actions, ["pause", "resume"]);
        await page.getByRole("button", { name: "刷新套图索引" }).click();
        await page.getByText("正在刷新 · 正在准备扫描").waitFor();
        assert.equal(await page.getByRole("progressbar", { name: "套图索引刷新进度" }).getAttribute("value"), "5");
      } finally {
        draining.resolve();
        await page.close();
      }
    });
    await run('photo cover warm progress resumes polling while an obsolete read is held', async () => {
      const page = await browser.newPage();
      const stale = Promise.withResolvers();
      const obsoleteDelivered = Promise.withResolvers();
      let reads = 0, pauses = 0;
      try {
        // Keep the retired fetch alive to exercise a transport that ignores
        // cancellation. The current UI must still use the post-action poll.
        await page.addInitScript(() => {
          const fetchOriginal = window.fetch.bind(window);
          window.fetch = (path, init) => {
            if (path !== "/api/photo-cover-warm") return fetchOriginal(path, init);
            const { signal, ...options } = init || {};
            return fetchOriginal(path, options);
          };
        });
        await page.route('**/api/photo-maintenance/index', route => route.fulfill({ json: { task: null } }));
        await page.route('**/api/photo-cover-warm/pause', route => {
          pauses++;
          return route.fulfill({ json: { status: "pausing", total: 10, done: 3 } });
        });
        await page.route('**/api/photo-cover-warm', async route => {
          const count = ++reads;
          if (count === 2) await stale.promise;
          await route.fulfill({ json: { status: count < 3 ? "running" : "paused", total: 10, done: count < 3 ? 3 : 4 } });
          if (count === 2) obsoleteDelivered.resolve();
        });
        await page.goto(`${base}/photo/maintenance`, { waitUntil: "domcontentloaded" });
        const panel = page.getByRole("region", { name: "图片封面预热" });
        await panel.getByRole("button", { name: "暂停", exact: true }).waitFor({ timeout: 2500 });
        await until(() => reads === 2, "the pre-action status read must be in flight");
        await panel.getByRole("button", { name: "暂停", exact: true }).click();
        await panel.getByRole("button", { name: "继续", exact: true }).waitFor({ timeout: 2500 });
        assert.equal(pauses, 1, "a new status poll must not resend the action");
        assert.equal(await panel.getByRole("progressbar").getAttribute("value"), "4");
        const received = page.waitForResponse(response => new URL(response.url()).pathname === "/api/photo-cover-warm");
        stale.resolve();
        await obsoleteDelivered.promise;
        await (await received).finished();
        await tick(page);
        assert.equal(await panel.getByRole("progressbar").getAttribute("value"), "4", "late pre-action progress must not replace the paused snapshot");
        assert.equal(await panel.getByRole("button", { name: "继续", exact: true }).count(), 1);
      } finally {
        stale.resolve();
        await page.close();
      }
    });
    await run('photo cover warm progress retries a status read whose response stalls', async () => {
      const page = await browser.newPage();
      const stalled = Promise.withResolvers();
      let reads = 0;
      try {
        await page.addInitScript(() => {
          const schedule = window.setTimeout.bind(window);
          window.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 15000 ? 300 : delay, ...args);
        });
        await page.route('**/api/photo-maintenance/index', route => route.fulfill({ json: { task: null } }));
        await page.route('**/api/photo-cover-warm', async route => {
          const count = ++reads;
          if (count === 2) {
            await stalled.promise;
            await route.abort().catch(() => {});
            return;
          }
          await route.fulfill({ json: { status: "running", total: 10, done: count === 1 ? 3 : 4 } });
        });
        await page.goto(`${base}/photo/maintenance`, { waitUntil: "domcontentloaded" });
        const panel = page.getByRole("region", { name: "图片封面预热" });
        const progress = panel.getByRole("progressbar");
        await progress.waitFor({ timeout: 2500 });
        assert.equal(await progress.getAttribute("value"), "3");
        const retrying = panel.getByText("读取预热进度失败，正在重试。", { exact: true });
        await retrying.waitFor({ timeout: 3000 });
        assert.equal(await progress.getAttribute("value"), "3", "a timed-out status read must retain the last progress");
        await panel.locator('progress[value="4"]').waitFor({ timeout: 3000 });
        assert.equal(await retrying.count(), 0, "a fresh status must clear the temporary error");
      } finally {
        stalled.resolve();
        await page.close();
      }
    });
    await run('photo index maintenance starts while an idle status read is held', async () => {
      const page = await browser.newPage();
      const scanPath = "/api/photo-maintenance/index";
      const oldRead = Promise.withResolvers();
      let reads = 0, starts = 0;
      try {
        await page.addInitScript(path => {
          const fetchOriginal = window.fetch.bind(window);
          window.fetch = (input, init) => {
            if (input !== path || init?.method !== "GET") return fetchOriginal(input, init);
            const { signal, ...options } = init;
            return fetchOriginal(input, options);
          };
          const schedule = window.setTimeout.bind(window);
          let firstIdle = true;
          window.setTimeout = (callback, delay, ...args) => {
            if (callback.name === "updateScan" && delay === 5000 && firstIdle) {
              firstIdle = false;
              delay = 100;
            }
            return schedule(callback, delay, ...args);
          };
        }, scanPath);
        await page.route('**/api/photo-cover-warm', route => route.fulfill({ json: { status: "idle" } }));
        await page.route(url => url.pathname === scanPath, async route => {
          if (route.request().method() === "POST") {
            starts++;
            return route.fulfill({ status: 202, json: { task: { status: "running", logs: [] } } });
          }
          const count = ++reads;
          if (count === 2) await oldRead.promise;
          await route.fulfill({ json: { task: count < 3 ? null : { status: "done", logs: [] } } });
        });
        await page.goto(`${base}/photo/maintenance`, { waitUntil: "domcontentloaded" });
        const start = page.getByRole("button", { name: "刷新套图索引", exact: true });
        await until(() => reads === 2, "the idle poll must be held before starting the scan");
        assert.equal(await start.isEnabled(), true, "an idle status poll must leave the previously available start action enabled");
        await start.click();
        await page.getByText("正在刷新", { exact: true }).waitFor({ timeout: 2500 });
        assert.equal(await start.isDisabled(), true);
        await page.getByText("刷新完成", { exact: true }).waitFor({ timeout: 4000 });
        const oldResponse = page.waitForResponse(response => new URL(response.url()).pathname === scanPath);
        oldRead.resolve();
        await (await oldResponse).finished();
        await tick(page);
        assert.equal(await page.getByText("刷新完成", { exact: true }).count(), 1, "the retired idle response cannot replace the completed scan");
        assert.equal(starts, 1, "only the user's start action issues a POST");
      } finally {
        oldRead.resolve();
        await page.close();
      }
    });
    await run('photo index maintenance resumes progress after a status timeout', async () => {
      const page = await browser.newPage();
      const stalled = Promise.withResolvers();
      let reads = 0;
      try {
        await page.addInitScript(() => {
          const schedule = window.setTimeout.bind(window);
          window.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 15000 ? 300 : delay, ...args);
        });
        await page.route('**/api/photo-cover-warm', route => route.fulfill({ json: { status: "idle" } }));
        await page.route('**/api/photo-maintenance/index', async route => {
          const count = ++reads;
          if (count === 2) {
            await stalled.promise;
            await route.abort().catch(() => {});
            return;
          }
          const completed = count > 2;
          const progress = JSON.stringify({ percent: completed ? 100 : 18 });
          await route.fulfill({ json: { task: { status: completed ? "done" : "running", logs: [`IMAGE_LIBRARY_PROGRESS ${progress}`] } } });
        });
        await page.goto(`${base}/photo/maintenance`, { waitUntil: "domcontentloaded" });
        const start = page.getByRole("button", { name: "刷新套图索引", exact: true });
        const progress = page.getByRole("progressbar", { name: "套图索引刷新进度" });
        await progress.waitFor({ timeout: 2500 });
        assert.equal(await progress.getAttribute("value"), "18");
        await page.getByText("读取索引任务超时，正在重试。", { exact: true }).waitFor({ timeout: 3500 });
        assert.equal(await progress.getAttribute("value"), "18");
        assert.equal(await start.isDisabled(), true, "the monitor stays in the last confirmed running state while retrying");
        await page.getByText("刷新完成", { exact: true }).waitFor({ timeout: 3000 });
        assert.equal(await progress.getAttribute("value"), "100");
        assert.equal(await start.isEnabled(), true);
      } finally {
        stalled.resolve();
        await page.close();
      }
    });
    await run('photo cold overview delivery overlaps renderer download', async () => {
      collectionShelf = collectionShelfFixture(12);
      const rendererPath = '/modules/content-index/gallery-renderer.js', summaryPath = '/api/image-library/summary';
      const renderer = hold(url => url.pathname === rendererPath), summary = hold(isSummary), delay = 300;
      const itemPath = '/api/image-library/items', before = apiMethods.length;
      for (const gate of [renderer, summary]) gate.requested.then(() => setTimeout(gate.release, delay));
      const page = await newPage({ real: true, route: '/photo?sort=title', waitReady: false });
      try {
        const visibleAt = await (await page.waitForFunction(() => {
          const card = document.querySelector('.gallery-collection-card');
          if (!card || getComputedStyle(card).visibility !== 'visible') return null;
          const rect = card.getBoundingClientRect();
          return rect.bottom > 0 && rect.top < innerHeight ? performance.now() : null;
        })).jsonValue();
        const timings = await page.evaluate(({ rendererPath, summaryPath, itemPath, visibleAt }) => {
          const resources = performance.getEntriesByType('resource');
          const read = path => resources.find(entry => new URL(entry.name).pathname === path);
          const renderer = read(rendererPath), summary = read(summaryPath), items = read(itemPath), start = renderer.startTime;
          return { rendererEndMs: Math.round(renderer.responseEnd - start), summaryStartMs: Math.round(summary.startTime - start),
            summaryEndMs: Math.round(summary.responseEnd - start), itemsStartMs: Math.round(items.startTime - start), firstCardMs: Math.round(visibleAt - start) };
        }, { rendererPath, summaryPath, itemPath, visibleAt });
        const reads = apiMethods.slice(before).filter(item => item.url.startsWith('/api/image-library/'));
        console.log('MEASURE photo cold overview', JSON.stringify({ delay, ...timings, reads }));
        assert.equal(await page.locator('.gallery-collection-card').count(), 12);
        assert.deepEqual(reads.map(item => [item.method, new URL(item.url, base).pathname]), [['GET', summaryPath], ['GET', itemPath]]);
        assert.equal(reads[0].url, `${summaryPath}?mode=photo`);
        assert(timings.itemsStartMs >= timings.summaryEndMs, 'list I/O still requires a successful overview');
        assert(timings.summaryStartMs < timings.rendererEndMs, 'the cold overview must begin before renderer delivery completes');
      } finally { releaseSummaryGates(renderer, summary); collectionShelf = null; await page.close(); }
    });
    await run('photo collection cards are usable while covers are pending', async () => {
      const shelf = collectionShelfFixture(80);
      collectionShelf = url => {
        const payload = shelf(url);
        for (const item of payload.items) item.coverUrl = `/media/gallery-cover/${encodeURIComponent(item.id)}?v=fixture`;
        return payload;
      };
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const coverRequests = new Set();
      let release;
      const coversPending = new Promise(resolve => { release = resolve; });
      try {
        await page.route('**/media/gallery-cover/**', async route => {
          coverRequests.add(route.request().url());
          await coversPending;
          await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' });
        });
        await page.goto(`${base}/photo/collections?category=Category+1&sort=title`, { waitUntil: 'domcontentloaded' });
        const cards = page.locator('.gallery-collection-card');
        await cards.first().waitFor({ state: 'visible' });
        await until(() => coverRequests.size > 0, 'viewport covers must start loading');
        assert.equal(await cards.count(), 8);
        assert.equal(await cards.first().locator('.gallery-card-cover').evaluate(cover => getComputedStyle(cover).aspectRatio), '2 / 3');
        const firstCover = cards.first().locator('img');
        assert.equal(await firstCover.getAttribute('decoding'), 'async');
        assert.equal(await firstCover.evaluate(img => img.complete), false);
        assert([...coverRequests].every(url => {
          const params = new URL(url).searchParams;
          return params.get('fallback') === '1' && params.get('v') === 'fixture';
        }));
        await cards.first().click();
        await page.waitForURL(url => url.pathname.startsWith('/photo/collection/'));
      } finally { release(); collectionShelf = null; await page.close(); }
    });
    for (const publisher of [{ id: 'bololi', name: '菠萝社', code: 'BoLoli' }, null]) {
      await run(`photo collection detail paints metadata before overview and covers with ${publisher ? 'publisher' : 'category'} breadcrumb`, async () => {
        const category = '[XIUREN] 秀人网';
        const previewTitle = 'NO.010 目录合集';
        const title = '合成详情合集';
        const collection = `V:\\图库卷|${category}/${previewTitle}`;
        const categoryValue = publisher ? 'publisher:bololi' : category;
        const isItems = url => url.pathname === '/api/image-library/items';
        const overview = hold(isSummary);
        const detail = hold(url => isItems(url) && url.searchParams.get('collection') === collection, '', {
          items: [
            { ...listItem('detail-pending'), title: '封面加载中的套图', albumSubject: '封面加载中的套图', personName: '合成人物', archiveDate: '2026-10-05', size: 2048,
              coverUrl: '/media/gallery-cover/detail-pending?v=fixture' },
            { ...listItem('detail-missing'), title: '没有封面的套图', coverUrl: '/media/gallery-cover/detail-missing?v=fixture' }
          ],
          count: 2, total: 2, facets: {},
          collectionSummary: { title, category, publisher, rootLabel: 'V:\\图库卷', largeCategoryTitle: `V:\\图库卷 / ${category}`, count: 2, size: 4096, imageCount: 20000 }
        });
        const parent = hold(url => isItems(url) && url.searchParams.get('category') === categoryValue && !url.searchParams.has('collection'));
        const page = await newPage({ real: true, route: `/photo/collection/${encodeURIComponent(collection)}`, waitReady: false });
        const coverRequests = new Map();
        let releaseCovers;
        const coversPending = new Promise(resolve => { releaseCovers = resolve; });
        try {
          await page.route('**/media/gallery-cover/detail-*', async route => {
            const url = new URL(route.request().url());
            coverRequests.set(url.pathname, url.searchParams);
            await coversPending;
            if (url.pathname.endsWith('/detail-missing')) await route.fulfill({ status: 204 });
            else await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' });
          });
          await Promise.all([requested(overview), requested(detail)]);
          const heading = page.locator('.gallery-collection-hero-copy > strong');
          const breadcrumb = page.locator('.gallery-collection-breadcrumb');
          await heading.waitFor({ state: 'visible' });
          assert.equal(await heading.innerText(), previewTitle);
          assert.deepEqual(await breadcrumb.locator('button').allTextContents(), ['图库', '秀人网']);
          assert.equal(await breadcrumb.locator('strong').innerText(), previewTitle);
          assert.doesNotMatch(await breadcrumb.innerText(), /V:|图库卷/);
          assert.equal(overview.closed, false, 'detail request starts while overview remains pending');

          await settle(page, detail);
          const pending = page.locator('[data-gallery-album-id="detail-pending"]');
          const missing = page.locator('[data-gallery-album-id="detail-missing"]');
          await pending.waitFor({ state: 'visible' });
          await until(() => coverRequests.size === 2, 'both visible covers must start without waiting for either response');
          assert.equal(await heading.innerText(), title);
          assert.match(await page.locator('.gallery-collection-hero-copy').innerText(), /2 期.*4\.00 KB.*20,000 张/);
          assert.match(await pending.locator('..').innerText(), /封面加载中的套图[\s\S]*合成人物[\s\S]*2026-10-05/);
          assert.equal(await pending.locator('img').evaluate(img => img.complete), false);
          assert.equal(await missing.locator('img').evaluate(img => img.complete), false);
          assert([...coverRequests.values()].every(params => params.get('fallback') === 'empty' && params.get('v') === 'fixture'));
          assert.deepEqual(await breadcrumb.locator('button').allTextContents(), ['图库', publisher?.name || '秀人网']);
          assert.equal(await breadcrumb.locator('strong').innerText(), title);
          assert.doesNotMatch(await breadcrumb.innerText(), /V:|图库卷/);
          assert.equal(overview.closed, false, 'the detail and card metadata render with the overview held');
          if (publisher) {
            await pending.locator('img').evaluate(img => { window.__collectionCover = img; });
            await settle(page, overview);
            assert(await pending.locator('img').evaluate(img => img === window.__collectionCover && !img.complete),
              'the late overview keeps the live card and its pending cover');
          }

          releaseCovers();
          await missing.locator('img').waitFor({ state: 'detached' });
          assert.equal(await missing.locator('.gallery-card-body strong').innerText(), '没有封面的套图');
          assert.match(await missing.locator('.gallery-card-cover').evaluate(cover => getComputedStyle(cover, '::after').content), /^(?:none|normal|"")$/);

          await breadcrumb.getByRole('button', { name: publisher?.name || '秀人网' }).click();
          await page.waitForURL(url => url.pathname === (publisher ? '/photo/categories/bololi' : '/photo/categories/xiuren'));
          if (!publisher) await settle(page, overview);
          await requested(parent);
          assert.equal(new URL(parent.url, base).searchParams.get('category'), categoryValue);
        } finally { releaseCovers(); releaseSummaryGates(overview, detail, parent); await page.close(); }
      });
    }
    await run('photo shelf collection uses a readable title while the list is loading', async () => {
      const category = '我喜欢的', previewTitle = '合成目录', title = '正式合集名称';
      const collection = `shelf:${Buffer.from(JSON.stringify(['T:\\', category, previewTitle])).toString('base64url')}`;
      const token = Buffer.from(collection).toString('base64url');
      const detail = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('collection') === collection,
        '', { items: [], count: 0, total: 0, facets: {}, collectionSummary: { title, category } });
      const page = await newPage({ real: true, route: `/photo/collection/raw-${token}?category=catalog%3Alikes`, waitReady: false });
      try {
        await requested(detail);
        const heading = page.locator('.gallery-collection-hero-copy > strong');
        const breadcrumb = page.locator('.gallery-collection-breadcrumb');
        await heading.waitFor({ state: 'visible' });
        assert.equal(await heading.innerText(), previewTitle);
        assert.deepEqual(await breadcrumb.locator('button').allTextContents(), ['图库', category]);
        assert.equal(await breadcrumb.locator('strong').innerText(), previewTitle);
        await settle(page, detail);
        assert.equal(await heading.innerText(), title);
        assert.equal(await breadcrumb.locator('strong').innerText(), title);
      } finally { releaseSummaryGates(detail); await page.close(); }
    });
    await run('photo direct category shows card counts while overview and cover are pending', async () => {
      const path = '/photo/categories/yituyu';
      const overview = hold(isSummary);
      const category = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('category') === 'catalog:yituyu', '', {
        categoryDirect: true,
        collectionSummary: {
          title: '艺图语', count: 3,
          browseCategory: { id: 'yituyu', name: '艺图语' },
          browseParent: { id: 'sites', name: '名站套图' }
        },
        items: [{ ...listItem('yituyu-fixture'), title: '[YITUYU艺图语] VOL.2754 冷暖光影[23P／85.5MB]',
          albumNumber: 'VOL.2754', albumSubject: '冷暖光影', personName: '夏铃蔓', archiveDate: '2026-10-05', size: 89_653_248,
          contentImageCount: 23, coverUrl: '/media/gallery-cover/yituyu-fixture?v=fixture' },
        { ...listItem('yituyu-fixture-late'), title: '样例人物', personName: '样例人物', archiveDate: '2026-10-04',
          coverUrl: '/media/gallery-cover/yituyu-fixture-late?v=fixture' },
        { ...listItem('yituyu-fixture-no-date'), title: '无编号与日期', coverUrl: '' }],
        count: 3, total: 3, facets: {}
      });
      const lateCount = hold(url => url.pathname === '/api/image-library/photo-card-counts'
        && url.searchParams.getAll('ids').includes('yituyu-fixture-late'), '', { counts: { 'yituyu-fixture-late': 17 } });
      const page = await newPage({ real: true, route: path, waitReady: false });
      let coverStarted = false, releaseCover;
      const coverPending = new Promise(resolve => { releaseCover = resolve; });
      try {
        await page.route('**/media/gallery-cover/yituyu-fixture*', async route => {
          coverStarted = true;
          await coverPending;
          await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' });
        });
        await Promise.all([requested(overview), requested(category)]);
        await settle(page, category);

        const heading = page.locator('.gallery-collection-hero-copy > strong');
        const card = page.locator('[data-gallery-album-id="yituyu-fixture"]');
        await heading.waitFor({ state: 'visible' });
        await card.waitFor({ state: 'visible' });
        await until(() => coverStarted, 'the category cover must start without waiting for the overview');
        assert.equal(await heading.innerText(), '艺图语');
        assert.deepEqual(await page.locator('.gallery-collection-breadcrumb button').allTextContents(), ['图库', '名站套图']);
        const body = card.locator('.gallery-card-body');
        const metadata = card.locator('..').locator('.gallery-card-date-row');
        assert.equal(await body.locator('strong').innerText(), '冷暖光影');
        assert.equal(await metadata.locator('time').innerText(), '2026-10-05');
        await metadata.getByRole('link', { name: '查看人物 夏铃蔓 的套图' }).waitFor();
        assert.doesNotMatch(`${await body.innerText()} ${await metadata.innerText()}`, /MB|VOL\.2754/);
        assert.equal(await body.locator('strong').evaluate(node => getComputedStyle(node).textAlign), 'center');
        const issue = card.getByText('VOL.2754', { exact: true });
        const count = card.getByRole('img', { name: '23 张图片' });
        assert(await issue.isVisible() && await count.isVisible(), 'the issue and image count show while the cover is pending');
        assert.equal(await count.innerText(), '23');
        assert.equal(await count.locator('svg[aria-hidden="true"]').count(), 1);
        const coverBox = await card.locator('.gallery-card-cover').boundingBox();
        const countBox = await count.boundingBox();
        assert.equal(countBox.x + countBox.width, coverBox.x + coverBox.width);
        assert.equal(countBox.y + countBox.height, coverBox.y + coverBox.height);
        assert.equal(await count.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0.56)');
        assert.equal(await card.locator('img').evaluate(img => img.complete), false);
        assert.equal(overview.closed, false);
        assert.equal(await page.evaluate(url => __transport.settled.some(item => item.url === url), overview.url), false);
        assert.equal(page.url(), `${base}${path}`);
        const lateCard = page.locator('[data-gallery-album-id="yituyu-fixture-late"]');
        assert.equal(await lateCard.locator('.gallery-card-leading-badge').innerText(), '2026-10-04');
        assert.equal(await lateCard.locator('.gallery-card-badges span').count(), 1);
        assert.equal(await lateCard.locator('.gallery-photo-image-count').count(), 0);
        assert.equal(await page.locator('[data-gallery-album-id="yituyu-fixture-no-date"] .gallery-card-leading-badge').count(), 0);
        assert.equal(await lateCard.locator('.gallery-card-date-row').innerText(), '2026-10-04');
        releaseCover();
        await requested(lateCount);
        await settle(page, lateCount);
        const lateBadge = lateCard.getByRole('img', { name: '17 张图片' });
        await lateBadge.waitFor({ state: 'visible' });
        assert.equal(await lateBadge.innerText(), '17');
        assert.equal(await lateBadge.getAttribute('class'), await count.getAttribute('class'));
      } finally { releaseCover(); releaseSummaryGates(overview, category, lateCount); await page.close(); }
    });
    await run('photo card special mark toggles without opening the album', async () => {
      const isMark = (url, method) => url.pathname === '/api/photo-sets/A/mark' && method === 'PUT';
      const save = hold(isMark, '', { id: 'A', markedA: true });
      const remove = hold(isMark, '', { id: 'A', markedA: false });
      const page = await newPage({ real: true, route: '/photo/albums' });
      try {
        const card = page.locator('[data-gallery-album-id="A"]');
        const mark = page.locator('.gallery-photo-mark[data-photo-mark-id="A"]');
        await card.hover();
        await mark.click();
        await requested(save);
        await settle(page, save);
        assert.equal(await mark.getAttribute('aria-pressed'), 'true');
        assert.equal(new URL(page.url()).pathname, '/photo/albums');
        await mark.click();
        await requested(remove);
        await settle(page, remove);
        assert.equal(await mark.getAttribute('aria-pressed'), 'false');
      } finally { releaseSummaryGates(save, remove); await page.close(); }
    });
    await run('photo metadata links filter albums and reveal opens the current archive', async () => {
      const items = [
        { ...listItem('A'), photoSite: 'MetArt', personName: 'Jeff Milton', photoRegion: 'western', archiveDate: '2019-12-18' },
        { ...listItem('B'), photoSite: 'MetArtX', personName: 'Dakota Pink', photoRegion: 'western', archiveDate: '2019-01-18' }
      ];
      collectionShelf = url => {
        const site = url.searchParams.get('site'), person = url.searchParams.get('person');
        const matches = items.filter(item => (!site || item.photoSite === site) && (!person || item.personName === person));
        return { items: matches, count: matches.length, total: matches.length, facets: {} };
      };
      const reveal = hold((url, method) => url.pathname === '/api/photo-sets/A/reveal' && method === 'POST', '', { ok: true });
      const page = await newPage({ real: true, route: '/photo/albums' });
      try {
        const site = page.getByRole('link', { name: '查看网站 MetArt 的套图', exact: true });
        await site.waitFor();
        assert.equal(await site.evaluate(link => Boolean(link.closest('button'))), false);
        await site.click();
        await page.getByRole('heading', { name: 'MetArt · 套图' }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('site'), 'MetArt');
        assert.equal(await page.locator('[data-gallery-album-id="B"]').count(), 0);
        await page.getByRole('link', { name: '查看人物 Jeff Milton 的套图' }).click();
        await page.locator('.gallery-person-bar').getByText('Jeff Milton').waitFor();
        assert(apiMethods.some(({ url }) => new URL(url, base).searchParams.get('person') === 'Jeff Milton'));
        await page.locator('[data-gallery-album-id="A"]').click();
        const button = page.getByRole('button', { name: '定位文件' });
        await button.click();
        await requested(reveal);
        assert.equal(await button.isDisabled(), true);
        await settle(page, reveal);
        await page.locator('.gallery-photo-reveal-control [role="status"]').filter({ hasText: '已请求定位' }).waitFor();
        assert.equal(new URL(page.url()).pathname, '/photo/set/A');
      } finally { releaseSummaryGates(reveal); collectionShelf = null; await page.close(); }
    });
    await run('photo scroll pagination runs while four same-origin covers are pending', async () => {
      const isList = (url, offset) => url.pathname === '/api/image-library/items'
        && url.searchParams.get('q') === 'pressure' && Number(url.searchParams.get('offset')) === offset;
      const items = Array.from({ length: 80 }, (_, index) => listItem(`pressure-${index}`));
      const initial = hold(url => isList(url, 0), '', { items, count: 80, total: 81, scannedAt: 'pressure', facets: {} });
      const next = hold(url => isList(url, 80), '', { items: [listItem('end')], count: 1, total: 81, scannedAt: 'pressure', facets: {} });
      const covers = items.map(item => hold(url => url.pathname === item.coverUrl));
      const page = await newPage({ real: true, route: '/photo/albums?q=pressure', waitReady: false });
      try {
        await requested(initial);
        await settle(page, initial);
        await until(() => covers.filter(gate => gate.used).length >= 4, 'four independent covers should load in parallel');
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight - window.innerHeight - 250));
        await page.mouse.move(640, 420);
        await page.mouse.wheel(0, 600);
        await requested(next, 2000);
        assert.equal(covers.filter(gate => gate.used).length, 4, 'pending covers leave connections for the list');
        await settle(page, next);
        await page.locator('[data-gallery-album-id="end"]').waitFor({ state: 'visible' });
        assert.equal(await page.locator('.gallery-more').count(), 0);
      } finally { releaseSummaryGates(initial, next, ...covers); await page.close(); }
    });
    await run('photo cold overview early failure preserves explicit summary recovery', async () => {
      const renderer = hold(url => url.pathname === '/modules/content-index/gallery-renderer.js');
      const failure = hold(isSummary, 'Synthetic overview failure during module delivery'), retry = hold(isSummary);
      const isItems = url => url.pathname === '/api/image-library/items';
      const items = hold(isItems), before = countRequests(isItems), overviewReads = countRequests(isSummary);
      const page = await newPage({ real: true, waitReady: false });
      try {
        await Promise.all([requested(renderer), requested(failure)]);
        await settle(page, failure);
        assert.equal(countRequests(isItems), before);
        renderer.release();
        const control = page.locator('.gallery-summary-retry');
        await control.waitFor();
        assert.match(await page.locator('.gallery-summary-recovery').innerText(), /Synthetic overview failure during module delivery/);
        assert.equal(countRequests(isItems), before);
        assert.equal(countRequests(isSummary) - overviewReads, 1);
        await control.click(); await requested(retry); await settle(page, retry);
        await requested(items); await settle(page, items);
        await page.locator('.gallery-photo-album-card').first().waitFor();
        assert.equal(countRequests(isItems) - before, 1);
      } finally { releaseSummaryGates(renderer, failure, retry, items); await page.close(); }
    });
    for (const route of ['/photo/set/B', '/media/W']) await run(`photo cold overview respects startup route change to ${route}`, async () => {
      const samePhoto = route.startsWith('/photo/');
      const renderer = hold(url => url.pathname === '/modules/content-index/gallery-renderer.js');
      const summary = hold(isSummary), reader = hold(url => url.pathname === (samePhoto ? '/api/photo-sets/B' : '/api/gallery-media/W'));
      const isPhotoItems = url => url.pathname === '/api/image-library/items' && url.searchParams.get('mode') === 'photo';
      const before = countRequests(isPhotoItems), overviewReads = countRequests(isSummary);
      const page = await newPage({ real: true, waitReady: false, ignoreAbort: false });
      try {
        await Promise.all([requested(renderer), requested(summary)]);
        await navigateRoute(page, route); renderer.release();
        await requested(reader); await settle(page, reader);
        await readerTitle(page, samePhoto ? 'Album B' : 'Media W');
        if (samePhoto) await settle(page, summary);
        else await until(() => summary.closed, 'leaving photo during module delivery must abort the early overview');
        assert.equal(countRequests(isPhotoItems), before);
        assert.equal(countRequests(isSummary) - overviewReads, 1);
        assert.equal(new URL(page.url()).pathname, route);
      } finally { releaseSummaryGates(renderer, summary, reader); await page.close(); }
    });
    await run('photo cold overview retires when its module fails', async () => {
      const renderer = hold(url => url.pathname === '/modules/content-index/gallery-renderer.js', 'Synthetic unavailable gallery renderer');
      const summary = hold(isSummary), isItems = url => url.pathname === '/api/image-library/items';
      const before = countRequests(isItems);
      const page = await newPage({ real: true, waitReady: false, ignoreAbort: false });
      try {
        await Promise.all([requested(renderer), requested(summary)]);
        renderer.release();
        await until(() => summary.closed, 'a failed module must abort its early overview');
        await page.locator('#appStartupNotice[role="alert"] #appStartupReload').waitFor();
        assert.equal(countRequests(isItems), before);
      } finally { releaseSummaryGates(renderer, summary); await page.close(); }
    });
    await run('collection shelf cold entry downloads only its visible page', async () => {
      collectionShelf = collectionShelfFixture(6250);
      const requestStart = apiMethods.length;
      const page = await newPage({ real: true, route: '/photo?sort=title', waitReady: false, downloadThroughput: 250_000 });
      try {
        const firstVisible = await (await page.waitForFunction(() => {
          const card = document.querySelector('.gallery-collection-card');
          return card && getComputedStyle(card).visibility === 'visible' ? performance.now() : null;
        })).jsonValue();
        const measured = await page.evaluate(visible => {
          const response = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/api/image-library/items');
          return { encodedBytes: response.encodedBodySize, decodedBytes: response.decodedBodySize,
            firstVisibleMs: Math.round(visible - response.startTime), afterResponseMs: Math.round(visible - response.responseEnd) };
        }, firstVisible);
        const itemReads = apiMethods.slice(requestStart).filter(item => item.url.startsWith('/api/image-library/items?'));
        console.log('MEASURE collection shelf cold page', JSON.stringify({ ...measured, downloadBytesPerSecond: 250_000, request: itemReads.at(-1)?.url }));
        assert.deepEqual(await page.locator('.gallery-collection-card strong').allTextContents(),
          Array.from({ length: 80 }, (_, index) => `Collection ${index + 1}`), 'the first 80 visible titles must keep their full order');
        assert.match(await page.locator('.gallery-content').innerText(), /6,250 个合集 · 50,000 期/);
        assert.equal(itemReads.length, 1, 'cold shelf must reuse one response');
        assert(measured.decodedBytes < 100_000, 'cold shelf must receive only the flat visible page');
      } finally { collectionShelf = null; await page.close(); }
    });
    for (const ignoreAbort of [true, false]) {
      const transport = ignoreAbort ? 'ignore-abort' : 'normal';
      await run(`gallery read deadline starts with the cold overview and keeps its retry usable ${transport}`, async () => {
        const before = apiMethods.length;
        const renderer = hold(url => url.pathname === '/modules/content-index/gallery-renderer.js');
        const early = hold(isSummary, 'Late startup error'), second = hold(isSummary, 'Late retry error'), current = hold(isSummary);
        const page = await newPage({ real: true, ignoreAbort, waitReady: false, clock: true });
        try {
          await Promise.all([requested(renderer), requested(early)]);
          await page.clock.fastForward(15001);
          assert(await page.evaluate(url => __transport.aborted.includes(url), early.url),
            'the startup deadline must start before the renderer finishes downloading');
          renderer.release();
          const retry = page.locator('.gallery-summary-retry');
          await retry.waitFor({ timeout: 3000 });
          assert.match(await page.locator('.gallery-summary-recovery').innerText(), /超时/);
          await retry.press('Enter'); await requested(second);
          await page.clock.fastForward(15001);
          assert.equal(await retry.isEnabled(), true, 'the ordinary overview GET needs its own deadline');
          assert(await page.evaluate(url => __transport.aborted.filter(value => value === url).length === 2, second.url));
          await retry.press('Enter'); await requested(current); await settle(page, current);
          await page.locator('.gallery-photo-album-card').first().waitFor();
          await finishOld(page, second, ignoreAbort); await finishOld(page, early, ignoreAbort);
          assert.equal(await retry.count(), 0);
          assert.deepEqual(await page.locator('.gallery-card-body > strong').allTextContents(), ['Album A', 'Album B']);
          assertReadOnly(before);
        } finally { releaseSummaryGates(renderer, early, second, current); await page.close(); }
      });

      await run(`gallery read deadline releases a stalled list without losing position ${transport}`, async () => {
        collectionShelf = collectionShelfFixture(167);
        const page = await newPage({ real: true, ignoreAbort, route: '/photo?sort=title' });
        const tail = url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80';
        const stale = hold(tail, 'Late page error'), fresh = hold(tail);
        try {
          await page.evaluate(() => { window.initialRows = [...document.querySelectorAll('.gallery-card-body > strong')]; });
          await page.clock.install(); await more(page); await requested(stale);
          await page.clock.fastForward(15001);
          const button = page.locator('.gallery-more');
          assert.equal(await button.isEnabled(), true, 'a stalled list must release its continuation');
          assert.match(await button.textContent(), /^重试.*80 \/ 167/);
          assert(await page.evaluate(url => __transport.aborted.includes(url) && initialRows.length === 80
            && initialRows.every(row => row.isConnected), stale.url));
          await more(page); await requested(fresh); await settle(page, fresh);
          await finishOld(page, stale, ignoreAbort);
          assert.equal(await page.locator('.gallery-card-body > strong').count(), 160);
          assert.match(await button.textContent(), /160 \/ 167/);
          assert.doesNotMatch(await button.textContent(), /重试/);
        } finally { collectionShelf = null; releaseSummaryGates(stale, fresh); await page.close(); }
      });

      await run(`gallery read deadline retries a stalled album and its complete directory ${transport}`, async () => {
        const page = await newPage({ real: true, ignoreAbort });
        const initial = url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') !== 'all';
        const all = url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all';
        const first = hold(initial, 'Late album error'), opened = hold(initial);
        const stale = hold(all, 'Late directory error'), fresh = hold(all);
        try {
          await page.clock.install();
          await clickAlbum(page, 'A'); await requested(first); await page.clock.fastForward(15001);
          const retry = page.getByRole('button', { name: '重试读取套图', exact: true });
          assert.equal(await retry.isVisible(), true, 'a stalled album must keep its own retry');
          assert.match(await page.locator('.gallery-reader-open-recovery').textContent(), /超时/);
          await retry.press('Enter'); await requested(opened); await settle(page, opened); await readerTitle(page, 'Album A');
          await finishOld(page, first, ignoreAbort);
          await page.locator('.gallery-reader-open').click(); await requested(stale); await page.clock.fastForward(15001);
          const retryDirectory = page.locator('.gallery-image-pager-catalog-retry');
          assert.equal(await retryDirectory.isVisible(), true, 'the first images must survive a stalled full-directory read');
          await retryDirectory.press('Enter'); await requested(fresh); await settle(page, fresh);
          await finishOld(page, stale, ignoreAbort);
          assert.equal(await page.locator('.gallery-image-pager-range').getAttribute('max'), '10000');
          assert.equal(await retryDirectory.isVisible(), false);
          assert.equal(new URL(page.url()).pathname, '/photo/set/A');
        } finally { releaseSummaryGates(first, opened, stale, fresh); await page.close(); }
      });

      await run(`gallery read deadline keeps the accepted image range through retry ${transport}`, async () => {
        const page = await newPage({ ignoreAbort });
        const tail = url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageOffset') === '160';
        const stale = hold(tail, 'Late image page error'), fresh = hold(tail);
        try {
          await open(page, 'A');
          await page.evaluate(() => { fixture.first = document.querySelector('.gallery-reader-figure'); });
          await page.clock.install(); await more(page); await requested(stale); await page.clock.fastForward(15001);
          const button = page.locator('.gallery-more');
          assert.equal(await button.isEnabled(), true, 'a stalled image page must release its owner');
          assert.match(await button.textContent(), /超时/);
          await more(page); await requested(fresh); await settle(page, fresh);
          await finishOld(page, stale, ignoreAbort);
          assert.equal(await page.evaluate(() => fixture.first === document.querySelector('.gallery-reader-figure')
            && fixture.state.gallery.album.images.length === 320 && !fixture.state.gallery.status), true);
          assert.doesNotMatch(await button.textContent(), /超时|Late/);
        } finally { releaseSummaryGates(stale, fresh); await page.close(); }
      });
    }

    await run('gallery read deadline leaves a pending rescan mutation alone', async () => {
      const page = await newPage({ ignoreAbort: false });
      const scan = hold((url, method) => url.pathname === '/api/image-library/rescan' && method === 'POST', '',
        { totals: { photoSets: 2, manga: 1 }, facets: {}, scannedAt: 'rescan receipt', cache: null });
      try {
        await page.clock.install();
        await page.evaluate(() => { fixture.scan = fixture.page.loadImageLibrary({ refresh: true }); });
        await requested(scan); await page.clock.fastForward(31000);
        assert.equal(scan.closed, false);
        assert.equal(await page.evaluate(() => fixture.state.gallery.loading), true);
        await settle(page, scan);
        assert.equal(await page.evaluate(async () => (await fixture.scan).scannedAt), 'rescan receipt');
      } finally { releaseSummaryGates(scan); await page.close(); }
    });

    await run('gallery page validation keeps the initial request retryable', async () => {
      const items = url => url.pathname === '/api/image-library/items';
      const first = hold(items, '', { count: 2, total: 2 }), retry = hold(items);
      const page = await newPage({ real: true, route: '/photo?photoView=albums&category=fixture', waitReady: false });
      try {
        await requested(first); await settle(page, first);
        const button = page.locator('.gallery-list-state button');
        assert.equal(await button.isVisible(), true, 'a missing items array must not be displayed as an empty gallery');
        await button.press('Enter'); await requested(retry);
        assert.equal(retry.url, first.url);
        await settle(page, retry);
        assert.deepEqual(await page.locator('.gallery-card-body > strong').allTextContents(), ['Album A', 'Album B']);
      } finally { releaseSummaryGates(first, retry); await page.close(); }
    });
    await run('gallery page validation preserves accepted collections through bad tails and partial reloads', async () => {
      collectionShelf = collectionShelfFixture(167);
      const page = await newPage({ real: true, route: '/photo?sort=title' });
      const wire = (offset, limit = 80) => collectionShelf(new URL(`/api/image-library/items?collectionPage=1&sort=title&offset=${offset}&limit=${limit}`, base));
      const gates = [], more = page.locator('.gallery-more');
      const at = (offset, body) => {
        const gate = hold(url => url.pathname === '/api/image-library/items' && Number(url.searchParams.get('offset')) === offset, '', body);
        gates.push(gate); return gate;
      };
      const append = async body => {
        const tail = at(80, body);
        await more.evaluate(button => button.click()); await requested(tail);
        assert.equal(new URL(tail.url, base).searchParams.get('limit'), '80');
        await settle(page, tail);
      };
      const retained = async () => {
        assert.equal(await more.count(), 1, 'a malformed tail must not end pagination');
        assert.match(await more.textContent(), /^重试.*80 \/ 167/);
        assert.equal(await more.isEnabled(), true);
        assert.equal(await page.evaluate(() => {
          const current = document.querySelectorAll('.gallery-collection-card');
          return current.length === 80 && __originalCards.every((card, index) => card === current[index]);
        }), true, 'a bad range must keep every accepted card mounted');
      };
      try {
        await page.evaluate(() => { window.__originalCards = [...document.querySelectorAll('.gallery-collection-card')]; });
        const tail = wire(80);
        for (const fields of [{ items: null }, { items: [null, ...tail.items.slice(1)] }, { offset: 0 },
          { nextOffset: 161 }, { nextOffset: 80 }, { count: 79 }, { total: 'unknown' }]) {
          await append({ ...tail, ...fields }); await retained();
        }
        const prefix = at(0, { ...wire(0, 32), listRevision: 'new' });
        const broken = at(32, { ...wire(32), listRevision: 'new', offset: 0 });
        await append({ ...tail, listRevision: 'new' });
        await requested(prefix); await settle(page, prefix); await requested(broken); await settle(page, broken);
        await retained();
        await append({ ...tail, count: '80', offset: '80', nextOffset: '160' });
        const last = at(160, wire(160));
        await more.evaluate(button => button.click()); await requested(last); await settle(page, last);
        assert.equal(await more.count(), 0);
        assert.deepEqual(await page.locator('.gallery-collection-card strong').allTextContents(), Array.from({ length: 167 }, (_, i) => `Collection ${i + 1}`));
      } finally { releaseSummaryGates(...gates); collectionShelf = null; await page.close(); }
    });
    await run('gallery keyboard continuation keeps Tab inert and hands off to each new collection page', async () => {
      collectionShelf = collectionShelfFixture(167);
      const page = await newPage({ real: true, route: '/photo?sort=title', clock: true });
      const button = page.locator('.gallery-more'), cards = page.locator('.gallery-collection-card');
      const at = offset => url => url.pathname === '/api/image-library/items' && Number(url.searchParams.get('offset')) === offset;
      const first = hold(at(80), 'Synthetic tail unavailable'), retry = hold(at(80)), last = hold(at(160));
      try {
        await cards.last().evaluate(card => card.focus({ preventScroll: true }));
        await page.keyboard.press('Tab');
        await tick(page); await page.clock.fastForward(180); await tick(page);
        assert.equal(await button.evaluate(node => node === document.activeElement), true, 'Tab should leave the loading decision to the user');
        assert.equal(first.used, false, 'focus scrolling is not a scrollbar drag');
        await page.keyboard.press('Enter'); await requested(first);
        assert.equal(await button.getAttribute('aria-busy'), 'true');
        assert.equal(await button.evaluate(node => node === document.activeElement), true);
        await page.keyboard.press('Enter'); await tick(page);
        assert.equal(retry.used, false);
        await settle(page, first);
        assert.match(await button.textContent(), /^重试/);
        assert.equal(await button.evaluate(node => node === document.activeElement), true);
        await page.keyboard.press('Space'); await requested(retry); await settle(page, retry);
        assert.equal(await cards.count(), 160);
        assert.equal(await cards.nth(80).evaluate(node => node === document.activeElement), true);
        await button.press('Enter'); await requested(last); await settle(page, last);
        assert.equal(await cards.count(), 167);
        assert.equal(await button.count(), 0);
        assert.equal(await cards.nth(160).evaluate(node => node === document.activeElement), true);
      } finally { releaseSummaryGates(first, retry, last); collectionShelf = null; await page.close(); }
    });
    await run('gallery keyboard continuation follows accepted collection identities and respects new input', async () => {
      collectionShelf = collectionShelfFixture(167);
      const page = await newPage({ real: true, route: '/photo?sort=title' });
      const button = page.locator('.gallery-more'), search = page.locator('.gallery-search');
      const next = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80');
      const end = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '160');
      try {
        collectionShelf = collectionShelfFixture(167, { revision: 'replaced', first: 1001 });
        await button.press('Enter'); await requested(next); await settle(page, next);
        const cards = page.locator('.gallery-collection-card');
        await cards.nth(159).waitFor();
        assert.match(await cards.first().innerText(), /Collection 1001\b/);
        assert.equal(await cards.first().evaluate(node => node === document.activeElement), true, 'the prefix changed while loading');
        await button.press('Enter'); await requested(end);
        await search.focus(); await settle(page, end);
        assert.equal(await cards.count(), 167);
        assert.equal(await search.evaluate(node => node === document.activeElement), true);
      } finally { releaseSummaryGates(next, end); collectionShelf = null; await page.close(); }
    });
    await run('gallery keyboard continuation keeps local grouped collections reachable after a downgrade', async () => {
      collectionShelf = collectionShelfFixture(167);
      const page = await newPage({ real: true, route: '/photo?sort=title' });
      const button = page.locator('.gallery-more'), cards = page.locator('.gallery-collection-card');
      try {
        collectionShelf = collectionShelfFixture(167, { grouped: true });
        await button.press('Enter');
        await cards.nth(159).waitFor(); await tick(page);
        assert.equal(await cards.nth(80).evaluate(node => node === document.activeElement), true, 'match by collection id across a grouped response');
        const requests = countRequests(url => url.pathname === '/api/image-library/items');
        await button.press('Space'); await tick(page);
        assert.equal(await cards.count(), 167);
        assert.equal(await cards.nth(160).evaluate(node => node === document.activeElement), true, 'local grouped expansion must keep keyboard navigation in place');
        assert.equal(countRequests(url => url.pathname === '/api/image-library/items'), requests);
      } finally { collectionShelf = null; await page.close(); }
    });
    await run('gallery keyboard continuation moves to the first appended photo without changing its Tab order', async () => {
      const page = await newPage();
      const button = page.locator('.gallery-more');
      const tail = url => url.pathname === '/api/photo-sets/A' && url.searchParams.has('imageOffset');
      const first = hold(tail, 'Synthetic tail unavailable'), retry = hold(tail), next = hold(tail);
      try {
        await open(page, 'A');
        await button.press('Enter'); await requested(first);
        assert.equal(await button.evaluate(node => node === document.activeElement), true);
        await settle(page, first);
        assert.equal(await button.evaluate(node => node === document.activeElement && !node.disabled), true);
        await page.keyboard.press('Enter'); await requested(retry); await settle(page, retry);
        const photo = page.locator('.gallery-reader-figure[data-image-index="161"]');
        assert.equal(await photo.evaluate(node => node === document.activeElement && node.tabIndex === 0), true);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.imageIndex), '162');
        await button.press('Enter'); await requested(next); await page.keyboard.press('Shift+Tab'); await settle(page, next);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.imageIndex), '320', 'newer keyboard intent must win');
      } finally { releaseSummaryGates(first, retry, next); await page.close(); }
    });
    await run('collection shelf native load-more covers each item without rebuilding the prefix', async () => {
      collectionShelf = collectionShelfFixture(167);
      const page = await newPage({ real: true, route: '/photo?sort=title' });
      const append = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80');
      const end = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '160');
      try {
        const more = page.locator('.gallery-more');
        await page.evaluate(() => { window.__collectionFirst = document.querySelector('.gallery-collection-card'); });
        await more.evaluate(button => button.click()); await requested(append);
        assert.equal(await more.isDisabled(), true);
        assert.equal(await page.locator('.gallery-collection-card').count(), 80);
        assert.equal(new URL(append.url, base).searchParams.get('limit'), '80');
        assert.equal(new URL(append.url, base).searchParams.get('collectionPage'), '1');
        await settle(page, append);
        assert.equal(await page.locator('.gallery-collection-card').count(), 160);
        // Native scrollbar drags can deliver a scroll event without a page wheel event.
        await more.evaluate(button => window.scrollTo(0, button.getBoundingClientRect().top + scrollY - innerHeight - 500));
        await requested(end); await settle(page, end);
        assert.deepEqual(await page.locator('.gallery-collection-card strong').allTextContents(), Array.from({ length: 167 }, (_, index) => `Collection ${index + 1}`));
        assert.equal(await page.evaluate(() => document.querySelector('.gallery-collection-card') === __collectionFirst), true);
        assert.equal(await more.count(), 0);
        assert.match(await page.locator('.gallery-results-header').innerText(), /167 个合集 · 1,336 期/);
      } finally { releaseSummaryGates(append, end); collectionShelf = null; await page.close(); }
    });
    await run('collection shelf sorting, category, detail and search keep their own request shapes', async () => {
      const shelf = collectionShelfFixture(177);
      const overview = hold(isSummary, '', { totals: { photoSets: 1416 }, facets: {
        categories: [{ value: 'Category 1', count: 144 }, { value: 'Category 2', count: 144 }]
      } });
      collectionShelf = url => {
        const params = url.searchParams;
        if (params.has('collection')) return { items: [listItem('A')], total: 1, facets: {}, collectionSummary: { title: 'Fixture detail' } };
        if (params.has('q')) return { items: [listItem('B')], total: 1, facets: {}, query: params.get('q') };
        return shelf(url);
      };
      const page = await newPage({ real: true, route: '/photo?sort=title', waitReady: false });
      const items = url => url.pathname === '/api/image-library/items';
      const obsolete = hold(url => items(url) && url.searchParams.get('offset') === '80');
      const sorted = hold(url => items(url) && url.searchParams.get('sort') === 'size');
      const category = hold(url => items(url) && url.searchParams.get('category') === 'Category 1');
      const detail = hold(url => items(url) && url.searchParams.has('collection'));
      const search = hold(url => items(url) && url.searchParams.has('q'));
      const params = gate => new URL(gate.url, base).searchParams;
      try {
        await requested(overview); await settle(page, overview);
        const cards = page.locator('.gallery-collection-card');
        await cards.first().waitFor();
        await page.locator('.gallery-more').click(); await requested(obsolete);
        await page.locator('.gallery-results-header').getByRole('button', { name: '容量最大' }).click();
        await requested(sorted);
        assert.equal(params(sorted).get('offset'), '0');
        assert.equal(params(sorted).get('collectionPage'), '1');
        assert.equal(params(sorted).get('collectionLocale'), await page.evaluate(() => new Intl.Collator().resolvedOptions().locale));
        await settle(page, sorted);
        await settle(page, obsolete);
        assert.equal(await cards.count(), 80);
        assert.match(await cards.first().innerText(), /Collection 177\b/);

        const chips = page.locator('.gallery-photo-category-strip > button');
        const overviewLabels = await chips.allTextContents();
        await chips.filter({ hasText: 'Category 1' }).click();
        await requested(category);
        assert.equal(params(category).get('offset'), '0');
        assert.equal(params(category).get('sort'), 'count');
        assert.equal(params(category).get('collectionPage'), '1');
        await settle(page, category);
        assert.equal(await cards.count(), 18);
        assert.match(await cards.first().innerText(), /Collection 171\b/);
        assert.deepEqual(await chips.allTextContents(), overviewLabels);
        assert.match(await page.locator('.gallery-results-header').innerText(), /18 个合集 · 144 期/);
        assert.equal(await page.getByRole('link', { name: /资料入库/ }).count(), 0, 'collection cards are a single reading action');

        await cards.first().click(); await requested(detail);
        assert.equal(params(detail).get('photoView'), 'albums');
        assert.equal(params(detail).get('collection'), 'R|C171');
        assert.equal(params(detail).has('collectionPage'), false);
        await settle(page, detail);
        assert.match(await page.locator('.gallery-collection-hero').innerText(), /Fixture detail/);
        assert.equal(await page.locator('.gallery-collection-health').count(), 0, 'issue gaps and duplicates live on the analysis page');
        assert.equal(await page.getByRole('link', { name: '分析', exact: true }).getAttribute('href'), '/photo/analysis');

        const input = page.locator('.gallery-search');
        await input.fill('Needle'); await input.press('Enter'); await requested(search);
        assert.equal(params(search).get('q'), 'Needle');
        assert.equal(params(search).get('sort'), 'relevance');
        assert.equal(params(search).has('collectionPage'), false);
        await settle(page, search);
        assert.match(await page.locator('.gallery-photo-album-card').first().innerText(), /Album B/);
      } finally { releaseSummaryGates(overview, obsolete, sorted, category, detail, search); collectionShelf = null; await page.close(); }
    });
    await run("photo catalog pagination indexes only added rows and preserves a rebased directory", async () => {
      const person = "Merge Person Fixture", total = 1120, selector = ".gallery-photo-album-card";
      let albums = Array.from({ length: total }, (_, index) => ({
        ...listItem(`merge-scale-${index}`), coverUrl: "", personName: person, contentImageCount: 12
      }));
      let revision = "merge-v1";
      const ranges = [];
      collectionShelf = url => {
        assert.equal(url.searchParams.get("person"), person);
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        ranges.push([offset, limit]);
        const items = albums.slice(offset, offset + Math.min(limit, revision === "merge-v1" ? Infinity : 240));
        return { items, mode: "photo", photoView: "albums", offset, limit, total, listRevision: revision, facets: {} };
      };
      const page = await newPage({ real: true, route: `/photo/albums?person=${encodeURIComponent(person)}`, waitReady: false });
      try {
        const more = page.locator(".gallery-more"), cards = page.locator(selector);
        const append = () => more.evaluate(button => button.click());
        const waitRows = count => page.waitForFunction(({ selector, count }) => document.querySelectorAll(selector).length === count, { selector, count });
        for (let count = 80; count < 960; count += 80) { await waitRows(count); await append(); }
        await waitRows(960);
        await measurePhotoCatalogIndexWrites(page, selector);
        ranges.length = 0;
        await append(); await waitRows(1040);
        const continuation = await page.evaluate(() => __readListIndexWrites());
        assert.equal(continuation.retained, 960);
        assert.deepEqual(ranges, [[960, 80]]);
        revision = "merge-v2";
        albums = [{ ...albums[1], title: "New revision B" }, albums[0], ...albums.slice(2)];
        albums[243] = { ...albums[230], title: "Duplicate replacement" };
        ranges.length = 0;
        await append(); await waitRows(1119);
        const rebase = await page.evaluate(() => __readListIndexWrites(true));
        console.log("PHOTO_CATALOG_INDEX_WRITES", JSON.stringify({ continuation: continuation.writes, rebase: rebase.writes }));
        assert.equal(continuation.writes, 80, "an accepted continuation must index only new album positions");
        assert.equal(rebase.writes, 1119, "a multi-page rebase must index each unique album position once");
        assert.deepEqual(ranges, [[1040, 80], [0, 1120], [240, 880], [480, 640], [720, 400], [960, 160]],
          "the rebase must advance by the raw positions consumed, including the overlapping item");
        assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.galleryAlbumId)), [...new Set(albums.map(album => album.id))]);
        assert.match(await cards.first().textContent(), /New revision B/);
        assert.match(await page.locator(`${selector}[data-gallery-album-id="merge-scale-230"]`).textContent(), /Duplicate replacement/);
        assert.equal(await more.count(), 0);
      } finally { collectionShelf = null; await page.close(); }
    });
    await run("photo catalog pagination keeps accepted positions through failed and obsolete rebases", async () => {
      const person = "Rebase Owner Fixture", other = "New Owner Fixture", total = 320, selector = ".gallery-photo-album-card";
      const path = value => `/photo/albums?person=${encodeURIComponent(value)}`;
      const albums = Array.from({ length: total }, (_, index) => ({
        ...listItem(`merge-scale-${index}`), coverUrl: "", personName: person, contentImageCount: 12
      }));
      const reversed = [...albums].reverse();
      let revision = "merge-v1";
      collectionShelf = url => {
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        const selected = url.searchParams.get("person") === person;
        const items = selected ? (revision === "merge-v1" ? albums : reversed).slice(offset, offset + Math.min(limit, 80))
          : [{ ...listItem("new-owner"), coverUrl: "", personName: other, contentImageCount: 12 }];
        return { items, mode: "photo", photoView: "albums", offset, limit, total: selected ? total : 1, listRevision: revision, facets: {} };
      };
      const rebasePage = limit => url => url.pathname === "/api/image-library/items" && url.searchParams.get("person") === person
        && url.searchParams.get("offset") === "80" && url.searchParams.get("limit") === String(limit);
      const failed = hold(rebasePage(160), "Synthetic rebase interrupted");
      const stale = hold(rebasePage(240));
      const page = await newPage({ real: true, route: path(person), waitReady: false });
      try {
        const more = page.locator(".gallery-more"), cards = page.locator(selector);
        const append = () => more.evaluate(button => button.click());
        const waitRows = count => page.waitForFunction(({ selector, count }) => document.querySelectorAll(selector).length === count, { selector, count });
        const visibleIds = () => cards.evaluateAll(nodes => nodes.map(node => node.dataset.galleryAlbumId));
        await waitRows(80); await append(); await waitRows(160);
        await measurePhotoCatalogIndexWrites(page, selector);
        revision = "merge-v2"; await append(); await requested(failed);
        assert.deepEqual(await visibleIds(), albums.slice(0, 160).map(album => album.id));
        await settle(page, failed);
        assert.match(await more.textContent(), /^重试/);
        assert.deepEqual(await page.evaluate(() => __readListIndexWrites()), { writes: 80, retained: 160 });
        revision = "merge-v1"; await append(); await waitRows(240);
        assert.deepEqual(await page.evaluate(() => __readListIndexWrites(true)), { writes: 80, retained: 160 },
          "failure must preserve the accepted index for a same-revision continuation");
        assert.deepEqual(await visibleIds(), albums.slice(0, 240).map(album => album.id));
        revision = "merge-v2"; await append(); await requested(stale);
        await navigateRoute(page, path(other)); await waitRows(1);
        await settle(page, stale);
        assert.deepEqual(await visibleIds(), ["new-owner"]);
        assert.equal(new URL(page.url()).searchParams.get("person"), other);
      } finally { releaseSummaryGates(failed, stale); collectionShelf = null; await page.close(); }
    });
    await run("photo person albums append keeps mounted cards and refreshes the person count", async () => {
      const person = "Fixture Person";
      let albums = Array.from({ length: 480 }, (_, index) => ({
        ...listItem(`person-${index}`), personName: person,
        coverUrl: index < 20 ? `/synthetic/person-${index}/cover.svg` : "", contentImageCount: 30
      }));
      let total = 475, listRevision = "person-albums-v1";
      const isPage = (url, offset) => url.pathname === "/api/image-library/items"
        && url.searchParams.get("person") === person && Number(url.searchParams.get("offset")) === offset;
      collectionShelf = (url) => {
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        return { items: albums.slice(offset, offset + limit), mode: "photo", photoView: "albums",
          offset, limit, total, listRevision, facets: {} };
      };
      const failure = hold(url => isPage(url, 320), "合成人物套图续页失败");
      const retry = hold(url => isPage(url, 320));
      const reordered = hold(url => isPage(url, 400));
      const prefix = hold(url => isPage(url, 0) && url.searchParams.get("limit") === "480");
      const page = await newPage({ real: true, route: `/photo/albums?person=${encodeURIComponent(person)}`, waitReady: false });
      try {
        const more = page.locator(".gallery-more"), cards = page.locator(".gallery-photo-album-card");
        const personCount = page.locator(".gallery-person-bar-text span");
        const waitRows = count => page.waitForFunction(count => document.querySelectorAll(".gallery-photo-album-card").length === count, count);
        const append = () => more.evaluate(button => button.click());
        for (let count = 80; count < 320; count += 80) { await waitRows(count); await append(); }
        await waitRows(320);
        assert.equal(await personCount.textContent(), "475 套图");
        await cards.nth(200).focus();
        await page.evaluate(() => {
          const cards = [...document.querySelectorAll(".gallery-photo-album-card")];
          const images = cards.slice(0, 20).map(card => card.querySelector("img"));
          const more = document.querySelector(".gallery-more"), bar = document.querySelector(".gallery-person-bar");
          const active = document.activeElement, make = Document.prototype.createElement;
          let created = 0;
          Document.prototype.createElement = function (...args) { created++; return make.apply(this, args); };
          window.measurePhotoPersonAppend = (finish = false) => {
            if (finish) Document.prototype.createElement = make;
            return { created, retained: cards.filter(card => card.isConnected).length,
              images: images.filter(image => image?.isConnected).length, more: more.isConnected, bar: bar.isConnected,
              focusKept: document.activeElement === active };
          };
        });
        const retained = { retained: 320, images: 20, more: true, bar: true, focusKept: true };
        await append();
        await requested(failure);
        const pending = await page.evaluate(() => measurePhotoPersonAppend());
        assert.deepEqual(pending, { created: 0, ...retained }, "pending pagination must not replace the loaded person's album cards");
        await settle(page, failure);
        assert.match(await more.textContent(), /^重试 · 显示更多/);
        assert.deepEqual(await page.evaluate(() => measurePhotoPersonAppend()), { created: 0, ...retained });
        total = 480;
        await append();
        await requested(retry);
        assert.equal(retry.url, failure.url, "retry must preserve the raw person-album range");
        await settle(page, retry);
        await waitRows(400);
        const done = await page.evaluate(() => measurePhotoPersonAppend(true));
        console.log("PHOTO_PERSON_APPEND", JSON.stringify({ pending, done }));
        const { created, ...preserved } = done;
        assert.deepEqual(preserved, retained);
        assert(created < 900, "an 80-album page must only mount new cards and update its controls");
        assert.equal(await personCount.textContent(), "480 套图");
        assert.match(await more.textContent(), /400 \/ 480/);

        listRevision = "person-albums-v2";
        albums = [albums[1], albums[0], ...albums.slice(2)];
        await append();
        await requested(reordered);
        await settle(page, reordered);
        await requested(prefix);
        await settle(page, prefix);
        await waitRows(480);
        assert.deepEqual(await cards.evaluateAll(nodes => nodes.slice(0, 2).map(node => node.dataset.galleryAlbumId)), ["person-1", "person-0"],
          "a reordered album revision must replace the old prefix in the accepted order");
        assert.equal(await more.count(), 0);
      } finally { releaseSummaryGates(failure, retry, reordered, prefix); collectionShelf = null; await page.close(); }
    });
    await run('photo people browse has an inner sort, direction and person drill-down', async () => {
      const isPeople = url => url.pathname === '/api/image-library/items' && url.searchParams.get('photoView') === 'people';
      const people = [
        { type: 'photoPerson', id: '小亭', name: '小亭', value: '小亭', count: 30 },
        { type: 'photoPerson', id: '小乔', name: '小乔', value: '小乔', count: 26 }
      ];
      const result = (items, direction) => ({ items, photoView: 'people', total: items.length, facets: {}, sort: 'count', direction });
      const initial = hold(isPeople, '', result(people, 'desc'));
      const ascending = hold(url => isPeople(url) && url.searchParams.get('direction') === 'asc', '', result([...people].reverse(), 'asc'));
      const person = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('person') === '小亭', '', {
        items: [{ ...listItem('person-album'), personName: '小亭' }], total: 1, facets: {}, sort: 'updated'
      });
      const page = await newPage({ real: true, route: '/photo/people', waitReady: false });
      try {
        await requested(initial); await settle(page, initial);
        await page.waitForURL(url => url.pathname === '/photo/people');
        assert.equal(await page.locator('.gallery-controls .gallery-photo-sort').count(), 0);
        const cards = page.locator('.gallery-photo-person-card strong');
        assert.deepEqual(await cards.allTextContents(), ['小亭', '小乔']);
        const count = page.locator('.gallery-results-header').getByRole('button', { name: '套图数量' });
        assert.equal(await count.locator('.gallery-photo-sort-direction').innerText(), '↓');
        await count.click();
        await requested(ascending); await settle(page, ascending);
        assert.equal(new URL(page.url()).searchParams.get('dir'), 'asc');
        assert.deepEqual(await cards.allTextContents(), ['小乔', '小亭']);
        assert.equal(await count.locator('.gallery-photo-sort-direction').innerText(), '↑');
        await page.keyboard.press('/');
        const input = page.getByRole('searchbox', { name: '搜索套图' });
        assert(await input.evaluate(node => node === document.activeElement));
        await page.locator('.gallery-photo-person-card').getByText('小亭').click();
        await requested(person); await settle(page, person);
        assert.equal(new URL(page.url()).pathname, '/photo/albums');
        assert.equal(new URL(person.url, base).searchParams.has('q'), false);
        await page.locator('[data-gallery-album-id="person-album"]').waitFor();
      } finally { releaseSummaryGates(initial, ascending, person); await page.close(); }
    });
    for (const mode of ['photo', 'media']) await run(`${mode} dedicated search clears browse scope and preserves browser Back`, async () => {
      const title = '合成搜索结果';
      const search = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('mode') === mode
        && url.searchParams.get('q') === '独立搜索', '', {
        mode, query: '独立搜索', sort: 'relevance', total: 1, facets: {},
        items: [{ ...listItem('search-hit'), title, type: mode === 'photo' ? 'photo' : 'movie', mediaKind: mode === 'media' ? 'movie' : '' }]
      });
      const path = mode === 'photo' ? '/photo/categories/cos' : '/media?kind=tv&category=fixture';
      const page = await newPage({ real: true, route: path, waitReady: false });
      try {
        const input = page.locator('.gallery-search');
        await input.waitFor();
        await page.waitForURL(url => mode === 'photo' ? url.pathname === '/photo/categories/cos' : url.searchParams.get('kind') === 'tv');
        await input.fill('独立搜索'); await input.press('Enter');
        await requested(search); await settle(page, search);
        await page.waitForURL(url => url.pathname === `/${mode}/search` && url.searchParams.get('q') === '独立搜索');
        const params = new URL(search.url, base).searchParams;
        for (const key of ['category', 'collection', 'person', 'kind', 'seriesKey', 'date']) assert.equal(params.has(key), false);
        if (mode === 'photo') assert.equal(params.get('photoView'), 'albums');
        await page.getByText(title, { exact: true }).first().waitFor();
        assert.equal(await page.locator('.gallery-photo-category-strip, .gallery-photo-view-switch, .gallery-media-kind-switch').count(), 0);
        await page.goBack();
        await page.waitForURL(url => mode === 'photo' ? url.pathname === '/photo/categories/cos' : url.searchParams.get('kind') === 'tv');
        assert.equal(await input.inputValue(), '');
      } finally { releaseSummaryGates(search); await page.close(); }
    });
    await run('photo visible search button opens zero results and restores browsing on Back', async () => {
      const path = '/photo/collections';
      const query = '合成无匹配结果';
      const empty = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('mode') === 'photo'
        && url.searchParams.get('q') === query, '', { mode: 'photo', query, sort: 'relevance', total: 0, facets: {}, items: [] });
      collectionShelf = collectionShelfFixture(12);
      const page = await newPage({ real: true, route: path, waitReady: false });
      try {
        const cards = page.locator('.gallery-collection-card');
        await cards.first().waitFor();
        assert.equal(await page.locator('.gallery-photo-view-switch').count(), 0);
        assert.equal(await page.getByRole('button', { name: /^(按合集|全部套图|按人物)$/ }).count(), 0);
        await page.setViewportSize({ width: 390, height: 844 });
        const input = page.getByRole('searchbox', { name: '搜索套图' });
        const submit = page.locator('.gallery-photo-search-box .gallery-media-search-submit');
        assert(await submit.isVisible());
        assert.equal(await submit.innerText(), '搜索');
        await input.fill(query);
        await submit.click();
        await requested(empty); await settle(page, empty);
        await page.waitForURL(url => url.pathname === '/photo/search' && url.searchParams.get('q') === query);
        assert.equal(new URL(empty.url, base).searchParams.get('sort'), 'relevance');
        assert.match(await page.locator('.gallery-search-summary').innerText(), /0 个匹配/);
        await page.getByText('没有匹配的套图', { exact: true }).waitFor();
        assert(await page.getByRole('button', { name: '返回浏览', exact: true }).isVisible());
        assert.equal(await page.locator('.gallery-photo-category-strip, .gallery-photo-view-switch').count(), 0);
        await page.goBack();
        await page.waitForURL(url => url.pathname === path && !url.searchParams.has('q'));
        await cards.first().waitFor();
        assert.equal(await input.inputValue(), '');
      } finally { releaseSummaryGates(empty); collectionShelf = null; await page.close(); }
    });
    await run('media search opens a series episode list and preserves its search on Back', async () => {
      const title = '合成剧集';
      const seriesKey = 'fixture-series';
      const isItems = url => url.pathname === '/api/image-library/items' && url.searchParams.get('mode') === 'media';
      const results = { mode: 'media', query: title, total: 1, facets: {}, items: [{
        ...listItem('series-result'), title, type: 'tvSeriesWork', mediaKind: 'tv', seriesName: title, seriesKey
      }] };
      const search = hold(url => isItems(url) && url.searchParams.get('q') === title, '', results);
      const episodes = hold(url => isItems(url) && url.searchParams.get('seriesKey') === seriesKey, '', {
        mode: 'media', total: 1, facets: {}, items: [{
          ...listItem('episode-result'), title: 'S01E01', type: 'movie', mediaKind: 'tv', seriesKey
        }]
      });
      const page = await newPage({ real: true, route: `/media/search?q=${encodeURIComponent(title)}`, waitReady: false });
      try {
        await requested(search); await settle(page, search);
        const series = page.locator('.gallery-movie-list-item').filter({ hasText: title });
        await series.click();
        await requested(episodes); await settle(page, episodes);
        const episodeQuery = new URL(episodes.url, base).searchParams;
        assert.equal(episodeQuery.has('q'), false);
        assert.equal(episodeQuery.get('kind'), 'tv');
        await page.waitForURL(url => url.pathname === '/media' && url.searchParams.get('seriesKey') === seriesKey);
        await page.getByText('选集播放', { exact: true }).waitFor();
        await page.goBack();
        await page.waitForURL(url => url.pathname === '/media/search' && url.searchParams.get('q') === title);
        assert.equal(await page.locator('.gallery-search').inputValue(), title);
      } finally { releaseSummaryGates(search, episodes); await page.close(); }
    });
    async function holdWatchlistWrites(page, key) {
      await page.evaluate(key => new Promise((ready, reject) => {
        navigator.locks.request(key, () => new Promise(release => {
          window.__releaseWatchlist = release;
          ready();
        })).catch(reject);
      }), key);
      return () => page.evaluate(async key => {
        window.__releaseWatchlist();
        await navigator.locks.request(key, () => {});
      }, key);
    }
    await run('media watchlist merges concurrent additions and removals under the account lock', async () => {
      const owner = 'account:watch-merge', key = `fanhao.media.watchlist.v1:${owner}`;
      const films = Array.from({ length: 5 }, (_, index) => ({
        ...listItem(`merge-${index}`), type: 'movie', mediaKind: 'movie', title: `Merge ${index}`, coverUrl: ''
      }));
      collectionShelf = () => ({ mode: 'media', items: films, total: films.length, facets: {} });
      const context = await browser.newContext({ extraHTTPHeaders: { 'X-Fixture-Owner': owner } });
      try {
        const [first, second] = await Promise.all([context.newPage(), context.newPage()]);
        for (const page of [first, second]) page.on('pageerror', error => faults.push(error.message));
        await Promise.all([first, second].map(page => page.goto(`${base}/media`)));
        const add = (page, index) => page.getByRole('button', { name: `加入待看 · Merge ${index}`, exact: true }).click();
        const saved = page => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '[]').map(item => item.id).sort(), key);
        const seed = indexes => second.evaluate(({ key, items }) => {
          const stored = JSON.parse(localStorage.getItem(key) || '[]');
          localStorage.setItem(key, JSON.stringify([...stored, ...items]));
        }, { key, items: indexes.map(index => ({ kind: 'movie', id: films[index].id, title: films[index].title })) });
        const release = await holdWatchlistWrites(first, key);
        await Promise.all([add(first, 0), add(second, 1)]);
        assert.deepEqual(await saved(first), [], 'neither tab may overwrite an in-flight watchlist update');
        // Simulate an in-flight save of one requested film plus a different title.
        await seed([0, 2]);
        await first.getByRole('button', { name: '已加入待看 · Merge 0', exact: true }).waitFor();
        await release();
        await first.getByRole('button', { name: '已加入待看 · Merge 1', exact: true }).waitFor();
        assert.deepEqual(await saved(first), ['merge-0', 'merge-1', 'merge-2'], 'queued additions re-read the list without reversing a displayed add');

        await first.getByRole('button', { name: '待看清单', exact: true }).click();
        const panel = first.getByRole('dialog', { name: '本机待看清单' });
        const unlock = await holdWatchlistWrites(first, key);
        await Promise.all([panel.getByRole('button', { name: '移出待看 · Merge 0', exact: true }).click(), add(second, 3)]);
        assert.deepEqual(await saved(first), ['merge-0', 'merge-1', 'merge-2'], 'dialog removal shares the card lock');
        await seed([4]);
        await panel.getByRole('link', { name: 'Merge 4' }).waitFor();
        const search = panel.getByRole('searchbox');
        await search.fill('Merge');
        await unlock();
        await panel.getByRole('link', { name: 'Merge 3' }).waitFor();
        await panel.getByRole('link', { name: 'Merge 0' }).waitFor({ state: 'detached' });
        const expected = ['merge-1', 'merge-2', 'merge-3', 'merge-4'];
        assert.deepEqual(await saved(first), expected, 'a re-rendered row still removes only the originally selected film');
        assert.equal(await search.evaluate(input => input === document.activeElement), true, 'a delayed removal must not steal focus');
        const fresh = await context.newPage();
        await fresh.goto(`${base}/media`);
        assert.deepEqual(await saved(fresh), expected);
      } finally { collectionShelf = null; await context.close(); }
    });
    await run('media watchlist drops queued edits from retired dialogs and account sessions', async () => {
      const owner = 'account:watch-session', key = `fanhao.media.watchlist.v1:${owner}`;
      const film = { ...listItem('session'), type: 'movie', mediaKind: 'movie', title: 'Session Film', coverUrl: '' };
      collectionShelf = () => ({ mode: 'media', items: [film], total: 1, facets: {} });
      const page = await newPage({ real: true, route: '/media', accountOwner: owner, waitReady: false });
      try {
        const trigger = page.getByRole('button', { name: '待看清单', exact: true });
        const panel = page.getByRole('dialog', { name: '本机待看清单' });
        const toggle = page.locator('.gallery-watch-toggle');
        const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).map(item => item.id), key);
        const releaseAdd = await holdWatchlistWrites(page, key);
        await toggle.click();
        await trigger.click();
        assert.equal(await panel.getByRole('link').count(), 0);
        await releaseAdd();
        await panel.getByRole('link', { name: film.title }).waitFor();
        const releaseRemoval = await holdWatchlistWrites(page, key);
        await panel.getByRole('button', { name: `移出待看 · ${film.title}` }).click();
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
        await trigger.click();
        await releaseRemoval();
        assert.deepEqual(await saved(), ['session'], 'a closed dialog cannot remove a film from the reopened list');
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
        const releaseSession = await holdWatchlistWrites(page, key);
        await toggle.click();
        await page.evaluate(async owner => {
          const { publishWebAccountChange } = await import('/platform/accounts/session-context.js');
          publishWebAccountChange('account:watch-away');
          publishWebAccountChange(owner);
        }, owner);
        await releaseSession();
        assert.deepEqual(await saved(), ['session'], 'returning to the same owner must not revive an old session action');
      } finally { collectionShelf = null; await page.close(); }
    });
    await run('media watchlist reports denied locks and stays synchronous when Web Locks are absent', async () => {
      const owner = 'account:watch-unlocked', key = `fanhao.media.watchlist.v1:${owner}`;
      const film = { ...listItem('unlocked'), type: 'movie', mediaKind: 'movie', title: 'Unlocked Film', coverUrl: '' };
      collectionShelf = () => ({ mode: 'media', items: [film], total: 1, facets: {} });
      const page = await newPage({ real: true, route: '/media', accountOwner: owner, waitReady: false });
      try {
        const toggle = page.locator('.gallery-watch-toggle');
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'locks', { configurable: true, value: {
            request: () => Promise.reject(new DOMException('Fixture denied', 'SecurityError'))
          } });
        });
        await toggle.click();
        await page.getByText('待看清单保存失败，请检查浏览器存储。', { exact: true }).waitFor();
        assert.equal(await page.evaluate(key => localStorage.getItem(key), key), null, 'denial must not retry outside the lock');
        const added = await toggle.evaluate((button, key) => {
          Object.defineProperty(navigator, 'locks', { value: undefined });
          button.click();
          return [button.getAttribute('aria-pressed'), JSON.parse(localStorage.getItem(key)).map(item => item.id)];
        }, key);
        assert.deepEqual(added, ['true', ['unlocked']]);
        await page.getByRole('button', { name: '待看清单', exact: true }).click();
        const removed = await page.getByRole('button', { name: `移出待看 · ${film.title}` }).evaluate((button, key) => {
          button.click();
          return JSON.parse(localStorage.getItem(key));
        }, key);
        assert.deepEqual(removed, []);
      } finally { collectionShelf = null; await page.close(); }
    });
    await run('media watchlist saves movies and whole series from the catalog at 320px', async () => {
      const movie = { ...listItem('Movie'), type: 'movie', mediaKind: 'movie', title: 'Synthetic Film' };
      const seriesKey = 'fixture-series', title = 'Synthetic Series';
      const series = { ...listItem('Series'), type: 'tvSeriesWork', mediaKind: 'tv', title, seriesName: title, seriesKey };
      const episode = { ...listItem('Episode'), type: 'movie', mediaKind: 'tv', title: 'S01E01', seriesKey };
      collectionShelf = url => {
        const items = url.searchParams.get('seriesKey') === seriesKey ? [episode] : [movie, series];
        return { mode: 'media', items, total: items.length, facets: {} };
      };
      const page = await newPage({ real: true, route: '/media?sort=title', accountOwner: 'account:watch-fixture', waitReady: false });
      try {
        await page.setViewportSize({ width: 320, height: 760 });
        const trigger = page.getByRole('button', { name: '待看清单', exact: true });
        const panel = page.getByRole('dialog', { name: '本机待看清单' });
        const movies = page.locator('.gallery-watch-card').filter({ hasText: movie.title });
        const seriesCard = page.locator('.gallery-watch-card').filter({ hasText: title });
        const before = page.url(), writes = apiMethods.filter(item => item.method !== 'GET').length;
        await page.evaluate(() => {
          window.__watchWrite = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('fanhao.media.watchlist.v1:')) throw new DOMException('Fixture quota', 'QuotaExceededError');
            return __watchWrite.call(this, key, value);
          };
        });
        await movies.getByRole('button', { name: `加入待看 · ${movie.title}` }).click();
        await page.getByText('待看清单保存失败，请检查浏览器存储。', { exact: true }).waitFor();
        assert.equal(await movies.getByRole('button', { name: `加入待看 · ${movie.title}` }).getAttribute('aria-pressed'), 'false');
        await page.evaluate(() => { Storage.prototype.setItem = __watchWrite; });
        await movies.getByRole('button', { name: `加入待看 · ${movie.title}` }).click();
        await seriesCard.getByRole('button', { name: `加入待看 · ${title}` }).click();
        assert.equal(page.url(), before);
        assert.equal(await movies.getByRole('button', { name: `已加入待看 · ${movie.title}` }).getAttribute('aria-pressed'), 'true');
        await seriesCard.getByRole('button', { name: `已加入待看 · ${title}` }).waitFor();
        await page.reload();
        await movies.getByRole('button', { name: `已加入待看 · ${movie.title}` }).waitFor();
        await trigger.press('Enter');
        assert.equal(await panel.evaluate(node => node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth), true);
        const filmLink = panel.getByRole('link', { name: movie.title });
        const player = new URL(await filmLink.getAttribute('href'), base);
        assert.equal(player.pathname, '/player.html');
        assert.equal(player.searchParams.get('mediaId'), 'Movie');
        assert.equal(player.searchParams.get('returnTo'), '/media?sort=title');
        await panel.getByRole('button', { name: `移出待看 · ${movie.title}` }).press('Enter');
        await filmLink.waitFor({ state: 'detached' });
        assert.equal(await filmLink.count(), 0);
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
        assert.equal(await trigger.evaluate(node => document.activeElement === node), true);
        assert.equal(await movies.getByRole('button', { name: `加入待看 · ${movie.title}` }).getAttribute('aria-pressed'), 'false');
        await trigger.click();
        const savedSeries = panel.getByRole('link', { name: title });
        const target = new URL(await savedSeries.getAttribute('href'), base);
        assert.equal(target.searchParams.get('kind'), 'tv');
        assert.equal(target.searchParams.get('seriesKey'), seriesKey);
        await savedSeries.click();
        await page.getByText('选集播放', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: `已加入待看 · ${title}` }).count(), 1);
        assert.equal(apiMethods.filter(item => item.method !== 'GET').length, writes, 'watchlist membership belongs to this browser');
      } finally { collectionShelf = null; await page.close(); }
    });
    await run('media watchlist writes only changed controls on a large catalog', async () => {
      const owner = 'account:watch-extended', storageKey = `fanhao.media.watchlist.v1:${owner}`;
      const movies = Array.from({ length: 960 }, (_, index) => ({
        ...listItem(`watch-film-${index}`), type: 'movie', mediaKind: 'movie', title: `Film ${index}`, coverUrl: ''
      }));
      collectionShelf = url => {
        const offset = Number(url.searchParams.get('offset') || 0), limit = Number(url.searchParams.get('limit') || 80);
        const items = movies.slice(offset, offset + limit);
        return { mode: 'media', items, total: movies.length, offset, limit, nextOffset: offset + items.length, facets: {} };
      };
      const page = await newPage({ real: true, route: '/media?sort=title', observer: false, waitReady: false, accountOwner: owner });
      const buttons = page.locator('.gallery-watch-toggle');
      try {
        await buttons.first().waitFor();
        let mounted = await buttons.count();
        while (mounted < movies.length) {
          await page.locator('.gallery-more').click();
          await page.waitForFunction(count => document.querySelectorAll('.gallery-watch-toggle').length > count, mounted);
          mounted = await buttons.count();
        }
        const reads = countRequests(url => url.pathname.startsWith('/api/'));
        const result = await buttons.evaluateAll(async (controls, key) => {
          const [first, external, third] = controls;
          const pending = [];
          const observer = new MutationObserver(records => pending.push(...records));
          observer.observe(document.querySelector('#workGrid'), { childList: true, attributes: true, subtree: true,
            attributeFilter: ['aria-label', 'aria-pressed'] });
          const state = button => [button.getAttribute('aria-pressed'), button.textContent, button.getAttribute('aria-label')];
          const change = async button => {
            button.click();
            await navigator.locks.request(key, () => {});
            return [...pending.splice(0), ...observer.takeRecords()].filter(record => record.target.classList.contains('gallery-watch-toggle'));
          };
          const toggles = [];
          first.focus();
          try {
            for (let index = 0; index < 5; index++) {
              const changes = await change(first);
              toggles.push({ writes: changes.length, targetOnly: changes.every(record => record.target === first), state: state(first) });
            }
            const externalId = JSON.parse(external.dataset.mediaWatchKey)[1];
            localStorage.setItem(key, JSON.stringify([{ kind: 'movie', id: externalId, title: external.dataset.mediaWatchTitle }]));
            const reconciled = await change(third);
            return { toggles, focused: document.activeElement === first, reconciled: reconciled.length,
              changed: [...new Set(reconciled.map(record => record.target.dataset.mediaWatchTitle))],
              states: [first, external, third].map(state), storage: JSON.parse(localStorage.getItem(key)).map(item => item.id) };
          } finally { observer.disconnect(); }
        }, storageKey);
        for (const [index, toggle] of result.toggles.entries()) {
          const selected = index % 2 === 0, caption = selected ? '已加入待看' : '加入待看';
          assert.equal(toggle.writes, 3, 'one watchlist toggle must update only the changed button');
          assert.equal(toggle.targetOnly, true);
          assert.deepEqual(toggle.state, [String(selected), caption, `${caption} · Film 0`]);
        }
        assert.equal(result.focused, true);
        assert.equal(result.reconciled, 9);
        assert.deepEqual(result.changed, ['Film 0', 'Film 1', 'Film 2']);
        assert.deepEqual(result.states.map(([pressed]) => pressed), ['false', 'true', 'true']);
        assert.deepEqual(result.storage, ['watch-film-1', 'watch-film-2']);
        assert.equal(countRequests(url => url.pathname.startsWith('/api/')), reads);
      } finally { collectionShelf = null; await page.close(); }
    });
    await run('media watchlist keeps keyboard removal on the same film across tab and page changes', async () => {
      const owner = 'account:watch-focus', key = `fanhao.media.watchlist.v1:${owner}`;
      const films = Array.from({ length: 21 }, (_, index) => ({
        ...listItem(`watch-focus-${index}`), type: 'movie', mediaKind: 'movie', title: `Watch ${index}`, coverUrl: ''
      }));
      collectionShelf = () => ({ mode: 'media', items: films, total: films.length, facets: {} });
      const context = await browser.newContext({ extraHTTPHeaders: { 'X-Fixture-Owner': owner } });
      try {
        const [first, second] = await Promise.all([context.newPage(), context.newPage()]);
        for (const page of [first, second]) page.on('pageerror', error => faults.push(error.message));
        await Promise.all([first, second].map(page => page.goto(`${base}/media`)));
        await first.evaluate(({ key, items }) => localStorage.setItem(key, JSON.stringify(items)), {
          key, items: films.slice(0, 20).map(({ id, title }) => ({ kind: 'movie', id, title }))
        });
        await first.getByRole('button', { name: '待看清单', exact: true }).click();
        const panel = first.getByRole('dialog', { name: '本机待看清单' });
        const search = panel.getByRole('searchbox');
        const remove = panel.getByRole('button', { name: '移出待看 · Watch 0', exact: true });
        const saved = () => first.evaluate(key => JSON.parse(localStorage.getItem(key)).map(item => item.id), key);
        await remove.focus();
        await second.getByRole('button', { name: '加入待看 · Watch 20', exact: true }).click();
        await panel.getByText('21 部待看', { exact: true }).waitFor();
        await first.keyboard.press('Enter'); await tick(first);
        assert.deepEqual(await saved(), films.map(film => film.id), 'a row moving off the page must not redirect Enter to another removal');
        assert.equal(await search.evaluate(input => input === document.activeElement), true);

        await panel.getByRole('button', { name: '下一页' }).click();
        await remove.focus();
        await second.getByRole('button', { name: '已加入待看 · Watch 20', exact: true }).click();
        await panel.getByText('20 部待看', { exact: true }).waitFor();
        assert.equal(await remove.evaluate(button => {
          const row = button.getBoundingClientRect(), list = button.closest('ul').getBoundingClientRect();
          return button === document.activeElement && row.top >= list.top && row.bottom <= list.bottom;
        }), true, 'the same action stays focused and visible when the last page disappears');
        await second.getByRole('button', { name: '已加入待看 · Watch 0', exact: true }).click();
        await panel.getByText('19 部待看', { exact: true }).waitFor();
        await first.keyboard.press('Enter'); await tick(first);
        assert.deepEqual(await saved(), films.slice(1, 20).map(film => film.id), 'an external removal must not arm its neighbor');
        assert.equal(await search.evaluate(input => input === document.activeElement), true);
      } finally { collectionShelf = null; await context.close(); }
    });
    await run('media watchlist reconciles controls and the open list across real browser tabs', async () => {
      const films = ['First Film', 'Second Film', 'Third Film'].map((title, index) => ({
        ...listItem(`watch-tab-film-${index}`), type: 'movie', mediaKind: 'movie', title, coverUrl: ''
      }));
      collectionShelf = () => ({ mode: 'media', items: films, total: films.length, facets: {} });
      const context = await browser.newContext({ extraHTTPHeaders: { 'X-Fixture-Owner': 'account:watch-tabs' } });
      try {
        const [first, second] = await Promise.all([context.newPage(), context.newPage()]);
        for (const page of [first, second]) page.on('pageerror', error => faults.push(error.message));
        await Promise.all([first, second].map(page => page.goto(`${base}/media`)));
        const button = (page, index) => page.locator('.gallery-watch-card').filter({ hasText: films[index].title }).locator('.gallery-watch-toggle');
        const panel = first.getByRole('dialog', { name: '本机待看清单' });
        await button(first, 0).click();
        await button(first, 1).click();
        await first.getByRole('button', { name: '待看清单', exact: true }).click();
        const search = panel.getByRole('searchbox');
        const firstLink = panel.getByRole('link', { name: films[0].title });
        await search.fill('film');
        await firstLink.focus();
        const otherAccountKey = 'fanhao.media.watchlist.v1:account:watch-tabs-other';
        await firstLink.evaluate((link, key) => {
          window.__watchFocusedLink = link;
          window.addEventListener('storage', event => { if (event.key === key) window.__watchOtherAccountChange = true; });
        }, otherAccountKey);
        await second.evaluate(key => localStorage.setItem(key, '[]'), otherAccountKey);
        await first.waitForFunction(() => window.__watchOtherAccountChange);
        assert.equal(await firstLink.evaluate(link => link === window.__watchFocusedLink), true, 'updates for a different account must leave this list alone');

        await button(second, 2).click();
        await panel.getByRole('link', { name: films[2].title }).waitFor({ timeout: 3000 });
        assert.equal(await button(first, 2).getAttribute('aria-pressed'), 'true');
        assert.equal(await firstLink.evaluate(link => link === document.activeElement), true);
        assert.equal(await search.inputValue(), 'film');

        await button(second, 0).click();
        await firstLink.waitFor({ state: 'detached', timeout: 3000 });
        assert.equal(await button(first, 0).getAttribute('aria-pressed'), 'false');
        assert.equal(await search.evaluate(input => input === document.activeElement), true, 'an external removal must not redirect a focused link');
        assert.equal(await search.inputValue(), 'film');
        await first.keyboard.press('Enter'); await tick(first);
        assert.equal(first.url(), `${base}/media`);
        assert.equal(await panel.isVisible(), true);
      } finally { collectionShelf = null; await context.close(); }
    });
    await run('media watchlist honors the displayed action while a cross-tab update is queued', async () => {
      const owner = 'account:watch-tabs-race';
      const item = { ...listItem('race-film'), type: 'movie', mediaKind: 'movie', title: 'Queued Film', coverUrl: '' };
      collectionShelf = () => ({ mode: 'media', items: [item], total: 1, facets: {} });
      const context = await browser.newContext({ extraHTTPHeaders: { 'X-Fixture-Owner': owner } });
      try {
        const [first, second] = await Promise.all([context.newPage(), context.newPage()]);
        for (const page of [first, second]) page.on('pageerror', error => faults.push(error.message));
        await first.addInitScript(key => {
          window.__watchStorageEvents = 0;
          window.addEventListener('storage', event => {
            if (event.key !== key) return;
            window.__watchStorageEvents++;
            event.stopImmediatePropagation();
          }, { capture: true });
        }, `fanhao.media.watchlist.v1:${owner}`);
        await Promise.all([first, second].map(page => page.goto(`${base}/media`)));
        const firstToggle = first.locator('.gallery-watch-toggle'), secondToggle = second.locator('.gallery-watch-toggle');
        await firstToggle.waitFor();
        await secondToggle.click();
        await first.waitForFunction(() => window.__watchStorageEvents === 1);
        assert.equal(await firstToggle.getAttribute('aria-pressed'), 'false');
        await firstToggle.click();
        await first.locator('.gallery-watch-toggle[aria-pressed="true"]').waitFor();
        assert.equal(await firstToggle.getAttribute('aria-pressed'), 'true', 'the displayed add action must keep the film saved');

        await secondToggle.click();
        await first.waitForFunction(() => window.__watchStorageEvents === 2);
        assert.equal(await firstToggle.getAttribute('aria-pressed'), 'true');
        await firstToggle.click();
        await first.locator('.gallery-watch-toggle[aria-pressed="false"]').waitFor();
        assert.equal(await firstToggle.getAttribute('aria-pressed'), 'false', 'the displayed remove action must keep the film removed');
      } finally { collectionShelf = null; await context.close(); }
    });
    await run('media watchlist searches the full saved list and keeps accounts isolated', async () => {
      const owner = 'account:watch-list-a', key = `fanhao.media.watchlist.v1:${owner}`;
      const page = await newPage({ real: true, route: '/media', accountOwner: owner, waitReady: false });
      const trigger = page.getByRole('button', { name: '待看清单', exact: true });
      const panel = page.getByRole('dialog', { name: '本机待看清单' });
      try {
        await page.locator('.gallery-movie-list-item').first().waitFor();
        await page.evaluate(key => localStorage.setItem(key, JSON.stringify([
          { kind: 'anime', title: '目标动漫', seriesName: '目标动漫', seriesKey: 'anime-key', category: '合成' },
          ...Array.from({ length: 44 }, (_, index) => ({ kind: 'movie', id: `film-${index}`, title: `Ｆｉｌｍ ${index}` }))
        ])), key);
        await trigger.click();
        assert.equal(await panel.locator('li').count(), 20);
        await panel.getByRole('button', { name: '下一页' }).click();
        assert.equal(await panel.locator('li').count(), 20);
        const search = panel.getByRole('searchbox');
        await search.evaluate(input => {
          input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
          input.value = 'film 0';
          input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
        });
        assert.equal(await panel.locator('li').count(), 20);
        await search.evaluate(input => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
        assert.deepEqual(await panel.getByRole('link').allTextContents(), ['Ｆｉｌｍ 0']);
        await search.fill('');
        await panel.getByRole('combobox').selectOption('anime');
        assert.deepEqual(await panel.getByRole('link').allTextContents(), ['目标动漫']);
        await page.setExtraHTTPHeaders({ 'X-Fixture-Owner': 'account:watch-list-b' });
        await page.reload();
        await page.locator('.gallery-movie-list-item').first().waitFor();
        await trigger.click();
        await panel.getByText('在影视卡片上选择「加入待看」。', { exact: true }).waitFor();
        assert.equal(await panel.getByRole('link').count(), 0);
        assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).length, key), 45);
      } finally { await page.close(); }
    });
    await run('TV revised order retains the real shelf and focuses the updated watchlist control', async () => {
      const entries = Array.from({ length: 160 }, (_, index) => ({
        ...listItem(`series-${index}`), type: 'tvSeriesWork', mediaKind: 'tv', title: `Series ${index}`,
        seriesName: `Series ${index}`, seriesKey: `series-${index}`, episodeCount: 1, coverUrl: ''
      }));
      let ordered = entries, revision = 'tv-before';
      collectionShelf = url => {
        const offset = Number(url.searchParams.get('offset') || 0), limit = Number(url.searchParams.get('limit') || 80);
        const items = ordered.slice(offset, offset + limit);
        return { mode: 'tv', items, total: ordered.length, offset, limit, nextOffset: offset + items.length, listRevision: revision, facets: {} };
      };
      const page = await newPage({ real: true, route: '/tv?sort=rating', accountOwner: 'account:tv-revision', observer: false, waitReady: false });
      let next, prefix;
      try {
        const grid = page.locator('.gallery-tv-series-grid'), cards = grid.locator('.gallery-tv-series-card');
        const more = page.locator('.gallery-more');
        const previous = grid.getByRole('button', { name: '加入待看 · Series 7', exact: true });
        await previous.click();
        const saved = grid.getByRole('button', { name: '已加入待看 · Series 7', exact: true });
        await saved.evaluate(control => {
          control.focus();
          window.__tvWatchOld = control;
          window.__tvBefore = [...control.closest('.gallery-tv-series-grid').children];
        });
        const revised = { ...entries[7], tvSeries: { title: 'Revised series', rating: 0.1 } };
        ordered = [...entries.slice(0, 7), ...entries.slice(8), revised];
        revision = 'tv-after';
        const reads = url => url.pathname === '/api/image-library/items';
        next = hold(url => reads(url) && url.searchParams.get('offset') === '80');
        prefix = hold(url => reads(url) && url.searchParams.get('offset') === '0');
        await more.evaluate(button => button.click()); await requested(next);
        assert.equal(await more.isDisabled(), true);
        await settle(page, next); await requested(prefix);
        assert.equal(await saved.evaluate(node => node === document.activeElement && window.__tvBefore.every(row => row.isConnected)), true);
        await settle(page, prefix);
        const updated = grid.getByRole('button', { name: '已加入待看 · Revised series', exact: true });
        await updated.waitFor();
        assert.equal(await updated.evaluate(control => control === document.activeElement && !window.__tvWatchOld.isConnected &&
          window.__tvBefore.filter(row => row.isConnected).length === 79), true);
        assert.deepEqual(await cards.locator('strong').allTextContents(), ordered.map(item => item.tvSeries?.title || item.title));
        await updated.press('Enter');
        assert.equal(await grid.getByRole('button', { name: '加入待看 · Revised series', exact: true }).getAttribute('aria-pressed'), 'false');
      } finally { releaseSummaryGates(...[next, prefix].filter(Boolean)); collectionShelf = null; await page.close(); }
    });
    await run('media catalogues omit continue watching and do not request account history', async () => {
      const matches = url => url.pathname === '/api/gallery-media/continue-watching';
      const before = countRequests(matches);
      for (const route of ['/media', '/movies', '/tv']) {
        const page = await newPage({ real: true, route, waitReady: false, accountOwner: 'account:resume-fixture' });
        try {
          await page.locator('.gallery-media-controls').waitFor();
          await page.waitForFunction(() => !document.documentElement.classList.contains('app-module-loading'));
          await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
          });
          await tick(page);
          assert.equal(await page.locator('.media-continue').count(), 0);
          assert.equal(countRequests(matches), before);
        } finally { await page.close(); }
      }
    });

    for (const ignoreAbort of [true, false]) await run("media opening recovery releases a stalled detail " + (ignoreAbort ? "ignore-abort" : "normal"), async () => {
      const path = url => url.pathname === "/api/gallery-media/W";
      const stale = hold(path, "Late media error"), fresh = hold(path);
      const page = await newPage({ real: true, route: "/media/W", waitReady: false, ignoreAbort, clock: true });
      try {
        await page.setViewportSize({ width: 320, height: 640 });
        await requested(stale); await page.clock.fastForward(15001);
        const retry = page.getByRole("button", { name: "重试读取媒体", exact: true });
        assert(await retry.isVisible(), "a stalled media detail should offer a read-only retry");
        assert(await retry.evaluate(node => {
          const box = node.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight && node === document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        }));
        assert(await page.evaluate(url => __transport.aborted.includes(url), stale.url));
        const reads = countRequests(path), depth = await page.evaluate(() => history.length);
        await retry.press("Enter"); await requested(fresh);
        await retry.evaluate(node => node.click()); await tick(page);
        assert.equal(await retry.getAttribute("aria-busy"), "true");
        assert.equal(countRequests(path), reads + 1);
        await finishOld(page, stale, ignoreAbort);
        assert.equal(await retry.getAttribute("aria-busy"), "true");
        await settle(page, fresh); await readerTitle(page, "Media W");
        assert.equal(await retry.count(), 0);
        assert.equal(await page.evaluate(() => document.activeElement === document.querySelector(".gallery-reader-back")), true);
        assert.equal(new URL(page.url()).pathname, "/media/W");
        assert.equal(await page.evaluate(() => history.length), depth);
      } finally { releaseSummaryGates(stale, fresh); await page.close(); }
    });
    await run("media opening recovery refuses a different movie before redirecting to the player", async () => {
      const target = url => url.pathname === "/api/gallery-media/Selected";
      const wrong = hold(target, "", { item: { id: "Other", mediaKind: "movie" } });
      const valid = hold(target, "", { item: { id: "Selected", mediaKind: "movie" } });
      const page = await newPage({ real: true, route: "/movies/Selected?sort=title", waitReady: false });
      try {
        await page.route(/\/player\.html\?/, route => route.fulfill({ contentType: "text/html", body: "<title>Synthetic player</title>" }));
        await requested(wrong); wrong.release();
        await page.waitForFunction(() => location.pathname === "/player.html" || document.querySelector('.gallery-shell [role="alert"]'), null, { timeout: 5000 });
        assert.equal(new URL(page.url()).pathname, "/movies/Selected", "the wrong movie must never open its player");
        await page.getByRole("button", { name: "重试读取媒体" }).press("Enter"); await requested(valid); valid.release();
        await page.waitForURL(url => url.pathname === "/player.html");
        const params = new URL(page.url()).searchParams;
        assert.equal(params.get("mediaId"), "Selected"); assert.equal(params.get("returnTo"), "/movies?sort=title");
      } finally { releaseSummaryGates(wrong, valid); await page.close(); }
    });
    await run("media opening recovery releases an obsolete retry on navigation", async () => {
      const target = url => url.pathname === "/api/gallery-media/W";
      const failed = hold(target, "Synthetic media failure"), pending = hold(target);
      const page = await newPage({ real: true, route: "/media/W", waitReady: false });
      try {
        await requested(failed); await settle(page, failed);
        const retry = page.getByRole("button", { name: "重试读取媒体" });
        assert(await retry.isVisible(), "failed details must expose a retry");
        const retired = await retry.elementHandle();
        await retry.press("Enter"); await requested(pending);
        await navigateRoute(page, "/photo/set/B"); await readerTitle(page, "Album B");
        const before = countRequests(target);
        await retired.evaluate(node => node.click()); await settle(page, pending);
        assert.equal(countRequests(target), before);
        assert.equal(await retry.count(), 0); assert.equal(new URL(page.url()).pathname, "/photo/set/B");
        assert.equal(await page.locator(".gallery-reader-title strong").textContent(), "Album B");
      } finally { releaseSummaryGates(failed, pending); await page.close(); }
    });

    for (const { mode, kind, id, path: expectedPath, filters } of [
      { mode: 'movies', kind: 'movie', id: 'direct-movie', path: '/movies', filters: { category: '合成电影区', sort: 'title' } },
      { mode: 'tv', kind: 'tv', id: 'direct-episode', path: '/tv', filters: { category: '合成剧区', series: '合成系列', seriesKey: 'direct-series', episode: 'S02E04', sort: 'title' } },
      { mode: 'media', kind: 'anime', id: 'direct-search', path: '/media/search', filters: { q: '合成查询' } }
    ]) await run(`media direct player return keeps its ${mode} list conditions`, async () => {
      const media = hold(url => url.pathname === `/api/gallery-media/${id}`, '', { item: { id, mediaKind: kind } });
      const page = await newPage({ real: true, route: `/${mode}/${id}?${new URLSearchParams(filters)}`, waitReady: false });
      try {
        await page.route(/\/player\.html\?/, route => route.fulfill({ contentType: 'text/html', body: '<title>Synthetic player</title>' }));
        await requested(media);
        media.release();
        await page.waitForURL(url => url.pathname === '/player.html' && url.searchParams.get('mediaId') === id);
        const returnPath = new URL(new URL(page.url()).searchParams.get('returnTo'), base);
        assert.equal(returnPath.pathname, expectedPath, 'the player must return to a list route, not the media detail entry');
        assert.deepEqual(Object.fromEntries(returnPath.searchParams), filters, 'direct playback must retain the originating list conditions');
      } finally { releaseSummaryGates(media); await page.close(); }
    });

    await run('media episode card opens the player with the series and its directory position', async () => {
      const seriesKey = 'fixture-series';
      const episodes = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('seriesKey') === seriesKey, '', {
        mode: 'tv', seriesKey, total: 2, offset: 0, facets: {}, items: [1, 2].map(number => ({
          ...listItem(`episode-${number}`), title: `S01E0${number}`, type: 'movie', mediaKind: 'tv', seriesKey
        }))
      });
      const page = await newPage({ real: true, route: `/tv?seriesKey=${seriesKey}`, waitReady: false });
      try {
        await page.route(/\/player\.html\?/, route => route.fulfill({ contentType: 'text/html', body: '<title>Synthetic player</title>' }));
        await requested(episodes); await settle(page, episodes);
        const card = page.locator('.gallery-episode-card').nth(1);
        await card.waitFor();
        const source = new URL(page.url());
        await card.click();
        await page.waitForURL(url => url.pathname === '/player.html' && url.searchParams.get('mediaId') === 'episode-2');
        const params = new URL(page.url()).searchParams;
        assert.equal(params.get('episodePosition'), '2');
        assert.equal(params.get('returnTo'), source.pathname + source.search);
      } finally { releaseSummaryGates(episodes); await page.close(); }
    });
    await run('media episode search reads the whole series and returns from the exact matching file', async () => {
      const seriesKey = 'two-season-fixture', query = 'S02E79', title = '合成多季剧集', category = '合成剧区';
      const episodes = Array.from({ length: 180 }, (_, index) => {
        const season = index < 90 ? '01' : '02', number = String(index % 90 + 1).padStart(2, '0');
        return { ...listItem(`episode-${index + 1}`), type: 'movie', mediaKind: 'tv', seriesKey, title: `S${season}E${number}`, category, seriesName: title };
      });
      const source = `/media?${new URLSearchParams({ kind: 'tv', category, series: title, seriesKey })}`;
      const matches = url => url.pathname === '/api/image-library/items' && url.searchParams.get('seriesKey') === seriesKey;
      const result = (offset, limit, q) => {
        const found = episodes.filter(item => !q || item.title.includes(q));
        return { mode: 'media', seriesKey, total: found.length, offset, facets: {}, query: q || '', items: found.slice(offset, offset + limit) };
      };
      collectionShelf = url => result(Number(url.searchParams.get('offset')), Number(url.searchParams.get('limit')), url.searchParams.get('q'));
      const pending = hold(url => matches(url) && url.searchParams.get('q') === query, '', result(0, 80, query));
      const page = await newPage({ real: true, route: source, waitReady: false });
      try {
        await page.setViewportSize({ width: 320, height: 760 });
        await page.route(/\/player\.html\?/, route => route.fulfill({ contentType: 'text/html', body: '<title>Synthetic player</title>' }));
        const filter = page.getByRole('searchbox', { name: '搜索本剧分集' });
        const cards = page.locator('.gallery-episode-card');
        await cards.first().waitFor();
        assert.equal(await cards.count(), 80);
        assert.match(await cards.first().getAttribute('aria-label'), /第 01 季 · 第 01 集/);
        assert.equal(await page.getByText('第 02 季 · 第 79 集', { exact: true }).count(), 0);
        await filter.evaluate((input, query) => {
          input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
          input.value = query;
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
          input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
          input.form.requestSubmit();
        }, query);
        assert.equal(pending.used, false, 'IME confirmation must not submit the episode filter');
        await filter.press('Enter'); await requested(pending);
        const request = new URL(pending.url, base).searchParams;
        assert.equal(request.get('offset'), '0');
        assert.equal(request.get('category'), category);
        assert.equal(request.get('kind'), 'tv');
        assert.equal(request.get('sort'), 'title');
        await page.waitForURL(url => url.pathname === '/media' && url.searchParams.get('episode') === query);
        await filter.evaluate(input => { window.__episodeFilter = input; });
        await filter.fill('未提交的新输入');
        await settle(page, pending);
        assert.equal(await filter.inputValue(), '未提交的新输入');
        assert.equal(await filter.evaluate(input => input === __episodeFilter && document.activeElement === input), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.getByText('匹配 1 集', { exact: true }).waitFor();
        await page.getByRole('button', { name: /播放.*第 02 季 · 第 79 集/ }).click();
        await page.waitForURL(url => url.pathname === '/player.html' && url.searchParams.get('mediaId') === 'episode-169');
        const playback = new URL(page.url());
        assert.equal(playback.searchParams.has('episodePosition'), false, 'a filtered rank is not a catalogue position');
        assert.equal(new URL(playback.searchParams.get('returnTo'), base).searchParams.get('episode'), query);
        await page.goBack();
        await page.getByText('匹配 1 集', { exact: true }).waitFor();
        assert.equal(await filter.inputValue(), query);
        await page.reload();
        await page.getByText('匹配 1 集', { exact: true }).waitFor();
        assert.equal(await filter.inputValue(), query);
        await filter.fill('S02'); await filter.press('Enter');
        await page.getByText('匹配 90 集', { exact: true }).waitFor();
        assert.equal(await cards.count(), 80);
        const append = page.waitForRequest(request => {
          const url = new URL(request.url());
          return matches(url) && url.searchParams.get('q') === 'S02' && url.searchParams.get('offset') === '80';
        });
        await page.getByRole('button', { name: /^显示更多/ }).click();
        await append;
        await page.getByRole('button', { name: /播放.*第 02 季 · 第 90 集/ }).waitFor();
        assert.equal(await cards.count(), 90);
      } finally { collectionShelf = null; releaseSummaryGates(pending); await page.close(); }
    });
    await run("media episode append retains a large mounted shelf through read failure and retry", async () => {
      const seriesKey = "large-series-append";
      const episodes = Array.from({ length: 1120 }, (_, index) => ({
        ...listItem("ep-" + index), type: "movie", mediaKind: "tv", seriesKey, title: "第 " + (index + 1) + " 集",
        seriesName: "Synthetic series", ...(index >= 1040 ? { tvSeries: { title: "Updated series", episodeCount: 1200 } } : {})
      }));
      const tail = url => url.pathname === "/api/image-library/items" && url.searchParams.get("seriesKey") === seriesKey
        && url.searchParams.get("offset") === "960";
      collectionShelf = (url) => {
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        return { seriesKey, mode: "tv", total: episodes.length, limit, offset, facets: {}, items: episodes.slice(offset, offset + limit) };
      };
      const failure = hold(tail, "合成剧集续页失败");
      const retry = hold(tail);
      const overview = hold(url => url.pathname === "/api/image-library/summary", "", { totals: {
        photoSets: 14, manga: 3, western: 5, movies: 4, tv: 8, anime: 2
      }, facets: {} });
      const page = await newPage({ real: true, route: "/tv?seriesKey=" + seriesKey, waitReady: false });
      try {
        const more = page.locator(".gallery-more");
        const cards = page.locator(".gallery-episode-card");
        const waitForRows = (count) => page.waitForFunction((expected) =>
          document.querySelectorAll(".gallery-episode-card").length === expected, count);
        const append = () => more.evaluate((button) => button.click());
        for (let count = 80; count < 960; count += 80) {
          await waitForRows(count);
          await append();
        }
        await waitForRows(960);
        await cards.nth(200).focus();
        await page.evaluate(() => {
          const cards = [...document.querySelectorAll(".gallery-episode-card")];
          const images = cards.slice(0, 20).map(card => card.querySelector("img"));
          const more = document.querySelector(".gallery-more"), active = document.activeElement;
          const hero = document.querySelector(".gallery-series-hero");
          const stats = [...document.querySelectorAll("#statsRow .stat")];
          const make = Document.prototype.createElement;
          let created = 0;
          Document.prototype.createElement = function (...args) { created++; return make.apply(this, args); };
          window.readEpisodeAppend = (finish = false) => {
            if (finish) Document.prototype.createElement = make;
            return { created, visible: document.querySelectorAll(".gallery-episode-card").length,
              retained: cards.filter(card => card.isConnected).length, images: images.filter(image => image?.isConnected).length,
              more: more.isConnected, hero: hero.isConnected, focused: document.activeElement === active,
              stats: stats.filter(stat => stat.isConnected).length };
          };
        });
        const retained = { visible: 960, retained: 960, images: 20, more: true, hero: true, focused: true, stats: 4 };
        await append();
        await requested(failure);
        await requested(overview);
        await settle(page, overview);
        const pending = await page.evaluate(() => readEpisodeAppend());
        assert.deepEqual(pending, { created: 0, ...retained });
        assert.deepEqual(await page.locator("#statsRow .stat strong").allTextContents(), ["14", "3", "5", "14"]);
        assert(await more.isDisabled());
        await settle(page, failure);
        assert.match(await more.textContent(), /^重试 · 显示更多/);
        assert.deepEqual(await page.evaluate(() => readEpisodeAppend()), { created: 0, ...retained });
        await append();
        await requested(retry);
        assert.equal(retry.url, failure.url, "retry must keep the exact failed episode pagination range");
        await settle(page, retry);
        await waitForRows(1040);
        const done = await page.evaluate(() => readEpisodeAppend(true));
        console.log("GALLERY_EPISODE_APPEND_MEASUREMENT " + JSON.stringify({ pending, done }));
        const { created, ...preserved } = done;
        assert.deepEqual(preserved, { ...retained, visible: 1040 });
        assert(created < 700, "an 80-episode page must create only the new episode cards");
        assert.equal(await page.locator(".gallery-series-stats strong").textContent(), "1,040");

        const input = page.getByRole("searchbox", { name: "搜索本剧分集" });
        await input.fill("未提交的分集筛选");
        await input.evaluate(element => { window.oldEpisodeFilter = element; });
        await append();
        await waitForRows(1120);
        assert.equal(await more.count(), 0);
        assert.equal(await page.locator(".gallery-series-hero h1").textContent(), "Updated series");
        assert.equal(await page.locator(".gallery-series-stats strong").textContent(), "1,200");
        assert.equal(await input.inputValue(), "未提交的分集筛选");
        assert.equal(await input.evaluate(element => element === oldEpisodeFilter && document.activeElement === element), true);
      } finally { collectionShelf = null; releaseSummaryGates(failure, retry, overview); await page.close(); }
    });

    await run("media episode append rebuilds a reordered revision while retaining the search draft", async () => {
      const seriesKey = "reordered-episode-append";
      const episodes = Array.from({ length: 160 }, (_, index) => ({
        ...listItem("ep-" + index), type: "movie", mediaKind: "tv", seriesKey, title: "第 " + (index + 1) + " 集"
      }));
      const offsets = [];
      let latest = false;
      collectionShelf = (url) => {
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        offsets.push(offset);
        if (offset === 80) latest = true;
        const ordered = latest ? episodes.toReversed() : episodes;
        return { seriesKey, mode: "tv", total: ordered.length, listRevision: latest ? "b" : "a",
          offset, limit, facets: {}, items: ordered.slice(offset, offset + limit) };
      };
      const page = await newPage({ real: true, route: "/tv?seriesKey=" + seriesKey, waitReady: false });
      try {
        await page.locator(".gallery-episode-card").first().waitFor();
        const filter = page.getByRole("searchbox", { name: "搜索本剧分集" });
        await filter.fill("未提交的搜索");
        await filter.evaluate((input) => {
          window.episodeFilterBeforeRebase = input;
          window.episodeCardBeforeRebase = document.querySelector(".gallery-episode-card");
        });
        await page.locator(".gallery-more").evaluate(button => button.click());
        await page.waitForFunction(() => document.querySelectorAll(".gallery-episode-card").length === 160);
        assert.deepEqual(offsets.slice(-2), [80, 0]);
        assert.match(await page.locator(".gallery-episode-card").first().getAttribute("aria-label"), /第 160 集/);
        assert.equal(await page.evaluate(() => episodeCardBeforeRebase.isConnected), false);
        assert.equal(await filter.inputValue(), "未提交的搜索");
        assert.equal(await filter.evaluate(input => input === episodeFilterBeforeRebase && document.activeElement === input), true);
      } finally { collectionShelf = null; await page.close(); }
    });

    await run('media episode search retains the series while retrying and clearing a failed filter', async () => {
      const seriesKey = 'retry-fixture', query = '未收录';
      const isList = url => url.pathname === '/api/image-library/items' && url.searchParams.get('seriesKey') === seriesKey;
      const failure = hold(url => isList(url) && url.searchParams.get('q') === query, '合成分集读取失败');
      collectionShelf = url => {
        const q = url.searchParams.get('q'), items = q ? [] : [{ ...listItem('episode-one'), type: 'movie', mediaKind: 'tv', title: 'S01E01', seriesKey }];
        return { mode: 'tv', seriesKey, total: items.length, facets: {}, items };
      };
      const page = await newPage({ real: true, route: `/tv?seriesKey=${seriesKey}`, waitReady: false });
      const filter = page.getByRole('searchbox', { name: '搜索本剧分集' });
      try {
        await page.locator('.gallery-episode-card').waitFor();
        await filter.fill(query); await filter.press('Enter'); await requested(failure); await settle(page, failure);
        await page.getByText('合成分集读取失败', { exact: true }).waitFor();
        assert.equal(await filter.inputValue(), query);
        await page.getByRole('button', { name: '重试', exact: true }).click();
        await page.getByText('本剧没有匹配的分集。', { exact: true }).waitFor();
        await page.getByRole('button', { name: '清除', exact: true }).click();
        await page.locator('.gallery-episode-card').waitFor();
        await page.waitForURL(url => url.searchParams.get('seriesKey') === seriesKey && !url.searchParams.has('episode'));
        assert.equal(await filter.inputValue(), '');
        assert.equal(await filter.evaluate(input => document.activeElement === input), true);
      } finally { collectionShelf = null; releaseSummaryGates(failure); await page.close(); }
    });
    await run('photo collection people replace the person dropdown and filter within the collection', async () => {
      const collection = 'root|test-person-collection';
      const isCollection = url => url.pathname === '/api/image-library/items' && url.searchParams.get('collection') === collection;
      const result = {
        items: [listItem('collection-person-album')], total: 1,
        collectionSummary: { id: collection, title: '合成人物合集' },
        facets: { people: [{ value: '小亭', count: 30 }, { value: '小乔', count: 26 }] }, sort: 'updated'
      };
      const initial = hold(isCollection, '', result);
      const chosen = hold(url => isCollection(url) && url.searchParams.get('person') === '小亭', '', result);
      const page = await newPage({ real: true, route: `/photo/collection/${encodeURIComponent(collection)}`, waitReady: false });
      try {
        await requested(initial); await settle(page, initial);
        assert.equal(await page.locator('.gallery-collection-filters select').count(), 0);
        await page.locator('.gallery-photo-person-toggle').click();
        assert.deepEqual(await page.locator('.gallery-photo-person-card strong').allTextContents(), ['小亭', '小乔']);
        assert.equal(await page.locator('.gallery-photo-album-card').count(), 0);
        await page.locator('.gallery-photo-person-card').getByText('小亭').click();
        await requested(chosen); await settle(page, chosen);
        await page.locator('.gallery-photo-person-active').waitFor();
        assert.equal(await page.locator('.gallery-photo-person-active').innerText(), '小亭 ×');
        await page.locator('.gallery-photo-album-card').waitFor();
      } finally { releaseSummaryGates(initial, chosen); await page.close(); }
    });
    for (const downgrade of [false, true]) await run(`collection shelf rebases the prefix on ${downgrade ? 'legacy response shape' : 'source revision'} changes`, async () => {
      collectionShelf = collectionShelfFixture(170);
      const page = await newPage({ real: true, route: '/photo?sort=title' });
      const append = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80');
      const rebase = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '0');
      try {
        await page.locator('.gallery-more').click(); await requested(append);
        collectionShelf = collectionShelfFixture(170, { grouped: downgrade, revision: downgrade ? 'fixture-v1' : 'fixture-v2', first: 1001 });
        append.release(); await requested(rebase);
        assert.equal(new URL(rebase.url, base).searchParams.get('limit'), '160');
        assert.match(await page.locator('.gallery-collection-card').first().innerText(), /Collection 1\b/);
        assert.equal(await page.locator('.gallery-collection-card').count(), 80);
        await settle(page, rebase);
        assert.deepEqual(await page.locator('.gallery-collection-card strong').allTextContents(), Array.from({ length: 160 }, (_, index) => `Collection ${index + 1001}`));
        assert.match(await page.locator('.gallery-results-header').innerText(), /170 个合集 · 1,360 期/);
        if (downgrade) {
          const count = countRequests(url => url.pathname === '/api/image-library/items');
          await page.locator('.gallery-more').click(); await tick(page);
          assert.equal(await page.locator('.gallery-collection-card').count(), 170);
          assert.equal(countRequests(url => url.pathname === '/api/image-library/items'), count, 'legacy grouped shelves must retain local load-more');
        }
      } finally { releaseSummaryGates(append, rebase); collectionShelf = null; await page.close(); }
    });
    await run('standalone cold entry overlaps module delivery with styles without early boot', async () => {
      const stylesheet = hold(url => url.pathname === '/modules/content-index/catalog.css');
      const isEntry = url => url.pathname === '/standalone-app.js';
      const entry = hold(isEntry);
      const startEntryCount = countRequests(isEntry);
      const startSummaryCount = countRequests(isSummary);
      const delay = 320;
      const page = await newPage({ real: true, route: '/photo/albums', waitReady: false });
      entry.requested.then(() => setTimeout(entry.release, delay));
      try {
        await requested(stylesheet);
        await new Promise(resolve => setTimeout(resolve, delay));
        const beforeStyles = { entry: entry.used, summary: countRequests(isSummary) - startSummaryCount,
          module: await page.evaluate(() => document.documentElement.dataset.appModule || null) };
        stylesheet.release();
        const visibleAt = await (await page.waitForFunction(() => {
          const card = document.querySelector('.gallery-card');
          return card && getComputedStyle(card).visibility === 'visible' ? performance.now() : null;
        })).jsonValue();
        const timings = await page.evaluate(visibleAt => {
          const resources = performance.getEntriesByType('resource');
          const start = resources.find(entry => new URL(entry.name).pathname === '/modules/content-index/catalog.css').startTime;
          const module = resources.find(entry => new URL(entry.name).pathname === '/standalone-app.js');
          return { entryStartMs: Math.round(module.startTime - start), visibleMs: Math.round(visibleAt - start) };
        }, visibleAt);
        console.log('MEASURE standalone cold photo', JSON.stringify({ delay, beforeStyles, ...timings,
          entryRequests: countRequests(isEntry) - startEntryCount }));
        assert.deepEqual(beforeStyles, { entry: true, summary: 0, module: null }, 'the standalone entry must download during style loading and execute after it');
        assert.equal(countRequests(isEntry) - startEntryCount, 1, 'the production import must reuse the preloaded module URL');
        assert.equal(await page.locator('#appStartupNotice').count(), 0);
      } finally { releaseSummaryGates(stylesheet, entry); await page.close(); }
    });
    await run('standalone preloaded entry preserves late style failure recovery', async () => {
      const stylesheet = hold(url => url.pathname === '/modules/content-index/catalog.css', 'Synthetic gallery stylesheet unavailable');
      const page = await newPage({ real: true, route: '/photo/albums', waitReady: false });
      try {
        await requested(stylesheet);
        await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry =>
          new URL(entry.name).pathname === '/standalone-app.js'), null, { timeout: 5000 });
        assert.equal(await page.evaluate(() => document.documentElement.dataset.appModule || null), null,
          'a downloaded module must wait for the styles outcome before executing');
        stylesheet.release();
        await page.locator('.gallery-card').first().waitFor();
        const notice = page.locator('#appStartupNotice');
        assert.equal(await notice.getAttribute('role'), 'status');
        assert.equal(await notice.locator('#appStartupTitle').textContent(), '部分页面样式未加载');
        assert.equal(await notice.isVisible(), true);
      } finally { releaseSummaryGates(stylesheet); await page.close(); }
    });
    await run('summary recovery: a cold failure exposes an actionable read-only retry', async () => {
      const failed = hold(isSummary, 'Synthetic cold summary unavailable');
      const beforeItems = countRequests(url => url.pathname === '/api/image-library/items'), methodStart = apiMethods.length;
      const page = await newPage({ real: true, route: '/photo', waitReady: false });
      try {
        await requested(failed);
        await page.waitForFunction(() => document.documentElement.dataset.appModule === 'standalone'
          && !document.documentElement.classList.contains('app-module-loading'));
        await settle(page, failed);
        const actual = { body: await page.locator('.gallery-list-state').allTextContents(), retries: await page.locator('.gallery-list-state button').count(),
          items: countRequests(url => url.pathname === '/api/image-library/items') - beforeItems, api: apiMethods.slice(methodStart) };
        console.log('GALLERY_COLD_SUMMARY_FAILURE', JSON.stringify(actual));
        assert.equal(actual.items, 0, 'cold summary failure must not start items before the overview is available');
        assert.equal(actual.retries, 1, 'a cold gallery summary failure must expose a read-only retry instead of remaining in the loading state');
        assert(actual.body.join(' ').includes('Synthetic cold summary unavailable') && !actual.body.join(' ').includes('正在读取图库概览'));
        assert(apiMethods.slice(methodStart).every(request => request.method === 'GET'), 'summary recovery must not scan or write the image library');
      } finally { failed.release(); await page.close(); }
    });
    await run('summary recovery: native repeated retry keeps focus and reads the current query', async () => {
      const methodStart = apiMethods.length, before = countRequests(isSummary);
      const page = await coldSummaryPage('/photo?photoView=albums&q=Album%20B');
      const failed = hold(isSummary, 'Synthetic repeated summary failure');
      const success = hold(isSummary), items = hold(url => url.pathname === '/api/image-library/items', '', { items: [listItem('B')], count: 1, total: 1, facets: {} });
      try {
        await page.setViewportSize({ width: 320, height: 640 });
        const retry = page.locator('.gallery-summary-retry');
        await retry.focus(); await rememberSummaryControl(page);
        await page.keyboard.press('Enter'); await requested(failed);
        await page.keyboard.press('Space'); await page.keyboard.press('Enter'); await tick(page);
        assert.equal(countRequests(isSummary), before + 2, 'repeated native summary retry activation must share one in-flight GET');
        assert.equal(await retry.evaluate(button => document.activeElement === button && !button.disabled), true, 'busy summary retry must retain native focus so Space cannot activate another control');
        assert.equal(await retry.getAttribute('aria-disabled'), 'true');
        await settle(page, failed);
        assert.equal(await page.locator('.gallery-summary-recovery').textContent().then(text => text.includes('Synthetic repeated summary failure')), true);
        assert.equal(await summaryControlRetained(page), true, 'a repeated summary failure must keep the native retry and its ancestors connected and focused');
        const box = await retry.boundingBox(); assert(box && box.x >= -1 && box.x + box.width <= 321 && box.height >= 44, '320px summary recovery must expose the entire native retry hit area');
        assert.equal(await retry.evaluate(button => { const r = button.getBoundingClientRect(); return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), true);
        await page.keyboard.press('Space'); await requested(success);
        await page.keyboard.press('Enter'); await tick(page);
        assert.equal(countRequests(isSummary), before + 3);
        await settle(page, success); await requested(items);
        const url = new URL(items.url, base);
        assert.equal(url.searchParams.get('q'), 'Album B'); assert.equal(url.searchParams.get('photoView'), 'albums');
        assert.equal(url.searchParams.get('sort'), 'relevance'); assert.equal(url.searchParams.get('offset'), '0');
        await settle(page, items); await page.locator('.gallery-card').waitFor();
        assert.deepEqual(await page.locator('.gallery-card-body > strong').allTextContents(), ['Album B']);
        assert.equal(await page.locator('.gallery-summary-recovery').count(), 0);
        assert.equal(await page.locator('.gallery-browse-header h1').evaluate(heading => document.activeElement === heading), true, 'successful owned summary retry must restore focus to the current list heading');
        assert.equal(new URL(page.url()).searchParams.get('q'), 'Album B');
        assertReadOnly(methodStart);
      } finally { releaseSummaryGates(failed, success, items); await page.close(); }
    });
    await run('summary recovery: a new draft and IME keep their full live input chain', async () => {
      for (const error of ['', 'Synthetic retry with newer draft failed']) {
        const methodStart = apiMethods.length, page = await coldSummaryPage('/photo?photoView=albums&q=Album%20B');
        const retry = hold(isSummary, error), items = hold(url => url.pathname === '/api/image-library/items', '', { items: [listItem('B')], count: 1, total: 1, facets: {} });
        try {
          await page.locator('.gallery-summary-retry').click(); await requested(retry);
          const search = page.locator('.gallery-search'); await search.focus(); await search.fill('  未提交 Draft  ');
          await search.evaluate(input => {
            input.setSelectionRange(2, 5); input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '未' }));
            window.__summaryDraft = { input, parents: [], blur: 0, removed: false };
            for (let node = input; node; node = node.parentElement) __summaryDraft.parents.push(node);
            input.addEventListener('blur', () => __summaryDraft.blur++);
            __summaryDraft.observer = new MutationObserver(records => { for (const record of records) for (const node of record.removedNodes)
              if (__summaryDraft.parents.some(parent => node === parent || node.contains?.(parent))) __summaryDraft.removed = true; });
            __summaryDraft.observer.observe(document.body, { subtree: true, childList: true });
          });
          await settle(page, retry);
          if (!error) { await requested(items); assert.equal(new URL(items.url, base).searchParams.get('q'), 'Album B'); await settle(page, items); await page.locator('.gallery-card').waitFor(); }
          assert.deepEqual(await page.evaluate(() => ({ same: __summaryDraft.input === document.querySelector('.gallery-search'), connected: __summaryDraft.parents.every(node => node.isConnected), removed: __summaryDraft.removed,
            blur: __summaryDraft.blur, focused: document.activeElement === __summaryDraft.input, raw: __summaryDraft.input.value, selection: [__summaryDraft.input.selectionStart, __summaryDraft.input.selectionEnd] })),
          { same: true, connected: true, removed: false, blur: 0, focused: true, raw: '  未提交 Draft  ', selection: [2, 5] }, 'summary retry completion must preserve newer raw composition, selection, focus, and every live input ancestor');
          assert.equal(countRequests(url => url.pathname === '/api/image-library/items' && url.searchParams.get('q')?.includes('未提交')), 0, 'unsubmitted composition must not become a new gallery API query');
          await search.dispatchEvent('keydown', { key: 'Unidentified', keyCode: 229, isComposing: true, bubbles: true });
          await search.evaluate(input => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '未提交' })));
          assert.equal(await search.inputValue(), '  未提交 Draft  ');
          if (error) assert((await page.locator('.gallery-summary-recovery').textContent()).includes(error));
          assertReadOnly(methodStart);
        } finally { releaseSummaryGates(retry, items); await page.close(); }
      }
    });
    await run('summary recovery: a newer route owns retry results and reader status', async () => {
      for (const error of ['', 'Synthetic obsolete retry failed']) {
        const methodStart = apiMethods.length, page = await coldSummaryPage();
        const retry = hold(isSummary, error), reader = hold(url => url.pathname === '/api/photo-sets/B');
        try {
          const beforeItems = countRequests(url => url.pathname === '/api/image-library/items');
          await page.locator('.gallery-summary-retry').click(); await requested(retry);
          await navigateRoute(page, '/photo/set/B'); await requested(reader); await tick(page);
          const pending = await page.locator('#workGrid').innerHTML();
          await settle(page, retry);
          assert.equal(await page.locator('#workGrid').innerHTML(), pending, 'a late summary retry cannot replace a newer reader loading surface');
          assert.equal(new URL(page.url()).pathname, '/photo/set/B');
          assert.equal(countRequests(url => url.pathname === '/api/image-library/items'), beforeItems, 'a retry started on the list must not start old list reads after a reader navigation');
          await settle(page, reader); await readerTitle(page, 'Album B');
          assert.equal(await page.locator('.gallery-summary-recovery').count(), 0);
          assertReadOnly(methodStart);
        } finally { releaseSummaryGates(retry, reader); await page.close(); }
      }
    });
    await run('summary recovery: inactive view and retired buttons cannot publish or retry', async () => {
      for (const error of ['', 'Synthetic inactive retry failed']) {
        const page = await newPage(), failed = hold(isSummary, 'Synthetic lifecycle cold failure');
        const retry = hold(isSummary, error), methodStart = apiMethods.length;
        try {
          await page.evaluate(() => { fixture.state.gallery.data = null; fixture.state.gallery.list = null; fixture.renderer.renderView(); fixture.summaryTask = fixture.page.loadImageLibrary({ reload: true }); });
          await requested(failed); await settle(page, failed); await page.evaluate(() => fixture.summaryTask);
          await page.locator('.gallery-summary-retry').evaluate(button => { fixture.retiredSummaryRetry = button; button.click(); }); await requested(retry);
          // Lifecycle double: real cross-product navigation unloads the document.
          await page.evaluate(() => {
            fixture.state.activeView = 'novels'; fixture.page.resetReader();
            document.querySelector('#workGrid').innerHTML = '<button id="new-summary-owner">New owner</button>';
            document.querySelector('#statsRow').textContent = 'New owner stats'; document.querySelector('#new-summary-owner').focus();
          });
          const before = await page.evaluate(() => ({ body: document.querySelector('#workGrid').innerHTML, stats: document.querySelector('#statsRow').innerHTML, status: fixture.state.gallery.status, active: document.activeElement.id }));
          const reads = countRequests(isSummary);
          await page.evaluate(() => fixture.retiredSummaryRetry.click()); await settle(page, retry);
          await page.evaluate(() => fixture.retiredSummaryRetry.click()); await tick(page);
          assert.deepEqual(await page.evaluate(() => ({ body: document.querySelector('#workGrid').innerHTML, stats: document.querySelector('#statsRow').innerHTML, status: fixture.state.gallery.status, active: document.activeElement.id })), before,
            'inactive gallery retry completion must not paint or focus the new view');
          assert.equal(countRequests(isSummary), reads, 'retired summary recovery buttons must not start another read');
          assertReadOnly(methodStart);
        } finally { releaseSummaryGates(failed, retry); await page.close(); }
      }
    });
    await run('summary recovery: the first items failure retains its existing retry path', async () => {
      const methodStart = apiMethods.length, page = await coldSummaryPage('/photo?photoView=albums&category=fixture');
      const summary = hold(isSummary), failedItems = hold(url => url.pathname === '/api/image-library/items', 'Synthetic first items unavailable');
      const items = hold(url => url.pathname === '/api/image-library/items', '', { items: [listItem('B')], count: 1, total: 1, facets: {} });
      try {
        await page.locator('.gallery-summary-retry').click(); await requested(summary); await settle(page, summary);
        await requested(failedItems); await settle(page, failedItems);
        const retry = page.locator('.gallery-list-state button');
        assert.equal(await retry.textContent(), '重试'); assert((await page.locator('.gallery-list-state').textContent()).includes('Synthetic first items unavailable'));
        assert.equal(await page.locator('.gallery-summary-recovery').count(), 0, 'a successful overview must hand failure recovery to the existing items reader');
        const summaries = countRequests(isSummary);
        await retry.focus(); await page.keyboard.press('Enter'); await requested(items);
        assert.equal(new URL(items.url, base).searchParams.get('category'), 'fixture');
        await settle(page, items); await page.locator('.gallery-card').waitFor();
        assert.deepEqual(await page.locator('.gallery-card-body > strong').allTextContents(), ['Album B']);
        assert.equal(countRequests(isSummary), summaries, 'first-items retry must not reread or rescan a recovered overview');
        assertReadOnly(methodStart);
      } finally { releaseSummaryGates(summary, failedItems, items); await page.close(); }
    });
    for (const pointer of ['mouse', 'touch']) await run(`pager range metadata: full directory completion preserves an active native ${pointer} drag`, async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      let gesture;
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.setViewportSize({ width: 320, height: 640 });
        const range = page.locator('.gallery-image-pager-range'); gesture = await beginRangeGesture(page, pointer);
        const preview = await range.inputValue();
        assert(Number(preview) > 30 && Number(preview) < 150, 'native slider input must preview a noninitial page while the pointer is held');
        assert.equal(await page.evaluate(() => window.__rangePointerType), pointer);
        const targetReads = countRequests(url => url.pathname === `/synthetic/A/${preview}.svg`);
        const before = await range.evaluate(range => ({ value: range.value, max: range.max, source: document.querySelector('.gallery-image-pager-stage img').getAttribute('src') }));
        await settle(page, full);
        const after = await range.evaluate(range => ({ value: range.value, max: range.max, source: document.querySelector('.gallery-image-pager-stage img').getAttribute('src') }));
        console.log(JSON.stringify({ mode: 'gallery-range-during-directory', pointer, before, after }));
        assert.deepEqual(after, before, 'full directory completion must not reset the native slider domain or discard the held preview');
        assert.equal(countRequests(url => url.pathname === `/synthetic/A/${preview}.svg`), targetReads, 'a held range preview must not fetch the candidate image before commit');
        await gesture.finish(); await tick(page);
        assert.equal(await range.getAttribute('max'), '10000', 'releasing the native range drag must apply the deferred full directory');
        assert.equal(await range.inputValue(), preview);
        assert.equal(await page.locator('.gallery-image-pager-stage img').getAttribute('src'), `/synthetic/A/${preview}.svg`);
      } finally { await gesture?.finish().catch(() => {}); full.release(); await page.close(); }
    });
    await run('pager range metadata: native touch cancellation applies the new directory without committing the preview', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      let gesture;
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full); await page.setViewportSize({ width: 320, height: 640 });
        await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('+'); await pagerZoomReady(page); await tick(page);
        await page.evaluate(() => { window.__rangeImage = document.querySelector('.gallery-image-pager-stage img'); window.__rangeInput = document.querySelector('.gallery-image-pager-range'); });
        gesture = await beginRangeGesture(page, 'touch');
        assert(Number(await page.locator('.gallery-image-pager-range').inputValue()) > 30);
        await settle(page, full); await gesture.finish(true); await tick(page);
        assert.equal(await page.locator('.gallery-image-pager-range').getAttribute('max'), '10000', 'cancelling a range drag must still apply the newly loaded complete directory');
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '3', 'cancelling a range drag must restore the actually viewed picture rather than commit its preview');
        assert.equal(await page.locator('.gallery-image-pager-stage img').getAttribute('src'), '/synthetic/A/3.svg');
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '125%');
        assert.equal(await page.evaluate(() => __rangeImage === document.querySelector('.gallery-image-pager-stage img') && __rangeInput === document.querySelector('.gallery-image-pager-range')), true);
      } finally { await gesture?.finish().catch(() => {}); full.release(); await page.close(); }
    });
    await run('pager range metadata: closing retires a deferred directory and the old range controls', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      let gesture;
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full); await page.setViewportSize({ width: 320, height: 640 });
        gesture = await beginRangeGesture(page, 'mouse'); await settle(page, full);
        await page.evaluate(() => { window.__oldHeldRange = document.querySelector('.gallery-image-pager-range'); });
        await page.keyboard.press('Escape'); await gesture.finish();
        await page.locator('.gallery-reader-back').click(); await clickAlbum(page, 'B'); await readerTitle(page, 'Album B');
        await page.locator('.gallery-reader-open').click(); await page.waitForFunction(() => document.querySelector('.gallery-image-pager-range').max === '10000');
        await page.keyboard.press('+'); await pagerZoomReady(page); await tick(page);
        const before = await page.evaluate(() => ({ value: document.querySelector('.gallery-image-pager-range').value, max: document.querySelector('.gallery-image-pager-range').max,
          source: document.querySelector('.gallery-image-pager-stage img').getAttribute('src'), zoom: document.querySelector('.gallery-image-pager-zoom').textContent }));
        await page.evaluate(() => { __oldHeldRange.value = '80'; for (const type of ['input', 'change', 'pointerup', 'pointercancel']) __oldHeldRange.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { bubbles: true, pointerId: 1 }) : new Event(type, { bubbles: true })); }); await tick(page);
        assert.deepEqual(await page.evaluate(() => ({ value: document.querySelector('.gallery-image-pager-range').value, max: document.querySelector('.gallery-image-pager-range').max,
          source: document.querySelector('.gallery-image-pager-stage img').getAttribute('src'), zoom: document.querySelector('.gallery-image-pager-zoom').textContent })), before,
          'retired range controls must not apply the old album directory to a newer reader');
      } finally { await gesture?.finish().catch(() => {}); full.release(); await page.close(); }
    });
    await run('pager zoom anchor: changing magnification keeps the visible detail at the viewport center', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.setViewportSize({ width: 320, height: 640 });
        for (let index = 0; index < 8; index++) await page.keyboard.press('+');
        await pagerZoomReady(page);
        await page.locator('.gallery-image-pager-stage').evaluate(stage => { stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) * .5; stage.scrollTop = (stage.scrollHeight - stage.clientHeight) * .5; });
        const before = await zoomRegion(page);
        assert(before.imagePoint && before.left > 30 && before.top > 30, 'zoom anchor fixture must inspect an actually visible magnified image region');
        assert(Math.abs(before.u - .5) < .005 && Math.abs(before.v - .5) < .005, 'the initial zoom must settle before positioning the image at its midpoint');
        await page.getByRole('button', { name: '缩小图片', exact: true }).click(); await pagerZoomReady(page);
        const after = await zoomRegion(page);
        console.log(JSON.stringify({ mode: 'gallery-zoom-region', before, after }));
        assert(Math.abs(after.u - before.u) < .005 && Math.abs(after.v - before.v) < .005,
          'changing magnification must keep the viewed detail instead of resetting the image to its top-left corner');
        await page.getByRole('button', { name: '放大图片', exact: true }).click(); await pagerZoomReady(page); await tick(page);
        const enlarged = await zoomRegion(page);
        assert(Math.abs(enlarged.u - before.u) < .005 && Math.abs(enlarged.v - before.v) < .005);
        await page.keyboard.press('0'); await pagerZoomReady(page); await tick(page);
        assert.deepEqual(await page.locator('.gallery-image-pager-stage').evaluate(stage => [stage.scrollLeft, stage.scrollTop]), [0, 0], 'resetting to the fitted image keeps the existing overview behavior');
      } finally { full.release(); await page.close(); }
    });
    await run('pager zoom anchor: desktop bounds clamp without losing the vertical detail', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        for (let index = 0; index < 8; index++) await page.keyboard.press('+'); await pagerZoomReady(page); await tick(page);
        await page.locator('.gallery-image-pager-stage').evaluate(stage => { stage.scrollLeft = stage.scrollWidth - stage.clientWidth; stage.scrollTop = (stage.scrollHeight - stage.clientHeight) * .6; });
        const before = await zoomRegion(page);
        await page.getByRole('button', { name: '缩小图片', exact: true }).click(); await pagerZoomReady(page); await tick(page);
        const after = await zoomRegion(page);
        assert(Math.abs(after.v - before.v) < .005, 'zoom bounds must preserve the vertical detail while clamping an image that fits horizontally');
        const expectedLeft = await page.locator('.gallery-image-pager-stage').evaluate((stage, u) => {
          const bounds = stage.getBoundingClientRect(), rect = stage.querySelector('img').getBoundingClientRect();
          return Math.max(0, Math.min(stage.scrollWidth - stage.clientWidth, stage.scrollLeft + rect.left + rect.width * u - bounds.left - stage.clientLeft - stage.clientWidth / 2));
        }, before.u);
        assert(Math.abs(after.left - expectedLeft) < 1, 'horizontal zoom anchoring must clamp to the actual image scroll range');
        assert(after.imagePoint);
      } finally { full.release(); await page.close(); }
    });
    for (const arrival of ['during zoom', 'after zoom', 'during slow zoom']) await run(`pager zoom anchor: same-image metadata ${arrival} preserves the viewed detail`, async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full); await page.setViewportSize({ width: 320, height: 640 });
        for (let index = 0; index < 6; index++) await page.keyboard.press('+'); await pagerZoomReady(page); await tick(page);
        await page.locator('.gallery-image-pager-stage').evaluate(stage => { stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) * .5; stage.scrollTop = (stage.scrollHeight - stage.clientHeight) * .5; window.__zoomImage = stage.querySelector('img'); });
        if (arrival === 'during slow zoom') await page.evaluate(() => { __zoomImage.style.transitionDuration = '420ms'; });
        const before = await zoomRegion(page);
        await page.getByRole('button', { name: '放大图片', exact: true }).click();
        if (arrival === 'after zoom') {
          await page.evaluate(() => Promise.all(__zoomImage.getAnimations().map(animation => animation.finished)));
          await tick(page);
        }
        await settle(page, full); await pagerZoomReady(page); await tick(page);
        const after = await zoomRegion(page);
        assert.equal(await page.locator('.gallery-image-pager-range').getAttribute('max'), '10000');
        assert(Math.abs(after.u - before.u) < .005 && Math.abs(after.v - before.v) < .005,
          `directory completion ${arrival} shifted the viewed detail: ${JSON.stringify({ before, after })}`);
        assert.equal(await page.evaluate(() => __zoomImage === document.querySelector('.gallery-image-pager-stage img')), true);
      } finally { full.release(); await page.close(); }
    });
    for (const intent of ['wheel', 'focus']) await run(`pager zoom anchor: deferred frames yield to newer ${intent} intent`, async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full); await page.setViewportSize({ width: 320, height: 640 });
        for (let index = 0; index < 4; index++) await page.keyboard.press('+'); await pagerZoomReady(page); await tick(page);
        await page.locator('.gallery-image-pager-stage').evaluate(stage => { stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) * .4; stage.scrollTop = (stage.scrollHeight - stage.clientHeight) * .35; });
        await holdZoomFrames(page);
        await page.getByRole('button', { name: '放大图片', exact: true }).click(); await pagerZoomReady(page);
        if (intent === 'wheel') {
          const top = await page.locator('.gallery-image-pager-stage').evaluate(stage => stage.scrollTop);
          await page.mouse.move(160, 240); await page.mouse.wheel(0, 100);
          await page.waitForFunction(top => document.querySelector('.gallery-image-pager-stage').scrollTop >= top + 99, top);
        } else await page.locator('.gallery-image-pager-range').focus();
        const before = await zoomRegion(page);
        await page.evaluate(() => __zoomFrames.splice(0).forEach(callback => callback(performance.now()))); await tick(page);
        const after = await zoomRegion(page);
        assert.deepEqual([after.left, after.top, after.source, after.imagePoint], [before.left, before.top, before.source, before.imagePoint],
          'a late zoom frame must yield to a newer scroll or focus instead of pulling the image back');
        assert(Math.abs(after.u - before.u) < .001 && Math.abs(after.v - before.v) < .001,
          'a late zoom frame must yield to a newer scroll or focus instead of pulling the image back');
        if (intent === 'focus') assert.equal(await page.locator('.gallery-image-pager-range').evaluate(input => input === document.activeElement), true);
      } finally { full.release(); await page.close(); }
    });
    await run('pager zoom anchor: an obsolete frame cannot cancel the zoom of a newer image', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full); await page.setViewportSize({ width: 320, height: 640 });
        await holdZoomFrames(page); await page.getByRole('button', { name: '放大图片', exact: true }).click();
        await page.waitForFunction(() => __zoomFrames.length > 0);
        await page.getByRole('button', { name: '下一张', exact: true }).click(); await page.locator('.gallery-image-pager-stage img').evaluate(image => image.decode()); await pagerZoomReady(page);
        await page.locator('.gallery-image-pager-stage').focus(); await page.keyboard.press('+'); await pagerZoomReady(page);
        assert.equal(await page.evaluate(() => __zoomFrames.length), 2);
        await page.evaluate(() => { __zoomFrames[0](performance.now()); __zoomFrames[1](performance.now()); }); await tick(page);
        const after = await zoomRegion(page);
        assert(after.top > 10 && Math.abs(after.v - .5) < .005, 'an obsolete zoom frame must not stop the current image zoom session');
        assert.equal(after.source, '/synthetic/A/2.svg');
        await page.keyboard.press('Escape'); await page.locator('.gallery-reader-open').click();
        await page.evaluate(() => __zoomFrames.forEach(callback => callback(performance.now()))); await tick(page);
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '100%');
        assert.deepEqual(await page.locator('.gallery-image-pager-stage').evaluate(stage => [stage.scrollLeft, stage.scrollTop]), [0, 0]);
      } finally { full.release(); await page.close(); }
    });
    await run('pager keyboard pan: a magnified image can be inspected vertically without changing photos', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.keyboard.press('+'); await page.keyboard.press('+'); await pagerZoomReady(page); await tick(page);
        const stage = page.locator('.gallery-image-pager-stage'); await stage.focus(); await stage.evaluate(stage => stage.scrollTo({ left: 0, top: 0, behavior: 'auto' }));
        const before = await stage.evaluate(stage => ({ top: stage.scrollTop, max: stage.scrollHeight - stage.clientHeight, src: stage.querySelector('img').getAttribute('src') }));
        assert(before.max > 100, 'keyboard inspection must use a real magnified image with overflow');
        await page.keyboard.press('ArrowDown'); await tick(page);
        const after = await stage.evaluate(stage => ({ top: stage.scrollTop, src: stage.querySelector('img').getAttribute('src'), range: document.querySelector('.gallery-image-pager-range').value }));
        console.log(JSON.stringify({ mode: 'gallery-keyboard-pan', before, after }));
        assert.equal(after.src, before.src, 'vertical inspection of a magnified focused image must not change the current photo');
        await page.waitForFunction(() => document.querySelector('.gallery-image-pager-stage').scrollTop > 20);
        const down = await stage.evaluate(stage => stage.scrollTop);
        await page.keyboard.press('ArrowUp'); await page.waitForFunction(() => document.querySelector('.gallery-image-pager-stage').scrollTop < 1);
        await page.keyboard.press('PageDown'); await page.waitForFunction(() => document.querySelector('.gallery-image-pager-stage').scrollTop > 150);
        await page.keyboard.press('PageUp'); await page.waitForFunction(() => document.querySelector('.gallery-image-pager-stage').scrollTop < 1);
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '1');
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '150%');
        assert.equal(await stage.evaluate(stage => stage === document.activeElement), true);
        console.log(JSON.stringify({ mode: 'gallery-native-keyboard-vertical', down, range: 1, zoom: '150%' }));
      } finally { full.release(); await page.close(); }
    });
    for (const width of [1280, 320]) await run(`pager keyboard pan: native horizontal boundaries and fitted navigation ${width}px`, async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.setViewportSize({ width, height: width === 320 ? 640 : 900 });
        const stage = page.locator('.gallery-image-pager-stage'); await stage.focus();
        for (let index = 0; index < 8; index++) await page.keyboard.press('+');
        await pagerZoomReady(page); await tick(page);
        await stage.evaluate(stage => { stage.scrollLeft = 0; stage.scrollTop = 0; });
        assert(await stage.evaluate(stage => stage.scrollWidth - stage.clientWidth > 30), 'keyboard inspection must use actual horizontal image overflow');
        await page.evaluate(() => { window.__keyboardImage = document.querySelector('.gallery-image-pager-stage img'); });
        await page.keyboard.press('ArrowRight');
        await tick(page);
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '1', 'horizontal inspection of a magnified focused image must not switch photos');
        await page.waitForFunction(() => document.querySelector('.gallery-image-pager-stage').scrollLeft > 20);
        await page.keyboard.press('ArrowLeft'); await page.waitForFunction(() => document.querySelector('.gallery-image-pager-stage').scrollLeft < 1);
        await stage.evaluate(stage => stage.scrollLeft = stage.scrollWidth - stage.clientWidth);
        await page.keyboard.press('ArrowRight'); await tick(page);
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '1', 'the magnified scroll boundary must not unexpectedly advance to another photo');
        assert.equal(await page.evaluate(() => __keyboardImage === document.querySelector('.gallery-image-pager-stage img')), true);
        await page.keyboard.press('0'); await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '2', 'fitted image arrow navigation must retain its existing page-switch behavior');
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '100%');
      } finally { full.release(); await page.close(); }
    });
    await run('pager keyboard pan: other focused controls and closed readers keep their existing keys', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.keyboard.press('+'); await page.keyboard.press('+'); await pagerZoomReady(page);
        const zoom = page.locator('.gallery-image-pager-zoom'); await zoom.focus(); await page.keyboard.press('ArrowDown');
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '2', 'magnification must not change keys belonging to a different focused reader control');
        await page.locator('.gallery-image-pager-stage img').evaluate(image => image.decode());
        await page.keyboard.press('+'); await page.locator('.gallery-image-pager-range').focus(); await page.keyboard.press('Home');
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '1');
        await page.locator('.gallery-image-pager-counter').click();
        const input = page.locator('.gallery-image-pager-jump input'); await input.fill('12'); await input.press('Home'); await input.press('ArrowRight');
        assert.deepEqual(await input.evaluate(input => [input.selectionStart, input.selectionEnd]), [1, 1]);
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '1');
        await input.press('Escape'); await page.keyboard.press('Escape');
        assert.equal(await page.locator('.gallery-image-pager').count(), 0);
        assert.equal(await page.evaluate(() => { const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }); document.dispatchEvent(event); return event.defaultPrevented; }), false,
          'closing the reader must release its keyboard handler');
      } finally { full.release(); await page.close(); }
    });
    for (const entry of ['toolbar', 'figure']) await run(`pager catalog recovery: failed directory retries from the ${entry} entry`, async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all', 'Synthetic full directory unavailable');
      const initialReads = countRequests(full.match), initialImages = countRequests(url => url.pathname.startsWith('/synthetic/A/'));
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A');
        if (entry === 'toolbar') await page.locator('.gallery-reader-open').click();
        else {
          const firstFigure = page.locator('.gallery-reader-figure').first();
          await firstFigure.locator('img[src]').evaluate(image => image.decode());
          await firstFigure.press('Enter');
        }
        await requested(full);
        await page.keyboard.press('End'); await page.keyboard.press('+');
        await settle(page, full);
        const before = await page.evaluate(() => ({ counter: document.querySelector('.gallery-image-pager-counter').textContent,
          max: document.querySelector('.gallery-image-pager-range').max, nextDisabled: document.querySelector('.gallery-image-pager-control-row button:last-child').disabled,
          recovery: Boolean(document.querySelector('.gallery-image-pager-catalog-retry')), text: document.querySelector('.gallery-image-pager').textContent.includes('Synthetic full directory unavailable') }));
        console.log(JSON.stringify({ mode: 'gallery-full-directory-failure', before }));
        assert.equal(await page.locator('.gallery-image-pager-catalog-retry').isVisible(), true,
          'a failed full directory must offer recovery instead of silently trapping a large album at its initial loaded range');
        await page.locator('.gallery-image-pager-stage img').evaluate(image => image.decode());
        await page.evaluate(() => { window.__catalogSnapshot = { pager: document.querySelector('.gallery-image-pager'), image: document.querySelector('.gallery-image-pager-stage img'),
          reader: document.querySelector('.gallery-reader-images'), figures: [...document.querySelectorAll('.gallery-reader-figure')], counter: document.querySelector('.gallery-image-pager-counter') }; });
        const retry = page.locator('.gallery-image-pager-catalog-retry');
        const repeated = hold(full.match, 'Synthetic repeated directory error');
        await retry.focus(); await retry.press('Enter'); await requested(repeated);
        await retry.evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        assert.equal(countRequests(full.match) - initialReads, 2, 'repeated retry input must share one full-directory read');
        const newerFocus = page.getByRole('button', { name: '放大图片', exact: true });
        if (entry === 'figure') await newerFocus.focus();
        await settle(page, repeated);
        assert.equal(await (entry === 'figure' ? newerFocus : retry).evaluate(control => control === document.activeElement), true,
          'a repeated catalog failure must respect newer focus or keep the original retry reachable');
        const recovered = hold(full.match);
        await retry.focus(); await retry.press('Enter'); await requested(recovered);
        if (entry === 'toolbar') {
          await page.locator('.gallery-image-pager-counter').click(); await page.locator('.gallery-image-pager-jump input').fill('6789');
          await page.locator('.gallery-image-pager-jump input').evaluate(input => { input.setSelectionRange(1, 3); window.__catalogDraft = input; });
        } else await newerFocus.focus();
        await settle(page, recovered);
        assert.equal(await page.locator('.gallery-image-pager-range').getAttribute('max'), '10000', 'a successful catalog retry must restore the full navigation range');
        assert.equal(await page.locator('.gallery-image-pager-catalog').isVisible(), false);
        assert.match(await page.locator('.gallery-image-pager-counter').textContent(), /第 160 \/ 10,000 张/);
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '125%');
        assert.equal(await page.evaluate(() => __catalogSnapshot.pager === document.querySelector('.gallery-image-pager') && __catalogSnapshot.image === document.querySelector('.gallery-image-pager-stage img')
          && __catalogSnapshot.reader === document.querySelector('.gallery-reader-images') && __catalogSnapshot.figures.every((figure, index) => figure === document.querySelectorAll('.gallery-reader-figure')[index])
          && __catalogSnapshot.counter === document.querySelector('.gallery-image-pager-counter')), true, 'directory recovery must retain the current image, controls and all loaded reader figures');
        if (entry === 'toolbar') {
          assert.deepEqual(await page.locator('.gallery-image-pager-jump input').evaluate(input => [input === __catalogDraft, input === document.activeElement, input.value, input.selectionStart, input.selectionEnd]), [true, true, '6789', 1, 3],
            'directory recovery must preserve the current jump draft, selection and focus');
          await page.keyboard.press('Escape');
        } else assert.equal(await newerFocus.evaluate(button => button === document.activeElement), true);
        const imagesRead = countRequests(url => url.pathname.startsWith('/synthetic/A/')) - initialImages;
        assert(imagesRead < 60, 'loading the complete directory must not request every full-size image');
        console.log(JSON.stringify({ mode: 'gallery-catalog-recovered', entry, fullReads: countRequests(full.match) - initialReads, range: 10000, imagesRead, retainedFigures: await page.locator('.gallery-reader-figure').count() }));
      } finally { full.release(); await page.close(); }
    });
    await run('pager catalog recovery: closing and reopening shares the pending retry', async () => {
      const page = await newPage({ real: true });
      const first = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all', 'Synthetic directory error');
      const initialReads = countRequests(first.match);
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(first); await settle(page, first);
        const retried = hold(first.match); await page.locator('.gallery-image-pager-catalog-retry').click(); await requested(retried);
        await page.evaluate(() => { window.__oldCatalogRetry = document.querySelector('.gallery-image-pager-catalog-retry'); });
        await page.keyboard.press('Escape'); await page.locator('.gallery-reader-open').click();
        await page.evaluate(() => __oldCatalogRetry.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        await tick(page); assert.equal(countRequests(first.match) - initialReads, 2, 'a reopened reader must reuse the existing page-owned catalog retry');
        await page.locator('.gallery-image-pager-range').focus(); await settle(page, retried);
        assert.equal(await page.locator('.gallery-image-pager-range').getAttribute('max'), '10000');
        assert.equal(await page.locator('.gallery-image-pager-range').evaluate(input => input === document.activeElement), true);
      } finally { first.release(); await page.close(); }
    });
    for (const error of ['', 'Synthetic old retry error']) await run(`pager catalog recovery: old ${error ? 'failure' : 'success'} cannot affect a newer album request`, async () => {
      const page = await newPage({ real: true });
      const first = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all', 'Synthetic directory error');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(first); await settle(page, first);
        const old = hold(first.match, error); await page.locator('.gallery-image-pager-catalog-retry').click(); await requested(old);
        await page.keyboard.press('Escape'); await page.locator('.gallery-reader-back').click(); await clickAlbum(page, 'B'); await readerTitle(page, 'Album B');
        const current = hold(url => url.pathname === '/api/photo-sets/B' && url.searchParams.get('imageLimit') === 'all');
        await page.locator('.gallery-reader-open').click(); await requested(current); await page.keyboard.press('ArrowRight'); await page.keyboard.press('+');
        await page.locator('.gallery-image-pager-range').focus();
        await page.evaluate(() => { window.__newCatalogPager = document.querySelector('.gallery-image-pager'); window.__newCatalogImage = document.querySelector('.gallery-image-pager-stage img'); });
        await settle(page, old);
        assert.equal(await page.locator('.gallery-image-pager-catalog').getAttribute('aria-busy'), 'true', 'an obsolete request must not release the newer album catalog busy state');
        assert.equal(await page.locator('.gallery-image-pager-catalog-retry').isVisible(), false);
        await settle(page, current);
        assert.equal(await page.evaluate(() => __newCatalogPager === document.querySelector('.gallery-image-pager') && __newCatalogImage === document.querySelector('.gallery-image-pager-stage img')), true);
        assert.match(await page.locator('.gallery-image-pager-counter').textContent(), /第 2 \/ 10,000 张/);
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '125%');
        assert.equal(await page.locator('.gallery-image-pager-range').evaluate(input => input === document.activeElement), true);
      } finally { first.release(); await page.close(); }
    });
    await run('pager catalog recovery: directory and image retries remain reachable at 320px', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all', 'Synthetic directory unavailable');
      try {
        await page.route('**/synthetic/A/1.svg', route => route.fulfill({ status: 503, contentType: 'text/plain', body: 'Synthetic image failure' }));
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full); await settle(page, full);
        await page.setViewportSize({ width: 320, height: 640 }); await tick(page);
        for (const selector of ['.gallery-image-pager-catalog-retry', '.gallery-image-pager-retry']) assert(await page.locator(selector).evaluate(button => { const rect = button.getBoundingClientRect(); return rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)); }),
          'directory recovery and image recovery must remain independently clickable in a narrow reader');
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const directory = path.join(root, '.codex-artifacts', 'gallery'); fs.mkdirSync(directory, { recursive: true });
        await page.screenshot({ path: path.join(directory, 'catalog-recovery-320.png') });
      } finally { full.release(); await page.close(); }
    });
    await run("pager slideshow waits for the directory and every displayed image", async () => {
      const page = await newPage({ real: true });
      const directory = { ...album("A", 0, 3), imageCount: 3 };
      const initial = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") !== "all",
        "", { album: { ...directory, images: directory.images.slice(0, 1) } });
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all",
        "", { album: directory });
      let releaseImage;
      const imageReady = new Promise(resolve => { releaseImage = resolve; });
      try {
        await page.setViewportSize({ width: 320, height: 640 });
        await page.route("**/synthetic/A/2.svg", async route => {
          await imageReady;
          await route.continue().catch(() => {});
        });
        await clickAlbum(page, "A"); await requested(initial); await settle(page, initial); await readerTitle(page, "Album A");
        await holdSlideshowTimers(page);
        await page.locator(".gallery-reader-open").click(); await requested(full);
        const play = page.getByRole("button", { name: "自动轮播", exact: true });
        const counter = page.locator(".gallery-image-pager-counter");
        const stage = page.locator(".gallery-image-pager-stage");
        assert(await play.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth
            && node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        }), "the slideshow must be reachable in a 320px viewer");
        await play.click();
        assert.equal(await play.getAttribute("aria-pressed"), "true");
        assert.equal(await page.evaluate(() => __slideTimers.size), 0);
        await settle(page, full);
        await page.waitForFunction(() => __slideTimers.size === 1);
        await fireSlideshowTimer(page);
        assert.equal(await counter.textContent(), "第 2 / 3 张");
        assert.equal(await stage.getAttribute("aria-busy"), "true");
        assert.equal(await page.evaluate(() => __slideTimers.size), 0, "a slow image cannot consume its display interval before loading");
        releaseImage();
        await page.waitForFunction(() => __slideTimers.size === 1);
        await fireSlideshowTimer(page);
        assert.equal(await counter.textContent(), "第 3 / 3 张");
        assert.equal(await play.getAttribute("aria-pressed"), "false", "the slideshow stops on the final image");
        assert.equal(await page.evaluate(() => __slideTimers.size), 0);

        await play.click();
        assert.equal(await counter.textContent(), "第 1 / 3 张", "replaying from the end starts at the first image");
        await page.waitForFunction(() => __slideTimers.size === 1);
        await page.evaluate(() => { window.__oldSlide = [...__slideTimers.values()][0]; });
        await page.getByRole("button", { name: "下一张", exact: true }).click();
        await page.evaluate(() => __oldSlide());
        assert.equal(await counter.textContent(), "第 2 / 3 张");
        assert.equal(await play.getAttribute("aria-pressed"), "false", "manual paging pauses the slideshow");
        await play.click(); await page.waitForFunction(() => __slideTimers.size === 1);
        await page.evaluate(() => { window.__oldSlide = [...__slideTimers.values()][0]; });
        await page.locator(".gallery-image-pager-top > button").click();
        await page.locator(".gallery-reader-open").click();
        const reopened = await counter.textContent();
        await page.evaluate(() => __oldSlide());
        assert.equal(await counter.textContent(), reopened, "a retired timer must never advance a newer viewer");
        assert.equal(await play.getAttribute("aria-pressed"), "false");
      } finally {
        releaseImage();
        initial.release(); full.release();
        await page.close();
      }
    });

    for (const failedIndex of [2, 3]) await run(`pager slideshow pauses on image ${failedIndex} failure, overview and hidden documents`, async () => {
      const page = await newPage({ real: true });
      const directory = { ...album("A", 0, 3), imageCount: 3 };
      const initial = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") !== "all", "", { album: directory });
      let failImage = true;
      try {
        await page.route(`**/synthetic/A/${failedIndex}.svg`, route => failImage
          ? route.fulfill({ status: 503, contentType: "text/plain", body: "Synthetic image failure" })
          : route.continue());
        await clickAlbum(page, "A"); await requested(initial); await settle(page, initial); await readerTitle(page, "Album A");
        await holdSlideshowTimers(page);
        await page.locator(".gallery-reader-open").click();
        const play = page.getByRole("button", { name: "自动轮播", exact: true });
        const retry = page.getByRole("button", { name: "重试当前图片", exact: true });
        await play.press("Enter");
        for (let index = 1; index < failedIndex; index++) {
          await page.waitForFunction(() => __slideTimers.size === 1);
          await fireSlideshowTimer(page);
        }
        await retry.waitFor();
        assert.equal(await play.getAttribute("aria-pressed"), "false");
        assert.equal(await retry.evaluate(node => node === document.activeElement), true);
        assert.equal(await page.evaluate(() => __slideTimers.size), 0);
        failImage = false;
        await retry.click();
        await page.waitForFunction(() => !document.querySelector(".gallery-image-pager-stage")?.hasAttribute("aria-busy"));
        assert.equal(await play.isEnabled(), true);
        await play.click(); await page.waitForFunction(() => __slideTimers.size === 1);
        await page.locator(".gallery-image-overview-trigger").click();
        assert.equal(await page.locator(".gallery-image-pager-slideshow").getAttribute("aria-pressed"), "false");
        await page.keyboard.press("Escape");
        await play.click(); await page.waitForFunction(() => __slideTimers.size === 1);
        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", { value: true, configurable: true });
          document.dispatchEvent(new Event("visibilitychange"));
          delete document.hidden;
        });
        assert.equal(await play.getAttribute("aria-pressed"), "false");
        assert.equal(await page.evaluate(() => __slideTimers.size), 0);
      } finally {
        initial.release();
        await page.close();
      }
    });

    await run('pager fullscreen policy: denied native capability does not offer a broken action', async () => {
      fullscreenDenied = true;
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        assert.equal(await page.evaluate(() => document.fullscreenEnabled), false, 'the actual browser must enforce the synthetic document Permissions-Policy');
        const button = page.getByRole('button', { name: '全屏', exact: true });
        const offered = await button.isVisible();
        if (offered) { await button.click(); await tick(page); }
        console.log(JSON.stringify({ mode: 'gallery-fullscreen-policy', supported: false, offered, errors }));
        assert.equal(offered, false, 'a native policy-disabled fullscreen action must be hidden instead of producing an unhandled rejection');
        await page.keyboard.press('ArrowRight');
        assert.match(await page.locator('.gallery-image-pager-counter').textContent(), /第 2 \/ 160 张/);
      } finally { fullscreenDenied = false; full.release(); await page.close(); }
    });
    await run('pager fullscreen lifecycle: native entry and exit retain the actual image and reading controls', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('+'); await page.keyboard.press('+'); await pagerZoomReady(page);
        await page.evaluate(() => { window.__fsImage = document.querySelector('.gallery-image-pager-stage img'); window.__fsOverlay = document.querySelector('.gallery-image-pager'); document.querySelector('.gallery-image-pager-stage').scrollTop = 40; });
        const button = page.locator('[data-gallery-fullscreen]');
        const reads = countRequests(url => url.pathname.startsWith('/api/'));
        for (const active of [true, false]) {
          await button.click(); await page.waitForFunction(active => Boolean(document.fullscreenElement) === active, active); await tick(page);
          assert.equal(await page.evaluate(() => __fsImage === document.querySelector('.gallery-image-pager-stage img') && __fsOverlay === document.querySelector('.gallery-image-pager')), true);
          assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '150%');
          assert.match(await page.locator('.gallery-image-pager-counter').textContent(), /第 3 \/ 160 张/);
          assert.equal(await button.getAttribute('aria-pressed'), String(active));
          assert.equal(await button.evaluate(button => button === document.activeElement), true, 'native fullscreen must preserve the focused reader control');
          assert.equal(countRequests(url => url.pathname.startsWith('/api/')), reads);
        }
        await page.keyboard.press('ArrowRight'); assert.match(await page.locator('.gallery-image-pager-counter').textContent(), /第 4 \/ 160 张/);
        await page.keyboard.press('Escape'); assert.equal(await page.locator('.gallery-image-pager').count(), 0);
        assert.equal(await page.locator('.gallery-reader-open').evaluate(button => button === document.activeElement), true);
      } finally { full.release(); await page.close(); }
    });
    await run('pager fullscreen lifecycle: a rejected native transition can be retried in the same reader', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.setViewportSize({ width: 320, height: 640 });
        await page.evaluate(() => {
          const overlay = document.querySelector('.gallery-image-pager'), native = overlay.requestFullscreen.bind(overlay);
          window.__fsCalls = 0; window.__fsImage = overlay.querySelector('img');
          overlay.requestFullscreen = () => ++__fsCalls === 1 ? Promise.reject(new Error('Synthetic temporary fullscreen rejection')) : native();
        });
        const button = page.locator('[data-gallery-fullscreen]'); await button.click();
        await page.waitForFunction(() => document.querySelector('[data-gallery-fullscreen]').getAttribute('aria-busy') === 'false');
        assert.equal(await page.locator('.gallery-image-pager-fullscreen-status').evaluate(node => !node.hidden && node.textContent.includes('请重试')), true,
          'a fullscreen rejection needs visible retry feedback in the current reader');
        assert.equal(await button.evaluate(button => button === document.activeElement), true);
        assert.equal(await page.evaluate(() => __fsImage === document.querySelector('.gallery-image-pager-stage img')), true);
        const directory = path.join(root, '.codex-artifacts', 'gallery'); fs.mkdirSync(directory, { recursive: true });
        await page.screenshot({ path: path.join(directory, 'pager-fullscreen-error-320.png') });
        await button.click(); await page.waitForFunction(() => document.fullscreenElement === document.querySelector('.gallery-image-pager'));
        assert.equal(await page.locator('.gallery-image-pager-fullscreen-status').evaluate(node => node.hidden), true);
        await page.evaluate(() => { window.__fsExit = document.exitFullscreen.bind(document); document.exitFullscreen = () => Promise.reject(new Error('Synthetic temporary exit rejection')); });
        await button.click(); await page.waitForFunction(() => document.querySelector('[data-gallery-fullscreen]').getAttribute('aria-busy') === 'false');
        assert.equal(await page.locator('.gallery-image-pager-fullscreen-status').evaluate(node => !node.hidden), true);
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
        await page.evaluate(() => { document.exitFullscreen = __fsExit; });
        await button.click(); await page.waitForFunction(() => !document.fullscreenElement);
        assert.equal(await page.evaluate(() => __fsCalls), 2);
      } finally { full.release(); await page.close(); }
    });
    await run('pager fullscreen lifecycle: a pending native promise remains single flight and respects later focus', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.evaluate(() => {
          const overlay = document.querySelector('.gallery-image-pager'), native = overlay.requestFullscreen.bind(overlay), exit = document.exitFullscreen.bind(document);
          window.__fsCalls = window.__fsExits = 0;
          overlay.requestFullscreen = async () => { __fsCalls++; await native(); await new Promise(resolve => { window.__releaseFullscreen = resolve; }); };
          document.exitFullscreen = () => { __fsExits++; return exit(); };
        });
        const button = page.locator('[data-gallery-fullscreen]'); await button.click(); await page.waitForFunction(() => Boolean(window.__releaseFullscreen) && document.fullscreenElement === document.querySelector('.gallery-image-pager'));
        const rect = await button.boundingBox(); await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await page.keyboard.press('f'); await tick(page);
        assert.equal(await page.evaluate(() => __fsCalls === 1 && __fsExits === 0), true, 'a pending fullscreen request must not start another native enter or exit');
        await page.keyboard.press('+'); await page.locator('.gallery-image-pager-range').focus();
        await page.evaluate(() => __releaseFullscreen());
        await page.waitForFunction(() => document.querySelector('[data-gallery-fullscreen]').getAttribute('aria-busy') === 'false');
        assert.equal(await page.locator('.gallery-image-pager-range').evaluate(input => input === document.activeElement), true, 'late native completion must respect the newer focused control');
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '125%');
        assert.equal(await page.evaluate(() => document.fullscreenElement === document.querySelector('.gallery-image-pager')), true);
      } finally { await page.evaluate(() => window.__releaseFullscreen?.()).catch(() => {}); full.release(); await page.close(); }
    });
    for (const result of ['success', 'rejection']) await run(`pager fullscreen lifecycle: late ${result} preserves a newer reader`, async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.evaluate(result => {
          const overlay = document.querySelector('.gallery-image-pager'), native = overlay.requestFullscreen.bind(overlay);
          overlay.requestFullscreen = async () => {
            try { await native(); await new Promise((resolve, reject) => { window.__releaseOldFullscreen = () => result === 'success' ? resolve() : reject(new Error('Synthetic old fullscreen rejection')); }); }
            finally { window.__oldFullscreenSettled = true; }
          };
        }, result);
        await page.locator('[data-gallery-fullscreen]').click(); await page.waitForFunction(() => Boolean(window.__releaseOldFullscreen));
        await page.locator('.gallery-image-pager-top > button').click(); await page.waitForFunction(() => !document.fullscreenElement);
        if (result === 'rejection') { await page.locator('.gallery-reader-back').click(); await clickAlbum(page, 'B'); await readerTitle(page, 'Album B'); }
        await page.locator('.gallery-reader-open').click(); await page.locator('[data-gallery-fullscreen]').click();
        await page.waitForFunction(() => document.fullscreenElement === document.querySelector('.gallery-image-pager'));
        await page.keyboard.press('+'); await page.locator('.gallery-image-pager-counter').focus();
        await page.evaluate(() => { window.__newFullscreenReader = document.querySelector('.gallery-image-pager'); __releaseOldFullscreen(); });
        await page.waitForFunction(() => window.__oldFullscreenSettled); await tick(page);
        assert.equal(await page.evaluate(() => document.fullscreenElement === __newFullscreenReader && __newFullscreenReader === document.querySelector('.gallery-image-pager')), true,
          'an old fullscreen completion must not exit fullscreen owned by a newer reader');
        assert.equal(await page.locator('.gallery-image-pager-fullscreen-status').evaluate(node => node.hidden), true);
        assert.equal(await page.locator('.gallery-image-pager-counter').evaluate(button => button === document.activeElement), true);
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '125%');
      } finally { await page.evaluate(() => window.__releaseOldFullscreen?.()).catch(() => {}); full.release(); await page.close(); }
    });
    await run('pager fullscreen lifecycle: external fullscreen ownership remains untouched', async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.get('imageLimit') === 'all');
      try {
        await clickAlbum(page, 'A'); await readerTitle(page, 'Album A');
        await page.evaluate(() => { const button = document.createElement('button'); button.id = 'external-fullscreen'; button.textContent = 'Synthetic external fullscreen'; button.onclick = () => document.documentElement.requestFullscreen(); document.body.append(button); });
        await page.locator('#external-fullscreen').click(); await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
        await page.locator('.gallery-reader-open').click(); await requested(full);
        assert.equal(await page.locator('[data-gallery-fullscreen]').isVisible(), false);
        await page.keyboard.press('f'); await page.locator('.gallery-image-pager-top > button').click(); await tick(page);
        assert.equal(await page.evaluate(() => document.fullscreenElement === document.documentElement), true, 'closing an image reader must not exit fullscreen acquired outside that reader');
      } finally { full.release(); await page.close(); }
    });
    await run("photo reading resume follows scroll and single-page reading across reload", async () => {
      const page = await newPage({ real: true });
      const archive = { revision: "1".repeat(24), total: 210 };
      const shelf = page.locator(".gallery-photo-continue");
      const resume = page.locator('.gallery-photo-resume-button');
      try {
        await mockReadingArchive(page, archive);
        await clickAlbum(page, "A");
        await readerTitle(page, "Album A");
        assert.equal(await resume.count(), 0);
        await page.mouse.move(450, 420);
        await page.mouse.wheel(0, 2200);
        await page.waitForFunction(() => {
          const [saved] = JSON.parse(localStorage.getItem("fanhao.photo.readingPositions.v1:guest") || "[]");
          const current = Number(document.querySelector(".gallery-reader-progress")?.dataset.currentIndex);
          return current > 1 && saved?.id === "A" && saved.page === current;
        });
        const figures = page.locator(".gallery-reader-figure");
        const initial = await figures.count();
        await more(page);
        const later = page.locator(`.gallery-reader-figure[data-image-index="${initial + 3}"]`);
        await later.evaluate(figure => figure.scrollIntoView({ block: "start", behavior: "instant" }));
        await tick(page);
        await page.mouse.wheel(0, 1600);
        await page.waitForFunction(firstCount => {
          const [saved] = JSON.parse(localStorage.getItem("fanhao.photo.readingPositions.v1:guest") || "[]");
          return saved?.id === "A" && saved.page > firstCount;
        }, initial);

        await page.locator(".gallery-reader-open").click();
        await page.waitForFunction(total => document.querySelector(".gallery-image-pager-counter")?.textContent.includes(`/ ${total} 张`), archive.total);
        await page.keyboard.press("End");
        await page.waitForFunction(total => document.querySelector(".gallery-image-pager-counter")?.textContent === `第 ${total} / ${total} 张`, archive.total);
        await page.keyboard.press("Escape");
        await page.locator(".gallery-reader-back").click();
        assert.equal(await shelf.count(), 0, "catalogue does not render saved reading positions");

        await page.setViewportSize({ width: 360, height: 760 });
        await page.goto(`${base}/photo?photoView=albums`);
        await page.reload();
        await clickAlbum(page, "A");
        await readerTitle(page, "Album A");
        archive.error = "Synthetic reading catalog unavailable";
        await resume.click();
        await page.getByText(archive.error, { exact: true }).waitFor();
        assert.equal(await page.locator(".gallery-image-pager").count(), 0);
        assert.equal(await resume.isEnabled(), true);
        archive.error = "";
        await resume.click();
        await page.waitForFunction(total => document.querySelector(".gallery-image-pager-counter")?.textContent === `第 ${total} / ${total} 张`, archive.total);
        assert.equal(await page.locator(".gallery-image-pager-stage img").evaluate(img => new URL(img.src).pathname), `/synthetic/A/${archive.total}.svg`);
        await page.keyboard.press("Escape");
        await page.locator(".gallery-reader-back").click();
        await page.setExtraHTTPHeaders({ "X-Fixture-Owner": "account:reading-fixture" });
        await page.reload();
        await clickAlbum(page, "A");
        await readerTitle(page, "Album A");
        assert.equal(await resume.count(), 0, "another owner must not see guest reading positions");
      } finally { await page.close(); }
    });
    await run("photo reading resume updates when the pager closes", async () => {
      const page = await newPage({ real: true });
      const archive = { revision: "1".repeat(24), total: 6 };
      const resume = page.locator(".gallery-photo-resume-button");
      const openPager = page.locator(".gallery-reader-open");
      const pager = page.locator(".gallery-image-pager");
      const counter = pager.locator(".gallery-image-pager-counter");
      try {
        await mockReadingArchive(page, archive);
        await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        const viewer = await page.locator(".gallery-reader-images").elementHandle();
        assert.equal(await resume.count(), 0);
        await openPager.click();
        await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
        assert.equal(await counter.textContent(), "第 3 / 6 张");
        await page.keyboard.press("Escape");
        assert.equal(await resume.isVisible(), true, "the saved position must become available without remounting the album");
        assert.equal(await openPager.evaluate(button => button === document.activeElement), true);
        assert.equal(await viewer.evaluate(node => node.isConnected), true);
        await resume.click();
        assert.equal(await counter.textContent(), "第 3 / 6 张");
        await page.keyboard.press("Home");
        assert.equal(await counter.textContent(), "第 1 / 6 张");
        await pager.getByRole("button", { name: "返回", exact: true }).click();
        assert.equal(await resume.count(), 0, "returning to page one clears the resume control");
        assert.equal(await openPager.evaluate(button => button === document.activeElement), true);

        await openPager.click();
        await counter.click();
        const jump = pager.getByRole("textbox", { name: "目标图片序号" });
        await jump.fill("3"); await jump.press("Enter");
        assert.equal(await counter.textContent(), "第 3 / 6 张");
        await page.keyboard.press("Escape");
        assert.equal(await resume.isVisible(), true, "a page read again after clearing progress must be saved again");
        await resume.click();
        assert.equal(await counter.textContent(), "第 3 / 6 张");
      } finally { await page.close(); }
    });
    for (const intent of ["new pager progress", "new pager without a page change", "new inline progress", "new archive progress"]) {
      await run(`photo reading resume yields to ${intent} during its held catalog`, async () => {
        const page = await newPage({ real: true });
        const archive = { revision: "1".repeat(24), total: 210 };
        const key = "fanhao.photo.readingPositions.v1:guest";
        const original = { id: "A", title: "Album A", archive: archive.revision, page: archive.total };
        const requestedFull = Promise.withResolvers(), releaseFull = Promise.withResolvers();
        let fullReads = 0;
        const pager = page.locator(".gallery-image-pager"), resume = page.locator(".gallery-photo-resume-button");
        const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]").find(item => item.id === "A"), key);
        const seed = record => page.evaluate(([key, record]) => localStorage.setItem(key, JSON.stringify([record])), [key, record]);
        try {
          await mockReadingArchive(page, archive);
          await seed(original);
          archive.hold = async () => { fullReads++; requestedFull.resolve(); await releaseFull.promise; };
          await clickAlbum(page, "A");
          await readerTitle(page, "Album A");
          await resume.click();
          await requested({ requested: requestedFull.promise });

          if (intent.startsWith("new pager")) {
            await page.locator(".gallery-reader-open").click();
            await pager.waitFor();
            if (intent === "new pager progress") {
              await page.keyboard.press("ArrowRight");
              await page.keyboard.press("ArrowRight");
              await page.waitForFunction(() => document.querySelector(".gallery-image-pager-counter")?.textContent.startsWith("第 3 /"));
            }
            await page.keyboard.press("Escape");
            await pager.waitFor({ state: "detached" });
            assert.equal((await saved()).page, intent === "new pager progress" ? 3 : original.page);
          } else if (intent === "new inline progress") {
            await page.mouse.move(450, 420);
            await page.mouse.wheel(0, 2200);
            await page.waitForFunction(({ key, original }) => {
              const position = JSON.parse(localStorage.getItem(key) || "[]").find(item => item.id === "A");
              return position?.page > 1 && position.page < original;
            }, { key, original: original.page });
          } else {
            await seed({ ...original, archive: "2".repeat(24), page: 4 });
          }

          const latest = await saved();
          const focus = await page.evaluateHandle(() => document.activeElement);
          releaseFull.resolve();
          await page.waitForFunction(() => __transport.settled.some(entry => entry.url === "/api/photo-sets/A?imageLimit=all"));
          await tick(page);
          assert.equal(await pager.count(), 0, "a late resume must not reopen the pager after a newer reading action");
          assert.deepEqual(await saved(), latest, "a late resume must preserve the current stored position and archive");
          assert.equal(await focus.evaluate(node => node === document.activeElement), true, "the retired resume leaves the current native focus in place");
          assert.equal(fullReads, 1, "the pending resume and normal pager share one full catalog read");
          assert.equal(await page.locator(".gallery-photo-resume [role=status]").textContent(), "", "a superseded resume clears its own loading status after settlement");
          assert.equal(await resume.isEnabled(), true, "a new explicit resume remains available");

          if (intent === "new archive progress") {
            await page.locator(".gallery-reader-back").click();
            await page.locator(".gallery-card").first().waitFor();
            archive.revision = latest.archive;
            await clickAlbum(page, "A");
            await readerTitle(page, "Album A");
          }
          await resume.click();
          await page.waitForFunction(({ index, total }) => document.querySelector(".gallery-image-pager-counter")?.textContent === `第 ${index} / ${total} 张`,
            { index: latest.page, total: archive.total });
          assert.equal(fullReads, intent === "new archive progress" ? 2 : 1, "fresh explicit resume can reuse a catalog only within its archive mount");
          assert.deepEqual(await saved(), latest);
        } finally { releaseFull.resolve(); await page.close(); }
      });
    }
    await run("photo reading resume yields to Back and invalidates a replaced archive", async () => {
      const page = await newPage({ real: true });
      const archive = { revision: "1".repeat(24), total: 210 };
      const resume = page.locator(".gallery-photo-resume-button");
      const requestedFull = Promise.withResolvers();
      const releaseFull = Promise.withResolvers();
      try {
        await mockReadingArchive(page, archive);
        await page.evaluate(({ revision, total }) => localStorage.setItem("fanhao.photo.readingPositions.v1:guest",
          JSON.stringify([{ id: "A", title: "Album A", archive: revision, page: total }])), archive);
        await page.reload();
        archive.hold = async () => { requestedFull.resolve(); await releaseFull.promise; };
        await clickAlbum(page, "A");
        await readerTitle(page, "Album A");
        await resume.click();
        await requestedFull.promise;
        await page.locator(".gallery-reader-back").click();
        await page.locator(".gallery-card").first().waitFor();
        releaseFull.resolve();
        await page.waitForFunction(() => __transport.settled.some(entry => entry.url === "/api/photo-sets/A?imageLimit=all"));
        assert.equal(await page.locator(".gallery-image-pager").count(), 0);
        assert.equal(await page.locator(".gallery-reader-toolbar").count(), 0);

        archive.hold = null;
        archive.revision = "2".repeat(24);
        await clickAlbum(page, "A");
        await readerTitle(page, "Album A");
        await page.getByText("套图已变化，已清除旧阅读位置", { exact: true }).waitFor();
        assert.equal(await page.locator(".gallery-photo-resume-button").count(), 0);
        assert.equal(await page.locator(".gallery-image-pager").count(), 0);
        await page.locator(".gallery-reader-back").click();
        await page.locator(".gallery-card").first().waitFor();
        assert.equal(await page.locator(".gallery-photo-continue").count(), 0);
      } finally { releaseFull.resolve(); await page.close(); }
    });
    for (const error of ["", "old reader error"]) {
      await run(`host late album ${error ? "error" : "success"}`, async () => {
        const page = await newPage({ real: true });
        try {
          const late = hold(url => url.pathname === "/api/photo-sets/A", error);
          await clickAlbum(page, "A"); await requested(late); await clickAlbum(page, "B"); await readerTitle(page, "Album B"); await settle(page, late);
          assert.equal(await page.locator(".gallery-reader-title strong").textContent(), "Album B");
          assert.match(page.url(), /\/photo\/set\/B/, "stale album must not rewrite the actual standalone route");
          assert(!(await page.locator("#workGrid").textContent()).includes("old reader error"));
          assert(await page.evaluate(() => __transport.aborted.length > 0), "new intent must abort even when the transport ignores the signal");
        } finally { await page.close(); }
      });
      await run(`host back late pagination ${error ? "error" : "success"}`, async () => {
        const page = await newPage({ real: true });
        try {
          await clickAlbum(page, "A"); await readerTitle(page, "Album A");
          const late = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.has("imageOffset"), error);
          await more(page); await requested(late); await page.locator(".gallery-reader-back").click(); await page.locator(".gallery-card").first().waitFor(); await settle(page, late);
          assert.equal(await page.locator(".gallery-reader-title").count(), 0, "back must not be undone by late pagination");
          assert(!(await page.locator("#workGrid").textContent()).includes("old reader error")); assert.equal(new URL(page.url()).pathname, "/photo/albums");
        } finally { await page.close(); }
      });
      await run(`pagination owner and finally ${error ? "error" : "success"}`, async () => {
        const page = await newPage();
        try {
          await open(page, "A"); const old = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.has("imageOffset"), error);
          await more(page); await requested(old); await open(page, "B");
          const current = hold(url => url.pathname === "/api/photo-sets/B" && url.searchParams.has("imageOffset"));
          await more(page); await requested(current); await settle(page, old);
          assert.deepEqual(await page.evaluate(() => ({ id: fixture.state.gallery.album.id, count: fixture.state.gallery.album.images.length, status: fixture.state.gallery.status, disabled: document.querySelector(".gallery-more").disabled })),
            { id: "B", count: 160, status: "正在继续读取图片", disabled: true }, "old finally/error must not clear the current loading owner");
          await settle(page, current); assert.equal(await page.evaluate(() => fixture.state.gallery.album.images.length), 320); assert.equal(await page.locator(".gallery-more").isDisabled(), false);
        } finally { await page.close(); }
      });
    }
    await run("normal transport abort", async () => {
      const page = await newPage({ ignoreAbort: false });
      try {
        const old = hold(url => url.pathname === "/api/photo-sets/A");
        await page.evaluate(() => { fixture.pending = fixture.page.openPhotoSet("A"); }); await requested(old); await open(page, "B"); await page.evaluate(() => fixture.pending);
        assert.equal(await page.evaluate(() => fixture.state.gallery.album.id), "B"); await until(() => old.closed, "aborted transport must close"); old.release();
      } finally { await page.close(); }
    });
    for (const summaryError of ["", "obsolete summary failure"]) for (const readerState of ["pending", "failed", "loaded"]) {
      await run(`late summary ${summaryError ? "failure" : "success"} preserves ${readerState} reader status`, async () => {
        const page = await newPage();
        const summary = hold(url => url.pathname === "/api/image-library/summary", summaryError);
        const current = hold(url => url.pathname === "/api/photo-sets/B", readerState === "failed" ? "current reader failure" : "");
        try {
          await page.evaluate(() => { fixture.summaryTask = fixture.page.loadImageLibrary({ reload: true }); });
          await requested(summary);
          await page.evaluate(() => { fixture.readerTask = fixture.page.openPhotoSet("B"); });
          await requested(current);
          if (readerState !== "pending") { await settle(page, current); await page.evaluate(() => fixture.readerTask); }
          const expectedStatus = readerState === "pending" ? "正在读取套图" : readerState === "failed" ? "current reader failure" : "";
          assert.equal(await page.evaluate(() => fixture.state.gallery.status), expectedStatus);
          await settle(page, summary); await page.evaluate(() => fixture.summaryTask);
          assert.equal(await page.evaluate(() => fixture.state.gallery.status), expectedStatus, "summary completion cannot own a newer reader's status");
          if (readerState !== "loaded") assert.equal(await page.locator(".gallery-status").textContent(), expectedStatus);
          assert.equal(await page.evaluate(() => fixture.state.gallery.loading), false);
          if (!summaryError) assert.equal(await page.evaluate(() => fixture.state.gallery.data.scannedAt), "synthetic", "reader ownership must not discard fresh library metadata");
          await page.evaluate(() => fixture.page.loadImageLibrary());
          assert.equal(await page.evaluate(() => fixture.state.gallery.status), expectedStatus, "cached library metadata must also preserve reader status");
          if (readerState === "pending") { await settle(page, current); await page.evaluate(() => fixture.readerTask); }
          if (readerState !== "failed") assert.equal(await page.evaluate(() => fixture.state.gallery.album.id), "B");
        } finally { summary.release(); current.release(); await page.close(); }
      });
    }
    await run("library summary still owns list status and all gallery modes", async () => {
      const page = await newPage();
      try {
        for (const mode of ["photo", "manga", "western", "media", "movie", "tv"]) {
          await page.evaluate(value => { fixture.page.resetReader(); fixture.state.gallery.mode = value; return fixture.page.loadImageLibrary({ reload: true }); }, mode);
          assert.equal(await page.evaluate(() => fixture.state.gallery.status), "索引 synthetic");
        }
        const summary = hold(url => url.pathname === "/api/image-library/summary", "current summary failure");
        await page.evaluate(() => { fixture.summaryTask = fixture.page.loadImageLibrary({ reload: true }); });
        await requested(summary); await settle(page, summary); await page.evaluate(() => fixture.summaryTask);
        assert.equal(await page.evaluate(() => fixture.state.gallery.status), "current summary failure");
      } finally { await page.close(); }
    });
    await run("summary started during a pending reader preserves its status", async () => {
      const page = await newPage();
      const current = hold(url => url.pathname === "/api/photo-sets/B");
      const summary = hold(url => url.pathname === "/api/image-library/summary");
      try {
        await page.evaluate(() => { fixture.readerTask = fixture.page.openPhotoSet("B"); });
        await requested(current);
        await page.evaluate(() => { fixture.summaryTask = fixture.page.loadImageLibrary({ reload: true }); });
        await requested(summary);
        assert.equal(await page.locator(".gallery-status").textContent(), "正在读取套图", "starting a background summary must not take the reader's loading surface");
        await settle(page, summary); await page.evaluate(() => fixture.summaryTask);
        assert.equal(await page.locator(".gallery-status").textContent(), "正在读取套图");
        await settle(page, current); await page.evaluate(() => fixture.readerTask);
        assert.equal(await page.evaluate(() => fixture.state.gallery.album.id), "B");
      } finally { current.release(); summary.release(); await page.close(); }
    });
    await run("inactive gallery ignores its delayed summary callback", async () => {
      const page = await newPage();
      try {
        const before = countRequests(url => url.pathname === "/api/image-library/summary");
        await page.evaluate(async () => {
          const original = window.setTimeout;
          let delayed;
          window.setTimeout = (callback, delay, ...args) => delay === 1000 ? (delayed = callback, 0) : original(callback, delay, ...args);
          try {
            fixture.state.gallery.data = null;
            fixture.state.gallery.mode = "media";
            fixture.page.enter({ skipRoute: true });
            if (!delayed) throw new Error("expected delayed media summary");
            // Controller lifecycle double: actual cross-product navigation
            // unloads the document and is outside this callback-level check.
            fixture.state.activeView = "novels";
            fixture.page.resetReader();
            delayed();
            await fixture.page.loadImageLibrary({ reload: true });
          } finally { window.setTimeout = original; }
        });
        await tick(page);
        assert.equal(countRequests(url => url.pathname === "/api/image-library/summary"), before);
      } finally { await page.close(); }
    });
    await run("same album reopened generation", async () => {
      const page = await newPage();
      try {
        await open(page, "A"); const old = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.has("imageOffset"), "old reader error");
        await more(page); await requested(old); await page.locator(".gallery-reader-back").click(); await open(page, "A");
        const current = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.has("imageOffset")); await more(page); await requested(current);
        await settle(page, old); assert.equal(await page.locator(".gallery-more").isDisabled(), true);
        assert.equal(await page.evaluate(() => fixture.state.gallery.status), "正在继续读取图片"); assert.equal(await page.evaluate(() => fixture.state.gallery.album.images.length), 160);
        await settle(page, current); assert.equal(await page.evaluate(() => fixture.state.gallery.album.images.length), 320);
      } finally { await page.close(); }
    });
    await run("shared reader album manga gallery navigation", async () => {
      const page = await newPage();
      try {
        const oldAlbum = hold(url => url.pathname === "/api/photo-sets/A"); await page.evaluate(() => { fixture.page.openPhotoSet("A"); }); await requested(oldAlbum);
        await page.evaluate(() => { fixture.state.gallery.mode = "manga"; return fixture.page.openMangaComic("C"); }); await settle(page, oldAlbum);
        assert.deepEqual(await page.evaluate(() => [fixture.state.gallery.album, fixture.state.gallery.comic.id, fixture.state.gallery.chapter.index]), [null, "C", 1]);
        const oldChapter = hold(url => url.pathname === "/api/manga/C/chapters/2", "old chapter error"); await page.evaluate(() => { fixture.page.openMangaChapter(2); }); await requested(oldChapter);
        await page.evaluate(() => { fixture.state.gallery.mode = "western"; return fixture.page.openGalleryMedia("W"); }); await settle(page, oldChapter);
        assert.deepEqual(await page.evaluate(() => [fixture.state.gallery.comic, fixture.state.gallery.chapter, fixture.state.gallery.media.id, fixture.state.gallery.status]), [null, null, "W", ""]);
        const oldMedia = hold(url => url.pathname === "/api/gallery-media/Movie"); await page.evaluate(() => { fixture.page.openGalleryMedia("Movie"); }); await requested(oldMedia);
        await page.evaluate(() => { fixture.state.gallery.mode = "photo"; return fixture.page.openPhotoSet("B"); }); await settle(page, oldMedia);
        assert.equal(await page.evaluate(() => fixture.state.gallery.album.id), "B"); assert(!page.url().includes("player.html"), "old movie must not redirect the album");
      } finally { await page.close(); }
    });
    await run("chapter and directory late responses", async () => {
      const page = await newPage();
      try {
        await page.evaluate(() => { fixture.state.gallery.mode = "manga"; return fixture.page.openMangaComic("C"); });
        const old = hold(url => url.pathname === "/api/manga/C/chapters/1"); await page.evaluate(() => { fixture.page.openMangaChapter(1); }); await requested(old);
        await page.evaluate(() => fixture.page.openMangaChapter(2)); await settle(page, old); assert.equal(await page.evaluate(() => fixture.state.gallery.chapter.index), 2);
        const lateComic = hold(url => url.pathname === "/api/manga/D"); await page.evaluate(() => { fixture.page.openMangaComic("D"); }); await requested(lateComic);
        await page.evaluate(() => { fixture.page.resetReader(); fixture.renderer.renderView(); }); const before = countRequests(url => url.pathname.startsWith("/api/manga/D/chapters/")); await settle(page, lateComic);
        assert.equal(await page.evaluate(() => fixture.state.gallery.comic), null); assert.equal(countRequests(url => url.pathname.startsWith("/api/manga/D/chapters/")), before, "late directory must not launch a chapter");
      } finally { await page.close(); }
    });
    for (const [count, observer, targets] of [[1000, true, [200, 400, 800]], [300, false, [50, 150, 250]]]) await run(`reader loading reaches visible images after long scrolls ${observer ? "observer" : "fallback"}`, async () => {
      const page = await newPage({ observer });
      try {
        const imageReads = countRequests(url => /^\/synthetic\/A\/\d+\.svg$/.test(url.pathname));
        await open(page, 'A');
        await page.evaluate(count => {
          fixture.state.gallery.album = { ...fixture.state.gallery.album, images: Array.from({ length: count }, (_, index) => ({ index: index + 1, name: `Synthetic ${index + 1}`, url: `/synthetic/A/${index + 1}.svg` })) };
          fixture.renderer.renderView();
        }, count);
        await page.waitForFunction(visibleReaderImage);
        const viewer = await page.locator('.gallery-reader-images').elementHandle();
        for (const target of targets) {
          await page.locator(`.gallery-reader-figure[data-image-index="${target}"]`).scrollIntoViewIfNeeded();
          const visible = await waitForVisibleReaderImage(page);
          const pending = await page.evaluate(() => [...document.querySelectorAll('[data-gallery-loading="1"]')].map(figure => figure.dataset.imageIndex));
          console.log(JSON.stringify({ mode: 'photo-reader-visible-loading', observer, target, visible, pending }));
          assert(visible, "long scrolling must decode an actually visible image instead of stalling behind native-lazy queue slots");
          await page.locator(`.gallery-reader-figure[data-image-index="${visible.index}"] img`).evaluate(image => image.decode());
          assert.equal(await viewer.evaluate(node => node.isConnected && node === document.querySelector('.gallery-reader-images')), true);
        }
        const requestedImages = countRequests(url => /^\/synthetic\/A\/\d+\.svg$/.test(url.pathname)) - imageReads;
        assert(requestedImages <= 4 + targets.length * 16, "long scrolling must retain the application preload window instead of loading the whole album");
        console.log(JSON.stringify({ mode: 'photo-reader-request-budget', observer, pages: count, requestedImages }));
        await viewer.dispose();
      } finally { await page.close(); }
    });
    await run("reader loading reaches visible images after delayed scroll notifications", async () => {
      const page = await newPage({ real: true });
      try {
        // Collect real intersections while the viewport moves, then deliver
        // them in order in one turn. Earlier windows are already far away
        // when their requests take slots in the application queue.
        await page.evaluate(() => {
          window.readerBatches = [];
          window.IntersectionObserver = class extends window.IntersectionObserver {
            constructor(callback, options) {
              super((entries, observer) => {
                if (window.deferReader && entries.some(entry => entry.target.classList.contains("gallery-reader-figure"))) {
                  window.readerBatches.push({ entries, deliver: () => callback(entries, observer) });
                } else callback(entries, observer);
              }, options);
            }
          };
        });
        await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        await page.waitForFunction(visibleReaderImage);
        await page.evaluate(() => { window.deferReader = true; });
        for (const index of [20, 40, 60, 80, 100]) {
          await page.locator(`.gallery-reader-figure[data-image-index="${index}"]`).evaluate(figure => figure.scrollIntoView({ block: "center", behavior: "instant" }));
          await page.waitForFunction(index => window.readerBatches.some(({ entries }) =>
            entries.some(entry => entry.isIntersecting && Number(entry.target.dataset.imageIndex) === index)), index, { timeout: 5000 });
        }
        await page.evaluate(() => {
          window.deferReader = false;
          for (const batch of window.readerBatches.splice(0)) batch.deliver();
        });
        const visible = await waitForVisibleReaderImage(page);
        assert(visible, "late preload notifications must not block a visible image behind native-lazy queue slots");
        assert(Number(visible.index) > 90, "the decoded image must belong to the final viewport");
        await page.locator(`.gallery-reader-figure[data-image-index="${visible.index}"] img`).evaluate(image => image.decode());
      } finally { await page.close(); }
    });
    for (const observer of [true, false]) await run(`reader loading discards queued images after fast jumps ${observer ? "observer" : "fallback"}`, async () => {
      const page = await newPage({ real: true, observer });
      const first = hold(url => url.pathname === "/synthetic/A/1.svg");
      const abandoned = url => {
        const index = Number(/^\/synthetic\/A\/(\d+)\.svg$/.exec(url.pathname)?.[1]);
        return index >= 10 && index < 70;
      };
      const before = countRequests(abandoned);
      const jump = index => page.locator(`.gallery-reader-figure[data-image-index="${index}"]`).evaluate(figure => figure.scrollIntoView({ block: "center", behavior: "instant" }));
      const figureLoaded = index => page.waitForFunction(index => {
        const figure = document.querySelector(`.gallery-reader-figure[data-image-index="${index}"]`);
        const image = figure?.querySelector("img");
        return figure?.classList.contains("loaded") && image.complete && image.naturalWidth > 0;
      }, index, { timeout: 5000 });
      try {
        await clickAlbum(page, "A"); await readerTitle(page, "Album A"); await requested(first);
        for (const index of [20, 40, 60, 80]) {
          await jump(index);
          await page.waitForFunction(index => document.querySelector(`.gallery-reader-figure[data-image-index="${index}"]`)?.dataset.galleryQueued === "1", index);
        }
        assert.equal(countRequests(abandoned), before, "the held startup image must keep the visited windows pending");
        first.release();
        await figureLoaded(80);
        const staleReads = countRequests(abandoned) - before;
        console.log(`GALLERY_QUEUED_IMAGE_MEASUREMENT ${JSON.stringify({ observer, staleReads })}`);
        assert.equal(staleReads, 0, "leaving a preload window must discard its unstarted full-size requests");
        await jump(40);
        await figureLoaded(40);
        assert(countRequests(abandoned) > before, "returning to a discarded window must queue and decode its images again");
      } finally { first.release(); await page.close(); }
    });
    await run("reader fallback window bounds live geometry work on long galleries", async () => {
      const page = await newPage({ real: true, observer: false });
      const firstCount = 1000, appendCount = 160;
      const initial = hold(url => url.pathname === "/api/photo-sets/A" && !url.searchParams.has("imageOffset"), "",
        { album: album("A", 0, firstCount) });
      const appended = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageOffset") === String(firstCount), "",
        { album: { ...album("A", firstCount, appendCount), imageOffset: firstCount } });
      const firstImage = hold(url => url.pathname === "/synthetic/A/1.svg");
      const sampleWindows = moves => page.evaluate(moves => {
        const viewer = document.querySelector(".gallery-reader-images");
        const figures = [...viewer.querySelectorAll(".gallery-reader-figure[data-gallery-src]")];
        const nativeRect = Element.prototype.getBoundingClientRect;
        const nativeFrame = window.requestAnimationFrame;
        const rect = element => nativeRect.call(element);
        const figureSet = new Set(figures);
        const frames = [];
        let reads = 0, frameId = 0;
        Element.prototype.getBoundingClientRect = function (...args) {
          if (figureSet.has(this)) reads++;
          return nativeRect.apply(this, args);
        };
        window.requestAnimationFrame = callback => { frames.push(callback); return ++frameId; };
        try {
          return moves.map(({ index, ratio = 0.5, edge, delta = 0 }) => {
            viewer.style.removeProperty("transform");
            const figure = figures[index - 1];
            const previous = rect(figure);
            const cutoff = edge === "bottom" ? -420 : innerHeight + 420;
            const offset = edge ? previous[edge] - cutoff : previous.top + previous.height * ratio - innerHeight / 2;
            scrollTo({ top: scrollY + offset, behavior: "instant" });
            if (edge) viewer.style.transform = `translateY(${cutoff + delta - rect(figure)[edge]}px)`;
            reads = 0;
            window.dispatchEvent(new Event("scroll"));
            const callbacks = frames.splice(0);
            for (const callback of callbacks) callback(performance.now());
            const boxes = figures.map(rect);
            const expected = figures.slice(3).filter((_item, offset) => {
              const box = boxes[offset + 3];
              return box.top <= innerHeight + 420 && box.bottom >= -420;
            }).map(item => Number(item.dataset.imageIndex));
            return { index, edge, delta, exact: edge && boxes[index - 1][edge] - cutoff,
              callbacks: callbacks.length, reads, expected,
              actual: figures.slice(3).filter(item => item.dataset.galleryQueued === "1").map(item => Number(item.dataset.imageIndex)),
              startup: figures.slice(0, 3).map(item => item.dataset.galleryLoading === "1" || item.dataset.galleryQueued === "1"),
              monotone: boxes.every((box, i) => i === 0 || box.top >= boxes[i - 1].top && box.bottom >= boxes[i - 1].bottom) };
          });
        } finally {
          viewer.style.removeProperty("transform");
          Element.prototype.getBoundingClientRect = nativeRect;
          window.requestAnimationFrame = nativeFrame;
        }
      }, moves);
      try {
        await clickAlbum(page, "A"); await requested(initial); await settle(page, initial);
        await readerTitle(page, "Album A"); await requested(firstImage); await tick(page);
        await page.locator(".gallery-reader-images").evaluate(viewer => { window.__fallbackMeasuredViewer = viewer; });
        const desktopSamples = await sampleWindows([
          { index: 500 }, { index: 500, ratio: 0.51 }, { index: 500, ratio: 0.49 }, { index: 898 }, { index: 110 },
          { index: 32, edge: "bottom" }, { index: 32, edge: "bottom", delta: -1 },
          { index: 36, edge: "top" }, { index: 36, edge: "top", delta: 1 }
        ]);
        await page.locator(".gallery-more").evaluate(button => button.click()); await requested(appended); await settle(page, appended);
        assert.equal(await page.locator(".gallery-reader-figure").count(), firstCount + appendCount);
        assert.equal(await page.locator(".gallery-reader-images").evaluate(viewer => viewer === window.__fallbackMeasuredViewer), true,
          "appending fallback images keeps the original reader and its render scope");
        await page.setViewportSize({ width: 390, height: 820 }); await tick(page);
        const narrowSamples = await sampleWindows([{ index: 1127 }, { index: 1127, ratio: 0.54 }, { index: 702 }, { index: 1127 }]);
        const samples = [...desktopSamples, ...narrowSamples];
        for (const sample of samples) {
          assert(sample.callbacks >= 2 && sample.reads > 0, `sample ${sample.index} must exercise real scroll frame handlers`);
          assert(sample.monotone, `sample ${sample.index} must retain actual ordered figure edges`);
          assert.deepEqual(sample.actual, sample.expected, `fallback preload set must match live bounds at ${sample.index} ${sample.edge || ""} ${sample.delta}`);
          assert.deepEqual(sample.startup, [true, true, true], "deep jumps and resize must preserve the protected startup requests");
          if (sample.edge) {
            assert.equal(sample.exact, sample.delta, `test must position ${sample.edge} at window edge + ${sample.delta}px`);
            assert.equal(sample.actual.includes(sample.index), sample.delta === 0, "an exact boundary must be included and its off-window neighbor excluded");
          }
        }
        firstImage.release();
        await page.waitForFunction(() => document.querySelector('.gallery-reader-figure[data-image-index="1127"]')?.classList.contains("loaded"), null, { timeout: 5000 });
        console.log(`GALLERY_FALLBACK_GEOMETRY ${JSON.stringify({ firstCount, appendedCount: firstCount + appendCount,
          rectangles: { desktop: desktopSamples.map(sample => sample.reads), narrow: narrowSamples.map(sample => sample.reads) } })}`);
        assert(samples.every(sample => sample.reads <= 48), "fallback scroll frames must use bounded live figure geometry, including the progress frame");
      } finally { initial.release(); appended.release(); firstImage.release(); await page.close(); }
    });
    await run("reader fallback window retires an off-window image after a late decode", async () => {
      const page = await newPage({ real: true, observer: false });
      const heldImage = hold(url => url.pathname === "/synthetic/A/80.svg");
      const figure = page.locator('.gallery-reader-figure[data-image-index="80"]');
      const imageState = () => figure.evaluate(figure => ({
        distance: figure.getBoundingClientRect().top - innerHeight,
        loading: figure.dataset.galleryLoading === "1", loaded: figure.classList.contains("loaded"),
        source: figure.querySelector("img").getAttribute("src")
      }));
      try {
        await page.setViewportSize({ width: 390, height: 820 });
        await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        await page.waitForFunction(visibleReaderImage);
        await figure.evaluate(figure => figure.scrollIntoView({ block: "center", behavior: "instant" }));
        await requested(heldImage);
        const placeOutside = async () => {
          await figure.evaluate(figure => scrollTo({ top: scrollY + figure.getBoundingClientRect().top - innerHeight - 900, behavior: "instant" }));
          await page.waitForFunction(() => [...document.querySelectorAll('.gallery-reader-figure[data-gallery-loading="1"]')]
            .every(figure => figure.dataset.imageIndex === "80"), null, { timeout: 5000 });
          await tick(page);
        };
        await placeOutside();
        // Earlier placeholders can change height when their loads finish on the first move.
        await placeOutside();
        const pending = await imageState();
        assert(pending.distance > 420 && pending.distance <= 1400,
          `the held image must be outside the fallback window but inside the shared settle range; distance was ${pending.distance}px`);
        assert(pending.loading && pending.source, "retiring a viewport must preserve a physical image load already in flight");
        heldImage.release();
        await page.waitForFunction(() => {
          const figure = document.querySelector('.gallery-reader-figure[data-image-index="80"]');
          return figure?.classList.contains("loaded") && figure.querySelector("img").naturalWidth > 0;
        }, null, { timeout: 5000 });
        const decoded = await imageState();
        assert(decoded.loaded && decoded.distance > 420 && decoded.distance <= 1400, "a late decode remains retained until the next fallback check");
        await page.evaluate(() => window.dispatchEvent(new Event("scroll"))); await tick(page);
        const retired = await imageState();
        assert(!retired.loaded && !retired.loading && retired.source === null,
          "the next fallback frame must release a decoded image outside its narrower window");
      } finally { heldImage.release(); await page.close(); }
    });
    await run("reader fallback window cancels its queued check when leaving", async () => {
      const page = await newPage({ observer: false });
      try {
        await open(page, "A"); await page.waitForFunction(visibleReaderImage); await tick(page);
        const result = await page.evaluate(async () => {
          const viewer = document.querySelector(".gallery-reader-images");
          const oldFigures = new Set(viewer.querySelectorAll(".gallery-reader-figure"));
          const nativeRect = Element.prototype.getBoundingClientRect;
          let retiredReads = 0;
          Element.prototype.getBoundingClientRect = function (...args) {
            if (oldFigures.has(this) && !viewer.isConnected) retiredReads++;
            return nativeRect.apply(this, args);
          };
          try {
            window.dispatchEvent(new Event("scroll"));
            document.querySelector(".gallery-reader-back").click();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return { detached: !viewer.isConnected, retiredReads };
          } finally { Element.prototype.getBoundingClientRect = nativeRect; }
        });
        assert(result.detached, "the old reader must leave before the scheduled viewport check");
        assert.equal(result.retiredReads, 0, "leaving the reader must cancel the fallback check before it measures retired figures");
      } finally { await page.close(); }
    });
    for (const [count, observer] of [[1000, true], [300, false]]) await run(`reader width ${count} pages preserves images focus and loader ${observer ? "observer" : "fallback"}`, async () => {
      const page = await newPage({ observer });
      try {
        await open(page, "A");
        await page.evaluate(count => {
          fixture.state.gallery.album = { ...fixture.state.gallery.album, images: Array.from({ length: count }, (_, i) => ({ index: i + 1, name: `Synthetic ${i + 1}`, url: `/synthetic/A/${i + 1}.svg` })) };
          fixture.renderer.renderView();
        }, count);
        await page.waitForFunction(() => document.querySelector('.gallery-reader-figure')?.classList.contains('loaded'));
        await page.evaluate(() => scrollTo(0, 500)); await tick(page);
        await page.evaluate(() => {
          fixture.widthSnapshot = { viewer: document.querySelector('.gallery-reader-images'), figures: [...document.querySelectorAll('.gallery-reader-figure')], images: [...document.querySelectorAll('.gallery-reader-figure img')], observer: __readerObservers.at(-1), buttons: [...document.querySelectorAll('.gallery-reader-fit-group button')] };
          fixture.widthWork = { elements: 0, images: 0 }; const create = document.createElement.bind(document);
          document.createElement = (tag, ...args) => { fixture.widthWork.elements++; if(String(tag).toLowerCase() === 'img') fixture.widthWork.images++; return create(tag, ...args); };
        });
        const apiReads = countRequests(url => url.pathname.startsWith('/api/'));
        const firstReads = countRequests(url => url.pathname === '/synthetic/A/1.svg');
        for (const [fit, name] of [[false, "原始大小"], [true, "适应宽度"]]) {
          const button = page.getByRole('button', { name, exact: true }); await button.evaluate(node => node.focus({ preventScroll: true }));
          const before = await page.locator('.gallery-reader-figure').first().evaluate(node => ({ top: node.getBoundingClientRect().top, width: node.querySelector('img').getBoundingClientRect().width }));
          await page.evaluate(() => { fixture.widthWork.elements = fixture.widthWork.images = 0; });
          await button.press('Enter'); await tick(page);
          const after = await page.evaluate(() => ({ viewer: fixture.widthSnapshot.viewer === document.querySelector('.gallery-reader-images'), figures: fixture.widthSnapshot.figures.every(node => node.isConnected), images: fixture.widthSnapshot.images.every(node => node.isConnected), focused: fixture.widthSnapshot.buttons.includes(document.activeElement), elements: fixture.widthWork.elements, createdImages: fixture.widthWork.images, className: document.querySelector('.gallery-reader-images').className, top: document.querySelector('.gallery-reader-figure').getBoundingClientRect().top, width: document.querySelector('.gallery-reader-figure img').getBoundingClientRect().width, observer: fixture.widthSnapshot.observer === __readerObservers.at(-1) && !fixture.widthSnapshot.observer?.disconnected }));
          console.log(JSON.stringify({ mode: 'photo-reader-width', count, fit, before, after }));
          assert.equal(after.viewer && after.figures && after.images && after.focused, true, "width switching must preserve mounted images, toolbar focus and the reader loader");
          assert.equal(after.elements, 0, "width switching must create zero replacement elements");
          assert.equal(after.createdImages, 0);
          assert(Math.abs(after.top - before.top) < 2, "width switching must keep the current reading anchor");
          if (observer) assert.equal(after.observer, true);
          assert.equal(await button.getAttribute('aria-pressed'), 'true');
          assert.equal(countRequests(url => url.pathname.startsWith('/api/')), apiReads);
          assert.equal(countRequests(url => url.pathname === '/synthetic/A/1.svg'), firstReads, "width switching must not request the current image again");
          assert.equal(await page.evaluate(() => fixture.state.gallery.fitWidth), fit);
          assert.equal(after.className.includes(fit ? 'fit-width' : 'natural-width'), true);
          assert(fit ? after.width > before.width : after.width < before.width);
        }
      } finally { await page.close(); }
    });
    for (const [observer, pendingFrame] of [[true, false], [false, false], [true, true]]) await run(
      pendingFrame ? "reader width pending progress frame before resize"
        : `reader width live viewport retains photo, ratio and stored position ${observer ? "observer" : "fallback"}`, async () => {
      const page = await newPage({ real: true, observer, clock: true });
      const delayed = Promise.withResolvers();
      let waitForScroll = false;
      // Network idle can precede an observer callback or a cached image's
      // decode. Wait for the grid itself, independently of progress UI/storage.
      const settleLayout = () => page.evaluate(async () => {
        const root = document.querySelector(".gallery-reader-images");
        let previous, stable = 0;
        for (let frame = 0; frame < 240; frame++) {
          await new Promise(requestAnimationFrame);
          const layout = [scrollY, root.scrollHeight, ...Array.from(root.querySelectorAll(".loaded"), node => node.dataset.imageIndex)].join("/");
          stable = layout === previous && !root.querySelector("[data-gallery-loading], [data-gallery-queued]") ? stable + 1 : 0;
          if (stable >= 5) return;
          previous = layout;
        }
        throw new Error("photo grid did not settle");
      });
      const position = () => page.evaluate(() => {
        const line = innerHeight * .46;
        const current = [...document.querySelectorAll(".gallery-reader-figure")].find(figure => figure.getBoundingClientRect().bottom >= line);
        const rect = current.getBoundingClientRect();
        const saved = JSON.parse(localStorage.getItem("fanhao.photo.readingPositions.v1:guest") || "[]")[0];
        return { index: Number(current.dataset.imageIndex), ratio: (line - rect.top) / rect.height,
          shown: Number(document.querySelector(".gallery-reader-progress").dataset.currentIndex), stored: saved?.page };
      });
      try {
        await mockReadingArchive(page, { revision: "1".repeat(24), total: 40 });
        if (pendingFrame) await page.evaluate(() => {
          // Register before opening the reader. Run the queued scroll frame
          // with the new dimensions just before the reader receives resize.
          window.__pendingReaderFrames = [];
          window.addEventListener("resize", () => {
            for (const callback of window.__pendingReaderFrames.splice(0)) callback(performance.now());
          });
        });
        await page.route(/\/synthetic\/A\/\d+\.svg(?:\?|$)/, async route => {
          if (waitForScroll) await delayed.promise;
          await route.continue();
        });
        await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        await settleLayout();
        waitForScroll = true;
        await page.mouse.move(290, 410); await page.mouse.wheel(0, 7500);
        await page.waitForFunction(() => scrollY > 5000 && document.querySelector(".gallery-reader-figure[data-gallery-loading]"), null, { timeout: 5000 });
        await tick(page); await page.clock.fastForward(1600);
        delayed.resolve();
        await settleLayout();
        const before = await position();
        assert(before.index > 2 && before.index < 35);
        assert.equal(before.shown, before.index, "the toolbar must catch up after neighboring images settle");
        assert.equal(before.stored, before.index, "the saved photo must match the end of the wheel gesture");
        for (const [width, height] of [[390, 844], [844, 390], [390, 844], [1280, 900]]) {
          if (pendingFrame) await page.evaluate(() => {
            const frame = window.requestAnimationFrame;
            window.requestAnimationFrame = callback => -window.__pendingReaderFrames.push(callback);
            try { window.dispatchEvent(new Event("scroll")); }
            finally { window.requestAnimationFrame = frame; }
          });
          await page.setViewportSize({ width, height }); await settleLayout();
          const after = await position();
          console.log("MEASURE photo viewport", JSON.stringify({ width, height, before, after }));
          assert.equal(after.index, before.index, "changing the viewport must retain the current photo");
          assert.equal(after.shown, before.index, "the toolbar must describe the visible photo after decode");
          assert.equal(after.stored, before.stored, "rotation must not overwrite the user's reading position");
          assert(Math.abs(after.ratio - before.ratio) < .015, "rotation must keep the reading line on the same part of the photo");
        }
        const start = await page.evaluate(() => scrollY);
        await page.mouse.wheel(0, 2100);
        await page.waitForFunction(start => scrollY > start + 500, start);
        await page.waitForFunction(previous => {
          const saved = JSON.parse(localStorage.getItem("fanhao.photo.readingPositions.v1:guest") || "[]")[0];
          return saved?.page > previous;
        }, before.stored);
      } finally { delayed.resolve(); await page.close(); }
    });
    for (const intent of ["settle", "wheel", "navigation"]) await run(`reader width live viewport with a delayed image respects ${intent}`, async () => {
      const page = await newPage();
      const pending = hold(url => url.pathname === "/synthetic/A/20.svg");
      const target = page.locator('.gallery-reader-figure[data-image-index="20"]');
      const ratio = () => target.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return (innerHeight * .46 - rect.top) / rect.height;
      });
      const center = () => target.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
      try {
        await open(page, "A");
        await center(); await requested(pending);
        await page.waitForFunction(() => [...document.querySelectorAll('.gallery-reader-figure[data-gallery-loading="1"]')]
          .every(node => node.dataset.imageIndex === "20"));
        await center(); await tick(page); await tick(page);
        const before = await ratio();
        assert(before > 0 && before < 1);
        await page.setViewportSize({ width: 390, height: 844 }); await tick(page); await tick(page);
        if (intent === "wheel") {
          const start = await page.evaluate(() => scrollY);
          await page.mouse.move(190, 430); await page.mouse.wheel(0, -2500);
          await page.waitForFunction(start => scrollY < start - 900, start);
        } else if (intent === "navigation") {
          await open(page, "B"); await tick(page);
        }
        pending.release();
        if (intent === "settle") await target.locator("img").evaluate(image => image.decode());
        await page.waitForLoadState("networkidle"); await tick(page); await tick(page);
        if (intent === "settle") {
          assert(Math.abs((await ratio()) - before) < .015, "late image dimensions must not move the reading line");
          assert.equal(await page.locator(".gallery-reader-progress").getAttribute("data-current-index"), "20");
        } else if (intent === "wheel") assert(await ratio() < 0, "new user scrolling must retire the viewport correction");
        else {
          assert.equal(await page.evaluate(() => fixture.state.gallery.album.id), "B");
          assert.equal(await page.evaluate(() => scrollY), 0, "old decode must not reposition the next album");
        }
      } finally { releaseSummaryGates(pending); await page.close(); }
    });
    await run("reader width deep anchor uses logarithmic geometry", async () => {
      const page = await newPage(), count = 2400, index = 2000;
      try {
        await open(page, "A");
        await page.evaluate(count => {
          fixture.state.gallery.album = { ...fixture.state.gallery.album, images: Array.from({ length: count }, (_, offset) => ({
            index: offset + 1, name: `Synthetic ${offset + 1}`, url: `/synthetic/A/${offset + 1}.svg`
          })) };
          fixture.renderer.renderView();
        }, count);
        const figure = page.locator(`.gallery-reader-figure[data-image-index="${index}"]`);
        await figure.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await page.waitForFunction(index => document.querySelector(`.gallery-reader-figure[data-image-index="${index}"]`)?.classList.contains('loaded'), index);
        await tick(page);
        if (timings) {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        }
        const samples = [];
        for (const fit of [false, true, false]) {
          const before = await figure.evaluate(node => {
            node.scrollIntoView({ block: 'start', behavior: 'instant' });
            window.scrollBy(0, 150);
            return node.getBoundingClientRect().top;
          });
          const sample = await page.getByRole('button', { name: fit ? '适应宽度' : '原始大小', exact: true }).evaluate(button => {
            const originalRect = Element.prototype.getBoundingClientRect;
            let figureReads = 0;
            Element.prototype.getBoundingClientRect = function (...args) {
              if (this.classList.contains('gallery-reader-figure')) figureReads++;
              return originalRect.apply(this, args);
            };
            const start = performance.now();
            try { button.click(); return { figureReads, elapsedMs: performance.now() - start }; }
            finally { Element.prototype.getBoundingClientRect = originalRect; }
          });
          await tick(page);
          const after = await figure.evaluate(node => node.getBoundingClientRect().top);
          assert(Math.abs(before - after) < 2, 'width switching must preserve the same deep figure position');
          samples.push(sample);
        }
        console.log(`GALLERY_WIDTH_DEEP ${JSON.stringify({ count, index, cpuRate: timings ? 4 : 1, samples })}`);
        assert(samples.every(sample => sample.figureReads <= Math.ceil(Math.log2(count)) + 2), 'capturing a deep width anchor must not read the preceding figures');
      } finally { await page.close(); }
    });
    await run("reader width retains a pending startup image and the append queue", async () => {
      const page = await newPage(), first = hold(url => url.pathname === '/synthetic/A/1.svg');
      const append = hold(url => url.pathname === '/api/photo-sets/A' && url.searchParams.has('imageOffset'));
      try {
        const reads = countRequests(url => /^\/synthetic\/A\/\d+\.svg$/.test(url.pathname));
        await open(page, 'A'); await requested(first);
        await page.evaluate(() => { fixture.widthPending = { viewer: document.querySelector('.gallery-reader-images'), image: document.querySelector('.gallery-reader-figure img'), observer: __readerObservers.at(-1) }; });
        await page.getByRole('button', { name: '原始大小', exact: true }).press('Enter');
        await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(append); await settle(page, append);
        assert.equal(await page.evaluate(() => fixture.widthPending.viewer === document.querySelector('.gallery-reader-images') && fixture.widthPending.image === document.querySelector('.gallery-reader-figure img') && fixture.widthPending.image.parentElement.dataset.galleryLoading === '1' && fixture.widthPending.observer === __readerObservers.at(-1) && !fixture.widthPending.observer.disconnected), true,
          "fit changes must keep the startup image and its original loader across an append");
        assert.equal(await page.locator('.gallery-reader-figure').count(), 320);
        assert.equal(await page.locator('.gallery-reader-images').evaluate(node => node.classList.contains('natural-width')), true);
        assert.equal(countRequests(url => /^\/synthetic\/A\/\d+\.svg$/.test(url.pathname)) - reads, 1, "fit changes must not reset the one-slot startup image gate");
        first.release(); await page.waitForFunction(() => fixture.widthPending.image.parentElement.classList.contains('loaded'));
        await page.waitForFunction(() => document.querySelector('.gallery-reader-figure[data-image-index="2"]').classList.contains('loaded'));
      } finally { first.release(); append.release(); await page.close(); }
    });
    await run("reader width delayed anchors yield to navigation scroll and focus intent", async () => {
      const page = await newPage();
      try {
        await open(page, 'A'); await page.waitForFunction(() => document.querySelector('.gallery-reader-figure')?.classList.contains('loaded'));
        await page.evaluate(() => { fixture.oldWidthButtons = [...document.querySelectorAll('.gallery-reader-fit-group button')]; window.scrollTo(0, 500); }); await tick(page);
        await holdReaderWidthFrames(page); await page.getByRole('button', { name: '原始大小', exact: true }).evaluate(button => { button.focus({ preventScroll: true }); button.click(); });
        await open(page, 'B'); await releaseReaderWidthFrames(page); await tick(page);
        assert.equal(await page.evaluate(() => scrollY), 0, "old width frames must not scroll a newly opened album");
        await page.evaluate(() => fixture.oldWidthButtons[0].click());
        assert.equal(await page.evaluate(() => fixture.state.gallery.fitWidth), false, "detached width buttons must not change a new reader's preference");
        await page.waitForFunction(() => document.querySelector('.gallery-reader-figure')?.classList.contains('loaded'));
        for (const [index, intent] of ['wheel', 'focus', 'keyboard'].entries()) {
          await page.evaluate(() => window.scrollTo(0, 500)); await tick(page);
          await holdReaderWidthFrames(page);
          await page.locator('.gallery-reader-fit-group button[aria-pressed="false"]').evaluate(button => { button.focus({ preventScroll: true }); button.click(); });
          const top = 650 + index * 10;
          await page.evaluate(({ intent, top }) => {
            if (intent === 'wheel') dispatchEvent(new WheelEvent('wheel', { deltaY: 200, bubbles: true }));
            else if (intent === 'focus') document.querySelector('.gallery-reader-open').focus({ preventScroll: true });
            else document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            window.scrollTo(0, top);
          }, { intent, top });
          await releaseReaderWidthFrames(page); await tick(page);
          assert.equal(await page.evaluate(() => scrollY), top, `new ${intent} intent must cancel the old width anchor`);
          if (intent === 'focus') assert.equal(await page.locator('.gallery-reader-open').evaluate(node => document.activeElement === node), true);
        }
        await page.evaluate(() => window.scrollTo(0, 500)); await tick(page);
        const top = await page.locator('.gallery-reader-figure').first().evaluate(node => node.getBoundingClientRect().top);
        await holdReaderWidthFrames(page);
        await page.evaluate(() => { const buttons = document.querySelectorAll('.gallery-reader-fit-group button'); buttons[0].click(); buttons[1].click(); buttons[0].click(); });
        await releaseReaderWidthFrames(page); await tick(page);
        assert(Math.abs(await page.locator('.gallery-reader-figure').first().evaluate(node => node.getBoundingClientRect().top) - top) < 2, "rapid fit changes must share the original reading anchor");
        await page.evaluate(() => { fixture.state.gallery.album = null; fixture.state.gallery.comic = { id: 'Empty', title: 'Synthetic empty catalog', chapters: [] }; fixture.state.gallery.chapter = null; fixture.renderer.renderView(); });
        await page.getByRole('button', { name: '原始大小', exact: true }).click();
        assert.equal(await page.evaluate(() => fixture.state.gallery.fitWidth), false, "a toolbar without image pages retains its previous preference behavior");
      } finally { await page.close(); }
    });
    for (const [input, width] of [["mouse", 1280], ["touch", 320]]) await run(`pager pan ${input} reaches magnified image in both directions`, async () => {
      const page = await newPage();
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await page.setViewportSize({ width, height: 900 });
        await open(page, "A"); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-open").click(); await requested(full);
        const image = page.locator(".gallery-image-pager-stage img"), stage = page.locator(".gallery-image-pager-stage");
        await image.evaluate(image => image.decode());
        const zoomIn = page.getByRole("button", { name: "放大图片", exact: true });
        for (let i = 0; i < 8; i++) await zoomIn.click();
        await pagerZoomReady(page); await tick(page);
        await stage.evaluate(stage => stage.scrollTo({ left: 0, top: 0, behavior: 'auto' }));
        const before = await stage.evaluate(stage => {
          const image = stage.querySelector("img");
          fixture.panImage = image; fixture.panOverlay = stage.closest('.gallery-image-pager');
          const outer = stage.getBoundingClientRect(), rect = image.getBoundingClientRect();
          const x = outer.left + stage.clientWidth / 2, y = outer.top + stage.clientHeight / 2;
          return { left: stage.scrollLeft, top: stage.scrollTop, maxLeft: stage.scrollWidth - stage.clientWidth,
            maxTop: stage.scrollHeight - stage.clientHeight, source: image.getAttribute('src'), bodyTop: scrollY,
            imagePoint: document.elementFromPoint(x, y) === image, u: (x - rect.left) / rect.width, v: (y - rect.top) / rect.height };
        });
        assert(before.maxLeft > 30 && before.maxTop > 30, "synthetic magnified image must overflow both directions");
        const reads = countRequests(url => /^\/synthetic\/A\/\d+\.svg$/.test(url.pathname));
        await dragPager(page, input, .75, .75, .25, .25);
        const after = await stage.evaluate(stage => {
          const image = stage.querySelector('img'), outer = stage.getBoundingClientRect(), rect = image.getBoundingClientRect();
          const x = outer.left + stage.clientWidth / 2, y = outer.top + stage.clientHeight / 2;
          return { left: stage.scrollLeft, top: stage.scrollTop, imagePoint: document.elementFromPoint(x, y) === image,
            u: (x - rect.left) / rect.width, v: (y - rect.top) / rect.height };
        });
        console.log(JSON.stringify({ mode: 'pager-pan', input, width, before, after }));
        assert(after.left > 30 && after.top > 30, "dragging a zoomed image must reveal its magnified right and lower regions");
        assert(before.imagePoint && after.imagePoint && after.u > before.u + .03 && after.v > before.v + .03,
          "the visible decoded image region must move right and down, not merely change a hidden scroll offset");
        await dragPager(page, input, .25, .25, .75, .75);
        assert.equal(await stage.evaluate(stage => stage.scrollLeft < 2 && stage.scrollTop < 2), true, "reverse drag must reach the image origin");
        assert.equal(await image.evaluate(image => image === fixture.panImage && image.closest('.gallery-image-pager') === fixture.panOverlay), true);
        assert.equal(await image.getAttribute('src'), before.source);
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '300%');
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '1');
        assert.equal(await page.evaluate(() => scrollY), before.bodyTop);
        assert.equal(countRequests(url => /^\/synthetic\/A\/\d+\.svg$/.test(url.pathname)), reads, "panning must not request more image data");
      } finally { full.release(); await page.close(); }
    });
    await run("pager pan cancel releases touch capture and fitted swipe still changes page", async () => {
      const page = await newPage();
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      let session;
      try {
        await page.setViewportSize({ width: 320, height: 900 }); await open(page, "A");
        await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.locator('.gallery-image-pager-stage img').evaluate(image => image.decode());
        for (let i = 0; i < 4; i++) await page.getByRole('button', { name: '放大图片', exact: true }).click();
        await pagerZoomReady(page);
        const stage = page.locator('.gallery-image-pager-stage'), box = await stage.boundingBox();
        await stage.evaluate(stage => stage.addEventListener('pointerdown', event => { fixture.panPointer = event.pointerId; }));
        session = await page.context().newCDPSession(page);
        await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
        const point = { x: box.x + box.width * .75, y: box.y + box.height * .75, id: 0 };
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, x: point.x - 60, y: point.y - 80 }] });
        assert.equal(await stage.evaluate(stage => stage.classList.contains('panning') && stage.hasPointerCapture(fixture.panPointer)), true);
        await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
        assert.equal(await stage.evaluate(stage => !stage.classList.contains('panning') && !stage.hasPointerCapture(fixture.panPointer)), true, "touch cancellation must release the captured pan");
        const stopped = await stage.evaluate(stage => [stage.scrollLeft, stage.scrollTop]);
        await stage.evaluate(stage => stage.dispatchEvent(new PointerEvent('pointermove', { pointerId: fixture.panPointer, clientX: 0, clientY: 0, bubbles: true })));
        assert.deepEqual(await stage.evaluate(stage => [stage.scrollLeft, stage.scrollTop]), stopped, "cancelled pan cannot consume later pointer events");
        await page.locator('.gallery-image-pager-zoom').click();
        await pagerZoomReady(page);
        assert.equal(await stage.evaluate(stage => stage.scrollLeft === 0 && stage.scrollTop === 0), true);
        await dragPager(page, 'touch', .75, .5, .25, .5);
        assert.equal(await page.locator('.gallery-image-pager-range').inputValue(), '2', "100% touch swipe retains the existing next-image navigation");
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '100%');
      } finally { await session?.detach(); full.release(); await page.close(); }
    });
    await run("pager pan survives same-image metadata and stops on close or new image", async () => {
      const page = await newPage();
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await open(page, 'A'); await page.locator('.gallery-reader-open').click(); await requested(full);
        await page.locator('.gallery-image-pager-stage img').evaluate(image => image.decode());
        for (let i = 0; i < 8; i++) await page.getByRole('button', { name: '放大图片', exact: true }).click();
        await pagerZoomReady(page);
        const stage = page.locator('.gallery-image-pager-stage'), box = await stage.boundingBox();
        await page.mouse.move(box.x + box.width * .75, box.y + box.height * .75); await page.mouse.down();
        await page.mouse.move(box.x + box.width * .65, box.y + box.height * .65, { steps: 4 });
        await stage.evaluate(stage => { fixture.oldPanStage = stage; fixture.oldPanImage = stage.querySelector('img'); });
        const panned = await stage.evaluate(stage => [stage.scrollLeft, stage.scrollTop]);
        await settle(page, full);
        assert.equal(await stage.evaluate(stage => stage.classList.contains('panning') && stage.querySelector('img') === fixture.oldPanImage), true, "same-image full metadata must retain the active gesture and image");
        assert.deepEqual(await stage.evaluate(stage => [stage.scrollLeft, stage.scrollTop]), panned);
        await page.mouse.move(4, 4, { steps: 8 });
        assert.equal(await stage.evaluate(stage => stage.scrollTop > 100), true, "capture keeps panning when the pointer crosses toolbar boundaries");
        await page.keyboard.press('Escape'); await page.mouse.up();
        assert.equal(await page.evaluate(() => fixture.oldPanStage.classList.contains('panning')), false);
        await page.locator('.gallery-reader-open').click(); await page.locator('.gallery-image-pager-stage img').evaluate(image => image.decode());
        const current = await page.locator('.gallery-image-pager-stage').evaluate(stage => [stage.scrollLeft, stage.scrollTop]);
        await page.evaluate(() => {
          for (const type of ['pointerdown', 'pointermove', 'pointerup']) fixture.oldPanStage.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX: 10, clientY: 10, bubbles: true }));
        });
        assert.deepEqual(await page.locator('.gallery-image-pager-stage').evaluate(stage => [stage.scrollLeft, stage.scrollTop]), current, "detached pan controls cannot move a reopened viewer");
        await page.getByRole('button', { name: '放大图片', exact: true }).click();
        await page.getByRole('button', { name: '下一张', exact: true }).click();
        assert.equal(await page.locator('.gallery-image-pager-zoom').textContent(), '100%');
        assert.equal(await page.locator('.gallery-image-pager-stage').evaluate(stage => !stage.classList.contains('panning') && stage.scrollLeft === 0 && stage.scrollTop === 0), true);
      } finally { full.release(); await page.mouse.up().catch(() => {}); await page.close(); }
    });
    await run("photo overview and thumbnails request versioned previews while opened images stay original", async () => {
      const page = await newPage();
      const imageRevision = "abcdef0123456789abcdef01";
      const source = album("A", 0, 8);
      for (const image of source.images) image.bytes = image.index === 3 ? 1024 : 1024 * 1024;
      const archive = { ...source, imageRevision, imageCount: source.images.length, previewThresholdBytes: 512 * 1024 };
      await page.route(url => url.pathname === "/api/photo-sets/A", route => route.fulfill({ json: { album: archive } }));
      try {
        await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-open").click();
        const stage = page.locator(".gallery-image-pager-stage img");
        const thumb = page.locator('.gallery-image-pager-thumbnail[data-index="1"] img');
        const original = index => `/synthetic/A/${index}.svg?archive=${imageRevision}`;
        const variant = index => `${original(index)}&preview=1`;
        assert.equal(await stage.getAttribute("src"), original(1));
        assert.equal(await thumb.getAttribute("src"), variant(2));
        await thumb.evaluate(image => image.decode());
        await page.getByRole("button", { name: "图片总览", exact: true }).click();
        const tiles = page.locator(".gallery-image-overview-tile");
        assert.equal(await tiles.nth(2).locator("img").getAttribute("src"), original(3), "small and legacy images use the original URL");
        assert.equal(await tiles.nth(6).locator("img").getAttribute("src"), variant(7));
        await tiles.nth(6).locator("img").evaluate(image => image.decode());
        assert(countRequests(url => url.pathname === "/synthetic/A/7.svg" && url.searchParams.get("preview") === "1") > 0);
        await tiles.nth(6).click();
        assert.equal(await stage.getAttribute("src"), original(7));
        await stage.evaluate(image => image.decode());
      } finally { await page.close(); }
    });
    for (const width of [1280, 320]) await run(`photo overview browses and searches a 10,000-image album at ${width}px`, async () => {
      const page = await newPage({ real: true });
      const largeAlbum = album("A", 0, 10000);
      largeAlbum.images[9876].archivePath = "Archive/Deep Cased/Final Portrait.png";
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all", "", { album: largeAlbum });
      const trigger = page.getByRole("button", { name: "图片总览", exact: true });
      const overview = page.getByRole("region", { name: "图片总览", exact: true });
      const tiles = overview.locator(".gallery-image-overview-tile");
      const stage = page.locator(".gallery-image-pager-stage");
      try {
        await page.setViewportSize({ width, height: 740 }); await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        const opener = page.locator(".gallery-reader-open");
        await opener.click(); await requested(full); await trigger.click();
        const close = overview.getByRole("button", { name: "关闭总览", exact: true });
        assert.equal(await close.evaluate(node => node === document.activeElement), true);
        assert.equal(await overview.evaluate(panel => {
          const rect = panel.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
            && panel.scrollWidth === panel.clientWidth;
        }), true);
        assert.equal(await tiles.count(), 18);
        assert.equal(await tiles.first().getAttribute("aria-current"), "true");
        await overview.getByRole("button", { name: "下一页总览", exact: true }).click();
        assert.match(await tiles.first().getAttribute("aria-label"), /^打开第 19 张/);
        assert.equal(await tiles.count(), 18);
        assert.equal(await stage.locator("img").getAttribute("src"), "/synthetic/A/1.svg");

        const input = overview.getByRole("searchbox", { name: "按文件名查找图片", exact: true });
        await input.fill("DEEP CASED\\Ｆｉｎａｌ");
        await input.dispatchEvent("compositionstart"); await input.press("Enter");
        assert.equal(await tiles.count(), 18, "composition confirmation must leave the current overview page in place");
        await input.dispatchEvent("compositionend"); await input.press("Enter");
        assert.match(await overview.getByRole("status").textContent(), /已加载.*匹配 0 张/);
        assert.equal(await tiles.count(), 0);
        await settle(page, full);
        assert.equal(await input.evaluate(node => node === document.activeElement), true);
        assert.equal(await input.inputValue(), "DEEP CASED\\Ｆｉｎａｌ");
        assert.equal(await overview.getByRole("status").textContent(), "匹配 1 张。");
        const target = tiles.first();
        assert.match(await target.getAttribute("aria-label"), /^打开第 9,877 张/);
        await input.press("ArrowDown");
        assert.equal(await stage.locator("img").getAttribute("src"), "/synthetic/A/1.svg");
        await target.click();
        assert.equal(await stage.locator("img").getAttribute("src"), "/synthetic/A/9877.svg");
        assert.equal(await overview.isVisible(), false);
        assert.equal(await trigger.evaluate(node => node === document.activeElement), true);

        await trigger.press("Enter");
        assert.equal(await input.inputValue(), "DEEP CASED\\Ｆｉｎａｌ");
        assert.equal(await tiles.first().getAttribute("aria-current"), "true");
        await overview.getByRole("button", { name: "清除", exact: true }).click();
        assert.equal(await tiles.count(), 18);
        await page.keyboard.press("Escape");
        assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
        await page.keyboard.press("Escape");
        assert.equal(await stage.count(), 0);
        assert.equal(await opener.evaluate(node => node === document.activeElement), true);
      } finally { full.release(); await page.close(); }
    });
    await run("photo overview reuses search work across a 10,000-image catalogue", async () => {
      const page = await newPage({ real: true });
      const largeAlbum = album("A", 0, 10000);
      for (const image of largeAlbum.images) image.name = `Overview image ${image.index}`;
      largeAlbum.images[1].archivePath = "Shelf/retired";
      largeAlbum.images[5].archivePath = "Ｓｈｅｌｆ\\Ｇｏｌｄ start";
      largeAlbum.images[99].archivePath = "Shelf/Gold near";
      largeAlbum.images[9876].archivePath = "Shelf/Gold final";
      largeAlbum.images[9876].previewUrl = "/synthetic/A/19877.svg";
      largeAlbum.images[9998].archivePath = "Shelf/Gold other";
      const partial = { ...largeAlbum, images: largeAlbum.images.slice(0, 160).map(image => ({ ...image })) };
      partial.images[1].archivePath = "Shelf/Gold old";
      await page.route(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") !== "all",
        route => route.fulfill({ json: { album: partial } }));
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all", "", { album: largeAlbum });
      const trigger = page.getByRole("button", { name: "图片总览", exact: true });
      const overview = page.getByRole("region", { name: "图片总览", exact: true });
      const input = overview.getByRole("searchbox");
      const stage = page.locator(".gallery-image-pager-stage img");
      const tile = index => overview.locator(`.gallery-image-overview-tile[data-index="${index}"]`);
      const indices = () => overview.locator(".gallery-image-overview-tile").evaluateAll(tiles => tiles.map(node => Number(node.dataset.index)));
      const counts = () => page.evaluate(() => ({ labels: __overviewWork.labels, checks: __overviewWork.checks }));
      const begin = query => page.evaluate(value => { Object.assign(__overviewWork, { labels: 0, checks: 0, query: value }); }, query);
      const submit = async (draft, query, expected) => {
        await begin(query); await input.fill(draft); await input.press("Enter");
        assert.deepEqual(await indices(), expected);
        return counts();
      };
      try {
        await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-open").click(); await requested(full);
        await stage.evaluate(img => { window.__overviewStage = img; });
        await page.evaluate(() => {
          window.__overviewWork = { labels: 0, checks: 0, query: "" };
          const normalize = String.prototype.normalize, includes = String.prototype.includes;
          String.prototype.normalize = function (...args) {
            const text = String(this);
            if (text.startsWith("Overview image ") && text.indexOf("\n") !== -1) __overviewWork.labels++;
            return normalize.apply(this, args);
          };
          String.prototype.includes = function (...args) {
            if (__overviewWork.query && args[0] === __overviewWork.query && String(this).startsWith("overview image ")) __overviewWork.checks++;
            return includes.apply(this, args);
          };
        });
        await trigger.click();
        const empty = await counts();
        const partialWork = await submit("ＳＨＥＬＦ\\ＧＯＬＤ", "shelf/gold", [1, 5, 99]);
        assert.match(await overview.getByRole("status").textContent(), /已加载范围内匹配 3 张/);
        await begin("shelf/gold");
        await settle(page, full);
        assert.equal(await overview.getByRole("status").textContent(), "匹配 4 张。");
        assert.deepEqual(await indices(), [5, 99, 9876, 9998], "replacing the directory must discard old labels and search the new rows");
        const fullWork = await counts();
        const preview = tile(9876).locator("img");
        assert.equal(await preview.getAttribute("src"), "/synthetic/A/19877.svg");
        await preview.evaluate(img => { window.__overviewWorkPreview = img; });

        const narrowed = await submit("Shelf\\Gold FINAL", "shelf/gold final", [9876]);
        assert.equal(await preview.evaluate(img => img === __overviewWorkPreview), true);
        const widened = await submit("shelf/gold", "shelf/gold", [5, 99, 9876, 9998]);
        assert.equal(await preview.evaluate(img => img === __overviewWorkPreview), true);
        const equivalent = await submit(" ＳＨＥＬＦ\\ＧＯＬＤ ", "shelf/gold", [5, 99, 9876, 9998]);
        const filename = await submit("Overview image 10000", "overview image 10000", [9999]);
        assert.equal(await stage.evaluate(img => img === __overviewStage && img.getAttribute("src") === "/synthetic/A/1.svg"), true,
          "searching the directory must preserve the chosen original image and stage node");
        const work = { empty, partial: partialWork, full: fullWork, narrowed, widened, equivalent, filename };
        console.log(`GALLERY_OVERVIEW_SEARCH_WORK ${JSON.stringify(work)}`);
        assert.deepEqual(work, {
          empty: { labels: 0, checks: 0 }, partial: { labels: 160, checks: 160 }, full: { labels: 10000, checks: 10000 },
          narrowed: { labels: 0, checks: 4 }, widened: { labels: 0, checks: 10000 }, equivalent: { labels: 0, checks: 0 },
          filename: { labels: 0, checks: 10000 }
        }, "only catalog replacement may rebuild labels and a tighter search may visit only prior matches");
      } finally { full.release(); await page.close(); }
    });
    await run("photo overview retains shared preview nodes across overlapping results", async () => {
      const page = await newPage({ real: true });
      const largeAlbum = album("A", 0, 10000);
      largeAlbum.images[0].name = "First frame";
      largeAlbum.images[5].previewUrl = "/synthetic/A/106.svg";
      largeAlbum.images[9].url = "/synthetic/A/107.svg";
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all", "", { album: largeAlbum });
      const trigger = page.getByRole("button", { name: "图片总览", exact: true });
      const overview = page.getByRole("region", { name: "图片总览", exact: true });
      const tiles = overview.locator(".gallery-image-overview-tile");
      try {
        await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-open").click(); await requested(full);
        await trigger.click();
        await overview.evaluate(panel => {
          window.__overviewBefore = [...panel.querySelectorAll(".gallery-image-overview-tile")];
          window.__overviewBefore[5].focus();
        });
        await settle(page, full);
        await tiles.nth(5).locator('img[src="/synthetic/A/106.svg"]').waitFor();
        assert.equal(await tiles.nth(9).locator("img").getAttribute("src"), "/synthetic/A/107.svg");
        const publication = await overview.evaluate(panel => {
          const updated = [...panel.querySelectorAll(".gallery-image-overview-tile")];
          const retained = updated.flatMap((tile, index) => tile === window.__overviewBefore[index] ? [index] : []);
          delete window.__overviewBefore;
          return { retained, focus: document.activeElement === updated[5], first: updated[0].getAttribute("aria-label") };
        });
        assert.deepEqual(publication.retained, Array.from({ length: 18 }, (_, index) => index).filter(index => ![0, 5, 9].includes(index)),
          "a catalogue publication must replace only changed previews");
        assert.equal(publication.focus, true, "a changed preview must restore focus by image index");
        assert.match(publication.first, /First frame$/);

        const result = await overview.evaluate(panel => {
          const grid = panel.querySelector(".gallery-image-overview-grid"), form = panel.querySelector("form"), input = form.querySelector("input");
          const focus = document.activeElement;
          const observer = new MutationObserver(() => {});
          observer.observe(grid, { childList: true });
          const transitions = [];
          try {
            for (const query of ["ＳＹＮＴＨＥＴＩＣ", " ", "ＳＹＮＴＨＥＴＩＣ", " ", "ＳＹＮＴＨＥＴＩＣ", " "]) {
              const previous = new Set(grid.children);
              input.value = query;
              form.requestSubmit();
              const children = [...grid.children];
              transitions.push({
                indices: children.map(tile => Number(tile.dataset.index)),
                retained: children.filter(tile => previous.has(tile)).length,
                added: observer.takeRecords().reduce((count, record) => count + record.addedNodes.length, 0),
                focusRetained: document.activeElement === focus,
                selected: grid.querySelector('[aria-current="true"]')?.dataset.index || null
              });
            }
            input.value = "synthetic 10000";
            form.requestSubmit();
            return { transitions, fallbackFocus: document.activeElement === input };
          } finally { observer.disconnect(); }
        });
        for (const [index, transition] of result.transitions.entries()) {
          const first = index % 2 === 0 ? 1 : 0;
          assert.deepEqual(transition.indices, Array.from({ length: 18 }, (_, image) => first + image));
          assert.equal(transition.retained, 17, "a one-tile shift must preserve the overlapping thumbnail nodes");
          assert.equal(transition.added, 1);
          assert.equal(transition.focusRetained, true);
          assert.equal(transition.selected, first ? null : "0");
        }
        assert.equal(result.fallbackFocus, true, "filtering out the focused preview must return focus to search");
        assert.equal(await tiles.count(), 1);
        await overview.getByRole("button", { name: /打开第 10,000 张/ }).click();
        assert.equal(await page.locator(".gallery-image-pager-stage img").getAttribute("src"), "/synthetic/A/10000.svg");
        await trigger.click();
        const search = overview.getByRole("searchbox");
        await search.fill("synthetic 10"); await search.press("Enter");
        await overview.getByRole("button", { name: "打开第 10 张 · synthetic 10", exact: true }).click();
        assert.equal(await page.locator(".gallery-image-pager-stage img").getAttribute("src"), "/synthetic/A/107.svg");
      } finally { full.release(); await page.close(); }
    });
    await run("photo overview retries its full catalogue without resetting the query or choosing a page", async () => {
      const page = await newPage();
      const failed = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all", "synthetic catalogue failure");
      const retry = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      const overview = page.getByRole("region", { name: "图片总览", exact: true });
      try {
        await open(page, "A"); await page.locator(".gallery-reader-open").click(); await requested(failed);
        await page.getByRole("button", { name: "图片总览", exact: true }).click();
        const input = overview.getByRole("searchbox", { name: "按文件名查找图片", exact: true });
        await input.fill("synthetic 9721"); await input.press("Enter");
        await settle(page, failed);
        assert.match(await overview.getByRole("status").textContent(), /完整目录读取失败/);
        await overview.getByRole("button", { name: "重试目录", exact: true }).click(); await requested(retry);
        assert.equal(await input.evaluate(node => node === document.activeElement), true);
        await settle(page, retry);
        const tile = overview.getByRole("button", { name: /打开第 9,721 张/ });
        assert.equal(await input.inputValue(), "synthetic 9721");
        assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "1");
        await tile.focus(); await page.keyboard.press("Enter");
        assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "9721");
      } finally { failed.release(); retry.release(); await page.close(); }
    });
    for (const width of [1280, 320]) await run(`pager jump exact first last and same page ${width}px`, async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await page.setViewportSize({ width, height: 740 }); await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-open").click(); await requested(full); await settle(page, full);
        const counter = page.locator("button.gallery-image-pager-counter");
        assert.equal(await counter.count(), 1, "pager must expose its counter as an exact page jump entry");
        await counter.focus(); await page.keyboard.press("Enter");
        const input = page.getByRole("textbox", { name: "目标图片序号", exact: true });
        assert.equal(await input.getAttribute("inputmode"), "numeric");
        assert.equal(await input.evaluate(node => document.activeElement === node), true);
        assert.equal(await page.locator(".gallery-image-pager-jump").evaluate(panel => { const r = panel.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }), true);
        assert.equal(await page.getByRole("button", { name: "跳转", exact: true }).evaluate(button => { const r = button.getBoundingClientRect(); return r.height >= 44 && button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), true);
        await input.fill("5000"); await input.press("Enter");
        assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "5000");
        assert.equal(await page.locator(".gallery-image-pager-stage img").getAttribute("src"), "/synthetic/A/5000.svg");
        assert.equal(await counter.evaluate(node => document.activeElement === node), true, "successful jump must return focus to its counter");
        await page.keyboard.press("+"); assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "125%");
        await counter.press("Enter"); assert.equal(await input.inputValue(), "5000"); await input.press("Enter");
        assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "125%", "a same-page jump must preserve zoom");
        for (const value of ["1", "10000"]) {
          await counter.press("Enter"); await input.fill(value); await page.getByRole("button", { name: "跳转", exact: true }).click();
          assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), value);
          assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "100%", "different-page jumps use the existing fitted-page navigation behavior");
        }
        assert.equal(await page.getByRole("button", { name: "下一张", exact: true }).isDisabled(), true);
        await page.keyboard.press("ArrowLeft"); assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "9999");
        assert.equal(await page.locator(".gallery-image-pager").evaluate(node => node.scrollWidth <= innerWidth), true, "jump entry must not widen the narrow viewer");
      } finally { full.release(); await page.close(); }
    });
    await run("pager jump invalid values cancel and focus preserve the current page", async () => {
      const page = await newPage(), full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await open(page, "A"); await page.locator(".gallery-reader-open").click(); await requested(full);
        await page.keyboard.press("ArrowRight"); await page.keyboard.press("+");
        const counter = page.locator("button.gallery-image-pager-counter"); await counter.click();
        const input = page.getByRole("textbox", { name: "目标图片序号", exact: true });
        const reads = countRequests(url => url.pathname.startsWith("/api/"));
        for (const value of ["", "0", "-1", "1.5", "1e2", "abc", "161", "9007199254740992"]) {
          await input.fill(value); await input.press("Enter");
          assert.equal(await page.locator(".gallery-image-pager-jump").isVisible(), true, "invalid jump input must remain open with a validation message");
          assert.equal(await input.getAttribute("aria-invalid"), "true", "invalid jump input must remain open with a validation message");
          assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "2");
          assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "125%");
          assert.equal(await input.evaluate(node => document.activeElement === node), true);
        }
        assert.equal(countRequests(url => url.pathname.startsWith("/api/")), reads, "invalid navigation must not reload album metadata");
        await input.press("Escape"); assert.equal(await page.locator(".gallery-image-pager-jump").isVisible(), false);
        assert.equal(await page.locator(".gallery-image-pager").count(), 1); assert.equal(await counter.evaluate(node => document.activeElement === node), true);
        await counter.press("Enter"); await page.getByRole("button", { name: "取消跳转", exact: true }).click();
        assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "125%");
        await page.keyboard.press("Escape"); assert.equal(await page.locator(".gallery-image-pager").count(), 0);
        assert.equal(await page.locator(".gallery-reader-open").evaluate(node => document.activeElement === node), true);
      } finally { full.release(); await page.close(); }
    });
    await run("pager jump late full metadata preserves the editing draft and zoom", async () => {
      const page = await newPage(), full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await open(page, "A"); await page.locator(".gallery-reader-open").click(); await requested(full); await page.keyboard.press("+");
        await page.locator("button.gallery-image-pager-counter").click(); const input = page.getByRole("textbox", { name: "目标图片序号", exact: true });
        await input.fill("6789"); await input.press("Enter"); assert.equal(await input.getAttribute("aria-invalid"), "true");
        await input.evaluate(node => { fixture.jumpInput = node; node.setSelectionRange(1, 3); });
        await settle(page, full);
        assert.match(await page.locator(".gallery-image-pager-jump-hint").textContent(), /10,000/);
        assert.deepEqual(await input.evaluate(node => [node === fixture.jumpInput, document.activeElement === node, node.value, node.selectionStart, node.selectionEnd]), [true, true, "6789", 1, 3], "late full metadata must preserve the jump draft, selection and focus");
        assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "1"); assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "125%");
        await input.press("Enter"); assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "6789");
      } finally { full.release(); await page.close(); }
    });
    await run("pager jump native editing IME and Tab stay in the jump controls", async () => {
      const page = await newPage(), full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await open(page, "A"); await page.locator(".gallery-reader-open").click(); await requested(full);
        for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
        await page.locator("button.gallery-image-pager-counter").click(); const input = page.getByRole("textbox", { name: "目标图片序号", exact: true });
        await input.fill("123"); await input.press("Home");
        assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "7", "native jump input editing must not activate image navigation shortcuts");
        await input.press("ArrowRight");
        assert.equal(await input.evaluate(node => node.selectionStart), 1);
        await input.press("End"); await input.press("ArrowUp");
        assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "7", "native jump input editing must not activate image navigation shortcuts");
        await input.fill("15");
        assert.equal(await input.evaluate(node => ["ctrlKey", "metaKey", "altKey"].every(modifier => { const event = new KeyboardEvent("keydown", { key: "Enter", [modifier]: true, bubbles: true, cancelable: true }); node.dispatchEvent(event); return !event.defaultPrevented; })), true);
        await input.evaluate(node => {
          node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          for (const key of ["Enter", "Escape"]) node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
          node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
          node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }));
        });
        assert.equal(await page.locator(".gallery-image-pager-jump").isVisible(), true); assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "7");
        await input.press("Tab"); assert.equal(await page.getByRole("button", { name: "跳转", exact: true }).evaluate(node => document.activeElement === node), true);
        await page.keyboard.press("Tab"); assert.equal(await page.getByRole("button", { name: "取消跳转", exact: true }).evaluate(node => document.activeElement === node), true);
        await page.keyboard.press("Tab"); assert.equal(await input.evaluate(node => document.activeElement === node), true);
        await page.keyboard.press("Shift+Tab"); assert.equal(await page.getByRole("button", { name: "取消跳转", exact: true }).evaluate(node => document.activeElement === node), true);
        await input.focus(); await input.press("Enter"); assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "15");
      } finally { full.release(); await page.close(); }
    });
    await run("pager jump close reopen retires old controls and old metadata", async () => {
      const page = await newPage(), fullA = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all"), fullB = hold(url => url.pathname === "/api/photo-sets/B" && url.searchParams.get("imageLimit") === "all");
      try {
        await open(page, "A"); await page.locator(".gallery-reader-open").click(); await requested(fullA); await page.locator("button.gallery-image-pager-counter").click();
        await page.evaluate(() => { fixture.oldJump = { input: document.querySelector('.gallery-image-pager-jump input'), buttons: [...document.querySelectorAll('.gallery-image-pager-jump button')], counter: document.querySelector('button.gallery-image-pager-counter') }; });
        await page.locator(".gallery-image-pager-top").getByRole("button", { name: "返回", exact: true }).click();
        await open(page, "B"); await page.locator(".gallery-reader-open").click(); await requested(fullB); await page.locator("button.gallery-image-pager-counter").click();
        const input = page.getByRole("textbox", { name: "目标图片序号", exact: true }); await input.fill("35");
        await page.evaluate(() => { const old = fixture.oldJump; old.input.value = '50'; for (const button of old.buttons) button.click(); old.counter.click(); old.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
        await settle(page, fullA);
        assert.equal(await input.inputValue(), "35"); assert.equal(await input.evaluate(node => document.activeElement === node), true);
        assert.equal(await page.locator(".gallery-image-pager-stage img").getAttribute("src"), "/synthetic/B/1.svg");
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 1 \/ 160 张/);
        await input.press("Enter"); assert.equal(await page.locator(".gallery-image-pager-stage img").getAttribute("src"), "/synthetic/B/35.svg");
      } finally { fullA.release(); fullB.release(); await page.close(); }
    });
    for (const outcome of ["success", "failure"]) await run(`pager image retry ${outcome} retains current image, zoom and controls`, async () => {
      const page = await newPage();
      let broken;
      const retryRead = hold(url => url.pathname === "/synthetic/A/1.svg", outcome === "failure" ? "Synthetic retry failure" : "");
      try {
        broken = await openFailedPager(page);
        await page.setViewportSize({ width: 320, height: 740 }); await tick(page);
        const retry = page.locator(".gallery-image-pager-retry");
        assert.equal(await retry.evaluate(button => {
          const box = button.getBoundingClientRect();
          return box.height >= 44 && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === button;
        }), true, "failed image recovery must stay pointer-reachable on a narrow pager");
        const retryBounds = await retry.boundingBox();
        await page.mouse.move(retryBounds.x + retryBounds.width / 2, retryBounds.y + retryBounds.height / 2);
        await page.mouse.down(); await page.mouse.move(retryBounds.x + retryBounds.width / 2, retryBounds.y + retryBounds.height / 2 - 60); await page.mouse.up();
        await retry.evaluate(button => button.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true })));
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 1 \/ 160 张/, "recovery controls must not become image swipe/wheel navigation");
        await page.locator(".gallery-image-pager-top-actions").getByRole("button", { name: "放大图片", exact: true }).click();
        await page.evaluate(() => {
          fixture.pager = document.querySelector(".gallery-image-pager");
          fixture.pagerImage = document.querySelector(".gallery-image-pager-stage img");
          fixture.pagerThumbs = [...document.querySelectorAll(".gallery-image-pager-thumbnail")];
        });
        const before = await pagerRetrySnapshot(page), reads = countRequests(url => url.pathname.startsWith("/api/")), imageReads = countRequests(url => url.pathname === "/synthetic/A/1.svg");
        broken.useServer(); await retry.focus(); await page.keyboard.press("Enter"); await requested(retryRead);
        assert.equal(await retry.isDisabled(), true);
        assert.equal(await page.locator(".gallery-image-pager-stage").getAttribute("aria-busy"), "true");
        await retry.evaluate(button => button.dispatchEvent(new MouseEvent("click"))); await tick(page);
        assert.equal(countRequests(url => url.pathname === "/synthetic/A/1.svg"), imageReads + 1, "repeated retry clicks must share one current image read");
        assert.equal(await page.evaluate(() => document.activeElement.matches(".gallery-image-pager-stage")), true);
        retryRead.release();
        if (outcome === "success") await page.locator(".gallery-image-pager-stage img").evaluate(image => image.decode());
        else {
          await page.waitForFunction(() => !document.querySelector(".gallery-image-pager-retry").disabled);
          assert.equal(await retry.evaluate(button => document.activeElement === button), true, "a failed keyboard retry must remain actionable");
          await page.keyboard.press("Enter"); await page.locator(".gallery-image-pager-stage img").evaluate(image => image.decode());
        }
        assert.equal(await page.locator(".gallery-image-pager-error").isVisible(), false);
        assert.equal(await page.locator(".gallery-image-pager-stage").getAttribute("aria-busy"), null);
        assert.deepEqual(await pagerRetrySnapshot(page), before, "current image recovery must preserve the mounted viewer, thumbnails, page, zoom, route and scroll");
        assert.equal(countRequests(url => url.pathname.startsWith("/api/")), reads, "retry must not reload album metadata");
        await page.keyboard.press("Escape");
        assert.equal(await page.locator(".gallery-reader-open").evaluate(button => button === document.activeElement), true);
      } finally { retryRead.release(); broken?.full.release(); await page.close(); }
    });
    for (const outcome of ["replacement", "closed pager", "same revision", "reopened pager", "deep index", "deep index explicit page"]) await run(`versioned pager image retry: ${outcome}`, async () => {
      const page = await newPage(), detail = url => url.pathname === "/api/photo-sets/A";
      const directory = url => detail(url) && url.searchParams.get("imageLimit") === "all";
      const prefix = url => detail(url) && !directory(url) && !url.searchParams.has("imageOffset");
      const before = "1".repeat(24), after = "2".repeat(24), same = outcome === "same revision", deep = outcome.startsWith("deep index");
      const chooseCurrentPage = outcome === "deep index explicit page", resumedPage = chooseCurrentPage ? 160 : 180;
      const total = deep ? 180 : 1;
      const snapshot = (imageRevision, count = total) => ({ album: { ...album("A", 0, count), imageCount: total, imageRevision } });
      const first = hold(prefix, "", snapshot(before, deep ? 160 : 1));
      const oldDirectory = deep ? hold(directory, "", snapshot(before)) : null;
      let refresh, newDirectory;
      const retry = page.locator(".gallery-image-pager-retry");
      const stageImage = page.locator(".gallery-image-pager-stage img");
      const counter = page.locator(".gallery-image-pager-counter");
      const mountedRevision = () => page.evaluate(() => fixture.state.gallery.album?.imageRevision);
      const openPager = () => page.locator(".gallery-reader-open").click();
      try {
        const opening = open(page, "A"); await requested(first);
        rejectedPhotoRevision = { token: before, status: same ? 503 : 409 };
        first.release(); await opening;
        const route = await page.evaluate(() => ({ url: location.href, history: history.length }));
        await openPager();
        if (deep) {
          await requested(oldDirectory); await settle(page, oldDirectory);
          await page.keyboard.press("End");
          assert.match(await counter.textContent(), /第 180 \/ 180 张/);
        } else assert.equal(await page.locator(".gallery-more").count(), 0);
        await retry.waitFor({ state: "visible" });
        const reads = countRequests(prefix), directoryReads = countRequests(directory);
        refresh = hold(prefix, "", snapshot(same ? before : after, deep ? 160 : 1));
        if (deep) newDirectory = hold(directory, "", snapshot(after));
        firstPhotoFill = "#b13e53";
        await retry.click(); await requested(refresh);
        assert.equal(new URL(refresh.url, base).searchParams.get("imageLimit"), "160");
        assert.equal(countRequests(prefix), reads + 1);
        assert.equal(await retry.isDisabled(), true);
        if (outcome === "closed pager" || outcome === "reopened pager") await page.keyboard.press("Escape");
        if (outcome === "reopened pager") {
          await openPager(); await retry.click();
          await page.getByText("正在检查套图是否已更新", { exact: true }).waitFor();
          assert.equal(countRequests(prefix), reads + 1, "both explicit retries must share the held lookup");
        }
        await settle(page, refresh);
        if (outcome === "closed pager") {
          assert.equal(await mountedRevision(), before, "a closed pager cannot publish the refresh");
          assert.equal(await stageImage.count(), 0);
        } else if (same) {
          assert.equal(await mountedRevision(), before);
          assert.equal(await retry.isDisabled(), false);
          rejectedPhotoRevision = null;
          await retry.click(); await stageImage.evaluate(image => image.decode());
          assert.equal(countRequests(prefix), reads + 1, "same-revision transient errors remain directly retryable");
        } else {
          assert.equal(await mountedRevision(), after);
          await stageImage.evaluate(image => image.decode());
          const imageUrl = new URL(await stageImage.getAttribute("src"), base);
          assert.equal(imageUrl.searchParams.get("archive"), after);
          assert.equal(countRequests(directory), directoryReads, "recovery must use only the bounded prefix");
          if (deep) {
            assert.match(await counter.textContent(), /第 160 \/ 160 张/);
            await page.getByRole("button", { name: "读取完整目录" }).click();
            await requested(newDirectory);
            if (chooseCurrentPage) {
              await counter.click();
              const jump = page.getByRole("textbox", { name: "目标图片序号" });
              assert.equal(await jump.inputValue(), "160");
              await jump.press("Enter");
            } else await page.keyboard.press("ArrowRight");
            await settle(page, newDirectory);
            assert.equal(await counter.textContent(), `第 ${resumedPage} / 180 张`);
            const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("fanhao.photo.readingPositions.v1:guest") || "[]")
              .find(record => record.id === "A"));
            assert.deepEqual(saved, { id: "A", title: "Album A", archive: after, page: resumedPage },
              "resuming the updated archive must return to the displayed recovery page");
          } else {
            const pixel = await stageImage.evaluate(image => {
              const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
              const context = canvas.getContext("2d"); context.drawImage(image, 0, 0, 1, 1);
              return [...context.getImageData(0, 0, 1, 1).data];
            });
            assert.deepEqual(pixel, [177, 62, 83, 255]);
          }
          await page.keyboard.press("Escape");
          assert.equal(await page.locator(".gallery-reader-open").evaluate(button => button === document.activeElement), true);
          if (deep) {
            const reopenedPrefix = hold(prefix, "", snapshot(after, 160));
            const resumeDirectory = hold(directory, "", snapshot(after));
            try {
              reopenedPrefix.release(); await open(page, "A");
              await page.locator(".gallery-photo-resume-button").click();
              await requested(resumeDirectory); await settle(page, resumeDirectory);
              assert.equal(await counter.textContent(), `第 ${resumedPage} / 180 张`);
              await page.keyboard.press("Escape");
            } finally { reopenedPrefix.release(); resumeDirectory.release(); }
          }
        }
        assert.deepEqual(await page.evaluate(() => ({ url: location.href, history: history.length })), route);
      } finally { rejectedPhotoRevision = null; firstPhotoFill = "#729b7c"; first.release(); oldDirectory?.release(); refresh?.release(); newDirectory?.release(); await page.close(); }
    });
    for (const intent of ["active", "closed", "reopened", "browser Back"]) await run(`pager archive replacement from full directory: ${intent}`, async () => {
      const page = await newPage({ real: true });
      const detail = url => url.pathname === "/api/photo-sets/A";
      const directory = url => detail(url) && url.searchParams.get("imageLimit") === "all";
      const before = "1".repeat(24), after = "2".repeat(24);
      const freshCount = intent === "reopened" ? 140 : 180;
      const first = hold(url => detail(url) && !directory(url), "", {
        album: { ...album("A", 0, 160), imageCount: 180, imageRevision: before }
      });
      const full = hold(directory, "", {
        album: { ...album("A", 0, freshCount), imageCount: freshCount, imageRevision: after }
      });
      const pager = page.locator(".gallery-image-pager");
      const openPager = page.locator(".gallery-reader-open");
      const counter = pager.locator(".gallery-image-pager-counter");
      const stage = pager.locator(".gallery-image-pager-stage");
      const zoom = pager.locator(".gallery-image-pager-zoom");
      const jump = pager.getByRole("textbox", { name: "目标图片序号" });
      const directoryReads = countRequests(directory);
      try {
        first.release(); await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        const readerUrl = page.url();
        await openPager.click(); await requested(full);
        await page.keyboard.press("ArrowRight");
        assert.equal(await counter.textContent(), "第 2 / 160 张");
        if (intent === "active") {
          await stage.locator("img").evaluate(element => element.decode());
          await page.keyboard.press("+"); await page.keyboard.press("+");
          assert.equal(await zoom.textContent(), "150%");
          await counter.click(); await jump.fill("27");
          await jump.evaluate(element => element.setSelectionRange(1, 1));
        }
        if (intent === "browser Back") {
          await page.goBack();
          await page.locator(".gallery-card").first().waitFor();
        } else if (intent !== "active") {
          await page.keyboard.press("Escape");
          await pager.waitFor({ state: "detached" });
          if (intent === "reopened") {
            await openPager.click();
            await page.keyboard.press("End");
            assert.equal(await counter.textContent(), "第 160 / 160 张");
          }
        }
        await settle(page, full);
        assert.equal(countRequests(directory), directoryReads + 1, "reuse the directory across pager mounts");
        if (intent === "browser Back") {
          assert.equal(await pager.count(), 0);
          assert.equal(await openPager.count(), 0);
          return;
        }
        assert.equal(page.url(), readerUrl);
        assert.equal(await page.locator(`.gallery-reader-figure[data-gallery-src$="archive=${after}"]`).count(), Math.min(160, freshCount));
        if (intent === "closed") {
          assert.equal(await pager.count(), 0, "a closed pager stays closed");
          return;
        }
        const index = intent === "reopened" ? freshCount : 2;
        assert.equal(await pager.count(), 1, "the current pager survives the archive update");
        assert.equal(await counter.textContent(), `第 ${index} / ${freshCount} 张`);
        const image = stage.locator("img");
        await image.evaluate(element => element.decode());
        const member = new URL(await image.getAttribute("src"), base);
        assert.equal(member.pathname, `/synthetic/A/${index}.svg`);
        assert.equal(member.searchParams.get("archive"), after);
        if (intent === "active") {
          assert.equal(await zoom.textContent(), "150%", "replacement must preserve the zoom on the current page");
          assert.equal(await jump.isVisible(), true, "replacement must preserve the open page jump");
          assert.deepEqual(await jump.evaluate(element => ({
            value: element.value, start: element.selectionStart, end: element.selectionEnd, focused: element === document.activeElement
          })), { value: "27", start: 1, end: 1, focused: true });
          await page.keyboard.press("Escape");
          assert.equal(await pager.count(), 1, "Escape must first close the page jump");
          assert.equal(await counter.evaluate(element => element === document.activeElement), true);
        } else assert.equal(await stage.evaluate(element => element === document.activeElement), true);
        await page.keyboard.press("Escape");
        assert.equal(await openPager.evaluate(element => element === document.activeElement), true);
      } finally { first.release(); full.release(); await page.close(); }
    });
    await run("flat reader failed image stays retryable through viewport updates", async () => {
      const page = await newPage({ observer: false });
      const revision = "1".repeat(24);
      const first = hold(url => url.pathname === "/api/photo-sets/A", "", {
        album: { ...album("A", 0, 18), imageCount: 18, imageRevision: revision }
      });
      const imageRead = url => url.pathname === "/synthetic/A/1.svg" && url.searchParams.get("archive") === revision;
      const figure = page.locator('.gallery-reader-figure[data-image-index="1"]');
      const retry = figure.locator(".gallery-reader-retry");
      try {
        const opening = open(page, "A"); await requested(first);
        rejectedPhotoRevision = { token: revision, status: 409 };
        first.release(); await opening;
        await retry.waitFor({ state: "visible" }); await tick(page);
        const before = countRequests(imageRead);
        await page.evaluate(() => window.dispatchEvent(new Event("resize"))); await tick(page);
        assert.equal(countRequests(imageRead), before, "viewport rescans must not silently retry a failed image");
        assert.equal(await retry.isVisible(), true, "the visible manual retry must survive viewport updates");

        rejectedPhotoRevision = null;
        await figure.click();
        await figure.locator("img[src]").evaluate(image => image.decode());
        assert.equal(countRequests(imageRead), before + 1, "the explicit retry must still load the same archive image");
      } finally { rejectedPhotoRevision = null; first.release(); await page.close(); }
    });
    for (const outcome of ["replacement", "same revision", "newer album", "viewport", "legacy"]) await run(`flat reader image retry: ${outcome}`, async () => {
      const real = outcome === "replacement";
      const page = await newPage({ real, observer: outcome !== "same revision" }), path = "/api/photo-sets/A";
      const listRoute = page.url(), card = page.locator('[data-gallery-album-id="A"]');
      const isDetail = url => url.pathname === path;
      const isDirectory = url => isDetail(url) && url.searchParams.get("imageLimit") === "all";
      const isPrefix = url => isDetail(url) && !isDirectory(url) && !url.searchParams.has("imageOffset");
      const legacy = outcome === "legacy", same = outcome === "same revision", preserveViewport = outcome === "viewport";
      const before = legacy ? null : "1".repeat(24), after = "2".repeat(24), count = preserveViewport ? 18 : 1;
      const snapshot = imageRevision => ({ album: { ...album("A", 0, count), imageCount: count, ...(imageRevision ? { imageRevision } : {}) } });
      const oldImage = url => url.pathname === "/synthetic/A/1.svg" && url.searchParams.get("archive") === before;
      const figure = index => page.locator(`.gallery-reader-figure[data-image-index="${index}"]`);
      const first = hold(isPrefix, "", snapshot(before));
      let refresh;
      try {
        const opening = real ? card.press("Enter") : open(page, "A"); await requested(first);
        rejectedPhotoRevision = { token: before, status: legacy || same ? 503 : 409 };
        first.release(); await opening;
        await figure(1).locator(".gallery-reader-retry").waitFor({ state: "visible" });
        const origin = page.url(), previous = await figure(1).elementHandle();
        const detailReads = countRequests(isDetail), directoryReads = countRequests(isDirectory), imageReads = countRequests(oldImage);
        if (!legacy) refresh = hold(isPrefix, "", snapshot(same ? before : after));
        firstPhotoFill = "#b13e53";
        await figure(1).click();
        await until(() => countRequests(oldImage) > imageReads, "explicit retry must first try its original image");
        if (legacy) {
          await figure(1).locator(".gallery-reader-retry").waitFor({ state: "visible" });
        } else {
          await requested(refresh);
          assert.equal(new URL(refresh.url, base).searchParams.get("imageLimit"), "160");
          assert.equal(await figure(1).getAttribute("aria-busy"), "true");
          await figure(1).evaluate(node => { node.click(); node.click(); });
          assert.equal(await page.locator(".gallery-image-pager").count(), 0, "repeated activation while refreshing cannot open a pager");
          if (outcome === "newer album") await open(page, "B");
        }
        let anchorTop;
        if (preserveViewport) {
          await figure(3).locator(".gallery-reader-retry").waitFor({ state: "visible" });
          await figure(3).click();
          await figure(3).getByText("正在检查套图是否已更新", { exact: true }).waitFor();
          assert.equal(countRequests(isDetail), detailReads + 1, "two failed explicit retries must share one directory request");
          await figure(6).evaluate(node => {
            node.focus({ preventScroll: true });
            window.scrollBy({ top: node.getBoundingClientRect().top + 36, behavior: "instant" });
          });
          await tick(page);
          anchorTop = await figure(6).evaluate(node => node.getBoundingClientRect().top);
        }
        if (refresh) await settle(page, refresh);
        assert.equal(countRequests(isDetail), detailReads + (legacy ? 0 : 1));
        assert.equal(countRequests(isDirectory), directoryReads, "flat recovery must never request the complete directory");
        if (outcome === "newer album") {
          assert.equal(await page.evaluate(() => fixture.state.gallery.album.id), "B");
          assert.equal(await previous.evaluate(node => node.isConnected), false);
        } else if (legacy || same) {
          assert.equal(await previous.evaluate(node => node.isConnected), true);
          await figure(1).getByText("加载失败，点按重试", { exact: true }).waitFor();
          assert.equal(await figure(1).getAttribute("aria-busy"), null);
          rejectedPhotoRevision = null;
          await figure(1).click(); await figure(1).locator("img").evaluate(img => img.decode());
          assert.equal(countRequests(isDetail), detailReads + (legacy ? 0 : 1));
        } else {
          const index = preserveViewport ? 6 : 1;
          const current = figure(index);
          const image = current.locator(`img[src*="archive=${after}"]`);
          await page.waitForFunction(({ index, revision }) => {
            const img = document.querySelector(`.gallery-reader-figure.loaded[data-image-index="${index}"] img`);
            return img?.complete && img.naturalWidth > 0
              && new URL(img.currentSrc, location.href).searchParams.get("archive") === revision;
          }, { index, revision: after });
          const url = new URL(await image.getAttribute("src"), base);
          assert.equal(url.searchParams.get("archive"), after);
          assert.equal(await previous.evaluate(node => node.isConnected), false);
          if (preserveViewport) {
            await tick(page);
            const restoredTop = await current.evaluate(node => node.getBoundingClientRect().top);
            assert(Math.abs(restoredTop - anchorTop) < 3,
              `the live viewport must restore the same numbered image and offset (${anchorTop} -> ${restoredTop})`);
            assert.equal(await current.evaluate(node => document.activeElement === node), true);
          } else {
            const pixel = await current.locator("img").evaluate(image => {
              const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
              const context = canvas.getContext("2d"); context.drawImage(image, 0, 0, 1, 1);
              return [...context.getImageData(0, 0, 1, 1).data];
            });
            assert.deepEqual(pixel, [177, 62, 83, 255]);
          }
          assert.equal(page.url(), origin);
          if (real) {
            await page.locator(".gallery-reader-back").click();
            await page.waitForURL(listRoute); await card.waitFor(); await tick(page);
            assert.equal(await card.evaluate(node => document.activeElement === node), true, "returning keeps the original list opener");
          }
        }
      } finally { rejectedPhotoRevision = null; firstPhotoFill = "#729b7c"; first.release(); refresh?.release(); await page.close(); }
    });
    await run("pager image retry survives late full metadata and preserves newer focus", async () => {
      const page = await newPage(); let broken;
      const retryRead = hold(url => url.pathname === "/synthetic/A/1.svg", "Synthetic retry failure");
      try {
        broken = await openFailedPager(page);
        await page.locator(".gallery-image-pager-top-actions").getByRole("button", { name: "放大图片", exact: true }).click();
        await settle(page, broken.full);
        assert.equal(await page.locator(".gallery-image-pager-range").getAttribute("max"), "10000");
        assert.equal(await page.locator(".gallery-image-pager-error").isVisible(), true, "late full metadata must keep the failed current image actionable");
        assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "125%");
        // Wait for the replacement thumbnail's deliberate 503 to settle first.
        await page.waitForFunction(() => document.querySelector('.gallery-image-pager-thumbnail[data-index="0"] img')?.complete);
        broken.useServer(); await page.locator(".gallery-image-pager-retry").focus(); await page.keyboard.press("Enter"); await requested(retryRead);
        const control = page.locator(".gallery-image-pager-zoom"); await control.focus();
        retryRead.release(); await page.waitForFunction(() => !document.querySelector(".gallery-image-pager-retry").disabled);
        assert.equal(await control.evaluate(button => button === document.activeElement), true, "late retry failure must respect a newer focused control");
        assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "125%");
      } finally { retryRead.release(); broken?.full.release(); await page.close(); }
    });
    for (const error of ["", "Synthetic old retry failure"]) await run(`pager image retry yields to next image ${error ? "failure" : "success"}`, async () => {
      const page = await newPage(); let broken;
      const retryRead = hold(url => url.pathname === "/synthetic/A/1.svg", error);
      try {
        broken = await openFailedPager(page); broken.useServer();
        await page.locator(".gallery-image-pager-retry").click(); await requested(retryRead);
        await page.evaluate(() => { fixture.oldImageRetry = document.querySelector(".gallery-image-pager-retry"); });
        await page.locator(".gallery-image-pager-controls").getByRole("button", { name: "下一张", exact: true }).click();
        await page.locator(".gallery-image-pager-stage img").evaluate(image => image.decode());
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 2 \/ 160 张/);
        assert.equal(await page.locator(".gallery-image-pager-error").isVisible(), false);
        const source = await page.locator(".gallery-image-pager-stage img").getAttribute("src"), reads = countRequests(url => url.pathname === "/synthetic/A/1.svg");
        retryRead.release(); await tick(page);
        await page.evaluate(() => {
          const image = document.querySelector(".gallery-image-pager-stage img"), descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
          fixture.pagerSourceWrites = 0;
          Object.defineProperty(image, "src", {
            get() { return descriptor.get.call(this); },
            set(value) { fixture.pagerSourceWrites++; descriptor.set.call(this, value); }
          });
          fixture.oldImageRetry.dispatchEvent(new MouseEvent("click"));
          document.querySelector(".gallery-image-pager-stage img").dispatchEvent(new Event("error"));
        }); await tick(page);
        assert.equal(await page.evaluate(() => fixture.pagerSourceWrites), 0, "an obsolete retry action cannot replace the current image source");
        assert.equal(await page.locator(".gallery-image-pager-stage img").getAttribute("src"), source);
        assert.equal(await page.locator(".gallery-image-pager-error").isVisible(), false);
        assert.equal(countRequests(url => url.pathname === "/synthetic/A/1.svg"), reads, "an obsolete retry action cannot restart an earlier image");
      } finally { retryRead.release(); broken?.full.release(); await page.close(); }
    });
    await run("pager image retry close and reopen rejects old controls and callbacks", async () => {
      const page = await newPage(); let broken;
      const retryRead = hold(url => url.pathname === "/synthetic/A/1.svg");
      try {
        broken = await openFailedPager(page); broken.useServer();
        await page.locator(".gallery-image-pager-retry").click(); await requested(retryRead);
        await page.evaluate(() => { fixture.oldImageRetry = document.querySelector(".gallery-image-pager-retry"); fixture.oldPagerImage = document.querySelector(".gallery-image-pager-stage img"); });
        await page.keyboard.press("Escape"); await page.locator(".gallery-reader-open").click();
        await page.locator(".gallery-image-pager-stage img").evaluate(image => image.decode());
        const reads = countRequests(url => url.pathname === "/synthetic/A/1.svg");
        retryRead.release();
        await page.evaluate(() => { fixture.oldImageRetry.dispatchEvent(new MouseEvent("click")); fixture.oldPagerImage.dispatchEvent(new Event("load")); fixture.oldPagerImage.dispatchEvent(new Event("error")); }); await tick(page);
        assert.equal(await page.locator(".gallery-image-pager-error").isVisible(), false);
        assert.equal(await page.locator(".gallery-image-pager-stage img").evaluate(image => image.naturalWidth), 800);
        assert.equal(countRequests(url => url.pathname === "/synthetic/A/1.svg"), reads, "closed overlay handlers must not issue another image request");
      } finally { retryRead.release(); broken?.full.release(); await page.close(); }
    });
    for (const width of [1280, 360]) await run(`pager thumbnail strip scrolls through an entire 83-image album at ${width}px`, async () => {
      const page = await newPage();
      await page.setViewportSize({ width, height: 760 });
      const data = { ...album("A", 0, 83), imageCount: 83 };
      const initial = hold(url => url.pathname === "/api/photo-sets/A", "", { album: data });
      try {
        const opening = open(page, "A"); await requested(initial); initial.release(); await opening;
        await page.locator(".gallery-reader-open").click();
        const strip = page.locator(".gallery-image-pager-thumbnails");
        const counter = page.locator(".gallery-image-pager-counter");
        await strip.locator('[data-index="0"]').evaluate(button => { fixture.firstThumb = button; });
        await page.getByRole("button", { name: "下一张", exact: true }).click();
        assert.equal(await strip.locator('[data-index="0"]').evaluate(button => button === fixture.firstThumb), true);
        assert(await strip.locator("button").count() < 30, "large strips should mount only nearby thumbnails");
        if (width === 360) {
          await dragPager(page, "touch", 0.85, 0.5, 0.15, 0.5, ".gallery-image-pager-thumbnails");
          await page.waitForFunction(() => document.querySelector(".gallery-image-pager-thumbnails").scrollLeft > 0);
        }
        await strip.hover(); await page.mouse.wheel(0, 6000);
        const last = strip.locator('[data-index="82"]');
        await last.waitFor();
        assert.match(await counter.textContent(), /第 2 \/ 83 张/, "scrolling thumbnails does not turn the main page");
        await last.click();
        assert.match(await counter.textContent(), /第 83 \/ 83 张/);
        await strip.hover(); await page.mouse.wheel(0, -6000);
        await strip.locator('[data-index="0"]').click();
        assert.match(await counter.textContent(), /第 1 \/ 83 张/);
      } finally { initial.release(); await page.close(); }
    });
    await run("photo archive video mounts the gallery player and fetches only on play", async () => {
      const page = await newPage();
      const video = { id: "fixture-video", title: "示例视频.webm", ext: ".webm", streamUrl: "/synthetic/video/first.webm" };
      const videoOnly = hold(url => url.pathname === "/api/photo-sets/A", "", {
        album: { ...album("A", 0, 0), imageCount: 0, videos: [video] }
      });
      const mixed = hold(url => url.pathname === "/api/photo-sets/B", "", {
        album: { ...album("B", 0, 2), imageCount: 2, videos: [video, { ...video, id: "second", title: "第二段.webm", streamUrl: "/synthetic/video/second.webm" }] }
      });
      const reads = [];
      try {
        const recording = fs.readFileSync(new URL("./fixtures/gallery-archive-clip.webm", import.meta.url));
        await page.route("**/synthetic/video/*.webm", route => {
          reads.push(new URL(route.request().url()).pathname);
          return route.fulfill({ contentType: "video/webm", body: recording });
        });
        const opening = open(page, "A"); await requested(videoOnly); videoOnly.release(); await opening;
        const player = page.locator(".gallery-media-web-player");
        const videoNode = player.locator("video");
        assert.equal(await page.locator(".gallery-reader-open").count(), 0);
        assert.equal(await videoNode.getAttribute("src"), null);
        assert.deepEqual(reads, []);
        await player.getByRole("button", { name: "播放或暂停" }).click();
        await page.waitForFunction(() => {
          const video = document.querySelector(".gallery-media-web-player video");
          return video?.videoWidth || video?.error;
        }, null, { timeout: 5000 });
        const media = await videoNode.evaluate(node => ({ width: node.videoWidth, error: node.error?.message }));
        assert.equal(media.width, 32, JSON.stringify({ media, reads, bytes: recording.length }));
        assert(reads.includes(video.streamUrl));
        await videoNode.evaluate(node => { fixture.retiredVideo = node; });
        const openingMixed = open(page, "B"); await requested(mixed); mixed.release(); await openingMixed;
        await page.waitForFunction(() => !fixture.retiredVideo.hasAttribute("src"));
        assert.equal(await page.locator(".gallery-reader-figure").count(), 2);
        const before = reads.length;
        await page.getByRole("combobox", { name: "归档视频", exact: true }).selectOption("1");
        assert.equal(await videoNode.getAttribute("src"), null);
        assert.equal(reads.length, before);
        await player.getByRole("button", { name: "播放或暂停" }).click();
        await page.waitForFunction(() => document.querySelector(".gallery-media-web-player video")?.videoWidth === 32);
        assert(reads.includes("/synthetic/video/second.webm"));
      } finally { videoOnly.release(); mixed.release(); await page.close(); }
    });
    await run("pager cover editing saves the requested member and updates the album card", async () => {
      const page = await newPage({ real: true, route: "/photo?photoView=albums&category=fixture" });
      const data = { ...album("A", 0, 83), imageCount: 83, coverEditable: true };
      data.images = data.images.map(image => ({ ...image, archivePath: `photos/${image.index}.jpg` }));
      const initial = hold(url => url.pathname === "/api/photo-sets/A", "", { album: data });
      const writes = [];
      const coverUrl = "/media/gallery-cover/A?cover=fixture-new";
      await page.route(url => url.pathname === "/media/gallery-cover/A" && url.searchParams.get("cover") === "fixture-new", route => route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="150"><rect width="120" height="150" fill="#729b7c"/></svg>'
      }));
      await page.route("**/api/photo-sets/A/cover", async route => {
        writes.push({ method: route.request().method(), body: route.request().postDataJSON() });
        if (writes.length === 1) await route.fulfill({ status: 409, json: { error: "Synthetic conflict" } });
        else await route.fulfill({ json: { coverImageIndex: 23, coverUrl } });
      });
      try {
        await clickAlbum(page, "A"); await requested(initial); initial.release(); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-figure").first().press("Enter");
        await page.getByRole("button", { name: "编辑封面", exact: true }).click();
        const input = page.locator(".gallery-image-pager-jump input");
        assert.equal(await input.inputValue(), "1");
        await input.fill("84"); await input.press("Enter");
        assert.equal(await input.getAttribute("aria-invalid"), "true");
        assert.equal(writes.length, 0);
        await input.fill("23"); await input.press("Enter");
        await page.getByText("Synthetic conflict", { exact: true }).waitFor();
        assert.equal(await input.inputValue(), "23");
        await input.press("Enter");
        await page.getByText("第 23 张已设为封面", { exact: true }).waitFor();
        assert.deepEqual(writes, Array.from({ length: 2 }, () => ({ method: "PUT", body: { imageIndex: 23, memberPath: "photos/23.jpg" } })));
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 1 \/ 83 张/);
        await page.keyboard.press("Escape");
        await page.locator(".gallery-reader-open").click();
        await page.getByRole("button", { name: "编辑封面", exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".gallery-reader-back").click();
        await page.waitForFunction(() => {
          const image = document.querySelector('[data-gallery-album-id="A"] img');
          return image?.complete && image.naturalWidth > 0 && new URL(image.src).searchParams.get("cover") === "fixture-new";
        });
      } finally { initial.release(); await page.close(); }
    });
    await run("pager cover editing keeps one save pending after the pager closes", async () => {
      const page = await newPage({ real: true, route: "/photo?photoView=albums&category=fixture", ignoreAbort: false });
      const data = { ...album("A", 0, 3), imageCount: 3, coverEditable: true };
      data.images = data.images.map(image => ({ ...image, archivePath: `photos/${image.index}.jpg` }));
      const initial = hold(url => url.pathname === "/api/photo-sets/A", "", { album: data });
      const firstStarted = Promise.withResolvers();
      const firstRelease = Promise.withResolvers();
      const writes = [];
      const coverEditor = page.getByRole("button", { name: "编辑封面", exact: true });
      await page.route("**/api/photo-sets/A/cover", async route => {
        const request = route.request();
        const body = request.postDataJSON();
        writes.push({ method: request.method(), body });
        if (writes.length === 1) {
          firstStarted.resolve();
          await firstRelease.promise;
        }
        await route.fulfill({ json: { coverImageIndex: body.imageIndex, coverUrl: `/synthetic/A/cover.svg?cover=fixture-${body.imageIndex}` } });
      });
      try {
        await clickAlbum(page, "A"); await requested(initial); initial.release(); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-open").click();
        await coverEditor.click();
        const input = page.locator(".gallery-image-pager-jump input");
        await input.fill("2"); await input.press("Enter"); await requested({ requested: firstStarted.promise });
        await page.locator(".gallery-image-pager-top > button").first().click();
        await page.locator(".gallery-image-pager").waitFor({ state: "detached" });

        await page.locator(".gallery-reader-open").click();
        await coverEditor.click();
        await input.fill("3"); await input.press("Enter");
        await page.waitForFunction(() => document.querySelector("#galleryPagerJumpError")?.textContent
          || document.querySelector(".gallery-image-pager-cover-status")?.textContent);
        assert.equal(writes.length, 1, "reopening cannot submit another cover write before the first receipt");
        assert.equal(await page.evaluate(() => __transport.aborted.includes("/api/photo-sets/A/cover")), false);
        await page.getByText("正在保存这套图的封面，请稍后重试。", { exact: true }).waitFor();
        assert.equal(await input.inputValue(), "3");

        firstRelease.resolve();
        await page.waitForFunction(() => __transport.settled.some(entry => entry.url === "/api/photo-sets/A/cover" && entry.ok));
        await tick(page);
        assert.equal(await input.inputValue(), "3", "the old receipt preserves the new editor's draft");
        assert.equal(await page.locator(".gallery-image-pager-cover-status").textContent(), "");
        await input.press("Enter");
        await page.getByText("第 3 张已设为封面", { exact: true }).waitFor();
        assert.deepEqual(writes, [2, 3].map(imageIndex => ({ method: "PUT", body: { imageIndex, memberPath: `photos/${imageIndex}.jpg` } })));
      } finally { initial.release(); firstRelease.resolve(); await page.close(); }
    });
    await run("pager cover editing verifies a lost receipt against the selected archive", async () => {
      const page = await newPage({ real: true, route: "/photo?photoView=albums&category=fixture", ignoreAbort: false });
      const data = { ...album("A", 0, 3), imageCount: 3, coverEditable: true, imageRevision: "a".repeat(24) };
      data.images = data.images.map(image => ({ ...image, archivePath: `photos/${image.index}.jpg` }));
      const initial = hold(url => url.pathname === "/api/photo-sets/A", "", { album: data });
      const writes = [];
      let confirmation = null, reads = 0;
      await page.route(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "1", route => {
        reads++;
        return route.fulfill({ json: { album: confirmation } });
      });
      await page.route("**/api/photo-sets/A/cover", async route => {
        const body = route.request().postDataJSON();
        writes.push(body);
        confirmation = { ...data, images: data.images.slice(0, 1), coverImageIndex: body.imageIndex,
          coverUrl: `/synthetic/A/cover.svg?cover=fixture-${body.imageIndex}` };
        if (writes.length === 1) return route.abort("failed");
        if (writes.length === 3) {
          await page.evaluate(async () => {
            const { publishWebAccountChange } = await import("/platform/accounts/session-context.js");
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = () => { throw new Error("Synthetic unavailable storage"); };
            try { publishWebAccountChange("replacement-owner"); }
            finally { Storage.prototype.setItem = setItem; }
          });
          return route.abort("failed");
        }
        confirmation.imageRevision = "b".repeat(24);
        return route.fulfill({ json: {} });
      });
      try {
        await clickAlbum(page, "A"); await requested(initial); initial.release(); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-open").click();
        const editor = page.getByRole("button", { name: "编辑封面", exact: true });
        const input = page.locator(".gallery-image-pager-jump input");
        await editor.click(); await input.fill("2"); await input.press("Enter");
        await page.getByText("第 2 张已设为封面", { exact: true }).waitFor({ timeout: 5000 });
        assert.equal(writes.length, 1);
        assert.equal(reads, 1);

        await editor.click(); await input.fill("3"); await input.press("Enter");
        await page.getByText("封面保存结果尚未确认，请重新打开套图查看。", { exact: true }).waitFor({ timeout: 5000 });
        assert.equal(await input.inputValue(), "3");
        assert.equal(reads, 2);

        await input.fill("1"); await input.press("Enter");
        await page.getByText("封面保存结果尚未确认，请重新打开套图查看。", { exact: true }).waitFor({ timeout: 5000 });
        assert.deepEqual(writes, [2, 3, 1].map(imageIndex => ({
          imageIndex, memberPath: `photos/${imageIndex}.jpg`, imageRevision: data.imageRevision
        })));
        assert.equal(reads, 2, "an account change with unavailable storage must not read through the new account");
      } finally { initial.release(); await page.close(); }
    });
    await run("pager keyboard modal focus and opener restoration", async () => {
      const page = await newPage({ real: true });
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await clickAlbum(page, "A"); await readerTitle(page, "Album A");
        await page.locator(".gallery-reader-open").click(); await requested(full);
        assert.equal(await page.locator(".gallery-image-pager-stage").evaluate(node => node === document.activeElement), true);
        const close = page.locator(".gallery-image-pager-top > button").first();
        await close.focus(); await page.keyboard.press("Shift+Tab");
        assert.equal(await page.locator(".gallery-image-pager-thumbnail").last().evaluate(node => node === document.activeElement), true, "reverse Tab wraps inside the modal");
        await page.keyboard.press("Tab");
        assert.equal(await close.evaluate(node => node === document.activeElement), true, "forward Tab wraps inside the modal");
        for (let index = 0; index < 22; index++) {
          await page.keyboard.press("Tab");
          assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest(".gallery-image-pager"))), true, "Tab must never reach the album behind the reader");
        }
        await page.evaluate(() => document.querySelector(".gallery-reader-back").focus());
        assert.equal(await page.locator(".gallery-image-pager-stage").evaluate(node => node === document.activeElement), true, "background programmatic focus remains in the modal");
        await page.keyboard.press("Escape");
        assert.equal(await page.locator(".gallery-image-pager").count(), 0);
        assert.equal(await page.locator(".gallery-reader-open").evaluate(node => node === document.activeElement), true, "closing restores the actual opener");
        assert.equal(await page.evaluate(() => document.body.style.overflow), "");
        await page.locator(".gallery-reader-open").press("Enter");
        await page.keyboard.press("Escape");
        assert.equal(await page.locator(".gallery-reader-open").evaluate(node => node === document.activeElement), true, "reopen retains a fresh focus owner");
      } finally { full.release(); await page.close(); }
    });
    await run("pager keyboard thumbnail focus survives navigation and metadata", async () => {
      const page = await newPage();
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await open(page, "A"); await page.locator(".gallery-reader-open").click(); await requested(full);
        await page.locator('.gallery-image-pager-thumbnail[data-index="2"]').focus();
        await page.keyboard.press("Enter");
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 3 \/ 160 张/);
        assert.equal(await page.evaluate(() => document.activeElement.matches('.gallery-image-pager-thumbnail[data-index="2"]')), true, "thumbnail activation must retain keyboard focus after replacing the strip");
        await settle(page, full);
        await page.waitForFunction(() => document.querySelector(".gallery-image-pager-range")?.max === "10000");
        assert.equal(await page.evaluate(() => document.activeElement.matches('.gallery-image-pager-thumbnail[data-index="2"]')), true, "late full metadata must preserve the focused thumbnail");
        await page.keyboard.press("ArrowRight");
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 4 \/ 10,000 张/);
        assert.equal(await page.evaluate(() => document.activeElement.matches('.gallery-image-pager-thumbnail[data-index="3"]')), true, "arrow navigation must focus the newly selected thumbnail");
      } finally { full.release(); await page.close(); }
    });
    await run("pager keyboard controls remain visible while focused", async () => {
      const page = await newPage({ clock: true });
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await open(page, "A");
        // Let opening and decoding settle before starting the idle interval.
        // A late pointer move or image load would reveal the controls again.
        await page.locator(".gallery-reader-open").press("Enter"); await requested(full);
        await page.locator(".gallery-image-pager-stage img").evaluate(image => image.decode());
        await tick(page);
        await page.locator(".gallery-image-pager-range").focus();
        await page.clock.fastForward(2501);
        assert.equal(await page.locator(".gallery-image-pager").evaluate(node => node.classList.contains("chrome-hidden")), false, "idle timeout must not hide a focused control");
        await page.locator(".gallery-image-pager-stage").focus();
        await page.clock.fastForward(2501);
        assert.equal(await page.locator(".gallery-image-pager").evaluate(node => node.classList.contains("chrome-hidden")), true, "idle image viewing still hides chrome");
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(".gallery-image-pager").evaluate(node => node.classList.contains("chrome-hidden")), false, "Tab reveals the control that receives focus");
      } finally { full.release(); await page.close(); }
    });
    await run("pager keyboard preserves modified shortcuts and native controls", async () => {
      const page = await newPage();
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
      try {
        await open(page, "A"); await page.locator(".gallery-reader-open").click(); await requested(full);
        await page.keyboard.press("ArrowRight");
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 2 \/ 160 张/);
        for (const init of [{ ctrlKey: true, key: "ArrowRight" }, { metaKey: true, key: "End" }, { altKey: true, key: "Home" }, { ctrlKey: true, key: "+" }, { isComposing: true, key: "ArrowRight" }]) {
          const cancelled = await page.evaluate(value => {
            const event = new KeyboardEvent("keydown", { ...value, bubbles: true, cancelable: true });
            document.querySelector(".gallery-image-pager-stage").dispatchEvent(event);
            return event.defaultPrevented;
          }, init);
          assert.equal(cancelled, false, `reader must leave modified/composing key alone: ${JSON.stringify(init)}`);
          assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 2 \/ 160 张/);
          assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "100%");
        }
        await page.locator(".gallery-image-pager-range").focus(); await page.keyboard.press("End");
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 160 \/ 160 张/);
        await page.keyboard.press("Home");
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 1 \/ 160 张/);
        await page.keyboard.press("ArrowRight");
        assert.equal(await page.locator(".gallery-image-pager-range").inputValue(), "2");
        await page.keyboard.press("Escape");
        const cancelled = await page.evaluate(() => {
          const event = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
          document.dispatchEvent(event); return event.defaultPrevented;
        });
        assert.equal(cancelled, false, "closed reader releases its keyboard handler");
        await page.locator(".gallery-reader-back").focus();
        assert.equal(await page.locator(".gallery-reader-back").evaluate(node => node === document.activeElement), true, "closed reader releases its focus guard");
      } finally { full.release(); await page.close(); }
    });
    await run("host pager late metadata retains page and zoom", async () => {
      const page = await newPage({ real: true });
      try {
        await clickAlbum(page, "A"); await readerTitle(page, "Album A"); const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
        await page.locator(".gallery-reader-open").click(); await requested(full);
        const next = page.locator(".gallery-image-pager-controls").getByRole("button", { name: "下一张", exact: true }); await next.click(); await next.click();
        await page.locator(".gallery-image-pager-top-actions").getByRole("button", { name: "放大图片", exact: true }).click();
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 3 \/ 160 张/);
        const src = await page.locator(".gallery-image-pager-stage img").getAttribute("src"); await settle(page, full);
        await page.waitForFunction(() => document.querySelector(".gallery-image-pager-range")?.max === "10000");
        assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 3 \/ 10,000 张/); assert.equal(await page.locator(".gallery-image-pager-zoom").textContent(), "125%");
        assert.equal(await page.locator(".gallery-image-pager-stage img").getAttribute("src"), src);
      } finally { await page.close(); }
    });
    await run("full metadata single flight and stale overlay", async () => {
      const page = await newPage();
      try {
        await open(page, "A"); const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all"), before = countRequests(full.match);
        await page.locator(".gallery-reader-open").click(); await requested(full); await page.keyboard.press("Escape"); await page.locator(".gallery-reader-open").click(); await tick(page);
        assert.equal(countRequests(full.match) - before, 1, "reopening shares the full metadata task"); await open(page, "B"); await settle(page, full);
        assert.equal(await page.evaluate(() => fixture.state.gallery.album.id), "B"); assert.equal(await page.evaluate(() => Boolean(fixture.state.gallery.album.fullImages)), false); assert.equal(await page.locator(".gallery-image-pager").count(), 0);
      } finally { await page.close(); }
    });
    await run("photo image integrity rejects a shifted first page before opening the reader", async () => {
      const page = await newPage({ real: true });
      const first = url => url.pathname === "/api/photo-sets/A" && !url.searchParams.has("imageOffset");
      const wrong = hold(first, "", { album: { ...album("A", 160, 160), imageOffset: 160 } }), valid = hold(first);
      try {
        await clickAlbum(page, "A"); await requested(wrong); await settle(page, wrong);
        assert.equal(await page.locator(".gallery-reader-figure").count(), 0, "a later range must not become the start of the reader");
        const retry = page.getByRole("button", { name: "重试读取套图", exact: true });
        assert(await retry.isVisible());
        await retry.press("Enter"); await requested(valid); await settle(page, valid);
        await readerTitle(page, "Album A");
        assert.equal(await page.locator(".gallery-reader-figure").count(), 160);
      } finally { wrong.release(); valid.release(); await page.close(); }
    });
    await run("photo image integrity retries a malformed continuation at the same offset", async () => {
      const page = await newPage();
      const tail = url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageOffset") === "160";
      try {
        await open(page, "A");
        await page.evaluate(() => { fixture.earlier = fixture.state.gallery.album; fixture.first = document.querySelector(".gallery-reader-figure"); });
        const button = page.locator(".gallery-more");
        for (const corrupt of [
          data => { data.imageOffset = 161; },
          data => { data.images[60].index = 350; },
          data => { data.images[60] = null; },
          data => { data.images[60].url = " "; },
          data => { data.imageCount = "unknown"; },
          data => { data.images.pop(); },
          data => { data.imagesTruncated = false; }
        ]) {
          const data = { ...album("A", 160, 160), imageOffset: 160, imageLimit: 160, imagesTruncated: true };
          corrupt(data);
          const broken = hold(tail, "", { album: data });
          try {
            await more(page); await requested(broken); await settle(page, broken);
            assert(await page.evaluate(() => fixture.earlier === fixture.state.gallery.album && fixture.first.isConnected),
              "an invalid continuation must leave accepted images and metadata intact");
            assert.equal(await page.locator(".gallery-reader-figure").count(), 160);
            assert(await button.isEnabled()); assert.match(await button.textContent(), /重试/);
          } finally { broken.release(); }
        }
        const fixed = hold(tail);
        try {
          await more(page); await requested(fixed); await settle(page, fixed);
          assert(await page.evaluate(() => fixture.first.isConnected && fixture.state.gallery.album.images.length === 320
            && fixture.state.gallery.album.images.every((image, index) => image.index === index + 1)));
        } finally { fixed.release(); }
      } finally { await page.close(); }
    });
    await run("photo image integrity keeps a malformed complete directory out of the pager cache", async () => {
      const page = await newPage();
      const all = url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all";
      const directory = { ...album("A", 0, 10000), imageOffset: 0, imageLimit: 10000, imagesTruncated: false };
      directory.images[9500] = directory.images[4500];
      const wrong = hold(all, "", { album: directory }), fixed = hold(all);
      try {
        await open(page, "A"); await page.locator(".gallery-reader-open").click(); await requested(wrong); await settle(page, wrong);
        assert.equal(await page.evaluate(() => Boolean(fixture.state.gallery.album.fullImages)), false, "a duplicate cannot displace a missing image");
        const retry = page.locator(".gallery-image-pager-catalog-retry");
        assert(await retry.isVisible());
        await retry.press("Enter"); await requested(fixed); await settle(page, fixed);
        assert.equal(await page.locator(".gallery-image-pager-range").getAttribute("max"), "10000");
        assert.equal(await page.evaluate(() => fixture.state.gallery.album.fullImages[9500].index), 9501);
      } finally { wrong.release(); fixed.release(); await page.close(); }
    });

    await run("photo inline append avoids reindexing previously accepted pages", async () => {
      const page = await newPage();
      try {
        await open(page, "A");
        const result = await page.evaluate(async () => {
          let reads = 0;
          const first = fixture.state.gallery.album.images;
          const watched = [];
          let images = first;
          // Exercise the reader's real paging API without mounting 10000 figures.
          for (let offset = 160; offset < 10000; offset += 160) {
            for (const image of images.slice(watched.length)) {
              const index = image.index;
              Object.defineProperty(image, "index", { get() { reads++; return index; } });
              watched.push(image);
            }
            const previous = images;
            const album = await fixture.page.loadPhotoReaderImages(offset + 160);
            images = album.images;
            if (previous.length !== offset || images.length !== Math.min(offset + 160, 10000)) throw new Error("unstable page boundary");
          }
          return { reads, firstLength: first.length, total: images.length,
            stable: watched.every((image, index) => image === images[index]),
            ordered: images.every((image, index) => image.index === index + 1) };
        });
        console.log("PHOTO_INLINE_APPEND_MEASUREMENT " + JSON.stringify(result));
        assert.equal(result.firstLength, 160);
        assert.equal(result.total, 10000);
        assert(result.ordered && result.stable, "continuations keep every image in archive order without replacing earlier records");
        assert(result.reads <= result.total, "continuous appends must not repeatedly walk all accepted images");
      } finally { await page.close(); }
    });

    for (const profile of ["revisioned", "legacy", "directory missing revision", "noncontiguous prefix"]) {
      await run("photo inline directory reuse: " + profile, async () => {
        const page = await newPage();
        const revision = "1".repeat(24), reads = [];
        try {
          await page.route(url => url.pathname === "/api/photo-sets/A", (route) => {
            const params = new URL(route.request().url()).searchParams;
            const full = params.get("imageLimit") === "all";
            const offset = Number(params.get("imageOffset") || 0);
            const limit = full ? 10000 : Number(params.get("imageLimit"));
            const versioned = profile !== "legacy" && (!full || profile !== "directory missing revision");
            const snapshot = album("A", offset, limit);
            if (profile === "noncontiguous prefix" && !full && offset === 0) snapshot.images[0].index = 2;
            const body = JSON.stringify({ album: { ...snapshot, imageOffset: offset,
              ...(versioned ? { imageRevision: revision } : {}) } });
            reads.push({ offset, limit, bytes: Buffer.byteLength(body) });
            return route.fulfill({ body, contentType: "application/json" });
          });
          await open(page, "A");
          await page.locator(".gallery-reader-open").click();
          await page.waitForFunction(() => document.querySelector(".gallery-image-pager-range")?.max === "10000");
          await page.keyboard.press("Escape");
          const figure = page.locator(".gallery-reader-figure").first();
          await figure.evaluate(node => { fixture.cachedPrefixFigure = node; });
          const prior = reads.length;
          await page.evaluate(() => {
            document.querySelector(".gallery-more").click();
            fixture.sameCachedPage = fixture.page.loadPhotoReaderImages(320) === fixture.page.loadPhotoReaderImages(320);
          });
          assert.equal(await page.evaluate(() => fixture.sameCachedPage), true, "the inline continuation stays single-flight");
          await page.waitForFunction(expected => document.querySelectorAll(".gallery-reader-figure").length === expected,
            profile === "noncontiguous prefix" ? 319 : 320);
          if (profile === "revisioned") {
            for (const total of [480, 640]) {
              await more(page);
              await page.waitForFunction(count => document.querySelectorAll(".gallery-reader-figure").length === count, total);
            }
            const appended = await page.evaluate(() => fixture.state.gallery.album.images.slice(160).map(image => ({
              index: image.index, revision: new URL(image.url, location.href).searchParams.get("archive")
            })));
            assert.equal(appended.length, 480);
            assert(appended.every((image, index) => image.index === index + 161 && image.revision === revision));
            assert.equal(await figure.evaluate(node => node === fixture.cachedPrefixFigure), true);
            assert.deepEqual(reads.slice(prior), [], "already downloaded revisioned pages must not make offset reads");
            console.log("PHOTO_DIRECTORY_APPEND_MEASUREMENT " + JSON.stringify({ rowsReused: appended.length, offsetReads: reads.length - prior }));
          } else {
            assert.deepEqual(reads.slice(prior).map(({ offset, limit }) => [offset, limit]), [[160, 160]],
              "an unversioned complete directory or noncontiguous prefix must keep the ordinary archive validation read");
          }
        } finally { await page.close(); }
      });
    }
    for (const overlap of [false, true]) await run(`photo inline directory reuse: rejected member refreshes the archive revision${overlap ? " during append" : ""}`, async () => {
      const page = await newPage({ observer: false });
      const before = "1".repeat(24), after = "2".repeat(24), reads = [];
      const total = overlap ? 560 : 400;
      const refreshGate = Promise.withResolvers();
      let revision = before;
      try {
        await page.route(url => url.pathname === "/api/photo-sets/A", async (route) => {
          const params = new URL(route.request().url()).searchParams;
          const offset = Number(params.get("imageOffset") || 0);
          const limit = params.get("imageLimit") === "all" ? total : Number(params.get("imageLimit"));
          reads.push({ revision, offset, limit });
          if (overlap && revision === after && reads.length === 3) await refreshGate.promise;
          return route.fulfill({ json: { album: { ...album("A", offset, Math.min(limit, total - offset)),
            imageCount: total, imageOffset: offset, imageRevision: revision } } });
        });
        await open(page, "A");
        await page.locator(".gallery-reader-open").click();
        await page.waitForFunction(count => document.querySelector(".gallery-image-pager-range")?.max === String(count), total);
        await page.keyboard.press("Escape");
        rejectedPhotoRevision = { token: before, status: 409 };
        revision = after;
        await more(page);
        const appended = page.locator('.gallery-reader-figure[data-image-index="161"]');
        const retry = appended.locator(".gallery-reader-retry");
        const deadline = Date.now() + 5000;
        while (!await retry.isVisible()) {
          assert(Date.now() < deadline, "the rejected cached member must become retryable");
          await appended.scrollIntoViewIfNeeded();
          await tick(page);
        }
        assert.equal(reads.length, 2, "reuse must keep the old revision on member URLs and avoid an offset read");
        const positionFigure = async (figure) => {
          await figure.evaluate(node => {
            node.focus({ preventScroll: true });
            window.scrollBy({ top: node.getBoundingClientRect().top + 36, behavior: "instant" });
          });
          await tick(page);
          return figure.evaluate(node => node.getBoundingClientRect().top);
        };
        let target = appended, targetIndex = 161;
        let anchorTop = await positionFigure(target);
        await appended.press("Enter");
        if (overlap) {
          await until(() => reads.length === 3, "the new revision request must be held before appending");
          assert.deepEqual(reads[2], { revision: after, offset: 0, limit: 320 });
          await more(page);
          targetIndex = 401;
          target = page.locator(`.gallery-reader-figure[data-image-index="${targetIndex}"]`);
          await target.scrollIntoViewIfNeeded();
          await target.locator(".gallery-reader-retry").waitFor({ state: "visible" });
          anchorTop = await positionFigure(target);
          assert.equal(await page.locator(".gallery-reader-figure").count(), 480);
          assert.equal(reads.length, 3, "the old reader can append from its cached directory during the refresh");
          refreshGate.resolve();
        }
        await page.waitForFunction(expected => fixture.state.gallery.album.imageRevision === expected, after);
        const retained = overlap ? 480 : 320;
        assert.equal(await page.locator(".gallery-reader-figure").count(), retained, "refresh preserves the prefix that the reader already loaded");
        assert.equal(await page.evaluate(() => Boolean(fixture.state.gallery.album.fullImages)), false);
        assert.deepEqual(reads.at(-1), { revision: after, offset: 0, limit: retained });
        await page.waitForFunction(({ index, expected }) => {
          const image = document.querySelector(`.gallery-reader-figure.loaded[data-image-index="${index}"] img`);
          return image?.naturalWidth > 0 && new URL(image.currentSrc).searchParams.get("archive") === expected;
        }, { index: targetIndex, expected: after });
        await tick(page);
        const restored = await target.evaluate(node => ({ top: node.getBoundingClientRect().top, focused: document.activeElement === node }));
        assert(Math.abs(restored.top - anchorTop) < 3, `deep viewport stays on the same member (${anchorTop} -> ${restored.top})`);
        assert.equal(restored.focused, true);
        await more(page);
        await page.waitForFunction(count => document.querySelectorAll(".gallery-reader-figure").length === count, total);
        assert.deepEqual(reads.at(-1), { revision: after, offset: retained, limit: 80 });
      } finally { refreshGate.resolve(); rejectedPhotoRevision = null; await page.close(); }
    });

    for (const shrink of [false, true]) await run(`photo archive change: ${shrink ? "shrink retries from the first page" : "same-count replacement retires the old directory"}`, async () => {
      const page = await newPage(), path = "/api/photo-sets/A";
      const prefix = url => url.pathname === path && !url.searchParams.has("imageOffset") && url.searchParams.get("imageLimit") !== "all";
      const append = url => url.pathname === path && url.searchParams.has("imageOffset");
      const snapshot = (offset, limit, replacement) => {
        const count = replacement && shrink ? 10 : 400;
        const payload = album("A", offset, Math.min(limit, Math.max(0, count - offset)));
        return { album: { ...payload,
          imageCount: count, imageOffset: offset, updatedAt: "same-timestamp",
          ...(shrink ? { archiveIdentity: replacement ? "after" : "before" }
            : { imageRevision: replacement ? "2".repeat(24) : "1".repeat(24) }),
          images: replacement ? payload.images.map(image => ({ ...image, name: `replacement ${image.index}` })) : payload.images } };
      };
      const first = hold(prefix, "", snapshot(0, 160, false));
      const continuation = hold(append, "", snapshot(160, 160, true));
      const restart = hold(prefix, shrink ? "Synthetic first page unavailable" : "", shrink ? null : snapshot(0, 160, true));
      const full = shrink ? null : hold(url => url.pathname === path && url.searchParams.get("imageLimit") === "all", "", snapshot(0, 400, false));
      const firstImage = page.locator(".gallery-reader-figure img").first();
      const readPixel = async () => {
        await page.waitForFunction(() => document.querySelector(".gallery-reader-figure img")?.naturalWidth > 0);
        return firstImage.evaluate(image => {
          const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d"); context.drawImage(image, 0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data];
        });
      };
      try {
        first.release(); await open(page, "A");
        if (!shrink) {
          assert.deepEqual(await readPixel(), [114, 155, 124, 255]);
          firstPhotoFill = "#b13e53";
        }
        if (full) {
          await page.evaluate(() => { fixture.oldFull = fixture.page.fullPhotoReaderImages(); });
          await requested(full);
        }
        const previous = await page.locator(".gallery-reader-figure").first().elementHandle();
        const before = countRequests(prefix), appended = countRequests(append);
        await more(page); await requested(continuation); await settle(page, continuation);
        assert.equal(countRequests(prefix), before + 1, "an obsolete offset must restart from the first page");
        assert.equal(await previous.evaluate(node => node.isConnected), true, "old figures stay mounted until a fresh first page is ready");
        if (full) {
          await settle(page, full);
          assert.equal(await page.evaluate(async () => (await fixture.oldFull).length), 0, "a late old directory must be retired during the restart");
        }
        await settle(page, restart);
        if (shrink) {
          assert.equal(await page.locator(".gallery-more").textContent(), "Synthetic first page unavailable");
          assert.equal(await page.locator(".gallery-reader-figure").count(), 160);
          const retry = hold(prefix, "", snapshot(0, 160, true));
          try { await more(page); await requested(retry); await settle(page, retry); }
          finally { retry.release(); }
        }
        assert.equal(countRequests(append), appended + 1, "retry must not ask for the obsolete offset again");
        assert.equal(await previous.evaluate(node => node.isConnected), false);
        assert.equal(await page.locator(".gallery-reader-figure").count(), shrink ? 10 : 160);
        assert.deepEqual(await page.evaluate(() => ({
          revision: fixture.state.gallery.album.imageRevision || fixture.state.gallery.album.archiveIdentity,
          names: fixture.state.gallery.album.images.every(image => image.name.startsWith("replacement ")),
          hasOldDirectory: Boolean(fixture.state.gallery.album.fullImages)
        })), { revision: shrink ? "after" : "2".repeat(24), names: true, hasOldDirectory: false });
        if (shrink) assert.equal(await page.locator(".gallery-more").count(), 0);
        else {
          assert.deepEqual(await readPixel(), [177, 62, 83, 255], "the same member URL must decode fresh bytes after archive replacement");
          const imageUrl = new URL(await firstImage.getAttribute("src"), base);
          assert.equal(imageUrl.pathname, "/synthetic/A/1.svg");
          assert.equal(imageUrl.searchParams.get("archive"), "2".repeat(24));
        }
      } finally { firstPhotoFill = "#729b7c"; first.release(); continuation.release(); restart.release(); full?.release(); await page.close(); }
    });
    for (const observer of [true, false]) await run(`append retains DOM queue ${observer ? "observer" : "fallback"}`, async () => {
      const page = await newPage({ observer });
      try {
        await open(page, "A"); await page.waitForFunction(() => document.querySelector(".gallery-reader-figure")?.classList.contains("loaded")); await tick(page);
        const pending = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.has("imageOffset"));
        const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all"), before = countRequests(pending.match);
        await page.evaluate(() => {
          fixture.first = document.querySelector(".gallery-reader-figure"); fixture.img = fixture.first.querySelector("img"); fixture.readerObserver = __readerObservers.at(-1); fixture.viewer = document.querySelector(".gallery-reader-images");
          const button = document.querySelector(".gallery-more"); button.dispatchEvent(new MouseEvent("click")); button.dispatchEvent(new MouseEvent("click"));
        }); await requested(pending); await page.locator(".gallery-reader-open").click(); await requested(full);
        await page.locator(".gallery-image-pager-controls").getByRole("button", { name: "下一张", exact: true }).click(); await page.evaluate(() => { fixture.overlay = document.querySelector(".gallery-image-pager"); }); await settle(page, pending);
        assert.equal(countRequests(pending.match) - before, 1, "double append click issues one page request"); assert.equal(await page.locator(".gallery-reader-figure").count(), 320);
        assert.equal(await page.evaluate(() => new Set(fixture.state.gallery.album.images.map(image => image.index)).size), 320);
        assert.equal(await page.evaluate(() => fixture.first === document.querySelector(".gallery-reader-figure") && fixture.img === fixture.first.querySelector("img") && fixture.viewer === document.querySelector(".gallery-reader-images")), true);
        assert.equal(await page.evaluate(() => fixture.overlay === document.querySelector(".gallery-image-pager")), true); assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 2 \/ 160 张/);
        if (observer) assert.deepEqual(await page.evaluate(() => ({ same: fixture.readerObserver === __readerObservers.at(-1), disconnected: fixture.readerObserver.disconnected, observed: fixture.readerObserver.observed.size })), { same: true, disconnected: false, observed: 320 });
        await settle(page, full); assert.match(await page.locator(".gallery-image-pager-counter").textContent(), /第 2 \/ 10,000 张/); await page.keyboard.press("Escape");
        // Decoding the synthetic 800x1000 neighbours changes intrinsic heights.
        // Keep the target in view while those heights settle, just as scrolling
        // toward it would; an unregistered appended figure still never loads.
        const deadline = Date.now() + 5000;
        while (!await page.evaluate(() => document.querySelector('.gallery-reader-figure[data-image-index="161"]')?.classList.contains("loaded"))) {
          assert(Date.now() < deadline, "appended figure must enter the existing image loader");
          await page.locator('.gallery-reader-figure[data-image-index="161"]').scrollIntoViewIfNeeded(); await tick(page);
        }
      } finally { await page.close(); }
    });
    await run("page task single flight and summary preserves overlay", async () => {
      const page = await newPage();
      try {
        await open(page, "A"); const pending = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.has("imageOffset"));
        await page.evaluate(() => { const a = fixture.page.loadPhotoReaderImages(320), b = fixture.page.loadPhotoReaderImages(320); fixture.sameTask = a === b; fixture.task = a; }); await requested(pending);
        assert.equal(await page.evaluate(() => fixture.sameTask), true); await settle(page, pending); await page.evaluate(() => fixture.task);
        const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all"); await page.locator(".gallery-reader-open").click(); await requested(full);
        await page.evaluate(() => { fixture.first = document.querySelector(".gallery-reader-figure"); fixture.overlay = document.querySelector(".gallery-image-pager"); }); await page.evaluate(() => fixture.page.loadImageLibrary({ reload: true }));
        assert.equal(await page.evaluate(() => fixture.first === document.querySelector(".gallery-reader-figure") && fixture.overlay === document.querySelector(".gallery-image-pager")), true); await settle(page, full);
      } finally { await page.close(); }
    });
    await run("append retains in flight startup queue", async () => {
      const page = await newPage();
      try {
        const before = countRequests(url => /^\/synthetic\/A\/\d+\.svg$/.test(url.pathname));
        const first = hold(url => url.pathname === "/synthetic/A/1.svg"); await open(page, "A"); await requested(first);
        await page.evaluate(() => { fixture.first = document.querySelector(".gallery-reader-figure"); fixture.img = fixture.first.querySelector("img"); fixture.readerObserver = __readerObservers.at(-1); });
        const pending = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.has("imageOffset")); await more(page); await requested(pending); await settle(page, pending);
        assert.equal(await page.evaluate(() => fixture.first === document.querySelector(".gallery-reader-figure") && fixture.img === fixture.first.querySelector("img") && fixture.first.dataset.galleryLoading === "1"), true);
        assert.equal(await page.evaluate(() => fixture.readerObserver === __readerObservers.at(-1) && !fixture.readerObserver.disconnected), true);
        assert.equal(countRequests(url => /^\/synthetic\/A\/\d+\.svg$/.test(url.pathname)) - before, 1, "pending startup image must retain the one-slot queue gate across append");
        first.release(); await page.waitForFunction(() => fixture.first.classList.contains("loaded"));
        await page.waitForFunction(() => document.querySelector('.gallery-reader-figure[data-image-index="2"]')?.classList.contains("loaded"));
      } finally { await page.close(); }
    });
    for (const ignoreAbort of [true, false]) for (const error of ["", "old route error"]) await run(`route boot B ${ignoreAbort ? "ignores abort" : "normal abort"} ${error ? "error" : "success"}`, async () => {
      const old = hold(url => url.pathname === "/api/photo-sets/A", error), current = hold(url => url.pathname === "/api/photo-sets/B");
      const page = await newPage({ real: true, route: "/photo/set/A", waitReady: false, ignoreAbort });
      try {
        await requested(old); await navigateRoute(page, "/photo/set/B");
        await requested(current, 1500);
        assert(await page.evaluate(() => __transport.aborted.some(url => url.startsWith("/api/photo-sets/A"))), "popstate intent must abort A before B settles");
        await settle(page, current); await readerTitle(page, "Album B");
        assert.equal(await page.evaluate(() => document.documentElement.classList.contains("app-module-loading")), false, "latest route must finish bootstrap while the obsolete transport is still held");
        assert.equal(new URL(page.url()).pathname, "/photo/set/B");
        await finishOld(page, old, ignoreAbort);
        assert.equal(await page.locator(".gallery-reader-title strong").textContent(), "Album B"); assert.equal(new URL(page.url()).pathname, "/photo/set/B");
        assert(!(await page.locator("#workGrid").textContent()).includes("old route error"));
        await page.locator(".gallery-reader-back").click();
        assert.equal(new URL(page.url()).pathname, "/photo/collections", "bootstrap must initialize routeReady for the current intent");
      } finally { await page.close(); }
    });
    await run("photo reader adjacent navigation crosses a filtered list boundary and preserves one-step Back", async () => {
      const albums = Array.from({ length: 82 }, (_, index) => listItem(`P${index + 1}`));
      collectionShelf = url => {
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        return { items: albums.slice(offset, offset + limit), total: albums.length, listRevision: "adjacent-list", facets: {} };
      };
      const page = await newPage({ real: true, route: "/photo/albums?site=Fixture&sort=title&dir=asc", clock: true });
      const opening = hold(url => url.pathname === "/api/photo-sets/P80");
      const isNextList = url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "80";
      const previousPageReads = countRequests(isNextList);
      const failure = hold(isNextList, "下一页暂时不可用");
      const continuation = hold(isNextList);
      try {
        await page.setViewportSize({ width: 320, height: 720 });
        const origin = page.url();
        const card = page.locator('[data-gallery-album-id="P80"]');
        // Enter before the scrollbar debounce, then let it expire during the album read.
        await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
        const cardTop = await card.evaluate(node => new Promise(resolve => {
          const before = window.scrollY;
          window.addEventListener("scroll", () => resolve(node.getBoundingClientRect().top), { once: true });
          node.scrollIntoView({ block: "center", behavior: "instant" });
          if (window.scrollY <= before) throw new Error("the last album must require a downward scroll");
          node.focus({ preventScroll: true });
        }));
        await page.keyboard.press("Enter");
        await requested(opening);
        await page.clock.runFor(240);
        await page.clock.resume();
        await settle(page, opening);
        await readerTitle(page, "Album P80");
        const next = page.getByRole("button", { name: "下一套", exact: true });
        const previous = page.getByRole("button", { name: "上一套", exact: true });
        assert(await next.isEnabled());
        assert(await previous.isEnabled());
        assert.equal(await next.evaluate(button => {
          const rect = button.getBoundingClientRect();
          return rect.width >= 44 && rect.height >= 44 && rect.right <= innerWidth;
        }), true, "album navigation fits and remains tappable at 320px");
        assert.equal(countRequests(isNextList) - previousPageReads, 0, "entering a reader does not fetch the next album list page");
        await next.press("Enter");
        await requested(failure);
        await settle(page, failure);
        assert.equal(await page.locator(".gallery-reader-album-status").textContent(), "下一页暂时不可用");
        assert.match(page.url(), /\/photo\/set\/P80\?/);
        await next.press("Enter");
        await requested(continuation);
        const query = new URL(continuation.url, base).searchParams;
        assert.deepEqual(Object.fromEntries(["mode", "photoView", "site", "sort", "direction"].map(key => [key, query.get(key)])), {
          mode: "photo", photoView: "albums", site: "Fixture", sort: "title", direction: "asc"
        });
        await settle(page, continuation);
        await readerTitle(page, "Album P81");
        assert.equal(await next.evaluate(node => node === document.activeElement), true, "keyboard focus moves to the corresponding button");
        assert.equal(await page.evaluate(() => scrollY), 0, "moving to the next album starts from its first image");
        await next.press("Enter");
        await readerTitle(page, "Album P82");
        assert.equal(await next.isDisabled(), true);
        assert.equal(await previous.evaluate(node => node === document.activeElement), true, "keyboard focus stays in the reader at the last album");
        await previous.press("Enter");
        await readerTitle(page, "Album P81");
        const latest = page.url();
        assert.equal(new URL(latest).searchParams.get("site"), "Fixture");
        await page.locator(".gallery-reader-back").click();
        await page.waitForURL(origin);
        await page.waitForFunction(top => {
          const target = document.querySelector('[data-gallery-album-id="P80"]');
          return target === document.activeElement && Math.abs(target.getBoundingClientRect().top - top) <= 3;
        }, cardTop);
        await page.goForward();
        await page.waitForURL(latest);
        await readerTitle(page, "Album P81");
        assert.equal(await previous.isEnabled(), true);
        assert.equal(countRequests(isNextList) - previousPageReads, 2, "the reader fetches only on boundary and retry");
      } finally { releaseSummaryGates(opening, failure, continuation); collectionShelf = null; await page.close(); }
    });
    await run("photo reader adjacent failure leaves the active album usable and late success cannot reopen it", async () => {
      const first = hold(url => url.pathname === "/api/photo-sets/A", "", { album: { ...album("A", 0, 2), imageCount: 6 } });
      const failed = hold(url => url.pathname === "/api/photo-sets/B", "目标套图暂时不可用");
      const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all", "",
        { album: { ...album("A", 0, 6), imageCount: 6 } });
      const stale = hold(url => url.pathname === "/api/photo-sets/B");
      const page = await newPage({ real: true });
      try {
        const origin = page.url();
        await clickAlbum(page, "A");
        await requested(first); await settle(page, first);
        await readerTitle(page, "Album A");
        const next = page.getByRole("button", { name: "下一套", exact: true });
        assert(await page.getByRole("button", { name: "上一套", exact: true }).isDisabled());
        await next.click(); await requested(failed); await settle(page, failed);
        await readerTitle(page, "Album A");
        assert.equal(new URL(page.url()).pathname, "/photo/set/A");
        assert.equal(await page.locator(".gallery-reader-album-status").textContent(), "目标套图暂时不可用");
        await page.locator(".gallery-reader-open").click();
        await requested(full); await settle(page, full);
        await page.locator(".gallery-image-pager").waitFor();
        await page.keyboard.press("Escape");
        await next.click(); await requested(stale);
        await page.goBack();
        await page.waitForURL(origin);
        await settle(page, stale);
        assert.equal(await page.locator(".gallery-reader-toolbar").count(), 0);
        assert.equal(page.url(), origin);
        assert(await page.evaluate(() => __transport.aborted.some(url => url.startsWith("/api/photo-sets/B"))));
      } finally { first.release(); failed.release(); full.release(); stale.release(); await page.close(); }
    });
    await run("photo reader adjacent list continuation stops after Back while its transport is held", async () => {
      const albums = Array.from({ length: 81 }, (_, index) => listItem(`Q${index + 1}`));
      collectionShelf = url => {
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        return { items: albums.slice(offset, offset + limit), total: albums.length, listRevision: "adjacent-held", facets: {} };
      };
      const tail = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "80");
      const page = await newPage({ real: true });
      try {
        const origin = page.url();
        const readNeighbor = url => url.pathname === "/api/photo-sets/Q81";
        const before = countRequests(readNeighbor);
        await page.locator('[data-gallery-album-id="Q80"]').evaluate(card => card.click());
        await readerTitle(page, "Album Q80");
        await page.getByRole("button", { name: "下一套", exact: true }).click();
        await requested(tail);
        await page.goBack();
        await page.waitForURL(origin);
        await settle(page, tail);
        assert.equal(await page.locator(".gallery-reader-toolbar").count(), 0);
        assert.equal(await page.locator('[data-gallery-album-id="Q81"]').count(), 0);
        assert.equal(countRequests(readNeighbor), before, "a late list page must never start the next album read");
        assert(await page.evaluate(() => __transport.aborted.some(url => url.includes("offset=80"))));
      } finally { tail.release(); collectionShelf = null; await page.close(); }
    });
    for (const inPage of [false, true]) await run(`photo collection ${inPage ? "in-page" : "browser"} back restores deep cards on both levels after a delayed shelf reload`, async () => {
      const shelf = collectionShelfFixture(172);
      const albums = Array.from({ length: 172 }, (_, index) => listItem(`A${index}`));
      collectionShelf = url => {
        if (!url.searchParams.has("collection")) return shelf(url);
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        return { items: albums.slice(offset, offset + limit), total: albums.length, facets: {},
          collectionSummary: { title: "Fixture collection" } };
      };
      const page = await newPage({ real: true, route: "/photo/collections" });
      let returned;
      try {
        await page.locator(".gallery-more").evaluate(button => button.click());
        const card = page.locator(".gallery-collection-card").nth(110);
        await card.waitFor(); await tick(page);
        await card.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
        const origin = page.url();
        const top = await card.evaluate(node => node.getBoundingClientRect().top);
        const collectionBox = await card.boundingBox();
        await page.mouse.click(collectionBox.x + collectionBox.width / 2, collectionBox.y + collectionBox.height / 2);
        await page.waitForURL(url => url.pathname.startsWith("/photo/collection/"));
        const collectionUrl = page.url();
        assert.equal(await page.evaluate(() => scrollY), 0, "entering a collection must start at the top immediately");
        await page.locator(".gallery-photo-album-card").first().evaluate(node => { window.__firstCollectionAlbum = node; });
        await page.locator(".gallery-more").evaluate(button => button.click());
        const albumCard = page.locator('[data-gallery-album-id="A110"]');
        await albumCard.waitFor(); await tick(page);
        assert.equal(await page.evaluate(() => __firstCollectionAlbum === document.querySelector(".gallery-photo-album-card")), true,
          "loading more albums must retain the existing collection cards");
        await albumCard.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
        const albumTop = await albumCard.evaluate(node => node.getBoundingClientRect().top);
        if (inPage) {
          await albumCard.evaluate(node => node.focus({ preventScroll: true }));
          await page.keyboard.press("Enter");
        } else {
          const box = await albumCard.boundingBox();
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        }
        await readerTitle(page, "Album A110");
        assert.equal(await page.evaluate(() => scrollY), 0, "entering an album must start at the top immediately");
        const albumUrl = page.url();
        if (inPage) {
          const directory = hold(url => url.pathname === "/api/photo-sets/A110" && url.searchParams.get("imageLimit") === "all", "",
            { album: { ...album("A110", 0, 2), imageCount: 2 } });
          const pager = page.locator(".gallery-image-pager");
          const openPager = page.locator(".gallery-reader-open");
          try {
            await openPager.click(); await requested(directory);
            const oldPager = await pager.elementHandle();
            await page.keyboard.press("ArrowRight");
            await settle(page, directory);
            assert.equal(await page.locator(".gallery-reader-figure").count(), 2, "a changed full directory can supply the replacement prefix");
            assert.equal(await oldPager.evaluate(node => node.isConnected), false, "the old archive pager DOM must retire");
            assert.equal(await pager.locator(".gallery-image-pager-counter").textContent(), "第 2 / 2 张");
            assert.equal(page.url(), albumUrl, "a replacement must not add a different route");
            await page.keyboard.press("Escape");
            assert.equal(await openPager.evaluate(node => document.activeElement === node), true);
          } finally { directory.release(); }
        }
        if (inPage) await page.locator(".gallery-reader-back").click();
        else await page.goBack();
        await page.waitForURL(collectionUrl);
        await page.waitForFunction(({ albumTop }) => {
          const target = document.querySelector('[data-gallery-album-id="A110"]');
          return target && Math.abs(target.getBoundingClientRect().top - albumTop) <= 3;
        }, { albumTop }, { timeout: 3500 });
        if (inPage) assert.equal(await albumCard.evaluate(node => document.activeElement === node), true);
        returned = hold(url => url.pathname === "/api/image-library/items" && !url.searchParams.has("collection"));
        if (inPage) await page.locator(".gallery-collection-breadcrumb").getByRole("button", { name: "图库", exact: true }).click();
        else await page.goBack();
        await requested(returned);
        assert.equal(page.url(), origin);
        await settle(page, returned);
        await page.waitForFunction(({ top }) => {
          const target = document.querySelectorAll(".gallery-collection-card")[110];
          return target && Math.abs(target.getBoundingClientRect().top - top) <= 3;
        }, { top }, { timeout: 3500 });
        if (inPage) {
          await page.goForward(); await page.waitForURL(collectionUrl);
          await page.goForward(); await page.waitForURL(albumUrl);
          await readerTitle(page, "Album A110");
        }
      } finally { returned?.release(); collectionShelf = null; await page.close(); }
    });
    for (const via of ["a pending list", "a skipped list", "a shorter cached list"]) await run(`photo collection history restores a deep album from ${via}`, async () => {
      const stepped = via === "a shorter cached list";
      const shelf = collectionShelfFixture(3);
      const albums = Array.from({ length: 118 }, (_, index) => listItem(`A${index}`));
      const albumList = url => url.pathname === "/api/image-library/items" && url.searchParams.has("collection");
      collectionShelf = url => {
        if (!albumList(url)) return shelf(url);
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        return { items: albums.slice(offset, offset + limit), total: albums.length, facets: {}, collectionSummary: { title: "Fixture collection" } };
      };
      const page = await newPage({ real: true, route: "/photo/collections", observer: false });
      let pending;
      try {
        const home = page.url();
        await page.locator(".gallery-collection-card").first().click();
        await page.waitForURL(url => url.pathname.startsWith("/photo/collection/"));
        const collectionUrl = page.url();
        if (!stepped) await page.locator(".gallery-more").evaluate(button => button.click());
        const start = stepped ? 79 : 110, target = stepped ? 80 : start;
        const card = page.locator(`[data-gallery-album-id="A${start}"]`);
        await card.click(); await readerTitle(page, `Album A${start}`);
        if (stepped) {
          await page.locator('[data-photo-album-step="next"]').click();
          await readerTitle(page, `Album A${target}`);
        }
        const albumUrl = page.url();
        await page.goBack(); await page.waitForURL(collectionUrl); await card.waitFor(); await tick(page);
        const top = await card.evaluate(node => node.getBoundingClientRect().top);
        await page.goBack(); await page.waitForURL(home); await page.locator(".gallery-collection-card").first().waitFor();
        if (stepped) {
          await page.goForward(); await page.waitForURL(collectionUrl); await card.waitFor();
          assert.equal(await page.locator(".gallery-photo-album-card").count(), 80);
        }
        const before = countRequests(albumList);
        pending = hold(albumList);
        if (via === "a skipped list") await page.evaluate(() => history.go(2));
        else {
          if (!stepped) { await page.goForward(); await page.waitForURL(collectionUrl); await requested(pending); }
          await page.goForward();
        }
        await page.waitForURL(albumUrl); await requested(pending); await readerTitle(page, `Album A${target}`);
        const params = new URL(pending.url, base).searchParams;
        assert.deepEqual([params.get("offset"), params.get("limit")], stepped ? ["80", "38"] : ["0", "118"]);
        const first = await page.locator(".gallery-reader-figure").first().elementHandle();
        const open = page.locator(".gallery-reader-open");
        await open.focus();
        await settle(page, pending);
        const neighbors = await page.locator(".gallery-reader-album-step").evaluateAll(nodes => nodes.map(button => [button.title, button.disabled]));
        assert.deepEqual(neighbors, [[`Album A${target - 1}`, false], [`Album A${target + 1}`, false]], "Forward must recover the original album neighbors when the list arrives late");
        assert.equal(await first.evaluate(node => node === document.querySelector(".gallery-reader-figure")), true, "late neighbors must not replace reader images");
        assert.equal(await open.evaluate(button => document.activeElement === button), true, "late neighbors must preserve keyboard focus");
        await page.locator('[data-photo-album-step="next"]').click();
        await readerTitle(page, `Album A${target + 1}`);
        await page.goBack(); await page.waitForURL(collectionUrl);
        await page.waitForFunction(({ start, top }) => {
          const origin = document.querySelector(`[data-gallery-album-id="A${start}"]`);
          return origin && Math.abs(origin.getBoundingClientRect().top - top) <= 3;
        }, { start, top }, { timeout: 3500 });
        assert.equal(await page.locator(".gallery-photo-album-card").count(), albums.length);
        assert.equal(countRequests(albumList) - before, 1, "Forward and Back must share the matching list read");
      } finally { pending?.release(); collectionShelf = null; await page.close(); }
    });
    for (const replacePending of [false, true]) await run(`photo collection browser back ${replacePending ? "after selecting a different pending album" : "while an album is still loading"}`, async () => {
      const shelf = collectionShelfFixture(12);
      collectionShelf = url => url.searchParams.has("collection")
        ? { items: [listItem("A"), listItem("B")], total: 2, facets: {}, collectionSummary: { title: "Fixture collection" } }
        : shelf(url);
      const page = await newPage({ real: true, route: "/photo/collections" });
      const first = hold(url => url.pathname === "/api/photo-sets/A");
      const second = replacePending ? hold(url => url.pathname === "/api/photo-sets/B") : null;
      try {
        await page.locator(".gallery-collection-card").first().click();
        await page.waitForURL(url => url.pathname.startsWith("/photo/collection/"));
        const collectionUrl = page.url();
        await clickAlbum(page, "A"); await requested(first);
        assert.equal(await page.locator(".gallery-reader-title").count(), 0);
        if (second) { await clickAlbum(page, "B"); await requested(second); }
        await page.goBack();
        assert.equal(page.url(), collectionUrl, "browser Back from a pending reader must return to the collection it was opened from");
        await settle(page, first);
        if (second) await settle(page, second);
        await page.locator(".gallery-photo-album-card").first().waitFor();
        assert.equal(page.url(), collectionUrl);
        assert.equal(await page.locator(".gallery-reader-title").count(), 0, "the late archive response must not reopen the reader");
        await page.goForward();
        await readerTitle(page, replacePending ? "Album B" : "Album A");
        await page.goBack();
        assert.equal(page.url(), collectionUrl);
      } finally { first.release(); second?.release(); collectionShelf = null; await page.close(); }
    });
    for (const source of ["deep link", "list"]) await run(`photo open failure recovery from ${source}`, async () => {
      const matches = url => url.pathname === "/api/photo-sets/A" && !url.searchParams.has("imageOffset");
      const first = hold(matches, "Synthetic archive unavailable");
      if (source === "list") {
        const items = [...Array.from({ length: 20 }, (_, index) => listItem(`Z${index}`)), listItem("A")];
        collectionShelf = () => ({ items, count: items.length, total: items.length, facets: {} });
      }
      const page = source === "deep link"
        ? await newPage({ real: true, route: "/photo/set/A", waitReady: false }) : await newPage({ real: true });
      const sourceUrl = page.url();
      let second, third;
      try {
        if (source === "list") {
          await page.setViewportSize({ width: 390, height: 700 });
          const card = page.locator('.gallery-photo-album-card[data-gallery-album-id="A"]');
          await card.scrollIntoViewIfNeeded();
          await card.press("Enter");
        }
        const sourceScroll = await page.evaluate(() => scrollY);
        if (source === "list") assert(sourceScroll > 1000, "the fixture must open a deeply scrolled album");
        await requested(first); await settle(page, first);
        const retry = page.getByRole("button", { name: "重试读取套图", exact: true });
        await retry.waitFor({ state: "visible", timeout: 1500 });
        assert.equal(await page.getByRole("alert").filter({ hasText: "Synthetic archive unavailable" }).isVisible(), true);
        assert.equal(await retry.evaluate(button => {
          const bounds = button.getBoundingClientRect();
          return bounds.top >= 0 && bounds.bottom <= innerHeight && bounds.left >= 0 && bounds.right <= innerWidth;
        }), true, "archive recovery must be in view without moving the scrolled list");
        assert.equal(await page.evaluate(() => scrollY), sourceScroll);
        if (source === "list") assert.equal(await retry.evaluate(button => document.activeElement === button), true,
          "a keyboard-opened archive must focus its initial retry without moving the list");
        const route = page.url(), entries = await page.evaluate(() => history.length), reads = countRequests(matches);
        second = hold(matches, "Synthetic archive still unavailable");
        await retry.press("Enter"); await requested(second);
        await retry.evaluate(button => button.click()); await tick(page);
        assert.equal(countRequests(matches), reads + 1, "a retry already reading the same archive must coalesce");
        await settle(page, second);
        assert.equal(await page.getByRole("alert").filter({ hasText: "Synthetic archive still unavailable" }).isVisible(), true);
        assert.equal(await retry.evaluate(button => document.activeElement === button), true, "a second failure must leave the keyboard retry focused");
        third = hold(matches);
        await retry.press("Enter"); await requested(third); await settle(page, third);
        await readerTitle(page, "Album A");
        assert.equal(page.url(), route, "retry must retain the original album URL");
        assert.equal(await page.evaluate(() => history.length), entries, "retry must not duplicate the original history entry");
        assert.equal(await retry.count(), 0);
        assert.equal(await page.locator(".gallery-reader-back").evaluate(button => button === document.activeElement), true);
        if (source === "list") { await page.goBack(); assert.equal(page.url(), sourceUrl); }
      } finally { releaseSummaryGates(...[first, second, third].filter(Boolean)); collectionShelf = null; await page.close(); }
    });
    await run("photo open failure recovery retires on browser back", async () => {
      const page = await newPage({ real: true });
      const matches = url => url.pathname === "/api/photo-sets/A";
      const failed = hold(matches, "Synthetic archive unavailable"), pending = hold(matches);
      try {
        const source = page.url();
        await clickAlbum(page, "A"); await requested(failed); await settle(page, failed);
        const retry = page.getByRole("button", { name: "重试读取套图", exact: true });
        await retry.evaluate(button => { window.__retiredAlbumRetry = button; });
        await retry.click(); await requested(pending);
        await page.goBack(); await page.locator(".gallery-card").first().waitFor();
        assert.equal(page.url(), source);
        const reads = countRequests(matches);
        await page.evaluate(() => __retiredAlbumRetry.click());
        await settle(page, pending);
        assert.equal(countRequests(matches), reads);
        assert.equal(await retry.count(), 0);
        assert.equal(await page.locator(".gallery-reader-title").count(), 0);
      } finally { releaseSummaryGates(failed, pending); await page.close(); }
    });
    for (const error of ["", "old route error"]) await run(`route initial deep link browser back ${error ? "error" : "success"}`, async () => {
      const old = hold(url => url.pathname === "/api/photo-sets/A", error);
      const page = await newPage({ real: true, route: "/photo/set/A", waitReady: false, initialBack: true });
      try {
        await requested(old); await page.goBack();
        await page.waitForFunction(() => __transport.aborted.some(url => url.startsWith("/api/photo-sets/A")), null, { timeout: 1500 });
        await page.locator(".gallery-card").first().waitFor({ state: "visible", timeout: 5000 });
        assert.equal(new URL(page.url()).pathname, "/photo/albums"); assert.equal(await page.locator(".gallery-reader-title").count(), 0);
        await settle(page, old); assert.equal(new URL(page.url()).pathname, "/photo/albums"); assert.equal(await page.locator(".gallery-reader-title").count(), 0);
        assert(!(await page.locator("#workGrid").textContent()).includes("old route error"));
        // A usable current history owner must also accept an ordinary card click.
        await clickAlbum(page, "B"); await readerTitle(page, "Album B"); assert.equal(new URL(page.url()).pathname, "/photo/set/B");
      } finally { await page.close(); }
    });
    for (const error of ["", "old route error"]) await run(`route old settles while latest boot pending ${error ? "error" : "success"}`, async () => {
      const old = hold(url => url.pathname === "/api/photo-sets/A", error), current = hold(url => url.pathname === "/api/photo-sets/B");
      const page = await newPage({ real: true, route: "/photo/set/A", waitReady: false });
      try {
        await requested(old); await navigateRoute(page, "/photo/set/B"); await requested(current, 1500); await settle(page, old);
        assert.equal(new URL(page.url()).pathname, "/photo/set/B"); assert.equal(await page.locator(".gallery-reader-title").count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.classList.contains("app-module-loading")), true, "old completion must not finish the pending latest boot");
        assert(!(await page.locator("#workGrid").textContent()).includes("old route error"));
        await settle(page, current); await readerTitle(page, "Album B");
        assert.equal(await page.evaluate(() => document.documentElement.classList.contains("app-module-loading")), false);
      } finally { await page.close(); }
    });
    for (const action of ["list", "search"]) await run(`route boot local ${action} intent`, async () => {
      const route = action === "list" ? "/photo/set/A?photoView=albums" : "/photo/set/A";
      const old = hold(url => url.pathname === "/api/photo-sets/A"), page = await newPage({ real: true, route, waitReady: false });
      try {
        await requested(old); await page.locator(".gallery-controls").waitFor({ state: "attached" });
        // The initial loading stylesheet hides the body. Dispatch the actual
        // DOM handlers here without altering that stylesheet; the separate
        // post-boot case below exercises an ordinary visible pointer click.
        await page.evaluate(action => {
          if (action === "list") document.querySelector(".gallery-photo-category-strip > button").click();
          else { const input = document.querySelector(".gallery-search"); input.value = "B"; input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); }
        }, action);
        await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"), null, { timeout: 1500 });
        const destination = action === "search" ? "/photo/search" : "/photo/collections";
        assert.equal(new URL(page.url()).pathname, destination); assert.equal(new URL(page.url()).searchParams.get("q"), action === "search" ? "B" : null);
        assert(await page.evaluate(() => __transport.aborted.some(url => url.startsWith("/api/photo-sets/A"))));
        await settle(page, old); assert.equal(await page.locator(".gallery-reader-title").count(), 0); assert.equal(new URL(page.url()).pathname, destination);
      } finally { await page.close(); }
    });
    await run("route visible local list click", async () => {
      const page = await newPage({ real: true });
      try {
        const old = hold(url => url.pathname === "/api/photo-sets/A"); await navigateRoute(page, "/photo/set/A?photoView=albums"); await requested(old);
        await page.getByRole("button", { name: /^全部大类(?:，|$)/ }).click();
        assert.equal(new URL(page.url()).pathname, "/photo/collections"); await settle(page, old);
        assert.equal(await page.locator(".gallery-reader-title").count(), 0); assert.equal(new URL(page.url()).pathname, "/photo/collections");
      } finally { await page.close(); }
    });
    for (const target of ["/photo/set/B", "/manga"]) await run(`route module import late startup ${target}`, async () => {
      const module = hold(url => url.pathname === "/modules/content-index/gallery-page.js");
      const firstTarget = hold(url => ["/api/photo-sets/A", "/api/photo-sets/B", "/api/manga"].includes(url.pathname));
      const before = countRequests(url => url.pathname === "/api/photo-sets/A"), summaryReads = countRequests(isSummary);
      const page = await newPage({ real: true, route: "/photo/set/A", waitReady: false });
      try {
        await requested(module);
        assert.equal(countRequests(isSummary), summaryReads, "a direct album does not prefetch the browse overview");
        await navigateRoute(page, target); module.release();
        await requested(firstTarget);
        assert.equal(new URL(firstTarget.url, base).pathname, target === "/manga" ? "/api/manga" : "/api/photo-sets/B", "module await must select the latest route's first API request");
        firstTarget.release();
        if (target === "/manga") await page.locator(".manga-library").waitFor({ state: "visible", timeout: 5000 });
        else { await readerTitle(page, "Album B"); await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"), null, { timeout: 5000 }); }
        assert.equal(new URL(page.url()).pathname, target); assert.equal(countRequests(url => url.pathname === "/api/photo-sets/A"), before, "module await must read the latest startup URL before requesting the old target");
      } finally { await page.close(); }
    });
    for (const [initial, endpoint, target, title] of [
      ["/photo/set/A", "/api/photo-sets/A", "/media/W", "Media W"],
      ["/media/Movie", "/api/gallery-media/Movie", "/photo/set/B", "Album B"]
    ]) await run(`route gallery mode ${initial} to ${target}`, async () => {
      const old = hold(url => url.pathname === endpoint), page = await newPage({ real: true, route: initial, waitReady: false });
      try {
        await requested(old); await navigateRoute(page, target); await readerTitle(page, title);
        await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"), null, { timeout: 5000 });
        await settle(page, old); assert.equal(await page.locator(".gallery-reader-title strong").textContent(), title);
        assert.equal(new URL(page.url()).pathname, target, "late media must not redirect to player or restore the old gallery mode");
      } finally { await page.close(); }
    });
    for (const [initial, endpoint, target, selector] of [
      ["/photo/set/A", "/api/photo-sets/A", "/manga", ".manga-library"],
      ["/manga/C", "/api/manga/C", "/photo/set/B", ".gallery-reader-title"]
    ]) await run(`route module handoff ${initial} to ${target}`, async () => {
      const old = hold(url => url.pathname === endpoint), page = await newPage({ real: true, route: initial, waitReady: false });
      try {
        await requested(old); await navigateRoute(page, target);
        await page.locator(selector).waitFor({ state: "visible", timeout: 5000 });
        assert.equal(new URL(page.url()).pathname, target); await until(() => old.closed, "module handoff must unload/close the obsolete document's request"); old.release(); await tick(page);
        assert.equal(new URL(page.url()).pathname, target); assert.equal(await page.locator(selector).count(), 1);
        assert(!(await page.locator("#workGrid").textContent()).includes("old route error"));
      } finally { await page.close(); }
    });
    if (timings) await run("incremental render timing", async () => {
      const page = await newPage();
      try {
        await open(page, "A"); const results = [];
        for (const retained of [160, 800, 1600, 3200]) for (let sample = 0; sample < 3; sample++) {
          await page.evaluate(count => {
            const images = Array.from({ length: count }, (_, i) => ({ index: i + 1, name: `synthetic ${i + 1}`, url: `/synthetic/A/${i + 1}.svg` }));
            fixture.state.gallery.album = { ...fixture.state.gallery.album, images, imageCount: 10000 }; fixture.renderer.renderView();
          }, retained); await tick(page);
          const data = await page.evaluate(async () => {
            const viewer = document.querySelector(".gallery-reader-images"), first = viewer.firstElementChild, count = viewer.childElementCount, before = performance.now();
            const completion = new Promise(resolve => { const obs = new MutationObserver(() => { if (document.querySelector(".gallery-reader-images")?.childElementCount > count) { obs.disconnect(); resolve(); } }); obs.observe(document.querySelector("#workGrid"), { childList: true, subtree: true }); });
            document.querySelector(".gallery-more").click(); await completion;
            const current = document.querySelector(".gallery-reader-images");
            return { elapsedMs: +(performance.now() - before).toFixed(2), updateMs: +(performance.now() - (__transport.lastAlbumJsonAt || before)).toFixed(2), sameFirst: first === current.firstElementChild, figures: current.childElementCount };
          }); if (!legacy) assert.equal(data.sameFirst, true); assert.equal(data.figures, retained + 160); results.push({ retained, sample, ...data });
        }
        console.log(`incremental-render ${JSON.stringify(results)}`);
      } finally { await page.close(); }
    });
    assert(checks > 0, `no gallery fixture cases matched: ${casePattern}`);
    assert.deepEqual(faults, [], "private browser must not hide page errors"); console.log(`Web gallery reader fixture passed (${checks} cases; private Chromium, synthetic responses)`); return { checks };
  } finally {
    for (const value of held) value.release(); if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
  function countRequests(match) { return [...requests].filter(([url]) => match(new URL(url, base))).reduce((sum, [, count]) => sum + count, 0); }
  async function mockReadingArchive(page, fixture) {
    await page.route(/\/api\/photo-sets\/A(?:\?|$)/, async route => {
      const params = new URL(route.request().url()).searchParams;
      const offset = Number(params.get("imageOffset") || 0);
      const full = params.get("imageLimit") === "all";
      const available = fixture.total - offset;
      const limit = full ? available : Math.min(available, Number(params.get("imageLimit") || available));
      if (full) await fixture.hold?.();
      if (full && fixture.error) return route.fulfill({ status: 503, json: { error: fixture.error } });
      return route.fulfill({ json: { album: { ...album("A", offset, limit), imageCount: fixture.total, imageRevision: fixture.revision } } });
    });
  }
  async function openFailedPager(page) {
    let serveImage = false;
    await page.route("**/synthetic/A/1.svg", route => serveImage ? route.continue()
      : route.fulfill({ status: 503, contentType: "text/plain", body: "Synthetic image failure", headers: { "Cache-Control": "no-store" } }));
    await open(page, "A");
    const full = hold(url => url.pathname === "/api/photo-sets/A" && url.searchParams.get("imageLimit") === "all");
    await page.locator(".gallery-reader-open").click(); await requested(full);
    await page.locator(".gallery-image-pager-retry").waitFor({ state: "visible", timeout: 5000 });
    return { full, useServer: () => { serveImage = true; } };
  }
  function hold(match, error = "", body = null) {
    let release, requestedResolve; const value = { match, error, body, used: false, closed: false, promise: new Promise(resolve => { release = resolve; }), requested: new Promise(resolve => { requestedResolve = resolve; }), release, requestedResolve }; held.add(value); return value;
  }
  function isSummary(url, method = 'GET') { return method === 'GET' && url.pathname === '/api/image-library/summary' && ['', '?mode=photo'].includes(url.search); }
  function releaseSummaryGates(...gates) { for (const gate of gates) { if (!gate.used) held.delete(gate); gate.release(); } }
  function assertReadOnly(start) { assert(apiMethods.slice(start).every(request => request.method === 'GET' && !request.url.includes('/rescan')), 'summary recovery must use read-only APIs and never scan or write the library'); }
  async function coldSummaryPage(route = '/photo?photoView=albums') {
    const failed = hold(isSummary, 'Synthetic cold summary unavailable');
    const page = await newPage({ real: true, route, waitReady: false });
    try {
      await requested(failed); await settle(page, failed);
      const retry = page.locator('.gallery-summary-retry');
      await retry.first().waitFor({ state: 'visible' });
      assert.equal(await retry.count(), 1, 'cold failure must offer one current summary recovery control');
      return page;
    }
    catch (error) { await page.close(); throw error; }
    finally { failed.release(); }
  }
  async function rememberSummaryControl(page) { await page.locator('.gallery-summary-retry').evaluate(button => { window.__summaryControl = { button, parents: [] }; for (let node = button; node; node = node.parentElement) __summaryControl.parents.push(node); }); }
  async function summaryControlRetained(page) { return page.evaluate(() => __summaryControl.button === document.querySelector('.gallery-summary-retry') && document.activeElement === __summaryControl.button && __summaryControl.parents.every(node => node.isConnected)); }
  async function requested(gate, timeout = 5000) { let timer; try { await Promise.race([gate.requested, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("held request did not start")), timeout); })]); } finally { clearTimeout(timer); } }
  async function finishOld(page, gate, ignoreAbort) { if (ignoreAbort) await settle(page, gate); else { await until(() => gate.closed, "old aborted request must close"); gate.release(); await tick(page); } }
  async function settle(page, gate) {
    const before = await page.evaluate(url => __transport.settled.filter(item => item.url === url).length, gate.url); gate.release();
    await page.waitForFunction(({ url, before }) => __transport.settled.filter(item => item.url === url).length > before, { url: gate.url, before }); await tick(page);
  }
  async function newPage({ real = false, ignoreAbort = true, observer = true, route = "/photo?photoView=albums", waitReady = true, initialBack = false, downloadThroughput = null, accountOwner = "", clock = false } = {}) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, ...(accountOwner ? { extraHTTPHeaders: { 'X-Fixture-Owner': accountOwner } } : {}) }); page.on("pageerror", error => faults.push(error.message));
    if (clock) await page.clock.install();
    if (downloadThroughput) {
      const session = await page.context().newCDPSession(page);
      await session.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput, uploadThroughput: -1 });
    }
    await page.addInitScript(({ ignoreAbort, observer, initialBack }) => {
      const originalFetch = window.fetch.bind(window); window.__transport = { settled: [], aborted: [], lastAlbumJsonAt: 0 };
      window.fetch = async (url, options = {}) => {
        const key = new URL(String(url), location.href), relative = `${key.pathname}${key.search}`;
        options.signal?.addEventListener("abort", () => __transport.aborted.push(relative), { once: true });
        // Bypass Chromium's cache-key lock so two deliberately uncancelled
        // requests for the same album/page can reach separate controlled gates.
        const response = await originalFetch(url, ignoreAbort ? { ...options, cache: "no-store", signal: undefined } : options), originalJson = response.json.bind(response);
        response.json = async () => { try { return await originalJson(); } finally { __transport.settled.push({ url: relative, ok: response.ok }); if (relative.startsWith("/api/photo-sets/")) __transport.lastAlbumJsonAt = performance.now(); } }; return response;
      };
      window.__readerObservers = [];
      if (observer) {
        const NativeObserver = window.IntersectionObserver;
        window.IntersectionObserver = class extends NativeObserver {
          constructor(callback, options) { super(callback, options); this.observed = new Set(); this.disconnected = false; if (options?.rootMargin === "900px 0px 1400px 0px") __readerObservers.push(this); }
          observe(node) { this.observed.add(node); super.observe(node); }
          disconnect() { this.disconnected = true; super.disconnect(); }
        };
      } else delete window.IntersectionObserver;
      if (initialBack && location.pathname === "/photo/set/A") {
        // Same-document history at bootstrap: a real goBack delivers popstate
        // while A is held, rather than unloading the entire reader document.
        const deepLink = `${location.pathname}${location.search}`;
        history.replaceState(null, "", "/photo/albums"); history.pushState(null, "", deepLink);
      }
    }, { ignoreAbort, observer, initialBack });
    await page.goto(real ? `${base}${route}` : `${base}/probe`, { waitUntil: waitReady ? "load" : "commit" });
    if (waitReady) { if (real) await page.locator(".gallery-card").first().waitFor(); else await page.waitForFunction(() => Boolean(window.fixture?.ready)); } return page;
  }
}
async function tick(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function holdSlideshowTimers(page) {
  await page.evaluate(() => {
    window.__slideTimers = new Map();
    const set = window.setTimeout.bind(window), clear = window.clearTimeout.bind(window);
    let id = 0;
    window.setTimeout = (callback, delay, ...args) => {
      if (delay !== 5000) return set(callback, delay, ...args);
      const timer = --id;
      __slideTimers.set(timer, () => callback(...args));
      return timer;
    };
    window.clearTimeout = timer => timer < 0 ? __slideTimers.delete(timer) : clear(timer);
  });
}
async function fireSlideshowTimer(page) {
  await page.evaluate(() => {
    const [timer, callback] = __slideTimers.entries().next().value;
    __slideTimers.delete(timer);
    callback();
  });
}
async function beginRangeGesture(page, pointer) {
  const range = page.locator('.gallery-image-pager-range'), rect = await range.boundingBox();
  await range.evaluate(range => range.addEventListener('pointerdown', event => { window.__rangePointerType = event.pointerType; }, { once: true }));
  let finished = false;
  if (pointer === 'mouse') {
    await page.mouse.move(rect.x + rect.width * .65, rect.y + rect.height / 2); await page.mouse.down();
    return { finish: async () => { if (!finished) { finished = true; await page.mouse.up(); } } };
  }
  const session = await page.context().newCDPSession(page);
  const point = x => [{ x, y: rect.y + rect.height / 2, id: 1, radiusX: 2, radiusY: 2, force: 1 }];
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(rect.x + 8) });
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(rect.x + rect.width * .65) });
  return { finish: async cancel => { if (finished) return; finished = true;
    try { await session.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] }); }
    finally { await session.detach(); }
  } };
}
async function zoomRegion(page) {
  return page.locator('.gallery-image-pager-stage').evaluate(stage => {
    const image = stage.querySelector('img'), bounds = stage.getBoundingClientRect(), rect = image.getBoundingClientRect();
    const x = bounds.left + stage.clientLeft + stage.clientWidth / 2, y = bounds.top + stage.clientTop + stage.clientHeight / 2;
    return { left: stage.scrollLeft, top: stage.scrollTop, u: (x - rect.left) / rect.width, v: (y - rect.top) / rect.height,
      imagePoint: document.elementFromPoint(x, y) === image, source: image.getAttribute('src') };
  });
}
async function holdZoomFrames(page) {
  await page.evaluate(() => {
    const native = window.requestAnimationFrame.bind(window); window.__zoomFrames = [];
    window.requestAnimationFrame = callback => callback.name === 'follow'
      ? (__zoomFrames.push(callback), native(() => {})) : native(callback);
  });
}
async function pagerZoomReady(page) {
  await page.waitForFunction(() => {
    const image = document.querySelector('.gallery-image-pager-stage img');
    const rect = image?.getBoundingClientRect();
    return image?.complete && image.naturalWidth && Math.abs(rect.width - parseFloat(image.style.width)) < 1
      && Math.abs(rect.height - parseFloat(image.style.height)) < 1
      && !image.getAnimations().some(animation => ['width', 'height'].includes(animation.transitionProperty)
        && (animation.pending || animation.playState === 'running'));
  });
  // Easing reaches subpixel accuracy early. Let the pager finish its last scroll correction.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
}
async function dragPager(page, input, x1, y1, x2, y2, selector = '.gallery-image-pager-stage') {
  const box = await page.locator(selector).boundingBox();
  const from = { x: box.x + box.width * x1, y: box.y + box.height * y1 };
  const to = { x: box.x + box.width * x2, y: box.y + box.height * y2 };
  if (input === 'mouse') {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 }); await page.mouse.up();
  } else {
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 0 }] });
      for (let step = 1; step <= 12; step++) await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: from.x + (to.x - from.x) * step / 12, y: from.y + (to.y - from.y) * step / 12, id: 0 }]
      });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await session.detach(); }
  }
  await tick(page);
}
async function waitForVisibleReaderImage(page) {
  try { await page.waitForFunction(visibleReaderImage, null, { timeout: 3000 }); }
  catch (error) { if (error.name !== "TimeoutError") throw error; }
  return page.evaluate(visibleReaderImage);
}
function visibleReaderImage() {
  const top = Math.max(0, document.querySelector('.gallery-reader-toolbar')?.getBoundingClientRect().bottom || 0);
  for (const figure of document.querySelectorAll('.gallery-reader-figure')) {
    const outer = figure.getBoundingClientRect();
    if (outer.bottom <= top || outer.top >= innerHeight) continue;
    const image = figure.querySelector('img');
    if (!image?.complete || !image.naturalWidth) continue;
    const rect = image.getBoundingClientRect(), upper = Math.max(top, rect.top), lower = Math.min(innerHeight, rect.bottom);
    if (lower <= upper || rect.width <= 0) continue;
    const x = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2));
    if (document.elementFromPoint(x, (upper + lower) / 2) === image) return { index: figure.dataset.imageIndex, naturalWidth: image.naturalWidth, top: rect.top, bottom: rect.bottom };
  }
  return null;
}
async function holdReaderWidthFrames(page) { await page.evaluate(() => { fixture.nativeWidthFrame = window.requestAnimationFrame; fixture.widthFrames = []; window.requestAnimationFrame = callback => { fixture.widthFrames.push(callback); return 0; }; }); }
async function releaseReaderWidthFrames(page) { await page.evaluate(() => { window.requestAnimationFrame = fixture.nativeWidthFrame; const frames = fixture.widthFrames; fixture.widthFrames = []; for (const frame of frames) frame(performance.now()); }); }
async function pagerRetrySnapshot(page) { return page.evaluate(() => ({
  viewer: fixture.pager === document.querySelector(".gallery-image-pager"),
  image: fixture.pagerImage === document.querySelector(".gallery-image-pager-stage img"),
  thumbnails: fixture.pagerThumbs.every((node, index) => node === document.querySelectorAll(".gallery-image-pager-thumbnail")[index]),
  counter: document.querySelector(".gallery-image-pager-counter").textContent,
  zoom: document.querySelector(".gallery-image-pager-zoom").textContent,
  range: document.querySelector(".gallery-image-pager-range").value,
  route: location.pathname + location.search,
  scroll: scrollY
})); }
async function until(predicate, message) { const deadline = Date.now() + 5000; while (!predicate()) { assert(Date.now() < deadline, message); await new Promise(resolve => setTimeout(resolve, 10)); } }
async function open(page, id) { await page.evaluate(value => fixture.page.openPhotoSet(value), id); }
async function more(page) { await page.evaluate(() => document.querySelector(".gallery-more").click()); }
async function clickAlbum(page, id) { await page.getByRole("button").filter({ hasText: `Album ${id}` }).click(); }
async function readerTitle(page, title) { await page.waitForFunction(text => document.querySelector(".gallery-reader-title strong")?.textContent === text, title, { timeout: 5000 }); }
async function navigateRoute(page, target) { await page.evaluate(url => { history.pushState(null, "", url); dispatchEvent(new PopStateEvent("popstate")); }, target); }
async function measurePhotoCatalogIndexWrites(page, selector) {
  await page.evaluate(selector => {
    const set = Map.prototype.set;
    let writes = 0;
    Map.prototype.set = function (key, value) {
      // The renderer stores node wrappers. List merging stores the raw records or their indices.
      if (typeof key === "string" && key.startsWith("photo:merge-scale-")
          && (typeof value === "number" || value?.id === key.slice(6))) writes++;
      return set.call(this, key, value);
    };
    const prefix = [...document.querySelectorAll(selector)];
    window.__readListIndexWrites = (finish = false) => {
      const result = { writes, retained: prefix.filter(card => card.isConnected).length };
      writes = 0;
      if (finish) Map.prototype.set = set;
      return result;
    };
  }, selector);
}
function sendText(res, body, type, cache = "no-store") { res.writeHead(200, { "Content-Type": type, "Cache-Control": cache }); res.end(body); }
function sendJson(res, body, status = 200) { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); }
function collectionShelfFixture(collectionCount, { grouped = false, revision = "fixture-v1", first = 1 } = {}) {
  const groups = Array.from({ length: Math.min(10, collectionCount) }, (_, index) => {
    const category = `Category ${index + 1}`;
    return { id: `R|${category}`, type: "photoCollectionCategory", title: category, category, rootLabel: "R", collections: [] };
  });
  for (let index = 0; index < collectionCount; index++) {
    const group = groups[index % groups.length], n = index + first, id = `R|C${n}`, title = `Collection ${n}`;
    group.collections.push({ id, type: "photoCollection", title, category: group.category, subCategory: "Portraits", personName: "", seriesName: "",
      rootLabel: "R", ext: "", size: 1000 + index, updatedAt: "2026-01-01T00:00:00.000Z", imageCount: 64, albumCount: 8,
      collectionId: id, collectionTitle: title, playable: false, coverUrl: "/synthetic/collection.svg", routePath: `/photo/collection/${encodeURIComponent(id)}` });
  }
  for (const group of groups) {
    group.subCategory = group.collections.map(item => item.title).join(" · ");
    group.albumCount = group.collections.length * 8;
    group.collectionCount = group.collections.length;
  }
  const facets = { categories: groups.map(group => ({ value: group.category, count: group.albumCount })) };
  return url => {
    const params = url.searchParams, category = params.get("category"), limit = Number(params.get("limit") || 80), offset = Number(params.get("offset") || 0);
    const flat = !grouped && params.get("collectionPage") === "1";
    const selected = category ? groups.filter(group => group.category === category) : groups;
    const source = flat ? photoCatalogCollections(selected, params.get("sort")) : selected;
    const items = source.slice(offset, offset + limit);
    return { items, facets, limit, offset, count: items.length, total: source.length, nextOffset: offset + items.length, listRevision: revision,
      ...(flat ? { collectionPage: true, stats: { albumCount: source.reduce((sum, item) => sum + item.albumCount, 0) } } : {}) };
  };
}
function listItem(id) { return { id, type: "photo", title: `Album ${id}`, category: "fixture", imageCount: 10000, coverUrl: `/synthetic/${id}/cover.svg` }; }
function album(id, offset, limit) { return { ...listItem(id), images: Array.from({ length: Math.min(limit, 10000 - offset) }, (_, i) => ({ index: offset + i + 1, name: `synthetic ${offset + i + 1}`, url: `/synthetic/${id}/${offset + i + 1}.svg` })) }; }
function manga(id) { return { id, title: `Comic ${id}`, chapters: [1, 2].map(index => ({ index, title: `Chapter ${index}` })) }; }
function harness() {
  return `<!doctype html><meta charset=utf-8><link rel=stylesheet href=/modules/content-index/styles.css><style>body{margin:0;background:#1c2220;color:white}main{max-width:1050px;margin:auto}</style><main><div id=statsRow></div><div id=workGrid></div></main><script type=module>
import {createGalleryPage} from '/modules/content-index/gallery-page.js';
import {createGalleryRenderer} from '/modules/content-index/gallery-renderer.js';
const state={activeView:'gallery',accessMode:'local',uiConfig:{},gallery:{mode:'photo',photoView:'albums',category:'all',subCategory:'all',person:'all',photoDate:'all',query:'',sort:'updated',mediaKind:'all',seriesKey:'',visibleLimit:80,fitWidth:true,album:null,comic:null,media:null,data:{totals:{photoSets:2,manga:1},facets:{}},status:''}};
const els={workGrid:document.querySelector('#workGrid'),statsRow:document.querySelector('#statsRow')};
const noop=()=>{},formatNumber=value=>new Intl.NumberFormat('zh-CN').format(value||0);
const api=async(url,options={})=>{const res=await fetch(url,options);const data=await res.json();if(!res.ok)throw new Error(data.error||'controlled error');return data;};
let page;const route=()=>history.replaceState(null,'',state.gallery.album?'/photo/'+state.gallery.album.id:'/photo?photoView=albums');
const shared={api,state,els,formatNumber,formatBytes:value=>String(value||0),formatDateTime:value=>String(value||''),cancelScheduledWorkRendering:noop,disconnectPeopleIndexAutoload:noop,resetProgressiveCoverLoading:noop,writeStoredFlag:noop,includesText:(text,q)=>String(text||'').includes(q),openAdminScript:noop};
const renderer=createGalleryRenderer({...shared,getGalleryPage:()=>page});
page=createGalleryPage({...shared,clearPersonSelection:noop,hidePersonProfile:noop,setMainHeader:noop,normalizeUiConfig:value=>value,galleryModeLabel:renderer.modeLabel,renderGalleryStats:renderer.renderStats,renderGalleryView:renderer.renderView,pushRoute:route,replaceRoute:route,syncRouteAfterNavigation:route});
state.gallery.list={key:page.imageLibraryListKey(),items:${JSON.stringify([listItem("A"), listItem("B")])},total:2,facets:{}};
window.fixture={state,page,renderer,ready:true};renderer.renderView();
</script>`;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runGalleryReaderFixture({ casePattern: process.argv.find(value => value.startsWith("--case="))?.slice(7) || "" });
