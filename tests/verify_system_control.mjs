import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { EventEmitter, once } from "node:events";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import { createComputerControlRuntime } from "../src/modules/system/server/computer-control/runtime.js";
import { createRemoteSleepService } from "../src/modules/system/server/computer-control/remote-sleep.js";
import { commandForAction, createComputerControlService, launchComputerControlCommand } from "../src/modules/system/server/computer-control/service.js";
import { createStaticFileServer } from "../src/platform/server/static-files.js";
import { createAuthServices } from "../src/platform/server/auth.js";
import { createAccountStore } from "../src/platform/server/accounts/store.js";
import { routeAdminApi } from "../src/modules/system/server/admin/routes.js";
import { createAdminScriptService } from "../src/modules/system/server/admin-script-service.js";
import { createAdminTaskService } from "../src/modules/system/server/admin-task-service.js";
import { createAdminTaskOrchestrationService } from "../src/modules/system/server/admin-task-orchestration-service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const launched = [];
const scheduled = [];
const service = createComputerControlService({
  platform: "win32",
  launch(file, args) {
    launched.push({ file, args });
    return { once() {} };
  },
  schedule(callback, delayMs) {
    scheduled.push({ callback, delayMs });
    return { unref() {} };
  },
  now: () => new Date("2026-09-19T01:02:03.000Z")
});

assert.deepEqual(commandForAction("shutdown", "win32"), {
  file: "shutdown.exe",
  args: ["/s", "/t", "60"]
});
assert.equal(commandForAction("cancel", "darwin"), null, "macOS must not advertise an unsupported cancel action");
assert.deepEqual(service.status().actions.map((action) => action.id), ["lock", "mute", "sleep", "restart", "shutdown", "cancel"]);

const result = service.dispatch("shutdown");
assert.equal(result.ok, true);
assert.equal(result.queuedAt, "2026-09-19T01:02:03.000Z");
assert.equal(launched.length, 0, "control commands must be deferred until after the HTTP response can be written");
assert.equal(scheduled[0].delayMs, 250);
scheduled[0].callback();
assert.deepEqual(launched, [{ file: "shutdown.exe", args: ["/s", "/t", "60"] }]);

const sleepCommand = commandForAction("sleep", "win32");
assert.deepEqual(sleepCommand, { file: "shutdown.exe", args: ["/h"] },
  "sleep must request hibernation through the built-in command, without force-close, timeout, shutdown or logoff flags");

service.dispatch("sleep");
assert.equal(launched.length, 1, "sleep must also wait until after the HTTP response");
scheduled[1].callback();
assert.deepEqual(launched[1], sleepCommand);
assert.equal(service.status().lastDispatch.action, "sleep");

for (const outcome of ["success", "exit-error", "signal", "spawn-error", "throw"]) {
  const child = new EventEmitter();
  const warnings = [];
  let run, launches = 0;
  const fixtureService = createComputerControlService({
    platform: "win32",
    schedule(callback) { run = callback; },
    launch() {
      launches++;
      if (outcome === "throw") throw Error("synthetic launch failure");
      return child;
    },
    warn(...args) { warnings.push(args); }
  });
  fixtureService.dispatch("sleep");
  const queuedSnapshot = fixtureService.status().lastDispatch;
  assert.equal(queuedSnapshot.status, "queued");
  run();
  if (outcome === "success") child.emit("exit", 0, null);
  if (outcome === "exit-error") child.emit("exit", 5, null);
  if (outcome === "signal") child.emit("exit", null, "SIGTERM");
  if (outcome === "spawn-error") {
    child.emit("error", Error("synthetic permission error"));
    child.emit("exit", 0, null);
  }
  const finalState = fixtureService.status().lastDispatch;
  assert.equal(finalState.status, outcome === "success" ? "completed" : "failed", outcome);
  assert.equal(queuedSnapshot.status, "queued", "status must return a snapshot, not mutable dispatch state");
  assert.equal(warnings.length, outcome === "success" ? 0 : 1, outcome);
  if (outcome !== "success") assert(finalState.error, "failed commands must remain inspectable");
  if (outcome === "exit-error") assert.equal(finalState.exitCode, 5);
  assert.equal(launches, 1, "failure must not retry or fall back to a different power action");
}

