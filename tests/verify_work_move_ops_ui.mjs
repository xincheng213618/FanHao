import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import {
  createWorkMoveCleanupRetryGuard,
  fetchWorkMoveJobWithBackoff,
  isTransientWorkMovePollError,
  workMoveCleanupRetryRequired,
  workMovePollRetryDelay
} from "../public/modules/fanhao/work-move-polling.js";
import {
  createWorkMoveOpsController,
  fallbackCopyText,
  moveJobCanRetry,
  moveJobStatusLabel,
  workMoveOpsPanelIsVisible
} from "../public/modules/system/work-move-ops-panel.js";
import { createCompletedWorkMoveReloader } from "../public/modules/fanhao/work-move-completion.js";
import {
  existingVrPersonPath,
  isVrWorkForMove,
  planWorkMoveTarget,
  workMoveSourceRoot
} from "../public/modules/fanhao/work-move-target.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const vrWork = {
  id: "7447",
  title: "URVRSP-342 【VR】fixture",
  relativePath: "V:/AV/弥生みづき/URVRSP-342 【VR】fixture"
};
const regularPerson = {
  id: "198",
  name: "宮西ひかる",
  relativePath: "O:/[珍藏]/宮西ひかる",
  sourcePaths: ["O:/[珍藏]/宮西ひかる", "V:/[A1]/宮西ひかる"],
  actorProfile: { displayName: "宮西ひかる", aliases: [] }
};
const moveRoots = ["G:\\", "V:\\[A1]\\", "V:\\AV\\"];
assert.equal(isVrWorkForMove(vrWork), true);
assert.equal(isVrWorkForMove({ title: "ordinary", relativePath: "G:/Person/Work" }), false);
assert.equal(workMoveSourceRoot(vrWork, moveRoots), "V:\\AV\\", "the longest matching source root must be preserved");
assert.equal(existingVrPersonPath(regularPerson), "V:/[A1]/宮西ひかる");
const reusedVrTarget = planWorkMoveTarget({ work: vrWork, selectedPerson: regularPerson, people: [regularPerson], roots: moveRoots, defaultRoot: "G:\\" });
assert.equal(reusedVrTarget.mode, "existing");
assert.equal(reusedVrTarget.personId, "198", "VR migration must retain the existing person identity");
assert.equal(reusedVrTarget.targetDirectory, "V:/[A1]/宮西ひかる", "an existing VR directory must be reused across roots");
assert.equal(reusedVrTarget.person.name, "宮西ひかる");
const noVrDirectoryTarget = planWorkMoveTarget({
  work: vrWork,
  selectedPerson: { ...regularPerson, sourcePaths: [regularPerson.relativePath] },
  roots: moveRoots
});
assert.match(noVrDirectoryTarget.unavailableReason, /没有已存在的 VR 目录/, "the picker must not invent a VR directory");
const ordinaryTarget = planWorkMoveTarget({ work: { title: "ordinary", relativePath: "G:/Old/Work" }, selectedPerson: regularPerson, people: [regularPerson], roots: moveRoots });
assert.equal(ordinaryTarget.mode, "existing");
assert.equal(ordinaryTarget.personId, "198", "non-VR work must keep the selected person unchanged");

assert.equal(isTransientWorkMovePollError({ statusCode: 408 }), true);
assert.equal(isTransientWorkMovePollError({ status: 429 }), true);
assert.equal(isTransientWorkMovePollError({ statusCode: 503 }), true);
assert.equal(isTransientWorkMovePollError({ statusCode: 500 }), false);
assert.equal(isTransientWorkMovePollError(new TypeError("network failed")), true);
assert.deepEqual([0, 1, 2, 3, 8].map(workMovePollRetryDelay), [500, 1000, 2000, 2000, 2000]);

const attempts = [];
const waits = [];
const payload = await fetchWorkMoveJobWithBackoff({
  api: async () => {
    attempts.push(Date.now());
    if (attempts.length === 1) throw Object.assign(new Error("timeout"), { statusCode: 408 });
    if (attempts.length === 2) throw Object.assign(new Error("busy"), { statusCode: 503 });
    return { job: { id: "fixture", status: "running" } };
  },
  jobId: "fixture",
  signal: new AbortController().signal,
  wait: async (ms) => waits.push(ms)
});
assert.equal(payload.job.id, "fixture");
assert.deepEqual(waits, [500, 1000], "transient polling must use bounded backoff");

let finiteAttempts = 0;
await assert.rejects(
  fetchWorkMoveJobWithBackoff({
    api: async () => {
      finiteAttempts += 1;
      throw Object.assign(new Error("busy"), { statusCode: 503 });
    },
    jobId: "finite",
    maxRetries: 2,
    signal: new AbortController().signal,
    wait: async () => {}
  }),
  /busy/
);
assert.equal(finiteAttempts, 3, "polling must stop after the configured retry budget");

