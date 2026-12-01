import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import {
  captureMusicScanSources, MUSIC_SCAN_LIMIT_EXCEEDED, MUSIC_SCAN_SOURCE_UNAVAILABLE, musicScanSourceUnavailable,
  scanMusicRoots, scanSummary, writeScanRecords
} from "./scan.js";
import { configureMusicDatabase, ensureSchema } from "./schema.js";

parentPort?.postMessage({ type: "ready", ok: true });

parentPort?.on("message", (message) => {
  if (message?.type === "close") {
    parentPort?.close();
    return;
  }
  if (message?.type !== "scan") return;
  runScan(message);
});

let scanActive = false;

function runScan(message) {
  if (scanActive) return;
  scanActive = true;
  try {
    const request = message.request || {};
    const roots = Array.isArray(request.roots) ? request.roots.map(String) : [];
    const dryRun = Boolean(request.dryRun);
    const verifySources = dryRun ? null : captureMusicScanSources(roots);
    const records = scanMusicRoots(roots, {
      ffprobePath: workerData.ffprobePath,
      ffprobeTimeoutMs: workerData.ffprobeTimeoutMs,
      ffprobeArgsPrefix: workerData.ffprobeArgsPrefix,
      limit: request.limit,
      requireCompleteRead: !dryRun
    });
    const result = scanSummary(records, roots, dryRun);
    if (!dryRun) {
      if (result.roots.some(root => !root.exists)) throw musicScanSourceUnavailable();
      publishScan(message.id, records, roots, result.scannedAt, verifySources);
    }
    parentPort?.postMessage({ type: "result", id: message.id, ok: true, data: result });
    if (!dryRun) scheduleBestEffortCheckpoint();
  } catch (error) {
    const details = publicScanError(error);
    parentPort?.postMessage({
      type: "result",
      id: message.id,
      ok: false,
      error: details.message,
      errorCode: details.code,
      statusCode: details.statusCode,
      retryable: details.retryable
    });
  } finally {
    scanActive = false;
  }
}

function publishScan(requestId, records, roots, scannedAt, verifySources) {
  const dbPath = String(workerData.dbPath || "");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const database = new DatabaseSync(dbPath);
  let transactionActive = false;
  try {
    configureMusicDatabase(database, { busyTimeoutMs: workerData.busyTimeoutMs });
    database.exec("BEGIN IMMEDIATE");
    transactionActive = true;
    parentPort?.postMessage({ type: "phase", id: requestId, phase: "publishing" });
    const publishDelayMs = Math.min(5_000, Math.max(0, Math.trunc(Number(workerData.publishDelayMs || 0))));
    if (publishDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, publishDelayMs);
    // Scanning and waiting for SQLite's write lock can both outlive a mount.
    verifySources();
    ensureSchema(database, { configureConnection: false });
    writeScanRecords(database, records, roots, scannedAt, { manageTransaction: false });
    verifySources();
    database.exec("COMMIT");
    transactionActive = false;
  } catch (error) {
    if (transactionActive) {
      try { database.exec("ROLLBACK"); } catch {}
    }
    throw error;
  } finally {
    database.close();
  }
}

function scheduleBestEffortCheckpoint() {
  setImmediate(() => {
    let database;
    try {
      const delayMs = Math.min(5_000, Math.max(0, Math.trunc(Number(workerData.checkpointDelayMs || 0))));
      if (delayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
      database = new DatabaseSync(String(workerData.dbPath || ""));
      database.exec("PRAGMA busy_timeout = 0; PRAGMA wal_checkpoint(PASSIVE);");
    } catch {
      // SQLite will checkpoint automatically later; publication is already committed.
    } finally {
      try { database?.close(); } catch {}
    }
  });
}

function publicScanError(error) {
  if (error?.code === MUSIC_SCAN_LIMIT_EXCEEDED) {
    return { code: error.code, message: error.message, statusCode: 400 };
  }
  if (error?.code === MUSIC_SCAN_SOURCE_UNAVAILABLE) {
    return {
      code: error.code,
      message: error.message,
      statusCode: 503,
      retryable: true
    };
  }
  const value = `${String(error?.code || "")} ${String(error?.message || error || "")}`;
  if (/SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(value)) {
    return {
      code: "MUSIC_SCAN_DATABASE_BUSY",
      message: "音乐索引正在被占用，请稍后重试",
      statusCode: 503
    };
  }
  if (/database disk image|malformed|not a database|sqlite/i.test(value)) {
    return {
      code: "MUSIC_SCAN_DATABASE_UNAVAILABLE",
      message: "音乐索引写入失败",
      statusCode: 500
    };
  }
  return {
    code: "MUSIC_SCAN_WORKER_FAILED",
    message: "音乐目录扫描失败",
    statusCode: 500
  };
}
