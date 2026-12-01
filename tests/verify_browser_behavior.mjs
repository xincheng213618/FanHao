import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { verifyAndroidNavigationRestoration } from "./fixtures/android-navigation-browser.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.FANHAO_BROWSER_TEST_PORT || 0);
const suppliedBaseUrl = String(process.env.FANHAO_BROWSER_TEST_BASE_URL || "").trim();
const ownedServer = suppliedBaseUrl ? null : await startFixtureServer(port);
const fixturePort = Number(ownedServer?.address()?.port || 0);
const baseUrl = suppliedBaseUrl || `http://127.0.0.1:${fixturePort}`;
let delayedAuthorDetail = null;
const delayedNovelRequests = [];
let delayedNovelCollection = null;
let fixtureNovelCollectionRequests = 0;
let fixtureNovelSummaryRequests = 0;
const fixtureCollections = new Map();
let fixtureCollectionSequence = 0;
const fixtureCollectionDetailRequests = [];
const fixtureCollectionPageRequests = [];
const fixtureFanhaoCollectionRequests = [];
const fixturePersonDetailRequests = [];
const authorCardSelector = ".short-video-author-index-card-main";
const shortVideoSortControl = '.short-video-delete-actions > .short-video-sort-control:not(.short-video-deleted-control) > select';
const shortVideoSearchInput = '[data-short-video-search-input]';

try {
  await waitForHealth(baseUrl);
  const browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  try {
    if (process.argv.includes("--android-manga")) {
      await verifyAndroidMangaAddLifecycle(browser);
      await verifyAndroidMangaTaskNotices(browser);
      await verifyAndroidMangaReadingProgress(browser);
      if (!suppliedBaseUrl) await verifyAndroidMangaReadingOwners(browser);
    } else if (process.argv.includes("--android-manga-reading-owners")) {
      assert(!suppliedBaseUrl, "manga reading ownership checks require their own private fixture server");
      await verifyAndroidMangaReadingOwners(browser);
    } else if (process.argv.includes("--android-person-first")) {
      await verifyAndroidPersonFirstLibraries(browser);
      await verifyAndroidPersonWorkSearch(browser);
    } else if (process.argv.includes("--short-video-feed-window")) {
      assert(!suppliedBaseUrl, "short-video feed window checks require their own private fixture server");
      await verifyShortVideoFeedWindow(browser);
      await verifyShortVideoFeedWindowNegative(browser);
    } else if (process.argv.includes("--short-video-controls")) {
      assert(!suppliedBaseUrl, "short-video control checks require their own private fixture server");
      await verifyShortVideoControls(browser);
      await verifyShortVideoFeedWindow(browser);
      await verifyShortVideoFeedWindowNegative(browser);
      await verifyShortVideoSearchHints(browser);
      await verifyShortVideoSearchOverlap(browser);
      await verifyShortVideoSearchRetry(browser);
      await verifyShortVideoControlsNegative(browser);
    } else if (process.argv.includes("--short-video-search-hints")) {
      assert(!suppliedBaseUrl, "short-video search checks require their own private fixture server");
      await verifyShortVideoSearchHints(browser);
      await verifyShortVideoSearchOverlap(browser);
    } else if (process.argv.includes("--short-video-collections")) {
      assert(!suppliedBaseUrl, "short-video collection checks require their own private fixture server");
      await verifyShortVideoCollectionPickerBatch(browser);
      await verifyShortVideoCollections(browser);
    } else if (process.argv.includes("--fanhao-rankings-entry")) {
      assert(!suppliedBaseUrl, "rankings entry checks require their own private fixture server");
      await verifyFanhaoRankingsEntry(browser);
      await verifyFanhaoRankingsEntryOwnership(browser);
      const app = await fs.promises.readFile(path.join(root, "public/app.js"), "utf8");
      const startup = 'const cancelRankingEntry = initialRoute.view === "rankings" ? rankingPage.prefetchEntry() : null;';
      assert.equal(app.split(startup).length, 2, "the cold rankings negative must change one startup hook");
      await assert.rejects(() => verifyFanhaoRankingsEntry(browser, { appSource: app.replace(startup, "const cancelRankingEntry = null;") }),
        { name: "AssertionError", message: /rankings reads must overlap cold library metadata/ });
    } else if (process.argv.includes("--android-short-video-actions")) {
      await verifyAndroidCollectionRefresh(browser);
      await verifyAndroidCollectionManagement(browser);
      await verifyAndroidCollectionStackReturn(browser);
      await verifyAndroidCollectionPaging(browser);
      await verifyAndroidNativeActionCardRefresh(browser);
      await verifyAndroidRestartActionConvergence(browser);
    } else if (process.argv.includes("--short-video-search")) {
      await verifyShortVideoControls(browser);
      await verifyShortVideoSearchHints(browser);
      if (!suppliedBaseUrl) await verifyShortVideoSearchRetry(browser);
      await verifyAndroidCollectionPaging(browser);
      await verifyAndroidNativeActionCardRefresh(browser);
      await verifyAndroidRestartActionConvergence(browser);
    } else if (process.argv.includes("--fanhao-search-suggestions")) {
      await verifyFanhaoSearchSuggestions(browser);
    } else if (process.argv.includes("--web-only")) {
      await verifyFanhaoSearchSuggestions(browser);
      await verifyFanhaoRequestLifecycle(browser);
      await verifyWebSurfaceBehavior(browser);
    } else {
    await verifyFanhaoSearchSuggestions(browser);
    await verifyFanhaoRequestLifecycle(browser);
    if (process.argv.includes("--fanhao-requests") && !suppliedBaseUrl) {
      await verifyFanhaoSearchPaginationWork(browser);
      await verifyFanhaoRankingsEntry(browser);
      await verifyFanhaoRankingsEntryOwnership(browser);
    }
    if (!process.argv.includes("--fanhao-requests")) {
    await verifyAndroidNavigationRestoration(browser, baseUrl, fixtureApi);
    await verifyAndroidMangaAddLifecycle(browser);
    await verifyAndroidMangaTaskNotices(browser);
    await verifyAndroidMangaReadingProgress(browser);
    if (!suppliedBaseUrl) await verifyAndroidMangaReadingOwners(browser);
    await verifyWebSurfaceBehavior(browser);
    await verifyAndroidStartupSurface(browser);
    await verifyAndroidOfflineStartup(browser);
    await verifyAndroidReconnectFlow(browser);
    await verifyAndroidUpdateLifecycle(browser);
    await verifyAndroidAppConfirmation(browser);
    await verifyAndroidPersonFirstLibraries(browser);
    await verifyAndroidPersonWorkSearch(browser);
    await verifyAndroidPhotoCatalog(browser);
    await verifyAuthorIndexReturn(browser);
    await verifyAuthorReturnDiscardsDelayedDetail(browser);
    await verifyAuthorReturnDiscardsDelayedError(browser);
    await verifyDirectAuthorDeepLink(browser);
    await verifyAndroidCollectionPicker(browser);
    await verifyAndroidCollectionRefresh(browser);
    await verifyAndroidCollectionManagement(browser);
    await verifyAndroidCollectionStackReturn(browser);
    await verifyAndroidCollectionPaging(browser);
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
  console.log(process.argv.includes("--short-video-controls")
    ? "Short-video Web controls passed (3 native control profiles, virtual feed scrolling, source lifecycle, search hints and negative controls)."
    : process.argv.includes("--android-manga")
    ? "Android manga browser behavior checks passed (9 add, 9 task-notice, 13 reading-progress profiles)."
    : process.argv.includes("--web-only")
    ? "Web browser behavior checks passed (FanHao, standalone styles, novel library, gallery)."
    : "Executable browser behavior checks passed.");
} finally {
  if (ownedServer) await stopServer(ownedServer);
}

async function verifyWebSurfaceBehavior(browser) {
  await verifyStandaloneStyles(browser);
  await verifyNovelLibraryIntent(browser);
  await verifyNovelLibraryAppendRecovery(browser);
  await verifyNovelCardAccessibility(browser);
  await verifyNovelRankingClampHistory(browser);
  await verifyNovelManageExitStopsPolling(browser);
  await verifyMobileGallery(browser);
}

async function verifyShortVideoSearchHints(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  let release;
  let arrived;
  const pending = new Promise((resolve) => { release = resolve; });
  const requested = new Promise((resolve) => { arrived = resolve; });
  try {
    await page.route((url) => url.pathname === "/api/short-videos", async (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        videos: [fixtureVideo("search-hints-video")], total: 1, hasMore: false,
        source: "all", query: url.searchParams.get("q"), users: [], usersTotal: 0
      }) });
    });
    await page.route((url) => url.pathname === "/api/short-videos/authors", async (route) => {
      arrived();
      await pending;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        authors: [{ secUid: "search-hint-author", name: "延迟用户提示", count: 1 }], total: 1, hasMore: false
      }) });
    });
    await page.goto(`${baseUrl}/short-videos?source=all&q=search-hints`, { waitUntil: "domcontentloaded" });
    await requested;
    await page.locator(".short-video-grid").waitFor({ state: "visible", timeout: 5000 });
    assert(requests.length > 0 && requests.every((url) => url.searchParams.get("users") === "0"), "video requests must skip the embedded author aggregate");
    await page.evaluate(() => { globalThis.__searchHintsGrid = document.querySelector(".short-video-grid"); });
    assert((await page.locator(".short-video-aggregate-results").textContent()).includes("正在读取用户"), "pending hints must have their own loading state while video results are visible");
    release();
    await page.locator(".short-video-search-user-card", { hasText: "延迟用户提示" }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await page.evaluate(() => globalThis.__searchHintsGrid === document.querySelector(".short-video-grid")), true, "author hints must keep the video grid mounted");
    assert.deepEqual(errors, [], "the deferred hint lifecycle must not cause browser errors");
    console.log("short-video-search: video-first rendering, deferred hints and stable video DOM passed");
  } finally {
    release();
    await page.close();
  }
}

async function verifyShortVideoSearchOverlap(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const requests = { videos: [], users: [] }, errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let releaseRetired;
  const retiredReply = new Promise(resolve => { releaseRetired = resolve; });
  try {
    await page.addInitScript(() => {
      const fetch = window.fetch.bind(window);
      window.__retiredHint = { started: false, aborted: false, settled: false };
      window.fetch = (url, options = {}) => {
        const target = new URL(url, location.href);
        if (target.pathname !== "/api/short-videos/authors" || target.searchParams.get("q") !== "search-retired") return fetch(url, options);
        __retiredHint.started = true;
        const { signal, ...ignoringAbort } = options;
        signal?.addEventListener("abort", () => { __retiredHint.aborted = true; }, { once: true });
        return fetch(url, ignoringAbort).then(async response => {
          await response.clone().json();
          __retiredHint.settled = true;
          return response;
        });
      };
    });
    for (const [kind, endpoint] of [["videos", "/api/short-videos"], ["users", "/api/short-videos/authors"]]) {
      await page.route(url => url.pathname === endpoint, async route => {
        const url = new URL(route.request().url());
        const query = url.searchParams.get("q");
        const read = { start: performance.now(), url };
        requests[kind].push(read);
        if (query === "search-retired" && kind === "users") await retiredReply;
        else if (query === "search-overlap") await new Promise(resolve => setTimeout(resolve, 250));
        read.release = performance.now();
        const body = kind === "videos"
          ? { videos: [fixtureVideo(`${query}-video`)], total: 1, hasMore: false, source: "all", query }
          : { authors: [{ secUid: `${query}-author`, name: query === "search-overlap" ? "并行用户提示" : query, count: 1 }], total: 1, hasMore: false };
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      });
    }
    await page.goto(`${baseUrl}/short-videos?source=all&q=search-overlap`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => {
      const card = document.querySelector(".short-video-search-user-card");
      return card?.getBoundingClientRect().height && getComputedStyle(card).visibility === "visible";
    });
    assert.deepEqual([requests.videos.length, requests.users.length], [1, 1]);
    const [videos] = requests.videos, [users] = requests.users;
    const elapsed = instant => Math.round(instant - videos.start);
    console.log(`MEASURE short video search overlap: ${JSON.stringify({ usersStartMs: elapsed(users.start), videosReleaseMs: elapsed(videos.release), usersReleaseMs: elapsed(users.release), userCardVisibleMs: elapsed(performance.now()) })}`);
    assert(users.start < videos.release, "matching users must start before the first video list response");
    assert.equal(videos.url.searchParams.get("users"), "0");
    assert.equal(users.url.searchParams.get("q"), "search-overlap");
    assert.equal(users.url.searchParams.get("limit"), "6");
    assert.match(await page.locator(".short-video-search-user-card").textContent(), /并行用户提示/);
    const input = page.locator(shortVideoSearchInput);
    await input.fill("search-retired"); await input.press("Enter");
    await page.locator('.short-video-card[data-video-id="search-retired-video"]').waitFor();
    await page.waitForFunction(() => __retiredHint.started);
    await input.fill("search-current"); await input.press("Enter");
    await page.locator(".short-video-search-user-card", { hasText: "search-current" }).waitFor();
    const currentGrid = await page.locator(".short-video-grid").elementHandle();
    releaseRetired();
    await page.waitForFunction(() => __retiredHint.settled);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => __retiredHint.aborted), true, "the obsolete lookup must receive cancellation");
    assert.equal(await page.locator(".short-video-search-user-card", { hasText: "search-retired" }).count(), 0, "an obsolete reply must not replace current hints even if transport ignores cancellation");
    assert.equal(await currentGrid.evaluate(grid => grid === document.querySelector(".short-video-grid")), true);
    assert.deepEqual(errors, []);
  } finally { releaseRetired(); await page.close(); }
}

async function verifyFanhaoRankingsEntry(browser, { appSource } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const paths = ["/api/library", "/api/rankings", "/api/rankings/top"], reads = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    if (appSource) await page.route(url => url.pathname === "/app.js", route => route.fulfill({ contentType: "text/javascript", body: appSource }));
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
        { ltx: true, ltxLocal: true, embeddedChinese: true, uncensored: true, hasSidecar: true, hasChineseSidecar: true, quality4k: true },
        { ltx: true, hasSidecar: true, quality1080p: true },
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

    await page.setViewportSize({ width: 2560, height: 1000 });
    await markedCover.scrollIntoViewIfNeeded();
    const { gridWidth, gap, columns } = await page.locator("#workGrid").evaluate((grid) => {
      const style = getComputedStyle(grid);
      return { gridWidth: grid.clientWidth, gap: parseFloat(style.columnGap), columns: style.gridTemplateColumns.split(" ").length };
    });
    assert(columns < Math.floor((gridWidth + gap) / (248 + gap)), "wide screens must fit fewer standard cards than before");
    const unrankedCover = page.locator('.work-card[data-work-id="cold-rank-1"] .work-cover');
    await page.mouse.move(0, 0);
    const desktopCover = await unrankedCover.boundingBox();
    const firstBadge = await unrankedCover.locator(".cover-marker").first().boundingBox();
    assert(firstBadge && desktopCover && Math.abs(firstBadge.x - desktopCover.x - 8) < 1,
      "hidden actions must leave no gap before the visible badges");
    const inactiveMarker = unrankedCover.locator(".local-marker-button");
    const inactiveFavorite = unrankedCover.locator(".favorite-button");
    assert.equal(await inactiveMarker.evaluate((button) => getComputedStyle(button).opacity), "0");
    assert.equal(await inactiveFavorite.evaluate((button) => getComputedStyle(button).opacity), "0");
    await unrankedCover.hover();
    assert.equal(await inactiveMarker.evaluate((button) => getComputedStyle(button).opacity), "1");
    assert.equal(await inactiveFavorite.evaluate((button) => getComputedStyle(button).opacity), "1");
    const [hoveredCover, rightMarker, rightFavorite, hoveredBadge] = await unrankedCover.evaluate((cover) => [
      cover, cover.querySelector(".local-marker-button"), cover.querySelector(".favorite-button"), cover.querySelector(".cover-marker")
    ].map((element) => element.getBoundingClientRect().toJSON()));
    assert(Math.abs(hoveredCover.right - rightMarker.right - 8) < 1 && Math.abs(rightFavorite.right + 4 - rightMarker.left) < 1,
      `inactive actions must share the top-right corner on hover: ${JSON.stringify({ hoveredCover, rightMarker, rightFavorite })}`);
    assert.equal(hoveredBadge.left - hoveredCover.left, firstBadge.x - desktopCover.x);
    await page.mouse.move(0, 0);
    await unrankedCover.locator(".work-card-main").focus();
    assert.equal(await inactiveMarker.evaluate((button) => getComputedStyle(button).opacity), "1", "keyboard focus must reveal the actions");
    await unrankedCover.locator(".work-card-main").blur();
    assert.equal(await markedCover.locator(".work-cover-top > :first-child").textContent(), "TOP 1");
    const rankingCover = await markedCover.boundingBox();
    const qualityBadge = await markedCover.locator(".cover-quality").boundingBox();
    assert(qualityBadge && rankingCover && Math.abs(rankingCover.x + rankingCover.width - qualityBadge.x - qualityBadge.width - 8) < 1
      && Math.abs(qualityBadge.y - rankingCover.y - 8) < 1, "4K must occupy the top-right corner");
    const ratingColor = await markedCover.locator(".cover-rating").evaluate((badge) => getComputedStyle(badge).color);
    assert.equal(ratingColor, "rgb(255, 208, 99)");
    const badgeColors = await markedCover.locator(".cover-marker, .cover-quality, .local-marker-button").evaluateAll((badges) =>
      badges.map((badge) => getComputedStyle(badge).color));
    assert(badgeColors.every((color) => color === ratingColor), "upper badge text must match the rating yellow");
    const activeMarker = markedCover.locator(".local-marker-button.active");
    const markerBackground = await markedCover.locator(".cover-marker").first().evaluate((badge) => getComputedStyle(badge).backgroundColor);
    assert.equal(await activeMarker.evaluate((badge) => getComputedStyle(badge).backgroundColor), markerBackground);
    await activeMarker.hover();
    assert.equal(await activeMarker.evaluate((badge) => getComputedStyle(badge).backgroundColor), markerBackground);
    const favoriteNextToQuality = await markedCover.locator(".favorite-button").boundingBox();
    assert(favoriteNextToQuality && Math.abs(favoriteNextToQuality.x + favoriteNextToQuality.width + 4 - qualityBadge.x) < 1,
      "hover actions must sit beside the 4K badge");

    await page.setViewportSize({ width: 320, height: 800 });
    await page.locator("#workCardSize").selectOption("compact");
    await markedCover.scrollIntoViewIfNeeded();
    const [image, topOverlay, bottomOverlay] = await markedCover.evaluate(cover => (
      ["img", ".work-cover-top", ".work-cover-bottom"].map(selector => cover.querySelector(selector).getBoundingClientRect().toJSON())
    ));
    assert(image.top <= topOverlay.top && topOverlay.bottom <= bottomOverlay.top && bottomOverlay.bottom <= image.bottom,
      `compact cards must leave room for the markers, ranking, controls and rating: ${JSON.stringify({ image, topOverlay, bottomOverlay })}`);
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
        await page.getByText("正在加载排行榜", { exact: true }).waitFor();
        const tab = page.locator('[data-view="favorites"]');
        if (!await tab.isVisible()) await page.locator("#fanhaoNavigationButton").click();
        await tab.click();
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

async function captureShortControl(page, selector) {
  const control = await page.locator(selector).elementHandle();
  assert(control, `native control must exist: ${selector}`);
  await page.evaluate(({ selector, inputSelector }) => {
    const control = document.querySelector(selector), input = document.querySelector(inputSelector);
    const chain = [];
    for (let node = control; node; node = node.parentElement) chain.push(node);
    const probe = globalThis.__shortControlProbe = { control, input, chain, parents: chain.map(node => node.parentNode),
      options: [...control.options], blur: 0, removed: 0 };
    control.addEventListener('blur', () => probe.blur++);
    new MutationObserver(records => {
      for (const record of records) for (const node of record.removedNodes) {
        if (node.nodeType === 1 && chain.some(ancestor => node === ancestor || node.contains(ancestor))) probe.removed++;
      }
    }).observe(document.body, { childList: true, subtree: true });
  }, { selector, inputSelector: shortVideoSearchInput });
  return control;
}

async function assertShortControlRetained(page, selector, { focus = true, raw } = {}) {
  const actual = await page.evaluate(selector => {
    const probe = globalThis.__shortControlProbe, live = document.querySelector(selector);
    return { connected: probe.control.isConnected && probe.control === live,
      ancestry: probe.chain.every((node, index) => node.isConnected && node.parentNode === probe.parents[index]),
      options: probe.options.every((option, index) => option === live?.options[index]),
      removed: probe.removed, blur: probe.blur, focused: document.activeElement === probe.control,
      inputRetained: probe.input?.isConnected && probe.input === document.querySelector('[data-short-video-search-input]'),
      raw: probe.input?.value };
  }, selector);
  assert.equal(actual.connected && actual.ancestry, true, 'filter completion must retain the original native control and every ancestor');
  assert.equal(actual.options, true, 'filter completion must retain every original option node');
  assert.equal(actual.removed, 0, 'a retained control ancestor must never be detached during accepted rendering');
  assert.equal(actual.inputRetained, true, 'same-scope results must keep the original search form and input');
  if (focus) {
    assert.equal(actual.focused, true, 'same-scope results must preserve native control focus');
    assert.equal(actual.blur, 0, 'same-scope results must not blur the native control');
  }
  if (raw !== undefined) assert.equal(actual.raw, raw, 'accepted results must retain unsubmitted raw search text');
}

async function shortControlFixture(browser, { bundle } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const reads = [], mutations = [], errors = [], gates = [];
  let responseNumber = 0, bundleLoads = 0;
  page.on('pageerror', error => errors.push(String(error)));
  if (bundle) await page.route(url => url.pathname === '/short-video-app.min.js', async route => {
    bundleLoads++;
    await route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundle });
  });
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
    await route.fulfill({ status: gate?.failure ? 503 : 200, json: payload }).catch(error => {
      if (!/already handled|Target closed|Invalid InterceptionId|cancel/i.test(String(error))) throw error;
    });
    gate?.finish();
  });
  return { page, reads, errors, mutations, get bundleLoads() { return bundleLoads; },
    hold(match, failure = '', payload) { const gate = { ...shortControlGate(), match, failure, payload, used: false }; gates.push(gate); return gate; },
    async close() { for (const gate of gates) gate.release(); await page.close(); },
    async clean() { assert.deepEqual(mutations, [], 'control browsing must never mutate library data'); assert.deepEqual(errors, [], 'control browsing must not produce page errors'); }
  };
}

async function verifyShortVideoFeedControl(browser, options = {}) {
  const fixture = await shortControlFixture(browser, options), { page, reads } = fixture;
  try {
    const sidebar = fixture.hold(url => url.pathname === '/api/short-videos/collections', '', {
      collections: [{ id: 'control-sidebar', name: 'Private control sidebar', itemCount: 3 }], total: 1
    });
    await page.goto(`${baseUrl}/short-videos?source=all&sort=published`, { waitUntil: 'domcontentloaded' });
    if (options.bundle) assert.equal(fixture.bundleLoads, 1, 'negative must load the in-memory mutated production bundle');
    await page.locator('.short-video-card').first().waitFor();
    const raw = '  unsubmitted V2  ';
    await page.locator(shortVideoSearchInput).fill(raw);
    await page.locator(shortVideoSortControl).focus();
    const control = await captureShortControl(page, shortVideoSortControl);
    const first = fixture.hold(url => url.pathname === '/api/short-videos' && url.searchParams.get('sort') === 'publishedAsc');
    await page.keyboard.press('ArrowDown');
    await shortControlRequest(first);
    await assertShortControlRetained(page, shortVideoSortControl, { raw });
    first.release();
    await page.locator('.short-video-card-title').first().filter({ hasText: 'publishedAsc' }).waitFor();
    await shortControlFrames(page);
    await assertShortControlRetained(page, shortVideoSortControl, { raw });
    await shortControlRequest(sidebar); sidebar.release(); await sidebar.done;
    await page.locator('.short-video-collection-sidebar-item').filter({ hasText: 'Private control sidebar' }).waitFor();
    await shortControlFrames(page);
    await assertShortControlRetained(page, shortVideoSortControl, { raw });
    const firstRead = reads.at(-1);
    assert.equal(firstRead.url.searchParams.get('q'), null, 'raw draft must not become a committed query');
    assert.match(await page.locator('.short-video-home-total').textContent(), new RegExp(String(10 + firstRead.number)));
    assert.equal(new URL(page.url()).searchParams.get('sort'), 'publishedAsc');
    const second = fixture.hold(url => url.pathname === '/api/short-videos' && url.searchParams.get('sort') === 'likes');
    const before = reads.length;
    await control.press('ArrowDown'); await control.press('Enter');
    await shortControlRequest(second);
    assert.equal(reads.length, before + 1, 'the same native select must issue exactly one next-sort request');
    second.release();
    await page.locator('.short-video-card-title').first().filter({ hasText: ':likes:' }).waitFor();
    await shortControlFrames(page);
    await assertShortControlRetained(page, shortVideoSortControl, { raw });
    await page.locator('.short-video-source-tab[data-source="liked"]').click();
    await page.locator('.short-video-card-title').first().filter({ hasText: 'liked:' }).waitFor();
    const oldAll = await page.locator('.short-video-source-tab[data-source="all"]').elementHandle();
    const retiredSort = await page.locator(shortVideoSortControl).elementHandle();
    const stale = fixture.hold(url => url.pathname === '/api/short-videos' && url.searchParams.get('source') === 'all');
    await oldAll.click(); await shortControlRequest(stale);
    const back = fixture.hold(url => url.pathname === '/api/short-videos' && url.searchParams.get('source') === 'liked');
    await page.locator('.short-video-source-tab[data-source="liked"]').click();
    await shortControlRequest(back); back.release();
    await page.locator('.short-video-card-title').first().filter({ hasText: `liked:likes:${reads.at(-1).number}:` }).waitFor();
    const accepted = await page.locator('.short-video-home').elementHandle();
    const acceptedUrl = page.url();
    stale.release(); await stale.done; await shortControlFrames(page);
    assert.equal(await accepted.evaluate(node => node === document.querySelector('.short-video-home')), true, 'late All response must not replace the latest liked home');
    assert.equal(page.url(), acceptedUrl, 'late All response must preserve the accepted liked route');
    assert.equal(new URL(page.url()).searchParams.get('source') || 'liked', 'liked', 'pending source ABA must publish the last source, whose canonical route omits the default liked value');
    await page.locator('.short-video-source-tab[data-source="authors"]').click();
    await page.locator('select[aria-label="作者账号状态筛选"]').waitFor();
    const retiredReads = reads.length;
    await retiredSort.evaluate(node => { node.value = 'duration'; node.dispatchEvent(new Event('change', { bubbles: true })); });
    await oldAll.evaluate(node => node.click()); await shortControlFrames(page);
    assert.equal(reads.length, retiredReads, 'detached sort and source controls must not start reads in a later view');
    if (options.bundle) assert.equal(fixture.bundleLoads, 1, 'negative must run the mutated production bundle');
    await fixture.clean();
  } finally { await fixture.close(); }
}

