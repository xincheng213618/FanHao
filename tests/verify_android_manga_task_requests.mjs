import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { channelAccountBoundary, createNavigationFixtureDocument } from "./fixtures/android-gallery-navigation-harness.mjs";
import { setAccountOwner } from "../android-client/www/js/account-owner.js";
import { absoluteUrl } from "../android-client/www/js/image.js";
import { formatBytes, formatDate, formatNumber, formatTime } from "../android-client/www/js/format.js";

// Full current channel factory/task/summary methods run against synthetic DOM,
// clocks, HTTP and cache boundaries. Accepted mutations are not aborted. This
// never connects to an application service, collector, media or real database.
const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const source = read("android-client/www/platform/content-index/channel-views.js");
const plain = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const comic = title => ({ id: "same-comic", title, sourceUrl: "https://synthetic.invalid/comic", chapters: [] });
const running = (title = "old", kind = "update") => ({ id: "same-job", comicId: "same-comic", title, kind, status: "running", progressPercent: 12 });
const complete = title => ({ ...running(title), status: "complete", progressPercent: 100 });
let sequence = 0;

function harness(input = source) {
  const A = `https://synthetic-manga-${++sequence}-a.invalid`, B = `https://synthetic-manga-${sequence}-b.invalid`;
  let activeUrl = A, clockId = 0;
  setAccountOwner(A, "guest", { force: true }); setAccountOwner(B, "guest", { force: true });
  const document = createNavigationFixtureDocument(), proto = Object.getPrototypeOf(document.body);
  if (!Object.getOwnPropertyDescriptor(proto, "isConnected")) Object.defineProperty(proto, "isConnected", { get() { return this.ownerDocument.body.contains(this); } });
  if (!Object.getOwnPropertyDescriptor(proto, "childElementCount")) Object.defineProperty(proto, "childElementCount", { get() { return this.children.length; } });
  if (!proto.prepend) proto.prepend = function(...nodes) {
    const first = this.children[0];
    if (first) first.before(...nodes); else this.append(...nodes);
  };
  if (!proto.__mangaPanelDom) {
    const queryAll = proto.querySelectorAll, attribute = proto.getAttribute;
    proto.querySelectorAll = function(selector) {
      const parts = selector.trim().split(/\s+/u);
      if (parts.length < 2 || selector.startsWith(":scope")) return queryAll.call(this, selector);
      return queryAll.call(this, parts.at(-1)).filter(node => {
        let ancestor = node.parentNode;
        for (let index = parts.length - 2; index >= 0; index--) {
          while (ancestor && ancestor !== this.parentNode && !ancestor.matches?.(parts[index])) ancestor = ancestor.parentNode;
          if (!ancestor || ancestor === this.parentNode) return false;
          ancestor = ancestor.parentNode;
        }
        return true;
      });
    };
    proto.getAttribute = function(name) { return name === "hidden" ? (this.hidden ? "" : null) : attribute.call(this, name); };
    Object.defineProperty(proto, "__mangaPanelDom", { value: true });
  }
  document.activeElement = document.body;
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    node.style = { removeProperty() {} };
    if (["INPUT", "BUTTON", "SELECT", "TEXTAREA"].includes(node.tagName)) node.disabled = false;
    if (["INPUT", "TEXTAREA"].includes(node.tagName)) node.readOnly = false;
    return node;
  };
  const els = Object.fromEntries(["viewContent", "viewTitle", "viewMeta", "viewKicker"].map(key => [key, document.createElement("div")]));
  document.body.append(...Object.values(els));
  const timers = new Map(), network = [], confirmations = [];
  const calls = { fetch: [], writes: [], renders: 0, backs: 0, errors: [] };
  const context = vm.createContext({
    ...channelAccountBoundary, document, console, URL, URLSearchParams, AbortController,
    absoluteUrl, formatBytes, formatDate, formatNumber, formatTime,
    isChannelFavorite: () => false, toggleChannelFavorite: () => ({ favorite: true, items: [] }),
    window: { history: { back() {} }, requestAnimationFrame() {}, addEventListener() {}, removeEventListener() {},
      setTimeout(fn, delay) { const id = ++clockId; timers.set(id, { fn, delay }); return id; }, clearTimeout(id) { timers.delete(id); } },
    localStorage: { getItem() { return null; }, setItem() {} },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    readCachedJson: async () => null, writeCachedJson: async (...args) => { calls.writes.push(args); },
    fetchJson: async (base, path, options = {}) => {
      assert([A, B].includes(base), "Synthetic source only");
      calls.fetch.push({ base, path, options });
      assert(network.length, `Unexpected HTTP ${options.method || "GET"} ${path}`);
      const value = network.shift();
      if (value instanceof Error) throw value;
      return await (value?.promise || value);
    }
  });
  const exposure = /  return \{\r?\n(?=    deactivate:)/;
  assert(exposure.test(input));
  const execute = input.replace(exposure, `  return {
    __tasks: { startMangaAdd, startMangaUpdate, watchMangaAdd, watchMangaUpdate, refreshMangaDetail,
      refreshMangaTaskJobs, ensureMangaTaskMonitor, retryMangaTask, clearFinishedMangaTaskHistory,
      syncMangaLibraryActions, syncMangaTaskManager,
      deleteMangaComic, renderMangaComic, createMangaLibraryActions, createMangaTaskManager,
      state: () => ({ add: mangaAddJob, jobs: mangaTaskJobs, updates: [...mangaUpdateJobs],
        error: mangaTaskError, actionError: mangaTaskActionError, clearing: mangaTaskClearing,
        retrying: [...mangaTaskRetrying], actionErrors: [...mangaTaskActionErrors], monitor: mangaTaskMonitor }),
      seed: (job) => { mergeMangaTaskJob(job); if (job.kind === 'add') updateMangaAddState(job); } },
`).replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "");
  vm.runInContext(execute, context, { filename: "actual-manga-task-channel.js" });
  const factory = context.createChannelViews({
    els, getActiveUrl: () => activeUrl, getChannelLimit: () => 24, increaseChannelLimit() {},
    openInLibrary() {}, setActiveBottom() {}, renderCurrentView() { calls.renders++; },
    renderCurrentViewPreservingScroll() { calls.renders++; }, goBack() { calls.backs++; },
    requestConfirmation: async () => { const value = confirmations.length ? confirmations.shift() : true; return await (value?.promise || value); }
  });
  const tasks = factory.__tasks;
  return {
    A, B, tasks, factory, els, document, timers, network, confirmations, calls,
    state: () => plain(tasks.state()),
    render(title = "current") { tasks.renderMangaComic(comic(title)); },
    library() { els.viewContent.replaceChildren(tasks.createMangaLibraryActions(), tasks.createMangaTaskManager()); },
    switchSource() { activeUrl = activeUrl === A ? B : A; },
    switchAccount() { setAccountOwner(activeUrl, "account:synthetic", { force: true }); },
    async tick(delay = 1200) {
      const due = [...timers].filter(([, value]) => value.delay === delay);
      for (const [id, value] of due) { timers.delete(id); value.fn(); }
      await flush();
    }
  };
}

