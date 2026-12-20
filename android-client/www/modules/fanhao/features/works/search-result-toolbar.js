import { BROWSE_SORTS, browseFilterLabel, browseSettings, isDenseGrid, setDenseGrid } from "../../../../js/work-browse.js?v=assets-afc67189f320";
import { openFanhaoSheet } from "../../sheet.js?v=assets-afc67189f320";
import { openBrowseFilters } from "./browse-filter-sheet.js?v=assets-afc67189f320";

export function mountSearchResultToolbar({ container, view, params, showView, defaultSort, results }) {
  const settings = browseSettings(view, params, defaultSort);
  const selected = settings.filter === "all" ? [] : settings.filter.split(",");
  const change = (changes) => {
    if (!toolbar.isConnected) return;
    if (changes.sort) settings.saveSort(changes.sort);
    showView(view, { ...params, sort: settings.sort, ...changes }, { skipHistory: true, replaceHistory: true });
  };
  const toolbar = createSearchResultToolbar({
    sortMode: settings.sort, sortOptions: BROWSE_SORTS,
    onSortChange: sort => { if (sort !== settings.sort) change({ sort }); },
    selected, dense: isDenseGrid(),
    onLayoutChange(dense) {
      setDenseGrid(dense);
      const grid = results.querySelector(".work-list.cover-grid");
      if (!grid) return;
      // Use the card in view, since preserving scrollY alone jumps dozens of works.
      const rect = grid.getBoundingClientRect();
      const center = window.innerHeight / 2;
      const card = rect.top < 0 && [0, -20, 20].map(dy =>
        document.elementFromPoint(rect.left + rect.width * 0.2, center + dy)?.closest(".work-card")
      ).find(node => node && grid.contains(node));
      const before = card && card.getBoundingClientRect();
      grid.classList.toggle("is-dense", dense);
      if (before) {
        const after = card.getBoundingClientRect();
        const fraction = (center - before.top) / before.height;
        window.scrollBy({ top: after.top + after.height * fraction - center, behavior: "instant" });
      }
    },
    onOpenFilters(trigger) {
      openBrowseFilters({ trigger, selected, search: view === "search", apply: filter => change({ filter }) });
    }
  });
  container.append(toolbar);
  if (selected.length) {
    const chips = document.createElement("div");
    chips.className = "fanhao-active-filters";
    for (const filter of selected) {
      const label = browseFilterLabel(filter);
      const chip = toolbarButton("移除" + label, () => change({ filter: selected.filter(key => key !== filter).join(",") }));
      chip.textContent = label + " ×";
      if (filter.startsWith("not:")) chip.classList.add("excluded");
      chips.append(chip);
    }
    if (selected.length > 1) {
      const clear = toolbarButton("清空筛选", () => change({ filter: "" }));
      clear.textContent = "清空";
      chips.prepend(clear);
    }
    container.append(chips);
  }
  return settings;
}

export function createSearchResultToolbar(options = {}) {
  const { sortMode, sortOptions = [], selected = [] } = options;
  const toolbar = document.createElement("nav");
  toolbar.className = "fanhao-search-result-toolbar";
  toolbar.setAttribute("aria-label", "作品筛选和排序");
  const active = sortOptions.find(option => option.value === sortMode);
  let quickActive = false;
  for (const [label, desc, asc] of [["热度", "popularityDesc"], ["发行", "releaseDesc", "releaseAsc"], ["评分", "ratingDesc", "ratingAsc"]]) {
    if (!sortOptions.some(option => option.value === desc)) continue;
    const checked = sortMode === desc || Boolean(asc && sortMode === asc);
    quickActive ||= checked;
    const next = asc && sortMode === desc ? asc : desc;
    const button = toolbarButton(sortOptions.find(option => option.value === next).label, () => options.onSortChange?.(next));
    button.textContent = checked && asc ? active.short : label;
    button.setAttribute("aria-pressed", String(checked));
    if (checked) button.setAttribute("aria-description", "当前" + active.label);
    toolbar.append(button);
  }
  const more = toolbarButton("排序，当前" + active?.label, (trigger) => {
    const sheet = openFanhaoSheet({
      trigger, title: "作品排序", value: sortMode,
      options: sortOptions.map(option => ({ ...option, select: () => options.onSortChange?.(option.value) }))
    });
    sheet.panel.classList.add("fanhao-browse-sorts");
  });
  more.className = "fanhao-more-sorts";
  more.setAttribute("aria-haspopup", "dialog");
  more.setAttribute("aria-pressed", String(!quickActive));
  more.textContent = quickActive ? "更多" : active?.short || "排序";
  toolbar.append(more);
  const filter = toolbarButton("筛选，" + (selected.length ? "已选" + selected.length + "项" : "全部"), options.onOpenFilters);
  filter.className = "fanhao-browse-filter";
  filter.setAttribute("aria-haspopup", "dialog");
  filter.setAttribute("aria-pressed", String(Boolean(selected.length)));
  filter.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8v5l-4 2v-7z"/></svg>';
  const filterLabel = document.createElement("span");
  filterLabel.textContent = selected.length ? String(selected.length) : "筛选";
  filter.append(filterLabel);
  toolbar.append(filter);
  let dense = options.dense;
  const layout = toolbarButton("", () => {
    dense = !dense;
    options.onLayoutChange?.(dense);
    updateLayout();
  });
  function updateLayout() {
    layout.setAttribute("aria-label", dense ? "切换为两列" : "切换为三列");
    layout.innerHTML = dense
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h18v18H3zM9 3v18m6-18v18M3 9h18M3 15h18"/></svg>';
  }
  layout.className = "fanhao-grid-switch";
  updateLayout();
  toolbar.append(layout);
  return toolbar;
}

function toolbarButton(label, open) {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.addEventListener("click", () => { if (document.body.contains(button)) open?.(button); });
  return button;
}
