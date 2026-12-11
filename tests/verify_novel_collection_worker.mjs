import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { createNovelCollectionService } from "../src/modules/novels/server/collection-service.js";
import { createNovelCollectionStore } from "../src/modules/novels/server/collection-store.js";
import { createNovelCollectionWorkerClient } from "../src/modules/novels/server/collection-worker-client.js";
import { createNovelsRuntime } from "../src/modules/novels/server/runtime.js";
import { routeNovelApi } from "../src/modules/novels/server/routes.js";
import { createRequestHandler } from "../src/platform/server/http-app.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson, sendText } from "../src/platform/server/responses.js";

// Baseline fixture: all stores and the write-lock holder use synthetic data.
// The optimized cases spawn controlled Node children and random-loopback HTTP.
// No Python, real application service, real data/credentials or online fetch.
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-collection-worker-"));
const dbPath = path.join(temporary, "collection.sqlite");
const service = createNovelCollectionService({
  dbPath, outputRoot: path.join(temporary, "jobs"), projectRoot: path.resolve(import.meta.dirname, ".."),
  novelStore: { importCollectedBook() { assert.fail("baseline must not dispatch a collector import"); } }
});
const store = createNovelCollectionStore({ dbPath });
const adapterBody = { name: "synthetic adapter", matchHosts: ["fixture.invalid"], config: { contentSelector: ".body" } };
const observed = [];
let lockHolder;

try {
  const adapter = service.createAdapter(adapterBody).adapter;
  await verifyTaskCreationReplay();
  await verifyTaskSourceAliases();
  await verifyRecentRetryReceipt();
  await verifyAcceptedCancellationRecovery();
  await verifyCommittedImportRecovery();
  await verifyRejectedRetryLeavesState();
  await verifyRejectedRunPreservesCheckpoint(adapter.id);
  await verifyQueueResumesAfterDatabaseLock();
  const task = service.createTask({ url: "https://fixture.invalid/book", adapterId: adapter.id, mode: "test" }).task;
  for (const [name, mutate] of [
    ["adapter", () => service.createAdapter({ ...adapterBody, name: "locked adapter" })],
    ["task", () => service.createTask({ url: "https://fixture.invalid/second", adapterId: adapter.id, mode: "test" })],
    ["progress", () => store.updateProgress(task.id, { current: 1, total: 2, message: "synthetic progress" })]
  ]) {
    lockHolder = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(workerData.dbPath);
      db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
      parentPort.postMessage('locked');
      setTimeout(() => { db.exec('ROLLBACK'); db.close(); parentPort.close(); }, 250);
    `, { eval: true, workerData: { dbPath } });
    await new Promise((resolve, reject) => {
      lockHolder.once("message", resolve);
      lockHolder.once("error", reject);
    });
    let timerRan = false;
    const start = performance.now();
    const timerDone = new Promise((resolve) => setTimeout(() => { timerRan = true; resolve(); }, 10));
    mutate();
    const elapsed = performance.now() - start;
    assert.equal(timerRan, false, `${name}: synchronous SQLite blocked the health/timer turn`);
    assert.ok(elapsed >= 180, `${name}: fixture did not reproduce the held write lock (${elapsed}ms)`);
    await timerDone;
    assert.equal(timerRan, true, `${name}: overdue timer resumes only after the SQLite wait`);
    observed.push(`${name}=${Math.round(elapsed)}ms`);
    await lockHolder.terminate();
    lockHolder = null;
  }
  assert.equal(service.taskDetail(task.id).progressCurrent, 1);
  console.log(`novel-collection-worker baseline: synchronous adapter/task/progress lock blocks timer (${observed.join(", ")})`);
  await verifyWorkerLockAndReplacement();
  await verifyConcurrentAdapterChanges();
  await verifyStaleTaskRunCommands();
  await verifyCollectorResultOwnership();
  await verifyCollectorOutputRootRetry();
  await verifyFailedCollectorPreparation();
  await verifyCheckpointAdapterCompatibility();
  await verifyOwnedChildLifecycle();
  await verifyImportDrainAndRuntime();
  await verifyRemovedBookDuringCollection();
  await verifyRemovedBookDuringCollection({ queuedAcrossRestart: true });
  await verifyRemovedBookDuringCollection({ absentAtAdmission: true });
  await verifyCollectedReimportHandoff();
  await verifyUnknownOutcome();
  await verifyUnconfirmedClose();
  await verifyShutdownRaces();
  await verifyRuntimeStartFence();
  await verifyProbeOutputBound();
  await verifyImportUnknownReload();
  await verifyResultBudget();
  await verifyDurableImportIntent();
  await verifyCollectorOutputBound();
  console.log("novel-collection-worker: lock/health, collector preparation and result ownership, adapter/task/progress/checkpoint, bounds, replacement, real child close, stop/start, import drain, runtime/routes, unknown outcome and fail-closed passed");
} finally {
  if (lockHolder) await lockHolder.terminate();
  await service.stop();
  store.close();
  const resolved = path.resolve(temporary);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith("fanhao-collection-worker-"));
  removeOwnedTree(resolved);
}

async function verifyTaskCreationReplay() {
  const controlled = controlledChildren({ autoRelease: true });
  const options = clientOptions("task-creation-replay", { spawnProcess: controlled.spawnProcess });
  let client = createNovelCollectionWorkerClient(options);
  let discardReceipt = true, firstTask;
  const tasksPath = "/api/novels/collection/tasks";
  const server = http.createServer(createRequestHandler({
    attachAccessAnalytics() {}, attachAccessLogger() {}, routeAuth() {}, routeMedia() {}, requestCorsOrigin() {},
    requestAuthState: req => ({ allowed: true, user: { id: req.headers["x-fixture-account"] || "alice", role: "admin" } }),
    routeApi(req, res, url) {
      return routeNovelApi(req, res, url, {
        collectionService: client, requireLocalAdmin: () => true, readJsonBody,
        notFound: target => sendJson(target, 404, {}),
        sendJson(target, status, data) {
          if (discardReceipt && status === 201) {
            discardReceipt = false;
            firstTask = data.task;
            return target.destroy();
          }
          sendJson(target, status, data);
        }
      });
    }, serveStatic: (_req, res) => sendJson(res, 404, {}), sendJson, sendText
  }));
  try {
    await listen(server);
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (body, account = "alice", expectedOwner = `account:${account}`) => {
      const response = await fetch(base + tasksPath, { method: "POST", headers: {
        "Content-Type": "application/json", "X-Fixture-Account": account, "X-FanHao-Account-Owner": expectedOwner
      }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const lookupReceipt = async (key, account = "alice", expectedOwner = `account:${account}`) => {
      const response = await fetch(`${base}/api/novels/collection/creation-receipts/${encodeURIComponent(key)}`, {
        headers: { "X-Fixture-Account": account, "X-FanHao-Account-Owner": expectedOwner }
      });
      return { status: response.status, body: await response.json() };
    };
    const adapterId = (await client.createAdapter(adapterBody)).adapter.id;
    const body = { url: "https://fixture.invalid/lost-creation-receipt", adapterId, mode: "test", idempotencyKey: "a".repeat(32) };
    await client.start();
    await assert.rejects(request(body), TypeError);
    assert.ok(firstTask?.id, "the service must commit a first task before losing the HTTP response");
    await waitForAsync(async () => (await client.taskDetail(firstTask.id)).status === "succeeded");
    await client.stop();
    client = createNovelCollectionWorkerClient(options);
    await client.start();

    const confirmed = await lookupReceipt(body.idempotencyKey);
    assert.equal(confirmed.status, 200, "GET must recover the committed creation after the HTTP disconnect and Worker restart");
    assert.equal(confirmed.body.task.id, firstTask.id);
    assert.equal(confirmed.body.task.runId, firstTask.runId);
    assert.equal(confirmed.body.task.status, "succeeded");
    assert.deepEqual(confirmed.body.receipt, { taskId: firstTask.id, runId: firstTask.runId });
    assert.equal((await lookupReceipt(body.idempotencyKey, "beta")).status, 404, "another account cannot look up the receipt");
    assert.equal((await lookupReceipt(body.idempotencyKey, "beta", "account:alice")).body.code, "ACCOUNT_CHANGED");
    assert.equal((await lookupReceipt("missing")).status, 400);
    assert.equal((await lookupReceipt("e".repeat(32))).status, 404);
    assert.equal(controlled.records.filter(item => !item.probe).length, 1, "no receipt lookup may enqueue another run");

    const replay = await request(body);
    assert.equal(replay.status, 201);
    assert.equal(replay.body.task.runId, firstTask.runId, "replaying a completed creation after restart must not start another run");
    assert.equal(replay.body.task.status, "succeeded");
    assert.equal(replay.body.replayed, true);
    assert.equal(controlled.records.filter(item => !item.probe).length, 1);
    assert.equal((await request({ ...body, mode: "collect" })).status, 409, "changing the request cannot reuse its key");
    const staleAccount = await request(body, "beta", "account:alice");
    assert.equal(staleAccount.status, 409);
    assert.equal(staleAccount.body.code, "ACCOUNT_CHANGED", "auth rejects a previous account before receipt lookup or task admission");

    const checkpoint = path.join(options.outputRoot, firstTask.id, "checkpoint.json");
    fs.writeFileSync(checkpoint, "old checkpoint");
    const rollbackKey = "d".repeat(32);
    const checkDb = new DatabaseSync(options.dbPath);
    try {
      checkDb.exec(`CREATE TRIGGER fixture_reject_new_receipt BEFORE INSERT ON novel_collection_creation_receipts
        WHEN NEW.request_key = '${rollbackKey}' BEGIN SELECT RAISE(ABORT, 'fixture cannot write receipt'); END`);
      assert.equal((await request({ ...body, idempotencyKey: rollbackKey })).status, 500);
      assert.equal((await client.taskDetail(firstTask.id)).runId, firstTask.runId, "failed receipt write must roll back the rerun admission");
      assert.equal(fs.readFileSync(checkpoint, "utf8"), "old checkpoint", "rollback restores files staged before the receipt write");
    } finally {
      checkDb.exec("DROP TRIGGER IF EXISTS fixture_reject_new_receipt");
      checkDb.close();
    }

    const anotherAccount = await request(body, "beta");
    assert.equal(anotherAccount.status, 201, "request keys are isolated by authenticated account");
    assert.notEqual(anotherAccount.body.task.runId, firstTask.runId, "an independent submission may rerun the same source");
    const retired = (await request(body)).body;
    assert.deepEqual(retired, { ok: true, replayed: true, retired: true, receipt: { taskId: firstTask.id, runId: firstTask.runId } },
      "an old receipt cannot resolve to another run or start a new run");
    assert.deepEqual((await lookupReceipt(body.idempotencyKey)).body, retired);
    const active = await request(body, "beta");
    assert.equal(active.body.task.runId, anotherAccount.body.task.runId, "the admitted run is reused even while pending");
    await waitForAsync(async () => (await client.taskDetail(firstTask.id)).status === "succeeded");
    assert.equal(controlled.records.filter(item => !item.probe).length, 2);
    await client.deleteTask(firstTask.id, anotherAccount.body.task.runId);
    const deleted = (await request(body, "beta")).body;
    assert.deepEqual(deleted, { ok: true, replayed: true, retired: true, receipt: { taskId: firstTask.id, runId: active.body.task.runId } },
      "a lost or deleted task receipt cannot recreate its task");
    assert.deepEqual((await lookupReceipt(body.idempotencyKey, "beta")).body, deleted);
    assert.equal((await client.listTasks()).tasks.length, 0);
    console.log("novel-collection-worker: lost create receipt replays one completed run across HTTP disconnect and Worker restart");
  } finally {
    await client.stop();
    controlled.assertClosed();
    await new Promise(resolve => server.close(resolve));
  }
}

async function verifyQueueResumesAfterDatabaseLock() {
  const controlled = controlledChildren({ autoRelease: true });
  let releaseProbe, workerError = "";
  const pumpFailed = deferred();
  const options = clientOptions("queue-database-lock", {
    workerFactory(url, workerOptions) {
      const worker = new Worker(url, { ...workerOptions, stderr: true });
      worker.stderr.on("data", chunk => {
        workerError += chunk.toString();
        if (workerError.includes("queue failed") && workerError.includes("database is locked")) pumpFailed.resolve(workerError);
      });
      return worker;
    },
    spawnProcess(command, args, spawnOptions) {
      if (!args.includes("-c")) return controlled.spawnProcess(command, args, spawnOptions);
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      let closed = false;
      releaseProbe = () => {
        if (closed) return;
        closed = true;
        child.stdout.end("ok"); child.stderr.end();
        child.emit("close", 0, null);
      };
      child.kill = () => { releaseProbe(); return true; };
      return child;
    }
  });
  const client = createNovelCollectionWorkerClient(options);
  let lock, deadline;
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const { task } = await client.createTask({ url: "https://fixture.invalid/queued-under-lock", adapterId: adapter.id, mode: "test" });
    const starting = client.start();
    await waitFor(() => releaseProbe);
    // The Worker has restored interrupted records. Block only the next queue claim.
    lock = new DatabaseSync(options.dbPath);
    lock.exec("BEGIN IMMEDIATE");
    releaseProbe();
    const logged = await Promise.race([pumpFailed.promise, new Promise(resolve => { deadline = setTimeout(() => resolve(""), 8500); })]);
    assert.match(logged, /queue failed.*database is locked/s, "the first pump must hit the real SQLite busy timeout");
    assert.equal(lock.prepare("SELECT status FROM novel_collection_tasks WHERE id = ?").get(task.id).status, "queued");
    lock.exec("ROLLBACK"); lock.close(); lock = null;
    await starting;

    try { await waitForAsync(async () => (await client.taskDetail(task.id)).status === "succeeded"); }
    catch { assert.fail(`queued work did not resume without a new mutation after SQLite unlocked: ${(await client.taskDetail(task.id)).status}`); }
    const completed = await client.taskDetail(task.id);
    assert.equal(completed.runId, task.runId);
    assert.equal(completed.attempt, 1);
    assert.equal(controlled.records.filter(record => !record.probe).length, 1);
    console.log("novel-collection-worker: a persisted task resumes automatically after the SQLite writer lock clears");
  } finally {
    clearTimeout(deadline);
    lock?.close();
    releaseProbe?.();
    await client.stop();
    controlled.assertClosed();
  }
}

async function verifyTaskSourceAliases() {
  const options = clientOptions("task-source-aliases");
  let client = createNovelCollectionWorkerClient(options);
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const sourceUrl = "https://fixture.invalid/alias-book";
    const body = { adapterId: adapter.id, mode: "collect" };
    const originalUrl = `${sourceUrl};?`;
    const { task } = await client.createTask({ ...body, url: originalUrl });
    await client.stop();
    client = createNovelCollectionWorkerClient(options);

    for (const url of [sourceUrl, `${sourceUrl}?`, `${sourceUrl};`]) {
      const result = await client.createTask({ ...body, url });
      assert.equal(result.task.id, task.id, "an empty URL delimiter must reuse the persisted active task");
      assert.equal(result.alreadyActive, true);
      assert.equal(result.task.startUrl, originalUrl, "active task retains the URL previously shown to the user");
    }
    assert.equal((await client.listTasks()).tasks.length, 1);

    const taskDir = path.join(options.outputRoot, task.id);
    fs.mkdirSync(taskDir, { recursive: true });
    const checkpoint = path.join(taskDir, "checkpoint.json");
    fs.writeFileSync(checkpoint, JSON.stringify({
      identity: { sourceUrl, adapterId: adapter.id, mode: "collect" },
      chapters: [{ url: `${sourceUrl}/1`, title: "Chapter", content: "Saved collector text." }]
    }));
    await client.cancelTask(task.id);
    const retried = await client.createTask({ ...body, url: sourceUrl });
    assert.equal(retried.task.id, task.id);
    assert.equal(retried.resumed, true, "equivalent sources retain the checkpoint created by the collector");
    assert.equal(retried.task.progressCurrent, 1);
    assert.equal(fs.existsSync(checkpoint), true);

    const query = await client.createTask({ ...body, url: `${sourceUrl}?chapter=1` });
    assert.equal((await client.createTask({ ...body, url: `${sourceUrl};?chapter=1` })).task.id, query.task.id);
    for (const [url, mode] of [[`${sourceUrl}?chapter=2`, "collect"], [`${sourceUrl};;`, "collect"], [sourceUrl, "test"]]) {
      const result = await client.createTask({ ...body, mode, url });
      assert.equal(result.reused, false, "meaningful parameters and a separate mode must stay distinct");
    }
    const dot = await client.createTask({ ...body, url: "https://fixture.invalid/.;" });
    assert.equal((await client.createTask({ ...body, url: "https://fixture.invalid/.;?" })).task.id, dot.task.id);
    assert.equal((await client.createTask({ ...body, url: "https://fixture.invalid/" })).reused, false,
      "the collector preserves the literal dot segment exposed when removing empty path parameters");
    console.log("novel-collection-worker: equivalent source URLs reuse active tasks and compatible checkpoints across restart");
  } finally { await client.stop(); }
}

async function verifyRecentRetryReceipt() {
  const controlled = controlledChildren({ autoRelease: true });
  const options = clientOptions("recent-retry-receipt", { spawnProcess: controlled.spawnProcess });
  const history = createNovelCollectionStore({ dbPath: options.dbPath });
  let client = createNovelCollectionWorkerClient(options);
  try {
    const adapterId = history.createAdapter(adapterBody).id;
    const request = name => ({ url: `https://fixture.invalid/${name}`, adapterId, mode: "test" });
    const historical = Array.from({ length: 200 }, (_, index) => {
      const task = history.createTask(request(`history-${index}`));
      return history.failTask(task.id, "Previous collected task failure");
    });
    history.close();
    const db = new DatabaseSync(options.dbPath);
    try {
      const stamp = db.prepare("UPDATE novel_collection_tasks SET created_at = ?, finished_at = ?, updated_at = ? WHERE id = ?");
      for (const [index, task] of historical.entries()) {
        const date = new Date(Date.UTC(2020, 0, index + 1)).toISOString();
        stamp.run(date, date, date, task.id);
      }
    } finally { db.close(); }

    const [retried, replaced] = historical;
    const initial = await client.snapshot();
    assert.equal(initial.tasks.length, 200);
    assert.ok(initial.tasks.some(task => task.id === retried.id), "the old task was available to retry from the history page");
    // Make the retry fail during actual worker preparation without fetching any URL.
    fs.mkdirSync(options.outputRoot);
    fs.writeFileSync(path.join(options.outputRoot, retried.id), "synthetic task path occupied by a file");
    const { task: queued } = await client.runTask(retried.id, retried.runId);
    assert.notEqual(queued.runId, retried.runId);
    await client.start();
    await waitForAsync(async () => (await client.taskDetail(retried.id)).status === "failed");
    const latest = await client.taskDetail(retried.id);
    assert.equal(latest.runId, queued.runId);
    assert.match(latest.error, /无法准备采集任务文件/);
    const { tasks: afterRetry } = await client.snapshot();

    const { task: next } = await client.createTask(request("next-completed"));
    await waitForAsync(async () => (await client.taskDetail(next.id)).status === "succeeded");
    await client.stop();
    client = createNovelCollectionWorkerClient(options);
    await client.createTask(request("triggers-retention"));
    const kept = await client.taskDetail(retried.id);
    const expired = await client.taskDetail(replaced.id);
    assert.deepEqual({ first: afterRetry[0]?.id, keptRunId: kept?.runId ?? null, expiredId: expired?.id ?? null },
      { first: retried.id, keptRunId: latest.runId, expiredId: null },
      "the most recently failed attempt belongs first in history and survives retirement of the oldest finished receipt");
    console.log("novel-collection-worker: a recently failed retry stays visible and survives history retention across restart");
  } finally { history.close(); await client.stop(); controlled.assertClosed(); }
}

