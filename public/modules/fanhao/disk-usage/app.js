import { loadModuleCatalog, renderWebModuleNavigation } from "/js/module-navigation.js";
import { createApiClient } from "/js/api.js";
import { readWithTimeout } from "/js/read-timeout.js";

const api = createApiClient();

const els = {
  breadcrumb: document.querySelector("#breadcrumb"),
  cacheTime: document.querySelector("#cacheTime"),
  contextMenu: document.querySelector("#contextMenu"),
  diskContent: document.querySelector("#diskContent"),
  driveGrid: document.querySelector("#driveGrid"),
  entryCount: document.querySelector("#entryCount"),
  entryPrevious: document.querySelector("#entryPrevious"),
  entryNext: document.querySelector("#entryNext"),
  entryPageStatus: document.querySelector("#entryPageStatus"),
  entryList: document.querySelector("#entryList"),
  entryTitle: document.querySelector("#entryTitle"),
  folderDirectories: document.querySelector("#folderDirectories"),
  folderFiles: document.querySelector("#folderFiles"),
  folderSize: document.querySelector("#folderSize"),
  listViewTab: document.querySelector("#listViewTab"),
  mapViewTab: document.querySelector("#mapViewTab"),
  openCurrentButton: document.querySelector("#openCurrentButton"),
  pathSearch: document.querySelector("#pathSearch"),
  previewClose: document.querySelector("#previewClose"),
  previewDialog: document.querySelector("#previewDialog"),
  previewOpen: document.querySelector("#previewOpen"),
  previewPath: document.querySelector("#previewPath"),
  previewReveal: document.querySelector("#previewReveal"),
  previewStage: document.querySelector("#previewStage"),
  previewTitle: document.querySelector("#previewTitle"),
  productNav: document.querySelector("#productNav"),
  refreshButton: document.querySelector("#refreshButton"),
  scanStatus: document.querySelector("#scanStatus"),
  searchFeedback: document.querySelector("#searchFeedback"),
  searchRetry: document.querySelector("#searchRetry"),
  searchScope: document.querySelector("#searchScope"),
  searchStatus: document.querySelector("#searchStatus"),
  treemap: document.querySelector("#treemap"),
  upButton: document.querySelector("#upButton")
};

const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".wmv", ".flv", ".ts", ".m2ts", ".iso"]);
const DIRECT_VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".webm"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".opus"]);
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);
const MIN_TREEMAP_TILE_AREA = 72;
const TREE_LIMIT = 1400;
const DIRECTORY_PAGE_SIZE = 600;
const DIRECTORY_VISIT_LIMIT = 32;
const SEARCH_LIMIT = 120;
const SEARCH_PARALLEL_DRIVES = 3;
const SCAN_RECEIPT_TIMEOUT_MS = 15_000;
const formatter = new Intl.NumberFormat("zh-CN");
let treemapPresentation = null;
let summaryRequest = null;
let treeRequest = null;
let directoryRequest = null;
let directoryPage = null;
let directoryVisitKey = "";
const directoryVisits = new Map();
let searchResult = null;
let queryBeforeComposition = null;
let pathActionVersion = 0;
let startingScanDriveId = "";
const highlightedPaths = new Map();

const state = {
  cacheScanId: "",
  contentView: "map",
  drives: [],
  linkedElements: { treemap: new Map(), entries: new Map() },
  pollTimer: null,
  resizeTimer: null,
  searchTimer: null,
  selectedDriveId: "",
  selectedNode: null,
  tree: null
};

installEvents();
// The page shell is ready. A slow directory tree must not hide the drive cards.
void Promise.allSettled([loadNavigation(), loadSummary()]);

async function loadNavigation() {
  const modules = await loadModuleCatalog(() => readCache(signal => api("/api/modules", { signal })));
  const links = renderWebModuleNavigation(els.productNav, modules);
  for (const link of links) {
    const active = link.dataset.moduleId === "disk-usage" || new URL(link.href, window.location.href).pathname === "/disk-usage";
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

async function loadSummary(options = {}) {
  summaryRequest?.abort();
  const request = summaryRequest = new AbortController();
  try {
    const payload = await readCache(signal => api(`/api/disk-usage/summary?t=${Date.now()}`, { signal }), request.signal);
    if (request.signal.aborted) return false;
    requireCacheData(Array.isArray(payload?.drives) && payload.drives.every(drive =>
      typeof drive?.id === "string" && drive.id && typeof drive.root === "string" && drive.root
      && typeof drive.name === "string" && (drive.labels == null || Array.isArray(drive.labels))
      && (drive.monitoredLinks == null || Array.isArray(drive.monitoredLinks))));
    state.drives = payload.drives;
    renderDriveCards();
    if (!state.drives.length) showStatus("当前没有监控的磁盘。");
    if (!state.selectedDriveId && state.drives.length) {
      await restoreLocation();
    } else if (state.selectedDriveId) {
      const selected = selectedDrive();
      if (!treeRequest) updateSearchAvailability();
      renderScanStatus(selected);
      if (options.reloadChangedCache) {
        refreshSearchCaches();
        if (!treeRequest && selected?.cache?.scanId && selected.cache.scanId !== state.cacheScanId) await reloadTree(selected);
      }
    }
    syncPolling();
    return true;
  } catch (error) {
    if (!request.signal.aborted && options.reportError !== false) {
      showReadError(error.message, state.drives.length ? null : () => loadSummary());
    }
    return false;
  } finally {
    if (summaryRequest === request) summaryRequest = null;
  }
}

function renderDriveCards() {
  const mountedCards = new Map([...els.driveGrid.children].map((button) => [button.dataset.driveId, button]));
  const focusedCard = document.activeElement;
  for (const [index, drive] of state.drives.entries()) {
    let button = mountedCards.get(drive.id);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "drive-card";
      button.dataset.driveId = drive.id;
      button.addEventListener("click", () => selectDrive(drive.id));
    }
    mountedCards.delete(drive.id);
    button.classList.toggle("is-active", drive.id === state.selectedDriveId);
    button.setAttribute("aria-pressed", String(drive.id === state.selectedDriveId));
    button.classList.toggle("is-offline", !drive.capacity?.available);
    button.classList.toggle("is-scanning", ["scanning", "publishing"].includes(drive.task?.state));
    const capacity = drive.capacity || {};
    const usedPercent = capacity.total ? Math.min(100, Math.max(0, capacity.used / capacity.total * 100)) : 0;
    const cacheLabel = drive.task?.state === "scanning"
      ? `扫描 ${formatter.format(drive.task.progress?.nodes || 0)} 项`
      : drive.cacheNeedsRefresh
        ? "需刷新"
      : drive.cache
        ? "已有缓存"
        : "无缓存";
    const linkedLabel = (drive.monitoredLinks || []).map((value) => String(value).split(/[\\/]+/).filter(Boolean).at(-1)).filter(Boolean).join(" · ");
    const driveLabels = (drive.labels || []).join(" · ") || "监控磁盘";
    button.innerHTML = `
      <span class="drive-card__top">
        <strong class="drive-card__name">${escapeHtml(drive.name)}</strong>
        <span class="drive-card__cache">${escapeHtml(cacheLabel)}</span>
      </span>
      <span class="drive-card__labels">${escapeHtml(linkedLabel ? `${driveLabels} · 含 ${linkedLabel}` : driveLabels)}</span>
      <span class="capacity-track"><span style="width:${usedPercent.toFixed(2)}%"></span></span>
      <span class="drive-card__meta">
        <span>${capacity.available ? `${formatBytes(capacity.used)} 已用` : "当前不可访问"}</span>
        <span>${capacity.available ? `${formatBytes(capacity.free)} 可用` : "--"}</span>
      </span>`;
    const cardAtIndex = els.driveGrid.children[index];
    if (button !== cardAtIndex) els.driveGrid.insertBefore(button, cardAtIndex || null);
  }
  for (const button of mountedCards.values()) button.remove();
  if (document.activeElement !== focusedCard && focusedCard?.parentElement === els.driveGrid) {
    focusedCard.focus({ preventScroll: true });
  }
}

async function selectDrive(driveId) {
  const drive = state.drives.find((entry) => entry.id === driveId);
  if (!drive || drive.id === state.selectedDriveId && state.tree?.node && !treeRequest) return;
  await loadTree(drive.root, { drive });
}

function restoreLocation() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const driveId = params.get("drive");
  const requested = state.drives.find((drive) => drive.id === driveId);
  const drive = requested || state.drives.find((entry) => entry.cache)
    || state.drives.find((entry) => entry.capacity?.available) || state.drives[0];
  if (!drive) return;
  const path = requested ? params.get("path") || drive.root : drive.root;
  return loadTree(path, {
    drive, historyMode: "replace", fallbackToRoot: true,
    search: { query: params.get("q") || "", scope: params.get("scope") === "all" ? "all" : "drive" },
    message: driveId && !requested ? "链接中的磁盘当前未被监控，已打开默认磁盘。" : ""
  });
}

