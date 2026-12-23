import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const size = 2 * 1024 ** 3, hash = createHash("sha256").update("neutral equal file fixture").digest("hex");
const differentHash = createHash("sha256").update("neutral different file fixture").digest("hex");
const sourceGroups = Array.from({ length: 21 }, (_, index) => ({
  id: `g${index}`, code: `TEST-${String(index + 1).padStart(3, "0")}`, part: "whole", partLabel: "未标分卷", title: "中性文件比对样本", evidence: "same_code_part", totalBytes: size * 2.5, potentialExtraBytes: size * 1.5,
  files: ["a", "b", "c"].map((suffix, at) => ({ id: `${index}-${suffix}`, workId: `fixture-work-${index}`, videoId: null, codeSource: at === 2 ? "metadata" : "filename", path: `X:\\NeutralFixture\\${"用于验证完整路径换行的中性目录名".repeat(5)}\\TEST-${index + 1}-${suffix}.mp4`, name: `TEST-${String(index + 1).padStart(3, "0")}-${suffix}.mp4`, size: at < 2 ? size : size / 2, modifiedAt: "2026-10-24T01:00:00Z", editionLabels: at === 1 ? ["4K"] : [], resolutionLabel: "", duration: null, isLargest: at < 2, isLongest: false }))
}));
sourceGroups[20].files = Array.from({ length: 70 }, (_, index) => ({ ...sourceGroups[20].files[0], id: `20-${index}`, name: `TEST-021-version-${index}.mp4`, path: `X:\\NeutralFixture\\TEST-021-version-${index}.mp4` }));
sourceGroups[20].totalBytes = size * 70; sourceGroups[20].potentialExtraBytes = size * 69;
sourceGroups[10].files[1].path = "Y:\\OtherFixture\\TEST-011-b.mp4";
sourceGroups[10].files[2].path = sourceGroups[10].files[2].path.toLowerCase().replaceAll("\\", "/");
const summary = { indexedFiles: 200, candidateGroups: 21, candidateFiles: 130, potentialExtraBytes: size * 21 };
const jobs = new Map(), requests = [];
let failList = false, failProbe = true, failResolve = true, failProgress = true, failFolder = true, failCleanup = true;
let sequence = 0;
let heldHashRead = null, heldCleanup = null;
let libraryRefresh, heldRefresh;
let heldGroupResponse = null;
let catalogDrift = null;
function jobFiles(group, status) { return group.files.map((file, at) => ({ id: file.id, status: at === 2 ? "size_distinct" : status, ...(status === "hashed" && at < 2 ? { sha256: hash } : {}) })); }
function snapshot(record) {
  const original = sourceGroups.find((item) => item.id === record.groupId), group = { ...original, files: record.files || original.files }, job = record.job;
  if (job.cancelRequested) return { ...job, status: "cancelled", files: jobFiles(group, "pending"), matches: [], finishedAt: new Date().toISOString() };
  if (record.groupId === "g1") return { ...job, status: "failed", error: "测试读取失败，请检查文件是否可用", files: [{ id: group.files[0].id, status: "unavailable", error: "测试文件不可用" }], finishedAt: new Date().toISOString() };
  if (record.groupId === "g3") return { ...job, status: "complete", progressBytes: job.totalBytes, files: group.files.map((file, at) => ({ id: file.id, status: "hashed", sha256: at ? differentHash : hash })), matches: [{ fileIds: group.files.slice(0, 2).map((file) => file.id), bytes: size }] };
  if (record.groupId === "g5") return { ...job, status: "complete", progressBytes: job.totalBytes, files: [{ id: group.files[0].id, status: "hashed", sha256: hash }, { id: group.files[1].id, status: "same_file", sameAs: group.files[0].id }, { id: group.files[2].id, status: "size_distinct" }], matches: [] };
  if (record.reads >= 2 && !record.holdOpen) return { ...job, status: "complete", progressBytes: job.totalBytes, files: jobFiles(group, "hashed"), matches: [{ fileIds: group.files.slice(0, 2).map((file) => file.id), bytes: size }], finishedAt: new Date().toISOString() };
  return { ...job, progressBytes: size, files: jobFiles(group, "hashing") };
}
async function verifyIndexPreview(browser, address) {
  const tab = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const gate = Promise.withResolvers(), requests = [];
  try {
    await tab.route("**/api/fanhao/duplicates?*", async route => {
      const url = new URL(route.request().url());
      const view = url.searchParams.get("view");
      requests.push(url.searchParams.get("refresh") === "1" ? "full" : view);
      if (view === "index" && requests.length === 1) {
        await route.fulfill({ json: { availabilityPending: true, pendingFiles: 1, summary, total: 21,
          groups: [{ code: "TEST-999", title: "待核对".repeat(50), partLabel: "未标分卷" }] } });
        return;
      }
      await gate.promise;
      await route.fulfill({ json: { offset: 0, summary: { ...summary, candidateGroups: 1 }, total: 1, groups: [sourceGroups[0]] } });
    });
    await tab.goto(address);
    await tab.locator(".index-preview").waitFor();
    assert.match(await tab.locator("#summary").textContent(), /索引预览/);
    assert.match(await tab.locator("#status").textContent(), /核对 1 个/);
    assert.equal(await tab.locator("#groups button, .duplicate-group, .file-card").count(), 0);
    assert.equal(await tab.locator("#cleanup").isDisabled(), true);
    assert.equal(await tab.locator("#openReviewExport").isDisabled(), true);
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await tab.locator(".index-preview").evaluate(row => row.getBoundingClientRect().bottom <= innerHeight), true,
      "the first candidate must be visible before scrolling on a phone");
    await tab.setViewportSize({ width: 360, height: 740 });
    assert.equal(await tab.locator(".index-preview").evaluate(row => row.getBoundingClientRect().bottom <= innerHeight), true);
    const scope = tab.locator(".scope-note");
    await scope.locator("summary").click();
    assert.equal(await scope.locator("p").first().isVisible(), true);
    await scope.locator("summary").click();
    gate.resolve();
    await tab.locator(".duplicate-group").waitFor();
    assert.deepEqual(requests, ["index", "details"], "pending changes need a second request");
    assert.equal(await tab.locator(".index-preview").count(), 0);
    assert.equal(await tab.locator("#cleanup").isDisabled(), false);
    assert.doesNotMatch(await tab.locator("#summary").textContent(), /索引预览/);
    assert.equal(await tab.locator("#openReviewExport").isDisabled(), false);
    await tab.reload();
    await tab.locator(".duplicate-group").waitFor();
    assert.deepEqual(requests, ["index", "details", "index"], "no verification request for an unchanged index");
    await tab.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await tab.locator(".duplicate-group").waitFor();
    assert.deepEqual(requests, ["index", "details", "index", "index"], "returning to a saved page asks the server for changes");
    await tab.locator("#refresh").click();
    await tab.locator(".duplicate-group").waitFor();
    assert.deepEqual(requests, ["index", "details", "index", "index", "full"]);
  } finally { gate.resolve(); await tab.close(); }
}
async function verifyCatalogRecovery(browser, address) {
  const tab = await browser.newPage();
  try {
    await tab.clock.install();
    await tab.addInitScript(group => {
      const fetch = window.fetch;
      const reads = window.reads = [];
      window.fetch = async (path, options) => {
        const url = new URL(path, location.href);
        if (url.pathname !== "/api/fanhao/duplicates") return fetch(path, options);
        const offset = Number(url.searchParams.get("offset"));
        const read = { offset, signal: options.signal, method: options.method || "GET" };
        reads.push(read);
        // Ignore AbortSignal to exercise both the deadline and late body disposal.
        const total = offset || reads.length <= 2 ? 301 : 1;
        const groups = Array.from({ length: Math.min(50, total - offset) }, (_, i) => ({
          ...group, id: total === 1 ? "restored" : "late-" + (offset + i)
        }));
        return { ok: true, status: 200, headers: new Headers(), async json() {
          if (reads.length === 1 || offset > 0) await new Promise(resolve => { read.release = resolve; });
          return { total, offset, groups, summary: { candidateGroups: total } };
        } };
      };
    }, sourceGroups[0]);
    await tab.goto(address);
    const retry = tab.locator("#retry");
    for (const expected of [[0], [0, 0, 50, 100, 150, 200]]) {
      await tab.waitForFunction(count => window.reads.length === count && Boolean(window.reads.at(-1)?.release), expected.length);
      if (expected.length > 1) {
        assert.equal(await tab.locator("#summary").isVisible(), true, "show the first page's totals while other batches are pending");
        assert.match(await tab.locator("#resultCount").textContent(), /50 \/ 301/);
        assert.equal(await tab.locator(".duplicate-group").count(), 0, "never offer actions on an unverified partial catalog");
        assert.equal(await tab.locator("#openReviewExport").isDisabled(), true);
      }
      await tab.clock.fastForward(60_001);
      assert.equal(await tab.locator("#summary").isVisible(), false, "discard totals from an incomplete read");
      assert.equal(await retry.isVisible(), true, "a stalled candidate batch must release the search controls");
      assert.match(await tab.locator("#status").textContent(), /超时/);
      assert.equal(await tab.locator("#search").isEnabled(), true);
      assert.equal(await tab.locator("#openReviewExport").isDisabled(), true);
      assert.deepEqual(await tab.evaluate(() => reads.map(read => read.offset)), expected);
      assert.equal(await tab.evaluate(() => reads.every(read => read.signal.aborted)), true);
      await retry.click();
    }
    await tab.locator('[data-group-id="restored"]').waitFor();
    await tab.evaluate(async () => {
      for (const read of reads) read.release?.();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    assert.deepEqual(await tab.evaluate(() => reads.map(read => [read.method, read.offset])),
      [0, 0, 50, 100, 150, 200, 0].map(offset => ["GET", offset]), "a timed-out batch cannot start any more pages");
    assert.equal(await tab.locator(".duplicate-group").count(), 1);
    assert.equal(await tab.locator('[data-group-id="restored"]').isVisible(), true);
    console.log("PASS duplicate list releases stalled first and concurrent batches, retries only GET and discards late pages");
  } finally { await tab.close(); }
}

async function verifyProgressRecovery(browser, address) {
  const tab = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await tab.clock.install();
    await tab.addInitScript(group => {
      const signature = JSON.stringify(group.files.map(file => JSON.stringify([file.path, file.size, file.modifiedAt])).sort());
      sessionStorage.setItem("fanhao.duplicates.jobs.v1", JSON.stringify({ g0: { id: "saved", signature } }));
      const fetch = window.fetch;
      const reads = window.polls = [];
      window.fetch = async (path, options) => {
        if (!String(path).startsWith("/api/fanhao/duplicates/check")) return fetch(path, options);
        const read = { path, method: options.method || "GET", signal: options.signal };
        const index = reads.push(read);
        const job = { id: "saved", groupId: "g0", status: "complete", files: [], matches: [] };
        if (index === 2) job.id = "different-job";
        if (index === 3) job.groupId = "different-group";
        if (index === 4) job.status = "running";
        job.files = [{ id: "0-c", status: "hashed", sha256: "d".repeat(64) }];
        return { ok: true, status: 200, headers: new Headers(), async json() {
          if (index === 1 || index === 5) {
            await new Promise(resolve => { read.release = resolve; });
            job.status = "failed";
          }
          return { job };
        } };
      };
    }, sourceGroups[0]);
    await tab.goto(address + "?q=TEST-001");
    const retry = tab.getByRole("button", { name: "重试读取进度" });
    const strip = tab.locator(".file-comparison");
    const lastCard = strip.locator('[data-file-id="0-c"]');
    for (const count of [1, 5]) {
      await tab.waitForFunction(n => polls.length === n && Boolean(polls.at(-1).release), count);
      await tab.clock.fastForward(15_001);
      if (count === 5) {
        await lastCard.getByRole("button", { name: "保留", exact: true }).click();
      }
      assert.equal(await retry.isVisible(), true, "a stalled saved or active progress read must offer a read-only retry");
      assert.match(await tab.locator(".group-error").textContent(), /超时/);
      assert.equal(await tab.evaluate(() => polls.at(-1).signal.aborted), true);
      if (count === 1) {
        for (const index of [2, 3]) {
          await retry.click();
          await tab.waitForFunction(n => polls.length === n, index);
          assert.match(await tab.locator(".group-error").textContent(), /不匹配/);
          assert.equal(await tab.locator(".hash-panel").count(), 0, "foreign job status cannot replace a saved check");
        }
      }
      await retry.click();
      if (count === 1) await tab.getByRole("button", { name: "取消校验" }).waitFor();
    }
    await tab.getByText("本次校验已完成", { exact: true }).waitFor();
    await tab.evaluate(() => polls.forEach(read => read.release?.()));
    await tab.clock.fastForward(5_000);
    assert.deepEqual(await tab.evaluate(() => polls.map(({ path, method }) => [path, method])),
      Array(6).fill(["/api/fanhao/duplicates/checks/saved", "GET"]));
    assert.equal(await tab.getByText("本次校验已完成", { exact: true }).isVisible(), true);
    assert.equal(await retry.count(), 0);
    await lastCard.getByRole("button", { name: "加入重点对比" }).click();
    assert.equal(await strip.locator(".file-card").first().getAttribute("data-file-id"), "0-c");
    console.log("PASS duplicate check progress recovery for saved and active jobs, mismatched replies and late failure");
  } finally { await tab.close(); }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture");
  let body = null;
  if (req.method === "POST") { let raw = ""; for await (const chunk of req) raw += chunk; body = raw ? JSON.parse(raw) : {}; }
  requests.push({ url, method: req.method, body });
  if (url.pathname.startsWith("/api/")) {
    let payload = {}, status = 200;
    if (url.pathname === "/api/fanhao/duplicates") {
      const query = (url.searchParams.get("q") || "").toLowerCase(), offset = Number(url.searchParams.get("offset")) || 0, limit = Number(url.searchParams.get("limit")) || 20;
      const drift = query === "index-drift" ? catalogDrift : null;
      const newer = drift && (drift.settled || offset > 0);
      const selected = drift ? newer ? drift.current : drift.before : sourceGroups.filter((group) =>
        `${group.code} ${group.title} ${group.files.map((file) => file.path).join(" ")}`.toLowerCase().includes(query));
      payload = failList ? { error: "候选索引读取测试失败" } : { summary, total: selected.length, offset, libraryRefresh, hasMore: offset + limit < selected.length,
        groups: selected.slice(offset, offset + limit), ...(drift?.versioned ? { catalogRevision: newer ? "current-fixture-index" : "older-fixture-index" } : {}) };
      status = failList ? 503 : 200;
    } else if (url.pathname === "/api/open-folder") {
      if (failFolder) { failFolder = false; status = 400; payload = { error: "测试文件夹暂不可用" }; }
      else payload = { ok: true };
    } else if (url.pathname.endsWith("/cleanup")) {
      if (heldCleanup) {
        const gate = heldCleanup;
        heldCleanup = null;
        gate.arrived.resolve();
        await gate.release.promise;
      }
      if (failCleanup) { failCleanup = false; status = 503; payload = { error: "索引清理测试失败" }; }
      else if (libraryRefresh?.pending) payload = { removedFileIds: ["1"], removedLocalWorkIds: [], libraryRefresh,
        warnings: [{ code: "DUPLICATE_REFRESH_PENDING", error: "馆藏刷新尚未确认。" }], uncertainFiles: 0 };
      else payload = { removedFileIds: [], removedLocalWorkIds: [], warnings: [], uncertainFiles: 0 };
    } else if (url.pathname === "/api/fanhao/duplicates/refresh") {
      if (heldRefresh) {
        heldRefresh.arrived.resolve();
        await heldRefresh.release.promise;
        heldRefresh = null;
      }
      payload = { libraryRefresh };
    } else if (url.pathname.endsWith("/recheck")) {
      const group = structuredClone(sourceGroups.find(item => item.id === body.groupId));
      const removed = group.files.splice(1); payload = { group, missingFileIds: removed.map(file => file.id), warnings: [] };
      if (libraryRefresh?.pending) {
        payload.warnings.push({ code: "DUPLICATE_REFRESH_PENDING", error: "馆藏刷新尚未确认。" });
        payload.cleanup = { removedFileIds: payload.missingFileIds, removedLocalWorkIds: [], libraryRefresh };
      }
    } else if (url.pathname.endsWith("/probe")) {
      await new Promise((resolve) => setTimeout(resolve, 130));
      if (failProbe && body.groupId === "g0") { payload = { error: "媒体参数读取测试失败" }; status = 503; failProbe = false; }
      else { const group = structuredClone(sourceGroups.find((item) => item.id === body.groupId)); group.files.forEach((file, index) => { if (body.fileIds && !body.fileIds.includes(file.id)) return; file.duration = index === 1 ? 3700 : 3600; file.resolutionLabel = index === 1 ? "3840×2160" : "1920×1080"; file.isLongest = index === 1; }); payload = { group }; }
    } else if (url.pathname.endsWith("/resolve")) {
      if (failResolve) { payload = { error: "预览文件已失效，请重试" }; status = 404; failResolve = false; }
      else payload = { url: `/player.html?workId=fixture-work&videoId=${encodeURIComponent(body.fileId)}` };
    } else if (url.pathname.endsWith("/check")) {
      const original = sourceGroups.find((item) => item.id === body.groupId), group = { ...original, files: body.fileIds ? original.files.filter((file) => body.fileIds.includes(file.id)) : original.files };
      const job = { id: `job-${++sequence}`, status: "running", progressBytes: 0, totalBytes: size * 2, files: jobFiles(group, "pending"), matches: [], startedAt: new Date().toISOString(), cancelRequested: false };
      jobs.set(job.id, { groupId: group.id, files: group.files, reads: 0, holdOpen: group.id === "g4", job }); payload = { job };
    } else if (url.pathname.includes("/checks/")) {
      const id = url.pathname.split("/")[5], record = jobs.get(id);
      if (!record) { status = 404; payload = { error: "校验任务已失效" }; }
      else if (url.pathname.endsWith("/cancel")) { record.job.cancelRequested = true; payload = { job: { ...record.job } }; }
      else if (record.groupId === "g4" && failProgress) { failProgress = false; status = 503; payload = { error: "测试进度暂不可读" }; }
      else {
        record.reads++;
        record.job = snapshot(record);
        payload = { job: record.job };
        if (heldHashRead?.groupId === record.groupId) {
          const gate = heldHashRead;
          heldHashRead = null;
          gate.arrived.resolve();
          await gate.release.promise;
        }
      }
    }
    if (heldGroupResponse?.pathname === url.pathname && heldGroupResponse.groupId === body?.groupId) {
      const gate = heldGroupResponse;
      heldGroupResponse = null;
      gate.arrived.resolve();
      await gate.release.promise;
    }
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(payload)); return;
  }
  if (url.pathname === "/player.html" || url.pathname === "/blank") { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<!doctype html><html><body><p>Neutral fixture</p></body></html>"); return; }
  const pathname = url.pathname === "/fanhao/duplicates" ? "/modules/fanhao/duplicates/index.html" : url.pathname;
  const target = path.resolve(root, `.${pathname}`);
  if (!target.startsWith(`${path.resolve(root)}${path.sep}`) || !fs.statSync(target, { throwIfNoEntry: false })?.isFile()) { res.writeHead(404); res.end(); return; }
  const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(target)] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }); fs.createReadStream(target).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  const executablePath = process.env.FANHAO_CHROME_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].find((candidate) => fs.existsSync(candidate));
  assert(executablePath, "a Chromium browser is required");
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [], remoteImages = []; page.on("pageerror", (error) => errors.push(error.message)); page.on("request", (request) => { if (request.resourceType() === "image") remoteImages.push(request.url()); });
  const address = `http://127.0.0.1:${server.address().port}/fanhao/duplicates`;
  await verifyIndexPreview(browser, address);
  await verifyCatalogRecovery(browser, address);
  await verifyProgressRecovery(browser, address);
  const screenshotIndex = process.argv.indexOf("--screenshots"), screenshotDir = screenshotIndex >= 0 ? path.resolve(process.argv[screenshotIndex + 1]) : null;
  if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });
  const group = (id) => page.locator(`.duplicate-group[data-group-id="${id}"]`);
  const exportDialog = page.getByRole("dialog", { name: "导出审阅清单" });
  const openExport = () => page.getByRole("button", { name: "导出审阅清单", exact: true }).click();
  async function waitForRestoredChecks() {
    // Rows mount before their saved checks load. Count all export requests only after those checks are terminal.
    const ids = await page.locator(".duplicate-group").evaluateAll(rows => {
      const saved = JSON.parse(sessionStorage.getItem("fanhao.duplicates.jobs.v1") || "{}");
      return rows.map(row => row.dataset.groupId).filter(id => saved[id]);
    });
    for (const id of ids) await group(id).getByRole("button", { name: "重新校验文件内容", exact: true }).waitFor();
  }
  async function exportCsv(includePaths = false) {
    assert.equal(await exportDialog.getByLabel("包含完整路径").isChecked(), false);
    if (includePaths) await exportDialog.getByLabel("包含完整路径").check();
    const pending = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "下载 CSV" }).click();
    const download = await pending;
    assert.match(download.suggestedFilename(), /^FanHao-重复文件审阅清单-\d{4}-\d{2}-\d{2}\.csv$/);
    return fs.readFileSync(await download.path(), "utf8");
  }
  async function search(code, id) { await page.getByRole("searchbox", { name: "搜索候选" }).fill(code); await page.getByRole("button", { name: "搜索", exact: true }).click(); await group(id).waitFor(); }
  async function start(id) { await group(id).getByRole("button", { name: "校验文件内容", exact: true }).click(); await group(id).getByRole("progressbar", { name: "文件内容校验进度" }).waitFor(); }
  const refreshGroup = async id => {
    await page.getByRole("button", { name: "重新读取索引", exact: true }).click();
    await group(id).waitFor();
  };
  const assertStaleCheck = async id => {
    const row = group(id);
    await row.getByText("文件索引已更新，请重新校验文件内容。", { exact: true }).waitFor();
    assert.equal(await row.locator(".verified, .file-hash-state details").count(), 0, "old hashes must not appear on changed files");
  };
  const pollCount = (id) => requests.filter(({ url, method }) => method === "GET" && url.pathname === `/api/fanhao/duplicates/checks/${id}`).length;

  const beforeDrift = [...sourceGroups, ...Array.from({ length: 40 }, (_, index) => ({ ...sourceGroups[0], id: `drift-${index}` }))];
  const replacement = { ...sourceGroups[0], id: "changed-fixture-index", code: "INDEX-NEW", totalBytes: sourceGroups[20].totalBytes + size };
  for (const { name, current, firstId, versioned = false, sameQueryRetry = false } of [
    { name: "same-count revision change", current: [...beforeDrift.slice(1), replacement], firstId: replacement.id, versioned: true },
    { name: "legacy total change", current: beforeDrift.slice(1), firstId: "g20", sameQueryRetry: true },
    { name: "legacy offset overlap", current: [replacement, ...beforeDrift.slice(0, -1)], firstId: replacement.id }
  ]) {
    catalogDrift = { before: beforeDrift, current, versioned, settled: false };
    const isDriftRead = url => url.pathname === "/api/fanhao/duplicates" && url.searchParams.get("q") === "INDEX-DRIFT";
    const laterPage = page.waitForResponse(response => {
      const url = new URL(response.url());
      return isDriftRead(url) && url.searchParams.get("offset") === "50";
    });
    await page.goto(`${address}?q=INDEX-DRIFT`);
    await (await laterPage).finished();
    await page.waitForFunction(() => !document.querySelector("#search").disabled);
    assert.equal(await page.locator("#status").textContent(), "候选索引已变化，请重新读取候选。",
      `${name} must refuse a mixed catalog`);
    assert.equal(await page.locator(".duplicate-group").count(), 0);
    assert.equal(await page.getByRole("button", { name: "导出审阅清单", exact: true }).isDisabled(), true);
    const retryReads = requests.length;
    catalogDrift.settled = true;
    await page.getByRole("button", { name: "重新读取候选", exact: true }).click();
    await group(firstId).waitFor();
    assert.deepEqual(requests.slice(retryReads).filter(({ url }) => isDriftRead(url))
      .map(({ url }) => [url.searchParams.get("offset"), url.searchParams.get("refresh")]), [["0", "1"], ["50", null]]);
    if (versioned) {
      const previous = page.getByRole("button", { name: "上一页", exact: true });
      await page.getByRole("button", { name: "下一页", exact: true }).click();
      catalogDrift.settled = false;
      await page.getByRole("button", { name: "重新读取索引", exact: true }).click();
      await page.locator("#status.error").waitFor();
      assert.equal(await previous.isDisabled(), true, "rejected refresh must not expose the pre-refresh browse snapshot");
      assert.equal(await page.getByRole("button", { name: "逐组审阅", exact: true }).isDisabled(), true);
      catalogDrift.settled = true;
      await page.getByRole("button", { name: "重新读取候选", exact: true }).click();
      await page.getByRole("button", { name: "上一页", exact: true, disabled: false }).waitFor();
    }
    if (sameQueryRetry) {
      catalogDrift.settled = false;
      await page.getByRole("button", { name: "重新读取索引", exact: true }).click();
      await page.locator("#status.error").waitFor();
      catalogDrift.settled = true;
      const sameQueryReads = requests.length;
      await page.getByRole("button", { name: "搜索", exact: true }).click();
      await group(firstId).waitFor();
      assert.deepEqual(requests.slice(sameQueryReads).filter(({ url }) => isDriftRead(url))
        .map(({ url }) => url.searchParams.get("offset")), ["0", "50"], "resubmission must not restore the cache from before the failed refresh");
    }
    catalogDrift = null;
  }
  console.log("PASS duplicate metadata pagination rejects same-count index changes and legacy count or overlap drift before retrying a complete catalog");

  await page.goto(`http://127.0.0.1:${server.address().port}/blank`);
  await page.evaluate(file => {
    localStorage.setItem("fanhao.duplicates.references.v1", JSON.stringify({ g6: "6-b" }));
    localStorage.setItem("fanhao.duplicates.reviews.v1", JSON.stringify({ [JSON.stringify(["g9", file.id])]: { status: "ignore", fingerprint: JSON.stringify([file.path, Number(file.size), file.modifiedAt]) } }));
  }, sourceGroups[9].files[0]);
  await page.goto(address); await group("g0").waitFor();
  assert.equal(await group("g6").locator(".reference").count(), 1, "previous keep references migrate without losing choices");
  await group("g6").getByRole("button", { name: "取消保留", exact: true }).click();
  await page.reload(); await group("g0").waitFor();
  assert.equal(await group("g6").locator(".reference").count(), 0, "cancelled legacy choices must not reappear after reload");
  assert.equal(await group("g9").locator(".file-card.ignored").count(), 1, "old individual ignore decisions remain recoverable");
  await group("g9").getByRole("button", { name: "恢复旧版文件标记", exact: true }).click();
  assert.equal(await group("g9").locator(".file-card.ignored").count(), 0);
  await openExport();
  assert.equal(await exportDialog.getByRole("button", { name: "下载 CSV" }).isDisabled(), true);
  await exportDialog.getByRole("button", { name: "关闭导出清单" }).click();
  assert.equal(await page.locator(".duplicate-group").count(), 20);
  assert.equal(await page.locator(".duplicate-group").first().getAttribute("data-group-id"), "g20", "the largest total group moves ahead of earlier API batches");
  assert.equal(await page.locator('.duplicate-group .group-code-row .verified').count(), 0, "candidate grouping must not claim byte identity");
  await group("g0").getByRole("button", { name: "忽略本组", exact: true }).click();
  assert.equal(await group("g0").count(), 0, "an ignored group moves beyond pending groups on later pages");
  assert.equal(await page.locator(".duplicate-group").first().getAttribute("data-group-id"), "g20");
  assert.equal(await group("g19").count(), 1, "the next pending group fills the page immediately");
  await page.reload(); await group("g1").waitFor();
  assert.equal(await group("g0").count(), 0, "refresh keeps ignored groups at the global end");
  await page.getByRole("button", { name: "下一页", exact: true }).click(); await group("g0").waitFor();
  assert.equal(await page.locator(".duplicate-group").count(), 1);
  await group("g0").getByRole("button", { name: "恢复本组比对", exact: true }).click(); await group("g19").waitFor();
  await page.getByRole("button", { name: "上一页", exact: true }).click(); await group("g0").waitFor();
  assert.equal(await page.locator(".duplicate-group").first().getAttribute("data-group-id"), "g20", "restored groups remain behind larger pending groups");
  await page.getByRole("button", { name: "下一页", exact: true }).click(); await group("g19").waitFor();
  assert.equal(await page.locator(".duplicate-group").count(), 1);
  await search("TEST-021", "g20");
  assert.equal(await group("g20").locator(".file-card").count(), 6, "large groups initially render only six files");
  assert(await group("g20").getByRole("button", { name: "读取媒体参数", exact: true }).isDisabled());
  assert(await group("g20").getByRole("button", { name: "校验文件内容", exact: true }).isDisabled());
  assert.match(await group("g20").locator(".compare-message").innerText(), /超过 64 份，请先选择两份/);
  await group("g20").getByRole("button", { name: "展开其余 64 份", exact: true }).click();
  assert.equal(await group("g20").locator(".file-card").count(), 12, "expansion appends one bounded batch rather than the entire group");
  await group("g20").locator('[data-file-id="20-1"]').getByRole("button", { name: "加入重点对比", exact: true }).click();
  await group("g20").locator('[data-file-id="20-8"]').getByRole("button", { name: "加入重点对比", exact: true }).click();
  assert.deepEqual(await group("g20").locator(".file-card").evaluateAll((nodes) => nodes.slice(0, 2).map((node) => node.dataset.fileId)), ["20-1", "20-8"], "chosen files move first while retaining their source order");
  await group("g20").getByRole("button", { name: "读取媒体参数", exact: true }).click(); await group("g20").getByText("3840×2160", { exact: true }).waitFor();
  assert.deepEqual(requests.findLast(({ url, body }) => url.pathname.endsWith("/probe") && body.groupId === "g20").body.fileIds, ["20-1", "20-8"]);
  await start("g20"); await group("g20").locator(".group-code-row .verified").waitFor();
  assert.deepEqual(requests.findLast(({ url, body }) => url.pathname.endsWith("/check") && body.groupId === "g20").body.fileIds, ["20-1", "20-8"]);
  assert.match(await group("g20").locator(".hash-detail").innerText(), /本次范围 2 \/ 70 份，其余文件未纳入本次校验/);
  await group("g20").locator('[data-file-id="20-0"]').getByRole("button", { name: "保留", exact: true }).click();
  await openExport();
  await exportDialog.getByText(/1 个已标记组、70 份文件/).waitFor();
  const verifiedReport = await exportCsv();
  assert.equal(verifiedReport.startsWith("\ufeff"), true);
  assert.equal(verifiedReport.split("本次校验内容一致 #1").length - 1, 2);
  assert.equal(verifiedReport.split("\r\n").length, 72);
  assert.doesNotMatch(verifiedReport, /完整路径|NeutralFixture/);
  sourceGroups[20].files[1].modifiedAt = "2026-10-25T01:00:00Z";
  await refreshGroup("g20");
  await assertStaleCheck("g20");
  await openExport();
  assert.doesNotMatch(await exportCsv(), /本次校验内容一致/);
  await group("g20").getByRole("button", { name: "重新校验文件内容", exact: true }).click();
  await group("g20").locator(".group-code-row .verified").waitFor();
  await page.reload();
  await group("g20").locator(".group-code-row .verified").waitFor();
  await group("g20").getByRole("button", { name: "展开其余 64 份", exact: true }).click();
  assert.equal(await group("g20").locator(".file-badges .verified").count(), 2, "unchanged reload restores the new check's evidence");
  await openExport();
  assert.equal((await exportCsv()).split("本次校验内容一致 #1").length - 1, 2);

  const unavailableFile = sourceGroups[20].files[1];
  unavailableFile.availabilityStatus = "unknown";
  unavailableFile.availabilityError = "Synthetic unavailable file";
  await refreshGroup("g20");
  await group("g20").getByText("Synthetic unavailable file", { exact: true }).waitFor();
  assert.equal(await group("g20").locator(".verified").count(), 0, "unavailable files cannot form a verified match");
  assert.equal(await group("g20").locator('[data-file-id="20-1"] .file-hash-state details').count(), 0);
  await openExport();
  assert.doesNotMatch(await exportCsv(), /本次校验内容一致/);
  delete unavailableFile.availabilityStatus;
  delete unavailableFile.availabilityError;
  await refreshGroup("g20");
  await group("g20").locator(".group-code-row .verified").waitFor();

  const legacyJob = await page.evaluate(() => {
    const key = "fanhao.duplicates.jobs.v1";
    const saved = JSON.parse(sessionStorage.getItem(key));
    saved.g20 = saved.g20.id;
    sessionStorage.setItem(key, JSON.stringify(saved));
    return saved.g20;
  });
  const legacyPolls = pollCount(legacyJob);
  await page.reload();
  await group("g20").getByText("校验记录缺少文件版本信息，请重新校验文件内容。", { exact: true }).waitFor();
  assert.equal(pollCount(legacyJob), legacyPolls + 1, "legacy job IDs may still restore status");
  assert.equal(await group("g20").locator(".verified, .file-hash-state details").count(), 0);
  await openExport();
  assert.doesNotMatch(await exportCsv(), /本次校验内容一致/, "current catalog metadata cannot validate a legacy job ID");
  await group("g20").locator('[data-file-id="20-0"]').getByRole("button", { name: "取消保留", exact: true }).click();

  await search("TEST-015", "g14");
  const gate = { groupId: "g14", arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  heldHashRead = gate;
  try {
    await start("g14");
    await gate.arrived.promise;
    sourceGroups[14].files[1].modifiedAt = "2026-10-25T01:00:00Z";
    await refreshGroup("g14");
    await assertStaleCheck("g14");
    await group("g14").getByRole("button", { name: "取消校验", exact: true }).waitFor();
  } finally { gate.release.resolve(); }
  await group("g14").getByRole("button", { name: "重新校验文件内容", exact: true }).waitFor();
  await assertStaleCheck("g14");
  await group("g14").locator('[data-file-id="14-a"]').getByRole("button", { name: "保留", exact: true }).click();
  await openExport();
  assert.doesNotMatch(await exportCsv(), /本次校验内容一致/, "completion after refresh cannot rebind an old job to the new files");
  await page.reload();
  await assertStaleCheck("g14");
  await group("g14").locator('[data-file-id="14-a"]').getByRole("button", { name: "取消保留", exact: true }).click();

  for (const [index, operation, label] of [[12, "probe", "读取媒体参数"], [13, "recheck", "检查文件是否还在"]]) {
    const fixture = sourceGroups[index];
    await search(fixture.code, fixture.id);
    if (operation === "probe") {
      await start(fixture.id);
      await group(fixture.id).locator(".group-code-row .verified").waitFor();
    }
    const gate = { pathname: `/api/fanhao/duplicates/${operation}`, groupId: fixture.id,
      arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    heldGroupResponse = gate;
    const action = group(fixture.id).getByRole("button", { name: label, exact: true });
    const warning = group(fixture.id).getByText("文件现在不可读", { exact: true });
    const file = fixture.files[1];
    try {
      await action.click();
      await gate.arrived.promise;
      Object.assign(file, { availabilityStatus: "unknown", availabilityError: "文件现在不可读" });
      await refreshGroup(fixture.id);
      await warning.waitFor();
      assert.equal(await group(fixture.id).locator(".verified").count(), 0);
      gate.release.resolve();
      await action.waitFor();
      assert.equal(await warning.count(), 1, `a delayed ${operation} must not replace the current file availability`);
      assert.equal(await group(fixture.id).locator(".file-card").count(), 3);
      assert.equal(await group(fixture.id).locator(".verified").count(), 0, "an old group response must not revive hash evidence");
    } finally {
      gate.release.resolve();
      delete file.availabilityStatus;
      delete file.availabilityError;
    }
  }

  await search("TEST-001", "g0"); assert.equal(await page.locator(".duplicate-group").count(), 1);
  assert.equal(await group("g0").getByText("番号来自作品资料", { exact: true }).count(), 1, "metadata fallback codes remain visible for manual review");
  await group("g0").getByRole("button", { name: "加入重点对比", exact: true }).nth(0).click();
  await group("g0").getByRole("button", { name: "加入重点对比", exact: true }).nth(0).click();
  assert.equal(await group("g0").locator(".file-card.comparing").count(), 2);
  assert.equal(await group("g0").getByRole("button", { name: "加入重点对比", exact: true }).isDisabled(), true);
  await group("g0").getByRole("button", { name: "保留", exact: true }).nth(1).click();
  assert.match(await group("g0").locator(".file-card.reference").innerText(), /已标记保留/);
  await page.reload(); await group("g0").waitFor(); assert.equal(await group("g0").locator(".file-card.reference").count(), 1);
  await search("TEST-001", "g0");
  await group("g0").getByRole("button", { name: "读取媒体参数", exact: true }).dblclick();
  await group("g0").getByText("媒体参数读取测试失败", { exact: true }).waitFor();
  assert.equal(requests.filter(({ url, body }) => url.pathname.endsWith("/probe") && body.groupId === "g0").length, 1, "a pending probe must not submit twice");
  await group("g0").getByRole("button", { name: "读取媒体参数", exact: true }).click(); await group("g0").getByText("3840×2160", { exact: true }).waitFor();
  assert.equal(await group("g0").getByText("媒体参数读取测试失败", { exact: true }).count(), 0, "successful actions clear stale errors");
  const failedPopup = page.waitForEvent("popup"); await group("g0").getByRole("button", { name: "播放预览", exact: true }).first().click(); const failedWindow = await failedPopup;
  await group("g0").getByText("预览文件已失效，请重试", { exact: true }).waitFor(); await failedWindow.close().catch(() => {});
  const preview = page.waitForEvent("popup"); await group("g0").getByRole("button", { name: "播放预览", exact: true }).first().click(); const window = await preview; await window.waitForURL(/player\.html\?workId=fixture-work&videoId=0-a/); await window.close();
  assert.equal(await group("g0").getByText("预览文件已失效，请重试", { exact: true }).count(), 0);
  await group("g0").getByRole("button", { name: "打开文件夹", exact: true }).first().click();
  await group("g0").getByText("测试文件夹暂不可用", { exact: true }).waitFor();
  await group("g0").getByRole("button", { name: "打开文件夹", exact: true }).first().click();
  await group("g0").getByText(/已请求在运行 FanHao 的电脑上打开所在文件夹/).waitFor();
  failFolder = true;
  await group("g0").getByRole("button", { name: "打开文件夹", exact: true }).click();
  await group("g0").getByText("测试文件夹暂不可用", { exact: true }).waitFor();
  assert.equal(await group("g0").getByText(/已请求在运行 FanHao 的电脑上打开所在文件夹/).count(), 0, "a failed open must clear the previous success message");
  assert.equal(await group("g0").locator(".group-actions").getByRole("button", { name: "打开文件夹", exact: true }).count(), 1);
  assert.equal(await group("g0").locator(".file-card").getByRole("button", { name: "打开文件夹", exact: true }).count(), 0, "folder actions belong to the whole record");
  assert.deepEqual(requests.findLast(({ url }) => url.pathname === "/api/open-folder").body, { sourcePath: sourceGroups[0].files[0].path.replace(/[\\/][^\\/]*$/, "") });
  await search("TEST-011", "g10");
  const opensBeforeChoice = requests.filter(({ url }) => url.pathname === "/api/open-folder").length;
  await group("g10").getByRole("button", { name: "打开文件夹", exact: true }).click();
  await group("g10").getByRole("region", { name: "本组文件夹", exact: true }).waitFor();
  assert.equal(await group("g10").locator(".folder-choice").count(), 2, "Windows directory aliases and case variants must be deduplicated");
  assert.equal(requests.filter(({ url }) => url.pathname === "/api/open-folder").length, opensBeforeChoice, "multiple directories require a deliberate choice");
  await group("g10").locator(".folder-choice").nth(1).getByRole("button", { name: "打开此文件夹", exact: true }).click();
  await group("g10").getByText(/已请求在运行 FanHao 的电脑上打开所在文件夹/).waitFor();
  assert.deepEqual(requests.findLast(({ url }) => url.pathname === "/api/open-folder").body, { sourcePath: "Y:\\OtherFixture" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await search("TEST-008", "g7");
  const reviewed = () => group("g7").locator('[data-file-id="7-a"]');
  await reviewed().getByRole("button", { name: "保留", exact: true }).click();
  await group("g7").locator('[data-file-id="7-b"]').getByRole("button", { name: "保留", exact: true }).click();
  assert.equal(await group("g7").locator(".reference").count(), 2, "different editions may both be kept");
  assert.equal(await group("g7").locator(".file-card").getByRole("button", { name: "忽略", exact: true }).count(), 0, "ignore decisions belong to the whole record");
  const postsBeforeIgnore = requests.filter(({ method }) => method === "POST").length;
  await group("g7").getByRole("button", { name: "忽略本组", exact: true }).click();
  assert.equal(await group("g7").locator(".file-card").count(), 0, "ignoring a record collapses all of its files");
  assert(await group("g7").getByRole("button", { name: "校验文件内容", exact: true }).isDisabled());
  assert(await group("g7").getByRole("button", { name: "读取媒体参数", exact: true }).isDisabled());
  assert.equal(requests.filter(({ method }) => method === "POST").length, postsBeforeIgnore, "ignore does not mutate media or start work");
  await page.goto(address); await group("g0").waitFor();
  await page.getByRole("button", { name: "下一页", exact: true }).click(); await group("g7").waitFor();
  assert.equal(await group("g7").getByText("已忽略本组", { exact: true }).count(), 1);
  await group("g7").getByRole("button", { name: "恢复本组比对", exact: true }).click();
  await search("TEST-008", "g7");
  assert.equal(await group("g7").locator(".file-card").count(), 3);
  assert.equal(await group("g7").locator(".reference").count(), 2, "group ignore must preserve individual keep choices");
  assert.equal(await group("g7").getByRole("button", { name: "校验文件内容", exact: true }).isDisabled(), false);
  await group("g7").getByRole("button", { name: "忽略本组", exact: true }).click();
  sourceGroups[7].files[1].modifiedAt = "2026-10-24T02:00:00Z";
  await page.reload(); await group("g7").waitFor();
  assert.equal(await group("g7").getByText("已忽略本组", { exact: true }).count(), 0, "changed group identities must not inherit an old ignore decision");
  assert.equal(await group("g7").locator(".file-card").count(), 3);
  assert.equal(await group("g7").locator(".reference").count(), 1, "individual decisions also expire when that file changes");
  await search("TEST-009", "g8");
  libraryRefresh = { state: "pending", pending: true, revision: 6, reference: "清理了 2 条失效文件索引、0 条目录索引" };
  await group("g8").getByRole("button", { name: "检查文件是否还在", exact: true }).click();
  await group("g8").getByText(/已移除 2 份确认不存在的文件/).waitFor();
  await page.locator("#libraryRefreshStatus").filter({ hasText: "清理了 2 条失效文件索引" }).waitFor();
  assert.doesNotMatch(await group("g8").innerText(), /项无法确认/, "pending refresh is not a file warning");
  assert.equal(await group("g8").locator(".file-card").count(), 1);
  assert(await group("g8").getByRole("button", { name: "校验文件内容", exact: true }).isDisabled());
  libraryRefresh = { ...libraryRefresh, state: "current", pending: false };
  await search("TEST-001", "g0");
  assert(await page.locator("#libraryRefresh").isHidden());
  libraryRefresh = undefined;
  await start("g0");
  assert.equal(await group("g0").locator(".group-code-row .verified").count(), 0, "running hashes must not report identical content");
  await group("g0").locator(".group-code-row .verified").waitFor();
  assert.match(await group("g0").locator(".group-code-row .verified").innerText(), /^本次校验内容一致$/);
  assert.equal(await group("g0").locator(".file-badges .verified").count(), 2);
  await group("g0").getByRole("button", { name: "加入重点对比", exact: true }).first().click(); await group("g0").getByRole("button", { name: "加入重点对比", exact: true }).first().click();
  if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "duplicates-desktop-neutral.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert((await group("g0").locator(".file-path").first().innerText()).includes("用于验证完整路径"), "full paths must remain present");
  if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "duplicates-mobile-neutral.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await search("TEST-002", "g1"); await start("g1"); await group("g1").getByText("校验失败", { exact: true }).waitFor(); assert.equal(await group("g1").locator(".verified").count(), 0);
  await search("TEST-003", "g2"); await start("g2"); await group("g2").getByRole("button", { name: "取消校验", exact: true }).click();
  await group("g2").getByRole("button", { name: "取消中…", exact: true }).waitFor(); assert(await group("g2").getByRole("button", { name: "取消中…", exact: true }).isDisabled());
  await group("g2").getByText("校验已取消", { exact: true }).waitFor(); assert.equal(await group("g2").locator(".verified").count(), 0);
  await search("TEST-004", "g3"); await start("g3"); await group("g3").getByText("本次校验已完成", { exact: true }).waitFor();
  assert.equal(await group("g3").locator(".verified").count(), 0, "inconsistent server match lists cannot override different full hashes");
  await search("TEST-006", "g5"); await start("g5"); await group("g5").getByText("同一物理文件的路径引用", { exact: true }).waitFor();
  assert.equal(await group("g5").locator(".verified").count(), 0, "physical aliases do not become recoverable duplicate copies");
  assert.match(await group("g5").locator(".file-hash-state").nth(1).innerText(), /不计为可回收副本/);
  await search("TEST-005", "g4"); await start("g4"); await group("g4").getByRole("button", { name: "重试读取进度", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-group-id="g4"] .group-error'));
  const heldJobId = [...jobs.values()].find((record) => record.groupId === "g4").job.id;
  await search("TEST-001", "g0"); const pollsBefore = pollCount(heldJobId); await page.waitForTimeout(1250); assert.equal(pollCount(heldJobId), pollsBefore, "changing filters stops old progress polling");
  await search("TEST-005", "g4"); await group("g4").locator(".hash-panel").getByRole("button", { name: "取消校验", exact: true }).waitFor();
  await page.goto(`http://127.0.0.1:${server.address().port}/blank`); const pollsOnExit = pollCount(heldJobId); await page.waitForTimeout(1250); assert.equal(pollCount(heldJobId), pollsOnExit, "leaving the page stops progress polling");
  assert.equal(requests.filter(({ url }) => url.pathname === `/api/fanhao/duplicates/checks/${heldJobId}/cancel`).length, 0, "leaving does not cancel a user-started server job");
  // Let the synthetic server job complete on the next read instead of polling throughout later scenarios.
  jobs.get(heldJobId).holdOpen = false;
  failList = true; await page.goto(address); await page.getByRole("button", { name: "重新读取候选", exact: true }).waitFor(); assert.equal(await page.locator(".duplicate-group").count(), 0);
  failList = false; await page.getByRole("button", { name: "重新读取候选", exact: true }).click(); await group("g0").waitFor(); assert.equal(await page.locator("#status.error").count(), 0);
  await page.getByRole("searchbox", { name: "搜索候选" }).fill("NO-MATCH"); await page.getByRole("button", { name: "搜索", exact: true }).click(); await page.locator("#status.empty").waitFor(); assert.equal(await page.locator(".duplicate-group").count(), 0);
  await page.getByRole("searchbox", { name: "搜索候选" }).fill("UNSUBMITTED-DRAFT");
  await page.getByRole("button", { name: "清理失效索引", exact: true }).click();
  await page.getByText("索引清理测试失败", { exact: true }).waitFor();
  await page.getByRole("button", { name: "清理失效索引", exact: true }).click();
  await page.getByText("搜索「NO-MATCH」的候选中，已清理 0 条失效文件索引、0 条目录索引。作品资料、收藏和观看记录保留。", { exact: true }).waitFor();
  assert.equal(requests.filter(({ url }) => url.pathname.endsWith("/cleanup")).at(-1).body.q, "NO-MATCH", "cleanup follows the accepted search, even with an unsent draft");
  const cleanup = page.getByRole("button", { name: "清理失效索引", exact: true });
  const retryCandidates = page.getByRole("button", { name: "重新读取候选", exact: true });
  await search("TEST-001", "g0");
  failList = true;
  await cleanup.click();
  await retryCandidates.waitFor();
  await cleanup.waitFor();
  assert.equal(await page.locator("#status.error").textContent(), "候选索引读取测试失败",
    "a cleanup receipt must not replace the independent candidate read failure");
  assert.equal(requests.filter(({ url }) => url.pathname === "/api/fanhao/duplicates").at(-1).url.searchParams.has("refresh"), false,
    "reloading after a scoped cleanup must not request a full scan");
  await page.getByText(/已清理 0 条失效文件索引/).waitFor();
  const cleanupCount = () => requests.filter(({ method, url }) => method === "POST" && url.pathname.endsWith("/cleanup")).length;
  const beforeReadRetry = cleanupCount();
  failList = false;
  await retryCandidates.click();
  await group("g0").waitFor();
  assert.equal(cleanupCount(), beforeReadRetry, "retrying the candidate list must not repeat the completed cleanup");

  const pendingCleanup = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  heldCleanup = pendingCleanup;
  try {
    await cleanup.click();
    await pendingCleanup.arrived.promise;
    await search("TEST-002", "g1");
    const latestGroup = await group("g1").elementHandle();
    pendingCleanup.release.resolve();
    await cleanup.waitFor();
    assert.equal(await latestGroup.evaluate(node => node.isConnected), true, "a late cleanup must preserve the newer search results");
    assert.match(await page.getByText(/已清理 0 条失效文件索引/).textContent(), /搜索「TEST-001」/);
    assert.equal(new URL(page.url()).searchParams.get("q"), "TEST-002");
  } finally { pendingCleanup.release.resolve(); }
  const staleReceipt = { state: "pending", pending: true, revision: 7, reference: "清理了 1 条失效文件索引、0 条目录索引" };
  libraryRefresh = staleReceipt;
  const refreshStatus = page.locator("#libraryRefreshStatus");
  const retryRefresh = page.getByRole("button", { name: "仅重试馆藏刷新", exact: true });
  await cleanup.click();
  await retryRefresh.waitFor();
  await cleanup.waitFor();
  assert.match(await refreshStatus.textContent(), /馆藏待刷新/);
  assert.doesNotMatch(await page.locator("#cleanupStatus").textContent(), /馆藏刷新尚未确认/);
  await page.goto(address + "?q=NO-MATCH");
  await page.locator("#status.empty").waitFor();
  assert.equal(await page.locator(".duplicate-group").count(), 0);
  await retryRefresh.waitFor();
  assert.match(await refreshStatus.textContent(), /清理了 1 条失效文件索引/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const postStart = requests.length;
  const waiting = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  heldRefresh = waiting;
  try {
    await retryRefresh.click();
    await waiting.arrived.promise;
    assert(await page.locator("#retryLibraryRefresh").isDisabled());
  } finally { waiting.release.resolve(); }
  await refreshStatus.filter({ hasText: "馆藏仍待刷新" }).waitFor();
  libraryRefresh = undefined;
  await retryRefresh.click();
  await refreshStatus.filter({ hasText: "未收到馆藏刷新确认" }).waitFor();
  libraryRefresh = { ...staleReceipt, state: "unavailable", pending: false, revision: 0 };
  await retryRefresh.click();
  await refreshStatus.filter({ hasText: "馆藏刷新状态暂时不可用" }).waitFor();
  libraryRefresh = { ...staleReceipt, state: "current", pending: false };
  await retryRefresh.click();
  await refreshStatus.filter({ hasText: "馆藏已刷新。" }).waitFor();
  assert.equal(await retryRefresh.count(), 0);
  const retries = requests.slice(postStart).filter(({ method }) => method === "POST");
  assert.deepEqual(retries.map(({ url, body }) => [url.pathname, body]),
    Array.from({ length: 4 }, () => ["/api/fanhao/duplicates/refresh", { revision: 7 }]),
    "retry must only refresh the library without rechecking files or repeating a completed cleanup");
  libraryRefresh = staleReceipt;
  await search("TEST-002", "g1");
  assert.equal(await retryRefresh.count(), 0, "a stale response must not reopen a confirmed revision");
  libraryRefresh = undefined;
  console.log("PASS pending library refresh survives an empty list, retries without cleanup and ignores stale receipts");
  for (let index = 21; index <= 60; index++) {
    const extra = structuredClone(sourceGroups[0]); extra.id = `g${index}`; extra.code = `TEST-${String(index + 1).padStart(3, "0")}`;
    extra.files = extra.files.map((file, at) => ({ ...file, id: `${index}-${at}`, path: `X:\\NeutralBulk\\${extra.code}-${at}.mp4` })); sourceGroups.push(extra);
  }
  await page.goto(address); await group("g0").waitFor();
  assert(requests.some(({ url }) => url.pathname === "/api/fanhao/duplicates" && url.searchParams.get("offset") === "50"), "global ordering must load metadata beyond the first API batch");
  assert(requests.some(({ url }) => url.pathname === "/api/fanhao/duplicates" && url.searchParams.get("view") === "index"), "open the index first without forcing a database rebuild");
  await group("g0").getByRole("button", { name: "忽略本组", exact: true }).click();
  const listParams = () => new URL(page.url()).searchParams;
  for (const [number, first] of [[2, "g21"], [3, "g41"], [4, "g0"]]) {
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await group(first).waitFor();
    assert.equal(listParams().get("page"), String(number));
    if (number === 2) {
      await page.reload();
      await group(first).waitFor();
      await page.getByRole("button", { name: "上一页", exact: true }).click();
      assert.equal(listParams().has("page"), false);
      await page.getByRole("button", { name: "下一页", exact: true }).click();
    }
  }
  assert.equal(await page.locator(".duplicate-group").count(), 1, "ignored groups remain after every pending group across metadata batches");
  await group("g0").getByRole("button", { name: "恢复本组比对", exact: true }).click(); await group("g60").waitFor();
  await page.goto(address); await group("g0").waitFor();
  await page.getByRole("button", { name: "逐组审阅", exact: true }).click();
  assert.equal(await page.locator(".duplicate-group").count(), 1);
  assert.equal(await page.locator("#listPaging").isVisible(), false);
  assert.equal(await page.getByRole("button", { name: "上一组", exact: true }).isDisabled(), true);
  await group("g20").getByRole("button", { name: "加入重点对比", exact: true }).first().click();
  await page.getByRole("button", { name: "下一组", exact: true }).click(); await group("g0").waitFor();
  await page.getByRole("button", { name: "上一组", exact: true }).click(); await group("g20").waitFor();
  assert.equal(await group("g20").locator(".file-card.comparing").count(), 1, "review navigation keeps the current comparison selection");

  await page.goto(`${address}?page=999&sort=total`); await group("g60").waitFor();
  assert.equal(listParams().get("page"), "4", "stale list links clamp to the last visible page");
  await page.goto(`${address}?page=4&review=g18`); await group("g18").waitFor();
  assert.equal(listParams().has("page"), false, "review links follow the group instead of a stale page number");
  const catalogReads = () => requests.filter(({ url, method }) => method === "GET" && url.pathname === "/api/fanhao/duplicates").length;
  const readsBeforeReview = catalogReads();
  await page.getByRole("button", { name: "下一组", exact: true }).click(); await group("g19").waitFor();
  const postsBeforeReview = requests.filter(({ method }) => method === "POST").length;
  await group("g19").getByRole("button", { name: "忽略并继续", exact: true }).click(); await group("g21").waitFor();
  assert.equal(await page.locator(".duplicate-group").count(), 1);
  assert.equal(catalogReads(), readsBeforeReview, "review navigation crosses list pages without a catalog request");
  assert.equal(requests.filter(({ method }) => method === "POST").length, postsBeforeReview, "review navigation and ignore stay local");
  assert.equal(new URL(page.url()).searchParams.get("review"), "g21");
  await page.reload(); await group("g21").waitFor();
  await page.getByRole("button", { name: "返回列表", exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.has("review"), false);
  assert.equal(listParams().get("page"), "2", "leaving review preserves the active list page on reload");

  await page.goto(`${address}?review=g20`); await group("g20").waitFor();
  await search("TEST-020", "g19");
  assert.equal(new URL(page.url()).searchParams.get("q"), "TEST-020");
  await page.reload(); await group("g19").waitFor();
  assert.equal(await group("g19").getByText("已忽略本组", { exact: true }).count(), 1);
  await group("g19").getByRole("button", { name: "恢复本组比对", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "下一组", exact: true }).isDisabled(), true);
  await group("g19").getByRole("button", { name: "忽略本组", exact: true }).click();
  assert.equal(await group("g19").getByText("已忽略本组", { exact: true }).count(), 1, "ignoring the final candidate leaves it available to restore");
  const roomy = sourceGroups[59], balanced = sourceGroups[60];
  roomy.files.forEach((file, index) => { file.size = index === 0 ? 20 * size : size / 2; });
  roomy.totalBytes = 21 * size; roomy.potentialExtraBytes = size;
  balanced.files.forEach(file => { file.size = size; });
  balanced.totalBytes = 3 * size; balanced.potentialExtraBytes = 2 * size;
  await page.evaluate(id => {
    const key = "fanhao.duplicates.references.v1";
    const stored = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...stored, g58: id }));
  }, sourceGroups[58].files[0].id);
  const sort = page.getByRole("combobox", { name: "排序", exact: true });
  const filter = page.getByRole("combobox", { name: "标记", exact: true });
  await page.goto(address); await group("g59").waitFor();
  assert.deepEqual(await page.locator(".duplicate-group").evaluateAll(nodes => nodes.slice(0, 2).map(node => node.dataset.groupId)), ["g20", "g59"]);
  const localOnly = catalogReads();
  await sort.selectOption("extra"); await group("g60").waitFor();
  assert.deepEqual(await page.locator(".duplicate-group").evaluateAll(nodes => nodes.slice(0, 2).map(node => node.dataset.groupId)), ["g20", "g60"], "additional volume ranks independently from total file size");
  await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 60000; });
  await page.getByRole("button", { name: "下一页", exact: true }).click(); await page.getByText(/第 2 \/ 4 页/).waitFor();
  assert.equal(catalogReads(), localOnly, "sorting and paging accepted metadata must not rescan when the read cache ages");
  await filter.selectOption("kept"); await group("g58").waitFor();
  assert.equal(await group("g58").locator(".file-card.reference").count(), 1, "status filtering sees migrated marks beyond the first API batch");
  await filter.selectOption("ignored"); await group("g19").waitFor();
  assert.equal(await page.locator(".duplicate-group:not(.group-ignored)").count(), 0);
  await group("g19").getByRole("button", { name: "恢复本组比对", exact: true }).click();
  assert.equal(await group("g19").count(), 0, "restoring immediately removes a group from the ignored-only view");
  await page.goto(`${address}?status=unmarked&sort=extra&review=g60`); await group("g60").waitFor();
  const reviewReads = catalogReads();
  await group("g60").getByRole("button", { name: "保留", exact: true }).first().click();
  assert.equal(await group("g60").count(), 0, "saving a file moves the group out of the unmarked queue");
  const nextReviewed = new URL(page.url()).searchParams.get("review");
  assert(nextReviewed && nextReviewed !== "g60");
  assert.equal(catalogReads(), reviewReads);
  await page.reload(); await group(nextReviewed).waitFor();
  assert.equal(await filter.inputValue(), "unmarked"); assert.equal(await sort.inputValue(), "extra");
  await page.getByRole("button", { name: "返回列表", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索候选" }).fill("TEST-061");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByText("没有符合当前标记筛选的候选组。", { exact: true }).waitFor();
  assert.equal(await group("g60").count(), 0);
  await filter.selectOption("kept"); await group("g60").waitFor();
  await page.reload(); await group("g60").waitFor();
  assert.equal(await page.getByRole("searchbox", { name: "搜索候选" }).inputValue(), "TEST-061");
  assert.equal(await filter.inputValue(), "kept");
  await waitForRestoredChecks();
  const filteredBefore = requests.length;
  await openExport();
  const filteredReport = await exportCsv();
  assert.match(filteredReport, /TEST-061/);
  assert.doesNotMatch(filteredReport, /TEST-059/);
  assert.equal(requests.length, filteredBefore, "export must not read or mutate candidate files");
  sourceGroups[60].files[0].name = '=1+2,"fixture"\nline.mp4';
  await page.goto(address); await group("g59").waitFor();
  assert.equal(await group("g58").count(), 0, "fixture must export a marked group outside the mounted page");
  await waitForRestoredChecks();
  const allBefore = requests.length;
  await openExport();
  const allReport = await exportCsv(true);
  assert.match(allReport, /"TEST-059".*"保留".*"X:\\NeutralBulk\\TEST-059-0\.mp4"/);
  assert.ok(allReport.includes(`"'=1+2,""fixture""\nline.mp4"`), "formula prefixes and CSV punctuation must be escaped");
  assert.match(allReport, /完整路径/);
  assert.equal(requests.length, allBefore);

  assert.deepEqual(errors, []); assert.deepEqual(remoteImages, [], "technical comparison must not request covers or photos");
  assert(requests.filter(({ method }) => method === "POST").every(({ url }) => /\/(?:probe|resolve|check|cancel|recheck|cleanup|open-folder)$/.test(url.pathname)
    || url.pathname === "/api/fanhao/duplicates/refresh"), "comparison does not expose media deletion mutations");
  console.log("Duplicates browser checks passed: search/pagination, single-group review, CSV export, cross-page continuation, reload and return, two-file comparison, record-level ignore/restore, file keeps, folder choices, recheck, probe/preview/retry, full-SHA identity, cancellation, stopped polling and no image requests.");
} finally { await browser?.close(); await new Promise((resolve) => server.close(resolve)); }