{
  const children = [];
  let run;
  const fixtureService = createComputerControlService({ platform: "win32", warn() {},
    schedule(callback) { run = callback; },
    launch() { const child = new EventEmitter(); children.push(child); return child; }
  });
  fixtureService.dispatch("sleep"); run();
  fixtureService.dispatch("lock"); run();
  children[0].emit("exit", 5, null);
  assert.equal(fixtureService.status().lastDispatch.action, "lock");
  assert.equal(fixtureService.status().lastDispatch.status, "dispatched", "a late failure must not replace the latest action");
}

// Exercise the production launcher with harmless real console processes.
// A detached PowerShell can exit zero without executing even a file write.
const launchFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-control-launch-"));
const markerPath = path.join(launchFixtureDir, "executed.txt");
try {
  const probe = process.platform === "win32"
    ? { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command",
      `Set-Content -LiteralPath '${markerPath.replaceAll("'", "''")}' -Value 'control-launch-executed'`] }
    : { file: process.execPath, args: ["-e", `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'control-launch-executed')`] };
  await waitForCommand(probe.file, probe.args);
  assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "control-launch-executed", "successful exit must actually execute the command body");
  // shutdown's help-only mode can return 1 even though it starts successfully.
  if (process.platform === "win32") await waitForCommand(sleepCommand.file, ["/?"], [0, 1]);
} finally {
  if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
  fs.rmdirSync(launchFixtureDir);
}

async function waitForCommand(file, args, acceptedCodes = [0]) {
  await new Promise((resolve, reject) => {
    const child = launchComputerControlCommand(file, args);
    const timeout = setTimeout(() => { child.kill(); reject(Error("control launch fixture timed out")); }, 15000);
    child.once("error", error => { clearTimeout(timeout); reject(error); });
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      if (acceptedCodes.includes(code)) resolve();
      else reject(Error(`${file} control launch fixture failed: ${code ?? signal}`));
    });
  });
}

assert.throws(() => service.dispatch("format-disk"), (error) => error.statusCode === 400);

let response = null;
let bodyReads = 0;
let allowed = false;
const runtime = createComputerControlRuntime({
  service,
  readJsonBody: async () => { bodyReads += 1; return { action: "lock" }; },
  requireLocalAdmin(_req, _res) {
    if (allowed) return true;
    response = { status: 403, payload: { error: "forbidden" } };
    return false;
  },
  sendJson(_res, status, payload) { response = { status, payload }; }
});

assert.equal(await runtime.routeApi({ method: "POST" }, {}, new URL("http://fixture/api/system/control")), true);
assert.equal(bodyReads, 0, "denied control requests must be rejected before reading the body");
assert.deepEqual(response, { status: 403, payload: { error: "forbidden" } });

allowed = true;
response = null;
assert.equal(await runtime.routeApi({ method: "GET" }, {}, new URL("http://fixture/api/system/control")), true);
assert.equal(response.status, 200);
assert.equal(response.payload.platform, "win32");

response = null;
assert.equal(await runtime.routeApi({ method: "POST" }, {}, new URL("http://fixture/api/system/control")), true);
assert.equal(bodyReads, 1);
assert.equal(response.status, 202);
assert.equal(response.payload.action, "lock");

const settingsActions = runtime.settings.schema.sections[0].actions;
assert.equal(settingsActions.length, 6);
assert.match(settingsActions.find((action) => action.id === "shutdown").confirm, /60 秒后关闭/);
const settingsResult = runtime.settings.action("cancel");
assert.equal(settingsResult.action, "cancel");

