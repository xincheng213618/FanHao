import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";

const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(file => fs.existsSync(file));
assert(chrome, "Chrome or Edge required for Android people fixture");
const count = 24000;
const people = Array.from({ length: count }, (_, index) => ({
  id: `synthetic-person-${index}`, name: `合成人物 ${(index * 7919) % count}`,
  workCount: index < 130 ? 999 : index % 21, sourceCount: index < 130 ? 8 : index % 5,
  isWestern: index % 23 === 0,
  actorProfile: { gender: index % 9 === 0 ? "male" : "female",
    ...(index < 130 ? { displayName: "合成同名" } : {}),
    avatarUrl: index % 8 === 0 ? "" : "/fixture/poster/person-one.svg" }
}));
const payload = { people, works: [], totals: { people: count }, user: {}, availableRoots: [], access: { mode: "loopback" } };
const body = JSON.stringify(payload);
const legacyPeople = people.slice(0, 900).map((person, index) => ({ ...person,
  workCount: index % 11 === 0 ? "历史计数" : String(index % 19),
  sourceCount: index % 7 === 0 ? "历史计数" : String(index % 4) }));
const legacyBody = JSON.stringify({ ...payload, people: legacyPeople, totals: { people: legacyPeople.length } });
const service = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"], { cwd: new URL("../", import.meta.url), stdio: ["ignore", "pipe", "inherit"] });
const exit = new Promise(resolve => service.once("exit", resolve));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Synthetic service start timed out")), 15000);
    service.once("error", error => { clearTimeout(timer); reject(error); });
    service.once("exit", code => { clearTimeout(timer); reject(new Error(`Synthetic service exited ${code}`)); });
    let output = "";
    service.stdout.on("data", data => { output += data; const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output); if (url) { clearTimeout(timer); resolve(url[0]); } });
  });
  const created = await fetch(`${origin}/fixture/new-run`, { method: "POST" });
  assert.equal(created.status, 200);
  const { url } = await created.json();
  const entry = `${origin}${url}#people`;
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const errors = [], reads = [];
  let offline = false, legacyCounts = false;
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || !["GET", "HEAD"].includes(request.method())) {
        errors.push(`${request.method()} ${url.origin}${url.pathname}`);
        return route.abort();
      }
      if (url.pathname === "/api/library") {
        reads.push(url);
        return offline ? route.abort() : route.fulfill({ contentType: "application/json", body: legacyCounts ? legacyBody : body });
      }
      return route.continue();
    });
    await page.goto(entry);
    const cards = page.locator(".index-person-card");
    await cards.first().waitFor();
    const names = () => cards.evaluateAll(nodes => nodes.map(node => (node.querySelector(".index-person-alias") || node.querySelector("strong")).textContent));
    assert.deepEqual(await names(), expected("recommended", "smart", 64));
    const filter = page.getByRole("navigation", { name: "演员分类", exact: true });
    await filter.getByRole("button", { name: /^全部/ }).click();
    assert.deepEqual(await names(), expected("all", "smart", 64));
    await page.getByRole("button", { name: "排序，当前推荐排序", exact: true }).click();
    await page.getByRole("button", { name: /^名称排序/ }).click();
    assert.deepEqual(await names(), expected("all", "name", 64));
    assert.equal(reads.length, 1, "sorting and filtering use the same dashboard snapshot");
    assert.deepEqual(errors, []);
    for (const [option, sort] of [[/^推荐排序/, "smart"], [/^名称排序/, "name"]]) {
      await page.getByRole("button", { name: /^排序，当前/ }).click();
      await page.getByRole("button", { name: option }).click();
      assert.deepEqual(await names(), expected("all", sort, 64), `returning to ${sort} keeps the same first page and tie order`);
    }
    const append = () => page.getByRole("button", { name: /^向下滑动继续加载/ }).evaluate(button => button.click());

    for (const target of [128, 192, 256, 320]) {
      await append();
      assert.deepEqual(await names(), expected("all", "name", target));
    }
    await page.waitForFunction(async () => {
      const { readCachedJson } = await import(new URL("./js/cache.js", location.href));
      return Boolean((await readCachedJson(location.origin, "/api/library"))?.payload?.people?.length);
    });
    offline = true;
    await page.reload(); await cards.first().waitFor();
    assert.deepEqual(await names(), expected("all", "name", 64), "offline reload uses the same real cached snapshot and persisted filter/sort");
    await page.evaluate(async () => {
      const { setAccountOwner } = await import(new URL("./js/account-owner.js", location.href));
      setAccountOwner(location.origin, "pending");
    });
    assert.equal(await cards.count(), 0, "an account transition retires the mounted ranking");
    assert.deepEqual(errors, []);
    console.log("PASS actual IndexedDB offline reload and account invalidation");

    offline = false;
    legacyCounts = true;
    await page.reload();
    await page.waitForFunction(() => document.getElementById("viewMeta")?.textContent.startsWith("900 位演员"));
    await page.locator('#moduleChrome button[aria-label^="排序"]').click();
    await page.getByRole("button", { name: /^推荐排序/ }).click();
    const oldOrder = await page.evaluate(people => {
      const name = person => person.actorProfile.displayName || person.name;
      return people.sort((a, b) => Number(Boolean(b.actorProfile.avatarUrl)) - Number(Boolean(a.actorProfile.avatarUrl))
        || b.workCount - a.workCount || b.sourceCount - a.sourceCount || name(a).localeCompare(name(b), "zh-Hans-CN"))
        .map(person => person.name);
    }, legacyPeople);
    assert.deepEqual(await names(), oldOrder.slice(0, 64));
    await append();
    await append();
    assert.deepEqual(await names(), oldOrder.slice(0, 192));
    console.log("PASS historical non-numeric counts keep exact Chromium full-sort order");
  } finally { await page.close(); }
} finally {
  await browser?.close(); service.kill("SIGTERM"); await Promise.race([exit, delay(3000)]);
}

function expected(filter, sort, visible) {
  const rows = people.filter(person => filter === "all" || !person.isWestern && person.actorProfile.gender !== "male" && person.actorProfile.avatarUrl);
  const name = person => person.actorProfile.displayName || person.name;
  const byName = (a, b) => name(a).localeCompare(name(b), "zh-Hans-CN");
  const byVisual = (a, b) => Number(Boolean(b.actorProfile.avatarUrl)) - Number(Boolean(a.actorProfile.avatarUrl));
  rows.sort((a, b) => sort === "name" ? byName(a, b) || b.workCount - a.workCount || byVisual(a, b)
    : byVisual(a, b) || b.workCount - a.workCount || b.sourceCount - a.sourceCount || byName(a, b));
  return rows.slice(0, visible).map(row => row.name);
}