async function verifyAcceptedCancellationRecovery() {
  const controlled = controlledChildren({ hold: true });
  let worker, cancellationSent = false;
  const options = clientOptions("accepted-cancellation-recovery", {
    workerFactory: (url, workerOptions) => { worker = new Worker(url, workerOptions); return worker; },
    spawnProcess(command, args, spawnOptions) {
      const child = controlled.spawnProcess(command, args, spawnOptions);
      if (!args.includes("-c")) {
        const kill = child.kill.bind(child);
        child.kill = signal => {
          if (signal !== "SIGTERM") return kill(signal);
          cancellationSent = true;
          return true; // Keep the child alive until the Worker is lost.
        };
      }
      return child;
    }
  });
  let client = createNovelCollectionWorkerClient(options);
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const request = name => ({ url: `https://fixture.invalid/${name}`, adapterId: adapter.id, mode: "test" });
    const { task } = await client.createTask({ ...request("accepted-cancel"), mode: "collect" });
    await client.start();
    await waitFor(() => controlled.runner()?.ready);
    fs.writeFileSync(controlled.runner().gate, "go");
    await waitForAsync(async () => (await client.taskDetail(task.id)).checkpointCount === 1);
    const accepted = (await client.cancelTask(task.id, task.runId)).task;
    assert.equal(accepted.status, "cancelling");
    await waitFor(() => cancellationSent);
    assert.equal(controlled.runner().closed, false);
    await worker.terminate();
    await client.stop();
    controlled.assertClosed();

    const history = createNovelCollectionStore({ dbPath: options.dbPath });
    const operationId = "10000000-2000-4000-8000-000000000001";
    let interrupted, uncertain;
    try {
      assert.equal(history.getTask(task.id).status, "cancelling", "the old Worker did not persist a terminal result");
      interrupted = history.createTask(request("interrupted"));
      history.markRunning(interrupted.id);
      uncertain = history.createTask({ ...request("legacy-import-intent"), mode: "collect" });
      history.markRunning(uncertain.id);
      history.markCancelling(uncertain.id);
      history.markImportPending(uncertain.id, { operationId });
    } finally { history.close(); }

    client = createNovelCollectionWorkerClient(options);
    await client.start();
    const restored = await client.taskDetail(task.id);
    assert.equal(restored.status, "cancelled", "restart must preserve the user's accepted cancellation");
    assert.equal(restored.runId, accepted.runId);
    assert.equal(restored.error, "");
    assert.equal(restored.message, "任务已取消");
    assert.ok(restored.finishedAt);
    assert.equal(restored.checkpointCount, 1);
    assert.equal(restored.logTail, accepted.logTail);
    const ordinary = await client.taskDetail(interrupted.id);
    assert.equal(ordinary.status, "failed");
    assert.match(ordinary.error, /可重新执行/);
    const unresolved = await client.taskDetail(uncertain.id);
    assert.equal(unresolved.status, "failed", "an unresolved library import still requires verification");
    assert.equal(unresolved.result.operationId, operationId);
    assert.match(unresolved.error, /导入结果无法确认/);
    const { summary } = await client.snapshot();
    assert.deepEqual(summary.status, { cancelled: 1, failed: 2 });
    assert.equal(summary.active, 0);
    console.log("novel-collection-worker: restart restores an accepted cancellation without disguising an unknown import");
  } finally { await client.stop(); controlled.assertClosed(); }
}