assert.equal(workMoveCleanupRetryRequired({ status: "cleanup_pending", retryRequired: true }), true);
assert.equal(workMoveCleanupRetryRequired({ status: "cleanup_pending", errorCode: "WORK_MOVE_CLEANUP_PENDING" }), true, "older sanitized servers may signal cleanup failure through their safe error code");
assert.equal(workMoveCleanupRetryRequired({ status: "cleanup_pending", retryRequired: false, errorCode: "" }), false, "normal cleanup_pending work must continue polling");
assert.equal(workMoveCleanupRetryRequired({ status: "cleanup_pending", retryRequired: "false", errorCode: "" }), false, "only the boolean retryRequired contract may trigger recovery");
assert.equal(workMoveCleanupRetryRequired({ status: "running", retryRequired: true }), false);
for (const entry of ["new move", "restored move", "resumed move"]) {
  let retryCalls = 0;
  const retryCleanupIfRequired = createWorkMoveCleanupRetryGuard(async (jobId) => {
    retryCalls += 1;
    assert.equal(jobId, `${entry}-job`);
    return { id: jobId, status: "cleanup_pending", retryRequired: false, errorCode: "" };
  });
  const recovered = await retryCleanupIfRequired({ id: `${entry}-job`, status: "cleanup_pending", retryRequired: true, error: "安全清理提示" });
  assert.equal(recovered.retryRequired, false);
  assert.equal(await retryCleanupIfRequired(recovered), recovered, `${entry} must keep polling normal cleanup without another retry`);
  await assert.rejects(
    retryCleanupIfRequired({ id: `${entry}-job`, status: "cleanup_pending", retryRequired: true, error: "安全清理提示" }),
    /目标目录和数据库已提交/
  );
  assert.equal(retryCalls, 1, `${entry} must request cleanup retry at most once`);
}

assert.equal(moveJobCanRetry({ status: "failed", recoverable: true }), true);
assert.equal(moveJobCanRetry({ status: "rolled_back", recoverable: true }), true);
assert.equal(moveJobCanRetry({ status: "cleanup_pending", recoverable: true, retryRequired: true }), true);
assert.equal(moveJobCanRetry({ status: "cleanup_pending", recoverable: true, retryRequired: false, errorCode: "" }), false);
assert.equal(moveJobCanRetry({ status: "blocked", recoverable: true }), false);
assert.equal(moveJobCanRetry({ status: "running", recoverable: true }), false);
assert.equal(moveJobStatusLabel("blocked"), "需人工处理");

const view = { classList: { contains: (name) => name === "active" } };
const visibleRoot = { closest: () => view };
assert.equal(workMoveOpsPanelIsVisible(visibleRoot, { visibilityState: "visible" }), true);
assert.equal(workMoveOpsPanelIsVisible(visibleRoot, { visibilityState: "hidden" }), false);
view.classList.contains = () => false;
assert.equal(workMoveOpsPanelIsVisible(visibleRoot, { visibilityState: "visible" }), false, "background admin views must not auto-poll migration jobs");

let selected = false;
let removed = false;
let appended = null;
let focusRestored = 0;
const copyDocument = {
  activeElement: { focus: () => { focusRestored += 1; } },
  body: { append: (node) => { appended = node; } },
  createElement: () => ({
    hidden: false,
    style: {},
    setAttribute() {},
    focus() {},
    select() { selected = true; },
    remove() { removed = true; }
  }),
  execCommand: (command) => command === "copy" && selected
};
assert.equal(fallbackCopyText("move_fixture", copyDocument), true);
assert.equal(appended.hidden, false, "fallback copy textarea must remain selectable instead of using hidden=true");
assert.equal(appended.style.left, "-10000px");
assert.equal(removed, true);
assert.equal(focusRestored, 1, "fallback copy must restore the previously focused control");

removed = false;
focusRestored = 0;
copyDocument.execCommand = () => { throw new Error("copy denied"); };
assert.throws(() => fallbackCopyText("move_fixture", copyDocument), /copy denied/);
assert.equal(removed, true, "fallback textarea must be removed when execCommand throws");
assert.equal(focusRestored, 1, "focus must also be restored when fallback copying fails");

const statusElement = { value: "failed", addEventListener() {} };
const workIdElement = { value: "", addEventListener() {} };
const deferred = [];
let inFlight = 0;
let maxInFlight = 0;
const controller = createWorkMoveOpsController({
  api: (requestPath) => new Promise((resolve) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    deferred.push({
      requestPath,
      resolve(payload) {
        inFlight -= 1;
        resolve(payload);
      }
    });
  }),
  formatBytes: String,
  formatDateTime: String,
  root: {
    querySelector(selector) {
      if (selector === "[data-work-move-status]") return statusElement;
      if (selector === "[data-work-move-work-id]") return workIdElement;
      return null;
    }
  }
});
const slowLoad = controller.load({ quiet: true });
assert.equal(controller.state.loading, true);
deferred[0].resolve({ jobs: [{ id: "slow", status: "failed" }], summary: { failed: 1 } });
await slowLoad;
assert.deepEqual(controller.state.jobs.map((job) => job.id), ["slow"], "a slow response must render when it completes");

