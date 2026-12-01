import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { createShortVideoCoverDatabase } from "../src/modules/short-videos/server/cover-database.js";
import { SHORT_VIDEO_DELETE_QUARANTINE_DIR } from "../src/modules/short-videos/server/delete-job-service.js";
import { routeShortVideoApi } from "../src/modules/short-videos/server/routes.js";
import { createShortVideoStore } from "../src/modules/short-videos/server/store.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "short_video_delete_fault_child.mjs");
const WORKER_THREAD_CHILD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "short_video_delete_worker_thread.mjs"
);
const REBASE_SCRIPT = fileURLToPath(new URL("../tools/rebase_short_video_storage.mjs", import.meta.url));
const DELETE_SERVICE_SOURCE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "modules",
  "short-videos",
  "server",
  "delete-job-service.js"
);
const QUEUED_WRITER_CHILD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "short_video_delete_queued_writer_child.mjs"
);
const SUCCESS_KEYS = [
  "ok",
  "id",
  "ids",
  "count",
  "scope",
  "groupDir",
  "title",
  "deletedFiles",
  "deletedStoredCovers",
  "coverCleanupError",
  "missingFiles",
  "skippedFiles",
  "emptyRemovedPaths"
];

await verifySuccessfulCompatibilityAndReservations();
verifyDestructiveFsActionInventory();
await verifyBatchMissingIdsFailAtomically();
await verifyV3ActiveJournalMigration();
await verifyV4ToV5MigrationAndImmutability();
await verifyV5PartialSchemaRepair();
verifyV5ReceiptTriggerUpgrade();
verifyFutureProtocolFailsClosed();
await verifyV3ActiveGuardPublicationMigration("hardlink_guard_published", "hardlink");
await verifyV3ActiveGuardPublicationMigration("fallback_guard_published", "exclusive_create");
await verifyV3ActiveGuardPublicationMigration("hardlink_guard_published", "hardlink", { swapAfterProof: true });
await verifyV3ActiveGuardPublicationMigration("fallback_guard_published", "exclusive_create", { swapAfterProof: true });
await verifyV3ActiveGuardReplacementFailures();
await verifyProtocolMigrationAndTombstones();
await verifyCanonicalScannerTombstoneConsumption();
await verifyAssetTransferSnapshotCas();
await verifyRollbackAndCleanupRecovery();
for (const stopWhileQueued of [false, true]) await verifyConcurrentExplicitRecovery(stopWhileQueued);
await verifyPathEscapeAndBusyFailure();
await verifyGuardNoClobberAndExclusiveFallback();
await verifyUnsupportedIsolateLinkRollsBackCleanly();
await verifyUnsupportedIsolateRestartRecovery();
await verifyProofToCaptureSwapMatrix();
await verifyMediaIntentSwapCrashFailsClosed("isolate-media", "isolate_media_swap_captured_pre_proof");
await verifyMediaIntentSwapCrashFailsClosed("restore-media", "restore_media_swap_captured_pre_proof");
await verifyAmbiguousMediaIntentCombinationsFailClosed();
await verifyPublishedGuardTempCleanupRecovery();
await verifyExclusiveGuardTempCleanupRecovery();
await verifyActiveExecuteRecoveryFencing();
await verifyWorkerThreadDurableExecutionFence();
await verifyInPlaceOverwriteFailsClosed();
await verifyPostIsolationOpenHandleOverwriteRollsBackSafely();
await verifyAfterAllIsolatedBusyRecovery();
await verifyLargeUnrelatedReferenceSetIsBounded();
await verifyIndexedUnrelatedReferenceSetIsNotScanned();
await verifySameRootJunctionSharedReference();
await verifyOutsideJunctionProbeFailureRetains();
await verifyOutsideAndCrossRootPhysicalReferences();
await verifyHardlinkRetentionAndTombstones();
await verifyJunctionRetargetAfterOwnerSnapshot();
await verifyDeleteRouteStatusContract();
await verifyDeleteRouteAuthBeforeBody();
await verifyGeneratedCoverUnlinkSafety();
verifyOfflineRebaseBoundary();
await verifyScannerExclusion();
await verifyStartupRecoveryIsExplicit();
await verifyLeaseClaimFencing();
await verifyQueuedCleanupWriterFence();
await verifyKilledProcessRecovery("planned", "rolled_back");
await verifyKilledProcessRecovery("partially_isolated", "rolled_back");
await verifyKilledProcessRecovery("restore_renamed_pre_journal", "rolled_back");
await verifyKilledProcessRecovery("guard_half_written", "rolled_back");
await verifyKilledProcessRecovery("guard_pre_publish", "rolled_back");
await verifyExclusiveGuardOpenWithoutIdentityFailsClosed();
await verifyKilledProcessRecovery("fallback_guard_half_written", "rolled_back");
await verifyExclusiveGuardPartialReplacementFailsClosed();
await verifyKilledProcessRecovery("fallback_guard_published", "rolled_back");
await verifyKilledProcessRecovery("db_committed", "completed");
await verifyKilledProcessRecovery("post_cleanup_unlinks_pre_journal", "completed");
await verifyKilledProcessRecovery("partially_cleaned", "completed");
for (const boundary of [
  "fs_isolate_media_linked",
  "fs_isolate_media_captured",
  "fs_isolate_media_released",
  "fs_guard_prepared_publish_captured",
  "fs_guard_prepared_publish_released",
  "fs_restore_media_linked",
  "fs_restore_media_captured",
  "fs_restore_media_released"
]) {
  await verifyKilledProcessRecovery(boundary, "rolled_back");
}
for (const boundary of [
  "fs_quarantine_cleanup_captured",
  "fs_quarantine_cleanup_neutralized",
  "fs_quarantine_cleanup_evidence_unlinked",
  "fs_owner_marker_finalize_0_captured",
  "fs_owner_marker_finalize_0_neutralized",
  "fs_owner_marker_finalize_0_evidence_unlinked"
]) {
  await verifyKilledProcessRecovery(boundary, "completed");
}

console.log("short-video-delete-jobs: ok (durable plan, same-volume quarantine, rollback, cleanup retry, reservation fencing, scanner exclusion, SIGKILL recovery)");

function verifyOfflineRebaseBoundary() {
  const denied = spawnSync(process.execPath, [REBASE_SCRIPT, "--apply"], {
    cwd: path.dirname(REBASE_SCRIPT),
    encoding: "utf8",
    windowsHide: true
  });
  assert.notEqual(denied.status, 0, "online storage rebase must be rejected before touching a database");
  assert.match(
    `${denied.stdout || ""}\n${denied.stderr || ""}`,
    /offline-confirmed/,
    "the rejected rebase must identify the explicit offline boundary"
  );

  const source = fs.readFileSync(REBASE_SCRIPT, "utf8");
  for (const table of [
    "short_video_delete_jobs",
    "short_video_delete_operations",
    "short_video_delete_items",
    "short_video_delete_reservations",
    "short_video_delete_fs_actions",
    "short_video_delete_video_tombstones",
    "short_video_path_references",
    "short_video_path_tombstones"
  ]) {
    assert.match(source, new RegExp(`\\b${table}\\b`), `storage rebase must explicitly exclude internal table ${table}`);
  }
  assert.match(source, /assertDeleteProtocolOfflineBoundary/, "storage rebase must reject active protocol ownership");
  assert.match(source, /assertShortVideoReferenceProjection/, "storage rebase must reconcile the 4+1 path projection before commit");

  const fixture = createVerifiedTempDir("fanhao-short-video-rebase-boundary-");
  try {
    const oldRoot = path.join(fixture.tempDir, "old-media-root");
    const newRoot = path.join(fixture.tempDir, "new-media-root");
    const managerDbPath = path.join(fixture.tempDir, "manager.sqlite");
    const fanhaoDbPath = path.join(fixture.tempDir, "fanhao.sqlite");
    fs.mkdirSync(oldRoot);
    fs.mkdirSync(newRoot);
    const manager = new DatabaseSync(managerDbPath);
    manager.exec("CREATE TABLE manager_notes(value TEXT)");
    manager.close();
    const fanhao = new DatabaseSync(fanhaoDbPath);
    fanhao.exec(`
      CREATE TABLE ordinary_media(source_path TEXT);
      CREATE TABLE short_video_delete_fs_actions(source_path TEXT, evidence_path TEXT);
    `);
    fanhao.prepare("INSERT INTO ordinary_media(source_path) VALUES (?)")
      .run(path.join(oldRoot, "ordinary.mp4"));
    fanhao.prepare("INSERT INTO short_video_delete_fs_actions(source_path, evidence_path) VALUES (?, ?)")
      .run(path.join(oldRoot, "owned.mp4"), path.join(oldRoot, "evidence"));
    fanhao.close();

    const dryRun = spawnSync(process.execPath, [
      REBASE_SCRIPT,
      "--from", oldRoot,
      "--to", newRoot,
      "--storage-root", fixture.tempDir,
      "--manager-db", managerDbPath,
      "--fanhao-db", fanhaoDbPath
    ], { encoding: "utf8", windowsHide: true });
    assert.equal(dryRun.status, 0, dryRun.stderr || dryRun.stdout);
    assert.match(dryRun.stdout, /fanhao: ordinary_media\.source_path = 1/);
    assert.match(dryRun.stdout, /预检查：匹配 1 处，修改 0 行/);
    assert.doesNotMatch(
      dryRun.stdout,
      /short_video_delete_fs_actions/,
      "dry-run must not scan or report durable action paths"
    );
  } finally {
    fixture.cleanup();
  }
}

