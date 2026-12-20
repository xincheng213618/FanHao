import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createChannelOracle, createMetadataChannelOracle, restrictPrivateNetwork } from "./fixtures/image-library-channel-server.mjs";

// All DTOs and SVGs are generated on a random private loopback port. No media,
// database, credentials or production service is used.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");
const caseFilter = process.argv.find(value => value.startsWith("--case="))?.slice(7) || "";
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
assert(executablePath, "Chrome or Edge required for the private gallery fixture");
const item = (index, mode = "photo", extra = {}) => ({
  id: `I${index}`, type: mode === "photo" ? "photo" : mode === "manga" ? "manga" : "media",
  title: `Synthetic ${index}`, category: "fixture", subCategory: "fixture", personName: "Synthetic", mediaKind: "movie",
  size: 10000000, updatedAt: "2026-10-04", imageCount: 80, chapterCount: 2, coverUrl: `/synthetic/${index}.svg`,
  ...(mode === "media" || mode === "movie" ? { movieMetadata: { title: `Synthetic ${index}`, year: 2026, genres: ["Drama"], rating: 8.1, ratingCount: 1000 } } : {}), ...extra
});
const body = (count, offset = 0, mode = "photo", extra = {}) => ({ items: Array.from({ length: count }, (_, index) => item(offset + index + 1, mode)), total: 5000, facets: {}, stats: {}, ...extra });
const westernBody = (count, offset = 0, extra = {}) => ({
  ...body(count, offset, "western"), listRevision: "private-western-stable",
  items: Array.from({ length: count }, (_, index) => {
    const number = offset + index + 1, person = `Synthetic person ${number}`;
    return { ...item(number), id: person, type: "westernPerson", mediaKind: "western", title: person, personName: person,
      videoCount: 3, playableCount: 2, categories: [{ value: "fixture", count: 3 }], samples: [`Synthetic episode ${number}`] };
  }), ...extra
});
const held = new Set(), requests = [], faults = [], unexpected = [];
let browser, checks = 0, oracle = null, currentCase = '';
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture"), key = `${url.pathname}${url.search}`;
  requests.push(key);
  try {
    const gate = [...held].find(value => !value.used && value.match(url));
    if (gate) {
      gate.used = true; gate.url = key; gate.requestedResolve(); res.once("close", () => { gate.closed = true; });
      await gate.promise;
      if (res.destroyed) return;
      if (gate.error) { json(res, { error: gate.error }, 503); return; }
      if (gate.body) { json(res, gate.body); return; }
    }
    if (url.pathname === "/probe") { send(res, harness(url), "text/html"); return; }
    if (url.pathname === "/api/image-library/items") {
      const mode = url.searchParams.get("mode") || "photo", count = Number(url.searchParams.get("limit") || 80), offset = Number(url.searchParams.get("offset") || 0);
      const person = url.searchParams.get("person");
      json(res, oracle ? oracle.payload(url) : mode === "western" && !person ? westernBody(count, offset)
        : mode === "western" ? body(count, offset, "media", { items: body(count, offset).items.map(value => ({ ...value, mediaKind: "western", personName: person })) }) : body(count, offset, mode));
      return;
    }
    if (url.pathname === "/api/image-library/summary") { json(res, { totals: { photoSets: 12345, manga: 5000, movie: 5000 }, facets: { categories: [{ value: "late", count: 777 }], media: { categories: [{ value: "late", count: 777 }] } }, scannedAt: "2026-10-04" }); return; }
    const album = /^\/api\/photo-sets\/(.+)$/.exec(url.pathname);
    if (album) { json(res, { album: { ...item(Number(album[1].slice(1))), title: `Reader ${album[1]}`, images: [1, 2].map(index => ({ index, url: `/synthetic/reader-${index}.svg`, name: `Page ${index}` })), imageCount: 2 } }); return; }
    if (url.pathname.startsWith("/api/")) { unexpected.push(key); json(res, { error: "unmodelled synthetic API" }, 404); return; }
    if (url.pathname.startsWith("/synthetic/") || /^\/media\/(?:movie-cover|tv-series-cover|gallery-media-cover)\//.test(url.pathname)) { send(res, '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#719284"/></svg>', "image/svg+xml", "public, max-age=86400"); return; }
    if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    if (url.pathname === "/player.html") { send(res, "<!doctype html><title>Private player navigation target</title>", "text/html"); return; }
    const target = path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
    assert(target.startsWith(`${publicRoot}${path.sep}`));
    send(res, await fs.promises.readFile(target), target.endsWith(".js") ? "text/javascript" : "text/css");
  } catch (error) { unexpected.push(`${key}: ${error.message}`); if (!res.destroyed) { res.writeHead(500); res.end(error.message); } }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const run = async (name, task) => { if (caseFilter && !name.includes(caseFilter)) return; currentCase = name; await task(); checks++; console.log(`PASS ${name}`); };
try {
  browser = await chromium.launch({ executablePath, headless: true });
  await run('photo reader return navigation: old frames and old back buttons cannot affect a new reader', async () => {
    const page = await newPage({ mode: 'photo', count: 1000 });
    const pending = hold(url => url.pathname === '/api/photo-sets/I700', null);
    const visiblePending = hold(url => url.pathname === '/api/photo-sets/I600', null);
    try {
      await openReturnAlbum(page);
      await page.evaluate(() => { fixture.visibleNextReader = fixture.page.openPhotoSet('I600'); });
      await requested(visiblePending);
      assert.equal(await page.locator('.gallery-reader-back').isVisible(), true, 'the previous reader toolbar remains usable while the next reader is pending');
      assert.equal(await page.locator('.gallery-reader-title strong').textContent(), 'Reader I500');
      await page.locator('.gallery-reader-back').click();
      assert.equal(await page.evaluate(() => __transport.aborted.some(url => url.startsWith('/api/photo-sets/I600?'))), true,
        'a later click on the still-visible back button must cancel the pending next reader');
      visiblePending.release(); await page.evaluate(() => fixture.visibleNextReader);
      assert.equal(await page.evaluate(() => fixture.state.gallery.album), null);
      assert.equal(await page.locator('.gallery-photo-album-card').count(), 1000, 'late cancelled reader completion must preserve the requested list');
      await openReturnAlbum(page); await holdReturnFrames(page);
      await page.locator('.gallery-reader-back').evaluate(button => { fixture.oldReturnBack = button; button.click(); });
      await page.evaluate(() => { fixture.nextReader = fixture.page.openPhotoSet('I700'); window.scrollTo({ top: 0, behavior: 'instant' }); });
      await requested(pending); await releaseReturnFrames(page); await frames(page);
      pending.release(); await page.evaluate(() => fixture.nextReader);
      await page.evaluate(() => fixture.oldReturnBack.click());
      assert.equal(await page.evaluate(() => fixture.state.gallery.album?.id), 'I700');
    } finally { visiblePending.release(); pending.release(); await releaseReturnFrames(page); await page.close(); }
  });
  await run('photo reader return query: pending restore cannot reposition a new list query', async () => {
    const page = await newPage({ mode: 'photo', count: 1000 });
    try {
      await openReturnAlbum(page); await holdReturnFrames(page);
      await page.locator('.gallery-reader-back').evaluate(button => button.click());
      await page.evaluate(data => { fixture.seed(data, { query: 'replacement', visibleLimit: 80 }); window.scrollTo({ top: 520, behavior: 'instant' }); }, body(80));
      await releaseReturnFrames(page); await frames(page);
      assert.equal(await page.locator('.gallery-search').inputValue(), 'replacement');
      assert.equal(await page.locator('.gallery-photo-album-card').count(), 80);
    } finally { await releaseReturnFrames(page); await page.close(); }
  });
  await run('photo category cover closes on history navigation and retires its pending read', async () => {
    const page = await newPage({ mode: 'photo' });
    const endpoint = (url, category) => url.pathname === '/api/image-library/photo-category-cover' && url.searchParams.get('category') === category;
    const choices = title => ({
      settings: { source: 'default', coverUrl: '' },
      choices: [{ id: title, title, coverUrl: '' }], total: 1, nextOffset: null
    });
    const first = hold(url => endpoint(url, 'first'), choices('First album'));
    const second = hold(url => endpoint(url, 'second'), choices('Second album'));
    const dialog = page.locator('.photo-category-cover-dialog');
    const open = page.getByRole('button', { name: '设置封面', exact: true });
    const seedCategory = category => page.evaluate(({ category, data }) => {
      history.pushState(null, '', `/photo?category=${category}`);
      fixture.seed(data, { photoView: 'collections', category });
    }, { category, data: body(0, 0, 'photo', { collectionPage: true, total: 0 }) });
    try {
      await page.evaluate(() => history.replaceState(null, '', '/photo'));
      await seedCategory('first');
      await open.click();
      await requested(first);
      assert.equal(await dialog.isVisible(), true);

      await page.evaluate(() => history.pushState(null, '', '#section'));
      await page.goBack();
      assert.equal(await dialog.isVisible(), true, 'fragment-only navigation within the category keeps its cover picker');
      await page.goBack();
      await frames(page);
      assert.equal(new URL(page.url()).search, '');
      assert.equal(await dialog.count(), 0, 'going back to another gallery route must remove the old modal');
      assert.equal(await page.evaluate(url => __transport.aborted.includes(url), first.url), true, 'the old category choices request is aborted');

      await seedCategory('second');
      await open.click();
      await requested(second);
      second.release(); await settled(page, second);
      await dialog.getByRole('button', { name: 'Second album', exact: true }).waitFor();
      first.release(); await settled(page, first);
      assert.equal(await dialog.getByRole('button', { name: 'First album', exact: true }).count(), 0);
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
    } finally { first.release(); second.release(); await page.close(); }
  });
  await run("Western failed page retries the original raw range without rebuilding", async () => {
    const page = await newPage({ mode: "western", count: 1000 }), failed = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "1000", null, "private Western page error");
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(failed); failed.release(); await settled(page, failed);
      const retry = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "1000", westernBody(80, 1000));
      try {
        await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(retry);
        assert.equal(retry.url, failed.url, "retry cannot enlarge the original raw range"); assert.equal(await page.evaluate(() => fixture.state.gallery.visibleLimit), 1080);
        retry.release(); await settled(page, retry); assert.equal(await page.locator('.gallery-western-person-card').count(), 1080);
      } finally { retry.release(); }
    } finally { failed.release(); await page.close(); }
  });
  await run("Western overlapping raw page preserves navigation", async () => {
    const page = await newPage({ mode: "western" }), changed = { ...westernBody(1, 7).items[0], videoCount: 999, playableCount: 998, size: 123456789, categories: [{ value: "updated category", count: 999 }], coverUrl: "/synthetic/updated-western.svg" };
    const gate = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "80", westernBody(2, 80, { items: [changed, westernBody(1, 80).items[0]], total: 83, nextOffset: 82 }));
    try {
      await page.evaluate(() => { document.querySelector('.gallery-more').click(); }); await requested(gate); gate.release(); await settled(page, gate);
      assert.equal(await page.locator('.gallery-western-person-card').count(), 81); assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 82);
      const tail = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "82", westernBody(1, 82, { total: 83, nextOffset: 83 }));
      try { await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(tail); tail.release(); await settled(page, tail); assert.equal(await page.locator('.gallery-more').count(), 0); }
      finally { tail.release(); }
      await page.locator('.gallery-western-person-card').filter({ has: page.getByText('Synthetic person 8', { exact: true }) }).click();
      assert.deepEqual(await page.evaluate(() => ({ person: fixture.state.gallery.person, limit: fixture.state.gallery.visibleLimit, mode: fixture.state.gallery.mode })), { person: "Synthetic person 8", limit: 80, mode: "western" });
      await page.waitForFunction(() => !fixture.page.isImageLibraryListLoading()); assert.equal(await page.locator('.gallery-western-person-grid').count(), 0);
      assert.match(requests.findLast(value => value.startsWith('/api/image-library/items')), /mode=western.*person=Synthetic\+person\+8/);
    } finally { gate.release(); await page.close(); }
  });
  await run("Western reordered groups use the original complete-render fallback", async () => {
    const page = await newPage({ mode: "western" }), gate = hold(url => url.pathname === "/api/image-library/items", westernBody(80, 0, { items: westernBody(80).items.reverse() }));
    try {
      await page.evaluate(() => { window.__task = fixture.page.loadImageLibraryItems({ force: true }); }); await requested(gate); gate.release(); await page.evaluate(() => __task); await frames(page);
      assert.match(await page.locator('.gallery-western-person-card').first().innerText(), /Synthetic person 80/);
      assert.equal(await page.locator('.gallery-western-person-card').count(), 80);
    } finally { gate.release(); await page.close(); }
  });
  for (const malformed of ["missing ID", "duplicate ID"]) await run(`Western ${malformed} keeps safe full fallback and raw EOF`, async () => {
    const page = await newPage({ mode: "western" });
    try {
      const seed = westernBody(2, 0, { total: 3 });
      if (malformed === "missing ID") seed.items[0] = { ...seed.items[0], id: "", routePath: "" };
      else seed.items[1] = { ...seed.items[0], videoCount: 777 };
      await page.evaluate(data => fixture.seed(data, { visibleLimit: 2 }), seed); await frames(page);
      const gate = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "2", westernBody(1, 2, { total: 3, nextOffset: 3 }));
      try {
        await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(gate);
        gate.release(); await settled(page, gate);
        assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 3); assert.equal(await page.locator('.gallery-more').count(), 0);
        assert.equal(await page.locator('.gallery-western-person-card').count(), malformed === "missing ID" ? 3 : 2);
        assert.match(await page.locator('.gallery-western-person-card').first().innerText(), malformed === "missing ID" ? /Synthetic person 1/ : /777/);
      } finally { gate.release(); }
    } finally { await page.close(); }
  });
  for (const mode of ['movie', 'tv']) for (const mutation of ['cover', 'other-kind', 'metadata']) await run(`actual metadata ${mode} 1000: ${mutation} write owns only its query revision`, async () => {
    const owner = createMetadataChannelOracle({ mode, sort: 'rating' }); oracle = owner; let page;
    try {
      page = await newPage({ mode, count: 1000, oracleSeed: true });
      const original = owner.payload({ limit: '1000' });
      if (mutation === 'cover') owner.coverWrite(); else if (mutation === 'other-kind') owner.otherKindWrite(); else owner.reorder(original.items[7].id);
      const latest = owner.payload({ limit: '1080' }), changed = mutation === 'metadata';
      const reorderedTv = changed && mode === 'tv';
      if (!changed) { assert.deepEqual(latest.items.slice(0, 1000), original.items); assert.equal(latest.listRevision, original.listRevision, 'unrelated table writes must retain this channel revision'); }
      else assert.notEqual(latest.listRevision, original.listRevision);
      const start = requests.length, gate = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '1000');
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(gate);
      gate.release(); await settled(page, gate); await page.waitForFunction(() => !fixture.page.isImageLibraryListLoading()); await frames(page);
      const urls = requests.slice(start).filter(value => value.startsWith('/api/image-library/items'));
      assert.equal(urls.length, changed ? 2 : 1); assert.equal(new URL(urls[0], base).searchParams.get('limit'), '80');
      if (changed) {
        assert.equal(new URL(urls[1], base).searchParams.get('offset'), '0'); assert.equal(new URL(urls[1], base).searchParams.get('limit'), '1080');
        const ids = latest.items.map(value => value.id);
        assert.deepEqual(await page.evaluate(() => fixture.state.gallery.list.items.map(value => value.id)), ids);
        if (reorderedTv) {
          assert.deepEqual(await page.locator('.gallery-tv-series-card strong').allTextContents(), latest.items.map(item => item.tvSeries.title));
        }
      }
    } finally { await page?.close(); oracle = null; owner.close(); }
  });
  await run('TV 1000: error/retry keeps the original request range', async () => {
    const owner = createMetadataChannelOracle({ mode: 'tv' }); oracle = owner; let page; const failed = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '1000', null, 'private TV page error');
    try {
      page = await newPage({ mode: 'tv', count: 1000, oracleSeed: true }); await page.evaluate(() => { document.querySelector('.gallery-more').click(); document.querySelector('.gallery-more').dispatchEvent(new MouseEvent('click')); }); await requested(failed);
      assert.equal(await page.evaluate(() => fixture.state.gallery.visibleLimit), 1080); assert.equal(await page.evaluate(url => __transport.started[url], failed.url), 1); failed.release(); await settled(page, failed);
      const retry = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '1000'); await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(retry); assert.equal(new URL(retry.url, base).searchParams.get('limit'), '80'); retry.release(); await settled(page, retry);
      assert.equal(await page.locator('.gallery-tv-series-card').count(), 1080);
    } finally { failed.release(); await page?.close(); oracle = null; owner.close(); }
  });
  await run('TV metadata same-key replacement navigates to the updated series', async () => {
    const owner = createMetadataChannelOracle({ mode: 'tv', count: 160 }); oracle = owner; let page;
    try {
      page = await newPage({ mode: 'tv', count: 80, oracleSeed: true }); const id = await page.evaluate(() => fixture.state.gallery.list.items[7].id); owner.updateMetadata(id, { title: 'Updated private TV title' });
      await page.evaluate(() => { void fixture.page.loadImageLibraryItems({ force: true }); }); await page.waitForFunction(() => !fixture.page.isImageLibraryListLoading()); await frames(page);
      await page.locator('.gallery-tv-series-card').filter({ hasText: 'Updated private TV title' }).click(); assert.equal(await page.evaluate(() => fixture.state.gallery.seriesKey), id);
    } finally { await page?.close(); oracle = null; owner.close(); }
  });
  await run('TV source grouping changes use full fallback and complete current group order', async () => {
    const owner = createMetadataChannelOracle({ mode: 'tv', count: 160 }); oracle = owner; let page;
    try {
      page = await newPage({ mode: 'tv', count: 80, oracleSeed: true }); owner.mergeSeries('O9', 'O8'); const expected = owner.ids({ limit: '80' });
      await page.evaluate(() => { void fixture.page.loadImageLibraryItems({ force: true }); }); await page.waitForFunction(() => !fixture.page.isImageLibraryListLoading()); await frames(page);
      assert.deepEqual(await page.evaluate(() => fixture.state.gallery.list.items.map(value => value.id)), expected); assert.equal(await page.locator('.gallery-tv-series-card').count(), 80);
    } finally { await page?.close(); oracle = null; owner.close(); }
  });
  for (const shape of ['unchanged card permutation', 'duplicate key', 'missing key']) await run(`TV revised ${shape} keeps server order`, async () => {
    const owner = createMetadataChannelOracle({ mode: 'tv', count: 80 }); oracle = owner; let page, gate;
    try {
      const original = owner.payload(), items = [...original.items];
      if (shape === 'unchanged card permutation') items.reverse();
      else if (shape === 'duplicate key') items[79] = { ...items[0], tvSeries: { ...items[0].tvSeries, title: 'Latest duplicate title' } };
      else items[79] = { ...items[79], id: '', routePath: '', tvSeries: { ...items[79].tvSeries, title: 'Unkeyed TV title' } };
      gate = hold(url => url.pathname === '/api/image-library/items', { ...original, items, listRevision: 'incompatible-tv-revision' });
      page = await newPage({ mode: 'tv', oracleSeed: true });
      await page.evaluate(() => { window.__forcedTv = fixture.page.loadImageLibraryItems({ force: true }); }); await requested(gate);
      gate.release(); await page.evaluate(() => __forcedTv); await frames(page);
      const expected = shape === 'duplicate key' ? ['Latest duplicate title', ...items.slice(1, 79).map(item => item.tvSeries.title)]
        : items.map(item => item.tvSeries.title);
      assert.deepEqual(await page.locator('.gallery-tv-series-card strong').allTextContents(), expected);
    } finally { gate?.release(); await page?.close(); oracle = null; owner.close(); }
  });
  for (const ignoreAbort of [false, true]) await run(`TV reordered prefix ignores a superseded append ${ignoreAbort ? 'ignore abort' : 'normal'}`, async () => {
    const owner = createMetadataChannelOracle({ mode: 'tv', count: 160, sort: 'rating' }); oracle = owner; let page, stale, fresh;
    try {
      page = await newPage({ mode: 'tv', oracleSeed: true, ignoreAbort });
      const oldTail = owner.payload({ limit: '80', offset: '80' });
      stale = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80', oldTail);
      await page.evaluate(() => document.querySelector('.gallery-more').click());
      await requested(stale);
      const altered = owner.payload({ limit: '80' }).items[7].id;
      owner.reorder(altered);
      const expected = owner.payload({ limit: '160' });
      fresh = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '0', expected);
      await page.evaluate(() => { window.__forcedTv = fixture.page.loadImageLibraryItems({ force: true }); }); await requested(fresh);
      assert.equal(await page.evaluate(url => __transport.aborted.includes(url), stale.url), true);
      assert(await page.locator('.gallery-more').isDisabled());
      fresh.release(); await page.evaluate(() => __forcedTv);
      stale.release(); if (ignoreAbort) await settled(page, stale); await frames(page);
      assert.deepEqual(await page.locator('.gallery-tv-series-card strong').allTextContents(), expected.items.map(item => item.tvSeries.title));
    } finally { stale?.release(); fresh?.release(); await page?.close(); oracle = null; owner.close(); }
  });
  for (const mode of ["photo", "tv"]) await run(`actual backend 100 ${mode}: rescan/metadata reorder matches complete EOF oracle`, async () => {
    oracle = createChannelOracle({ mode, maxItemLimit: 30 });
    const page = await newPage({ mode, count: 24, oracleSeed: true });
    try {
      const before = await page.evaluate(() => fixture.state.gallery.list.listRevision);
      oracle.reorder(await page.evaluate(() => fixture.state.gallery.list.items.at(-1).id));
      const complete = []; for (let offset = 0; offset < 100; offset += 30) complete.push(...oracle.ids({ limit: '30', offset: String(offset), ...(mode === 'tv' ? { tvView: 'series' } : {}) }));
      assert.notEqual(oracle.payload().listRevision, before, 'actual owner revision must change on rescan/metadata edit');
      for (let attempt = 0; attempt < 8; attempt++) {
        if (await page.locator('.gallery-more').count() === 0) break;
        await page.evaluate(() => { document.querySelector('.gallery-more').click(); });
        await page.waitForFunction(() => !fixture.page.isImageLibraryListLoading()); await frames(page);
      }
      assert.deepEqual(await page.evaluate(() => fixture.state.gallery.list.items.map(value => value.id)), complete, 'new snapshot prefix must contain every real backend result in order');
      assert.equal(await page.locator('.gallery-more').count(), 0); assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 100);
      console.log(JSON.stringify({ kind: 'actual-backend-oracle', client: 'web', mode, rows: complete.length }));
    } finally { oracle = null; await page.close(); }
  });
  await run("mixed revision prefix bounded retries retain old list and explicit retry recovers", async () => {
    const page = await newPage(), tail = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80', { ...body(80, 80), listRevision: 'new' });
    const prefixes = Array.from({ length: 3 }, (_, index) => [hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '0', { ...body(30), listRevision: `prefix-${index}`, nextOffset: 30 }), hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '30', { ...body(30, 30), listRevision: `different-${index}`, nextOffset: 60 })]);
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(tail); tail.release();
      for (const pair of prefixes) for (const gate of pair) { await requested(gate); gate.release(); await settled(page, gate); }
      await page.waitForFunction(() => Boolean(fixture.state.gallery.listError));
      assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 80); assert.match(await page.locator('.gallery-more').innerText(), /重试/);
      const retry = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80', { ...body(80, 80), listRevision: 'stable-new' }), prefix = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '0', { ...body(160), listRevision: 'stable-new', nextOffset: 160 });
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(retry); retry.release(); await requested(prefix); assert.equal(new URL(prefix.url, base).searchParams.get('limit'), '160'); prefix.release(); await settled(page, prefix);
      assert.equal(await page.locator('.gallery-photo-album-card').count(), 160); assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 160);
    } finally { tail.release(); prefixes.flat().forEach(gate => gate.release()); await page.close(); }
  });
  await run("duplicate-heavy revision rebuild consumes raw prefix without chasing unique count", async () => {
    const page = await newPage(), tail = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80', { ...body(80, 80), listRevision: 'duplicate-new' }), first = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '0', { ...body(100), items: Array.from({ length: 100 }, () => item(1)), nextOffset: 100, listRevision: 'duplicate-new' }), last = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '100', { ...body(60), items: Array.from({ length: 60 }, () => item(2)), nextOffset: 160, listRevision: 'duplicate-new' });
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(tail); tail.release(); await requested(first); first.release(); await requested(last); assert.equal(new URL(last.url, base).searchParams.get('limit'), '60'); last.release(); await settled(page, last);
      assert.deepEqual(await page.evaluate(() => ({ raw: fixture.state.gallery.list.rawLoaded, ids: fixture.state.gallery.list.items.map(value => value.id) })), { raw: 160, ids: ['I1', 'I2'] });
    } finally { tail.release(); first.release(); last.release(); await page.close(); }
  });
  await run("same-key forced refresh supersedes old append without clearing newer loading", async () => {
    const page = await newPage(), old = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80', body(80, 80)), current = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '0', body(160, 1000));
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(old); await page.evaluate(() => { void fixture.page.loadImageLibraryItems({ force: true }); }); await requested(current); old.release(); await settled(page, old);
      assert(await page.evaluate(() => fixture.page.isImageLibraryListLoading())); current.release(); await settled(page, current); assert.equal(await page.evaluate(() => fixture.state.gallery.list.items[0].id), 'I1001'); assert.equal(await page.evaluate(() => fixture.state.gallery.list.items.length), 160);
    } finally { old.release(); current.release(); await page.close(); }
  });
  await run("actual backend 6000 capped first load and force refresh commit complete prefix once", async () => {
    oracle = createChannelOracle({ count: 6000, maxItemLimit: 5000 });
    const first = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '5000');
    const page = await newPage({ count: 6000, emptySeed: true });
    try {
      await requested(first); assert.equal(await page.evaluate(() => fixture.state.gallery.list?.items?.length || 0), 0, '5000-row partial prefix must not publish'); assert.equal(await page.locator('.gallery-photo-album-card').count(), 0);
      first.release(); await settled(page, first); await page.waitForFunction(() => !fixture.page.isImageLibraryListLoading()); assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 6000); assert.equal(await page.locator('.gallery-photo-album-card').count(), 6000);
      const tail = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '5000');
      await page.evaluate(() => { void fixture.page.loadImageLibraryItems({ force: true }); }); await requested(tail); assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 6000); tail.release(); await settled(page, tail); await page.waitForFunction(() => !fixture.page.isImageLibraryListLoading());
      assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 6000); assert.equal(await page.locator('.gallery-photo-album-card').count(), 6000);
    } finally { first.release(); oracle = null; await page.close(); }
  });
  for (const navigation of ['query', 'leave', 'reader']) await run(`rebase prefix ${navigation} navigation preserves its current surface/status`, async () => {
    const page = await newPage(), tail = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '80', { ...body(80, 80), listRevision: 'changed' }), prefix = hold(url => url.pathname === '/api/image-library/items' && url.searchParams.get('offset') === '0' && !url.searchParams.has('q'), { ...body(160), listRevision: 'changed', nextOffset: 160 });
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(tail); tail.release(); await requested(prefix);
      if (navigation === 'reader') { await page.evaluate(() => fixture.page.openPhotoSet('I2')); await page.waitForFunction(() => fixture.state.gallery.album?.id === 'I2'); await page.evaluate(() => { window.__reader = document.querySelector('.gallery-reader-figure'); fixture.page.setStatus('Current reader status'); }); }
      else if (navigation === 'leave') await page.evaluate(() => { fixture.state.activeView = 'other'; document.querySelector('#workGrid').textContent = 'Private other view'; });
      else { await page.evaluate(() => { fixture.page.applyRouteState({ galleryMode: 'photo', galleryPhotoView: 'albums', galleryQuery: 'current' }); fixture.renderer.renderView(); }); await page.waitForFunction(() => !fixture.page.isImageLibraryListLoading()); }
      prefix.release(); await settled(page, prefix);
      if (navigation === 'reader') { assert(await page.evaluate(() => __reader.isConnected)); assert.equal(await page.evaluate(() => fixture.state.gallery.status), 'Current reader status'); assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 160); }
      else if (navigation === 'leave') { assert.equal(await page.locator('#workGrid').innerText(), 'Private other view'); assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 80); }
      else assert.equal(await page.evaluate(() => fixture.state.gallery.query), 'current');
    } finally { tail.release(); prefix.release(); await page.close(); }
  });
  await run("same-ID metadata opens the updated album", async () => {
    const page = await newPage({ mode: "photo" }), gate = hold(url => url.pathname === "/api/image-library/items", { ...body(1, 80), items: [item(8, "photo", { title: "Updated metadata", imageCount: 999, coverUrl: "/synthetic/updated.svg" }), item(81)] });
    try {
      await page.evaluate(() => { document.querySelector('.gallery-more').click(); }); await requested(gate); gate.release(); await settled(page, gate);
      assert.equal(await page.locator('.gallery-photo-album-card').count(), 81); assert.equal(await page.locator('.gallery-photo-album-card').filter({ hasText: "Updated metadata" }).count(), 1);
      await page.locator('.gallery-photo-album-card').filter({ hasText: "Updated metadata" }).click(); await page.waitForFunction(() => fixture.state.gallery.album?.id === 'I8');
      assert.equal(await page.locator('.gallery-reader-title strong').textContent(), "Reader I8");
    } finally { gate.release(); await page.close(); }
  });
  await run("duplicates preserve first order/latest metadata and advance raw offset to EOF", async () => {
    const page = await newPage(), first = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "80", { ...body(2), items: [item(1, "photo", { title: "Latest one" }), item(81)], total: 84 });
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(first); first.release(); await settled(page, first);
      assert.deepEqual(await page.evaluate(() => ({ ids: fixture.state.gallery.list.items.slice(0, 2).map(item => item.id), last: fixture.state.gallery.list.items.at(-1).id, raw: fixture.state.gallery.list.rawLoaded })), { ids: ["I1", "I2"], last: "I81", raw: 82 });
      const last = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "82", { items: [item(81), item(82)], total: 84, facets: {} });
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(last); last.release(); await settled(page, last);
      assert.equal(await page.locator('.gallery-more').count(), 0); assert.equal(await page.locator('.gallery-photo-album-card').count(), 82); assert.equal(await page.evaluate(() => fixture.state.gallery.list.rawLoaded), 84);
      const reads = requests.length; await page.evaluate(() => fixture.page.loadImageLibraryItems()); assert.equal(requests.length, reads);
    } finally { first.release(); await page.close(); }
  });
  await run("current page failure retry uses the same offset/limit", async () => {
    const page = await newPage(), failed = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "80", null, "controlled current error");
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(failed); failed.release(); await settled(page, failed);
      assert.equal(await page.locator('.gallery-more').isDisabled(), false);
      const retry = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "80", body(80, 80));
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(retry); assert.equal(new URL(retry.url, base).searchParams.get("limit"), "80"); retry.release(); await settled(page, retry);
      assert.equal(await page.locator('.gallery-photo-album-card').count(), 160);
    } finally { failed.release(); await page.close(); }
  });
  await run("append without total retains its known total and continues at the raw offset", async () => {
    const page = await newPage(), first = hold(url => url.pathname === "/api/image-library/items", { items: [item(81)] });
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(first); first.release(); await settled(page, first);
      assert.deepEqual(await page.evaluate(() => ({ total: fixture.state.gallery.list.total, raw: fixture.state.gallery.list.rawLoaded, hasMore: fixture.state.gallery.list.hasMore })), { total: 5000, raw: 81, hasMore: true });
      const next = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get('offset') === '81', { items: [item(82)], total: 82 });
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(next); next.release(); await settled(page, next);
      assert.equal(await page.locator('.gallery-photo-album-card').count(), 82); assert.equal(await page.locator('.gallery-more').count(), 0);
    } finally { first.release(); await page.close(); }
  });
  for (const ignoreAbort of [false, true]) for (const error of ["", "obsolete page error"]) await run(`${ignoreAbort ? "ignored" : "normal"} abort: changed query rejects old ${error ? "error" : "success"} and old finally`, async () => {
    const page = await newPage({ ignoreAbort }), old = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("offset") === "80", body(80, 80), error);
    const current = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("q") === "current", body(80, 1000));
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(old);
      await page.evaluate(() => { fixture.page.applyRouteState({ galleryMode: 'photo', galleryPhotoView: 'albums', galleryQuery: 'current' }); fixture.renderer.renderView(); }); await requested(current);
      old.release(); if (ignoreAbort) await settled(page, old); else await page.waitForFunction(url => __transport.aborted.includes(url), old.url);
      assert.equal(await page.evaluate(() => fixture.page.isImageLibraryListLoading()), true); assert(!(await page.locator('#workGrid').innerText()).includes("obsolete page error"));
      current.release(); await settled(page, current); assert.equal(await page.locator('.gallery-photo-album-card').first().innerText().then(value => value.includes("Synthetic 1001")), true);
    } finally { old.release(); current.release(); await page.close(); }
  });
  for (const mode of ["photo", "manga", "media"]) await run(`${mode}: late summary patches consumers and preserves search/select/list`, async () => {
    const page = await newPage({ mode }), summary = hold(url => url.pathname === "/api/image-library/summary");
    try {
      await page.evaluate(() => { window.__search = document.querySelector('.gallery-search'); window.__select = document.querySelector('select.gallery-select'); __search.focus(); __search.value = 'unsubmitted draft'; window.__task = fixture.page.loadImageLibrary({ reload: true }); }); await requested(summary); summary.release(); await page.evaluate(() => __task); await frames(page);
      assert.equal(await page.locator('.gallery-search').inputValue(), 'unsubmitted draft');
      await page.evaluate(() => { __search.value = 'current'; const field = __search.closest('.gallery-search-field, .gallery-media-search-field'); const button = field.querySelector('.gallery-media-search-submit'); if(button)button.click();else __search.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); });
      await page.waitForFunction(() => fixture.state.gallery.query === 'current' && !fixture.page.isImageLibraryListLoading());
      if (mode === "media") {
        assert.equal(await page.locator('.gallery-controls select').count(), 0);
        const start = requests.length;
        await page.evaluate(() => { __select.value = 'late'; __select.dispatchEvent(new Event('change', { bubbles: true })); });
        await frames(page);
        assert.deepEqual(await page.evaluate(() => [fixture.state.gallery.query, fixture.state.gallery.category]), ['current', 'all']);
        assert.equal(requests.slice(start).filter(key => key.startsWith('/api/')).length, 0, 'retired browse selects cannot change media search');
      }
    } finally { summary.release(); await page.close(); }
  });
  await run("summary retained select listeners use the updated control value", async () => {
    const page = await newPage({ mode: "media" }); try {
      await page.evaluate(() => { window.__select = document.querySelector('select.gallery-select'); return fixture.page.loadImageLibrary({ reload: true }); });
      assert.equal(await page.evaluate(() => __select.isConnected), true); await page.locator('select.gallery-select').first().selectOption('late');
      await page.waitForFunction(() => fixture.state.gallery.category === 'late' && !fixture.page.isImageLibraryListLoading());
      assert(requests.some(value => new URL(value, base).searchParams.get('category') === 'late'));
    } finally { await page.close(); }
  });
  for (const mode of ["photo", "media"]) {
    await run(`search IME ${mode}: composition owns Enter Escape and native clear`, async () => {
      const page = await newPage({ mode });
      try {
        await page.evaluate(data => fixture.seed(data, { query: "Committed" }), body(80, 0, mode));
        const before = await page.evaluate(() => Object.values(__transport.started).reduce((sum, count) => sum + count, 0));
        const observed = await page.locator(".gallery-search").evaluate(input => {
          input.focus(); input.value = "flagged";
          const flagged = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }); input.dispatchEvent(flagged);
          const afterFlagged = [fixture.state.gallery.query, input.value, flagged.defaultPrevented];
          input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          input.value = "zhongwen"; input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true })); input.setSelectionRange(1, 5);
          const enter = new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true });
          input.dispatchEvent(enter);
          const afterEnter = [fixture.state.gallery.query, input.value, input.selectionStart, input.selectionEnd];
          // Some engines report no isComposing flag while the composition is active.
          const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }); input.dispatchEvent(escape);
          const afterEscape = [fixture.state.gallery.query, input.value];
          input.value = ""; input.dispatchEvent(new Event("search", { bubbles: true }));
          const afterClear = fixture.state.gallery.query;
          input.value = "中文完成"; input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: input.value }));
          return { prevented: [enter.defaultPrevented, escape.defaultPrevented], afterFlagged, afterEnter, afterEscape, afterClear, query: fixture.state.gallery.query };
        });
        assert.deepEqual(observed, { prevented: [false, false], afterFlagged: ["Committed", "flagged", false], afterEnter: ["Committed", "zhongwen", 1, 5], afterEscape: ["Committed", "zhongwen"], afterClear: "Committed", query: "Committed" }, "IME confirmation/cancellation must not submit or clear a gallery query");
        await frames(page);
        assert.equal(await page.evaluate(() => Object.values(__transport.started).reduce((sum, count) => sum + count, 0)), before, "composition must not start intermediate requests");
        const result = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("q") === "中文完成", body(0, 0, mode, { total: 0 }));
        try {
          await page.locator(".gallery-media-search-submit").click(); await requested(result); result.release(); await settled(page, result);
          assert.equal(await page.evaluate(() => fixture.state.gallery.query), "中文完成", "the explicit search button must still submit completed Chinese text");
          assert.equal(await page.evaluate(url => __transport.started[url], result.url), 1);
        } finally { result.release(); }
      } finally { await page.close(); }
    });
    await run(`search IME ${mode}: trailing keyCode229 and ordinary search actions`, async () => {
      const page = await newPage({ mode });
      try {
        await page.evaluate(data => fixture.seed(data, { query: "Committed" }), body(80, 0, mode));
        const observed = await page.locator(".gallery-search").evaluate(input => {
          input.focus(); input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          input.value = "中文完成"; input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: input.value }));
          const prevented = ["Enter", "Escape"].map(key => { const event = new KeyboardEvent("keydown", { key, keyCode: 229, bubbles: true, cancelable: true }); input.dispatchEvent(event); return event.defaultPrevented; });
          return { prevented, value: input.value, query: fixture.state.gallery.query };
        });
        assert.deepEqual(observed, { prevented: [false, false], value: "中文完成", query: "Committed" }, "the trailing IME key must retain its native confirmation behavior");
        const result = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("q") === "中文完成", body(0, 0, mode, { total: 0 }));
        try { await page.locator(".gallery-search").press("Enter"); await requested(result); result.release(); await settled(page, result); }
        finally { result.release(); }
        const clear = hold(url => url.pathname === "/api/image-library/items" && !url.searchParams.get("q"), body(0, 0, mode, { total: 0 }));
        try {
          await page.locator(".gallery-search").press("Escape"); await requested(clear); clear.release(); await settled(page, clear);
          assert.equal(await page.locator(".gallery-search").inputValue(), ""); assert.equal(await page.evaluate(() => fixture.state.gallery.query), "");
          assert.equal(await page.evaluate(url => __transport.started[url], clear.url), 1, "ordinary Escape must clear only once");
        } finally { clear.release(); }
        await page.evaluate(data => fixture.seed(data, { query: "NativeClear" }), body(80, 0, mode));
        const nativeClear = hold(url => url.pathname === "/api/image-library/items" && !url.searchParams.get("q"), body(0, 0, mode, { total: 0 }));
        try {
          await page.locator(".gallery-search").evaluate(input => { input.value = ""; input.dispatchEvent(new Event("search", { bubbles: true })); });
          await requested(nativeClear); nativeClear.release(); await settled(page, nativeClear);
          assert.equal(await page.evaluate(() => fixture.state.gallery.query), "", "native search clear must keep working outside composition");
        } finally { nativeClear.release(); }
      } finally { await page.close(); }
    });
    for (const refresh of ["summary", "items"]) await run(`search IME ${mode}: ${refresh} refresh keeps a live composing input`, async () => {
      const page = await newPage({ mode }), response = hold(url => url.pathname === `/api/image-library/${refresh}`, refresh === "items" ? body(80, 0, mode) : null);
      try {
        await page.evaluate(refresh => { window.__imeTask = refresh === "summary" ? fixture.page.loadImageLibrary({ reload: true }) : fixture.page.loadImageLibraryItems({ force: true }); }, refresh); await requested(response);
        await page.locator(".gallery-search").evaluate(input => {
          window.__imeInput = input; window.__imeBlur = 0; input.addEventListener("blur", () => __imeBlur++);
          input.focus(); input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          input.value = "zhongwen"; input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true })); input.setSelectionRange(1, 5);
        });
        response.release(); await page.evaluate(() => __imeTask); await frames(page);
        assert.deepEqual(await page.evaluate(() => ({ same: __imeInput === document.querySelector(".gallery-search"), connected: __imeInput.isConnected, focused: document.activeElement === __imeInput, blurs: __imeBlur, value: __imeInput.value, selection: [__imeInput.selectionStart, __imeInput.selectionEnd] })), { same: true, connected: true, focused: true, blurs: 0, value: "zhongwen", selection: [1, 5] }, "background gallery refresh must not detach or blur the composing search input");
        await page.locator(".gallery-search").evaluate(input => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
        assert.equal(await page.evaluate(() => fixture.state.gallery.query), "", "retained input closures must still recognize an active composition");
        await page.locator(".gallery-search").evaluate(input => { input.value = "中文完成"; input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: input.value })); });
        const next = hold(url => url.pathname === "/api/image-library/items" && url.searchParams.get("q") === "中文完成", body(0, 0, mode, { total: 0 }));
        try { await page.locator(".gallery-search").press("Enter"); await requested(next); next.release(); await settled(page, next); assert.equal(await page.evaluate(() => fixture.state.gallery.query), "中文完成"); }
        finally { next.release(); }
      } finally { response.release(); await page.close(); }
    });
  }
  await run("same-ID movie metadata replacement opens the updated movie", async () => {
    const page = await newPage({ mode: "media" }), gate = hold(url => url.pathname === "/api/image-library/items", { ...body(1, 80, "media"), items: [item(8, "media", { movieMetadata: { title: "Updated movie", year: 2026, rating: 9.5 } }), item(81, "media")] });
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(gate); gate.release(); await settled(page, gate);
      await page.locator('.gallery-movie-list-item').filter({ hasText: 'Updated movie' }).click(); await page.waitForURL('**/player.html?**');
      assert.equal(new URL(page.url()).searchParams.get('mediaId'), 'I8');
    } finally { gate.release(); await page.close(); }
  });
  await run("forced reordered result uses full fallback and preserves server order", async () => {
    const page = await newPage(), gate = hold(url => url.pathname === "/api/image-library/items", { ...body(80), items: [...body(80).items].reverse() });
    try { await page.evaluate(() => { window.__task = fixture.page.loadImageLibraryItems({ force: true }); }); await requested(gate); gate.release(); await page.evaluate(() => __task); assert.match(await page.locator('.gallery-photo-album-card').first().innerText(), /Synthetic 80/); }
    finally { gate.release(); await page.close(); }
  });
  await run("missing IDs use complete fallback without dropping unnamed rows", async () => {
    const page = await newPage(); try {
      await page.evaluate(data => fixture.seed(data), { ...body(3), items: [item(1), item(2, "photo", { id: "" }), item(3, "photo", { id: "" })] });
      const gate = hold(url => url.pathname === "/api/image-library/items", { ...body(1, 3), total: 4 });
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(gate); gate.release(); await settled(page, gate);
      assert.equal(await page.locator('.gallery-photo-album-card').count(), 4);
    } finally { await page.close(); }
  });
  await run("grouped collection sorting preserves collection contents", async () => {
    const page = await newPage(); try {
      await page.evaluate(data => fixture.seed(data, { photoView: 'collections', sort: 'count', visibleLimit: 80 }), { items: [{ id: 'group', type: 'photoCategory', collections: Array.from({ length: 100 }, (_, index) => ({ id: `C${index}`, collectionId: `C${index}`, title: `Collection ${index}`, albumCount: index + 1, coverUrl: '/synthetic/group.svg' })) }], total: 1, facets: {} });
      await page.evaluate(() => { document.querySelector('.gallery-more').click(); }); await frames(page);
      assert.equal(await page.locator('.gallery-collection-card').count(), 100); assert.match(await page.locator('.gallery-collection-card').first().innerText(), /Collection 99/);
    } finally { await page.close(); }
  });
  for (const empty of [true, false]) await run(`${empty ? "empty" : "final"} page hides load-more without an endless retry`, async () => {
    const page = await newPage(), gate = hold(url => url.pathname === "/api/image-library/items", body(empty ? 0 : 3, 80, "photo", { total: empty ? 5000 : 83 }));
    try { await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(gate); gate.release(); await settled(page, gate); assert.equal(await page.locator('.gallery-more').count(), 0); const before = requests.length; await page.evaluate(() => fixture.page.loadImageLibraryItems()); assert.equal(requests.length, before); }
    finally { gate.release(); await page.close(); }
  });
  for (const error of ["", "obsolete list failure"]) await run(`list late ${error ? "error" : "success"} while the image reader is open preserves reader/pager/status`, async () => {
    const page = await newPage(), gate = hold(url => url.pathname === "/api/image-library/items", body(80, 80, "photo", { scannedAt: "2026-10-04" }), error);
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(gate); await page.evaluate(() => fixture.page.openPhotoSet('I1'));
      await page.locator('.gallery-reader-figure').first().click(); await page.waitForSelector('.gallery-image-pager');
      const status = await page.evaluate(() => fixture.state.gallery.status);
      gate.release(); await settled(page, gate); assert.equal(await page.evaluate(status => fixture.state.gallery.album.id === 'I1' && fixture.state.gallery.status === status, status), true);
    } finally { gate.release(); await page.close(); }
  });
  for (const error of ["", "obsolete list failure"]) await run(`old list ${error ? "error" : "success"} cannot clear a newer pending reader status or rebuild its view`, async () => {
    const page = await newPage(), list = hold(url => url.pathname === "/api/image-library/items", body(80, 80, "photo", { scannedAt: "2026-10-04" }), error), reader = hold(url => url.pathname === "/api/photo-sets/I1");
    try {
      await page.evaluate(() => document.querySelector('.gallery-more').click()); await requested(list);
      await page.evaluate(() => { window.__readerTask = fixture.page.openPhotoSet('I1'); }); await requested(reader);
      const status = await page.evaluate(() => fixture.state.gallery.status); assert.match(status, /正在读取/);
      list.release(); await settled(page, list); assert.equal(await page.evaluate(() => fixture.state.gallery.status), status);
      reader.release(); await page.evaluate(() => __readerTask); assert.equal(await page.locator('.gallery-reader-title strong').textContent(), 'Reader I1');
    } finally { list.release(); reader.release(); await page.close(); }
  });
  const mediaData = richMediaBody();
  await run("stable TV/anime series card keeps its actual series navigation", async () => {
    const page = await newPage({ mode: "media" });
    try {
      await page.evaluate(data => fixture.seed(data, { visibleLimit: 1000 }), mediaData); await frames(page);
      const card = page.locator('.gallery-movie-list-item').nth(2); await card.focus(); await frames(page); await card.click();
      assert.deepEqual(await page.evaluate(() => ({ kind: fixture.state.gallery.mediaKind, key: fixture.state.gallery.seriesKey, person: fixture.state.gallery.person })), { kind: 'anime', key: 'series-3', person: '合成动漫合集 3' });
    } finally { await page.close(); }
  });
  assert(checks > 0, "case filter must run an actual behavior scenario");
  assert.deepEqual(faults, []); assert.deepEqual(unexpected, []);
  console.log(`PASS gallery list rendering: ${checks} actual Chromium scenarios`);
} finally { for (const gate of held) gate.release(); await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }

