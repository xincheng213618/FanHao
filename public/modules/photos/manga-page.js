import { routeUrl } from "../../js/router.js?v=20261113-manga-shelf-filters-01";
import { readWithTimeout } from "../../js/read-timeout.js";
import { createMangaTaskPanel, mangaJobNeedsLibraryRefresh, mangaJobReadRetryDelay } from "./manga-task-panel.js";
import { createMangaChapterPicker, normalizeChapterQuery } from "./manga-chapter-picker.js";
import { canManageWebLibrary, captureWebAccount } from "../../platform/accounts/session-context.js";

const FAVORITES_KEY = "fanhao.manga.favorites";
const PROGRESS_KEY = "fanhao.manga.progress";
const POSITION_KEY = "fanhao.manga.positions";
const RECENT_KEY = "fanhao.manga.recent";
const CHAPTER_VISIT_LIMIT = 32;
const JOB_STATUS_POLL_INTERVAL_MS = 1200;

export function createMangaPage(deps) {
  const {
    api: hostApi,
    cancelScheduledWorkRendering,
    disconnectPeopleIndexAutoload,
    els,
    formatDateTime,
    formatNumber,
    hidePersonProfile,
    pushRoute,
    resetProgressiveCoverLoading,
    setMainHeader,
    state,
    syncRouteAfterNavigation,
    writeStoredFlag
  } = deps;

  // A timed-out read must leave its navigation alive to offer a retry.
  // Mutations may already be accepted, so never expire or replay them here.
  function api(path, options = {}) {
    if (options.method && options.method !== "GET") return hostApi(path, options);
    return readWithTimeout(new AbortController(), signal => hostApi(path, { ...options, signal }), {
      parentSignal: options.signal, timeoutMessage: "漫画读取超时，请重试"
    });
  }

  function validChapterIndex(value) {
    return (typeof value === "number" || typeof value === "string") && Number.isFinite(Number(value)) && Number(value) > 0;
  }

  function validDirectory(chapters) {
    return Array.isArray(chapters) && chapters.every(chapter => validChapterIndex(chapter?.index));
  }

  function matchesComic(comic, requestedId) {
    if (comic?.id === requestedId) return true;
    // Old bookmarks encode the absolute directory as mg_<base64url>.
    // The server now returns a stable ID and only the directory basename.
    if (!/^mg_[\w-]+$/.test(requestedId) || !/^manga_[\w-]{18}$/.test(comic?.id) || !comic.dirName) return false;
    try {
      const encoded = requestedId.slice(3).replaceAll("-", "+").replaceAll("_", "/");
      const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
      const directory = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return directory.split(/[\\/]/).at(-1) === comic.dirName;
    } catch { return false; }
  }

  async function readComic(comicId, signal) {
    const data = await api(`/api/manga/${encodeURIComponent(comicId)}`, { signal });
    if (!matchesComic(data?.comic, comicId) || !validDirectory(data.comic.chapters)) throw new Error("漫画目录数据不完整，请重试");
    return data;
  }

  const updatePolls = new Map();
  const comicRefreshes = new Map();
  const chapterVisits = new Map();
  let readerOwner = null;
  let readerGeneration = 0;
  let readerView = null;
  let chapterRead = null;
  let libraryVersion = 0;
  const libraryReads = new Set();
  let readerPosition = null;
  let directoryReturn = null;
  let detailView = null;
  let libraryView = null;
  let libraryComicRead = null;
  let libraryComicFeedback = null;
  let userPage = null;
  let addCatalogRefresh = null;
  const taskPanel = createMangaTaskPanel({
    api, formatDateTime, formatNumber,
    openComic: id => void openComic(id, { libraryView }),
    findTrigger: () => els.workGrid.querySelector(".manga-task-trigger"),
    onLibraryChanged(jobs) {
      if (state.activeView !== "manga") return;
      const current = jobs.find(job => job.comicId === state.manga.comic?.id);
      if (current) {
        if (!updatePolls.has(current.comicId)) void refreshComicAfterUpdate(current.comicId, current).catch(() => {});
      } else void readLibrary().then(refreshBackgroundView, () => {});
    }
  });

  window.addEventListener("pageshow", event => {
    if (event.persisted && currentLibraryView(libraryView)) renderView();
  });

  function clearLibraryView() {
    clearLibraryComicRead();
    libraryView?.cards.clear();
    libraryView = null;
  }

  function clearLibraryComicRead({ keepFeedback = false } = {}) {
    const button = libraryComicRead?.view.cards.get(String(libraryComicRead.comicId))?.button;
    button?.removeAttribute("aria-busy");
    button?.removeAttribute("aria-disabled");
    libraryComicRead = null;
    if (!keepFeedback) {
      libraryComicFeedback?.remove();
      libraryComicFeedback = null;
    }
  }

  function currentLibraryComicRead() {
    const read = libraryComicRead;
    return read && currentLibraryView(read.view) && readerRequestCurrent(read.owner) ? read : null;
  }

  function retireLibraryComicRead() {
    if (!readerOwner?.comicId || !readerRequestCurrent(readerOwner) || !currentLibraryView(libraryView)) return;
    // A direct link can fail before the shelf was loaded. Searching or
    // filtering now owns this view and must retire the directory retry.
    if (!state.manga.data) {
      void loadLibrary({ skipRoute: true }, libraryView);
      return;
    }
    readerOwner.controller.abort();
    readerOwner = null;
    clearLibraryComicRead();
    libraryView.generation = ++readerGeneration;
    libraryView.page.dataset.readerGeneration = String(readerGeneration);
    state.manga.loading = false;
    state.manga.status = "";
  }

  function syncLibraryComicFeedback() {
    const read = currentLibraryComicRead();
    if (!read) { clearLibraryComicRead(); return; }
    const record = read.view.cards.get(String(read.comicId)), busy = read.phase === "pending";
    if (record) {
      if (busy) { record.button.setAttribute("aria-busy", "true"); record.button.setAttribute("aria-disabled", "true"); }
      else { record.button.removeAttribute("aria-busy"); record.button.removeAttribute("aria-disabled"); }
    }
    if (!libraryComicFeedback?.isConnected) {
      const node = document.createElement("aside");
      node.className = "manga-library-open-feedback";
      const message = document.createElement("span");
      message.className = "manga-library-open-message";
      message.tabIndex = 0;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "manga-library-open-retry";
      retry.hidden = true;
      retry.addEventListener("click", () => {
        const current = currentLibraryComicRead();
        if (!current || current.phase !== "failed" || node !== libraryComicFeedback || !node.isConnected) return;
        const comic = state.manga.data?.comics?.find(item => String(item.id) === String(current.comicId));
        if (!comic || !current.view.cards.has(String(comic.id)) || !matchesComicQuery(comic, state.manga.query.trim().normalize("NFKC").toLowerCase())) return;
        void openComic(comic.id, { libraryView: current.view });
      });
      node.append(message, retry);
      libraryComicFeedback = node;
      els.workGrid.append(node);
    }
    const node = libraryComicFeedback;
    node.setAttribute("role", busy ? "status" : "alert");
    const text = busy ? `正在读取《${record?.title.textContent || read.title}》的资料和目录` : `《${read.title}》读取失败：${read.error}`;
    if (node.firstElementChild.textContent !== text) node.firstElementChild.textContent = text;
    const retry = node.lastElementChild;
    if (!busy) retry.hidden = false;
    retry.textContent = busy ? "正在读取" : "重试目录";
    retry.disabled = !record;
    retry.setAttribute("aria-disabled", String(busy));
    if (busy) retry.setAttribute("aria-busy", "true");
    else retry.removeAttribute("aria-busy");
  }

  function clearDetailView() {
    detailView?.observer?.disconnect();
    detailView = null;
  }

  function stopReaderPosition() {
    readerPosition?.save();
    readerPosition?.stop();
    readerPosition = null;
  }

  function currentReaderView(view) {
    return Boolean(view && readerView === view && view.page.isConnected && els.workGrid.contains(view.page)
      && state.activeView === "manga" && state.manga.chapter === view.chapter
      && state.manga.comic?.id === view.comicId && readerGeneration === view.generation);
  }

  function currentChapterSource(view) {
    return currentReaderView(view) || currentDetailView(view);
  }

  function mangaDirectoryHistory(comicId) {
    const entry = window.history.state;
    const directory = entry?.mangaDirectory;
    if (entry?.standaloneRoute && entry.view === "manga" && entry.mangaComicId === comicId
        && directory?.accountOwner === captureWebAccount().owner) return directory;
    return null;
  }

  function rememberMangaDirectory(comicId, directory) {
    const entry = window.history.state;
    if (entry?.standaloneRoute && entry.view === "manga" && entry.mangaComicId === comicId) {
      window.history.replaceState({ ...entry, mangaDirectory: directory }, "");
    }
  }

  function chapterHistoryEntry(id, chapterIndex) {
    const entry = window.history.state;
    return entry?.standaloneRoute && entry.view === "manga" && entry.mangaComicId === id
      && Number(entry.mangaChapterIndex) === Number(chapterIndex) ? entry : null;
  }

  function chapterVisitSource() {
    const { owner, revision } = captureWebAccount();
    const { comic, chapter } = state.manga;
    return JSON.stringify([owner, revision, comic.id, comic.site, comic.sourceUrl, comic.createdAt, comic.updatedAt,
      chapter.index, chapter.slug, chapter.title, chapter.images.length]);
  }

  function bindChapterVisit() {
    const entry = chapterHistoryEntry(readerView.comicId, readerView.chapter.index);
    if (!entry) return;
    // Popstate already points at the destination when the outgoing reader saves.
    // Bind the visit once, keeping only an opaque reference in browser history.
    const key = entry.mangaVisit || globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    if (!entry.mangaVisit) {
      try { window.history.replaceState({ ...entry, mangaVisit: key }, ""); }
      catch { return; }
    }
    const source = chapterVisitSource(), previous = chapterVisits.get(key);
    readerView.visit = previous?.source === source ? previous : { comicId: readerView.comicId, source };
    chapterVisits.delete(key);
    chapterVisits.set(key, readerView.visit);
    if (chapterVisits.size > CHAPTER_VISIT_LIMIT) chapterVisits.delete(chapterVisits.keys().next().value);
  }

  function readingPositionFor(id, chapterIndex) {
    const saved = readJsonStorage(mangaHistoryKey(POSITION_KEY), {})?.[id];
    if (!validChapterIndex(saved?.chapter) || !Number.isInteger(saved.page) || saved.page < 0
        || !Number.isFinite(saved.ratio) || saved.ratio < 0 || saved.ratio > 1) return null;
    if (Number(saved.chapter) === Number(chapterIndex)) return saved;
    // Only fill in a visit displaced by another chapter. Do not revive cleared history.
    const visit = chapterVisits.get(chapterHistoryEntry(id, chapterIndex)?.mangaVisit);
    return visit?.position && visit.source === chapterVisitSource()
      && visit.image === state.manga.chapter.images[visit.position.page]?.url ? visit.position : null;
  }

  function revealDirectoryChapter(chapterIndex, focus, fallbackIndex) {
    const visibleRow = index => {
      const record = detailView?.rows.get(String(index));
      return record?.row.isConnected && !record.row.hidden ? record : null;
    };
    const target = visibleRow(chapterIndex) || visibleRow(fallbackIndex);
    if (!target) {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      return;
    }
    target.row.scrollIntoView({ block: "center", behavior: "instant" });
    if (focus) {
      const node = target.button.disabled ? target.row : target.button;
      if (node === target.row) node.tabIndex = -1;
      node.focus({ preventScroll: true });
    }
  }

  function beginReaderRequest(type, comicId = "", source = null) {
    ensureState();
    taskPanel.close({ restoreFocus: false });
    const keepReader = type === "chapter" && currentReaderView(source) && source.comicId === comicId;
    const keepDetail = type === "chapter" && currentDetailView(source) && source.comicId === comicId;
    const keepLibrary = type === "comic" && currentLibraryView(source);
    const keepShelf = keepLibrary || type === "library" && currentLibraryView(source);
    directoryReturn = null;
    if (keepLibrary) clearLibraryComicRead({ keepFeedback: true });
    else if (!keepShelf) clearLibraryView();
    if (!keepDetail) clearDetailView();
    if (keepReader) readerPosition?.retain();
    else { readerView?.chapterPicker?.close({ restoreFocus: false }); stopReaderPosition(); readerView = null; }
    readerOwner?.controller.abort();
    const owner = { type, comicId, generation: ++readerGeneration, controller: new AbortController() };
    readerOwner = owner;
    if (keepReader || keepDetail) source.generation = readerGeneration;
    if (keepShelf) {
      source.generation = readerGeneration;
      source.page.dataset.readerGeneration = String(readerGeneration);
      owner.libraryView = source;
    }
    chapterRead = null;
    state.manga.status = "";
    return owner;
  }

  function readerRequestCurrent(owner) {
    return Boolean(owner && owner === readerOwner && owner.generation === readerGeneration
      && !owner.controller.signal.aborted && state.activeView === "manga");
  }

  function resetReader({ keepComic = false } = {}) {
    ensureState();
    taskPanel.close({ restoreFocus: false });
    directoryReturn = null;
    clearLibraryView();
    clearDetailView();
    stopReaderPosition();
    readerView?.chapterPicker?.close({ restoreFocus: false });
    readerView = null;
    chapterRead = null;
    readerOwner?.controller.abort();
    readerOwner = null;
    readerGeneration += 1;
    state.manga.loading = false;
    state.manga.status = "";
    state.manga.chapter = null;
    if (!keepComic) state.manga.comic = null;
  }

  async function readLibrary(options = {}) {
    const version = ++libraryVersion;
    const removed = new Set();
    libraryReads.add(removed);
    try {
      const data = await api("/api/manga", options);
      if (!Array.isArray(data?.comics) || data.comics.some(comic => typeof comic?.id !== "string" || !comic.id.trim())) {
        throw new Error("漫画书库数据不完整，请重试");
      }
      const current = removed.size
        ? { ...data, comics: data.comics.filter(comic => !removed.has(comic.id)) } : data;
      if (version === libraryVersion && !options.signal?.aborted && state.activeView === "manga") {
        state.manga.data = current;
        if (addCatalogRefresh && addCatalogRefresh.job === state.manga.addJob && version >= addCatalogRefresh.version) {
          setAddCatalogReadError("");
          addCatalogRefresh = null;
        }
      }
      return current;
    } finally {
      libraryReads.delete(removed);
    }
  }

  function refreshBackgroundView() {
    if (state.activeView !== "manga" || state.manga.loading) return;
    if (state.manga.chapter) syncChapterReadFeedback();
    else renderView();
  }

  function readerChapterNeighbors(comic, chapter) {
    const chapters = comic?.chapters || [];
    const position = chapters.findIndex(item => Number(item.index) === Number(chapter?.index));
    return { previous: position > 0 ? chapters[position - 1] : null,
      next: position >= 0 && position < chapters.length - 1 ? chapters[position + 1] : null };
  }

  function refreshReaderChapterNavigation() {
    const page = els.workGrid.querySelector(".manga-reader");
    const comic = state.manga.comic, chapter = state.manga.chapter;
    if (!page || !comic || !chapter || page.dataset.comicId !== String(comic.id)
      || page.dataset.chapterIndex !== String(chapter.index)) return;
    for (const [action, adjacent] of Object.entries(readerChapterNeighbors(comic, chapter))) {
      for (const button of page.querySelectorAll(`[data-action="${action}"]`)) {
        button.disabled = !chapterAvailable(adjacent);
        setChapterButtonBusy(button, Boolean(state.manga.loading));
        button.title = adjacent ? chapterAvailable(adjacent) ? adjacent.title || `第 ${adjacent.index} 话`
          : `${action === "previous" ? "上一话" : "下一话"}尚未下载完成` : "";
      }
    }
    readerView?.chapterPicker?.refresh();
  }

  function ensureState() {
    state.manga ||= {};
    state.manga.data ||= null;
    state.manga.comic ||= null;
    state.manga.chapter ||= null;
    state.manga.query ||= "";
    state.manga.sort ||= "updated";
    state.manga.favoritesOnly = Boolean(state.manga.favoritesOnly);
    state.manga.readingFilter ||= "all";
    state.manga.loading = Boolean(state.manga.loading);
    state.manga.status ||= "";
    state.manga.updates ||= {};
    state.manga.deletingComicId ||= "";
    state.manga.deleteError ||= "";
    state.manga.addOpen = Boolean(state.manga.addOpen);
    state.manga.addUrl ||= "";
    state.manga.addJob ||= null;
    state.manga.addError ||= "";
    state.manga.addCatalogSyncedJobId ||= "";
    state.manga.fitWidth = state.manga.fitWidth !== false;
  }

  function enter(options = {}) {
    ensureState();
    state.selectedPersonId = null;
    state.selectedPerson = null;
    state.works = [];
    hidePersonProfile();
    disconnectPeopleIndexAutoload();
    cancelScheduledWorkRendering();
    resetProgressiveCoverLoading();
    setMainHeader(state.manga.userPage ? "用户" : "漫画馆", "独立漫画书库");
    renderStats();
    renderView();
    if (!options.deferInitialLoad && !state.manga.data) {
      if (state.manga.userPage) void loadUserPage();
      else if (state.manga.comic || state.manga.chapter) void readLibrary().then(refreshBackgroundView, () => {});
      else void loadLibrary({ skipRoute: true });
    }
    syncRouteAfterNavigation(options);
  }

  function applyRouteState(route = {}) {
    ensureState();
    resetReader();
    state.manga.userPage = route.mangaUser === true;
    userPage = null;
    state.manga.query = route.mangaQuery || "";
    state.manga.sort = ["updated", "title", "chapters"].includes(route.mangaSort) ? route.mangaSort : "updated";
    state.manga.favoritesOnly = route.mangaFavorites === true;
    state.manga.readingFilter = ["started", "unread"].includes(route.mangaReading) ? route.mangaReading : "all";
  }

  async function openRouteTarget(route = {}, { initialEntry = false } = {}) {
    ensureState();
    if (route.mangaUser) {
      await loadUserPage();
      return;
    }
    if (route.mangaComicId && route.mangaChapterIndex) {
      const coldEntry = !currentReaderView(readerView) && !currentDetailView(detailView);
      const owner = beginReaderRequest("chapter", route.mangaComicId);
      const detail = openComic(route.mangaComicId, {
        skipRoute: true, render: false, retryComic: () => openRouteTarget(route)
      }, owner);
      const earlyController = initialEntry && typeof globalThis.AbortSignal?.any === "function" ? new AbortController() : null;
      // Hold either outcome until the authoritative comic detail has arrived.
      const earlyChapter = earlyController ? readChapter(route.mangaComicId, route.mangaChapterIndex,
        AbortSignal.any([owner.controller.signal, earlyController.signal])).then(data => ({ data }), error => ({ error })) : null;
      const comic = await detail;
      if (comic?.id === owner.comicId && readerRequestCurrent(owner)) {
        await openChapter(route.mangaChapterIndex, { skipRoute: true, restorePosition: true, coldEntry }, owner, earlyChapter);
      } else earlyController?.abort();
      return;
    }
    if (route.mangaComicId) {
      await openComic(route.mangaComicId, { skipRoute: true, directory: mangaDirectoryHistory(route.mangaComicId) });
      return;
    }
    await loadLibrary({ skipRoute: true });
  }

  async function loadUserPage() {
    const request = beginReaderRequest("user");
    const options = { signal: request.controller.signal };
    userPage = null;
    renderView();
    try {
      const [account] = await Promise.all([api("/api/accounts/status", options), readLibrary(options)]);
      if (!readerRequestCurrent(request)) return;
      const owner = captureWebAccount().owner;
      const expectedOwner = account.user?.id ? `account:${account.user.id}` : "guest";
      if (owner !== expectedOwner) throw new Error("账号状态已变化，请重试。");
      userPage = { account: account.user || null, owner };
    } catch (error) {
      if (!readerRequestCurrent(request) || error?.code === "ACCOUNT_CHANGED") return;
      request.controller.abort();
      userPage = { error: error.message || "用户资料读取失败。" };
    }
    renderView();
  }

  async function loadLibrary(options = {}, source = null) {
    const owner = beginReaderRequest("library", "", source);
    state.manga.comic = null;
    state.manga.chapter = null;
    state.manga.loading = true;
    state.manga.status = "正在读取漫画书库";
    renderView();
    try {
      await readLibrary({ signal: owner.controller.signal });
      if (!readerRequestCurrent(owner)) return null;
      state.manga.status = "";
    } catch (error) {
      if (!readerRequestCurrent(owner)) return null;
      owner.libraryReadFailed = true;
      state.manga.status = error.message || "漫画书库读取失败";
    } finally {
      if (readerRequestCurrent(owner)) {
        state.manga.loading = false;
        renderView();
        if (!options.skipRoute) syncRouteAfterNavigation(options);
      }
    }
    return state.manga.data;
  }

  async function openComic(comicId, options = {}, owner = beginReaderRequest("comic", comicId, options.libraryView)) {
    state.manga.comic = null;
    state.manga.chapter = null;
    state.manga.deleteError = "";
    state.manga.loading = true;
    state.manga.status = "正在读取作品资料和目录";
    if (owner.libraryView) {
      const record = owner.libraryView.cards.get(String(comicId));
      libraryComicRead = { owner, view: owner.libraryView, comicId, title: record?.title.textContent || String(comicId), phase: "pending", error: "" };
      syncLibraryComicFeedback();
    } else if (options.render !== false) renderView();
    try {
      const data = await readComic(comicId, owner.controller.signal);
      if (!readerRequestCurrent(owner)) return null;
      clearLibraryComicRead();
      owner.comicId = data.comic.id;
      state.manga.comic = data.comic;
      state.manga.updates[owner.comicId] = data.update || { status: "idle" };
      state.manga.chapter = null;
      state.manga.status = "";
      if (options.directory) directoryReturn = { ...options.directory, comicId: owner.comicId, generation: readerGeneration };
      if (options.render !== false) renderView();
      syncRouteAfterNavigation(options);
      if (options.render !== false && directoryReturn) {
        revealDirectoryChapter(directoryReturn.chapterIndex, directoryReturn.focus, directoryReturn.fallbackIndex);
      } else window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      if (data.update?.status === "running") void watchComicUpdate(owner.comicId);
      return state.manga.comic;
    } catch (error) {
      if (!readerRequestCurrent(owner)) return null;
      state.manga.status = error.message || "漫画详情读取失败";
      if (libraryComicRead?.owner === owner) { libraryComicRead.phase = "failed"; libraryComicRead.error = state.manga.status; }
      else owner.retryComic = options.retryComic || (() => openComic(comicId, options));
      renderView();
      return null;
    } finally {
      if (readerRequestCurrent(owner)) {
        state.manga.loading = false;
        syncLibraryComicFeedback();
      }
    }
  }

  function comicUpdate(comicId) {
    return state.manga.updates?.[comicId] || { status: "idle" };
  }

  function isUpdateRunning(job) {
    return ["starting", "running"].includes(String(job?.status || ""));
  }

  function isNewerMangaJob(candidate, receipt) {
    if (!candidate?.id || !receipt?.id || candidate.id === receipt.id) return false;
    const currentTime = Date.parse(candidate.startedAt), receiptTime = Date.parse(receipt.startedAt);
    if (currentTime !== receiptTime) return currentTime > receiptTime;
    const sequence = /^manga-update-\d+-(\d+)$/u;
    return Number(sequence.exec(candidate.id)?.[1]) > Number(sequence.exec(receipt.id)?.[1]);
  }

  function updateButtonLabel(job) {
    if (isUpdateRunning(job)) {
      const completed = Number(job.completedChapters || 0);
      const pending = Number(job.pendingChapters);
      return Number.isFinite(pending) && pending > 0
        ? `更新中 ${Math.min(pending, completed + 1)}/${pending}`
        : "正在检查更新";
    }
    if (job?.status === "failed") return "重试更新";
    if (job?.status === "complete") return "再次更新";
    return "更新漫画";
  }

  function updateStatusText(job) {
    if (!job || job.status === "idle") return "";
    if (job.message) return String(job.message);
    if (job.status === "starting") return "正在启动增量更新";
    if (job.status === "running") return "正在检查远程目录";
    if (job.status === "failed") return "漫画更新失败";
    return "漫画更新完成";
  }

  function jobProgressMarkup(job, refreshFailed = false) {
    if (!job || job.status === "idle") return "";
    const percent = Math.max(0, Math.min(100, Number(job.progressPercent || (job.status === "complete" ? 100 : 0))));
    const totalChapters = Math.max(0, Number(job.totalChapters || 0));
    const completedChapters = Math.min(totalChapters, Math.max(0, Number(job.cachedChapters || 0)) + Math.max(0, Number(job.completedChapters || 0)));
    const stats = [];
    if (job.totalChapters != null) stats.push(`目录 ${formatNumber(job.totalChapters)} 章`);
    if (job.totalChapters != null) stats.push(`已完成 ${formatNumber(completedChapters)} 章`);
    if (job.totalChapters != null) stats.push(`剩余 ${formatNumber(Math.max(0, totalChapters - completedChapters))} 章`);
    if (Number(job.totalImages) > 0) stats.push(`本章图片 ${formatNumber(job.completedImages || 0)}/${formatNumber(job.totalImages)}`);
    if (Number(job.failedChapters || job.failedImages) > 0) {
      stats.push(`失败 ${formatNumber(Number(job.failedImages || 0) + Number(job.failedChapters || 0))}`);
    }
    if (Number(job.downloadedBytes) > 0) stats.push(formatBytes(job.downloadedBytes));
    const current = job.currentChapterTitle
      ? `<span class="manga-job-current">${escapeHtml(job.currentChapterTitle)}</span>`
      : "";
    const interrupted = job.statusReadInterrupted ? '<span class="manga-job-current">状态暂时无法读取，正在重试。</span>' : "";
    const refreshError = refreshFailed ? '<span class="manga-job-current">任务结果已确认，目录暂时无法刷新。</span>' : "";
    return `
      <div class="manga-job-progress is-${escapeAttr(job.status)}" role="status">
        <div class="manga-job-progress-head"><strong>${escapeHtml(updateStatusText(job))}</strong><span>${Math.round(percent)}%</span></div>
        <div class="manga-job-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}"><i style="width:${percent}%"></i></div>
        ${current}${interrupted}${refreshError}<div class="manga-job-progress-meta">${stats.map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</div>
      </div>
    `;
  }

  function chapterAvailable(chapter) {
    return ["done", "repaired"].includes(String(chapter?.status || "").toLowerCase())
      && Number(chapter?.downloadedCount || 0) > 0;
  }

  function mangaWholeDownloadReady(comic = {}) {
    const chapterCount = Math.max(0, Number(comic.chapterCount || 0));
    const doneChapterCount = Math.max(0, Number(comic.doneChapterCount || 0));
    const imageCount = Math.max(0, Number(comic.imageCount || 0));
    const downloadedCount = Math.max(0, Number(comic.downloadedCount || 0));
    const failedCount = Math.max(0, Number(comic.failedCount || 0));
    return chapterCount > 0
      && doneChapterCount >= chapterCount
      && imageCount > 0
      && downloadedCount >= imageCount
      && failedCount === 0;
  }

  async function startComicUpdate(comicId) {
    if (!comicId || isUpdateRunning(comicUpdate(comicId))) return;
    const refresh = comicRefreshes.get(comicId);
    if (refresh) {
      if (!refresh.pending) await refreshComicAfterUpdate(comicId, refresh.job);
      return;
    }
    state.manga.updates[comicId] = { status: "starting", message: "正在启动增量更新" };
    refreshBackgroundView();
    try {
      const result = await api(`/api/manga/${encodeURIComponent(comicId)}/update`, { method: "POST" });
      state.manga.updates[comicId] = result.job || { status: "running" };
      refreshBackgroundView();
      if (isUpdateRunning(result.job)) {
        void watchComicUpdate(comicId);
      } else if (mangaJobNeedsLibraryRefresh(result.job)) {
        await refreshComicAfterUpdate(comicId, result.job);
      }
    } catch (error) {
      state.manga.updates[comicId] = {
        status: "failed",
        message: error.message || "漫画更新启动失败"
      };
      refreshBackgroundView();
    }
  }

  function watchComicUpdate(comicId) {
    if (updatePolls.has(comicId)) return updatePolls.get(comicId);
    const polling = (async () => {
      while (isUpdateRunning(comicUpdate(comicId))) {
        const jobId = comicUpdate(comicId).id;
        const isCurrent = () => {
          const current = comicUpdate(comicId);
          return isUpdateRunning(current) && (!jobId || jobId === current.id);
        };
        const data = await readRunningMangaJob(`/api/manga/${encodeURIComponent(comicId)}/update`, isCurrent, () => {
          state.manga.updates[comicId] = { ...comicUpdate(comicId), statusReadInterrupted: true };
          if (state.manga.comic?.id === comicId) refreshBackgroundView();
        });
        if (!data || !isCurrent()) continue;
        state.manga.updates[comicId] = data.job || { status: "idle" };
        if (state.manga.comic?.id === comicId) refreshBackgroundView();
      }
      const job = comicUpdate(comicId);
      if (mangaJobNeedsLibraryRefresh(job)) await refreshComicAfterUpdate(comicId, job);
      return job;
    })().catch((error) => {
      state.manga.updates[comicId] = {
        status: "failed",
        message: error.message || "漫画更新状态读取失败"
      };
      if (state.manga.comic?.id === comicId) refreshBackgroundView();
      return state.manga.updates[comicId];
    }).finally(() => updatePolls.delete(comicId));
    updatePolls.set(comicId, polling);
    return polling;
  }

  async function refreshComicAfterUpdate(comicId, finishedJob) {
    const previous = state.manga.updates[comicId];
    if (isUpdateRunning(previous) || isNewerMangaJob(previous, finishedJob) || comicRefreshes.get(comicId)?.pending) return;
    const generation = readerGeneration;
    const refresh = { job: finishedJob, pending: true };
    comicRefreshes.set(comicId, refresh);
    if (state.manga.comic?.id === comicId) refreshBackgroundView();
    const [detailRead, libraryRead] = await Promise.allSettled([
      readComic(comicId),
      readLibrary()
    ]);
    if (comicRefreshes.get(comicId) !== refresh) return;
    const detail = detailRead.status === "fulfilled" ? detailRead.value : null;
    if (state.manga.updates[comicId] === previous) {
      const current = detail?.update;
      state.manga.updates[comicId] = isUpdateRunning(current) || isNewerMangaJob(current, finishedJob) ? current : finishedJob;
    }
    if (isUpdateRunning(comicUpdate(comicId)) || (detail && libraryRead.status === "fulfilled")) {
      comicRefreshes.delete(comicId);
    } else refresh.pending = false;
    if (detail && generation === readerGeneration && state.manga.comic?.id === comicId) {
      state.manga.comic = { ...state.manga.comic, ...detail.comic };
    }
    refreshBackgroundView();
  }

  async function startAddComic(url) {
    const value = String(url || "").trim();
    if (!value || isUpdateRunning(state.manga.addJob)) return;
    state.manga.addUrl = value;
    state.manga.addError = "";
    state.manga.addCatalogSyncedJobId = "";
    addCatalogRefresh = null;
    state.manga.addJob = { status: "starting", message: "正在启动漫画采集", progressPercent: 1 };
    refreshBackgroundView();
    try {
      const result = await api("/api/manga/add", { method: "POST", body: { url: value } });
      state.manga.addJob = result.job;
      refreshBackgroundView();
      if (isUpdateRunning(result.job)) void watchAddJob(result.job.id);
      else if (mangaJobNeedsLibraryRefresh(result.job)) await refreshLibraryAfterAdd(result.job);
    } catch (error) {
      state.manga.addJob = { status: "failed", message: error.message || "漫画添加失败" };
      state.manga.addError = error.message || "漫画添加失败";
      refreshBackgroundView();
    }
  }

  function watchAddJob(jobId) {
    const pollKey = `add:${jobId}`;
    if (updatePolls.has(pollKey)) return updatePolls.get(pollKey);
    const isCurrent = () => state.manga.addJob?.id === jobId && isUpdateRunning(state.manga.addJob);
    const polling = (async () => {
      let readingPreview = false;
      while (isCurrent()) {
        const data = await readRunningMangaJob(`/api/manga/jobs/${encodeURIComponent(jobId)}`, isCurrent, () => {
          state.manga.addJob = { ...state.manga.addJob, statusReadInterrupted: true };
          if (!state.manga.comic) refreshBackgroundView();
        });
        if (!data || !isCurrent()) break;
        state.manga.addJob = data.job;
        if (data.job?.comicId) state.manga.updates[data.job.comicId] = data.job;
        if (!readingPreview && isUpdateRunning(data.job) && data.job.totalChapters != null && state.manga.addCatalogSyncedJobId !== jobId) {
          readingPreview = true;
          void readLibrary().then(library => {
            const current = state.manga.addJob;
            if (current?.id !== jobId || !isUpdateRunning(current)) return;
            if (library.comics?.some(comic => comic.id === data.job.comicId)) state.manga.addCatalogSyncedJobId = jobId;
            if (!state.manga.comic) refreshBackgroundView();
          }).catch(() => {}).finally(() => { readingPreview = false; });
        }
        if (!state.manga.comic) refreshBackgroundView();
      }
      const job = state.manga.addJob;
      if (job?.id === jobId && mangaJobNeedsLibraryRefresh(job)) await refreshLibraryAfterAdd(job);
      return job;
    })().catch((error) => {
      if (!isCurrent()) return state.manga.addJob;
      state.manga.addJob = { status: "failed", message: error.message || "漫画采集状态读取失败" };
      state.manga.addError = state.manga.addJob.message;
      if (!state.manga.comic) refreshBackgroundView();
      return state.manga.addJob;
    }).finally(() => updatePolls.delete(pollKey));
    updatePolls.set(pollKey, polling);
    return polling;
  }

  async function readRunningMangaJob(url, isCurrent, onRetry) {
    let delay = JOB_STATUS_POLL_INTERVAL_MS;
    while (isCurrent()) {
      await new Promise(resolve => window.setTimeout(resolve, delay));
      if (!isCurrent()) break;
      try {
        return await api(url);
      } catch (error) {
        if (!isCurrent()) break;
        const retryDelay = mangaJobReadRetryDelay(error);
        if (!retryDelay) throw error;
        if (delay === JOB_STATUS_POLL_INTERVAL_MS) onRetry();
        delay = retryDelay;
      }
    }
    return null;
  }

  async function refreshLibraryAfterAdd(job) {
    const refresh = { job, version: libraryVersion + 1 };
    addCatalogRefresh = refresh;
    await readLibrary().catch(() => {});
    if (state.manga.addJob === job && addCatalogRefresh === refresh) {
      setAddCatalogReadError("书库暂时无法刷新。");
    }
    if (!state.manga.comic) refreshBackgroundView();
  }

  function setAddCatalogReadError(error) {
    const input = currentLibraryView(libraryView) && libraryView.page.querySelector(".manga-add-panel input:not(:disabled)");
    if (input) state.manga.addUrl = input.value;
    state.manga.addError = error;
  }

  async function deleteComicFromLibrary(comic) {
    if (!comic?.id || state.manga.deletingComicId || isUpdateRunning(comicUpdate(comic.id))) return;
    const confirmed = window.confirm(
      `确定删除《${comic.title}》吗？\n\n整本漫画会移入本地回收区，并从自动采集列表移除。`
    );
    if (!confirmed) return;
    libraryVersion += 1;
    if (readerOwner?.comicId === comic.id) resetReader({ keepComic: true });
    state.manga.deletingComicId = comic.id;
    state.manga.deleteError = "";
    state.manga.status = "正在把漫画移入回收区";
    renderView();
    try {
      await api(`/api/manga/${encodeURIComponent(comic.id)}`, { method: "DELETE" });
      for (const removed of libraryReads) removed.add(comic.id);
      if (state.manga.data?.comics) {
        state.manga.data.comics = state.manga.data.comics.filter((item) => item.id !== comic.id);
      }
      delete state.manga.updates[comic.id];
      comicRefreshes.delete(comic.id);
      forgetComicState(comic.id);
      for (const [key, visit] of chapterVisits) if (visit.comicId === comic.id) chapterVisits.delete(key);
      if (state.manga.comic?.id === comic.id || readerOwner?.comicId === comic.id) {
        resetReader();
        state.manga.status = `《${comic.title}》已移入回收区`;
        renderView();
        pushRoute({ mangaComicId: "", mangaChapterIndex: "" });
        window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      } else {
        refreshBackgroundView();
      }
    } catch (error) {
      if (state.manga.comic?.id === comic.id) state.manga.deleteError = error.message || "漫画删除失败";
    } finally {
      state.manga.deletingComicId = "";
      if (state.manga.comic?.id === comic.id) refreshBackgroundView();
    }
  }

  function readChapter(comicId, chapterIndex, signal) {
    return api(`/api/manga/${encodeURIComponent(comicId)}/chapters/${encodeURIComponent(String(chapterIndex))}`, { signal });
  }

  async function openChapter(chapterIndex, options = {}, owner, earlyChapter = null) {
    const comic = state.manga.comic;
    if (!comic) return;
    if (!owner && chapterRead?.phase === "loading" && readerRequestCurrent(chapterRead.owner)
        && chapterRead.comicId === comic.id && Number(chapterRead.index) === Number(chapterIndex)
        && chapterRead.restorePosition === Boolean(options.restorePosition)) return chapterRead.promise;
    const source = currentReaderView(readerView) ? readerView : currentDetailView(detailView) ? detailView : null;
    owner ||= beginReaderRequest("chapter", comic.id, source);
    if (!readerRequestCurrent(owner) || owner.comicId !== comic.id) return null;
    const read = chapterRead = { owner, comicId: comic.id, index: chapterIndex, options: { ...options },
      restorePosition: Boolean(options.restorePosition), phase: "loading", view: currentChapterSource(source) ? source : null };
    state.manga.loading = true;
    state.manga.status = "正在读取章节";
    if (read.view) syncChapterReadFeedback();
    else if (options.coldEntry) els.workGrid.replaceChildren(renderStatus());
    else renderView();
    read.promise = (async () => {
      try {
        const result = earlyChapter ? await earlyChapter : null;
        if (!readerRequestCurrent(owner)) return null;
        if (result && "error" in result) {
          const appearedInCatalog = result.error?.status === 404 && comic.chapters?.some(chapter =>
            Number(chapter.index) === Number(chapterIndex) && chapterAvailable(chapter));
          if (!appearedInCatalog) throw result.error;
        }
        const earlyData = result?.data;
        // A comic update during startup can leave the earlier chapter snapshot stale.
        const olderSnapshot = earlyData && Date.parse(earlyData.comic?.updatedAt) < Date.parse(comic.updatedAt);
        const data = earlyData && !olderSnapshot ? earlyData : await readChapter(comic.id, chapterIndex, owner.controller.signal);
        if (!readerRequestCurrent(owner) || state.manga.comic?.id !== comic.id) return null;
        // Validate both the early and ordinary response before changing
        // directory history, the mounted reader or saved progress.
        const chapter = data?.chapter;
        if (data?.comic?.id !== comic.id || (data.comic.chapters !== undefined && !validDirectory(data.comic.chapters))
            || (chapter?.comicId != null && chapter.comicId !== comic.id)
            || !validChapterIndex(chapter?.index) || Number(chapter.index) !== Number(chapterIndex)
            || !Array.isArray(chapter.images) || !chapter.images.length
            || chapter.images.some(image => typeof image?.url !== "string" || !image.url.trim())) {
          throw new Error("漫画章节数据不完整，请重试");
        }
        let directory = mangaDirectoryHistory(comic.id);
        if (!options.skipRoute && currentDetailView(read.view)) {
          directory = { chapterIndex, query: read.view.input.value, accountOwner: captureWebAccount().owner,
            focus: read.view.rows.get(String(chapterIndex))?.button === document.activeElement };
          rememberMangaDirectory(comic.id, directory);
        }
        // Flush the visible source chapter before changing its identity.
        readerPosition?.retain();
        stopReaderPosition();
        chapterRead = null;
        state.manga.comic = { ...state.manga.comic, ...data.comic };
        state.manga.chapter = { ...chapter, comicId: comic.id };
        state.manga.status = "";
        state.manga.loading = false;
        saveProgress(comic.id, chapter.index);
        renderView({ position: options.restorePosition ? readingPositionFor(comic.id, chapter.index) : null });
        syncRouteAfterNavigation(options);
        bindChapterVisit();
        if (!options.skipRoute && directory) rememberMangaDirectory(comic.id, directory);
        return state.manga.chapter;
      } catch (error) {
        if (!readerRequestCurrent(owner)) return null;
        read.phase = "failed";
        read.message = error.message || "章节读取失败";
        state.manga.status = read.message;
        state.manga.loading = false;
        if (options.coldEntry && !read.view) renderView();
        else syncChapterReadFeedback();
      } finally {
        if (readerRequestCurrent(owner)) {
          state.manga.loading = false;
          refreshReaderChapterNavigation();
        }
      }
    })();
    return read.promise;
  }

  function setChapterButtonBusy(button, busy) {
    if (!button) return;
    if (busy) { button.setAttribute("aria-busy", "true"); button.setAttribute("aria-disabled", "true"); }
    else { button.removeAttribute("aria-busy"); button.removeAttribute("aria-disabled"); }
  }

  function detailReadIndex(comic) {
    const available = comic.chapters?.filter(chapterAvailable) || [], saved = progressFor(comic.id);
    return available.some(item => Number(item.index) === Number(saved)) ? saved : available[0]?.index;
  }

  function syncChapterReadFeedback() {
    const view = currentReaderView(readerView) ? readerView : currentDetailView(detailView) ? detailView : null;
    if (!view) return;
    const read = chapterRead && readerRequestCurrent(chapterRead.owner) && chapterRead.comicId === state.manga.comic?.id ? chapterRead : null;
    if (read && (!read.view || read.view.comicId === view.comicId && read.view.chapter === view.chapter
        && read.view.generation === read.owner.generation && view.generation === read.owner.generation)) read.view = view;
    const current = read && read.view === view;
    const busy = Boolean(current && read.phase === "loading");
    refreshReaderChapterNavigation();
    if (currentDetailView(view)) {
      let button;
      if (busy) {
        const index = Number(read.index);
        if (!read.restorePosition) button = view.rows.get(String(index))?.button;
        else if (Number(detailReadIndex(state.manga.comic)) === index) button = view.page.querySelector('[data-action="read"]');
      }
      if (view.busyButton !== button) {
        setChapterButtonBusy(view.busyButton, false);
        setChapterButtonBusy(button, true);
        view.busyButton = button;
      }
    }
    if (!current) { view.feedback?.remove(); view.feedback = null; return; }
    if (!view.feedback) {
      const node = document.createElement("aside"), text = document.createElement("span"), retry = document.createElement("button");
      node.className = "manga-chapter-feedback";
      node.tabIndex = -1;
      text.tabIndex = 0;
      retry.type = "button";
      retry.dataset.action = "retry-chapter";
      retry.textContent = "重试本话";
      retry.hidden = true;
      retry.addEventListener("click", () => {
        const pending = chapterRead;
        if (!node.isConnected || !currentChapterSource(view) || pending?.view !== view
            || pending.phase !== "failed" || !readerRequestCurrent(pending.owner)) return;
        const target = state.manga.comic.chapters?.find(item => Number(item.index) === Number(pending.index));
        if (!chapterAvailable(target)) return;
        void openChapter(pending.index, pending.options);
      });
      node.append(text, retry);
      view.feedback = node;
      (view.page.querySelector(".manga-reader-floating") || view.page).append(node);
    }
    const chapter = state.manga.comic.chapters?.find(item => Number(item.index) === Number(read.index));
    const target = chapter?.title || `第 ${read.index} 话`, message = busy ? `正在读取 ${target}…` : `${target} 读取失败：${read.message}`;
    const node = view.feedback;
    node.setAttribute("role", busy ? "status" : "alert");
    node.setAttribute("aria-busy", String(busy));
    if (node.firstElementChild.textContent !== message) node.firstElementChild.textContent = message;
    const retry = node.lastElementChild;
    if (!busy) retry.hidden = false;
    retry.textContent = busy ? "正在读取" : "重试本话";
    retry.disabled = !chapterAvailable(chapter);
    setChapterButtonBusy(retry, busy);
  }

  function renderStats() {
    if (els.statsRow) els.statsRow.innerHTML = "";
  }

  function renderView(options = {}) {
    ensureState();
    if (!state.manga.chapter && !state.manga.comic && refreshLibraryKeepingControls()) { syncLibraryComicFeedback(); return; }
    if (!state.manga.chapter && state.manga.comic && refreshDetailKeepingCatalog()) { syncChapterReadFeedback(); return; }
    clearLibraryView();
    stopReaderPosition();
    readerView?.chapterPicker?.close({ restoreFocus: false });
    readerView = null;
    els.workGrid.innerHTML = "";
    els.workGrid.className = "work-grid manga-workspace";
    if (state.manga.chapter && state.manga.comic) {
      const page = renderReader();
      els.workGrid.append(page);
      if (!state.manga.loading) {
        const position = Object.hasOwn(options, "position") ? options.position : readingPositionFor(state.manga.comic.id, state.manga.chapter.index);
        readerPosition = trackReaderPosition(page, position);
      }
    } else if (state.manga.comic) {
      els.workGrid.append(renderDetail());
    } else if (state.manga.userPage) {
      els.workGrid.append(renderUserPage());
    } else {
      els.workGrid.append(renderLibrary());
    }
    syncChapterReadFeedback();
    if (state.manga.loading && currentReaderView(readerView) && chapterRead?.view === readerView && !readerPosition) {
      readerPosition = trackReaderPosition(readerView.page, null, { keepScroll: true });
    }
  }

  function refreshLibraryKeepingControls() {
    const current = els.workGrid.querySelector(".manga-library");
    const controls = current?.querySelector(".manga-library-controls");
    const view = libraryView;
    if (!controls || !currentLibraryView(view) || view.page !== current) return false;
    const shelf = libraryShelf(view.shelf);
    const { comics } = shelf;
    const next = renderLibrary({ includeCards: false, comics });
    const children = [...next.children];
    const replacement = next.querySelector(".manga-library-controls");
    const retained = new Map([[replacement, controls]]);
    const header = current.querySelector(".manga-header");
    const nextHeader = next.querySelector(".manga-header");
    if (header) {
      const libraryLink = header.querySelector(".manga-library-link");
      libraryLink.classList.toggle("active", !state.manga.query);
      libraryLink.href = nextHeader.querySelector(".manga-library-link").getAttribute("href");
      header.querySelector(".manga-task-trigger").hidden = !canManageWebLibrary();
      retained.set(nextHeader, header);
    }
    const add = current.querySelector(".manga-add-panel"), nextAdd = next.querySelector(".manga-add-panel");
    if (add?.dataset.addViewKey && add.dataset.addViewKey === nextAdd?.dataset.addViewKey) retained.set(nextAdd, add);
    const nextGrid = next.querySelector(".manga-card-grid");
    if (nextGrid) {
      const retainGrid = view.grid?.parentElement === current;
      if (retainGrid) retained.set(nextGrid, view.grid);
      else view.grid = nextGrid;
      if (!retainGrid || view.shelf !== shelf) updateLibraryCards(view, comics);
    } else {
      view.cards.clear();
      view.grid = null;
    }
    view.shelf = shelf;
    // Keep the whole live form/ancestor chain connected. Even a temporary move
    // would blur a native select or interrupt an active IME composition.
    const keep = new Set(retained.values());
    for (const child of [...current.children]) if (!keep.has(child)) child.remove();
    let cursor = current.firstChild;
    for (const child of children) {
      const live = retained.get(child);
      if (live) cursor = live.nextSibling;
      else current.insertBefore(child, cursor);
    }
    const searching = next.classList.contains("manga-search-page");
    current.classList.toggle("manga-search-page", searching);
    controls.querySelector('[data-action="add"]').hidden = searching || !canManageWebLibrary();
    controls.querySelector('[data-action="clear-search"]').hidden = !searching;
    controls.querySelector("select").value = state.manga.sort;
    syncLibraryFilters(controls, comics.length);
    return true;
  }

  function hasLibraryFilters() {
    return state.manga.favoritesOnly || state.manga.readingFilter !== "all";
  }

  function syncLibraryFilters(controls, count) {
    controls.querySelector('[data-action="filter-favorites"]').setAttribute("aria-pressed", String(state.manga.favoritesOnly));
    for (const button of controls.querySelectorAll("[data-reading-filter]")) {
      button.setAttribute("aria-pressed", String(button.dataset.readingFilter === state.manga.readingFilter));
    }
    controls.querySelector('[data-action="clear-filters"]').hidden = !hasLibraryFilters();
    const status = controls.querySelector(".manga-filter-count");
    status.hidden = !hasLibraryFilters() || Boolean(state.manga.query) || !state.manga.data || state.manga.loading;
    status.textContent = status.hidden ? "" : `${formatNumber(count)} 部漫画`;
  }

  function renderLibrary({ includeCards = true, comics = [] } = {}) {
    const page = document.createElement("div");
    const searching = Boolean(state.manga.query);
    page.className = "manga-library";
    page.classList.toggle("manga-search-page", searching);
    page.dataset.readerGeneration = String(readerGeneration);
    const view = includeCards ? { page, generation: readerGeneration, grid: null, cards: new Map(), shelf: libraryShelf() } : null;
    if (view) {
      libraryView = view;
      comics = view.shelf.comics;
    }
    page.append(renderMangaHeader(searching ? "search" : "library"));

    const controls = document.createElement("form");
    controls.className = "manga-library-controls";
    controls.setAttribute("role", "search");
    const current = () => page.isConnected && state.activeView === "manga" && !state.manga.comic && !state.manga.chapter
      && page.dataset.readerGeneration === String(readerGeneration);
    controls.innerHTML = `
      <label class="manga-search"><span>搜索</span><input type="search" value="${escapeAttr(state.manga.query)}" placeholder="书名、作者、标签" autocomplete="off"></label>
      <label class="manga-sort"><span>排序</span><select><option value="updated">最近更新</option><option value="title">书名</option><option value="chapters">章节最多</option></select></label>
      <button type="submit">查找漫画</button>
      <button class="manga-add-toggle" type="button" data-action="add" ${searching || !canManageWebLibrary() ? "hidden" : ""}>添加漫画</button>
      <button class="manga-search-back" type="button" data-action="clear-search" ${searching ? "" : "hidden"}>返回书库</button>
      <div class="manga-shelf-filters" role="group" aria-label="书库筛选">
        <button type="button" data-action="filter-favorites" aria-pressed="false">仅收藏</button>
        <div class="manga-reading-filter" role="group" aria-label="阅读进度">
          <button type="button" data-reading-filter="all">全部进度</button>
          <button type="button" data-reading-filter="started">有阅读记录</button>
          <button type="button" data-reading-filter="unread">未开始</button>
        </div>
        <button type="button" data-action="clear-filters" hidden>清除筛选</button>
        <span class="manga-filter-count" role="status" hidden></span>
      </div>
    `;
    const input = controls.querySelector("input"), sort = controls.querySelector("select");
    sort.value = state.manga.sort;
    syncLibraryFilters(controls, comics.length);
    const commitQuery = () => {
      if (!current()) return;
      retireLibraryComicRead();
      state.manga.query = input.value.trim();
      state.manga.sort = sort.value;
      renderView();
      pushRoute({ mangaQuery: state.manga.query, mangaSort: state.manga.sort });
    };
    controls.addEventListener("submit", (event) => {
      event.preventDefault();
      commitQuery();
    });
    input.addEventListener("search", () => {
      if (state.manga.query && !input.value.trim()) commitQuery();
    });
    controls.querySelector('[data-action="clear-search"]').addEventListener("click", () => {
      if (!current() || !state.manga.query) return;
      input.value = "";
      commitQuery();
      input.focus({ preventScroll: true });
    });
    sort.addEventListener("change", () => {
      if (!current()) return;
      retireLibraryComicRead();
      state.manga.sort = sort.value;
      renderView();
      pushRoute({ mangaSort: state.manga.sort });
    });
    const favorites = controls.querySelector('[data-action="filter-favorites"]');
    const applyFilters = (favoritesOnly, readingFilter) => {
      if (!current() || (state.manga.favoritesOnly === favoritesOnly && state.manga.readingFilter === readingFilter)) return;
      retireLibraryComicRead();
      state.manga.favoritesOnly = favoritesOnly;
      state.manga.readingFilter = readingFilter;
      renderView();
      pushRoute({ mangaFavorites: favoritesOnly, mangaReading: readingFilter });
    };
    favorites.addEventListener("click", () => applyFilters(!state.manga.favoritesOnly, state.manga.readingFilter));
    for (const button of controls.querySelectorAll("[data-reading-filter]")) {
      button.addEventListener("click", () => applyFilters(state.manga.favoritesOnly, button.dataset.readingFilter));
    }
    controls.querySelector('[data-action="clear-filters"]').addEventListener("click", () => {
      if (!current()) return;
      applyFilters(false, "all");
      favorites.focus({ preventScroll: true });
    });
    controls.querySelector('[data-action="add"]').addEventListener("click", () => {
      if (!current() || state.manga.query) return;
      state.manga.addOpen = true;
      renderView();
      document.querySelector(".manga-add-panel input")?.focus();
    });
    page.append(controls);

    if (searching) {
      const heading = document.createElement("section");
      heading.className = "manga-search-results";
      heading.innerHTML = `<h1>搜索结果</h1><p>“${escapeHtml(state.manga.query)}”${state.manga.data ? ` · ${formatNumber(comics.length)} 部漫画` : ""}</p>`;
      page.append(heading);
    }

    if (canManageWebLibrary() && (state.manga.addOpen || state.manga.addJob)) {
      const addPanel = document.createElement("form");
      addPanel.className = "manga-add-panel";
      const addRunning = isUpdateRunning(state.manga.addJob);
      const addedComic = state.manga.data?.comics?.find((comic) => comic.id === state.manga.addJob?.comicId);
      const canRetryCatalog = state.manga.addError && mangaJobNeedsLibraryRefresh(state.manga.addJob);
      const progress = jobProgressMarkup(state.manga.addJob);
      if (!addRunning) addPanel.dataset.addViewKey = JSON.stringify([state.manga.addUrl, state.manga.addJob?.id || "", progress, state.manga.addError, addedComic?.id || ""]);
      const currentAdd = () => !state.manga.query && addPanel.isConnected && currentLibraryView(libraryView)
        && addPanel.closest(".manga-library") === libraryView.page && libraryView.page.querySelector(".manga-add-panel") === addPanel;
      addPanel.innerHTML = `
        <div class="manga-add-panel-head"><div><p class="manga-kicker">ADD TO LIBRARY</p><h2>添加新的漫画</h2></div><button type="button" data-action="close" ${addRunning ? "disabled" : ""}>关闭</button></div>
        <label><span>作品链接</span><input type="url" value="${escapeAttr(state.manga.addUrl)}" placeholder="粘贴 smtt6、jmd9/91jmd 或 55comic 作品链接" required ${addRunning ? "disabled" : ""}></label>
        <div class="manga-add-actions">
          <button class="manga-primary" type="submit" ${addRunning ? "disabled" : ""}>${state.manga.addJob?.status === "failed" ? "重新添加" : "开始采集"}</button>
          ${addedComic ? '<button class="manga-catalog-button" type="button" data-action="catalog">查看目录</button>' : ""}
          ${canRetryCatalog ? '<button class="manga-catalog-button" type="button" data-action="reload-catalog">重读书库</button>' : ""}
          <small>重复链接会转为增量更新，不会建立重复作品。</small>
        </div>
        ${progress}
        ${state.manga.addError ? `<p class="manga-delete-error" role="alert">${escapeHtml(state.manga.addError)}</p>` : ""}
      `;
      addPanel.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!currentAdd()) return;
        void startAddComic(addPanel.querySelector("input").value);
      });
      addPanel.querySelector('[data-action="close"]').addEventListener("click", () => {
        if (!currentAdd()) return;
        state.manga.addOpen = false;
        state.manga.addJob = null;
        state.manga.addError = "";
        addCatalogRefresh = null;
        renderView();
      });
      addPanel.querySelector('[data-action="catalog"]')?.addEventListener("click", () => { if (currentAdd()) void openComic(addedComic.id); });
      const catalogRetry = addPanel.querySelector('[data-action="reload-catalog"]');
      catalogRetry?.addEventListener("click", async () => {
        if (!currentAdd()) return;
        catalogRetry.disabled = true;
        try {
          await refreshLibraryAfterAdd(state.manga.addJob);
        } finally {
          catalogRetry.disabled = false;
        }
      });
      page.append(addPanel);
    }

    const failedRead = readerOwner?.libraryReadFailed || readerOwner?.retryComic ? readerOwner : null;
    const status = currentLibraryComicRead() ? null : renderStatus(failedRead);
    if (status) page.append(status);
    if (comics.length) {
      const grid = document.createElement("div");
      grid.className = "manga-card-grid";
      if (view) {
        view.grid = grid;
        updateLibraryCards(view, comics);
      }
      page.append(grid);
    } else if (state.manga.data && !state.manga.loading) {
      const empty = document.createElement("div");
      empty.className = "manga-empty";
      empty.innerHTML = hasLibraryFilters() ? `<strong>没有符合当前筛选的漫画</strong><span>可调整筛选后再试。</span>`
        : searching ? `<strong>没有匹配的漫画</strong><span>试试其他书名、作者或标签。</span>`
        : `<strong>书库暂时为空</strong><span>检查采集器是否已生成 manifest.json 与 manga.sqlite。</span>`;
      page.append(empty);
    }
    return page;
  }

  function currentLibraryView(view) {
    return Boolean(view && libraryView === view && view.page.isConnected && view.page.parentElement === els.workGrid
      && state.activeView === "manga" && !state.manga.comic && !state.manga.chapter
      && view.generation === readerGeneration);
  }

  function updateLibraryCards(view, comics) {
    const ids = new Set(comics.map(comic => String(comic.id)));
    for (const [id, record] of view.cards) if (!ids.has(id)) {
      record.card.remove();
      view.cards.delete(id);
    }
    const wanted = comics.map(comic => {
      const id = String(comic.id);
      let record = view.cards.get(id);
      if (!record) {
        record = renderComicCard(comic, view);
        view.cards.set(id, record);
      } else if (record.comic !== comic) updateComicCard(record, comic);
      return record.card;
    });
    const anchor = document.activeElement?.closest?.(".manga-card");
    const anchorIndex = wanted.indexOf(anchor);
    // Leave the focused card connected even when new metadata changes its sort
    // position. Moving its siblings around it preserves native keyboard focus.
    let cursor = view.grid.firstChild;
    for (const card of anchorIndex < 0 ? wanted : wanted.slice(0, anchorIndex)) {
      if (card !== cursor) view.grid.insertBefore(card, cursor);
      cursor = card.nextSibling;
    }
    if (anchorIndex >= 0) {
      cursor = anchor.nextSibling;
      for (const card of wanted.slice(anchorIndex + 1)) {
        if (card !== cursor) view.grid.insertBefore(card, cursor);
        cursor = card.nextSibling;
      }
    }
  }

  function renderComicCard(comic, view) {
    const card = document.createElement("article");
    card.className = "manga-card";
    card.dataset.comicId = String(comic.id);
    const cover = coverMarkup(comic, comic.title, { lazy: true });
    const chapterCount = `${formatNumber(comic.chapterCount)} 话`;
    card.innerHTML = `
      <button class="manga-card-open" type="button" aria-label="查看《${escapeAttr(comic.title)}》详情" aria-description="${chapterCount}">
        <span class="manga-card-cover">
          ${cover}<span class="manga-card-site">${escapeHtml(siteLabel(comic.site))}</span><span class="manga-card-chapters">${chapterCount}</span>
        </span>
        <span class="manga-card-body">
          <strong>${escapeHtml(comic.title)}</strong>
          <span>${escapeHtml(comic.author || "作者待补充")}</span>
        </span>
      </button>
    `;
    const button = card.querySelector("button"), body = card.querySelector(".manga-card-body");
    const record = { comic, card, button, cover: card.querySelector(".manga-card-cover"), site: card.querySelector(".manga-card-site"),
      title: body.querySelector("strong"), author: body.querySelector("span"), chapters: card.querySelector(".manga-card-chapters"), coverUrl: String(comic.coverUrl || "") };
    button.addEventListener("click", () => {
      const id = card.dataset.comicId;
      if (!currentLibraryView(view) || view.cards.get(id) !== record || card.parentElement !== view.grid
          || view.grid.parentElement !== view.page) return;
      const current = state.manga.data?.comics?.find(item => String(item.id) === id);
      if (currentLibraryComicRead()?.phase === "pending" && String(libraryComicRead.comicId) === id) return;
      if (current && matchesComicQuery(current, state.manga.query.trim().normalize("NFKC").toLowerCase())) void openComic(current.id, { libraryView: view });
    });
    installCoverFallback(card);
    return record;
  }

  function updateComicCard(record, comic) {
    const title = String(comic.title || ""), label = `查看《${title}》详情`;
    const chapterCount = `${formatNumber(comic.chapterCount)} 话`;
    if (record.button.getAttribute("aria-label") !== label) record.button.setAttribute("aria-label", label);
    if (record.button.getAttribute("aria-description") !== chapterCount) record.button.setAttribute("aria-description", chapterCount);
    for (const [node, value] of [[record.title, title], [record.author, String(comic.author || "作者待补充")],
      [record.site, siteLabel(comic.site)], [record.chapters, chapterCount]]) {
      if (node.textContent !== value) node.textContent = value;
    }
    const coverUrl = String(comic.coverUrl || "");
    let image = record.cover.querySelector("img"), placeholder = record.cover.querySelector(".manga-cover-placeholder");
    if (record.coverUrl !== coverUrl) {
      const holder = document.createElement("span");
      holder.innerHTML = coverMarkup(comic, title, { lazy: true });
      const next = holder.firstElementChild;
      (image || placeholder).replaceWith(next);
      record.coverUrl = coverUrl;
      installCoverFallback(record.cover);
      image = record.cover.querySelector("img");
      placeholder = record.cover.querySelector(".manga-cover-placeholder");
    }
    if (image && image.alt !== `《${title}》封面`) image.alt = `《${title}》封面`;
    const caption = placeholder?.querySelector("small");
    if (caption && caption.textContent !== title) caption.textContent = title;
    record.comic = comic;
  }

  function renderDetailHero(comic) {
    const canManage = canManageWebLibrary();
    const update = comicUpdate(comic.id);
    const updateRunning = isUpdateRunning(update);
    const refresh = comicRefreshes.get(comic.id);
    const updateLabel = refresh?.pending ? "正在刷新目录" : refresh ? "重试刷新目录" : updateButtonLabel(update);
    const updateDisabled = updateRunning || (!comic.sourceUrl && !refresh);
    const deleting = state.manga.deletingComicId === comic.id;
    const availableChapters = comic.chapters?.filter(chapterAvailable) || [];
    const wholeDownloadReady = mangaWholeDownloadReady(comic);
    const wholeDownloadTitle = Number(comic.failedCount || 0) > 0
      ? `还有 ${formatNumber(comic.failedCount)} 个文件失败，请先更新重试`
      : `已完成 ${formatNumber(comic.doneChapterCount || 0)}/${formatNumber(comic.chapterCount || 0)} 话，完成后可下载整本`;
    const hero = document.createElement("section");
    hero.className = "manga-detail-hero";
    hero.innerHTML = `
      <div class="manga-detail-cover">${coverMarkup(comic, comic.title)}</div>
      <div class="manga-detail-copy">
        <p class="manga-kicker">${escapeHtml(siteLabel(comic.site))} · 本地收藏</p>
        <h1>${escapeHtml(comic.title)}</h1>
        <dl class="manga-meta-list">
          <div><dt>作者</dt><dd>${escapeHtml(comic.author || "未知")}</dd></div>
          <div><dt>分类</dt><dd>${escapeHtml((comic.tags || []).join(" · ") || comic.category || "韩漫")}</dd></div>
          <div><dt>状态</dt><dd>${escapeHtml(comic.status || "本地已收录")}</dd></div>
          <div><dt>地区</dt><dd>${escapeHtml(comic.region || "韩国")}</dd></div>
          <div><dt>更新</dt><dd>${escapeHtml(formatDateTime(comic.updatedAt) || "未知")}</dd></div>
          <div><dt>存储</dt><dd>${formatNumber(availableChapters.length)} / ${formatNumber(comic.chapters?.length || 0)} 章 · ${formatNumber(comic.downloadedCount)} 张</dd></div>
        </dl>
        <p class="manga-synopsis">${escapeHtml(comic.description || "采集器尚未补齐简介。重新采集元数据后，这里会显示作品剧情简介。")}</p>
        <div class="manga-detail-actions">
          <button class="manga-primary" type="button" data-action="read" ${availableChapters.length ? "" : "disabled"}>${availableChapters.length ? (progressFor(comic.id) ? "继续阅读" : "开始阅读") : "等待首章下载"}</button>
          ${canManage ? `<button class="manga-update-button" type="button" data-action="update" ${updateDisabled ? "disabled" : ""} ${refresh?.pending ? 'aria-disabled="true" aria-busy="true"' : ""}>${escapeHtml(updateLabel)}</button>` : ""}
          <button type="button" data-action="favorite">${isFavorite(comic.id) ? "已收藏" : "加入收藏"}</button>
          ${wholeDownloadReady
            ? `<a href="/api/manga/${encodeURIComponent(comic.id)}/download">下载整本</a>`
            : `<button type="button" disabled title="${escapeAttr(wholeDownloadTitle)}" aria-label="${escapeAttr(wholeDownloadTitle)}">整本待完成</button>`}
          ${comic.sourceUrl ? `<a href="${escapeAttr(comic.sourceUrl)}" target="_blank" rel="noreferrer">查看来源</a>` : ""}
          ${canManage ? `<button class="manga-delete-button" type="button" data-action="delete" ${updateRunning || deleting ? "disabled" : ""}>${deleting ? "正在删除" : "删除漫画"}</button>` : ""}
        </div>
        ${jobProgressMarkup(update, Boolean(refresh && !refresh.pending))}
        ${state.manga.deleteError ? `<p class="manga-delete-error" role="alert">${escapeHtml(state.manga.deleteError)}</p>` : ""}
      </div>
    `;
    installCoverFallback(hero);
    const current = () => currentDetailView(detailView) && detailView.page.contains(hero);
    hero.querySelector('[data-action="read"]').addEventListener("click", () => {
      if (!current()) return;
      const chapter = detailReadIndex(state.manga.comic);
      if (chapter) void openChapter(chapter, { restorePosition: true });
    });
    hero.querySelector('[data-action="favorite"]').addEventListener("click", (event) => {
      if (!current()) return;
      toggleFavorite(comic.id);
      event.currentTarget.textContent = isFavorite(comic.id) ? "已收藏" : "加入收藏";
    });
    hero.querySelector('[data-action="update"]')?.addEventListener("click", () => { if (current()) void startComicUpdate(comic.id); });
    hero.querySelector('[data-action="delete"]')?.addEventListener("click", () => { if (current()) void deleteComicFromLibrary(state.manga.comic); });
    return hero;
  }

  function renderDetail() {
    const comic = state.manga.comic;
    const page = document.createElement("div");
    page.className = "manga-detail";
    const header = renderMangaHeader("detail");
    const catalog = document.createElement("section");
    catalog.className = "manga-catalog";
    catalog.innerHTML = `
      <div class="manga-section-head"><div><p class="manga-kicker">CHAPTER DIRECTORY</p><h2>章节目录</h2></div><span>${formatNumber(comic.chapters?.length || 0)} 话</span></div>
    `;
    const form = document.createElement("form");
    form.className = "manga-directory-search";
    form.setAttribute("role", "search");
    form.innerHTML = `
      <input type="search" class="manga-directory-search-input" placeholder="查找章节" aria-label="查找漫画章节" autocomplete="off">
      <span class="manga-directory-search-count" role="status"></span>
      <button type="button" data-action="previous-match" aria-label="上一条匹配" title="上一条匹配"></button>
      <button type="button" data-action="next-match" aria-label="下一条匹配" title="下一条匹配"></button>
      <button type="button" class="manga-directory-search-clear" aria-label="清除章节搜索" title="清除章节搜索">×</button>
    `;
    const input = form.querySelector("input"), count = form.querySelector("[role=status]");
    input.value = directoryReturn?.comicId === comic.id && directoryReturn.generation === readerGeneration
      ? directoryReturn.query || "" : "";
    const [previous, next, clear] = form.querySelectorAll("button");
    const empty = document.createElement("p");
    empty.className = "manga-directory-search-empty";
    empty.setAttribute("role", "status");
    empty.textContent = "没有匹配的章节，试试其他标题或话数。";
    empty.hidden = true;
    const list = document.createElement("div");
    list.className = "manga-chapter-list";
    catalog.append(empty, list);
    page.append(header, form, renderDetailHero(comic), catalog);
    const view = { page, catalog, input, count, previous, next, empty, list, catalogRows: [], matches: [], matchIndex: -1, rows: new Map(), comicId: comic.id,
      generation: readerGeneration, query: normalizeChapterQuery(input.value), composing: false, candidateSubmit: false, observer: null };
    detailView = view;
    const commit = () => {
      if (!currentDetailView(view) || view.composing) return;
      const query = normalizeChapterQuery(input.value);
      if (query === view.query) return;
      // A longer substring containing the old query can only match its rows.
      const candidates = query.includes(view.query) ? view.matches : view.catalogRows;
      view.matches[view.matchIndex]?.row.classList.remove("is-search-match");
      view.matchIndex = -1;
      view.query = query;
      filterChapterCatalog(view, candidates);
    };
    const focusFirst = () => {
      if (!currentDetailView(view) || view.composing) return;
      const first = view.matches.find(({ button }) => !button.disabled)?.button;
      if (!first) return;
      first.focus({ preventScroll: true });
      first.scrollIntoView({ block: "center", behavior: "instant" });
    };
    const moveMatch = (direction) => {
      if (!currentDetailView(view) || !view.query || view.composing) return;
      const { matches } = view;
      if (!matches.length) return;
      const index = view.matchIndex < 0 && direction < 0 ? 0 : view.matchIndex;
      matches[view.matchIndex]?.row.classList.remove("is-search-match");
      view.matchIndex = (index + direction + matches.length) % matches.length;
      const { row } = matches[view.matchIndex];
      row.classList.add("is-search-match");
      row.scrollIntoView({ block: "center", behavior: "instant" });
    };
    previous.addEventListener("click", () => moveMatch(-1));
    next.addEventListener("click", () => moveMatch(1));
    input.addEventListener("compositionstart", () => { if (currentDetailView(view)) { view.composing = true; view.candidateSubmit = false; } });
    input.addEventListener("compositionend", () => { view.composing = false; commit(); });
    input.addEventListener("input", commit);
    input.addEventListener("search", commit);
    input.addEventListener("keydown", event => {
      if (!currentDetailView(view) || event.defaultPrevented) return;
      if (view.composing || event.isComposing || event.keyCode === 229) {
        if (event.key === "Enter" || event.keyCode === 229) view.candidateSubmit = true;
        event.stopPropagation();
        return;
      }
      view.candidateSubmit = false;
      if (event.key === "Enter" || event.key === "ArrowDown") { event.preventDefault(); commit(); focusFirst(); }
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (!currentDetailView(view) || view.composing) return;
      if (view.candidateSubmit) { view.candidateSubmit = false; return; }
      commit(); focusFirst();
    });
    clear.addEventListener("click", () => {
      if (!currentDetailView(view)) return;
      view.composing = false; view.candidateSubmit = false; input.value = ""; commit();
      input.focus({ preventScroll: true });
    });
    updateChapterCatalog(view);
    if (typeof ResizeObserver === "function") {
      view.observer = new ResizeObserver(() => {
        if (currentDetailView(view)) form.style.top = `${header.getBoundingClientRect().height + 6}px`;
      });
      view.observer.observe(header);
    }
    return page;
  }

  function currentDetailView(view) {
    return Boolean(view && detailView === view && view.page.isConnected && els.workGrid.contains(view.page)
      && state.activeView === "manga" && !state.manga.chapter && state.manga.comic?.id === view.comicId && readerGeneration === view.generation);
  }

  function refreshDetailKeepingCatalog() {
    const view = detailView;
    if (!currentDetailView(view)) return false;
    const hero = view.page.querySelector(".manga-detail-hero"), next = renderDetailHero(state.manga.comic);
    const actions = hero.querySelector(".manga-detail-actions"), nextActions = next.querySelector(".manga-detail-actions");
    const key = node => node.dataset.action || node.getAttribute("href");
    const old = new Map([...actions.children].map(node => [key(node), node]));
    const wanted = [...nextActions.children].map(node => {
      const retained = old.get(key(node));
      if (!retained || retained.tagName !== node.tagName) return node;
      retained.textContent = node.textContent;
      retained.className = node.className;
      for (const attribute of ["disabled", "title", "aria-label", "aria-disabled", "aria-busy"]) {
        if (node.hasAttribute(attribute)) retained.setAttribute(attribute, node.getAttribute(attribute));
        else retained.removeAttribute(attribute);
      }
      return retained;
    });
    reconcileChapterNodes(actions, wanted);
    const copy = hero.querySelector(".manga-detail-copy");
    for (const child of [...copy.children]) if (child !== actions) child.remove();
    let cursor = actions;
    for (const child of [...next.querySelector(".manga-detail-copy").children]) {
      if (child === nextActions) cursor = actions.nextSibling;
      else copy.insertBefore(child, cursor);
    }
    const cover = hero.querySelector(".manga-detail-cover"), nextCover = next.querySelector(".manga-detail-cover");
    if (cover.innerHTML !== nextCover.innerHTML) cover.replaceWith(nextCover);
    updateChapterCatalog(view);
    return true;
  }

  function updateChapterCatalog(view) {
    const comic = state.manga.comic;
    const chapters = comic.chapters;
    const currentChapter = directoryReturn?.comicId === comic.id && directoryReturn.generation === readerGeneration
      ? Number(directoryReturn.chapterIndex) : null;
    // Update polling changes the job status while the chapter array remains authoritative.
    if (view.catalogChapters === chapters && view.catalogCurrentChapter === currentChapter) return;
    const catalogRows = [];
    for (const chapter of chapters || []) {
      const key = String(Number(chapter.index));
      let record = view.rows.get(key);
      if (!record) {
        const row = document.createElement("article"), button = document.createElement("button");
        row.className = "manga-chapter-row";
        row.dataset.chapterIndex = String(chapter.index);
        button.type = "button";
        button.append(document.createElement("span"), document.createElement("strong"), document.createElement("small"));
        row.append(button);
        record = { row, button };
        view.rows.set(key, record);
        button.addEventListener("click", () => {
          if (!currentDetailView(view) || view.rows.get(key) !== record || row.hidden) return;
          const current = state.manga.comic.chapters?.find(item => Number(item.index) === Number(key));
          if (chapterAvailable(current)) void openChapter(current.index);
        });
      }
      const { row, button } = record;
      catalogRows.push(record);
      const index = String(chapter.index), chapterTitle = chapter.title || "";
      const available = chapterAvailable(chapter), active = Number(chapter.index) === currentChapter;
      const imageCount = available ? chapter.imageCount : null;
      const failed = !available && chapter.status === "failed";
      const previous = record.display;
      const sameLabel = previous?.index === index && previous.title === chapterTitle;
      if (sameLabel && previous.available === available && previous.active === active && previous.failed === failed
        && previous.imageCount === imageCount) continue;
      record.display = { index, title: chapterTitle, available, active, failed, imageCount };
      if (!sameLabel) record.searchText = normalizeChapterQuery(`${index} ${chapterTitle}`);

      const title = chapterTitle || `第 ${index} 话`;
      row.classList.toggle("is-pending", !available);
      row.classList.toggle("is-current", active);
      button.disabled = !available;
      if (active) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current");
      const texts = [`第 ${index.padStart(3, "0")} 话`, title, available ? `${formatNumber(imageCount)} 张` : failed ? "下载失败" : "待下载"];
      texts.forEach((text, index) => { if (button.children[index].textContent !== text) button.children[index].textContent = text; });
      let download = row.lastElementChild;
      if (available) {
        if (download.tagName !== "A") { download = document.createElement("a"); row.lastElementChild !== button && row.lastElementChild.remove(); row.append(download); }
        download.href = `/api/manga/${encodeURIComponent(comic.id)}/chapters/${encodeURIComponent(index)}/download`;
        download.setAttribute("aria-label", `下载${title}`);
        download.textContent = "下载";
      } else if (download.tagName !== "SPAN") {
        if (download !== button) download.remove();
        const pending = document.createElement("span"); pending.className = "manga-chapter-pending"; pending.textContent = "等待"; row.append(pending);
      }
    }
    const wanted = catalogRows.map(({ row }) => row), keep = new Set(wanted);
    for (const [key, record] of view.rows) if (!keep.has(record.row)) view.rows.delete(key);
    reconcileChapterNodes(view.list, wanted);
    // Repeated chapter indices can collapse into a single mounted row.
    view.catalogRows = keep.size === wanted.length ? catalogRows
      : Array.from(view.list.children, row => view.rows.get(String(Number(row.dataset.chapterIndex))));
    view.catalog.querySelector(".manga-section-head > span").textContent = `${formatNumber(wanted.length)} 话`;
    view.catalogChapters = chapters;
    view.catalogCurrentChapter = currentChapter;
    filterChapterCatalog(view);
  }

  function filterChapterCatalog(view, candidates = view.catalogRows) {
    const { query } = view;
    const previousMatch = view.matches[view.matchIndex];
    const matches = query ? [] : view.catalogRows;
    for (const record of candidates) {
      const { row, searchText } = record;
      const visible = !query || searchText.includes(query);
      if (row.hidden !== !visible) row.hidden = !visible;
      if (query && visible) matches.push(record);
    }
    view.matches = matches;
    view.matchIndex = previousMatch ? matches.indexOf(previousMatch) : -1;
    if (view.matchIndex < 0) previousMatch?.row.classList.remove("is-search-match");
    const currentHidden = query && view.rows.get(String(view.catalogCurrentChapter))?.row.hidden;
    const matched = formatNumber(matches.length), total = formatNumber(view.rows.size);
    const text = `${matched} / ${total}`;
    if (view.count.textContent !== text) view.count.textContent = text;
    const description = `匹配 ${matched} / 共 ${total} 话${currentHidden ? " · 当前阅读章节不在匹配结果中" : ""}`;
    if (view.count.title !== description) {
      view.count.title = description;
      view.count.setAttribute("aria-label", description);
    }
    const disableNavigation = !query || matches.length === 0;
    view.previous.disabled = view.next.disabled = disableNavigation;
    if (view.empty.hidden !== (matches.length > 0)) view.empty.hidden = matches.length > 0;
  }

  function reconcileChapterNodes(parent, wanted) {
    wanted.forEach((node, index) => { if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null); });
    const keep = new Set(wanted);
    for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  }

  function renderReader() {
    const comic = state.manga.comic;
    const chapter = state.manga.chapter;
    const generation = readerGeneration;
    const { previous, next } = readerChapterNeighbors(comic, chapter);
    const page = document.createElement("div");
    const view = readerView = { page, comicId: comic.id, chapter, generation };
    page.className = `manga-reader${state.manga.fitWidth ? " fit-width" : " original-width"}`;
    page.dataset.comicId = String(comic.id);
    page.dataset.chapterIndex = String(chapter.index);
    page.innerHTML = `
      <header class="manga-reader-bar">
        <div class="manga-reader-identity"><button type="button" data-action="detail">返回目录</button><div><strong>${escapeHtml(comic.title)}</strong><span>${escapeHtml(chapter.title)}</span></div></div>
        <div class="manga-reader-actions">
          <button type="button" data-action="previous" ${chapterAvailable(previous) ? "" : "disabled"}>上一话</button>
          <button type="button" data-action="fit">${state.manga.fitWidth ? "原始宽度" : "适应宽度"}</button>
          <a href="/api/manga/${encodeURIComponent(comic.id)}/chapters/${encodeURIComponent(chapter.index)}/download">下载本话</a>
          <button type="button" data-action="next" ${chapterAvailable(next) ? "" : "disabled"}>下一话</button>
        </div>
      </header>
      <main class="manga-reader-pages"></main>
      <footer class="manga-reader-footer"><button type="button" data-action="previous" ${chapterAvailable(previous) ? "" : "disabled"}>上一话</button><button type="button" data-action="detail">查看目录</button><button type="button" data-action="next" ${chapterAvailable(next) ? "" : "disabled"}>下一话</button></footer>
    `;
    const pages = page.querySelector(".manga-reader-pages");
    pages.tabIndex = -1;
    pages.setAttribute("aria-label", `${comic.title} · ${chapter.title} · 章节图片`);
    const floating = document.createElement("div");
    floating.className = "manga-reader-floating";
    floating.append(readerPageNavigation(page, comic, chapter));
    page.append(floating);
    let compactRecovery;
    const compactRecoveryArea = () => {
      if (!compactRecovery) {
        compactRecovery = document.createElement("aside");
        compactRecovery.className = "manga-reader-recovery";
        compactRecovery.tabIndex = -1;
        compactRecovery.setAttribute("aria-label", "图片加载重试");
        floating.prepend(compactRecovery);
      }
      return compactRecovery;
    };
    for (const [index, image] of (chapter.images || []).entries()) {
      pages.append(createReaderImage(comic, chapter, image, index, compactRecoveryArea));
    }
    page.querySelectorAll('[data-action="detail"]').forEach((button) => button.addEventListener("click", (event) => {
      if (!currentReaderView(view)) return;
      const origin = mangaDirectoryHistory(comic.id);
      readerPosition?.retain();
      resetReader({ keepComic: true });
      directoryReturn = { comicId: comic.id, chapterIndex: chapter.index, query: origin?.query, generation: readerGeneration,
        fallbackIndex: origin?.fallbackIndex || origin?.chapterIndex, focus: event.detail === 0, accountOwner: captureWebAccount().owner };
      renderView();
      pushRoute({ mangaComicId: comic.id, mangaChapterIndex: "" });
      const { chapterIndex, fallbackIndex, focus, query, accountOwner } = directoryReturn;
      rememberMangaDirectory(comic.id, { chapterIndex, fallbackIndex, focus, query, accountOwner });
      revealDirectoryChapter(chapterIndex, focus, fallbackIndex);
    }));
    for (const action of ["previous", "next"]) page.querySelectorAll(`[data-action="${action}"]`).forEach(button => button.addEventListener("click", () => {
      if (!page.isConnected || state.activeView !== "manga" || state.manga.chapter !== chapter
        || state.manga.comic?.id !== comic.id || state.manga.loading) return;
      const adjacent = readerChapterNeighbors(state.manga.comic, chapter)[action];
      if (chapterAvailable(adjacent)) void openChapter(adjacent.index);
    }));
    const toggleFit = () => {
      if (!page.isConnected || els.workGrid.querySelector(".manga-reader") !== page || state.activeView !== "manga"
          || state.manga.chapter !== chapter || state.manga.comic?.id !== comic.id) return;
      const anchor = readerPosition?.capture(readerTopInset(page));
      if (anchor) stopReaderPosition();
      state.manga.fitWidth = !state.manga.fitWidth;
      writeStoredFlag("fanhao.manga.fitWidth", state.manga.fitWidth);
      page.classList.toggle("fit-width", state.manga.fitWidth);
      page.classList.toggle("original-width", !state.manga.fitWidth);
      page.querySelector('[data-action="fit"]').textContent = state.manga.fitWidth ? "原始宽度" : "适应宽度";
      page.querySelector('[data-action="fit-floating"]').textContent = state.manga.fitWidth ? "原始宽度" : "适应宽度";
      if (anchor) readerPosition = trackReaderPosition(page, { ...anchor, fitChange: true });
    };
    page.querySelectorAll('[data-action="fit"], [data-action="fit-floating"]').forEach(button => button.addEventListener("click", toggleFit));
    return page;
  }

  function readerPageNavigation(page, comic, chapter) {
    const total = chapter.images?.length || 0, generation = readerGeneration;
    const view = readerView;
    const nav = document.createElement("nav");
    nav.className = "manga-page-navigation";
    nav.setAttribute("aria-label", "阅读导航");
    const current = () => currentReaderView(view);
    const form = document.createElement("form");
    form.className = "manga-page-jump";
    form.id = `manga-page-jump-${generation}`;
    form.hidden = true;
    form.noValidate = true;
    const label = document.createElement("label");
    label.textContent = `跳到第几页（1–${total}）`;
    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "numeric";
    input.autocomplete = "off";
    input.setAttribute("enterkeyhint", "go");
    label.append(input);
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = "前往";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消";
    const message = document.createElement("span");
    message.setAttribute("role", "status");
    const indicator = document.createElement("button");
    indicator.type = "button";
    indicator.className = "manga-page-indicator";
    indicator.hidden = !total;
    indicator.dataset.page = "1";
    indicator.textContent = `第 1 / ${total} 页`;
    indicator.setAttribute("aria-label", `当前第 1 页，共 ${total} 页，跳转页码`);
    indicator.setAttribute("aria-expanded", "false");
    indicator.setAttribute("aria-controls", form.id);
    const fit = document.createElement("button");
    fit.type = "button";
    fit.className = "manga-page-fit";
    fit.dataset.action = "fit-floating";
    fit.hidden = !total;
    fit.textContent = state.manga.fitWidth ? "原始宽度" : "适应宽度";
    const chooseChapter = document.createElement("button");
    chooseChapter.type = "button";
    chooseChapter.dataset.action = "choose-chapter";
    chooseChapter.textContent = "选章节";
    chooseChapter.setAttribute("aria-haspopup", "dialog");
    chooseChapter.addEventListener("click", event => {
      if (!current()) return;
      view.chapterPicker ||= createMangaChapterPicker({
        container: page, trigger: chooseChapter, currentChapter: chapter.index, current,
        chapters: () => state.manga.comic.chapters || [], available: chapterAvailable, formatNumber,
        select: async (target, keyboard) => {
          const opened = await openChapter(target.index);
          if (keyboard && opened && currentReaderView(readerView) && readerView.chapter === opened) {
            readerView.page.querySelector('[data-action="choose-chapter"]').focus({ preventScroll: true });
          }
        }
      });
      view.chapterPicker.open({ focusSearch: event.detail === 0 });
    });
    const close = () => {
      if (!current()) return;
      const restoreFocus = form.contains(document.activeElement);
      form.hidden = true;
      indicator.setAttribute("aria-expanded", "false");
      if (restoreFocus) indicator.focus({ preventScroll: true });
    };
    indicator.addEventListener("click", () => {
      if (!current()) return;
      if (!form.hidden) { close(); return; }
      input.value = indicator.dataset.page;
      input.removeAttribute("aria-invalid");
      message.textContent = "";
      form.hidden = false;
      indicator.setAttribute("aria-expanded", "true");
      input.focus({ preventScroll: true });
      input.select();
    });
    let composing = false;
    input.addEventListener("compositionstart", () => { if (current()) composing = true; });
    input.addEventListener("compositionend", () => { composing = false; });
    form.addEventListener("keydown", event => {
      if (!current()) return;
      if (composing || event.isComposing || event.keyCode === 229) { event.stopPropagation(); return; }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (!current() || composing) return;
      const value = input.value.trim(), number = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > total) {
        input.setAttribute("aria-invalid", "true");
        message.textContent = `请输入 1–${total} 之间的整数页码。`;
        input.focus({ preventScroll: true });
        return;
      }
      close();
      stopReaderPosition();
      readerPosition = trackReaderPosition(page, { page: number - 1, ratio: 0, atStart: number === 1, pageJump: true });
    });
    cancel.addEventListener("click", close);
    form.append(label, submit, cancel, message);
    const shortcuts = document.createElement("div");
    shortcuts.className = "manga-reader-shortcuts";
    shortcuts.append(indicator, chooseChapter, fit);
    nav.append(form, shortcuts);
    return nav;
  }

  function readerTopInset(page) {
    const bar = page.querySelector(".manga-reader-bar");
    return getComputedStyle(bar).position === "sticky" ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
  }

  function readerPageAt(figures, top, hint) {
    let start = 0, end = figures.length - 1, rect;
    // A page number is only a hint. Image loads and viewport changes can move its edges.
    const hinted = figures[hint].getBoundingClientRect();
    if (hinted.bottom <= top) {
      if (hint === end) return { index: hint, rect: hinted };
      start = hint + 1;
      const next = figures[start].getBoundingClientRect();
      if (next.bottom > top || start === end) return { index: start, rect: next };
      start++;
    } else {
      if (hint === 0) return { index: hint, rect: hinted };
      const previous = figures[hint - 1].getBoundingClientRect();
      if (previous.bottom <= top) return { index: hint, rect: hinted };
      end = hint - 1;
      rect = previous;
    }
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      const candidate = figures[middle].getBoundingClientRect();
      if (candidate.bottom <= top) start = middle + 1;
      else { end = middle; rect = candidate; }
    }
    return { index: start, rect: rect ?? figures[start].getBoundingClientRect() };
  }

  function trackReaderPosition(page, position, { keepScroll = false } = {}) {
    const comicId = state.manga.comic.id, chapter = state.manga.chapter, view = readerView;
    const positionKey = mangaHistoryKey(POSITION_KEY);
    const figures = [...page.querySelectorAll(".manga-reader-image")];
    if (!figures.length || position?.atStart) position = null;
    const events = new AbortController();
    let restoreEvents, target, viewportAnchor;
    let restoring = Boolean(position), canSave = !position, stopped = false, timer = null, frame = null, settleFrame = null, indicatorFrame = null, observer = null;
    let indicatorIndex = 0, savedIndex = 0;
    const current = () => !stopped && view?.page === page && currentReaderView(view);
    const indicator = page.querySelector(".manga-page-indicator");
    const anchorFor = ({ index, rect }, inset) => rect.height ? {
      page: index, ratio: Math.max(0, Math.min(1, (inset - rect.top) / rect.height)),
      atStart: window.scrollY < 1 || index === 0 && rect.top > inset
    } : null;
    const updateIndicator = () => {
      if (!current() || !indicator || !figures.length) return;
      const { scrollHeight, clientHeight, scrollTop } = document.scrollingElement;
      const extent = scrollHeight - clientHeight;
      // The final page can be fully visible before its top reaches the reading line.
      const atEnd = Number.isFinite(extent) && extent > 0 && scrollTop > 0 && extent - scrollTop <= 1;
      const readingLine = readerTopInset(page) + 1;
      const lastPage = atEnd && figures.at(-1).getBoundingClientRect();
      const lastVisible = lastPage && lastPage.top < clientHeight && lastPage.bottom > readingLine;
      const visible = lastVisible ? { index: figures.length - 1, rect: lastPage } : readerPageAt(figures, readingLine, indicatorIndex);
      // resize fires after layout. Keep the last visible page and ratio using
      // the indicator's existing geometry, even when its number hasn't changed.
      viewportAnchor = anchorFor(visible, readingLine - 1);
      indicatorIndex = visible.index;
      const number = indicatorIndex + 1;
      if (indicator.dataset.page === String(number)) return;
      indicator.dataset.page = String(number);
      indicator.textContent = `第 ${number} / ${figures.length} 页`;
      indicator.setAttribute("aria-label", `当前第 ${number} 页，共 ${figures.length} 页，跳转页码`);
    };
    const queueIndicator = () => {
      if (indicatorFrame != null) return;
      indicatorFrame = window.requestAnimationFrame(() => { indicatorFrame = null; updateIndicator(); });
    };
    const capture = (inset = 0) => {
      if (!current() || !figures.length) return null;
      return anchorFor(readerPageAt(figures, inset + 1, indicatorIndex), inset);
    };
    const save = () => {
      if (position?.fitChange && restoring) finishRestore(true);
      if (!current() || restoring || !canSave || !figures.length) return;
      // Manga pages scroll with the document; the inner pages container only pans horizontally.
      const { index, rect } = readerPageAt(figures, 0, savedIndex);
      savedIndex = index;
      if (!rect.height) return;
      const saved = { chapter: Number(chapter.index), page: index,
        ratio: Math.round(Math.max(0, Math.min(1, -rect.top / rect.height)) * 1e6) / 1e6,
        atStart: window.scrollY < 1 || index === 0 && rect.top > 0 };
      writeReadingPosition(positionKey, comicId, saved);
      if (view.visit) {
        view.visit.position = saved;
        view.visit.image = chapter.images[index].url;
      }
    };
    const finishRestore = (completed = false) => {
      restoring = false;
      if (completed || position?.fitChange) canSave = true;
      restoreEvents?.abort(); observer?.disconnect();
      if (frame != null) window.cancelAnimationFrame(frame);
      if (settleFrame != null) window.cancelAnimationFrame(settleFrame);
      frame = settleFrame = null;
    };
    const stop = () => { finishRestore(); stopped = true; events.abort(); window.clearTimeout(timer); if (indicatorFrame != null) window.cancelAnimationFrame(indicatorFrame); };
    const retain = () => { finishRestore(true); save(); };
    window.addEventListener("scroll", () => {
      queueIndicator();
      if (restoring || state.activeView !== "manga" || !current()) return;
      canSave = true;
      if (timer == null) timer = window.setTimeout(() => { timer = null; save(); }, 250);
    }, { passive: true, signal: events.signal });
    window.addEventListener("pagehide", () => { save(); finishRestore(); }, { signal: events.signal });
    document.addEventListener("visibilitychange", () => { if (document.hidden) save(); }, { signal: events.signal });
    page.addEventListener("load", queueIndicator, { capture: true, signal: events.signal });
    page.addEventListener("error", queueIndicator, { capture: true, signal: events.signal });
    const apply = () => {
      if (!current() || !restoring || state.activeView !== "manga") return false;
      const rect = target?.getBoundingClientRect();
      window.scrollTo({ top: window.scrollY + rect.top + rect.height * position.ratio - (position.pageJump || position.fitChange ? readerTopInset(page) : 0), left: 0, behavior: "auto" });
      return true;
    };
    // A distant earlier page may still be lazy. Its reserved space gives the
    // browser a scroll anchor while the target resolves its own final ratio.
    const geometryReady = () => !target.classList.contains("awaiting-size") || target.classList.contains("load-failed");
    const queueRestore = () => {
      if (!restoring || frame != null) return;
      if (settleFrame != null) window.cancelAnimationFrame(settleFrame);
      settleFrame = null;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        if (!current()) { finishRestore(); return; }
        if (apply() && geometryReady()) settleFrame = window.requestAnimationFrame(() => { if (!current() || !restoring) return; apply(); finishRestore(true); save(); });
      });
    };
    const cancelForIntent = event => {
      if (event.type === "focusin" && event.target === document.body) return;
      finishRestore();
    };
    const startRestore = anchor => {
      // A save queued before the resize would settle an unmeasured page early.
      window.clearTimeout(timer);
      timer = null;
      position = anchor;
      target = figures[Math.min(position.page, figures.length - 1)];
      restoring = true;
      restoreEvents = new AbortController();
      for (const type of ["pointerdown", "keydown", "wheel", "touchstart", "focusin"]) {
        document.addEventListener(type, cancelForIntent, { capture: true, passive: true, signal: restoreEvents.signal });
      }
      page.addEventListener("load", queueRestore, { capture: true, signal: restoreEvents.signal });
      page.addEventListener("error", queueRestore, { capture: true, signal: restoreEvents.signal });
      if (typeof ResizeObserver === "function") {
        observer ||= new ResizeObserver(queueRestore);
        observer.observe(page.querySelector(".manga-reader-pages"));
      }
      if (position.fitChange) apply();
      queueRestore();
    };
    const resize = () => {
      if (!current()) return;
      // A sequence of width changes must use one anchor until the target
      // settles. Reuse the cancellable fit adjustment, including late decode.
      if (restoring) {
        if (position.fitChange) apply();
        queueRestore();
      } else if (viewportAnchor && !viewportAnchor.atStart) startRestore({ ...viewportAnchor, fitChange: true });
      queueIndicator();
    };
    window.addEventListener("resize", resize, { signal: events.signal });
    if (position) startRestore(position);
    else {
      if (!keepScroll) window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      save();
    }
    updateIndicator();
    return { save, stop, capture, retain };
  }

  function createReaderImage(comic, chapter, image, index, compactRecoveryArea) {
    const figure = document.createElement("figure");
    figure.className = "manga-reader-image";
    figure.tabIndex = -1;
    const img = document.createElement("img");
    const width = Number(image.width);
    const height = Number(image.height);
    const hasDimensions = Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0;
    let compactFailure = false;
    if (hasDimensions) {
      // Reserve the page before decoding so distant pages remain lazy.
      img.width = width;
      img.height = height;
      img.style.setProperty("--manga-original-width", `${width}px`);
      compactFailure = height < 60 || height / width < .25;
    } else figure.classList.add("awaiting-size");
    img.alt = `${comic.title} · ${chapter.title} · 第 ${index + 1} 页`;
    img.loading = index < 2 ? "eager" : "lazy";
    img.decoding = "async";
    figure.setAttribute("aria-label", img.alt);
    const retryLabel = `重试第 ${index + 1} 页`;
    let failure, message, retry;
    let retrying = false;
    const current = () => figure.isConnected && state.activeView === "manga" && state.manga.chapter === chapter;
    const ownsRecoveryFocus = () => compactFailure && failure
      && (failure.contains(document.activeElement) || document.activeElement === compactRecoveryArea());
    const focusRecoveryControl = control => {
      control.focus({ preventScroll: true });
      const area = compactRecoveryArea(), box = control.getBoundingClientRect(), bounds = area.getBoundingClientRect();
      if (box.top < bounds.top + 8) area.scrollTop += box.top - bounds.top - 8;
      else if (box.bottom > bounds.bottom - 8) area.scrollTop += box.bottom - bounds.bottom + 8;
    };
    const finishRecoveryFocus = () => {
      const area = compactRecoveryArea();
      const rows = [...area.children], position = rows.indexOf(failure);
      const candidates = [...rows.slice(position + 1), ...rows.slice(0, position).reverse()];
      const next = candidates.filter(row => !row.hidden).map(row => row.querySelector("button:not(:disabled)")).find(Boolean);
      if (next) focusRecoveryControl(next);
      else if (rows.some(row => !row.hidden)) area.focus({ preventScroll: true });
      else figure.closest(".manga-reader")?.querySelector(".manga-reader-pages")?.focus({ preventScroll: true });
    };
    img.addEventListener("error", () => {
      if (!current() || !img.complete || img.naturalWidth) return;
      const returnFocus = ownsRecoveryFocus();
      if (!failure) {
        // Most pages never fail; long chapters need no hidden retry controls.
        failure = document.createElement(compactFailure ? "div" : "figcaption");
        failure.className = "manga-reader-image-error";
        if (compactFailure) failure.tabIndex = -1;
        message = document.createElement("span");
        message.setAttribute("role", "status");
        retry = document.createElement("button");
        retry.type = "button";
        retry.addEventListener("click", () => {
          if (!current() || retrying) return;
          retrying = true;
          if (document.activeElement === retry) (compactFailure ? failure : figure).focus({ preventScroll: true });
          retry.disabled = true;
          retry.textContent = "正在重试…";
          message.textContent = `正在重新加载第 ${index + 1} 页`;
          figure.setAttribute("aria-busy", "true");
          // Retry this page only; decoded neighbours and the chapter stay mounted.
          img.removeAttribute("src");
          img.src = image.url;
        });
        failure.append(message, retry);
        // Tiny rows cannot hold separate 44px targets without overlapping.
        if (compactFailure) {
          const area = compactRecoveryArea();
          failure.dataset.pageIndex = String(index);
          // Image errors can arrive out of order. Keep retry actions in reading order.
          let previous = area.lastElementChild;
          while (previous && Number(previous.dataset.pageIndex) > index) previous = previous.previousElementSibling;
          area.insertBefore(failure, previous ? previous.nextElementSibling : area.firstElementChild);
        } else figure.append(failure);
      }
      retrying = false;
      figure.classList.add("load-failed");
      figure.removeAttribute("aria-busy");
      failure.hidden = false;
      message.textContent = `第 ${index + 1} 页加载失败`;
      retry.disabled = false;
      retry.textContent = retryLabel;
      if (returnFocus) focusRecoveryControl(retry);
    });
    img.addEventListener("load", () => {
      if (!current() || !img.complete || !img.naturalWidth) return;
      img.style.setProperty("--manga-original-width", `${img.naturalWidth}px`);
      if (!hasDimensions) figure.classList.remove("awaiting-size");
      if (!failure) return;
      const returnFocus = ownsRecoveryFocus();
      retrying = false;
      figure.classList.remove("load-failed");
      figure.removeAttribute("aria-busy");
      failure.hidden = true;
      retry.disabled = false;
      retry.textContent = retryLabel;
      if (returnFocus) finishRecoveryFocus();
    });
    figure.append(img);
    img.src = image.url;
    return figure;
  }

  function renderMangaHeader(active) {
    const header = document.createElement("header");
    header.className = "manga-header";
    header.innerHTML = `
      <a class="manga-brand" href="/manga"><span>FH</span><strong>漫画馆<small>MANGA LIBRARY</small></strong></a>
      <nav aria-label="漫画导航"><a class="manga-library-link${active === "library" ? " active" : ""}" href="${escapeAttr(routeUrl(libraryRoute({ mangaQuery: active === "search" ? "" : state.manga.query })))}">书库</a><a href="/photo/collections">套图</a><button class="manga-task-trigger" type="button" aria-haspopup="dialog" ${canManageWebLibrary() ? "" : "hidden"}>任务</button><a href="/manga/user"${active === "user" ? ' class="active" aria-current="page"' : ""}>用户</a></nav>
    `;
    header.querySelector(".manga-task-trigger").addEventListener("click", event => {
      if (canManageWebLibrary()) taskPanel.open(event.currentTarget);
    });
    return header;
  }

  function renderUserPage() {
    const page = document.createElement("div");
    page.className = "manga-user";
    const content = document.createElement("section");
    content.className = "manga-user-content";
    content.innerHTML = "<h1>用户</h1>";
    page.append(renderMangaHeader("user"), content);
    if (!userPage || userPage.error) {
      const status = document.createElement("p");
      status.setAttribute("role", "status");
      status.textContent = userPage?.error || "正在读取账号与阅读历史";
      content.append(status);
      if (userPage?.error) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "manga-user-action";
        retry.textContent = "重试";
        retry.addEventListener("click", () => void loadUserPage());
        content.append(retry);
      }
      return page;
    }
    if (captureWebAccount().owner !== userPage.owner) return page;

    const account = userPage.account;
    const profile = document.createElement("div");
    profile.className = "manga-user-profile";
    profile.innerHTML = `<div><strong>${escapeHtml(account?.displayName || "访客")}</strong>
      <p>${account ? `@${escapeHtml(account.username)}` : "当前使用此浏览器的访客阅读记录"}</p></div>
      <a class="manga-user-action" href="${account ? "/account" : "/account?next=%2Fmanga%2Fuser"}">${account ? "账号设置" : "登录或注册"}</a>`;
    const history = document.createElement("section");
    history.setAttribute("aria-labelledby", "manga-user-history-title");
    history.innerHTML = '<h2 id="manga-user-history-title">阅读历史</h2>';
    const progress = readJsonStorage(mangaHistoryKey(PROGRESS_KEY), {});
    const recent = recentComicIds(mangaHistoryKey(RECENT_KEY));
    const comics = new Map((state.manga.data?.comics || []).map(comic => [String(comic.id), comic]));
    const list = document.createElement("ul");
    list.className = "manga-user-history";
    for (const id of new Set([...recent, ...Object.keys(progress)])) {
      const comic = comics.get(id);
      const index = storedChapterIndex(progress[id]);
      if (!comic || !index) continue;
      const item = document.createElement("li");
      const href = routeUrl({ view: "manga", mangaComicId: id, mangaChapterIndex: index });
      item.innerHTML = `<a href="${escapeAttr(href)}">
        <span class="manga-user-cover" aria-hidden="true">${coverMarkup(comic, comic.title, { lazy: true })}</span>
        <span><strong>${escapeHtml(comic.title)}</strong><small>第 ${formatNumber(index)} 话</small></span>
        <span class="manga-user-resume">继续阅读</span>
      </a>`;
      list.append(item);
    }
    if (list.childElementCount) history.append(list);
    else history.insertAdjacentHTML("beforeend", '<p class="manga-user-empty">暂无阅读历史。</p>');
    content.append(profile, history);
    installCoverFallback(history);
    return page;
  }

  function libraryRoute(overrides = {}) {
    return { view: "manga", mangaQuery: state.manga.query, mangaSort: state.manga.sort,
      mangaFavorites: state.manga.favoritesOnly, mangaReading: state.manga.readingFilter, ...overrides };
  }

  function matchesComicQuery(comic, query) {
    if (!query) return true;
    return [comic.title, comic.author, comic.description, ...(comic.tags || [])].join(" ").normalize("NFKC").toLowerCase().includes(query);
  }

  function libraryShelf(previous) {
    const source = state.manga.data?.comics;
    const query = state.manga.query.trim().normalize("NFKC").toLowerCase();
    const sort = state.manga.sort;
    const favoritesOnly = state.manga.favoritesOnly;
    const reading = state.manga.readingFilter;
    const favoriteSnapshot = favoritesOnly ? storageValue(FAVORITES_KEY) : "";
    const progressSnapshot = reading === "all" ? "" : storageValue(mangaHistoryKey(PROGRESS_KEY));
    if (previous && previous.source === source && previous.query === query && previous.sort === sort
        && previous.favoritesOnly === favoritesOnly && previous.reading === reading
        && previous.favoriteSnapshot === favoriteSnapshot && previous.progressSnapshot === progressSnapshot) return previous;
    const favorites = favoritesOnly ? favoriteIds(favoriteSnapshot) : null;
    const progress = reading === "all" ? null : parseStoredJson(progressSnapshot, {});
    const comics = (source || []).filter(comic => {
      if (favorites && !favorites.has(String(comic.id))) return false;
      if (progress) {
        const started = Boolean(storedChapterIndex(progress[comic.id]));
        if ((reading === "started") !== started) return false;
      }
      return matchesComicQuery(comic, query);
    });
    comics.sort((a, b) => {
      if (sort === "title") return String(a.title).localeCompare(String(b.title), "zh-CN");
      if (sort === "chapters") return Number(b.chapterCount || 0) - Number(a.chapterCount || 0);
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    });
    return { source, query, sort, favoritesOnly, reading, favoriteSnapshot, progressSnapshot, comics };
  }

  function renderStatus(failedRead = null) {
    if (!state.manga.loading && !state.manga.status) return null;
    const node = document.createElement("div");
    node.className = "manga-status";
    node.setAttribute("role", failedRead ? "alert" : "status");
    const message = failedRead ? document.createElement("span") : node;
    message.textContent = state.manga.status || "正在加载";
    if (failedRead) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "manga-library-open-retry";
      retry.textContent = failedRead.retryComic ? "重试目录" : "重读书库";
      retry.addEventListener("click", () => {
        const source = libraryView;
        if (!retry.isConnected || !readerRequestCurrent(failedRead) || !currentLibraryView(source)
          || retry.closest(".manga-library") !== source.page) return;
        if (failedRead.retryComic) {
          node.setAttribute("role", "status");
          node.textContent = "正在读取作品资料和目录";
          void failedRead.retryComic();
          return;
        }
        if (document.activeElement === retry) source.page.querySelector(".manga-search input")?.focus({ preventScroll: true });
        void loadLibrary({ skipRoute: true }, source);
      });
      node.append(message, " ", retry);
    }
    return node;
  }

  return { applyRouteState, enter, openRouteTarget, renderStats, renderView, resetReader };
}