// Only a configured Windows host can receive the fixed sleep command. No
// system-control fixture may start a real SSH connection or power action.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-remote-sleep-"));
  const targetsPath = path.join(dir, "computer-control.json");
  const target = { computerName: "fixture-pc", address: "192.168.1.22", label: "工作电脑", sshHost: "fixture-lan" };
  const targetId = "FIXTURE-PC";
  const warnings = [], calls = [];
  let result;
  const options = { targetsPath, warn: message => warnings.push(message),
    run(...args) { calls.push(args); return result?.(); } };
  const configure = (...remoteSleepTargets) => {
    fs.writeFileSync(targetsPath, JSON.stringify({ remoteSleepTargets }));
    return createRemoteSleepService(options);
  };
  try {
    assert.deepEqual(createRemoteSleepService(options).list(), []);
    assert.equal(warnings.length, 0);
    for (const invalid of [
      { sshHost: "-oProxyCommand=foo" }, { computerName: "name' foo" }, { computerName: "local" },
      { address: "example.org" }, { address: "127.0.0.1" }, { address: "203.0.113.1" }, { address: "192.168.1.500" }
    ]) assert.deepEqual(configure({ ...target, ...invalid }).list(), []);
    assert.deepEqual(configure(target, { ...target, address: "10.0.0.2" }).list(), []);
    assert.deepEqual(configure(target, { ...target, computerName: "different" }).list(), []);
    fs.writeFileSync(targetsPath, "{");
    assert.deepEqual(createRemoteSleepService(options).list(), []);
    assert(warnings.length > 0);
    const remoteSleep = configure(target);
    const descriptors = [{ id: targetId, label: target.label, address: target.address }];
    assert.deepEqual(remoteSleep.list(), descriptors);
    remoteSleep.list()[0].address = "10.0.0.9";
    const api = createComputerControlRuntime({
      service, requireLocalAdmin: () => true, isDirectHostRequest: () => true, remoteSleep,
      readJsonBody: async req => req.body, sendJson: (_, status, payload) => { response = { status, payload }; }
    });
    async function dispatch(body, suffix = "/remote-sleep") {
      response = null;
      assert.equal(await api.routeApi({ method: "POST", body }, {}, new URL("http://fixture/api/system/control" + suffix)), true);
      return response;
    }
    const queued = scheduled.length;
    for (const body of [null, {}, { action: "sleep" }, { targetId: [targetId] }, { targetId, action: "shutdown" },
      { targetId, address: "192.168.1.21" }, { targetId, args: ["/r"] }]) {
      assert.equal((await dispatch(body)).status, 400);
    }
    for (const id of ["local", "other", target.address, "-o", ""]) assert.equal((await dispatch({ targetId: id })).status, 404);
    assert.equal((await dispatch({ targetId, action: "sleep" }, "")).status, 400);
    assert.equal(calls.length, 0);
    let release;
    result = () => new Promise(resolve => { release = resolve; });
    const pending = dispatch({ targetId });
    await Promise.resolve();
    assert.equal((await dispatch({ targetId })).status, 409);
    release();
    const accepted = await pending;
    assert.equal(accepted.status, 200);
    assert.equal(accepted.payload.targetId, targetId);
    assert.equal(accepted.payload.action, "sleep");
    assert(Number.isFinite(Date.parse(accepted.payload.sentAt)));
    assert.equal(calls.length, 1);
    const [file, args, launchOptions] = calls[0];
    assert.equal(file, "ssh");
    assert.equal(launchOptions.windowsHide, true);
    assert(launchOptions.timeout > 0 && launchOptions.timeout < 15000);
    for (const flag of ["BatchMode=yes", "StrictHostKeyChecking=yes", "ConnectionAttempts=1",
      "ClearAllForwardings=yes", "ForwardAgent=no", "HostName=" + target.address]) assert(args.includes(flag), flag);
    assert.equal(args.at(-2), target.sshHost);
    assert.match(args.at(-1), /MachineName -ne 'FIXTURE-PC'.*exit 42.*\\shutdown\.exe'\) \/h"$/);
    for (const [code, status] of [[42, 409], [255, 502], ["ETIMEDOUT", 502], ["ENOENT", 502]]) {
      result = () => { throw Object.assign(new Error("secret diagnostic"), { code }); };
      const failed = await dispatch({ targetId });
      assert.equal(failed.status, status);
      assert.doesNotMatch(JSON.stringify(failed), /secret diagnostic|fixture-lan/);
    }
    assert.equal(scheduled.length, queued, "no remote request, failure or timeout can fall back to local sleep");
    assert.equal(calls.length, 5, "no automatic retries on lost receipts");
  } finally {
    if (fs.existsSync(targetsPath)) fs.unlinkSync(targetsPath);
    fs.rmdirSync(dir);
  }
}

