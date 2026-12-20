import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createToolsHarness as createHarness, deferred, settle } from "./fixtures/android-tools-harness.mjs";
import { createComputerControlService } from "../src/modules/system/server/computer-control/service.js";

const source = fs.readFileSync(new URL("../android-client/www/modules/tools/tool-views.js", import.meta.url), "utf8");
const moduleSource = fs.readFileSync(new URL("../android-client/www/modules/tools/android-module.js", import.meta.url), "utf8");
const lan = "http://192.168.1.20:29998", remote = "https://public.example";
const owner = { owner: "account:admin", revision: 1 };
const receipt = (action, time = Date.now()) => ({ ok: true, action, queuedAt: new Date(time).toISOString() });
function createToolsHarness(source, context) {
  return createHarness(source, {
    getTargetHost: url => new URL(url).host,
    captureAccountOwner: () => owner,
    isAccountOwnerCurrent: scope => scope === owner,
    ...context
  });
}

const confirmations = [];
const requests = [];
const approved = createComputerControlService({ platform: "win32" }).status();
let confirmed = true;
let nextResult = receipt("sleep");
const harness = createToolsHarness(source, {
  getActiveUrl: () => "http://192.168.1.20:29998",
  getComputerControlStatus: async () => approved,
  async confirmAction(options) {
    confirmations.push(structuredClone(options));
    return confirmed;
  },
  async sendComputerAction(url, action) {
    requests.push({ action });
    if (nextResult instanceof Error) throw nextResult;
    if (nextResult?.promise) return nextResult.promise;
    return nextResult;
  }
});

await harness.render();
const section = harness.els.viewContent.querySelector(".computer-control-section");
assert(section, "Android My page must render a computer-control section");
assert.equal(section.hidden, false, "a server-approved LAN connection may show computer control");
assert.deepEqual(section.querySelectorAll("button").map(button => button.dataset.action), ["sleep", "shutdown", "cancel"]);
assert.match(section.textContent, /192\.168\.1\.20:29998/);
assert.match(section.textContent, /60 秒后关机/);
assert.doesNotMatch(section.textContent, /锁屏|静音/, "mobile computer control must not expose extra system actions");
assert.doesNotMatch(harness.els.viewContent.textContent, /小游戏|2048 AI|华容道/, "mobile tools must not show game launchers");
assert.doesNotMatch(harness.els.viewContent.textContent, /本机工具与实验|证卡扫描|人脸.*验证/, "mobile tools must not show the retired camera features");

const sleepButton = harness.button(/^休眠电脑/, section);
harness.click(sleepButton);
await settle();
assert.equal(confirmations.length, 1, "sleep must require an in-app confirmation");
assert.match(confirmations[0].message, /手机会暂时无法连接/);
assert.equal(confirmations[0].confirmLabel, "立即休眠");
assert.deepEqual(requests, [{ action: "sleep" }]);
assert.match(section.textContent, /休眠指令已排队/);
assert.equal(sleepButton.disabled, false);

confirmed = false;
harness.click(sleepButton);
await settle();
assert.equal(requests.length, 1, "canceling confirmation must not send another sleep request");
assert.equal(sleepButton.disabled, false);

confirmed = true;
nextResult = new Error("SYNTHETIC SLEEP FAILURE");
harness.click(sleepButton);
await settle();
assert.equal(requests.length, 2);
assert.match(section.textContent, /SYNTHETIC SLEEP FAILURE/);
assert.equal(sleepButton.disabled, false, "failed sleep must restore the action for retry");

const pending = deferred();
nextResult = pending;
harness.click(sleepButton);
await settle();
harness.click(sleepButton);
await settle();
assert.equal(requests.length, 3, "sleep must reject double taps while a request is pending");
assert.equal(sleepButton.disabled, true);
pending.resolve(receipt("sleep"));
await settle();
assert.equal(sleepButton.disabled, false);

