import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { normalizeWorkCode, workCodeKey } from "../../../../../lib/code-parser.js";
import { normalizeRequestedCodePrefix, workCodePrefix } from "../works/work-code-prefix.js";

const site = "https://javdb.com";
const defaultProfileDir = fileURLToPath(new URL("../../../../../data/selenium-profile-runs/javdb-prefix", import.meta.url));
const MAX_ACTOR_DETAIL_PAGES = 30;

function sourceError(message, cause) {
  return Object.assign(new Error(message, { cause }), { publicMessage: message });
}

function publicHttpsUrl(value, base = site) {
  const url = value && URL.parse(value, base);
  return url?.protocol === "https:" && !url.username && !url.password && !url.port ? url : null;
}

function isJavdbHost(hostname) {
  return hostname === "javdb.com" || hostname === "www.javdb.com";
}

function prefixPage(value, prefix) {
  const url = publicHttpsUrl(value);
  if (!url || !isJavdbHost(url.hostname) || url.pathname.replace(/\/$/, "") !== `/video_codes/${prefix}`) return null;
  const page = url.searchParams.get("page") ?? "1";
  if (!/^\d+$/.test(page) || Number(page) < 1 || !Number.isSafeInteger(Number(page))) return null;
  return Number(page);
}

function workDetailUrl(value) {
  const url = publicHttpsUrl(value);
  if (!url || !isJavdbHost(url.hostname) || !/^\/v\/[a-z0-9]+\/?$/i.test(url.pathname)) return null;
  return new URL(url.pathname.replace(/\/$/, ""), site);
}

function buildPageUrl(prefix, page) {
  const url = new URL(`/video_codes/${prefix}`, site);
  if (page !== 1) url.searchParams.set("page", String(page));
  return url;
}

function launchPath() {
  return [process.env.FANHAO_CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium", "/usr/bin/google-chrome"
  ].find((candidate) => candidate && existsSync(candidate));
}

function readListingDom() {
  const itemSelector = ".movie-list .item, .movie-list .movie-panel";
  const pagination = document.querySelector(".pagination");
  const isAvailable = (link) => !link.hasAttribute("disabled") && !link.classList.contains("disabled")
    && link.getAttribute("aria-disabled") !== "true";
  const pageLinks = [...(pagination?.querySelectorAll("a[href]") ?? [])].filter(isAvailable);
  const next = pageLinks.find((link) => link.matches("a.pagination-next, a[rel~='next']"));
  const last = pageLinks.find((link) => link.matches("a.pagination-last, a[rel~='last']"));
  const numericLinks = pageLinks.filter((link) => /^\d+$/.test(link.textContent.trim()));
  const rows = [...document.querySelectorAll(itemSelector)].map((item) => {
    const titleNode = item.querySelector(".video-title, .title")?.cloneNode(true);
    const code = item.querySelector(".video-title strong, strong")?.textContent ?? "";
    titleNode?.querySelector("strong")?.remove();
    const image = item.querySelector(".cover img, img.video-cover, img");
    const href = item.querySelector("a.box[href*='/v/'], a[href*='/v/']")?.getAttribute("href") ?? "";
    const actors = [...item.querySelectorAll("a[href^='/actors/']")].map((link) => link.textContent.trim()).filter(Boolean);
    const date = item.querySelector("time")?.getAttribute("datetime") || item.querySelector(".meta")?.textContent || "";
    return {
      code,
      title: titleNode?.textContent ?? "",
      covers: [image?.getAttribute("data-src"), image?.getAttribute("data-original"), image?.getAttribute("src")],
      href,
      date,
      actors
    };
  });
  return {
    rows,
    currentPage: pagination?.querySelector(".is-current")?.textContent?.trim(),
    nextHref: next?.href,
    lastHref: last?.href,
    numericHrefs: numericLinks.map((link) => link.href)
  };
}

export function readJavdbDetailActors() {
  const code = document.querySelector("h2.title strong")?.textContent ?? "";
  const label = [...document.querySelectorAll("strong")].find((node) =>
    /^(?:演員|演员|actors?)\s*[:：]?$/i.test(node.textContent.trim()));
  const container = label?.nextElementSibling?.matches("span") ? label.nextElementSibling : label?.parentElement;
  const actors = [...(container?.querySelectorAll("a[href]") ?? [])].flatMap((anchor) => {
    try {
      const url = new URL(anchor.getAttribute("href"), "https://javdb.com");
      if (url.protocol !== "https:" || url.username || url.password || url.port ||
          !["javdb.com", "www.javdb.com"].includes(url.hostname) || !/^\/actors\/[a-z0-9_-]+\/?$/i.test(url.pathname)) return [];
      return [anchor.textContent];
    } catch { return []; }
  });
  return { code, actors };
}

