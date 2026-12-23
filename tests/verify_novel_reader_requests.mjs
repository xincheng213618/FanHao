import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Chromium uploads synthetic TXT files through the real novel page.
// The browser uses a private loopback server and the parser uses temporary SQLite.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");

export async function runNovelReaderFixture({ casePattern = "" } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"]
    .filter(Boolean).find(value => fs.existsSync(value));
  assert(executablePath, "Chrome or Edge required for private novel browser fixture");
  const requests = new Map(), uploadWrites = [], faults = [], unexpected = [];
  const progressWrites = [];
  let browser = null, checks = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), key = `${url.pathname}${url.search}`;
    requests.set(key, (requests.get(key) || 0) + 1);
    try {
      const reimport = req.method === "POST" && /^\/api\/novels\/[AB]\/reimport$/.test(url.pathname);
      const upload = req.method === "POST" && url.pathname === "/api/novels/upload";
      if (req.method === "POST" && /^\/api\/novels\/[AB]\/progress$/.test(url.pathname)) {
        let input = "";
        for await (const chunk of req) input += chunk;
        const progress = JSON.parse(input);
        progressWrites.push(progress);
        sendJson(res, { progress: { ...progress, updatedAt: new Date().toISOString(), status: "resolved" } });
        return;
      }
      assert(req.method === "GET" || reimport || upload, `unmodelled fixture mutation: ${req.method} ${key}`);
      let body = null;
      if (reimport || upload) { let input = ""; for await (const chunk of req) input += chunk; body = JSON.parse(input); uploadWrites.push(body); }
      const admin = url.pathname.startsWith("/api/") && /(?:^|; )fixtureNovelLibraryAdmin=1(?:;|$)/.exec(req.headers.cookie || "");
      if (admin) {
        res.setHeader("X-FanHao-Account-Owner", "guest");
        res.setHeader("X-FanHao-Account-Role", "guest");
        res.setHeader("X-FanHao-Library-Admin", "1");
      }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      if (upload) { sendJson(res, { book: { ...book("A"), title: body.fileName } }); return; }
      if (reimport) { sendJson(res, { kind: "book", book: book(url.pathname.split("/")[3]) }); return; }
      if (admin && url.pathname === "/api/novels/B/guide") {
        sendJson(res, { job: { scope: "catalog", running: false, cancelled: true, message: "已停止，保留原导读。" }, guide: { catalog: {
          updatedAt: "2026-12-01T10:00:00Z", omit: [],
          sources: [1, 2, 3].map(index => ({ id: "B-" + index, index, start: index * 80 - 79, end: index * 80 + 1 })),
          chapters: [
            { index: 1, title: "序言", volume: "出发", volumeIndex: 1, extra: true, source: 0, start: 1, end: 5 },
            { index: 2, title: "车票", number: 1, source: 0, start: 5, end: 110 },
            { index: 3, title: "海风", number: 2, volume: "归来", volumeIndex: 2, source: 1, start: 110, end: 241 }
          ]
        } } });
        return;
      }
      const chapterMatch = /^\/api\/novels\/([AB])\/chapters\/([123])$/.exec(url.pathname);
      if (chapterMatch) { sendJson(res, chapterResponse(chapterMatch[1], Number(chapterMatch[2]))); return; }
      const catalogMatch = /^\/api\/novels\/([AB])\/catalog$/.exec(url.pathname);
      if (catalogMatch) { const id = catalogMatch[1]; sendJson(res, { sourceRealm: book(id).sourceRealm, catalogRevision: book(id).catalogRevision, chapters: [1, 2, 3].map(index => chapter(id, index)), total: 3 }); return; }
      if (admin && url.pathname === "/api/novels/A/guide") {
        assert.equal(url.searchParams.get("sourceRealm"), book("A").sourceRealm);
        assert.equal(url.searchParams.get("catalogRevision"), book("A").catalogRevision);
        sendJson(res, { job: null, guide: {
          summary: "一封迟到的信，带她重返故乡。", summaryUpdatedAt: "2026-10-03T00:00:00Z",
          updatedAt: "2026-10-02T00:00:00Z", scope: "preview", lastChapter: 1, charactersRead: 6000,
          story: [{ chapter: 1, title: "第一章", text: "阿宁订了回家的车票。", detail: "她在售票厅等了半小时。" }],
          world: [{ topic: "镇上的车站", text: "每日一班车通往海边。", chapter: 1 }],
          characters: [
            { name: "阿宁", chapter: 1, role: "收信人", bio: "小乔的妹妹。她做事细心，替乔姐收好了信。", updates: [{ chapter: 1, role: "旧笔记" }] },
            { name: "乔明", chapter: 1, aliases: "小乔、乔姐、小明", bio: "阿宁的姐姐，曾托小明送信。" },
            { name: "明远", chapter: 1, aliases: "小明", role: "送信人" }
          ]
        } });
        return;
      }
      const bookMatch = /^\/api\/novels\/([AB])$/.exec(url.pathname);
      if (bookMatch) { sendJson(res, { serverClockMs: Date.now(), book: { ...book(bookMatch[1]), summary: "书库原简介" }, chapterTotal: 3 }); return; }
      if (url.pathname === "/api/novels") {
        const readingStatus = url.searchParams.get("readingStatus") || "";
        const data = libraryData();
        if (readingStatus && readingStatus !== "unread") data.books = [];
        sendJson(res, { ...data, total: data.books.length, readingStatus });
        return;
      }
      if (url.pathname === "/api/modules") { sendJson(res, { product: { id: "suite" }, modules: [] }); return; }
      if (url.pathname === "/api/novels/summary") { sendJson(res, libraryData().summary); return; }
      if (url.pathname === "/api/novels/collection") { sendJson(res, { adapters: [], tasks: [], summary: {} }); return; }
      if (url.pathname.startsWith("/api/")) { unexpected.push(key); sendJson(res, { error: "unmodelled synthetic API" }, 404); return; }
      if (url.pathname.startsWith("/synthetic/")) { sendText(res, '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#729b7c"/></svg>', "image/svg+xml", "public, max-age=86400"); return; }
      const target = /^\/novels?(?:\/|$)/.test(url.pathname) ? path.join(publicRoot, "index.html") : path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
      assert(target.startsWith(`${publicRoot}${path.sep}`), "static fixture paths must stay inside public");
      const type = target.endsWith(".html") ? "text/html; charset=utf-8" : target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : target.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
      sendText(res, await fs.promises.readFile(target), type);
    } catch (error) { unexpected.push(`${key}: ${error.message}`); if (!res.destroyed) sendJson(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  const run = async (name, task) => {
    if (casePattern && !name.includes(casePattern)) return;
    await task();
    assert.equal(browser.contexts().length, 0, `novel case leaked a browser context: ${name}`);
    checks++; console.log(`PASS ${name}`);
  };
  async function confirmGuideAction(page, trigger, question, accept) {
    const dialog = page.getByRole("dialog", { name: question, exact: true });
    const posts = [];
    const record = req => {
      if (req.method() === "POST" && req.url().endsWith("/guide")) posts.push(req.postDataJSON());
    };
    page.on("request", record);
    try {
      await trigger.click();
      await dialog.waitFor();
      const cancel = dialog.getByRole("button", { name: "取消", exact: true });
      assert(await cancel.evaluate(el => document.activeElement === el));
      await cancel.click();
      await dialog.waitFor({ state: "detached" });
      await trigger.click();
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await trigger.click();
      await dialog.waitFor();
      assert.deepEqual(posts, [], "opening or dismissing a confirmation must not submit a job");
      const submitted = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/guide"));
      await dialog.getByRole("button", { name: accept, exact: true }).click();
      await submitted;
      assert.equal(posts.length, 1);
      return posts[0];
    } finally { page.off("request", record); }
  }
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    await run("AI proof is automatic and source review leaves the chapter untouched", async () => {
      const page = await newPage("/novels/B/1", true);
      try {
        page.setDefaultTimeout(5000);
        const headers = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" };
        const submissions = [];
        const saved = { chapterId: "B-1", size: 80, changes: [[0, "「明天就出"], [1, "发。」"]], joins: [1] };
        await page.route(/\/api\/novels\/B\/chapters\/1(?:\?|$)/, route =>
          route.fulfill({ headers, json: { ...chapterResponse("B", 1), proof: submissions.length ? saved : null } }));
        await page.route(/\/api\/novels\/[AB]\/guide(?:\?|$)/, route => {
          const request = route.request();
          if (request.method() === "POST") {
            submissions.push(request.postDataJSON());
            return route.fulfill({ headers, json: { job: { id: "trial", running: true, scope: "proofread" } } });
          }
          const id = new URL(request.url()).searchParams.get("proofChapterId");
          const proof = submissions.length && id === "B-1" ? saved : null;
          return route.fulfill({ headers, json: { proof, job: submissions.length ? { id: "trial", running: false } : null } });
        });
        const paragraphs = page.locator(".novel-reader-content p");
        const settings = page.getByRole("button", { name: "设置", exact: true });
        const panel = page.locator(".novel-proof");
        await paragraphs.first().waitFor();
        const original = await paragraphs.allTextContents();
        await settings.click();
        page.once("dialog", prompt => prompt.dismiss());
        await panel.getByRole("button", { name: "精校本章" }).click();
        assert.equal(submissions.length, 0);
        page.once("dialog", prompt => prompt.accept());
        await panel.getByRole("button", { name: "精校本章" }).click();
        await paragraphs.getByText("「明天就出发。」", { exact: true }).waitFor();
        assert.equal(await paragraphs.count(), 79);
        assert.deepEqual(submissions, [{ sourceRealm: book("B").sourceRealm, catalogRevision: book("B").catalogRevision,
          scope: "proofread", currentChapterId: "B-1" }]);
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await paragraphs.first().waitFor();
        assert.equal(await paragraphs.first().textContent(), "「明天就出发。」");
        await page.getByRole("button", { name: "下一章", exact: true }).click();
        await page.getByRole("heading", { name: "正文 2", exact: true }).waitFor();
        assert.equal(await paragraphs.count(), 80);
        assert.equal(await page.locator(".novel-review-link").count(), 0);
        await page.goto(base + "/novels/A/1");
        await paragraphs.first().waitFor();
        assert.equal(await page.locator(".novel-review-link").count(), 0);
        await page.goto(base + "/novels/B/1");
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator(".novel-review-link").click();
        const dialog = page.getByRole("dialog", { name: "精校对照" });
        await dialog.getByRole("button", { name: "原文", exact: true }).click();
        assert.deepEqual(await dialog.locator(".original p").allTextContents(), original);
        assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        assert.equal(await paragraphs.first().textContent(), "「明天就出发。」");
        assert.equal(submissions.length, 1);
      } finally { await page.close(); }
    });
    await run("AI proof on the book home confirms whole-book processing and opens review", async () => {
      const page = await newPage("/novels/A", true);
      try {
        page.setDefaultTimeout(6000);
        const endpoint = base + "/api/novels/A/guide";
        const headers = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" };
        const button = page.locator(".novel-detail-actions .novel-detail-proof");
        // The shell may be visible before the initial status GET. Only the
        // confirmed POST can make a subsequent status read report completion.
        let proofStarted = false;
        await page.route(endpoint, route => {
          if (route.request().method() !== "POST") return route.continue();
          proofStarted = true;
          return route.fulfill({ headers, json: { job: { scope: "proofreadBook", running: true, id: "whole", message: "精校中" } } });
        });
        await page.route(endpoint + "?*", route => route.fulfill({ headers, json: proofStarted
          ? { job: { id: "whole", running: false, scope: "proofreadBook" }, proofCount: 3 }
          : { job: null, proofCount: 0 } }));
        await page.route(/\/api\/novels\/A\/chapters\/\d+/, route => {
          const i = Number(new URL(route.request().url()).pathname.split("/").at(-1));
          return route.fulfill({ headers, json: { ...chapterResponse("A", i), proof: { chapterId: "A-" + i,
            size: 80, joins: [1], changes: [[0, "校改第" + i + "章"]] } } });
        });
        assert.deepEqual(await confirmGuideAction(page, button, "精校全书？", "开始精校"),
          { sourceRealm: book("A").sourceRealm, catalogRevision: book("A").catalogRevision, scope: "proofreadBook" });
        await page.getByText("AI 精校 · 已完成", { exact: true }).waitFor();
        const before = progressWrites.length;
        await button.click();
        const dialog = page.getByRole("dialog", { name: "精校对照" });
        await dialog.getByText("校改第1章").waitFor();
        await dialog.locator("select").selectOption("2");
        await dialog.getByText("校改第2章").waitFor();
        await dialog.getByRole("button", { name: "关闭" }).click();
        assert.equal(progressWrites.length, before);
        assert.equal(new URL(page.url()).pathname, "/novels/A");
      } finally { await page.close(); }
    });
    await run("whole book confirms TXT publication and reviews catalogue entries across blocks", async () => {
      const page = await newPage("/novels/B", true);
      try {
        page.setDefaultTimeout(6000);
        const endpoint = base + "/api/novels/B";
        const headers = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" };
        const local = { ...book("B"), sourcePath:"C:\\books\\sea.txt", sourceRoot:"C:\\books" };
        const catalog = { origin:"source", updatedAt:"2026-12-23", omit:[],
          sources:[1,2,3].map(index=>({ id:"B-"+index,index,start:index*80-79,end:index*80+1 })),
          chapters:[{ index:1,title:"前言",extra:true,source:0,start:1,end:3 },
            { index:2,displayNumber:"第一章",title:"海风",source:0,start:3,end:241,volume:"正文卷" }] };
        let started = false;
        await page.route(/\/api\/novels\/B(?:\?|$)/,route=>route.fulfill({headers,json:{book:local,chapterTotal:3}}));
        await page.route(endpoint + "/guide?*",route=>route.fulfill({headers,json:{ guide:{catalog}, proofCount:started?3:1,
          job:started?{id:"single",scope:"proofreadBook",running:false,replaceSource:true,message:"完成"}:null }}));
        await page.route(endpoint + "/guide",route=>{
          started=true;
          return route.fulfill({headers,json:{job:{id:"single",scope:"proofreadBook",running:true,replaceSource:true}}});
        });
        await page.route(/\/api\/novels\/B\/chapters\/\d+/,route=>{
          const i=Number(new URL(route.request().url()).pathname.split("/").at(-1));
          return route.fulfill({headers,json:{...chapterResponse("B",i),proof:{chapterId:"B-"+i,size:80,joins:[],changes:[[3,"校改段落"+i]]}}});
        });
        await page.reload();
        const trigger = page.getByRole("button",{name:"继续精校"});
        await trigger.click();
        const dialog = page.getByRole("dialog",{name:"精校全书？"});
        assert.match(await dialog.innerText(),/1 章 · 1 篇附文/);
        assert.match(await dialog.innerText(),/另存一份原稿.*替换本地 TXT/);
        await dialog.getByText("取消",{exact:true}).click();
        assert.deepEqual(await confirmGuideAction(page,trigger,"精校全书？","开始精校"), {
          scope:"proofreadBook",sourceRealm:local.sourceRealm,catalogRevision:local.catalogRevision,replaceSource:true
        });
        await page.getByText("AI 精校 · 已完成",{exact:true}).click();
        const review = page.getByRole("dialog",{name:"精校对照"});
        assert.deepEqual(await review.locator("option").allTextContents(),["前言","第一章 海风"]);
        await review.locator("select").selectOption("2");
        await review.getByRole("button", {name: "文字与空格 · 3"}).click();
        await review.getByText("校改段落3").waitFor();
        assert.equal(await review.getByText(/校改段落/).count(),3);
        await review.getByRole("button", {name:"关闭"}).click();
        await page.goto(base + "/novels/B/2");
        await page.getByRole("heading", {name:"第一章 海风", exact:true}).waitFor();
        assert.equal(await page.locator(".novel-reader-content p").count(),238);
      } finally { await page.close(); }
    });
    await run("AI catalog generation uses the current revision and refreshes the open book", async () => {
      const page = await newPage("/novels/A", true);
      try {
        page.setDefaultTimeout(5000);
        const endpoint = `${base}/api/novels/A/guide`;
        const { sourceRealm, catalogRevision } = book("A");
        const headers = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" };
        await page.getByText("一封迟到的信，带她重返故乡。", { exact: true }).waitFor();
        await page.route(endpoint, route => route.fulfill({ headers, json: {
          job: { id: "fixture", running: true, scope: "catalog", message: "正在通读全文" }
        } }));
        await page.route(endpoint + "?*", route => route.fulfill({ headers, json: {
          job: { running: false, scope: "catalog" }, guide: { catalog: {
            updatedAt: "2026-12-10T10:00:00Z", omit: [],
            sources: [1, 2, 3].map(index => ({ id: "A-" + index, index, start: index * 80 - 79, end: index * 80 + 1 })),
            chapters: [{ index: 1, number: 1, title: "车站的钟声", volume: "归途", volumeIndex: 1, start: 1, end: 241, source: 0 }]
          } }
        } }));
        const organize = page.getByRole("button", { name: "整理目录", exact: true });
        assert.deepEqual(await confirmGuideAction(page, organize, "整理目录？", "确认整理"),
          { sourceRealm, catalogRevision, scope: "catalog" });
        await page.getByText("正在通读全文", { exact: true }).waitFor();
        await page.getByRole("button", { name: "第一章 车站的钟声", exact: true }).waitFor();
        assert.equal(await page.locator(".novel-toc-count").textContent(), "1 卷 · 1 章");
        await page.locator(".novel-detail-proof").click();
        const proofDialog = page.getByRole("dialog", { name: "精校全书？" });
        assert.match(await proofDialog.innerText(), /全书共 1 卷 · 1 章/);
        await proofDialog.getByText("取消", { exact:true }).click();
        assert.equal(await page.locator(".novel-toc-modes").count(), 0);
        const redo = page.getByRole("button", { name: "重新提取", exact: true });
        let posts = 0;
        page.on("request", req => { if (req.url() === endpoint && req.method() === "POST") posts++; });
        await redo.click();
        const confirm = page.getByRole("dialog", { name:"重新提取目录？" });
        await confirm.waitFor();
        assert((await confirm.innerText()).includes("替换当前目录"));
        assert(await confirm.getByText("取消").evaluate(el => el === document.activeElement));
        await confirm.getByText("取消").click();
        await confirm.waitFor({ state: "hidden" });
        await redo.click();
        await page.keyboard.press("Escape");
        await confirm.waitFor({ state: "hidden" });
        assert.equal(posts, 0);
        await redo.click();
        const resubmitted = page.waitForRequest(req => req.url() === endpoint && req.method() === "POST");
        await confirm.getByText("确认重新提取").click();
        assert.deepEqual((await resubmitted).postDataJSON(), { sourceRealm, catalogRevision, scope: "catalog" });
        assert.equal(posts, 1);
      } finally { await page.close(); }
    });
    await run("printed titles take precedence over a legacy AI catalogue", async () => {
      const page = await newPage("/novels/B", true);
      try {
        page.setDefaultTimeout(5000);
        await page.route(base + "/api/novels/B/catalog?*", route => route.fulfill({ json: {
          sourceRealm:book("B").sourceRealm, catalogRevision:book("B").catalogRevision, total:3,
          chapters:["第一章 远山","第二章 雨巷","第三章 旧信"].map((title,i)=>({...chapter("B",i+1), title}))
        } }));
        await page.reload();
        await page.getByRole("button",{name:"重新提取",exact:true}).waitFor();
        await page.getByRole("button",{name:"第一章 远山",exact:true}).waitFor();
        assert.deepEqual(await page.locator(".novel-chapter-button").allTextContents(),["第一章 远山","第二章 雨巷","第三章 旧信"]);
        assert.equal(await page.locator(".novel-toc-modes").count(),0);
      } finally { await page.close(); }
    });
    await run("AI catalog groups, reorders and reads across original boundaries", async () => {
      const page = await newPage("/novels/B", true);
      try {
        page.setDefaultTimeout(5000);
        await page.getByRole("button", { name: "第一章 车票", exact: true }).waitFor();
        const titles = page.locator(".novel-chapter-button");
        assert.deepEqual(await titles.allTextContents(), ["序言", "第一章 车票", "第二章 海风"]);
        assert.equal(await titles.nth(1).locator(".novel-toc-number").textContent(), "第一章");
        assert.equal(await titles.nth(1).locator(".novel-toc-title").textContent(), "车票");
        assert.equal(await page.locator(".novel-toc-count").textContent(), "2 卷 · 2 章 · 1 篇附文");
        assert.equal(await page.locator(".novel-toc-volume summary span").first().textContent(), "共 1 章 · 1 篇附文");
        await page.getByText("第一卷 出发", { exact: true }).click();
        assert(!await titles.first().isVisible());
        await page.getByRole("button", { name: "倒序" }).click();
        assert.equal(await titles.first().textContent(), "第二章 海风");
        await page.getByRole("searchbox", { name: "搜索章节" }).fill("车票");
        assert.equal(await titles.count(), 1);
        await page.getByRole("searchbox", { name: "搜索章节" }).fill("001");
        assert.deepEqual(await titles.allTextContents(), ["第一章 车票"]);
        await page.getByRole("searchbox", { name: "搜索章节" }).fill("");
        assert.equal(await page.locator(".novel-toc-modes").count(), 0);
        await page.getByText("第一卷 出发", { exact: true }).click();
        await page.setViewportSize({ width: 390, height: 844 });
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const saved = page.waitForResponse(response => response.url().endsWith("/B/progress"));
        await page.getByRole("button", { name: "第一章 车票", exact: true }).click();
        await page.getByRole("heading", { name: "第一章 车票", exact: true }).waitFor();
        const content = page.locator(".novel-reader-content p");
        assert.equal(await content.count(), 105);
        assert.match(await content.first().textContent(), /chapter 1 paragraph 5\./);
        assert.match(await content.last().textContent(), /chapter 2 paragraph 29\./);
        assert.equal(new URL(page.url()).searchParams.get("paragraph"), "5");
        await saved;
        await page.reload();
        await page.getByRole("heading", { name: "第一章 车票", exact: true }).waitFor();
        await page.getByRole("button", { name: "下一章", exact: true }).click();
        await page.getByRole("heading", { name: "第二章 海风", exact: true }).waitFor();
        assert.match(await content.first().textContent(), /chapter 2 paragraph 30\./);
        await page.locator(".novel-reader-toolbar").getByRole("button", { name: "目录", exact: true }).click();
        await page.locator(".novel-reader-drawer .novel-chapter-button.active").waitFor();
        assert.equal(await page.locator(".novel-reader-drawer .novel-chapter-button.active").textContent(), "第二章 海风");
        assert(progressWrites.some(row => row.chapterId === "B-1" && row.chapterIndex === 1 && row.scrollRatio === 0.05));
      } finally { await page.close(); }
    });
    await run("book detail adopts generated introductions and can show the previous version", async () => {
      for (const [id, action] of [["A", "更新"], ["B", "生成"]]) {
        const page = await newPage("/novels/" + id, true);
        try {
          page.setDefaultTimeout(5000);
          const trigger = page.getByRole("button", { name: action + "简介", exact: true });
          const endpoint = base + "/api/novels/" + id + "/guide";
          const headers = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" };
          const summary = "离开故乡十年后，她收到了一封信。";
          let submitted = false;
          await page.route(endpoint + "**", route => {
            if (route.request().method() === "POST") {
              submitted = true;
              return route.fulfill({ headers, json: { job: { id: "fixture-summary", running: true, scope: "summary", message: "正在撰写简介…" } } });
            }
            if (!submitted) return route.continue();
            return route.fulfill({ headers, json: { job: { running: false, scope: "summary" },
              guide: { summary, summaryPrevious: "书库原简介", summaryUpdatedAt: "2026-11-02T00:00:00Z" },
              summaryRecord: { summary, updatedAt: "2026-11-02T00:00:01Z" } } });
          });
          const { sourceRealm, catalogRevision } = book(id);
          assert.deepEqual(await confirmGuideAction(page, trigger, action + "简介？", action + "并采用"),
            { sourceRealm, catalogRevision, scope: "summary", adoptSummary: true });
          await page.locator(".novel-detail-intro").getByText("正在撰写简介…").waitFor();
          await page.getByText(summary, { exact: true }).waitFor();
          assert.equal(await page.getByRole("button", { name: "编辑并采用" }).count(), 0);
          await page.getByRole("button", { name: "查看上一版" }).click();
          await page.getByText("书库原简介", { exact: true }).waitFor();
          await page.getByRole("button", { name: "返回当前简介" }).click();
          await page.getByText(summary, { exact: true }).waitFor();
          await page.locator(".novel-detail-tools summary").click();
          await page.getByRole("button", { name: "校正信息" }).click();
          assert.equal(await page.locator(".novel-correction-dialog textarea").inputValue(), summary);
        } finally { await page.close(); }
      }
    });
    await run("book detail adopts only its own introduction on a server returning drafts", async () => {
      const page = await newPage("/novels/B", true);
      try {
        page.setDefaultTimeout(5500);
        const trigger = page.getByRole("button", { name: "生成简介", exact: true });
        await trigger.waitFor();
        const endpoint = base + "/api/novels/B";
        const headers = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" };
        const updates = [];
        const summary = "灯塔熄灭那天，他从海上归来。";
        const job = { id: "legacy-summary", scope: "summary" };
        await page.route(endpoint + "?**", route => {
          if (route.request().method() !== "PATCH") return route.continue();
          updates.push(route.request().postDataJSON());
          return route.fulfill({ headers, json: { book: { ...book("B"), summary, updatedAt: "2026-11-02T00:00:01Z" } } });
        });
        await page.route(endpoint + "/guide**", route => route.fulfill({ headers,
          json: route.request().method() === "POST" ? { job: { ...job, running: true } }
            : { job: { ...job, running: false }, guide: { summary, summaryUpdatedAt: "2026-11-02T00:00:00Z" } }
        }));
        await confirmGuideAction(page, trigger, "生成简介？", "生成并采用");
        await page.getByRole("button", { name: "查看上一版" }).waitFor();
        assert.deepEqual(updates, [{ summary }]);
        await page.getByText(summary, { exact: true }).waitFor();
        await page.reload();
        await page.getByText(summary, { exact: true }).waitFor();
        assert.equal(updates.length, 1);
      } finally { await page.close(); }
    });
    await run("book detail can generate, update and stop a full guide without exposing spoilers", async () => {
      const page = await newPage("/novels/B", true);
      try {
        page.setDefaultTimeout(6000);
        await page.setViewportSize({ width: 320, height: 720 });
        const entry = page.locator(".novel-guide-entry");
        const catalog = page.getByRole("button", { name: "重新提取", exact: true });
        const intro = page.getByRole("button", { name: "生成简介", exact: true });
        await catalog.waitFor();
        assert.equal(await page.getByText("已停止，保留原导读。").count(), 0);
        const endpoint = base + "/api/novels/B/guide";
        const headers = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" };
        const { sourceRealm, catalogRevision } = book("B");
        const posts = [];
        const job = { id: "fixture-plot", scope: "full", running: true, message: "正在阅读第 2 章" };
        const guide = { scope: "full", updatedAt: "2026-12-21T12:00:00Z", lastChapter: 3,
          story: [{ chapter: 3, text: "她赶上了最后一班车。" }], characters: [{ name: "阿宁", chapter: 3 }] };
        await page.route(endpoint, route => {
          posts.push(route.request().postDataJSON());
          return route.fulfill({ headers, json: { job } });
        });
        await page.route(endpoint + "?*", route => route.fulfill({ headers, json: { job: { ...job, running: false }, guide } }));
        await page.route(endpoint + "/cancel", route => route.fulfill({ headers, json: {
          job: { ...job, running: false, cancelled: true, message: "已停止，保留原导读。" }, guide
        } }));
        await confirmGuideAction(page, entry.getByRole("button", { name: "生成剧情回顾" }), "生成剧情回顾？", "确认生成");
        await entry.getByText(job.message).waitFor();
        assert.deepEqual(posts, [{ sourceRealm, catalogRevision, scope: "full" }]);
        assert(await intro.isDisabled() && await catalog.isDisabled());
        assert.equal(await entry.getByRole("link").getAttribute("href"), "/novels/B?guide=1");
        const update = entry.getByRole("button", { name: "更新剧情回顾" });
        await update.waitFor();
        assert.equal(page.url(), base + "/novels/B");
        assert.equal(await page.getByText(guide.story[0].text).count(), 0);
        assert.equal(await page.getByText("阿宁", { exact: true }).count(), 0);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await update.click();
        const dialog = page.getByRole("dialog", { name: "更新剧情回顾？" });
        await dialog.getByText("取消").click();
        assert.equal(posts.length, 1);
        await update.click();
        await dialog.getByText("确认更新").click();
        await entry.getByText(job.message).waitFor();
        assert.deepEqual(posts[1], { sourceRealm, catalogRevision, scope: "full" });
        const stopped = page.waitForRequest(req => req.url() === endpoint + "/cancel" && req.method() === "POST");
        await entry.getByRole("button", { name: "停止" }).click();
        assert.deepEqual((await stopped).postDataJSON(), { jobId: job.id });
        await entry.getByText("已停止，保留原导读。").waitFor();
        assert(await update.isEnabled() && await intro.isEnabled() && await catalog.isEnabled());
      } finally { await page.close(); }
    });
    await run("guide generation and updates always cover the full book", async () => {
      // A has an old preview. B has only a catalogue, so its plot is new.
      for (const [id, action] of [["A", "更新"], ["B", "生成"]]) {
        const page = await newPage(`/novels/${id}?guide=1`, true);
        try {
          page.setDefaultTimeout(5000);
          const toolbar = page.locator(".guide-toolbar");
          const start = toolbar.getByRole("button", { name: action, exact: true });
          await start.waitFor();
          assert.equal(await toolbar.locator("input, select").count(), 0);
          assert.equal(await toolbar.getByRole("button").count(), 1);
          const endpoint = `${base}/api/novels/${id}/guide`;
          await page.route(endpoint, route => route.fulfill({
            headers: { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" },
            json: { job: { id: "synthetic", running: true, scope: "full", message: "正在读取目录…" } }
          }));
          const { sourceRealm, catalogRevision } = book(id);
          assert.deepEqual(await confirmGuideAction(page, start, action + "剧情回顾？", "确认" + action),
            { sourceRealm, catalogRevision, scope: "full" });
          await toolbar.getByRole("button", { name: "停止" }).waitFor();
          assert.equal(await toolbar.getByRole("button").count(), 1);
        } finally { await page.close(); }
      }
    });
    await run("guide links open the reading chapter inside a storage block", async () => {
      const page = await newPage("/novels/B?guide=1", true);
      try {
        page.setDefaultTimeout(5000);
        await page.route(base + "/api/novels/B/guide?**", route => route.fulfill({
          headers: { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" },
          json: { guide: { scope: "full", updatedAt: "2026-11-03T00:00:00Z", charactersRead: 18000,
            catalog: { chapters: [{}, {}, {}, {}] }, story: [{ chapter: 4, title: "第四章 夜车", sourceIndex: 2,
              paragraph: 110, text: "阿宁赶上了夜车。" }], characters: [{ name: "阿宁", chapter: 4, role: "旅人" }] } }
        }));
        await page.reload();
        await page.getByText("全书 4 章", { exact: true }).waitFor();
        for (const name of ["第四章 夜车", "第 4 章"]) {
          assert.equal(await page.getByRole("link", { name, exact: true }).getAttribute("href"), "/novels/B/2?paragraph=110");
        }
      } finally { await page.close(); }
    });
    await run("guide evidence follows storylines, aliases, relations and reading editions without changing progress", async () => {
      const page = await newPage("/novels/A", true);
      try {
        page.setDefaultTimeout(5000);
        const headers = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "1" };
        const quote = (index, paragraph) => "Synthetic A chapter " + index + " paragraph " + paragraph + ".";
        const first = { chapter: 1, paragraph: 2, evidence: quote(1, 2) };
        const second = { chapter: 2, paragraph: 3, evidence: quote(2, 3) };
        const guide = {
          analysisVersion: 2, scope: "full", updatedAt: "2026-12-01T10:00:00Z", charactersRead: 18000, lastChapter: 3,
          story: [{ chapter: 1, text: "阿宁订了车票。", title: "第一章" },
            { chapter: 2, text: "小乔送信。", title: "第二章" }, { chapter: 3, text: "海边再见。", title: "第三章" }],
          characters: [
            { chapter: 1, name: "阿宁", bio: "做事细心，帮小乔收好信。", sources: [first, second] },
            { chapter: 1, name: "乔明", aliases: "小乔", bio: "阿宁的姐姐。", sources: [second] },
            ...Array.from({ length: 25 }, (_, i) => ({ chapter: 2, name: "同事" + i, role: "邮递员" }))
          ],
          relationships: [{ ...first, from: "阿宁", type: "姐姐", to: "乔明", status: "confirmed" }],
          events: [
            { ...first, id: "e1", title: "订票", text: "阿宁在窗口买票。", people: ["阿宁"], status: "confirmed" },
            { ...second, id: "e2", title: "发信", text: "乔明写了信。", people: ["乔明"], status: "confirmed" },
            { ...second, id: "e3", title: "等待", text: "乔明猜她会来。", people: ["乔明"], status: "inferred" }
          ],
          threads: [{ title: "回乡", text: "车票让两姐妹重逢。", eventIds: ["e1", "e2"] }],
          world: [
            { ...first, topic: "车站", category: "地点", text: "通往海边。" },
            { ...second, topic: "邮局", category: "组织与势力", text: "乔明在这里工作。", sources: [second] }
          ]
        };
        const before = progressWrites.length;
        await page.route(base + "/api/novels/A/guide?**", route => route.fulfill({ headers, json: { guide } }));
        await page.goto(base + "/novels/A?guide=1");
        const click = name => page.getByRole("button", { name, exact: true }).click();
        const panel = page.getByRole("dialog", { name: "查原文" });
        const selected = page.locator(".guide-cards article.is-current strong");
        const lookup = page.getByRole("searchbox", { name: "查找姓名或别名" });
        await page.locator(".guide-thread summary").click();
        await click("订票，查原文");
        await panel.locator("mark").waitFor();
        assert.equal(await panel.locator("mark").textContent(), first.evidence);
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        await click("阿宁的小传，查原文");
        await click("下一处");
        await panel.locator("mark").waitFor();
        assert.equal(await panel.locator("mark").textContent(), second.evidence);
        assert.equal(await panel.getByRole("link", { name: "打开本章" }).getAttribute("href"), "/novels/A/2");
        await click("上一处");
        await panel.locator("mark").waitFor();
        await click("关闭");
        await page.locator(".guide-edge").first().getByRole("button", { name: "查看乔明的小传" }).click();
        assert.equal(await selected.textContent(), "乔明");
        await page.locator(".guide-directory summary").click();
        await click("同事23");
        assert.equal(await selected.textContent(), "同事23");
        assert.equal(await page.locator(".guide-directory").evaluate(el => el.open), false);
        await lookup.fill("同事24");
        assert.equal(await page.locator(".guide-cards strong").textContent(), "同事24");
        await lookup.fill("小乔");
        await page.getByRole("button", { name: "相关章节" }).click();
        assert.deepEqual(await page.locator(".guide-story > li > a").allTextContents(), ["第一章", "第二章"],
          "include the cited relationship in chapter one and the alias in chapter two");
        await page.locator(".guide-plot input").fill("等待");
        await page.locator(".guide-plot").getByText("推测", { exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 780 });
        await click("世界观");
        await click("组织与势力");
        assert.equal(await page.locator(".guide-topic:visible").count(), 1);
        await page.locator(".guide-world").getByRole("button", { name: "查看乔明的小传" }).click();
        assert.equal(await selected.textContent(), "乔明");
        assert(await selected.isVisible());
        await click("世界观");
        await click("邮局，查原文");
        await panel.locator("mark").waitFor();
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await click("关闭");

        // The first story phase crosses chapters, and another phase starts
        // inside chapter two. The chapter-by-chapter recap stays secondary.
        guide.analysisVersion = 3;
        guide.world.forEach((row, i) => { row.id = "w" + i; row.keywords = [row.topic, i ? "信件" : "车票"]; });
        guide.worldOverview = [{ title: "海滨小镇", text: "小乔在海边的邮局工作。", entryIds: ["w1"], eventIds: ["e2"] }];
        guide.worldGroups = [{ title: "镇上的公共设施", entryIds: ["w0", "w1"] }];
        guide.characterGroups = [{ title: "乔家姐妹", names: ["阿宁", "乔明"] }];
        guide.events.push({ ...second, id: "e4", title: "动身", text: "小乔出发。", people: ["乔明"], status: "confirmed" });
        guide.arcs = [
          { title: "一封家书", paragraphs: [{ text: "阿宁订票后，小乔发了信。", eventIds: ["e1", "e2"] }] },
          { title: "海边再会", paragraphs: [{ text: "小乔从邮局出发，去车站接阿宁。", eventIds: ["e4"] }] }
        ];
        await page.reload();
        await click("剧情发展");
        assert.equal(await page.locator(".guide-arc").count(), 2);
        assert.equal(await page.locator(".guide-footnote").first().textContent(), "[1、2]");
        assert.equal(await page.locator(".guide-chapter-list").evaluate(el => el.open), false);
        assert.equal(await page.locator(".guide-by-topic").evaluate(el => el.open), false);
        await page.locator(".guide-footnote").first().click();
        await panel.locator("mark").waitFor();
        await click("下一处");
        await panel.locator("mark").waitFor();
        assert.equal(await panel.locator("mark").textContent(), second.evidence);
        await click("关闭");
        await click("展开目录");
        await click("跳到海边再会");
        assert.equal(await page.locator(".guide-section-child:visible").count(), 0);
        assert(page.url().endsWith("#plot/2"));
        const mention = page.locator(".guide-arc").last().getByRole("button", { name: "查看乔明的小传" });
        const original = await mention.boundingBox();
        await mention.click();
        assert.equal(await selected.textContent(), "乔明");
        await page.locator(".guide-cards article.is-current .guide-edge .guide-mention").first().click();
        assert.equal(await selected.textContent(), "阿宁");
        await page.locator(".guide-return").click();
        assert(await mention.evaluate(el => el === document.activeElement));
        assert(Math.abs((await mention.boundingBox()).y - original.y) < 3, "return to the clicked name even after visiting another person");
        await click("概述");
        await page.locator(".guide-overview .guide-links button").first().click();
        assert.equal(await page.locator(".guide-topic:focus strong").textContent(), "邮局");
        await page.locator(".guide-lore-tools input").fill("信件");
        assert.equal(await page.locator(".guide-topic:visible").count(), 1);
        const [saved] = await Promise.all([page.waitForEvent("download"), click("导出世界书")]);
        const file = JSON.parse(await fs.promises.readFile(await saved.path(), "utf8"));
        assert.equal(Object.keys(file.entries).length, 2, "a search must not prune the downloaded book");
        assert.deepEqual(file.entries[1].key, ["邮局", "信件"]);
        assert(!JSON.stringify(file).includes(first.evidence));
        await page.setViewportSize({ width: 1280, height: 780 });
        await click("剧情发展");
        await page.reload();
        await page.locator(".guide-development:focus").waitFor();
        assert.equal(await page.locator(".guide-section-child:visible").count(), 2);
        await page.setViewportSize({ width: 390, height: 780 });

        // A reading chapter spans a storage boundary. Its paragraph offset in
        // the book is independent of the highlighted local paragraph number.
        guide.catalog = {
          origin: "source", updatedAt: guide.updatedAt, omit: [],
          sources: [1, 2, 3].map(index => ({ id: "A-" + index, index, start: index * 80 - 79, end: index * 80 + 1 })),
          chapters: [{ index: 1, title: "第一章", source: 0, start: 1, end: 5 },
            { index: 2, title: "第二章", source: 0, start: 5, end: 110 },
            { index: 3, title: "第三章", source: 1, start: 110, end: 241 }]
        };
        Object.assign(guide.story[1], { sourceIndex: 1, paragraph: 5 });
        await page.reload();
        await click("世界观");
        await click("邮局，查原文");
        await panel.locator("mark").waitFor();
        assert.equal(await panel.locator("mark").textContent(), second.evidence);
        assert.equal(await panel.getByRole("link", { name: "打开本章" }).getAttribute("href"), "/novels/A/1?paragraph=5");
        await click("关闭");
        guide.catalog.chapters[1].start = 6;
        await page.reload();
        await click("世界观");
        await click("邮局，查原文");
        await panel.getByText(/未能读取当前正文/).waitFor();
        assert.equal(await panel.locator("mark").count(), 0);
        assert.equal(await panel.locator(".guide-evidence-quote").textContent(), second.evidence);
        await click("关闭");
        assert.equal(progressWrites.length, before);
      } finally { await page.close(); }
    });
    await run("novel detail shows one introduction and keeps plot spoilers opt-in", async () => {
      const guideReads = () => countRequests(url => url.pathname.endsWith("/guide"));
      const before = guideReads();
      const page = await newPage("/novels/A", true);
      try {
        await detailTitle(page, "Book A");
        const draft = page.getByText("一封迟到的信，带她重返故乡。", { exact: true });
        const original = page.getByText("书库原简介", { exact: true });
        await draft.waitFor({ timeout: 5000 });
        assert.equal(await original.count(), 0);
        assert.equal(await page.getByText("阅读记录", { exact: true }).count(), 0);
        const plot = page.getByText("阿宁订了回家的车票。", { exact: true });
        assert.equal(await plot.isVisible(), false);
        await page.getByRole("button", { name: "查看原简介" }).click();
        assert(await original.isVisible());
        assert.equal(await draft.count(), 0);
        await page.getByRole("button", { name: "查看生成稿" }).click();
        const [guide] = await Promise.all([
          page.waitForEvent("popup", { timeout: 5000 }),
          page.getByRole("link", { name: /世界观、剧情与人物/ }).click()
        ]);
        try {
          guide.on("pageerror", error => faults.push(error.message));
          await guide.getByText("阿宁订了回家的车票。", { exact: true }).waitFor({ timeout: 5000 });
          assert.match(await guide.locator(".guide-stamp").textContent(), /回顾 10 字/);
          assert.equal(await page.getByText("镇上的车站").count(), 0);
          assert.equal(await guide.locator(".guide-world a").getAttribute("href"), "/novels/A/1");
          assert.equal(await guide.locator(".guide-cards details").count(), 0);
          const detail = guide.getByText("她在售票厅等了半小时。", { exact: true });
          assert.equal(await detail.count(), 0);
          await guide.getByText("查看旧版长回顾").click();
          await detail.waitFor();
          await guide.getByText("查看旧版长回顾").click();
          assert.equal(await detail.isVisible(), false);
          assert.equal(guide.url(), base + "/novels/A?guide=1");
          const role = guide.locator(".guide-cards p").filter({ hasText: "小乔的妹妹。她做事细心，替乔姐收好了信。" });
          assert(await role.isVisible());
          assert.equal(await guide.getByText("旧笔记").count(), 0);
          assert(await guide.getByText("送信人", { exact: true }).isVisible());
          const sister = role.getByRole("button", { name: "查看乔明的小传" });
          assert.equal(await sister.count(), 1);
          assert.equal(await sister.textContent(), "小乔");
          await sister.click();
          const selected = guide.locator(".guide-cards article.is-current");
          assert.equal(await selected.locator("strong").textContent(), "乔明");
          assert.equal(await selected.locator("button").count(), 1, "ambiguous aliases should not link");
          await guide.setViewportSize({ width: 390, height: 844 });
          assert(await guide.getByText("每日一班车通往海边。").isVisible());
          assert.equal(await role.isVisible(), false);
          await guide.getByRole("button", { name: "阿宁", exact: true }).click();
          assert(await role.isVisible());
          assert.equal(await selected.locator("strong").textContent(), "阿宁");
          await sister.click();
          assert.equal(await selected.locator("strong").textContent(), "乔明");
          await selected.getByRole("button", { name: "查看阿宁的小传" }).click();
          assert.equal(await selected.locator("strong").textContent(), "阿宁");
          await guide.getByRole("button", { name: "剧情回顾", exact: true }).click();
          assert.equal(await guide.getByRole("link", { name: "第一章" }).getAttribute("href"), "/novels/A/1");
        } finally { await guide.close(); }
        assert.equal(page.url(), base + "/novels/A");
        assert.equal(await plot.count(), 0);
        assert.equal(await draft.count(), 1);
        assert.equal(await original.count(), 0);
        assert.equal(guideReads(), before + 2);
      } finally { await page.close(); }
    });
    await run(`novel upload preserves BOM-selected Chinese text and legacy encodings`, async () => {
      const page = await newPage("/novels/manage");
      try {
        await page.locator(".novel-management-side-item").filter({ hasText: "书库上传" }).click();
        const content = "合成书名\n作者：测试\n\n第一章 春风\n\n中文正文😀，保留标点与换行。";
        const littleEndian = Buffer.from(content, "utf16le");
        const bigEndian = Buffer.from(littleEndian).swap16();
        const legacy = "Chapter 1\n\n中文测试";
        const before = uploadWrites.length;
        const files = [
          { name: "synthetic-utf16le.txt", mimeType: "text/plain", buffer: Buffer.concat([Buffer.from([0xff, 0xfe]), littleEndian]) },
          { name: "synthetic-utf16be.txt", mimeType: "text/plain", buffer: Buffer.concat([Buffer.from([0xfe, 0xff]), bigEndian]) },
          { name: "synthetic-utf8.txt", mimeType: "text/plain", buffer: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(content)]) },
          { name: "synthetic-gbk.txt", mimeType: "text/plain", buffer: Buffer.concat([Buffer.from("Chapter 1\n\n"), Buffer.from("d6d0cec4b2e2cad4", "hex")]) }
        ];
        await page.locator(".novel-upload-input").setInputFiles(files);
        await page.locator('[data-novel-upload="picker"]:enabled').waitFor();
        const submitted = uploadWrites.slice(before);
        assert.deepEqual(submitted.map(entry => ({ encoding: entry.encoding, text: entry.text })), [
          { encoding: "utf-16le", text: content }, { encoding: "utf-16be", text: content },
          { encoding: "utf-8", text: content }, { encoding: "gb18030", text: legacy }
        ], "TXT import must honor a UTF-16 BOM instead of submitting Chinese mojibake, while preserving UTF-8 and legacy GB18030 decoding");
        assert.deepEqual(submitted.map(entry => entry.sizeBytes), files.map(file => file.buffer.length));
        const { createNovelStore } = await import("../src/modules/novels/server/store.js");
        const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-novel-upload-encoding-"));
        try {
          const store = createNovelStore({ dbPath: path.join(temporary, "parser.sqlite") });
          for (const body of submitted.slice(0, 3)) {
            const imported = store.uploadBook(body);
            const parsed = imported.chapters.find(chapter => chapter.title === "第一章 春风");
            assert(parsed, "the real upload parser must recognize the original Chinese chapter title from the browser's submitted text");
            assert.equal(store.chapterDetail(imported.book.id, parsed.index).chapter.content, "中文正文😀，保留标点与换行。",
              "the real temporary SQLite chapter must preserve the submitted Chinese and valid surrogate pair");
            assert.equal(imported.book.author, "测试");
          }
        } finally {
          for (const name of ["parser.sqlite", "parser.sqlite-journal", "parser.sqlite-wal", "parser.sqlite-shm"]) {
            try { fs.unlinkSync(path.join(temporary, name)); } catch (error) { if (error.code !== "ENOENT") throw error; }
          }
          fs.rmdirSync(temporary);
        }
      } finally { await page.close(); }
    });
    await run(`novel upload rejects damaged BOM text before posting and remains retryable`, async () => {
      const page = await newPage("/novels/manage");
      try {
        await page.locator(".novel-management-side-item").filter({ hasText: "书库上传" }).click();
        const before = uploadWrites.length;
        for (const [name, bytes] of [
          ["odd-le.txt", [0xff, 0xfe, 0x2d]], ["odd-be.txt", [0xfe, 0xff, 0x4e]],
          ["high-le.txt", [0xff, 0xfe, 0x00, 0xd8, 0x41, 0x00]], ["low-be.txt", [0xfe, 0xff, 0xdc, 0x00]]
        ]) {
          await page.locator(".novel-upload-input").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(bytes) });
          await page.locator('[data-novel-upload="picker"]:enabled').waitFor();
          assert.equal(uploadWrites.length, before, "damaged UTF-16 must fail locally instead of posting replacement text");
        }
        const corrected = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("第一章 合成\n\n修正后的正文。", "utf16le")]);
        await page.locator(".novel-upload-input").setInputFiles({ name: "corrected.txt", mimeType: "text/plain", buffer: corrected });
        await page.locator('[data-novel-upload="picker"]:enabled').waitFor();
        assert.equal(uploadWrites.length, before + 1);
        assert.equal(uploadWrites.at(-1).text, "第一章 合成\n\n修正后的正文。");
      } finally { await page.close(); }
    });
    await run(`novel upload continues a mixed batch`, async () => {
      const page = await newPage("/novels/manage");
      try {
        await page.locator(".novel-management-side-item").filter({ hasText: "书库上传" }).click();
        const before = uploadWrites.length;
        const files = Array.from({ length: 5 }, (_, index) => ({ name: `broken-${index}.txt`, mimeType: "text/plain", buffer: Buffer.from([0xff, 0xfe, 0x41]) }));
        files.splice(2, 0, { name: "valid.txt", mimeType: "text/plain", buffer: Buffer.from("第一章 合成\n\n中途的有效正文。") });
        await page.locator(".novel-upload-input").setInputFiles(files);
        await page.locator('[data-novel-upload="picker"]:enabled').waitFor();
        assert.deepEqual(uploadWrites.slice(before).map(body => [body.fileName, body.text, body.encoding]), [["valid.txt", "第一章 合成\n\n中途的有效正文。", "utf-8"]],
          "invalid encoded files must not stop or duplicate the later valid file in the same selected batch");
      } finally { await page.close(); }
    });
    await run(`novel upload decoding also protects the existing reimport picker`, async () => {
      const page = await newPage("/novels/A");
      try {
        await detailTitle(page, "Book A"); await page.locator(".novel-detail-tools summary").click();
        await page.getByRole("button", { name: "重新导入", exact: true }).click();
        const dialog = page.locator("dialog.novel-reimport-dialog");
        const before = countRequests(url => url.pathname === "/api/novels/A/reimport");
        await dialog.locator('input[type="file"]').setInputFiles({ name: "broken-be.txt", mimeType: "text/plain", buffer: Buffer.from([0xfe, 0xff, 0xd8, 0x00]) });
        await dialog.getByText(/UTF-16BE 文本不完整或包含无效字符/).waitFor();
        assert.equal(countRequests(url => url.pathname === "/api/novels/A/reimport"), before);
        const text = "第一章 合成\n\n重新导入的中文😀正文。";
        const corrected = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]);
        await dialog.locator('input[type="file"]').setInputFiles({ name: "corrected-be.txt", mimeType: "text/plain", buffer: corrected });
        await dialog.getByText(/重新导入完成/).waitFor();
        assert.equal(uploadWrites.at(-1).text, text, "reimport must use the same strict BOM decoding as the batch picker");
        assert.equal(uploadWrites.at(-1).encoding, "utf-16be");
      } finally { await page.close(); }
    });
    assert(checks > 0, `no novel fixture cases matched: ${casePattern}`); assert.deepEqual(faults, [], "Chromium page errors must not be hidden"); assert.deepEqual(unexpected, [], "fixture must use only modelled loopback endpoints and static sources");
    console.log(`Novel reader fixture passed (${checks} cases; private Chromium, actual novel host and synthetic TXT uploads)`); return { checks };
  } finally { if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }

  function countRequests(match) { return [...requests].filter(([url]) => match(new URL(url, base))).reduce((sum, [, count]) => sum + count, 0); }
  async function newPage(route, admin = route === "/novels/manage") {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.on("pageerror", error => faults.push(error.message));
    if (admin) {
      await page.context().addCookies([{ name: "fixtureNovelLibraryAdmin", value: "1", url: base }]);
    }
    await page.goto(base + route);
    await ready(page);
    return page;
  }
}