async function verifyShortVideoFeedWindow(browser, { bundle } = {}) {
  const fixture = await shortControlFixture(browser, { bundle }), { page, reads } = fixture;
  const firstCount = 2400, pageSize = 72, lateOffset = firstCount + pageSize;
  const coverUrl = index => index % 5 === 4 ? "" : "/fixture-cover.svg";
  const videos = (offset, count) => Array.from({ length: count }, (_, index) => ({
    ...fixtureVideo(`feed-window-${offset + index}`), coverUrl: coverUrl(offset + index)
  }));
  const read = (offset, count, hasMore) => {
    const matches = url => url.pathname === "/api/short-videos" && url.searchParams.get("source") === "all"
      && Number(url.searchParams.get("offset")) === offset;
    return fixture.hold(matches, "", { videos: videos(offset, count), total: lateOffset + pageSize, hasMore, source: "all" });
  };
  const initial = read(0, firstCount, true), append = read(firstCount, pageSize, true), late = read(lateOffset, pageSize, false);
  const replacement = fixture.hold(url => url.pathname === "/api/short-videos" && url.searchParams.get("source") === "liked", "", {
    videos: [{ ...fixtureVideo("feed-window-hidden"), coverUrl: "" }, fixtureVideo("feed-window-replacement")], total: 2, hasMore: false, source: "liked"
  });
  try {
    await page.addInitScript(offset => {
      const filter = Array.prototype.filter;
      const metrics = window.__feedWindow = { counting: false, scans: 0, visited: 0, staleReply: false };
      Array.prototype.filter = function (callback, thisArg) {
        if (metrics.counting && this[0]?.id === "feed-window-0") {
          metrics.scans++;
          metrics.visited += this.length;
        }
        return Reflect.apply(filter, this, [callback, thisArg]);
      };
      const fetch = window.fetch.bind(window);
      window.fetch = async (input, options = {}) => {
        const url = new URL(typeof input === "string" ? input : input.url || input, location.href);
        if (url.pathname !== "/api/short-videos" || url.searchParams.get("source") !== "all"
            || Number(url.searchParams.get("offset")) !== offset) return fetch(input, options);
        const { signal, ...transport } = options;
        const response = await fetch(input, transport);
        const json = response.json.bind(response);
        response.json = async () => { const data = await json(); metrics.staleReply = true; return data; };
        return response;
      };
    }, lateOffset);
    await page.goto(`${baseUrl}/short-videos?source=all&sort=published`, { waitUntil: "domcontentloaded" });
    if (bundle) assert.equal(fixture.bundleLoads, 1, "negative must load the in-memory production bundle");
    await shortControlRequest(initial); initial.release(); await initial.done;
    const grid = page.locator(".short-video-virtual-grid"), cards = grid.locator(".short-video-card");
    const card = id => grid.locator(`.short-video-card[data-video-id="${id}"]`);
    await cards.first().waitFor();
    assert.equal(await card("feed-window-4").count(), 0);
    await page.evaluate(() => new Promise(resolve => requestIdleCallback(resolve, { timeout: 250 })));
    const steady = await grid.evaluate(async element => {
      const cardId = () => element.querySelector(".short-video-card")?.dataset.videoId;
      const firstCard = cardId(), height = parseFloat(element.style.height);
      const top = element.getBoundingClientRect().top + scrollY;
      __feedWindow.counting = true;
      for (let step = 0; step < 30; step++) {
        scrollTo(0, top + height / 5 + 160 * step);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      __feedWindow.counting = false;
      return { firstCard, currentCard: cardId(), mounted: element.querySelectorAll(".short-video-card").length, height,
        scans: __feedWindow.scans, visited: __feedWindow.visited };
    });
    console.log("MEASURE short-video feed scroll", JSON.stringify({ ...steady, accepted: firstCount, reads: reads.length }));
    assert.notEqual(steady.firstCard, steady.currentCard, "the real scroll must change the mounted window");
    assert(steady.mounted > 0 && steady.mounted <= 60, "the deep feed must stay virtualized");
    assert.equal(reads.length, 1, "scrolling within accepted results must not start another read");
    assert.deepEqual([steady.scans, steady.visited], [0, 0], "steady virtual scrolling must reuse the accepted cover projection");

    const oldGrid = await grid.elementHandle();
    const scrollToEnd = () => grid.evaluate(element => scrollTo(0, scrollY + element.getBoundingClientRect().bottom));
    await scrollToEnd(); await shortControlRequest(append);
    await shortControlFrames(page);
    assert.equal(reads.length, 2, "one near-end slot must read exactly one pending raw offset");
    append.release(); await append.done;
    await page.waitForFunction(height => parseFloat(document.querySelector(".short-video-virtual-grid")?.style.height) > height, steady.height);
    assert.equal(await oldGrid.evaluate(element => element === document.querySelector(".short-video-virtual-grid")), true);
    await scrollToEnd();
    await card(`feed-window-${lateOffset - 1}`).waitFor();
    assert.equal(await card(`feed-window-${lateOffset - 3}`).count(), 0, "the new cover projection still excludes uncovered records");
    await shortControlRequest(late);
    await page.locator('.short-video-source-tab[data-source="liked"]').click();
    await shortControlRequest(replacement); replacement.release(); await replacement.done;
    await card("feed-window-replacement").waitFor();
    assert.equal(await oldGrid.evaluate(element => element.isConnected), false);
    const acceptedRoute = page.url();
    late.release(); await late.done;
    await page.waitForFunction(() => __feedWindow.staleReply);
    await shortControlFrames(page);
    assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.videoId)), ["feed-window-replacement"]);
    assert.equal(page.url(), acceptedRoute, "a parsed late append must not retake the newer source");
    await fixture.clean();
  } finally { await fixture.close(); }
}

async function verifyShortVideoSearchRetry(browser) {
  const fixture = await shortControlFixture(browser), { page, reads } = fixture;
  const matches = (query) => (url) => url.pathname === '/api/short-videos' && url.searchParams.get('q') === query;
  try {
    await page.goto(`${baseUrl}/short-videos`, { waitUntil: 'domcontentloaded' });
    const card = page.locator('.short-video-card').first();
    await card.waitFor();
    const oldCard = await card.elementHandle();
    const input = page.locator(shortVideoSearchInput);
    const submit = page.getByRole('button', { name: '搜索', exact: true });
    const status = page.locator('.short-video-home-total');
    const failure = fixture.hold(matches('claude'), 'private search failed');
    await input.fill('claude');
    await submit.click();
    await shortControlRequest(failure);
    assert.equal(await status.textContent(), '正在搜索…');
    assert(await oldCard.evaluate(node => node.isConnected), 'the search must keep the former cards mounted while waiting');
    await input.press('Enter');
    await shortControlFrames(page);
    assert.equal(reads.filter(({ url }) => matches('claude')(url)).length, 1, 'resubmitting a pending search must not issue a duplicate read');

    failure.release();
    await status.filter({ hasText: '搜索失败，请重试' }).waitFor();
    assert(await oldCard.evaluate(node => node.isConnected), 'a failed search must leave the former cards available');
    await submit.click();
    await page.locator('.short-video-search-section-head.is-works').filter({ hasText: '条匹配作品' }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('q'), 'claude');
    const searches = reads.filter(({ url }) => matches('claude')(url));
    assert.equal(searches.length, 2, 'retrying the same keyword after a failure must issue a fresh request');
    assert(searches.every(({ url }) => url.searchParams.get('source') === 'liked'));

    await page.clock.install();
    const stalled = fixture.hold(matches('stalled'));
    await input.fill('stalled');
    await input.press('Enter');
    await shortControlRequest(stalled);
    await page.clock.fastForward(12_100);
    await status.filter({ hasText: '搜索失败，请重试' }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('q'), 'claude', 'a stalled request must not replace the accepted route');
    stalled.release();
    await fixture.clean();
    console.log('short-video-search: pending status, same-keyword retry and stalled-read timeout passed');
  } finally { await fixture.close(); }
}

async function verifyShortVideoAuthorControl(browser) {
  const fixture = await shortControlFixture(browser), { page, reads } = fixture;
  const selector = 'select[aria-label="作者作品状态筛选"]';
  try {
    await page.goto(`${baseUrl}/short-videos/authors/fixture-author-7?sort=published`, { waitUntil: 'domcontentloaded' });
    await page.locator(selector).waitFor(); await page.locator('.short-video-card').first().waitFor();
    await page.locator(selector).focus();
    const control = await captureShortControl(page, selector);
    const failure = fixture.hold(url => url.pathname === '/api/short-videos' && url.searchParams.get('deleted') === '1', 'private status read failed');
    await control.press('ArrowDown'); await shortControlRequest(failure);
    const input = page.locator(shortVideoSearchInput), raw = '  草稿 V2 尚未提交  ';
    await input.focus(); await input.dispatchEvent('compositionstart');
    await input.fill(raw);
    await input.evaluate(node => { node.setSelectionRange(2, 7, 'backward'); });
    await page.evaluate(() => {
      const input = globalThis.__shortControlProbe.input;
      globalThis.__shortInputProbe = { input, blur: 0, parents: [] };
      for (let node = input; node; node = node.parentElement) globalThis.__shortInputProbe.parents.push([node, node.parentNode]);
      input.addEventListener('blur', () => globalThis.__shortInputProbe.blur++);
    });
    failure.release();
    await page.locator('.short-video-toast').filter({ hasText: 'private status read failed' }).waitFor();
    await assertShortControlRetained(page, selector, { focus: false, raw });
    assert.deepEqual(await page.evaluate(() => {
      const probe = globalThis.__shortInputProbe, input = probe.input;
      return [input === document.activeElement, probe.blur, input.selectionStart, input.selectionEnd, input.selectionDirection,
        probe.parents.every(([node, parent]) => node.isConnected && node.parentNode === parent)];
    }), [true, 0, 2, 7, 'backward', true], 'current failure must keep raw composing input, range, focus and its complete ancestor chain');
    await input.dispatchEvent('compositionend');
    const count = reads.length; await shortControlFrames(page);
    assert.equal(reads.length, count, 'ending composition must not submit the raw draft');
    await control.focus();
    const retry = fixture.hold(url => url.pathname === '/api/short-videos' && !url.searchParams.has('deleted'));
    await control.press('ArrowUp'); await shortControlRequest(retry);
    await input.focus(); await input.dispatchEvent('compositionstart');
    await input.evaluate(node => { node.setSelectionRange(2, 7, 'backward'); globalThis.__shortInputProbe.blur = 0; });
    retry.release();
    const number = reads.at(-1).number;
    await page.locator('.short-video-card-title').first().filter({ hasText: `:${number}:` }).waitFor();
    await shortControlFrames(page);
    await assertShortControlRetained(page, selector, { focus: false, raw });
    assert.deepEqual(await page.evaluate(() => {
      const probe = globalThis.__shortInputProbe, input = probe.input;
      return [input === document.activeElement, probe.blur, input.selectionStart, input.selectionEnd, input.selectionDirection,
        probe.parents.every(([node, parent]) => node.isConnected && node.parentNode === parent)];
    }), [true, 0, 2, 7, 'backward', true], 'successful filter ACK must keep the original composing input focused without replacing an ancestor or stealing its selection');
    await input.dispatchEvent('compositionend');
    const option = await control.evaluate(node => node.options[1].textContent);
    assert.match(option, new RegExp(String(20 + number)), 'deleted count must refresh on the original option node');
    assert(reads.every(({ url }) => !url.searchParams.has('q')), 'author status reads must use the committed empty query');
    assert.equal(new URL(page.url()).searchParams.has('q'), false);
    await fixture.clean();
  } finally { await fixture.close(); }
}

async function verifyShortVideoAccountControl(browser) {
  const fixture = await shortControlFixture(browser), { page, reads } = fixture;
  const selector = 'select[aria-label="作者账号状态筛选"]';
  try {
    await page.goto(`${baseUrl}/short-videos?source=authors`, { waitUntil: 'domcontentloaded' });
    await page.locator(selector).waitFor(); await page.locator(authorCardSelector).first().waitFor();
    const raw = '  作者原始草稿  ';
    await page.locator(shortVideoSearchInput).fill(raw);
    await page.locator(selector).focus();
    const control = await captureShortControl(page, selector);
    const first = fixture.hold(url => url.pathname === '/api/short-videos/authors' && url.searchParams.get('filter') === 'banned');
    await control.press('ArrowDown'); await shortControlRequest(first); first.release();
    const number = reads.at(-1).number;
    await page.locator(authorCardSelector).filter({ hasText: `Control author ${number}` }).waitFor();
    await shortControlFrames(page);
    await assertShortControlRetained(page, selector, { raw });
    assert.match(await control.evaluate(node => node.options[1].textContent), new RegExp(String(50 + number)), 'account count must refresh on the original option');
    const second = fixture.hold(url => url.pathname === '/api/short-videos/authors' && url.searchParams.get('filter') === 'all');
    const count = reads.length;
    await control.press('ArrowUp'); await control.press('Enter'); await shortControlRequest(second);
    assert.equal(reads.length, count + 1, 'same account select must support the next native change');
    second.release();
    await page.locator(authorCardSelector).filter({ hasText: `Control author ${reads.at(-1).number}` }).waitFor();
    await shortControlFrames(page);
    await assertShortControlRetained(page, selector, { raw });
    assert(reads.every(({ url }) => !url.searchParams.has('q')), 'account status reads must not submit a draft');
    await page.locator('.short-video-source-tab[data-source="following"]').click();
    const followingSelector = 'select[aria-label="我的关注排序"]';
    await page.locator(followingSelector).waitFor();
    await page.locator(followingSelector).focus();
    const followingControl = await captureShortControl(page, followingSelector);
    const following = fixture.hold(url => url.pathname === '/api/short-videos/authors' && url.searchParams.get('scope') === 'following' && url.searchParams.get('sort') === 'count');
    await followingControl.press('ArrowDown'); await shortControlRequest(following); following.release();
    await page.locator(authorCardSelector).filter({ hasText: `Control author ${reads.at(-1).number}` }).waitFor();
    await shortControlFrames(page); await assertShortControlRetained(page, followingSelector);
    const toggle = await page.locator('.short-video-following-unliked').elementHandle();
    for (const filter of ['unliked', 'all']) {
      const next = fixture.hold(url => url.pathname === '/api/short-videos/authors' && url.searchParams.get('filter') === filter);
      await toggle.click(); await shortControlRequest(next); next.release();
      await page.locator(authorCardSelector).filter({ hasText: `Control author ${reads.at(-1).number}` }).waitFor();
      assert.equal(await toggle.evaluate(node => node.isConnected && node === document.querySelector('.short-video-following-unliked')), true, 'following toggle must remain the same live button across consecutive filters');
      assert.equal(await toggle.getAttribute('aria-pressed'), String(filter === 'unliked'), 'following toggle must read current state on every use');
    }
    await fixture.clean();
  } finally { await fixture.close(); }
}

async function verifyShortVideoControls(browser) {
  assert(!suppliedBaseUrl, 'short-video controls need their own private fixture server');
  await verifyShortVideoFeedControl(browser);
  await verifyShortVideoAuthorControl(browser);
  await verifyShortVideoAccountControl(browser);
  console.log('short-video-controls: 3 native control profiles, raw drafts, current failure, source ABA and retired handlers passed');
}

async function shortVideoBundleWithReplacement(filename, marker, replacement) {
  const { build } = await import('esbuild');
  let mutations = 0;
  const result = await build({ entryPoints: [path.join(root, 'public/short-video-app.js')], bundle: true, minify: true,
    format: 'esm', platform: 'browser', target: ['chrome110', 'edge110'], legalComments: 'none', charset: 'utf8', treeShaking: true,
    write: false, outfile: path.join(root, 'public/short-video-app.min.js'),
    plugins: [{ name: 'short-video-browser-negative', setup(builder) {
      builder.onLoad({ filter: new RegExp(`${filename}\\.js$`) }, args => {
        const source = fs.readFileSync(args.path, 'utf8');
        assert.equal(source.split(marker).length - 1, 1, 'negative needs the unique owning source');
        mutations++;
        return { contents: source.replace(marker, replacement), loader: 'js', resolveDir: path.dirname(args.path) };
      });
    } }]
  });
  assert.equal(mutations, 1, 'negative must replace exactly one production source');
  assert.equal(result.outputFiles.length, 1);
  return result.outputFiles[0].text;
}

async function verifyShortVideoFeedWindowNegative(browser) {
  const bundle = await shortVideoBundleWithReplacement("list-window", "if (coveredFeed?.source !== source) coveredFeed =", "coveredFeed =");
  await assert.rejects(verifyShortVideoFeedWindow(browser, { bundle }),
    { name: "AssertionError", message: /steady virtual scrolling must reuse the accepted cover projection/ });
  console.log("short-video feed window: negative control detected repeated cover projection work");
}

async function verifyShortVideoControlsNegative(browser) {
  const bundle = await shortVideoBundleWithReplacement("short-video-page", "if (refreshShortVideoHome(options)) return;", "if (false) return;");
  await assert.rejects(verifyShortVideoFeedControl(browser, { bundle }),
    error => error instanceof assert.AssertionError && error.message.includes('filter completion must retain the original native control and every ancestor'),
    'retention negative must fail the actual control-ancestry assertion');
  console.log('short-video-controls: in-memory production retention negative rejected by the control-ancestry assertion');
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
    const calls = [];
    const personReads = [];
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    let releaseOld, oldArrived;
    const held = new Promise(resolve => { releaseOld = resolve; });
    const oldRequested = new Promise(resolve => { oldArrived = resolve; });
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
          calls.push(searchParams.get("q"));
          if (searchParams.get("q") === "old") {
            oldArrived();
            await held;
            data = { ...payload, people: [{ ...person, name: "迟到候选" }] };
          } else data = payload;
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
        const box = await list.boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= 320, "suggestions must fit a 320px viewport");
        await personOption.tap();
        await page.waitForURL(url => url.pathname === "/western" && url.searchParams.get("personId") === person.id);
        await page.locator(`[data-work-id="${work.id}"]`).waitFor();
        assert.deepEqual(calls, ["测试人物"], "touch selection must open the person without a second search");
      } else {
        await search.fill("old");
        await oldRequested;
        await search.fill("current");
        await personOption.waitFor();
        assert.equal(await list.getByRole("option", { name: /隐藏未下载作品/ }).count(), 0, "suggestions must respect the work list visibility preference");
        const lateResponse = page.waitForResponse(response => new URL(response.url()).searchParams.get("q") === "old");
        releaseOld();
        await lateResponse;
        await search.press("ArrowDown");
        assert.equal(await personOption.getAttribute("aria-selected"), "true");
        assert.equal(await search.getAttribute("aria-activedescendant"), await personOption.getAttribute("id"));
        assert.equal(await list.getByRole("option", { name: /迟到候选/ }).count(), 0);
        await search.press("Escape");
        await list.waitFor({ state: "hidden" });
        assert.equal(await search.inputValue(), "current", "closing suggestions must retain the draft");
        await search.press("Enter");
        await page.waitForURL(url => url.searchParams.get("q") === "current");
        assert.deepEqual(calls, ["old", "current"], "full search must consume the same read that provided suggestions");
        await search.fill("测试作品");
        await workOption.waitFor();
        await search.press("ArrowDown");
        await search.press("ArrowDown");
        assert.equal(await workOption.getAttribute("aria-selected"), "true");
        const [player] = await Promise.all([page.waitForEvent("popup"), search.press("Enter")]);
        await player.waitForURL(url => url.pathname === "/player.html" && url.searchParams.get("workId") === work.id);
        await player.close();
        await search.fill("全部");
        await list.getByRole("option", { name: "查看全部搜索结果" }).click();
        await page.waitForURL(url => url.searchParams.get("q") === "全部");
        assert.deepEqual(calls, ["old", "current", "测试作品", "全部"], "direct work and full results must reuse candidate data");
        await page.getByRole("button", { name: /候选测试人物/ }).click();
        await page.waitForURL(url => url.pathname === "/fanhao" && url.searchParams.get("personId") === person.id);
      }
      assert.deepEqual(personReads, [targetScope], "search person links must read the actual branch without a failed request");
      assert.deepEqual(errors, []);
    } finally {
      releaseOld();
      await page.close();
    }
  }
  console.log("PASS FanHao search suggestions share the search read, fence late responses, and open works by keyboard or cross-branch people by touch");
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
    await page.evaluate(() => {
      const filter = document.querySelector('[data-work-filter="favorite"]');
      filter.focus({ preventScroll: true });
      const controls = [...document.querySelectorAll("#statsRow [data-work-filter]")];
      const cards = [...document.querySelectorAll("#workGrid .work-card")];
      const originalSort = Array.prototype.sort, originalCreate = Document.prototype.createElement;
      const sortedCounts = [];
      let created = 0;
      Array.prototype.sort = function (...args) {
        if (this[0]?.id?.startsWith("append-perf-")) sortedCounts.push(this.length);
        return originalSort.apply(this, args);
      };
      Document.prototype.createElement = function (...args) { created++; return originalCreate.apply(this, args); };
      window.readFanhaoSearchAppend = () => {
        Array.prototype.sort = originalSort;
        Document.prototype.createElement = originalCreate;
        return { created, sortedCounts, retainedCards: cards.filter(node => node.isConnected).length,
          retainedControls: controls.filter(node => node.isConnected).length, controls: controls.length, focus: document.activeElement === filter };
      };
    });
    await appendPast(1024);
    const measured = await page.evaluate(() => readFanhaoSearchAppend());
    console.log("SEARCH_APPEND_MEASUREMENT " + JSON.stringify(measured));
    assert.deepEqual(reads.at(-1), { offset: 1024, limit: 64 });
    assert.deepEqual(measured.sortedCounts, [1088], "the search stats and card grid must share one sorted result");
    assert.equal(measured.retainedCards, 1024);
    assert.equal(measured.retainedControls, measured.controls, "unchanged search filters and facets must retain their live controls");
    assert.equal(measured.focus, true, "an append must preserve focus on a stable search filter");
    const shown = page.locator("#statsRow .stat").filter({ hasText: "已显示" }).locator("strong");
    assert.equal(await shown.textContent(), "1,088");
    await appendPast(1088);
    assert.equal(await page.getByRole("button", { name: "Later tag，680 部" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Synthetic tag，680 部" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Later maker 64" }).count(), 1);
    assert.equal(await shown.textContent(), "1,152");
  } finally { await page.close(); }
}