async function verifyCommittedImportRecovery() {
  const controlled = controlledChildren({ autoRelease: true });
  const root = path.join(temporary, "committed-import-recovery");
  fs.mkdirSync(root);
  const novelDbPath = path.join(root, "novels.sqlite");
  const runtime = createNovelsRuntime({ dbPath: novelDbPath, projectRoot: process.cwd(),
    readJsonBody: async request => request.body,
    sendJson: (response, status, data) => Object.assign(response, { status, data }),
    notFound: () => assert.fail("expected a fixture route"),
    collectionServiceOptions: { spawnProcess: controlled.spawnProcess } });
  async function route(method, pathname, body) {
    const response = {};
    assert.equal(await runtime.routeApi({ method, body }, response, new URL(`http://fixture/api/novels/collection/${pathname}`)), true);
    return response;
  }
  const taskDbPath = path.join(root, "novel-collection.sqlite");
  try {
    await runtime.start();
    const { data: { adapter } } = await route("POST", "adapters", adapterBody);
    const taskDb = new DatabaseSync(taskDbPath);
    try {
      taskDb.exec("CREATE TRIGGER fixture_block_completion BEFORE UPDATE OF status ON novel_collection_tasks WHEN NEW.status='succeeded' BEGIN SELECT RAISE(FAIL,'fixture completion failed'); END");
      const { data: { task } } = await route("POST", "tasks", { url: "https://fixture.invalid/already-committed", adapterId: adapter.id, mode: "collect" });
      const detail = async () => (await route("GET", `tasks/${task.id}`)).data.task;
      await waitForAsync(async () => (await detail()).status === "failed");
      const interrupted = await detail();
      assert.equal(interrupted.result.outcome, "unknown");
      const { operationId } = interrupted.result;
      assert.deepEqual(Object.keys(interrupted.result).sort(), ["code", "operationId", "outcome"]);
      const writerDb = new DatabaseSync(novelDbPath);
      try {
        const receipt = writerDb.prepare("SELECT request_hash, response_json FROM novel_write_receipts WHERE operation_id=?")
          .get(operationId);
        assert(receipt, "the writer must have committed an independent receipt");
        const { book } = JSON.parse(receipt.response_json);
        assert.equal(book.title, "Synthetic collected book");
        await runtime.stop();
        taskDb.exec("DROP TRIGGER fixture_block_completion");

        const writeHash = writerDb.prepare("UPDATE novel_write_receipts SET request_hash=? WHERE operation_id=?");
        writeHash.run("0".repeat(64), operationId);
        await runtime.start();
        assert.equal((await detail()).result.outcome, "unknown", "a mismatched write receipt must preserve the replay guard");
        await runtime.stop();
        writeHash.run(receipt.request_hash, operationId);

        const moveReceipt = writerDb.prepare("UPDATE novel_write_receipts SET operation_id=? WHERE operation_id=?");
        moveReceipt.run("fixture-missing-receipt", operationId);
        await runtime.start();
        assert.equal((await detail()).result.outcome, "unknown", "the imported book alone must not prove this operation committed");
        await runtime.stop();
        moveReceipt.run(operationId, "fixture-missing-receipt");

        await runtime.start();
        const restored = await detail();
        assert.equal(restored.status, "succeeded", "restart must restore a confirmed import from its durable write receipt");
        assert.equal(restored.bookId, book.id);
        assert.equal(restored.result.chapterCount, 1);
        assert.equal(restored.runId, interrupted.runId);
        assert.equal(writerDb.prepare("SELECT COUNT(*) AS total FROM novel_write_receipts").get().total, 1,
          "recovery must not dispatch the book import again");
      } finally { writerDb.close(); }
    } finally { taskDb.close(); }
    console.log("novel-collection-worker: restart reconciles a durable import receipt without replay");
  } finally { await runtime.stop(); controlled.assertClosed(); }
}

async function verifyRejectedRetryLeavesState() {
  const controlled = controlledChildren({ hold: true });
  const options = clientOptions("rejected-retry-state", { spawnProcess: controlled.spawnProcess });
  let client = createNovelCollectionWorkerClient(options);
  const history = createNovelCollectionStore({ dbPath: options.dbPath });
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    async function seed(slug) {
      const input = { name: "Original task name", url: `https://fixture.invalid/${slug}`, adapterId: adapter.id, mode: "collect" };
      const { task } = await client.createTask(input);
      history.markRunning(task.id);
      const failed = history.failTask(task.id, "Previous attempt failed");
      const directory = path.join(options.outputRoot, task.id);
      fs.mkdirSync(directory, { recursive: true });
      const checkpoint = path.join(directory, "checkpoint.json");
      const checkpointText = JSON.stringify({ identity: { sourceUrl: task.startUrl, adapterId: adapter.id, mode: task.mode },
        chapters: [{ url: `${task.startUrl}/1`, title: "Saved chapter", content: "Text saved before interruption." }] });
      fs.writeFileSync(checkpoint, checkpointText);
      return { failed, input: { ...input, name: "Proposed task name" }, checkpoint, checkpointText };
    }
    const compatible = await seed("same-selector"), incompatible = await seed("changed-selector");
    const db = new DatabaseSync(options.dbPath);
    try {
      db.exec(`CREATE TRIGGER fixture_block_retry BEFORE UPDATE OF status ON novel_collection_tasks
        WHEN OLD.status = 'failed' AND NEW.status = 'queued'
        BEGIN SELECT RAISE(ABORT, 'fixture denied queue transition'); END`);
      async function attempt(record, expectedError) {
        const res = {};
        await routeNovelApi({ method: "POST" }, res, new URL("http://fixture/api/novels/collection/tasks"), {
          collectionService: client, readJsonBody: async () => record.input, notFound: () => assert.fail("known source"),
          sendJson: (response, status, body) => Object.assign(response, { status, body })
        });
        assert.equal(res.status, 500);
        assert.match(res.body.error, expectedError);
        return { task: await client.taskDetail(record.failed.id),
          checkpointText: fs.existsSync(record.checkpoint) ? fs.readFileSync(record.checkpoint, "utf8") : null };
      }
      const afterCompatible = await attempt(compatible, /fixture denied queue transition/);
      await client.updateAdapter(adapter.id, { config: { contentSelector: ".correct-body" } });
      const afterIncompatible = await attempt(incompatible, /fixture denied queue transition/);
      assert.deepEqual([afterCompatible, afterIncompatible], [compatible, incompatible].map(record => ({
        task: record.failed, checkpointText: record.checkpointText
      })), "rejecting a new queue run preserves both failed records and their previous checkpoints");
      db.exec(`DROP TRIGGER fixture_block_retry;
        CREATE TABLE fixture_parent (id INTEGER PRIMARY KEY);
        CREATE TABLE fixture_commit_guard (parent_id INTEGER REFERENCES fixture_parent(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER fixture_block_retry_commit AFTER UPDATE OF status ON novel_collection_tasks
        WHEN OLD.status = 'failed' AND NEW.status = 'queued'
        BEGIN INSERT INTO fixture_commit_guard VALUES (1); END;`);
      const afterRejectedCommit = await attempt(incompatible, /FOREIGN KEY constraint failed/i);
      assert.deepEqual(afterRejectedCommit, { task: incompatible.failed, checkpointText: incompatible.checkpointText },
        "commit rejection must restore a staged checkpoint and retain the failed run");
      db.exec("DROP TRIGGER fixture_block_retry_commit");
    } finally { db.close(); }
    const retried = await client.createTask(incompatible.input);
    assert.equal(retried.task.id, incompatible.failed.id);
    assert.notEqual(retried.task.runId, incompatible.failed.runId);
    assert.equal(retried.task.name, incompatible.input.name);
    assert.equal(retried.task.adapterSnapshot.config.contentSelector, ".correct-body");
    assert.equal(retried.task.status, "queued");
    assert.equal(retried.resumed, false);
    assert.equal(fs.existsSync(incompatible.checkpoint), false);
    const stagedPath = (record, runId = record.failed.runId, temporary = false) =>
      `${record.checkpoint}${temporary ? ".tmp" : ""}.${createHash("sha256").update(runId).digest("hex")}.retired`;
    fs.writeFileSync(stagedPath(incompatible), incompatible.checkpointText);
    history.failTask(incompatible.failed.id, "New run interrupted after the queue commit");
    await client.updateAdapter(adapter.id, { config: { contentSelector: ".body" } });
    fs.renameSync(compatible.checkpoint, stagedPath(compatible));
    await client.stop();
    client = createNovelCollectionWorkerClient(options);
    const recovered = await client.createTask(compatible.input);
    assert.equal(recovered.task.id, compatible.failed.id);
    assert.equal(recovered.resumed, true, "a still-current failed run recovers its staged file after restart");
    assert.equal(fs.readFileSync(compatible.checkpoint, "utf8"), compatible.checkpointText);
    await client.updateAdapter(adapter.id, { config: { contentSelector: ".correct-body" } });
    const isolated = await client.createTask(incompatible.input);
    assert.equal(isolated.resumed, false, "a committed run must never adopt a previous run's staged file after restart");
    assert.equal(fs.existsSync(incompatible.checkpoint), false);
    assert.equal(fs.existsSync(stagedPath(incompatible)), false);
    await client.cancelTask(isolated.task.id, isolated.task.runId);

    const previousFile = stagedPath(compatible);
    const currentFile = stagedPath(compatible, recovered.task.runId);
    const blockedFile = stagedPath(compatible, compatible.failed.runId, true);
    fs.writeFileSync(previousFile, compatible.checkpointText);
    fs.writeFileSync(currentFile, compatible.checkpointText);
    fs.mkdirSync(blockedFile);
    await client.start();
    await waitFor(() => controlled.runner()?.ready);
    const active = await client.taskDetail(compatible.failed.id);
    assert.equal(active.status, "running", "unremovable staged artifacts must not prevent a committed start");
    assert.equal(fs.existsSync(previousFile), false);
    assert.equal(fs.existsSync(currentFile), true, "startup cleanup must preserve the durable current run's file");
    assert.equal(fs.existsSync(blockedFile), true);
    console.log("novel-collection-worker: refused retries leave old task definitions and checkpoints intact");
  } finally { history.close(); await client.stop(); controlled.assertClosed(); }
}

async function verifyConcurrentAdapterChanges() {
  const client = createNovelCollectionWorkerClient(clientOptions("concurrent-adapter-changes"));
  const base = "/api/novels/collection/adapters";
  async function route(method, endpoint, body) {
    const response = {};
    const handled = await routeNovelApi({ method }, response, new URL(`http://fixture${endpoint}`), {
      collectionService: client, requireLocalAdmin: () => true, readJsonBody: async () => body,
      sendJson: (res, status, json) => Object.assign(res, { status, json }),
      notFound: (res) => { res.status = 404; }
    });
    assert.equal(handled, true);
    return response;
  }
  try {
    const created = await route("POST", base, adapterBody);
    assert.equal(created.status, 201);
    const { adapter } = created.json;
    const endpoint = `${base}/${adapter.id}`;
    const newer = await route("PATCH", endpoint, {
      expectedUpdatedAt: adapter.updatedAt, name: "Newer adapter", config: { contentSelector: ".newer" }
    });
    assert.equal(newer.status, 200);
    assert.notEqual(newer.json.adapter.updatedAt, adapter.updatedAt);

    const obsolete = await route("PATCH", endpoint, {
      expectedUpdatedAt: adapter.updatedAt, name: "Obsolete adapter", config: { contentSelector: ".obsolete" }
    });
    assert.equal(obsolete.status, 409, "a second editor cannot overwrite a newer committed adapter");
    assert.equal(obsolete.json.code, "NOVEL_COLLECTION_ADAPTER_CHANGED");
    const afterConflict = (await client.listAdapters()).adapters.find(item => item.id === adapter.id);
    assert.equal(afterConflict.name, "Newer adapter");
    assert.equal(afterConflict.config.contentSelector, ".newer");

    const legacy = await route("PATCH", endpoint, { description: "Legacy partial update" });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.json.adapter.config.contentSelector, ".newer");
    const deleteAt = (updatedAt) => route("DELETE", `${endpoint}?${new URLSearchParams({ expectedUpdatedAt: updatedAt })}`);
    const staleDelete = await deleteAt(adapter.updatedAt);
    assert.equal(staleDelete.status, 409, "a confirmation for the old adapter cannot remove its newer version");
    assert.equal(staleDelete.json.code, "NOVEL_COLLECTION_ADAPTER_CHANGED");
    assert.deepEqual((await client.listAdapters()).adapters.find(item => item.id === adapter.id), legacy.json.adapter);

    const currentDelete = await deleteAt(legacy.json.adapter.updatedAt);
    assert.equal(currentDelete.status, 200);
    assert.deepEqual(currentDelete.json.adapter, legacy.json.adapter);
    assert.equal((await client.listAdapters()).adapters.some(item => item.id === adapter.id), false);
    assert.equal((await deleteAt(legacy.json.adapter.updatedAt)).status, 409);
    assert.equal((await route("DELETE", endpoint)).status, 404, "legacy deletion keeps its missing-adapter response");
    const deleted = await route("PATCH", endpoint, { expectedUpdatedAt: legacy.json.adapter.updatedAt, name: "Deleted adapter" });
    assert.equal(deleted.status, 409);
    assert.equal(deleted.json.code, "NOVEL_COLLECTION_ADAPTER_CHANGED");
    console.log("novel-collection-worker: stale adapter edits and deletions preserve newer settings");
  } finally { await client.stop(); }
}

