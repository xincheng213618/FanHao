#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { normalizeWorkCode, workCodeKey } from "../lib/code-parser.js";
import { clmSearchUrl, fetchClmSearch } from "./clm-catalog-source.mjs";
import { openClmCatalogStore } from "./clm-catalog-store.mjs";
import { readClmLibraryInventory } from "./clm-library-inventory.mjs";
import { renderClmReport } from "./clm-catalog-report.mjs";

const source = "https://clm50.top/search?word=UjkwcyAgU05PUw&sort=time&p=34";
const outputDir = fileURLToPath(new URL("../data/clm-catalog/", import.meta.url));
const librarySourceUrl = "http://127.0.0.1:29998/fanhao/ltx";
const searchFields = ["reportedTotal", "reportedPages", "pagesFetched", "detailsFetched", "rawRows", "non4kRows",
  "unmatchedCodeRows", "invalidRows", "duplicateRows", "missingMagnets", "pagesComplete", "magnetsComplete", "complete", "warnings"];

function groupWorks(candidates) {
  const items = new Map();
  for (const candidate of candidates) {
    const code = normalizeWorkCode(candidate.code);
    const key = workCodeKey(code);
    if (!key) continue;
    if (!items.has(key)) items.set(key, { code, title: candidate.title, links: [], candidates: [] });
    const item = items.get(key);
    item.candidates.push({ ...candidate, sizeText: candidate.sizeLabel || candidate.sizeText });
    if (candidate.magnet && !item.links.includes(candidate.magnet)) item.links.push(candidate.magnet);
  }
  return [...items.values()];
}

function makeSnapshot(result) {
  return {
    schema_version: 1,
    source: result.sourceUrl,
    fetched_at: result.fetchedAt,
    search: Object.fromEntries(searchFields.map((field) => [field, result[field]])),
    items: groupWorks(result.candidates)
  };
}

async function writeFileAtomic(file, content) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function runClmCatalog(options, dependencies = {}) {
  const fetchSearch = dependencies.fetchSearch ?? fetchClmSearch;
  const readInventory = dependencies.readInventory ?? readClmLibraryInventory;
  const renderReport = dependencies.renderReport ?? renderClmReport;
  const directory = path.resolve(options.outputDir ?? outputDir);
  const databaseFile = path.join(directory, "clm-catalog.sqlite");
  const url = options.source || source;
  const fetched = options.refresh ? await fetchSearch(url, options) : null;
  if (fetched) await mkdir(directory, { recursive: true });
  else await stat(databaseFile).catch((error) => {
    if (error.code === "ENOENT") throw new Error("尚无 CLM 种子库。请加 --refresh 手动抓取。");
    throw error;
  });

  const store = openClmCatalogStore(databaseFile);
  let archived;
  try {
    if (options.find) return { found: store.findByCode(options.find), databaseFile };
    if (fetched) archived = store.recordSearch(url, fetched);
    else archived = options.source ? store.readSearch(url) : store.readAll();
  } finally {
    store.close();
  }
  if (!archived.fetchedAt) throw new Error("这个搜索尚无种子记录。请对该关键词运行 --refresh。");
  const snapshot = makeSnapshot(archived);
  const preview = options.refresh && snapshot.search.complete !== true;
  const items = options.allQualities ? groupWorks(archived.resources) : snapshot.items;
  const inventory = await readInventory(items.map(({ code }) => code), {
    onProgress({ checked, total }) { options.onProgress?.({ phase: "library", current: checked, total }); }
  }).catch((error) => ({ byCode: new Map(), warnings: [`馆藏对照暂不可用。${error.message}`] }));
  const works = items.map(({ code, title, candidates }) => {
    const entry = inventory.byCode.get(workCodeKey(code));
    return {
      code, title, candidates,
      status: entry?.status ?? "unknown",
      files: entry?.copies ?? []
    };
  });
  if (options.allQualities) {
    for (const seed of archived.resources) {
      if (workCodeKey(seed.code)) continue;
      works.push({ code: "", unresolved: true, title: seed.title, candidates: [seed], status: "unknown", files: [] });
    }
  }
  const report = {
    ...snapshot.search,
    sourceUrl: options.refresh || options.source ? snapshot.source : undefined,
    librarySourceUrl,
    qualityScope: options.allQualities ? "all" : "4k",
    fetchedAt: snapshot.fetched_at,
    generatedAt: new Date().toISOString(),
    sourceMode: preview ? "本次抓取未覆盖全部结果" : options.refresh ? "手动抓取" : "种子库",
    totalStored: archived.totalStored,
    totalStoredWorks: archived.totalStoredWorks,
    latestResourceCount: archived.latestResourceCount,
    archiveResourceCount: archived.archiveResourceCount,
    completeFetchedAt: archived.completeFetchedAt,
    libraryChecked: inventory.libraryChecked,
    downloadsChecked: inventory.downloadsChecked,
    warnings: [...(snapshot.search.warnings ?? []), ...(inventory.warnings ?? [])],
    works
  };
  const writtenSnapshot = path.join(directory, preview ? "clm-catalog-preview.json" : "clm-catalog.json");
  const reportName = options.allQualities ? "clm-all-seeds" : "clm-catalog";
  const reportFile = path.join(directory, `${reportName}${preview ? "-preview" : ""}.html`);
  const html = renderReport(report);
  await mkdir(directory, { recursive: true });
  if (options.refresh) await writeFileAtomic(writtenSnapshot, `${JSON.stringify(snapshot, null, 2)}\n`);
  await writeFileAtomic(reportFile, html);
  return { snapshotFile: options.refresh ? writtenSnapshot : null, reportFile, databaseFile, preview, report };
}

