import { access } from "node:fs/promises";
import { workCodeKey } from "../../../../../lib/code-parser.js";
import { openClmCatalogStore } from "./clm-catalog-store.js";
import { createClmCaptureService } from "./clm-capture-service.js";
import { createLtxCatalogService } from "./ltx-catalog-service.js";
import { workCodePrefix } from "../works/work-code-prefix.js";
import { connectionRevision, databaseFileRevision } from "../library/database-revision.js";

const emptyArchive = { totalStored: 0, totalStoredWorks: 0, warnings: [] };

async function readClmHistory(databaseFile) {
  try { await access(databaseFile); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const store = openClmCatalogStore(databaseFile, { readOnly: true });
  try { return store.readHistory(); }
  finally { store.close(); }
}

function seedPage(value) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url?.protocol === "https:" && /^clm\d+\.top$/i.test(url.hostname) && !url.port && !url.username && !url.password
    && /^\/information\/[a-z0-9-]+\/?$/i.test(url.pathname) ? `${url.origin}${url.pathname}` : "";
}

function clmVariantAliases(seeds, { getDb, remoteMetadata }) {
  const variantBases = new Map();
  const keys = new Set();
  for (const { code } of seeds) {
    const base = /^([A-Z]{2,12}-\d{2,8})[VC]$/.exec(code)?.[1];
    if (!base) continue;
    const key = workCodeKey(code);
    keys.add(key);
    keys.add(workCodeKey(base));
    variantBases.set(code, base);
  }
  if (!keys.size) return variantBases;

  const known = new Set(remoteMetadata?.read(keys)?.keys());
  const db = getDb?.();
  if (db) {
    const rows = db.prepare(`SELECT wanted.value AS key
      FROM json_each(?) wanted
      WHERE EXISTS (SELECT 1 FROM works WHERE code_search = wanted.value)`)
      .all(JSON.stringify([...keys]));
    for (const { key } of rows) known.add(key);
  }

  // A suffix can be part of the official code. Only merge when the archive's
  // base code is corroborated and the exact suffix has no catalog entry.
  for (const [code, base] of variantBases) {
    if (known.has(workCodeKey(code)) || !known.has(workCodeKey(base))) variantBases.delete(code);
  }
  return variantBases;
}

export function loadClmCatalogSnapshot(databaseFile, catalogSources = {}) {
  const store = openClmCatalogStore(databaseFile, { readOnly: true });
  let archive;
  try { archive = store.readAll(); }
  finally { store.close(); }
  const variants = clmVariantAliases(archive.resources, catalogSources);
  const items = new Map();
  for (const seed of archive.resources) {
    const code = variants.get(seed.code) || seed.code;
    const key = workCodeKey(code);
    if (!key) continue;
    if (!items.has(key)) items.set(key, {
      code,
      title: seed.title,
      links: [],
      magnetDetails: new Map()
    });
    const item = items.get(key);
    const date = Date.parse(seed.createdAt);
    if (Number.isFinite(date) && (!item.added_at || item.added_at < date)) item.added_at = date;
    if (typeof seed.magnet !== "string" || !/^magnet:\?/i.test(seed.magnet) || /\s/.test(seed.magnet)) continue;
    if (item.magnetDetails.has(seed.magnet)) continue;
    item.links.push(seed.magnet);
    item.magnetDetails.set(seed.magnet, {
      title: seed.title,
      ...(code !== seed.code ? { originalCode: seed.code } : {}),
      ...(Number.isSafeInteger(seed.sizeBytes) && seed.sizeBytes > 0 ? { size: seed.sizeBytes } : {}),
      sizeLabel: seed.sizeLabel,
      releaseTag: seed.releaseTag,
      createdAt: seed.createdAt,
      detailUrl: seedPage(seed.detailUrl),
      frameRate: seed.frameRate,
      is4k: seed.is4k === true
    });
  }
  return {
    schema_version: 1,
    fetched_at: archive.fetchedAt,
    clm: {
      totalStored: archive.totalStored, totalStoredWorks: items.size,
      pagesFetched: archive.pagesFetched, reportedTotal: archive.reportedTotal, complete: archive.complete,
      warnings: archive.warnings ?? []
    },
    items: [...items.values()]
  };
}