const tests = [];
const test = (name, run) => tests.push({ name, run });
for (const change of ["source", "account"]) {
  const switchOwner = h => change === "source" ? h.switchSource() : h.switchAccount();
  for (const kind of ["add", "update"]) test(`${kind} accepted POST after ${change} switch cannot populate new task state`, async input => {
    const h = harness(input), pending = deferred(); h.render("old"); h.network.push(pending);
    const task = kind === "add" ? h.tasks.startMangaAdd("https://synthetic.invalid/book") : h.tasks.startMangaUpdate(comic("old"));
    await flush(); switchOwner(h); h.render("fresh");
    pending.resolve({ job: running("old", kind) }); await task; await flush();
    assert.equal(h.state().jobs.length, 0, "Late accepted old mutation must not enter the new owner task list");
    assert.equal(h.state().updates.length, 0, "Old task state must not disable the same comic in the new owner");
    assert.equal(h.calls.fetch.length, 1, "No follow-up polling or cancellation request may be sent to the new source");
    assert.equal(h.calls.fetch[0].options.signal, undefined, "Accepted server mutation remains independent of the view lifecycle");
  });
  for (const kind of ["add", "update"]) test(`${kind} poll delay stops before issuing HTTP after ${change} switch`, async input => {
    const h = harness(input); h.render(); const job = running("old", kind); h.tasks.seed(job);
    const poll = kind === "add" ? h.tasks.watchMangaAdd(job.id) : h.tasks.watchMangaUpdate(job.comicId, comic("old"));
    switchOwner(h); h.network.push({ job: complete("old") }, { comic: comic("old") }); await h.tick(); await poll;
    assert.equal(h.calls.fetch.length, 0, "Stale polling delay must not issue a request under the new owner");
  });
  test(`late detail refresh after ${change} switch cannot repaint same-ID page or cache`, async input => {
    const h = harness(input), pending = deferred(); h.render("old"); h.network.push(pending);
    const refresh = h.tasks.refreshMangaDetail("same-comic");
    switchOwner(h); h.render("fresh"); const panel = h.els.viewContent.querySelector(".manga-detail-summary");
    pending.resolve({ comic: comic("old-response"), update: { status: "idle" } }); await refresh;
    assert.equal(h.els.viewContent.querySelector(".manga-detail-summary"), panel, "Same-ID new page must remain mounted");
    assert(h.els.viewContent.textContent.includes("fresh")); assert.equal(h.calls.writes.length, 0);
  });
  for (const reject of [false, true]) test(`late ${reject ? "failed" : "successful"} update poll after ${change} switch cannot alter new same-ID job`, async input => {
    const h = harness(input), pending = deferred(); h.render("old"); h.tasks.seed(running());
    h.network.push(pending); const poll = h.tasks.watchMangaUpdate("same-comic", comic("old")); await h.tick();
    switchOwner(h); h.render("fresh"); h.tasks.seed(running("fresh"));
    if (reject) pending.reject(new Error("Old source unavailable")); else pending.resolve({ job: complete("old") });
    await poll; await flush();
    assert.equal(h.state().updates[0][1].title, "fresh", "Old poll must not overwrite new job state");
    assert.equal(h.state().updates[0][1].status, "running");
    assert(!h.els.viewContent.textContent.includes("Old source unavailable"));
  });
  test(`late add polling success or failure after ${change} switch preserves the replacement add task`, async input => {
    for (const reject of [false, true]) {
      const h = harness(input), pending = deferred(); h.library(); h.tasks.seed(running("old", "add"));
      h.network.push(pending); const poll = h.tasks.watchMangaAdd("same-job"); await h.tick();
      switchOwner(h); h.library(); h.tasks.seed(running("fresh", "add"));
      if (reject) pending.reject(new Error("Old add polling failed")); else pending.resolve({ job: complete("old") });
      await poll;
      assert.equal(h.state().add.title, "fresh", "Late add status cannot change the new owner's same-ID job");
      assert.equal(h.state().add.status, "running"); assert.equal(h.calls.renders, 0);
    }
  });
  test(`late task list after ${change} switch cannot publish old jobs`, async input => {
    const h = harness(input), pending = deferred(); h.library(); h.network.push(pending);
    const read = h.tasks.refreshMangaTaskJobs(); switchOwner(h); h.library();
    pending.resolve({ jobs: [running("old")] }); await read;
    assert.equal(h.state().jobs.length, 0, "Old list response must not populate the new owner state");
  });
}
test("current add polling settles normally and keeps single-flight", async input => {
  const h = harness(input); h.library(); h.network.push({ job: running("current", "add") });
  await h.tasks.startMangaAdd("https://synthetic.invalid/book");
  const first = h.tasks.watchMangaAdd("same-job"), second = h.tasks.watchMangaAdd("same-job");
  assert.equal(first, second);
  h.network.push({ job: complete("current") }); await h.tick(); await first;
  assert.equal(h.state().add.status, "complete"); assert.equal(h.calls.renders, 1);
  assert.equal(h.calls.fetch.length, 2);
  assert(h.calls.fetch.every(call => call.base === h.A && call.options.accountScope?.origin === h.A));
});
test("current update continues after ordinary module deactivation and refreshes its owner", async input => {
  const h = harness(input); h.render(); h.network.push({ job: running("current") });
  await h.tasks.startMangaUpdate(comic("current"));
  const first = h.tasks.watchMangaUpdate("same-comic"), second = h.tasks.watchMangaUpdate("same-comic");
  assert.equal(first, second); h.factory.deactivate();
  h.network.push({ job: complete("current") }, { comic: comic("refreshed"), update: complete("current") });
  await h.tick(); await first;
  assert(h.els.viewContent.textContent.includes("refreshed"));
  assert.equal(h.calls.writes.length, 1); assert.equal(h.calls.writes[0][0], h.A);
  assert.equal(h.calls.writes[0][3].fence.account.origin, h.A);
  assert.equal(h.calls.fetch.length, 3);
});
test("accepted collection keeps its progress and submit lock through a temporary status failure", async input => {
  const h = harness(input); h.library(); addToggle(h).click(); const controls = addControls(h);
  editAdd(controls.field, "https://synthetic.invalid/status-recovery");
  h.network.push({ job: { ...running("accepted collection", "add"), comicAvailable: false } });
  submitAdd(h); await flush();
  const poll = h.tasks.watchMangaAdd("same-job");
  h.network.push(Object.assign(new Error("Synthetic status unavailable"), { status: 503 }));
  await h.tick();
  assert.equal(h.state().add.status, "running", "Temporary status error must preserve the accepted collection");
  assert.equal(h.state().add.progressPercent, 12);
  assert(controls.submit.disabled && controls.field.readOnly);
  await h.tick();
  assert.equal(h.calls.fetch.length, 2, "A temporary failure backs off before reading again");
  h.network.push({ job: { ...complete("recovered collection"), kind: "add" } });
  await h.tick(4000); await poll;
  assert.equal(h.state().add.status, "complete"); assert.equal(h.calls.renders, 1);
  assert.equal(h.calls.fetch.filter(call => call.options.method === "POST").length, 1);
});
test("accepted update preserves the last progress through a rate-limited status read", async input => {
  const h = harness(input); h.render(); h.network.push({ job: running("accepted update") });
  await h.tasks.startMangaUpdate(comic("current"));
  const poll = h.tasks.watchMangaUpdate("same-comic");
  h.network.push(Object.assign(new Error("Synthetic rate limit"), { statusCode: 429 }));
  await h.tick();
  assert.equal(h.state().updates[0][1].status, "running", "Rate-limited read must preserve the accepted update");
  assert.equal(h.state().updates[0][1].progressPercent, 12);
  assert.equal(h.els.viewContent.querySelector("[data-manga-update]").disabled, true);
  assert.equal(h.els.viewContent.querySelector("[data-manga-delete]").disabled, true);
  h.network.push({ job: complete("recovered update") }, { comic: comic("updated after reconnect"), update: complete() });
  await h.tick(4000); await poll;
  assert.equal(h.state().updates[0][1].status, "complete");
  assert(h.els.viewContent.textContent.includes("updated after reconnect"));
  assert.equal(h.calls.fetch.filter(call => call.options.method === "POST").length, 1);
});
test("status read retry does not cross a server or account switch", async input => {
  for (const change of ["source", "account"]) for (const kind of ["add", "update"]) {
    const h = harness(input);
    h.render("old"); h.tasks.seed(running("old", kind));
    const poll = kind === "add" ? h.tasks.watchMangaAdd("same-job") : h.tasks.watchMangaUpdate("same-comic");
    h.network.push(new Error("Synthetic connection loss"));
    await h.tick();
    assert([...h.timers.values()].some(timer => timer.delay === 4000));
    if (change === "source") h.switchSource(); else h.switchAccount();
    h.render("fresh"); h.tasks.seed(running("fresh", kind));
    await h.tick(4000); await poll;
    assert.equal(h.calls.fetch.length, 1, `${kind} delayed retry must stay with its original ${change}`);
    assert.equal(h.state().updates[0][1].title, "fresh");
  }
});
test("completed updates survive a failed catalog GET and expose a read-only retry", async input => {
  for (const receipt of ["immediate", "polled"]) {
    const h = harness(input); h.render("previous catalog");
    const failure = Object.assign(new Error("Synthetic catalog unavailable"), { status: 503 });
    if (receipt === "immediate") {
      h.network.push({ job: complete("finished update") }, failure);
      await h.tasks.startMangaUpdate(comic("current"));
    } else {
      h.network.push({ job: running("current") });
      await h.tasks.startMangaUpdate(comic("current"));
      const poll = h.tasks.watchMangaUpdate("same-comic");
      h.network.push({ job: complete("finished update") }, failure);
      await h.tick(); await poll;
    }
    assert.equal(h.state().updates[0][1].status, "complete", "Catalog GET failure must not overwrite a completed update receipt");
    assert(h.els.viewContent.textContent.includes("previous catalog"));
    const notice = h.els.viewContent.querySelector(".manga-cache-notice"), retry = notice?.querySelector("button");
    retry.click(); await flush();
    assert.equal(h.calls.renders, 1);
    assert.equal(h.calls.fetch.filter(call => call.options.method === "POST").length, 1);
  }
});
test("a late catalog error cannot overwrite a newer accepted update", async input => {
  const h = harness(input), previousCatalog = deferred(); h.render();
  h.network.push({ job: { ...running("old update"), startedAt: "2026-08-30T12:00:00Z" } });
  await h.tasks.startMangaUpdate(comic("current"));
  const old = h.tasks.watchMangaUpdate("same-comic");
  h.network.push({ job: complete("old update") }, previousCatalog);
  await h.tick();
  const newer = { ...running("newer update"), id: "new-job", startedAt: "2026-09-01T12:00:00Z" };
  h.network.push({ job: newer });
  await h.tasks.startMangaUpdate(comic("current"));
  const newPoll = h.tasks.watchMangaUpdate("same-comic");
  assert.notEqual(newPoll, old, "A pending catalog GET must not occupy the next update's status poll");
  previousCatalog.reject(Object.assign(new Error("Synthetic older catalog unavailable"), { status: 503 }));
  await old;
  assert.equal(h.state().updates[0][1].id, newer.id);
  assert.equal(h.state().updates[0][1].status, "running");
  assert.equal(h.els.viewContent.querySelector(".manga-cache-notice"), null);
  h.network.push({ job: { ...newer, status: "complete" } }, { comic: comic("newer catalog") });
  await h.tick(); await newPoll;
  assert(h.els.viewContent.textContent.includes("newer catalog"));
});
for (const result of [
  { name: "incomplete chapter", failedChapters: 1, completedChapters: 0, message: "采集未完成，1 章未完整保存" },
  { name: "collector exit", failedChapters: 0, completedChapters: 2, message: "采集器退出代码 1" }
]) test(`a partial update publishes saved chapters and keeps its failure state after ${result.name}`, async input => {
  const h = harness(input); h.render(); h.network.push({ job: running("current") });
  await h.tasks.startMangaUpdate(comic("current"));
  const poll = h.tasks.watchMangaUpdate("same-comic");
  const partial = { ...running("current"), status: "failed", comicAvailable: true, failedChapters: result.failedChapters,
    completedChapters: result.completedChapters, message: result.message };
  h.network.push({ job: partial }, { comic: comic("saved before failure"), update: partial });
  await h.tick(); await poll;
  assert(h.els.viewContent.textContent.includes("saved before failure"));
  assert(h.els.viewContent.textContent.includes(partial.message));
  assert.equal(h.calls.writes.length, 1);
  assert.equal(h.calls.fetch.length, 3);
});
test("new source same-ID update can start and old poll finalization cannot remove its monitor", async input => {
  const h = harness(input), old = deferred(), fresh = deferred(); h.render("old"); h.tasks.seed(running());
  h.network.push(old); const oldPoll = h.tasks.watchMangaUpdate("same-comic"); await h.tick();
  h.switchSource(); h.render("fresh"); h.network.push({ job: running("fresh") });
  await h.tasks.startMangaUpdate(comic("fresh"));
  const freshPoll = h.tasks.watchMangaUpdate("same-comic");
  h.network.push(fresh); await h.tick(); old.resolve({ job: complete("old") }); await oldPoll;
  assert.equal(h.tasks.watchMangaUpdate("same-comic"), freshPoll, "Old finalization cannot remove a new same-ID poll");
  fresh.resolve({ job: { status: "idle" } }); await freshPoll;
});
test("accepted add survives ordinary navigation, while old controls cannot start writes after source switch", async input => {
  const h = harness(input), pending = deferred(); h.render("old");
  const update = h.els.viewContent.querySelector("[data-manga-update]");
  h.switchSource(); h.render("fresh"); update.click(); await flush();
  assert.equal(h.calls.fetch.length, 0);
  h.network.push(pending); const start = h.tasks.startMangaAdd("https://synthetic.invalid/book");
  h.factory.deactivate(); pending.resolve({ job: running("fresh", "add") }); await start;
  assert.equal(h.state().add.status, "running");
  assert.equal(h.calls.fetch[0].options.signal, undefined);
});
test("clear-history confirmation cannot target a replacement source", async input => {
  const h = harness(input), confirm = deferred(); h.library(); h.tasks.seed(complete("old"));
  h.confirmations.push(confirm); const clear = h.tasks.clearFinishedMangaTaskHistory();
  h.switchSource(); h.library(); confirm.resolve(true); await clear;
  assert.equal(h.calls.fetch.length, 0, "An obsolete confirmation cannot delete the replacement source's history");
});
test("accepted retry success/failure cannot modify replacement owner state", async input => {
  for (const reject of [false, true]) {
    const h = harness(input), pending = deferred(); h.library(); h.network.push(pending);
    const retry = h.tasks.retryMangaTask({ ...running(), status: "failed" });
    h.switchSource(); h.library(); h.tasks.seed(running("fresh"));
    if (reject) pending.reject(new Error("Old retry failed")); else pending.resolve({ job: running("old") });
    await retry;
    assert.equal(h.state().jobs[0].title, "fresh"); assert.equal(h.state().actionErrors.length, 0);
    assert.equal(h.calls.fetch.length, 1);
  }
});
test("accepted history cleanup cannot prune new source jobs or leave its controls busy", async input => {
  for (const reject of [false, true]) {
    const h = harness(input), pending = deferred(); h.library(); h.tasks.seed(complete("old"));
    h.network.push(pending); const clear = h.tasks.clearFinishedMangaTaskHistory(); await flush();
    h.switchSource(); h.library(); h.tasks.seed(complete("fresh"));
    if (reject) pending.reject(new Error("Old clear failed")); else pending.resolve({ ok: true });
    await clear;
    assert.equal(h.state().jobs.length, 1, "Old cleanup must not remove the new owner's finished task");
    assert.equal(h.state().jobs[0].title, "fresh"); assert.equal(h.state().clearing, false);
    assert.equal(h.state().actionError, ""); assert.equal(h.calls.fetch.length, 1);
  }
});
test("delete confirmation and accepted completion cannot act on a replacement source", async input => {
  for (const stage of ["confirmation", "success", "failure"]) {
    const h = harness(input), pending = deferred(); h.render("old");
    if (stage === "confirmation") h.confirmations.push(pending); else h.network.push(pending);
    const remove = h.tasks.deleteMangaComic(comic("old")); await flush();
    h.switchSource(); h.render("fresh"); h.tasks.seed(running("fresh"));
    if (stage === "failure") pending.reject(new Error("Old delete failed")); else pending.resolve(stage === "confirmation" ? true : { ok: true });
    await remove;
    assert.equal(h.calls.fetch.length, stage === "confirmation" ? 0 : 1);
    assert.equal(h.calls.backs, 0, "Old delete completion must not navigate away from the new source");
    assert.equal(h.state().updates[0][1].title, "fresh");
    assert(h.els.viewContent.textContent.includes("fresh"));
  }
});
test("current history cleanup and retry retain their normal results", async input => {
  const h = harness(input); h.library(); h.tasks.seed(complete("finished"));
  h.network.push({ ok: true }, { jobs: [] }); await h.tasks.clearFinishedMangaTaskHistory();
  assert.equal(h.state().jobs.length, 0); assert.equal(h.state().clearing, false);
  h.tasks.seed({ ...running("retry"), status: "failed" });
  h.network.push({ job: running("retry") }, { jobs: [running("retry")] });
  await h.tasks.retryMangaTask({ ...running("retry"), status: "failed" }); await flush();
  assert.equal(h.state().jobs[0].status, "running"); assert.equal(h.state().retrying.length, 0);
  h.els.viewContent.replaceChildren();
});
test("a successful history cleanup immediately publishes the fresh task list", async input => {
  const h = harness(input);
  h.library(); h.tasks.seed(complete("finished history"));
  const fresh = { ...running("another client started a task"), id: "external-job", comicAvailable: false };
  h.network.push({ ok: true }, { jobs: [fresh] });
  await h.tasks.clearFinishedMangaTaskHistory();
  assert.deepEqual(h.state().jobs.map(job => job.id), [fresh.id], "The post-cleanup list may contain a newly started task");
  assert.equal(h.state().clearing, false);
  assert.deepEqual(h.calls.fetch.map(({ path, options }) => [options.method || "GET", path]), [
    ["DELETE", "/api/manga/jobs/history"], ["GET", "/api/manga/jobs?limit=12"]
  ]);
});
test("task monitor drops a late old-source failure and its finalizer preserves the new monitor", async input => {
  const h = harness(input), old = deferred(), fresh = deferred(); h.library(); h.network.push(old);
  const oldMonitor = h.tasks.ensureMangaTaskMonitor();
  h.switchSource(); h.library(); h.network.push(fresh); const freshMonitor = h.tasks.ensureMangaTaskMonitor();
  old.reject(new Error("Old monitor failed")); await flush();
  assert.equal(h.tasks.state().monitor, freshMonitor);
  assert.equal(h.state().error, "");
  fresh.resolve({ jobs: [] }); await flush(); h.els.viewContent.replaceChildren();
  await h.tick(12000); await h.tick(6000); await h.tick(2500); await oldMonitor;
});

