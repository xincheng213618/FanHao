import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson } from "../src/platform/server/responses.js";
import { createStaticFileServer } from "../src/platform/server/static-files.js";

const entry = "/fanhao/ltx";
const ltx = "/api/fanhao/ltx";
const clm = "/api/fanhao/clm";
const query = "https://clm50.top/search?word=Zml4dHVyZQ&sort=time&p=34";
const earlierCapture = { query: "Previous Fixture 4K", fetchedAt: "2026-12-08T00:00:00Z",
  pagesFetched: 3, reportedTotal: 17, seedCount: 16, complete: false };
const completedCapture = { query: "fixture", input: "https://clm50.top/search?word=Zml4dHVyZQ&sort=time&p=1",
  fetchedAt: "2026-12-09T00:00:00Z",
  pagesFetched: 34, reportedTotal: 3, seedCount: 3, complete: true };
const firstMagnet = "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&dn=FIX-202+R90s";
const firstMagnetName = "FIX-202 [4K] 馆藏采样.mkv";
const firstDetail = "https://clm50.top/information/releasefixture";
const fixtureActor = "Fixture Performer";
const fixturePersonId = "person-501";
const fixtureWorkId = "work-701";
const fixtureClmWorkId = "work-702";
const fixtureCover = "/media/image/fixture-poster";
const secondMagnet = "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&dn=FIX-202+RUNBKK";
const hdMagnet = "magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc";
const singleMagnet = "magnet:?xt=urn:btih:dddddddddddddddddddddddddddddddddddddddd&dn=FIX-201+%E6%A0%B7%E7%89%87.mkv";
const localCopy = { source: "library", size: 4 * 1024 ** 3, width: 1920, height: 1080 };
const requests = [];
const captures = [];
const errors = [];
let job = null;
let archiveStored = false;
let resolutionItems = [];
let ratingItems = [];
let popularityItems = [];
let navigationItems = [];
let changedMediaCopies = [];
let libraryCheckComplete = true;

function item(code, links, copies = []) {
  return { code, title: `Fixture ${code}`, actors: [], links, local: { library: copies.length, downloads: 0, marked: 0, copies } };
}

const ltxItem = {
  ...item("FIX-201", [{ type: "magnet", url: singleMagnet }], [localCopy]),
  actors: [fixtureActor], libraryWorkId: fixtureWorkId, detailUrl: "https://javdb.com/v/fixture", coverUrl: fixtureCover
};
const unmatchedLtxItem = { ...item("FIX-203", [], [localCopy]), actors: ["Other Performer"], coverUrl: fixtureCover };
const clmItem = item("FIX-202", [
  { type: "magnet", url: firstMagnet, title: firstMagnetName, originalCode: "FIX-202V", detailUrl: firstDetail, size: 18 * 1024 ** 3,
    releaseTag: "R90s", createdAt: "2026-12-09", is4k: true },
  { type: "magnet", url: secondMagnet, size: 20 * 1024 ** 3, is4k: true },
  { type: "magnet", url: hdMagnet, size: 8 * 1024 ** 3, is4k: false }
], [localCopy]);
clmItem.libraryWorkId = fixtureClmWorkId;
clmItem.originalTitle = "FIX-202 R90s 4K fixture filename";
const storedResolutionItem = item("RES-901", [{ type: "magnet", url: firstMagnet, is4k: true }], [localCopy]);
const changedResolutionItem = item("RES-902", [{ type: "magnet", url: secondMagnet, is4k: true }], [localCopy]);
const stored4kItem = item("RES-903", [{ type: "magnet", url: firstMagnet, is4k: true }], [
  { ...localCopy, width: 3840, height: 2160 }
]);
const unratedItem = item("RATE-001", [{ type: "magnet", url: firstMagnet, is4k: true, heat: 50000 }]);
const lowerRatedItem = {
  ...item("RATE-002", [{ type: "magnet", url: secondMagnet, is4k: true, heat: 2000 }]),
  score: 3.42, rawScore: 3.42, votes: 100
};
const higherRatedItem = {
  ...item("RATE-003", [{ type: "magnet", url: firstMagnet, is4k: true, heat: 100000 }]),
  score: 4.87, rawScore: 3, votes: 110
};
const moreVotesItem = {
  ...item("RATE-004", [{ type: "magnet", url: secondMagnet, is4k: true, heat: 1 }]),
  score: 3.42, rawScore: 3.42, votes: 200
};

