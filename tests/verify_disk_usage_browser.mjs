import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const modulePath = "/modules/fanhao/disk-usage/app.js";
const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
assert(executablePath, "Chrome or Edge required for private disk usage fixture");

const drive = { id: "fixture", name: "Fixture", root: "Z:\\", capacity: { available: true, totalBytes: 10000000, freeBytes: 3000000 }, cache: { scanId: "fixture", completedAt: "2026-11-01" } };
const directory = { path: "Z:\\folder", name: "folder", size: 10000, isDirectory: true, parentPath: drive.root };
const subitems = ["alpha", "beta"].map(name => ({ path: `${directory.path}\\${name}.bin`, name, size: 5000, isDirectory: false }));
const children = [directory, ...Array.from({ length: 599 }, (_, index) => ({ path: `Z:\\item-${index}.bin`, name: `item-${index}.bin`, extension: ".bin", size: 10000, isDirectory: false }))];
const publishedCache = { scanId: "fixture-published", completedAt: "2026-11-02" };
const publishedItem = { path: "Z:\\published.bin", name: "published.bin", size: 10000, isDirectory: false };
const publicationReadFailure = "测试暂时无法读取新缓存";
const publicationReadStarted = Promise.withResolvers();
const releasePublicationRead = Promise.withResolvers();
let scanRequests = 0, publishedReads = 0, published = false;
const faults = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture");
  const json = (value, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
  try {
    if (url.pathname === "/api/modules") return json({ modules: [] });
    if (url.pathname === "/api/disk-usage/summary") return json({ drives: [published
      ? { ...drive, cache: publishedCache, task: { state: "complete", scanId: publishedCache.scanId } }
      : { ...drive, task: scanRequests ? { state: "scanning", scanId: publishedCache.scanId } : null }] });
    if (url.pathname === "/api/disk-usage/refresh" && req.method === "POST") {
      scanRequests++;
      return json({ task: { state: "scanning", scanId: publishedCache.scanId } });
    }
    if (url.pathname === "/api/disk-usage/tree") {
      if (published && ++publishedReads === 1) {
        publicationReadStarted.resolve();
        await releasePublicationRead.promise;
        return json({ error: publicationReadFailure }, 503);
      }
      return json(url.searchParams.get("path") === directory.path
        ? { path: directory.path, node: directory, cache: drive.cache, children: subitems }
        : { path: drive.root, node: { path: drive.root, size: 6000000 }, cache: published ? publishedCache : drive.cache,
            children: published ? [publishedItem] : children });
    }
    if (url.pathname === "/api/disk-usage/search") return json({ items: children.slice(0, 120) });
    if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    assert(!url.pathname.startsWith("/api/"), `unmodelled fixture path ${url.pathname}`);
    const relative = url.pathname === "/disk-usage" ? "/modules/fanhao/disk-usage/index.html" : url.pathname;
    const file = path.resolve(root, `.${relative}`);
    assert(file.startsWith(`${root}${path.sep}`));
    const type = file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : "text/javascript";
    let source = await fs.promises.readFile(file, "utf8");
    if (relative === modulePath) source += `\nwindow.__diskLinkCounts = () => {
      const groups = state.linkedElements instanceof Map ? [state.linkedElements] : Object.values(state.linkedElements);
      const elements = groups.flatMap(group => [...group.values()].flat());
      return { live: elements.filter(node => node.isConnected).length, detached: elements.filter(node => !node.isConnected).length };
    };`;
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" }); res.end(source);
  } catch (error) { faults.push(error.message); if (!res.headersSent) res.writeHead(500); res.end(); }
});

