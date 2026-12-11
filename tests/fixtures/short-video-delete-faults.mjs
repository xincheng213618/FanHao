import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Only the fault-injected copies receive these callbacks. The app and ordinary
// regression tests load the original modules. The callbacks interrupt real
// transactions and filesystem operations at states a public API cannot pause.
const root = new URL("../../src/modules/short-videos/server/", import.meta.url);
const variant = file => new URL(`${file}?delete-fault-fixture`, root).href;
const redirect = (source, file) => only(source, JSON.stringify(`./${file}`), JSON.stringify(variant(file)));
const instrument = new Map([
  [variant("delete-job-service.js"), instrumentDeleteService],
  [variant("store.js"), instrumentDeleteStore],
  [variant("runtime.js"), source => only(only(redirect(source, "store.js"), "  watchWriterOptions = {},",
    "  watchWriterOptions = {},\n  deleteFaults,"), "    busyTimeoutMs: schemaBusyTimeoutMs\n  });",
    "    busyTimeoutMs: schemaBusyTimeoutMs,\n    deleteJobTestHooks: deleteFaults\n  });")]
]);

const loader = registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    const transform = instrument.get(url);
    if (!transform) return loaded;
    const source = String(loaded.source).replaceAll("\r\n", "\n");
    return { ...loaded, source: transform(source) };
  }
});

let createShortVideoStore, createShortVideosRuntime;
try {
  ({ createShortVideoStore } = await import(variant("store.js")));
  ({ createShortVideosRuntime } = await import(variant("runtime.js")));
} finally {
  loader.deregister();
}
export { createShortVideoStore, createShortVideosRuntime };

function only(source, anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, `delete fixture anchor must occur once: ${anchor}`);
  return source.replace(anchor, () => replacement);
}

function instrumentDeleteStore(source) {
  const removeCovers = "(videoIds, receipt) => coverBlobDatabase.removeMany(videoIds, receipt)";
  return only(redirect(source, "delete-job-service.js"), `    deleteStoredCovers: ${removeCovers},`,
    `    deleteStoredCovers: options.deleteJobDeleteStoredCovers || (${removeCovers}),
    fsOps: options.deleteJobFsOps,
    hooks: options.deleteJobTestHooks,
    leaseDurationMs: options.deleteJobLeaseDurationMs,
    now: options.deleteJobNow,
    ownerId: options.deleteJobOwnerId,
    keyedTerminalRetentionMs: options.deleteJobKeyedRetentionMs,
    terminalJobLimit: options.deleteJobTerminalLimit,
    warn: options.deleteJobWarn || console.warn,`);
}

