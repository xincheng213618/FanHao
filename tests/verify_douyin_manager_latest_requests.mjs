import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const staticRoot = path.join(root, "src", "modules", "short-videos", "download-manager", "static");
await verifyLightweightEndpointRecovery();
const server = await startFixtureServer();
const baseUrl = `http://127.0.0.1:${server.address().port}`;

try {
  const browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  try {
    await verifyProfilesPartialScope(browser);
    await verifyLibraryLatestFailure(browser);
    await verifyLinksUnavailablePresentation(browser);
    await verifyLinksCursorAndBoundedRefresh(browser);
    await verifyLinksRefreshSupersededAndRecovery(browser);
    await verifyLinksRuntimeRefreshesCompletedRows(browser);
    await verifyDownloadProbeClassification(browser);
  } finally {
    await browser.close();
  }
  console.log("Douyin manager latest-request browser checks passed.");
} finally {
  await new Promise((resolve) => server.close(resolve));
}

async function verifyLightweightEndpointRecovery() {
  const appSource = fs.readFileSync(path.join(staticRoot, "app.js"), "utf8");
  const apiSource = fs.readFileSync(path.join(staticRoot, "core", "api.js"), "utf8").replace(/^export /gm, "");
  const helperStart = appSource.indexOf("function createLightweightEndpoint(");
  const helperEnd = appSource.indexOf("function refreshState()", helperStart);
  const renderStart = appSource.indexOf("async function fetchAndRenderStatus()");
  const renderEnd = appSource.indexOf("statePoller = createSingleFlightPoller(", renderStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart && renderStart >= 0 && renderEnd > renderStart);

  function fixture() {
    let clock = 0;
    const pending = [];
    const calls = [];
    const renders = [];
    const context = vm.createContext({
      Date: { now: () => clock },
      fetch: async (url) => {
        calls.push(url);
        const response = pending.shift();
        assert.ok(response, `Unexpected fixture request: ${url}`);
        assert.equal(url, response.url);
        if (response.error) throw response.error;
        return {
          ok: response.status >= 200 && response.status < 300,
          status: response.status,
          text: async () => response.text ?? JSON.stringify(response.payload),
        };
      },
      profilesFeature: { renderStatus() {} },
      downloadsFeature: { renderStatus() {} },
      linksFeature: { renderRuntime: (state) => renders.push(state) },
      activityFeature: { render: (state) => renders.push(state) },
    });
    vm.runInContext(`${apiSource}\n${appSource.slice(helperStart, helperEnd)}\n${appSource.slice(renderStart, renderEnd)}\nconst statusEndpoint = createLightweightEndpoint('/api/status');\nconst activityEndpoint = createLightweightEndpoint('/api/activity');`, context);
    return {
      calls,
      renders,
      reply(url, status = 200, payload = { fixture: "lightweight" }, extra = {}) {
        pending.push({ url, status, payload, ...extra });
      },
      at(value) { clock = value; },
      run(name = "fetchAndRenderStatus") { return vm.runInContext(`${name}()`, context); },
      confirmed() { return vm.runInContext("statusEndpoint.confirmed", context); },
      evaluate(code) { return vm.runInContext(code, context); },
      assertDrained() { assert.equal(pending.length, 0); },
    };
  }

  const recovery = fixture();
  recovery.reply("/api/status", 503, { message: "Temporarily unavailable" });
  recovery.reply("/api/state?compact=1", 200, { fixture: "fallback" });
  await recovery.run();
  assert.equal(recovery.confirmed(), false);
  recovery.at(4999);
  recovery.reply("/api/state?compact=1");
  await recovery.run();
  recovery.at(5000);
  recovery.reply("/api/status");
  await recovery.run();
  assert.equal(recovery.confirmed(), true);
  assert.equal(recovery.renders.at(-1).fixture, "lightweight");

  // A confirmed capability survives a transport failure and repeated 503s.
  recovery.reply("/api/status", 0, {}, { error: new TypeError("Fixture connection interrupted") });
  recovery.reply("/api/state?compact=1");
  await recovery.run();
  assert.equal(recovery.confirmed(), true);
  recovery.at(10000);
  recovery.reply("/api/status", 503, { message: "Temporarily unavailable again" });
  recovery.reply("/api/state?compact=1");
  await recovery.run();
  recovery.at(15000);
  recovery.reply("/api/state?compact=1");
  await recovery.run();
  recovery.at(20000);
  recovery.reply("/api/status");
  await recovery.run();
  assert.equal(recovery.confirmed(), true);
  // Success resets the backoff, so the next failure retries after five seconds.
  recovery.reply("/api/status", 503);
  recovery.reply("/api/state?compact=1");
  await recovery.run();
  recovery.at(25000);
  recovery.reply("/api/status");
  await recovery.run();
  recovery.assertDrained();

  for (const [status, payload] of [
    [404, { message: "Legacy endpoint absent" }],
    [405, { message: "GET is unsupported" }],
    [501, { message: "Endpoint not implemented" }],
    [200, { ok: false, code: "ENDPOINT_NOT_SUPPORTED", message: "Unsupported endpoint" }],
  ]) {
    const legacy = fixture();
    legacy.reply("/api/status", status, payload);
    legacy.reply("/api/state?compact=1");
    await legacy.run();
    legacy.at(600000);
    legacy.reply("/api/state?compact=1");
    await legacy.run();
    assert.deepEqual(legacy.calls, ["/api/status", "/api/state?compact=1", "/api/state?compact=1"]);
    assert.equal(legacy.confirmed(), false);
    legacy.assertDrained();
  }

  const activity = fixture();
  activity.reply("/api/activity", 503);
  activity.reply("/api/state?compact=1");
  await activity.run("fetchAndRenderActivity");
  activity.at(10000);
  activity.reply("/api/activity");
  await activity.run("fetchAndRenderActivity");
  assert.deepEqual(activity.calls, ["/api/activity", "/api/state?compact=1", "/api/activity"]);
  activity.assertDrained();

  const metadata = fixture();
  for (const [status, payload] of [[404, { message: "Custom missing message" }], [503, { message: "Custom busy message", code: "BUSY" }]]) {
    metadata.reply("/fixture-error", status, payload);
    await assert.rejects(metadata.evaluate("api('/fixture-error')"), (error) => error.status === status && error.code === (payload.code || "") && error.message === payload.message);
  }
  metadata.reply("/fixture-error", 404, {}, { text: "Legacy non-JSON 404" });
  await assert.rejects(metadata.evaluate("api('/fixture-error')"), (error) => error.status === 404 && error.code === "" && error.message === "请求失败：404");
  metadata.assertDrained();
  console.log("Douyin manager lightweight endpoint recovery and API error metadata checks passed.");
}