const olderLoad = controller.load({ quiet: true });
statusElement.value = "blocked";
const newerLoad = controller.load({ quiet: true });
assert.match(deferred[1].requestPath, /status=failed/);
assert.equal(deferred.length, 2, "a newer load must queue instead of overlapping the active request");
deferred[1].resolve({ jobs: [{ id: "older", status: "failed" }], summary: { failed: 1 } });
await new Promise((resolve) => setImmediate(resolve));
assert.equal(deferred.length, 3, "the latest queued generation must start after the active request completes");
assert.match(deferred[2].requestPath, /status=blocked/);
deferred[2].resolve({ jobs: [{ id: "newer", status: "blocked" }], summary: { blocked: 1 } });
await Promise.all([olderLoad, newerLoad]);
assert.deepEqual(controller.state.jobs.map((job) => job.id), ["newer"], "an older GET must not overwrite a newer filter generation");
assert.equal(maxInFlight, 1, "ops loads must remain single-flight");
assert.equal(controller.state.loading, false);

const playerDom = { title: "旧作品", files: ["old-video"], actions: "old-actions" };
let fixtureWork = { id: "fixture-work", title: "旧作品", videos: [{ id: "old-video" }] };
const completionRequests = [];
const completionFailures = [];
const completionReloader = createCompletedWorkMoveReloader({
  api: async (requestPath) => {
    completionRequests.push(requestPath);
    return { work: { id: "fixture-work", title: "迁移后作品", videos: [{ id: "new-video" }] } };
  },
  getCurrentWork: () => fixtureWork,
  applyWork(work) {
    fixtureWork = work;
    playerDom.title = work.title;
    playerDom.files = work.videos.map((video) => video.id);
    playerDom.actions = "refreshed-actions";
  },
  showReloadFailure: (error) => completionFailures.push(error.message)
});
const sanitizedCompletedJob = { id: "completed-fixture", workId: "fixture-work", status: "completed" };
assert.equal("result" in sanitizedCompletedJob, false, "fixture must use the public sanitized completed-job payload");
assert.equal(await completionReloader.reload(sanitizedCompletedJob), true);
assert.deepEqual(completionRequests, ["/api/works/fixture-work"], "completed moves must reload the work through the safe detail API exactly once");
assert.deepEqual(playerDom, { title: "迁移后作品", files: ["new-video"], actions: "refreshed-actions" }, "safe reload must update the player DOM fixture");
assert.deepEqual(completionFailures, []);

let resolveStaleNavigation;
fixtureWork = { id: "fixture-work", title: "迁移前", videos: [{ id: "before-video" }] };
playerDom.title = "迁移前";
playerDom.files = ["before-video"];
playerDom.actions = "before-actions";
const staleNavigationReloader = createCompletedWorkMoveReloader({
  api: () => new Promise((resolve) => { resolveStaleNavigation = resolve; }),
  getCurrentWork: () => fixtureWork,
  applyWork(work) {
    fixtureWork = work;
    playerDom.title = work.title;
  },
  showReloadFailure: (error) => completionFailures.push(error.message)
});
const staleNavigation = staleNavigationReloader.reload(sanitizedCompletedJob);
fixtureWork = { id: "other-work", title: "已导航作品", videos: [] };
resolveStaleNavigation({ work: { id: "fixture-work", title: "不应覆盖", videos: [] } });
assert.equal(await staleNavigation, false, "a completed move reload must not apply after navigation to another work");
assert.equal(playerDom.title, "迁移前", "stale navigation must leave the visible player DOM untouched");

fixtureWork = { id: "fixture-work", title: "当前作品", videos: [] };
playerDom.title = "当前作品";
const jobResolvers = [];
const currentJobReloader = createCompletedWorkMoveReloader({
  api: () => new Promise((resolve) => jobResolvers.push(resolve)),
  getCurrentWork: () => fixtureWork,
  applyWork(work) { playerDom.title = work.title; },
  showReloadFailure: (error) => completionFailures.push(error.message)
});
const olderJobReload = currentJobReloader.reload({ ...sanitizedCompletedJob, id: "older-job" });
const newerJobReload = currentJobReloader.reload({ ...sanitizedCompletedJob, id: "newer-job" });
jobResolvers[0]({ work: { id: "fixture-work", title: "旧任务结果", videos: [] } });
assert.equal(await olderJobReload, false, "an older completed job must not apply after a newer job becomes current");
assert.equal(playerDom.title, "当前作品", "an older completed job must not overwrite the player DOM fixture");
jobResolvers[1]({ work: { id: "fixture-work", title: "最新任务结果", videos: [] } });
assert.equal(await newerJobReload, true);
assert.equal(playerDom.title, "最新任务结果", "the current completed job must still update the player DOM fixture");

