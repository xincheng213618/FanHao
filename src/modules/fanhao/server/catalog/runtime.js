import { routeCatalogApi } from "./routes.js";
import { createLtxCatalogService } from "./ltx-catalog-service.js";
import { createClmRuntime } from "./clm-runtime.js";
import { createCodePrefixRefreshRuntime } from "./prefix-refresh.js";
import { createJavdbPrefixMetadata } from "./javdb-prefix-metadata.js";
import { LTX_SYNC_ID, MAX_CATALOG_BYTES, MAX_LTX_SYNC_RECEIPTS } from "./ltx-snapshot-import.js";
import { createCachedJsonSender } from "../../../../platform/server/responses.js";

const LTX_PREVIEW_SIZE = 20;
const LTX_SNAPSHOT_VERSION = /^(?:[a-f0-9]{64}|missing)$/;
const ltxCollator = new Intl.Collator("zh-CN", { numeric: true });

function recentFirst(left, right) {
  return right.addedAt - left.addedAt || ltxCollator.compare(left.code, right.code);
}

function createLtxRecentPreview({ fetchedAt, snapshotVersion, libraryChecked, downloadsChecked, localPending, items, avatars }) {
  const counts = { total: items.length, local: 0, marked: 0, pending: 0 };
  const actorCounts = new Map();
  for (const { local, pending, waiting, missing, links, libraryOnly, actors } of items) {
    if (local.library || local.downloads) counts.local++;
    if (local.marked) counts.marked++;
    if (!libraryOnly && (pending || waiting || missing || !links.length)) counts.pending++;
    for (const actor of new Set(actors)) actorCounts.set(actor, (actorCounts.get(actor) || 0) + 1);
  }
  return {
    preview: "recent", fetchedAt, snapshotVersion, libraryChecked, downloadsChecked, localPending, counts, avatars,
    items: items.toSorted(recentFirst).slice(0, LTX_PREVIEW_SIZE),
    actors: [...actorCounts].sort(([left, leftCount], [right, rightCount]) =>
      rightCount - leftCount || ltxCollator.compare(left, right))
  };
}

