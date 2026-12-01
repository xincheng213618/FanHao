import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createFileWorkflowService } from "../src/modules/fanhao/server/workflows/file-workflow-service.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const temporary = createVerifiedTempDir("fanhao-file-workflows-");
const root = temporary.tempDir;
const source = path.join(root, "incoming"), target = path.join(root, "organized"), state = path.join(root, "state");
fs.mkdirSync(source); fs.mkdirSync(target);
const indexed = [];
const service = createFileWorkflowService({ dataDir: state, roots: [source, target], indexedPaths: () => indexed });
const write = (name, data) => { const file = path.join(source, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };
async function settle(id, owner = service) {
  for (let i = 0; i < 200; i++) { const job = owner.detail(id); if (!["running", "stopping"].includes(job.status)) return job; await delay(20); }
  throw new Error("Workflow did not settle");
}
try {
  write("ABC-123-U.mp4", "fixture-video");
  write("XYZ-456/part.mp4", "unfinished"); write("XYZ-456/part.mp4.aria2", "download-marker");
  write("readme.txt", "unrecognized");
  const indexedFile = write("DEF-222.mp4", "indexed"); indexed.push(indexedFile);
  const preview = await service.preview({ kind: "organize", source, target });
  assert.equal(preview.totalFiles, 1);
  assert.equal(preview.skippedFiles, 4);
  assert.equal(fs.readdirSync(target).length, 0, "preview must not write media");
  assert(fs.existsSync(path.join(source, "ABC-123-U.mp4")));
  service.run(preview.id); service.run(preview.id);
  const completed = await settle(preview.id);
  assert.equal(completed.status, "completed");
  assert.equal(completed.completedFiles, 1);
  assert.equal(fs.readFileSync(path.join(target, "ABC-123", "ABC-123-U.mp4"), "utf8"), "fixture-video");
  assert(!fs.existsSync(path.join(source, "ABC-123-U.mp4")));
  assert(fs.existsSync(indexedFile));
  assert.equal(service.run(preview.id).status, "completed", "completed commands are idempotent");

  const drift = write("GHI-789.mp4", "before");
  const driftPlan = await service.preview({ kind: "organize", source, target });
  fs.appendFileSync(drift, " changed");
  service.run(driftPlan.id);
  assert.equal((await settle(driftPlan.id)).status, "blocked");
  assert(fs.existsSync(drift), "source drift must never remove the source");

  const conflictPlan = await service.preview({ kind: "organize", source, target });
  const conflict = path.join(target, "GHI-789", "GHI-789.mp4");
  fs.mkdirSync(path.dirname(conflict), { recursive: true }); fs.writeFileSync(conflict, "existing");
  service.run(conflictPlan.id);
  assert.equal((await settle(conflictPlan.id)).status, "blocked");
  assert.equal(fs.readFileSync(conflict, "utf8"), "existing");
  assert(fs.existsSync(drift));

  await assert.rejects(service.preview({ kind: "migrate", source, target: source }), /包含/);
  await assert.rejects(service.preview({ kind: "migrate", source, target: path.join(root, "outside") }), /允许/);
  const restored = createFileWorkflowService({ dataDir: state, roots: [source, target] });
  assert.equal(restored.detail(preview.id).status, "completed");
  assert(restored.list().length >= 3);
  await restored.close();

  await assert.rejects(service.preview({ kind: "migrate", source: {}, target }), /完整路径/);
  for (const phase of ["copying", "copied", "published", "source-removed", "done"]) await verifyRecovery(phase);
  await verifyStopAndLocks();
  for (const versioned of [true, false]) await verifyIndexChangeDuringCopy(versioned);
  for (const changed of ["source", "target"]) await verifyFileChangeDuringFinalHash(changed);
  for (const phase of ["stat", "scan", "stat-error"]) await verifyPreviewShutdown(phase);
  await verifyLinkedPaths();
  verifyCliIndexedGuard();
  console.log("file-workflows CLI: preview, verified move, conflict, drift, indexed guard, crash recovery, pause/resume, lock exclusion and preview shutdown passed");
} finally {
  await service.close();
  temporary.cleanup();
}

async function verifyPreviewShutdown(phase) {
  const fixture = path.join(root, `preview-close-${phase}`), incoming = path.join(fixture, "incoming"), destination = path.join(fixture, "destination"), dataDir = path.join(fixture, "state");
  const nested = path.join(incoming, "nested"), file = path.join(nested, "fixture.txt");
  fs.mkdirSync(nested, { recursive: true }); fs.mkdirSync(destination);
  fs.writeFileSync(file, "preview-shutdown-fixture");
  let indexReads = 0;
  const owner = createFileWorkflowService({ dataDir, roots: [incoming, destination], indexedPaths() { indexReads += 1; return []; } });
  const operation = phase === "scan" ? "lstat" : "stat", blockedPath = phase === "scan" ? file : incoming;
  const ioError = Object.assign(new Error("controlled preview stat failure"), { code: "EIO" });
  const original = fsp[operation];
  let entered, release;
  const blocked = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  fsp[operation] = async (...args) => {
    const result = await original(...args);
    if (args[0] === blockedPath) {
      entered(); await gate;
      if (phase === "stat-error") throw ioError;
    }
    return result;
  };
  let outcome;
  const closing = [];
  try {
    outcome = owner.preview({ kind: "migrate", source: incoming, target: destination })
      .then(value => ({ value }), error => ({ error }));
    await blocked;
    const readsAtStop = indexReads;
    let closed = 0;
    closing.push(owner.close().then(() => { closed += 1; }));
    closing.push(owner.close().then(() => { closed += 1; }));
    // Flush queued completions without timing-dependent sleeps. Neither close
    // may resolve while the existing filesystem operation still owns its gate.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, 0, `${phase}: close must wait for the active preview`);
    await assert.rejects(owner.preview({ kind: "migrate", source: incoming, target: destination }), /已有任务/);
    release();
    const result = await outcome;
    if (phase === "stat-error") assert.equal(result.error, ioError, "the preview caller must retain the original I/O failure");
    else {
      assert.equal(result.error?.statusCode, 503, `${phase}: the preview caller must receive cancellation`);
      assert.match(result.error.message, /预览已取消/);
    }
    await Promise.all(closing);
    assert.equal(closed, 2, "repeated close calls must drain the same preview");
    assert.equal(indexReads, readsAtStop, "shutdown must not call indexedPaths again");
    assert.equal(fs.existsSync(path.join(dataDir, "file-workflows")), false, "a cancelled preview must not write a journal");
    assert.equal(fs.readFileSync(file, "utf8"), "preview-shutdown-fixture");
    assert.deepEqual(fs.readdirSync(destination), [], "preview shutdown must not move media");
    await owner.close();
  } finally {
    release();
    fsp[operation] = original;
    await outcome;
    await Promise.allSettled(closing);
    await owner.close();
  }
}

async function verifyLinkedPaths() {
  const fixture = path.join(root, "links"), incoming = path.join(fixture, "incoming"), destination = path.join(fixture, "destination"), alias = path.join(fixture, "alias");
  fs.mkdirSync(incoming, { recursive: true }); fs.mkdirSync(destination);
  const file = path.join(incoming, "ABC-123.mp4"); fs.writeFileSync(file, "indexed-real-path");
  fs.symlinkSync(incoming, alias, process.platform === "win32" ? "junction" : "dir");
  const owner = createFileWorkflowService({ dataDir: path.join(fixture, "state"), roots: [alias, destination], indexedPaths: () => [file] });
  try {
    const plan = await owner.preview({ kind: "migrate", source: alias, target: destination });
    assert.equal(plan.totalFiles, 0, "a root alias must not bypass the indexed-file guard");
    assert(plan.items[0].reason.includes("已入库"));
  } finally { await owner.close(); fs.unlinkSync(alias); }
}

function verifyCliIndexedGuard() {
  const fixture = path.join(root, "cli"), incoming = path.join(fixture, "incoming"), destination = path.join(fixture, "destination"), data = path.join(fixture, "state");
  fs.mkdirSync(incoming, { recursive: true }); fs.mkdirSync(destination);
  const file = path.join(incoming, "ABC-123.mp4"); fs.writeFileSync(file, "indexed-cli-fixture");
  const database = path.join(fixture, "core.sqlite"), db = new DatabaseSync(database);
  db.exec("CREATE TABLE local_files(file_path TEXT)"); db.prepare("INSERT INTO local_files VALUES (?)").run(file); db.close();
  const cli = fileURLToPath(new URL("../tools/fanhao_file_workflows.mjs", import.meta.url));
  const output = execFileSync(process.execPath, [cli, "--data-dir", data, "--core-db", database, "--root", incoming, "--root", destination, "--source", incoming, "--target", destination], { encoding: "utf8", windowsHide: true });
  assert.equal(JSON.parse(output).totalFiles, 0); assert(fs.existsSync(file));
}

async function verifyRecovery(phase) {
  const fixture = path.join(root, phase), incoming = path.join(fixture, "incoming"), destination = path.join(fixture, "destination"), dataDir = path.join(fixture, "state");
  fs.mkdirSync(incoming, { recursive: true }); fs.mkdirSync(destination);
  const file = path.join(incoming, "fixture.txt"); fs.writeFileSync(file, "recovery-fixture");
  const options = { dataDir, roots: [incoming, destination] };
  const planner = createFileWorkflowService(options);
  const plan = await planner.preview({ kind: "migrate", source: incoming, target: destination }); await planner.close();
  const journal = path.join(dataDir, "file-workflows", `${plan.id}.json`);
  const job = JSON.parse(fs.readFileSync(journal, "utf8")), item = job.items[0];
  const temporaryFile = `${item.target}.fanhao-${plan.id}-0.partial`;
  fs.copyFileSync(file, temporaryFile);
  item.hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  item.phase = phase === "source-removed" ? "published" : phase;
  if (phase !== "copying") fs.linkSync(temporaryFile, item.target);
  if (["source-removed", "done"].includes(phase)) fs.unlinkSync(file);
  job.status = "running"; fs.writeFileSync(journal, JSON.stringify(job));
  const recovered = createFileWorkflowService(options);
  try {
    assert.equal(recovered.detail(plan.id).status, "interrupted");
    recovered.run(plan.id);
    assert.equal((await settle(plan.id, recovered)).status, "completed", phase);
    assert.equal(fs.readFileSync(item.target, "utf8"), "recovery-fixture");
    assert(!fs.existsSync(file)); assert(!fs.existsSync(temporaryFile), `${phase} must clean its publication link`);
  } finally { await recovered.close(); }
}

async function verifyStopAndLocks() {
  const fixture = path.join(root, "pause"), incoming = path.join(fixture, "incoming"), destination = path.join(fixture, "destination"), dataDir = path.join(fixture, "state");
  fs.mkdirSync(incoming, { recursive: true }); fs.mkdirSync(destination);
  for (const name of ["one.txt", "two.txt"]) fs.writeFileSync(path.join(incoming, name), "pause-fixture");
  const indexedNow = [];
  const options = { dataDir, roots: [incoming, destination], indexedPaths: () => indexedNow };
  const first = createFileWorkflowService(options), second = createFileWorkflowService(options);
  try {
    const planning = first.preview({ kind: "migrate", source: incoming, target: destination });
    await assert.rejects(first.preview({ kind: "migrate", source: incoming, target: destination }), /已有任务/);
    const plan = await planning;
    first.run(plan.id); assert.throws(() => second.run(plan.id), /另一个服务/);
    first.stop(plan.id);
    const stopped = await settle(plan.id, first);
    assert.equal(stopped.status, "interrupted"); assert(stopped.completedFiles <= 1);
    const remaining = stopped.items.find((item) => item.phase !== "done"); indexedNow.push(remaining.source);
    first.run(plan.id); assert.equal((await settle(plan.id, first)).status, "blocked");
    assert(fs.existsSync(remaining.source), "newly indexed source must be kept"); indexedNow.length = 0;
    first.run(plan.id); assert.equal((await settle(plan.id, first)).status, "completed");
  } finally { await first.close(); await second.close(); }
}

async function verifyIndexChangeDuringCopy(versioned) {
  const fixture = path.join(root, versioned ? "index-revision" : "fresh-index");
  const incoming = path.join(fixture, "incoming"), destination = path.join(fixture, "destination"), dataDir = path.join(fixture, "state");
  fs.mkdirSync(incoming, { recursive: true }); fs.mkdirSync(destination);
  const file = path.join(incoming, "fixture.mp4"), targetFile = path.join(destination, "fixture.mp4");
  const contents = "indexed-during-copy-fixture";
  fs.writeFileSync(file, contents);
  const dbPath = path.join(fixture, "catalog.sqlite");
  const writer = new DatabaseSync(dbPath);
  writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE local_files(file_path TEXT)");
  const reader = new DatabaseSync(dbPath, { readOnly: true });
  const revision = reader.prepare("PRAGMA data_version");
  const indexedPathRevision = () => revision.get().data_version;
  let indexReads = 0;
  const workflow = createFileWorkflowService({
    dataDir, roots: [incoming, destination], indexedPathRevision: versioned ? indexedPathRevision : undefined,
    indexedPaths() {
      indexReads += 1;
      return reader.prepare("SELECT file_path FROM local_files").all().map(({ file_path }) => file_path);
    }
  });
  const nativeLink = fsp.link;
  try {
    const plan = await workflow.preview({ kind: "migrate", source: incoming, target: destination });
    const before = indexedPathRevision();
    fsp.link = async (temporary, target) => {
      await nativeLink(temporary, target);
      if (target !== targetFile) return;
      writer.prepare("INSERT INTO local_files VALUES (?)").run(file);
    };
    workflow.run(plan.id);
    const blocked = await settle(plan.id, workflow);
    assert.notEqual(indexedPathRevision(), before, "read-only SQLite must observe the other connection's commit");
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.items[0].phase, "published");
    assert.match(blocked.error, /文件已入库/);
    assert.equal(fs.readFileSync(file, "utf8"), contents);
    assert.equal(fs.readFileSync(targetFile, "utf8"), contents);
    assert.equal(reader.prepare("SELECT file_path FROM local_files").get().file_path, file);

    const publishedIdentity = fs.statSync(targetFile).ino;
    const temporary = `${targetFile}.fanhao-${plan.id}-0.partial`;
    assert(fs.existsSync(temporary), "a blocked published item must retain its recovery link");
    fsp.link = nativeLink;
    workflow.run(plan.id);
    assert.equal((await settle(plan.id, workflow)).status, "blocked", "retry must honor current index ownership too");
    assert(fs.existsSync(file));
    await new Promise(resolve => setImmediate(resolve));

    writer.prepare("DELETE FROM local_files WHERE file_path=?").run(file);
    const readsBeforeRetry = indexReads;
    workflow.run(plan.id);
    const resumed = await settle(plan.id, workflow);
    assert.equal(resumed.status, "completed", resumed.error);
    assert.equal(fs.statSync(targetFile).ino, publishedIdentity, "resuming must reuse the verified copy");
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(temporary), false);
    assert.equal(indexReads - readsBeforeRetry, versioned ? 1 : 2, "only a proven fresh revision may reuse the index snapshot");
  } finally {
    fsp.link = nativeLink;
    await workflow.close();
    reader.close(); writer.close();
  }
}