async function openBrowser({ profileDir, showBrowser, signal }) {
  const executablePath = launchPath();
  if (!executablePath) throw sourceError("未找到 Chrome 或 Edge，无法打开 JavDB。");
  const { chromium } = await import("playwright-core").catch((error) => {
    throw sourceError("浏览器组件未就绪，请安装 FanHao 依赖后重试。", error);
  });
  await mkdir(profileDir, { recursive: true });
  signal?.throwIfAborted();
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath, headless: !showBrowser, acceptDownloads: false, serviceWorkers: "block", timeout: signal ? 4_000 : 30_000
  }).catch((error) => {
    throw sourceError("无法启动 JavDB 抓取浏览器，请等已打开的抓取窗口退出后重试。", error);
  });
  let closing;
  const abort = () => { void close().catch(() => {}); };
  function close() {
    signal?.removeEventListener("abort", abort);
    closing ??= context.close();
    return closing;
  }
  signal?.addEventListener("abort", abort, { once: true });
  let page;
  let blockedRedirect = false;
  try {
    signal?.throwIfAborted();
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (request.resourceType() === "media" || (!showBrowser && request.resourceType() === "image")) return route.abort();
      if (request.isNavigationRequest()) {
        let subframe = false;
        try { subframe = Boolean(request.frame().parentFrame()); } catch { /* A new window may not have attached yet. */ }
        if (!subframe) {
          const target = publicHttpsUrl(request.url());
          if (!target || !isJavdbHost(target.hostname)) return route.abort();
        }
      }
      return route.continue();
    });
    page = context.pages()[0] ?? await context.newPage();
    // Playwright routes initial requests, so also check Location before Chromium follows a document redirect.
    const session = await context.newCDPSession(page);
    const { frameTree } = await session.send("Page.getFrameTree");
    session.on("Fetch.requestPaused", (event) => {
      const { frameId, requestId, request, responseStatusCode, responseHeaders } = event;
      const location = frameId === frameTree.frame.id && responseStatusCode >= 300 && responseStatusCode < 400
        ? responseHeaders?.find(({ name }) => name.toLowerCase() === "location")?.value : null;
      const target = publicHttpsUrl(location, request.url);
      if (location && (!target || !isJavdbHost(target.hostname))) {
        blockedRedirect = true;
        void session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => {});
      } else {
        void session.send("Fetch.continueRequest", { requestId }).catch(() => {});
      }
    });
    await session.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Response" }] });
  } catch (error) {
    await close();
    throw error;
  }

  async function navigate(url, detail = false) {
    const kind = detail ? "作品资料页" : "系列页";
    await delay(350, undefined, { signal });
    blockedRedirect = false;
    const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 35_000 }).catch((error) => {
      signal?.throwIfAborted();
      if (blockedRedirect) throw sourceError("JavDB 页面跳转到了其它地址。", error);
      throw sourceError(`无法打开 JavDB ${kind}，请检查网络后重试。`, error);
    });
    for (let request = response?.request(); request; request = request.redirectedFrom()) {
      const destination = publicHttpsUrl(request.url());
      if (!destination || !isJavdbHost(destination.hostname)) throw sourceError("JavDB 页面跳转到了其它地址。");
    }
    const status = response?.status();
    if (status === 429) throw sourceError("JavDB 暂时限制了访问频率，请稍后重试。");
    if (status === 404) {
      if (detail) return false;
      throw sourceError("JavDB 没有这个番号的系列页。");
    }
    if ((detail || !showBrowser) && [401, 403].includes(status)) {
      throw sourceError(detail ? "JavDB 要求验证，请在浏览器中手动完成验证后重试。"
        : "JavDB 要求验证，请显示抓取浏览器后重试。");
    }
    if (detail && status >= 400) throw sourceError("JavDB 暂时无法读取作品资料页，请稍后重试。");
    return true;
  }

  return {
    close,
    async load(url, prefix) {
      await navigate(url);
      try {
        await page.locator(".movie-list .item, .movie-list .movie-panel").first()
          .waitFor({ state: "attached", timeout: showBrowser ? 90_000 : 18_000 });
      } catch (error) {
        signal?.throwIfAborted();
        throw sourceError("JavDB 系列页未显示作品。若页面要求验证，请显示抓取浏览器并手动完成验证后重试。", error);
      }
      if (prefixPage(page.url(), prefix) !== prefixPage(url.href, prefix)) {
        throw sourceError("JavDB 返回了其它系列或页码。");
      }
      return page.evaluate(readListingDom);
    },
    async loadDetail(url) {
      if (!await navigate(url, true)) return null;
      if (workDetailUrl(page.url())?.pathname !== url.pathname) throw sourceError("JavDB 返回了其它作品资料页。");
      try {
        await page.locator("h2.title strong").first().waitFor({ state: "attached", timeout: 18_000 });
      } catch (error) {
        signal?.throwIfAborted();
        throw sourceError("JavDB 作品资料页未就绪，请在浏览器中检查后重试。", error);
      }
      if (workDetailUrl(page.url())?.pathname !== url.pathname) throw sourceError("JavDB 返回了其它作品资料页。");
      return page.evaluate(readJavdbDetailActors);
    }
  };
}

