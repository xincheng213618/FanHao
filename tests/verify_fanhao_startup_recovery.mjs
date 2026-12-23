import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Real FanHao shell/router, private loopback reads and synthetic records only.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), publicRoot = path.join(root, "public");
export async function runStartupRecovery({ casePattern = "" } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
  assert(executablePath, "private Chromium required");
  let runtime, checks = 0;
  const faults = [], held = new Set();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), current = runtime;
    try {
      assert.equal(req.method, "GET", "startup recovery must not issue writes");
      if (url.pathname === "/api/library") {
        current.reads.push(url.search);
        const plan = current.plans.shift() || current.lastPlan || {};
        current.lastPlan = plan; plan.arrived?.(); if (plan.wait) await plan.wait;
        if (plan.delay) await new Promise(resolve => setTimeout(resolve, plan.delay));
        if (plan.incomplete) { send(res, '{"people":[', "application/json"); return; }
        if (plan.error) { json(res, { error: plan.error }, 503); return; }
        const scope = url.searchParams.get("scope") || "main";
        json(res, { people: [0, 1, 2].map(index => ({ id: `person-${index}`, name: `Synthetic ${scope} person ${index}`, workCount: 3 })), works: [], totals: {}, user: {}, access: { mode: "local" }, scope }); return;
      }
      if (url.pathname === "/api/people/person-1") {
        json(res, { person: { id: "person-1", name: "Direct actor" },
          works: [{ id: "direct", title: "Direct work", videoCount: 1 }], total: 1, count: 1 });
        return;
      }
      if (["/api/favorites", "/api/history", "/api/works", "/api/search"].includes(url.pathname)) {
        if (current.invalidPage === url.pathname) {
          current.invalidPage = "";
          json(res, url.pathname === "/api/search" ? null : { total: 0 });
          return;
        }
        if (url.pathname === "/api/favorites" && current.incompleteFavorites) {
          current.incompleteFavorites = false;
          send(res, '{"works":[{"id":"partial"', "application/json");
          return;
        }
        if (url.pathname === "/api/favorites" && current.heldFavorites) {
          const pending = current.heldFavorites;
          current.heldFavorites = null;
          pending.arrived();
          await pending.wait;
          json(res, { error: "Synthetic overdue favorites" }, 503);
          return;
        }
        if (current.collectionError) { json(res, { error: current.collectionError }, 503); return; }
        json(res, { works: [0, 1, 2].map(index => ({ id: `work-${index}`, title: `Synthetic work ${index}`, favorite: true, videoCount: 1, playableCount: 1 })), count: 3, total: 3, folders: [] }); return;
      }
      if (url.pathname.startsWith("/api/")) { json(res, {}); return; }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const filename = path.resolve(publicRoot, `.${decodeURIComponent(url.pathname)}`);
      assert(filename.startsWith(`${publicRoot}${path.sep}`), "static reads stay in public");
      const target = fs.statSync(filename, { throwIfNoEntry: false })?.isFile() ? filename : path.join(publicRoot, "index.html");
      const type = target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "text/html; charset=utf-8";
      const asset = current.assets.get(url.pathname);
      if (asset) {
        current.assetReads.push(`${url.pathname}${url.search}`);
        if (!asset.used) {
          asset.used = true; asset.arrived(); await asset.wait;
        }
        if (asset.error) { send(res, asset.error, type, 503); return; }
      }
      send(res, await fs.promises.readFile(target), type);
    } catch (error) { faults.push(error.message); json(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`, browser = await chromium.launch({ executablePath, headless: true });
  const run = async (name, task) => { if (casePattern && !name.includes(casePattern)) return; await task(); checks++; console.log(`PASS ${name}`); };
  try {
    await run("FanHao unavailable preloaded core retains startup recovery", async () => {
      const core = gate(); core.error = "Synthetic unavailable core";
      const page = await open("/fanhao", [], false, "", { assets: new Map([["/app.js", core]]), waitUntil: "commit" });
      try {
        await core.requested; core.release();
        const notice = page.locator('#appStartupNotice[role="alert"]');
        await notice.waitFor();
        assert.equal(await notice.locator("h2").textContent(), "页面未能启动");
        assert.equal(await notice.locator("button").isVisible(), true);
        await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"));
        assert.equal(runtime.reads.length, 0);
      } finally { core.release(); await page.close(); }
    });
    await run("western cold entry opens with one scoped library read", async () => {
      const delay = 300;
      const page = await open("/western", [{ delay }, { delay }]);
      try {
        const visibleAt = await (await page.waitForFunction(() => {
          const card = document.querySelector(".person-index-card");
          return card?.textContent.includes("Synthetic western person") ? performance.now() : null;
        })).jsonValue();
        const visibleMs = await page.evaluate(visibleAt => {
          const first = performance.getEntriesByType("resource").find(entry => new URL(entry.name).pathname === "/api/library");
          return Math.round(visibleAt - first.startTime);
        }, visibleAt);
        console.log("MEASURE western cold people", JSON.stringify({ delay, libraryReads: runtime.reads, visibleMs }));
        assert.deepEqual(runtime.reads, ["?scope=western&peopleRevision="], "western cold entry must read only its requested library scope");
        assert.equal(await page.locator(".person-index-card").count(), 3);
        assert.equal(new URL(page.url()).pathname, "/western");
      } finally { await page.close(); }
    });
    await run("western scope failure recovers the requested scope", async () => {
      const page = await open("/western", [{ error: "Synthetic western scope failure" }]);
      try {
        await errorVisible(page, "Synthetic western scope failure");
        assert.deepEqual(runtime.reads, ["?scope=western&peopleRevision="]);
        runtime.plans = [{}]; await page.locator(".library-retry-button").click();
        await page.locator(".person-index-card").first().waitFor();
        assert.deepEqual(runtime.reads, ["?scope=western&peopleRevision=", "?scope=western&peopleRevision="], "scope recovery must only retry the failed scope");
        assert.equal(await page.locator("#currentTitle").textContent(), "欧美人物");
        assert.equal(new URL(page.url()).pathname, "/western");
      } finally { await page.close(); }
    });
    await run("incomplete JSON cannot turn the requested library into a successful empty result", async () => {
      const page = await open("/western", [{ incomplete: true }, {}]);
      try {
        page.setDefaultTimeout(3500);
        await page.locator(".library-retry-button").waitFor();
        assert.match(await page.locator("#workGrid").textContent(), /数据不完整/);
        assert.equal(runtime.reads.length, 1);
        await page.locator(".library-retry-button").press("Enter");
        await page.locator(".person-index-card", { hasText: "Synthetic western person 0" }).waitFor();
        assert.deepEqual(runtime.reads, ["?scope=western&peopleRevision=", "?scope=western&peopleRevision="]);
        assert.equal(new URL(page.url()).pathname, "/western");
      } finally { await page.close(); }
    });
    await run("incomplete JSON in favorites allows an explicit retry instead of caching an empty list", async () => {
      const page = await open("/fanhao", [{}]);
      try {
        page.setDefaultTimeout(3500);
        await page.locator(".person-index-card").first().waitFor();
        runtime.incompleteFavorites = true;
        await navigate(page, "favorites");
        await page.locator(".collection-retry-button").waitFor();
        assert.match(await page.locator("#workGrid").textContent(), /数据不完整/);
        const url = page.url();
        await page.locator(".collection-retry-button").click();
        await page.locator(".work-card").first().waitFor();
        assert.equal(await page.locator(".work-card").count(), 3);
        assert.equal(page.url(), url);
      } finally { await page.close(); }
    });
    for (const [route, invalidPage, retry] of [
      ["/fanhao/favorites", "/api/favorites", ".collection-retry-button"],
      ["/fanhao?q=needle", "/api/search", ".search-retry-button"]
    ]) {
      await run(`missing works in ${invalidPage} offers recovery without changing the route`, async () => {
        const page = await open(route, [{}], false, "", { invalidPage });
        try {
          page.setDefaultTimeout(4000);
          await page.locator(retry).waitFor();
          assert.match(await page.locator("#workGrid").textContent(), /数据不完整/);
          const url = page.url();
          await page.locator(retry).focus();
          await page.keyboard.press("Enter");
          await page.locator(".work-card").first().waitFor();
          assert.equal(await page.locator(".work-card").count(), 3);
          assert.equal(page.url(), url);
        } finally { await page.close(); }
      });
    }
    await run("same-URL favorites retry bypasses a stalled connection even if the transport ignores abort", async () => {
      const page = await open("/fanhao", [{}]);
      const stalled = gate();
      try {
        page.setDefaultTimeout(4000);
        await page.locator(".person-index-card").first().waitFor();
        await page.clock.install();
        await page.evaluate(() => {
          const read = fetch.bind(window);
          window.fetch = (url, options = {}) => read(url, String(url).startsWith("/api/favorites")
            ? { ...options, signal: undefined } : options);
        });
        runtime.heldFavorites = stalled;
        const loading = page.waitForRequest(request => new URL(request.url()).pathname === "/api/favorites");
        await navigate(page, "favorites");
        const first = await loading;
        await page.clock.fastForward(15001);
        await errorVisible(page, "读取超时");
        const current = page.waitForResponse(response => response.url() === first.url() && response.ok());
        await page.locator(".collection-retry-button").click();
        await current;
        await page.locator(".work-card").first().waitFor();
        const late = page.waitForResponse(response => response.url() === first.url() && !response.ok());
        stalled.release();
        await (await late).finished();
        await frames(page);
        assert.equal(await page.locator(".work-card").count(), 3);
        assert.equal(await page.locator(".collection-retry-button").count(), 0);
      } finally { stalled.release(); await page.close(); }
    });
    await run("independent search stays usable when background library metadata fails", async () => {
      const page = await open("/fanhao?q=needle", [{ error: "Synthetic background library failure" }]);
      try {
        await page.locator(".work-card").first().waitFor(); await page.waitForLoadState("networkidle");
        assert.equal(await page.locator(".library-retry-button").count(), 0, "background metadata must not replace usable search results with startup recovery");
        assert.equal(await page.locator("#workSearch").inputValue(), "needle");
        assert.equal(await page.locator("#currentTitle").textContent(), "搜索：needle");
        assert.equal(await page.locator(".work-card").count(), 3);
      } finally { await page.close(); }
    });
    for (const path of ["/fanhao?personId=person-1", "/fanhao/favorites", "/fanhao/history", "/fanhao/vr"]) {
      await run(`${path} shows cards before library metadata and keeps the mounted list`, async () => {
        const pending = gate();
        const page = await open(path, [pending], false, "", { waitUntil: "domcontentloaded" });
        try {
          page.setDefaultTimeout(5000);
          const card = page.locator(".work-card").first();
          await card.waitFor();
          const mounted = await card.elementHandle();
          assert.equal(await page.evaluate(() => getComputedStyle(document.body).visibility), "visible");
          const response = page.waitForResponse(r => new URL(r.url()).pathname === "/api/library");
          pending.release();
          await response;
          await frames(page);
          assert.ok(await mounted.evaluate(node => node.isConnected), "late metadata must not rebuild the work cards");
          assert.equal(runtime.reads.length, 1);
          if (path.includes("personId=")) {
            assert.equal(await page.locator("#currentTitle").textContent(), "Direct actor");
            assert.equal(new URL(page.url()).searchParams.get("personId"), "person-1");
          }
        } finally { pending.release(); await page.close(); }
      });
    }
    await run("offline collection recovery is independent of background metadata", async () => {
      const page = await open("/fanhao/favorites", [{ error: "Synthetic offline metadata failure" }], false, "Synthetic offline collection failure");
      try {
        await errorVisible(page, "Synthetic offline collection failure"); await page.waitForLoadState("networkidle");
        assert.equal(await page.locator(".library-retry-button").count(), 0);
        runtime.plans = [{}]; runtime.collectionError = "";
        await page.locator(".collection-retry-button").focus(); await page.keyboard.press("Enter");
        await page.locator(".work-card").first().waitFor();
        assert.equal(await page.locator(".work-card").count(), 3, "explicit startup recovery must refresh an earlier offline collection failure instead of requiring another retry");
        assert.equal(await page.locator(".collection-retry-button").count(), 0);
      } finally { await page.close(); }
    });
    assert(checks > 0); assert.deepEqual(faults, []); console.log(`Startup recovery passed (${checks} actual-shell scenarios).`);
    return { checks };
  } finally { for (const pending of held) pending.release(); await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  async function open(route, plans, ignoreAbort = false, collectionError = "", { assets = new Map(), waitUntil = "load", invalidPage = "" } = {}) {
    runtime = { plans: [...plans], reads: [], lastPlan: null, collectionError, assets, assetReads: [], invalidPage };
    const page = await browser.newPage({ viewport: { width: 320, height: 900 } }); page.on("pageerror", error => faults.push(error.message));
    await page.addInitScript(ignoreAbort => { Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } }); if (ignoreAbort) { const read = fetch.bind(window); window.fetch = (url, options = {}) => { const next = { ...options }; if (String(url).startsWith("/api/library")) delete next.signal; return read(url, next); }; } }, ignoreAbort);
    await page.goto(`${base}${route}`, { waitUntil }); return page;
  }
  function gate() { let arrived, release; const pending = { requested: new Promise(resolve => { arrived = resolve; }), wait: new Promise(resolve => { release = resolve; }), arrived: () => arrived(), release: () => { held.delete(pending); release(); } }; held.add(pending); return pending; }
  async function errorVisible(page, message) { await page.waitForFunction(message => document.querySelector("#workGrid")?.textContent.includes(message), message); await frames(page); }
  async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
  async function navigate(page, view) { await page.locator("#fanhaoNavigationButton").click(); await page.locator(`[data-view="${view}"]`).click(); }
}
function send(res, body, type, status = 200) { if (!res.destroyed) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } }
function json(res, body, status = 200) { send(res, JSON.stringify(body), "application/json", status); }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const caseOption = process.argv.find(value => value.startsWith("--case="));
  await runStartupRecovery({ casePattern: caseOption?.slice(7) || "" });
}