async function verifyStaleTaskRunCommands() {
  const options = clientOptions("stale-task-run-commands");
  let client = createNovelCollectionWorkerClient(options);
  const collection = "/api/novels/collection";
  async function route(method, endpoint, body) {
    const response = {};
    assert.equal(await routeNovelApi({ method }, response, new URL(`http://fixture${endpoint}`), {
      collectionService: client, requireLocalAdmin: () => true, readJsonBody: async () => body,
      sendJson: (res, status, json) => Object.assign(res, { status, json }), notFound: (res) => { res.status = 404; }
    }), true);
    return response;
  }
  try {
    const { json: { adapter } } = await route("POST", `${collection}/adapters`, adapterBody);
    const { json: { task: first } } = await route("POST", `${collection}/tasks`, {
      url: "https://fixture.invalid/stale-command", adapterId: adapter.id, mode: "test"
    });
    const taskPath = `${collection}/tasks/${first.id}`;
    const command = (method, action, runId) => route(method, `${taskPath}${action}${runId === undefined ? "" : `?${new URLSearchParams({ expectedRunId: runId })}`}`);
    assert.equal((await command("POST", "/cancel")).json.task.status, "cancelled");
    const { json: { task: newer } } = await command("POST", "/run");
    assert.equal(newer.status, "queued");
    assert.equal(newer.attempt, first.attempt, "two different queued runs can have the same started-attempt count");
    await client.stop();
    client = createNovelCollectionWorkerClient(options);

    const stale = await command("POST", "/cancel", first.runId ?? "original-run");
    assert.equal(stale.status, 409, "an old cancel must not cancel a later run of the same task record");
    assert.equal(stale.json.code, "NOVEL_COLLECTION_RUN_CHANGED");
    assert.ok(first.runId && newer.runId && newer.runId !== first.runId);
    assert.equal(Object.hasOwn(newer.options, "runId"), false);
    const current = (await route("GET", taskPath)).json.task;
    assert.equal(current.runId, newer.runId, "the latest run identity survives Worker replacement");
    assert.equal(current.status, "queued");

    const cancelled = await command("POST", "/cancel", newer.runId);
    assert.equal(cancelled.json.task.status, "cancelled");
    assert.equal(cancelled.json.task.runId, newer.runId);
    for (const [method, action] of [["POST", "/run"], ["DELETE", ""]]) {
      const obsolete = await command(method, action, first.runId);
      assert.equal(obsolete.status, 409);
      assert.equal(obsolete.json.code, "NOVEL_COLLECTION_RUN_CHANGED");
    }
    assert.equal((await route("GET", taskPath)).json.task.status, "cancelled");
    assert.equal((await command("DELETE", "", newer.runId)).status, 200);
    assert.equal((await route("GET", taskPath)).status, 404);

    const { json: { task: legacy } } = await route("POST", `${collection}/tasks`, {
      url: "https://fixture.invalid/legacy-command", adapterId: adapter.id, mode: "test"
    });
    const stored = new DatabaseSync(options.dbPath);
    try {
      stored.prepare("UPDATE novel_collection_tasks SET options_json=json_remove(options_json, '$.runId') WHERE id=?").run(legacy.id);
    } finally { stored.close(); }
    const legacyPath = `${collection}/tasks/${legacy.id}`;
    const legacyRun = (await route("GET", legacyPath)).json.task.runId;
    const legacyQuery = new URLSearchParams({ expectedRunId: legacyRun });
    assert.equal((await route("POST", `${legacyPath}/cancel?${legacyQuery}`)).json.task.status, "cancelled");
    const migrated = (await route("POST", `${legacyPath}/run?${legacyQuery}`)).json.task;
    assert.notEqual(migrated.runId, legacyRun);
    assert.equal((await route("POST", `${legacyPath}/cancel?${legacyQuery}`)).status, 409);
    console.log("novel-collection-worker: stale run commands cannot affect the currently admitted run");
  } finally { await client.stop(); }
}

async function verifyRejectedRunPreservesCheckpoint(adapterId) {
  const input = { url: "https://fixture.invalid/checkpoint-retry", adapterId, mode: "collect" };
  const post = async (suffix = "") => {
    const response = {};
    const url = new URL(`http://fixture/api/novels/collection/tasks${suffix}`);
    assert.equal(await routeNovelApi({ method: "POST" }, response, url, {
      collectionService: service, requireLocalAdmin: () => true, readJsonBody: async () => input,
      sendJson: (res, status, body) => Object.assign(res, { status, body })
    }), true);
    return response;
  };
  const start = await post();
  assert.equal(start.status, 201);
  const { task } = start.body;
  assert.equal(task.status, "queued");
  assert.equal(task.canCancel, true);
  const output = path.join(temporary, "jobs", task.id);
  fs.mkdirSync(output, { recursive: true });
  const checkpoint = path.join(output, "checkpoint.json");
  const staging = `${checkpoint}.tmp`;
  const checkpointText = JSON.stringify({
    identity: { sourceUrl: task.startUrl, adapterId, mode: task.mode },
    chapters: [{ url: `${task.startUrl}/1`, content: "Synthetic completed chapter" }]
  });
  const writeCheckpoints = () => {
    fs.writeFileSync(checkpoint, checkpointText);
    fs.writeFileSync(staging, "synthetic in-flight checkpoint");
  };
  const run = () => post(`/${task.id}/run`);
  writeCheckpoints();

  const queued = await run();
  assert.equal(queued.status, 200);
  assert.equal(queued.body.alreadyActive, true);
  store.markRunning(task.id);
  store.updateCheckpoint(task.id, { count: 1, total: 2 });
  for (const status of ["running", "cancelling"]) {
    if (status === "cancelling") store.markCancelling(task.id);
    const before = store.getTask(task.id);
    const rejected = await run();
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.error, "任务正在运行");
    const duplicateStart = await post();
    assert.equal(duplicateStart.status, 201);
    assert.equal(duplicateStart.body.alreadyActive, true);
    assert.deepEqual(store.getTask(task.id), before, `${status}: duplicate run must not mutate task state`);
    assert.equal(fs.existsSync(checkpoint), true, `${status}: rejected run deleted the saved checkpoint`);
    assert.equal(fs.readFileSync(checkpoint, "utf8"), checkpointText);
    assert.equal(fs.readFileSync(staging, "utf8"), "synthetic in-flight checkpoint");
  }
  store.failTask(task.id, "fixture cancellation", { cancelled: true });
  const beforeReadFailure = store.getTask(task.id);
  for (const [method, code, retry] of [["statSync", "EIO", run], ["readFileSync", "EBUSY", post]]) {
    const original = fs[method];
    let rejected;
    fs[method] = (file, ...args) => {
      if (file === checkpoint) throw Object.assign(new Error(`fixture checkpoint ${code}`), { code });
      return original(file, ...args);
    };
    try { rejected = await retry(); } finally { fs[method] = original; }
    assert.equal(fs.existsSync(checkpoint), true, `${method}: a temporary I/O error must not delete the checkpoint`);
    assert.equal(rejected.status, 500, `${method}: a temporary I/O error must reject the retry`);
    assert.match(rejected.body.error, new RegExp(`无法读取采集断点.*${code}`));
    assert.deepEqual(store.getTask(task.id), beforeReadFailure, `${method}: the terminal run must be untouched`);
    assert.equal(fs.readFileSync(checkpoint, "utf8"), checkpointText);
    assert.equal(fs.readFileSync(staging, "utf8"), "synthetic in-flight checkpoint");
  }
  const resumed = await run();
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.resumed, true);
  assert.equal(resumed.body.task.checkpointCount, 1);
  assert.equal(fs.readFileSync(checkpoint, "utf8"), checkpointText);

  const invalidIdentity = JSON.parse(checkpointText);
  invalidIdentity.identity.sourceUrl = { toString: null };
  for (const invalid of ["{malformed checkpoint", JSON.stringify(invalidIdentity), null]) {
    store.markRunning(task.id);
    store.failTask(task.id, "fixture interruption");
    if (invalid !== null) fs.writeFileSync(checkpoint, invalid);
    const restarted = await run();
    assert.equal(restarted.status, 200);
    assert.equal(restarted.body.resumed, false, "invalid and missing checkpoints permit a fresh run");
    assert.equal(restarted.body.task.checkpointCount, 0);
    assert.equal(fs.existsSync(checkpoint), false);
  }

  for (const [restart, expectedStatus] of [[run, 200], [post, 201]]) {
    store.markRunning(task.id);
    store.completeTask(task.id);
    writeCheckpoints();
    const rerun = await restart();
    assert.equal(rerun.status, expectedStatus);
    assert.equal(rerun.body.task.status, "queued");
    assert.equal(rerun.body.resumed, false);
    assert.equal(rerun.body.task.checkpointCount, 0);
    assert.equal(fs.existsSync(checkpoint), false);
    assert.equal(fs.existsSync(staging), false);
  }
}

function clientOptions(name, extra = {}) {
  const root = path.join(temporary, name);
  fs.mkdirSync(root, { recursive: true });
  return { dbPath: path.join(root, "collection.sqlite"), credentialRoot: path.join(root, "credentials"),
    outputRoot: path.join(root, "jobs"), projectRoot: process.cwd(),
    importCollectedBook() { assert.fail("test-mode collector must not import"); }, ...extra };
}
async function holdLock(file, milliseconds = 300) {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(workerData.file);
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    parentPort.postMessage('locked');
    setTimeout(() => { db.exec('ROLLBACK'); db.close(); parentPort.close(); }, workerData.milliseconds);
  `, { eval: true, workerData: { file, milliseconds } });
  await new Promise((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); });
  return worker;
}
async function verifyWorkerLockAndReplacement() {
  const options = clientOptions("lock");
  const client = createNovelCollectionWorkerClient({ ...options, maxPending: 2, maxPendingBytes: 1024 });
  const server = http.createServer((_req, res) => { res.end("healthy"); });
  await listen(server);
  let holder;
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    for (const [label, operation] of [
      ["adapter", () => client.updateAdapter(adapter.id, { ...adapterBody, name: "updated" })],
      ["task", () => client.createTask({ url: "https://fixture.invalid/lock", adapterId: adapter.id, mode: "test" })]
    ]) {
      holder = await holdLock(options.dbPath);
      let finished = false;
      const start = performance.now();
      const writing = operation().then((data) => { finished = true; return data; });
      const health = await fetch(`http://127.0.0.1:${server.address().port}/health`);
      assert.equal(await health.text(), "healthy");
      assert.equal(finished, false, `${label}: health must finish while the DB write is waiting`);
      const healthMs = Math.round(performance.now() - start);
      await writing;
      assert.ok(performance.now() - start >= 180);
      console.log(`novel-collection-worker ${label}: health=${healthMs}ms while write lock waits`);
      await holder.terminate(); holder = null;
    }
    holder = await holdLock(options.dbPath);
    const first = client.createAdapter({ ...adapterBody, name: "capacity one" });
    const second = client.listAdapters();
    await assert.rejects(client.listTasks(), { code: "NOVEL_COLLECTION_QUEUE_FULL" });
    await assert.rejects(client.createAdapter({ ...adapterBody, description: "x".repeat(2048) }), { code: "NOVEL_COLLECTION_QUEUE_FULL" });
    const rejectedSecond = assert.rejects(second, { code: "NOVEL_COLLECTION_STOPPED" });
    const stopping = client.stop();
    await rejectedSecond;
    // A request already inside SQLite is allowed to finish its known outcome.
    await first; await stopping;
    await holder.terminate(); holder = null;
    await assert.rejects(client.listAdapters(), { code: "NOVEL_COLLECTION_STOPPED" });
    await client.start();
    assert.equal((await client.listAdapters()).adapters.some((item) => item.name === "capacity one"), true);
    await client.stop();

    const replacement = path.join(path.dirname(options.dbPath), "replacement.sqlite");
    const alternate = createNovelCollectionStore({ dbPath: replacement });
    const replacementAdapter = alternate.createAdapter({ ...adapterBody, name: "replacement identity" });
    alternate.close();
    // No running task in this case. Every RPC releases its connection before ack.
    const reader = createNovelCollectionWorkerClient(options);
    try {
      await reader.listAdapters();
      fs.renameSync(options.dbPath, options.dbPath + ".old");
      fs.renameSync(replacement, options.dbPath);
      const adapters = (await reader.listAdapters()).adapters;
      assert.equal(adapters.some((item) => item.id === replacementAdapter.id), true);
      assert.equal(adapters.some((item) => item.name === "capacity one"), false);
    } finally { await reader.stop(); }
  } finally { if (holder) await holder.terminate(); await client.stop(); await closeServer(server); }
}

