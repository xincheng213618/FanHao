import assert from "node:assert/strict";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { intakeDraftJobOwns, mergeIntakeQueueDraft, restoreIntakeQueueDraft } from "../public/modules/fanhao/file-workflows/intake-queue-draft.js";

const root = fileURLToPath(new URL("../public", import.meta.url));
const route = "/fanhao/file-workflows/intake";
const makeItem = (number, directory = "X:\\Fixture") => {
  const code = `FIX-${String(number).padStart(3, "0")}`, name = `${code}.mp4`;
  return { path: `${directory}\\${name}`, code, name, size: 200 + number };
};
const file = makeItem(1);
const scanSignature = (item) => item.signature ?? [1, item.size, item.size, 1795766460000];
const folder = "X:\\Fixture\\Bundle";
const bundle = makeItem(2, folder);
bundle.package = { folder, videos: [{ path: bundle.path, name: bundle.name }], ads: [], subtitles: [], extras: 0 };
const active = makeItem(3);
const unavailable = makeItem(4);
const submitting = { id: "fixture-pending-submission", action: "replace", source: file.path, active: true };
const receipt = mergeIntakeQueueDraft({ entries: [], selected: "" }, [file], file.path, [submitting]).entries[0];
assert.equal(receipt.jobId, submitting.id);
assert.equal(intakeDraftJobOwns(receipt, [{ ...submitting, state: "completed", active: false }]), true);
assert.equal(intakeDraftJobOwns(receipt, [{ ...submitting, id: "older-job", state: "completed", active: false }]), false);
for (const stage of [{ libraryRefresh: { state: "pending", pending: true } }, { favoritePending: true }]) {
  const finishing = { ...submitting, state: "committed", ...stage };
  const newDraft = mergeIntakeQueueDraft({ entries: [], selected: "" }, [file], file.path, [finishing]).entries[0];
  assert(!newDraft.jobId, "refresh or marker work cannot claim a new draft at the old path");
  assert.equal(intakeDraftJobOwns(newDraft, [finishing]), false);
  assert.equal(intakeDraftJobOwns(receipt, [finishing]), true);
}
const secondPart = { path: `${folder}\\FIX-002-CD2.mp4`, name: "FIX-002-CD2.mp4", size: bundle.size };
const recognizedBundle = { ...bundle, package: { ...bundle.package, videos: [...bundle.package.videos, secondPart] } };
const restoredParts = await restoreIntakeQueueDraft([bundle, { ...secondPart, code: "FIX-999" }], {
  scan: async () => ({ items: [recognizedBundle] }), hasJob: () => false, signal: new AbortController().signal
});
assert.deepEqual(restoredParts.map(({ item }) => [item.path, item.code]), [[bundle.path, bundle.code], [bundle.path, bundle.code]]);
const abandonedCheck = Promise.withResolvers();
const restoreController = new AbortController();
const abandonedRestore = restoreIntakeQueueDraft([file], {
  hasJob: () => abandonedCheck.promise,
  scan: () => assert.fail("an abandoned ownership read must not start a scan"),
  signal: restoreController.signal
});
restoreController.abort();
abandonedCheck.resolve(false);
assert.deepEqual(await abandonedRestore, []);
const items = new Map([[file.path, file], [bundle.path, bundle], [folder, bundle], [active.path, active], [unavailable.path, unavailable]]);
const batchFolder = "X:\\Fixture\\MetadataBatch";
const batchTailFolder = "X:\\Fixture\\MetadataTail";
const lastBatchItem = makeItem(220, batchTailFolder);
const batchItems = [...Array.from({ length: 120 }, (_, index) => makeItem(100 + index, batchFolder)), lastBatchItem];
const batchPaths = new Set(batchItems.map(({ path }) => path));
for (const item of batchItems) items.set(item.path, item);
const queueSurfaceFolders = new Map(Array.from({ length: 8 }, (_, batch) => {
  const folder = `X:\\Fixture\\QueueSurface${batch}`;
  return [folder, Array.from({ length: 120 }, (_, index) => makeItem(1000 + batch * 120 + index, folder))];
}));
const queueSurfaceItems = [...queueSurfaceFolders.values()].flat();
queueSurfaceItems[0].fixtureSourceDuration = 152;
queueSurfaceItems[1].fixtureSourceDuration = 151;
for (const item of queueSurfaceItems) items.set(item.path, item);
const reads = [];
let runningJobs = [], failUnavailable = false;
let inFlightScans = 0, maxScans = 0;
let failBatchTail = true;
let jobFixture = null, holdJobs = null, failJobs = false;
let lostRunReceipt = null, failJobDetail = false, showLostReceiptInList = false;
let lostCancel = "", cancelReceipt, failCancelDetail = false;
let holdSubmission = null, holdCancellation = null;
let movedSource = null;
let unlistedMigration = null;
let inFlightJobs = 0, maxJobReads = 0;
const jobGates = new Set();
function holdNextJobs() {
  const gate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  holdJobs = gate;
  jobGates.add(gate);
  return gate;
}
async function waitForJobsRead(gate, expected = "execution queue read") {
  const timer = setTimeout(() => gate.arrived.reject(new Error(`Expected ${expected} did not arrive`)), 5000);
  try { await gate.arrived.promise; } finally { clearTimeout(timer); }
}
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://fixture");
  if (url.pathname.startsWith("/api/")) {
    let body = null;
    if (request.method === "POST") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      body = raw ? JSON.parse(raw) : null;
    }
    const action = url.pathname.split("/").at(-1);
    reads.push({ action, method: request.method, body });
    let payload = {}, status = 200;
    if (action === "config") payload = { metadataBatch: true };
    if (action === "jobs") {
      inFlightJobs++;
      maxJobReads = Math.max(maxJobReads, inFlightJobs);
      payload = { jobs: runningJobs };
      const pending = holdJobs;
      holdJobs = null;
      if (pending) {
        pending.arrived.resolve();
        await pending.release.promise;
        jobGates.delete(pending);
      } else if (failJobs) {
        failJobs = false;
        payload = { error: "测试执行队列暂时不可读。" };
        status = 503;
      }
      inFlightJobs--;
    }
    if (action === "scan") {
      inFlightScans++;
      maxScans = Math.max(maxScans, inFlightScans);
      await new Promise((resolve) => setTimeout(resolve, 25));
      inFlightScans--;
      const item = items.get(body.path);
      if (queueSurfaceFolders.has(body.path)) {
        payload = { items: queueSurfaceFolders.get(body.path), unmatched: [] };
      } else if (body.path === batchFolder || body.path === batchTailFolder) {
        payload = { items: body.path === batchFolder ? batchItems.slice(0, -1) : [lastBatchItem], unmatched: [] };
      } else if (!item || failUnavailable && body.path === unavailable.path) {
        payload = { error: "测试文件暂时不可读。" };
        status = 503;
      } else payload = { items: [item.package || body.subtitleMode ? item : { ...item, signature: scanSignature(item) }], unmatched: [] };
    }
    if (action === "compare" && body.path === movedSource?.source) {
      status = 409;
      payload = { error: `源视频已从原路径移除，已核实迁移目标：${movedSource.target}` };
    } else if (action === "compare") {
      const item = items.get(body.path);
      const sourceDuration = body.phase === "source" ? item.fixtureSourceDuration : null;
      const source = { ...item, flags: {}, subtitles: [], available: true, signature: scanSignature(item),
        probe: { width: 1920, height: 1080, duration: sourceDuration || item.fixtureDuration || 90 } };
      if (item.fixtureIndexPending) source.probePending = body.phase === "index";
      const migration = runningJobs.find((job) => job.source === item.path && job.action === "new")
        || (unlistedMigration?.marker.source === item.path ? unlistedMigration.marker : null);
      if (migration && body.phase === "source") source.migration = { jobId: migration.id, state: migration.state, target: "" };
      const actors = jobFixture ? [{ name: "Fixture Actor", folder: "X:\\FixtureLibrary" }] : [];
      const staleDraftCode = body.phase === "index" && body.draftCodeSignature
        && body.draftCodeSignature.some((value, index) => value !== source.signature[index]);
      payload = { code: (!staleDraftCode && body.code) || item.code, source, files: [], works: [], actors, package: item.package };
    }
    if (action === "metadata-batch" && body.items.length > 120) {
      payload = { error: "请选择 1 到 120 项待核对视频" };
      status = 400;
    } else if (action === "metadata-batch" && batchPaths.has(body.items[0]?.path)) {
      if (failBatchTail && body.items.some(({ path }) => path === lastBatchItem.path)) {
        failBatchTail = false;
        payload = { error: "测试资料查询暂时不可用。" };
        status = 503;
      } else {
        payload = { results: body.items.map(({ path, code }) => ({ path, code, metadata: { title: `资料 ${code}` }, actors: [] })) };
      }
    } else if (action === "metadata-batch") {
      assert.deepEqual(body.items.map(({ code }) => code), ["FIX-011", "FIX-002"]);
      payload = { results: [
        { code: "FIX-011", error: "测试番号未找到资料" },
        { code: "FIX-002", metadata: { title: "批量查询返回的作品", actors: ["Fixture Actor"] }, actors: [{ name: "Fixture Actor", folder: "X:\\FixtureLibrary" }] }
      ] };
    }
    if (jobFixture && action === "prepare") {
      assert.equal(body.action, "new");
      assert.equal(body.path, jobFixture.source);
      payload = { ...jobFixture, state: "prepared", active: false };
    }
    if (jobFixture && action === "run") {
      assert.equal(url.pathname.split("/").at(-2), jobFixture.id);
      const pending = holdSubmission;
      holdSubmission = null;
      if (pending) {
        pending.arrived.resolve();
        await pending.release.promise;
      }
      if (lostRunReceipt) {
        if (showLostReceiptInList) runningJobs = [lostRunReceipt];
        response.writeHead(202, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        response.end('{"incompleteReceipt":');
        return;
      }
      if (!unlistedMigration?.hideAfterRun) runningJobs = [jobFixture];
      payload = jobFixture;
      status = 202;
    }
    if (jobFixture && action === jobFixture.id && request.method === "GET" && url.searchParams.get("cancelReceipt") === "1") {
      payload = cancelReceipt || runningJobs.find((job) => job.id === action);
      if (failCancelDetail) {
        failCancelDetail = false;
        status = 503;
        payload = { error: "测试取消回执暂时不可读。" };
      } else if (!payload) {
        status = 404;
        payload = { error: "迁移记录不存在" };
      }
    } else if (jobFixture && action === jobFixture.id && request.method === "GET") {
      payload = unlistedMigration ? unlistedMigration.receipt : lostRunReceipt || runningJobs.find((job) => job.id === action);
      if (failJobDetail) {
        failJobDetail = false;
        status = 503;
        payload = { error: "测试任务详情暂时不可读。" };
      } else if (!payload) {
        status = 404;
        payload = { error: "迁移记录不存在" };
      }
    }
    if (action === "cancel" && request.method === "POST") {
      const held = holdCancellation;
      holdCancellation = null;
      if (held) {
        held.arrived.resolve();
        await held.release.promise;
      }
      const id = url.pathname.split("/").at(-2);
      const job = runningJobs.find((job) => job.id === id);
      if (held?.reject) {
        status = 409;
        payload = { error: "测试任务已进入收尾阶段，无法取消。" };
      } else if (lostCancel === "kept" || lostCancel === "stalled") {
        assert.equal(job?.state, "queued");
        runningJobs = lostCancel === "kept" ? [{ ...job, state: "blocked", active: false, position: 0 }]
          : [{ ...job, state: "working", cancelling: true, position: 0 }];
      } else {
        assert.ok(job?.state === "blocked" || (held && (job?.state === "queued" || (job?.state === "prepared" && body.remove))));
        runningJobs = runningJobs.filter((job) => job.id !== id);
        payload = { id, cancelled: true, retainedFiles: ["X:\\FixtureLibrary\\.fh-fixture.part"],
          ...(job.sourceSignature ? { source: job.source, code: job.code, sourceSignature: job.sourceSignature } : {}) };
        if (held || lostCancel === "deleted") cancelReceipt = payload;
      }
      held?.applied.resolve();
      if (lostCancel) {
        response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        response.end('{"incompleteReceipt":');
        return;
      }
    }
    if (!response.destroyed) {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify(payload));
    }
    return;
  }
  if (url.pathname === "/fixture-away") {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<!doctype html><title>Private intake fixture</title>");
    return;
  }
  const pathname = url.pathname === route ? "/modules/fanhao/file-workflows/intake.html" : url.pathname;
  const file = path.resolve(root, `.${pathname}`);
  if (!file.startsWith(`${root}${path.sep}`) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return response.writeHead(404).end();
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
  response.writeHead(200, { "Content-Type": `${types[path.extname(file)] || "application/octet-stream"}; charset=utf-8` });
  createReadStream(file).pipe(response);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  const executablePath = process.env.FANHAO_CHROME_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium", "/usr/bin/google-chrome"
  ].find(existsSync);
  assert.ok(executablePath, "Chrome or Chromium is required for the intake queue draft fixture");
  browser = await chromium.launch({ executablePath });
  const origin = `http://127.0.0.1:${server.address().port}`;
  if (process.argv.includes("--terminal-before-submit-response")) {
    await verifyTerminalBeforeSubmitResponse(origin);
  } else if (process.argv.includes("--prepare-receipt")) {
    await verifyPreparationReceiptRecovery(origin);
    await verifyLibraryPreparationSelection(origin);
    await verifyPreparationAfterReload(origin);
  } else if (process.argv.includes("--partial-discard-recovery")) {
    await verifyPartialDiscardRecovery(origin);
  } else if (process.argv.includes("--library-retry-refresh-order")) {
    await verifyLibraryRetryRefreshOrder(origin);
  } else if (process.argv.includes("--retry-library-details")) {
    await verifyRetryLibraryDetails(origin);
  } else if (process.argv.includes("--replacement-refreshes-target")) {
    await verifyReplacementRefreshesTarget(origin);
  } else if (process.argv.includes("--cancelled-source-revision")) {
    await verifyCancelledSourceRevision(origin);
    await verifyCancelledDraftSourceCode(origin);
  } else if (process.argv.includes("--live-source-revision")) {
    await verifyLiveStandaloneRevision(origin);
  } else if (process.argv.includes("--draft-source-revision")) {
    await verifyDraftSourceRevision(origin);
  } else if (process.argv.includes("--draft-storage-failure")) {
    await verifyDraftStorageFailure(origin);
  } else if (process.argv.includes("--bound-draft-direct-scan")) {
    await verifyBoundDraftDirectScan(origin);
  } else if (process.argv.includes("--scan-path-aliases")) {
    await verifyScanPathAliases(origin);
    await verifyScanPathAliases(origin, true);
  } else if (process.argv.includes("--metadata-batch-return")) {
    await verifyMetadataBatchReturn(origin);
  } else {
    if (!process.argv.includes("--queue-surface")) {
      await verifyScanPathAliases(origin);
      await verifyScanPathAliases(origin, true);
      await verifyHistoryRefresh(origin);
      await verifyDiscardStatsNavigation(origin);
      await verifyPartialDiscardRecovery(origin);
      await verifyTaskTrayLatestActionReceipt(origin);
      await verifyDraftSourceRevision(origin);
      await verifyDraftStorageFailure(origin);
      await verifyBoundDraftDirectScan(origin);
      await verifyLiveStandaloneRevision(origin);
      await verifyCancelledSourceRevision(origin);
      await verifyCancelledDraftSourceCode(origin);
      await verifyTerminalBeforeSubmitResponse(origin);
      await verifyPreparationReceiptRecovery(origin);
      await verifyLibraryPreparationSelection(origin);
      await verifyPreparationAfterReload(origin);
      await verifyRetryLibraryDetails(origin);
      await verifyLibraryRetryRefreshOrder(origin);
      await verifyReplacementRefreshesTarget(origin);
      await verifyIntakeQueueDraft(origin);
      await verifyMetadataBatchReturn(origin);
    }
    await verifyQueueSurface(origin);
    const source = readFileSync(path.join(root, "modules/fanhao/file-workflows/intake.js"), "utf8");
    const marker = "if (queue.get(path) === parts.item) continue;";
    assert.equal(source.split(marker).length, 2, "queue row retention control must target the current renderer");
    await assert.rejects(verifyQueueSurface(origin, source.replace(marker, "if (false && queue.get(path) === parts.item) continue;")),
      /unchanged pending rows must stay mounted/);
    console.log("Intake pending queue row retention passed with a remount negative control.");
  }
} finally {
  for (const gate of jobGates) gate.release.resolve();
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

async function verifyMetadataBatchReturn(origin) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const batches = [];
  const previous = Promise.withResolvers();
  const retry = Promise.withResolvers();
  await page.addInitScript(() => {
    const fetchNormally = window.fetch.bind(window);
    let metadataReads = 0;
    window.fetch = (url, options) => {
      if (!String(url).endsWith("/intake/metadata-batch") || ++metadataReads !== 2) return fetchNormally(url, options);
      const { signal, ...transport } = options;
      signal?.addEventListener("abort", () => { window.cancelledMetadataRead = true; });
      return fetchNormally(url, transport);
    };
  });
  await page.route("**/intake/metadata-batch", async (route) => {
    const { items } = route.request().postDataJSON();
    const number = batches.push(items);
    if (number === 2) await previous.promise;
    if (number === 3) await retry.promise;
    const results = items.map(({ path, code }) => ({ path, code, metadata: { title: `查询 ${number}` }, actors: [] }));
    await route.fulfill({ json: { results } });
  });
  const request = () => page.waitForRequest((request) => request.url().endsWith("/intake/metadata-batch"));
  try {
    await page.goto(origin + route);
    const source = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    for (const [folder, count] of [[batchFolder, 120], [batchTailFolder, 121]]) {
      await source.fill(folder);
      await source.press("Enter");
      await page.locator("#queueCount").getByText(String(count), { exact: true }).waitFor();
    }
    const start = page.locator("#fetchQueueMeta");
    const tailRequest = page.waitForRequest((request) => request.url().endsWith("/intake/metadata-batch")
      && request.postDataJSON().items.length === 1);
    await start.click();
    await tailRequest;
    const matched = page.getByText("资料已匹配", { exact: true });
    assert.equal(await matched.count(), 120);

    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    assert.equal(await start.isEnabled(), true, "returning to the queue must allow retry without waiting for the abandoned batch");
    assert.equal(await page.evaluate(() => window.cancelledMetadataRead), true, "leaving aborts the old read");
    await page.locator("#notice").getByText(/查询已中断.*未匹配项/).waitFor();

    const retried = request();
    await start.click();
    assert.deepEqual((await retried).postDataJSON().items, [{ path: lastBatchItem.path, code: lastBatchItem.code }]);
    const late = page.waitForResponse((response) => response.url().endsWith("/intake/metadata-batch"));
    previous.resolve();
    await (await late).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await matched.count(), 120, "an abandoned result cannot match the remaining row");
    assert.equal(await start.isDisabled(), true, "an abandoned result cannot unlock a newer lookup");
    await page.locator("#notice").getByText(/正在用 115Chrome 查询 1 项资料/).waitFor();

    retry.resolve();
    await page.locator("#notice").getByText("已找到 1 个番号的资料。", { exact: true }).waitFor();
    assert.equal(await matched.count(), 121);
    assert.deepEqual(batches.map((items) => items.length), [120, 1, 1]);
    console.log("Intake batch lookup resumes unmatched rows after page return and ignores the old response.");
  } finally {
    previous.resolve();
    retry.resolve();
    await page.close();
  }
}

async function verifyPreparationReceiptRecovery(origin) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const previousFixture = jobFixture;
  jobFixture = { id: "fixture-prepared-plan", action: "new", source: file.path, code: file.code,
    target: "X:\\FixtureLibrary\\FIX-001.mp4", state: "prepared", active: false, items: [] };
  const preparations = [], accepted = new Map();
  const previousPreview = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  let cancelled = 0;
  await page.route("**/intake/config", route => route.fulfill({ json: { metadataBatch: true },
    headers: { "X-FanHao-Account-Owner": "account:fixture-intake" } }));
  await page.route("**/intake/prepare", async request => {
    const body = request.request().postDataJSON();
    preparations.push({ body, owner: request.request().headers()["x-fanhao-account-owner"] });
    const key = body.idempotencyKey || `legacy-${preparations.length}`;
    if (!accepted.has(key)) accepted.set(key, { ...jobFixture, id: `prepared-${accepted.size + 1}` });
    if (preparations.length === 1) return request.fulfill({ contentType: "application/json", body: '{"incomplete":' });
    if (preparations.length === 4) {
      previousPreview.started.resolve();
      await previousPreview.release.promise;
      return request.abort("failed");
    }
    return request.fulfill({ json: accepted.get(key) });
  });
  await page.route("**/intake/jobs/*/cancel", request => {
    const id = new URL(request.request().url()).pathname.split("/").at(-2);
    cancelled++;
    return request.fulfill({ json: { id, cancelled: true } });
  });
  try {
    await page.goto(`${origin}${route}`);
    const manualPath = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await manualPath.fill(file.path);
    await manualPath.press("Enter");
    const action = page.locator("#addNew");
    await action.click();
    await page.waitForFunction(() => document.getElementById("notice").textContent !== "" && !document.getElementById("addNew").disabled);
    assert.equal(await page.locator("#confirm").isVisible(), false);
    await action.click();
    const confirmation = page.locator("#confirm");
    await confirmation.waitFor({ timeout: 5000 });
    assert.equal(accepted.size, 1, "a second preview must recover the first prepared job after a lost receipt");
    assert.match(preparations[0].body.idempotencyKey, /^[a-f0-9]{32}$/u);
    assert.deepEqual(preparations[1], preparations[0], "both attempts retain their exact input and account scope");
    assert.equal(preparations[0].owner, "account:fixture-intake");
    await confirmation.getByRole("button", { name: "返回核对", exact: true }).click();
    await page.waitForFunction(() => !document.getElementById("addNew").disabled);
    await action.click();
    await confirmation.waitFor({ timeout: 5000 });
    assert.notEqual(preparations[2].body.idempotencyKey, preparations[0].body.idempotencyKey,
      "a new preview after cancelling a confirmed prepare uses a new key");
    assert.equal(cancelled, 1);
    assert.equal(accepted.size, 2);
    await confirmation.getByRole("button", { name: "返回核对", exact: true }).click();
    await action.click();
    await waitForJobsRead({ arrived: previousPreview.started }, "previous prepare request");
    await page.locator(".open-history:visible").click();
    await page.locator("#history").waitFor();
    const notice = page.locator("#notice");
    const currentNotice = await notice.textContent();
    previousPreview.release.resolve();
    await page.waitForFunction(() => !document.getElementById("addNew").disabled);
    assert.equal(await notice.textContent(), currentNotice, "a failed obsolete preview must not replace the latest dialog's notice");
    await page.keyboard.press("Escape");
    await action.click();
    await confirmation.waitFor();
    assert.deepEqual(preparations[4], preparations[3], "an obsolete dialog response does not discard the unresolved key");
    assert.equal(accepted.size, 3);
    console.log("Intake preparation retries recover the same plan, fence the account, and preserve newer dialogs.");
  } finally {
    previousPreview.release.resolve();
    await page.close();
    jobFixture = previousFixture;
  }
}

async function verifyLibraryPreparationSelection(origin) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const first = { id: "fixture-first", title: "馆藏甲", videoCount: 2 };
  const second = { id: "fixture-second", title: "馆藏乙", videoCount: 2 };
  const video = (name, path) => ({ id: name, name, sourcePath: path, size: 100 });
  first.videos = [video("缺失视频.mp4", file.path), video("保留视频.mp4", active.path)];
  second.videos = [video("新版视频 1.mp4", bundle.path), video("新版视频 2.mp4", unavailable.path)];
  const preview = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const selection = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const decision = Promise.withResolvers();
  const plan = { id: "fixture-missing-library-file", action: "discardLibraryVideo", workId: first.id,
    source: file.path, state: "prepared", active: false, missingSource: true, items: [] };
  await page.route("**/api/works?**", route => route.fulfill({ json: { works: [first, second], total: 2 } }));
  await page.route("**/api/works/fixture-first", route => route.fulfill({ json: { work: first } }));
  await page.route("**/api/works/fixture-second", async route => {
    selection.started.resolve();
    await selection.release.promise;
    return route.fulfill({ json: { work: second } });
  });
  await page.route("**/intake/config", route => route.fulfill({ json: { libraryVideoDeletion: true } }));
  await page.route("**/intake/prepare", async route => {
    preview.started.resolve();
    await preview.release.promise;
    return route.fulfill({ json: plan });
  });
  await page.route(`**/intake/jobs/${plan.id}/*`, route => {
    decision.resolve({ action: new URL(route.request().url()).pathname.split("/").at(-1), body: route.request().postDataJSON() });
    return route.fulfill({ json: { ...plan, cancelled: true, state: "completed" } });
  });
  try {
    await page.goto(`${origin}${route}?mode=subtitle`);
    const card = title => page.locator(".work-card").filter({ hasText: title });
    await card(first.title).click();
    await page.getByRole("button", { name: "删除此文件：缺失视频.mp4", exact: true }).click();
    await waitForJobsRead({ arrived: preview.started }, "old delete preview");
    await card(second.title).click();
    await waitForJobsRead({ arrived: selection.started }, "new library selection");
    preview.release.resolve();
    await waitForJobsRead({ arrived: decision }, "retirement of old delete preview");
    assert.deepEqual(await decision.promise, { action: "cancel", body: { remove: true, preparedOnly: true } },
      "a stale missing-file preview must be retired before it can submit a library deletion");
    selection.release.resolve();
    await page.locator("#libraryFilePickerTitle").getByText(second.title, { exact: true }).waitFor();
    assert.equal(await page.locator("#confirm").isVisible(), false);
    console.log("Intake library deletion retires an old missing-file preview after a new selection starts.");
  } finally {
    preview.release.resolve();
    selection.release.resolve();
    await page.close();
  }
}

