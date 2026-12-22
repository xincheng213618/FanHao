import { catalogRows, chineseOrdinal, editionPosition } from "./catalog-layout.js";

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function button(className, text, action) {
  const el = element("button", className, text);
  el.type = "button";
  el.addEventListener("click", action);
  return el;
}

function entryCount(count, extras, sections = 0) {
  const chapters = count - extras - sections;
  return [
    chapters && chapters.toLocaleString() + " 章",
    sections && sections.toLocaleString() + " 节",
    extras && extras.toLocaleString() + " 篇附文"
  ].filter(Boolean).join(" · ");
}

function summarize(rows) {
  const volumes = new Set(rows.map(r => r.volume).filter(v => v?.label));
  const extras = rows.filter(row => row.extra);
  const chapterGroups = new Set([...volumes].filter(v => v.label.endsWith("章")));
  const sections = rows.filter(row => !row.extra && chapterGroups.has(row.volume));
  const volumeGroups = [...volumes].filter(v => !chapterGroups.has(v));
  const unit = volumeGroups.every(v => v.label.endsWith("集")) ? " 集" : " 卷";
  const total = (volumeGroups.length ? volumeGroups.length + unit + " · " : "") +
    entryCount(rows.length + chapterGroups.size, extras.length, sections.length);
  return { volumes, extras, chapterGroups, total };
}

export function catalogCountText(chapters, edition) {
  return summarize(catalogRows(chapters, edition)).total;
}

