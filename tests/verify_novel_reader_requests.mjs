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
  let browser = null, checks = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), key = `${url.pathname}${url.search}`;
    requests.set(key, (requests.get(key) || 0) + 1);
    try {
      const reimport = req.method === "POST" && /^\/api\/novels\/[AB]\/reimport$/.test(url.pathname);
      const upload = req.method === "POST" && url.pathname === "/api/novels/upload";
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
      const chapterMatch = /^\/api\/novels\/([AB])\/chapters\/([123])$/.exec(url.pathname);
      if (chapterMatch) { sendJson(res, chapterResponse(chapterMatch[1], Number(chapterMatch[2]))); return; }
      const catalogMatch = /^\/api\/novels\/([AB])\/catalog$/.exec(url.pathname);
      if (catalogMatch) { const id = catalogMatch[1]; sendJson(res, { sourceRealm: book(id).sourceRealm, catalogRevision: book(id).catalogRevision, chapters: [1, 2, 3].map(index => chapter(id, index)), total: 3 }); return; }
      const bookMatch = /^\/api\/novels\/([AB])$/.exec(url.pathname);
      if (bookMatch) { sendJson(res, { serverClockMs: Date.now(), book: book(bookMatch[1]), chapterTotal: 3 }); return; }
      if (url.pathname === "/api/novels") { sendJson(res, libraryData()); return; }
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
  try {
    browser = await chromium.launch({ executablePath, headless: true });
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
  async function newPage(route) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.on("pageerror", error => faults.push(error.message));
    if (route === "/novels/manage") {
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
function chapter(id, index) { return { id: `${id}-${index}`, bookId: id, index, title: `${id} Chapter ${index}`, charCount: 6000, content: Array.from({ length: 80 }, (_, paragraph) => `Synthetic ${id} chapter ${index} paragraph ${paragraph + 1}. 这是完全合成的小说正文，用于验证阅读页面与滚动位置，不来自真实资料库。`).join("\n\n") }; }
function chapterResponse(id, index) { return { serverClockMs: Date.now(), book: book(id), sourceRealm: "server:fixture", catalogRevision: `rev-${id}`, chapter: chapter(id, index), chapters: [], chapterTotal: 3, prev: index > 1 ? chapter(id, index - 1) : null, next: index < 3 ? chapter(id, index + 1) : null }; }
function libraryData() { return { books: [book("A"), book("B")], total: 2, limit: 48, offset: 0, summary: { totals: { books: 2, chapters: 6, chars: 36000, bytes: 108000 }, categories: [], recent: [] } }; }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runNovelReaderFixture({ casePattern: process.argv.find(value => value.startsWith("--case="))?.slice(7) || "" });