const stableWork = { id: "fixture-work", title: "稳定作品", videos: [{ id: "stable-video" }] };
fixtureWork = stableWork;
playerDom.title = "稳定作品";
playerDom.files = ["stable-video"];
playerDom.actions = "stable-actions";
const failedReload = createCompletedWorkMoveReloader({
  api: async () => { throw new Error("fixture work detail unavailable"); },
  getCurrentWork: () => fixtureWork,
  applyWork() { throw new Error("failed reload must not apply work"); },
  showReloadFailure: () => completionFailures.push("迁移已完成，但刷新作品资料失败。请手动刷新页面后重试。")
});
assert.equal(await failedReload.reload(sanitizedCompletedJob), false);
assert.equal(fixtureWork, stableWork, "a failed safe reload must retain the current work");
assert.deepEqual(playerDom, { title: "稳定作品", files: ["stable-video"], actions: "stable-actions" }, "a failed safe reload must not damage the player DOM fixture");
assert.deepEqual(completionFailures, ["迁移已完成，但刷新作品资料失败。请手动刷新页面后重试。"], "a failed reload must surface one manual-refresh failure without retry polling");

const originalDocument = globalThis.document;
const focusDocument = { activeElement: null };
function fakeNode(tag) {
  const node = {
    tag,
    children: [],
    dataset: {},
    listeners: {},
    classList: { toggle() {} },
    append(...children) {
      for (const child of children) {
        child.parentNode = this;
        this.children.push(child);
      }
    },
    addEventListener(type, listener) { this.listeners[type] = listener; },
    setAttribute() {},
    focus(options) {
      this.focusOptions = options;
      focusDocument.activeElement = this;
    }
  };
  node.contains = (target) => target === node || node.children.some((child) => child.contains?.(target));
  node.querySelectorAll = (selector) => {
    const all = node.children.flatMap((child) => [child, ...child.querySelectorAll?.(selector) || []]);
    return selector === "[data-work-move-job-id]"
      ? all.filter((child) => child.dataset?.workMoveJobId)
      : [];
  };
  Object.defineProperty(node, "innerHTML", {
    set() { node.children = []; }
  });
  return node;
}
focusDocument.createElement = fakeNode;
const focusList = fakeNode("list");
const focusDetail = fakeNode("detail");
globalThis.document = focusDocument;
try {
  const focusController = createWorkMoveOpsController({
    api: async () => ({ jobs: [], summary: {} }),
    formatBytes: String,
    formatDateTime: String,
    root: {
      querySelector(selector) {
        if (selector === "[data-work-move-list]") return focusList;
        if (selector === "[data-work-move-detail]") return focusDetail;
        return null;
      }
    }
  });
  focusController.state.jobs = [{ id: "focus-job", workId: "1", status: "failed", phase: "copying", recoverable: true }];
  focusController.state.selectedId = "focus-job";
  focusController.render();
  const previousCard = focusList.children[0];
  previousCard.focus();
  focusController.render();
  assert.notEqual(focusDocument.activeElement, previousCard, "poll rendering must replace the old card in this fixture");
  assert.equal(focusDocument.activeElement?.dataset?.workMoveJobId, "focus-job");
  assert.deepEqual(focusDocument.activeElement?.focusOptions, { preventScroll: true }, "selection focus must be restored without scrolling");

  const previousRetry = focusDetail.querySelectorAll("[data-work-move-job-id]")
    .find((node) => node.dataset.workMoveAction === "retry");
  previousRetry.focus();
  focusController.render();
  assert.notEqual(focusDocument.activeElement, previousRetry, "poll rendering must replace the old action control in this fixture");
  assert.equal(focusDocument.activeElement?.dataset?.workMoveAction, "retry", "retry focus must survive a DOM rebuild for the same job");
  assert.equal(focusDocument.activeElement?.dataset?.workMoveJobId, "focus-job");
  assert.deepEqual(focusDocument.activeElement?.focusOptions, { preventScroll: true });

  const disappearedRetry = focusDocument.activeElement;
  focusController.state.jobs[0].status = "blocked";
  focusController.render();
  assert.notEqual(focusDocument.activeElement, disappearedRetry);
  assert.equal(focusDocument.activeElement?.dataset?.workMoveAction, "card", "a disappeared action must fall back to its job card");
  assert.equal(focusDocument.activeElement?.dataset?.workMoveJobId, "focus-job");

  const outsideFocus = fakeNode("outside");
  outsideFocus.focus();
  focusController.render();
  assert.equal(focusDocument.activeElement, outsideFocus, "rendering must not steal focus from controls outside the ops panel");

  const cleanupList = fakeNode("list");
  const cleanupDetail = fakeNode("detail");
  const cleanupNotice = fakeNode("notice");
  const cleanupRequests = [];
  const cleanupController = createWorkMoveOpsController({
    api: async (requestPath, options = {}) => {
      cleanupRequests.push({ requestPath, method: options.method || "GET" });
      if (options.method === "POST") return { job: { id: "cleanup-retry-job", workId: "1", status: "cleanup_pending", attempts: 2, retryRequired: false } };
      return { jobs: [], summary: {} };
    },
    formatBytes: String,
    formatDateTime: String,
    root: {
      querySelector(selector) {
        if (selector === "[data-work-move-list]") return cleanupList;
        if (selector === "[data-work-move-detail]") return cleanupDetail;
        if (selector === "[data-work-move-notice]") return cleanupNotice;
        return null;
      }
    }
  });
  cleanupController.state.jobs = [{
    id: "cleanup-retry-job",
    workId: "1",
    status: "cleanup_pending",
    phase: "cleanup",
    recoverable: true,
    retryRequired: true,
    errorCode: "WORK_MOVE_CLEANUP_PENDING"
  }];
  cleanupController.state.selectedId = "cleanup-retry-job";
  cleanupController.render();
  const cleanupRetry = cleanupDetail.querySelectorAll("[data-work-move-job-id]")
    .find((node) => node.dataset.workMoveAction === "retry");
  assert.ok(cleanupRetry, "retryRequired cleanup_pending jobs must expose the controlled ops retry action");
  cleanupRetry.listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    cleanupRequests.filter((request) => request.method === "POST"),
    [{ requestPath: "/api/work-move-jobs/cleanup-retry-job/retry", method: "POST" }],
    "the ops retry control must submit exactly one server-arbitrated retry"
  );
} finally {
  if (originalDocument === undefined) delete globalThis.document;
  else globalThis.document = originalDocument;
}