function coverMarkup(comic, title, { lazy = false } = {}) {
  return comic.coverUrl
    ? `<img${lazy ? ' loading="lazy" decoding="async"' : ""} src="${escapeAttr(comic.coverUrl)}" alt="《${escapeAttr(title)}》封面" referrerpolicy="no-referrer">`
    : `<span class="manga-cover-placeholder"><b>漫画</b><small>${escapeHtml(title)}</small></span>`;
}

function installCoverFallback(root) {
  root.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => {
    const placeholder = document.createElement("span");
    placeholder.className = "manga-cover-placeholder";
    placeholder.innerHTML = `<b>漫画</b><small>${escapeHtml(image.alt.replace(/^《|》封面$/g, ""))}</small>`;
    image.replaceWith(placeholder);
  }, { once: true }));
}

function readJsonStorage(key, fallback) {
  return parseStoredJson(storageValue(key), fallback);
}

function storageValue(key) {
  try { return localStorage.getItem(key) || ""; } catch { return ""; }
}

function parseStoredJson(value, fallback) {
  try { return JSON.parse(value) || fallback; } catch { return fallback; }
}

function favoriteIds(snapshot = storageValue(FAVORITES_KEY)) {
  const values = parseStoredJson(snapshot, []);
  return new Set(Array.isArray(values) ? values.filter(value => ["number", "string"].includes(typeof value)).map(String) : []);
}