async function verifyFanhaoRequestLifecycle(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  let delayedLibrary = null, delayedAppend = null, delayedPrefixIndex = null, delayedPrefixAppend = null;
  const studioRequests = [];
  const workSearchQueries = [];
  const searchPageOffsets = [];
  let pagingScenario = null;
  let favoriteRemovalScenario = null;
  const recoveryScenarios = new Map();
  const delayedRequests = new Set();
  const overlappingSearchPage = delayed(), emptySearchPage = delayed();
  function delayed() {
    let arrived, release, requested = false;
    const pending = { requested: new Promise((resolve) => { arrived = resolve; }), wait: new Promise((resolve) => { release = resolve; }), arrived: () => { requested = true; arrived(); }, isRequested: () => requested, release: () => { delayedRequests.delete(pending); release(); } };
    delayedRequests.add(pending);
    return pending;
  }
  const people = [{ id: "request-person", name: "请求测试人物", workCount: 128, sourceCount: 1 }];
  try {
    await page.route((url) => url.origin === new URL(baseUrl).origin && url.pathname.startsWith("/api/"), async (route) => {
      const url = new URL(route.request().url());
      let payload, status = 200;
      if (favoriteRemovalScenario && url.pathname === "/api/favorites") {
        const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit"));
        favoriteRemovalScenario.requests.push({ offset, limit });
        payload = { works: favoriteRemovalScenario.works.slice(offset, offset + limit), total: favoriteRemovalScenario.works.length, offset, folders: [], selectedFolderId: "all" };
      } else if (favoriteRemovalScenario && url.pathname === "/api/favorites/removal-0" && route.request().method() === "POST") {
        favoriteRemovalScenario.removals += 1;
        favoriteRemovalScenario.works = favoriteRemovalScenario.works.filter(work => work.id !== "removal-0");
        payload = { favorite: false, folders: [], user: {} };
      } else if (pagingScenario?.path === url.pathname) {
        const scenario = pagingScenario;
        const offset = Number(url.searchParams.get("offset") || 0);
        scenario.requests.push({ offset, query: url.searchParams.toString() });
        if (offset === 3 && scenario.overlap) { scenario.overlap.arrived(); await scenario.overlap.wait; }
        if (offset === 7 && scenario.empty) { scenario.empty.arrived(); await scenario.empty.wait; }
        const ids = offset === 0 ? ["A", "A", "B"] : offset === 3 ? ["A", "C", "C"] : offset === 6 ? ["B"] : [];
        payload = {
          person: people[0], codePrefix: { prefix: "ABC", localCount: 8 },
          studio: { id: "request-studio", name: "请求测试片商", series: [] },
          folders: [], selectedFolderId: "all", facets: { all: 8 },
          rankingTotal: 9999, localTotal: 8, missingTotal: 9991, label: "分页测试榜单",
          total: scenario.totalBoundary ? 3 : offset === 7 ? 999 : 8, offset,
          works: ids.map((id, index) => ({
            id: `paging-${scenario.kind}-${id}`, title: `Paging ${id}`, personId: people[0].id,
            videoCount: 1, playableCount: 1, vrVideoCount: 1, favorite: true,
            progress: { positionMs: 1000, durationMs: 60000, updatedAt: "2026-10-01T00:00:00Z" },
            ranking: { rankNo: offset + index + 1 }, infoSummary: { rating: 4, releaseDate: "2026-10-04" }
          }))
        };
      } else if (url.pathname === "/api/library") {
        if (url.searchParams.get("scope") === "western" && delayedLibrary) {
          const pending = delayedLibrary;
          delayedLibrary = null;
          pending.arrived();
          await pending.wait;
        }
        payload = { scope: url.searchParams.get("scope") || "main", people, works: [], access: { mode: "local" }, totals: {}, user: {} };
      } else if (url.pathname === "/api/people/request-person") {
        const offset = Number(url.searchParams.get("offset") || 0);
        const sort = url.searchParams.get("sort") || "releaseDesc";
        if (offset && delayedAppend) {
          const pending = delayedAppend;
          delayedAppend = null;
          pending.arrived();
          await pending.wait;
        }
        const favorite = (url.searchParams.get("filter") || "").split(",").includes("favorite");
        const prefix = favorite ? "filtered" : sort === "ratingDesc" ? "fresh" : "obsolete";
        payload = {
          person: people[0], total: 128, facets: { all: 128 },
          works: Array.from({ length: 64 }, (_, index) => ({
            id: `${prefix}-${offset + index}`, title: `${prefix} ${offset + index}`, personId: people[0].id,
            favorite, videoCount: 1, playableCount: 1, infoSummary: { rating: 4, releaseDate: "2026-10-04" }
          }))
        };
      } else if (url.pathname === "/api/search") {
        workSearchQueries.push(url.searchParams.get("q"));
        payload = { works: [], people: [], total: 0 };
        const recovery = recoveryScenarios.get(url.searchParams.get("q"));
        if (recovery) {
          recovery.requests.push(url);
          const response = recovery.responses.shift() || { error: "Unexpected extra formal recovery request" };
          if (response.gate) { response.gate.arrived(); await response.gate.wait; }
          status = response.error ? 503 : 200;
          payload = response.error ? { error: response.error } : response.data;
        } else if (url.searchParams.get("q") === "cursor-fixture") {
          const offset = Number(url.searchParams.get("offset") || 0);
          searchPageOffsets.push(offset);
          if (offset === 3) { overlappingSearchPage.arrived(); await overlappingSearchPage.wait; }
          if (offset === 7) { emptySearchPage.arrived(); await emptySearchPage.wait; }
          const ids = offset === 0 ? ["A", "A", "B"] : offset === 3 ? ["A", "C", "C"] : offset === 6 ? ["B"] : [];
          payload = { works: ids.map(id => ({ id: `cursor-${id}`, title: `Cursor ${id}`, videoCount: 1, playableCount: 1 })), people: [], total: offset === 7 ? 999 : 8, offset };
        } else if (url.searchParams.get("q") === "empty-cursor-fixture") {
          searchPageOffsets.push(Number(url.searchParams.get("offset") || 0));
          payload = { works: [], people: [], total: 999 };
        }
      } else if (url.pathname === "/api/modules") payload = { modules: [] };
      else if (url.pathname === "/api/code-prefixes") {
        if (delayedPrefixIndex) {
          const pending = delayedPrefixIndex; delayedPrefixIndex = null; pending.arrived(); await pending.wait;
        }
        payload = { prefixes: [{ prefix: "ABC", localCount: 128 }], localWorkCount: 128 };
      } else if (url.pathname === "/api/code-prefixes/FC2") {
        payload = { codePrefix: { prefix: "FC2", localCount: 1 }, total: 1, works: [{ id: "fixture-fc2", title: "FC2 fixture", videoCount: 1 }] };
      } else if (url.pathname === "/api/code-prefixes/ABC") {
        const offset = Number(url.searchParams.get("offset") || 0);
        if (offset && delayedPrefixAppend) {
          const pending = delayedPrefixAppend; delayedPrefixAppend = null; pending.arrived(); await pending.wait;
        }
        const favorite = (url.searchParams.get("filter") || "").split(",").includes("favorite");
        const prefix = favorite ? "code-filtered" : "code-obsolete";
        payload = { codePrefix: { prefix: "ABC", localCount: 128 }, total: 128, facets: { all: 128 }, works: Array.from({ length: Number(url.searchParams.get("limit")) }, (_, index) => ({ id: `${prefix}-${offset + index}`, title: `${prefix} ${offset + index}`, favorite, videoCount: 1, playableCount: 1 })) };
      } else if (url.pathname === "/api/studios") {
        payload = { makers: [{ id: "request-studio", name: "请求测试片商", localWorkCount: 160 }] };
      } else if (url.pathname === "/api/studios/request-studio") {
        studioRequests.push(url);
        const favorite = (url.searchParams.get("filter") || "").split(",").includes("favorite");
        // Matches occur beyond the first unfiltered page. Filtering precedes
        // slicing, so both the visible first page and total must be complete.
        const all = Array.from({ length: 160 }, (_, index) => ({ id: `studio-${index}`, title: `studio ${index}`, favorite: index >= 100, videoCount: 1, playableCount: 1 }));
        const matches = favorite ? all.filter((work) => work.favorite) : all;
        const offset = Number(url.searchParams.get("offset") || 0);
        payload = { studio: { id: "request-studio", name: "请求测试片商", series: [] }, total: matches.length, facets: { all: 160, favorite: 60 }, works: matches.slice(offset, offset + Number(url.searchParams.get("limit"))) };
      }
      else if (url.pathname === "/api/rankings") payload = { lists: [{ key: "y2025", label: "分页测试榜单", localTotal: 8, missingTotal: 9991 }] };
      else if (url.pathname === "/api/favorites") payload = { works: [], total: 0, folders: [], selectedFolderId: "all" };
      else payload = {};
      // Superseded fetches are deliberately fulfilled after cancellation to
      // exercise the real shell, while their client-side abort remains valid.
      await route.fulfill({ json: payload, status }).catch((error) => {
        if (!/already handled|Target closed|Invalid InterceptionId|cancel/i.test(String(error))) throw error;
      });
    });
    await page.goto(`${baseUrl}/fanhao`, { waitUntil: "domcontentloaded" });
    await page.locator(".person-index-card", { hasText: people[0].name }).waitFor();
    await verifyWorkSearchShortcut(page);
    assert.deepEqual(workSearchQueries, [], "focusing search must not submit or prefetch a query");
    const search = page.locator("#workSearch");
    await search.focus();
    await search.dispatchEvent("compositionstart");
    await search.evaluate((input) => {
      input.value = "zhongwen";
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    });
    await page.waitForTimeout(220);
    assert.deepEqual(workSearchQueries, [], "composing text must not issue a speculative search");
    for (const key of ["Enter", "Escape"]) {
      const prevented = await search.evaluate((input, key) => !input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, isComposing: true })), key);
      assert.equal(prevented, false, "candidate keys remain available to the input method");
    }
    assert.equal(await search.inputValue(), "zhongwen");
    assert.equal(await page.locator("#currentTitle").textContent(), "人物", "candidate confirmation must preserve the current page");
    const committedRequest = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/search");
    await search.evaluate((input) => {
      input.value = "中文";
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: false }));
    });
    await committedRequest;
    await search.press("Enter");
    await page.locator("#currentTitle", { hasText: "搜索：中文" }).waitFor();
    await page.waitForURL((url) => url.searchParams.get("q") === "中文");
    assert.deepEqual(workSearchQueries, ["中文"], "submit must reuse the committed prefetch without intermediate pinyin queries");
    await search.press("Escape");
    await page.locator(".person-index-card", { hasText: people[0].name }).waitFor();
    assert.equal(await search.inputValue(), "", "ordinary Escape still returns from search");
    const firstScope = delayed();
    delayedLibrary = firstScope;
    await page.locator('[data-view="people"][data-people-scope="western"]').click();
    await firstScope.requested;
    await page.locator('[data-view="people"][data-people-scope="main"]').click();
    await page.locator('[data-view="people"][data-people-scope="main"][aria-current="page"]').waitFor();
    firstScope.release();
    await page.waitForTimeout(50);
    assert.equal(await page.locator("#currentTitle").textContent(), "人物", "a late western scope must not replace the latest main navigation");

    const secondScope = delayed();
    delayedLibrary = secondScope;
    await page.locator('[data-view="people"][data-people-scope="western"]').click();
    await secondScope.requested;
    await page.locator('[data-view="favorites"]').click();
    await page.locator("#currentTitle", { hasText: "收藏" }).waitFor();
    secondScope.release();
    await page.waitForTimeout(50);
    assert.equal(await page.locator("#currentTitle").textContent(), "收藏", "a completed scope request must not pull the user away from favorites");

    await page.locator('[data-view="people"][data-people-scope="main"]').click();
    await page.locator(".person-index-card", { hasText: people[0].name }).click();
    await page.locator('.work-card[data-work-id="obsolete-0"]').waitFor();
    const oldPage = delayed();
    delayedAppend = oldPage;
    // Reach the progressive renderer's final batch before its server-page
    // continuation becomes available; the production observer then loads it.
    for (let attempt = 0; attempt < 10 && !oldPage.isRequested(); attempt++) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(50);
    }
    assert(oldPage.isRequested(), "scrolling the real list must request its next server page");
    await oldPage.requested;
    await page.locator("#sortSelect").selectOption("ratingDesc");
    await page.locator('.work-card[data-work-id="fresh-0"]').waitFor();
    oldPage.release();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.work-card[data-work-id^="obsolete-"]').count(), 0, "late pagination must not contaminate the changed sort");

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator("#sortSelect").selectOption("releaseDesc");
    await page.locator('.work-card[data-work-id="obsolete-0"]').waitFor();
    const oldFilterPage = delayed();
    delayedAppend = oldFilterPage;
    for (let attempt = 0; attempt < 10 && !oldFilterPage.isRequested(); attempt++) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(50);
    }
    assert(oldFilterPage.isRequested());
    await page.locator('[data-work-filter="favorite"]').click();
    await page.locator('.work-card[data-work-id="filtered-0"]').waitFor();
    oldFilterPage.release();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.work-card[data-work-id^="obsolete-"]').count(), 0, "late pagination must not contaminate the changed filter");

    const index = delayed(); delayedPrefixIndex = index;
    const fc2Tab = page.locator('[data-view="codes"][data-code-prefix="FC2"]');
    const prefixIndexButton = page.getByRole("button", { name: "返回番号索引" });
    assert.equal(await page.locator('#fanhaoNavigation a[href="/fanhao/codes"]').count(), 0);
    await fc2Tab.click(); await prefixIndexButton.click(); await index.requested;
    await page.locator('[data-view="favorites"]').click();
    await page.locator("#currentTitle", { hasText: "收藏" }).waitFor();
    const favoriteUrl = page.url(); index.release(); await page.waitForTimeout(50);
    assert.equal(page.url(), favoriteUrl, "a late prefix index must preserve the newer favorites URL");
    assert.equal(await page.locator("#currentTitle").textContent(), "收藏");
    await fc2Tab.click(); await prefixIndexButton.click();
    await page.locator(".code-prefix-row", { hasText: "ABC" }).click();
    await page.locator('.work-card[data-work-id="code-obsolete-0"]').waitFor();
    const prefixAppend = delayed(); delayedPrefixAppend = prefixAppend;
    for (let attempt = 0; attempt < 12 && !prefixAppend.isRequested(); attempt++) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(50);
    }
    assert(prefixAppend.isRequested(), "the real prefix list must request server pagination");
    await page.locator('[data-work-filter="favorite"]').click();
    await page.locator('.work-card[data-work-id="code-filtered-0"]').waitFor();
    prefixAppend.release(); await page.waitForTimeout(50);
    assert.equal(await page.locator('.work-card[data-work-id^="code-obsolete-"]').count(), 0);

    await page.locator('[data-work-filter="favorite"][aria-pressed="true"]').click();
    await page.locator('[data-view="studios"]').click();
    await page.locator(".studio-card", { hasText: "请求测试片商" }).click();
    await page.locator('.work-card[data-work-id="studio-0"]').waitFor();
    await page.locator('[data-work-filter="favorite"]').click();
    await page.locator('.work-card[data-work-id="studio-100"]').waitFor();
    assert.equal(await page.locator("#currentPath").textContent(), "60 部本地作品", "the studio total must describe all server-side filter matches");
    for (let attempt = 0; attempt < 12 && !studioRequests.some((url) => url.searchParams.get("filter") === "favorite" && Number(url.searchParams.get("offset")) > 0); attempt++) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(50);
    }
    assert(studioRequests.some((url) => url.searchParams.get("filter") === "favorite" && url.searchParams.get("offset") === "48"), "studio pagination must retain its server filter and use matching-result offset");
    await page.locator('.work-card[data-work-id="studio-159"]').waitFor();
    assert.equal(await page.locator('.work-card[data-work-id="studio-0"]').count(), 0);

    await search.fill("cursor-fixture"); await search.press("Enter");
    await overlappingSearchPage.requested;
    assert.deepEqual(searchPageOffsets, [0, 3], "actual autoload must consume raw response rows rather than deduplicated cards");
    assert.equal(await page.locator('.work-card[data-work-id^="cursor-"]').count(), 2, "the first page must not mount duplicate work IDs");
    await page.evaluate(() => { window.__cursorFirstCard = document.querySelector('.work-card[data-work-id="cursor-A"]'); });
    overlappingSearchPage.release();
    await emptySearchPage.requested;
    assert.deepEqual(searchPageOffsets, [0, 3, 6, 7], "overlap-only pages must still advance their wire cursor");
    emptySearchPage.release();
    await page.waitForFunction(() => document.querySelectorAll('#workGrid .work-card[data-work-id^="cursor-"]').length === 3 && !document.querySelector('#workGrid .load-more-row'));
    assert.equal(await page.evaluate(() => __cursorFirstCard.isConnected && __cursorFirstCard === document.querySelector('.work-card[data-work-id="cursor-A"]')), true, "paging must retain already rendered cards");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(150);
    assert.deepEqual(searchPageOffsets, [0, 3, 6, 7], "a stale total must not restart automatic requests after an empty page");
    searchPageOffsets.length = 0;
    await search.fill("empty-cursor-fixture"); await search.press("Enter");
    await page.locator('#workGrid .empty-state').waitFor();
    assert.equal(await page.locator('#workGrid .load-more-row').count(), 0, "an empty first page must show its empty state without an autoload sentinel");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(150);
    assert.deepEqual(searchPageOffsets, [0], "a new empty search must reset its cursor and finish without an empty-page loop");
    for (const [kind, path] of [
      ["people", "/api/people/request-person"], ["codes", "/api/code-prefixes/ABC"],
      ["studios", "/api/studios/request-studio"], ["favorites", "/api/favorites"],
      ["history", "/api/history"], ["vr", "/api/works"], ["rankings", "/api/rankings/top"]
    ]) {
      const scenario = { kind, path, requests: [], overlap: delayed(), empty: delayed() };
      pagingScenario = scenario;
      await openPagingView(kind);
      await reachPagingRequest(scenario.overlap);
      assert.deepEqual(appendOffsets(scenario), [3], `${kind}: the first append must consume all three raw rows`);
      assert.equal(await page.locator("#workGrid .work-card").count(), 2, `${kind}: duplicate first-page IDs must mount only two cards`);
      await page.evaluate(() => { window.__pagingRetainedCards = [...document.querySelectorAll("#workGrid .work-card")]; });
      scenario.overlap.release();
      await reachPagingRequest(scenario.empty);
      assert.deepEqual(appendOffsets(scenario), [3, 6, 7], `${kind}: overlap-only pages must advance the raw cursor`);
      scenario.empty.release();
      await page.waitForFunction(() => document.querySelectorAll("#workGrid .work-card").length === 3 && !document.querySelector("#workGrid .load-more-row"));
      assert.equal(await page.evaluate(() => __pagingRetainedCards.every(card => card.isConnected && card === document.querySelector(`.work-card[data-work-id="${card.dataset.workId}"]`))), true,
        `${kind}: successful appends must preserve the existing card nodes`);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(150);
      assert.deepEqual(appendOffsets(scenario), [3, 6, 7], `${kind}: an empty page with stale total 999 must remove the loader and stop requests`);
      console.log(`PASS FanHao ${kind} raw-row pagination in actual shell`);
    }
    pagingScenario = { kind: "rankings", path: "/api/rankings/top", requests: [], totalBoundary: true };
    await openPagingView("rankings");
    await page.locator('.work-card[data-work-id="paging-rankings-A"]').waitFor();
    await page.waitForFunction(() => !document.querySelector("#workGrid .load-more-row"));
    assert.equal(await page.locator("#workGrid .work-card").count(), 2);
    assert.equal(await page.locator('.ranking-scope-chip[data-scope="all"] strong').textContent(), "9,999", "the ranking scope must retain its independent full-board total");
    assert.equal(await page.locator(".ranking-toolbar-summary").textContent(), "显示 2 部", "the ranking summary counts the visible unique cards");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(150);
    assert.deepEqual(appendOffsets(pagingScenario), [], "ranking data.total=3 must stop after three raw rows despite rankingTotal=9999 and two unique cards");
    console.log("PASS FanHao ranking page total is independent of full-board total");
    pagingScenario = null;
    favoriteRemovalScenario = {
      removals: 0, requests: [],
      works: Array.from({ length: 60 }, (_, index) => ({ id: `removal-${index}`, title: `Removal ${index}`, favorite: true, videoCount: 1, playableCount: 1 }))
    };
    await page.setViewportSize({ width: 390, height: 844 });
    await openPagingView("favorites");
    await page.locator('.work-card[data-work-id="removal-0"]').waitFor();
    assert(favoriteRemovalScenario.requests.some(request => request.offset === 0 && request.limit === 48), "mobile favorites must read its natural 48-row server page");
    assert.deepEqual(appendOffsets(favoriteRemovalScenario), [], "the initial mobile page must not preload a later server offset before removal");
    await page.locator('.work-card[data-work-id="removal-0"]').getByRole("button", { name: "取消收藏", exact: true }).click();
    await page.locator('.work-card[data-work-id="removal-0"]').waitFor({ state: "detached" });
    assert.equal(favoriteRemovalScenario.removals, 1, "the actual star control must confirm one favorite removal");
    assert.equal(favoriteRemovalScenario.works.length, 59);
    for (let attempt = 0; attempt < 12 && !appendOffsets(favoriteRemovalScenario).length; attempt++) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(50);
    }
    assert.deepEqual(appendOffsets(favoriteRemovalScenario), [47], "removing one loaded favorite must shift the next raw offset from 48 to 47");
    await page.locator('.work-card[data-work-id="removal-48"]').waitFor();
    await page.waitForFunction(() => document.querySelectorAll("#workGrid .work-card").length === 59 && !document.querySelector("#workGrid .load-more-row"));
    assert.equal(await page.locator('.work-card[data-work-id="removal-0"]').count(), 0);
    console.log("PASS FanHao mobile favorite removal preserves the next raw row");
    favoriteRemovalScenario = null;
    await page.addInitScript(() => Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } }));
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(`${baseUrl}/fanhao`, { waitUntil: "domcontentloaded" });
    await page.locator(".person-index-card", { hasText: people[0].name }).waitFor();
    const longError = "合成搜索服务暂时不可用，请稍后重试。".repeat(32);
    const conditions = recoveryScenario("recovery-conditions", [
      { data: recoveryResults("conditions-seed") }, { data: recoveryResults("conditions-filter") },
      { error: longError }, { error: "合成重复搜索失败" }, { data: recoveryResults("conditions-success") }
    ]);
    await submitRecoverySearch("recovery-conditions");
    await page.locator('.work-card[data-work-id="conditions-seed"]').waitFor();
    await page.locator('[data-work-filter="favorite"]').click();
    await page.locator('.work-card[data-work-id="conditions-filter"]').waitFor();
    await page.locator("#sortSelect").selectOption("ratingDesc");
    const panel = page.locator(".search-error-state"), retrySearch = page.getByRole("button", { name: "重试搜索", exact: true });
    await panel.waitFor();
    assert.equal(await panel.getByRole("alert").textContent(), longError, "transport failure must be distinct from an empty result");
    await retrySearch.scrollIntoViewIfNeeded();
    assert.equal(await retrySearch.evaluate(button => { const box = button.getBoundingClientRect(); return box.height >= 44 && box.left >= 0 && box.right <= innerWidth && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === button; }), true,
      "long search errors must leave a real 44px clickable recovery action at 320px");
    assert.equal(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, "long search errors must wrap within the mobile viewport");
    const screenshotPath = path.join(tmpdir(), `fanhao-search-recovery-320-${Date.now()}.png`);
    await page.screenshot({ path: screenshotPath }); console.log(`SCREENSHOT FanHao search recovery: ${screenshotPath}`);
    const recoveryHistoryLength = await page.evaluate(() => history.length);
    await retrySearch.focus(); await retrySearch.press("Enter");
    await panel.getByRole("alert").filter({ hasText: "合成重复搜索失败" }).waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains("search-retry-button"));
    assert.equal(await page.evaluate(() => history.length), recoveryHistoryLength, "a failed retry must replace its search route without growing history");
    await retrySearch.press("Space");
    await page.locator('.work-card[data-work-id="conditions-success"]').waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "currentTitle");
    assert.equal(await page.evaluate(() => history.length), recoveryHistoryLength, "successful retry must not add a new search history entry");
    assert.equal(conditions.requests.length, 5);
    assert(conditions.requests.slice(2).every(url => url.searchParams.get("sort") === "ratingDesc" && url.searchParams.get("filter") === "favorite"), "retries must preserve the committed query's sort and filter");
    recoveryScenario("recovery-clear", [{ error: "合成可清空搜索失败" }]);
    await submitRecoverySearch("recovery-clear"); await panel.waitFor();
    await page.getByRole("button", { name: "清空搜索", exact: true }).click();
    await page.locator(".person-index-card", { hasText: people[0].name }).waitFor();
    assert.equal(await search.inputValue(), ""); assert.equal(await page.locator("#currentTitle").textContent(), "人物", "clearing a failed search must return to its original view");
    console.log("PASS FanHao search recovery preserves conditions, keyboard focus, history and clear origin");

    const draftGate = delayed(), draft = recoveryScenario("recovery-draft", [{ error: "合成草稿恢复失败" }, { gate: draftGate, data: recoveryResults("draft-success") }]);
    await submitRecoverySearch("recovery-draft"); await panel.waitFor();
    await search.fill("重试前未提交的中文草稿"); await search.evaluate(input => input.setSelectionRange(1, 6));
    await retrySearch.focus(); await retrySearch.press("Enter"); await draftGate.requested;
    assert.deepEqual(await search.evaluate(input => [input.value, input.selectionStart, input.selectionEnd]), ["重试前未提交的中文草稿", 1, 6], "starting a retry must retain an already edited draft and selection");
    await search.fill("尚未提交的中文草稿"); await search.evaluate(input => input.setSelectionRange(2, 8));
    draftGate.release(); await page.locator('.work-card[data-work-id="draft-success"]').waitFor();
    assert.deepEqual(await search.evaluate(input => [input.value, input.selectionStart, input.selectionEnd, document.activeElement === input]), ["尚未提交的中文草稿", 2, 8, true], "retry completion must preserve a newer Chinese draft, selection and input focus");
    assert.equal(draft.requests.length, 2, "saveData must suppress speculative draft searches without hiding formal retries");
    console.log("PASS FanHao search retry respects a newer Chinese draft and selection");

    const focusGate = delayed(); recoveryScenario("recovery-focus", [{ error: "合成焦点恢复失败" }, { gate: focusGate, error: "合成迟到焦点失败" }]);
    await submitRecoverySearch("recovery-focus"); await panel.waitFor();
    await retrySearch.focus(); await retrySearch.press("Enter"); await focusGate.requested;
    await page.locator("#fanhaoNavigationButton").focus(); await page.mouse.wheel(0, 80);
    focusGate.release(); await panel.getByRole("alert").filter({ hasText: "合成迟到焦点失败" }).waitFor();
    assert.equal(await page.locator("#fanhaoNavigationButton").evaluate(button => button === document.activeElement), true, "late retry failure must respect a newer focus and wheel intent");
    const wheelGate = delayed(); recoveryScenarios.get("recovery-focus").responses.push({ gate: wheelGate, error: "合成只滚动后的重试失败" });
    await retrySearch.focus(); await retrySearch.press("Enter"); await wheelGate.requested;
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    await page.evaluate(() => { window.__recoveryWheelSeen = false; document.addEventListener("wheel", () => { __recoveryWheelSeen = true; }, { once: true, capture: true }); });
    await page.mouse.wheel(0, 80); await page.waitForFunction(() => __recoveryWheelSeen);
    wheelGate.release(); await panel.getByRole("alert").filter({ hasText: "合成只滚动后的重试失败" }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "wheel intent alone must suppress a retry's automatic focus restoration");
    console.log("PASS FanHao search retry respects newer focus and scrolling");

    for (const destination of ["new query", "new view", "same query"]) {
      const query = `recovery-owner-${destination.replaceAll(" ", "-")}`, gate = delayed();
      const obsolete = recoveryScenario(query, [{ error: "合成旧搜索失败" }, { gate, ...(destination === "new view" ? { error: "合成旧重试迟到失败" } : { data: recoveryResults("obsolete-retry-success") }) }, ...(destination === "same query" ? [{ error: "合成当前同词新导航失败" }] : [])]);
      await submitRecoverySearch(query); await panel.waitFor();
      await page.evaluate(() => { window.__oldSearchRecovery = { retry: document.querySelector(".search-retry-button"), clear: [...document.querySelectorAll(".search-error-state button")].find(button => button.textContent === "清空搜索") }; });
      await retrySearch.focus(); await retrySearch.press("Enter"); await gate.requested;
      if (destination === "new query") {
        recoveryScenario("recovery-new-query", [{ data: recoveryResults("current-new-query") }]);
        await submitRecoverySearch("recovery-new-query"); await page.locator('.work-card[data-work-id="current-new-query"]').waitFor();
      } else if (destination === "new view") {
        await page.locator("#fanhaoNavigationButton").click(); await fc2Tab.click();
        await prefixIndexButton.click(); await page.locator(".code-prefix-row", { hasText: "ABC" }).waitFor();
      } else {
        await submitRecoverySearch(query); await panel.getByRole("alert").filter({ hasText: "合成当前同词新导航失败" }).waitFor();
      }
      const before = await recoverySurface(), reads = workSearchQueries.length;
      await useOldRecovery(); gate.release(); await page.waitForTimeout(80); await useOldRecovery(); await page.waitForTimeout(40);
      assert.equal(workSearchQueries.length, reads, `old recovery controls must not restart a search after ${destination}`);
      assert.deepEqual(await recoverySurface(), before, `late retry success or failure and old clear must not replace ${destination}`);
      assert.equal(obsolete.requests.length, destination === "same query" ? 3 : 2);
      console.log(`PASS FanHao old search recovery is inert after ${destination}`);
    }
    assert.deepEqual(pageErrors, [], "FanHao request fixtures must not emit browser script errors");
  } finally {
    for (const pending of delayedRequests) pending.release();
    await page.close();
  }

  function recoveryScenario(query, responses) { const scenario = { requests: [], responses }; recoveryScenarios.set(query, scenario); return scenario; }
  function recoveryResults(id) { return { works: [{ id, title: `Synthetic ${id}`, favorite: true, videoCount: 1, playableCount: 1 }], people: [], total: 1, facets: { all: 1, favorite: 1 } }; }
  async function submitRecoverySearch(query) { await page.locator("#workSearch").fill(query); await page.locator("#workSearch").press("Enter"); }
  async function recoverySurface() { return page.evaluate(() => ({ url: location.href, title: document.querySelector("#currentTitle").textContent, body: document.querySelector("#workGrid").textContent, draft: document.querySelector("#workSearch").value, focus: document.activeElement?.id || document.activeElement?.className || "" })); }
  async function useOldRecovery() { await page.evaluate(() => { __oldSearchRecovery.retry.dispatchEvent(new MouseEvent("click")); __oldSearchRecovery.clear.dispatchEvent(new MouseEvent("click")); }); }

  function appendOffsets(scenario) { return scenario.requests.filter(request => request.offset > 0).map(request => request.offset); }
  async function reachPagingRequest(pending) {
    for (let attempt = 0; attempt < 12 && !pending.isRequested(); attempt++) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(50);
    }
    assert(pending.isRequested(), `${pagingScenario.kind}: scrolling must request the next server page`);
  }
  async function openPagingView(kind) {
    if (kind === "codes") {
      await page.goto(`${baseUrl}/fanhao/codes?prefix=ABC`, { waitUntil: "domcontentloaded" });
      return;
    }
    await page.goto(`${baseUrl}/fanhao`, { waitUntil: "domcontentloaded" });
    await page.locator(".person-index-card", { hasText: people[0].name }).waitFor();
    if (kind === "people") await page.locator(".person-index-card", { hasText: people[0].name }).click();
    else {
      const tab = page.locator(`[data-view="${kind}"]`);
      if (!await tab.isVisible()) await page.locator("#fanhaoNavigationButton").click();
      await tab.click();
      if (kind === "studios") await page.locator(".studio-card", { hasText: "请求测试片商" }).click();
    }
  }
}

