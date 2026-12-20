import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(project, "public");
const result = await build({ entryPoints: [path.join(publicRoot, "short-video-app.js")], bundle: true, write: false,
  format: "esm", platform: "browser", target: ["chrome110"], charset: "utf8", legalComments: "none",
  plugins: [{ name: "author-fixture", setup(builder) {
    builder.onLoad({ filter: /short-video-app\.js$/ }, async ({ path: file }) => {
      let source = await fs.promises.readFile(file, "utf8");
      const marker = "async function applyShortVideoRoute(route) {";
      source = source.replace(marker, `globalThis.__authorFixture = { state, page: shortVideoPage };\n${marker}`);
      return { contents: source, loader: "js", resolveDir: path.dirname(file) };
    });
  } }] });

const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
assert(executablePath, "private Chromium requires Chrome or Edge");
const sessions = new Map(), unexpected = [];
let browser, base, sequence = 0;
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://fixture");
    const session = sessions.get(req.headers["x-author-fixture"]);
    const send = (body, type = "application/json", status = 200) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body);
    };
    if (url.pathname.startsWith("/api/")) {
      assert(session, "every private API belongs to a synthetic session");
      assert.equal(req.method, "GET", "synthetic browsing is read-only");
      session.requests.push(url.pathname + url.search);
      const gate = session.gates.find(gate => !gate.used && url.pathname === gate.pathname);
      if (gate) { gate.used = true; gate.url = url; gate.respond = (body, status = 200) => send(JSON.stringify(body), "application/json", status); return; }
      return send(JSON.stringify(api(session, url)));
    }
    if (url.pathname.startsWith("/short-videos")) return send(await fs.promises.readFile(path.join(publicRoot, "index.html")), "text/html");
    if (url.pathname === "/short-video-app.min.js" && session?.version !== "disk") return send(result.outputFiles[0].text, "text/javascript");
    if (url.pathname.startsWith("/synthetic/")) {
      if (session) session.images.push(url.pathname);
      return send('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="160" height="160" fill="#477f72"/><circle cx="80" cy="65" r="30" fill="#efe4ce"/></svg>', "image/svg+xml");
    }
    if (url.pathname === "/favicon.ico") return send("", "image/x-icon", 204);
    const file = path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
    assert(file.startsWith(`${publicRoot}${path.sep}`), "private static stays under public");
    return send(await fs.promises.readFile(file), file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream");
  } catch (error) {
    unexpected.push(`${req.url}: ${error.message}`);
    if (!res.destroyed) { res.writeHead(500); res.end(error.message); }
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
base = `http://127.0.0.1:${server.address().port}`;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  for (const scenario of [ordinary, sorting, controls, ownership]) await run(scenario);
  await recovery();
  await returnHome();
  const scale = await measureScale();
  const retained = await retention();
  const entry = await diskSmoke();
  assert.deepEqual(unexpected, [], "private entry does not contact unconfigured APIs or throw");
  console.log(JSON.stringify({ fixture: "web-short-video-author-rendering", scale, retained, entry }, null, 2));
} finally {
  await browser?.close();
  for (const session of sessions.values()) for (const gate of session.gates) if (gate.respond && !gate.done) gate.respond({ authors: [], total: 0, hasMore: false });
  await new Promise(resolve => server.close(resolve));
}