for (const destination of ["music", "other-comic", "same-comic"]) {
  const navigate = h => {
    h.factory.deactivate();
    if (destination === "music") {
      const current = h.document.createElement("main"); current.textContent = "Current music page";
      h.els.viewContent.replaceChildren(current);
    } else h.tasks.renderMangaComic({ ...comic("fresh-detail"), id: destination });
  };
  test(`delete confirmation after navigating to ${destination} cannot issue DELETE`, async input => {
    const h = harness(input), pending = deferred(); h.render("deleting"); h.confirmations.push(pending);
    h.network.push({ ok: true }); const remove = h.tasks.deleteMangaComic(comic("deleting"));
    await flush(); navigate(h);
    const text = h.els.viewContent.textContent;
    pending.resolve(true); await remove;
    assert.equal(h.calls.fetch.length, 0, "An old panel's confirmation must not start deletion on the replacement page");
    assert.equal(h.calls.backs, 0); assert.equal(h.els.viewContent.textContent, text);
  });
  for (const reject of [false, true]) test(`accepted delete ${reject ? "failure" : "success"} after navigating to ${destination} leaves the current page alone`, async input => {
    const h = harness(input), pending = deferred(); h.render("deleting");
    const oldPanel = h.els.viewContent.querySelector(".manga-detail-summary");
    h.network.push(pending); const remove = h.tasks.deleteMangaComic(comic("deleting")); await flush();
    assert.equal(h.calls.fetch.length, 1); assert.equal(h.calls.fetch[0].options.method, "DELETE");
    assert.equal(h.calls.fetch[0].options.signal, undefined, "Leaving a view must not abort an accepted deletion");
    navigate(h);
    const text = h.els.viewContent.textContent;
    if (reject) pending.reject(new Error("Synthetic old delete failed")); else pending.resolve({ ok: true });
    await remove;
    assert.equal(h.calls.backs, 0, "A retired deletion must not consume the current page's Back action");
    assert.equal(h.els.viewContent.textContent, text);
    assert(!oldPanel.textContent.includes("Synthetic old delete failed"));
    assert.equal(h.calls.fetch.length, 1, "No cancellation or duplicate deletion request is sent");
  });
}
for (const outcome of ["cancel", "success", "failure"]) test(`current-panel delete ${outcome} retains its normal result`, async input => {
  const h = harness(input); h.render("current");
  const panel = h.els.viewContent.querySelector(".manga-detail-summary"), button = panel.querySelector("[data-manga-delete]");
  if (outcome === "cancel") h.confirmations.push(false);
  else h.network.push(outcome === "failure" ? new Error("Synthetic current delete failed") : { ok: true });
  await h.tasks.deleteMangaComic(comic("current"));
  assert.equal(h.calls.fetch.length, outcome === "cancel" ? 0 : 1);
  assert.equal(h.calls.backs, outcome === "success" ? 1 : 0);
  if (outcome === "failure") {
    assert.equal(button.disabled, false);
    assert(panel.textContent.includes("Synthetic current delete failed"));
  }
});
test("missing or mismatched current manga panels cannot start deletion", async input => {
  for (const mounted of [false, true]) {
    const h = harness(input);
    if (mounted) h.tasks.renderMangaComic({ ...comic("other"), id: "other-comic" });
    h.network.push({ ok: true }); await h.tasks.deleteMangaComic(comic("wrong-target"));
    assert.equal(h.calls.fetch.length, 0, "Deletion must belong to the actual mounted comic");
    assert.equal(h.calls.backs, 0);
  }
});

