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
  await openViews();
  await dialog.getByLabel("视图名称").fill(filterName);
  await dialog.getByRole("button", { name: "保存当前筛选" }).click();
  await dialog.getByRole("button", { name: "复制当前筛选链接" }).click();
  const linkInput = dialog.getByLabel("当前筛选链接");
  await linkInput.waitFor();
  const copiedLink = await linkInput.inputValue();
  assert.deepEqual(Object.fromEntries(new URL(copiedLink).searchParams), filters);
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

  const resourcePage = await context.newPage();
  try {
    const primary = "ed2k://|file|FIX-001-9G.mp4|9663676416|00112233445566778899aabbccddeeff|/";
    const alternate = "ed2k://|file|FIX-001-LTX-C.mp4|6442450944|ffeeddccbbaa99887766554433221100|/";
    const magnet = "magnet:?xt=urn:btih:00112233445566778899aabbccddeeff00112233";
    const multiItem = item(1, 0, { links: [
      { type: "ed2k", url: primary, size: 9 * 1024 ** 3 },
      { type: "ed2k", url: alternate, size: 6 * 1024 ** 3, sizeMatch: true, subtitledLtx: true },
      { type: "magnet", url: magnet }
    ] });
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
      route.fulfill({ json: { items: [multiItem, largerItem], libraryChecked: true, downloadsChecked: true } }));
    await resourcePage.route((url) => url.origin === origin && url.pathname === "/api/fanhao/ltx/local-media" && url.searchParams.get("code") === "FIX-003",
      (route) => route.fulfill({ json: { copies: [existing] } }));
    await resourcePage.goto(`${origin}${locationPath}?local=all`);

    const multiCard = resourcePage.locator("#grid .card").filter({ has: resourcePage.getByRole("button", { name: "FIX-001", exact: true }) });
    const firstLink = multiCard.locator(".copy-btn");
    await firstLink.waitFor();
    assert.deepEqual(await firstLink.evaluateAll((links) => links.map((link) => link.getAttribute("href"))), [primary]);

    const trigger = multiCard.getByRole("button", { name: "查看 FIX-001 的 3 条资源链接" });
    await trigger.click();
    const dialog = resourcePage.locator("#resourceLinksDialog");
    await dialog.waitFor();
    const links = dialog.locator("#resourceLinksList .copy-btn");
    assert.deepEqual(await links.evaluateAll((nodes) => nodes.map((link) =>
      [link.getAttribute("href"), link.getAttribute("target")])), [[primary, "_blank"], [alternate, "_blank"], [magnet, "_blank"]]);
    await dialog.getByRole("button", { name: "关闭资源链接" }).click();

    const largerCard = resourcePage.locator("#grid .card").filter({ has: resourcePage.getByRole("button", { name: "FIX-003", exact: true }) });
    const largerPrimary = largerCard.locator(".copy-btn");
    assert.equal(await largerPrimary.getAttribute("href"), smaller);
    await localStatus(resourcePage, "remote-larger").click();
    assert.equal(await largerPrimary.getAttribute("href"), larger, "a card selected for a larger remote file must open a matching link");
    await resourcePage.locator("#subtitleFilter").selectOption("ltx-c");
    assert.equal(await largerPrimary.getAttribute("href"), largerSubtitled, "the card must respect the subtitle filter when choosing a larger link");
  } finally {
    await resourcePage.close();
  }

  await openViews();
  await dialog.getByRole("button", { name: `删除 ${filterName}` }).click();
  await page.reload();
  await waitCount(2);
  await openViews();
  await dialog.locator("#filterViewsEmpty").waitFor();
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
  assert.equal(requests.some(({ method }) => method !== "GET"), false);
  assert.deepEqual(errors, []);

  await page.locator("#search").fill("");
  const marked = localStatus(page, "marked");
  await marked.click();
  await marked.click();
  const uhd = localStatus(page, "uhd");
  await uhd.click();
  await waitCount(2);
  assert.deepEqual((await codes()).sort(), ["FIX-001", "FIX-003"]);
  assert.equal(new URL(page.url()).searchParams.get("local"), "unmarked-4k");
  await uhd.click();
  await waitCount(2);
  assert.deepEqual((await codes()).sort(), ["FIX-002", "FIX-004"]);
  await page.goto(`${origin}${locationPath}?local=unmarked`);
  await waitCount(4);
  assert.deepEqual((await codes()).sort(), ["FIX-001", "FIX-002", "FIX-003", "FIX-004"]);
  assert.deepEqual(errors, []);
  await localStatus(page, "all").click();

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
    await batchPage.locator("#grid .code").nth(4).waitFor();
    await batchPage.getByRole("button", { name: /批量操作/ }).click();
    await batchPage.locator("#grid .code").filter({ hasText: "FIX-001" }).waitFor();
    const batchDialog = batchPage.getByRole("dialog", { name: "批量操作" });
    const addLinks = batchDialog.getByRole("button", { name: /逐条添加/ });
    assert.equal(await addLinks.isEnabled(), false, "a partial result must not start a batch while more matches are pending");
    const mode = batchDialog.locator("#batchMode");
    await mode.selectOption("missing");
    assert.equal(await addLinks.isDisabled(), true);
    await mode.selectOption("unmarked");
    finishBatchProbes.resolve();
    await batchDialog.locator("#submitBatch:enabled").waitFor();
    assert.equal(await addLinks.isEnabled(), true, "irrelevant or already size-matched items must not hold up the confirmed batch");
    assert.deepEqual(await batchDialog.locator("#batchList strong").allTextContents(), ["FIX-001", "FIX-002"]);
    await mode.selectOption("larger");
    assert.equal(await addLinks.isDisabled(), true, "a larger alternative now makes the held item relevant");
    finishExcludedProbes.resolve();
    await batchDialog.locator("#submitBatch:enabled").waitFor();
    assert.deepEqual(await batchDialog.locator("#batchList strong").allTextContents(), ["FIX-001", "FIX-002", "FIX-006"]);
  } finally {
    finishBatchProbes.resolve();
    finishExcludedProbes.resolve();
    await batchPage.close();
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
    await remaining.locator(".fanhao-local-media").getByText(/3840×2160/).waitFor();
    assert.equal(localReads, 2);
  } finally {
    releaseOldCatalog.resolve();
    await localRemovalPage.close();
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
  const clipboardImport = importer.getByRole("button", { name: "从剪贴板导入目录" });
  await page.evaluate((json) => { navigator.clipboard.readText = async () => json; },
    JSON.stringify({ data: { ...catalog, offset: 0, total: 1, hasMore: false } }));
  await clipboardImport.click();
  await importer.waitFor({ state: "hidden" });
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
  for (const [reply, hint] of [
    [{ json: JSON.stringify(capturedCatalog) }, /同步脚本版本过旧.*已保留本地快照/],
    [{ catalogProtocol: 2, json: JSON.stringify({ total: 2, data: capturedCatalog }) }, /目录分页尚未完整.*已保留本地快照/],
    [{ catalogProtocol: 2, json: JSON.stringify({ items: [firstItem] }) }, /目录格式无法导入.*已保留本地快照/]
  ]) {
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
      const [capture] = await Promise.all([host.waitForEvent("popup"), start.click()]);
      const status = host.locator("#catalogImportStatus");
      await status.getByText(hint).waitFor({ timeout: 5000 });
      await capture.close();
      await host.waitForFunction(() => !document.getElementById("openCatalogSync").disabled);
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
  await popupStatus.getByText(/完整同步/).waitFor();
  const isUnverifiedSession = (response) => response.url() === `${official}/api/crypto/session` && response.status() === 403;
  const [officialWindow] = await Promise.all([
    popupHost.waitForEvent("popup"),
    popupHost.getByRole("button", { name: "完整同步" }).click(),
    popupContext.waitForEvent("response", { predicate: isUnverifiedSession, timeout: 6000 })
  ]);
  await Promise.all([
    officialWindow.waitForResponse(isUnverifiedSession, { timeout: 6000 }),
    popupHost.clock.fastForward(120_000)
  ]);
  assert.equal(officialWindow.isClosed(), false);
  assert.equal(await fs.readFile(snapshotPath, "utf8"), saved);
  const secondPageRequest = officialWindow.waitForRequest("**/api/items/query");
  await officialWindow.getByRole("button", { name: "完成验证" }).click();
  await secondPageRequest;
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
  assert.equal(syncPosts.length, 0, "an unimportable capture must not start a catalog import");
  await popupHost.clock.fastForward(150_000);
  const lastPageRequest = officialWindow.waitForRequest("**/api/items/query");
  releaseSecondPage.resolve();
  await lastPageRequest;
  assert.equal(await fs.readFile(snapshotPath, "utf8"), saved);
  await popupHost.clock.fastForward(120_000);
  assert.equal(officialWindow.isClosed(), false);
  const popupClosed = officialWindow.waitForEvent("close");
  releaseLastPage.resolve();
  await popupClosed;
  await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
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
  const [idlePopup] = await Promise.all([
    popupHost.waitForEvent("popup"), openSync.click(),
    popupContext.waitForEvent("response", { predicate: isUnverifiedSession, timeout: 6000 })
  ]);
  const idleClosed = idlePopup.waitForEvent("close");
  await popupHost.clock.fastForward(5 * 60_000 + 500);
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
  await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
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
  await fastClosed;
  await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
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
  const quickSync = async () => {
    await openQuickSync();
    await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
  };
  await quickSync();
  assert.deepEqual(recentQueryOffsets, [0, 2, 4]);
  const afterRecent = await fs.readFile(snapshotPath, "utf8");
  const recentSnapshot = JSON.parse(afterRecent);
  assert.deepEqual(recentSnapshot.items.slice(0, 4312), fastSnapshot.items);
  assert.deepEqual(recentSnapshot.items.slice(4312).map(({ code, links }) => ({ code, links })), [
    { code: "NEW-001", links: [publicLink, alternateLink] }, { code: "NEW-002", links: [] }
  ]);
  await quickSync();
  assert.equal(await fs.readFile(snapshotPath, "utf8"), afterRecent);
  const recentWrites = () => requests.filter(({ method, url }) => method === "POST" && url.pathname === "/api/fanhao/ltx/sync/recent").length;
  for (const scenario of Object.keys(invalidRecentPages)) {
    popupScenario = scenario;
    const before = recentWrites();
    await openQuickSync();
    await popupHost.waitForFunction(() => document.querySelector("#catalogImportStatus").textContent.includes("读取官网目录时中断")
      || document.querySelector("#feedback").textContent.includes("已新增"), undefined, { timeout: 6000 });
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
    await quickSync();
    const applied = JSON.parse(await fs.readFile(snapshotPath, "utf8"));
    assert.equal(applied.items.at(-1).code, code);
  }
  assert.equal(recentWrites(), beforeReceiptRecovery + 2, "receipt recovery must not retry the POST");
  const recoveredSnapshot = await fs.readFile(snapshotPath, "utf8");
  const beforeUnreadableNoop = { reads: popupCatalogReads, writes: recentWrites() };
  recentReceiptOverride = "{";
  await quickSync();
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
  assert.equal(popupCatalogReads, readsAfterConflict + 1, "retry must only re-read the local directory once");
  assert.equal(recentQueryOffsets.length, officialReadsAfterConflict, "retry must not fetch another official catalog");
  assert.equal(recentWrites(), beforeConflict + 1, "refreshing the base must not submit another import");
  assert.equal(await fs.readFile(snapshotPath, "utf8"), newerSnapshot);
  await popupHost.getByRole("button", { name: "只拉新增" }).click();
  await popupHost.locator("#catalogImport").waitFor({ state: "hidden" });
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

    await popupHost.getByRole("button", { name: "只拉新增", exact: true }).click();
    await syncFeedback.getByText(/没有新收录作品/).waitFor();
    assert.equal(await editor.isVisible(), true, "a no-op recent update keeps the pending editor visible");
    assert.equal(await editor.inputValue(), pendingEditorJson);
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