function send(res, text, type, cache = "no-store") { res.writeHead(200, { "Content-Type": type, "Cache-Control": cache }); res.end(text); }
function json(res, value, status = 200) { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(value)); }
function hold(match, response = null, error = "") { let release, requestedResolve; const gate = { match, body: response, error, promise: new Promise(resolve => { release = resolve; }), requested: new Promise(resolve => { requestedResolve = resolve; }) }; Object.assign(gate, { release, requestedResolve }); held.add(gate); return gate; }
async function requested(gate) { let timer; try { await Promise.race([gate.requested, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("synthetic request did not start")), 5000); })]); } finally { clearTimeout(timer); } }
async function settled(page, gate) { const expected = await page.evaluate(url => __transport.started[url], gate.url); await page.waitForFunction(({ url, expected }) => __transport.settled.filter(value => value === url).length >= expected, { url: gate.url, expected }); await frames(page); }
async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function openReturnAlbum(page) {
  const card = page.locator('.gallery-photo-album-card').nth(499);
  await card.press('Enter');
  await page.waitForFunction(() => fixture.state.gallery.album?.id === 'I500');
}
async function holdReturnFrames(page) { await page.evaluate(() => { fixture.returnFrames = []; fixture.returnRaf = window.requestAnimationFrame; window.requestAnimationFrame = callback => { fixture.returnFrames.push(callback); return 0; }; }); }
async function releaseReturnFrames(page) { if (page.isClosed()) return; await page.evaluate(() => { if (!fixture.returnRaf) return; window.requestAnimationFrame = fixture.returnRaf; fixture.returnRaf = null; const tasks = fixture.returnFrames; fixture.returnFrames = []; for (const task of tasks) task(performance.now()); }); }
async function newPage({ mode = "photo", count = 80, ignoreAbort = true, oracleSeed = false, emptySeed = false } = {}) {
  const faultStart = faults.length, startup = { consoleErrors: [], requestFailures: [] };
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.on("pageerror", error => faults.push(error.message));
  const remember = (list, value) => { list.push(value); if (list.length > 8) list.shift(); };
  page.on('console', message => { if (message.type() === 'error') remember(startup.consoleErrors, message.text().slice(0, 600)); });
  page.on('requestfailed', request => remember(startup.requestFailures, { url: request.url().slice(0, 600), error: request.failure()?.errorText?.slice(0, 300) }));
  await restrictPrivateNetwork(page, base, unexpected);
  await page.addInitScript(({ ignoreAbort }) => {
    window.__transport = { started: {}, settled: [], aborted: [] };
    const fetchImpl = window.fetch.bind(window); window.fetch = async (url, options = {}) => {
      const key = new URL(String(url), location.href), relative = key.pathname + key.search;
      __transport.started[relative] = (__transport.started[relative] || 0) + 1;
      options.signal?.addEventListener('abort', () => __transport.aborted.push(relative), { once: true });
      const response = await fetchImpl(url, ignoreAbort ? { ...options, cache: 'no-store', signal: undefined } : options), read = response.json.bind(response);
      response.json = async () => { try { return await read(); } finally { __transport.settled.push(relative); } }; return response;
    };
  }, { ignoreAbort });
  try {
    await page.goto(`${base}/probe?mode=${mode}&count=${count}${oracleSeed ? "&oracle=1" : ""}${emptySeed ? "&empty=1" : ""}`); await page.waitForFunction(() => Boolean(window.fixture)); await frames(page); return page;
  } catch (error) {
    let timer;
    try {
      const document = await Promise.race([
        page.evaluate(() => ({ readyState: document.readyState, fixture: Boolean(window.fixture), body: document.body?.textContent?.slice(0, 1000) || '', scripts: [...document.scripts].slice(-8).map(script => script.src.slice(0, 400) || '<inline>') })).catch(failure => ({ snapshotError: failure.message.slice(0, 400) })),
        new Promise(resolve => { timer = setTimeout(() => resolve({ snapshotTimeout: true }), 1000); })
      ]);
      console.error(JSON.stringify({ kind: 'gallery-startup-failure', case: currentCase, mode, url: page.url(), ...startup, faults: faults.slice(faultStart).slice(-8).map(value => value.slice(0, 600)), document }));
    } finally { clearTimeout(timer); await page.close().catch(() => {}); }
    throw error;
  }
}
function richMediaBody() {
  return body(1000, 0, "media", { items: Array.from({ length: 1000 }, (_, index) => {
    const i = index + 1, metadata = i % 4 === 0 ? {} : {
      title: i % 3 === 0 ? "复杂中文片名与一个非常长的副标题用于真实布局校准 " + i : "Synthetic " + i,
      year: 2026, countries: ["中华人民共和国"], genres: ["剧情", "悬疑", "Drama"],
      directors: ["合成导演名字", "Synthetic Director"], actors: ["Actor A", "很长的合成演员名字", "Actor C", "Actor D"],
      rating: i % 5 === 0 ? 0 : 8.1, ratingCount: 1234567
    };
    const value = item(i, "media", { coverUrl: i % 7 === 0 ? "" : "/synthetic/" + i + ".svg", ext: ["mp4", "webm", "rmvb"][i % 3], size: [1e7, 4e12, 123e12][i % 3], movieMetadata: metadata });
    if (i % 4 === 2 || i % 4 === 3) { value.mediaKind = i % 4 === 2 ? "tv" : "anime"; value.tvSeries = metadata; value.movieMetadata = null; }
    if (i % 8 === 3) { value.type = "tvSeriesWork"; value.seriesKey = "series-" + i; value.seriesName = "合成动漫合集 " + i; value.episodeCount = 12; }
    return value;
  }) });
}
function harness(url) {
  const mode = url.searchParams.get("mode") || "photo", count = Number(url.searchParams.get("count") || 80);
  const seedData = url.searchParams.has('empty') ? body(0, 0, mode, { total: 6000 }) : url.searchParams.has('oracle') ? oracle.payload({ limit: String(count), ...(mode === 'tv' ? { tvView: 'series' } : {}) }) : mode === 'western' ? westernBody(count) : body(count, 0, mode);
  return `<!doctype html><meta charset=utf-8><body class="gallery-view ${["photo", "manga"].includes(mode) ? "gallery-photo-view" : "gallery-media-view"}"><main class=app-shell><div id=statsRow></div><section id=workGrid></section></main><script type=module>
import{createGalleryPage}from'/modules/content-index/gallery-page.js';import{createGalleryRenderer}from'/modules/content-index/gallery-renderer.js';
const noop=()=>{},state={activeView:'gallery',accessMode:'local',uiConfig:{},gallery:{mode:${JSON.stringify(mode)},photoView:'albums',category:'all',subCategory:'all',person:'all',photoDate:'all',query:'',sort:'updated',mediaKind:'all',seriesKey:'',visibleLimit:${count},fitWidth:true,album:null,comic:null,media:null,data:{totals:{photoSets:5000,manga:5000,movie:5000},facets:{},scannedAt:'initial'},status:''}},els={workGrid:document.querySelector('#workGrid'),statsRow:document.querySelector('#statsRow')};
const api=async(url,options={})=>{const res=await fetch(url,options),data=await res.json();if(!res.ok)throw new Error(data.error||'controlled synthetic error');return data;};let page;
const shared={api,state,els,formatNumber:String,formatBytes:String,formatDateTime:String,cancelScheduledWorkRendering:noop,disconnectPeopleIndexAutoload:noop,resetProgressiveCoverLoading:noop,writeStoredFlag:noop,includesText:(text,q)=>String(text).includes(q),openAdminScript:noop};
const renderer=createGalleryRenderer({...shared,getGalleryPage:()=>page});page=createGalleryPage({...shared,clearPersonSelection:noop,hidePersonProfile:noop,setMainHeader:noop,normalizeUiConfig:value=>value,galleryModeLabel:renderer.modeLabel,renderGalleryStats:renderer.renderStats,renderGalleryView:renderer.renderView,pushRoute:noop,replaceRoute:noop,syncRouteAfterNavigation:noop});
const seed=(data,options={})=>{Object.assign(state.gallery,options);state.gallery.list={...data,key:page.imageLibraryListKey(),rawLoaded:data.rawLoaded??data.items.length};renderer.renderStats();renderer.renderView();};
window.fixture={state,page,renderer,seed};seed(${JSON.stringify(seedData)},${JSON.stringify(url.searchParams.has('oracle') ? { sort: seedData.sort || 'updated', person: 'all' } : {})});${url.searchParams.has('empty') ? 'state.gallery.list=null;renderer.renderView();' : ''}
</script>`;
}