assert(moduleSource.includes('fetchJson(sourceUrl, "/api/system/control"'), "Android tools module must use the source captured before confirmation");
for (const result of [
  new Error("403 forbidden"), new Error("offline"), {}, { ok: true, actions: [{ id: "shutdown" }] },
  { ok: true, platform: "win32", actions: [{ id: "shutdown" }] },
  { ok: false, actions: [{ id: "sleep" }] }
]) {
  let dispatches = 0, prompts = 0;
  const h = createToolsHarness(source, {
    getActiveUrl: () => remote,
    getComputerControlStatus: async () => { if (result instanceof Error) throw result; return result; },
    confirmAction: async () => { prompts++; return true; }, sendComputerAction: async () => { dispatches++; }
  });
  await h.render();
  const group = h.els.viewContent.querySelector(".computer-control-section");
  assert.equal(group.hidden, true, "public, unsupported and unknown access stays hidden");
  assert.equal(group.querySelectorAll("button").length, 0);
  assert.equal(prompts + dispatches, 0, "a hidden control cannot prompt or send sleep");
}
{
  let current = lan;
  const oldStatus = deferred();
  const h = createToolsHarness(source, { getActiveUrl: () => current,
    getComputerControlStatus: async url => { if (url === lan) return oldStatus.promise; throw Error("403"); } });
  await h.render();
  const group = h.els.viewContent.querySelector(".computer-control-section");
  assert.equal(group.hidden, true, "permission checking never flashes the group");
  current = remote; await h.api.refreshComputerControlAccess();
  oldStatus.resolve(approved); await settle();
  assert.equal(group.hidden, true, "late LAN permission cannot reveal controls on the public connection");
}
for (const roundTrip of [false, true]) {
  let current = lan, posts = 0;
  const approval = deferred();
  const h = createToolsHarness(source, { getActiveUrl: () => current,
    getComputerControlStatus: async url => { if (url !== lan) throw Error("403"); return approved; },
    confirmAction: () => approval.promise, sendComputerAction: async () => { posts++; } });
  await h.render(); h.click(h.button(/^关闭电脑/)); await settle();
  const group = h.els.viewContent.querySelector(".computer-control-section");
  current = remote;
  const refresh = h.api.refreshComputerControlAccess();
  assert.equal(group.hidden, true, "source changes synchronously hide the whole group");
  await refresh;
  if (roundTrip) { current = lan; await h.api.refreshComputerControlAccess(); }
  approval.resolve(true); await settle();
  assert.equal(posts, 0, "changing servers cancels the old confirmation, even after a round trip");
}
{
  const reads = [deferred(), deferred()]; let index = 0;
  const h = createToolsHarness(source, { getActiveUrl: () => lan, getComputerControlStatus: () => reads[index++].promise });
  await h.render();
  const fresh = h.api.refreshComputerControlAccess();
  reads[1].reject(Error("403")); await fresh;
  reads[0].resolve(approved); await settle();
  assert.equal(h.els.viewContent.querySelector(".computer-control-section").hidden, true, "old access cannot replace a newer denial on the same source");
}
{
  let options; const calls = [];
  const context = vm.createContext({ createToolViews: value => { options = value; return {}; }, fetchJson: async (...args) => calls.push(args),
    URL, captureAccountOwner: () => owner, isAccountOwnerCurrent: scope => scope === owner });
  vm.runInContext(moduleSource.replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, ""), context);
  context.createAndroidModule({ host: { els: {}, ui: {}, getActiveUrl: () => remote } });
  assert.equal(options.getTargetHost(lan), "192.168.1.20:29998");
  await options.getComputerControlStatus(lan);
  for (const action of ["sleep", "shutdown", "cancel"]) {
    await options.sendComputerAction(lan, action, owner);
    const request = calls.at(-1)[2];
    assert.equal(request.method, "POST");
    assert.equal(request.accountScope, owner);
    assert.deepEqual(structuredClone(request.body), { action });
  }
  assert.throws(() => options.sendComputerAction(lan, "restart", owner), /不支持此操作/);
  assert.equal(calls.length, 4);
  assert(calls.every(call => call[0] === lan && call[1] === "/api/system/control"));
  assert.equal(calls[0][2].cache, "no-store", "permissions cannot come from HTTP cache");
  assert(calls.every(call => call[2].redirect === "error"), "control requests cannot follow redirects to another origin");
}
function powerFixture(status = approved) {
  let now = Date.now(), id = 0;
  const timers = new Map();
  const state = {
    status: { ...status }, prompts: [], posts: [], confirmed: true, owner, timers,
    async advance(ms) {
      now += ms;
      for (const [key, timer] of [...timers]) {
        if (timer.at <= now && timers.delete(key)) timer.fn();
      }
      await settle();
    }
  };
  const h = createToolsHarness(source, {
    now: () => now, timers: {
      setTimeout(fn, delay) { timers.set(++id, { fn, at: now + delay }); return id; },
      clearTimeout(key) { timers.delete(key); }
    },
    getActiveUrl: () => lan,
    getComputerControlStatus: async () => state.status,
    captureAccountOwner: () => state.owner, isAccountOwnerCurrent: scope => scope === state.owner,
    async confirmAction(prompt) { state.prompts.push(prompt); return state.confirmed; },
    async sendComputerAction(url, action, accountScope) {
      state.posts.push({ url, action, accountScope });
      if (state.error) throw state.error;
      if (state.reply) return state.reply;
      const response = receipt(action, now);
      state.status.lastDispatch = { ...response, status: "queued" };
      return response;
    }
  });
  return { ...h, state };
}
{
  const h = powerFixture(), s = h.state;
  await h.render();
  const shutdown = h.button(/^关闭电脑/), cancel = h.button(/^取消关机或重启/);
  s.confirmed = false;
  h.click(shutdown); await settle();
  assert.equal(s.posts.length, 0);
  const prompt = s.prompts[0];
  assert.equal(prompt.danger, true);
  assert.match(prompt.message, /192\.168\.1\.20:29998.*60 秒.*未保存.*取消/);
  assert.equal(prompt.confirmLabel, "60 秒后关机");
  s.confirmed = true;
  h.click(shutdown); h.click(shutdown); h.click(cancel); await settle();
  assert.deepEqual(s.posts, [{ url: lan, action: "shutdown", accountScope: owner }]);
  assert.match(shutdown.textContent, /预计剩余 60 秒/);
  assert.equal(shutdown.disabled, true);
  assert.equal(h.button(/^休眠电脑/).disabled, true);
  assert.equal(cancel.disabled, false, "the undo action stays available during countdown");
  s.status.lastDispatch.status = "completed";
  await s.advance(23000);
  assert.match(shutdown.textContent, /预计剩余 37 秒/, "delayed WebView timers must follow elapsed time");
  s.confirmed = false;
  h.click(cancel); await settle();
  assert.match(s.prompts.at(-1).message, /192\.168\.1\.20:29998.*其他设备/);
  assert.equal(s.posts.length, 1);
  s.confirmed = true;
  h.click(cancel); await settle();
  assert.equal(s.posts.at(-1).action, "cancel");
  assert.match(cancel.textContent, /等待电脑确认/);
  assert.equal(shutdown.disabled, true, "the queue receipt is not a successful cancellation");
  await s.advance(1000);
  s.status.lastDispatch.status = "completed";
  await s.advance(1000);
  assert.match(cancel.textContent, /电脑已确认取消/);
  assert.equal(shutdown.disabled, false);
  assert.equal(s.timers.size, 0);
  assert.equal(s.posts.length, 2, "polling must never replay a command");
}
for (const mode of ["failed", "unmatched", "timeout", "malformed", "stale"]) {
  const h = powerFixture(), s = h.state;
  await h.render();
  const shutdown = h.button(/^关闭电脑/);
  if (mode === "timeout") s.error = Error("TIMEOUT");
  if (mode === "malformed") s.reply = receipt("sleep");
  h.click(shutdown); await settle();
  if (mode === "failed") {
    s.status.lastDispatch.status = "failed";
    await s.advance(1000);
    assert.match(shutdown.textContent, /执行失败/);
    assert.equal(shutdown.disabled, false);
  } else if (mode === "unmatched") {
    const cancel = h.button(/^取消关机或重启/);
    h.click(cancel); await settle();
    s.status.lastDispatch = { ...receipt("cancel", 0), status: "completed" };
    await s.advance(1000);
    assert.match(cancel.textContent, /取消结果未确认/);
    assert.equal(shutdown.disabled, true);
    await s.advance(60000);
    assert.match(shutdown.textContent, /预计时间已到/);
    assert.doesNotMatch(shutdown.textContent, /已关机/);
  } else if (mode === "stale") {
    const check = deferred();
    s.status = check.promise;
    await s.advance(1000);
    const before = shutdown.textContent;
    h.api.deactivate();
    check.resolve(approved); await settle();
    assert.equal(shutdown.textContent, before);
  } else {
    assert.match(shutdown.textContent, /指令未确认/);
    assert.doesNotMatch(shutdown.textContent, /已接收|剩余/);
    assert.equal(h.button(/^取消关机或重启/).disabled, false);
  }
  assert.equal(s.timers.size, 0);
  assert.equal(s.posts.length, mode === "unmatched" ? 2 : 1);
}
for (const change of ["account", "route", "replace"]) {
  const h = powerFixture(), approval = deferred();
  h.state.confirmed = approval.promise;
  await h.render();
  h.click(h.button(/^关闭电脑/)); await settle();
  if (change === "account") h.state.owner = { owner: "account:other", revision: 2 };
  if (change === "route") h.api.deactivate();
  if (change === "replace") await h.render();
  approval.resolve(true); await settle();
  assert.equal(h.state.posts.length, 0, "a retired confirmation cannot shut down the host");
}
{
  const h = powerFixture();
  await h.render();
  h.click(h.button(/^关闭电脑/)); await settle();
  h.api.deactivate();
  assert.equal(h.state.timers.size, 0);
  await h.state.advance(11000);
  await h.render();
  assert.match(h.button(/^关闭电脑/).textContent, /预计剩余 49 秒/);
  h.api.deactivate();
}
{
  const h = powerFixture(createComputerControlService({ platform: "darwin" }).status());
  await h.render();
  assert.equal(h.button(/^取消关机/), null);
  h.state.confirmed = false;
  h.click(h.button(/^关闭电脑/)); await settle();
  assert.match(h.state.prompts[0].message, /立即关机.*无法撤销/);
  assert.doesNotMatch(h.state.prompts[0].message, /60 秒/);
}
// The isolated controls do not mount the host. Keep the server change and hidden power-action guards.
const appSource = fs.readFileSync(new URL("../android-client/www/app.js", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../android-client/www/modules/tools/styles.css", import.meta.url), "utf8");
assert.match(appSource.match(/function updateServer\([^]*?\n\}/)[0], /toolViews\?\.refreshComputerControlAccess\?\.\(\)/, "changing the connected server must refresh the local controls");
assert.match(css, /\.computer-control-section\[hidden\]\s*\{\s*display:\s*none/, "author display:grid must not override hidden");
console.log("Android sleep, shutdown and cancellation verified with mocked network, clock and OS actions.");
