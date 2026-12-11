import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { clmTitleMetadata } from "./clm-work-code.js";

const defaultProfileDir = fileURLToPath(new URL("../../../../../data/selenium-profile-runs/clm-catalog", import.meta.url));
const base32Alphabet = "abcdefghijklmnopqrstuvwxyz234567";
const diskSize = /文件大小\s*[:：]\s*((?:\d+(?:\.\d+)?\s*)(?:[kmgtp]i?b|bytes?))/i;
const listingDate = /创建时间\s*[:：]\s*(\d{4}-\d{2}-\d{2})/;

export function clmSearchUrl(query, { sort = "rele" } = {}) {
  const text = typeof query === "string" ? query.trim() : "";
  if (!text) throw new Error("请输入磁力猫搜索关键词。");
  if (!["rele", "time", "hits", "length"].includes(sort)) throw new Error("磁力猫搜索排序无效。");
  const url = new URL("https://clm50.top/search");
  url.search = new URLSearchParams({ word: Buffer.from(text, "utf8").toString("base64url"), sort, p: "1" });
  return url.href;
}

export function validateClmSearchUrl(value) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || !/^clm\d+\.top$/i.test(url.hostname) || url.port || url.username || url.password
    || url.pathname !== "/search" || !url.searchParams.get("word")) {
    throw new Error("请提供 HTTPS 磁力猫搜索地址（clm*.top/search，含 word 参数）。");
  }
  url.hash = "";
  url.searchParams.set("p", "1");
  return url;
}

function launchPath() {
  return [
    process.env.FANHAO_CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ].find((candidate) => candidate && existsSync(candidate));
}

function sourceError(message, cause) {
  return Object.assign(new Error(message, { cause }), { publicMessage: message });
}

