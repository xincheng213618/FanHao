import { applyProofs, proofSources } from "./proof-layout.js";
import { showProofReview } from "./proof-review.js";

function pathFor(book) { return "/api/novels/" + encodeURIComponent(book.id) + "/guide"; }

async function readProofStatus(api, book, chapter) {
  const { sourceRealm, catalogRevision } = book;
  const replies = [];
  for (const block of proofSources(chapter)) {
    const params = new URLSearchParams({ sourceRealm, catalogRevision, proofChapterId: block.id });
    replies.push(await api(pathFor(book) + "?" + params));
  }
  const proofs = replies.map(reply => reply.proof);
  return { proofs, paragraphs: applyProofs(chapter, proofs), job: replies[0]?.job };
}

export function proofControls({ api, book, chapter, isCurrent, onChange }) {
  const blocks = proofSources(chapter);
  const root = document.createElement("div");
  root.className = "novel-proof";
  const title = document.createElement("strong");
  title.textContent = "AI 精校";
  const actions = document.createElement("div");
  const hint = document.createElement("small");
  hint.setAttribute("role", "status");
  const current = () => root.isConnected && isCurrent();
  const button = (label, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", () => { if (current()) fn(); });
    actions.append(b);
    return b;
  };
  let status, running, timer, revision = 0;
  const shared = chapter.edition && (chapter.row.start > blocks[0].start || chapter.row.end < blocks[0].end);
  const one = button(shared ? "精校所在分段" : "精校本章", () => {
    const scope = shared ? "本章和同一原文分段内的其他章节" : "《" + chapter.title + "》";
    if (window.confirm("确定精校" + scope + "？仅保存阅读稿，不替换本地 TXT。")) run("proofread");
  });
  const review = button("对照原文", () => showProofReview({ anchor: review, book, chapter, proofs: status.proofs }));
  const cancel = button("停止精校", () => run("cancel"));
  root.append(title, hint, actions);

  function update(message) {
    one.hidden = blocks.length !== 1 || Boolean(status?.paragraphs) || Boolean(running);
    review.hidden = !status?.paragraphs;
    cancel.hidden = !running?.scope?.startsWith("proofread");
    one.disabled = !status || Boolean(running);
    if (message || running?.message) hint.textContent = message || running.message;
    else if (!status?.paragraphs && blocks.length > 1) hint.textContent = "本章跨多个原文分段，请在作品主页精校全书。";
    else if (!status?.paragraphs) hint.textContent = "本章尚未精校。可在作品主页精校全书。";
    else hint.textContent = "正在阅读精校稿，原文已保留。";
  }

  async function run(action) {
    if (!current()) return;
    const version = ++revision;
    clearTimeout(timer);
    try {
      if (action) {
        one.disabled = cancel.disabled = true;
        const stop = action === "cancel";
        hint.textContent = stop ? "正在停止…" : "正在备份原文…";
        const response = await api(pathFor(book) + (stop ? "/cancel" : ""), { method: "POST",
          body: stop ? { jobId: running.id } : { sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision,
            scope: action, currentChapterId: blocks[0].id } });
        if (!current() || version !== revision) return;
        running = response.job;
      }
      const next = await readProofStatus(api, book, chapter);
      if (!current() || version !== revision) return;
      const finished = running && running.id === next.job?.id && !next.job.running;
      if (!status?.paragraphs && next.paragraphs) onChange(next);
      status = next;
      running = next.job?.running ? next.job : null;
      cancel.disabled = Boolean(running?.cancelled);
      update(finished && (next.job.error || next.job.cancelled) ? next.job.message : "");
      if (running) timer = setTimeout(() => run(), 1400);
    } catch (error) {
      if (!current() || version !== revision) return;
      cancel.disabled = false;
      update(error.message || "精校服务暂时不可用，请重新打开设置。");
    }
  }
  update("正在检查精校稿…");
  queueMicrotask(() => run());
  return root;
}