async function verifyDownloadProbeClassification(browser) {
  const page = await openFixture(browser);
  try {
    const result = await page.evaluate(async () => {
      const { buildProbePresentation } = await import("/manager/features/downloads.js?probe-classification-fixture=1");
      const structured = buildProbePresentation({
        endpoint: "/aweme/v1/web/aweme/detail/",
        transport_ok: true,
        download_ready: false,
        http_status: 403,
        elapsed_ms: 80,
        error: "HTTP 403: Blocked by ArgusSecurityPlugin Signature Not Found",
        diagnostic: {
          outcome: "risk_control",
          rule: "signature.refused",
          label: "签名参数缺失",
          detail: "signature not found",
          action: "更新签名实现",
        },
      });
      const legacy = buildProbePresentation({
        endpoint: "/aweme/v1/web/aweme/detail/",
        transport_ok: true,
        download_ready: false,
        http_status: 403,
        elapsed_ms: 80,
        error: "HTTP 403: Blocked by ArgusSecurityPlugin Sign Invalid",
      });
      const busy = buildProbePresentation({
        ok: false,
        message: "自动下载正在运行，无需单独测试接口",
      });
      const empty = buildProbePresentation({
        transport_ok: true, download_ready: false, http_status: 200, body_len: 0,
        diagnostic: { outcome: "risk_control", rule: "payload.empty_200", label: "响应正文为空" },
      });
      const legacyEmpty = buildProbePresentation({
        transport_ok: false, http_status: null, kind: "anti_bot",
        error: "Empty 200 response for /aweme/v1/web/aweme/detail/ (anti-bot)",
        diagnostic: { rule: "probe.unclassified" },
      });
      const offline = buildProbePresentation({ transport_ok: false, kind: "network", error: "timeout" });
      return { structured, legacy, busy, empty, legacyEmpty, offline };
    });
    assert.equal(result.structured.tone, "is-warning");
    assert.match(result.structured.summary, /HTTP 403/);
    assert.equal(result.structured.diagnostic.rule, "signature.refused");
    assert.equal(result.structured.diagnostic.label, "签名参数缺失");
    assert.match(result.structured.rawError, /ArgusSecurityPlugin/);
    assert.equal(result.legacy.diagnostic.rule, "signature.refused");
    assert.equal(result.legacy.diagnostic.label, "签名校验失败");
    assert.equal(result.busy.tone, "is-warning");
    assert.equal(result.busy.diagnostic.rule, "runtime.busy");
    assert.equal(result.busy.diagnostic.label, "自动下载运行中");
    assert.doesNotMatch(result.busy.summary, /连接失败/);
    for (const entry of [result.empty, result.legacyEmpty]) {
      assert.equal(entry.tone, "is-warning");
      assert.match(entry.summary, /HTTP 200/);
      assert.doesNotMatch(entry.summary, /连接失败|未收到 HTTP 响应/);
      assert.equal(entry.diagnostic.rule, "payload.empty_200");
      assert.match(entry.diagnostic.label, /正文为空/);
    }
    assert.equal(result.offline.tone, "is-error");
    assert.match(result.offline.summary, /未收到 HTTP 响应/);
  } finally {
    await page.close();
  }
}