function verifyDestructiveFsActionInventory() {
  const source = fs.readFileSync(DELETE_SERVICE_SOURCE, "utf8");
  const actions = [...source.matchAll(/\b(?:fsOps|fs)\.(?:unlinkSync|renameSync)\([^\n]+/gu)]
    .map((match) => match[0].trim());
  assert.deepEqual(actions, [
    "fsOps.renameSync(action.source_path, action.evidence_path);",
    "fs.unlinkSync(action.evidence_path);",
    "fs.unlinkSync(action.evidence_path);"
  ], "every regular-file unlink/rename must stay inside the reviewed evidence protocol");
  assert.doesNotMatch(source, /evidencePath\s*:/u, "private 192-bit evidence paths must never be exposed to hooks");
  assert.match(source, /String\(bound\.nlink \|\| ""\) !== "1"/u, "handle truncation must require a single link");
  assert.match(source, /Number\(after\.nlink \|\| 0\) !== Number\(bound\.nlink \|\| 0\) - 1/u);
}

async function verifyV3ActiveJournalMigration() {
  const fixture = createFixture({ openStore: false });
  let store = null;
  try {
    const bootstrap = createShortVideoStore(storeOptions(fixture));
    bootstrap.summary();
    bootstrap.close();
    const db = openDb(fixture.dbPath);
    try {
      const tableNames = [
        "short_video_delete_fs_actions",
        "short_video_delete_reservations",
        "short_video_delete_items",
        "short_video_delete_jobs",
        "short_video_path_references",
        "short_video_path_tombstones",
        "short_video_delete_video_tombstones"
      ];
      const schemas = new Map(db.prepare(`
        SELECT name, sql FROM sqlite_schema
        WHERE type = 'table' AND name IN (${tableNames.map(() => "?").join(", ")})
      `).all(...tableNames).map((row) => [row.name, row.sql]));
      for (const trigger of db.prepare(`
        SELECT name FROM sqlite_schema
        WHERE type = 'trigger' AND name LIKE 'trg_short_video_%'
      `).all()) {
        db.exec(`DROP TRIGGER ${trigger.name}`);
      }
      db.exec("PRAGMA foreign_keys = OFF");
      for (const table of tableNames) db.exec(`DROP TABLE ${table}`);
      for (const table of tableNames.slice().reverse()) {
        if (table === "short_video_delete_fs_actions") continue;
        let sql = String(schemas.get(table) || "");
        if (table === "short_video_delete_jobs") {
          sql = sql.replace(/,\s*execution_token TEXT NOT NULL DEFAULT ''/u, "");
          sql = sql.replace(/,\s*request_sha256 TEXT NOT NULL DEFAULT ''/u, "");
        }
        if (table === "short_video_delete_items") {
          sql = sql.replace(/,\s*guard_publish_mode TEXT NOT NULL DEFAULT ''/u, "");
          sql = sql.replace(/,\s*guard_publish_provenance TEXT NOT NULL DEFAULT ''/u, "");
          sql = sql.replace(/,\s*guard_publish_identity_json TEXT NOT NULL DEFAULT ''/u, "");
        }
        assert(sql, `v3 migration fixture requires captured schema for ${table}`);
        db.exec(sql);
      }
      db.exec("PRAGMA foreign_keys = ON");
      db.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('short_video_delete_protocol_version', '3')").run();
      db.prepare(`
        INSERT INTO short_videos (id, source_path, imported_at, updated_at)
        VALUES ('v3-active-video', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `).run();
      db.prepare(`
        INSERT INTO short_video_delete_jobs (
          id, status, phase, scope, anchor_id, video_ids_json, quarantine_token,
          owner_id, lease_until, version, attempts, created_at, updated_at
        ) VALUES ('v3-active-job', 'running', 'planned', 'single', 'v3-active-video',
                  '["v3-active-video"]', 'v3-active-token', '', '', 3, 1,
                  '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `).run();
      db.prepare(`
        INSERT INTO short_video_delete_reservations (
          job_id, kind, reservation_key, original_value, mutation_mode,
          released_at, created_at, updated_at
        ) VALUES ('v3-active-job', 'video', 'v3-active-video', 'v3-active-video', '', '',
                  '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `).run();
      assert.equal(schemaColumnCount(db, "short_video_delete_jobs", "execution_token"), 0);
      assert.equal(schemaColumnCount(db, "short_video_delete_items", "guard_publish_mode"), 0);
      assert.equal(schemaColumnCount(db, "short_video_delete_items", "guard_publish_provenance"), 0);
      assert.equal(schemaColumnCount(db, "short_video_delete_items", "guard_publish_identity_json"), 0);
      assert.equal(schemaTableCount(db, "short_video_delete_fs_actions"), 0);
      assert.equal(
        db.prepare("SELECT value FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").get()?.value,
        "3"
      );
    } finally {
      db.close();
    }

    store = createShortVideoStore(storeOptions(fixture));
    const migratedStatus = store.summary();
    assert(migratedStatus, "opening the v3 fixture must initialize the ordinary store");
    const migrated = openDb(fixture.dbPath);
    try {
      assert.equal(
        migrated.prepare("SELECT value FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").get()?.value,
        "5"
      );
      assert.equal(schemaColumnCount(migrated, "short_video_delete_jobs", "execution_token"), 1);
      assert.equal(schemaColumnCount(migrated, "short_video_delete_items", "guard_publish_mode"), 1);
      assert.equal(schemaColumnCount(migrated, "short_video_delete_items", "guard_publish_provenance"), 1);
      assert.equal(schemaColumnCount(migrated, "short_video_delete_items", "guard_publish_identity_json"), 1);
      assert.equal(schemaTableCount(migrated, "short_video_delete_fs_actions"), 1);
      assert.equal(migrated.prepare("SELECT status FROM short_video_delete_jobs WHERE id = 'v3-active-job'").get()?.status, "running");
    } finally {
      migrated.close();
    }
    await store.recoverDeleteJobs({ jobId: "v3-active-job" });
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
    assert.equal(videoExists(fixture.dbPath, "v3-active-video"), true);
    assertNoActiveReservations(fixture.dbPath);
  } finally {
    store?.close();
    closeFixture(fixture);
  }
}

async function verifyV4ToV5MigrationAndImmutability() {
  const fixture = createFixture({ openStore: false });
  let reopened = null;
  try {
    const bootstrap = createShortVideoStore(storeOptions(fixture));
    bootstrap.summary();
    bootstrap.close();
    const source = writeMedia(fixture.root, "v4-to-v5/video.mp4", "v4-to-v5");
    seedVideo(fixture.dbPath, { id: "v4-to-v5-video", sourcePath: source });
    const staleV4 = openDb(fixture.dbPath);
    try {
      staleV4.exec("DROP TRIGGER trg_short_video_delete_request_sha256_immutable_v1");
      staleV4.exec("DROP TRIGGER trg_short_video_delete_operation_request_immutable_v1");
      staleV4.exec("DROP TRIGGER trg_short_video_delete_operation_receipt_immutable_v2");
      staleV4.exec("DROP TABLE short_video_delete_operations");
      staleV4.exec("ALTER TABLE short_video_delete_jobs DROP COLUMN request_sha256");
      staleV4.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('short_video_delete_protocol_version', '4')").run();
      assert.equal(schemaColumnCount(staleV4, "short_video_delete_jobs", "request_sha256"), 0);
    } finally {
      staleV4.close();
    }

    reopened = createShortVideoStore(storeOptions(fixture));
    reopened.summary();
    const migrated = openDb(fixture.dbPath);
    try {
      assert.equal(
        migrated.prepare("SELECT value FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").get()?.value,
        "5",
        "opening a v4 database must atomically advance the delete protocol"
      );
      assert.equal(
        schemaColumnCount(migrated, "short_video_delete_jobs", "request_sha256"),
        1,
        "v5 must add the immutable request digest"
      );
      assert.equal(schemaTableCount(migrated, "short_video_delete_operations"), 1);
    } finally {
      migrated.close();
    }
    const operationId = "sv-delete-op-00000000-0000-4000-8000-000000000004";
    await reopened.deleteVideo("v4-to-v5-video", { operationId });
    const immutable = openDb(fixture.dbPath);
    try {
      const row = immutable.prepare("SELECT request_sha256 FROM short_video_delete_jobs WHERE id = ?").get(operationId);
      assert.match(String(row?.request_sha256 || ""), /^[0-9a-f]{64}$/u);
      assert.throws(
        () => immutable.prepare("UPDATE short_video_delete_jobs SET request_sha256 = ? WHERE id = ?")
          .run("0".repeat(64), operationId),
        /request digest is immutable/
      );
      assert.throws(
        () => immutable.prepare("UPDATE short_video_delete_jobs SET video_ids_json = '[]' WHERE id = ?").run(operationId),
        /execution target is immutable/
      );
      assert.throws(
        () => immutable.prepare("UPDATE short_video_delete_operations SET request_sha256 = ? WHERE operation_id = ?")
          .run("0".repeat(64), operationId),
        /operation request is immutable/
      );
      assert.equal(
        immutable.prepare("SELECT request_sha256 FROM short_video_delete_jobs WHERE id = ?").get(operationId)?.request_sha256,
        row.request_sha256
      );
    } finally {
      immutable.close();
    }
  } finally {
    reopened?.close();
    closeFixture(fixture);
  }
}

async function verifyV5PartialSchemaRepair() {
  const fixture = createFixture({ openStore: false });
  let repaired = null;
  try {
    const bootstrap = createShortVideoStore(storeOptions(fixture));
    bootstrap.summary();
    bootstrap.close();
    const partial = openDb(fixture.dbPath);
    try {
      partial.exec("DROP TRIGGER trg_short_video_delete_request_sha256_immutable_v1");
      partial.exec("DROP TRIGGER trg_short_video_delete_operation_request_immutable_v1");
      partial.exec("DROP TRIGGER trg_short_video_delete_operation_receipt_immutable_v2");
      partial.exec("DROP TABLE short_video_delete_operations");
      partial.exec("ALTER TABLE short_video_delete_jobs DROP COLUMN request_sha256");
      assert.equal(
        partial.prepare("SELECT value FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").get()?.value,
        "5"
      );
    } finally {
      partial.close();
    }

    repaired = createShortVideoStore(storeOptions(fixture));
    repaired.summary();
    const db = openDb(fixture.dbPath);
    try {
      assert.equal(schemaColumnCount(db, "short_video_delete_jobs", "request_sha256"), 1);
      assert.equal(schemaTableCount(db, "short_video_delete_operations"), 1);
      for (const trigger of [
        "trg_short_video_delete_request_sha256_immutable_v1",
        "trg_short_video_delete_operation_request_immutable_v1",
        "trg_short_video_delete_operation_receipt_immutable_v2",
        "trg_short_video_delete_operation_no_delete_v1"
      ]) {
        assert.equal(
          Number(db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'trigger' AND name = ?").get(trigger)?.count || 0),
          1,
          `v5 same-version repair must restore ${trigger}`
        );
      }
      assert.equal(
        db.prepare("SELECT value FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").get()?.value,
        "5"
      );
    } finally {
      db.close();
    }
  } finally {
    repaired?.close();
    closeFixture(fixture);
  }
}

function verifyV5ReceiptTriggerUpgrade() {
  const fixture = createFixture({ openStore: false });
  let upgraded = null;
  try {
    const bootstrap = createShortVideoStore(storeOptions(fixture));
    bootstrap.summary();
    bootstrap.close();
    const legacyV5 = openDb(fixture.dbPath);
    try {
      legacyV5.exec(`
        DROP TRIGGER trg_short_video_delete_operation_receipt_immutable_v2;
        CREATE TRIGGER trg_short_video_delete_operation_receipt_immutable_v1
        BEFORE UPDATE OF terminal_status, result_json, finished_at ON short_video_delete_operations
        WHEN OLD.terminal_status <> ''
        BEGIN
          SELECT RAISE(ABORT, 'short video delete operation receipt is immutable');
        END;
      `);
    } finally {
      legacyV5.close();
    }

    upgraded = createShortVideoStore(storeOptions(fixture));
    upgraded.summary();
    const db = openDb(fixture.dbPath);
    try {
      assert.equal(
        db.prepare("SELECT value FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").get()?.value,
        "5"
      );
      assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE name = 'trg_short_video_delete_operation_receipt_immutable_v1'").get()?.count || 0), 0);
      assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE name = 'trg_short_video_delete_operation_receipt_immutable_v2'").get()?.count || 0), 1);
    } finally {
      db.close();
    }
  } finally {
    upgraded?.close();
    closeFixture(fixture);
  }
}

function verifyFutureProtocolFailsClosed() {
  const fixture = createFixture({ openStore: false });
  let futureStore = null;
  try {
    const bootstrap = createShortVideoStore(storeOptions(fixture));
    bootstrap.summary();
    bootstrap.close();
    const future = openDb(fixture.dbPath);
    let before;
    try {
      future.exec("DROP TRIGGER trg_short_video_delete_operation_request_immutable_v1");
      future.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('short_video_delete_protocol_version', '6')").run();
      before = future.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all();
    } finally {
      future.close();
    }

    futureStore = createShortVideoStore(storeOptions(fixture));
    assert.throws(
      () => futureStore.summary(),
      (error) => error?.code === "SHORT_VIDEO_DELETE_PROTOCOL_NEWER"
    );
    const after = openDb(fixture.dbPath);
    try {
      assert.equal(
        after.prepare("SELECT value FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").get()?.value,
        "6"
      );
      assert.deepEqual(
        after.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all(),
        before,
        "a future delete protocol must fail before any schema repair or downgrade"
      );
    } finally {
      after.close();
    }
  } finally {
    futureStore?.close();
    closeFixture(fixture);
  }
}

async function verifyV3ActiveGuardPublicationMigration(boundary, expectedMode, options = {}) {
  const fixture = createFixture({ openStore: false });
  let recovery = null;
  try {
    const videoId = `v3-${expectedMode}-active`;
    const source = writeMedia(fixture.root, `v3-${expectedMode}/active.mp4`, `v3-${expectedMode}-bytes`);
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });

    const child = spawn(process.execPath, [CHILD, fixture.dbPath, fixture.root, boundary, videoId], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    const closePromise = new Promise((resolve) => {
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    await killAtBoundary(child, boundary, closePromise);

    const interruptedJob = jobRows(fixture.dbPath)[0];
    const interruptedItem = deleteItemRows(fixture.dbPath)[0];
    assert(interruptedJob && interruptedItem, "the v3 guard migration fixture must start from a real active journal");
    assert.equal(interruptedItem.state, "isolating");
    assert.equal(interruptedItem.guard_publish_mode, expectedMode);
    assert.equal(fs.existsSync(interruptedItem.original_path), true);
    assert.equal(fs.existsSync(interruptedItem.quarantine_path), true);
    const preparedPath = fs.readdirSync(path.dirname(interruptedItem.quarantine_path))
      .map((name) => path.join(path.dirname(interruptedItem.quarantine_path), name))
      .find((name) => name.endsWith(".prepared"));
    assert(preparedPath, "the killed v3 publication fixture must retain its prepared guard");
    const publishedEntry = fs.lstatSync(interruptedItem.original_path, { bigint: true });
    const preparedEntry = fs.lstatSync(preparedPath, { bigint: true });
    assert.equal(
      String(publishedEntry.ino) === String(preparedEntry.ino),
      expectedMode === "hardlink",
      "the real filesystem relationship must match the publication mode before schema downgrade"
    );

    const v3 = openDb(fixture.dbPath);
    try {
      v3.prepare("UPDATE short_video_delete_items SET guard_identity_json = '' WHERE job_id = ?")
        .run(interruptedJob.id);
      convertCurrentProducerActionsToFaithfulV3(v3, interruptedJob.id, interruptedItem.quarantine_path);
      v3.exec("DROP TRIGGER trg_short_video_delete_request_sha256_immutable_v1");
      v3.exec("ALTER TABLE short_video_delete_jobs DROP COLUMN execution_token");
      v3.exec("ALTER TABLE short_video_delete_jobs DROP COLUMN request_sha256");
      v3.exec("ALTER TABLE short_video_delete_items DROP COLUMN guard_publish_mode");
      v3.exec("ALTER TABLE short_video_delete_items DROP COLUMN guard_publish_provenance");
      v3.exec("ALTER TABLE short_video_delete_items DROP COLUMN guard_publish_identity_json");
      v3.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('short_video_delete_protocol_version', '3')").run();
      assert.equal(schemaColumnCount(v3, "short_video_delete_jobs", "execution_token"), 0);
      assert.equal(schemaColumnCount(v3, "short_video_delete_items", "guard_publish_mode"), 0);
      assert.equal(schemaColumnCount(v3, "short_video_delete_items", "guard_publish_provenance"), 0);
      assert.equal(schemaColumnCount(v3, "short_video_delete_items", "guard_publish_identity_json"), 0);
      assert.equal(
        v3.prepare("SELECT guard_identity_json FROM short_video_delete_items WHERE job_id = ?").get(interruptedJob.id)?.guard_identity_json,
        "",
        "a faithful v3 guard-publish crash has no published identity checkpoint"
      );
    } finally {
      v3.close();
    }

    const swapper = options.swapAfterProof
      ? createFsActionSourceSwap(fixture.dbPath, "guard-published", `foreign-v3-${expectedMode}`)
      : null;
    recovery = createShortVideoStore({
      ...storeOptions(fixture),
      ...(swapper ? { deleteJobFsOps: swapper.fsOps } : {})
    });
    recovery.summary();
    const migrated = openDb(fixture.dbPath);
    try {
      const migratedItem = migrated.prepare(`
        SELECT state, guard_identity_json, guard_publish_mode, guard_publish_provenance
        FROM short_video_delete_items
        WHERE job_id = ? AND ordinal = ?
      `).get(interruptedJob.id, interruptedItem.ordinal);
      assert.equal(migratedItem?.state, "isolating");
      assert.equal(migratedItem?.guard_publish_mode, "", "v3 migration must not guess from filesystem state");
      assert.equal(migratedItem?.guard_publish_provenance, "legacy_v3");
      assert.equal(migratedItem?.guard_identity_json, "", "migration must not manufacture a v4 guard identity checkpoint");
      assert.equal(schemaColumnCount(migrated, "short_video_delete_jobs", "execution_token"), 1);
    } finally {
      migrated.close();
    }

    await recovery.recoverDeleteJobs({ jobId: interruptedJob.id });
    const recoveredJob = jobRows(fixture.dbPath)[0];
    const recoveredItem = deleteItemRows(fixture.dbPath)[0];
    if (swapper) {
      assert.equal(recoveredItem?.guard_publish_mode, expectedMode, "the v3 proof must persist its mode before capture");
      assert.equal(recoveredItem?.guard_publish_provenance, "legacy_v3");
      await assertManualFsActionSwapFence({
        fixture,
        store: recovery,
        swapper,
        expectedKind: "guard-published",
        jobId: interruptedJob.id
      });
      return;
    }
    assert.equal(
      recoveredJob?.status,
      "rolled_back",
      `v3 ${expectedMode} recovery failed: ${recoveredJob?.error_code || ""} ${recoveredJob?.error || ""}`
    );
    assert.equal(recoveredItem?.guard_publish_mode, expectedMode, "claimed recovery must CAS the proven v3 mode");
    assert.equal(recoveredItem?.guard_publish_provenance, "legacy_v3");
    assert.equal(fs.readFileSync(source, "utf8"), `v3-${expectedMode}-bytes`);
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    recovery?.close();
    closeFixture(fixture);
  }
}

async function verifyV3ActiveGuardReplacementFailures() {
  for (const replacement of ["source_identity", "prepared", "published", "quarantine", "owner_marker"]) {
    const fixture = createFixture({ openStore: false });
    let recovery = null;
    try {
      const videoId = `v3-replaced-${replacement}`;
      const source = writeMedia(fixture.root, `v3-replaced/${replacement}.mp4`, `v3-${replacement}-media`);
      const initializer = createShortVideoStore(storeOptions(fixture));
      initializer.summary();
      initializer.close();
      seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });

      const child = spawn(process.execPath, [
        CHILD,
        fixture.dbPath,
        fixture.root,
        "fallback_guard_published",
        videoId
      ], { stdio: ["ignore", "pipe", "pipe"] });
      const closePromise = new Promise((resolve) => {
        child.once("close", (code, signal) => resolve({ code, signal }));
      });
      await killAtBoundary(child, "fallback_guard_published", closePromise);

      const interruptedJob = jobRows(fixture.dbPath)[0];
      const interruptedItem = deleteItemFullRow(fixture.dbPath);
      assert(interruptedJob && interruptedItem);
      const jobDir = path.dirname(interruptedItem.quarantine_path);
      const preparedPath = fs.readdirSync(jobDir)
        .map((name) => path.join(jobDir, name))
        .find((name) => name.endsWith(".prepared"));
      assert(preparedPath);
      const markerPath = path.join(jobDir, ".owner");

      const v3 = openDb(fixture.dbPath);
      try {
        v3.prepare("UPDATE short_video_delete_items SET guard_identity_json = '' WHERE job_id = ?")
          .run(interruptedJob.id);
        convertCurrentProducerActionsToFaithfulV3(v3, interruptedJob.id, interruptedItem.quarantine_path);
        v3.exec("DROP TRIGGER trg_short_video_delete_request_sha256_immutable_v1");
        v3.exec("ALTER TABLE short_video_delete_jobs DROP COLUMN execution_token");
        v3.exec("ALTER TABLE short_video_delete_jobs DROP COLUMN request_sha256");
        v3.exec("ALTER TABLE short_video_delete_items DROP COLUMN guard_publish_mode");
        v3.exec("ALTER TABLE short_video_delete_items DROP COLUMN guard_publish_provenance");
        v3.exec("ALTER TABLE short_video_delete_items DROP COLUMN guard_publish_identity_json");
        v3.prepare("INSERT OR REPLACE INTO short_video_meta (key, value) VALUES ('short_video_delete_protocol_version', '3')").run();
        if (replacement === "source_identity") {
          const expected = JSON.parse(interruptedItem.source_identity_json);
          expected.ino = `${expected.ino}-forged`;
          v3.prepare("UPDATE short_video_delete_items SET source_identity_json = ? WHERE job_id = ?")
            .run(JSON.stringify(expected), interruptedJob.id);
        }
      } finally {
        v3.close();
      }

      if (replacement === "prepared") fs.writeFileSync(preparedPath, "forged-prepared");
      if (replacement === "published") fs.writeFileSync(interruptedItem.original_path, "forged-published");
      if (replacement === "quarantine") fs.writeFileSync(interruptedItem.quarantine_path, "forged-quarantine");
      if (replacement === "owner_marker") fs.writeFileSync(markerPath, "forged-owner-marker");
      const before = new Map([
        [interruptedItem.original_path, fs.readFileSync(interruptedItem.original_path)],
        [interruptedItem.quarantine_path, fs.readFileSync(interruptedItem.quarantine_path)],
        [preparedPath, fs.readFileSync(preparedPath)],
        [markerPath, fs.readFileSync(markerPath)]
      ]);

      recovery = createShortVideoStore(storeOptions(fixture));
      recovery.summary();
      const migrated = openDb(fixture.dbPath);
      try {
        const row = migrated.prepare(`
          SELECT guard_identity_json, guard_publish_mode, guard_publish_provenance
          FROM short_video_delete_items WHERE job_id = ?
        `).get(interruptedJob.id);
        assert.equal(row?.guard_identity_json, "");
        assert.equal(row?.guard_publish_mode, "");
        assert.equal(row?.guard_publish_provenance, "legacy_v3");
      } finally {
        migrated.close();
      }

      const status = await recovery.recoverDeleteJobs({ jobId: interruptedJob.id });
      assert.equal(status.job?.manualInterventionRequired, true, `${replacement} replacement must require manual review`);
      assert.equal(status.job?.recoverable, false);
      assert.equal(status.job?.retryable, false);
      const failedJob = jobRows(fixture.dbPath)[0];
      assert.equal(failedJob?.status, "rollback_pending");
      assert.notEqual(failedJob?.error_code, "");
      assert.equal(activeReservationCount(fixture.dbPath) > 0, true);
      for (const [targetPath, bytes] of before) {
        assert.equal(fs.existsSync(targetPath), true, `${replacement} failure must not remove ${path.basename(targetPath)}`);
        assert.deepEqual(fs.readFileSync(targetPath), bytes, `${replacement} failure must not mutate ${path.basename(targetPath)}`);
      }
    } finally {
      recovery?.close();
      closeFixture(fixture);
    }
  }
}

function schemaColumnCount(db, table, column) {
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM pragma_table_info(?) WHERE name = ?`)
    .get(table, column)?.count || 0);
}

function convertCurrentProducerActionsToFaithfulV3(db, jobId, quarantinePath) {
  // Fixture-only downgrade: remove v4 private isolate evidence so this
  // temporary state is something the real v3 producer could have left.
  // Production never removes public names through this conversion helper.
  const actions = db.prepare(`
    SELECT * FROM short_video_delete_fs_actions WHERE job_id = ? ORDER BY action_key
  `).all(jobId);
  for (const action of actions) {
    if (action.kind === "isolate-media" && action.stage === "captured") {
      const evidence = fs.lstatSync(action.evidence_path, { bigint: true });
      const quarantine = fs.lstatSync(quarantinePath, { bigint: true });
      assert.equal(String(evidence.dev), String(quarantine.dev));
      assert.equal(String(evidence.ino), String(quarantine.ino));
      fs.unlinkSync(action.evidence_path);
    }
    if (fs.existsSync(action.evidence_dir)) {
      assert.deepEqual(fs.readdirSync(action.evidence_dir), [], "v3 conversion may remove empty v4 evidence directories only");
      fs.rmdirSync(action.evidence_dir);
    }
  }
  db.exec("DROP TABLE short_video_delete_fs_actions");
}

function schemaTableCount(db, table) {
  return Number(db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(table)?.count || 0);
}

async function verifyProtocolMigrationAndTombstones() {
  const fixture = createFixture({ openStore: false });
  let store = null;
  try {
    const bootstrap = createShortVideoStore(storeOptions(fixture));
    bootstrap.summary();
    bootstrap.close();
    const videoId = "123456789012";
    const source = writeMedia(fixture.root, `migration/2026-08-13_protocol_${videoId}.mp4`, "protocol-old");
    seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });

    const stale = openDb(fixture.dbPath);
    try {
      stale.prepare("DELETE FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").run();
      stale.prepare("DELETE FROM short_video_path_references").run();
    } finally {
      stale.close();
    }

    const migrated = createShortVideoStore(storeOptions(fixture));
    migrated.summary();
    migrated.close();
    const afterMigration = openDb(fixture.dbPath);
    let schemaVersion;
    try {
      assert.equal(
        afterMigration.prepare("SELECT value FROM short_video_meta WHERE key = 'short_video_delete_protocol_version'").get()?.value,
        "5"
      );
      assert.equal(
        Number(afterMigration.prepare(`
          SELECT COUNT(*) AS count
          FROM pragma_table_info('short_video_delete_items')
          WHERE name = 'guard_publish_mode'
        `).get()?.count || 0),
        1,
        "protocol v5 must preserve the guard publication mode"
      );
      assert.equal(schemaColumnCount(afterMigration, "short_video_delete_jobs", "execution_token"), 1);
      assert.equal(Number(afterMigration.prepare("SELECT COUNT(*) AS count FROM short_video_path_references").get()?.count || 0), 1);
      assertReferenceProjectionMatches(afterMigration);
      const propertyPaths = ["source", "cover", "music", "data", "asset"]
        .map((name) => path.join(fixture.root, "projection", `${name}.bin`));
      afterMigration.prepare(`
        INSERT INTO short_videos (id, source_path, cover_path, music_path, data_path)
        VALUES ('projection-video', ?, ?, ?, ?)
      `).run(...propertyPaths.slice(0, 4));
      afterMigration.prepare(`
        INSERT INTO short_video_assets (id, video_id, asset_type, local_path)
        VALUES ('projection-asset', 'projection-video', 'poster', ?)
      `).run(propertyPaths[4]);
      assertReferenceProjectionMatches(afterMigration);
      afterMigration.prepare(`
        UPDATE short_videos
        SET source_path = ?, cover_path = ?, music_path = ?, data_path = ?
        WHERE id = 'projection-video'
      `).run(...propertyPaths.slice(0, 4).map((value) => `${value}.updated`));
      afterMigration.prepare(`
        UPDATE short_video_assets
        SET id = 'projection-asset-replaced', video_id = 'projection-video', asset_type = 'cover', local_path = ?
        WHERE id = 'projection-asset'
      `).run(`${propertyPaths[4]}.updated`);
      assertReferenceProjectionMatches(afterMigration);
      afterMigration.prepare(`
        INSERT OR REPLACE INTO short_videos (id, source_path, cover_path, music_path, data_path)
        VALUES ('projection-video', ?, ?, ?, ?)
      `).run(...propertyPaths.slice(0, 4).map((value) => `${value}.replaced`));
      assertReferenceProjectionMatches(afterMigration);
      afterMigration.prepare("DELETE FROM short_video_assets WHERE video_id = 'projection-video'").run();
      afterMigration.prepare("DELETE FROM short_videos WHERE id = 'projection-video'").run();
      assertReferenceProjectionMatches(afterMigration);
      for (const name of [
        "trg_short_video_video_tombstone_insert_v1",
        "trg_short_video_path_tombstone_video_source_insert_v1",
        "trg_short_video_path_ref_video_source_insert_v2"
      ]) {
        assert.equal(
          Number(afterMigration.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'trigger' AND name = ?").get(name)?.count || 0),
          1,
          `migration must atomically install ${name}`
        );
      }
      schemaVersion = Number(afterMigration.prepare("PRAGMA schema_version").get()?.schema_version || 0);
    } finally {
      afterMigration.close();
    }

    let physicalProbeCount = 0;
    const noProbeFs = new Proxy(fs, {
      get(target, property, receiver) {
        if (["lstatSync", "statSync", "realpathSync"].includes(String(property))) {
          return (...args) => {
            physicalProbeCount += 1;
            return Reflect.get(target, property, receiver)(...args);
          };
        }
        return Reflect.get(target, property, receiver);
      }
    });
    const second = createShortVideoStore({ ...storeOptions(fixture), deleteJobFsOps: noProbeFs });
    second.summary();
    second.close();
    assert.equal(second.deleteJobStatus().ok, true, "the same store must reopen a fresh delete owner after close");
    second.close();
    const afterSecondOpen = openDb(fixture.dbPath);
    try {
      assert.equal(Number(afterSecondOpen.prepare("PRAGMA schema_version").get()?.schema_version || 0), schemaVersion);
    } finally {
      afterSecondOpen.close();
    }
    assert.equal(physicalProbeCount, 0, "a current protocol second open must not rebuild or physically probe the reference catalog");

    store = createShortVideoStore(storeOptions(fixture));
    store.summary();
    await store.deleteVideo(videoId);
    const raw = openDb(fixture.dbPath);
    try {
      assert.throws(
        () => raw.prepare("INSERT INTO short_videos (id, source_path) VALUES (?, ?)").run(videoId, path.join(fixture.root, "new-path.mp4")),
        /video tombstone conflict/i,
        "a terminal delete must block raw reuse of the same video id at a new path"
      );
      assert.throws(
        () => raw.prepare("INSERT INTO short_videos (id, source_path) VALUES (?, ?)").run("raw-new-id", source),
        /path tombstone conflict/i,
        "a terminal delete must block raw reuse of the same path under a new id"
      );
    } finally {
      raw.close();
    }

    fs.mkdirSync(path.dirname(source), { recursive: true });
    const staged = path.join(fixture.temp.tempDir, "protocol-replacement.mp4");
    fs.writeFileSync(staged, "protocol-new-identity");
    fs.renameSync(staged, source);
    const failDb = openDb(fixture.dbPath);
    try {
      failDb.exec(`
        CREATE TRIGGER test_short_video_protocol_upsert_failure
        BEFORE INSERT ON short_videos
        WHEN NEW.id = '${videoId}'
        BEGIN
          SELECT RAISE(ABORT, 'injected official upsert failure');
        END
      `);
    } finally {
      failDb.close();
    }
    assert.throws(() => store.scan(fixture.root), /injected official upsert failure/);
    const afterFailure = openDb(fixture.dbPath);
    try {
      assert.equal(Number(afterFailure.prepare("SELECT COUNT(*) AS count FROM short_video_delete_video_tombstones WHERE video_id = ?").get(videoId)?.count || 0), 1);
      assert.equal(Number(afterFailure.prepare("SELECT COUNT(*) AS count FROM short_video_path_tombstones WHERE path_key = lower(replace(?, char(92), '/'))").get(source)?.count || 0), 1);
      afterFailure.exec("DROP TRIGGER test_short_video_protocol_upsert_failure");
    } finally {
      afterFailure.close();
    }
    const scan = store.scan(fixture.root);
    assert.equal(scan.ok, true);
    const afterSuccess = openDb(fixture.dbPath);
    try {
      assert.equal(Number(afterSuccess.prepare("SELECT COUNT(*) AS count FROM short_video_delete_video_tombstones WHERE video_id = ?").get(videoId)?.count || 0), 0);
      assert.equal(Number(afterSuccess.prepare("SELECT COUNT(*) AS count FROM short_video_path_tombstones WHERE path_key = lower(replace(?, char(92), '/'))").get(source)?.count || 0), 0);
      assert.equal(Boolean(afterSuccess.prepare("SELECT 1 FROM short_videos WHERE id = ? AND source_path = ?").get(videoId, source)), true);
    } finally {
      afterSuccess.close();
    }
  } finally {
    store?.close();
    closeFixture(fixture);
  }
}

function assertReferenceProjectionMatches(db) {
  const mismatch = Number(db.prepare(`
    WITH expected AS (
      SELECT 'short_videos' owner_table, id owner_key, id owner_video_id, 'source_path' path_column,
             trim(source_path) raw_path, lower(replace(trim(source_path), char(92), '/')) path_key
      FROM short_videos WHERE trim(source_path) <> ''
      UNION ALL SELECT 'short_videos', id, id, 'cover_path', trim(cover_path), lower(replace(trim(cover_path), char(92), '/'))
      FROM short_videos WHERE trim(cover_path) <> ''
      UNION ALL SELECT 'short_videos', id, id, 'music_path', trim(music_path), lower(replace(trim(music_path), char(92), '/'))
      FROM short_videos WHERE trim(music_path) <> ''
      UNION ALL SELECT 'short_videos', id, id, 'data_path', trim(data_path), lower(replace(trim(data_path), char(92), '/'))
      FROM short_videos WHERE trim(data_path) <> ''
      UNION ALL SELECT 'short_video_assets', id, video_id, 'local_path', trim(local_path), lower(replace(trim(local_path), char(92), '/'))
      FROM short_video_assets WHERE trim(local_path) <> ''
    )
    SELECT COUNT(*) AS count FROM (
      SELECT owner_table, owner_key, owner_video_id, path_column, raw_path, path_key FROM expected
      EXCEPT
      SELECT owner_table, owner_key, owner_video_id, path_column, raw_path, path_key FROM short_video_path_references
      UNION ALL
      SELECT owner_table, owner_key, owner_video_id, path_column, raw_path, path_key FROM short_video_path_references
      EXCEPT
      SELECT owner_table, owner_key, owner_video_id, path_column, raw_path, path_key FROM expected
    )
  `).get()?.count || 0);
  assert.equal(mismatch, 0, "the four video path slots and asset path projection must reconcile bidirectionally");
}

async function verifyAssetTransferSnapshotCas() {
  const fixture = createFixture();
  try {
    const selected = writeMedia(fixture.root, "asset-transfer/selected.mp4", "selected");
    const survivor = writeMedia(fixture.root, "asset-transfer/survivor.mp4", "survivor");
    const asset = writeMedia(fixture.root, "asset-transfer/shared.jpg", "shared-asset");
    seedVideo(fixture.dbPath, { id: "asset-transfer-selected", sourcePath: selected });
    seedVideo(fixture.dbPath, { id: "asset-transfer-survivor", sourcePath: survivor });
    seedAsset(fixture.dbPath, "asset-transfer-row", "asset-transfer-selected", asset);
    let moved = false;
    fixture.hooks.afterReferenceSnapshot = ({ phase }) => {
      if (phase !== "plan" || moved) return;
      moved = true;
      const writer = openDb(fixture.dbPath);
      try {
        writer.prepare("UPDATE short_video_assets SET video_id = ? WHERE id = ?")
          .run("asset-transfer-survivor", "asset-transfer-row");
      } finally {
        writer.close();
      }
    };
    await assert.rejects(
      () => fixture.store.deleteVideo("asset-transfer-selected"),
      (error) => error?.code === "SHORT_VIDEO_DELETE_REFERENCE_CHANGED"
    );
    assert.equal(moved, true);
    assert.equal(jobRows(fixture.dbPath).length, 0, "a stale owner snapshot must fail before journaling a delete plan");
    assert.equal(videoExists(fixture.dbPath, "asset-transfer-selected"), true);
    assert.equal(videoExists(fixture.dbPath, "asset-transfer-survivor"), true);
    assert.equal(fs.readFileSync(asset, "utf8"), "shared-asset");
    const check = openDb(fixture.dbPath);
    try {
      assert.equal(check.prepare("SELECT video_id FROM short_video_assets WHERE id = ?").get("asset-transfer-row")?.video_id, "asset-transfer-survivor");
    } finally {
      check.close();
    }
  } finally {
    closeFixture(fixture);
  }
}

async function verifyCanonicalScannerTombstoneConsumption() {
  const fixture = createFixture();
  try {
    const shortId = "12345678";
    const canonicalId = "1234567890123456789";
    const source = writeMedia(fixture.root, `canonical/2026-08-13_shared_${shortId}.mp4`, "canonical-survivor");
    const deletedMissing = path.join(fixture.root, "canonical", "deleted-short.mp4");
    seedVideo(fixture.dbPath, { id: canonicalId, sourcePath: source });
    seedVideo(fixture.dbPath, { id: shortId, sourcePath: deletedMissing });
    await fixture.store.deleteVideo(shortId);
    const before = openDb(fixture.dbPath);
    try {
      assert.equal(Number(before.prepare("SELECT COUNT(*) AS count FROM short_video_delete_video_tombstones WHERE video_id = ?").get(shortId)?.count || 0), 1);
    } finally {
      before.close();
    }

    const scan = fixture.store.scan(fixture.root);
    assert.equal(scan.ok, true);
    const after = openDb(fixture.dbPath);
    try {
      assert.equal(
        Number(after.prepare("SELECT COUNT(*) AS count FROM short_video_delete_video_tombstones WHERE video_id = ?").get(shortId)?.count || 0),
        1,
        "canonical convergence must not consume the incoming short-id tombstone when the long id is actually upserted"
      );
      assert.equal(Boolean(after.prepare("SELECT 1 FROM short_videos WHERE id = ? AND source_path = ?").get(canonicalId, source)), true);
      assert.equal(Boolean(after.prepare("SELECT 1 FROM short_videos WHERE id = ?").get(shortId)), false);
    } finally {
      after.close();
    }
  } finally {
    closeFixture(fixture);
  }
}

async function verifySuccessfulCompatibilityAndReservations() {
  const fixture = createFixture();
  try {
    const source = writeMedia(fixture.root, "one/video.mp4", "video-one");
    const asset = writeMedia(fixture.root, "one/poster.jpg", "poster-one");
    const shared = writeMedia(fixture.root, "shared/shared.mp4", "shared-video");
    const missing = path.join(fixture.root, "one", "missing.m4a");
    const outside = path.join(fixture.temp.tempDir, "outside.json");
    fs.writeFileSync(outside, "outside-sentinel");
    seedVideo(fixture.dbPath, {
      id: "video-1",
      sourcePath: source,
      coverPath: shared,
      musicPath: missing,
      dataPath: outside,
      title: "Video One"
    });
    seedVideo(fixture.dbPath, { id: "video-2", sourcePath: shared, title: "Video Two" });
    seedAsset(fixture.dbPath, "asset-1", "video-1", asset);
    const covers = createShortVideoCoverDatabase({ dbPath: fixture.coverDbPath });
    covers.put("video-1", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    covers.close();

    let duplicateConflict = null;
    let lateWriterConflict = null;
    let cleanupWriterConflict = null;
    fixture.hooks.afterPlanPersisted = async () => {
      const competing = createShortVideoStore(storeOptions(fixture));
      try {
        await competing.deleteVideo("video-1");
      } catch (error) {
        duplicateConflict = error;
      } finally {
        competing.close();
      }
    };
    fixture.hooks.afterItemIsolated = ({ ordinal }) => {
      if (ordinal !== 0) return;
      const writer = openDb(fixture.dbPath);
      try {
        writer.prepare("INSERT INTO short_videos (id, source_path) VALUES (?, ?)").run("late-video", source);
      } catch (error) {
        lateWriterConflict = error;
      } finally {
        writer.close();
      }
    };
    fixture.hooks.beforeQuarantineCleanup = ({ ordinal }) => {
      if (ordinal !== 0 || cleanupWriterConflict) return;
      const writer = openDb(fixture.dbPath);
      try {
        writer.exec("PRAGMA busy_timeout = 0");
        writer.prepare("INSERT INTO short_videos (id, source_path) VALUES (?, ?)").run("cleanup-writer", source);
      } catch (error) {
        cleanupWriterConflict = error;
      } finally {
        writer.close();
      }
    };

    const result = await fixture.store.deleteVideo("video-1");
    assertLegacyDeleteResultFields(result);
    assert.equal(result.ok, true);
    assert.equal(result.id, "video-1");
    assert.deepEqual(result.ids, ["video-1"]);
    assert.equal(result.count, 1);
    assert.equal(result.scope, "single");
    assert.equal(result.accepted, true);
    assert.equal(result.pending, false);
    assert.equal(result.status, "completed");
    assert.equal(result.logicalDeleteCommitted, true);
    assert.equal(result.physicalCleanupComplete, true);
    assert.equal(result.cleanupPendingFiles, 0);
    assert.equal(result.deletedStoredCovers, 1, "post-commit recovery lane must clean the separate cover store");
    assert.deepEqual([...result.deletedFiles].sort(), [relative(fixture.root, asset), relative(fixture.root, source)].sort());
    assert.deepEqual(result.missingFiles, [relative(fixture.root, missing)]);
    assert(result.skippedFiles.some((entry) => entry.path === relative(fixture.root, shared) && /其他短视频/.test(entry.reason)));
    assert(result.skippedFiles.some((entry) => entry.path === outside && /不在短视频目录/.test(entry.reason)));
    assert.equal(duplicateConflict?.statusCode, 409, "the active video reservation must reject a duplicate request");
    assert.match(String(lateWriterConflict?.message || ""), /reservation conflict|path tombstone conflict/i, "the path trigger or durable tombstone must reject a late writer");
    assert.match(
      String(cleanupWriterConflict?.message || ""),
      /path tombstone conflict/i,
      "the durable exact-path tombstone must reject a raw writer after logical commit"
    );
    assert.equal(videoExists(fixture.dbPath, "cleanup-writer"), false);
    assert.equal(videoExists(fixture.dbPath, "video-1"), false);
    assert.equal(videoExists(fixture.dbPath, "video-2"), true);
    assert.equal(fs.existsSync(source), false);
    assert.equal(fs.existsSync(asset), false);
    assert.equal(fs.readFileSync(shared, "utf8"), "shared-video");
    assert.equal(fs.readFileSync(outside, "utf8"), "outside-sentinel");
    assert.equal(fsActionCount(fixture.dbPath), 0, "a successful terminal delete must not retain action rows");
    const coverCheck = createShortVideoCoverDatabase({ dbPath: fixture.coverDbPath });
    assert.equal(coverCheck.has("video-1"), false);
    coverCheck.close();
    assertNoQuarantine(fixture.root);
    await assert.rejects(() => fixture.store.deleteVideo("video-1"), (error) => error?.statusCode === 404);

    const retained = writeMedia(fixture.root, "retained/retained.mp4", "retained");
    seedVideo(fixture.dbPath, { id: "retained", sourcePath: retained });
    const retainedResult = await fixture.store.deleteVideo("retained", { deleteFiles: false });
    assert.deepEqual(Object.keys(retainedResult), SUCCESS_KEYS);
    assert.equal(fs.readFileSync(retained, "utf8"), "retained", "deleteFiles=false must not create or move file state");
    assert.deepEqual(retainedResult.deletedFiles, []);
    assert.deepEqual(retainedResult.missingFiles, []);
    assert.deepEqual(retainedResult.skippedFiles, []);

    const fourth = writeMedia(fixture.root, "shared/fourth.mp4", "fourth");
    seedVideo(fixture.dbPath, { id: "video-4", sourcePath: fourth, coverPath: shared });
    const batch = await fixture.store.deleteVideos(["video-2", "video-4", "video-2"]);
    assert.equal(batch.scope, "batch");
    assert.equal(batch.count, 2);
    assert.equal(batch.deletedFiles.filter((entry) => entry === relative(fixture.root, shared)).length, 1, "a shared path selected by the same batch must be isolated once");
    assert.equal(fs.existsSync(shared), false);

    const groupDir = path.join(fixture.root, "group");
    const groupOne = writeMedia(fixture.root, "group/one.mp4", "group-one");
    const groupTwo = writeMedia(fixture.root, "group/two.mp4", "group-two");
    seedVideo(fixture.dbPath, { id: "group-1", sourcePath: groupOne });
    seedVideo(fixture.dbPath, { id: "group-2", sourcePath: groupTwo });
    const group = await fixture.store.deleteVideoGroup("group-1");
    assert.equal(group.scope, "group");
    assert.equal(group.count, 2);
    assert.equal(group.groupDir, relative(fixture.root, groupDir));
    assert.equal(fsActionCount(fixture.dbPath), 0, "all normal terminal lanes must reconcile action rows");
    assertNoQuarantine(fixture.root);
  } finally {
    closeFixture(fixture);
  }
}

async function verifyBatchMissingIdsFailAtomically() {
  for (const testCase of [
    { ids: ["stale-video", "valid-video"], deleteFiles: true, label: "missing-first" },
    { ids: ["valid-video", "stale-video"], deleteFiles: false, label: "valid-first-logical-only" }
  ]) {
    const fixture = createFixture();
    try {
      const source = writeMedia(fixture.root, `${testCase.label}/valid.mp4`, `${testCase.label}-bytes`);
      seedVideo(fixture.dbPath, { id: "valid-video", sourcePath: source, title: "Valid Video" });
      const covers = createShortVideoCoverDatabase({ dbPath: fixture.coverDbPath });
      covers.put("valid-video", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      covers.close();

      await assert.rejects(
        () => fixture.store.deleteVideos(testCase.ids, { deleteFiles: testCase.deleteFiles }),
        (error) => error?.statusCode === 409
          && error?.code === "SHORT_VIDEO_DELETE_BATCH_INCOMPLETE"
          && /失效/.test(String(error?.message || ""))
      );

      assert.equal(videoExists(fixture.dbPath, "valid-video"), true, `${testCase.label}: valid DB row must remain`);
      assert.equal(fixture.store.videoDetail("valid-video")?.video?.id, "valid-video", `${testCase.label}: valid public model must remain`);
      assert.equal(fs.readFileSync(source, "utf8"), `${testCase.label}-bytes`, `${testCase.label}: valid file must remain byte-exact`);
      const db = openDb(fixture.dbPath);
      try {
        for (const table of [
          "short_video_delete_jobs",
          "short_video_delete_reservations",
          "short_video_path_tombstones",
          "short_video_delete_video_tombstones"
        ]) {
          assert.equal(
            Number(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count || 0),
            0,
            `${testCase.label}: incomplete batch must not create ${table} side effects`
          );
        }
      } finally {
        db.close();
      }
      const coverCheck = createShortVideoCoverDatabase({ dbPath: fixture.coverDbPath });
      assert.equal(coverCheck.has("valid-video"), true, `${testCase.label}: valid stored cover must remain`);
      coverCheck.close();
      assertNoQuarantine(fixture.root);
    } finally {
      closeFixture(fixture);
    }
  }
}

async function verifyRollbackAndCleanupRecovery() {
  const rollback = createFixture();
  try {
    const source = writeMedia(rollback.root, "rollback/video.mp4", "rollback-video");
    const cover = writeMedia(rollback.root, "rollback/cover.jpg", "rollback-cover");
    seedVideo(rollback.dbPath, { id: "rollback", sourcePath: source, coverPath: cover });
    rollback.hooks.afterItemIsolated = ({ ordinal }) => {
      if (ordinal === 0) throw Object.assign(new Error("injected isolate failure"), { code: "EACCES" });
    };
    await assert.rejects(() => rollback.store.deleteVideo("rollback"), /删除本地文件失败/);
    assert.equal(videoExists(rollback.dbPath, "rollback"), true);
    assert.equal(fs.readFileSync(source, "utf8"), "rollback-video");
    assert.equal(fs.readFileSync(cover, "utf8"), "rollback-cover");
    assert.equal(jobRows(rollback.dbPath)[0]?.status, "rolled_back");
    assertNoActiveReservations(rollback.dbPath);
    assertNoQuarantine(rollback.root);
  } finally {
    closeFixture(rollback);
  }

  const occupied = createFixture();
  try {
    const source = writeMedia(occupied.root, "occupied/video.mp4", "original-video");
    seedVideo(occupied.dbPath, { id: "occupied", sourcePath: source });
    occupied.hooks.afterItemIsolated = () => {
      fs.unlinkSync(source);
      fs.writeFileSync(source, "foreign-replacement");
      throw new Error("injected occupied rollback target");
    };
    await assert.rejects(() => occupied.store.deleteVideo("occupied"));
    assert.equal(videoExists(occupied.dbPath, "occupied"), true);
    assert.equal(fs.readFileSync(source, "utf8"), "foreign-replacement", "rollback must preserve a replacement at the original path");
    const occupiedJob = jobRows(occupied.dbPath)[0];
    assert.equal(occupiedJob?.status, "rollback_pending");
    const automatic = await occupied.store.recoverDeleteJobs();
    assert.equal(automatic.jobs.find((job) => job.id === occupiedJob.id)?.manualInterventionRequired, true);
    assert.equal(fs.readFileSync(source, "utf8"), "foreign-replacement", "automatic recovery must not touch a manual-intervention replacement");
    fs.unlinkSync(source);
    occupied.hooks.afterItemIsolated = null;
    await occupied.store.recoverDeleteJobs({ jobId: occupiedJob.id });
    assert.equal(fs.readFileSync(source, "utf8"), "original-video");
    assert.equal(jobRows(occupied.dbPath)[0]?.status, "rolled_back");
    assertNoActiveReservations(occupied.dbPath);
  } finally {
    closeFixture(occupied);
  }

  const cleanup = createFixture();
  try {
    const source = writeMedia(cleanup.root, "cleanup/video.mp4", "cleanup-video");
    seedVideo(cleanup.dbPath, { id: "cleanup", sourcePath: source });
    let failCleanup = true;
    cleanup.hooks.beforeQuarantineCleanup = () => {
      if (failCleanup) throw Object.assign(new Error(`injected cleanup failure at ${source}`), { code: "EBUSY" });
    };
    const result = await cleanup.store.deleteVideo("cleanup");
    assertLegacyDeleteResultFields(result);
    assert.equal(result.ok, true);
    assert.equal(result.accepted, true);
    assert.equal(result.pending, true);
    assert.equal(result.status, "cleanup_pending");
    assert.equal(result.logicalDeleteCommitted, true);
    assert.equal(result.physicalCleanupComplete, false);
    assert.equal(result.cleanupPendingFiles, 1);
    assert.deepEqual(result.deletedFiles, [], "pending cleanup must not report planned paths as physically deleted");
    assert.equal(videoExists(cleanup.dbPath, "cleanup"), false);
    const pending = cleanup.store.deleteJobStatus();
    assert.equal(pending.cleanupPending, 1);
    assert.equal(pending.jobs[0]?.manualInterventionRequired, false);
    assert.equal(pending.jobs[0]?.recoverable, true);
    assert.equal(pending.jobs[0]?.retryable, true);
    assert.doesNotMatch(JSON.stringify(pending), new RegExp(escapeRegExp(cleanup.temp.tempDir), "i"), "delete status must not disclose absolute paths");
    assert.equal(activeReservationCount(cleanup.dbPath) > 0, true, "cleanup_pending must keep its durable reservations");
    failCleanup = false;
    await cleanup.store.recoverDeleteJobs();
    assert.equal(cleanup.store.deleteJobStatus().cleanupPending, 0);
    assert.equal(jobRows(cleanup.dbPath)[0]?.status, "completed");
    assertNoActiveReservations(cleanup.dbPath);
    assert.equal(fs.existsSync(source), false);
    assertNoQuarantine(cleanup.root);
  } finally {
    closeFixture(cleanup);
  }

  const unknownCleanup = createFixture();
  try {
    const source = writeMedia(unknownCleanup.root, "unknown-cleanup/video.mp4", "unknown-cleanup-video");
    seedVideo(unknownCleanup.dbPath, { id: "unknown-cleanup", sourcePath: source });
    unknownCleanup.hooks.beforeQuarantineCleanup = () => {
      throw new Error("injected unknown cleanup failure");
    };
    const result = await unknownCleanup.store.deleteVideo("unknown-cleanup");
    assert.equal(result.status, "cleanup_pending");
    const pending = unknownCleanup.store.deleteJobStatus();
    const job = pending.jobs.find((entry) => entry.id === result.jobId);
    assert.equal(job?.errorCode, "SHORT_VIDEO_DELETE_FAILED");
    assert.equal(job?.manualInterventionRequired, true);
    assert.equal(job?.recoverable, false);
    assert.equal(job?.retryable, false);
    unknownCleanup.hooks.beforeQuarantineCleanup = null;
    await unknownCleanup.store.recoverDeleteJobs();
    assert.equal(jobRows(unknownCleanup.dbPath)[0]?.status, "cleanup_pending", "automatic recovery must skip an unknown program error");
    await unknownCleanup.store.recoverDeleteJobs({ jobId: result.jobId });
    assert.equal(jobRows(unknownCleanup.dbPath)[0]?.status, "completed");
    assertNoActiveReservations(unknownCleanup.dbPath);
    assertNoQuarantine(unknownCleanup.root);
  } finally {
    closeFixture(unknownCleanup);
  }
}

async function verifyConcurrentExplicitRecovery(stopWhileQueued) {
  const fixture = createFixture();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const tasks = [];
  try {
    const firstPath = writeMedia(fixture.root, "queued-recovery-a/video.mp4", "first fixture");
    const secondPath = writeMedia(fixture.root, "queued-recovery-b/video.mp4", "second fixture");
    seedVideo(fixture.dbPath, { id: "queued-recovery-a", sourcePath: firstPath });
    seedVideo(fixture.dbPath, { id: "queued-recovery-b", sourcePath: secondPath });
    fixture.hooks.beforeQuarantineCleanup = () => { throw Object.assign(new Error("fixture cleanup busy"), { code: "EBUSY" }); };
    const first = await fixture.store.deleteVideo("queued-recovery-a");
    const second = await fixture.store.deleteVideo("queued-recovery-b");
    assert.equal(first.status, "cleanup_pending");
    assert.equal(second.status, "cleanup_pending");
    const secondItem = deleteItemRows(fixture.dbPath).find(({ original_path }) => original_path === secondPath);
    fixture.hooks.beforeQuarantineCleanup = null;
    const claims = [];
    fixture.hooks.afterRecoveryClaim = ({ jobId }) => {
      claims.push(jobId);
      if (jobId === first.jobId) { entered.resolve(); return release.promise; }
    };

    async function recoverSecondThroughRoute() {
      const response = {};
      await routeShortVideoApi({ method: "POST" }, response, new URL("http://fixture/api/short-videos/delete-jobs"), {
        shortVideoStore: fixture.store, requireLocalAdmin: () => true, readJsonBody: async () => ({ jobId: second.jobId }),
        sendJson(res, status, payload) { Object.assign(res, { status, payload }); }
      });
      return response;
    }

    tasks.push(fixture.store.recoverDeleteJobs({ jobId: first.jobId }));
    await entered.promise;
    tasks.push(recoverSecondThroughRoute(), recoverSecondThroughRoute());
    const outcomes = Promise.allSettled(tasks);
    let receiptTimer;
    const receipts = await Promise.race([
      Promise.all(tasks.slice(1)),
      new Promise((_, reject) => { receiptTimer = setTimeout(() => reject(new Error("queued recovery did not acknowledge promptly")), 3000); })
    ]).finally(() => clearTimeout(receiptTimer));
    for (const receipt of receipts) {
      assert.equal(receipt.status, 202, "queued retries acknowledge before the previous claim is released");
      assert.equal(receipt.payload.job.status, "cleanup_pending");
    }
    const duringRecovery = await fixture.store.recoverDeleteJobs();
    assert.equal(duringRecovery.cleanupPending, 2, "overlapping background recovery reports current status without a second sweep");
    assert.deepEqual(claims, [first.jobId], "the second physical recovery must wait for the first");
    assert.equal(fs.readFileSync(secondItem.quarantine_path, "utf8"), "second fixture");

    if (stopWhileQueued) {
      const draining = fixture.store.beginClose();
      release.resolve();
      await draining;
      assert.deepEqual(claims, [first.jobId]);
      assert.equal(fs.readFileSync(secondItem.quarantine_path, "utf8"), "second fixture");
      assert.equal(fixture.store.close(), true);
      fixture.store.summary();
      const resumed = fixture.store.recoverDeleteJobs();
      const [stopped] = await outcomes;
      assert.equal(stopped.status, "rejected");
      assert.equal(stopped.reason.code, "SHORT_VIDEO_DELETE_SERVICE_CLOSING", "an old recovery pass must not read a closed database after reopen");
      assert.equal((await resumed).cleanupPending, 0, "a new sweep must run even if the old queue is still clearing");
    } else {
      release.resolve();
      assert.equal((await tasks[0]).job.status, "completed");
      const deadline = Date.now() + 3000;
      const readSecondJob = () => fixture.store.deleteJobStatus({ jobId: second.jobId }).job;
      while (readSecondJob().status !== "completed" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(readSecondJob().status, "completed", "the accepted queued job must finish without another POST");
    }
    assert.deepEqual(claims, [first.jobId, second.jobId], "same-ID retries must share one cleanup");
    assert.equal(fs.existsSync(secondItem.quarantine_path), false);
    assertNoActiveReservations(fixture.dbPath);
  } finally {
    release.resolve();
    await Promise.allSettled(tasks);
    closeFixture(fixture);
  }
}

async function verifyPathEscapeAndBusyFailure() {
  const escapeFixture = createFixture();
  try {
    const outsideDir = path.join(escapeFixture.temp.tempDir, "outside-target");
    fs.mkdirSync(outsideDir);
    const sentinel = path.join(outsideDir, "sentinel.mp4");
    fs.writeFileSync(sentinel, "outside-sentinel");
    const link = path.join(escapeFixture.root, "escape-link");
    fs.symlinkSync(outsideDir, link, process.platform === "win32" ? "junction" : "dir");
    const escapedPath = path.join(link, "sentinel.mp4");
    seedVideo(escapeFixture.dbPath, { id: "escape", sourcePath: escapedPath });
    await assert.rejects(
      () => escapeFixture.store.deleteVideo("escape"),
      (error) => error?.code === "SHORT_VIDEO_DELETE_PATH_ESCAPE",
      "a junction that leaves the configured root must fail before a durable file mutation"
    );
    assert.equal(fs.readFileSync(sentinel, "utf8"), "outside-sentinel");
    assert.equal(videoExists(escapeFixture.dbPath, "escape"), true);
    assert.equal(jobRows(escapeFixture.dbPath).length, 0);
  } finally {
    closeFixture(escapeFixture);
  }

  const busy = createFixture({ busyTimeoutMs: 30 });
  try {
    const source = writeMedia(busy.root, "busy/video.mp4", "busy-video");
    seedVideo(busy.dbPath, { id: "busy", sourcePath: source });
    const locker = openDb(busy.dbPath);
    locker.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
    try {
      await assert.rejects(
        () => busy.store.deleteVideo("busy"),
        (error) => error?.statusCode === 503 && error?.code === "SHORT_VIDEO_DELETE_BUSY"
      );
    } finally {
      locker.exec("ROLLBACK");
      locker.close();
    }
    assert.equal(fs.readFileSync(source, "utf8"), "busy-video");
    assert.equal(videoExists(busy.dbPath, "busy"), true);
    assert.equal(jobRows(busy.dbPath).length, 0, "SQLITE_BUSY before plan commit must leave no journal or filesystem mutation");
  } finally {
    closeFixture(busy);
  }
}

async function verifyInPlaceOverwriteFailsClosed() {
  const fixture = createFixture();
  try {
    const source = writeMedia(fixture.root, "overwrite/video.mp4", Buffer.alloc(256 * 1024, 0x41));
    const fixedTime = new Date("2024-01-02T03:04:05.000Z");
    fs.utimesSync(source, fixedTime, fixedTime);
    seedVideo(fixture.dbPath, { id: "overwrite", sourcePath: source });
    const originalIdentity = fs.lstatSync(source, { bigint: true });
    const replacement = Buffer.alloc(4096, 0x42);
    fixture.hooks.afterPlanPersisted = () => {
      const handle = fs.openSync(source, "r+");
      try {
        fs.writeSync(handle, replacement, 0, replacement.length, 96 * 1024);
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
      fs.utimesSync(source, fixedTime, fixedTime);
      const replacedIdentity = fs.lstatSync(source, { bigint: true });
      assert.equal(replacedIdentity.dev, originalIdentity.dev);
      assert.equal(replacedIdentity.ino, originalIdentity.ino);
      assert.equal(replacedIdentity.size, originalIdentity.size);
      assert.equal(replacedIdentity.mtimeNs, originalIdentity.mtimeNs, "the fixture must restore mtime so metadata-only checks cannot make it pass");
    };

    await assert.rejects(
      () => fixture.store.deleteVideo("overwrite"),
      (error) => error?.code === "SHORT_VIDEO_DELETE_FILE_REPLACED"
    );
    assert.equal(videoExists(fixture.dbPath, "overwrite"), true);
    const preserved = fs.readFileSync(source);
    assert.deepEqual(preserved.subarray(96 * 1024, 100 * 1024), replacement, "fail-closed recovery must preserve the in-place replacement");
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
    assert.equal(activeReservationCount(fixture.dbPath), 0, "a source changed before isolation must not remain permanently reserved");
    assertNoQuarantine(fixture.root);

    const retry = await fixture.store.recoverDeleteJobs();
    assert.equal(retry.rollbackPending, 0);
    assert.deepEqual(fs.readFileSync(source).subarray(96 * 1024, 100 * 1024), replacement);

    fixture.hooks.afterPlanPersisted = () => {
      throw Object.assign(new Error("stop after retry plan"), { code: "EACCES" });
    };
    await assert.rejects(() => fixture.store.deleteVideo("overwrite"), /删除本地文件失败/);
    assert.equal(jobRows(fixture.dbPath).length, 2, "the replacement must be eligible for a fresh durable delete plan");
    assert(jobRows(fixture.dbPath).every((row) => row.status === "rolled_back"));
    assertNoActiveReservations(fixture.dbPath);
    assert.deepEqual(fs.readFileSync(source).subarray(96 * 1024, 100 * 1024), replacement);
  } finally {
    closeFixture(fixture);
  }

  const untouched = createFixture();
  try {
    const source = writeMedia(untouched.root, "planned-missing/video.mp4", "planned-missing");
    seedVideo(untouched.dbPath, { id: "planned-missing", sourcePath: source });
    untouched.hooks.afterPlanPersisted = () => fs.unlinkSync(source);
    await assert.rejects(() => untouched.store.deleteVideo("planned-missing"));
    assert.equal(videoExists(untouched.dbPath, "planned-missing"), true);
    assert.equal(jobRows(untouched.dbPath)[0]?.status, "rolled_back", "a never-isolated external disappearance must converge without claiming a restore");
    assertNoActiveReservations(untouched.dbPath);
  } finally {
    closeFixture(untouched);
  }
}

async function verifyGuardNoClobberAndExclusiveFallback() {
  const race = createFixture();
  try {
    const source = writeMedia(race.root, "guard-race/video.mp4", "guard-original");
    seedVideo(race.dbPath, { id: "guard-race", sourcePath: source });
    race.hooks.beforeGuardPublish = () => {
      fs.writeFileSync(source, "guard-race-replacement", { flag: "wx" });
    };
    await assert.rejects(
      () => race.store.deleteVideo("guard-race"),
      (error) => [
        "SHORT_VIDEO_DELETE_GUARD_NO_CLOBBER",
        "SHORT_VIDEO_DELETE_GUARD_REPLACED",
        "SHORT_VIDEO_DELETE_RECOVERY_REQUIRED"
      ].includes(error?.code)
    );
    assert.equal(fs.readFileSync(source, "utf8"), "guard-race-replacement", "guard publication must never replace a newly-created destination");
    assert.equal(videoExists(race.dbPath, "guard-race"), true);
    const raceJob = jobRows(race.dbPath)[0];
    assert.equal(raceJob?.status, "rollback_pending");
    fs.unlinkSync(source);
    race.hooks.beforeGuardPublish = null;
    await race.store.recoverDeleteJobs({ jobId: raceJob.id });
    assert.equal(fs.readFileSync(source, "utf8"), "guard-original");
    assert.equal(jobRows(race.dbPath)[0]?.status, "rolled_back");
  } finally {
    closeFixture(race);
  }

  const fallback = createFixture({ openStore: false });
  let fallbackStore = null;
  try {
    const unsupportedLinks = new Proxy(fs, {
      get(target, property, receiver) {
        if (property === "linkSync") {
          return (sourcePath, targetPath) => {
            if (String(sourcePath).endsWith(".prepared")) {
              throw Object.assign(new Error("links unsupported"), { code: "EPERM" });
            }
            return fs.linkSync(sourcePath, targetPath);
          };
        }
        return Reflect.get(target, property, receiver);
      }
    });
    fallbackStore = createShortVideoStore({ ...storeOptions(fallback), deleteJobFsOps: unsupportedLinks });
    fallbackStore.summary();
    const source = writeMedia(fallback.root, "guard-fallback/video.mp4", "guard-fallback");
    seedVideo(fallback.dbPath, { id: "guard-fallback", sourcePath: source });
    const result = await fallbackStore.deleteVideo("guard-fallback");
    assert.equal(result.status, "completed");
    assert.equal(fs.existsSync(source), false, "exclusive-create fallback must complete without hardlink support");
    assertNoQuarantine(fallback.root);
  } finally {
    fallbackStore?.close();
    closeFixture(fallback);
  }
}

async function verifyPublishedGuardTempCleanupRecovery() {
  const fixture = createFixture({ openStore: false });
  let source = "";
  let injected = false;
  fixture.hooks.afterFsActionSystemCall = ({ kind, boundary }) => {
    if (!injected && kind === "guard-prepared-publish" && boundary === "captured") {
      injected = true;
      throw Object.assign(new Error("injected guard temp capture interruption"), { code: "EACCES" });
    }
  };
  try {
    fixture.store = createShortVideoStore(storeOptions(fixture));
    fixture.store.summary();
    source = writeMedia(fixture.root, "guard-published/video.mp4", "guard-published-original");
    seedVideo(fixture.dbPath, { id: "guard-published", sourcePath: source });

    await assert.rejects(
      () => fixture.store.deleteVideo("guard-published"),
      (error) => error?.code === "SHORT_VIDEO_DELETE_GUARD_TEMP_CLEANUP"
    );
    assert.equal(injected, true, "the fixture must interrupt after the hardlink guard is published");
    assert.equal(videoExists(fixture.dbPath, "guard-published"), true);
    assert.equal(fs.readFileSync(source, "utf8"), "guard-published-original");
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);

    await fixture.store.recoverDeleteJobs();
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back", "published guard recovery must be idempotent");
    assert.equal(fs.readFileSync(source, "utf8"), "guard-published-original");
  } finally {
    closeFixture(fixture);
  }
}

async function verifyUnsupportedIsolateLinkRollsBackCleanly() {
  const fixture = createFixture({ openStore: false });
  const unsupportedLinks = new Proxy(fs, {
    get(target, property, receiver) {
      if (property === "linkSync") {
        return () => { throw Object.assign(new Error("hardlinks unsupported"), { code: "ENOTSUP" }); };
      }
      return Reflect.get(target, property, receiver);
    }
  });
  try {
    fixture.store = createShortVideoStore({ ...storeOptions(fixture), deleteJobFsOps: unsupportedLinks });
    fixture.store.summary();
    const source = writeMedia(fixture.root, "unsupported-isolate/video.mp4", "unsupported-isolate-original");
    seedVideo(fixture.dbPath, { id: "unsupported-isolate", sourcePath: source });
    await assert.rejects(
      () => fixture.store.deleteVideo("unsupported-isolate"),
      (error) => error?.code === "SHORT_VIDEO_DELETE_ISOLATE_NO_REPLACE_UNAVAILABLE"
    );
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
    assert.equal(fs.readFileSync(source, "utf8"), "unsupported-isolate-original");
    assert.equal(fsActionCount(fixture.dbPath), 0, "unsupported isolate must cancel and remove its action row");
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    closeFixture(fixture);
  }
}

async function verifyUnsupportedIsolateRestartRecovery() {
  const fixture = createFixture({ openStore: false });
  let recovery = null;
  try {
    const videoId = "unsupported-isolate-restart";
    const source = writeMedia(
      fixture.root,
      "unsupported-isolate-restart/video.mp4",
      "unsupported-isolate-restart-original"
    );
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });
    const child = spawn(process.execPath, [
      CHILD,
      fixture.dbPath,
      fixture.root,
      "unsupported_isolate_pending_restart",
      videoId
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const closePromise = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
    await killAtBoundary(child, "unsupported_isolate_pending_restart", closePromise);

    const interruptedJob = jobRows(fixture.dbPath)[0];
    const interruptedItem = deleteItemRows(fixture.dbPath)[0];
    assert.equal(interruptedJob?.status, "rollback_pending");
    assert.equal(interruptedJob?.error_code, "SHORT_VIDEO_DELETE_ISOLATE_NO_REPLACE_UNAVAILABLE");
    assert.equal(interruptedItem?.state, "planned", "the cancelled isolate intent must be reset before restart");
    assert.equal(fsActionCount(fixture.dbPath), 0, "the cancelled action must be removed before restart");
    assert.equal(fs.readFileSync(source, "utf8"), "unsupported-isolate-restart-original");
    assert.equal(activeReservationCount(fixture.dbPath) > 0, true, "the interrupted pending job must remain fenced");

    recovery = createShortVideoStore(storeOptions(fixture));
    const automatic = await recovery.recoverDeleteJobs();
    const recoveredPublic = automatic.jobs.find((job) => job.id === interruptedJob.id);
    assert.equal(recoveredPublic, undefined, "automatic recovery must remove the job from the pending list");
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
    assert.equal(fs.readFileSync(source, "utf8"), "unsupported-isolate-restart-original");
    assert.equal(fsActionCount(fixture.dbPath), 0);
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    recovery?.close();
    closeFixture(fixture);
  }
}

async function verifyMediaIntentSwapCrashFailsClosed(kind, boundary) {
  const fixture = createFixture({ openStore: false });
  let recovery = null;
  try {
    const first = writeMedia(fixture.root, `${boundary}/first.mp4`, `${boundary}-first`);
    const second = writeMedia(fixture.root, `${boundary}/second.mp4`, `${boundary}-second`);
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: `${boundary}-1`, sourcePath: first });
    seedVideo(fixture.dbPath, { id: `${boundary}-2`, sourcePath: second });

    const child = spawn(process.execPath, [
      CHILD,
      fixture.dbPath,
      fixture.root,
      boundary,
      `${boundary}-1`,
      `${boundary}-2`
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const closePromise = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
    await killAtBoundary(child, boundary, closePromise);

    const job = jobRows(fixture.dbPath)[0];
    const action = fsActionRows(fixture.dbPath).find((row) => row.kind === kind);
    assert(job && action, `${kind} crash must retain its durable job and action`);
    assert.equal(action.stage, "intent", `${kind} crash must precede the captured checkpoint`);
    const backupPath = `${action.source_path}.fixture-owned-pre-proof`;
    assert.equal(fs.existsSync(action.source_path), false);
    assert.equal(fs.existsSync(action.target_path), true);
    assert.equal(fs.existsSync(action.evidence_path), true);
    assert.equal(fs.existsSync(backupPath), true);
    assert.equal(fs.readFileSync(action.evidence_path, "utf8"), `${boundary}-foreign`);
    assert.equal(fs.readFileSync(action.target_path, "utf8"), `${boundary}-first`);
    assert.equal(fs.readFileSync(backupPath, "utf8"), `${boundary}-first`);
    assert.equal(fs.readFileSync(second, "utf8"), `${boundary}-second`, "later planned items must remain untouched");

    const fileState = snapshotFileStates([
      action.source_path,
      action.target_path,
      action.evidence_path,
      backupPath,
      first,
      second
    ]);
    const itemState = deleteItemAllRows(fixture.dbPath);
    const reservations = activeReservationCount(fixture.dbPath);
    assert.equal(reservations > 0, true);

    recovery = createShortVideoStore(storeOptions(fixture));
    const firstRecovery = await recovery.recoverDeleteJobs({ jobId: job.id });
    assert.equal(firstRecovery.job?.pending, true);
    assert.equal(firstRecovery.job?.manualInterventionRequired, true);
    assert.equal(firstRecovery.job?.recoverable, false);
    assert.equal(firstRecovery.job?.retryable, false);
    const failedAction = fsActionRows(fixture.dbPath).find((row) => row.kind === kind);
    assert.equal(failedAction?.stage, "manual");
    assert.match(failedAction?.error || "", /media intent paths cannot be safely reconciled/);
    assert.deepEqual(deleteItemAllRows(fixture.dbPath), itemState, "initial reconciliation must not advance any item");
    assert.equal(activeReservationCount(fixture.dbPath), reservations);
    assert.deepEqual(snapshotFileStates([...fileState.keys()]), fileState);

    await recovery.recoverDeleteJobs({ jobId: job.id });
    assert.deepEqual(deleteItemAllRows(fixture.dbPath), itemState, "manual recovery must remain a hard fence");
    assert.equal(activeReservationCount(fixture.dbPath), reservations);
    assert.deepEqual(snapshotFileStates([...fileState.keys()]), fileState);
  } finally {
    recovery?.close();
    closeFixture(fixture);
  }
}

async function verifyAmbiguousMediaIntentCombinationsFailClosed() {
  for (const mutation of ["target_missing", "target_swapped", "source_repopulated", "evidence_missing"]) {
    const boundary = "fs_isolate_media_captured";
    const fixture = createFixture({ openStore: false });
    let recovery = null;
    try {
      const videoId = `ambiguous-intent-${mutation}`;
      const source = writeMedia(fixture.root, `ambiguous/${mutation}.mp4`, `owned-${mutation}`);
      const initializer = createShortVideoStore(storeOptions(fixture));
      initializer.summary();
      initializer.close();
      seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });
      const child = spawn(process.execPath, [CHILD, fixture.dbPath, fixture.root, boundary, videoId], {
        stdio: ["ignore", "pipe", "pipe"]
      });
      const closePromise = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
      await killAtBoundary(child, boundary, closePromise);
      const job = jobRows(fixture.dbPath)[0];
      const action = fsActionRows(fixture.dbPath).find((row) => row.kind === "isolate-media");
      assert(job && action);
      assert.equal(action.stage, "intent");
      if (mutation === "target_missing") {
        fs.renameSync(action.target_path, `${action.target_path}.fixture-retained`);
      } else if (mutation === "target_swapped") {
        fs.renameSync(action.target_path, `${action.target_path}.fixture-retained`);
        fs.writeFileSync(action.target_path, "foreign-target", { flag: "wx" });
      } else if (mutation === "source_repopulated") {
        fs.writeFileSync(action.source_path, "foreign-source", { flag: "wx" });
      } else if (mutation === "evidence_missing") {
        fs.renameSync(action.evidence_path, `${action.evidence_path}.fixture-retained`);
      }
      const paths = [
        action.source_path,
        action.target_path,
        action.evidence_path,
        `${action.target_path}.fixture-retained`,
        `${action.evidence_path}.fixture-retained`
      ];
      const fileState = snapshotFileStates(paths);
      const itemState = deleteItemAllRows(fixture.dbPath);
      const reservations = activeReservationCount(fixture.dbPath);
      recovery = createShortVideoStore(storeOptions(fixture));
      const status = await recovery.recoverDeleteJobs({ jobId: job.id });
      assert.equal(status.job?.manualInterventionRequired, true, `${mutation} must fail closed`);
      const failedAction = fsActionRows(fixture.dbPath).find((row) => row.kind === "isolate-media");
      assert.equal(failedAction?.stage, "manual");
      assert.match(failedAction?.error || "", /media intent paths cannot be safely reconciled/);
      assert.deepEqual(deleteItemAllRows(fixture.dbPath), itemState);
      assert.equal(activeReservationCount(fixture.dbPath), reservations);
      assert.deepEqual(snapshotFileStates(paths), fileState);
    } finally {
      recovery?.close();
      closeFixture(fixture);
    }
  }
}

async function verifyProofToCaptureSwapMatrix() {
  const liveCases = [
    { kind: "isolate-media", phase: "isolate" },
    { kind: "restore-media", phase: "restore" },
    { kind: "quarantine-cleanup", phase: "cleanup" },
    { kind: "guard-prepared-publish", phase: "prepared-publish" },
    { kind: "guard-published-cleanup", phase: "cleanup" },
    { kind: "owner-marker-finalize-0", phase: "cleanup" }
  ];
  for (const testCase of liveCases) await verifyLiveFsActionSourceSwap(testCase);
  await verifyCurrentPublishedGuardSourceSwap("hardlink");
  await verifyCurrentPublishedGuardSourceSwap("exclusive_create");
  await verifyPreparedGuardRecoverySourceSwap();
  await verifyPartialExclusiveGuardRecoverySourceSwap();
  await verifyPublishedMediaTargetSwap("isolate-media");
  await verifyPublishedMediaTargetSwap("restore-media");

  assert.deepEqual(
    [
      ...liveCases.map((testCase) => testCase.kind),
      "guard-published:hardlink",
      "guard-published:exclusive_create",
      "guard-prepared",
      "guard-partial-remove",
      "guard-published:legacy_v3_hardlink",
      "guard-published:legacy_v3_exclusive_create",
      "isolate-media:target",
      "restore-media:target"
    ],
    [
      "isolate-media",
      "restore-media",
      "quarantine-cleanup",
      "guard-prepared-publish",
      "guard-published-cleanup",
      "owner-marker-finalize-0",
      "guard-published:hardlink",
      "guard-published:exclusive_create",
      "guard-prepared",
      "guard-partial-remove",
      "guard-published:legacy_v3_hardlink",
      "guard-published:legacy_v3_exclusive_create",
      "isolate-media:target",
      "restore-media:target"
    ],
    "the proof-to-capture gate must enumerate every destructive file-action lane"
  );
}

async function verifyPublishedMediaTargetSwap(kind) {
  const fixture = createFixture({ openStore: false });
  let store = null;
  let swap = null;
  try {
    const videoId = `swap-target-${kind}`;
    const source = writeMedia(fixture.root, `swap/target-${kind}.mp4`, `owned-target-${kind}`);
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });
    if (kind === "restore-media") {
      let interrupted = false;
      fixture.hooks.afterItemIsolated = () => {
        if (interrupted) return;
        interrupted = true;
        throw Object.assign(new Error("force rollback into restore target publication"), { code: "EACCES" });
      };
    }
    fixture.hooks.afterFsActionSystemCall = ({ kind: actionKind, boundary }) => {
      if (swap || actionKind !== kind || boundary !== "captured") return;
      const action = fsActionRows(fixture.dbPath).find((row) => row.kind === kind && row.stage === "intent");
      assert(action, `${kind} captured boundary must still have a durable intent`);
      const targetPath = action.target_path;
      const backupPath = `${targetPath}.fixture-owned-target`;
      const ownedBytes = fs.readFileSync(targetPath);
      fs.renameSync(targetPath, backupPath);
      const foreignBytes = Buffer.from(`foreign-target-${kind}`);
      fs.writeFileSync(targetPath, foreignBytes, { flag: "wx" });
      swap = { targetPath, backupPath, ownedBytes, foreignBytes };
    };
    store = createShortVideoStore(storeOptions(fixture));
    store.summary();
    await assert.rejects(() => store.deleteVideo(videoId));
    assert(swap, `${kind} target must be replaced after no-replace publication`);
    assert.deepEqual(fs.readFileSync(swap.targetPath), swap.foreignBytes);
    assert.deepEqual(fs.readFileSync(swap.backupPath), swap.ownedBytes);
    const jobId = jobRows(fixture.dbPath)[0]?.id;
    const actionBefore = fsActionRows(fixture.dbPath).find((row) => row.kind === kind);
    assert.equal(actionBefore?.stage, "manual", `${kind} target replacement must fail closed`);
    assert.equal(fs.existsSync(actionBefore?.evidence_path || ""), true, `${kind} owned source must remain in evidence`);
    assert.equal(fs.existsSync(actionBefore?.source_path || ""), false, `${kind} public source name must remain captured`);
    assert.deepEqual(
      fs.readFileSync(actionBefore.evidence_path),
      swap.ownedBytes,
      `${kind} target swap must not mutate the captured owned source`
    );
    const jobBefore = jobRows(fixture.dbPath).find((row) => row.id === jobId);
    assert(["running", "rollback_pending", "cleanup_pending"].includes(jobBefore?.status));
    const publicBefore = store.deleteJobStatus({ jobId });
    assert.equal(publicBefore.job?.pending, true);
    assert.equal(publicBefore.job?.manualInterventionRequired, true);
    assert.equal(activeReservationCount(fixture.dbPath) > 0, true);
    const before = snapshotFileStates([
      actionBefore?.source_path,
      actionBefore?.target_path,
      actionBefore?.evidence_path,
      swap.backupPath
    ]);
    const status = await store.recoverDeleteJobs({ jobId });
    assert.equal(status.job?.manualInterventionRequired, true);
    assert.equal(status.job?.recoverable, false);
    assert.equal(status.job?.retryable, false);
    assert.deepEqual(snapshotFileStates([...before.keys()]), before, "explicit recovery must not cross a target proof failure");
    assert.equal(fsActionRows(fixture.dbPath).find((row) => row.kind === kind)?.stage, "manual");
    assert.equal(activeReservationCount(fixture.dbPath) > 0, true);
  } finally {
    store?.close();
    closeFixture(fixture);
  }
}

async function verifyLiveFsActionSourceSwap({ kind, phase }) {
  const fixture = createFixture({ openStore: false });
  let store = null;
  try {
    const videoId = `swap-${kind}`;
    const source = writeMedia(fixture.root, `swap/${kind}.mp4`, `owned-${kind}`);
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });
    if (phase === "restore") {
      let interrupted = false;
      fixture.hooks.afterItemIsolated = () => {
        if (interrupted) return;
        interrupted = true;
        throw Object.assign(new Error("force rollback into restore-media"), { code: "EACCES" });
      };
    }
    const swapper = createFsActionSourceSwap(fixture.dbPath, kind, `foreign-${kind}`);
    store = createShortVideoStore({ ...storeOptions(fixture), deleteJobFsOps: swapper.fsOps });
    store.summary();
    if (["cleanup"].includes(phase)) {
      const result = await store.deleteVideo(videoId);
      assert.equal(result.status, "cleanup_pending", `${kind} swap must stop post-commit cleanup`);
      assert.equal(result.pending, true);
    } else {
      await assert.rejects(() => store.deleteVideo(videoId));
    }
    const jobId = jobRows(fixture.dbPath)[0]?.id;
    assert(jobId, `${kind} swap must persist a delete job`);
    await assertManualFsActionSwapFence({ fixture, store, swapper, expectedKind: kind, jobId });
  } finally {
    store?.close();
    closeFixture(fixture);
  }
}

async function verifyCurrentPublishedGuardSourceSwap(expectedMode) {
  const fixture = createFixture({ openStore: false });
  let store = null;
  try {
    const videoId = `swap-published-${expectedMode}`;
    const source = writeMedia(fixture.root, `swap/published-${expectedMode}.mp4`, `owned-published-${expectedMode}`);
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });
    let interrupted = false;
    fixture.hooks.afterItemIsolated = () => {
      if (interrupted) return;
      interrupted = true;
      throw Object.assign(new Error("force rollback into published guard removal"), { code: "EACCES" });
    };
    const swapper = createFsActionSourceSwap(
      fixture.dbPath,
      "guard-published",
      `foreign-published-${expectedMode}`,
      { forceExclusiveGuard: expectedMode === "exclusive_create" }
    );
    store = createShortVideoStore({ ...storeOptions(fixture), deleteJobFsOps: swapper.fsOps });
    store.summary();
    await assert.rejects(() => store.deleteVideo(videoId));
    const item = deleteItemRows(fixture.dbPath)[0];
    assert.equal(item?.guard_publish_mode, expectedMode, "the current producer mode must be persisted before rollback proof");
    const jobId = jobRows(fixture.dbPath)[0]?.id;
    await assertManualFsActionSwapFence({
      fixture,
      store,
      swapper,
      expectedKind: "guard-published",
      jobId
    });
  } finally {
    store?.close();
    closeFixture(fixture);
  }
}

async function verifyPreparedGuardRecoverySourceSwap() {
  const fixture = createFixture({ openStore: false });
  let recovery = null;
  try {
    const videoId = "swap-guard-prepared";
    const source = writeMedia(fixture.root, "swap/guard-prepared.mp4", "owned-guard-prepared");
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });
    const child = spawn(process.execPath, [CHILD, fixture.dbPath, fixture.root, "guard_pre_publish", videoId], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    const closePromise = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
    await killAtBoundary(child, "guard_pre_publish", closePromise);
    const jobId = jobRows(fixture.dbPath)[0]?.id;
    const swapper = createFsActionSourceSwap(fixture.dbPath, "guard-prepared", "foreign-guard-prepared");
    recovery = createShortVideoStore({ ...storeOptions(fixture), deleteJobFsOps: swapper.fsOps });
    await recovery.recoverDeleteJobs({ jobId });
    await assertManualFsActionSwapFence({
      fixture,
      store: recovery,
      swapper,
      expectedKind: "guard-prepared",
      jobId
    });
  } finally {
    recovery?.close();
    closeFixture(fixture);
  }
}

async function verifyPartialExclusiveGuardRecoverySourceSwap() {
  const killed = await prepareKilledExclusiveGuardBoundary("fallback_guard_half_written", "swap-partial");
  let recovery = null;
  try {
    const swapper = createFsActionSourceSwap(
      killed.fixture.dbPath,
      "guard-partial-remove",
      "foreign-guard-partial"
    );
    recovery = createShortVideoStore({ ...storeOptions(killed.fixture), deleteJobFsOps: swapper.fsOps });
    await recovery.recoverDeleteJobs({ jobId: killed.job.id });
    await assertManualFsActionSwapFence({
      fixture: killed.fixture,
      store: recovery,
      swapper,
      expectedKind: "guard-partial-remove",
      jobId: killed.job.id
    });
  } finally {
    recovery?.close();
    closeFixture(killed.fixture);
  }
}

function createFsActionSourceSwap(dbPath, expectedKind, foreignContent, options = {}) {
  let swap = null;
  const foreignBytes = Buffer.from(foreignContent);
  const fsOps = new Proxy(fs, {
    get(target, property, receiver) {
      if (property === "linkSync" && options.forceExclusiveGuard) {
        return (sourcePath, targetPath) => {
          if (String(sourcePath).endsWith(".prepared")) {
            throw Object.assign(new Error("fixture forces exclusive-create guard publication"), { code: "ENOTSUP" });
          }
          return fs.linkSync(sourcePath, targetPath);
        };
      }
      if (property === "renameSync") {
        return (sourcePath, targetPath) => {
          if (!swap) {
            const db = openDb(dbPath);
            let action = null;
            try {
              action = db.prepare(`
                SELECT kind, source_path, evidence_path
                FROM short_video_delete_fs_actions
                WHERE stage = 'intent' AND evidence_path = ?
              `).get(path.resolve(targetPath)) || null;
            } finally {
              db.close();
            }
            if (action?.kind === expectedKind) {
              assert.equal(path.resolve(sourcePath), path.resolve(action.source_path));
              const backupPath = path.join(
                path.dirname(sourcePath),
                `.fixture-owned-${expectedKind.replaceAll("-", "_")}-${Date.now()}-${Math.random().toString(16).slice(2)}`
              );
              const ownedBytes = fs.readFileSync(sourcePath);
              fs.renameSync(sourcePath, backupPath);
              fs.writeFileSync(sourcePath, foreignBytes, { flag: "wx" });
              swap = {
                sourcePath: path.resolve(sourcePath),
                evidencePath: path.resolve(targetPath),
                backupPath,
                ownedBytes,
                foreignBytes
              };
            }
          }
          return fs.renameSync(sourcePath, targetPath);
        };
      }
      return Reflect.get(target, property, receiver);
    }
  });
  return { fsOps, get swap() { return swap; } };
}

async function assertManualFsActionSwapFence({ fixture, store, swapper, expectedKind, jobId }) {
  const swap = swapper.swap;
  assert(swap, `${expectedKind} must execute the proof-to-capture swap`);
  assert.equal(fs.existsSync(swap.sourcePath), false, "the foreign pathname must have been atomically captured");
  assert.deepEqual(fs.readFileSync(swap.evidencePath), swap.foreignBytes, "foreign bytes must remain in evidence");
  assert.deepEqual(fs.readFileSync(swap.backupPath), swap.ownedBytes, "the previously-proved object must remain intact");
  const actionBefore = fsActionRows(fixture.dbPath).find((row) => row.kind === expectedKind);
  assert.equal(actionBefore?.stage, "manual", `${expectedKind} must fail closed after the captured object fails proof`);
  assert.equal(path.resolve(actionBefore?.evidence_path || ""), swap.evidencePath);
  const jobBefore = jobRows(fixture.dbPath).find((row) => row.id === jobId);
  assert(
    ["running", "rollback_pending", "cleanup_pending"].includes(jobBefore?.status),
    "manual filesystem evidence must keep the job non-terminal"
  );
  const publicBefore = store.deleteJobStatus({ jobId });
  assert.equal(publicBefore.job?.pending, true);
  assert.equal(publicBefore.job?.manualInterventionRequired, true);
  const reservationsBefore = activeReservationCount(fixture.dbPath);
  assert.equal(reservationsBefore > 0, true, "manual filesystem evidence must keep reservations fenced");
  const fileStateBefore = snapshotFileStates([
    swap.sourcePath,
    swap.evidencePath,
    swap.backupPath,
    actionBefore?.target_path
  ]);

  const status = await store.recoverDeleteJobs({ jobId });
  assert.equal(status.job?.manualInterventionRequired, true, "explicit recovery must surface the manual hard fence");
  assert.equal(status.job?.recoverable, false);
  assert.equal(status.job?.retryable, false);
  assert.equal(activeReservationCount(fixture.dbPath), reservationsBefore, "explicit recovery must not release manual reservations");
  const actionAfter = fsActionRows(fixture.dbPath).find((row) => row.kind === expectedKind);
  assert.equal(actionAfter?.stage, "manual");
  assert.equal(actionAfter?.evidence_path, actionBefore?.evidence_path);
  assert.deepEqual(
    snapshotFileStates([...fileStateBefore.keys()]),
    fileStateBefore,
    "explicit recovery must not mutate foreign, owned, retained, or evidence paths"
  );
}

function snapshotFileStates(paths) {
  const snapshot = new Map();
  for (const filePath of new Set(paths.filter(Boolean).map((value) => path.resolve(value)))) {
    const entry = fs.existsSync(filePath) ? fs.lstatSync(filePath) : null;
    snapshot.set(filePath, entry
      ? { exists: true, isFile: entry.isFile(), bytes: entry.isFile() ? fs.readFileSync(filePath) : null }
      : { exists: false, isFile: false, bytes: null });
  }
  return snapshot;
}

async function verifyExclusiveGuardTempCleanupRecovery() {
  const fixture = createFixture({ openStore: false });
  let source = "";
  let injected = false;
  const interruptedExclusiveGuard = new Proxy(fs, {
    get(target, property, receiver) {
      if (property === "linkSync") {
        return (sourcePath, targetPath) => {
          if (String(sourcePath).endsWith(".prepared")) {
            throw Object.assign(new Error("links unsupported"), { code: "EPERM" });
          }
          return fs.linkSync(sourcePath, targetPath);
        };
      }
      return Reflect.get(target, property, receiver);
    }
  });
  fixture.hooks.afterFsActionSystemCall = ({ kind, boundary }) => {
    if (!injected && kind === "guard-prepared-publish" && boundary === "captured") {
      injected = true;
      throw Object.assign(new Error("injected exclusive guard temp capture interruption"), { code: "EACCES" });
    }
  };
  try {
    fixture.store = createShortVideoStore({
      ...storeOptions(fixture),
      deleteJobFsOps: interruptedExclusiveGuard
    });
    fixture.store.summary();
    source = writeMedia(fixture.root, "guard-exclusive-published/video.mp4", "guard-exclusive-original");
    seedVideo(fixture.dbPath, { id: "guard-exclusive-published", sourcePath: source });

    await assert.rejects(
      () => fixture.store.deleteVideo("guard-exclusive-published"),
      (error) => error?.code === "SHORT_VIDEO_DELETE_GUARD_TEMP_CLEANUP"
    );
    assert.equal(injected, true, "the fixture must interrupt an independently published exclusive-create guard");
    assert.equal(deleteItemRows(fixture.dbPath)[0]?.guard_publish_mode, "exclusive_create");
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
    assert.equal(fs.readFileSync(source, "utf8"), "guard-exclusive-original");
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);

    await fixture.store.recoverDeleteJobs();
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back", "exclusive guard recovery must be idempotent");
  } finally {
    closeFixture(fixture);
  }
}

async function verifyActiveExecuteRecoveryFencing() {
  const windows = [
    { name: "plan", hook: "afterPlanPersisted", expectedStatus: "running", expectedPhase: "planned" },
    { name: "isolation", hook: "afterItemIsolated", expectedStatus: "running", expectedPhase: "isolating" },
    { name: "db-commit-cleanup", hook: "afterDatabaseCommit", expectedStatus: "cleanup_pending", expectedPhase: "db_committed" }
  ];
  for (const window of windows) {
    const fixture = createFixture();
    let releaseHook = null;
    let releaseEntered = null;
    let deletion = null;
    const entered = new Promise((resolve) => { releaseEntered = resolve; });
    const blocked = new Promise((resolve) => { releaseHook = resolve; });
    try {
      fixture.hooks[window.hook] = async () => {
        releaseEntered();
        await blocked;
      };
      const id = `active-${window.name}`;
      const source = writeMedia(fixture.root, `${window.name}/video.mp4`, `active-${window.name}`);
      seedVideo(fixture.dbPath, { id, sourcePath: source });
      deletion = fixture.store.deleteVideo(id);
      await entered;

      const before = jobRows(fixture.dbPath)[0];
      assert.equal(before?.status, window.expectedStatus);
      assert.equal(before?.phase, window.expectedPhase);
      const listed = fixture.store.deleteJobStatus().jobs.find((job) => job.id === before.id);
      assert(listed, `${window.name} must be visible in the pending status list`);
      assert.equal(listed.blockedByActiveOwner, true, `${window.name} must advertise an active execution fence`);
      assert.equal(listed.recoverable, false, `${window.name} must not advertise recovery while execute is active`);

      const recovery = await fixture.store.recoverDeleteJobs({ jobId: before.id });
      assert.equal(recovery.job?.blockedByActiveOwner, true);
      assert.equal(recovery.job?.recoverable, false);
      const afterRecovery = jobRows(fixture.dbPath)[0];
      assert.equal(afterRecovery.status, before.status, `${window.name} recovery must not change status`);
      assert.equal(afterRecovery.phase, before.phase, `${window.name} recovery must not change phase`);
      assert.equal(afterRecovery.owner_id, before.owner_id, `${window.name} recovery must not steal the active owner`);
      assert.equal(afterRecovery.version, before.version, `${window.name} recovery must not mutate the active journal`);
      assert.equal(afterRecovery.attempts, before.attempts, `${window.name} recovery must not increment attempts`);

      releaseHook();
      const result = await deletion;
      deletion = null;
      assert.equal(result.status, "completed", `${window.name} execute must finish after the recovery probe`);
      assert.equal(fs.existsSync(source), false);
      assertNoActiveReservations(fixture.dbPath);
      assertNoQuarantine(fixture.root);
    } finally {
      releaseHook?.();
      if (deletion) await deletion.catch(() => {});
      closeFixture(fixture);
    }
  }
}

async function verifyWorkerThreadDurableExecutionFence() {
  const fixture = createFixture({ openStore: false });
  let executeWorker = null;
  try {
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    const source = writeMedia(fixture.root, "worker-fence/video.mp4", "worker-fence-original");
    seedVideo(fixture.dbPath, { id: "worker-fence", sourcePath: source });

    executeWorker = new Worker(WORKER_THREAD_CHILD, {
      workerData: {
        role: "execute",
        dbPath: fixture.dbPath,
        coverDbPath: fixture.coverDbPath,
        root: fixture.root,
        videoId: "worker-fence"
      }
    });
    const paused = await waitForWorkerMessage(executeWorker, "paused");
    assert.equal(paused.pid, process.pid, "worker_threads must share the process PID for this fence test");
    const before = jobRows(fixture.dbPath)[0];
    assert.equal(before?.id, paused.jobId);
    assert.equal(before?.phase, "isolating");
    assert.equal(deleteItemRows(fixture.dbPath)[0]?.state, "isolating");
    assert.equal(fs.readFileSync(source, "utf8"), "worker-fence-original", "A must pause before physical rename");
    assert.match(before?.execution_token || "", /^[0-9a-f]{48}$/);
    const expired = openDb(fixture.dbPath);
    try {
      expired.prepare("UPDATE short_video_delete_jobs SET lease_until = ? WHERE id = ?")
        .run(new Date(Date.now() - 60_000).toISOString(), before.id);
    } finally {
      expired.close();
    }

    const firstRecovery = await runRecoveryWorker(fixture, before.id);
    assert.equal(firstRecovery.pid, process.pid);
    assert.equal(firstRecovery.result.job?.blockedByActiveOwner, true);
    assert.equal(firstRecovery.result.job?.recoverable, false);
    assert.equal(firstRecovery.result.job?.owner_id, before.owner_id);
    assert.match(firstRecovery.result.job?.lease_until || "", /^\d{4}-\d{2}-\d{2}T/u);
    assert.equal(firstRecovery.result.job?.processRestartRequired, true);
    assertWorkerFenceUnchanged(fixture, before, source, "cross-isolate recovery");

    executeWorker.postMessage({ type: "close" });
    const closeResult = await waitForWorkerMessage(executeWorker, "close-result");
    assert.equal(closeResult.closed, false, "close must defer database shutdown while execute owns a durable token");
    const secondRecovery = await runRecoveryWorker(fixture, before.id);
    assert.equal(secondRecovery.result.job?.blockedByActiveOwner, true);
    assert.equal(secondRecovery.result.job?.recoverable, false);
    assert.equal(secondRecovery.result.job?.retryable, false);
    assert.equal(secondRecovery.result.job?.manualInterventionRequired, true);
    assert.equal(secondRecovery.result.job?.processRestartRequired, true);
    assertWorkerFenceUnchanged(fixture, before, source, "close-while-execute recovery");

    executeWorker.postMessage({ type: "resume" });
    const finished = await waitForWorkerMessage(executeWorker, "finished");
    assert.equal(finished.result.status, "completed");
    await waitForWorkerExit(executeWorker);
    executeWorker = null;
    assert.equal(fs.existsSync(source), false);
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "completed");
    assert.equal(jobRows(fixture.dbPath)[0]?.execution_token, "");
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    if (executeWorker) await terminateWorker(executeWorker);
    closeFixture(fixture);
  }
}

async function runRecoveryWorker(fixture, jobId) {
  const worker = new Worker(WORKER_THREAD_CHILD, {
    workerData: {
      role: "recover",
      dbPath: fixture.dbPath,
      coverDbPath: fixture.coverDbPath,
      root: fixture.root,
      jobId
    }
  });
  try {
    const result = await waitForWorkerMessage(worker, "recovered");
    await waitForWorkerExit(worker);
    return result;
  } catch (error) {
    await terminateWorker(worker);
    throw error;
  }
}

function assertWorkerFenceUnchanged(fixture, before, source, label) {
  const after = jobRows(fixture.dbPath)[0];
  assert.equal(after.status, before.status, `${label} must not change status`);
  assert.equal(after.phase, before.phase, `${label} must not change phase`);
  assert.equal(after.owner_id, before.owner_id, `${label} must not replace owner`);
  assert.equal(after.execution_token, before.execution_token, `${label} must not replace execution token`);
  assert.equal(after.attempts, before.attempts, `${label} must not increment attempts`);
  assert.equal(activeReservationCount(fixture.dbPath) > 0, true);
  assert.equal(fs.readFileSync(source, "utf8"), "worker-fence-original");
}

function waitForWorkerMessage(worker, expectedType, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`timed out waiting for worker message: ${expectedType}`)), timeoutMs);
    const onMessage = (message) => {
      if (message?.type === "error") {
        finish(new Error(`worker failed: ${message.code} ${message.message}\n${message.stack}`));
        return;
      }
      if (message?.type !== expectedType) return;
      finish(null, message);
    };
    const onError = (error) => finish(error);
    const onExit = (code) => {
      if (code !== 0) finish(new Error(`worker exited with code ${code} before ${expectedType}`));
    };
    const finish = (error, value) => {
      clearTimeout(timer);
      worker.off("message", onMessage);
      worker.off("error", onError);
      worker.off("exit", onExit);
      if (error) reject(error);
      else resolve(value);
    };
    worker.on("message", onMessage);
    worker.on("error", onError);
    worker.on("exit", onExit);
  });
}

function waitForWorkerExit(worker, timeoutMs = 10_000) {
  if (worker.threadId === -1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for worker exit")), timeoutMs);
    worker.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`worker exited with code ${code}`));
    });
    worker.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function terminateWorker(worker) {
  try { await worker.terminate(); } catch {}
}

async function verifyPostIsolationOpenHandleOverwriteRollsBackSafely() {
  const fixture = createFixture();
  const fileSize = 256 * 1024;
  const middleBytes = Buffer.alloc(64 * 1024, 0x42);
  const middleOffset = Math.floor((fileSize - middleBytes.length) / 2);
  const original = Buffer.alloc(fileSize, 0x41);
  const fixedTime = new Date("2024-01-02T03:04:05.000Z");
  let sourceHandle = null;
  try {
    const source = writeMedia(fixture.root, "open-handle/video.mp4", original);
    fs.utimesSync(source, fixedTime, fixedTime);
    seedVideo(fixture.dbPath, { id: "open-handle-overwrite", sourcePath: source });
    const originalIdentity = fs.lstatSync(source, { bigint: true });
    sourceHandle = fs.openSync(source, "r+");
    let overwriteObserved = false;

    fixture.hooks.afterItemIsolated = ({ ordinal }) => {
      if (ordinal !== 0) return;
      const item = deleteItemRows(fixture.dbPath)[0];
      const quarantinedIdentity = fs.lstatSync(item.quarantine_path, { bigint: true });
      const handleIdentity = fs.fstatSync(sourceHandle, { bigint: true });
      assert.equal(handleIdentity.dev, quarantinedIdentity.dev);
      assert.equal(handleIdentity.ino, quarantinedIdentity.ino, "the handle opened before delete must still address the isolated file");

      fs.writeSync(sourceHandle, middleBytes, 0, middleBytes.length, middleOffset);
      fs.fsyncSync(sourceHandle);
      fs.futimesSync(sourceHandle, fixedTime, fixedTime);
      const replacedIdentity = fs.lstatSync(item.quarantine_path, { bigint: true });
      assert.equal(replacedIdentity.dev, originalIdentity.dev);
      assert.equal(replacedIdentity.ino, originalIdentity.ino);
      assert.equal(replacedIdentity.size, originalIdentity.size);
      assert.equal(replacedIdentity.mtimeNs, originalIdentity.mtimeNs, "the fixture must restore mtime after the isolated-file overwrite");
      assert.deepEqual(
        fs.readFileSync(item.quarantine_path).subarray(middleOffset, middleOffset + middleBytes.length),
        middleBytes,
        "the pre-opened handle must change the quarantined middle bytes"
      );
      overwriteObserved = true;
    };

    await assert.rejects(
      () => fixture.store.deleteVideo("open-handle-overwrite"),
      (error) => error?.code === "SHORT_VIDEO_DELETE_FILE_REPLACED"
    );
    assert.equal(overwriteObserved, true);
    assert.equal(videoExists(fixture.dbPath, "open-handle-overwrite"), true);
    fs.closeSync(sourceHandle);
    sourceHandle = null;
    fixture.hooks.afterItemIsolated = null;
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
    assert.equal(videoExists(fixture.dbPath, "open-handle-overwrite"), true);
    assert.deepEqual(
      fs.readFileSync(source).subarray(middleOffset, middleOffset + middleBytes.length),
      middleBytes,
      "rollback must preserve bytes written through an already-open handle"
    );
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    if (sourceHandle !== null) fs.closeSync(sourceHandle);
    closeFixture(fixture);
  }
}

async function verifyAfterAllIsolatedBusyRecovery() {
  const fixture = createFixture({ busyTimeoutMs: 30 });
  let locker = null;
  try {
    const first = writeMedia(fixture.root, "commit-busy/first.mp4", "commit-busy-first");
    const second = writeMedia(fixture.root, "commit-busy/second.mp4", "commit-busy-second");
    seedVideo(fixture.dbPath, { id: "commit-busy-1", sourcePath: first });
    seedVideo(fixture.dbPath, { id: "commit-busy-2", sourcePath: second });
    fixture.hooks.afterAllIsolated = () => {
      locker = openDb(fixture.dbPath);
      locker.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
    };

    await assert.rejects(
      () => fixture.store.deleteVideos(["commit-busy-1", "commit-busy-2"]),
      (error) => error?.statusCode === 503 && error?.code === "SHORT_VIDEO_DELETE_BUSY"
    );
    const job = jobRows(fixture.dbPath)[0];
    const items = deleteItemRows(fixture.dbPath);
    assert.equal(job?.status, "running");
    assert.equal(job?.phase, "isolated");
    assert.deepEqual(items.map((item) => item.state), ["isolated", "isolated"]);
    assert(items.every((item) => fs.existsSync(item.quarantine_path)));
    assert(items.every((item) => /^FANHAO_SHORT_VIDEO_DELETE_GUARD:/.test(fs.readFileSync(item.original_path, "utf8"))));
    assert.equal(videoExists(fixture.dbPath, "commit-busy-1"), true);
    assert.equal(videoExists(fixture.dbPath, "commit-busy-2"), true);
    assert.equal(activeReservationCount(fixture.dbPath) > 0, true);

    locker.exec("ROLLBACK");
    locker.close();
    locker = null;
    fixture.hooks.afterAllIsolated = null;
    await fixture.store.recoverDeleteJobs();
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
    assert.equal(fs.readFileSync(first, "utf8"), "commit-busy-first");
    assert.equal(fs.readFileSync(second, "utf8"), "commit-busy-second");
    assert.equal(videoExists(fixture.dbPath, "commit-busy-1"), true);
    assert.equal(videoExists(fixture.dbPath, "commit-busy-2"), true);
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
    await fixture.store.recoverDeleteJobs();
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back");
  } finally {
    if (locker) {
      try {
        locker.exec("ROLLBACK");
      } catch {}
      locker.close();
    }
    closeFixture(fixture);
  }
}

async function verifyLargeUnrelatedReferenceSetIsBounded() {
  const fixture = createFixture({ openStore: false });
  const missingDirectory = path.join(fixture.root, "missing-unrelated");
  const probeCounts = new Map();
  let unrelatedLeafProbeCount = 0;
  const countProbe = (operation, targetPath) => {
    const text = String(targetPath || "");
    if (!text.includes(missingDirectory)) return;
    probeCounts.set(operation, Number(probeCounts.get(operation) || 0) + 1);
    if (/unrelated-\d+\.missing$/u.test(text)) unrelatedLeafProbeCount += 1;
  };
  const guardedFsOps = new Proxy(fs, {
    get(target, property, receiver) {
      if (["existsSync", "accessSync", "lstatSync", "statSync", "realpathSync"].includes(String(property))) {
        return (targetPath, ...args) => {
          countProbe(String(property), targetPath);
          return Reflect.get(target, property, receiver)(targetPath, ...args);
        };
      }
      if (property === "realpathSyncNative") {
        return (targetPath, ...args) => {
          countProbe("realpathSyncNative", targetPath);
          return fs.realpathSync.native(targetPath, ...args);
        };
      }
      return Reflect.get(target, property, receiver);
    }
  });
  try {
    fixture.store = createShortVideoStore({
      ...storeOptions(fixture),
      deleteJobFsOps: guardedFsOps
    });
    fixture.store.summary();
    const target = writeMedia(fixture.root, "bounded/target.mp4", "bounded-target-video");
    seedVideo(fixture.dbPath, { id: "bounded-target", sourcePath: target });

    const rowCount = 2_001;
    const db = openDb(fixture.dbPath);
    try {
      const insert = db.prepare(`
        INSERT INTO short_videos (id, source_path, size_bytes, file_name)
        VALUES (?, ?, ?, ?)
      `);
      db.exec("BEGIN");
      for (let index = 0; index < rowCount; index += 1) {
        const id = `unrelated-${String(index).padStart(5, "0")}`;
        const inaccessible = path.join(missingDirectory, `${id}.missing`);
        const badPath = `\0fanhao-unrelated-${index}.invalid`;
        insert.run(id, index % 997 === 0 ? badPath : inaccessible, 1_000_000 + index, `${id}.blocked`);
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        if (db.isTransaction) db.exec("ROLLBACK");
      } catch {}
      throw error;
    } finally {
      db.close();
    }

    const startedAt = performance.now();
    const result = await fixture.store.deleteVideo("bounded-target");
    const elapsedMs = performance.now() - startedAt;
    assert.equal(result.ok, true);
    assert.equal(fs.existsSync(target), false);
    assert.equal(videoExists(fixture.dbPath, "bounded-target"), false);
    assert.equal(countVideosWithPrefix(fixture.dbPath, "unrelated-"), rowCount);
    assert.equal(Number(probeCounts.get("existsSync") || 0), 0, "reference scans must not use existsSync for every missing row");
    assert.equal(Number(probeCounts.get("accessSync") || 0), 0, "reference scans must not use accessSync for every missing row");
    assert.equal(unrelatedLeafProbeCount, 0, "a shared missing ancestor must avoid per-row filesystem probes");
    assert(
      [...probeCounts.values()].reduce((sum, count) => sum + count, 0) <= 4,
      `unrelated missing references must have a bounded ancestor probe count: ${JSON.stringify(Object.fromEntries(probeCounts))}`
    );
    assert(
      elapsedMs < 2_500,
      `deleting one target among ${rowCount} unrelated rows must remain bounded (elapsed ${elapsedMs.toFixed(1)}ms)`
    );
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    closeFixture(fixture);
  }
}

async function verifyIndexedUnrelatedReferenceSetIsNotScanned() {
  const fixture = createFixture({ openStore: false });
  const unrelatedDirectory = path.join(fixture.root, "indexed-unrelated");
  let unrelatedProbeCount = 0;
  const guardedFsOps = new Proxy(fs, {
    get(target, property, receiver) {
      if (["lstatSync", "statSync", "realpathSync", "readdirSync"].includes(String(property))) {
        return (targetPath, ...args) => {
          if (String(targetPath || "").includes(unrelatedDirectory)) unrelatedProbeCount += 1;
          return Reflect.get(target, property, receiver)(targetPath, ...args);
        };
      }
      return Reflect.get(target, property, receiver);
    }
  });
  try {
    fixture.store = createShortVideoStore({
      ...storeOptions(fixture),
      deleteJobFsOps: guardedFsOps
    });
    fixture.store.summary();
    const target = writeMedia(fixture.root, "indexed-target/target.mp4", "indexed-target-video");
    seedVideo(fixture.dbPath, { id: "indexed-target", sourcePath: target });

    const rowCount = 5_001;
    const db = openDb(fixture.dbPath);
    try {
      const insert = db.prepare(`
        INSERT INTO short_videos (id, source_path, size_bytes, file_name)
        VALUES (?, ?, ?, ?)
      `);
      db.exec("BEGIN");
      for (let index = 0; index < rowCount; index += 1) {
        const id = `indexed-unrelated-${String(index).padStart(5, "0")}`;
        insert.run(id, path.join(unrelatedDirectory, `${id}.mp4`), index + 1, `${id}.mp4`);
      }
      db.prepare(`
        UPDATE short_video_path_references
        SET probe_state = 'missing', updated_at = 'fixture-indexed'
        WHERE owner_video_id LIKE 'indexed-unrelated-%'
      `).run();
      db.exec("COMMIT");
    } catch (error) {
      try {
        if (db.isTransaction) db.exec("ROLLBACK");
      } catch {}
      throw error;
    } finally {
      db.close();
    }

    const startedAt = performance.now();
    const result = await fixture.store.deleteVideo("indexed-target");
    const elapsedMs = performance.now() - startedAt;
    assert.equal(result.ok, true);
    assert.equal(fs.existsSync(target), false);
    assert.equal(unrelatedProbeCount, 0, "indexed unrelated references must not be touched during a targeted delete");
    assert.equal(countVideosWithPrefix(fixture.dbPath, "indexed-unrelated-"), rowCount);
    assert(
      elapsedMs < 2_500,
      `deleting one target among ${rowCount} indexed unrelated rows must stay target-bounded (elapsed ${elapsedMs.toFixed(1)}ms)`
    );
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    closeFixture(fixture);
  }
}

async function verifyOutsideJunctionProbeFailureRetains() {
  const fixture = createFixture({ openStore: false });
  const targetDir = path.join(fixture.root, "outside-inaccessible-target");
  const outsideAliasDir = path.join(fixture.temp.tempDir, "outside-inaccessible-junction");
  const shared = path.join(targetDir, "shared.mp4");
  const aliasPath = path.join(outsideAliasDir, "shared.mp4");
  let failedProbeCount = 0;
  const inaccessibleAlias = new Proxy(fs, {
    get(target, property, receiver) {
      if (property === "statSync") {
        return (targetPath, ...args) => {
          if (path.resolve(String(targetPath || "")) === path.resolve(aliasPath)) {
            failedProbeCount += 1;
            throw Object.assign(new Error("injected outside junction access denial"), { code: "EACCES" });
          }
          return fs.statSync(targetPath, ...args);
        };
      }
      return Reflect.get(target, property, receiver);
    }
  });
  try {
    fs.mkdirSync(targetDir);
    fs.writeFileSync(shared, "outside-inaccessible-shared");
    fs.symlinkSync(targetDir, outsideAliasDir, process.platform === "win32" ? "junction" : "dir");
    fixture.store = createShortVideoStore({ ...storeOptions(fixture), deleteJobFsOps: inaccessibleAlias });
    fixture.store.summary();
    seedVideo(fixture.dbPath, { id: "outside-inaccessible-delete", sourcePath: shared });
    seedVideo(fixture.dbPath, { id: "outside-inaccessible-survivor", sourcePath: aliasPath });

    const result = await fixture.store.deleteVideo("outside-inaccessible-delete");
    assert.equal(failedProbeCount > 0, true, "the actual outside-root junction path must reach the failing stat probe");
    assert(result.skippedFiles.some((item) => item.path === relative(fixture.root, shared) && /引用/.test(item.reason)));
    assert.equal(videoExists(fixture.dbPath, "outside-inaccessible-delete"), false);
    assert.equal(videoExists(fixture.dbPath, "outside-inaccessible-survivor"), true);
    assert.equal(fs.readFileSync(shared, "utf8"), "outside-inaccessible-shared");
    assert.equal(fs.readFileSync(aliasPath, "utf8"), "outside-inaccessible-shared");
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    closeFixture(fixture);
  }
}

async function verifySameRootJunctionSharedReference() {
  const fixture = createFixture();
  try {
    const targetDir = path.join(fixture.root, "junction-target");
    const aliasDir = path.join(fixture.root, "junction-alias");
    fs.mkdirSync(targetDir);
    const shared = path.join(targetDir, "shared.mp4");
    fs.writeFileSync(shared, "junction-shared-video");
    fs.symlinkSync(targetDir, aliasDir, process.platform === "win32" ? "junction" : "dir");
    const aliasPath = path.join(aliasDir, "shared.mp4");
    seedVideo(fixture.dbPath, { id: "junction-direct", sourcePath: shared });
    seedVideo(fixture.dbPath, { id: "junction-alias", sourcePath: aliasPath });

    const result = await fixture.store.deleteVideo("junction-direct");
    assert.equal(result.ok, true);
    assert(result.skippedFiles.some((item) => item.path === relative(fixture.root, shared) && /其他短视频/.test(item.reason)));
    assert.equal(videoExists(fixture.dbPath, "junction-direct"), false);
    assert.equal(videoExists(fixture.dbPath, "junction-alias"), true);
    assert.equal(fs.readFileSync(shared, "utf8"), "junction-shared-video");
    assert.equal(fs.readFileSync(aliasPath, "utf8"), "junction-shared-video", "a same-root junction alias survivor must remain readable");
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
  } finally {
    closeFixture(fixture);
  }
}

async function verifyOutsideAndCrossRootPhysicalReferences() {
  const outsideAlias = createFixture();
  try {
    const targetDir = path.join(outsideAlias.root, "outside-target");
    const aliasDir = path.join(outsideAlias.temp.tempDir, "outside-junction");
    fs.mkdirSync(targetDir);
    const shared = path.join(targetDir, "shared.mp4");
    fs.writeFileSync(shared, "outside-junction-shared");
    fs.symlinkSync(targetDir, aliasDir, process.platform === "win32" ? "junction" : "dir");
    const aliasPath = path.join(aliasDir, "shared.mp4");
    seedVideo(outsideAlias.dbPath, { id: "outside-direct", sourcePath: shared });
    seedVideo(outsideAlias.dbPath, { id: "outside-survivor", sourcePath: aliasPath });

    const result = await outsideAlias.store.deleteVideo("outside-direct");
    assert(result.skippedFiles.some((item) => item.path === relative(outsideAlias.root, shared)));
    assert.equal(videoExists(outsideAlias.dbPath, "outside-direct"), false);
    assert.equal(videoExists(outsideAlias.dbPath, "outside-survivor"), true);
    assert.equal(fs.readFileSync(shared, "utf8"), "outside-junction-shared");
    assert.equal(fs.readFileSync(aliasPath, "utf8"), "outside-junction-shared");
  } finally {
    closeFixture(outsideAlias);
  }

  const crossRoot = createFixture({ openStore: false });
  try {
    const secondRoot = path.join(crossRoot.temp.tempDir, "media-two");
    fs.mkdirSync(secondRoot);
    crossRoot.store = createShortVideoStore({ ...storeOptions(crossRoot), roots: [crossRoot.root, secondRoot] });
    crossRoot.store.summary();
    const selected = writeMedia(crossRoot.root, "cross-root/selected.mp4", "cross-root-hardlink");
    const survivor = path.join(secondRoot, "survivor.mp4");
    fs.linkSync(selected, survivor);
    seedVideo(crossRoot.dbPath, { id: "cross-selected", sourcePath: selected });
    seedVideo(crossRoot.dbPath, { id: "cross-survivor", sourcePath: survivor });

    const result = await crossRoot.store.deleteVideo("cross-selected");
    assert(result.skippedFiles.some((item) => /引用|硬链接/.test(item.reason)));
    assert.equal(videoExists(crossRoot.dbPath, "cross-selected"), false);
    assert.equal(videoExists(crossRoot.dbPath, "cross-survivor"), true);
    assert.equal(fs.readFileSync(selected, "utf8"), "cross-root-hardlink");
    assert.equal(fs.readFileSync(survivor, "utf8"), "cross-root-hardlink");
  } finally {
    closeFixture(crossRoot);
  }
}

async function verifyHardlinkRetentionAndTombstones() {
  const selected = createFixture();
  try {
    const first = writeMedia(selected.root, "hardlinks/first.mp4", "all-selected-hardlinks");
    const second = path.join(selected.root, "hardlinks", "second.mp4");
    fs.linkSync(first, second);
    seedVideo(selected.dbPath, { id: "hardlink-first", sourcePath: first });
    seedVideo(selected.dbPath, { id: "hardlink-second", sourcePath: second });

    const result = await selected.store.deleteVideos(["hardlink-first", "hardlink-second"]);
    assert.equal(result.status, "completed");
    assert.equal(result.skippedFiles.filter((item) => /硬链接/.test(item.reason)).length, 2);
    assert.equal(videoExists(selected.dbPath, "hardlink-first"), false);
    assert.equal(videoExists(selected.dbPath, "hardlink-second"), false);
    assert.equal(fs.readFileSync(first, "utf8"), "all-selected-hardlinks");
    assert.equal(fs.readFileSync(second, "utf8"), "all-selected-hardlinks");
    const db = openDb(selected.dbPath);
    try {
      assert.equal(Number(db.prepare(`
        SELECT COUNT(*) AS count FROM short_video_path_tombstones
        WHERE original_path IN (?, ?) AND state = 'active'
      `).get(first, second)?.count || 0), 2, "each selected hardlink lexical path needs its own durable tombstone");
    } finally {
      db.close();
    }
  } finally {
    closeFixture(selected);
  }

  const survivor = createFixture();
  try {
    const selectedPath = writeMedia(survivor.root, "hardlink-survivor/selected.mp4", "selected-survivor-hardlinks");
    const survivorPath = path.join(survivor.root, "hardlink-survivor", "survivor.mp4");
    fs.linkSync(selectedPath, survivorPath);
    seedVideo(survivor.dbPath, { id: "hardlink-selected", sourcePath: selectedPath });
    seedVideo(survivor.dbPath, { id: "hardlink-survivor", sourcePath: survivorPath });
    const result = await survivor.store.deleteVideo("hardlink-selected");
    assert(result.skippedFiles.some((item) => /引用|硬链接/.test(item.reason)));
    assert.equal(videoExists(survivor.dbPath, "hardlink-selected"), false);
    assert.equal(videoExists(survivor.dbPath, "hardlink-survivor"), true);
    assert.equal(fs.readFileSync(selectedPath, "utf8"), "selected-survivor-hardlinks");
    assert.equal(fs.readFileSync(survivorPath, "utf8"), "selected-survivor-hardlinks");
  } finally {
    closeFixture(survivor);
  }
}

async function verifyJunctionRetargetAfterOwnerSnapshot() {
  const fixture = createFixture();
  try {
    const selectedDir = path.join(fixture.root, "retarget-selected");
    const initialDir = path.join(fixture.root, "retarget-initial");
    const aliasDir = path.join(fixture.root, "retarget-alias");
    fs.mkdirSync(selectedDir);
    fs.mkdirSync(initialDir);
    const selectedPath = path.join(selectedDir, "video.mp4");
    const initialPath = path.join(initialDir, "video.mp4");
    fs.writeFileSync(selectedPath, "retarget-selected-content");
    fs.writeFileSync(initialPath, "retarget-initial-content");
    fs.symlinkSync(initialDir, aliasDir, process.platform === "win32" ? "junction" : "dir");
    const aliasPath = path.join(aliasDir, "video.mp4");
    seedVideo(fixture.dbPath, { id: "retarget-delete", sourcePath: selectedPath });
    seedVideo(fixture.dbPath, { id: "retarget-survivor", sourcePath: aliasPath });
    let retargeted = false;
    fixture.hooks.afterReferenceSnapshot = ({ phase }) => {
      if (phase !== "plan" || retargeted) return;
      retargeted = true;
      fs.unlinkSync(aliasDir);
      fs.symlinkSync(selectedDir, aliasDir, process.platform === "win32" ? "junction" : "dir");
    };

    const result = await fixture.store.deleteVideo("retarget-delete");
    assert.equal(retargeted, true);
    assert(result.skippedFiles.some((item) => /引用/.test(item.reason)));
    assert.equal(videoExists(fixture.dbPath, "retarget-delete"), false);
    assert.equal(videoExists(fixture.dbPath, "retarget-survivor"), true);
    assert.equal(fs.readFileSync(selectedPath, "utf8"), "retarget-selected-content");
    assert.equal(fs.readFileSync(aliasPath, "utf8"), "retarget-selected-content");
  } finally {
    closeFixture(fixture);
  }
}

async function verifyDeleteRouteStatusContract() {
  const statusFixture = createFixture();
  try {
    const missing = await invokeDeleteRoute(
      "/api/short-videos/delete-jobs?jobId=missing-job",
      statusFixture.store,
      { method: "GET" }
    );
    assert.equal(missing.status, 404);
    assert.equal(missing.payload?.code, "SHORT_VIDEO_DELETE_JOB_NOT_FOUND");
  } finally {
    closeFixture(statusFixture);
  }

  const completed = { ok: true, accepted: true, pending: false, status: "completed" };
  const cleanupPending = {
    ok: true,
    accepted: true,
    pending: true,
    status: "cleanup_pending",
    logicalDeleteCommitted: true,
    physicalCleanupComplete: false
  };
  const rollbackPending = {
    ok: false,
    accepted: false,
    pending: true,
    recoveryRequired: true,
    status: "rollback_pending"
  };
  for (const [pathname, methodName] of [
    ["/api/short-videos", "deleteVideos"],
    ["/api/short-videos/route-video", "deleteVideo"],
    ["/api/short-videos/videos/route-video", "deleteVideo"]
  ]) {
    for (const [result, expectedStatus] of [[completed, 200], [cleanupPending, 202], [rollbackPending, 500]]) {
      const response = await invokeDeleteRoute(pathname, {
        [methodName]: async (...args) => {
          assert.equal(args.at(-1)?.operationId, undefined, `${pathname} must preserve the unkeyed request contract`);
          return result;
        }
      });
      assert.equal(response.status, expectedStatus, `${pathname} must map ${result.status} to ${expectedStatus}`);
      assert.equal(response.payload, result);
    }
  }

  const recoveryPending = await invokeDeleteRoute("/api/short-videos/delete-jobs", {
    recoverDeleteJobs: async () => ({ ok: true, jobs: [{ id: "pending", pending: true }] })
  }, { method: "POST", body: { jobId: "pending" } });
  assert.equal(recoveryPending.status, 202);
  const recoveryDone = await invokeDeleteRoute("/api/short-videos/delete-jobs", {
    recoverDeleteJobs: async () => ({ ok: true, job: { id: "done", pending: false } })
  }, { method: "POST", body: { jobId: "done" } });
  assert.equal(recoveryDone.status, 200);

  const collection = await invokeDeleteRoute("/api/short-videos/collections/collection-1", {
    renameCollection: () => ({ ok: true, pending: true, status: "cleanup_pending" })
  }, { method: "PATCH", body: { name: "renamed" } });
  assert.equal(collection.status, 200, "collection PATCH must not inherit delete-job status semantics");
}

async function verifyDeleteRouteAuthBeforeBody() {
  for (const { pathname, method, storeMethod } of [
    { pathname: "/api/short-videos", method: "DELETE", storeMethod: "deleteVideos" },
    { pathname: "/api/short-videos/videos/auth-video", method: "DELETE", storeMethod: "deleteVideo" },
    { pathname: "/api/short-videos/auth-video", method: "DELETE", storeMethod: "deleteVideo" },
    { pathname: "/api/short-videos/delete-jobs", method: "GET", storeMethod: "deleteJobStatus" },
    { pathname: "/api/short-videos/delete-jobs", method: "POST", storeMethod: "recoverDeleteJobs" }
  ]) {
    let bodyReads = 0;
    let storeCalls = 0;
    let sends = 0;
    const handled = await routeShortVideoApi(
      { method },
      {},
      new URL(`http://127.0.0.1${pathname}`),
      {
        notFound() { assert.fail(`unauthorized route unexpectedly fell through: ${pathname}`); },
        onMutation() { assert.fail(`unauthorized route mutated state: ${pathname}`); },
        readJsonBody: async () => { bodyReads += 1; return {}; },
        requireLocalAdmin: () => false,
        sendJson() { sends += 1; },
        shortVideoStore: { [storeMethod]() { storeCalls += 1; return {}; } }
      }
    );
    assert.equal(handled, true, `unauthorized route must be handled: ${method} ${pathname}`);
    assert.equal(bodyReads, 0, `authorization must run before body parsing: ${method} ${pathname}`);
    assert.equal(storeCalls, 0, `authorization must run before store access: ${method} ${pathname}`);
    assert.equal(sends, 0, `the admin guard owns the denied response: ${method} ${pathname}`);
  }
}

