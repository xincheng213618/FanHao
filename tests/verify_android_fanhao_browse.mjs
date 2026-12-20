import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { normalizeBrowseFilter, normalizeBrowseSort } from "../android-client/www/js/work-browse.js";

assert.equal(normalizeBrowseFilter("not:ltx,localMarkedA,all,bad,localMarkedA"), "localMarkedA");
assert.equal(normalizeBrowseFilter("ltx,not:ltx,not:bogus,quality4k", true), "not:ltx,quality4k");
assert.equal(normalizeBrowseSort("bad"), "");
assert.equal(normalizeBrowseSort("size"), "sizeDesc");

const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(existsSync);
assert(executablePath, "Android browse verification requires private Chromium");
const server = spawn(process.execPath, ["tests/serve_android_gallery_navigation_fixture.mjs"], { stdio: ["ignore", "pipe", "inherit"] });
const exit = once(server, "exit");
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("fixture startup timed out")), 10000);
    server.stdout.on("data", data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(String(data));
      if (url) { clearTimeout(timer); resolve(url[0]); }
    });
    server.once("exit", () => { clearTimeout(timer); reject(Error("fixture exited")); });
  });
  browser = await chromium.launch({ executablePath, headless: true });
  for (const [width, height] of [[320, 568], [375, 776]]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(5000);
    const errors = [], requests = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route(url => url.origin !== origin, route => route.abort());
    await page.route(url => url.origin === origin && ["/api/works", "/api/fanhao/search"].includes(url.pathname), route => {
      const url = new URL(route.request().url());
      const { sort, filter, category, q, excludeWestern } = Object.fromEntries(url.searchParams);
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      requests.push({ sort, filter, category, offset, limit, excludeWestern });
      // Deliberately no local A or rating metadata. Only the server can order and filter these rows.
      const total = filter === "favorite" ? 0 : 120;
      const works = Array.from({ length: Math.min(limit, total - offset) }, (_, i) => ({
        id: i + offset === 60 ? "fixture-fanhao-work-1" : "synthetic-" + (i + offset), title: "合成条目 " + (total - offset - i),
        code: "TEST-" + (100 + i + offset), personName: "合成人物", personId: "fixture-person", playableCount: 1,
        favorite: i % 2 === 0, progress: i % 4 === 2 ? { percent: 25 } : null,
        infoSummary: { releaseDate: "2026-11-27" },
        cachedCover: { coverUrl: "/fixture/poster/work-one.svg" }
      }));
      return route.fulfill({ json: { sort, filter, q, category, total, works, offset, limit, people: [] } });
    });
    const run = await (await page.request.post(origin + "/fixture/new-run?scenario=fanhao-search")).json();
    const url = new URL(run.url, origin);
    await page.goto(url.href);
    const toolbar = page.locator(".fanhao-search-result-toolbar");
    const sheet = page.locator(".fanhao-filter-sheet");
    const cards = page.locator("#viewContent .work-list .work-card");
    const ready = async count => {
      await page.waitForFunction(n => document.querySelectorAll("#viewContent .work-list .work-card").length === n, count);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await cards.locator(".work-card-folder-button, button[aria-haspopup='dialog']").count(), 0);
      assert.equal(await cards.getByText(/收藏到|改夹/).count(), 0);
      assert.equal(await cards.first().locator(".work-cover-badge.favorite").textContent(), "已收藏");
      assert.equal(await cards.nth(2).locator(".favorite-marker").getAttribute("aria-label"), "已收藏");
      assert.equal(await cards.nth(2).locator(".work-cover-badge.progress").textContent(), "在看 25%");
    };
    const verifyIdentity = async (card, columns) => {
      const bounds = await card.evaluate(node => {
        const rect = selector => {
          const el = node.querySelector(selector);
          const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
          return { left, right, top, bottom, width, height, clipped: el.scrollWidth > el.clientWidth };
        };
        return { code: rect(".work-card-code"), actor: rect("button.work-card-grid-person"), date: rect(".work-card-grid-meta") };
      });
      const { actor, code, date } = bounds;
      assert(![actor, code, date].some(item => item.clipped), JSON.stringify(bounds));
      if (columns === 2) {
        assert(actor.left >= code.right && actor.left >= date.right && actor.top < code.bottom && actor.bottom > date.top, JSON.stringify(bounds));
        assert(actor.height >= 44 && actor.width >= 44);
      } else {
        assert(actor.top >= code.bottom && actor.bottom <= date.top && actor.width >= code.width, JSON.stringify(bounds));
      }
    };
    const openFilters = async () => {
      await toolbar.locator(".fanhao-browse-filter").click();
      await sheet.waitFor();
      assert(await sheet.locator("footer").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    };
    await ready(48);
    assert.equal(requests.at(-1).sort, "popularityDesc");
    assert.equal(requests.at(-1).excludeWestern, "1");
    assert(await toolbar.evaluate(el => [...el.children].every(b => b.offsetWidth >= 44 && b.offsetHeight >= 44)));
    await toolbar.getByRole("button", { name: "发行最新", exact: true }).click();
    await ready(48);
    assert.equal(requests.at(-1).sort, "releaseDesc");
    await toolbar.getByRole("button", { name: "发行最早", exact: true }).click();
    await ready(48);
    assert.equal(requests.at(-1).sort, "releaseAsc");
    await toolbar.locator(".fanhao-more-sorts").click();
    await page.getByRole("button", { name: "番号升序", exact: true }).click();
    await ready(48);
    assert.equal(requests.at(-1).sort, "codeAsc");
    await openFilters();
    const before = requests.length;
    await sheet.getByRole("button", { name: "A 标记", exact: true }).click();
    await sheet.getByRole("button", { name: "LTX", exact: true }).dblclick();
    assert.equal(requests.length, before);
    await sheet.getByText("应用筛选（2）").click();
    await ready(48);
    assert.equal(requests.at(-1).filter, "localMarkedA,not:ltx");
    assert.equal(await cards.first().locator(".work-card-title").textContent(), "合成条目 120");
    await page.locator(".fanhao-search-results .load-more button").click();
    await ready(96);
    assert.equal(requests.at(-1).offset, 48);
    const target = cards.nth(60);
    await target.evaluate(el => el.scrollIntoView({ block: "center" }));
    const reads = requests.length;
    for (const columns of [3, 2]) {
      await toolbar.locator(".fanhao-grid-switch").click();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await cards.first().evaluate(el => getComputedStyle(el.parentNode).gridTemplateColumns.split(" ").length), columns);
      await verifyIdentity(target, columns);
      assert(await target.evaluate(el => el.getBoundingClientRect().top < innerHeight && el.getBoundingClientRect().bottom > 0),
        "the visible work must stay in view across density changes");
      assert.equal(requests.length, reads);
    }
    await target.locator(".work-cover-frame").click();
    await page.locator(".work-detail-hero").waitFor();
    await page.locator(".fanhao-detail-chrome-back").click();
    await ready(96);
    await page.waitForFunction(() => {
      const bounds = document.querySelectorAll(".fanhao-search-results .work-card")[60].getBoundingClientRect();
      return bounds.top < innerHeight && bounds.bottom > 0;
    });
    assert.equal(requests.at(-1).filter, "localMarkedA,not:ltx");
    assert.equal(requests.at(-1).sort, "codeAsc");
    await page.getByRole("button", { name: "清空筛选" }).click();
    await ready(48);
    assert.equal(requests.at(-1).filter, "all");
    await openFilters();
    await sheet.getByRole("button", { name: "收藏", exact: true }).click();
    await sheet.getByText("应用筛选（1）").click();
    await page.getByText(/没有符合筛选的作品/).waitFor();
    await page.getByRole("button", { name: "移除收藏" }).click();
    await ready(48);
    await page.locator(".fanhao-search-page-back").click();
    await page.waitForFunction(() => document.querySelector("#contentPanel")?.dataset.view === "people");
    url.hash = "#categories?category=censored";
    await page.goto(url.href);
    await page.locator(".fanhao-primary-nav").waitFor();
    await ready(48);
    assert.equal(requests.at(-1).category, "censored");
    await verifyIdentity(cards.first(), 2);
    assert.notEqual(requests.at(-1).sort, "codeAsc", "feed sort must remain independent from search");
    await openFilters();
    await sheet.getByRole("button", { name: "4K", exact: true }).click();
    await sheet.getByText("应用筛选（1）").click();
    await ready(48);
    assert.equal(requests.at(-1).filter, "quality4k");
    assert.deepEqual(errors, []);
    await page.close();
    console.log("PASS Android browse", width, "sort, filter, empty state, offset, visible anchor and independent feed");
  }
} finally {
  await browser?.close();
  server.kill();
  await exit;
}
