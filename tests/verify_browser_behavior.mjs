import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { verifyAndroidNavigationRestoration } from "./fixtures/android-navigation-browser.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.FANHAO_BROWSER_TEST_PORT || 0);
const suppliedBaseUrl = String(process.env.FANHAO_BROWSER_TEST_BASE_URL || "").trim();
const androidStartupOption = process.argv.findLast(arg => arg === "--android-startup" || arg.startsWith("--android-startup="));
const androidStartupChecks = new Map([
  ["surface", verifyAndroidStartupSurface],
  ["offline", verifyAndroidOfflineStartup],
  ["reconnect", verifyAndroidReconnectFlow],
  ["profile", verifyAndroidProfile],
  ["update", verifyAndroidUpdateLifecycle],
  ["cold-restart", verifyAndroidColdRestartBootstrapConvergence],
]);
const androidStartupCase = androidStartupOption === "--android-startup" ? null : androidStartupOption?.slice("--android-startup=".length);
if (androidStartupOption) {
  assert(!suppliedBaseUrl, "Android startup checks require their own private fixture server");
  assert(androidStartupCase === null || androidStartupChecks.has(androidStartupCase), "Unknown Android startup case");
}
const ownedServer = suppliedBaseUrl ? null : await startFixtureServer(port);
const fixturePort = Number(ownedServer?.address()?.port || 0);
const baseUrl = suppliedBaseUrl || `http://127.0.0.1:${fixturePort}`;
const fixtureCollections = new Map();
let fixtureCollectionSequence = 0;
const fixtureCollectionDetailRequests = [];
const fixtureCollectionPageRequests = [];
const fixtureFanhaoCollectionRequests = [];
const fixturePersonDetailRequests = [];
const shortVideoSortControl = '.short-video-delete-actions > .short-video-sort-control:not(.short-video-deleted-control) > select';

try {
  await waitForHealth(baseUrl);
  const browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  try {
    if (androidStartupOption) {
      const checks = androidStartupCase === null ? androidStartupChecks.values() : [androidStartupChecks.get(androidStartupCase)];
      for (const check of checks) await check(browser);
    } else if (process.argv.includes("--android-person-first")) {
      await verifyAndroidPersonFirstLibraries(browser);
    } else if (process.argv.includes("--short-video-controls")) {
      assert(!suppliedBaseUrl, "short-video control checks require their own private fixture server");
      await verifyShortVideoAuthorControl(browser);
    } else if (process.argv.includes("--short-video-collections")) {
      assert(!suppliedBaseUrl, "short-video collection checks require their own private fixture server");
      await verifyShortVideoCollectionPickerBatch(browser);
      await verifyShortVideoCollectionRecovery(browser);
      await verifyShortVideoCollections(browser);
    } else if (process.argv.includes("--fanhao-rankings-entry")) {
      assert(!suppliedBaseUrl, "rankings entry checks require their own private fixture server");
      await verifyFanhaoRankingsEntry(browser);
      await verifyFanhaoRankingsEntryOwnership(browser);
    } else if (process.argv.includes("--short-video-client")) {
      assert(!suppliedBaseUrl, "short-video client checks require their own private fixture server");
      await verifyShortVideoAuthorControl(browser);
      await verifyAndroidNativeActionCardRefresh(browser);
      await verifyAndroidRestartActionConvergence(browser);
    } else if (process.argv.includes("--web-only")) {
      await verifyFanhaoSearchSuggestions(browser);
    } else {
      await verifyFanhaoSearchSuggestions(browser);
      if (process.argv.includes("--fanhao-requests") && !suppliedBaseUrl) {
        await verifyFanhaoSearchPaginationWork(browser);
        await verifyFanhaoRankingsEntry(browser);
        await verifyFanhaoRankingsEntryOwnership(browser);
      }
      if (!process.argv.includes("--fanhao-requests")) {
        await verifyAndroidNavigationRestoration(browser, baseUrl, fixtureApi);
        await verifyAndroidStartupSurface(browser);
        await verifyAndroidOfflineStartup(browser);
        await verifyAndroidReconnectFlow(browser);
        await verifyAndroidUpdateLifecycle(browser);
        await verifyAndroidProfile(browser);
        await verifyAndroidPersonFirstLibraries(browser);
        await verifyDirectAuthorDeepLink(browser);
        await verifyAndroidNativeActionCardRefresh(browser);
        await verifyAndroidRestartActionConvergence(browser);
        await verifyAndroidColdRestartBootstrapConvergence(browser);
        await verifyAndroidFavoriteFolders(browser);
        await verifyAndroidFavoriteRoute(browser);
        await verifyAndroidFavoriteServerSwitch(browser);
        if (!suppliedBaseUrl) await verifyShortVideoCollectionPickerBatch(browser);
        await verifyShortVideoCollections(browser);
      }
    }
  } finally {
    await browser.close();
  }
  console.log(androidStartupOption
    ? `Android startup browser behavior passed (${androidStartupCase || "surface, offline, reconnect and cold restart"}).`
    : process.argv.includes("--short-video-controls")
    ? "Short-video author access and filtering passed."
    : process.argv.includes("--web-only")
    ? "Web browser behavior checks passed (FanHao)."
    : "Executable browser behavior checks passed.");
} finally {
  if (ownedServer) await stopServer(ownedServer);
}

async function verifyFanhaoRankingsEntry(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const paths = ["/api/library", "/api/rankings", "/api/rankings/top"], reads = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.route("**/media/image/rank-marker-cover", route => route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="100%" height="100%" fill="#527ba3"/></svg>'
    }));
    await page.route(url => paths.includes(url.pathname), async route => {
      const url = new URL(route.request().url());
      const read = { url, start: performance.now() };
      reads.push(read);
      if (url.pathname !== "/api/rankings") await new Promise(resolve => setTimeout(resolve, 250));
      const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit") || 0);
      const coverTraits = [
        { ltx: true, ltxLocal: true, embeddedChinese: true, uncensored: true, localUncensoredMarker: true, hasSidecar: true, hasChineseSidecar: true, quality4k: true },
        { ltx: true, uncensored: true, uncensoredAi: true, localUncensoredMarker: false, hasSidecar: true, quality1080p: true },
        { hasChineseSidecar: true, quality720p: true }
      ];
      const rows = Array.from({ length: Math.min(limit, 130 - offset) }, (_, index) => ({
        id: `cold-rank-${offset + index}`, title: `Synthetic ranked work ${offset + index}`, videoCount: 1, playableCount: 1,
        ranking: offset + index === 1 ? null : { rankNo: offset + index + 1 },
        traits: { flags: coverTraits[offset + index] },
        localMarkers: offset + index === 0 ? ["A"] : [],
        coverId: offset + index === 0 ? "rank-marker-cover" : "",
        infoSummary: { rating: 4.56, ratingCount: 1250 }
      }));
      const data = url.pathname === "/api/library"
        ? { scope: "main", access: { mode: "remote", hints: { workPageSize: 40 } }, people: [], works: [], totals: {}, user: {} }
        : url.pathname === "/api/rankings"
          ? { lists: [{ key: "y2025", label: "Synthetic annual rankings" }] }
          : { works: rows, total: 130, rankingTotal: 130, offset, limit, label: "Synthetic annual rankings" };
      read.release = performance.now();
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
    });
    await page.goto(`${baseUrl}/fanhao/rankings`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => {
      const card = document.querySelector('.work-card[data-work-id="cold-rank-0"]');
      return card?.getBoundingClientRect().height && getComputedStyle(card).visibility === "visible";
    });
    const library = reads.find(read => read.url.pathname === "/api/library");
    const summary = reads.find(read => read.url.pathname === "/api/rankings");
    const top = reads.find(read => read.url.pathname === "/api/rankings/top");
    const elapsed = instant => Math.round(instant - library.start);
    console.log(`MEASURE FanHao rankings cold entry: ${JSON.stringify({ libraryReleaseMs: elapsed(library.release), summaryStartMs: elapsed(summary.start), topStartMs: elapsed(top.start), firstCardVisibleMs: elapsed(performance.now()), requestedLimit: top.url.searchParams.get("limit") })}`);
    assert(top.start < library.release && summary.start < library.release, "rankings reads must overlap cold library metadata");
    assert.equal(reads.filter(read => read.url.pathname === "/api/rankings/top").length, 1, "cold rankings must consume their first read without refetching");
    const nextPage = () => reads.find(read => read.url.pathname === "/api/rankings/top" && read.url.searchParams.get("offset") !== "0");
    for (let attempt = 0; attempt < 30 && !nextPage(); attempt++) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(40);
    }
    assert.equal(nextPage()?.url.searchParams.get("offset"), "40", "the first continuation must start after the accepted library page-size hint");
    assert.equal(nextPage()?.url.searchParams.get("limit"), "40");
    await page.locator('.work-card[data-work-id="cold-rank-40"]').waitFor();
    const markedCover = page.locator('.work-card[data-work-id="cold-rank-0"] .work-cover');
    await markedCover.locator("img.loaded").waitFor();
    assert.deepEqual(await markedCover.locator(".work-cover-top .cover-marker").allTextContents(), ["本机LTX", "C", "U", "中字"]);
    assert.equal(await markedCover.locator(".work-cover-bottom .cover-marker").count(), 0);
    assert.equal(await markedCover.locator(".local-marker-button.active").textContent(), "A");
    assert.equal(await markedCover.locator(".cover-quality").textContent(), "4K");
    assert.deepEqual(await page.locator('.work-card[data-work-id="cold-rank-1"] .cover-marker').allTextContents(), ["LTX", "外挂字幕"]);
    assert.deepEqual(await page.locator('.work-card[data-work-id="cold-rank-2"] .cover-marker').allTextContents(), ["中字"]);
    assert.equal(await page.locator('[data-work-id="cold-rank-1"] .cover-quality, [data-work-id="cold-rank-2"] .cover-quality').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function verifyFanhaoRankingsEntryOwnership(browser) {
  for (const outcome of ["library failed", "rankings failed", "left rankings", "viewport widened"]) {
    const widened = outcome === "viewport widened";
    const page = await browser.newPage({ viewport: { width: widened ? 390 : 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let release, releaseLibrary;
    const held = new Promise(resolve => { release = resolve; });
    const heldLibrary = new Promise(resolve => { releaseLibrary = resolve; });
    try {
      await page.addInitScript(() => {
        const fetch = window.fetch.bind(window);
        window.__entryRankingReads = [];
        window.fetch = (input, options = {}) => {
          const url = new URL(input, location.href);
          if (!/^\/api\/rankings(?:\/top)?$/.test(url.pathname)) return fetch(input, options);
          const { signal, ...ignoringAbort } = options;
          const record = { limit: url.searchParams.get("limit"), aborted: false, settled: false };
          __entryRankingReads.push(record);
          signal?.addEventListener("abort", () => { record.aborted = true; }, { once: true });
          return fetch(input, ignoringAbort).then(async response => {
            await response.clone().json();
            record.settled = true;
            return response;
          });
        };
      });
      await page.route(url => ["/api/library", "/api/rankings", "/api/rankings/top"].includes(url.pathname), async route => {
        const { pathname, searchParams } = new URL(route.request().url());
        const library = pathname === "/api/library", summary = pathname === "/api/rankings";
        const failed = library ? outcome === "library failed" : !summary && outcome === "rankings failed";
        if (library) {
          if (widened) await heldLibrary;
          else await new Promise(resolve => setTimeout(resolve, 100));
        }
        else if (outcome !== "rankings failed") await held;
        const id = widened && searchParams.get("limit") === "64" ? "widened-ranking-work" : "obsolete-ranking-work";
        const data = failed ? { error: `Synthetic ${outcome}` } : library
          ? { scope: "main", access: { mode: "local" }, people: [], works: [], totals: {}, user: {} }
          : summary ? { lists: [{ key: "y2025", label: "Synthetic annual rankings" }] }
            : { works: [{ id, title: "Synthetic rank", videoCount: 1 }], total: 1 };
        await route.fulfill({ status: failed ? 503 : 200, contentType: "application/json", body: JSON.stringify(data) });
      });
      await page.goto(`${baseUrl}/fanhao/rankings`, { waitUntil: "domcontentloaded" });
      if (widened) {
        await page.waitForFunction(() => __entryRankingReads.some(read => read.limit === "48"));
        await page.setViewportSize({ width: 1280, height: 900 });
        releaseLibrary();
        await page.waitForFunction(() => __entryRankingReads.some(read => read.limit === "64"));
        assert.equal(await page.evaluate(() => __entryRankingReads.find(read => read.limit === "48").aborted), true,
          "a cold result smaller than the accepted page size must retire before replacement");
      } else if (outcome === "left rankings") {
        await page.waitForFunction(() => __entryRankingReads.length === 2);
        await page.locator('[data-view="favorites"]').click();
        await page.waitForURL("**/fanhao/favorites");
      } else await page.locator("#workGrid").getByText(`Synthetic ${outcome}`).waitFor();
      if (!widened && outcome !== "rankings failed") await page.waitForFunction(() => __entryRankingReads.length === 2 && __entryRankingReads.every(read => read.aborted));
      const routeBefore = page.url();
      release();
      await page.waitForFunction(count => __entryRankingReads.length === count && __entryRankingReads.every(read => read.settled), widened ? 4 : 2);
      if (widened) await page.locator('.work-card[data-work-id="widened-ranking-work"]').waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator('.work-card[data-work-id="obsolete-ranking-work"]').count(), 0);
      assert.equal(page.url(), routeBefore);
      assert.deepEqual(errors, []);
    } finally { release(); releaseLibrary(); await page.close(); }
  }
  console.log("FanHao rankings cold entry ownership passed (library failure, ranking failure, late obsolete replies and wider viewport)");
}

// These profiles exercise the production bundle through the real Web shell.
// Every API is private, read-only and synthetic; held replies expose the native
// select/search lifecycle rather than restoring focus after a replacement.

function shortControlGate() {
  let arrive, release, finish;
  return { requested: new Promise(resolve => { arrive = resolve; }), wait: new Promise(resolve => { release = resolve; }),
    done: new Promise(resolve => { finish = resolve; }), arrive, release, finish };
}

async function shortControlFrames(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function shortControlRequest(gate) {
  let timeout;
  try { await Promise.race([gate.requested, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('native filter request did not arrive')), 5000); })]); }
  finally { clearTimeout(timeout); }
}

async function shortControlFixture(browser, { readLibraryAdmin } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const reads = [], mutations = [], errors = [], gates = [];
  let responseNumber = 0;
  page.on('pageerror', error => errors.push(String(error)));
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() !== 'GET') {
      mutations.push(`${request.method()} ${url.pathname}`);
      await route.fulfill({ status: 405, json: { error: 'private controls fixture rejects mutations' } });
      return;
    }
    const business = ['/api/short-videos', '/api/short-videos/authors'].includes(url.pathname);
    const gate = gates.find(item => !item.used && item.match(url));
    const number = business ? ++responseNumber : 0;
    if (business) reads.push({ url, number });
    if (gate) { gate.used = true; gate.arrive(); await gate.wait; }
    let payload;
    if (gate?.failure) payload = { error: gate.failure };
    else if (gate?.payload) payload = gate.payload;
    else if (url.pathname === '/api/short-videos') {
      const source = url.searchParams.get('source') || 'all', sort = url.searchParams.get('sort') || 'published';
      payload = { videos: Array.from({ length: 4 }, (_, index) => ({ ...fixtureVideo(`control-${number}-${index}`, url.searchParams.get('author') || 'fixture-author-7'), title: `${source}:${sort}:${number}:${index}` })),
        total: 10 + number, deletedTotal: 20 + number, hasMore: false, source,
        query: url.searchParams.get('q') || '', deleted: url.searchParams.get('deleted') === '1' ? 'deleted' : 'all' };
    } else if (url.pathname === '/api/short-videos/authors') {
      payload = { authors: [{ secUid: `control-author-${number}`, name: `Control author ${number}`, count: number }],
        total: 30 + number, scopeTotal: 40 + number, bannedTotal: 50 + number, unlikedTotal: 60 + number, hasMore: false };
    } else payload = await fixtureApi(url);
    const headers = readLibraryAdmin && url.pathname === '/api/short-videos'
      ? { 'X-FanHao-Account-Owner': 'guest', 'X-FanHao-Library-Admin': readLibraryAdmin() ? '1' : '0' } : undefined;
    await route.fulfill({ status: gate?.failure ? 503 : 200, headers, json: payload }).catch(error => {
      if (!/already handled|Target closed|Invalid InterceptionId|cancel/i.test(String(error))) throw error;
    });
    gate?.finish();
  });
  return { page, reads, errors, mutations,
    hold(match, failure = '', payload) { const gate = { ...shortControlGate(), match, failure, payload, used: false }; gates.push(gate); return gate; },
    async close() { for (const gate of gates) gate.release(); await page.close(); },
    async clean() { assert.deepEqual(mutations, [], 'control browsing must never mutate library data'); assert.deepEqual(errors, [], 'control browsing must not produce page errors'); }
  };
}

async function verifyShortVideoAuthorControl(browser) {
  let libraryAdmin = false;
  const fixture = await shortControlFixture(browser, { readLibraryAdmin: () => libraryAdmin }), { page, reads } = fixture;
  const selector = 'select[aria-label="作者作品状态筛选"]';
  const firstCard = page.locator('.short-video-card').first();
  const isDeletedRead = url => url.pathname === '/api/short-videos' && url.searchParams.get('deleted') === '1';
  try {
    await page.goto(`${baseUrl}/short-videos/authors/fixture-author-7?sort=published`, { waitUntil: 'domcontentloaded' });
    await firstCard.waitFor();
    await page.locator(shortVideoSortControl).focus();
    const sortControl = page.locator(shortVideoSortControl);
    assert.equal(await page.locator(selector).count(), 0, 'the privileged filter stays absent while library access is unavailable');
    const grant = fixture.hold(url => url.pathname === '/api/short-videos' && url.searchParams.get('sort') === 'publishedAsc');
    await sortControl.press('ArrowDown');
    await shortControlRequest(grant);
    libraryAdmin = true;
    grant.release();
    await page.locator(selector).waitFor();
    await page.locator(selector).focus();
    const control = page.locator(selector);
    const failure = fixture.hold(isDeletedRead, 'private status read failed');
    await control.press('ArrowDown'); await shortControlRequest(failure);
    await shortControlFrames(page);
    failure.release();
    await page.locator('.short-video-toast').filter({ hasText: 'private status read failed' }).waitFor();
    assert.equal(await control.evaluate(node => node.value), 'all', 'failure restores the status corresponding to the accepted works');
    const retry = fixture.hold(isDeletedRead);
    await control.press('ArrowDown'); await shortControlRequest(retry);
    retry.release();
    const number = reads.at(-1).number;
    await page.locator('.short-video-card-title').first().filter({ hasText: `:${number}:` }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('deleted'), '1');
    await fixture.clean();
  } finally { await fixture.close(); }
}

async function verifyFanhaoSearchSuggestions(browser) {
  const person = { id: "suggested-person", name: "候选测试人物", workCount: 1, sourceCount: 1 };
  const indexPerson = { id: "index-person", name: "索引测试人物", workCount: 1, sourceCount: 1 };
  const work = { id: "suggested-work", title: "候选测试作品", infoSummary: { code: "TEST-001" }, videoCount: 1, playableCount: 1 };
  const hiddenWork = { id: "missing-work", title: "隐藏未下载作品", missingLocal: true, javdbUrl: "https://example.invalid/fixture" };
  for (const mobile of [false, true]) {
    const targetScope = mobile ? "western" : "main";
    const payload = { people: [mobile ? { ...person, searchScopes: [targetScope] } : person], works: [work, hiddenWork], total: 2, offset: 0 };
    const page = await browser.newPage({
      viewport: { width: mobile ? 320 : 1280, height: 720 }, isMobile: mobile, hasTouch: mobile
    });
    const personReads = [];
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    try {
      await page.addInitScript(() => localStorage.setItem("fanhao.showMissingLocalWorks", "0"));
      await page.route(`${baseUrl}/api/**`, async (route) => {
        const url = new URL(route.request().url());
        const { pathname, searchParams } = url;
        const scope = searchParams.get("scope") || "main";
        let data = {}, status = 200;
        if (pathname === "/api/library") data = { scope, people: [scope === "western" ? person : indexPerson], works: [], access: { mode: "local" }, totals: {}, user: {} };
        if (pathname === "/api/people/suggested-person") {
          personReads.push(scope);
          if (scope === targetScope) data = { person, ...payload, facets: { all: 1 } };
          else { data = { error: "人物属于另一馆藏分支" }; status = 404; }
        }
        if (pathname === "/api/search") {
          data = payload;
        }
        await route.fulfill({ json: data, status });
      });
      await page.goto(`${baseUrl}/fanhao`);
      await page.locator(".person-index-card").filter({ hasText: indexPerson.name }).waitFor();
      const search = page.getByRole("combobox", { name: "全库搜索番号、标题、人物、类别或片商" });
      const list = page.getByRole("listbox", { name: "搜索候选" });
      const personOption = list.getByRole("option", { name: /候选测试人物/ });
      const workOption = list.getByRole("option", { name: /TEST-001 · 候选测试作品/ });
      if (mobile) {
        await search.fill("测试人物");
        await personOption.waitFor();
        await personOption.tap();
        await page.waitForURL(url => url.pathname === "/western" && url.searchParams.get("personId") === person.id);
        await page.locator(`[data-work-id="${work.id}"]`).waitFor();
      } else {
        await search.fill("current");
        await personOption.waitFor();
        assert.equal(await list.getByRole("option", { name: /隐藏未下载作品/ }).count(), 0, "suggestions must respect the work list visibility preference");
        const [player] = await Promise.all([page.waitForEvent("popup"), workOption.click()]);
        await player.waitForURL(url => url.pathname === "/player.html" && url.searchParams.get("workId") === work.id);
        await player.close();
        await search.fill("全部");
        await list.getByRole("option", { name: "查看全部搜索结果" }).click();
        await page.waitForURL(url => url.searchParams.get("q") === "全部");
        await page.getByRole("button", { name: /候选测试人物/ }).click();
        await page.waitForURL(url => url.pathname === "/fanhao" && url.searchParams.get("personId") === person.id);
      }
      assert.deepEqual(personReads, [targetScope], "search person links must read the actual branch without a failed request");
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
  console.log("PASS FanHao search opens the matching library, person and player");
}

async function verifyFanhaoSearchPaginationWork(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const works = Array.from({ length: 1300 }, (_, index) => ({
    id: "append-perf-" + index, title: "Work sample " + (9999 - index), modifiedAt: "2026-01-01T00:00:00.000Z",
    videoCount: 1, playableCount: 1, infoSummary: { releaseDate: "2026-01-01", ...(index >= 1088 ? { maker: "Later maker" } : {}) }
  }));
  const facets = { all: works.length, localOnly: works.length, missingLocal: 0 };
  const reads = [];
  try {
    await page.addInitScript(() => {
      // Drive the small initial render batches without automatically consuming API pages.
      window.IntersectionObserver = class {
        constructor(callback) { this.callback = callback; }
        observe(target) {
          if (target.classList.contains("work-render-sentinel")) {
            setTimeout(() => { if (target.isConnected) this.callback([{ target, isIntersecting: true }]); }, 0);
          }
        }
        unobserve() {}
        disconnect() {}
      };
    });
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/search") {
        const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
        reads.push({ offset, limit });
        const traitFacets = { total: works.length, editions: [],
          tags: [{ name: offset >= 1088 ? "Later tag" : "Synthetic tag", count: 680 }] };
        return route.fulfill({ json: { works: works.slice(offset, offset + limit), people: [], total: works.length, facets, traitFacets } });
      }
      if (url.pathname === "/api/library") return route.fulfill({ json: {
        works: [], people: [], totals: {}, access: { mode: "local" }, user: {}
      } });
      return route.fulfill({ json: {} });
    });
    await page.goto(baseUrl + "/fanhao");
    const input = page.locator("#workSearch");
    await input.fill("append-performance");
    await input.press("Enter");
    const more = page.locator(".load-more-row button");
    const cards = page.locator("#workGrid .work-card");
    const appendPast = async (count) => {
      await more.evaluate(button => button.click());
      await page.waitForFunction(previous => document.querySelectorAll("#workGrid .work-card").length > previous, count);
    };
    await more.waitFor();
    for (let count = await cards.count(); count < 1024; count = await cards.count()) await appendPast(count);
    assert.equal(await cards.count(), 1024);
    await appendPast(1024);
    assert.deepEqual(reads.at(-1), { offset: 1024, limit: 64 });
    assert.deepEqual(await cards.evaluateAll(items => items.map(card => card.dataset.workId)),
      works.slice(0, 1088).reverse().map(work => work.id), "new results must be inserted in title order across the whole page");
    await appendPast(1088);
    assert.equal(await page.getByRole("button", { name: "Later maker 64" }).count(), 1);
  } finally { await page.close(); }
}

