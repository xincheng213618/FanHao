import { randomUUID } from "node:crypto";
import { normalizeRequestedCodePrefix } from "../works/work-code-prefix.js";
import { fetchJavdbPrefix } from "./javdb-prefix-source.js";

const JOB_ROUTE = /^\/api\/code-prefixes\/([^/]+)\/refresh-remote$/;
const MAX_JOB_HISTORY = 16;

function refreshError(statusCode, publicMessage) {
  return Object.assign(new Error(publicMessage), { statusCode, publicMessage });
}

function seriesPrefix(value) {
  const prefix = normalizeRequestedCodePrefix(value);
  if (!prefix) throw refreshError(400, "番号系列无效。");
  return prefix;
}

function publicJob(job) {
  return job ? { ...job, progress: { ...job.progress } } : null;
}

export function createCodePrefixRefreshService({ profileDir, metadata, missingActorKeys, fetchSeries = fetchJavdbPrefix, warn = console.warn }) {
  const history = new Map();
  const shutdown = new AbortController();
  let activeTask;

  function status(prefix) {
    return publicJob(history.get(seriesPrefix(prefix)));
  }

  async function refresh(job, showBrowser) {
    const { signal } = shutdown;
    try {
      signal.throwIfAborted();
      let actorDetailKeys;
      if (missingActorKeys) {
        try { actorDetailKeys = await missingActorKeys(job.prefix); }
        catch (error) {
          signal.throwIfAborted();
          warn("[javdb-prefix-missing-actors]", error?.code ?? error?.name);
        }
      }
      const result = await fetchSeries(job.prefix, { profileDir, showBrowser, signal, actorDetailKeys,
        onProgress(progress) { job.progress = { ...progress }; } });
      signal.throwIfAborted();
      job.progress = { phase: "save", current: 0, total: 1 };
      const { works, covers } = await metadata.save(job.prefix, result.items, signal);
      job.progress.current = 1;
      job.state = result.complete ? "succeeded" : works ? "partial" : "failed";
      const coverage = result.reportedPages ? `${result.pagesFetched}/${result.reportedPages}` : result.pagesFetched;
      const summary = `JavDB 已读取 ${coverage} 页，保存 ${works} 部的资料，其中 ${covers} 部有封面链接。`;
      const listWarning = result.complete ? "" : result.warnings?.[0] || "远端目录尚未读完，可重新更新。";
      const actors = result.actorDetails;
      const actorSummary = actors?.filled > 0 ? `补全 ${actors.filled} 部的人物资料。` : "";
      const remainingActors = actors?.remaining > 0 && !actors.warnings?.length ? `还有 ${actors.remaining} 部待核对人物资料。` : "";
      job.message = [summary, listWarning, actorSummary, remainingActors, ...(actors?.warnings ?? [])].filter(Boolean).join(" ");
    } catch (error) {
      job.state = "failed";
      job.message = signal.aborted ? "FanHao 正在停止，已结束远端更新。"
        : error?.publicMessage || "无法更新 JavDB 资料，请重试，或勾选显示抓取浏览器检查网页。";
      if (!signal.aborted) warn("[javdb-prefix-refresh]", error?.code ?? error?.name);
    }
  }

  function start(rawPrefix, { showBrowser = false } = {}) {
    const prefix = seriesPrefix(rawPrefix);
    if (typeof showBrowser !== "boolean") throw refreshError(400, "显示浏览器选项无效。");
    if (shutdown.signal.aborted) throw refreshError(503, "FanHao 正在停止。");
    if (activeTask) {
      const current = history.get(prefix);
      if (current?.state === "running") return publicJob(current);
      throw refreshError(409, "已有番号系列正在更新远端资料。");
    }
    const job = { id: randomUUID(), prefix, state: "running", progress: { phase: "search", current: 0 } };
    history.delete(prefix);
    if (history.size >= MAX_JOB_HISTORY) history.delete(history.keys().next().value);
    history.set(prefix, job);
    activeTask = refresh(job, showBrowser).finally(() => { activeTask = undefined; });
    return publicJob(job);
  }

  function beginStop() { shutdown.abort(); }

  async function stop() {
    beginStop();
    await activeTask;
  }

  return { status, start, beginStop, stop };
}

export function createCodePrefixRefreshRuntime({ requireLocalAdmin, requireTrustedNetworkPage, requestAccess,
  readJsonBody, sendJson, ...options }) {
  const refresh = createCodePrefixRefreshService(options);
  async function routeApi(req, res, url) {
    const match = JOB_ROUTE.exec(url.pathname);
    if (!match || (req.method !== "GET" && req.method !== "POST")) return false;
    const start = req.method === "POST";
    if (start) {
      if (!requireTrustedNetworkPage(req, res, "请从 FanHao 本机页面更新远端资料。")) return true;
      const { mode, hostIsLocal } = requestAccess(req);
      if (mode !== "local" || !hostIsLocal) {
        sendJson(res, 403, { error: "请从 FanHao 本机页面更新远端资料。" });
        return true;
      }
      if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
        sendJson(res, 415, { error: "更新请求需要 JSON 格式。" });
        return true;
      }
    } else if (!requireLocalAdmin(req, res)) return true;
    res.setHeader("Cache-Control", "no-store");
    try {
      const prefix = decodeURIComponent(match[1]);
      if (start) {
        const body = await readJsonBody(req, 4096);
        sendJson(res, 202, { job: refresh.start(prefix, body ?? {}) });
      } else sendJson(res, 200, { job: refresh.status(prefix) });
    } catch (error) {
      const status = error.statusCode || (error instanceof URIError ? 400 : 503);
      sendJson(res, status, { error: error.publicMessage || (error.expose ? error.message
        : status === 400 ? "番号系列无效。" : "无法更新远端资料。") });
    }
    return true;
  }
  return { routeApi, beginStop: refresh.beginStop, stop: refresh.stop };
}