async function ready(page) { await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading"), null, { timeout: 5000 }); }
async function detailTitle(page, title) { await page.waitForFunction(title => document.querySelector(".novel-detail-title")?.textContent === title, title, { timeout: 5000 }); }
function sendText(res, body, type, cache = "no-store") { if (res.destroyed) return; res.writeHead(200, { "Content-Type": type, "Cache-Control": cache }); res.end(body); }
function sendJson(res, body, status = 200) { if (res.destroyed) return; res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); }
function book(id) { return { id, title: `Book ${id}`, author: "Synthetic", category: "Fixture", sourceRealm: "server:fixture", catalogRevision: `rev-${id}`, chapterCount: 3, charCount: 18000, sizeBytes: 54000, coverUrl: `/synthetic/${id}.svg`, progress: null }; }
function chapter(id, index) { return { id: `${id}-${index}`, bookId: id, index, title: `正文 ${index}`, charCount: 6000, content: Array.from({ length: 80 }, (_, paragraph) => `Synthetic ${id} chapter ${index} paragraph ${paragraph + 1}. 这是完全合成的小说正文，用于验证阅读页面与滚动位置，不来自真实资料库。`).join("\n\n") }; }
function chapterResponse(id, index) { return { serverClockMs: Date.now(), book: book(id), sourceRealm: "server:fixture", catalogRevision: `rev-${id}`, chapter: chapter(id, index), chapters: [], chapterTotal: 3, prev: index > 1 ? chapter(id, index - 1) : null, next: index < 3 ? chapter(id, index + 1) : null }; }
function libraryData() { return { books: [book("A"), book("B")], total: 2, limit: 48, offset: 0, summary: { totals: { books: 2, chapters: 6, chars: 36000, bytes: 108000 }, categories: [{ name: "Fixture", count: 2 }], recent: [] } }; }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runNovelReaderFixture({ casePattern: process.argv.find(value => value.startsWith("--case="))?.slice(7) || "" });