// These additions exercise the current factory's real user/sync paths. The
// original 41 scenarios and their 32 frozen ownership controls stay unchanged.
const libraryPanel = h => h.els.viewContent.querySelector(".manga-library-actions");
const addToggle = h => libraryPanel(h).querySelector("[data-manga-add-toggle]");
const manager = h => h.els.viewContent.querySelector("[data-manga-task-manager]");
const managerAction = (h, action, jobId = "") => {
  const parent = jobId ? manager(h).querySelector(`[data-manga-task-id="${jobId}"]`) : manager(h);
  return parent?.querySelector(`[data-manga-task-action="${action}"]`);
};
const panelJobs = () => [
  { ...running("采集中"), id: "panel-running", comicId: "running-comic", comicAvailable: true },
  { ...running("失败记录"), id: "panel-failed", comicId: "failed-comic", comicAvailable: true, status: "failed" },
  { ...complete("已完成"), id: "panel-complete", comicId: "complete-comic", comicAvailable: true }
];
async function setupManager(input) {
  const h = harness(input); h.library(); h.network.push({ jobs: panelJobs() });
  await h.tasks.refreshMangaTaskJobs();
  assert.equal(manager(h).hidden, false);
  return h;
}
async function openHistory(h) {
  h.network.push({ jobs: panelJobs() });
  h.els.viewContent.querySelector(".manga-task-history-toggle").click();
  await flush();
  assert(managerAction(h, "clear"), "Real history toggle exposes finished-record actions");
}