function profileFixtures(count, start = 1) {
  return Array.from({ length: count }, (_, index) => {
    const id = start + index;
    return {
      id, nickname: `作者 ${id}`, tab: "post", total: 12, aweme_count: 1000 - id,
      latest_work_create_time: id, url: "https://example.invalid/profile",
      nickname_history_json: JSON.stringify([`曾用名 ${id}`]),
      avatar_url: "/avatar.gif",
    };
  });
}

async function startProfilesFixture(page) {
  await page.evaluate(async () => {
    const { createProfilesFeature } = await import("/manager/features/profiles.js?continuous-fixture=1");
    window.profilesFeature = createProfilesFeature({
      settings: {}, refreshLinks: async () => {}, refreshState: async () => {},
    });
    window.profilesFeature.bind();
    window.profilesRequest = window.profilesFeature.activate();
  });
  await waitForRequests(page, 1);
}


async function verifyProfilesPartialScope(browser) {
  const page = await openFixture(browser);
  try {
    await startProfilesFixture(page);
    const profiles = profileFixtures(500);
    await settleRequest(page, 0, { profiles, total: 501 });
    await page.evaluate(() => window.profilesRequest);
    await page.locator("#profileManagerSearch").fill("作者 501");
    await waitForRequests(page, 2);
    const searchUrl = await page.evaluate(() => window.__managerRequests[1].url);
    assert.equal(new URL(searchUrl, baseUrl).searchParams.get("q"), "作者 501", "partial scopes must query the server, not silently omit unloaded matches");
    await settleRequest(page, 1, { profiles: profileFixtures(1, 501), total: 1 });
    await page.waitForFunction(() => document.querySelectorAll("[data-profile-id]").length === 1);
    await page.locator("#profileManagerSearch").fill("");
    await waitForRequests(page, 3);
    await settleRequest(page, 2, { profiles, total: 501 });
    await page.waitForFunction(() => document.querySelectorAll("[data-profile-id]").length === 500);
    await page.evaluate(() => {
      location.hash = "profiles";
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await waitForRequests(page, 4);
    const appendUrl = await page.evaluate(() => window.__managerRequests[3].url);
    assert.equal(new URL(appendUrl, baseUrl).searchParams.get("offset"), "500");
    await settleRequest(page, 3, { profiles: profileFixtures(1, 501), total: 501 });
    await page.waitForFunction(() => document.querySelectorAll("[data-profile-id]").length === 501);
    await page.locator("#profileManagerSearch").fill("作者 501");
    await page.waitForFunction(() => document.querySelectorAll("[data-profile-id]").length === 1);
    assert.equal(await page.evaluate(() => window.__managerRequests.length), 4, "a completed multi-page scope can now be searched locally");
  } finally {
    await page.close();
  }
}



async function verifyLibraryLatestFailure(browser) {
  const page = await openFixture(browser);
  try {
    await page.evaluate(async () => {
      const { createLibraryFeature } = await import("/manager/features/library.js?latest-request-fixture=1");
      const { toast } = await import("/manager/core/dom.js?latest-request-fixture=1");
      const feature = createLibraryFeature({ showPage() {} });
      document.getElementById("librarySearch").value = "delayed-a";
      window.libraryRequestA = feature.activate().catch((error) => toast(error.message));
      document.getElementById("librarySearch").value = "latest-b";
      window.libraryRequestB = feature.activate().catch((error) => toast(error.message));
    });
    await waitForRequests(page, 2);
    assert.equal(await requestAborted(page, 0), true, "a newer library search must abort the delayed request");

    await settleRequest(page, 1, { ok: false, message: "最新搜索 B 失败" }, 503);
    await page.evaluate(() => window.libraryRequestB);
    await settleRequest(page, 0, {
      items: [{ id: 101, title: "延迟作品 A", media_type: "video", author: "旧作者" }],
      total: 50,
      next_offset: 1,
      has_more: true,
    });
    await page.evaluate(() => window.libraryRequestA);

    const result = await page.evaluate(() => ({
      grid: document.getElementById("libraryGrid").textContent,
      pagerHidden: document.getElementById("libraryLoadMore").hidden,
      pagerDisabled: document.getElementById("libraryLoadMore").disabled,
      toast: document.getElementById("toast").textContent,
    }));
    assert.doesNotMatch(result.grid, /延迟作品 A/);
    assert.equal(result.pagerHidden, true);
    assert.equal(result.pagerDisabled, false);
    assert.equal(result.toast, "最新搜索 B 失败", "the latest failure must remain visible after delayed A settles");
  } finally {
    await page.close();
  }
}



async function verifyLinksUnavailablePresentation(browser) {
  const page = await openFixture(browser);
  try {
    await page.evaluate(async () => {
      const { createLinksFeature } = await import("/manager/features/links.js?unavailable-fixture=1");
      const feature = createLinksFeature({
        settings: { save: async () => {} },
        refreshState: async () => {},
      });
      feature.bind();
      window.linksUnavailable = feature.refresh();
    });
    await waitForRequests(page, 1);
    await settleRequest(page, 0, {
      links: [{
        ...linkFixture(4, "已下架图文", "failed"),
        last_error: "作品已不可用（作者可能已删除作品或更改可见权限）：7681299406105568677",
      }],
      total: 1,
      summary: { all: 1, pending: 0, failed: 1, unavailable: 1 },
    });
    await page.evaluate(() => window.linksUnavailable);

    assert.equal(await page.locator("[data-link-retry]").count(), 0);
    assert.ok(await page.locator('[data-remove-unavailable="maintenance"]').isVisible());
    await page.locator('[data-filter="unavailable"]').click();
    await waitForRequests(page, 2);
    assert.match(await page.evaluate(() => window.__managerRequests[1].url), /status=unavailable/);
    await settleRequest(page, 1, {
      links: [{ ...linkFixture(4, "已下架图文", "failed"), last_error: "作品已不可用" }],
      total: 1, summary: { all: 1, failed: 1, unavailable: 1 },
    });
    await page.evaluate(() => {
      window.confirm = (message) => { window.confirmMessage = message; return false; };
    });
    const toolbar = page.locator('[data-remove-unavailable="toolbar"]');
    await toolbar.click();
    await waitForRequests(page, 3);
    assert.deepEqual(await page.evaluate(() => JSON.parse(window.__managerRequests[2].body)), { scope: "all", dry_run: true });
    await settleRequest(page, 2, { eligible: 108, snapshot: "first" });
    await page.waitForFunction(() => window.confirmMessage?.includes("108"));
    assert.equal(await page.evaluate(() => window.__managerRequests.length), 3);
    await page.evaluate(() => { window.confirm = () => true; });
    await toolbar.click();
    await waitForRequests(page, 4);
    await settleRequest(page, 3, { eligible: 108, snapshot: "second" });
    await waitForRequests(page, 5);
    assert.deepEqual(await page.evaluate(() => {
      const { url, body } = window.__managerRequests[4];
      return [url, JSON.parse(body)];
    }), ["/api/links/delete-unavailable", { scope: "all", snapshot: "second" }]);
    await settleRequest(page, 4, { ok: true, changed: 108 });
    await waitForRequests(page, 6);
    await settleRequest(page, 5, { links: [], total: 0, summary: { all: 0, failed: 0, unavailable: 0 } });
    await page.waitForFunction(() => !document.querySelector("#linksBody tr[data-link-id]"));
  } finally {
    await page.close();
  }
}

function linkFixture(id, title, status) {
  return {
    id,
    aweme_id: `fixture-${id}`,
    desc: title,
    status,
    profile_id: 1,
    profile_nickname: "夹具主页",
    profile_tab: "post",
    url: `https://example.invalid/work/${id}`,
    profile_url: "https://example.invalid/profile",
  };
}

async function verifyLinksCursorAndBoundedRefresh(browser) {
  const page = await openFixture(browser);
  try {
    await page.evaluate(async () => {
      const { createLinksFeature } = await import("/manager/features/links.js");
      window.cursorLinks = createLinksFeature({ settings: {}, refreshState: async () => {} });
      window.cursorLinks.bind();
      window.cursorLoad = window.cursorLinks.refresh();
    });
    const first = Array.from({ length: 100 }, (_, i) => linkFixture(205 - i, `作品 ${205 - i}`, "pending"));
    const second = Array.from({ length: 100 }, (_, i) => linkFixture(105 - i, `作品 ${105 - i}`, "pending"));
    await waitForRequests(page, 1);
    assert.equal(await page.evaluate(() => new URL(window.__managerRequests[0].url, location.href).searchParams.get("paging")), "cursor");
    await settleRequest(page, 0, { links: first, total: 205, paging: "cursor", has_more: true, next_cursor: "cursor-106", page_cursor: "cursor-106" });
    await page.evaluate(() => window.cursorLoad);
    await page.locator("#loadMoreLinks").dispatchEvent("click");
    await waitForRequests(page, 2);
    assert.deepEqual(await page.evaluate(() => {
      const params = new URL(window.__managerRequests[1].url, location.href).searchParams;
      return { cursor: params.get("cursor"), offset: params.get("offset") };
    }), { cursor: "cursor-106", offset: null });
    await settleRequest(page, 1, { links: second, total: 205, paging: "cursor", has_more: true, next_cursor: "cursor-6", page_cursor: "cursor-6" });
    await page.waitForFunction(() => document.querySelectorAll("#linksBody tr[data-link-id]").length === 200);
    await page.evaluate(() => {
      document.querySelector('tr[data-link-id="205"] .link-row-details').open = true;
      window.untouchedLinkRow = document.querySelector('tr[data-link-id="200"]');
      window.scrollTo(0, document.querySelector('tr[data-link-id="140"]').offsetTop);
      window.cursorLoad = window.cursorLinks.refreshLoaded([205, 204]);
    });
    await waitForRequests(page, 3);
    const refresh = await page.evaluate(() => {
      const url = new URL(window.__managerRequests[2].url, location.href);
      return { path: url.pathname, ids: url.searchParams.get("ids").split(",").map(Number), cursor: url.searchParams.get("cursor") };
    });
    assert.equal(refresh.path, "/api/links/refresh");
    assert.equal(refresh.cursor, "cursor-6");
    assert.ok(refresh.ids.length <= 100 && refresh.ids.includes(205) && refresh.ids.includes(204));
    await settleRequest(page, 2, {
      links: [linkFixture(205, "下载已完成", "downloaded"), linkFixture(204, "下载失败", "failed")],
      missing_ids: [203], total: 208, summary: { all: 208, pending: 206, downloaded: 1, failed: 1 },
    });
    await page.evaluate(() => window.cursorLoad);
    assert.equal(await page.locator('tr[data-link-id="205"] .badge.downloaded').count(), 1);
    assert.equal(await page.locator('tr[data-link-id="204"] .badge.failed').count(), 1);
    assert.equal(await page.evaluate(() => window.untouchedLinkRow === document.querySelector('tr[data-link-id="200"]')), true);
    assert.equal(await page.locator('tr[data-link-id="205"] .link-row-details').evaluate((node) => node.open), true);
    assert.equal(await page.locator('[data-link-count="failed"]').textContent(), "1");
    assert.equal(await page.locator('tr[data-link-id="203"]').count(), 0);
    await page.locator("#loadMoreLinks").dispatchEvent("click");
    await waitForRequests(page, 4);
    assert.equal(await page.evaluate(() => new URL(window.__managerRequests[3].url, location.href).searchParams.get("cursor")), "cursor-6", "passive refresh preserves the traversal boundary");
    await settleRequest(page, 3, {
      links: [5, 4, 3, 2, 1].map((id) => linkFixture(id, `作品 ${id}`, "pending")), total: 208,
      paging: "cursor", has_more: false, next_cursor: null, page_cursor: "cursor-1",
    });
    await page.waitForFunction(() => document.querySelectorAll("#linksBody tr[data-link-id]").length === 204);
    assert.equal(await page.locator("#loadMoreLinks").evaluate((node) => node.hidden), true, "a larger live total must not reopen an exhausted cursor");
    // Rotate refresh coverage while preserving loaded keyed rows.
    await page.evaluate(() => { window.cursorLoad = window.cursorLinks.refreshLoaded(); });
    await waitForRequests(page, 5);
    const rotated = await page.evaluate(() => new URL(window.__managerRequests[4].url, location.href).searchParams.get("ids").split(",").map(Number));
    assert.ok(rotated.some((id) => id < 106), "offscreen loaded IDs receive a rotating refresh budget");
    await settleRequest(page, 4, { links: [], missing_ids: [], total: 208 });
    await page.evaluate(() => window.cursorLoad);
    await page.evaluate(() => { window.cursorLoad = window.cursorLinks.refresh(); });
    await waitForRequests(page, 6);
    assert.equal(await page.evaluate(() => new URL(window.__managerRequests[5].url, location.href).searchParams.get("cursor")), null, "active refresh starts a fresh watermark");
    await settleRequest(page, 5, { links: [linkFixture(208, "新水位作品", "pending")], total: 208, paging: "cursor", has_more: false, next_cursor: null, page_cursor: "new-watermark" });
    await page.evaluate(() => window.cursorLoad);
  } finally { await page.close(); }
}

async function verifyLinksRefreshSupersededAndRecovery(browser) {
  const page = await openFixture(browser);
  try {
    await page.evaluate(async () => {
      const { createLinksFeature } = await import("/manager/features/links.js");
      window.refreshLinks = createLinksFeature({ settings: {}, refreshState: async () => {} });
      window.refreshLinks.bind();
      window.refreshLoad = window.refreshLinks.refresh();
    });
    await waitForRequests(page, 1);
    await settleRequest(page, 0, { links: [linkFixture(1, "旧记录", "pending")], total: 1 });
    await page.evaluate(() => window.refreshLoad);
    await page.evaluate(() => { window.refreshLoad = window.refreshLinks.refreshLoaded(); });
    await waitForRequests(page, 2);
    await page.locator('[data-filter="failed"]').dispatchEvent("click");
    await waitForRequests(page, 3);
    assert.equal(await requestAborted(page, 1), true, "query reset aborts the bounded refresh");
    await settleRequest(page, 2, { links: [linkFixture(2, "失败匹配项", "failed")], total: 1 });
    await settleRequest(page, 1, { links: [linkFixture(1, "过期刷新", "downloaded")], total: 99, summary: { all: 99 } });
    await page.evaluate(() => window.refreshLoad);
    await page.waitForFunction(() => document.querySelector("#linksBody").textContent.includes("失败匹配项"));
    assert.doesNotMatch(await page.locator("#linksBody").innerText(), /过期刷新/);
    await page.evaluate(() => { window.refreshLoad = window.refreshLinks.refreshLoaded().catch((error) => { window.refreshError = error.status; }); });
    await waitForRequests(page, 4);
    await settleRequest(page, 3, { message: "fixture temporary failure" }, 503);
    await page.evaluate(() => window.refreshLoad);
    assert.equal(await page.evaluate(() => window.refreshError), 503);
    await page.evaluate(() => { window.refreshLoad = window.refreshLinks.refreshLoaded(); });
    await waitForRequests(page, 5);
    assert.match(await page.evaluate(() => window.__managerRequests[4].url), /\/api\/links\/refresh\?/);
    await settleRequest(page, 4, { links: [], missing_ids: [2], total: 0, summary: { all: 1, failed: 0 } });
    await page.evaluate(() => window.refreshLoad);
    assert.equal(await page.locator("#linksBody tr[data-link-id]").count(), 0, "changed status removes a nonmatching filtered row");
    // Legacy servers explicitly reject the new endpoint and keep offset compatibility.
    await page.evaluate(() => { window.refreshLoad = window.refreshLinks.refreshLoaded(); });
    await waitForRequests(page, 6);
    await settleRequest(page, 5, { message: "not found" }, 404);
    await waitForRequests(page, 7);
    assert.match(await page.evaluate(() => window.__managerRequests[6].url), /^\/api\/links\?/);
    await settleRequest(page, 6, { links: [], total: 0 });
    await page.evaluate(() => window.refreshLoad);
  } finally { await page.close(); }
}

async function verifyLinksRuntimeRefreshesCompletedRows(browser) {
  const page = await openFixture(browser);
  try {
    await page.evaluate(async () => {
      const { createLinksFeature } = await import("/manager/features/links.js");
      window.activityLinks = createLinksFeature({ settings: {}, refreshState: async () => {} });
      window.activityLoad = window.activityLinks.refresh();
    });
    await waitForRequests(page, 1);
    await settleRequest(page, 0, { links: [linkFixture(1, "活动下载", "downloading")], total: 1 });
    await page.evaluate(() => window.activityLoad);
    await page.evaluate(() => window.activityLinks.renderRuntime({ download: { items: [{ aweme_id: "fixture-1", phase: "下载中" }] } }));
    await waitForRequests(page, 2);
    await settleRequest(page, 1, { links: [linkFixture(1, "活动下载", "downloading")], total: 1 });
    await page.waitForFunction(() => document.querySelector(".badge.downloading"));
    // Finish the microtask chain before the activity disappears.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await page.evaluate(() => window.activityLinks.renderRuntime({ download: { items: [] } }));
    await waitForRequests(page, 3);
    await settleRequest(page, 2, { links: [linkFixture(1, "活动下载", "downloaded")], total: 1, summary: { all: 1, downloaded: 1 } });
    await page.waitForFunction(() => document.querySelector(".badge.downloaded"));
    assert.equal(await page.locator("[data-download-progress]").count(), 0, "completed activity replaces stale downloading progress");
  } finally { await page.close(); }
}


async function openFixture(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${baseUrl}/fixture`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    window.__managerRequests = [];
    window.fetch = (input, options = {}) => new Promise((resolve) => {
      window.__managerRequests.push({
        signal: options.signal || null,
        body: options.body || null,
        settle(payload, status = 200) {
          resolve({
            ok: status >= 200 && status < 300,
            status,
            text: async () => JSON.stringify(payload),
          });
        },
        url: String(input),
      });
    });
  });
  return page;
}

async function waitForRequests(page, count) {
  await page.waitForFunction((expected) => window.__managerRequests.length >= expected, count);
}

async function settleRequest(page, index, payload, status = 200) {
  await page.evaluate(({ requestIndex, responsePayload, responseStatus }) => {
    window.__managerRequests[requestIndex].settle(responsePayload, responseStatus);
  }, { requestIndex: index, responsePayload: payload, responseStatus: status });
}

function requestAborted(page, index) {
  return page.evaluate((requestIndex) => window.__managerRequests[requestIndex].signal?.aborted === true, index);
}

async function startFixtureServer() {
  const server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname === "/avatar.gif") {
      response.writeHead(200, { "content-type": "image/gif" });
      response.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
      return;
    }
    if (url.pathname === "/fixture") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(fixtureHtml());
      return;
    }
    if (url.pathname.startsWith("/manager/")) {
      const filePath = path.resolve(staticRoot, url.pathname.slice("/manager/".length));
      const safePath = filePath.startsWith(`${staticRoot}${path.sep}`) && fs.statSync(filePath, { throwIfNoEntry: false })?.isFile();
      if (safePath) {
        response.writeHead(200, { "content-type": filePath.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8", "cache-control": "no-store" });
        fs.createReadStream(filePath).pipe(response);
        return;
      }
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server;
}

function fixtureHtml() {
  return `<!doctype html><html><head><link rel="stylesheet" href="/manager/styles/profiles.css"><link rel="stylesheet" href="/manager/styles/links.css"></head><body>
    <div id="toast"></div>
    <input id="profileManagerSearch"><select id="profileManagerScope"><option value="collected">collected</option><option value="all">all</option></select>
    <select id="profileManagerSort"><option value="latest_desc">latest</option><option value="works_desc">works</option></select>
    <select id="profileManagerDeletedWorks"><option value="all">all</option><option value="pending">pending</option></select>
    <div id="profileManagerSummary"></div><div id="profileManagerList"></div><button id="confirmPendingProfiles"></button>
    <input id="profileUrl"><button id="extractStart"></button><button id="extractStop"></button><button id="profileRefreshStop"></button>
    <button id="refreshProfiles"></button><button id="importFollowing"></button><div id="extractState"></div>
    <button id="openLibraryQuick"></button><button id="openLibraryHome"></button><button id="libraryRefresh"></button>
    <input id="librarySearch"><div id="libraryGrid"></div><div id="librarySummary"></div><button id="libraryLoadMore"></button>
    <button id="syncManifest"></button><button id="resetFailedCurrent"></button><button id="resetFailedAll"></button>
    <button id="deleteEmptyFailed"></button><button id="deleteAllFailed"></button><input id="linksSearch">
    <button data-filter="" class="active"></button><button data-filter="failed"></button>
    <button data-filter="unavailable" hidden>已不可用</button>
    <button data-remove-unavailable="maintenance" hidden>维护操作</button>
    <button data-remove-unavailable="toolbar" hidden>移除全库已不可用记录</button>
    <span data-link-count="all"></span><span data-link-count="failed"></span>
    <section class="home-links-panel"><div class="table-wrap"><table><tbody id="linksBody"></tbody></table></div></section>
    <div id="linksPager"></div><button id="loadMoreLinks"></button><div id="dbPath"></div>
  </body></html>`;
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  const executable = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executable) throw new Error("Chrome or Edge is required for the Douyin manager browser fixture; set CHROME_PATH when needed");
  return executable;
}
