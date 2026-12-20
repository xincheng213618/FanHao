import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Real Android app, input, navigation and search module. Request bodies and
// media metadata are synthetic; the browser and API fixture use private loopback.
const root = fileURLToPath(new URL("../", import.meta.url));
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert(executablePath, "installed private Chromium required");
const server = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
const serverExit = once(server, "exit");
const payloadSize = 120;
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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  page.setDefaultTimeout(10000);
  const requests = [], faults = [];
  let failRecovery = false;
  page.on("pageerror", error => faults.push(error.message));
  await page.route(url => url.origin !== origin, route => route.abort());
  await page.route(url => url.origin === origin && url.pathname === "/api/fanhao/search", async route => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q"), category = url.searchParams.get("category");
    const limit = Number(url.searchParams.get("limit")), offset = Number(url.searchParams.get("offset"));
    const total = payloadSize;
    const works = Array.from({ length: Math.min(limit, total - offset) }, (_, index) => ({
      id: `fixture-${q}-${offset + index}`,
      title: `Synthetic result ${q} ${offset + index + 1}`,
      category, personName: "Fixture person",
      modifiedAt: new Date(Date.UTC(2026, 9, 1) - offset - index).toISOString(), videoCount: 0, playableCount: 0,
      cachedCover: { coverUrl: "/fixture/poster/work-one.svg" }
    }));
    const data = { q, category, total, limit, offset, count: works.length, works, people: [], facets: { all: total }, traitFacets: {} };
    const json = JSON.stringify(data);
    requests.push({ q, limit, category, filter: url.searchParams.get("filter"), sort: url.searchParams.get("sort"),
      excludeWestern: url.searchParams.get("excludeWestern"), offset: url.searchParams.get("offset") });
    if (failRecovery && q === "RECOVERY" && limit > 6) {
      return route.fulfill({ status: 503, json: { error: "搜索暂不可用测试" } });
    }
    return route.fulfill({ contentType: "application/json", body: json });
  });
  try {
    const run = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
    assert(run.ok(), await run.text());
    await page.goto(new URL((await run.json()).url, origin).href);
    const input = page.locator(".fanhao-search-page-field input");
    const cards = page.locator(".fanhao-search-results .work-card");
    const reads = query => requests.filter(({ q, limit }) => q === query && limit > 6).map(({ limit, offset }) => [limit, offset]);
    const expectCards = async (query, count) => {
      await page.waitForFunction(size => document.querySelectorAll(".fanhao-search-results .work-card").length === size, count);
      assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.workDetailId)),
        Array.from({ length: count }, (_, index) => `fixture-${query}-${index}`), "pages stay in server order without missing or repeated cards");
    };
    await cards.first().waitFor();
    const results = page.locator(".fanhao-search-results");
    const retry = results.getByRole("button", { name: "重试搜索", exact: true });
    failRecovery = true;
    await input.fill("RECOVERY");
    await input.press("Enter");
    await results.getByText("搜索暂不可用测试", { exact: true }).waitFor();
    assert.equal(await retry.count(), 1, "a failed applied search has a visible retry action");
    const searchHash = new URL(page.url()).hash;
    failRecovery = false;
    const recovered = page.waitForResponse(response => new URL(response.url()).searchParams.get("q") === "RECOVERY");
    await retry.click();
    const { pathname, search } = new URL((await recovered).url());
    await cards.first().getByText("Synthetic result RECOVERY 1", { exact: true }).waitFor();
    assert.deepEqual(reads("RECOVERY"), [[48, "0"], [48, "0"]]);
    assert.equal(new URL(page.url()).hash, searchHash);

    await page.waitForFunction(async (path) => {
      const { readCachedJson } = await import(new URL("./js/cache.js", location.href).href);
      return Boolean((await readCachedJson(location.origin, path))?.payload);
    }, pathname + search);
    failRecovery = true;
    await input.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll(".fanhao-search-results .work-card").length === 48);
    await retry.waitFor();
    failRecovery = false;
    const cacheRecovered = page.waitForResponse(response => new URL(response.url()).searchParams.get("q") === "RECOVERY" && response.ok());
    await retry.click();
    await (await cacheRecovered).finished();
    await cards.first().getByText("Synthetic result RECOVERY 1", { exact: true }).waitFor();
    await retry.waitFor({ state: "hidden" });

    const retryPage = results.getByRole("button", { name: "加载失败，点此重试", exact: true });
    failRecovery = true;
    await results.locator(".load-more button").click();
    await retryPage.waitFor();
    assert.equal(await retry.count(), 0, "continuation failure offers a page retry instead of replacing the search");
    await expectCards("RECOVERY", 48);
    failRecovery = false;
    await retryPage.click();
    await expectCards("RECOVERY", 96);
    assert.deepEqual(reads("RECOVERY"), [[48, "0"], [48, "0"], [48, "0"], [48, "0"], [48, "48"], [48, "48"]],
      "recovery retries only the failed page");
    await results.locator(".load-more button").click();
    await expectCards("RECOVERY", payloadSize);
    assert.deepEqual(reads("RECOVERY").slice(4), [[48, "48"], [48, "48"], [48, "96"]]);
    assert.equal(await results.locator(".load-more").count(), 0);
    assert.equal(new URL(page.url()).hash, searchHash);
    assert.deepEqual(faults, []);
  } finally { await page.close(); }
} finally {
  await browser?.close();
  server.kill();
  await serverExit;
}