for (const olderRead of ["monitor", "history", "reconnect"]) test(`a late ${olderRead} failure cannot replace a newer manga task list`, async input => {
  const h = await setupManager(input), older = deferred();
  const toggle = () => h.els.viewContent.querySelector(".manga-task-history-toggle").click();
  let monitor;
  if (olderRead === "monitor") {
    h.network.push(older);
    monitor = h.tasks.ensureMangaTaskMonitor();
    await openHistory(h);
  } else {
    if (olderRead === "reconnect") {
      h.network.push(new Error("Initial synthetic connection failure"));
      toggle(); await flush();
    }
    h.network.push(older);
    if (olderRead === "history") toggle();
    else managerAction(h, "connect").click();
    await flush();
    h.network.push({ jobs: panelJobs() });
    monitor = h.tasks.ensureMangaTaskMonitor();
    await flush();
  }
  const connectedPanel = manager(h);
  assert.equal(h.state().error, "", "The newer request must leave the current task list connected");
  older.reject(new Error("Obsolete synthetic status read failure"));
  await flush();
  assert.equal(h.state().error, "", "An older status failure must not mark a recently updated list disconnected");
  assert.equal(manager(h), connectedPanel, "An ignored failure must not replace the current task panel");
  assert(!managerAction(h, "connect"));
  h.els.viewContent.replaceChildren();
  await h.tick(1400); await monitor;
});