// Keep only coordinates in this document. A history entry carries an
// opaque key, never the directory contents or additional filesystem paths.
function rememberDirectoryPosition() {
  if (!directoryVisitKey) return;
  directoryVisits.delete(directoryVisitKey);
  if (state.contentView !== "list" || els.pathSearch.value.trim() || !state.cacheScanId || !directoryPage?.items.length) return;
  const focused = document.activeElement;
  const index = Array.prototype.indexOf.call(els.entryList.children, focused);
  const list = els.entryList.getBoundingClientRect();
  const row = index < 0 ? null : focused.getBoundingClientRect();
  const visible = row && row.top < list.bottom && row.bottom > list.top;
  directoryVisits.set(directoryVisitKey, {
    drive: state.selectedDriveId, path: state.tree.path, scanId: state.cacheScanId,
    offset: directoryPage.offset, total: directoryPage.total, scrollTop: els.entryList.scrollTop,
    index: visible ? index : -1, relativeTop: visible ? row.top - list.top : 0,
    keyboard: visible && focused.matches(":focus-visible")
  });
  if (directoryVisits.size > DIRECTORY_VISIT_LIMIT) directoryVisits.delete(directoryVisits.keys().next().value);
}

function directoryReturn(drive, path, historyMode) {
  if (historyMode === "replace") return directoryVisits.get(history.state?.diskUsageVisit);
  if (state.selectedDriveId !== drive.id || state.tree?.node?.parentPath !== path) return;
  return [...directoryVisits.values()].findLast(visit => visit.drive === drive.id && visit.path === path);
}

function restoreDirectoryPosition(visit, focus) {
  const row = els.entryList.children[visit.index];
  els.entryList.scrollTop = visit.scrollTop;
  if (!row) return;
  // Long names can wrap differently after a change in viewport width.
  els.entryList.scrollTop += row.getBoundingClientRect().top - els.entryList.getBoundingClientRect().top - visit.relativeTop;
  if (focus && visit.keyboard) row.focus({ preventScroll: true });
}

function writeLocation(drive, path, historyMode) {
  const url = new URL(window.location.href);
  const params = new URLSearchParams({ drive: drive.id });
  if (path !== drive.root) params.set("path", path);
  if (els.searchScope.value === "all") params.set("scope", "all");
  // A background tree may finish while the input method still owns the text.
  const query = (queryBeforeComposition ?? els.pathSearch.value).trim();
  if (query) params.set("q", query);
  url.hash = params.toString();
  const same = url.href === window.location.href;
  const replace = same || historyMode === "replace";
  const saved = replace && history.state?.diskUsageVisit;
  directoryVisitKey = typeof saved === "string" && saved ? saved : Math.random().toString(36).slice(2);
  if (same && saved === directoryVisitKey) return;
  const entry = { ...history.state, diskUsageVisit: directoryVisitKey };
  if (replace) history.replaceState(entry, "", url);
  else history.pushState(entry, "", url);
}

function reloadTree(drive) {
  return loadTree(state.tree?.path || drive.root, { drive, historyMode: "replace", fallbackToRoot: true, background: true });
}

function treeLocationKey(background) {
  const hash = window.location.hash;
  if (!background) return hash;
  const params = new URLSearchParams(hash.slice(1));
  return JSON.stringify([params.get("drive"), params.get("path")]);
}