const publicDir = path.join(root, "public");
const staticServer = createStaticFileServer({
  publicDir,
  mimeTypes: { ".html": "text/html" },
  normalizeExt: (value) => path.extname(value).toLowerCase(),
  notFound() {}
});
assert.equal(
  staticServer.publicFilePath("/system-control"),
  path.join(publicDir, "modules", "system", "computer-control", "index.html")
);

const pageSource = fs.readFileSync(path.join(publicDir, "modules", "system", "computer-control", "app.js"), "utf8");
assert(pageSource.includes('method: "POST"'), "the control page must use POST for actions");
assert(pageSource.includes("window.confirm(action.confirm)"), "dangerous actions must require an explicit confirmation");
assert(!pageSource.includes('href="/shutdown"'), "the control page must not restore GET-based mutations");

// Exercise the production admin gate and auth network classification, including
// the settings action route that can dispatch the same OS operation.
const authFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-control-auth-"));
const authSecretPath = path.join(authFixtureDir, "synthetic-secret.json");
const accountsDbPath = path.join(authFixtureDir, "accounts.sqlite");
let securedResponse, securedReads = 0, securedDispatches = 0;
const sendJson = (_res, status, payload) => { securedResponse = { status, payload }; };
const auth = createAuthServices({ remoteWebPassword: "", authSecretPath, accountsDbPath, sendJson, ensureDataDir() {} });
process.once("exit", () => {
  auth.closeAccounts();
  for (const file of [authSecretPath, accountsDbPath, `${accountsDbPath}-wal`, `${accountsDbPath}-shm`]) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  fs.rmdirSync(authFixtureDir);
});
const accountStore = createAccountStore({ dbPath: accountsDbPath });
const password = "FanHao-control-account-fixture";
const { token: admin } = await accountStore.register({ username: "fixture-admin", password }, { setup: true });
const { token: ordinary } = await accountStore.register({ username: "fixture-user", password });
accountStore.close();
const securedDeps = {
  requireLocalAdmin: auth.requireAdministrator, sendJson,
  readJsonBody: async req => { securedReads++; return req.remote ? { targetId: "FIXTURE-PC" } : { action: req.fixtureAction || "sleep" }; }
};
const securedRuntime = createComputerControlRuntime({ ...securedDeps, isDirectHostRequest: auth.isDirectHostRequest,
  remoteSleep: {
    list: () => [{ id: "FIXTURE-PC", label: "测试电脑", address: "192.168.1.22" }],
    sleep: async id => { assert.equal(id, "FIXTURE-PC"); securedDispatches++; return { ok: true }; }
  }, service: {
  actionDescriptors: service.actionDescriptors, status: service.status,
  dispatch: (action) => { assert.equal(action, "sleep"); securedDispatches++; return { ok: true }; }
} });
const androidHeaders = { origin: "http://localhost", "x-fanhao-client": "android" };
const cases = [
  { name: "LAN Android guest", peer: "192.168.1.50", host: "192.168.1.20:29998", allowed: true },
  { name: "LAN IPv6 Android guest", peer: "fd00::2", host: "[fd00::1]:29998", allowed: true },
  { name: "LAN Android guest behind proxy", peer: "192.168.1.50", host: "192.168.1.20:29998", extra: { via: "reverse-proxy" }, allowed: false },
  { name: "LAN Android guest without origin", peer: "192.168.1.50", host: "192.168.1.20:29998", extra: { origin: undefined }, allowed: false, statusAllowed: true },
  { name: "LAN Android guest from unrelated origin", peer: "192.168.1.50", host: "192.168.1.20:29998", extra: { origin: "https://foreign.example" }, allowed: false },
  { name: "LAN Android admin", peer: "192.168.1.50", host: "192.168.1.20:29998", token: admin, allowed: true },
  { name: "LAN admin behind proxy", peer: "192.168.1.50", host: "192.168.1.20:29998", token: admin,
    extra: { via: "reverse-proxy" }, allowed: true, direct: false },
  { name: "loopback guest browser", peer: "::ffff:127.0.0.1", host: "localhost:29998", headers: { origin: "http://localhost:29998" }, allowed: true },
  { name: "loopback admin browser", peer: "::ffff:127.0.0.1", host: "localhost:29998", headers: { origin: "http://localhost:29998" }, token: admin, allowed: true },
  { name: "LAN IPv6 admin", peer: "fd00::2", host: "[fd00::1]:29998", token: admin, allowed: true },
  { name: "public peer", peer: "203.0.113.5", host: "public.example", allowed: false },
  { name: "public Host through NAT loopback", peer: "192.168.1.1", host: "public.example", token: admin, allowed: true, direct: false },
  { name: "public Host through local proxy", peer: "127.0.0.1", host: "public.example", token: admin,
    headers: { origin: "https://public.example", "x-forwarded-for": "203.0.113.5", "x-forwarded-proto": "https" }, allowed: true, direct: false },
  { name: "forwarded header cannot grant administration", peer: "203.0.113.5", host: "192.168.1.20:29998",
    extra: { "x-forwarded-for": "192.168.1.50" }, allowed: false },
  { name: "public admin account", peer: "203.0.113.5", host: "public.example", token: admin, allowed: true, direct: false },
  { name: "LAN ordinary account", peer: "192.168.1.50", host: "192.168.1.20:29998", token: ordinary, allowed: false },
  { name: "cross-origin LAN page", peer: "192.168.1.50", host: "192.168.1.20:29998", token: admin, extra: { origin: "https://foreign.example" }, allowed: false }
];
const controlEntries = ["status", "control", "settings-action", "remote"];
for (const testCase of cases) for (const entry of controlEntries) {
  securedResponse = null; securedReads = 0; securedDispatches = 0;
  const req = { method: entry === "status" ? "GET" : "POST", socket: { remoteAddress: testCase.peer },
    headers: { host: testCase.host, ...(testCase.headers || androidHeaders), ...testCase.extra,
      ...(testCase.token ? { authorization: `Bearer ${testCase.token}` } : {}) } };
  if (entry === "settings-action") {
    await routeAdminApi(req, {}, new URL("http://fixture/api/admin/settings/system/actions/sleep"), { ...securedDeps,
      adminSettingsService: { async runModuleSettingsActionResponse() { securedDispatches++; return { statusCode: 202, payload: { ok: true } }; } } });
  } else {
    req.remote = entry === "remote";
    await securedRuntime.routeApi(req, {}, new URL("http://fixture/api/system/control" + (req.remote ? "/remote-sleep" : "")));
  }
  const direct = testCase.direct !== false;
  const allowed = entry === "status" ? testCase.statusAllowed ?? testCase.allowed : testCase.allowed && (entry !== "remote" || direct);
  assert.equal(securedResponse.status, allowed ? ["status", "remote"].includes(entry) ? 200 : 202 : 403, `${testCase.name}: ${entry}`);
  if (allowed && entry === "status") {
    assert(securedResponse.payload.actions.some(action => action.id === "sleep"));
    assert.equal(securedResponse.payload.remoteSleepTargets?.length, direct ? 1 : undefined, testCase.name);
  }
  const expectedWrites = allowed && entry !== "status" ? 1 : 0;
  assert.equal(securedReads, expectedWrites, `${testCase.name}: reject before reading a command`);
  assert.equal(securedDispatches, expectedWrites, `${testCase.name}: reject before queuing any OS action`);
}
for (const action of ["sleep", "shutdown", "restart", "cancel", "mute", "lock"]) {
  securedDispatches = 0;
  await securedRuntime.routeApi({
    method: "POST",
    socket: { remoteAddress: "192.168.1.50" },
    headers: { host: "192.168.1.20:29998", ...androidHeaders, authorization: `Bearer ${ordinary}` },
    fixtureAction: action
  }, {}, new URL("http://fixture/api/system/control"));
  assert.equal(securedResponse.status, 403, `ordinary account must be denied ${action}`);
  assert.equal(securedDispatches, 0);
}
console.log(`System control verification passed: ${cases.length * controlEntries.length} network/admin gate cases, local and SSH dispatch, failure status and safe real console launch (power actions mocked).`);

const taskFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-admin-tasks-"));
const taskPaths = {
  history: path.join(taskFixtureDir, "tasks.json"),
  restartedHistory: path.join(taskFixtureDir, "restarted-tasks.json"),
  hold: path.join(taskFixtureDir, "hold.mjs"),
  quick: path.join(taskFixtureDir, "quick.mjs")
};
const tasksOptions = { cwd: taskFixtureDir, ensureDataDir() {}, historyLimit: 1, tasksPath: taskPaths.history };
const refreshed = new Set();
const taskService = createAdminTaskService({ ...tasksOptions, onTaskDone(task) {
  if (task.scriptId === "fixture-refresh-failure") throw Error("synthetic index refresh failure");
  refreshed.add(task.id);
} });
const taskChildren = new Map();

function waitForTask(task) {
  if (!task.child) return Promise.resolve();
  const child = task.child;
  if (!taskChildren.has(child)) taskChildren.set(child, new Promise(resolve => child.once("close", resolve)));
  return taskChildren.get(child);
}

const adminScriptService = createAdminScriptService({ definitions: [
  { id: "image-library-rescan", title: "fixture gallery scan", runtime: "node", script: taskPaths.hold },
  { id: "core-local-scan", title: "fixture local scan", runtime: "node", script: taskPaths.hold },
  { id: "fixture-quick", title: "fixture quick", runtime: "node", script: taskPaths.quick },
  { id: "fixture-refresh-failure", title: "fixture refresh failure", runtime: "node", script: taskPaths.quick }
] });
const adminTaskOrchestrationService = createAdminTaskOrchestrationService({ adminScriptService, adminTaskService: taskService });