async function verifyWorkSearchShortcut(page) {
  const search = page.locator("#workSearch");
  assert.equal(await search.getAttribute("aria-keyshortcuts"), "/");
  assert.equal(await page.locator(".work-search .search-shortcut-hint").textContent(), "/");
  assert(await search.evaluate((input) => {
    const field = input.getBoundingClientRect();
    const hint = input.nextElementSibling.getBoundingClientRect();
    return hint.width > 0 && hint.left >= field.right
      && Math.abs((field.top + field.bottom) - (hint.top + hint.bottom)) < 2;
  }), "the search shortcut hint sits to the right of the input on the same row");
  await page.evaluate(() => {
    const panel = document.createElement("section"); panel.id = "shortcutFixture";
    panel.innerHTML = '<button id="shortcutAway">Other action</button><textarea id="shortcutText"></textarea><div id="shortcutEditable" contenteditable="true">Editable</div><div id="shortcutModal" role="dialog" hidden><button id="shortcutModalAction">Modal action</button></div><dialog id="shortcutNative"><button id="shortcutNativeAction">Dialog action</button></dialog>';
    document.body.append(panel);
    document.querySelector("#workSearch").value = "Existing query";
  });
  const away = page.locator("#shortcutAway");
  const focused = locator => locator.evaluate(node => document.activeElement === node);
  try {
    await away.focus(); await page.keyboard.press("/");
    assert.equal(await focused(search), true, "slash focuses global work search");
    assert.deepEqual(await search.evaluate(input => [input.selectionStart, input.selectionEnd, input.value]), [0, 14, "Existing query"], "shortcut selects the existing query without changing it");
    assert.equal(await search.evaluate(input => input.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }))), true, "slash remains available while editing the search itself");

    const textarea = page.locator("#shortcutText");
    await textarea.focus(); await page.keyboard.press("/");
    assert.equal(await textarea.inputValue(), "/");
    assert.equal(await focused(textarea), true, "typing a slash in another field retains that field");
    const editable = page.locator("#shortcutEditable");
    await editable.focus(); await page.keyboard.press("/");
    assert.equal(await focused(editable), true, "contenteditable keeps its native typing behavior");

    await page.evaluate(() => { document.querySelector("#shortcutModal").hidden = false; });
    const modalAction = page.locator("#shortcutModalAction");
    await modalAction.focus(); await page.keyboard.press("/");
    assert.equal(await focused(modalAction), true, "a visible custom dialog owns keyboard focus");
    await page.evaluate(() => { document.querySelector("#shortcutModal").hidden = true; document.querySelector("#shortcutNative").showModal(); });
    const nativeAction = page.locator("#shortcutNativeAction");
    await nativeAction.focus(); await page.keyboard.press("/");
    assert.equal(await focused(nativeAction), true, "a native modal dialog must not send focus behind itself");
    await page.evaluate(() => document.querySelector("#shortcutNative").close());
    await away.focus(); await page.keyboard.press("/");
    assert.equal(await focused(search), true, "hidden dialogs do not block the shortcut");

    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }, { prevented: true }]) {
      await away.focus();
      const cancelled = await away.evaluate((node, init) => {
        const event = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true, ...init });
        if (init.prevented) event.preventDefault();
        node.dispatchEvent(event); return event.defaultPrevented;
      }, init);
      assert.equal(cancelled, Boolean(init.prevented), `shortcut must preserve modifier, repeat and input-method events: ${JSON.stringify(init)}`);
      assert.equal(await focused(away), true);
    }
    for (const property of ["disabled", "readOnly", "hidden", "inert"]) {
      await search.evaluate((input, property) => { input[property] = true; }, property);
      await away.focus(); await page.keyboard.press("/");
      assert.equal(await focused(away), true, `${property} search cannot take shortcut focus`);
      await search.evaluate((input, property) => { input[property] = false; }, property);
    }
  } finally {
    await page.evaluate(() => { document.querySelector("#workSearch").value = ""; document.querySelector("#shortcutFixture").remove(); window.scrollTo(0, 0); });
  }
}

async function startFixtureServer(serverPort) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      if (/(?:^|; )fixtureNovelLibraryAdmin=1(?:;|$)/.test(request.headers.cookie || "")) {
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

async function verifyNovelLibraryIntent(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const search = page.locator("input[aria-label='搜索小说']");
  const bookTitle = () => page.locator(".novel-book-row h3");
  async function submitSearch(value) {
    await search.fill(value);
    await search.press("Enter");
  }
  try {
    await page.goto(`${baseUrl}/novels`, { waitUntil: "domcontentloaded" });
    await bookTitle().waitFor({ state: "visible", timeout: 5000 });

    const staleSuccess = deferNextNovelRequest();
    await submitSearch("旧成功");
    await staleSuccess.requested;
    await submitSearch("最新成功");
    await bookTitle().filter({ hasText: "最新成功" }).waitFor({ state: "visible", timeout: 5000 });
    staleSuccess.release();
    await page.waitForTimeout(50);
    assert.equal(await bookTitle().textContent(), "最新成功", "a stale successful novel response must not replace the latest search");
    assert.match(page.url(), /\?q=%E6%9C%80%E6%96%B0%E6%88%90%E5%8A%9F/, "the URL must retain the latest successful search");

    const staleFailure = deferNextNovelRequest({ reject: true });
    await submitSearch("旧失败");
    await staleFailure.requested;
    await submitSearch("最新失败后搜索");
    await bookTitle().filter({ hasText: "最新失败后搜索" }).waitFor({ state: "visible", timeout: 5000 });
    staleFailure.release();
    await page.waitForTimeout(50);
    assert.equal(await bookTitle().textContent(), "最新失败后搜索", "a stale failed novel response must not replace the latest search status or result");
    assert.equal(await page.locator(".novel-empty-card", { hasText: "fixture stale novel request failed" }).count(), 0, "a stale error must not render an error state");

    const staleFinally = deferNextNovelRequest();
    await submitSearch("旧 finally");
    await staleFinally.requested;
    const latestPending = deferNextNovelRequest();
    await submitSearch("最新仍在读取");
    await latestPending.requested;
    staleFinally.release();
    await page.locator(".novel-home-loading", { hasText: "正在读取小说书库" }).waitFor({ state: "visible", timeout: 5000 });
    assert.match(page.url(), /\?q=%E6%9C%80%E6%96%B0%E4%BB%8D%E5%9C%A8%E8%AF%BB%E5%8F%96/, "a stale completion must not rewrite the pending latest route");
    latestPending.release();
    await bookTitle().filter({ hasText: "最新仍在读取" }).waitFor({ state: "visible", timeout: 5000 });

    await page.getByRole("button", { name: "测试作者" }).click();
    await page.locator(".novel-author-profile-head").waitFor({ state: "visible", timeout: 5000 });
    assert.match(page.url(), /\/novels\/authors\//, "author navigation must write an author route");
    await page.getByRole("button", { name: "书库" }).click();
    await page.getByRole("button", { name: /科幻/ }).click();
    await bookTitle().filter({ hasText: "科幻" }).waitFor({ state: "visible", timeout: 5000 });
    assert.match(page.url(), /category=%E7%A7%91%E5%B9%BB/, "category navigation must write its route");

    await submitSearch("前进后退一");
    await bookTitle().filter({ hasText: "前进后退一" }).waitFor({ state: "visible", timeout: 5000 });
    await submitSearch("前进后退二");
    await bookTitle().filter({ hasText: "前进后退二" }).waitFor({ state: "visible", timeout: 5000 });
    await page.goBack();
    await bookTitle().filter({ hasText: "前进后退一" }).waitFor({ state: "visible", timeout: 5000 });
    await page.goForward();
    await bookTitle().filter({ hasText: "前进后退二" }).waitFor({ state: "visible", timeout: 5000 });

    await submitSearch("当前失败");
    await page.locator(".novel-empty-card", { hasText: "fixture current novel request failed" }).waitFor({ state: "visible", timeout: 5000 });
    assert.match(page.url(), /\?q=%E5%BD%93%E5%89%8D%E5%A4%B1%E8%B4%A5/, "a current failed search must retain its intended URL");
    assert.equal(await page.locator(".novel-home-loading").count(), 0, "a current failed search must clear its loading state");
    await submitSearch("失败后恢复");
    await bookTitle().filter({ hasText: "失败后恢复" }).waitFor({ state: "visible", timeout: 5000 });

  } finally {
    await page.close();
  }
}

async function verifyNovelLibraryAppendRecovery(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const requests = [];
  const pageErrors = [];
  const total = 120;
  const draft = "尚未提交的搜索草稿";
  const base = fixtureNovels(new URL("/api/novels", baseUrl));
  const books = Array.from({ length: total }, (_, index) => ({
    ...base.books[0],
    id: `fixture-append-novel-${index + 1}`,
    title: `分页测试小说 ${String(index + 1).padStart(3, "0")}`
  }));
  let releaseAppend;
  let releaseRetry;
  const pendingAppend = new Promise((resolve) => { releaseAppend = resolve; });
  const pendingRetry = new Promise((resolve) => { releaseRetry = resolve; });
  let failLastPage = true;
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  async function assertRetained(snapshot, message) {
    const actual = await page.evaluate((original) => {
      const rows = [...document.querySelectorAll(".novel-book-row")];
      return {
        rows: original.rows.every((row, index) => row === rows[index] && row.isConnected),
        list: original.list === document.querySelector(".novel-book-list"),
        search: original.search === document.querySelector("input[aria-label='搜索小说']"),
        draft: original.search.value,
        focus: document.activeElement === original.focusTarget
      };
    }, snapshot);
    assert.deepEqual(actual, { rows: true, list: true, search: true, draft, focus: true }, message);
  }
  async function scrollToTail() {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
  }
  try {
    await page.route((url) => url.pathname === "/api/novels", async (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get("offset") || 0);
      const limit = Number(url.searchParams.get("limit") || 48);
      requests.push(offset);
      if (offset === 48) await pendingAppend;
      if (offset === 96) {
        if (failLastPage) return route.fulfill({ status: 503, json: { error: "fixture next page unavailable" } });
        await pendingRetry;
      }
      return route.fulfill({ json: {
        ...base,
        books: books.slice(offset, offset + limit),
        limit,
        offset,
        total,
        facets: [{ name: "科幻", count: total }],
        summary: { categories: [{ name: "科幻", count: total }], totals: { authors: 1, books: total, bytes: total * 12000, chapters: total * 3 } }
      } });
    });
    await page.goto(`${baseUrl}/novels`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.querySelectorAll(".novel-book-row").length === 48);
    assert.equal(await page.locator(".novel-library h1").textContent(), "小说书库");
    assert.equal(await page.locator(".novel-results-heading h2").textContent(), "全部作品");
    assert.equal(await page.locator(".novel-results-count").textContent(), "120 本", "the result count must describe all matching books, not only the loaded page");
    const search = page.getByRole("searchbox", { name: "搜索小说" });
    await search.fill(draft);
    const originalNodes = await page.evaluateHandle(() => {
      const rows = [...document.querySelectorAll(".novel-book-row")];
      const focusTarget = rows.at(-1).querySelector(".novel-book-detail");
      focusTarget.focus({ preventScroll: true });
      return { rows, list: rows[0].parentElement, search: document.querySelector("input[aria-label='搜索小说']"), focusTarget };
    });
    await scrollToTail();
    await page.locator(".novel-library-autoload", { hasText: "正在继续加载" }).waitFor({ state: "visible" });
    assert.deepEqual(requests, [0, 48], "scrolling into the tail must request exactly the next page");
    await assertRetained(originalNodes, "starting an append must preserve all existing rows, row focus and the unsubmitted search draft");
    const scrollBeforeAppend = await page.evaluate(() => window.scrollY);
    releaseAppend();
    await page.waitForFunction(() => document.querySelectorAll(".novel-book-row").length === 96);
    await assertRetained(originalNodes, "a successful append must retain the existing DOM and focused detail button");
    assert(Math.abs(await page.evaluate(() => window.scrollY) - scrollBeforeAppend) < 4, "appending books must retain the current scroll position");
    assert.match(await page.locator(".novel-library-autoload").textContent(), /已显示 96 \/ 120 本/);

    const loadedNodes = await page.evaluateHandle(() => {
      const rows = [...document.querySelectorAll(".novel-book-row")];
      const search = document.querySelector("input[aria-label='搜索小说']");
      search.focus({ preventScroll: true });
      return { rows, list: rows[0].parentElement, search, focusTarget: search };
    });
    await scrollToTail();
    const retry = page.getByRole("button", { name: "重试加载", exact: true });
    await retry.waitFor({ state: "visible" });
    assert.match(await page.locator(".novel-library-autoload").textContent(), /加载中断：fixture next page unavailable/);
    await assertRetained(loadedNodes, "a failed append must retain every loaded row and the focused search draft");
    for (let index = 0; index < 2; index += 1) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.waitForTimeout(50);
      await scrollToTail();
      await page.waitForTimeout(100);
    }
    assert.deepEqual(requests, [0, 48, 96], "a visible failed sentinel must not retry automatically, including after scrolling away and back");
    assert.equal(await page.locator(".novel-book-row").count(), 96, "a failed page must leave already loaded books available");

    failLastPage = false;
    await retry.click();
    await page.locator(".novel-library-autoload", { hasText: "正在继续加载" }).waitFor({ state: "visible" });
    await page.evaluate((original) => original.search.focus({ preventScroll: true }), loadedNodes);
    await assertRetained(loadedNodes, "explicit retry must preserve the list and search input while pending");
    releaseRetry();
    await page.waitForFunction(() => document.querySelectorAll(".novel-book-row").length === 120);
    await assertRetained(loadedNodes, "the successful retry must append without replacing any previous rows or focused input");
    assert.deepEqual(await page.locator(".novel-book-row h3").allTextContents(), books.map((book) => book.title), "successful pages must retain order without duplicates or omissions");
    assert.match(await page.locator(".novel-library-autoload").textContent(), /已显示 120 \/ 120 本/);
    assert.equal(await retry.count(), 0);
    assert.equal(await page.getByRole("button", { name: "加载更多", exact: true }).count(), 0);
    await scrollToTail();
    await page.waitForTimeout(150);
    assert.deepEqual(requests, [0, 48, 96, 96], "loading every book must stop further pagination requests");
    assert.equal(await search.inputValue(), draft);
    assert.deepEqual(pageErrors, [], "novel pagination recovery must not produce browser errors");
  } finally {
    releaseAppend();
    releaseRetry();
    await page.close();
  }
}

async function verifyAndroidAppConfirmation(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    await page.locator("#appConfirmOverlay").waitFor({ state: "attached", timeout: 5000 });
    await page.evaluate(() => {
      const settings = document.querySelector("#settingsOverlay");
      if (settings) settings.hidden = false;
    });
    await page.locator("#clearResponseCacheButton").click();
    await page.locator("#appConfirmOverlay").waitFor({ state: "visible", timeout: 5000 });

    const opened = await page.evaluate(() => {
      const overlay = document.querySelector("#appConfirmOverlay");
      const sheet = document.querySelector("#appConfirmSheet");
      const mark = document.querySelector("#appConfirmMark");
      const accept = document.querySelector("#appConfirmAcceptButton");
      const siblings = [...(overlay?.parentElement?.children || [])].filter((element) => element !== overlay);
      return {
        tone: overlay?.dataset.tone,
        role: sheet?.getAttribute("role"),
        mark: mark?.textContent,
        acceptPrimary: accept?.classList.contains("primary"),
        acceptDanger: accept?.classList.contains("danger"),
        bodyLocked: document.body.classList.contains("app-confirm-open"),
        backgroundInert: siblings.length > 0 && siblings.every((element) => element.inert)
      };
    });
    assert.deepEqual(opened, {
      tone: "standard",
      role: "dialog",
      mark: "i",
      acceptPrimary: true,
      acceptDanger: false,
      bodyLocked: true,
      backgroundInert: true
    });

    await page.locator("#appConfirmCancelButton").focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "appConfirmAcceptButton", "Shift+Tab must wrap to the last confirmation action");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "appConfirmCancelButton", "Tab must wrap to the first confirmation action");

    await page.locator("#appConfirmCancelButton").click();
    await page.locator("#appConfirmOverlay").waitFor({ state: "hidden", timeout: 5000 });
    await page.waitForTimeout(80);
    const closed = await page.evaluate(() => {
      const overlay = document.querySelector("#appConfirmOverlay");
      const siblings = [...(overlay?.parentElement?.children || [])].filter((element) => element !== overlay);
      return {
        bodyLocked: document.body.classList.contains("app-confirm-open"),
        backgroundRestored: siblings.every((element) => !element.inert),
        focusedId: document.activeElement?.dataset?.bottomKey || document.activeElement?.id || document.activeElement?.tagName || ""
      };
    });
    assert.deepEqual(closed, { bodyLocked: false, backgroundRestored: true, focusedId: "clearResponseCacheButton" });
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
    await page.locator(".tools-settings-section button").first().click();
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
    fs.mkdirSync(path.join(root, ".codex-artifacts"), { recursive: true });
    await page.locator('[aria-labelledby="appUpdateTitle"]').screenshot({ path: path.join(root, ".codex-artifacts", "android-default-update-sources.png") });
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
    { saved: { view: "tools", params: {} }, view: "tools", bottom: "tools", label: "我的", message: "正在准备我的页面", theme: "light" },
    { saved: { view: "channel", params: { mode: "manga" } }, view: "channel", bottom: "photo", label: "韩漫", message: "正在打开漫画书库", theme: "dark" },
    { saved: { view: "channel", params: { mode: "photo", photoView: "collections" } }, view: "channel", bottom: "photo", label: "套图", message: "正在打开套图", theme: "light" },
    { saved: { view: "channel", params: { mode: "manga" } }, hash: "#people?scope=western", view: "people", bottom: "fanhao", label: "欧美", message: "正在打开欧美人物", theme: "dark" },
    { saved: null, view: "people", bottom: "fanhao", label: "番号", message: "正在打开番号人物", theme: "light" }
  ];
  for (const scenario of cases) {
    const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let releaseScript;
    let releaseCatalog;
    let releaseLibrary;
    const scriptGate = new Promise((resolve) => { releaseScript = resolve; });
    const catalogGate = new Promise((resolve) => { releaseCatalog = resolve; });
    const libraryGate = new Promise((resolve) => { releaseLibrary = resolve; });
    let markCatalog;
    let markLibrary;
    const catalogRequested = new Promise((resolve) => { markCatalog = resolve; });
    const libraryRequested = new Promise((resolve) => { markLibrary = resolve; });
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
        markCatalog();
        await catalogGate;
        await route.continue();
      });
      await page.route((url) => url.pathname === "/api/library", async (route) => {
        markLibrary();
        await libraryGate;
        await route.continue();
      });
      await page.goto(`${baseUrl}/android-client/index.html${scenario.hash || ""}`, { waitUntil: "commit" });
      await page.locator("#appStartup").waitFor({ state: "visible", timeout: 5000 });
      assert.equal(await page.locator(".app-shell").isVisible(), false, "static HTML must not expose the old homepage before the application script loads");
      assert.equal(await page.locator(".bottom-nav").isVisible(), false, "the uninitialized default navigation must not be exposed to sighted or keyboard users");
      releaseScript();
      await Promise.race([catalogRequested, page.waitForTimeout(10000).then(() => { throw new Error("Android startup did not request its catalog"); })]);
      assert.equal(await page.locator("#appStartupMessage").textContent(), scenario.message, "startup feedback must describe the restored route, with deep links taking precedence");
      assert.equal(await page.locator("html").getAttribute("data-theme"), scenario.theme, "the startup surface must use the selected application theme");
      await Promise.race([libraryRequested, page.waitForTimeout(10000).then(() => { throw new Error("Android startup did not request its library"); })]);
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
      if (scenario.view === "people" && !scenario.hash) {
        assert.equal(await page.locator(".route-loading").isVisible(), true, "uncached main people must show loading, not a false empty library");
      }
      if (scenario.view === "tools") {
        await page.evaluate(() => { window.startupToolsNode = document.querySelector(".tools-profile-header"); });
      }
      releaseCatalog();
      releaseLibrary();
      await page.waitForFunction(() => document.querySelector("#statusText")?.textContent === "已连接");
      if (scenario.view === "tools") {
        assert.equal(await page.evaluate(() => window.startupToolsNode === document.querySelector(".tools-profile-header")), true, "successful background bootstrap must not replace the active local tools DOM");
      }
      assert.deepEqual(errors, [], `startup ${scenario.label} must not raise page errors`);
    } finally {
      releaseScript();
      releaseCatalog();
      releaseLibrary();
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
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.addInitScript((saved) => {
        localStorage.clear();
        localStorage.setItem("fanhao.serverUrl", location.origin);
        localStorage.setItem("fanhao.android.lastView", JSON.stringify(saved));
      }, saved);
      await page.route((url) => url.pathname.startsWith("/api/"), (route) => route.fulfill({
        status: 503, contentType: "application/json", body: JSON.stringify({ error: "fixture server unavailable" })
      }));
      await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
      await page.locator("#appStartup").waitFor({ state: "hidden", timeout: 5000 });
      await page.waitForFunction(() => document.querySelector("#statusText")?.textContent.includes("连接失败"));
      assert.equal(await page.locator("#contentPanel").getAttribute("data-view"), saved.view, "an unavailable uncached library must not redirect the restored route to the legacy home");
      assert.equal(await page.locator("#settingsOverlay").isVisible(), false, "connection failure must not force a settings sheet over the user's route");
      assert.equal(await page.locator(".bottom-nav").isVisible(), true);
      await page.locator(".bottom-nav [data-module-id='tools']").click();
      await page.locator(".tools-profile-header").waitFor({ state: "visible", timeout: 5000 });
      await page.locator(".tools-settings-section button").first().click();
      await page.locator("#settingsOverlay").waitFor({ state: "visible" });
      await page.locator("[data-theme-choice='dark']").click();
      assert.equal(await page.locator("html").getAttribute("data-theme"), "dark", "local settings must be usable while every API is unavailable");
      await page.locator("#settingsCloseButton").click();
      await page.locator("#settingsOverlay").waitFor({ state: "hidden" });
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
    await retryPage.route((url) => url.pathname === "/api/library" && !url.search, async (route) => {
      libraryRequests += 1;
      if (libraryRequests === 1 || offlineCacheMode) return route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"fixture library offline"}' });
      await retryGate;
      await route.continue();
    });
    await retryPage.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    const retry = retryPage.getByRole("button", { name: "重新连接", exact: true });
    await retry.waitFor({ state: "visible", timeout: 5000 });
    fs.mkdirSync(path.join(root, ".codex-artifacts"), { recursive: true });
    await retryPage.screenshot({ path: path.join(root, ".codex-artifacts", "228-offline-startup-fixture.png") });
    assert.equal(await retryPage.locator("#contentPanel").getAttribute("data-view"), "people");
    await retry.evaluate((button) => { button.click(); button.click(); });
    await retryPage.locator(".route-loading").waitFor({ state: "visible" });
    await retryPage.waitForTimeout(80);
    assert.equal(libraryRequests, 2, "repeated retry taps must share one library request");
    releaseRetry();
    await retryPage.locator(".people-grid .index-person-card").first().waitFor({ state: "visible", timeout: 5000 });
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
  let markOld;
  const oldGate = new Promise((resolve) => { releaseOld = resolve; });
  const oldRequested = new Promise((resolve) => { markOld = resolve; });
  try {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
      localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "tools", params: {} }));
    });
    await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/library" && !url.search && url.origin === baseUrl) {
        markOld();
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
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    await oldRequested;
    await page.locator(".tools-profile-header").waitFor({ state: "visible", timeout: 5000 });
    await page.evaluate(() => { window.startupToolsNode = document.querySelector(".tools-profile-header"); });
    await page.locator(".tools-settings-section button").first().click();
    const nextBase = baseUrl.replace("127.0.0.1", "localhost");
    await page.locator("#serverUrl").fill(nextBase);
    await page.locator("#connectForm").evaluate((form) => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#statusText")?.textContent === "已连接");
    await page.locator("#settingsCloseButton").click();
    await page.locator("#settingsOverlay").waitFor({ state: "hidden" });
    await page.evaluate(() => { window.startupToolsNode = document.querySelector(".tools-profile-header"); });
    releaseOld();
    await page.waitForTimeout(150);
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
    await page.waitForFunction(() => document.querySelector("#statusText")?.textContent.includes("连接失败"));
    await page.evaluate(() => document.querySelector("#profileSettingsButton").click());
    const connect = page.locator("#connectServerButton");
    await connect.waitFor({ state: "visible" });
    assert.deepEqual(await page.locator(".server-list [data-url]").evaluateAll((buttons) => buttons.map((button) => ({ url: button.dataset.url, label: button.textContent }))), [
      { url: "http://192.168.31.86:29998", label: "192.168.31.86" },
      { url: "http://xc213618.ddns.me:29998", label: "xc213618.ddns.me" }
    ], "the content-service section must show exactly the requested LAN and DDNS presets, not the obsolete private addresses");
    fs.mkdirSync(path.join(root, ".codex-artifacts"), { recursive: true });
    await page.locator(".settings-connection-group").screenshot({ path: path.join(root, ".codex-artifacts", "android-content-server-defaults.png") });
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
    await page.waitForTimeout(80);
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

async function verifyAndroidPersonWorkSearch(browser) {
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true });
  const pageErrors = [], requests = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const person = { id: "main-person", name: "测试女优", workCount: 160 };
  const works = Array.from({ length: 160 }, (_, index) => ({
    id: `person-search-${index + 1}`, personId: person.id, personName: person.name,
    title: `ABC-${String(index + 1).padStart(3, "0")} ${index === 159 ? "深处标题" : "Synthetic work"}`,
    videos: [], infoSummary: { releaseDate: "2024-01-01" }, updatedAt: "2024-01-01"
  }));
  let retryCount = 0, failCachedRead = false, releasePending, pendingStarted;
  const pending = new Promise(resolve => { releasePending = resolve; });
  const started = new Promise(resolve => { pendingStarted = resolve; });
  try {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
    });
    await page.route(url => url.pathname === `/api/people/${person.id}`, async route => {
      const params = new URL(route.request().url()).searchParams;
      const query = params.get("q") || "";
      requests.push(params);
      if (query === "过期关键词") { pendingStarted(); await pending; }
      if (query === "ABC-160" && (++retryCount === 1 || failCachedRead)) {
        await route.fulfill({ status: 503, json: { error: "合成请求暂时中断" } });
        return;
      }
      const matches = query && query !== "旧服务" ? works.filter(work => work.title.includes(query)) : works;
      await route.fulfill({ json: {
        person, works: matches.slice(0, Number(params.get("limit"))), total: matches.length, filmographyCount: works.length,
        facets: { all: matches.length, localOnly: matches.length }, year: params.get("year"),
        years: [{ value: "all", label: "全部年份", count: works.length }, { value: "2024", label: "2024 年", count: works.length }],
        ...(query && query !== "旧服务" ? { query } : {})
      } }).catch(() => {});
    });
    await page.route(url => url.pathname === "/api/works/person-search-160", route => route.fulfill({ json: { work: works.at(-1), person } }));
    await page.goto(`${baseUrl}/android-client/index.html#personDetail?personId=main-person&scope=main`, { waitUntil: "domcontentloaded" });
    const toolbar = page.locator(".person-detail-work-toolbar");
    const form = page.locator(".person-detail-work-search");
    const input = form.getByRole("searchbox");
    const target = page.locator('[data-work-detail-id="person-search-160"]');
    await toolbar.waitFor();
    assert.equal(await target.count(), 0, "the target starts beyond the first loaded page");
    assert.equal(await form.evaluate(node => node.scrollWidth <= node.clientWidth
      && [...node.children].every(control => control.getBoundingClientRect().height >= 44)), true);
    await toolbar.getByRole("button", { name: /年份/ }).click();
    await page.getByRole("dialog", { name: "发行年份" }).getByRole("button", { name: /2024 年/ }).click();
    await toolbar.getByRole("button", { name: /年份，当前2024 年/ }).waitFor();
    await toolbar.getByRole("button", { name: /排序/ }).click();
    await page.getByRole("dialog", { name: "作品排序" }).getByRole("button", { name: "标题", exact: true }).click();
    await toolbar.getByRole("button", { name: /排序，当前标题/ }).waitFor();
    await toolbar.getByRole("button", { name: /筛选/ }).click();
    await page.getByRole("dialog", { name: "作品筛选" }).getByRole("button", { name: /本地/ }).click();
    await toolbar.getByRole("button", { name: /筛选，当前本地/ }).waitFor();

    await input.evaluate(node => {
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      node.value = "ABC-160";
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      node.form.requestSubmit();
    });
    assert.equal(requests.some(params => params.has("q")), false, "confirming a composition candidate must not start a search");
    await input.press("Enter");
    const error = page.locator(".person-detail-work-error");
    await error.getByText("合成请求暂时中断").waitFor();
    assert.equal(await input.inputValue(), "ABC-160");
    assert.match(new URL(page.url()).hash, /query=ABC-160/);
    await error.getByRole("button", { name: "重试" }).click();
    await target.waitFor();
    assert.equal(await page.locator(".person-detail-work-results .work-card").count(), 1);
    assert.deepEqual(["q", "limit", "offset", "scope", "year", "sort", "filter"].map(key => requests.at(-1).get(key)),
      ["ABC-160", "48", "0", "main", "2024", "title", "localOnly"]);

    await target.click();
    await page.locator(".work-detail-hero").waitFor();
    failCachedRead = true;
    await page.locator(".fanhao-detail-chrome-back").click();
    await target.waitFor();
    await error.getByText(/当前显示本地缓存/).waitFor();
    assert.equal(await input.inputValue(), "ABC-160");
    assert.match(new URL(page.url()).hash, /query=ABC-160/);
    failCachedRead = false;
    await error.getByRole("button", { name: "重试" }).click();
    await error.waitFor({ state: "hidden" });
    await target.waitFor();

    await input.fill("过期关键词");
    await input.press("Enter");
    await started;
    await input.fill("深处标题");
    await input.press("Enter");
    await target.waitFor();
    releasePending();
    await page.waitForFunction(() => new URLSearchParams(location.hash.split("?")[1]).get("query") === "深处标题");
    assert.equal(await input.inputValue(), "深处标题");
    assert.equal(await target.count(), 1);

    await input.fill("Synthetic work");
    await input.press("Enter");
    const continuation = page.locator(".person-detail-work-results .load-more button");
    await continuation.waitFor();
    const moreRequested = page.waitForRequest(request => {
      const params = new URL(request.url()).searchParams;
      return params.get("q") === "Synthetic work" && params.get("limit") === "96";
    });
    await continuation.click();
    await moreRequested;
    await page.locator('[data-work-detail-id="person-search-90"]').waitFor();
    assert.equal(await input.inputValue(), "Synthetic work");

    await input.fill("旧服务");
    await input.press("Enter");
    await error.getByText(/请更新电脑端/).waitFor();
    assert.equal(await page.locator(".person-detail-work-results .work-card").count(), 0);
    await form.getByRole("button", { name: "清除作品搜索" }).click();
    await toolbar.waitFor();
    assert.equal(await input.inputValue(), "");
    assert.equal(requests.at(-1).has("q"), false);
    assert.deepEqual(pageErrors, []);
  } finally {
    releasePending();
    await page.close();
  }
}

