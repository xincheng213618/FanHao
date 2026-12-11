import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { createNovelCollectionStore } from "./collection-store.js";
import { collectedBookWriteArgs, collectionRunnerSourceUrl, countNovelCharacters, novelWriteOperationHash } from "./store.js";

const MAX_RESULT_BYTES = 96 * 1024 * 1024;
const MAX_CHECKPOINT_BYTES = 96 * 1024 * 1024;
const MAX_LOG_LINES = 160;
const QUEUE_LOCK_RETRY_MS = 500;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const RESUMABLE_TASK_STATUSES = new Set(["failed", "cancelled"]);

export function createNovelCollectionService({
  credentialService = null,
  dbPath,
  novelStore,
  outputRoot,
  projectRoot,
  pythonPath = "python",
  runnerPath = path.join(projectRoot || process.cwd(), "src", "modules", "novels", "collectors", "runner.py"),
  spawnProcess = spawn,
  probeProcess = spawnSync
} = {}) {
  if (!novelStore) throw new Error("novel collection novelStore is required");
  const root = path.resolve(projectRoot || process.cwd());
  const taskOutputRoot = path.resolve(outputRoot || path.join(path.dirname(dbPath), "novel-collection"));
  const store = createNovelCollectionStore({ dbPath });
  let started = false;
  let stopping = false;
  let pumpScheduled = false;
  let pumpTimer = null;
  let active = null;
  let runtimeProbe = {
    ready: false,
    checkedAt: "",
    error: "尚未检查"
  };

  async function start() {
    if (started) return;
    fs.mkdirSync(taskOutputRoot, { recursive: true });
    store.recoverInterruptedTasks();
    recoverCommittedImports();
    started = true;
    stopping = false;
    runtimeProbe = await probeRuntime();
    schedulePump();
  }

  function recoverCommittedImports() {
    if (!novelStore.readWriteReceipt) return;
    for (const { id, operationId, sourceRealm, requestHash, bookId, summary, logTail } of store.interruptedImportReceipts()) {
      try {
        const receipt = novelStore.readWriteReceipt({ operationId, requestHash, sourceRealm });
        const book = receipt?.result?.book;
        if (receipt?.status === "committed" && book?.id === bookId) completeCollectedTask(id, book, summary, logTail, operationId);
      } catch {
        // A failed inspection leaves the task protected by its original intent.
      }
    }
  }

  function completeCollectedTask(id, book, summary, logTail, expectedOperationId) {
    store.completeTask(id, { bookId: book.id, result: { ...summary, bookId: book.id },
      message: `采集完成并已导入：${book.title}`, logTail, expectedOperationId });
  }

  async function stop() {
    if (!started) {
      store.close();
      return;
    }
    stopping = true;
    if (pumpTimer !== null) {
      clearTimeout(pumpTimer);
      pumpTimer = null;
      pumpScheduled = false;
    }
    const running = active;
    if (running) {
      running.stopRequested = true;
      try {
        running.child?.kill();
      } catch {}
      // A closed collector can still be awaiting a dispatched book import.
      // Wait for its definite outcome before releasing collection resources.
      await running.done;
    }
    active = null;
    started = false;
    store.close();
  }

  function invalidate() {
    store.close();
  }

  function snapshot() {
    return {
      summary: store.summary(),
      adapters: store.listAdapters(),
      tasks: store.listTasks(),
      credentials: credentialService?.statusSummary?.() || {},
      runtime: runtimeStatus()
    };
  }

  function runtimeStatus() {
    return {
      ...runtimeProbe,
      pythonPath,
      runnerPath,
      outputRoot: taskOutputRoot,
      runningTaskId: active?.taskId || ""
    };
  }

  function listAdapters() {
    return { adapters: store.listAdapters() };
  }

  function createAdapter(body) {
    return { adapter: store.createAdapter(body || {}) };
  }

  function updateAdapter(id, body) {
    return { adapter: store.updateAdapter(id, body || {}) };
  }

  function deleteAdapter(id, options) {
    const adapter = store.deleteAdapter(id, options);
    if (!adapter) return null;
    return { ok: true, adapter };
  }

  function listTasks() {
    return { tasks: store.listTasks(), summary: store.summary(), runtime: runtimeStatus() };
  }

  function taskDetail(id) {
    return store.getTask(id);
  }

  function createTask(body = {}, { expectedBook, accountId } = {}) {
    return admitTask(retry => store.recordTaskCreation(body, accountId, () => {
      const existing = store.findReusableTask(body);
      const sourceUrl = body.url || body.startUrl;
      if (expectedBook && novelStore.collectedBookSnapshot && !isDeepStrictEqual(expectedBook, novelStore.collectedBookSnapshot(sourceUrl))) {
        throw Object.assign(httpError(409, "书籍或书库已变化，请重新打开后再导入"), { code: "NOVEL_REIMPORT_BOOK_CHANGED" });
      }
      if (existing) {
        const alreadyActive = ["queued", "running", "cancelling"].includes(existing.status);
        // An intent can be reused only while its originating import is still active here.
        const owningOperationId = alreadyActive && active?.taskId === existing.id ? active.importOperationId : "";
        if (!owningOperationId || owningOperationId !== existing.result?.operationId) assertKnownImport(existing);
        if (alreadyActive) return { ok: true, task: existing, reused: true, resumed: false, alreadyActive: true };
        const resolved = store.resolveAdapter(sourceUrl || existing.startUrl, body.adapterId || existing.adapterId);
        return retry(existing, { body, resolved, expectedBook });
      }
      const task = store.createTask(body, { expectedBook: expectedBook ?? captureCollectionBook(sourceUrl, body.mode) });
      return { ok: true, task, reused: false, resumed: false, alreadyActive: false };
    }));
  }

  function runTask(id, expectedRunId) {
    const current = store.getTask(id, expectedRunId);
    if (!current) throw httpError(404, "采集任务不存在");
    assertKnownImport(current);
    if (current.status === "queued") {
      schedulePump();
      return { ok: true, task: current, reused: true, resumed: false, alreadyActive: true };
    }
    // Reject before inspecting or removing files belonging to the live collector.
    if (["running", "cancelling"].includes(current.status)) throw httpError(409, "任务正在运行");
    return admitTask(retry => retry(current));
  }

  function admitTask(submit) {
    let previous;
    let result;
    try {
      result = submit((current, options) => {
        previous = current;
        return prepareTaskRetry(current, options);
      });
    } catch (error) {
      // Staging can precede the receipt commit. Leave or restore the old run's files on rollback.
      try {
        if (previous && store.getTask(previous.id)?.runId === previous.runId) restoreCheckpointFiles(checkpointFiles(previous));
      } catch {}
      throw error;
    }
    if (previous) discardPreviousCheckpoints(result.task);
    if (result.task?.status === "queued") schedulePump();
    return result;
  }

  function prepareTaskRetry(current, { body, resolved, expectedBook } = {}) {
    const adapter = resolved?.adapter || store.getAdapter(current.adapterId) || current.adapterSnapshot;
    if (!adapter) throw httpError(400, "任务缺少可用适配器");
    const files = checkpointFiles(current);
    restoreCheckpointFiles(files);
    const sameParser = adapter.id === current.adapterId && adapter.driver === current.adapterSnapshot?.driver
      && isDeepStrictEqual(checkpointParserConfig(adapter), checkpointParserConfig(current.adapterSnapshot));
    const checkpointCount = sameParser && RESUMABLE_TASK_STATUSES.has(current.status) ? readableCheckpointCount(current) : 0;
    const admission = expectedBook ?? captureCollectionBook(resolved?.url || current.startUrl, current.mode);
    const task = store.prepareTaskRun(current.id, {
      expectedRunId: current.runId, adapter, input: body, resolved, checkpointCount, expectedBook: admission,
      stageCheckpoint: checkpointCount ? undefined : () => stageCheckpointFiles(files)
    });
    return {
      ok: true,
      task,
      reused: true,
      resumed: checkpointCount > 0,
      alreadyActive: false
    };
  }

  function captureCollectionBook(url, mode) {
    return mode === "test" ? undefined : novelStore.collectedBookSnapshot?.(url);
  }

  function cancelTask(id, expectedRunId) {
    const task = store.getTask(id, expectedRunId);
    if (!task) throw httpError(404, "采集任务不存在");
    if (task.status === "queued") {
      return { ok: true, task: store.failTask(id, "任务已取消", { cancelled: true }) };
    }
    if (["running", "cancelling"].includes(task.status)) {
      if (task.result?.outcome === "unknown") throw httpError(409, "正在导入书库，无法取消采集任务");
      const cancelling = store.markCancelling(id);
      if (active?.taskId === id) {
        active.cancelRequested = true;
        try {
          active.child?.kill();
        } catch {}
      }
      return { ok: true, task: cancelling };
    }
    return { ok: true, task };
  }

  function deleteTask(id, expectedRunId) {
    const task = store.deleteTask(id, expectedRunId);
    if (!task) return null;
    return { ok: true, task };
  }

  function schedulePump(delay = 0) {
    if (!started || stopping || active || pumpScheduled) return;
    pumpScheduled = true;
    const run = () => {
      pumpScheduled = false;
      pumpTimer = null;
      try {
        pump().catch((error) => {
          console.error("[novel-collection] queue failed", error);
          if (error?.code !== "ERR_SQLITE_ERROR") return;
          // Extended SQLite result codes keep the primary result in their low byte.
          const resultCode = error.errcode & 0xff;
          if (resultCode === SQLITE_BUSY || resultCode === SQLITE_LOCKED) {
            schedulePump(QUEUE_LOCK_RETRY_MS);
          }
        });
      } finally {
        // pump reads/marks/spawns synchronously before awaiting the collector.
        // Release this DB turn even when there is no queued task or its child
        // stays silent, rather than retaining a handle until the next RPC.
        store.close();
      }
    };
    if (delay) {
      pumpTimer = setTimeout(run, delay);
      pumpTimer.unref();
    } else {
      queueMicrotask(run);
    }
  }

  async function pump() {
    if (!started || stopping || active) return;
    const next = store.queuedTasks()[0];
    if (!next) return;
    await executeTask(next);
  }

  function executeTask(queuedTask) {
    const task = store.markRunning(queuedTask.id);
    const taskDir = path.join(taskOutputRoot, task.id);
    const configPath = path.join(taskDir, "task.json");
    const resultPath = path.join(taskDir, "result.json");
    const logPath = path.join(taskDir, "collector.log");

    const logLines = [];
    let lastProgress = {
      current: task.progressCurrent,
      total: task.progressTotal,
      message: task.message
    };
    let settled = false;
    let resolveDone;
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    const execution = {
      taskId: task.id,
      child: null,
      importOperationId: "",
      cancelRequested: false,
      stopRequested: false,
      done
    };
    active = execution;

    let child;
    let stdout = null;
    let stderr = null;
    try {
      fs.mkdirSync(taskDir, { recursive: true });
      discardPreviousCheckpoints(task);
      const payload = {
        taskId: task.id,
        url: task.startUrl,
        mode: task.mode,
        adapter: task.adapterSnapshot,
        options: task.options,
        credentials: credentialService?.runnerCredentials?.(task.adapterId) || {},
        projectRoot: root
      };
      fs.writeFileSync(configPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      fs.appendFileSync(logPath, `${new Date().toISOString()} attempt ${task.attempt} started\n`, "utf8");
      // The previous attempt's result is never proof that this collector finished.
      fs.rmSync(resultPath, { force: true });
    } catch (error) {
      finishFailure(new Error(`无法准备采集任务文件：${error.message || error}`, { cause: error }));
      return done;
    }
    try {
      child = spawnProcess(
        pythonPath,
        ["-u", runnerPath, "--config", configPath, "--output-dir", taskDir, "--result", resultPath],
        {
          cwd: root,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            PYTHONDONTWRITEBYTECODE: "1",
            PYTHONIOENCODING: "utf-8",
            PYTHONUTF8: "1"
          }
        }
      );
      execution.child = child;
    } catch (error) {
      finishFailure(error);
      return done;
    }

    stdout = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    stderr = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
    stdout.on("line", (line) => handleOutputLine(line, false));
    stderr.on("line", (line) => handleOutputLine(line, true));
    child.once("error", (error) => finishFailure(error));
    child.once("close", (code, signal) => { void finishProcess(code, signal).catch(finishFailure); });
    return done;

    function handleOutputLine(rawLine, isError) {
      const line = String(rawLine || "").trim();
      if (!line) return;
      appendLog(`${isError ? "stderr" : "stdout"} ${line}`);
      let event = null;
      if (!isError && line.startsWith("{")) {
        try {
          event = JSON.parse(line);
        } catch {}
      }
      if (!event || typeof event !== "object") {
        if (isError) {
          lastProgress.message = line.slice(0, 500);
          persistProgress();
        }
        return;
      }
      if (event.event === "progress") {
        lastProgress = {
          current: numberOr(event.current, lastProgress.current),
          total: numberOr(event.total, lastProgress.total),
          message: String(event.message || lastProgress.message || "").slice(0, 500)
        };
        persistProgress();
      } else if (event.event === "checkpoint") {
        const initialLoad = event.loaded === true;
        const checkpointCount = Math.max(0, numberOr(event.saved, 0));
        const checkpointTotal = Math.max(0, numberOr(event.total, lastProgress.total));
        lastProgress = {
          current: initialLoad ? checkpointCount : Math.max(lastProgress.current, checkpointCount),
          total: initialLoad && !checkpointCount ? 0 : checkpointTotal || lastProgress.total,
          message: String(event.message || lastProgress.message || "").slice(0, 500)
        };
        try {
          store.updateCheckpoint(task.id, {
            ...lastProgress,
            count: checkpointCount,
            logTail: logLines.join("\n")
          });
        } catch {}
      } else if (event.event === "status" || event.event === "warning") {
        lastProgress.message = String(event.message || "").slice(0, 500);
        persistProgress();
      }
    }

    function appendLog(line) {
      const timestamped = `${new Date().toISOString()} ${line}`;
      logLines.push(timestamped);
      if (logLines.length > MAX_LOG_LINES) logLines.splice(0, logLines.length - MAX_LOG_LINES);
      try {
        fs.appendFileSync(logPath, `${timestamped}\n`, "utf8");
      } catch {}
    }

    function persistProgress() {
      try {
        store.updateProgress(task.id, {
          ...lastProgress,
          logTail: logLines.join("\n")
        });
      } catch {}
    }

    async function finishProcess(code, signal) {
      if (settled) return;
      if (execution.cancelRequested) {
        finishCancelled();
        return;
      }
      if (execution.stopRequested) {
        finishFailure(new Error("服务停止，采集任务已中断"));
        return;
      }
      if (code !== 0) {
        const result = readResultFile(resultPath, { optional: true });
        const detail = result?.error || result?.message || lastProgress.message;
        finishFailure(new Error(detail || `采集器退出码 ${code}${signal ? ` (${signal})` : ""}`));
        return;
      }
      try {
        const result = readResultFile(resultPath);
        if (result.status !== "ok" || !result.book) throw new Error(result.error || "采集器没有返回书籍内容");
        const summary = summarizeCollectorResult(result);
        if (task.mode === "test") {
          store.completeTask(task.id, {
            result: summary,
            message: `测试通过：解析 ${summary.chapterCount} 章`,
            logTail: logLines.join("\n")
          });
        } else {
          const operationId = crypto.randomUUID();
          const expectedBook = queuedTask.expectedBook;
          const book = { ...result.book, adapterId: task.adapterId, adapterName: task.adapterName, collectedAt: new Date().toISOString() };
          const receiptVerification = novelStore.readWriteReceipt && expectedBook?.sourceRealm && expectedBook.bookId ? {
            requestHash: novelWriteOperationHash("importCollectedBook", collectedBookWriteArgs(book, expectedBook)),
            sourceRealm: expectedBook.sourceRealm, bookId: expectedBook.bookId, summary
          } : undefined;
          // Commit the intent before dispatching to the one receipt-aware
          // writer. A crash or failed completion keeps this replay guard.
          store.markImportPending(task.id, { operationId, receiptVerification });
          execution.importOperationId = operationId;
          const imported = await novelStore.importCollectedBook(book, { operationId, ...(expectedBook ? { expectedBook } : {}) });
          completeCollectedTask(task.id, imported.book, summary, logLines.join("\n"));
        }
        finishCommon();
      } catch (error) {
        finishFailure(error);
      }
    }

    function finishCancelled() {
      if (settled) return;
      store.failTask(task.id, "任务已取消", {
        cancelled: true,
        logTail: logLines.join("\n")
      });
      finishCommon();
    }

    function finishFailure(error) {
      if (settled) return;
      try {
        store.failTask(task.id, normalizeExecutionError(error, pythonPath), {
          logTail: logLines.join("\n")
        });
      } catch {}
      finishCommon();
    }

    function finishCommon() {
      if (settled) return;
      settled = true;
      try {
        stdout?.close();
      } catch {}
      try {
        stderr?.close();
      } catch {}
      if (active === execution) active = null;
      resolveDone();
      schedulePump();
    }
  }

  async function probeRuntime() {
    const checkedAt = new Date().toISOString();
    if (!fs.existsSync(runnerPath)) {
      return { ready: false, checkedAt, error: "统一采集器脚本不存在" };
    }
    try {
      const result = await probeProcess(
        pythonPath,
        ["-c", "import requests, bs4; print('ok')"],
        {
          cwd: root,
          windowsHide: true,
          encoding: "utf8",
          timeout: 8000,
          env: {
            ...process.env,
            PYTHONDONTWRITEBYTECODE: "1",
            PYTHONIOENCODING: "utf-8",
            PYTHONUTF8: "1"
          }
        }
      );
      if (result.error) throw result.error;
      if (result.status !== 0) {
        throw new Error(String(result.stderr || result.stdout || `Python 退出码 ${result.status}`).trim());
      }
      return { ready: true, checkedAt, error: "" };
    } catch (error) {
      return { ready: false, checkedAt, error: normalizeExecutionError(error, pythonPath).message };
    }
  }

  function readableCheckpointCount(task) {
    if (!task || task.mode !== "collect") return 0;
    const checkpointPath = path.join(taskOutputRoot, task.id, "checkpoint.json");
    let text;
    try {
      const stat = fs.statSync(checkpointPath);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CHECKPOINT_BYTES) return 0;
      text = fs.readFileSync(checkpointPath, "utf8");
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return 0;
      throw new Error(`无法读取采集断点：${error.message || error}`, { cause: error });
    }
    try {
      const payload = JSON.parse(text);
      const identity = payload?.identity || {};
      if (
        String(identity.sourceUrl || "") !== collectionRunnerSourceUrl(task.startUrl)
        || String(identity.adapterId || "") !== task.adapterId
        || String(identity.mode || "") !== task.mode
      ) {
        return 0;
      }
      if (!Array.isArray(payload.chapters)) return 0;
      const chapters = new Set();
      for (const chapter of payload.chapters) {
        if (typeof chapter?.content !== "string" || !chapter.content.trim() || typeof chapter.url !== "string") continue;
        const url = chapter.url.trim();
        if (!/^https?:\/\//i.test(url) || !URL.parse(url)?.hostname) continue;
        chapters.add(url.split("#", 1)[0]);
      }
      return chapters.size;
    } catch {
      return 0;
    }
  }

  function checkpointFiles(task) {
    const taskDir = path.join(taskOutputRoot, task.id);
    const runKey = checkpointRunKey(task.runId);
    return ["checkpoint.json.tmp", "checkpoint.json"].map(filename => ({
      current: path.join(taskDir, filename), staged: path.join(taskDir, `${filename}.${runKey}.retired`)
    }));
  }

  function stageCheckpointFiles(files) {
    for (const { current, staged } of files) {
      try {
        if (fs.lstatSync(current).isDirectory()) throw new Error("断点路径是目录");
        fs.renameSync(current, staged);
      } catch (error) {
        if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw new Error(`无法暂存旧采集断点：${error.message || error}`, { cause: error });
      }
    }
  }

  function restoreCheckpointFiles(files) {
    for (const { current, staged } of files) {
      if (fs.existsSync(current)) continue;
      try {
        fs.renameSync(staged, current);
      } catch (error) {
        if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw new Error(`无法恢复旧采集断点：${error.message || error}`, { cause: error });
      }
    }
  }

  function discardPreviousCheckpoints(task) {
    const taskDir = path.join(taskOutputRoot, task.id);
    const currentRun = checkpointRunKey(task.runId);
    let filenames;
    try {
      if (!fs.lstatSync(taskDir).isDirectory()) return;
      filenames = fs.readdirSync(taskDir);
    } catch { return; }
    for (const filename of filenames) {
      const stagedRun = /^checkpoint\.json(?:\.tmp)?\.([a-f0-9]{64})\.retired$/.exec(filename)?.[1];
      if (!stagedRun || stagedRun === currentRun) continue;
      try { fs.rmSync(path.join(taskDir, filename), { force: true }); } catch {}
    }
  }

  function assertKnownImport(task) {
    if (task?.result?.outcome !== "unknown") return;
    throw Object.assign(httpError(409, "上次导入结果无法确认，请先核对书库；确认后移除旧任务再创建"), {
      code: task.result.code || "NOVEL_WRITE_OUTCOME_UNKNOWN",
      outcome: "unknown",
      operationId: task.result.operationId
    });
  }

  return {
    cancelTask,
    createAdapter,
    createTask,
    deleteAdapter,
    deleteTask,
    invalidate,
    listAdapters,
    listTasks,
    runTask,
    runtimeStatus,
    snapshot,
    start,
    stop,
    taskCreationReceipt: store.taskCreationReceipt,
    taskDetail,
    updateAdapter
  };
}