export function createCatalogRuntime(deps) {
  const metadata = deps.prefixRefresh?.metadata ?? (deps.prefixRefresh?.databaseFile
    ? createJavdbPrefixMetadata({ databaseFile: deps.prefixRefresh.databaseFile }) : null);
  const ltx = deps.ltx ? { ...deps.ltx, remoteMetadata: metadata } : null;
  const ltxService = ltx ? createLtxCatalogService(ltx) : null;
  const clm = deps.clm && ltx ? createClmRuntime({ ...deps.clm, ltx,
    readActorRevision: () => ltxService.readSnapshotToken().catch(() => null), sendCatalog: createCachedJsonSender(),
    readStoredActors: ltxService.readStoredActors, readJsonBody: deps.readJsonBody, sendJson: deps.sendJson }) : null;
  const prefixRefresh = metadata ? createCodePrefixRefreshRuntime({ ...deps.prefixRefresh, metadata,
    missingActorKeys: clm?.missingActorKeys, readJsonBody: deps.readJsonBody, sendJson: deps.sendJson }) : null;
  const sendLtxCatalog = ltxService && createCachedJsonSender();
  const ltxPreviews = new WeakMap();
  const ltxSyncReceipts = new Map();

  async function routeApi(req, res, url) {
    if (clm && await clm.routeApi(req, res, url)) return true;
    if (prefixRefresh && await prefixRefresh.routeApi(req, res, url)) return true;
    const recent = url.pathname === "/api/fanhao/ltx/sync/recent";
    const sync = (recent || url.pathname === "/api/fanhao/ltx/sync") && req.method === "POST";
    const syncStatus = url.pathname === "/api/fanhao/ltx/sync-status" && req.method === "GET";
    if (ltxService && (sync || syncStatus)) {
      if (!deps.ltx.requireLocalAdmin(req, res)) return true;
      if (deps.ltx.requestAccess(req).mode !== "local") {
        deps.sendJson(res, 403, { error: "请在 FanHao 服务电脑上用 localhost 打开资源库，再更新目录。" });
        return true;
      }
      if (syncStatus) {
        const id = url.searchParams.get("id");
        if (!LTX_SYNC_ID.test(id ?? "")) deps.sendJson(res, 400, { error: "无效的 LTX 同步标识。" });
        else {
          const receipt = ltxSyncReceipts.get(id) ?? await ltxService.findCommittedSyncReceipt(id);
          deps.sendJson(res, 200, receipt ?? { state: "unknown" });
        }
        return true;
      }
      const id = req.headers?.["x-fanhao-ltx-sync-id"];
      const baseVersion = req.headers?.["x-fanhao-ltx-base-version"];
      if (baseVersion !== undefined && (typeof baseVersion !== "string" || !LTX_SNAPSHOT_VERSION.test(baseVersion))) {
        deps.sendJson(res, 400, { error: "无效的 LTX 本地快照版本。" });
        return true;
      }
      if (id !== undefined) {
        if (typeof id !== "string" || !LTX_SYNC_ID.test(id)) {
          deps.sendJson(res, 400, { error: "无效的 LTX 同步标识。" });
          return true;
        }
        if (ltxSyncReceipts.has(id)) {
          deps.sendJson(res, 409, { error: "该同步请求已登记，请核对原回执。" });
          return true;
        }
        if (ltxSyncReceipts.size >= MAX_LTX_SYNC_RECEIPTS) {
          const expired = [...ltxSyncReceipts].find(([, receipt]) => receipt.state !== "pending");
          if (!expired) {
            deps.sendJson(res, 503, { error: "等待中的同步请求过多，请稍后重试。" });
            return true;
          }
          ltxSyncReceipts.delete(expired[0]);
        }
        ltxSyncReceipts.set(id, { state: "pending" });
        const committed = await ltxService.findCommittedSyncReceipt(id);
        if (committed) {
          ltxSyncReceipts.set(id, committed);
          deps.sendJson(res, 409, { error: "该同步请求已登记，请核对原回执。" });
          return true;
        }
      }
      let status = 200, result;
      try {
        const catalog = await deps.readJsonBody(req, MAX_CATALOG_BYTES);
        result = await ltxService.sync(catalog, { recent, baseVersion, operationId: id });
      } catch (error) {
        status = error.statusCode || 503;
        result = { error: error.publicMessage || (error.expose ? error.message : "同步 LTX 目录失败，原有快照仍可使用。") };
        if (error.publicCode) result.code = error.publicCode;
      }
      if (id) {
        const receipt = status === 200 ? { state: "succeeded", added: result.added } : { state: "failed", error: result.error, code: result.code };
        ltxSyncReceipts.set(id, receipt);
      }
      deps.sendJson(res, status, result);
      return true;
    }
    if (ltxService && url.pathname === "/api/fanhao/ltx/local-media" && req.method === "GET") {
      if (!deps.ltx.requireLocalAdmin(req, res)) return true;
      try {
        deps.sendJson(res, 200, await ltxService.readLocalMedia(url.searchParams.get("code"), {
          allowPartial: url.searchParams.get("partial") === "1"
        }));
      } catch {
        deps.sendJson(res, 503, { error: "暂时无法读取本地视频参数。" });
      }
      return true;
    }
    if (ltxService && url.pathname === "/api/fanhao/ltx" && req.method === "GET") {
      if (!deps.ltx.requireLocalAdmin(req, res)) return true;
      try {
        const { searchParams } = url;
        const refresh = searchParams.get("refresh") === "1";
        const view = refresh ? null : searchParams.get("view");
        const payload = await ltxService.read({ refresh, view });
        if (view !== "details" && searchParams.get("preview") === "recent" && !searchParams.has("refresh")) {
          let preview = ltxPreviews.get(payload);
          if (!preview) {
            preview = createLtxRecentPreview(payload);
            ltxPreviews.set(payload, preview);
          }
          sendLtxCatalog(res, 200, preview);
        } else {
          sendLtxCatalog(res, 200, payload);
        }
      } catch (error) {
        const result = { error: error.publicMessage || "读取 LTX 本地目录或文件索引失败，请重试。" };
        const snapshotVersion = error.snapshotVersion ?? (error.cause?.code === "ENOENT" ? "missing" : undefined);
        if (snapshotVersion) result.snapshotVersion = snapshotVersion;
        deps.sendJson(res, 503, result);
      }
      return true;
    }
    return routeCatalogApi(req, res, url, deps);
  }

  function start() {
    deps.codePrefixService.prewarm();
    deps.studioService.prewarm();
    deps.rankingService.prewarm();
  }

  return {
    beginStop() { ltxService?.beginStop(); clm?.beginStop(); prefixRefresh?.beginStop(); },
    findIntakeMetadata: ltxService?.findIntakeMetadata,
    prewarmClm: clm?.prewarm,
    routeApi,
    start,
    async stop() { await Promise.all([ltxService?.stop(), clm?.stop(), prefixRefresh?.stop()]); }
  };
}
