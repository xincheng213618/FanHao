// Only these two feeds use server ordering. Other lists also sort offline.
export const BROWSE_SORTS = [
  ["popularityDesc", "热度最高", "热度"], ["updated", "最近更新", "更新"],
  ["codeAsc", "番号升序", "番号↑"], ["codeDesc", "番号降序", "番号↓"],
  ["releaseDesc", "发行最新", "发行↓"], ["releaseAsc", "发行最早", "发行↑"],
  ["ratingDesc", "评分最高", "评分↓"], ["ratingAsc", "评分最低", "评分↑"],
  ["durationDesc", "时长最长", "时长↓"], ["durationAsc", "时长最短", "时长↑"],
  ["sizeDesc", "文件最大", "大小↓"], ["sizeAsc", "文件最小", "大小↑"],
  ["ratingCountDesc", "评价人数最多", "评价数"], ["progress", "最近观看", "观看"],
  ["title", "标题顺序", "标题"], ["videos", "视频数最多", "视频数"]
].map(([value, label, short]) => ({ value, label, short }));

export const BROWSE_FILTERS = [
  ["观看与收藏", { playable: "可播", favorite: "收藏", progress: "在看", localMarkedA: "A 标记", localOnly: "本地", missingLocal: "未下载" }],
  ["版本与画质", { ltx: "LTX", ltxLocal: "本机 LTX", vr: "VR", quality4k: "4K", quality1080p: "1080p", quality720p: "720p",
    subtitled: "中字", uncensored: "无码", uncensoredAi: "无码破解" }],
  ["资料与格式", { rated: "有评分", highRating: "高分", info: "有资料", hasMagnet: "有磁链", missingCover: "无封面",
    formatMp4: "MP4", formatMkv: "MKV", formatWmv: "WMV" }]
];
const filterLabels = new Map(BROWSE_FILTERS.flatMap(([, entries]) => Object.entries(entries)));

export function normalizeBrowseSort(value) {
  if (value === "size") return "sizeDesc";
  return BROWSE_SORTS.some(option => option.value === value) ? value : "";
}

export function normalizeBrowseFilter(value) {
  const filters = new Map();
  for (const item of String(value || "").split(",")) {
    const key = item.trim();
    const base = key.replace(/^not:/, "");
    if (filterLabels.has(base)) filters.set(base, key);
  }
  return [...filters.values()].join(",");
}

export function cycleBrowseFilter(filters, key) {
  if (filters.delete(key)) {
    filters.add("not:" + key);
  } else if (!filters.delete("not:" + key)) {
    filters.add(key);
  }
  if (key === "localOnly" || key === "missingLocal") {
    const opposite = key === "localOnly" ? "missingLocal" : "localOnly";
    filters.delete(opposite);
    filters.delete("not:" + opposite);
  }
  if (filters.has("playable") && (filters.has("missingLocal") || filters.has("not:localOnly"))) {
    if (key === "playable") {
      filters.delete("missingLocal");
      filters.delete("not:localOnly");
    } else filters.delete("playable");
  }
}

export function browseFilterLabel(key) {
  return key.startsWith("not:") ? "排除" + filterLabels.get(key.slice(4)) : filterLabels.get(key);
}

const densityKey = "fanhao.android.denseCovers";
export function isDenseGrid() {
  try { return localStorage.getItem(densityKey) === "1"; } catch { return false; }
}

export function setDenseGrid(dense) {
  try { localStorage.setItem(densityKey, dense ? "1" : "0"); } catch {}
}

export function browseSettings(view, params, defaultSort = "updated") {
  const search = view === "search";
  const storageKey = `fanhao.android.sort.${view}.${params.category || "censored"}`;
  let saved;
  try { saved = localStorage.getItem(storageKey); } catch {}
  const sort = normalizeBrowseSort(params.sort) || normalizeBrowseSort(saved)
    || (search ? "popularityDesc" : normalizeBrowseSort(defaultSort) || "updated");
  const filter = normalizeBrowseFilter(params.filter) || "all";
  return {
    sort, filter,
    saveSort(value) {
      try { localStorage.setItem(storageKey, value); } catch {}
    }
  };
}