export function createCatalogBrowser({ state, chapters, edition: plan, compact, meta, header, isCurrent, open, position }) {
  const rows = catalogRows(chapters, plan);
  const current = state.chapter;
  const progress = state.book.progress;
  const anchor = plan
    ? (current?.row || editionPosition(plan, position?.id || progress?.chapterId, position?.ratio ?? progress?.scrollRatio)?.row)?.index
    : position?.index || progress?.chapterIndex;
  const active = rows.find(row => row.index === anchor);
  const { volumes, extras, chapterGroups, total } = summarize(rows);
  const shell = element("div", "novel-catalog-browser-inner" + (compact ? " compact" : ""));
  const controls = element("div", "novel-toc-controls");
  const list = element("div", "novel-toc-volumes");
  const search = element("input");
  search.type = "search";
  search.placeholder = "搜卷名或章节";
  search.title = "输入卷名、章名或章号";
  search.setAttribute("aria-label", "搜索章节");
  search.dataset.readerFocus = compact ? "catalog-search" : "detail-catalog-search";
  search.value = state.catalogQuery || "";
  const order = button("novel-catalog-order", "", () => {
    state.catalogDescending = !state.catalogDescending;
    state.catalogPage = 0;
    refresh();
  });
  controls.append(search, order);
  if (header) header.append(controls);
  else shell.append(controls);
  const focus = active || (plan?.origin === "source" && rows.findLast(row => !row.extra)) || rows.at(-1);
  if (focus && !compact) {
    const bar = button("novel-toc-highlight", "", () => {
      if (!isCurrent()) return;
      if (active) locateActive();
      else open(focus, plan, bar);
    });
    bar.append(element("span", "", active ? "读到这里" : "最新章节"),
      element("strong", "", [focus.volume?.label, focus.number, focus.name].filter(Boolean).join(" ")),
      element("span", "", active ? "定位章节" : "查看"));
    shell.append(bar);
  }

  const pageSize = rows.length > 1200 ? 120 : Math.max(rows.length, 1);
  const pager = element("div", "novel-catalog-pagination");
  pager.setAttribute("aria-label", "章节目录分页");
  const previous = button("", "上一页", () => changePage(state.catalogPage - 1));
  const next = button("", "下一页", () => changePage(state.catalogPage + 1));
  const pageInput = element("input");
  pageInput.type = "number";
  pageInput.min = "1";
  pageInput.setAttribute("aria-label", "目录页码");
  const count = element("span");
  function locateActive() {
    search.value = state.catalogQuery = "";
    collapsed.delete(active?.volume);
    changePage(anchorPage());
    const target = list.querySelector("[aria-current]");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  }
  const locate = button("novel-catalog-locate", "当前章节", locateActive);
  locate.hidden = !active || !compact;
  pager.append(previous, pageInput, count, next, locate);
  function anchorPage() {
    return active ? Math.floor((state.catalogDescending ? rows.length - active.ordinal : active.ordinal - 1) / pageSize) : 0;
  }
  if (compact && !search.value) state.catalogPage = anchorPage();
  function changePage(n) {
    state.catalogPage = Number.isSafeInteger(n) ? n : 0;
    refresh();
    if (document.activeElement?.disabled) pageInput.focus({ preventScroll: true });
  }
  pageInput.addEventListener("change", () => changePage(pageInput.valueAsNumber - 1));
  pageInput.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); changePage(pageInput.valueAsNumber - 1); }
  });
  const collapsed = new Set();
  function chapterButton(row) {
    const control = button("novel-chapter-button" + (compact ? " compact" : ""), "", () => {
      if (isCurrent()) open(row, plan, control);
    });
    control.dataset.chapterIndex = String(row.index);
    control.title = [row.number, row.name].filter(Boolean).join(" ");
    if (row === active) {
      control.classList.add("active");
      control.setAttribute("aria-current", "page");
    }
    if (row.number) control.append(element("span", "novel-toc-number", row.number), " ");
    if (row.name) control.append(element("span", "novel-toc-title", row.name));
    if (row.missing) control.append(element("span", "novel-toc-missing", "缺文"));
    return control;
  }

  function refresh() {
    const query = search.value.trim().toLowerCase();
    const chapterQuery = /^(?:第\s*)?(\d+)\s*[章节回]?$/u.exec(query.normalize("NFKC"));
    const number = chapterQuery && Number(chapterQuery[1]);
    const matches = query ? rows.filter(row => {
      if (chapterQuery) {
        if (chapterGroups.has(row.volume) && query.endsWith("章")) {
          return row.volume.label === "第" + chineseOrdinal(number) + "章";
        }
        const label = row.number.normalize("NFKC").replace(/^(?:第|正文|\()\s*|[章节回话篇幕部.、)]$/gu, "").trim();
        return label ? Number(label) === number || label === chineseOrdinal(number) : row.name.includes(query);
      }
      return [row.number, row.name, row.title, row.volume?.label, row.volume?.title]
        .join(" ").toLowerCase().includes(query);
    }) : rows;
    const pages = Math.max(1, Math.ceil(matches.length / pageSize));
    state.catalogPage = Math.min(pages - 1, Math.max(0, state.catalogPage || 0));
    const offset = state.catalogPage * pageSize;
    const end = matches.length - offset;
    const visible = state.catalogDescending ? matches.slice(Math.max(0, end - pageSize), end).reverse()
      : matches.slice(offset, offset + pageSize);
    order.textContent = state.catalogDescending ? "正序" : "倒序";
    order.title = "切换为" + order.textContent;
    pager.hidden = rows.length <= pageSize;
    previous.disabled = state.catalogPage === 0;
    next.disabled = state.catalogPage === pages - 1;
    pageInput.max = String(pages);
    pageInput.value = String(state.catalogPage + 1);
    count.textContent = "/ " + pages + " 页";
    meta.textContent = (compact ? "目录 · " : "") + (query ? "找到 " + matches.length + " 条" : total);
    meta.dataset.total = total;
    const groups = new Map();
    for (const row of visible) {
      if (!groups.has(row.volume)) groups.set(row.volume, []);
      groups.get(row.volume).push(row);
    }
    const fragment = document.createDocumentFragment();
    if (!visible.length) fragment.append(element("div", "novel-catalog-empty", "没有匹配的章节"));
    for (const [volume, group] of groups) {
      const section = element("details", "novel-toc-volume");
      section.open = Boolean(query) || !collapsed.has(volume);
      const summary = element("summary");
      const name = volume ? [volume.label, volume.title].filter(Boolean).join(" ") :
        volumes.size && group.every(row => row.extra) ? "作品相关" : "正文卷";
      const size = volume?.count || rows.filter(row => !row.volume).length;
      const found = query && matches.filter(row => row.volume === volume).length;
      const extraCount = extras.filter(row => row.volume === volume).length;
      const sectionCount = chapterGroups.has(volume) ? size - extraCount : 0;
      summary.append(element("strong", "", name), element("span", "", query ? "匹配 " + found + " 条" : "共 " + entryCount(size, extraCount, sectionCount)));
      const grid = element("div", compact ? "novel-reader-catalog-list" : "novel-catalog-grid");
      for (const row of group) grid.append(chapterButton(row));
      section.append(summary, grid);
      section.addEventListener("toggle", () => {
        if (query || !section.isConnected) return;
        if (section.open) collapsed.delete(volume);
        else collapsed.add(volume);
      });
      fragment.append(section);
    }
    list.replaceChildren(fragment);
  }
  let composing = false;
  const find = () => {
    if (!isCurrent() || search.value === state.catalogQuery) return;
    state.catalogQuery = search.value;
    changePage(0);
  };
  search.addEventListener("compositionstart", () => { composing = true; });
  search.addEventListener("compositionend", () => { composing = false; find(); });
  search.addEventListener("input", e => { if (!composing && !e.isComposing) find(); });
  search.addEventListener("keydown", e => { if (composing || e.isComposing || e.keyCode === 229) e.stopPropagation(); });
  shell.append(pager, list);
  refresh();
  if (compact && active && !search.value) queueMicrotask(() => {
    const target = list.querySelector("[aria-current]");
    const drawer = shell.closest(".novel-reader-drawer-panel");
    if (drawer && target && shell.isConnected) {
      drawer.scrollTop += target.getBoundingClientRect().top - drawer.getBoundingClientRect().top - drawer.clientHeight * 0.4;
    }
  });
  return shell;
}
