import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { clmSearchUrl, fetchClmSearch, validateClmSearchUrl } from "./clm-catalog-source.js";
import { openClmCatalogStore } from "./clm-catalog-store.js";

const STOP_TIMEOUT_MS = 4_500;

function captureError(publicMessage, statusCode) {
  return Object.assign(new Error(publicMessage), { publicMessage, statusCode });
}

function captureInput(input) {
  const query = typeof input?.query === "string" ? input.query.trim() : "";
  if (!query || query.length > 2048) throw captureError("请输入磁力猫搜索关键词或搜索页地址。", 400);
  if (input.showBrowser !== undefined && typeof input.showBrowser !== "boolean") {
    throw captureError("显示浏览器选项无效。", 400);
  }
  try {
    const isSearchUrl = /^[a-z][a-z\d+.-]*:\/\//i.test(query);
    const url = isSearchUrl ? validateClmSearchUrl(query).href : clmSearchUrl(query);
    return { query, url, captureQuery: isSearchUrl ? undefined : query, showBrowser: input.showBrowser === true };
  } catch (error) {
    throw captureError(error.message, 400);
  }
}

export function createClmCaptureService({ databaseFile, profileDir, fetchSearch = fetchClmSearch,
  openStore = openClmCatalogStore, warn = console.warn }) {
  const shutdown = new AbortController();
  const { signal } = shutdown;
  let job = null;
  let task = null;

  function status() {
    if (!job) return null;
    return { ...job, progress: { ...job.progress } };
  }

  async function capture({ url, captureQuery, showBrowser }, currentJob) {
    try {
      signal.throwIfAborted();
      const result = await fetchSearch(url, {
        showBrowser, signal, profileDir,
        onProgress(progress) { currentJob.progress = { ...progress }; }
      });
      signal.throwIfAborted();
      currentJob.progress = { phase: "save", current: 0, total: 1 };
      await mkdir(path.dirname(databaseFile), { recursive: true });
      signal.throwIfAborted();
      const store = openStore(databaseFile);
      let count;
      try {
        count = store.recordSearch(url, { ...result, captureQuery }).latestResourceCount;
      } finally {
        store.close();
      }
      currentJob.progress.current = 1;
      currentJob.state = result.complete ? "succeeded" : "partial";
      const coverage = Number.isSafeInteger(result.reportedPages) ? `${result.pagesFetched}/${result.reportedPages}` : result.pagesFetched;
      const summary = result.complete ? `已读完 ${result.pagesFetched} 页` : `已读取 ${coverage} 页`;
      const skipped = Number.isSafeInteger(result.unmatchedCodeRows) && result.unmatchedCodeRows > 0
        ? `已跳过 ${result.unmatchedCodeRows} 条无法识别可靠番号的结果。` : "";
      currentJob.message = `${summary}，本次保存 ${count} 条种子。${skipped}${result.complete ? "" : "其余结果可手动重试。"}`;
    } catch (error) {
      currentJob.state = "failed";
      currentJob.message = signal.aborted ? "FanHao 正在停止，抓取已结束。"
        : error?.publicMessage ?? "抓取或保存失败，请稍后重试。";
      if (!signal.aborted) warn("[clm:capture]", error?.code ?? error?.name);
    }
  }

  function start(input) {
    if (signal.aborted) throw captureError("FanHao 正在停止。", 503);
    if (task) throw captureError("已有抓取任务在运行。", 409);
    const request = captureInput(input);
    const currentJob = { id: randomUUID(), state: "running", query: request.query,
      progress: { phase: "search", current: 0, total: 0 } };
    job = currentJob;
    task = Promise.resolve().then(() => capture(request, currentJob)).finally(() => { task = null; });
    return status();
  }

  function beginStop() {
    shutdown.abort();
  }

  async function stop() {
    beginStop();
    if (!task) return;
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("种子库抓取进程未在 FanHao 停止前退出。")), STOP_TIMEOUT_MS);
        timer.unref();
      });
      await Promise.race([task, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  return { start, status, beginStop, stop };
}