async function verifyScanPublication(browser, mode) {
  const page = await browser.newPage();
  page.on("pageerror", error => faults.push(error.message));
  const epoch = Date.parse("2026-12-13T00:00:00Z");
  await page.clock.install({ time: epoch });
  await page.clock.pauseAt(epoch + 60_000);
  await page.addInitScript(({ drive, item, mode }) => {
    const fetchOriginal = window.fetch.bind(window);
    const scan = window.scan = { summaries: 0, posts: 0, queries: [], complete: false };
    const task = { driveId: drive.id, scanId: "scan-1", state: "scanning" };
    const snapshot = () => ({
      ...drive, cache: scan.complete ? { scanId: task.scanId } : null,
      task: scan.posts || mode !== "stall" ? { ...task, state: scan.complete ? "complete" : "scanning" } : null
    });
    window.confirm = () => true;
    window.fetch = async (input, options = {}) => {
      const url = new URL(input, location.href);
      if (!url.pathname.startsWith("/api/disk-usage/")) return fetchOriginal(input, options);
      const action = url.pathname.split("/").at(-1);
      if (action === "refresh" && options.method === "POST") {
        scan.posts++;
        if (mode === "older-summary") {
          task.scanId = "scan-2";
          scan.complete = false;
          return Response.json({ ok: true, task });
        }
        const response = Response.json({ ok: true, task });
        response.json = () => new Promise(resolve => {
          scan.release = () => resolve({ ok: true, task: { ...task, state: "failed", error: "stale" } });
        });
        return response;
      }
      if (action === "summary") {
        scan.summaries++;
        if (mode === "older-summary" && scan.summaries === 3) {
          const drives = [snapshot()], response = Response.json({});
          response.json = () => new Promise(resolve => { scan.release = () => resolve({ drives }); });
          return response;
        }
        return Response.json({ drives: [snapshot()] });
      }
      if (action === "tree") {
        if (mode === "older-summary" && !scan.posts) return Response.json({ error: "第一次读取失败" }, { status: 503 });
        const { cache } = snapshot();
        return Response.json({ cache, path: drive.root, node: { path: drive.root, size: item.size }, children: [item] });
      }
      if (action === "search") {
        scan.queries.push(url.searchParams.get("q"));
        return Response.json({ items: [item] });
      }
      throw new Error("Unexpected disk call");
    };
  }, { drive, item: publishedItem, mode });
  try {
    await page.goto("http://127.0.0.1:" + server.address().port + "/disk-usage#drive=fixture&q=published");
    await page.waitForFunction(() => typeof window.__diskLinkCounts === "function");
    const status = page.locator("#scanStatus"), refresh = page.locator("#refreshButton");
    assert.match(await page.locator("#entryList").textContent(), /没有可搜索/);
    assert.equal(await page.locator("#pathSearch").isEnabled(), false);
    if (mode === "stall") {
      await refresh.click();
      await page.waitForFunction(() => Boolean(scan.release));
      await page.clock.fastForward(14_999);
      assert.deepEqual(await page.evaluate(() => [scan.posts, scan.summaries]), [1, 1]);
      await page.clock.fastForward(2);
      assert.deepEqual(await page.evaluate(() => [scan.posts, scan.summaries]), [1, 2],
        "reconcile a stalled scan receipt with a summary read, without a second scan");
      await page.waitForFunction(() => document.querySelector("#scanStatus").textContent.includes("后台扫描中"));
    }
    assert.match(await status.textContent(), /后台扫描中/);
    assert.equal(await refresh.isDisabled(), true);
    await page.evaluate(() => { scan.complete = true; });
    await page.clock.fastForward(1501);
    if (mode === "older-summary") {
      await page.waitForFunction(() => document.querySelector("#scanStatus").textContent.includes("第一次读取失败"));
      await page.clock.fastForward(1501);
      await page.waitForFunction(() => Boolean(scan.release));
      await refresh.click();
      await page.waitForFunction(() => document.querySelector("#scanStatus").textContent.includes("后台扫描中"));
      await page.evaluate(() => scan.release());
      await page.clock.runFor(50);
      assert.match(await status.textContent(), /后台扫描中/, "the previous poll cannot retire a new scan");
      assert.equal(await refresh.isDisabled(), true);
      await page.evaluate(() => { scan.complete = true; });
      await page.clock.fastForward(1501);
    }
    await page.waitForFunction(() => document.querySelector("#scanStatus").textContent.includes("缓存刷新完成"));
    assert.match(await status.textContent(), /缓存刷新完成/);
    assert.equal(await refresh.isEnabled(), true);
    assert.equal(await page.locator("#pathSearch").isEnabled(), true);
    const expectedQueries = mode === "older-summary" ? ["published", "published"] : ["published"];
    assert.deepEqual(await page.evaluate(() => scan.queries), expectedQueries, "each publication must resume the requested query once");
    await page.locator("#entryList .entry-name").waitFor();
    assert.deepEqual(await page.locator("#entryList .entry-name").allTextContents(), [publishedItem.name]);
    await page.evaluate(() => scan.release?.());
    await page.clock.fastForward(5000);
    assert.match(await status.textContent(), /缓存刷新完成/);
    assert.deepEqual(await page.evaluate(() => [scan.posts, scan.summaries, scan.queries.length]),
      mode === "older-summary" ? [1, 4, 2] : mode === "stall" ? [1, 3, 1] : [0, 2, 1],
      "late responses cannot restart polling or clear current results");
  } finally { await page.close(); }
}

