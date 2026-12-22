// Single-book client for the same manual task as the Web detail page.
import { setTimeout as sleep } from "node:timers/promises";

const base = "http://127.0.0.1:29998";
const [, , input, scope = "preview", count] = process.argv;
const usage = "node tools/novel_guide.mjs <书籍详情链接或书籍 ID> [summary|preview 章数|read|full|status]";

async function request(path, body) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(20000), redirect: "error",
    ...(body && { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function main() {
  if (!input || input === "--help") {
    console.log(usage + "\nsummary 单独生成短简介。preview 复述前 N 章，默认 3 章。read 复述当前章之前的剧情，full 复述全书，status 仅读取现有结果。");
    return;
  }
  const id = input.startsWith("http") ? decodeURIComponent(/^\/novels\/([^/]+)\/?$/.exec(new URL(input).pathname)?.[1] || "") : input;
  if (!id || id === "." || id === ".." || /[/?#]/.test(id) || !["summary", "preview", "read", "full", "status"].includes(scope)) throw new Error(usage);
  if (count !== undefined && (scope !== "preview" || !/^[1-9]\d*$/.test(count) || !Number.isSafeInteger(Number(count)))) throw new Error(usage);
  const path = "/api/novels/" + encodeURIComponent(id);
  const { book } = await request(path + "?catalog=0");
  const snapshot = { sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision };
  const status = () => request(path + "/guide?" + new URLSearchParams(snapshot));
  if (scope === "status") {
    console.log(JSON.stringify(await status(), null, 2));
    return;
  }
  if (scope === "read" && !(book.progress?.chapterIndex > 1)) throw new Error("尚无完整已读章节。");
  const { job } = await request(path + "/guide", { ...snapshot, scope, chapterCount: count && Number(count), currentChapterId: book.progress?.chapterId });
  console.error(`《${book.title}》正在生成导读，按 Ctrl+C 停止。`);
  process.once("SIGINT", () => {
    void request(path + "/guide/cancel", { jobId: job.id }).catch(error => console.error(error.message));
  });
  let message;
  for (;;) {
    const data = await status();
    if (data.job?.id !== job.id) throw new Error("任务状态已变化，请用 status 查看最新结果。");
    if (data.job.message !== message) console.error(message = data.job.message);
    if (!data.job.running) {
      if (data.job.error || data.job.cancelled) process.exitCode = 1;
      else console.log(JSON.stringify(data.guide, null, 2));
      return;
    }
    await sleep(2000);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
