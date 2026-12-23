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

const approved = createComputerControlService({ platform: "win32" }).status();
const other = { id: "WORK-PC", label: "工作电脑", address: "192.168.1.22" };
const both = { ...approved, remoteSleepTargets: [other] };
const sent = { ok: true, action: "sleep", targetId: other.id, sentAt: new Date().toISOString() };
function powerFixture(status = both) {
  const state = { status, url: lan, owner, confirmed: true, prompts: [], posts: [], pages: [] };
  const h = createToolsHarness(source, {
    getActiveUrl: () => state.url,
    captureAccountOwner: () => state.owner,
    isAccountOwnerCurrent: scope => scope === state.owner,
    openSettings(page) { state.pages.push(page); },
    async getComputerControlStatus() {
      if (state.status instanceof Error) throw state.status;
      return state.status;
    },
    async confirmAction(prompt) { state.prompts.push(prompt); return state.confirmed; },
    async sendSleep(url, targetId, accountScope) {
      state.posts.push({ url, targetId, accountScope });
      if (state.reply instanceof Error) throw state.reply;
      return state.reply ?? (targetId === "local" ? receipt("sleep") : sent);
    }
  });
  return { ...h, state, section: () => h.els.viewContent.querySelector(".computer-control-section") };
}

{
  const h = powerFixture(), s = h.state;
  await h.render();
  const section = h.section();
  assert.equal(section.hidden, false);
  assert.deepEqual(section.querySelectorAll("button").map(button => button.dataset.target), [other.id, "local"]);
  assert(section.querySelectorAll("button").every(button => button.dataset.action === "sleep"));
  assert.doesNotMatch(section.textContent, /锁屏|静音|关机|重启/);
  assert.doesNotMatch(h.els.viewContent.textContent, /小游戏|2048 AI|华容道|本机工具与实验|证卡扫描|人脸.*验证/);
  const menu = h.els.viewContent.querySelector(".tools-settings-section").querySelectorAll("button");
  for (const button of menu) h.click(button);
  assert.deepEqual(s.pages.map(page => page.section), ["account", "settings", "storage"]);
  for (const [index, page] of s.pages.entries()) assert.equal(page.trigger, menu[index]);

  const work = h.button(/^工作电脑/), local = h.button(/^资料库主机/);
  assert.match(work.textContent, /192\.168\.1\.22/);
  assert.match(local.textContent, /192\.168\.1\.20:29998/);
  s.confirmed = false;
  h.click(work); await settle();
  assert.equal(s.posts.length, 0);
  assert.match(s.prompts[0].title, /工作电脑/);
  assert.match(s.prompts[0].message, /192\.168\.1\.22.*WORK-PC/);
  assert.equal(s.prompts[0].confirmLabel, "立即休眠");
  assert.equal(work.disabled, false);
  s.confirmed = true;
  const pending = deferred();
  s.reply = pending.promise;
  h.click(work); h.click(work); h.click(local); await settle();
  assert.deepEqual(s.posts, [{ url: lan, targetId: other.id, accountScope: owner }]);
  assert(work.disabled && local.disabled);
  pending.resolve(sent); await settle();
  assert.match(work.textContent, /已发送休眠指令/);
  assert.doesNotMatch(local.textContent, /已发送/);
  assert(!local.disabled && !work.disabled);
  s.reply = null;
  h.click(local); await settle();
  assert.match(s.prompts.at(-1).message, /192\.168\.1\.20:29998.*手机会暂时无法连接.*其他电脑/);
  assert.deepEqual(s.posts.at(-1), { url: lan, targetId: "local", accountScope: owner });
  assert.match(local.textContent, /休眠指令已排队/);
}