async function startFixtureServer(serverPort) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      if (/(?:^|; )fixtureLibraryAdmin=1(?:;|$)/.test(request.headers.cookie || "")) {
        response.setHeader("X-FanHao-Account-Owner", "guest");
        response.setHeader("X-FanHao-Account-Role", "guest");
        response.setHeader("X-FanHao-Library-Admin", "1");
      }
      try {
        sendJson(response, await fixtureApi(url, {
          method: request.method || "GET",
          body: await readFixtureJson(request)
        }));
      } catch (error) {
        sendJson(
          response,
          { error: String(error?.message || error || "fixture request failed") },
          Math.max(400, Math.min(599, Number(error?.statusCode || 503)))
        );
      }
      return;
    }
    if (url.pathname === "/android-picker-fixture") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end("<!doctype html><html><body><main id=fixture></main></body></html>");
      return;
    }
    const androidAsset = url.pathname.startsWith("/android-client/");
    const staticRoot = path.resolve(root, androidAsset ? "android-client/www" : "public");
    const relative = androidAsset
      ? url.pathname.slice("/android-client/".length)
      : url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    const filePath = path.resolve(staticRoot, relative);
    const safeFile = filePath.startsWith(`${staticRoot}${path.sep}`) || filePath === staticRoot ? filePath : "";
    const fallback = path.join(root, "public", "index.html");
    const target = safeFile && fs.statSync(safeFile, { throwIfNoEntry: false })?.isFile() ? safeFile : fallback;
    response.writeHead(200, { "content-type": contentType(target), "cache-control": "no-store" });
    fs.createReadStream(target).pipe(response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(serverPort, "127.0.0.1", resolve);
  });
  return server;
}

async function verifyAndroidProfile(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [], posts = [], reads = [];
  const secondary = baseUrl.replace("127.0.0.1", "localhost");
  const remote = { id: "WORK-PC", address: "192.168.1.22", label: "工作电脑" };
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  try {
    await page.addInitScript(() => localStorage.setItem("fanhao.serverUrl", location.origin));
    await page.route(url => url.origin !== baseUrl, route => route.abort());
    await page.route(url => url.pathname.startsWith("/api/"), async route => {
      const request = route.request(), url = new URL(request.url());
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const reply = json => route.fulfill({ headers, json });
      if (request.method() === "POST") {
        posts.push({ path: url.pathname, body: request.postDataJSON() });
        return reply({ ok: true, action: "sleep", targetId: remote.id, sentAt: new Date().toISOString() });
      }
      reads.push(url);
      if (url.pathname === "/api/system/control") return reply({ ok: true, platform: "win32",
        actions: ["sleep", "shutdown", "cancel", "restart"].map(id => ({ id })), remoteSleepTargets: [remote] });
      if (url.pathname === "/api/accounts/status") return reply({ user: null, registrationEnabled: true });
      if (url.pathname === "/api/auth/status") return reply({ required: true, authenticated: false, accountLoginRequired: true });
      if (url.pathname === "/api/modules") return reply({ modules: [] });
      if (url.pathname === "/api/manga/storage") return reply({ storage: { exists: true } });
      return reply({});
    });
    const open = name => page.locator(".tools-settings-section").getByRole("button", { name: "打开" + name, exact: true });
    const back = page.locator("#settingsCloseButton");
    const nativeBack = async () => assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
    const expectPage = async (section, name) => {
      await page.getByRole("dialog", { name, exact: true }).waitFor();
      assert.equal(new URL(page.url()).hash, "#" + section);
      const visible = await page.locator("[data-settings-page]:visible").evaluateAll(nodes => nodes.map(n => n.dataset.settingsPage));
      assert.deepEqual([...new Set(visible)], [section]);
      assert(await page.locator("#settingsPanel").evaluate(panel => panel.scrollWidth <= panel.clientWidth && panel.scrollTop === 0));
      assert(await page.locator(".bottom-nav").evaluate(node => !!node.closest("[inert]")));
    };
    await page.goto(`${baseUrl}/android-client/index.html#tools`, { waitUntil: "domcontentloaded" });
    const controls = page.locator(".computer-control-section");
    await controls.waitFor();
    assert.equal(await controls.getByRole("button").count(), 2);
    assert.doesNotMatch(await controls.innerText(), /关机|重启/);
    await page.getByRole("button", { name: /休眠资料库主机/ }).click();
    await page.locator("#appConfirmOverlay").waitFor();
    assert.match(await page.locator("#appConfirmMessage").innerText(), /无法连接资料库/);
    await nativeBack();
    assert.deepEqual(posts, []);
    await page.getByRole("button", { name: /休眠工作电脑/ }).click();
    assert.match(await page.locator("#appConfirmMessage").innerText(), /192\.168\.1\.22.*WORK-PC/);
    await page.locator("#appConfirmAcceptButton").click();
    await controls.getByText("已发送休眠指令").waitFor();
    assert.deepEqual(posts, [{ path: "/api/system/control/remote-sleep", body: { targetId: remote.id } }]);

    await open("用户中心").click();
    await expectPage("account", "用户中心");
    await page.locator("#accountSettingsRoot input[name=username]").waitFor();
    assert(!reads.some(url => url.pathname === "/api/manga/storage"));
    await nativeBack();
    await page.waitForURL("**/index.html#tools");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "打开用户中心");
    assert.equal(await page.locator("#accountSettingsRoot input").count(), 0);
    await page.goForward();
    await expectPage("account", "用户中心");
    await page.keyboard.press("Escape");
    await page.waitForURL("**/index.html#tools");
    await page.setViewportSize({ width: 320, height: 640 });
    await open("设置").click();
    await expectPage("settings", "设置");
    await page.locator("#serverUrl").fill(secondary);
    await page.locator("#connectServerButton").click();
    await expectPage("account", "用户中心");
    await page.locator("#accountSettingsRoot input[name=username]").waitFor();
    assert.match(await page.locator("#accountLoginNotice").innerText(), /登录/);
    assert.equal(reads.findLast(url => url.pathname === "/api/accounts/status").origin, secondary);
    await back.click();
    await expectPage("settings", "设置");
    assert.equal(await page.locator("#serverUrl").inputValue(), secondary);
    await back.click();
    await page.waitForURL("**/index.html#tools");
    await open("用户中心").click();
    await page.locator("#accountSettingsRoot input[name=username]").waitFor();
    assert.equal(reads.findLast(url => url.pathname === "/api/accounts/status").origin, baseUrl,
      "a rejected address in Settings cannot silently redirect the normal account page");
    await back.click();
    await page.waitForURL("**/index.html#tools");
    assert(!reads.some(url => url.pathname === "/api/manga/storage"));
    await open("存储与缓存").click();
    await expectPage("storage", "存储与缓存");
    await page.locator("#clearResponseCacheButton").click();
    await page.locator("#appConfirmOverlay").waitFor();
    assert(await page.locator("#appConfirmOverlay").evaluate(overlay =>
      document.body.classList.contains("app-confirm-open") && overlay.querySelector("[role=dialog]")
      && [...overlay.parentElement.children].every(node => node === overlay || node.inert)));
    await page.locator("#appConfirmCancelButton").click();
    assert(await page.locator("#settingsOverlay").evaluate(node => !node.inert && !node.hidden
      && !document.body.classList.contains("app-confirm-open")));
    assert(reads.some(url => url.pathname === "/api/manga/storage"));
    await back.click();
    await page.waitForURL("**/index.html#tools");
    assert(await page.locator("#appConfirmOverlay").evaluate(overlay =>
      [...overlay.parentElement.children].every(node => !node.inert)));
    assert.equal(posts.length, 1);
    assert.deepEqual(errors, []);
    console.log("Android profile pages, focus, history, nested confirmations and targeted sleep passed.");
  } finally {
    await page.close();
  }
}

async function verifyAndroidUpdateLifecycle(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  const initialCode = 26083000;
  let latestCode = initialCode;
  let manifestFailure = false;
  let lanManifestFailure = false;
  let holdNextManifest = false;
  let releaseManifest = null;
  let markManifestPending = null;
  const requests = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = page.locator("#appUpdateButton");
  const status = page.locator("#appUpdateStatus");
  const waitButton = (label) => button.filter({ hasText: label }).waitFor({ state: "visible", timeout: 10000 });
  const waitMessage = (message) => status.filter({ hasText: message }).waitFor({ state: "visible", timeout: 10000 });
  const fixtureCounts = () => page.evaluate(() => ({ reads: window.updateFixture.reads, installs: window.updateFixture.calls.length }));
  try {
    await page.addInitScript((versionCode) => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
      localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "tools", params: {} }));
      const fixture = window.updateFixture = {
        versionCode, permission: true, reads: 0, calls: [], result: { started: true },
        failVersion: false, failInstall: false, earlyReturn: false, onReturn: () => {}
      };
      window.Capacitor = { Plugins: { FanHaoUpdater: {
        async getInstalledVersion() {
          fixture.reads += 1;
          if (fixture.failVersion) throw new Error("fixture version read failure");
          return { versionCode: fixture.versionCode, versionName: `0.1.${fixture.versionCode}-debug`, packageName: "local.fanhao.library", canRequestPackageInstalls: fixture.permission };
        },
        async addListener(name, listener) {
          if (name === "updateFlowReturned") fixture.onReturn = listener;
          return { remove() {} };
        },
        async downloadAndInstall(args) {
          fixture.calls.push(args);
          if (fixture.failInstall) throw new Error("fixture download failure");
          if (fixture.earlyReturn) fixture.onReturn();
          return fixture.result;
        }
      } } };
    }, initialCode);
    // Switching the content server must first pass its independent access probe.
    // This reserved test host has no server; only this scenario's auth response is synthetic.
    await page.route((url) => url.hostname === "updates-new.test" && url.pathname === "/api/auth/status", (route) => {
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, OPTIONS" };
      return route.fulfill(route.request().method() === "OPTIONS"
        ? { status: 204, headers }
        : { status: 200, headers, contentType: "application/json", body: JSON.stringify({ required: false, authenticated: true, accountLoginRequired: false, reason: "trusted-network" }) });
    });
    await page.route((url) => url.pathname === "/api/android/update", async (route) => {
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, OPTIONS" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const url = new URL(route.request().url());
      requests.push(url.href);
      const payload = {
        available: latestCode > Number(url.searchParams.get("currentVersionCode") || 0),
        versionCode: latestCode, versionName: `0.1.${latestCode}-debug`, channel: "debug",
        fileName: `fanhao-debug-${latestCode}.apk`, downloadUrl: `${url.origin}/api/android/update/apk/debug/fanhao-debug-${latestCode}.apk`,
        size: 4096, sha256: "a".repeat(64)
      };
      const statusCode = manifestFailure || (lanManifestFailure && url.hostname === "192.168.31.86") ? 503 : 200;
      if (holdNextManifest) {
        holdNextManifest = false;
        const pending = new Promise((resolve) => { releaseManifest = resolve; });
        markManifestPending?.();
        await pending;
      }
      await route.fulfill({ status: statusCode, headers, contentType: "application/json", body: JSON.stringify(statusCode === 200 ? payload : { error: "fixture manifest failure" }) });
    });
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    await page.locator('.tools-settings-section [aria-label="打开设置"]').click();
    await waitButton("检查更新");
    assert.match(await status.textContent(), /已是最新/);
    assert.deepEqual(await page.locator("#appUpdateSources strong").allTextContents(), ["192.168.31.86:29998", "xc213618.ddns.me:29998"], "settings must show the two configured update addresses, not the saved content-service address");
    assert.deepEqual(requests.map((url) => new URL(url).origin), ["http://192.168.31.86:29998", "http://xc213618.ddns.me:29998"], "startup must check only the two default update sources in order");
    assert.equal(await page.locator("#appUpdateSourceStatus").textContent(), "本次更新源：192.168.31.86:29998");
    const initialCounts = await fixtureCounts();
    latestCode += 1;
    lanManifestFailure = true;
    holdNextManifest = true;
    const recheckPending = new Promise((resolve) => { markManifestPending = resolve; });
    await button.click();
    await recheckPending;
    assert.equal(await button.isDisabled(), true, "an update check must disable duplicate taps");
    await button.evaluate((node) => { node.click(); node.click(); });
    assert.equal((await fixtureCounts()).reads, initialCounts.reads + 1, "one manual recheck must read the actual installed version only once");
    releaseManifest();
    await waitButton("立即更新");
    assert.match(await page.locator("#appLatestVersion").textContent(), new RegExp(String(latestCode)), "manual recheck must discover a manifest published since startup without reloading the app");
    assert.equal(await page.locator("#appUpdateSourceStatus").textContent(), "本次更新源：xc213618.ddns.me:29998", "a failed LAN source must fall back to DDNS and show the source actually used");
    lanManifestFailure = false;

    await page.evaluate(() => { window.updateFixture.failInstall = true; });
    await button.click();
    await waitMessage("更新安装失败");
    await waitButton("重试更新");
    const download = await page.evaluate(() => window.updateFixture.calls.at(-1));
    assert.equal(download.serviceBase, "http://xc213618.ddns.me:29998", "native downloads must bind to the successful fallback update source");
    assert.equal(new URL(download.url).origin, download.serviceBase, "the APK and manifest must share their origin even when the content server is different");
    assert.doesNotMatch(await status.textContent(), /检查失败/, "an installer/download failure must not be mislabeled as a check failure");
    await page.evaluate(() => { window.updateFixture.failInstall = false; });
    await button.click();
    await waitButton("检查安装结果");
    assert.equal(await button.isDisabled(), false, "returning without a lifecycle signal must still leave manual recovery available");
    const beforeReturn = await fixtureCounts();
    const requestsBeforeReturn = requests.length;
    await page.evaluate(() => { window.updateFixture.onReturn(); window.updateFixture.onReturn(); });
    await waitMessage("本次安装尚未完成");
    await waitButton("立即更新");
    assert.deepEqual(await fixtureCounts(), { reads: beforeReturn.reads + 1, installs: beforeReturn.installs }, "duplicate native return signals must reconcile once and never auto-reinstall");
    assert.equal(requests.length, requestsBeforeReturn, "installer return must check the local package rather than wait on another manifest request");
    await button.click();
    await waitButton("检查安装结果");
    await button.click();
    await waitMessage("本次安装尚未完成");

    await page.evaluate(() => { window.updateFixture.permission = false; window.updateFixture.result = { started: false, needsPermission: true }; });
    await button.click();
    await waitButton("继续更新");
    await page.evaluate(() => window.updateFixture.onReturn());
    await waitMessage("尚未允许安装更新");
    const permissionCounts = await fixtureCounts();
    await page.evaluate(() => { window.updateFixture.permission = true; window.updateFixture.onReturn(); });
    await waitMessage("安装权限已就绪");
    assert.equal((await fixtureCounts()).installs, permissionCounts.installs, "granting permission must not automatically start installation");

    await page.evaluate(() => { window.updateFixture.result = { started: false }; });
    await button.click();
    await waitMessage("系统安装器未打开");
    await page.evaluate(() => { window.updateFixture.result = { started: true }; window.updateFixture.earlyReturn = true; });
    await button.click();
    await waitMessage("本次安装尚未完成");
    assert.equal(await button.textContent(), "立即更新", "a native return that precedes the bridge result must not be lost");

    await page.evaluate(() => { window.updateFixture.earlyReturn = false; });
    await button.click();
    await waitButton("检查安装结果");
    await page.evaluate(() => { window.updateFixture.failVersion = true; window.updateFixture.onReturn(); });
    await waitMessage("安装状态读取失败");
    const beforeVersionRetry = await fixtureCounts();
    await page.evaluate((versionCode) => { window.updateFixture.failVersion = false; window.updateFixture.versionCode = versionCode; }, latestCode);
    await button.click();
    await waitMessage("更新已安装完成");
    await waitButton("检查更新");
    assert.equal((await fixtureCounts()).installs, beforeVersionRetry.installs, "retrying a package-state read must not download an already installed update");

    manifestFailure = true;
    await button.click();
    await waitMessage("更新检查失败");
    await waitButton("重新检查");
    manifestFailure = false;
    await button.click();
    await waitButton("检查更新");

    latestCode = initialCode + 20;
    holdNextManifest = true;
    const stalePending = new Promise((resolve) => { markManifestPending = resolve; });
    await button.click();
    await stalePending;
    latestCode = initialCode + 3;
    await page.locator("#serverUrl").fill("http://updates-new.test");
    await page.locator("#connectForm button[type='submit']").click();
    await waitButton("立即更新");
    releaseManifest();
    await page.waitForTimeout(100);
    assert.match(await page.locator("#appLatestVersion").textContent(), new RegExp(String(latestCode)), "a late result from a previous update check must not overwrite the refreshed result");
    assert(requests.every((url) => ["http://192.168.31.86:29998", "http://xc213618.ddns.me:29998"].includes(new URL(url).origin)), "changing the saved content server must not override either default update address");
    assert.equal(await page.locator("#appUpdateSources li").count(), 2, "repeated checks must not duplicate the visible update-source list");
    assert.deepEqual(errors, [], "the updater lifecycle must not raise unhandled page errors");
  } finally {
    releaseManifest?.();
    await page.close();
  }
}

