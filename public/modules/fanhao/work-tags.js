// A shared link, the server filter and the loaded-card filter must all
// interpret one tag the same way. Decode only the individual filter value.
const TAG_ALIASES = new Map([
  ["單體作品", "单体作品"], ["單体作品", "单体作品"],
  ["美少女電影", "美少女电影"], ["美少女映画", "美少女电影"],
  ["眼鏡", "眼镜"], ["戀愛", "恋爱"], ["秘書", "秘书"],
  ["蕩婦", "荡妇"], ["苗條", "苗条"], ["淫語", "淫语"],
  ["無碼", "无码"], ["無碼破解", "无码破解"],
  ["无碼", "无码"], ["無码", "无码"], ["无碼破解", "无码破解"], ["無码破解", "无码破解"],
  ["AI去碼", "AI去码"], ["AI 去碼", "AI去码"], ["AI 去码", "AI去码"],
  ["中文字幕", "中文字幕"], ["內嵌字幕", "内嵌字幕"], ["外掛字幕", "外挂字幕"],
  ["顏射", "颜射"], ["絲襪", "丝袜"], ["連褲襪", "连裤袜"],
  ["亂倫", "乱伦"], ["高畫質", "高画质"], ["高清畫質", "高清画质"],
  ["長腿", "长腿"], ["巨臀", "巨臀"], ["國產", "国产"],
  ["女優", "女优"], ["熟女", "熟女"], ["童顏", "童颜"]
]);

export function canonicalTag(value) {
  const text = typeof value === "string" ? value.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
  if (!text) return "";
  const ai = text.replace(/^ai\s*/i, "AI");
  if (/^(?:OL|VR|SM|JK)$/i.test(text)) return text.toUpperCase();
  return TAG_ALIASES.get(ai) || TAG_ALIASES.get(text) || text;
}

export function tagFilterName(filter) {
  if (typeof filter !== "string" || !filter.startsWith("tag:")) return null;
  try { return canonicalTag(decodeURIComponent(filter.slice(4))) || null; }
  catch { return null; }
}

function includesTag(tags, key, spellings) {
  if (!key || !Array.isArray(tags)) return false;
  for (const tag of tags) {
    let normalized = spellings?.get(tag);
    if (normalized === undefined) {
      normalized = canonicalTag(tag).toLowerCase();
      spellings?.set(tag, normalized);
    }
    if (normalized === key) return true;
  }
  return false;
}

export function matchesWorkTagFilter(tags, filter) {
  if (typeof filter !== "string" || !filter.startsWith("tag:")) return null;
  return includesTag(tags, tagFilterName(filter)?.toLowerCase());
}

// Prepare the requested names once and normalize each distinct spelling
// once per pass. No catalogue or account data survives in a global cache.
export function prepareWorkTagFilters(filters) {
  let names;
  for (const filter of filters) {
    if (!filter.startsWith("tag:")) continue;
    names ??= new Map();
    names.set(filter, tagFilterName(filter)?.toLowerCase());
  }
  if (!names) return matchesWorkTagFilter;
  const spellings = new Map();
  return (tags, filter) => names.has(filter)
    ? includesTag(tags, names.get(filter), spellings)
    : matchesWorkTagFilter(tags, filter);
}

export function createWorkTagCounter() {
  const counts = new Map();
  const spellings = new Map();
  let row = 0;

  function add(tags) {
    if (!Array.isArray(tags)) return;
    row++;
    for (const value of tags) {
      let entry = spellings.get(value);
      if (!entry) {
        const name = canonicalTag(value);
        if (!name) continue;
        const key = name.toLowerCase();
        entry = counts.get(key);
        if (!entry) {
          entry = { name, count: 0, lastRow: 0 };
          counts.set(key, entry);
        }
        spellings.set(value, entry);
      }
      // Count a work once even when it contains multiple spellings.
      if (entry.lastRow === row) continue;
      entry.lastRow = row;
      entry.count++;
    }
  }

  function result() {
    return Array.from(counts.values(), ({ name, count }) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
  }

  return { add, result };
}
