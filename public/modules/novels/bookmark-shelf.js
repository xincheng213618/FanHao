import { captureWebAccount } from "../../platform/accounts/session-context.js";
import { bookmarkStoragePrefix, localBookmarkBooks, readStoredBookmarks, writeStoredBookmarks } from "./bookmarks.js?v=20261113-novel-bookmark-shelf-01";

const PAGE_SIZE = 16;
const BOOK_BATCH_SIZE = 50;

export function createNovelBookmarkShelf({ api, formatNumber, openBookmark, reopenBook, isReadingHome }) {
  let presentation = null;
  let controller = null;
  const mountedShelves = new WeakMap();

  globalThis.addEventListener?.("storage", event => {
    if (event.storageArea !== localStorage) return;
    for (const section of document.querySelectorAll(".novel-bookmark-shelf[open]")) mountedShelves.get(section)?.(event.key);
  });

  function cancelRead() {
    controller?.abort();
    controller = null;
  }

  function invalidateBook(book) {
    if (!presentation || !book?.sourceRealm || !book.id) return;
    let account;
    try { account = captureWebAccount(); } catch { return; }
    if (presentation.key !== JSON.stringify([account.owner, account.revision, book.sourceRealm])) return;
    const id = String(book.id);
    const checked = presentation.checkedRevisions?.has(id);
    if (!checked && !controller) return;
    if (checked) presentation.invalidBooks.add(id);
    cancelRead();
    for (const section of document.querySelectorAll(".novel-bookmark-shelf[open]")) mountedShelves.get(section)?.(null, id);
  }

  function renderShelf(sourceRealm) {
    if (!sourceRealm) return null;
    let account;
    try { account = captureWebAccount(); } catch { return null; }
    const key = JSON.stringify([account.owner, account.revision, sourceRealm]);
    const storagePrefix = bookmarkStoragePrefix(account, sourceRealm);
    if (presentation?.key !== key) presentation = { key, expanded: false, query: "", page: 0, metadata: null, conflicts: new Set(), invalidBooks: new Set() };
    const browse = presentation;
    cancelRead();

    const section = document.createElement("details");
    section.className = "novel-bookmark-shelf";
    section.open = browse.expanded;
    section.innerHTML = `
      <summary>本机书签</summary>
      <input type="search" aria-label="搜索本机书签" placeholder="书名或章节标题" autocomplete="off">
      <p class="novel-bookmark-shelf-status" role="status"></p>
      <button type="button" class="novel-secondary-button" data-retry hidden>重试书目读取</button>
      <ul></ul>
      <nav aria-label="书签分页" hidden><button type="button" data-prev>上一页</button><span></span><button type="button" data-next>下一页</button></nav>`;
    const summary = section.querySelector("summary"), input = section.querySelector("input");
    const list = section.querySelector("ul"), status = section.querySelector("[role=status]");
    const retry = section.querySelector("[data-retry]"), pager = section.querySelector("nav"), count = pager.querySelector("span");
    const previous = pager.querySelector("[data-prev]"), next = pager.querySelector("[data-next]");
    input.value = browse.query;
    let records = null, projection = null, lastOpen = null, composing = false, readError = "", retryTargeted = false;
    const ownsAccount = () => {
      try {
        const latest = captureWebAccount();
        return latest.owner === account.owner && latest.revision === account.revision;
      } catch { return false; }
    };
    const current = () => section.isConnected && section.open && isReadingHome() && presentation === browse && ownsAccount();

    function cancelOpen() {
      const attempt = lastOpen;
      lastOpen = null;
      attempt?.controller.abort();
      attempt?.button.removeAttribute("aria-busy");
    }

    function cancelShelfWork() {
      cancelRead();
      cancelOpen();
    }

    function readRecords() {
      const latest = localBookmarkBooks(account, sourceRealm);
      const attempt = lastOpen;
      if (attempt && !latest.books.find(book => book.key === attempt.bookKey)?.items.some(mark =>
        sameBookmarkPosition(mark, attempt.mark))) cancelOpen();
      return latest;
    }

    function syncRows({ preserveFocus = false, removedRow } = {}) {
      if (!records || !browse.metadata) return;
      const focused = preserveFocus ? document.activeElement : null;
      const focusedRow = focused && list.contains(focused) ? focused.closest("li") : null;
      const focusedIndex = focusedRow ? Array.from(list.children).indexOf(focusedRow) : -1;
      const query = normalize(browse.query);
      if (!projection || projection.records !== records || projection.metadata !== browse.metadata) {
        const groups = records.books.filter(book => browse.checkedRevisions.has(book.id))
          .map(book => ({ ...book, currentBook: browse.metadata.get(book.id) }));
        groups.sort((a, b) => (a.currentBook?.title || a.id).localeCompare(b.currentBook?.title || b.id));
        const rows = groups.flatMap(book => book.items.map(mark => ({ book, mark, searchText: null })));
        projection = { records, metadata: browse.metadata, rows, matches: rows, query: "" };
      }
      if (query !== projection.query) {
        projection.matches = query ? projection.rows.filter(row => {
          row.searchText ??= normalize(`${row.book.currentBook?.title || ""} ${row.mark.title}`);
          return row.searchText.includes(query);
        }) : projection.rows;
        projection.query = query;
      }
      const matches = projection.matches;
      const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
      browse.page = Math.max(0, Math.min(browse.page, pages - 1));
      pager.hidden = pages === 1;
      previous.disabled = browse.page === 0;
      next.disabled = browse.page === pages - 1;
      count.textContent = `${browse.page + 1} / ${pages}`;
      list.replaceChildren(...matches.slice(browse.page * PAGE_SIZE, (browse.page + 1) * PAGE_SIZE).map(renderRow));
      status.textContent = lastOpen ? "正在打开书签…" : readError || [matches.length ? `${formatNumber(matches.length)} 个书签` : query ? "没有匹配的书签。" : "阅读正文时可保存当前位置。",
        records.unreadable ? "部分本机书签无法读取。" : ""].filter(Boolean).join(" ");
      if (focusedRow) {
        const allowNeighbour = focusedRow === removedRow || !focused.classList.contains("novel-bookmark-shelf-remove");
        const replacement = Array.from(list.children).find(row => row.dataset.novelBookKey === focusedRow.dataset.novelBookKey)
          || (allowNeighbour ? list.children[Math.min(focusedIndex, list.childElementCount - 1)] : null);
        const control = replacement?.getElementsByClassName(focused.classList[0])[0];
        const nextFocus = control && !control.disabled ? control : replacement?.querySelector("button:not(:disabled):not(.novel-bookmark-shelf-remove)") || input;
        nextFocus.focus({ preventScroll: true });
      } else if (focused && pager.contains(focused) && (pager.hidden || focused.disabled)) {
        (pager.hidden ? input : pager.querySelector("button:not(:disabled)") || input).focus({ preventScroll: true });
      }
    }

    function renderRow({ book, mark }) {
      const row = document.createElement("li"), copy = document.createElement("div");
      const open = document.createElement("button"), title = document.createElement("small"), remove = document.createElement("button");
      const bookTitle = book.currentBook?.title || "书籍不可用";
      const checkingBook = browse.invalidBooks.has(book.id);
      const rowKey = `bookmark:${JSON.stringify([sourceRealm, book.id, mark.id])}`;
      row.dataset.novelBookKey = rowKey;
      open.type = remove.type = "button";
      open.className = "novel-bookmark-shelf-open";
      open.textContent = `${mark.title} · ${Math.round((mark.editionRatio ?? mark.ratio) * 10000) / 100}%`;
      open.setAttribute("aria-label", `${bookTitle} · ${open.textContent}`);
      open.disabled = checkingBook || !book.currentBook || book.currentBook.catalogRevision !== mark.catalogRevision;
      function showConflict() {
        const focused = document.activeElement === open;
        open.disabled = true;
        if (!book.currentBook) return;
        title.textContent = `${bookTitle} · 书签需核对`;
        const reopen = document.createElement("button");
        reopen.type = "button";
        reopen.className = "novel-bookmark-shelf-reopen novel-secondary-button";
        reopen.textContent = "重新打开书籍";
        reopen.setAttribute("aria-label", `重新打开书籍 ${bookTitle}`);
        reopen.addEventListener("click", async () => {
          if (!current() || !reopen.isConnected || reopen.getAttribute("aria-busy") === "true") return;
          cancelOpen();
          browse.checkedRevisions.delete(book.id);
          reopen.setAttribute("aria-busy", "true");
          try { await reopenBook({ id: book.id, sourceRealm, title: bookTitle }, rowKey, reopen); }
          finally { reopen.removeAttribute("aria-busy"); }
        });
        copy.append(reopen);
        if (focused) reopen.focus({ preventScroll: true });
      }
      if (lastOpen?.rowKey === rowKey) {
        lastOpen.button = open;
        lastOpen.showConflict = showConflict;
        open.setAttribute("aria-busy", "true");
      }
      title.textContent = bookTitle + (checkingBook ? " · 书目待核对" : open.disabled && book.currentBook ? " · 目录已更新" : "");
      remove.textContent = "移除";
      remove.className = "novel-bookmark-shelf-remove";
      remove.setAttribute("aria-label", `移除书签 ${bookTitle} · ${mark.title}`);
      copy.append(open, title);
      row.append(copy, remove);
      if (!checkingBook && browse.conflicts.has(rowKey)) showConflict();

      open.addEventListener("click", async () => {
        if (!current() || !row.isConnected || open.disabled || lastOpen?.rowKey === rowKey) return;
        const bookmarkStorage = {
          key: book.key,
          contains() {
            try { return ownsAccount() && readStoredBookmarks(book.key).some(saved => sameBookmarkPosition(saved, mark)); }
            catch { return false; }
          }
        };
        if (!bookmarkStorage.contains()) { present({ preserveFocus: true }); return; }
        cancelOpen();
        const attempt = { rowKey, bookId: book.id, bookKey: book.key, mark, button: open, controller: new AbortController(), showConflict };
        lastOpen = attempt;
        const ownsOpen = () => {
          if (!current() || lastOpen !== attempt) return false;
          if (bookmarkStorage.contains()) return true;
          present({ preserveFocus: true });
          return false;
        };
        open.setAttribute("aria-busy", "true");
        status.textContent = "正在打开书签…";
        try {
          const error = await openBookmark(book.id, sourceRealm, mark, rowKey, attempt.controller.signal, bookmarkStorage);
          if (ownsOpen() && error) status.textContent = error;
        } catch (error) {
          if (!ownsOpen()) return;
          if (error?.status === 409) {
            browse.conflicts.add(rowKey);
            attempt.showConflict();
            status.textContent = error.message || "书签对应的目录或章节已变化，请重新打开书籍后核对。";
          } else status.textContent = "书签打开失败，请重试。";
        } finally {
          if (lastOpen === attempt) {
            attempt.button.removeAttribute("aria-busy");
            lastOpen = null;
          }
        }
      });
      remove.addEventListener("click", () => {
        if (!current() || !row.isConnected) return;
        try {
          const stored = readStoredBookmarks(book.key), items = stored.filter(item => item.id !== mark.id);
          if (items.length === stored.length) { present({ preserveFocus: true }); return; }
          writeStoredBookmarks(book.key, items);
          browse.conflicts.delete(rowKey);
          if (lastOpen?.rowKey === rowKey) cancelOpen();
          present({ preserveFocus: true, removedRow: row });
        } catch { status.textContent = "移除失败，请检查浏览器存储。"; }
      });
      return row;
    }

    async function load({ candidates, preserveFocus = false } = {}) {
      if (!current() || controller) return;
      const request = new AbortController();
      controller = request;
      if (document.activeElement === retry) input.focus({ preventScroll: true });
      retry.hidden = true;
      readError = "";
      status.textContent = "正在读取书签书目…";
      try {
        if (!candidates) records = readRecords();
        const books = candidates || records.books;
        const metadata = candidates ? new Map(browse.metadata) : new Map();
        const checkedRevisions = candidates ? new Map(browse.checkedRevisions) : new Map();
        for (let offset = 0; offset < books.length; offset += BOOK_BATCH_SIZE) {
          const params = new URLSearchParams({ sourceRealm });
          for (const book of books.slice(offset, offset + BOOK_BATCH_SIZE)) {
            params.append("id", book.id);
            metadata.delete(book.id);
            checkedRevisions.set(book.id, new Set(book.items.map(mark => mark.catalogRevision)));
          }
          const result = await api(`/api/novels/bookmarks/books?${params}`, { signal: request.signal });
          if (!current() || request.signal.aborted) return;
          if (result.sourceRealm !== sourceRealm || !Array.isArray(result.books)) throw new Error("书签书目版本已变化，请刷新后重试。");
          for (const book of result.books) metadata.set(book.id, book);
        }
        browse.metadata = metadata;
        browse.checkedRevisions = checkedRevisions;
        if (!candidates) browse.invalidBooks.clear();
        else for (const book of books) browse.invalidBooks.delete(book.id);
        syncRows({ preserveFocus });
      } catch (error) {
        if (!current() || request.signal.aborted) return;
        readError = error.message || "书签书目读取失败，请重试。";
        status.textContent = readError;
        retryTargeted = Boolean(candidates);
        retry.hidden = false;
      } finally { if (controller === request) controller = null; }
    }

    function present({ preserveFocus = false, removedRow } = {}) {
      if (!current()) return;
      if (!browse.metadata) { void load({ preserveFocus }); return; }
      try {
        records = readRecords();
        const candidates = records.books.filter(book => browse.invalidBooks.has(book.id)
          || book.items.some(mark => !browse.checkedRevisions.get(book.id)?.has(mark.catalogRevision)));
        if (!candidates.length) { retry.hidden = true; readError = ""; }
        if (!candidates.length || preserveFocus || browse.invalidBooks.size) syncRows({ preserveFocus, removedRow });
        if (candidates.length) void load({ candidates, preserveFocus });
      } catch { status.textContent = "无法读取本机书签，请检查浏览器存储。"; }
    }

    mountedShelves.set(section, (key, invalidBookId) => {
      if ((key !== null && !key.startsWith(storagePrefix)) || !current()) return;
      cancelRead();
      if (invalidBookId && lastOpen?.bookId === invalidBookId) cancelOpen();
      present({ preserveFocus: true });
    });

    summary.addEventListener("click", event => {
      if (!event.defaultPrevented && current()) cancelShelfWork();
    });
    section.addEventListener("toggle", () => {
      if (!section.isConnected || !isReadingHome() || presentation !== browse) return;
      const opening = section.open && !browse.expanded;
      browse.expanded = section.open;
      if (opening) void load();
      else if (!section.open) cancelShelfWork();
    });
    const search = () => {
      if (!current() || composing) return;
      browse.query = input.value;
      browse.page = 0;
      syncRows();
    };
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => { composing = false; search(); });
    input.addEventListener("input", search);
    retry.addEventListener("click", () => {
      if (retryTargeted) present({ preserveFocus: true });
      else void load();
    });
    for (const [button, direction] of [[previous, -1], [next, 1]]) button.addEventListener("click", () => {
      if (!current() || button.disabled) return;
      browse.page += direction;
      syncRows();
      if (button.disabled) (direction < 0 ? next : previous).focus({ preventScroll: true });
    });
    if (section.open) queueMicrotask(present);
    return section;
  }

  return { renderShelf, cancelRead, invalidateBook };
}

function sameBookmarkPosition(left, right) {
  return left.id === right.id && left.chapterId === right.chapterId && left.chapterIndex === right.chapterIndex
    && left.catalogRevision === right.catalogRevision && left.ratio === right.ratio;
}

function normalize(text) { return text.normalize("NFKC").trim().toLocaleLowerCase(); }