async function verifyAndroidStartupSurface(browser) {
  const cases = [
    {
      saved: { view: "tools", params: {} }, view: "tools", bottom: "tools", label: "我的",
      message: "正在准备我的页面", theme: "light", pathname: "/api/system/control",
      payload: { ok: true, actions: [{ id: "sleep" }] }, ready: ".computer-control-section"
    },
    {
      saved: { view: "channel", params: { mode: "manga" } }, view: "channel", bottom: "photo", label: "韩漫",
      message: "正在打开漫画书库", theme: "dark", pathname: "/api/image-library/items",
      query: { mode: "manga", offset: "0" }, payload: { mode: "manga", items: [], total: 0 },
      readyText: "还没有缓存漫画。"
    },
    {
      saved: { view: "channel", params: { mode: "photo", photoView: "collections" } },
      view: "channel", bottom: "photo", label: "套图", message: "正在打开套图", theme: "light",
      pathname: "/api/image-library/items",
      query: { mode: "photo", photoView: "collections", collectionPage: "1", offset: "0" },
      payload: { mode: "photo", photoView: "collections", collectionPage: true, items: [], total: 0 },
      readyText: "还没有索引到套图。"
    },
    {
      saved: { view: "channel", params: { mode: "manga" } }, hash: "#people?scope=western",
      view: "people", bottom: "fanhao", label: "欧美", message: "正在打开欧美人物", theme: "dark",
      pathname: "/api/library", query: { scope: "western", peopleRevision: null }, readyText: "Western Star"
    },
    {
      saved: null, view: "people", bottom: "fanhao", label: "番号", message: "正在打开番号人物",
      theme: "light", pathname: "/api/library", query: { scope: null, peopleRevision: "" }, readyText: "测试女优",
      mainLibrary: true
    }
  ];
  const contentPaths = new Set(cases.map(scenario => scenario.pathname));
  for (const scenario of cases) {
    const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
    const errors = [];
    const contentReads = [];
    const matchesRead = (url) => url.pathname === scenario.pathname
      && Object.entries(scenario.query || {}).every(([key, value]) => url.searchParams.get(key) === value);
    page.on("pageerror", (error) => errors.push(error.message));
    let releaseScript;
    let releaseCatalog;
    let releaseContent;
    const scriptGate = new Promise((resolve) => { releaseScript = resolve; });
    const catalogGate = new Promise((resolve) => { releaseCatalog = resolve; });
    const contentGate = new Promise((resolve) => { releaseContent = resolve; });
    try {
      await page.addInitScript(({ saved, theme }) => {
        localStorage.clear();
        localStorage.setItem("fanhao.serverUrl", location.origin);
        localStorage.setItem("fanhao.theme", theme);
        localStorage.setItem("fanhao.android.readingMode.v1", "music");
        if (saved) localStorage.setItem("fanhao.android.lastView", JSON.stringify(saved));
      }, scenario);
      await page.route((url) => url.pathname === "/android-client/app.js", async (route) => {
        await scriptGate;
        await route.continue();
      });
      await page.route((url) => url.pathname === "/api/modules", async (route) => {
        await catalogGate;
        await route.continue();
      });
      await page.route((url) => contentPaths.has(url.pathname), async (route) => {
        const url = new URL(route.request().url());
        contentReads.push({ url, method: route.request().method() });
        if (matchesRead(url)) {
          await contentGate;
          return route.fulfill({ json: scenario.payload ?? await fixtureApi(url) });
        }
        await route.continue();
      });
      await page.goto(`${baseUrl}/android-client/index.html${scenario.hash || ""}`, { waitUntil: "commit" });
      await page.locator("#appStartup").waitFor({ state: "visible", timeout: 5000 });
      assert.equal(await page.locator(".app-shell").isVisible(), false, "static HTML must not expose the old homepage before the application script loads");
      assert.equal(await page.locator(".bottom-nav").isVisible(), false, "the uninitialized default navigation must not be exposed to sighted or keyboard users");
      const startupRequests = Promise.all([
        page.waitForRequest((request) => new URL(request.url()).pathname === "/api/modules", { timeout: 10000 }),
        page.waitForRequest((request) => matchesRead(new URL(request.url())), { timeout: 10000 })
      ]);
      releaseScript();
      await startupRequests;
      assert.equal(await page.locator("#appStartupMessage").textContent(), scenario.message, "startup feedback must describe the restored route, with deep links taking precedence");
      assert.equal(await page.locator("html").getAttribute("data-theme"), scenario.theme, "the startup surface must use the selected application theme");
      await page.locator("#appStartup").waitFor({ state: "hidden", timeout: 5000 });
      assert.equal(await page.locator(".bottom-nav").isVisible(), true, "bundled navigation must be ready before either remote startup dependency resolves");
      const currentNav = page.locator(".bottom-nav > button[aria-current='page']");
      assert.equal(await currentNav.count(), 1, "exactly one navigation destination must be selected on the first revealed route");
      assert.equal(await currentNav.getAttribute("data-bottom-key"), scenario.bottom);
      assert.equal(await currentNav.locator(".bottom-nav-label").textContent(), scenario.label);
      assert.equal(await page.locator(".bottom-nav [data-reading-switcher] .bottom-nav-label").textContent(), "音乐", "inactive navigation labels must also restore their saved selection before appearing");
      assert.equal(await page.locator("#contentPanel").getAttribute("data-view"), scenario.view);
      for (const selector of [".library-channel-strip", ".quick-strip", "#statusCard", "#omniSection"]) {
        assert.equal(await page.locator(selector).isVisible(), false, `${selector} must stay hidden after the initial route is revealed`);
      }
      if (scenario.mainLibrary) {
        assert.equal(await page.locator(".route-loading").isVisible(), true, "uncached main people must show loading, not a false empty library");
      }
      if (scenario.view === "tools") {
        await page.evaluate(() => { window.startupToolsNode = document.querySelector(".tools-profile-header"); });
      }
      const responses = Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === "/api/modules", { timeout: 10000 }),
        page.waitForResponse((response) => matchesRead(new URL(response.url())), { timeout: 10000 })
      ]);
      releaseCatalog();
      releaseContent();
      for (const response of await responses) {
        assert(response.ok(), `startup ${scenario.label} response ${new URL(response.url()).pathname} returned ${response.status()}`);
        assert.equal(await response.finished(), null);
      }
      if (scenario.ready) await page.locator(scenario.ready).waitFor({ state: "visible", timeout: 5000 });
      if (scenario.readyText) {
        await page.locator("#viewContent").getByText(scenario.readyText, { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
      }
      if (scenario.mainLibrary) await page.waitForFunction(() => document.querySelector("#statusText")?.textContent === "已连接");
      if (scenario.view === "tools") {
        assert.equal(await page.evaluate(() => window.startupToolsNode === document.querySelector(".tools-profile-header")), true, "catalog and capability results must retain the active local tools DOM");
      }
      assert.equal(contentReads.length, 1, `startup ${scenario.label} must fetch only its own content: ${contentReads.map(({ url }) => url.pathname + url.search).join(", ")}`);
      assert.equal(contentReads[0].method, "GET");
      assert(matchesRead(contentReads[0].url));
      assert.deepEqual(errors, [], `startup ${scenario.label} must not raise page errors`);
    } finally {
      releaseScript();
      releaseCatalog();
      releaseContent();
      await page.close();
    }
  }

  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  let failNavigationOnce = true;
  try {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
    });
    await page.route((url) => url.pathname === "/android-client/js/module-navigation.js", async (route) => {
      if (!failNavigationOnce) return route.continue();
      failNavigationOnce = false;
      const response = await route.fetch();
      const original = await response.text();
      const patched = original.replace("export function renderAndroidModuleNavigation(container, modules) {", 'export function renderAndroidModuleNavigation(container, modules) { throw new Error("fixture startup failure");');
      assert.notEqual(patched, original, "the failure fixture must exercise the real bootstrap error boundary");
      await route.fulfill({ response, body: patched });
    });
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    await page.locator("#appStartupRetry").waitFor({ state: "visible", timeout: 10000 });
    assert.match(await page.locator("#appStartupMessage").textContent(), /启动失败.*fixture startup failure/);
    assert.equal(await page.locator(".app-startup-spinner").isVisible(), false, "a failed bootstrap must not keep showing an indefinite spinner");
    assert.equal(await page.locator(".app-shell").isVisible(), false, "a failed bootstrap must not expose unusable navigation");
    await page.locator("#appStartupRetry").click();
    await page.locator(".fanhao-primary-nav").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#appStartup").isVisible(), false, "retrying startup must recover without a permanent overlay");
  } finally {
    await page.close();
  }
}

async function verifyAndroidOfflineStartup(browser) {
  for (const saved of [
    { view: "tools", params: {} },
    { view: "channel", params: { mode: "manga" } },
    { view: "channel", params: { mode: "photo", photoView: "collections" } }
  ]) {
    const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
    const errors = [];
    const requests = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.addInitScript((saved) => {
        localStorage.clear();
        localStorage.setItem("fanhao.serverUrl", location.origin);
        localStorage.setItem("fanhao.android.lastView", JSON.stringify(saved));
      }, saved);
      await page.route((url) => url.pathname.startsWith("/api/"), (route) => {
        requests.push(new URL(route.request().url()).pathname);
        return route.fulfill({
          status: 503, contentType: "application/json", body: JSON.stringify({ error: "fixture server unavailable" })
        });
      });
      const offlineCatalog = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/modules", { timeout: 5000 });
      await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
      await page.locator("#appStartup").waitFor({ state: "hidden", timeout: 5000 });
      const surface = saved.view === "tools" ? page.locator(".tools-profile-header")
        : saved.params.mode === "manga" ? page.locator(".manga-connection-failure")
        : page.locator("#viewContent .loading-row.error");
      await surface.waitFor({ state: "visible", timeout: 5000 });
      assert.equal((await offlineCatalog).status(), 503);
      assert.equal(await page.locator("#contentPanel").getAttribute("data-view"), saved.view, "an unavailable uncached library must not redirect the restored route to the legacy home");
      assert.equal(await page.locator("#settingsOverlay").isVisible(), false, "connection failure must not force a settings sheet over the user's route");
      assert.equal(await page.locator(".bottom-nav").isVisible(), true);
      await page.locator(".bottom-nav [data-module-id='tools']").click();
      await page.locator(".tools-profile-header").waitFor({ state: "visible", timeout: 5000 });
      await page.locator('.tools-settings-section [aria-label="打开设置"]').click();
      await page.locator("#settingsOverlay").waitFor({ state: "visible" });
      await page.locator("[data-theme-choice='dark']").click();
      assert.equal(await page.locator("html").getAttribute("data-theme"), "dark", "local settings must be usable while every API is unavailable");
      await page.locator("#settingsCloseButton").click();
      await page.locator("#settingsOverlay").waitFor({ state: "hidden" });
      assert.equal(requests.includes("/api/library"), false, "offline local tools and independent content routes must not request the main library");
      assert.deepEqual(errors, [], `offline ${saved.params.mode || saved.view} must not raise unhandled errors`);
    } finally {
      await page.close();
    }
  }

  const retryPage = await browser.newPage({ viewport: { width: 412, height: 820 } });
  let libraryRequests = 0;
  let offlineCacheMode = false;
  let releaseRetry;
  const retryGate = new Promise((resolve) => { releaseRetry = resolve; });
  try {
    await retryPage.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
    });
    await retryPage.route((url) => url.pathname === "/api/library", async (route) => {
      libraryRequests += 1;
      if (libraryRequests === 1 || offlineCacheMode) return route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"fixture library offline"}' });
      await retryGate;
      await route.continue();
    });
    await retryPage.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    const retry = retryPage.getByRole("button", { name: "重新连接", exact: true });
    await retry.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await retryPage.locator("#contentPanel").getAttribute("data-view"), "people");
    const retryRequest = retryPage.waitForRequest((request) => new URL(request.url()).pathname === "/api/library", { timeout: 5000 });
    await retry.evaluate((button) => { button.click(); button.click(); });
    await retryRequest;
    await retryPage.locator(".route-loading").waitFor({ state: "visible" });
    await retryPage.waitForFunction(() => document.querySelector("#statusText")?.textContent === "正在连接电脑端");
    assert.equal(libraryRequests, 2, "repeated retry taps must share one library request");
    releaseRetry();
    await retryPage.locator(".people-grid .index-person-card").first().waitFor({ state: "visible", timeout: 5000 });
    assert.equal(libraryRequests, 2, "retry must not restart the main library load after the shared request succeeds");
    assert.equal(await retryPage.locator("#settingsOverlay").isVisible(), false);
    await retryPage.waitForFunction(async () => {
      const { readCachedJson } = await import("/android-client/js/cache.js");
      return Boolean((await readCachedJson(location.origin, "/api/library"))?.payload?.people?.length);
    });
    offlineCacheMode = true;
    await retryPage.reload({ waitUntil: "domcontentloaded" });
    await retryPage.locator(".people-grid .index-person-card").first().waitFor({ state: "visible", timeout: 5000 });
    await retryPage.waitForFunction(() => document.querySelector("#statusText")?.textContent.includes("继续显示本地缓存"));
    assert.equal(await retryPage.locator("#settingsOverlay").isVisible(), false, "a cached offline cold start must keep the library and navigation usable");
    assert.equal(await retryPage.locator(".library-connection-state").count(), 0, "available cached people must not be replaced with an uncached failure state");
  } finally {
    releaseRetry();
    await retryPage.close();
  }

  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let releaseOld;
  const oldGate = new Promise((resolve) => { releaseOld = resolve; });
  try {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
      localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "people", params: {} }));
    });
    await page.route((url) => url.origin !== baseUrl && !url.pathname.startsWith("/api/"), (route) => route.abort());
    await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/library" && url.origin === baseUrl) {
        await oldGate;
      }
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
      const payload = await fixtureApi(url);
      if (url.pathname === "/api/library" && url.origin !== baseUrl) {
        payload.people[0].name = "新服务人物";
        payload.people[0].actorProfile.displayName = "新服务人物";
      }
      await route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(payload) });
    });
    const isOldLibraryRequest = (request) => {
      const url = new URL(request.url());
      return url.origin === baseUrl && url.pathname === "/api/library";
    };
    const oldRequested = page.waitForRequest(isOldLibraryRequest, { timeout: 5000 });
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    await oldRequested;
    await page.locator(".bottom-nav [data-module-id='tools']").click();
    await page.locator(".tools-profile-header").waitFor({ state: "visible", timeout: 5000 });
    await page.locator('.tools-settings-section [aria-label="打开设置"]').click();
    const nextBase = baseUrl.replace("127.0.0.1", "localhost");
    await page.locator("#serverUrl").fill(nextBase);
    await page.locator("#connectForm").evaluate((form) => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#statusText")?.textContent === "已连接");
    await page.locator("#settingsCloseButton").click();
    await page.locator("#settingsOverlay").waitFor({ state: "hidden" });
    await page.evaluate(() => { window.startupToolsNode = document.querySelector(".tools-profile-header"); });
    const oldResponse = page.waitForResponse((response) => isOldLibraryRequest(response.request()), { timeout: 5000 });
    releaseOld();
    assert.equal(await (await oldResponse).finished(), null);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => window.startupToolsNode === document.querySelector(".tools-profile-header")), true, "late background library completion must not rebuild an active local tool");
    await page.locator(".bottom-nav [data-home-switcher]").click();
    await page.locator(".people-grid").waitFor({ state: "visible", timeout: 5000 });
    assert.match(await page.locator(".people-grid").textContent(), /新服务人物/, "late old-source library results must not overwrite the current service");
    assert.doesNotMatch(await page.locator(".people-grid").textContent(), /测试女优/);
    assert.deepEqual(errors, [], "source changes during background bootstrap must not raise unhandled errors");
  } finally {
    releaseOld();
    await page.close();
  }
}

async function verifyAndroidReconnectFlow(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let mode = "offline";
  let libraryRequests = 0;
  const libraryRequestOrigins = [];
  let mangaRequests = 0;
  let releaseLibrary;
  let heldLibrary = null;
  const comic = { id: "reconnect-comic", title: "重连后的漫画", site: "fixture", chapterCount: 1, doneChapterCount: 1, imageCount: 2, chapters: [] };
  try {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
      localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "channel", params: { mode: "manga" } }));
    });
    await page.route((url) => url.origin !== baseUrl && !url.pathname.startsWith("/api/"), (route) => route.abort());
    await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
      const url = new URL(route.request().url());
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const libraryRequest = url.pathname === "/api/library";
      const mangaRequest = url.pathname === "/api/image-library/items";
      if (libraryRequest) {
        libraryRequests += 1;
        libraryRequestOrigins.push(url.origin);
      }
      if (mangaRequest) mangaRequests += 1;
      if (mode === "offline" && (libraryRequest || mangaRequest)) {
        return route.fulfill({ status: 503, headers, contentType: "application/json", body: '{"error":"fixture backend stopped"}' });
      }
      const payload = libraryRequest && mode === "malformed" ? { ok: true }
        : mangaRequest ? { mode: "manga", items: [comic], total: 1 }
        : url.pathname === "/api/manga/jobs" ? { jobs: [] }
        : await fixtureApi(url);
      if (libraryRequest && heldLibrary) await heldLibrary;
      await route.fulfill({ headers, contentType: "application/json", body: JSON.stringify(payload) });
    });
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    await page.locator(".manga-connection-failure").waitFor({ state: "visible", timeout: 5000 });
    assert.equal(libraryRequests, 0, "a failed cold manga route must not load the main library");
    await page.evaluate(() => document.querySelector("#profileSettingsButton").click());
    const connect = page.locator("#connectServerButton");
    await connect.waitFor({ state: "visible" });
    assert.deepEqual(await page.locator(".server-list [data-url]").evaluateAll((buttons) => buttons.map((button) => ({ url: button.dataset.url, label: button.textContent }))), [
      { url: "http://192.168.31.86:29998", label: "192.168.31.86" },
      { url: "http://xc213618.ddns.me:29998", label: "xc213618.ddns.me" }
    ], "the content-service section must show exactly the requested LAN and DDNS presets, not the obsolete private addresses");
    const initialLibraryRequests = libraryRequests;
    const initialMangaRequests = mangaRequests;
    mode = "online";
    heldLibrary = new Promise((resolve) => { releaseLibrary = resolve; });
    await page.locator("#serverUrl").fill(new URL(baseUrl).host);
    await page.locator("#connectForm").evaluate((form) => { form.requestSubmit(); form.requestSubmit(); });
    await page.waitForFunction(() => document.querySelector("#connectServerButton")?.textContent === "连接中");
    assert.equal(await connect.isDisabled(), true, "same-source connection must disable its duplicate action while in flight");
    assert.equal(await page.locator("#connectForm").getAttribute("aria-busy"), "true");
    await page.locator(".channel-card.manga").waitFor({ state: "attached", timeout: 5000 });
    assert.equal(libraryRequests, initialLibraryRequests + 1, "submitting the unchanged address must actually reconnect exactly once");
    assert.equal(mangaRequests, initialMangaRequests + 1, "same-address reconnect must refresh the failed independent manga route exactly once");
    assert.equal(await page.locator("#serverUrl").inputValue(), baseUrl, "a scheme-less host:port must normalize and connect instead of being blocked by native URL validation");
    await page.evaluate(() => { window.reconnectedMangaCard = document.querySelector(".channel-card.manga"); });
    releaseLibrary();
    heldLibrary = null;
    await page.waitForFunction(() => !document.querySelector("#connectServerButton")?.disabled && document.querySelector("#statusText")?.textContent === "已连接");
    assert.equal(await page.evaluate(() => window.reconnectedMangaCard === document.querySelector(".channel-card.manga")), true, "library completion must not replace the refreshed independent route again");
    assert.equal(mangaRequests, initialMangaRequests + 1);

    mode = "offline";
    const quick = page.locator(".server-list [data-url]").first();
    await quick.evaluate((button) => { button.dataset.url = location.origin; });
    await quick.click();
    await page.waitForFunction(() => !document.querySelector("#connectServerButton")?.disabled && document.querySelector("#statusText")?.textContent.includes("继续显示本地缓存"));
    assert.equal(libraryRequests, initialLibraryRequests + 2, "selecting the current quick address must reconnect as well");
    assert.equal(await page.locator(".channel-card.manga").count(), 1, "failed reconnect must preserve usable cached content");

    await page.evaluate(async () => {
      const { clearCachedResponses } = await import("/android-client/js/cache.js");
      await clearCachedResponses(location.origin);
    });
    await quick.click();
    await page.waitForFunction(() => !document.querySelector("#connectServerButton")?.disabled && document.querySelector("#statusText")?.textContent.includes("继续显示已加载内容"));
    await page.locator("#settingsCloseButton").click();
    await page.locator("#settingsOverlay").waitFor({ state: "hidden" });
    await page.locator(".bottom-nav [data-home-switcher]").click();
    await page.locator(".people-grid .index-person-card").first().waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await page.locator(".library-connection-state").count(), 0, "failed reconnect must not discard in-memory people when disk cache was cleared");
    await page.evaluate(() => document.querySelector("#profileSettingsButton").click());
    await connect.waitFor({ state: "visible" });

    mode = "malformed";
    await page.locator("#serverUrl").fill("http://wrong-service.local:29998");
    await connect.click();
    await page.waitForFunction(() => !document.querySelector("#connectServerButton")?.disabled && document.querySelector("#statusText")?.textContent.includes("未返回有效资料库"));
    assert.equal(await page.locator("#statusText").getAttribute("class"), "status-text error");
    const invalidCached = await page.evaluate(async () => {
      const { readCachedJson } = await import("/android-client/js/cache.js");
      return await readCachedJson("http://wrong-service.local:29998", "/api/library");
    });
    assert.equal(invalidCached, null, "an arbitrary 200 OK payload must not be cached or reported as a valid library");
    const requestsBeforeInvalidInput = libraryRequests;
    await page.locator("#serverUrl").fill("ftp://wrong-service.local:29998");
    await connect.click();
    assert.match(await page.locator("#statusText").textContent(), /地址格式不对/);
    assert.equal(await page.evaluate(() => localStorage.getItem("fanhao.serverUrl")), "http://wrong-service.local:29998", "invalid input must leave the configured address untouched");
    assert.equal(libraryRequests, requestsBeforeInvalidInput);
    mode = "online";
    const domainPreset = page.locator('.server-list [data-url="http://xc213618.ddns.me:29998"]');
    await domainPreset.click();
    await page.waitForFunction(() => !document.querySelector("#connectServerButton")?.disabled && document.querySelector("#statusText")?.textContent === "已连接");
    assert.equal(await page.locator("#serverUrl").inputValue(), "http://xc213618.ddns.me:29998", "the domain preset must fill the content-service input");
    assert.equal(await page.evaluate(() => localStorage.getItem("fanhao.serverUrl")), "http://xc213618.ddns.me:29998", "the domain preset must persist as the selected content service");
    assert.equal(libraryRequestOrigins.at(-1), "http://xc213618.ddns.me:29998", "selecting the domain preset must send content requests to that domain");
    assert.equal(await domainPreset.getAttribute("aria-pressed"), "true");
    assert.deepEqual(errors, [], "reconnection flow must not produce unhandled errors");
  } finally {
    releaseLibrary?.();
    await page.close();
  }
}

async function verifyAndroidPersonFirstLibraries(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 }, hasTouch: true, isMobile: true });
  const touchSession = await page.context().newCDPSession(page);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error?.message || String(error)));
  async function longPressChoice(button, choice) {
    const box = await button.boundingBox();
    assert(box, "the switcher must be visible before the touch gesture");
    await touchSession.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    try {
      await choice.waitFor({ state: "visible", timeout: 5000 });
    } finally {
      await touchSession.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await choice.click();
  }
  try {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
    });
    fixturePersonDetailRequests.length = 0;
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    const primaryNav = page.locator(".fanhao-primary-nav");
    await primaryNav.waitFor({ state: "visible", timeout: 10000 }).catch(() => {
      assert.fail(`Android person-first fixture did not boot: ${pageErrors.join(" | ")}`);
    });
    assert.deepEqual(await primaryNav.locator("button").allTextContents(), ["人物", "番号", "排行"], "FanHao must expose only person, number, and ranking browsing modes");
    assert.equal(await primaryNav.locator("button.active").textContent(), "人物", "FanHao must open on people instead of an undifferentiated work feed");
    await page.locator(".index-person-card", { hasText: "测试女优" }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await page.locator(".people-category-strip button", { hasText: "欧美" }).count(), 0, "the FanHao people page must not duplicate the independent western library");

    await page.locator(".index-person-card", { hasText: "测试女优" }).click();
    await page.locator(".person-detail-hero").waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await page.locator(".person-category-strip").count(), 0, "person details must not restore FanHao/western/FC2/anime partition chips");
    assert.equal(new URL(fixturePersonDetailRequests.at(-1), baseUrl).searchParams.get("scope"), "main", "FanHao person details must retain the main scope");
    await page.locator(".fanhao-detail-chrome-back").click();
    await page.locator(".index-person-card", { hasText: "测试女优" }).waitFor({ state: "visible", timeout: 5000 });

    const homeSwitcher = page.locator("button[data-home-switcher]");
    await homeSwitcher.click();
    assert.equal(await homeSwitcher.locator(".bottom-nav-label").textContent(), "番号", "ordinary home clicks must return to the current category without switching it");
    await page.locator(".index-person-card", { hasText: "测试女优" }).waitFor({ state: "visible", timeout: 5000 });
    await longPressChoice(homeSwitcher, page.locator('[data-home-mode-choice="western"]'));
    await page.locator("button[data-home-switcher] .bottom-nav-label", { hasText: "欧美" }).waitFor({ state: "visible", timeout: 5000 });
    assert.deepEqual(await primaryNav.locator("button").allTextContents(), ["人物", "作品"], "western must expose person-first browsing with an optional work view");
    assert.equal(await primaryNav.locator("button.active").textContent(), "人物", "western must open on people");
    await page.locator(".index-person-card", { hasText: "Western Star" }).waitFor({ state: "visible", timeout: 5000 });
    await page.locator(".index-person-card", { hasText: "Western Star" }).click();
    await page.locator(".person-detail-hero").waitFor({ state: "visible", timeout: 5000 });
    assert.equal(new URL(fixturePersonDetailRequests.at(-1), baseUrl).searchParams.get("scope"), "western", "western person details must retain the western scope");
    await page.locator(".fanhao-detail-chrome-back").click();
    await page.locator(".index-person-card", { hasText: "Western Star" }).waitFor({ state: "visible", timeout: 5000 });
    await page.waitForFunction(() => !document.body.classList.contains("fanhao-person-detail-view"), null, { timeout: 5000 });

    const readingSwitcher = page.locator("button[data-reading-switcher]");
    await readingSwitcher.waitFor({ state: "visible", timeout: 5000 });
    await readingSwitcher.click();
    await readingSwitcher.locator(".bottom-nav-label", { hasText: "小说" }).waitFor({ state: "visible", timeout: 5000 });
    await readingSwitcher.click();
    assert.equal(await readingSwitcher.locator(".bottom-nav-label").textContent(), "小说", "ordinary reading clicks must retain the selected reading category");
    await longPressChoice(readingSwitcher, page.locator('[data-reading-mode-choice="music"]'));
    await readingSwitcher.locator(".bottom-nav-label", { hasText: "音乐" }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await readingSwitcher.getAttribute("aria-current"), "page", "music must keep the shared reading destination selected");
    assert.deepEqual(pageErrors, [], "person-first category gestures must not produce script errors");
  } finally {
    await touchSession.detach();
    await page.close();
  }
}