async function verifyFileChangeDuringFinalHash(changed) {
  const fixture = path.join(root, `final-hash-${changed}`);
  const incoming = path.join(fixture, "incoming"), destination = path.join(fixture, "destination");
  fs.mkdirSync(incoming, { recursive: true }); fs.mkdirSync(destination);
  const sourceFile = path.join(incoming, "fixture.mp4"), targetFile = path.join(destination, "fixture.mp4");
  const original = "verified fixture copy", edited = "changed while final hash was in flight";
  fs.writeFileSync(sourceFile, original);
  const earlierTarget = path.join(destination, "earlier.mp4");
  const workflow = createFileWorkflowService({ dataDir: path.join(fixture, "state"), roots: [incoming, destination] });
  const nativeStream = fs.createReadStream;
  let injected = false;
  try {
    const plan = await workflow.preview({ kind: "migrate", source: incoming, target: destination });
    fs.createReadStream = (file, ...options) => {
      const stream = nativeStream(file, ...options);
      if (file !== targetFile || injected) return stream;
      injected = true;
      return (async function* () {
        yield* stream;
        if (changed === "source") fs.writeFileSync(sourceFile, edited);
        else {
          fs.renameSync(targetFile, earlierTarget);
          fs.writeFileSync(targetFile, edited);
        }
      })();
    };
    workflow.run(plan.id);
    const blocked = await settle(plan.id, workflow);
    assert.equal(injected, true);
    assert.equal(blocked.status, "blocked", `${changed} changed after the target was read`);
    assert.equal(blocked.items[0].phase, "published");
    assert.match(blocked.error, /删除源文件前校验失败/);
    assert.equal(fs.readFileSync(sourceFile, "utf8"), changed === "source" ? edited : original);
    assert.equal(fs.readFileSync(targetFile, "utf8"), changed === "target" ? edited : original);
    if (changed === "target") assert.equal(fs.readFileSync(earlierTarget, "utf8"), original);
  } finally {
    fs.createReadStream = nativeStream;
    await workflow.close();
  }
}
