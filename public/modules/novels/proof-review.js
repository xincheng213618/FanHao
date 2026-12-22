import { applyProofs } from "./proof-layout.js";
import { catalogRows, editionPosition, readEditionChapter } from "./catalog-layout.js";

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function difference(label, a, b) {
  const p = element("p");
  p.append(element("b", label));
  let first = 0, end = 0;
  while (first < a.length && a[first] === b[first]) first++;
  while (end < a.length - first && a.at(-end - 1) === b.at(-end - 1)) end++;
  const mid = a.slice(first, a.length - end);
  p.append(a.slice(0, first), element("mark", mid === " " ? "␣" : mid || (a ? "" : "已移除")), a.slice(a.length - end));
  return p;
}

// This dialog reads source chapters directly and never navigates the main
// reader, changes its mode, or sends a progress receipt.
export function showProofReview({ anchor, api, book, chapter, proofs, chapters, edition }) {
  const dialog = element("dialog", "", "novel-proof-review");
  dialog.setAttribute("aria-label", "精校对照");
  const header = element("header");
  const heading = element("strong", "精校对照");
  const tabs = element("div", "", "proof-tabs");
  const body = element("div", "", "proof-scroll");
  const status = element("small");
  status.setAttribute("role", "status");
  const dismiss = element("button", "关闭");
  dismiss.type = "button";
  dismiss.addEventListener("click", () => dialog.close());
  header.append(heading, dismiss);
  const source = element("div", "", "proof-source");
  dialog.append(header, source, status, tabs, body);
  dialog.addEventListener("keydown", event => event.stopPropagation());
  const host = anchor.closest(".novel-reader-page, .novel-detail");
  if (!host || host.querySelector("dialog[open]")) return;
  host.append(dialog);
  let controller, rows, mode = "words";
  const current = host.querySelector(".novel-reader-content");
  const visible = current ? Array.from(current.children).findIndex(p => p.getBoundingClientRect().bottom > 0) : -1;
  dialog.addEventListener("close", () => {
    controller?.abort();
    dialog.remove();
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  }, { once: true });
  dialog.showModal();

  function render() {
    const result = document.createDocumentFragment();
    let target;
    for (const tab of tabs.children) tab.setAttribute("aria-pressed", String(tab.dataset.mode === mode));
    for (const row of rows) {
      const before = row.before.join("");
      if (mode === "words" && before === row.after || mode === "joins" && row.before.length < 2) continue;
      const item = element("article");
      if (mode === "original") {
        for (const text of row.before) item.append(element("p", text));
      } else {
        item.append(element("small", "原文第 " + row.number + (row.before.length > 1 ? "–" + (row.number + row.before.length - 1) : "") + " 段"));
        if (mode === "words") item.append(difference("原文", before, row.after), difference("精校", row.after, before));
        else {
          const old = element("p"), revised = element("p");
          old.append(element("b", "原文"));
          row.before.forEach((part, i) => {
            if (i) old.append(element("mark", " ↵ "));
            old.append(part);
          });
          revised.append(element("b", "精校"), row.after);
          item.append(old, revised);
        }
      }
      if (row.index <= visible) target = item;
      result.append(item);
    }
    body.classList.toggle("original", mode === "original");
    body.replaceChildren(result);
    body.scrollTop = target ? target.offsetTop : 0;
  }

  function display(ch, saved) {
    rows = [];
    if (!applyProofs(ch, saved, rows)) {
      status.textContent = "此章暂无可对照的精校稿。";
      return;
    }
    const words = rows.filter(row => row.before.join("") !== row.after).length;
    const joins = rows.filter(row => row.before.length > 1).length;
    status.textContent = "原文已备份。对照时不会改变阅读位置。";
    if (mode !== "original" && !(mode === "words" ? words : joins)) mode = words ? "words" : joins ? "joins" : "original";
    for (const [key, label, count] of [["words", "文字与空格", words], ["joins", "断行", joins], ["original", "原文", null]]) {
      const tab = element("button", label + (count === null ? "" : " · " + count));
      tab.type = "button";
      tab.dataset.mode = key;
      tab.disabled = count === 0;
      tab.addEventListener("click", () => { mode = key; render(); });
      tabs.append(tab);
    }
    render();
  }

  if (chapter) {
    source.textContent = chapter.title;
    display(chapter, proofs);
    return;
  }

  const select = element("select");
  select.setAttribute("aria-label", "对照章节");
  source.append(select);
  const path = "/api/novels/" + encodeURIComponent(book.id);
  const snapshot = { sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision };
  async function load() {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    tabs.replaceChildren();
    body.replaceChildren();
    status.textContent = "正在读取原文…";
    try {
      if (!select.length) {
        if (!edition && !chapters?.length) chapters = (await api(path + "/catalog?" + new URLSearchParams({ ...snapshot, all: "1", order: "asc" }), { signal })).chapters;
        if (signal.aborted || !dialog.isConnected) return;
        const active = edition && editionPosition(edition, book.progress?.chapterId, book.progress?.scrollRatio)?.row;
        for (const c of catalogRows(chapters, edition)) {
          const label = [c.volume?.label, c.number, c.name].filter(Boolean).join(" ") || c.title;
          select.add(new Option(label, c.index, false, edition ? c.index === active?.index : c.id === book.progress?.chapterId));
        }
      }
      const index = Number(select.value);
      const entry = (edition?.chapters || chapters).find(c => c.index === index);
      const saved = [];
      async function read(block) {
        const params = new URLSearchParams({ ...snapshot, chapterId: block.id });
        const data = await api(path + "/chapters/" + block.index + "?" + params, { signal });
        if (data.chapter?.id !== block.id || data.book?.catalogRevision !== book.catalogRevision
            || data.book?.sourceRealm !== book.sourceRealm) throw Error("目录已变化，请重新打开书籍。");
        saved.push(data.proof);
        return data.chapter;
      }
      const selected = edition ? await readEditionChapter(edition, entry, read) : await read(entry);
      if (!signal.aborted && dialog.isConnected) display(selected, saved);
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message || "读取对照失败，请重试。";
    }
  }
  select.addEventListener("change", load);
  void load();
}