test("unconfirmed retry remains available until a successor is known", async input => {
  const h = harness(input); h.library();
  const failed = { ...panelJobs()[1], id: "manga-update-1767312000000-9", startedAt: "2026-01-02T00:00:00Z" };
  const next = { ...failed, id: "manga-update-1767312000000-10", title: "替换任务失败" };
  h.network.push({ jobs: [failed] });
  await h.tasks.refreshMangaTaskJobs();
  assert(managerAction(h, "retry", failed.id), "a failed job without a receipt can still recover");
  h.network.push({ started: false, job: next }, { jobs: [next, { ...failed, retryJobId: next.id }] });
  await h.tasks.retryMangaTask(failed); await flush();
  assert(!managerAction(h, "retry", failed.id));
  assert(managerAction(h, "retry", next.id), "the replacement failure remains independently retryable");
  await h.tasks.retryMangaTask(failed);
  assert.equal(h.calls.fetch.filter(call => call.options.method === "POST").length, 1, "an old control cannot resend confirmed retries");
  h.tasks.seed({ ...failed, retryJobId: next.id });
  assert.equal(h.state().updates.find(([id]) => id === failed.comicId)[1].id, next.id, "the newer sequence wins even if both timestamps match");
  h.els.viewContent.replaceChildren();
});

