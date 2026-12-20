import assert from "node:assert/strict";
import { createReadStream, existsSync, statSync } from "node:fs";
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
const items = new Map([[file.path, file], [bundle.path, bundle], [folder, bundle], [active.path, active], [unavailable.path, unavailable]]);
const reads = [];
let runningJobs = [], failUnavailable = false;
let jobFixture = null;
let lostRunReceipt = null, failJobDetail = false, showLostReceiptInList = false;
let lostCancel = "", cancelReceipt, failCancelDetail = false;
let holdCancellation = null;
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
      payload = { jobs: runningJobs };
    }
    if (action === "scan") {
      const item = items.get(body.path);
      if (!item || failUnavailable && body.path === unavailable.path) {
        payload = { error: "测试文件暂时不可读。" };
        status = 503;
      } else payload = { items: [item.package || body.subtitleMode ? item : { ...item, signature: scanSignature(item) }], unmatched: [] };
    }
    if (action === "compare") {
      const item = items.get(body.path);
      const source = { ...item, flags: {}, subtitles: [], available: true, signature: scanSignature(item),
        probe: { width: 1920, height: 1080, duration: 90 } };
      if (item.fixtureIndexPending) source.probePending = body.phase === "index";
      const migration = runningJobs.find((job) => job.source === item.path && job.action === "new");
      if (migration && body.phase === "source") source.migration = { jobId: migration.id, state: migration.state, target: "" };
      const actors = jobFixture ? [{ name: "Fixture Actor", folder: "X:\\FixtureLibrary" }] : [];
      const staleDraftCode = body.phase === "index" && body.draftCodeSignature
        && body.draftCodeSignature.some((value, index) => value !== source.signature[index]);
      payload = { code: (!staleDraftCode && body.code) || item.code, source, files: [], works: [], actors, package: item.package };
    }
    if (jobFixture && action === "prepare") {
      assert.equal(body.action, "new");
      assert.equal(body.path, jobFixture.source);
      payload = { ...jobFixture, state: "prepared", active: false };
    }
    if (jobFixture && action === "run") {
      assert.equal(url.pathname.split("/").at(-2), jobFixture.id);
      if (lostRunReceipt) {
        if (showLostReceiptInList) runningJobs = [lostRunReceipt];
        response.writeHead(202, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        response.end('{"incompleteReceipt":');
        return;
      }
      runningJobs = [jobFixture];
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
      payload = lostRunReceipt || runningJobs.find((job) => job.id === action);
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
      if (lostCancel === "kept") {
        assert.equal(job?.state, "queued");
        runningJobs = [{ ...job, state: "blocked", active: false, position: 0 }];
      } else {
        assert.ok(job?.state === "blocked");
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
  await verifyDraftSourceRevision(origin);
  await verifyDraftStorageFailure(origin);
  await verifyBoundDraftDirectScan(origin);
  await verifyLiveStandaloneRevision(origin);
  await verifyCancelledDraftSourceCode(origin);
  await verifyPreparationReceiptRecovery(origin);
  await verifyLibraryPreparationSelection(origin);
  await verifyPreparationAfterReload(origin);
  await verifyIntakeQueueDraft(origin);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

async function verifyPreparationReceiptRecovery(origin) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const previousFixture = jobFixture;
  jobFixture = { id: "fixture-prepared-plan", action: "new", source: file.path, code: file.code,
    target: "X:\\FixtureLibrary\\FIX-001.mp4", state: "prepared", active: false, items: [] };
  const preparations = [], accepted = new Map();
  let cancelled = 0;
  await page.route("**/intake/config", route => route.fulfill({ json: { metadataBatch: true },
    headers: { "X-FanHao-Account-Owner": "account:fixture-intake" } }));
  await page.route("**/intake/prepare", async request => {
    const body = request.request().postDataJSON();
    preparations.push({ body, owner: request.request().headers()["x-fanhao-account-owner"] });
    const key = body.idempotencyKey || `legacy-${preparations.length}`;
    if (!accepted.has(key)) accepted.set(key, { ...jobFixture, id: `prepared-${accepted.size + 1}` });
    if (preparations.length === 1) return request.fulfill({ contentType: "application/json", body: '{"incomplete":' });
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
  } finally {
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
  let runs = 0;
  const receipts = [], preparations = [];
  await page.route("**/intake/config", route => route.fulfill({ json: { metadataBatch: true }, headers: { "X-FanHao-Account-Owner": account } }));
  await page.route("**/intake/prepare", route => {
    preparations.push(route.request().postDataJSON());
    return route.abort("failed");
  });
  await page.route("**/intake/prepare-receipts/*", async route => {
    const request = route.request();
    receipts.push({ method: request.method(), key: new URL(request.url()).pathname.split("/").at(-1), owner: request.headers()["x-fanhao-account-owner"] });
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
    console.log("Intake reload recovers the original preview by GET and keeps another account's recovery private.");
  } finally {
    await page.close();
    jobFixture = previous;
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
    await fault(null);
    await retry.click();
    assert.deepEqual(JSON.parse(await persisted()).entries.map(entry => entry.path), [file.path]);
    await fault("remove");
    await page.getByRole("button", { name: `从待核对移除 ${file.name}`, exact: true }).click();
    assert.deepEqual(JSON.parse(await persisted()).entries.map(entry => entry.path), [file.path]);
    assert.equal(await alert.isVisible(), true, "removing the last row must still warn if the old storage entry would return");
    await fault(null);
    await retry.click();
    assert.equal(await persisted(), null);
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
    }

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
    await page.locator("#notice").getByText("源视频已改变，请从待核对列表重新选择此视频。", { exact: true }).waitFor();
    assert.ok(await page.locator("#addNew").isDisabled(), "a source replaced between the two comparison phases must not be actionable with the old code");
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
      assert.deepEqual(body.draftCodeSignature, expected === manualCode ? scanSignature(original) : undefined);
      assert.ok(!reads.slice(beforeScan).some(({ action, body }) => action === "subtitle-download-direct" && body.code === manualCode),
        "the restored draft code cannot authorize automatic subtitle writing");
    };
    await scanDirectly(alias.path, alias, initialDraft, manualCode);
    await scanDirectly(alias.path, changed, initialDraft, original.code);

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
  page.setDefaultTimeout(5000);
  items.set(original.path, original);
  items.set(alias.path, alias);
  try {
    let exactStatus = 503, exactBody = { error: "测试原任务暂不可读。" };
    await page.addInitScript(([key, value]) => sessionStorage.setItem(key, JSON.stringify(value)), [storageKey, draft]);
    await page.route(`**/intake/jobs/${job.id}`, (route) => {
      const receipt = { status: exactStatus, json: exactBody };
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
    await page.locator("#notice").getByText(/仍需核对原任务.*恢复待核对清单/).waitFor();

    exactStatus = 404;
    exactBody = { error: "迁移记录不存在" };
    await scan("识别 1 项。");
    await page.locator("#code").waitFor();
    assert.equal(await page.locator("#code").inputValue(), job.code, "an exact missing task releases the draft and its confirmed code");
    assert.equal(await rows(), "1");
    assert.deepEqual((await saved()).entries.map(({ jobId, code, signature }) => [jobId, code, signature]), [["", job.code, scanSignature(original)]]);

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
    console.log("Direct intake scans honor bound draft receipts before placing the source back in review.");
  } finally {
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
  const withRevision = (item, revision) => ({ ...item,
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

    items.set(selected.path, withRevision(selected, 5000));
    items.set(other.path, withRevision(other, 6000));
    await scanFolder();
    assert.equal(await row(other).locator("strong").textContent(), other.code, "a folder rescan must retire the old code of a replaced nonselected video");
    await row(selected).getByText(selected.code, { exact: true }).waitFor();
    assert.equal(await code.inputValue(), selected.code, "a folder rescan must refresh the selected video with its currently identified code");
    assert.equal(await page.locator("#tagU").isChecked(), false, "tags from the obsolete work must not carry onto the replacement");
  } finally {
    items.delete(selected.path);
    items.delete(other.path);
    await page.close();
  }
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

async function verifyIntakeQueueDraft(origin) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 840 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  await page.locator("#compareTable").getByText(folder, { exact: true }).waitFor();

  runningJobs = [{ id: "running-draft", action: "replace", active: true, state: "queued", position: 1, source: active.path, code: active.code }];
  failUnavailable = true;
  const beforeReload = reads.length;
  await page.reload();
  const draft = page.getByRole("region", { name: "恢复洗版待核对清单" });
  await draft.waitFor();
  assert.ok(reads.slice(beforeReload).every(({ method }) => method === "GET"), "reload must not implicitly scan or restore");
  const beforeRestore = reads.length;
  await draft.getByRole("button", { name: "恢复待核对清单" }).click();
  await draft.getByText("还有 1 项未恢复，可重试或清除。").waitFor();
  await queued(file).getByText("FIX-011", { exact: true }).waitFor();
  await page.locator("#compareTable").getByText(folder, { exact: true }).waitFor();
  assert.equal(await queued(active).count(), 0);
  const restoredCalls = reads.slice(beforeRestore);
  assert.deepEqual(restoredCalls.filter(({ action }) => action === "scan").map(({ body }) => body.path), [file.path, folder, unavailable.path]);
  assert.ok(restoredCalls.every(({ method, action }) => method === "GET" || ["scan", "compare"].includes(action)), "restoring must not start subtitle or file mutations");

  failUnavailable = false;
  await draft.getByRole("button", { name: "恢复待核对清单" }).click();
  await queued(unavailable).waitFor();
  await draft.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: `从待核对移除 ${unavailable.name}` }).click();
  await page.reload();
  const beforeClear = reads.length;
  await draft.getByRole("button", { name: "清除恢复清单" }).click();
  await draft.waitFor({ state: "hidden" });
  await page.reload();
  await page.locator("#bench[data-view=work]").waitFor();
  assert.equal(await draft.isVisible(), false);
  assert.ok(reads.slice(beforeClear).every(({ method }) => method === "GET"));

  await page.goto(origin + "/fixture-away");
  jobFixture = {
    id: "5412f758-2049-461b-82ff-b46dcf33f078", action: "new", state: "queued", active: true, position: 1,
    source: file.path, code: file.code, target: "X:\\FixtureLibrary\\FIX-001.mp4", items: []
  };
  runningJobs = [];
  const queueRunStart = reads.length;
  await page.goto(origin + route);
  await add(file);
  await page.getByRole("button", { name: "作为新番号入库", exact: true }).click();
  const accepted = page.waitForResponse((response) => response.url().endsWith("/jobs/" + jobFixture.id + "/run"));
  await page.getByRole("button", { name: "确认提交", exact: true }).click();
  assert.equal((await accepted).status(), 202);
  await queued(file).waitFor({ state: "detached" });
  assert.equal(reads.slice(queueRunStart).filter(({ action, method }) => action === "run" && method === "POST").length, 1);
  assert.deepEqual(errors, []);

  await page.close();
  for (const mode of ["deleted", "kept", "gone-visible"]) {
    const queued = mode === "kept";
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
        await cancelPage.locator("#notice").getByText(/未查到取消回执/).waitFor();
      }
      assert.equal(reads.slice(beforeCancel).filter(({ action, method }) => action === "cancel" && method === "POST").length, 1);
      if (sourceVisible) {
        const restore = cancelPage.locator("#restoreQueueDraft");
        await restore.waitFor();
        const stored = await cancelPage.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
        assert.equal(stored.entries[0].jobId, jobFixture.id);
        assert.equal(stored.entries[0].requeueAfterCancellation, true);
        assert.equal(await cancelPage.locator("#discard").isDisabled(), true);
        await restore.click();
        await cancelPage.locator("#queueDraftStatus").getByText(/还有 1 项未恢复/).waitFor();
        assert.ok(reads.slice(beforeCancel).every(({ action }) => action !== "scan"));

        runningJobs = [];
        cancelReceipt = { id: jobFixture.id, cancelled: true };
        await restore.click();
        await restore.waitFor({ state: "hidden" });
        assert.equal(await cancelPage.locator("#queueCount").textContent(), "1");
        assert.equal(await cancelPage.locator("#discard").isEnabled(), true);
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
      const failedRead = mode === "exact" && receiptPage.waitForResponse(response => response.url().endsWith("/jobs/" + jobFixture.id) && response.status() === 503);
      await receiptPage.getByRole("button", { name: "确认提交", exact: true }).click();
      const row = receiptPage.locator("#queue .queue-pick").filter({ hasText: file.name });
      if (state === "completed") {
        if (failedRead) {
          await failedRead;
          assert.equal(await intakeButton.isDisabled(), true, "the same source cannot be submitted again while the receipt is uncertain");
        }
        await row.waitFor({ state: "detached" });
      } else {
        await receiptPage.locator("#notice").getByText(/原任务仍待确认/).waitFor();
        assert.equal(await row.isVisible(), true);
        assert.equal(await intakeButton.isEnabled(), true);
      }
      assert.equal(reads.slice(beforeRun).filter(({ action, method }) => action === "run" && method === "POST").length, 1);
    } finally {
      lostRunReceipt = null;
      showLostReceiptInList = false;
      await receiptPage.close();
    }
  }

  runningJobs = [];
  const unresolvedSubmission = await browser.newPage();
  unresolvedSubmission.setDefaultTimeout(5000);
  let receiptAvailable = false;
  try {
    await unresolvedSubmission.route(`**/jobs/${jobFixture.id}`, (route) => {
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
    const saved = await unresolvedSubmission.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.intake.wash-queue.v1")));
    assert.equal(saved.entries.find((entry) => entry.path === file.path)?.jobId, jobFixture.id);
    assert.equal(await intakeButton.isDisabled(), true, "an unresolved source must stay protected after automatic receipt checking expires");
    receiptAvailable = true;
    await recheck.click();
    await recheck.waitFor({ state: "hidden" });
    assert.equal(await unresolvedSubmission.locator("#queueCount").textContent(), "0");
    assert.deepEqual(reads.slice(beforeSubmit).filter(({ action, method }) => method === "POST" && ["prepare", "run", "cancel"].includes(action))
      .map(({ action }) => action), ["run"], "checking the receipt must not submit the operation again");
  } finally {
    lostRunReceipt = null;
    await unresolvedSubmission.close();
  }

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
    const relink = personRelinkPage.locator("#versions").getByRole("button", { name: "重新关联人物目录…", exact: true });
    await relink.waitFor();
    assert.deepEqual(relinkRequests, [], "reading the comparison does not edit the index");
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
  } finally {
    await personRelinkPage.close();
    items.delete(movedPersonSource.path);
  }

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
    let holdRescan;
    await manual.route("**/intake/scan", async (route) => {
      const { path } = route.request().postDataJSON();
      if (path === selectedFile.path && holdRescan) {
        holdRescan.started.resolve();
        await holdRescan.release.promise;
        return route.fulfill({ json: { items: [items.get(path)], unmatched: [] } });
      }
      return route.continue();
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
    const tagControls = ["#tagLtx", "#tagU", "#tagC", "#tagA"].map((id) => manual.locator(id));
    for (const control of tagControls) await control.check();
    await lookup.click();
    await manual.locator("#workMetadata").getByText("手动核对 2", { exact: true }).waitFor();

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

    await target.selectOption({ label: `${alternative.name} · ${alternative.folder}` });
    await lookup.click();
    await manual.locator("#workMetadata").getByText("手动核对 3", { exact: true }).waitFor();
    assert.equal(await target.inputValue(), "", "a disappeared explicit choice must not silently switch to another directory");
    assert.equal(await manual.locator("#addNew").isDisabled(), true);
  } finally {
    await manual.close();
  }

  console.log("Intake queue draft browser verification passed.");
}
