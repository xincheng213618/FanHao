import { excludedWorkFilter } from "./work-filter-condition.js";

export const WORK_SCOPE_FILTERS = ["all", "localOnly", "playable", "missingLocal"];
const COMMON_FILTERS = ["favorite", "progress", "vr", "localMarkedA", "hasMagnet"];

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
    button.textContent = excluded ? `排除 ${labels.get(value)}` : labels.get(value);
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
  const quick = allowExclusion ? ["playable", ...COMMON_FILTERS] : COMMON_FILTERS;
  const advanced = options.map(([value]) => value).filter((value) => !scopes.includes(value) && !quick.includes(value));
  root.append(...[...quick, ...advanced].map((value) => chip(value)));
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
