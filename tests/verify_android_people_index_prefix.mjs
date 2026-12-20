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
  const errors = [];
  let offline = false;
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || !["GET", "HEAD"].includes(request.method())) {
        errors.push(`${request.method()} ${url.origin}${url.pathname}`);
        return route.abort();
      }
      if (url.pathname === "/api/library") {
        return offline ? route.abort() : route.fulfill({ contentType: "application/json", body });
      }
      return route.continue();
    });
    await page.goto(entry);
    const cards = page.locator(".index-person-card");
    await cards.first().waitFor();
    const names = () => cards.evaluateAll(nodes => nodes.map(node => (node.querySelector(".index-person-alias") || node.querySelector("strong")).textContent));
    const filter = page.getByRole("navigation", { name: "演员分类", exact: true });
    await filter.getByRole("button", { name: /^全部/ }).click();
    await page.getByRole("button", { name: "排序，当前推荐排序", exact: true }).click();
    await page.getByRole("button", { name: /^名称排序/ }).click();
    const savedNames = await names();
    assert.deepEqual(errors, []);
    await page.waitForFunction(async () => {
      const { readCachedJson } = await import(new URL("./js/cache.js", location.href));
      return Boolean((await readCachedJson(location.origin, "/api/library"))?.payload?.people?.length);
    });
    offline = true;
    await page.reload(); await cards.first().waitFor();
    assert.deepEqual(await names(), savedNames, "offline reload uses the same real cached snapshot and persisted filter/sort");
    await page.evaluate(async () => {
      const { setAccountOwner } = await import(new URL("./js/account-owner.js", location.href));
      setAccountOwner(location.origin, "pending");
    });
    assert.equal(await cards.count(), 0, "an account transition retires the mounted ranking");
    assert.deepEqual(errors, []);
    console.log("PASS actual IndexedDB offline reload and account invalidation");
  } finally { await page.close(); }
} finally {
  await browser?.close(); service.kill("SIGTERM"); await Promise.race([exit, delay(3000)]);
}