// Actual ChildProcess handles live only in the parent. These scripts use fixture
// files as gates and never interpret/fetch the synthetic HTTPS task URL.
function childSource() { return String.raw`
const fs = require('node:fs');
const path = require('node:path');
const input = JSON.parse(process.argv[1]);
if (input.probe) { setTimeout(() => process.stdout.write('ok'), 20); }
else {
  const config = JSON.parse(fs.readFileSync(input.config, 'utf8'));
  process.stdout.write('fixture-ready\n');
  const timer = setInterval(() => {
    if (!fs.existsSync(input.gate)) return;
    clearInterval(timer);
    process.stdout.write(JSON.stringify({event:'progress',current:1,total:2,message:'fixture progress'})+'\n');
    process.stdout.write(JSON.stringify({event:'checkpoint',saved:1,total:2,message:'fixture checkpoint'})+'\n');
    if (input.hold) { setInterval(() => {}, 1000); return; }
    const result={status:'ok', book:{title:'Synthetic collected book',sourceUrl:config.url,chapters:[{title:'Chapter',url:config.url+'/1',content:'Synthetic content for worker fixture.'}]}};
    fs.writeFileSync(input.result, JSON.stringify(result));
  }, 10);
}`; }
function controlledChildren({ hold = false, autoRelease = false } = {}) {
  const records = [];
  const spawnProcess = (_command, args, options) => {
    const probe = args.includes("-c");
    const result = args[args.indexOf("--result") + 1];
    const gate = probe ? "" : path.join(path.dirname(result), "fixture-go");
    const config = args[args.indexOf("--config") + 1];
    const child = spawn(process.execPath, ["-e", childSource(), JSON.stringify({ probe, result, gate, config, hold })], options);
    const record = { child, probe, gate, closed: false, ready: false, output: "" };
    records.push(record);
    child.stdout.on("data", (chunk) => { record.output += chunk.toString(); record.ready ||= record.output.includes("fixture-ready"); });
    child.stderr.on("data", (chunk) => { record.output += chunk.toString(); });
    child.once("close", (code) => { record.closed = true; record.code = code; });
    if (autoRelease && !probe) fs.writeFileSync(gate, "go");
    return child;
  };
  return { records, spawnProcess, runner: () => records.findLast((item) => !item.probe),
    assertClosed() { assert.equal(records.every((item) => item.closed), true, "all owned Node children must emit close before stop resolves"); } };
}
async function verifyCollectorOutputRootRetry() {
  const controlled = controlledChildren({ autoRelease: true });
  const options = clientOptions("collector-root-retry", { spawnProcess: controlled.spawnProcess });
  const client = createNovelCollectionWorkerClient(options);
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const task = (await client.createTask({ url: "https://fixture.invalid/root-retry", adapterId: adapter.id, mode: "test" })).task;
    fs.writeFileSync(options.outputRoot, "file occupying the collection output root");
    await assert.rejects(client.start(), { code: "EEXIST" });
    assert.equal((await client.taskDetail(task.id)).status, "queued");
    assert.equal(controlled.records.length, 0);

    fs.unlinkSync(options.outputRoot);
    await client.start();
    assert.equal((await client.runtimeStatus()).ready, true, "after repairing the output root, start must perform its runtime probe");
    await waitForAsync(async () => (await client.taskDetail(task.id)).status === "succeeded");
    assert.equal((await client.taskDetail(task.id)).attempt, 1);
  } finally { await client.stop(); controlled.assertClosed(); }
}

async function verifyFailedCollectorPreparation() {
  const controlled = controlledChildren({ autoRelease: true });
  const options = clientOptions("collector-preparation", { spawnProcess: controlled.spawnProcess });
  const client = createNovelCollectionWorkerClient(options);
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const enqueue = async (name) => (await client.createTask({
      url: `https://fixture.invalid/${name}`, adapterId: adapter.id, mode: "test"
    })).task;
    const outputError = await enqueue("unavailable-output"), configError = await enqueue("blocked-config"), logError = await enqueue("blocked-log");
    const following = await enqueue("valid-after-failure");
    const outputPath = (task) => path.join(options.outputRoot, task.id);
    fs.mkdirSync(options.outputRoot);
    fs.writeFileSync(outputPath(outputError), "file occupying the task directory");
    fs.mkdirSync(outputPath(configError));
    fs.mkdirSync(path.join(outputPath(configError), "task.json"));
    fs.mkdirSync(outputPath(logError));
    fs.mkdirSync(path.join(outputPath(logError), "collector.log"));
    const checkpointPath = path.join(outputPath(logError), "checkpoint.json");
    fs.writeFileSync(checkpointPath, "synthetic checkpoint");

    await client.start();
    await waitForAsync(async () => (await client.taskDetail(following.id)).status === "succeeded");
    for (const task of [outputError, configError, logError]) {
      const failed = await client.taskDetail(task.id);
      assert.equal(failed.status, "failed", "a task whose collector cannot be prepared must leave running state");
      assert.equal(failed.attempt, 1);
      assert.match(failed.error, /无法准备采集任务文件/);
      assert.ok(failed.finishedAt, "the task records a terminal timestamp");
      assert.deepEqual(failed.result, {}, "a preparation failure never dispatched an import");
    }
    assert.equal(fs.readFileSync(checkpointPath, "utf8"), "synthetic checkpoint");
    assert.equal(controlled.records.filter((record) => !record.probe).length, 1, "only the valid task reaches the collector");
    fs.unlinkSync(outputPath(outputError));
    await client.runTask(outputError.id);
    await waitForAsync(async () => (await client.taskDetail(outputError.id)).status === "succeeded");
    assert.equal((await client.taskDetail(outputError.id)).attempt, 2);
  } finally { await client.stop(); controlled.assertClosed(); }
}

async function verifyCheckpointAdapterCompatibility() {
  const options = clientOptions("checkpoint-adapter");
  const client = createNovelCollectionWorkerClient(options);
  const persisted = createNovelCollectionStore({ dbPath: options.dbPath });
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    async function interruptedTask(name) {
      const input = { url: `https://fixture.invalid/${name}`, adapterId: adapter.id, mode: "collect" };
      const task = (await client.createTask(input)).task;
      persisted.markRunning(task.id);
      persisted.updateCheckpoint(task.id, { count: 1, total: 2 });
      persisted.failTask(task.id, "fixture interruption");
      const directory = path.join(options.outputRoot, task.id);
      const checkpoint = path.join(directory, "checkpoint.json");
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(checkpoint, JSON.stringify({
        identity: { sourceUrl: task.startUrl, adapterId: adapter.id, mode: task.mode },
        chapters: [{ url: `${task.startUrl}/1`, content: "Body from the old selector" }]
      }));
      return { input, task, checkpoint };
    }

    const renamed = await interruptedTask("same-parser");
    const changedRun = await interruptedTask("changed-parser-run");
    const changedCreate = await interruptedTask("changed-parser-create");
    await client.updateAdapter(adapter.id, {
      name: "Renamed synthetic adapter",
      config: { delayMs: 0, timeoutMs: 12000, maxChapters: 3 }
    });
    const resumed = await client.runTask(renamed.task.id);
    assert.equal(resumed.resumed, true, "changing display metadata or fetch pacing must retain the checkpoint");
    assert.equal(fs.existsSync(renamed.checkpoint), true);

    const changed = await client.updateAdapter(adapter.id, { config: { contentSelector: ".correct-body" } });
    assert.equal(changed.adapter.id, adapter.id);
    const staging = `${changedCreate.checkpoint}.tmp`;
    fs.mkdirSync(staging);
    const before = await client.taskDetail(changedCreate.task.id);
    await assert.rejects(client.createTask(changedCreate.input), { statusCode: 500 });
    assert.deepEqual(await client.taskDetail(changedCreate.task.id), before, "a blocked cleanup cannot publish the new definition or queue the retry");
    assert.equal(fs.existsSync(changedCreate.checkpoint), true);
    fs.rmdirSync(staging);
    for (const [record, retry] of [
      [changedRun, () => client.runTask(changedRun.task.id)],
      [changedCreate, () => client.createTask(changedCreate.input)]
    ]) {
      const queued = await retry();
      assert.equal(queued.task.id, record.task.id, "retry still reuses the task record");
      assert.equal(queued.task.adapterSnapshot.config.contentSelector, ".correct-body");
      assert.equal(queued.resumed, false, "an edited selector must not resume chapters captured by the earlier parser");
      assert.equal(queued.task.checkpointCount, 0);
      assert.equal(fs.existsSync(record.checkpoint), false, "the collector cannot load stale checkpoint bodies");
    }
  } finally { await client.stop(); persisted.close(); }
}

async function verifyCollectorResultOwnership() {
  const controlled = controlledChildren({ autoRelease: true });
  let runnerStarts = 0, imports = 0;
  const options = clientOptions("collector-result-owner", {
    spawnProcess(command, args, options) {
      if (!args.includes("-c") && ++runnerStarts === 2) return spawn(process.execPath, ["-e", ""], options);
      return controlled.spawnProcess(command, args, options);
    },
    importCollectedBook() { imports += 1; return { book: { id: "synthetic-book", title: "Synthetic collected book" } }; }
  });
  const client = createNovelCollectionWorkerClient(options);
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const task = (await client.createTask({ url: "https://fixture.invalid/old-result", adapterId: adapter.id, mode: "collect" })).task;
    await client.start();
    await waitForAsync(async () => (await client.taskDetail(task.id)).status === "succeeded");
    assert.equal(imports, 1);
    const oldResult = path.join(options.outputRoot, task.id, "result.json");
    assert.equal(JSON.parse(fs.readFileSync(oldResult, "utf8")).status, "ok");

    await client.runTask(task.id);
    await waitForAsync(async () => {
      const latest = await client.taskDetail(task.id);
      return latest.attempt === 2 && ["failed", "succeeded"].includes(latest.status);
    });
    const latest = await client.taskDetail(task.id);
    assert.equal(latest.status, "failed", "a collector exit without fresh output must never replay an earlier result");
    assert.match(latest.error, /结果文件不存在/);
    assert.equal(imports, 1);
    assert.deepEqual(latest.result, {});
  } finally { await client.stop(); controlled.assertClosed(); }
}