function normalizeText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function normalizeDate(value) {
  const match = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(normalizeText(value));
  return match ? `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}` : "";
}

function coverFor(covers) {
  for (const value of Array.isArray(covers) ? covers : []) {
    const url = publicHttpsUrl(value);
    if (!url) continue;
    if (url.hostname === "jdbstatic.com" || url.hostname.endsWith(".jdbstatic.com") || isJavdbHost(url.hostname)) return url.href;
    if (url.hostname === "pics.dmm.co.jp" && /^\/(?:digital|mono)\/video\/[\w-]+\/[\w-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname)) return url.href;
  }
  return "";
}

function collectRows(rows, prefix, items) {
  let malformed = 0;
  for (const row of rows) {
    const code = normalizeWorkCode(row.code);
    const detail = publicHttpsUrl(row.href);
    if (!code || !detail || !isJavdbHost(detail.hostname) || !/^\/v\/[a-z0-9]+\/?$/i.test(detail.pathname)) {
      malformed++;
      continue;
    }
    if (workCodePrefix(code) !== prefix) continue;
    const key = workCodeKey(code);
    const item = items.get(key) ?? { code, title: "", coverUrl: "", detailUrl: `${site}${detail.pathname}`, date: "" };
    item.title ||= normalizeText(row.title);
    item.coverUrl ||= coverFor(row.covers);
    item.date ||= normalizeDate(row.date);
    if (!item.actors && Array.isArray(row.actors)) {
      const names = [...new Set(row.actors.map(normalizeText).filter(Boolean))];
      if (names.length) item.actors = names;
    }
    items.set(key, item);
  }
  return malformed;
}

function nextPage(listing, prefix, page) {
  const next = listing.nextHref ? prefixPage(listing.nextHref, prefix) : null;
  const numbered = (listing.numericHrefs ?? []).map((href) => prefixPage(href, prefix));
  if (listing.nextHref && next !== page + 1) throw sourceError("JavDB 的下一页链接无效。");
  if (next || numbered.includes(page + 1)) return page + 1;
  if (numbered.some((number) => number > page)) throw sourceError("JavDB 的分页出现间隔。");
  return null;
}

