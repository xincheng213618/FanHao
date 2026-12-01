import assert from "node:assert/strict";
import { createReadStream, existsSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createCatalogRuntime } from "../src/modules/fanhao/server/catalog/runtime.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const root = fileURLToPath(new URL("../public", import.meta.url));
const locationPath = "/fanhao/ltx";
const actor = "样本甲";
const fullHd = { width: 1920, height: 1080 };
const fourK = { width: 3840, height: 2160 };
const localMedia = new Map([
  ["FIX-001", [fullHd, { width: 2160, height: 3840 }]],
  ["FIX-002", [fullHd]],
  ["FIX-003", [fourK]],
  ["FIX-004", [{ width: null, height: null }]],
  ["FIX-006", [fourK]]
]);
function item(index, size, overrides = {}) {
  const code = `FIX-${String(index).padStart(3, "0")}`;
  return {
    code, title: `Focus fixture ${index}`, actors: [actor], score: 8, addedAt: 0,
    links: [{ type: "magnet", url: `magnet:?xt=fixture${index}`, size, subtitledLtx: true }],
    local: { library: 1, downloads: 0, marked: 0 }, ...overrides
  };
}
const items = [
  item(1, 1024, { coverUrl: "/media/core-image/1?v=fixture", coverFallbacks: ["/media/image/fixture-cover"] }),
  item(2, 2048),
  item(3, 4096, { actors: ["样本乙"], local: { library: 0, downloads: 1, marked: 0 } }),
  item(4, 8192, { pending: true }),
  item(5, 16384, { local: { library: 0, downloads: 0, marked: 0 } }),
  item(6, 32768, { links: [{ type: "magnet", url: "magnet:?xt=fixture6", size: 32768 }],
    local: { library: 1, downloads: 0, marked: 1 } })
];
const requests = [];
let routeSnapshot;
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://fixture");
  requests.push({ url, method: request.method });
  if (url.pathname === "/media/image/fixture-cover") {
    response.writeHead(200, { "Content-Type": "image/svg+xml" });
    return response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
  }
  if (routeSnapshot && (["/api/fanhao/ltx/sync", "/api/fanhao/ltx/sync/recent"].includes(url.pathname)
    || (url.pathname === "/api/fanhao/ltx" && url.searchParams.get("fixture") === "runtime"))) {
    return routeSnapshot(request, response, url);
  }
  if (url.pathname.startsWith("/api/")) {
    const payload = url.pathname === "/api/fanhao/ltx"
      ? { items, libraryChecked: true, downloadsChecked: true, fetchedAt: "2026-11-13T00:00:00.000Z" }
      : url.pathname === "/api/fanhao/ltx/local-media" ? { copies: localMedia.get(url.searchParams.get("code")) || [] }
      : url.pathname === "/api/fanhao/search" ? { works: [], total: 0 } : null;
    response.writeHead(payload ? 200 : 404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return response.end(JSON.stringify(payload || { error: "unexpected fixture endpoint" }));
  }
  const pathname = url.pathname === locationPath ? "/modules/fanhao/ltx/index.html" : url.pathname;
  const target = path.resolve(root, `.${pathname}`);
  if (!target.startsWith(`${root}${path.sep}`) || !statSync(target, { throwIfNoEntry: false })?.isFile()) {
    return response.writeHead(404).end();
  }
  const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
  response.writeHead(200, { "Content-Type": `${mime[path.extname(target)] || "application/octet-stream"}; charset=utf-8` });
  createReadStream(target).pipe(response);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
let temporary;
try {
  const executablePath = process.env.FANHAO_CHROME_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium", "/usr/bin/google-chrome"
  ].find(existsSync);
  assert.ok(executablePath, "Chrome or Chromium is required for the LTX filter views fixture");
  browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await context.route("**/*", (route) => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { writeText: async () => { throw new Error("fixture clipboard unavailable"); } }
    });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const filters = { q: "Focus", actor, status: "confirmed", local: "present", subtitle: "ltx-c", sort: "size", order: "asc" };
  const initialUrl = `${origin}${locationPath}?${new URLSearchParams({ ...filters, fixture: "preserved" })}`;
  const codes = () => page.locator("#grid .code").allTextContents();
  const waitCount = (count) => page.waitForFunction((expected) => document.querySelectorAll("#grid .code").length === expected, count);
  const openViews = () => page.getByRole("button", { name: "筛选视图", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "筛选视图" });
  const filterName = "待检查的本地中字";
  await page.goto(initialUrl);
  await waitCount(2);
  assert.deepEqual(await codes(), ["FIX-001", "FIX-002"]);
  await page.waitForFunction(() => document.querySelector('#grid img[alt="FIX-001 封面"]')?.naturalWidth === 1);
  assert.equal(requests.some(({ url }) => url.pathname === "/media/core-image/1"), true);
  assert.equal(await page.locator("#search").inputValue(), "Focus");
  assert.equal(await page.locator("#actorChip").textContent(), `${actor} ×`);
  assert.equal(await page.locator("#filter").inputValue(), "present");
  assert.equal(await page.locator("#subtitleFilter").inputValue(), "ltx-c");
  assert.equal(await page.getByRole("button", { name: "文件大小" }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#status button.confirmed").getAttribute("aria-pressed"), "true");

  await page.getByRole("button", { name: "文件大小" }).click();
  assert.deepEqual(await codes(), ["FIX-002", "FIX-001"]);
  await page.goBack();
  await page.waitForFunction(() => document.querySelector("#grid .code")?.textContent === "FIX-001");
  await page.reload();
  await waitCount(2);
  assert.deepEqual(await codes(), ["FIX-001", "FIX-002"]);

  await openViews();
  await dialog.getByLabel("视图名称").fill(filterName);
  await dialog.getByRole("button", { name: "保存当前筛选" }).click();
  await dialog.getByText(`已保存「${filterName}」。`).waitFor();
  assert.equal(await dialog.getByRole("button", { name: filterName, exact: true }).getAttribute("aria-current"), "true");
  await dialog.getByRole("button", { name: "复制当前筛选链接" }).click();
  const linkInput = dialog.getByLabel("当前筛选链接");
  await linkInput.waitFor();
  const copiedLink = await linkInput.inputValue();
  assert.deepEqual(Object.fromEntries(new URL(copiedLink).searchParams), filters);
  assert.equal(await linkInput.evaluate((input) => input.selectionEnd - input.selectionStart), copiedLink.length);
  await dialog.getByRole("button", { name: "重置当前筛选" }).click();
  await waitCount(items.length);
  assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), { fixture: "preserved" });
  await page.reload();
  await waitCount(items.length);
  await openViews();
  await dialog.getByRole("button", { name: filterName, exact: true }).click();
  await waitCount(2);
  assert.deepEqual(await codes(), ["FIX-001", "FIX-002"]);
  assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), { fixture: "preserved", ...filters });
  const localSearch = page.waitForResponse((response) => response.url().includes("/api/fanhao/search") && response.ok());
  await page.locator("#filter").selectOption("ltx-local");
  await waitCount(0);
  await localSearch;
  await page.goBack();
  await waitCount(2);

  const independentContext = await browser.newContext();
  await independentContext.route("**/*", (route) => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  const independent = await independentContext.newPage();
  await independent.goto(copiedLink);
  await independent.waitForFunction(() => document.querySelectorAll("#grid .code").length === 2);
  assert.deepEqual(await independent.locator("#grid .code").allTextContents(), ["FIX-001", "FIX-002"]);
  await independentContext.close();

  const resourcePage = await context.newPage();
  try {
    await resourcePage.setViewportSize({ width: 390, height: 800 });
    const primary = "ed2k://|file|FIX-001-9G.mp4|9663676416|00112233445566778899aabbccddeeff|/";
    const alternate = "ed2k://|file|FIX-001-LTX-C.mp4|6442450944|ffeeddccbbaa99887766554433221100|/";
    const magnet = "magnet:?xt=urn:btih:00112233445566778899aabbccddeeff00112233";
    const multiItem = item(1, 0, { links: [
      { type: "ed2k", url: primary, size: 9 * 1024 ** 3 },
      { type: "ed2k", url: alternate, size: 6 * 1024 ** 3, sizeMatch: true, subtitledLtx: true },
      { type: "magnet", url: magnet }
    ] });
    const singleItem = item(2, 4096);
    await resourcePage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) =>
      route.fulfill({ json: { items: [multiItem, singleItem], libraryChecked: true, downloadsChecked: true } }));
    await resourcePage.goto(`${origin}${locationPath}`);

    const multiCard = resourcePage.locator("#grid .card").filter({ has: resourcePage.getByRole("button", { name: "FIX-001", exact: true }) });
    const singleCard = resourcePage.locator("#grid .card").filter({ has: resourcePage.getByRole("button", { name: "FIX-002", exact: true }) });
    const firstLink = multiCard.locator(".copy-btn");
    await firstLink.waitFor();
    assert.deepEqual(await firstLink.evaluateAll((links) => links.map((link) => link.getAttribute("href"))), [primary]);
    await singleCard.locator(".copy-btn").waitFor();
    assert.equal(await singleCard.locator(".fanhao-link-count").count(), 0);

    const trigger = multiCard.getByRole("button", { name: "查看 FIX-001 的 3 条资源链接" });
    assert.equal((await trigger.textContent()).trim(), "3");
    const [firstBox, countBox] = await Promise.all([firstLink.boundingBox(), trigger.boundingBox()]);
    assert.ok(firstBox && countBox && Math.abs(firstBox.y - countBox.y) < 1 && countBox.x > firstBox.x,
      "the link and the resource count share a row on a narrow screen");
    await trigger.click();
    const dialog = resourcePage.locator("#resourceLinksDialog");
    await dialog.waitFor();
    const links = dialog.locator("#resourceLinksList .copy-btn");
    assert.deepEqual(await links.evaluateAll((nodes) => nodes.map((link) =>
      [link.getAttribute("href"), link.getAttribute("target")])), [[primary, "_blank"], [alternate, "_blank"], [magnet, "_blank"]]);
    assert.match(await links.nth(1).getAttribute("title"), /已有同体积文件/);
    assert.match(await links.nth(1).textContent(), /LTX-C/);
    assert.match(await dialog.locator("#resourceLinksList").textContent(), /FIX-001-LTX-C\.mp4/);
    assert.equal(await dialog.getByText("卡片默认", { exact: true }).isVisible(), true);
    assert.equal(await dialog.getByText("本地已有同体积文件", { exact: true }).isVisible(), true);

    await resourcePage.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await trigger.evaluate((button) => document.activeElement === button), true);
  } finally {
    await resourcePage.close();
  }

  await openViews();
  await dialog.getByRole("button", { name: `删除 ${filterName}` }).click();
  await dialog.getByText("此浏览器还没有保存筛选。").waitFor();
  await page.reload();
  await waitCount(2);
  await openViews();
  await dialog.getByText("此浏览器还没有保存筛选。").waitFor();
  await dialog.getByRole("button", { name: "关闭筛选视图" }).click();
  await page.locator("#actorChip").click();
  await waitCount(3);
  assert.equal(new URL(page.url()).searchParams.has("actor"), false);
  await page.locator("#status button.all").click();
  await waitCount(4);
  assert.equal(new URL(page.url()).searchParams.has("status"), false);
  await page.locator("#subtitleFilter").selectOption("all");
  await waitCount(5);
  assert.equal(new URL(page.url()).searchParams.has("subtitle"), false);
  await page.locator("#search").fill("no matches");
  await waitCount(0);
  assert.equal(new URL(page.url()).searchParams.get("q"), "no matches");
  await page.setViewportSize({ width: 390, height: 780 });
  await openViews();
  const bounds = await dialog.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  assert.equal(requests.some(({ method }) => method !== "GET"), false);
  assert.deepEqual(errors, []);
  await dialog.getByRole("button", { name: "关闭筛选视图" }).click();

  await page.locator("#search").fill("");
  const localFilter = page.locator("#filter");
  const waitForResolutions = () => page.waitForFunction(() => !document.querySelector("#results").textContent.includes("正在读取"));
  await localFilter.selectOption("unmarked-4k");
  await waitForResolutions();
  assert.deepEqual((await codes()).sort(), ["FIX-001", "FIX-003"]);
  assert.equal(new URL(page.url()).searchParams.get("local"), "unmarked-4k");
  const resolutionReads = requests.filter(({ url }) => url.pathname === "/api/fanhao/ltx/local-media");
  assert.deepEqual(resolutionReads.map(({ url }) => url.searchParams.get("code")).sort(), ["FIX-001", "FIX-002", "FIX-003", "FIX-004"]);
  await localFilter.selectOption("unmarked-non4k");
  assert.deepEqual((await codes()).sort(), ["FIX-002", "FIX-004"]);
  assert.equal(requests.filter(({ url }) => url.pathname === "/api/fanhao/ltx/local-media").length, resolutionReads.length);
  await page.goto(`${origin}${locationPath}?local=unmarked`);
  await waitCount(4);
  assert.deepEqual((await codes()).sort(), ["FIX-001", "FIX-002", "FIX-003", "FIX-004"]);
  assert.deepEqual(errors, []);

  const probeFailurePage = await context.newPage();
  try {
    let probeState = "busy";
    const fixtureProbe = (url) => url.origin === origin && url.pathname === "/api/fanhao/ltx/local-media"
      && url.searchParams.get("code") === "FIX-002";
    await probeFailurePage.route(fixtureProbe, (route) => {
      if (probeState === "busy") return route.fulfill({ status: 503, json: { error: "fixture probe busy" } });
      if (probeState === "missing") return route.fulfill({ json: { copies: [] } });
      if (probeState === "partial-hd" || probeState === "partial-4k") {
        const measured = probeState === "partial-4k" ? fourK : fullHd;
        return route.fulfill({ json: { copies: [measured, { width: null, height: null, probeBusy: true }] } });
      }
      return route.continue();
    });
    await probeFailurePage.goto(`${origin}${locationPath}?local=unmarked-non4k`);
    const rows = probeFailurePage.locator("#grid .code");
    const waitForProbes = () => probeFailurePage.waitForFunction(() => document.querySelector("#results").textContent.includes("部 ·")
      && !document.querySelector("#results").textContent.includes("正在读取"));
    await waitForProbes();
    assert.deepEqual(await rows.allTextContents(), ["FIX-004"], "a failed probe cannot confirm a non-4K item");
    assert.match(await probeFailurePage.locator("#results").textContent(), /1 部分辨率读取失败/);
    probeState = "missing";
    const noCopies = probeFailurePage.waitForResponse((response) => fixtureProbe(new URL(response.url())));
    await probeFailurePage.getByRole("button", { name: "重读本地状态" }).click();
    await noCopies;
    await waitForProbes();
    assert.deepEqual(await rows.allTextContents(), ["FIX-004"], "a vanished or unfinished copy cannot be classified as non-4K");
    assert.match(await probeFailurePage.locator("#results").textContent(), /1 部分辨率读取失败/);

    probeState = "ready";
    await probeFailurePage.getByRole("button", { name: "重读本地状态" }).click();
    await rows.filter({ hasText: "FIX-002" }).waitFor();
    await waitForProbes();
    assert.deepEqual(await rows.allTextContents(), ["FIX-002", "FIX-004"]);
    assert.doesNotMatch(await probeFailurePage.locator("#results").textContent(), /分辨率读取失败/);

    const reload = probeFailurePage.getByRole("button", { name: "重读本地状态" });
    probeState = "partial-hd";
    const partialMedia = probeFailurePage.waitForResponse((response) => fixtureProbe(new URL(response.url())));
    await reload.click();
    assert.equal(new URL((await partialMedia).url()).searchParams.get("partial"), "1");
    await waitForProbes();
    assert.deepEqual(await rows.allTextContents(), ["FIX-004"], "another busy copy can still be 4K");
    assert.match(await probeFailurePage.locator("#results").textContent(), /1 部分辨率读取失败/);

    probeState = "partial-4k";
    await probeFailurePage.locator("#filter").selectOption("unmarked-4k");
    await reload.click();
    await rows.filter({ hasText: "FIX-002" }).waitFor();
    await waitForProbes();
    assert.deepEqual(await rows.allTextContents(), ["FIX-001", "FIX-002", "FIX-003"]);
    assert.doesNotMatch(await probeFailurePage.locator("#results").textContent(), /分辨率读取失败/);
  } finally {
    await probeFailurePage.close();
  }

  const probeRefreshPage = await context.newPage();
  probeRefreshPage.setDefaultTimeout(5000);
  try {
    await probeRefreshPage.addInitScript((fourK) => {
      const fetch = window.fetch.bind(window);
      const oldProbes = [];
      let refreshed = false;
      let refreshAttempts = 0;
      const finishOldProbes = Promise.withResolvers();
      const finishRefreshedProbe = Promise.withResolvers();
      window.fixtureMediaRefresh = {
        oldProbes,
        finishOldProbes: finishOldProbes.resolve,
        finishRefreshedProbe: finishRefreshedProbe.resolve
      };
      window.fetch = async (input, options) => {
        const url = new URL(input, location.href);
        if (url.pathname === "/api/fanhao/ltx" && url.searchParams.get("refresh") === "1") {
          if (++refreshAttempts === 1) return Response.json({ error: "fixture reload unavailable" }, { status: 503 });
          refreshed = true;
        }
        if (url.pathname === "/api/fanhao/ltx/local-media") {
          if (!refreshed) {
            oldProbes.push(options?.signal);
            await finishOldProbes.promise;
            return Response.json({ copies: [fourK] });
          }
          if (url.searchParams.get("code") === "FIX-003") await finishRefreshedProbe.promise;
        }
        return fetch(input, options);
      };
    }, fourK);
    await probeRefreshPage.goto(`${origin}${locationPath}?local=unmarked-4k`);
    await probeRefreshPage.waitForFunction(() => window.fixtureMediaRefresh.oldProbes.length === 3);
    const reload = probeRefreshPage.getByRole("button", { name: "重读本地状态" });
    await reload.click();
    await probeRefreshPage.locator("#feedback").getByText("fixture reload unavailable").waitFor();
    assert.equal(await probeRefreshPage.evaluate(() => window.fixtureMediaRefresh.oldProbes
      .every((signal) => signal?.aborted === false)), true, "a failed reload should preserve active probes");

    await reload.click();

    const results = probeRefreshPage.locator("#results");
    await results.getByText(/^1 部 ·.*正在读取 1 部/).waitFor();
    const codes = () => probeRefreshPage.locator("#grid .code").allTextContents();
    assert.deepEqual(await codes(), ["FIX-001"]);
    assert.equal(await probeRefreshPage.evaluate(() => window.fixtureMediaRefresh.oldProbes
      .every((signal) => signal?.aborted === true)), true, "a successful reload should cancel all obsolete probes");

    await probeRefreshPage.evaluate(async () => {
      window.fixtureMediaRefresh.finishOldProbes();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.deepEqual(await codes(), ["FIX-001"], "responses returned after abort should leave the current results intact");
    await probeRefreshPage.evaluate(() => window.fixtureMediaRefresh.finishRefreshedProbe());
    await results.getByText(/^2 部 ·/).waitFor();
    assert.deepEqual(await codes(), ["FIX-001", "FIX-003"]);
  } finally {
    await probeRefreshPage.close();
  }

  const probeSelectionPage = await context.newPage();
  probeSelectionPage.setDefaultTimeout(5000);
  try {
    await probeSelectionPage.addInitScript(({ fullHd, fourK }) => {
      const fetch = window.fetch.bind(window);
      const held = new Map();
      window.fixtureSelectionProbes = held;
      window.fetch = (input, options) => {
        const url = new URL(input, location.href);
        const code = url.searchParams.get("code");
        if (url.pathname !== "/api/fanhao/ltx/local-media" || !["FIX-001", "FIX-002", "FIX-003"].includes(code)) {
          return fetch(input, options);
        }
        const requests = held.get(code) || [];
        const gate = Promise.withResolvers();
        const copies = [requests.length ? fourK : fullHd];
        requests.push({ signal: options?.signal, release: () => gate.resolve(Response.json({ copies })) });
        held.set(code, requests);
        return gate.promise;
      };
    }, { fullHd, fourK });
    await probeSelectionPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => route.fulfill({
      json: { items: [1, 2, 3, 6].map((index) => item(index, 1024, { title: index === 6 ? "Second selection" : "First selection" })),
        libraryChecked: true, downloadsChecked: true }
    }));
    await probeSelectionPage.goto(`${origin}${locationPath}?local=unmarked-4k&q=First%20selection`);
    await probeSelectionPage.waitForFunction(() => window.fixtureSelectionProbes.size === 3);
    await probeSelectionPage.locator("#search").fill("FIX-001");
    await probeSelectionPage.locator("#results").getByText(/正在读取 1 部/).waitFor();
    assert.deepEqual(await probeSelectionPage.evaluate(() => [...window.fixtureSelectionProbes].map(([code, [old]]) =>
      [code, old.signal?.aborted]).sort()), [["FIX-001", false], ["FIX-002", true], ["FIX-003", true]],
      "narrowing the search should preserve the probe that still matches");

    const currentRead = probeSelectionPage.waitForRequest((request) => new URL(request.url()).searchParams.get("code") === "FIX-006");
    await probeSelectionPage.locator("#search").fill("Second selection");
    await currentRead;
    const codes = probeSelectionPage.locator("#grid .code");
    await codes.filter({ hasText: /^FIX-006$/ }).waitFor();
    assert.equal(await probeSelectionPage.evaluate(() => [...window.fixtureSelectionProbes.values()]
      .every(([old]) => old.signal?.aborted === true)), true, "a changed selection should free all obsolete probe slots");

    await probeSelectionPage.locator("#search").fill("First selection");
    await probeSelectionPage.waitForFunction(() => [...window.fixtureSelectionProbes.values()].every((entries) => entries.length === 2));
    await probeSelectionPage.evaluate(async () => {
      for (const [old] of window.fixtureSelectionProbes.values()) old.release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.match(await probeSelectionPage.locator("#results").textContent(), /正在读取 3 部/);
    await probeSelectionPage.evaluate(() => {
      for (const [, current] of window.fixtureSelectionProbes.values()) current.release();
    });
    await probeSelectionPage.locator("#results").getByText(/^3 部 ·/).waitFor();
    assert.deepEqual(await codes.allTextContents(), ["FIX-001", "FIX-002", "FIX-003"]);
  } finally {
    await probeSelectionPage.close();
  }

  const copyLabelsPage = await context.newPage();
  copyLabelsPage.setDefaultTimeout(5000);
  const releaseCopyLabels = Promise.withResolvers();
  try {
    const regular = { source: "library", size: 1024, marked: true, ltxLocal: false };
    const generated = { source: "library", size: 1024, marked: true, ltxLocal: true };
    const unmarked = { source: "download", size: 512, marked: false, ltxLocal: false };
    const copies = [regular, generated, unmarked];
    await copyLabelsPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => route.fulfill({
      json: { items: [item(21, 1024, { local: { library: 2, downloads: 1, marked: 2, ltxLocal: 1, copies } })],
        libraryChecked: true, downloadsChecked: true }
    }));
    await copyLabelsPage.route(`${origin}/api/fanhao/ltx/local-media?**`, async (route) => {
      await releaseCopyLabels.promise;
      return route.fulfill({ json: { copies: [{ ...generated, ...fourK }, { ...unmarked, probeBusy: true }, { ...regular, ...fullHd }] } });
    });
    await copyLabelsPage.goto(`${origin}${locationPath}?local=ltx-local`);
    const rows = copyLabelsPage.locator("#grid .fanhao-local-media > div");
    await rows.first().waitFor();
    const labels = rows.locator(".fanhao-local-marker");
    assert.deepEqual(await labels.allTextContents(), ["LTX", "LTX 本地"], "show known editions while probes are pending");

    releaseCopyLabels.resolve();
    await rows.filter({ hasText: "1920×1080" }).waitFor();
    assert.deepEqual(await rows.filter({ hasText: "3840×2160" }).locator(".fanhao-local-marker").allTextContents(), ["LTX 本地"]);
    assert.deepEqual(await rows.filter({ hasText: "1920×1080" }).locator(".fanhao-local-marker").allTextContents(), ["LTX"]);
    assert.equal(await rows.filter({ hasText: "分辨率检测繁忙" }).locator(".fanhao-local-marker").count(), 0);
  } finally {
    releaseCopyLabels.resolve();
    await copyLabelsPage.close();
  }

  const batchPage = await context.newPage();
  batchPage.setDefaultTimeout(5000);
  const finishBatchProbes = Promise.withResolvers();
  const finishExcludedProbes = Promise.withResolvers();
  try {
    const batchItems = [1, 2, 3, 4, 5, 6].map((number) => item(number, 1024, {
      actors: [number === 4 ? "样本乙" : actor],
      ...(number === 5 ? { links: [] } : {}),
      ...(number === 6 ? { links: [{ type: "magnet", url: "magnet:?xt=fixture-matched", size: 512, sizeMatch: true },
        { type: "magnet", url: "magnet:?xt=fixture-larger", size: 2048 }] } : {}),
      local: { library: 1, downloads: 0, marked: 0, copies: [{ source: "library", size: 512 }] }
    }));
    let refreshingBatch = false;
    await batchPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
      refreshingBatch = new URL(route.request().url()).searchParams.get("refresh") === "1";
      const items = refreshingBatch ? [...batchItems.slice(3), ...batchItems.slice(0, 3)] : batchItems;
      return route.fulfill({ json: { items, libraryChecked: true, downloadsChecked: true } });
    });
    await batchPage.route(`${origin}/api/fanhao/ltx/local-media?**`, async (route) => {
      const code = new URL(route.request().url()).searchParams.get("code");
      if (refreshingBatch && ["FIX-004", "FIX-005", "FIX-006"].includes(code)) await finishExcludedProbes.promise;
      if (refreshingBatch && ["FIX-002", "FIX-003"].includes(code)) await finishBatchProbes.promise;
      if (refreshingBatch && code === "FIX-003") return route.fulfill({ status: 503, json: { error: "fixture probe busy" } });
      return route.fulfill({ json: { copies: [{ source: "library", size: 512, ...fourK }] } });
    });
    await batchPage.goto(`${origin}${locationPath}?${new URLSearchParams({ local: "unmarked-4k", actor })}`);
    const results = batchPage.locator("#results");
    await results.getByText(/^5 部 ·/).waitFor();
    await batchPage.getByRole("button", { name: /批量操作/ }).click();
    await results.getByText(/^1 部 ·/).waitFor();
    const batchDialog = batchPage.getByRole("dialog", { name: "批量操作" });
    const addLinks = batchDialog.getByRole("button", { name: /逐条添加/ });
    assert.equal(await addLinks.isEnabled(), false, "a partial result must not start a batch while more matches are pending");
    await batchDialog.locator("#batchSummary").getByText(/正在读取当前筛选/).waitFor();
    const mode = batchDialog.locator("#batchMode");
    await mode.selectOption("missing");
    await batchDialog.locator("#batchSummary").getByText(/可添加 0 条/).waitFor();
    assert.equal(await addLinks.isDisabled(), true);
    await mode.selectOption("unmarked");
    finishBatchProbes.resolve();
    await batchDialog.getByRole("button", { name: "逐条添加 2 条" }).waitFor();
    assert.equal(await addLinks.isEnabled(), true, "irrelevant or already size-matched items must not hold up the confirmed batch");
    assert.deepEqual(await batchDialog.locator("#batchList strong").allTextContents(), ["FIX-001", "FIX-002"]);
    assert.match(await batchDialog.locator("#batchSummary").textContent(), /1 部作品的分辨率读取失败，未纳入本批/);
    await mode.selectOption("larger");
    await batchDialog.locator("#batchSummary").getByText(/正在读取当前筛选/).waitFor();
    assert.equal(await addLinks.isDisabled(), true, "a larger alternative now makes the held item relevant");
    finishExcludedProbes.resolve();
    await batchDialog.getByRole("button", { name: "逐条添加 3 条" }).waitFor();
    assert.deepEqual(await batchDialog.locator("#batchList strong").allTextContents(), ["FIX-001", "FIX-002", "FIX-006"]);
  } finally {
    finishBatchProbes.resolve();
    finishExcludedProbes.resolve();
    await batchPage.close();
  }

  const batchModePage = await context.newPage();
  batchModePage.setDefaultTimeout(5000);
  const releaseDeferredBatchProbes = Promise.withResolvers();
  try {
    const local = { library: 1, downloads: 0, marked: 0, copies: [{ source: "library", size: 512 }] };
    const batchItems = [
      item(1, 1024, { local }),
      item(2, 1024, { local, actors: ["样本乙"] }),
      item(3, 1024, { local, actors: ["样本乙"] }),
      item(4, 1024, { local, actors: ["样本乙"] }),
      item(5, 2048, { local, links: [
        { type: "magnet", url: "magnet:?xt=matched-copy", size: 512, sizeMatch: true },
        { type: "magnet", url: "magnet:?xt=larger-copy", size: 2048 }
      ] }),
      item(6, 1024, { local, links: [] })
    ];
    const deferredCodes = ["FIX-002", "FIX-003", "FIX-004"];
    let refreshed = false;
    await batchModePage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
      refreshed = new URL(route.request().url()).searchParams.get("refresh") === "1";
      return route.fulfill({ json: { items: batchItems, libraryChecked: true, downloadsChecked: true } });
    });
    await batchModePage.route(`${origin}/api/fanhao/ltx/local-media?**`, async (route) => {
      const code = new URL(route.request().url()).searchParams.get("code");
      if (refreshed && deferredCodes.includes(code)) await releaseDeferredBatchProbes.promise;
      return route.fulfill({ json: { copies: [{ ...local.copies[0], ...fourK }] } });
    });
    const requestFor = (code) => batchModePage.waitForRequest((request) =>
      new URL(request.url()).pathname === "/api/fanhao/ltx/local-media" && new URL(request.url()).searchParams.get("code") === code);
    await batchModePage.goto(`${origin}${locationPath}?${new URLSearchParams({ local: "unmarked-4k", actor })}`);
    await batchModePage.locator("#results").getByText(/^3 部 ·/).waitFor();
    const deferredRequests = Promise.all(deferredCodes.map(requestFor));
    await batchModePage.getByRole("button", { name: /批量操作/ }).click();
    const dialog = batchModePage.getByRole("dialog", { name: "批量操作" });
    await dialog.getByRole("button", { name: "逐条添加 1 条" }).waitFor();
    await deferredRequests;

    const largerCopy = requestFor("FIX-005");
    await dialog.locator("#batchMode").selectOption("larger");
    await largerCopy;
    await dialog.getByRole("button", { name: "逐条添加 2 条" }).waitFor();
    assert.deepEqual(await dialog.locator("#batchList strong").allTextContents(), ["FIX-001", "FIX-005"]);

    const mainCopy = requestFor("FIX-006");
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await mainCopy;
    await batchModePage.locator("#grid .code").filter({ hasText: /^FIX-006$/ }).waitFor();
  } finally {
    releaseDeferredBatchProbes.resolve();
    await batchModePage.close();
  }

  const batchRefreshPage = await context.newPage();
  const releaseBatchRefresh = Promise.withResolvers();
  try {
    const local = { library: 1, downloads: 0, marked: 0, copies: [{ source: "library", size: 512 }] };
    let batchRefreshes = 0;
    await batchRefreshPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      const refresh = new URL(route.request().url()).searchParams.get("refresh") === "1";
      if (refresh) {
        batchRefreshes++;
        await releaseBatchRefresh.promise;
      }
      const items = [item(refresh ? 2 : 1, 1024, { local })];
      return route.fulfill({ json: { items, libraryChecked: true, downloadsChecked: true } });
    });
    await batchRefreshPage.goto(`${origin}${locationPath}`);
    await batchRefreshPage.locator("#grid .code").getByText("FIX-001").waitFor();
    const refreshing = batchRefreshPage.waitForRequest((request) =>
      new URL(request.url()).pathname === "/api/fanhao/ltx" && new URL(request.url()).searchParams.get("refresh") === "1");
    await batchRefreshPage.getByRole("button", { name: "重读本地状态" }).click();
    await refreshing;
    await batchRefreshPage.getByRole("button", { name: /批量操作/ }).click();
    const dialog = batchRefreshPage.getByRole("dialog", { name: "批量操作" });
    assert.equal(await dialog.locator("#batchSummary").textContent(), "正在重读本地状态…", "the dialog should wait for the active refresh");
    assert.equal(await dialog.getByRole("button", { name: /逐条添加/ }).isDisabled(), true);
    releaseBatchRefresh.resolve();
    await dialog.getByRole("button", { name: "逐条添加 1 条" }).waitFor();
    assert.deepEqual(await dialog.locator("#batchList strong").allTextContents(), ["FIX-002"]);
    assert.equal(batchRefreshes, 1, "opening the dialog shares the active catalog refresh");
  } finally {
    releaseBatchRefresh.resolve();
    await batchRefreshPage.close();
  }

  const batchClipboardPage = await context.newPage();
  batchClipboardPage.setDefaultTimeout(5000);
  try {
    const local = { library: 1, downloads: 0, marked: 0, copies: [{ source: "library", size: 512 }] };
    await batchClipboardPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => route.fulfill({
      json: { items: [1, 2].map((index) => item(index, 1024, { local })), libraryChecked: true, downloadsChecked: true }
    }));
    await batchClipboardPage.goto(`${origin}${locationPath}`);
    await batchClipboardPage.evaluate(() => {
      const writes = [];
      const firstWrite = Promise.withResolvers();
      let focused = true;
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => focused });
      navigator.clipboard.writeText = async (value) => {
        writes.push(value);
        if (writes.length === 1) await firstWrite.promise;
      };
      window.fixtureBatchClipboard = { writes, release: firstWrite.resolve, focus(value) {
        focused = value;
        window.dispatchEvent(new Event(value ? "focus" : "blur"));
      } };
    });
    await batchClipboardPage.getByRole("button", { name: /批量操作/ }).click();
    const dialog = batchClipboardPage.getByRole("dialog", { name: "批量操作" });
    await dialog.getByRole("button", { name: "逐条添加 2 条" }).click();
    await batchClipboardPage.waitForFunction(() => window.fixtureBatchClipboard.writes.length === 1);

    await batchClipboardPage.evaluate(() => {
      const clipboard = window.fixtureBatchClipboard;
      clipboard.focus(false);
      clipboard.focus(true);
      clipboard.release();
    });

    const status = dialog.locator("#batchStatus");
    await status.getByText(/已写入剪贴板 \d\/2 条。/).waitFor();
    assert.match(await status.textContent(), /已写入剪贴板 1\/2 条。页面失去焦点/);
    assert.deepEqual(await batchClipboardPage.evaluate(() => window.fixtureBatchClipboard.writes), ["magnet:?xt=fixture1"]);
    await dialog.getByRole("button", { name: "逐条添加 1 条" }).click();
    await dialog.locator("#batchStatus").getByText(/已写入剪贴板 1\/1 条。请在 115 查看/).waitFor();
    assert.deepEqual(await batchClipboardPage.evaluate(() => window.fixtureBatchClipboard.writes),
      ["magnet:?xt=fixture1", "magnet:?xt=fixture2"]);
  } finally {
    await batchClipboardPage.close();
  }

  const actorItems = Array.from({ length: 96 }, (_, index) => {
    const number = index + 1;
    return item(number, 1024, {
      actors: [`人物${String(number).padStart(3, "0")}`],
      addedAt: Date.UTC(2026, 10, 14) - number,
      coverUrl: `/media/image/fixture-${number}`,
      local: { library: 0, downloads: 0, marked: 0 }
    });
  });
  const actorPage = await context.newPage();
  const legacyCatalogReads = [];
  await actorPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
    legacyCatalogReads.push(new URL(route.request().url()).searchParams.get("preview"));
    return route.fulfill({
      json: { items: actorItems, libraryChecked: true, downloadsChecked: true, fetchedAt: "2026-11-14T00:00:00.000Z" }
    });
  });
  const coverRequests = new Set();
  await actorPage.route(`${origin}/media/image/fixture-*`, (route) => {
    coverRequests.add(new URL(route.request().url()).pathname);
    return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' });
  });
  await actorPage.goto(`${origin}${locationPath}?sort=recent`);
  await actorPage.getByText("96 人", { exact: true }).waitFor();
  assert.deepEqual(legacyCatalogReads, ["recent"]);
  const cards = actorPage.locator("#grid .card");
  const initialCardCount = await cards.count();
  assert.ok(initialCardCount > 1 && initialCardCount <= 20);
  await actorPage.waitForFunction(() => document.querySelector("#grid .card img")?.naturalWidth === 1);
  assert.ok(coverRequests.size > 0 && coverRequests.size < initialCardCount);
  const distantCover = `/media/image/fixture-${initialCardCount}`;
  assert.ok(!coverRequests.has(distantCover));
  const loadedDistantCover = actorPage.waitForResponse((response) => new URL(response.url()).pathname === distantCover && response.ok());
  await cards.nth(initialCardCount - 1).scrollIntoViewIfNeeded();
  await loadedDistantCover;
  if (await cards.count() === initialCardCount) await actorPage.locator("#sentinel").scrollIntoViewIfNeeded();
  await actorPage.waitForFunction((initialCount) => document.querySelectorAll("#grid .card").length > initialCount, initialCardCount);
  await actorPage.evaluate(() => window.scrollTo(0, 0));
  const actors = actorPage.locator("#actors .actor");
  const initialActorCount = await actors.count();
  assert.ok(initialActorCount > 1 && initialActorCount < actorItems.length + 1);
  const firstActor = await actors.nth(1).elementHandle();
  await actorPage.getByRole("button", { name: "最近收录", exact: true }).click();
  await actorPage.waitForFunction(() => document.querySelector("#grid .code")?.textContent === "FIX-096");
  assert.equal(await firstActor.evaluate((row) => row === document.querySelectorAll("#actors .actor")[1]), true);
  const actorList = actorPage.locator("#actors");
  const distantActor = actorList.getByRole("button", { name: /人物096/ });
  assert.equal(await distantActor.count(), 0);
  const actorSearch = actorPage.locator("#actorSearch");
  await actorSearch.fill("人物096");
  await distantActor.click();
  assert.equal(new URL(actorPage.url()).searchParams.get("actor"), "人物096");
  assert.deepEqual(await actorPage.locator("#grid .code").allTextContents(), ["FIX-096"]);
  await actorPage.locator("#actorChip").click();
  await actorSearch.fill("");
  await actorPage.getByText("96 人", { exact: true }).waitFor();
  await actorList.evaluate((list) => { list.scrollTop = list.scrollHeight; });
  await actorPage.waitForFunction((initialCount) => document.querySelectorAll("#actors .actor").length > initialCount, initialActorCount);
  await actorPage.close();

  const resolutionPage = await context.newPage();
  const nextResolutions = Promise.withResolvers();
  const firstResolution = Promise.withResolvers();
  const reloadedResolutions = Promise.withResolvers();
  const lateReloadedResolution = Promise.withResolvers();
  const otherActorResolutions = Promise.withResolvers();
  const releaseSavedAnchor = Promise.withResolvers();
  let reloadingResolutions = false;
  let heldAnchorCode;
  try {
    const indices = [...Array.from({ length: 64 }, (_, index) => index + 2), 1];
    const resolutionItems = indices.map((number) => item(number, 1024, {
      addedAt: Date.UTC(2026, 10, 14) - number,
      local: { library: 1, downloads: 0, marked: 0, copies: [{ source: "library", size: 512 }] }
    }));
    const otherActorItems = [66, 67, 68].map((number) => item(number, 1024, {
      actors: ["样本乙"], local: { library: 1, downloads: 0, marked: 0, copies: [{ source: "library", size: 512 }] }
    }));
    await resolutionPage.route(`${origin}/api/fanhao/ltx`, (route) => route.fulfill({
      json: { items: reloadingResolutions ? [...otherActorItems, ...resolutionItems] : resolutionItems,
        libraryChecked: true, downloadsChecked: true }
    }));
    await resolutionPage.route(`${origin}/api/fanhao/ltx/local-media?**`, async (route) => {
      const code = new URL(route.request().url()).searchParams.get("code");
      if (reloadingResolutions) {
        await reloadedResolutions.promise;
        if (code === "FIX-001") await lateReloadedResolution.promise;
        if (code === heldAnchorCode) await releaseSavedAnchor.promise;
      }
      if (Number(code.slice(4)) > 65) {
        await otherActorResolutions.promise;
        if (code === "FIX-068") return route.fulfill({ status: 503, json: { error: "other actor probe busy" } });
      }
      if (code === "FIX-001") await firstResolution.promise;
      if (Number(code.slice(4)) > 61) await nextResolutions.promise;
      return route.fulfill({ json: { copies: [{ source: "library", size: 512, ...fourK }] } });
    });
    const resolved = (count) => resolutionPage.locator("#results").getByText(`${count} 部 ·`, { exact: false }).waitFor();
    await resolutionPage.goto(`${origin}${locationPath}?${new URLSearchParams({ sort: "recent", local: "unmarked-4k", actor })}`);
    await resolved(60);
    const resolutionCards = resolutionPage.locator("#grid .card");
    await resolutionPage.locator("#loadMore").evaluate((button) => {
      button.click();
      button.click();
    });
    assert.equal(await resolutionCards.count(), 60);
    const retainedCode = await resolutionCards.first().locator(".code").elementHandle();
    await retainedCode.evaluate((button) => {
      button.focus({ preventScroll: true });
      window.fixtureCardChanges = [];
      const observer = new MutationObserver((changes) => {
        for (const change of changes) window.fixtureCardChanges.push([change.addedNodes.length, change.removedNodes.length]);
      });
      observer.observe(button.closest("#grid"), { childList: true });
    });
    nextResolutions.resolve();
    await resolved(64);
    assert.deepEqual(await resolutionPage.evaluate(() => window.fixtureCardChanges), []);
    assert.equal(await resolutionPage.locator("#loadMore").isVisible(), true);
    firstResolution.resolve();
    await resolved(65);
    assert.equal(await resolutionCards.count(), 60);
    assert.equal(await resolutionCards.first().locator(".code").textContent(), "FIX-001");
    assert.equal(await retainedCode.evaluate((button) => button.isConnected && button === document.activeElement), true);
    assert.deepEqual(await resolutionPage.evaluate(() => window.fixtureCardChanges.toSorted()),
      [[0, 1], [1, 0]]);

    const cardFor = (code) => resolutionCards.filter({ has: resolutionPage.getByRole("button", { name: code, exact: true }) });
    const centerCard = (code) => cardFor(code).evaluate((card) => card.scrollIntoView({ block: "center", behavior: "instant" }));
    const visibleAnchor = () => resolutionCards.evaluateAll((cards) => {
      const header = document.querySelector(".header").getBoundingClientRect().bottom;
      const card = cards.find((candidate) => candidate.getBoundingClientRect().bottom > header);
      return { code: card.querySelector(".code").textContent, top: card.getBoundingClientRect().top };
    });
    const checkAnchor = async ({ code, top }) =>
      assert.ok(Math.abs(await cardFor(code).evaluate((card) => card.getBoundingClientRect().top) - top) <= 2);
    await centerCard("FIX-042");
    const anchor = await visibleAnchor();
    assert.ok(await resolutionPage.evaluate(() => window.scrollY) > 1000);
    reloadingResolutions = true;
    await resolutionPage.reload();
    await resolutionPage.locator("#results").getByText(/正在读取 65 部的分辨率/).waitFor();
    assert.equal(await resolutionCards.count(), 0);
    reloadedResolutions.resolve();
    await resolved(64);
    assert.match(await resolutionPage.locator("#results").textContent(), /正在读取 1 部/);
    assert.ok(await resolutionCards.count() >= 60, "the saved list depth should return while another selected probe is pending");
    await checkAnchor(anchor);

    await centerCard("FIX-053");
    const newAnchor = await visibleAnchor();
    assert.notEqual(newAnchor.code, anchor.code);
    lateReloadedResolution.resolve();
    await resolved(65);
    await checkAnchor(newAnchor);
    otherActorResolutions.resolve();
    await resolutionPage.locator("#actors").getByText("样本乙", { exact: true }).waitFor({ state: "attached" });
    assert.doesNotMatch(await resolutionPage.locator("#results").textContent(), /正在读取|分辨率读取失败/);
    await checkAnchor(newAnchor);

    heldAnchorCode = newAnchor.code;
    const savedTop = await resolutionPage.evaluate(() => window.scrollY);
    const positionKey = new URLSearchParams({ actor, local: "unmarked-4k", sort: "recent" }).toString();
    await resolutionPage.addInitScript(({ key, anchor, top }) => {
      sessionStorage.setItem("fanhao.ltx.positions", JSON.stringify([[key, {
        code: anchor.code, offset: anchor.top, top, shown: 60
      }]]));
    }, { key: positionKey, anchor: newAnchor, top: savedTop });
    await resolutionPage.reload();
    await resolved(64);
    assert.equal(await cardFor(heldAnchorCode).count(), 0, "the stored anchor has not arrived");
    await resolutionPage.mouse.move(800, 500);
    await resolutionPage.mouse.wheel(0, 750);
    await resolutionPage.waitForFunction(() => window.scrollY > 300);
    assert.ok(await resolutionPage.evaluate(() => window.scrollY) < savedTop - 500, "the user has moved to an earlier part of the partial list");
    const browsedAnchor = await visibleAnchor();
    assert.notEqual(browsedAnchor.code, heldAnchorCode);
    releaseSavedAnchor.resolve();
    await resolved(65);
    await checkAnchor(browsedAnchor);
  } finally {
    nextResolutions.resolve();
    firstResolution.resolve();
    reloadedResolutions.resolve();
    lateReloadedResolution.resolve();
    otherActorResolutions.resolve();
    releaseSavedAnchor.resolve();
    await resolutionPage.close();
  }

  const localScrollPage = await context.newPage();
  const localLibrary = Promise.withResolvers();
  try {
    const works = Array.from({ length: 44 }, (_, index) => ({ id: `LOCAL-${String(index + 1).padStart(3, "0")}` }));
    await localScrollPage.addInitScript(() => {
      sessionStorage.setItem("fanhao.ltx.positions", JSON.stringify([
        ["local=ltx-local", { code: "LOCAL-032", offset: 180, shown: 40, top: 1000 }]
      ]));
    });
    await localScrollPage.route(`${origin}/api/fanhao/search?**`, async (route) => {
      await localLibrary.promise;
      const params = new URL(route.request().url()).searchParams;
      const offset = Number(params.get("offset"));
      const limit = Number(params.get("limit"));
      return route.fulfill({ json: { works: works.slice(offset, offset + limit), total: works.length } });
    });
    await localScrollPage.route(`${origin}/api/works/*`, (route) => {
      const code = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({ json: { work: {
        title: code, infoSummary: { code },
        traits: { flags: { hasSidecar: ["LOCAL-032", "LOCAL-033"].includes(code), hasChineseSidecar: code === "LOCAL-032" } },
        videos: [{ name: `${code} [LTX 本地].mp4`, id: code, size: 512 }]
      } } });
    });
    await localScrollPage.route(`${origin}/api/playinfo/*`, (route) => route.fulfill({ json: fullHd }));
    await localScrollPage.goto(`${origin}${locationPath}?local=ltx-local`);
    await localScrollPage.locator("#results").getByText(/正在读取本机馆藏/).waitFor();
    assert.equal(await localScrollPage.locator("#empty").isVisible(), false);
    localLibrary.resolve();
    const localAnchor = localScrollPage.locator("#grid .card").filter({
      has: localScrollPage.getByRole("button", { name: "LOCAL-032", exact: true })
    });
    await localAnchor.waitFor();
    const restoredTop = await localAnchor.evaluate((card) => card.getBoundingClientRect().top);
    assert.ok(Math.abs(restoredTop - 180) <= 2, "Local-only results should restore the saved anchor when library reads finish");
    assert.ok((await localScrollPage.locator("#grid .card").count()) >= 40);
    await localScrollPage.locator("#subtitleFilter").selectOption("available");
    assert.deepEqual(await localScrollPage.locator("#grid .code").allTextContents(), ["LOCAL-032"]);
    await localScrollPage.locator("#subtitleFilter").selectOption("ltx-c");
    assert.deepEqual(await localScrollPage.locator("#grid .code").allTextContents(), []);
  } finally {
    localLibrary.resolve();
    await localScrollPage.close();
  }

  const localOnlyPage = await context.newPage();
  localOnlyPage.setDefaultTimeout(5000);
  const releaseMissingSnapshot = Promise.withResolvers();
  try {
    const missingSnapshot = "尚无 LTX 本地快照，请点击「更新目录」。";
    let indexedCode = "LOCAL-061";
    let copyRevision = "first";
    let failLocalSearch = false;
    let localSearches = 0;
    await localOnlyPage.addInitScript(() => {
      const fetch = window.fetch.bind(window);
      window.fetch = (input, options) => {
        if (!String(input).startsWith("/api/playinfo/") || !String(input).endsWith("-held")) return fetch(input, options);
        const heldRead = Promise.withResolvers();
        window.fixtureHeldLibraryProbe = { signal: options?.signal, resolve: heldRead.resolve };
        return heldRead.promise;
      };
    });
    await localOnlyPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      await releaseMissingSnapshot.promise;
      return route.fulfill({ status: 503, json: { error: missingSnapshot } });
    });
    await localOnlyPage.route(`${origin}/api/fanhao/search?**`, (route) => {
      localSearches++;
      if (failLocalSearch) return route.fulfill({ status: 503, json: { error: "fixture unavailable" } });
      return route.fulfill({ json: { works: [{ id: "LOCAL-060" }, { id: indexedCode }], total: 2 } });
    });
    await localOnlyPage.route(`${origin}/api/works/*`, (route) => {
      const code = new URL(route.request().url()).pathname.split("/").at(-1);
      if (code === "LOCAL-060") return route.fulfill({ status: 404, json: { error: "work no longer in index" } });
      return route.fulfill({ json: { work: { title: code, infoSummary: { code },
        videos: [{ name: `${code} [LTX 本地].mp4`, id: `${code}-${copyRevision}`, size: 512 }] } } });
    });
    await localOnlyPage.route(`${origin}/api/playinfo/*`, (route) => {
      const video = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({ json: video.endsWith("-first") ? fullHd : fourK });
    });

    await localOnlyPage.goto(`${origin}${locationPath}?local=ltx-local`);
    const cards = localOnlyPage.locator("#grid .code");
    await cards.filter({ hasText: indexedCode }).waitFor();
    assert.equal(localSearches, 1, "the local index should render while the snapshot is still pending");
    releaseMissingSnapshot.resolve();
    await localOnlyPage.locator("#feedback").getByText(missingSnapshot).waitFor();
    assert.equal(localSearches, 1, "the unavailable snapshot should not start another local index read");

    const reloadLocal = localOnlyPage.getByRole("button", { name: "重读本地状态" });
    const media = localOnlyPage.locator("#grid .fanhao-local-media");
    await media.getByText(/1920×1080/).waitFor();
    copyRevision = "replacement";
    await reloadLocal.click();
    await media.getByText(/3840×2160/).waitFor();
    assert.deepEqual(await cards.allTextContents(), ["LOCAL-061"], "the same code should display the replacement video");

    copyRevision = "held";
    await reloadLocal.click();
    await localOnlyPage.waitForFunction(() => Boolean(window.fixtureHeldLibraryProbe));
    copyRevision = "final";
    await reloadLocal.click();
    await media.getByText(/3840×2160/).waitFor();
    assert.equal(await localOnlyPage.evaluate(() => window.fixtureHeldLibraryProbe.signal?.aborted), true);
    await localOnlyPage.evaluate(async () => {
      window.fixtureHeldLibraryProbe.resolve(Response.json({ width: 7680, height: 4320 }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.match(await media.textContent(), /3840×2160/, "the obsolete probe must not replace the current dimensions");

    indexedCode = "LOCAL-062";
    await reloadLocal.click();
    await cards.filter({ hasText: indexedCode }).waitFor();
    assert.deepEqual(await cards.allTextContents(), ["LOCAL-062"]);

    failLocalSearch = true;
    await reloadLocal.click();
    await localOnlyPage.locator("#results").getByText(/读取本机 LTX 馆藏失败/).waitFor();
    assert.match(await localOnlyPage.locator("#feedback").textContent(), /尚无 LTX 本地快照/);
    assert.deepEqual(await cards.allTextContents(), ["LOCAL-062"], "failed refresh keeps the last available local results");
    failLocalSearch = false;
    indexedCode = "LOCAL-063";
    await reloadLocal.click();
    await cards.filter({ hasText: indexedCode }).waitFor();
    assert.doesNotMatch(await localOnlyPage.locator("#results").textContent(), /读取本机 LTX 馆藏失败/);
  } finally {
    releaseMissingSnapshot.resolve();
    await localOnlyPage.close();
  }

  const indexReloadPage = await context.newPage();
  indexReloadPage.setDefaultTimeout(5000);
  try {
    await indexReloadPage.addInitScript(() => {
      const fetch = window.fetch.bind(window);
      const held = Promise.withResolvers();
      const offsets = [];
      window.fixtureIndexRead = { offsets };
      window.fetch = (input, options) => {
        const url = new URL(input, location.href);
        if (url.pathname === "/api/fanhao/search") offsets.push(Number(url.searchParams.get("offset")));
        if (url.pathname !== "/api/works/old-index-entry") return fetch(input, options);
        window.fixtureIndexRead.old = { signal: options?.signal, release: held.resolve };
        return held.promise;
      };
    });
    let refreshed = false;
    await indexReloadPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
      refreshed = new URL(route.request().url()).searchParams.get("refresh") === "1";
      return route.fulfill({ json: { items: [], libraryChecked: true, downloadsChecked: true } });
    });
    await indexReloadPage.route(`${origin}/api/fanhao/search?**`, (route) => {
      const offset = Number(new URL(route.request().url()).searchParams.get("offset"));
      const id = refreshed ? "new-index-entry" : "old-index-entry";
      return route.fulfill({ json: { works: offset ? [] : [{ id }], total: refreshed ? 1 : 2 } });
    });
    await indexReloadPage.route(`${origin}/api/works/new-index-entry`, (route) => route.fulfill({ json: { work: {
      title: "Current local indexed work", infoSummary: { code: "NEW-031" },
      videos: [{ name: "NEW-031 [LTX 本地].mp4", id: "new-video", size: 1024 }]
    } } }));
    await indexReloadPage.route(`${origin}/api/playinfo/new-video`, (route) => route.fulfill({ json: fourK }));

    await indexReloadPage.goto(`${origin}${locationPath}?local=ltx-local`);
    await indexReloadPage.waitForFunction(() => Boolean(window.fixtureIndexRead.old));
    await indexReloadPage.waitForFunction(() => !document.querySelector("#syncCatalog").disabled);
    await indexReloadPage.getByRole("button", { name: "重读本地状态" }).click();
    await indexReloadPage.locator("#grid .code").filter({ hasText: /^NEW-031$/ }).waitFor();
    const result = await indexReloadPage.evaluate(async () => {
      const { old, offsets } = window.fixtureIndexRead;
      old.release({ status: 200, ok: true, json: async () => ({
        work: { title: "Retired local indexed work", infoSummary: { code: "OLD-030" }, videos: [] }
      }) });
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { aborted: old.signal?.aborted, offsets };
    });
    assert.deepEqual(result, { aborted: true, offsets: [0, 0] },
      "an obsolete detail read must be aborted without fetching another index page");
    assert.deepEqual(await indexReloadPage.locator("#grid .code").allTextContents(), ["NEW-031"]);
  } finally {
    await indexReloadPage.close();
  }

  const independentReloadPage = await context.newPage();
  independentReloadPage.setDefaultTimeout(5000);
  const releaseSlowCatalog = Promise.withResolvers();
  try {
    const oldCopy = { source: "library", size: 1024 ** 3, marked: true, ltxLocal: true };
    const catalogItem = item(27, 1024, { local: { library: 1, downloads: 0, marked: 1, ltxLocal: 1, copies: [oldCopy] } });
    let replacement = false;
    let indexReads = 0;
    const catalogReads = [];
    await independentReloadPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      catalogReads.push(new URL(route.request().url()).searchParams.get("refresh"));
      await releaseSlowCatalog.promise;
      return route.fulfill({ json: { items: [catalogItem], libraryChecked: true, downloadsChecked: true } });
    });
    await independentReloadPage.route(`${origin}/api/fanhao/search?**`, (route) => {
      indexReads++;
      return route.fulfill({ json: { works: [{ id: "work" }], total: 1 } });
    });
    await independentReloadPage.route(`${origin}/api/works/work`, (route) => route.fulfill({ json: { work: {
      title: "Indexed fixture", infoSummary: { code: "FIX-027" },
      videos: [{ name: "FIX-027 [LTX 本地].mp4", id: replacement ? "new" : "old", size: replacement ? 2 * oldCopy.size : oldCopy.size }]
    } } }));
    await independentReloadPage.route(`${origin}/api/playinfo/*`, (route) =>
      route.fulfill({ json: route.request().url().endsWith("/new") ? fourK : fullHd }));
    await independentReloadPage.route(`${origin}/api/fanhao/ltx/local-media?**`, (route) =>
      route.fulfill({ json: { copies: [{ ...oldCopy, ...fullHd }] } }));

    await independentReloadPage.goto(`${origin}${locationPath}?local=ltx-local`);
    const media = independentReloadPage.locator("#grid .fanhao-local-media");
    await media.getByText(/1920×1080/).waitFor();
    const filter = independentReloadPage.locator("#filter");
    const reload = independentReloadPage.getByRole("button", { name: "重读本地状态" });
    await filter.selectOption("all");
    assert.equal(await reload.isDisabled(), true, "other filters still wait for the pending catalog");
    await filter.selectOption("ltx-local");
    assert.equal(await independentReloadPage.getByRole("button", { name: "更新目录" }).isDisabled(), true);
    replacement = true;
    await reload.click();
    await media.getByText(/3840×2160/).waitFor();

    releaseSlowCatalog.resolve();
    await independentReloadPage.locator("#grid .copy-btn").waitFor();
    await media.getByText(/3840×2160/).waitFor();
    assert.match(await independentReloadPage.locator("#localVolume").textContent(), /2\.00 GiB · 1 份/);
    assert.equal(indexReads, 2, "the late catalog must not restart or replace the direct library recheck");
    assert.ok(catalogReads.length > 0 && catalogReads.every((refresh) => refresh === null), "local recheck shares the pending catalog read");
  } finally {
    releaseSlowCatalog.resolve();
    await independentReloadPage.close();
  }

  const localRemovalPage = await context.newPage();
  localRemovalPage.setDefaultTimeout(5000);
  const releaseOldCatalog = Promise.withResolvers();
  try {
    const library = { source: "library", size: 1024 ** 3, marked: true, ltxLocal: true };
    const download = { source: "download", size: 2 * library.size, marked: true, ltxLocal: true };
    const libraryOnly = { library: 1, downloads: 0, marked: 1, ltxLocal: 1, copies: [library] };
    const catalogItems = [item(58, library.size, { local: libraryOnly }), item(59, download.size, {
      local: { library: 1, downloads: 1, marked: 2, ltxLocal: 2, copies: [library, download] }
    }), item(60, library.size, { local: libraryOnly })];
    let removed = false, localReads = 0;
    await localRemovalPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      await releaseOldCatalog.promise;
      return route.fulfill({ json: { items: catalogItems, libraryChecked: true, downloadsChecked: true } });
    });
    await localRemovalPage.route(`${origin}/api/fanhao/search?**`, (route) => {
      localReads++;
      const works = removed ? [] : [{ id: "FIX-058" }, { id: "FIX-059" }];
      return route.fulfill({ json: { works, total: works.length } });
    });
    await localRemovalPage.route(`${origin}/api/works/*`, (route) => {
      const code = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({ json: { work: { title: code, infoSummary: { code },
        videos: [{ id: `${code}-library`, name: `${code} [LTX 本地].mp4`, size: library.size }] } } });
    });
    await localRemovalPage.route(`${origin}/api/playinfo/*`, (route) => route.fulfill({ json: fullHd }));
    await localRemovalPage.route(`${origin}/api/fanhao/ltx/local-media?**`, (route) => route.fulfill({ json: {
      copies: new URL(route.request().url()).searchParams.get("code") === "FIX-059"
        ? [{ ...library, ...fullHd }, { ...download, ...fourK }] : [{ ...library, ...fullHd }]
    } }));

    await localRemovalPage.goto(`${origin}${locationPath}?local=ltx-local`);
    const cards = localRemovalPage.locator("#grid .code");
    await cards.filter({ hasText: "FIX-058" }).waitFor();
    await cards.filter({ hasText: "FIX-059" }).waitFor();
    removed = true;
    await localRemovalPage.getByRole("button", { name: "重读本地状态" }).click();
    await cards.filter({ hasText: "FIX-059" }).waitFor({ state: "detached" });
    releaseOldCatalog.resolve();
    await cards.filter({ hasText: "FIX-060" }).waitFor();
    assert.deepEqual(await cards.allTextContents(), ["FIX-059", "FIX-060"],
      "a late catalog must not reintroduce removed indexed library copies or drop the catalog-only fallback");
    const remaining = localRemovalPage.locator("#grid article.card").filter({ has: localRemovalPage.locator(".code").filter({ hasText: "FIX-059" }) });
    await remaining.locator(".fanhao-local-media").getByText(/下载盘 · 3840×2160/).waitFor();
    assert.doesNotMatch(await remaining.locator(".fanhao-local-state").textContent(), /馆藏/);
    assert.doesNotMatch(await remaining.locator(".fanhao-local-media").textContent(), /馆藏/);
    assert.equal(localReads, 2);
  } finally {
    releaseOldCatalog.resolve();
    await localRemovalPage.close();
  }

  const localMergePage = await context.newPage();
  localMergePage.setDefaultTimeout(5000);
  const releaseLocalMerge = Promise.withResolvers();
  try {
    const localCodes = Array.from({ length: 36 }, (_, index) => `LOCAL-${String(index + 1).padStart(3, "0")}`);
    const catalogLocal = { library: 1, downloads: 0, marked: 1, ltxLocal: 1 };
    const catalogItems = Array.from({ length: 10 }, (_, index) => item(index + 1, 1024, {
      code: `AAA-${index + 1}`, local: catalogLocal
    }));
    catalogItems.push(item(50, 1024, { code: localCodes[0], local: catalogLocal }));
    const localOffsets = [];
    await localMergePage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      if (new URL(route.request().url()).searchParams.get("preview") === "recent") {
        return route.fulfill({ json: { preview: "recent", items: catalogItems.slice(0, 3), actors: [[actor, 11]],
          counts: { total: 11, local: 11, marked: 11, pending: 0 }, libraryChecked: true, downloadsChecked: true } });
      }
      await releaseLocalMerge.promise;
      return route.fulfill({ json: { items: catalogItems, libraryChecked: true, downloadsChecked: true } });
    });
    await localMergePage.route(`${origin}/api/fanhao/search?**`, (route) => {
      const params = new URL(route.request().url()).searchParams;
      const offset = Number(params.get("offset"));
      localOffsets.push(offset);
      const works = localCodes.slice(offset, offset + Number(params.get("limit"))).map((id) => ({ id }));
      return route.fulfill({ json: { works, total: localCodes.length } });
    });
    await localMergePage.route(`${origin}/api/works/*`, (route) => {
      const code = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({ json: { work: { title: code, infoSummary: { code },
        videos: [{ name: `${code} [LTX 本地].mp4`, id: code, size: 512 }] } } });
    });
    await localMergePage.route(`${origin}/api/playinfo/*`, (route) => route.fulfill({ json: fullHd }));

    await localMergePage.goto(`${origin}${locationPath}?sort=recent`);
    const results = localMergePage.locator("#results");
    const filter = localMergePage.locator("#filter");
    await results.getByText(/^11 部 ·/).waitFor();
    await filter.selectOption("ltx-local");
    await results.getByText(/^36 部 ·/).waitFor();
    await filter.selectOption("all");
    await results.getByText(/^11 部 ·/).waitFor();
    assert.deepEqual(await localMergePage.locator("#grid .code").allTextContents(), ["AAA-1", "AAA-2", "AAA-3"]);
    await filter.selectOption("ltx-local");
    await results.getByText(/^36 部 ·/).waitFor();
    const cards = localMergePage.locator("#grid .card");
    await cards.nth(16).evaluate((card) => card.scrollIntoView({ block: "center", behavior: "instant" }));
    assert.ok(await localMergePage.evaluate(() => window.scrollY) > 100);
    const anchor = await cards.evaluateAll((cards) => {
      const headerBottom = document.querySelector(".header").getBoundingClientRect().bottom;
      const card = cards.find((candidate) => candidate.getBoundingClientRect().bottom > headerBottom);
      return { code: card.querySelector(".code").textContent, top: card.getBoundingClientRect().top };
    });
    releaseLocalMerge.resolve();
    await results.getByText(/^46 部 ·/).waitFor();
    const mergedCard = cards.filter({ has: localMergePage.getByText(anchor.code, { exact: true }) });
    assert.ok(Math.abs(await mergedCard.evaluate((card) => card.getBoundingClientRect().top) - anchor.top) <= 2);
    assert.deepEqual(localOffsets, [0, 24], "a late successful snapshot should reuse the complete local index read");
  } finally {
    releaseLocalMerge.resolve();
    await localMergePage.close();
  }

  const overlappingLocalPage = await context.newPage();
  overlappingLocalPage.setDefaultTimeout(5000);
  try {
    const code = "FIX-024";
    const oldCopy = { source: "library", size: 1024 ** 3, marked: true, ltxLocal: true };
    const catalogItem = item(24, 1024 ** 3, { links: [{ type: "magnet", url: "magnet:?xt=fixture24", size: oldCopy.size, sizeMatch: true }],
      local: { library: 1, downloads: 0, marked: 1, ltxLocal: 1, copies: [oldCopy] } });
    const replacement = { ...oldCopy, size: 2 * oldCopy.size };
    const download = { source: "download", size: oldCopy.size, marked: true, ltxLocal: false };
    const recoveredItem = { ...catalogItem, local: { ...catalogItem.local, downloads: 1, marked: 2, copies: [replacement, download] } };
    let replacementIndexed = false;
    let localUnavailable = false;
    let snapshotRecovered = false;
    const missingSnapshot = "测试目录暂不可读取";
    await overlappingLocalPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
      if (!snapshotRecovered && new URL(route.request().url()).searchParams.get("refresh") === "1") {
        replacementIndexed = true;
        return route.fulfill({ status: 503, json: { error: missingSnapshot } });
      }
      return route.fulfill({ json: { items: [snapshotRecovered ? recoveredItem : catalogItem], libraryChecked: true, downloadsChecked: true } });
    });
    await overlappingLocalPage.route(`${origin}/api/fanhao/ltx/local-media?**`, (route) =>
      route.fulfill({ json: { copies: snapshotRecovered ? [{ ...replacement, ...fourK }, { ...download, ...fullHd }] : [{ ...oldCopy, ...fullHd }] } }));
    await overlappingLocalPage.route(`${origin}/api/fanhao/search?**`, (route) =>
      localUnavailable ? route.fulfill({ status: 503, json: { error: "index unavailable" } })
        : route.fulfill({ json: { works: [{ id: code }], total: 1 } }));
    await overlappingLocalPage.route(`${origin}/api/works/*`, (route) => route.fulfill({ json: { work: {
      title: code, infoSummary: { code }, videos: [{ name: `${code} [LTX 本地].mp4`,
        id: replacementIndexed ? "replacement" : "original", size: replacementIndexed ? 2 * oldCopy.size : oldCopy.size }]
    } } }));
    await overlappingLocalPage.route(`${origin}/api/playinfo/*`, (route) =>
      route.fulfill({ json: route.request().url().endsWith("/replacement") ? fourK : fullHd }));

    await overlappingLocalPage.goto(`${origin}${locationPath}?local=ltx-local`);
    const media = overlappingLocalPage.locator("#grid .fanhao-local-media");
    await overlappingLocalPage.locator("#grid .copy-btn").waitFor();
    await media.getByText(/1920×1080/).waitFor();
    const reload = overlappingLocalPage.getByRole("button", { name: "重读本地状态" });
    await reload.click();
    await overlappingLocalPage.locator("#feedback").getByText(missingSnapshot).waitFor();
    await media.getByText(/3840×2160/).waitFor();
    assert.deepEqual(await overlappingLocalPage.locator("#grid .code").allTextContents(), [code]);
    assert.match(await overlappingLocalPage.locator("#localVolume").textContent(), /2\.00 GiB · 1 份/);
    const link = overlappingLocalPage.locator("#grid .copy-btn");
    assert.equal(await link.getAttribute("href"), "magnet:?xt=fixture24", "the known resource link survives local file replacement");
    assert.doesNotMatch(await link.getAttribute("title"), /已有同体积文件/);

    localUnavailable = true;
    await reload.click();
    await overlappingLocalPage.locator("#results").getByText(/读取本机 LTX 馆藏失败/).waitFor();
    await media.getByText(/3840×2160/).waitFor();

    localUnavailable = false;
    snapshotRecovered = true;
    await reload.click();
    await media.getByText(/下载盘 · 1920×1080/).waitFor();
    assert.match(await link.getAttribute("title"), /已有同体积文件/, "full catalog recovery restores file matches from checked downloads");
  } finally {
    await overlappingLocalPage.close();
  }

  const newlyIndexedPage = await context.newPage();
  newlyIndexedPage.setDefaultTimeout(5000);
  const releaseDownloadedCopy = Promise.withResolvers();
  try {
    const oldLibrary = { source: "library", size: 1024 ** 3, marked: false, ltxLocal: false };
    const download = { source: "download", size: 3 * 1024 ** 3, marked: true, ltxLocal: false };
    const catalogItem = item(25, download.size, {
      links: [{ type: "magnet", url: "magnet:?xt=fixture25", size: download.size, sizeMatch: true, subtitledLtx: true }],
      local: { library: 1, downloads: 1, marked: 1, ltxLocal: 0, copies: [oldLibrary, download] }
    });
    let downloadProbeAvailable = true;
    await newlyIndexedPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => route.fulfill({
      json: { items: [catalogItem], libraryChecked: true, downloadsChecked: true }
    }));
    await newlyIndexedPage.route(`${origin}/api/fanhao/search?**`, (route) =>
      route.fulfill({ json: { works: [{ id: "library-work" }], total: 1 } }));
    await newlyIndexedPage.route(`${origin}/api/works/library-work`, (route) => route.fulfill({ json: { work: {
      title: "Fresh library title", personDisplayName: "馆藏人物", infoSummary: { code: "fix_025" },
      videos: [{ name: "fix_025 [LTX 本地].mp4", id: "generated", size: 2 * 1024 ** 3 }]
    } } }));
    await newlyIndexedPage.route(`${origin}/api/playinfo/generated`, (route) => route.fulfill({ json: fourK }));
    await newlyIndexedPage.route(`${origin}/api/fanhao/ltx/local-media?**`, async (route) => {
      await releaseDownloadedCopy.promise;
      if (!downloadProbeAvailable) return route.fulfill({ status: 503, json: { error: "fixture download probe unavailable" } });
      return route.fulfill({ json: { copies: [{ ...oldLibrary, ...fullHd }, { ...download, width: 2560, height: 1440 }] } });
    });

    await newlyIndexedPage.goto(`${origin}${locationPath}?local=ltx-local&subtitle=ltx-c`);
    const card = newlyIndexedPage.locator("#grid .card");
    const copies = card.locator(".fanhao-local-media > div");
    await copies.filter({ hasText: "馆藏 · 3840×2160" }).waitFor();
    await copies.filter({ hasText: "下载盘 · 读取分辨率…" }).waitFor();
    releaseDownloadedCopy.resolve();
    await copies.filter({ hasText: "下载盘 · 2560×1440" }).waitFor();
    assert.equal(await copies.count(), 2, "the old catalog library row must not duplicate the indexed library copy");
    assert.deepEqual(await card.locator(".code").allTextContents(), ["FIX-025"]);
    assert.deepEqual(await card.locator(".tag").allTextContents(), [actor, "馆藏人物"]);
    const link = card.locator(".copy-btn");
    assert.equal(await link.getAttribute("href"), "magnet:?xt=fixture25");
    assert.match(await link.getAttribute("title"), /已有同体积文件/);
    assert.match(await newlyIndexedPage.locator("#localVolume").textContent(), /2\.00 GiB · 1 份/);

    downloadProbeAvailable = false;
    await newlyIndexedPage.reload();
    await copies.filter({ hasText: "馆藏 · 3840×2160" }).waitFor();
    await copies.filter({ hasText: "下载盘 · 分辨率暂不可读" }).waitFor();
    assert.equal(await copies.count(), 2, "download probe failure preserves the known copy and the measured library row");
  } finally {
    releaseDownloadedCopy.resolve();
    await newlyIndexedPage.close();
  }

  const recentItems = Array.from({ length: 56 }, (_, index) => item(index + 1, 1024, {
    addedAt: Date.UTC(2026, 10, 14) - index,
    pending: index >= 53,
    local: { library: Number(index >= 50), downloads: 0, marked: Number(index >= 54) }
  }));
  const recentCatalog = {
    items: recentItems, avatars: {}, libraryChecked: true, downloadsChecked: true,
    fetchedAt: "2026-11-14T00:00:00.000Z"
  };
  const recentPreview = {
    ...recentCatalog, preview: "recent", items: recentItems.slice(0, 20),
    counts: { total: 56, local: 6, marked: 2, pending: 3 }, actors: [[actor, 56]]
  };
  for (const search of ["", "FIX-045"]) {
    const startupPage = await context.newPage();
    const releaseCatalog = Promise.withResolvers();
    const catalogReads = [];
    try {
      await startupPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
        const preview = new URL(route.request().url()).searchParams.get("preview");
        catalogReads.push(preview);
        if (preview === "recent") return route.fulfill({ json: recentPreview });
        await releaseCatalog.promise;
        return route.fulfill({ json: recentCatalog });
      });
      await startupPage.goto(`${origin}${locationPath}?sort=recent`, { waitUntil: "domcontentloaded" });
      await startupPage.locator("#results").getByText("56 部 · 本地 6 · LTX 2", { exact: true }).waitFor();
      const startupCards = startupPage.locator("#grid .code");
      assert.equal(await startupCards.count(), 20);
      assert.equal(await startupCards.first().textContent(), "FIX-001");
      assert.equal(await startupPage.locator("#status .pending i").textContent(), "3");
      assert.equal(await startupPage.locator("#actors .actor").nth(1).locator("i").textContent(), "56");
      const firstCard = await startupCards.first().elementHandle();
      if (search) await startupPage.locator("#search").fill(search);
      releaseCatalog.resolve();
      if (search) {
        await startupPage.waitForFunction((code) => document.querySelector("#grid .code")?.textContent === code, search);
        assert.deepEqual(await startupCards.allTextContents(), [search]);
        assert.equal(new URL(startupPage.url()).searchParams.get("q"), search);
      } else {
        await startupPage.locator("#sentinel").scrollIntoViewIfNeeded();
        await startupPage.waitForFunction(() => document.querySelectorAll("#grid .card").length > 20);
        assert.equal(await firstCard.evaluate((button) => button === document.querySelector("#grid .code")), true);
      }
      assert.deepEqual(catalogReads, ["recent", null]);
    } finally {
      releaseCatalog.resolve();
      await startupPage.close();
    }
  }

  const scrollPage = await context.newPage();
  let updatedScrollItems = recentItems;
  await scrollPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
    const preview = new URL(route.request().url()).searchParams.get("preview") === "recent";
    return route.fulfill({ json: preview ? { ...recentPreview, items: updatedScrollItems.slice(0, 20) }
      : { ...recentCatalog, items: updatedScrollItems } });
  });
  await scrollPage.goto(`${origin}${locationPath}?sort=recent`);
  await scrollPage.waitForFunction(() => document.querySelectorAll("#grid .card").length >= 20
    && !document.querySelector("#reload").disabled);
  const targetCard = scrollPage.locator("#grid .card").filter({ has: scrollPage.getByText("FIX-042", { exact: true }) });
  for (let batch = 0; batch < 2 && !(await targetCard.count()); batch += 1) {
    await scrollPage.locator("#loadMore").evaluate((button) => button.click());
  }
  await targetCard.evaluate((card) => card.scrollIntoView({ block: "center", behavior: "instant" }));
  const originalTop = await targetCard.evaluate((card) => card.getBoundingClientRect().top);
  const originalScroll = await scrollPage.evaluate(() => window.scrollY);
  assert.ok(originalScroll > 1000);
  const scoreSort = scrollPage.getByRole("button", { name: "评分", exact: true });
  const recentSort = scrollPage.getByRole("button", { name: "最近收录", exact: true });
  const restoreTarget = async () => {
    await targetCard.waitFor();
    assert.ok(Math.abs(await targetCard.evaluate((card) => card.getBoundingClientRect().top) - originalTop) <= 2);
  };
  await scoreSort.click();
  assert.equal(await scrollPage.evaluate(() => window.scrollY), 0);
  await scrollPage.goBack();
  await restoreTarget();
  await scoreSort.click();
  await recentSort.click();
  await restoreTarget();
  await scrollPage.goto(`${origin}/app-icon.svg`);
  updatedScrollItems = [...Array.from({ length: 15 }, (_, index) => item(100 + index, 1024, {
    addedAt: recentItems[0].addedAt + 100 - index
  })), ...recentItems];
  await scrollPage.goBack();
  await restoreTarget();
  assert.ok(await scrollPage.evaluate(() => window.scrollY) > originalScroll);
  await scrollPage.close();

  temporary = createVerifiedTempDir("fanhao-ltx-sync-");
  const snapshotPath = path.join(temporary.tempDir, "ltx-catalog.json");
  const original = JSON.stringify({ schema_version: 1, items: [] });
  await fs.writeFile(snapshotPath, original);
  const publicLink = "magnet:?xt=fixture";
  const pendingLink = "magnet:?xt=pending";
  const catalog = { items: [{ code: "FIX-007", links: [publicLink, pendingLink], pending_links: [pendingLink] }] };
  const runtime = createCatalogRuntime({
    readJsonBody,
    sendJson(response, status, value) {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    },
    ltx: { snapshotPath, requireLocalAdmin: () => true, getDb: () => null, incomingRoots: [], libraryRoots: [], coverUrl: () => "",
      requestAccess: (request) => ({ mode: request.headers["x-fixture-remote"] ? "lan" : "local" }) }
  });
  routeSnapshot = runtime.routeApi;
  const syncUrl = `${origin}/api/fanhao/ltx/sync`;
  const previewUrl = `${origin}/api/fanhao/ltx?fixture=runtime&preview=recent`;
  const postSync = (body, headers = {}) => fetch(syncUrl, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body
  });
  assert.equal((await postSync(JSON.stringify(catalog), { "x-fixture-remote": "1" })).status, 403);
  await page.getByRole("button", { name: "更新目录" }).click();
  const importer = page.getByRole("dialog", { name: "更新目录" });
  await importer.getByRole("button", { name: "完整同步" }).waitFor();
  const scriptHref = await importer.getByRole("link", { name: "安装或更新同步脚本" }).getAttribute("href");
  assert.equal(scriptHref, "/modules/fanhao/ltx/fanhao-ltx-sync-v2.user.js?v=2.3.5");
  const clipboardImport = importer.getByRole("button", { name: "从剪贴板导入目录" });
  await page.evaluate(() => {
    window.catalogClipboardReads = [];
    navigator.clipboard.readText = () => {
      const read = Promise.withResolvers();
      window.catalogClipboardReads.push(read);
      return read.promise;
    };
    const fetchCatalog = window.fetch.bind(window);
    window.catalogSyncPosts = 0;
    window.fetch = (url, options) => {
      if (url === "/api/fanhao/ltx/sync" && options?.method === "POST") window.catalogSyncPosts++;
      return fetchCatalog(url, options);
    };
  });
  const requestCount = requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync").length;
  await clipboardImport.click();
  await importer.getByRole("button", { name: "关闭目录导入" }).click();
  await page.getByRole("button", { name: "更新目录" }).click();
  assert.ok(await clipboardImport.isEnabled(), "Reopening import must not wait for a prior clipboard read");
  await clipboardImport.click();
  await page.evaluate(async (json) => {
    window.catalogClipboardReads[0].resolve(json);
    await Promise.resolve();
  }, JSON.stringify(catalog));
  assert.equal(await page.evaluate(() => window.catalogSyncPosts), 0);
  assert.ok(await clipboardImport.isDisabled(), "The stale read must not enable the current clipboard button");
  await page.evaluate(() => window.catalogClipboardReads[1].resolve('{"body":"fixture"}'));
  await importer.getByRole("status").getByText(/没有可导入的目录 JSON/).waitFor();
  assert.equal(requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync").length, requestCount);
  await page.evaluate(() => { navigator.clipboard.readText = async () => { throw new Error("Permission denied"); }; });
  await clipboardImport.click();
  await importer.getByRole("status").getByText(/未允许读取剪贴板/).waitFor();
  assert.equal(await fs.readFile(snapshotPath, "utf8"), original);
  await page.evaluate(() => {
    window.catalogFileReads = new Map();
    File.prototype.text = function () {
      const read = Promise.withResolvers();
      window.catalogFileReads.set(this.name, read);
      return read.promise;
    };
  });
  const input = importer.locator("#catalogImportFile");
  for (const name of ["older.json", "newer.json"]) {
    await input.setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from("{}") });
  }
  await page.evaluate(() => window.catalogFileReads.get("newer.json").resolve('{"current":true}'));
  await importer.getByRole("status").getByText(/已选 newer.json/).waitFor();
  await page.evaluate(async () => {
    window.catalogFileReads.get("older.json").resolve('{"current":false}');
    await Promise.resolve();
  });
  assert.equal(await importer.getByLabel("目录 JSON").inputValue(), '{"current":true}');
  assert.match(await importer.getByRole("status").textContent(), /已选 newer.json/);
  await importer.getByLabel("目录 JSON").fill("invalid JSON");
  await importer.getByRole("button", { name: "导入目录", exact: true }).click();
  await importer.getByRole("status").getByText("JSON 格式无效").waitFor();
  assert.equal(await fs.readFile(snapshotPath, "utf8"), original);
  await page.evaluate((json) => { navigator.clipboard.readText = async () => json; },
    JSON.stringify({ data: { ...catalog, offset: 0, total: 1, hasMore: false } }));
  await clipboardImport.click();
  await importer.waitFor({ state: "hidden" });
  await page.locator("#feedback").getByText(/目录已更新/).waitFor();
  const saved = await fs.readFile(snapshotPath, "utf8");
  assert.deepEqual(JSON.parse(saved).items, [{ code: "FIX-007", links: [publicLink] }]);
  const completeUpload = { items: [{ code: "FIX-006", links: [publicLink] }], offset: 0, total: 1, hasMore: false };
  for (const [fragment, error] of [
    [{ ...completeUpload, hasMore: true }, /目录分页尚未完整/],
    [{ data: { ...completeUpload, offset: 1 } }, /目录分页尚未完整/],
    [{ data: { items: completeUpload.items }, hasMore: true }, /目录分页尚未完整/],
    [{ ...completeUpload, total: 3 }, /目录分页尚未完整/],
    [{ items: [...completeUpload.items, { code: " fix-006 ", links: [publicLink] }] }, /目录包含重复番号/]
  ]) {
    const response = await postSync(JSON.stringify(fragment));
    assert.equal(response.status, 422, "an incomplete or duplicate upload must be rejected");
    assert.match((await response.json()).error, error);
    assert.equal(await fs.readFile(snapshotPath, "utf8"), saved, "a rejected upload must preserve the previous snapshot");
  }
  const previewResponse = await fetch(previewUrl);
  assert.equal(previewResponse.status, 200);
  assert.equal(previewResponse.headers.get("cache-control"), "no-store");
  const runtimePreview = await previewResponse.json();
  assert.equal(runtimePreview.preview, "recent");
  assert.deepEqual(runtimePreview.counts, { total: 1, local: 0, marked: 0, pending: 0 });
  assert.deepEqual(runtimePreview.items.map(({ code }) => code), ["FIX-007"]);

  const local = "http://127.0.0.1:29998";
  const official = "https://ltxlib.dpdns.org";
  assert.equal(JSON.parse(saved).source, `${official}/api/items`);
  const alternateLink = "ed2k://|file|fixture-alt.mkv|2048|00112233445566778899aabbccddeeff|/";
  const [firstItem, secondItem, lastItem] = [
    { code: "FIX-008", link: publicLink, resources: [
      { link: publicLink, type: "magnet" }, { link: pendingLink, type: "magnet", pending: true },
      { link: alternateLink, type: "ed2k", size: 2048 }, { link: publicLink, type: "magnet" },
      { link: "https://fixture.invalid/resource" }, { link: "magnet:?xt=fixture\ninvalid" }
    ] },
    { code: "FIX-009", link: publicLink, resources: [] },
    { code: "FIX-010", links: [publicLink, pendingLink, publicLink], pending_links: [pendingLink] }
  ];
  const scriptResponse = await fetch(new URL(scriptHref, origin));
  assert.equal(scriptResponse.status, 200);
  const userscript = await scriptResponse.text();
  assert.ok(userscript.includes(`// @match        ${official}/*`));
  assert.match(userscript, /^\/\/ @version\s+2\.3\.5$/m);
  const { publicKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const serverKey = Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64url");
  const session = { v: 1, sid: "fixture", publicKey: serverKey, salt: "Zml4dHVyZQ" };
  const releaseSecondPage = Promise.withResolvers();
  const releaseLastPage = Promise.withResolvers();
  const releaseImport = Promise.withResolvers();
  const hour = 60 * 60 * 1000;
  const latestAddedAt = Date.UTC(2026, 10, 20);
  const fastItems = Array.from({ length: 4312 }, (_, index) => ({
    code: `SYN-${index + 1}`, links: [publicLink], actors: ["样本甲"], genres: ["fixture"], added_at: latestAddedAt - index * hour
  }));
  const metadata = { avatars: { 样本甲: "https://fixture.invalid/avatar.jpg" }, genres: { fixture: ["样本分类"] } };
  const fastQueryOffsets = [];
  const fastExpiredOffsets = [];
  const overlapObserved = Promise.withResolvers();
  const releaseFastPair = Promise.withResolvers();
  const releaseFastSecondPage = Promise.withResolvers();
  let fastSessions = 0;
  let inFlightQueries = 0;
  let peakQueries = 0;
  let popupVerified = false;
  let popupScenario = "progress";
  const invalidFullOffsets = [];
  let readRuntimeCatalog = false;
  let recentReceiptOverride;
  const recentQueryOffsets = [];
  const recentRemoteItems = [
    { code: "NEW-001", resources: [{ link: publicLink }, { link: alternateLink }], added_at: latestAddedAt + hour },
    { code: "syn-1", links: ["magnet:?xt=changed"], added_at: latestAddedAt },
    fastItems[1],
    { code: "NEW-002", link: pendingLink, linkPending: true, pending: true, added_at: latestAddedAt - 48 * hour },
    { code: "OLD-001", links: [publicLink], added_at: latestAddedAt - 48 * hour - 1 },
    ...fastItems.slice(49)
  ];
  const suspicious = (index, added_at = latestAddedAt + 2 * hour) => ({ code: `ERR-${910 + index}`, links: [publicLink], added_at });
  const invalidRecentPages = {
    "recent-total-conflict": [{ items: [suspicious(0), suspicious(1)], total: 2, hasMore: true }],
    "recent-overlap": [
      { items: [suspicious(2), suspicious(3)], total: 4, hasMore: true },
      { items: [{ ...suspicious(3), code: "err-913" }, suspicious(4, latestAddedAt - 200 * hour)], total: 4, hasMore: false }
    ],
    "recent-empty-date": [{ items: [suspicious(5), suspicious(6, " ")], total: 4, hasMore: true }],
    "recent-missing-promised-page": [
      { items: [suspicious(7), suspicious(8)], hasMore: true },
      { items: [], hasMore: false }
    ]
  };
  const popupContext = await browser.newContext();
  await popupContext.addInitScript({ content: `if (location.origin === ${JSON.stringify(official)}) {
    const unsafeWindow = window;
    ${userscript}
  }` });
  await popupContext.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === local) {
      if (url.pathname === "/api/fanhao/ltx/sync") await releaseImport.promise;
      if (readRuntimeCatalog && url.pathname === "/api/fanhao/ltx") url.searchParams.set("fixture", "runtime");
      const response = await route.fetch({ url: origin + url.pathname + url.search });
      if (url.pathname === "/api/fanhao/ltx/sync/recent" && recentReceiptOverride !== undefined) {
        const body = recentReceiptOverride;
        recentReceiptOverride = undefined;
        assert.equal(response.status(), 200, "the fixture must commit the recent import before replacing its receipt body");
        return route.fulfill({ status: 200, contentType: "application/json", body });
      }
      return route.fulfill({ response });
    }
    if (url.origin !== official) return route.abort();
    if (url.pathname === "/api/crypto/session") {
      if (popupScenario === "fast") {
        fastSessions++;
        return route.fulfill({ json: { ...session, sid: `fast-${fastSessions}` } });
      }
      return popupVerified ? route.fulfill({ json: session }) : route.fulfill({ status: 403 });
    }
    if (url.pathname === "/api/items") {
      assert.ok(!popupScenario.startsWith("recent"), "Only recent pages are required for quick sync");
      if (["fast", "truncated", "changed"].includes(popupScenario)) {
        return route.fulfill({ json: {
          items: fastItems.slice(0, 60), snapshot: "fast-fixture", offset: 0, total: fastItems.length, ...metadata
        } });
      }
      if (popupScenario === "missing-promised-page") {
        return route.fulfill({ json: { items: [firstItem], snapshot: "fixture", hasMore: true } });
      }
      if (popupScenario === "invalid-has-more") {
        return route.fulfill({ json: { items: [firstItem], snapshot: "fixture", total: 1, hasMore: "true" } });
      }
      return route.fulfill({ json: { items: [firstItem], snapshot: "fixture" } });
    }
    if (url.pathname === "/api/items/query") {
      const { snapshot, offset, limit, sort, metadata: includeMetadata } = route.request().postDataJSON();
      if (invalidRecentPages[popupScenario]) {
        const invalid = invalidRecentPages[popupScenario][offset / 2];
        assert.ok(invalid, "a malformed recent response must not cause another page request");
        assert.deepEqual(sort, { field: "added", dir: "desc" });
        assert.equal(snapshot, offset === 0 ? undefined : "recent-fixture");
        return route.fulfill({ json: { offset, snapshot: "recent-fixture", ...invalid } });
      }
      if (popupScenario === "recent") {
        assert.deepEqual(sort, { field: "added", dir: "desc" });
        assert.equal(snapshot, offset === 0 ? undefined : "recent-fixture");
        assert.equal(includeMetadata, offset === 0);
        recentQueryOffsets.push(offset);
        return route.fulfill({ json: {
          offset, snapshot: "recent-fixture", items: recentRemoteItems.slice(offset, offset + 2),
          total: recentRemoteItems.length, hasMore: true, ...(offset === 0 ? metadata : {})
        } });
      }
      assert.equal(includeMetadata, false);
      if (popupScenario === "error") return route.fulfill({ status: 500 });
      if (popupScenario === "duplicate-no-total") return route.fulfill({ json: { items: [firstItem], hasMore: false } });
      if (popupScenario === "alias-no-total") return route.fulfill({ json: {
        items: [{ ...firstItem, code: ` ${firstItem.code.toLowerCase()} ` }], hasMore: false
      } });
      if (popupScenario === "invalid-no-total") {
        invalidFullOffsets.push(offset);
        if (offset !== 1) return route.fulfill({ status: 500 });
        return route.fulfill({ json: { items: [{ ...firstItem, code: " " }], hasMore: true } });
      }
      if (popupScenario === "missing-promised-page" || popupScenario === "legacy-empty-end") {
        assert.equal(offset, 1);
        return route.fulfill({ json: { items: [], snapshot, offset } });
      }
      if (popupScenario === "truncated") return route.fulfill({ json: { items: [], total: fastItems.length, hasMore: false } });
      if (popupScenario === "changed") {
        return route.fulfill({ json: { items: fastItems.slice(offset, offset + limit), snapshot: "replacement", offset } });
      }
      if (popupScenario === "fast") {
        assert.equal(limit, 100);
        assert.equal(snapshot, "fast-fixture");
        inFlightQueries++;
        peakQueries = Math.max(peakQueries, inFlightQueries);
        try {
          // A serial request loop cannot release the first pair.
          const sessionId = route.request().headers()["x-ltx-session"];
          if (sessionId === "fast-1" && (offset === 160 || offset === 260)) {
            fastExpiredOffsets.push(offset);
            if (fastExpiredOffsets.includes(160) && fastExpiredOffsets.includes(260)) overlapObserved.resolve();
            await releaseFastPair.promise;
            return await route.fulfill({ status: 428 });
          }
          assert.equal(sessionId, offset === 60 ? "fast-1" : "fast-2");
          if (offset === 260) await releaseFastSecondPage.promise;
          fastQueryOffsets.push(offset);
          return await route.fulfill({ json: {
            items: fastItems.slice(offset, offset + limit), snapshot, offset, total: fastItems.length,
            hasMore: offset + limit < fastItems.length
          } });
        } finally { inFlightQueries--; }
      }
      assert.ok(offset === 1 || offset === 2);
      const lastPage = offset === 2;
      await (lastPage ? releaseLastPage : releaseSecondPage).promise;
      return route.fulfill({ json: { items: [lastPage ? lastItem : secondItem], total: 3, hasMore: !lastPage } });
    }
    if (url.pathname === "/api/verify") {
      popupVerified = true;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<button>完成验证</button><script>
      document.querySelector("button").onclick = () => fetch("/api/verify", { method: "POST" });
    </script>` });
  });
  const popupHost = await popupContext.newPage();
  await popupHost.clock.install();
  await popupHost.goto(local + locationPath);
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  const [officialWindow] = await Promise.all([
    popupHost.waitForEvent("popup"),
    popupHost.getByRole("button", { name: "完整同步" }).click()
  ]);
  const popupStatus = popupHost.locator("#catalogImportStatus");
  const waitingStatus = "已连接官网小窗，正在等待官网验证或返回目录。请保持小窗打开。";
  const officialStatus = officialWindow.getByRole("status");
  await popupStatus.getByText(waitingStatus, { exact: true }).waitFor();
  await officialStatus.getByText(/等待官网验证或会话建立/).waitFor();
  await popupHost.clock.fastForward(60_000);
  assert.equal(await popupStatus.textContent(), waitingStatus);
  assert.equal(officialWindow.isClosed(), false);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), saved);
  await officialWindow.getByRole("button", { name: "完成验证" }).click();
  const firstProgress = /已拉取 1 部（总数待官网返回） · 最近收到数据 \d{2}:\d{2}:\d{2}/;
  await popupStatus.getByText(firstProgress).waitFor();
  await officialStatus.getByText(firstProgress).waitFor();
  await popupHost.clock.fastForward(150_000);
  releaseSecondPage.resolve();
  await popupStatus.getByText(/已拉取 2 \/ 3 部/).waitFor();
  await officialStatus.getByText(/已拉取 2 \/ 3 部/).waitFor();
  assert.equal(await fs.readFile(snapshotPath, "utf8"), saved);
  await popupHost.clock.fastForward(120_000);
  assert.match(await popupStatus.textContent(), /已拉取 2 \/ 3 部/,
    "continued paging must keep the transfer open beyond five minutes from launch");
  assert.equal(officialWindow.isClosed(), false);
  releaseLastPage.resolve();
  await popupStatus.getByText(/正在校验并导入/).waitFor();
  await officialStatus.getByText(/已回传 3 部，正在导入/).waitFor();
  const popupClosed = officialWindow.waitForEvent("close");
  releaseImport.resolve();
  await popupClosed;
  await popupHost.locator("#feedback").getByText(/目录已更新/).waitFor();
  const afterPopup = await fs.readFile(snapshotPath, "utf8");
  assert.deepEqual(JSON.parse(afterPopup).items.map(({ code, links }) => ({ code, links })), [
    { code: firstItem.code, links: [publicLink, alternateLink] },
    { code: secondItem.code, links: [publicLink] },
    { code: lastItem.code, links: [publicLink] }
  ]);
  assert.deepEqual((await (await fetch(previewUrl)).json()).items.map(({ code }) => code),
    [firstItem.code, secondItem.code, lastItem.code]);

  const openSync = popupHost.getByRole("button", { name: "完整同步" });
  popupVerified = false;
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  const [idlePopup] = await Promise.all([popupHost.waitForEvent("popup"), openSync.click()]);
  const idleClosed = idlePopup.waitForEvent("close");
  await popupStatus.getByText(waitingStatus, { exact: true }).waitFor();
  await popupHost.clock.fastForward(5 * 60_000 + 500);
  await popupStatus.getByText(/5 分钟未收到官网新进度/).waitFor();
  await idleClosed;
  assert.equal(await fs.readFile(snapshotPath, "utf8"), afterPopup);
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  popupVerified = true;

  for (const scenario of ["error", "truncated", "changed", "duplicate-no-total", "alias-no-total", "invalid-no-total",
    "missing-promised-page", "invalid-has-more"]) {
    popupScenario = scenario;
    const priorImports = requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync").length;
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    await openSync.click();
    await popupHost.waitForFunction(() => document.querySelector("#catalogImportStatus").textContent.includes("读取官网目录时中断")
      || !document.querySelector("#catalogImport").open);
    assert.match(await popupStatus.textContent(), /读取官网目录时中断，已保留本地快照/, scenario);
    assert.equal(requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync").length, priorImports);
    assert.ok(await openSync.isEnabled());
    assert.equal(await fs.readFile(snapshotPath, "utf8"), afterPopup);
    await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  }
  assert.deepEqual(invalidFullOffsets, [1], "an invalid page should stop further catalog reads");

  popupScenario = "legacy-empty-end";
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  await openSync.click();
  await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
  await popupHost.locator("#feedback").getByText(/目录已更新/).waitFor();
  const afterLegacyEnd = await fs.readFile(snapshotPath, "utf8");
  assert.deepEqual(JSON.parse(afterLegacyEnd).items.map(({ code }) => code), [firstItem.code],
    "an empty page can still end a legacy response without a total or next-page promise");

  popupScenario = "fast";
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  const [fastPopup] = await Promise.all([popupHost.waitForEvent("popup"), openSync.click()]);
  await Promise.race([overlapObserved.promise,
    popupStatus.getByText(/读取官网目录时中断/).waitFor({ timeout: 10_000 }).then(() => assert.fail("Fast sync failed"))]);
  const fastClosed = fastPopup.waitForEvent("close");
  assert.equal(await fs.readFile(snapshotPath, "utf8"), afterLegacyEnd);
  releaseFastPair.resolve();
  try {
    await popupStatus.getByText(/已拉取 260 \/ 4,312 部/).waitFor({ timeout: 5000 });
    assert.equal(await fs.readFile(snapshotPath, "utf8"), afterLegacyEnd);
  } finally {
    releaseFastSecondPage.resolve();
  }
  await fastClosed;
  await popupHost.locator("#feedback").getByText(/目录已更新/).waitFor();
  assert.equal(peakQueries, 2);
  assert.equal(fastSessions, 2, "Both expired requests must share a session renewal");
  const expectedOffsets = Array.from({ length: 43 }, (_, index) => 60 + index * 100);
  assert.deepEqual(fastQueryOffsets.toSorted((left, right) => left - right), expectedOffsets);
  const afterFast = await fs.readFile(snapshotPath, "utf8");
  const fastSnapshot = JSON.parse(afterFast);
  assert.deepEqual(fastSnapshot.items.map(({ code, links, actors, genres, added_at }) =>
    ({ code, links, actors, genres, added_at })), fastItems);
  assert.deepEqual(fastSnapshot.avatars, metadata.avatars);
  assert.deepEqual(fastSnapshot.genres, metadata.genres);

  popupScenario = "recent";
  readRuntimeCatalog = true;
  await popupHost.reload();
  const openQuickSync = async () => {
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    await popupHost.getByRole("button", { name: "只拉新增" }).click();
  };
  const quickSync = async (feedback) => {
    await openQuickSync();
    await popupHost.locator("#feedback").getByText(feedback).waitFor();
  };
  await quickSync(/已新增 2 部/);
  assert.deepEqual(recentQueryOffsets, [0, 2, 4]);
  const afterRecent = await fs.readFile(snapshotPath, "utf8");
  const recentSnapshot = JSON.parse(afterRecent);
  assert.deepEqual(recentSnapshot.items.slice(0, 4312), fastSnapshot.items);
  assert.deepEqual(recentSnapshot.items.slice(4312).map(({ code, links }) => ({ code, links })), [
    { code: "NEW-001", links: [publicLink, alternateLink] }, { code: "NEW-002", links: [] }
  ]);
  await quickSync(/没有新收录作品/);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), afterRecent);
  const recentWrites = () => requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync/recent").length;
  for (const scenario of Object.keys(invalidRecentPages)) {
    popupScenario = scenario;
    const before = recentWrites();
    await openQuickSync();
    await popupHost.waitForFunction(() => document.querySelector("#catalogImportStatus").textContent.includes("读取官网目录时中断")
      || document.querySelector("#feedback").textContent.includes("已新增"), undefined, { timeout: 6000 });
    assert.match(await popupStatus.textContent(), /已保留本地快照/, `${scenario} must not accept an incomplete recent snapshot`);
    assert.equal(recentWrites(), before);
    assert.equal(await fs.readFile(snapshotPath, "utf8"), afterRecent);
    await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  }
  const aliasSync = await fetch(`${syncUrl}/recent`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseFetchedAt: recentSnapshot.fetched_at, catalog: { items: [{ code: "new_001", links: [publicLink] }] } })
  });
  assert.equal(aliasSync.status, 200);
  assert.deepEqual(await aliasSync.json(), { ok: true, added: 0 });
  assert.equal(await fs.readFile(snapshotPath, "utf8"), afterRecent);
  assert.equal((await runtime.findIntakeMetadata("NEW-001"))?.code, "NEW-001");
  const staleSync = await fetch(`${syncUrl}/recent`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseFetchedAt: fastSnapshot.fetched_at, catalog: { items: [] } })
  });
  assert.equal(staleSync.status, 409);
  popupScenario = "recent";
  const beforeReceiptRecovery = recentWrites();
  for (const [index, invalidReceipt] of ["{", '{"ok":true}'].entries()) {
    const code = `REC-${101 + index}`;
    recentRemoteItems.unshift({ code, links: [publicLink], added_at: latestAddedAt + (2 + index) * hour });
    recentReceiptOverride = invalidReceipt;
    await openQuickSync();
    await popupHost.waitForFunction((count) => {
      const feedback = document.querySelector("#feedback").textContent;
      return feedback.includes(`已重新读取本地目录，共 ${count} 部`) || /更新失败|已新增/.test(feedback);
    }, 4315 + index);
    assert.match(await popupHost.locator("#feedback").textContent(), new RegExp(`已重新读取本地目录，共 ${4315 + index} 部`),
      "a successful status with an unreadable recent receipt must reload the committed snapshot without inventing an added count");
    assert.equal(await popupHost.locator("#catalogImport").isVisible(), false);
    const applied = JSON.parse(await fs.readFile(snapshotPath, "utf8"));
    assert.equal(applied.items.at(-1).code, code);
  }
  assert.equal(recentWrites(), beforeReceiptRecovery + 2, "receipt recovery must not retry the POST");
  const recoveredSnapshot = await fs.readFile(snapshotPath, "utf8");
  await quickSync(/没有新收录作品/);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), recoveredSnapshot);
  const otherTabItem = { code: "REC-103", links: [publicLink], added_at: latestAddedAt + 4 * hour };
  const otherTabSync = await fetch(`${syncUrl}/recent`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseFetchedAt: JSON.parse(recoveredSnapshot).fetched_at, catalog: { items: [otherTabItem] } })
  });
  assert.deepEqual(await otherTabSync.json(), { ok: true, added: 1 });
  const newerSnapshot = await fs.readFile(snapshotPath, "utf8");
  recentRemoteItems.unshift({ code: "REC-104", links: [publicLink], added_at: latestAddedAt + 5 * hour }, otherTabItem);
  const beforeConflict = recentWrites();
  let hostNavigations = 0;
  popupHost.on("framenavigated", (frame) => { if (frame === popupHost.mainFrame()) hostNavigations++; });
  await openQuickSync();
  await popupStatus.getByText(/已读取最新本地目录|请刷新页面后重新拉取新增/).waitFor();
  await popupHost.waitForFunction(() => !document.querySelector("#openRecentSync").disabled);
  assert.match(await popupStatus.textContent(), /已读取最新本地目录，可以再次拉取新增/,
    "a stale tab must refresh its quick-sync base without reloading the page");
  assert.equal(recentWrites(), beforeConflict + 1, "refreshing the base must not submit another import");
  assert.equal(await fs.readFile(snapshotPath, "utf8"), newerSnapshot);
  await popupHost.getByRole("button", { name: "只拉新增" }).click();
  await popupHost.locator("#feedback").getByText(/已新增 1 部，共 4318 部/).waitFor();
  assert.equal(hostNavigations, 0);
  assert.equal(recentWrites(), beforeConflict + 2);
  const updatedSnapshot = await fs.readFile(snapshotPath, "utf8");
  assert.deepEqual(JSON.parse(updatedSnapshot).items.slice(-2).map(({ code }) => code), ["REC-103", "REC-104"]);
  await popupContext.unrouteAll({ behavior: "wait" });
  await popupContext.close();

  assert.equal((await postSync(JSON.stringify({ items: [] }))).status, 422);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), updatedSnapshot);
  assert.equal((await postSync(JSON.stringify(catalog))).status, 200);
  const latest = await fs.readFile(snapshotPath, "utf8");
  runtime.beginStop();
  assert.match((await (await postSync(JSON.stringify(catalog))).json()).error, /正在停止/);
  await runtime.stop();
  assert.equal(await fs.readFile(snapshotPath, "utf8"), latest);
  console.log("LTX filter views browser verification passed.");
} finally {
  await browser?.close();
  await temporary?.cleanup();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
