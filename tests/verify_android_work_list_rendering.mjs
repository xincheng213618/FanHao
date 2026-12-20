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
function startupScript() {
  localStorage.setItem("fanhao.serverUrl", location.origin);
  localStorage.setItem("fanhao.android.lastView", JSON.stringify({ view: "works", params: {} }));
  window.__worksAudit = {};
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
          const filter = url.searchParams.get("filter") || "all";
          if (filter === "playable") works = works.filter(item => item.playableCount > 0);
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
        return send('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="340"><rect width="240" height="340" fill="#759477"/></svg>', "image/svg+xml");
      }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const relative = url.pathname === "/" ? "/index.html" : url.pathname;
      const target = path.resolve(www, `.${relative}`);
      assert.ok(target.startsWith(`${www}${path.sep}`), "all static files stay in the Android source root");
      const body = fs.readFileSync(target);
      return send(body, relative.endsWith(".js") ? "text/javascript" : relative.endsWith(".css") ? "text/css" : relative.endsWith(".html") ? "text/html" : relative.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream");
    } catch (error) { failures.push(`${req.url}: ${error.message}`); send(error.message, "text/plain", 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const result = { base, cases,
    async open(count = 1200) {
      const id = `case-${++sequence}`, fixture = { id, works: pool(count), requests: [], holds: [] };
      cases.set(id, fixture);
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, extraHTTPHeaders: { "X-Fixture-Case": id } });
      const page = await context.newPage(); fixture.page = page; fixture.context = context;
      page.on("pageerror", error => failures.push(error.message));
      await page.route(new RegExp(`^https?://(?!127\\.0\\.0\\.1:${server.address().port}(?:/|$))`), route => route.abort());
      await page.addInitScript(startupScript);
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
async function workIds(page) {
  return page.locator("#viewContent .work-card").evaluateAll(cards => cards.map(card => card.dataset.workDetailId));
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
    assert.deepEqual(await workIds(first.page), [], "a failed new scope cannot display the previous works");
    const recovered = hold(first, query);
    await retry.click();
    await recovered.request;
    recovered.release();
    await ready(first.page, 48);
    assert.equal(await retry.count(), 0, "a successful retry clears the prior error");
    const requests = first.requests.filter(record => record.path === "/api/works" && record.query.filter === "playable");
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].query, requests[0].query, "retry preserves the failed filter and range");
    assert.deepEqual(await workIds(first.page), first.works.filter(item => item.playableCount > 0).slice(0, 48).map(item => item.id));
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
    const retry = cachedEof.page.getByRole("button", { name: "重试读取作品", exact: true });
    const recovered = hold(cachedEof, query);
    await retry.click();
    await recovered.request;
    recovered.release();
    await cachedEof.page.locator("#viewContent .load-more button").waitFor();
    await ready(cachedEof.page, 96);
    assert.equal(await retry.count(), 0, "fresh data clears the recovery control and restores pagination");
    assert.deepEqual(cachedEof.requests.filter(record => record.path === "/api/works").map(record => record.query.limit), ["48", "96", "96"]);
    await more(cachedEof, 144);
  } finally { for (const item of cachedEof.holds) item.release(); await cachedEof.context.close(); }
  console.log("PASS work-list read recovery: failed filtered first page and cached EOF retry the same range");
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
    const state = await workIds(f.page);
    assert.deepEqual(state, f.works.slice(0, 48).map(item => item.id));
    assert.equal(f.requests.filter(record => record.path === "/api/works").at(-1).owner, "account:syntheticA");
    oldPage.release(); await f.page.evaluate(() => new Promise(resolve => setTimeout(resolve, 120)));
    assert.deepEqual(await workIds(f.page), state, "actual account-owner reload rejects the preceding owner's held page");
  } finally { for (const item of f.holds) item.release(); await f.context.close(); }
}
async function verifyWorkLists() {
  const current = await surface();
  await verifyListReadRecovery(current);
  await verifyOwnerChange(current);
  assert.deepEqual(failures, [], "all functional cases have no unexpected API or browser errors");
}
try {
  browser = await chromium.launch({ executablePath, headless: true });
  await verifyWorkLists();
} finally {
  await browser?.close();
  for (const item of surfaces) await item.close();
}
