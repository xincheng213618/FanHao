import { excludedWorkFilter } from "./work-filter-condition.js";

export const WORK_SCOPE_FILTERS = ["all", "localOnly", "playable", "missingLocal"];
const filterGlyphs = { quality4k: "4K", ltx: "LTX", vr: "VR", localMarkedA: "A" };
const filterIconPaths = {
  playable: "M9 6l10 6-10 6zM5 5v14",
  favorite: "M20.8 8.6c0 4.4-8.8 10-8.8 10s-8.8-5.6-8.8-10a4.6 4.6 0 0 1 8.8-1.9 4.6 4.6 0 0 1 8.8 1.9z",
  progress: "M20.5 10a8.7 8.7 0 1 0-7.2 10.6M12 7.5v5l3.2 2M18.5 14.8v6.4l5-3.2z",
  hasMagnet: "M4.5 4.5h5V13a2.5 2.5 0 0 0 5 0V4.5h5V13a7.5 7.5 0 0 1-15 0zM4.5 8.5h5m5 0h5",
  info: "M6 3.5h8l4 4v13H6zM14 3.5v4h4M9.5 12h5m-5 4h5",
  rated: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z",
  highRating: "m4 17 6-6 4 4 6-7m-5 0h5v5",
  missingCover: "M3.5 5.5h17v13h-17zM4 18l4.5-5 3 3 2.5-2.5M4 3l16 18m-4-11h.01"
};

function createFilterIcon(value) {
  const symbol = document.createElement("span");
  symbol.className = "browse-filter-icon";
  symbol.setAttribute("aria-hidden", "true");
  if (filterGlyphs[value]) {
    symbol.dataset.glyph = filterGlyphs[value];
  } else {
    const namespace = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(namespace, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS(namespace, "path");
    path.setAttribute("d", filterIconPaths[value]);
    icon.append(path);
    symbol.append(icon);
  }
  return symbol;
}

export function nextBrowseFilters(filters, value, allowExclusion = false) {
  const scopes = allowExclusion ? WORK_SCOPE_FILTERS.filter((scope) => scope !== "playable") : WORK_SCOPE_FILTERS;
  if (scopes.includes(value)) {
    const next = filters.filter((filter) => !scopes.includes(filter));
    return value === "all" ? next : [...next, value];
  }
  const exclusion = excludedWorkFilter(value);
  if (filters.includes(exclusion)) return filters.filter((filter) => filter !== exclusion);
  if (!filters.includes(value)) return [...filters, value];
  return allowExclusion
    ? filters.map((filter) => filter === value ? exclusion : filter)
    : filters.filter((filter) => filter !== value);
}

export function createBrowseFilterControls({ options, filters, includeMissing, toggle, clear, allowExclusion = false }) {
  const root = document.createElement("div");
  root.className = "browse-filter-controls stat-filter-list";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "作品筛选");
  const labels = new Map(options);
  const scopes = WORK_SCOPE_FILTERS.filter((value) => labels.has(value) && (!allowExclusion || value !== "playable"));
  const selectedScope = scopes.find((value) => filters.includes(value))
    || (includeMissing ? "all" : "localOnly");
  function chip(value, scope = false) {
    const excluded = !scope && filters.includes(excludedWorkFilter(value));
    const active = scope ? selectedScope === value : filters.includes(value);
    const button = document.createElement("button");
    button.type = "button";
    button.className = `stat-filter-chip${excluded ? " excluded" : active ? " active" : ""}`;
    const label = excluded ? `排除 ${labels.get(value)}` : labels.get(value);
    if (scope || !(filterGlyphs[value] || filterIconPaths[value])) {
      button.textContent = label;
    } else {
      const caption = document.createElement("span");
      caption.className = "browse-filter-caption";
      caption.textContent = button.dataset.tip = label;
      button.append(createFilterIcon(value), caption);
    }
    button.dataset.workFilter = value;
    button.setAttribute("aria-pressed", String(active || excluded));
    button.addEventListener("click", () => toggle(value));
    return button;
  }
  function row(label, values, scope = false) {
    const group = document.createElement("div");
    group.className = scope ? "browse-filter-scopes" : "browse-filter-extras";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    group.append(...values.map((value) => chip(value, scope)));
    return group;
  }
  root.append(row("作品范围", scopes, true));
  const extras = options.map(([value]) => value).filter((value) => !scopes.includes(value));
  if (extras.length) root.append(row("快捷条件", extras));
  if (filters.length) {
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "browse-filter-reset";
    reset.textContent = "清除筛选";
    reset.addEventListener("click", clear);
    root.append(reset);
  }
  return root;
}
