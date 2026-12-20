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
const starts = async () => {
  await firstCard.waitFor();
  await page.locator(".feed-start:enabled[aria-disabled=false]").waitFor();
};
const view = async id => {
  await page.waitForURL(url => url.pathname === `/short-videos/${id}`);
  await page.locator(".short-video-browser .short-video-close").waitFor();
};
const back = async () => {
  await page.locator(".short-video-browser .short-video-close").click();
  await starts();
};

try {
  // With 144 rows the random selection must be able to reach index 129,
  // even when the only accepted list page contains rows 0..47.
  await page.addInitScript(() => { Math.random = () => .9; });
  await page.goto(home);
  await starts();
  assert(!w.requests.some(p => p.includes("/manage/")));
  await start.click();
  await view(workId(0));
  await back();
  await shuffle.click();
  await view(workId(129));
  const randomRequest = w.requests.find(p => p.includes("offset=129"));
  assert(randomRequest && randomRequest.includes("limit=1") && randomRequest.includes("source=liked"));
  await back();
  await page.reload();
  await starts();
  await start.click();
  await view(workId(129));
  assert(w.requests.some(p => p.startsWith(`/api/short-videos/${workId(129)}?`) && p.includes("inFeed=1")));
  await back();

  await page.setViewportSize({ width: 390, height: 812 });
  assert.equal(w.requests.filter(p => p.includes("/manage/")).length, 0, "the feed never polls the downloader");
  w.admin = false;
  await page.goto(home);
  await starts();
  await page.locator(".feed-more").click();
  assert(!await page.locator(".feed-manage").isVisible() && !await page.locator(".feed-add").isVisible());
  w.admin = true;
  await page.goto(home);
  await starts();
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
  const share = "https://www.douyin.com/note/7610000000000000001?unused=secret";
  await check(share, "下载到我的喜欢");
  assert.equal(w.writes.length, 0);
  await find("#confirm").click();
  await waitRows(1);
  assert.equal(w.writes.length, 1);
  assert.equal(w.writes[0].works[0].url, share.split("?")[0]);
  assert.equal(w.writes[0].profile_tab, "like");
  assert.equal(await find("#query").inputValue(), "7610000000000000001");
  await find("#filter-summary button").click();
  await waitRows(20);
  assert(!(await find("#rows").textContent()).includes("FIXTURE_PRIVATE"));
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
  assert.equal(firstPageReads(), beforeSync, "a sync cannot replace the feed");
  await page.locator(".feed-refresh").click();
  await page.locator(".feed-refresh").waitFor({ state: "hidden" });
  await starts();
  assert.equal(firstPageReads(), beforeSync + 1);
  assert(w.requests.some(p => p.startsWith("/api/short-videos?") && p.includes("refresh=1") && p.includes("limit=48")));
  assert.equal(await unsynced.locator("a").getAttribute("href"), `/short-videos/${workId(4)}?source=all`);
  await find("#add").click();
  await check("https://www.douyin.com/user/test-fixture", "确认采集主页");
  await find("#confirm").click();
  await find("#message").filter({ hasText: "采集任务 #25" }).waitFor();
  assert.equal(w.writes[2].max, 50);
  w.followSync = { pending: 3, attention: 2, upgradeRequired: 1 };
  w.online = false;
  await find("#refresh").click();
  await find("#online").filter({ hasText: "离线" }).waitFor();
  await find("#message").filter({ hasText: "保留上次结果" }).waitFor();
  assert(await unsynced.locator("a").isVisible());
  w.admin = false;
  await find("#refresh").click();
  await find("#restricted").waitFor();
  assert.equal(await find("#rows tr").count(), 0);
  assert(!await find("#add").isEnabled());
  assert.deepEqual(errors, []);
  assert.deepEqual(w.unexpected, []);
  console.log("Short-video workspace feed, resume, permissions, inspect, submit, retry, sync and offline flows passed.");
} finally {
  await browser.close();
  await w.close();
}
