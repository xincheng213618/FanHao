import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { workCodeKey } from "../lib/code-parser.js";
import { SERVER_CONFIG } from "../src/bootstrap/server-config.js";
import { createLtxCatalogService } from "../src/modules/fanhao/server/catalog/ltx-catalog-service.js";
import { createVideoProbeService } from "../src/platform/server/video-probe-service.js";

const PROBE_BATCH_SIZE = 2;

function hasResolution({ width, height }) {
  return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
}

export function isClmLocal4k(copy) {
  const { width, height } = copy;
  return hasResolution(copy) && (Math.max(width, height) >= 3840 || Math.min(width, height) >= 2160);
}

function inventoryStatus(copies, checksComplete) {
  if (copies.some(isClmLocal4k)) return "owned4k";
  if (!checksComplete || copies.some((copy) => !hasResolution(copy))) return "unknown";
  return copies.length ? "upgrade" : "missing";
}

function openInventoryDatabase(databasePath) {
  try {
    return new DatabaseSync(databasePath, { readOnly: true, timeout: 1000 });
  } catch (cause) {
    throw new Error("无法只读打开 FanHao 馆藏数据库，请检查 FANHAO_CORE_DB 配置。", { cause });
  }
}

function readOnlyProbeCache(db) {
  const hasCache = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='video_probe_cache'").get();
  if (!hasCache) return null;
  const probe = db.prepare(`SELECT probe_json FROM video_probe_cache
    WHERE file_id = ? AND file_path = ? AND source_size = ? AND source_mtime = ? AND schema_version = 1 AND status = 'ok'`);
  return {
    get(file, stat) {
      if (!file.id) return { hit: false };
      const mtime = stat.cacheMtime ?? JSON.stringify(["disk", Number(stat.mtimeMs) || 0, String(stat.dev ?? ""), String(stat.ino ?? "")]);
      const row = probe.get(file.id, file.path, stat.size, mtime);
      const value = row?.probe_json ? JSON.parse(row.probe_json) : null;
      return { hit: Boolean(value), value };
    }
  };
}

export async function readClmLibraryInventory(codes, { config = SERVER_CONFIG, onProgress, videoProbeService } = {}) {
  const items = new Map();
  for (const code of codes) {
    const key = workCodeKey(code);
    if (key && !items.has(key)) items.set(key, { code, links: [] });
  }
  const warnings = [];
  const byCode = new Map();
  if (!items.size) return { libraryChecked: false, downloadsChecked: false, byCode, warnings };

  // The live LTX endpoint checks only codes already in its directory. Run the same
  // matcher on a temporary catalogue so CLM-only codes receive identical checks.
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "fanhao-clm-inventory-"));
  const snapshotPath = path.join(directory, "snapshot.json");
  let db, localProbe;
  try {
    await fs.writeFile(snapshotPath, JSON.stringify({ schema_version: 1, items: [...items.values()] }), { flag: "wx" });
    db = openInventoryDatabase(config.CORE_DB_PATH);
    if (!videoProbeService) {
      localProbe = createVideoProbeService({
        ffprobePath: config.FFPROBE_PATH,
        directVideoExts: config.DIRECT_VIDEO_EXTS,
        persistentCache: readOnlyProbeCache(db)
      });
    }
    const catalog = createLtxCatalogService({
      snapshotPath,
      getDb: () => db,
      getLibraryStamp: () => "clm-inventory",
      incomingRoots: config.MEDIA_INTAKE_ROOTS,
      libraryRoots: config.LIBRARY_ROOTS,
      coverUrl: () => "",
      videoProbeService: videoProbeService ?? localProbe
    });
    const result = await catalog.read();
    const { libraryChecked, downloadsChecked } = result;
    if (!libraryChecked) warnings.push("部分馆藏路径不可读，暂无法确认所有本地版本。");
    if (!downloadsChecked) warnings.push("部分下载盘路径不可读，暂无法确认所有已完成的下载。");

    let checked = 0, unknownResolution = 0;
    for (let offset = 0; offset < result.items.length; offset += PROBE_BATCH_SIZE) {
      const batch = result.items.slice(offset, offset + PROBE_BATCH_SIZE);
      await Promise.all(batch.map(async ({ code, local, title, actors }) => {
        let copies = local.copies;
        let verified = true;
        if (copies.length) {
          const details = await catalog.readLocalMedia(code, { allowPartial: true }).catch(() => null);
          verified = details?.copies.length === copies.length;
          if (details?.copies.length) copies = details.copies;
        }
        const status = inventoryStatus(copies, verified && libraryChecked && downloadsChecked);
        if (!verified || copies.some((copy) => !hasResolution(copy))) unknownResolution++;
        byCode.set(workCodeKey(code), {
          ...local, title, actors, status,
          copies: copies.map((copy) => ({ ...copy, width: copy.width ?? null, height: copy.height ?? null, sizeBytes: copy.size }))
        });
      }));
      checked += batch.length;
      onProgress?.({ checked, total: result.items.length });
    }
    if (unknownResolution) warnings.push(`${unknownResolution} 部作品有本地视频的分辨率暂不可读。`);
    return { libraryChecked, downloadsChecked, byCode, warnings };
  } finally {
    await localProbe?.stop();
    db?.close();
    await fs.rm(snapshotPath, { force: true });
    await fs.rmdir(directory);
  }
}
