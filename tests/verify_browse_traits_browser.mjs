import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { matchesWorkTraitFilter, mediaClassificationSearch } from "../lib/work-traits.js";
import { baseWorkFilter } from "../public/modules/fanhao/work-filter-condition.js";
import { createJasnaCounter } from "../public/modules/fanhao/jasna.js";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const specialTag = '剧情,组合/"[]<img>';
const tags = ["单体作品", "美少女电影", specialTag, ...Array.from({ length: 15 }, (_, i) => `资料标签 ${i}`)];
const fixtureClassifications = [["ltx", "LTX"], ["ltxLocal", "LTX 本地"], ["quality1080p", "1080p"], ["formatMkv", "MKV"]];
const requests = [];
let legacyCollections = false;
const works = Array.from({ length: 96 }, (_, id) => ({
  id: `trait-${id}`, title: `ZZZ-${100 + id} 测试作品`, personId: "trait-person", videoCount: 1, playableCount: 1,
  favorite: id >= 70, infoCount: 1, modifiedAt: "2026-10-23", infoSummary: { rating: 4, releaseDate: "2026-10-23" },
  progress: id === 80 ? { percent: 42 } : null,
  availability: { hasMagnet: true, hasSubtitles: true },
  traits: {
    tags: id >= 70 ? tags : id === 0 ? ["单体作品", "人物范围标签"] : ["单体作品"],
    flags: { uncensored: id >= 80, uncensoredAi: false, subtitled: false, quality4k: false,
      ...Object.fromEntries(fixtureClassifications.map(([key]) => [key, id === 95])) },
    editions: id >= 80 ? [{ key: "uncensored", label: "无码", evidence: ["文件名：ZZZ-U.mp4"] }] : []
  }
}));
for (const [key, label] of fixtureClassifications) {
  works.at(-1).traits.editions.push({ key, label, evidence: ["fixture"] });
}
for (const id of [90, 95]) {
  works[id].localMarkers = ["A"];
  works[id].traits.flags.quality4k = true;
  works[id].traits.editions.push({ key: "quality4k", label: "4K", evidence: ["fixture"] });
}
Object.assign(works[81].infoSummary, { rating: 0, ratingCount: 0 });
Object.assign(works[82].infoSummary, { rating: 0, ratingCount: 2 });
const person = { id: "trait-person", name: "标签测试人物", workCount: works.length, videoCount: works.length, sourceCount: 1 };
const secondPerson = { ...person, id: "second-person", name: "另一位人物", workCount: 1, videoCount: 1 };
const remoteWorks = [true, false].map((hasMagnet) => ({
  ...works[0], id: hasMagnet ? "remote-magnet" : "remote-no-magnet", missingLocal: true,
  videoCount: 0, playableCount: 0, infoCount: 0, availability: { hasMagnet }, javdbUrl: "/fixture-javdb/source"
}));
const metadataWorks = [
  { ...works[0], id: "summary-only", infoCount: 0, remoteCoverUrl: "/fixture-logo.svg" },
  { ...works[0], id: "file-only", infoSummary: null },
  { ...works[0], id: "no-metadata", infoSummary: null, infoCount: 0 },
  remoteWorks[0]
];
const studios = [
  { id: "alpha", name: "Alpha Studio", localWorkCount: 4, logoUrl: "/fixture-logo.svg" },
  { id: "beta", name: "Beta Studio", localWorkCount: 96 },
  { id: "broken", name: "缺失 Logo", localWorkCount: 3, logoUrl: "/fixture-missing.svg" },
  { id: "unsafe", name: "其他片商", localWorkCount: 2, logoUrl: "javascript:alert(1)" }
];

function traitFacets(items) {
  const tagCounts = new Map();
  const jasna = createJasnaCounter();
  const editions = new Map();
  for (const work of items) {
    jasna.add(work.traits.jasna);
    for (const name of new Set(work.traits.tags)) tagCounts.set(name, (tagCounts.get(name) || 0) + 1);
    for (const edition of work.traits.editions) editions.set(edition.key, (editions.get(edition.key) || 0) + 1);
  }
  return { total: items.length, ...jasna.result(), tags: [...tagCounts].map(([name, count]) => ({ name, count })), editions: [...editions].map(([key, count]) => ({ key, name: "无码", count })) };
}