async function loadTree(targetPath, { drive = selectedDrive(), historyMode = "push", fallbackToRoot = false, background = false, message = "", search = null } = {}) {
  if (!drive) return;
  if (!background) rememberDirectoryPosition();
  const visit = !background && !search?.query && directoryReturn(drive, targetPath, historyMode);
  const originalFocus = document.activeElement;
  const originalView = state.contentView;
  treeRequest?.abort();
  const request = new AbortController();
  const initialLocation = treeLocationKey(background);
  const isCurrent = () => treeRequest === request && treeLocationKey(background) === initialLocation;
  let settled = false;
  treeRequest = request;
  cancelDirectoryRead();
  hideContextMenu();
  els.treemap.setAttribute("aria-busy", "true");
  if (!background) {
    pathActionVersion++;
    clearReadRetry();
    cancelSearch();
    disablePathSearch();
    els.searchScope.disabled = true;
    els.searchRetry.disabled = true;
    els.openCurrentButton.disabled = true;
  }
  try {
    let tree;
    if (!drive.cache) {
      tree = { cache: null, children: [], drive, node: null, path: drive.root };
      if (targetPath !== drive.root) message = "此磁盘尚无缓存，暂时无法打开链接中的文件夹。";
    } else {
      const params = new URLSearchParams({ drive: drive.id, path: targetPath, limit: String(TREE_LIMIT), depth: "7", t: String(Date.now()) });
      tree = await readCache(async signal => {
        try {
          return await api(`/api/disk-usage/tree?${params}`, { signal });
        } catch (error) {
          if (signal.aborted || !fallbackToRoot || targetPath === drive.root || ![400, 403, 404].includes(error.status)) throw error;
          params.set("path", drive.root);
          message = "当前缓存中已无法打开该文件夹，已返回磁盘根目录。";
          return api(`/api/disk-usage/tree?${params}`, { signal });
        }
      }, request.signal);
      const requested = params.get("path");
      // A hand-edited link may be canonicalized by the server. Paths
      // selected from the cache, including root fallback, are exact.
      const fromLink = fallbackToRoot && !background && requested !== drive.root;
      requireCacheData((!tree?.drive || tree.drive.id === drive.id) && validEntries(tree?.children)
        && (tree.offset == null || tree.offset === 0)
        && (tree.childCount == null || (Number.isSafeInteger(tree.childCount)
          && tree.children.length === Math.min(TREE_LIMIT, tree.childCount)))
        && (!tree.treemapRemainder || (tree.treemapRemainder.aggregate === true
          && tree.treemapRemainder.path === tree.path && validEntries([tree.treemapRemainder])))
        && (tree.node === null ? tree.cache === null && !tree.children.length
          : typeof tree.node?.path === "string" && tree.node.path && tree.node.path === tree.path
            && (fromLink || tree.path.replaceAll("\\", "/") === requested.replaceAll("\\", "/"))));
    }
    if (!isCurrent()) return;
    const restore = visit && visit.drive === drive.id && visit.path === tree.path
      && visit.scanId === tree.cache?.scanId && visit.total === (tree.childCount ?? tree.children.length);
    const page = directorySlice(tree, restore ? visit.offset : 0);
    if (restore) {
      await completeDirectoryPage(tree, drive, page, request.signal);
      if (!isCurrent()) return;
    }
    const restoreFocus = document.activeElement === originalFocus;
    settled = true;
    if (state.selectedDriveId !== drive.id) {
      state.selectedDriveId = drive.id;
      renderDriveCards();
    }
    if (!background && els.previewDialog.open) closePreview();
    state.tree = tree;
    state.cacheScanId = tree.cache?.scanId || "";
    if (!background) {
      els.pathSearch.value = search?.query || "";
      if (search) els.searchScope.value = search.scope;
      resetSearch();
    }
    writeLocation(drive, tree.path || drive.root, historyMode);
    renderCurrentView(page);
    if (restore && state.contentView === originalView) {
      setContentView("list");
      restoreDirectoryPosition(visit, restoreFocus);
    }
    if (message) showStatus(message);
    const query = els.pathSearch.value.trim();
    if (query && !background) {
      setContentView("list");
      void searchCache(query);
    }
  } catch (error) {
    if (!isCurrent()) return;
    settled = true;
    if (!state.tree || historyMode === "replace" && !background) {
      if (els.previewDialog.open) closePreview();
      state.selectedDriveId = drive.id;
      state.cacheScanId = "";
      state.tree = { cache: drive.cache, children: [], drive, node: null, path: targetPath };
      els.pathSearch.value = search?.query || "";
      if (search) els.searchScope.value = search.scope;
      resetSearch();
      renderDriveCards();
      renderCurrentView();
    }
    if (!background && els.pathSearch.value.trim()) {
      setContentView("list");
      void searchCache(els.pathSearch.value.trim());
    }
    showReadError(error.message, background ? null : () => {
      const current = state.drives.find(item => item.id === drive.id);
      if (!current) return loadSummary({ reloadChangedCache: true });
      return loadTree(targetPath, { drive: current, historyMode, fallbackToRoot, search });
    });
  } finally {
    if (treeRequest === request) {
      treeRequest = null;
      updateDirectoryControls();
      els.treemap.removeAttribute("aria-busy");
      const current = selectedDrive();
      updateSearchAvailability();
      els.searchRetry.disabled = false;
      els.openCurrentButton.disabled = !state.tree?.node;
      if (settled && current?.id === drive.id && current.cache?.scanId && current.cache.scanId !== drive.cache?.scanId && current.cache.scanId !== state.cacheScanId) {
        void reloadTree(current);
      }
    }
  }
}

function renderCurrentView(page = directorySlice(state.tree)) {
  renderBreadcrumb();
  renderFolderSummary();
  renderTreemap();
  directoryPage = page;
  if (!els.pathSearch.value.trim()) renderDirectoryPage();
  renderScanStatus(selectedDrive());
}

function renderBreadcrumb() {
  const drive = selectedDrive();
  const currentPath = state.tree?.path || drive?.root || "";
  const parts = currentPath.slice((drive?.root || "").length).split(/[\\/]+/).filter(Boolean);
  const parentPath = state.tree?.node?.parentPath || "";
  els.upButton.disabled = !parentPath;
  els.upButton.title = parentPath ? `返回 ${parentPath}` : "已经在磁盘根目录";
  const fragment = document.createDocumentFragment();
  let accumulated = drive?.root || "";
  appendBreadcrumbButton(fragment, drive?.name || "磁盘", accumulated);
  for (const part of parts) {
    const separator = document.createElement("span");
    separator.className = "path-separator";
    separator.textContent = "›";
    fragment.append(separator);
    accumulated = `${accumulated.replace(/[\\/]+$/u, "")}\\${part}`;
    appendBreadcrumbButton(fragment, part, accumulated);
  }
  els.breadcrumb.replaceChildren(fragment);
  els.breadcrumb.scrollLeft = els.breadcrumb.scrollWidth;
}

function appendBreadcrumbButton(fragment, label, targetPath) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.title = targetPath;
  button.addEventListener("click", () => loadTree(targetPath));
  fragment.append(button);
}

function renderFolderSummary() {
  const node = state.tree?.node;
  els.folderSize.textContent = node ? formatBytes(node.size) : "--";
  els.folderFiles.textContent = node ? formatter.format(node.fileCount || 0) : "--";
  els.folderDirectories.textContent = node ? formatter.format(node.directoryCount || 0) : "--";
  els.cacheTime.textContent = state.tree?.cache?.completedAt ? formatDateTime(state.tree.cache.completedAt) : "尚未扫描";
}

function renderTreemap() {
  const tree = state.tree;
  if (treemapPresentation?.tree !== tree) {
    clearTreemap();
    treemapPresentation = { tree, width: 0, height: 0 };
  }
  if (state.contentView !== "map") return;
  const children = tree?.treemapRemainder ? [...tree.children, tree.treemapRemainder] : tree?.children || [];
  if (!tree?.cache) {
    if (!els.treemap.childElementCount) renderTreemapEmpty("尚无磁盘缓存", "选择上方磁盘后点击“手动刷新缓存”。扫描在后台运行，完成前页面仍可正常使用。");
    return;
  }
  if (!children.some(item => Number(item.size) > 0)) {
    if (!els.treemap.childElementCount) renderTreemapEmpty("当前文件夹没有可绘制内容", "空文件夹和 0 字节文件可在“目录列表”中查看。");
    return;
  }

  const { width, height } = els.treemap.getBoundingClientRect();
  if (width < 10 || height < 10) {
    requestAnimationFrame(renderTreemap);
    return;
  }
  if (treemapPresentation.width === width && treemapPresentation.height === height) return;
  if (treemapPresentation.width) clearTreemap();
  const mapBounds = { x: 4, y: 4, width: width - 8, height: height - 8 };
  const layouts = binaryTreemap(prepareTreemapItems(children, mapBounds, tree.node), mapBounds);
  const fragment = document.createDocumentFragment();
  for (const layout of layouts) {
    if (layout.width < 2 || layout.height < 2) continue;
    const item = layout.item;
    fragment.append(shouldRenderGroup(item, layout) ? createTreemapGroup(item, layout, { depth: 1 }) : createTreemapNode(item, layout));
  }
  els.treemap.append(fragment);
  treemapPresentation = { tree, width, height };
}

function clearTreemap() {
  clearLinkedElements(state.linkedElements.treemap);
  els.treemap.replaceChildren();
}