async function verifyPreparationAfterReload(origin) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const previous = jobFixture;
  jobFixture = { id: "fixture-recovered-plan", action: "new", source: file.path, code: file.code,
    target: "X:\\FixtureLibrary\\recovered-preview.mp4", state: "prepared", active: false, updatedAt: "2026-12-01T01:00:00Z", items: [] };
  let account = "account:intake-owner", readStatus = 404;
  let listedJobs = [], holdReceipt = false, runs = 0;
  const oldReceipt = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const receipts = [], preparations = [];
  await page.route("**/intake/config", route => route.fulfill({ json: { metadataBatch: true }, headers: { "X-FanHao-Account-Owner": account } }));
  await page.route("**/intake/prepare", route => {
    preparations.push(route.request().postDataJSON());
    return route.abort("failed");
  });
  await page.route("**/intake/jobs", route => route.fulfill({ json: { jobs: listedJobs } }));
  await page.route("**/intake/prepare-receipts/*", async route => {
    const request = route.request();
    receipts.push({ method: request.method(), key: new URL(request.url()).pathname.split("/").at(-1), owner: request.headers()["x-fanhao-account-owner"] });
    if (holdReceipt) {
      oldReceipt.started.resolve();
      await oldReceipt.release.promise;
    }
    return readStatus === 200 ? route.fulfill({ json: jobFixture }) : route.fulfill({ status: readStatus, json: {} });
  });
  await page.route("**/intake/jobs/*/run", route => {
    runs++;
    return route.fulfill({ status: 409, json: { error: "暂时未接单，预览仍可核对。" } });
  });
  try {
    await page.goto(`${origin}${route}`);
    const manualPath = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await manualPath.fill(file.path);
    await manualPath.press("Enter");
    await page.locator("#addNew").click();
    await page.locator("#notice").getByText("预览回执未收到，可按原内容重试。", { exact: true }).waitFor();
    const key = preparations[0].idempotencyKey;
    const saved = await page.evaluate(() => sessionStorage.getItem("fanhao.intake.pending-preparations.v1"));
    assert(saved?.includes(key), "the pending prepare key must survive a document reload");
    assert.equal(saved.includes("FIX-001"), false, "a pending record stores no raw file path");

    account = "account:other-intake";
    await page.reload();
    await page.waitForFunction(owner => globalThis.__fanhaoWebAccountContext?.owner === owner, account);
    const check = page.getByRole("button", { name: "核对预览回执", exact: true });
    assert.equal(await check.isVisible(), false, "another account must not be offered the old recovery key");
    assert.deepEqual(receipts, []);

    account = "account:intake-owner";
    await page.reload();
    await page.getByRole("button", { name: "恢复待核对清单", exact: true }).click();
    await page.locator("#addNew").click();
    await page.locator("#notice").getByText("预览回执未收到，可按原内容重试。", { exact: true }).waitFor();
    assert.deepEqual(preparations[1], preparations[0], "manual retry of the same restored draft must keep its operation key");
    await check.click();
    await page.getByText("暂未查到原预览，可以稍后再核对。", { exact: true }).waitFor();
    assert.equal(preparations.length, 2, "receipt lookup must not replay a prepare POST");
    readStatus = 200;
    await check.click();
    const confirmation = page.locator("#confirm");
    await confirmation.getByText(jobFixture.target, { exact: true }).waitFor();
    assert.deepEqual(receipts, Array.from({ length: 2 }, () => ({ method: "GET", key, owner: account })));
    assert.equal(preparations.length, 2);
    assert.equal(runs, 0, "receipt recovery alone must not submit a recovered plan");
    assert((await page.evaluate(() => sessionStorage.getItem("fanhao.intake.pending-preparations.v1")))?.includes(key),
      "returning to review must leave the prepared plan recoverable");
    await confirmation.getByRole("button", { name: "返回核对", exact: true }).click();
    await check.click();
    await confirmation.getByText(jobFixture.target, { exact: true }).waitFor();
    await confirmation.locator("#confirmRun").click();
    await page.getByText("暂时未接单，预览仍可核对。", { exact: true }).waitFor();
    assert.equal(runs, 1, "only an explicit confirmation may submit the recovered plan");
    assert((await page.evaluate(() => sessionStorage.getItem("fanhao.intake.pending-preparations.v1")))?.includes(key),
      "a rejected run must preserve the original preparation key");
    holdReceipt = true;
    await check.click();
    await waitForJobsRead({ arrived: oldReceipt.started }, "earlier prepared receipt");
    listedJobs = [{ ...jobFixture, state: "blocked", updatedAt: "2026-12-01T01:00:01Z" }];
    await page.evaluate(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    await page.locator("#tasks").getByText(/待处理/).waitFor();
    oldReceipt.release.resolve();
    await page.waitForFunction(() => !document.getElementById("checkPrepareReceipts").disabled);
    assert.equal(await confirmation.isVisible(), false, "a stale prepared response cannot reopen confirmation after the job has already run");
    await check.waitFor({ state: "hidden" });
    await page.getByText("原预览对应任务 · 待处理。", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("fanhao.intake.pending-preparations.v1")), null);
    console.log("Intake reload recovers the original preview by GET and keeps another account's recovery private.");
  } finally {
    oldReceipt.release.resolve();
    await page.close();
    jobFixture = previous;
  }
}

async function verifyPartialDiscardRecovery(origin) {
  const job = { id: "fixture-partial-source-discard", code: file.code, source: file.path, action: "discard",
    state: "committed", active: false, canRemove: false, error: "合成字幕正在使用" };
  runningJobs = [job];
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.goto(`${origin}${route}`);
    const task = page.locator("#tasks .task").filter({ hasText: file.code });
    await task.getByText("丢弃已开始 · 待收尾", { exact: true }).waitFor();
    assert.deepEqual(await task.getByRole("button").allTextContents(), ["重试收尾"]);
    await page.locator(".open-history:visible").click();
    await page.locator("#jobs").getByText(`${file.code} · 丢弃源视频 · 丢弃已开始 · 待收尾`, { exact: true }).waitFor();
    console.log("Intake partial discard uses the cleanup-only state in both task views.");
  } finally {
    runningJobs = [];
    await page.close();
  }
}

async function verifyScanPathAliases(origin, subtitleMode = false) {
  const directory = "X:\\Fixture\\ScanAliases";
  const scanned = makeItem(951, directory);
  const pasted = { ...scanned, path: scanned.path.toLowerCase(), name: scanned.name.toLowerCase() };
  items.set(pasted.path, pasted);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    const refreshed = { ...scanned, size: scanned.size + 1, fixtureDuration: 120 };
    await page.route(`${origin}/api/fanhao/file-workflows/intake/scan`, async (intercepted) => {
      if (intercepted.request().postDataJSON().path !== directory) return intercepted.continue();
      await intercepted.fulfill({ json: { items: [refreshed], unmatched: [] } });
    });
    const subtitlePaths = [];
    if (subtitleMode) {
      await page.route(`${origin}/api/fanhao/file-workflows/intake/subtitle-source`, async (intercepted) => {
        const { path } = intercepted.request().postDataJSON();
        subtitlePaths.push(path);
        const item = items.get(path);
        await intercepted.fulfill({ json: { code: item.code, source: { path, name: item.name, subtitles: [] } } });
      });
    }
    await page.goto(`${origin}${route}${subtitleMode ? "?mode=subtitle" : ""}`);
    const input = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const rows = page.locator("#queue .queue-row");
    const localFiles = page.locator("#libraryLocalFiles > summary");
    if (subtitleMode) await localFiles.click();
    await input.fill(pasted.path); await input.press("Enter");
    if (subtitleMode) {
      await page.locator("#subtitleVideoName").getByText(pasted.name, { exact: true }).waitFor();
      await page.locator("#closeSubtitleDrawer").click();
      await localFiles.click();
    } else {
      await page.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
      await page.locator("#tagU").check();
    }
    const originalRow = await rows.first().elementHandle();

    items.set(pasted.path, { ...refreshed, path: pasted.path });
    await input.fill(directory); await input.press("Enter");
    await page.locator("#notice").getByText("识别 1 项。", { exact: true }).waitFor();
    assert.equal(await rows.count(), 1, "a directory scan must reuse the review row for a differently cased Windows path");
    if (subtitleMode) {
      await page.locator("#subtitleVideoName").getByText(refreshed.name, { exact: true }).waitFor();
      assert.deepEqual(subtitlePaths, [pasted.path, pasted.path], "subtitle mode must reopen the retained source after a directory rescan");
    } else {
      await page.locator("#compareTable").getByText("2 分 0 秒", { exact: true }).waitFor();
      assert.equal(await page.locator("#tagU").isChecked(), true, "a rescan must preserve the selected review decisions");
    }
    assert.equal(await originalRow.evaluate(row => row.isConnected && row.getAttribute("aria-current") === "true"), true,
      "a rescan of the selected physical file must keep its existing review row");
    assert.equal(await originalRow.evaluate(row => row.querySelector(".queue-pick").title), pasted.path);
    console.log(`Intake directory scan reuses the selected ${subtitleMode ? "subtitle" : "review"} row for a Windows path alias.`);
  } finally {
    items.delete(pasted.path);
    await page.close();
  }
}

async function verifyHistoryRefresh(origin) {
  const prepared = { id: "fixture-history-prepared", code: file.code, action: "new", state: "prepared", active: false,
    source: file.path, target: "X:\\FixtureLibrary\\FIX-001.mp4", items: [] };
  const activeJob = { id: "fixture-history-active", code: active.code, action: "replace", state: "queued", active: true,
    source: active.path, position: 1 };
  runningJobs = [prepared, activeJob];
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let polling;
  try {
    await page.goto(`${origin}${route}`);
    // The startup jobs read switches from the drop pane to the work pane.
    await page.locator("#tasksPanel").waitFor();
    const openHistory = page.locator(".side .open-history");
    await openHistory.click();
    const history = page.locator("#history"), review = history.getByRole("button", { name: "查看确认", exact: true });
    await review.waitFor();
    await review.evaluate((element) => { window.fixtureHistoryReview = element; });
    const bounds = await review.boundingBox();
    assert.ok(bounds);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    runningJobs = [prepared, { ...activeJob, state: "working" }];
    polling = holdNextJobs();
    await waitForJobsRead(polling);
    polling.release.resolve();
    await history.getByText(new RegExp(`${active.code}.*迁移中`)).waitFor();
    assert.deepEqual(await review.evaluate((element) => [element === window.fixtureHistoryReview, element === document.activeElement]),
      [true, true], "a polling response must retain the unchanged history action and its focus");
    await page.mouse.up();
    const confirmation = page.locator("#confirm");
    await confirmation.getByText(prepared.target, { exact: true }).waitFor();
    await confirmation.locator("#confirmBack").click();
    await openHistory.click();
    const abandon = history.getByRole("button", { name: "放弃", exact: true });
    await abandon.waitFor();
    await abandon.evaluate((element) => { window.fixtureHistoryAbandon = element; });
    const readsBeforeCompletion = reads.length;
    runningJobs = [{ ...prepared, state: "completed" }, { ...activeJob, state: "working" }];
    polling = holdNextJobs();
    await waitForJobsRead(polling);
    polling.release.resolve();
    await history.getByText(new RegExp(`${file.code}.*已完成`)).waitFor();
    assert.equal(await abandon.count(), 0);
    assert.equal(await page.evaluate(() => {
      const control = window.fixtureHistoryAbandon;
      control.click();
      return control.isConnected;
    }), false, "completion must retire the old prepared action");
    assert.ok(reads.slice(readsBeforeCompletion).every(({ method }) => method === "GET"));
    const openRequest = page.waitForRequest((request) => request.url().endsWith("/intake/open") && request.method() === "POST");
    await history.getByRole("button", { name: "打开目录", exact: true }).click();
    assert.deepEqual((await openRequest).postDataJSON(), { path: prepared.target, folder: true, subtitleMode: false });
    console.log("Intake history polling preserves the focused action and its in-progress click, then retires the action after completion.");
  } finally {
    polling?.release.resolve();
    await page.close();
    runningJobs = [];
  }
}

async function verifyDiscardStatsNavigation(origin) {
  const jobs = [file, active, bundle].map((item, index) => ({ id: `fixture-discard-${index}`, code: item.code,
    action: "discard", state: "queued", active: true, source: item.path, target: `X:\\FixtureDiscard\\${item.name}`, position: index + 1 }));
  runningJobs = jobs;
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  let heldStats, heldJobs, pagesInUnfilteredStats = 3;
  try {
    await page.addInitScript(() => {
      const fetchRequest = window.fetch.bind(window);
      window.fixtureDiscardReads = [];
      window.fetch = (input, ...args) => {
        const url = new URL(input, location.href);
        if (url.pathname.endsWith("/discard-stats")) window.fixtureDiscardReads.push(url.search);
        return fetchRequest(input, ...args);
      };
    });
    await page.route(url => url.origin === origin && url.pathname.endsWith("/intake/discard-stats"), async (intercepted) => {
      const query = new URL(intercepted.request().url()).searchParams;
      const requestedPage = Number(query.get("page")), onlyLtx = query.get("ltx") === "1";
      const completed = runningJobs.filter((job) => job.state === "completed").length;
      const pages = onlyLtx ? 1 : pagesInUnfilteredStats;
      const currentPage = Math.min(requestedPage, pages);
      const record = { code: `STATS-${onlyLtx ? "LTX" : "ALL"}-${currentPage}-${completed}`, reasons: [], completedAt: "2026-01-01T00:00:00Z" };
      if (heldStats) {
        const gate = heldStats;
        heldStats = null;
        gate.arrived.resolve();
        await gate.release.promise;
      }
      await intercepted.fulfill({ json: { total: 100 + completed, ltxCount: 9, matched: onlyLtx ? 9 : 100 + completed,
        counts: {}, unrecorded: 0, page: currentPage, pages, records: [record] } });
    });
    const reads = () => page.evaluate(() => window.fixtureDiscardReads);
    await page.goto(`${origin}${route}`);
    await page.locator("#tasksPanel").waitFor();
    await page.locator(".side .open-history").click();
    await page.locator("#discardStatsToggle").click();
    await page.getByText(/^STATS-ALL-1-0/).waitFor();

    let expectedReads = ["?reason=&ltx=0&page=1"];
    const completeDuringRead = async (index, control, query, record, refreshQuery = query) => {
      const stats = heldStats = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      try {
        await page.locator(control).click();
        const timer = setTimeout(() => stats.arrived.reject(new Error("Expected held discard statistics read")), 5000);
        try { await stats.arrived.promise; } finally { clearTimeout(timer); }
        runningJobs = runningJobs.map((job, jobIndex) => jobIndex === index ? { ...job, state: "completed", active: false } : job);
        heldJobs = holdNextJobs();
        await waitForJobsRead(heldJobs);
        heldJobs.release.resolve();
        await page.locator("#notice").filter({ hasText: `丢弃源视频完成 · ${jobs[index].target}。` }).waitFor();
        expectedReads = [...expectedReads, query];
        assert.deepEqual(await reads(), expectedReads, "a completed job must not supersede a pending explicit discard statistics request");
      } finally { stats.release.resolve(); }
      await page.getByText(new RegExp(`^${record}`)).waitFor();
      expectedReads = [...expectedReads, refreshQuery];
      assert.deepEqual(await reads(), expectedReads, "the deferred refresh must use the server-accepted page and current filters");
    };
    await completeDuringRead(0, "#discardNext", "?reason=&ltx=0&page=2", "STATS-ALL-2-1");
    await completeDuringRead(1, "#onlyLtx", "?reason=&ltx=1&page=1", "STATS-LTX-1-2");
    await page.locator("#onlyLtx").uncheck();
    await page.getByText(/^STATS-ALL-1-2/).waitFor();
    expectedReads.push("?reason=&ltx=0&page=1");
    pagesInUnfilteredStats = 1;
    await completeDuringRead(2, "#discardNext", "?reason=&ltx=0&page=2", "STATS-ALL-1-3", "?reason=&ltx=0&page=1");
    assert.equal(await page.locator("#discardPage").textContent(), "1 / 1");
    console.log("Intake discard statistics keep pending pagination and filters through job completion.");
  } finally {
    heldStats?.release.resolve();
    heldJobs?.release.resolve();
    await page.close();
    runningJobs = [];
  }
}

async function verifyTaskTrayLatestActionReceipt(origin) {
  const firstFailure = { id: "0474fbab-192e-453a-8a10-a6c913303c07", code: file.code, action: "new", state: "blocked",
    active: false, source: file.path, error: "首次迁移失败", updatedAt: "2026-11-27T08:00:00.000Z" };
  const latestFailure = { ...firstFailure, error: "另一窗口的迁移重试失败", updatedAt: "2026-11-27T08:01:00.000Z" };
  jobFixture = firstFailure;
  runningJobs = [firstFailure];
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.addInitScript(() => {
      const fetchRequest = window.fetch.bind(window);
      window.fixtureTaskRuns = 0;
      window.fetch = (input, ...args) => {
        if (String(input).endsWith("/run") && args[0]?.method === "POST") window.fixtureTaskRuns++;
        return fetchRequest(input, ...args);
      };
    });
    await page.goto(`${origin}${route}`);
    const tray = page.locator("#tasks .task").filter({ hasText: file.code });
    await tray.getByText(firstFailure.error, { exact: true }).waitFor();
    const source = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await source.fill(file.path);
    await source.press("Enter");
    const row = page.locator("#queue .queue-pick").filter({ hasText: file.name });
    await row.waitFor();
    const retry = tray.getByRole("button", { name: "重试", exact: true });
    await retry.focus();
    await retry.evaluate((element) => { window.fixtureTaskRetry = element; });
    runningJobs = [latestFailure];
    await page.evaluate(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    await tray.getByText(latestFailure.error, { exact: true }).waitFor();
    assert.deepEqual(await retry.evaluate((element) => [element === window.fixtureTaskRetry, element === document.activeElement]),
      [true, true], "refreshing an unchanged task action should preserve its button and focus");

    lostRunReceipt = latestFailure;
    const exactReceipt = page.waitForResponse((response) => response.url().endsWith(`/jobs/${latestFailure.id}`));
    await retry.click();
    assert.equal((await exactReceipt).status(), 200);
    const expectedNotice = "未确认重新接单，可在执行队列查看原任务。";
    await page.waitForFunction(([expected, staleError]) => [expected, staleError].includes(document.getElementById("notice").textContent),
      [expectedNotice, latestFailure.error]);
    assert.equal(await page.locator("#notice").textContent(), expectedNotice,
      "an unchanged exact receipt must not count as acceptance of a retry started after a newer list record");
    assert.equal(await row.isVisible(), true, "an unconfirmed retry must retain its source in the queue");
    assert.deepEqual(await page.evaluate(() => {
      window.fixtureTaskRetry.click();
      return [window.fixtureTaskRetry.isConnected, window.fixtureTaskRuns];
    }), [false, 1], "a retired retry control must not submit the task again");
    console.log("Intake task tray retains its Retry button and uses the latest receipt baseline.");
  } finally {
    lostRunReceipt = null;
    runningJobs = [];
    jobFixture = null;
    await page.close();
  }
}

async function verifyQueueSurface(origin, overriddenSource) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 840 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.route("**/*", (intercepted) => {
      const url = new URL(intercepted.request().url());
      if (url.origin !== origin) return intercepted.abort();
      if (overriddenSource && url.pathname === "/modules/fanhao/file-workflows/intake.js") {
        return intercepted.fulfill({ contentType: "text/javascript", body: overriddenSource });
      }
      return intercepted.continue();
    });
    await page.goto(origin + route);
    const count = page.locator("#queueCount"), rows = page.locator("#queue .queue-row");
    const input = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const add = async (source, expected) => {
      await input.fill(source);
      await input.press("Enter");
      await count.getByText(String(expected), { exact: true }).waitFor();
    };
    let size = 0;
    for (const [folder, items] of queueSurfaceFolders) {
      size += items.length;
      await add(folder, size);
    }
    const [, active, replaced] = queueSurfaceItems;
    const comparison = page.locator("#compareTable");
    await comparison.getByText("2 分 32 秒", { exact: true }).waitFor();
    assert.deepEqual(await rows.locator(".queue-pick").evaluateAll(nodes => nodes.map(node => node.title)),
      queueSurfaceItems.map(({ path }) => path));
    const pick = rows.nth(1).locator(".queue-pick");
    const originalPick = await pick.elementHandle();
    await pick.focus();
    await page.evaluate(() => {
      const queue = document.querySelector("#queue"), rows = [...queue.children], focused = document.activeElement;
      const records = [];
      let blur = 0;
      focused.addEventListener("blur", () => blur++);
      const observer = new MutationObserver(mutations => records.push(...mutations));
      observer.observe(queue, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-current"] });
      window.__readIntakeQueueSurface = () => {
        records.push(...observer.takeRecords()); observer.disconnect();
        const added = records.flatMap(record => [...record.addedNodes]).filter(node => node.nodeType === 1);
        return { retained: rows.filter((row, index) => queue.children[index] === row).length,
          rowsAdded: added.filter(node => node.classList.contains("queue-row")).length,
          elementsAdded: added.reduce((total, node) => total + 1 + node.querySelectorAll("*").length, 0),
          selectionWrites: records.filter(record => record.attributeName === "aria-current").length,
          focus: focused === document.activeElement, blur };
      };
    });
    const start = reads.length;
    await pick.press("Enter");
    await comparison.getByText("2 分 31 秒", { exact: true }).waitFor();
    const metrics = await page.evaluate(() => __readIntakeQueueSurface());
    console.log("MEASURE intake pending queue selection", JSON.stringify(metrics));
    assert.equal(metrics.rowsAdded, 0, "unchanged pending rows must stay mounted");
    assert.deepEqual(metrics, { rowsAdded: 0, retained: size, elementsAdded: 0, selectionWrites: 2, focus: true, blur: 0 });
    assert.deepEqual(reads.slice(start).filter(({ action }) => action === "compare").map(({ body }) => [body.path, body.phase]),
      [[active.path, "index"], [active.path, "source"]]);
    assert.equal(await rows.first().getAttribute("aria-current"), "false");
    assert.equal(await page.locator('#queue .queue-row[aria-current="true"] .queue-pick').getAttribute("title"), active.path);
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")).selected), active.path);

    await page.locator("#code").fill("FIX-9999");
    await page.getByRole("button", { name: "重新匹配" }).click();
    await pick.getByText("FIX-9999", { exact: true }).waitFor();
    assert.equal(await originalPick.evaluate(node => node.isConnected && node.querySelector("strong").textContent === "FIX-9999"), true,
      "a rematched code must update the existing pick action");

    const dropping = rows.nth(2), drop = dropping.locator(".queue-drop");
    const retired = await dropping.locator(".queue-pick").elementHandle(), retiredDrop = await drop.elementHandle();
    await drop.click();
    await count.getByText(String(size - 1), { exact: true }).waitFor();
    await add(replaced.path, size);
    assert.equal(await rows.last().locator(".queue-pick").getAttribute("title"), replaced.path, "a re-added source belongs at the end");
    const beforeRetired = reads.length;
    await retired.evaluate(node => node.click());
    await retiredDrop.evaluate(node => node.click());
    assert.equal(await rows.count(), size);
    assert.equal(await page.locator('#queue .queue-row[aria-current="true"] .queue-pick').getAttribute("title"), active.path);
    assert.equal(reads.slice(beforeRetired).some(({ action }) => action === "compare"), false);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function verifyDraftStorageFailure(origin) {
  const storageKey = "fanhao.intake.wash-queue.v1";
  const page = await browser.newPage();
  const mutations = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && /\/intake\/(?:prepare|run|cancel)$/u.test(path)) mutations.push(path);
  });
  page.setDefaultTimeout(5000);
  try {
    await page.goto(`${origin}${route}`);
    await page.evaluate((key) => {
      const save = Storage.prototype.setItem, remove = Storage.prototype.removeItem;
      window.__failIntakeDraftStorage = "save";
      Storage.prototype.setItem = function (name, value) {
        if (this === sessionStorage && name === key && window.__failIntakeDraftStorage === "save") {
          throw new DOMException("Fixture quota", "QuotaExceededError");
        }
        return save.call(this, name, value);
      };
      Storage.prototype.removeItem = function (name) {
        if (this === sessionStorage && name === key && window.__failIntakeDraftStorage === "remove") {
          throw new DOMException("Fixture unavailable storage", "SecurityError");
        }
        return remove.call(this, name);
      };
    }, storageKey);
    const persisted = () => page.evaluate((key) => sessionStorage.getItem(key), storageKey);
    const fault = (kind) => page.evaluate((value) => { window.__failIntakeDraftStorage = value; }, kind);
    const input = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const alert = page.locator("#queueDraftPersistence [role=alert]");
    const retry = page.getByRole("button", { name: "重试保存草稿", exact: true });

    await input.fill(file.path);
    await input.press("Enter");
    await page.locator("#queue .queue-pick strong").getByText(file.code, { exact: true }).waitFor();
    assert.equal(await persisted(), null);
    assert.equal(await alert.isVisible(), true, "a failed draft write must be visible while the queued file remains usable");
    assert.match(await alert.textContent(), /草稿未保存.*刷新/);
    await retry.click();
    assert.equal(await alert.isVisible(), true, "another failure must retain the warning and retry action");
    await fault(null);
    await retry.click();
    assert.deepEqual(JSON.parse(await persisted()).entries.map(entry => entry.path), [file.path]);
    assert.equal(await alert.isVisible(), false);

    await fault("save");
    await page.locator("#code").fill("FIX-098");
    await page.getByRole("button", { name: "重新匹配", exact: true }).click();
    await page.locator("#queue .queue-pick strong").getByText("FIX-098", { exact: true }).waitFor();
    assert.equal(JSON.parse(await persisted()).entries[0].code, file.code);
    assert.equal(await alert.isVisible(), true);
    await fault(null);
    await retry.click();
    assert.equal(JSON.parse(await persisted()).entries[0].code, "FIX-098");
    assert.equal(await alert.isVisible(), false);

    await fault("remove");
    await page.getByRole("button", { name: `从待核对移除 ${file.name}`, exact: true }).click();
    assert.equal(await page.locator("#queueCount").textContent(), "0");
    assert.deepEqual(JSON.parse(await persisted()).entries.map(entry => entry.path), [file.path]);
    assert.equal(await alert.isVisible(), true, "removing the last row must still warn if the old storage entry would return");
    assert.match(await alert.textContent(), /旧草稿.*刷新/);
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    assert.equal(await page.locator("#restoreQueueDraft").isVisible(), false, "history return must not resurrect an unpersisted clear");
    assert.equal(await alert.isVisible(), true);
    await fault(null);
    await retry.click();
    assert.equal(await persisted(), null);
    assert.equal(await alert.isVisible(), false);

    await page.reload();
    assert.equal(await page.locator("#queueDraft").isVisible(), false);
    assert.deepEqual(mutations, [], "draft storage retries must not submit source changes from this page");
    console.log("Intake draft storage failure and explicit retry passed.");
  } finally {
    await page.close();
  }
}

