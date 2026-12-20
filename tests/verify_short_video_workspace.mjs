import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright-core";
import { startShortVideoWorkspace } from "./fixtures/short-video-workspace.mjs";

const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(file => file && fs.existsSync(file));
assert(executablePath, "This test requires a local Chromium browser");
const browser = await chromium.launch({ executablePath, headless: true });
const w = await startShortVideoWorkspace();
const { origin, workId } = w;
const home = origin + "/short-videos";
const management = home + "/manage/downloads";
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
context.setDefaultTimeout(6000);
const errors = [];
context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
await context.route("**/*", route => {
  if (new URL(route.request().url()).origin === origin) return route.continue();
  errors.push("Unexpected external request");
  return route.abort();
});
const page = await context.newPage();
const start = page.locator(".feed-start");
const shuffle = page.locator(".feed-shuffle");
const firstCard = page.locator(".short-video-card").first();
const starts = async label => {
  await page.getByRole("button", { name: label, exact: true }).waitFor();
  await firstCard.waitFor();
  await page.locator(".feed-start:enabled[aria-disabled=false]").waitFor();
};
const noOverflow = async target => {
  const sizes = await target.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert(sizes[0] <= sizes[1], `Horizontal overflow ${sizes} at ${target.url()}`);
};
const view = async id => {
  await page.waitForURL(url => url.pathname === `/short-videos/${id}`);
  await page.locator(".short-video-browser .short-video-close").waitFor();
};
const back = async () => {
  await page.locator(".short-video-browser .short-video-close").click();
  await starts("接着刷");
};
const gate = predicate => {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  w.block = async url => {
    if (predicate(url)) { entered.resolve(); await released.promise; }
  };
  return {
    entered: () => Promise.race([entered.promise, new Promise((_, reject) => {
      setTimeout(() => reject(new Error("fixture gate missed its request")), 6000).unref();
    })]),
    release: () => { released.resolve(); w.block = null; }
  };
};

