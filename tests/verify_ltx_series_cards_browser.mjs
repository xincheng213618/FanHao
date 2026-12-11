import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createCodePrefixService } from "../src/modules/fanhao/server/catalog/code-prefix-service.js";
import { routeCatalogApi } from "../src/modules/fanhao/server/catalog/routes.js";
import { createWorkClassificationService } from "../src/modules/fanhao/server/works/work-classification-service.js";
import { createWorkFilterService } from "../src/modules/fanhao/server/works/work-filter-service.js";
import { sendJson } from "../src/platform/server/responses.js";
import { createStaticFileServer } from "../src/platform/server/static-files.js";

const entry = "/fanhao/ltx";
const cover = "/media/core-image/42?v=fixture";
const copy = { source: "library", size: 1024, width: 1920, height: 1080 };

function fixtureWork(code, actor, fields = {}) {
  return {
    code, title: code, actors: [actor],
    links: [{ type: "magnet", url: "magnet:?xt=fixture", is4k: true }],
    local: { library: 1, downloads: 0, marked: 0, copies: [copy] },
    ...fields
  };
}

const sone = fixtureWork("sone-001", "测试人物甲");
const secondSone = fixtureWork("SONE–002", "测试人物乙", { coverUrl: cover });
const snos = fixtureWork("SNOS-003", "测试人物乙");
const nearPrefix = fixtureWork("SONEA-001", "测试人物乙");
const unresolved = fixtureWork("SNOS-999", "测试人物乙", { unresolved: true });
const ltxItems = [sone, secondSone, snos, nearPrefix];
const clmItems = [sone, secondSone, snos, unresolved];

// The series is known to both source catalogs but has no entry in the main library.
const filters = createWorkFilterService();
const codePrefixService = createCodePrefixService({
  getLibrary: () => ({ worksById: new Map() }), getStamp: () => "fixture",
  getCoreDb: () => ({ prepare: () => ({ all: () => [] }) }),
  fastMissingCodeSearch: () => [], dedupeWorksForDisplay: (works) => works,
  workClassificationService: createWorkClassificationService({}),
  filterWorkList: filters.filter, workFacets: filters.facets, sortWorkList: (works) => works,
  clampInteger: (value, fallback) => Number(value ?? fallback),
  pagedWorksPayload: (works, url, extra) => ({ ...extra, works, total: works.length })
});