const adminHtml = read("public/admin.html");
const adminSource = read("public/admin.js");
const panelSource = read("public/modules/system/work-move-ops-panel.js");
const playerSource = read("public/js/player-page.js");
const restoreMoveSource = playerSource.slice(playerSource.indexOf("async function restoreMoveJobEntry()"), playerSource.indexOf("async function resumePendingMoveJob()"));
const resumeMoveSource = playerSource.slice(playerSource.indexOf("async function resumePendingMoveJob()"), playerSource.indexOf("async function retryWorkMoveJob("));
assert.match(adminHtml, /id="adminWorkMoveOps"/);
assert.match(adminHtml, /data-work-move-status/);
assert.match(adminHtml, /data-work-move-work-id/);
assert.match(adminHtml, /data-work-move-detail/);
assert.match(adminHtml, /role="status" aria-live="polite" data-work-move-notice/);
assert.match(adminSource, /createWorkMoveOpsController/);
assert.match(adminSource, /function workMoveOpsController\(\)/);
assert.match(adminSource, /await workMoveOpsController\(\)/);
assert.doesNotMatch(adminSource, /^import .*work-move-ops-panel/m);
assert.match(adminSource, /scheduleWorkMoveOpsPoll/);
assert.match(adminSource, /await controller\.load/);
assert.match(panelSource, /queuedLoad/);
assert.match(panelSource, /preventScroll: true/);
assert.match(panelSource, /WORK_MOVE|\/api\/work-move-jobs/);
assert.match(panelSource, /复制任务 ID/);
assert.match(panelSource, /人工处理/);
assert.match(panelSource, /aria-pressed/);
assert.doesNotMatch(panelSource, /setAttribute\("aria-hidden"/);
assert.match(playerSource, /fetchWorkMoveJobWithBackoff/);
assert.match(playerSource, /createWorkMoveCleanupRetryGuard/);
assert.match(playerSource, /const completedJob = await waitForWorkMoveJob\(data\.job\)/, "new moves must use the bounded cleanup recovery waiter");
assert.match(restoreMoveSource, /if \(workMoveCleanupRetryRequired\(job\)\) \{[\s\S]*?const completed = await waitForWorkMoveJob\(job\);[\s\S]*?迁移任务已恢复并完成/, "restored moves must use the bounded cleanup recovery waiter");
assert.match(resumeMoveSource, /const completed = await waitForWorkMoveJob\(job\)/, "resumed moves must use the bounded cleanup recovery waiter");
assert.match(playerSource, /createCompletedWorkMoveReloader/);
assert.match(playerSource, /await applyCompletedMoveJob\(completedJob\)/);
assert.match(playerSource, /if \(await applyCompletedMoveJob\(completed\)\) showNotice\("迁移任务已完成"\)/);
assert.match(playerSource, /showReloadFailure: \(\) => showMoveRecoveryNotice\("迁移已完成，但刷新作品资料失败。可重试刷新。"\)/);
assert.doesNotMatch(playerSource, /completedJob\.result|result\.work/);
assert.doesNotMatch(panelSource, /plan_json|request_json|result_json|oldDir|newDir/);

const retryChrome = [process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", chromium.executablePath()].find((candidate) => candidate && fs.existsSync(candidate));
assert.ok(retryChrome, "a Chromium executable is required for the work move ops browser fixture");
const panelMarkup = adminHtml.match(/<section class="admin-panel work-move-ops-panel"[\s\S]*?<\/section>/)?.[0];
assert.ok(panelMarkup);
const panelPage = `<!doctype html><main data-admin-view="tasks" class="active">${panelMarkup}</main>
  <script type="module">
    import { createWorkMoveOpsController } from "/panel.js";
    async function api(path, options) {
      const response = await fetch(path, options);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(payload.error), { statusCode: response.status, code: payload.code, job: payload.job });
      return payload;
    }
    window.movePanel = createWorkMoveOpsController({ api, formatBytes: String, formatDateTime: String,
      root: document.getElementById("adminWorkMoveOps") });
  </script>`;
const failed = { id: "fixture-retry", workId: "1", status: "failed", phase: "copying", recoverable: true, attempts: 1 };
const other = { ...failed, id: "fixture-other", workId: "2" };
const accepted = { ...failed, status: "queued", phase: "queued", attempts: 2 };
const failedAgain = { ...failed, attempts: 2 };
let retryState = failed, retryResult, postGate, exactUnavailable, checkAttempt, exactReads = 0, retryPosts = 0;
const retryServer = createServer(async (request, response) => {
  const url = new URL(request.url, "http://fixture");
  if (url.pathname === "/panel.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" }).end(panelSource);
    return;
  }
  if (url.pathname === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(panelPage);
    return;
  }
  let payload;
  if (url.pathname === `/api/work-move-jobs/${failed.id}/retry` && request.method === "POST") {
    retryPosts += 1;
    const gate = postGate;
    gate.expectedAttempts = url.searchParams.get("expectedAttempts");
    gate.arrived.resolve();
    await gate.release.promise;
    if (checkAttempt && gate.expectedAttempts !== null && Number(gate.expectedAttempts) !== retryState.attempts) {
      response.writeHead(409, { "Content-Type": "application/json" }).end(JSON.stringify({
        error: "迁移任务状态已变化，请刷新后重试", code: "WORK_MOVE_RETRY_CONFLICT", job: retryState
      }));
      return;
    }
    retryState = retryResult;
    response.writeHead(202, { "Content-Type": "application/json" }).end('{"incompleteReceipt":');
    return;
  }
  if (url.pathname === `/api/work-move-jobs/${failed.id}`) {
    exactReads += 1;
    if (exactUnavailable) {
      exactUnavailable = false;
      response.writeHead(503, { "Content-Type": "application/json" }).end('{"error":"fixture exact read unavailable"}');
      return;
    }
    payload = { job: retryState };
  } else if (url.pathname === "/api/work-move-jobs") {
    const statuses = url.searchParams.get("status")?.split(",") || [];
    payload = { jobs: [retryState, other].filter(({ status }) => !statuses.length || statuses.includes(status)), summary: {} };
  }
  if (payload) response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
  else response.writeHead(404).end();
});
let retryBrowser;
try {
  await new Promise((resolve) => retryServer.listen(0, "127.0.0.1", resolve));
  retryBrowser = await chromium.launch({ executablePath: retryChrome, headless: true });
  await verifyAdminScriptDraftDuringTaskPoll(retryBrowser);
  for (const scenario of ["accepted", "switched", "failed-again", "unchanged", "read-error"]) {
    const switchJob = scenario === "switched", failedRead = scenario === "read-error", unchanged = scenario === "unchanged";
    retryState = failed;
    retryResult = scenario === "failed-again" ? failedAgain : scenario === "unchanged" ? failed : accepted;
    exactUnavailable = failedRead;
    postGate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    const page = await retryBrowser.newPage();
    page.setDefaultTimeout(5000);
    const before = { retryPosts, exactReads };
    try {
      await page.goto(`http://127.0.0.1:${retryServer.address().port}`);
      await page.locator("[data-work-move-status]").selectOption("failed,rolled_back");
      const retry = page.locator('[data-work-move-action="retry"]');
      await retry.click();
      await postGate.arrived.promise;
      await page.evaluate(() => window.movePanel.load({ quiet: true }));
      assert.equal(await retry.isDisabled(), true, "list refresh must keep a retry locked until its receipt is read");
      await retry.dispatchEvent("click");
      if (switchJob) {
        await page.locator('[data-work-move-action="card"][data-work-move-job-id="fixture-other"]').click();
        await page.evaluate(() => window.movePanel.load());
      }
      const notice = page.locator("[data-work-move-notice]");
      const previousNotice = await notice.textContent();
      const exactRead = (response) => response.url().endsWith(`/api/work-move-jobs/${failed.id}`);
      const exact = page.waitForResponse(exactRead);
      postGate.release.resolve();
      await (await exact).finished();
      if (failedRead || unchanged) {
        const verify = page.getByRole("button", { name: "核对重试结果", exact: true });
        await notice.getByText(failedRead ? /暂不可读/ : /尚未确认重试已接单/).waitFor();
        assert.equal(await verify.isEnabled(), true);
        const reread = page.waitForResponse(exactRead);
        await verify.click();
        await (await reread).finished();
      }
      if (retryResult === accepted) {
        await page.waitForFunction(() => !document.querySelector('[data-work-move-action="card"][data-work-move-job-id="fixture-retry"]'));
      } else {
        await notice.getByText(unchanged ? /^仍未看到.*fixture-retry.*失败/ : /^任务 fixture-retry.*失败/).waitFor();
      }
      assert.equal(retryPosts - before.retryPosts, 1, "a pending retry posts only once");
      assert.equal(exactReads - before.exactReads, failedRead || unchanged ? 2 : 1,
        "a lost retry response and manual receipt check read by ID even outside the filtered list");
      if (switchJob) assert.equal(await notice.textContent(), previousNotice, "a prior job's receipt must not replace the current notice");
      else if (retryResult === accepted) {
        assert.match(await notice.textContent(), /fixture-retry.*排队中/);
        assert.equal(await retry.isEnabled(), true, "the other job remains actionable");
      } else assert.equal(await retry.isEnabled(), true, "a confirmed failure or an unchanged record leaves an explicit retry action");
    } finally {
      postGate.release.resolve();
      await page.close();
    }
  }

  retryState = failed;
  retryResult = { ...failedAgain, error: "重试后仍失败，请核对迁移目录" };
  postGate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  const slowListPage = await retryBrowser.newPage();
  slowListPage.setDefaultTimeout(5000);
  const listArrived = Promise.withResolvers(), releaseList = Promise.withResolvers();
  try {
    await slowListPage.goto(`http://127.0.0.1:${retryServer.address().port}`);
    await slowListPage.locator("[data-work-move-status]").selectOption("failed,rolled_back");
    const retry = slowListPage.locator('[data-work-move-action="retry"]');
    await retry.waitFor();
    await slowListPage.route(url => url.pathname === "/api/work-move-jobs", async route => {
      listArrived.resolve();
      await releaseList.promise;
      await route.fulfill({ status: 503, json: { error: "任务列表暂不可读" } });
    });
    const before = { retryPosts, exactReads };
    await retry.click();
    await postGate.arrived.promise;
    postGate.release.resolve();
    await listArrived.promise;
    await slowListPage.locator("[data-work-move-detail]").getByText(retryResult.error, { exact: true }).waitFor();
    const notice = await slowListPage.locator("[data-work-move-notice]").textContent();
    assert.match(notice, /^任务 fixture-retry.*失败/, "the exact receipt must be visible while the list is still pending");
    assert.equal(await retry.isEnabled(), true, "a completed retry must unlock without waiting for the list");
    assert.deepEqual({ retryPosts, exactReads }, { retryPosts: before.retryPosts + 1, exactReads: before.exactReads + 1 });
    releaseList.resolve();
    await slowListPage.waitForFunction(() => !window.movePanel.state.loading);
    assert.equal(await slowListPage.locator("[data-work-move-notice]").textContent(), notice, "a failed background refresh cannot replace the exact result");
    await slowListPage.locator("[data-work-move-refresh]").click();
    await slowListPage.locator("[data-work-move-notice]").getByText("任务列表暂不可读", { exact: true }).waitFor();
  } finally {
    postGate.release.resolve();
    releaseList.resolve();
    await slowListPage.close();
  }

  checkAttempt = true;
  retryState = failed;
  retryResult = { ...accepted, attempts: 3 };
  const stalePage = await retryBrowser.newPage();
  stalePage.setDefaultTimeout(5000);
  postGate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  try {
    await stalePage.goto(`http://127.0.0.1:${retryServer.address().port}`);
    await stalePage.locator("[data-work-move-status]").selectOption("failed,rolled_back");
    const control = stalePage.locator('[data-work-move-action="retry"]');
    await control.waitFor();
    retryState = { ...failedAgain, error: "第二次迁移失败，等待用户核对", errorCode: "SECOND_FAILURE" };
    const receipt = stalePage.waitForResponse(response => response.url().includes(`/api/work-move-jobs/${failed.id}/retry`));
    await control.click();
    await postGate.arrived.promise;
    postGate.release.resolve();
    assert.equal((await receipt).status(), 409, "the actual management button must fence the displayed attempt");
    await stalePage.locator("[data-work-move-detail]").getByText("第二次迁移失败，等待用户核对", { exact: true }).waitFor();
    await stalePage.locator("[data-work-move-notice]").getByText(/任务状态已变化/).waitFor();
    assert.equal(postGate.expectedAttempts, "1");
    assert.equal(retryState.attempts, 2);
    assert.equal(await control.isEnabled(), true, "the latest failure can be explicitly retried after it has been shown");

    postGate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    const currentReceipt = stalePage.waitForResponse(response => response.url().includes(`/api/work-move-jobs/${failed.id}/retry`));
    await control.click();
    await postGate.arrived.promise;
    assert.equal(postGate.expectedAttempts, "2", "the rebuilt control must submit the newly displayed attempt");
    postGate.release.resolve();
    assert.equal((await currentReceipt).status(), 202);
    await stalePage.waitForFunction(() => !document.querySelector('[data-work-move-action="card"][data-work-move-job-id="fixture-retry"]'));
    assert.equal(retryState.attempts, 3);
  } finally {
    postGate.release.resolve();
    await stalePage.close();
  }
} finally {
  await retryBrowser?.close();
  retryServer.closeAllConnections();
  await new Promise((resolve) => retryServer.close(resolve));
}

console.log("work-move-ops-ui: ok (sanitized retry UX, single-flight polling, focus restoration, finite player backoff)");

async function verifyAdminScriptDraftDuringTaskPoll(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const script = { id: "fixture", title: "隔离作业", runtime: "node", category: "检查", risk: "careful", script: "fixture.mjs", fields: [
    { name: "person", type: "person", flag: "--person", label: "人物" },
    { name: "input", type: "text", flag: "--input", label: "参数", default: "默认" }
  ] };
  const people = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
  let completed = 0;
  const tasks = [1, 2, 3].map(id => ({ id: String(id), label: `合成任务 ${id}`, status: "running", refreshHints: ["library"] }));
  const submitted = Promise.withResolvers();
  const release = Promise.withResolvers();
  const posts = [];
  await page.addInitScript(() => {
    const schedule = window.setInterval.bind(window);
    window.setInterval = (callback, delay, ...args) => {
      if (delay !== 2500) return schedule(callback, delay, ...args);
      window.pollAdminTasks = () => callback(...args);
      return schedule(() => {}, 60000);
    };
  });
  await page.route("http://admin.fixture/**", async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/admin") return route.fulfill({ contentType: "text/html", body: adminHtml });
    if (pathname === "/api/library") return route.fulfill({ json: { people } });
    if (pathname === "/api/admin/scripts") return route.fulfill({ json: { scripts: [script], categories: [script.category] } });
    if (pathname === "/api/admin/tasks") {
      return route.fulfill({ json: { tasks: tasks.map((task, index) => index < completed ? { ...task, status: "done" } : task) } });
    }
    if (pathname === "/api/admin/scripts/run") {
      posts.push(route.request().postDataJSON());
      submitted.resolve();
      await release.promise;
      return route.fulfill({ status: 409, json: { error: "合成作业未接单" } });
    }
    const contentType = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }[path.extname(pathname)];
    if (contentType && fs.existsSync(path.join(root, "public", pathname))) {
      return route.fulfill({ contentType, body: read(`public${pathname}`) });
    }
    return route.fulfill({ status: 404, body: "fixture has no matching source" });
  });
  try {
    await page.goto("http://admin.fixture/admin#scripts");
    const person = page.locator('#adminScriptFields select[name="person"]');
    await person.locator('option[value="b"]').waitFor({ state: "attached" });
    assert.equal(await person.inputValue(), "a", "initial loading still selects the default person");
    await person.selectOption("b");
    const input = page.locator('#adminScriptFields input[name="input"]');
    const confirm = page.locator("#adminDangerConfirm");
    await input.fill("保留这段参数");
    await confirm.check();
    await input.evaluate(control => {
      window.originalScriptInput = control;
      control.focus();
      control.setSelectionRange(1, 4);
    });
    const finishTask = async (newPerson) => {
      people.push({ id: newPerson.toLowerCase(), name: newPerson });
      completed++;
      await page.evaluate(() => window.pollAdminTasks());
      await person.locator(`option[value="${newPerson.toLowerCase()}"]`).waitFor({ state: "attached" });
    };
    await finishTask("C");
    assert.equal(await input.inputValue(), "保留这段参数", "task completion refresh must preserve a script draft");
    assert.equal(await person.inputValue(), "b", "a roster update must preserve the selected person");
    assert.equal(await confirm.isChecked(), true, "a roster update must preserve explicit risk confirmation");
    assert.deepEqual(await input.evaluate(control => [control === window.originalScriptInput, document.activeElement === control, control.selectionStart, control.selectionEnd]),
      [true, true, 1, 4], "task completion must keep the same focused editor and text selection");

    const run = page.locator("#adminRunScript");
    await run.click();
    await submitted.promise;
    await finishTask("D");
    assert.equal(await run.isDisabled(), true, "a library refresh must not unlock a pending submission");
    assert.deepEqual(posts, [{ scriptId: "fixture", options: { person: "b", input: "保留这段参数" } }]);
    release.resolve();
    await page.locator("#adminScriptStatus").getByText("合成作业未接单", { exact: true }).waitFor();
    assert.equal(await run.isEnabled(), true, "the submission result unlocks the script form");

    people.splice(1, 1);
    await finishTask("E");
    assert.equal(await person.inputValue(), "b", "a disappeared person must not change the scope of the draft");
    assert.equal(await person.evaluate(control => control.validity.customError), true);
    await run.click();
    assert.equal(posts.length, 1, "the unavailable person must block submission");
    await person.selectOption("c");
    assert.equal(await person.evaluate(control => control.validity.customError), false);
    console.log("admin task poll browser: script parameters, focus, risk confirmation and pending submit retained");
  } finally {
    release.resolve();
    await page.close();
  }
}
