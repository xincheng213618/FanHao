import { nextBrowseFilters } from "../browse-filters.js";
import { excludedWorkFilter } from "../work-filter-condition.js";

const criteria = ["video", "uhd", "marked", "a", "ltx-local", "remote-larger"];
const legacyFilters = new Map([
  ["all", []],
  ["present", ["video"]],
  ["missing", ["not:video"]],
  ["non4k", ["video", "not:uhd"]],
  ["marked", ["marked"]],
  ["ltx-local", ["ltx-local"]],
  ["remote-larger", ["remote-larger"]],
  ["unmarked", ["video", "not:marked"]],
  ["unmarked-4k", ["video", "uhd", "not:marked"]],
  ["unmarked-non4k", ["video", "not:uhd", "not:marked"]]
]);
const legacyValues = new Map([...legacyFilters].map(([value, filters]) => [filters.join(","), value]));

function orderedLocalFilters(filters) {
  return criteria.flatMap((key) => {
    const excluded = excludedWorkFilter(key);
    if (filters.includes(excluded)) return [excluded];
    return filters.includes(key) ? [key] : [];
  });
}

export function decodeLocalFilters(value) {
  return legacyFilters.get(value) ?? orderedLocalFilters(value.split(","));
}

export function encodeLocalFilters(filters) {
  const key = orderedLocalFilters(filters).join(",");
  return legacyValues.get(key) ?? key;
}

export function installLocalFilterControls(group, { clmSource, createIcon, onChange }) {
  const buttons = [...group.querySelectorAll("button[data-local-filter]")];
  const labels = buttons.map((button) => button.dataset.localFilter === "remote-larger" && clmSource
    ? "远端种子体积大于本地" : button.getAttribute("aria-label"));
  let filters = [];

  function render(next) {
    filters = next;
    buttons.forEach((button, index) => {
      const { localFilter: key } = button.dataset;
      const included = key === "all" ? filters.length === 0 : filters.includes(key);
      const excluded = filters.includes(excludedWorkFilter(key));
      const label = excluded ? `排除 ${labels[index]}` : labels[index];
      button.dataset.mode = included ? "include" : excluded ? "exclude" : "neutral";
      button.setAttribute("aria-pressed", String(included || excluded));
      button.setAttribute("aria-label", label);
      button.dataset.tip = key === "all" ? "全部 · 清除本地状态筛选"
        : included ? `包含 ${label} · 再按排除` : excluded ? `${label} · 再按不限` : label;
    });
  }

  for (const button of buttons) {
    const key = button.dataset.localFilter;
    const glyph = button.firstElementChild;
    if (glyph.dataset.icon) glyph.append(createIcon(glyph.dataset.icon));
    button.addEventListener("click", () => {
      if (key === "all" && !filters.length) return;
      onChange(key === "all" ? [] : nextBrowseFilters(filters, key, true));
    });
  }
  return render;
}