async function verifyDraftSourceRevision(origin) {
  const original = { ...makeItem(88), fixtureIndexPending: true };
  const alias = { ...original, path: original.path.toLowerCase() };
  const manualCode = "FIX-089";
  const storageKey = "fanhao.intake.wash-queue.v1";
  const previousJobs = runningJobs;
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  items.set(alias.path, original);
  items.set(original.path, original);
  try {
    await page.goto(`${origin}${route}`);
    const pathInput = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const codeInput = page.locator("#code");
    await pathInput.fill(alias.path);
    await pathInput.press("Enter");
    await codeInput.waitFor();
    await codeInput.fill(manualCode);
    await page.getByRole("button", { name: "重新匹配", exact: true }).click();
    await page.locator("#queue .queue-pick strong").getByText(manualCode, { exact: true }).waitFor();
    const initialDraft = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), storageKey);

    async function reloadAndRestore(expected) {
      await page.reload();
      await page.locator("#restoreQueueDraft").click();
      await page.locator("#notice").getByText("已恢复 1 项。", { exact: true }).waitFor();
      await codeInput.waitFor();
      assert.equal(await codeInput.inputValue(), expected);
      assert.equal(await page.locator("#queueCount").textContent(), "1");
    }

    await reloadAndRestore(manualCode);
    await reloadAndRestore(manualCode);
    await page.reload();
    await page.route("**/intake/scan", (scan) => scan.fulfill({ json: { items: [{ path: alias.path,
      name: original.name, error: "测试视频此刻无法读取。" }], unmatched: [] } }), { times: 1 });
    await pathInput.fill(alias.path);
    await pathInput.press("Enter");
    await page.locator("#queue .queue-pick").getByText("测试视频此刻无法读取。", { exact: true }).waitFor();
    const savedAfterFailedScan = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), storageKey);
    assert.deepEqual(savedAfterFailedScan, initialDraft, "an unreadable scan result cannot replace a previously confirmed draft");
    await page.locator("#restoreQueueDraft").click();
    await page.locator("#notice").getByText("已恢复 1 项。", { exact: true }).waitFor();
    await codeInput.waitFor();
    assert.equal(await codeInput.inputValue(), manualCode);
    assert.equal(await page.locator("#queueCount").textContent(), "1");

    const changed = { ...original, signature: [1, original.size, original.size, 1795766465000] };
    items.set(original.path, changed);
    items.set(alias.path, changed);
    await reloadAndRestore(original.code);
    assert.deepEqual(initialDraft.entries[0].signature, scanSignature(original));

    const legacyDraft = { ...initialDraft, entries: [{ ...initialDraft.entries[0], signature: undefined }] };
    await page.evaluate(([key, draft]) => sessionStorage.setItem(key, JSON.stringify(draft)), [storageKey, legacyDraft]);
    await reloadAndRestore(original.code);

    await page.evaluate(([key, draft]) => sessionStorage.setItem(key, JSON.stringify(draft)), [storageKey, initialDraft]);
    items.set(original.path, original);
    await page.route("**/intake/scan", async (heldScan) => {
      const response = await heldScan.fetch();
      items.set(original.path, changed);
      await heldScan.fulfill({ response });
    }, { times: 1 });
    const compare = page.waitForRequest((request) => request.url().endsWith("/intake/compare") && request.postDataJSON().phase === "index");
    await reloadAndRestore(original.code);
    assert.deepEqual((await compare).postDataJSON().draftCodeSignature, scanSignature(original));

    await page.evaluate(([key, draft]) => sessionStorage.setItem(key, JSON.stringify(draft)), [storageKey, initialDraft]);
    items.set(original.path, original);
    let replaceOnSource = true;
    await page.route("**/intake/compare", async (intercepted) => {
      if (replaceOnSource && intercepted.request().postDataJSON().phase === "source") {
        replaceOnSource = false;
        items.set(original.path, changed);
      }
      await intercepted.continue();
    });
    await page.reload();
    await page.locator("#restoreQueueDraft").click();
    await page.waitForFunction(() => !document.getElementById("actionHint").textContent.includes("正在读取源视频参数")
      && !document.getElementById("compareBody").hidden);
    assert.ok(await page.locator("#addNew").isDisabled(), "a source replaced between the two comparison phases must not be actionable with the old code");
    await page.locator("#notice").getByText("源视频已改变，请从待核对列表重新选择此视频。", { exact: true }).waitFor();
    await page.locator("#queue .queue-pick").click();
    await page.waitForFunction((expected) => document.getElementById("code").value === expected
      && !document.getElementById("addNew").disabled, original.code);

    const save = (draft = initialDraft) => page.evaluate(([key, value]) => sessionStorage.setItem(key, JSON.stringify(value)), [storageKey, draft]);
    const scanDirectly = async (scanPath, file, draft, expected) => {
      await save(draft);
      items.set(scanPath, { ...file, path: scanPath });
      await page.reload();
      await page.locator("#restoreQueueDraft").waitFor();
      const beforeScan = reads.length;
      const checked = page.waitForRequest((request) => request.url().endsWith("/intake/compare") && request.postDataJSON().phase === "index");
      await pathInput.fill(scanPath);
      await pathInput.press("Enter");
      const body = (await checked).postDataJSON();
      await codeInput.waitFor();
      assert.equal(await codeInput.inputValue(), expected, "direct scanning must preserve the draft code only for the same file signature");
      assert.equal(body.path, scanPath);
      assert.equal(await page.locator("#queueCount").textContent(), "1");
      assert.deepEqual(body.draftCodeSignature, expected === manualCode ? scanSignature(original) : undefined);
      assert.ok(!reads.slice(beforeScan).some(({ action, body }) => action === "subtitle-download-direct" && body.code === manualCode),
        "the restored draft code cannot authorize automatic subtitle writing");
    };
    await scanDirectly(original.path, original, initialDraft, manualCode);
    await scanDirectly(alias.path, alias, initialDraft, manualCode);
    await scanDirectly(alias.path, changed, initialDraft, original.code);
    await scanDirectly(alias.path, alias, legacyDraft, original.code);

    const occupied = { id: "fixture-active-draft-revision", action: "new", code: original.code,
      state: "queued", active: true, position: 1, source: original.path };
    await save();
    runningJobs = [occupied];
    await page.reload();
    await page.locator("#tasks").getByText(`${original.code} · 新番号入库`, { exact: true }).waitFor();
    await pathInput.fill(alias.path);
    await pathInput.press("Enter");
    await page.locator("#notice").getByText(`${original.code} 已在执行队列。`, { exact: true }).waitFor();
    assert.equal(await page.locator("#queueCount").textContent(), "0");
    assert.deepEqual(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), storageKey), initialDraft);
    runningJobs = previousJobs;

    await page.route("**/intake/subtitle-source", (request) => request.fulfill({ json: { code: original.code,
      source: { path: alias.path, name: alias.name, subtitles: [] } } }));
    await page.goto(`${origin}${route}?mode=subtitle`);
    items.set(alias.path, { ...alias, signature: scanSignature(original) });
    await page.locator("#libraryLocalFiles > summary").click();
    const subtitleSource = page.waitForRequest((request) => request.url().endsWith("/intake/subtitle-source"));
    await pathInput.fill(alias.path);
    await pathInput.press("Enter");
    assert.equal((await subtitleSource).postDataJSON().code, original.code, "subtitle mode keeps its own scan code");
    await page.locator("#subtitleVideoName").getByText(alias.name, { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), storageKey), initialDraft);
    console.log("Intake draft retains a manual code only for the file revision confirmed by the user.");
  } finally {
    runningJobs = previousJobs;
    items.delete(alias.path);
    items.delete(original.path);
    await page.close();
  }
}

async function verifyBoundDraftDirectScan(origin) {
  const original = makeItem(95);
  const alias = { ...original, path: original.path.toLowerCase() };
  const job = { id: "86205782-aa8c-4d25-9b18-c28c2dbef525", action: "new", source: original.path, code: "FIX-096" };
  const storageKey = "fanhao.intake.wash-queue.v1";
  const draft = { selected: original.path, entries: [{ path: original.path, code: job.code, size: original.size,
    signature: scanSignature(original), packageFolder: "", jobId: job.id }] };
  const page = await browser.newPage();
  const delayedReceipt = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  page.setDefaultTimeout(5000);
  items.set(original.path, original);
  items.set(alias.path, alias);
  try {
    let listed = [], exactStatus = 503, exactBody = { error: "测试原任务暂不可读。" }, receiptReads = 0, holdNextReceipt = false;
    await page.addInitScript(([key, value]) => sessionStorage.setItem(key, JSON.stringify(value)), [storageKey, draft]);
    await page.route("**/intake/jobs", (route) => route.fulfill({ json: { jobs: listed } }));
    await page.route(`**/intake/jobs/${job.id}`, async (route) => {
      receiptReads++;
      const receipt = { status: exactStatus, json: exactBody };
      if (holdNextReceipt) {
        holdNextReceipt = false;
        delayedReceipt.arrived.resolve();
        await delayedReceipt.release.promise;
      }
      return route.fulfill(receipt);
    });
    await page.goto(`${origin}${route}`);
    const input = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const saved = () => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), storageKey);
    const rows = () => page.locator("#queueCount").textContent();
    const scan = async (notice) => {
      const scanned = page.waitForResponse((response) => response.url().endsWith("/intake/scan"));
      await input.fill(alias.path);
      await input.press("Enter");
      await (await scanned).finished();
      await page.locator("#notice").getByText(notice).waitFor();
    };
    await scan(/^识别 1 项/);
    assert.deepEqual({ count: await rows(), saved: await saved() }, { count: "0", saved: draft },
      "an omitted job with an unavailable exact receipt must keep its bound draft and source out of review");
    assert.equal(receiptReads, 1);
    await page.locator("#notice").getByText(/仍需核对原任务.*恢复待核对清单/).waitFor();

    exactStatus = 404;
    exactBody = { error: "迁移记录不存在" };
    await scan("识别 1 项。");
    await page.locator("#code").waitFor();
    assert.equal(await page.locator("#code").inputValue(), job.code, "an exact missing task releases the draft and its confirmed code");
    assert.equal(await rows(), "1");
    assert.deepEqual((await saved()).entries.map(({ jobId, code, signature }) => [jobId, code, signature]), [["", job.code, scanSignature(original)]]);
    assert.equal(receiptReads, 2);

    for (const state of ["blocked", "completed", "prepared"]) {
      exactStatus = 200;
      exactBody = { ...job, state, active: false, target: "X:\\FixtureLibrary\\FIX-096.mp4" };
      await page.reload();
      const notice = state === "blocked" ? /仍需核对原任务/ : state === "completed" ? /原任务已完成/ : "识别 1 项。";
      await scan(notice);
      if (state === "prepared") {
        await page.locator("#code").waitFor();
        assert.equal(await page.locator("#code").inputValue(), job.code);
        assert.equal((await saved()).entries[0].jobId, "");
      } else {
        assert.equal(await rows(), "0", "an owning task does not put its source back in review");
        assert.deepEqual(await saved(), state === "completed" ? null : draft);
      }
    }
    assert.equal(receiptReads, 5);

    listed = [{ ...job, state: "queued", active: true, position: 1 }];
    await page.reload();
    await page.locator("#tasks").getByText(`${job.code} · 新番号入库`, { exact: true }).waitFor();
    await scan(`${original.code} 已在执行队列。`);
    assert.equal(await rows(), "0");
    assert.deepEqual(await saved(), draft);
    assert.equal(receiptReads, 5, "already listed active tasks avoid an extra exact read");

    listed = [];
    const bulkPath = "X:\\Fixture\\BoundDownloads";
    const bulk = Array.from({ length: 6 }, (_, index) => ({ ...makeItem(400 + index, bulkPath),
      jobId: `86205782-aa8c-4d25-9b18-c28c2dbef72${index}` }));
    const bulkIds = new Set(bulk.map(({ jobId }) => jobId));
    let inFlight = 0, peak = 0, bulkReads = 0;
    await page.route("**/intake/jobs/*", async (route) => {
      if (!bulkIds.has(new URL(route.request().url()).pathname.split("/").at(-1))) return route.fallback();
      inFlight++;
      bulkReads++;
      peak = Math.max(peak, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 80));
        await route.fulfill({ status: 503, json: { error: "测试原任务暂不可读。" } });
      } finally { inFlight--; }
    });
    await page.route("**/intake/scan", (route) => route.request().postDataJSON().path === bulkPath
      ? route.fulfill({ json: { items: bulk, unmatched: [] } }) : route.continue());
    await page.evaluate(([key, entries]) => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      sessionStorage.setItem(key, JSON.stringify({ entries, selected: "" }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    }, [storageKey, bulk]);
    await page.locator("#bench[data-view=drop]").waitFor();
    await input.fill(bulkPath);
    await input.press("Enter");
    await page.locator("#notice").getByText(/^识别 6 项.*6 项仍需核对原任务/).waitFor();
    assert.equal(bulkReads, bulk.length);
    assert.equal(peak, 3, "direct scan receipt reads use the same three-way limit as draft restore");

    listed = [];
    exactStatus = 503;
    exactBody = { error: "测试原任务暂不可读。" };
    const ambiguous = "X:\\Fixture\\AmbiguousDraftCandidate";
    await page.route("**/intake/scan", (route) => route.request().postDataJSON().path === ambiguous
      ? route.fulfill({ json: { items: [], unmatched: [{ name: alias.name, candidates: [alias.path] }] } })
      : route.continue());
    await page.reload();
    await input.fill(ambiguous);
    await input.press("Enter");
    const candidate = page.locator("#unmatched").getByRole("button", { name: alias.path, exact: true });
    await candidate.click();
    await page.locator("#notice").getByText(/仍需核对原任务/).waitFor();
    assert.equal(await candidate.isVisible(), true, "temporarily unavailable exact receipts must keep the candidate available for retry");
    assert.equal(await candidate.isEnabled(), true);
    exactStatus = 200;
    exactBody = { ...job, state: "completed", active: false };
    await candidate.click();
    await page.locator("#notice").getByText(/原任务已完成/).waitFor();
    await candidate.waitFor({ state: "detached" });
    assert.equal(await saved(), null);

    await page.reload();
    exactStatus = 404;
    exactBody = { error: "迁移记录不存在" };
    holdNextReceipt = true;
    await input.fill(original.path);
    await input.press("Enter");
    await waitForJobsRead(delayedReceipt, "the original scan's exact receipt");
    exactStatus = 200;
    exactBody = { ...job, state: "completed", active: false };
    await scan(/原任务已完成/);
    const obsolete = page.waitForResponse((response) => response.url().endsWith(`/intake/jobs/${job.id}`) && response.status() === 404);
    delayedReceipt.release.resolve();
    await (await obsolete).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await rows(), "0", "an earlier path alias scan cannot apply a delayed release after a newer completed receipt");
    assert.equal(await saved(), null);
    assert.match(await page.locator("#notice").textContent(), /原任务已完成/);
    console.log("Direct intake scans honor bound draft receipts before placing the source back in review.");
  } finally {
    delayedReceipt.release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    items.delete(original.path);
    items.delete(alias.path);
    await page.close();
  }
}

async function verifyLiveStandaloneRevision(origin) {
  const selected = { ...makeItem(90), fixtureIndexPending: true };
  const other = { ...makeItem(91), fixtureIndexPending: true };
  const folder = "X:\\Fixture\\LiveRecheck";
  const selectedManualCode = "FIX-092", otherManualCode = "FIX-093";
  const withRevision = (item, revision, fixtureDuration) => ({ ...item, fixtureDuration,
    signature: [1, item.size, item.size, 1795766460000 + revision] });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  for (const item of [selected, other]) items.set(item.path, item);
  try {
    await page.route("**/intake/scan", (route) => route.request().postDataJSON().path === folder
      ? route.fulfill({ json: { items: [selected, other].map(({ path }) => {
        const item = items.get(path);
        return { ...item, signature: scanSignature(item) };
      }), unmatched: [] } }) : route.continue());
    await page.goto(`${origin}${route}`);
    const field = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const code = page.locator("#code");
    const row = (item) => page.locator("#queue .queue-pick").filter({ hasText: item.name });
    async function scan(path) {
      await field.fill(path);
      await field.press("Enter");
    }
    async function rematch(item, value) {
      await row(item).click();
      await code.fill(value);
      await page.getByRole("button", { name: "重新匹配", exact: true }).click();
      await row(item).getByText(value, { exact: true }).waitFor();
      await page.waitForFunction(() => !document.getElementById("addNew").disabled);
    }

    for (const item of [selected, other]) {
      await scan(item.path);
      await row(item).waitFor();
    }
    await rematch(other, otherManualCode);
    await rematch(selected, selectedManualCode);
    await page.locator("#tagU").check();

    const scanFolder = async () => {
      const response = page.waitForResponse((response) => response.url().endsWith("/intake/scan")
        && response.request().postDataJSON().path === folder);
      await scan(folder);
      await (await response).finished();
      await page.locator("#notice").getByText("识别 2 项。", { exact: true }).waitFor();
    };
    await scanFolder();
    assert.equal(await code.inputValue(), selectedManualCode);
    assert.equal(await row(other).locator("strong").textContent(), otherManualCode);
    assert.ok(await page.locator("#tagU").isChecked());

    items.set(selected.path, withRevision(selected, 5000, 120));
    items.set(other.path, withRevision(other, 6000, 150));
    await scanFolder();
    assert.equal(await row(other).locator("strong").textContent(), other.code, "a folder rescan must retire the old code of a replaced nonselected video");
    await page.locator("#compareTable").getByText("2 分 0 秒", { exact: true }).waitFor();
    assert.equal(await code.inputValue(), selected.code, "a folder rescan must refresh the selected video with its currently identified code");
    assert.equal(await page.locator("#queueCount").textContent(), "2");
    assert.equal(await page.locator("#tagU").isChecked(), false, "tags from the obsolete work must not carry onto the replacement");

    await rematch(selected, selectedManualCode);
    const jobId = "a89585e6-ae54-47c4-8843-35c765f64445";
    const draft = { path: selected.path, code: selectedManualCode, size: selected.size, signature: scanSignature(items.get(selected.path)),
      jobId, requeueAfterCancellation: true };
    await page.route(`**/jobs/${jobId}?cancelReceipt=1`, (route) => route.fulfill({ json: { id: jobId, cancelled: true } }));
    await page.evaluate((entry) => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify({ entries: [entry], selected: entry.path }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    }, draft);
    items.set(selected.path, withRevision(selected, 10000, 180));
    await page.locator("#restoreQueueDraft").click();
    await page.locator("#queueDraft").waitFor({ state: "hidden" });
    assert.equal(await row(selected).locator("strong").textContent(), selected.code, "a completed cancellation restore must recheck an already queued source version");
    await page.locator("#compareTable").getByText("3 分 0 秒", { exact: true }).waitFor();
    assert.equal(await code.inputValue(), selected.code);
    assert.equal(await page.locator("#queueCount").textContent(), "2");
    console.log("Intake live rescans and cancellation restores refresh replaced same-size sources, including unselected rows.");
  } finally {
    items.delete(selected.path);
    items.delete(other.path);
    await page.close();
  }
}

async function verifyCancelledSourceRevision(origin) {
  const original = { ...makeItem(161), fixtureIndexPending: true };
  const other = { ...makeItem(164), fixtureIndexPending: true };
  const manualCode = "FIX-162";
  const previousFixture = jobFixture;
  for (const state of ["changed", "unchanged", "changed-exact-receipt", "deferred-unchanged", "deferred-legacy-receipt"]) {
    const changed = state.startsWith("changed"), deferred = state.startsWith("deferred"), legacy = state.endsWith("legacy-receipt");
    const current = changed ? { ...original, signature: [1, original.size, original.size, 1795766466000] } : original;
    const blocked = { id: "5e842ee2-1988-4606-9fa0-61d5212022b2", action: "new", state: "blocked", active: false,
      source: original.path, code: manualCode, sourceSignature: legacy ? undefined : scanSignature(original), items: [] };
    jobFixture = blocked;
    runningJobs = [blocked];
    if (state === "changed-exact-receipt") lostCancel = "deleted";
    items.set(current.path, current);
    items.set(other.path, other);
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
      await page.goto(`${origin}${route}`);
      const selectedCode = () => page.locator("#code").inputValue();
      const actionable = (expected) => page.waitForFunction((value) => !document.getElementById("compareBody").hidden
        && !document.getElementById("addNew").disabled && (!value || document.getElementById("code").value === value), expected);
      const row = (item) => page.locator("#queue .queue-pick").filter({ hasText: item.name });
      if (deferred) {
        const field = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
        await field.fill(other.path);
        await field.press("Enter");
        await actionable(other.code);
        assert.equal(await selectedCode(), other.code);
      }
      const before = reads.length;
      const expected = !changed && !legacy ? manualCode : current.code;
      await page.locator("#tasks").getByRole("button", { name: "放弃并重新核对", exact: true }).click();
      if (deferred) {
        await row(current).getByText("待确认番号", { exact: true }).waitFor();
        assert.equal(await selectedCode(), other.code, "requeueing must leave the other source selected");
        const draft = await page.evaluate((path) => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1"))
          .entries.find((entry) => entry.path === path), current.path);
        assert.equal(draft.code, legacy ? "" : manualCode);
        assert.deepEqual(draft.signature, blocked.sourceSignature);
        await page.reload();
        await page.locator("#restoreQueueDraft").click();
        await row(current).getByText(expected, { exact: true }).waitFor();
        await actionable(other.code);
        assert.equal(await selectedCode(), other.code);
        await row(current).click();
      }
      await actionable(deferred ? expected : undefined);
      assert.equal(await selectedCode(), expected, `cancellation review must use the right code for ${state}`);
      assert.equal(await row(current).locator("strong").textContent(), expected);
      const index = reads.slice(before).find(({ action, body }) => action === "compare" && body.phase === "index" && body.path === current.path);
      assert.deepEqual(index.body.draftCodeSignature, blocked.sourceSignature);
      assert.deepEqual(reads.slice(before).filter(({ action }) => action === "prepare" || action === "run"), []);
    } finally {
      items.delete(current.path);
      items.delete(other.path);
      runningJobs = [];
      lostCancel = "";
      cancelReceipt = undefined;
      jobFixture = previousFixture;
      await page.close();
    }
  }
  console.log("Intake confirmed cancellation carries a manual code forward only for the same source revision.");
}

async function verifyCancelledDraftSourceCode(origin) {
  const original = { ...makeItem(167), fixtureIndexPending: true };
  const reviewedCode = "FIX-168";
  const previousFixture = jobFixture, previousJobs = runningJobs;
  for (const mode of ["same", "different-version", "different-path", "legacy"]) {
    const current = mode === "different-version" ? { ...original, signature: [1, original.size, original.size, 1795766473000] } : original;
    const job = { id: "b79585e6-ae54-47c4-8843-35c765f65856", action: "new", state: "blocked", active: false,
      source: original.path, code: reviewedCode, sourceSignature: mode === "legacy" ? undefined : scanSignature(original), items: [] };
    jobFixture = job;
    runningJobs = [job];
    items.set(current.path, current);
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const gate = { arrived: Promise.withResolvers(), release: Promise.withResolvers(), applied: Promise.withResolvers() };
    try {
      await page.goto(`${origin}${route}`);
      holdCancellation = gate;
      lostCancel = "deleted";
      await page.locator("#tasks").getByRole("button", { name: "放弃并重新核对", exact: true }).click();
      await waitForJobsRead(gate, "cancellation before reload");
      await page.reload();
      const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")).entries[0]);
      assert.equal(saved.code, reviewedCode);
      assert.equal(saved.signature, undefined, "there is no reviewed queue row to provide an identity before the receipt");
      assert.equal(saved.requeueAfterCancellation, true);

      gate.release.resolve();
      await gate.applied.promise;
      if (mode === "different-path") cancelReceipt = { ...cancelReceipt, source: active.path };
      if (mode === "legacy") cancelReceipt = { ...cancelReceipt, sourceSignature: scanSignature(original) };
      const exact = page.waitForResponse((response) => response.url().endsWith(`/jobs/${job.id}?cancelReceipt=1`));
      await page.locator("#restoreQueueDraft").click();
      assert.equal((await (await exact).json()).cancelled, true);
      await page.locator("#queueDraft").waitFor({ state: "hidden" });
      const expected = mode === "same" ? reviewedCode : original.code;
      assert.equal(await page.locator("#queue .queue-pick strong").textContent(), expected,
        `a cancellation draft must use the proved code for ${mode}`);
      await page.waitForFunction((code) => !document.getElementById("compareBody").hidden
        && document.getElementById("code").value === code, expected);
      assert.equal(await page.locator("#queueCount").textContent(), "1");
    } finally {
      gate.release.resolve();
      holdCancellation = null;
      lostCancel = "";
      cancelReceipt = undefined;
      items.delete(current.path);
      jobFixture = previousFixture;
      runningJobs = previousJobs;
      await page.close();
    }
  }
  console.log("Intake cancellation drafts use the exact receipt to restore a same-version manual code.");
}

async function verifyTerminalBeforeSubmitResponse(origin) {
  const accepted = { id: "a89585e6-ae54-47c4-8843-35c765f64856", action: "new", state: "queued", active: true, position: 1,
    source: file.path, code: file.code, target: "X:\\FixtureLibrary\\FIX-001.mp4", items: [],
    createdAt: "2026-11-26T08:00:00.000Z", updatedAt: "2026-11-26T08:00:01.000Z" };
  const terminal = { ...accepted, state: "completed", active: false, position: 0, updatedAt: "2026-11-26T08:00:02.000Z" };
  const previousFixture = jobFixture, previousJobs = runningJobs;
  jobFixture = accepted;
  runningJobs = [];
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  try {
    let submissions = 0;
    await page.route(`**/intake/jobs/${accepted.id}/run`, async (intercepted) => {
      submissions++;
      held.arrived.resolve();
      await held.release.promise;
      await intercepted.fulfill({ status: 202, json: accepted });
    });
    await page.goto(`${origin}${route}`);
    const field = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const pending = (item) => page.locator("#queue .queue-pick").filter({ hasText: item.name });
    for (const item of [file, active]) {
      await field.fill(item.path);
      await field.press("Enter");
      await pending(item).waitFor();
    }
    await page.locator("#addNew").click();
    await page.getByRole("button", { name: "确认提交", exact: true }).click();
    await waitForJobsRead(held, "the held submission response");
    await page.locator("#actionHint").getByText("正在确认任务提交状态。", { exact: true }).waitFor();
    await pending(active).click();
    await page.waitForFunction((code) => document.getElementById("code").value === code, active.code);

    const listed = page.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
    runningJobs = [terminal];
    await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
    assert.deepEqual((await (await listed).json()).jobs, [terminal]);
    const render = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await render();
    assert.equal(await page.locator("#doneCount").textContent(), "本次完成 1",
      "a definitive list receipt settles the submission while its original POST response is still pending");
    assert.equal(await pending(file).count(), 0);
    assert.equal(await page.locator("#code").inputValue(), active.code);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("fanhao.intake.detached-submissions.v1")), null);

    const delivered = page.waitForResponse((response) => response.url().endsWith(`/intake/jobs/${accepted.id}/run`));
    held.release.resolve();
    assert.equal((await (await delivered).json()).state, "queued");
    await render();
    assert.equal(await page.locator("#doneCount").textContent(), "本次完成 1", "the delayed queued reply cannot regress or duplicate completion");
    assert.equal(await page.locator("#tasksPanel").isVisible(), false);
    assert.equal(await page.locator("#queueCount").textContent(), "1");
    assert.equal(submissions, 1);
    console.log("Intake terminal jobs list receipts settle in-flight submissions without accepting a delayed active reply.");
  } finally {
    held.release.resolve();
    jobFixture = previousFixture;
    runningJobs = previousJobs;
    await page.close();
  }
}

async function verifyReplacementRefreshesTarget(origin) {
  const selectedSource = makeItem(165);
  const libraryFile = (id, name, partIds) => ({ id, name, partIds, path: `X:\\FixtureLibrary\\${name}`,
    size: 200 + id, available: true, signature: [1, id, 200 + id, 1795766460000],
    probe: { width: 1920, height: 1080, duration: 90 } });
  const first = libraryFile(1651, "FIX-165-CD1.mp4", [1651, 1652]);
  const second = libraryFile(1652, "FIX-165-CD2.mp4", [1651, 1652]);
  const replacement = libraryFile(1653, "FIX-165-LTX.mp4");
  const working = { id: "fixture-replace-other-source", action: "replace", code: selectedSource.code,
    state: "working", active: true, source: selectedSource.path.replace(".mp4", " (1).mp4"),
    old: first.path, oldPaths: [first.path, second.path.toLowerCase()], target: replacement.path, items: [],
    createdAt: "2026-11-26T08:00:00.000Z", updatedAt: "2026-11-26T08:00:01.000Z" };
  const completed = { ...working, state: "completed", active: false, updatedAt: "2026-11-26T08:00:02.000Z" };
  items.set(selectedSource.path, selectedSource);
  try {
    for (const knownActive of [true, false]) {
      let job = knownActive ? working : null;
      const gate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      try {
        await page.route("**/intake/jobs", (route) => route.fulfill({ json: { jobs: job ? [job] : [] } }));
        await page.route("**/intake/compare", async (route) => {
          const original = await route.fetch();
          const data = await original.json();
          if (route.request().postDataJSON().phase !== "source") {
            data.files = job === completed ? [replacement] : [first, second];
            if (job === completed) {
              gate.arrived.resolve();
              await gate.release.promise;
            }
          }
          await route.fulfill({ response: original, json: data });
        });
        const initial = page.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
        await page.goto(origin + route);
        await initial;
        const field = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
        await field.fill(selectedSource.path);
        await field.press("Enter");
        const replace = page.locator("#replace");
        await page.locator("#replace:enabled").waitFor();
        await page.locator("#versions label").filter({ hasText: second.name }).getByRole("radio").check();
        const target = page.locator("#compareTable");
        await target.getByText(second.path, { exact: true }).waitFor();

        const listed = page.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
        job = completed;
        await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
        assert.deepEqual((await (await listed).json()).jobs, [completed]);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await replace.isDisabled(), true,
          "a completed replacement from another source must disable stale multipart target actions before refreshing");
        await waitForJobsRead(gate, "the updated replacement comparison");
        gate.release.resolve();
        await target.getByText(replacement.path, { exact: true }).waitFor();
        await page.locator("#replace:enabled").waitFor();
        assert.equal(await target.getByText(second.path, { exact: true }).count(), 0);
        assert.equal(await target.getByText(selectedSource.path, { exact: true }).count(), 1);
        assert.equal(await page.locator("#code").inputValue(), selectedSource.code);
        assert.equal(await page.locator("#queueCount").textContent(), "1");
      } finally {
        gate.release.resolve();
        await page.close();
      }
    }
  } finally { items.delete(selectedSource.path); }
  console.log("Intake completed replacement receipts refresh stale multipart targets for another selected source.");
}