test("replaced, detached, source and account retired add toggles cannot open the current panel", async input => {
  for (const change of ["replaced", "detached", "source", "account"]) {
    const h = harness(input); h.library(); const old = addToggle(h), oldPanel = libraryPanel(h);
    if (change === "replaced") h.library();
    else if (change === "detached") oldPanel.remove();
    else if (change === "source") h.switchSource();
    else h.switchAccount();
    old.click();
    if (change === "detached") h.library();
    assert.equal(libraryPanel(h).querySelector("form"), null, `${change}: old controls cannot open new state`);
    assert.equal(h.calls.fetch.length, 0);
  }
});

test("accepted add remains a single background write", async input => {
  const h = harness(input); h.library(); addToggle(h).click();
  const pending = deferred(); h.network.push(pending);
  const add = h.tasks.startMangaAdd("https://synthetic.invalid/book"); await flush();
  pending.resolve({ job: { ...running("采集中", "add"), comicAvailable: false } }); await add;
  assert.equal(h.calls.fetch.length, 1); assert.equal(h.calls.fetch[0].options.method, "POST");
  assert.equal(h.calls.fetch[0].options.signal, undefined, "Accepted add remains a background write");
  assert.equal(libraryPanel(h).querySelector("input").readOnly, true);
  assert.equal(libraryPanel(h).querySelector("input").disabled, false);
  assert.equal(libraryPanel(h).querySelector("form").querySelector("button").disabled, true);
});

test("history cleanup disables clear until its accepted deletion finishes", async input => {
  const h = await setupManager(input); await openHistory(h);
  const pending = deferred(); h.network.push(pending, { jobs: [panelJobs()[0]] });
  const clearing = h.tasks.clearFinishedMangaTaskHistory(); await flush();
  assert.equal(h.state().clearing, true); assert.equal(managerAction(h, "clear").disabled, true);
  const request = h.calls.fetch.find(call => call.options.method === "DELETE"); assert(request);
  assert.equal(request.options.signal, undefined);
  pending.resolve({ ok: true }); await clearing; assert.equal(h.state().clearing, false);
});

const recoveryTests = [];
const recoveryTest = (name, run) => recoveryTests.push({ name, run });
function addControls(h) {
  const panel = libraryPanel(h), form = panel?.querySelector("form");
  return { panel, form, field: form?.querySelector("input"), submit: form?.querySelector("button") };
}
function editAdd(field, value) {
  field.value = value;
  field.dispatchEvent({ type: "input", target: field, bubbles: true });
}
function submitAdd(h) {
  const form = addControls(h).form;
  assert(form, "The actual mounted form is submitted");
  const event = { type: "submit", target: form, bubbles: true, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; } };
  form.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}
function assertAddError(controls, expected) {
  const error = controls.panel.querySelector(".manga-operation-error");
  assert.notEqual(controls.field.getAttribute("aria-invalid"), "true", "A server failure does not prove the URL invalid");
  assert(error.textContent.includes(expected));
}

recoveryTest("actual submit blocks duplicate pending writes", async input => {
  const h = harness(input); h.library(); addToggle(h).click();
  const before = addControls(h), pending = deferred();
  editAdd(before.field, "https://synthetic.invalid/readonly-book");
  h.network.push(pending); submitAdd(h);
  assert.equal(before.field.readOnly, true); assert.equal(before.field.disabled, false); assert.equal(before.submit.disabled, true);
  assert.equal(before.field.value, "https://synthetic.invalid/readonly-book");
  submitAdd(h); await flush(); assert.equal(h.calls.fetch.length, 1, "A pending form cannot POST twice");
  assert.equal(h.calls.fetch[0].options.signal, undefined);
  pending.resolve({ job: { ...running("collecting", "add"), comicAvailable: false } }); await flush();
  assert.equal(before.field.readOnly, true); assert.equal(before.submit.disabled, true);
});