const staticFiles = createStaticFileServer({
  publicDir: fileURLToPath(new URL("../public/", import.meta.url)),
  mimeTypes: { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" },
  normalizeExt: (target) => path.extname(target).toLowerCase(),
  notFound: (response) => response.writeHead(404).end()
});

async function handleRequest(request, response) {
  const url = new URL(request.url, "http://fixture");
  const code = url.searchParams.get("code");
  requests.push({ path: url.pathname, method: request.method, refresh: url.searchParams.get("refresh"), view: url.searchParams.get("view"), code });
  if (url.pathname === ltx || url.pathname === clm) {
    const items = url.pathname === ltx ? [ltxItem, unmatchedLtxItem, ...popularityItems] : archiveStored
      ? [clmItem, ...resolutionItems, ...ratingItems, ...navigationItems] : [];
    const archive = items.length ? { totalStored: 3, totalStoredWorks: 1, pagesFetched: 34, complete: true } : { totalStored: 0 };
    return sendJson(response, 200, { items, actorPersonIds: { [fixtureActor]: fixturePersonId },
      libraryChecked: libraryCheckComplete, downloadsChecked: true, fetchedAt: "2026-12-09T00:00:00Z",
      ...(url.pathname === clm ? { clm: { ...archive, warnings: [] } } : {}) });
  }
  if (url.pathname === `${clm}/status`) return sendJson(response, 200, { job });
  if (url.pathname === `${clm}/history`) {
    const history = archiveStored ? [completedCapture, earlierCapture] : [earlierCapture];
    return sendJson(response, 200, { history });
  }
  if (url.pathname === `${clm}/capture` && request.method === "POST") {
    captures.push(await readJsonBody(request));
    job = { id: "fixture-1", query: captures[0].query, state: "running", progress: { phase: "search", current: 1, total: 34 } };
    return sendJson(response, 202, { job });
  }
  if (url.pathname === `${clm}/local-media` || url.pathname === `${ltx}/local-media`) {
    const copies = code === changedResolutionItem.code ? changedMediaCopies
      : [clmItem, ltxItem, unmatchedLtxItem, storedResolutionItem, stored4kItem].find((record) => record.code === code)?.local.copies ?? [];
    return sendJson(response, 200, { copies });
  }
  if (url.pathname === "/api/fanhao/search") return sendJson(response, 200, { works: [], total: 0 });
  if (url.pathname.startsWith("/api/")) return sendJson(response, 404, { error: "unexpected fixture API" });
  if ((url.pathname === "/fanhao" && ["personId", "q"].some((name) => url.searchParams.has(name)))
    || (url.pathname === "/player.html" && url.searchParams.has("workId"))) {
    response.writeHead(200, { "Content-Type": "text/html" });
    return response.end("<title>Fixture FanHao destination</title>");
  }
  if (url.pathname === fixtureCover) {
    response.writeHead(200, { "Content-Type": "image/svg+xml" });
    return response.end('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"/>');
  }
  return staticFiles.serveStatic(request, response, url.pathname);
}

const server = createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    errors.push(error.message);
    if (response.headersSent) response.destroy();
    else response.writeHead(500).end();
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  const executablePath = process.env.FANHAO_CHROME_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium", "/usr/bin/google-chrome"
  ].find(existsSync);
  assert.ok(executablePath, "Chrome or Chromium is required for the CLM browser fixture");
  browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await context.addInitScript(() => { delete URL.parse; });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const fanhaoHome = await fetch(`${origin}/fanhao`);
  assert.equal(fanhaoHome.status, 200);
  const homeSource = await fanhaoHome.text();
  const seedLink = /href="\/fanhao\/ltx\?source=clm"/;
  if (!seedLink.test(homeSource)) {
    assert.match(homeSource, /\/fanhao-app\.js\b/);
    const sidebar = await fetch(`${origin}/fanhao-app.js`);
    assert.equal(sidebar.status, 200);
    assert.match(await sidebar.text(), seedLink, "the FanHao sidebar must link to the in-app CLM source");
  }
  await context.route("**/*", (route) => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${origin}${entry}`);
  const ltxCard = page.locator("#grid .card").filter({ has: page.getByRole("heading", { name: ltxItem.title, exact: true }) });
  const unmatchedCard = page.locator("#grid .card").filter({ has: page.getByRole("heading", { name: unmatchedLtxItem.title, exact: true }) });
  await unmatchedCard.waitFor();
  assert.equal(await unmatchedCard.getByRole("link", { name: "查馆藏", exact: true }).getAttribute("href"), `/fanhao?q=${unmatchedLtxItem.code}`);
  assert.equal(await ltxCard.getByRole("link", { name: `查看 ${ltxItem.code} 的作品资料`, exact: true }).getAttribute("href"), ltxItem.detailUrl);
  const singleOpen = ltxCard.getByRole("link", { name: /^打开 磁力/ });
  assert.equal(await singleOpen.getAttribute("href"), singleMagnet, "preserve the magnet destination");

  popularityItems = [
    { ...item("POP-001", []), rawScore: 4, score: 5, votes: 100 },
    { ...item("POP-002", []), rawScore: 5, score: 3.7, votes: 80 },
    { ...item("POP-003", []), rawScore: 1, score: 4.7, votes: 100 },
    { ...item("POP-004", [], [localCopy]), libraryOnly: true, score: 3, votes: 100 },
    { ...item("POP-005", []), rawScore: 2, score: 2, votes: 0 },
    { ...item("POP-007", []), rawScore: 4.1, score: 4.1, votes: 0 },
    { ...item("POP-006", []), rawScore: 4.1, score: 4.1, votes: 0 }
  ];
  await page.goto(`${origin}${entry}?q=POP-`);
  const heat = page.locator("#sort").getByRole("button", { name: "热度", exact: true });
  const cards = page.locator("#grid .card .code");
  await cards.first().waitFor();
  await heat.click();
  await page.waitForURL((url) => url.searchParams.get("sort") === "popularity");
  assert.deepEqual(await cards.allTextContents(), ["POP-001", "POP-002", "POP-004", "POP-003", "POP-006", "POP-007", "POP-005"],
    "popularity sorts by raw rating times votes and resolves ties by votes, rating, then code");
  await heat.click();
  await page.waitForURL((url) => url.searchParams.get("order") === "asc");
  const ascendingPopularity = ["POP-006", "POP-007", "POP-005", "POP-003", "POP-004", "POP-001", "POP-002"];
  assert.deepEqual(await cards.allTextContents(), ascendingPopularity, "switching direction leaves popularity tie breaks stable");
  await page.reload();
  await cards.first().waitFor();
  assert.deepEqual(await cards.allTextContents(), ascendingPopularity, "the URL restores popularity sorting and filters");
  popularityItems = [];
  await page.goto(`${origin}${entry}`);

  await ltxCard.getByRole("button", { name: fixtureActor, exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get("actor") === fixtureActor);
  await unmatchedCard.waitFor({ state: "detached" });
  const actorReturnTo = new URL(page.url()).pathname + new URL(page.url()).search;
  const personLink = page.getByRole("link", { name: `查看馆藏人物 ${fixtureActor}`, exact: true });
  assert.equal(await personLink.getAttribute("href"), `/fanhao?personId=${fixturePersonId}`);
  await personLink.click();
  await page.waitForURL(`${origin}/fanhao?personId=${fixturePersonId}`);
  await page.goBack();
  await personLink.waitFor();

  const workLink = ltxCard.getByRole("link", { name: `查看 ${ltxItem.code} 的馆藏影片`, exact: true });
  for (const link of [workLink, ltxCard.locator(".fanhao-work-detail"), ltxCard.getByRole("link", { name: "馆藏详情", exact: true })]) {
    const workUrl = new URL(await link.getAttribute("href"), origin);
    assert.equal(workUrl.pathname, "/player.html");
    assert.equal(workUrl.searchParams.get("workId"), fixtureWorkId);
    assert.equal(workUrl.searchParams.get("returnTo"), actorReturnTo);
  }
  await workLink.click();
  await page.waitForURL((url) => url.pathname === "/player.html" && url.searchParams.get("workId") === fixtureWorkId);
  await page.goBack();
  await page.locator("#actorChip").click();
  await unmatchedCard.waitFor();
  await personLink.waitFor({ state: "hidden" });
  await unmatchedCard.getByRole("button", { name: "Other Performer", exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get("actor") === "Other Performer");
  assert.equal(await page.locator("#actorLibraryLink").isVisible(), false, "an unmapped actor must not offer a direct person link");
  await page.locator("#actorChip").click();
  assert.equal(await page.locator("#openClmCapture").isVisible(), false, "LTX keeps its own actions");
  assert.ok(!requests.some(({ path }) => path === `${clm}/history`), "LTX must not read CLM history");
  await page.locator("#catalogSourceSwitch").click();
  await page.waitForURL((url) => url.pathname === entry && url.searchParams.get("source") === "clm");
  await page.locator("#empty:visible").waitFor();
  assert.equal(await heat.count(), 1, "CLM has the same popularity control as LTX");
  assert.equal(await page.locator('[data-local-filter="video"]').getAttribute("data-mode"), "include");
  assert.equal(await page.locator('[data-local-filter="uhd"]').getAttribute("data-mode"), "exclude");
  assert.equal(captures.length, 0, "opening or switching the catalog must not capture");
  assert.ok(requests.some(({ path, method }) => path === clm && method === "GET"), "CLM must load its own catalog");

  const openCapture = page.locator("header #openClmCapture");
  const captureDialog = page.locator("#clm-capture-dialog");
  const history = page.locator("#clm-capture-history");
  await openCapture.waitFor();
  await openCapture.click();
  await captureDialog.waitFor();
  const input = page.locator("#clm-capture-query");
  await input.fill("");
  await history.getByRole("button", { name: earlierCapture.query, exact: true }).click();
  assert.equal(await input.inputValue(), earlierCapture.query, "a saved query is available to reuse");
  assert.equal(captures.length, 0, "choosing a history entry does not capture");
  await input.fill(query);
  const submit = page.locator("#clm-capture-submit");
  const captureResponse = page.waitForResponse((response) => response.url() === `${origin}${clm}/capture`);
  await submit.click();
  assert.equal((await captureResponse).status(), 202);
  await page.locator("#clm-capture-submit:disabled").waitFor({ state: "attached" });
  assert.equal(await submit.isDisabled(), true, "capture should be unavailable while a job is running");
  assert.deepEqual(captures.map((capture) => capture.query), [query]);

  const resumedStatus = page.waitForResponse((response) => response.url() === `${origin}${clm}/status`);
  await page.reload();
  await openCapture.click();
  await resumedStatus;
  await page.locator("#clm-capture-submit:disabled").waitFor({ state: "attached" });
  assert.equal(captures.length, 1, "reload must resume observation without starting another capture");
  await captureDialog.getByRole("button", { name: "关闭磁力抓取" }).click();
  await captureDialog.waitFor({ state: "hidden" });
  job = { ...job, state: "succeeded", progress: { phase: "search", current: 34, total: 34 }, message: "已抓完 34 页" };
  archiveStored = true;
  const card = page.locator("#grid .card").filter({ has: page.getByRole("button", { name: clmItem.code, exact: true }) });
  await card.waitFor();
  await openCapture.click();
  await history.getByRole("button", { name: completedCapture.query, exact: true }).waitFor();
  await history.getByRole("button", { name: earlierCapture.query, exact: true }).waitFor();
  await captureDialog.getByRole("button", { name: "关闭磁力抓取" }).click();
  await captureDialog.waitFor({ state: "hidden" });
  await card.getByRole("heading", { name: clmItem.title, exact: true }).waitFor();
  assert.equal(await page.evaluate(() => typeof URL.parse), "undefined", "the fixture must emulate older browsers");
  const clmWorkUrl = new URL(await card.locator(".fanhao-work-detail").getAttribute("href"), origin);
  assert.equal(clmWorkUrl.pathname, "/player.html");
  assert.equal(clmWorkUrl.searchParams.get("workId"), fixtureClmWorkId);
  assert.equal(clmWorkUrl.searchParams.get("returnTo"), entry + new URL(page.url()).search);
  assert.equal(await card.getByRole("link", { name: "查看磁力猫来源", exact: true }).getAttribute("href"), firstDetail);
  const afterCapture = requests.filter(({ path }) => path === clm).at(-1);
  assert.equal(afterCapture.view, "index", "capture reloads the archive without discarding unrelated file checks");
  assert.equal(afterCapture.refresh, null);
  await card.getByText(/1920×1080/).waitFor();
  const primaryOpen = card.getByRole("link", { name: /^打开 磁力/ });
  assert.equal(await primaryOpen.getAttribute("href"), firstMagnet);
  await card.getByRole("button", { name: `查看 ${clmItem.code} 的 2 条资源链接` }).click();
  const links = page.locator("#resourceLinksList .copy-btn");
  assert.deepEqual(await links.evaluateAll((elements) => elements.map((element) => element.getAttribute("href"))), [firstMagnet, secondMagnet]);

  await page.goto(`${origin}${entry}?source=clm&q=FIX202V`);
  await card.waitFor();
  assert.equal(await page.locator("#grid .card").count(), 1, "a compact variant code finds its base work without creating another card");
  const search = page.locator("#search");
  await search.fill(clmItem.code);
  await page.waitForURL((url) => url.searchParams.get("q") === clmItem.code);
  assert.equal(new URL(page.url()).searchParams.get("source"), "clm");
  await page.locator("#clmQualitySwitch").click();
  await page.waitForURL((url) => url.searchParams.get("quality") === "all" && url.searchParams.get("source") === "clm");
  await card.getByRole("button", { name: `查看 ${clmItem.code} 的 3 条资源链接` }).click();
  assert.deepEqual(await links.evaluateAll((elements) => elements.map((element) => element.getAttribute("href"))),
    [firstMagnet, secondMagnet, hdMagnet]);
  clmItem.links[0].detailUrl = "not a URL";
  clmItem.title = "";
  job = null;
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await openCapture.click();
  await input.fill("");
  await history.getByRole("button", { name: completedCapture.query, exact: true }).click();
  assert.equal(await input.inputValue(), completedCapture.input,
    "the just-completed search stays reusable with its original sort after losing the active job and browser storage");
  assert.equal(captures.length, 1, "reusing a completed query still requires explicit submission");
  await captureDialog.getByRole("button", { name: "关闭磁力抓取" }).click();
  await card.waitFor();
  await card.getByRole("heading", { name: clmItem.originalTitle, exact: true }).waitFor();
  assert.equal(await card.getByRole("link", { name: "查看磁力猫来源", exact: true }).count(), 0);

  resolutionItems = [storedResolutionItem, changedResolutionItem, stored4kItem];
  const resolutionUrl = `${origin}${entry}?source=clm&q=RES`;
  const mediaRequestsSince = (index) => requests.slice(index).filter(({ path }) => path === `${clm}/local-media`).map(({ code }) => code);
  let requestStart = requests.length;
  await page.goto(resolutionUrl);
  await cards.nth(1).waitFor();
  assert.deepEqual(mediaRequestsSince(requestStart), [], "unchanged copies must come from the catalog snapshot");

  const replacement = { ...localCopy, size: localCopy.size + 1024, width: 1280, height: 720 };
  changedResolutionItem.local.copies = [{ ...replacement, width: null, height: null }];
  changedMediaCopies = [replacement];
  const changedMediaUrl = (url) => url.pathname === `${clm}/local-media` && url.searchParams.get("code") === changedResolutionItem.code;
  const releaseProbe = Promise.withResolvers();
  await page.route(changedMediaUrl, async (route) => {
    await releaseProbe.promise;
    await route.continue();
  });
  requestStart = requests.length;
  try {
    const probe = page.waitForRequest((request) => changedMediaUrl(new URL(request.url())));
    await Promise.all([page.reload(), probe]);
    await cards.first().waitFor();
  } finally {
    releaseProbe.resolve();
  }
  await page.locator("#grid").getByText(/1280×720/).waitFor();
  assert.deepEqual(mediaRequestsSince(requestStart), [changedResolutionItem.code], "only the replacement needs a resolution request");

  ratingItems = [unratedItem, lowerRatedItem, higherRatedItem, moreVotesItem];
  await page.goto(`${origin}${entry}?source=clm&q=RATE&local=all`);
  const scoreSort = page.locator("#sort").getByRole("button", { name: "评分", exact: true });
  const displayedTitles = page.locator("#grid .card h3");
  await displayedTitles.filter({ hasText: higherRatedItem.title }).waitFor();
  assert.deepEqual(await displayedTitles.allTextContents(), [higherRatedItem.title, moreVotesItem.title, lowerRatedItem.title, unratedItem.title],
    "score descending displays rated works in score order with vote-count ties, followed by unrated works");
  await scoreSort.click();
  await page.waitForURL((url) => url.searchParams.get("order") === "asc");
  assert.deepEqual(await displayedTitles.allTextContents(), [moreVotesItem.title, lowerRatedItem.title, higherRatedItem.title, unratedItem.title],
    "score ascending preserves vote-count ties and still leaves unrated works at the end");
  await scoreSort.click();
  await page.waitForURL((url) => url.searchParams.get("order") !== "asc");
  await search.fill(unratedItem.code);
  assert.equal(await scoreSort.isDisabled(), true, "score sorting is disabled when the current results have no scores");
  const codeSort = page.locator("#sort").getByRole("button", { name: "番号", exact: true });
  assert.equal(await codeSort.getAttribute("aria-pressed"), "true");
  await search.fill("RATE");
  assert.equal(await scoreSort.getAttribute("aria-pressed"), "true", "the score preference survives a filter with no scores");

  await heat.click();
  await page.waitForURL((url) => url.searchParams.get("sort") === "popularity"
    && url.searchParams.get("source") === "clm" && url.searchParams.get("local") === "all"
    && url.searchParams.get("q") === "RATE");
  const descendingClmPopularity = [moreVotesItem.title, lowerRatedItem.title, higherRatedItem.title, unratedItem.title];
  assert.deepEqual(await displayedTitles.allTextContents(), descendingClmPopularity,
    "CLM popularity uses raw work rating times votes even when the displayed score and magnet heat rank differently");

  const navigationItem = (code, overrides = {}) => ({
    ...item(code, [{ type: "magnet", url: firstMagnet, is4k: true }]),
    title: `Navigation fixture ${code}`, coverUrl: fixtureCover, ...overrides
  });
  const javdbDetail = "https://javdb.com/v/javdbfixture";
  const remoteDetailItem = navigationItem("NAV-901", { detailUrl: javdbDetail, libraryWorkId: "work-without-video" });
  const remoteSearchItem = navigationItem("NAV-902");
  const javbusOnlyItem = navigationItem("NAV-903", { detailUrl: "https://javbus.com/NAV-903" });
  const enrichedDetailItem = navigationItem("NAV-904", {
    detailUrl: "https://javbus.com/NAV-904", javdbDetailUrl: "https://javdb.com/v/enrichedfixture"
  });
  const unresolvedItem = navigationItem("磁力未知", { unresolved: true });
  navigationItems = [remoteDetailItem, remoteSearchItem, javbusOnlyItem, enrichedDetailItem, unresolvedItem];
  await page.goto(`${origin}${entry}?source=clm&local=all&q=Navigation+fixture`);
  const navigationCard = (record) => page.locator("#grid .card").filter({
    has: page.getByRole("heading", { name: record.title, exact: true })
  });
  for (const record of [remoteDetailItem, remoteSearchItem, javbusOnlyItem, enrichedDetailItem]) {
    const targetCard = navigationCard(record);
    await targetCard.waitFor();
    const expectedDetail = record === remoteDetailItem ? javdbDetail : record.javdbDetailUrl;
    for (const link of [targetCard.locator(".cover a.cover-btn"), targetCard.locator("h3 a"), targetCard.locator(".sub a.feedback")]) {
      const destination = new URL(await link.getAttribute("href"), origin);
      if (expectedDetail) assert.equal(destination.href, expectedDetail);
      else {
        assert.equal(destination.origin + destination.pathname, "https://javdb.com/search");
        assert.equal(destination.searchParams.get("q"), record.code);
        assert.equal(destination.searchParams.get("f"), "all");
      }
      assert.equal(await link.getAttribute("target"), "_blank");
      assert.match(await link.getAttribute("rel"), /\bnoopener\b/);
    }
    assert.equal(await targetCard.getByRole("button", { name: `查看 ${record.code} 的完整封面`, exact: true }).count(), 1);
    assert.equal(await targetCard.getByRole("link", { name: /^打开 磁力/ }).getAttribute("href"), firstMagnet);
  }
  const unknownCard = navigationCard(unresolvedItem);
  await unknownCard.waitFor();
  assert.equal(await unknownCard.locator(".cover a, h3 a, .sub a.feedback").count(), 0, "an unresolved seed does not invent a work search");
  assert.equal(await unknownCard.locator(".cover button.cover-btn").count(), 1, "its cover preview stays available");

  libraryCheckComplete = false;
  await page.reload();
  const uncertainCard = navigationCard(remoteDetailItem);
  await uncertainCard.getByText("本地状态不完整", { exact: true }).waitFor();
  const uncertainTarget = new URL(await uncertainCard.locator("h3 a").getAttribute("href"), origin);
  assert.equal(uncertainTarget.pathname, "/player.html");
  assert.equal(uncertainTarget.searchParams.get("workId"), remoteDetailItem.libraryWorkId,
    "an incomplete check keeps the confirmed native route available");

  const localVideo = page.locator('[data-local-filter="video"]');
  const localUhd = page.locator('[data-local-filter="uhd"]');
  await localVideo.click();
  await page.goto(`${origin}${entry}`);
  await page.locator('[data-local-filter="video"][data-mode="neutral"]').waitFor();
  await page.goto(`${origin}${entry}?source=clm&quality=all`);
  await page.locator('[data-local-filter="video"][data-mode="neutral"]').waitFor();
  await page.goto(`${origin}${entry}?source=clm`);
  await page.locator('[data-local-filter="video"][data-mode="include"]').waitFor();
  assert.equal(await localUhd.getAttribute("data-mode"), "neutral", "the 4K candidates view restores its own local filter");

  const views = page.locator("#filterViews");
  const saveView = async (name) => {
    await page.locator("#openFilterViews").click();
    await views.getByLabel("视图名称").fill(name);
    await views.getByRole("button", { name: "保存当前筛选" }).click();
    await views.getByRole("button", { name: "关闭筛选视图" }).click();
  };
  const applyView = async (name) => {
    await page.locator("#openFilterViews").click();
    await views.getByRole("button", { name, exact: true }).click();
  };
  await page.goto(`${origin}${entry}?local=all`);
  await saveView("LTX 默认");
  await localVideo.click();
  await page.goto(`${origin}${entry}?source=clm&quality=all&q=${clmItem.code}`);
  await saveView("全部种子查询");
  await page.locator("#openFilterViews").click();
  await views.getByRole("button", { name: "重置当前筛选" }).click();
  assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), { source: "clm", quality: "all" });
  await page.goto(`${origin}${entry}?source=clm&local=non4k`);
  await saveView("4K 默认");
  await applyView("全部种子查询");
  await card.getByRole("button", { name: `查看 ${clmItem.code} 的 3 条资源链接` }).waitFor();
  assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), { source: "clm", quality: "all", q: clmItem.code });
  assert.equal(await localVideo.getAttribute("data-mode"), "neutral");
  await applyView("4K 默认");
  await card.getByRole("button", { name: `查看 ${clmItem.code} 的 2 条资源链接` }).waitFor();
  assert.equal(await localUhd.getAttribute("data-mode"), "exclude", "an empty saved view must override a newer local preference");
  await applyView("LTX 默认");
  await ltxCard.waitFor();
  assert.equal(new URL(page.url()).searchParams.has("source"), false);
  assert.equal(await localVideo.getAttribute("data-mode"), "neutral");

  assert.equal(captures.length, 1, "local filtering must not capture");
  for (const endpoint of [ltx, clm]) {
    const staged = await browser.newPage();
    staged.setDefaultTimeout(8000);
    staged.on("pageerror", (error) => errors.push(error.message));
    const gate = Promise.withResolvers();
    const version = "b".repeat(64);
    const indexed = { ...clmItem, coverUrl: "/media/work/1/cover" };
    const stale = { ...storedResolutionItem, coverUrl: "" };
    const calls = [];
    let rejectDetails = false, verifiedCatalog = false;
    await staged.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === indexed.coverUrl) return route.fulfill({ contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"/>' });
      if (url.pathname === endpoint + "/local-media") calls.push("probe");
      if (url.pathname !== endpoint) return route.continue();
      const view = url.searchParams.get("view");
      calls.push(url.searchParams.get("refresh") === "1" ? "full" : view);
      if (verifiedCatalog && !url.searchParams.has("refresh")) return route.fulfill({ json: {
        items: [indexed], snapshotVersion: version, libraryChecked: true, downloadsChecked: true,
        availability: { checkedFiles: 0, reusedFiles: 2 }
      } });
      if (view === "index") return route.fulfill({ json: {
        items: [indexed, stale], snapshotVersion: version, localPending: true, libraryChecked: false, downloadsChecked: false
      } });
      if (view === "details") {
        await gate.promise;
        if (rejectDetails && endpoint === clm) return route.fulfill({ status: 503 });
        return route.fulfill({ json: { snapshotVersion: rejectDetails ? "c".repeat(64) : version, libraryChecked: true, downloadsChecked: true, details: [
          { code: indexed.code, local: indexed.local, coverUrl: fixtureCover },
          { code: stale.code, local: null, coverUrl: "" }
        ] } });
      }
      if (url.searchParams.get("refresh") === "1") return route.fulfill({ json: {
        items: [indexed], snapshotVersion: version, libraryChecked: true, downloadsChecked: true,
        availability: { checkedFiles: 2, reusedFiles: 0 }
      } });
      return route.fulfill({ status: 500 });
    });
    try {
      await staged.goto(`${origin}${entry}${endpoint === clm ? "?source=clm" : "?local=present"}`);
      await staged.waitForFunction(() => document.querySelectorAll("#grid .card").length === 2
        && document.querySelector("#results").textContent.includes("正在核对")
        && document.querySelector("#grid .cover img")?.naturalWidth > 0);
      assert.deepEqual(calls, ["index", "details"], "no probes can race the deferred file checks");
      await staged.locator("#search").fill("FIX");
      await staged.locator("#grid .fanhao-link-count").click();
      const dialog = staged.locator("#resourceLinksDialog");
      await dialog.waitFor();
      if (endpoint === clm) await dialog.locator("input[type=checkbox]").first().check();
      gate.resolve();
      await staged.waitForFunction(() => !document.querySelector("#results").textContent.includes("正在核对")
        && document.querySelector("#grid .cover img")?.getAttribute("src") === "/media/image/fixture-poster");
      assert.equal(await staged.locator("#search").inputValue(), "FIX");
      assert.ok(await dialog.isVisible(), "background updates must not close resource selection");
      if (endpoint === clm) assert.equal(await dialog.locator("input:checked").count(), 1);
      await staged.keyboard.press("Escape");
      await staged.locator("#search").fill("");
      assert.equal(await staged.locator("#grid .card").count(), 1, "a missing copy leaves the local-only view");
      rejectDetails = true;
      await staged.reload();
      await staged.waitForFunction(() => document.querySelector("#results").textContent.includes("本地核对未完成"));
      assert.equal(await staged.locator("#grid .card").count(), 2, "a failed or mismatched response must preserve the index");
      await staged.locator("#reload").click();
      await staged.waitForFunction(() => document.querySelectorAll("#grid .card").length === 1
        && !document.querySelector("#results").textContent.includes("核对未完成"));
      if (endpoint === clm) {
        assert.match(await staged.locator("#results").getAttribute("title"), /核对 2 个文件/);
        assert.match(await staged.locator("#reload").getAttribute("title"), /全量核对/);
        verifiedCatalog = true;
        const start = calls.length;
        await staged.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
        await staged.waitForFunction(() => document.querySelector("#results").title.includes("核对 0 个文件"));
        assert.deepEqual(calls.slice(start), ["index"], "returning to a verified seed catalog skips the details pass");
        await staged.locator("#batchLinks").click();
        await staged.waitForFunction(() => !document.querySelector("#batchMode").disabled);
        assert.deepEqual(calls.slice(start), ["index", null], "batch preview waits for current matches without forcing a scan");
        assert.equal(calls.filter(call => call === "full").length, 1, "only manual reload requests a full scan");
      }
    } finally {
      gate.resolve();
      await staged.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log("FanHao LTX and CLM popularity, library links, JavDB card fallback, CLM capture history, resolution reload, score sorting, and magnet link names passed");
} finally {
  await browser?.close();
  await staticFiles.stop();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