function isFavorite(id) {
  return favoriteIds().has(String(id));
}

function toggleFavorite(id) {
  const values = favoriteIds();
  if (values.has(String(id))) values.delete(String(id)); else values.add(String(id));
  localStorage.setItem(FAVORITES_KEY, JSON.stringify([...values]));
}

function progressFor(id) {
  return storedChapterIndex(readJsonStorage(mangaHistoryKey(PROGRESS_KEY), {})[id]);
}

function storedChapterIndex(value) {
  const index = typeof value === "number" || typeof value === "string" ? Number(value) : 0;
  return Number.isSafeInteger(index) && index > 0 ? index : 0;
}
function mangaHistoryKey(key) {
  const { owner } = captureWebAccount();
  // Legacy keys contain records without a verified account owner.
  return `${key}:${encodeURIComponent(owner || "guest")}`;
}

function recentComicIds(key) {
  const values = readJsonStorage(key, []);
  return Array.isArray(values) ? values.filter(id => typeof id === "string") : [];
}

function writeReadingPosition(key, id, position) {
  try {
    if (key !== mangaHistoryKey(POSITION_KEY)) return;
    const data = readJsonStorage(key, {});
    if (JSON.stringify(data[id]) === JSON.stringify(position)) return;
    data[id] = position;
    localStorage.setItem(key, JSON.stringify(data));
  } catch { /* Local position saving must not interrupt reading. */ }
}