async function verifyAndroidNativeActionCardRefresh(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  try {
    await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const [{ createShortVideoListView }, { createShortVideoNativeFeed }] = await Promise.all([
        import("/android-client/modules/short-videos/list/view.js?action-card-fixture=1"),
        import("/android-client/modules/short-videos/player/native-feed.js?action-card-fixture=1")
      ]);
      const { readCachedJson, writeCachedJson } = await import("/android-client/js/cache.js");
      const feedPath = "/api/short-videos?fixture=action-card";
      const root = document.getElementById("fixture");
      const listVideo = {
        id: "action-card-video",
        streamUrl: "/media/action-card-video.mp4",
        title: "列表作品",
        actions: { liked: false, collected: false },
        stats: { likes: 10, collects: 2 }
      };
      const duplicateVideo = {
        ...listVideo,
        title: "重复作品",
        actions: { ...listVideo.actions },
        stats: { ...listVideo.stats }
      };
      const listState = { data: { videos: [listVideo, duplicateVideo], hasMore: false } };
      const els = { viewContent: root };
      const listView = createShortVideoListView({
        bindReliableTap(element, handler) { element.addEventListener("click", handler); },
        createIcon(name) {
          const icon = document.createElement("span");
          icon.className = `short-video-mobile-icon short-video-mobile-icon-${name}`;
          return icon;
        },
        els,
        getActiveUrl: () => location.origin,
        listState,
        isAuthorFeedView: () => false,
        isAuthorIndexView: () => false,
        resetListLoadMoreObserver() {},
        openShortVideoFromList() {}
      });
      listView.renderListShell();
      const grid = root.querySelector(".short-video-mobile-grid");
      const calls = [];
      let nextResult = { serverBase: location.origin, snapshots: [] };
      window.Capacitor = { Plugins: { FanHaoPlayer: {
        async playShortFeed(payload) {
          calls.push(payload);
          return nextResult;
        }
      } } };
      const nativeFeed = createShortVideoNativeFeed({
        getActiveUrl: () => location.origin,
        listState,
        refreshVideoCards: listView.refreshVideoCards,
        shortVideoApiSource: () => "all",
        shortVideoToast() {}
      });
      window.androidNativeActionCardFixture = {
        seedCache: () => writeCachedJson(location.origin, feedPath, { cached: true }),
        async cachePresent() { return Boolean(await readCachedJson(location.origin, feedPath)); },
        async run(result) {
          nextResult = result;
          return nativeFeed.openNativeShortVideoFeed(listVideo);
        },
        async runBatch(cardCount, changeCount) {
          const videos = Array.from({ length: cardCount - 2 }, (_, index) => ({
            ...listVideo, id: `batch-${index}`, stats: { likes: 2 }, actions: { liked: false }
          }));
          listState.data.videos.push(...videos);
          listView.appendListVideos(videos);
          await this.run({ serverBase: location.origin, snapshots: [listVideo, ...videos.slice(0, changeCount - 1)]
            .map((video) => ({ videoId: video.id, likes: 11, liked: true })) });
          return root.querySelectorAll(".short-video-mobile-thumb-metric.is-liked").length;
        },
        metrics() {
          const read = (host) => {
            const metric = host.querySelector(".short-video-mobile-thumb-metric");
            return {
              count: metric?.textContent || "",
              liked: Boolean(metric?.classList.contains("is-liked"))
            };
          };
          return {
            calls: calls.map((payload) => JSON.parse(payload.videos).videos[0]),
            duplicate: read(grid.children[1]),
            list: read(grid.children[0])
          };
        }
      };
    });

    const fixture = "window.androidNativeActionCardFixture";
    await page.evaluate(`${fixture}.seedCache()`);
    assert.equal(await page.evaluate(`${fixture}.cachePresent()`), true);
    assert.equal(await page.evaluate(`${fixture}.run({ serverBase: location.origin, snapshots: [{ videoId: "action-card-video", liked: true, likes: 11 }] })`), true);
    let metrics = await page.evaluate(`${fixture}.metrics()`);
    for (const card of [metrics.list, metrics.duplicate]) {
      assert.equal(card.liked, true, "Native ACK must refresh both rendered copies of the same video to liked");
      assert.equal(card.count, "11", "Native ACK must refresh both rendered like counts");
    }
    assert.equal(await page.evaluate(`${fixture}.cachePresent()`), false, "acknowledged results must clear the real WebView feed cache");

    await page.evaluate(`${fixture}.run({ serverBase: location.origin, snapshots: [{ videoId: "action-card-video", liked: false, likes: 10 }] })`);
    metrics = await page.evaluate(`${fixture}.metrics()`);
    assert.equal(metrics.calls[1].actions.liked, true, "immediate reopen must serialize the first acknowledged liked state before accepting the next result");
    for (const card of [metrics.list, metrics.duplicate]) {
      assert.equal(card.liked, false, "a later Native ACK must refresh both cards back to unliked");
      assert.equal(card.count, "10");
    }

    await page.evaluate(`${fixture}.seedCache()`);
    const oversized = Array.from({ length: 513 }, (_, index) => ({ videoId: `oversized-${index}`, liked: true }));
    await page.evaluate(({ snapshots }) => window.androidNativeActionCardFixture.run({ serverBase: location.origin, snapshots }), { snapshots: oversized });
    await page.evaluate(`${fixture}.run({ serverBase: location.origin, snapshots: [{ videoId: "x".repeat(513), liked: true }] })`);
    await page.evaluate(`${fixture}.run({ serverBase: location.origin, snapshots: [{ videoId: "action-card-video", liked: "true" }] })`);
    await page.evaluate(`${fixture}.run({ serverBase: "", snapshots: [{ videoId: "action-card-video", liked: true, likes: 99 }] })`);
    metrics = await page.evaluate(`${fixture}.metrics()`);
    assert.equal(metrics.list.liked, false, "oversized, malformed, long-id, and invalid-base results must not patch rendered cards");
    assert.equal(metrics.list.count, "10");
    assert.equal(await page.evaluate(`${fixture}.cachePresent()`), true, "rejected result payloads must not invalidate persistent caches");

    assert.equal(await page.evaluate(`${fixture}.runBatch(600, 60)`), 61, "a batch must update both copies of the same video");
  } finally {
    await page.close();
  }
}

async function verifyAndroidRestartActionConvergence(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  try {
    await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const { CLIENT_VERSION } = await import("/android-client/js/config.js");
      const [{ createShortVideoViews }, cache, { createShortVideoApi }, { createShortVideoListController }] = await Promise.all([
        import("/android-client/modules/short-videos/index.js?restart-action-fixture=1"),
        import(`/android-client/js/cache.js?v=${CLIENT_VERSION}`),
        import("/android-client/modules/short-videos/api.js?restart-action-fixture=2"),
        import("/android-client/modules/short-videos/list/controller.js?restart-action-fixture=2")
      ]);
      await cache.clearCachedData();
      const host = document.getElementById("fixture");
      const active = { value: location.origin };
      const requests = [];
      const pending = [];
      const relatedPending = [];
      const nativePayloads = [];
      let relatedQuery = "";
      let networkMode = "immediate";
      const payloads = new Map();
      window.Capacitor = { Plugins: { FanHaoPlayer: {
        async playShortFeed(payload) {
          nativePayloads.push(JSON.parse(payload.videos).videos);
          return { serverBase: new URL(payload.baseUrl).origin, snapshots: [] };
        }
      } } };
      const nativeFetch = window.fetch.bind(window);
      const canonicalResponseUrl = (url) => {
        const normalized = new URL(url.href);
        normalized.searchParams.delete("refresh");
        return normalized;
      };
      const responseFor = (url) => {
        const canonicalUrl = canonicalResponseUrl(url);
        const payload = payloads.get(`${canonicalUrl.origin}${canonicalUrl.pathname}${canonicalUrl.search}`)
          || payloads.get(`${url.origin}${url.pathname}`);
        return new Response(JSON.stringify(payload || {}), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      };
      window.fetch = (input, options) => {
        const url = new URL(typeof input === "string" ? input : input.url, location.href);
        if (url.pathname === "/api/short-videos/authors" && url.searchParams.get("q") === relatedQuery) {
          return new Promise((resolve) => relatedPending.push(() => resolve(new Response(JSON.stringify({
            authors: [{ secUid: "related-author", name: "延迟相关作者", count: 1 }],
            hasMore: false,
            total: 1
          }), { status: 200, headers: { "content-type": "application/json" } }))));
        }
        if (url.pathname !== "/api/short-videos") return nativeFetch(input, options);
        requests.push(url.href);
        if (networkMode === "offline") return Promise.reject(new TypeError("fixture offline"));
        if (networkMode === "delay") {
          return new Promise((resolve) => pending.push(() => resolve(responseFor(url))));
        }
        return Promise.resolve(responseFor(url));
      };
      const pathFor = (query) => `/api/short-videos?${new URLSearchParams({
        q: query,
        source: "all",
        sort: "published",
        limit: "12",
        facets: "0",
        stats: "0",
        users: "0"
      })}`;
      const video = (id, liked, collected = liked) => ({
        id,
        title: `缓存收敛 ${id}`,
        mediaType: "video",
        streamUrl: `/media/short-video/${id}`,
        actions: { liked, collected },
        stats: { likes: liked ? 11 : 10, collects: collected ? 4 : 3 }
      });
      const feed = (item) => ({ videos: [item], total: 1, hasMore: false, source: "all" });
      const deps = () => ({
        els: {
          viewContent: host,
          viewKicker: document.createElement("div"),
          viewMeta: document.createElement("div"),
          viewTitle: document.createElement("div")
        },
        getActiveUrl: () => active.value,
        goBack() {},
        setActiveBottom() {},
        showView() {}
      });
      const renderSearch = (views, query, guard = null) => views.renderSearch({
        query,
        source: "all",
        sort: "published",
        tab: "all"
      }, guard);
      const cardState = () => {
        const card = host.querySelector(".short-video-mobile-card");
        const metric = host.querySelector(".short-video-mobile-thumb-metric");
        return {
          aria: card?.getAttribute("aria-label") || "",
          count: metric?.textContent || "",
          liked: Boolean(metric?.classList.contains("is-liked")),
          videoId: card?.closest("[data-video-id]")?.dataset.videoId || ""
        };
      };
      const waitFor = async (predicate, message) => {
        const deadline = Date.now() + 3000;
        while (!predicate()) {
          if (Date.now() >= deadline) throw new Error(message);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };

      const deferred = () => {
        let resolve;
        let reject;
        const promise = new Promise((promiseResolve, promiseReject) => {
          resolve = promiseResolve;
          reject = promiseReject;
        });
        return { promise, reject, resolve };
      };
      const createControllerState = () => ({
        allowLoadMore: false,
        author: "all",
        authorAccountStatus: "all",
        authorFilter: "all",
        authorSort: "followed",
        data: null,
        loading: false,
        loadingMore: false,
        query: "",
        searchAuthors: [],
        searchPage: false,
        searchTab: "all",
        sort: "published",
        source: "all",
        status: ""
      });
      const createControllerFixture = (api, state, observations = {}) => createShortVideoListController({
        api,
        appendListVideos(videos) {
          observations.appended = [...(observations.appended || []), ...videos.map((item) => item.id)];
        },
        getActiveUrl: () => active.value,
        listState: state,
        openNativeShortVideoFeed: async () => false,
        refreshVideoCards(videosById) {
          observations.refreshed = [...(observations.refreshed || []), ...videosById.keys()];
        },
        renderListShell() {
          observations.renders = Number(observations.renders || 0) + 1;
        },
        setListLoadingMore() {},
        setListRefreshing() {},
        shortVideoToast() {},
        showView() {}
      });
      const controllerFeed = (videos, overrides = {}) => ({
        authors: [],
        hasMore: false,
        limit: 12,
        offset: 0,
        source: "all",
        sort: "published",
        total: videos.length,
        videos,
        ...overrides
      });

      const appendFresh = deferred();
      const appendPage = deferred();
      const appendState = createControllerState();
      const appendObservations = {};
      const appendController = createControllerFixture({
        async fetchCached(_base, requestPath, options) {
          const offset = new URL(requestPath, location.href).searchParams.get("offset");
          if (offset !== "2" || !options.requireAuthoritative) throw new Error(`unexpected append fixture path: ${requestPath}`);
          appendObservations.dispatches = (appendObservations.dispatches || 0) + 1;
          return appendPage.promise;
        },
        async fetchCachedRevalidated() {
          return {
            data: controllerFeed([
              video("append-a", false, false),
              video("append-b", false, false)
            ], { hasMore: true, total: 3 }),
            revalidation: appendFresh.promise
          };
        }
      }, appendState, appendObservations);
      await appendController.loadList();
      const appendRenderBeforeFresh = appendObservations.renders;
      const appendRequest = appendController.loadList(null, { append: true });
      if (appendObservations.dispatches) throw new Error("cached prefix dispatched an append before confirmation");
      appendFresh.resolve(controllerFeed([
        video("append-b", false, false),
        video("append-a", true, true)
      ], { hasMore: true, total: 3 }));
      appendPage.resolve(controllerFeed([video("append-c", false, false)], {
        hasMore: false,
        offset: 2,
        total: 3
      }));
      await appendRequest;
      await waitFor(
        () => appendState.data?.videos?.find((item) => item.id === "append-a")?.actions?.liked,
        "first-page confirmation did not apply the authoritative prefix"
      );
      const appendConvergence = {
        dispatches: appendObservations.dispatches,
        freshRendered: appendObservations.renders > appendRenderBeforeFresh,
        hasMore: appendState.data?.hasMore,
        ids: (appendState.data?.videos || []).map((item) => item.id),
        liked: appendState.data?.videos?.find((item) => item.id === "append-a")?.actions?.liked,
        loadingMore: appendState.loadingMore,
        status: appendState.status,
        total: appendState.data?.total
      };

      const envelopeFresh = deferred();
      const envelopeState = createControllerState();
      const envelopeObservations = {};
      const envelopeController = createControllerFixture({
        async fetchCached() {
          throw new Error("envelope fixture must not append");
        },
        async fetchCachedRevalidated() {
          return {
            data: controllerFeed([video("envelope-a", false, false)], { hasMore: false, total: 1 }),
            revalidation: envelopeFresh.promise
          };
        }
      }, envelopeState, envelopeObservations);
      await envelopeController.loadList();
      const envelopeRenderBeforeFresh = envelopeObservations.renders;
      envelopeFresh.resolve(controllerFeed([video("envelope-a", false, false)], { hasMore: true, total: 2 }));
      await waitFor(() => envelopeState.data?.total === 2, "fresh pagination envelope did not replace the cached list state");
      const envelopeConvergence = {
        freshRendered: envelopeObservations.renders > envelopeRenderBeforeFresh,
        hasMore: envelopeState.data?.hasMore,
        total: envelopeState.data?.total
      };

      const staleFresh = deferred();
      const staleState = createControllerState();
      const staleObservations = {};
      const staleController = createControllerFixture({
        async fetchCachedRevalidated() {
          return {
            data: controllerFeed([video("stale-guard", false, false)]),
            revalidation: staleFresh.promise
          };
        }
      }, staleState, staleObservations);
      const staleUnhandled = [];
      const onStaleUnhandled = (event) => {
        staleUnhandled.push(String(event.reason?.message || event.reason || "unknown"));
        event.preventDefault();
      };
      window.addEventListener("unhandledrejection", onStaleUnhandled);
      await staleController.loadList(() => false);
      staleFresh.reject(new Error("stale guard fixture rejection"));
      await new Promise((resolve) => setTimeout(resolve, 30));
      window.removeEventListener("unhandledrejection", onStaleUnhandled);

      const observeTransaction = async (eventName, error = null) => {
        const transaction = new EventTarget();
        Object.defineProperty(transaction, "error", { get: () => error });
        const outcome = cache.transactionToPromise(transaction).then(
          () => ({ resolved: true }),
          (reason) => ({ name: String(reason?.name || "Error"), resolved: false })
        );
        transaction.dispatchEvent(new Event(eventName));
        return outcome;
      };
      const transactionCompletion = await observeTransaction("complete");
      const transactionAbort = await observeTransaction("abort", new DOMException("fixture abort", "AbortError"));
      const transactionError = await observeTransaction("error", new DOMException("fixture error", "UnknownError"));

      const cancelledWritePath = pathFor("cancelled-cache-write");
      await cache.writeCachedJson(active.value, cancelledWritePath, feed(video("confirmed-cache", true, true)));
      const cancelledWrite = new AbortController();
      const put = IDBObjectStore.prototype.put;
      let putStarted = false;
      IDBObjectStore.prototype.put = function (entry, ...args) {
        const request = put.call(this, entry, ...args);
        if (entry.path === cancelledWritePath && entry.payload.videos?.[0]?.id === "retired-cache") {
          putStarted = true;
          cancelledWrite.abort();
        }
        return request;
      };
      let cancelledWriteRejected;
      try {
        cancelledWriteRejected = await cache.writeCachedJson(active.value, cancelledWritePath,
          feed(video("retired-cache", false, false)), { signal: cancelledWrite.signal }).then(() => false, () => true);
      } finally {
        IDBObjectStore.prototype.put = put;
      }
      const retainedWrite = await cache.readCachedJson(active.value, cancelledWritePath);

      const quotaQuery = "quota-write";
      const quotaPath = pathFor(quotaQuery);
      payloads.set(`${active.value}${quotaPath}`, feed(video("quota-video", true, true)));
      networkMode = "immediate";
      const quotaApi = createShortVideoApi({ getActiveUrl: () => active.value });
      IDBObjectStore.prototype.put = function (entry, ...args) {
        if (entry.path === quotaPath) throw new DOMException("fixture quota", "QuotaExceededError");
        return put.call(this, entry, ...args);
      };
      const quotaResult = await quotaApi.fetchCachedRevalidated(active.value, quotaPath, { timeoutMs: 16000 })
        .finally(() => { IDBObjectStore.prototype.put = put; });
      const quotaNetworkData = {
        fromCache: quotaResult.fromCache,
        liked: quotaResult.data?.videos?.[0]?.actions?.liked
      };

      const restartQuery = "restart-action";
      const restartPath = pathFor(restartQuery);
      const cachedRestart = feed(video("restart-video", false, false));
      const freshRestart = feed(video("restart-video", true, true));
      relatedQuery = restartQuery;
      await cache.writeCachedJson(active.value, restartPath, cachedRestart);
      payloads.set(`${active.value}${restartPath}`, freshRestart);
      networkMode = "delay";
      const restartedViews = createShortVideoViews(deps());
      await Promise.all([renderSearch(restartedViews, restartQuery), renderSearch(restartedViews, restartQuery)]);
      const cachedCard = host.querySelector("[data-video-id='restart-video']");
      const cachedState = cardState();
      const restartRequests = requests.filter((value) => new URL(value).searchParams.get("q") === restartQuery);
      if (restartRequests.length !== 1) throw new Error(`restart revalidation was not deduplicated: ${restartRequests.length}`);
      const exact = new URL(restartRequests[0]);
      if (exact.pathname !== "/api/short-videos" || exact.searchParams.get("source") !== "all"
        || exact.searchParams.get("sort") !== "published" || exact.searchParams.get("facets") !== "0"
        || exact.searchParams.get("stats") !== "0") throw new Error(`unexpected exact search path: ${exact.href}`);
      pending.splice(0).forEach((release) => release());
      await waitFor(() => cardState().liked, "fresh restart action state did not reach the mounted card");
      const freshState = cardState();
      const canonicalRestartCache = await cache.readCachedJson(active.value, restartPath);
      const transportRestartCache = await cache.readCachedJson(active.value, `${restartPath}&refresh=1`);
      const targetedStable = cachedCard === host.querySelector("[data-video-id='restart-video']");
      host.querySelector("[data-video-id='restart-video'] .short-video-mobile-card").click();
      await waitFor(() => nativePayloads.length === 1, "fresh restart model was not available to the Native bridge");
      const freshModelActions = nativePayloads[0][0].actions;
      relatedPending.splice(0).forEach((release) => release());
      await waitFor(() => Boolean(host.querySelector(".short-video-search-author-item")), "delayed related authors did not render");
      const afterRelatedAuthorsState = cardState();
      relatedQuery = "";

      const offlineQuery = "offline-retry";
      const offlinePath = pathFor(offlineQuery);
      await cache.writeCachedJson(active.value, offlinePath, feed(video("offline-video", false, false)));
      payloads.set(`${active.value}${offlinePath}`, feed(video("offline-video", true, true)));
      networkMode = "offline";
      const offlineViews = createShortVideoViews(deps());
      await renderSearch(offlineViews, offlineQuery);
      const offlineCachedState = cardState();
      await new Promise((resolve) => setTimeout(resolve, 20));
      networkMode = "immediate";
      await renderSearch(offlineViews, offlineQuery);
      await waitFor(() => cardState().liked, "offline cached page did not converge after retry");
      const offlineRetriedState = cardState();

      const otherOrigin = "http://second.invalid:39999";
      const originQuery = "origin-race";
      const originPath = pathFor(originQuery);
      await cache.writeCachedJson(location.origin, originPath, feed(video("origin-a", false, false)));
      await cache.writeCachedJson(otherOrigin, originPath, feed(video("origin-b", false, false)));
      payloads.set(`${location.origin}${originPath}`, feed(video("origin-a", true, true)));
      payloads.set(`${otherOrigin}${originPath}`, feed(video("origin-b", false, false)));
      networkMode = "delay";
      active.value = location.origin;
      const originViews = createShortVideoViews(deps());
      await renderSearch(originViews, originQuery);
      active.value = otherOrigin;
      networkMode = "immediate";
      await renderSearch(originViews, originQuery);
      pending.splice(0).forEach((release) => release());
      await new Promise((resolve) => setTimeout(resolve, 50));
      const originState = cardState();

      active.value = location.origin;
      const lateQuery = "late-write";
      const latePath = pathFor(lateQuery);
      await cache.writeCachedJson(active.value, latePath, feed(video("late-video", false, false)));
      payloads.set(`${active.value}${latePath}`, feed(video("late-video", false, false)));
      networkMode = "delay";
      const directApi = createShortVideoApi({ getActiveUrl: () => active.value });
      const late = await directApi.fetchCachedRevalidated(active.value, latePath, { timeoutMs: 16000 });
      await cache.clearCachedJsonByPrefix(active.value, "/api/short-videos");
      const emptyAfterClear = await cache.readCachedJson(active.value, latePath);
      pending.splice(0).forEach((release) => release());
      await late.revalidation.catch(() => null);
      await new Promise((resolve) => setTimeout(resolve, 30));
      const emptyAfterLateWrite = await cache.readCachedJson(active.value, latePath);
      payloads.set(`${active.value}${latePath}`, feed(video("late-video", true, true)));
      networkMode = "immediate";
      const afterFence = await directApi.fetchCachedRevalidated(active.value, latePath, { timeoutMs: 16000 });

      window.androidRestartActionFixture = {
        appendConvergence,
        cachedState,
        afterRelatedAuthorsState,
        envelopeConvergence,
        emptyAfterClear: emptyAfterClear === null,
        emptyAfterLateWrite: emptyAfterLateWrite === null,
        exactSearch: exact.pathname + exact.search,
        canonicalRestartCacheActions: canonicalRestartCache?.payload?.videos?.[0]?.actions || null,
        cancelledCacheWrite: { putStarted, rejected: cancelledWriteRejected, retainedId: retainedWrite?.payload?.videos?.[0]?.id },
        transportRestartCacheMissing: transportRestartCache === null,
        freshState,
        freshModelActions,
        freshWriteAfterFence: Boolean(afterFence.data?.videos?.[0]?.actions?.liked),
        offlineCachedState,
        offlineRetriedState,
        originState,
        quotaNetworkData,
        requestCount: requests.length,
        staleUnhandled,
        transactionAbort,
        transactionCompletion,
        transactionError,
        targetedStable
      };
    });
    const metrics = await page.evaluate(() => window.androidRestartActionFixture);
    assert.equal(metrics.cachedState.liked, false, "process-restart-like list creation must render its persisted cached action state immediately");
    assert.equal(metrics.cachedState.videoId, "restart-video");
    assert.equal(metrics.freshState.liked, true, "successful server revalidation must update the current list model and DOM in bounded time");
    assert.deepEqual(metrics.freshModelActions, { collected: true, liked: true }, "restart convergence must update both authoritative action fields in the model passed to Native");
    assert.match(metrics.freshState.aria, /已点赞，11 个赞/u);
    assert.equal(metrics.targetedStable, true, "action-only convergence must retain the mounted card instead of rebuilding the list");
    assert.equal(metrics.afterRelatedAuthorsState.liked, true, "a delayed related-author response must render from the current fresh video state instead of restoring the stale cached video object");
    assert.match(metrics.exactSearch, /^\/api\/short-videos\?q=restart-action&source=all&sort=published&limit=12&facets=0&stats=0&users=0&refresh=1$/u,
      "restart convergence transport must force-refresh the exact active search endpoint");
    assert.deepEqual(metrics.canonicalRestartCacheActions, { collected: true, liked: true },
      "authoritative transport data must still be stored under the canonical exact-list key");
    assert.equal(metrics.transportRestartCacheMissing, true,
      "the transport-only refresh=1 URL must never become a second IndexedDB key");
    assert.equal(metrics.offlineCachedState.liked, false, "offline restart must retain the persisted list");
    assert.equal(metrics.offlineRetriedState.liked, true, "an offline cached restart must retry and converge when the server returns");
    assert.deepEqual(metrics.originState, {
      aria: "缓存收敛 origin-b，未点赞，10 个赞",
      count: "10",
      liked: false,
      videoId: "origin-b"
    }, "a delayed response from the previous server origin must not update the current model or DOM");
    assert.equal(metrics.emptyAfterClear, true, "cache invalidation must remove the matching persisted response before returning");
    assert.equal(metrics.emptyAfterLateWrite, true, "a pre-invalidation refresh/touch must not resurrect its response after clear completes");
    assert.equal(metrics.freshWriteAfterFence, true, "a post-invalidation request must use a new generation instead of deduplicating onto the rejected old refresh");
    assert.deepEqual(metrics.appendConvergence, {
      dispatches: 1,
      freshRendered: true,
      hasMore: false,
      ids: ["append-b", "append-a", "append-c"],
      liked: true,
      loadingMore: false,
      status: "",
      total: 3
    }, "a staged append must run once against the confirmed order and settle the pagination envelope");
    assert.deepEqual(metrics.envelopeConvergence, {
      freshRendered: true,
      hasMore: true,
      total: 2
    }, "fresh pagination fields must replace the cached envelope and trigger a full render even when IDs are unchanged");
    assert.deepEqual(metrics.quotaNetworkData, {
      fromCache: false,
      liked: true
    }, "best-effort IndexedDB write failures must not reject successful server data");
    assert.deepEqual(metrics.staleUnhandled, [], "stale render guards must still install a rejection handler on live revalidation");
    assert.deepEqual(metrics.transactionCompletion, { resolved: true }, "cache transactions must resolve only from their completion event");
    assert.deepEqual(metrics.transactionAbort, { name: "AbortError", resolved: false }, "cache transaction aborts must reject with their transaction error");
    assert.deepEqual(metrics.transactionError, { name: "UnknownError", resolved: false }, "cache transaction errors must reject with their transaction error");
    assert.deepEqual(metrics.cancelledCacheWrite, { putStarted: true, rejected: true, retainedId: "confirmed-cache" },
      "a caller cancelled after queuing an IndexedDB write must leave the previous response intact");
  } finally {
    await page.close();
  }
}

