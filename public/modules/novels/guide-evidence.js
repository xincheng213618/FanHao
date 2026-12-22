import { readEditionChapter } from "./catalog-layout.js";
import { applyProofs } from "./proof-layout.js";

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action) {
  const control = element("button", label);
  control.type = "button";
  control.addEventListener("click", action);
  return control;
}

// Read only the chapter containing this source. This does not enter the
// reader or update its active chapter, caches or progress.
async function readChapter(api, book, guide, story, signal) {
  const path = "/api/novels/" + encodeURIComponent(book.id);
  const snapshot = { sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision };
  const current = value => value?.sourceRealm === book.sourceRealm && value.catalogRevision === book.catalogRevision;
  const proofs = [];
  async function read(block) {
    signal.throwIfAborted();
    const query = new URLSearchParams({ ...snapshot, chapterId: block.id });
    const data = await api(path + "/chapters/" + block.index + "?" + query, { signal });
    if (!current(data.book) || data.book.id !== book.id || data.chapter?.id !== block.id
        || data.chapter.index !== block.index) throw Error("目录已变化");
    proofs.push(data.proof);
    return data.chapter;
  }
  let chapter;
  if (story.sourceIndex != null) {
    // A saved catalogue can be replaced independently of the guide.
    const edition = guide.catalog;
    const row = edition?.chapters.find(c => c.index === story.chapter);
    if (!row || row.start !== story.paragraph || edition.sources[row.source]?.index !== story.sourceIndex) {
      throw Error("目录已变化");
    }
    chapter = await readEditionChapter(edition, row, read);
  } else {
    const query = new URLSearchParams({ ...snapshot, anchor: story.chapter, limit: 20, order: "asc" });
    const catalog = await api(path + "/catalog?" + query, { signal });
    const block = catalog.chapters.find(c => c.index === story.chapter);
    if (!current(catalog) || !block?.id) throw Error("目录已变化");
    chapter = await read(block);
  }
  const corrected = applyProofs(chapter, proofs);
  return { content: corrected?.join("\n\n") ?? chapter.content, corrected: Boolean(corrected) };
}

// A quote is the exact span captured by the guide worker. Only disambiguate
// repeated passages by their stored reading paragraph, never by similarity.
function context(content, { evidence, paragraph }) {
  let start = content.indexOf(evidence);
  if (start < 0) return null;
  const lines = [];
  for (const line of content.matchAll(/[^\n]+/gu)) if (line[0].trim()) lines.push(line.index);
  if (content.indexOf(evidence, start + 1) >= 0) {
    const from = lines[paragraph - 1], to = lines[paragraph] ?? content.length;
    if (from == null) return null;
    start = content.indexOf(evidence, from);
    if (start < 0 || start >= to) return null;
    const next = content.indexOf(evidence, start + 1);
    if (next >= 0 && next < to) return null;
  }
  const end = start + evidence.length;
  const first = lines.findLastIndex(offset => offset <= start);
  const last = lines.findLastIndex(offset => offset < end);
  const before = content.slice(lines[Math.max(0, first - 3)], start).trimStart();
  const after = content.slice(end, lines[last + 4]).trimEnd();
  return {
    paragraph: first + 1,
    before: before.length > 170 ? "…" + before.slice(-170).replace(/^[\uDC00-\uDFFF]/, "") : before,
    after: after.length > 200 ? after.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "") + "…" : after
  };
}

export function showGuideEvidence({ anchor, api, book, guide, title, sources }) {
  const host = anchor.closest(".novel-guide");
  const refs = sources.filter(row => typeof row?.evidence === "string" && row.evidence.trim()
    && Number.isSafeInteger(row.chapter) && row.chapter > 0);
  if (!host || host.querySelector("dialog[open]") || !refs.length) return;
  const dialog = element("dialog", "", "guide-evidence");
  dialog.setAttribute("aria-label", "查原文");
  dialog.setAttribute("closedby", "any");
  const head = element("div", "", "guide-evidence-head");
  const close = button("关闭", () => dialog.close());
  close.autofocus = true;
  head.append(element("strong", title || "查原文"), close);
  const caption = element("div", "", "guide-evidence-caption");
  const status = element("div", "", "guide-evidence-status");
  status.setAttribute("role", "status");
  const body = element("div", "", "guide-evidence-body");
  body.tabIndex = 0;
  const footer = element("div", "", "guide-evidence-footer");
  const open = element("a", "打开本章");
  open.setAttribute("aria-label", "打开本章");
  open.target = "_blank";
  open.rel = "noopener";
  const retry = button("重试", () => load(position));
  const prev = button("上一处", () => load(position - 1));
  const next = button("下一处", () => load(position + 1));
  const count = element("span");
  if (refs.length > 1) footer.append(prev, count, next);
  footer.append(retry, open);
  dialog.append(head, caption, status, body, footer);
  dialog.addEventListener("keydown", event => event.stopPropagation());
  let controller, position = 0, cached;
  dialog.addEventListener("close", () => {
    controller?.abort();
    dialog.remove();
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  }, { once: true });
  host.append(dialog);
  dialog.showModal();

  async function load(index) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    position = index;
    const source = refs[index];
    const story = guide.story.find(row => row.chapter === source.chapter);
    prev.disabled = !index;
    next.disabled = index === refs.length - 1;
    retry.hidden = true;
    count.textContent = (index + 1) + " / " + refs.length;
    caption.textContent = story?.title || "第 " + source.chapter + " 章";
    open.href = "/novels/" + encodeURIComponent(book.id) + "/" + encodeURIComponent(story?.sourceIndex ?? source.chapter)
      + (story?.paragraph ? "?paragraph=" + encodeURIComponent(story.paragraph) : "");
    status.textContent = "正在读取正文…";
    body.replaceChildren(element("div", source.evidence, "guide-evidence-quote"));
    body.scrollTop = 0;
    try {
      if (!story) throw Error("目录已变化");
      const reading = cached?.story === story ? cached.reading : await readChapter(api, book, guide, story, signal);
      if (signal.aborted || !dialog.open || !dialog.isConnected) return;
      cached = { story, reading };
      const span = context(reading.content, source);
      if (!span) {
        status.textContent = "当前正文无法定位这处引用，仅显示生成导读时保存的摘句。";
        return;
      }
      status.textContent = (reading.corrected ? "精校稿" : "原稿") + " · 第 " + span.paragraph + " 段";
      const mark = element("mark", source.evidence);
      body.replaceChildren(span.before, mark, span.after);
      body.scrollTop = mark.offsetTop - (body.clientHeight - mark.offsetHeight) / 2;
    } catch {
      if (signal.aborted || !dialog.open) return;
      status.textContent = "未能读取当前正文，仅显示生成导读时保存的摘句。";
      retry.hidden = false;
    }
  }
  void load(0);
}