async function verifyGeneratedCoverUnlinkSafety() {
  const startup = createFixture();
  try {
    fs.mkdirSync(startup.coverCacheDir, { recursive: true });
    const generatedCover = path.join(startup.coverCacheDir, "startup-legacy-cover.jpg");
    const nativeCover = writeMedia(startup.root, "startup/native-cover.jpg", "startup-native-cover");
    const source = writeMedia(startup.root, "startup/video.mp4", "startup-video");
    fs.writeFileSync(generatedCover, "startup-generated-cover");
    seedVideo(startup.dbPath, { id: "startup-cover", sourcePath: source, coverPath: generatedCover });
    const db = openDb(startup.dbPath);
    try {
      const insert = db.prepare(`
        INSERT INTO short_video_assets (id, video_id, asset_type, local_path)
        VALUES (?, 'startup-cover', ?, ?)
      `);
      insert.run("startup-cover:ffmpeg_cover", "ffmpeg_cover", generatedCover);
      insert.run("startup-cover:native_cover", "native_cover", nativeCover);
    } finally {
      db.close();
    }
    startup.store.close();
    startup.store = createShortVideoStore({ ...storeOptions(startup), skipStartupMaintenance: false });
    startup.store.summary();
    assert.equal(fs.readFileSync(generatedCover, "utf8"), "startup-generated-cover", "startup reference cleanup must retain an unjournaled physical cover");
    const after = openDb(startup.dbPath);
    try {
      assert.equal(Number(after.prepare("SELECT COUNT(*) AS count FROM short_video_assets WHERE video_id = 'startup-cover' AND asset_type = 'ffmpeg_cover'").get()?.count || 0), 0);
      assert.equal(after.prepare("SELECT value FROM short_video_meta WHERE key = 'cover_physical_cleanup_mode'").get()?.value, "retained_unjournaled");
      assert.equal(after.prepare("SELECT value FROM short_video_meta WHERE key = 'cover_cleanup_at'").get(), undefined, "the retained-file lane must not advertise physical cleanup completion");
    } finally {
      after.close();
    }
  } finally {
    closeFixture(startup);
  }

  const shared = createFixture();
  try {
    fs.mkdirSync(shared.coverCacheDir, { recursive: true });
    const generatedCover = path.join(shared.coverCacheDir, "shared-legacy-cover.jpg");
    fs.writeFileSync(generatedCover, "shared-generated-cover");
    const first = writeScannerVideo(shared.root, "7000000000000000001", "first");
    const second = writeScannerVideo(shared.root, "7000000000000000002", "second");
    seedVideo(shared.dbPath, { id: first.id, sourcePath: first.videoPath, coverPath: generatedCover });
    seedVideo(shared.dbPath, { id: second.id, sourcePath: second.videoPath, coverPath: generatedCover });
    const db = openDb(shared.dbPath);
    try {
      const insert = db.prepare(`
        INSERT INTO short_video_assets (id, video_id, asset_type, local_path)
        VALUES (?, ?, 'ffmpeg_cover', ?)
      `);
      insert.run(`${first.id}:ffmpeg_cover`, first.id, generatedCover);
      insert.run(`${second.id}:ffmpeg_cover`, second.id, generatedCover);
    } finally {
      db.close();
    }
    shared.store.scan(shared.root);
    assert.equal(fs.readFileSync(generatedCover, "utf8"), "shared-generated-cover", "superseding one or more shared covers must retain the physical file");
    const after = openDb(shared.dbPath);
    try {
      assert.equal(Number(after.prepare("SELECT COUNT(*) AS count FROM short_video_assets WHERE local_path = ? AND asset_type = 'ffmpeg_cover'").get(generatedCover)?.count || 0), 0);
    } finally {
      after.close();
    }
  } finally {
    closeFixture(shared);
  }

  const rollback = createFixture();
  try {
    fs.mkdirSync(rollback.coverCacheDir, { recursive: true });
    const generatedCover = path.join(rollback.coverCacheDir, "rollback-legacy-cover.jpg");
    fs.writeFileSync(generatedCover, "rollback-generated-cover");
    const video = writeScannerVideo(rollback.root, "7000000000000000003", "rollback");
    seedVideo(rollback.dbPath, { id: video.id, sourcePath: video.videoPath, coverPath: generatedCover });
    const db = openDb(rollback.dbPath);
    try {
      db.prepare(`
        INSERT INTO short_video_assets (id, video_id, asset_type, local_path)
        VALUES (?, ?, 'ffmpeg_cover', ?)
      `).run(`${video.id}:ffmpeg_cover`, video.id, generatedCover);
      db.exec(`
        CREATE TRIGGER verify_scan_rollback_after_cover_delete
        BEFORE INSERT ON short_video_meta
        WHEN NEW.key = 'scanned_at'
        BEGIN
          SELECT RAISE(ABORT, 'verify scanner rollback');
        END;
      `);
    } finally {
      db.close();
    }
    rollback.store.close();
    rollback.store = createShortVideoStore(storeOptions(rollback));
    rollback.store.summary();
    assert.throws(() => rollback.store.scan(rollback.root), /verify scanner rollback/);
    assert.equal(fs.readFileSync(generatedCover, "utf8"), "rollback-generated-cover", "a later scanner transaction rollback must never lose the generated cover file");
    const after = openDb(rollback.dbPath);
    try {
      assert.equal(Number(after.prepare("SELECT COUNT(*) AS count FROM short_video_assets WHERE video_id = ? AND asset_type = 'ffmpeg_cover'").get(video.id)?.count || 0), 1, "the DB owner must roll back with the failed scan");
    } finally {
      after.close();
    }
  } finally {
    closeFixture(rollback);
  }
}