function instrumentDeleteService(input) {
  let source = input;
  function replace(anchor, replacement) { source = only(source, anchor, replacement); }
  function before(anchor, code) { replace(anchor, `${code}\n${anchor}`); }
  function after(anchor, code) { replace(anchor, `${anchor}\n${code}`); }
  const pause = (name, data) => `if (hooks.${name}) await hooks.${name}(${data});`;

  after("  fsOps = fs,", "  hooks = {},");
  replace("{ targetVideoIds = [], jobId } = {})", "{ targetVideoIds = [], jobId, phase } = {})");
  after("const referenceSnapshot = await buildTargetedReferenceSnapshot(db, {", '        phase: "plan",');
  const snapshot = "await buildTargetedReferenceSnapshot(db, { jobId });\n    beginImmediate(db);";
  const commit = "preparedItems.set(item.ordinal, await assertItemReadyForCommit(item, job));\n    }\n    " + snapshot;
  replace(commit, commit.replace("{ jobId }", '{ jobId, phase: "commit" }'));
  replace(snapshot, snapshot.replace("{ jobId }", '{ jobId, phase: "cleanup" }'));
  after("    for (const row of unresolvedReferenceRows(db)) remember(row);",
    `    ${pause("afterReferenceSnapshot", "{ targetVideoIds, jobId, phase }")}`);

  const work = "        await isolatePlannedFiles(db, job.id);\n        await commitRows(db, job.id);";
  replace(work, `        ${pause("afterPlanPersisted", "publicJob(job)")}
        await isolatePlannedFiles(db, job.id);
        ${pause("afterAllIsolated", "publicJob(readJob(db, job.id))")}
        await commitRows(db, job.id);
        ${pause("afterDatabaseCommit", "publicJob(readJob(db, job.id))")}`);
  before("  async function persistPlan(", "  function publicJob(row) { return row ? { id: row.id, status: row.status, phase: row.phase } : null; }\n");
  after('        rememberPending(db, current.id, "rollback_pending", "rollback", error);',
    `        ${pause("afterDeletePendingRemembered", '{ jobId: current.id, errorCode: String(error?.code || "SHORT_VIDEO_DELETE_FAILED") }')}`);
  after("    const items = await planItems(db, jobId, token, preRows, preReferences);",
    `    ${pause("beforePlanTransaction", '{ jobId, scope: String(options.scope || "single"), videoIds: requestedIds.slice() }')}`);

  before("      const isolated = await publishManagedFileNoReplaceAndCaptureSource(",
    `      ${pause("afterItemIsolationIntent", "{ jobId, ordinal: item.ordinal }")}`);
  for (const [checkpoint, hook] of [["隔离文件检查点 CAS 失败", "afterItemIsolated"], ["隔离文件清理检查点 CAS 失败", "afterItemCleaned"]]) {
    const start = source.indexOf(checkpoint);
    assert(start >= 0 && source.indexOf(checkpoint, start + 1) < 0, `delete fixture checkpoint: ${checkpoint}`);
    const end = "        throw error;\n      }";
    const location = source.indexOf(end, start);
    assert(location >= 0 && location - start < 280, `delete fixture post-commit boundary: ${checkpoint}`);
    source = source.slice(0, location + end.length) + `\n      ${pause(hook, "{ jobId, ordinal: planned.ordinal }")}`
      + source.slice(location + end.length);
  }
  after("      const job = claim(db, jobId, token);\n      if (!job) return readJob(db, jobId);",
    "      if (ownsExecution && hooks.afterRecoveryClaim) await hooks.afterRecoveryClaim({ jobId });");
  replace("      assertCleanupCandidateCheap(job, item, candidate);\n      const action = beginFsAction(\n",
    `      assertCleanupCandidateCheap(job, item, candidate);\n      ${pause("beforeQuarantineCleanup", "{ jobId: job.id, ordinal: item.ordinal }")}\n      const action = beginFsAction(\n`);
  before("      removeOwnedGuardTemp(db, job, item);\n      return restored;",
    `      ${pause("afterRestoreRenamed", "{ jobId: job.id, ordinal: item.ordinal }")}`);
  after('    checkpointGuardPublishMode(db, job.id, ordinal, "", GUARD_PUBLISH_HARDLINK);',
    `    ${pause("beforeGuardPublish", "{ jobId: job.id, ordinal, originalPath }")}`);
  before("        checkpointExclusiveGuardPublishIdentity(db, job.id, ordinal, publicationIdentity);",
    `        ${pause("afterExclusiveGuardOpen", "{ jobId: job.id, ordinal, originalPath }")}`);

  const cleanup = "      result.deletedStoredCovers = Number(deleteStoredCovers?.(videoIds(job), coverDeleteReceipt(job)) || 0);";
  const cleanupStart = "    const result = sanitizedJobResult(job);\n    try {\n" + cleanup;
  replace(cleanupStart, `    const result = sanitizedJobResult(job);
    let fixtureCoverCleanupCompleted = false;
    try {
      ${pause("beforeLogicalCoverCleanup", '{ jobId: String(job.id || "") }')}
${cleanup}
      fixtureCoverCleanupCompleted = true;`);
  before("    const finalResult = sanitizedJobResult({ ...job, result_json: JSON.stringify(result) }, result);",
    '    if (fixtureCoverCleanupCompleted && hooks.afterLogicalCoverCleanup) await hooks.afterLogicalCoverCleanup({ jobId: String(job.id || ""), deletedStoredCovers: Number(result.deletedStoredCovers || 0) });');

  const fsAction = boundary => `hooks.afterFsActionSystemCall?.({ jobId: job.id, ordinal: Number(action.ordinal), kind: action.kind, boundary: "${boundary}" });`;
  after("      fsOps.renameSync(action.source_path, action.evidence_path);", `      ${fsAction("captured")}`);
  after("        fsOps.linkSync(sourcePath, targetPath);",
    '        hooks.afterFsActionSystemCall?.({ jobId: job.id, ordinal: Number(item.ordinal), kind, boundary: "linked" });');
  for (const [anchor, boundary] of [["Number(after.nlink || 0)", "released"], ["String(after.nlink || \"\")", "evidence_unlinked"]]) {
    const unlink = "      fs.unlinkSync(action.evidence_path);\n";
    const check = `      const after = captureIdentity(fsOps.fstatSync(handle, { bigint: true }));\n      if (${anchor}`;
    replace(unlink + check, `${unlink}      ${fsAction(boundary)}\n${check}`);
  }
  const neutralizing = /( +)const neutralized = captureIdentity\(fsOps\.fstatSync\(handle, \{ bigint: true \}\)\);\n\1action = updateFsAction\(db, job, action, "neutralized", neutralized\);/g;
  assert.equal([...source.matchAll(neutralizing)].length, 2, "both neutralization checkpoints must be instrumented");
  source = source.replace(neutralizing, (match, indent) => `${indent}${fsAction("neutralized")}\n${match}\n${indent}hooks.afterFsActionNeutralized?.({ jobId: job.id, ordinal: Number(action.ordinal), kind: action.kind });`);
  return source;
}
