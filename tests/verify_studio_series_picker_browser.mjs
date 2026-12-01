import assert from "node:assert/strict";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../public", import.meta.url));
const series = Array.from({ length: 149 }, (_, index) => ({
  id: index + 1, name: `样本系列 ${149 - index}`, localWorkCount: 200 - index,
  primaryPrefix: `SER-${index + 1}`, prefixes: [{ prefix: `ALT-${index + 1}` }]
}));
const maker = {
  id: "fixture-studio", name: "合成片商", localWorkCount: 19_000,
  series: [...series, { id: 150, name: "仅资料系列", localWorkCount: 0 }]
};
let studioDetail = maker;
const indexedMakers = [maker, ...Array.from({ length: 499 }, (_, index) => ({
  id: `maker-${index + 1}`, name: `Maker ${index + 1}`, localWorkCount: 200 - index % 41
})).sort((a, b) => b.localWorkCount - a.localWorkCount || (a.name < b.name ? -1 : 1))];
const reads = [];
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://fixture");
  if (url.pathname.startsWith("/api/")) {
    reads.push({ method: request.method, url });
    let payload = {};
    if (url.pathname === "/api/library") payload = { people: [], works: [], totals: {}, user: {}, access: { mode: "local" } };
    if (url.pathname === "/api/studios") {
      const query = url.searchParams.get("q")?.toLowerCase();
      let makers = query ? indexedMakers.filter((studio) => studio.name.toLowerCase().includes(query)) : indexedMakers;
      if (query === "make") makers = makers.map((studio) => studio.id === "maker-2"
        ? { ...studio, name: "Maker 2 revised", localWorkCount: 350 } : studio);
      payload = { makers, total: makers.length };
    }
    if (url.pathname === "/api/studios/fixture-studio") {
      const id = url.searchParams.get("seriesId");
      payload = {
        studio: studioDetail, selectedSeriesId: id, total: 1, facets: { all: 1, localOnly: 1 },
        works: [{ id: `work-${id}`, title: `合成作品 ${id}`, videoCount: 1 }]
      };
    }
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return response.end(JSON.stringify(payload));
  }
  const target = path.resolve(root, `.${url.pathname}`);
  if (!target.startsWith(`${root}${path.sep}`)) return response.writeHead(404).end();
  const file = statSync(target, { throwIfNoEntry: false })?.isFile() ? target : path.join(root, "index.html");
  const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
  response.writeHead(200, { "Content-Type": `${type[path.extname(file)] || "application/octet-stream"}; charset=utf-8` });
  createReadStream(file).pipe(response);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  const executablePath = process.env.FANHAO_CHROME_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium", "/usr/bin/google-chrome"
  ].find(existsSync);
  assert.ok(executablePath, "Chrome or Chromium is required for the studio series picker fixture");
  browser = await chromium.launch({ executablePath });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 390, height: 840 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
  });
  const detailReads = () => reads.filter(({ url }) => url.pathname === "/api/studios/fixture-studio");
  await page.goto(`${origin}/fanhao/studios`);
  const studioCards = page.locator(".studio-card");
  const studioSearch = page.getByRole("searchbox", { name: "搜索片商", exact: true });
  const studioSort = page.getByRole("combobox", { name: "片商排序" });
  await studioCards.nth(499).waitFor();
  assert.equal(await studioCards.first().getAttribute("data-studio-id"), maker.id);
  const sortMeasurement = await studioSort.evaluate((select) => {
    const compare = String.prototype.localeCompare;
    let calls = 0;
    String.prototype.localeCompare = function (...args) {
      if (args[1] === "zh-Hans") calls += 1;
      return compare.apply(this, args);
    };
    try {
      select.value = "name";
      const started = performance.now();
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return { calls, elapsedMs: +(performance.now() - started).toFixed(2) };
    } finally { String.prototype.localeCompare = compare; }
  });
  assert.equal(sortMeasurement.calls, 0, "sorting the full studio index must reuse locale comparison options");
  const sortedMakerIds = await page.locator('.studio-card[data-studio-id^="maker-"]').evaluateAll((nodes) =>
    nodes.slice(0, 12).map((node) => node.dataset.studioId));
  assert.deepEqual(sortedMakerIds, Array.from({ length: 12 }, (_, index) => `maker-${index + 1}`),
    "name sorting must retain numeric ordering");

  const stableSearch = (url) => url.pathname === "/api/studios" && url.searchParams.get("q") === "maker";
  let releaseSearch;
  const searchReleased = new Promise((resolve) => { releaseSearch = resolve; });
  await page.route(stableSearch, async (route) => { await searchReleased; await route.continue(); });
  try {
    await studioSearch.fill("maker");
    await page.waitForFunction(() => document.querySelectorAll(".studio-card").length === 499);
    await page.evaluate(() => {
      const cards = [...document.querySelectorAll(".studio-card")];
      const create = document.createElement;
      let created = 0;
      document.createElement = function (...args) { created += 1; return create.apply(this, args); };
      window.finishStudioIndexMeasurement = () => {
        document.createElement = create;
        const current = document.querySelectorAll(".studio-card");
        return { created, retained: cards.filter((card, index) => card === current[index]).length };
      };
    });
    releaseSearch();
    await page.getByText("499 / 499 家片商", { exact: true }).waitFor();
    await studioCards.nth(498).waitFor();
    const confirmation = await page.evaluate(() => window.finishStudioIndexMeasurement());
    console.log("STUDIO_INDEX_RENDER_MEASUREMENT", JSON.stringify({ sort: sortMeasurement, confirmation }));
    assert.deepEqual(confirmation, { created: 0, retained: 499 }, "identical confirmed matches must keep the local preview cards");
    assert.equal(await studioSearch.evaluate((node) => node === document.activeElement), true);
  } finally { releaseSearch(); }

  await studioSearch.fill("make");
  await page.getByRole("button", { name: "Maker 2 revised，350 部本地作品", exact: true }).waitFor();
  await studioSearch.fill("");
  await studioSort.selectOption("count");
  await page.getByRole("button", { name: /合成片商/ }).click();
  const launch = page.getByRole("button", { name: /查找系列 · 149/ });
  const chips = page.locator(".studio-series-controls .studio-series-chip");
  await launch.waitFor();
  assert.equal(await chips.count(), 7, "long catalogs must retain a bounded group of quick choices");
  assert.equal(await chips.first().getAttribute("aria-pressed"), "true");
  assert.match(await chips.nth(1).textContent(), /样本系列 149/);
  const favoriteRead = page.waitForResponse((response) => new URL(response.url()).searchParams.get("filter") === "favorite");
  await page.locator('[data-work-filter="favorite"]').click();
  await favoriteRead;
  await page.locator('[data-work-filter="favorite"][aria-pressed="true"]').waitFor();
  const sortRead = page.waitForResponse((response) => new URL(response.url()).searchParams.get("sort") === "title");
  await page.getByRole("combobox", { name: "作品排序" }).selectOption("title");
  await sortRead;
  await launch.waitFor();
  const before = detailReads().at(-1).url;
  const beforeCount = detailReads().length;
  assert.equal(before.searchParams.get("filter"), "favorite");
  assert.equal(before.searchParams.get("sort"), "title");

  await launch.click();
  const dialog = page.getByRole("dialog", { name: "查找系列" });
  const input = dialog.getByRole("searchbox");
  assert.equal(await input.evaluate((node) => document.activeElement === node), true);
  await dialog.getByText("149 / 149 个系列").waitFor();
  const rows = dialog.getByRole("listitem");
  assert.equal(await rows.count(), 60);
  await dialog.getByRole("button", { name: "显示更多系列" }).click();
  assert.equal(await rows.count(), 120);
  await dialog.getByLabel("系列排序").selectOption("name");
  assert.equal(await rows.count(), 60);
  assert.match(await rows.first().textContent(), /样本系列 1SER-149/);
  await input.fill("仅资料系列");
  await dialog.getByText("没有匹配的系列。").waitFor();
  await input.fill("ＡＬＴ－１４９");
  await dialog.getByText("1 / 149 个系列").waitFor();
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().textContent(), /SER-149.*ALT-149/);
  assert.equal(detailReads().length, beforeCount, "search and sort must use the loaded series metadata");
  const bounds = await dialog.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await input.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await page.locator('.studio-series-chip[data-series-id="149"][aria-pressed="true"]').waitFor();
  assert.equal(await chips.count(), 8, "a series beyond the quick list remains visible when selected");
  assert.equal(await chips.last().evaluate((node) => document.activeElement === node), true);
  const after = detailReads().at(-1).url;
  assert.equal(after.searchParams.get("seriesId"), "149");
  assert.equal(after.searchParams.get("filter"), before.searchParams.get("filter"));
  assert.equal(after.searchParams.get("sort"), before.searchParams.get("sort"));

  await launch.click();
  await dialog.locator('button[aria-current="true"]').waitFor();
  assert.match(await dialog.locator('button[aria-current="true"]').textContent(), /SER-149/);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await chips.first().click();
  await page.locator('.studio-series-chip[data-series-id="all"][aria-pressed="true"]').waitFor();
  assert.equal(await chips.count(), 7);
  assert.equal(detailReads().length, beforeCount + 2);

  const largeSeries = Array.from({ length: 2400 }, (_, index) => {
    const ordinal = index < 120 ? index + 1 : 121 + (index - 120) * 613 % 2280;
    const prefix = index < 120 ? "STABLE" : ["SPL", "STP", "STAG", "STABBER"][(index - 120) % 4];
    return { id: index + 1, name: `样本系列 ${ordinal}`, localWorkCount: 5000 - index,
      primaryPrefix: `${prefix}-${index + 1}`, prefixes: [{ prefix: `ALT-${index + 1}` }] };
  });
  studioDetail = { ...maker, series: largeSeries };
  await page.goto(`${origin}/fanhao/studios`);
  await page.getByRole("button", { name: /合成片商/ }).click();
  const largeLaunch = page.getByRole("button", { name: /查找系列 · 2,400/ });
  await largeLaunch.click();
  const largeReads = detailReads().length;
  const { refinements, narrowSort } = await dialog.evaluate(node => {
    const search = node.querySelector("input"), list = node.querySelector("ul"), order = node.querySelector("select");
    const create = Document.prototype.createElement, sort = Array.prototype.sort;
    let created = 0, compares = 0;
    Document.prototype.createElement = function (...args) { created++; return create.apply(this, args); };
    Array.prototype.sort = function (compare) {
      if (!this[0]?.searchText) return sort.call(this, compare);
      return sort.call(this, (left, right) => { compares++; return compare(left, right); });
    };
    search.focus();
    const filter = value => {
      search.value = value;
      search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    };
    try {
      filter("stable-120");
      compares = 0;
      order.value = "name";
      order.dispatchEvent(new Event("change", { bubbles: true }));
      const narrowSort = { compares, rows: list.children.length };
      filter("");
      const firstPage = [...list.children];
      const measurements = [];
      for (const query of ["S", "ST", "STA", "STAB", "ＳＴＡＢＬＥ"]) {
        created = compares = 0;
        filter(query);
        measurements.push({ created, compares, retained: firstPage.filter((row, index) => row === list.children[index]).length,
          status: node.querySelector('[role="status"]').textContent, focused: document.activeElement === search });
      }
      return { refinements: measurements, narrowSort };
    } finally { Document.prototype.createElement = create; Array.prototype.sort = sort; }
  });
  assert.deepEqual(narrowSort, { compares: 0, rows: 1 }, "a first sort with one match must avoid ordering the entire catalog");
  assert.deepEqual(refinements.map(row => row.status), ["2,400", "1,830", "1,260", "690", "120"].map(count => `${count} / 2,400 个系列`));
  for (const refinement of refinements) {
    assert.equal(refinement.created, 0, "refining a series query must preserve its unchanged first page");
    assert.equal(refinement.retained, 60);
    assert.equal(refinement.compares, 0, "refinement must reuse the sort of the current catalog");
    assert.equal(refinement.focused, true);
  }
  await dialog.getByRole("button", { name: "显示更多系列" }).click();
  assert.equal(await rows.count(), 120);
  await input.fill("stable");
  assert.equal(await rows.count(), 60, "an input change must reset an expanded series page");
  await input.fill("stable-120");
  assert.equal(await rows.count(), 1);
  assert.equal(detailReads().length, largeReads);

  studioDetail = { ...studioDetail, series: largeSeries.map(item => item.id === 120
    ? { ...item, name: "重载后系列", primaryPrefix: "REFRESH-120" } : item) };
  await input.press("Enter");
  await page.locator('.studio-series-chip[data-series-id="120"][aria-pressed="true"]').waitFor();
  await largeLaunch.click();
  await input.fill("refresh-120");
  assert.match(await dialog.locator('button[aria-current="true"]').textContent(), /重载后系列.*REFRESH-120/);
  await input.fill("stable-120");
  await dialog.getByText("没有匹配的系列。", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "关闭系列选择器", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  assert.ok(reads.every(({ method }) => method === "GET"));
  assert.deepEqual(errors, []);
  console.log("Studio series picker browser verification passed.");
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