async function verifyAndroidPhotoCatalog(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  const errors = [];
  const requests = [];
  let adminRequests = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  const collections = [
    { id: "many", title: "A 最多", albumCount: 214, size: 300, updatedAt: "2026-01-01" },
    { id: "large", title: "B 最大", albumCount: 153, size: 400, updatedAt: "2026-02-01" },
    { id: "new", title: "C 最近", albumCount: 92, size: 200, updatedAt: "2026-03-01" }
  ].map((item, index) => ({ ...item, type: "photoCollection", collectionId: item.id, category: "我喜欢的", coverUrl: index < 2 ? `/photo-catalog-cover-${index}.svg` : "" }));
  const lazyCollections = Array.from({ length: 12 }, (_, index) => ({
    id: `lazy-${index}`, collectionId: `lazy-${index}`, type: "photoCollection", category: "新增分类",
    title: `懒加载${index}`, albumCount: 20 - index, coverUrl: `/photo-catalog-cover-lazy-${index}.svg`
  }));
  let releaseCovers;
  const coversReady = new Promise((resolve) => { releaseCovers = resolve; });
  try {
    await page.route("**/photo-catalog-cover-*.svg", async (route) => {
      await coversReady;
      const wide = route.request().url().includes("cover-0");
      await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${wide ? 1200 : 300}" height="${wide ? 400 : 1600}"><rect width="100%" height="100%" fill="#527ba3"/></svg>` });
    });
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("fanhao.serverUrl", location.origin);
      localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "channel", params: { mode: "photo", photoView: "collections", category: "我喜欢的" } }));
    });
    await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith("/api/admin/")) adminRequests += 1;
      if (url.pathname === "/api/photo-sets/photo-issue") return route.fulfill({ json: { album: {
        id: "photo-issue", title: "本合集第一期", category: "我喜欢的", imageCount: 0, images: []
      } } });
      if (url.pathname !== "/api/image-library/items") return route.fulfill({ json: await fixtureApi(url) });
      requests.push(url);
      const collection = url.searchParams.get("collection") || "";
      const category = url.searchParams.get("category") || "all";
      const selected = collections.find((item) => item.id === collection);
      const items = collection
        ? [{ id: "photo-issue", type: "photo", title: "本合集第一期", category, size: 10, coverUrl: "/photo-catalog-cover-0.svg" }]
        : [{ id: "outer-directory", type: "photoCollectionCategory", title: "T:/ 我喜欢的", category, collections: category === "新增分类" ? lazyCollections : collections }];
      await route.fulfill({ json: {
        mode: "photo", photoView: collection ? "albums" : "collections", collection, category,
        sort: url.searchParams.get("sort"), items, total: items.length,
        collectionSummary: selected ? { ...selected, count: 1 } : null,
        scannedAt: "2026-08-30T00:00:00Z", facets: { people: [], categories: [{ value: "新增分类", count: 12 }] }
      } });
    });
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    const cards = page.locator(".photo-catalog-grid .channel-summary > strong");
    await cards.first().waitFor({ state: "visible", timeout: 10000 });
    assert.deepEqual(await cards.allTextContents(), ["A 最多", "B 最大", "C 最近"], "the category must show real collections ordered by issue count, not its outer directory");
    assert.equal(requests[0].searchParams.get("sort"), "count", "restored legacy photo roots must adopt the Web default sort");
    assert.equal(await page.locator(".photo-mode-row, .photo-index-manager, .photo-filter-wrap").count(), 0, "catalog browsing must not duplicate navigation, maintenance or an empty people filter");
    assert.doesNotMatch(await page.locator("#viewMeta").textContent(), /索引|缓存|更新/);
    assert.match(await page.locator("#viewMeta").textContent(), /3 \/ 3 合集/, "catalog totals must count child collections");
    assert.equal(await page.locator(".photo-chrome-tabs [aria-current='page']").textContent(), "我喜欢的");
    const chromeStyle = await page.locator(".photo-chrome-tabs .active").evaluate((button) => ({
      size: getComputedStyle(button).fontSize,
      underline: getComputedStyle(button, "::after").height,
      fill: getComputedStyle(button).backgroundColor
    }));
    assert.deepEqual(chromeStyle, { size: "16px", underline: "3px", fill: "rgba(0, 0, 0, 0)" }, "photo tabs must share the FanHao text-and-underline style");
    const geometry = await page.locator(".photo-feed-appbar").evaluate((bar) => {
      const nav = bar.querySelector("nav").getBoundingClientRect();
      const actions = bar.querySelector(".fanhao-feed-appbar-actions").getBoundingClientRect();
      return { overlaps: nav.right > actions.left, overflows: bar.getBoundingClientRect().right > innerWidth };
    });
    assert.deepEqual(geometry, { overlaps: false, overflows: false }, "categories must not overlap fixed sort and search actions");
    const coverGeometry = () => page.locator(".photo-collection-card").evaluateAll((cards) => cards.map((card) => {
      const cover = card.firstElementChild.getBoundingClientRect();
      const title = card.querySelector(".channel-summary").getBoundingClientRect();
      return { width: cover.width, height: cover.height, titleTop: title.top };
    }));
    const beforeCovers = await coverGeometry();
    releaseCovers();
    await page.waitForFunction(() => document.querySelectorAll(".photo-collection-card img").length === 2);
    const afterCovers = await coverGeometry();
    assert.deepEqual(afterCovers, beforeCovers, "landscape and tall covers must not resize collection cards or move their titles after loading");
    assert.ok(afterCovers.every(({ width, height }) => Math.abs(height - width * 4 / 3) < 1), "loaded and missing covers must share the same 3:4 frame");
    assert.equal(afterCovers[0].titleTop, afterCovers[1].titleTop, "titles in the same collection row must align");
    for (const [label, order] of [["最近更新", ["C 最近", "B 最大", "A 最多"]], ["容量最大", ["B 最大", "A 最多", "C 最近"]], ["名称排序", ["A 最多", "B 最大", "C 最近"]]]) {
      await page.locator(".photo-sort-action").click();
      await page.getByRole("dialog", { name: "套图排序" }).getByRole("button", { name: label, exact: true }).click();
      await page.waitForFunction((expected) => JSON.stringify([...document.querySelectorAll(".photo-catalog-grid .channel-summary > strong")].map((node) => node.textContent)) === JSON.stringify(expected), order);
      await page.waitForFunction(() => document.querySelectorAll(".photo-collection-card img").length === 2);
      assert.ok((await coverGeometry()).every(({ width, height }) => Math.abs(height - width * 4 / 3) < 1), "cached covers must retain their frame after sorting");
    }
    await page.locator(".photo-collection-card").first().click();
    await page.locator(".photo-masonry-list").waitFor({ state: "visible" });
    await page.locator(".photo-masonry-list img").waitFor({ state: "visible" });
    const albumCover = await page.locator(".photo-masonry-list img").boundingBox();
    assert.ok(Math.abs(albumCover.height - albumCover.width / 3) < 1, "album masonry must retain its source aspect ratio instead of being cropped like collection covers");
    assert.equal(requests.at(-1).searchParams.get("collection"), "many", "collection clicks must request the actual child id");
    assert.equal(requests.at(-1).searchParams.get("category"), "我喜欢的", "opening a collection must preserve its category");
    assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true, "system Back must handle the first collection visit instead of sending Android to the desktop");
    await cards.first().waitFor({ state: "visible" });
    assert.match(await page.locator(".photo-sort-action").getAttribute("aria-label"), /名称排序/, "system Back must restore the parent catalog sort");
    await page.locator(".photo-collection-card").first().click();
    await page.locator(".photo-masonry-list").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "返回分类", exact: true }).click();
    await cards.first().waitFor({ state: "visible" });
    assert.equal(await page.locator(".photo-chrome-tabs [aria-current='page']").textContent(), "我喜欢的");
    assert.match(await page.locator(".photo-sort-action").getAttribute("aria-label"), /名称排序/, "the explicit return button must restore the same parent as system Back");
    await page.locator(".photo-collection-card").first().click();
    await page.locator(".photo-masonry-list .channel-card").first().click();
    await page.locator(".photo-detail-summary").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
    await page.locator(".photo-masonry-list").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true, "returning from a detail must not trap Back in duplicate collection history entries");
    await cards.first().waitFor({ state: "visible" });
    assert.match(await page.locator(".photo-sort-action").getAttribute("aria-label"), /名称排序/);
    await page.locator(".photo-chrome-tabs").getByRole("button", { name: "新增分类", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".photo-chrome-tabs [aria-current='page']")?.textContent === "新增分类");
    await cards.filter({ hasText: "懒加载0" }).waitFor({ state: "visible" });
    assert.equal(requests.at(-1).searchParams.get("category"), "新增分类", "server categories must remain reachable through the top navigation");
    assert.equal(requests.at(-1).searchParams.get("collection"), null);
    assert.equal(requests.at(-1).searchParams.get("sort"), "count");
    const lazyCard = page.locator(".photo-collection-card").last();
    assert.equal(await lazyCard.locator("img").count(), 0, "offscreen collection covers must remain lazy");
    const placeholderFrame = await lazyCard.locator(".photo-collection-cover").boundingBox();
    await lazyCard.scrollIntoViewIfNeeded();
    await lazyCard.locator("img").waitFor({ state: "visible" });
    const loadedFrame = await lazyCard.locator(".photo-collection-cover").boundingBox();
    assert.deepEqual({ width: loadedFrame.width, height: loadedFrame.height }, { width: placeholderFrame.width, height: placeholderFrame.height }, "lazy-loaded covers must not change their frame dimensions");
    const parentScrollY = await page.evaluate(() => window.scrollY);
    await lazyCard.click({ position: { x: 20, y: 20 } });
    await page.locator(".photo-masonry-list").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true);
    await cards.filter({ hasText: "懒加载11" }).waitFor({ state: "visible" });
    await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 3, parentScrollY, { timeout: 3000 });
    await page.addInitScript(() => {
      localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "channel", params: { mode: "photo", photoView: "albums", collection: "many", category: "我喜欢的" } }));
    });
    await page.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    await page.locator(".photo-masonry-list").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true, "restored collection routes without a memory stack must return to their category");
    await cards.first().waitFor({ state: "visible" });
    assert.equal(await page.locator(".photo-chrome-tabs [aria-current='page']").textContent(), "我喜欢的");
    await page.locator(".photo-collection-card").first().click();
    await page.locator(".photo-masonry-list").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), true, "a second collection visit must behave exactly like the first");
    await cards.first().waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.fanhaoHandleNativeBack()), false, "only the actual photo catalog root may hand Back to Android");
    assert.equal(adminRequests, 0, "photo browsing must not poll index maintenance");
    assert.deepEqual(errors, [], "photo catalog flow must not produce browser errors");
  } finally {
    releaseCovers();
    await page.close();
  }
}

async function verifyAndroidMangaReadingProgress(browser) {
  const mangaId = "reading-progress-fixture";
  const progressKey = `fanhao.android.mangaReadingProgress.v2:${JSON.stringify([new URL(baseUrl).origin, "guest"])}`;
  const resumeKey = "fanhao.android.mangaResumeRequest.v1";
  const chapterPath = `/api/manga/${mangaId}/chapters/1`;
  const comic = { id: mangaId, title: "阅读进度测试", chapters: [{ index: 1, title: "第一话", imageCount: 36, downloadedCount: 36 }] };
  const chapter = {
    index: 1, title: "第一话", imageCount: 36, navigation: { position: 1, total: 1 },
    images: Array.from({ length: 36 }, (_, index) => ({ index: index + 1, url: `/manga-reading-fixture/${index + 1}.svg` }))
  };
  for (const scenario of ["first-page", "quick-return", "pagehide", "visibility-hidden", "deactivate", "abort", "append-more", "real-scroll", "resume-after-error", "resume-late-images", "resume-refreshed-cache", "resume-move-before-refresh", "inline-resume"]) {
    const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
    const errors = [];
    let chapterRequests = 0;
    page.on("pageerror", (error) => errors.push(error.message));
    let releaseImages;
    let releaseFresh;
    const imageGate = new Promise((resolve) => { releaseImages = resolve; });
    const freshGate = new Promise((resolve) => { releaseFresh = resolve; });
    const lateImages = scenario === "resume-late-images";
    const refreshedCache = ["resume-refreshed-cache", "resume-move-before-refresh"].includes(scenario);
    try {
      await page.route("**/manga-reading-fixture/*.svg", async (route) => {
        if (lateImages) await imageGate;
        await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="1000"><rect width="400" height="1000" fill="#526782"/></svg>' });
      });
      await page.route((url) => url.pathname.startsWith("/api/manga/"), async (route) => {
        if (new URL(route.request().url()).pathname === chapterPath) {
          chapterRequests += 1;
          if (scenario === "resume-after-error" && chapterRequests === 1) return route.fulfill({ status: 503, json: { error: "电脑端暂时未连接" } });
          if (refreshedCache) await freshGate;
          await route.fulfill({ json: { comic, chapter: { ...chapter, title: refreshedCache ? "第一话（已更新）" : chapter.title } } });
        } else await route.fulfill({ json: { comic } });
      });
      await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
      await page.addStyleTag({ url: `${baseUrl}/android-client/styles.css` });
      await page.evaluate(async ({ mangaId, chapterPath, comic, chapter, progressKey, resumeKey, scenario }) => {
        const { createChannelViews } = await import("/android-client/platform/content-index/channel-views.js?manga-reading-fixture=1");
        const { captureAccountOwner } = await import("/android-client/js/account-owner.js");
        const { writeCachedJson } = await import("/android-client/js/cache.js");
        const observers = [];
        if (scenario !== "real-scroll") window.IntersectionObserver = class {
          constructor(callback) { this.callback = callback; this.targets = new Set(); observers.push(this); }
          observe(target) { this.targets.add(target); }
          unobserve(target) { this.targets.delete(target); }
          disconnect() { this.targets.clear(); }
        };
        window.emitReadingPage = (position) => {
          for (const observer of observers) {
            const targets = [...observer.targets].filter((target) => target.matches(".manga-reader-page"));
            if (targets.length) observer.callback(targets.map((target) => ({ target, isIntersecting: Number(target.dataset.mangaPagePosition) === position, intersectionRatio: Number(target.dataset.mangaPagePosition) === position ? 1 : 0 })));
          }
        };
        const viewContent = document.getElementById("fixture");
        const viewMeta = document.createElement("div");
        viewMeta.id = "reading-fixture-meta";
        document.body.prepend(viewMeta);
        let limit = 12;
        let views;
        const controller = new AbortController();
        window.readingFixtureController = controller;
        const isActive = () => !controller.signal.aborted;
        isActive.signal = controller.signal;
        window.renderReadingChapter = () => views.renderMangaChapter(mangaId, 1, isActive);
        views = createChannelViews({
          els: { viewContent, viewMeta, viewKicker: document.createElement("div"), viewTitle: document.createElement("div") },
          getActiveUrl: () => location.origin, getChannelLimit: () => 48, increaseChannelLimit() {},
          getMangaImageLimit: () => limit, increaseMangaImageLimit: (amount) => { limit += amount; },
          openInLibrary() {}, setActiveBottom() {},
          showMangaCatalog: () => views.renderMangaDetail(mangaId),
          renderCurrentView: () => window.renderReadingChapter(),
          renderCurrentViewPreservingScroll: () => window.renderReadingChapter()
        });
        window.readingFixtureViews = views;
        if (scenario.startsWith("resume-") || scenario === "inline-resume") {
          localStorage.setItem(progressKey, JSON.stringify({ [mangaId]: { chapterIndex: 1, pageIndex: 25, pageTotal: 36 } }));
          if (scenario !== "inline-resume") {
            const scope = captureAccountOwner(location.origin);
            sessionStorage.setItem(resumeKey, JSON.stringify({ mangaId, chapterIndex: 1, pageIndex: 25, source: scope.origin, owner: scope.owner, revision: scope.revision }));
          }
        }
        if (["resume-refreshed-cache", "resume-move-before-refresh"].includes(scenario)) await writeCachedJson(location.origin, chapterPath, { comic, chapter });
        void window.renderReadingChapter();
      }, { mangaId, chapterPath, comic, chapter, progressKey, resumeKey, scenario });
      if (scenario === "resume-after-error") await page.getByRole("button", { name: "重新读取", exact: true }).click();
      await page.locator(".manga-reader-list").waitFor({ state: "visible" });
      const saved = () => page.evaluate(({ progressKey, mangaId }) => JSON.parse(localStorage.getItem(progressKey) || "{}")[mangaId], { progressKey, mangaId });
      if (scenario === "first-page") {
        await page.evaluate(() => window.emitReadingPage(1));
        await page.waitForFunction(({ progressKey, mangaId }) => JSON.parse(localStorage.getItem(progressKey) || "{}")[mangaId]?.pageIndex === 1, { progressKey, mangaId }, { timeout: 1500 });
      } else if (["quick-return", "pagehide", "visibility-hidden", "deactivate", "abort"].includes(scenario)) {
        await page.evaluate((scenario) => {
          window.emitReadingPage(3);
          if (scenario === "quick-return") document.querySelector(".manga-chapter-position").click();
          if (scenario === "pagehide") window.dispatchEvent(new Event("pagehide"));
          if (scenario === "deactivate") window.readingFixtureViews.deactivate();
          if (scenario === "abort") window.readingFixtureController.abort();
          if (scenario === "visibility-hidden") {
            Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        }, scenario);
        assert.equal((await saved())?.pageIndex, 3, `${scenario} must flush the pending reading position before the debounce fires`);
        if (scenario === "quick-return") {
          await page.locator(".manga-continue").waitFor({ state: "visible" });
          assert.match(await page.locator(".manga-continue").textContent(), /第 3 张/);
        }
      } else if (scenario === "real-scroll") {
        await page.locator('[data-manga-page-position="3"]').evaluate((target) => target.scrollIntoView({ block: "start", behavior: "instant" }));
        await page.waitForFunction(() => [...document.querySelectorAll(".manga-reader-page img")].slice(0, 3).every((img) => img.complete && img.naturalHeight === 1000));
        await page.locator('[data-manga-page-position="3"]').evaluate((target) => target.scrollIntoView({ block: "start", behavior: "instant" }));
        await page.waitForFunction(() => document.querySelector('[aria-label="本话阅读进度"]')?.getAttribute("aria-valuenow") === "3");
        await page.evaluate((mangaId) => window.readingFixtureViews.renderMangaDetail(mangaId), mangaId);
        assert.equal((await saved())?.pageIndex, 3, "real viewport observation must save the visible page on catalog return");
      } else if (scenario === "append-more") {
        const beforeRequests = chapterRequests;
        const originalCount = await page.locator(".manga-reader-page").count();
        await page.evaluate(() => {
          window.originalReadingPage = document.querySelector(".manga-reader-page");
          window.emitReadingPage(3);
          document.querySelector(".auto-load-trigger button, button.auto-load-trigger").click();
        });
        await page.waitForFunction((count) => document.querySelectorAll(".manga-reader-page").length > count, originalCount);
        assert.equal(await page.evaluate(() => document.querySelector(".manga-reader-page") === window.originalReadingPage), true, "showing more manga pages must append without rebuilding the chapter");
        assert.equal(chapterRequests, beforeRequests, "showing more manga pages must not refetch the chapter");
        await page.evaluate(() => {
          window.emitReadingPage(18);
          window.dispatchEvent(new Event("pagehide"));
        });
        assert.equal((await saved())?.pageIndex, 18, "appended manga pages must participate in reading progress tracking");
      } else {
        if (scenario === "inline-resume") await page.getByRole("button", { name: "回到第 25 张", exact: true }).click();
        const target = page.locator('[data-manga-page-position="25"]');
        await target.waitFor({ state: "attached", timeout: 2000 });
        await page.waitForFunction(() => Math.abs(document.querySelector('[data-manga-page-position="25"]').getBoundingClientRect().top - 60) < 3, null, { timeout: 3000 });
        releaseImages();
        if (lateImages) await page.waitForFunction(() => [...document.querySelectorAll(".manga-reader-page img")].slice(0, 2).every((img) => img.complete && img.naturalHeight === 1000));
        const expectedPage = scenario === "resume-move-before-refresh" ? 24 : 25;
        if (expectedPage === 24) await page.evaluate(() => {
          window.dispatchEvent(new WheelEvent("wheel", { deltaY: -500 }));
          const previous = document.querySelector('[data-manga-page-position="24"]');
          window.scrollBy(0, previous.getBoundingClientRect().top - 60);
          window.emitReadingPage(24);
        });
        releaseFresh();
        if (refreshedCache) await page.waitForFunction(() => document.querySelector(".manga-reader-page img")?.alt.includes("已更新"));
        await page.waitForFunction((position) => Math.abs(document.querySelector(`[data-manga-page-position="${position}"]`).getBoundingClientRect().top - 60) < 3, expectedPage, { timeout: 3000 });
        if (lateImages) {
          await page.evaluate(() => {
            window.dispatchEvent(new WheelEvent("wheel", { deltaY: 500 }));
            window.scrollBy(0, 500);
            document.querySelector(".manga-reader-page").style.minHeight = "1600px";
          });
          await page.waitForTimeout(100);
          assert.ok(Math.abs((await target.boundingBox()).y - 60) > 200, "late image changes must not pull the reader back after user scrolling");
        }
        await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
        assert.equal((await saved())?.pageIndex, expectedPage, `${scenario} must retain the latest reading position`);
      }
      assert.deepEqual(errors, [], `${scenario} must not produce browser errors`);
    } finally {
      releaseImages();
      releaseFresh();
      await page.close();
    }
  }
}

async function verifyAndroidMangaReadingOwners(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  const mangaId = "manga-owner-fixture";
  const origin = new URL(baseUrl).origin;
  const second = new URL(baseUrl);
  second.hostname = "localhost";
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const images = Array.from({ length: 12 }, (_, index) => ({ index: index + 1, url: "/fixture-cover.svg" }));
    const chapter = { index: 1, title: "合成第一话", imageCount: 12, downloadedCount: 12, images };
    await page.route(url => [origin, second.origin].includes(url.origin) && url.pathname.startsWith("/api/manga/"), route => {
      const id = new URL(route.request().url()).pathname.split("/")[3];
      return route.fulfill({
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "X-FanHao-Client, X-FanHao-Account-Owner"
        },
        json: { comic: { id, title: "合成漫画", chapters: [chapter] }, chapter }
      });
    });
    await page.goto(`${baseUrl}/android-picker-fixture`);
    await page.evaluate(async ({ origin, mangaId }) => {
      const { createChannelViews } = await import("/android-client/platform/content-index/channel-views.js");
      const { setAccountOwner } = await import("/android-client/js/account-owner.js");
      localStorage.setItem("fanhao.android.mangaReadingProgress.v1", JSON.stringify({
        [mangaId]: { source: origin, owner: "account:fixtureA", chapterIndex: 1, pageIndex: 7, pageTotal: 12 },
        "manga-owner-unknown": { chapterIndex: 1, pageIndex: 6, pageTotal: 12 }
      }));
      const observers = [];
      window.IntersectionObserver = class {
        constructor(callback) { this.callback = callback; this.targets = new Set(); observers.push(this); }
        observe(target) { this.targets.add(target); }
        unobserve(target) { this.targets.delete(target); }
        disconnect() { this.targets.clear(); }
      };
      const visitPage = page => {
        for (const observer of observers) {
          const entries = [...observer.targets].filter(target => target.dataset.mangaPagePosition).map(target => {
            const active = Number(target.dataset.mangaPagePosition) === page;
            return { target, isIntersecting: active, intersectionRatio: Number(active) };
          });
          if (entries.length) observer.callback(entries);
        }
      };
      let activeUrl = origin;
      const views = createChannelViews({
        els: { viewContent: document.querySelector("#fixture"), viewKicker: document.createElement("div"), viewTitle: document.createElement("div"), viewMeta: document.createElement("div") },
        getActiveUrl: () => activeUrl, getChannelLimit: () => 12, getMangaImageLimit: () => 12,
        setActiveBottom() {}, showMangaChapter() {}
      });
      window.mangaOwnerFixture = {
        async open(url, owner, id) {
          views.deactivate();
          activeUrl = url;
          setAccountOwner(url, owner);
          await views.renderMangaDetail(id);
        },
        async enter(id) { await views.renderMangaChapter(id, 1); },
        async record(id, page) {
          views.deactivate();
          await views.renderMangaChapter(id, 1);
          if (page === 1) visitPage(2);
          visitPage(page);
          views.deactivate();
        },
        async restartAfterOwnerChange(id) {
          await views.renderMangaChapter(id, 1);
          visitPage(8);
          setAccountOwner(activeUrl, "account:fixtureB");
          setAccountOwner(activeUrl, "account:fixtureA");
          await views.renderMangaChapter(id, 1);
        }
      };
    }, { origin, mangaId });
    const open = async (url, owner, id = mangaId) => {
      await page.evaluate(({ url, owner, id }) => mangaOwnerFixture.open(url, owner, id), { url, owner, id });
      await page.locator(`.manga-detail-summary[data-manga-id="${id}"]`).waitFor();
    };
    const resume = page.locator(".manga-continue");
    const badge = page.locator(".manga-chapter-open", { hasText: "上次读到" });
    const record = (position) => page.evaluate(({ id, position }) => mangaOwnerFixture.record(id, position), { id: mangaId, position });
    const assertPage = async position => {
      assert.match(await resume.textContent(), new RegExp(`第 ${position} 张`));
      assert.match(await badge.textContent(), new RegExp(`上次读到 ${position} / 12 张`));
    };

    await open(origin, "account:fixtureA");
    await assertPage(7);
    await resume.click();
    await page.evaluate(id => mangaOwnerFixture.enter(id), mangaId);
    assert.equal(await page.locator(".manga-reader-progress-track").getAttribute("aria-valuenow"), "7", "the matching account must still resume from the detail page");
    await open(origin, "account:fixtureA");
    await resume.click();
    await open(origin, "account:fixtureB");
    assert.equal(await resume.count(), 0, "another account must not see the first account's resume action");
    assert.equal(await badge.count(), 0, "another account must not see the first account's chapter progress");
    await page.evaluate(id => mangaOwnerFixture.enter(id), mangaId);
    assert.equal(await page.locator(".manga-reader-progress-track").getAttribute("aria-valuenow"), "1", "another account must not consume a pending resume request");
    assert.equal(await page.locator(".manga-reader-resume").count(), 0, "another account must not see the inline resume action");
    await record(3);

    await open(second.origin, "account:fixtureA");
    assert.equal(await resume.count(), 0, "the same account on another server must not share a resume position");
    await record(9);

    await open(origin, "account:fixtureA");
    await assertPage(7);
    await record(5);
    await open(origin, "account:fixtureB");
    await assertPage(3);
    await open(second.origin, "account:fixtureA");
    await assertPage(9);
    await open(origin, "account:fixtureA");
    await assertPage(5);
    await page.evaluate(id => mangaOwnerFixture.restartAfterOwnerChange(id), mangaId);
    assert.equal(await page.locator(".manga-reader-progress-track").getAttribute("aria-valuenow"), "1", "the reader must ignore an in-memory anchor from a retired account revision");
    assert.equal(await page.locator(".manga-reader-resume").textContent(), "回到第 5 张", "an old tracker must not replace the current account's saved position");
    await record(1);
    await open(origin, "account:fixtureA");
    await assertPage(1);
    await open(origin, "guest", "manga-owner-unknown");
    assert.equal(await resume.count(), 0, "a legacy row without a labeled account and server must not be claimed on upgrade");
    assert.deepEqual(errors, []);
    console.log("Android manga reading positions passed two accounts, two origins, owner-tagged legacy progress and a stale resume request.");
  } finally { await page.close(); }
}