const staticFiles = createStaticFileServer({
  publicDir: fileURLToPath(new URL("../public/", import.meta.url)),
  mimeTypes: { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" },
  normalizeExt: (target) => path.extname(target).toLowerCase(),
  notFound: (response) => response.writeHead(404).end()
});

const errors = [];
const requests = [];
async function handleRequest(request, response) {
  const url = new URL(request.url, "http://fixture");
  requests.push({ method: request.method, pathname: url.pathname });
  if (url.pathname === "/api/fanhao/ltx" || url.pathname === "/api/fanhao/clm") {
    const clm = url.pathname.endsWith("/clm");
    return sendJson(response, 200, {
      items: clm ? clmItems : ltxItems,
      libraryChecked: true, downloadsChecked: true, fetchedAt: "2026-12-09T00:00:00Z",
      ...(clm ? { clm: { totalStored: 4, totalStoredWorks: 3, warnings: [] } } : {})
    });
  }
  if (url.pathname === "/api/fanhao/clm/status") return sendJson(response, 200, { job: null });
  if (url.pathname.endsWith("/local-media")) return sendJson(response, 200, { copies: [copy] });
  if (url.pathname === "/api/fanhao/search") return sendJson(response, 200, { works: [], total: 0 });
  if (url.pathname === "/media/core-image/42") {
    response.writeHead(200, { "Content-Type": "image/svg+xml" });
    return response.end('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"/>');
  }
  if (url.pathname.startsWith("/api/")) {
    response.setHeader("X-FanHao-Account-Owner", "guest");
    response.setHeader("X-FanHao-Library-Admin", "1");
    if (url.pathname === "/api/library") return sendJson(response, 200, { people: [], works: [], totals: {}, user: {}, access: { mode: "local" } });
    if (await routeCatalogApi(request, response, url, {
      codePrefixService, sendJson, notFound: (res) => sendJson(res, 404, { error: "Unknown series" })
    })) return;
    return sendJson(response, 200, {});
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
  assert.ok(executablePath, "Chrome or Chromium is required for the series cards browser fixture");
  browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await context.route("**/*", (route) => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${origin}${entry}`);
  const actorList = page.locator("#actors");
  await actorList.getByRole("button", { name: /测试人物甲/ }).click();
  const cards = page.locator("#grid .card");
  await page.waitForFunction(() => document.querySelectorAll("#grid .card").length === 1);
  assert.match(await cards.first().textContent(), /sone-001/i);

  const seriesTab = page.getByRole("tab", { name: "番号系列", exact: true });
  const peopleTab = page.getByRole("tab", { name: "人物", exact: true });
  const seriesList = page.locator("#seriesList");
  const soneLink = seriesList.locator('a[href="/fanhao/codes?prefix=SONE"]');
  const snosLink = seriesList.locator('a[href="/fanhao/codes?prefix=SNOS"]');
  await peopleTab.focus();
  await peopleTab.press("ArrowRight");
  assert.equal(await seriesTab.getAttribute("aria-selected"), "true");
  assert.equal(await seriesTab.evaluate((tab) => tab === document.activeElement), true);
  await soneLink.waitFor();
  assert.equal((await soneLink.locator("i").textContent()).trim(), "2");
  assert.equal(await soneLink.locator("img").getAttribute("src"), cover);
  await page.waitForFunction(() => document.querySelector('#seriesList a[data-prefix="SONE"] img')?.naturalWidth === 3);
  await snosLink.waitFor();
  assert.equal((await snosLink.locator("i").textContent()).trim(), "1");
  await page.getByRole("searchbox", { name: "筛选番号系列" }).fill("snos");
  await soneLink.waitFor({ state: "hidden" });
  await snosLink.waitFor();
  await peopleTab.click();
  await actorList.getByRole("button", { name: /测试人物甲/ }).waitFor();
  assert.equal(await actorList.getByRole("button", { name: /测试人物甲/ }).getAttribute("aria-pressed"), "true");

  await page.setViewportSize({ width: 430, height: 900 });
  await page.goto(`${origin}${entry}?source=clm`);
  await page.locator("#openActors").click();
  await seriesTab.click();
  await soneLink.waitFor();
  assert.equal((await soneLink.locator("i").textContent()).trim(), "2");
  assert.equal((await snosLink.locator("i").textContent()).trim(), "1", "unresolved seed records must not inflate the series count");
  assert.equal(await seriesList.locator('a[href="/fanhao/codes?prefix=SONEA"]').count(), 0);
  await soneLink.click();
  await page.waitForURL(`${origin}/fanhao/codes?prefix=SONE`);
  assert.equal(new URL(page.url()).search, "?prefix=SONE");
  await page.getByRole("button", { name: "更新远端资料", exact: true }).waitFor();
  assert.match(await page.locator("#personProfile").textContent(), /本地作品 0 部 · 未下载 0 部/);
  assert.equal((await fetch(`${origin}/api/code-prefixes/SONE`)).status, 404, "legacy callers keep the missing-prefix response");
  assert.equal((await fetch(`${origin}/api/code-prefixes/123?allowEmpty=1`)).status, 404, "invalid prefixes never get an empty series");
  assert.equal(requests.some(({ method }) => method === "POST"), false);
  assert.deepEqual(errors, []);
  console.log("Shared LTX and CLM sidebar series cards, actor selection, search, covers and full-prefix navigation passed");
} finally {
  await browser?.close();
  await staticFiles.stop();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
