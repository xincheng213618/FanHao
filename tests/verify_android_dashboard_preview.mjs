import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { routeLibraryReadApi } from "../src/modules/fanhao/server/library/routes.js";
import { sendJson, sendJsonParts } from "../src/platform/server/responses.js";

// Actual Android entry on private loopback. Only the API data are synthetic.
const project = fileURLToPath(new URL("../", import.meta.url));
const www = path.join(project, "android-client/www");
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert(executablePath, "installed private Chromium required");
const errors = [];
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://fixture");
    if (url.pathname === "/favicon.ico") { response.writeHead(204); response.end(); return; }
    if (url.pathname.startsWith("/fixture-avatar/")) {
      response.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="red"/></svg>');
      return;
    }
    if (url.pathname === "/api/library") {
      assert(await routeLibraryReadApi(request, response, url, conditionalLibraryDeps));
      return;
    }
    const filename = path.resolve(www, `.${url.pathname === "/" ? "/index.html" : url.pathname}`);
    assert(filename.startsWith(`${www}${path.sep}`));
    let source = fs.readFileSync(filename);
    if (url.pathname === "/app.js") {
      source = source.toString("utf8");
      const startup = "bootApp().catch((error) => {";
      assert.equal(source.split(startup).length, 2);
      source = source.replace(startup, `window.__dashboardProbe = { loadDashboard, library: () => library,
  pending: () => libraryLoadPromise };
${startup}`);
      const cacheWrite = "function scheduleLibraryCacheWrite(write) {";
      source = source.replace(cacheWrite, `${cacheWrite}
  const window = globalThis.__libraryWriteScheduler || globalThis;
  const document = globalThis.__libraryWriteDocument || globalThis.document;`);
    }
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(filename)];
    response.writeHead(200, { "Content-Type": type || "text/plain", "Cache-Control": "no-store" });
    response.end(source);
  } catch (error) { errors.push(error.message); response.destroy(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const size = 10000;
const people = Array.from({ length: size }, (_, index) => {
  const person = {
    id: `actor-${index}`, name: `合成人物 ${(index * 5381) % size}`,
    workCount: (index * 19) % 53, sourceCount: index % 7,
    isWestern: index % 19 === 0,
    actorProfile: { gender: index % 7 === 0 ? "male" : "female", avatarUrl: index % 6 === 0 ? "" : `/fixture-avatar/${index}` }
  };
  if (index < 18) {
    person.workCount = index < 6 ? 1000 - index : 900;
    person.sourceCount = 99;
    person.actorProfile.avatarUrl = `/fixture-avatar/${index}`;
    if (index >= 6) person.actorProfile.displayName = "同名演员";
  }
  return person;
});
let conditionalFavoriteCount = 1;
const conditionalLibraryDeps = {
  library: { scannedAt: "android-conditional-fixture", availableRoots: [], totals: { works: 2 } },
  getLastScanError: () => null,
  peopleScopeService: { normalize: () => "main", cacheKey: () => "android-conditional-fixture", personMatches: (person) => person.isWestern },
  personListService: { mainLibraryPeople: () => people },
  publicPerson: (person) => ({ ...person, avatarUrl: person.actorProfile.avatarUrl }),
  userStateSummary: () => ({ favoriteCount: conditionalFavoriteCount }),
  appConfigService: { publicConfig: () => ({}) },
  requestAccess: () => ({ mode: "loopback" }),
  sendJson,
  sendJsonParts
};
let browser;

async function createDashboardContext() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  await context.addInitScript(() => {
    localStorage.setItem("fanhao.serverUrl", location.origin);
  });
  return context;
}

async function observeLibraryPersistence(context, initiallyHidden = false) {
  await context.addInitScript((initiallyHidden) => {
    window.__libraryGets = [];
    window.__libraryPuts = [];
    window.__libraryRecordSummary = (entry) => ({ path: entry.path, bytes: entry.bytes, recordId: entry.recordId,
      people: entry.payload?.people?.length, snapshotRecordId: entry.payload?.snapshotRecordId,
      peopleRevision: entry.payload?.peopleRevision, version: entry.version,
      accessedAt: entry.accessedAt, updatedAt: entry.updatedAt });
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function(key) {
      if (this.name === "responses" && typeof key === "string" && key.endsWith(" /api/library")) {
        const read = { mode: this.transaction.mode };
        window.__libraryGets.push(read);
        this.transaction.addEventListener("complete", () => { read.committed = true; }, { once: true });
      }
      return get.call(this, key);
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(entry, ...args) {
      if (this.name === "responses" && entry?.path?.startsWith("/api/library")) {
        const write = window.__libraryRecordSummary(entry);
        window.__libraryPuts.push(write);
        this.transaction.addEventListener("complete", () => { write.committed = true; }, { once: true });
      }
      return put.call(this, entry, ...args);
    };

    // Only the cache-write helper uses this scheduler. The real browser and
    // app retain their normal paint, scrolling, network and database events.
    const frames = new Map(), timers = new Map();
    let id = 0;
    let hidden = initiallyHidden;
    const advance = (queue) => {
      for (const [key, { callback }] of [...queue]) if (queue.delete(key)) callback(performance.now());
    };
    window.__libraryWriteScheduler = {
      requestAnimationFrame(callback) { frames.set(++id, { callback }); return id; },
      cancelAnimationFrame(key) { frames.delete(key); },
      setTimeout(callback, delay) { timers.set(++id, { callback, delay }); return id; },
      clearTimeout(key) { timers.delete(key); },
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window)
    };
    window.__libraryWriteDocument = {
      get hidden() { return hidden; },
      addEventListener: document.addEventListener.bind(document),
      removeEventListener: document.removeEventListener.bind(document)
    };
    window.__libraryWriteGate = {
      frame: () => advance(frames),
      timer: () => advance(timers),
      setHidden(value) {
        hidden = value;
        document.dispatchEvent(new Event("visibilitychange"));
      },
    };
  }, initiallyHidden);
}

async function expectLibraryPersistencePending(page) {
  await page.locator(".index-person-card").first().waitFor();
  await page.waitForFunction(() => __dashboardProbe.pending() === null);
}

async function expectAgedLibraryTouchPending(page) {
  await expectLibraryPersistencePending(page);
  assert.deepEqual(await page.evaluate(() => __libraryGets), [{ mode: "readonly", committed: true }],
    "cached People renders with only the original canonical read before the touch");
}

async function rewriteStoredLibrary(page, replace = false) {
  return page.evaluate(async (replace) => {
    const { readCachedJson } = await import("/js/cache.js");
    const entry = await readCachedJson(location.origin, "/api/library", { touchIntervalMs: Infinity });
    if (!entry?.recordId) throw new Error("Expected a committed canonical library record in the fixture");
    if (replace) entry.recordId = entry.recordId.replace(/^\d/, (digit) => digit === "1" ? "2" : "1");
    else entry.accessedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open("fanhao-android-cache");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction("responses", "readwrite");
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
        transaction.objectStore("responses").put(entry);
      });
      return __libraryRecordSummary(entry);
    } finally {
      db.close();
    }
  }, replace);
}