async function verifyDirectoryPages(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 920 } });
  page.on("pageerror", error => faults.push(error.message));
  const epoch = Date.parse("2026-12-13T00:00:00Z");
  await page.clock.install({ time: epoch });
  await page.clock.pauseAt(epoch + 60_000);
  await page.addInitScript(drive => {
    const originalFetch = window.fetch.bind(window);
    const calls = window.folderReads = [];
    const item = rank => ({
      path: drive.root + "folder-" + rank, parentPath: drive.root,
      name: "folder-" + rank, size: 1, isDirectory: true
    });
    window.fetch = async (input, options = {}) => {
      const url = new URL(input, location.href);
      if (url.pathname === "/api/disk-usage/search") return Response.json({ items: [item(88)] });
      if (url.pathname !== "/api/disk-usage/tree") return originalFetch(input, options);
      const params = url.searchParams, path = params.get("path");
      const offset = Number(params.get("offset")), limit = Number(params.get("limit"));
      const childCount = path === drive.root ? 2003 : 0;
      const children = Array.from({ length: Math.min(limit, childCount - offset) }, (_, index) => item(offset + index + 1));
      const result = {
        cache: window.replacementCache || drive.cache, drive, offset, childCount, path, children,
        hiddenCount: childCount - offset - children.length,
        node: { path, parentPath: path === drive.root ? "" : drive.root, isDirectory: true, size: childCount }
      };
      const pending = Promise.withResolvers();
      const call = { path, limit, offset, scanId: params.get("scanId"), signal: options.signal,
        release: (changes = {}) => pending.resolve(Response.json({ ...result, ...changes })) };
      calls.push(call);
      if (!offset) call.release();
      return pending.promise;
    };
  }, drive);
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/disk-usage`);
    await page.locator("#listViewTab").click();
    const next = page.locator("#entryNext"), previous = page.locator("#entryPrevious");
    const rows = page.locator("#entryList .entry-row"), count = page.locator("#entryCount");
    const checkPage = async (first, last) => {
      assert.equal(await rows.count(), last - first + 1);
      assert.deepEqual(await rows.locator(".entry-name").allTextContents(),
        Array.from({ length: last - first + 1 }, (_, i) => "folder-" + (first + i)));
      assert.match(await rows.first().getAttribute("aria-label"), new RegExp("^第 " + first + " 位"));
      assert.equal(await previous.isDisabled(), first === 1);
      assert.equal(await next.isDisabled(), last === 2003);
      assert.equal(await page.evaluate(() => __diskLinkCounts().detached), 0);
    };
    await rows.first().waitFor();
    assert.match(await count.textContent(), /1[–-]600.*2,003/);
    await checkPage(1, 600);
    for (const width of [320, 390, 768, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      await page.clock.runFor(150);
      const layout = await page.evaluate(() => {
        const controls = ["upButton", "pathSearch", "searchScope", "openCurrentButton", "refreshButton",
          "mapViewTab", "listViewTab", "entryPrevious", "entryNext"];
        const outside = controls.filter(id => {
          const bounds = document.getElementById(id).getBoundingClientRect();
          return bounds.width < 44 || bounds.height < 44 || bounds.left < 0 || bounds.right > innerWidth;
        });
        const next = document.querySelector("#entryNext");
        next.scrollIntoView({ block: "center" });
        const box = next.getBoundingClientRect();
        return {
          width: document.documentElement.scrollWidth,
          outside,
          activeTab: document.querySelector(".disk-sidebar [aria-current=page]").getBoundingClientRect().right <= innerWidth,
          hit: document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === next
        };
      });
      assert.deepEqual(layout, { width, outside: [], activeTab: true, hit: true }, "directory controls must fit and remain usable at " + width);
    }
    await page.setViewportSize({ width: 1280, height: 920 });
    await next.focus();
    await page.keyboard.press("Enter");
    await checkPage(601, 1200);
    assert.equal(await rows.first().evaluate(el => el === document.activeElement), true);
    assert.equal(await page.evaluate(() => folderReads.length), 1, "the second page is already in memory");

    await next.click();
    await page.evaluate(() => document.querySelector("#entryNext").click());
    assert.deepEqual(await page.evaluate(() => folderReads.map(r => [r.offset, r.limit, r.scanId])),
      [[0, 1400, null], [1400, 400, drive.cache.scanId]], "read only the missing suffix once");
    await page.evaluate(() => folderReads.at(-1).release({ children: [] }));
    const error = page.locator("#entryPageStatus");
    await error.waitFor();
    assert.match(await error.textContent(), /不完整/);
    await checkPage(601, 1200);
    await next.click();
    await page.evaluate(() => folderReads.at(-1).release({ cache: { scanId: "wrong" } }));
    await page.waitForFunction(() => !document.querySelector("#entryList").hasAttribute("aria-busy"));
    await checkPage(601, 1200);
    await next.click();
    await page.clock.fastForward(15001);
    assert.equal(await page.evaluate(() => folderReads.at(-1).signal.aborted), true);
    assert.match(await error.textContent(), /超时/);
    await checkPage(601, 1200);
    await next.click();
    await page.evaluate(() => folderReads.at(-1).release());
    await page.waitForFunction(() => document.querySelector(".entry-name").textContent === "folder-1201");
    await checkPage(1201, 1800);
    await next.click();
    await page.evaluate(() => { folderReads.at(-1).release(); folderReads.at(-3).release(); });
    await page.waitForFunction(() => document.querySelector(".entry-name").textContent === "folder-1801");
    await checkPage(1801, 2003);
    await previous.click();
    const query = page.locator("#pathSearch");
    await query.fill("88");
    await page.clock.fastForward(281);
    await page.evaluate(() => folderReads.at(-1).release());
    assert.equal(await page.evaluate(() => folderReads.at(-1).signal.aborted), true);
    assert.deepEqual(await rows.locator(".entry-name").allTextContents(), ["folder-88"]);
    assert.equal(await next.isHidden(), true);
    await query.fill("");
    await checkPage(1801, 2003);
    await previous.click();
    const chosen = rows.nth(87);
    await chosen.focus();
    const originalTop = await page.locator("#entryList").evaluate(list => list.scrollTop);
    assert(originalTop > 0);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector("#entryList .entry-row"));
    assert.equal(await page.evaluate(() => folderReads.at(-2).signal.aborted), true);
    await page.evaluate(() => folderReads.at(-2).release());
    assert.equal(await rows.count(), 0);
    assert.equal(await next.isHidden(), true);
    const resume = async () => {
      await page.waitForFunction(() => folderReads.at(-1).offset === 1800 || Boolean(document.querySelector(".entry-name")));
      assert.equal(await page.evaluate(() => folderReads.at(-1).offset), 1800, "return to the saved page outside the map prefix");
      await page.evaluate(() => folderReads.at(-1).release());
      await page.waitForFunction(() => document.querySelector(".entry-name")?.textContent === "folder-1801");
      await checkPage(1801, 2003);
      assert.equal(await chosen.evaluate(row => row === document.activeElement), true);
      assert.equal(await page.locator("#entryList").evaluate(list => list.scrollTop), originalTop);
    };
    await page.goBack();
    await resume();
    await page.goForward();
    await page.waitForFunction(() => !document.querySelector(".entry-name"));
    await page.goBack();
    await page.waitForFunction(() => folderReads.at(-1).offset === 1800);
    await page.evaluate(() => { window.staleVisit = folderReads.at(-1); });
    await page.goForward();
    await page.waitForFunction(() => staleVisit.signal.aborted && !document.querySelector("#treemap").hasAttribute("aria-busy"));
    await page.evaluate(() => staleVisit.release());
    assert.equal(await rows.count(), 0, "a late page cannot restore a previous history entry");
    await page.locator("#upButton").click();
    await resume();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector(".entry-name"));
    await page.goBack();
    await page.waitForFunction(() => folderReads.at(-1).offset === 1800);
    await page.locator("#listViewTab").focus();
    await page.evaluate(() => folderReads.at(-1).release());
    await page.waitForFunction(() => document.querySelector(".entry-name")?.textContent === "folder-1801");
    assert.equal(await page.evaluate(() => document.activeElement.id), "listViewTab", "a later focus choice wins");
    await chosen.click();
    await page.waitForFunction(() => !document.querySelector(".entry-name"));
    await page.evaluate(() => { window.replacementCache = { scanId: "replacement" }; });
    await page.goBack();
    await page.waitForFunction(() => Boolean(document.querySelector(".entry-name")));
    await checkPage(1, 600);
    assert.equal(await page.evaluate(() => folderReads.at(-1).offset), 0, "do not reuse ranks after a new scan");
    console.log("PASS disk directory paging: 2003 entries, 600 mounted, partial reads, timeout, scan ownership, search and navigation");
  } finally { await page.close(); }
}

async function verifyTreemapRemainder(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.on("pageerror", error => faults.push(error.message));
  const remainder = (path, size, count) => ({
    path, parentPath: path, name: `其他 ${count} 项`, size, aggregate: true,
    aggregateCount: count, fileCount: count + 4, isDirectory: true
  });
  const folder = { ...directory, size: 500000, treemapChildren: [
    { ...subitems[0], size: 250000 }, remainder(directory.path, 250000, 2)
  ] };
  await page.route("**/api/disk-usage/tree?*", route => route.fulfill({ json: {
    path: drive.root, cache: drive.cache, node: { path: drive.root, size: 1000001 },
    children: [folder, { ...children[1], size: 1 }], hiddenCount: 100,
    treemapRemainder: remainder(drive.root, 500000, 100)
  } }));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/disk-usage`);
    await page.locator("#treemap .treemap-group").waitFor();
    const rest = page.locator("#treemap > .is-aggregate");
    assert.equal(await rest.count(), 1, "the root map must include bytes omitted by the server");
    assert.equal(await rest.locator(".treemap-label").textContent(), "其他 101 项", "combine small visible entries with the omitted ones");
    assert.equal(await page.locator(".treemap-group .is-aggregate .treemap-label").textContent(), "其他 2 项");
    const fraction = await rest.evaluate(el => el.offsetWidth * el.offsetHeight / (el.parentNode.clientWidth * el.parentNode.clientHeight));
    assert(Math.abs(fraction - .5) < .04, `expected half of the map, got ${fraction}`);
    for (const item of await page.locator("#treemap .is-aggregate").all()) {
      assert.equal(await item.evaluate(el => el.tabIndex), -1, "a group with no path action cannot be a keyboard stop");
      assert.match(await item.getAttribute("aria-label"), /其他 [0-9]+ 项/);
      assert.doesNotMatch(await item.getAttribute("title"), /个文件/);
    }
    await page.locator("#listViewTab").click();
    assert.deepEqual(await page.locator("#entryList .entry-name").allTextContents(), [directory.name, children[1].name]);
    console.log("PASS disk usage map: root and nested remainders retain their areas and direct entry counts");
  } finally { await page.close(); }
}

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  await verifyTreemapRemainder(browser);
  await verifyDirectoryPages(browser);
  for (const mode of ["older-summary", "link", "stall"]) await verifyScanPublication(browser, mode);
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.on("pageerror", error => faults.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/disk-usage`);
  await page.waitForFunction(() => typeof window.__diskLinkCounts === "function" && document.querySelectorAll("#entryList .entry-row").length === 600);
  const initial = await page.evaluate(() => __diskLinkCounts());
  assert(initial.live >= 1000, "fixture must mount a large map as well as its directory list");

  const stableTabs = await page.evaluate(async () => {
    const map = document.querySelector("#treemap"), first = map.firstElementChild;
    const list = document.querySelector("#listViewTab"), tabs = document.querySelector("#mapViewTab");
    let created = 0;
    const count = records => { for (const record of records) created += record.addedNodes.length; };
    const observer = new MutationObserver(count);
    observer.observe(map, { childList: true });
    for (let i = 0; i < 6; i++) {
      list.click(); tabs.click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    count(observer.takeRecords()); observer.disconnect();
    return { created, retained: first === map.firstElementChild, ...__diskLinkCounts() };
  });

  const focusedLink = await page.evaluate(() => {
    const tile = document.querySelector("#treemap .treemap-node"), row = document.querySelector("#entryList .entry-row");
    tile.focus({ preventScroll: true });
    return document.activeElement === tile && tile.classList.contains("is-linked") && row.classList.contains("is-linked");
  });
  for (const width of [1480, 1520, 1560, 1600]) {
    await page.evaluate(() => { window.__retiredTile = document.querySelector("#treemap .treemap-node"); });
    await page.setViewportSize({ width, height: 960 });
    await page.waitForFunction(() => !__retiredTile.isConnected && document.querySelector("#treemap .treemap-node"));
  }
  const resized = await page.evaluate(() => ({ ...__diskLinkCounts(), staleFocus: Boolean(document.querySelector(".is-linked")) }));

  for (const value of ["item-a", "item-b", "item-c"]) {
    await page.locator("#pathSearch").fill(value);
    await page.waitForFunction(() => document.querySelectorAll("#entryList .entry-row").length === 120);
    await page.locator("#pathSearch").fill("");
    await page.waitForFunction(() => document.querySelectorAll("#entryList .entry-row").length === 600);
  }
  const searched = await page.evaluate(() => __diskLinkCounts());
  await page.locator("#mapViewTab").click();
  const hover = await page.evaluate(() => {
    const map = document.querySelector("#treemap .treemap-node");
    const entry = [...document.querySelectorAll(".entry-row")].find(row => row.title === map.title.split("\n")[0]);
    const connection = Object.getOwnPropertyDescriptor(Node.prototype, "isConnected");
    let visited = 0;
    Object.defineProperty(Node.prototype, "isConnected", { ...connection, get() { visited++; return connection.get.call(this); } });
    try { map.dispatchEvent(new PointerEvent("pointerenter")); }
    finally { Object.defineProperty(Node.prototype, "isConnected", connection); }
    const linked = map.classList.contains("is-linked") && entry.classList.contains("is-linked");
    map.dispatchEvent(new PointerEvent("pointerleave"));
    const cleared = !map.classList.contains("is-linked") && !entry.classList.contains("is-linked");
    __retiredTile.dispatchEvent(new PointerEvent("pointerenter"));
    return { visited, linked, cleared, staleHighlight: entry.classList.contains("is-linked") };
  });

  await page.locator("#listViewTab").click();
  await page.locator("#entryList .entry-row").first().click();
  await page.waitForFunction(() => document.querySelectorAll("#entryList .entry-row").length === 2 && !document.querySelector("#treemap .treemap-node"));
  await page.locator("#mapViewTab").click();
  await page.waitForFunction(() => document.querySelectorAll("#treemap .treemap-node").length === 2);
  const directoryLinks = await page.evaluate(() => __diskLinkCounts());
  await page.locator("#upButton").click();
  await page.waitForFunction(() => document.querySelectorAll("#entryList .entry-row").length === 600 && document.querySelectorAll("#treemap .treemap-node").length === 600);
  const restoredLinks = await page.evaluate(() => __diskLinkCounts());

  console.log(`MEASURE disk usage Web: ${JSON.stringify({ initial, stableTabs, resized, searched, hover, directoryLinks, restoredLinks })}`);
  assert.deepEqual([stableTabs.created, stableTabs.retained], [0, true], "unchanged tab returns must retain the mounted treemap");
  assert.deepEqual([stableTabs.detached, resized.detached, searched.detached], [0, 0, 0], "linked paths must retain only mounted nodes");
  assert(hover.visited <= 3, "hover must not visit retired representations of a path");
  assert.deepEqual([hover.linked, hover.cleared, hover.staleHighlight], [true, true, false], "only a mounted path owner may highlight current counterparts");
  assert(focusedLink && !resized.staleFocus, "keyboard focus must link current representations and release them on redraw");
  assert.deepEqual(directoryLinks, { live: 4, detached: 0 }, "a folder change with the map hidden must retire the old representations");
  assert.deepEqual(restoredLinks, initial, "returning to the root must register only the current folder");

  await page.locator("#listViewTab").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#refreshButton").click();
  await page.getByText("后台扫描中：", { exact: false }).waitFor();
  published = true;
  await publicationReadStarted.promise;
  await page.getByText("新缓存已保存，正在读取。", { exact: true }).waitFor();
  assert.equal(await page.getByText("缓存刷新完成。", { exact: false }).count(), 0);
  releasePublicationRead.resolve();
  await page.getByText(publicationReadFailure, { exact: true }).waitFor();
  await page.locator("#entryList").getByText("item-0.bin", { exact: true }).waitFor();
  await page.locator("#entryList").getByText(publishedItem.name, { exact: true }).waitFor({ timeout: 4000 });
  assert.deepEqual([scanRequests, publishedReads], [1, 2], "a failed read of a published cache retries without rescanning the disk");
  await page.getByText("缓存刷新完成。", { exact: false }).waitFor();
  assert.equal(await page.locator("#entryList").getByText("item-0.bin", { exact: true }).count(), 0);

  assert.deepEqual(faults, []);
  console.log("Disk usage Web fixture passed (actual shell, private Chromium and synthetic tree/search)");
} finally {
  releasePublicationRead.resolve();
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