function saveProgress(id, chapterIndex) {
  try {
    const key = mangaHistoryKey(PROGRESS_KEY);
    const data = readJsonStorage(key, {});
    data[id] = Number(chapterIndex || 0);
    localStorage.setItem(key, JSON.stringify(data));
  } catch { /* Reading can continue when local storage is unavailable. */ }
  try {
    const key = mangaHistoryKey(RECENT_KEY);
    const recent = recentComicIds(key);
    const comicId = String(id);
    if (recent[0] === comicId) return;
    localStorage.setItem(key, JSON.stringify([comicId, ...recent.filter(value => value !== comicId)].slice(0, 12)));
  } catch { /* Reading can continue when local storage is unavailable. */ }
}

function forgetComicState(id) {
  try {
    const favorites = favoriteIds();
    favorites.delete(String(id));
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites]));
  } catch { /* The comic is already removed even if local storage is unavailable. */ }
  for (const base of [PROGRESS_KEY, POSITION_KEY]) {
    try {
      const key = mangaHistoryKey(base);
      const data = readJsonStorage(key, {});
      delete data[id];
      localStorage.setItem(key, JSON.stringify(data));
    } catch { /* Continue cleaning other keys after an individual failure. */ }
  }
  try {
    const key = mangaHistoryKey(RECENT_KEY);
    const recent = recentComicIds(key);
    const remaining = recent.filter(value => value !== String(id));
    if (remaining.length !== recent.length) localStorage.setItem(key, JSON.stringify(remaining));
  } catch { /* The comic is already removed even if local storage is unavailable. */ }
}

function siteLabel(site) {
  return String(site || "local").toUpperCase();
}

function formatBytes(value) {
  const bytes = Math.max(0, Number(value || 0));
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function escapeAttr(value) {
  return escapeHtml(value);
}
