import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createNavigationFixtureDocument } from "./fixtures/android-gallery-navigation-harness.mjs";
import { captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner, setAccountOwner } from "../android-client/www/js/account-owner.js";
import { formatNumber } from "../android-client/www/js/format.js";
import { absoluteUrl, imageUrlForWork, portraitUrlForPerson } from "../android-client/www/js/image.js";
import { compactWorkCardTitle, workGridMeta, workGridPerson } from "../android-client/www/modules/fanhao/features/works/card-presentation.js";
import { createWorkPageDataService } from "../android-client/www/modules/fanhao/features/works/page-data-service.js";

// Complete current search page, real presentation and account revision helpers.
// Request completion, focus, DOM, history and clocks are controlled; aborted
// requests deliberately settle. No service, library or device is accessed.
const source = fs.readFileSync(new URL("../android-client/www/modules/fanhao/search-page.js", import.meta.url), "utf8");
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {} } });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const flush = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
const result = tag => ({ people: [{ id: `person-${tag}`, name: `Synthetic ${tag}`, workCount: 3 }], works: [] });
const event = (type, values = {}) => ({ type, bubbles: false, preventDefault() { this.defaultPrevented = true; }, ...values });
let sequence = 0, cases = 0;
function fixture() {
  const document = createNavigationFixtureDocument(), prototype = Object.getPrototypeOf(document.body);
  document.activeElement = document.body;
  document.createElementNS = (_ns, tag) => document.createElement(tag);
  if (!Object.getOwnPropertyDescriptor(prototype, "isConnected")) Object.defineProperty(prototype, "isConnected", { get() { return this.ownerDocument.body.contains(this); } });
  if (!Object.getOwnPropertyDescriptor(prototype, "firstElementChild")) Object.defineProperty(prototype, "firstElementChild", { get() { return this.children[0] || null; } });
  prototype.focus = function() {
    if (!this.isConnected || document.activeElement === this) return;
    const previous = document.activeElement; document.activeElement = this;
    previous?.dispatchEvent(event("blur")); this.dispatchEvent(event("focus"));
  };
  prototype.blur = function() { if (document.activeElement === this) document.body.focus(); };
  const timers = new Map(), frames = [], reads = [], warms = [], navigation = [], preserved = [], storage = new Map(), listeners = new Map();
  let timerId = 0, base = `https://search-${++sequence}-a.fixture.invalid`;
  const A = base, B = `https://search-${sequence}-b.fixture.invalid`;
  setAccountOwner(A, "guest", { force: true }); setAccountOwner(B, "guest", { force: true });
  const window = { setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }, requestAnimationFrame: callback => frames.push(callback),
    addEventListener(type, callback) { const values = listeners.get(type) || []; values.push(callback); listeners.set(type, values); },
    open: (...args) => navigation.push(["external", ...args]) };
  const emit = type => { for (const callback of listeners.get(type) || []) callback(); };
  const content = document.createElement("main"); document.body.append(content);
  const context = vm.createContext({ document, window, console, AbortController, captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner,
    formatNumber, absoluteUrl, imageUrlForWork, portraitUrlForPerson, compactWorkCardTitle, workGridMeta, workGridPerson,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } });
  const create = vm.runInContext(`(function(){${source.replace(/^import[^\n]*\n/gm, "").replace(/^export /gm, "")}\nreturn createFanhaoSearchPage;})()`, context);
  const page = create({ els: { viewContent: content }, getActiveUrl: () => base,
    getSearchParams: () => ({ category: "western" }),
    warmSearch: (query, options) => warms.push({ query, options }),
    fetchSuggestions(query, options) { const read = { query, options, ...deferred() }; reads.push(read); return read.promise; },
    preserveQuery: query => preserved.push(query), goBack: () => navigation.push(["back"]),
    showView: (...args) => { navigation.push(args); emit("fanhaoViewWillRender"); } });
  let input;
  const f = { A, B, document, content, reads, warms, navigation, preserved, storage, emit,
    render(query = "") { const view = page.render(query); input = view.input; while (frames.length) frames.shift()(); input.focus(); return view; },
    type(value) { input.value = value; input.dispatchEvent(event("input")); },
    async tick(delay) { for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); timer.callback(); } await flush(); },
    suggest: () => content.querySelector(".fanhao-search-suggestions"),
    buttons: () => content.querySelectorAll(".fanhao-search-suggestion"),
    switchSource() { base = B; },
    switchAccount() { setAccountOwner(base, "guest", { force: true }); },
  };
  f.render(); return f;
}
async function run(name, task) { const f = fixture(); await task(f); cases++; console.log(`PASS ${name}`); }
await run("current suggestions navigate with the visible query and scope", async f => {
  f.type("A"); await f.tick(220); assert.equal(f.reads[0].query, "A");
  f.reads[0].resolve(result("A")); await flush(); assert.equal(f.suggest().hidden, false);
  f.buttons()[0].click(); assert.deepEqual(f.preserved, ["A"]);
  assert.equal(f.navigation[0][0], "personDetail"); assert.equal(f.navigation[0][1].personId, "person-A");
  assert.equal(f.navigation[0][1].scope, "western");
});
for (const boundary of ["source", "account"]) await run(`${boundary} prevents late responses and old controls from reviving suggestions`, async f => {
  f.type("same"); await f.tick(220); const oldForm = f.content.querySelector("form");
  if (boundary === "source") f.switchSource();
  if (boundary === "account") f.switchAccount();
  f.reads[0].resolve(result("old")); await flush();
  assert.equal(f.buttons().length, 0);
  oldForm.dispatchEvent(event("submit")); assert.equal(f.navigation.length, 0);
});
for (const boundary of ["input", "navigation", "account"]) await run(`superseding idle preparation on ${boundary} aborts the old request`, async f => {
  f.type("A"); await f.tick(220); f.reads[0].resolve(result("A")); await flush(); await f.tick(550);
  assert.equal(f.warms.length, 1);
  if (boundary === "input") f.type("B");
  if (boundary === "navigation") f.emit("fanhaoViewWillRender");
  if (boundary === "account") { f.switchAccount(); f.emit("fanhaoAccountOwnerChanged"); }
  assert.equal(f.warms[0].options.signal.aborted, true);
});
function pageReads() {
  const reads = [], writes = [];
  const service = createWorkPageDataService({
    fetchJson(_base, _path, options) {
      const read = { ...deferred(), options };
      reads.push(read);
      return read.promise; // Deliberately finish even when the old signal aborts.
    },
    writeCachedJson: async (_base, _path, data) => { writes.push(data); }
  });
  return { service, reads, writes };
}
for (const cancelled of [true, false]) await run(`page-data service ${cancelled ? "retires canceled" : "reuses matching"} in-flight warming`, async f => {
  const { service, reads, writes } = pageReads();
  const path = "/api/fanhao/search?q=synthetic&limit=48", controller = new AbortController();
  const warm = service.warm(f.A, [path], { signal: controller.signal });
  if (cancelled) controller.abort();
  const live = service.load(f.A, path, { reuseWarmed: true });
  assert.equal(reads.length, cancelled ? 2 : 1);
  if (cancelled) { reads[0].resolve(result("discarded")); await warm; assert.deepEqual(writes, []); }
  reads.at(-1).resolve(result("accepted"));
  assert.deepEqual((await live).data, result("accepted"));
  await warm;
  assert.deepEqual(writes, [result("accepted")]);
});
await run("completed warm data cannot cross a same-account revision", async f => {
  let requests = 0;
  const service = createWorkPageDataService({ fetchJson: async () => result(++requests), writeCachedJson: async () => {} });
  const path = "/api/fanhao/search?q=synthetic&limit=48";
  await service.warm(f.A, [path], { signal: new AbortController().signal });
  f.switchAccount();
  assert.deepEqual((await service.load(f.A, path, { reuseWarmed: true })).data, result(2));
});
await run("leaving and reopening a work list immediately starts an independent read", async f => {
  const { service, reads, writes } = pageReads();
  const path = "/api/works?limit=48&offset=0&sort=updated&filter=all";
  const previous = new AbortController();
  const left = service.load(f.A, path, { signal: previous.signal });
  previous.abort();
  const reopened = service.load(f.A, path, { signal: new AbortController().signal });
  assert.equal(reads.length, 2, "the reopened list must not wait for the canceled transport");
  assert.equal(reads[0].options.signal.aborted, true);
  assert.equal(await left, null, "the retired list settles before its old transport replies");
  reads[0].resolve(result("retired"));
  await flush();
  const shared = service.fetch(f.A, path);
  assert.equal(reads.length, 2, "the retired transport cannot evict the replacement request");
  reads[1].resolve(result("reopened"));
  assert.deepEqual((await reopened).data, result("reopened"));
  assert.deepEqual(await shared, result("reopened"));
  assert.deepEqual(writes, [result("reopened")]);
});
await run("an in-flight list cannot cross a same-account revision", async f => {
  const { service, reads, writes } = pageReads();
  const path = "/api/favorites?limit=48&offset=0";
  const old = service.load(f.A, path);
  f.switchAccount();
  const current = service.load(f.A, path);
  assert.equal(reads.length, 2, "a replacement session must start its own transport");
  reads[1].resolve(result("current account"));
  assert.deepEqual((await current).data, result("current account"));
  reads[0].resolve(result("old account"));
  assert.equal(await old, null);
  assert.deepEqual(writes, [result("current account")]);
});
await run("a foreground search can finish a shared request after prefetch cancellation", async f => {
  const { service, reads, writes } = pageReads();
  const path = "/api/fanhao/search?q=synthetic&limit=48";
  const preload = new AbortController();
  const warm = service.warm(f.A, [path], { signal: preload.signal });
  const submitted = service.load(f.A, path, { reuseWarmed: true });
  assert.equal(reads.length, 1);
  preload.abort();
  assert.equal(reads[0].options.signal.aborted, false, "one caller must not cancel the foreground caller's transport");
  await warm;
  reads[0].resolve(result("submitted"));
  assert.deepEqual((await submitted).data, result("submitted"));
  assert.deepEqual(writes, [result("submitted")]);
});
for (const cacheHit of [true, false]) await run(`studio index uses the ${cacheHit ? "current" : "old"} cached page on a single failed network read`, async f => {
  const legacyCachePath = "/api/studios?limit=500";
  const path = `${legacyCachePath}&sort=localCount`;
  const read = deferred();
  const cacheReads = [], networkReads = [], displayed = [];
  const cache = { payload: { makers: [{ id: "fixture" }] } };
  const service = createWorkPageDataService({
    fetchJson(_base, target) { networkReads.push(target); return read.promise; },
    async readCachedJson(_base, target) {
      cacheReads.push(target);
      return target === (cacheHit ? path : legacyCachePath) ? cache : null;
    },
    writeCachedJson: async () => {}
  });
  const offline = assert.rejects(service.load(f.A, path, {
    legacyCachePath, onCached: (payload) => displayed.push(payload)
  }), /offline/);
  await flush();
  assert.deepEqual(displayed, [cache.payload], "cached results render before the network response");
  read.reject(new Error("offline"));
  await offline;
  assert.deepEqual(cacheReads, cacheHit ? [path] : [path, legacyCachePath]);
  assert.deepEqual(networkReads, [path], "the legacy endpoint is only a cache key");
});
await run("late old studio cache cannot display across an account revision", async f => {
  const legacyCachePath = "/api/studios?limit=500";
  const path = `${legacyCachePath}&sort=localCount`;
  const cacheRead = deferred(), networkRead = deferred(), cacheReads = [];
  const service = createWorkPageDataService({
    fetchJson: () => networkRead.promise,
    async readCachedJson(_base, target) {
      cacheReads.push(target);
      return target === legacyCachePath ? cacheRead.promise : null;
    },
    writeCachedJson: async () => {}
  });
  const page = service.load(f.A, path, { legacyCachePath, onCached: () => assert.fail("obsolete account rendered a cached studio") });
  await flush();
  assert.deepEqual(cacheReads, [path, legacyCachePath]);
  f.switchAccount();
  cacheRead.resolve({ payload: { makers: [{ id: "old" }] } });
  networkRead.reject(new Error("old request failed"));
  assert.equal(await page, null);
});
console.log(`Android FanHao search suggestions: ${cases} cases PASS`);
if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage); else delete globalThis.localStorage;
