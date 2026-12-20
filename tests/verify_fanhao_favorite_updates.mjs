import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual FanHao shell, real pagination and covers; all data/POSTs are synthetic.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), publicRoot = path.join(root, "public");
export async function runFanhaoFavoriteUpdates({ casePattern = "" } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
  assert(executablePath, "private Chromium required");
  const faults = [], gates = new Set();
  let runtime, browser, checks = 0;
  const person = { id: "favorite-person", name: "收藏测试人物", workCount: 1000 };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), current = runtime;
    if (url.pathname.startsWith("/api/")) {
      res.setHeader("X-FanHao-Account-Owner", "guest");
      res.setHeader("X-FanHao-Account-Role", "guest");
      res.setHeader("X-FanHao-Library-Admin", current?.libraryAdmin === false ? "0" : "1");
    }
    try {
      if (current?.searchDeletes && url.pathname.startsWith("/api/") && req.method !== "GET") {
        assert.equal(req.method, "POST");
        assert.match(url.pathname, /^\/api\/works\/f\d+\/local-files\/delete$/);
        const id = url.pathname.split("/")[3], work = current.works.find(item => item.id === id);
        assert(work && !work.missingLocal);
        current.searchDeletes.push(id);
        const plan = current.deletion?.[id];
        plan?.arrived?.();
        if (plan?.wait) await plan.wait;
        if (plan?.error) { json(res, { error: plan.error }, plan.status || 409); return; }
        if (plan?.invalid) { json(res, { ok: true }); return; }
        work.missingLocal = true;
        json(res, { ok: true, deleted: true, work, clearedWorkIds: [id] }); return;
      }
      if (current?.favoritePendingOnly && url.pathname.startsWith("/api/")) {
        current.favoritePendingApi.push({ method: req.method, path: url.pathname, query: url.search });
        const favoriteWrite = req.method === "POST" && url.pathname === "/api/favorites/f0000";
        const folderWrite = current.allowPendingFolderWrite && req.method === "PUT" && url.pathname === "/api/favorites/f0000/folder";
        if (!["GET", "HEAD"].includes(req.method) && !favoriteWrite && !folderWrite) {
          current.favoritePendingRejected.push(`${req.method} ${url.pathname}`);
          json(res, { error: "Favorite pending fixture rejects unrelated mutations" }, 405); return;
        }
      }
      if (current?.markerMode && url.pathname.startsWith("/api/")) {
        current.markerApiCalls.push({ method: req.method, path: url.pathname, query: url.search });
        const markerWrite = req.method === "POST" && /^\/api\/works\/f\d+\/local-marker$/.test(url.pathname);
        const favoriteWrite = current.allowFavoriteWrite && req.method === "POST" && /^\/api\/favorites\/f\d+$/.test(url.pathname);
        if (req.method !== "GET" && !markerWrite && !favoriteWrite) {
          current.rejectedMutations.push(`${req.method} ${url.pathname}`);
          json(res, { error: "Marker fixture rejects unrelated mutations" }, 405); return;
        }
      }
      if (current?.readOnly && url.pathname.startsWith("/api/")) {
        current.apiCalls.push({ method: req.method, path: url.pathname, query: url.search });
        if (req.method !== "GET") {
          current.rejectedMutations.push(`${req.method} ${url.pathname}`);
          json(res, { error: "Bulk-selection fixture rejects every mutation" }, 405); return;
        }
      }
      if (url.pathname.startsWith("/fixture-cover/")) {
        respond(res, '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="#557b73"/></svg>', "image/svg+xml"); return;
      }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      if (url.pathname === "/api/library") {
        current.reads.push({ path: url.pathname });
        const plan = current.libraryRead;
        plan?.arrived?.(); if (plan?.wait) await plan.wait;
        const people = current.searchDeletes
          ? [{ ...person, workCount: current.works.filter(work => !work.missingLocal).length }] : [person];
        json(res, { people, works: [], totals: {}, user: {}, access: { mode: "local" } }); return;
      }
      if (url.pathname === "/api/favorite-folders" && req.method === "GET") {
        current.countReads = (current.countReads || 0) + 1;
        const folders = folderDtos(current), plan = current.countRead;
        if (plan) {
          await plan.wait;
          if (plan.error) { json(res, { error: plan.error }, 503); return; }
        }
        json(res, { folders }); return;
      }
      if (url.pathname === "/api/people/favorite-person") {
        const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit") || 64);
        const favoriteOnly = (url.searchParams.get("filter") || "").split(",").includes("favorite");
        current.reads.push({ path: url.pathname, offset, limit, favoriteOnly });
        const all = filterFixtureMarkerRows(favoriteOnly ? current.works.filter(work => current.favorites.has(work.id)) : current.works, url);
        const plan = current.personRead?.offset === offset && !current.personRead.used ? current.personRead : null;
        if (plan) { plan.used = true; plan.arrived(); await plan.wait; }
        const payload = { person, works: all.slice(offset, offset + limit).map(work => fixtureWorkDto(work, undefined, false)), total: all.length, facets: { all: current.works.length, favorite: current.favorites.size }, offset, limit };
        json(res, payload); return;
      }
      if (url.pathname === "/api/search" || url.pathname === "/api/favorites") {
        const query = url.searchParams.get("q"), offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit") || 64);
        const folder = url.searchParams.get("folder") || "all";
        current.reads.push({ path: url.pathname, query, offset, limit, folder });
        const queried = url.pathname === "/api/favorites" ? current.works.filter(work => current.favorites.has(work.id)
          && (!url.searchParams.get("folder") || (current.folderIds.get(work.id) || "default") === url.searchParams.get("folder"))
          && (!query || work.title.toLowerCase().includes(query.toLowerCase())))
          : query === "same-id" || query === "dsvr 57" ? current.works.slice(0, 1)
            : query === "DSVR-57*" ? current.works.slice(1) : current.works;
        const all = filterFixtureMarkerRows(url.pathname === "/api/search" && (url.searchParams.get("filter") || "").split(",").includes("favorite")
          ? queried.filter(work => current.favorites.has(work.id)) : queried, url);
        const pageLimit = url.pathname === "/api/favorites" && current.favoriteLimit ? Math.min(current.favoriteLimit, limit) : limit;
        const payload = { works: all.slice(offset, offset + pageLimit).map(work => fixtureWorkDto(work)), people: [], total: all.length, offset, limit: pageLimit, facets: { all: all.length }, folders: folderDtos(current), selectedFolderId: folder };
        if (url.pathname === "/api/search" && query === "dsvr 57") payload.codeMatch = { code: "DSVR-057", prefix: "DSVR-57" };
        if (url.pathname === "/api/favorites" && query) payload.query = query;
        const search = url.pathname === "/api/search" && current.searchRead?.query === query && current.searchRead.offset === offset
          && (!current.searchRead.favoriteOnly || (url.searchParams.get("filter") || "").split(",").includes("favorite"))
          && !current.searchRead.used ? current.searchRead : null;
        if (search) { search.used = true; search.payload = payload; search.arrived(); await search.wait; }
        json(res, payload); return;
      }
      if (current?.markerMode && /^\/api\/works\/f\d+\/local-marker$/.test(url.pathname) && req.method === "POST") {
        let body = ""; for await (const chunk of req) body += chunk;
        const payload = JSON.parse(body), id = url.pathname.split("/")[3], work = current.works.find(item => item.id === id);
        assert(work && payload.marker === "A" && typeof payload.enabled === "boolean", "marker fixture accepts only explicit A intent for a synthetic work");
        current.markerWrites.push({ id, ...payload });
        const plan = current.markerMutation;
        const response = { ok: true, changed: current.markers.has(id) !== payload.enabled, marker: "A", enabled: payload.enabled,
          work: fixtureWorkDto(work, payload.enabled) };
        plan?.arrived?.(); if (plan?.wait) await plan.wait;
        if (plan?.error) { json(res, { error: plan.error }, 503); return; }
        if (plan?.invalidReceipt) { json(res, { ...response, work: { ...response.work, id: "invalid-fixture-work" } }); return; }
        if (payload.enabled) current.markers.add(id); else current.markers.delete(id);
        json(res, response); return;
      }
      if (url.pathname === "/api/favorites/batch-move" && req.method === "PUT") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const { workIds, folderId } = JSON.parse(body);
        assert(current.batchWrites && workIds.every(id => current.favorites.has(id)) && folderId === "later");
        current.batchWrites.push({ workIds, folderId });
        const plan = current.mutation;
        plan?.arrived?.();
        if (plan?.wait) await plan.wait;
        if (plan?.error) { json(res, { error: plan.error }, 503); return; }
        if (plan?.incompleteReceipt) {
          json(res, { ok: true, workIds: workIds.slice(0, 1), folderId, movedCount: 1, folders: folderDtos(current) }); return;
        }
        const movedCount = workIds.filter(id => (current.folderIds.get(id) || "default") !== folderId).length;
        for (const id of workIds) current.folderIds.set(id, folderId);
        json(res, { ok: true, workIds, folderId, movedCount, folders: folderDtos(current) }); return;
      }
      if (url.pathname === "/api/favorites/batch-remove" && req.method === "PUT") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const { workIds } = JSON.parse(body);
        assert(current.batchRemoveWrites && Array.isArray(workIds) && workIds.length && workIds.every(id => current.works.some(work => work.id === id)));
        current.batchRemoveWrites.push(workIds);
        const plan = current.mutation;
        plan?.arrived?.();
        if (plan?.wait) await plan.wait;
        if (plan?.error) { json(res, { error: plan.error }, 503); return; }
        let removedCount = 0;
        for (const id of workIds) {
          if (current.favorites.delete(id)) removedCount++;
          current.folderIds.delete(id);
        }
        json(res, { ok: true, workIds, removedCount, folders: folderDtos(current), user: { favoriteCount: current.favorites.size } }); return;
      }
      if (/^\/api\/favorites\/f\d+\/folder$/.test(url.pathname) && req.method === "PUT") {
        let body = ""; for await (const chunk of req) body += chunk;
        const { folderId } = JSON.parse(body), id = url.pathname.split("/").at(-2), plan = current.mutation;
        current.puts++; current.folderWrites.push({ id, folderId }); plan?.arrived?.(); if (plan?.wait) await plan.wait;
        if (plan?.error) { json(res, { error: plan.error }, 503); return; }
        current.folderIds.set(id, folderId);
        json(res, { favorite: { folderId, folderName: folderId === "later" ? "稍后" : "默认" }, folders: folderDtos(current), user: {} }); return;
      }
      if (/^\/api\/favorites\/f\d+$/.test(url.pathname) && req.method === "POST") {
        const id = url.pathname.split("/").at(-1), plan = current.mutation;
        current.posts++; plan?.arrived?.();
        if (plan?.wait) await plan.wait;
        if (plan?.error) { json(res, { error: plan.error }, 503); return; }
        const favorite = !current.favorites.has(id);
        if (favorite) current.favorites.add(id); else current.favorites.delete(id);
        const favoriteFolder = favorite ? { folderId: current.folderIds.get(id) || "default", folderName: "默认" } : null;
        const result = { favorite, favoriteFolder, folders: folderDtos(current), user: { favoriteCount: current.favorites.size } };
        json(res, result); return;
      }
      if (url.pathname.startsWith("/api/")) { json(res, {}); return; }
      const filename = path.resolve(publicRoot, `.${decodeURIComponent(url.pathname)}`);
      assert(filename.startsWith(`${publicRoot}${path.sep}`), "static paths must remain in public");
      const target = fs.statSync(filename, { throwIfNoEntry: false })?.isFile() ? filename : path.join(publicRoot, "index.html");
      const type = target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : target.endsWith(".svg") ? "image/svg+xml" : "text/html; charset=utf-8";
      respond(res, await fs.promises.readFile(target), type);
    } catch (error) { faults.push(error.message); if (!res.destroyed) json(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const run = async (name, task) => { if (casePattern && !name.includes(casePattern)) return; await task(); checks++; console.log(`PASS ${name}`); };
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    await run("person bulk selection follows current permissions after pagination", verifyPersonFilterSurface);
    await run("person bulk selection all reads the loaded local prefix through append", verifyPersonBulkLoadedPrefix);
    await run("search local deletion selects visible works only and refreshes the same query", verifySearchDelete);
    await run("search local deletion keeps the loaded selection through pagination and display changes", verifySearchDeletePaging);
    await run("search local deletion preserves a newer search and stops further writes", verifySearchDeleteNavigation);
    await run("search local deletion handles partial failures and unavailable controls", verifySearchDeleteFailures);
    await run("search local deletion resets selection when expanding an exact code to a prefix", verifySearchCodeMatch);
    await run("search local deletion refreshes the people index after the last work is removed", async () => {
      const page = await newPage(1, false, 390);
      runtime.searchDeletes = [];
      try {
        await openSearch(page, "single");
        await page.locator(".browse-select-works").click();
        await page.getByRole("button", { name: "全选本地" }).click();
        await page.evaluate(() => { window.confirm = () => true; });
        await page.locator(".bulk-delete-controls .danger").click();
        await page.waitForFunction(() => !document.querySelector(".bulk-delete-controls") && document.querySelector("#workGrid .empty-state, #workGrid .work-card"));
        await page.goBack();
        await page.locator("#currentPath").filter({ hasText: /^0 位人物/ }).waitFor();
        assert.equal(await page.locator(".person-index-card").count(), 0);
        assert.deepEqual(runtime.searchDeletes, ["f0000"]);
      } finally { await page.close(); }
    });
    await run("local marker sends one write per confirmed toggle", verifyLocalMarkerNativeRoundtrip);
    await run("favorite rollback preserves a folder move confirmed while toggling", verifyFavoriteRollbackPreservesFolder);
    await run("local marker current failure retries the original write", verifyLocalMarkerCurrentFailure);
    await run("favorite search finds deep matches, pages within its folder and restores the route", async () => {
      const page = await newPage(145, true, 320);
      for (const work of runtime.works.slice(65, 139)) {
        work.title += " 合成专题";
        runtime.folderIds.set(work.id, "later");
      }
      runtime.works[135].title += " 深处目标";
      runtime.works[143].title += " 深处目标";
      const search = page.getByRole("searchbox", { name: "收藏内查找" });
      try {
        await page.goto(`${base}/fanhao/favorites?folder=later&q=${encodeURIComponent("深处目标")}`);
        await page.locator('.work-card[data-work-id="f0135"]').waitFor();
        assert.equal(await page.locator(".work-card").count(), 1);
        assert.equal(await search.inputValue(), "深处目标");
        await page.locator('.favorite-folder-controls [data-favorite-folder="all"]').click();
        await page.locator('.work-card[data-work-id="f0143"]').waitFor();
        assert.equal(await page.locator(".work-card").count(), 2);
        await search.fill("未提交的草稿");
        await page.goBack();
        await page.waitForFunction(() => document.querySelectorAll(".work-card").length === 1);
        assert.equal(new URL(page.url()).searchParams.get("folder"), "later");
        assert.equal(await search.inputValue(), "深处目标");
        await search.fill("合成专题");
        await search.press("Enter");
        await page.locator('.work-card[data-work-id="f0065"]').waitFor();
        await loadAll(page, 74);
        assert.equal(runtime.reads.some(read => read.path === "/api/search"), false);
        assert.equal(runtime.posts + runtime.puts, 0);
      } finally { await page.close(); }
    });

    await run("favorite batch move keeps cross-page selection through failure and retry", verifyFavoriteBatchRetry);
    await run("favorite batch move validates receipt and reports actual changes", verifyFavoriteBatchMoveReceipt);
    await run("favorite batch removal confirms once and retries without losing cross-page selection", verifyFavoriteBatchRemoval);
    await run("favorite folder selected-folder removal preserves the 48-to-47 continuation", async () => {
      const page = await newPage(60, true, 390);
      try {
        await page.goto(`${base}/fanhao/favorites`);
        await page.locator(".favorite-folder-controls").getByRole("button", { name: "默认 60", exact: true }).click();
        const select = page.locator('[data-work-id="f0000"] .favorite-folder-select'); await select.waitFor();
        const completed = page.waitForResponse(response => response.request().method() === "PUT" && response.url().includes("/folder"));
        await select.selectOption("later"); await (await completed).finished(); await pendingResponse(page);
        assert.equal(await page.locator('[data-work-id="f0000"]').count(), 0);
        await loadAll(page, 59);
        assert(runtime.reads.some(read => read.path === "/api/favorites" && read.offset === 47), "moving a member must preserve the adjusted raw continuation offset");
        assert.equal(await page.locator('[data-work-id="f0048"]').count(), 1);
      } finally { await page.close(); }
    });
    assert(checks > 0); assert.deepEqual(faults, [], "favorite fixtures must not hide page/server errors");
    console.log(`FanHao favorite updates passed (${checks} actual-shell cases; synthetic APIs and covers).`); return { checks };
  } finally {
    for (const pending of gates) pending.release();
    await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
  async function newPage(count, favorites = false, width = 1280) {
    runtime = { works: Array.from({ length: count }, (_, index) => ({ id: `f${String(index).padStart(4, "0")}`, title: `Synthetic ${String(index).padStart(4, "0")}`, remoteCoverUrl: `/fixture-cover/${index}.svg`, videoCount: 1, playableCount: 1 })), favorites: new Set(), reads: [], posts: 0, mutation: null, libraryRead: null };
    runtime.folderIds = new Map(); runtime.puts = 0; runtime.folderWrites = [];
    if (favorites) runtime.works.forEach(work => runtime.favorites.add(work.id));
    const page = await browser.newPage({ viewport: { width, height: 900 } }); page.on("pageerror", error => faults.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
      window.__alerts = []; window.alert = message => __alerts.push(String(message));
    });
    return page;
  }
  async function verifyFavoriteBatchRetry() {
    const page = await newPage(51, true, 390);
    runtime.batchWrites = [];
    runtime.mutation = { error: "Synthetic batch persistence failure" };
    const cardSelect = id => page.locator(`[data-favorite-batch-work="${id}"]`);
    const control = key => page.locator(`[data-favorite-batch="${key}"]`);
    try {
      await page.goto(`${base}/fanhao/favorites`);
      await page.locator('[data-favorite-folder="default"]').click();
      await control("open").click();
      await cardSelect("f0000").check();
      await control("target").evaluate(node => { window.fixtureBatchTarget = node; });
      await loadAll(page, 51);
      assert.equal(await control("target").evaluate(node => node === window.fixtureBatchTarget), true, "loading more cards must retain the native batch controls");
      assert.equal(await cardSelect("f0000").isChecked(), true, "appending a page discarded the earlier selection");
      await cardSelect("f0050").check();
      await control("target").selectOption("later");
      await control("move").click();
      await page.getByText("Synthetic batch persistence failure", { exact: true }).waitFor();
      assert.equal(await cardSelect("f0000").isChecked(), true);
      assert.equal(await cardSelect("f0050").isChecked(), true);
      assert.equal(await control("target").inputValue(), "later");
      assert.equal(runtime.folderIds.size, 0);
      runtime.mutation = null;
      await control("move").click();
      await page.getByText("已将 2 部作品归入「稍后」", { exact: true }).waitFor();
      assert.equal(await cardSelect("f0000").count(), 0);
      assert.equal(await control("move").isVisible(), false);
      const write = { workIds: ["f0000", "f0050"], folderId: "later" };
      assert.deepEqual(runtime.batchWrites, [write, write]);
      assert.equal(runtime.puts, 0, "the batch must not make one request per work");
      await page.locator('[data-favorite-folder="later"]').click();
      await page.locator('.work-card[data-work-id="f0050"]').waitFor();
      assert.equal(await page.locator(".work-card").count(), 2);
    } finally { await page.close(); }
  }
  async function verifyFavoriteBatchMoveReceipt() {
    const page = await newPage(3, true);
    runtime.batchWrites = [];
    runtime.folderIds.set("f0000", "later");
    runtime.mutation = { incompleteReceipt: true };
    const control = key => page.locator(`[data-favorite-batch="${key}"]`);
    const selected = id => page.locator(`[data-favorite-batch-work="${id}"]`);
    try {
      await page.goto(`${base}/fanhao/favorites`);
      await control("open").click();
      await selected("f0000").check();
      await selected("f0001").check();
      await control("target").selectOption("later");
      await control("move").click();
      await page.getByText(/未收到完整的批量移动结果|已将 2 部作品归入/).waitFor();
      assert.equal(await control("move").isVisible(), true, "a partial receipt must keep batch mode open");
      assert.equal(await selected("f0000").isChecked(), true);
      assert.equal(await selected("f0001").isChecked(), true);
      assert.equal(await control("target").inputValue(), "later");
      assert.equal(runtime.folderIds.has("f0001"), false);
      runtime.mutation = null;
      await control("move").click();
      await page.getByText("已将 1 部作品归入「稍后」，1 部原已在目标收藏夹", { exact: true }).waitFor();
      await control("open").click();
      await selected("f0001").check();
      await control("target").selectOption("later");
      await control("move").click();
      await page.getByText("所选作品均已在「稍后」", { exact: true }).waitFor();
      assert.equal(runtime.batchWrites.length, 3);
    } finally { await page.close(); }
  }
  async function verifyFavoriteBatchRemoval() {
    const page = await newPage(51, true, 320);
    runtime.batchRemoveWrites = [];
    runtime.defaultFolderOnly = true;
    const control = key => page.locator(`[data-favorite-batch="${key}"]`);
    const selected = id => page.locator(`[data-favorite-batch-work="${id}"]`);
    const card = id => page.locator(`.work-card[data-work-id="${id}"]`);
    const confirmations = [];
    let allow = false;
    page.on("dialog", dialog => {
      confirmations.push(dialog.message());
      return allow ? dialog.accept() : dialog.dismiss();
    });
    try {
      await page.goto(`${base}/fanhao/favorites?folder=default`);
      await control("open").click();
      assert.equal(await control("move").isVisible(), false, "batch management must work with a single default folder");
      assert.equal(await control("remove").isDisabled(), true);
      await selected("f0000").check();
      await loadAll(page, 51);
      assert.equal(await selected("f0000").isChecked(), true);
      await selected("f0050").check();
      await control("clear").click();
      assert.equal(await control("summary").textContent(), "已选 0 部");
      await selected("f0000").check(); await selected("f0050").check();
      await control("remove").click();
      assert.deepEqual(confirmations, ["取消收藏选中的 2 部作品？"]);
      assert.deepEqual(runtime.batchRemoveWrites, []);
      assert.equal(await selected("f0050").isChecked(), true);
      allow = true;
      runtime.mutation = { error: "Synthetic batch removal failure" };
      await control("remove").click();
      await page.getByText("Synthetic batch removal failure", { exact: true }).waitFor();
      assert.equal(await selected("f0000").isChecked(), true);
      assert.equal(await selected("f0050").isChecked(), true);
      await card("f0001").evaluate(node => { window.fixtureRetainedFavorite = node; });
      const reads = runtime.reads.length;
      runtime.mutation = null;
      await control("remove").press("Enter");
      await page.getByText("已取消收藏 2 部作品", { exact: true }).waitFor();
      assert.deepEqual(runtime.batchRemoveWrites, [["f0000", "f0050"], ["f0000", "f0050"]]);
      assert.equal(runtime.posts, 0, "batch removal must use the explicit atomic action");
      assert.equal(runtime.reads.length, reads, "confirmed removal must retain the loaded collection without a replacement read");
      assert.equal(await page.locator(".work-card").count(), 49);
      assert.equal(await card("f0000").count(), 0);
      assert.equal(await card("f0050").count(), 0);
      assert.equal(await card("f0001").evaluate(node => node === window.fixtureRetainedFavorite), true);
    } finally { await page.close(); }
  }
  function deferred() {
    let release, arrived;
    const pending = { requested: new Promise(resolve => { arrived = resolve; }), wait: new Promise(resolve => { release = resolve; }), arrived: () => arrived(), release: () => { gates.delete(pending); release(); } };
    gates.add(pending); return pending;
  }
  function star(page, id) { return page.locator(`.work-card[data-work-id="${id}"] .favorite-button`); }
  async function openSearch(page, query) {
    if (page.url() === "about:blank") { await page.goto(`${base}/fanhao`); await page.locator(".person-index-card").waitFor(); }
    await page.locator("#workSearch").fill(query); await page.locator("#workSearch").press("Enter");
    if (query !== "new-error") await page.locator('.work-card[data-work-id="f0000"]').waitFor();
  }
  async function scrollToCardCount(page, count) {
    for (let attempt = 0; attempt < 220; attempt++) {
      // A page can finish between two browser calls. Never scroll the new
      // continuation into view once the requested prefix is already mounted.
      if (await page.evaluate(target => {
        if (document.querySelectorAll("#workGrid .work-card").length >= target) return true;
        window.scrollTo(0, document.documentElement.scrollHeight);
        return false;
      }, count)) return;
      await page.waitForTimeout(20);
    }
  }
  async function loadAll(page, count) {
    await scrollToCardCount(page, count);
    assert.equal(await page.locator("#workGrid .work-card").count(), count, "actual progressive/server pagination must expose the entire synthetic list");
    assert.equal(await page.locator("#workGrid .load-more-row").count(), 0);
  }
  async function pendingResponse(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); await page.waitForTimeout(30); }
  async function releaseMutation(page, pending, method = "POST") {
    const completed = page.waitForResponse(response => response.request().method() === method && response.url().includes("/api/favorites/"));
    pending.release(); await (await completed).finished(); await pendingResponse(page);
  }
  async function querySurface(page) { return page.evaluate(() => { const input = document.querySelector("#workSearch"); return { url: location.href, grid: document.querySelector("#workGrid").textContent, title: document.querySelector("#currentTitle").textContent, draft: input.value, alerts: [...__alerts] }; }); }
  async function newFavoritePendingPage(favorites = false, allowFolderWrite = false) {
    const page = await newPage(30, favorites, 320);
    await page.setViewportSize({ width: 320, height: 360 });
    runtime.favoritePendingOnly = true; runtime.allowPendingFolderWrite = allowFolderWrite;
    runtime.favoritePendingApi = []; runtime.favoritePendingRejected = [];
    return page;
  }
  async function favoritePendingSafety(page, writes) {
    assert.deepEqual(runtime.favoritePendingRejected, []);
    assert.deepEqual(runtime.favoritePendingApi.filter(call => !["GET", "HEAD"].includes(call.method)).map(call => `${call.method} ${call.path}`), writes,
      "favorite pending cases must issue only their explicit synthetic favorite and folder mutations");
    assert.deepEqual(await page.evaluate(() => __alerts), []);
  }


  async function verifyFavoriteRollbackPreservesFolder() {
    const page = await newFavoritePendingPage(true, true), pending = deferred(), rejectedMove = deferred();
    const error = "Synthetic membership write failed after the move";
    runtime.mutation = { ...pending, error };
    try {
      await page.goto(`${base}/fanhao/favorites`);
      const button = star(page, "f0000");
      const select = page.locator('.work-card[data-work-id="f0000"] .favorite-folder-select');
      await button.focus(); await button.press("Enter"); await pending.requested;
      runtime.mutation = null;
      const move = page.waitForResponse(response => response.request().method() === "PUT" && new URL(response.url()).pathname === "/api/favorites/f0000/folder");
      await select.selectOption("later"); await (await move).finished(); await pendingResponse(page);
      assert.equal(await select.inputValue(), "later");
      assert.equal(runtime.folderIds.get("f0000"), "later");

      await releaseMutation(page, pending);
      await favoriteFeedback(page, error);
      assert.equal(await button.getAttribute("aria-label"), "取消收藏");
      assert.equal(runtime.favorites.has("f0000"), true);
      runtime.mutation = { ...rejectedMove, error: "Synthetic move back failed" };
      await select.selectOption("default"); await rejectedMove.requested;
      await releaseMutation(page, rejectedMove, "PUT");
      assert.equal(runtime.folderIds.get("f0000"), "later");
      assert.equal(await select.inputValue(), "later", "a later failed move must roll back to the folder confirmed during the unconfirmed toggle");
      await favoritePendingSafety(page, ["POST /api/favorites/f0000", "PUT /api/favorites/f0000/folder", "PUT /api/favorites/f0000/folder"]);
    } finally { pending.release(); rejectedMove.release(); await page.close(); }
  }
  async function favoriteFeedback(page, cause) {
    const root = '.work-card[data-work-id="f0000"] .favorite-error';
    assert.equal(await page.locator(root).count(), 1, "a current favorite failure must keep its uncertain result and cause visible");
    const panel = await page.locator(root).elementHandle(), message = await page.locator(`${root} .favorite-error-message`).elementHandle(), dismiss = await page.locator(`${root} .favorite-error-dismiss`).elementHandle();
    assert(panel && message && dismiss);
    assert.equal(await message.textContent(), cause, "favorite failure causes must remain complete plain text");
    assert.equal(await message.getAttribute("role"), "alert"); assert.equal(await message.evaluate(node => node.tabIndex), 0);
    assert.equal(await page.locator(`${root} img, ${root} script`).count(), 0, "favorite failure causes must never become HTML");
    assert.match(await panel.textContent(), /收藏操作未确认/); assert.match(await panel.textContent(), /可刷新页面核对当前收藏状态/);
    assert.equal(await dismiss.getAttribute("aria-label"), "关闭收藏操作未确认提示"); assert.equal(await dismiss.evaluate(node => node.disabled), false);
    const id = await message.getAttribute("id"); assert(id);
    assert.equal(await star(page, "f0000").getAttribute("aria-describedby"), id); assert.equal(await dismiss.getAttribute("aria-describedby"), id);
    assert.equal(await page.locator(`${root} button`).count(), 1, "favorite feedback must offer dismissal without a blind retry toggle");
    assert.deepEqual(await page.evaluate(() => __alerts), []);
    return { panel, message, dismiss };
  }
  async function newBulkPage(count, width = 1280) {
    const page = await newPage(count, false, width);
    runtime.readOnly = true; runtime.apiCalls = []; runtime.rejectedMutations = [];
    await page.addInitScript(() => {
      window.__bulkConfirms = 0;
      window.confirm = () => { window.__bulkConfirms++; return false; };
    });
    return page;
  }
  async function loadPersonPrefix(page, size) {
    await page.addInitScript(() => {
      // Finish initial render batches while keeping pagination under explicit action.
      window.IntersectionObserver = class {
        constructor(callback) { this.callback = callback; }
        observe(target) {
          if (target.classList.contains("work-render-sentinel")) setTimeout(() => {
            if (target.isConnected) this.callback([{ target, isIntersecting: true }]);
          }, 0);
        }
        unobserve() {}
        disconnect() {}
      };
    });
    await page.goto(`${base}/fanhao`);
    await page.locator(".person-index-card").click();
    const selector = "#workGrid .work-card", cards = page.locator(selector), more = page.locator(".load-more-row button");
    const append = async count => {
      await more.evaluate(button => button.click());
      await page.waitForFunction(({ selector, count }) => document.querySelectorAll(selector).length > count, { selector, count });
    };
    await cards.first().waitFor();
    for (let count = await cards.count(); count < size; count = await cards.count()) await append(count);
    assert.equal(await cards.count(), size);
    return { selector, cards, append };
  }
  async function verifyPersonFilterSurface() {
    const page = await newPage(1200);
    try {
      const { cards, append } = await loadPersonPrefix(page, 1088);
      const select = page.locator(".browse-select-works"), batchGroup = page.locator(".bulk-delete-controls");
      const originalSelection = await select.elementHandle();
      runtime.libraryAdmin = false;
      await append(1088);
      assert.equal(await select.count(), 0, "a changed Library Admin response must retire the selection control");
      runtime.libraryAdmin = true;
      await append(1152);
      assert.equal(await cards.count(), 1200);
      await select.waitFor();
      await originalSelection.evaluate(node => node.click());
      assert.equal(await batchGroup.count(), 0);
      await select.click(); await batchGroup.waitFor();
      await page.getByRole("button", { name: "退出多选" }).click();
      assert.equal(await batchGroup.count(), 0, "leaving bulk selection must rebuild its ordinary controls");
      const retiring = await select.elementHandle();
      const refreshed = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === "/api/people/favorite-person" && url.searchParams.get("offset") === "0";
      });
      await page.evaluate(() => { history.pushState(null, "", location.href); dispatchEvent(new PopStateEvent("popstate")); });
      await (await refreshed).finished();
      await page.waitForFunction(node => !node.isConnected, retiring);
      await retiring.evaluate(node => node.click());
      assert.equal(await batchGroup.count(), 0, "an older control must yield to the fresh owner of the same person route");
      await select.click(); await batchGroup.waitFor();
      assert.equal(runtime.posts + runtime.puts, 0);
    } finally { await page.close(); }
  }
  async function verifySearchCodeMatch() {
    const page = await newPage(5, false, 390);
    runtime.searchDeletes = [];
    runtime.works[1].missingLocal = true;
    runtime.works[2].compilation = true;
    try {
      await page.goto(`${base}/fanhao?q=dsvr%2057&missing=0&compilations=0&sort=title`);
      const hint = page.locator(".search-code-match");
      await hint.waitFor();
      assert.match(await hint.textContent(), /已匹配 DSVR-057/);
      assert.equal(await page.locator("#workSearch").inputValue(), "dsvr 57");
      const entry = page.locator(".browse-select-works");
      await entry.click();
      await page.getByRole("button", { name: "全选本地" }).click();
      await bulkSummary(page, 1, 1);
      await hint.getByRole("button", { name: "查看 DSVR-57 开头的作品" }).click();
      await page.locator('[data-work-id="f0003"]').waitFor();
      const params = new URL(page.url()).searchParams;
      assert.equal(params.get("q"), "DSVR-57*");
      assert.equal(params.get("missing"), "0");
      assert.equal(params.get("compilations"), "0");
      assert.equal(params.get("sort"), "title");
      assert.equal(await hint.count(), 0);
      assert.equal(await page.locator(".bulk-delete-controls").count(), 0);
      await entry.click();
      await bulkSummary(page, 0, 2);
      assert.deepEqual(runtime.searchDeletes, []);
      await page.goBack();
      await hint.waitFor();
      assert.equal(await page.locator("#workSearch").inputValue(), "dsvr 57");
      for (const work of runtime.works.slice(1)) {
        work.missingLocal = true;
        work.compilation = false;
      }
      await page.goto(`${base}/fanhao?q=DSVR-57*&missing=0&compilations=0`);
      const empty = page.locator("#workGrid .empty-state");
      await empty.getByRole("button", { name: "显示未下载" }).waitFor();
      assert.match(await empty.textContent(), /已找到 4 部作品/);
      await empty.getByRole("button", { name: "显示未下载" }).click();
      await page.locator('[data-work-id="f0001"]').waitFor();
      assert.equal(new URL(page.url()).searchParams.get("missing"), "1");
      assert.equal(new URL(page.url()).searchParams.get("compilations"), "0");
      assert.equal(await entry.count(), 0);
    } finally { await page.close(); }
  }
  async function verifySearchDelete() {
    const page = await newPage(5, false, 390), pending = deferred();
    runtime.searchDeletes = [];
    runtime.deletion = { f0000: pending };
    runtime.works[1].missingLocal = true;
    runtime.works[2].compilation = true;
    runtime.works[0].personId = "person-a";
    runtime.works[3].personId = "person-b";
    try {
      await page.goto(`${base}/fanhao?q=fixture&missing=0&compilations=0&sort=title`);
      const entry = page.locator(".browse-select-works"), remove = page.locator(".bulk-delete-controls .danger");
      await entry.click();
      await bulkSummary(page, 0, 3);
      assert(await remove.isDisabled());
      await page.getByRole("button", { name: "全选本地" }).click();
      await bulkSummary(page, 3, 3);
      await page.locator('[data-work-id="f0004"] .work-card-main').click();
      await bulkSummary(page, 2, 3);
      await page.evaluate(() => { window.confirm = message => { window.__confirmation = message; return false; }; });
      await remove.click();
      const prompt = await page.evaluate(() => __confirmation);
      assert.match(prompt, /2 部作品/);
      assert.match(prompt, /Synthetic 0000/);
      assert.match(prompt, /Synthetic 0003/);
      assert.doesNotMatch(prompt, /Synthetic 000[124]/);
      assert.deepEqual(runtime.searchDeletes, []);
      await page.evaluate(() => { window.confirm = () => true; });
      const url = page.url();
      await remove.click(); await pending.requested;
      assert(await remove.isDisabled());
      await remove.evaluate(button => button.click());
      await page.locator("#workSearch").fill("new draft");
      const reload = page.waitForResponse(response => new URL(response.url()).pathname === "/api/search"
        && new URL(response.url()).searchParams.get("q") === "fixture");
      pending.release(); await (await reload).finished();
      await entry.waitFor();
      assert.deepEqual(runtime.searchDeletes, ["f0000", "f0003"]);
      assert.deepEqual(await page.locator(".work-card").evaluateAll(cards => cards.map(card => card.dataset.workId)), ["f0004"]);
      assert.equal(page.url(), url);
      assert.equal(await page.locator("#workSearch").inputValue(), "new draft");
      await entry.click();
      await page.locator(".bulk-delete-select").click();
      await remove.click();
      await page.locator("#workGrid .empty-state").filter({ hasText: "当前已隐藏未下载和合集作品" }).waitFor();
      assert.deepEqual(runtime.searchDeletes, ["f0000", "f0003", "f0004"]);
      assert.equal(await entry.count(), 0);
      assert.deepEqual(await page.evaluate(() => __alerts), []);
    } finally { pending.release(); await page.close(); }
  }
  async function verifySearchDeletePaging() {
    const page = await newBulkPage(52, 390), append = deferred();
    runtime.searchRead = { ...append, query: "paging", offset: 48 };
    runtime.works[1].compilation = true;
    runtime.works[2].missingLocal = true;
    try {
      await page.goto(`${base}/fanhao?q=paging&missing=1&compilations=1&sort=title`);
      await scrollToCardCount(page, 48);
      const first = await page.locator('[data-work-id="f0000"] .work-card-main').elementHandle();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await append.requested;
      await page.locator(".browse-select-works").click();
      await page.getByRole("button", { name: "全选本地" }).click();
      await bulkSummary(page, 47, 47);
      await page.locator("#collectionToggle").uncheck();
      await bulkSummary(page, 46, 46);
      await page.locator("#collectionToggle").check();
      await bulkSummary(page, 46, 47);
      append.release();
      await page.locator('[data-work-id="f0051"] .bulk-delete-select').waitFor();
      await bulkSummary(page, 46, 51);
      assert.equal(await page.locator(".work-card").count(), 52);
      assert.equal(await page.locator(".work-card.bulk-delete-selected").count(), 46);
      assert.equal(await page.locator('[data-work-id="f0051"] .bulk-delete-select').getAttribute("aria-pressed"), "false");
      assert.equal(await first.evaluate(node => node.isConnected && !node.dataset.playbackWorkId), true);
      await page.getByRole("button", { name: "退出多选" }).click();
      assert.equal(await first.evaluate(node => node.isConnected && node.dataset.playbackWorkId), "f0000");
      assert.equal(await page.locator(".work-card.bulk-delete-selected, .bulk-delete-select").count(), 0);
      await bulkReadOnly(page);
    } finally { append.release(); await page.close(); }
  }
  async function verifySearchDeleteNavigation() {
    const page = await newPage(4), pending = deferred();
    runtime.searchDeletes = [];
    runtime.deletion = { f0000: { ...pending, error: "old failure" } };
    try {
      await openSearch(page, "first");
      await page.locator(".browse-select-works").click();
      await page.getByRole("button", { name: "全选本地" }).click();
      await page.evaluate(() => { window.confirm = () => true; });
      await page.locator(".bulk-delete-controls .danger").click(); await pending.requested;
      await openSearch(page, "same-id");
      await page.locator(".browse-select-works").click();
      await bulkSummary(page, 0, 1);
      await page.locator(".work-body").click();
      const before = await querySurface(page);
      const receipt = page.waitForResponse(response => response.request().method() === "POST");
      pending.release(); await (await receipt).finished(); await pendingResponse(page);
      assert.deepEqual(runtime.searchDeletes, ["f0000"]);
      assert.deepEqual(await querySurface(page), before);
      await bulkSummary(page, 1, 1);
    } finally { pending.release(); await page.close(); }
  }
  async function verifySearchDeleteFailures() {
    const page = await newPage(4);
    runtime.searchDeletes = [];
    runtime.deletion = { f0001: { error: "busy fixture" }, f0002: { invalid: true } };
    runtime.works[3].missingLocal = true;
    try {
      runtime.libraryAdmin = false;
      await openSearch(page, "ordinary");
      assert.equal(await page.locator(".browse-select-works").count(), 0);
      runtime.libraryAdmin = true;
      await page.goto(`${base}/fanhao?q=fixture&missing=1&compilations=0`);
      await page.locator(".browse-select-works").click();
      assert.equal(await page.locator(".missing-local .bulk-delete-select").count(), 0);
      await page.getByRole("button", { name: "全选本地" }).click();
      await bulkSummary(page, 3, 3);
      await page.evaluate(() => { window.confirm = () => true; });
      await page.locator(".bulk-delete-controls .danger").click();
      await page.waitForFunction(() => __alerts.length === 1);
      assert.match(await page.evaluate(() => __alerts[0]), /2 部作品.*busy fixture.*核对本地文件/);
      assert.deepEqual(runtime.searchDeletes, ["f0000", "f0001", "f0002"]);
      assert.equal(await page.locator(".work-card.missing-local").count(), 2);
      await page.locator(".browse-select-works").click();
      await bulkSummary(page, 0, 2);
      runtime.deletion.f0001 = { status: 403, error: "access denied" };
      await page.getByRole("button", { name: "全选本地" }).click();
      await page.locator(".bulk-delete-controls .danger").click();
      await page.waitForFunction(() => __alerts.length === 2);
      assert.match(await page.evaluate(() => __alerts[1]), /access denied.*未执行删除/);
      assert.deepEqual(runtime.searchDeletes, ["f0000", "f0001", "f0002", "f0001"]);
    } finally { await page.close(); }
  }
  async function openBulkPerson(page) {
    await page.goto(`${base}/fanhao`);
    await page.locator(".person-index-card").click();
    await page.locator('.work-card[data-work-id="f0000"]').waitFor();
    const entry = await page.locator(".browse-select-works").elementHandle();
    await entry.click();
    await page.locator('.work-card[data-work-id="f0000"] .bulk-delete-select').waitFor();
    return entry;
  }
  async function bulkSummary(page, selected, total) {
    const text = await page.locator(".bulk-delete-controls .stat-inline-summary").textContent();
    assert.equal(text.replace(/[,\s]/g, ""), `已选${selected}/${total}`, "bulk summary must count only the currently loaded local works");
  }
  async function bulkReadOnly(page) {
    assert.deepEqual(runtime.rejectedMutations, [], "selection browsing must never attempt a mutation");
    assert.equal(runtime.posts + runtime.puts, 0);
    assert.equal(await page.evaluate(() => __bulkConfirms), 0, "selection browsing must never open a destructive confirmation");
    assert.deepEqual(await page.evaluate(() => __alerts), []);
  }
  async function verifyPersonBulkLoadedPrefix() {
    const page = await newBulkPage(60, 390), append = deferred();
    runtime.personRead = { ...append, offset: 48 };
    runtime.works[1].missingLocal = true; runtime.works[3].missingLocal = true;
    try {
      await openBulkPerson(page);
      await bulkSummary(page, 0, 46);
      assert(await page.locator(".work-card").count() < 48, "loaded-prefix profile must start before all 48 DTOs are mounted");
      const selector = '.bulk-delete-controls [data-person-bulk-action="all"]';
      const all = page.locator(selector);
      await all.press("Enter");
      await bulkSummary(page, 46, 46);
      assert.equal(await page.locator(".missing-local .bulk-delete-select").count(), 0, "missing-local works must never receive a selection button");
      for (let attempt = 0; attempt < 100 && !runtime.personRead.used; attempt++) {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(20);
      }
      assert.equal(runtime.personRead.used, true, "the real person continuation must request offset 48");
      await page.locator('.work-card[data-work-id="f0047"]').waitFor();
      const oldCard = await page.locator('.work-card[data-work-id="f0000"]').elementHandle();
      const loadedIds = await page.locator(".work-card").evaluateAll(nodes => nodes.map(node => node.dataset.workId));
      assert.equal(loadedIds.length, 48, "the controlled continuation must keep the first complete raw prefix");
      assert.equal(await page.locator(".work-card.bulk-delete-selected").count(), 46, "cards created progressively after select-all must reflect the complete local-prefix selection");
      assert.equal(await page.locator(".work-card.missing-local.bulk-delete-selected").count(), 0, "progressive mounting must keep missing-local works unselected");
      const reply = page.waitForResponse(response => new URL(response.url()).pathname === "/api/people/favorite-person" && new URL(response.url()).searchParams.get("offset") === "48");
      append.release(); await (await reply).finished(); await loadAll(page, 60);
      assert.equal(await oldCard.evaluate(node => node.isConnected && node === document.querySelector('.work-card[data-work-id="f0000"]')), true, "append must preserve the selected original card");
      await bulkSummary(page, 46, 58);
      assert.equal(await page.locator('.work-card[data-work-id="f0059"] .bulk-delete-select').getAttribute("aria-pressed"), "false", "newly appended local works must start unselected");
      const next = await page.locator('.work-card[data-work-id="f0059"] .bulk-delete-select').elementHandle();
      await next.focus(); const reads = runtime.apiCalls.length; await next.press("Enter"); await pendingResponse(page);
      await bulkSummary(page, 47, 58); assert.equal(runtime.apiCalls.length, reads, "selecting an appended card must remain local");
      assert.equal(await next.evaluate(node => node.isConnected && node === document.querySelector('.work-card[data-work-id="f0059"] .bulk-delete-select')), true, "the appended card must keep its original native selection button");
      assert.equal(await next.getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator('.work-card[data-work-id="f0059"]').evaluate(node => node.classList.contains("bulk-delete-selected")), true);
      await page.locator(".bulk-delete-controls").getByRole("button", { name: "退出多选", exact: true }).click();
      await page.locator(".browse-select-works").waitFor();
      assert.equal(await page.locator(".bulk-delete-selected").count(), 0, "leaving bulk mode must clear the selection");
      const normalCard = page.locator('.work-card[data-work-id="f0005"]');
      await normalCard.waitFor();
      assert.equal(await normalCard.locator(".work-card-main").getAttribute("data-playback-work-id"), "f0005", "leaving bulk mode must restore ordinary cover playback intent");
      assert.equal(await normalCard.locator(".work-body").getAttribute("data-playback-work-id"), "f0005", "leaving bulk mode must restore ordinary body playback intent");
      const warmPath = "/api/works/f0005/playback-prewarm", url = page.url();
      assert.equal(runtime.apiCalls.filter(call => call.path === warmPath).length, 0, "normal-prefetch restoration must use a previously unwarmed local work");
      const warmed = page.waitForResponse(response => new URL(response.url()).pathname === warmPath);
      await normalCard.locator(".work-card-main").focus(); await (await warmed).finished(); await pendingResponse(page);
      assert.equal(runtime.apiCalls.filter(call => call.path === warmPath).length, 1, "normal cover focus must still issue one playback prewarm after leaving bulk mode");
      assert.equal(page.url(), url, "focusing a normal cover must prewarm without opening playback");
      await bulkReadOnly(page);
    } finally { append.release(); await page.close(); }
  }
  function filterFixtureMarkerRows(rows, url) {
    if (!runtime.markerMode) return rows;
    const markedOnly = (url.searchParams.get("filter") || "").split(",").includes("localMarkedA")
      || String(url.searchParams.get("q") || "").trim().toUpperCase() === "[A]";
    return markedOnly ? rows.filter(work => runtime.markers.has(work.id)) : rows;
  }
  function fixtureWorkDto(work, markerEnabled, includeFolder = true) {
    const { markerVideoMetadata, ...fields } = work;
    const dto = { ...fields, favorite: runtime.favorites.has(work.id) };
    if (includeFolder) dto.favoriteFolderId = runtime.folderIds.get(work.id) || "default";
    if (!runtime.markerMode) return dto;
    const enabled = markerEnabled ?? runtime.markers.has(work.id), directory = `fixture-${work.id}`;
    const relativePath = `${enabled ? "[A] " : ""}${directory}`;
    return { ...dto, directoryName: directory, relativePath, localMarkers: enabled ? ["A"] : [],
      videos: [{ id: `${work.id}-video`, name: "video.mp4", sourcePath: `${relativePath}/video.mp4`, relativePath: `${relativePath}/video.mp4`,
        progress: { positionMs: 12000, durationMs: 60000 }, ...(markerVideoMetadata || {}) }],
      images: [{ id: `${work.id}-image`, name: "cover.jpg", sourcePath: `${relativePath}/cover.jpg`, relativePath: `${relativePath}/cover.jpg` }],
      infos: [{ id: `${work.id}-info`, name: "info.json", sourcePath: `${relativePath}/info.json`, relativePath: `${relativePath}/info.json` }] };
  }
  async function newMarkerPage(count, width = 1280) {
    const page = await newPage(count, false, width);
    Object.assign(runtime, { markerMode: true, markers: new Set(), markerWrites: [], markerApiCalls: [], rejectedMutations: [], markerMutation: null });
    await page.addInitScript(() => {
      window.__markerConfirms = 0; window.confirm = () => { window.__markerConfirms++; return false; };
    });
    return page;
  }
  function marker(page, id = "f0000") { return page.locator(`.work-card[data-work-id="${id}"] .local-marker-button`); }
  async function waitMarkerResponse(page, action) {
    const response = page.waitForResponse(item => item.request().method() === "POST" && /\/api\/works\/f\d+\/local-marker$/.test(new URL(item.url()).pathname));
    await action(); await (await response).finished(); await pendingResponse(page);
  }
  async function markerSafety(page) {
    assert.deepEqual(runtime.rejectedMutations, [], "marker browsing must reject every unrelated mutation");
    assert.equal(await page.evaluate(() => __markerConfirms), 0, "marker checks must never trigger a destructive confirmation");
    assert(runtime.markerWrites.every(write => write.marker === "A" && typeof write.enabled === "boolean"));
  }
  async function markerFeedback(page, cause) {
    const root = '.work-card[data-work-id="f0000"] .local-marker-error';
    assert.equal(await page.locator(root).count(), 1, "a current marker failure must keep its cause and retry visible");
    const panel = await page.locator(root).elementHandle(), message = await page.locator(`${root} .local-marker-error-message`).elementHandle(), retry = await page.locator(`${root} .local-marker-retry`).elementHandle();
    assert(panel && message && retry); assert.equal(await message.textContent(), cause); assert.equal(await message.getAttribute("role"), "alert");
    assert.deepEqual(await page.evaluate(() => __alerts), [], "local marker recovery must not open a blocking alert");
    return { panel, message, retry };
  }
  async function verifyLocalMarkerNativeRoundtrip() {
    const page = await newMarkerPage(3), pending = deferred(); runtime.markerMutation = pending;
    try {
      await openSearch(page, "small");
      await marker(page).press("Enter"); await pending.requested;
      await page.keyboard.press("Enter"); await page.keyboard.press("Space"); await pendingResponse(page);
      assert.equal(runtime.markerWrites.length, 1, "native repeated activation while busy must issue only one marker write");
      await waitMarkerResponse(page, () => pending.release());
      runtime.markerMutation = null;
      await waitMarkerResponse(page, () => page.keyboard.press("Space"));
      assert.deepEqual(runtime.markerWrites.map(write => write.enabled), [true, false], "the same native marker button must reverse the latest confirmed state");
      assert.deepEqual(await page.evaluate(() => __alerts), []); await markerSafety(page);
    } finally { pending.release(); await page.close(); }
  }
  async function verifyLocalMarkerCurrentFailure() {
    const page = await newMarkerPage(3, 320), pending = deferred(), retrying = deferred();
    const cause = "Synthetic marker write failure";
    runtime.markerMutation = { ...pending, error: cause };
    try {
      await openSearch(page, "small"); await marker(page).focus();
      await page.keyboard.press("Enter"); await pending.requested;
      await waitMarkerResponse(page, () => pending.release());
      const feedback = await markerFeedback(page, cause);
      await feedback.retry.focus(); await pendingResponse(page); runtime.markerMutation = retrying;
      await feedback.retry.press("Enter"); await retrying.requested;
      await feedback.retry.press("Enter"); await feedback.retry.press("Space"); await pendingResponse(page);
      assert.deepEqual(runtime.markerWrites.map(write => write.enabled), [true, true], "a pending native retry must keep its failed explicit intent and suppress repeated activation");
      await waitMarkerResponse(page, () => retrying.release());
      assert.equal(await feedback.panel.evaluate(node => node.isConnected), false, "a valid retry receipt must clear its old failure feedback");
      assert.deepEqual(runtime.markerWrites.map(write => write.enabled), [true, true], "a failed intent must remain explicitly retryable");
      await markerSafety(page);
    } finally { pending.release(); retrying.release(); await page.close(); }
  }
}
function folderDtos(runtime) {
  return (runtime.defaultFolderOnly ? [["default", "默认"]] : [["default", "默认"], ["later", "稍后"]]).map(([id, name]) => ({ id, name,
    count: [...runtime.favorites].filter(workId => (runtime.folderIds.get(workId) || "default") === id).length }));
}
function respond(res, body, type, status = 200) { if (!res.destroyed) { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } }
function json(res, body, status = 200) { respond(res, JSON.stringify(body), "application/json", status); }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const caseOption = process.argv.find(value => value.startsWith("--case="));
  await runFanhaoFavoriteUpdates({ casePattern: caseOption?.slice(7) || "" });
}