recoveryTest("server failure keeps the URL retryable until editing", async input => {
  const h = harness(input); h.library(); addToggle(h).click(); const before = addControls(h);
  editAdd(before.field, "https://synthetic.invalid/failed-book");
  for (const message of ["Synthetic HTTP 503", "Synthetic retry 503"]) {
    const pending = deferred(); h.network.push(pending); submitAdd(h);
    pending.reject(new Error(message)); await flush();
    assert.equal(before.field.readOnly, false); assert.equal(before.field.disabled, false); assert.equal(before.submit.disabled, false);
    assert.equal(before.field.value, "https://synthetic.invalid/failed-book");
    assertAddError(before, message);
  }
  editAdd(before.field, "https://synthetic.invalid/corrected-book");
  assert.equal(before.panel.querySelector(".manga-operation-error"), null);
  assert.notEqual(before.field.getAttribute("aria-invalid"), "true");
  assert.equal(h.calls.fetch.length, 2); assert.equal(h.calls.writes.length, 0);
});

recoveryTest("old source and account submit responses cannot publish errors into a fresh form", async input => {
  for (const owner of ["source", "account"]) for (const failed of [false, true]) {
    const h = harness(input); h.library(); addToggle(h).click(); const old = addControls(h), pending = deferred();
    editAdd(old.field, "https://synthetic.invalid/old-owner"); h.network.push(pending); submitAdd(h);
    if (owner === "source") h.switchSource(); else h.switchAccount();
    h.library(); addToggle(h).click(); const fresh = addControls(h);
    editAdd(fresh.field, "https://synthetic.invalid/fresh-draft");
    if (failed) pending.reject(new Error("Synthetic retired error"));
    else pending.resolve({ job: { ...running("retired", "add"), comicAvailable: false } });
    await flush();
    assert.equal(fresh.field.value, "https://synthetic.invalid/fresh-draft");
    assert.equal(fresh.field.readOnly, false); assert.equal(fresh.submit.disabled, false);
    assert.equal(fresh.panel.querySelector(".manga-operation-error"), null);
    assert.equal(h.calls.fetch.length, 1); assert.equal(h.calls.fetch[0].options.signal, undefined);
  }
});

recoveryTest("accepted submit callbacks after leaving the form cannot affect another route", async input => {
  for (const failed of [false, true]) {
    const h = harness(input); h.library(); addToggle(h).click(); const old = addControls(h), pending = deferred();
    editAdd(old.field, "https://synthetic.invalid/old-route"); h.network.push(pending); submitAdd(h);
    h.render("Another manga page");
    if (failed) pending.reject(new Error("Synthetic retired route error"));
    else pending.resolve({ job: { ...running("accepted", "add"), comicAvailable: false } });
    await flush();
    assert(!h.els.viewContent.textContent.includes("Synthetic retired route error"));
    assert.equal(h.calls.fetch.length, 1); assert.equal(h.calls.fetch[0].options.signal, undefined);
  }
});

recoveryTest("background add poll failure releases the submit lock", async input => {
  const h = harness(input); h.library(); addToggle(h).click(); const before = addControls(h);
  editAdd(before.field, "https://synthetic.invalid/poll-book");
  h.network.push({ job: { ...running("polling", "add"), comicAvailable: false } }); submitAdd(h); await flush();
  const poll = h.tasks.watchMangaAdd("same-job");
  h.network.push(Object.assign(new Error("Synthetic poll permission denied"), { status: 403 })); await h.tick(); await poll;
  assertAddError(before, "Synthetic poll permission denied");
  assert.equal(before.field.readOnly, false); assert.equal(before.submit.disabled, false);
  assert.equal(h.calls.fetch.length, 2);
});

recoveryTest("local completion closes the add form", async input => {
  const h = harness(input); h.library(); addToggle(h).click(); const before = addControls(h);
  editAdd(before.field, "https://synthetic.invalid/completed-book");
  h.network.push({ job: { ...running("finishing", "add"), comicAvailable: false } }); submitAdd(h); await flush();
  const poll = h.tasks.watchMangaAdd("same-job");
  h.network.push({ job: { ...complete("finished"), kind: "add", comicAvailable: false } }); await h.tick(); await poll;
  assert.equal(addControls(h).form, null);
  assert.equal(h.calls.fetch.length, 2);
});

recoveryTest("retired forms cannot start another write after replacement or owner change", async input => {
  for (const change of ["replacement", "source", "account"]) {
    const h = harness(input); h.library(); addToggle(h).click(); const old = addControls(h);
    editAdd(old.field, "https://synthetic.invalid/retired-form");
    if (change === "source") h.switchSource(); else if (change === "account") h.switchAccount();
    h.library(); if (!addControls(h).form) addToggle(h).click();
    old.form.dispatchEvent({ type: "submit", target: old.form, bubbles: true, preventDefault() {} }); await flush();
    assert.equal(h.calls.fetch.length, 0, `${change}: detached form cannot submit under the current route`);
  }
});

for (const { name, run } of tests) { await run(source); console.log(`manga-task-requests: ${name}: ok`); }
console.log(`android-manga-task-requests: ${tests.length} scenarios: ok`);
for (const { name, run } of recoveryTests) { await run(source); console.log(`manga-add-recovery: ${name}: ok`); }
console.log(`android-manga-add-recovery: ${recoveryTests.length} scenarios: ok`);