async function verifyRetryLibraryDetails(origin) {
  const source = makeItem(166), other = makeItem(169);
  const target = { id: 1661, name: "FIX-166-Library.mp4", path: "X:\\FixtureLibrary\\FIX-166-Library.mp4",
    size: 300, signature: [1, 1661, 300, 1795766460000], available: true,
    probe: { width: 1920, height: 1080, duration: 90 } };
  const failure = "测试馆藏文件暂时不可读。";
  const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  const compares = [];
  let failLibrary = false, holdLibrary = false;
  for (const item of [source, other]) items.set(item.path, item);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.addInitScript(() => {
      const original = window.fetch;
      window.fetch = (url, options) => original(url, String(url).endsWith("/intake/compare")
        && JSON.parse(options?.body || "{}").phase === "library" ? { ...options, signal: undefined } : options);
    });
    await page.route("**/intake/compare", async (route) => {
      const { phase, path } = route.request().postDataJSON();
      compares.push({ phase, path });
      if (path === source.path && phase === "library" && failLibrary) {
        failLibrary = false;
        await route.fulfill({ status: 503, json: { error: failure } });
        return;
      }
      const original = await route.fetch();
      const data = await original.json();
      if (path === source.path && phase !== "source") {
        data.files = [phase === "index" ? { ...target, available: undefined, probePending: true } : target];
        if (phase === "library" && holdLibrary) {
          held.arrived.resolve();
          await held.release.promise;
        }
      }
      await route.fulfill({ response: original, json: data });
    });
    await page.goto(origin + route);
    const field = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const row = (item) => page.locator("#queue .queue-pick").filter({ hasText: item.name });
    for (const item of [source, other]) {
      await field.fill(item.path);
      await field.press("Enter");
      await row(item).waitFor();
    }
    const notice = page.locator("#notice");
    await page.locator("#replace:enabled").waitFor();
    failLibrary = true;
    await row(source).click();
    await notice.getByText(failure, { exact: true }).waitFor();
    assert.equal(await page.locator("#replace").isDisabled(), true);
    const tags = [page.locator("#tagU"), page.locator("#tagC")];
    for (const tag of tags) await tag.check();
    const before = compares.length;
    const retry = page.getByRole("button", { name: "重试馆藏对照", exact: true });
    const rematch = page.getByRole("button", { name: "重新匹配", exact: true });
    await (await retry.isVisible() ? retry : rematch).click();
    await page.locator("#replace:enabled").waitFor();
    assert.deepEqual(await Promise.all(tags.map((tag) => tag.isChecked())), [true, true],
      "recovering a temporary library error must retain manual intake marks on the unchanged source");
    assert.deepEqual(compares.slice(before), [{ phase: "library", path: source.path }],
      "retrying the failed library phase does not reselect or reprobe the source");
    assert.equal(await notice.isVisible(), false);
    assert.equal(await page.locator("#code").inputValue(), source.code);

    failLibrary = true;
    await row(source).click();
    await notice.getByText(failure, { exact: true }).waitFor();
    holdLibrary = true;
    await retry.click();
    await waitForJobsRead(held, "the held library retry");
    await row(other).click();
    await page.locator("#compareTable").getByText(other.path, { exact: true }).waitFor();
    const delivered = page.waitForResponse((response) => response.url().endsWith("/intake/compare")
      && response.request().postDataJSON().phase === "library");
    held.release.resolve();
    await (await delivered).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator("#code").inputValue(), other.code);
    assert.equal(await page.locator("#compareTable").getByText(target.path, { exact: true }).count(), 0,
      "a late retry must not restore the previous source's library target");
  } finally {
    held.release.resolve();
    for (const item of [source, other]) items.delete(item.path);
    await page.close();
  }
  console.log("Intake retries a failed library detail read without clearing the reviewed marks or retaking source selection.");
}

async function verifyLibraryRetryRefreshOrder(origin) {
  for (const startsWithRetry of [true, false]) await verifyLibraryRefreshSupersedesRead(origin, startsWithRetry);
  console.log("Intake keeps library recovery available after a mark refresh supersedes older library reads.");
}

async function verifyLibraryRefreshSupersedesRead(origin, startsWithRetry) {
  const source = makeItem(171);
  const target = { id: 1711, name: "FIX-171-Library.mp4", path: "X:\\FixtureLibrary\\FIX-171-Library.mp4",
    signature: [1, 1711, 300, 1795766460000], size: 300, available: true,
    probe: { width: 1920, height: 1080, duration: 90 } };
  const renamed = { ...target, name: "FIX-171-Library-LTX.mp4", path: "X:\\FixtureLibrary\\FIX-171-Library-LTX.mp4" };
  const job = { id: "fixture-library-retry-mark", action: "mark", code: source.code, source: target.path, target: renamed.path,
    state: "completed", active: false, updatedAt: "2026-11-26T08:00:02.000Z", items: [] };
  const oldRetry = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  const refresh = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  items.set(source.path, source);
  try {
    let marked = false, libraryReads = 0, fullReads = 0;
    const responseFor = (phase) => page.waitForResponse((response) => response.url().endsWith("/intake/compare")
      && response.request().postDataJSON().phase === phase);
    await page.route("**/intake/jobs", (route) => route.fulfill({ json: { jobs: marked ? [job] : [] } }));
    await page.route("**/intake/compare", async (route) => {
      const { phase } = route.request().postDataJSON();
      if (phase === "library" && ++libraryReads === 1 && startsWithRetry) {
        await route.fulfill({ status: 503, json: { error: "测试初始馆藏详情不可读。" } });
        return;
      }
      if (phase === undefined && ++fullReads === 1) {
        refresh.arrived.resolve();
        await refresh.release.promise;
        await route.fulfill({ status: 503, json: { error: "测试重命名后刷新暂时失败。" } });
        return;
      }
      const original = await route.fetch();
      const data = await original.json();
      if (phase === "index") data.files = [{ ...target, available: undefined, probePending: true }];
      if (phase === undefined) {
        data.files = [renamed];
        if (!startsWithRetry) data.source.signature = [1, source.size + 1, source.size, 1795766460000];
      }
      if (phase === "library") {
        data.files = [marked ? renamed : target];
        if (libraryReads === (startsWithRetry ? 2 : 1)) {
          oldRetry.arrived.resolve();
          await oldRetry.release.promise;
        }
      }
      await route.fulfill({ response: original, json: data });
    });
    const initial = page.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
    await page.goto(origin + route);
    await initial;
    const field = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await field.fill(source.path);
    await field.press("Enter");
    const retry = page.getByRole("button", { name: "重试馆藏对照", exact: true });
    if (startsWithRetry) await retry.click();
    await waitForJobsRead(oldRetry, "the older library read before the mark receipt");
    marked = true;
    await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
    await waitForJobsRead(refresh, "the newer automatic library refresh");
    const autoReply = responseFor(undefined);
    refresh.release.resolve();
    assert.equal((await autoReply).status(), 503);
    const oldReply = responseFor("library");
    oldRetry.release.resolve();
    await (await oldReply).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator("#replace").isDisabled(), true, "the renamed result must be checked before re-enabling replacement");
    assert.equal(await retry.isEnabled({ timeout: 1000 }).catch(() => false), true, startsWithRetry
      ? "an older library retry cannot clear the recovery entry after a newer refresh fails"
      : "a newer refresh that supersedes the first library read must expose recovery if it fails");

    await retry.click();
    await page.locator("#compareTable").getByText(renamed.path, { exact: true }).waitFor();
    if (startsWithRetry) await page.locator("#replace:enabled").waitFor();
    else {
      await page.locator("#notice").getByText("源视频已改变，请从待核对列表重新选择此视频。", { exact: true }).waitFor();
      assert.equal(await page.locator("#replace").isDisabled(), true, "a successful library refresh cannot authorize a changed source");
    }
    assert.equal(await page.locator("#code").inputValue(), source.code);
    assert.equal(libraryReads, startsWithRetry ? 2 : 1);
    assert.equal(fullReads, 2, "retrying a superseding full refresh keeps its source identity check");
  } finally {
    oldRetry.release.resolve();
    refresh.release.resolve();
    items.delete(source.path);
    await page.close();
  }
}

