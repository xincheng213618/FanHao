import { baseWorkFilter, excludedWorkFilter } from "./work-filter-condition.js";
import { createJasnaCounter, jasnaFilterLabel, matchesJasna } from "./jasna.js";
import { canonicalTag, createWorkTagCounter, matchesWorkTagFilter, tagFilterName } from "./work-tags.js";

export { tagFilterName };

const VERSION_FILTERS = [
  ["uncensored", "无码"],
  ["uncensoredAi", "无码破解"],
  ["subtitled", "中字"],
  ["ltx", "LTX"],
  ["ltxLocal", "LTX 本地"]
];
const QUALITY_FILTERS = [["quality4k", "4K"], ["quality1080p", "1080p"], ["quality720p", "720p"]];
const FORMAT_FILTERS = [["formatMp4", "MP4"], ["formatMkv", "MKV"], ["formatWmv", "WMV"]];
export const EDITION_FILTERS = [...VERSION_FILTERS, ...QUALITY_FILTERS, ...FORMAT_FILTERS];
export const QUICK_EDITION_FILTERS = ["quality4k", "ltx"];
const CLASSIFICATION_FILTERS = new Map([["all", ""], ["ltx", "ltx"], ["ltx-local", "ltxLocal"],
  ...[...QUALITY_FILTERS, ...FORMAT_FILTERS].map(([filter, label]) => [label.toLowerCase(), filter])]);

const editionLabels = new Map(EDITION_FILTERS);

export function classificationQuery(key, query = "") {
  const normalized = String(key || "").toLowerCase();
  return CLASSIFICATION_FILTERS.has(normalized) ? `class:${normalized}${query ? ` ${query}` : ""}` : "";
}

export function parseClassificationQuery(value) {
  const match = /^class:(\S+)(?:\s+([\s\S]+))?$/i.exec(String(value || "").trim());
  const key = match?.[1].toLowerCase();
  return CLASSIFICATION_FILTERS.has(key) ? { key, filter: CLASSIFICATION_FILTERS.get(key), query: match[2] || "" } : null;
}

export function tagFilterValue(name) {
  return `tag:${encodeURIComponent(String(name || "").trim())}`;
}

export function traitFilterLabel(filter) {
  return editionLabels.get(filter) || jasnaFilterLabel(filter) || tagFilterName(filter);
}

export function workMatchesTraitFilter(work, filter, matchTags = matchesWorkTagFilter, matchJasna = matchesJasna) {
  if (jasnaFilterLabel(filter)) return matchJasna(work?.traits?.jasna, filter);
  if (filter === "ltx") return Boolean(work?.traits?.flags?.ltx || work?.traits?.flags?.ltxLocal);
  if (editionLabels.has(filter)) return work?.traits?.flags?.[filter] === true;
  return String(filter).startsWith("tag:") ? matchTags(work?.traits?.tags, filter) : null;
}

export function loadedTraitFacets(works = []) {
  const tags = createWorkTagCounter();
  const jasna = createJasnaCounter();
  const editions = new Map();
  for (const work of works) {
    tags.add(work?.traits?.tags);
    jasna.add(work?.traits?.jasna);
    for (const [key] of EDITION_FILTERS) {
      if (workMatchesTraitFilter(work, key)) editions.set(key, (editions.get(key) || 0) + 1);
    }
  }
  return {
    total: works.length,
    tags: tags.result(),
    ...jasna.result(),
    editions: EDITION_FILTERS.filter(([key]) => editions.has(key))
      .map(([key, name]) => ({ key, name, count: editions.get(key) }))
  };
}

export function createBrowseTraitControls({ facets, filters = [], toggle, loadedOnly = false, showResultTotal = true, allowExclusion = false }) {
  const tags = new Map();
  for (const item of facets?.tags || []) {
    const name = canonicalTag(item.name);
    if (!name) continue;
    const key = name.toLowerCase();
    const tag = tags.get(key) || { name, value: tagFilterValue(name), count: 0 };
    tag.count += Number(item.count) || 0;
    tags.set(key, tag);
  }
  const editions = new Map((facets?.editions || []).filter((item) => editionLabels.has(item.key)).map((item) => [item.key, item]));
  const jasna = new Map((facets?.jasna || []).map(item => [item.key, { ...item, value: item.key }]));
  // Both surfaces keep the shared controls available when their count is zero.
  for (const filter of [...QUICK_EDITION_FILTERS, ...filters.map(baseWorkFilter)]) {
    const name = tagFilterName(filter);
    // Preserve the actual URL token for toggle/removal even when the facet
    // label was normalized or came from a different spelling.
    if (name) {
      const key = name.toLowerCase();
      tags.set(key, { ...(tags.get(key) || { name, count: 0 }), value: filter });
    }
    if (editionLabels.has(filter) && !editions.has(filter)) editions.set(filter, { key: filter, count: 0 });
    const parameter = jasnaFilterLabel(filter);
    if (parameter && !jasna.has(filter)) jasna.set(filter, { name: parameter, value: filter, count: 0 });
  }
  const root = document.createElement("section");
  root.className = "browse-traits";
  root.setAttribute("aria-label", "标签与版本筛选");
  if (showResultTotal || loadedOnly || allowExclusion) {
    const note = document.createElement("div");
    note.className = "browse-traits-note";
    const total = Math.max(0, Number(facets?.total) || 0).toLocaleString("zh-CN");
    note.textContent = showResultTotal
      ? `${loadedOnly ? "仅统计已加载的" : "当前结果"} ${total} 部 · 多个条件同时满足`
      : loadedOnly ? "筛选项仅统计已加载的作品" : "点击筛选项依次切换：包含 → 排除 → 不限";
    root.append(note);
  }

  function addRow(label, values) {
    if (!values.length) return;
    const row = document.createElement("div");
    row.className = "browse-trait-row";
    const heading = document.createElement("span");
    heading.className = "browse-trait-heading";
    heading.textContent = label;
    const list = document.createElement("div");
    list.className = "browse-trait-scroll";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", label);
    for (const { value, name, count } of values) {
      const excluded = filters.includes(excludedWorkFilter(value));
      const active = filters.includes(value);
      const button = document.createElement("button");
      button.type = "button";
      button.className = `browse-trait-chip${excluded ? " excluded" : active ? " active" : ""}`;
      button.dataset.workFilter = value;
      button.setAttribute("aria-pressed", String(active || excluded));
      const caption = document.createElement("span");
      caption.textContent = excluded ? `排除 ${name}` : name;
      button.append(caption);
      if (!excluded) {
        const number = document.createElement("span");
        number.className = "browse-trait-count";
        number.textContent = Math.max(0, Number(count) || 0).toLocaleString("zh-CN");
        number.setAttribute("aria-hidden", "true");
        button.setAttribute("aria-label", `${name}，${number.textContent} 部`);
        button.append(number);
      }
      button.addEventListener("click", () => toggle(value));
      list.append(button);
    }
    row.append(heading, list);
    root.append(row);
  }
  for (const [label, options] of [["版本", VERSION_FILTERS], ["分辨率", QUALITY_FILTERS], ["格式", FORMAT_FILTERS]]) {
    addRow(label, options.filter(([key]) => editions.has(key))
      .map(([key, name]) => ({ ...editions.get(key), name, value: key })));
  }
  addRow("LTX 参数", [...jasna.values()]);
  addRow("内容标签", [...tags.values()]);
  return root;
}