function matches(work, filter) {
  const base = baseWorkFilter(filter);
  if (base !== filter) return !matches(work, base);
  if (filter.startsWith("tag:") || filter.startsWith("jasna")) return matchesWorkTraitFilter(work.traits, filter);
  if (filter === "favorite") return work.favorite;
  if (filter === "hasMagnet") return work.availability.hasMagnet;
  if (filter === "localMarkedA") return work.localMarkers?.includes("A") === true;
  if (Object.hasOwn(work.traits.flags, filter)) return work.traits.flags[filter];
  return true;
}

function paged(url, extra = {}, source = works) {
  const filters = (url.searchParams.get("filter") || "all").split(",");
  const classification = url.pathname === "/api/search" && mediaClassificationSearch(url.searchParams.get("q"));
  const query = url.pathname.startsWith("/api/people/") ? url.searchParams.get("q") || "" : "";
  const selected = source.filter((work) => filters.every((filter) => matches(work, filter)) && (!classification
    || ((classification.key === "all" || work.traits.flags[classification.key]) && (!classification.query || work.title.includes(classification.query))))
    && (!query || work.title.toLowerCase().includes(query.toLowerCase())));
  const offset = Number(url.searchParams.get("offset")) || 0;
  const limit = Number(url.searchParams.get("limit")) || 64;
  const facetSource = url.searchParams.get("traitScope") === "person" ? source : selected;
  return { ...extra, ...(query ? { query } : {}), total: selected.length, facets: { all: source.length },
    supportsFilterExclusion: true, traitFacets: traitFacets(facetSource), works: selected.slice(offset, offset + limit) };
}

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://fixture");
  if (url.pathname.startsWith("/api/")) {
    res.setHeader("X-FanHao-Account-Owner", "guest");
    res.setHeader("X-FanHao-Account-Role", "guest");
    res.setHeader("X-FanHao-Library-Admin", "1");
    requests.push(url);
    let data = {};
    if (url.pathname === "/api/modules") data = { modules: [] };
    if (url.pathname === "/api/library") data = { scope: "main", people: [person, secondPerson], access: { mode: "local" }, totals: {}, user: {} };
    if (url.pathname === "/api/people/trait-person") {
      data = paged(url, { person });
    }
    if (url.pathname === "/api/people/second-person") data = { person: secondPerson, total: 1, works: [{ ...works[0], id: "second-work", personId: secondPerson.id }] };
    if (url.pathname === "/api/search") {
      data = url.searchParams.get("q") === "remote-fixture"
        ? { people: [], works: remoteWorks, total: remoteWorks.length }
        : paged(url, { people: [] });
      // Supply a mixed page so client filtering is exercised independently
      // of the server. Classification pages only include local works.
      if (["metadata-fixture", "class:all metadata-fixture"].includes(url.searchParams.get("q"))) {
        const classification = url.searchParams.get("q").startsWith("class:");
        const items = classification ? metadataWorks.filter(work => !work.missingLocal) : metadataWorks;
        data = { people: [], works: items, total: items.length, supportsFilterExclusion: true };
      }
    }
    if (url.pathname === "/api/code-prefixes") data = { prefixes: [{ prefix: "ZZZ", localCount: 96 }], localWorkCount: 96 };
    if (url.pathname === "/api/code-prefixes/ZZZ") data = paged(url, { codePrefix: { prefix: "ZZZ", localCount: 96 } });
    if (url.pathname === "/api/studios") {
      const makers = studios;
      data = { makers, total: makers.length };
    }
    if (url.pathname === "/api/favorites") {
      data = legacyCollections ? { total: 96, works: works.slice(0, 8), folders: [], selectedFolderId: "all" }
        : paged(url, { folders: [], selectedFolderId: "all" });
    }
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(data)); return;
  }
  if (url.pathname === "/fixture-logo.svg") {
    res.writeHead(200, { "Content-Type": "image/svg+xml" });
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect fill="#e4efe9" width="120" height="120"/><text x="60" y="70" text-anchor="middle">Alpha</text></svg>'); return;
  }
  if (url.pathname === "/fixture-javdb/source") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Synthetic source"); return;
  }
  const pathname = /^\/fanhao(?:\/|$)/.test(url.pathname) ? "/index.html" : url.pathname;
  const target = path.resolve(root, `.${pathname}`);
  if (!target.startsWith(`${path.resolve(root)}${path.sep}`) || !fs.statSync(target, { throwIfNoEntry: false })?.isFile()) { res.writeHead(404); res.end(); return; }
  const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }[path.extname(target)] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }); fs.createReadStream(target).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  const executablePath = process.env.FANHAO_CHROME_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].find((candidate) => fs.existsSync(candidate));
  assert(executablePath, "a Chromium browser is required");
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const errors = []; page.on("pageerror", (error) => errors.push(error.message));
  const address = `http://127.0.0.1:${server.address().port}`;
  const traitButton = (name) => page.locator(".browse-traits").getByRole("button", { name: new RegExp(`^${name}`) });
  const cardId = () => page.locator(".work-card").first().getAttribute("data-work-id");
  const filteredRequest = (pathname, filter) => requests.some((url) => url.pathname === pathname && (url.searchParams.get("filter") || "").split(",").includes(filter) && Number(url.searchParams.get("offset")) === 0);
  const advancedSearch = page.getByRole("button", { name: "高级搜索", exact: true });

  await page.goto(`${address}/fanhao?personId=trait-person`);
  await advancedSearch.click();
  const quick = key => page.locator(`.browse-filter-extras [data-work-filter="${key}"]`);
  const advancedFilter = key => page.locator(`.browse-traits [data-work-filter="${key}"]`);
  await quick("quality4k").click();
  await page.locator('.work-card[data-work-id="trait-90"]').waitFor();
  await quick("ltx").click();
  await page.locator('.browse-traits [data-work-filter="ltx"].active').waitFor();
  assert.equal(await cardId(), "trait-95");
  await advancedFilter("ltx").click();
  await page.locator('.browse-filter-extras [data-work-filter="ltx"].excluded').waitFor();
  assert.equal(await cardId(), "trait-90");
  assert.equal(await page.locator(".work-card").count(), 1);
  assert.equal(await advancedFilter("ltx").textContent(), "排除 LTX");
  assert.equal(requests.findLast(url => url.pathname === "/api/people/trait-person").searchParams.get("filter"), "quality4k,not:ltx");
  await quick("ltx").click();
  await page.locator('.browse-traits [data-work-filter="ltx"][aria-pressed="false"]').waitFor();
  assert.equal(await page.locator(".work-card").count(), 2);
  assert.equal(await quick("quality4k").getAttribute("aria-pressed"), "true");
  await page.locator(".browse-filter-reset").click();
  await page.locator('.work-card[data-work-id="trait-0"]').waitFor();
  await traitButton("美少女电影").click();
  await page.locator('.work-card[data-work-id="trait-70"]').waitFor();
  assert.equal(await cardId(), "trait-70");
  assert(filteredRequest("/api/people/trait-person", `tag:${encodeURIComponent("美少女电影")}`));
  await traitButton("无码").click();
  await page.locator('.work-card[data-work-id="trait-80"]').waitFor();
  assert.equal(await cardId(), "trait-80");
  const combined = requests.findLast((url) => url.pathname === "/api/people/trait-person");
  assert.deepEqual(combined.searchParams.get("filter").split(","), [`tag:${encodeURIComponent("美少女电影")}`, "uncensored"]);
  const popup = []; page.on("popup", (child) => { popup.push(child); });
  const specialFilter = `tag:${encodeURIComponent(specialTag)}`;
  await page.locator(`.browse-traits button[data-work-filter="${specialFilter}"]`).click();
  // The tag already exists in the old facets. Wait for the replacement controls
  // to acknowledge selection, rather than observing the outgoing list's text.
  await page.waitForFunction((filter) => [...document.querySelectorAll(".browse-traits button")]
    .some((button) => button.dataset.workFilter === filter && button.getAttribute("aria-pressed") === "true"), specialFilter);
  assert(filteredRequest("/api/people/trait-person", `tag:${encodeURIComponent(specialTag)}`), "commas and punctuation remain one tag condition");
  assert.equal(popup.length, 0, "tag buttons do not open playback");
  assert.equal(await page.locator(".browse-traits img").count(), 0, "tag text must not create markup");
  for (const [route, pathname] of [["/fanhao?q=测试", "/api/search"], ["/fanhao/codes?prefix=ZZZ", "/api/code-prefixes/ZZZ"]]) {
    await page.goto(`${address}${route}`);
    if (pathname.startsWith("/api/code-prefixes/")) {
      const advanced = page.locator('.browse-advanced-toggle[aria-expanded="false"]');
      await advanced.click();
    }
    await traitButton("美少女电影").waitFor();
    await traitButton("美少女电影").click(); await page.locator('.work-card[data-work-id="trait-70"]').waitFor();
    assert(filteredRequest(pathname, `tag:${encodeURIComponent("美少女电影")}`), `${pathname} must refetch with its tag filter`);
    const tag = `tag:${encodeURIComponent("美少女电影")}`;
    await advancedFilter(tag).click();
    await page.locator('.work-card[data-work-id="trait-0"]').waitFor();
    assert(filteredRequest(pathname, "not:" + tag), pathname);
    assert.equal(await advancedFilter(tag).textContent(), "排除 美少女电影");
    if (pathname === "/api/search") {
      await page.waitForURL(url => url.searchParams.get("filter") === "not:" + tag);
      await page.reload();
      await page.locator('.work-card[data-work-id="trait-0"]').waitFor();
      assert.equal(await advancedFilter(tag).textContent(), "排除 美少女电影");
    }
    await advancedFilter(tag).click();
    await page.locator(".browse-filter-reset").waitFor({ state: "detached" });
  }
  await page.goto(`${address}/fanhao/studios`); await page.locator(".studio-card").first().waitFor();
  await page.locator('.studio-card[data-studio-id="alpha"] img').waitFor();
  await page.waitForFunction(() => !document.querySelector('.studio-card[data-studio-id="broken"] img'));
  assert.equal(await page.locator('.studio-card[data-studio-id="unsafe"] img').count(), 0);
  for (const [filter, expected] of [
    ["info", ["file-only", "remote-magnet", "summary-only"]],
    ["not:info", ["no-metadata"]],
    ["missingCover", ["file-only", "no-metadata"]],
    ["not:missingCover", ["summary-only"]]
  ]) {
    const scope = filter.startsWith("not:") ? "classification=all&" : "";
    await page.goto(`${address}/fanhao?${scope}q=metadata-fixture&filter=${filter}&missing=1`);
    const cards = page.locator("#workGrid .work-card");
    await cards.first().waitFor();
    assert.deepEqual(await cards.evaluateAll(items => items.map(item => item.dataset.workId).sort()), expected,
      `client ${filter} must distinguish catalogue summaries, local files and missing downloads`);
  }

  await page.goto(`${address}/fanhao?q=remote-fixture`);
  const remoteMagnet = page.locator('.work-card.missing-local[data-work-id="remote-magnet"]');
  const remoteNoMagnet = page.locator('.work-card.missing-local[data-work-id="remote-no-magnet"]');
  await remoteMagnet.waitFor();
  await remoteNoMagnet.waitFor();
  const [sourcePopup] = await Promise.all([page.waitForEvent("popup"), remoteMagnet.locator(".work-card-main").click()]);
  await sourcePopup.waitForURL(`${address}/fixture-javdb/source`);
  await sourcePopup.close();

  legacyCollections = true;
  await page.goto(`${address}/fanhao/favorites`); await page.locator(".work-card").first().waitFor();
  assert.equal(await page.locator(".browse-traits").getByRole("button", { name: /美少女电影/ }).count(), 0, "another view must not retain prior facets");
  works.at(-1).traits.jasna = [{ version: "0.13.1", model: "alpha2", steps: 4, cq: 28 }];
  await page.goto(`${address}/fanhao?classification=all`);
  await advancedSearch.click();
  await page.locator('[data-work-filter="jasna:steps:4"]').click();
  await page.waitForURL(url => url.searchParams.get("filter") === "jasna:steps:4");
  await page.locator('[data-work-filter="jasna:cq:28"]').click();
  await page.waitForURL(url => url.searchParams.get("filter") === "jasna:steps:4,jasna:cq:28");
  await page.reload();
  await page.locator(".work-card[data-work-id='trait-95']").waitFor();
  assert.equal(await page.locator(".work-card").count(), 1);
  assert.deepEqual(errors, []);
  console.log("Browse traits passed: combined filters, encoded tags, missing files and remote links.");
} finally { await browser?.close(); await new Promise((resolve) => server.close(resolve)); }