async function taskApi(method, pathname, body, orchestration = adminTaskOrchestrationService) {
  let response;
  await routeAdminApi({ method }, {}, new URL(pathname, "http://fixture"), {
    adminTaskOrchestrationService: orchestration, requireLocalAdmin: () => true, readJsonBody: async () => body,
    sendJson: (_res, status, payload) => { response = { status, payload }; }
  });
  return response;
}

async function startTask(scriptId) {
  const response = await taskApi("POST", "/api/admin/scripts/run", { scriptId });
  assert.equal(response.status, 202);
  const task = taskService.list().find(item => item.id === response.payload.task.id);
  waitForTask(task);
  return task;
}

async function verifyRestartTaskIdentity() {
  const options = { ...tasksOptions, tasksPath: taskPaths.restartedHistory };
  fs.writeFileSync(options.tasksPath, JSON.stringify([{ id: "task_39", status: "done", label: "Legacy fixture" }]));
  const previous = createAdminTaskService(options);
  assert.equal(previous.list()[0].id, "task_39", "legacy numeric IDs remain readable");
  assert.throws(() => previous.stopTask("task_39"), { statusCode: 400 }, "legacy IDs still resolve to their completed task");
  const start = (service, script) => service.startProcessTask({ type: "fixture", label: "restart fixture",
    command: process.execPath, args: [script] });
  const held = start(previous, taskPaths.hold);
  let quick;
  try {
    quick = start(previous, taskPaths.quick);
    await waitForTask(quick);
    assert.equal(quick.status, "done");
    await new Promise(resolve => setTimeout(resolve, 20));
  } finally {
    await previous.stop();
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(options.tasksPath, "utf8")).tasks.map(task => task.id), [held.id],
    "a long-running task can finish after a newer one and displace it from history");

  const restarted = createAdminTaskService(options);
  const task = start(restarted, taskPaths.hold);
  try {
    const orchestration = createAdminTaskOrchestrationService({ adminTaskService: restarted });
    const stale = await taskApi("POST", "/api/admin/tasks/stop", { taskId: quick.id }, orchestration);
    assert.equal(stale.status, 404, "stale commands for a trimmed task must not stop a new task after restart");
    assert.notEqual(task.id, quick.id);
    assert.equal(task.status, "running");
  } finally {
    await restarted.stop();
  }
}

