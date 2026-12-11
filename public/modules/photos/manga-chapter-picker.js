const CHAPTERS_PER_PAGE = 32;

export function normalizeChapterQuery(value) {
  return String(value || "").normalize("NFKC").toLocaleLowerCase().trim();
}

export function createMangaChapterPicker({ container, trigger, currentChapter, current, chapters, available, select, formatNumber }) {
  const dialog = document.createElement("dialog");
  dialog.className = "manga-reader-chapters";
  dialog.setAttribute("aria-labelledby", "manga-reader-chapters-title");
  dialog.innerHTML = `
    <header><h2 id="manga-reader-chapters-title">选择章节</h2><button type="button" data-close>关闭</button></header>
    <input type="search" aria-label="查找章节" placeholder="章节标题或话数" autocomplete="off">
    <div class="manga-reader-chapter-list"></div>
    <footer aria-label="选章分页">
      <button type="button" data-previous>上一页</button><span role="status"></span><button type="button" data-next>下一页</button>
    </footer>`;
  const input = dialog.querySelector("input");
  const list = dialog.querySelector(".manga-reader-chapter-list");
  const previous = dialog.querySelector("[data-previous]");
  const next = dialog.querySelector("[data-next]");
  const count = dialog.querySelector("[role=status]");
  let source = null, matches = [], query = "", page = 0, composing = false;
  let searchLabels = null;
  let chapterRows = new Map();

  function close({ restoreFocus = true } = {}) {
    if (!dialog.open) return;
    dialog.close();
    if (restoreFocus && current()) trigger.focus({ preventScroll: true });
  }

  function createChapterRow(index, active) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.chapterIndex = index;
    if (active) button.setAttribute("aria-current", "true");
    const ordinal = document.createElement("span");
    ordinal.textContent = `第 ${index} 话`;
    const title = document.createElement("strong");
    const status = document.createElement("small");
    button.append(ordinal, title, status);
    return { button, title, status };
  }

  function renderRows() {
    const focused = document.activeElement;
    const focusedInsideList = list.contains(focused);
    const pages = Math.max(1, Math.ceil(matches.length / CHAPTERS_PER_PAGE));
    page = Math.min(Math.max(0, page), pages - 1);
    if (previous.disabled !== (page === 0)) previous.disabled = page === 0;
    if (next.disabled !== (page === pages - 1)) next.disabled = page === pages - 1;
    const message = matches.length ? `${formatNumber(matches.length)} 话 · ${page + 1} / ${pages} 页` : "没有匹配的章节";
    if (count.textContent !== message) count.textContent = message;

    // Legacy manifests can return multiple rows with the same chapter number.
    const occurrences = new Map();
    const visibleRows = new Map();
    const buttons = [];
    for (const chapter of matches.slice(page * CHAPTERS_PER_PAGE, (page + 1) * CHAPTERS_PER_PAGE)) {
      const index = String(chapter.index);
      const occurrence = occurrences.get(index) ?? 0;
      occurrences.set(index, occurrence + 1);
      const key = `${index}:${occurrence}`;
      const active = Number(chapter.index) === Number(currentChapter);
      const row = chapterRows.get(key) ?? createChapterRow(index, active);
      const disabled = !active && !available(chapter);
      const title = chapter.title || `第 ${index} 话`;
      const status = active ? "当前" : disabled ? (chapter.status === "failed" ? "下载失败" : "待下载") : "";
      if (row.button.disabled !== disabled) row.button.disabled = disabled;
      if (row.title.textContent !== title) row.title.textContent = title;
      if (row.status.textContent !== status) row.status.textContent = status;
      visibleRows.set(key, row);
      buttons.push(row.button);
    }
    for (const [key, row] of chapterRows) {
      if (!visibleRows.has(key)) row.button.remove();
    }
    chapterRows = visibleRows;

    // Reorder siblings around a focused row to keep the browser's focus on it.
    const retainFocus = focusedInsideList && !focused.disabled && buttons.includes(focused);
    let cursor = list.firstElementChild;
    for (const button of buttons) {
      if (button !== cursor && !(retainFocus && button === focused)) list.insertBefore(button, cursor);
      cursor = button.nextElementSibling;
    }
    if (focusedInsideList && !retainFocus) input.focus({ preventScroll: true });
    if (focused === previous && previous.disabled) (next.disabled ? input : next).focus({ preventScroll: true });
    if (focused === next && next.disabled) (previous.disabled ? input : previous).focus({ preventScroll: true });
  }

  function updateMatches({ locate = false } = {}) {
    const currentSource = chapters();
    if (source !== currentSource) {
      source = currentSource;
      searchLabels = null;
    }
    const ordinal = query.match(/^(?:第\s*)?(\d+)(?:\s*(?:[话話回]|章[节節]?))?$/u);
    const exact = ordinal && source.find(chapter => Number(chapter.index) === Number(ordinal[1]));
    if (exact) matches = [exact];
    else if (!query) matches = source;
    else {
      searchLabels ??= source.map(chapter => normalizeChapterQuery(`${chapter.index} ${chapter.title || ""}`));
      matches = source.filter((_chapter, index) => searchLabels[index].includes(query));
    }
    if (locate) {
      const position = !query ? matches.findIndex(chapter => Number(chapter.index) === Number(currentChapter)) : 0;
      page = Math.floor(Math.max(position, 0) / CHAPTERS_PER_PAGE);
    }
    renderRows();
    if (locate) {
      list.scrollTop = 0;
      const selected = list.querySelector('[aria-current="true"]');
      if (selected) {
        const row = selected.getBoundingClientRect();
        list.scrollTop = Math.max(0, row.top - list.getBoundingClientRect().top - (list.clientHeight - row.height) / 2);
      }
    }
  }

  function acceptInput() {
    if (!dialog.open || !current() || composing) return;
    const nextQuery = normalizeChapterQuery(input.value);
    if (nextQuery === query) return;
    query = nextQuery;
    updateMatches({ locate: true });
  }

  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; acceptInput(); });
  input.addEventListener("input", acceptInput);
  input.addEventListener("search", acceptInput);
  input.addEventListener("keydown", event => {
    if (composing || event.isComposing || event.keyCode === 229 || !current()) return;
    if (event.key !== "Enter" && event.key !== "ArrowDown") return;
    event.preventDefault();
    acceptInput();
    list.querySelector("button:not(:disabled)")?.focus();
  });
  for (const [button, direction] of [[previous, -1], [next, 1]]) button.addEventListener("click", () => {
    if (!dialog.open || !current() || button.disabled) return;
    page += direction;
    renderRows();
    list.scrollTop = 0;
    if (button.disabled) (direction < 0 ? next : previous).focus({ preventScroll: true });
  });
  list.addEventListener("click", event => {
    const button = event.target.closest("[data-chapter-index]");
    if (!dialog.open || !current() || !button || button.disabled) return;
    const chapter = chapters().find(item => Number(item.index) === Number(button.dataset.chapterIndex));
    if (!chapter) return;
    if (Number(chapter.index) === Number(currentChapter)) { close(); return; }
    if (!available(chapter)) return;
    close();
    select(chapter, event.detail === 0);
  });
  dialog.querySelector("[data-close]").addEventListener("click", () => close());
  dialog.addEventListener("cancel", event => { event.preventDefault(); if (!composing) close(); });
  container.append(dialog);
  return {
    open({ focusSearch = false } = {}) {
      if (!current() || dialog.open) return;
      input.value = query = "";
      composing = false;
      dialog.showModal();
      updateMatches({ locate: true });
      if (focusSearch) input.focus({ preventScroll: true });
    },
    refresh() {
      if (dialog.open && current() && source !== chapters()) updateMatches();
    },
    close
  };
}
