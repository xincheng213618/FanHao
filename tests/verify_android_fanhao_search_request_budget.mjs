import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Real Android app, input, navigation and search module. Request bodies and
// media metadata are synthetic; the browser and API fixture use private loopback.
const root = fileURLToPath(new URL("../", import.meta.url));
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert(executablePath, "installed private Chromium required");
const moduleName = url => url.pathname.split("/modules/fanhao/")[1];
const legacy = new Map([
  "search-page.js", "work-views.js", "features/works/search-data-service.js", "features/works/search-result-toolbar.js"
].map(name => {
  const path = `android-client/www/modules/fanhao/${name}`;
  return [name, execFileSync("git", ["show", `f110040d02b1eb579461248da9960e97370fa4d2:${path}`], { cwd: root, encoding: "utf8" })];
}));
const server = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
const serverExit = once(server, "exit");
const prefixes = ["S", "SY", "SYN", "SYN-0"];
const payloadSize = 120;
const latencyQueries = new Set([prefixes.at(-1), "SETTLED", "EXPANDED"]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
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
  for (const previous of process.argv.includes("--baseline-only") ? [true] : [true, false]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    page.setDefaultTimeout(10000);
    const requests = [], faults = [];
    let failRecovery = false;
    page.on("pageerror", error => faults.push(error.message));
    await page.route(url => url.origin !== origin, route => route.abort());
    const servedLegacy = new Set();
    if (previous) await page.route(url => url.origin === origin && legacy.has(moduleName(url)), route => {
      const name = moduleName(new URL(route.request().url()));
      servedLegacy.add(name);
      return route.fulfill({ contentType: "text/javascript", body: legacy.get(name) });
    });
    await page.route(url => url.origin === origin && url.pathname === "/api/fanhao/search", async route => {
      const url = new URL(route.request().url());
      const q = url.searchParams.get("q"), category = url.searchParams.get("category");
      const limit = Number(url.searchParams.get("limit")), offset = Number(url.searchParams.get("offset"));
      const total = q === "DIRECT" ? 1 : payloadSize;
      const works = Array.from({ length: Math.min(limit, total - offset) }, (_, index) => ({
        id: q === "DIRECT" ? "fixture-fanhao-work-1" : `fixture-${q}-${offset + index}`,
        // The western page ties on popularity. Keep the newer records ahead of alphabetically earlier titles.
        title: `Synthetic result ${q} ${q === "WESTERN" ? total - offset - index : offset + index + 1}`,
        category, personName: "Fixture person",
        modifiedAt: new Date(Date.UTC(2026, 9, 1) - offset - index).toISOString(), videoCount: 0, playableCount: 0,
        cachedCover: { coverUrl: "/fixture/poster/work-one.svg" }
      }));
      const data = { q, category, total, limit, offset, count: works.length, works, people: [], facets: { all: total }, traitFacets: {} };
      const json = JSON.stringify(data);
      requests.push({ q, limit, category, filter: url.searchParams.get("filter"), sort: url.searchParams.get("sort"),
        excludeWestern: url.searchParams.get("excludeWestern"), offset: url.searchParams.get("offset"), rows: works.length, bytes: Buffer.byteLength(json) });
      if (failRecovery && q === "RECOVERY" && limit > 6) {
        return route.fulfill({ status: 503, json: { error: "搜索暂不可用测试" } });
      }
      if (limit > 6 && latencyQueries.has(q)) await delay(150);
      return route.fulfill({ contentType: "application/json", body: json });
    });
    try {
      const run = await page.request.post(`${origin}/fixture/new-run?scenario=fanhao-search`);
      assert(run.ok(), await run.text());
      await page.goto(new URL((await run.json()).url, origin).href);
      const input = page.locator(".fanhao-search-page-field input");
      const cards = page.locator(".fanhao-search-results .work-card");
      const suggestion = page.locator(".fanhao-search-suggestion.work").first();
      const reads = query => requests.filter(({ q, limit }) => q === query && limit > 6).map(({ limit, offset }) => [limit, offset]);
      const expectCards = async (query, count) => {
        await page.waitForFunction(size => document.querySelectorAll(".fanhao-search-results .work-card").length === size, count);
        assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.workDetailId)),
          Array.from({ length: count }, (_, index) => `fixture-${query}-${index}`), "pages stay in server order without missing or repeated cards");
      };
      await cards.first().waitFor();
      if (previous) assert.deepEqual(servedLegacy, new Set(legacy.keys()));
      const waitSuggestion = async query => {
        await input.fill(query);
        await page.waitForFunction(q => document.querySelector(".fanhao-search-suggestion.work strong")?.textContent.includes(`result ${q} 1`), query);
      };
      const submit = async query => {
        const start = performance.now();
        await input.press("Enter");
        await page.waitForFunction(q => document.querySelector(".fanhao-search-results .work-card-title")?.textContent.includes(`result ${q} 1`), query);
        return Math.round(performance.now() - start);
      };
      const waitWarm = async query => {
        const response = page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.pathname === "/api/fanhao/search" && url.searchParams.get("q") === query && Number(url.searchParams.get("limit")) > 6;
        });
        await waitSuggestion(query);
        await (await response).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      };
      for (const query of prefixes) await waitSuggestion(query);
      const last = prefixes.at(-1);
      await delay(180);
      const typing = requests.filter(entry => prefixes.includes(entry.q));
      assert.deepEqual(typing.filter(entry => entry.limit === 6).map(entry => entry.q), prefixes);
      assert.deepEqual(typing.filter(entry => entry.limit > 6).map(entry => entry.q), previous ? prefixes : []);
      const briefSubmitMs = await submit(last);
      const committed = requests.filter(entry => prefixes.includes(entry.q));
      assert.equal(committed.filter(entry => entry.q === last && entry.limit === 48).length, 1, "commit uses one full current-query result request");
      assert.deepEqual(committed.filter(entry => entry.q !== last && entry.limit > 6).map(entry => entry.q), previous ? prefixes.slice(0, -1) : []);

      await waitWarm("SETTLED");
      const settledSubmitMs = await submit("SETTLED");
      assert.deepEqual(requests.filter(entry => entry.q === "SETTLED" && entry.limit > 6).map(entry => entry.limit), [48]);

      await page.locator(".fanhao-search-results .load-more button").click();
      await expectCards("SETTLED", 96);
      assert.deepEqual(reads("SETTLED"), previous ? [[48, "0"], [96, "0"]] : [[48, "0"], [48, "48"]]);
      await waitWarm("EXPANDED");
      const expandedSubmitMs = await submit("EXPANDED");
      assert.deepEqual(requests.filter(entry => entry.q === "EXPANDED" && entry.limit > 6).map(entry => entry.limit).sort((a, b) => a - b), previous ? [48, 96] : [48]);

      if (!previous) {
        const results = page.locator(".fanhao-search-results");
        const retry = results.getByRole("button", { name: "重试搜索", exact: true });
        failRecovery = true;
        await input.fill("RECOVERY");
        await input.press("Enter");
        await results.getByText("搜索暂不可用测试", { exact: true }).waitFor();
        assert.equal(await retry.count(), 1, "a failed applied search has a visible retry action");
        await results.getByRole("alert").getByText("搜索暂不可用测试", { exact: true }).waitFor();
        assert.equal(await page.locator("#viewMeta").textContent(), "搜索未完成");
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
        await results.getByRole("status").getByText(/当前显示的是本地缓存搜索结果/).waitFor();
        await page.waitForFunction(() => document.querySelectorAll(".fanhao-search-results .work-card").length === 48);
        await retry.waitFor();
        assert.match(await page.locator("#viewMeta").textContent(), /缓存/);
        failRecovery = false;
        const cacheRecovered = page.waitForResponse(response => new URL(response.url()).searchParams.get("q") === "RECOVERY" && response.ok());
        await retry.click();
        await (await cacheRecovered).finished();
        await cards.first().getByText("Synthetic result RECOVERY 1", { exact: true }).waitFor();
        await retry.waitFor({ state: "hidden" });

        const firstCard = await cards.first().elementHandle();
        const retryPage = results.getByRole("button", { name: "加载失败，点此重试", exact: true });
        failRecovery = true;
        await results.locator(".load-more button").click();
        await retryPage.waitFor();
        assert.equal(await retry.count(), 0, "continuation failure offers a page retry instead of replacing the search");
        await expectCards("RECOVERY", 48);
        assert(await firstCard.evaluate(node => node.isConnected), "the first page remains mounted on continuation failure");
        failRecovery = false;
        await retryPage.click();
        await expectCards("RECOVERY", 96);
        assert.deepEqual(reads("RECOVERY"), [[48, "0"], [48, "0"], [48, "0"], [48, "0"], [48, "48"], [48, "48"]],
          "recovery retries only the failed page");
        await results.locator(".load-more button").click();
        await expectCards("RECOVERY", payloadSize);
        assert.deepEqual(reads("RECOVERY").slice(4), [[48, "48"], [48, "48"], [48, "96"]]);
        assert.equal(await results.locator(".load-more").count(), 0);
        assert(await firstCard.evaluate(node => node.isConnected), "successful appends preserve mounted cards");
        await firstCard.dispose();
        assert.equal(new URL(page.url()).hash, searchHash);
      }

      await waitSuggestion("DIRECT");
      await suggestion.click();
      await page.waitForURL(url => url.hash.includes("workId=fixture-fanhao-work-1"));
      await page.locator(".work-detail-hero").waitFor();
      assert.deepEqual(requests.filter(entry => entry.q === "DIRECT").map(entry => entry.limit).sort((a, b) => a - b), previous ? [6, 48] : [6]);
      if (!previous) {
        const westernUrl = new URL(page.url());
        westernUrl.hash = "#search?query=WESTERN&category=western";
        await page.goto(westernUrl.href);
        await cards.first().getByText(`Synthetic result WESTERN ${payloadSize}`, { exact: true }).waitFor();
        await page.locator(".fanhao-search-results .load-more button").click();
        await expectCards("WESTERN", 96);
        assert.deepEqual(reads("WESTERN"), [[48, "0"], [48, "48"]]);
        await waitWarm("WESTERN-NEXT");
        await submit("WESTERN-NEXT");
        assert.deepEqual(reads("WESTERN-NEXT"), [[48, "0"]]);
      }
      for (const entry of requests) {
        const western = entry.q.startsWith("WESTERN");
        assert.equal(entry.category, previous ? "censored" : western ? "western" : "all");
        assert.equal(entry.excludeWestern, previous || western ? null : "1");
        assert.equal(entry.filter, "all");
        assert.equal(entry.sort, previous ? "updated" : "popularityDesc");
        if (previous || entry.limit === 6 || !["SETTLED", "RECOVERY", "WESTERN"].includes(entry.q)) assert.equal(entry.offset, "0");
      }
      assert.deepEqual(faults, []);
      const summarize = list => ({ requests: list.length, rows: list.reduce((sum, entry) => sum + entry.rows, 0), jsonBytes: list.reduce((sum, entry) => sum + entry.bytes, 0) });
      console.log(JSON.stringify({ mode: previous ? "previous" : "current", beforeSubmit: summarize(typing), throughSubmit: summarize(committed),
        expandedListSubmit: summarize(requests.filter(entry => entry.q === "EXPANDED")), directSuggestion: summarize(requests.filter(entry => entry.q === "DIRECT")),
        submitToFirstResultMs: { brief: briefSubmitMs, settled: settledSubmitMs, expandedAndSettled: expandedSubmitMs } }));
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  server.kill();
  await serverExit;
}