function checkpointRunKey(runId) {
  return crypto.createHash("sha256").update(runId).digest("hex");
}

function checkpointParserConfig(adapter) {
  const { delayMs, timeoutMs, maxChapters, ...parserConfig } = adapter?.config || {};
  return parserConfig;
}

function readResultFile(resultPath, { optional = false } = {}) {
  let stat;
  try {
    stat = fs.statSync(resultPath);
  } catch (error) {
    if (optional) return null;
    throw new Error(`采集结果文件不存在：${error.message || error}`);
  }
  if (stat.size > MAX_RESULT_BYTES) throw new Error("采集结果超过 96 MiB 上限");
  try {
    return JSON.parse(fs.readFileSync(resultPath, "utf8"));
  } catch (error) {
    if (optional) return null;
    throw new Error(`采集结果无法读取：${error.message || error}`);
  }
}

function summarizeCollectorResult(result) {
  const chapters = Array.isArray(result.book?.chapters) ? result.book.chapters : [];
  const charCount = chapters.reduce((total, chapter) => total + countNovelCharacters(String(chapter?.content || "")), 0);
  const first = chapters[0] || {};
  return {
    title: String(result.book?.title || ""),
    author: String(result.book?.author || ""),
    sourceUrl: String(result.book?.sourceUrl || ""),
    adapterId: String(result.adapterId || ""),
    chapterCount: chapters.length,
    charCount,
    outputPath: String(result.outputPath || ""),
    preview: String(first.content || "").replace(/\s+/g, " ").slice(0, 500),
    report: result.report && typeof result.report === "object" ? result.report : {}
  };
}

function normalizeExecutionError(error, pythonPath) {
  const source = error instanceof Error ? error : new Error(String(error || "采集失败"));
  if (source.code === "ENOENT") {
    const wrapped = new Error(`找不到 Python：${pythonPath}`);
    wrapped.statusCode = 500;
    return wrapped;
  }
  return source;
}

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : Math.max(0, Number(fallback || 0));
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}