function createTreemapGroup(item, layout, options = {}) {
  const depth = Number(options.depth || 1);
  const headerHeight = Math.max(15, Math.min(23, Math.round(layout.height * .2)));
  const group = document.createElement("section");
  group.className = `treemap-group is-depth-${Math.min(depth, 4)}`;
  group.style.cssText = rectangleStyle(layout);
  group.style.setProperty("--group-header-height", `${headerHeight}px`);
  group.title = `${item.path}\n${formatBytes(item.size)} · ${formatter.format(item.fileCount || 0)} 个文件`;

  const header = document.createElement("button");
  header.type = "button";
  header.className = "treemap-group-header";
  header.innerHTML = `<strong>${escapeHtml(item.name)}</strong><span>${formatBytes(item.size)}</span>`;
  installNodeEvents(header, item, state.linkedElements.treemap);
  group.append(header);

  const body = document.createElement("div");
  body.className = "treemap-group-body";
  const innerWidth = Math.max(0, layout.width - 2);
  const innerHeight = Math.max(0, layout.height - headerHeight - 2);
  const innerBounds = { x: 1, y: 1, width: innerWidth, height: innerHeight };
  const innerItems = prepareTreemapItems(item.treemapChildren, innerBounds, item);
  const innerLayouts = binaryTreemap(innerItems, innerBounds);
  for (const childLayout of innerLayouts) {
    if (childLayout.width < 2 || childLayout.height < 2) continue;
    body.append(shouldRenderGroup(childLayout.item, childLayout)
      ? createTreemapGroup(childLayout.item, childLayout, { depth: depth + 1 })
      : createTreemapNode(childLayout.item, childLayout, { secondary: true }));
  }
  group.append(body);
  return group;
}

function shouldRenderGroup(item, layout) {
  return !item.aggregate
    && Array.isArray(item.treemapChildren)
    && item.treemapChildren.length > 0
    && layout.width >= 42
    && layout.height >= 42;
}

function createTreemapNode(item, layout, options = {}) {
  const tile = document.createElement(item.aggregate ? "div" : "button");
  if (item.aggregate) {
    tile.setAttribute("role", "img");
    tile.title = `${item.name} · ${formatBytes(item.size)}`;
    tile.setAttribute("aria-label", tile.title);
  } else {
    tile.type = "button";
    tile.title = `${item.path}\n${formatBytes(item.size)}${item.isDirectory ? ` · ${formatter.format(item.fileCount || 0)} 个文件` : ""}`;
  }
  tile.className = [
    "treemap-node",
    item.isDirectory ? "is-directory" : "",
    options.secondary ? "is-secondary" : "",
    item.aggregate ? "is-aggregate" : ""
  ].filter(Boolean).join(" ");
  tile.style.cssText = `${rectangleStyle(layout)}background:${nodeColor(item, options)};`;
  if (layout.width >= 62 && layout.height >= 28) {
    const label = document.createElement("span");
    label.className = "treemap-label";
    label.textContent = item.name;
    tile.append(label);
  }
  if (layout.width >= 74 && layout.height >= 50) {
    const size = document.createElement("span");
    size.className = "treemap-size";
    size.textContent = formatBytes(item.size);
    tile.append(size);
  }
  installNodeEvents(tile, item, state.linkedElements.treemap);
  return tile;
}

function rectangleStyle(rectangle) {
  return `left:${rectangle.x}px;top:${rectangle.y}px;width:${rectangle.width}px;height:${rectangle.height}px;`;
}

function renderTreemapEmpty(title, detail) {
  const empty = document.createElement("div");
  empty.className = "treemap-empty";
  empty.innerHTML = `<strong>${escapeHtml(title)}</strong><span>${escapeHtml(detail)}</span>`;
  els.treemap.append(empty);
}

function updateDirectoryControls() {
  const paged = directoryPage?.total > DIRECTORY_PAGE_SIZE && !els.pathSearch.value.trim();
  for (const button of [els.entryPrevious, els.entryNext]) {
    button.hidden = !paged;
    if (directoryRequest) button.setAttribute("aria-disabled", "true");
    else button.removeAttribute("aria-disabled");
  }
  els.entryPrevious.disabled = !paged || Boolean(treeRequest) || !directoryPage.offset;
  els.entryNext.disabled = !paged || Boolean(treeRequest) || directoryPage.offset + DIRECTORY_PAGE_SIZE >= directoryPage.total;
}

function directoryStatus(message = "", error = false) {
  els.entryPageStatus.hidden = !message;
  els.entryPageStatus.textContent = message;
  els.entryPageStatus.classList.toggle("is-error", error);
}

function cancelDirectoryRead() {
  directoryRequest?.abort();
  directoryRequest = null;
  els.entryList.removeAttribute("aria-busy");
  directoryStatus();
  updateDirectoryControls();
}

function renderDirectoryPage() {
  renderEntries(directoryPage?.items || [], "当前目录", "", directoryPage);
}

function directorySlice(tree, offset = 0) {
  const { children, childCount, cache } = tree;
  const total = cache?.scanId && childCount != null ? childCount : children.length;
  return { items: children.slice(offset, offset + DIRECTORY_PAGE_SIZE), offset, total };
}

// The map owns a prefix. Read only the missing part of a page, including
// when returning from a child folder, without expanding the map again.
async function completeDirectoryPage(tree, drive, page, parentSignal, previous = []) {
  const { children, path, cache } = tree;
  const start = page.offset + page.items.length;
  const end = Math.min(page.total, page.offset + DIRECTORY_PAGE_SIZE);
  if (start >= end) return;
  const params = new URLSearchParams({
    drive: drive.id, path, scanId: cache.scanId, depth: "1",
    offset: String(start), limit: String(end - start)
  });
  const result = await readCache(signal => api(`/api/disk-usage/tree?${params}`, { signal, cache: "no-store" }), parentSignal);
  requireCacheData(result?.drive?.id === drive.id && result.path === path && result.node?.path === path
    && result.cache?.scanId === cache.scanId && result.offset === start && result.childCount === page.total
    && validEntries(result.children) && result.children.length === end - start);
  const seen = new Set([...children, ...previous].map(item => item.path));
  for (const item of result.children) {
    requireCacheData(item.parentPath === path && !item.aggregate && !seen.has(item.path));
    seen.add(item.path);
    page.items.push(item);
  }
}

async function changeDirectoryPage(direction) {
  if (!directoryPage || treeRequest || directoryRequest || els.pathSearch.value.trim()) return;
  const { total } = directoryPage;
  const offset = directoryPage.offset + direction * DIRECTORY_PAGE_SIZE;
  if (offset < 0 || offset >= total) return;
  const page = directorySlice(state.tree, offset);
  const trigger = direction > 0 ? els.entryNext : els.entryPrevious;
  hideContextMenu();
  directoryStatus();
  if (page.items.length < Math.min(total - offset, DIRECTORY_PAGE_SIZE)) {
    const request = directoryRequest = new AbortController();
    directoryStatus("正在读取目录…");
    els.entryList.setAttribute("aria-busy", "true");
    updateDirectoryControls();
    try {
      await completeDirectoryPage(state.tree, selectedDrive(), page, request.signal, directoryPage.items);
      if (request !== directoryRequest) return;
      directoryStatus();
    } catch (error) {
      if (request !== directoryRequest) return;
      directoryStatus(error.message || "目录读取失败，请重试。", true);
      if (error.status === 409) await loadSummary({ reloadChangedCache: true });
      return;
    } finally {
      if (request === directoryRequest) {
        directoryRequest = null;
        els.entryList.removeAttribute("aria-busy");
        updateDirectoryControls();
      }
    }
  }
  const focusRows = document.activeElement === trigger;
  directoryPage = page;
  renderDirectoryPage();
  if (focusRows) els.entryList.querySelector(".entry-row")?.focus({ preventScroll: true });
}

