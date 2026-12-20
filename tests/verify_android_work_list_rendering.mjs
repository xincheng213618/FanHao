import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual Android index/app/adapter/factories, native DOM/IO/images and full CSS.
// Synthetic API and SVG responses stay on loopback.
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const www = path.join(project, "android-client", "www");
assert.ok(process.argv.slice(2).every(value => ["--work-title-sort-only", "--work-list-recovery-only"].includes(value)));
const titleSortOnly = process.argv.includes("--work-title-sort-only");
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
assert.ok(executablePath, "the private native browser fixture requires installed Chrome or Edge");
const failures = [], surfaces = [];
let browser, sequence = 0;
function work(index, overrides = {}) {
  const id = `work-${String(index).padStart(5, "0")}`;
  return { id, title: `合成作品 ${String(index).padStart(5, "0")}`, directoryName: `SYN-${index}`, personId: `person-${index % 20}`, personName: `合成人物 ${index % 20}`,
    relativePath: `Synthetic/${id}`, videoCount: 1, playableCount: index % 2 === 0 ? 1 : 0, imageCount: 2, infoCount: 1, videoSize: 1000000 + index,
    modifiedAt: new Date(Date.UTC(2026, 0, 1) - index * 1000).toISOString(), coverId: `cover-${index}`, favorite: index % 4 === 0,
    progress: index % 3 === 0 ? { position: 25, duration: 100, updatedAt: "2026-01-01", videoId: `video-${index}` } : null,
    infoSummary: { code: `SYN-${index}`, title: `完整合成标题 ${index}`, rating: 4.2, ratingCount: 100 + index, releaseDate: "2026-01-01", durationMinutes: 120,
      tags: ["合成", index % 2 ? "普通" : "可播"], description: "Synthetic metadata ".repeat(8) }, videos: [], images: [], infos: [], ...overrides };
}
const pool = count => Array.from({ length: count }, (_, index) => work(index));
function instrument(source, url) {
  if (url === "/modules/fanhao/work-views.js") {
    const start = "export function createWorkViews(context) {";
    assert.equal(source.split(start).length, 2);
    source = source.replace(start, `${start}\n  window.__worksAudit.context = context;`);
    const returned = "  return {\n    renderAllWorks,";
    assert.equal(source.split(returned).length, 2);
    source = source.replace(returned, "  return window.__worksAudit.api = {\n    renderAllWorks,");
  }
  if (url === "/modules/fanhao/features/works/cards.js") {
    const map = "  const cardWorks = new WeakMap();";
    assert.equal(source.split(map).length, 2);
    source = source.replace(map, `${map}\n  window.__worksAudit.cardWorks = cardWorks;`);
  }
  return source;
}
function startupScript() {
  localStorage.setItem("fanhao.serverUrl", location.origin);
  localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "works", params: {} }));
  window.__worksAudit = { context: null, api: null, cardWorks: null };
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, options = {}) => nativeFetch(input, __worksAudit.ignoreAbort ? { ...options, signal: undefined } : options);
}
async function surface() {
  const cases = new Map(), pending = new Set();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), id = req.headers["x-fixture-case"];
    const fixture = cases.get(id);
    const send = (body, type = "application/json", status = 200) => {
      if (res.destroyed) return;
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body);
    };
    try {
      if (url.pathname.startsWith("/api/")) {
        assert.ok(fixture, "API requests belong to a private fixture case"); assert.equal(req.method, "GET");
        const record = { path: url.pathname, query: Object.fromEntries(url.searchParams), owner: req.headers["x-fanhao-account-owner"] || "", rows: 0 };
        fixture.requests.push(record);
        let payload;
        if (url.pathname === "/api/works") {
          let works = fixture.works;
          const filter = url.searchParams.get("filter") || "all", sort = url.searchParams.get("sort") || "updated";
          if (filter === "playable") works = works.filter(item => item.playableCount > 0);
          if (filter === "progress") works = works.filter(item => item.progress);
          works = [...works].sort(sort === "title" ? (a, b) => a.title.localeCompare(b.title)
            : sort === "ratingDesc" ? (a, b) => (b.infoSummary?.rating || 0) - (a.infoSummary?.rating || 0) || a.title.localeCompare(b.title)
              : (a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)) || a.title.localeCompare(b.title));
          const limit = Number(url.searchParams.get("limit") || 48), offset = Number(url.searchParams.get("offset") || 0);
          payload = { works: works.slice(offset, offset + limit), total: works.length, count: Math.max(0, Math.min(limit, works.length - offset)), limit, offset,
            hasMore: offset + limit < works.length, facets: { all: works.length, playable: works.filter(item => item.playableCount > 0).length, progress: works.filter(item => item.progress).length } };
          record.rows = payload.works.length;
        } else if (/^\/api\/works\/[^/]+$/.test(url.pathname)) {
          const item = fixture.works.find(item => item.id === decodeURIComponent(url.pathname.split("/").at(-1))) || work(0);
          payload = { work: { ...item, infoMetadata: { title: item.title, tags: [], fields: [], rawText: "Synthetic detail" } }, person: null };
        } else if (/^\/api\/works\/[^/]+\/move-job$/.test(url.pathname)) payload = { job: null };
        else if (url.pathname === "/api/library") payload = { people: [], works: [], totals: { people: 0, videos: fixture.works.length, works: fixture.works.length, infoFiles: fixture.works.length },
          user: { historyCount: 0, favorites: [] }, availableRoots: [], access: { mode: "loopback" } };
        else if (url.pathname === "/api/modules") payload = { modules: [] };
        else if (url.pathname === "/api/studios") {
          const visible = [{ id: "alpha", name: "Alpha Studio", localWorkCount: 4 }];
          const query = url.searchParams.get("q");
          const makers = query ? [...visible, { id: "hidden", name: "远端片商", localWorkCount: 0 }]
            .filter(studio => studio.name.toLowerCase().includes(query.toLowerCase())) : visible;
          payload = { makers, total: query ? makers.length : 501 };
        }
        else if (url.pathname === "/api/studios/alpha") payload = { studio: { id: "alpha", name: "Alpha Studio" }, works: [], total: 0 };
        else if (url.pathname === "/api/accounts/status") payload = { user: fixture.accountId ? { id: fixture.accountId, username: "Synthetic" } : null, registrationEnabled: true, invitationRequired: true, accountLoginRequired: false, setupAvailable: false };
        else if (url.pathname === "/api/history") payload = { works: [], total: 0 };
        else if (url.pathname === "/api/favorites/folders") payload = { folders: [] };
        else if (url.pathname === "/api/system/control") payload = { ok: true, platform: "unsupported", actions: [] };
        else if (url.pathname === "/api/android/update") payload = { available: false, versionCode: 0 };
        else if (url.pathname.endsWith("/summary")) payload = { totals: {}, items: [], channels: [] };
        else { failures.push(`Unexpected synthetic API ${url.pathname}`); payload = {}; }
        const hold = fixture.holds.find(item => !item.used && item.match(url));
        if (hold) {
          hold.used = true; hold.requested(record); pending.add(hold);
          await hold.gate; pending.delete(hold);
          if (hold.error) return send(JSON.stringify({ error: hold.error, retryable: true }), "application/json", 503);
        }
        record.payload = payload;
        return send(JSON.stringify(payload));
      }
      if (url.pathname.startsWith("/media/image/")) {
        fixture?.covers.push(url.pathname);
        return send('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="340"><rect width="240" height="340" fill="#759477"/></svg>', "image/svg+xml");
      }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const relative = url.pathname === "/" ? "/index.html" : url.pathname;
      const target = path.resolve(www, `.${relative}`);
      assert.ok(target.startsWith(`${www}${path.sep}`), "all static files stay in the Android source root");
      let body = fs.readFileSync(target);
      if (relative === "/modules/fanhao/work-views.js" || relative === "/modules/fanhao/features/works/cards.js") {
        body = instrument(body.toString().replaceAll("\r\n", "\n"), relative);
      }
      if (relative === "/index.html") body = body.toString().replace("<head>", `<head><script>(${startupScript.toString()})()</script>`);
      return send(body, relative.endsWith(".js") ? "text/javascript" : relative.endsWith(".css") ? "text/css" : relative.endsWith(".html") ? "text/html" : relative.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream");
    } catch (error) { failures.push(`${req.url}: ${error.message}`); send(error.message, "text/plain", 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const result = { base, cases,
    async open(count = 1200, prepare = () => {}) {
      const id = `case-${++sequence}`, fixture = { id, works: pool(count), requests: [], covers: [], holds: [] };
      prepare(fixture.works);
      cases.set(id, fixture);
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, extraHTTPHeaders: { "X-Fixture-Case": id } });
      const page = await context.newPage(); fixture.page = page; fixture.context = context;
      page.on("pageerror", error => failures.push(error.message));
      await page.route(new RegExp(`^https?://(?!127\\.0\\.0\\.1:${server.address().port}(?:/|$))`), route => route.abort());
      await page.goto(base, { waitUntil: "networkidle" });
      await ready(page, Math.min(48, count));
      return fixture;
    },
    async close() { for (const hold of pending) hold.release(); await new Promise(resolve => server.close(resolve)); }
  };
  surfaces.push(result); return result;
}
async function ready(page, count) {
  await page.waitForFunction(count => document.querySelectorAll("#viewContent .work-card").length === count &&
    (count === 0 || document.querySelector("#viewContent .load-more button")?.disabled === false || !document.querySelector("#viewContent .load-more")), count, { timeout: 30000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function snapshot(page) {
  return page.evaluate(() => ({ view: __worksAudit.context.getCurrentView(), params: __worksAudit.context.getCurrentParams(),
    cards: [...document.querySelectorAll("#viewContent .work-card")].map(card => ({ work: __worksAudit.cardWorks.get(card),
      role: card.getAttribute("role"), tabIndex: card.tabIndex })),
    filters: [...document.querySelectorAll("#viewContent .work-filter-strip button")].map(button => button.getAttribute("aria-pressed")),
    more: Boolean(document.querySelector("#viewContent .load-more button")) }));
}
async function more(fixture, count) {
  await fixture.page.bringToFront();
  await fixture.page.locator("#viewContent .load-more button").click(); await ready(fixture.page, count);
}
function hold(fixture, match, error = "") {
  let requested, release;
  const result = { match, error, used: false, requested: null, gate: new Promise(resolve => { release = resolve; }) };
  result.request = new Promise(resolve => { requested = resolve; }); result.requested = requested; result.release = release;
  fixture.holds.push(result); return result;
}
async function navigate(fixture, view, params = {}) {
  await fixture.page.evaluate(({ view, params }) => __worksAudit.context.showView(view, params), { view, params });
  await fixture.page.waitForFunction(view => __worksAudit.context.getCurrentView() === view, view);
  await fixture.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function commonFallbacks(current) {
  for (const [label, change] of [
    ["new leading record", works => { works[100].modifiedAt = "2027-01-01"; }],
    ["old presentation changes", works => { works[0].title = "已更新的旧作品标题"; }],
    ["old nonpresentation metadata changes", works => { works[0].infoSummary.description += " Updated metadata"; }],
    ["duplicate IDs remain duplicate cards", works => { works[1].id = works[0].id; }],
    ["missing ID retains the previous full-render output", works => { delete works[2].id; }]
  ]) {
    const f = await current.open(144);
    try {
      let viewport;
      if (label === "old presentation changes") {
        await f.page.locator("#viewContent .load-more button").scrollIntoViewIfNeeded();
        await f.page.locator("#viewContent .load-more button").focus();
        viewport = await settleVisibleViewport(f.page);
      }
      change(f.works);
      if (viewport) {
        // Intentional new behavior: the accepted prefix remains browsable
        // while the request waits. Preserve a newer user position when the
        // eventual response requires the original complete-render fallback.
        const waiting = hold(f, url => url.pathname === "/api/works" && url.searchParams.get("limit") === "96");
        await f.page.locator("#viewContent .load-more button").click(); await waiting.request;
        assert.equal(await f.page.locator("#viewContent .work-card").count(), 48);
        const previousY = (await settleVisibleViewport(f.page)).scrollY;
        await f.page.mouse.move(195, 420);
        await f.page.mouse.wheel(0, -180);
        await f.page.waitForFunction(y => scrollY < y - 10, previousY, { timeout: 5000 });
        viewport = await settleVisibleViewport(f.page);
        assert.ok(viewport.scrollY < previousY - 10, "the real wheel moves the retained old prefix before publication");
        waiting.release(); await ready(f.page, 96);
      } else await more(f, 96);
      if (viewport) {
        const after = await settleVisibleViewport(f.page);
        assert.ok(Math.abs(after.scrollY - viewport.scrollY) <= 2, `full-render fallback preserves the settled viewport: ${viewport.scrollY} -> ${after.scrollY}`);
        assert.equal(await f.page.evaluate(() => document.activeElement === document.querySelector("#viewContent .load-more button")), true, "fallback restores focus to its enabled replacement More");
        assert.equal(await f.page.locator("#viewContent .load-more button").isEnabled(), true);
        assert.equal((await snapshot(f.page)).cards[0].work.title, "已更新的旧作品标题");
      }
      if (label === "old presentation changes") {
        f.works[0].title = "再次更新的旧作品标题";
        await f.page.evaluate(() => { __worksAudit.cancelOldGrid = document.querySelector("#viewContent .work-list"); });
        await f.page.locator("#viewContent .load-more button").click();
        await f.page.waitForFunction(() => !__worksAudit.cancelOldGrid.isConnected &&
          document.querySelectorAll("#viewContent .work-card").length > 0 && document.querySelectorAll("#viewContent .work-card").length < 144);
        await f.page.evaluate(() => {
          const button = document.querySelector("#viewContent .work-filter-strip button");
          button.addEventListener("pointerdown", () => { __worksAudit.userIntentY = scrollY; __worksAudit.userIntentRows = document.querySelectorAll("#viewContent .work-card").length; }, { once: true });
        });
        await f.page.getByRole("button", { name: /^全部，/ }).click();
        assert.ok(await f.page.evaluate(() => __worksAudit.userIntentRows < 144), "the real pointer gesture occurs before progressive fallback completion");
        await ready(f.page, 144);
        const after = await settleVisibleViewport(f.page);
        const intent = await f.page.evaluate(() => ({ scrollY: __worksAudit.userIntentY, focusedFilter: document.activeElement === document.querySelector("#viewContent .work-filter-strip button") }));
        assert.ok(Math.abs(after.scrollY - intent.scrollY) <= 2, "a real user gesture cancels the pending fallback viewport restoration");
        assert.equal(intent.focusedFilter, true, "fallback completion does not steal the user's filter focus");
      }
    } finally { await f.context.close(); }
  }
  const next = await current.open(96);
  try {
    await more(next, 96);
    assert.equal(await next.page.locator("#viewContent .load-more").count(), 0);
    assert.equal(await next.page.evaluate(() => document.activeElement === [...document.querySelectorAll("#viewContent .work-card")].at(-1)), true, "EOF moves native More focus to the last card");
  } finally { await next.context.close(); }
}
async function commonFilters(current) {
  const f = await current.open(240);
  try {
    const filterResponse = f.page.waitForResponse(filterResponse => { const url = new URL(filterResponse.url()); return url.pathname === "/api/works" && url.searchParams.get("filter") === "playable"; });
    await f.page.getByRole("button", { name: /^可播，/ }).click(); await (await filterResponse).finished(); await ready(f.page, 48);
    for (let index = 0; index < f.works.length; index++) f.works[index].infoSummary.rating = index % 5;
    const sortResponse = f.page.waitForResponse(sortResponse => { const url = new URL(sortResponse.url()); return url.pathname === "/api/works" && url.searchParams.get("sort") === "ratingDesc"; });
    await f.page.evaluate(() => __worksAudit.api.setSortMode("works", "ratingDesc")); await (await sortResponse).finished(); await ready(f.page, 48);
  } finally { await f.context.close(); }
}
async function verifyRetries(surface) {
  const f = await surface.open(144);
  try {
    const failed = hold(f, url => url.pathname === "/api/works" && url.searchParams.get("limit") === "96", "Synthetic append failure");
    await f.page.locator("#viewContent .load-more button").focus();
    await f.page.locator("#viewContent .load-more button").click(); await failed.request;
    assert.equal(await f.page.locator("#viewContent .work-card").count(), 48, "pending append retains the accepted prefix");
    await f.page.evaluate(() => document.querySelector("#viewContent .load-more button").click());
    assert.equal(f.requests.filter(record => record.path === "/api/works" && record.query.limit === "96").length, 1, "a disabled pending More cannot duplicate the request");
    failed.release();
    await f.page.waitForFunction(() => document.querySelector("#viewContent .load-more")?.dataset.autoLoad === "error");
    assert.equal(await f.page.locator("#viewContent .work-card").count(), 48);
    await more(f, 96);
    assert.deepEqual(f.requests.filter(record => record.path === "/api/works").map(record => record.query.limit), ["48", "96", "96"], "retry sends the failed target limit rather than skipping a prefix");
  } finally { for (const item of f.holds) item.release(); await f.context.close(); }
}

async function verifyListReadRecovery(surface) {
  const first = await surface.open(144);
  try {
    const query = url => url.pathname === "/api/works" && url.searchParams.get("filter") === "playable";
    const failed = hold(first, query, "Synthetic first-page failure");
    await first.page.getByRole("button", { name: /^可播，/ }).click();
    await failed.request;
    failed.release();
    await first.page.getByText("Synthetic first-page failure", { exact: true }).waitFor();
    const retry = first.page.getByRole("button", { name: "重试读取作品", exact: true });
    assert.equal(await retry.count(), 1, "a failed filter read must expose a visible retry in the current route");
    const recovered = hold(first, query);
    await retry.click();
    await recovered.request;
    recovered.release();
    await ready(first.page, 48);
    assert.equal(await retry.count(), 0, "a successful retry clears the prior error");
    const requests = first.requests.filter(record => record.path === "/api/works" && record.query.filter === "playable");
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].query, requests[0].query, "retry preserves the failed filter and range");
    assert.equal((await snapshot(first.page)).cards.every(card => card.work.playableCount > 0), true);

    const failedSort = hold(first, url => query(url) && url.searchParams.get("sort") === "title", "Synthetic sorted read failure");
    await first.page.evaluate(() => __worksAudit.api.setSortMode("works", "title"));
    await failedSort.request;
    failedSort.release();
    await retry.waitFor();
    await retry.evaluate(button => { __worksAudit.retiredRetry = button; });
    await navigate(first, "history");
    const requestsBefore = first.requests.filter(record => record.path === "/api/works").length;
    await first.page.evaluate(() => {
      const button = __worksAudit.retiredRetry;
      button.hidden = true;
      document.querySelector("#viewContent").append(button);
      button.click();
      button.remove();
    });
    await first.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(first.requests.filter(record => record.path === "/api/works").length, requestsBefore, "a connected retry from a retired filter mount cannot issue a GET");
  } finally { for (const item of first.holds) item.release(); await first.context.close(); }

  const cachedEof = await surface.open(144);
  try {
    const query = url => url.pathname === "/api/works" && url.searchParams.get("limit") === "96";
    const cached = structuredClone(cachedEof.requests.find(record => record.path === "/api/works").payload);
    cached.works = structuredClone(cachedEof.works.slice(0, 96));
    cached.count = cached.limit = cached.total = 96;
    cached.hasMore = false;
    await cachedEof.page.evaluate(async data => {
      const { writeCachedJson } = await import("/js/cache.js");
      await writeCachedJson(location.origin, "/api/works?limit=96&offset=0&sort=updated&filter=all", data);
    }, cached);
    const failed = hold(cachedEof, query, "Synthetic cached range refresh failure");
    await cachedEof.page.locator("#viewContent .load-more button").click();
    await failed.request;
    await ready(cachedEof.page, 96);
    assert.equal(await cachedEof.page.locator("#viewContent .load-more button").count(), 0, "cached EOF has already retired its More control");
    failed.release();
    await cachedEof.page.getByText("电脑端暂时连不上，当前显示的是本地缓存作品。", { exact: true }).waitFor();
    const retry = cachedEof.page.getByRole("button", { name: "重试读取作品", exact: true });
    assert.equal(await retry.count(), 1, "cached EOF must retain a way to retry its failed network read");
    const failedAgain = hold(cachedEof, query, "Synthetic repeated refresh failure");
    await retry.focus();
    await retry.press("Enter");
    await failedAgain.request;
    await cachedEof.page.evaluate(() => document.activeElement.click());
    assert.equal(cachedEof.requests.filter(record => record.path === "/api/works" && record.query.limit === "96").length, 2, "the pending retry does not start a duplicate GET");
    failedAgain.release();
    await retry.waitFor();
    assert.equal(await cachedEof.page.getByText("电脑端暂时连不上，当前显示的是本地缓存作品。", { exact: true }).count(), 1);
    const recovered = hold(cachedEof, query);
    await retry.press("Enter");
    await recovered.request;
    recovered.release();
    await cachedEof.page.locator("#viewContent .load-more button").waitFor();
    await ready(cachedEof.page, 96);
    assert.equal(await retry.count(), 0, "fresh data clears the recovery control and restores pagination");
    assert.equal(await cachedEof.page.evaluate(() => document.activeElement === document.querySelector("#viewContent .load-more button")), true, "keyboard retry transfers focus to the restored More control");
    assert.deepEqual(cachedEof.requests.filter(record => record.path === "/api/works").map(record => record.query.limit), ["48", "96", "96", "96"]);
    await more(cachedEof, 144);
  } finally { for (const item of cachedEof.holds) item.release(); await cachedEof.context.close(); }
  console.log("PASS work-list read recovery: failed filtered first page and cached EOF retry the same range");
}
async function verifyCachedFresh(surface) {
  const f = await surface.open(144);
  try {
    const cached = structuredClone(f.requests.find(record => record.path === "/api/works").payload);
    cached.works = structuredClone(f.works.slice(0, 96)); cached.count = cached.limit = 96;
    await f.page.evaluate(async cached => {
      const { writeCachedJson } = await import("/js/cache.js");
      await writeCachedJson(location.origin, "/api/works?limit=96&offset=0&sort=updated&filter=all", cached);
    }, cached);
    f.works[90].traits = { flags: { hasSidecar: true } };
    const fresh = hold(f, url => url.pathname === "/api/works" && url.searchParams.get("limit") === "96");
    await f.page.locator("#viewContent .load-more button").click(); await fresh.request;
    await f.page.waitForFunction(() => document.querySelectorAll("#viewContent .work-card").length > 48);
    const freshResponse = f.page.waitForResponse(response => new URL(response.url()).pathname === "/api/works" && new URL(response.url()).searchParams.get("limit") === "96");
    fresh.release(); await (await freshResponse).finished();
    await f.page.locator('[data-work-detail-id="work-00090"] .work-cover-indicator.marker').filter({ hasText: "外挂字幕" }).waitFor();
    await ready(f.page, 96);
    const state = await snapshot(f.page);
    assert.equal(state.cards.length, 96);
    assert.equal(new Set(state.cards.map(card => card.work.id)).size, 96, "retired progressive timers cannot append duplicate or missing cached rows");
    assert.equal(state.cards.find(card => card.work.id === "work-00090").work.traits.flags.hasSidecar, true);
    await f.page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
    assert.equal(await f.page.locator("#viewContent .work-card").count(), 96);
  } finally { for (const item of f.holds) item.release(); await f.context.close(); }
}

async function verifyCoverDetails(surface) {
  const f = await surface.open(1, ([local]) => {
    local.coverId = "";
    local.infoSummary.imageUrl = "/media/image/from-metadata";
  });
  try {
    const card = f.page.locator('[data-work-detail-id="work-00000"]');
    await card.locator(".work-cover-frame img").waitFor();
    assert.ok(f.covers.includes("/media/image/from-metadata"), "older work DTOs can display a cover from metadata");
  } finally { await f.context.close(); }
}
async function verifyWorkDetailCast(surface) {
  const f = await surface.open(1);
  try {
    const count = 5;
    const result = await f.page.evaluate(async count => {
      const { createDetailViews } = await import("/modules/fanhao/detail-views.js");
      const person = (id, displayName, aliases = []) => {
        const actorProfile = { displayName, aliases };
        return { id, name: displayName, actorProfile };
      };
      const rows = Array.from({ length: count }, (_, index) => person(`person-${index}`, `合成人物 ${index}`));
      rows[0] = person("partial-first", "第一位部分匹配", ["Exact Alias Extra", "Shared Core Long"]);
      rows[1] = person("partial-second", "第二位部分匹配", ["Shared Core Longer"]);
      rows[count - 3] = person("exact-first", "第一位精确匹配", ["Exact Alias / Separate Alias"]);
      rows[count - 2] = person("exact-second", "第二位精确匹配", ["Exact Alias"]);
      rows[count - 1] = person("primary", "原关联演员");
      const creditNames = ["Exact Alias", "Exact.Alias", "Shared Core", "Separate Alias",
        ...Array.from({ length: 17 }, (_, index) => `未收录演员 ${index}`)];
      const work = { id: "fixture-cast", title: "合成作品", personId: "primary", videos: [], images: [], infos: [], infoMetadata: { actors: creditNames } };
      const viewContent = document.body.appendChild(document.createElement("section"));
      const routes = [];
      const detail = createDetailViews({
        els: { viewContent, viewKicker: {}, viewTitle: {}, viewMeta: {} },
        getActiveUrl: () => location.origin, getLibrary: () => ({ people: rows }), setActiveBottom() {},
        workDetailDataService: { async load() { return { data: { work } }; } },
        renderMessage(message) { throw new Error(message); },
        showView(view, params) { routes.push([view, params]); }
      });
      const snapshot = async () => {
        routes.length = 0;
        await detail.renderWorkDetail(work.id);
        const cards = [...viewContent.querySelectorAll(".work-actor-card")];
        for (const card of cards) card.click();
        return { labels: cards.map(card => card.querySelector("strong").textContent), routes: [...routes] };
      };
      const cast = await snapshot();
      rows[count - 3] = person("changed", "改名演员");
      work.infoMetadata = { fields: [{ label: "演员", value: "Exact Alias" }] };
      const changed = await snapshot();
      viewContent.remove();
      return { cast, changed };
    }, count);
    const missing = Array.from({ length: 7 }, (_, index) => `未收录演员 ${index}`);
    const detailRoute = personId => ["personDetail", { personId, scope: "main" }];
    assert.deepEqual(result.cast.labels, ["第一位精确匹配", "第一位部分匹配", "第一位精确匹配", ...missing]);
    assert.deepEqual(result.cast.routes, [detailRoute("exact-first"), detailRoute("partial-first"), detailRoute("exact-first"),
      ...missing.map(query => ["search", { query }])]);
    assert.deepEqual(result.changed, { labels: ["第二位精确匹配", "原关联演员"], routes: [detailRoute("exact-second"), detailRoute("primary")] });
  } finally { await f.context.close(); }
}

async function verifyRetirement(surface) {
  const f = await surface.open(144);
  try {
    const hoveredWork = await f.page.locator("#viewContent .work-card").first().getAttribute("data-work-detail-id");
    const oldDetails = f.requests.filter(record => record.path === `/api/works/${hoveredWork}`).length;
    await f.page.locator("#viewContent .work-card").first().hover();
    await navigate(f, "history"); // No mouse movement/pointerout cancels this timer for us.
    await f.page.evaluate(() => new Promise(resolve => setTimeout(resolve, 180)));
    assert.equal(f.requests.filter(record => record.path === `/api/works/${hoveredWork}`).length, oldDetails, "leaving the actual route cancels a queued detail hover");
    await navigate(f, "works"); await ready(f.page, 48);
    await f.page.evaluate(() => {
      __worksAudit.ignoreAbort = true;
      __worksAudit.retiredMore = document.querySelector("#viewContent .load-more");
      __worksAudit.retiredCard = document.querySelector("#viewContent .work-card");
    });
    const oldPage = hold(f, url => url.pathname === "/api/works" && url.searchParams.get("limit") === "96");
    await f.page.locator("#viewContent .load-more button").click(); await oldPage.request;
    await navigate(f, "history");
    await f.page.waitForFunction(() => !document.querySelector("#viewContent .work-card"));
    const requestsBefore = f.requests.filter(record => record.path === "/api/works").length;
    await f.page.evaluate(() => {
      const retained = document.createElement("div"); retained.hidden = true; retained.id = "retired-fixture-nodes";
      retained.append(__worksAudit.retiredMore, __worksAudit.retiredCard); document.querySelector("#viewContent").append(retained);
      __worksAudit.retiredMore.querySelector("button").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      __worksAudit.retiredCard.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await f.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(f.requests.filter(record => record.path === "/api/works").length, requestsBefore, "connected retired controls cannot issue a new list request");
    assert.equal(await f.page.evaluate(() => __worksAudit.context.getCurrentView()), "history", "connected retired cards cannot reopen a work");
    await f.page.evaluate(() => document.querySelector("#retired-fixture-nodes").remove());
    await navigate(f, "works"); await ready(f.page, 48);
    const before = await snapshot(f.page);
    oldPage.release();
    await f.page.evaluate(() => new Promise(resolve => setTimeout(resolve, 120)));
    assert.deepEqual(await snapshot(f.page), before, "late uncooperative old page cannot replace a reopened mount");
  } finally { for (const item of f.holds) item.release(); await f.context.close(); }
}
async function verifyCachedEof(surface) {
  const initial = await surface.open(24);
  try {
    initial.works = pool(96);
    await navigate(initial, "history");
    const fresh = hold(initial, url => url.pathname === "/api/works" && url.searchParams.get("limit") === "48");
    await navigate(initial, "works"); await fresh.request;
    await initial.page.waitForFunction(() => document.querySelectorAll("#viewContent .work-card").length === 24);
    fresh.release(); await ready(initial.page, 48);
    assert.equal(await initial.page.locator("#viewContent .load-more button").count(), 1, "a cached EOF must regain More when fresh data grows");
    await more(initial, 96);
  } finally { for (const item of initial.holds) item.release(); await initial.context.close(); }
  const continuation = await surface.open(144);
  try {
    const cached = structuredClone(continuation.requests.find(record => record.path === "/api/works").payload);
    cached.works = structuredClone(continuation.works.slice(0, 96)); cached.count = cached.limit = cached.total = 96; cached.hasMore = false;
    await continuation.page.evaluate(async cached => {
      const { writeCachedJson } = await import("/js/cache.js");
      await writeCachedJson(location.origin, "/api/works?limit=96&offset=0&sort=updated&filter=all", cached);
    }, cached);
    const fresh = hold(continuation, url => url.pathname === "/api/works" && url.searchParams.get("limit") === "96");
    await continuation.page.locator("#viewContent .load-more button").click(); await fresh.request;
    await continuation.page.waitForFunction(() => document.querySelectorAll("#viewContent .work-card").length === 96 && !document.querySelector("#viewContent .load-more"));
    const freshResponse = continuation.page.waitForResponse(response => new URL(response.url()).pathname === "/api/works" && new URL(response.url()).searchParams.get("limit") === "96");
    fresh.release(); await (await freshResponse).finished();
    await continuation.page.waitForFunction(() => document.querySelector("#viewMeta")?.textContent.includes("144") && document.querySelector("#viewContent .load-more button")?.disabled === false);
    await ready(continuation.page, 96);
    assert.equal(await continuation.page.locator("#viewContent .load-more button").count(), 1, "fresh continuation restores a retired cached-EOF control");
    await more(continuation, 144);
  } finally { for (const item of continuation.holds) item.release(); await continuation.context.close(); }
}
async function settleVisibleViewport(page) {
    await page.waitForFunction(() => {
      const visible = [...document.querySelectorAll("#viewContent .work-card")].filter(card => { const rect = card.getBoundingClientRect(); return rect.top < innerHeight && rect.bottom > 0; });
      return visible.length > 0 && visible.every(card => { const image = card.querySelector("img"); return image?.complete && image.naturalWidth > 0; });
    });
    const baseline = await page.evaluate(async () => {
      const cards = [...document.querySelectorAll("#viewContent .work-card")];
      const visible = cards.filter(card => { const rect = card.getBoundingClientRect(); return rect.top < innerHeight && rect.bottom > 0; });
      const anchor = visible.find(card => { const rect = card.getBoundingClientRect(); return rect.top >= 100 && rect.bottom <= innerHeight; }) || visible[0];
      __worksAudit.anchorId = __worksAudit.cardWorks.get(anchor)?.id;
      let previous = null, stable = 0;
      for (let frame = 0; frame < 60 && stable < 3; frame++) {
        await new Promise(requestAnimationFrame);
        const current = [scrollY, anchor.getBoundingClientRect().top, anchor.getBoundingClientRect().height];
        stable = previous && current.every((value, index) => Math.abs(value - previous[index]) < 0.25) ? stable + 1 : 0;
        previous = current;
      }
      return { scrollY, anchorTop: anchor.getBoundingClientRect().top,
        anchorId: __worksAudit.cardWorks.get(anchor)?.id, stableFrames: stable };
    });
    assert.equal(baseline.stableFrames, 3, "visible old cards and scroll position settle before the pagination gesture");
    return baseline;
}
async function verifyNativeSurface(surface) {
  const f = await surface.open(144);
  try {
    await f.page.waitForFunction(() => { const image = document.querySelector("#viewContent .work-card img"); return image?.complete && image.naturalWidth > 0; });
    await f.page.locator("#viewContent .load-more button").scrollIntoViewIfNeeded();
    await f.page.locator("#viewContent .load-more button").focus();
    const baseline = await settleVisibleViewport(f.page);
    await f.page.locator("#viewContent .load-more button").press("Enter"); await ready(f.page, 96);
    const after = await f.page.evaluate(() => {
      const anchor = [...document.querySelectorAll("#viewContent .work-card")].find(card => __worksAudit.cardWorks.get(card)?.id === __worksAudit.anchorId);
      return {
      focusedMore: document.activeElement === document.querySelector("#viewContent .load-more button"), scrollY,
      anchorTop: anchor.getBoundingClientRect().top
    }; });
    assert.equal(after.focusedMore, true, "native keyboard pagination restores More focus");
    await f.page.locator("#viewContent .work-card").nth(48).scrollIntoViewIfNeeded();
    await f.page.waitForFunction(() => { const image = document.querySelectorAll("#viewContent .work-card")[48]?.querySelector("img"); return image?.complete && image.naturalWidth > 0; });
    assert.ok(f.covers.some(url => url.endsWith("cover-48")), "the actual viewport loader fetched a newly appended synthetic cover");
    const opened = await f.page.locator("#viewContent .work-card").first().getAttribute("data-work-detail-id");
    await f.page.locator("#viewContent .work-card").first().press("Enter");
    await f.page.waitForFunction(id => __worksAudit.context.getCurrentView() === "workDetail" && __worksAudit.context.getCurrentParams().workId === id, opened);
    return { ...after, beforeY: baseline.scrollY, baseline, nativeCoverFetched: true, keyboardWorkId: opened };
  } finally { await f.context.close(); }
}
async function verifyScopeFailure(surface) {
  const f = await surface.open(144);
  try {
    const failed = hold(f, url => url.pathname === "/api/works" && url.searchParams.get("filter") === "playable", "Synthetic scope failure");
    await f.page.getByRole("button", { name: /^可播，/ }).click(); await failed.request; failed.release();
    await f.page.waitForFunction(() => document.querySelector("#viewContent .message-box.error")?.textContent.includes("Synthetic scope failure"));
    assert.equal(await f.page.locator("#viewContent .work-card").count(), 0, "a failed new scope cannot display the preceding scope's prefix");
    const response = f.page.waitForResponse(response => new URL(response.url()).pathname === "/api/works" && response.status() === 200);
    await f.page.evaluate(() => __worksAudit.context.renderCurrentView()); await (await response).finished(); await ready(f.page, 48);
    const attempts = f.requests.filter(record => record.path === "/api/works" && record.query.filter === "playable");
    assert.deepEqual(attempts.map(record => [record.query.limit, record.query.offset]), [["48", "0"], ["48", "0"]]);
    assert.ok((await snapshot(f.page)).cards.every(card => card.work.playableCount > 0));
  } finally { for (const item of f.holds) item.release(); await f.context.close(); }
}
async function verifyOwnerChange(surface) {
  const f = await surface.open(144);
  try {
    // The native auth boundary returns only a synthetic session. Real owner,
    // HTTP auth, account events, cache fences and app reload all remain active.
    const installSyntheticAuth = () => {
      globalThis.Capacitor = { Plugins: { FanHaoAuth: {
        getSession: async () => ({ token: localStorage.getItem("synthetic.fixture.session") || "" }),
        loginAccount: async () => { localStorage.setItem("synthetic.fixture.session", "usr.synthetic_A"); return { token: "usr.synthetic_A" }; }
      } } };
    };
    await f.context.addInitScript(installSyntheticAuth);
    await f.page.evaluate(installSyntheticAuth);
    await f.page.evaluate(() => { __worksAudit.ignoreAbort = true; });
    const oldPage = hold(f, url => url.pathname === "/api/works" && url.searchParams.get("limit") === "96");
    await f.page.locator("#viewContent .load-more button").click(); await oldPage.request;
    f.accountId = "syntheticA";
    f.works = f.works.map(item => ({ ...item, id: `accountA-${item.id}`, title: `Account A ${item.title}` }));
    const navigation = f.page.waitForNavigation({ waitUntil: "networkidle", timeout: 30000 });
    const authenticate = f.page.evaluate(async () => {
      const { authenticateAccount } = await import("/js/server-auth.js");
      const { fetchJson } = await import("/js/api.js");
      await authenticateAccount(location.origin, "login", { username: "Synthetic" });
      await fetchJson(location.origin, "/api/accounts/status");
    }).catch(error => { assert.match(error.message, /Execution context was destroyed|navigation/); });
    await Promise.all([navigation, authenticate]); await ready(f.page, 48);
    const state = await snapshot(f.page);
    assert.ok(state.cards.every(card => card.work.id.startsWith("accountA-")));
    assert.equal(f.requests.filter(record => record.path === "/api/works").at(-1).owner, "account:syntheticA");
    oldPage.release(); await f.page.evaluate(() => new Promise(resolve => setTimeout(resolve, 120)));
    assert.deepEqual(await snapshot(f.page), state, "actual account-owner reload rejects the preceding owner's held page");
  } finally { for (const item of f.holds) item.release(); await f.context.close(); }
}
async function verifyStudioSearch(current) {
  const f = await current.open(64);
  const { page } = f;
  try {
    await page.evaluate(async () => {
      __worksAudit.ignoreAbort = true;
      const { writeCachedJson } = await import("/js/cache.js");
      await writeCachedJson(location.origin, "/api/studios?limit=500&sort=localCount",
        { makers: [{ id: "alpha", name: "Alpha Studio", localWorkCount: 3 }], total: 501 });
    });
    const freshIndex = hold(f, url => url.pathname === "/api/studios" && !url.searchParams.has("q"));
    await navigate(f, "studios");
    await freshIndex.request;
    const input = page.getByRole("searchbox", { name: "搜索片商", exact: true });
    const cards = page.locator(".studio-index-results .studio-card");
    await cards.first().waitFor();
    const old = hold(f, url => url.searchParams.get("q") === "Alpha");
    await input.fill("Alpha");
    await old.request;
    await input.fill("远端");
    await cards.filter({ hasText: "远端片商" }).waitFor();
    const indexResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/studios" && !new URL(response.url()).searchParams.has("q"));
    freshIndex.release();
    await (await indexResponse).finished();
    const oldResponse = page.waitForResponse(response => new URL(response.url()).searchParams.get("q") === "Alpha");
    old.release();
    await (await oldResponse).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await cards.locator("strong").allTextContents(), ["远端片商"],
      "neither an old search nor a newer base-index refresh can displace the active search");
    assert.equal(await input.inputValue(), "远端");
    assert.equal(await input.evaluate(node => node === document.activeElement), true);
    await input.evaluate(node => {
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      node.value = "候选";
      node.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 260)));
    assert.equal(f.requests.some(({ query }) => query.q === "候选"), false);
    const failure = hold(f, url => url.searchParams.get("q") === "Alpha", "Synthetic studio error");
    await input.evaluate(node => {
      node.value = "Alpha";
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    await failure.request;
    failure.release();
    await page.getByText("全库搜索失败，显示已加载片商中的匹配。").waitFor();
    assert.deepEqual(await cards.locator("strong").allTextContents(), ["Alpha Studio"]);
    const retry = hold(f, url => url.searchParams.get("q") === "Alpha");
    await page.getByRole("button", { name: "重试全库搜索" }).click();
    await retry.request;
    await cards.first().focus();
    retry.release();
    await page.waitForFunction(() => document.querySelector(".studio-index-summary strong")?.textContent === "1 个");
    assert.equal(await cards.first().evaluate(node => node === document.activeElement), true, "a matching studio card retains keyboard focus after search completes");
    await page.getByRole("button", { name: "清除片商搜索" }).click();
    assert.equal(await input.inputValue(), "");
    assert.match(await page.locator(".studio-index-summary strong").textContent(), /1 \/ 501/);
    console.log("PASS Android studio search across the catalog, cached refresh, IME, stale transport and retry");
  } finally {
    for (const item of f.holds) item.release();
    await f.context.close();
  }
}

async function verifyFilterModel(page) {
  const result = await page.evaluate(async () => {
    const { createWorkListState } = await import("/js/work-filtering.js");
    const state = createWorkListState({ persist: false });
    const row = { playableCount: 1, favorite: true };
    const facets = Object.fromEntries(state.getFilterOptions().map(({ value }) => [value, 0]));
    facets.playable = null;
    const complete = state.getFilterOptions([row], facets);
    delete facets.favorite;
    const partial = state.getFilterOptions([row], Object.assign(Object.create({ favorite: 99 }), facets));
    const filtered = state.visibleWorks([
      { id: "playable", playableCount: 1 }, { id: "both", playableCount: 1, favorite: true }, { id: "favorite", favorite: true }
    ], { filterMode: ["playable", " playable ", "favorite", "unknown", "all"] });
    return { allZero: complete.every(({ count }) => count === 0),
      localFavorite: partial.find(({ value }) => value === "favorite")?.count, filtered: filtered.map(row => row.id) };
  });
  assert.deepEqual(result, { allZero: true, localFavorite: 1, filtered: ["both"] },
    "authoritative facet values take precedence, missing keys still count, and compound filtering honors normalized options");
}

async function verifyWorkTitleSort(surface) {
  const count = 96;
  const f = await surface.open(count, works => {
    const prefixes = ["Épisode", "作品", "File", "Ｆｉｌｅ", "file", "編號"];
    works.forEach((work, index) => {
      work.modifiedAt = "2026-10-01";
      work.title = index % 13 === 0 ? "" : `${prefixes[index % prefixes.length]} ${(index * 239) % 197}`;
    });
  });
  try {
    const { page } = f;
    await page.evaluate(count => {
      const audit = __worksAudit;
      audit.context.increaseWorksLimit(count - audit.context.getWorksLimit());
    }, count);
    await page.locator('#moduleChrome button[aria-label^="排序"]').click();
    await page.getByRole("button", { name: "标题", exact: true }).click();
    await ready(page, count);
    const sourceOrder = f.works.toSorted((a, b) => a.title.localeCompare(b.title))
      .map(({ id, title, directoryName }) => ({ id, title, directoryName }));
    const expected = await page.evaluate(rows => rows.toSorted((a, b) =>
      (a.title || a.directoryName).localeCompare(b.title || b.directoryName, undefined, { numeric: true, sensitivity: "base" }))
      .map(row => row.id), sourceOrder);
    const found = await page.locator("#viewContent .work-card").evaluateAll(rows => rows.map(row => row.dataset.workDetailId));
    assert.deepEqual(found, expected, "local numeric, mixed-script and stable tie order must match localeCompare");
    assert.equal(f.requests.filter(record => record.path === "/api/works" && record.query.sort === "title").length, 1);
    assert.deepEqual(failures, []);
  } finally { await f.context.close(); }
}

async function verifyWorkLists() {
  const current = await surface();
  await verifyWorkTitleSort(current);
  await verifyCoverDetails(current);
  await verifyWorkDetailCast(current);
  await verifyStudioSearch(current);
  const next = await current.open(48);
  try {
    assert.deepEqual(failures, [], "actual entry has no unexpected API or browser errors");
    await verifyFilterModel(next.page);
    await commonFallbacks(current);
    await commonFilters(current);
    await verifyRetries(current);
    await verifyListReadRecovery(current);
    await verifyCachedFresh(current);
    await verifyRetirement(current);
    await verifyCachedEof(current);
    await verifyScopeFailure(current);
    await verifyOwnerChange(current);
    const native = await verifyNativeSurface(current);
    assert.deepEqual(failures, [], "all functional cases have no unexpected API or browser errors");
    assert.ok(Math.abs(native.scrollY - native.beforeY) <= 2, `native pagination keeps the existing viewport: ${native.beforeY} -> ${native.scrollY}`);
    assert.ok(Math.abs(native.anchorTop - native.baseline.anchorTop) <= 2, "the same visible work keeps its viewport position");
  } finally { await next.context.close(); }
}
try {
  browser = await chromium.launch({ executablePath, headless: true });
  if (titleSortOnly) await verifyWorkTitleSort(await surface());
  else if (process.argv.includes("--work-list-recovery-only")) await verifyListReadRecovery(await surface());
  else await verifyWorkLists();
} finally {
  await browser?.close();
  for (const item of surfaces) await item.close();
}