for (const platform of ["win32", "darwin", "linux"]) {
  const h = powerFixture(createComputerControlService({ platform }).status());
  await h.render();
  assert.deepEqual(h.section().querySelectorAll("button").map(button => button.dataset.action), ["sleep"],
    "legacy servers retain single-host sleep only");
  assert(h.section().querySelector(".computer-control-hint").hidden);
  h.click(h.button(/^资料库主机/)); await settle();
  assert.equal(h.state.posts[0].targetId, "local");
  assert.doesNotMatch(h.state.prompts[0].message, /其他电脑/);
}
for (const status of [
  new Error("403 forbidden"), new Error("offline"), {}, { ok: true, actions: [{ id: "shutdown" }] },
  { ok: true, actions: [{ id: "cancel" }], remoteSleepTargets: [{ ...other, id: "local" }, null, { ...other, id: "" }] },
  { ...both, ok: false }
]) {
  const h = powerFixture(status);
  await h.render();
  assert.equal(h.section().hidden, true);
  assert.equal(h.section().querySelectorAll("button").length, 0);
  assert.equal(h.state.prompts.length + h.state.posts.length, 0);
}
for (const [local, reply] of [
  [false, new Error("offline")], [true, new Error("timeout")], [false, receipt("sleep")], [true, sent],
  [false, { ...sent, targetId: "OTHER" }], [false, { ...sent, sentAt: "bad" }], [true, receipt("shutdown")],
  [false, { ...sent, ok: false }], [true, {}]
]) {
  const h = powerFixture();
  await h.render();
  h.state.reply = reply;
  const button = h.button(local ? /^资料库主机/ : /^工作电脑/);
  h.click(button); await settle();
  assert.match(button.textContent, /休眠未确认/);
  assert.doesNotMatch(button.textContent, /已发送|已排队/);
  assert.equal(button.disabled, false);
  assert.equal(h.state.posts.length, 1, "a lost or mismatched receipt never retries or targets another device");
}
for (const change of ["account", "route", "replace", "server", "round-trip"]) {
  const h = powerFixture(), approval = deferred();
  h.state.confirmed = approval.promise;
  await h.render();
  h.click(h.button(/^工作电脑/)); await settle();
  if (change === "account") h.state.owner = { owner: "account:other", revision: 2 };
  if (change === "route") h.api.deactivate();
  if (change === "replace") await h.render();
  if (change === "server" || change === "round-trip") {
    h.state.url = remote; h.state.status = new Error("403");
    const refresh = h.api.refreshComputerControlAccess();
    assert(h.section().hidden, "changing servers immediately hides prior permissions");
    await refresh;
    if (change === "round-trip") {
      h.state.url = lan; h.state.status = both;
      await h.api.refreshComputerControlAccess();
    }
  }
  approval.resolve(true); await settle();
  assert.equal(h.state.posts.length, 0, "a retired confirmation cannot request sleep: " + change);
}
for (const sameSource of [true, false]) {
  const old = deferred(), h = powerFixture(old.promise);
  await h.render();
  assert(h.section().hidden);
  if (!sameSource) h.state.url = remote;
  h.state.status = new Error("403");
  await h.api.refreshComputerControlAccess();
  old.resolve(both); await settle();
  assert(h.section().hidden, "stale status cannot undo a newer denial");
}
{
  const pending = deferred(), h = powerFixture();
  await h.render();
  h.state.reply = pending.promise;
  h.click(h.button(/^工作电脑/)); await settle();
  await h.render();
  pending.resolve(sent); await settle();
  assert.doesNotMatch(h.section().textContent, /已发送/);
  assert.equal(h.button(/^工作电脑/).disabled, false);
}
{
  let options; const calls = [];
  const context = vm.createContext({ createToolViews: value => { options = value; return {}; }, fetchJson: async (...args) => calls.push(args),
    URL, captureAccountOwner: () => owner, isAccountOwnerCurrent: scope => scope === owner });
  vm.runInContext(moduleSource.replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, ""), context);
  context.createAndroidModule({ host: { els: {}, ui: {}, getActiveUrl: () => remote } });
  assert.equal(options.getTargetHost(lan), "192.168.1.20:29998");
  await options.getComputerControlStatus(lan);
  await options.sendSleep(lan, "local", owner);
  await options.sendSleep(lan, other.id, owner);
  assert.equal(calls[0][2].cache, "no-store");
  assert.deepEqual(calls.map(call => call[1]), ["/api/system/control", "/api/system/control", "/api/system/control/remote-sleep"]);
  assert(calls.every(call => call[0] === lan && call[2].redirect === "error"));
  assert(calls.slice(1).every(call => call[2].method === "POST" && call[2].accountScope === owner));
  assert.deepEqual(structuredClone(calls[1][2].body), { action: "sleep" });
  assert.deepEqual(structuredClone(calls[2][2].body), { targetId: other.id });
  assert.throws(() => options.sendSleep(lan, "", owner));
  assert.equal(calls.length, 3);
}
// The isolated controls do not mount the host. Keep the server change and hidden power-action guards.
const appSource = fs.readFileSync(new URL("../android-client/www/app.js", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../android-client/www/modules/tools/styles.css", import.meta.url), "utf8");
assert.match(appSource.match(/function updateServer\([^]*?\n\}/)[0], /toolViews\?\.refreshComputerControlAccess\?\.\(\)/, "changing the connected server must refresh the local controls");
assert.match(css, /\.computer-control-section\[hidden\]\s*\{\s*display:\s*none/, "author display:grid must not override hidden");
console.log("Android multi-computer sleep, legacy compatibility, account/source changes and receipt checks passed (mocked actions).");