async function verifyAndroidMangaAddLifecycle(browser) {
  const comic = { id: "manga-add-fixture", title: "新增流程测试", chapters: [], chapterCount: 1, imageCount: 3 };
  const chapter = { index: 1, title: "测试章节", navigation: { position: 1, total: 1 }, images: [1, 2, 3].map((index) => ({ index, url: "/fixture-cover.svg" })) };
  for (const scenario of ["complete", "immediate", "reader-start", "reader-poll", "reader-error", "collapse", "failed", "superseded", "catalog-ready"]) {
    const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let job = null;
    let postRequests = 0;
    let chapterRequests = 0;
    let libraryRequests = 0;
    let pollFails = false;
    let releaseStart;
    const startGate = new Promise((resolve) => { releaseStart = resolve; });
    let releaseOldPoll;
    let oldPollHeld = false;
    let markOldPoll;
    const oldPollGate = new Promise((resolve) => { releaseOldPoll = resolve; });
    const oldPollPending = new Promise((resolve) => { markOldPoll = resolve; });
    try {
      await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === "/api/manga/add") {
          postRequests += 1;
          job = { id: postRequests === 1 ? "add-fixture-job" : "add-fixture-job-2", comicId: comic.id, comicAvailable: scenario !== "catalog-ready", title: postRequests === 1 ? comic.title : "下一任务测试", kind: "add", status: scenario === "immediate" ? "complete" : "running", startedAt: postRequests === 1 ? "2026-08-30T06:00:00Z" : "2026-08-30T06:02:00Z", totalChapters: 1, completedChapters: 0, progressPercent: 5 };
          const body = JSON.stringify({ job });
          if (scenario === "reader-start") await startGate;
          return route.fulfill({ contentType: "application/json", body });
        }
        if (url.pathname === "/api/manga/jobs") return route.fulfill({ json: { jobs: job ? [job] : [] } });
        if (url.pathname.startsWith("/api/manga/jobs/")) {
          if (scenario === "superseded" && url.pathname === "/api/manga/jobs/add-fixture-job" && !oldPollHeld) {
            oldPollHeld = true;
            const body = JSON.stringify({ job: { ...job, status: "failed", message: "旧任务迟到错误" } });
            markOldPoll();
            await oldPollGate;
            return route.fulfill({ contentType: "application/json", body });
          }
          return route.fulfill(pollFails ? { status: 503, json: { error: "测试轮询断线" } } : { json: { job } });
        }
        if (url.pathname.endsWith("/chapters/1")) {
          chapterRequests += 1;
          return route.fulfill({ json: { comic, chapter } });
        }
        if (url.pathname === "/api/image-library/items") {
          libraryRequests += 1;
          const items = scenario === "catalog-ready" && !job?.comicAvailable ? [] : [comic];
          return route.fulfill({ json: { mode: "manga", items, total: items.length } });
        }
        return route.fulfill({ json: { comic, update: job } });
      });
      await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
      await page.evaluate(async (comicId) => {
        const { createChannelViews } = await import("/android-client/platform/content-index/channel-views.js?manga-add-fixture=1");
        const viewContent = document.getElementById("fixture");
        let mode = "library";
        let views;
        window.renderMangaAddFixture = (nextMode = mode) => {
          mode = nextMode;
          return mode === "reader" ? views.renderMangaChapter(comicId, 1) : views.renderChannel({ mode: "manga" });
        };
        views = createChannelViews({
          els: { viewContent, viewKicker: document.createElement("div"), viewTitle: document.createElement("div"), viewMeta: document.createElement("div") },
          getActiveUrl: () => location.origin, getChannelLimit: () => 48, increaseChannelLimit() {},
          openInLibrary() {}, setActiveBottom() {},
          renderCurrentView: () => window.renderMangaAddFixture(), renderCurrentViewPreservingScroll: () => window.renderMangaAddFixture()
        });
        await window.renderMangaAddFixture();
      }, comic.id);
      await page.getByRole("button", { name: "添加漫画", exact: true }).click();
      await page.locator(".manga-add-form input").fill("https://example.com/book/add-fixture");
      const started = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/manga/add");
      await page.getByRole("button", { name: "开始采集", exact: true }).click();
      await started;
      if (scenario.startsWith("reader-")) {
        if (scenario !== "reader-start") await page.locator(".manga-task-card.is-running").waitFor({ state: "visible" });
        await page.evaluate(async () => {
          await window.renderMangaAddFixture("reader");
          window.addFixtureReader = document.querySelector(".manga-reader-list");
        });
        const originalRequests = chapterRequests;
        if (scenario === "reader-start") {
          const startResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/manga/add");
          releaseStart();
          await startResponse;
        } else {
          const polled = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/manga/jobs/add-fixture-job");
          if (scenario === "reader-error") pollFails = true;
          else job = { ...job, status: "complete", finishedAt: "2026-08-30T06:01:00Z", completedChapters: 1, progressPercent: 100 };
          await polled;
        }
        await page.waitForTimeout(200);
        assert.equal(await page.evaluate(() => window.addFixtureReader === document.querySelector(".manga-reader-list")), true, `${scenario}: background collection work must not rebuild the current reader`);
        assert.equal(chapterRequests, originalRequests, `${scenario}: task responses must not refetch the chapter being read`);
      } else {
        if (scenario !== "immediate") {
          await page.locator(".manga-task-card.is-running").waitFor({ state: "visible" });
          if (scenario === "catalog-ready") {
            assert.equal(await page.locator(".channel-card.manga").count(), 0);
            job = { ...job, comicAvailable: true };
            await page.locator(".channel-card.manga").waitFor({ state: "visible" });
            assert.equal(await page.locator(".manga-task-card.is-running").getByRole("button", { name: "书页", exact: true }).isVisible(), true, "the book and catalog entry must become available before collection finishes");
            const requestsBeforeProgress = libraryRequests;
            const progressPoll = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/manga/jobs/add-fixture-job");
            job = { ...job, progressPercent: 40, completedImages: 2 };
            await progressPoll;
            await page.waitForTimeout(100);
            assert.equal(libraryRequests, requestsBeforeProgress, "ordinary image progress must not refetch the whole library");
          }
          if (scenario === "collapse") {
            await page.getByRole("button", { name: "收起", exact: true }).click();
            assert.equal(await page.locator(".manga-add-form").count(), 0, "an active add form can be collapsed without cancelling its task");
            assert.equal(await page.locator(".manga-task-card.is-running").isVisible(), true);
          }
          if (scenario === "failed") {
            job = { ...job, status: "failed", message: "测试采集失败", finishedAt: "2026-08-30T06:01:00Z" };
            await page.locator(".manga-library-actions .manga-operation-error").waitFor({ state: "visible" });
            assert.equal(await page.locator(".manga-add-form input").inputValue(), "https://example.com/book/add-fixture", "failure must retain the URL for correction or retry");
            await page.getByRole("button", { name: "重新采集", exact: true }).click();
            await page.locator('[data-manga-task-id="add-fixture-job-2"].is-running').waitFor({ state: "visible" });
          }
          if (scenario === "superseded") {
            await Promise.race([oldPollPending, new Promise((_, reject) => setTimeout(() => reject(new Error("old add poll did not start")), 5000))]);
            job = { ...job, status: "complete", finishedAt: "2026-08-30T06:01:00Z", completedChapters: 1, progressPercent: 100 };
            await page.locator(".manga-task-history-toggle").click();
            await page.locator(".manga-task-card.is-complete").waitFor({ state: "visible" });
            await page.getByRole("button", { name: "添加漫画", exact: true }).click();
            await page.locator(".manga-add-form input").fill("https://example.com/book/next-task");
            await page.getByRole("button", { name: "开始采集", exact: true }).click();
            await page.locator('[data-manga-task-id="add-fixture-job-2"].is-running').waitFor({ state: "visible" });
            const oldResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/manga/jobs/add-fixture-job");
            releaseOldPoll();
            await oldResponse;
            await page.waitForTimeout(100);
            assert.equal(await page.locator('[data-manga-task-id="add-fixture-job-2"].is-running').isVisible(), true, "a late response from the preceding task must not replace the new running task");
            assert.doesNotMatch(await page.locator(".manga-library-actions").textContent(), /旧任务迟到错误/);
          }
          job = { ...job, status: "complete", finishedAt: postRequests > 1 ? "2026-08-30T06:03:00Z" : "2026-08-30T06:01:00Z", completedChapters: 1, progressPercent: 100 };
        }
        await page.locator("[data-manga-completion-notice]").waitFor({ state: "visible", timeout: 5000 });
        if (["superseded", "failed"].includes(scenario)) {
          await page.locator("[data-manga-completion-notice]", { hasText: "下一任务测试" }).waitFor({ state: "visible", timeout: 5000 });
        }
        assert.equal(await page.locator(".manga-add-form").count(), 0, "successful collection must close the add form rather than leaving its completed URL and button on screen");
        if (await page.locator(".manga-task-history-toggle").getAttribute("aria-expanded") === "true") await page.locator(".manga-task-history-toggle").click();
        await page.getByRole("button", { name: "添加漫画", exact: true }).click();
        assert.equal(await page.locator(".manga-add-form input").inputValue(), "", "the next add starts with a clean input");
        await page.locator(".manga-add-form input").fill("https://example.com/book/next-draft");
        await page.evaluate(() => { window.nextAddDraftInput = document.querySelector(".manga-add-form input"); });
        await page.locator(".manga-task-history-toggle").click();
        await page.locator(".manga-task-card.is-complete").waitFor({ state: "visible" });
        assert.equal(await page.locator(".manga-add-form input").inputValue(), "https://example.com/book/next-draft", "refreshing completed history must not close or clear a new draft");
        assert.equal(await page.evaluate(() => window.nextAddDraftInput === document.querySelector(".manga-add-form input")), true, "unchanged task history must not replace the draft input node");
      }
      assert.equal(postRequests, ["failed", "superseded"].includes(scenario) ? 2 : 1);
      assert.deepEqual(errors, [], `${scenario} add lifecycle must not produce browser errors`);
    } finally {
      releaseStart();
      releaseOldPoll();
      await page.close();
    }
  }
}

async function verifyAndroidMangaTaskNotices(browser) {
  const comic = {
    id: "manga-notice-fixture", title: "任务提示测试", site: "fixture", sourceUrl: "https://example.com/book/1",
    chapters: [], chapterCount: 1, doneChapterCount: 1, imageCount: 1, downloadedCount: 1, failedCount: 0
  };
  const oldJob = { id: "notice-old", comicId: comic.id, title: comic.title, kind: "add", status: "complete", startedAt: "2026-08-29T00:00:00Z", finishedAt: "2026-08-29T00:01:00Z" };
  for (const initialView of ["library", "switch", "detail", "restored", "idle", "empty", "offline", "failed", "manual-refresh"]) {
    comic.imageCount = 1;
    const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    let job = {
      id: `notice-${initialView}`, comicId: comic.id, title: comic.title, kind: "update", status: "running",
      startedAt: "2026-08-30T00:00:00Z", totalChapters: null, cachedChapters: null, completedChapters: 0, progressPercent: 3
    };
    if (["restored", "idle", "empty", "offline", "manual-refresh"].includes(initialView)) job = { ...job, status: "complete", finishedAt: "2026-08-30T00:01:00Z", completedChapters: 1 };
    if (initialView === "failed") job = { ...job, status: "failed", finishedAt: "2026-08-30T00:01:00Z", message: "测试任务下载失败" };
    let jobsUnavailable = false;
    let retryRequests = 0;
    let holdNextList = false;
    let markListPending;
    let releaseList;
    const listPending = new Promise((resolve) => { markListPending = resolve; });
    try {
      await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === "/api/manga/jobs" && jobsUnavailable) return route.fulfill({ status: 503, json: { error: "测试连接中断" } });
        if (url.pathname.endsWith("/retry")) {
          retryRequests += 1;
          job = { ...job, id: `${job.id}-retry`, status: "running", finishedAt: "", startedAt: "2026-08-30T00:02:00Z", message: "正在重试" };
          return route.fulfill({ json: { job } });
        }
        const payload = url.pathname === "/api/image-library/items"
          ? { mode: "manga", items: [comic], total: 1 }
          : url.pathname === "/api/manga/jobs"
            ? { jobs: initialView === "empty" ? [] : [job, oldJob] }
            : url.pathname.endsWith("/update") ? { job } : { comic, update: job };
        const body = JSON.stringify(payload);
        if (holdNextList && url.pathname === "/api/manga/jobs") {
          holdNextList = false;
          const gate = new Promise((resolve) => { releaseList = resolve; });
          markListPending();
          await gate;
        }
        await route.fulfill({ status: 200, contentType: "application/json", body });
      });
      await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
      await page.addStyleTag({ url: `${baseUrl}/android-client/styles.css` });
      await page.evaluate(async ({ initialView, comicId }) => {
        const { createChannelViews } = await import("/android-client/platform/content-index/channel-views.js?manga-notice-fixture=1");
        const viewContent = document.getElementById("fixture");
        let currentView = initialView;
        let views;
        window.renderMangaNoticeFixture = async (view = currentView) => {
          currentView = view;
          if (view === "detail") await views.renderMangaDetail(comicId);
          else await views.renderChannel({ mode: "manga" });
        };
        views = createChannelViews({
          els: { viewContent, viewKicker: document.createElement("div"), viewTitle: document.createElement("div"), viewMeta: document.createElement("div") },
          getActiveUrl: () => location.origin,
          getChannelLimit: () => 48,
          increaseChannelLimit() {},
          openInLibrary() {},
          setActiveBottom() {},
          showMangaDetail: () => window.renderMangaNoticeFixture("detail"),
          renderCurrentView: () => window.renderMangaNoticeFixture(),
          renderCurrentViewPreservingScroll: () => window.renderMangaNoticeFixture()
        });
        await window.renderMangaNoticeFixture();
      }, { initialView: initialView === "restored" ? "detail" : initialView === "switch" ? "library" : initialView, comicId: comic.id });
      if (["idle", "empty", "offline", "manual-refresh"].includes(initialView)) {
        const manager = page.locator("[data-manga-task-manager]");
        const history = page.locator(".manga-task-history-toggle");
        await history.click();
        if (initialView === "empty") await page.getByText("暂无下载与更新记录", { exact: true }).waitFor({ state: "visible" });
        else await page.locator(".manga-task-card.is-complete").waitFor({ state: "visible" });
        await history.click();
        assert.equal(await manager.isVisible(), false, "opening an idle library must not leave an empty task panel even when history exists");
        assert.equal(await page.locator("[data-manga-completion-notice]").count(), 0, "history must not replay old completion notices");
        if (initialView === "offline") {
          jobsUnavailable = true;
          await history.click();
          await page.locator(".manga-task-connection").waitFor({ state: "visible" });
          await history.click();
          assert.equal(await page.locator(".manga-task-connection").isVisible(), true, "connection retry must remain accessible when the only tasks are old completed records and history is closed");
          jobsUnavailable = false;
          await page.locator(".manga-task-connection").getByRole("button", { name: "重试", exact: true }).click();
          await manager.waitFor({ state: "hidden" });
        }
        if (initialView === "manual-refresh") {
          job = { ...job, id: "notice-manual-refresh-new", status: "running", finishedAt: "", startedAt: "2026-08-30T00:03:00Z" };
          await history.click();
          await page.locator(".manga-task-card.is-running").waitFor({ state: "visible" });
          await history.click();
          comic.imageCount = 2;
          job = { ...job, status: "complete", finishedAt: "2026-08-30T00:04:00Z", totalChapters: 1, cachedChapters: 1, pendingChapters: 0, progressPercent: 100 };
          await history.click();
          await page.locator("[data-manga-completion-notice]").waitFor({ state: "visible" });
          await page.waitForFunction(() => document.querySelector(".channel-card.manga .channel-facts")?.textContent.includes("2 张"), null, { timeout: 5000 });
        }
        for (const width of [320, 412]) {
          await page.setViewportSize({ width, height: 820 });
          const layout = await page.locator(".manga-library-actions-head").evaluate((head) => {
            const copy = head.firstElementChild.getBoundingClientRect();
            const actions = head.lastElementChild.getBoundingClientRect();
            return { overlap: copy.right > actions.left, overflow: actions.right > innerWidth };
          });
          assert.deepEqual(layout, { overlap: false, overflow: false }, `manga history and add controls must fit at ${width}px`);
          if (initialView === "idle") {
            await page.screenshot({ path: path.join(root, ".codex-artifacts", `352-manga-tasks-idle-${width}.png`) });
          }
        }
        assert.deepEqual(pageErrors, [], `${initialView} task manager must not produce browser errors`);
        continue;
      }
      if (initialView === "failed") {
        const failed = page.locator(".manga-task-card.is-failed");
        await failed.waitFor({ state: "visible" });
        await failed.getByRole("button", { name: "重试", exact: true }).click();
        await page.locator(".manga-task-card.is-running").waitFor({ state: "visible" });
        assert.equal(await failed.count(), 0, "retry must replace the failed card instead of leaving an obsolete error");
        assert.equal(retryRequests, 1);
        assert.deepEqual(pageErrors, [], "failed task retry must not produce browser errors");
        continue;
      }
      if (initialView === "restored") {
        assert.equal(await page.locator("[data-manga-completion-notice]").count(), 0, "a cold-started app must not replay old completion notices");
        assert.equal(await page.locator(".manga-job-progress").count(), 0, "a cold-started book must not restore old completion cards");
        continue;
      }
      await page.locator(".manga-job-progress.is-running").waitFor({ state: "visible", timeout: 5000 });
      assert.doesNotMatch(await page.locator(".manga-job-progress.is-running").textContent(), /目录 0 章/, "a catalog that is still loading must not claim to contain zero chapters");
      assert.equal(await page.locator("[data-manga-completion-notice]").count(), 0, "loading old history must not replay a completion notice");
      if (["library", "switch"].includes(initialView)) {
        assert.equal(await page.locator(".manga-task-card.is-complete").count(), 0, "old completed tasks must stay out of the library feed");
      }
      if (initialView === "switch") {
        holdNextList = true;
        await page.evaluate(() => window.renderMangaNoticeFixture("detail"));
        await page.evaluate(() => window.renderMangaNoticeFixture("library"));
        await Promise.race([listPending, new Promise((_, reject) => setTimeout(() => reject(new Error("manga list race fixture did not start")), 5000))]);
      }
      comic.imageCount = 2;
      job = { ...job, status: "complete", finishedAt: "2026-08-30T00:01:00Z", totalChapters: 1, cachedChapters: 1, pendingChapters: 0, completedChapters: 0, progressPercent: 100 };
      const notice = page.locator("[data-manga-completion-notice]");
      await notice.waitFor({ state: "visible", timeout: 5000 });
      releaseList?.();
      await page.waitForTimeout(100);
      assert.match(await notice.textContent(), /任务提示测试.*更新完成/, `${initialView} polling must display a completion notice`);
      assert.match(await notice.textContent(), /已是最新/, "an incremental check with no pending chapters must clearly report that the comic is up to date");
      assert.equal(await page.locator(".manga-job-progress.is-running").count(), 0, "a delayed running list snapshot must not undo the completion observed by the book poll");
      assert.equal(await page.locator(".manga-job-progress.is-complete").count(), 0, "completed progress must be replaced by the short notice, not a permanent 100% card");
      if (["library", "switch"].includes(initialView)) {
        await page.waitForFunction(() => document.querySelector(".channel-card.manga .channel-facts")?.textContent.includes("2 张"), null, { timeout: 5000 });
      }
      await page.evaluate(() => window.renderMangaNoticeFixture());
      await notice.waitFor({ state: "visible", timeout: 5000 });
      await notice.waitFor({ state: "detached", timeout: 7500 });
      if (["library", "switch"].includes(initialView)) {
        assert.equal(await page.locator("[data-manga-task-manager]").isVisible(), false, "an idle task manager must disappear after its completion notice expires");
        const history = page.getByRole("button", { name: "下载记录", exact: true });
        await history.click();
        await page.locator(".manga-task-card.is-complete").waitFor({ state: "visible" });
        assert.equal(await page.locator(".manga-task-history-toggle").getAttribute("aria-expanded"), "true");
        await page.locator(".manga-task-history-toggle").click();
        assert.equal(await page.locator("[data-manga-task-manager]").isVisible(), false, "closing history must reclaim the entire empty task region");
      }
      await page.evaluate(() => window.renderMangaNoticeFixture("detail"));
      assert.equal(await notice.count(), 0, "reopening a finished book must not replay the expired notice");
      assert.equal(await page.locator(".manga-job-progress").count(), 0, "reopening a finished book must not restore its old progress card");
      assert.deepEqual(pageErrors, [], `manga ${initialView} fixture must not produce browser errors`);
    } finally {
      releaseList?.();
      await page.close();
    }
  }
}

