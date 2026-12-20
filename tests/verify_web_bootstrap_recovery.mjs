import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// The actual shared HTML and local modules, served on a private loopback port.
// Failures and API responses are synthetic; never contact a running library.
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(projectRoot, "public");
export async function runWebBootstrapFixture({ casePattern = "", screenshots = false } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"]
    .filter(Boolean).find(value => fs.existsSync(value));
  assert(executablePath, "Chrome or Edge is required for the private bootstrap fixture");
  const overrides = new Map(), requests = [], pages = new Set(), held = new Set(), unexpected = [];
  const shortEntryPath = new URL(fs.readFileSync(path.join(publicRoot, "index.html"), "utf8").match(/["'](\/short-video-app(?:\.min)?\.js(?:\?[^"']*)?)["']/)[1], "http://fixture").pathname;
  let failurePath = "", browser, checks = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), pathname = url.pathname;
    requests.push({ method: req.method, url: pathname + url.search });
    try {
      const gate = [...held].find(value => !value.used && value.match(url, req));
      if (gate) { gate.used = true; gate.requestedResolve(); await gate.promise; }
      if (pathname === failurePath) { send(res, "Synthetic startup module unavailable", "text/plain", 503); return; }
      if (pathname === "/api/modules") { send(res, JSON.stringify({ product: { id: "suite" }, modules: [] }), "application/json"); return; }
      if (pathname === "/api/music/tracks") { send(res, JSON.stringify({ tracks: [], total: 0 }), "application/json"); return; }
      if (pathname === "/api/music/playlists") { send(res, JSON.stringify({ playlists: [] }), "application/json"); return; }
      if (pathname === "/api/music/smart-playlists") { send(res, JSON.stringify({ smartPlaylists: [] }), "application/json"); return; }
      if (pathname.startsWith("/api/")) { unexpected.push(`${req.method} ${pathname}`); throw new Error(`unmodelled private API ${req.method} ${pathname}`); }
      const asset = /^\/(?:music|photo|short-videos|fanhao)(?:\/|$)/.test(pathname) ? "/index.html" : pathname;
      const target = path.resolve(publicRoot, asset.replace(/^\/+/, ""));
      assert(target.startsWith(publicRoot + path.sep));
      const body = overrides.get(asset) ?? await fs.promises.readFile(target);
      const mime = asset.endsWith(".html") ? "text/html; charset=utf-8" : asset.endsWith(".js") ? "text/javascript" : asset.endsWith(".css") ? "text/css" : asset.endsWith(".svg") ? "image/svg+xml" : "application/json";
      send(res, body, mime);
    } catch (error) { if (!res.destroyed) send(res, error.message, "text/plain", 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const run = async (name, task) => { if (casePattern && !name.includes(casePattern)) return; await task(); checks++; console.log(`PASS ${name}`); };
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    await run("bootstrap cold standalone failure exposes recovery", async () => {
      for (const [kind, target] of [["entry", "/standalone-app.js"], ["nested", "/modules/music/music-page.js"]]) {
        failurePath = target;
        const page = await newPage();
        try {
          await page.goto(`${base}/music?mode=library&q=Draft#synthetic`, { waitUntil: "load" });
          await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"), null, { timeout: 5000 });
          await tick(page);
          const actual = await snapshot(page);
          console.log("BOOTSTRAP_FAILURE", JSON.stringify({ kind, ...actual }));
          assert.equal(actual.moduleLoading, false);
          assert.equal(actual.retryCount, 1, "a failed shared bootstrap must expose one visible native reload control instead of a blank library shell");
          assert.equal(actual.alertCount, 1, "a failed shared bootstrap must explain the startup failure accessibly");
          assert.deepEqual(page.startupErrors, [], "handled bootstrap import failures must not escape as unhandled page errors");
          assert(requests.every(request => request.method === "GET"), "bootstrap recovery must not scan, mutate, or submit library data");
        } finally { await page.close(); pages.delete(page); failurePath = ""; }
      }
    });
    await run("bootstrap other entry branches expose recovery", async () => {
      for (const [route, target] of [["/fanhao", "/fanhao-app.js"], ["/short-videos", shortEntryPath]]) {
        failurePath = target; const page = await newPage();
        try {
          await page.goto(base + route, { waitUntil: "load" }); await settled(page);
          const actual = await snapshot(page);
          assert.equal(actual.retryCount, 1, "each shared entry branch must expose its failed import recovery");
          assert.equal(actual.alertCount, 1);
          assert.deepEqual(page.startupErrors, []);
        } finally { await page.close(); pages.delete(page); failurePath = ""; }
      }
    });
    await run("bootstrap native reload is single flight and preserves the complete URL", async () => {
      for (const key of ["Enter", "Space"]) {
        failurePath = "/standalone-app.js"; const page = await newPage();
        let route = "/music?mode=library&client=android&source=synthetic%20link#keep-position";
        let reload;
        try {
          await page.setViewportSize({ width: 320, height: 740 });
          await page.goto(base + route, { waitUntil: "load" }); await settled(page);
          if (key === "Space") {
            route = "/music?mode=library&client=android&source=new%20current#new-position";
            await page.evaluate(route => history.replaceState(null, "", route), route);
          }
          const button = page.locator("#appStartupReload");
          assert.equal(await button.count(), 1, "startup recovery must expose one native reload control");
          await button.focus();
          const before = documentReads(route); failurePath = "";
          reload = hold(url => url.pathname === "/music");
          const navigated = page.waitForNavigation({ waitUntil: "load" });
          navigated.catch(() => {});
          await page.keyboard.press(key); await requested(reload);
          assert.equal(requests.filter(request => request.url.startsWith('/music')).at(-1).url, route.split('#')[0], 'startup reload must request the current query rather than the originally captured startup URL');
          await page.keyboard.press("Enter"); await page.keyboard.press("Space");
          assert.equal(documentReads(route), before + 1, "repeated native activation must start only one document reload");
          reload.release(); await navigated; await settled(page);
          await page.locator(".music-layout").waitFor();
          assert.equal(documentReads(route), before + 1, "a busy recovery control must not schedule another reload after document arrival");
          assert.equal(await page.evaluate(() => window.__startupInitialHref), base + route, "reloading startup must preserve the current exact path, query, and fragment before ordinary host canonicalization");
          assert.equal(await page.locator("#appStartupNotice").count(), 0);
          assert.deepEqual(page.startupErrors, []);
        } finally { reload?.release(); await page.close(); pages.delete(page); failurePath = ""; }
      }
    });
    await run("bootstrap normal music startup remains usable with failed optional styles", async () => {
      for (const styleFailure of [false, true]) {
        failurePath = styleFailure ? "/css/foundation.css" : "";
        const page = await newPage();
        try {
          await page.goto(`${base}/music?mode=library`, { waitUntil: "load" }); await settled(page); await page.locator(".music-layout").waitFor();
          assert.equal(await page.locator('#appStartupNotice[role="alert"]').count(), 0, "an optional stylesheet failure must not become a fatal module failure");
          assert.equal(await page.locator("#appStartupNotice").count(), Number(styleFailure), "only an actual stylesheet failure should show a nonfatal startup notice");
          if (styleFailure) assert.equal(await page.locator("#appStartupNotice").getAttribute("role"), "status");
          assert.deepEqual(page.startupErrors, []);
        } finally { await page.close(); pages.delete(page); failurePath = ""; }
      }
    });
    assert(checks > 0, `no bootstrap cases matched ${casePattern}`);
    assert.deepEqual(unexpected, [], "the private bootstrap fixture must model every API it uses");
    assert(requests.every(request => request.method === "GET"));
    console.log(`Web bootstrap recovery passed (${checks} private Chromium behavior families)`);
    return { checks };
  } finally {
    for (const gate of held) gate.release();
    for (const page of pages) await page.close().catch(() => {});
    if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
  async function newPage() {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); pages.add(page);
    page.startupErrors = []; page.resourceFailures = [];
    await page.addInitScript(() => { window.__startupInitialHref = location.href; });
    page.on("pageerror", error => page.startupErrors.push(error.message));
    page.on("requestfailed", request => page.resourceFailures.push({ url: new URL(request.url()).pathname, error: request.failure()?.errorText }));
    await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    return page;
  }
  function hold(match) {
    let release, requestedResolve; const gate = { match, used: false, promise: new Promise(resolve => { release = resolve; }), requested: new Promise(resolve => { requestedResolve = resolve; }), release, requestedResolve };
    held.add(gate); return gate;
  }
  async function requested(gate) { let timer; try { await Promise.race([gate.requested, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("held bootstrap request did not start")), 5000); })]); } finally { clearTimeout(timer); } }
  function documentReads(route) { return requests.filter(request => request.url === route.split("#")[0]).length; }
  async function settled(page) { await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading") && !document.documentElement.classList.contains("app-styles-loading"), null, { timeout: 5000 }); await tick(page); }
  async function snapshot(page) {
    const value = await page.evaluate(() => ({
      moduleLoading: document.documentElement.classList.contains("app-module-loading"), classes: document.documentElement.className,
      title: document.title,
      retryCount: [...document.querySelectorAll("button")].filter(button => /重新加载|重试加载|重新载入/.test(button.textContent) && button.getClientRects().length).length,
      alertCount: [...document.querySelectorAll('[role="alert"]')].filter(node => node.getClientRects().length).length,
      body: document.body.innerText.slice(0, 1600), main: document.querySelector("#workGrid")?.innerHTML.slice(0, 800)
    }));
    return { ...value, pageerrors: page.startupErrors, requestfailed: page.resourceFailures };
  }
}
function send(res, body, type, status = 200) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); }
async function tick(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const casePattern = process.argv.find(value => value.startsWith("--case="))?.slice(7) || "";
  await runWebBootstrapFixture({ casePattern, screenshots: process.argv.includes("--screenshots") });
}
