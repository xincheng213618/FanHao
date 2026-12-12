import assert from "node:assert/strict";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const publicRoot = fileURLToPath(new URL("../public", import.meta.url));
const diskPath = "/modules/fanhao/disk-usage/index.html";
const drives = ["A", "B", "C", "D", "E", "F"].map((id) => ({
  id, name: `Fixture ${id}`, root: `${id}:/`,
  capacity: { available: id !== "B" },
  cache: id === "F" ? null : { scanId: `scan-${id}`, completedAt: "2026-11-13T00:00:00.000Z" }
}));
const driveA = drives[0];
const driveB = drives[1];
const makeItem = (drive, name, size, { directory = false, parent = drive.root } = {}) => ({
  name, path: `${parent}${name}`, parentPath: drive.root, size,
  extension: directory ? "" : path.extname(name), isDirectory: directory,
  fileCount: directory ? 2 : 0, directoryCount: 0
});
const reportA = makeItem(driveA, "report-a.txt", 120);
const reportB = makeItem(driveB, "report-b.png", 310);
const folderB = makeItem(driveB, "report-folder", 210, { directory: true });
const previousCacheRow = makeItem(driveA, "publication-old.txt", 210);
const publishedCacheRow = makeItem(driveA, "publication-new.txt", 210);
const healthyCacheRow = makeItem(driveB, "publication-healthy.txt", 310);
const requests = [];
const firstWaveStarted = Promise.withResolvers();
const releaseFirstWave = Promise.withResolvers();
const outdatedStarted = Promise.withResolvers();
const releaseOutdated = Promise.withResolvers();
const releaseArchiveTail = Promise.withResolvers();
const healthyPublicationRead = Promise.withResolvers();
const releaseHealthyPublication = Promise.withResolvers();
const releasePreviewReveal = Promise.withResolvers();
const scanStartRequested = Promise.withResolvers();
const releaseScanStart = Promise.withResolvers();
let failB = true;
let failScanStart = false;
let holdPreviewReveal = true;
let activeReads = 0;
let peakReads = 0;

function json(response, payload, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://fixture");
  const drive = drives.find(({ id }) => id === url.searchParams.get("drive"));
  const query = url.searchParams.get("q");
  requests.push({ url, method: request.method });
  if (url.pathname === "/api/modules") return json(response, { modules: [] });
  if (url.pathname === "/api/disk-usage/summary") return json(response, { drives });
  if (url.pathname === "/api/disk-usage/refresh" && request.method === "POST") {
    if (failScanStart) {
      failScanStart = false;
      return json(response, { error: "fixture scan could not start" }, 503);
    }
    scanStartRequested.resolve();
    await releaseScanStart.promise;
    driveA.task = { scanId: "published-A", state: "scanning" };
    response.writeHead(202, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end('{"task":');
    return;
  }
  if (url.pathname === "/api/disk-usage/tree") {
    const target = url.searchParams.get("path");
    const root = makeItem(drive, "", 1000, { directory: true });
    root.name = drive.name;
    root.parentPath = "";
    const children = target === folderB.path ? [] : drive === driveA ? [reportA] : [];
    const node = target === folderB.path ? folderB : root;
    return json(response, { drive, cache: drive.cache, node, path: target, children });
  }
  if (url.pathname === "/api/disk-usage/search") {
    activeReads++;
    peakReads = Math.max(peakReads, activeReads);
    try {
      if (query === "report" && drive.id === "C") {
        firstWaveStarted.resolve();
        await releaseFirstWave.promise;
      }
      if (query === "report" && drive === driveB && failB) {
        failB = false;
        return json(response, { error: "fixture cache unavailable" }, 503);
      }
      if (query === "outdated" && drive === driveA) {
        outdatedStarted.resolve();
        await releaseOutdated.promise;
        return json(response, { items: [makeItem(drive, "outdated.txt", 1000)] });
      }
      if (query === "newest" && drive === driveB) return json(response, { items: [makeItem(drive, "newest.txt", 400)] });
      if (query === "publication") {
        if (drive === driveA) return json(response, { items: [driveA.cache.scanId === "published-A" ? publishedCacheRow : previousCacheRow] });
        if (drive === driveB) return json(response, { items: [healthyCacheRow] });
        if (drive.id === "C") {
          healthyPublicationRead.resolve();
          await releaseHealthyPublication.promise;
        }
        return json(response, { items: [] });
      }
      if (query === "archive") {
        if (drive === driveA || drive === driveB) {
          const count = drive === driveA ? 120 : 6;
          const items = Array.from({ length: count }, (_, index) => makeItem(drive, `archive-${drive.id}-${index}.txt`, 500 + count - index + (drive === driveB ? 200 : 0)));
          return json(response, { items });
        }
        await releaseArchiveTail.promise;
        return json(response, { items: drive.id === "C" ? [makeItem(drive, "archive-under-limit.txt", 1)] : [] });
      }
      const items = query === "report" ? drive === driveA ? [reportA] : drive === driveB ? [reportB, folderB] : [] : [];
      return json(response, { items });
    } finally {
      activeReads--;
    }
  }
  if (url.pathname === "/api/disk-usage/media") {
    response.writeHead(200, { "Content-Type": "image/svg+xml" });
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="teal"/></svg>');
    return;
  }
  if (url.pathname === "/api/disk-usage/open" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { action, path } = JSON.parse(body);
    if (holdPreviewReveal) {
      holdPreviewReveal = false;
      await releasePreviewReveal.promise;
    }
    return json(response, { ok: true, action, path });
  }
  const target = path.resolve(publicRoot, `.${url.pathname === "/disk-usage" ? diskPath : url.pathname}`);
  if (!target.startsWith(`${publicRoot}${path.sep}`) || !statSync(target, { throwIfNoEntry: false })?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(target)];
  response.writeHead(200, { "Content-Type": `${type || "application/octet-stream"}; charset=utf-8` });
  createReadStream(target).pipe(response);
});