try {
  fs.writeFileSync(taskPaths.hold, "setTimeout(() => {}, 12000);\n");
  fs.writeFileSync(taskPaths.quick, "console.log('fixture complete');\n");
  await verifyRestartTaskIdentity();
  const gallery = await startTask("image-library-rescan");
  const local = await startTask("core-local-scan");
  const quick = await startTask("fixture-quick");
  await waitForTask(quick);

  const listed = await taskApi("GET", "/api/admin/tasks");
  assert.deepEqual(listed.payload.summary, { total: 3, running: 2, stopping: 0, done: 1, error: 0, stopped: 0 });
  assert.equal(listed.payload.tasks.find(task => task.id === gallery.id)?.canStop, true);
  const persisted = JSON.parse(fs.readFileSync(taskPaths.history, "utf8")).tasks;
  assert.deepEqual(persisted.map(task => task.id), [quick.id, local.id, gallery.id]);
  assert.equal(createAdminTaskService({ ...tasksOptions, historyLimit: 3 }).list().filter(task => task.status === "stopped").length, 2);
  for (const scriptId of ["image-library-rescan", "core-local-scan"]) {
    assert.equal((await taskApi("POST", "/api/admin/scripts/run", { scriptId })).status, 409);
  }
  const requestStop = (task) => taskApi("POST", "/api/admin/tasks/stop", { taskId: task.id });
  assert.equal((await requestStop(gallery)).payload.task.status, "stopping");
  assert.equal((await requestStop(gallery)).payload.task.status, "stopping");
  await waitForTask(gallery);
  assert.equal(gallery.status, "stopped");
  assert.equal(gallery.logs.filter(line => line === "收到停止请求").length, 1);
  assert(taskService.list().includes(gallery), "a long-running task must retain its final receipt");
  assert(!taskService.list().includes(quick), "the finished history is still bounded");
  assert.equal((await requestStop(local)).status, 200);
  await waitForTask(local);
  assert.equal(local.status, "stopped");

  const refreshFailure = await startTask("fixture-refresh-failure");
  await waitForTask(refreshFailure);
  assert.equal(refreshFailure.exitCode, 0);
  assert.equal(refreshFailure.status, "error");
  assert.match(refreshFailure.logs.join("\n"), /任务完成后刷新失败.*synthetic index refresh failure/);
  assert.equal(createAdminTaskService(tasksOptions).list()[0].status, "error");

  let cleanupCalls = 0;
  const outputFailure = taskService.startProcessTask({ type: "fixture", label: "fixture callbacks", command: process.execPath,
    args: [taskPaths.quick], onStdout() { throw Error("synthetic output failure"); },
    onDone() { cleanupCalls++; throw Error("synthetic cleanup failure"); } });
  await waitForTask(outputFailure);
  assert.equal(outputFailure.status, "error");
  assert.equal(cleanupCalls, 1);
  assert.match(outputFailure.logs.join("\n"), /任务输出处理失败.*synthetic output failure/);
  assert.match(outputFailure.logs.join("\n"), /任务收尾失败.*synthetic cleanup failure/);

  const spawnFailure = taskService.startProcessTask({ type: "fixture", label: "fixture spawn failure",
    command: path.join(taskFixtureDir, "missing-command"), args: [], onDone() { cleanupCalls++; } });
  await waitForTask(spawnFailure);
  assert.equal(spawnFailure.status, "error");
  assert.equal(cleanupCalls, 2);
  assert.match(spawnFailure.logs.join("\n"), /ENOENT/);

  const nextQuick = await startTask("fixture-quick");
  await waitForTask(nextQuick);
  assert.equal(nextQuick.status, "done");

  // Delay delivery of close to the service so the real child's exit result
  // remains observable while the task still owns its output drain.
  const originalSpawn = childProcess.spawn;
  let lateSignals = 0;
  childProcess.spawn = (command, ...args) => {
    if (command !== "taskkill") return originalSpawn(command, ...args);
    lateSignals++;
    const killer = new EventEmitter();
    killer.stdout = new EventEmitter();
    killer.stderr = new EventEmitter();
    queueMicrotask(() => killer.emit("close", 1, null));
    return killer;
  };
  syncBuiltinESMExports();
  try {
    for (const [exitCode, signal, expected] of [[0, null, "done"], [7, null, "error"], [null, "SIGTERM", "error"]]) {
      const task = taskService.startProcessTask({ type: "fixture", scriptId: "fixture-late-close", label: "fixture draining output",
        command: process.execPath, args: ["-e", signal ? "setTimeout(() => {}, 12000)" : `process.exit(${exitCode})`] });
      const child = task.child;
      const [finishTask] = child.listeners("close");
      child.removeListener("close", finishTask);
      const closed = once(child, "close");
      if (signal) {
        await once(child, "spawn");
        assert.equal(child.kill(signal), true);
      }
      const outcome = await closed;
      child.kill = () => { lateSignals++; return false; };
      try {
        assert.deepEqual(outcome, [exitCode, signal]);
        const response = await requestStop(task);
        assert.equal(response.status, 200);
        assert.equal(response.payload.task.canStop, false);
        assert.equal(response.payload.task.status, "running");
        assert(taskService.hasRunningScript("fixture-late-close"), "exclusive work stays reserved until output closes");
      } finally {
        finishTask(...outcome);
      }
      assert.equal(task.status, expected);
      assert.equal(refreshed.has(task.id), expected === "done");
      const [terminal] = JSON.parse(fs.readFileSync(taskPaths.history, "utf8")).tasks;
      assert.equal(terminal.id, task.id);
      assert.equal(terminal.status, expected);
      assert.equal(terminal.exitCode, exitCode);
      assert(!taskService.hasRunningScript("fixture-late-close"));
    }
    assert.equal(lateSignals, 0, "no signal or taskkill command may target an exited child");
  } finally {
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
  }

  const closingGallery = await startTask("image-library-rescan");
  const closingLocal = await startTask("core-local-scan");
  assert.equal((await requestStop(closingGallery)).status, 200);
  taskService.beginStop();
  assert.equal((await taskApi("POST", "/api/admin/scripts/run", { scriptId: "fixture-quick" })).status, 503);
  await taskService.stop();
  for (const task of [closingGallery, closingLocal]) {
    assert.equal(task.status, "stopped");
    assert.equal(task.child, null, "a stopped receipt must be backed by the child's close event");
    assert.equal(task.logs.filter(line => line === "收到停止请求").length, 1);
  }
  const finalHistory = JSON.parse(fs.readFileSync(taskPaths.history, "utf8")).tasks;
  assert.equal(finalHistory.length, 1);
  assert.equal(finalHistory[0].status, "stopped", "shutdown persists the terminal task state before returning");
  console.log("Admin task verification passed: retained live tasks, restart identity, exclusive scans, failure receipts and physical shutdown drain.");
} finally {
  for (const child of taskChildren.keys()) {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
  await Promise.all(taskChildren.values());
  for (const file of [...Object.values(taskPaths), `${taskPaths.history}.tmp`, `${taskPaths.restartedHistory}.tmp`]) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  fs.rmdirSync(taskFixtureDir);
}