async function openBrowser(profileDir, showBrowser, signal) {
  const executablePath = launchPath();
  if (!executablePath) throw sourceError("未找到 Chrome 或 Edge，可通过 FANHAO_CHROME_PATH 指定浏览器路径。");
  const { chromium } = await import("playwright-core").catch((error) => {
    throw sourceError("浏览器组件未就绪，请安装 FanHao 依赖后重试。", error);
  });
  mkdirSync(profileDir, { recursive: true });
  signal?.throwIfAborted();
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: !showBrowser,
    acceptDownloads: false,
    timeout: signal ? 4_000 : 30_000,
  }).catch((error) => {
    throw sourceError("无法启动抓取浏览器，请等正在使用的抓取窗口退出后重试。", error);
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
  try {
    signal?.throwIfAborted();
    page = context.pages()[0] ?? await context.newPage();
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close,
    async load(url, kind) {
      await sleep(300, undefined, { signal });
      const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch((error) => {
        signal?.throwIfAborted();
        throw sourceError("无法打开磁力猫页面，请检查网络后重试。", error);
      });
      if (response?.status() === 429) throw sourceError("站点限流（HTTP 429），请稍后重试。");
      const selector = kind === "search"
        ? '#search-box .Search_tip, #search-box:has-text("很抱歉，没有搜索到")'
        : "#search-box a.Information_magnet";
      try {
        await page.locator(selector).first().waitFor({ state: "attached", timeout: 45_000 });
      } catch (error) {
        signal?.throwIfAborted();
        throw sourceError("等候磁力猫结果超时。若页面要求人机验证，请勾选显示浏览器后重试。", error);
      }

      const current = new URL(page.url());
      if (current.origin !== url.origin || current.pathname !== url.pathname) {
        throw sourceError("磁力猫页面跳转到了其它地址。");
      }

      if (kind === "detail") return { magnet: await page.locator(selector).first().getAttribute("href") };
      if (current.searchParams.get("word") !== url.searchParams.get("word")
        || (current.searchParams.get("sort") ?? "rele") !== (url.searchParams.get("sort") ?? "rele")
        || (current.searchParams.get("p") ?? "1") !== url.searchParams.get("p")) {
        throw sourceError("磁力猫返回了其它搜索或页码。");
      }

      return page.evaluate(() => {
        const tip = document.querySelector("#search-box .Search_tip")?.textContent ?? "";
        const total = /相关结果\s*([0-9,，]+)\s*个/.exec(tip)?.[1];
        const emptyResults = document.querySelector("#search-box")?.textContent?.includes("很抱歉，没有搜索到");
        const pageCount = Math.max(0, ...[...document.querySelectorAll("#search-box .pagination a[href]")].map((link) => {
          const href = new URL(link.href, location.href);
          const search = new URL(location.href);
          if (href.origin !== search.origin || href.pathname !== search.pathname
            || href.searchParams.get("word") !== search.searchParams.get("word")
            || (href.searchParams.get("sort") ?? "rele") !== (search.searchParams.get("sort") ?? "rele")) return 0;
          return Number(href.searchParams.get("p")) || 0;
        }));
        const rows = [...document.querySelectorAll("#Search_list_wrapper > li")].map((row) => {
          const link = row.querySelector("a.SearchListTitle_result_title");
          return {
            title: link?.textContent ?? "",
            href: link?.getAttribute("href") ?? "",
            info: row.querySelector(".Search_list_info")?.textContent ?? "",
            heat: row.querySelector(".Search_result_type")?.textContent?.trim() ?? "",
          };
        });

        return { rows, reportedTotal: total ? Number(total.replace(/[,，]/g, "")) : emptyResults ? 0 : null, pageCount };
      });
    },
  };
}

function resultDetails(href, searchUrl) {
  if (!href) return null;
  try {
    const url = new URL(href, searchUrl);
    const id = /^\/information\/([a-z0-9-]+)\/?$/i.exec(url.pathname)?.[1];
    if (url.origin !== searchUrl.origin || !id || url.username || url.password) return null;
    return { detailUrl: `${url.origin}${url.pathname}`, id: id.toLowerCase() };
  } catch {
    return null;
  }
}

function approximateBytes(value) {
  const size = /^(\d+(?:\.\d+)?)\s*([kmgtp])?/i.exec(value);
  if (!size) return null;
  return Math.round(Number(size[1]) * 1024 ** (size[2] ? "kmgtp".indexOf(size[2].toLowerCase()) + 1 : 0));
}

function btih(value) {
  if (/^[a-f\d]{40}$/i.test(value)) return value.toLowerCase();
  if (!/^[a-z2-7]{32}$/i.test(value)) return "";
  let availableBits = 0;
  let buffer = 0;
  const bytes = [];
  for (const symbol of value.toLowerCase()) {
    buffer = (buffer << 5) | base32Alphabet.indexOf(symbol);
    availableBits += 5;
    if (availableBits >= 8) {
      availableBits -= 8;
      bytes.push((buffer >> availableBits) & 0xff);
    }
  }
  return Buffer.from(bytes).toString("hex");
}

function parseMagnet(value) {
  if (typeof value !== "string" || !/^magnet:\?/i.test(value) || /\s/.test(value)) return null;
  const params = new URLSearchParams(value.slice(8));
  const hashes = params.getAll("xt").map((xt) => /^urn:btih:(\w+)$/i.exec(xt)?.[1]);
  const hash = hashes.map((encoded) => encoded ? btih(encoded) : "").find(Boolean);
  return hash ? { value, hash, onlyBtih: params.size === 1 } : null;
}

function parseSearchRows(page, searchUrl, resources, counts) {
  for (const row of page.rows) {
    counts.rawRows++;
    const title = typeof row.title === "string" ? row.title.replace(/\s+/g, " ").trim() : "";
    const detail = resultDetails(row.href, searchUrl);
    if (!title || !detail) {
      counts.invalidRows++;
      continue;
    }
    const { code, is4k, releaseTag, frameRate } = clmTitleMetadata(title);
    if (!is4k) counts.non4kRows++;
    if (!code) {
      counts.unmatchedCodeRows++;
      continue;
    }
    if (resources.has(detail.id)) {
      counts.duplicateRows++;
      continue;
    }
    const sizeLabel = diskSize.exec(row.info)?.[1]?.trim() ?? "";
    const heat = String(row.heat ?? "").replace(/[,，]/g, "").trim();
    resources.set(detail.id, {
      ...detail,
      code,
      is4k,
      releaseTag,
      frameRate,
      title,
      sizeBytes: approximateBytes(sizeLabel),
      sizeLabel,
      createdAt: listingDate.exec(row.info)?.[1] ?? "",
      heat: /^\d+$/.test(heat) ? Number(heat) : null,
      magnet: "",
      infoHash: "",
    });
  }
}

async function collectMagnets(resources, load, { maxDetails, onProgress, signal }, warnings) {
  let detailsFetched = 0;
  let detailsFailed = 0;
  const results = new Map();
  let stopDetails = false;
  const sampleSize = Math.min(resources.length, 3);
  let canReuseHash = sampleSize > 0 && maxDetails >= sampleSize;
  let plannedDetails = canReuseHash ? sampleSize : Math.min(maxDetails, resources.length);

  async function inspect(resource) {
    signal?.throwIfAborted();
    if (results.has(resource.id)) return results.get(resource.id);
    if (stopDetails || detailsFetched >= maxDetails) return null;
    detailsFetched++;
    onProgress?.({ phase: "detail", current: detailsFetched, total: plannedDetails });
    let magnet = null;
    try {
      const page = await load(new URL(resource.detailUrl), "detail");
      magnet = parseMagnet(page.magnet);
    } catch (error) {
      signal?.throwIfAborted();
      stopDetails = true;
      warnings.push(`获取磁力详情中断。${error.publicMessage ?? "请稍后重试。"}`);
    }
    if (magnet) {
      resource.magnet = magnet.value;
      resource.infoHash = magnet.hash;
    } else {
      detailsFailed++;
    }
    results.set(resource.id, magnet);
    return magnet;
  }

  if (canReuseHash) {
    // CLM's /information IDs are the site's BitTorrent hashes in base32. Check
    // the current site's actual links before treating the ID that way.
    const samples = new Set([resources[0], resources[Math.floor(resources.length / 2)], resources.at(-1)]);
    for (const sample of samples) {
      const actual = await inspect(sample);
      if (!actual?.onlyBtih || actual.hash !== btih(sample.id)) {
        canReuseHash = false;
        plannedDetails = Math.min(maxDetails, resources.length);
        break;
      }
    }
  }

  for (const resource of resources) {
    signal?.throwIfAborted();
    if (resource.magnet) continue;
    const hash = canReuseHash ? btih(resource.id) : "";
    if (hash) {
      resource.magnet = `magnet:?xt=urn:btih:${hash}`;
      resource.infoHash = hash;
    } else {
      await inspect(resource);
    }
  }

  const missingMagnets = resources.filter(({ magnet }) => !magnet).length;
  if (missingMagnets) warnings.push(`${missingMagnets} 条资源没有取得磁力链接（详情读取失败 ${detailsFailed} 条）。`);
  return { detailsFetched, missingMagnets, magnetsComplete: missingMagnets === 0 };
}

export async function fetchClmSearch(searchUrl, {
  maxPages = Infinity,
  maxDetails = Infinity,
  showBrowser = false,
  profileDir = defaultProfileDir,
  loadPage,
  onProgress,
  signal,
} = {}) {
  const url = validateClmSearchUrl(searchUrl);
  signal?.throwIfAborted();
  if (!(maxPages === Infinity || (Number.isSafeInteger(maxPages) && maxPages > 0))) {
    throw new Error("maxPages 需要正整数。");
  }
  if (!(maxDetails === Infinity || (Number.isSafeInteger(maxDetails) && maxDetails >= 0))) {
    throw new Error("maxDetails 需要非负整数。");
  }

  const browser = loadPage ? null : await openBrowser(path.resolve(profileDir), showBrowser, signal);
  const load = loadPage ?? browser.load;

  try {
    const counts = { rawRows: 0, non4kRows: 0, unmatchedCodeRows: 0, invalidRows: 0, duplicateRows: 0 };
    const warnings = [];
    const byId = new Map();
    const resultSets = new Set();
    let reportedTotal = null;
    let reportedPages = 1;
    let pagesFetched = 0;

    for (let pageNumber = 1; pageNumber <= Math.min(reportedPages, maxPages); pageNumber++) {
      signal?.throwIfAborted();
      url.searchParams.set("p", String(pageNumber));
      try {
        const page = await load(new URL(url), "search");
        signal?.throwIfAborted();
        if (pageNumber === 1) reportedTotal = page.reportedTotal;
        if (pageNumber > 1 && reportedTotal !== page.reportedTotal) {
          throw sourceError("站点在翻页期间改变了搜索结果总数。");
        }
        if (!Number.isSafeInteger(reportedTotal) || reportedTotal < 0 || (reportedTotal > 0 && !page.rows.length)) {
          throw sourceError("未读到有效的搜索结果列表或站点统计。");
        }
        const signature = JSON.stringify(page.rows.map(({ href }) => href));
        if (resultSets.has(signature)) throw sourceError("站点重复返回了已读取的结果页。");
        resultSets.add(signature);
        reportedPages = Math.max(reportedPages, page.pageCount);
        parseSearchRows(page, url, byId, counts);
        pagesFetched++;
        onProgress?.({ phase: "search", current: pagesFetched, total: Math.min(reportedPages, maxPages) });
      } catch (error) {
        signal?.throwIfAborted();
        if (pageNumber === 1) throw error;
        warnings.push(`第 ${pageNumber} 页读取中断。${error.publicMessage ?? "请稍后重试。"}`);
        break;
      }
    }

    const pagesComplete = pagesFetched === reportedPages && counts.rawRows === reportedTotal && counts.invalidRows === 0;
    if (!pagesComplete) warnings.push(`读取 ${pagesFetched}/${reportedPages} 页、${counts.rawRows}/${reportedTotal} 条站点结果。`);
    if (counts.invalidRows) warnings.push(`${counts.invalidRows} 条站点结果的标题或详情地址格式异常。`);
    if (counts.unmatchedCodeRows) warnings.push(`已跳过 ${counts.unmatchedCodeRows} 条无法识别可靠番号的结果。`);
    const resources = [...byId.values()];
    const magnetStats = await collectMagnets(resources, load, { maxDetails, onProgress, signal }, warnings);

    return {
      reportedTotal,
      reportedPages,
      pagesFetched,
      ...counts,
      ...magnetStats,
      resources,
      candidates: resources.filter(({ is4k, code }) => is4k && code),
      pagesComplete,
      warnings,
      complete: pagesComplete && magnetStats.magnetsComplete,
    };
  } finally {
    await browser?.close();
  }
}