function writeScannerVideo(root, id, label) {
  const directory = path.join(root, `scanner-${label}`);
  fs.mkdirSync(directory, { recursive: true });
  const videoPath = path.join(directory, `${id}.mp4`);
  fs.writeFileSync(videoPath, `${label}-video`);
  fs.writeFileSync(path.join(directory, `${id}-cover.jpg`), `${label}-native-cover`);
  fs.writeFileSync(path.join(directory, `${id}_data.json`), JSON.stringify({ aweme_id: id, desc: label }));
  return { id, videoPath };
}

async function invokeDeleteRoute(pathname, shortVideoStore, { method = "DELETE", body = {} } = {}) {
  let response = null;
  const handled = await routeShortVideoApi(
    { method },
    {},
    new URL(`http://127.0.0.1${pathname}`),
    {
      notFound() { assert.fail(`route unexpectedly fell through: ${pathname}`); },
      onMutation() {},
      readJsonBody: async () => body,
      requireLocalAdmin: () => true,
      sendJson(_res, status, payload) { response = { status, payload }; },
      shortVideoStore
    }
  );
  assert.equal(handled, true);
  return response;
}

async function verifyScannerExclusion() {
  const fixture = createFixture();
  try {
    const normal = writeMedia(fixture.root, "scan/normal.mp4", "normal-video");
    const quarantineVariant = SHORT_VIDEO_DELETE_QUARANTINE_DIR.toUpperCase();
    const quarantined = writeMedia(fixture.root, `${quarantineVariant}/foreign/pending.mp4`, "quarantined-video");
    const result = fixture.store.scan(fixture.root);
    assert.equal(result.scannedFiles, 1, "the filesystem scanner must skip case variants of the reserved quarantine tree");
    const db = openDb(fixture.dbPath);
    try {
      assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM short_videos WHERE source_path = ?").get(normal)?.count || 0), 1);
      assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM short_videos WHERE source_path = ?").get(quarantined)?.count || 0), 0);
    } finally {
      db.close();
    }
  } finally {
    closeFixture(fixture);
  }
}