async function verifyNovelCardAccessibility(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${baseUrl}/novels`, { waitUntil: "domcontentloaded" });
    const card = page.locator("article.novel-book-row").first();
    await card.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await card.getAttribute("tabindex"), null, "novel cards must not add a non-semantic tab stop");
    assert.notEqual(await card.evaluate((element) => getComputedStyle(element).cursor), "pointer", "a static novel card must not advertise a click target");
    const detail = card.getByRole("button", { name: "书籍详情" });
    await detail.focus();
    assert.equal(await detail.evaluate((element) => document.activeElement === element), true, "the named book-detail control must be keyboard focusable");
    assert.equal(await detail.evaluate((element) => getComputedStyle(element).cursor), "pointer", "the real detail button must retain its interactive cursor");
    await page.keyboard.press("Enter");
    await page.locator(".novel-detail").waitFor({ state: "visible", timeout: 5000 });
  } finally {
    await page.close();
  }
}

async function verifyNovelRankingClampHistory(browser) {
  const page = await browser.newPage();
  try {
    await page.goto(`${baseUrl}/novels`, { waitUntil: "domcontentloaded" });
    await page.locator(".novel-book-row").waitFor({ state: "visible", timeout: 5000 });
    const historyLengthBefore = await page.evaluate(() => history.length);
    await page.evaluate(() => {
      history.pushState({}, "", "/novels/rankings?page=100");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.locator(".novel-ranking-board").waitFor({ state: "visible", timeout: 5000 });
    assert.match(await page.locator(".novel-ranking-board").textContent(), /第 1 \/ 1 页/, "the restored ranking view must show the clamped page");
    assert.equal(await page.evaluate(() => history.length), historyLengthBefore + 1, "an out-of-range history route must be replaced instead of adding another entry");
    assert.match(page.url(), /\/novels\/rankings$/, "the clamped ranking route must omit its invalid page parameter");
    await page.goBack();
    await page.locator(".novel-book-row").waitFor({ state: "visible", timeout: 5000 });
    assert.match(page.url(), /\/novels$/, "Back must return before the provisional out-of-range ranking request");
    await page.goForward();
    await page.locator(".novel-ranking-board").waitFor({ state: "visible", timeout: 5000 });
    assert.match(page.url(), /\/novels\/rankings$/, "Forward must visit only the clamped ranking route");
  } finally {
    await page.close();
  }
}

async function verifyNovelManageExitStopsPolling(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    if (ownedServer) await page.context().addCookies([{ name: "fixtureNovelLibraryAdmin", value: "1", url: baseUrl }]);
    fixtureNovelCollectionRequests = 0;
    fixtureNovelSummaryRequests = 0;
    const delayed = deferNovelCollection();
    await page.goto(`${baseUrl}/novels`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "管理" }).click();
    await delayed.requested;
    await page.getByRole("button", { name: "书库" }).click();
    await page.locator(".novel-book-row").waitFor({ state: "visible", timeout: 5000 });
    delayed.release();
    await page.waitForTimeout(1800);
    assert.equal(fixtureNovelCollectionRequests, 1, "a completed stale manage load must not schedule a collection poll after leaving management");
    assert.equal(fixtureNovelSummaryRequests, 1, "a stale succeeded collection task must not refresh or clear the current books intent");
    await page.locator(".novel-book-row").waitFor({ state: "visible", timeout: 5000 });
  } finally {
    delayedNovelCollection = null;
    await page.close();
  }
}

async function verifyAndroidCollectionPicker(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  async function openPicker() {
    await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const { createShortVideoCollections } = await import("/android-client/modules/short-videos/collections/controller.js?picker-fixture=1");
      let resolveCollections;
      let rejectCollections;
      const pendingCollections = new Promise((resolve, reject) => {
        resolveCollections = resolve;
        rejectCollections = reject;
      });
      window.finishAndroidCollectionPickerRequest = (outcome) => {
        if (outcome === "reject") rejectCollections(new Error("fixture collection request failed"));
        else resolveCollections({ collections: [], total: 0 });
      };
      const trigger = document.createElement("button");
      trigger.id = "android-picker-trigger";
      trigger.textContent = "加入清单";
      document.body.append(trigger);
      trigger.focus();
      const controller = createShortVideoCollections({
        api: { fetch: () => pendingCollections },
        els: {
          viewContent: document.getElementById("fixture"),
          viewKicker: document.createElement("div"),
          viewMeta: document.createElement("div"),
          viewTitle: document.createElement("div")
        },
        getActiveUrl: () => location.origin,
        openNativeShortVideoFeed: () => false,
        renderCard: () => document.createElement("div"),
        setActiveBottom() {},
        shortVideoToast() {},
        showView() {}
      });
      window.androidCollectionPickerPromise = controller.showCollectionPicker({
        id: "fixture-video",
        streamUrl: "/media/fixture-video.mp4"
      });
    });
  }

  try {
    await openPicker();
    const picker = page.locator(".short-video-mobile-collection-picker");
    const input = picker.locator("input[aria-label='新清单名称']");
    await picker.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await input.evaluate((element) => document.activeElement === element), true, "Android picker must focus inside the modal before the collections request settles");
    await picker.locator("header button").focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await picker.evaluate((element) => element.contains(document.activeElement)), true, "Android picker Tab trap must work while the collections request is pending");
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached", timeout: 5000 });
    assert.equal(await page.locator("#android-picker-trigger").evaluate((element) => document.activeElement === element), true, "Android picker Escape must close and restore trigger focus during a slow request");
    await page.evaluate(() => window.finishAndroidCollectionPickerRequest("resolve"));

    await openPicker();
    const failedPicker = page.locator(".short-video-mobile-collection-picker");
    await failedPicker.waitFor({ state: "visible", timeout: 5000 });
    await page.evaluate(() => window.finishAndroidCollectionPickerRequest("reject"));
    await failedPicker.locator(".short-video-mobile-collection-status", { hasText: "fixture collection request failed" }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await failedPicker.evaluate((element) => element.contains(document.activeElement)), true, "Android picker must retain modal focus after a failed request");
    await page.keyboard.press("Tab");
    assert.equal(await failedPicker.evaluate((element) => element.contains(document.activeElement)), true, "Android picker Tab trap must remain active after a failed request");
    await page.keyboard.press("Escape");
    await failedPicker.waitFor({ state: "detached", timeout: 5000 });
    assert.equal(await page.locator("#android-picker-trigger").evaluate((element) => document.activeElement === element), true, "Android picker must restore trigger focus when closing after a failed request");
  } finally {
    await page.close();
  }
}

async function verifyAndroidCollectionRefresh(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  try {
    await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    const result = await page.evaluate(async () => {
      const { createShortVideoCollections } = await import("/android-client/modules/short-videos/collections/controller.js?refresh-fixture=1");
      let serviceCollections = [{ id: "stale", name: "已删除清单", itemCount: 0 }];
      let requestCount = 0;
      let nextRequestGate = null;
      let resolveCreatedCollection;
      const createdCollectionNavigation = new Promise((resolve) => {
        resolveCreatedCollection = resolve;
      });
      const controller = createShortVideoCollections({
        api: {
          fetch: (_base, requestPath, options = {}) => {
            if (requestPath !== "/api/short-videos/collections") {
              throw new Error(`unexpected Android collection fixture request: ${requestPath}`);
            }
            const method = String(options?.method || "GET").toUpperCase();
            if (method === "POST") {
              const collection = {
                id: "created-during-refresh",
                name: String(options?.body?.name || ""),
                itemCount: 0
              };
              serviceCollections = [...serviceCollections, collection];
              return Promise.resolve({ collection: { ...collection } });
            }
            if (method !== "GET") throw new Error(`unexpected Android collection fixture method: ${method}`);
            requestCount += 1;
            const payload = {
              collections: serviceCollections.map((collection) => ({ ...collection })),
              total: serviceCollections.length
            };
            const gate = nextRequestGate;
            nextRequestGate = null;
            return gate ? gate.then(() => payload) : Promise.resolve(payload);
          }
        },
        els: {
          viewContent: document.getElementById("fixture"),
          viewKicker: document.createElement("div"),
          viewMeta: document.createElement("div"),
          viewTitle: document.createElement("div")
        },
        getActiveUrl: () => location.origin,
        openNativeShortVideoFeed: () => false,
        renderCard: () => document.createElement("div"),
        setActiveBottom() {},
        shortVideoToast() {},
        showView(view, params) {
          if (view === "shortVideoCollection") resolveCreatedCollection(params?.collectionId || "");
        }
      });

      await controller.renderCollections();
      const initiallyLoadedIds = [...document.querySelectorAll(".short-video-mobile-collection-row")]
        .map((element) => element.dataset.collectionId);

      serviceCollections = [];
      await controller.renderCollections();
      const refreshedPageIds = [...document.querySelectorAll(".short-video-mobile-collection-row")]
        .map((element) => element.dataset.collectionId);
      const refreshedPageEmpty = document.querySelector(".short-video-mobile-empty")?.textContent || "";

      serviceCollections = [{ id: "picker-fresh", name: "服务端新清单", itemCount: 2 }];
      await controller.showCollectionPicker({ id: "fixture-video", streamUrl: "/media/fixture-video.mp4" });
      const refreshedPickerIds = [...document.querySelectorAll(".short-video-mobile-collection-picker-list button")]
        .map((element) => element.dataset.collectionId);

      serviceCollections = [{ id: "shared-refresh", name: "并发刷新清单", itemCount: 3 }];
      let releaseRequest;
      nextRequestGate = new Promise((resolve) => {
        releaseRequest = resolve;
      });
      const beforeConcurrentRefresh = requestCount;
      const pageRefresh = controller.renderCollections();
      const pickerRefresh = controller.showCollectionPicker({ id: "fixture-video", streamUrl: "/media/fixture-video.mp4" });
      const concurrentRequestCount = requestCount - beforeConcurrentRefresh;
      releaseRequest();
      await Promise.all([pageRefresh, pickerRefresh]);
      const concurrentPageIds = [...document.querySelectorAll(".short-video-mobile-collection-row")]
        .map((element) => element.dataset.collectionId);
      const concurrentPickerIds = [...document.querySelectorAll(".short-video-mobile-collection-picker-list button")]
        .map((element) => element.dataset.collectionId);

      serviceCollections = [];
      let releaseMutationRace;
      nextRequestGate = new Promise((resolve) => {
        releaseMutationRace = resolve;
      });
      const mutationRacePage = controller.renderCollections();
      const createInput = document.querySelector("#fixture .short-video-mobile-collection-create input");
      createInput.value = "刷新中创建";
      createInput.form.requestSubmit();
      const createdCollectionId = await createdCollectionNavigation;
      serviceCollections = [];
      releaseMutationRace();
      await mutationRacePage;
      const mutationRaceIds = [...document.querySelectorAll(".short-video-mobile-collection-row")]
        .map((element) => element.dataset.collectionId);

      await controller.renderCollections();
      const afterMutationDeleteIds = [...document.querySelectorAll(".short-video-mobile-collection-row")]
        .map((element) => element.dataset.collectionId);

      return {
        afterMutationDeleteIds,
        concurrentPageIds,
        concurrentPickerIds,
        concurrentRequestCount,
        createdCollectionId,
        initiallyLoadedIds,
        mutationRaceIds,
        refreshedPageEmpty,
        refreshedPageIds,
        refreshedPickerIds,
        requestCount
      };
    });

    assert.deepEqual(result.initiallyLoadedIds, ["stale"], "Android collection fixture must first enter the loaded cache state");
    assert.deepEqual(result.refreshedPageIds, [], "re-entering the Android collection index must discard a collection deleted by another client");
    assert.equal(result.refreshedPageEmpty, "还没有清单", "the refreshed Android collection index must render the server's empty list");
    assert.deepEqual(result.refreshedPickerIds, ["picker-fresh"], "opening the Android picker must refresh collections after the server list changes");
    assert.equal(result.concurrentRequestCount, 1, "concurrent Android index and picker refreshes must share one in-flight request");
    assert.deepEqual(result.concurrentPageIds, ["shared-refresh"], "the Android collection index must render the shared refresh result");
    assert.deepEqual(result.concurrentPickerIds, ["shared-refresh"], "the Android picker must render the shared refresh result");
    assert.equal(result.createdCollectionId, "created-during-refresh", "the Android collection form must complete while the preceding refresh is pending");
    assert.deepEqual(result.mutationRaceIds, ["created-during-refresh"], "a stale pending refresh must merge a collection created after that request started");
    assert.deepEqual(result.afterMutationDeleteIds, [], "a later refresh must trust a server deletion after the local creation revision is covered");
    assert.equal(result.requestCount, 6, "each separate Android collection entry must refresh while only concurrent entries stay de-duplicated");
  } finally {
    await page.close();
  }
}

async function verifyAndroidCollectionManagement(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  try {
    await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const { createShortVideoCollections } = await import("/android-client/modules/short-videos/collections/controller.js?management-fixture=1");
      let collection = { id: "manage", name: "原清单", itemCount: 0 };
      let confirmDelete = false;
      let deleteAttempts = 0;
      let listRequests = 0;
      let nextListGate = null;
      let patchAttempts = 0;
      let pickerPromise = null;
      let releaseList = null;
      let route = null;
      const confirmations = [];
      const toasts = [];
      window.confirm = (message) => {
        confirmations.push(String(message || ""));
        return confirmDelete;
      };
      const controller = createShortVideoCollections({
        api: {
          fetch: (_base, requestPath, options = {}) => {
            const url = new URL(requestPath, location.origin);
            const method = String(options?.method || "GET").toUpperCase();
            if (url.pathname === "/api/short-videos/collections/manage/videos" && method === "GET") {
              return Promise.resolve({
                collection: { ...collection },
                hasMore: false,
                nextCursor: null,
                total: 0,
                videos: []
              });
            }
            if (url.pathname === "/api/short-videos/collections" && method === "GET") {
              listRequests += 1;
              const payload = { collections: collection ? [{ ...collection }] : [], total: collection ? 1 : 0 };
              const gate = nextListGate;
              nextListGate = null;
              return gate ? gate.then(() => payload) : Promise.resolve(payload);
            }
            if (url.pathname === "/api/short-videos/collections/manage" && method === "PATCH") {
              patchAttempts += 1;
              if (patchAttempts === 1) {
                throw Object.assign(new Error("fixture rename busy"), { retryable: true, status: 503 });
              }
              collection = { ...collection, name: String(options?.body?.name || "") };
              return Promise.resolve({ collection: { ...collection } });
            }
            if (url.pathname === "/api/short-videos/collections/manage" && method === "DELETE") {
              deleteAttempts += 1;
              if (deleteAttempts === 1) {
                throw Object.assign(new Error("fixture delete busy"), { retryable: true, status: 503 });
              }
              collection = null;
              return Promise.resolve({ id: "manage", name: "新清单", ok: true, removedItems: 0 });
            }
            throw new Error(`unexpected Android collection management fixture request: ${method} ${url.pathname}`);
          }
        },
        els: {
          viewContent: document.getElementById("fixture"),
          viewKicker: document.createElement("div"),
          viewMeta: document.createElement("div"),
          viewTitle: document.createElement("div")
        },
        getActiveUrl: () => location.origin,
        openNativeShortVideoFeed: () => false,
        renderCard: () => document.createElement("div"),
        setActiveBottom() {},
        shortVideoToast(message) {
          toasts.push(message);
        },
        showView(view, params, navigation) {
          route = { navigation, params, view };
        }
      });
      window.androidCollectionManagementFixture = {
        allowDelete(value) {
          confirmDelete = Boolean(value);
        },
        metrics() {
          return { confirmations: [...confirmations], deleteAttempts, listRequests, patchAttempts, route, toasts: [...toasts] };
        },
        releasePendingList() {
          releaseList?.();
        },
        renderIndex() {
          return controller.renderCollections();
        },
        startPendingPicker() {
          nextListGate = new Promise((resolve) => {
            releaseList = resolve;
          });
          pickerPromise = controller.showCollectionPicker({ id: "fixture-video", streamUrl: "/media/fixture-video.mp4" });
        },
        waitForPicker() {
          return pickerPromise;
        }
      };
      await controller.renderCollection({ collectionId: "manage" }, () => true);
    });

    const empty = page.locator("#fixture .short-video-mobile-empty");
    await empty.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await empty.textContent(), "这个清单还没有视频", "Android collection management must remain available on an empty detail page");
    const rename = page.locator(".short-video-mobile-collection-actions button", { hasText: "重命名" });
    const removeCollection = page.locator(".short-video-mobile-collection-actions button", { hasText: "删除清单" });
    await rename.click();
    const renameInput = page.locator(".short-video-mobile-collection-rename input");
    assert.equal(await renameInput.evaluate((element) => document.activeElement === element), true, "Android collection rename must focus its input");
    await renameInput.fill("");
    await page.locator(".short-video-mobile-collection-rename button", { hasText: "保存" }).click();
    await page.locator(".short-video-mobile-collection-status", { hasText: "请输入清单名称" }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await renameInput.evaluate((element) => document.activeElement === element), true, "an empty Android collection name must keep focus without sending a request");
    assert.equal((await page.evaluate(() => window.androidCollectionManagementFixture.metrics())).patchAttempts, 0, "an empty Android collection name must not reach the API");

    await renameInput.fill("新清单");
    await page.locator(".short-video-mobile-collection-rename button", { hasText: "保存" }).click();
    await page.locator("#fixture h2", { hasText: "新清单" }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal((await page.evaluate(() => window.androidCollectionManagementFixture.metrics())).patchAttempts, 2, "Android collection rename must retry an explicitly retryable 503 exactly once before success");
    assert.equal(await rename.evaluate((element) => document.activeElement === element), true, "successful Android collection rename must restore focus to its trigger");

    await removeCollection.click();
    let metrics = await page.evaluate(() => window.androidCollectionManagementFixture.metrics());
    assert.equal(metrics.deleteAttempts, 0, "canceling Android collection deletion must not call the API");
    assert.match(metrics.confirmations.at(-1), /视频文件不会被删除/u, "Android collection deletion must confirm that video files are preserved");
    assert.equal(await removeCollection.evaluate((element) => document.activeElement === element), true, "canceling Android collection deletion must restore trigger focus");

    await page.evaluate(() => window.androidCollectionManagementFixture.startPendingPicker());
    await page.locator(".short-video-mobile-collection-picker").waitFor({ state: "visible", timeout: 5000 });
    await page.evaluate(() => {
      window.androidCollectionManagementFixture.allowDelete(true);
      document.querySelector(".short-video-mobile-collection-actions .is-danger").click();
    });
    await page.waitForFunction(() => window.androidCollectionManagementFixture.metrics().route?.view === "shortVideoCollections", null, { timeout: 5000 });
    await page.evaluate(() => window.androidCollectionManagementFixture.releasePendingList());
    await page.evaluate(() => window.androidCollectionManagementFixture.waitForPicker());
    assert.equal(await page.locator(".short-video-mobile-collection-picker-list button").count(), 0, "a stale in-flight Android list response must not resurrect a deleted collection");
    metrics = await page.evaluate(() => window.androidCollectionManagementFixture.metrics());
    assert.equal(metrics.deleteAttempts, 2, "Android collection deletion must retry an explicitly retryable 503 exactly once before success");
    assert.deepEqual(metrics.route, {
      navigation: { replaceHistory: true, skipHistory: true },
      params: {},
      view: "shortVideoCollections"
    }, "Android collection deletion must replace the deleted detail route with the collection index");
    assert.deepEqual(metrics.toasts, ["清单已重命名", "清单已删除"], "Android collection management must report both successful mutations");

    await page.evaluate(() => window.androidCollectionManagementFixture.renderIndex());
    await page.locator("#fixture .short-video-mobile-empty", { hasText: "还没有清单" }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal((await page.evaluate(() => window.androidCollectionManagementFixture.metrics())).listRequests, 2, "a later Android refresh must trust the server deletion after covering the tombstone revision");
  } finally {
    await page.close();
  }
}

async function verifyAndroidCollectionStackReturn(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  try {
    await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const { createShortVideoCollections } = await import("/android-client/modules/short-videos/collections/controller.js?stack-return-fixture=1");
      let discardCalls = 0;
      let showCalls = 0;
      window.confirm = () => true;
      const controller = createShortVideoCollections({
        api: {
          fetch: (_base, requestPath, options = {}) => {
            const url = new URL(requestPath, location.origin);
            const method = String(options?.method || "GET").toUpperCase();
            if (url.pathname === "/api/short-videos/collections/stacked/videos" && method === "GET") {
              return Promise.resolve({
                collection: { id: "stacked", itemCount: 0, name: "栈内清单" },
                hasMore: false,
                nextCursor: null,
                total: 0,
                videos: []
              });
            }
            if (url.pathname === "/api/short-videos/collections/stacked" && method === "DELETE") {
              return Promise.resolve({ id: "stacked", name: "栈内清单", ok: true, removedItems: 0 });
            }
            throw new Error(`unexpected Android collection stack fixture request: ${method} ${url.pathname}`);
          }
        },
        els: {
          viewContent: document.getElementById("fixture"),
          viewKicker: document.createElement("div"),
          viewMeta: document.createElement("div"),
          viewTitle: document.createElement("div")
        },
        getActiveUrl: () => location.origin,
        discardPushedView() {
          discardCalls += 1;
          return true;
        },
        openNativeShortVideoFeed: () => false,
        renderCard: () => document.createElement("div"),
        setActiveBottom() {},
        shortVideoToast() {},
        showView() {
          showCalls += 1;
        }
      });
      window.androidCollectionStackFixture = {
        metrics: () => ({ discardCalls, showCalls })
      };
      await controller.renderCollection({ collectionId: "stacked" }, () => true);
    });

    await page.locator(".short-video-mobile-collection-actions .is-danger").click();
    await page.waitForFunction(() => window.androidCollectionStackFixture.metrics().discardCalls === 1, null, { timeout: 5000 });
    assert.deepEqual(
      await page.evaluate(() => window.androidCollectionStackFixture.metrics()),
      { discardCalls: 1, showCalls: 0 },
      "deleting an Android collection opened with push must discard its stack and browser-history entry instead of rendering a duplicate index"
    );
  } finally {
    await page.close();
  }
}

async function verifyAndroidCollectionPaging(browser) {
  const page = await browser.newPage({ viewport: { width: 412, height: 820 } });
  try {
    await page.goto(`${baseUrl}/android-picker-fixture`, { waitUntil: "domcontentloaded" });
    const result = await page.evaluate(async () => {
      const [{ createShortVideoCollections }, { createShortVideoListView }] = await Promise.all([
        import("/android-client/modules/short-videos/collections/controller.js?paging-fixture=1"),
        import("/android-client/modules/short-videos/list/view.js?paging-fixture=1")
      ]);
      const target = document.getElementById("fixture"), els = { viewContent: target, viewTitle: {}, viewMeta: {}, viewKicker: {} };
      const list = createShortVideoListView({
        els, getActiveUrl: () => location.origin, listState: {},
        bindReliableTap(node, callback) { node.addEventListener("click", callback); },
        createIcon: () => document.createElement("span")
      });
      const cards = () => target.querySelectorAll(".short-video-mobile-collection-card");
      const more = () => target.querySelector(".short-video-mobile-collection-more");
      const status = () => target.querySelector(".short-video-mobile-collection-status").textContent;
      const waitFor = async (condition) => {
        for (let frame = 0; frame < 90; frame++) {
          if (condition()) return;
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        throw new Error("collection paging fixture did not settle");
      };
      let created = 0, nextGate = null;
      const requests = [], launches = [];
      const controller = createShortVideoCollections({
        api: { fetch(_base, requestPath) {
          const url = new URL(requestPath, location.origin), id = url.pathname.split("/").at(-2);
          const offset = Number(url.searchParams.get("cursor") || 0);
          requests.push([id, offset]);
          const size = id === "replacement" ? 2 : 48;
          const payload = {
            collection: { id, name: id }, hasMore: id !== "replacement" && offset < 13,
            nextCursor: id !== "replacement" && offset < 13 ? String(offset + 1) : null, total: id === "replacement" ? 2 : 672,
            videos: Array.from({ length: size }, (_, index) => ({ id: `${id}-${offset * size + index + 1}`, streamUrl: "/synthetic.mp4" }))
          };
          const gate = nextGate;
          nextGate = null;
          return gate ? gate.promise.then(() => payload) : Promise.resolve(payload);
        } },
        els, getActiveUrl: () => location.origin, setActiveBottom() {}, shortVideoToast() {},
        renderCard(...args) { created++; return list.renderCard(...args); },
        openNativeShortVideoFeed(video, options) {
          launches.push({ id: video.id, rows: options.videos.length, boundaries: options.cursorBoundaries.length, cursor: options.nextCursor });
          return true;
        }
      });
      await controller.renderCollection({ collectionId: "fixture" });
      for (let prefix = 2; prefix <= 12; prefix++) {
        more().click();
        await waitFor(() => cards().length === prefix * 48 && !more().disabled);
      }
      const first = cards()[0], button = more();
      const stable = () => first === cards()[0] && button === more();
      created = 0;
      button.focus({ preventScroll: true });
      const held = nextGate = Promise.withResolvers();
      button.click(); button.click();
      const pending = { created, retained: stable(), disabled: more().disabled, requests: requests.length };
      held.resolve();
      await waitFor(() => cards().length === 624 && !more().disabled);
      const settled = { created, retained: stable(), focused: document.activeElement === button, requests: requests.length };
      first.querySelector(".short-video-mobile-card").click();

      created = 0;
      const failed = nextGate = Promise.withResolvers();
      more().click();
      failed.reject(new Error("fixture page failed"));
      await waitFor(() => status() === "fixture page failed");
      const failure = { created, retained: stable(), disabled: more().disabled };
      more().click();
      await waitFor(() => cards().length === 672 && !more());
      const terminal = { created, firstRetained: cards()[0] === first, focused: document.activeElement === cards()[671].querySelector(".short-video-mobile-card"),
        cursors: requests.slice(-2).map(([, cursor]) => cursor) };

      await controller.renderCollection({ collectionId: "retired" });
      const retiring = nextGate = Promise.withResolvers();
      more().click();
      controller.deactivateCollections();
      await controller.renderCollection({ collectionId: "replacement" });
      const replacement = cards()[0];
      created = 0;
      retiring.resolve();
      await new Promise(resolve => requestAnimationFrame(resolve));
      return { pending, settled, failure, terminal, launches, replacement: { created, rows: cards().length, retained: cards()[0] === replacement } };
    });
    assert.deepEqual(result.pending, { created: 0, retained: true, disabled: true, requests: 13 });
    assert.deepEqual(result.settled, { created: 48, retained: true, focused: true, requests: 13 });
    assert.deepEqual(result.launches, [{ id: "fixture-1", rows: 624, boundaries: 13, cursor: "13" }], "retained card opens the latest collection range");
    assert.deepEqual(result.failure, { created: 0, retained: true, disabled: false });
    assert.deepEqual(result.terminal, { created: 48, firstRetained: true, focused: true, cursors: [13, 13] });
    assert.deepEqual(result.replacement, { created: 0, rows: 2, retained: true });
  } finally {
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
      const root = document.getElementById("fixture");
      root.style.height = "120px";
      root.style.overflow = "auto";
      const before = document.createElement("div");
      before.style.height = "360px";
      const after = document.createElement("div");
      after.style.height = "360px";
      const listHost = document.createElement("section");
      listHost.className = "fixture-list-cards";
      const collectionHost = document.createElement("section");
      collectionHost.className = "fixture-collection-cards";
      const listVideo = {
        id: "action-card-video",
        streamUrl: "/media/action-card-video.mp4",
        title: "列表作品",
        actions: { liked: false, collected: false },
        stats: { likes: 10, collects: 2 }
      };
      const collectionVideo = {
        ...listVideo,
        title: "清单作品",
        actions: { ...listVideo.actions },
        stats: { ...listVideo.stats }
      };
      const listState = { data: { videos: [listVideo], hasMore: false } };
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
        openShortVideoFromList() {},
        showCollectionPicker() {}
      });
      const listCard = listView.renderCard(listVideo, { allowCollections: false });
      const collectionCard = listView.renderCard(collectionVideo, { allowCollections: false });
      listHost.append(listCard);
      collectionHost.append(collectionCard);
      root.append(before, listHost, collectionHost, after);
      root.scrollTop = 240;
      const initialScrollTop = root.scrollTop;
      const calls = [];
      const invalidations = [];
      let nextResult = { serverBase: location.origin, snapshots: [] };
      window.Capacitor = { Plugins: { FanHaoPlayer: {
        async playShortFeed(payload) {
          calls.push(payload);
          return nextResult;
        }
      } } };
      const nativeFeed = createShortVideoNativeFeed({
        getActiveUrl: () => location.origin,
        invalidateShortVideoCache: async (...args) => invalidations.push(args),
        listState,
        refreshVideoCards: listView.refreshVideoCards,
        shortVideoApiSource: () => "all",
        shortVideoToast() {}
      });
      window.androidNativeActionCardFixture = {
        async run(result) {
          nextResult = result;
          return nativeFeed.openNativeShortVideoFeed(collectionVideo, { videos: [collectionVideo] });
        },
        async runBatch(cardCount, changeCount) {
          const videos = Array.from({ length: cardCount - 2 }, (_, index) => ({
            ...listVideo, id: `batch-${index}`, stats: { likes: 2 }, actions: { liked: false }
          }));
          const cards = videos.map((video) => listView.renderCard(video, { allowCollections: false }));
          listState.data.videos.push(...videos);
          listHost.append(...cards);
          const untouched = cards.at(-1).querySelector(".short-video-mobile-thumb-metric").firstElementChild;
          const focused = collectionCard.querySelector(".short-video-mobile-card");
          focused.focus({ preventScroll: true });
          let scans = 0, visited = 0;
          const query = root.querySelectorAll;
          root.querySelectorAll = function (selector) {
            const rows = query.call(this, selector);
            if (selector === ".short-video-mobile-card-wrap[data-video-id]") {
              scans += 1;
              visited += rows.length;
            }
            return rows;
          };
          try {
            await this.run({ serverBase: location.origin, snapshots: [listVideo, ...videos.slice(0, changeCount - 1)]
              .map((video) => ({ videoId: video.id, likes: 11, liked: true })) });
            return {
              scans, visited,
              likedCards: root.querySelectorAll(".short-video-mobile-thumb-metric.is-liked").length,
              retained: listHost.children[1] === cards[0]
                && cards.at(-1).querySelector(".short-video-mobile-thumb-metric").firstElementChild === untouched,
              focusRetained: document.activeElement === focused
            };
          } finally {
            delete root.querySelectorAll;
          }
        },
        metrics() {
          const read = (host) => {
            const metric = host.querySelector(".short-video-mobile-thumb-metric");
            const card = host.querySelector(".short-video-mobile-card");
            return {
              aria: card?.getAttribute("aria-label") || "",
              count: metric?.textContent || "",
              icon: metric?.querySelector(".short-video-mobile-icon")?.className || "",
              liked: Boolean(metric?.classList.contains("is-liked"))
            };
          };
          return {
            calls: calls.map((payload) => JSON.parse(payload.videos).videos[0]),
            collection: read(collectionHost),
            collectionStable: collectionHost.firstElementChild === collectionCard,
            initialScrollTop,
            invalidations: [...invalidations],
            list: read(listHost),
            listStable: listHost.firstElementChild === listCard,
            scrollTop: root.scrollTop
          };
        }
      };
    });

    const fixture = "window.androidNativeActionCardFixture";
    assert.equal(await page.evaluate(`${fixture}.run({ serverBase: location.origin, snapshots: [{ videoId: "action-card-video", liked: true, likes: 11 }] })`), true);
    let metrics = await page.evaluate(`${fixture}.metrics()`);
    for (const card of [metrics.list, metrics.collection]) {
      assert.equal(card.liked, true, "Native ACK must refresh both list and collection cards to liked");
      assert.equal(card.count, "11", "Native ACK must refresh both rendered like counts");
      assert.match(card.icon, /short-video-mobile-icon-heart(?:\s|$)/u, "Native ACK must replace the outline icon with the liked heart");
      assert.match(card.aria, /已点赞，11 个赞/u, "Native ACK must refresh the rendered card accessibility label");
    }
    assert.equal(metrics.listStable && metrics.collectionStable, true, "targeted Native ACK refresh must retain both card DOM nodes");
    assert.equal(metrics.scrollTop, metrics.initialScrollTop, "targeted Native ACK refresh must preserve the list scroll position");
    assert.deepEqual(metrics.invalidations, [[baseUrl, "/api/short-videos"]]);

    await page.evaluate(`${fixture}.run({ serverBase: location.origin, snapshots: [{ videoId: "action-card-video", liked: false, likes: 10 }] })`);
    metrics = await page.evaluate(`${fixture}.metrics()`);
    assert.equal(metrics.calls[1].actions.liked, true, "immediate reopen must serialize the first acknowledged liked state before accepting the next result");
    for (const card of [metrics.list, metrics.collection]) {
      assert.equal(card.liked, false, "a later Native ACK must refresh both cards back to unliked");
      assert.equal(card.count, "10");
      assert.match(card.icon, /short-video-mobile-icon-heartOutline(?:\s|$)/u);
      assert.match(card.aria, /未点赞，10 个赞/u);
    }
    assert.equal(metrics.listStable && metrics.collectionStable, true);
    assert.equal(metrics.scrollTop, metrics.initialScrollTop);

    const unchangedInvalidations = metrics.invalidations.length;
    const oversized = Array.from({ length: 513 }, (_, index) => ({ videoId: `oversized-${index}`, liked: true }));
    await page.evaluate(({ snapshots }) => window.androidNativeActionCardFixture.run({ serverBase: location.origin, snapshots }), { snapshots: oversized });
    await page.evaluate(`${fixture}.run({ serverBase: location.origin, snapshots: [{ videoId: "x".repeat(513), liked: true }] })`);
    await page.evaluate(`${fixture}.run({ serverBase: location.origin, snapshots: [{ videoId: "action-card-video", liked: "true" }] })`);
    await page.evaluate(`${fixture}.run({ serverBase: "", snapshots: [{ videoId: "action-card-video", liked: true, likes: 99 }] })`);
    metrics = await page.evaluate(`${fixture}.metrics()`);
    assert.equal(metrics.list.liked, false, "oversized, malformed, long-id, and invalid-base results must not patch rendered cards");
    assert.equal(metrics.list.count, "10");
    assert.equal(metrics.invalidations.length, unchangedInvalidations, "rejected result payloads must not invalidate persistent caches");
    assert.equal(metrics.listStable && metrics.collectionStable, true);
    assert.equal(metrics.scrollTop, metrics.initialScrollTop);

    const budget = await page.evaluate(`${fixture}.runBatch(600, 60)`);
    assert.deepEqual(budget, { scans: 1, visited: 600, likedCards: 61, retained: true, focusRetained: true },
      "one native acknowledgement batch must scan once, update duplicate visible cards, and retain other DOM state");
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
      const quotaApi = createShortVideoApi({
        getActiveUrl: () => active.value,
        async writeResponseCache() {
          throw new DOMException("fixture quota", "QuotaExceededError");
        }
      });
      const quotaResult = await quotaApi.fetchCachedRevalidated(active.value, quotaPath, { timeoutMs: 16000 });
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
  const transportRequests = [];
  let serverActions = { liked: false, collected: false };
  const staleActions = { liked: false, collected: false };
  let coldRequestStartedResolve;
  let releaseColdRequestResolve;
  const coldRequestStarted = new Promise((resolve) => { coldRequestStartedResolve = resolve; });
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
    if (holdColdRequest) {
      coldRequestStartedResolve();
      await releaseColdRequest;
    }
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
    await coldPage.goto(`${baseUrl}/android-client/index.html`, { waitUntil: "domcontentloaded" });
    await coldRequestStarted;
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
    const authoritativePath = `${expectedPath}&refresh=1`;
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
        await stalePage.waitForTimeout(900);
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

async function verifyStandaloneStyles(browser) {
  const cases = [
    {
      path: "/gallery",
      required: ["/css/foundation.css", "/css/shell.css", "/modules/content-index/styles.css", "/modules/photos/styles.css"],
      forbidden: ["/styles.css", "/modules/novels/", "/modules/fanhao/", "/modules/tools/", "/modules/short-videos/", "/modules/music/"],
      selector: ".gallery-shell"
    },
    {
      path: "/novels",
      required: ["/css/foundation.css", "/css/shell.css", "/modules/novels/styles.css"],
      forbidden: ["/styles.css", "/modules/content-index/", "/modules/fanhao/", "/modules/tools/", "/modules/short-videos/", "/modules/music/"],
      selector: ".novel-home"
    },
    {
      path: "/music",
      required: ["/css/foundation.css", "/css/shell.css", "/modules/music/styles/foundation.css", "/modules/music/styles/library.css", "/modules/music/styles/player.css", "/modules/music/styles/responsive.css"],
      forbidden: ["/styles.css", "/modules/content-index/", "/modules/fanhao/", "/modules/tools/", "/modules/short-videos/", "/modules/novels/"],
      selector: ".music-layout"
    }
  ];

  for (const item of cases) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(`${baseUrl}${item.path}`, { waitUntil: "domcontentloaded" });
      await page.locator(item.selector).waitFor({ state: "visible", timeout: 30000 });
      const resources = await page.evaluate(() => performance.getEntriesByType("resource")
        .map((entry) => new URL(entry.name).pathname));
      const styles = resources.filter(pathname => pathname.endsWith(".css"));
      assert(!resources.includes("/fanhao-app.js") && !resources.includes("/app.js"), `${item.path} must not warm the FanHao module graph`);
      for (const required of item.required) assert(styles.includes(required), `${item.path} must request ${required}`);
      for (const forbidden of item.forbidden) assert(!styles.includes(forbidden), `${item.path} must not request ${forbidden}`);
    } finally {
      await page.close();
    }
  }
}

async function verifyMobileGallery(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${baseUrl}/gallery`, { waitUntil: "domcontentloaded" });
    await page.locator(".gallery-shell").waitFor({ state: "visible", timeout: 30000 });
    const layout = await page.evaluate(() => ({
      shellWidth: document.querySelector(".gallery-shell")?.getBoundingClientRect().width || 0,
      viewportWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth
    }));
    assert(layout.shellWidth > 0, "390px gallery must render its real shell");
    assert(layout.shellWidth <= layout.viewportWidth, "390px gallery shell must fit the viewport");
    assert(layout.scrollWidth <= layout.viewportWidth, "390px gallery must not introduce horizontal overflow");
  } finally {
    await page.close();
  }
}

