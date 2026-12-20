import { parseDouyinShare, resolveDouyinShare } from "./douyin-share.js";

const PREFIX = "/api/short-videos/manage/";
const STATES = ["pending", "downloading", "downloaded", "failed"];
const PAGE_SIZE = 20;
const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
const text = (value, max = 160) => typeof value === "string" ? value.trim().slice(0, max) : "";
const date = value => typeof value === "string" && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : "";

function problem(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode, expose: true });
}

// Failure messages may include full paths, signed URLs or login diagnostics.
// Only return a category with an actionable, fixed description.
function failureReason(message) {
  const detail = text(message, 2048);
  if (/已不可用|已删除|作品不存在|不可见|仅自己可见|私密作品|not found on douyin/i.test(detail)) return "作品不可用";
  if (/磁盘空间|空间不足|enospc|no space left|disk full/i.test(detail)) return "磁盘空间不足";
  if (/未登录|登录失效|登录过期|重新登录|cookie.*(?:过期|失效)|\b401\b/i.test(detail)) return "需检查登录";
  if (/\b(?:403|429)\b|访问受限|限流|请求过于频繁|需要验证/i.test(detail)) return "访问受限";
  if (/timeout|timed out|超时/i.test(detail)) return "连接超时";
  if (/连接失败|网络异常|connection (?:reset|refused)|network error|econnreset/i.test(detail)) return "网络异常";
  if (/permission denied|access is denied|拒绝访问/i.test(detail)) return "无读写权限";
  return "原因见任务日志";
}

function runtimeStatus(data) {
  const { download, extract } = data || {};
  if (typeof download?.active !== "boolean" || typeof extract?.active !== "boolean") {
    throw problem("下载器状态格式不兼容", 502);
  }
  const items = Array.isArray(download.items) ? download.items.filter(Boolean) : [];
  return {
    online: true,
    collecting: extract.active,
    queued: count(extract.queued),
    downloading: download.active,
    watching: Boolean(download.watch_new),
    inflight: count(download.inflight),
    protected: Boolean(download.failure_guard?.active),
    retryAfter: count(download.failure_guard?.remaining_seconds),
    bytesPerSecond: Math.round(items.reduce((total, item) => total +
      (Number.isFinite(item.speed_bytes_per_second) ? Math.max(0, item.speed_bytes_per_second) : 0), 0)),
    transfers: items.slice(0, 16).map(item => ({
      linkId: count(item.link_id),
      received: count(item.bytes_downloaded),
      size: count(item.bytes_total)
    }))
  };
}

// Preserve the difference between a successful download and a local catalog
// entry. Never forward paths, raw errors, proxy settings or login state.
async function publicLinks(data, matchLocalVideos) {
  if (!Array.isArray(data?.links) || data.links.length > PAGE_SIZE || !Number.isSafeInteger(data.total)
    || data.total < data.links.length || data.links.some(link => !count(link?.id) || !text(link.aweme_id))
    || (data.has_more && !data.next_cursor)) {
    throw problem("下载记录格式不兼容", 502);
  }
  const ids = data.links.map(link => text(link.aweme_id, 64));
  const localIds = await matchLocalVideos(ids);
  const links = data.links.map((link, i) => {
    const kind = link.kind === "article" || link.media_type === "article" ? "article"
      : link.kind === "note" || link.media_type === "gallery" ? "gallery" : "video";
    const status = STATES.includes(link.status) ? link.status : "unknown";
    const timestamp = {
      downloaded: link.downloaded_at, downloading: link.last_started_at,
      failed: link.failed_at, pending: link.discovered_at
    }[status];
    return {
      id: count(link.id), workId: ids[i], kind, status,
      title: text(link.desc), author: text(link.author_nickname, 64),
      localId: kind === "article" ? "" : localIds.get(ids[i]) || "",
      reason: status === "failed" ? failureReason(link.last_error) : "",
      attempts: count(link.attempts), updatedAt: date(timestamp || link.last_seen_at || link.discovered_at),
      upgrade: link.download_intent === "quality_upgrade"
    };
  });
  return {
    links, total: count(data.total),
    summary: data.summary && Object.fromEntries(["all", ...STATES].map(key => [key, count(data.summary[key])])),
    nextCursor: text(data.next_cursor, 2048)
  };
}

