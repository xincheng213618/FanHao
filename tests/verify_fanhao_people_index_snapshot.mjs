import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual shell with a synthetic 10,000-person library. A getter measures
// delivered person inspections; observer delivery is controlled, not timing.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), publicRoot = path.join(root, "public");
const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
assert(executablePath, "private Chromium required");

const fixtureOwner = "account:people-fixture";
const mainRevision = "a".repeat(64), westernRevision = "b".repeat(64), changedRevision = "c".repeat(64);

function libraryRevisionReply(request, { revision = request.scope === "western" ? westernRevision : mainRevision,
  accessMode = "local", changed = false } = {}) {
  const prefix = request.scope === "western" ? "W Person" : changed ? "M Person Updated" : "M Person";
  const people = Array.from({ length: 100 }, (_, index) => ({
    id: `${request.scope}-${index}`, name: `${prefix} ${String(index).padStart(3, "0")}`, workCount: 1
  }));
  const metadata = { scope: request.scope, peopleRevision: revision, totals: { people: people.length },
    user: {}, works: [], access: { mode: accessMode } };
  return request.revision === revision ? { ...metadata, peopleUnchanged: true } : { ...metadata, people };
}

export async function runPeopleIndexSnapshot({ casePattern = "" } = {}) {
  const faults = []; let checks = 0;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://fixture"); assert.equal(req.method, "GET", "index paging must not issue writes");
      if (url.pathname.startsWith("/api/")) return json(res, {});
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const filename = path.resolve(publicRoot, `.${decodeURIComponent(url.pathname)}`); assert(filename.startsWith(`${publicRoot}${path.sep}`));
      const target = fs.statSync(filename, { throwIfNoEntry: false })?.isFile() ? filename : path.join(publicRoot, "index.html");
      return send(res, await fs.promises.readFile(target), target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "text/html");
    } catch (error) { faults.push(error.message); if (!res.destroyed) json(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`, browser = await chromium.launch({ executablePath, headless: true });
  try {
    await run("people revision revalidates each scope and accepts changed rows", async () => {
      let updated = false, malformed = false;
      const { page, requests } = await openVersioned((request) => {
        if (request.scope === "western") return libraryRevisionReply(request);
        const reply = libraryRevisionReply(request, { revision: updated ? changedRevision : mainRevision,
          changed: updated, accessMode: !updated && request.revision === mainRevision ? "remote" : "local" });
        if (!malformed || !reply.peopleUnchanged) return reply;
        malformed = false;
        return { ...reply, peopleRevision: westernRevision };
      });
      try {
        await page.locator(".people-index-load-more button").click();
        assert.equal(await page.locator(".person-index-card").count(), 96);
        assert.equal(await page.locator("#topAdminLink").evaluate((link) => link.hidden), false);
        await changeScope(page, "western");
        await page.goBack();
        await waitForScope(page, "main");
        assert.equal(await page.locator(".person-index-card").count(), 48, "a matched scope gets its own first page");
        assert.equal(await page.locator("#topAdminLink").evaluate((link) => link.hidden), true,
          "metadata-only reply must apply current library permissions");
        assert.deepEqual(await page.evaluate(() => __libraryReplies.at(-1)), { scope: "main", revision: mainRevision, full: false });

        await changeScope(page, "western");
        updated = true;
        await page.goBack();
        await page.locator(".person-index-name", { hasText: "M Person Updated 000" }).waitFor();
        assert.equal(await page.locator(".person-index-card").count(), 48);
        assert.equal(await page.locator("#topAdminLink").evaluate((link) => link.hidden), false);
        assert.deepEqual(await page.evaluate(() => __libraryReplies.at(-1)), { scope: "main", revision: changedRevision, full: true });

        await changeScope(page, "western");
        malformed = true;
        await page.goBack();
        await waitForScope(page, "main");
        await page.locator(".person-index-name", { hasText: "M Person Updated 000" }).waitFor();
        assert.deepEqual(await page.evaluate(() => __libraryReplies.slice(-2)), [
          { scope: "main", revision: westernRevision, full: false },
          { scope: "main", revision: changedRevision, full: true }
        ]);
        assert.deepEqual(requests.map(({ scope, revision }) => [scope, revision]), [
          ["main", ""], ["western", ""], ["main", mainRevision], ["western", westernRevision],
          ["main", mainRevision], ["western", westernRevision], ["main", changedRevision], ["main", ""]
        ]);
        assert(requests.slice(1).every(({ owner }) => owner === fixtureOwner), "revision reads retain the confirmed Web account owner");
      } finally { await page.close(); }
    });
    await run("people revision rejects a late scope reply after newer navigation", async () => {
      let holdMain = false, release;
      const held = new Promise((resolve) => { release = resolve; });
      const { page, requests } = await openVersioned(async (request) => {
        if (request.scope !== "main" || !holdMain) return libraryRevisionReply(request);
        holdMain = false;
        await held;
        return libraryRevisionReply(request, { revision: changedRevision, changed: true });
      }, { ignoreLibraryAbort: true });
      try {
        await changeScope(page, "western");
        const originalWestCard = await page.locator(".person-index-card").first().elementHandle();
        holdMain = true;
        const pending = page.waitForRequest((request) => {
          const url = new URL(request.url());
          return url.pathname === "/api/library" && (url.searchParams.get("scope") || "main") === "main";
        });
        await clickScope(page, "main");
        await pending;
        await changeScope(page, "western");
        await page.waitForFunction((card) => !card.isConnected, originalWestCard);
        const westCard = await page.locator(".person-index-card").first().elementHandle();
        release();
        await page.waitForFunction((revision) => __libraryReplies.some((reply) => reply.revision === revision), changedRevision);
        assert.equal(new URL(page.url()).pathname, "/western");
        assert.equal(await westCard.evaluate((card) => card === document.querySelector(".person-index-card")), true,
          "a late reply cannot replace the active Western grid");
        await changeScope(page, "main");
        assert.equal(await page.locator(".person-index-name", { hasText: "M Person Updated 000" }).count(), 0);
        assert.deepEqual(requests.map(({ scope, revision }) => [scope, revision]), [
          ["main", ""], ["western", ""], ["main", mainRevision], ["main", mainRevision]
        ], "the late full reply cannot replace the stored main revision");
      } finally { release(); await page.close(); }
    });
    assert(checks > 0); assert.deepEqual(faults, []); console.log(`People index snapshot passed (${checks} actual-shell cases).`);
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  async function run(name, action) { if (casePattern && !name.includes(casePattern)) return; await action(); checks++; console.log(`PASS ${name}`); }
  async function open({ library, ignoreLibraryAbort = false } = {}) {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } }); page.setDefaultTimeout(5000); page.on("pageerror", error => faults.push(error.message));
    await page.route((url) => url.pathname === "/api/library", library);
    await page.addInitScript(({ ignoreLibraryAbort }) => {
      Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
      window.__libraryReplies = [];
      const fetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const isLibrary = String(args[0]).startsWith("/api/library");
        if (isLibrary && ignoreLibraryAbort) args[1] = { ...args[1], signal: undefined };
        const response = await fetch(...args);
        if (isLibrary) {
          const json = response.json.bind(response);
          response.json = async () => {
            const data = await json();
            if (data.peopleRevision) __libraryReplies.push({ scope: data.scope, revision: data.peopleRevision, full: Array.isArray(data.people) });
            return data;
          };
        }
        return response;
      };
    }, { ignoreLibraryAbort });
    await page.goto(`${base}/fanhao`); await page.locator(".person-index-card").first().waitFor(); return page;
  }
  async function openVersioned(reply, options = {}) {
    const requests = [];
    const page = await open({ ...options, library: async (route) => {
      const url = new URL(route.request().url());
      const request = { scope: url.searchParams.get("scope") || "main", revision: url.searchParams.get("peopleRevision"),
        owner: route.request().headers()["x-fanhao-account-owner"] };
      requests.push(request);
      const data = await reply(request);
      return route.fulfill({ headers: {
        "X-FanHao-Account-Owner": fixtureOwner,
        "X-FanHao-Library-Admin": data.access?.mode === "local" ? "1" : "0"
      }, json: data });
    } });
    return { page, requests };
  }
  async function changeScope(page, scope) {
    await clickScope(page, scope);
    await waitForScope(page, scope);
  }
  async function clickScope(page, scope) {
    await page.locator("#fanhaoNavigationButton").click(); await page.locator(`[data-view="people"][data-people-scope="${scope}"]`).click();
  }
  async function waitForScope(page, scope) {
    await page.locator(".person-index-name").filter({ hasText: scope === "western" ? "W Person" : "M Person" }).first().waitFor();
    await page.waitForURL(url => url.pathname === (scope === "western" ? "/western" : "/fanhao"));
  }
}
function send(res, body, type) { if (!res.destroyed) { res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); } }
function json(res, body, status = 200) { if (!res.destroyed) { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); } }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = process.argv.find(value => value.startsWith("--case="));
  await runPeopleIndexSnapshot({ casePattern: option?.slice(7) || "" });
}