async function verifyStartupRecoveryIsExplicit() {
  const fixture = createFixture({ openStore: false });
  try {
    const first = createShortVideoStore(storeOptions(fixture));
    first.summary();
    first.close();
    seedVideo(fixture.dbPath, { id: "probe", sourcePath: path.join(fixture.root, "missing-probe.mp4") });
    const db = openDb(fixture.dbPath);
    try {
      db.prepare(`
        INSERT INTO short_video_delete_jobs (
          id, status, phase, scope, anchor_id, video_ids_json, quarantine_token,
          owner_id, lease_until, created_at, updated_at
        ) VALUES ('startup-probe', 'running', 'planned', 'single', 'probe', '["probe"]',
                  'probe-token', '', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `).run();
      db.prepare(`
        INSERT INTO short_video_delete_reservations (
          job_id, kind, reservation_key, original_value, mutation_mode,
          released_at, created_at, updated_at
        ) VALUES ('startup-probe', 'video', 'probe', 'probe', '', '',
                  '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `).run();
    } finally {
      db.close();
    }
    const workerLikeStore = createShortVideoStore(storeOptions(fixture));
    workerLikeStore.summary();
    workerLikeStore.close();
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "running", "ordinary writable worker stores must not execute filesystem recovery on open");

    const runtimeLikeStore = createShortVideoStore(storeOptions(fixture));
    await runtimeLikeStore.recoverDeleteJobs();
    runtimeLikeStore.close();
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back", "the explicit runtime startup hook must recover pending delete jobs");
  } finally {
    closeFixture(fixture);
  }
}