async function verifyConditionalSnapshot() {
  const context = await createDashboardContext();
  const metadataPath = "/api/library?peopleRevision=metadata";
  try {
    await observeLibraryPersistence(context);
    let offline = false;
    const revisions = [];
    const createPage = async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route((url) => url.origin !== base, (route) => route.abort());
      await page.route("**/api/**", (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === "/api/library") {
          revisions.push(url.searchParams.get("peopleRevision"));
          return offline ? route.abort() : route.continue();
        }
        return route.fulfill({ json: url.pathname === "/api/modules" ? { modules: [] } : {} });
      });
      return page;
    };
    const page = await createPage();
    await page.goto(base);
    await expectLibraryPersistencePending(page);
    await page.evaluate(() => __libraryWriteGate.frame());
    await page.evaluate(() => __libraryWriteGate.frame());
    await page.waitForFunction(() => __libraryPuts.some((entry) => entry.path === "/api/library" && entry.committed));
    const revision = await page.evaluate(() => __dashboardProbe.library().peopleRevision);
    assert.match(revision, /^[a-f0-9]{64}$/);

    conditionalFavoriteCount = 17;
    const response = page.waitForResponse((candidate) => new URL(candidate.url()).searchParams.get("peopleRevision") === revision);
    assert.equal(await page.evaluate(() => {
      return __dashboardProbe.loadDashboard();
    }), true);
    const matched = await response;
    assert.equal(matched.status(), 200);
    const metadata = await matched.json();
    assert.equal(metadata.peopleUnchanged, true);
    assert(!Object.hasOwn(metadata, "people"));
    assert.deepEqual(revisions, ["", revision]);
    await page.waitForFunction((key) => __libraryPuts.some((entry) => entry.path === key && entry.committed), metadataPath);
    const warm = await page.evaluate(() => ({
      favoriteCount: __dashboardProbe.library().user.favoriteCount,
      writes: __libraryPuts
    }));
    assert.equal(warm.favoriteCount, 17);
    assert.deepEqual(warm.writes.map((entry) => entry.path), ["/api/library", metadataPath], "warm refresh performs no additional full IndexedDB put");
    const [canonical, overlay] = warm.writes;
    assert.equal(canonical.people, size);
    assert.equal(overlay.people, undefined);
    assert(typeof canonical.recordId === "string" && canonical.recordId);
    assert.equal(overlay.snapshotRecordId, canonical.recordId);

    const aged = await rewriteStoredLibrary(page);
    offline = true;
    const failed = page.waitForEvent("requestfailed", (request) => new URL(request.url()).pathname === "/api/library");
    await page.reload({ waitUntil: "commit" });
    assert.equal(new URL((await failed).url()).searchParams.get("peopleRevision"), revision,
      "warm startup revalidates its cached revision");
    await page.waitForFunction(() => __dashboardProbe.library()?.user.favoriteCount === 17 && __dashboardProbe.pending() === null);
    await page.locator(".index-person-card").first().waitFor();
    const retained = await page.evaluate(() => ({ people: __dashboardProbe.library().people.length, writes: __libraryPuts.length }));
    assert.deepEqual(retained, { people: size, writes: 0 }, "offline People uses the cached overlay");
    await expectAgedLibraryTouchPending(page);
    await page.evaluate(() => __libraryWriteGate.frame());
    await page.evaluate(() => __libraryWriteGate.frame());
    await page.waitForFunction(() => __libraryPuts.some((entry) => entry.committed));
    const touched = await page.evaluate(() => ({ gets: __libraryGets, puts: __libraryPuts }));
    const { accessedAt, committed, ...preserved } = touched.puts[0];
    const { accessedAt: oldAccess, ...agedFields } = aged;
    assert(committed && Date.parse(accessedAt) > Date.parse(oldAccess));
    assert.deepEqual(preserved, agedFields, "the LRU touch preserves the canonical revision, record ID, size and update time");
    assert.deepEqual(revisions, ["", revision, revision]);
    console.log("Matching Android library refresh writes an offline metadata overlay.");

    for (const trigger of ["replaced", "account", "clear"]) {
      await rewriteStoredLibrary(page);
      const stalePage = await createPage();
      try {
        await stalePage.goto(base);
        await expectAgedLibraryTouchPending(stalePage);
        if (trigger === "replaced") {
          await rewriteStoredLibrary(stalePage, true);
        } else if (trigger === "account") {
          assert.equal(await stalePage.evaluate(async () => {
            const { setAccountOwner } = await import("/js/account-owner.js");
            setAccountOwner(location.origin, "pending");
            return __dashboardProbe.library();
          }), null);
        } else {
          await stalePage.evaluate(async () => {
            const { clearCachedResponses } = await import("/js/cache.js");
            await clearCachedResponses(location.origin);
          });
        }
        const before = await stalePage.evaluate(() => ({ gets: __libraryGets.length, puts: __libraryPuts.length }));
        await stalePage.evaluate(() => { __libraryWriteGate.frame(); __libraryWriteGate.frame(); });
        if (trigger === "replaced") {
          await stalePage.waitForFunction((count) => __libraryGets[count]?.mode === "readwrite" && __libraryGets[count].committed, before.gets);
        }
        const after = await stalePage.evaluate(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          return { gets: __libraryGets.length, puts: __libraryPuts.length };
        });
        assert.deepEqual(after, { gets: before.gets + Number(trigger === "replaced"), puts: before.puts }, trigger);
        if (trigger === "clear") {
          assert.equal(await stalePage.evaluate(async () => {
            const { readCachedJson } = await import("/js/cache.js");
            return readCachedJson(location.origin, "/api/library", { touchIntervalMs: Infinity });
          }), null, "deferred touch cannot repopulate a cleared canonical snapshot");
        }
      } finally {
        await stalePage.close();
      }
    }
    console.log("Aged offline library gives People a paint opportunity, touches once, and skips replaced, cleared and foreign-account records.");
  } finally {
    await context.close();
  }
}

