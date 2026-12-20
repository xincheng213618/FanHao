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
let source = fs.readFileSync(path.join(androidRoot, "platform/content-index/channel-views.js"), "utf8");
const returnMarker = "    deactivate: () => {";
assert.equal(source.split(returnMarker).length, 2);
source = source.replace(returnMarker, "    diagnostics: () => ({ state: channelPageState }),\n" + returnMarker);
const requests = [], unexpected = [], faults = [];
let oracle = null, checks = 0, browser, offlineOffset;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture"), key = `${url.pathname}${url.search}`;
  requests.push(key);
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
    return send(res, url.pathname === "/android/platform/content-index/channel-views.js" ? source : await fs.promises.readFile(target), target.endsWith(".js") ? "text/javascript" : "text/css");
  } catch (error) { unexpected.push(`${key}: ${error.message}`); if (!res.destroyed) { res.writeHead(500); res.end(error.message); } }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const run = async (name, task) => { if (caseFilter && !name.includes(caseFilter)) return; await task(); checks++; console.log(`PASS ${name}`); };
try {
  browser = await chromium.launch({ executablePath, headless: true });
  for (const ownerState of ['account', 'guest-changed', 'pending', 'unknown']) await run(`aggregate cache ${ownerState}: capped complete prefix survives cold offline with its owner`, async () => {
    oracle = createChannelOracle({ count: 6100, maxItemLimit: 5000 });
    const start = requests.length;
    let page;
    const aggregate = '/api/image-library/items?mode=photo&limit=6000&offset=0&sort=updated';
    try {
      page = await newPage({ count: 6000, ownerState });
      await page.waitForFunction(() => !fixture.pending && fixture.data()?.rawLoaded === 6000);
      await page.waitForFunction(async () => (await fixture.readCache(fixture.initialSource, '/api/image-library/items?mode=photo&limit=1000&offset=5000&sort=updated'))?.payload?.items?.length === 1000); await frames(page);
      const cached = await page.evaluate(async path => { const entry = await fixture.readCache(fixture.initialSource, path); return entry ? { rows: entry.payload.items.length, raw: entry.payload.rawLoaded, owner: entry.accountOwner, bytes: entry.bytes } : null; }, aggregate);
      assert.equal(cached?.rows, 6000, 'confirmed-owner complete prefix must have its original aggregate cache key'); assert.equal(cached.raw, 6000);
      assert.equal(cached.owner, ownerState === 'guest-changed' ? 'guest' : 'account:fixture-one');
      const authRequests = requests.slice(start).filter(value => value.includes('/api/auth/status'));
      assert.equal(authRequests.length, ['pending', 'unknown'].includes(ownerState) ? 1 : 0, 'known owners need no additional status request');
      offlineOffset = 0; await page.evaluate(() => fixture.restart());
      await page.waitForFunction(() => fixture.data()?.rawLoaded === 6000); await page.waitForFunction(() => !fixture.pending);
      assert.equal(await page.locator('.channel-card').count(), 6000);
      console.log(JSON.stringify({ kind: 'owned-aggregate-cache', ownerState, cached, coldRows: 6000, authRequests: authRequests.length }));
    } finally { oracle = null; await page?.close(); }
  });
  for (const ownerState of ['guest', 'account', 'guest-changed']) await run(`aggregate rebase ${ownerState}: complete canonical prefix and raw tail keep separate cold cache keys`, async () => {
    oracle = createChannelOracle({ count: 6100, maxItemLimit: 5000 }); let page;
    const aggregate = '/api/image-library/items?mode=photo&limit=6048&offset=0&sort=updated';
    try {
      page = await newPage({ count: 6000, ownerState }); oracle.reorder('O24');
      await page.evaluate(() => document.querySelector('.channel-more').click()); await page.waitForFunction(() => !fixture.pending && fixture.data()?.rawLoaded === 6048);
      await page.waitForFunction(async () => (await fixture.readCache(fixture.initialSource, '/api/image-library/items?mode=photo&limit=1048&offset=5000&sort=updated'))?.payload?.items?.length === 1048); await frames(page);
      const cached = await page.evaluate(async path => { const aggregate = await fixture.readCache(fixture.initialSource, path), raw = await fixture.readCache(fixture.initialSource, '/api/image-library/items?mode=photo&limit=48&offset=6000&sort=updated'); return { aggregate: aggregate?.payload?.items?.map(value => value.id) || null, rawRows: raw?.payload?.items?.length, revision: aggregate?.payload?.listRevision }; }, aggregate);
      assert.equal(cached.aggregate?.length, 6048, 'successful rebase must publish a complete canonical offset-zero cache'); assert.equal(cached.rawRows, 48, 'append cache key must retain only its raw page');
      const currentIds = await page.evaluate(() => fixture.data().items.map(value => value.id)); assert.deepEqual(cached.aggregate, currentIds);
      offlineOffset = 0; await page.evaluate(() => fixture.restart());
      await page.waitForFunction(() => fixture.data()?.rawLoaded === 6048); await page.waitForFunction(() => !fixture.pending);
      assert.deepEqual(await page.evaluate(() => fixture.data().items.map(value => value.id)), currentIds); assert.equal(await page.locator('.channel-card').count(), 6048);
    } finally { oracle = null; await page?.close(); }
  });
  for (const ownerState of ['account', 'guest-changed']) await run(`aggregate failure ${ownerState}: failed capped tail keeps only its readable owner prefix`, async () => {
    oracle = createChannelOracle({ count: 6000, maxItemLimit: 5000 }); let page;
    const aggregate = '/api/image-library/items?mode=photo&limit=6000&offset=0&sort=updated';
    try {
      offlineOffset = 5000; page = await newPage({ count: 6000, ownerState });
      assert.equal(await page.evaluate(async path => !!(await fixture.readCache(fixture.initialSource, path)), aggregate), false, 'failed prefix must never publish an aggregate');
      offlineOffset = 0; await page.evaluate(() => fixture.restart());
      await page.waitForFunction(() => fixture.data()?.rawLoaded === 5000); await page.waitForFunction(() => !fixture.pending);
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
      const start = requests.length; await page.evaluate(() => document.querySelector('.channel-more').click());
      await page.waitForFunction(() => !fixture.pending); await frames(page);
      const urls = requests.slice(start).filter(value => value.includes('/api/image-library/items')); assert.equal(urls.length, changed ? 2 : 1); assert.equal(new URL(urls[0], base).searchParams.get('limit'), '48');
      if (changed) { assert.equal(new URL(urls[1], base).searchParams.get('offset'), '0'); assert.equal(new URL(urls[1], base).searchParams.get('limit'), '1048'); assert.deepEqual(await page.evaluate(() => fixture.data().items.map(value => value.id)), latest.items.map(value => value.id)); }
    } finally { await page?.close(); oracle = null; owner.close(); }
  });
  await run("cold offline 6000 reload recovers complete real IndexedDB aggregate", async () => {
    oracle = createChannelOracle({ count: 6000, maxItemLimit: 5000 }); const page = await newPage({ count: 6000 });
    try {
      await page.waitForFunction(async () => (await fixture.readCache(fixture.initialSource, '/api/image-library/items?mode=photo&limit=6000&offset=0&sort=updated'))?.payload?.items?.length === 6000);
      offlineOffset = 0; await page.evaluate(() => fixture.restart());
      await page.waitForFunction(() => fixture.data()?.rawLoaded === 6000 && document.querySelectorAll('.channel-card').length === 6000); await page.waitForFunction(() => !fixture.pending);
      assert.equal(await page.locator('.channel-card').count(), 6000); assert.equal(await page.evaluate(() => fixture.data().items.length), 6000);
    } finally { oracle = null; await page.close(); }
  });
  await run("first segmented tail failure survives cold cached-prefix reload and manual completion", async () => {
    oracle = createChannelOracle({ count: 6000, maxItemLimit: 5000 }); offlineOffset = 5000;
    const page = await newPage({ count: 6000 });
    try {
      await page.waitForFunction(async () => (await fixture.readCache(fixture.initialSource, '/api/image-library/items?mode=photo&limit=5000&offset=0&sort=updated'))?.payload?.items?.length === 5000);
      offlineOffset = 0; await page.evaluate(() => fixture.restart()); await page.waitForFunction(() => fixture.data()?.rawLoaded === 5000 && document.querySelectorAll('.channel-card').length === 5000); await page.waitForFunction(() => !fixture.pending);
      assert(await page.locator('.channel-more').count() > 0, 'readable first segment must offer manual completion');
      await page.evaluate(() => document.querySelector('.channel-more').click()); await page.waitForFunction(() => !fixture.pending && fixture.data()?.rawLoaded === 6000); assert.equal(await page.locator('.channel-card').count(), 6000); assert.equal(await page.locator('.channel-more').count(), 0);
      const path = requests.findLast(value => value.includes("/api/image-library/items") && new URL(value, base).searchParams.get("offset") === "5000").replace("/source-one", "");
      await page.waitForFunction(async path => (await fixture.readCache(fixture.initialSource, path))?.payload?.items?.length === 1000, path);
    } finally { oracle = null; await page.close(); }
  });
  assert.equal(unexpected.length, 0, unexpected.join('\n')); assert.equal(faults.length, 0, faults.join('\n')); assert(checks > 0, 'case filter matched no checks');
  console.log(`Android actual channel rendering: ${checks} cases PASS`);
} finally {
  if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
function send(res, data, type) { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(data); }
function json(res, data, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function newPage({ mode = 'photo', count = 24, sort = 'updated', tvView = 'series', ownerState = 'guest' } = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } }); page.on('pageerror', error => faults.push(error.message)); await restrictPrivateNetwork(page, base, unexpected);
  await page.goto(`${base}/probe?${new URLSearchParams({ mode, count, sort, tvView, ownerState })}`); await page.waitForFunction(() => Boolean(window.fixture));
  await page.waitForFunction(() => !fixture.pending && fixture.data()?.items.length > 0); await page.waitForFunction(() => document.querySelector('.channel-card img')?.naturalWidth > 0); await frames(page); return page;
}
function harness(url) {
  return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><link rel=stylesheet href=/android/styles.css><body class="standalone-module-view"><main class=content-panel id=contentPanel><div id=viewKicker></div><h1 id=viewTitle></h1><div id=viewMeta></div><div id=viewContent></div></main><script type=module>
import{createChannelViews}from'/android/platform/content-index/channel-views.js';import{readCachedJson}from'/android/js/cache.js';import{setAccountOwner}from'/android/js/account-owner.js';import{installServerAuthentication}from'/android/js/server-auth.js';
const els=Object.fromEntries(['viewContent','viewTitle','viewKicker','viewMeta','contentPanel'].map(key=>[key,document.getElementById(key)]));
let source=location.origin+'/source-one',limit=${Number(url.searchParams.get('count') || 24)},params=${JSON.stringify({ mode: url.searchParams.get('mode') || 'photo', photoView: 'albums', sort: url.searchParams.get('sort') || 'updated', tvView: url.searchParams.get('tvView') || 'series' })},controller=new AbortController(),navigation=0,pending=0;const clicks=[];
const ownerState=${JSON.stringify(url.searchParams.get('ownerState') || 'guest')};if(ownerState==='account')setAccountOwner(source,'account:fixture-one');if(ownerState==='guest-changed'){setAccountOwner(source,'account:fixture-one');setAccountOwner(source,'guest');}if(ownerState.startsWith('pending')||ownerState.startsWith('unknown')){if(ownerState.startsWith('pending'))setAccountOwner(source,'pending');window.Capacitor={Plugins:{FanHaoAuth:{getSession:()=>Promise.resolve({token:'usr.private-fixture-token'})}}};installServerAuthentication(()=>source);}
const render=()=>{const owned=navigation,active=()=>owned===navigation;active.signal=controller.signal;pending++;return views.renderChannel(params,active).finally(()=>pending--);};
const createViews=()=>createChannelViews({els,getActiveUrl:()=>source,getChannelLimit:()=>limit,increaseChannelLimit:value=>limit+=value,openInLibrary:(mode,id)=>clicks.push({mode,id}),showPhotoDetail:id=>clicks.push({mode:'photo',id}),showMediaDetail:id=>clicks.push({mode:'media',id}),openMediaSearch:()=>clicks.push({mode:'search'}),setActiveBottom:()=>{},renderCurrentView:render});let views=createViews();
window.fixture={initialSource:source,readCache:readCachedJson,data:()=>views.diagnostics().state?.data,get pending(){return pending>0},restart(){controller.abort();controller=new AbortController();navigation++;views.deactivate();views=createViews();void render();}};void render();
</script>`;
}