async function verifyLeaseClaimFencing() {
  const fixture = createFixture({ openStore: false });
  let first = null;
  let recovery = null;
  try {
    const firstOwner = `short-video-delete-owner-${process.pid}-lease-first`;
    const recoveryOwner = `short-video-delete-owner-${process.pid}-lease-recovery`;
    first = createShortVideoStore({ ...storeOptions(fixture), deleteJobOwnerId: firstOwner });
    first.summary();
    const missing = path.join(fixture.root, "lease", "missing.mp4");
    seedVideo(fixture.dbPath, { id: "lease-probe", sourcePath: missing });
    const expiredLease = new Date(Date.now() - 60_000).toISOString();
    const db = openDb(fixture.dbPath);
    try {
      db.prepare(`
        INSERT INTO short_video_delete_jobs (
          id, status, phase, scope, anchor_id, video_ids_json, quarantine_token,
          owner_id, lease_until, version, created_at, updated_at
        ) VALUES ('lease-probe-job', 'running', 'planned', 'single', 'lease-probe',
                  '["lease-probe"]', 'lease-probe-token', ?, ?, 7,
                  '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `).run(firstOwner, expiredLease);
      db.prepare(`
        INSERT INTO short_video_delete_reservations (
          job_id, kind, reservation_key, original_value, mutation_mode,
          released_at, created_at, updated_at
        ) VALUES ('lease-probe-job', 'video', 'lease-probe', 'lease-probe', '', '',
                  '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `).run();
    } finally {
      db.close();
    }

    recovery = createShortVideoStore({ ...storeOptions(fixture), deleteJobOwnerId: recoveryOwner });
    const fenced = await recovery.recoverDeleteJobs({ jobId: "lease-probe-job" });
    assert.equal(fenced.job?.pending, true, "a registered live owner must remain exclusive even after its lease timestamp expires");
    assert.equal(fenced.job?.leaseExpired, true);
    assert.equal(fenced.job?.blockedByActiveOwner, true);
    assert.equal(fenced.job?.stalled, true);
    assert.equal(fenced.job?.recoverable, false);
    const stillOwned = jobRows(fixture.dbPath)[0];
    assert.equal(stillOwned.owner_id, firstOwner);
    assert.equal(stillOwned.lease_until, expiredLease);
    assert.equal(stillOwned.version, 7);
    assert.equal(stillOwned.status, "running");
    assert.equal(activeReservationCount(fixture.dbPath), 1);

    first.close();
    first = null;
    const afterClose = jobRows(fixture.dbPath)[0];
    assert.equal(afterClose?.status, "running", "close must not release an execution without its exact durable token");
    assert.equal(afterClose?.owner_id, firstOwner);
    const restarted = openDb(fixture.dbPath);
    try {
      restarted.prepare(`
        UPDATE short_video_delete_jobs
        SET owner_id = 'short-video-delete-owner-2147483647-dead'
        WHERE id = 'lease-probe-job' AND owner_id = ? AND execution_token = ''
      `).run(firstOwner);
    } finally {
      restarted.close();
    }
    await recovery.recoverDeleteJobs({ jobId: "lease-probe-job" });
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "rolled_back", "a provably dead previous process must remain recoverable");
    assert.equal(videoExists(fixture.dbPath, "lease-probe"), true);
    assertNoActiveReservations(fixture.dbPath);
  } finally {
    recovery?.close();
    first?.close();
    closeFixture(fixture);
  }
}