async function verifyAndroidColdRestartBootstrapConvergence(browser) {
  const context = await browser.newContext({ viewport: { width: 412, height: 820 } });
  const query = "cold-restart-action";
  const videoId = "cold-restart-video";
  const expectedPath = `/api/short-videos?${new URLSearchParams({
    q: query,
    source: "all",
    sort: "published",
    limit: "12",
    facets: "0",
    stats: "0",
    users: "0"
  })}`;
  const authoritativePath = `${expectedPath}&refresh=1`;
  const transportRequests = [];
  let serverActions = { liked: false, collected: false };
  const staleActions = { liked: false, collected: false };
  let releaseColdRequestResolve;
  const releaseColdRequest = new Promise((resolve) => { releaseColdRequestResolve = resolve; });
  let holdColdRequest = false;
  let refreshMode = "fresh";
  const feed = (actions = serverActions, envelope = {}) => ({
    videos: [{
      id: videoId,
      title: "冷启动缓存收敛",
      mediaType: "video",
      streamUrl: `/media/short-video/${videoId}`,
      actions: { ...actions },
      stats: {
        likes: actions.liked ? 11 : 10,
        collects: actions.collected ? 4 : 3
      }
    }],
    total: 1,
    hasMore: false,
    limit: 12,
    offset: 0,
    source: "all",
    sort: "published",
    ...envelope
  });

  await context.route((url) => url.pathname === "/api/short-videos" && url.searchParams.get("q") === query, async (route) => {
    const requestUrl = new URL(route.request().url());
    transportRequests.push(`${requestUrl.pathname}${requestUrl.search}`);
    if (holdColdRequest) await releaseColdRequest;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "cache-control": "no-store" },
      body: JSON.stringify(requestUrl.searchParams.get("refresh") === "1"
        ? refreshMode === "fresh"
          ? feed(serverActions)
          : feed(staleActions, refreshMode === "offline"
            ? { cached: true, stale: true, offline: true, cacheState: "offline" }
            : { cached: true, stale: true, cacheState: "stale-refreshing" })
        : feed(staleActions, { cached: true, stale: true, cacheState: "stale-refreshing" }))
    });
  });
  await context.addInitScript(({ initialQuery }) => {
    localStorage.setItem("fanhao.serverUrl", location.origin);
    localStorage.setItem("fanhao.android.lastView", JSON.stringify({
      view: "shortVideoSearch",
      params: { query: initialQuery, source: "all", sort: "published", tab: "all" },
      updatedAt: new Date().toISOString()
    }));
    globalThis.__coldRestartNativePayloads = [];
    globalThis.Capacitor = { Plugins: { FanHaoPlayer: {
      async playShortFeed(payload) {
        globalThis.__coldRestartNativePayloads.push(JSON.parse(payload.videos));
        return { serverBase: new URL(payload.baseUrl).origin, snapshots: [] };
      }
    } } };
    globalThis.__coldRestartUnhandled = [];
    window.addEventListener("unhandledrejection", (event) => {
      globalThis.__coldRestartUnhandled.push(String(event.reason?.message || event.reason || "unknown"));
    });
    globalThis.__coldRestartSamples = [];
    const sample = () => {
      const card = document.querySelector("[data-video-id='cold-restart-video'] .short-video-mobile-card");
      const like = document.querySelector("[data-video-id='cold-restart-video'] .short-video-mobile-thumb-metric");
      if (!card || !like) return;
      const value = {
        aria: card.getAttribute("aria-label") || "",
        liked: like.classList.contains("is-liked"),
        text: like.textContent || ""
      };
      const previous = globalThis.__coldRestartSamples.at(-1);
      if (!previous || JSON.stringify(previous) !== JSON.stringify(value)) globalThis.__coldRestartSamples.push(value);
    };
    window.addEventListener("DOMContentLoaded", () => {
      new MutationObserver(sample).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["aria-label", "class"],
        childList: true,
        subtree: true
      });
      sample();
    }, { once: true });
  }, { initialQuery: query });

  const firstPage = await context.newPage();
  const firstErrors = [];
  firstPage.on("pageerror", (error) => firstErrors.push(error?.message || String(error)));
  try {
    await firstPage.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    const firstCard = firstPage.locator(`[data-video-id='${videoId}']`);
    await firstCard.waitFor({ state: "visible", timeout: 10000 }).catch(async () => {
      assert.fail(`initial Android bootstrap did not render the cache seed: ${firstErrors.join(" | ")} / ${await firstPage.locator("#statusText").textContent()}`);
    });
    assert.equal(await firstPage.locator(`[data-video-id='${videoId}'] .short-video-mobile-thumb-metric`).evaluate((node) => node.classList.contains("is-liked")), false);
    await waitFor(
      () => firstPage.evaluate(async ({ requestPath }) => {
        const { CLIENT_VERSION } = await import("/android-client/js/config.js");
        const cache = await import(`/android-client/js/cache.js?v=${CLIENT_VERSION}`);
        const entry = await cache.readCachedJson(location.origin, requestPath);
        return entry?.payload?.videos?.[0]?.actions?.liked;
      }, { requestPath: expectedPath }),
      (liked) => liked === false,
      5000
    );
  } finally {
    await firstPage.close();
  }

  // The authoritative mutation occurs only after the first renderer is gone,
  // matching a Native PUT followed by force-stop before Activity result delivery.
  serverActions = { liked: true, collected: true };
  holdColdRequest = true;
  const coldPage = await context.newPage();
  const coldErrors = [];
  coldPage.on("pageerror", (error) => coldErrors.push(error?.message || String(error)));
  try {
    const revalidationStarted = coldPage.waitForRequest((request) => {
      const url = new URL(request.url());
      return request.method() === "GET" && `${url.pathname}${url.search}` === authoritativePath;
    }, { timeout: 10000 });
    await Promise.all([
      revalidationStarted,
      coldPage.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" })
    ]);
    const coldCard = coldPage.locator(`[data-video-id='${videoId}']`);
    await coldCard.waitFor({ state: "visible", timeout: 10000 }).catch(async () => {
      assert.fail(`cold Android bootstrap did not render persisted data before revalidation: ${coldErrors.join(" | ")} / ${await coldPage.locator("#statusText").textContent()}`);
    });
    await coldCard.evaluate((node) => { node.dataset.coldRestartMount = "persisted"; });
    assert.equal(await coldPage.locator(`[data-video-id='${videoId}'] .short-video-mobile-thumb-metric`).evaluate((node) => node.classList.contains("is-liked")), false,
      "cold bootstrap must expose the persisted pre-Native action while its authoritative GET is pending");
    releaseColdRequestResolve();
    await coldPage.waitForFunction((id) => document.querySelector(`[data-video-id='${id}'] .short-video-mobile-thumb-metric`)?.classList.contains("is-liked"), videoId, { timeout: 5000 });
    const targetedStable = await coldCard.evaluate((node) => node.dataset.coldRestartMount === "persisted");
    await coldPage.locator(`[data-video-id='${videoId}'] .short-video-mobile-card`).click();
    await coldPage.waitForFunction(() => globalThis.__coldRestartNativePayloads.length > 0, null, { timeout: 5000 });
    const observed = await coldPage.evaluate(async ({ requestPath }) => {
      const { CLIENT_VERSION } = await import("/android-client/js/config.js");
      const cache = await import(`/android-client/js/cache.js?v=${CLIENT_VERSION}`);
      const entry = await cache.readCachedJson(location.origin, requestPath);
      const transportEntry = await cache.readCachedJson(location.origin, `${requestPath}&refresh=1`);
      return {
        cacheActions: entry?.payload?.videos?.[0]?.actions || null,
        nativeActions: globalThis.__coldRestartNativePayloads.at(-1)?.videos?.[0]?.actions || null,
        samples: globalThis.__coldRestartSamples,
        transportCacheMissing: transportEntry === null
      };
    }, { requestPath: expectedPath });
    assert.deepEqual(observed.cacheActions, { liked: true, collected: true }, "cold authoritative GET must replace the persisted action cache");
    assert.deepEqual(observed.nativeActions, { liked: true, collected: true }, "the actual bootstrap list model passed to Native must contain authoritative actions");
    assert(observed.samples.some((sample) => sample.liked === false), "cold bootstrap observability must capture the persisted false state");
    assert(observed.samples.some((sample) => sample.liked === true), "cold bootstrap observability must capture the authoritative apply");
    assert.equal(observed.transportCacheMissing, true, "cold authoritative data must not be persisted under its refresh=1 transport URL");
    assert.equal(targetedStable, true, "action-only cold convergence must patch the mounted card instead of rebuilding it");
    const authoritativeRequests = transportRequests.filter((requestPath) => requestPath === authoritativePath);
    assert.equal(authoritativeRequests.length, 2, "warm seed plus cold double-render must issue one authoritative exact-list GET per process");
    assert.equal(transportRequests.some((requestPath) => requestPath === expectedPath), false, "Android revalidation transport must bypass stale list cache with refresh=1");
    assert.deepEqual(coldErrors, [], "real Android bootstrap convergence must not raise page errors");

    // A server that can only return a stale/offline envelope is not authority.
    // Reboot the same real app route for both envelope variants and prove they
    // preserve the canonical model without leaking a background rejection.
    await coldPage.close();
    holdColdRequest = false;
    serverActions = { liked: true, collected: true };
    for (const rejectedMode of ["stale", "offline"]) {
      refreshMode = rejectedMode;
      const stalePage = await context.newPage();
      const staleErrors = [];
      stalePage.on("pageerror", (error) => staleErrors.push(error?.message || String(error)));
      try {
        await stalePage.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
        const staleCard = stalePage.locator(`[data-video-id='${videoId}']`);
        await staleCard.waitFor({ state: "visible", timeout: 10000 });
        const retry = stalePage.locator("button.short-video-mobile-load-more").filter({ hasText: "点击重试" });
        await retry.waitFor({ state: "visible", timeout: 5000 });
        assert.equal(await stalePage.locator(`[data-video-id='${videoId}'] .short-video-mobile-thumb-metric`).evaluate((node) => node.classList.contains("is-liked")), true,
          `${rejectedMode} authoritative retries must retain the last canonical true state instead of applying their stale false envelope`);
        await stalePage.locator(`[data-video-id='${videoId}'] .short-video-mobile-card`).click();
        await stalePage.waitForFunction(() => globalThis.__coldRestartNativePayloads.length > 0, null, { timeout: 5000 });
        const retained = await stalePage.evaluate(async ({ requestPath }) => {
          const { CLIENT_VERSION } = await import("/android-client/js/config.js");
          const cache = await import(`/android-client/js/cache.js?v=${CLIENT_VERSION}`);
          const entry = await cache.readCachedJson(location.origin, requestPath);
          const transportEntry = await cache.readCachedJson(location.origin, `${requestPath}&refresh=1`);
          return {
            cacheActions: entry?.payload?.videos?.[0]?.actions || null,
            nativeActions: globalThis.__coldRestartNativePayloads.at(-1)?.videos?.[0]?.actions || null,
            transportCacheMissing: transportEntry === null,
            unhandled: globalThis.__coldRestartUnhandled
          };
        }, { requestPath: expectedPath });
        assert.deepEqual(retained.cacheActions, { liked: true, collected: true }, `${rejectedMode} envelopes must not overwrite the canonical IndexedDB key`);
        assert.deepEqual(retained.nativeActions, { liked: true, collected: true }, `${rejectedMode} envelopes must not overwrite the model passed to Native`);
        assert.equal(retained.transportCacheMissing, true, `${rejectedMode} envelopes must not create a refresh=1 IndexedDB key`);
        assert.deepEqual(staleErrors, [], `${rejectedMode} retries must not raise page errors`);
        assert.deepEqual(retained.unhandled, [], `${rejectedMode} retries must keep their background rejection handled`);
      } finally {
        await stalePage.close();
      }
    }

    // Without any local response, the explicit server stale/offline payload is
    // still useful for temporary offline rendering. It must remain
    // non-authoritative: neither canonical nor transport cache keys may exist.
    const cacheClearingPage = await context.newPage();
    await cacheClearingPage.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    await cacheClearingPage.evaluate(async () => {
      const { CLIENT_VERSION } = await import("/android-client/js/config.js");
      const cache = await import(`/android-client/js/cache.js?v=${CLIENT_VERSION}`);
      await cache.clearCachedData();
    });
    await cacheClearingPage.close();
    refreshMode = "offline";
    const noLocalPage = await context.newPage();
    const noLocalErrors = [];
    noLocalPage.on("pageerror", (error) => noLocalErrors.push(error?.message || String(error)));
    try {
      await noLocalPage.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
      const noLocalCard = noLocalPage.locator(`[data-video-id='${videoId}']`);
      await noLocalCard.waitFor({ state: "visible", timeout: 10000 });
      assert.equal(await noLocalPage.locator(`[data-video-id='${videoId}'] .short-video-mobile-thumb-metric`).evaluate((node) => node.classList.contains("is-liked")), false,
        "no-local offline bootstrap may render the explicit non-authoritative server fallback instead of a blank screen");
      await noLocalPage.locator(`[data-video-id='${videoId}'] .short-video-mobile-card`).click();
      await noLocalPage.waitForFunction(() => globalThis.__coldRestartNativePayloads.length > 0, null, { timeout: 5000 });
      const noLocal = await noLocalPage.evaluate(async ({ requestPath }) => {
        const { CLIENT_VERSION } = await import("/android-client/js/config.js");
        const cache = await import(`/android-client/js/cache.js?v=${CLIENT_VERSION}`);
        return {
          canonical: await cache.readCachedJson(location.origin, requestPath),
          nativeActions: globalThis.__coldRestartNativePayloads.at(-1)?.videos?.[0]?.actions || null,
          transport: await cache.readCachedJson(location.origin, `${requestPath}&refresh=1`),
          unhandled: globalThis.__coldRestartUnhandled
        };
      }, { requestPath: expectedPath });
      assert.equal(noLocal.canonical, null, "a no-local offline fallback must not become the canonical IndexedDB response");
      assert.equal(noLocal.transport, null, "a no-local offline fallback must not create a refresh=1 IndexedDB response");
      assert.deepEqual(noLocal.nativeActions, { liked: false, collected: false }, "Native may receive the same temporary non-authoritative fallback shown by Web");
      assert.deepEqual(noLocalErrors, [], "no-local offline fallback must not raise page errors");
      assert.deepEqual(noLocal.unhandled, [], "no-local offline fallback must not leak an unhandled rejection");
    } finally {
      await noLocalPage.close();
    }

    refreshMode = "fresh";
    const recoveredPage = await context.newPage();
    try {
      await recoveredPage.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
      await recoveredPage.locator(`[data-video-id='${videoId}']`).waitFor({ state: "visible", timeout: 10000 });
      await recoveredPage.waitForFunction((id) => document.querySelector(`[data-video-id='${id}'] .short-video-mobile-thumb-metric`)?.classList.contains("is-liked"), videoId, { timeout: 5000 });
      const recovered = await recoveredPage.evaluate(async ({ requestPath }) => {
        const { CLIENT_VERSION } = await import("/android-client/js/config.js");
        const cache = await import(`/android-client/js/cache.js?v=${CLIENT_VERSION}`);
        const canonical = await cache.readCachedJson(location.origin, requestPath);
        const transport = await cache.readCachedJson(location.origin, `${requestPath}&refresh=1`);
        return {
          canonicalActions: canonical?.payload?.videos?.[0]?.actions || null,
          transport
        };
      }, { requestPath: expectedPath });
      assert.deepEqual(recovered.canonicalActions, { liked: true, collected: true }, "the next connected cold bootstrap must converge and persist authority");
      assert.equal(recovered.transport, null, "connected recovery must still preserve the single canonical IndexedDB key");
    } finally {
      await recoveredPage.close();
    }
  } finally {
    releaseColdRequestResolve?.();
    if (!coldPage.isClosed()) await coldPage.close();
    await context.close();
  }
}

async function stopServer(server) {
  if (!server.listening) return;
  await new Promise((resolve) => server.close(resolve));
}

