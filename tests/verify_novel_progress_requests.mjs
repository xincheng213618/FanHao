import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { createNovelStore } from "../src/modules/novels/server/store.js";

// Real Chromium + current novel page. Only generated text and private loopback
// progress writes; default persistence is the actual store in a fresh SQLite.
// --memory-ledger is a packet-order baseline, never server acceptance evidence.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");

export async function runNovelProgressFixture({ legacyNovel = false, legacyClockSlot = false, memoryLedger = false, plainHttp = false, sourceOverrides = {}, casePattern = "" } = {}) {
  const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
  assert(executablePath, "Chrome or Edge required for private novel progress fixture");
  const overrides = new Map(sourceOverrides instanceof Map ? sourceOverrides : Object.entries(sourceOverrides));
  if (legacyNovel) {
    const result = spawnSync("git", ["show", "HEAD:public/modules/novels/novel-page.js"], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr); overrides.set("/modules/novels/novel-page.js", result.stdout);
  }
  if (legacyClockSlot) {
    const sourcePath = "/modules/novels/novel-page.js", source = overrides.get(sourcePath) || fs.readFileSync(path.join(publicRoot, "modules/novels/novel-page.js"), "utf8");
    assert.equal((source.match(/^[ \t]*invalidateProgressClock\(\);[ \t]*\r?$/gm) || []).length, 2, "clock-slot negative control must remove only the two navigation invalidation calls");
    overrides.set(sourcePath, source.replace(/^[ \t]*invalidateProgressClock\(\);[ \t]*\r?$/gm, ""));
  }
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-novel-progress-browser-"));
  const cases = [], gates = new Set(), clockGates = new Set(), chapterGates = new Set(), faults = [], unexpected = [];
  let current = null, checks = 0, browser = null;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    try {
      const progressMatch = /^\/api\/novels\/([^/]+)\/progress$/.exec(url.pathname);
      assert(req.method === "GET" || (req.method === "POST" && progressMatch), `unmodelled mutation: ${req.method} ${url.pathname}`);
      if (progressMatch && req.method === "POST") {
        const test = owner(decodeURIComponent(progressMatch[1]));
        let input = ""; for await (const chunk of req) input += chunk;
        const entry = { bookId: decodeURIComponent(progressMatch[1]), body: JSON.parse(input), committed: false };
        test.received.push(entry);
        const gate = [...gates].find(value => !value.used && value.match(entry));
        if (gate) { gate.used = true; gate.entry = entry; gate.requestedResolve(); await gate.promise; }
        if (gate?.error) { entry.error = gate.error; sendJson(res, { error: gate.error }, 503); return; }
        try {
          const progress = memoryLedger ? { ...entry.body, bookId: entry.bookId } : test.store.saveProgress(entry.bookId, entry.body);
          assert(progress, "synthetic progress book must exist"); entry.committed = true; entry.result = progress;
          if (memoryLedger) test.ledger.set(entry.bookId, progress);
          test.committed.push(entry); sendJson(res, { ok: true, progress });
        } catch (error) { entry.error = error.message; entry.code = error.code; sendJson(res, { error: error.message, code: error.code }, error.statusCode || 500); }
        return;
      }
      if (url.pathname === "/probe") { sendText(res, harness(current.library()), "text/html; charset=utf-8"); return; }
      if (url.pathname === "/left") { sendText(res, "<!doctype html><title>Left synthetic reader</title>", "text/html"); return; }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const chapterMatch = /^\/api\/novels\/([^/]+)\/chapters\/(\d+)$/.exec(url.pathname);
      if (chapterMatch) {
        const id = decodeURIComponent(chapterMatch[1]), index = Number(chapterMatch[2]), test = owner(id);
        const gate = [...chapterGates].find(value => !value.used && value.bookId === id && value.index === index);
        if (gate?.beforeRead) { gate.used = true; await gate.promise; }
        let detail;
        try {
          detail = test.store.chapterDetail(id, index, { sourceRealm: url.searchParams.get("sourceRealm") || undefined,
            catalogRevision: url.searchParams.get("catalogRevision") || undefined, chapterId: url.searchParams.get("chapterId") || undefined });
        } catch (error) {
          if (error.statusCode !== 409) throw error;
          if (gate) gate.conflict = error.message;
          sendJson(res, { error: error.message }, 409);
          return;
        }
        if (test.recoveryBook === detail.book.id) { detail.book.progressRecovery = { status: "needs_review", reason: "synthetic_confirmation" }; detail.book.progress = null; }
        if (gate && !gate.beforeRead) { gate.used = true; gate.detail = detail; await gate.promise; }
        sendJson(res, detail);
        return;
      }
      const catalogMatch = /^\/api\/novels\/([^/]+)\/catalog$/.exec(url.pathname);
      if (catalogMatch) { const id = decodeURIComponent(catalogMatch[1]); sendJson(res, owner(id).store.catalog(id, url)); return; }
      const bookMatch = /^\/api\/novels\/([^/]+)$/.exec(url.pathname);
      if (bookMatch) {
        const id = decodeURIComponent(bookMatch[1]), store = owner(id).store;
        const gate = url.searchParams.get("catalog") === "0" && [...clockGates].find(value => !value.used && value.bookId === id);
        if (gate) { gate.used = true; res.once("close", () => { gate.closed = true; }); await gate.promise; }
        const data = url.searchParams.get("catalog") === "0" ? store.bookMeta(id) : store.bookDetail(id);
        if (gate) gate.data = data; sendJson(res, data); return;
      }
      if (url.pathname === "/api/novels") { sendJson(res, current.library()); return; }
      if (url.pathname === "/api/modules") { sendJson(res, { product: { id: "suite" }, modules: [] }); return; }
      if (url.pathname.startsWith("/api/")) { unexpected.push(url.pathname); sendJson(res, { error: "unmodelled synthetic API" }, 404); return; }
      if (url.pathname === "/synthetic.svg") { sendText(res, '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#729b7c"/></svg>', "image/svg+xml"); return; }
      if (overrides.has(url.pathname)) { sendText(res, overrides.get(url.pathname), "text/javascript"); return; }
      const target = /^\/novels(?:\/|$)/.test(url.pathname) ? path.join(publicRoot, "index.html") : path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
      assert(target.startsWith(publicRoot + path.sep), "static paths must stay inside public");
      const type = target.endsWith(".html") ? "text/html; charset=utf-8" : target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "application/octet-stream";
      sendText(res, await fs.promises.readFile(target), type);
    } catch (error) { unexpected.push(`${url.pathname}: ${error.message}`); sendJson(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); const base = `http://${plainHttp ? "fanhao-novel.test" : "127.0.0.1"}:${server.address().port}`;
  const run = async (name, task) => {
    if (casePattern && !name.includes(casePattern)) return;
    const caseNumber = cases.length + 1;
    const dbPath = path.resolve(temporary, `case-${caseNumber}.sqlite`); assert(dbPath.startsWith(temporary + path.sep));
    const sourceUrl = id => `https://synthetic.invalid/case-${caseNumber}/${id}`;
    const store = createNovelStore({ dbPath }), books = new Map();
    for (const id of ["A", "B"]) books.set(id, store.importCollectedBook({ title: `Book ${id}`, sourceUrl: sourceUrl(id), chapters: [1, 2].map(index => ({ title: `${id} Chapter ${index}`, content: syntheticText(id, index) })) }).book.id);
    current = { dbPath, store, books, sourceUrl, received: [], committed: [], ledger: new Map(), recoveryBook: "", library: () => ({ books: [...books.values()].map(id => ({ ...store.bookDetail(id).book, coverUrl: "/synthetic.svg" })), total: 2, limit: 48, offset: 0, summary: store.summary() }) };
    cases.push(current); await task(current); checks++; console.log(`PASS ${name}`);
  };
  try {
    browser = await chromium.launch({ executablePath, headless: true,
      args: plainHttp ? ["--host-resolver-rules=MAP fanhao-novel.test 127.0.0.1", "--no-proxy-server"] : [] });
    await run("actual host late normal progress cannot roll back pagehide keepalive", async test => {
      const older = hold(entry => entry.bookId === test.books.get("A")), page = await newPage(test, true);
      try {
        await requested(older); const ratio = await scrollRatio(page, .8);
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide")));
        await until(() => test.committed.some(entry => entry.bookId === test.books.get("A") && entry.body.scrollRatio > .7), "keepalive must commit the latest visible progress before the older normal write releases");
        const latest = saved(test, "A"); older.release(); await until(() => older.entry.committed || older.entry.error, "older write must finish");
        console.log(`ORDER latest=${latest.scrollRatio.toFixed(3)} old=${older.entry.body.scrollRatio.toFixed(3)} final=${saved(test, "A").scrollRatio.toFixed(3)} ledger=${memoryLedger ? "memory" : "actual SQLite"}`);
        assert.equal(saved(test, "A").scrollRatio, latest.scrollRatio, "the delayed older normal packet must not replace the latest keepalive progress");
        assert(Math.abs(latest.scrollRatio - ratio) < .02, "keepalive must record the measured current reader ratio");
        if (!memoryLedger) {
          const keepalive = test.committed.find(entry => entry !== older.entry && entry.body.scrollRatio > .7);
          assert.match(keepalive.body.progressSessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, "page must use the actual UUID progress session contract");
          assert(Number.isSafeInteger(keepalive.body.progressSessionStartedAt));
          assert(Number.isSafeInteger(keepalive.body.progressSequence) && keepalive.body.progressSequence > older.entry.body.progressSequence);
          assert.equal(keepalive.body.progressSessionId, older.entry.body.progressSessionId, "normal and keepalive must share one document session");
          assert.equal(keepalive.body.progressSessionStartedAt, older.entry.body.progressSessionStartedAt);
          assert.equal(keepalive.result.applied, true); assert.equal(older.entry.result?.applied, false, "actual SQLite must return the current progress with applied:false for the late lower sequence");
        }
      } finally { older.release(); await page.close(); }
    });

    await run("real document leave keeps latest after older packet commits", async test => {
      const older = hold(entry => entry.bookId === test.books.get("A")), page = await newPage(test, true);
      try {
        await requested(older); await scrollRatio(page, .75); await page.goto(`${base}/left`);
        await until(() => test.committed.some(entry => entry.body.scrollRatio > .7), "real document leave must deliver a loopback keepalive packet");
        const latest = saved(test, "A"); older.release(); await until(() => older.entry.committed || older.entry.error, "older write must finish after reader document disappears");
        assert.equal(saved(test, "A").scrollRatio, latest.scrollRatio, "unloaded reader's older normal packet must not roll back its final progress");
      } finally { older.release(); await page.close(); }
    });

    await run("200 visible progress flushes conflate slow normal write", async test => {
      const older = hold(entry => entry.bookId === test.books.get("A")), page = await newPage(test);
      try {
        await openChapter(page, test.books.get("A"), 1); await requested(older);
        const ratio = await page.evaluate(async () => {
          let ratio = 0;
          for (let index = 0; index < 200; index++) {
            const reader = document.querySelector(".novel-reader-page"), top = reader.getBoundingClientRect().top + scrollY, height = Math.max(1, reader.scrollHeight - innerHeight);
            ratio = .1 + .8 * index / 199; scrollTo(0, top + height * ratio); dispatchEvent(new Event("scroll")); fixture.page.resetReader();
          }
          return ratio;
        });
        assert.equal(test.received.length, 1, "one normal packet must remain in flight while newer positions accumulate");
        older.release(); await until(() => saved(test, "A")?.scrollRatio > .85, "latest conﬂated progress must persist"); await stable(test);
        assert(test.received.length <= 3, `200 samples must have a bounded write backlog, received ${test.received.length}`);
        assert(Math.abs(saved(test, "A").scrollRatio - ratio) < .02);
      } finally { older.release(); await page.close(); }
    });

    await run("slow normal write retains last progress for both books", async test => {
      const older = hold(entry => entry.bookId === test.books.get("A")), page = await newPage(test);
      try {
        await openChapter(page, test.books.get("A"), 1); await requested(older); const expected = new Map();
        for (const [id, index, ratio] of [["A", 1, .2], ["B", 1, .35], ["A", 2, .65], ["B", 2, .8]]) {
          await openChapter(page, test.books.get(id), index); expected.set(id, { index, ratio: await scrollRatio(page, ratio) }); await page.evaluate(() => fixture.page.resetReader());
        }
        older.release(); await until(() => [...expected].every(([id, value]) => saved(test, id)?.chapterIndex === value.index && Math.abs(saved(test, id).scrollRatio - value.ratio) < .02), "each book's latest chapter/ratio must survive conflation"); await stable(test);
        assert(test.received.length <= 5, `two-book latest writes must stay bounded, received ${test.received.length}`);
      } finally { older.release(); await page.close(); }
    });

    for (const outcome of ["pending", "settled", "failed"]) {
      await run(`quick return keeps the latest position after ${outcome} pagehide keepalive`, async test => {
        const bookA = test.books.get("A"), bookB = test.books.get("B"), page = await newPage(test);
        const older = hold(entry => entry.bookId === bookA && entry.body.scrollRatio > .2 && entry.body.scrollRatio < .4);
        const kept = hold(entry => entry.bookId === bookA && entry.body.scrollRatio > .8, outcome === "failed" ? "Synthetic pagehide keepalive failure" : "");
        const hideAndReturn = () => page.evaluate(() => {
          dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        try {
          await openChapter(page, bookA, 1);
          await until(() => test.committed.length > 0, "initial progress must commit");
          await stable(test);
          await scrollRatio(page, .25); await requested(older);
          const expected = await scrollRatio(page, .84);
          await openChapter(page, bookB, 1);
          await hideAndReturn();
          await requested(kept);
          assert.equal(await page.evaluate(sequence => __progressPackets.some(packet => packet.body.progressSequence === sequence && packet.keepalive),
            kept.entry.body.progressSequence), true, "the hidden page must send A's newest position by keepalive");
          if (outcome !== "pending") await settleProgress(page, kept);
          if (outcome === "failed") {
            assert.equal(kept.entry.error, "Synthetic pagehide keepalive failure");
            const sentForA = () => page.evaluate(id => __progressPackets.filter(packet => packet.url.endsWith(`/api/novels/${encodeURIComponent(id)}/progress`)).length, bookA);
            const sent = await sentForA();
            await hideAndReturn();
            assert.equal(await sentForA(), sent, "a later pagehide must not resend failed progress from another book");
          }

          await openChapter(page, bookA, 1);
          const restored = await page.evaluate(() => {
            const reader = document.querySelector(".novel-reader-page");
            return Math.max(0, -reader.getBoundingClientRect().top / Math.max(1, reader.scrollHeight - innerHeight));
          });
          assert(Math.abs(restored - expected) < .02, `a quick return must restore the keepalive position, restored ${restored}, expected ${expected}`);
          if (outcome === "pending") await settleProgress(page, kept);
          await settleProgress(page, older);
          if (outcome === "failed") await until(() => saved(test, "A")?.scrollRatio > .8, "the restored position must be committed by the normal reader save");
          await stable(test);
          assert(Math.abs(saved(test, "A").scrollRatio - expected) < .02, "restoring the book must not write an older position over the keepalive");
        } finally { older.release(); kept.release(); await page.close(); }
      });
    }

    await run("quick return recovers an ordinary progress write that failed after switching books", async test => {
      const bookA = test.books.get("A"), bookB = test.books.get("B"), page = await newPage(test);
      const earlier = hold(entry => entry.bookId === bookA && entry.body.scrollRatio > .2 && entry.body.scrollRatio < .4);
      const failed = hold(entry => entry.bookId === bookA && entry.body.scrollRatio > .8, "Synthetic ordinary progress failure after switching books");
      try {
        await openChapter(page, bookA, 1);
        await until(() => test.committed.length > 0, "initial progress must commit");
        await stable(test);
        await scrollRatio(page, .25); await requested(earlier);
        const intended = await scrollRatio(page, .84);
        await openChapter(page, bookB, 1);
        await settleProgress(page, earlier); await requested(failed);
        await settleProgress(page, failed);
        await page.evaluate(() => dispatchEvent(new Event("online")));
        await stable(test);
        assert.equal(failed.entry.error, "Synthetic ordinary progress failure after switching books");
        assert(Math.abs(saved(test, "A").scrollRatio - .25) < .02);
        assert.equal(test.received.filter(entry => entry.bookId === bookA && entry.body.scrollRatio > .8).length, 1,
          "reconnecting must not resend the failed position while the reader is in another book");

        await openChapter(page, bookA, 1);
        const restored = await page.evaluate(() => {
          const reader = document.querySelector(".novel-reader-page");
          return Math.max(0, -reader.getBoundingClientRect().top / Math.max(1, reader.scrollHeight - innerHeight));
        });
        assert(Math.abs(restored - intended) < .02, `quick return must restore the last measured position after a failed ordinary save, restored ${restored}`);
        await until(() => saved(test, "A")?.scrollRatio > .8, "the reader must persist the restored position");
        const recovered = test.committed.filter(entry => entry.bookId === bookA).at(-1);
        assert(recovered.body.progressSequence > failed.entry.body.progressSequence);
        assert(Math.abs(saved(test, "A").scrollRatio - intended) < .02);
      } finally { earlier.release(); failed.release(); await page.close(); }
    });

    for (const timing of ["before", "after"]) {
      await run(`online restores current progress when the failure arrives ${timing} reconnecting`, async test => {
        const bookA = test.books.get("A"), page = await newPage(test);
        const isCurrentPosition = entry => entry.bookId === bookA && entry.body.scrollRatio > .8;
        const failed = hold(isCurrentPosition, "Synthetic progress connection failure");
        const reconnect = () => page.evaluate(() => dispatchEvent(new Event("online")));
        try {
          await openChapter(page, bookA, 1);
          await until(() => test.committed.length > 0, "initial progress must commit");
          await stable(test);
          const expected = await scrollRatio(page, .84);
          await requested(failed);
          if (timing === "after") await reconnect();
          await settleProgress(page, failed);
          if (timing === "before") {
            await page.locator(".novel-progress-save-retry").waitFor({ state: "visible" });
            assert.equal(test.received.filter(isCurrentPosition).length, 1);
            await reconnect();
          }

          await until(() => saved(test, "A")?.scrollRatio > .8, "reconnecting must save the current position without user input");
          await page.locator(".novel-reader-progress-status").waitFor({ state: "detached" });
          assert(Math.abs(saved(test, "A").scrollRatio - expected) < .02);
          const recovered = test.committed.find(isCurrentPosition);
          assert.equal(recovered.body.progressSessionId, failed.entry.body.progressSessionId);
          assert(recovered.body.progressSequence > failed.entry.body.progressSequence);
          await reconnect();
          await stable(test);
          assert.equal(test.received.filter(isCurrentPosition).length, 2, "an acknowledged position must not be retried again");
        } finally { failed.release(); await page.close(); }
      });
    }

    await run("online restores current progress after Chromium loses its network connection", async test => {
      const bookA = test.books.get("A"), page = await newPage(test);
      try {
        await openChapter(page, bookA, 1);
        await until(() => test.committed.length > 0, "initial progress must commit");
        await stable(test);
        await page.context().setOffline(true);
        await page.waitForFunction(() => !navigator.onLine);
        const expected = await scrollRatio(page, .84);
        await page.locator(".novel-progress-save-retry").waitFor({ state: "visible" });
        assert(saved(test, "A").scrollRatio < .8, "the offline save must not reach SQLite");

        await page.context().setOffline(false);
        await until(() => saved(test, "A")?.scrollRatio > .8, "Chromium's online event must save the current position");
        await page.locator(".novel-reader-progress-status").waitFor({ state: "detached" });
        assert(Math.abs(saved(test, "A").scrollRatio - expected) < .02);
      } finally { await page.close(); }
    });

    await run("a failed keepalive mirror cannot override newer saved progress after its normal acknowledgement", test => verifyMirrorRecovery(test, false));
    await run("a failed keepalive mirror cannot override newer saved progress after an earlier mirror succeeded", test => verifyMirrorRecovery(test, true));

    async function verifyMirrorRecovery(test, repeatedHide) {
      const bookA = test.books.get("A"), bookB = test.books.get("B"), page = await newPage(test);
      const first = hold(entry => entry.bookId === bookA && entry.body.scrollRatio > .8);
      let normal, confirmed, mirror;
      try {
        await openChapter(page, bookA, 1);
        await until(() => test.committed.length > 0, "initial progress must commit");
        await stable(test);
        await scrollRatio(page, .84); await requested(first);
        normal = hold(entry => entry.bookId === bookA && entry.body.progressSequence > first.entry.body.progressSequence,
          repeatedHide ? "Synthetic normal failure" : "");
        await openChapter(page, bookB, 1);
        await settleProgress(page, first); await requested(normal);
        const sequence = normal.entry.body.progressSequence;
        const sameWrite = entry => entry.bookId === bookA && entry.body.progressSequence === sequence;
        const hideAndShow = () => page.evaluate(() => {
          dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        confirmed = normal;
        if (repeatedHide) {
          confirmed = hold(sameWrite);
          await hideAndShow();
          await requested(confirmed);
          assert.deepEqual(confirmed.entry.body, normal.entry.body);
        }
        mirror = hold(sameWrite, "Synthetic keepalive mirror failure");
        await hideAndShow();
        await requested(mirror);
        assert.deepEqual(mirror.entry.body, normal.entry.body, "pagehide must mirror the exact normal packet");
        await settleProgress(page, confirmed);
        const { sourceRealm, catalogRevision, chapterId } = normal.entry.body;
        const external = test.store.saveProgress(bookA, { sourceRealm, catalogRevision, chapterId, chapterIndex: 1, scrollRatio: .61 });
        assert(Date.parse(external.updatedAt) > Date.parse(confirmed.entry.result.updatedAt));
        mirror.release();
        if (repeatedHide) normal.release();
        await page.waitForFunction(({ id, sequence, count }) => __progressReceipts.filter(receipt => receipt.bookId === id && receipt.sequence === sequence).length === count,
          { id: bookA, sequence, count: repeatedHide ? 3 : 2 });
        await frames(page);
        assert.equal(mirror.entry.error, "Synthetic keepalive mirror failure");
        if (repeatedHide) assert.equal(normal.entry.error, "Synthetic normal failure");

        await openChapter(page, bookA, 1);
        const restored = await page.evaluate(() => {
          const reader = document.querySelector(".novel-reader-page");
          return Math.max(0, -reader.getBoundingClientRect().top / Math.max(1, reader.scrollHeight - innerHeight));
        });
        assert(Math.abs(restored - .61) < .02, `a failed mirror of an acknowledged write must yield to newer stored progress, restored ${restored}`);
        await until(() => test.committed.some(entry => entry.bookId === bookA && entry.body.progressSequence > sequence), "the reader must save its restored position");
        assert(Math.abs(saved(test, "A").scrollRatio - .61) < .02);
      } finally { first.release(); normal?.release(); confirmed?.release(); mirror?.release(); await page.close(); }
    }

    for (const mode of ["pending write", "settled write and stale read", "fresher server read", "explicit start", "account revision changed", "catalog revision changed"]) {
      await run(`quick return: ${mode} keeps the intended chapter position`, async test => {
        const bookA = test.books.get("A"), bookB = test.books.get("B"), page = await newPage(test);
        let recent, chapterRead;
        try {
          await openChapter(page, bookA, 1);
          await until(() => test.committed.length > 0, "initial progress must commit");
          await stable(test);
          await scrollRatio(page, .25);
          await until(() => saved(test, "A")?.scrollRatio > .2, "earlier chapter position must commit");
          await stable(test);
          recent = hold(entry => entry.bookId === bookA && entry.body.scrollRatio > .8);
          const intended = await scrollRatio(page, .84);
          await requested(recent);
          await openChapter(page, bookB, 1);

          let expected = intended;
          if (mode === "explicit start") expected = 0;
          if (mode === "account revision changed") {
            await page.evaluate(async () => {
              const { publishWebAccountChange } = await import("/platform/accounts/session-context.js");
              publishWebAccountChange();
            });
            expected = .25;
          }
          if (mode === "catalog revision changed") {
            const updated = test.store.importCollectedBook({ title: "Book A", sourceUrl: test.sourceUrl("A"), chapters: [
              { title: "A Chapter 1", content: syntheticText("A", 1) },
              { title: "A Chapter 2", content: syntheticText("A", 2) + "\n\nReplacement elsewhere in the catalogue." }
            ] });
            assert.equal(updated.book.id, bookA);
            assert.equal(updated.chapters[0].id, recent.entry.body.chapterId, "the same chapter ID alone is insufficient to restore old progress");
            assert.notEqual(updated.catalogRevision, recent.entry.body.catalogRevision);
            expected = .25;
          }
          if (mode === "settled write and stale read" || mode === "fresher server read") {
            chapterRead = holdChapter(bookA, 1, mode === "fresher server read");
          }
          const returning = page.evaluate(async ([id, restoreProgress]) => {
            const opened = await fixture.page.openChapter(id, 1, { skipRoute: true, restoreProgress });
            window.__returnedBook = fixture.state.novel.book;
            return opened;
          }, [bookA, mode !== "explicit start"]);
          if (chapterRead) {
            await requested(chapterRead);
            if (!chapterRead.beforeRead) assert(Math.abs(chapterRead.detail.book.progress.scrollRatio - .25) < .02, "chapter response captured the old SQLite row");
            recent.release();
            await until(() => test.committed.filter(entry => entry.bookId === bookA && entry.body.progressSequence >= recent.entry.body.progressSequence).length === 2,
              "in-flight and queued A writes must both commit before the old chapter JSON returns");
            const last = test.committed.filter(entry => entry.bookId === bookA).at(-1);
            await page.waitForFunction(({ bookId, sequence }) => __progressReceipts.some(receipt => receipt.bookId === bookId && receipt.sequence === sequence),
              { bookId: bookA, sequence: last.body.progressSequence });
            await frames(page);
            if (chapterRead.beforeRead) {
              const { sourceRealm, catalogRevision, chapterId } = recent.entry.body;
              const updated = test.store.saveProgress(bookA, { sourceRealm, catalogRevision, chapterId, chapterIndex: 1, scrollRatio: .61 });
              assert(Date.parse(updated.updatedAt) > Date.parse(last.result.updatedAt));
              expected = .61;
            }
            chapterRead.release();
          }
          assert.equal(await returning, true);
          await frames(page);
          const restored = await page.evaluate(() => {
            const reader = document.querySelector(".novel-reader-page");
            return Math.max(0, -reader.getBoundingClientRect().top / Math.max(1, reader.scrollHeight - innerHeight));
          });
          await page.waitForFunction(() => fixture.state.novel.book !== __returnedBook);
          recent.release();
          await stable(test);
          assert(Math.abs(restored - expected) < .02, `${mode}: reader restored ${restored}, expected ${expected}`);
          assert(Math.abs(saved(test, "A").scrollRatio - expected) < .02, `${mode}: a stale restore must not overwrite SQLite progress`);
          const attempts = test.committed.filter(entry => entry.bookId === bookA && entry.body.progressSequence >= recent.entry.body.progressSequence);
          if (mode === "catalog revision changed") {
            assert.match(recent.entry.error, /目录版本已变化/);
            assert(attempts.length && attempts.every(entry => entry.body.catalogRevision !== recent.entry.body.catalogRevision));
          } else {
            assert.equal(attempts[0], recent.entry);
            assert(attempts.length >= 2, "the original packet and the new reader position both reach SQLite");
          }
          assert(attempts.slice(1).every((entry, index) => entry.body.progressSequence > attempts[index].body.progressSequence));
          assert(attempts.every(entry => entry.result.applied !== false));
        } finally { recent?.release(); chapterRead?.release(); await page.close(); }
      });
    }

    for (const outcome of ["restore", "leave", "keep changing"]) await run(`ordinary continue follows progress saved while the chapter read is pending: ${outcome}`, async test => {
      const id = test.books.get("A");
      const saveFromAnotherReader = (index, scrollRatio) => {
        const { book, chapter } = test.store.chapterDetail(id, index);
        return test.store.saveProgress(id, { sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision,
          chapterId: chapter.id, chapterIndex: index, scrollRatio });
      };
      saveFromAnotherReader(1, .27);
      const page = await newPage(test), first = holdChapter(id, 1, true);
      let second, third;
      try {
        await page.evaluate(id => fixture.page.openBook(id, { skipRoute: true }), id);
        const resume = page.getByRole("button", { name: "继续阅读", exact: true });
        assert.equal(await page.evaluate(() => fixture.state.novel.book.progress.chapterIndex), 1);
        await resume.click(); await requested(first);
        const latest = saveFromAnotherReader(2, .64);
        if (outcome !== "restore") second = holdChapter(id, 2, true);
        first.release();
        if (outcome === "leave") {
          await requested(second);
          await page.evaluate(id => fixture.page.openBook(id, { skipRoute: true }), test.books.get("B"));
          second.release(); await stable(test);
          assert.equal(await page.locator(".novel-detail-title").textContent(), "Book B");
          assert.equal(await page.locator(".novel-reader-page").count(), 0);
          assert.equal(test.received.length, 0, "a superseded Continue must never send progress");
          assert.equal(saved(test, "A").chapterId, latest.chapterId);
          return;
        }
        if (outcome === "keep changing") {
          await requested(second);
          saveFromAnotherReader(1, .51);
          third = holdChapter(id, 1, true);
          second.release(); await requested(third);
          const final = saveFromAnotherReader(2, .44);
          third.release();
          const warning = page.locator(".novel-detail").getByRole("status")
            .filter({ hasText: "阅读进度正在变化，请再次点击继续阅读" });
          await warning.waitFor();
          assert.equal(await warning.getByRole("button", { name: "重试章节", exact: true }).isEnabled(), true);
          assert.equal(await resume.isVisible(), true);
          assert.equal(await page.locator(".novel-reader-page").count(), 0);
          assert.deepEqual(await page.evaluate(() => __chapterReads.map(read => read.index)), [1, 2, 1]);
          assert.equal(test.received.length, 0, "unstable progress must remain untouched until the reader has opened");
          assert.equal(saved(test, "A").chapterId, final.chapterId);
          return;
        }
        await page.locator(".novel-reader-paper h1").waitFor(); await frames(page);
        const restored = await page.evaluate(() => {
          const reader = document.querySelector(".novel-reader-page");
          return { id: fixture.state.novel.chapter.id, ratio: Math.max(0, -reader.getBoundingClientRect().top / Math.max(1, reader.scrollHeight - innerHeight)),
            chaptersRead: __chapterReads.map(read => read.index) };
        });
        assert.equal(restored.id, latest.chapterId, "Continue must follow the latest acknowledged chapter from the reader response");
        assert(Math.abs(restored.ratio - .64) < .02);
        assert.deepEqual(restored.chaptersRead, [1, 2]);
        await until(() => test.committed.length > 0, "the continued chapter must save its restored position");
        assert(test.received.every(entry => entry.body.chapterId === latest.chapterId), "the obsolete chapter must never send a progress write");
        assert.equal(saved(test, "A").chapterId, latest.chapterId);
        assert(Math.abs(saved(test, "A").scrollRatio - .64) < .02);
      } finally { first.release(); second?.release(); third?.release(); await page.close(); }
    });

    for (const outcome of ["verified", "unverified", "different source", "leave"]) await run(`ordinary continue after a catalog conflict: ${outcome}`, async test => {
      const id = test.books.get("A");
      const { book, chapter } = test.store.chapterDetail(id, 1);
      test.store.saveProgress(id, { sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision,
        chapterId: chapter.id, chapterIndex: 1, scrollRatio: .27 });
      const page = await newPage(test), first = holdChapter(id, 1, true);
      let replacementLookup;
      try {
        await page.evaluate(id => fixture.page.openBook(id, { skipRoute: true }), id);
        await page.waitForFunction(() => !fixture.state.novel.catalogLoading && fixture.state.novel.chapters.length === 2);
        const fresh = test.store.importCollectedBook({ title: "Book A", sourceUrl: test.sourceUrl("A"), chapters: [
          { title: "A Chapter 1", content: syntheticText("A", 1) + "\n\nReplacement in the saved chapter." },
          { title: "A Chapter 2", content: syntheticText("A", 2) }
        ] });
        assert.equal(fresh.book.id, id);
        assert.notEqual(fresh.catalogRevision, book.catalogRevision);
        assert.equal(fresh.book.progressRecovery?.status, "needs_review");
        if (outcome !== "unverified") test.store.saveProgress(id, { sourceRealm: book.sourceRealm, catalogRevision: fresh.catalogRevision,
          chapterId: fresh.chapters[1].id, chapterIndex: 2, scrollRatio: .68 });
        const metadata = url => url.pathname === `/api/novels/${id}` && url.searchParams.get("catalog") === "0";
        if (outcome === "different source") await page.route(metadata, route => {
          const data = test.store.bookMeta(id);
          return route.fulfill({ json: { ...data, book: { ...data.book, sourceRealm: "server:other-library" } } });
        });
        const reads = [];
        page.on("request", request => { if (request.method() === "GET") reads.push(new URL(request.url())); });
        if (outcome === "leave") replacementLookup = holdClock(id);
        await page.locator(".novel-detail-actions .novel-primary-button").click();
        await requested(first); first.release();
        if (replacementLookup) {
          await requested(replacementLookup);
          await page.evaluate(id => fixture.page.openBook(id, { skipRoute: true }), test.books.get("B"));
          await until(() => replacementLookup.closed, "leaving must cancel the pending catalog recheck");
          replacementLookup.release(); await stable(test);
          assert.equal(await page.locator(".novel-detail-title").textContent(), "Book B");
          assert.equal(reads.filter(url => url.pathname === `/api/novels/${id}/chapters/2`).length, 0);
          assert.equal(test.received.length, 0);
          return;
        }
        await page.waitForFunction(() => !fixture.state.novel.loading);
        assert.match(first.conflict || "", /目录版本已变化/);
        if (outcome === "verified") {
          assert.equal(await page.locator(".novel-reader-page").count(), 1, "Continue must recover a verified position in the replacement catalog");
          await frames(page);
          const reader = await page.evaluate(() => {
            const page = document.querySelector(".novel-reader-page");
            return { chapterId: fixture.state.novel.chapter.id, catalogRevision: fixture.state.novel.book.catalogRevision,
              ratio: Math.max(0, -page.getBoundingClientRect().top / Math.max(1, page.scrollHeight - innerHeight)) };
          });
          assert.equal(reader.chapterId, fresh.chapters[1].id);
          assert.equal(reader.catalogRevision, fresh.catalogRevision);
          assert(Math.abs(reader.ratio - .68) < .02);
          await until(() => test.committed.length > 0, "the verified replacement position must reach SQLite");
          assert(test.received.every(entry => entry.body.chapterId === reader.chapterId && entry.body.catalogRevision === reader.catalogRevision));
        } else {
          assert.equal(await page.locator(".novel-reader-page").count(), 0);
          assert.equal(await page.evaluate(() => fixture.state.novel.catalogNeedsReopen), true);
          assert.equal(test.received.length, 0, "unverified metadata must not lead to a progress write");
        }
        assert.equal(reads.filter(metadata).length, 1, "Continue should check the current catalog once on conflict");
      } finally { first.release(); replacementLookup?.release(); await page.close(); }
    });

    for (const replaceCatalog of [false, true]) {
      await run(`ordinary continue: ${replaceCatalog ? "fresh catalogue chooses its authoritative chapter" : "uses the pending second chapter of a new book"}`, async test => {
        const bookId = test.books.get("A"), page = await newPage(test);
        const firstWrite = hold(entry => entry.bookId === bookId && entry.body.chapterIndex === 2);
        try {
          await openChapter(page, bookId, 2);
          await requested(firstWrite);
          const localRatio = await scrollRatio(page, .84);
          await page.evaluate(id => fixture.page.openBook(id, { skipRoute: true }), bookId);
          await page.waitForFunction(() => !fixture.state.novel.catalogLoading && fixture.state.novel.chapters.length === 2);
          assert.equal(saved(test, "A"), null, "the visible book detail has no acknowledged progress");

          let expectedIndex = 2, expectedRatio = localRatio;
          if (replaceCatalog) {
            const fresh = test.store.importCollectedBook({ title: "Book A", sourceUrl: test.sourceUrl("A"), chapters: [
              { title: "A Chapter 1", content: syntheticText("A", 1) },
              { title: "A Chapter 2", content: syntheticText("A", 2) + "\n\nNew chapter version." }
            ] });
            assert.notEqual(fresh.catalogRevision, firstWrite.entry.body.catalogRevision);
            expectedIndex = 1;
            expectedRatio = .43;
            test.store.saveProgress(bookId, { sourceRealm: fresh.sourceRealm, catalogRevision: fresh.catalogRevision,
              chapterId: fresh.chapters[0].id, chapterIndex: expectedIndex, scrollRatio: expectedRatio });
          }
          await page.locator(".novel-detail-actions .novel-primary-button").click();
          await page.locator(".novel-reader-paper h1").waitFor();
          await frames(page);
          const restored = await page.evaluate(() => {
            const reader = document.querySelector(".novel-reader-page");
            return { index: fixture.state.novel.chapter.index,
              ratio: Math.max(0, -reader.getBoundingClientRect().top / Math.max(1, reader.scrollHeight - innerHeight)) };
          });
          assert.equal(restored.index, expectedIndex, "ordinary continue chooses the valid latest chapter");
          assert(Math.abs(restored.ratio - expectedRatio) < .02);
          await page.evaluate(() => fixture.page.resetReader());
          firstWrite.release();
          await until(() => test.committed.some(entry => entry.bookId === bookId && entry.body.chapterIndex === expectedIndex
            && Math.abs(entry.body.scrollRatio - expectedRatio) < .02), "the continued chapter and position must reach SQLite");
          await stable(test);
          assert.equal(saved(test, "A").chapterIndex, expectedIndex);
          assert(Math.abs(saved(test, "A").scrollRatio - expectedRatio) < .02);
        } finally { firstWrite.release(); await page.close(); }
      });
    }

    await run("queued recovery confirmation completes and reenables reader", async test => {
      const older = hold(entry => entry.bookId === test.books.get("A")), page = await newPage(test);
      try {
        await openChapter(page, test.books.get("A"), 1); await requested(older); test.recoveryBook = test.books.get("B");
        await openChapter(page, test.books.get("B"), 1); await scrollRatio(page, .55);
        const confirm = page.locator(".novel-progress-recovery-confirm"); await confirm.evaluate(button => button.click()); assert(await confirm.isDisabled(), "recovery confirmation must remain pending behind a slow normal save");
        await page.evaluate(() => { for (let index = 0; index < 200; index++) dispatchEvent(new Event("scroll")); });
        older.release(); await until(() => saved(test, "B")?.scrollRatio > .5, "queued explicit recovery confirmation must not be dropped");
        await page.waitForFunction(() => !fixture.state.novel.book.progressRecovery); assert.equal(await page.locator(".novel-progress-recovery-confirm").count(), 0, "the confirmation promise must resolve successfully and update reader recovery state");
      } finally { older.release(); await page.close(); }
    });

    await run("unapplied explicit recovery keeps banner unlocked until actual retry acknowledgement", async test => {
      assert(!memoryLedger, "recovery sequence acceptance requires the actual SQLite store");
      test.recoveryBook = test.books.get("A"); const confirmation = hold(entry => entry.bookId === test.books.get("A")), page = await newPage(test);
      try {
        await openChapter(page, test.books.get("A"), 1); const ratio = await scrollRatio(page, .6);
        const confirm = page.locator(".novel-progress-recovery-confirm"); await confirm.evaluate(button => button.click()); await requested(confirmation);
        const higher = { ...confirmation.entry.body, progressSequence: confirmation.entry.body.progressSequence + 1, scrollRatio: .9 };
        assert.equal(test.store.saveProgress(test.books.get("A"), higher).applied, true, "a real higher-sequence SQLite commit must make the held confirmation obsolete");
        confirmation.release(); await until(() => confirmation.entry.committed, "obsolete confirmation must receive an actual store response");
        assert.equal(confirmation.entry.result.applied, false); await page.waitForFunction(() => !document.querySelector(".novel-progress-recovery-confirm")?.disabled);
        assert(await page.evaluate(() => Boolean(fixture.state.novel.book.progressRecovery)), "applied:false must retain the recovery banner"); assert.equal(await confirm.count(), 1);
        let acknowledgement = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          const before = test.received.length; await confirm.evaluate(button => button.click());
          await until(() => test.received.length > before && (test.received[before].committed || test.received[before].error), "recovery retry must settle");
          const retry = test.received[before];
          if (retry.result?.applied) { acknowledgement = retry; break; }
          assert.equal(retry.result?.applied, false); await page.waitForFunction(() => !document.querySelector(".novel-progress-recovery-confirm")?.disabled);
          assert(await page.evaluate(() => Boolean(fixture.state.novel.book.progressRecovery)), "another unapplied retry must remain recoverable");
        }
        assert(acknowledgement, "a fresh higher-sequence explicit retry must eventually get an actual applied acknowledgement");
        assert(acknowledgement.body.progressSequence > higher.progressSequence); await page.waitForFunction(() => !fixture.state.novel.book.progressRecovery);
        assert.equal(await confirm.count(), 0); assert(Math.abs(saved(test, "A").scrollRatio - ratio) < .02);
      } finally { confirmation.release(); await page.close(); }
    });

    await run("quick return keeps the latest reading position when the departed book's session expires", async test => {
      assert(!memoryLedger, "session expiry acceptance requires the actual SQLite store");
      const bookA = test.books.get("A"), bookB = test.books.get("B"), page = await newPage(test);
      const delayed = hold(entry => entry.bookId === bookA && entry.body.scrollRatio > .8);
      try {
        await openChapter(page, bookA, 1);
        await scrollRatio(page, .25);
        await until(() => Math.abs((saved(test, "A")?.scrollRatio ?? -1) - .25) < .02, "the earlier position must commit");
        await stable(test);
        const intended = await scrollRatio(page, .84);
        await openChapter(page, bookB, 1); await requested(delayed);
        const expired = delayed.entry.body;
        const floor = expireProgressSession(test, expired);
        await settleProgress(page, delayed);
        assert.equal(delayed.entry.code, "NOVEL_PROGRESS_SESSION_EXPIRED");
        assert(Math.abs(saved(test, "A").scrollRatio - .25) < .02, "the expired save must leave the SQLite row intact");

        await openChapter(page, bookA, 1);
        const restored = await page.evaluate(() => {
          const reader = document.querySelector(".novel-reader-page");
          return Math.max(0, -reader.getBoundingClientRect().top / Math.max(1, reader.scrollHeight - innerHeight));
        });
        assert(Math.abs(restored - intended) < .02, `a new session must restore the departed reader's latest position, restored ${restored}`);
        await until(() => test.committed.some(entry => entry.bookId === bookA && entry.body.scrollRatio > .8), "the restored position must commit under the renewed session");
        const recovery = test.committed.filter(entry => entry.bookId === bookA).at(-1);
        assert.notEqual(recovery.body.progressSessionId, expired.progressSessionId);
        assert(recovery.body.progressSessionStartedAt >= floor);
        assert(Math.abs(saved(test, "A").scrollRatio - intended) < .02);
      } finally { delayed.release(); await page.close(); }
    });

    await run("expired session renewal retains newest scroll while fresh clock GET waits", async test => {
      assert(!memoryLedger, "session expiry acceptance requires the actual SQLite store");
      const page = await newPage(test); let clock = null;
      try {
        await openChapter(page, test.books.get("A"), 1); await until(() => test.committed.length > 0, "initial fenced progress must commit");
        const initial = test.committed[0].body, floor = expireProgressSession(test, initial);
        clock = holdClock(test.books.get("A")); await scrollRatio(page, .35); await requested(clock);
        const latest = await scrollRatio(page, .83); await page.evaluate(() => { fixture.renewReader = document.querySelector(".novel-reader-page"); fixture.renewParagraph = document.querySelector(".novel-reader-content p"); });
        await until(() => test.received.filter(entry => entry.code === "NOVEL_PROGRESS_SESSION_EXPIRED").length >= 2, "a newer scroll save must advance the progress revision while clock renewal is pending");
        assert(await page.evaluate(() => fixture.state.novel.book.progress.scrollRatio > .8), "the newest optimistic position must already be visible before clock renewal");
        clock.release();
        await until(() => test.committed.some(entry => entry.body.progressSessionId !== initial.progressSessionId && entry.body.scrollRatio > .8), "fresh clock renewal must save the newer measured position");
        const renewed = test.committed.find(entry => entry.body.progressSessionId !== initial.progressSessionId && entry.body.scrollRatio > .8);
        assert.equal(renewed.result.applied, true); assert.notEqual(renewed.body.progressSessionId, initial.progressSessionId);
        assert.equal(renewed.body.progressSessionStartedAt, clock.data.serverClockMs); assert(renewed.body.progressSessionStartedAt >= floor); assert.equal(renewed.body.progressSequence, 1);
        assert(Math.abs(saved(test, "A").scrollRatio - latest) < .02);
        assert(await page.evaluate(() => fixture.renewReader === document.querySelector(".novel-reader-page") && fixture.renewParagraph === document.querySelector(".novel-reader-content p")), "clock-only renewal must preserve the mounted reader text");
      } finally { clock?.release(); await page.close(); }
    });

    await run("cached adjacent chapter cancels obsolete clock slot and renews independently", async test => {
      assert(!memoryLedger, "cached-chapter expiry acceptance requires the actual SQLite store");
      const page = await newPage(test); let oldClock = null, newClock = null;
      try {
        await openChapter(page, test.books.get("A"), 1); await until(() => test.committed.length > 0, "initial chapter progress must commit");
        await page.waitForFunction(() => __chapterReads.some(value => value.index === 2)); await frames(page);
        const cachedClock = await page.evaluate(() => __chapterReads.find(value => value.index === 2).serverClockMs), initial = test.committed[0].body;
        const floor = expireProgressSession(test, initial);
        assert(cachedClock < floor, "next-chapter prefetch must hold a valid cache entry with the older clock");
        oldClock = holdClock(test.books.get("A")); await scrollRatio(page, .25); await requested(oldClock);
        newClock = holdClock(test.books.get("A")); const readsBefore = await page.evaluate(() => __chapterReads.filter(value => value.index === 2).length);
        await page.evaluate(() => fixture.page.openAdjacent(1)); await frames(page);
        assert.equal(await page.locator(".novel-reader-paper h1").textContent(), "A Chapter 2");
        assert.equal(await page.evaluate(() => __chapterReads.filter(value => value.index === 2).length), readsBefore, "adjacent chapter must use the warmed cache rather than an incidental fresh chapter GET");
        await scrollRatio(page, .2); await requested(newClock); await until(() => oldClock.closed, "changing chapter must abort the obsolete clock request");
        const latest = await scrollRatio(page, .87);
        await until(() => test.received.filter(entry => entry.body.chapterIndex === 2 && entry.code === "NOVEL_PROGRESS_SESSION_EXPIRED").length >= 2, "new chapter must retain its newer scroll revision while its own clock request is held");
        oldClock.release(); await frames(page);
        assert.equal(await page.locator(".novel-reader-paper h1").textContent(), "A Chapter 2");
        assert(await page.evaluate(() => fixture.state.novel.book.progress.scrollRatio > .85), "the released obsolete clock request must not replace the new chapter position");
        newClock.release();
        await until(() => test.committed.some(entry => entry.body.chapterIndex === 2 && entry.body.progressSessionId !== initial.progressSessionId && entry.body.scrollRatio > .85), "the new chapter's independent renewal must save its latest position");
        const renewed = test.committed.find(entry => entry.body.chapterIndex === 2 && entry.body.progressSessionId !== initial.progressSessionId);
        assert.equal(renewed.result.applied, true); assert.equal(renewed.body.progressSessionStartedAt, newClock.data.serverClockMs); assert(renewed.body.progressSessionStartedAt >= floor);
        assert.equal(renewed.body.progressSequence, 1); assert.equal(saved(test, "A").chapterIndex, 2); assert(Math.abs(saved(test, "A").scrollRatio - latest) < .02);
      } finally { oldClock?.release(); newClock?.release(); await page.close(); }
    });
    await run("ordinary progress retry persists and saves the latest visible position through coalescing", async test => {
      const page = await newPage(test), pending = [];
      try {
        await openChapter(page, test.books.get("A"), 1); const initialRatio = await scrollRatio(page, .1);
        await until(() => Math.abs((saved(test, "A")?.scrollRatio ?? -1) - initialRatio) < .02, "initial position must be acknowledged by SQLite"); await stable(test);
        const initial = saved(test, "A"), failed = hold(entry => entry.bookId === test.books.get("A"), "Synthetic ordinary progress failure"); pending.push(failed);
        await scrollRatio(page, .3); await requested(failed); await rememberProgressReader(page); await settleProgress(page, failed);
        const status = page.locator('.novel-reader-progress-status[role="alert"]'), retry = page.locator(".novel-progress-save-retry");
        await retry.waitFor({ state: "visible" }); await assertProgressReader(page);
        assert((await status.textContent()).includes("Synthetic ordinary progress failure"));
        assert.equal(saved(test, "A").scrollRatio, initial.scrollRatio, "HTTP failure must not change the actual SQLite position");
        const idleWrites = test.received.length;
        await page.waitForTimeout(3800); // The previous shared status disappeared after 3600ms.
        assert.equal(await status.isVisible(), true, "save failures must remain visible until an acknowledged save");
        assert.equal(test.received.length, idleWrites, "a failed position must not create an automatic retry loop");
        await page.locator('[data-reader-focus="toolbar-设置"]').click();
        assert.equal(await status.evaluate(node => node.hidden && node.inert), true);
        await page.locator('[data-reader-focus="settings-close"]').click(); assert.equal(await status.isVisible(), true);
        const again = hold(entry => entry.bookId === test.books.get("A"), "Second ordinary progress failure"); pending.push(again);
        await retry.click(); await requested(again); await rememberProgressReader(page);
        assert.equal(await retry.evaluate(node => !node.disabled && node.getAttribute("aria-busy") === "true"), true);
        const busyWrites = test.received.length;
        await page.keyboard.press("Enter"); await page.keyboard.press("Space"); await frames(page);
        assert.equal(test.received.length, busyWrites, "busy retry activations must share one pending save");
        await settleProgress(page, again); await assertProgressReader(page);
        assert.equal(await retry.getAttribute("aria-busy"), "false"); assert((await status.textContent()).includes("Second ordinary progress failure"));
        const active = hold(entry => entry.bookId === test.books.get("A")); pending.push(active);
        const activeRatio = await scrollRatio(page, .55);
        assert.equal(await retry.getAttribute("aria-busy"), "false"); await retry.click(); await requested(active);
        assert(Math.abs(active.entry.body.scrollRatio - activeRatio) < .02);
        assert.equal(await retry.getAttribute("aria-busy"), "true");
        const latestRatio = await scrollRatio(page, .8);
        await page.waitForFunction(() => fixture.state.novel.book.progress.scrollRatio > .75);
        assert.equal(test.received.at(-1), active.entry, "new scroll samples must remain conflated behind the held manual save");
        const latest = hold(entry => entry.bookId === test.books.get("A"), "Latest coalesced progress failure"); pending.push(latest);
        await settleProgress(page, active); await requested(latest);
        assert.equal(active.entry.result.applied, true); assert(Math.abs(saved(test, "A").scrollRatio - activeRatio) < .02);
        assert.equal(await status.isVisible(), true); assert.equal(await retry.getAttribute("aria-busy"), "true", "an older ACK must not clear the newer queued save's feedback or busy state");
        assert(Math.abs(latest.entry.body.scrollRatio - latestRatio) < .02); assert(latest.entry.body.progressSequence > active.entry.body.progressSequence);
        await settleProgress(page, latest);
        assert.equal(await retry.getAttribute("aria-busy"), "false"); assert((await status.textContent()).includes("Latest coalesced progress failure"));
        const final = hold(entry => entry.bookId === test.books.get("A")); pending.push(final);
        const finalRatio = await scrollRatio(page, .9); await retry.click(); await requested(final);
        assert(Math.abs(final.entry.body.scrollRatio - finalRatio) < .02, "manual retry must sample the current ratio rather than replay the failed body");
        assert(final.entry.body.progressSequence > latest.entry.body.progressSequence); assert.equal(final.entry.body.progressSessionId, failed.entry.body.progressSessionId);
        assert.deepEqual(Object.keys(final.entry.body).sort(), ["catalogRevision", "chapterId", "chapterIndex", "progressSequence", "progressSessionId", "progressSessionStartedAt", "scrollRatio", "sourceRealm"].sort());
        await settleProgress(page, final); assert.equal(final.entry.result.applied, true); await status.waitFor({ state: "detached" });
        assert(Math.abs(saved(test, "A").scrollRatio - finalRatio) < .02); assert.equal(saved(test, "A").chapterIndex, 1);
      } finally { for (const gate of pending) gate.release(); await page.close(); }
    });
    await run("ordinary progress retry requires an applied SQLite acknowledgement", async test => {
      assert(!memoryLedger, "manual retry acceptance requires the actual SQLite store");
      const page = await newPage(test), pending = [];
      try {
        await openChapter(page, test.books.get("A"), 1); await until(() => test.committed.length > 0, "initial progress must commit"); await stable(test);
        const failed = hold(entry => entry.bookId === test.books.get("A"), "Synthetic retry receipt failure"); pending.push(failed);
        await scrollRatio(page, .6); await requested(failed); await settleProgress(page, failed);
        const status = page.locator(".novel-reader-progress-status"), retry = page.locator(".novel-progress-save-retry"); await retry.waitFor({ state: "visible" });
        const stale = hold(entry => entry.bookId === test.books.get("A")); pending.push(stale);
        await retry.click(); await requested(stale);
        const higher = { ...stale.entry.body, progressSequence: stale.entry.body.progressSequence + 1, scrollRatio: .95 };
        assert.equal(test.store.saveProgress(test.books.get("A"), higher).applied, true);
        await settleProgress(page, stale); assert.equal(stale.entry.result.applied, false);
        assert.equal(await retry.getAttribute("aria-busy"), "false");
        assert.equal(await status.isVisible(), true, "HTTP 200/applied:false must not erase the failed save's recovery action");
        assert.equal(saved(test, "A").scrollRatio, .95);
        const ratio = await scrollRatio(page, .7); let accepted;
        for (let attempt = 0; attempt < 2; attempt++) {
          const next = hold(entry => entry.bookId === test.books.get("A")); pending.push(next);
          await retry.click(); await requested(next); await settleProgress(page, next);
          if (next.entry.result.applied) { accepted = next.entry; break; }
          assert.equal(await retry.getAttribute("aria-busy"), "false"); assert.equal(await status.isVisible(), true);
        }
        assert(accepted, "a higher-sequence manual retry must eventually obtain an applied acknowledgement");
        await status.waitFor({ state: "detached" }); assert(Math.abs(saved(test, "A").scrollRatio - ratio) < .02);
      } finally { for (const gate of pending) gate.release(); await page.close(); }
    });

    await run("ordinary progress retry and late receipts retire with their reader owner", async test => {
      for (const outcome of ["success", "failure"]) {
        const page = await newPage(test), pending = [];
        try {
          const committedBefore = test.committed.length;
          await openChapter(page, test.books.get("A"), 1); await until(() => test.committed.length > committedBefore, "this reader's source progress must commit"); await stable(test);
          const failed = hold(entry => entry.bookId === test.books.get("A"), "Old reader progress failure"); pending.push(failed);
          await scrollRatio(page, .4); await requested(failed); await settleProgress(page, failed);
          const retry = page.locator(".novel-progress-save-retry"); await retry.waitFor({ state: "visible" });
          const heldRetry = hold(entry => entry.bookId === test.books.get("A"), outcome === "failure" ? "Obsolete manual progress failure" : ""); pending.push(heldRetry);
          await retry.evaluate(node => { window.__oldProgressRetry = node; }); await retry.click(); await requested(heldRetry);
          // Public controller navigation, not a fabricated native cross-module transition.
          await openChapter(page, test.books.get("B"), 2); const ratio = await scrollRatio(page, .75); await rememberProgressReader(page);
          const count = test.received.filter(entry => entry.bookId === test.books.get("A")).length;
          assert.equal(await page.evaluate(() => { const book = fixture.state.novel.book; __oldProgressRetry.click(); return fixture.state.novel.book === book; }), true,
            "a detached retry must not create an optimistic save for the new book"); await frames(page);
          assert.equal(test.received.filter(entry => entry.bookId === test.books.get("A")).length, count, "a detached retry must not submit against the old reader");
          await settleProgress(page, heldRetry); await assertProgressReader(page);
          assert.equal(await page.locator(".novel-reader-progress-status").count(), 0);
          await until(() => saved(test, "B")?.chapterIndex === 2 && Math.abs(saved(test, "B").scrollRatio - ratio) < .02, "the new source identity and measured ratio must commit to SQLite");
          assert.equal(await page.locator(".novel-reader-paper h1").textContent(), "B Chapter 2");
          if (outcome === "success") {
            assert.equal(heldRetry.entry.committed, true, "an accepted old write must still receive its actual old-book store receipt");
            assert.equal(heldRetry.entry.result.chapterId, heldRetry.entry.body.chapterId);
            assert.equal(saved(test, "A").chapterIndex, 1);
          }
        } finally { for (const gate of pending) gate.release(); await page.close(); }
      }
    });
    assert(checks > 0, `no novel progress cases matched: ${casePattern}`); assert.deepEqual(faults, []); assert.deepEqual(unexpected, []);
    console.log(`Novel progress fixture passed (${checks} cases; Chromium + ${memoryLedger ? "memory packet ledger" : "actual private SQLite store"})`); return { checks };
  } finally {
    for (const gate of [...gates, ...clockGates, ...chapterGates]) gate.release(); if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    for (const entry of fs.readdirSync(temporary)) { const target = path.resolve(temporary, entry); assert(target.startsWith(temporary + path.sep)); assert(fs.statSync(target).isFile()); fs.unlinkSync(target); } fs.rmdirSync(temporary);
  }

  function hold(match, error = "") { let release, requestedResolve; const gate = { match, error, used: false, promise: new Promise(resolve => { release = resolve; }), requested: new Promise(resolve => { requestedResolve = resolve; }), release, requestedResolve }; gates.add(gate); return gate; }
  function holdClock(bookId) { let release; const gate = { bookId, used: false, promise: new Promise(resolve => { release = resolve; }), release }; clockGates.add(gate); return gate; }
  function holdChapter(bookId, index, beforeRead) { const { promise, resolve: release } = Promise.withResolvers(); const gate = { bookId, index, beforeRead, promise, release, used: false }; chapterGates.add(gate); return gate; }
  function owner(bookId) { const test = cases.find(value => [...value.books.values()].includes(bookId)); assert(test, "request must target a private fixture book"); return test; }
  async function requested(gate) { await until(() => gate.used, "expected controlled API request did not arrive"); }
  async function settleProgress(page, gate) {
    const identity = { bookId: gate.entry.bookId, sequence: gate.entry.body.progressSequence };
    gate.release();
    await page.waitForFunction(({ bookId, sequence }) => __progressReceipts.some(receipt => receipt.bookId === bookId && receipt.sequence === sequence), identity);
    await frames(page);
  }
  function saved(test, id) { const bookId = test.books.get(id); return memoryLedger ? test.ledger.get(bookId) : test.store.bookDetail(bookId).book.progress; }
  function expireProgressSession(test, record) {
    const floor = record.progressSessionStartedAt + 24 * 60 * 60 * 1000 + 1;
    assert(Number.isSafeInteger(floor)); assert(test.dbPath.startsWith(temporary + path.sep));
    const database = new DatabaseSync(test.dbPath);
    try { database.prepare("INSERT INTO novel_meta(key,value) VALUES ('progress_clock_ms', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(floor)); }
    finally { database.close(); }
    return floor;
  }
  async function stable(test) { let count = test.received.length, last = Date.now(); const deadline = Date.now() + 7000; while (Date.now() - last < 400) { assert(Date.now() < deadline, "progress queue must drain in bounded time"); await new Promise(resolve => setTimeout(resolve, 20)); if (count !== test.received.length) { count = test.received.length; last = Date.now(); } } }
  async function newPage(test, real = false) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.on("pageerror", error => faults.push(error.message));
    // Never pause local unload/keepalive traffic in Playwright interception:
    // its page route callback can disappear when the reader document unloads.
    await page.route(url => url.origin !== base, route => { unexpected.push(`blocked non-fixture origin: ${new URL(route.request().url()).origin}`); return route.abort(); });
    await page.addInitScript(() => {
      window.__progressPackets = []; window.__progressReceipts = []; window.__chapterReads = []; const original = fetch.bind(window);
      window.fetch = async (url, options = {}) => {
        if (String(url).includes("/progress")) __progressPackets.push({ url: String(url), body: typeof options.body === "string" ? JSON.parse(options.body) : options.body, keepalive: Boolean(options.keepalive) });
        const response = await original(url, options);
        if (new URL(String(url), location.href).pathname.includes("/chapters/")) { const json = response.json.bind(response); response.json = async () => { const data = await json(); __chapterReads.push({ index: data.chapter?.index, serverClockMs: data.serverClockMs }); return data; }; }
        const progress = /^\/api\/novels\/([^/]+)\/progress$/.exec(new URL(String(url), location.href).pathname);
        if (progress && options.method === "POST") {
          const json = response.json.bind(response), body = typeof options.body === "string" ? JSON.parse(options.body) : options.body;
          response.json = async () => { try { return await json(); } finally { __progressReceipts.push({ bookId: decodeURIComponent(progress[1]), sequence: body.progressSequence }); } };
        }
        return response;
      };
    });
    await page.goto(real ? `${base}/novels/${test.books.get("A")}/1` : `${base}/probe`);
    if (plainHttp) assert.deepEqual(await page.evaluate(() => [isSecureContext, typeof crypto.randomUUID, typeof crypto.getRandomValues]), [false, "undefined", "function"], "SQLite progress checks must execute on genuine non-secure HTTP");
    if (real) await page.waitForFunction(() => !document.documentElement.classList.contains("app-module-loading")); else await page.waitForFunction(() => fixture?.ready);
    return page;
  }
}

async function openChapter(page, id, index) { await page.evaluate(([id, index]) => fixture.page.openChapter(id, index, { skipRoute: true }), [id, index]); await frames(page); }
async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function rememberProgressReader(page) {
  await page.evaluate(() => {
    const reader = document.querySelector(".novel-reader-page"), paragraphs = [...reader.querySelectorAll(".novel-reader-content p")];
    const range = document.createRange(); range.setStart(paragraphs[0].firstChild, 2); range.setEnd(paragraphs[0].firstChild, 14);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    window.__progressReaderSurface = { reader, paragraphs, selection: getSelection().toString(), focus: document.activeElement, scroll: scrollY,
      identity: [fixture.state.novel.book.id, fixture.state.novel.book.sourceRealm, fixture.state.novel.book.catalogRevision, fixture.state.novel.chapter.id],
      status: fixture.state.novel.status, navigationStatus: reader.querySelector(".novel-reader-navigation-status")?.textContent || "" };
  });
}
async function assertProgressReader(page) {
  assert.deepEqual(await page.evaluate(() => {
    const before = __progressReaderSurface, paragraphs = [...document.querySelectorAll(".novel-reader-content p")];
    return { reader: before.reader === document.querySelector(".novel-reader-page"), paragraphs: before.paragraphs.every((node, index) => node.isConnected && node === paragraphs[index]),
      selection: getSelection().toString() === before.selection, focus: document.activeElement === before.focus, scroll: scrollY === before.scroll,
      identity: JSON.stringify([fixture.state.novel.book.id, fixture.state.novel.book.sourceRealm, fixture.state.novel.book.catalogRevision, fixture.state.novel.chapter.id]) === JSON.stringify(before.identity),
      status: fixture.state.novel.status === before.status, navigationStatus: (before.reader.querySelector(".novel-reader-navigation-status")?.textContent || "") === before.navigationStatus };
  }), { reader: true, paragraphs: true, selection: true, focus: true, scroll: true, identity: true, status: true, navigationStatus: true }, "progress receipts must preserve the current reader, source identity, native Range, focus and measured scroll");
}
async function scrollRatio(page, ratio) { return page.evaluate(async ratio => { const reader = document.querySelector(".novel-reader-page"), top = reader.getBoundingClientRect().top + scrollY, height = Math.max(1, reader.scrollHeight - innerHeight); scrollTo(0, top + height * ratio); dispatchEvent(new Event("scroll")); await new Promise(resolve => requestAnimationFrame(resolve)); return Math.max(0, Math.min(1, (scrollY - top) / height)); }, ratio); }
async function until(predicate, message) { const deadline = Date.now() + 7000; while (!predicate()) { assert(Date.now() < deadline, message); await new Promise(resolve => setTimeout(resolve, 10)); } }
function sendText(res, body, type) { if (res.destroyed) return; res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); }
function sendJson(res, body, status = 200) { if (res.destroyed) return; res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); }
function syntheticText(id, index) { return Array.from({ length: 90 }, (_, paragraph) => `${id}/${index} synthetic paragraph ${paragraph}. 这些正文完全由 fixture 生成，专门用于测量当前阅读位置和请求顺序，不来自实际资料库。`).join("\n\n"); }
function harness(data) {
  return `<!doctype html><meta charset=utf-8><link rel=stylesheet href=/css/foundation.css><link rel=stylesheet href=/modules/novels/styles.css><link rel=stylesheet href=/modules/novels/library.css><link rel=stylesheet href=/modules/novels/detail.css><link rel=stylesheet href=/modules/novels/reader-refinements.css><main><div id=statsRow></div><div id=workGrid></div></main><script type=module>
import {createNovelPage} from '/modules/novels/novel-page.js'; const state={activeView:'novels',novel:{data:${JSON.stringify(data)}}},noop=()=>{};
const api=async(url,options={})=>{const init={...options};if(init.body&&typeof init.body!=='string'){init.body=JSON.stringify(init.body);init.headers={'Content-Type':'application/json'}}const res=await fetch(url,init),data=await res.json();if(!res.ok)throw Object.assign(new Error(data.error||'controlled error'),{code:data.code,status:res.status,statusCode:res.status});return data;};
const page=createNovelPage({api,state,els:{workGrid:document.querySelector('#workGrid'),statsRow:document.querySelector('#statsRow')},formatNumber:String,formatBytes:String,formatDateTime:String,cancelScheduledWorkRendering:noop,disconnectPeopleIndexAutoload:noop,resetProgressiveCoverLoading:noop,hidePersonProfile:noop,setMainHeader:noop,openAdminScript:noop,pushRoute:noop,replaceRoute:noop,syncRouteAfterNavigation:noop});window.fixture={state,page,ready:true};page.enter({skipRoute:true,deferInitialLoad:true});</script>`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runNovelProgressFixture({ legacyNovel: process.argv.includes("--legacy-novel"), legacyClockSlot: process.argv.includes("--legacy-clock-slot"), memoryLedger: process.argv.includes("--memory-ledger"), plainHttp: process.argv.includes("--plain-http"), casePattern: process.argv.find(value => value.startsWith("--case="))?.slice(7) || "" });
