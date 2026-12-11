import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { workCodeKey } from "../../../../../lib/code-parser.js";
import { hasIncompleteCatalogPage } from "../../../../../public/modules/fanhao/ltx/catalog-pagination.js";
import { fullLtxCatalogRejection, isBrowsableLtxLink, isLtxCatalogItem } from "../../../../../public/modules/fanhao/ltx/catalog-validation.js";

const ITEMS_URL = "https://ltxlib.dpdns.org/api/items";
export const MAX_CATALOG_BYTES = 32 * 1024 * 1024;
export const LTX_SYNC_ID = /^[a-f0-9]{32}$/;
export const MAX_LTX_SYNC_RECEIPTS = 64;
const REPLACE_DELAYS_MS = [25, 50, 100, 200];
const ITEM_FIELDS = ["code", "title", "title_zh", "actors", "maker", "cover", "url", "subtitle", "added_at",
  "date", "score", "votes", "genres", "pending", "waiting", "missing"];

export function ltxSyncError(message, statusCode = 503) {
  return Object.assign(new Error(message), { publicMessage: message, statusCode });
}

export function readCommittedLtxSyncReceipts(snapshot) {
  if (!Array.isArray(snapshot.sync_receipts)) return [];
  const records = new Map();
  for (const receipt of snapshot.sync_receipts.slice(-MAX_LTX_SYNC_RECEIPTS)) {
    if (typeof receipt?.id !== "string" || !LTX_SYNC_ID.test(receipt.id)) continue;
    if (receipt.added !== undefined && (!Number.isSafeInteger(receipt.added) || receipt.added <= 0)) continue;
    records.delete(receipt.id);
    records.set(receipt.id, { id: receipt.id, added: receipt.added });
  }
  return [...records.values()];
}

function attachCommittedReceipt(snapshot, records, operationId, added) {
  const history = operationId ? [...records.filter(({ id }) => id !== operationId), { id: operationId, added }]
    .slice(-MAX_LTX_SYNC_RECEIPTS) : records;
  if (history.length) snapshot.sync_receipts = history;
  else delete snapshot.sync_receipts;
}

function invalidCatalog() {
  return ltxSyncError("没有识别到有效的 Jasna-LTX 目录。请复制官网的目录响应正文。", 422);
}

function toSnapshotItem(item) {
  const pending = new Set(item.pending_links);
  return { ...Object.fromEntries(ITEM_FIELDS.map((key) => [key, item[key]])),
    links: item.links.filter((link) => !pending.has(link) && isBrowsableLtxLink(link)) };
}

function catalogItems(catalog) {
  if (!Array.isArray(catalog?.items)) throw invalidCatalog();
  return catalog.items.map((item) => {
    if (!isLtxCatalogItem(item)) throw invalidCatalog();
    return toSnapshotItem(item);
  });
}

export async function importLtxSnapshot(snapshotPath, response, { signal, validateBase, operationId, receipts = [] } = {}) {
  const rejection = fullLtxCatalogRejection(response);
  if (rejection === "pagination") {
    throw ltxSyncError("目录分页尚未完整，请用同步脚本生成完整目录后再导入。", 422);
  }
  if (rejection === "duplicate") {
    throw ltxSyncError("目录包含重复番号，请用同步脚本重新生成完整目录。", 422);
  }
  if (rejection) throw invalidCatalog();
  const catalog = response?.data ?? response;
  const items = catalog.items.map(toSnapshotItem);
  const snapshot = { schema_version: 1, source: ITEMS_URL, fetched_at: new Date().toISOString(), updated_at: catalog.updated_at,
    avatars: catalog.avatars, genres: catalog.genres, items };
  attachCommittedReceipt(snapshot, receipts, operationId);
  await writeSnapshot(snapshotPath, snapshot, { signal, validateBase });
}

export async function mergeLtxNewItems(snapshotPath, snapshot, catalog, { signal, validateBase, operationId } = {}) {
  signal?.throwIfAborted();
  const candidates = catalogItems(catalog);
  if (hasIncompleteCatalogPage(catalog, candidates.length)) {
    throw ltxSyncError("新增目录分页尚未完整，请重新拉取新增。", 422);
  }
  const identity = (code) => workCodeKey(code) || code.trim().toUpperCase();
  const known = new Set(snapshot.items.filter((item) => typeof item?.code === "string").map(({ code }) => identity(code)));
  const added = [];
  for (const item of candidates) {
    const key = identity(item.code);
    if (known.has(key)) continue;
    known.add(key);
    added.push(item);
  }
  if (added.length) {
    const next = {
      ...snapshot, fetched_at: new Date(Math.max(Date.now(), Date.parse(snapshot.fetched_at) + 1)).toISOString(),
      avatars: { ...snapshot.avatars, ...catalog.avatars }, genres: { ...snapshot.genres, ...catalog.genres },
      items: [...snapshot.items, ...added]
    };
    attachCommittedReceipt(next, readCommittedLtxSyncReceipts(snapshot), operationId, added.length);
    await writeSnapshot(snapshotPath, next, { signal, validateBase });
  }
  return added.length;
}

async function writeSnapshot(snapshotPath, snapshot, { signal, validateBase }) {
  signal?.throwIfAborted();
  await fs.mkdir(path.dirname(snapshotPath), { recursive: true });
  const temporary = path.join(path.dirname(snapshotPath), `.ltx-${randomUUID()}.tmp`);
  let published = false;
  try {
    await fs.writeFile(temporary, JSON.stringify(snapshot), { flag: "wx", signal });
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      if (validateBase) {
        await validateBase();
        signal?.throwIfAborted();
      }
      try {
        await fs.rename(temporary, snapshotPath);
        published = true;
        return;
      } catch (error) {
        const busy = error.code === "EBUSY" || (process.platform === "win32" && ["EPERM", "EACCES"].includes(error.code));
        if (!busy) throw error;
        const wait = REPLACE_DELAYS_MS[attempt];
        if (wait === undefined) throw ltxSyncError("无法替换本地快照，请检查文件占用或权限后重试。");
        await delay(wait, undefined, { signal });
      }
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    if (!published) await fs.rm(temporary, { force: true });
  }
}