async function waitForHealth(base) {
  let lastError = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
      lastError = new Error(`health returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await delay(250);
  }
  throw new Error(`isolated browser-test server did not become healthy: ${lastError?.message || "unknown error"}`);
}

async function verifyDirectAuthorDeepLink(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const authorRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/short-videos/authors?")) authorRequests.push(request.url());
  });
  try {
    await page.goto(`${baseUrl}/short-videos/authors/fixture-author-7`, { waitUntil: "domcontentloaded" });
    await page.locator(".short-video-author-page-back").waitFor({ state: "visible", timeout: 30000 });
    assert.equal(authorRequests.length, 0, "a direct author deep link must not have an author-index snapshot");
    await page.getByRole("button", { name: "返回主页", exact: true }).click();
    await page.waitForURL(`${baseUrl}/short-videos`);
    const liked = page.locator('.short-video-source-tab[data-source="liked"]');
    await liked.waitFor({ state: "visible", timeout: 30000 });
    assert.equal(await liked.getAttribute("aria-pressed"), "true");
    assert.equal(authorRequests.length, 0, "the return button loads the default feed without opening the author index");
  } finally {
    await page.close();
  }
}

async function verifyAndroidFavoriteFolders(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  try {
    await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const { createFavoriteFolderFeature } = await import("/android-client/modules/fanhao/features/works/favorite-folders.js?browser-fixture=1");
      let activeUrl = "http://fixture-a.local";
      let folders = [
        { id: "default", name: "默认收藏", count: 1 },
        { id: "planned", name: "待观看", count: 0 }
      ];
      let postAttempts = 0;
      let putAttempts = 0;
      let failNextMove = true;
      let pendingList = null;
      let slowCreateResolve = null;
      let selectedFolderId = "";
      const calls = [];
      const work = { id: "work-1", favorite: true, favoriteFolderId: "default", favoriteFolderName: "默认收藏" };
      const feature = createFavoriteFolderFeature({
        api: async (base, requestPath, options = {}) => {
          const method = String(options.method || "GET").toUpperCase();
          calls.push(`${base} ${method} ${requestPath}`);
          if (requestPath === "/api/favorite-folders" && method === "GET") {
            if (pendingList) return pendingList.promise;
            return { folders: base.includes("fixture-b") ? [{ id: "b", name: "服务器 B", count: 0 }] : folders.map((folder) => ({ ...folder })) };
          }
          if (requestPath === "/api/favorite-folders" && method === "POST") {
            const name = String(options.body?.name || "");
            if (name === "慢速收藏") {
              return new Promise((resolve) => {
                slowCreateResolve = () => {
                  const folder = { id: "slow-folder", name, count: 0 };
                  folders = [...folders.filter((item) => item.id !== folder.id), folder];
                  resolve({ folder: { ...folder }, folders: folders.map((item) => ({ ...item })) });
                };
              });
            }
            postAttempts += 1;
            if (postAttempts === 1) throw Object.assign(new Error("fixture busy"), { status: 503, retryable: true });
            let folder = folders.find((item) => item.name === name);
            if (!folder) {
              folder = { id: `folder-${folders.length}`, name, count: 0 };
              folders = [...folders, folder];
            }
            return { folder: { ...folder }, folders: folders.map((item) => ({ ...item })), user: { favoriteCount: 1 } };
          }
          if (requestPath === "/api/favorites/work-1/folder" && method === "PUT") {
            putAttempts += 1;
            if (failNextMove) {
              failNextMove = false;
              throw new Error("fixture move failed");
            }
            const target = folders.find((folder) => folder.id === options.body?.folderId);
            folders = folders.map((folder) => ({
              ...folder,
              count: folder.id === "default" ? 0 : folder.id === target.id ? 1 : folder.count
            }));
            return {
              favorite: { folderId: target.id, folderName: target.name },
              folders: folders.map((folder) => ({ ...folder })),
              user: { favoriteCount: 1 }
            };
          }
          throw new Error(`unexpected favorite folder fixture request: ${method} ${requestPath}`);
        },
        clearCachedJsonByPrefix: async () => {},
        getActiveUrl: () => activeUrl,
        getLibrary: () => ({ works: [work] }),
        pageDataService: { invalidate() {} }
      });
      feature.rememberFolders(folders);
      const strip = feature.createFolderStrip("default", {
        onSelect(folderId) { selectedFolderId = folderId; }
      });
      document.getElementById("fixture").append(strip);
      let moveChangeCount = 0;
      window.androidFavoriteFolderFixture = {
        calls: () => [...calls],
        featureFolders: () => feature.folders(),
        finishSlowCreate: () => slowCreateResolve?.(),
        metrics: () => ({ postAttempts, putAttempts, selectedFolderId, work: { ...work }, moveChangeCount }),
        openMove() {
          feature.openMovePicker(work, { onMoved: () => { moveChangeCount += 1; } });
        },
        async startStaleListRace() {
          const callsBefore = calls.filter((call) => call.endsWith("GET /api/favorite-folders")).length;
          let release;
          const oldFolders = folders.map((folder) => ({ ...folder }));
          pendingList = {
            promise: new Promise((resolve) => {
              release = () => {
                pendingList = null;
                resolve({ folders: oldFolders });
              };
            })
          };
          const stale = feature.loadFolders(true);
          await Promise.resolve();
          await feature.createFolder("竞态新夹");
          release();
          await stale;
          return {
            folders: feature.folders(),
            getCount: calls.filter((call) => call.endsWith("GET /api/favorite-folders")).length - callsBefore
          };
        },
        async switchServer() {
          activeUrl = "http://fixture-b.local";
          await feature.loadFolders(true);
          return feature.folders();
        }
      };
    });

    const strip = page.locator(".favorite-folder-strip");
    await strip.waitFor({ state: "visible", timeout: 5000 });
    await strip.locator(".favorite-folder-create").click();
    const createInput = page.locator(".favorite-folder-sheet input");
    await createInput.waitFor({ state: "visible", timeout: 5000 });
    await createInput.fill("旅行收藏");
    await page.locator(".favorite-folder-form button").click();
    await page.locator(".favorite-folder-overlay").waitFor({ state: "detached", timeout: 5000 });
    let metrics = await page.evaluate(() => window.androidFavoriteFolderFixture.metrics());
    assert.equal(metrics.postAttempts, 2, "Android favorite folder creation must retry one explicitly retryable 503 and then stop");
    assert.equal(metrics.selectedFolderId, "folder-2", "new Android favorite folders must become the selected works-filter folder");

    await page.evaluate(() => window.androidFavoriteFolderFixture.openMove());
    await page.locator(".favorite-folder-options button", { hasText: "待观看" }).click();
    await page.locator(".favorite-folder-status", { hasText: "fixture move failed" }).waitFor({ state: "visible", timeout: 5000 });
    metrics = await page.evaluate(() => window.androidFavoriteFolderFixture.metrics());
    assert.equal(metrics.work.favoriteFolderId, "default", "failed Android favorite moves must roll the work back to its original folder");
    const callbacksAfterFailure = metrics.moveChangeCount;
    await page.locator(".favorite-folder-options button", { hasText: "待观看" }).click();
    await page.locator(".favorite-folder-overlay").waitFor({ state: "detached", timeout: 5000 });
    metrics = await page.evaluate(() => window.androidFavoriteFolderFixture.metrics());
    assert.equal(metrics.work.favoriteFolderId, "planned", "successful Android favorite moves must reconcile the detail work state");
    assert.equal(metrics.moveChangeCount, callbacksAfterFailure + 1, "successful Android favorite moves must notify their UI exactly once");

    const staleListRace = await page.evaluate(() => window.androidFavoriteFolderFixture.startStaleListRace());
    assert(staleListRace.folders.some((folder) => folder.name === "竞态新夹"), "an older folder GET must not overwrite a newer Android create response");
    assert.equal(staleListRace.getCount, 2, "a mutation completed behind an initial Android folder GET must force one newer authoritative GET");
    const serverBFolders = await page.evaluate(() => window.androidFavoriteFolderFixture.switchServer());
    assert.deepEqual(serverBFolders.map((folder) => folder.id), ["b"], "Android favorite folder state must be partitioned by active server");

    await strip.locator(".favorite-folder-create").click();
    await createInput.fill("慢速收藏");
    await page.locator(".favorite-folder-form button").click();
    await page.waitForFunction(() => document.querySelector(".favorite-folder-sheet input")?.disabled === true, null, { timeout: 5000 });
    await page.keyboard.press("Escape");
    await page.locator(".favorite-folder-overlay").waitFor({ state: "detached", timeout: 5000 });
    await page.evaluate(() => window.androidFavoriteFolderFixture.finishSlowCreate());

    const mutationRace = await page.evaluate(async () => {
      const [{ createFavoriteFolderFeature }, { createWorkActions }] = await Promise.all([
        import("/android-client/modules/fanhao/features/works/favorite-folders.js?mutation-race=2"),
        import("/android-client/modules/fanhao/features/works/actions.js?mutation-race=2")
      ]);
      const deferred = () => {
        let resolve;
        let reject;
        const promise = new Promise((accept, decline) => {
          resolve = accept;
          reject = decline;
        });
        return { promise, reject, resolve };
      };
      const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
      const waitFor = async (predicate) => {
        for (let attempt = 0; attempt < 60; attempt += 1) {
          if (predicate()) return;
          await tick();
        }
        throw new Error("favorite mutation fixture timed out");
      };
      const defaultFolder = { id: "default", name: "默认收藏", count: 1 };
      const plannedFolder = { id: "planned", name: "待观看", count: 0 };
      const newFolder = { id: "new", name: "竞态新夹", count: 0 };

      const createReply = deferred();
      const toggleReply = deferred();
      const createFeature = createFavoriteFolderFeature({
        api: async (_base, requestPath, options = {}) => {
          if (requestPath === "/api/favorite-folders" && options.method === "POST") return createReply.promise;
          if (requestPath === "/api/favorite-folders") return { folders: [defaultFolder, plannedFolder, newFolder] };
          if (requestPath === "/api/favorites/create-work") return toggleReply.promise;
          throw new Error(`unexpected create race request: ${requestPath}`);
        },
        clearCachedJsonByPrefix: async () => {},
        getActiveUrl: () => "http://create-race.local",
        getLibrary: () => ({ works: [] }),
        pageDataService: { invalidate() {} }
      });
      createFeature.rememberFolders([defaultFolder, plannedFolder]);
      const createWork = { id: "create-work", favorite: false };
      const creating = createFeature.createFolder("竞态新夹");
      const toggling = createFeature.toggleFavorite(createWork);
      createReply.resolve({ folder: newFolder, folders: [defaultFolder, plannedFolder, newFolder] });
      await creating;
      toggleReply.resolve({ favorite: true, favoriteFolder: { folderId: "default", folderName: "默认收藏" }, folders: [defaultFolder, plannedFolder] });
      await toggling;
      await tick();

      const firstMoveReply = deferred();
      const secondMoveReply = deferred();
      let serializedMoveCalls = 0;
      const rollbackFeature = createFavoriteFolderFeature({
        api: async (_base, requestPath, options = {}) => {
          if (requestPath === "/api/favorite-folders") return { folders: [defaultFolder, plannedFolder, newFolder] };
          if (requestPath === "/api/favorites/rollback-work/folder") {
            serializedMoveCalls += 1;
            return options.body?.folderId === "planned" ? firstMoveReply.promise : secondMoveReply.promise;
          }
          throw new Error(`unexpected rollback race request: ${requestPath}`);
        },
        clearCachedJsonByPrefix: async () => {},
        getActiveUrl: () => "http://rollback-race.local",
        getLibrary: () => ({ works: [] }),
        pageDataService: { invalidate() {} }
      });
      rollbackFeature.rememberFolders([defaultFolder, plannedFolder, newFolder]);
      const rollbackWork = { id: "rollback-work", favorite: true, favoriteFolderId: "default", favoriteFolderName: "默认收藏" };
      const firstMove = rollbackFeature.moveFavorite(rollbackWork, "planned").catch(() => {});
      const secondMove = rollbackFeature.moveFavorite(rollbackWork, "new").catch(() => {});
      await tick();
      const callsBeforeFirstSettled = serializedMoveCalls;
      firstMoveReply.reject(new Error("first move failed"));
      await firstMove;
      await waitFor(() => serializedMoveCalls === 2);
      secondMoveReply.reject(new Error("second move failed"));
      await secondMove;
      await tick();

      const actionToggleReply = deferred();
      const actionMoveReply = deferred();
      let actionMoveCalls = 0;
      const actionWork = { id: "action-work", favorite: true, favoriteFolderId: "default", favoriteFolderName: "默认收藏" };
      const actionFeature = createFavoriteFolderFeature({
        api: async (_base, requestPath) => {
          if (requestPath === "/api/favorite-folders") return { folders: [{ ...defaultFolder, count: 0 }, { ...plannedFolder, count: 1 }] };
          if (requestPath === "/api/favorites/action-work") return actionToggleReply.promise;
          if (requestPath === "/api/favorites/action-work/folder") {
            actionMoveCalls += 1;
            return actionMoveReply.promise;
          }
          throw new Error(`unexpected action race request: ${requestPath}`);
        },
        clearCachedJsonByPrefix: async () => {},
        getActiveUrl: () => "http://action-race.local",
        getLibrary: () => ({ works: [actionWork] }),
        pageDataService: { invalidate() {} }
      });
      actionFeature.rememberFolders([defaultFolder, plannedFolder]);
      const actionMessages = [];
      const actions = createWorkActions({
        detailErrorMessage: (error) => error.message,
        extractWorkCode: () => "",
        favoriteFolders: actionFeature,
        formatNumber: String,
        getActiveUrl: () => "http://action-race.local",
        renderMessage: (message) => actionMessages.push(message),
        renderWorkDetail() {}
      });
      const actionRow = actions.createActionRow(actionWork);
      document.body.append(actionRow);
      actionRow.querySelector(".favorite-action").click();
      await tick();
      const queuedMove = actionFeature.moveFavorite(actionWork, "planned");
      await tick();
      const actionCallsBeforeToggleFailed = actionMoveCalls;
      actionToggleReply.reject(new Error("old toggle failed"));
      await waitFor(() => actionMoveCalls === 1);
      actionMoveReply.resolve({
        favorite: { folderId: "planned", folderName: "待观看" },
        folders: [{ ...defaultFolder, count: 0 }, { ...plannedFolder, count: 1 }]
      });
      await queuedMove;
      await tick();
      actionRow.remove();

      const firstUserReply = deferred();
      const secondUserReply = deferred();
      const userUpdates = [];
      const userWorks = [{ id: "user-1", favorite: false }, { id: "user-2", favorite: false }];
      const userFeature = createFavoriteFolderFeature({
        api: async (_base, requestPath) => {
          if (requestPath === "/api/favorites/user-1") return firstUserReply.promise;
          if (requestPath === "/api/favorites/user-2") return secondUserReply.promise;
          if (requestPath === "/api/favorite-folders") return { folders: [{ ...defaultFolder, count: 1 }] };
          throw new Error(`unexpected user race request: ${requestPath}`);
        },
        clearCachedJsonByPrefix: async () => {},
        getActiveUrl: () => "http://user-race.local",
        getLibrary: () => ({ works: userWorks }),
        onUserStateChange: (user) => userUpdates.push({ ...user }),
        pageDataService: { invalidate() {} }
      });
      userFeature.rememberFolders([{ ...defaultFolder, count: 0 }]);
      userUpdates.length = 0;
      const firstUserMutation = userFeature.toggleFavorite(userWorks[0]);
      const secondUserMutation = userFeature.toggleFavorite(userWorks[1]).catch(() => {});
      await tick();
      secondUserReply.reject(new Error("second user mutation failed"));
      await secondUserMutation;
      firstUserReply.resolve({
        favorite: true,
        favoriteFolder: { folderId: "default", folderName: "默认收藏" },
        folders: [{ ...defaultFolder, count: 1 }],
        user: { favoriteCount: 1 }
      });
      await firstUserMutation;
      await waitFor(() => userUpdates.some((user) => user.favoriteCount === 1));

      const refreshReplies = [];
      let refreshGetCalls = 0;
      const refreshFeature = createFavoriteFolderFeature({
        api: async (_base, requestPath, options = {}) => {
          if (requestPath === "/api/favorite-folders" && options.method === "POST") {
            const id = String(options.body?.name || "").toLowerCase();
            const folder = { id, name: options.body.name, count: 0 };
            return { folder, folders: [{ ...defaultFolder, count: 0 }, folder] };
          }
          if (requestPath === "/api/favorite-folders") {
            refreshGetCalls += 1;
            const reply = deferred();
            refreshReplies.push(reply);
            return reply.promise;
          }
          throw new Error(`unexpected refresh race request: ${requestPath}`);
        },
        clearCachedJsonByPrefix: async () => {},
        getActiveUrl: () => "http://refresh-race.local",
        pageDataService: { invalidate() {} }
      });
      refreshFeature.rememberFolders([{ ...defaultFolder, count: 0 }]);
      await refreshFeature.createFolder("B");
      await waitFor(() => refreshGetCalls === 1);
      await refreshFeature.createFolder("C");
      refreshReplies[0].resolve({ folders: [defaultFolder, { id: "b", name: "B", count: 0 }] });
      await waitFor(() => refreshGetCalls === 2);
      refreshReplies[1].resolve({ folders: [{ ...defaultFolder, count: 1 }, { id: "b", name: "B", count: 0 }, { id: "c", name: "C", count: 0 }] });
      await waitFor(() => refreshFeature.folders().find((folder) => folder.id === "default")?.count === 1);
      await tick();
      await refreshFeature.createFolder("D");
      await waitFor(() => refreshGetCalls === 3);
      refreshReplies[2].reject(new Error("authoritative refresh failed"));
      await tick();
      await tick();
      const refreshCallsAfterFailure = refreshGetCalls;
      await refreshFeature.createFolder("E");
      await waitFor(() => refreshGetCalls === 4);
      refreshReplies[3].resolve({ folders: [{ ...defaultFolder, count: 2 }, { id: "b", name: "B", count: 0 }, { id: "c", name: "C", count: 0 }, { id: "d", name: "D", count: 0 }, { id: "e", name: "E", count: 0 }] });
      await waitFor(() => refreshFeature.folders().find((folder) => folder.id === "default")?.count === 2);

      let activeScope = "http://scope-a.local";
      const scopeAFolder = { id: "a-default", name: "A 默认", count: 1 };
      const scopeAPlannedFolder = { id: "a-planned", name: "A 待观看", count: 0 };
      const createScopeFeature = (replies, libraries) => createFavoriteFolderFeature({
        api: async (_base, requestPath) => {
          if (requestPath === "/api/favorite-folders") return { folders: [scopeAFolder, scopeAPlannedFolder] };
          const reply = replies.get(requestPath);
          if (reply) return reply.promise;
          throw new Error(`unexpected scope race request: ${requestPath}`);
        },
        clearCachedJsonByPrefix: async () => {},
        getActiveUrl: () => activeScope,
        getLibrary: () => libraries.get(activeScope),
        pageDataService: { invalidate() {} }
      });
      const scopeAToggleReply = deferred();
      const scopeToggleCallbacks = [];
      const scopeToggleAWork = { id: "shared-work", favorite: false, favoriteFolderId: "", favoriteFolderName: "" };
      const scopeToggleBWork = { id: "shared-work", favorite: true, favoriteFolderId: "b-only", favoriteFolderName: "B 专属" };
      const scopeToggleLibraries = new Map([
        ["http://scope-a.local", { works: [scopeToggleAWork] }],
        ["http://scope-b.local", { works: [scopeToggleBWork] }]
      ]);
      const scopeToggleFeature = createScopeFeature(new Map([["/api/favorites/shared-work", scopeAToggleReply]]), scopeToggleLibraries);
      const scopeToggle = scopeToggleFeature.toggleFavorite(scopeToggleAWork, () => scopeToggleCallbacks.push(activeScope)).catch((error) => error.message);
      await tick();
      activeScope = "http://scope-b.local";
      scopeAToggleReply.resolve({ favorite: true, favoriteFolder: { folderId: "a-default", folderName: "A 默认" } });
      const scopeToggleError = await scopeToggle;

      activeScope = "http://scope-a.local";
      const scopeAMoveReply = deferred();
      const scopeMoveCallbacks = [];
      const scopeMoveAWork = { id: "shared-work", favorite: true, favoriteFolderId: "a-default", favoriteFolderName: "A 默认" };
      const scopeMoveBWork = { id: "shared-work", favorite: true, favoriteFolderId: "b-only", favoriteFolderName: "B 专属" };
      const scopeMoveLibraries = new Map([
        ["http://scope-a.local", { works: [scopeMoveAWork] }],
        ["http://scope-b.local", { works: [scopeMoveBWork] }]
      ]);
      const scopeMoveFeature = createScopeFeature(new Map([["/api/favorites/shared-work/folder", scopeAMoveReply]]), scopeMoveLibraries);
      scopeMoveFeature.rememberFolders([scopeAFolder, scopeAPlannedFolder]);
      const scopeMove = scopeMoveFeature.moveFavorite(scopeMoveAWork, "a-planned", () => scopeMoveCallbacks.push(activeScope)).catch((error) => error.message);
      await tick();
      activeScope = "http://scope-b.local";
      scopeAMoveReply.reject(new Error("A move failed"));
      const scopeMoveError = await scopeMove;

      activeScope = "http://scope-a.local";
      const queuedFirstReply = deferred();
      const queuedCallbacks = [];
      const queuedAWork = { id: "shared-work", favorite: true, favoriteFolderId: "a-default", favoriteFolderName: "A 默认" };
      const queuedBWork = { id: "shared-work", favorite: true, favoriteFolderId: "b-only", favoriteFolderName: "B 专属" };
      const queuedLibraries = new Map([
        ["http://scope-a.local", { works: [queuedAWork] }],
        ["http://scope-b.local", { works: [queuedBWork] }]
      ]);
      const queuedFeature = createScopeFeature(new Map([["/api/favorites/shared-work/folder", queuedFirstReply]]), queuedLibraries);
      queuedFeature.rememberFolders([scopeAFolder, scopeAPlannedFolder]);
      const queuedFirstMove = queuedFeature.moveFavorite(queuedAWork, "a-planned", () => queuedCallbacks.push(activeScope)).catch((error) => error.message);
      const queuedSecondMove = queuedFeature.moveFavorite(queuedAWork, "a-default", () => queuedCallbacks.push(activeScope)).catch((error) => error.message);
      await tick();
      activeScope = "http://scope-b.local";
      queuedFirstReply.reject(new Error("A first move failed"));
      const [queuedFirstError, queuedSecondError] = await Promise.all([queuedFirstMove, queuedSecondMove]);

      return {
        folders: createFeature.folders().map((folder) => folder.id),
        rollbackWork: { ...rollbackWork },
        callsBeforeFirstSettled,
        actionCallsBeforeToggleFailed,
        actionMessages,
        actionWork: { ...actionWork },
        userUpdates,
        refreshCallsAfterFailure,
        refreshGetCalls,
        refreshFolders: refreshFeature.folders(),
        scopeMoveAWork: { ...scopeMoveAWork },
        scopeMoveBWork: { ...scopeMoveBWork },
        scopeMoveCallbacks,
        scopeMoveError,
        scopeToggleAWork: { ...scopeToggleAWork },
        scopeToggleBWork: { ...scopeToggleBWork },
        scopeToggleCallbacks,
        scopeToggleError,
        queuedAWork: { ...queuedAWork },
        queuedBWork: { ...queuedBWork },
        queuedCallbacks,
        queuedFirstError,
        queuedSecondError
      };
    });
    assert(mutationRace.folders.includes("new"), "an older Android mutation response must merge instead of removing a concurrently created folder");
    assert.equal(mutationRace.folders.filter((folderId) => folderId === "new").length, 1, "Android create responses must not duplicate a folder returned in both folder and folders");
    assert.equal(mutationRace.callsBeforeFirstSettled, 1, "same-work Android favorite mutations must serialize their requests");
    assert.equal(mutationRace.rollbackWork.favoriteFolderId, "default", "two failed serialized Android moves must converge to the original work folder");
    assert.equal(mutationRace.actionCallsBeforeToggleFailed, 0, "a later Android move must wait for the earlier same-work toggle");
    assert.equal(mutationRace.actionWork.favorite, true, "an older failed Android toggle must not reapply an outer rollback after a later move succeeds");
    assert.equal(mutationRace.actionWork.favoriteFolderId, "planned", "an older failed Android toggle must preserve the later successful folder move");
    assert(mutationRace.actionMessages.includes("old toggle failed"), "serialized Android favorite failures must remain visible to the user");
    assert(mutationRace.userUpdates.some((user) => user.favoriteCount === 1 && Object.keys(user).length === 1), "authoritative Android folder refreshes must publish a partial favorite count after mixed mutation outcomes");
    assert.equal(mutationRace.refreshCallsAfterFailure, 3, "a failed Android favorite refresh must pause instead of retrying forever");
    assert.equal(mutationRace.refreshGetCalls, 4, "Android favorite refreshes must follow stale and failed GETs with the next required authoritative request");
    assert.equal(new Set(mutationRace.refreshFolders.map((folder) => folder.id)).size, mutationRace.refreshFolders.length, "Android authoritative favorite state must not retain duplicate folders");
    assert.equal(mutationRace.refreshFolders.find((folder) => folder.id === "default")?.count, 2, "Android favorite counts must converge to the final authoritative refresh");
    assert.equal(mutationRace.scopeToggleError, "服务器已切换，请重新操作", "a successful old-server toggle response must become a scope-switch failure");
    assert.deepEqual(mutationRace.scopeToggleAWork, { id: "shared-work", favorite: false, favoriteFolderId: "", favoriteFolderName: "" }, "an old-server toggle must restore its passed work object after a scope switch");
    assert.deepEqual(mutationRace.scopeToggleBWork, { id: "shared-work", favorite: true, favoriteFolderId: "b-only", favoriteFolderName: "B 专属" }, "an old-server toggle must not sync a same-ID work in the current server library");
    assert.deepEqual(mutationRace.scopeToggleCallbacks, ["http://scope-a.local"], "an old-server toggle must not call a UI callback after scope switch");
    assert.equal(mutationRace.scopeMoveError, "A move failed", "a failed old-server move must preserve its request failure after a scope switch");
    assert.deepEqual(mutationRace.scopeMoveAWork, { id: "shared-work", favorite: true, favoriteFolderId: "a-default", favoriteFolderName: "A 默认" }, "an old-server move must restore its passed work object after a scope switch");
    assert.deepEqual(mutationRace.scopeMoveBWork, { id: "shared-work", favorite: true, favoriteFolderId: "b-only", favoriteFolderName: "B 专属" }, "an old-server move must not sync a same-ID work in the current server library");
    assert.deepEqual(mutationRace.scopeMoveCallbacks, ["http://scope-a.local"], "an old-server move must not call a UI callback after scope switch");
    assert.equal(mutationRace.queuedFirstError, "A first move failed", "an in-flight old-server move must preserve its request failure after the server changes");
    assert.equal(mutationRace.queuedSecondError, "服务器已切换，请重新操作", "a queued old-server move must reject before applying optimistic state after the server changes");
    assert.deepEqual(mutationRace.queuedAWork, { id: "shared-work", favorite: true, favoriteFolderId: "a-default", favoriteFolderName: "A 默认" }, "a queued old-server move must leave the passed work restored instead of optimistic");
    assert.deepEqual(mutationRace.queuedBWork, { id: "shared-work", favorite: true, favoriteFolderId: "b-only", favoriteFolderName: "B 专属" }, "queued old-server moves must not mutate the current server library");
    assert.deepEqual(mutationRace.queuedCallbacks, ["http://scope-a.local"], "queued old-server moves must not call a current-server UI callback");

    const cacheScopeRace = await page.evaluate(async () => {
      const { CLIENT_VERSION } = await import("/android-client/js/config.js");
      const [{ createFavoriteFolderFeature }, { createWorkActions }, cache] = await Promise.all([
        import("/android-client/modules/fanhao/features/works/favorite-folders.js?cache-scope-race=3"),
        import("/android-client/modules/fanhao/features/works/actions.js?cache-scope-race=3"),
        import(`/android-client/js/cache.js?v=${CLIENT_VERSION}`)
      ]);
      const deferred = () => {
        let resolve;
        let reject;
        const promise = new Promise((accept, decline) => {
          resolve = accept;
          reject = decline;
        });
        return { promise, reject, resolve };
      };
      const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
      const waitForAsync = async (predicate) => {
        for (let attempt = 0; attempt < 80; attempt += 1) {
          const value = await predicate();
          if (value) return value;
          await tick();
        }
        throw new Error("favorite cache scope fixture timed out");
      };
      const scopeA = "http://cache-scope-a.local";
      const scopeB = "http://cache-scope-b.local";
      const cachePath = "/api/works/cache-shared-work";
      const scopeBSentinel = {
        sentinel: "scope-b",
        work: { id: "cache-shared-work", favorite: false, favoriteFolderId: "b-only", favoriteFolderName: "B 专属", title: "B sentinel" }
      };
      let activeUrl = `${scopeA}/`;
      const invalidationEntered = deferred();
      const invalidationRelease = deferred();
      let heldInvalidation = false;
      const scopeAWork = { id: "cache-shared-work", favorite: false, favoriteFolderId: "", favoriteFolderName: "", title: "A work" };
      const cacheFeature = createFavoriteFolderFeature({
        api: async (_base, requestPath) => {
          if (requestPath === "/api/favorites/cache-shared-work") {
            return { favorite: true, favoriteFolder: { folderId: "a-default", folderName: "A 默认" }, folders: [] };
          }
          if (requestPath === "/api/favorite-folders") return { folders: [] };
          throw new Error(`unexpected cache scope request: ${requestPath}`);
        },
        clearCachedJsonByPrefix: async (baseUrl, prefix) => {
          if (!heldInvalidation) {
            heldInvalidation = true;
            invalidationEntered.resolve({ baseUrl, prefix });
            await invalidationRelease.promise;
          }
          return cache.clearCachedJsonByPrefix(baseUrl, prefix);
        },
        getActiveUrl: () => activeUrl,
        getLibrary: () => ({ works: [scopeAWork] }),
        pageDataService: { invalidate() {} }
      });
      const cacheActions = createWorkActions({
        detailErrorMessage: (error) => error.message,
        extractWorkCode: () => "",
        favoriteFolders: cacheFeature,
        formatNumber: String,
        getActiveUrl: () => activeUrl,
        renderMessage() {},
        renderWorkDetail() {}
      });
      const cacheRow = cacheActions.createActionRow(scopeAWork);
      document.body.append(cacheRow);
      cacheRow.querySelector(".favorite-action").click();
      const enteredInvalidation = await invalidationEntered.promise;
      activeUrl = `${scopeB}/`;
      await cache.writeCachedJson(scopeB, cachePath, scopeBSentinel);
      invalidationRelease.resolve();
      await waitForAsync(() => !cacheRow.querySelector(".favorite-action").classList.contains("pending"));
      const scopeACache = await waitForAsync(async () => {
        const entry = await cache.readCachedJson(scopeA, cachePath);
        return entry?.payload?.work?.favorite === true ? entry : null;
      });
      const scopeBCache = await cache.readCachedJson(scopeB, cachePath);
      cacheRow.remove();

      const rejectScope = "http://cache-reject.local";
      const rejectPath = "/api/works/cache-reject-work";
      const rejectSentinel = {
        sentinel: "reject-unchanged",
        work: { id: "cache-reject-work", favorite: false, title: "reject sentinel" }
      };
      activeUrl = `${rejectScope}/`;
      await cache.writeCachedJson(rejectScope, rejectPath, rejectSentinel);
      let rejectInvalidations = 0;
      const rejectWork = { id: "cache-reject-work", favorite: false, favoriteFolderId: "", favoriteFolderName: "" };
      const rejectFeature = createFavoriteFolderFeature({
        api: async (_base, requestPath) => {
          if (requestPath === "/api/favorites/cache-reject-work") throw new Error("favorite feature rejected");
          throw new Error(`unexpected reject cache request: ${requestPath}`);
        },
        clearCachedJsonByPrefix: async () => {
          rejectInvalidations += 1;
        },
        getActiveUrl: () => activeUrl,
        getLibrary: () => ({ works: [rejectWork] }),
        pageDataService: { invalidate() {} }
      });
      const rejectMessages = [];
      const rejectActions = createWorkActions({
        detailErrorMessage: (error) => error.message,
        extractWorkCode: () => "",
        favoriteFolders: rejectFeature,
        formatNumber: String,
        getActiveUrl: () => activeUrl,
        renderMessage: (message) => rejectMessages.push(message),
        renderWorkDetail() {}
      });
      const rejectRow = rejectActions.createActionRow(rejectWork);
      document.body.append(rejectRow);
      rejectRow.querySelector(".favorite-action").click();
      await waitForAsync(() => rejectMessages.includes("favorite feature rejected"));
      await tick();
      const rejectCache = await cache.readCachedJson(rejectScope, rejectPath);
      rejectRow.remove();

      return {
        enteredInvalidation,
        rejectCache: rejectCache?.payload,
        rejectInvalidations,
        scopeACache: scopeACache?.payload,
        scopeBCache: scopeBCache?.payload,
        scopeBSentinel
      };
    });
    assert.deepEqual(cacheScopeRace.enteredInvalidation, { baseUrl: "http://cache-scope-a.local", prefix: "/api/favorites" }, "the cache race fixture must switch servers only after the successful A response reaches cache invalidation");
    assert.equal(cacheScopeRace.scopeACache.work.favorite, true, "a successful A favorite action may update its captured A detail cache after switching to B");
    assert.equal(cacheScopeRace.scopeACache.work.favoriteFolderId, "a-default", "the captured A detail cache must receive the successful A favorite folder");
    assert.deepEqual(cacheScopeRace.scopeBCache, cacheScopeRace.scopeBSentinel, "a completed A favorite action must leave the same-ID B detail cache completely unchanged");
    assert.deepEqual(cacheScopeRace.rejectCache, { sentinel: "reject-unchanged", work: { id: "cache-reject-work", favorite: false, title: "reject sentinel" } }, "a rejected favorite feature must not write the cached work detail");
    assert.equal(cacheScopeRace.rejectInvalidations, 0, "a rejected favorite feature must not start cache invalidation");
  } finally {
    await page.close();
  }
}

async function verifyAndroidFavoriteRoute(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error?.message || String(error)));
  try {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
      localStorage.setItem("fanhao.android.workFilter", "favorite");
    });
    fixtureFanhaoCollectionRequests.length = 0;
    await page.goto(`${baseUrl}/android-client/index.html#works?favorite=1`, { waitUntil: "domcontentloaded" });
    const title = page.locator(".fanhao-feed-appbar-title", { hasText: "收藏" });
    await title.waitFor({ state: "visible", timeout: 10000 }).catch(async () => {
      assert.fail(`Android favorite route fixture did not boot: ${pageErrors.join(" | ")} / ${await page.locator("#statusText").textContent()}`);
    });
    const settings = page.locator("#settingsOverlay");
    if (await settings.isVisible()) {
      await page.locator("#settingsCloseButton").click();
      await settings.waitFor({ state: "hidden", timeout: 5000 });
    }
    assert.equal(await page.locator(".fanhao-chrome-tabs").count(), 0, "Android FanHao must not restore the removed root partition row on favorite deep routes");
    assert.equal(await title.textContent(), "收藏", "Android favorite deep routes must keep a clear native app-bar title");
    assert.equal(await page.locator("#favoriteCount").textContent(), "0", "Android home shortcut must render the empty favorite count from user state");
    await page.locator(".favorite-folder-strip").waitFor({ state: "visible", timeout: 10000 });
    await page.locator(".message-box", { hasText: "还没有收藏作品" }).waitFor({ state: "visible", timeout: 5000 });
    const firstRequest = fixtureFanhaoCollectionRequests.find((requestPath) => requestPath.startsWith("/api/favorites?"));
    assert(firstRequest, "Android favorite entry must request the favorite collection endpoint");
    assert.equal(new URL(firstRequest, baseUrl).searchParams.get("filter"), "all", "a legacy persisted favorite filter must not leak into the folder collection state");
    assert.equal(fixtureFanhaoCollectionRequests.some((requestPath) => requestPath.startsWith("/api/works?")), false, "Android favorite folders must not start a competing works request");

    await page.locator('.favorite-folder-strip button[aria-label^="默认收藏"]').click();
    await page.waitForFunction(() => location.hash === "#works?favorite=1&folder=default", null, { timeout: 5000 });
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => location.hash === "#works?favorite=1", null, { timeout: 5000 });
    assert.equal(await page.locator('.favorite-folder-strip button[aria-label^="全部"]').getAttribute("aria-pressed"), "true", "Android back navigation must restore the prior favorite folder selection");
  } finally {
    await page.close();
  }
}

