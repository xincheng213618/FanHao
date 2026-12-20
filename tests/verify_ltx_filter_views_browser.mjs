import assert from "node:assert/strict";
import { createReadStream, existsSync, statSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { chromium } from "playwright-core";
import { createLtxCatalogService } from "../src/modules/fanhao/server/catalog/ltx-catalog-service.js";
import { createCatalogRuntime } from "../src/modules/fanhao/server/catalog/runtime.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const root = fileURLToPath(new URL("../public", import.meta.url));
const locationPath = "/fanhao/ltx";
const actor = "样本甲";
const localStatus = (page, key, mode) => page.locator(
  `[data-local-filter="${key}"]${mode ? `[data-mode="${mode}"]` : ""}`
);
const fullHd = { width: 1920, height: 1080 };
const fourK = { width: 3840, height: 2160 };
const localMedia = new Map([
  ["FIX-001", [fullHd, { width: 2160, height: 3840 }]],
  ["FIX-002", [fullHd]],
  ["FIX-003", [fourK]],
  ["FIX-004", [fullHd]],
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
  if (routeSnapshot && (["/api/fanhao/ltx/sync", "/api/fanhao/ltx/sync/recent", "/api/fanhao/ltx/sync-status"].includes(url.pathname)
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
  assert.equal(await localStatus(page, "video").getAttribute("data-mode"), "include");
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
  await localStatus(page, "ltx-local").click();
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

  const parameters = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    const copy = (steps, cq) => ({ source: "library", marked: true, size: 1024, ...fullHd,
      jasna: { version: "0.13.1", model: "alpha2", steps, cq, largeCanvas: false, threshold: 0.35 } });
    const sample = [[copy(4, 28), copy(8, 21)], [copy(4, 21)], []].map((copies, i) =>
      item(i + 1, 1024, { local: { copies, library: copies.length, downloads: 0, marked: copies.length } }));
    await parameters.route(url => url.origin === origin && url.pathname.startsWith("/api/fanhao/ltx"), route => {
      const code = new URL(route.request().url()).searchParams.get("code");
      return route.fulfill({ json: code ? sample.find(entry => entry.code === code).local
        : { items: sample, libraryChecked: true, downloadsChecked: true, fetchedAt: "2026-12-01T00:00:00Z" } });
    });
    await parameters.goto(origin + locationPath);
    const select = parameters.getByLabel("LTX 参数筛选");
    await select.selectOption("jasna:steps:4");
    await select.selectOption("jasna:cq:21");
    assert.deepEqual(await parameters.locator("#grid .code").allTextContents(), ["FIX-002"]);
    await parameters.locator(".jasna-details summary").click();
    await parameters.getByText("阈值 0.35", { exact: true }).waitFor();
    assert.ok(await parameters.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await parameters.locator("#openFilterViews").click();
    await parameters.locator("#filterViewName").fill("组合参数");
    await parameters.getByRole("button", { name: "保存当前筛选" }).click();
    await parameters.locator("#resetFilterView").click();
    assert.equal(await parameters.locator("#grid .code").count(), 3);
    await parameters.locator("#openFilterViews").click();
    await parameters.getByRole("button", { name: "组合参数", exact: true }).click();
    await parameters.reload();
    await parameters.locator("#grid .code").waitFor();
    assert.deepEqual(await parameters.locator("#grid .code").allTextContents(), ["FIX-002"]);
    await parameters.locator("#jasnaChips button").last().click();
    assert.equal(await parameters.locator("#grid .code").count(), 2);
  } finally { await parameters.close(); }

  const resourcePage = await context.newPage();
  const fullResourceReply = Promise.withResolvers();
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
    const smaller = "ed2k://|file|FIX-003-small.mp4|1024|00112233445566778899aabbccddeeff|/";
    const larger = "ed2k://|file|FIX-003-large.mp4|8192|00112233445566778899aabbccddeeff|/";
    const largerSubtitled = "ed2k://|file|FIX-003-LTX-C.mp4|5120|ffeeddccbbaa99887766554433221100|/";
    const existing = { source: "library", size: 4096, ...fullHd };
    const largerItem = item(3, 0, { local: { library: 1, downloads: 0, marked: 0, copies: [existing] }, links: [
      { type: "ed2k", url: smaller, size: 1024 },
      { type: "ed2k", url: larger, size: 8192 },
      { type: "ed2k", url: largerSubtitled, size: 5120, subtitledLtx: true }
    ] });
    await resourcePage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) =>
      route.fulfill({ json: { items: [multiItem, singleItem, largerItem], libraryChecked: true, downloadsChecked: true } }));
    await resourcePage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx/local-media" && url.searchParams.get("code") === "FIX-003",
      (route) => route.fulfill({ json: { copies: [existing] } }));
    await resourcePage.goto(`${origin}${locationPath}?local=all`);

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

    await resourcePage.evaluate(() => {
      const deferredCopies = [];
      window.fixtureDeferredCodeCopies = deferredCopies;
      navigator.clipboard.writeText = (value) => {
        if (value !== "FIX-001") return Promise.resolve();
        const copy = Promise.withResolvers();
        deferredCopies.push(copy);
        return copy.promise;
      };
    });
    const code1 = resourcePage.getByRole("button", { name: "FIX-001", exact: true });
    const code2 = resourcePage.getByRole("button", { name: "FIX-002", exact: true });
    const search = resourcePage.locator("#search");
    const feedback = resourcePage.locator("#feedback");
    const isFocused = (control) => control.evaluate((element) => document.activeElement === element);
    const rejectPendingCopy = () => resourcePage.evaluate(async () => {
      window.fixtureDeferredCodeCopies.shift().reject(new DOMException("fixture denied", "NotAllowedError"));
      await Promise.resolve();
    });

    const feedbackBeforeCopy = await feedback.textContent();
    await code1.click();
    await search.focus();
    await rejectPendingCopy();
    assert.deepEqual({ focused: await isFocused(search), message: await feedback.textContent() },
      { focused: true, message: feedbackBeforeCopy }, "a delayed code copy must leave user-moved search focus and feedback alone");

    await code1.click();
    await code2.click();
    await feedback.getByText("已复制", { exact: true }).waitFor();
    await rejectPendingCopy();
    assert.deepEqual({ focused: await isFocused(code2), message: await feedback.textContent() },
      { focused: true, message: "已复制" }, "a delayed denied copy must not override the later successful code copy");

    await code1.click();
    await rejectPendingCopy();
    await feedback.getByText(/已选中文本/).waitFor();
    assert.equal(await resourcePage.evaluate(() => window.getSelection().toString()), "FIX-001",
      "an active denied copy still selects the current card code");

    const largerCard = resourcePage.locator("#grid .card").filter({ has: resourcePage.getByRole("button", { name: "FIX-003", exact: true }) });
    const largerPrimary = largerCard.locator(".copy-btn");
    assert.equal(await largerPrimary.getAttribute("href"), smaller);
    await localStatus(resourcePage, "remote-larger").click();
    assert.equal(await largerPrimary.getAttribute("href"), larger, "a card selected for a larger remote file must open a matching link");
    await resourcePage.locator("#subtitleFilter").selectOption("ltx-c");
    assert.equal(await largerPrimary.getAttribute("href"), largerSubtitled, "the card must respect the subtitle filter when choosing a larger link");
    const largerTrigger = largerCard.getByRole("button", { name: "查看 FIX-003 的 3 条资源链接" });
    await largerTrigger.click();
    assert.deepEqual(await links.evaluateAll((elements) => elements.map((link) => link.getAttribute("href"))), [smaller, larger, largerSubtitled]);
    assert.equal(await dialog.locator("#resourceLinksList li").filter({ hasText: "卡片默认" }).locator("a").getAttribute("href"), largerSubtitled);
    await resourcePage.goBack();
    await resourcePage.waitForFunction(() => document.getElementById("subtitleFilter").value === "all");
    assert.equal(await largerPrimary.getAttribute("href"), larger);
    assert.equal(await dialog.isVisible(), false, "history must close a resource dialog from the previous filter context");
    assert.ok(await isFocused(largerTrigger), "history should focus the rebuilt launcher for the same visible work");

    const resetLocalStatus = localStatus(resourcePage, "all");
    await resetLocalStatus.click();
    assert.equal(await largerPrimary.getAttribute("href"), smaller, "clearing the filters must restore the catalog default");

    const subtitleFilter = resourcePage.locator("#subtitleFilter");
    await subtitleFilter.selectOption("ltx-c");
    assert.equal(await firstLink.getAttribute("href"), alternate,
      "the default action in the LTX-C list must open a matching version");
    await trigger.click();
    assert.deepEqual(await links.evaluateAll((elements) => elements.map((link) => link.getAttribute("href"))), [primary, alternate, magnet]);
    assert.equal(await dialog.locator("#resourceLinksList li").filter({ hasText: "卡片默认" }).locator("a").getAttribute("href"), alternate);
    await resourcePage.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await subtitleFilter.selectOption("available");
    assert.equal(await firstLink.getAttribute("href"), alternate,
      "when only the LTX-C file provides Chinese subtitles, it must be the default action");
    await subtitleFilter.selectOption("all");
    assert.equal(await firstLink.getAttribute("href"), primary);
    await localStatus(resourcePage, "video").click();
    await localStatus(resourcePage, "video").click();
    await resetLocalStatus.click();
    await largerTrigger.click();
    await resourcePage.goBack();
    await localStatus(resourcePage, "video", "exclude").waitFor();
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await largerTrigger.count(), 0);
    assert.ok(await isFocused(search), "history should focus search when the work is absent from the restored filter");
    await resetLocalStatus.click();

    const refreshedPrimary = primary.replace("9G.mp4", "new-9G.mp4");
    const refreshedItem = { ...multiItem, links: [{ ...multiItem.links[0], url: refreshedPrimary }, ...multiItem.links.slice(1)] };
    await resourcePage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("preview") === "recent") {
        return route.fulfill({ json: { preview: "recent", items: [multiItem], counts: { total: 1, local: 1, marked: 0, pending: 0 },
          actors: [[actor, 1]], libraryChecked: true, downloadsChecked: true } });
      }
      await fullResourceReply.promise;
      return route.fulfill({ json: { items: [refreshedItem], libraryChecked: true, downloadsChecked: true } });
    });
    await resourcePage.goto(`${origin}${locationPath}?sort=recent`, { waitUntil: "domcontentloaded" });
    await trigger.click();
    assert.equal(await links.first().getAttribute("href"), primary);
    fullResourceReply.resolve();
    await resourcePage.waitForFunction((href) => document.querySelector("#grid .copy-btn")?.getAttribute("href") === href, refreshedPrimary);
    assert.equal(await dialog.isVisible(), false, "a resource dialog must not outlive the preview card replaced by the full catalog");
    assert.ok(await isFocused(trigger), "focus should return to the replacement card after its old resource dialog closes");
    await trigger.click();
    assert.equal(await links.first().getAttribute("href"), refreshedPrimary);
  } finally {
    fullResourceReply.resolve();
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

  const viewRaceContext = await browser.newContext();
  try {
    await viewRaceContext.route("**/*", (route) =>
      route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const currentViewsPage = await viewRaceContext.newPage();
    const staleViewsPage = await viewRaceContext.newPage();
    const viewStorageKey = "fanhao.ltx.filterViews";
    await staleViewsPage.addInitScript((key) => {
      window.fixtureDelayedViewEvents = 0;
      window.addEventListener("storage", (event) => {
        if (event.storageArea !== localStorage || event.key !== key) return;
        window.fixtureDelayedViewEvents++;
        event.stopImmediatePropagation();
      }, true);
    }, viewStorageKey);
    const viewDialog = (tab) => tab.getByRole("dialog", { name: "筛选视图" });
    const openViewDialog = (tab) => tab.getByRole("button", { name: "筛选视图", exact: true }).click();
    const saveView = async (tab, name) => {
      await viewDialog(tab).getByLabel("视图名称").fill(name);
      await viewDialog(tab).getByRole("button", { name: "保存当前筛选" }).click();
    };
    const readViews = (tab) => tab.evaluate((key) => JSON.parse(localStorage.getItem(key)), viewStorageKey);
    await currentViewsPage.goto(`${origin}${locationPath}?q=original`);
    await openViewDialog(currentViewsPage);
    await saveView(currentViewsPage, "共同视图");
    await staleViewsPage.goto(`${origin}${locationPath}?q=local`);
    await openViewDialog(staleViewsPage);
    await viewDialog(staleViewsPage).getByRole("button", { name: "共同视图", exact: true }).waitFor();

    await saveView(currentViewsPage, "另一页视图");
    await staleViewsPage.waitForFunction(() => window.fixtureDelayedViewEvents === 1);
    assert.equal(await viewDialog(staleViewsPage).getByRole("button", { name: "另一页视图", exact: true }).count(), 0);
    await saveView(staleViewsPage, "本页视图");
    const afterSavingFromStaleTab = await readViews(staleViewsPage);

    await viewDialog(currentViewsPage).getByRole("button", { name: "关闭筛选视图" }).click();
    await currentViewsPage.locator("#search").fill("updated");
    await openViewDialog(currentViewsPage);
    await saveView(currentViewsPage, "共同视图");
    await staleViewsPage.waitForFunction(() => window.fixtureDelayedViewEvents === 2);
    const latestViews = await readViews(currentViewsPage);
    await viewDialog(staleViewsPage).getByRole("button", { name: "删除 共同视图" }).click();
    const afterDeletingFromStaleTab = await readViews(currentViewsPage);
    assert.deepEqual(afterSavingFromStaleTab.map(({ name }) => name), ["本页视图", "另一页视图", "共同视图"],
      "saving while the other tab's notification is delayed must preserve its view");
    assert.deepEqual(afterDeletingFromStaleTab, latestViews, "an older rendered row must not delete a newer version of its view");
    await viewDialog(staleViewsPage).getByText("此视图已更改，请重新选择。").waitFor();

    await viewDialog(currentViewsPage).getByRole("button", { name: "关闭筛选视图" }).click();
    await currentViewsPage.locator("#search").fill("updated again");
    await openViewDialog(currentViewsPage);
    await saveView(currentViewsPage, "共同视图");
    await staleViewsPage.waitForFunction(() => window.fixtureDelayedViewEvents === 3);
    const commonView = viewDialog(staleViewsPage).getByRole("button", { name: "共同视图", exact: true });
    await commonView.click();
    assert.equal(new URL(staleViewsPage.url()).searchParams.get("q"), "local", "an outdated view must leave current filters alone");
    await commonView.click();
    assert.equal(new URL(staleViewsPage.url()).searchParams.get("q"), "updated again");

    await staleViewsPage.evaluate((key) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === key) throw new DOMException("fixture storage unavailable", "QuotaExceededError");
        return set.call(this, name, value);
      };
    }, viewStorageKey);
    await openViewDialog(staleViewsPage);
    await saveView(staleViewsPage, "临时视图一");
    await saveView(staleViewsPage, "临时视图二");
    await viewDialog(staleViewsPage).getByText("浏览器存储不可用，这次更改仅在当前页面生效。").waitFor();
    assert.deepEqual(await viewDialog(staleViewsPage).locator("#savedFilterViews li button:first-child").allTextContents(),
      ["临时视图二", "临时视图一", "共同视图", "本页视图", "另一页视图"]);

    const observingViewsPage = await viewRaceContext.newPage();
    await observingViewsPage.goto(`${origin}${locationPath}`);
    await openViewDialog(observingViewsPage);
    const observingDialog = viewDialog(observingViewsPage);
    const focused = (control) => control.evaluate((element) => document.activeElement === element);
    const watchedRemoval = observingDialog.getByRole("button", { name: "删除 本页视图", exact: true });
    await watchedRemoval.focus();
    await saveView(currentViewsPage, "新视图");
    await observingDialog.getByRole("button", { name: "新视图", exact: true }).waitFor();
    assert.equal(await focused(watchedRemoval), true, "an external addition must keep focus on the same row and action");

    await viewDialog(currentViewsPage).getByRole("button", { name: "删除 本页视图", exact: true }).click();
    await watchedRemoval.waitFor({ state: "detached" });
    const nextView = observingDialog.getByRole("button", { name: "另一页视图", exact: true });
    assert.equal(await focused(nextView), true, "a removed row must hand focus to the closest remaining view");
    await observingViewsPage.keyboard.press("Enter");
    await observingDialog.waitFor({ state: "hidden" });
    assert.equal(new URL(observingViewsPage.url()).searchParams.get("q"), "original");

    await openViewDialog(observingViewsPage);
    const draftName = observingDialog.getByLabel("视图名称");
    await draftName.fill("尚未保存");
    await saveView(currentViewsPage, "再次更新");
    await observingDialog.getByRole("button", { name: "再次更新", exact: true }).waitFor();
    assert.equal(await focused(draftName), true, "an external update must leave focus outside the saved rows alone");
    assert.equal(await draftName.inputValue(), "尚未保存");

    await observingDialog.getByRole("button", { name: "再次更新", exact: true }).focus();
    await currentViewsPage.evaluate(() => localStorage.clear());
    await observingDialog.getByText("此浏览器还没有保存筛选。").waitFor();
    assert.equal(await focused(draftName), true, "clearing all views must move focus to the name field");

    await observingViewsPage.evaluate(() => {
      const copies = [];
      window.fixtureViewCopies = copies;
      navigator.clipboard.writeText = () => {
        const copy = Promise.withResolvers();
        copies.push(copy);
        return copy.promise;
      };
    });
    const copyView = observingDialog.getByRole("button", { name: "复制当前筛选链接" });
    const fallback = observingDialog.getByLabel("当前筛选链接");
    const viewStatus = observingDialog.locator("#filterViewsStatus");
    const rejectViewCopy = (index) => observingViewsPage.evaluate(async (pending) => {
      window.fixtureViewCopies[pending].reject(new DOMException("fixture clipboard unavailable", "NotAllowedError"));
      await Promise.resolve();
    }, index);

    await copyView.click();
    await saveView(observingViewsPage, "复制期间保存");
    await viewStatus.getByText("已保存「复制期间保存」。").waitFor();
    await draftName.focus();
    await rejectViewCopy(0);
    assert.deepEqual([await viewStatus.textContent(), await fallback.isVisible(), await focused(draftName)],
      ["已保存「复制期间保存」。", false, true], "a clipboard failure must not override the later save or move focus");

    await copyView.click();
    await copyView.click();
    await observingViewsPage.evaluate(() => window.fixtureViewCopies[2].resolve());
    await viewStatus.getByText("已复制当前筛选链接。").waitFor();
    await rejectViewCopy(1);
    assert.deepEqual([await viewStatus.textContent(), await fallback.isVisible(), await focused(copyView)],
      ["已复制当前筛选链接。", false, true], "an earlier clipboard failure must leave the newer copy outcome alone");

    await copyView.click();
    await draftName.fill("继续编辑");
    await rejectViewCopy(3);
    assert.deepEqual([await draftName.inputValue(), await fallback.isVisible(), await focused(draftName)],
      ["继续编辑", false, true], "a clipboard fallback must not interrupt editing the view name");
  } finally {
    await viewRaceContext.close();
  }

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
  const waitForResolutions = () => page.waitForFunction(() => !document.querySelector("#results").textContent.includes("正在读取"));
  const marked = localStatus(page, "marked");
  await marked.click();
  await marked.click();
  const uhd = localStatus(page, "uhd");
  await uhd.click();
  await waitForResolutions();
  assert.deepEqual((await codes()).sort(), ["FIX-001", "FIX-003"]);
  assert.equal(new URL(page.url()).searchParams.get("local"), "unmarked-4k");
  const resolutionReads = requests.filter(({ url }) => url.pathname === "/api/fanhao/ltx/local-media");
  assert.deepEqual(resolutionReads.map(({ url }) => url.searchParams.get("code")).sort(), ["FIX-001", "FIX-002", "FIX-003", "FIX-004"]);
  await uhd.click();
  assert.deepEqual((await codes()).sort(), ["FIX-002", "FIX-004"]);
  assert.equal(requests.filter(({ url }) => url.pathname === "/api/fanhao/ltx/local-media").length, resolutionReads.length);
  await page.goto(`${origin}${locationPath}?local=unmarked`);
  await waitCount(4);
  assert.deepEqual((await codes()).sort(), ["FIX-001", "FIX-002", "FIX-003", "FIX-004"]);
  assert.deepEqual(errors, []);
  await localStatus(page, "all").click();

  const localStatusContext = await browser.newContext({ viewport: { width: 390, height: 780 } });
  try {
    await localStatusContext.route("**/*", (route) =>
      route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const aCopy = { ...fullHd, source: "library", size: 1024, markedA: true };
    const catalog = items.map((item) => item.code === "FIX-002"
      ? { ...item, local: { ...item.local, markedA: 1, copies: [aCopy] } } : item);
    await localStatusContext.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) =>
      route.fulfill({ json: { items: catalog, libraryChecked: true, downloadsChecked: true } }));
    const catalogUrl = `${origin}${locationPath}`;
    const tab = await localStatusContext.newPage();
    const assertCodes = async (page, expected) => {
      await page.waitForFunction((codes) => {
        const shown = [...document.querySelectorAll("#grid .code")].map((code) => code.textContent).sort();
        return JSON.stringify(shown) === JSON.stringify(codes);
      }, expected);
    };
    const allCodes = items.map(({ code }) => code);
    const unmarkedCodes = allCodes.slice(0, 5);
    const localUnmarkedCodes = allCodes.slice(0, 4);
    await tab.goto(catalogUrl);
    const marked = localStatus(tab, "marked");
    await assertCodes(tab, allCodes);
    await localStatus(tab, "marked", "neutral").waitFor();
    await marked.press("Space");
    await localStatus(tab, "marked", "include").waitFor();
    await assertCodes(tab, ["FIX-006"]);
    await marked.press("Enter");
    await localStatus(tab, "marked", "exclude").waitFor();
    await assertCodes(tab, unmarkedCodes);
    assert.equal(await tab.getByRole("button", { name: "排除 文件已标 LTX", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(new URL(tab.url()).searchParams.get("local"), "not:marked");
    await marked.press("Space");
    await localStatus(tab, "marked", "neutral").waitFor();
    await assertCodes(tab, allCodes);

    await localStatus(tab, "video").click();
    await marked.click();
    await marked.click();
    await assertCodes(tab, localUnmarkedCodes);
    await tab.reload();
    await assertCodes(tab, localUnmarkedCodes);
    await tab.close();

    const reopened = await localStatusContext.newPage();
    await reopened.goto(catalogUrl);
    await localStatus(reopened, "video", "include").waitFor();
    await localStatus(reopened, "marked", "exclude").waitFor();
    await assertCodes(reopened, localUnmarkedCodes);

    await reopened.goto(`${catalogUrl}?local=marked`);
    await assertCodes(reopened, ["FIX-006"]);
    await localStatus(reopened, "video", "neutral").waitFor();
    await reopened.goto(catalogUrl);
    await assertCodes(reopened, localUnmarkedCodes);

    await localStatus(reopened, "all").click();
    await assertCodes(reopened, allCodes);
    await reopened.goto(catalogUrl);
    await localStatus(reopened, "video", "neutral").waitFor();
    await localStatus(reopened, "marked", "neutral").waitFor();
    await assertCodes(reopened, allCodes);

    const markedA = localStatus(reopened, "a");
    await markedA.click();
    await localStatus(reopened, "a", "include").waitFor();
    assert.equal(await reopened.getByRole("button", { name: "A 标记", exact: true }).getAttribute("aria-pressed"), "true");
    await assertCodes(reopened, ["FIX-002"]);
    await markedA.click();
    await localStatus(reopened, "a", "exclude").waitFor();
    assert.equal(await reopened.getByRole("button", { name: "排除 A 标记", exact: true }).getAttribute("aria-pressed"), "true");
    await assertCodes(reopened, allCodes.filter((code) => code !== "FIX-002"));
    await markedA.click();
    await localStatus(reopened, "a", "neutral").waitFor();
    await assertCodes(reopened, allCodes);
  } finally {
    await localStatusContext.close();
  }

  const probeFailurePage = await context.newPage();
  try {
    let probeState = "busy";
    const fixtureProbe = (url) => url.origin === origin && url.pathname === "/api/fanhao/ltx/local-media"
      && url.searchParams.get("code") === "FIX-002";
    await probeFailurePage.route(fixtureProbe, (route) => {
      if (probeState === "busy") return route.fulfill({ status: 503, json: { error: "fixture probe busy" } });
      if (probeState === "unknown") return route.fulfill({ json: { copies: [{ width: null, height: null }] } });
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

    probeState = "unknown";
    const unknownDimensions = probeFailurePage.waitForResponse((response) => fixtureProbe(new URL(response.url())) && response.ok());
    await probeFailurePage.getByRole("button", { name: "重读本地状态" }).click();
    await unknownDimensions;
    await waitForProbes();
    assert.deepEqual(await rows.allTextContents(), ["FIX-004"], "an unknown resolution cannot confirm a non-4K item");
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
    const uhd = localStatus(probeFailurePage, "uhd");
    await uhd.click();
    await uhd.click();
    await reload.click();
    await rows.filter({ hasText: "FIX-002" }).waitFor();
    await waitForProbes();
    assert.deepEqual(await rows.allTextContents(), ["FIX-001", "FIX-002", "FIX-003"]);
    assert.doesNotMatch(await probeFailurePage.locator("#results").textContent(), /分辨率读取失败/);
    await localStatus(probeFailurePage, "all").click();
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
    const confirmed = probeSelectionPage.locator("#status button.confirmed");
    await confirmed.focus();
    const focusedConfirmation = await confirmed.elementHandle();
    await probeSelectionPage.evaluate(() => {
      for (const [, current] of window.fixtureSelectionProbes.values()) current.release();
    });
    await probeSelectionPage.locator("#results").getByText(/^3 部 ·/).waitFor();
    assert.deepEqual(await codes.allTextContents(), ["FIX-001", "FIX-002", "FIX-003"]);
    assert.equal(await confirmed.locator("i").textContent(), "3");
    assert.equal(await focusedConfirmation.evaluate((button) => button === document.activeElement), true,
      "completing local resolution probes must keep keyboard focus on the confirmation filter");
    await probeSelectionPage.keyboard.press("Enter");
    assert.equal(new URL(probeSelectionPage.url()).searchParams.get("status"), "confirmed");
    assert.equal(await confirmed.getAttribute("aria-pressed"), "true");
    await probeSelectionPage.keyboard.press("Tab");
    assert.equal(await probeSelectionPage.locator("#status button.pending")
      .evaluate((button) => button === document.activeElement), true);
  } finally {
    await probeSelectionPage.close();
  }

  const composingSearchPage = await context.newPage();
  const releaseComposingCatalog = Promise.withResolvers();
  try {
    await composingSearchPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      await releaseComposingCatalog.promise;
      return route.fulfill({ json: { items, libraryChecked: true, downloadsChecked: true } });
    });
    await composingSearchPage.goto(`${origin}${locationPath}?q=FIX-001`, { waitUntil: "domcontentloaded" });
    const search = composingSearchPage.locator("#search");
    assert.equal(await search.inputValue(), "FIX-001");
    await search.evaluate((input) => input.addEventListener("input", (event) => {
      input.dataset.fixtureComposing = String(event.isTrusted && event.isComposing);
    }));
    await search.focus();
    await composingSearchPage.keyboard.press("ControlOrMeta+a");
    const ime = await context.newCDPSession(composingSearchPage);
    const draft = "未确认的候选文字";
    await ime.send("Input.imeSetComposition", { text: draft, selectionStart: draft.length, selectionEnd: draft.length });
    assert.equal(await search.inputValue(), draft);
    assert.equal(await search.getAttribute("data-fixture-composing"), "true");
    assert.equal(new URL(composingSearchPage.url()).searchParams.get("q"), "FIX-001");

    releaseComposingCatalog.resolve();
    await composingSearchPage.locator("#results").getByText(/^\d+ 部 ·/).waitFor();
    const codes = composingSearchPage.locator("#grid .code");
    assert.deepEqual(await codes.allTextContents(), ["FIX-001"],
      "an asynchronous catalog render must use the committed query during IME composition");
    assert.equal(await search.inputValue(), draft, "the browser must retain the in-progress composition");

    await ime.send("Input.insertText", { text: "FIX-002" });
    await composingSearchPage.waitForURL((url) => url.searchParams.get("q") === "FIX-002");
    assert.equal(await search.inputValue(), "FIX-002");
    assert.deepEqual(await codes.allTextContents(), ["FIX-002"], "committing the composition must apply the new query");
  } finally {
    releaseComposingCatalog.resolve();
    await composingSearchPage.close();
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

  const batchHistoryPage = await context.newPage();
  batchHistoryPage.setDefaultTimeout(5000);
  try {
    const local = { library: 1, downloads: 0, marked: 0, copies: [{ source: "library", size: 512 }] };
    const catalog = [item(1, 1024, { local }), item(2, 1024, { local }), item(3, 1024, { local: { ...local, marked: 1 } }),
      item(4, 1024, { local: { library: 0, downloads: 0, marked: 0 } })];
    await batchHistoryPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) =>
      route.fulfill({ json: { items: catalog, libraryChecked: true, downloadsChecked: true } }));
    const largerUrl = `${origin}${locationPath}?local=remote-larger`;
    await batchHistoryPage.goto(largerUrl);
    await batchHistoryPage.locator("#grid .code").getByText("FIX-003").waitFor();
    await batchHistoryPage.evaluate(() => {
      const writes = [];
      const firstWrite = Promise.withResolvers();
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
      navigator.clipboard.writeText = async (value) => {
        writes.push(value);
        if (writes.length === 1) await firstWrite.promise;
      };
      window.fixtureBatchHistory = { writes, release: firstWrite.resolve };
    });
    await localStatus(batchHistoryPage, "all").click();
    await batchHistoryPage.waitForURL(`${origin}${locationPath}`);
    const openBatch = batchHistoryPage.getByRole("button", { name: /批量操作/ });
    const dialog = batchHistoryPage.getByRole("dialog", { name: "批量操作" });
    await openBatch.click();
    await dialog.getByRole("button", { name: "逐条添加 2 条" }).click();
    await batchHistoryPage.waitForFunction(() => window.fixtureBatchHistory.writes.length === 1);

    await batchHistoryPage.evaluate(() => history.back());
    await batchHistoryPage.waitForURL(largerUrl);
    await localStatus(batchHistoryPage, "remote-larger", "include").waitFor();
    assert.equal(await dialog.isVisible(), false, "filter history traversal must close the batch from the previous selection");

    await openBatch.click();
    assert.equal(await dialog.locator("#batchMode").inputValue(), "larger", "the reopened batch must use the restored filter's default mode");
    await batchHistoryPage.evaluate(() => window.fixtureBatchHistory.release());
    await dialog.locator("#batchStatus").getByText(/已写入剪贴板 1\/2 条。筛选条件已变更/).waitFor();
    assert.deepEqual(await batchHistoryPage.evaluate(() => window.fixtureBatchHistory.writes), ["magnet:?xt=fixture1"]);
    assert.deepEqual(await dialog.locator("#batchList strong").allTextContents(), ["FIX-002", "FIX-003"]);
    assert.equal(await dialog.getByRole("button", { name: "逐条添加 2 条" }).isEnabled(), true);

    const mode = dialog.locator("#batchMode");
    const closeBatch = dialog.getByRole("button", { name: "关闭", exact: true });
    const allUrl = `${origin}${locationPath}`;
    await closeBatch.click();
    await batchHistoryPage.goForward();
    await batchHistoryPage.waitForURL(allUrl);
    await openBatch.click();
    await mode.selectOption("missing");
    await dialog.getByRole("button", { name: "逐条添加 1 条" }).waitFor();
    assert.deepEqual(await dialog.locator("#batchList strong").allTextContents(), ["FIX-004"]);
    await closeBatch.click();

    await batchHistoryPage.goBack();
    await batchHistoryPage.waitForURL(largerUrl);
    await openBatch.click();
    assert.equal(await mode.inputValue(), "larger");
    await closeBatch.click();
    await batchHistoryPage.goForward();
    await batchHistoryPage.waitForURL(allUrl);
    await openBatch.click();
    assert.equal(await mode.inputValue(), "missing", "the larger filter's automatic mode must not overwrite the user's earlier selection");
    await dialog.getByRole("button", { name: "逐条添加 1 条" }).waitFor();
    assert.deepEqual(await dialog.locator("#batchList strong").allTextContents(), ["FIX-004"]);
    assert.deepEqual(await batchHistoryPage.evaluate(() => window.fixtureBatchHistory.writes), ["magnet:?xt=fixture1"]);
  } finally {
    await batchHistoryPage.close();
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

  const changingLocalIndexPage = await context.newPage();
  changingLocalIndexPage.setDefaultTimeout(5000);
  try {
    const original = Array.from({ length: 26 }, (_, index) => ({ id: `RACE-${String(index + 1).padStart(3, "0")}` }));
    const afterRemoval = original.slice(1);
    const offsets = [];
    const limits = [];
    let firstPageSource = original;
    let updatedSource = afterRemoval;
    let changed = false;
    let repeatedlyChanging = false;
    let versioned = false;
    let replaceDuringDetail = false;
    let emptyPageOffset = null;
    await changingLocalIndexPage.route(`${origin}/api/fanhao/search?**`, (route) => {
      const params = new URL(route.request().url()).searchParams;
      const offset = Number(params.get("offset"));
      const limit = Number(params.get("limit"));
      offsets.push(offset);
      limits.push(limit);
      if (offset > 0) changed = true;
      const current = (repeatedlyChanging ? offset === 0 : !changed) ? firstPageSource : updatedSource;
      if (versioned) assert.equal(params.get("indexRevision"), "1");
      const indexRevision = current === firstPageSource ? "1".repeat(64) : "2".repeat(64);
      return route.fulfill({ json: { works: offset === emptyPageOffset ? [] : current.slice(offset, offset + limit), total: current.length,
        ...(versioned ? { indexRevision } : {}) } });
    });
    await changingLocalIndexPage.route(`${origin}/api/works/*`, (route) => {
      const code = new URL(route.request().url()).pathname.split("/").at(-1);
      if (replaceDuringDetail && code === "RACE-026") {
        changed = true;
        return route.fulfill({ status: 404, json: { error: "work no longer in index" } });
      }
      return route.fulfill({ json: { work: { title: code, infoSummary: { code },
        videos: [{ name: `${code} [LTX 本地].mp4`, id: code, size: 512 }] } } });
    });
    await changingLocalIndexPage.route(`${origin}/api/playinfo/*`, (route) => route.fulfill({ json: fullHd }));
    await changingLocalIndexPage.goto(`${origin}${locationPath}?local=ltx-local`);
    const results = changingLocalIndexPage.locator("#results");
    await results.getByText(/^25 部 ·/).waitFor();
    const matching = async (query) => {
      await changingLocalIndexPage.locator("#search").fill(query);
      return changingLocalIndexPage.locator("#grid .code").allTextContents();
    };
    assert.deepEqual({ removed: await matching("RACE-001"), shifted: await matching("RACE-025") },
      { removed: [], shifted: ["RACE-025"] }, "cross-page removal must not publish a ghost row or skip the shifted live row");
    assert.deepEqual(offsets, [0, 24, 0, 24], "a changing total should restart the private index scan once");

    await matching("");
    firstPageSource = afterRemoval;
    updatedSource = original.slice(0, -1);
    changed = false;
    const sameTotalStart = offsets.length;
    const secondPage = changingLocalIndexPage.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/fanhao/search" && url.searchParams.get("offset") === "24";
    });
    const reload = changingLocalIndexPage.getByRole("button", { name: "重读本地状态" });
    await reload.click();
    await secondPage;
    await changingLocalIndexPage.waitForFunction(() => !document.getElementById("results").textContent.includes("正在读取本机馆藏"));
    const browseCount = (await results.textContent()).split(" 部")[0];
    assert.deepEqual({ count: browseCount, inserted: await matching("RACE-001"), removed: await matching("RACE-026") },
      { count: "25", inserted: ["RACE-001"], removed: [] }, "same-total page overlap must not hide the new first item");
    assert.deepEqual(offsets.slice(sameTotalStart), [0, 24, 0, 24], "a repeated work ID should restart the scan once");

    await matching("");
    firstPageSource = afterRemoval;
    updatedSource = [...original.slice(0, -2), original.at(-1)];
    changed = false;
    versioned = true;
    const noOverlapStart = offsets.length;
    const unchangedSecondPage = changingLocalIndexPage.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/fanhao/search" && url.searchParams.get("offset") === "24";
    });
    await reload.click();
    await unchangedSecondPage;
    await changingLocalIndexPage.waitForFunction(() => !document.getElementById("results").textContent.includes("正在读取本机馆藏"));
    assert.deepEqual({ inserted: await matching("RACE-001"), removed: await matching("RACE-025") },
      { inserted: ["RACE-001"], removed: [] }, "a same-total replacement inside the first page must not mix index generations");
    assert.deepEqual(offsets.slice(noOverlapStart), [0, 24, 0, 24, 0]);

    await matching("");
    firstPageSource = [original.at(-1)];
    updatedSource = [{ id: "RACE-027" }];
    changed = false;
    replaceDuringDetail = true;
    const detailRaceStart = limits.length;
    const obsoleteDetail = changingLocalIndexPage.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/works/RACE-026" && response.status() === 404);
    await reload.click();
    await obsoleteDetail;
    await changingLocalIndexPage.waitForFunction(() => !document.getElementById("results").textContent.includes("正在读取本机馆藏"));
    assert.deepEqual(await changingLocalIndexPage.locator("#grid .code").allTextContents(), ["RACE-027"],
      "replacement during the last detail read must not publish an empty catalogue from the older index page");
    assert.deepEqual(limits.slice(detailRaceStart), [24, 1, 24, 1],
      "the one-row verification detects the change and checks the successful retry");
    replaceDuringDetail = false;

    await matching("RACE-027");
    firstPageSource = updatedSource = original.slice(0, -1);
    versioned = true;
    for (const missingOffset of [24, 0]) {
      emptyPageOffset = missingOffset;
      const incompleteStart = offsets.length;
      const incomplete = changingLocalIndexPage.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === "/api/fanhao/search" && Number(url.searchParams.get("offset")) === missingOffset;
      });
      await reload.click();
      await incomplete;
      await changingLocalIndexPage.waitForFunction(() => !document.getElementById("results").textContent.includes("正在读取本机馆藏"));
      assert.match(await results.textContent(), /本机 LTX 馆藏在读取期间发生变化/,
        "empty pages before the advertised end must not publish a partial index");
      assert.deepEqual(await changingLocalIndexPage.locator("#grid .code").allTextContents(), ["RACE-027"],
        "an incomplete index read must retain the last complete local rows");
      assert.deepEqual(offsets.slice(incompleteStart), missingOffset ? [0, 24, 0, 24] : [0, 0]);
    }
    emptyPageOffset = null;
    firstPageSource = original;
    updatedSource = afterRemoval;
    repeatedlyChanging = true;
    versioned = false;
    const repeatedStart = offsets.length;
    let inconsistentPages = 0;
    const lastInconsistentPage = changingLocalIndexPage.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/fanhao/search" && url.searchParams.get("offset") === "24" && ++inconsistentPages === 2;
    });
    await reload.click();
    await lastInconsistentPage;
    await results.getByText(/本机 LTX 馆藏在读取期间发生变化/).waitFor();
    assert.deepEqual(await changingLocalIndexPage.locator("#grid .code").allTextContents(), ["RACE-027"],
      "repeated changes must retain the last complete rows and offer an explicit retry");
    assert.deepEqual(offsets.slice(repeatedStart), [0, 24, 0, 24], "an unstable index should not retry without a bound");
  } finally {
    await changingLocalIndexPage.close();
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
    const localUhd = localStatus(localOnlyPage, "uhd");
    await localUhd.click();
    await localOnlyPage.locator("#results").getByText(/^0 部 ·/).waitFor();
    assert.equal(await cards.count(), 0, "the indexed HD copy is excluded by the 4K condition");
    copyRevision = "replacement";
    await reloadLocal.click();
    await media.getByText(/3840×2160/).waitFor();
    assert.deepEqual(await cards.allTextContents(), ["LOCAL-061"], "the same code should display the replacement video");
    await localUhd.click();
    await localUhd.click();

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
    await localStatus(localOnlyPage, "all").click();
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
  const directReload = { release: Promise.withResolvers(), started: Promise.withResolvers() };
  const fullReload = { release: Promise.withResolvers(), started: Promise.withResolvers() };
  let pendingReload;
  try {
    const oldCopy = { source: "library", size: 1024 ** 3, marked: true, ltxLocal: true };
    const catalogItem = item(27, 1024, { local: { library: 1, downloads: 0, marked: 1, ltxLocal: 1, copies: [oldCopy] } });
    let replacement = false;
    let indexReads = 0;
    const catalogReads = [];
    await independentReloadPage.addInitScript(() => {
      const fetch = window.fetch.bind(window);
      const signals = window.fixtureLocalReloadSignals = [];
      window.fetch = (input, options) => {
        if (new URL(input, location.href).pathname === "/api/fanhao/search") signals.push(options.signal);
        return fetch(input, options);
      };
    });
    await independentReloadPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      catalogReads.push(new URL(route.request().url()).searchParams.get("refresh"));
      await releaseSlowCatalog.promise;
      return route.fulfill({ json: { items: [catalogItem], libraryChecked: true, downloadsChecked: true } });
    });
    await independentReloadPage.route(`${origin}/api/fanhao/search?**`, async (route) => {
      indexReads++;
      const held = pendingReload;
      if (held) {
        held.started.resolve();
        await held.release.promise;
      }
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
    const reload = independentReloadPage.getByRole("button", { name: "重读本地状态" });
    await localStatus(independentReloadPage, "all").click();
    assert.equal(await reload.isDisabled(), true, "other filters still wait for the pending catalog");
    await localStatus(independentReloadPage, "ltx-local").click();
    assert.equal(await independentReloadPage.getByRole("button", { name: "更新目录" }).isDisabled(), true);
    replacement = true;
    pendingReload = directReload;
    await reload.click();
    await directReload.started.promise;
    await reload.evaluate(button => { button.click(); button.click(); });
    assert.deepEqual(await independentReloadPage.evaluate(() => window.fixtureLocalReloadSignals.map(signal => signal.aborted)), [true, false],
      "repeat clicks must share the pending local recheck without aborting it");
    directReload.release.resolve();
    await media.getByText(/3840×2160/).waitFor();

    releaseSlowCatalog.resolve();
    await independentReloadPage.locator("#grid .copy-btn").waitFor();
    await media.getByText(/3840×2160/).waitFor();
    assert.match(await independentReloadPage.locator("#localVolume").textContent(), /2\.00 GiB · 1 份/);
    assert.equal(indexReads, 2, "the late catalog must not restart or replace the direct library recheck");
    assert.ok(catalogReads.length > 0 && catalogReads.every((refresh) => refresh === null), "local recheck shares the pending catalog read");

    pendingReload = fullReload;
    await reload.click();
    await fullReload.started.promise;
    await independentReloadPage.waitForFunction(() => !document.querySelector("#syncCatalog").disabled);
    await reload.evaluate(button => button.click());
    assert.deepEqual(await independentReloadPage.evaluate(() => window.fixtureLocalReloadSignals.map(signal => signal.aborted)), [true, true, false],
      "the local recheck still owns repeat clicks after the full catalog settles");
    assert.deepEqual(catalogReads, [null, "1"]);
    fullReload.release.resolve();
    await independentReloadPage.waitForFunction(() => !document.getElementById("results").textContent.includes("正在读取本机馆藏"));
    assert.equal(indexReads, 3);
    await localStatus(independentReloadPage, "all").click();
  } finally {
    releaseSlowCatalog.resolve();
    directReload.release.resolve();
    fullReload.release.resolve();
    await independentReloadPage.close();
  }

  temporary = createVerifiedTempDir("fanhao-ltx-sync-");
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
    // Use the actual catalog projection so the browser cannot rely on a key absent from the API.
    const aliasSnapshot = path.join(temporary.tempDir, "alias-catalog.json");
    const aliases = ["FIX-00061", "FIX-00062"].map((code) => ({ code, actors: [actor], links: ["magnet:?xt=fixture"], score: 8 }));
    await fs.writeFile(aliasSnapshot, JSON.stringify({ schema_version: 1, items: aliases }));
    const db = new DatabaseSync(":memory:");
    const aliasCatalog = createLtxCatalogService({ snapshotPath: aliasSnapshot, getDb: () => db, incomingRoots: [], coverUrl: () => "" });
    try {
      db.exec(`
        CREATE TABLE works (id INTEGER PRIMARY KEY, code_search TEXT);
        INSERT INTO works VALUES (61, 'fix061'), (62, 'fix062');
        CREATE TABLE local_works (id INTEGER PRIMARY KEY, local_path TEXT);
        CREATE TABLE local_files (file_path TEXT, file_id TEXT, size INTEGER, modified_at TEXT,
          work_id INTEGER, local_work_id INTEGER, file_type TEXT, ext TEXT);
      `);
      const insert = db.prepare("INSERT INTO local_files VALUES (?, ?, 1, '', ?, ?, 'video', '.mp4')");
      for (const number of [61, 62]) {
        const file = path.join(temporary.tempDir, `FIX-0${number} [LTX 本地].mp4`);
        await fs.writeFile(file, "x");
        insert.run(file, String(number), number, number);
      }
      const projected = await aliasCatalog.read();
      assert.deepEqual(projected.items.map(({ key, local }) => [key, local.ltxLocal]), [["fix061", 1], ["fix062", 1]]);
      catalogItems.push(...projected.items);
    } finally {
      await aliasCatalog.stop();
      db.close();
    }
    let removed = false, localReads = 0;
    await localRemovalPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", async (route) => {
      await releaseOldCatalog.promise;
      return route.fulfill({ json: { items: catalogItems, libraryChecked: true, downloadsChecked: true } });
    });
    await localRemovalPage.route(`${origin}/api/fanhao/search?**`, (route) => {
      localReads++;
      const codes = removed ? ["FIX-062"] : ["FIX-058", "FIX-059", "FIX-061", "FIX-062"];
      const works = codes.map((id) => ({ id }));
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
    await cards.filter({ hasText: "FIX-061" }).waitFor();
    await cards.filter({ hasText: "FIX-062" }).waitFor();
    removed = true;
    await localRemovalPage.getByRole("button", { name: "重读本地状态" }).click();
    await cards.filter({ hasText: "FIX-059" }).waitFor({ state: "detached" });
    assert.deepEqual(await cards.allTextContents(), ["FIX-062"]);
    releaseOldCatalog.resolve();
    await cards.filter({ hasText: "FIX-060" }).waitFor();
    assert.deepEqual(await cards.allTextContents(), ["FIX-059", "FIX-060", "FIX-00062"],
      "a late catalog must reconcile zero-padded aliases, preserve the catalog-only fallback and never restore removed copies");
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
    await results.getByText(/^11 部 ·/).waitFor();
    await localStatus(localMergePage, "ltx-local").click();
    await results.getByText(/^36 部 ·/).waitFor();
    await localStatus(localMergePage, "all").click();
    await results.getByText(/^11 部 ·/).waitFor();
    assert.deepEqual(await localMergePage.locator("#grid .code").allTextContents(), ["AAA-1", "AAA-2", "AAA-3"]);
    await localStatus(localMergePage, "ltx-local").click();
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
    await localStatus(localMergePage, "all").click();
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
    const batchItem = { ...catalogItem, links: [{ ...catalogItem.links[0], size: 3 * oldCopy.size, sizeMatch: false }],
      local: { library: 0, downloads: 0, marked: 0, ltxLocal: 0, copies: [] } };
    let replacementIndexed = false;
    let localUnavailable = false;
    let snapshotRecovered = false;
    let checkBatch = false;
    const missingSnapshot = "测试目录暂不可读取";
    await overlappingLocalPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
      if (!snapshotRecovered && new URL(route.request().url()).searchParams.get("refresh") === "1") {
        replacementIndexed = true;
        return route.fulfill({ status: 503, json: { error: missingSnapshot } });
      }
      const items = [checkBatch ? batchItem : snapshotRecovered ? recoveredItem : catalogItem];
      return route.fulfill({ json: { items, libraryChecked: true, downloadsChecked: true } });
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

    checkBatch = true;
    localUnavailable = true;
    const openBatch = overlappingLocalPage.getByRole("button", { name: /批量操作/ });
    await openBatch.click();
    const dialog = overlappingLocalPage.getByRole("dialog", { name: "批量操作" });
    await dialog.locator("#batchMode").selectOption("larger");
    await overlappingLocalPage.locator("#results").getByText(/读取本机 LTX 馆藏失败/).waitFor();
    assert.ok(await dialog.getByRole("button", { name: /逐条添加/ }).isDisabled(),
      "an unavailable local index must prevent batching from retained library rows even after a successful catalog refresh");
    await dialog.locator("#batchSummary").getByText(/本机 LTX 馆藏读取失败/).waitFor();
    assert.equal(await dialog.locator("#batchList li").count(), 0);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    localUnavailable = false;
    await openBatch.click();
    await dialog.getByRole("button", { name: "逐条添加 1 条" }).waitFor();
    assert.deepEqual(await dialog.locator("#batchList strong").allTextContents(), [code]);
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

    await localStatus(newlyIndexedPage, "ltx-local").click();
    await localStatus(newlyIndexedPage, "ltx-local", "exclude").waitFor();
    await newlyIndexedPage.locator("#results").getByText(/^0 部 ·/).waitFor();
    assert.equal(await card.count(), 0, "exclusion also respects local copies discovered only in the index");
    await localStatus(newlyIndexedPage, "all").click();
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
      if (search) {
        const searchInput = startupPage.locator("#search");
        await searchInput.fill(search);
        assert.equal(await startupCards.count(), 0, "the unfiltered recent cards must retire when a search begins before the full catalogue loads");
        assert.equal(await startupPage.locator("#results").textContent(), "");
        assert.equal(await startupPage.locator("#empty").isVisible(), false, "the pending search cannot claim an empty full catalogue");
        await startupPage.locator("#feedback").getByText("正在读取完整目录…", { exact: true }).waitFor();
        await searchInput.fill("");
        assert.equal(await startupCards.count(), 20, "clearing the search restores the recent preview while the same catalogue request is pending");
        await searchInput.fill(search);
      }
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

  const previewRecoveryPage = await context.newPage();
  previewRecoveryPage.setDefaultTimeout(5000);
  try {
    let fullCatalogResponse = "preview";
    const malformedItem = { ...recentItems[44] };
    delete malformedItem.local;
    await previewRecoveryPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
      if (new URL(route.request().url()).searchParams.get("preview") === "recent") return route.fulfill({ json: recentPreview });
      if (fullCatalogResponse === "preview") return route.fulfill({ json: recentPreview });
      if (fullCatalogResponse === "unavailable") return route.fulfill({ status: 503, json: { error: "测试完整目录暂不可读。" } });
      if (fullCatalogResponse === "malformed") return route.fulfill({ json: {
        ...recentCatalog, items: [malformedItem], fetchedAt: "2026-11-15T00:00:00.000Z"
      } });
      return route.fulfill({ json: recentCatalog });
    });
    await previewRecoveryPage.goto(`${origin}${locationPath}?sort=recent`);
    await previewRecoveryPage.waitForFunction(() => !document.getElementById("reload").disabled
      && document.getElementById("results").textContent.startsWith("20 部"));
    const resultSummary = previewRecoveryPage.locator("#results");
    const cards = previewRecoveryPage.locator("#grid .code");
    const batch = previewRecoveryPage.getByRole("button", { name: /批量操作/ });
    assert.match(await resultSummary.textContent(), /目录只载入 20 \/ 56 部/, "a preview response from the full URL must stay visibly partial");
    assert.equal(await cards.count(), 20);
    assert.equal(await batch.isDisabled(), true, "a preview alone must not be presented as a batch scope");

    const search = previewRecoveryPage.locator("#search");
    await search.fill("FIX-045");
    assert.match(await resultSummary.textContent(), /目录只载入 20 \/ 56 部/);
    assert.equal(await cards.count(), 0);
    assert.equal(await previewRecoveryPage.locator("#empty").isVisible(), false,
      "a search outside the preview must not report that the full catalog has no matches");
    const reload = previewRecoveryPage.getByRole("button", { name: "重读本地状态" });
    fullCatalogResponse = "unavailable";
    await Promise.all([
      previewRecoveryPage.waitForResponse((response) => response.url() === `${origin}/api/fanhao/ltx?refresh=1` && response.status() === 503),
      reload.click()
    ]);
    await previewRecoveryPage.waitForFunction(() => !document.getElementById("reload").disabled);
    assert.match(await resultSummary.textContent(), /目录只载入 20 \/ 56 部/);
    fullCatalogResponse = "full";
    await reload.click();
    await cards.getByText("FIX-045", { exact: true }).waitFor();
    assert.doesNotMatch(await resultSummary.textContent(), /目录只载入/);
    assert.equal(await search.inputValue(), "FIX-045");
    assert.equal(await batch.isEnabled(), true);

    fullCatalogResponse = "malformed";
    const previousSnapshotLabel = await previewRecoveryPage.locator("#snapshot").textContent();
    await reload.click();
    await previewRecoveryPage.waitForFunction(() => !document.getElementById("reload").disabled
      && document.getElementById("feedback").textContent);
    assert.equal(await previewRecoveryPage.locator("#snapshot").textContent(), previousSnapshotLabel,
      "an incomplete catalog must not replace the displayed snapshot metadata");
    await search.fill("FIX-046");
    await cards.getByText("FIX-046", { exact: true }).waitFor();

    await previewRecoveryPage.getByRole("button", { name: "目录增长", exact: true }).click();
    const growth = previewRecoveryPage.getByRole("dialog", { name: "目录增长" });
    await growth.getByRole("button", { name: "重试" }).waitFor();
    assert.equal(await growth.locator('[data-value="total"]').isVisible(), false,
      "growth must not use the incomplete catalog");
    await growth.getByRole("button", { name: "关闭目录增长" }).click();

    fullCatalogResponse = "full";
    await reload.click();
    await previewRecoveryPage.waitForFunction(() => !document.getElementById("reload").disabled
      && !document.getElementById("feedback").textContent);
    assert.deepEqual(await cards.allTextContents(), ["FIX-046"], "recovery must keep the user's current search");
  } finally {
    await previewRecoveryPage.close();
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

  const growthRecoveryPage = await context.newPage();
  growthRecoveryPage.setDefaultTimeout(5000);
  try {
    let catalogReads = 0;
    let imports = 0;
    let unavailable = false;
    const fetchedAt = new Date().toISOString();
    const initialItems = [item(1, 1024)];
    const updatedItems = [...initialItems, item(2, 1024)];
    await growthRecoveryPage.route(`${origin}/api/fanhao/ltx/sync`, (route) => {
      imports++;
      unavailable = true;
      return route.fulfill({ json: { ok: true } });
    });
    await growthRecoveryPage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
      catalogReads++;
      if (unavailable) return route.fulfill({ status: 503, json: { error: "fixture catalog temporarily unavailable" } });
      return route.fulfill({ json: { fetchedAt, items: imports ? updatedItems : initialItems, libraryChecked: true, downloadsChecked: true,
        snapshotVersion: (imports ? "2" : "1").repeat(64) } });
    });
    await growthRecoveryPage.goto(`${origin}${locationPath}`);
    const openGrowth = growthRecoveryPage.getByRole("button", { name: "目录增长", exact: true });
    const growth = growthRecoveryPage.getByRole("dialog", { name: "目录增长" });
    const total = growth.locator('[data-value="total"]');
    await openGrowth.click();
    await total.getByText("1", { exact: true }).waitFor();
    await growth.getByRole("button", { name: "关闭目录增长" }).click();

    await growthRecoveryPage.getByRole("button", { name: "更新目录" }).click();
    const importer = growthRecoveryPage.getByRole("dialog", { name: "更新目录" });
    await importer.getByText("手动导入 JSON", { exact: true }).click();
    await importer.getByLabel("目录 JSON").fill(JSON.stringify({ items: [{ code: "FIX-002", links: ["magnet:?xt=fixture2"] }] }));
    await importer.getByRole("button", { name: "导入目录", exact: true }).click();
    await importer.getByText(/目录已同步.*重读本地目录/).waitFor();
    await importer.getByRole("button", { name: "关闭目录导入" }).click();
    const readsAfterImport = catalogReads;
    await openGrowth.click();
    await growthRecoveryPage.waitForFunction(() => {
      const host = document.getElementById("growthChart");
      return !host.querySelector(".ltx-growth-content").hidden || !host.querySelector(".ltx-growth-retry").hidden;
    });
    assert.equal(catalogReads, readsAfterImport + 1, "growth must retry a catalog read after the import's follow-up read failed");
    assert.equal(await total.isVisible(), false, "a failed refresh must not present an older growth total as current");

    unavailable = false;
    await growth.getByRole("button", { name: "重试" }).click();
    await total.getByText("2", { exact: true }).waitFor();
    await growthRecoveryPage.locator("#grid .code").getByText("FIX-002", { exact: true }).waitFor();
    assert.equal(catalogReads, readsAfterImport + 2);
    assert.equal(imports, 1, "growth recovery must not repeat the import");
  } finally {
    await growthRecoveryPage.close();
  }

  const snapshotPath = path.join(temporary.tempDir, "ltx-catalog.json");
  const original = JSON.stringify({ schema_version: 1, items: [] });
  const publicLink = "magnet:?xt=fixture";
  const pendingLink = "magnet:?xt=pending";
  const catalog = { items: [{ code: "FIX-007", links: [publicLink, pendingLink], pending_links: [pendingLink] }] };
  let holdNextCatalogImport;
  let failCatalogHydration;
  const heldImports = new WeakMap();
  const runtimeDependencies = {
    async readJsonBody(request, limit) {
      const body = await readJsonBody(request, limit);
      const held = holdNextCatalogImport;
      if (held) {
        holdNextCatalogImport = null;
        heldImports.set(request, held);
        held.started.resolve(request.headers["x-fanhao-ltx-sync-id"]);
        await held.release.promise;
      }
      return body;
    },
    sendJson(response, status, value) {
      heldImports.get(response.req)?.committed.resolve(status);
      if (response.destroyed) return;
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    },
    ltx: { snapshotPath, requireLocalAdmin: () => true, incomingRoots: [], libraryRoots: [], coverUrl: () => "",
      getDb() {
        const fail = failCatalogHydration;
        failCatalogHydration = null;
        fail?.();
        return null;
      },
      requestAccess: (request) => ({ mode: request.headers["x-fixture-remote"] ? "lan" : "local" }) }
  };
  const runtime = createCatalogRuntime(runtimeDependencies);
  routeSnapshot = runtime.routeApi;
  const syncUrl = `${origin}/api/fanhao/ltx/sync`;
  const syncStatusUrl = (id) => `${origin}/api/fanhao/ltx/sync-status?id=${encodeURIComponent(id)}`;
  const previewUrl = `${origin}/api/fanhao/ltx?fixture=runtime&preview=recent`;
  const postSync = (body, headers = {}) => fetch(syncUrl, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body
  });
  const noSnapshot = await fetch(previewUrl);
  assert.equal(noSnapshot.status, 503);
  assert.equal((await noSnapshot.json()).snapshotVersion, "missing");
  const firstImportHeaders = { "X-FanHao-Ltx-Base-Version": "missing" };
  assert.equal((await postSync(JSON.stringify(catalog), firstImportHeaders)).status, 200);
  const racingFirstImport = await postSync(JSON.stringify(catalog), firstImportHeaders);
  assert.equal(racingFirstImport.status, 409);
  assert.equal((await racingFirstImport.json()).code, "ltx-snapshot-changed");

  const transportFailurePage = await context.newPage();
  try {
    let localReadAvailable = false;
    await transportFailurePage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
      if (!localReadAvailable) return route.abort("failed");
      const url = new URL(route.request().url());
      url.searchParams.set("fixture", "runtime");
      return route.continue({ url: url.href });
    });
    await transportFailurePage.goto(`${origin}${locationPath}`);
    await transportFailurePage.locator("#snapshot").getByText("本地快照暂不可用", { exact: true }).waitFor();
    const transportDialog = transportFailurePage.getByRole("dialog", { name: "更新目录" });
    const openTransportDialog = () => transportFailurePage.getByRole("button", { name: "更新目录" }).click();
    const staged = JSON.stringify({ items: [{ code: "UNSEEN-001", links: [publicLink] }] });
    const editor = transportDialog.getByLabel("目录 JSON");
    const submit = transportDialog.getByRole("button", { name: "导入目录", exact: true });
    const fullSync = transportDialog.getByRole("button", { name: "完整同步", exact: true });
    const clipboardSync = transportDialog.getByRole("button", { name: "从剪贴板导入目录" });
    const status = transportDialog.locator("#catalogImportStatus");
    const writes = () => requests.filter(({ url, method }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync").length;
    const waitForImport = () => transportFailurePage.waitForResponse((response) => new URL(response.url()).pathname === "/api/fanhao/ltx/sync"
      && response.request().method() === "POST");
    const before = writes();
    await openTransportDialog();
    await transportDialog.locator("#catalogImportManual summary").click();
    await editor.fill(staged);
    const unguardedStatus = await transportFailurePage.evaluate(async () => {
      const request = window.fetch.bind(window);
      let posted;
      window.fetch = (url, options) => {
        const response = request(url, options);
        if (url === "/api/fanhao/ltx/sync" && options?.method === "POST") posted = response;
        return response;
      };
      document.getElementById("catalogImportForm").requestSubmit();
      window.fetch = request;
      return posted ? (await posted).status : null;
    });
    assert.deepEqual({ unguardedStatus, code: JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code },
      { unguardedStatus: null, code: "FIX-007" }, "a failed initial GET must not allow overwriting an unseen existing snapshot");
    assert.ok(await submit.isDisabled() && await fullSync.isDisabled() && await clipboardSync.isDisabled());
    const reread = transportDialog.getByRole("button", { name: "重读本地目录", exact: true });
    await reread.click();
    await status.getByText(/请先重读本地目录/).waitFor();
    assert.equal(await editor.inputValue(), staged);
    assert.equal(writes(), before);

    localReadAvailable = true;
    const observedVersion = (await (await fetch(previewUrl)).json()).snapshotVersion;
    await reread.click();
    await status.getByText(/已确认本地快照版本/).waitFor();
    assert.equal(await editor.inputValue(), staged);
    assert.equal(writes(), before, "learning the snapshot version must not submit the preserved draft");
    const guarded = waitForImport();
    await submit.click();
    const accepted = await guarded;
    assert.equal(accepted.status(), 200);
    assert.equal(accepted.request().headers()["x-fanhao-ltx-base-version"], observedVersion);
    await transportDialog.waitFor({ state: "hidden" });
    assert.equal(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code, "UNSEEN-001");

    await fs.unlink(snapshotPath);
    await transportFailurePage.reload();
    await transportFailurePage.locator("#feedback").getByText(/尚无 LTX 本地快照/).waitFor();
    await openTransportDialog();
    await transportDialog.locator("#catalogImportManual summary").click();
    await editor.fill(JSON.stringify(catalog));
    assert.ok(await submit.isEnabled(), "an explicitly missing snapshot is a valid initial import base");
    const initializing = waitForImport();
    await submit.click();
    const initialized = await initializing;
    assert.equal(initialized.status(), 200);
    assert.equal(initialized.request().headers()["x-fanhao-ltx-base-version"], "missing");
    await transportDialog.waitFor({ state: "hidden" });
  } finally {
    await transportFailurePage.close();
  }
  await fs.writeFile(snapshotPath, original);
  assert.equal((await postSync(JSON.stringify(catalog), { "x-fixture-remote": "1" })).status, 403);
  await page.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx", (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("fixture", "runtime");
    return route.continue({ url: url.href });
  });
  await page.reload();
  await page.getByRole("button", { name: "更新目录" }).click();
  const importer = page.getByRole("dialog", { name: "更新目录" });
  await importer.getByRole("button", { name: "完整同步" }).waitFor();
  const scriptHref = await importer.getByRole("link", { name: "安装或更新同步脚本" }).getAttribute("href");
  assert.equal(scriptHref, "/modules/fanhao/ltx/fanhao-ltx-sync-v2.user.js?v=2.3.7");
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
  const previousDraft = JSON.stringify(catalog);
  await page.evaluate((json) => window.catalogFileReads.get("newer.json").resolve(json), previousDraft);
  await importer.getByRole("status").getByText(/已选 newer.json/).waitFor();
  await page.evaluate(async () => {
    window.catalogFileReads.get("older.json").resolve('{"current":false}');
    await Promise.resolve();
  });
  assert.equal(await importer.getByLabel("目录 JSON").inputValue(), previousDraft);
  assert.match(await importer.getByRole("status").textContent(), /已选 newer.json/);
  const importSubmit = importer.getByRole("button", { name: "导入目录", exact: true });
  await input.setInputFiles({ name: "replacement.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  assert.ok(await importSubmit.isDisabled(), "A pending replacement file must prevent importing the previous draft");
  await importer.getByRole("status").getByText(/正在读取 replacement.json/).waitFor();
  await importer.locator("form#catalogImportForm").evaluate((form) => form.requestSubmit());
  assert.equal(await page.evaluate(() => window.catalogSyncPosts), 0);
  await page.evaluate(() => window.catalogFileReads.get("replacement.json").resolve('{"replacement":true}'));
  await importer.getByRole("status").getByText(/已选 replacement.json/).waitFor();
  assert.equal(await importer.getByLabel("目录 JSON").inputValue(), '{"replacement":true}');
  assert.ok(await importSubmit.isEnabled());
  await input.setInputFiles({ name: "superseded.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await page.evaluate(() => {
    window.catalogClipboardRead = Promise.withResolvers();
    navigator.clipboard.readText = () => window.catalogClipboardRead.promise;
  });
  await clipboardImport.click();
  await importer.getByRole("status").getByText(/正在读取剪贴板/).waitFor();
  assert.ok(await importSubmit.isEnabled(), "Switching to clipboard must release the file's submit lock");
  await page.evaluate(async () => {
    window.catalogFileReads.get("superseded.json").resolve('{"obsolete":true}');
    await Promise.resolve();
  });
  assert.equal(await importer.getByLabel("目录 JSON").inputValue(), '{"replacement":true}');
  await page.evaluate(() => window.catalogClipboardRead.resolve("{}"));
  await importer.getByRole("status").getByText(/没有可导入的目录 JSON/).waitFor();
  await importer.getByLabel("目录 JSON").fill("invalid JSON");
  await importSubmit.click();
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
  const legacySyncScript = await fs.readFile(path.join(root, "modules/fanhao/ltx/fanhao-ltx-sync.user.js"), "utf8");
  for (const [name, fragment] of [
    ["flat response", { ...completeUpload, hasMore: true }],
    ["outer pagination metadata", { hasMore: true, data: completeUpload }],
    ["inner pagination metadata", { data: { ...completeUpload, offset: 1 } }]
  ]) {
    const messages = [];
    runInNewContext(legacySyncScript, {
      Blob, URLSearchParams,
      location: {
        origin: "https://ltxlib.dpdns.org",
        hash: "#fanhaoCatalog=12345678-1234-1234-1234-123456789abc&fanhaoOrigin=http%3A%2F%2F127.0.0.1%3A29998"
      },
      unsafeWindow: { opener: { postMessage: (message) => messages.push(message) } },
      document: { readyState: "complete", getElementById: () => ({ textContent: JSON.stringify(fragment) }) },
      MutationObserver: class {
        observe() {}
        disconnect() {}
      }
    });
    const forwarded = messages.find(({ type }) => type === "fanhao:ltx:catalog");
    assert.ok(forwarded, `the legacy userscript must pass the ${name} to the importer`);
    assert.equal(forwarded.catalogProtocol, 2);
    const response = await postSync(forwarded.json);
    assert.equal(response.status, 422, `the importer must reject a partial ${name} from the legacy userscript`);
    assert.match((await response.json()).error, /目录分页尚未完整/);
    assert.equal(await fs.readFile(snapshotPath, "utf8"), saved);
  }
  const previewResponse = await fetch(previewUrl);
  assert.equal(previewResponse.status, 200);
  assert.equal(previewResponse.headers.get("cache-control"), "no-store");
  const runtimePreview = await previewResponse.json();
  assert.equal(runtimePreview.preview, "recent");
  assert.match(runtimePreview.snapshotVersion, /^[a-f0-9]{64}$/);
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
  assert.match(userscript, /^\/\/ @version\s+2\.3\.7$/m);
  const { publicKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const serverKey = Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64url");
  const session = { v: 1, sid: "fixture", publicKey: serverKey, salt: "Zml4dHVyZQ" };
  const releaseSecondPage = Promise.withResolvers();
  const releaseLastPage = Promise.withResolvers();
  const releaseImport = Promise.withResolvers();
  const hour = 60 * 60 * 1000;
  const latestAddedAt = Date.now() - 72 * hour;
  const fastItems = Array.from({ length: 4312 }, (_, index) => ({
    code: `SYN-${index + 1}`, links: [publicLink], actors: ["样本甲"], genres: ["fixture"], added_at: latestAddedAt - index * hour
  }));
  fastItems[19].added_at = String(fastItems[19].added_at);
  fastItems[20].added_at = latestAddedAt + 365 * 24 * hour;
  fastItems[21].added_at = "Infinity";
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
  let failNextPopupCatalogRead = false;
  let holdPopupCatalogRead;
  let popupCatalogReads = 0;
  let recentReceiptOverride;
  let dropSyncReceipt;
  let droppedSyncStatus = 200;
  let replacementSyncReceiptStatus;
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
  const capturedCatalog = { items: [catalog.items[0]] };
  for (const [index, [reply, hint]] of [
    [{ json: JSON.stringify(capturedCatalog) }, /同步脚本版本过旧.*已保留本地快照/],
    [{ catalogProtocol: 2, json: JSON.stringify({ total: 2, data: capturedCatalog }) }, /目录分页尚未完整.*已保留本地快照/],
    [{ catalogProtocol: 2, json: JSON.stringify({ items: [firstItem] }) }, /目录格式无法导入.*已保留本地快照/]
  ].entries()) {
    const captureContext = await browser.newContext();
    try {
      const initialWrites = requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync").length;
      await captureContext.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === local) {
          if (url.pathname === "/api/fanhao/ltx") url.searchParams.set("fixture", "runtime");
          return route.fulfill({ response: await route.fetch({ url: origin + url.pathname + url.search }) });
        }
        if (url.origin !== official) return route.abort();
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<script>
          const hash = new URLSearchParams(location.hash.slice(1));
          const id = hash.get("fanhaoCatalog"), target = hash.get("fanhaoOrigin");
          const reply = ${JSON.stringify(reply)};
          opener.postMessage({ ...reply, type: "fanhao:ltx:catalog", id }, target);
          opener.postMessage({ type: "fanhao:ltx:ready", id, catalogProtocol: reply.catalogProtocol }, target);
        </script>` });
      });
      const host = await captureContext.newPage();
      await host.goto(local + locationPath);
      await host.getByRole("button", { name: "更新目录" }).click();
      const start = host.getByRole("button", { name: "完整同步" });
      await start.focus();
      const [capture] = await Promise.all([host.waitForEvent("popup"), host.keyboard.press("Enter")]);
      const status = host.locator("#catalogImportStatus");
      await status.getByText(hint).waitFor({ timeout: 5000 });
      const clipboard = host.getByRole("button", { name: "从剪贴板导入目录" });
      assert.ok(await clipboard.isEnabled());
      if (index === 1) await clipboard.focus();
      await capture.close();
      await host.waitForFunction(() => !document.getElementById("openCatalogSync").disabled);
      assert.match(await status.textContent(), hint);
      const expectedFocus = index === 1 ? clipboard : start;
      assert.equal(await expectedFocus.evaluate((button) => document.activeElement === button), true,
        "closing the official window must return to the launcher if focus was lost and preserve an explicitly chosen control");
      if (index === 0) {
        const [retry] = await Promise.all([host.waitForEvent("popup"), host.keyboard.press("Enter")]);
        await status.getByText(hint).waitFor();
        await retry.close();
        await host.waitForFunction(() => !document.getElementById("openCatalogSync").disabled);
      }
      assert.equal(requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync").length, initialWrites);
      assert.equal(await fs.readFile(snapshotPath, "utf8"), saved);
    } finally { await captureContext.close(); }
  }

  const popupContext = await browser.newContext();
  let hideNextSyncReceipt = false;
  let holdNextFullPage;
  let holdNextRecentPage;
  await popupContext.addInitScript({ content: `if (location.origin === ${JSON.stringify(official)}) {
    const unsafeWindow = window;
    ${userscript}
  }` });
  await popupContext.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === local) {
      if (url.pathname === "/api/fanhao/ltx/sync-status" && hideNextSyncReceipt) {
        hideNextSyncReceipt = false;
        return route.fulfill({ json: { state: "unknown" } });
      }
      if (url.pathname === "/api/fanhao/ltx/sync") await releaseImport.promise;
      if (url.pathname === "/api/fanhao/ltx") {
        popupCatalogReads++;
        if (failNextPopupCatalogRead) {
          failNextPopupCatalogRead = false;
          return route.fulfill({ status: 503, json: { error: "fixture local catalog read unavailable" } });
        }
        if (holdPopupCatalogRead) {
          const gate = holdPopupCatalogRead;
          holdPopupCatalogRead = null;
          gate.started.resolve();
          await gate.release.promise;
        }
        url.searchParams.set("fixture", "runtime");
      }
      const response = await route.fetch({ url: origin + url.pathname + url.search });
      if (url.pathname === dropSyncReceipt) {
        dropSyncReceipt = undefined;
        assert.equal(response.status(), droppedSyncStatus, "the server must settle the import before its receipt is dropped");
        droppedSyncStatus = 200;
        if (replacementSyncReceiptStatus !== undefined) {
          const status = replacementSyncReceiptStatus;
          replacementSyncReceiptStatus = undefined;
          return route.fulfill({ status, contentType: "text/plain", body: "fixture upstream error" });
        }
        return route.abort();
      }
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
      if (holdNextFullPage) {
        const held = holdNextFullPage;
        holdNextFullPage = null;
        held.started.resolve();
        await held.release.promise;
      }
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
        if (holdNextRecentPage) {
          const held = holdNextRecentPage;
          holdNextRecentPage = null;
          held.started.resolve();
          await held.release.promise;
        }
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
  const popupStatus = popupHost.locator("#catalogImportStatus");
  await popupHost.getByRole("button", { name: "只拉新增" }).click();
  await popupStatus.getByText("本地目录没有有效的收录时间，请使用完整同步。", { exact: true }).waitFor();
  const isUnverifiedSession = (response) => response.url() === `${official}/api/crypto/session` && response.status() === 403;
  const [officialWindow] = await Promise.all([
    popupHost.waitForEvent("popup"),
    popupHost.getByRole("button", { name: "完整同步" }).click(),
    popupContext.waitForEvent("response", { predicate: isUnverifiedSession, timeout: 6000 })
  ]);
  const waitingStatus = "已连接官网小窗，正在等待官网验证或返回目录。请保持小窗打开。";
  const officialStatus = officialWindow.getByRole("status");
  await popupStatus.getByText(waitingStatus, { exact: true }).waitFor();
  await officialStatus.getByText(/等待官网验证或会话建立/).waitFor();
  await Promise.all([
    officialWindow.waitForResponse(isUnverifiedSession, { timeout: 6000 }),
    popupHost.clock.fastForward(120_000)
  ]);
  assert.equal(await popupStatus.textContent(), waitingStatus);
  assert.equal(officialWindow.isClosed(), false);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), saved);
  await officialWindow.getByRole("button", { name: "完成验证" }).click();
  const firstProgress = /已拉取 1 部（总数待官网返回） · 最近收到数据 \d{2}:\d{2}:\d{2}/;
  await popupStatus.getByText(firstProgress).waitFor();
  await officialStatus.getByText(firstProgress).waitFor();
  await popupHost.evaluate(() => {
    window.receivedOutdatedCatalog = false;
    window.addEventListener("message", (event) => {
      if (event.data?.type === "fanhao:ltx:catalog" && event.data?.catalogProtocol === undefined) window.receivedOutdatedCatalog = true;
    });
  });
  await officialWindow.evaluate((json) => {
    const params = new URLSearchParams(location.hash.slice(1));
    opener.postMessage({ type: "fanhao:ltx:catalog", json, id: params.get("fanhaoCatalog") }, params.get("fanhaoOrigin"));
  }, JSON.stringify({ items: [{ code: "OLD-SYNC-001", links: [publicLink] }] }));
  await popupHost.waitForFunction(() => window.receivedOutdatedCatalog);
  assert.match(await popupStatus.textContent(), firstProgress,
    "a legacy delivery must not override an active full collector in the same official popup");
  await popupHost.evaluate(() => {
    window.rejectedFixtureDeliveries = 0;
    window.addEventListener("message", (event) => {
      if (event.data?.type === "fanhao:ltx:catalog" && event.data?.fixtureRejected) window.rejectedFixtureDeliveries++;
    });
  });
  const syncPosts = [];
  const captureSyncPost = (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/fanhao/ltx/sync") syncPosts.push(request);
  };
  popupHost.on("request", captureSyncPost);
  const captured = { items: [{ code: "LEGACY-ONE-PAGE", links: [publicLink] }] };
  await officialWindow.evaluate((payloads) => {
    const params = new URLSearchParams(location.hash.slice(1));
    for (const json of payloads) opener.postMessage({ type: "fanhao:ltx:catalog", json, id: params.get("fanhaoCatalog"),
      catalogProtocol: 2, fixtureRejected: true }, params.get("fanhaoOrigin"));
  }, [
    JSON.stringify({ hasMore: true, data: captured }),
    JSON.stringify({ data: { ...captured, offset: 1 } }),
    JSON.stringify({ items: [firstItem] }),
    JSON.stringify({ items: [captured.items[0], { ...captured.items[0], code: " legacy-one-page " }] }),
    JSON.stringify({ items: [{ code: "LEGACY-PENDING", links: [pendingLink], pending_links: [pendingLink] }] })
  ]);
  await popupHost.waitForFunction(() => window.rejectedFixtureDeliveries === 5);
  assert.match(await popupStatus.textContent(), firstProgress,
    "partial or unimportable captures must leave the full collector in progress");
  assert.equal(syncPosts.length, 0, "an unimportable capture must not start a catalog import");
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
  popupHost.off("request", captureSyncPost);
  assert.equal(syncPosts.length, 1, "the real full collector must submit exactly one import");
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
  assert.equal(await openSync.evaluate((button) => document.activeElement === button), true,
    "expiry of the official window must return keyboard focus to full sync");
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
    assert.equal(await openSync.evaluate((button) => document.activeElement === button), true, scenario);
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
  const fastPreview = await (await fetch(previewUrl)).json();
  assert.deepEqual(fastPreview.items.map(({ code }) => code), fastItems.slice(0, 20).map(({ code }) => code),
    "malformed or future dates must not displace the latest known dates in the startup preview");
  const fullCatalogUrl = new URL(previewUrl);
  fullCatalogUrl.searchParams.delete("preview");
  const fullCatalog = await (await fetch(fullCatalogUrl)).json();
  assert.deepEqual(fullCatalog.items.slice(19, 22).map(({ addedAt }) => addedAt), [latestAddedAt - 19 * hour, 0, 0]);

  popupScenario = "recent";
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
  const partialRecentItem = { code: "REC-PARTIAL", links: [publicLink], added_at: latestAddedAt + 71 * hour };
  for (const [index, marker] of [{ hasMore: true }, { offset: 1 }, { total: 2 }].entries()) {
    const operationId = `e${index}`.padEnd(32, "e");
    const rejected = await fetch(`${syncUrl}/recent`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-FanHao-Ltx-Sync-Id": operationId },
      body: JSON.stringify({ baseFetchedAt: recentSnapshot.fetched_at, catalog: { ...marker, items: [partialRecentItem] } })
    });
    assert.equal(rejected.status, 422, "recent import must not publish a partial page and advance the next lookback");
    const { error } = await rejected.json();
    assert.match(error, /新增目录分页尚未完整/);
    assert.deepEqual(await (await fetch(syncStatusUrl(operationId))).json(), { state: "failed", error });
    assert.equal(await fs.readFile(snapshotPath, "utf8"), afterRecent);
  }
  const aliasSync = await fetch(`${syncUrl}/recent`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseFetchedAt: recentSnapshot.fetched_at,
      catalog: { offset: 0, total: 1, hasMore: false, items: [{ code: "new_001", links: [publicLink] }] } })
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
    hideNextSyncReceipt = index === 1;
    await openQuickSync();
    await popupHost.waitForFunction((count) => {
      const feedback = document.querySelector("#feedback").textContent;
      return feedback.includes(`共 ${count} 部`) || feedback.includes("更新失败");
    }, 4315 + index);
    const caption = index === 0 ? "已新增 1 部" : "已重新读取本地目录";
    assert.match(await popupHost.locator("#feedback").textContent(), new RegExp(`${caption}，共 ${4315 + index} 部`),
      "a truncated recent response must use the matching receipt, or reload without guessing when the receipt is unavailable");
    assert.equal(await popupHost.locator("#catalogImport").isVisible(), false);
    const applied = JSON.parse(await fs.readFile(snapshotPath, "utf8"));
    assert.equal(applied.items.at(-1).code, code);
  }
  assert.equal(recentWrites(), beforeReceiptRecovery + 2, "receipt recovery must not retry the POST");
  const recoveredSnapshot = await fs.readFile(snapshotPath, "utf8");
  const beforeUnreadableNoop = { reads: popupCatalogReads, writes: recentWrites() };
  recentReceiptOverride = "{";
  await quickSync(/没有新收录作品/);
  assert.equal(popupCatalogReads, beforeUnreadableNoop.reads, "a verified no-op does not invalidate or reread the current catalog");
  assert.equal(recentWrites(), beforeUnreadableNoop.writes + 1);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), recoveredSnapshot);

  const olderNoop = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const laterNoop = { started: Promise.withResolvers(), release: Promise.withResolvers(), committed: Promise.withResolvers() };
  const laterOperationId = "e5".repeat(16);
  let laterPosting;
  try {
    const before = { writes: recentWrites(), reads: popupCatalogReads };
    await popupHost.route((url) => url.origin === local && url.pathname === "/api/fanhao/ltx/sync/recent", async (route) => {
      const response = await route.fetch({ url: `${syncUrl}/recent` });
      assert.deepEqual(await response.json(), { ok: true, added: 0 });
      olderNoop.started.resolve();
      await olderNoop.release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await openQuickSync();
    await olderNoop.started.promise;
    const base = await (await fetch(previewUrl)).json();
    holdNextCatalogImport = laterNoop;
    laterPosting = fetch(`${syncUrl}/recent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-FanHao-Ltx-Base-Version": base.snapshotVersion,
        "X-FanHao-Ltx-Sync-Id": laterOperationId },
      body: JSON.stringify({ baseFetchedAt: base.fetchedAt, catalog: { items: [] } })
    });
    assert.equal(await laterNoop.started.promise, laterOperationId);
    assert.deepEqual(await (await fetch(syncStatusUrl(laterOperationId))).json(), { state: "pending" });
    const newest = { id: "newer-noop-receipt", recovery: { base: base.fetchedAt, baseVersion: base.snapshotVersion,
      operationId: laterOperationId, pending: true } };
    await popupHost.evaluate((state) => sessionStorage.setItem("fanhao.ltx.sync-recovery.v1", JSON.stringify(state)), newest);
    olderNoop.release.resolve();
    await popupHost.waitForFunction(() => !document.getElementById("syncCatalog").disabled);
    assert.equal(await popupHost.locator("#catalogImport").isVisible(), true,
      "an older immediate no-op acknowledgment must not close the current pending receipt dialog");
    assert.match(await popupStatus.textContent(), /尚未收到本次同步回执/);
    assert.equal(await popupHost.getByRole("button", { name: "结束核对", exact: true }).isVisible(), true);
    assert.equal(await popupHost.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.ltx.sync-recovery.v1")).id), newest.id);
    assert.equal(popupCatalogReads, before.reads, "a superseded no-op must not trigger a separate reread");

    laterNoop.release.resolve();
    assert.deepEqual(await (await laterPosting).json(), { ok: true, added: 0 });
    await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
    await popupStatus.getByText(/没有新收录作品/).waitFor();
    assert.equal(popupCatalogReads, before.reads + 1);
    assert.equal(recentWrites(), before.writes + 2);
    assert.equal(await fs.readFile(snapshotPath, "utf8"), recoveredSnapshot);
    await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  } finally {
    holdNextCatalogImport = null;
    olderNoop.release.resolve();
    laterNoop.release.resolve();
    if (laterPosting) await laterPosting.catch(() => {});
  }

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
  const readsBeforeConflict = popupCatalogReads;
  failNextPopupCatalogRead = true;
  await openQuickSync();
  await popupStatus.getByText(/暂时无法重新读取本地目录/).waitFor();
  assert.equal(popupCatalogReads, readsBeforeConflict + 1, "the conflict must attempt a local read before offering a retry");
  const readsAfterConflict = popupCatalogReads;
  const officialReadsAfterConflict = recentQueryOffsets.length;
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click({ timeout: 5000 });
  await popupStatus.getByText(/已读取最新本地目录|请刷新页面后重新拉取新增/).waitFor();
  await popupHost.waitForFunction(() => !document.querySelector("#openRecentSync").disabled);
  assert.match(await popupStatus.textContent(), /已读取最新本地目录，可以再次拉取新增/,
    "a stale tab must refresh its quick-sync base without reloading the page");
  assert.equal(popupCatalogReads, readsAfterConflict + 1, "retry must only re-read the local directory once");
  assert.equal(recentQueryOffsets.length, officialReadsAfterConflict, "retry must not fetch another official catalog");
  assert.equal(recentWrites(), beforeConflict + 1, "refreshing the base must not submit another import");
  assert.equal(await fs.readFile(snapshotPath, "utf8"), newerSnapshot);
  await popupHost.getByRole("button", { name: "只拉新增" }).click();
  await popupHost.locator("#feedback").getByText(/已新增 1 部，共 4318 部/).waitFor();
  assert.equal(hostNavigations, 0);
  assert.equal(recentWrites(), beforeConflict + 2);
  const afterConflict = await fs.readFile(snapshotPath, "utf8");
  assert.deepEqual(JSON.parse(afterConflict).items.slice(-2).map(({ code }) => code), ["REC-103", "REC-104"]);

  recentRemoteItems.unshift({ code: "REC-105", links: [publicLink], added_at: latestAddedAt + 6 * hour });
  const recentReceiptReads = () => requests.filter(({ method, url }) => method === "GET" && url.pathname === "/api/fanhao/ltx/sync-status").length;
  const beforeGatewayReply = { reads: popupCatalogReads, writes: recentWrites(), receipts: recentReceiptReads() };
  dropSyncReceipt = "/api/fanhao/ltx/sync/recent";
  replacementSyncReceiptStatus = 504;
  await openQuickSync();
  const syncFeedback = popupHost.locator("#feedback");
  await syncFeedback.getByText(/目录已同步，已重读本地目录|更新失败/).waitFor();
  assert.match(await syncFeedback.textContent(), /目录已同步，已重读本地目录。本次新增 1 部/,
    "a gateway timeout after the recent import commits must display the saved snapshot and receipt count");
  assert.equal(popupCatalogReads, beforeGatewayReply.reads + 1);
  assert.equal(recentWrites(), beforeGatewayReply.writes + 1);
  assert.equal(recentReceiptReads(), beforeGatewayReply.receipts + 1);
  const afterGatewayReply = await fs.readFile(snapshotPath, "utf8");
  assert.equal(JSON.parse(afterGatewayReply).items.at(-1).code, "REC-105");
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  await popupHost.locator("#search").fill("REC-105");
  await popupHost.locator("#grid .code").getByText("REC-105", { exact: true }).waitFor();
  await popupHost.locator("#search").fill("");

  const beforeLostNoopReceipt = { reads: popupCatalogReads, writes: recentWrites() };
  dropSyncReceipt = "/api/fanhao/ltx/sync/recent";
  await openQuickSync();
  await popupStatus.getByText(/没有新收录作品/).waitFor();
  assert.equal(popupCatalogReads, beforeLostNoopReceipt.reads + 1);
  assert.equal(recentWrites(), beforeLostNoopReceipt.writes + 1);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), afterGatewayReply);
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();

  const beforeUnavailableReceipt = recentWrites();
  dropSyncReceipt = "/api/fanhao/ltx/sync/recent";
  hideNextSyncReceipt = true;
  await openQuickSync();
  await popupStatus.getByText(/已重读本地目录，尚未确认本次同步/).waitFor();
  const pendingLocalRead = popupHost.getByRole("button", { name: "重读本地目录", exact: true });
  await popupHost.waitForFunction(() => document.activeElement === document.getElementById("openRecentSync"), undefined, { timeout: 5000 });
  assert.ok(await pendingLocalRead.isEnabled(), "an unresolved import must return focus to the local read");
  assert.equal(await fs.readFile(snapshotPath, "utf8"), afterGatewayReply);
  assert.ok(await popupHost.getByRole("button", { name: "完整同步", exact: true }).isDisabled());
  await popupHost.getByRole("button", { name: "结束核对", exact: true }).click();
  await popupHost.getByRole("button", { name: "只拉新增", exact: true }).waitFor();
  assert.equal(recentWrites(), beforeUnavailableReceipt + 1, "ending the check does not submit another import");
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();

  const confirmedRecent = { code: "REC-107", links: [publicLink], added_at: latestAddedAt + 7 * hour };
  recentRemoteItems.unshift(confirmedRecent);
  const beforeConfirmedRecent = { reads: popupCatalogReads, writes: recentWrites() };
  failNextPopupCatalogRead = true;
  await openQuickSync();
  await syncFeedback.getByText(/目录已同步.*(?:暂时无法重新读取|页面读取失败)/).waitFor();
  assert.equal(await popupHost.locator("#catalogImport").isVisible(), true,
    "when an acknowledged import's first local read fails, retain the dialog and its read-only retry");
  await popupStatus.getByText(/目录已同步.*重读本地目录/).waitFor();
  assert.equal(popupCatalogReads, beforeConfirmedRecent.reads + 1);
  const officialReadsAfterConfirmedRecent = recentQueryOffsets.length;
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  failNextPopupCatalogRead = true;
  await popupHost.reload();
  await syncFeedback.getByText(/目录已同步.*重读本地目录/).waitFor({ timeout: 5000 });
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  await popupStatus.getByText(/目录已同步.*重读本地目录/).waitFor();
  await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
  await popupStatus.getByText(/目录已同步，已重读本地目录。本次新增 1 部/).waitFor();
  await popupHost.getByRole("button", { name: "只拉新增", exact: true }).waitFor();
  assert.equal(popupCatalogReads, beforeConfirmedRecent.reads + 3);
  assert.equal(recentWrites(), beforeConfirmedRecent.writes + 1);
  assert.equal(recentQueryOffsets.length, officialReadsAfterConfirmedRecent);
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  await popupHost.locator("#search").fill(confirmedRecent.code);
  await popupHost.locator("#grid .code").getByText(confirmedRecent.code, { exact: true }).waitFor();
  await popupHost.locator("#search").fill("");

  const fullWrites = () => requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync").length;
  const beforeLostFullReceipt = { reads: popupCatalogReads, writes: fullWrites(), recent: recentWrites(), official: recentQueryOffsets.length };
  dropSyncReceipt = "/api/fanhao/ltx/sync";
  failNextPopupCatalogRead = true;
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  await popupHost.locator("#catalogImportManual summary").click();
  await popupHost.getByLabel("目录 JSON").fill(JSON.stringify({ items: [
    { code: "REC-106", links: [publicLink], added_at: latestAddedAt + 7 * hour }
  ] }));
  await popupHost.getByRole("button", { name: "导入目录", exact: true }).click();
  await popupStatus.getByText(/暂时无法重新读取本地目录/).waitFor({ timeout: 5000 });
  assert.equal(popupCatalogReads, beforeLostFullReceipt.reads + 1);
  const pendingRead = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const newerImport = { started: Promise.withResolvers(), release: Promise.withResolvers(), committed: Promise.withResolvers() };
  const newerOperationId = "e3".repeat(16);
  let newerPosting;
  holdPopupCatalogRead = pendingRead;
  const localRetry = popupHost.getByRole("button", { name: "重读本地目录", exact: true });
  try {
    const retryRequest = popupHost.waitForRequest((request) => new URL(request.url()).pathname === "/api/fanhao/ltx");
    await localRetry.click();
    await retryRequest;
    await pendingRead.started.promise;
    const base = await (await fetch(previewUrl)).json();
    holdNextCatalogImport = newerImport;
    newerPosting = fetch(`${syncUrl}/recent`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-FanHao-Ltx-Base-Version": base.snapshotVersion,
        "X-FanHao-Ltx-Sync-Id": newerOperationId },
      body: JSON.stringify({ baseFetchedAt: base.fetchedAt, catalog: { items: [{ code: "REC-106", links: [publicLink] }] } })
    });
    assert.equal(await newerImport.started.promise, newerOperationId);
    assert.deepEqual(await (await fetch(syncStatusUrl(newerOperationId))).json(), { state: "pending" });
    const newestRecovery = { id: "newer-document-receipt", recovery: { base: base.fetchedAt, baseVersion: base.snapshotVersion,
      operationId: newerOperationId, pending: true } };
    await popupHost.evaluate((state) => sessionStorage.setItem("fanhao.ltx.sync-recovery.v1", JSON.stringify(state)), newestRecovery);
    pendingRead.release.resolve();
    await popupHost.getByRole("button", { name: "结束核对", exact: true }).waitFor();
    assert.match(await popupStatus.textContent(), /尚未收到本次同步回执/,
      "an older successful reread cannot present the newer pending operation as complete");
    assert.equal(await popupHost.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.ltx.sync-recovery.v1")).id), newestRecovery.id);
    assert.equal(popupCatalogReads, beforeLostFullReceipt.reads + 2);

    newerImport.release.resolve();
    assert.deepEqual(await (await newerPosting).json(), { ok: true, added: 0 });
    await localRetry.click();
    await popupStatus.getByText(/没有新收录作品/).waitFor();
    assert.equal(popupCatalogReads, beforeLostFullReceipt.reads + 3, "the newer operation must remain available for its own receipt check");
    assert.equal(recentWrites(), beforeLostFullReceipt.recent + 1, "local receipt checks must not replay the newer import");
  } finally {
    holdNextCatalogImport = null;
    pendingRead.release.resolve();
    newerImport.release.resolve();
    if (newerPosting) await newerPosting.catch(() => {});
  }
  assert.equal(fullWrites(), beforeLostFullReceipt.writes + 1, "local reconciliation must not retry a full import");
  assert.equal(recentQueryOffsets.length, beforeLostFullReceipt.official);
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  await popupHost.locator("#grid .code").getByText("REC-106", { exact: true }).waitFor();
  const updatedSnapshot = await fs.readFile(snapshotPath, "utf8");
  assert.deepEqual(JSON.parse(updatedSnapshot).items.map(({ code }) => code), ["REC-106"]);

  const heldPage = await browser.newPage();
  heldPage.setDefaultTimeout(5000);
  let reloadCatalogReads = 0;
  let importStarted = false;
  const heldImport = { started: Promise.withResolvers(), release: Promise.withResolvers(), committed: Promise.withResolvers() };
  try {
    await heldPage.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname !== "/api/fanhao/ltx") return route.continue();
      reloadCatalogReads++;
      url.searchParams.set("fixture", "runtime");
      return route.continue({ url: url.href });
    });
    await heldPage.goto(`${origin}${locationPath}`);
    await heldPage.locator("#grid .code").getByText("REC-106", { exact: true }).waitFor();
    const beforePendingImport = { reads: reloadCatalogReads, writes: fullWrites(), official: recentQueryOffsets.length };
    const heldStatus = heldPage.locator("#catalogImportStatus");
    const heldRetry = heldPage.getByRole("button", { name: "重读本地目录", exact: true });
    await heldPage.getByRole("button", { name: "更新目录" }).click();
    await heldPage.locator("#catalogImportManual summary").click();
    await heldPage.getByLabel("目录 JSON").fill(JSON.stringify({ items: [
      { code: "REC-108", links: [publicLink], added_at: latestAddedAt + 8 * hour }
    ] }));
    holdNextCatalogImport = heldImport;
    const posting = heldPage.waitForRequest((request) => new URL(request.url()).pathname === "/api/fanhao/ltx/sync"
      && request.method() === "POST");
    await heldPage.getByRole("button", { name: "导入目录", exact: true }).click();
    await posting;
    const operationId = await heldImport.started.promise;
    importStarted = true;
    assert.match(operationId, /^[a-f0-9]{32}$/);
    assert.deepEqual(await (await fetch(syncStatusUrl(operationId))).json(), { state: "pending" });
    assert.equal((await fetch(syncStatusUrl(operationId), { headers: { "x-fixture-remote": "1" } })).status, 403);
    await heldPage.reload({ waitUntil: "domcontentloaded" });
    await heldPage.locator("#feedback").getByText(/已重读本地目录，尚未确认本次同步/).waitFor();
    assert.equal(await fs.readFile(snapshotPath, "utf8"), updatedSnapshot, "the first GET must read the snapshot before the held write");
    await heldPage.getByRole("button", { name: "更新目录" }).click();
    await heldRetry.waitFor();
    assert.ok(await heldPage.getByRole("button", { name: "完整同步", exact: true }).isDisabled());
    assert.ok(await heldPage.getByRole("button", { name: "从剪贴板导入目录" }).isDisabled());
    await heldPage.locator("#catalogImportManual summary").click();
    assert.ok(await heldPage.getByRole("button", { name: "导入目录", exact: true }).isDisabled());
    await heldRetry.click();
    await heldStatus.getByText(/已重读本地目录，尚未确认本次同步/).waitFor();
    assert.equal(await heldRetry.isVisible(), true, "another unchanged GET must leave the pending import available for recovery");

    const otherImport = await postSync(JSON.stringify({ items: [
      { code: "REC-109", links: [publicLink], added_at: latestAddedAt + 9 * hour }
    ] }));
    assert.equal(otherImport.status, 200);
    assert.deepEqual(await (await fetch(syncStatusUrl(operationId))).json(), { state: "pending" });
    await heldRetry.click();
    await heldStatus.getByText(/尚未确认本次同步/).waitFor();
    assert.equal(await heldRetry.isVisible(), true, "an unrelated write must not settle the held import");
    assert.ok(await heldPage.getByRole("button", { name: "完整同步", exact: true }).isDisabled());
    assert.equal(await heldPage.locator("#grid .code").textContent(), "REC-109", "show the current snapshot during exact recovery");

    heldImport.release.resolve();
    assert.equal(await heldImport.committed.promise, 409);
    const heldReceipt = await (await fetch(syncStatusUrl(operationId))).json();
    assert.equal(heldReceipt.state, "failed");
    assert.equal(heldReceipt.code, "ltx-snapshot-changed");
    await heldRetry.click();
    await heldStatus.getByText(/已读取最新本地目录.*重新导入/).waitFor();
    await heldPage.getByRole("button", { name: "关闭目录导入" }).click();
    await heldPage.locator("#grid .code").getByText("REC-109", { exact: true }).waitFor();
    assert.equal(reloadCatalogReads, beforePendingImport.reads + 4);
    assert.equal(fullWrites(), beforePendingImport.writes + 2);
    assert.equal(recentQueryOffsets.length, beforePendingImport.official);
  } finally {
    holdNextCatalogImport = null;
    heldImport.release.resolve();
    if (importStarted) await heldImport.committed.promise;
    await heldPage.close();
  }
  await popupHost.reload();
  await popupHost.locator("#grid .code").getByText("REC-109", { exact: true }).waitFor();
  popupScenario = "legacy-empty-end";
  const delayedFullPage = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const beforeDelayedFull = fullWrites();
  try {
    holdNextFullPage = delayedFullPage;
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    await openSync.click();
    await delayedFullPage.started.promise;
    const newer = await postSync(JSON.stringify({ items: [{ code: "REC-110", links: [publicLink] }] }));
    assert.equal(newer.status, 200);
    const newerContents = await fs.readFile(snapshotPath, "utf8");
    const delayed = popupHost.waitForResponse((response) => new URL(response.url()).pathname === "/api/fanhao/ltx/sync"
      && response.request().method() === "POST");
    delayedFullPage.release.resolve();
    assert.equal((await delayed).status(), 409, "an older full popup must not replace an intervening catalog write");
    await popupStatus.getByText(/已读取最新本地目录.*重新.*完整同步/).waitFor();
    assert.equal(await fs.readFile(snapshotPath, "utf8"), newerContents);
    assert.equal(fullWrites(), beforeDelayedFull + 2, "automatic local recovery must not send another import");
    await popupHost.locator("#grid .code").getByText("REC-110", { exact: true }).waitFor();
    await openSync.click();
    await syncFeedback.getByText(/目录已更新/).waitFor();
    assert.equal(fullWrites(), beforeDelayedFull + 3);
  } finally {
    holdNextFullPage = null;
    delayedFullPage.release.resolve();
  }

  const recentBaseItem = { code: "REC-111", title: "Quick sync baseline", links: [publicLink], added_at: latestAddedAt + 9 * hour };
  const newRecentItem = { code: "REC-112", links: [publicLink], added_at: latestAddedAt + 10 * hour };
  assert.equal((await postSync(JSON.stringify({ items: [recentBaseItem] }))).status, 200);
  await popupHost.reload();
  await popupHost.locator("#grid .code").getByText(recentBaseItem.code, { exact: true }).waitFor();
  popupScenario = "recent";
  recentRemoteItems.unshift(newRecentItem);
  const heldRecentPage = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const beforeStaleRecent = recentWrites();
  try {
    holdNextRecentPage = heldRecentPage;
    await openQuickSync();
    await heldRecentPage.started.promise;
    const editor = popupHost.getByLabel("目录 JSON");
    const pendingEditorJson = JSON.stringify({ items: [{ code: "DRAFT-RECENT", links: [publicLink] }] });
    const pendingEditorBase = (await (await fetch(previewUrl)).json()).snapshotVersion;
    const beforeDraftWrites = fullWrites();
    if (!await editor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
    await editor.fill(pendingEditorJson);
    const originalRecentBase = JSON.parse(await fs.readFile(snapshotPath, "utf8"));
    const externalRecentBase = JSON.stringify({ ...originalRecentBase,
      items: [{ ...originalRecentBase.items[0], title: "Changed without changing the timestamp" }] });
    await fs.writeFile(snapshotPath, externalRecentBase);

    await popupHost.evaluate(() => document.getElementById("reload").click());
    await popupHost.locator("#grid").getByText("Changed without changing the timestamp", { exact: true }).waitFor();
    const staleRecent = popupHost.waitForResponse((response) => new URL(response.url()).pathname === "/api/fanhao/ltx/sync/recent"
      && response.request().method() === "POST");
    heldRecentPage.release.resolve();
    assert.equal((await staleRecent).status(), 409, "recent sync must use the snapshot version observed when its popup opened");
    await popupStatus.getByText(/已读取最新本地目录，可以再次拉取新增/).waitFor();
    assert.equal(await fs.readFile(snapshotPath, "utf8"), externalRecentBase);
    assert.equal(recentWrites(), beforeStaleRecent + 1, "local recovery must not replay the rejected recent sync");
    await popupHost.getByRole("button", { name: "只拉新增", exact: true }).click();
    await syncFeedback.getByText(/已新增/).waitFor();
    assert.equal(recentWrites(), beforeStaleRecent + 2);
    assert.ok(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items.some(({ code }) => code === newRecentItem.code));
    assert.equal(await editor.isVisible(), true, "a successful recent update keeps the pending editor visible");
    assert.equal(await editor.inputValue(), pendingEditorJson);
    await popupStatus.getByText(/已新增.*当前 JSON 尚未导入/).waitFor();

    await popupHost.getByRole("button", { name: "只拉新增", exact: true }).click();
    await syncFeedback.getByText(/没有新收录作品/).waitFor();
    assert.equal(await editor.isVisible(), true, "a no-op recent update keeps the pending editor visible");
    assert.equal(await editor.inputValue(), pendingEditorJson);
    await popupStatus.getByText(/没有新收录作品.*当前 JSON 尚未导入/).waitFor();
    assert.equal(recentWrites(), beforeStaleRecent + 3);
    assert.equal(fullWrites(), beforeDraftWrites, "recent update completion sends no manual import");

    const draftPost = popupHost.waitForResponse((response) => new URL(response.url()).pathname === "/api/fanhao/ltx/sync"
      && response.request().method() === "POST");
    await popupHost.getByRole("button", { name: "导入目录", exact: true }).click();
    const draftConflict = await draftPost;
    assert.equal(draftConflict.status(), 409);
    assert.equal(draftConflict.request().headers()["x-fanhao-ltx-base-version"], pendingEditorBase);
    await popupStatus.getByText(/核对 JSON 后重新导入/).waitFor();
    assert.equal(await editor.inputValue(), pendingEditorJson);
    await editor.fill("");
    await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  } finally {
    holdNextRecentPage = null;
    heldRecentPage.release.resolve();
  }

  for (const [offset, source] of ["typed", "file", "clipboard"].entries()) {
    const code = `REC-${114 + offset}`;
    const raw = JSON.stringify({ items: [{ code, links: [publicLink] }] });
    const editor = popupHost.getByLabel("目录 JSON");
    const submit = popupHost.getByRole("button", { name: "导入目录", exact: true });
    const beforeWrites = fullWrites();
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    if (source !== "clipboard" && !await editor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
    if (source === "typed") await editor.fill(raw);
    else {
      await popupHost.evaluate((source) => {
        const read = { ...Promise.withResolvers(), started: false };
        window.fixtureManualCatalogRead = read;
        const hold = () => { read.started = true; return read.promise; };
        if (source === "clipboard") navigator.clipboard.readText = hold;
        else {
          const readFile = File.prototype.text;
          File.prototype.text = function () { return this.name === "guarded-catalog.json" ? hold() : readFile.call(this); };
        }
      }, source);
      if (source === "clipboard") await popupHost.getByRole("button", { name: "从剪贴板导入目录" }).click();
      else await popupHost.locator("#catalogImportFile").setInputFiles({ name: "guarded-catalog.json", mimeType: "application/json", buffer: Buffer.from(raw) });
      await popupHost.waitForFunction(() => window.fixtureManualCatalogRead.started);
    }

    const previous = JSON.parse(await fs.readFile(snapshotPath, "utf8"));
    const latestTitle = `Updated while editing ${code}`;
    const current = JSON.stringify({ ...previous, items: [{ ...previous.items[0], title: latestTitle }] });
    await fs.writeFile(snapshotPath, current);
    await popupHost.evaluate(() => document.getElementById("reload").click());
    await popupHost.locator("#grid").getByText(latestTitle, { exact: true }).waitFor();

    const isManualWrite = (request) => new URL(request.url()).pathname === "/api/fanhao/ltx/sync" && request.method() === "POST";
    const rejected = source === "clipboard" ? popupHost.waitForEvent("requestfailed", { predicate: isManualWrite })
      : popupHost.waitForResponse((response) => isManualWrite(response.request()));
    if (source === "file") failNextPopupCatalogRead = true;
    if (source === "clipboard") {
      dropSyncReceipt = "/api/fanhao/ltx/sync";
      droppedSyncStatus = 409;
      hideNextSyncReceipt = true;
    }
    if (source !== "typed") await popupHost.evaluate((raw) => window.fixtureManualCatalogRead.resolve(raw), raw);
    if (source !== "clipboard") await submit.click();
    if (source === "clipboard") await rejected;
    else assert.equal((await rejected).status(), 409, `the ${source} draft must keep its original snapshot version`);
    assert.equal(await fs.readFile(snapshotPath, "utf8"), current);
    if (source === "file") {
      await popupStatus.getByText(/重读本地目录/).waitFor();
      await editor.fill(`${raw}\n`);
      assert.ok(await submit.isDisabled());
      await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
    } else if (source === "clipboard") {
      await popupStatus.getByText(/尚未确认本次同步/).waitFor();
      assert.equal(await editor.inputValue(), raw);
      await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
    }
    await popupStatus.getByText(/已读取最新本地目录.*重新导入/).waitFor();
    assert.equal(await editor.inputValue(), source === "file" ? `${raw}\n` : raw, `the ${source} draft must survive the version conflict`);
    assert.equal(fullWrites(), beforeWrites + 1, "checking the conflict cannot automatically resubmit the draft");
    await submit.click();
    await syncFeedback.getByText(/目录已更新/).waitFor();
    await popupHost.locator("#grid .code").getByText(code, { exact: true }).waitFor();
    assert.equal(fullWrites(), beforeWrites + 2);
  }

  for (const stillUnreadable of [false, true]) {
    const repairPage = await popupContext.newPage();
    const repairCode = stillUnreadable ? "REC-123" : "REC-122";
    const repairDraft = JSON.stringify({ items: [{ code: repairCode, links: [publicLink] }] });
    try {
      await fs.writeFile(snapshotPath, '{"broken first version');
      const unavailable = repairPage.waitForResponse((response) => new URL(response.url()).pathname === "/api/fanhao/ltx"
        && response.request().method() === "GET" && response.status() === 503);
      await repairPage.goto(local + locationPath);
      const unavailablePayload = await (await unavailable).json();
      await repairPage.locator("#feedback").getByText(/无法读取 LTX 本地快照/).waitFor();
      await repairPage.getByRole("button", { name: "更新目录" }).click();
      await repairPage.locator("#catalogImportManual summary").click();
      const draft = repairPage.getByLabel("目录 JSON");
      await draft.fill(repairDraft);
      if (stillUnreadable) await fs.writeFile(snapshotPath, '{"broken independent replacement');
      else assert.equal((await postSync(JSON.stringify({ items: [{ code: "REC-121", links: [publicLink] }] }))).status, 200);
      const current = await fs.readFile(snapshotPath, "utf8");
      const pending = repairPage.waitForResponse((response) => new URL(response.url()).pathname === "/api/fanhao/ltx/sync"
        && response.request().method() === "POST");
      const submit = repairPage.getByRole("button", { name: "导入目录", exact: true });
      await submit.click();
      const rejected = await pending;
      assert.equal(rejected.status(), 409, "a draft opened while the catalog was unreadable must not overwrite an independent replacement");
      assert.match(unavailablePayload.snapshotVersion, /^[a-f0-9]{64}$/);
      assert.equal(rejected.request().headers()["x-fanhao-ltx-base-version"], unavailablePayload.snapshotVersion);
      assert.equal(await fs.readFile(snapshotPath, "utf8"), current);
      await repairPage.locator("#catalogImportStatus").getByText(/核对 JSON 后重新导入/).waitFor();
      assert.equal(await draft.inputValue(), repairDraft);
      await submit.click();
      await repairPage.locator("#feedback").getByText(/目录已更新/).waitFor();
      assert.equal(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code, repairCode);
    } finally { await repairPage.close(); }
  }
  await popupHost.reload();
  await popupHost.locator("#grid .code").getByText("REC-123", { exact: true }).waitFor();
  const observed = (await (await fetch(previewUrl)).json()).snapshotVersion;
  const observedSnapshot = JSON.parse(await fs.readFile(snapshotPath, "utf8"));
  const unobservedSnapshot = JSON.stringify({ ...observedSnapshot,
    items: [{ ...observedSnapshot.items[0], title: "Replacement during failed catalog hydration" }] });
  failCatalogHydration = () => {
    writeFileSync(snapshotPath, unobservedSnapshot);
    throw new Error("fixture catalog hydration failed");
  };
  const hydrationFailure = await fetch(`${previewUrl}&refresh=1`);
  assert.equal(hydrationFailure.status, 503);
  assert.equal((await hydrationFailure.json()).snapshotVersion, observed, "a read failure must identify the version the reader actually observed");
  assert.notEqual((await (await fetch(previewUrl)).json()).snapshotVersion, observed);
  await popupHost.reload();
  await popupHost.locator("#grid").getByText("Replacement during failed catalog hydration", { exact: true }).waitFor();

  const manualEditor = popupHost.getByLabel("目录 JSON");
  const unconfirmedDraft = JSON.stringify({ items: [{ code: "DRAFT-099", links: [publicLink] }] });
  const beforeUnconfirmedReply = await fs.readFile(snapshotPath, "utf8");
  const beforeUnconfirmedWrites = fullWrites();
  let unconfirmedOperationId;
  await popupHost.route((url) => url.origin === local && url.pathname === "/api/fanhao/ltx/sync", async (route) => {
    assert.equal(route.request().method(), "POST");
    unconfirmedOperationId = route.request().headers()["x-fanhao-ltx-sync-id"];
    await route.fulfill({ status: 200, contentType: "text/html", body: "<p>fixture intermediary response</p>" });
  }, { times: 1 });
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  if (!await manualEditor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
  await manualEditor.fill(unconfirmedDraft);
  await popupHost.getByRole("button", { name: "导入目录", exact: true }).click();
  await syncFeedback.getByText(/尚未确认本次同步|目录已更新/).waitFor();
  assert.match(await syncFeedback.textContent(), /尚未确认本次同步/,
    "HTTP 200 with unrelated HTML cannot confirm an unrecorded full import");
  assert.match(unconfirmedOperationId, /^[a-f0-9]{32}$/);
  assert.ok(requests.some(({ method, url }) => method === "GET" && url.pathname === "/api/fanhao/ltx/sync-status"
    && url.searchParams.get("id") === unconfirmedOperationId));
  assert.equal(await manualEditor.inputValue(), unconfirmedDraft);
  assert.deepEqual(await (await fetch(syncStatusUrl(unconfirmedOperationId))).json(), { state: "unknown" });
  assert.equal(await fs.readFile(snapshotPath, "utf8"), beforeUnconfirmedReply);
  assert.equal(fullWrites(), beforeUnconfirmedWrites);
  await popupHost.getByRole("button", { name: "结束核对", exact: true }).click();
  assert.equal(await manualEditor.inputValue(), unconfirmedDraft);
  await manualEditor.fill("");
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();

  const lateSuccessDraft = JSON.stringify({ items: [{ code: "REC-117", links: [publicLink] }] });
  const beforeLateSuccess = fullWrites();
  await popupHost.getByRole("button", { name: "更新目录" }).click();
  if (!await manualEditor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
  await manualEditor.fill(lateSuccessDraft);
  dropSyncReceipt = "/api/fanhao/ltx/sync";
  replacementSyncReceiptStatus = 200;
  hideNextSyncReceipt = true;
  await popupHost.getByRole("button", { name: "导入目录", exact: true }).click();
  await popupStatus.getByText(/尚未确认本次同步/).waitFor();
  assert.equal(await manualEditor.inputValue(), lateSuccessDraft);
  await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
  await popupStatus.getByText(/目录已同步，已重读本地目录/).waitFor();
  assert.equal(await manualEditor.inputValue(), "", "a delayed successful receipt clears only the draft it committed");
  assert.equal(fullWrites(), beforeLateSuccess + 1);
  await popupHost.getByRole("button", { name: "关闭目录导入" }).click();

  const concurrentDraftImport = { started: Promise.withResolvers(), release: Promise.withResolvers(), committed: Promise.withResolvers() };
  try {
    const submitted = JSON.stringify({ items: [{ code: "DRAFT-001", links: [publicLink] }] });
    const edited = JSON.stringify({ items: [{ code: "DRAFT-002", links: [publicLink] }] });
    const base = (await (await fetch(previewUrl)).json()).snapshotVersion;
    const before = fullWrites();
    const submit = popupHost.getByRole("button", { name: "导入目录", exact: true });
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    if (!await manualEditor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
    await manualEditor.fill(submitted);
    holdNextCatalogImport = concurrentDraftImport;
    const posting = popupHost.waitForRequest((request) => new URL(request.url()).pathname === "/api/fanhao/ltx/sync"
      && request.method() === "POST");
    await submit.click();
    await posting;
    const operationId = await concurrentDraftImport.started.promise;
    assert.deepEqual(await (await fetch(syncStatusUrl(operationId))).json(), { state: "pending" });
    await manualEditor.fill(edited);
    concurrentDraftImport.release.resolve();
    assert.equal(await concurrentDraftImport.committed.promise, 200);
    await popupHost.locator("#feedback").getByText(/目录已更新/).waitFor();
    assert.equal(await manualEditor.isVisible(), true, "an older import's success must leave newer edits visible");
    assert.equal(await manualEditor.inputValue(), edited);
    await popupStatus.getByText(/当前 JSON 尚未导入/).waitFor();
    assert.equal(fullWrites(), before + 1);
    assert.equal(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code, "DRAFT-001");

    const external = JSON.stringify({ items: [{ code: "DRAFT-003", links: [publicLink] }] });
    assert.equal((await postSync(external)).status, 200);
    const guarded = popupHost.waitForResponse((response) => new URL(response.url()).pathname === "/api/fanhao/ltx/sync"
      && response.request().method() === "POST");
    await submit.click();
    const conflict = await guarded;
    assert.equal(conflict.status(), 409);
    assert.equal(conflict.request().headers()["x-fanhao-ltx-base-version"], base, "keeping the draft open must retain its snapshot guard");
    await popupStatus.getByText(/核对 JSON 后重新导入/).waitFor();
    assert.equal(await manualEditor.inputValue(), edited);
    assert.equal(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code, "DRAFT-003");
    await submit.click();
    await popupHost.locator("#feedback").getByText(/目录已更新/).waitFor();
    await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
    assert.equal(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code, "DRAFT-002");
  } finally {
    holdNextCatalogImport = null;
    concurrentDraftImport.release.resolve();
  }

  for (const [index, scenario] of ["confirmed", "conflict", "unreadable conflict", "in-flight receipt probe"].entries()) {
    const olderAck = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    const delayedProbe = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    const obsoleteReread = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    const obsoleteReceipt = Promise.withResolvers();
    const latestPendingImport = { started: Promise.withResolvers(), release: Promise.withResolvers(), committed: Promise.withResolvers() };
    const latestPendingId = (0xe6 + index).toString(16).repeat(16);
    let latestPosting;
    let olderOperationId;
    let observeObsoleteProbe = false;
    const observeReceiptRequest = (request) => {
      const url = new URL(request.url());
      if (observeObsoleteProbe && url.pathname === "/api/fanhao/ltx/sync-status" && url.searchParams.get("id") === olderOperationId) {
        obsoleteReceipt.resolve();
      }
    };
    popupHost.on("request", observeReceiptRequest);
    try {
      const rawDraft = (code) => JSON.stringify({ items: [{ code, links: [publicLink] }] });
      const probing = scenario === "in-flight receipt probe";
      const conflict = scenario === "conflict" || scenario === "unreadable conflict";
      const currentDraft = rawDraft(probing ? "ACK-OLD" : "ACK-DRAFT");
      await popupHost.getByRole("button", { name: "更新目录" }).click();
      if (!await manualEditor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
      await manualEditor.fill(rawDraft("ACK-OLD"));
      if (conflict) assert.equal((await postSync(rawDraft("ACK-CURRENT"))).status, 200);
      const before = { reads: popupCatalogReads, full: fullWrites(), recent: recentWrites() };
      if (probing) {
        await popupHost.route((url) => url.origin === local && url.pathname === "/api/fanhao/ltx/sync-status", async (route) => {
          const id = new URL(route.request().url()).searchParams.get("id");
          const response = await route.fetch({ url: syncStatusUrl(id) });
          assert.deepEqual(await response.json(), { state: "succeeded" });
          delayedProbe.started.resolve(id);
          await delayedProbe.release.promise;
          await route.fulfill({ response });
        }, { times: 1 });
      }
      await popupHost.route((url) => url.origin === local && url.pathname === "/api/fanhao/ltx/sync", async (route) => {
        const response = await route.fetch({ url: syncUrl });
        assert.equal(response.status(), conflict ? 409 : 200);
        const body = await response.json();
        if (conflict) assert.equal(body.code, "ltx-snapshot-changed");
        else assert.deepEqual(body, { ok: true });
        olderAck.started.resolve(route.request().headers()["x-fanhao-ltx-sync-id"]);
        await olderAck.release.promise;
        if (probing) await route.abort();
        else if (scenario === "unreadable conflict") await route.fulfill({ status: 409, contentType: "application/json", body: "{" });
        else await route.fulfill({ response });
      }, { times: 1 });
      await popupHost.getByRole("button", { name: "导入目录", exact: true }).click();
      olderOperationId = await olderAck.started.promise;
      assert.equal(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code, conflict ? "ACK-CURRENT" : "ACK-OLD");
      if (probing) {
        olderAck.release.resolve();
        assert.equal(await delayedProbe.started.promise, olderOperationId);
      } else {
        await manualEditor.fill(currentDraft);
      }

      const base = await (await fetch(previewUrl)).json();
      holdNextCatalogImport = latestPendingImport;
      latestPosting = fetch(`${syncUrl}/recent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-FanHao-Ltx-Base-Version": base.snapshotVersion,
          "X-FanHao-Ltx-Sync-Id": latestPendingId },
        body: JSON.stringify({ baseFetchedAt: base.fetchedAt, catalog: { items: [] } })
      });
      assert.equal(await latestPendingImport.started.promise, latestPendingId);
      assert.deepEqual(await (await fetch(syncStatusUrl(latestPendingId))).json(), { state: "pending" });
      const newest = { id: `newer-pending-after-ack-${index}`, recovery: { base: base.fetchedAt, baseVersion: base.snapshotVersion,
        operationId: latestPendingId, pending: true } };
      await popupHost.evaluate((state) => sessionStorage.setItem("fanhao.ltx.sync-recovery.v1", JSON.stringify(state)), newest);
      holdPopupCatalogRead = obsoleteReread;
      observeObsoleteProbe = true;
      if (probing) delayedProbe.release.resolve();
      else olderAck.release.resolve();
      const outcome = await Promise.race([
        obsoleteReread.started.promise.then(() => "obsolete reread"),
        obsoleteReceipt.promise.then(() => "obsolete receipt check"),
        popupHost.waitForFunction(() => !document.getElementById("syncCatalog").disabled).then(() => "newer receipt ready")
      ]);
      assert.deepEqual({ outcome, draft: await manualEditor.inputValue() }, { outcome: "newer receipt ready", draft: currentDraft },
        `a superseded ${scenario} acknowledgment must leave the current receipt controls and draft alone`);
      holdPopupCatalogRead = null;
      assert.match(await popupStatus.textContent(), /尚未收到本次同步回执/);
      assert.ok(await popupHost.getByRole("button", { name: "结束核对", exact: true }).isVisible());
      assert.equal(await popupHost.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.ltx.sync-recovery.v1")).id), newest.id);
      assert.equal(popupCatalogReads, before.reads);

      latestPendingImport.release.resolve();
      assert.deepEqual(await (await latestPosting).json(), { ok: true, added: 0 });
      await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
      await popupStatus.getByText(/没有新收录作品/).waitFor();
      assert.equal(popupCatalogReads, before.reads + 1);
      assert.equal(fullWrites(), before.full + 1);
      assert.equal(recentWrites(), before.recent + 1);
      assert.equal(await manualEditor.inputValue(), currentDraft);
      await manualEditor.fill("");
      await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
    } finally {
      popupHost.off("request", observeReceiptRequest);
      holdNextCatalogImport = null;
      holdPopupCatalogRead = null;
      olderAck.release.resolve();
      delayedProbe.release.resolve();
      obsoleteReread.release.resolve();
      latestPendingImport.release.resolve();
      if (latestPosting) await latestPosting.catch(() => {});
    }
  }

  const conflictDraftRead = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  try {
    const rawDraft = (code) => JSON.stringify({ items: [{ code, links: [publicLink] }] });
    const submit = popupHost.getByRole("button", { name: "导入目录", exact: true });
    const waitForManualImport = () => popupHost.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/fanhao/ltx/sync" && response.request().method() === "POST");
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    if (!await manualEditor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
    await manualEditor.fill(rawDraft("DRAFT-011"));
    assert.equal((await postSync(rawDraft("DRAFT-012"))).status, 200);
    const latestVersion = (await (await fetch(previewUrl)).json()).snapshotVersion;
    const before = fullWrites();

    holdPopupCatalogRead = conflictDraftRead;
    const rejected = waitForManualImport();
    await submit.click();
    assert.equal((await rejected).status(), 409);
    await conflictDraftRead.started.promise;
    await manualEditor.fill("");
    await manualEditor.fill(rawDraft("DRAFT-013"));
    conflictDraftRead.release.resolve();
    await popupStatus.getByText(/核对 JSON 后重新导入/).waitFor();
    assert.equal(await manualEditor.inputValue(), rawDraft("DRAFT-013"));
    assert.equal(fullWrites(), before + 1, "reading the newer snapshot must not import the draft");

    const confirmation = waitForManualImport();
    await submit.click();
    const committed = await confirmation;
    assert.deepEqual({ status: committed.status(), version: committed.request().headers()["x-fanhao-ltx-base-version"] },
      { status: 200, version: latestVersion }, "the first explicit retry after conflict reread must use the checked base with the new draft");
    await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
    assert.equal(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code, "DRAFT-013");
  } finally {
    holdPopupCatalogRead = null;
    conflictDraftRead.release.resolve();
  }

  for (const [index, source] of ["file", "clipboard"].entries()) {
    const draft = (offset) => JSON.stringify({ items: [{ code: `DRAFT-${20 + index * 3 + offset}`, links: [publicLink] }] });
    const submit = popupHost.getByRole("button", { name: "导入目录", exact: true });
    const waitForManualImport = () => popupHost.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/fanhao/ltx/sync" && response.request().method() === "POST");
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    if (!await manualEditor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
    await manualEditor.fill(draft(0));
    assert.equal((await postSync(draft(1))).status, 200);
    const latestVersion = (await (await fetch(previewUrl)).json()).snapshotVersion;
    failNextPopupCatalogRead = true;
    const before = fullWrites();
    const originalConflict = waitForManualImport();
    await submit.click();
    assert.equal((await originalConflict).status(), 409);
    await popupStatus.getByText(/暂时无法重新读取本地目录/).waitFor();

    const pendingName = "reread-replacement.json";
    await popupHost.evaluate(({ source, pendingName }) => {
      const result = { ...Promise.withResolvers(), started: false };
      window.fixtureRereadSource = result;
      const hold = () => { result.started = true; return result.promise; };
      if (source === "clipboard") navigator.clipboard.readText = hold;
      else {
        const text = File.prototype.text;
        File.prototype.text = function () { return this.name === pendingName ? hold() : text.call(this); };
      }
    }, { source, pendingName });
    if (source === "clipboard") await popupHost.getByRole("button", { name: "从剪贴板导入目录" }).click();
    else await popupHost.locator("#catalogImportFile").setInputFiles({ name: pendingName, mimeType: "application/json", buffer: Buffer.from(draft(2)) });
    await popupHost.waitForFunction(() => window.fixtureRereadSource.started);
    await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
    await popupStatus.getByText(/核对 JSON 后重新导入/).waitFor();

    const autoStatus = await popupHost.evaluate(async (value) => {
      const fetchCurrent = window.fetch.bind(window);
      let posted;
      window.fetch = (url, options) => {
        const response = fetchCurrent(url, options);
        if (url === "/api/fanhao/ltx/sync" && options?.method === "POST") posted = response;
        return response;
      };
      window.fixtureRereadSource.resolve(value);
      await Promise.resolve();
      window.fetch = fetchCurrent;
      return posted ? (await posted).status : null;
    }, draft(2));
    assert.equal(autoStatus, null, "a delayed clipboard read after conflict recheck must wait for explicit confirmation");
    await popupStatus.getByText(source === "file" ? /已选 reread-replacement.json/ : /已读取剪贴板.*导入目录/).waitFor();
    assert.equal(await manualEditor.inputValue(), draft(2));
    assert.equal(fullWrites(), before + 1);
    const explicitImport = waitForManualImport();
    await submit.click();
    const committed = await explicitImport;
    assert.deepEqual({ status: committed.status(), version: committed.request().headers()["x-fanhao-ltx-base-version"] },
      { status: 200, version: latestVersion }, `the delayed ${source} draft must use the rechecked base on deliberate submission`);
    await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
    assert.equal(JSON.parse(await fs.readFile(snapshotPath, "utf8")).items[0].code, `DRAFT-${22 + index * 3}`);
  }

  const olderAddedAt = latestAddedAt + 12 * hour;
  const newerAddedAt = olderAddedAt + hour;
  const tabSnapshot = (code, added_at) => JSON.stringify({ items: [{ code, links: [publicLink], added_at }] });
  assert.equal((await postSync(tabSnapshot("TAB-OLD", olderAddedAt))).status, 200);
  const olderTabVersion = (await (await fetch(previewUrl)).json()).snapshotVersion;
  await popupHost.reload();
  await popupHost.locator("#grid .code").getByText("TAB-OLD", { exact: true }).waitFor();
  assert.equal((await postSync(tabSnapshot("TAB-NEW", newerAddedAt))).status, 200);
  failCatalogHydration = () => { throw new Error("fixture local catalog hydration interrupted"); };
  const failedTabRead = popupHost.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/fanhao/ltx" && url.searchParams.get("refresh") === "1";
  });
  await popupHost.locator("#reload").click();
  const unreadableTabSnapshot = await failedTabRead;
  assert.equal(unreadableTabSnapshot.status(), 503);
  const { snapshotVersion: newerTabVersion } = await unreadableTabSnapshot.json();
  assert.match(newerTabVersion, /^[a-f0-9]{64}$/);
  assert.notEqual(newerTabVersion, olderTabVersion);
  await popupHost.locator("#feedback").getByText(/本地目录或文件索引失败/).waitFor();
  assert.deepEqual(await popupHost.locator("#grid .code").allTextContents(), ["TAB-OLD"]);

  await popupHost.evaluate(() => {
    window.fixtureSyncPopupRequests = [];
    window.fixtureOpenSyncPopup = window.open;
    window.open = (url) => { window.fixtureSyncPopupRequests.push(String(url)); return null; };
  });
  try {
    const beforeRecheck = { reads: popupCatalogReads, full: fullWrites(), recent: recentWrites() };
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    assert.ok(await popupHost.getByRole("button", { name: "完整同步", exact: true }).isEnabled(),
      "the known newer version still allows guarded full repair");
    const incrementalAction = popupHost.locator("#openRecentSync");
    await incrementalAction.click();
    assert.equal(await popupHost.evaluate(() => window.fixtureSyncPopupRequests.length), 0,
      "quick sync must read the newer snapshot locally before an official request");
    await popupStatus.getByText("已读取最新本地目录。", { exact: true }).waitFor();
    assert.deepEqual(await popupHost.locator("#grid .code").allTextContents(), ["TAB-NEW"]);
    assert.equal(popupCatalogReads, beforeRecheck.reads + 1);
    assert.equal(await incrementalAction.textContent(), "只拉新增");
    await incrementalAction.click();
    const [collector] = await popupHost.evaluate(() => window.fixtureSyncPopupRequests);
    assert.equal(new URLSearchParams(new URL(collector).hash.slice(1)).get("fanhaoSince"), String(newerAddedAt - 48 * hour));
    assert.equal(fullWrites(), beforeRecheck.full);
    assert.equal(recentWrites(), beforeRecheck.recent);
    await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  } finally {
    await popupHost.evaluate(() => { window.open = window.fixtureOpenSyncPopup; });
  }

  for (const [index, damagedBody] of ["{", "null"].entries()) {
    const staged = JSON.stringify({ items: [{ code: `BODY-${index + 1}`, links: [publicLink] }] });
    const replacement = JSON.stringify({ items: [{ code: `EXT-${index + 1}`, links: [publicLink] }] });
    const waitForManualImport = () => popupHost.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/fanhao/ltx/sync" && response.request().method() === "POST");
    const submit = popupHost.getByRole("button", { name: "导入目录", exact: true });
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    if (!await manualEditor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
    await manualEditor.fill(staged);
    assert.equal((await postSync(replacement)).status, 200);
    const latestVersion = (await (await fetch(previewUrl)).json()).snapshotVersion;
    const latestContents = await fs.readFile(snapshotPath, "utf8");
    const before = fullWrites();
    const receiptInitiallyUnavailable = index === 1;
    hideNextSyncReceipt = receiptInitiallyUnavailable;
    await popupHost.route((url) => url.origin === local && url.pathname === "/api/fanhao/ltx/sync", async (route) => {
      const real = await route.fetch({ url: syncUrl });
      assert.equal(real.status(), 409);
      assert.equal((await real.json()).code, "ltx-snapshot-changed");
      await route.fulfill({ status: 409, contentType: "application/json", body: damagedBody });
    }, { times: 1 });
    const rejecting = waitForManualImport();
    await submit.click();
    const rejected = await rejecting;
    assert.equal(rejected.status(), 409);
    assert.equal(await rejected.text(), damagedBody);
    const operationId = rejected.request().headers()["x-fanhao-ltx-sync-id"];
    assert.equal((await (await fetch(syncStatusUrl(operationId))).json()).code, "ltx-snapshot-changed");
    await popupHost.waitForFunction(() => !document.getElementById("syncCatalog").disabled);
    if (receiptInitiallyUnavailable) {
      assert.match(await popupStatus.textContent(), /尚未确认本次同步/);
      assert.ok(await submit.isDisabled());
      await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
      await popupStatus.getByText(/核对 JSON 后重新导入/).waitFor();
    } else {
      assert.match(await popupStatus.textContent(), /核对 JSON 后重新导入/,
        "an unusable 409 response body must recover the conflict through its exact receipt");
    }
    assert.equal(await manualEditor.inputValue(), staged);
    assert.equal(await fs.readFile(snapshotPath, "utf8"), latestContents);
    assert.equal(fullWrites(), before + 1, "checking the receipt must never resubmit the draft");
    const retrying = waitForManualImport();
    await submit.click();
    const accepted = await retrying;
    assert.equal(accepted.status(), 200);
    assert.equal(accepted.request().headers()["x-fanhao-ltx-base-version"], latestVersion);
    await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
  }

  const heldCatalogReply = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  try {
    const savedCatalog = (code) => JSON.stringify({ items: [{ code, links: [publicLink] }] });
    const currentCatalog = savedCatalog("VISIBLE-001");
    assert.equal((await postSync(currentCatalog)).status, 200);
    await popupHost.reload();
    const visibleCodes = popupHost.locator("#grid .code");
    await visibleCodes.getByText("VISIBLE-001", { exact: true }).waitFor();
    await popupHost.route((url) => url.origin === local && url.pathname === "/api/fanhao/ltx", async (route) => {
      const response = await route.fetch({ url: `${origin}/api/fanhao/ltx?fixture=runtime` });
      assert.equal(response.status(), 200);
      const payload = await response.json();
      assert.deepEqual(payload.items.map(({ code }) => code), ["INTERMEDIATE-001"]);
      heldCatalogReply.started.resolve(payload.snapshotVersion);
      await heldCatalogReply.release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await popupHost.getByRole("button", { name: "更新目录" }).click();
    if (!await manualEditor.isVisible()) await popupHost.locator("#catalogImportManual summary").click();
    await manualEditor.fill(savedCatalog("INTERMEDIATE-001"));
    await popupHost.getByRole("button", { name: "导入目录", exact: true }).click();
    const intermediateVersion = await heldCatalogReply.started.promise;
    const latestId = "ea".repeat(16);
    assert.equal((await postSync(currentCatalog, { "X-FanHao-Ltx-Base-Version": intermediateVersion,
      "X-FanHao-Ltx-Sync-Id": latestId })).status, 200);
    assert.deepEqual(await (await fetch(syncStatusUrl(latestId))).json(), { state: "succeeded" });
    const latestSnapshot = await (await fetch(previewUrl)).json();
    assert.notEqual(latestSnapshot.snapshotVersion, intermediateVersion);
    assert.deepEqual(latestSnapshot.items.map(({ code }) => code), ["VISIBLE-001"]);
    await popupHost.evaluate(() => sessionStorage.setItem("fanhao.ltx.sync-recovery.v1",
      JSON.stringify({ id: "newer-committed-grid", recovery: { confirmed: true } })));

    heldCatalogReply.release.resolve();
    await popupHost.waitForFunction(() => !document.getElementById("syncCatalog").disabled);
    assert.deepEqual(await visibleCodes.allTextContents(), ["VISIBLE-001"],
      "a materialized older response must not replace the displayed catalog once a newer receipt owns it");
    await popupStatus.getByText(/目录已同步.*重读本地目录/).waitFor();
    assert.equal(await popupHost.evaluate(() => JSON.parse(sessionStorage.getItem("fanhao.ltx.sync-recovery.v1")).id),
      "newer-committed-grid");

    const beforeRead = popupCatalogReads;
    await popupHost.getByRole("button", { name: "重读本地目录", exact: true }).click();
    await popupStatus.getByText(/目录已同步，已重读本地目录/).waitFor();
    assert.deepEqual(await visibleCodes.allTextContents(), ["VISIBLE-001"]);
    assert.equal(popupCatalogReads, beforeRead + 1);
    await popupHost.getByRole("button", { name: "关闭目录导入" }).click();
  } finally {
    heldCatalogReply.release.resolve();
  }

  const beforeExternalWrite = JSON.parse(await fs.readFile(snapshotPath, "utf8"));
  const beforeExternalBase = (await (await fetch(previewUrl)).json()).snapshotVersion;
  const snapshotAfterPendingImport = JSON.stringify({ ...beforeExternalWrite,
    items: [{ ...beforeExternalWrite.items[0], title: "Independent catalog change" }] });
  await fs.writeFile(snapshotPath, snapshotAfterPendingImport);
  const sameTimeImport = await postSync(JSON.stringify(catalog), { "X-FanHao-Ltx-Base-Version": beforeExternalBase });
  assert.equal(sameTimeImport.status, 409, "equal publication times do not make a replaced snapshot the same version");
  const sameTimeRecent = await fetch(`${syncUrl}/recent`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-FanHao-Ltx-Base-Version": beforeExternalBase },
    body: JSON.stringify({ baseFetchedAt: beforeExternalWrite.fetched_at, catalog: { items: [{ code: "REC-113", links: [publicLink] }] } })
  });
  assert.equal(sameTimeRecent.status, 409);
  assert.equal((await sameTimeRecent.json()).code, "ltx-snapshot-changed");
  assert.equal(await fs.readFile(snapshotPath, "utf8"), snapshotAfterPendingImport);
  await popupContext.unrouteAll({ behavior: "wait" });
  await popupContext.close();

  const failedId = "1234567890abcdef1234567890abcdef";
  const failedHeaders = { "X-FanHao-Ltx-Sync-Id": failedId };
  assert.equal((await postSync(JSON.stringify({ items: [] }), failedHeaders)).status, 422);
  const failedReceipt = await (await fetch(syncStatusUrl(failedId))).json();
  assert.equal(failedReceipt.state, "failed");
  assert.ok(failedReceipt.error);
  assert.equal((await postSync(JSON.stringify(catalog), failedHeaders)).status, 409);
  assert.deepEqual(await (await fetch(syncStatusUrl(failedId))).json(), failedReceipt);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), snapshotAfterPendingImport);

  const fullId = "a".repeat(32), recentId = "b".repeat(32), noOpId = "c".repeat(32), injectedId = "d".repeat(32);
  const olderReceipts = Array.from({ length: 64 }, (_, index) => ({ id: (index + 1).toString(16).padStart(32, "0"), added: 1 }));
  await fs.writeFile(snapshotPath, JSON.stringify({ ...JSON.parse(snapshotAfterPendingImport), sync_receipts: olderReceipts }));
  const syncHeaders = (id) => ({ "X-FanHao-Ltx-Sync-Id": id });
  assert.equal((await postSync(JSON.stringify(catalog), syncHeaders(fullId))).status, 200);
  const postRecent = async (id) => fetch(`${syncUrl}/recent`, {
    method: "POST", headers: { "Content-Type": "application/json", ...syncHeaders(id) },
    body: JSON.stringify({ baseFetchedAt: JSON.parse(await fs.readFile(snapshotPath, "utf8")).fetched_at,
      catalog: { items: [{ code: "REC-118", links: [publicLink] }] } })
  });
  assert.deepEqual(await (await postRecent(recentId)).json(), { ok: true, added: 1 });
  const beforeNoOp = await fs.readFile(snapshotPath, "utf8");
  assert.deepEqual(await (await postRecent(noOpId)).json(), { ok: true, added: 0 });
  assert.equal(await fs.readFile(snapshotPath, "utf8"), beforeNoOp);
  assert.deepEqual(await (await fetch(syncStatusUrl(noOpId))).json(), { state: "succeeded", added: 0 });
  assert.equal((await postSync(JSON.stringify({ ...catalog, sync_receipts: [{ id: injectedId, added: 1 }] }))).status, 200);
  const latest = await fs.readFile(snapshotPath, "utf8");
  assert.deepEqual(JSON.parse(latest).sync_receipts.map(({ id }) => id), [...olderReceipts.slice(2).map(({ id }) => id), fullId, recentId]);
  runtime.beginStop();
  assert.match((await (await postSync(JSON.stringify(catalog))).json()).error, /正在停止/);
  await runtime.stop();
  assert.equal(await fs.readFile(snapshotPath, "utf8"), latest);

  const restartedRuntime = createCatalogRuntime(runtimeDependencies);
  routeSnapshot = restartedRuntime.routeApi;
  assert.deepEqual(await (await fetch(syncStatusUrl(fullId))).json(), { state: "succeeded" },
    "a committed full import receipt should survive service restart and subsequent writes");
  assert.deepEqual(await (await fetch(syncStatusUrl(recentId))).json(), { state: "succeeded", added: 1 });
  for (const id of [noOpId, injectedId, failedId, olderReceipts[0].id, olderReceipts[1].id]) {
    assert.deepEqual(await (await fetch(syncStatusUrl(id))).json(), { state: "unknown" });
  }
  assert.equal((await postSync(JSON.stringify({ items: [{ code: "REC-119", links: [publicLink] }] }), syncHeaders(fullId))).status, 409);
  assert.deepEqual(await (await fetch(syncStatusUrl(fullId))).json(), { state: "succeeded" });
  assert.equal(await fs.readFile(snapshotPath, "utf8"), latest, "a durable duplicate request must leave the current catalog untouched");
  await restartedRuntime.stop();
  console.log("LTX filter views browser verification passed.");
} finally {
  await browser?.close();
  await temporary?.cleanup();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