async function verifyDiskSearchComposition(browser, href) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const epoch = Date.parse("2026-12-13T00:00:00Z");
  await page.clock.install({ time: epoch });
  await page.clock.pauseAt(epoch + 60_000);
  await page.addInitScript(() => {
    const pending = window.ime = { searches: [] };
    let published = false;
    window.fetch = async (input, options = {}) => {
      const url = new URL(input, location.href);
      const drive = url.searchParams.get("drive"), q = url.searchParams.get("q");
      const cache = id => ({ scanId: id + (published ? "-new" : "-old") });
      if (url.pathname === "/api/modules") return Response.json({ modules: [] });
      if (url.pathname.endsWith("/summary")) {
        published = Boolean(pending.started);
        const drives = ["A", "B"].map(id => ({ id, name: id, root: id + ":/", cache: cache(id) }));
        drives[0].task = { state: published ? "complete" : "scanning", scanId: "A-new" };
        if (published) drives[1].task = { state: "scanning", scanId: "B-next" };
        if (pending.noCache) drives[0].cache = null;
        return Response.json({ drives });
      }
      if (url.pathname.endsWith("/tree")) {
        const path = drive + ":/";
        const response = Response.json({ path, node: { path }, children: [], drive: { id: drive }, cache: cache(drive) });
        if (!pending.started) { pending.started = true; return response; }
        return new Promise(resolve => { pending[drive] = () => resolve(response); });
      }
      if (!url.pathname.endsWith("/search")) throw new Error("Unexpected fixture read");
      const response = Response.json({ items: [{ name: q, path: drive + ":/" + q, isDirectory: false, size: 12 }] });
      pending.searches.push({ q, signal: options.signal });
      if (q !== "old") return response;
      return new Promise(resolve => { pending.releaseSearch = () => resolve(response); });
    };
  });
  try {
    await page.goto(href + "#drive=A&q=old");
    await page.waitForFunction(() => ime.searches.length === 1);
    await page.clock.fastForward(1501);
    await page.waitForFunction(() => ime.searches.length === 2 && ime.A);
    const search = page.locator("#pathSearch");
    const cdp = await page.context().newCDPSession(page);
    const compose = async () => {
      await search.focus();
      await search.evaluate(input => input.select());
      await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
    };
    await compose();
    await page.evaluate(() => { ime.releaseSearch(); ime.A(); });
    await page.waitForFunction(() => !document.querySelector("#treemap").hasAttribute("aria-busy"));
    assert.equal(await search.inputValue(), "zhong");
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("q"), "old", "preedit must not enter history");
    assert.equal(await page.evaluate(() => ime.searches.every(read => read.signal.aborted)), true);
    assert.equal(await page.locator(".entry-name").count(), 0, "retired search must not refill the list");
    await cdp.send("Input.insertText", { text: "中文" });
    await page.clock.fastForward(300);
    await page.waitForFunction(() => document.querySelector(".entry-name")?.textContent === "中文");
    assert.deepEqual(await page.evaluate(() => ime.searches.map(read => read.q)), ["old", "old", "中文"]);
    // A disabled input may never emit compositionend. Returning to a usable
    // cache must restore the committed search and accept ordinary typing.
    await compose();
    await page.evaluate(() => { ime.noCache = true; });
    await page.clock.fastForward(1501);
    await page.waitForFunction(() => document.querySelector("#pathSearch").disabled);
    assert.equal(await search.inputValue(), "中文");
    await page.evaluate(() => { ime.noCache = false; });
    await page.clock.fastForward(1501);
    await page.waitForFunction(() => ime.searches.length === 4 && !document.querySelector("#pathSearch").disabled);
    await search.fill("fresh");
    await page.clock.fastForward(300);
    await page.waitForFunction(() => document.querySelector(".entry-name")?.textContent === "fresh");
    assert.deepEqual(await page.evaluate(() => ime.searches.map(read => read.q)), ["old", "old", "中文", "中文", "fresh"]);
    await compose();
    await page.evaluate(() => { location.hash = "drive=B"; });
    await page.waitForFunction(() => Boolean(ime.B));
    assert.equal(await search.inputValue(), "fresh", "leaving during composition retains the last committed query until navigation settles");
    await page.evaluate(() => ime.B());
    await page.waitForFunction(() => !document.querySelector("#treemap").hasAttribute("aria-busy"));
    assert.equal(await search.inputValue(), "");
    assert.equal(await page.locator('.drive-card[aria-pressed="true"]').getAttribute("data-drive-id"), "B");
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function verifyDiskReadRecovery(browser, href) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const epoch = Date.parse("2026-12-13T00:00:00Z");
  await page.clock.install({ time: epoch });
  await page.clock.pauseAt(epoch + 60_000);
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    const reads = window.diskReads = [], holds = window.diskHolds = [];
    window.fetch = async (input, options = {}) => {
      const url = new URL(input, location.href);
      if (!url.pathname.startsWith("/api/disk-usage/")) return fetchOriginal(input, options);
      const action = url.pathname.split("/").at(-1), drive = url.searchParams.get("drive");
      const method = options.method || "GET";
      const attempt = 1 + reads.filter(row => row.action === action && row.drive === drive).length;
      reads.push({ action, drive, method, attempt });
      if (action === "open" && method === "POST") {
        const { action, path } = JSON.parse(options.body);
        if (attempt === 1) return new Response('{"ok":');
        if (attempt === 2) return Response.json({ ok: true, action: "reveal", path });
        if (attempt === 3) return Response.json({ ok: true, action, path: "A:/other.txt" });
        return Response.json({ ok: true, action, path });
      }
      if (method !== "GET") throw new Error("cache retry must be read-only");
      const stall = body => {
        const pending = Promise.withResolvers();
        holds.push({ signal: options.signal, release: () => pending.resolve(body) });
        return pending.promise; // Simulate a transport ignoring cancellation.
      };
      if (action === "summary") {
        if (attempt === 1) return stall(Response.json({ drives: [] }));
        if (attempt === 2) return Response.json({ drives: [null] });
      }
      if (action === "tree" && drive === "B") {
        if (attempt === 1) {
          const response = Response.json({});
          response.json = () => stall({ children: [], path: "B:/late", node: { path: "B:/late" } });
          return response;
        }
        if (attempt === 2) return Response.json({ drive: { id: "A" }, children: [], path: "A:/", node: { path: "A:/" } });
        if (attempt === 3) return Response.json({ drive: { id: drive }, children: [], path: "B:/other", node: { path: "B:/other" } });
      }
      if (action !== "search") return fetchOriginal(input, options);
      const row = { name: drive + ".txt", path: drive + ":/result.txt", size: 123, isDirectory: false };
      if (["A", "B", "C"].includes(drive)) {
        if (attempt === 1) return stall(Response.json({ items: [{ ...row, name: "late.txt" }] }));
        if (attempt === 2) {
          if (drive === "A") return new Response('{"items":[');
          if (drive === "B") return Response.json({ items: [null] });
          return Response.json({ drive: { id: "D" }, query: "wrong", items: [row] });
        }
      }
      return Response.json({ drive: { id: drive }, query: url.searchParams.get("q"), items: drive === "E" ? [] : [row] });
    };
  });
  try {
    await page.goto(href);
    const status = page.locator("#scanStatus"), retry = status.getByRole("button");
    const selected = () => page.locator('.drive-card[aria-pressed="true"]').getAttribute("data-drive-id");
    const expire = async count => {
      await page.waitForFunction(count => diskHolds.length === count, count);
      await page.clock.fastForward(14_999);
      assert.equal(await page.evaluate(() => diskHolds.at(-1).signal?.aborted), false);
      await page.clock.fastForward(2);
      assert.equal(await page.evaluate(() => diskHolds.every(hold => hold.signal?.aborted)), true,
        "the deadline must retire stalled transports even if they ignore abort");
    };
    await expire(1);
    assert.match(await status.textContent(), /超时/);
    assert.equal(await retry.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.height >= 32;
    }), true, "the read-only retry must fit on a narrow screen");
    await retry.click();
    await page.waitForFunction(() => document.querySelector("#scanStatus").textContent.includes("不完整"));
    assert.equal(await retry.evaluate(button => document.activeElement === button), true);
    await retry.click();
    await page.locator(".drive-card[aria-pressed=true]").waitFor();
    await page.locator('[data-drive-id="B"]').click();
    await expire(2);
    assert.equal(await selected(), "A");
    assert.equal(await page.locator("#pathSearch").isEnabled(), true);
    assert.equal(await page.locator("#treemap").getAttribute("aria-busy"), null);
    await retry.click();
    await page.waitForFunction(() => document.querySelector("#scanStatus").textContent.includes("不完整"));
    assert.equal(await selected(), "A", "a foreign tree must not replace the working folder");
    await retry.click();
    assert.equal(await selected(), "A", "the same drive's other folder must not replace the requested root");
    await retry.click();
    await page.locator('[data-drive-id="B"][aria-pressed=true]').waitFor();
    await page.locator("#searchScope").selectOption("all");
    await page.locator("#pathSearch").fill("slots");
    await page.clock.fastForward(281);
    await expire(5);
    const searchRetry = page.locator("#searchRetry");
    await searchRetry.waitFor();
    assert.match(await page.locator("#searchStatus").textContent(), /2\/5/);
    assert.match(await page.locator("#searchStatus").textContent(), /超时/);
    const names = () => page.locator("#entryList .entry-name").allTextContents();
    assert.deepEqual(await names(), ["D.txt"], "waiting drives must get a slot after the first three time out");
    await searchRetry.click();
    await page.waitForFunction(() => diskReads.filter(read => read.action === "search").length === 8 && !document.querySelector("#searchRetry").hidden);
    assert.deepEqual(await names(), ["D.txt"], "bad JSON, rows and foreign results must stay retryable");
    await searchRetry.click();
    await page.waitForFunction(() => document.querySelector("#searchStatus").textContent.includes("5/5"));
    await page.evaluate(() => diskHolds.forEach(hold => hold.release()));
    await page.clock.runFor(50);
    assert.deepEqual(await names(), ["A.txt", "B.txt", "C.txt", "D.txt"]);
    assert.equal(await selected(), "B");
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("path"), null);
    assert.deepEqual(await page.evaluate(() => diskReads.filter(row => row.action === "search").map(row => row.drive)),
      ["A", "B", "C", "D", "E", "A", "B", "C", "A", "B", "C"]);
    assert.equal(await page.evaluate(() => diskReads.every(row => row.method === "GET")), true);
    const file = page.locator("#entryList .entry-row").filter({ hasText: "D.txt" });
    for (let attempt = 1; attempt <= 4; attempt++) {
      // The first three failures have identical text. Wait for a fresh
      // status update, since advancing the clock cannot finish Response.json().
      await status.evaluate(node => {
        window.receiptReady = false;
        const observer = new MutationObserver(() => {
          observer.disconnect();
          window.receiptReady = true;
        });
        observer.observe(node, { childList: true, characterData: true, subtree: true });
      });
      await file.click();
      await page.waitForFunction(() => window.receiptReady);
      assert.match(await status.textContent(), attempt < 4 ? /未能确认/ : /已请求打开：D\.txt/);
      assert.equal(await status.getByRole("button").count(), 0, "a system action has no read retry");
      assert.equal(await page.evaluate(() => diskReads.filter(row => row.method === "POST").length), attempt,
        "never send another open request on receipt failure");
    }
    assert.deepEqual(errors, []);
    console.log("PASS disk reads: summary and folder retries, body timeout, three blocked slots, partial search and late transport");
  } finally { await page.close(); }
}

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  const executablePath = process.env.FANHAO_CHROME_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium", "/usr/bin/google-chrome"
  ].find(existsSync);
  assert.ok(executablePath, "Chrome or Chromium is required for the disk cache search fixture");
  browser = await chromium.launch({ executablePath });
  await verifyDiskReadRecovery(browser, `http://127.0.0.1:${server.address().port}/disk-usage`);
  await verifyDiskSearchComposition(browser, `http://127.0.0.1:${server.address().port}/disk-usage`);
  const page = await browser.newPage({ viewport: { width: 1150, height: 840 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/disk-usage`);
  const scope = page.locator("#searchScope");
  const search = page.locator("#pathSearch");
  const rows = page.locator(".entry-row");
  const searchCalls = () => requests.filter(({ url }) => url.pathname === "/api/disk-usage/search");
  const statusIncludes = (text) => page.waitForFunction((expected) => document.querySelector("#searchStatus").textContent.includes(expected), text);
  const rowWithName = (name) => rows.filter({ hasText: name });
  const source = (record) => record.url.searchParams.get("drive");

  await page.locator(".drive-card[aria-pressed=true]").waitFor();
  assert.equal(await scope.inputValue(), "drive");
  await search.fill("r");
  await page.getByText("请输入至少两个字符。").waitFor();
  assert.equal(searchCalls().length, 0);
  await search.fill("report");
  await rowWithName(reportA.name).waitFor();
  assert.deepEqual(searchCalls().map(source), ["A"]);

  await scope.selectOption("all");
  await firstWaveStarted.promise;
  await rowWithName(reportA.name).waitFor();
  assert.match(await page.locator("#searchStatus").textContent(), /搜索中/);
  assert.ok(peakReads <= 3);
  releaseFirstWave.resolve();
  await page.locator("#searchRetry").waitFor();
  assert.deepEqual(searchCalls().slice(1).map(source).sort(), ["A", "B", "C", "D", "E"]);
  assert.match(await page.locator("#searchStatus").textContent(), /4\/5.*Fixture B/);
  const beforeRetry = searchCalls().length;
  await page.locator("#searchRetry").click();
  await rowWithName(reportB.name).waitFor();
  assert.deepEqual(searchCalls().slice(beforeRetry).map(source), ["B"]);
  assert.deepEqual(await rows.locator(".entry-name").allTextContents(), [reportB.name, folderB.name, reportA.name]);
  assert.match(await rowWithName(reportB.name).textContent(), /Fixture B/);

  const imageRequest = page.waitForRequest((request) => request.url().includes("/api/disk-usage/media"));
  await rowWithName(reportB.name).click();
  assert.equal(new URL((await imageRequest).url()).searchParams.get("drive"), "B");
  const openRequest = page.waitForRequest((request) => request.url().endsWith("/api/disk-usage/open"));
  await page.locator("#previewReveal").click();
  assert.deepEqual((await openRequest).postDataJSON(), { action: "reveal", driveId: "B", path: reportB.path });
  await page.locator("#previewClose").click();

  const treeRequest = page.waitForRequest((request) => new URL(request.url()).searchParams.get("path") === folderB.path);
  await rowWithName(folderB.name).click({ button: "right" });
  await page.getByRole("menuitem", { name: "进入此文件夹" }).click();
  assert.equal(new URL((await treeRequest).url()).searchParams.get("drive"), "B");
  await page.waitForFunction((expected) => new URLSearchParams(location.hash.slice(1)).get("path") === expected, folderB.path);
  assert.equal(await search.inputValue(), "");
  const folderStatus = await page.locator("#scanStatus").textContent();
  const revealResponse = page.waitForResponse((response) => response.url().endsWith("/api/disk-usage/open"));
  releasePreviewReveal.resolve();
  assert.equal(await (await revealResponse).finished(), null);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator("#scanStatus").textContent(), folderStatus, "the old preview receipt must preserve the new folder's status");
  await page.goBack();
  await rowWithName(reportB.name).waitFor();
  assert.equal(await search.inputValue(), "report");
  assert.equal(await scope.inputValue(), "all");
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("drive"), "A");

  await search.fill("outdated");
  await outdatedStarted.promise;
  await search.fill("newest");
  await rowWithName("newest.txt").waitFor();
  releaseOutdated.resolve();
  await statusIncludes("5/5");
  assert.equal(await rowWithName("outdated.txt").count(), 0);
  await search.fill("archive");
  await statusIncludes("最多显示 120 项");
  await statusIncludes("2/5");
  const firstArchive = rows.first();
  assert.equal(await firstArchive.locator(".entry-name").textContent(), "archive-B-0.txt");
  await firstArchive.scrollIntoViewIfNeeded();
  const bounds = await firstArchive.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.evaluate(() => {
    const list = document.querySelector("#entryList");
    const probe = { rows: [...list.children], focused: document.activeElement, added: 0 };
    probe.observer = new MutationObserver(records => {
      for (const record of records) probe.added += record.addedNodes.length;
    });
    probe.observer.observe(list, { childList: true });
    window.archiveRows = probe;
  });
  releaseArchiveTail.resolve();
  await statusIncludes("5/5");
  assert.equal(await rows.count(), 120);
  assert.deepEqual(await page.evaluate(() => {
    const list = document.querySelector("#entryList");
    const probe = window.archiveRows;
    probe.observer.disconnect();
    return { retained: [...list.children].filter((row, index) => row === probe.rows[index]).length,
      focused: document.activeElement === probe.rows[0] && document.activeElement === probe.focused, added: probe.added };
  }), { retained: 120, focused: true, added: 0 }, "empty or below-cutoff replies leave mounted rows and their native focus intact");
  const archiveOpenRequest = page.waitForRequest((request) => request.url().endsWith("/api/disk-usage/open"));
  await page.mouse.up();
  assert.deepEqual((await archiveOpenRequest).postDataJSON(), { action: "open", driveId: "B", path: "B:/archive-B-0.txt" });
  await page.getByText("已请求打开：archive-B-0.txt", { exact: true }).waitFor();

  await page.getByRole("button", { name: /Fixture F/ }).click();
  await page.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get("drive") === "F");
  assert.equal(await search.isEnabled(), true);
  await scope.selectOption("drive");
  assert.equal(await search.isEnabled(), false);
  await scope.selectOption("all");
  assert.equal(await search.isEnabled(), true);

  await page.getByRole("button", { name: /Fixture A/ }).click();
  await page.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get("drive") === "A");
  const startScan = page.locator("#refreshButton");
  failScanStart = true;
  page.once("dialog", (dialog) => dialog.accept());
  await startScan.click();
  await page.getByText("fixture scan could not start", { exact: true }).waitFor();
  assert.equal(await startScan.isEnabled(), true, "a rejected launch must release the shared scan slot");
  page.once("dialog", (dialog) => dialog.accept());
  await startScan.click();
  await scanStartRequested.promise;
  assert.equal(await startScan.isDisabled(), true, "starting a scan must reserve the refresh control before the receipt arrives");
  assert.match(await page.locator("#scanStatus").textContent(), /正在请求启动磁盘扫描/);
  await page.getByRole("button", { name: /Fixture E/ }).click();
  await page.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get("drive") === "E");
  assert.equal(await startScan.isDisabled(), true, "the pending launch reserves the shared scan slot across drives");
  await startScan.dispatchEvent("click");
  const driveCardA = page.getByRole("button", { name: /Fixture A/ });
  await driveCardA.focus();
  const beforeLostReceipt = requests.length;
  releaseScanStart.resolve();
  const scanningA = driveCardA.and(page.locator(".is-scanning"));
  await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled || document.querySelector(".drive-card.is-scanning"));
  assert.equal(await scanningA.isVisible(), true, "a lost receipt must find the accepted scan in the next summary");
  assert.equal(await scanningA.evaluate((button) => button === document.activeElement), true, "updating scan progress preserves the focused drive button");
  assert.ok(requests.slice(beforeLostReceipt).some(({ url }) => url.pathname === "/api/disk-usage/summary"));
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("drive"), "E", "recovering the task must keep the newer drive selection");
  assert.equal(await startScan.isDisabled(), true, "known active scans also reserve the shared scan slot");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get("drive") === "B");
  await search.fill("publication");
  await healthyPublicationRead.promise;
  await rowWithName(previousCacheRow.name).waitFor();
  await statusIncludes("4/5");
  const healthy = rowWithName(healthyCacheRow.name);
  await healthy.focus();
  const beforePublished = requests.length;
  driveA.cache = { ...driveA.cache, scanId: "published-A" };
  driveA.task = { ...driveA.task, state: "complete" };
  await rowWithName(publishedCacheRow.name).waitFor({ timeout: 4000 });
  assert.equal(await rowWithName(previousCacheRow.name).count(), 0);
  assert.equal(await healthy.evaluate((row) => row === document.activeElement), true, "an unaffected result keeps keyboard focus");
  assert.equal(await search.inputValue(), "publication");
  assert.equal(await scope.inputValue(), "all");
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("drive"), "B");
  releaseHealthyPublication.resolve();
  await statusIncludes("5/5");
  const publicationReads = requests.slice(beforePublished).filter(({ url }) => url.pathname === "/api/disk-usage/search");
  assert.deepEqual(publicationReads.map(source), ["A"], "only the new cache is reread and a pending healthy cache keeps its request");
  assert.ok(!requests.slice(beforePublished).some(({ url }) => url.pathname === "/api/disk-usage/tree"), "the selected folder has not changed");
  await page.getByRole("button", { name: /Fixture E/ }).click();
  await page.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get("drive") === "E");
  assert.equal(await startScan.isEnabled(), true, "completion frees the shared scan slot");
  assert.deepEqual(requests.filter(({ method }) => method !== "GET").map(({ url }) => url.pathname),
    ["/api/disk-usage/open", "/api/disk-usage/open", "/api/disk-usage/refresh", "/api/disk-usage/refresh"]);
  assert.deepEqual(pageErrors, []);
  console.log("Disk cache search browser verification passed.");
} finally {
  releasePreviewReveal.resolve();
  releaseScanStart.resolve();
  releaseFirstWave.resolve();
  releaseOutdated.resolve();
  releaseArchiveTail.resolve();
  releaseHealthyPublication.resolve();
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