async function verifyAndroidFavoriteServerSwitch(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  let releaseOldFavorite;
  let oldFavoriteStarted;
  const serverBRequests = [];
  const oldFavoriteReply = new Promise((resolve) => { releaseOldFavorite = resolve; });
  const oldFavoriteRequest = new Promise((resolve) => { oldFavoriteStarted = resolve; });
  const response = (payload) => ({
    status: 200,
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify(payload)
  });
  try {
    await page.route((url) => url.origin === new URL(baseUrl).origin && url.pathname === "/api/favorites", async (route) => {
      oldFavoriteStarted();
      await oldFavoriteReply;
      await route.fulfill(response({
        count: 0,
        facets: { all: 0 },
        folders: [{ id: "old", name: "旧服务器", count: 0 }],
        selectedFolderId: "all",
        total: 0,
        works: []
      })).catch(() => {});
    });
    await page.route((url) => url.origin === "http://favorite-server-b.local:29998", (route) => {
      serverBRequests.push(route.request().url());
      if (new URL(route.request().url()).pathname !== "/api/favorites") return route.fulfill(response({ ok: true }));
      return route.fulfill(response({
        count: 0,
        facets: { all: 0 },
        folders: [{ id: "new", name: "新服务器", count: 0 }],
        selectedFolderId: "all",
        total: 0,
        works: []
      }));
    });
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
    });
    await page.goto(`${baseUrl}/android-client/index.html#works?favorite=1`, { waitUntil: "domcontentloaded" });
    await page.locator(".fanhao-feed-appbar-title", { hasText: "收藏" }).waitFor({ state: "visible", timeout: 10000 });
    const settings = page.locator("#settingsOverlay");
    if (await settings.isVisible()) await page.locator("#settingsCloseButton").click();
    await oldFavoriteRequest;
    await page.evaluate(() => document.querySelector("#profileSettingsButton")?.click());
    await settings.waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#serverUrl").fill("http://favorite-server-b.local:29998");
    await page.locator("#connectForm button[type='submit']").click();
    await page.locator('.favorite-folder-strip button[aria-label^="新服务器"]').waitFor({ state: "visible", timeout: 10000 }).catch(() => {
      assert.fail(`switching Android servers must request and render the new favorite collection: ${serverBRequests.join(" | ")}`);
    });
    releaseOldFavorite();
    await page.waitForTimeout(120);
    assert.equal(await page.locator('.favorite-folder-strip button[aria-label^="旧服务器"]').count(), 0, "switching Android servers must prevent an older favorite GET from rendering over the new server state");
  } finally {
    releaseOldFavorite?.();
    await page.close();
  }
}

function shortVideoPlayerRail(page) {
  return page.locator(".short-video-reel-panel.is-current .short-video-rail");
}

async function openShortVideoCollectionPicker(page, more) {
  await more.click();
  await page.locator(".short-video-more-action.is-collection").click();
  await page.getByRole("dialog", { name: "加入清单" }).waitFor({ state: "visible" });
}