async function verifyQueuedCleanupWriterFence() {
  const fixture = createFixture();
  const signals = path.join(fixture.temp.tempDir, "queued-writer-signals");
  const readyPath = path.join(signals, "ready");
  const startPath = path.join(signals, "start");
  const attemptingPath = path.join(signals, "attempting");
  const writerResultPath = path.join(signals, "result.json");
  let child = null;
  let childClosePromise = null;
  try {
    fs.mkdirSync(signals);
    const source = writeMedia(fixture.root, "queued-writer/video.mp4", "queued-writer-video");
    seedVideo(fixture.dbPath, { id: "queued-writer-source", sourcePath: source });
    child = spawn(process.execPath, [
      QUEUED_WRITER_CHILD,
      fixture.dbPath,
      fixture.root,
      readyPath,
      startPath,
      attemptingPath,
      writerResultPath
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    childClosePromise = new Promise((resolve) => {
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    await waitForPath(readyPath, 5_000, () => child.exitCode !== null ? stderr || stdout : "");

    let writerAttemptedBeforeCleanupUnlink = false;
    fixture.hooks.beforeQuarantineCleanup = ({ ordinal }) => {
      if (ordinal !== 0) return;
      fs.writeFileSync(startPath, "start", { flag: "wx" });
      waitForPathSync(attemptingPath, 5_000);
      waitForPathSync(writerResultPath, 5_000);
      writerAttemptedBeforeCleanupUnlink = true;
    };

    const result = await fixture.store.deleteVideo("queued-writer-source");
    assert.equal(result.ok, true);
    assert.equal(writerAttemptedBeforeCleanupUnlink, true, "the official writer must revalidate after logical commit and before physical cleanup");
    const closed = await Promise.race([
      childClosePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`queued writer timed out: ${stderr || stdout}`)), 10_000))
    ]);
    assert.equal(closed.code, 0, `queued writer fixture failed: ${stderr || stdout}`);
    const writerResult = JSON.parse(fs.readFileSync(writerResultPath, "utf8"));
    assert.equal(writerResult.ok, false, "the queued writer must not insert after the cleanup lock is released");
    assert.equal(writerResult.code, "SHORT_VIDEO_PATH_WRITE_UNAVAILABLE");
    assert.match(writerResult.error, /短视频本地文件不可用/);
    assert.equal(countVideosBySourcePath(fixture.dbPath, source), 0);
    assert.equal(fs.existsSync(source), false);
    assert.equal(jobRows(fixture.dbPath)[0]?.status, "completed");
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);
    child = null;
  } finally {
    if (child) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (childClosePromise) {
        await Promise.race([
          childClosePromise,
          new Promise((resolve) => setTimeout(resolve, 5_000))
        ]);
      }
    }
    closeFixture(fixture);
  }
}