function limit(value, label, minimum) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum) {
    throw new Error(`${label} 需要大于等于 ${minimum} 的整数。`);
  }
  return number;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    refresh: { type: "boolean" }, "show-browser": { type: "boolean" }, "max-pages": { type: "string" },
    "max-details": { type: "string" }, "output-dir": { type: "string" }, query: { type: "string" },
    find: { type: "string" }, "all-qualities": { type: "boolean" }, help: { type: "boolean", short: "h" }
  } });
  if (values.help) {
    console.log(`用法
  node tools/clm-catalog.mjs --refresh [CLM 搜索地址]
  node tools/clm-catalog.mjs --refresh --query RUNBKK
  node tools/clm-catalog.mjs
  node tools/clm-catalog.mjs --all-qualities
  node tools/clm-catalog.mjs --find SNOS-003

--refresh       手动用浏览器遍历全部搜索页，累积入库并生成馆藏对照
--query         搜索关键词，例如 R90s、RUNBKK 或 "R90s SNOS"
--find          按番号从种子库查所有清晰度的链接
--all-qualities 生成包含所有清晰度和待核对番号的种子清单
--show-browser  显示浏览器窗口，便于完成站点验证
--max-pages     限制抓取的搜索页数
--max-details   限制抓取的详情页数
--output-dir    指定输出目录（默认 data/clm-catalog）

省略 --refresh 时使用已有种子库，重新核对本地馆藏。`);
    return;
  }
  if (positionals.length > 1 || (positionals.length && values.query !== undefined)) {
    throw new Error("请提供一个搜索地址或一个 --query 关键词。");
  }
  if (values.find !== undefined && (values.refresh || positionals.length || values.query !== undefined
      || values["all-qualities"] || !workCodeKey(values.find))) {
    throw new Error("--find 需要有效番号，并且单独从已有种子库查询。");
  }
  if (!values.refresh && ["show-browser", "max-pages", "max-details"].some((option) => values[option] !== undefined)) {
    throw new Error("浏览器和抓取限制选项需要同时使用 --refresh。");
  }
  const searchUrl = values.query === undefined ? positionals[0] : clmSearchUrl(values.query);
  const result = await runClmCatalog({
    source: searchUrl,
    outputDir: values["output-dir"],
    refresh: values.refresh,
    find: values.find,
    allQualities: values["all-qualities"],
    maxPages: limit(values["max-pages"], "--max-pages", 1),
    maxDetails: limit(values["max-details"], "--max-details", 0),
    showBrowser: values["show-browser"],
    onProgress({ phase, current, total }) {
      const label = { search: "搜索页", detail: "详情页", library: "馆藏核对" }[phase];
      if (label && (current === 1 || current === total || current % (phase === "library" ? 50 : 10) === 0)) {
        console.error(`${label} ${current}${total && (total !== 1 || phase !== "search") ? `/${total}` : ""}`);
      }
    }
  });
  if (result.found) {
    if (!result.found.length) console.log("种子库未找到该番号。");
    for (const seed of result.found) {
      console.log([seed.title, seed.sizeLabel, seed.createdAt].filter(Boolean).join(" · "));
      console.log(seed.magnet || seed.detailUrl || "磁力待补");
    }
    return;
  }
  const { works, reportedTotal, pagesFetched, warnings } = result.report;
  const count = (status) => works.filter((work) => work.status === status).length;
  const magnetCount = works.reduce((total, work) => total + work.candidates.filter(({ magnet }) => magnet).length, 0);
  console.log(`${result.preview ? "抓取预览" : "资源统计"} · 站点结果 ${reportedTotal ?? "未知"} · 最近读取 ${pagesFetched} 页 · 库存 ${result.report.totalStored} 条种子`);
  const labeled = works.filter(({ unresolved }) => !unresolved).length;
  console.log(`${result.report.qualityScope === "all" ? "全部清晰度" : "4K 候选"} ${labeled} 部 · ${magnetCount} 条磁力`);
  console.log(`本地有视频且低于 4K ${count("upgrade")} · 未发现视频 ${count("missing")} · 已有 4K ${count("owned4k")} · 待核对 ${count("unknown")}`);
  for (const warning of warnings) console.warn(warning);
  console.log(`馆藏对照 ${result.reportFile}\n种子数据库 ${result.databaseFile}`);
  if (result.snapshotFile) console.log(`磁力快照 ${result.snapshotFile}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
