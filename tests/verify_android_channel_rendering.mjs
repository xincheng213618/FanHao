import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createChannelOracle, createMetadataChannelOracle, restrictPrivateNetwork } from "./fixtures/image-library-channel-server.mjs";

// Long-term actual-factory browser regression. CSS, cache, image and auto-load
// imports are the complete current Android cascade. Only DTOs/SVGs are private.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const androidRoot = path.join(root, "android-client/www");
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
assert(executablePath, "Chrome or Edge required for the private Android fixture");
const caseFilter = process.argv.find(value => value.startsWith("--case="))?.slice(7) || "";
const unexpected = [], faults = [];
let oracle = null, checks = 0, browser, offlineOffset;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture"), key = `${url.pathname}${url.search}`;
  try {
    if (url.pathname.endsWith("/api/image-library/items") && Number(url.searchParams.get("offset") || 0) === offlineOffset) {
      offlineOffset = undefined;
      return json(res, { error: "controlled offline" }, 503);
    }
    if (url.pathname === "/probe") return send(res, harness(url), "text/html");
    const apiPath = url.pathname.replace(/^\/source-(?:one|two)/, "");
    if (apiPath === "/api/auth/status") return json(res, { authenticated: true, user: { id: "fixture-one" } });
    if (apiPath === "/api/image-library/items") { if (req.headers.authorization === 'Bearer usr.private-fixture-token') res.setHeader('X-FanHao-Account-Owner', 'account:fixture-one'); return json(res, oracle.payload(url)); }
    if (apiPath === "/api/manga/tasks") return json(res, { jobs: [] });
    if (apiPath.startsWith("/synthetic/") || /^\/media\/(?:movie-cover|tv-series-cover|gallery-media-cover)\//.test(apiPath)) return send(res, '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#719284"/></svg>', "image/svg+xml");
    if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    if (!url.pathname.startsWith("/android/")) throw new Error("unmodelled private route");
    const target = path.resolve(androidRoot, url.pathname.slice("/android/".length));
    assert(target.startsWith(`${androidRoot}${path.sep}`));
    return send(res, await fs.promises.readFile(target), target.endsWith(".js") ? "text/javascript" : "text/css");
  } catch (error) { unexpected.push(`${key}: ${error.message}`); if (!res.destroyed) { res.writeHead(500); res.end(error.message); } }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const run = async (name, task) => { if (caseFilter && !name.includes(caseFilter)) return; await task(); checks++; console.log(`PASS ${name}`); };
try {
  browser = await chromium.launch({ executablePath, headless: true });
  for (const ownerState of ['account', 'guest-changed', 'pending', 'unknown']) await run(`aggregate cache ${ownerState}: capped complete prefix survives cold offline with its owner`, async () => {
    oracle = createChannelOracle({ count: 6100, maxItemLimit: 5000 });
    let page;
    const aggregate = '/api/image-library/items?mode=photo&limit=6000&offset=0&sort=updated';
    try {
      page = await newPage({ count: 6000, ownerState });
      await page.waitForFunction(async path => (await fixture.readCache(fixture.initialSource, path))?.payload?.items?.length === 6000, aggregate);
      const owner = await page.evaluate(async path => (await fixture.readCache(fixture.initialSource, path)).accountOwner, aggregate);
      assert.equal(owner, ownerState === 'guest-changed' ? 'guest' : 'account:fixture-one');
      offlineOffset = 0; await page.evaluate(() => fixture.restart());
      assert.equal(await page.locator('.channel-card').count(), 6000);
    } finally { oracle = null; await page?.close(); }
  });
  await run("reordered photo albums survive offline reload", async () => {
    oracle = createChannelOracle({ count: 6100, maxItemLimit: 5000 }); let page;
    try {
      page = await newPage({ count: 6000 });
      const displaced = oracle.payload().items[23];
      oracle.reorder(displaced.id);
      await page.evaluate(() => document.querySelector('.channel-more').click());
      await page.waitForFunction(() => !fixture.pending);
      const titles = await page.locator('.channel-card strong').allTextContents();
      assert.equal(titles.length, 6048);
      assert(!titles.includes(displaced.title));
      offlineOffset = 0; await page.evaluate(() => fixture.restart());
      assert.deepEqual(await page.locator('.channel-card strong').allTextContents(), titles);
    } finally { oracle = null; await page?.close(); }
  });
  for (const ownerState of ['account', 'guest-changed']) await run(`aggregate failure ${ownerState}: failed capped tail keeps only its readable owner prefix`, async () => {
    oracle = createChannelOracle({ count: 6000, maxItemLimit: 5000 }); let page;
    const aggregate = '/api/image-library/items?mode=photo&limit=6000&offset=0&sort=updated';
    try {
      offlineOffset = 5000; page = await newPage({ count: 6000, ownerState });
      assert.equal(await page.evaluate(async path => !!(await fixture.readCache(fixture.initialSource, path)), aggregate), false, 'failed prefix must never publish an aggregate');
      offlineOffset = 0; await page.evaluate(() => fixture.restart());
      assert.equal(await page.locator('.channel-card').count(), 5000); assert(await page.locator('.channel-more').count() > 0);
    } finally { oracle = null; await page?.close(); }
  });
  for (const mode of ['movie', 'tv']) for (const mutation of ['cover', 'other-kind', 'metadata']) await run(`actual metadata ${mode} 1000: ${mutation} write owns only its query revision`, async () => {
    const owner = createMetadataChannelOracle({ mode, sort: 'rating' }); oracle = owner; let page;
    try {
      page = await newPage({ mode, count: 1000, sort: 'rating' }); const original = owner.payload({ limit: '1000' });
      if (mutation === 'cover') owner.coverWrite(); else if (mutation === 'other-kind') owner.otherKindWrite(); else owner.reorder(original.items[7].id);
      const latest = owner.payload({ limit: '1048' }), changed = mutation === 'metadata';
      if (!changed) { assert.deepEqual(latest.items.slice(0, 1000), original.items); assert.equal(latest.listRevision, original.listRevision); } else assert.notEqual(latest.listRevision, original.listRevision);
      await page.evaluate(() => document.querySelector('.channel-more').click());
      await page.waitForFunction(() => !fixture.pending);
      assert.deepEqual(await page.locator('.channel-card strong').allTextContents(), latest.items.map(item => item.title));
    } finally { await page?.close(); oracle = null; owner.close(); }
  });
  await run("first segmented tail failure survives cold cached-prefix reload and manual completion", async () => {
    oracle = createChannelOracle({ count: 6000, maxItemLimit: 5000 }); offlineOffset = 5000;
    const page = await newPage({ count: 6000 });
    try {
      await page.waitForFunction(async () => (await fixture.readCache(fixture.initialSource, '/api/image-library/items?mode=photo&limit=5000&offset=0&sort=updated'))?.payload?.items?.length === 5000);
      offlineOffset = 0; await page.evaluate(() => fixture.restart());
      assert.equal(await page.locator('.channel-card').count(), 5000);
      await page.evaluate(() => document.querySelector('.channel-more').click());
      await page.waitForFunction(() => !fixture.pending);
      assert.equal(await page.locator('.channel-card').count(), 6000);
    } finally { oracle = null; await page.close(); }
  });
  assert.equal(unexpected.length, 0, unexpected.join('\n')); assert.equal(faults.length, 0, faults.join('\n')); assert(checks > 0, 'case filter matched no checks');
  console.log(`Android actual channel rendering: ${checks} cases PASS`);
} finally {
  if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
function send(res, data, type) { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(data); }
function json(res, data, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
async function newPage({ mode = 'photo', count = 24, sort = 'updated', tvView = 'series', ownerState = 'guest' } = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } }); page.on('pageerror', error => faults.push(error.message)); await restrictPrivateNetwork(page, base, unexpected);
  await page.goto(`${base}/probe?${new URLSearchParams({ mode, count, sort, tvView, ownerState })}`); await page.waitForFunction(() => Boolean(window.fixture));
  await page.waitForFunction(() => !fixture.pending);
  return page;
}
function harness(url) {
  return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><link rel=stylesheet href=/android/styles.css><body class="standalone-module-view"><main class=content-panel id=contentPanel><div id=viewKicker></div><h1 id=viewTitle></h1><div id=viewMeta></div><div id=viewContent></div></main><script type=module>
import{createChannelViews}from'/android/platform/content-index/channel-views.js';import{readCachedJson}from'/android/js/cache.js';import{setAccountOwner}from'/android/js/account-owner.js';import{installServerAuthentication}from'/android/js/server-auth.js';
const els=Object.fromEntries(['viewContent','viewTitle','viewKicker','viewMeta','contentPanel'].map(key=>[key,document.getElementById(key)]));
let source=location.origin+'/source-one',limit=${Number(url.searchParams.get('count') || 24)},params=${JSON.stringify({ mode: url.searchParams.get('mode') || 'photo', photoView: 'albums', sort: url.searchParams.get('sort') || 'updated', tvView: url.searchParams.get('tvView') || 'series' })},controller=new AbortController(),navigation=0,pending=0;const clicks=[];
const ownerState=${JSON.stringify(url.searchParams.get('ownerState') || 'guest')};if(ownerState==='account')setAccountOwner(source,'account:fixture-one');if(ownerState==='guest-changed'){setAccountOwner(source,'account:fixture-one');setAccountOwner(source,'guest');}if(ownerState.startsWith('pending')||ownerState.startsWith('unknown')){if(ownerState.startsWith('pending'))setAccountOwner(source,'pending');window.Capacitor={Plugins:{FanHaoAuth:{getSession:()=>Promise.resolve({token:'usr.private-fixture-token'})}}};installServerAuthentication(()=>source);}
const render=()=>{const owned=navigation,active=()=>owned===navigation;active.signal=controller.signal;pending++;return views.renderChannel(params,active).finally(()=>pending--);};
const createViews=()=>createChannelViews({els,getActiveUrl:()=>source,getChannelLimit:()=>limit,increaseChannelLimit:value=>limit+=value,openInLibrary:(mode,id)=>clicks.push({mode,id}),showPhotoDetail:id=>clicks.push({mode:'photo',id}),showMediaDetail:id=>clicks.push({mode:'media',id}),openMediaSearch:()=>clicks.push({mode:'search'}),setActiveBottom:()=>{},renderCurrentView:render});let views=createViews();
window.fixture={initialSource:source,readCache:readCachedJson,get pending(){return pending>0},restart(){controller.abort();controller=new AbortController();navigation++;views.deactivate();views=createViews();return render();}};void render();
</script>`;
}