async function verifyColdLibraryWriteTrigger(trigger) {
  const context = await createDashboardContext();
  try {
    await observeLibraryPersistence(context, trigger === "hidden");
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route((url) => url.origin !== base, (route) => route.abort());
    await page.route("**/api/**", (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/api/library") return route.continue();
      return route.fulfill({ json: pathname === "/api/modules" ? { modules: [] } : {} });
    });
    await page.goto(base);
    if (trigger !== "hidden") await expectLibraryPersistencePending(page);

    const stale = trigger === "cache-clear" || trigger === "account-change";
    if (trigger === "cache-clear") {
      await page.evaluate(async () => {
        const { clearCachedResponses } = await import("/js/cache.js");
        await clearCachedResponses(location.origin);
      });
    } else if (trigger === "account-change") {
      assert.equal(await page.evaluate(async () => {
        const { setAccountOwner } = await import("/js/account-owner.js");
        setAccountOwner(location.origin, "pending");
        return __dashboardProbe.library();
      }), null);
    } else if (trigger === "visibilitychange") {
      await page.evaluate(() => __libraryWriteGate.setHidden(false));
      await expectLibraryPersistencePending(page);
    }

    await page.evaluate((trigger) => {
      if (trigger === "pagehide") window.dispatchEvent(new Event("pagehide"));
      else if (trigger === "visibilitychange") __libraryWriteGate.setHidden(true);
      else if (trigger !== "hidden") __libraryWriteGate.timer();
    }, trigger);
    if (!stale) await page.waitForFunction(() => __libraryPuts.some((entry) => entry.committed));
    const result = await page.evaluate(async () => {
      __libraryWriteGate.frame();
      __libraryWriteGate.frame();
      __libraryWriteGate.timer();
      window.dispatchEvent(new Event("pagehide"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      return {
        puts: __libraryPuts.map(({ path, people }) => ({ path, people })) };
    });
    assert.deepEqual(result, {
      puts: stale ? [] : [{ path: "/api/library", people: size }] }, trigger);
  } finally {
    await context.close();
  }
}

async function verifyDeferredLibrary({ requireAccount = false } = {}) {
  const context = await createDashboardContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route((url) => url.origin !== base, (route) => route.abort());
    const revisions = [];
    let authProbes = 0;
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/library") {
        revisions.push(url.searchParams.get("peopleRevision"));
        return route.continue();
      }
      if (url.pathname === "/api/auth/status") authProbes++;
      if (url.pathname === "/api/modules" && requireAccount) {
        return route.fulfill({ status: 401, json: { error: "访问资料库需要登录用户账号",
          reason: "account-required", accountLoginRequired: true } });
      }
      return route.fulfill({ json: url.pathname === "/api/modules" ? { modules: [] } : {} });
    });

    const catalog = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/modules");
    await page.goto(`${base}/#tools`);
    const toolsRow = page.locator(".tools-native-page .tool-native-row").first();
    await toolsRow.waitFor();
    assert.equal((await catalog).status(), requireAccount ? 401 : 200);
    if (requireAccount) {
      await page.locator('#settingsOverlay[data-page="account"] .settings-account-group').waitFor();
      assert.equal(await page.locator("#connectForm").isVisible(), false);
    }
    assert.deepEqual(revisions, [], "Tools startup must not request a people snapshot");
    assert.equal(await page.evaluate(() => __dashboardProbe.pending() === null && __dashboardProbe.library() === null), true,
      "Tools startup must not schedule the snapshot after its first paint");
    assert.equal(authProbes, 0, "the catalog response supplies startup authentication without a separate status request");
    if (requireAccount) return;

    const peopleButton = page.locator('.bottom-nav-item[data-bottom-key="fanhao"]');
    const peopleCard = page.locator(".index-person-card").first();
    const request = page.waitForRequest((candidate) => new URL(candidate.url()).pathname === "/api/library");
    await peopleButton.click();
    await request;
    await peopleCard.waitFor();
    await page.waitForFunction(() => __dashboardProbe.pending() === null);
    assert.equal(await page.evaluate(() => __dashboardProbe.library()?.people.length), size);
    assert.deepEqual(revisions, [""], "People requests its snapshot once");
  } finally {
    await context.close();
  }
}

try {
  browser = await chromium.launch({ executablePath, headless: true });
  await verifyConditionalSnapshot();
  for (const trigger of ["timer", "pagehide", "visibilitychange", "hidden", "cache-clear", "account-change"]) {
    await verifyColdLibraryWriteTrigger(trigger);
  }
  console.log("Cold library persistence gives People a paint opportunity and handles timeout, backgrounding and stale owners.");
  await verifyDeferredLibrary();
  await verifyDeferredLibrary({ requireAccount: true });
  console.log("Tools skip the library snapshot until People requests it once; denied startup still opens account settings.");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