function renderEntries(items, title, emptyMessage = "", page = null) {
  updateDirectoryControls();
  const offset = page?.offset || 0;
  els.entryTitle.textContent = title;
  els.entryCount.textContent = page?.total > DIRECTORY_PAGE_SIZE
    ? `${formatter.format(offset + 1)}–${formatter.format(offset + items.length)} / ${formatter.format(page.total)} 项`
    : `${formatter.format(items.length)} 项`;
  els.listViewTab.textContent = title === "搜索结果" ? `搜索结果 ${formatter.format(items.length)}` : "目录列表";
  const focused = els.entryList.contains(document.activeElement) ? document.activeElement.dataset.searchKey : "";
  const scrollTop = els.entryList.scrollTop;
  let nextFocus;
  clearLinkedElements(state.linkedElements.entries);
  els.entryList.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "entry-empty";
    empty.textContent = emptyMessage || (title === "搜索结果" ? "没有找到匹配的缓存记录。" : "当前目录没有项目。");
    els.entryList.append(empty);
    return;
  }
  const maxSize = Math.max(1, page ? state.tree.children[0]?.size || 0 : 0, ...items.map((item) => Number(item.size || 0)));
  const fragment = document.createDocumentFragment();
  for (const [index, item] of items.entries()) {
    const rank = offset + index + 1;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "entry-row";
    const sourceName = els.searchScope.value === "all" ? item.searchDrive?.name : "";
    const sourceLabel = sourceName ? `，${sourceName}` : "";
    row.setAttribute("aria-label", `第 ${rank} 位，${item.name}${sourceLabel}，${formatBytes(item.size)}`);
    const countLabel = item.isDirectory ? `${formatter.format(item.fileCount || 0)} 文件 · ${formatter.format(item.directoryCount || 0)} 文件夹` : (item.extension || "文件").slice(1).toUpperCase() || "文件";
    const details = sourceName ? `${sourceName} · ${countLabel}` : countLabel;
    row.innerHTML = `
      <span class="entry-bar" style="width:${Math.max(1, Number(item.size || 0) / maxSize * 100).toFixed(2)}%"></span>
      <span class="entry-rank" aria-hidden="true">${rank}</span>
      <span class="entry-main"><span class="entry-name">${escapeHtml(item.name)}</span><span class="entry-meta">${escapeHtml(details)}</span></span>
      <span class="entry-size">${formatBytes(item.size)}</span>`;
    row.title = item.path;
    if (item.searchDrive) {
      row.dataset.searchKey = JSON.stringify([item.searchDrive.id, item.path]);
      if (row.dataset.searchKey === focused) nextFocus = row;
    }
    installNodeEvents(row, item, state.linkedElements.entries);
    fragment.append(row);
  }
  els.entryList.append(fragment);
  nextFocus?.focus({ preventScroll: true });
  els.entryList.scrollTop = title === "搜索结果" ? scrollTop : 0;
}

function installNodeEvents(element, item, group) {
  if (item.aggregate) return;
  const drive = item.searchDrive || selectedDrive();
  if (!drive) return;
  registerLinkedElement(element, item, drive.id, group);
  element.addEventListener("click", () => activateNode(item, drive));
  element.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    showContextMenu(event.clientX, event.clientY, item, drive);
  });
}

function registerLinkedElement(element, item, driveId, group) {
  if (item.aggregate || !item.path) return;
  const key = JSON.stringify([driveId, item.path.toLocaleLowerCase("zh-CN")]);
  const linked = group.get(key) || [];
  linked.push(element);
  group.set(key, linked);
  if (highlightedPaths.has(key)) element.classList.add("is-linked");
  const highlight = active => {
    if (!element.isConnected || !group.get(key)?.includes(element)) return;
    if (active) highlightedPaths.set(key, group);
    else highlightedPaths.delete(key);
    highlightLinkedPath(key, active);
  };
  element.addEventListener("pointerenter", () => highlight(true));
  element.addEventListener("pointerleave", () => highlight(false));
  element.addEventListener("focus", () => highlight(true));
  element.addEventListener("blur", () => highlight(false));
}

function highlightLinkedPath(key, active) {
  for (const group of Object.values(state.linkedElements)) {
    group.get(key)?.forEach(candidate => candidate.isConnected && candidate.classList.toggle("is-linked", active));
  }
}

function clearLinkedElements(group) {
  for (const [key, owner] of highlightedPaths) {
    if (owner !== group) continue;
    highlightedPaths.delete(key);
    highlightLinkedPath(key, false);
  }
  group.clear();
}

function activateNode(item, drive) {
  if (item.isDirectory) {
    loadTree(item.path, { drive });
    return;
  }
  const kind = previewKind(item);
  if (kind === "video") openVideoPlayer(item, drive.id);
  else if (kind) openPreview(item, drive.id);
  else openSystemPath(item, "open", drive.id);
}