function listRequest(params) {
  const status = params.get("status") || "";
  const q = (params.get("q") || "").trim();
  const cursor = params.get("cursor") || "";
  if ((status && !STATES.includes(status)) || q.length > 100 || cursor.length > 2048
    || (cursor && !/^[A-Za-z0-9_=-]+$/.test(cursor))) throw problem("下载筛选条件无效");
  const query = new URLSearchParams({ view: "manager", paging: "cursor", limit: String(PAGE_SIZE) });
  if (status) query.set("status", status);
  if (q) query.set("q", q);
  if (cursor) query.set("cursor", cursor);
  else query.set("include_summary", "1");
  return `/api/links?${query}`;
}

export function createShortVideoManagement({
  matchLocalVideos, readJsonBody, requireHostAdministrator, sendJson, downloadManagerRequest, downloadManagerSync,
  resolveShare = resolveDouyinShare, lookupWork, followSyncSummary
}) {
  const mutations = new Map();

  async function manager(path, options) {
    try {
      const result = await downloadManagerRequest(path, { ...options, redirect: "error" });
      if (result?.ok === false) throw problem("下载器未接受此操作，请刷新任务状态", 409);
      return result;
    } catch (error) {
      if (error?.expose) throw error;
      if (error?.statusCode === 400) throw problem("下载器未接受请求，请刷新后重试");
      throw problem(options?.method === "POST"
        ? "未收到下载器回执，操作可能已提交。请先刷新列表核对"
        : "暂时无法连接下载器，请检查下载服务是否运行", 503);
    }
  }

  async function list(params) {
    const path = listRequest(params);
    const q = (params.get("q") || "").trim();
    if (lookupWork && /^\d{16,22}$/.test(q) && !params.get("cursor")) {
      const url = new URL("http://localhost/api/links");
      url.searchParams.set("q", q);
      // Unavailable, incompatible or unusually large results still use
      // the manager's normal API and its opaque pagination cursors.
      const rows = await lookupWork(url).catch(() => null);
      if (Array.isArray(rows) && rows.length <= PAGE_SIZE) {
        const summary = { all: rows.length };
        for (const key of STATES) summary[key] = rows.filter(row => row.status === key).length;
        const links = rows.filter(row => !params.get("status") || row.status === params.get("status"));
        return publicLinks({ links, total: links.length, summary }, matchLocalVideos);
      }
    }
    return publicLinks(await manager(path, { timeoutMs: 15000 }), matchLocalVideos);
  }

  async function inspectWork(target) {
    const localId = (await matchLocalVideos([target.id])).get(target.id);
    if (localId) return { ...target, localId };
    const { links, nextCursor, total } = await list(new URLSearchParams({ q: target.id }));
    const matches = links.filter(link => link.workId === target.id);
    const existing = ["downloaded", "downloading", "pending", "failed"]
      .map(status => matches.find(link => link.status === status)).find(Boolean) || matches[0];
    if (!existing && (nextCursor || total > links.length)) throw problem("匹配记录过多，请在下载列表中核对作品 ID", 409);
    return { ...target, existing: existing || null };
  }

  async function once(key, action) {
    if (mutations.has(key)) return mutations.get(key);
    if (mutations.size >= 8) throw problem("操作较多，请稍后再试", 429);
    const pending = action().finally(() => mutations.delete(key));
    mutations.set(key, pending);
    return pending;
  }

  async function submit(body) {
    const target = parseDouyinShare(body?.url);
    if (target.kind === "short" || target.url !== body?.url || target.kind !== body?.kind) {
      throw problem("请先确认解析后的抖音链接");
    }
    if (target.kind === "author") {
      return once(`author:${target.id}`, async () => {
        const result = await manager("/api/extract/start", {
          method: "POST",
          body: { url: target.url, profile_tab: "post", max: 50, scrolls: 120, idle_rounds: 16,
            incremental_stop_existing: 6, full_scan: false }
        });
        if (!count(result?.job_id)) throw problem("无法确认采集任务，请到任务列表核对", 502);
        return { ...target, jobId: result.job_id, queued: Boolean(result.queued), duplicate: Boolean(result.duplicate) };
      });
    }
    if (body?.destination !== "local-likes") throw problem("请选择下载到本地喜欢");
    return once(`work:${target.id}`, async () => {
      const checked = await inspectWork(target);
      if (checked.localId || checked.existing) return checked;
      // The manager's 'post' importer requires a verified matching author.
      // An explicit local-like import uses its canonical self profile instead.
      const result = await manager("/api/links/import", {
        method: "POST",
        body: {
          profile_url: "https://www.douyin.com/user/self?showTab=like", profile_tab: "like",
          works: [{ url: target.url, aweme_id: target.id, kind: target.kind }]
        }
      });
      if (result?.ok !== true || result.count !== 1 || count(result.inserted) + count(result.updated) !== 1) {
        throw problem("无法确认作品是否已添加，请按作品 ID 查询", 502);
      }
      return { ...target, inserted: result.inserted === 1 };
    });
  }

  async function handle(action, req, url) {
    if (action === "GET status") {
      const managerState = await manager("/api/status", { timeoutMs: 4000 }).then(runtimeStatus, () => ({ online: false }));
      return { manager: managerState, sync: downloadManagerSync.status(), followSync: followSyncSummary?.() };
    }
    if (action === "GET links") {
      return list(url.searchParams);
    }
    if (!["POST inspect", "POST submit", "POST retry", "POST sync"].includes(action)) {
      throw problem("没有此管理操作", 404);
    }
    const body = await readJsonBody(req, 16 * 1024);
    if (action === "POST inspect") {
      const target = await resolveShare(body?.text);
      return target.kind === "author" ? target : inspectWork(target);
    }
    if (action === "POST submit") return submit(body);
    if (action === "POST retry") {
      const id = count(body?.id);
      if (!id || id > 1000000000) throw problem("下载任务编号无效");
      return once(`retry:${id}`, async () => {
        const result = await manager("/api/links/retry", { method: "POST", body: { id } });
        if (!result?.ok || result.id !== id || result.status !== "pending") {
          throw problem("未确认任务状态，请刷新下载列表", 502);
        }
        return { id, status: "pending" };
      });
    }
    return once("sync", async () => {
      if (!downloadManagerSync.status().configured) throw problem("尚未配置下载数据库", 409);
      const result = await downloadManagerSync.sync({ force: true });
      if (result?.requiresJournalUpgrade) throw problem("下载器需升级后才能增量同步", 409);
      if (!result) throw problem("本次同步未确认完成，请查看同步状态", 503);
      return { imported: count(result.imported), updated: count(result.updated), hasMore: Boolean(result.hasMore),
        lastImportAt: downloadManagerSync.status().lastImportAt || "" };
    });
  }

  return async function routeManagement(req, res, url) {
    if (!url.pathname.startsWith(PREFIX)) return false;
    res.setHeader("Cache-Control", "no-store");
    if (!requireHostAdministrator(req, res, "请使用本机或局域网管理员页面管理下载")) return true;
    try {
      const result = await handle(`${req.method} ${url.pathname.slice(PREFIX.length)}`, req, url);
      if (!res.destroyed) sendJson(res, 200, result);
    } catch (error) {
      if (!res.destroyed) sendJson(res, error?.expose ? error.statusCode : 503, {
        error: error?.expose ? error.message : "暂时无法读取短视频库，请稍后再试"
      });
    }
    return true;
  };
}