async function verifyAuthorIndexReturn(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  const apiRequests = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("request", (request) => {
    if (request.url().includes("/api/")) apiRequests.push(request.url());
  });
  try {
    await page.addInitScript(() => {
      const originalFetch = window.fetch.bind(window);
      window.__browserTestFetches = [];
      window.fetch = (...args) => {
        window.__browserTestFetches.push(String(args[0] || ""));
        return originalFetch(...args);
      };
    });
    await page.goto(`${baseUrl}/short-videos?perf=1`, { waitUntil: "domcontentloaded" });
    await page.locator(".short-video-home").waitFor({ state: "visible", timeout: 30000 });
    await page.waitForTimeout(1200);
    const authorTab = page.locator('.short-video-source-tab[data-source="authors"]');
    const tabStateBefore = await authorTab.getAttribute("aria-pressed");
    await authorTab.click({ force: true });
    await waitFor(() => authorTab.getAttribute("aria-pressed"), (value) => value === "true", 5000).catch(async (error) => {
      const body = await page.locator("body").innerText().catch(() => "");
      throw new Error(`author source tab did not activate (before=${tabStateBefore}): ${body.slice(0, 500)}`, { cause: error });
    });
    try {
      await page.locator(authorCardSelector).first().waitFor({ state: "visible", timeout: 30000 });
    } catch (error) {
      const body = await page.locator("body").innerText().catch(() => "");
      const fetches = await page.evaluate(() => window.__browserTestFetches || []);
      const trace = await page.locator("html").getAttribute("data-short-video-perf-trace").catch(() => "");
      throw new Error(`author fixture did not render index cards: ${body.slice(0, 500)} ${apiRequests.join(" | ")} ${fetches.join(" | ")} ${trace || ""} ${consoleErrors.join(" | ")}`, { cause: error });
    }
    await loadMoreAuthorPages(page, 3);
    const before = await page.evaluate(() => ({
      authors: document.querySelectorAll("article").length,
      scrollY: window.scrollY,
      firstVisible: [...document.querySelectorAll("article")].findIndex((article) => article.getBoundingClientRect().bottom > 0)
    }));
    assert(before.authors >= 384, "author test must enter a deep loaded window");
    assert(before.firstVisible >= 192, "author test must scroll beyond the first author page");
    const authorCards = page.locator(authorCardSelector);
    const openedCard = authorCards.nth(before.firstVisible + 4);
    const openedAuthorId = await openedCard.getAttribute("data-short-video-author-id");
    await openedCard.click();
    await page.locator(".short-video-author-page-back").waitFor({ state: "visible", timeout: 30000 });
    await page.locator(".short-video-author-page-back").focus();
    await page.keyboard.press("Enter");
    const restored = await waitFor(() => authorWindow(page), (value) => value.authors >= before.authors && value.firstVisible >= before.firstVisible - 1, 30000).catch(async (error) => {
      const current = await authorWindow(page);
      throw new Error(`author return did not restore the loaded window: before=${JSON.stringify(before)} current=${JSON.stringify(current)} requests=${apiRequests.join(" | ")}`, { cause: error });
    });
    assert(Math.abs(restored.firstVisible - before.firstVisible) <= 1, "returning from an author detail must restore the same deep scroll anchor");
    await waitForAuthorFocus(page, openedAuthorId, "keyboard return must restore focus to its triggering author card");

    const historyCard = authorCards.nth(before.firstVisible + 8);
    const historyAuthorId = await historyCard.getAttribute("data-short-video-author-id");
    await historyCard.click();
    await page.locator(".short-video-author-page-back").waitFor({ state: "visible", timeout: 30000 });
    await page.goBack();
    const historyRestored = await waitFor(() => authorWindow(page), (value) => value.authors >= before.authors && value.firstVisible >= before.firstVisible - 1, 30000);
    assert(Math.abs(historyRestored.firstVisible - before.firstVisible) <= 1, "browser history return must restore the same deep scroll anchor");
    await waitForAuthorFocus(page, historyAuthorId, "browser history return must restore focus to its triggering author card");
  } finally {
    await page.close();
  }
}

async function verifyAuthorReturnDiscardsDelayedDetail(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${baseUrl}/short-videos?perf=1`, { waitUntil: "domcontentloaded" });
    await page.locator(".short-video-home").waitFor({ state: "visible", timeout: 30000 });
    await page.locator('.short-video-source-tab[data-source="authors"]').click({ force: true });
    const authorCards = page.locator(".short-video-author-index-card-main");
    await authorCards.first().waitFor({ state: "visible", timeout: 30000 });
    const openedCard = authorCards.nth(7);
    const openedAuthorId = await openedCard.getAttribute("data-short-video-author-id");
    const delayed = deferNextAuthorDetail();
    await openedCard.click();
    await delayed.requested;
    await page.goBack();
    const restored = await waitFor(() => authorWindow(page), (value) => value.authors === 96 && new URL(value.href).searchParams.get("source") === "authors", 30000);
    await waitForAuthorFocus(page, openedAuthorId, "immediate history return must restore focus before the delayed detail resolves");
    delayed.release();
    await page.waitForTimeout(250);
    const afterDelayedDetail = await authorWindow(page);
    assert.equal(afterDelayedDetail.authors, restored.authors, "a stale detail response must not replace the restored author index");
    assert.equal(new URL(afterDelayedDetail.href).searchParams.get("source"), "authors", "a stale detail response must not change the restored author-index URL");
    await waitForAuthorFocus(page, openedAuthorId, "a stale detail response must not steal restored author-card focus");
  } finally {
    await page.close();
  }
}

async function verifyAuthorReturnDiscardsDelayedError(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${baseUrl}/short-videos?perf=1`, { waitUntil: "domcontentloaded" });
    await page.locator(".short-video-home").waitFor({ state: "visible", timeout: 30000 });
    await page.locator('.short-video-source-tab[data-source="authors"]').click({ force: true });
    const authorCards = page.locator(".short-video-author-index-card-main");
    await authorCards.first().waitFor({ state: "visible", timeout: 30000 });
    const openedCard = authorCards.nth(40);
    await openedCard.scrollIntoViewIfNeeded();
    const openedAuthorId = await openedCard.getAttribute("data-short-video-author-id");
    const delayed = deferNextAuthorDetail({ reject: true });
    await openedCard.click();
    await delayed.requested;
    await page.goBack();
    await waitFor(() => authorWindow(page), (value) => value.authors === 96 && new URL(value.href).searchParams.get("source") === "authors", 30000);
    await waitForAuthorFocus(page, openedAuthorId, "immediate history return must restore focus before the delayed detail rejects");
    await page.waitForTimeout(120);
    const beforeReject = await authorIndexFingerprint(page);
    assert(beforeReject.scrollY > 0, "the delayed rejection test must restore a meaningful non-zero scroll position");
    const rejectedResponse = page.waitForResponse((response) => response.status() === 503 && new URL(response.url()).searchParams.has("author"));
    delayed.release();
    await rejectedResponse;
    await page.waitForTimeout(250);
    const afterReject = await authorIndexFingerprint(page);
    assert.deepEqual(afterReject, beforeReject, "a stale detail rejection must not change author count, URL, scroll, focus, status, or DOM");
  } finally {
    await page.close();
  }
}

async function verifyDirectAuthorDeepLink(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const authorRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/short-videos/authors?")) authorRequests.push(request.url());
  });
  try {
    await page.goto(`${baseUrl}/short-videos/authors/fixture-author-7?perf=1`, { waitUntil: "domcontentloaded" });
    await page.locator(".short-video-author-page-back").waitFor({ state: "visible", timeout: 30000 });
    assert.equal(authorRequests.length, 0, "a direct author deep link must not have an author-index snapshot");
    await page.locator(".short-video-author-page-back").click();
    await page.locator(".short-video-author-index-card-main").first().waitFor({ state: "visible", timeout: 30000 });
    assert.equal(authorRequests.length, 1, "a direct author deep link must load a fresh author index instead of restoring a snapshot");
    await waitForAuthorFocus(page, "", "direct author return must focus the author-list heading when no triggering card exists");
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
    assert.equal(await strip.getAttribute("aria-label"), "收藏夹筛选", "Android favorite folders must expose a labelled navigation strip");
    assert.equal(await strip.locator("button.active").getAttribute("aria-pressed"), "true", "Android favorite folder selection must be announced");
    assert.equal(await strip.locator('button[aria-label^="默认收藏"]').getAttribute("aria-label"), "默认收藏，1 个作品", "Android favorite folders must render non-empty authoritative folder counts");
    await strip.locator(".favorite-folder-create").click();
    const createInput = page.locator(".favorite-folder-sheet input");
    await createInput.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await createInput.evaluate((element) => document.activeElement === element), true, "Android favorite folder dialogs must move focus inside immediately");
    assert.equal(await page.locator(".favorite-folder-sheet").getAttribute("role"), "dialog", "Android favorite folder forms must use dialog semantics");
    await createInput.fill("旅行收藏");
    await page.locator(".favorite-folder-form button").click();
    await page.locator(".favorite-folder-overlay").waitFor({ state: "detached", timeout: 5000 });
    assert.equal(await strip.locator(".favorite-folder-create").evaluate((element) => document.activeElement === element), true, "closing Android favorite folder creation must restore focus to its trigger");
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
    await createInput.waitFor({ state: "visible", timeout: 5000 });
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator(".favorite-folder-form button").evaluate((element) => document.activeElement === element), true, "Android favorite folder dialogs must wrap reverse Tab focus inside the modal");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(".favorite-folder-sheet > header > button").evaluate((element) => document.activeElement === element), true, "Android favorite folder dialogs must wrap forward Tab focus inside the modal");
    await page.keyboard.press("Escape");
    await page.locator(".favorite-folder-overlay").waitFor({ state: "detached", timeout: 5000 });
    assert.equal(await strip.locator(".favorite-folder-create").evaluate((element) => document.activeElement === element), true, "escaping Android favorite folder dialogs must restore focus to their trigger");

    await strip.locator(".favorite-folder-create").click();
    await createInput.fill("慢速收藏");
    await page.locator(".favorite-folder-form button").click();
    await page.waitForFunction(() => document.querySelector(".favorite-folder-sheet input")?.disabled === true, null, { timeout: 5000 });
    assert.equal(await page.locator(".favorite-folder-sheet > header > button").evaluate((element) => document.activeElement === element), true, "pending Android favorite mutations must move focus to an enabled dialog control");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(".favorite-folder-sheet").evaluate((panel) => panel.contains(document.activeElement)), true, "pending Android favorite mutations must keep Tab focus inside the dialog");
    await page.keyboard.press("Escape");
    await page.locator(".favorite-folder-overlay").waitFor({ state: "detached", timeout: 5000 });
    assert.equal(await strip.locator(".favorite-folder-create").evaluate((element) => document.activeElement === element), true, "pending Android favorite mutations must keep Escape and trigger restoration active");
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
  let createCount = 0;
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
      if (route.request().method() === "POST" && url.pathname === collectionsPath) createCount += 1;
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
    const trigger = page.locator(".short-video-rail-button.is-collection");
    await trigger.click();
    const picker = page.getByRole("dialog", { name: "加入清单" });
    const filter = picker.getByRole("searchbox", { name: "搜索清单名称" });
    const visible = picker.locator(".short-video-collection-picker-item:visible");
    const multiple = picker.getByRole("button", { name: "多选", exact: true });
    await filter.waitFor({ state: "visible" });
    assert.equal(await filter.evaluate(input => {
      const bounds = input.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && bounds.height >= 44;
    }), true, "the picker has a usable search input at 320px");
    await multiple.click();
    await filter.fill("vr");
    assert.deepEqual(await visible.locator("span").allTextContents(), ["ＶＲ · 樱花"]);
    await filter.press("ArrowDown");
    assert.equal(await visible.first().evaluate(button => document.activeElement === button), true);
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
    assert.equal(await remaining.evaluate(button => document.activeElement === button), true);
    assert.deepEqual(writes.map(write => write.id), ["batch-first", "batch-retry"]);
    await remaining.click();
    await picker.waitFor({ state: "detached" });
    assert.deepEqual(writes.map(write => write.id), ["batch-first", "batch-retry", "batch-retry"], "retry targets only unfinished destinations");
    for (const id of ["batch-first", "batch-retry"]) {
      assert.deepEqual([...fixtureCollections.get(id).videoIds], [writes[0].videoId]);
    }

    await trigger.click();
    await picker.getByRole("textbox", { name: "新清单名称" }).fill("合成待归档");
    await picker.getByRole("button", { name: "创建并加入" }).click();
    await picker.getByText("合成写入失败", { exact: true }).waitFor();
    assert.equal(createCount, 1);
    assert.equal(await picker.getByRole("textbox", { name: "新清单名称" }).isDisabled(), true);
    await picker.getByRole("button", { name: "重试加入" }).click();
    await picker.waitFor({ state: "detached" });
    assert.equal(createCount, 1, "a successful create is never replayed after the add fails");
    assert.deepEqual(writes.slice(-2).map(write => write.id), ["svc_fixture_1", "svc_fixture_1"]);

    await trigger.click();
    await filter.fill("不存在的清单");
    await picker.getByText("没有匹配的清单", { exact: true }).waitFor();
    await filter.fill("其他清单 23");
    await visible.first().click();
    await picker.waitFor({ state: "detached" });
    assert.equal(writes.at(-1).id, "batch-other-23", "one-click add remains available after filtering");

    await trigger.click();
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
    const addToCollection = page.locator(".short-video-rail-button.is-collection");
    await addToCollection.waitFor({ state: "visible", timeout: 30000 });
    await addToCollection.click();
    let picker = page.locator(".short-video-collection-picker");
    await picker.waitFor({ state: "visible", timeout: 5000 });
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached", timeout: 5000 });
    assert.equal(await addToCollection.evaluate((element) => document.activeElement === element), true, "Escape must close the picker and restore its trigger focus");

    await addToCollection.click();
    picker = page.locator(".short-video-collection-picker");
    await picker.waitFor({ state: "visible", timeout: 5000 });
    const closePicker = picker.locator(".short-video-collection-picker-close");
    await closePicker.focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await picker.evaluate((element) => element.contains(document.activeElement)), true, "picker focus must wrap inside the modal");
    await picker.locator('input[name="collectionName"]').fill("E2E 稍后看");
    await picker.locator('button[type="submit"]').click();
    await picker.waitFor({ state: "detached", timeout: 5000 });

    await page.goBack();
    await page.locator(".short-video-collection-sidebar").waitFor({ state: "visible", timeout: 30000 });
    const collection = page.locator(".short-video-collection-sidebar-item", { hasText: "E2E 稍后看" });
    await collection.waitFor({ state: "visible", timeout: 5000 });
    const feedBeforeCollection = await page.evaluate((collectionId) => {
      const button = document.querySelector(`.short-video-collection-sidebar-item[data-collection-id="${CSS.escape(collectionId)}"]`);
      button?.focus({ preventScroll: true });
      window.scrollTo(0, 420);
      return {
        cardCount: document.querySelectorAll(".short-video-grid .short-video-card").length,
        scrollY: window.scrollY,
        collectionId: button?.dataset.collectionId || ""
      };
    }, "svc_fixture_1");
    await collection.evaluate((element) => element.click());
    await page.waitForURL(/\/short-videos\/collections\/svc_fixture_1$/u, { timeout: 5000 });
    assert.equal(await collection.getAttribute("aria-current"), "page", "the active collection must be exposed through aria-current");
    await page.locator(".short-video-collection-back").click();
    await page.waitForURL((url) => url.pathname === "/short-videos" && !url.searchParams.has("source"), { timeout: 5000 });
    const restoredFeed = await waitFor(
      () => page.evaluate(() => ({
        cardCount: document.querySelectorAll(".short-video-grid .short-video-card").length,
        scrollY: window.scrollY,
        focusedCollectionId: document.activeElement?.dataset.collectionId || ""
      })),
      (value) => value.focusedCollectionId === "svc_fixture_1",
      5000
    );
    assert.equal(restoredFeed.cardCount, feedBeforeCollection.cardCount, "collection back must restore the captured feed data/DOM window");
    assert.ok(Math.abs(restoredFeed.scrollY - feedBeforeCollection.scrollY) <= 2, "collection back must restore feed scroll");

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
    await returnCard.focus();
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
        focusVideoId: document.activeElement?.closest?.("[data-collection-video-id]")?.dataset.collectionVideoId || ""
      })),
      (value) => value.focusVideoId === "fixture-deep-55",
      5000
    );
    assert.equal(restoredCollection.count, 60, "collection video back must restore all cursor-appended rows");
    assert.ok(Math.abs(restoredCollection.scrollY - collectionScroll) <= 2, "collection video back must restore collection scroll");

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

async function authorWindow(page) {
  return page.evaluate((selector) => ({
    authors: document.querySelectorAll(selector).length,
    scrollY: window.scrollY,
    firstVisible: [...document.querySelectorAll(selector)].findIndex((card) => card.getBoundingClientRect().bottom > 0),
    href: window.location.href
  }), authorCardSelector);
}

async function authorIndexFingerprint(page) {
  return page.evaluate(() => {
    const home = document.querySelector(".short-video-home");
    return {
      authors: document.querySelectorAll(".short-video-author-index-card-main").length,
      href: window.location.href,
      scrollY: window.scrollY,
      focusedAuthorId: document.activeElement?.dataset.shortVideoAuthorId || "",
      focusedHeading: document.activeElement?.dataset.shortVideoAuthorIndexHeading || "",
      status: [...document.querySelectorAll(".short-video-home .short-video-status, .short-video-home .short-video-author-index-status")]
        .map((element) => `${element.className}:${element.textContent}`),
      dom: home?.innerHTML || ""
    };
  });
}

async function waitForAuthorFocus(page, authorId, message) {
  const attribute = authorId ? "shortVideoAuthorId" : "shortVideoAuthorIndexHeading";
  const expected = authorId || "1";
  const actual = await waitFor(
    () => page.evaluate((key) => document.activeElement?.dataset[key] || "", attribute),
    (value) => value === expected,
    5000
  );
  assert.equal(actual, expected, message);
}

async function loadMoreAuthorPages(page, pages) {
  const authorCards = page.locator(authorCardSelector);
  const initialCount = await authorCards.count();
  assert(initialCount > 0, "author pagination must start from a rendered author index page");
  for (let index = 0; index < pages; index += 1) {
    const expectedCount = initialCount * (index + 2);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await waitFor(() => authorCards.count(), (count) => count >= expectedCount, 30000);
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

function deferNextAuthorDetail(options = {}) {
  let requestedResolve;
  let releaseResolve;
  const deferred = {
    requested: new Promise((resolve) => { requestedResolve = resolve; }),
    release: () => releaseResolve()
  };
  delayedAuthorDetail = {
    reject: Boolean(options.reject),
    requested: () => requestedResolve(),
    response: new Promise((resolve) => { releaseResolve = resolve; })
  };
  return deferred;
}

function deferNextNovelRequest(options = {}) {
  let requestedResolve;
  let releaseResolve;
  const response = new Promise((resolve) => { releaseResolve = resolve; });
  const deferred = {
    requested: new Promise((resolve) => { requestedResolve = resolve; }),
    release: () => releaseResolve()
  };
  delayedNovelRequests.push({
    reject: Boolean(options.reject),
    requested: () => requestedResolve(),
    response
  });
  return deferred;
}

function deferNovelCollection() {
  let requestedResolve;
  let releaseResolve;
  delayedNovelCollection = {
    requested: new Promise((resolve) => { requestedResolve = resolve; }),
    release: () => releaseResolve(),
    response: new Promise((resolve) => { releaseResolve = resolve; })
  };
  delayedNovelCollection.requestedResolve = requestedResolve;
  return delayedNovelCollection;
}

function fixtureNovels(url, options = {}) {
  const query = String(url.searchParams.get("q") || "").trim();
  const category = String(url.searchParams.get("category") || "").trim();
  const author = String(options.author || url.searchParams.get("author") || "测试作者").trim();
  const title = query || category || author || "测试小说";
  const book = {
    id: `fixture-novel-${encodeURIComponent(title)}`,
    author,
    category: category || "科幻",
    chapterCount: 3,
    charCount: 12000,
    latestChapterTitle: "第三章 测试章节",
    relativePath: `${title}.txt`,
    sizeBytes: 12000,
    summary: "浏览器行为验证小说",
    title,
    updatedAt: "2026-01-01T00:00:00.000Z"
  };
  return {
    author: options.authorMode ? { name: author, bookCount: 1, chapterCount: 3, charCount: 12000, sizeBytes: 12000 } : null,
    books: [book],
    facets: [{ name: "科幻", count: 1 }],
    limit: Number(url.searchParams.get("limit") || 48),
    offset: Number(url.searchParams.get("offset") || 0),
    summary: { categories: [{ name: "科幻", count: 1 }], totals: { authors: 1, books: 1, bytes: 12000, chapters: 3 } },
    total: 1
  };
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
  if (url.pathname === "/api/novels") {
    const delayed = delayedNovelRequests.shift();
    if (delayed) {
      delayed.requested();
      await delayed.response;
      if (delayed.reject) throw new Error("fixture stale novel request failed");
    }
    if (url.searchParams.get("q") === "当前失败") throw new Error("fixture current novel request failed");
    return fixtureNovels(url);
  }
  if (url.pathname === "/api/novels/summary") {
    fixtureNovelSummaryRequests += 1;
    return fixtureNovels(url).summary;
  }
  if (url.pathname === "/api/novels/collection") {
    fixtureNovelCollectionRequests += 1;
    if (delayedNovelCollection) {
      const delayed = delayedNovelCollection;
      delayedNovelCollection = null;
      delayed.requestedResolve();
      await delayed.response;
    }
    return {
      adapters: [],
      credentials: {},
      runtime: {},
      summary: {},
      tasks: [{ id: "fixture-active-collection", status: "succeeded", bookId: "fixture-novel" }]
    };
  }
  const novelDetail = /^\/api\/novels\/([^/]+)$/.exec(url.pathname);
  if (novelDetail) {
    const title = decodeURIComponent(novelDetail[1]).replace(/^fixture-novel-/, "") || "测试小说";
    return { book: fixtureNovels(new URL(`/api/novels?q=${encodeURIComponent(title)}`, url)).books[0], chapterTotal: 3 };
  }
  const novelAuthor = /^\/api\/novels\/authors\/([^/]+)$/.exec(url.pathname);
  if (novelAuthor) {
    const author = decodeURIComponent(novelAuthor[1]);
    return fixtureNovels(url, { author, authorMode: true });
  }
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
    if (url.searchParams.get("author") && delayedAuthorDetail) {
      const delayed = delayedAuthorDetail;
      delayedAuthorDetail = null;
      delayed.requested();
      await delayed.response;
      if (delayed.reject) throw new Error("fixture delayed author detail rejection");
    }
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