function author(index, overrides = {}) {
  // Followed order deliberately disagrees with count/name sorting. The same
  // rows exercise both server-order following and globally sorted authors.
  return { secUid: `author-${index}`, name: `作者 ${String(index).padStart(4, "0")}`, count: 1000 + (index * 37 % 173),
    likedCount: index % 7, avatarUrl: `/synthetic/avatar-${index}.svg`, following: true,
    accountStatus: "active", accountStatusReason: "", ...overrides };
}
function range(start, count) { return Array.from({ length: count }, (_, index) => author(start + index)); }
function api(session, url) {
  if (url.pathname === "/api/modules") return { modules: [{ id: "short-videos", title: "短视频", order: 50, client: { web: { href: "/short-videos", view: "shortVideos" } } }] };
  if (url.pathname === "/api/short-videos/collections") return { collections: [], total: 0 };
  if (url.pathname === "/api/short-videos/summary") return { totals: { videos: 18000, authors: 1200, bytes: 64000000, durationMs: 3600000 }, sources: [], authors: [] };
  if (url.pathname === "/api/short-videos/authors/resolve") return { author: session.rows.find(row => row.secUid === url.searchParams.get("mention")) || null };
  if (url.pathname === "/api/short-videos/authors") {
    const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit") || 96);
    const rows = session.rows;
    return { authors: rows.slice(offset, offset + limit), total: rows.length, scopeTotal: rows.length + 13,
      unlikedTotal: 17, bannedTotal: 2, hasMore: offset + limit < rows.length };
  }
  if (url.pathname === "/api/short-videos") return { videos: [], total: 0, hasMore: false, authors: [], source: url.searchParams.get("source") || "all" };
  if (/^\/api\/short-videos\/authors\/[^/]+\/collector$/.test(url.pathname)) return { profile: null, jobs: [], running: false };
  assert.fail(`Unexpected private API ${url.pathname}`);
}
async function open(version, source = "following", rows = range(0, 1200)) {
  const id = `s${++sequence}`;
  const session = { version, rows, requests: [], images: [], gates: [] };
  sessions.set(id, session);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { "x-author-fixture": id }, serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", error => unexpected.push(error.message));
  await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "2g" } });
  });
  await page.goto(`${base}/short-videos?source=${source}`, { waitUntil: "networkidle" });
  if (version !== "disk") await page.waitForFunction(() => window.__authorFixture?.state.routeReady);
  if (rows.length) await page.locator(".short-video-author-index-card").first().waitFor();
  else await page.locator(".short-video-author-index-status").first().waitFor();
  await settle(page);
  return { page, context, session };
}
async function run(scenario) {
  const env = await open("current");
  try { return await scenario(env); } finally { await env.context.close(); }
}
async function settle(page) {
  await page.evaluate(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
}
async function idle(page) {
  await page.waitForFunction(() => { const view = window.__authorFixture?.state.shortVideo; return view && !view.loading && !view.authorLoadingMore; });
  await settle(page);
}
async function append(page) {
  await page.evaluate(() => __authorFixture.page.loadVideos({ append: true, skipRoute: true }));
  await idle(page);
}
async function snapshot(page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll(".short-video-author-index-card")].map(card => ({
      id: card.querySelector("button").dataset.shortVideoAuthorId || ""
    }));
    return { state: __authorFixture.state.shortVideo, cards, route: location.pathname };
  });
}
function hold(session, pathname = "/api/short-videos/authors") { const gate = { pathname, used: false, done: false }; session.gates.push(gate); return gate; }
async function waitGate(gate) { for (let i = 0; i < 100 && !gate.respond; i++) await new Promise(resolve => setTimeout(resolve, 20)); assert(gate.respond, "actual request reached synthetic response gate"); }
function release(gate, body, status = 200) { gate.done = true; gate.respond(body, status); }
async function ordinary({ page, session }) {
  assert.deepEqual((await snapshot(page)).cards.map(card => card.id), range(0, 96).map(row => row.secUid), "following preserves server order even when counts are nonmonotonic");
  await append(page);
  const gate = hold(session);
  const pending = append(page); await waitGate(gate);
  release(gate, { authors: [...range(0, 2), ...range(192, 4)], total: 1200, scopeTotal: 1213, unlikedTotal: 17, bannedTotal: 2, hasMore: true });
  await pending;
  assert.equal((await snapshot(page)).cards.length, 196, "duplicate keys do not create duplicate authors");
  const eof = hold(session); const last = append(page); await waitGate(eof);
  release(eof, { authors: [], total: 196, hasMore: false }); await last;
  assert.equal((await snapshot(page)).state.authorScopeTotal, 196);
}
async function sorting({ page, session }) {
  await page.evaluate(() => { __authorFixture.state.shortVideo.source = "authors"; return __authorFixture.page.loadVideos({ skipRoute: true }); }); await idle(page);
  const gate = hold(session), pending = append(page); await waitGate(gate);
  release(gate, { authors: [author(9900, { name: "顶端", count: 99999 }), author(9901, { name: "阿", count: 3000 }), author(9902, { name: "啊", count: 3000 })], total: 99, hasMore: false });
  await pending;
  const { cards, state } = await snapshot(page);
  assert.equal(cards[0].id, "author-9900", "new higher count sorts ahead of retained rows");
  const expected = [...state.authors].sort((a, b) => Number(b.count || 0) - Number(a.count || 0) || a.name.localeCompare(b.name, "zh-CN")).map(row => row.secUid);
  assert.deepEqual(cards.map(row => row.id), expected, "ties use actual zh-CN name comparator");
}
async function controls({ page, session }) {
  await page.locator('select[aria-label="我的关注排序"]').selectOption("count"); await idle(page);
  assert.equal(new URL(session.requests.filter(value => value.startsWith("/api/short-videos/authors?")).at(-1), base).searchParams.get("sort"), "count");
  await page.locator(".short-video-following-unliked").click(); await idle(page);
  assert.equal((await snapshot(page)).state.authorFilter, "unliked");
  // Real native scroll invokes the actual listener and its actual showError.
  const fail = hold(session);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await waitGate(fail);
  release(fail, { error: "synthetic append failure" }, 503); await idle(page);
  assert.equal((await snapshot(page)).state.status, "synthetic append failure");
  await page.evaluate(() => { scrollTo(0, 0); }); await settle(page);
  const retry = hold(session);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await waitGate(retry);
  assert.equal(retry.url.searchParams.get("offset"), "96", "ordinary append failure retains its accepted scope offset");
  release(retry, api(session, retry.url)); await idle(page);
  assert.equal((await snapshot(page)).cards.length, 192, "append failure retries from the unchanged offset");
}
async function ownership({ page, session }) {
  const gate = hold(session), pending = append(page); await waitGate(gate);
  await page.locator('.short-video-source-tab').filter({ hasText: /^作者$/ }).click(); await idle(page);
  release(gate, { authors: [author(8888)], total: 1, hasMore: false }); await pending;
  assert(!(await snapshot(page)).cards.some(card => card.id === "author-8888"), "old source response cannot change current authors");
  await append(page);
  await page.locator(".short-video-author-index-card-main").first().click(); await idle(page);
  assert.match((await snapshot(page)).route, /\/short-videos\/authors\/author-/);
  await page.goBack(); await idle(page);
  assert.equal((await snapshot(page)).cards.length, 192, "Back restores the loaded author window");
}
async function returnHome() {
  const { page, context, session } = await open("current", "authors");
  try {
    await page.locator(".short-video-author-index-card-main").first().click();
    await idle(page);
    for (const fromDirectLink of [false, true]) {
      if (fromDirectLink) {
        await page.goto(`${base}/short-videos/authors/author-0?source=posts&deleted=1&q=test&sort=likes`);
        await page.waitForFunction(() => window.__authorFixture?.state.routeReady);
      }
      const button = page.getByRole("button", { name: "返回主页", exact: true });
      const requestStart = session.requests.length;
      const timeOrigin = await page.evaluate(() => performance.timeOrigin);
      await button.click();
      await page.waitForURL(`${base}/short-videos`);
      await idle(page);
      assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin, "Home reuses the current document");
      assert.equal(await page.locator(".short-video-author-page-head").count(), 0);
      const requests = session.requests.slice(requestStart).map(value => new URL(value, base));
      assert(!requests.some(url => url.pathname === "/api/short-videos/authors"), "Home does not reload the author index");
      const feed = requests.find(url => url.pathname === "/api/short-videos");
      assert.equal(feed?.searchParams.get("source"), "liked");
      assert(!["author", "q", "deleted"].some(key => feed.searchParams.has(key)), "author filters do not follow the user to Home");
    }
  } finally { await context.close(); }
}
async function recovery() {
  for (const oldCount of [96, 0]) {
    const { page, context, session } = await open("current", "following", range(0, oldCount));
    try {
      assert.equal((await snapshot(page)).state.authorHasMore, false, "old scope is already at EOF");
      const gate = hold(session);
      if (oldCount) await page.locator('select[aria-label="我的关注排序"]').selectOption("count");
      else {
        // Use the actual author-index form (suggestions are disabled by the
        // product), including its commit/search/load/showError chain.
        await page.locator('input[aria-label="搜索我的关注作者"]').fill("Fresh");
        await page.locator('input[aria-label="搜索我的关注作者"]').press("Enter");
      }
      await waitGate(gate);
      assert.equal(gate.url.searchParams.get("offset"), "0");
      if (!oldCount) assert.equal(gate.url.searchParams.get("q"), "Fresh");
      release(gate, { error: "new scope first page failed" }, 503); await idle(page);
      const retry = page.locator("button.short-video-author-index-more"); await retry.waitFor();
      const count = session.requests.length;
      await page.evaluate(() => { scrollTo(0, document.documentElement.scrollHeight); dispatchEvent(new Event("scroll")); }); await settle(page);
      assert.equal(session.requests.length, count, "failed first page does not auto-retry on scrolling");
      const failedAgain = hold(session); await retry.click(); await waitGate(failedAgain);
      assert.equal(failedAgain.url.searchParams.get("offset"), "0", "repeated first-page failure never appends the old scope");
      release(failedAgain, { error: "first page failed again" }, 503); await idle(page);
      const fresh = range(oldCount ? 5000 : 6000, 96).map(row => oldCount ? row : { ...row, name: `Fresh ${row.name}` }); session.rows = fresh;
      await retry.click(); await idle(page);
      const request = new URL(session.requests.filter(value => value.startsWith("/api/short-videos/authors?")).at(-1), base);
      assert.equal(request.searchParams.get("offset"), "0", "failed scope retries first page, independent of old EOF/empty state");
      assert.deepEqual((await snapshot(page)).cards.map(card => card.id), fresh.map(row => row.secUid), "successful retry replaces all old-scope IDs");
    } finally { await context.close(); }
  }
}
async function measureScale() {
  const { page, context } = await open("current");
  try {
    for (let i = 0; i < 10; i++) await append(page);
    const cards = await page.locator(".short-video-author-index-card").count();
    assert.equal(cards, 1056);
    return { cards };
  } finally { await context.close(); }
}
async function decodeVisible(page) {
  await page.waitForFunction(() => [...document.querySelectorAll(".short-video-author-index-card img")].filter(image => {
    const box = image.getBoundingClientRect(); return box.top < innerHeight && box.bottom > 0;
  }).every(image => image.getAttribute("src") && image.complete && image.naturalWidth > 0));
  return page.evaluate(async () => {
    const images = [...document.querySelectorAll(".short-video-author-index-card img")].filter(image => { const box = image.getBoundingClientRect(); return box.top < innerHeight && box.bottom > 0; });
    await Promise.all(images.map(image => image.decode())); return images.length;
  });
}
async function retention() {
  const { page, context, session } = await open("current");
  try {
    const decoded = await decodeVisible(page); assert(decoded > 0, "native visible avatars really decoded");
    await page.evaluate(() => {
      window.__remembered = { wrap: document.querySelector(".short-video-author-index"), card: document.querySelector(".short-video-author-index-card"),
        image: document.querySelector(".short-video-author-index-card img"), button: document.querySelector(".short-video-author-index-card-main"), toolbar: document.querySelector(".short-video-home-toolbar") };
    }); await settle(page);
    await append(page);
    const retained = await page.evaluate(() => ({ wrap: __remembered.wrap === document.querySelector(".short-video-author-index"),
      card: __remembered.card === document.querySelector(".short-video-author-index-card"), image: __remembered.image === document.querySelector(".short-video-author-index-card img"),
      decoded: __remembered.image.complete && __remembered.image.naturalWidth > 0 }));
    assert.deepEqual(retained, { wrap: true, card: true, image: true, decoded: true });
    // Connected shell may remain while its source owner changes. Retired card
    // events must not open an author or issue any API work in the new scope.
    await page.locator('.short-video-source-tab').filter({ hasText: /^作者$/ }).click(); await idle(page);
    const beforeRequests = session.requests.length, beforeRoute = page.url();
    await page.evaluate(() => __remembered.button.click()); await settle(page);
    assert.equal(page.url(), beforeRoute); assert.equal(session.requests.length, beforeRequests);
    return { visibleDecodedAvatars: decoded, ...retained };
  } finally { await context.close(); }
}
async function diskSmoke() {
  const { page, context, session } = await open("disk");
  try {
    const decoded = await decodeVisible(page); assert(decoded > 0);
    await page.evaluate(() => { window.__diskFirst = document.querySelector(".short-video-author-index-card img"); scrollTo(0, document.documentElement.scrollHeight); });
    await page.waitForFunction(() => document.querySelectorAll(".short-video-author-index-card").length >= 192);
    await settle(page);
    assert(session.requests.some(value => value.includes("/authors?") && value.includes("offset=96")), "unmodified actual index and on-disk entry wire native append");
    assert(await page.evaluate(() => __diskFirst === document.querySelector(".short-video-author-index-card img")), "on-disk bundle retains the decoded initial avatar node");
    return { cards: await page.locator(".short-video-author-index-card").count(), decoded, authorRequests: session.requests.filter(value => value.startsWith("/api/short-videos/authors?")).length };
  } finally { await context.close(); }
}