async function verifyShortVideoCollectionPickerBatch(browser) {
  fixtureCollections.clear();
  fixtureCollectionSequence = 0;
  const addCollection = (id, name) => fixtureCollections.set(id, { collection: { id, name }, videoIds: new Set() });
  for (let index = 0; index < 24; index += 1) addCollection(`batch-other-${index}`, `其他清单 ${index}`);
  addCollection("batch-first", "ＶＲ · 樱花");
  addCollection("batch-retry", "稍后看");
  addCollection("batch-back-first", "返回检验 1");
  addCollection("batch-back-next", "返回检验 2");
  const writes = [];
  const createBodies = [];
  let createdReply = null;
  let failRetry = true;
  let failCreated = true;
  let releaseFirst, releaseBack;
  const holdFirst = new Promise(resolve => { releaseFirst = resolve; });
  const holdBack = new Promise(resolve => { releaseBack = resolve; });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const collectionsPath = "/api/short-videos/collections";
  try {
    await page.route(url => url.origin === baseUrl && url.pathname.startsWith(collectionsPath), async route => {
      const url = new URL(route.request().url());
      if (route.request().method() === "POST" && url.pathname === collectionsPath) {
        const body = route.request().postDataJSON();
        createBodies.push(body);
        if (!createdReply) {
          createdReply = await (await route.fetch()).json();
          return route.abort("failed");
        }
        if (!body.idempotencyKey || body.idempotencyKey !== createBodies[0].idempotencyKey) {
          return route.fulfill({ status: 409, json: { error: "合成重名冲突" } });
        }
        return route.fulfill({ status: 201, json: createdReply });
      }
      if (route.request().method() !== "PUT") return route.continue();
      const [, id, videoId] = /\/collections\/([^/]+)\/videos\/([^/]+)$/.exec(url.pathname) || [];
      writes.push({ id, videoId });
      if (id === "batch-first" && writes.length === 1) {
        await holdFirst;
      }
      if (id === "batch-back-first") await holdBack;
      if ((id === "batch-retry" && failRetry) || (id === "svc_fixture_1" && failCreated)) {
        if (id === "batch-retry") failRetry = false;
        else failCreated = false;
        return route.fulfill({ status: 409, json: { error: "合成写入失败" } });
      }
      return route.continue();
    });
    await page.goto(`${baseUrl}/short-videos`, { waitUntil: "domcontentloaded" });
    await page.locator(".short-video-card .short-video-thumb-open").first().click();
    await page.setViewportSize({ width: 320, height: 740 });
    const rail = shortVideoPlayerRail(page);
    const more = rail.locator(".short-video-rail-button.is-more");
    await openShortVideoCollectionPicker(page, more);
    const picker = page.getByRole("dialog", { name: "加入清单" });
    const filter = picker.getByRole("searchbox", { name: "搜索清单名称" });
    const visible = picker.locator(".short-video-collection-picker-item:visible");
    const multiple = picker.getByRole("button", { name: "多选", exact: true });
    await filter.waitFor({ state: "visible" });
    await multiple.click();
    await filter.fill("vr");
    assert.deepEqual(await visible.locator("span").allTextContents(), ["ＶＲ · 樱花"]);
    await filter.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.equal(await visible.first().getAttribute("aria-pressed"), "true");
    await filter.evaluate(node => {
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      node.value = "稍";
      node.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    });
    await filter.press("Escape");
    assert.deepEqual(await visible.locator("span").allTextContents(), ["ＶＲ · 樱花"], "IME drafts must leave the committed choices visible");
    await filter.evaluate(node => {
      node.value = "稍";
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    assert.deepEqual(await visible.locator("span").allTextContents(), ["稍后看"]);
    await visible.first().click();
    const selected = picker.getByRole("button", { name: "加入 2 个清单" });
    assert.equal(await selected.isEnabled(), true, "batch selection spans successive filters");
    await selected.click();
    await waitFor(() => writes.length, count => count === 1, 5000);
    assert.deepEqual(writes.map(write => write.id), ["batch-first"], "only one membership write may be in flight");
    assert.equal(await selected.isDisabled(), true);
    assert.equal(await picker.getByRole("button", { name: "创建并加入" }).isDisabled(), true);
    releaseFirst();
    await picker.getByText(/已确认 1 个清单，1 个未完成/).waitFor();
    const remaining = picker.getByRole("button", { name: "加入 1 个清单" });
    assert.deepEqual(writes.map(write => write.id), ["batch-first", "batch-retry"]);
    await remaining.click();
    await picker.waitFor({ state: "detached" });
    assert.deepEqual(writes.map(write => write.id), ["batch-first", "batch-retry", "batch-retry"], "retry targets only unfinished destinations");
    for (const id of ["batch-first", "batch-retry"]) {
      assert.deepEqual([...fixtureCollections.get(id).videoIds], [writes[0].videoId]);
    }

    await openShortVideoCollectionPicker(page, more);
    await picker.getByRole("textbox", { name: "新清单名称" }).fill("合成待归档");
    await picker.getByRole("button", { name: "创建并加入" }).click();
    await picker.getByText("Failed to fetch", { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(fixtureCollectionSequence, 1, "the first create committed before its receipt was lost");
    assert.match(createBodies[0].idempotencyKey || "", /^[0-9a-f]{32}$/u);
    await picker.getByRole("textbox", { name: "新清单名称" }).fill(" 合成待归档 ");
    await picker.getByRole("button", { name: "创建并加入" }).click();
    await picker.getByText("合成写入失败", { exact: true }).waitFor();
    assert.deepEqual(createBodies, [createBodies[0], createBodies[0]], "retrying the unchanged name sends the original create body");
    assert.equal(await picker.getByRole("textbox", { name: "新清单名称" }).isDisabled(), true);
    await picker.getByRole("button", { name: "重试加入" }).click();
    await picker.waitFor({ state: "detached" });
    assert.equal(createBodies.length, 2, "a confirmed create is never replayed after the add fails");
    assert.deepEqual(writes.slice(-2).map(write => write.id), ["svc_fixture_1", "svc_fixture_1"]);

    await openShortVideoCollectionPicker(page, more);
    await filter.fill("不存在的清单");
    await picker.getByText("没有匹配的清单", { exact: true }).waitFor();
    await filter.fill("其他清单 23");
    await visible.first().click();
    await picker.waitFor({ state: "detached" });
    assert.equal(writes.at(-1).id, "batch-other-23", "one-click add remains available after filtering");

    await openShortVideoCollectionPicker(page, more);
    await filter.fill("返回检验");
    await multiple.click();
    await visible.first().click();
    await visible.last().click();
    await selected.click();
    await waitFor(() => writes.at(-1)?.id, id => id === "batch-back-first", 5000);
    await page.goBack();
    await picker.waitFor({ state: "detached" });
    const acknowledged = page.waitForResponse(response => response.request().method() === "PUT"
      && response.url().includes("/collections/batch-back-first/"));
    releaseBack();
    await (await acknowledged).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(writes.filter(write => write.id === "batch-back-next").length, 0,
      "browser Back retires unsent destinations while leaving the accepted write intact");
    assert.deepEqual([...fixtureCollections.get("batch-back-first").videoIds], [writes[0].videoId]);
    console.log("Short-video collection picker passed (name search, IME, multi-add, partial retry, create retry, and Back ownership).");
  } finally {
    releaseFirst();
    releaseBack();
    await page.close();
  }
}

async function verifyShortVideoCollectionRecovery(browser) {
  fixtureCollections.clear();
  fixtureCollectionSequence = 0;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const collectionsPath = "/api/short-videos/collections";
  const pendingKey = "fanhao.short-videos.collection-creation-receipts.v1";
  const accountRevisionKey = "fanhao.web.accountRevision.v1";
  const writes = [], reads = [];
  let created, creationKey, retiredReadSettled = false;
  const staleRead = Promise.withResolvers();
  const releaseStaleRead = Promise.withResolvers();
  try {
    await page.context().addCookies([{ name: "fixtureLibraryAdmin", value: "1", url: baseUrl }]);
    await page.route(url => url.origin === baseUrl && url.pathname.startsWith(collectionsPath), async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "POST" && url.pathname === collectionsPath) {
        writes.push(request.method());
        creationKey = request.postDataJSON().idempotencyKey;
        created = (await (await route.fetch()).json()).collection;
        return route.abort("failed");
      }
      if (request.method() === "PUT") {
        writes.push(request.method());
        await route.fetch();
        return route.abort("failed");
      }
      if (!url.pathname.startsWith(`${collectionsPath}/creation-receipts/`)) return route.continue();
      const key = url.pathname.split("/").at(-1), videoId = url.searchParams.get("videoId");
      reads.push({ key, videoId, owner: request.headers()["x-fanhao-account-owner"] });
      const retiredRead = reads.length === 1;
      if (retiredRead) {
        staleRead.resolve();
        await releaseStaleRead.promise;
      }
      assert.equal(key, creationKey);
      const entry = fixtureCollections.get(created.id);
      if (!retiredRead && reads.length === 2) return route.fulfill({ status: 404, json: { error: "尚未找到这次清单创建回执" } });
      try {
        return await route.fulfill({ json: {
          collection: { ...created, itemCount: entry.videoIds.size },
          video: { id: videoId, title: "待加入的原视频", added: entry.videoIds.has(videoId) }
        } });
      } finally { if (retiredRead) retiredReadSettled = true; }
    });

    const feed = `${baseUrl}/short-videos`;
    await page.goto(feed);
    await page.locator(".short-video-card .short-video-thumb-open").first().click();
    const more = shortVideoPlayerRail(page).locator(".short-video-rail-button.is-more");
    await openShortVideoCollectionPicker(page, more);
    const picker = page.getByRole("dialog", { name: "加入清单" });
    await picker.getByRole("textbox", { name: "新清单名称" }).fill("重启后核对");
    await picker.getByRole("button", { name: "创建并加入" }).click();
    await picker.getByText("Failed to fetch", { exact: true }).waitFor();
    const [record] = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), pendingKey);
    assert.deepEqual(Object.keys(record).sort(), ["key", "owner", "revision", "videoId"]);
    assert.equal(record.key, creationKey);
    assert.equal(record.owner, "guest");
    assert.deepEqual(writes, ["POST"]);

    await page.goto(feed);
    await page.reload();
    const recover = page.getByRole("button", { name: "核对清单回执", exact: true });
    await recover.click();
    const recoveryDialog = page.getByRole("dialog", { name: "清单创建回执" });
    await waitFor(() => reads.length, count => count === 1, 5000);
    await staleRead.promise;
    await recoveryDialog.getByRole("button", { name: "关闭" }).click();
    await page.locator(".short-video-collection-sidebar-heading .short-video-collection-create").click();
    const newer = page.getByRole("dialog", { name: "新建清单" });
    await newer.getByRole("textbox", { name: "新清单名称" }).fill("新的输入");
    releaseStaleRead.resolve();
    await waitFor(() => retiredReadSettled, Boolean, 5000);
    assert.equal(await newer.getByRole("textbox", { name: "新清单名称" }).inputValue(), "新的输入");
    assert.equal(await newer.getByRole("button", { name: "继续加入视频" }).count(), 0);
    await newer.getByRole("button", { name: "关闭" }).click();

    await recover.click();
    await recoveryDialog.getByText("暂未查到原清单，可稍后核对。", { exact: true }).waitFor();
    assert.equal(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key))[0].key, pendingKey), creationKey);
    await recoveryDialog.getByRole("button", { name: "重新核对" }).click();
    await recoveryDialog.getByText("重启后核对 · 待加入：待加入的原视频").waitFor();
    assert.deepEqual(writes, ["POST"], "readback does not add the missing member by itself");
    assert.deepEqual(reads.at(-1), { key: creationKey, videoId: record.videoId, owner: "guest" });
    await recoveryDialog.getByRole("button", { name: "继续加入视频" }).click();
    await recoveryDialog.getByText("Failed to fetch", { exact: true }).waitFor();
    assert.deepEqual(writes, ["POST", "PUT"]);
    assert.deepEqual([...fixtureCollections.get(created.id).videoIds], [record.videoId]);

    await page.evaluate(key => localStorage.setItem(key, "different-revision"), accountRevisionKey);
    await page.reload();
    await page.locator(".short-video-card .short-video-thumb-open").first().waitFor();
    assert.equal(await recover.isVisible(), false, "another account revision does not see the saved receipt");
    await page.evaluate(key => localStorage.removeItem(key), accountRevisionKey);
    await page.reload();
    await recover.click();
    await recoveryDialog.getByText("重启后核对 · 视频已在清单中").waitFor();
    assert.deepEqual(writes, ["POST", "PUT"], "readback confirms the joined video without resending the write");
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), pendingKey), null);
    console.log("Short-video collection reload recovery passed (create and membership receipt loss, explicit add, account scope, and retired dialog).");
  } finally {
    releaseStaleRead.resolve();
    await page.close();
  }
}

async function verifyShortVideoCollections(browser) {
  fixtureCollections.clear();
  fixtureCollectionSequence = 0;
  fixtureCollectionDetailRequests.length = 0;
  fixtureCollectionPageRequests.length = 0;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${baseUrl}/short-videos`, { waitUntil: "domcontentloaded" });
    const firstCard = page.locator(".short-video-card .short-video-thumb-open").first();
    await firstCard.waitFor({ state: "visible", timeout: 30000 });
    await firstCard.click();
    const rail = shortVideoPlayerRail(page);
    const more = rail.locator(".short-video-rail-button.is-more");
    await openShortVideoCollectionPicker(page, more);
    let picker = page.locator(".short-video-collection-picker");
    await picker.waitFor({ state: "visible", timeout: 5000 });
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached", timeout: 5000 });

    const authorButton = rail.locator(".short-video-rail-button.is-author");
    await authorButton.click();
    const authorPanel = page.getByRole("dialog", { name: "作者作品" });
    await authorPanel.locator(".short-video-follow-button").waitFor({ state: "visible" });
    await authorPanel.getByRole("button", { name: "内容线索", exact: true }).waitFor({ state: "visible" });
    await authorPanel.getByRole("button", { name: "关闭", exact: true }).click();
    await authorPanel.waitFor({ state: "detached" });

    await openShortVideoCollectionPicker(page, more);
    picker = page.locator(".short-video-collection-picker");
    await picker.waitFor({ state: "visible", timeout: 5000 });
    await picker.locator('input[name="collectionName"]').fill("E2E 稍后看");
    await picker.locator('button[type="submit"]').click();
    await picker.waitFor({ state: "detached", timeout: 5000 });

    await page.goBack();
    await page.locator(".short-video-collection-sidebar").waitFor({ state: "visible", timeout: 30000 });
    const collection = page.locator(".short-video-collection-sidebar-item", { hasText: "E2E 稍后看" });
    await collection.waitFor({ state: "visible", timeout: 5000 });
    const feedBeforeCollection = await page.evaluate(() => {
      window.scrollTo(0, 420);
      return {
        cardCount: document.querySelectorAll(".short-video-grid .short-video-card").length,
        scrollY: window.scrollY,
      };
    });
    await collection.evaluate((element) => element.click());
    await page.waitForURL(/\/short-videos\/collections\/svc_fixture_1$/u, { timeout: 5000 });
    assert.equal(await collection.getAttribute("aria-current"), "page", "the active collection must be exposed through aria-current");
    await page.locator(".short-video-collection-back").click();
    await page.waitForURL((url) => url.pathname === "/short-videos" && !url.searchParams.has("source"), { timeout: 5000 });
    const restoredFeed = await waitFor(
      () => page.evaluate(() => ({
        cardCount: document.querySelectorAll(".short-video-grid .short-video-card").length,
        scrollY: window.scrollY,
      })),
      (value) => value.cardCount === feedBeforeCollection.cardCount && (!feedBeforeCollection.scrollY || value.scrollY > 0),
      5000
    );
    assert.equal(restoredFeed.cardCount, feedBeforeCollection.cardCount, "collection back must restore the captured feed data/DOM window");

    await collection.evaluate((element) => element.click());
    await page.waitForURL(/\/short-videos\/collections\/svc_fixture_1$/u, { timeout: 5000 });
    await page.evaluate(() => {
      history.pushState({}, "", "/short-videos?source=authors");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.locator(".short-video-author-index-card-main").first().waitFor({ state: "visible", timeout: 30000 });
    assert.equal(new URL(page.url()).searchParams.get("source"), "authors");
    assert.equal(await page.locator('.short-video-source-tab[data-source="authors"]').getAttribute("aria-pressed"), "true", "collection-to-authors navigation must not be overwritten by an old feed snapshot");

    await page.goto(`${baseUrl}/short-videos`, { waitUntil: "domcontentloaded" });
    await page.locator(".short-video-collection-sidebar").waitFor({ state: "visible", timeout: 30000 });
    await page.locator(".short-video-collection-sidebar-item", { hasText: "E2E 稍后看" }).click();
    await page.waitForURL(/\/short-videos\/collections\/svc_fixture_1$/u, { timeout: 5000 });
    const remove = page.locator('.short-video-collection-remove[data-video-id="fixture-video-fixture-author-1"]');
    const actualRemove = remove.or(page.locator(".short-video-collection-remove").first());
    await actualRemove.waitFor({ state: "visible", timeout: 5000 });
    await actualRemove.click();
    await page.locator(".short-video-empty", { hasText: "这个清单还没有视频" }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(fixtureCollections.get("svc_fixture_1")?.videoIds.size, 0, "Chromium remove must persist through the collection API fixture");

    seedDeepCollection();
    await page.goto(`${baseUrl}/short-videos/collections/svc_deep`, { waitUntil: "domcontentloaded" });
    await page.locator(".short-video-collection-load-more").waitFor({ state: "visible", timeout: 30000 });
    await page.locator(".short-video-collection-load-more").click();
    await waitFor(() => page.locator("[data-collection-video-id]").count(), (count) => count === 60, 10000);
    assert.ok(fixtureCollectionPageRequests.some((requestUrl) => new URL(requestUrl).searchParams.has("cursor")), "Web collection pagination must advance with nextCursor");
    const returnCard = page.locator('[data-collection-video-id="fixture-deep-55"] .short-video-thumb-open');
    await page.evaluate(() => window.scrollTo(0, Math.max(500, document.documentElement.scrollHeight - window.innerHeight - 160)));
    const collectionScroll = await page.evaluate(() => window.scrollY);
    await returnCard.click();
    await page.locator('.short-video-reel-panel.is-current[data-video-id="fixture-deep-55"]').waitFor({ state: "visible", timeout: 10000 });
    await page.locator(".short-video-close").click();
    await page.waitForURL(/\/short-videos\/collections\/svc_deep$/u, { timeout: 5000 });
    const restoredCollection = await waitFor(
      () => page.evaluate(() => ({
        count: document.querySelectorAll("[data-collection-video-id]").length,
        scrollY: window.scrollY,
      })),
      (value) => value.count === 60 && (!collectionScroll || value.scrollY > 0),
      5000
    );
    assert.equal(restoredCollection.count, 60, "collection video back must restore all cursor-appended rows");

    await page.goto(`${baseUrl}/short-videos/collections/svc_deep/videos/fixture-deep-58`, { waitUntil: "domcontentloaded" });
    await page.locator('.short-video-reel-panel.is-current[data-video-id="fixture-deep-58"]').waitFor({ state: "visible", timeout: 30000 });
    assert.ok(fixtureCollectionDetailRequests.includes("svc_deep:fixture-deep-58"), "deep members beyond the first 48 rows must use the membership detail API");
    const directHistoryLength = await page.evaluate(() => history.length);
    await page.locator(".short-video-close").click();
    await page.waitForURL(/\/short-videos\/collections\/svc_deep$/u, { timeout: 5000 });
    assert.equal(await page.evaluate(() => history.length), directHistoryLength, "direct collection deep-link return must replace instead of pushing history");

    await page.goto(`${baseUrl}/short-videos/collections/svc_deep/videos/fixture-outsider`, { waitUntil: "domcontentloaded" });
    await waitFor(
      () => page.locator("#workGrid").innerText().catch(() => ""),
      (text) => text.includes("outside this collection"),
      30000
    );
    assert.equal(await page.locator(".short-video-reel-panel.is-current").count(), 0, "an outsider must never render from a global detail stub");
  } finally {
    await page.close();
  }
}

async function waitFor(read, condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let value;
  do {
    value = await read();
    if (condition(value)) return value;
    await delay(120);
  } while (Date.now() < deadline);
  throw new Error("browser condition did not become true before timeout");
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  ].filter(Boolean);
  const executable = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executable) throw new Error("Chrome or Edge is required for verify:browser-behavior; set CHROME_PATH when it is installed elsewhere");
  return executable;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fixtureApi(url, request = {}) {
  if (url.pathname === "/api/library") {
    const western = url.searchParams.get("scope") === "western";
    const people = western
      ? [{ id: "western-person", name: "Western Star", isWestern: true, workCount: 2, sourceCount: 1 }]
      : [{ id: "main-person", name: "测试女优", isWestern: false, workCount: 3, sourceCount: 1, actorProfile: { displayName: "测试女优", gender: "female", avatarUrl: "/media/person/main-person/avatar" } }];
    return {
      access: { mode: "loopback" },
      availableRoots: [],
      people,
      totals: { infoFiles: 0, people: people.length, videos: western ? 2 : 3, works: western ? 2 : 3 },
      user: { favoriteCount: 0, historyCount: 0 },
      works: []
    };
  }
  const personDetail = /^\/api\/people\/([^/]+)$/.exec(url.pathname);
  if (personDetail) {
    fixturePersonDetailRequests.push(`${url.pathname}${url.search}`);
    const western = url.searchParams.get("scope") === "western";
    const name = western ? "Western Star" : "测试女优";
    return {
      categories: [
        { value: "censored", label: "番号", count: western ? 0 : 3 },
        { value: "western", label: "欧美", count: western ? 2 : 0 },
        { value: "fc2", label: "FC2", count: 0 },
        { value: "anime", label: "动漫", count: 0 }
      ],
      count: 0,
      facets: { all: 0 },
      filmographyCount: western ? 2 : 3,
      person: { id: decodeURIComponent(personDetail[1]), name, isWestern: western, workCount: western ? 2 : 3 },
      total: 0,
      works: [],
      year: "all",
      years: [{ value: "all", label: "全部年份", count: 0 }]
    };
  }
  if (url.pathname === "/api/favorites") {
    fixtureFanhaoCollectionRequests.push(`${url.pathname}${url.search}`);
    return {
      count: 0,
      facets: { all: 0 },
      folders: [{ id: "default", name: "默认收藏", count: 0, createdAt: "" }],
      limit: Number(url.searchParams.get("limit") || 0),
      offset: Number(url.searchParams.get("offset") || 0),
      selectedFolderId: url.searchParams.get("folder") || "all",
      total: 0,
      works: []
    };
  }
  if (url.pathname === "/api/works") {
    fixtureFanhaoCollectionRequests.push(`${url.pathname}${url.search}`);
    return { count: 0, facets: { all: 0 }, total: 0, works: [] };
  }
  if (url.pathname === "/api/health") return { ok: true };
  if (url.pathname === "/api/short-videos/collections") {
    if (request.method === "POST") {
      const id = `svc_fixture_${++fixtureCollectionSequence}`;
      const collection = { id, name: String(request.body?.name || ""), itemCount: 0, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
      fixtureCollections.set(id, { collection, videoIds: new Set() });
      return { collection };
    }
    return { collections: [...fixtureCollections.values()].map((entry) => ({ ...entry.collection, itemCount: entry.videoIds.size })), total: fixtureCollections.size };
  }
  const collectionVideos = /^\/api\/short-videos\/collections\/([^/]+)\/videos$/.exec(url.pathname);
  if (collectionVideos) {
    const entry = fixtureCollections.get(decodeURIComponent(collectionVideos[1]));
    if (!entry) throw fixtureHttpError(404, "fixture collection not found");
    fixtureCollectionPageRequests.push(url.toString());
    const cursor = String(url.searchParams.get("cursor") || "");
    const start = cursor ? Number(/^cursor-(\d+)$/.exec(cursor)?.[1] || -1) : 0;
    if (start < 0) throw fixtureHttpError(400, "fixture collection cursor invalid");
    const limit = Math.max(1, Math.min(120, Number(url.searchParams.get("limit") || 48)));
    const allVideoIds = [...entry.videoIds];
    const pageVideoIds = allVideoIds.slice(start, start + limit);
    const videos = pageVideoIds.map((id) => fixtureVideo(id));
    const hasMore = start + videos.length < allVideoIds.length;
    return {
      collection: { ...entry.collection, itemCount: allVideoIds.length },
      videos,
      count: videos.length,
      total: allVideoIds.length,
      limit,
      cursor: cursor || null,
      hasMore,
      nextCursor: hasMore ? `cursor-${start + videos.length}` : null
    };
  }
  const collectionVideo = /^\/api\/short-videos\/collections\/([^/]+)\/videos\/([^/]+)$/.exec(url.pathname);
  if (collectionVideo) {
    const entry = fixtureCollections.get(decodeURIComponent(collectionVideo[1]));
    if (!entry) throw fixtureHttpError(404, "fixture collection not found");
    const videoId = decodeURIComponent(collectionVideo[2]);
    if (request.method === "DELETE") {
      const removed = entry.videoIds.delete(videoId);
      return { removed, collectionId: entry.collection.id, videoId };
    }
    if (request.method === "GET") {
      fixtureCollectionDetailRequests.push(`${entry.collection.id}:${videoId}`);
      const videoIds = [...entry.videoIds];
      const index = videoIds.indexOf(videoId);
      if (index < 0) throw fixtureHttpError(404, "fixture video is outside this collection");
      const previous = index > 0 ? fixtureVideo(videoIds[index - 1]) : null;
      const next = index + 1 < videoIds.length ? fixtureVideo(videoIds[index + 1]) : null;
      return {
        collection: { ...entry.collection, itemCount: videoIds.length },
        video: fixtureVideo(videoId),
        prevId: previous?.id || "",
        nextId: next?.id || "",
        prevVideo: previous,
        nextVideo: next
      };
    }
    const before = entry.videoIds.size;
    entry.videoIds.add(videoId);
    return { added: entry.videoIds.size > before, collectionId: entry.collection.id, videoId, addedAt: "2026-01-02T00:00:00.000Z" };
  }
  if (url.pathname === "/api/short-videos/authors") {
    const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
    const limit = Math.max(1, Number(url.searchParams.get("limit") || 96));
    const all = Array.from({ length: 480 }, (_, index) => ({
      secUid: `fixture-author-${index + 1}`,
      name: `作者 ${index + 1}`,
      count: 480 - index,
      avatarUrl: ""
    }));
    const authors = all.slice(offset, offset + limit);
    return { authors, total: all.length, scopeTotal: all.length, hasMore: offset + authors.length < all.length };
  }
  if (url.pathname.startsWith("/api/short-videos/authors/resolve")) {
    const secUid = url.searchParams.get("mention") || "fixture-author-1";
    return { author: { secUid, name: secUid.replace("fixture-author-", "作者 "), count: 1 } };
  }
  if (url.pathname === "/api/short-videos") {
    const author = url.searchParams.get("author") || "fixture-author-1";
    const videos = author !== "all"
      ? [fixtureVideo(`fixture-video-${author}`, author)]
      : Array.from({ length: 60 }, (_, index) => fixtureVideo(`fixture-feed-${String(index + 1).padStart(2, "0")}`));
    return { videos, total: videos.length, hasMore: false };
  }
  const detail = /^\/api\/short-videos\/([^/]+)$/.exec(url.pathname);
  if (detail) {
    const video = fixtureVideo(decodeURIComponent(detail[1]));
    return { video, prevId: "", nextId: "", neighbors: { previous: [], next: [] } };
  }
  return {};
}

function seedDeepCollection() {
  fixtureCollections.set("svc_deep", {
    collection: {
      id: "svc_deep",
      name: "深链清单",
      itemCount: 60,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z"
    },
    videoIds: new Set(Array.from({ length: 60 }, (_, index) => `fixture-deep-${String(index).padStart(2, "0")}`))
  });
}

function fixtureHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function fixtureVideo(id, author = "fixture-author-1") {
  return {
    id,
    author: { secUid: author, name: author.replace("fixture-author-", "作者 "), count: 1 },
    title: "浏览器行为测试视频",
    media: "video",
    mediaType: "video",
    coverUrl: "/fixture-cover.svg",
    streamUrl: `/media/short-video/${encodeURIComponent(id)}`,
    publishedAt: "2026-01-01T00:00:00.000Z",
    actions: {},
    stats: {}
  };
}

async function readFixtureJson(request) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method || "")) return {};
  let text = "";
  for await (const chunk of request) text += chunk;
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

function sendJson(response, body, status = 200) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function contentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return {
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".webmanifest": "application/manifest+json"
  }[extension] || "text/html; charset=utf-8";
}
