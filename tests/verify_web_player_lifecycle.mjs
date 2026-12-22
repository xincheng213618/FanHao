import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual standalone player/DOM, private loopback and synthetic play-info only.
// Media callbacks and play promises are controlled; no video bytes are decoded.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(root, "public");
const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
assert(executablePath, "Chrome or Edge required for the private player fixture");

export async function runWebPlayerFixture() {
  const faults = [];
  let browser;
  const adminHeaders = { "X-FanHao-Account-Owner": "account:fixture-admin", "X-FanHao-Library-Admin": "1" };
  const guestHeaders = { "X-FanHao-Account-Owner": "guest", "X-FanHao-Library-Admin": "0" };
  const actor = { id: "829", name: "Fixture Actor", relativePath: "G:/Fixture Actor", sourcePaths: ["G:/Fixture Actor", "V:/Fixture Actor"] };
  const moves = [];
  let activeMove = null;
  const work = { id: "fixture-work", title: "Synthetic player", relativePath: "fixture", videos: ["A", "B", "C"].map((id, index) => ({ id, name: `Video ${id}`, ext: ".mp4", playable: true, progress: { videoId: id, position: 31 + 42 * index, duration: 600 } })) };
  const info = (id, extra = {}) => ({ mode: "direct", streamUrl: `/synthetic/${id}`, fallbackStreamUrl: `/synthetic/${id}-compat`, duration: 600, label: `Direct ${id}`, ...extra });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    const json = (payload, status = 200) => {
      const roleHeaders = req.headers["x-fanhao-account-owner"] === "guest" ? guestHeaders : adminHeaders;
      res.writeHead(status, { "content-type": "application/json", ...roleHeaders });
      res.end(JSON.stringify(payload));
    };
    try {
      if (url.pathname === "/api/works/fixture-work") { json({ work }); return; }
      if (url.pathname === "/api/works/fixture-work/move-job") { json({ job: activeMove }); return; }
      if (url.pathname === "/api/library/roots") { json({ roots: ["G:/", "V:/"] }); return; }
      if (url.pathname === "/api/library") { json({ people: [{ id: actor.id, name: actor.name }] }); return; }
      if (url.pathname === "/api/people/829") { json({ person: actor }); return; }
      if (url.pathname === "/api/work-move-jobs/old") {
        json({ job: { id: "old", workId: work.id, personId: actor.id, status: "rolled_back" } });
        return;
      }
      if (url.pathname === "/api/works/fixture-work/move-to-person" && req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        moves.push(JSON.parse(body));
        work.personId = actor.id;
        work.personName = actor.name;
        work.relativePath = moves.at(-1).targetDirectory + "/fixture";
        json({ job: { id: "new", workId: work.id, personId: actor.id, status: "completed" } });
        return;
      }
      const play = /^\/api\/playinfo\/([ABC])$/.exec(url.pathname);
      if (play) { json(info(play[1], play[1] === "B" ? { mode: "remux" } : {})); return; }
      if (url.pathname.startsWith("/api/progress/")) { json({}); return; }
      if (url.pathname === "/api/works/fixture-work/subtitles") { json({ tracks: [] }); return; }
      if (url.pathname.startsWith("/api/")) { faults.push(`unexpected API ${req.method} ${url.pathname}`); json({}, 404); return; }
      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const target = path.resolve(publicRoot, url.pathname.replace(/^\/+/, ""));
      assert(target.startsWith(`${publicRoot}${path.sep}`), "fixture static paths stay in public");
      const content = await fs.promises.readFile(target);
      res.writeHead(200, { "content-type": target.endsWith(".html") ? "text/html" : target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "image/svg+xml" });
      res.end(content);
    } catch (error) { faults.push(error.message); if (!res.destroyed) json({ error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const sourceIs = (page, id) => page.waitForFunction(id => document.querySelector("#playerVideo").src.endsWith(`/synthetic/${id}`), id);
  const choose = (page, id) => page.locator(".player-file-button").filter({ hasText: `Video ${id}` }).click();
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage();
    page.on("pageerror", error => faults.push(String(error)));
    await page.addInitScript(() => {
      const states = new WeakMap();
      const state = media => { if (!states.has(media)) states.set(media, { src: "", paused: true, ready: 0, time: 0 }); return states.get(media); };
      Object.defineProperties(HTMLMediaElement.prototype, {
        src: { configurable: true, get() { return state(this).src; }, set(value) { Object.assign(state(this), { src: new URL(value, location.href).href, ready: 0, time: 0 }); } },
        currentSrc: { configurable: true, get() { return state(this).src; } },
        duration: { configurable: true, get() { return state(this).ready >= 1 ? 600 : NaN; } },
        readyState: { configurable: true, get() { return state(this).ready; } },
        paused: { configurable: true, get() { return state(this).paused; } },
        ended: { configurable: true, get() { return state(this).ready >= 1 && state(this).time >= 600; } },
        currentTime: { configurable: true, get() { return state(this).time; }, set(value) { state(this).time = value; } }
      });
      HTMLMediaElement.prototype.pause = function () { const s = state(this), changed = !s.paused; s.paused = true; if (changed) setTimeout(() => this.dispatchEvent(new Event("pause")), 0); };
      HTMLMediaElement.prototype.load = function () { Object.assign(state(this), { ready: 0, time: 0 }); };
      HTMLMediaElement.prototype.play = function () {
        if (this.ended) state(this).time = 0;
        state(this).paused = false; this.dispatchEvent(new Event("play"));
        return Promise.resolve();
      };
      const removeAttribute = HTMLMediaElement.prototype.removeAttribute;
      HTMLMediaElement.prototype.removeAttribute = function (name) { if (name === "src") Object.assign(state(this), { src: "", ready: 0, time: 0 }); return removeAttribute.call(this, name); };
      window.__emitMedia = type => {
        const video = document.querySelector("#playerVideo");
        if (type === "loadedmetadata") state(video).ready = 1;
        if (type === "canplay") state(video).ready = 4;
        video.dispatchEvent(new Event(type));
      };
    });

    await page.goto(`${base}/player.html?workId=fixture-work`, { waitUntil: "domcontentloaded" });
    await sourceIs(page, "A");
    await page.waitForFunction(() => document.querySelector("#playerVideo")?.plyr?.ready);
    const video = page.locator("#playerVideo");
    await page.evaluate(() => __emitMedia("loadedmetadata"));
    assert.equal(await video.evaluate(node => node.currentTime), 31);

    await choose(page, "B");
    await page.waitForFunction(() => document.querySelector("#playerVideo").src.endsWith("/synthetic/B?t=73"));
    await page.evaluate(() => {
      __emitMedia("loadedmetadata");
      document.querySelector("#playerVideo").currentTime = 8.25;
    });
    const saved = page.waitForResponse(response => response.url().endsWith("/api/progress/B"));
    await page.locator('.plyr__controls [data-plyr="play"]').click();
    assert.equal((await saved).request().postDataJSON().position, 81.25,
      "pausing the generated stream stores its absolute position");

    await choose(page, "C");
    await sourceIs(page, "C");
    await page.evaluate(() => __emitMedia("loadedmetadata"));
    assert.equal(await video.evaluate(node => node.currentTime), 115);
    page.setDefaultTimeout(6000);
    const primary = page.locator("#moveToPersonButton");
    const recovery = page.locator("#recoverMoveButton");
    await primary.waitFor();
    assert.equal(await page.locator("#backButton,#copyTimeLinkButton,#playerTimeJumpButton,#playerBookmarksButton,#playerShortcutsButton").count(), 0);
    assert.equal(await recovery.isVisible(), false);
    for (const key of ["g", "b", "?"]) {
      await page.keyboard.press(key);
      await page.locator("dialog[open]").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
    }
    const selectActor = async () => {
      await primary.click();
      const dialog = page.getByRole("dialog", { name: "订正作品演员" });
      await dialog.locator("input[role=combobox]").fill(actor.name);
      const directory = dialog.locator("select:visible");
      await directory.waitFor();
      assert.equal(await directory.inputValue(), actor.relativePath);
      return { directory, submit: dialog.getByRole("button", { name: "迁移", exact: true }) };
    };
    await page.evaluate(() => localStorage.setItem("fanhao.work-move-request.fixture-work", "uncertain"));
    await page.reload();
    await sourceIs(page, "A");
    await recovery.waitFor();
    assert.match(await primary.textContent(), /订正作品演员/);
    const first = await selectActor();
    activeMove = { id: "other", workId: work.id, status: "running" };
    await first.submit.click();
    await page.getByText("恢复迁移", { exact: true }).waitFor();
    assert.equal(await primary.isDisabled(), true);
    assert.equal(moves.length, 0);
    activeMove = null;
    await page.evaluate(() => {
      localStorage.removeItem("fanhao.work-move-request.fixture-work");
      localStorage.setItem("fanhao.work-move.fixture-work", "old");
    });
    await page.reload();
    await sourceIs(page, "A");
    await page.getByText("重试上次迁移", { exact: true }).waitFor();
    const second = await selectActor();
    await second.directory.selectOption(actor.sourcePaths[1]);
    let confirmation;
    page.once("dialog", prompt => { confirmation = prompt.message(); return prompt.accept(); });
    await second.submit.click();
    await page.waitForFunction(() => !localStorage.getItem("fanhao.work-move.fixture-work") && !document.querySelector("#moveToPersonButton").disabled);
    assert.match(confirmation, /V:\/Fixture Actor/);
    assert.equal(moves.length, 1);
    assert.equal(moves[0].personId, actor.id);
    assert.equal(moves[0].targetDirectory, actor.sourcePaths[1]);
    assert.ok(moves[0].idempotencyKey);
    assert.equal(await recovery.isVisible(), false);
    console.log("PASS player action panel, keyboard controls, move recovery and explicit actor directory");
    assert.deepEqual(faults, []);
    console.log("PASS bundled Plyr resumes direct playback and saves progress on pause in compatibility mode");
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runWebPlayerFixture();
