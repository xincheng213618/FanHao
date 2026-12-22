import { Worker } from "node:worker_threads";
import { articleVersion } from "./guide-structure.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { novelGuideKey, readProof } from "./proof-store.js";
import { proofSource, publishProofTxt } from "./proof-txt.js";
import { matchesProofLayout } from "../../../../public/modules/novels/proof-layout.js";
export { novelGuideKey };

function error(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

export function createNovelGuideService({ dbPath, store }) {
  const root = path.join(path.dirname(dbPath), "novel-guides");
  let active, last, stopping = false;

  function identify(bookId, snapshot) {
    const data = store.bookMeta(bookId);
    if (!data) throw error(404, "书籍不存在。");
    const { sourceRealm, catalogRevision } = data;
    if (!sourceRealm || !catalogRevision || sourceRealm !== snapshot.sourceRealm || catalogRevision !== snapshot.catalogRevision) {
      throw error(409, "书库或目录已变化，请重新打开书籍。");
    }
    const key = novelGuideKey(data.book);
    return { key, book: data.book };
  }

  async function savedGuide(key) {
    try { return JSON.parse(await fs.readFile(path.join(root, key + ".json"), "utf8")); }
    catch (cause) {
      if (cause.code === "ENOENT") return null;
      throw error(500, "无法读取已保存的导读。");
    }
  }

  async function status(bookId, snapshot) {
    if (snapshot.proofChapterId) {
      const { key } = identify(bookId, snapshot);
      const proof = await readProof(path.join(root, "proofs", key), snapshot.proofChapterId);
      const job = active?.key === key ? active.job : last?.key === key ? last.job : null;
      return { job, proof };
    }
    // Running tasks have no result to read. Poll without opening SQLite while
    // the Worker is switching chapter snapshots. Recheck before saving or serving.
    if (active?.bookId === bookId && !active.job.scope.startsWith("proofread") && snapshot.sourceRealm === active.snapshot.sourceRealm
      && snapshot.catalogRevision === active.snapshot.catalogRevision) {
      const task = active;
      if (snapshot.catalogOnly === "1" || snapshot.overviewOnly === "1") {
        // A page opened mid-generation still needs the saved reading boundaries.
        task.catalog ??= savedGuide(task.key).then(guide => guide?.catalog);
        const catalog = await task.catalog;
        if (active !== task) return status(bookId, snapshot);
        return { job: task.job, guide: catalog ? { catalog } : null };
      }
      return { job: task.job, guide: null };
    }
    const { key, book } = identify(bookId, snapshot);
    const job = active?.key === key ? active.job : last?.key === key ? last.job : null;
    let guide = await savedGuide(key);
    if (snapshot.catalogOnly === "1") return { job, guide: { catalog: guide?.catalog } };
    if (guide && snapshot.overviewOnly === "1") {
      const { catalog, summary, summaryPrevious, summaryUpdatedAt, updatedAt, scope, lastChapter } = guide;
      guide = { catalog, summary, summaryPrevious, summaryUpdatedAt, updatedAt, scope, lastChapter };
    }
    let proofCount = 0;
    try {
      const files = await fs.readdir(path.join(root, "proofs", key));
      proofCount = files.filter(name => /^[a-f0-9]{64}\.json$/.test(name)).length;
      if (proofCount) for (const block of guide?.catalog?.sources || []) {
        if (!block.cuts?.length) continue;
        const proof = await readProof(path.join(root, "proofs", key), block.id);
        if (proof && !matchesProofLayout(proof, block)) proofCount--;
      }
    } catch (cause) {
      if (cause.code !== "ENOENT") proofCount = null;
    }
    const summaryRecord = guide?.summaryPrevious !== undefined
      ? { summary: book.summary, updatedAt: book.updatedAt } : undefined;
    return { job, guide, proofCount, summaryRecord };
  }

  function run(bookId, { sourceRealm, catalogRevision, scope, currentChapterId, chapterCount, adoptSummary, replaceSource }) {
    if (stopping) throw error(503, "小说后台正在停止。");
    if (active) throw error(409, "本机正在处理其他小说任务，请等待当前任务完成。");
    const proofing = scope === "proofread" || scope === "proofreadBook";
    if (!proofing && !["summary", "preview", "read", "full", "catalog"].includes(scope)) throw error(400, "请选择有效的导读范围。");
    if (scope === "proofread" && (typeof currentChapterId !== "string" || !currentChapterId)) throw error(400, "请选择要精校的章节。");
    const snapshot = { sourceRealm, catalogRevision };
    const { key, book } = identify(bookId, snapshot);
    if (scope === "preview") {
      chapterCount ??= Math.min(3, book.chapterCount);
      if (!Number.isSafeInteger(chapterCount) || chapterCount < 1 || chapterCount > book.chapterCount) {
        throw error(400, `请输入 1 到 ${book.chapterCount} 之间的完整章数。`);
      }
    } else chapterCount = undefined;
    const job = { id: randomUUID(), running: true, scope, chapterCount, message: "正在读取目录…" };
    if (scope === "proofread") job.chapterId = currentChapterId;
    const source = scope === "proofreadBook" && replaceSource === true ? proofSource(book) : null;
    const proofDir = path.join(root, "proofs", key);
    const draft = source ? path.join(proofDir, job.id + ".tmp") : null;
    if (source) job.replaceSource = true;
    const worker = new Worker(new URL("./guide-worker.js", import.meta.url), {
      execArgv: process.execArgv.filter(value => !value.startsWith("--input-type")),
      workerData: { dbPath, bookId, snapshot, scope, analysisVersion: articleVersion, chapterCount, currentChapterId, cacheDir: path.join(root, "segments", key),
        proofDir, draft }
    });
    const task = active = { bookId, key, snapshot, job, worker };
    let result, failure;
    worker.on("message", reply => {
      if (job.cancelled) return;
      if (reply.message) job.message = reply.message;
      if (reply.error) failure = reply.error;
      if (reply.guide) result = reply.guide;
    });
    worker.once("error", () => { failure = "导读进程意外退出，请重试。"; });
    task.done = new Promise(resolve => worker.once("exit", resolve)).then(async code => {
      if (job.cancelled) return;
      if (failure || code !== 0 || !result) throw error(502, failure || "导读生成中断，请重试。");
      if (proofing) {
        identify(bookId, snapshot);
        if (source) {
          job.message = "正在核对并另存原稿…";
          await publishProofTxt(dbPath, book, source, draft, () => {
            if (job.cancelled) throw error(409, "已停止，原 TXT 未修改。");
            const current = identify(bookId, snapshot).book;
            if (current.sourcePath !== book.sourcePath || current.sourceRoot !== book.sourceRoot) throw error(409, "来源路径已变化，未替换 TXT。");
            task.saving = true;
          });
        }
        job.message = source ? "精校完成，已替换本地 TXT，原稿已另存。" : "精校完成，已保存精校稿。";
        return;
      }
      const temp = path.join(root, job.id + ".tmp");
      try {
        await fs.mkdir(root, { recursive: true });
        const previous = await savedGuide(key);
        const { summary, summaryUpdatedAt, summaryModel, summaryPrevious, catalog } = previous || {};
        const adopt = scope === "summary" && adoptSummary === true;
        if (scope === "summary") {
          result.summaryPrevious = !adopt ? undefined : book.summary === result.summary
            ? summaryPrevious ?? book.summary : book.summary;
        }
        const next = scope === "summary" || scope === "catalog" ? { ...previous, ...result }
          : { ...result, summary, summaryUpdatedAt, summaryModel, summaryPrevious, catalog };
        await fs.writeFile(temp, JSON.stringify(next), { flag: "wx" });
        if (job.cancelled) return;
        identify(bookId, snapshot);
        task.saving = true;
        await fs.rename(temp, path.join(root, key + ".json"));
        if (adopt) {
          // Keep a recoverable draft if the library changes while the model is working.
          const updated = await store.updateBookMetadata(bookId, { summary: result.summary },
            { ...snapshot, expectedSummary: book.summary });
          if (!updated) throw error(404, "书籍已移除，未采用生成的简介。");
          job.message = "简介已生成并采用";
          return;
        }
        job.message = scope === "catalog" ? (result.catalog.origin === "source" ? "已提取原书目录" : "AI 目录已更新") : "导读已更新";
      } finally {
        await fs.unlink(temp).catch(() => {});
      }
    }).catch(cause => {
      if (job.cancelled) return;
      job.error = cause.statusCode ? cause.message : source ? "未能保存精校 TXT，源文件未替换。请检查本地存储。" : "未能保存导读，请检查本地存储。";
      job.message = job.error;
    }).finally(async () => {
      if (draft) await fs.unlink(draft).catch(() => {});
      job.running = false;
      last = { key, job };
      active = null;
    });
    return { job };
  }

  function cancel(bookId, { jobId }) {
    if (!active || active.job.id !== jobId || active.bookId !== bookId) throw error(409, "任务已变更，请刷新。");
    if (active.saving) throw error(409, "正在保存，请稍候。");
    if (active.job.cancelled) return { job: active.job };
    active.job.cancelled = true;
    active.job.message = active.job.scope.startsWith("proofread") ? "已停止，已完成的章节仍可阅读。" : "已停止，保留原导读。";
    void active.worker.terminate();
    return { job: active.job };
  }

  function beginStop() {
    stopping = true;
    if (active && !active.saving) cancel(active.bookId, { jobId: active.job.id });
  }
  return {
    run, status, cancel,
    chapterProof(book, chapterId) {
      return readProof(path.join(root, "proofs", novelGuideKey(book)), chapterId);
    },
    start() { stopping = false; },
    beginStop,
    async stop() { beginStop(); await active?.done; }
  };
}