export function createClmRuntime({ databaseFile, profileDir, ltx, readStoredActors, readActorRevision, readJsonBody, sendJson, sendCatalog = sendJson, requireTrustedNetworkPage,
  createCapture = createClmCaptureService }) {
  const capture = createCapture({ databaseFile, profileDir });
  let warming;
  const catalog = createLtxCatalogService({ ...ltx, snapshotPath: databaseFile, readStoredActors,
    // Both the archive and the actor fallback may be replaced outside this process.
    readSourceRevision() {
      return Promise.all([databaseFileRevision(`${databaseFile}-wal`, true), readActorRevision?.()]);
    },
    getLibraryStamp() {
      // Include edits to local files and probe data, even between library scans.
      return JSON.stringify([ltx.getLibraryStamp?.(), connectionRevision(ltx.getDb?.())]);
    },
    loadCatalogSnapshot: () => loadClmCatalogSnapshot(databaseFile, ltx) });

  async function routeApi(req, res, url) {
    const read = url.pathname === "/api/fanhao/clm" && req.method === "GET";
    const localMedia = url.pathname === "/api/fanhao/clm/local-media" && req.method === "GET";
    const status = url.pathname === "/api/fanhao/clm/status" && req.method === "GET";
    const history = url.pathname === "/api/fanhao/clm/history" && req.method === "GET";
    const start = url.pathname === "/api/fanhao/clm/capture" && req.method === "POST";
    if (!read && !localMedia && !status && !history && !start) return false;
    if (start && requireTrustedNetworkPage) {
      if (!requireTrustedNetworkPage(req, res, "请从 FanHao 本机页面发起抓取。")) return true;
    } else if (!ltx.requireLocalAdmin(req, res)) return true;
    res.setHeader("Cache-Control", "no-store");

    if (start) {
      const access = ltx.requestAccess(req);
      if (access.mode !== "local" || !access.hostIsLocal) {
        sendJson(res, 403, { error: "请在 FanHao 服务电脑上用 localhost 打开种子库再抓取。" });
        return true;
      }
      if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
        sendJson(res, 415, { error: "抓取请求需要 JSON 格式。" });
        return true;
      }
      try {
        const body = await readJsonBody(req, 12 * 1024);
        sendJson(res, 202, { job: capture.start(body) });
      } catch (error) {
        sendJson(res, error.statusCode || 503, { error: error.publicMessage || (error.expose ? error.message : "无法开始抓取。") });
      }
      return true;
    }
    if (status) {
      sendJson(res, 200, { job: capture.status() });
      return true;
    }
    if (history) {
      try { sendJson(res, 200, { history: await readClmHistory(databaseFile) }); }
      catch { sendJson(res, 503, { error: "暂时无法读取抓取历史。" }); }
      return true;
    }
    try {
      // Keep the per-visit recheck, but allow the page to render the index first.
      if (read) {
        const view = url.searchParams.get("refresh") === "1" ? null : url.searchParams.get("view");
        sendCatalog(res, 200, await catalog.read({ refresh: true, view }));
      }
      else sendJson(res, 200, await catalog.readLocalMedia(url.searchParams.get("code"), { allowPartial: url.searchParams.get("partial") === "1" }));
    } catch (error) {
      if (error.cause?.code === "ENOENT") {
        sendJson(res, 200, read ? { items: [], avatars: {}, fetchedAt: null, libraryChecked: true, downloadsChecked: true,
          clm: emptyArchive } : { copies: [] });
      } else {
        sendJson(res, 503, { error: "暂时无法读取种子库或本地馆藏。" });
      }
    }
    return true;
  }

  return {
    prewarm() {
      // Prepare database metadata only. A missing or busy store is retried on demand.
      warming ??= catalog.read({ refresh: true, view: "index" }).then(() => {}, () => {});
    },
    async missingActorKeys(prefix) {
      const keys = new Set();
      try {
        const { items } = await catalog.read({ refresh: true });
        for (const item of items) {
          if (!item.actors.length && workCodePrefix(item.code) === prefix) keys.add(workCodeKey(item.code));
        }
      } catch (error) {
        if (error.cause?.code !== "ENOENT") throw error;
      }
      return keys;
    },
    routeApi,
    beginStop() { capture.beginStop(); catalog.beginStop(); },
    async stop() { await Promise.all([capture.stop(), catalog.stop(), warming]); }
  };
}
