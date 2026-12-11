import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { lookupWorkCodes } from "../src/modules/fanhao/server/catalog/code-batch-lookup.js";
import { readJsonBody } from "../src/platform/server/request-io.js";

// Actual Web shell and index; only synthetic catalog data on private HTTP.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), publicRoot = path.join(root, "public");
const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
assert(executablePath, "private Chromium required");

export async function runPrefixSearch({ casePattern = "", sourceOverrides = {} } = {}) {
  const prefixes = Array.from({ length: 1200 }, (_, index) => ({ prefix: `PFX-${String(index).padStart(4, "0")}`, localCount: 1200 - index, maker: { name: `Synthetic maker ${index}` }, makers: [] }));
  prefixes[5].localCount = 9999;
  prefixes[1198].maker = { name: "主要厂商" }; prefixes[1198].makers = [{ name: "主要厂商" }, { name: "星河工作室" }];
  const faults = [], held = new Set(); let runtime, checks = 0;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://fixture");
      if (runtime?.libraryAdmin !== undefined && url.pathname.startsWith("/api/")) {
        res.setHeader("X-FanHao-Account-Owner", runtime.owner || "guest");
        res.setHeader("X-FanHao-Library-Admin", runtime.libraryAdmin ? "1" : "0");
      }
      const refresh = /^\/api\/code-prefixes\/([^/]+)\/refresh-remote$/.exec(url.pathname);
      if (refresh) {
        assert.ok(runtime.refresh, "only the remote metadata refresh fixtures can use this endpoint");
        const prefix = decodeURIComponent(refresh[1]);
        if (req.method === "POST") {
          runtime.refresh.posts.push({ prefix, body: await readJsonBody(req) });
          if (runtime.refresh.unavailable) return json(res, { error: "请求失败：405" }, 405);
          return json(res, { job: runtime.refresh.job }, 202);
        }
        assert.equal(req.method, "GET");
        runtime.refresh.polls.push({ prefix, query: url.search });
        if (runtime.refresh.pendingPoll) {
          runtime.refresh.pendingPoll.arrived();
          await runtime.refresh.pendingPoll.wait;
        }
        return json(res, { job: runtime.refresh.posts.length ? runtime.refresh.job : null });
      }
      if (url.pathname === "/api/code-prefixes/lookup") {
        assert.equal(req.method, "POST", "pasted filenames must be sent in a body");
        const { input } = await readJsonBody(req);
        runtime.lookups.push(input);
        if (runtime.lookupFailed) return json(res, { error: "fixture read failure" }, 503);
        const local = new Map([["fix001", { title: "Local fixture", infoSummary: { code: "FIX-001" } }]]);
        const result = lookupWorkCodes(input, {
          localByCodeKey: () => local,
          localByExactCode: () => local,
          searchMissing: (code) => code === "FIX-002" ? [{ title: "Indexed fixture", infoSummary: { code } }] : []
        });
        return json(res, result);
      }
      assert.equal(req.method, "GET", "index search must not write");
      if (url.pathname === "/api/library") return json(res, { people: [], works: [], totals: {}, user: {}, access: { mode: "local" } });
      if (runtime.queries && url.pathname === "/api/search") {
        const q = url.searchParams.get("q");
        runtime.queries.push([runtime.owner, q]);
        return json(res, { q, works: [{ id: "result", title: "Sample", videoCount: 1 }], total: 1, people: [] });
      }
      if (url.pathname === "/api/code-prefixes") {
        runtime.reads++;
        if (runtime.pending) { runtime.pending.arrived(); await runtime.pending.wait; }
        return json(res, { prefixes, localWorkCount: 720600, mappedCount: prefixes.length });
      }
      if (url.pathname === "/api/works/fixture-prefix-work") {
        return json(res, { work: { id: "fixture-prefix-work", title: "Synthetic work", infoSummary: { code: runtime.code }, videos: [] } });
      }
      if (url.pathname.startsWith("/api/code-prefixes/")) {
        const prefix = decodeURIComponent(url.pathname.split("/").at(-1));
        runtime.details.push(prefix);
        runtime.detailQueries?.push({ prefix, params: Object.fromEntries(url.searchParams) });
        if (runtime.remoteIndexFixture) {
          const local = { id: "22", title: "Local MIDV", videoCount: 1 };
          const missing = [{ id: "23", title: "Existing unavailable MIDV", missingLocal: true }];
          if (runtime.refresh.job.state === "succeeded") missing.push({
            id: "remote-prefix:midv003", title: "New remote MIDV", missingLocal: true, remotePrefixOnly: true,
            javdbUrl: "https://javdb.com/v/fixtureMIDV003", infoSummary: { code: "MIDV-003" }
          });
          const filter = url.searchParams.get("filter");
          const works = filter === "missingLocal" ? missing : filter === "localOnly" ? [local] : [local, ...missing];
          return json(res, { codePrefix: { prefix, localCount: 1, missingCount: missing.length }, works, total: works.length,
            facets: { all: 1 + missing.length, localOnly: 1, missingLocal: missing.length } });
        }
        return json(res, { codePrefix: { prefix, localCount: 1, missingCount: 2 },
          works: [{ id: "selected-work", title: "Selected synthetic work", videoCount: 1, coverId: "fixture-prefix-cover" }],
          total: 1, facets: { all: 1, localOnly: 1 },
          traitFacets: { total: 1, editions: [{ key: "quality4k", count: 1 }] } });
      }
      if (url.pathname.startsWith("/api/")) return json(res, {});
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      if (url.pathname === "/media/image/fixture-prefix-cover") {
        return send(res, '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="4"/>', "image/svg+xml");
      }
      if (sourceOverrides[url.pathname] !== undefined) return send(res, sourceOverrides[url.pathname], "text/javascript");
      const filename = path.resolve(publicRoot, `.${decodeURIComponent(url.pathname)}`);
      assert(filename.startsWith(`${publicRoot}${path.sep}`));
      const target = fs.statSync(filename, { throwIfNoEntry: false })?.isFile() ? filename : path.join(publicRoot, "index.html");
      return send(res, await fs.promises.readFile(target), target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "text/html");
    } catch (error) { faults.push(error.message); if (!res.destroyed) json(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`, browser = await chromium.launch({ executablePath, headless: true });
  try {
    await run("work browse recovery belongs to the confirmed account across tabs and deep links", async () => {
      runtime = { libraryAdmin: false, owner: "account:A", queries: [] };
      const context = await browser.newContext();
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const open = async suffix => {
        await page.goto(base + "/fanhao" + suffix);
        await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"));
        return new URL(page.url()).searchParams.get("q");
      };
      try {
        assert.equal(await open("?q=alpha"), "alpha");
        assert.equal(await open(""), "alpha");
        assert.deepEqual(runtime.queries, [["account:A", "alpha"], ["account:A", "alpha"]]);
        // Session expiry need not publish an accountRevision in localStorage.
        runtime.owner = "guest";
        assert.equal(await open(""), null);
        runtime.owner = "account:B";
        assert.equal(await open(""), null);
        assert.equal(await open("?q=bravo"), "bravo");
        assert.equal(await open(""), "bravo");
        const other = await context.newPage();
        await other.goto(base + "/fanhao");
        runtime.owner = "account:A";
        const reload = page.waitForEvent("domcontentloaded");
        await other.evaluate(async () => {
          const session = await import("/platform/accounts/session-context.js");
          session.publishWebAccountChange("account:A");
        });
        await reload;
        await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"));
        assert.equal(new URL(page.url()).searchParams.get("q"), "alpha");
        assert(!runtime.queries.some(([owner, q]) => owner !== (q === "alpha" ? "account:A" : "account:B")));
        assert.equal(await open("?q=explicit"), "explicit");
        runtime.libraryAdmin = undefined;
        assert.equal(await open(""), null, "without a confirmed identity no stored search may be replayed");
      } finally { await context.close(); }
    });
    await run("work metadata links to a prefix without a standalone sidebar entry", async () => {
      runtime = { reads: 0, details: [], code: "[A].300mium-123" };
      const page = await browser.newPage();
      page.on("pageerror", error => faults.push(error.message));
      try {
        const playerUrl = `${base}/player.html?workId=fixture-prefix-work`;
        await page.goto(playerUrl);
        const prefixLink = page.getByRole("link", { name: "浏览 300MIUM 前缀作品" });
        assert.equal(await prefixLink.textContent(), "300mium");
        assert.equal(await prefixLink.locator("..").textContent(), runtime.code);
        await prefixLink.press("Enter");
        await page.waitForURL(`${base}/fanhao/codes?prefix=300MIUM`);
        await page.locator('.work-card[data-work-id="selected-work"]').waitFor();
        assert.deepEqual(runtime.details, ["300MIUM"]);
        assert.equal(await page.locator('#fanhaoNavigation a[href="/fanhao/codes"]').count(), 0);
        await page.getByRole("button", { name: "返回番号索引" }).click();
        await page.getByRole("button", { name: "批量核对番号" }).waitFor();
        await page.waitForURL(`${base}/fanhao/codes`);

        runtime.code = "FC2_PPV–123456";
        await page.goto(playerUrl);
        const fc2Link = page.getByRole("link", { name: "浏览 FC2-PPV 前缀作品" });
        assert.equal(await fc2Link.textContent(), "FC2_PPV");
        assert.equal(await fc2Link.getAttribute("href"), "/fanhao/codes?prefix=FC2-PPV");

        runtime.code = "无前缀 123";
        await page.goto(playerUrl);
        await page.locator("#playerMeta").getByText(runtime.code, { exact: true }).waitFor();
        assert.equal(await page.locator("#playerMeta .player-code-prefix-link").count(), 0);
      } finally { await page.close(); }
    });
    await run("prefix remote metadata refresh keeps the full-series profile, filters and sorting", async () => {
      runtime = refreshRuntime();
      const page = await browser.newPage({ viewport: { width: 390, height: 840 } });
      page.on("pageerror", error => faults.push(error.message));
      try {
        await page.goto(`${base}/fanhao/codes?prefix=SONE&family=1`);
        const profile = page.locator("#personProfile");
        const link = profile.getByRole("link", { name: "资料页", exact: true });
        const refreshButton = profile.getByRole("button", { name: "更新远端资料", exact: true });
        await refreshButton.waitFor();
        assert.equal(await link.getAttribute("href"), "https://javdb.com/video_codes/SONE");
        assert.equal(await link.getAttribute("target"), "_blank");
        await profile.locator('img[src="/media/image/fixture-prefix-cover"]').waitFor();
        assert.equal(runtime.refresh.posts.length, 0, "opening the full series must not start a remote update");
        assert.equal(await profile.getByRole("checkbox", { name: "显示抓取浏览器" }).isChecked(), false);

        const advanced = page.getByRole("button", { name: "高级搜索", exact: true });
        const pane = page.locator("#codePrefixAdvancedFilters");
        assert.equal(await advanced.getAttribute("aria-expanded"), "false");
        assert.equal(await page.locator(".toolbar #workCardSize").count(), 0);
        assert.equal(await pane.locator(".browse-traits").isVisible(), false);
        await advanced.click();
        await pane.getByRole("button", { name: "4K，1 部", exact: true }).waitFor();
        await pane.locator("#workCardSize").selectOption("compact");
        assert.equal(await page.locator("#workGrid").getAttribute("data-work-card-size"), "compact");
        await advanced.click();

        const localFilter = page.getByRole("button", { name: "本地记录", exact: true });
        const filtered = page.waitForResponse(response => prefixDetailResponse(response, "SONE", "localOnly", "popularityDesc"));
        await localFilter.click();
        await filtered;
        const dateSort = page.locator(".person-work-sort");
        const dateDescending = page.waitForResponse(response => prefixDetailResponse(response, "SONE", "localOnly", "releaseDesc"));
        await dateSort.getByRole("button", { name: "发行日期", exact: true }).click();
        await dateDescending;
        const reSorted = page.waitForResponse(response => prefixDetailResponse(response, "SONE", "localOnly", "releaseAsc"));
        await dateSort.getByRole("button", { name: "发行日期，降序", exact: true }).click();
        await reSorted;
        await refreshButton.waitFor();
        await page.waitForFunction(() => {
          const saved = JSON.parse(localStorage.getItem("fanhao.lastWorkBrowse:guest") || "null");
          return saved?.sort === "releaseAsc" && saved.filterMode === "localOnly";
        });
        const expectedQuery = runtime.detailQueries.at(-1);
        const firstPoll = page.waitForResponse(response => new URL(response.url()).pathname === "/api/code-prefixes/SONE/refresh-remote"
          && response.request().method() === "GET");
        await refreshButton.click();
        await firstPoll;
        assert.deepEqual(runtime.refresh.posts, [{ prefix: "SONE", body: {} }]);
        assert.deepEqual(runtime.refresh.polls[0], { prefix: "SONE", query: "" });
        assert.equal(await profile.locator("[data-prefix-remote-refresh]").isDisabled(), true);
        assert.match(await profile.locator("[data-prefix-refresh-status]").textContent(), /JavDB.*1 \/ 2 页/);

        const reloaded = page.waitForResponse(response => prefixDetailResponse(response, "SONE", "localOnly", "releaseAsc"));
        const message = "已保存 30 条远端资料，包含 28 张封面。";
        runtime.refresh.job = { ...runtime.refresh.job, state: "succeeded", message, progress: { phase: "save", current: 2, total: 2 } };
        await reloaded;
        assert.deepEqual(runtime.detailQueries.at(-1), expectedQuery, "refresh must retain all current prefix/filter/sort params");
        assert.equal(await page.locator("#sortSelect").inputValue(), "releaseAsc");
        assert.equal(new URL(page.url()).searchParams.get("family"), "1");
        assert.equal(runtime.refresh.posts.length, 1);
        await profile.getByText(message, { exact: true }).waitFor();
        assert.ok(await profile.evaluate(node => node.getBoundingClientRect().right <= innerWidth));

        runtime.refresh.unavailable = true;
        await refreshButton.click();
        await profile.getByText("主服务加载新版本后即可更新远端资料。", { exact: true }).waitFor();
        assert.equal(await refreshButton.isEnabled(), true);

        const resumed = page.waitForResponse(response => prefixDetailResponse(response, "SONE", "localOnly", "releaseAsc"));
        await page.goto(`${base}/fanhao`);
        await resumed;
        await page.waitForURL(`${base}/fanhao/codes?prefix=SONE&family=1`);
        assert.equal(await page.locator("#sortSelect").inputValue(), "releaseAsc");
      } finally { await page.close(); }
    });
    await run("prefix remote metadata refresh completion does not replace the index after navigating back", async () => {
      runtime = refreshRuntime();
      let arrived, release;
      const pending = { requested: new Promise(resolve => { arrived = resolve; }), wait: new Promise(resolve => { release = resolve; }),
        arrived: () => arrived(), release: () => { held.delete(pending); release(); } };
      held.add(pending);
      runtime.refresh.pendingPoll = pending;
      const page = await browser.newPage();
      page.on("pageerror", error => faults.push(error.message));
      try {
        await page.goto(`${base}/fanhao/codes?prefix=SONE`);
        const isStatusRequest = (request) => request.method() === "GET"
          && new URL(request.url()).pathname === "/api/code-prefixes/SONE/refresh-remote";
        const pollRequested = page.waitForRequest(isStatusRequest, { timeout: 5000 });
        const pollSettled = Promise.race([
          page.waitForResponse(response => isStatusRequest(response.request())),
          page.waitForEvent("requestfailed", { predicate: isStatusRequest })
        ]);
        const profile = page.locator("#personProfile");
        await profile.getByRole("checkbox", { name: "显示抓取浏览器" }).check();
        await profile.getByRole("button", { name: "更新远端资料", exact: true }).click();
        await pollRequested;
        await pending.requested;
        assert.deepEqual(runtime.refresh.posts, [{ prefix: "SONE", body: { showBrowser: true } }]);
        await page.getByRole("button", { name: "返回番号索引", exact: true }).click();
        await page.waitForURL(`${base}/fanhao/codes`);
        await page.locator(".code-prefix-row").first().waitFor();
        const detailReads = runtime.detailQueries.length;
        runtime.refresh.job = { ...runtime.refresh.job, state: "partial", message: "已保存 15 条远端资料。" };
        pending.release();
        await pollSettled;
        await frames(page);
        assert.equal(runtime.detailQueries.length, detailReads);
        assert.equal(new URL(page.url()).searchParams.has("prefix"), false);
        assert.equal(await page.locator("#personProfile").isVisible(), false);
      } finally { pending.release(); await page.close(); }
    });
    await run("prefix remote metadata expands the missing filter without changing local works", async () => {
      runtime = { ...refreshRuntime(), remoteIndexFixture: true };
      const page = await browser.newPage();
      page.on("pageerror", error => faults.push(error.message));
      try {
        await page.goto(`${base}/fanhao/codes?prefix=MIDV`);
        const profile = page.locator("#personProfile");
        const summary = profile.getByText(/本地作品 1 部 · 未下载/);
        await summary.filter({ hasText: "未下载 1 部" }).waitFor();
        const filter = page.getByRole("button", { name: "未下载", exact: true });
        await filter.click();
        await page.locator('.work-card[data-work-id="22"]').waitFor({ state: "detached" });
        await page.locator('.work-card[data-work-id="23"]').waitFor();

        runtime.refresh.job = { ...runtime.refresh.job, state: "succeeded", message: "已保存远端资料。" };
        await profile.getByRole("button", { name: "更新远端资料", exact: true }).click();
        const remoteCard = page.locator('.work-card[data-work-id="remote-prefix:midv003"]');
        await remoteCard.waitFor();
        await summary.filter({ hasText: "未下载 2 部" }).waitFor();
        assert.equal(await filter.getAttribute("aria-pressed"), "true");
        assert.equal(await page.locator(".work-card").count(), 2);
        assert.equal(await remoteCard.getByRole("button", { name: "标为合集", exact: true }).count(), 0);
        assert.equal(await remoteCard.locator("[data-playback-work-id]").count(), 0);

        await page.evaluate(() => {
          window.open = (...args) => { window.__openedPrefixRemote = args; return null; };
        });
        await remoteCard.getByRole("button", { name: "打开 JavDB：New remote MIDV", exact: true }).click();
        assert.deepEqual(await page.evaluate(() => window.__openedPrefixRemote),
          ["https://javdb.com/v/fixtureMIDV003", "_blank", "noreferrer"]);
        assert.equal(new URL(page.url()).pathname, "/fanhao/codes");
      } finally { await page.close(); }
    });
    await run("batch code lookup classifies a pasted list without leaving the index", async () => {
      const page = await open();
      try {
        const launcher = page.getByRole("button", { name: "批量核对番号" });
        await page.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("fixture"); } } });
        });
        await launcher.click();
        const dialog = page.getByRole("dialog", { name: "批量核对番号" });
        const textarea = dialog.getByLabel(/番号或文件名/);
        const submit = dialog.getByRole("button", { name: "核对清单" });
        assert.equal(await textarea.evaluate((node) => document.activeElement === node), true);
        const input = "X:\\Fixture\\FIX_001.mp4\nFIX-002\nFIX-003\nfix-001\n没有番号";
        await textarea.fill(input);
        runtime.lookupFailed = true;
        await submit.click();
        await dialog.getByText("fixture read failure").waitFor();
        runtime.lookupFailed = false;
        await submit.click();
        await dialog.getByText(/已入库 1.*索引有资料，未入库 1.*索引无匹配 1.*无法识别 1.*合并重复 1/).waitFor();
        assert.deepEqual(runtime.lookups, [input, input]);
        assert.equal(new URL(page.url()).pathname, "/fanhao/codes");
        assert.equal(await dialog.getByRole("link", { name: "FIX-002" }).getAttribute("href"), "/fanhao?q=FIX-002");
        await dialog.getByLabel("结果筛选").selectOption("invalid");
        await dialog.getByText("第 5 行").waitFor();
        assert.equal(await dialog.getByRole("listitem").count(), 1);
        await dialog.getByRole("button", { name: "复制待核对番号" }).click();
        const pending = dialog.getByLabel("待核对番号", { exact: true });
        await pending.waitFor();
        assert.equal(await pending.inputValue(), "FIX-002\nFIX-003");
        assert.equal(await pending.evaluate((node) => node.selectionEnd - node.selectionStart), 15);
        const bounds = await dialog.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320, "batch lookup must fit the narrow fixture viewport");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert.equal(await launcher.evaluate((node) => document.activeElement === node), true);
      } finally { await page.close(); }
    });
    await run("prefix search retains an unchanged broad result across input", async () => {
      const page = await open();
      try {
        const input = page.getByRole("searchbox", { name: "搜索番号前缀或厂商" });
        await input.focus();
        const measured = await input.evaluate(search => {
          const grid = document.querySelector("#workGrid"), rows = [...grid.querySelectorAll(".code-prefix-row")];
          const loader = __prefixObservers.at(-1);
          const observer = new MutationObserver(() => {});
          observer.observe(grid, { childList: true, subtree: true });
          const lowercase = String.prototype.toLocaleLowerCase, sort = Array.prototype.sort;
          let lowerCalls = 0, sortedItems = 0;
          String.prototype.toLocaleLowerCase = function (...args) { lowerCalls++; return lowercase.apply(this, args); };
          Array.prototype.sort = function (...args) { if (this[0]?.prefix) sortedItems += this.length; return sort.apply(this, args); };
          try {
            const times = [];
            for (const value of ["p", "pf", "pfx", "pfx-"]) {
              search.value = value;
              const started = performance.now();
              search.dispatchEvent(new InputEvent("input", { bubbles: true }));
              times.push(Number((performance.now() - started).toFixed(2)));
            }
            const addedRows = observer.takeRecords().flatMap(record => [...record.addedNodes])
              .reduce((count, node) => count + (node.querySelectorAll?.(".code-prefix-row")?.length || 0), 0);
            return { lowerCalls, sortedItems, addedRows, times, retained: rows.every(row => row.isConnected),
              focused: search === document.activeElement, loaderRetained: loader === __prefixObservers.at(-1) && loader.connected };
          } finally {
            String.prototype.toLocaleLowerCase = lowercase; Array.prototype.sort = sort; observer.disconnect();
          }
        });
        console.log(`MEASURE prefix search broad input: ${JSON.stringify(measured)}`);
        assert.deepEqual([measured.sortedItems, measured.addedRows], [0, 0], "unchanged broad input must not re-sort or replace the prefix rows");
        assert(measured.retained && measured.focused && measured.loaderRetained);
        assert(measured.lowerCalls <= 1204, "refinements must reuse normalized prefix text");
        assert.equal(await page.locator(".code-prefix-row").count(), 64);
        await page.locator(".code-prefix-index-load-more button").click();
        assert.equal(await page.locator(".code-prefix-row").count(), 128);
        await input.fill("PFX");
        assert.equal(await page.locator(".code-prefix-row").count(), 64, "an equivalent query still resets an expanded viewport to its first page");
        assert.equal(runtime.reads, 1);
      } finally { await page.close(); }
    });
    await run("prefix search finds unloaded prefixes and alternate makers locally", async () => {
      const page = await open();
      try {
        assert.equal(await page.locator(".code-prefix-row").count(), 64);
        assert.equal(await page.getByRole("button", { name: "PFX-1199", exact: true }).count(), 0);
        const input = page.getByRole("searchbox", { name: "搜索番号前缀或厂商" });
        await input.fill("  pFx-1199  ");
        await page.getByRole("button", { name: "PFX-1199", exact: true }).waitFor();
        assert.equal(await page.locator(".code-prefix-row").count(), 1, "search must include prefixes beyond the initially rendered page");
        assert.match(await page.locator(".code-prefix-index-summary").textContent(), /1 \/ 1,200/);
        await input.fill("星河");
        assert.equal(await page.getByRole("button", { name: "PFX-1198", exact: true }).count(), 1, "search must include alternate maker records");
        assert.equal(await page.locator(".code-prefix-row").count(), 1, "alternate maker records must be searchable");
        assert.equal(runtime.reads, 1, "local index searches must reuse the complete catalog read");
        await page.getByRole("button", { name: "PFX-1198", exact: true }).click(); await page.locator('[data-work-id="selected-work"]').waitFor();
        assert.deepEqual(runtime.details, ["PFX-1198"]); assert.equal(new URL(page.url()).searchParams.get("prefix"), "PFX-1198");
        await page.goBack(); await page.getByRole("button", { name: "PFX-1198", exact: true }).waitFor();
        assert.equal(await input.inputValue(), "星河", "Back from a prefix must retain its index query");
        assert.equal(await page.locator(".code-prefix-row").count(), 1);
        assert.equal(runtime.reads, 1, "returning to the filtered index must reuse its complete catalog");
      } finally { await page.close(); }
    });
    await run("prefix search retains controls, sorts matches and appends only matches", async () => {
      const page = await open();
      try {
        const input = page.getByRole("searchbox", { name: "搜索番号前缀或厂商" });
        await input.fill("pfx-00"); await page.getByRole("button", { name: "PFX-0000", exact: true }).waitFor();
        assert.equal(await page.locator(".code-prefix-link").first().textContent(), "PFX-0005", "filtered results must initially keep count order");
        await page.evaluate(() => { window.__prefixInput = document.querySelector(".code-prefix-index-search input"); window.__prefixSort = document.querySelector("#codePrefixSortSelect"); });
        await page.locator("#codePrefixSortSelect").selectOption("name");
        assert.equal(await page.locator(".code-prefix-link").first().textContent(), "PFX-0000", "name sorting must reorder the current matches");
        await page.locator(".code-prefix-index-load-more button").click();
        assert.equal(await page.locator(".code-prefix-row").count(), 100, "append must use the filtered index rather than the full catalog");
        assert.equal(await page.locator(".code-prefix-link").last().textContent(), "PFX-0099");
        assert.equal(await page.evaluate(() => __prefixInput.isConnected && __prefixSort.isConnected), true, "search and sort controls must remain connected while filtering");
        await input.fill("no such catalog"); assert.match(await page.locator("#workGrid").textContent(), /没有匹配/);
        await page.getByRole("button", { name: "清空索引搜索", exact: true }).click();
        assert.equal(await input.inputValue(), ""); assert.equal(await input.evaluate(node => document.activeElement === node), true);
        assert.equal(await page.locator(".code-prefix-row").count(), 64); assert.equal(runtime.reads, 1);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "320px index controls must fit the viewport");
        await page.screenshot({ path: path.join(process.env.TEMP, "fanhao-prefix-search-320.png"), fullPage: false });
      } finally { await page.close(); }
    });
    await run("prefix search preserves a draft and native focus while the catalog arrives", async () => {
      let arrived, release;
      const pending = { requested: new Promise(resolve => { arrived = resolve; }), wait: new Promise(resolve => { release = resolve; }), arrived: () => arrived(), release: () => { held.delete(pending); release(); } };
      held.add(pending);
      const page = await open({ pending, waitForRows: false });
      try {
        await pending.requested;
        const input = page.getByRole("searchbox", { name: "搜索番号前缀或厂商" });
        assert.equal(await input.count(), 1, "pending interactive index must expose its controls");
        await input.fill("pfx-1199"); await input.evaluate(node => { window.__prefixDraft = node; node.setSelectionRange(2, 5); });
        pending.release(); await page.getByRole("button", { name: "PFX-1199", exact: true }).waitFor();
        assert.deepEqual(await input.evaluate(node => [node === __prefixDraft, document.activeElement === node, node.selectionStart, node.selectionEnd, node.value]), [true, true, 2, 5, "pfx-1199"], "the first catalog read must preserve the user's newer query, selection and native focus");
        assert.equal(await page.locator(".code-prefix-row").count(), 1);
        const oldRow = await page.locator(".code-prefix-row").elementHandle(), oldInput = await input.elementHandle();
        await page.getByRole("button", { name: "清空索引搜索", exact: true }).click();
        await oldRow.evaluate(node => node.click()); await frames(page);
        assert.deepEqual(runtime.details, [], "detached filtered rows must not navigate");
        await page.locator("#fanhaoNavigationButton").click(); await page.locator('[data-view="people"][data-people-scope="main"]').click();
        await page.waitForURL(url => url.pathname === "/fanhao");
        const before = await page.locator("#workGrid").textContent();
        await oldInput.evaluate(node => { node.value = "retired"; node.dispatchEvent(new Event("input")); }); await frames(page);
        assert.equal(await page.locator("#workGrid").textContent(), before, "detached index inputs cannot replace a newer view");
      } finally { pending.release(); await page.close(); }
    });
    await run("prefix search keeps current automatic paging after a queued old observer", async () => {
      const page = await open();
      try {
        await page.evaluate(() => { window.__oldPrefixObserver = __prefixObservers.at(-1); });
        const input = page.getByRole("searchbox", { name: "搜索番号前缀或厂商" });
        await input.fill("pfx-00");
        await page.evaluate(() => __oldPrefixObserver.callback([{ isIntersecting: true }]));
        assert.equal(await page.evaluate(() => __prefixObservers.at(-1).connected), true, "a queued observer from previous matches must not disconnect current automatic paging");
        await page.evaluate(() => __prefixObservers.at(-1).callback([{ isIntersecting: true }]));
        await page.waitForFunction(() => document.querySelectorAll(".code-prefix-row").length === 100);
        assert.equal(await page.locator(".code-prefix-link").last().textContent(), "PFX-0099");
        assert.equal(await input.evaluate(node => document.activeElement === node), true);
        assert.equal(runtime.reads, 1);
      } finally { await page.close(); }
    });
    assert(checks > 0); assert.deepEqual(faults, []); console.log(`Prefix index search passed (${checks} actual-shell scenarios).`);
  } finally { for (const pending of held) pending.release(); await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  async function run(name, action) { if (casePattern && !name.includes(casePattern)) return; await action(); checks++; console.log(`PASS ${name}`); }
  async function open({ pending = null, waitForRows = true } = {}) {
    runtime = { reads: 0, details: [], pending, lookups: [], lookupFailed: false };
    const page = await browser.newPage({ viewport: { width: 320, height: 820 } }); page.on("pageerror", error => faults.push(error.message));
    page.setDefaultTimeout(5000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
      window.__prefixObservers = [];
      window.IntersectionObserver = class {
        constructor(callback) { this.callback = callback; __prefixObservers.push(this); }
        observe(target) { this.target = target; this.connected = true; }
        disconnect() { this.connected = false; }
        unobserve() {}
      };
    });
    await page.goto(`${base}/fanhao/codes${pending ? "?prefix=PFX-0000" : ""}`);
    if (pending) {
      await page.getByRole("button", { name: "返回番号索引" }).click();
      runtime.details.length = 0;
    }
    if (waitForRows) await page.locator(".code-prefix-row").first().waitFor(); return page;
  }
  async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
}
function refreshRuntime() {
  return { reads: 0, details: [], detailQueries: [], libraryAdmin: true, refresh: { posts: [], polls: [],
    job: { id: "fixture-prefix-refresh", state: "running", progress: { phase: "search", current: 1, total: 2 } } } };
}
function prefixDetailResponse(response, prefix, filter, sort) {
  const url = new URL(response.url());
  return url.pathname === `/api/code-prefixes/${prefix}` && url.searchParams.get("filter") === filter && url.searchParams.get("sort") === sort;
}
function send(res, body, type) { if (!res.destroyed) { res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } }
function json(res, body, status = 200) { if (!res.destroyed) { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); } }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = process.argv.find(value => value.startsWith("--case=")), negativeOnly = process.argv.includes("--negative-only");
  assert(!(option && negativeOnly));
  if (!negativeOnly) await runPrefixSearch({ casePattern: option?.slice(7) || "" });
  if (!option) {
    const source = fs.readFileSync(path.join(publicRoot, "modules/fanhao/code-prefix-page.js"), "utf8").replaceAll("\r\n", "\n");
    for (const negative of [
      { name: "unchanged result retention", marker: "if (visibleCount && body?.children.length === visibleCount && sameRows) {", replacement: "if (false) {", pattern: "unchanged broad", failure: /unchanged broad input must not re-sort or replace the prefix rows/ },
      { name: "alternate maker matching", marker: "...(item.makers || []).map(maker => maker.name)", replacement: "...[]", pattern: "prefix search finds", failure: /search must include alternate maker records/ },
      { name: "filtered append source", marker: "const prefixes = renderedPrefixes;", replacement: "const prefixes = state.codePrefixes;", pattern: "prefix search retains", failure: /append must use the filtered index rather than the full catalog/ },
      { name: "pending search control retention", marker: 'const existingControls = els.statsRow.querySelector(".code-prefix-index-controls");', replacement: "const existingControls = null;", pattern: "prefix search preserves", failure: /the first catalog read must preserve the user's newer query, selection and native focus/ },
      { name: "detached row ownership", marker: 'if (row.isConnected === false || state.activeView !== "codes" || state.selectedCodePrefix) return;', replacement: "", pattern: "prefix search preserves", failure: /detached filtered rows must not navigate/ },
      { name: "queued observer ownership", marker: "if (!target.isConnected || indexLoadPending || !entries.some((entry) => entry.isIntersecting)) return;", replacement: "if (indexLoadPending || !entries.some((entry) => entry.isIntersecting)) return;", pattern: "prefix search keeps", failure: /a queued observer from previous matches must not disconnect current automatic paging/ }
    ]) {
      assert.equal(source.split(negative.marker).length - 1, 1, `negative must alter only ${negative.name}`);
      await assert.rejects(() => runPrefixSearch({ casePattern: negative.pattern, sourceOverrides: { "/modules/fanhao/code-prefix-page.js": source.replace(negative.marker, negative.replacement) } }), { name: "AssertionError", message: negative.failure });
      console.log(`PASS negative control detects missing ${negative.name}`);
    }
  }
}
