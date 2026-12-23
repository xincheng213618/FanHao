import { createDuplicateService } from "./service.js";
import { createDuplicateIndexCleanup } from "./index-cleanup.js";
import { createLibraryRefresh } from "../library/refresh-receipts.js";

export function createDuplicateRuntime(deps) {
  const service = deps.service || createDuplicateService({ ...deps,
    libraryRefresh: deps.getCoreDb ? createLibraryRefresh(deps, "duplicates") : null,
    cleanupMissing: deps.getCoreDb ? createDuplicateIndexCleanup(deps) : null });
  async function routeApi(req, res, url) {
    const match = /^\/api\/fanhao\/duplicates(?:\/(.*))?$/.exec(url.pathname);
    if (!match) return false;
    if (!deps.requireLocalAdmin(req, res)) return true;
    const suffix = match[1] || "";
    try {
      let result;
      if (req.method === "GET" && !suffix) result = await service.list({
        q: url.searchParams.get("q") || "", offset: Number(url.searchParams.get("offset") || 0),
        limit: Number(url.searchParams.get("limit") || 20), refresh: url.searchParams.get("refresh") === "1",
        preview: url.searchParams.get("view") === "index", verify: url.searchParams.get("view") === "details"
      });
      else if (req.method === "GET" && /^checks\/[a-f0-9-]{36}$/.test(suffix)) result = service.check(suffix.split("/")[1]);
      else if (req.method === "POST" && ["resolve", "recheck", "cleanup", "refresh", "probe", "check"].includes(suffix)) {
        const body = await deps.readJsonBody(req, 4096);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw Object.assign(new Error("比对请求格式无效。"), { statusCode: 400 });
        if (suffix === "refresh") result = service.refresh(body);
        else if (suffix === "resolve") result = await service.resolve(body.groupId, body.fileId);
        else if (suffix === "recheck") result = await service.recheck(body.groupId);
        else if (suffix === "cleanup") result = await service.cleanup(body);
        else if (suffix === "probe") result = await service.probe(body.groupId, body.fileIds);
        else result = await service.startCheck(body.groupId, body.fileIds);
      } else if (req.method === "POST" && /^checks\/[a-f0-9-]{36}\/cancel$/.test(suffix)) result = service.cancel(suffix.split("/")[1]);
      else { deps.sendJson(res, 405, { error: "比对接口不支持此请求。" }); return true; }
      if (!res.destroyed) deps.sendJson(res, 200, result);
    } catch (error) { if (!res.destroyed) deps.sendJson(res, error.statusCode || 503, { error: error.statusCode ? error.message : "重复文件比对暂时不可用，请重试。", code: error.code || "DUPLICATE_UNAVAILABLE" }); }
    return true;
  }
  // Only group database rows in the worker. Media disks stay idle until a visit.
  function start() { void service.prewarm?.().catch(() => {}); }
  return { routeApi, start, beginStop: service.beginStop, stop: service.stop };
}
