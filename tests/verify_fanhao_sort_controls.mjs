import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual shell/statistics/pagination; private HTTP and synthetic works only.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), publicRoot = path.join(root, "public");
const listPaths = new Set(["/api/favorites", "/api/history", "/api/works", "/api/search", "/api/people/sort-person"]);
export async function runSortControls({ casePattern = "" } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
  assert(executablePath, "private Chromium required");
  const faults = [], person = { id: "sort-person", name: "Synthetic sort person", workCount: 96 };
  let runtime, checks = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), current = runtime;
    try {
      assert.equal(req.method, "GET", "sorting must not issue writes");
      if (url.pathname.startsWith("/api/")) res.setHeader("X-FanHao-Account-Owner", "guest");
      if (url.pathname === "/api/library") { json(res, { people: [person], works: [], totals: {}, user: {}, access: { mode: "local" } }); return; }
      if (listPaths.has(url.pathname)) {
        const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit") || 48);
        current.reads.push({ path: url.pathname, offset, sort: url.searchParams.get("sort"),
          query: url.searchParams.get("q"), filter: url.searchParams.get("filter") });
        if (url.pathname === "/api/search" && url.searchParams.get("q") === "class:all") {
          const descending = url.searchParams.get("sort").endsWith("Desc");
          const works = Array.from({ length: Math.min(limit, 96 - offset) }, (_, index) => {
            const number = descending ? 96 - offset - index : offset + index + 1;
            return { id: `order-${number}`, title: `Unrelated title ${number * 37 % 96}`, videoCount: 1, playableCount: 1,
              videoSize: number * 1024, infoSummary: { code: `CODE-${number}`, durationMinutes: number } };
          });
          json(res, { works, total: 96, offset, limit, people: [], supportsFilterExclusion: true });
          return;
        }
        const works = Array.from({ length: Math.min(limit, 96 - offset) }, (_, index) => ({ id: `work-${offset + index}`, title: `Synthetic work ${offset + index}`, favorite: true, videoCount: 1, playableCount: 1 }));
        if (url.pathname === "/api/search" && url.searchParams.get("q") === "visibility" && !offset) {
          Object.assign(works[0], { missingLocal: true, videoCount: 0, playableCount: 0 });
          Object.assign(works[1], { missingLocal: true, compilation: true, videoCount: 0, playableCount: 0 });
        }
        json(res, { person, works, people: [], total: 96, offset, limit, folders: [] }); return;
      }
      if (url.pathname.startsWith("/api/")) { json(res, {}); return; }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const filename = path.resolve(publicRoot, `.${decodeURIComponent(url.pathname)}`);
      assert(filename.startsWith(`${publicRoot}${path.sep}`));
      const target = fs.statSync(filename, { throwIfNoEntry: false })?.isFile() ? filename : path.join(publicRoot, "index.html");
      send(res, await fs.promises.readFile(target), target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "text/html; charset=utf-8");
    } catch (error) { faults.push(error.message); json(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`, browser = await chromium.launch({ executablePath, headless: true });
  const run = async (name, task) => { if (casePattern && !name.includes(casePattern)) return; await task(); checks++; console.log(`PASS ${name}`); };
  try {
    for (const sort of ["sizeAsc", "durationAsc", "codeAsc", "codeDesc"]) {
      await run(`classification keeps ${sort} order across server pages`, async () => {
        const page = await open(`/fanhao?classification=all&sort=${sort}`);
        try {
          assert.equal(await page.locator("#sortSelect").inputValue(), sort);
          for (let attempt = 0; attempt < 60 && !runtime.reads.some(read => read.offset > 0); attempt++) {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await frames(page);
          }
          const cards = page.locator(".work-card");
          await cards.nth(95).waitFor({ timeout: 4000 });
          const ordered = await cards.evaluateAll(nodes => nodes.map(node => node.dataset.workId));
          assert.deepEqual(runtime.reads.filter(read => read.path === "/api/search").map(read => [read.query, read.sort, read.offset]),
            [["class:all", sort, 0], ["class:all", sort, 48]]);
          assert.deepEqual(ordered, Array.from({ length: 96 }, (_, i) => `order-${sort === "codeDesc" ? 96 - i : i + 1}`),
            "classification results must not revert to title order when another page is appended");
        } finally { await page.close(); }
      });
    }
    await run("person sort direction changes the request", async () => {
      const page = await open("/fanhao?personId=sort-person");
      try {
        const options = page.locator(".person-sort-option");
        const heat = options.first();
        const rating = options.nth(1);
        assert.equal(await heat.getAttribute("aria-pressed"), "true", "heat is the first shortcut and the default sort");
        assert.equal(runtime.reads.at(-1).sort, "popularityDesc");
      for (const mode of ["ratingDesc", "ratingAsc"]) {
          const response = page.waitForResponse(value => {
            const url = new URL(value.url());
            return url.pathname === "/api/people/sort-person" && url.searchParams.get("sort") === mode;
          });
        await rating.click();
          await (await response).finished();
          await page.locator(".work-card").first().waitFor();
          assert.equal(await rating.getAttribute("aria-pressed"), "true");
        }
        const switchedToHeat = page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.pathname === "/api/people/sort-person" && url.searchParams.get("sort") === "popularityDesc";
        });
        await heat.click();
        await (await switchedToHeat).finished();
        assert.equal(await heat.getAttribute("aria-pressed"), "true");
      } finally { await page.close(); }
    });
    await run("main FanHao remembers the last search and sort while honoring an explicit view", async () => {
      const page = await open("/fanhao?q=needle&filter=playable");
      const sort = page.locator("#sortSelect");
      const search = page.locator("#workSearch");
      const bySearch = query => runtime.reads.findLast(read => read.path === "/api/search" && read.query === query && read.offset === 0);
      const responseFor = (query, requestedSort) => page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === "/api/search" && url.searchParams.get("q") === query
          && url.searchParams.get("sort") === requestedSort;
      });
      try {
        assert.equal(await sort.inputValue(), "popularityDesc", "a new main catalog defaults to heat");
        assert.equal(bySearch("needle")?.sort, "popularityDesc");
        const updated = responseFor("needle", "updated");
        await sort.selectOption("updated");
        await (await updated).finished();
        await page.waitForURL(url => url.searchParams.get("sort") === "updated");

        const restored = responseFor("needle", "updated");
        await page.goto(`${base}/fanhao`);
        await (await restored).finished();
        await page.locator(".work-card").first().waitFor();
        assert.equal(await search.inputValue(), "needle");
        assert.equal(await sort.inputValue(), "updated");
        assert.equal(bySearch("needle")?.filter, "playable", "a bare catalog entry reuses the previous filter");

        const personSort = page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.pathname === "/api/people/sort-person" && url.searchParams.get("sort") === "updated";
        });
        await page.goto(`${base}/fanhao?personId=sort-person`);
        await (await personSort).finished();
        await page.locator(".work-card").first().waitFor();
        assert.equal(await sort.inputValue(), "updated", "a direct person link keeps the remembered sort");

        const explicit = responseFor("direct", "title");
        await page.goto(`${base}/fanhao?q=direct&sort=title&filter=favorite`);
        await (await explicit).finished();
        await page.locator(".work-card").first().waitFor();
        assert.equal(await search.inputValue(), "direct");
        assert.equal(await sort.inputValue(), "title");
        assert.equal(bySearch("direct")?.filter, "favorite", "an explicit search URL wins over remembered filters");

        const cleanSearch = responseFor("fresh", "popularityDesc");
        await page.goto(`${base}/fanhao?q=fresh`);
        await (await cleanSearch).finished();
        await page.locator(".work-card").first().waitFor();
        assert.equal(bySearch("fresh")?.filter, "all", "an explicit search with only a query starts with the default filters and sort");
      } finally { await page.close(); }
    });
    assert(checks > 0); assert.deepEqual(faults, []); console.log(`Sort controls passed (${checks} actual-shell scenarios).`); return { checks };
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  async function open(route) {
    runtime = { reads: [], pending: null };
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } }); page.on("pageerror", error => faults.push(error.message));
    await page.addInitScript(() => { Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } }); });
    await page.goto(`${base}${route}`); await page.locator("#sortSelect").waitFor(); await page.locator(".work-card").first().waitFor(); return page;
  }
  async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
}
function send(res, body, type, status = 200) { if (!res.destroyed) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } }
function json(res, body, status = 200) { send(res, JSON.stringify(body), "application/json", status); }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = process.argv.find(value => value.startsWith("--case="));
  await runSortControls({ casePattern: option?.slice(7) || "" });
}