async function verifyIntakeQueueDraft(origin) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 840 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (url, options = {}) => {
      if (window.__ignoreJobsAbort && options.method === undefined && String(url).endsWith("/intake/jobs")) {
        return nativeFetch(url, { ...options, signal: undefined });
      }
      return nativeFetch(url, options);
    };
  });
  await page.route("**/*", (intercepted) => intercepted.request().url().startsWith(`${origin}/`) ? intercepted.continue() : intercepted.abort());
  await page.goto(`${origin}${route}`);
  const queued = (item) => page.locator("#queue .queue-pick").filter({ hasText: item.name });
  async function add(item, inputPath = item.path) {
    const input = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await input.fill(inputPath);
    await input.press("Enter");
    await queued(item).waitFor();
  }
  await add(file);
  await page.locator("#codeForm").waitFor();
  await page.locator("#code").fill("FIX-011");
  await page.getByRole("button", { name: "重新匹配" }).click();
  await queued(file).getByText("FIX-011", { exact: true }).waitFor();
  await add(bundle, folder);
  await add(active);
  await add(unavailable);
  await queued(bundle).click();
  await page.locator("#compareTable").getByText("下载包", { exact: true }).waitFor();
  assert.equal(await page.locator("#queue .queue-row[aria-current=true] strong").textContent(), bundle.code);

  runningJobs = [{ id: "running-draft", action: "replace", active: true, state: "queued", position: 1, source: active.path, code: active.code }];
  failUnavailable = true;
  const beforeReload = reads.length;
  await page.reload();
  const draft = page.getByRole("region", { name: "恢复洗版待核对清单" });
  await draft.getByText("此标签页有 4 项待核对草稿。").waitFor();
  assert.ok(reads.slice(beforeReload).every(({ method }) => method === "GET"), "reload must not implicitly scan or restore");
  const beforeRestore = reads.length;
  await draft.getByRole("button", { name: "恢复待核对清单" }).click();
  await draft.getByText("还有 1 项未恢复，可重试或清除。").waitFor();
  await queued(file).getByText("FIX-011", { exact: true }).waitFor();
  await page.locator("#compareTable").getByText("下载包", { exact: true }).waitFor();
  assert.equal(await page.locator("#queue .queue-row[aria-current=true] strong").textContent(), bundle.code);
  assert.equal(await queued(active).count(), 0);
  await draft.getByText("查看未恢复项").click();
  await draft.getByText(/FIX-004.*测试文件暂时不可读/).waitFor();
  const restoredCalls = reads.slice(beforeRestore);
  assert.deepEqual(restoredCalls.filter(({ action }) => action === "scan").map(({ body }) => body.path), [file.path, folder, unavailable.path]);
  assert.ok(restoredCalls.every(({ method, action }) => method === "GET" || ["scan", "compare"].includes(action)), "restoring must not start subtitle or file mutations");
  assert.ok(maxScans <= 3);

  await page.locator("#tasks").getByText(`${active.code} ·`).waitFor();
  const pathField = page.getByRole("textbox", { name: "视频或文件夹完整路径" });
  await pathField.fill(active.path);
  await pathField.press("Enter");
  await page.locator("#notice").getByText(`${active.code} 已在执行队列。`, { exact: true }).waitFor();
  assert.equal(await queued(active).count(), 0);

  await page.getByRole("button", { name: "一键查询 115 资料", exact: true }).click();
  await page.locator("#workMetadata").getByText("批量查询返回的作品", { exact: true }).waitFor();
  await queued(file).getByText("测试番号未找到资料", { exact: true }).waitFor();
  await queued(bundle).getByText("资料已匹配", { exact: true }).waitFor();

  failUnavailable = false;
  await draft.getByRole("button", { name: "恢复待核对清单" }).click();
  await queued(unavailable).waitFor();
  await draft.waitFor({ state: "hidden" });
  assert.equal(await page.locator("#queue .queue-row[aria-current=true] strong").textContent(), bundle.code);
  await page.getByRole("button", { name: `从待核对移除 ${unavailable.name}` }).click();
  await page.reload();
  await draft.getByText("此标签页有 2 项待核对草稿。").waitFor();
  await page.setViewportSize({ width: 390, height: 840 });
  const bounds = await draft.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  const beforeClear = reads.length;
  await draft.getByRole("button", { name: "清除恢复清单" }).click();
  await draft.waitFor({ state: "hidden" });
  await page.reload();
  await page.locator("#bench[data-view=work]").waitFor();
  assert.equal(await draft.isVisible(), false);
  assert.ok(reads.slice(beforeClear).every(({ method }) => method === "GET"));

  await page.goto(origin + "/fixture-away");
  await page.setViewportSize({ width: 1100, height: 840 });
  jobFixture = {
    id: "5412f758-2049-461b-82ff-b46dcf33f078", action: "new", state: "queued", active: true, position: 1,
    source: file.path, code: file.code, target: "X:\\FixtureLibrary\\FIX-001.mp4", items: []
  };
  runningJobs = [];
  maxJobReads = 0;
  const queueRunStart = reads.length;
  const jobsReadCount = () => reads.filter(({ action, method }) => action === "jobs" && method === "GET").length;
  const jobsBefore = jobsReadCount();
  const initialJobs = holdNextJobs();
  await page.goto(origin + route, { waitUntil: "commit" });
  await waitForJobsRead(initialJobs);
  await add(file);
  await page.getByRole("button", { name: "作为新番号入库", exact: true }).click();
  const accepted = page.waitForResponse((response) => response.url().endsWith("/jobs/" + jobFixture.id + "/run"));
  await page.getByRole("button", { name: "确认提交", exact: true }).click();
  assert.equal((await accepted).status(), 202);
  await page.getByText(/已提交到执行队列/).waitFor();
  assert.equal(await queued(file).count(), 0);
  assert.equal(jobsReadCount(), jobsBefore + 1, "the accepted job queues rediscovery without a parallel poller");
  await pathField.fill(file.path);
  await pathField.press("Enter");
  await page.locator("#notice").getByText(`${file.code} 已在执行队列。`, { exact: true }).waitFor();
  assert.equal(await queued(file).count(), 0, "a matching scan must not rebind a job awaiting discovery");

  failJobs = true;
  const failed = page.waitForResponse((response) => response.url().endsWith("/intake/jobs") && response.status() === 503);
  initialJobs.release.resolve();
  await (await failed).finished();
  await page.getByText("测试执行队列暂时不可读。", { exact: true }).waitFor();
  assert.equal(jobsReadCount(), jobsBefore + 2, "the stale empty startup receipt must not consume the accepted submit");
  const retry = holdNextJobs();
  await waitForJobsRead(retry);
  await page.locator(".open-history:visible").click();
  assert.equal(jobsReadCount(), jobsBefore + 3, "dialog open shares the scheduled discovery retry");
  assert.equal(await page.locator("#history").isVisible(), false, "history waits for the pending authoritative discovery");
  retry.release.resolve();
  await page.locator("#history").getByText(/FIX-001.*新番号入库.*排队中/).waitFor();
  await page.locator("#history").getByRole("button", { name: "关闭", exact: true }).click();
  const task = page.locator("#tasks .task").filter({ hasText: file.code });
  await task.getByText("排队中", { exact: true }).waitFor();
  assert.equal(maxJobReads, 1, "there is only one transport while the page remains active");

  await page.evaluate(() => { window.__ignoreJobsAbort = true; });
  const disposed = holdNextJobs();
  await waitForJobsRead(disposed);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  runningJobs = [{ ...jobFixture, state: "completed", active: false }];
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await page.getByText(/本次完成 1/).waitFor({ state: "attached" });
  await task.waitFor({ state: "detached" });
  const readsAfterReopen = jobsReadCount();
  const late = page.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
  disposed.release.resolve();
  await (await late).finished();
  await page.waitForTimeout(1100);
  assert.equal(await task.count(), 0, "a late read from the disposed page cannot resurrect the old active task");
  assert.equal(jobsReadCount(), readsAfterReopen, "a retired read never restarts the poll timer");
  assert.equal(reads.slice(queueRunStart).filter(({ action, method }) => action === "run" && method === "POST").length, 1);
  assert.deepEqual(errors, []);

  await page.close();
  for (const scenario of ["idle", "held", "initially-hidden", "hidden-bfcache", "failed-refresh"]) {
    runningJobs = [];
    const foreground = await browser.newPage();
    const previousRead = ["held", "failed-refresh"].includes(scenario) ? holdNextJobs() : null;
    try {
      if (["initially-hidden", "hidden-bfcache"].includes(scenario)) await foreground.addInitScript((hidden) => {
        window.__fixtureHidden = hidden;
        Object.defineProperty(document, "hidden", { get: () => window.__fixtureHidden });
        Object.defineProperty(document, "visibilityState", { get: () => window.__fixtureHidden ? "hidden" : "visible" });
      }, scenario === "initially-hidden");
      const initialList = foreground.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await foreground.goto(`${origin}${route}`, { waitUntil: "commit" });
      if (previousRead) await waitForJobsRead(previousRead);
      else await (await initialList).finished();
      if (scenario === "hidden-bfcache") {
        const restoredList = foreground.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
        await foreground.evaluate(() => {
          window.__fixtureHidden = true;
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        await (await restoredList).finished();
      } else if (scenario !== "initially-hidden") await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));

      runningJobs = [jobFixture];
      failJobs = scenario === "failed-refresh";
      const beforeReturn = reads.length;
      await foreground.evaluate(() => {
        window.__fixtureHidden = false;
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      if (previousRead) {
        assert.equal(reads.length, beforeReturn, "returning to an in-flight task read must not create a second transport");
        previousRead.release.resolve();
        await (await initialList).finished();
      }
      if (scenario === "failed-refresh") {
        await foreground.getByText("测试执行队列暂时不可读。", { exact: true }).waitFor();
        await foreground.waitForTimeout(1100);
      } else {
        await foreground.locator("#tasks .task").filter({ hasText: file.code }).getByText("排队中", { exact: true })
          .waitFor({ timeout: 3000 });
      }
      assert.deepEqual(reads.slice(beforeReturn).map(({ action, method }) => [action, method]), [["jobs", "GET"]],
        "one return refresh discovers another tab's task without mutating the queue");
    } finally {
      failJobs = false;
      previousRead?.release.resolve();
      await foreground.close();
    }
  }

  for (const item of [file, recognizedBundle]) {
    runningJobs = [];
    items.set(item.path, item);
    const foreground = await browser.newPage();
    foreground.setDefaultTimeout(5000);
    try {
      await foreground.goto(`${origin}${route}`);
      const source = foreground.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(item.path);
      await source.press("Enter");
      const reviewRow = foreground.locator('#queue .queue-row[aria-current="true"]');
      await reviewRow.getByText(item.code, { exact: true }).waitFor();
      const actor = foreground.locator("#actorTarget"), submit = foreground.locator("#addNew");
      const discard = foreground.locator("#discard"), drop = reviewRow.locator(".queue-drop");
      await foreground.waitForFunction(() => !document.getElementById("addNew").disabled);
      const chosen = await actor.inputValue();
      assert.ok(chosen, "the initial review has chosen an archive directory");
      assert.equal(await discard.isEnabled(), true);
      await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));
      const external = item.package ? { ...jobFixture, action: "replace", source: secondPart.path.replaceAll("\\", "/").toLowerCase(), code: item.code }
        : jobFixture;
      runningJobs = [external];
      const beforeReturn = reads.length;
      await foreground.evaluate(() => window.dispatchEvent(new Event("focus")));
      const task = foreground.locator("#tasks .task").filter({ hasText: external.code });
      await task.getByText("排队中", { exact: true }).waitFor();
      assert.equal(await submit.isDisabled(), true, `${item.code} cannot start another migration while its source is in the queue`);
      assert.equal(await discard.isDisabled(), true);
      assert.equal(await drop.isDisabled(), Boolean(item.package), "only the destructive package removal is blocked");
      await foreground.locator("#actionHint").getByText("此视频或下载包已有任务在执行队列。", { exact: true }).waitFor();
      await submit.dispatchEvent("click");
      if (item.package) await drop.dispatchEvent("click");
      assert.ok(reads.slice(beforeReturn).every(({ method }) => method === "GET"), "the conflicting actions never prepare another job");

      await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));
      runningJobs = [];
      await foreground.evaluate(() => window.dispatchEvent(new Event("focus")));
      await task.waitFor({ state: "detached" });
      assert.equal(await submit.isEnabled(), true);
      assert.equal(await discard.isEnabled(), true);
      assert.equal(await drop.isEnabled(), true);
      assert.equal(await actor.inputValue(), chosen, "wait for the other job without losing the archive choice");

      if (!item.package) {
        await submit.click();
        const confirm = foreground.locator("#confirm"), run = confirm.locator("#confirmRun");
        await confirm.waitFor();
        assert.equal(await run.isEnabled(), true);
        await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [external];
        const beforeRun = reads.length;
        await foreground.evaluate(() => window.dispatchEvent(new Event("focus")));
        await task.getByText("排队中", { exact: true }).waitFor();
        assert.equal(await run.isDisabled(), true, "another tab can submit the same plan while confirmation is open");
        await confirm.getByText("此视频或下载包已有任务在执行队列。", { exact: true }).waitFor();
        await confirm.evaluate((dialog) => new Promise((resolve) => {
          dialog.addEventListener("close", resolve, { once: true });
          dialog.close("run");
        }));
        await confirm.waitFor({ state: "hidden" });
        assert.ok(reads.slice(beforeRun).every(({ method }) => method === "GET"), "reconfirming the active plan cannot submit or cancel it");

        await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [];
        await foreground.evaluate(() => window.dispatchEvent(new Event("focus")));
        await task.waitFor({ state: "detached" });
        await submit.click();
        await confirm.waitFor();
        await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [external];
        await foreground.evaluate(() => window.dispatchEvent(new Event("focus")));
        await task.waitFor();

        movedSource = { ...external, state: "completed", active: false };
        const beforeComplete = reads.length;
        await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [movedSource];
        await foreground.evaluate(() => window.dispatchEvent(new Event("focus")));
        await task.waitFor({ state: "detached" });
        await confirm.waitFor({ state: "hidden" });
        assert.ok(await submit.isDisabled() || !await submit.isVisible(), "completion must not re-enable an intake with stale source data");
        await foreground.locator("#compareEmpty").getByText(/源视频已从原路径移除/).waitFor();
        assert.deepEqual(reads.slice(beforeComplete).filter(({ method }) => method === "POST").map(({ action }) => action),
          ["compare"], "completion rechecks the source without preparing or running another job");
      } else {
        const tags = foreground.locator("#tagU"), code = foreground.locator("#code");
        await tags.check();
        await code.fill("FIX-999");
        await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [external];
        await foreground.evaluate(() => window.dispatchEvent(new Event("focus")));
        await task.waitFor();
        await foreground.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [{ ...external, active: false, state: "completed" }];
        const checked = foreground.waitForResponse((response) => response.url().endsWith("/intake/compare")
          && response.request().postDataJSON().phase === "source");
        await foreground.evaluate(() => window.dispatchEvent(new Event("focus")));
        await checked;
        await foreground.locator("#actionHint").getByText("番号已编辑，请先重新匹配。", { exact: true }).waitFor();
        assert.equal(await code.inputValue(), "FIX-999", "a retained source keeps its unconfirmed draft text");
        assert.equal(await actor.inputValue(), chosen, "a retained source keeps its archive directory after rechecking");
        assert.equal(await tags.isChecked(), true, "a retained source keeps its pending tags after rechecking");
        await code.fill(item.code);
        await foreground.waitForFunction(() => !document.getElementById("addNew").disabled);
      }
    } finally {
      movedSource = null;
      items.set(item.path, item.package ? bundle : file);
      await foreground.close();
    }
  }

  {
    const prepared = { ...jobFixture, state: "prepared", active: false };
    const unrelated = { ...jobFixture, id: "8bf1f781-80fd-447c-8925-5be6bcb38b9f", source: active.path, code: active.code };
    runningJobs = [prepared];
    const historyReview = await browser.newPage();
    historyReview.setDefaultTimeout(5000);
    try {
      await historyReview.goto(`${origin}${route}`);
      await historyReview.locator(".open-history:visible").click();
      await historyReview.locator("#history").getByRole("button", { name: "查看确认", exact: true }).click();
      const confirmation = historyReview.locator("#confirm"), run = confirmation.locator("#confirmRun");
      await confirmation.waitFor();
      assert.equal(await run.isEnabled(), true);
      const start = reads.length;
      failJobs = true;
      await historyReview.evaluate(() => {
        window.dispatchEvent(new Event("blur"));
        window.dispatchEvent(new Event("focus"));
      });
      await historyReview.locator("#notice").getByText("测试执行队列暂时不可读。", { exact: true }).waitFor();
      assert.equal(await run.isDisabled(), true, "an open historical confirmation must retire its submit action after a failed refresh");
      await confirmation.getByText("迁移记录刷新失败，请重试后再提交。", { exact: true }).waitFor();
      await confirmation.getByRole("button", { name: "重试刷新记录", exact: true }).click();
      await historyReview.waitForFunction(() => !document.getElementById("confirmRun").disabled);

      runningJobs = [];
      unlistedMigration = { receipt: prepared };
      failJobDetail = true;
      const beforeExact = reads.length;
      await historyReview.evaluate(() => {
        window.dispatchEvent(new Event("blur"));
        window.dispatchEvent(new Event("focus"));
      });
      await confirmation.getByText("这条迁移记录暂时无法读取，请重试后再提交。", { exact: true }).waitFor();
      assert.equal(await run.isDisabled(), true);
      await confirmation.getByRole("button", { name: "重试刷新记录", exact: true }).click();
      await historyReview.waitForFunction(() => !document.getElementById("confirmRun").disabled);
      assert.deepEqual(reads.slice(beforeExact).map(({ action }) => action), ["jobs", prepared.id, prepared.id],
        "an aged-out plan has a direct, retryable exact receipt without rereading the recent list");
      unlistedMigration = null;

      await historyReview.evaluate(() => window.dispatchEvent(new Event("blur")));
      runningJobs = [{ ...prepared, state: "completed" }, unrelated];
      await historyReview.evaluate(() => window.dispatchEvent(new Event("focus")));
      const task = historyReview.locator("#tasks .task").filter({ hasText: unrelated.code });
      await task.getByText("排队中", { exact: true }).waitFor();
      assert.equal(await run.isDisabled(), true, "a historical plan already completed in another tab cannot be submitted again");
      await confirmation.getByText("此任务已完成。", { exact: true }).waitFor();

      await historyReview.evaluate(() => window.dispatchEvent(new Event("blur")));
      runningJobs = [{ ...unrelated, state: "working" }];
      await historyReview.evaluate(() => window.dispatchEvent(new Event("focus")));
      await task.getByText("执行中…", { exact: true }).waitFor();
      assert.equal(await run.isDisabled(), true, "an exact completion remains final after its history row leaves the recent list");
      await confirmation.evaluate((dialog) => new Promise((resolve) => {
        dialog.addEventListener("close", resolve, { once: true });
        dialog.close("run");
      }));
      assert.equal(await historyReview.locator("#doneCount").textContent(), "");
      assert.ok(reads.slice(start).every(({ method }) => method === "GET"));
    } finally {
      failJobs = false;
      failJobDetail = false;
      unlistedMigration = null;
      await historyReview.close();
    }
  }

  {
    const prepared = { ...jobFixture, state: "prepared", active: false };
    runningJobs = [prepared];
    const historyPage = await browser.newPage();
    historyPage.setDefaultTimeout(5000);
    try {
      await historyPage.goto(`${origin}${route}`);
      const openHistory = historyPage.locator(".open-history:visible"), history = historyPage.locator("#history");
      await openHistory.click();
      await history.getByRole("button", { name: "查看确认", exact: true }).waitFor();
      await history.getByRole("button", { name: "关闭", exact: true }).click();

      runningJobs = [{ ...prepared, state: "completed" }];
      failJobs = true;
      const start = reads.length;
      await openHistory.click();
      await historyPage.locator("#notice").getByText("测试执行队列暂时不可读。", { exact: true }).waitFor();
      assert.equal(await history.isVisible(), false, "a failed history refresh must not show stale actionable records");
      await openHistory.click();
      await history.getByText(new RegExp(`${file.code}.*已完成`)).waitFor();
      assert.equal(await history.getByRole("button", { name: "查看确认", exact: true }).count(), 0);
      assert.deepEqual(reads.slice(start).map(({ action, method }) => [action, method]), [["jobs", "GET"], ["jobs", "GET"]]);
    } finally {
      failJobs = false;
      await historyPage.close();
    }
  }

  {
    const prepared = { ...jobFixture, state: "prepared", active: false };
    runningJobs = [prepared];
    const historyPage = await browser.newPage();
    historyPage.setDefaultTimeout(5000);
    try {
      await historyPage.goto(`${origin}${route}`);
      await historyPage.locator(".open-history:visible").click();
      const history = historyPage.locator("#history"), viewPlan = history.getByRole("button", { name: "查看确认", exact: true });
      await viewPlan.waitFor();
      runningJobs = [{ ...prepared, state: "completed" }];
      failJobs = true;
      const start = reads.length;
      await historyPage.evaluate(() => {
        window.dispatchEvent(new Event("blur"));
        window.dispatchEvent(new Event("focus"));
      });
      await historyPage.locator("#notice").getByText("测试执行队列暂时不可读。", { exact: true }).waitFor();
      assert.equal(await history.isVisible(), true);
      assert.equal(await viewPlan.isDisabled(), true, "failed refresh makes the visible prepared history read-only");
      const abandon = history.getByRole("button", { name: "放弃", exact: true });
      assert.equal(await abandon.isDisabled(), true);
      await abandon.dispatchEvent("click");
      assert.ok(reads.slice(start).every(({ method }) => method === "GET"), "a stale prepared history item cannot abandon another tab's task");
      await history.getByRole("status").getByText(/迁移记录刷新失败/).waitFor();
      const retry = history.getByRole("button", { name: "重试刷新记录", exact: true });
      const retryRead = holdNextJobs();
      await retry.click();
      await waitForJobsRead(retryRead);
      assert.equal(await retry.isDisabled(), true);
      await retry.dispatchEvent("click");
      retryRead.release.resolve();
      await history.getByText(new RegExp(`${file.code}.*已完成`)).waitFor();
      assert.equal(await retry.isVisible(), false);
      assert.equal(await viewPlan.count(), 0);
      assert.equal(await historyPage.locator("#notice").isVisible(), false, "success removes the previous refresh error");
      assert.deepEqual(reads.slice(start).map(({ action, method }) => [action, method]), [["jobs", "GET"], ["jobs", "GET"]]);
    } finally {
      failJobs = false;
      await historyPage.close();
    }
  }

  {
    runningJobs = [];
    const freshPage = await browser.newPage();
    freshPage.setDefaultTimeout(5000);
    try {
      await freshPage.goto(`${origin}${route}`);
      const source = freshPage.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(file.path);
      await source.press("Enter");
      await freshPage.getByRole("button", { name: "作为新番号入库", exact: true }).click();
      const confirmation = freshPage.locator("#confirm"), run = confirmation.locator("#confirmRun");
      await confirmation.waitFor();
      failJobs = true;
      await freshPage.evaluate(() => {
        window.dispatchEvent(new Event("blur"));
        window.dispatchEvent(new Event("focus"));
      });
      await freshPage.locator("#notice").getByText("测试执行队列暂时不可读。", { exact: true }).waitFor();
      assert.equal(await run.isEnabled(), true, "the independent failure cannot invalidate a newly verified plan");
      assert.equal(await confirmation.getByRole("button", { name: "重试刷新记录", exact: true }).count(), 0);
      const submitted = freshPage.waitForResponse(response => response.url().endsWith(`/jobs/${jobFixture.id}/run`));
      await run.click();
      assert.equal((await submitted).status(), 202);
    } finally {
      failJobs = false;
      runningJobs = [];
      await freshPage.close();
    }
  }

  for (const scenario of ["completed-while-away", "prepared-while-away", "reused-path", "old-history", "recheck-error"]) {
    const previous = { ...jobFixture, id: "6e5b5399-b8fd-4a9d-a5d0-106487701f74", source: scenario === "old-history" ? file.path : active.path,
      action: "keep", active: false, state: "completed", createdAt: "2026-11-27T08:01:00.000Z" };
    const completed = { ...previous, id: "0c39a6a6-5d48-4811-bf5f-c2caaa7fad94", source: file.path,
      createdAt: scenario === "old-history" || scenario === "prepared-while-away" ? "2026-11-27T08:00:00.000Z" : "2026-11-27T08:02:00.000Z" };
    const sourceMoved = scenario.endsWith("while-away");
    const failRecheck = scenario === "recheck-error";
    runningJobs = scenario === "prepared-while-away" ? [previous, { ...completed, state: "prepared" }] : [previous];
    const away = await browser.newPage();
    const releaseCheck = Promise.withResolvers();
    let recheckFailed = false;
    away.setDefaultTimeout(5000);
    try {
      const initialJobs = away.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await away.goto(`${origin}${route}`);
      await (await initialJobs).finished();
      const pathField = away.getByRole("textbox", { name: "视频或文件夹完整路径" });
      const initialSource = away.waitForResponse((response) => response.url().endsWith("/intake/compare")
        && response.request().postDataJSON().phase === "source");
      await pathField.fill(file.path);
      await pathField.press("Enter");
      const submit = away.locator("#addNew"), confirm = away.locator("#confirm");
      await (await initialSource).finished();
      await submit.waitFor();
      await away.waitForFunction(() => !document.getElementById("addNew").disabled);
      if (!sourceMoved) {
        await submit.click();
        await confirm.waitFor();
      }
      if (scenario !== "old-history") await away.route("**/intake/compare", async (route) => {
        await releaseCheck.promise;
        if (failRecheck && !recheckFailed) {
          recheckFailed = true;
          await route.fulfill({ status: 503, json: { error: "测试源视频核对暂时不可用。" } });
        } else await route.continue();
      });
      assert.equal(await away.locator("#doneCount").textContent(), "", "startup history is not a new completion");
      await away.evaluate(() => window.dispatchEvent(new Event("blur")));
      runningJobs = [completed, previous];
      if (sourceMoved) movedSource = completed;
      const start = reads.length;
      const returnedJobs = away.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      const sourceCheck = scenario !== "old-history" ? away.waitForRequest((request) => request.url().endsWith("/intake/compare")
        && request.postDataJSON().phase === "source") : null;
      await away.evaluate(() => window.dispatchEvent(new Event("focus")));
      await (await returnedJobs).finished();
      if (sourceCheck) {
        await sourceCheck;
        if (sourceMoved) {
          await away.locator("#actionHint").getByText("正在核对源视频是否仍在原路径。", { exact: true }).waitFor();
          assert.equal(await submit.isDisabled(), true);
        } else {
          await confirm.getByText("正在核对源视频是否仍在原路径。", { exact: true }).waitFor();
          assert.equal(await confirm.locator("#confirmRun").isDisabled(), true);
        }
        releaseCheck.resolve();
      }
      if (sourceMoved) {
        await away.locator("#compareEmpty").getByText(/源视频已从原路径移除/).waitFor();
        assert.equal(await submit.isVisible(), false);
      } else if (failRecheck) {
        await confirm.getByText("源视频暂未核实，请重新匹配。", { exact: true }).waitFor();
        assert.equal(await confirm.locator("#confirmRun").isDisabled(), true);
        await confirm.evaluate((dialog) => new Promise((resolve) => {
          dialog.addEventListener("close", resolve, { once: true });
          dialog.close("run");
        }));
        assert.equal(await submit.isDisabled(), true);
        await submit.dispatchEvent("click");
        await away.getByRole("button", { name: "重新匹配", exact: true }).click();
        await away.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
        await away.waitForFunction(() => !document.getElementById("addNew").disabled);
      } else {
        if (!sourceCheck) await away.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await away.waitForFunction(() => !document.getElementById("confirmRun").disabled);
        assert.equal(await confirm.isVisible(), true, "a receipt for another file at the same path preserves this file's valid preview");
        assert.deepEqual(reads.slice(start).filter(({ method }) => method === "POST").map(({ action }) => action), sourceCheck ? ["compare"] : []);
      }
      assert.equal(await away.locator("#doneCount").textContent(), "", "a possible completion does not claim a file identity from its path");
      assert.equal(reads.slice(start).some(({ action }) => action === "prepare" || action === "run" || action === "cancel"), false);
    } finally {
      movedSource = null;
      releaseCheck.resolve();
      await away.close();
    }
  }

  for (const scenario of ["unlisted-retry", "unlisted-transient", "unlisted-removed", "unlisted-mismatch"]) {
    const marker = { ...jobFixture, state: "blocked", active: false };
    const receipt = scenario === "unlisted-removed" ? null : scenario === "unlisted-mismatch" ? { ...marker, source: active.path } : marker;
    unlistedMigration = { marker, receipt };
    failJobDetail = scenario === "unlisted-transient";
    runningJobs = Array.from({ length: 30 }, (_, index) => ({ ...marker, id: `completed-recent-${index}`, source: active.path, state: "completed" }));
    const oldTask = await browser.newPage();
    oldTask.setDefaultTimeout(5000);
    const exact = (response) => response.url().endsWith(`/jobs/${marker.id}`);
    try {
      const initialJobs = oldTask.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await oldTask.goto(`${origin}${route}`);
      await (await initialJobs).finished();
      const source = oldTask.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(file.path);
      await source.press("Enter");
      await oldTask.locator("#compareTable").getByText("文件存在，迁移待处理", { exact: true }).waitFor();
      const retry = oldTask.getByRole("button", { name: "重试原入库任务", exact: true });
      await retry.waitFor();
      const start = reads.length;
      if (scenario === "unlisted-transient") {
        const unavailable = oldTask.waitForResponse(exact);
        await retry.click();
        assert.equal((await unavailable).status(), 503);
        await oldTask.locator("#notice").getByText("测试任务详情暂时不可读。", { exact: true }).waitFor();
        assert.equal(await retry.isEnabled(), true);
        assert.ok(reads.slice(start).every(({ method }) => method === "GET"));
      }
      const detail = oldTask.waitForResponse(exact);
      const resumable = scenario === "unlisted-retry" || scenario === "unlisted-transient";
      const run = resumable ? oldTask.waitForResponse((response) => response.url().endsWith(`/jobs/${marker.id}/run`)) : null;
      await retry.click();
      assert.equal((await detail).status(), scenario === "unlisted-removed" ? 404 : 200);
      if (run) assert.equal((await run).status(), 202);
      else await oldTask.getByRole("button", { name: "作为新番号入库", exact: true }).waitFor();
      assert.deepEqual(reads.slice(start).filter(({ method }) => method === "POST").map(({ action }) => action), resumable ? ["run"] : []);
    } finally {
      unlistedMigration = null;
      failJobDetail = false;
      await oldTask.close();
    }
  }

  for (const scenario of ["observed", "transient", "accepted"]) {
    const transient = scenario === "transient", accepted = scenario === "accepted";
    const marker = { ...jobFixture, state: "blocked", active: false };
    unlistedMigration = { marker, receipt: accepted ? marker : jobFixture, hideAfterRun: accepted };
    runningJobs = Array.from({ length: 30 }, (_, index) => ({ ...marker, id: `completed-recent-${index}`, source: active.path, state: "completed" }));
    const oldTask = await browser.newPage();
    oldTask.setDefaultTimeout(5000);
    try {
      const initialJobs = oldTask.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await oldTask.goto(`${origin}${route}`);
      await (await initialJobs).finished();
      const source = oldTask.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(file.path);
      await source.press("Enter");
      await oldTask.locator("#compareTable").getByText("文件存在，迁移待处理", { exact: true }).waitFor();
      const list = holdNextJobs();
      const start = reads.length;
      const run = accepted ? oldTask.waitForResponse((response) => response.url().endsWith(`/jobs/${marker.id}/run`)) : null;
      await oldTask.getByRole("button", { name: "重试原入库任务", exact: true }).click();
      await waitForJobsRead(list);
      const intake = oldTask.getByRole("button", { name: "已在执行队列", exact: true });
      if (run) {
        assert.equal((await run).status(), 202);
        await oldTask.locator("#queue .queue-pick").filter({ hasText: file.name }).waitFor({ state: "detached" });
      } else {
        await intake.waitFor();
        assert.equal(await intake.isDisabled(), true);
      }
      movedSource = { ...jobFixture, state: "completed", active: false };
      unlistedMigration.receipt = movedSource;
      failJobDetail = transient;
      list.release.resolve();
      if (transient) {
        const task = oldTask.locator("#tasks .task").filter({ hasText: file.code });
        await task.getByText("正在核对任务状态…", { exact: true }).waitFor();
        assert.equal(await intake.isDisabled(), true, "a temporary exact-read failure must not drop the active source guard");
        assert.equal(await task.getByRole("button", { name: "取消", exact: true }).count(), 0);
      }
      await oldTask.locator("#doneCount").getByText("本次完成 1", { exact: true }).waitFor({ state: "attached" });
      if (!accepted) await oldTask.locator("#compareEmpty").getByText(/源视频已从原路径移除/).waitFor();
      assert.equal(reads.slice(start).filter(({ action, method }) => action === marker.id && method === "GET").length, transient ? 3 : 2);
      assert.deepEqual(reads.slice(start).filter(({ method }) => method === "POST").map(({ action }) => action), accepted ? ["run"] : ["compare"]);
    } finally {
      movedSource = null;
      unlistedMigration = null;
      failJobDetail = false;
      await oldTask.close();
    }
  }

  for (const reappears of [false, true]) {
    const marker = { ...jobFixture, state: "blocked", active: false };
    const recent = Array.from({ length: 30 }, (_, index) => ({ ...marker, id: `completed-recent-${index}`, source: active.path, state: "completed" }));
    const newTask = { ...jobFixture, id: "11262de6-fb2e-41b7-891f-c022cc80fd6d", source: active.path, code: active.code };
    unlistedMigration = { marker, receipt: jobFixture };
    runningJobs = recent;
    const oldTask = await browser.newPage();
    oldTask.setDefaultTimeout(5000);
    const heldDetail = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    let details = 0;
    try {
      if (reappears) await oldTask.addInitScript((id) => {
        const request = window.fetch.bind(window);
        window.fetch = (url, options) => request(url, String(url).endsWith(`/jobs/${id}`) ? { ...options, signal: undefined } : options);
      }, marker.id);
      const initialJobs = oldTask.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await oldTask.goto(`${origin}${route}`);
      await (await initialJobs).finished();
      const source = oldTask.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(file.path);
      await source.press("Enter");
      await oldTask.locator("#compareTable").getByText("文件存在，迁移待处理", { exact: true }).waitFor();
      await oldTask.route(`**/jobs/${marker.id}`, async (route) => {
        if (++details === 2) {
          heldDetail.arrived.resolve();
          await heldDetail.release.promise;
        }
        await route.continue();
      });
      runningJobs = [newTask, ...recent];
      const before = reads.length;
      await oldTask.getByRole("button", { name: "重试原入库任务", exact: true }).click();
      await waitForJobsRead(heldDetail);
      const task = oldTask.locator("#tasks .task").filter({ hasText: active.code });
      await task.getByText("排队中", { exact: true }).waitFor({ timeout: 1500 });
      assert.equal(await oldTask.getByRole("button", { name: "已在执行队列", exact: true }).isDisabled(), true);
      const history = oldTask.locator("#history");
      await oldTask.locator(".open-history:visible").click();
      await history.getByText(new RegExp(`${active.code}.*排队中`)).waitFor({ timeout: 1500 });
      await history.getByRole("button", { name: "关闭", exact: true }).click();

      await oldTask.evaluate(() => window.dispatchEvent(new Event("blur")));
      movedSource = { ...jobFixture, state: "completed", active: false };
      runningJobs = reappears ? [{ ...newTask, state: "working" }, movedSource, ...recent.slice(0, -1)]
        : [{ ...newTask, state: "working" }, ...recent];
      await oldTask.evaluate(() => window.dispatchEvent(new Event("focus")));
      await task.getByText("执行中…", { exact: true }).waitFor({ timeout: 1500 });
      assert.equal(details, 2, "renewing the list never duplicates an omitted task's active detail read");

      const done = oldTask.locator("#doneCount").getByText("本次完成 1", { exact: true });
      if (reappears) await done.waitFor({ state: "attached" });
      else unlistedMigration.receipt = movedSource;
      const late = oldTask.waitForResponse((response) => response.url().endsWith(`/jobs/${marker.id}`));
      heldDetail.release.resolve();
      await (await late).finished();
      await done.waitFor({ state: "attached" });
      await oldTask.locator("#compareEmpty").getByText(/源视频已从原路径移除/).waitFor();
      assert.equal(await oldTask.locator("#tasks .task").filter({ hasText: file.code }).count(), 0, "the stale active detail cannot resurrect the completed task");
      assert.equal(await task.isVisible(), true, "resolving the old job preserves the newer list");
      assert.deepEqual(reads.slice(before).filter(({ method }) => method === "POST").map(({ action }) => action), ["compare"]);
    } finally {
      heldDetail.release.resolve();
      movedSource = null;
      unlistedMigration = null;
      await oldTask.close();
    }
  }

  runningJobs = [{ ...jobFixture, state: "blocked", active: false, error: "目标作品目录已改变" }];
  const resume = await browser.newPage();
  await resume.goto(`${origin}${route}`);
  const resumePath = resume.getByRole("textbox", { name: "视频或文件夹完整路径" });
  await resumePath.fill(file.path);
  await resumePath.press("Enter");
  const beforeResume = reads.length;
  const retried = resume.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}/run`));
  await resume.getByRole("button", { name: "重试原入库任务", exact: true }).click();
  assert.equal((await retried).status(), 202);
  assert.ok(reads.slice(beforeResume).every(({ action }) => action !== "prepare"));
  await resume.close();

  for (const scenario of ["blocked-on-return", "different-verified-job"]) {
    const blocked = { ...jobFixture, state: "blocked", active: false, error: "目标作品目录已改变" };
    const prepared = { ...blocked, state: "prepared", id: "4a5d5403-5235-4925-a87c-84d8f1281205" };
    runningJobs = scenario === "different-verified-job" ? [prepared, blocked] : [];
    const retryReview = await browser.newPage();
    retryReview.setDefaultTimeout(5000);
    try {
      const initialJobs = retryReview.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await retryReview.goto(`${origin}${route}`);
      await (await initialJobs).finished();
      const pathField = retryReview.getByRole("textbox", { name: "视频或文件夹完整路径" });
      const sourceRead = retryReview.waitForResponse((response) => response.url().endsWith("/intake/compare")
        && response.request().postDataJSON().phase === "source");
      await pathField.fill(file.path);
      await pathField.press("Enter");
      await (await sourceRead).finished();
      const action = retryReview.locator("#addNew");
      await retryReview.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
      if (scenario === "different-verified-job") {
        await retryReview.locator("#compareTable").getByText("文件存在，迁移待确认", { exact: true }).waitFor();
        assert.equal(await action.textContent(), "作为新番号入库", "a blocked record for this path cannot replace the server-verified job");
        continue;
      }
      await retryReview.evaluate(() => window.dispatchEvent(new Event("blur")));
      runningJobs = [jobFixture];
      await retryReview.evaluate(() => window.dispatchEvent(new Event("focus")));
      const task = retryReview.locator("#tasks .task").filter({ hasText: file.code });
      await task.getByText("排队中", { exact: true }).waitFor();
      await retryReview.evaluate(() => window.dispatchEvent(new Event("blur")));
      runningJobs = [blocked];
      await retryReview.evaluate(() => window.dispatchEvent(new Event("focus")));
      await task.getByText("待处理", { exact: true }).waitFor();
      const retry = retryReview.getByRole("button", { name: "重试原入库任务", exact: true });
      await retry.waitFor();
      const beforeRetry = reads.length;
      const accepted = retryReview.waitForResponse((response) => response.url().endsWith(`/jobs/${blocked.id}/run`));
      await retry.click();
      assert.equal((await accepted).status(), 202);
      assert.equal(reads.slice(beforeRetry).some(({ action }) => action === "prepare"), false,
        "the existing review resumes the original task without preparing a duplicate");
    } finally {
      await retryReview.close();
    }
  }

  runningJobs = [{ ...jobFixture, state: "blocked", active: false, error: "目标作品目录已改变" }];
  const review = await browser.newPage();
  await review.goto(`${origin}${route}`);
  const blockedTask = review.locator("#tasks .task").filter({ hasText: file.code });
  await blockedTask.getByRole("button", { name: "放弃并重新核对" }).click();
  await blockedTask.waitFor({ state: "detached" });
  await review.locator("#queue .queue-pick").getByText(file.code, { exact: true }).waitFor();
  await review.locator("#notice").getByText(/保留了 1 个暂存文件/).waitFor();
  await review.close();

  for (const mode of ["deleted", "kept", "gone", "gone-visible", "stalled"]) {
    const queued = mode === "kept" || mode === "stalled";
    const sourceVisible = mode === "gone-visible";
    runningJobs = [{ ...jobFixture, state: queued ? "queued" : "blocked", active: queued }];
    lostCancel = mode;
    failCancelDetail = mode === "deleted";
    const cancelPage = await browser.newPage();
    cancelPage.setDefaultTimeout(3500);
    try {
      await cancelPage.goto(`${origin}${route}`);
      const task = cancelPage.locator("#tasks .task").filter({ hasText: file.code });
      if (sourceVisible) {
        await task.waitFor();
        const field = cancelPage.locator(".side").getByRole("textbox", { name: "视频或文件夹完整路径" });
        await field.fill(file.path);
        await field.press("Enter");
        await cancelPage.locator("#compareTable").getByText("文件存在，迁移待处理", { exact: true }).waitFor();
      }
      const beforeCancel = reads.length;
      const firstDetail = cancelPage.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}?cancelReceipt=1`));
      await task.getByRole("button", { name: queued ? "取消" : "放弃并重新核对", exact: true }).click();
      await firstDetail;
      if (mode === "deleted") {
        await cancelPage.locator("#notice").getByText(/保留了 1 个暂存文件/).waitFor();
        await task.waitFor({ state: "detached" });
        assert.equal(await cancelPage.locator("#queueCount").textContent(), "1");
      } else if (mode === "kept") {
        await cancelPage.locator("#notice").getByText(/原任务仍保留/).waitFor();
        await task.getByText("待处理", { exact: true }).waitFor();
        assert.equal(await cancelPage.locator("#queueCount").textContent(), "0");
      } else {
        if (mode === "stalled") {
          await cancelPage.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 31_000; });
        }
        await cancelPage.locator("#notice").getByText(/未查到取消回执/).waitFor();
        assert.equal(await cancelPage.locator("#queueCount").textContent(), sourceVisible ? "1" : "0");
      }
      assert.equal(reads.slice(beforeCancel).filter(({ action, method }) => action === "cancel" && method === "POST").length, 1);
      assert.equal(reads.slice(beforeCancel).filter(({ action, method }) => action === jobFixture.id && method === "GET").length,
        mode === "deleted" || mode === "stalled" ? 2 : 1);
      if (mode === "gone" || sourceVisible || mode === "stalled") {
        const restore = cancelPage.locator("#restoreQueueDraft");
        await restore.waitFor();
        const stored = await cancelPage.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
        assert.equal(stored.entries[0].jobId, jobFixture.id);
        assert.equal(stored.entries[0].requeueAfterCancellation, true);
        if (sourceVisible) assert.equal(await cancelPage.locator("#discard").isDisabled(), true);
        await restore.click();
        await cancelPage.locator("#queueDraftStatus").getByText(/还有 1 项未恢复/).waitFor();
        assert.ok(reads.slice(beforeCancel).every(({ action }) => action !== "scan"));

        runningJobs = [];
        cancelReceipt = { id: jobFixture.id, cancelled: true };
        if (mode === "stalled") await cancelPage.reload();
        await restore.click();
        await restore.waitFor({ state: "hidden" });
        assert.equal(await cancelPage.locator("#queueCount").textContent(), "1");
        if (sourceVisible) assert.equal(await cancelPage.locator("#discard").isEnabled(), true);
        assert.deepEqual(reads.slice(beforeCancel).filter(({ method, action }) => method === "POST" && action !== "compare")
          .map(({ action }) => action), ["cancel", "scan"]);
      }
    } finally {
      lostCancel = "";
      cancelReceipt = undefined;
      await cancelPage.close();
    }
  }

  for (const mode of ["exact", "list", "prepared"]) {
    runningJobs = [];
    const state = mode === "prepared" ? "prepared" : "completed";
    lostRunReceipt = { ...jobFixture, state, active: false, position: 0 };
    failJobDetail = state === "completed";
    showLostReceiptInList = mode === "list";
    const receiptPage = await browser.newPage();
    receiptPage.setDefaultTimeout(5000);
    try {
      await receiptPage.goto(`${origin}${route}`);
      const field = receiptPage.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await field.fill(file.path);
      await field.press("Enter");
      const intakeButton = receiptPage.getByRole("button", { name: "作为新番号入库", exact: true });
      await intakeButton.click();
      const beforeRun = reads.length;
      await receiptPage.getByRole("button", { name: "确认提交", exact: true }).click();
      const row = receiptPage.locator("#queue .queue-pick").filter({ hasText: file.name });
      if (state === "completed") {
        if (mode === "exact") {
          await receiptPage.locator("#notice").getByText(/正在确认任务是否已接单/).waitFor();
          assert.equal(await intakeButton.isDisabled(), true, "the same source cannot be submitted again while the receipt is uncertain");
        }
        await receiptPage.getByText(/本次完成 1/).waitFor({ state: "attached" });
        await row.waitFor({ state: "detached" });
      } else {
        await receiptPage.locator("#notice").getByText(/原任务仍待确认/).waitFor();
        assert.equal(await row.isVisible(), true);
        assert.equal(await intakeButton.isEnabled(), true);
      }
      assert.equal(reads.slice(beforeRun).filter(({ action, method }) => action === "run" && method === "POST").length, 1);
      assert.equal(reads.slice(beforeRun).filter(({ action, method }) => action === jobFixture.id && method === "GET").length, mode === "exact" ? 2 : 1);
    } finally {
      lostRunReceipt = null;
      showLostReceiptInList = false;
      await receiptPage.close();
    }
  }

  runningJobs = [];
  const unresolvedSubmission = await browser.newPage();
  unresolvedSubmission.setDefaultTimeout(5000);
  let receiptReads = 0;
  let receiptAvailable = false;
  try {
    await unresolvedSubmission.route(`**/jobs/${jobFixture.id}`, (route) => {
      receiptReads++;
      return receiptAvailable ? route.fulfill({ json: lostRunReceipt })
        : route.fulfill({ status: 503, json: { error: "测试提交回执暂时不可读。" } });
    });
    const isJobsList = (response) => response.url().endsWith("/intake/jobs");
    const initial = unresolvedSubmission.waitForResponse(isJobsList);
    await unresolvedSubmission.goto(`${origin}${route}`);
    await (await initial).finished();
    const field = unresolvedSubmission.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await field.fill(file.path);
    await field.press("Enter");
    const intakeButton = unresolvedSubmission.getByRole("button", { name: "作为新番号入库", exact: true });
    await intakeButton.click();
    lostRunReceipt = { ...jobFixture, state: "completed", active: false, position: 0 };
    const confirmSubmit = unresolvedSubmission.getByRole("button", { name: "确认提交", exact: true });
    await confirmSubmit.waitFor();
    const beforeSubmit = reads.length;
    const firstReceipt = unresolvedSubmission.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}`));
    await confirmSubmit.click();
    await (await firstReceipt).finished();
    assert.equal(await intakeButton.isDisabled(), true);
    await unresolvedSubmission.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 31_000; });
    const recheck = unresolvedSubmission.getByRole("button", { name: "重新核对接单状态", exact: true });
    await recheck.waitFor();
    const afterExpiry = receiptReads;
    const refreshed = unresolvedSubmission.waitForResponse(isJobsList);
    await unresolvedSubmission.evaluate(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    await (await refreshed).finished();
    assert.equal(receiptReads, afterExpiry, "a paused receipt must not restart its automatic exact check on an unrelated list refresh");
    const saved = await unresolvedSubmission.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
    assert.equal(saved.entries.find((entry) => entry.path === file.path)?.jobId, jobFixture.id);
    assert.equal(await intakeButton.isDisabled(), true, "an unresolved source must stay protected after automatic receipt checking expires");
    receiptAvailable = true;
    await recheck.click();
    await unresolvedSubmission.getByText("本次完成 1", { exact: true }).waitFor({ state: "attached" });
    await recheck.waitFor({ state: "hidden" });
    assert.equal(receiptReads, afterExpiry + 1);
    assert.equal(await unresolvedSubmission.locator("#queueCount").textContent(), "0");
    assert.deepEqual(reads.slice(beforeSubmit).filter(({ action, method }) => method === "POST" && ["prepare", "run", "cancel"].includes(action))
      .map(({ action }) => action), ["run"], "checking the receipt must not submit the operation again");
  } finally {
    lostRunReceipt = null;
    await unresolvedSubmission.close();
  }

  for (const [removed, state] of [[true, "prepared"], [true, "completed"], [false, "prepared"], [false, "completed"]]) {
    const resumedSubmission = await browser.newPage();
    resumedSubmission.setDefaultTimeout(5000);
    let receiptAvailable = false;
    try {
      runningJobs = [];
      await resumedSubmission.route(`**/jobs/${jobFixture.id}`, (route) => receiptAvailable
        ? route.fulfill({ json: lostRunReceipt })
        : route.fulfill({ status: 503, json: { error: "测试回执暂不可读。" } }));
      await resumedSubmission.goto(`${origin}${route}`);
      const field = resumedSubmission.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await field.fill(file.path);
      await field.press("Enter");
      await resumedSubmission.getByRole("button", { name: "作为新番号入库", exact: true }).click();
      lostRunReceipt = { ...jobFixture, state, active: false, position: 0 };
      const confirmSubmit = resumedSubmission.getByRole("button", { name: "确认提交", exact: true });
      await confirmSubmit.waitFor();
      const beforeSubmit = reads.length;
      const firstReceipt = resumedSubmission.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}`));
      await confirmSubmit.click();
      await (await firstReceipt).finished();
      const row = resumedSubmission.locator("#queue .queue-pick");
      if (removed) await resumedSubmission.locator("#queue .queue-drop").click();
      assert.equal(await row.count(), removed ? 0 : 1);
      await resumedSubmission.reload();

      const recheck = resumedSubmission.getByRole("button", { name: "重新核对接单状态", exact: true });
      await recheck.waitFor();
      assert.equal(await resumedSubmission.locator("#queueDraft").isVisible(), !removed,
        "only a source kept in the queue appears as a restorable queue draft");
      await field.fill(file.path);
      await field.press("Enter");
      await resumedSubmission.locator("#notice").getByText(/已在执行队列/).waitFor();
      assert.equal(await row.count(), 0,
        "an unresolved receipt must protect the source even after a document reload");

      if (!removed) {
        const beforeRestore = reads.length;
        await resumedSubmission.locator("#restoreQueueDraft").click();
        await resumedSubmission.locator("#queueDraftStatus").getByText(/还有 1 项未恢复/).waitFor();
        assert.ok(reads.slice(beforeRestore).every(({ method }) => method === "GET"));
      }
      if (removed && state === "prepared") {
        // Simulate a newer attempt recorded by another document in the same tab.
        const newerKey = await resumedSubmission.evaluate(async (job) => {
          const { rememberPendingIntakeSubmission } = await import("/modules/fanhao/file-workflows/intake-queue-draft.js");
          return rememberPendingIntakeSubmission(job);
        }, { ...jobFixture, state: "prepared" });
        assert.ok(newerKey);
      }
      receiptAvailable = true;
      await recheck.click();
      await recheck.waitFor({ state: "hidden" });
      assert.equal(await row.count(), 0, "a receipt check must not restore a queue row on its own");
      await resumedSubmission.reload();
      if (removed && state === "prepared") {
        await recheck.waitFor();
        await recheck.click();
        await recheck.waitFor({ state: "hidden" });
        await resumedSubmission.reload();
      }
      assert.equal(await recheck.isVisible(), false, "a settled receipt must not return after a second reload");
      if (!removed) {
        await resumedSubmission.locator("#restoreQueueDraft").click();
        if (state === "prepared") await row.waitFor();
        else await resumedSubmission.locator("#notice").getByText(/执行记录中已有 1 项/).waitFor();
        assert.equal(await row.count(), state === "prepared" ? 1 : 0);
      }
      assert.deepEqual(reads.slice(beforeSubmit).filter(({ action, method }) => method === "POST" && ["prepare", "run", "cancel"].includes(action))
        .map(({ action }) => action), ["run"]);
    } finally {
      lostRunReceipt = null;
      await resumedSubmission.close();
    }
  }

  const pendingPost = await browser.newPage();
  pendingPost.setDefaultTimeout(5000);
  const heldSubmission = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  try {
    runningJobs = [];
    await pendingPost.goto(`${origin}${route}`);
    const field = pendingPost.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await field.fill(file.path);
    await field.press("Enter");
    await pendingPost.getByRole("button", { name: "作为新番号入库", exact: true }).click();
    lostRunReceipt = { ...jobFixture, state: "prepared", active: false, position: 0 };
    holdSubmission = heldSubmission;
    const confirmSubmit = pendingPost.getByRole("button", { name: "确认提交", exact: true });
    await confirmSubmit.waitFor();
    const beforeSubmit = reads.length;
    await confirmSubmit.click();
    await waitForJobsRead(heldSubmission, "held submission");
    await pendingPost.reload();
    const recheck = pendingPost.getByRole("button", { name: "重新核对接单状态", exact: true });
    await recheck.click();
    await pendingPost.locator("#notice").getByText(/原提交仍可能在处理/).waitFor();
    assert.equal(await recheck.isVisible(), true, "the prepared record is not final while the first POST is still in flight");
    lostRunReceipt = null;
    heldSubmission.release.resolve();
    await recheck.click();
    await recheck.waitFor({ state: "hidden" });
    await pendingPost.locator("#tasks .task").getByText("排队中", { exact: true }).waitFor();
    assert.deepEqual(reads.slice(beforeSubmit).filter(({ method }) => method === "POST").map(({ action }) => action), ["run"]);
  } finally {
    holdSubmission = lostRunReceipt = null;
    heldSubmission.release.resolve();
    await pendingPost.close();
  }

  for (const obsoletePost of [false, true]) {
    const cached = await browser.newPage();
    cached.setDefaultTimeout(5000);
    const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    const prepared = { ...jobFixture, state: "prepared", active: false, position: 0 };
    try {
      runningJobs = [];
      await cached.route(`**/jobs/${jobFixture.id}`, (route) => route.fulfill({ json: prepared }));
      await cached.goto(`${origin}${route}`);
      const source = cached.getByRole("textbox", { name: "视频或文件夹完整路径" });
      const row = cached.locator("#queue .queue-pick");
      if (obsoletePost) {
        unlistedMigration = { marker: { source: active.path }, hideAfterRun: true };
        await source.fill(file.path);
        await source.press("Enter");
        await cached.getByRole("button", { name: "作为新番号入库", exact: true }).click();
        holdSubmission = held;
        await cached.getByRole("button", { name: "确认提交", exact: true }).click();
        await waitForJobsRead(held, "submission by the older document");
      }

      const latestKey = await cached.evaluate(async (job) => {
        const { rememberPendingIntakeSubmission } = await import("/modules/fanhao/file-workflows/intake-queue-draft.js");
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        const key = rememberPendingIntakeSubmission(job);
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        return key;
      }, prepared);
      assert.ok(latestKey);
      const recheck = cached.getByRole("button", { name: "重新核对接单状态", exact: true });
      await recheck.waitFor();

      if (obsoletePost) {
        const late = cached.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}/run`));
        held.release.resolve();
        await (await late).finished();
        await cached.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await row.count(), 1, "an older POST response cannot use the newer receipt to remove a queue row");
        assert.equal(await recheck.isVisible(), true, "the newer recovery still belongs to the same job");
      } else {
        await source.fill(file.path);
        await source.press("Enter");
        await cached.locator("#notice").getByText(/已在执行队列/).waitFor();
        assert.equal(await row.count(), 0, "a restored document immediately protects a newly claimed source");
      }

      const beforeCheck = reads.length;
      const exact = cached.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}`)
        && response.request().method() === "GET");
      await recheck.click();
      await (await exact).finished();
      await recheck.waitFor({ state: "hidden" });
      assert.ok(reads.slice(beforeCheck).every(({ method }) => method === "GET"));
    } finally {
      holdSubmission = unlistedMigration = null;
      held.release.resolve();
      await cached.close();
    }
  }

  for (const outcome of ["prepared", "completed", "transient", "corrupt-storage"]) {
    const cached = await browser.newPage();
    cached.setDefaultTimeout(5000);
    const key = "fanhao.intake.detached-submissions.v1";
    const prepared = { ...jobFixture, state: "prepared", active: false, position: 0 };
    let exactReads = 0;
    let available = outcome !== "transient";
    try {
      runningJobs = [];
      await cached.addInitScript(({ key, prepared }) => {
        sessionStorage.setItem(key, JSON.stringify([{ ...prepared, receiptKey: "fixture-settled-elsewhere" }]));
      }, { key, prepared });
      await cached.route(`**/jobs/${jobFixture.id}`, (route) => {
        exactReads++;
        return available ? route.fulfill({ json: { ...prepared, state: outcome === "completed" ? "completed" : "prepared" } })
          : route.fulfill({ status: 503, json: { error: "测试任务回执暂时不可读。" } });
      });
      await cached.goto(`${origin}${route}`);
      const recheck = cached.getByRole("button", { name: "重新核对接单状态", exact: true });
      await recheck.waitFor();

      const beforeReturn = reads.length;
      const response = cached.waitForResponse((result) => result.request().method() === "GET"
        && result.url().endsWith(outcome === "corrupt-storage" ? "/intake/jobs" : `/jobs/${jobFixture.id}`));
      await cached.evaluate(({ key, outcome }) => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        if (outcome === "corrupt-storage") sessionStorage.setItem(key, "{");
        else sessionStorage.removeItem(key);
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      }, { key, outcome });
      await (await response).finished();

      if (outcome === "corrupt-storage") {
        assert.equal(await recheck.isVisible(), true, "unreadable storage must not retire a still-unknown attempt");
        assert.equal(exactReads, 0);
      } else if (outcome === "transient") {
        await recheck.waitFor();
        assert.equal(exactReads, 1);
        available = true;
        await recheck.click();
        await recheck.waitFor({ state: "hidden" });
        assert.equal(exactReads, 2, "a temporary error allows one explicit check without repeating the return load");
      } else {
        await recheck.waitFor({ state: "hidden" });
        assert.equal(exactReads, 1, "a settled receipt is automatically verified once after returning");
        if (outcome === "completed") await cached.getByText("本次完成 1", { exact: true }).waitFor({ state: "attached" });
      }
      assert.ok(reads.slice(beforeReturn).every(({ method }) => method === "GET"), "verifying a settled receipt performs no writes");
    } finally {
      await cached.close();
    }
  }

  for (const changed of ["added", "cleared", "replaced-cancellation"]) {
    const cached = await browser.newPage();
    cached.setDefaultTimeout(5000);
    const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers(), applied: Promise.withResolvers() };
    const key = "fanhao.intake.wash-queue.v1";
    const saved = () => cached.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), key);
    const marked = { path: file.path, code: file.code, size: file.size, jobId: jobFixture.id, requeueAfterCancellation: true };
    const current = changed === "cleared" ? { path: file.path, code: file.code, size: file.size, jobId: "" }
      : changed === "replaced-cancellation" ? { ...marked, cancellationReceiptKey: "fixture-newer-cancel" } : marked;
    try {
      runningJobs = changed === "replaced-cancellation" ? [{ ...jobFixture, state: "blocked", active: false }] : [];
      if (changed === "cleared") await cached.addInitScript(({ key, marked }) => {
        sessionStorage.setItem(key, JSON.stringify({ entries: [marked], selected: marked.path }));
      }, { key, marked });
      await cached.goto(`${origin}${route}`);
      if (changed === "replaced-cancellation") {
        holdCancellation = held;
        await cached.getByRole("button", { name: "放弃并重新核对", exact: true }).click();
        await waitForJobsRead(held, "cancellation by the older document");
        assert.equal((await saved()).entries[0].jobId, jobFixture.id);
      }

      await cached.evaluate(({ key, current }) => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        sessionStorage.setItem(key, JSON.stringify({ entries: [current], selected: current.path }));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      }, { key, current });
      const restore = cached.locator("#restoreQueueDraft");
      await restore.waitFor();

      if (changed === "replaced-cancellation") {
        const late = cached.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}/cancel`));
        held.release.resolve();
        await held.applied.promise;
        await (await late).finished();
        await cached.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await cached.locator("#queueCount").textContent(), "0",
          "an old cancellation response must not requeue into the restored document");
        assert.equal((await saved()).entries[0].cancellationReceiptKey, current.cancellationReceiptKey);
      }

      const source = cached.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(active.path);
      await source.press("Enter");
      await cached.locator("#queue .queue-pick").filter({ hasText: active.name }).waitFor();
      const cachedEntry = (await saved()).entries.find(({ path }) => path === file.path);
      assert.equal(cachedEntry.jobId, current.jobId);
      assert.equal(cachedEntry.requeueAfterCancellation, current.requeueAfterCancellation);
      assert.equal(cachedEntry.cancellationReceiptKey, current.cancellationReceiptKey);

      await source.fill(file.path);
      await source.press("Enter");
      if (changed === "cleared") await cached.locator("#queue .queue-pick").filter({ hasText: file.name }).waitFor();
      else {
        await cached.locator("#notice").getByText(/取消结果尚未确认.*恢复待核对清单/).waitFor();
        assert.equal(await cached.locator("#queueCount").textContent(), "1");
      }
    } finally {
      holdCancellation = null;
      held.release.resolve();
      await cached.close();
      cancelReceipt = undefined;
    }
  }

  const restoredPage = await browser.newPage();
  restoredPage.setDefaultTimeout(5000);
  const abandonedScan = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  try {
    runningJobs = [];
    await restoredPage.addInitScript((entry) => {
      sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify({ entries: [entry], selected: entry.path }));
      const originalFetch = window.fetch.bind(window);
      window.fetch = (url, options) => originalFetch(url,
        String(url).endsWith("/intake/scan") ? { ...options, signal: undefined } : options);
    }, file);
    await restoredPage.route("**/intake/scan", async (route) => {
      if (route.request().postDataJSON().path !== file.path) return route.continue();
      const response = await route.fetch();
      abandonedScan.arrived.resolve();
      await abandonedScan.release.promise;
      await route.fulfill({ response });
    });
    await restoredPage.goto(`${origin}${route}`);
    const restore = restoredPage.locator("#restoreQueueDraft");
    const clear = restoredPage.locator("#clearQueueDraft");
    await restore.click();
    await waitForJobsRead(abandonedScan, "draft scan before navigation");
    assert.ok(await restore.isDisabled());

    await restoredPage.evaluate((entry) => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify({ entries: [entry], selected: entry.path }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    }, active);
    assert.ok(await restore.isEnabled(), "the returned draft should be restorable while the previous scan is still held");
    assert.ok(await clear.isEnabled(), "clearing the returned draft must not wait for a retired scan either");
    await restore.click();
    const rows = restoredPage.locator("#queue .queue-pick");
    await rows.filter({ hasText: active.name }).waitFor();
    const lateScan = restoredPage.waitForResponse((response) => response.url().endsWith("/intake/scan")
      && response.request().postDataJSON().path === file.path);
    abandonedScan.release.resolve();
    await (await lateScan).finished();
    await restoredPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await rows.count(), 1, "the retired scan cannot restore an older entry into the current queue");
    assert.equal(await rows.filter({ hasText: active.name }).count(), 1);
    assert.equal(await restore.isVisible(), false);
  } finally {
    abandonedScan.release.resolve();
    await restoredPage.unrouteAll({ behavior: "wait" });
    await restoredPage.close();
  }

  for (const returnBeforeResponse of [false, true]) {
    const scanPage = await browser.newPage();
    scanPage.setDefaultTimeout(5000);
    const oldScan = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    try {
      runningJobs = [];
      await scanPage.addInitScript(() => {
        const originalFetch = window.fetch.bind(window);
        window.fetch = (url, options) => originalFetch(url,
          String(url).endsWith("/intake/scan") ? { ...options, signal: undefined } : options);
      });
      await scanPage.route("**/intake/scan", async (route) => {
        if (route.request().postDataJSON().path !== file.path) return route.continue();
        const response = await route.fetch();
        oldScan.arrived.resolve();
        await oldScan.release.promise;
        await route.fulfill({ response });
      });
      await scanPage.goto(`${origin}${route}`);
      const input = scanPage.getByRole("textbox", { name: "视频或文件夹完整路径" });
      const rows = scanPage.locator("#queue .queue-pick");
      const returnToPage = () => scanPage.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      const scanCurrent = async () => {
        await input.fill(active.path);
        await input.press("Enter");
        await rows.filter({ hasText: active.name }).waitFor();
      };
      await input.fill(file.path);
      await input.press("Enter");
      await waitForJobsRead(oldScan, "manual scan before navigation");
      await scanPage.evaluate((entry) => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify({ entries: [entry], selected: entry.path }));
      }, active);

      if (returnBeforeResponse) {
        await returnToPage();
        await scanCurrent();
      }
      const lateScan = scanPage.waitForResponse((response) => response.url().endsWith("/intake/scan")
        && response.request().postDataJSON().path === file.path);
      oldScan.release.resolve();
      await (await lateScan).finished();
      await scanPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const savedPaths = await scanPage.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")).entries.map(({ path }) => path));
      assert.deepEqual(savedPaths, [active.path], "a retired manual scan must not overwrite the latest draft");
      assert.equal(await rows.filter({ hasText: file.name }).count(), 0,
        "a retired manual scan must not add a row, even when the page has returned");
      if (!returnBeforeResponse) {
        await returnToPage();
        await scanCurrent();
      }
      assert.equal(await rows.count(), 1);
    } finally {
      oldScan.release.resolve();
      await scanPage.unrouteAll({ behavior: "wait" });
      await scanPage.close();
    }
  }

  for (const phase of ["index", "source"]) {
    const comparePage = await browser.newPage();
    comparePage.setDefaultTimeout(5000);
    const oldCompare = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    const returnBeforeResponse = phase === "source";
    let held = false, sourceReads = 0;
    try {
      runningJobs = [];
      await comparePage.addInitScript(() => {
        const originalFetch = window.fetch.bind(window);
        window.fetch = (url, options) => originalFetch(url,
          String(url).endsWith("/intake/compare") ? { ...options, signal: undefined } : options);
      });
      await comparePage.route("**/intake/compare", async (route) => {
        const request = route.request().postDataJSON();
        if (request.path !== file.path) return route.continue();
        const holdResponse = request.phase === phase && !held;
        if (holdResponse) held = true;
        if (request.phase === "source") sourceReads++;
        const received = await route.fetch();
        const result = await received.json();
        if (request.phase === "source") result.source.probe.duration = holdResponse ? 225 : 120;
        if (holdResponse) {
          oldCompare.arrived.resolve();
          await oldCompare.release.promise;
        }
        return route.fulfill({ json: result });
      });
      await comparePage.goto(`${origin}${route}`);
      const pathInput = comparePage.getByRole("textbox", { name: "视频或文件夹完整路径" });
      const comparisonTable = comparePage.locator("#compareTable");
      await pathInput.fill(file.path);
      await pathInput.press("Enter");
      await waitForJobsRead(oldCompare, `comparison ${phase} before navigation`);
      if (returnBeforeResponse) await comparePage.locator("#tagU").check();
      await comparePage.evaluate((entry) => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify({ entries: [entry], selected: entry.path }));
      }, active);
      const returnToPage = () => comparePage.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      if (returnBeforeResponse) {
        await returnToPage();
        await comparisonTable.getByText("2 分 0 秒", { exact: true }).waitFor();
      }
      const late = comparePage.waitForResponse((response) => response.url().endsWith("/intake/compare")
        && response.request().postDataJSON().phase === phase);
      oldCompare.release.resolve();
      await (await late).finished();
      await comparePage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const savedPaths = await comparePage.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")).entries.map(({ path }) => path));
      assert.ok(savedPaths.includes(active.path), "late comparison results must preserve a newer document's draft");
      if (returnBeforeResponse) {
        assert.equal(sourceReads, 2, "returning should start only one replacement source comparison");
        assert.equal(await comparisonTable.getByText("3 分 45 秒", { exact: true }).count(), 0);
        assert.equal(await comparePage.locator("#tagU").isChecked(), true);
      } else {
        assert.deepEqual(savedPaths, [active.path]);
        assert.equal(sourceReads, 0, "an inactive index response must not start source details");
        await returnToPage();
        await comparisonTable.getByText("2 分 0 秒", { exact: true }).waitFor();
      }
    } finally {
      oldCompare.release.resolve();
      await comparePage.unrouteAll({ behavior: "wait" });
      await comparePage.close();
    }
  }

  for (const mutation of ["submission", "cancellation", "submission-from-list"]) {
    const submitting = mutation !== "cancellation", settledByList = mutation === "submission-from-list";
    const previous = { ...jobFixture, state: "blocked", active: false };
    const unrelated = { ...jobFixture, id: "8f622992-6e10-403e-a0db-78fba2887968", source: active.path, code: active.code };
    runningJobs = submitting ? [] : [previous];
    const waiting = await browser.newPage();
    const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    let receiptReads = 0;
    try {
      if (settledByList) await waiting.addInitScript((id) => {
        const request = window.fetch.bind(window);
        window.fetch = (url, options) => request(url, String(url).endsWith(`/jobs/${id}`) ? { ...options, signal: undefined } : options);
      }, jobFixture.id);
      const initial = waiting.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      await waiting.goto(`${origin}${route}`);
      await (await initial).finished();
      const source = waiting.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(file.path);
      await source.press("Enter");
      const action = waiting.locator("#addNew");
      await waiting.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
      if (submitting) {
        await action.click();
        await waiting.locator("#confirm").waitFor();
        lostRunReceipt = { ...jobFixture, state: "completed", active: false };
      } else lostCancel = "deleted";
      const routePattern = submitting ? `**/jobs/${jobFixture.id}` : `**/jobs/${jobFixture.id}?cancelReceipt=1`;
      await waiting.route(routePattern, async (route) => {
        receiptReads++;
        held.arrived.resolve();
        await held.release.promise;
        await route.continue();
      });
      runningJobs = submitting ? [unrelated] : [previous, unrelated];
      const start = reads.length;
      await waiting.getByRole("button", { name: submitting ? "确认提交" : "放弃并重新核对", exact: true }).click();
      await waitForJobsRead(held);
      await waiting.locator("#tasks .task").filter({ hasText: active.code }).getByText("排队中", { exact: true }).waitFor({ timeout: 1500 });
      assert.equal(await action.isDisabled(), true, "the affected source stays disabled while its own receipt is unresolved");
      const saved = () => waiting.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
      assert.equal((await saved()).entries.find((entry) => entry.path === file.path)?.jobId, jobFixture.id);
      await waiting.locator(".open-history:visible").click();
      const history = waiting.locator("#history");
      await history.getByText(new RegExp(`${active.code}.*排队中`)).waitFor({ timeout: 1500 });
      await history.getByRole("button", { name: "关闭", exact: true }).click();
      await action.dispatchEvent("click");
      assert.equal(receiptReads, 1, "an unrelated refresh does not repeat the held receipt read");

      if (settledByList) {
        await waiting.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [unrelated, lostRunReceipt];
        await waiting.evaluate(() => window.dispatchEvent(new Event("focus")));
        await waiting.getByText("本次完成 1", { exact: true }).waitFor({ state: "attached" });
        lostRunReceipt = { ...jobFixture, state: "prepared", active: false };
      }
      const late = settledByList ? waiting.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}`)) : null;
      held.release.resolve();
      if (late) await (await late).finished();
      if (submitting) {
        await waiting.getByText("本次完成 1", { exact: true }).waitFor({ state: "attached" });
        assert.equal((await saved())?.entries.length ?? 0, 0);
        assert.equal(await waiting.locator("#notice").getByText(/原任务仍待确认/).count(), 0);
      } else {
        await waiting.locator("#notice").getByText(/保留了 1 个暂存文件/).waitFor();
        assert.equal(await waiting.locator("#queue .queue-pick").filter({ hasText: file.name }).count(), 1);
        assert.equal((await saved()).entries.find((entry) => entry.path === file.path)?.jobId, "");
      }
      assert.deepEqual(reads.slice(start).filter(({ action, method }) => method === "POST" && ["prepare", "run", "cancel"].includes(action))
        .map(({ action }) => action), submitting ? ["run"] : ["cancel"]);
    } finally {
      held.release.resolve();
      lostRunReceipt = null;
      lostCancel = "";
      cancelReceipt = undefined;
      await waiting.close();
    }
  }

  for (const outcome of ["blocked", "queued", "kept"]) {
    const initiallyActive = outcome !== "blocked";
    const kept = outcome === "kept";
    runningJobs = initiallyActive ? [] : [{ ...jobFixture, state: "blocked", active: false }];
    const restoredAfterCancel = await browser.newPage();
    restoredAfterCancel.setDefaultTimeout(5000);
    const cancellation = { arrived: Promise.withResolvers(), release: Promise.withResolvers(), applied: Promise.withResolvers() };
    try {
      await restoredAfterCancel.goto(`${origin}${route}`);
      const source = restoredAfterCancel.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(file.path);
      await source.press("Enter");
      await restoredAfterCancel.locator("#compareTable").getByText(initiallyActive ? "文件存在" : "文件存在，迁移待处理", { exact: true }).waitFor();
      if (initiallyActive) {
        await restoredAfterCancel.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [jobFixture];
        await restoredAfterCancel.evaluate(() => window.dispatchEvent(new Event("focus")));
        await restoredAfterCancel.locator("#tasks .task").filter({ hasText: file.code }).getByText("排队中", { exact: true }).waitFor();
      }
      holdCancellation = cancellation;
      if (kept) lostCancel = "kept";
      const before = reads.length;
      await restoredAfterCancel.getByRole("button", { name: initiallyActive ? "取消" : "放弃并重新核对", exact: true }).click();
      await waitForJobsRead(cancellation);
      await restoredAfterCancel.reload();
      const restore = restoredAfterCancel.locator("#restoreQueueDraft");
      const draft = () => restoredAfterCancel.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
      assert.equal((await draft()).entries[0].jobId, jobFixture.id);
      assert.equal((await draft()).entries[0].requeueAfterCancellation, true, "cancellation must also protect an existing draft row");
      await restore.click();
      await restoredAfterCancel.locator("#queueDraftStatus").getByText("还有 1 项未恢复，可重试或清除。", { exact: true }).waitFor();
      assert.equal((await draft()).entries[0].jobId, jobFixture.id, "a reload must not consume an exact draft while its original task still owns the source");
      assert.ok(reads.slice(before).every(({ action }) => action !== "scan"), "waiting for cancellation does not scan a task's reserved source");

      cancellation.release.resolve();
      await cancellation.applied.promise;
      await restore.click();
      if (kept) {
        await restore.waitFor({ state: "hidden" });
        const task = restoredAfterCancel.locator("#tasks .task").filter({ hasText: file.code });
        await task.getByText("待处理", { exact: true }).waitFor();
        assert.equal(await task.getByRole("button", { name: "重试", exact: true }).isEnabled(), true);
        assert.equal(await restoredAfterCancel.locator("#queueCount").textContent(), "0");
        assert.equal(await draft(), null, "the retained plan retires its provisional cancellation binding");
        assert.deepEqual(reads.slice(before).filter(({ method }) => method === "POST").map(({ action }) => action), ["cancel"]);
        continue;
      }
      await restoredAfterCancel.locator("#queue .queue-pick").filter({ hasText: file.name }).waitFor();
      await restore.waitFor({ state: "hidden" });
      assert.equal(await restoredAfterCancel.locator("#queueCount").textContent(), "1");
      assert.equal((await draft()).entries[0].jobId, "", "confirmed removal releases the old draft binding");
      assert.deepEqual(reads.slice(before).filter(({ method, action }) => method === "POST" && action !== "compare").map(({ action }) => action), ["cancel", "scan"]);
    } finally {
      holdCancellation = null;
      cancellation.release.resolve();
      cancelReceipt = undefined;
      lostCancel = "";
      await restoredAfterCancel.close();
    }
  }

  for (const mode of ["recover", "refused", "discard-prepared"]) {
    const prepared = mode === "discard-prepared";
    const originalJob = jobFixture;
    const member = makeItem(73);
    if (mode === "recover") {
      items.set(member.path, member);
      jobFixture = { ...jobFixture, package: { loose: true, videos: [file, member] } };
    }
    runningJobs = prepared ? [{ ...jobFixture, state: "prepared", active: false }] : [];
    const recovery = await browser.newPage();
    recovery.setDefaultTimeout(5000);
    const cancellation = { arrived: Promise.withResolvers(), release: Promise.withResolvers(), applied: Promise.withResolvers(), reject: mode === "refused" };
    let cancelStarted = false;
    try {
      await recovery.goto(`${origin}${route}`);
      const draft = () => recovery.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
      const row = recovery.locator("#queue .queue-pick").filter({ hasText: file.name });
      if (prepared) {
        await recovery.locator(".open-history:visible").click();
        await recovery.locator("#history").getByText(/FIX-001.*待确认/).waitFor();
      } else {
        const source = recovery.getByRole("textbox", { name: "视频或文件夹完整路径" });
        await source.fill(file.path);
        await source.press("Enter");
        await recovery.getByRole("button", { name: "作为新番号入库", exact: true }).click();
        await recovery.getByRole("button", { name: "确认提交", exact: true }).click();
        await recovery.locator("#tasks .task").filter({ hasText: file.code }).getByText("排队中", { exact: true }).waitFor();
        await row.waitFor({ state: "detached" });
      }
      assert.equal(await draft(), null, "there is no unsent row after acceptance or in prepared history");
      holdCancellation = cancellation;
      const before = reads.length;
      await recovery.getByRole("button", { name: prepared ? "放弃" : "取消", exact: true }).click();
      await waitForJobsRead(cancellation);
      cancelStarted = true;
      if (mode === "refused") {
        cancellation.release.resolve();
        await recovery.locator("#notice").getByText("测试任务已进入收尾阶段，无法取消。", { exact: true }).waitFor();
        assert.equal(await draft(), null, "a known cancellation failure clears provisional recovery");
      } else {
        await recovery.reload();
        if (prepared) {
          assert.equal(await draft(), null, "discarding a prepared plan does not create a requeue draft");
        } else {
          const restore = recovery.locator("#restoreQueueDraft");
          await restore.waitFor();
          assert.equal((await draft()).entries[0].jobId, jobFixture.id);
          await restore.click();
          const waiting = recovery.locator("#queueDraftStatus").getByText("还有 1 项未恢复，可重试或清除。", { exact: true });
          await waiting.waitFor();
          assert.equal(await row.count(), 0);
          cancellation.release.resolve();
          await cancellation.applied.promise;
          const confirmed = cancelReceipt;
          cancelReceipt = undefined;
          const unknown = recovery.waitForResponse((response) => response.url().endsWith(`/jobs/${jobFixture.id}?cancelReceipt=1`) && response.status() === 404);
          await restore.click();
          await (await unknown).finished();
          await waiting.waitFor();
          assert.ok(reads.slice(before).every(({ action }) => action !== "scan"), "a missing job without a cancellation receipt is not proof to requeue");

          const source = recovery.getByRole("textbox", { name: "视频或文件夹完整路径" });
          await source.fill(file.path);
          await source.press("Enter");
          await recovery.locator("#notice").getByText(/取消结果尚未确认.*恢复待核对清单/).waitFor();
          assert.equal(await row.count(), 0, "manual add must not bypass the exact cancellation receipt");
          assert.equal((await draft()).entries[0].jobId, jobFixture.id);
          assert.equal((await draft()).entries[0].requeueAfterCancellation, true);
          assert.deepEqual((await draft()).entries[0].cancellationPaths, [file.path, member.path]);

          await source.fill(member.path);
          await source.press("Enter");
          await recovery.locator("#notice").getByText(/取消结果尚未确认.*恢复待核对清单/).waitFor();
          assert.equal(await recovery.locator("#queue .queue-pick").count(), 0,
            "a former member scanned on its own still belongs to the pending cancellation");

          cancelReceipt = confirmed;
          await restore.click();
          await row.waitFor();
          assert.equal(await row.count(), 1);
          await restore.waitFor({ state: "hidden" });
          assert.equal((await draft()).entries[0].jobId, "");
        }
      }
      assert.deepEqual(reads.slice(before).filter(({ method, action }) => method === "POST" && action !== "compare").map(({ action }) => action),
        mode === "recover" ? ["cancel", "scan", "scan", "scan"] : ["cancel"]);
    } finally {
      holdCancellation = null;
      cancellation.release.resolve();
      if (cancelStarted) await cancellation.applied.promise;
      cancelReceipt = undefined;
      await recovery.close();
      jobFixture = originalJob;
      if (mode === "recover") items.delete(member.path);
    }
  }

  for (const scenario of ["path-alias", "grouped", "grouped-lost-receipt"]) {
    const regrouped = scenario !== "path-alias", missingReply = scenario === "grouped-lost-receipt";
    const alias = { ...file, path: file.path.toLowerCase(), name: file.name.toLowerCase() };
    const primary = { ...alias, path: alias.path.replace(".mp4", "-CD1.mp4"), name: alias.name.replace(".mp4", "-CD1.mp4") };
    const secondary = { path: alias.path.replace(".mp4", "-CD2.mp4"), name: alias.name.replace(".mp4", "-CD2.mp4") };
    const reviewItem = regrouped ? { ...primary, package: { loose: true, mediaFingerprint: "regrouped-parts",
      videos: [primary, secondary], ads: [], subtitles: [], extras: 0 } } : alias;
    items.set(reviewItem.path, reviewItem);
    runningJobs = [{ ...jobFixture, source: regrouped ? secondary.path.toUpperCase() : jobFixture.source, state: "blocked", active: false }];
    const aliasReview = await browser.newPage();
    aliasReview.setDefaultTimeout(5000);
    try {
      await aliasReview.goto(`${origin}${route}`);
      await aliasReview.locator("#tasksPanel").waitFor();
      const source = aliasReview.locator(".side").getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(reviewItem.path);
      await source.press("Enter");
      await aliasReview.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
      if (regrouped) await aliasReview.locator("#queue .queue-pick").getByText("2 段 · 按原名入库", { exact: true }).waitFor();
      await aliasReview.locator("#tagU").check();
      const before = reads.length;
      if (missingReply) lostCancel = "deleted";
      await aliasReview.getByRole("button", { name: "放弃并重新核对", exact: true }).click();
      await aliasReview.locator("#notice").getByText(/保留了 1 个暂存文件/).waitFor();
      assert.equal(await aliasReview.locator("#queueCount").textContent(), "1", regrouped
        ? "cancelling a former standalone task cannot re-add a segment already queued in a group"
        : "a differently cased Windows path must not create a second review row");
      assert.equal(await aliasReview.locator('#queue .queue-row[aria-current="true"] .queue-pick').getAttribute("title"), reviewItem.path);
      assert.equal(await aliasReview.locator("#tagU").isChecked(), true);
      const saved = await aliasReview.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
      assert.deepEqual(saved.entries.map(({ path, jobId }) => [path, jobId]), [[reviewItem.path, ""]]);
      assert.deepEqual(reads.slice(before).filter(({ method }) => method === "POST").map(({ action }) => action), ["cancel"]);
      assert.equal(reads.slice(before).filter(({ action, method }) => method === "GET" && action === jobFixture.id).length,
        missingReply ? 1 : 0);
    } finally {
      lostCancel = "";
      cancelReceipt = undefined;
      items.delete(reviewItem.path);
      await aliasReview.close();
    }
  }

  for (const newerWins of [false, true]) {
    const primary = { path: "X:\\Fixture\\FIX-081-CD1.mp4", name: "FIX-081-CD1.mp4", code: "FIX-081", size: 281 };
    const secondary = { path: "X:\\Fixture\\FIX-081-CD2.mp4", name: "FIX-081-CD2.mp4", code: primary.code, size: 282 };
    const alias = { ...primary, path: primary.path.toLowerCase(), name: primary.name.toLowerCase() };
    const grouped = { ...primary, size: 381, fixtureDuration: 120, package: { loose: true, mediaFingerprint: "draft-fixture-loose-group",
      videos: [{ path: primary.path, name: primary.name }, { path: secondary.path, name: secondary.name }], ads: [], subtitles: [], extras: 0 } };
    items.set(alias.path, alias);
    items.set(secondary.path, grouped);
    runningJobs = [];
    const restoreGroup = await browser.newPage();
    restoreGroup.setDefaultTimeout(5000);
    const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    try {
      await restoreGroup.addInitScript((entry) => sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify({ entries: [entry], selected: entry.path })), secondary);
      await restoreGroup.goto(`${origin}${route}`);
      const source = restoreGroup.getByRole("textbox", { name: "视频或文件夹完整路径" });
      const sourceRead = restoreGroup.waitForResponse((response) => response.url().endsWith("/intake/compare")
        && response.request().postDataJSON().phase === "source");
      await source.fill(alias.path);
      await source.press("Enter");
      await (await sourceRead).finished();
      await restoreGroup.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
      const choice = await restoreGroup.locator("#actorTarget").inputValue();
      await restoreGroup.locator("#tagU").check();
      await restoreGroup.locator("#code").fill("FIX-099");
      const expected = newerWins ? { ...grouped, size: 481, fixtureDuration: 180,
        package: { ...grouped.package, mediaFingerprint: "newer-draft-fixture-loose-group" } } : grouped;
      if (newerWins) await restoreGroup.route("**/intake/scan", async (route) => {
        if (route.request().postDataJSON().path !== secondary.path) return route.continue();
        const response = await route.fetch();
        held.arrived.resolve();
        await held.release.promise;
        await route.fulfill({ response });
      });
      else items.set(alias.path, { ...grouped, path: alias.path, name: alias.name });
      const before = reads.length;
      await restoreGroup.locator("#restoreQueueDraft").click();
      if (newerWins) {
        await waitForJobsRead(held);
        items.set(alias.path, { ...expected, path: alias.path, name: alias.name });
        await source.fill(alias.path);
        await source.press("Enter");
        await restoreGroup.locator("#compareTable").getByText("3 分 0 秒", { exact: true }).waitFor();
        await restoreGroup.locator("#tagU").check();
        await restoreGroup.locator("#code").fill("FIX-099");
        held.release.resolve();
      }
      await restoreGroup.locator("#queueDraft").waitFor({ state: "hidden" });
      const row = restoreGroup.locator('#queue .queue-row[aria-current="true"]');
      await row.getByText("2 段 · 按原名入库", { exact: true }).waitFor();
      await restoreGroup.locator("#compareTable").getByText(newerWins ? "3 分 0 秒" : "2 分 0 秒", { exact: true }).waitFor();
      assert.equal(await row.locator(".queue-pick").getAttribute("title"), alias.path);
      assert.equal(await restoreGroup.locator("#queueCount").textContent(), "1");
      assert.equal(await restoreGroup.locator("#actorTarget").inputValue(), choice);
      assert.equal(await restoreGroup.locator("#tagU").isChecked(), true);
      assert.equal(await restoreGroup.locator("#code").inputValue(), "FIX-099");
      assert.equal(await restoreGroup.locator("#addNew").isDisabled(), true, "the refreshed file must still honor unconfirmed code edits");
      const saved = await restoreGroup.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
      assert.deepEqual(saved.entries.map(({ path, size }) => [path, size]), [[alias.path, expected.size]]);
      assert.ok(reads.slice(before).every(({ method, action }) => method === "GET" || action === "scan" || action === "compare"));
    } finally {
      held.release.resolve();
      items.delete(alias.path);
      items.delete(secondary.path);
      await restoreGroup.close();
    }
  }

  for (const memberJobArrives of [false, true]) {
    const primary = { path: "X:\\Fixture\\FIX-082-CD1.mp4", name: "FIX-082-CD1.mp4", code: "FIX-082", size: 281 };
    const secondary = { path: "X:\\Fixture\\FIX-082-CD2.mp4", name: "FIX-082-CD2.mp4", code: primary.code, size: 282 };
    const alias = { ...secondary, path: secondary.path.toLowerCase(), name: secondary.name.toLowerCase() };
    const group = { ...primary, fixtureDuration: 120, package: { loose: true, mediaFingerprint: "draft-fixture-restored-member",
      videos: [{ path: primary.path, name: primary.name }, { path: secondary.path, name: secondary.name }], ads: [], subtitles: [], extras: 0 } };
    items.set(primary.path, group);
    items.set(alias.path, alias);
    runningJobs = [];
    const memberReview = await browser.newPage();
    memberReview.setDefaultTimeout(5000);
    const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    try {
      await memberReview.addInitScript((entry) => sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify({ entries: [entry], selected: entry.path })), primary);
      await memberReview.goto(`${origin}${route}`);
      const source = memberReview.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(alias.path);
      await source.press("Enter");
      await memberReview.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
      const choice = await memberReview.locator("#actorTarget").inputValue();
      await memberReview.locator("#tagU").check();
      await memberReview.locator("#code").fill("FIX-099");
      let groupScans = 0;
      if (memberJobArrives) await memberReview.route("**/intake/scan", async (route) => {
        if (route.request().postDataJSON().path !== primary.path || ++groupScans !== 1) return route.continue();
        const response = await route.fetch();
        held.arrived.resolve();
        await held.release.promise;
        await route.fulfill({ response });
      });
      const before = reads.length;
      const restore = memberReview.locator("#restoreQueueDraft");
      await restore.click();
      if (memberJobArrives) {
        await waitForJobsRead(held);
        await memberReview.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [{ ...jobFixture, source: secondary.path, code: secondary.code }];
        await memberReview.evaluate(() => window.dispatchEvent(new Event("focus")));
        const task = memberReview.locator("#tasks .task").filter({ hasText: secondary.code });
        await task.getByText("排队中", { exact: true }).waitFor();
        held.release.resolve();
        await memberReview.locator("#queueDraftStatus").getByText("还有 1 项未恢复，可重试或清除。", { exact: true }).waitFor();
        await memberReview.locator("#queueDraftFailures summary").click();
        await memberReview.locator("#queueDraftFailures").getByText(/仍有分段被任务占用/).waitFor();
        assert.equal(await memberReview.locator("#queueCount").textContent(), "1", "the draft cannot publish a group around a newly queued part");
        assert.equal(await memberReview.locator('#queue .queue-row[aria-current="true"] .queue-pick').getAttribute("title"), alias.path);
        assert.equal(await memberReview.locator("#addNew").isDisabled(), true);
        await memberReview.evaluate(() => window.dispatchEvent(new Event("blur")));
        runningJobs = [];
        await memberReview.evaluate(() => window.dispatchEvent(new Event("focus")));
        await task.waitFor({ state: "detached" });
        await restore.click();
      }
      await memberReview.locator("#queueDraft").waitFor({ state: "hidden" });
      assert.equal(await memberReview.locator("#queueCount").textContent(), "1", "the reviewed CD2 alias belongs to the restored loose group");
      const row = memberReview.locator('#queue .queue-row[aria-current="true"]');
      await row.getByText("2 段 · 按原名入库", { exact: true }).waitFor();
      await memberReview.locator("#compareTable").getByText("2 分 0 秒", { exact: true }).waitFor();
      assert.equal(await row.locator(".queue-pick").getAttribute("title"), primary.path);
      assert.equal(await memberReview.locator("#actorTarget").inputValue(), choice);
      assert.equal(await memberReview.locator("#tagU").isChecked(), true);
      assert.equal(await memberReview.locator("#code").inputValue(), "FIX-099");
      assert.equal(await memberReview.locator("#addNew").isDisabled(), true);
      const saved = await memberReview.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
      assert.deepEqual(saved.entries.map(({ path }) => path), [primary.path]);
      assert.equal(saved.selected, primary.path);
      assert.ok(reads.slice(before).every(({ method, action }) => method === "GET" || action === "scan" || action === "compare"));
    } finally {
      held.release.resolve();
      items.delete(primary.path);
      items.delete(alias.path);
      await memberReview.close();
    }
  }

  {
    function looseGroup(number) {
      const code = `FIX-${number}`;
      const part = (index) => ({ path: `X:\\Fixture\\${code}-CD${index}.mp4`, name: `${code}-CD${index}.mp4`, code, size: 280 + index });
      const primary = part(1), secondary = part(2);
      const item = { ...primary, fixtureDuration: 120, package: { loose: true, mediaFingerprint: code,
        videos: [primary, secondary], ads: [], subtitles: [], extras: 0 } };
      return { primary, secondary, item };
    }
    const released = looseGroup("083"), occupied = looseGroup("084");
    const alias = { ...released.secondary, path: released.secondary.path.toLowerCase() };
    const releasedJob = { ...jobFixture, source: released.secondary.path, code: released.secondary.code };
    const occupiedJob = { ...jobFixture, id: "28d64457-f330-42a3-8a06-84095ec0f69b", source: occupied.secondary.path, code: occupied.secondary.code };
    items.set(alias.path, alias);
    items.set(released.primary.path, released.item);
    items.set(occupied.primary.path, occupied.item);
    runningJobs = [];
    const mixed = await browser.newPage();
    mixed.setDefaultTimeout(5000);
    const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    try {
      await mixed.addInitScript((entries) => sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify({ entries, selected: entries[0].path })),
        [released.primary, file, occupied.primary]);
      await mixed.goto(`${origin}${route}`);
      const source = mixed.getByRole("textbox", { name: "视频或文件夹完整路径" });
      await source.fill(alias.path);
      await source.press("Enter");
      await mixed.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
      await mixed.locator("#tagU").check();
      await mixed.locator("#code").fill("FIX-099");
      await mixed.evaluate(() => window.dispatchEvent(new Event("blur")));
      runningJobs = [releasedJob, occupiedJob];
      await mixed.evaluate(() => window.dispatchEvent(new Event("focus")));
      const oldJob = mixed.locator("#tasks .task").filter({ hasText: releasedJob.code });
      const busyJob = mixed.locator("#tasks .task").filter({ hasText: occupiedJob.code });
      await oldJob.getByText("排队中", { exact: true }).waitFor();
      await busyJob.getByText("排队中", { exact: true }).waitFor();
      await mixed.route("**/intake/scan", async (route) => {
        if (route.request().postDataJSON().path !== released.primary.path) return route.continue();
        const response = await route.fetch();
        held.arrived.resolve();
        await held.release.promise;
        await route.fulfill({ response });
      });
      const before = reads.length;
      await mixed.locator("#restoreQueueDraft").click();
      await waitForJobsRead(held);
      await mixed.evaluate(() => window.dispatchEvent(new Event("blur")));
      runningJobs = [occupiedJob];
      const deletion = mixed.waitForResponse((response) => response.url().endsWith(`/jobs/${releasedJob.id}`) && response.status() === 404);
      await mixed.evaluate(() => window.dispatchEvent(new Event("focus")));
      await (await deletion).finished();
      await oldJob.waitFor({ state: "detached" });
      held.release.resolve();

      await mixed.locator("#notice").getByText(/^已恢复 /).waitFor();
      assert.equal(await mixed.locator("#queueDraftStatus").textContent(), "还有 1 项未恢复，可重试或清除。");
      await mixed.locator("#queueDraftFailures summary").click();
      await mixed.locator("#queueDraftFailures").getByText(/FIX-084.*分段被任务占用/).waitFor();
      assert.equal(await mixed.locator("#queueCount").textContent(), "2", "the released group and unrelated free video both recover on the first pass");
      const groupRow = mixed.locator('#queue .queue-row[aria-current="true"]');
      await groupRow.getByText("2 段 · 按原名入库", { exact: true }).waitFor();
      await mixed.locator("#compareTable").getByText("2 分 0 秒", { exact: true }).waitFor();
      assert.equal(await groupRow.locator(".queue-pick").getAttribute("title"), released.primary.path);
      assert.equal(await mixed.locator("#tagU").isChecked(), true);
      assert.equal(await mixed.locator("#code").inputValue(), "FIX-099");
      await busyJob.getByText("排队中", { exact: true }).waitFor();
      assert.ok(reads.slice(before).every(({ method, action }) => method === "GET" || action === "scan" || action === "compare"));
    } finally {
      held.release.resolve();
      for (const path of [alias.path, released.primary.path, occupied.primary.path]) items.delete(path);
      await mixed.close();
    }
  }

  const receiptDraft = await browser.newPage();
  receiptDraft.setDefaultTimeout(5000);
  try {
    const parts = [bundle, ...Array.from({ length: 4 }, (_, index) => makeItem(26 + index, folder))];
    const packageJob = { ...jobFixture, source: bundle.path, code: bundle.code,
      package: { folder, videos: parts.map(({ path, name }) => ({ path, name })) } };
    const draft = mergeIntakeQueueDraft({ entries: [], selected: "" }, parts, bundle.path, [packageJob]);
    draft.entries.push({ ...file, jobId: packageJob.id });
    await receiptDraft.addInitScript((value) => sessionStorage.setItem("fanhao.intake.wash-queue.v1", JSON.stringify(value)), draft);
    runningJobs = [];
    lostRunReceipt = { ...packageJob, state: "completed", active: false, position: 0 };
    failJobDetail = true;
    await receiptDraft.goto(`${origin}${route}`);
    const restore = receiptDraft.locator("#restoreQueueDraft");
    const beforeRestore = reads.length;
    await restore.click();
    await receiptDraft.locator("#notice").getByText(/项可重试/).waitFor();
    const firstAttempt = reads.slice(beforeRestore);
    assert.equal(firstAttempt.filter(({ action }) => action === packageJob.id).length, 1,
      "draft entries sharing a receipt must share its exact read even beyond the concurrency limit");
    assert.ok(firstAttempt.every(({ method }) => method === "GET"), "a failed shared receipt does not trigger a scan");
    assert.match(await receiptDraft.locator("#queueDraftStatus").textContent(), /还有 6 项未恢复/);
    assert.equal(await receiptDraft.locator("#queueCount").textContent(), "0");
    const beforeRetry = reads.length;
    await restore.click();
    await receiptDraft.locator("#notice").getByText(/已恢复 1 项，执行记录中已有 5 项/).waitFor();
    assert.equal(await receiptDraft.locator("#queueDraft").isVisible(), false);
    assert.equal(await receiptDraft.locator("#queueCount").textContent(), "1");
    const retryAttempt = reads.slice(beforeRetry);
    assert.equal(retryAttempt.filter(({ action }) => action === packageJob.id).length, 1);
    assert.deepEqual(retryAttempt.filter(({ action }) => action === "scan").map(({ body }) => body.path), [file.path],
      "the shared job receipt is checked against each entry's path");
    assert.ok(retryAttempt.every(({ action }) => action !== "prepare" && action !== "run"));
  } finally {
    lostRunReceipt = null;
    await receiptDraft.close();
  }

  const packageReceipt = await browser.newPage();
  packageReceipt.setDefaultTimeout(5000);
  const releasePackageReceipt = Promise.withResolvers();
  const previousJobFixture = jobFixture;
  try {
    runningJobs = [];
    items.set(secondPart.path, { ...secondPart, code: bundle.code });
    items.set(folder, recognizedBundle);
    items.set(bundle.path, recognizedBundle);
    jobFixture = { ...previousJobFixture, source: bundle.path, code: bundle.code, package: recognizedBundle.package };
    lostRunReceipt = { ...jobFixture, state: "completed", active: false, position: 0 };
    await packageReceipt.route(`**/jobs/${jobFixture.id}`, async (route) => {
      await releasePackageReceipt.promise;
      await route.continue();
    });
    await packageReceipt.goto(`${origin}${route}`);
    const field = packageReceipt.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const rowFor = (item) => packageReceipt.locator("#queue .queue-pick").filter({ hasText: item.name });
    for (const [entry, input] of [[secondPart, secondPart.path], [bundle, folder], [file, file.path]]) {
      await field.fill(input);
      await field.press("Enter");
      await rowFor(entry).waitFor();
    }
    await rowFor(bundle).click();
    const intakeButton = packageReceipt.getByRole("button", { name: "作为新番号入库", exact: true });
    const beforePackage = reads.length;
    await intakeButton.click();
    await packageReceipt.getByRole("button", { name: "确认提交", exact: true }).click();
    await packageReceipt.locator("#notice").getByText(/正在确认任务是否已接单/).waitFor();
    await rowFor(secondPart).click();
    await packageReceipt.locator("#actionHint").getByText("正在确认任务提交状态。").waitFor();
    assert.equal(await intakeButton.isDisabled(), true, "the pending bundle submission owns the separately queued second part");
    const saved = await packageReceipt.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
    assert.equal(saved.entries.find(({ path }) => path === secondPart.path)?.jobId, jobFixture.id);
    await rowFor(file).click();
    await intakeButton.waitFor();
    assert.equal(await intakeButton.isEnabled(), true, "an unrelated selection remains available during receipt recovery");
    releasePackageReceipt.resolve();
    await rowFor(secondPart).waitFor({ state: "detached" });
    await rowFor(bundle).waitFor({ state: "detached" });
    assert.equal(await rowFor(file).locator("..").getAttribute("aria-current"), "true");
    assert.deepEqual(reads.slice(beforePackage).filter(({ action }) => action === "prepare" || action === "run").map(({ action }) => action), ["prepare", "run"]);
  } finally {
    releasePackageReceipt.resolve();
    lostRunReceipt = null;
    jobFixture = previousJobFixture;
    items.delete(secondPart.path);
    items.set(folder, bundle);
    items.set(bundle.path, bundle);
    await packageReceipt.close();
  }

  runningJobs = [];
  const alternateSource = makeItem(89);
  const stagedVersion = {
    id: "614204c4-339d-4820-955d-4a8fff4cb349", action: "new", state: "working", active: true,
    source: alternateSource.path.replace(".mp4", " (1).mp4"), code: alternateSource.code,
    target: "X:\\FixtureLibrary\\FIX-089-LTX.mp4", items: []
  };
  let sameCodeJob = stagedVersion;
  items.set(alternateSource.path, alternateSource);
  const sameCodePage = await browser.newPage();
  try {
    sameCodePage.setDefaultTimeout(5000);
    await sameCodePage.route("**/intake/jobs", (route) => route.fulfill({ json: { jobs: [sameCodeJob] } }));
    await sameCodePage.route("**/intake/compare", async (route) => {
      const response = await route.fetch();
      const comparison = await response.json();
      comparison.actors = [{ name: "Fixture Actor", folder: "X:\\FixtureLibrary" }];
      if (sameCodeJob.state === "completed") {
        comparison.files = [{
          id: 89, path: stagedVersion.target, name: "FIX-089-LTX.mp4", size: alternateSource.size,
          available: true, labels: ["LTX"], probe: { width: 1920, height: 1080, duration: 90 }
        }];
      }
      await route.fulfill({ response, json: comparison });
    });
    await sameCodePage.goto(origin + route);
    await sameCodePage.locator("#tasks").getByText(`${alternateSource.code} · 新番号入库`, { exact: true }).waitFor();
    const field = sameCodePage.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await field.fill(alternateSource.path);
    await field.press("Enter");
    const row = sameCodePage.locator("#queue .queue-pick").filter({ hasText: alternateSource.name });
    await row.waitFor();
    const pending = sameCodePage.getByRole("button", { name: "已在执行队列", exact: true });
    await pending.waitFor();
    assert.equal(await pending.isDisabled(), true);
    await sameCodePage.locator("#actionHint").getByText(`${alternateSource.code} 已有入库任务，完成后可对照馆藏。`, { exact: true }).waitFor();
    sameCodeJob = { ...stagedVersion, state: "completed", active: false, result: { target: stagedVersion.target } };
    await sameCodePage.locator("#compareTable").getByText("FIX-089-LTX.mp4", { exact: true }).waitFor();
    await sameCodePage.locator("#replace:enabled").waitFor();
    assert.equal(await row.count(), 1, "only the original job source is removed, the other version remains available for comparison");
  } finally {
    await sameCodePage.close();
    items.delete(alternateSource.path);
  }

  const movedPersonSource = makeItem(90);
  const personRelink = { personId: 90, sourcePath: "X:\\FixtureLibrary\\Fixture Actor", targetPath: "Y:\\FixtureLibrary\\Fixture Actor" };
  const indexedVideoName = "FIX-090 Archive.mp4";
  const indexedFile = (folder) => `${folder}\\FIX-090 Archive\\${indexedVideoName}`;
  const relinkRequests = [];
  let personRelinked = false;
  items.set(movedPersonSource.path, movedPersonSource);
  const personRelinkPage = await browser.newPage();
  try {
    personRelinkPage.setDefaultTimeout(5000);
    await personRelinkPage.route("**/intake/compare", async (route) => {
      const response = await route.fetch();
      const comparison = await response.json();
      const { phase } = route.request().postDataJSON();
      if (phase !== "source") {
        const folder = personRelinked ? personRelink.targetPath : personRelink.sourcePath;
        const file = { id: 90, name: indexedVideoName, path: indexedFile(folder), size: movedPersonSource.size };
        comparison.files = [phase === "index" ? { ...file, probePending: true } : personRelinked
          ? { ...file, available: true, probe: { width: 1920, height: 1080, duration: 90 } }
          : { ...file, available: false, missing: true, personRelink }];
      }
      await route.fulfill({ response, json: comparison });
    });
    await personRelinkPage.route("**/api/admin/person-folder/relink", (route) => {
      relinkRequests.push({ method: route.request().method(), payload: route.request().postDataJSON() });
      personRelinked = true;
      return route.fulfill({ json: { newPath: personRelink.targetPath, missingVideos: ["FIX-091 Archive/FIX-091 Archive.mp4"] } });
    });
    await personRelinkPage.goto(origin + route);
    const field = personRelinkPage.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await field.fill(movedPersonSource.path);
    await field.press("Enter");
    const row = personRelinkPage.locator("#queue .queue-pick").filter({ hasText: movedPersonSource.name });
    const relink = personRelinkPage.locator("#versions").getByRole("button", { name: "重新关联人物目录…", exact: true });
    const relinkNotice = personRelinkPage.locator("#personRelinkNotice");
    await relink.waitFor();
    assert.deepEqual(relinkRequests, [], "reading the comparison does not edit the index");
    assert.equal(await relinkNotice.isHidden(), true);
    const [confirmationText] = await Promise.all([
      personRelinkPage.waitForEvent("dialog").then(async (dialog) => {
        const message = dialog.message();
        await dialog.dismiss();
        return message;
      }),
      relink.click()
    ]);
    assert.ok(confirmationText.includes(personRelink.sourcePath) && confirmationText.includes(personRelink.targetPath));
    assert.deepEqual(relinkRequests, [], "dismissing the relink confirmation does not edit the index");
    await Promise.all([
      personRelinkPage.waitForEvent("dialog").then((dialog) => dialog.accept()),
      relink.click()
    ]);
    await personRelinkPage.locator("#compareTable").getByText(indexedFile(personRelink.targetPath), { exact: true }).waitFor();
    await personRelinkPage.locator("#replace:enabled").waitFor();
    assert.deepEqual(relinkRequests, [{ method: "POST", payload: { ...personRelink, allowMissingVideos: true } }]);
    assert.equal(await relink.count(), 0);
    assert.equal(await row.locator("..").getAttribute("aria-current"), "true", "relinking keeps the original source selected for review");
    await relinkNotice.getByText(/缺少 1 个已登记视频/).waitFor();
    assert.equal(
      await relinkNotice.getByRole("link", { name: "打开人物页" }).getAttribute("href"),
      `/fanhao?personId=${personRelink.personId}`
    );
    await relinkNotice.getByRole("button", { name: "关闭提示" }).click();
    await relinkNotice.waitFor({ state: "hidden" });
  } finally {
    await personRelinkPage.close();
    items.delete(movedPersonSource.path);
  }

  const recovered = makeItem(5), basePart = makeItem(6);
  const loosePart = (part) => ({ ...basePart, path: basePart.path.replace(".mp4", `-${part}.mp4`), name: basePart.name.replace(".mp4", `-${part}.mp4`) });
  const grouped = loosePart(1), second = loosePart(2);
  items.set(recovered.path, { path: recovered.path, name: recovered.name, error: "视频尚未完成下载" });
  items.set(grouped.path, { ...grouped, package: { loose: true, mediaFingerprint: "loose-parts", videos: [grouped, second], ads: [], subtitles: [], extras: 0 } });
  const rescanPage = await browser.newPage();
  rescanPage.setDefaultTimeout(5000);
  await rescanPage.goto(origin + route);
  const retryRow = (item) => rescanPage.locator("#queue .queue-pick").filter({ hasText: item.name });
  async function rescan(item, inputPath = item.path) {
    const field = rescanPage.getByRole("textbox", { name: "视频或文件夹完整路径" });
    const found = rescanPage.waitForResponse((response) => response.url().endsWith("/intake/scan")
      && response.request().postDataJSON().path === inputPath);
    await field.fill(inputPath);
    await field.press("Enter");
    await found;
    await rescanPage.waitForFunction(() => document.querySelector("#notice").textContent !== "正在定位本机视频…");
    assert.equal(await rescanPage.locator("#notice").textContent(), "识别 1 项。");
  }
  await rescan(recovered);
  assert.equal(await retryRow(recovered).isDisabled(), true);
  await rescan(grouped);
  await retryRow(grouped).getByText("2 段 · 按原名入库", { exact: true }).waitFor();
  await rescanPage.locator("#codeForm").waitFor();
  items.set(recovered.path, recovered);
  await rescan(recovered);
  assert.equal(await retryRow(recovered).isEnabled(), true, "a successful rescan must replace the old failed row");
  assert.equal(await rescanPage.locator("#code").inputValue(), grouped.code, "retrying another row preserves the active comparison");

  items.set(grouped.path, { ...grouped, package: null });
  const compareAfterDrop = rescanPage.waitForRequest((request) => request.url().endsWith("/intake/compare")
    && request.postDataJSON().path === grouped.path && request.postDataJSON().phase === "index"
    && request.postDataJSON().looseParts === undefined);
  await rescan(grouped);
  await compareAfterDrop;
  assert.equal(await retryRow(grouped).getByText("2 段 · 按原名入库", { exact: true }).count(), 0);

  await retryRow(recovered).click();
  await rescanPage.locator("#codeForm").waitFor();
  await rescanPage.locator("#code").fill("FIX-055");
  await rescanPage.getByRole("button", { name: "重新匹配" }).click();
  await retryRow(recovered).getByText("FIX-055", { exact: true }).waitFor();
  await rescan(recovered);
  assert.equal(await rescanPage.locator("#code").inputValue(), "FIX-055");
  assert.equal(await rescanPage.locator("#queueCount").textContent(), "2");

  const olderScanArrived = Promise.withResolvers();
  const releaseOlderScan = Promise.withResolvers();
  const earlierFolder = "X:\\Fixture";
  const fileAlias = `${earlierFolder}\\.\\${grouped.name}`;
  const unrelated = makeItem(7);
  items.set(unrelated.path, unrelated);
  await rescanPage.route("**/intake/scan", async (route) => {
    const { path } = route.request().postDataJSON();
    if (path === fileAlias) return route.fulfill({ json: { items: [items.get(grouped.path)], unmatched: [] } });
    if (path !== earlierFolder) return route.continue();
    olderScanArrived.resolve();
    await releaseOlderScan.promise;
    return route.fulfill({ json: {
      items: [{ ...grouped, package: { loose: true, mediaFingerprint: "older-parts",
        videos: [grouped, second], ads: [], subtitles: [], extras: 0 } }, unrelated],
      unmatched: [{ name: "过时的待定位文件", candidates: [] }]
    } });
  });
  try {
    const pathField = rescanPage.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await pathField.fill(earlierFolder);
    await pathField.press("Enter");
    await olderScanArrived.promise;
    await rescan(grouped, fileAlias);
    releaseOlderScan.resolve();
    await retryRow(unrelated).waitFor();
    assert.equal(await retryRow(grouped).getByText("2 段 · 按原名入库", { exact: true }).count(), 0,
      "a slow folder scan cannot restore a package replaced by a newer file scan");
    assert.equal(await rescanPage.locator("#notice").textContent(), "识别 1 项。");
    assert.equal(await rescanPage.getByText(/过时的待定位文件/).count(), 0);
    assert.equal(await rescanPage.locator("#code").inputValue(), "FIX-055");
  } finally {
    releaseOlderScan.resolve();
  }
  const removalScanArrived = Promise.withResolvers();
  const releaseRemovalScan = Promise.withResolvers();
  const newFile = makeItem(8);
  items.set(newFile.path, newFile);
  await rescanPage.route("**/intake/scan", async (route) => {
    if (route.request().postDataJSON().path !== earlierFolder) return route.fallback();
    removalScanArrived.resolve();
    await releaseRemovalScan.promise;
    return route.fulfill({ json: {
      items: [{ ...grouped, package: { loose: true, mediaFingerprint: "removed-parts",
        videos: [grouped, second], ads: [], subtitles: [], extras: 0 } }, newFile],
      unmatched: []
    } });
  });
  try {
    const pathField = rescanPage.getByRole("textbox", { name: "视频或文件夹完整路径" });
    await pathField.fill(earlierFolder);
    await pathField.press("Enter");
    await removalScanArrived.promise;
    await rescanPage.getByRole("button", { name: `从待核对移除 ${grouped.name}`, exact: true }).click();
    assert.equal(await retryRow(grouped).count(), 0);
    releaseRemovalScan.resolve();
    await retryRow(newFile).waitFor();
    assert.equal(await retryRow(grouped).count(), 0, "a pending folder scan cannot restore an explicitly removed row as a group");
    assert.equal(await rescanPage.locator("#code").inputValue(), "FIX-055");
    await rescan(grouped);
    await retryRow(grouped).waitFor();
    assert.equal(await retryRow(grouped).getByText("2 段 · 按原名入库", { exact: true }).count(), 0);
    assert.equal(await rescanPage.locator("#code").inputValue(), "FIX-055");
  } finally {
    releaseRemovalScan.resolve();
  }
  const ambiguousFiles = [makeItem(9), makeItem(10), makeItem(11)];
  const alternativeFiles = [9, 10, 11].map((number) => makeItem(number, "X:\\Fixture\\Alternative"));
  const laterCandidate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  for (const item of ambiguousFiles) items.set(item.path, item);
  await rescanPage.route("**/intake/scan", async (route) => {
    const { files, path } = route.request().postDataJSON();
    if (files) {
      assert.deepEqual(files.map(({ name }) => name), ambiguousFiles.map(({ name }) => name));
      return route.fulfill({ json: { items: [], unmatched: ambiguousFiles.map(({ path, name }, index) =>
        ({ name, candidates: [path, alternativeFiles[index].path] })) } });
    }
    if (path === alternativeFiles[0].path) {
      return route.fulfill({ json: { items: [{ ...alternativeFiles[0], error: "视频暂时不可读取" }], unmatched: [] } });
    }
    if (path === ambiguousFiles[1].path) {
      laterCandidate.arrived.resolve();
      await laterCandidate.release.promise;
    }
    return route.fallback();
  });
  const candidate = (item) => rescanPage.locator("#unmatched").getByRole("button", { name: item.path, exact: true });
  try {
    await rescanPage.locator("#filePicker").setInputFiles(ambiguousFiles.map(({ name }) =>
      ({ name, mimeType: "video/mp4", buffer: Buffer.alloc(1) })));
    await candidate(ambiguousFiles[2]).waitFor();
    await candidate(alternativeFiles[0]).click();
    await retryRow(alternativeFiles[0]).getByText("视频暂时不可读取", { exact: true }).waitFor();
    assert.equal(await candidate(ambiguousFiles[0]).isVisible(), true,
      "an unreadable choice leaves the other paths available");
    await candidate(ambiguousFiles[0]).click();
    await rescanPage.locator("#queue").getByTitle(ambiguousFiles[0].path, { exact: true }).waitFor();
    await candidate(ambiguousFiles[0]).waitFor({ state: "hidden" });
    assert.equal(await candidate(ambiguousFiles[1]).isVisible(), true,
      "resolving one choice leaves the other files available");
    await candidate(ambiguousFiles[1]).click();
    await laterCandidate.arrived.promise;
    assert.equal(await candidate(alternativeFiles[1]).isDisabled(), true);
    await candidate(ambiguousFiles[2]).click();
    await retryRow(ambiguousFiles[2]).waitFor();
    await candidate(ambiguousFiles[2]).waitFor({ state: "hidden" });
    assert.equal(await candidate(ambiguousFiles[1]).isVisible(), true);
    laterCandidate.release.resolve();
    await retryRow(ambiguousFiles[1]).waitFor();
    await rescanPage.locator("#unmatched").waitFor({ state: "hidden" });
    assert.equal(await rescanPage.locator("#code").inputValue(), "FIX-055");
  } finally {
    laterCandidate.release.resolve();
  }
  await rescanPage.close();

  const manual = await browser.newPage();
  manual.setDefaultTimeout(5000);
  try {
    const selectedFile = makeItem(50), unmatchedFile = makeItem(51);
    for (const item of [selectedFile, unmatchedFile]) items.set(item.path, item);
    const primary = { name: "Fixture Primary", folder: "X:\\FixtureLibrary\\Primary" };
    const alternative = { name: "Fixture Alternative", folder: "X:\\FixtureLibrary\\Alternative" };
    const choices = [[primary, alternative], [alternative, primary], [primary]];
    let metadataReads = 0;
    await manual.route("**/intake/metadata", (route) => {
      const actors = choices[metadataReads++];
      return route.fulfill({ json: { metadata: { title: `手动核对 ${metadataReads}`, actors: actors.map(({ name }) => name) }, actors } });
    });
    await manual.route("**/intake/metadata-batch", (route) => {
      const { items } = route.request().postDataJSON();
      const results = items.map(({ path, code }) => ({ path, code, metadata: { title: "批量补全资料" }, actors: [primary] }));
      return route.fulfill({ json: { results } });
    });
    const rescanFolder = "X:\\Fixture\\ManualRescan";
    let holdRescan;
    let compareFailure;
    const indexReads = [];
    await manual.route("**/intake/compare", (route) => {
      const body = route.request().postDataJSON();
      if (body.phase !== "index") return route.continue();
      indexReads.push(body);
      if (!compareFailure) return route.continue();
      const response = compareFailure;
      compareFailure = null;
      return route.fulfill(response);
    });
    await manual.route("**/intake/scan", async (route) => {
      const { path } = route.request().postDataJSON();
      if (path === selectedFile.path && holdRescan) {
        holdRescan.started.resolve();
        await holdRescan.release.promise;
        return route.fulfill({ json: { items: [items.get(path)], unmatched: [] } });
      }
      if (path !== rescanFolder) return route.continue();
      return route.fulfill({ json: { items: [items.get(selectedFile.path), unmatchedFile], unmatched: [] } });
    });
    await manual.goto(origin + route);
    const manualPath = manual.getByRole("textbox", { name: "视频或文件夹完整路径" });
    for (const item of [selectedFile, unmatchedFile]) {
      await manualPath.fill(item.path);
      await manualPath.press("Enter");
      await manual.locator("#queue .queue-pick").filter({ hasText: item.name }).waitFor();
    }
    await manual.getByRole("textbox", { name: "JavDB 作品详情页网址" }).fill("https://javdb.com/v/fixture");
    const lookup = manual.getByRole("button", { name: "从网址读取", exact: true });
    await lookup.click();
    await manual.locator("#workMetadata").getByText("手动核对 1", { exact: true }).waitFor();
    const target = manual.getByRole("combobox", { name: "归档人物和目录" });
    await target.selectOption({ label: `${alternative.name} · ${alternative.folder}` });
    const code = manual.locator("#code");
    const tagControls = ["#tagLtx", "#tagU", "#tagC", "#tagA"].map((id) => manual.locator(id));
    const readTags = () => Promise.all(tagControls.map((control) => control.isChecked()));
    for (const control of tagControls) await control.check();
    await code.fill("FIX-950");
    items.set(selectedFile.path, { ...selectedFile, fixtureDuration: 120 });
    compareFailure = { status: 503, json: { error: "测试比较索引暂时不可读。" } };
    await manualPath.fill(selectedFile.path);
    await manualPath.press("Enter");
    await manual.locator("#compareEmpty").getByText("测试比较索引暂时不可读。", { exact: false }).waitFor();
    assert.equal(await manual.locator("#compareBody").isVisible(), false);
    const selectedRow = manual.locator("#queue .queue-pick").filter({ hasText: selectedFile.name });
    assert.equal(await selectedRow.locator("..").getAttribute("aria-current"), "true");
    await selectedRow.click();
    await manual.locator("#compareTable").getByText("2 分 0 秒", { exact: true }).waitFor();
    assert.equal(await target.locator("option:checked").textContent(), `${alternative.name} · ${alternative.folder}`,
      "retrying a failed same-source rescan must retain the selected directory");
    assert.deepEqual([await code.inputValue(), ...await readTags()], ["FIX-950", true, true, true, true],
      "retrying a failed same-source rescan must retain the unfinished code and archive tags");
    items.set(selectedFile.path, { ...selectedFile, size: 2 * 1024 ** 2, fixtureDuration: 180 });
    await manualPath.fill(rescanFolder);
    await manualPath.press("Enter");
    await manual.locator("#compareTable").getByText("3 分 0 秒", { exact: true }).waitFor();
    assert.equal(await target.locator("option:checked").textContent(), `${alternative.name} · ${alternative.folder}`,
      "a changed source in a folder scan must refresh the active comparison");
    assert.deepEqual([await code.inputValue(), ...await readTags()], ["FIX-950", true, true, true, true],
      "a folder rescan must use the same review choices for its unchanged selected work");
    await code.fill(selectedFile.code);
    await lookup.click();
    await manual.locator("#workMetadata").getByText("手动核对 2", { exact: true }).waitFor();
    assert.equal(await target.locator("option:checked").textContent(), `${alternative.name} · ${alternative.folder}`,
      "refreshing actor choices must retain the same directory even if its position changes");

    const planIds = ["248d1407-b613-40de-b155-63f3fc788c2e", "168e14eb-eead-4d65-b0df-fb2f8d99d431"];
    const prepareStarted = Promise.withResolvers(), releasePrepare = Promise.withResolvers();
    const cancelledPlans = [];
    let preparedPlans = 0, runs = 0;
    await manual.route("**/intake/prepare", async (route) => {
      const body = route.request().postDataJSON();
      const id = planIds[preparedPlans++];
      prepareStarted.resolve(body);
      await releasePrepare.promise;
      return route.fulfill({ json: { id, state: "prepared", active: false, action: body.action,
        source: body.path, code: body.code, target: `${body.actorFolder}\\${selectedFile.name}`, items: [] } });
    });
    await manual.route("**/jobs/*/cancel", (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-2);
      assert.deepEqual(route.request().postDataJSON(), { remove: true, preparedOnly: true });
      cancelledPlans.push(id);
      return route.fulfill({ json: { id, cancelled: true } });
    });
    await manual.route("**/jobs/*/run", (route) => { runs++; return route.abort(); });
    try {
      await manual.locator("#addNew").click();
      const prepared = await prepareStarted.promise;
      assert.equal(prepared.actorFolder, alternative.folder);
      assert.deepEqual(prepared.tags, { ltx: true, u: true, c: true, a: true });
      await target.selectOption({ label: `${primary.name} · ${primary.folder}` });
      releasePrepare.resolve();
      await manual.waitForFunction(() => document.getElementById("confirm").open
        || document.getElementById("notice").textContent.includes("核对选项已变化"));
      assert.equal(await manual.locator("#confirm").isVisible(), false, "an obsolete archive choice must not open a confirmation");
      assert.deepEqual(cancelledPlans, planIds.slice(0, 1), "only the obsolete prepared job must be removed");
      assert.equal(await target.locator("option:checked").textContent(), `${primary.name} · ${primary.folder}`);
    } finally { releasePrepare.resolve(); }

    holdRescan = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    try {
      await manualPath.fill(selectedFile.path);
      await manualPath.press("Enter");
      await holdRescan.started.promise;
      await manual.locator("#addNew").click();
      await manual.locator("#confirm").waitFor();
      const refreshed = manual.waitForRequest((request) => request.url().endsWith("/intake/compare")
        && request.postDataJSON().phase === "index");
      holdRescan.release.resolve();
      await refreshed;
      await manual.locator("#confirmRun").click();
      await manual.locator("#notice").getByText("核对选项已变化，请重新预览。", { exact: true }).waitFor();
      assert.deepEqual(cancelledPlans, planIds, "an open preview is cancelled if the review refreshes before confirmation");
      assert.equal(runs, 0, "a stale preview must never submit the prepared job");
    } finally {
      holdRescan.release.resolve();
      holdRescan = null;
    }

    const historicalPlan = { ...jobFixture, id: "49966923-598e-4ad3-a9bd-93c321b990da", action: "keep", source: unmatchedFile.path,
      code: unmatchedFile.code, target: "X:\\FixtureLibrary\\Historical\\FIX-051.mp4", state: "prepared", active: false, items: [] };
    const confirmation = manual.locator("#confirm"), history = manual.locator("#history");
    const openHistory = manual.locator(".open-history:visible");
    const nextFrame = () => manual.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const earlierPrepare = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    const freshPlan = { ...historicalPlan, id: "565a8987-6ace-412c-9b2c-c3b766671c04", action: "new", source: selectedFile.path,
      code: selectedFile.code, target: `${primary.folder}\\${selectedFile.name}` };
    let nextPreparedPlan = freshPlan;
    await manual.route("**/intake/prepare", async (route) => {
      earlierPrepare.started.resolve();
      await earlierPrepare.release.promise;
      return route.fulfill({ json: nextPreparedPlan });
    });
    runningJobs = [historicalPlan];
    const beforeDialogs = cancelledPlans.length;
    try {
      await manual.locator("#addNew").click();
      await earlierPrepare.started.promise;
      await openHistory.click();
      await history.getByRole("button", { name: "查看确认", exact: true }).click();
      await confirmation.getByText(historicalPlan.target, { exact: true }).waitFor();
      const previousNotice = await manual.locator("#notice").textContent();
      const latePrepare = manual.waitForResponse((response) => response.url().endsWith("/intake/prepare"));
      const cleanupList = manual.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
      void cleanupList.catch(() => {});
      earlierPrepare.release.resolve();
      await (await latePrepare).finished();
      await nextFrame();
      assert.equal(await confirmation.getByText(historicalPlan.target, { exact: true }).isVisible(), true,
        "a late manual preview cannot replace the confirmation the user selected from history");
      await (await cleanupList).finished();
      assert.deepEqual(cancelledPlans.slice(beforeDialogs), [freshPlan.id]);
      assert.equal(await manual.locator("#notice").textContent(), previousNotice,
        "discarding a superseded preview does not replace the current notice");
      await confirmation.getByRole("button", { name: "返回核对", exact: true }).click();

      nextPreparedPlan = { ...freshPlan, id: "9db40c2a-96fa-4c17-acc5-afb17e9cdfc5" };
      const earlierHistory = holdNextJobs();
      try {
        await openHistory.click();
        await waitForJobsRead(earlierHistory);
        await manual.locator("#addNew").click();
        await confirmation.getByText(freshPlan.target, { exact: true }).waitFor();
        const lateList = manual.waitForResponse((response) => response.url().endsWith("/intake/jobs"));
        earlierHistory.release.resolve();
        await (await lateList).finished();
        await nextFrame();
        assert.equal(await history.isVisible(), false, "a late history list cannot cover a newer confirmation");
        await confirmation.getByRole("button", { name: "返回核对", exact: true }).click();
      } finally { earlierHistory.release.resolve(); }
    } finally {
      earlierPrepare.release.resolve();
      runningJobs = [];
    }

    await target.selectOption({ label: `${alternative.name} · ${alternative.folder}` });
    await lookup.click();
    await manual.locator("#workMetadata").getByText("手动核对 3", { exact: true }).waitFor();
    assert.equal(await target.inputValue(), "", "a disappeared explicit choice must not silently switch to another directory");
    assert.equal(await manual.locator("#addNew").isDisabled(), true);

    const pendingBatch = manual.waitForRequest((request) => request.url().endsWith("/intake/metadata-batch"));
    await manual.getByRole("button", { name: "一键查询 115 资料", exact: true }).click();
    assert.deepEqual((await pendingBatch).postDataJSON().items, [{ path: unmatchedFile.path, code: unmatchedFile.code }],
      "a matched detail URL receipt is excluded from follow-up queue lookups");
    await manual.locator("#notice").getByText("已找到 1 个番号的资料。", { exact: true }).waitFor();
    assert.equal(await manual.locator("#workMetadata strong").textContent(), "手动核对 3");
    await code.fill("FIX-950");
    compareFailure = { status: 200, json: { code: "FIX-950", source: {}, files: [] } };
    await manual.getByRole("button", { name: "重新匹配", exact: true }).click();
    await manual.locator("#compareEmpty").getByText("馆藏对照响应不完整，请重试读取。", { exact: false }).waitFor();
    assert.equal(await manual.locator("#compareBody").isVisible(), false);
    const retryMatch = manual.locator("#compareEmpty").getByRole("button", { name: "重试读取", exact: true });
    const retiredRetry = await retryMatch.elementHandle();
    await retryMatch.click();
    await code.waitFor();
    assert.equal(await code.inputValue(), "FIX-950");
    assert.deepEqual([indexReads.at(-1).path, indexReads.at(-1).code, indexReads.at(-1).confirmSubtitleCode],
      [selectedFile.path, "FIX-950", true], "retry must keep the explicit rematch request");
    await manual.locator("#queue .queue-pick").filter({ hasText: unmatchedFile.name }).click();
    await manual.locator("#compareTable").getByText("1 分 30 秒", { exact: true }).waitFor();
    assert.deepEqual([await code.inputValue(), ...await readTags()], [unmatchedFile.code, false, false, false, false],
      "selecting another source must use its own code and defaults");
    const indexReadCount = indexReads.length;
    await retiredRetry.evaluate((button) => button.click());
    await nextFrame();
    assert.equal(indexReads.length, indexReadCount, "a detached retry cannot reopen its previous source");
  } finally {
    await manual.close();
  }

  const bulk = await browser.newPage();
  bulk.setDefaultTimeout(5000);
  await bulk.goto(origin + route);
  const bulkPath = bulk.getByRole("textbox", { name: "视频或文件夹完整路径" });
  for (const [folder, count] of [[batchFolder, 120], [batchTailFolder, 121]]) {
    await bulkPath.fill(folder);
    await bulkPath.press("Enter");
    await bulk.locator("#queueCount").getByText(String(count), { exact: true }).waitFor();
  }
  const fetchBulk = bulk.getByRole("button", { name: "一键查询 115 资料", exact: true });
  const bulkStart = reads.length;
  const firstBatch = bulk.waitForRequest((request) => request.url().endsWith("/intake/metadata-batch"));
  await fetchBulk.click();
  const firstPaths = (await firstBatch).postDataJSON().items.map(({ path }) => path);
  assert.equal(firstPaths.length, 120, "accumulated queue must respect the metadata API limit");
  assert.deepEqual(firstPaths, batchItems.slice(0, -1).map(({ path }) => path));
  await bulk.locator("#notice").getByText(/已找到 120 个番号的资料.*测试资料查询暂时不可用/).waitFor();
  assert.equal(await bulk.getByText("资料已匹配", { exact: true }).count(), 120);
  assert.equal(await fetchBulk.isEnabled(), true);
  await fetchBulk.click();
  await bulk.locator("#notice").getByText("已找到 1 个番号的资料。", { exact: true }).waitFor();
  assert.equal(await bulk.getByText("资料已匹配", { exact: true }).count(), 121);
  assert.equal(await fetchBulk.isEnabled(), false);
  assert.deepEqual(reads.slice(bulkStart).filter(({ action }) => action === "metadata-batch").map(({ body }) => body.items.length), [120, 1, 1],
    "retry only sends entries without matched metadata");
  console.log("Intake queue draft browser verification passed.");
}