async function verifyKilledProcessRecovery(boundary, expectedStatus) {
  const fixture = createFixture({ openStore: false });
  let primaryError = null;
  try {
    const first = writeMedia(fixture.root, `${boundary}/first.mp4`, `${boundary}-first`);
    const second = writeMedia(fixture.root, `${boundary}/second.mp4`, `${boundary}-second`);
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: `${boundary}-1`, sourcePath: first });
    seedVideo(fixture.dbPath, { id: `${boundary}-2`, sourcePath: second });

    const child = spawn(process.execPath, [
      CHILD,
      fixture.dbPath,
      fixture.root,
      boundary,
      `${boundary}-1`,
      `${boundary}-2`
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const closePromise = new Promise((resolve) => {
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    await killAtBoundary(child, boundary, closePromise);

    const before = jobRows(fixture.dbPath)[0];
    assert(before, `the ${boundary} child must persist a journal row before it is killed`);
    const interruptedItems = deleteItemRows(fixture.dbPath);
    if (["guard_half_written", "guard_pre_publish"].includes(boundary)) {
      const interrupted = interruptedItems.filter((item) => item.state === "isolating"
        && !fs.existsSync(item.original_path)
        && fs.existsSync(item.quarantine_path));
      assert.equal(interrupted.length, 1, `${boundary} must stop after media isolation and before guard journal persistence`);
      const prepared = fs.readdirSync(path.dirname(interrupted[0].quarantine_path))
        .filter((name) => name.endsWith(".prepared"));
      assert.equal(prepared.length, 1, `${boundary} must leave exactly one owned prepared guard temp`);
      const preparedBytes = fs.readFileSync(path.join(path.dirname(interrupted[0].quarantine_path), prepared[0]), "utf8");
      if (boundary === "guard_half_written") {
        assert.equal(preparedBytes, "FANHAO_SHORT", "the half-write fixture must stop with durable partial guard bytes");
      } else {
        assert.equal(
          preparedBytes,
          `FANHAO_SHORT_VIDEO_DELETE_GUARD:${before.id}:${before.quarantine_token}:${interrupted[0].ordinal}`,
          "the pre-publish fixture must stop after the complete guard bytes are fsynced"
        );
      }
    }
    if (boundary === "fallback_guard_half_written") {
      const interrupted = interruptedItems.filter((item) => item.state === "isolating"
        && item.guard_publish_mode === "exclusive_create"
        && item.guard_publish_identity_json
        && fs.existsSync(item.original_path)
        && fs.existsSync(item.quarantine_path));
      assert.equal(interrupted.length, 1, "exclusive fallback half-write must retain one journaled destination identity");
      assert.equal(
        fs.readFileSync(interrupted[0].original_path, "utf8"),
        "FANHAO_SHORT_VIDEO_D",
        "the second destination write must stop with durable guard-prefix bytes"
      );
      const publicationIdentity = JSON.parse(interrupted[0].guard_publish_identity_json);
      const partialIdentity = fs.lstatSync(interrupted[0].original_path, { bigint: true });
      assert.equal(String(partialIdentity.dev), String(publicationIdentity.dev));
      assert.equal(String(partialIdentity.ino), String(publicationIdentity.ino));
      assert.equal(String(publicationIdentity.size), "0", "the intent must record identity before the first destination byte");
    }
    if (boundary === "fallback_guard_published") {
      const interrupted = interruptedItems.filter((item) => item.state === "isolating"
        && item.guard_publish_mode === "exclusive_create"
        && fs.existsSync(item.original_path)
        && fs.existsSync(item.quarantine_path));
      assert.equal(interrupted.length, 1, "fallback publish must persist its mode before the child is killed");
      const prepared = fs.readdirSync(path.dirname(interrupted[0].quarantine_path))
        .map((name) => path.join(path.dirname(interrupted[0].quarantine_path), name))
        .find((name) => name.endsWith(".prepared"));
      assert(prepared, "fallback publish must retain the prepared guard across SIGKILL");
      const sourceEntry = fs.lstatSync(interrupted[0].original_path, { bigint: true });
      const preparedEntry = fs.lstatSync(prepared, { bigint: true });
      assert.notEqual(String(sourceEntry.ino), String(preparedEntry.ino), "exclusive-create guards must use independent inodes");
    }
    if (boundary === "post_cleanup_unlinks_pre_journal") {
      assert.equal(before.status, "cleanup_pending");
      assert.equal(before.phase, "cleanup");
      const interrupted = interruptedItems.filter((item) => item.state === "cleaning"
        && !fs.existsSync(item.original_path)
        && !fs.existsSync(item.quarantine_path));
      assert.equal(interrupted.length, 1, "the cleanup fixture must stop after both unlinks and before the item journal update commits");
    }
    if (boundary === "restore_renamed_pre_journal") {
      const interrupted = interruptedItems.filter((item) => item.state === "restoring"
        && fs.existsSync(item.original_path)
        && !fs.existsSync(item.quarantine_path));
      assert.equal(interrupted.length, 1, "restore crash fixture must stop after quarantine rename and before the restored checkpoint");
    }
    const expectedCommitted = expectedStatus === "completed";
    assert.equal(videoExists(fixture.dbPath, `${boundary}-1`), !expectedCommitted);
    assert.equal(videoExists(fixture.dbPath, `${boundary}-2`), !expectedCommitted);

    const recovery = createShortVideoStore(storeOptions(fixture));
    if (boundary === "fallback_guard_published") {
      const db = openDb(fixture.dbPath);
      try {
        db.prepare(`
          UPDATE short_video_delete_items
          SET guard_publish_mode = ''
          WHERE state = 'isolating' AND guard_publish_mode = 'exclusive_create'
        `).run();
      } finally {
        db.close();
      }
      const manualStatus = await recovery.recoverDeleteJobs();
      const manualJob = manualStatus.jobs.find((job) => job.id === before.id);
      assert.equal(manualJob?.manualInterventionRequired, true);
      assert.equal(manualJob?.recoverable, false);
      assert.equal(manualJob?.retryable, false);
      assert.equal(jobRows(fixture.dbPath)[0]?.status, "rollback_pending");
      assert.equal(jobRows(fixture.dbPath)[0]?.error_code, "SHORT_VIDEO_DELETE_GUARD_MODE_MISSING");
      assert.equal(activeReservationCount(fixture.dbPath) > 0, true);
      const restoreMode = openDb(fixture.dbPath);
      try {
        const repairItem = interruptedItems.find((item) => item.guard_publish_mode === "exclusive_create");
        assert(repairItem, "the interrupted fallback item must be present in the pre-corruption journal snapshot");
        const repaired = restoreMode.prepare(`
          UPDATE short_video_delete_items
          SET guard_publish_mode = 'exclusive_create'
          WHERE job_id = ? AND ordinal = ? AND guard_publish_mode = ''
        `).run(before.id, repairItem.ordinal);
        assert.equal(Number(repaired.changes || 0), 1, "manual mode repair must target exactly the interrupted item");
      } finally {
        restoreMode.close();
      }
      await recovery.recoverDeleteJobs();
      assert.equal(
        jobRows(fixture.dbPath)[0]?.status,
        "rollback_pending",
        "automatic recovery must skip a manual-intervention job even after the fixture repairs its guard mode"
      );
    }

    // Production passes skipStartupMaintenance=true. Opening through this call
    // must still run delete recovery before serving ordinary store work.
    await recovery.recoverDeleteJobs(boundary === "fallback_guard_published" ? { jobId: before.id } : undefined);

    const recovered = jobRows(fixture.dbPath)[0];
    assert.equal(recovered?.status, expectedStatus, `${boundary} recovery must converge to ${expectedStatus}`);
    if (expectedCommitted) {
      assert.equal(fs.existsSync(first), false, "post-commit recovery must never restore a file without its deleted DB row");
      assert.equal(fs.existsSync(second), false);
    } else {
      assert.equal(fs.readFileSync(first, "utf8"), `${boundary}-first`, "pre-commit recovery must restore the original bytes");
      assert.equal(fs.readFileSync(second, "utf8"), `${boundary}-second`);
    }
    assertNoActiveReservations(fixture.dbPath);
    assertNoQuarantine(fixture.root);

    await recovery.recoverDeleteJobs();
    assert.equal(recovery.close(), true, `${boundary} recovery must release its database handles`);
    assert.equal(jobRows(fixture.dbPath)[0]?.status, expectedStatus, "recovery must be idempotent");
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      closeFixture(fixture);
    } catch (cleanupError) {
      if (!primaryError) throw cleanupError;
      console.error(`fixture cleanup also failed after ${boundary}: ${cleanupError?.message || cleanupError}`);
    }
  }
}

async function verifyExclusiveGuardOpenWithoutIdentityFailsClosed() {
  const killed = await prepareKilledExclusiveGuardBoundary(
    "fallback_guard_open_pre_identity",
    "open-pre-identity"
  );
  let recovery = null;
  try {
    assert.equal(killed.item.guard_publish_mode, "exclusive_create");
    assert.equal(killed.item.guard_publish_identity_json, "");
    assert.equal(fs.statSync(killed.item.original_path).size, 0, "open(wx) must precede every destination byte");
    const before = new Map([
      [killed.item.original_path, fs.readFileSync(killed.item.original_path)],
      [killed.item.quarantine_path, fs.readFileSync(killed.item.quarantine_path)],
      [killed.preparedPath, fs.readFileSync(killed.preparedPath)]
    ]);

    recovery = createShortVideoStore(storeOptions(killed.fixture));
    const status = await recovery.recoverDeleteJobs({ jobId: killed.job.id });
    assert.equal(status.job?.manualInterventionRequired, true);
    assert.equal(status.job?.recoverable, false);
    assert.equal(status.job?.retryable, false);
    const failed = jobRows(killed.fixture.dbPath)[0];
    assert.equal(failed?.status, "rollback_pending");
    assert.equal(failed?.error_code, "SHORT_VIDEO_DELETE_GUARD_PUBLISH_IDENTITY_MISSING");
    assert.equal(activeReservationCount(killed.fixture.dbPath) > 0, true);
    for (const [targetPath, bytes] of before) {
      assert.equal(fs.existsSync(targetPath), true);
      assert.deepEqual(fs.readFileSync(targetPath), bytes, "unproven open-to-checkpoint state must remain untouched");
    }
  } finally {
    recovery?.close();
    closeFixture(killed.fixture);
  }
}

async function verifyExclusiveGuardPartialReplacementFailsClosed() {
  const killed = await prepareKilledExclusiveGuardBoundary(
    "fallback_guard_half_written",
    "partial-replaced"
  );
  let recovery = null;
  try {
    assert(killed.item.guard_publish_identity_json);
    const intendedIdentity = JSON.parse(killed.item.guard_publish_identity_json);
    const partialBytes = fs.readFileSync(killed.item.original_path);
    const replacementPath = `${killed.item.original_path}.replacement`;
    fs.writeFileSync(replacementPath, partialBytes, { flag: "wx" });
    const replacementIdentity = fs.lstatSync(replacementPath, { bigint: true });
    fs.unlinkSync(killed.item.original_path);
    fs.renameSync(replacementPath, killed.item.original_path);
    assert.notEqual(String(replacementIdentity.ino), String(intendedIdentity.ino));
    const quarantineBytes = fs.readFileSync(killed.item.quarantine_path);
    const preparedBytes = fs.readFileSync(killed.preparedPath);

    recovery = createShortVideoStore(storeOptions(killed.fixture));
    const status = await recovery.recoverDeleteJobs({ jobId: killed.job.id });
    assert.equal(status.job?.manualInterventionRequired, true);
    assert.equal(status.job?.recoverable, false);
    assert.equal(status.job?.retryable, false);
    const failed = jobRows(killed.fixture.dbPath)[0];
    assert.equal(failed?.status, "rollback_pending");
    assert.equal(failed?.error_code, "SHORT_VIDEO_DELETE_GUARD_REPLACED");
    assert.equal(activeReservationCount(killed.fixture.dbPath) > 0, true);
    assert.deepEqual(fs.readFileSync(killed.item.original_path), partialBytes, "replacement destination must not be removed");
    assert.deepEqual(fs.readFileSync(killed.item.quarantine_path), quarantineBytes);
    assert.deepEqual(fs.readFileSync(killed.preparedPath), preparedBytes);
  } finally {
    recovery?.close();
    closeFixture(killed.fixture);
  }
}

async function prepareKilledExclusiveGuardBoundary(boundary, suffix) {
  const fixture = createFixture({ openStore: false });
  try {
    const videoId = `exclusive-${suffix}`;
    const source = writeMedia(fixture.root, `exclusive/${suffix}.mp4`, `exclusive-${suffix}-media`);
    const initializer = createShortVideoStore(storeOptions(fixture));
    initializer.summary();
    initializer.close();
    seedVideo(fixture.dbPath, { id: videoId, sourcePath: source });
    const child = spawn(process.execPath, [CHILD, fixture.dbPath, fixture.root, boundary, videoId], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    const closePromise = new Promise((resolve) => {
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    await killAtBoundary(child, boundary, closePromise);
    const job = jobRows(fixture.dbPath)[0];
    const item = deleteItemFullRow(fixture.dbPath);
    assert(job && item);
    const preparedPath = fs.readdirSync(path.dirname(item.quarantine_path))
      .map((name) => path.join(path.dirname(item.quarantine_path), name))
      .find((name) => name.endsWith(".prepared"));
    assert(preparedPath);
    return { fixture, job, item, preparedPath };
  } catch (error) {
    closeFixture(fixture);
    throw error;
  }
}

async function killAtBoundary(child, boundary, closePromise) {
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const deadline = Date.now() + 15_000;
  while (!stdout.includes(`BOUNDARY:${boundary}\n`)) {
    if (child.exitCode !== null) throw new Error(`fault child exited before ${boundary}: ${stderr || stdout}`);
    if (Date.now() >= deadline) {
      child.kill("SIGKILL");
      await Promise.race([closePromise, new Promise((resolve) => setTimeout(resolve, 5_000))]);
      throw new Error(`timed out waiting for delete boundary ${boundary}: ${stderr || stdout}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  child.kill("SIGKILL");
  const closed = await Promise.race([
    closePromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`fault child did not exit after SIGKILL at ${boundary}`)), 5_000))
  ]);
  assert(closed.signal || closed.code !== 0, `fault child must not exit normally at ${boundary}`);
}

async function waitForPath(targetPath, timeoutMs, earlyExitMessage = () => "") {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(targetPath)) {
    const message = earlyExitMessage();
    if (message) throw new Error(`fixture exited before ${targetPath}: ${message}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for fixture path: ${targetPath}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function waitForPathSync(targetPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const waitState = new Int32Array(new SharedArrayBuffer(4));
  while (!fs.existsSync(targetPath)) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for queued writer path: ${targetPath}`);
    Atomics.wait(waitState, 0, 0, 10);
  }
}

function createFixture(options = {}) {
  const temp = createVerifiedTempDir("fanhao-short-video-delete-");
  const root = path.join(temp.tempDir, "media");
  fs.mkdirSync(root);
  const fixture = {
    temp,
    root,
    dbPath: path.join(temp.tempDir, "short-videos.sqlite"),
    coverDbPath: path.join(temp.tempDir, "short-video-covers.sqlite"),
    coverCacheDir: path.join(temp.tempDir, "legacy-covers"),
    hooks: {},
    busyTimeoutMs: options.busyTimeoutMs || 250,
    store: null
  };
  if (options.openStore !== false) {
    fixture.store = createShortVideoStore(storeOptions(fixture));
    fixture.store.summary();
  }
  return fixture;
}

function storeOptions(fixture) {
  return {
    dbPath: fixture.dbPath,
    coverDbPath: fixture.coverDbPath,
    coverCacheDir: fixture.coverCacheDir,
    roots: [fixture.root],
    busyTimeoutMs: fixture.busyTimeoutMs,
    deleteJobTestHooks: fixture.hooks,
    deleteJobWarn() {},
    skipStartupMaintenance: true
  };
}

function closeFixture(fixture) {
  try {
    fixture.store?.close();
  } finally {
    fixture.temp.cleanup();
  }
}

function seedVideo(dbPath, { id, sourcePath, coverPath = "", musicPath = "", dataPath = "", title = "" }) {
  const db = openDb(dbPath);
  try {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO short_videos (
        id, source_path, cover_path, music_path, data_path, title, file_name,
        imported_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, sourcePath, coverPath, musicPath, dataPath, title, path.basename(sourcePath), now, now);
  } finally {
    db.close();
  }
}

function seedAsset(dbPath, id, videoId, localPath) {
  const db = openDb(dbPath);
  try {
    db.prepare(`
      INSERT INTO short_video_assets (id, video_id, asset_type, local_path)
      VALUES (?, ?, 'poster', ?)
    `).run(id, videoId, localPath);
  } finally {
    db.close();
  }
}

function writeMedia(root, relativePath, content) {
  const target = path.join(root, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

function openDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 250; PRAGMA foreign_keys = ON");
  return db;
}

function videoExists(dbPath, id) {
  const db = openDb(dbPath);
  try {
    return Boolean(db.prepare("SELECT 1 FROM short_videos WHERE id = ?").get(id));
  } finally {
    db.close();
  }
}

function countVideosBySourcePath(dbPath, sourcePath) {
  const db = openDb(dbPath);
  try {
    return Number(db.prepare("SELECT COUNT(*) AS count FROM short_videos WHERE source_path = ?").get(sourcePath)?.count || 0);
  } finally {
    db.close();
  }
}

function countVideosWithPrefix(dbPath, prefix) {
  const db = openDb(dbPath);
  try {
    return Number(db.prepare("SELECT COUNT(*) AS count FROM short_videos WHERE id LIKE ?").get(`${prefix}%`)?.count || 0);
  } finally {
    db.close();
  }
}

function jobRows(dbPath) {
  const db = openDb(dbPath);
  try {
    return db.prepare("SELECT * FROM short_video_delete_jobs ORDER BY created_at DESC, id DESC").all();
  } finally {
    db.close();
  }
}

function deleteItemRows(dbPath) {
  const db = openDb(dbPath);
  try {
    return db.prepare(`
      SELECT ordinal, state, original_path, quarantine_path, guard_identity_json,
             guard_publish_mode, guard_publish_provenance, guard_publish_identity_json
      FROM short_video_delete_items
      ORDER BY ordinal
    `).all();
  } finally {
    db.close();
  }
}

function deleteItemFullRow(dbPath) {
  const db = openDb(dbPath);
  try {
    return db.prepare("SELECT * FROM short_video_delete_items ORDER BY ordinal LIMIT 1").get() || null;
  } finally {
    db.close();
  }
}

function deleteItemAllRows(dbPath) {
  const db = openDb(dbPath);
  try {
    return db.prepare("SELECT * FROM short_video_delete_items ORDER BY job_id, ordinal").all();
  } finally {
    db.close();
  }
}

function activeReservationCount(dbPath) {
  const db = openDb(dbPath);
  try {
    return Number(db.prepare("SELECT COUNT(*) AS count FROM short_video_delete_reservations WHERE released_at = ''").get()?.count || 0);
  } finally {
    db.close();
  }
}

function assertNoActiveReservations(dbPath) {
  assert.equal(activeReservationCount(dbPath), 0, "a terminal delete job must release every reservation");
}

function assertLegacyDeleteResultFields(result) {
  for (const key of SUCCESS_KEYS) {
    assert(Object.hasOwn(result, key), `delete result must preserve legacy field ${key}`);
  }
}

function assertNoQuarantine(root) {
  assert.equal(
    fs.existsSync(path.join(root, SHORT_VIDEO_DELETE_QUARANTINE_DIR)),
    false,
    "a converged job must not leave quarantine or evidence state"
  );
}

function fsActionCount(dbPath) {
  const db = openDb(dbPath);
  try {
    return Number(db.prepare("SELECT COUNT(*) AS count FROM short_video_delete_fs_actions").get()?.count || 0);
  } finally {
    db.close();
  }
}

function fsActionRows(dbPath) {
  const db = openDb(dbPath);
  try {
    return db.prepare("SELECT * FROM short_video_delete_fs_actions ORDER BY created_at, action_key").all();
  } finally {
    db.close();
  }
}

function relative(root, value) {
  return path.relative(root, value);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
