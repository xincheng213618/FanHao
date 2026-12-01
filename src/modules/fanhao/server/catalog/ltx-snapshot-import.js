import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { workCodeKey } from "../../../../../lib/code-parser.js";

const ITEMS_URL = "https://ltxlib.dpdns.org/api/items";
export const MAX_CATALOG_BYTES = 32 * 1024 * 1024;
const REPLACE_DELAYS_MS = [25, 50, 100, 200];
const ITEM_FIELDS = ["code", "title", "title_zh", "actors", "maker", "cover", "url", "subtitle", "added_at",
  "date", "score", "votes", "genres", "pending", "waiting", "missing"];

export function ltxSyncError(message, statusCode = 503) {
  return Object.assign(new Error(message), { publicMessage: message, statusCode });
}

function catalogItems(catalog) {
  const invalid = () => ltxSyncError("没有识别到有效的 Jasna-LTX 目录。请复制官网的目录响应正文。", 422);
  if (!Array.isArray(catalog?.items)) throw invalid();
  return catalog.items.map((item) => {
    if (typeof item?.code !== "string" || !item.code.trim() || !Array.isArray(item.links)
      || (item.pending_links != null && !Array.isArray(item.pending_links))
      || item.links.some((link) => typeof link !== "string" || /[\r\n]/.test(link)
        || !/^(?:ed2k:\/\/\|file\||magnet:\?)/i.test(link))) throw invalid();
    const pending = new Set(item.pending_links);
    return { ...Object.fromEntries(ITEM_FIELDS.map((key) => [key, item[key]])),
      links: item.links.filter((link) => !pending.has(link)) };
  });
}

export async function importLtxSnapshot(snapshotPath, response, { signal } = {}) {
  const catalog = response?.data ?? response;
  const items = catalogItems(catalog);
  if ([response, catalog].some(({ offset, hasMore, total }) => (offset != null && offset !== 0)
    || (hasMore != null && hasMore !== false) || (total != null && total !== items.length))) {
    throw ltxSyncError("目录分页尚未完整，请用同步脚本生成完整目录后再导入。", 422);
  }
  if (new Set(items.map(({ code }) => code.trim().toUpperCase())).size !== items.length) {
    throw ltxSyncError("目录包含重复番号，请用同步脚本重新生成完整目录。", 422);
  }
  if (!items.some((item) => item.links.length)) {
    throw ltxSyncError("没有识别到有效的 Jasna-LTX 目录。请复制官网的目录响应正文。", 422);
  }
  const snapshot = { schema_version: 1, source: ITEMS_URL, fetched_at: new Date().toISOString(), updated_at: catalog.updated_at,
    avatars: catalog.avatars, genres: catalog.genres, items };
  await writeSnapshot(snapshotPath, snapshot, { signal });
}

export async function mergeLtxNewItems(snapshotPath, snapshot, catalog, { signal, validateBase } = {}) {
  signal?.throwIfAborted();
  const identity = (code) => workCodeKey(code) || code.trim().toUpperCase();
  const known = new Set(snapshot.items.filter((item) => typeof item?.code === "string").map(({ code }) => identity(code)));
  const added = [];
  for (const item of catalogItems(catalog)) {
    const key = identity(item.code);
    if (known.has(key)) continue;
    known.add(key);
    added.push(item);
  }
  if (added.length) {
    await writeSnapshot(snapshotPath, {
      ...snapshot, fetched_at: new Date(Math.max(Date.now(), Date.parse(snapshot.fetched_at) + 1)).toISOString(),
      avatars: { ...snapshot.avatars, ...catalog.avatars }, genres: { ...snapshot.genres, ...catalog.genres },
      items: [...snapshot.items, ...added]
    }, { signal, validateBase });
  }
  return added.length;
}

async function writeSnapshot(snapshotPath, snapshot, { signal, validateBase }) {
  signal?.throwIfAborted();
  await fs.mkdir(path.dirname(snapshotPath), { recursive: true });
  const temporary = path.join(path.dirname(snapshotPath), `.ltx-${randomUUID()}.tmp`);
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
    await fs.rm(temporary, { force: true });
  }
}