async function verifyOwnedChildLifecycle() {
  const controlled = controlledChildren({ hold: true });
  const options = clientOptions("progress", { spawnProcess: controlled.spawnProcess });
  const client = createNovelCollectionWorkerClient(options);
  let holder;
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const task = (await client.createTask({ url: "https://fixture.invalid/progress", adapterId: adapter.id, mode: "test" })).task;
    await client.start();
    await waitFor(() => { if (controlled.runner()?.closed) assert.fail(JSON.stringify(controlled.records.map(({ probe, output, code }) => ({ probe, output, code })))); return controlled.runner()?.ready; });
    // The background pump/quiet child must release SQLite without a read RPC.
    fs.renameSync(options.dbPath, options.dbPath + ".quiet");
    fs.renameSync(options.dbPath + ".quiet", options.dbPath);
    holder = await holdLock(options.dbPath, 450);
    fs.writeFileSync(controlled.runner().gate, "go");
    await waitFor(() => controlled.runner().output.includes('"event":"progress"'));
    let returned = false;
    const detail = client.taskDetail(task.id).then((data) => { returned = true; return data; });
    await delay(20);
    assert.equal(returned, false, "progress update owns the Worker write lock, rather than blocking the parent");
    assert.equal(client.diagnostics().children, 1);
    await detail;
    await holder.terminate(); holder = null;
    const progress = await client.taskDetail(task.id);
    assert.equal(progress.progressCurrent, 1); assert.equal(progress.checkpointCount, 1);
    assert.equal(progress.canCancel, true);
    assert.equal(progress.runId, task.runId, "the queued run identity survives runner start and progress");
    const cancellation = await client.cancelTask(task.id, task.runId);
    assert.equal(cancellation.task.status, "cancelling");
    assert.equal(cancellation.task.canCancel, false);
    await waitFor(() => controlled.runner().closed);
    await waitForAsync(async () => (await client.taskDetail(task.id)).status === "cancelled");
    await client.runTask(task.id);
    await waitFor(() => controlled.records.filter((item) => !item.probe).length === 2 && controlled.runner().ready);
    const stopping = client.stop();
    await assert.rejects(client.createTask({ url: "https://fixture.invalid/late", adapterId: adapter.id }), { code: "NOVEL_COLLECTION_STOPPED" });
    await stopping; controlled.assertClosed();
    const persisted = createNovelCollectionStore({ dbPath: options.dbPath });
    const failed = persisted.getTask(task.id);
    assert.equal(failed.status, "failed");
    const stamp = JSON.stringify(failed); await delay(50);
    assert.equal(JSON.stringify(persisted.getTask(task.id)), stamp, "there must be no late child progress/write after stop");
    persisted.close();
    await client.start(); assert.equal((await client.runtimeStatus()).ready, true);
    await client.stop(); controlled.assertClosed();
  } finally { if (holder) await holder.terminate(); await client.stop(); }

  const owned = controlledChildren({ hold: true });
  const failing = createNovelCollectionWorkerClient(clientOptions("worker-exit", { spawnProcess: owned.spawnProcess,
    workerFactory: (_url, options) => new Worker(new URL("./fixtures/novel-collection-worker-fault.mjs", import.meta.url), { ...options, workerData: { ...options.workerData, fixtureFault: "exit-with-child" } }) }));
  try {
    const adapter = (await failing.createAdapter(adapterBody)).adapter;
    await failing.createTask({ url: "https://fixture.invalid/exit", adapterId: adapter.id, mode: "test" });
    const starting = failing.start();
    // start may acknowledge before the background pump asks for its runner.
    await starting.catch((error) => assert.equal(error.code, "NOVEL_COLLECTION_WORKER_UNAVAILABLE"));
    await waitFor(() => owned.records.some((item) => !item.probe));
    await waitFor(() => owned.records.every((item) => item.closed));
    await failing.stop(); owned.assertClosed();
  } finally { await failing.stop(); }
}

async function verifyImportDrainAndRuntime() {
  const controlled = controlledChildren({ autoRelease: true });
  const entered = deferred(), release = deferred();
  let imports = 0;
  const options = clientOptions("import", { spawnProcess: controlled.spawnProcess,
    importCollectedBook: async () => { imports += 1; entered.resolve(); await release.promise; return { book: { id: "synthetic-book", title: "Synthetic collected book" } }; } });
  const client = createNovelCollectionWorkerClient(options);
  let stopping;
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const input = { url: "https://fixture.invalid/import", adapterId: adapter.id, mode: "collect" };
    const task = (await client.createTask(input)).task;
    await client.start(); await entered.promise;
    const post = async (suffix = "") => {
      const response = {};
      assert.equal(await routeNovelApi({ method: "POST" }, response, new URL(`http://fixture/api/novels/collection/tasks${suffix}`), {
        collectionService: client,
        requireLocalAdmin: () => true,
        readJsonBody: async () => input,
        sendJson: (target, status, data) => Object.assign(target, { status, data })
      }), true);
      return response;
    };
    const duplicate = await post();
    assert.equal(duplicate.status, 201, "a repeat submission should find the same owned import without relaunching it");
    assert.equal(duplicate.data.alreadyActive, true);
    assert.equal(duplicate.data.task.id, task.id);
    assert.equal((await client.listTasks()).tasks.length, 1);
    const unowned = createNovelCollectionService({ dbPath: options.dbPath, novelStore: {
      importCollectedBook() { assert.fail("an unowned import intent must not replay"); }
    } });
    try {
      assert.throws(() => unowned.createTask(input), { statusCode: 409, outcome: "unknown" });
    } finally { await unowned.stop(); }
    const cancellation = await post(`/${task.id}/cancel`);
    assert.equal(cancellation.status, 409, "a submitted book import must not report that cancellation was accepted");
    assert.match(cancellation.data.error, /正在导入书库/);
    const importing = await client.taskDetail(task.id);
    assert.equal(importing.status, "running");
    assert.equal(importing.canCancel, false);
    assert.equal(importing.message, "正在导入书库");
    let stopped = false;
    stopping = client.stop().then(() => { stopped = true; });
    await delay(60); assert.equal(stopped, false, "stop must wait for the one dispatched import outcome");
    release.resolve(); await stopping; controlled.assertClosed();
    assert.equal(imports, 1);
    const persisted = createNovelCollectionStore({ dbPath: options.dbPath });
    const completed = persisted.getTask(task.id); persisted.close();
    assert.equal(completed.status, "succeeded");
    assert.equal(completed.canCancel, false);
    assert.equal(completed.bookId, "synthetic-book");
  } finally { release.resolve(); await stopping; await client.stop(); }

  const runtimeChildren = controlledChildren({ autoRelease: true });
  const runtimeRoot = path.join(temporary, "runtime"); fs.mkdirSync(runtimeRoot);
  let body = adapterBody;
  const runtime = createNovelsRuntime({ dbPath: path.join(runtimeRoot, "novels.sqlite"), projectRoot: process.cwd(),
    readJsonBody: async () => body, sendJson: (res, status, data) => { res.status = status; res.data = data; },
    notFound: (res) => { res.status = 404; }, collectionServiceOptions: { spawnProcess: runtimeChildren.spawnProcess } });
  const route = async (method, pathname) => { const res = {}; assert.equal(await runtime.routeApi({ method }, res, new URL(`http://fixture${pathname}`)), true); return res; };
  try {
    await runtime.start();
    const adapter = await route("POST", "/api/novels/collection/adapters"); assert.equal(adapter.status, 201);
    body = { url: "https://fixture.invalid/runtime", adapterId: adapter.data.adapter.id, mode: "collect" };
    const created = await route("POST", "/api/novels/collection/tasks"); assert.equal(created.status, 201);
    await waitForAsync(async () => (await route("GET", `/api/novels/collection/tasks/${created.data.task.id}`)).data.task.status === "succeeded");
    const books = runtime.store.listBooks(new URL("http://fixture/api/novels"));
    assert.equal(books.books.length, 1); assert.equal(books.books[0].title, "Synthetic collected book");
    const adapters = await route("GET", "/api/novels/collection/adapters"); assert.ok(Array.isArray(adapters.data.adapters));
    const tasks = await route("GET", "/api/novels/collection/tasks"); assert.ok(Array.isArray(tasks.data.tasks));
    const snapshot = await route("GET", "/api/novels/collection"); assert.equal(snapshot.data.runtime.ready, true);
    assert.equal((await route("GET", "/api/novels/collection/tasks/missing")).status, 404);
    const disconnected = { destroyed: true };
    await runtime.routeApi({ method: "GET" }, disconnected, new URL("http://fixture/api/novels/collection"));
    assert.equal(disconnected.status, undefined);
    await runtime.beginStop();
    assert.equal((await route("POST", "/api/novels/collection/tasks")).status, 503);
    await runtime.stop(); runtimeChildren.assertClosed();
    await runtime.start(); assert.equal((await route("GET", "/api/novels/collection")).status, 200);
  } finally { await runtime.stop(); runtimeChildren.assertClosed(); }
}

function collectionRuntimeFixture(name, collectionServiceFactory) {
  const controlled = controlledChildren();
  const directory = path.join(temporary, name);
  fs.mkdirSync(directory);
  const runtime = createNovelsRuntime({
    dbPath: path.join(directory, "novels.sqlite"), projectRoot: process.cwd(),
    collectionServiceFactory,
    collectionServiceOptions: { spawnProcess: controlled.spawnProcess },
    readJsonBody: async request => request.body,
    sendJson: (response, status, data) => Object.assign(response, { status, data }),
    notFound: (response) => { response.status = 404; }
  });
  const route = async (method, pathname, body) => {
    const response = {};
    assert.equal(await runtime.routeApi({ method, body }, response, new URL(`http://fixture${pathname}`)), true);
    return response;
  };
  return { controlled, runtime, route };
}

async function verifyRemovedBookDuringCollection({ queuedAcrossRestart = false, absentAtAdmission = false } = {}) {
  const { controlled, runtime, route } = collectionRuntimeFixture(`collect-after-delete-${queuedAcrossRestart}-${absentAtAdmission}`);
  const sourceUrl = "https://fixture.invalid/deleted-during-collection";
  const importOriginal = () => runtime.store.importCollectedBook({
    sourceUrl, title: "Previously collected title", chapters: [{ title: "Chapter", content: "Previously collected text." }]
  });
  try {
    await runtime.start();
    let original = absentAtAdmission ? null : await importOriginal();
    const adapters = await route("POST", "/api/novels/collection/adapters", adapterBody);
    assert.equal(adapters.status, 201);
    const input = { url: sourceUrl, adapterId: adapters.data.adapter.id, mode: "collect" };
    const tasksPath = "/api/novels/collection/tasks";
    const runnerCount = () => controlled.records.filter(record => !record.probe).length;
    if (queuedAcrossRestart) {
      const blocker = await route("POST", tasksPath, { ...input, url: "https://fixture.invalid/test-blocker", mode: "test" });
      assert.equal(blocker.status, 201);
      await waitFor(() => controlled.runner()?.ready);
    }
    const started = await route("POST", tasksPath, input);
    assert.equal(started.status, 201);
    assert.equal(Object.hasOwn(started.data.task.options, "expectedBook"), false, "the writer expectation is private task state");
    const taskPath = `${tasksPath}/${started.data.task.id}`;
    if (queuedAcrossRestart) assert.equal((await route("GET", taskPath)).data.task.status, "queued");
    else await waitFor(() => controlled.runner()?.ready);
    if (absentAtAdmission) original = await importOriginal();

    const removal = await route("DELETE", `/api/novels/${original.book.id}?sourceRealm=${encodeURIComponent(original.sourceRealm)}`);
    assert.equal(removal.status, 200);
    assert.equal(runtime.store.bookMeta(original.book.id), null);
    if (queuedAcrossRestart) {
      const duplicate = await route("POST", tasksPath, input);
      assert.equal(duplicate.data.alreadyActive, true);
      assert.equal(duplicate.data.task.id, started.data.task.id);
      const previousRunners = runnerCount();
      await runtime.stop();
      await runtime.start();
      await waitFor(() => runnerCount() === previousRunners + 1 && controlled.runner()?.ready);
    }
    const oldGate = controlled.runner().gate;
    fs.writeFileSync(oldGate, "go");
    let completed;
    await waitForAsync(async () => {
      completed = (await route("GET", taskPath)).data.task;
      return ["succeeded", "failed"].includes(completed.status);
    });
    assert.deepEqual([completed.status, runtime.store.bookMeta(original.book.id)?.book.title ?? null], ["failed", null],
      "collection admitted before deletion cannot restore the book when it completes");
    assert.match(completed.error, /采集期间书库或书籍已变化/);
    assert.deepEqual(completed.result, {}, "the refused import has a known non-commit outcome");

    fs.unlinkSync(oldGate);
    const previousRunners = runnerCount();
    const retry = queuedAcrossRestart ? await route("POST", tasksPath, input) : await route("POST", taskPath + "/run");
    assert.equal(retry.status, queuedAcrossRestart ? 201 : 200, "explicit retry after deletion creates a new valid admission");
    assert.equal(retry.data.task.id, started.data.task.id);
    await waitFor(() => runnerCount() === previousRunners + 1 && controlled.runner()?.ready);
    fs.writeFileSync(controlled.runner().gate, "go");
    await waitForAsync(async () => (await route("GET", taskPath)).data.task.status === "succeeded");
    assert.equal(runtime.store.bookMeta(original.book.id).book.title, "Synthetic collected book");
  } finally { await runtime.stop(); controlled.assertClosed(); }
}

