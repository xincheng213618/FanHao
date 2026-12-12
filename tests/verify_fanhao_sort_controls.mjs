import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual shell/statistics/pagination; private HTTP and synthetic works only.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), publicRoot = path.join(root, "public");
const views = [
  ["favorites", "/fanhao/favorites", "/api/favorites"], ["history", "/fanhao/history", "/api/history"],
  ["vr", "/fanhao/vr", "/api/works"], ["search", "/fanhao?q=needle", "/api/search"],
  ["person", "/fanhao?personId=sort-person", "/api/people/sort-person"]
];
export async function runSortControls({ casePattern = "", sourceOverrides = {} } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
  assert(executablePath, "private Chromium required");
  const faults = [], held = new Set(), person = { id: "sort-person", name: "Synthetic sort person", workCount: 96 };
  let runtime, checks = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), current = runtime;
    try {
      assert.equal(req.method, "GET", "sorting must not issue writes");
      if (url.pathname.startsWith("/api/")) res.setHeader("X-FanHao-Account-Owner", "guest");
      if (url.pathname === "/api/library") { json(res, { people: [person], works: [], totals: {}, user: {}, access: { mode: "local" } }); return; }
      if (views.some(view => view[2] === url.pathname)) {
        const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit") || 48);
        current.reads.push({ path: url.pathname, offset, sort: url.searchParams.get("sort"),
          query: url.searchParams.get("q"), filter: url.searchParams.get("filter") });
        const pending = current.pending;
        if (pending && !pending.used && pending.offset === offset) {
          pending.used = true; pending.arrived(); await pending.wait;
          if (pending.error) { json(res, { error: pending.error }, 503); return; }
        }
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
      if (sourceOverrides[url.pathname] !== undefined) { send(res, sourceOverrides[url.pathname], "text/javascript"); return; }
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
    for (const [name, route, apiPath] of views) {
      await run(`${name} sort control stays native and connected through keyboard reload`, async () => {
        const page = await open(route);
        try {
          const sort = page.locator("#sortSelect");
          const choices = await sort.locator("option").evaluateAll(options => options.map(option => option.value));
          const selected = choices.indexOf(await sort.inputValue());
          const step = selected + 2 < choices.length ? 1 : -1;
          const arrow = step === 1 ? "ArrowDown" : "ArrowUp";
          const nextChoice = choices[selected + step * 2];
          assert(nextChoice, "the native sort selector needs two available choices");
          const pending = gate(0); runtime.pending = pending;
          await probe(page); await sort.focus(); await page.keyboard.press(arrow); await pending.requested;
          assert.equal(await page.evaluate(() => __sort.isConnected), true, "a pending same-list read must keep the native sort control connected");
          pending.release(); await page.waitForLoadState("networkidle"); await frames(page);
          await assertRetained(page);
          const reads = runtime.reads.length;
          const nextResponse = page.waitForResponse(response => { const url = new URL(response.url()); return url.pathname === apiPath && url.searchParams.get("sort") === nextChoice; });
          await page.keyboard.press(arrow); await (await nextResponse).finished(); await frames(page);
          assert.equal(runtime.reads.length, reads + 1, "the next native arrow must change sorting without requiring a second focus");
          assert.equal(runtime.reads.at(-1).path, apiPath); assert.equal(runtime.reads.at(-1).sort, nextChoice);
        } finally { runtime.pending?.release(); await page.close(); }
      });
      await run(`${name} sort control survives a background append`, async () => {
        const page = await open(route);
        try {
          const pending = gate(48); runtime.pending = pending;
          await scrollToPendingPage(page, pending);
          await probe(page); await page.locator("#sortSelect").focus();
          pending.release(); await page.locator('[data-work-id="work-95"]').waitFor(); await frames(page);
          await assertRetained(page);
          assert.equal(await page.locator(".work-card").count(), 96);
          assert.equal(await page.locator("#sortSelect").count(), 1);
          if (["favorites", "history", "vr"].includes(name)) assert.equal(await page.locator("#statsRow .stat strong").first().textContent(), "96", "statistics must still reflect the appended works");
          if (name === "favorites") assert.equal(await page.locator(".favorite-folder-controls").count(), 1);
          if (name === "history") assert.equal(await page.locator(".history-range-controls").count(), 1);
        } finally { runtime.pending?.release(); await page.close(); }
      });
    }
    await run("search display toggles preserve a pending query and its retry", async () => {
      const page = await open("/fanhao?q=needle&missing=1&compilations=0");
      const pending = gate(0); pending.error = "Synthetic search failure"; runtime.pending = pending;
      try {
        const input = page.locator("#workSearch");
        await input.fill("visibility"); await input.press("Enter"); await pending.requested;
        await page.locator("label:has(#missingLocalToggle)").click();
        assert.equal(await page.locator("#workGrid .work-card").count(), 0, "a pending query must not show previous results");
        assert.match(await page.locator("#workGrid").textContent(), /正在全库搜索/);
        pending.release();
        const retry = page.locator(".search-retry-button");
        await retry.waitFor();
        await input.fill("unsubmitted draft"); await input.evaluate(node => node.setSelectionRange(2, 6));
        await page.locator("label:has(#collectionToggle)").click();
        assert.equal(await retry.count(), 1, "a display preference must not replace search recovery with stale cards");
        assert.deepEqual(await input.evaluate(node => [node.value, node.selectionStart, node.selectionEnd]), ["unsubmitted draft", 2, 6]);
        const params = new URL(page.url()).searchParams;
        assert.deepEqual(["q", "missing", "compilations"].map(key => params.get(key)), ["visibility", "0", "1"]);
        await retry.click(); await page.locator('[data-work-id="work-2"]').waitFor();
        assert.equal(await page.locator('[data-work-id="work-0"]').count(), 0);
        assert.deepEqual(runtime.reads.map(read => [read.query, read.offset]), [["needle", 0], ["visibility", 0], ["visibility", 0]]);
      } finally { pending.release(); await page.close(); }
    });
    await run("search display toggles keep the visible count and the pending cursor", async () => {
      const page = await open("/fanhao?q=visibility&missing=1&compilations=0"), pending = gate(48);
      runtime.pending = pending;
      try {
        const displayed = page.locator("#statsRow .stat").filter({ hasText: "已显示" }).locator("strong");
        const missing = page.locator("label:has(#missingLocalToggle)");
        assert.equal(await displayed.textContent(), "47");
        await missing.click();
        assert.equal(await displayed.textContent(), "46", "the displayed count must reflect hidden works");
        assert.equal(await page.locator('.browse-filter-scopes [aria-pressed="true"]').getAttribute("data-work-filter"), "localOnly");
        await missing.click();
        await scrollToPendingPage(page, pending);
        await page.evaluate(() => window.scrollTo(0, 0)); await frames(page);
        await page.locator("label:has(#collectionToggle)").click();
        assert.equal(await displayed.textContent(), "48");
        pending.release(); await page.locator('[data-work-id="work-95"]').waitFor(); await frames(page);
        assert.equal(await page.locator("#workGrid .work-render-sentinel").count(), 0, "a stale first-page renderer must not append duplicate cards");
        const ids = await page.locator("#workGrid .work-card").evaluateAll(cards => cards.map(card => card.dataset.workId));
        assert.deepEqual([ids.length, new Set(ids).size, await displayed.textContent()], [96, 96, "96"]);
        assert.deepEqual(runtime.reads.map(read => read.offset), [0, 48], "display changes must not refetch or advance the raw cursor");
      } finally { pending.release(); await page.close(); }
    });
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
    await run("person sort icons change direction and preserve keyboard focus", async () => {
      const page = await open("/fanhao?personId=sort-person");
      try {
        const options = page.locator(".person-sort-option");
        const heat = options.first();
        const rating = options.nth(1);
        assert.equal(await options.count(), 6);
        assert.equal(await heat.getAttribute("aria-label"), "热度");
        assert.equal(await heat.getAttribute("aria-pressed"), "true", "heat is the first shortcut and the default sort");
        assert.equal(runtime.reads.at(-1).sort, "popularityDesc");
        assert.equal(await options.nth(2).getAttribute("aria-label"), "发行日期");
        await rating.focus();
        for (const [mode, direction] of [["ratingDesc", "降序"], ["ratingAsc", "升序"]]) {
          const response = page.waitForResponse(value => {
            const url = new URL(value.url());
            return url.pathname === "/api/people/sort-person" && url.searchParams.get("sort") === mode;
          });
          await page.keyboard.press("Enter");
          await (await response).finished();
          await page.locator(".work-card").first().waitFor();
          assert.equal(await rating.getAttribute("aria-label"), `评分，${direction}`);
          assert.equal(await rating.getAttribute("aria-pressed"), "true");
          assert.equal(await rating.evaluate(button => button === document.activeElement), true);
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
    await run("detached sort control cannot overwrite a new people index", async () => {
      const page = await open("/fanhao/favorites");
      try {
        const old = await page.locator("#sortSelect").elementHandle();
        await page.locator("#fanhaoNavigationButton").click(); await page.locator('[data-view="people"][data-people-scope="main"]').click();
        await page.locator(".person-index-card").waitFor();
        const before = await page.locator("#workGrid").textContent();
        await old.evaluate(select => { select.value = "title"; select.dispatchEvent(new Event("change", { bubbles: true })); }); await frames(page);
        assert.equal(await page.locator("#workGrid").textContent(), before, "a detached sort control must not replace a newly selected people index");
      } finally { await page.close(); }
    });
    assert(checks > 0); assert.deepEqual(faults, []); console.log(`Sort controls passed (${checks} actual-shell scenarios).`); return { checks };
  } finally { for (const pending of held) pending.release(); await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  async function scrollToPendingPage(page, pending) {
    for (let attempt = 0; attempt < 60 && !pending.used; attempt++) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(20);
    }
    assert(pending.used, "actual progressive scrolling must request the next server page");
    await pending.requested;
  }
  async function open(route) {
    runtime = { reads: [], pending: null };
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } }); page.on("pageerror", error => faults.push(error.message));
    await page.addInitScript(() => { Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } }); });
    await page.goto(`${base}${route}`); await page.locator("#sortSelect").waitFor(); await page.locator(".work-card").first().waitFor(); return page;
  }
  function gate(offset) { let arrived, release; const pending = { offset, requested: new Promise(resolve => { arrived = resolve; }), wait: new Promise(resolve => { release = resolve; }), arrived: () => arrived(), release: () => { held.delete(pending); release(); } }; held.add(pending); return pending; }
  async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
  async function probe(page) { await page.evaluate(() => { window.__sort = document.querySelector("#sortSelect"); window.__sortAncestors = [__sort.parentElement, __sort.parentElement.parentElement]; window.__sortOptions = [...__sort.options]; window.__sortBlurs = 0; __sort.addEventListener("blur", () => __sortBlurs++); }); }
  async function assertRetained(page) {
    assert.equal(await page.evaluate(() => __sort.isConnected && __sortAncestors.every(node => node.isConnected) && document.querySelector("#sortSelect") === __sort && [...__sort.options].every((option, index) => option === __sortOptions[index])), true, "same-list statistics updates must preserve the original sort control, ancestors and native options");
    assert.deepEqual(await page.evaluate(() => [document.activeElement === __sort, __sortBlurs]), [true, 0], "same-list statistics updates must preserve native sort focus without transient detach or blur");
  }
}
function send(res, body, type, status = 200) { if (!res.destroyed) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } }
function json(res, body, status = 200) { send(res, JSON.stringify(body), "application/json", status); }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = process.argv.find(value => value.startsWith("--case=")), negativeOnly = process.argv.includes("--negative-only");
  assert(!(option && negativeOnly));
  if (!negativeOnly) await runSortControls({ casePattern: option?.slice(7) || "" });
  if (!option) {
    const source = fs.readFileSync(path.join(publicRoot, "app.js"), "utf8").replaceAll("\r\n", "\n");
    for (const negative of [
      { name: "accepted search page", marker: "if (!Number.isSafeInteger(state.searchRawLoaded)) return;", replacement: "", pattern: "search display toggles preserve", failure: /a pending query must not show previous results/ },
      { name: "pending search continuation", marker: 'const row = els.workGrid.querySelector(":scope > .load-more-row");', replacement: "const row = null;", pattern: "search display toggles keep", failure: /a stale first-page renderer must not append duplicate cards/ },
      { name: "connected statistics ancestor", marker: "if (child !== controls && child !== search && !content.includes(child)) child.remove();", replacement: "if (child !== search && !content.includes(child)) child.remove();", pattern: "favorites sort control stays", failure: /same-list statistics updates must preserve the original sort control, ancestors and native options/ },
      { name: "no transient wrapper move", marker: "if (wrap.parentElement !== els.statsRow) els.statsRow.append(wrap);", replacement: "els.statsRow.append(wrap);", pattern: "favorites sort control stays", failure: /same-list statistics updates must preserve native sort focus without transient detach or blur/ },
      { name: "pending search sort owner", marker: 'if (enteringSearch || state.searchQuery !== normalizedQuery) els.statsRow.innerHTML = "";', replacement: 'els.statsRow.innerHTML = "";', pattern: "search sort control stays", failure: /a pending same-list read must keep the native sort control connected/ },
      { name: "detached sort ownership", marker: "if (event.target?.isConnected === false) return;", replacement: "", pattern: "detached sort control", failure: /a detached sort control must not replace a newly selected people index/ }
    ]) {
      assert.equal(source.split(negative.marker).length - 1, 1, `negative must alter only ${negative.name}`);
      await assert.rejects(() => runSortControls({ casePattern: negative.pattern, sourceOverrides: { "/app.js": source.replace(negative.marker, negative.replacement) } }), { name: "AssertionError", message: negative.failure });
      console.log(`PASS negative control detects missing ${negative.name}`);
    }
  }
}