try {
  // With 144 rows the random selection must be able to reach index 129,
  // even when the only accepted list page contains rows 0..47.
  await page.addInitScript(() => { Math.random = () => .9; });
  await page.goto(home);
  await starts("开始刷");
  assert.equal(await page.locator(".feed-add").getAttribute("href"), "/short-videos/manage/downloads#add");
  assert.equal(await page.locator(".feed-manage").getAttribute("href"), "/short-videos/manage/downloads");
  assert.equal(w.requests.filter(p => p.startsWith("/api/short-videos?")).length, 1);
  assert(!w.requests.some(p => p.includes("/manage/")));
  await start.focus();
  await start.press("Enter");
  await view(workId(0));
  await back();
  await page.waitForFunction(() => document.activeElement?.dataset?.feedEntry === "start");
  await shuffle.click();
  await view(workId(129));
  const randomRequest = w.requests.find(p => p.includes("offset=129"));
  assert(randomRequest && randomRequest.includes("limit=1") && randomRequest.includes("source=liked"));
  await back();
  await page.reload();
  await starts("接着刷");
  await start.click();
  await view(workId(129));
  assert(w.requests.some(p => p.startsWith(`/api/short-videos/${workId(129)}?`) && p.includes("inFeed=1")));
  await back();
  await page.reload();
  await starts("接着刷");
  w.stale = workId(129);
  await start.click();
  await page.locator(".feed-notice").waitFor();
  await starts("开始刷");
  assert((await page.locator(".feed-notice").textContent()).includes("已不在此列表"));
  w.stale = "";

  await page.goto(home + "?source=all&media=gallery&q=sample-topic");
  await starts("开始刷");
  const delayed = gate(url => url.searchParams.get("offset") === "129");
  try {
    await shuffle.click();
    await delayed.entered();
    await page.locator('.short-video-source-tab[data-source="liked"]').click();
    await page.locator('.short-video-source-tab[data-source="liked"].active').waitFor();
  } finally { delayed.release(); }
  await starts("开始刷");
  assert(w.requests.some(p => p.includes("source=all") && p.includes("offset=129") && p.includes("media=gallery") && p.includes("q=sample-topic")));
  assert.equal(new URL(page.url()).pathname, "/short-videos");
  await start.click();
  await view(workId(0));
  await back();
  assert(!(await page.evaluate(() => localStorage.getItem("fanhao.shortVideo.feedEntries.v1"))).includes("sample-topic"));
  await page.goto(home);
  await starts("开始刷");
  await page.evaluate(() => window.scrollTo(0, 1200));
  assert(await page.evaluate(() => window.scrollY > 800));
  await page.locator('.short-video-source-tab[data-source="history"]').click();
  await page.getByRole("heading", { name: "历史", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.scrollY), 0, "a new category starts at the top");
  await page.goto(home);
  await starts("开始刷");
  await page.locator(".short-video-delete-tool").filter({ hasText: "选择删除" }).click();
  assert(!await start.isVisible());
  await page.goto(home);
  await starts("开始刷");

  for (const width of [1600, 1141, 1024, 980, 790, 720, 600, 480, 430, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll(".short-video-card")];
      if (!cards.length) return false;
      const columns = cards.filter(c => c.offsetTop === cards[0].offsetTop).length;
      const grid = document.querySelector(".short-video-virtual-grid");
      const desired = Math.floor((grid.clientWidth + 10) / (grid.clientWidth < 580 ? 150 : 198));
      return columns === desired;
    });
    await noOverflow(page);
    if (width <= 430) {
      const toolbar = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const sort = rect(".short-video-sort-control select");
        return { sortWidth: sort.width, gap: Math.abs(rect(".short-video-quality-filter").top - sort.top) };
      });
      assert(toolbar.sortWidth >= (width <= 365 ? 104 : 112) && toolbar.gap <= 4, `narrow controls ${width} ${JSON.stringify(toolbar)}`);
    }
    const dims = await firstCard.evaluate(el => {
      const rect = el.querySelector(".short-video-thumb").getBoundingClientRect();
      return [rect.width, rect.height, el.offsetHeight, document.querySelectorAll(".short-video-card").length];
    });
    assert(Math.abs(dims[1] - dims[0] * 4 / 3) < 1 && Math.abs(dims[2] - dims[1] - 70) <= 1, `grid ${width} ${dims}`);
    assert(dims[3] <= 60, "bounded virtual grid");
    if (width <= 430) assert(dims[0] <= width / 2 && dims[0] >= 135);
  }
  await page.locator(".feed-more").click();
  await page.locator(".feed-manage").waitFor();
  await noOverflow(page);
  await page.goto(home + "?q=empty");
  await page.locator(".short-video-empty").filter({ hasText: "没有找到" }).waitFor();
  assert.equal(await page.getByText("还没有短视频。", { exact: true }).count(), 0);
  assert(!await start.isEnabled());
  await page.locator('.short-video-source-tab[data-source="authors"]').click();
  await page.locator(".short-video-author-index-status").filter({ hasText: "还没有作者数据" }).waitFor();
  assert.equal(await page.locator(".short-video-author-index-status").evaluate(el => getComputedStyle(el).backgroundColor),
    "rgb(30, 31, 37)");
  w.empty = true;
  await page.goto(home);
  await page.locator(".short-video-empty").filter({ hasText: "粘贴抖音作品链接" }).waitFor();
  w.empty = false;
  assert.equal(w.requests.filter(p => p.includes("/manage/")).length, 0, "the feed never polls the downloader");
  w.admin = false;
  await page.goto(home);
  await starts("开始刷");
  await page.locator(".feed-more").click();
  assert(!await page.locator(".feed-manage").isVisible() && !await page.locator(".feed-add").isVisible());
  w.admin = true;
  await page.goto(home);
  await starts("开始刷");
  const [admin] = await Promise.all([context.waitForEvent("page"), page.locator(".feed-add").click()]);
  const find = selector => admin.locator(selector);
  const check = async (link, label) => {
    await find("#share").fill(link);
    await find("#confirm").click();
    await admin.getByRole("button", { name: label, exact: true }).waitFor();
  };
  const waitRows = async n => admin.waitForFunction(n => document.querySelector("#results")?.getAttribute("aria-busy") === "false"
    && document.querySelectorAll("#rows tr").length === n, n);
  await admin.waitForURL(management + "#add");
  await find("#intake[open]").waitFor();
  await check("https://example.invalid/video/7600000000000000001", "重新检查");
  await check(workId(0), "直接播放");
  await check(workId(2), "查看记录");
  await check("https://www.douyin.com/user/test-profile", "确认采集主页");
  assert((await find("#preview").textContent()).includes("50"));
  const share = "https://www.douyin.com/note/7610000000000000001?unused=secret";
  await check(share, "下载到我的喜欢");
  assert.equal(w.writes.length, 0);
  await noOverflow(admin);
  await find("#confirm").click();
  await waitRows(1);
  assert.equal(w.writes.length, 1);
  assert.equal(w.writes[0].works[0].url, share.split("?")[0]);
  assert.equal(w.writes[0].profile_tab, "like");
  assert.equal(await find("#query").inputValue(), "7610000000000000001");
  assert.equal(await find("#rows .badge").textContent(), "待下载");
  await find("#filter-summary button").click();
  await waitRows(20);
  const first = await find("#rows .title").first().textContent();
  await find("#next").click();
  await find("#page").filter({ hasText: "第 2 页" }).waitFor();
  const second = await find("#rows tr").first().textContent();
  await find("#next").click();
  await waitRows(7);
  await find("#prev").click();
  await waitRows(20);
  assert.equal(await find("#rows tr").first().textContent(), second);
  await find("#prev").click();
  await find("#page").filter({ hasText: "第 1 页" }).waitFor();
  assert.equal(await find("#rows .title").first().textContent(), first);
  assert.equal(await find("#rows progress").getAttribute("value"), "35");
  assert(!(await find("#rows").textContent()).includes("FIXTURE_PRIVATE"));
  for (const width of [320, 360, 390, 550, 700, 705, 860, 1024, 1280]) {
    await admin.setViewportSize({ width, height: 812 });
    await noOverflow(admin);
    if (width === 390) {
      await find("#services-toggle").click();
      await find("#sync").waitFor();
      await noOverflow(admin);
      await find("#services-toggle").click();
    }
  }
  await find('[data-status="failed"]').click();
  await waitRows(1);
  await find("#rows [data-retry]").click();
  await waitRows(0);
  assert.deepEqual(w.writes[1], { pathname: "/api/links/retry", id: 97 });
  await find('[data-status="downloaded"]').click();
  await waitRows(20);
  const unsynced = find("#rows tr").filter({ hasText: workId(4) });
  assert.equal(await unsynced.locator("a").count(), 0);
  // A scroll may prefetch the next page, but may never replace the first one.
  const firstPageReads = () => w.requests.filter(p => p.startsWith("/api/short-videos?")
    && !/[?&](?:offset|cursor)=/.test(p)).length;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo(0, 1000));
  const beforeSync = firstPageReads();
  await find("#sync").click();
  await unsynced.locator("a").waitFor();
  assert.equal(w.syncCount, 1);
  await page.locator(".feed-refresh").waitFor();
  assert(await page.evaluate(() => window.scrollY > 800), "a new import preserves the viewing position");
  assert.equal(firstPageReads(), beforeSync, "a sync cannot replace the feed");
  await page.locator(".feed-refresh").click();
  await page.locator(".feed-refresh").waitFor({ state: "hidden" });
  await starts("开始刷");
  assert.equal(await page.evaluate(() => window.scrollY), 0, "accepting the update returns to the new first page");
  assert.equal(firstPageReads(), beforeSync + 1);
  assert(w.requests.some(p => p.startsWith("/api/short-videos?") && p.includes("refresh=1") && p.includes("limit=48")));
  assert.equal(await unsynced.locator("a").getAttribute("href"), `/short-videos/${workId(4)}?source=all`);
  await find("#add").click();
  await check("https://www.douyin.com/user/test-fixture", "确认采集主页");
  await find("#confirm").click();
  await find("#message").filter({ hasText: "采集任务 #25" }).waitFor();
  assert.equal(w.writes[2].max, 50);
  const slow = gate(url => url.pathname.endsWith("/inspect"));
  try {
    await find("#add").click();
    await find("#share").fill(workId(0));
    await find("#confirm").click();
    await slow.entered();
    await find("#share").fill("edited");
  } finally { slow.release(); }
  assert.equal(await find("#confirm").textContent(), "检查链接");
  await find("#cancel").click();
  w.followSync = { pending: 3, attention: 2, upgradeRequired: 1 };
  w.online = false;
  await find("#refresh").click();
  await find("#online").filter({ hasText: "离线" }).waitFor();
  const syncNotice = await find("#manager-note").textContent();
  assert.match(syncNotice, /3 个作者的关注状态待同步/);
  assert.match(syncNotice, /升级下载器/);
  assert.match(syncNotice, /2 个关注状态未被接受/);
  await noOverflow(admin);
  await find("#message").filter({ hasText: "保留上次结果" }).waitFor();
  assert(await unsynced.locator("a").isVisible());
  w.admin = false;
  await find("#refresh").click();
  await find("#restricted").waitFor();
  assert.equal(await find("#rows tr").count(), 0);
  assert(!await find("#add").isEnabled());
  assert.deepEqual(errors, []);
  assert.deepEqual(w.unexpected, []);
  console.log("Short-video workspace passed private Chromium feed, scoped resume, cancellation, responsive grid, permissions, inspect, submit, paging, retry, sync and offline flows.");
} finally {
  await browser.close();
  await w.close();
}