async function verifyCollectedReimportHandoff() {
  const entered = deferred(), release = deferred();
  const { controlled, runtime, route } = collectionRuntimeFixture("reimport-admission", (options) => {
    const worker = createNovelCollectionWorkerClient(options);
    return { ...worker, async createTask(body, ...options) {
      if (body.name?.startsWith("重新采集：")) {
        entered.resolve();
        await release.promise;
      }
      return worker.createTask(body, ...options);
    } };
  });
  const sourceUrl = "https://fixture.invalid/collected-reimport";
  const tasksPath = "/api/novels/collection/tasks";
  let pending;
  try {
    await runtime.start();
    const adapter = (await route("POST", "/api/novels/collection/adapters", adapterBody)).data.adapter;
    const original = await runtime.store.importCollectedBook({
      sourceUrl, title: "Original title", chapters: [{ title: "Chapter", content: "Original text." }]
    });
    const bookPath = `/api/novels/${original.book.id}`;
    const identity = new URLSearchParams({ sourceRealm: original.sourceRealm, catalogRevision: original.catalogRevision });
    pending = route("POST", `${bookPath}/reimport?${identity}`, {});
    await entered.promise;
    assert.equal((await route("DELETE", `${bookPath}?${identity}`)).status, 200);
    release.resolve();
    const stale = await pending;
    assert.equal(stale.status, 409, "an explicit book reimport cannot adopt a deletion during the queue handoff");
    assert.equal(stale.data.code, "NOVEL_REIMPORT_BOOK_CHANGED");
    assert.equal((await route("GET", tasksPath)).data.tasks.length, 0, "rejected handoff never creates a collector job");
    assert.equal(runtime.store.bookMeta(original.book.id), null);

    const fresh = await route("POST", tasksPath, { url: sourceUrl, adapterId: adapter.id, mode: "collect" });
    assert.equal(fresh.status, 201, "an explicit new URL collection after deletion remains possible");
    await waitFor(() => controlled.runner()?.ready);
    fs.writeFileSync(controlled.runner().gate, "go");
    await waitForAsync(async () => (await route("GET", `${tasksPath}/${fresh.data.task.id}`)).data.task.status === "succeeded");
    const restored = runtime.store.bookMeta(original.book.id);
    assert.equal(restored.book.title, "Synthetic collected book");

    fs.unlinkSync(controlled.runner().gate);
    const currentIdentity = new URLSearchParams({ sourceRealm: restored.sourceRealm, catalogRevision: restored.catalogRevision });
    const retained = await route("POST", `${bookPath}/reimport?${currentIdentity}`, {});
    assert.equal(retained.status, 202, "a matching explicit reimport still queues a task");
    assert.equal(retained.data.task.id, fresh.data.task.id);
    await waitFor(() => controlled.records.filter(record => !record.probe).length === 2 && controlled.runner()?.ready);
    fs.writeFileSync(controlled.runner().gate, "go");
    await waitForAsync(async () => (await route("GET", `${tasksPath}/${fresh.data.task.id}`)).data.task.status === "succeeded");
    assert.notEqual(runtime.store.bookMeta(original.book.id).catalogRevision, restored.catalogRevision);
  } finally {
    release.resolve();
    await pending;
    await runtime.stop();
    controlled.assertClosed();
  }
}

async function verifyUnknownOutcome() {
  const options = clientOptions("unknown");
  let workers = 0;
  const client = createNovelCollectionWorkerClient({ ...options,
    workerFactory: (_url, opts) => { workers += 1; return new Worker(new URL("./fixtures/novel-collection-worker-fault.mjs", import.meta.url), { ...opts, workerData: { ...opts.workerData, fixtureFault: "commit-no-reply" } }); } });
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    await assert.rejects(client.createTask({ url: "https://fixture.invalid/unknown", adapterId: adapter.id, mode: "test" }), (error) => error.code === "NOVEL_COLLECTION_OUTCOME_UNKNOWN" && error.outcome === "unknown" && Boolean(error.operationId));
    await assert.rejects(client.createTask({ url: "https://fixture.invalid/unknown", adapterId: adapter.id }), { code: "NOVEL_COLLECTION_STOPPED" });
    assert.equal(workers, 1, "a dispatched mutation must not be automatically replayed on a replacement Worker");
    await client.stop();
    const persisted = createNovelCollectionStore({ dbPath: options.dbPath });
    assert.equal(persisted.listTasks().length, 1, "the committed task exists once despite the missing reply"); persisted.close();
  } finally { await client.stop(); }
}