function showContextMenu(x, y, item, drive) {
  const actions = [];
  if (item.isDirectory) actions.push(["进入此文件夹", () => loadTree(item.path, { drive })]);
  else if (previewKind(item) === "video") actions.push(["使用番号播放器", () => openVideoPlayer(item, drive.id)]);
  else if (previewKind(item)) actions.push(["预览", () => openPreview(item, drive.id)]);
  actions.push([item.isDirectory ? "打开文件夹" : "使用系统打开", () => openSystemPath(item, "open", drive.id)]);
  actions.push(["在资源管理器中定位", () => openSystemPath(item, "reveal", drive.id)]);
  actions.push(["复制完整路径", () => copyPath(item.path)]);

  els.contextMenu.replaceChildren();
  actions.forEach(([label, action], index) => {
    if (index === actions.length - 1) els.contextMenu.append(document.createElement("hr"));
    const button = document.createElement("button");
    button.type = "button";
    button.role = "menuitem";
    button.textContent = label;
    button.addEventListener("click", () => {
      hideContextMenu();
      action();
    });
    els.contextMenu.append(button);
  });
  els.contextMenu.hidden = false;
  const width = els.contextMenu.offsetWidth;
  const height = els.contextMenu.offsetHeight;
  els.contextMenu.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, x))}px`;
  els.contextMenu.style.top = `${Math.max(8, Math.min(window.innerHeight - height - 8, y))}px`;
}

function hideContextMenu() {
  els.contextMenu.hidden = true;
}

async function copyPath(targetPath) {
  const report = beginPathAction();
  try {
    await navigator.clipboard.writeText(targetPath);
    report(`已复制：${targetPath}`);
  } catch {
    report("浏览器未允许复制路径", true);
  }
}

function openPreview(item, driveId) {
  pathActionVersion++;
  state.selectedNode = { item, driveId };
  els.previewTitle.textContent = item.name;
  els.previewPath.textContent = item.path;
  els.previewStage.replaceChildren();
  const kind = previewKind(item);
  const params = new URLSearchParams({ drive: driveId, path: item.path });
  if (kind === "video" && !DIRECT_VIDEO_EXTENSIONS.has(item.extension)) params.set("mode", "transcode");
  const source = `/api/disk-usage/media?${params}`;
  let media;
  if (kind === "image") {
    media = document.createElement("img");
    media.alt = item.name;
  } else if (kind === "audio") {
    media = document.createElement("audio");
    media.controls = true;
    media.autoplay = true;
  } else {
    media = document.createElement("video");
    media.controls = true;
    media.autoplay = true;
    media.playsInline = true;
  }
  media.src = source;
  els.previewStage.append(media);
  els.previewDialog.showModal();
}

function openVideoPlayer(item, driveId) {
  const params = new URLSearchParams({
    drive: driveId,
    path: item.path,
    redirect: "1"
  });
  window.open(`/api/disk-usage/playback-target?${params}`, "_blank", "noopener");
}

function closePreview() {
  state.selectedNode = null;
  const media = els.previewStage.querySelector("video, audio, img");
  if (media) {
    media.pause?.();
    media.removeAttribute("src");
    media.load?.();
  }
  els.previewStage.replaceChildren();
  if (els.previewDialog.open) els.previewDialog.close();
}

async function openSystemPath(item, action, driveId = state.selectedDriveId) {
  const report = beginPathAction();
  try {
    const result = await api("/api/disk-usage/open", {
      method: "POST",
      body: { action, driveId, path: item.path }
    });
    if (result?.ok !== true || result.action !== action || result.path !== item.path) {
      throw new Error("未能确认操作，请先检查系统是否已响应。");
    }
    report(action === "reveal" ? `已请求定位：${item.name}` : `已请求打开：${item.name}`);
  } catch (error) {
    report(error.message, true);
  }
}

function beginPathAction() {
  const version = ++pathActionVersion;
  const driveId = state.selectedDriveId;
  const folderPath = state.tree?.path;
  return (message, isError) => {
    if (version === pathActionVersion && state.selectedDriveId === driveId && state.tree?.path === folderPath) {
      showStatus(message, isError);
    }
  };
}

async function requestScan(driveId) {
  // The server may already be scanning. Bound only our wait for its
  // receipt, then reconcile via GET without cancelling or resending POST.
  let timer;
  try {
    return await Promise.race([
      api("/api/disk-usage/refresh", { method: "POST", body: { driveId } }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("未能确认扫描是否启动，请先检查扫描状态。")), SCAN_RECEIPT_TIMEOUT_MS);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function refreshSelectedDrive() {
  const drive = selectedDrive();
  if (!drive?.capacity?.available || startingScanDriveId || activeScanDrive()) return;
  const confirmed = window.confirm(`重新扫描 ${drive.name} 的完整目录并更新缓存？\n\n扫描会在后台运行，旧缓存会保留到新缓存完整生成。`);
  if (!confirmed) return;
  pathActionVersion++;
  const previousScanId = drive.task?.scanId;
  startingScanDriveId = drive.id;
  // A poll already reading the previous publication must not replace
  // this scan's receipt or re-enable the refresh action.
  summaryRequest?.abort();
  syncPolling();
  renderScanStatus(drive);
  let failure;
  try {
    const payload = await requestScan(drive.id);
    const task = payload?.task;
    if (!task?.scanId || (task.driveId != null && task.driveId !== drive.id)
      || !["scanning", "publishing", "complete", "failed"].includes(task.state)) {
      throw new Error("没有收到有效的扫描回执。");
    }
    const current = state.drives.find((entry) => entry.id === drive.id);
    if (!current) return;
    current.task = task;
    renderDriveCards();
  } catch (error) {
    failure = error;
    if (await loadSummary({ reloadChangedCache: true, reportError: false })) {
      const recovered = state.drives.find((entry) => entry.id === drive.id)?.task?.scanId;
      if (recovered && recovered !== previousScanId) failure = null;
    }
  } finally {
    startingScanDriveId = "";
    renderScanStatus(selectedDrive());
    if (failure && drive.id === state.selectedDriveId) showStatus(failure.message, true);
    syncPolling();
  }
}

function activeScanDrive() {
  return state.drives.find((drive) => ["scanning", "publishing"].includes(drive.task?.state));
}

function renderScanStatus(drive) {
  const task = drive?.task;
  const busyDriveId = startingScanDriveId || activeScanDrive()?.id;
  els.refreshButton.disabled = !drive?.capacity?.available || Boolean(busyDriveId);
  els.refreshButton.title = busyDriveId && busyDriveId !== drive?.id ? "其他磁盘正在申请或执行扫描。" : "";
  if (startingScanDriveId && drive?.id === startingScanDriveId) {
    els.scanStatus.textContent = "正在请求启动磁盘扫描…";
    els.scanStatus.classList.remove("is-error");
    return;
  }
  if (!task) {
    els.scanStatus.textContent = drive?.cacheNeedsRefresh
      ? `当前缓存还未包含 ${(drive.monitoredLinks || []).join("、")}，请手动刷新 ${drive.name} 缓存。`
      : drive?.cache
        ? "显示上次扫描结果。磁盘内容变化后请手动刷新缓存。"
        : "该磁盘尚无缓存，点击“手动刷新缓存”开始第一次扫描。";
    els.scanStatus.classList.remove("is-error");
    return;
  }
  if (["scanning", "publishing"].includes(task.state)) {
    const progress = task.progress || {};
    els.scanStatus.textContent = task.state === "publishing"
      ? "扫描完成，正在发布新缓存……"
      : `后台扫描中：${formatter.format(progress.files || 0)} 个文件，${formatter.format(progress.directories || 0)} 个文件夹，累计 ${formatBytes(progress.bytes || 0)} · ${progress.currentPath || drive.root}`;
    els.scanStatus.classList.remove("is-error");
  } else if (task.state === "failed") {
    els.scanStatus.textContent = `上次刷新失败：${task.error || "未知错误"}。旧缓存未受影响。`;
    els.scanStatus.classList.add("is-error");
  } else {
    els.scanStatus.textContent = hasPublishedCacheToLoad(drive)
      ? "新缓存已保存，正在读取。"
      : "缓存刷新完成。页面继续使用已保存结果，不会自动重新扫描。";
    els.scanStatus.classList.remove("is-error");
  }
}

function hasPublishedCacheToLoad(drive) {
  const scanId = drive?.cache?.scanId;
  return Boolean(scanId && scanId !== state.cacheScanId && drive.task?.state === "complete" && drive.task.scanId === scanId);
}

function syncPolling() {
  if (startingScanDriveId || (!activeScanDrive() && !hasPublishedCacheToLoad(selectedDrive()))) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
    return;
  }
  if (state.pollTimer !== null) return;
  const timer = window.setTimeout(async () => {
    try { await loadSummary({ reloadChangedCache: true }); }
    finally {
      if (state.pollTimer === timer) {
        state.pollTimer = null;
        syncPolling();
      }
    }
  }, 1500);
  state.pollTimer = timer;
}

function installEvents() {
  const subnav = document.querySelector(".disk-sidebar .fanhao-subnav");
  if (subnav) subnav.scrollLeft = subnav.scrollWidth;
  let viewportWidth = window.innerWidth;
  window.addEventListener("hashchange", restoreLocation);
  els.upButton.addEventListener("click", navigateUp);
  els.refreshButton.addEventListener("click", refreshSelectedDrive);
  els.mapViewTab.addEventListener("click", () => setContentView("map"));
  els.listViewTab.addEventListener("click", () => setContentView("list"));
  els.entryPrevious.addEventListener("click", () => changeDirectoryPage(-1));
  els.entryNext.addEventListener("click", () => changeDirectoryPage(1));
  els.openCurrentButton.addEventListener("click", () => {
    const node = state.tree?.node || { isDirectory: true, name: selectedDrive()?.name || "磁盘", path: state.tree?.path || selectedDrive()?.root };
    if (node.path) openSystemPath(node, "open");
  });
  els.pathSearch.addEventListener("compositionstart", () => {
    if (els.pathSearch.disabled) return;
    queryBeforeComposition = els.pathSearch.value;
    cancelSearch();
    resetSearch();
  });
  els.pathSearch.addEventListener("input", (event) => {
    if (!event.isComposing && queryBeforeComposition === null && !els.pathSearch.disabled) updateSearch({ debounce: true });
  });
  els.pathSearch.addEventListener("compositionend", () => {
    if (queryBeforeComposition === null) return;
    queryBeforeComposition = null;
    if (!els.pathSearch.disabled) updateSearch({ debounce: true });
  });
  els.searchScope.addEventListener("change", () => updateSearch());
  els.searchRetry.addEventListener("click", () => searchCache(els.pathSearch.value.trim(), { retry: true }));
  els.previewClose.addEventListener("click", closePreview);
  els.previewDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closePreview();
  });
  for (const [button, action] of [[els.previewOpen, "open"], [els.previewReveal, "reveal"]]) {
    button.addEventListener("click", () => {
      if (state.selectedNode) openSystemPath(state.selectedNode.item, action, state.selectedNode.driveId);
    });
  }
  document.addEventListener("pointerdown", (event) => {
    if (!els.contextMenu.hidden && !els.contextMenu.contains(event.target)) hideContextMenu();
  });
  window.addEventListener("blur", hideContextMenu);
  window.addEventListener("resize", () => {
    if (viewportWidth !== window.innerWidth) {
      viewportWidth = window.innerWidth;
      for (const strip of [subnav, els.breadcrumb]) {
        if (strip && !strip.contains(document.activeElement)) strip.scrollLeft = strip.scrollWidth;
      }
    }
    clearTimeout(state.resizeTimer);
    state.resizeTimer = setTimeout(renderTreemap, 120);
  });
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Backspace" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable) return;
    if (!state.tree?.node?.parentPath || els.previewDialog.open) return;
    event.preventDefault();
    navigateUp();
  });
}

function setContentView(view) {
  const next = view === "list" ? "list" : "map";
  state.contentView = next;
  const showMap = next === "map";
  els.mapViewTab.classList.toggle("active", showMap);
  els.mapViewTab.setAttribute("aria-selected", String(showMap));
  els.listViewTab.classList.toggle("active", !showMap);
  els.listViewTab.setAttribute("aria-selected", String(!showMap));
  document.querySelector("#treemapPanel").hidden = !showMap;
  document.querySelector("#entryPanel").hidden = showMap;
  if (showMap) requestAnimationFrame(renderTreemap);
}

function navigateUp() {
  const parentPath = state.tree?.node?.parentPath || "";
  if (!parentPath) return;
  loadTree(parentPath);
}

function cancelSearch() {
  clearTimeout(state.searchTimer);
  const reads = searchResult?.reads;
  searchResult = null;
  for (const read of reads?.values() ?? []) read.abort();
}

function searchDrives(scope = els.searchScope.value) {
  return (scope === "all" ? state.drives : [selectedDrive()]).filter((drive) => drive?.cache);
}

function disablePathSearch() {
  // Disabling an input can interrupt the IME without compositionend.
  const committed = queryBeforeComposition;
  queryBeforeComposition = null;
  els.pathSearch.disabled = true;
  if (committed !== null) els.pathSearch.value = committed;
  return committed?.trim();
}

function updateSearchAvailability() {
  els.searchScope.disabled = !searchDrives("all").length;
  if (searchDrives().length) els.pathSearch.disabled = false;
  else {
    const interrupted = disablePathSearch();
    if (interrupted) searchCache(interrupted);
  }
}

function resetSearch(result = null) {
  searchResult = result;
  els.searchFeedback.hidden = true;
  els.searchRetry.hidden = true;
  els.searchStatus.textContent = "";
}

function updateSearch({ debounce = false } = {}) {
  cancelDirectoryRead();
  clearReadRetry();
  cancelSearch();
  resetSearch();
  hideContextMenu();
  updateSearchAvailability();
  const drive = selectedDrive();
  if (drive) writeLocation(drive, state.tree?.path || drive.root, "replace");
  const query = els.pathSearch.value.trim();
  if (!query) {
    renderDirectoryPage();
    return;
  }
  setContentView("list");
  if (debounce && query.length >= 2 && searchDrives().length) {
    renderEntries([], "搜索结果", "正在搜索缓存…");
    state.searchTimer = setTimeout(() => searchCache(query), 280);
  } else {
    void searchCache(query);
  }
}

function renderSearchResult(result) {
  const completed = [...result.outcomes.values()];
  const failed = completed.filter((outcome) => outcome.failed);
  const available = completed.filter((outcome) => !outcome.failed);
  const pending = completed.length < result.drives.length;
  const items = available.flatMap(({ items }) => items);
  items.sort((left, right) => right.size - left.size
    || left.name.localeCompare(right.name, "zh-CN")
    || left.searchDrive.id.localeCompare(right.searchDrive.id)
    || left.path.localeCompare(right.path, "zh-CN"));
  const capped = items.length > SEARCH_LIMIT || available.some((outcome) => outcome.items.length === SEARCH_LIMIT);
  const status = [pending ? `已读取 ${available.length}/${result.drives.length} 块磁盘缓存，搜索中…` : `已读取 ${available.length}/${result.drives.length} 块磁盘缓存`];
  if (failed.length) status.push(`读取失败：${failed.map(({ drive, timeout }) => drive.name + (timeout ? "（超时）" : "")).join("、")}`);
  if (capped) status.push(`最多显示 ${SEARCH_LIMIT} 项`);
  els.searchFeedback.hidden = false;
  els.searchStatus.textContent = status.join(" · ");
  els.searchRetry.hidden = pending || !failed.length;
  const visible = items.slice(0, SEARCH_LIMIT);
  const previous = result.renderedItems;
  if (visible.length && previous?.length === visible.length && visible.every((item, index) => item === previous[index])) return;
  result.renderedItems = visible;
  renderEntries(visible, "搜索结果",
    pending ? "正在搜索缓存…" : !available.length ? "缓存读取失败，请重试。" : failed.length ? "已读取的缓存中没有匹配结果。" : "");
}

function refreshSearchCaches() {
  const result = searchResult;
  if (!result) return;
  const drives = searchDrives(result.scope);
  const versions = new Map(drives.map((drive) => [drive.id, drive.cache.scanId]));
  let changed = drives.length !== result.drives.length;
  for (const drive of result.drives) {
    if (versions.has(drive.id) && versions.get(drive.id) === drive.cache.scanId) continue;
    changed = true;
    result.outcomes.delete(drive.id);
    result.reads.get(drive.id)?.abort();
  }
  if (!changed) return;
  if (!drives.length) return searchCache(result.query);
  result.drives = drives;
  renderSearchResult(result);
  scheduleSearchReads(result);
}

function searchCache(query, { retry = false } = {}) {
  if (query !== els.pathSearch.value.trim()) return;
  const scope = els.searchScope.value;
  let result = searchResult;
  if (retry && result?.query === query && result.scope === scope) {
    for (const [driveId, outcome] of result.outcomes) {
      if (outcome.failed) result.outcomes.delete(driveId);
    }
  } else {
    cancelSearch();
    const drives = searchDrives(scope);
    // A shared link can select a drive before its first scan is published.
    // Keep the query live so the next summary can add that drive to it.
    result = { query, scope, drives, outcomes: new Map(), reads: new Map() };
    if (query.length < 2 || !drives.length) {
      resetSearch(query.length < 2 ? null : result);
      renderEntries([], "搜索结果", query.length < 2 ? "请输入至少两个字符。" : "所选范围没有可搜索的磁盘缓存。");
      return;
    }
    searchResult = result;
  }
  renderSearchResult(result);
  scheduleSearchReads(result);
}

function scheduleSearchReads(result) {
  for (const drive of result.drives) {
    if (result.reads.size >= SEARCH_PARALLEL_DRIVES) return;
    if (result.outcomes.has(drive.id) || result.reads.has(drive.id)) continue;
    const read = new AbortController();
    result.reads.set(drive.id, read);
    void readSearchDrive(result, drive, read);
  }
}

async function readSearchDrive(result, drive, read) {
  const params = new URLSearchParams({ drive: drive.id, q: result.query, limit: String(SEARCH_LIMIT), t: String(Date.now()) });
  let outcome;
  try {
    const payload = await readCache(signal => api(`/api/disk-usage/search?${params}`, { signal }), read.signal);
    requireCacheData(validEntries(payload?.items) && (!payload.drive || payload.drive.id === drive.id)
      && (payload.query == null || payload.query === result.query));
    const items = payload.items.map(item => ({ ...item, searchDrive: drive }));
    outcome = { drive, items };
  } catch (error) {
    outcome = { drive, failed: true, timeout: error?.name === "TimeoutError" };
  }
  result.reads.delete(drive.id);
  if (searchResult !== result) return;
  if (!read.signal.aborted) result.outcomes.set(drive.id, outcome);
  renderSearchResult(result);
  scheduleSearchReads(result);
}

function binaryTreemap(items, bounds) {
  const positive = items.filter((item) => Number(item.size) > 0);
  const regular = positive.filter((item) => !item.aggregate).sort((a, b) => b.size - a.size);
  const aggregate = positive.filter((item) => item.aggregate).sort((a, b) => b.size - a.size);
  const result = [];
  layoutBinary([...regular, ...aggregate], bounds, result);
  return result;
}

function prepareTreemapItems(items, bounds, parentItem) {
  const positive = (items || []).filter((item) => Number(item.size) > 0);
  if (positive.length <= 1) return positive;
  const regular = positive.filter((item) => !item.aggregate).sort((a, b) => b.size - a.size);
  const existingAggregate = positive.filter((item) => item.aggregate);
  const total = positive.reduce((sum, item) => sum + Number(item.size || 0), 0);
  const area = Math.max(1, bounds.width * bounds.height);
  const maximumVisible = Math.max(1, Math.floor(area / MIN_TREEMAP_TILE_AREA));
  const visible = [];
  const collapsed = [];

  for (const item of regular) {
    const projectedArea = Number(item.size || 0) / total * area;
    if ((!visible.length || projectedArea >= MIN_TREEMAP_TILE_AREA) && visible.length < maximumVisible) visible.push(item);
    else collapsed.push(item);
  }

  const aggregateItems = [...existingAggregate, ...collapsed];
  const aggregateSize = aggregateItems.reduce((sum, item) => sum + Number(item.size || 0), 0);
  if (!aggregateSize) return visible;
  const aggregateCount = aggregateItems.reduce((sum, item) => sum + Number(item.aggregateCount || 1), 0);
  return [...visible, {
    aggregate: true,
    aggregateCount,
    depth: Number(parentItem?.depth || 0) + 1,
    directoryCount: 0,
    errorCount: 0,
    extension: "",
    isDirectory: true,
    modifiedMs: 0,
    name: `其他 ${formatter.format(aggregateCount)} 项`,
    parentPath: parentItem?.path || "",
    path: parentItem?.path || "",
    size: aggregateSize
  }];
}

function layoutBinary(items, bounds, result) {
  if (!items.length || bounds.width < 1 || bounds.height < 1) return;
  if (items.length === 1) {
    result.push({ item: items[0], ...bounds });
    return;
  }

  const total = items.reduce((sum, item) => sum + Math.max(0, Number(item.size || 0)), 0);
  if (!total) return;
  const target = total / 2;
  let running = 0;
  let splitIndex = 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 1; index < items.length; index += 1) {
    running += Number(items[index - 1].size || 0);
    const distance = Math.abs(target - running);
    if (distance <= bestDistance) {
      bestDistance = distance;
      splitIndex = index;
    } else {
      break;
    }
  }

  const first = items.slice(0, splitIndex);
  const second = items.slice(splitIndex);
  const firstSize = first.reduce((sum, item) => sum + Number(item.size || 0), 0);
  const ratio = Math.min(.9999, Math.max(.0001, firstSize / total));
  if (bounds.width >= bounds.height) {
    const firstWidth = bounds.width * ratio;
    layoutBinary(first, { x: bounds.x, y: bounds.y, width: firstWidth, height: bounds.height }, result);
    layoutBinary(second, { x: bounds.x + firstWidth, y: bounds.y, width: bounds.width - firstWidth, height: bounds.height }, result);
  } else {
    const firstHeight = bounds.height * ratio;
    layoutBinary(first, { x: bounds.x, y: bounds.y, width: bounds.width, height: firstHeight }, result);
    layoutBinary(second, { x: bounds.x, y: bounds.y + firstHeight, width: bounds.width, height: bounds.height - firstHeight }, result);
  }
}

function selectedDrive() {
  return state.drives.find((drive) => drive.id === state.selectedDriveId) || null;
}

function previewKind(item) {
  const extension = String(item.extension || "").toLowerCase();
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  return "";
}

function nodeColor(item, options = {}) {
  if (item.aggregate) return "#46554f";
  if (item.isDirectory) return options.secondary ? "#a95722" : "#286a55";
  const kind = previewKind(item);
  if (kind === "video") return "#bf6427";
  if (kind === "audio") return "#6752a3";
  if (kind === "image") return "#2b7695";
  if ([".zip", ".rar", ".7z", ".cbz"].includes(item.extension)) return "#8b7025";
  return "#59645f";
}

function showStatus(message, isError = false) {
  els.scanStatus.textContent = message;
  els.scanStatus.classList.toggle("is-error", isError);
}

function readCache(load, parentSignal) {
  // A timeout fails one read. Its owner must remain live to offer retry
  // and let waiting drives use the newly available search slot.
  return readWithTimeout(new AbortController(), load, { parentSignal, timeoutMessage: "磁盘缓存读取超时，请重试。" });
}

function requireCacheData(valid) {
  if (!valid) throw new Error("磁盘缓存返回的数据不完整，请重试。");
}

function validEntries(items) {
  return Array.isArray(items) && items.every(item => typeof item?.path === "string" && item.path
    && typeof item.name === "string" && Number.isFinite(item.size) && typeof item.isDirectory === "boolean"
    && (item.extension == null || typeof item.extension === "string")
    && (item.treemapChildren == null || validEntries(item.treemapChildren)));
}

function clearReadRetry() {
  if (els.scanStatus.querySelector("button")) renderScanStatus(selectedDrive());
}

function showReadError(message, retry) {
  showStatus(message, true);
  if (!retry) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary-button";
  button.textContent = "重试读取";
  button.addEventListener("click", async () => {
    if (!button.isConnected || button.disabled) return;
    const focused = document.activeElement === button;
    button.disabled = true;
    await retry();
    if (focused && document.activeElement === document.body) {
      (els.scanStatus.querySelector("button") || els.driveGrid.querySelector('[aria-pressed="true"]'))?.focus({ preventScroll: true });
    }
  });
  els.scanStatus.append(button);
}

function formatBytes(bytes) {
  let value = Math.max(0, Number(bytes) || 0);
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[index]}`;
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
  })[character]);
}