export async function fetchJavdbWorkActors(records, {
  profileDir = defaultProfileDir, showBrowser = false, signal, onProgress, loadDetail
} = {}) {
  signal?.throwIfAborted();
  const candidates = new Map();
  for (const record of records) {
    const code = normalizeWorkCode(record?.code);
    const key = workCodeKey(code);
    const url = workDetailUrl(record?.detailUrl);
    if (!key || !url) continue;
    if (!candidates.has(key)) candidates.set(key, { code, url });
    else if (candidates.get(key)?.url.href !== url.href) candidates.set(key, null);
  }
  const pending = [...candidates].filter(([, candidate]) => candidate);
  const batch = pending.slice(0, MAX_ACTOR_DETAIL_PAGES);
  const total = batch.length;
  const actors = new Map();
  const warnings = [];
  let checked = 0;
  if (!total) return { actors, checked, total, remaining: 0, warnings };

  const browser = loadDetail ? null : await openBrowser({ profileDir, showBrowser, signal });
  const load = loadDetail ?? browser.loadDetail;
  try {
    onProgress?.({ phase: "actors", current: checked, total });
    for (const [key, { code, url }] of batch) {
      signal?.throwIfAborted();
      let details;
      try { details = await load(url, code); }
      catch (error) {
        signal?.throwIfAborted();
        warnings.push(error.publicMessage || "无法继续读取 JavDB 作品人物资料。");
        break;
      }
      signal?.throwIfAborted();
      if (workCodeKey(details?.code) === key && Array.isArray(details.actors)) {
        const names = [...new Set(details.actors.map(normalizeText).filter((name) => name && !name.includes("�")
          && !/^(?:未知|不詳|不详|無名|无名|unknown)$/i.test(name)))];
        if (names.length) actors.set(key, names);
      }
      checked++;
      onProgress?.({ phase: "actors", current: checked, total });
    }
  } finally {
    await browser?.close();
  }
  signal?.throwIfAborted();
  return { actors, checked, total, remaining: pending.length - checked, warnings };
}

export async function fetchJavdbPrefix(rawPrefix, {
  profileDir = defaultProfileDir, showBrowser = false, signal, onProgress, loadPage, loadDetail, actorDetailKeys
} = {}) {
  const prefix = normalizeRequestedCodePrefix(rawPrefix);
  if (!prefix) throw sourceError("番号系列无效。");
  signal?.throwIfAborted();
  const sourceUrl = buildPageUrl(prefix, 1).href;
  const browser = loadPage ? null : await openBrowser({ profileDir, showBrowser, signal });
  const load = loadPage ?? browser.load;
  const items = new Map();
  const signatures = new Set();
  const warnings = [];
  let pagesFetched = 0;
  let reportedPages = null;
  let malformed = 0;
  let complete = false;
  let actorDetails;
  try {
    for (let page = 1; page; ) {
      try {
        signal?.throwIfAborted();
        const listing = await load(buildPageUrl(prefix, page), prefix);
        signal?.throwIfAborted();
        if (!Array.isArray(listing?.rows) || !listing.rows.length) throw sourceError("页面未找到可识别的作品列表。");
        if (listing.currentPage && Number(listing.currentPage) !== page) throw sourceError("JavDB 返回了重复或错误的页码。");
        const signature = JSON.stringify(listing.rows.map(({ code, href }) => [code, href]));
        if (signatures.has(signature)) throw sourceError("JavDB 重复返回了已读取的结果页。");
        signatures.add(signature);
        malformed += collectRows(listing.rows, prefix, items);
        pagesFetched++;
        const last = listing.lastHref ? prefixPage(listing.lastHref, prefix) : null;
        if (last && last >= page) reportedPages = Math.max(reportedPages ?? 0, last);
        onProgress?.({ phase: "search", current: pagesFetched, total: reportedPages });
        signal?.throwIfAborted();
        page = nextPage(listing, prefix, page);
        if (!page) {
          if (reportedPages && pagesFetched < reportedPages) throw sourceError("JavDB 分页提前结束。");
          reportedPages = pagesFetched;
          complete = malformed === 0 && items.size > 0;
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (!pagesFetched) throw error;
        warnings.push(`第 ${page || pagesFetched} 页附近停止读取。${error.publicMessage || "可再次刷新补齐。"}`);
        break;
      }
    }
    const loadActors = loadDetail ?? browser?.loadDetail;
    if (complete && actorDetailKeys?.size && loadActors) {
      const candidates = [...items].filter(([key, item]) => actorDetailKeys.has(key) && !item.actors?.length);
      const { actors, ...coverage } = await fetchJavdbWorkActors(candidates.map(([, item]) => item), {
        signal, onProgress, loadDetail: loadActors
      });
      for (const [key, names] of actors) items.get(key).actors = names;
      actorDetails = { ...coverage, filled: actors.size };
    }
  } finally {
    await browser?.close();
  }
  signal?.throwIfAborted();
  if (malformed) warnings.push(`${malformed} 条作品的番号或资料页地址没有识别。`);
  if (!items.size) warnings.push("本次页面没有与该番号系列精确匹配的作品资料。");
  return { sourceUrl, items: [...items.values()], pagesFetched, reportedPages, complete, warnings,
    ...(actorDetails ? { actorDetails } : {}) };
}