async function verifyUnconfirmedClose() {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  let killed = 0, terminated = 0, generation;
  child.kill = () => { killed += 1; return true; };
  const worker = new EventEmitter();
  worker.postMessage = (message) => {
    if (message.type === "request") queueMicrotask(() => {
      if (message.method === "start") worker.emit("message", { type: "child-spawn", generation, id: 1, command: "fixture", args: [], options: {} });
      worker.emit("message", { type: "result", generation, id: message.id, ok: true });
    });
    if (message.type === "begin-stop") queueMicrotask(() => worker.emit("message", { type: "stopped", generation }));
  };
  worker.terminate = async () => { terminated += 1; worker.emit("exit", 0); };
  const client = createNovelCollectionWorkerClient(clientOptions("unconfirmed", { stopTimeoutMs: 30, spawnProcess: () => child,
    workerFactory: (_url, options) => { generation = options.workerData.generation; queueMicrotask(() => worker.emit("message", { type: "ready", generation })); return worker; } }));
  try {
    await client.start();
    await assert.rejects(client.stop(), { code: "NOVEL_COLLECTION_WORKER_UNAVAILABLE" });
    assert.equal(killed, 1); assert.equal(terminated, 0, "Worker termination cannot substitute for owned child close");
    assert.equal(client.diagnostics().children, 1);
    await assert.rejects(client.start(), { code: "NOVEL_COLLECTION_WORKER_UNAVAILABLE" });
    await assert.rejects(client.createTask({}), { code: "NOVEL_COLLECTION_STOPPED" });
  } finally { child.stdout.end(); child.stderr.end(); child.emit("close", null, "SIGKILL"); worker.emit("exit", 0); }
}
async function verifyShutdownRaces() {
  let generation, imports = 0, terminating = false, rejectedImport;
  const terminate = deferred();
  const worker = new EventEmitter();
  worker.postMessage = (message) => {
    if (message.type === "request") queueMicrotask(() => worker.emit("message", { type: "result", generation, id: message.id, ok: true }));
    if (message.type === "import-result" && message.id === 12) rejectedImport = message;
  };
  worker.terminate = () => { terminating = true; return terminate.promise; };
  const client = createNovelCollectionWorkerClient(clientOptions("late-import", {
    maxImportBytes: 32,
    importCollectedBook() { imports += 1; return Promise.resolve({ book: { id: "never" } }); },
    workerFactory: (_url, options) => { generation = options.workerData.generation; queueMicrotask(() => worker.emit("message", { type: "ready", generation })); return worker; }
  }));
  try {
    await client.start();
    worker.emit("message", { type: "import", generation: "prior-generation", id: 10, book: {} });
    worker.emit("message", { type: "child-spawn", generation: "prior-generation", id: 10, command: "must-not-spawn", args: [], options: {} });
    assert.equal(imports, 0); assert.equal(client.diagnostics().children, 0);
    worker.emit("message", { type: "import", generation, id: 12, book: { title: "x".repeat(64) } });
    assert.equal(rejectedImport.code, "NOVEL_COLLECTION_QUEUE_FULL"); assert.equal(imports, 0);
    worker.emit("message", { type: "worker-error", generation, error: "fixture failure", statusCode: 503 });
    await waitFor(() => terminating);
    worker.emit("message", { type: "import", generation, id: 11, book: {} });
    await delay(10); assert.equal(imports, 0, "late import after failure must never dispatch a new business write");
    let stopped = false;
    const stopping = client.stop().then(() => { stopped = true; });
    await delay(10); assert.equal(stopped, false);
    worker.emit("exit", 1); terminate.resolve(1); await stopping;
    assert.equal(imports, 0);
  } finally { worker.emit("exit", 1); terminate.resolve(1); await client.stop(); }

  let current, holdStop = true;
  const stopReady = deferred();
  const restart = createNovelCollectionWorkerClient(clientOptions("start-fence", {
    workerFactory: (_url, options) => {
      const ownedGeneration = options.workerData.generation;
      const fake = new EventEmitter(); current = fake;
      fake.postMessage = (message) => {
        if (message.type === "request") queueMicrotask(() => fake.emit("message", { type: "result", generation: ownedGeneration, id: message.id, ok: true }));
        if (message.type === "begin-stop") {
          const complete = () => fake.emit("message", { type: "stopped", generation: ownedGeneration });
          if (holdStop) void stopReady.promise.then(complete); else queueMicrotask(complete);
        }
        if (message.type === "close") queueMicrotask(() => fake.emit("exit", 0));
      };
      fake.terminate = async () => { fake.emit("exit", 0); return 0; };
      queueMicrotask(() => fake.emit("message", { type: "ready", generation: ownedGeneration }));
      return fake;
    }
  }));
  try {
    await restart.start();
    const stopping = restart.stop();
    const staleStart = assert.rejects(restart.start(), { code: "NOVEL_COLLECTION_STOPPED" });
    restart.beginStop(); stopReady.resolve(); await stopping; await staleStart;
    await assert.rejects(restart.snapshot(), { code: "NOVEL_COLLECTION_STOPPED" });
    holdStop = false; await restart.start(); await restart.stop();
  } finally { holdStop = false; stopReady.resolve(); current?.emit("exit", 0); await restart.stop(); }

  const unconfirmed = new EventEmitter(); let failedGeneration;
  unconfirmed.postMessage = (message) => {
    if (message.type === "request") queueMicrotask(() => unconfirmed.emit("message", { type: "result", generation: failedGeneration, id: message.id, ok: true }));
  };
  unconfirmed.terminate = () => Promise.reject(new Error("fixture terminate unavailable"));
  const failed = createNovelCollectionWorkerClient(clientOptions("terminate-fence", {
    workerFactory: (_url, options) => { failedGeneration = options.workerData.generation; queueMicrotask(() => unconfirmed.emit("message", { type: "ready", generation: failedGeneration })); return unconfirmed; }
  }));
  try {
    await failed.start();
    unconfirmed.emit("error", new Error("fixture Worker failure"));
    await assert.rejects(failed.stop());
    assert.equal(failed.diagnostics().exited, false);
    await assert.rejects(failed.start());
    await assert.rejects(failed.snapshot(), { code: "NOVEL_COLLECTION_STOPPED" });
  } finally { unconfirmed.emit("exit", 1); }
}
async function verifyRuntimeStartFence() {
  const root = path.join(temporary, "runtime-fence"); fs.mkdirSync(root);
  const workers = []; let automaticReady = false, collectionStarts = 0;
  const runtime = createNovelsRuntime({ dbPath: path.join(root, "novels.sqlite"), projectRoot: process.cwd(),
    readJsonBody: async () => ({}), sendJson() {}, notFound() {},
    collectionServiceFactory: () => ({ start: async () => { collectionStarts += 1; }, beginStop() {}, stop: async () => {} }),
    writeWorkerOptions: { workerFactory: () => {
      const worker = new EventEmitter(); workers.push(worker);
      worker.postMessage = () => {};
      worker.terminate = async () => { worker.emit("exit", 0); return 0; };
      if (automaticReady) queueMicrotask(() => worker.emit("message", { type: "ready", sourceRealm: "fixture" }));
      return worker;
    } }
  });
  try {
    const stale = assert.rejects(runtime.start(), (error) => error.statusCode === 503);
    await waitFor(() => workers.length === 1);
    await runtime.beginStop();
    workers[0].emit("message", { type: "ready", sourceRealm: "fixture" });
    await stale; assert.equal(collectionStarts, 0, "a stale runtime start must not reopen collection after beginStop");
    await runtime.stop();
    automaticReady = true;
    await runtime.start(); assert.equal(collectionStarts, 1);
  } finally { await runtime.stop(); }
}
async function verifyProbeOutputBound() {
  const records = [];
  const client = createNovelCollectionWorkerClient(clientOptions("probe-bound", {
    spawnProcess(_command, args, options) {
      assert.equal(args.includes("-c"), true);
      const child = spawn(process.execPath, ["-e", "for(let i=0;i<48;i++){process.stdout.write(Buffer.alloc(64*1024-1,120));process.stdout.write(String.fromCharCode(10));} setInterval(()=>{},1000);"], options);
      const record = { closed: false }; records.push(record);
      child.once("close", () => { record.closed = true; });
      return child;
    }
  }));
  try {
    await client.start();
    const runtime = await client.runtimeStatus();
    assert.equal(runtime.ready, false); assert.match(runtime.error, /探测输出过大/);
    assert.equal(records.every((item) => item.closed), true, "probe failure waits for the actual pipe/process close");
  } finally { await client.stop(); }
}
async function verifyImportUnknownReload() {
  const controlled = controlledChildren({ autoRelease: true });
  let imports = 0;
  let operationId;
  const options = clientOptions("import-unknown", { spawnProcess: controlled.spawnProcess,
    importCollectedBook: async (_book, operation) => {
      imports += 1;
      operationId = operation.operationId;
      assert.match(operationId, /^[0-9a-f-]{36}$/);
      throw Object.assign(new Error("synthetic import outcome unknown"), { code: "NOVEL_WRITE_OUTCOME_UNKNOWN", statusCode: 503, outcome: "unknown", operationId });
    }
  });
  let client = createNovelCollectionWorkerClient(options);
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const body = { url: "https://fixture.invalid/import-unknown", adapterId: adapter.id, mode: "collect" };
    const task = (await client.createTask(body)).task;
    await client.start();
    await waitForAsync(async () => (await client.taskDetail(task.id)).status === "failed");
    assert.equal((await client.taskDetail(task.id)).result.operationId, operationId);
    await client.stop(); controlled.assertClosed();
    client = createNovelCollectionWorkerClient(options);
    await client.start();
    const restored = await client.taskDetail(task.id);
    assert.deepEqual(restored.result, { outcome: "unknown", operationId, code: "NOVEL_WRITE_OUTCOME_UNKNOWN" });
    for (const [pathname, requestBody] of [
      [`/api/novels/collection/tasks/${task.id}/run`, body],
      ["/api/novels/collection/tasks", body],
      ["/api/novels/collection/tasks", { ...body, url: `${body.url};?` }]
    ]) {
      const res = {};
      await routeNovelApi({ method: "POST" }, res, new URL(`http://fixture${pathname}`), {
        collectionService: client, readJsonBody: async () => requestBody,
        notFound: () => assert.fail("unknown result must be an explicit conflict"),
        sendJson: (target, status, data) => { target.status = status; target.data = data; }
      });
      assert.equal(res.status, 409); assert.equal(res.data.outcome, "unknown"); assert.equal(res.data.operationId, operationId);
    }
    assert.equal(imports, 1, "reload, run and task reuse must not replay an unknown import");
    assert.equal((await client.listTasks()).tasks.length, 1);
    await client.stop();
    const history = createNovelCollectionStore({ dbPath: options.dbPath });
    const newer = history.createTask({ ...body, url: `${body.url};?` });
    history.failTask(newer.id, "ordinary later failure");
    for (let i = 0; i < 205; i += 1) {
      const ordinary = history.createTask({ ...body, url: `https://fixture.invalid/history-${i}` });
      history.failTask(ordinary.id, "ordinary history");
    }
    assert.equal(history.getTask(task.id).result.operationId, operationId, "automatic history pruning must retain unknown intents");
    assert.equal(history.findReusableTask({ ...body, url: newer.startUrl }).id, task.id,
      "a newer exact match must not hide the unknown replay guard in equivalent history");
    assert.equal(history.listTasks().some((item) => item.id === task.id), true, "protected unknown tasks remain visible for existing management actions");
    history.close();
  } finally { await client.stop(); controlled.assertClosed(); }
}
async function verifyResultBudget() {
  const worker = new EventEmitter(); let generation, imports = 0, reply;
  worker.postMessage = (message) => {
    if (message.type === "request") queueMicrotask(() => worker.emit("message", { type: "result", generation, id: message.id, ok: true }));
    if (message.type === "import-result") reply = message;
    if (message.type === "begin-stop") queueMicrotask(() => worker.emit("message", { type: "stopped", generation }));
    if (message.type === "close") queueMicrotask(() => worker.emit("exit", 0));
  };
  worker.terminate = async () => { worker.emit("exit", 0); return 0; };
  const contentBytes = 96 * 1024 * 1024 - 1024;
  const client = createNovelCollectionWorkerClient(clientOptions("result-budget", {
    importCollectedBook: async (book) => { imports += 1; assert.equal(book.chapters[0].content.length, contentBytes); return { book: { id: "budget-book" } }; },
    workerFactory: (_url, options) => { generation = options.workerData.generation; queueMicrotask(() => worker.emit("message", { type: "ready", generation })); return worker; }
  }));
  try {
    await client.start();
    // Repeated ASCII uses a synthetic rope string. No huge file/real DB is read.
    worker.emit("message", { type: "import", generation, id: 1, book: { title: "budget", chapters: [{ content: "x".repeat(contentBytes) }] } });
    await waitFor(() => reply);
    assert.equal(reply.ok, true); assert.equal(imports, 1, "the 96 MiB UTF-8 result contract fits the default conservative byte budget");
  } finally { await client.stop(); }
}
async function verifyDurableImportIntent() {
  for (const fault of ["exit-on-import", "complete-fails", "known-rollback"]) {
    const controlled = controlledChildren({ autoRelease: true });
    let imports = 0, taskId, operationId;
    const options = clientOptions(`intent-${fault}`, { spawnProcess: controlled.spawnProcess,
      importCollectedBook: async (_book, operation) => {
        imports += 1; operationId = operation.operationId;
        const persisted = createNovelCollectionStore({ dbPath: options.dbPath });
        const intent = persisted.getTask(taskId).result; persisted.close();
        assert.equal(intent.outcome, "unknown"); assert.equal(intent.operationId, operationId, "intent must commit before business import dispatch");
        if (fault === "known-rollback") throw Object.assign(new Error("synthetic confirmed rollback"), { outcome: "not_committed", rollbackConfirmed: true });
        return { book: { id: "intent-book", title: "Synthetic collected book" } };
      }
    });
    let client = createNovelCollectionWorkerClient({ ...options,
      ...(fault === "exit-on-import" ? { workerFactory: (_url, opts) => new Worker(new URL("./fixtures/novel-collection-worker-fault.mjs", import.meta.url), { ...opts, workerData: { ...opts.workerData, fixtureFault: fault } }) } : {}) });
    try {
      const adapter = (await client.createAdapter(adapterBody)).adapter;
      const body = { url: `https://fixture.invalid/intent-${fault}`, adapterId: adapter.id, mode: "collect" };
      taskId = (await client.createTask(body)).task.id;
      if (fault === "complete-fails") {
        const db = new DatabaseSync(options.dbPath);
        db.exec("CREATE TRIGGER fixture_block_complete BEFORE UPDATE OF status ON novel_collection_tasks WHEN NEW.status='succeeded' BEGIN SELECT RAISE(FAIL,'synthetic completion failed'); END");
        db.close();
      }
      await client.start().catch((error) => assert.equal(error.code, "NOVEL_COLLECTION_WORKER_UNAVAILABLE"));
      await waitFor(() => imports === 1);
      if (fault === "exit-on-import") await waitFor(() => client.diagnostics().exited);
      else await waitForAsync(async () => (await client.taskDetail(taskId)).status === "failed");
      await client.stop(); controlled.assertClosed();
      client = createNovelCollectionWorkerClient(options);
      await client.start();
      const restored = await client.taskDetail(taskId);
      assert.equal(restored.status, "failed");
      if (fault === "known-rollback") assert.deepEqual(restored.result, {}, "only a definite not-committed result clears the intent");
      else {
        assert.equal(restored.result.outcome, "unknown"); assert.equal(restored.result.operationId, operationId);
        if (fault === "exit-on-import") assert.match(restored.error, /导入结果无法确认.*先核对书库/u,
          "restart must describe uncertain import recovery rather than tell users to rerun the task");
        for (const action of [() => client.runTask(taskId), () => client.createTask(body)]) {
          await assert.rejects(action(), (error) => error.statusCode === 409 && error.outcome === "unknown" && error.operationId === operationId);
        }
        assert.equal(imports, 1, "Worker exit or failed completion must not replay a dispatched import after reload");
      }
    } finally { await client.stop(); controlled.assertClosed(); }
  }
}
async function verifyCollectorOutputBound() {
  const probes = controlledChildren();
  const runners = [];
  const client = createNovelCollectionWorkerClient(clientOptions("output-bound", {
    spawnProcess(command, args, options) {
      if (args.includes("-c")) return probes.spawnProcess(command, args, options);
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      const record = { child, killed: false, closed: false }; runners.push(record);
      child.kill = () => { record.killed = true; return true; };
      child.once("close", () => { record.closed = true; });
      void (async () => {
        for (let i = 0; i < 17; i += 1) {
          if (!child.stdout.write(Buffer.alloc(64 * 1024, 120))) await once(child.stdout, "drain");
        }
      })();
      return child;
    }
  }));
  const server = http.createServer((_req, res) => res.end("healthy")); await listen(server);
  let stopping;
  try {
    const adapter = (await client.createAdapter(adapterBody)).adapter;
    const first = (await client.createTask({ url: "https://fixture.invalid/long-first", adapterId: adapter.id, mode: "test" })).task;
    await client.createTask({ url: "https://fixture.invalid/long-second", adapterId: adapter.id, mode: "test" });
    await client.start(); await waitFor(() => runners[0]?.killed);
    assert.equal(await (await fetch(`http://127.0.0.1:${server.address().port}/health`)).text(), "healthy");
    await delay(30);
    assert.equal(runners.length, 1, "output overflow must not release the kernel slot before actual child close");
    assert.equal(client.diagnostics().children, 1);
    let stopped = false;
    stopping = client.stop().then(() => { stopped = true; });
    await delay(20); assert.equal(stopped, false);
    runners[0].child.stdout.end(); runners[0].child.stderr.end(); runners[0].child.emit("close", null, "SIGKILL");
    await stopping; assert.equal(runners.length, 1); assert.equal(runners[0].closed, true); probes.assertClosed();
    const persisted = createNovelCollectionStore({ dbPath: path.join(temporary, "output-bound", "collection.sqlite") });
    const failed = persisted.getTask(first.id); persisted.close();
    assert.equal(failed.status, "failed"); assert.match(failed.error, /单行输出超过 1 MiB/);
  } finally {
    for (const record of runners) if (!record.closed) { record.child.stdout.end(); record.child.stderr.end(); record.child.emit("close", null, "SIGKILL"); }
    await stopping; await client.stop(); await closeServer(server);
  }
}
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function waitFor(predicate) { for (let n = 0; !predicate(); n += 1) { assert.ok(n < 300, "controlled fixture phase timed out"); await delay(10); } }
async function waitForAsync(predicate) { for (let n = 0; !await predicate(); n += 1) { assert.ok(n < 300, "controlled async fixture phase timed out"); await delay(10); } }
async function listen(server) { await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); }); }
async function closeServer(server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
function removeOwnedTree(directory) {
  const root = fs.realpathSync(directory);
  assert.equal(path.dirname(root).toLowerCase(), fs.realpathSync(os.tmpdir()).toLowerCase());
  assert.ok(path.basename(root).startsWith("fanhao-collection-worker-"));
  if (process.platform === "win32") {
    const script = "$taskRoot=(Resolve-Path -LiteralPath $env:FANHAO_COLLECTION_FIXTURE_ROOT).Path; $taskTemp=(Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd([IO.Path]::DirectorySeparatorChar); if(([IO.Path]::GetDirectoryName($taskRoot) -ne $taskTemp) -or -not ([IO.Path]::GetFileName($taskRoot).StartsWith('fanhao-collection-worker-'))){throw 'fixture cleanup target rejected'}; Remove-Item -LiteralPath $taskRoot -Recurse -Force -ErrorAction Stop";
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, encoding: "utf8", env: { ...process.env, FANHAO_COLLECTION_FIXTURE_ROOT: root }
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  } else fs.rmSync(root, { recursive: true });
}
