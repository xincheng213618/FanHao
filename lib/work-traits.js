import { isSubtitleFile, matchSubtitleCandidates } from "./subtitles.js";
import { LOCAL_LTX_MARKER } from "./local-ltx.js";
import { createJasnaCounter, jasnaFilterLabel, jasnaProfile, matchesJasna } from "../public/modules/fanhao/jasna.js";
import { parseVideoMarkerStem } from "./video-marker-name.js";
import { canonicalTag, createWorkTagCounter, matchesWorkTagFilter } from "../public/modules/fanhao/work-tags.js";
export { prepareWorkTagFilters } from "../public/modules/fanhao/work-tags.js";

// Content labels describe a release; editions describe evidence about a copy.
// These projections deliberately do not infer anything from a synopsis or a
// parent directory, and do not claim to have inspected the video itself.
const EDITIONS = [
  { key: "uncensoredAi", label: "无码破解" },
  { key: "uncensored", label: "无码" },
  { key: "subtitled", label: "中字" },
  { key: "ltx", label: "LTX" },
  { key: "ltxLocal", label: "LTX 本地" },
  { key: "quality4k", label: "4K" },
  { key: "quality1080p", label: "1080p" },
  { key: "quality720p", label: "720p" },
  { key: "formatMp4", label: "MP4" },
  { key: "formatMkv", label: "MKV" },
  { key: "formatWmv", label: "WMV" }
];
const EDITION_KEYS = new Set(EDITIONS.map(({ key }) => key));
const EDITION_LABELS = new Map(EDITIONS.map(({ key, label }) => [key, label]));
const EMPTY_EDITION_FLAGS = Object.freeze(Object.fromEntries(EDITIONS.map(({ key }) => [key, false])));
const MEDIA_CLASSIFICATIONS = new Map([
  ["ltx", "ltx"], ["ltx-local", "ltxLocal"], ["ltx 本地", "ltxLocal"],
  ["4k", "quality4k"], ["2160p", "quality4k"],
  ["1080p", "quality1080p"], ["1080", "quality1080p"], ["720p", "quality720p"], ["720", "quality720p"],
  ["mp4", "formatMp4"], ["mkv", "formatMkv"], ["wmv", "formatWmv"]
]);
const FORMATS = new Map([["mp4", "formatMp4"], ["mkv", "formatMkv"], ["wmv", "formatWmv"]]);
const NOISE_LABEL = /(?:磁[链鏈]|magnet|可播放|可在线|可在線|在线观看|在線觀看|在线[观觀]看|線上看|线上看|可下载|可下載|有字幕|含字幕|has[_ -]?(?:magnet|subtitles)|streamable)/i;
const MEDIA_EXTENSION = /\.(?:mp4|mkv|avi|mov|wmv|m4v|ts|m2ts|webm|flv|mpg|mpeg|vob|iso)$/i;
const TOKEN_BOUNDARY = "[^\\p{L}\\p{N}]";
const LOCAL_CODE = /(?:^|[^A-Z0-9])(?:FC2[-_. ]*(?:PPV[-_. ]*)?\d{4,9}|[A-Z]{2,12}[-_. ]?\d{2,8}|\d{6}[-_]\d{2,4}|N\d{4})(?=(?:UC|UN|U|CH|C|SUB)?(?:$|[^A-Z0-9]))/i;
const SHORT_EDITION_SUFFIX = /^(?:[-_.\s()[\]{}@]|UC|UN|U|CH|C|SUB|4K|2160P|1080P|720P|H\.?26[45]|X26[45]|HEVC|AVC|AAC|HDR10?|UHD|HD|CD\d+|PART\d+)*$/i;
const SUPPLIER = /(?:^|[^A-Z0-9])(?:HEYZO|TOKYO[-_. ]?HOT|CARIBBEANCOM(?:PR)?|1PONDO|10MUSUME|PACOPACOMAMA)(?=$|[^A-Z0-9])|(?:^|[\s[（(【])東京熱(?:$|[\s\]）)】])/i;
const VR_MEDIA_MARKER = /^V:[\\/]|\bVR\b|\b(?:(?:3D)?[A-Z]{1,10}VR|VR[A-Z]{1,10}|URVRSP|AQULA|AQUCO|CAFR|AQUBE|CACA|CAPI|CBIKMV|GOPJ|SSR|FSVSS|AQUMAM)[-_. ]?\d{2,}|(?:180|360)°/i;

function tagValues(value, atomic = false) {
  if (Array.isArray(value)) return value.flatMap((item) => tagValues(item, true));
  if (value && typeof value === "object") return tagValues(value.name ?? value.label ?? "", true);
  if (typeof value !== "string") return [];
  const text = value.trim();
  if (!text) return [];
  if (!atomic && text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return tagValues(parsed);
    } catch { /* A label beginning with [ remains an ordinary label. */ }
  }
  return atomic ? [text] : text.split(/[,，、;；|\r\n]+/u);
}

function basename(value) {
  if (typeof value !== "string") return "";
  if (!/[\\/]/.test(value)) return value;
  return value.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";
}

function tokenPattern(pattern, flags = "iu") {
  return new RegExp(`(?:^|${TOKEN_BOUNDARY})(?:${pattern})(?=$|${TOKEN_BOUNDARY})`, flags);
}

function shortEditionPattern(pattern) {
  // Only matchAll uses the global expression. Each iterator has its own cursor.
  return { suffix: tokenPattern(pattern), all: tokenPattern(pattern, "giu") };
}

const LTX_TOKEN = tokenPattern("LTXC?|LTX(?:RESTORED|模型破解)");
const AI_TOKEN = tokenPattern("(?:无码|無碼)[-_ .]*破解|AI[-_ .]*去[码碼]|AI[-_ .]*UNCENSORED|破解");
const UNCENSORED_TOKEN = tokenPattern("无码|無碼|UNCENSORED|UNCEN");
const SUBTITLE_TOKEN = tokenPattern("中字|中文字幕|LTXC");
const SHORT_UNCENSORED = shortEditionPattern("UC|UN|U");
const SHORT_SUBTITLE = shortEditionPattern("CH|C|SUB");
const COMBINED_UC = shortEditionPattern("UC");
const TOKEN_1080P = tokenPattern("1080P");
const TOKEN_720P = tokenPattern("720P");

function shortEditionMatch(stem, suffix, pattern, allowGlued = true) {
  if (suffix !== null) {
    return suffix !== "" && pattern.suffix.test(allowGlued ? suffix : suffix.replace(/^[A-Z]+/i, ""));
  }
  if (!pattern.suffix.test(stem)) return false;
  for (const match of stem.matchAll(pattern.all)) {
    if (SHORT_EDITION_SUFFIX.test(stem.slice(match.index + match[0].length))) return true;
  }
  return false;
}

function quality4kName(stem) {
  const pattern = /(?:^|[^A-Z0-9])(4K|2160P)(?=$|[^A-Z0-9])/gi;
  let match;
  while ((match = pattern.exec(stem))) {
    const tokenIndex = match.index + match[0].length - match[1].length;
    if (/^2160P$/i.test(match[1]) && /(?:^|[^A-Z0-9])[A-Z]{2,12}-$/i.test(stem.slice(0, tokenIndex))) continue;
    if (/^4K$/i.test(match[1]) && /^-\d/.test(stem.slice(tokenIndex + match[1].length))) continue;
    return true;
  }
  return false;
}

function resolutionFromName(stem) {
  if (quality4kName(stem)) return "quality4k";
  if (TOKEN_1080P.test(stem)) return "quality1080p";
  if (TOKEN_720P.test(stem)) return "quality720p";
  return "";
}

function resolutionFromSize(width, height) {
  const long = Math.max(width, height), short = Math.min(width, height);
  if (long >= 3840 && long <= 4096 && short >= 1400) return "quality4k";
  if (short === 1080 || (long === 1920 && short >= 720 && short < 1080)) return "quality1080p";
  if (short === 720 || (long === 1280 && short >= 480 && short < 720)) return "quality720p";
  return "";
}

function measuredVideo(video) {
  return Number.isSafeInteger(video?.width) && video.width > 0
    && Number.isSafeInteger(video?.height) && video.height > 0;
}

export function isVrMediaWork(work, videos) {
  return [work.relativePath, work.title, work.directoryName, work.code, work.infoSummary?.code].some((value) => VR_MEDIA_MARKER.test(value || ""))
    || videos.some((video) => [video?.name, video?.relativePath, video?.path].some((value) => VR_MEDIA_MARKER.test(value || "")));
}

export function isWorkTraitFilter(value) {
  return EDITION_KEYS.has(value) || String(value).startsWith("tag:") || Boolean(jasnaFilterLabel(value));
}

export function mediaClassificationSearch(value, { nested = false } = {}) {
  const input = String(value || "").trim();
  const scoped = /^class:(\S+)(?:\s+([\s\S]+))?$/i.exec(input);
  const token = (scoped?.[1] || input).normalize("NFKC").toLowerCase().replace(/^\./, "");
  // A bare top-level number stays a text search (code numbers such as 720); "class:720" and
  // "class:ltx 720" still select the quality.
  if (!scoped && !nested && /^\d+$/.test(token)) return null;
  if (scoped && token === "all") return { key: "all", query: scoped[2]?.trim() || "" };
  const key = MEDIA_CLASSIFICATIONS.get(token);
  return key ? { key, query: scoped?.[2]?.trim() || "" } : null;
}

function nativeCode(value) {
  return /^(?:HEYZO[-_. ]?\d{2,5}|N\d{4})$/i.test(String(value || "").trim());
}

function localNativeCode(stem) {
  return /(?:^|[^A-Z0-9])(?:HEYZO[-_. ]?\d{2,5}|N\d{4})(?=(?:UC|UN|U|CH|C|SUB)?(?:$|[^A-Z0-9]))/i.test(stem);
}

function editionForTag(tag) {
  if (/^(?:无码破解|AI去码|AI[- ]?UNCENSORED|破解)$/i.test(tag)) return "uncensoredAi";
  if (/^(?:无码|UNCENSORED|UNCEN)$/i.test(tag)) return "uncensored";
  if (/^(?:中文字幕|中字|内嵌字幕|外挂字幕)$/i.test(tag)) return "subtitled";
  if (/^(?:4K|2160P)$/i.test(tag)) return "quality4k";
  return "";
}

function indexedSidecars(work, videos) {
  const subtitles = videos.length && !work.missingLocal
    ? (work.infos || []).filter((file) => isSubtitleFile(file.name || file.path))
    : [];
  let hasSidecar = false;
  if (subtitles.length) {
    for (const video of videos) {
      for (const item of matchSubtitleCandidates(video, videos, subtitles)) {
        if (item.match === "manual") continue;
        if (item.language.startsWith("zh-")) return { hasSidecar: true, chineseSidecar: item.file };
        hasSidecar = true;
      }
    }
  }
  return { hasSidecar, chineseSidecar: null };
}

export function deriveWorkTraits(work = {}, metadata = {}) {
  work = work || {};
  metadata = metadata || {};
  const summary = work.infoSummary || {};
  const videos = Array.isArray(work.videos) ? work.videos : [];
  let tags;
  let evidence;
  const independentU = metadata.local_edition === "ltx" && !work.missingLocal
    ? new Map([["uncensored", new Set()], ["uncensoredAi", new Set()]]) : null;
  const add = (key, text, separateCopy = false) => {
    evidence ??= new Map();
    if (!evidence.has(key)) evidence.set(key, new Set());
    evidence.get(key).add(text);
    if (separateCopy) independentU?.get(key).add(text);
  };
  const sources = [summary.tags, summary.javdbTags, work.javdbTags, work.tags, metadata.tags, metadata.javdbTags, metadata.trait_tags];
  const labels = [];
  for (const source of sources) {
    if (source == null) continue;
    for (const text of tagValues(source)) labels.push(canonicalTag(text));
  }
  const useResolution = !labels.includes("VR") && !isVrMediaWork(work, videos);
  const useResolutionFallback = useResolution && !videos.some(measuredVideo);
  for (const tag of labels) {
    if (!tag || NOISE_LABEL.test(tag) || /^(?:https?:\/\/|magnet:)/i.test(tag)) continue;
    const edition = editionForTag(tag);
    if (edition) {
      if (edition !== "quality4k" || useResolutionFallback) add(edition, `资料标签：${tag}（未核验本地画面）`);
    } else {
      tags ??= new Map();
      const key = tag.toLocaleLowerCase("en");
      if (!tags.has(key)) tags.set(key, tag);
    }
  }

  const localNames = [
    { source: "目录名", name: basename(work.directoryName) },
    ...videos.map((video) => ({ source: "文件名", name: basename(video?.name), video }))
  ];
  let embeddedChinese = false;
  let localUncensoredMarker = false;
  let jasna;
  for (const { source, name, video } of localNames) {
    if (video?.jasna && !work.missingLocal) {
      (jasna ??= []).push(jasnaProfile(video.jasna));
      add("ltx", "文件参数：Jasna " + video.jasna.version + " · " + video.jasna.weights);
    }
    if (!name) continue;
    const markedStem = name.replace(MEDIA_EXTENSION, "");
    if (video && !work.missingLocal && !localUncensoredMarker) {
      localUncensoredMarker = parseVideoMarkerStem(markedStem).tags.u;
    }
    const ltxLocal = video && LOCAL_LTX_MARKER.test(markedStem);
    const stem = ltxLocal ? markedStem.replace(LOCAL_LTX_MARKER, "") : markedStem;
    const note = `${source}：${name}（名称标记，未核验本地画面）`;
    const ltx = LTX_TOKEN.test(stem);
    const separateCopy = Boolean(independentU && video && !ltx && !ltxLocal && !video.jasna);
    if (AI_TOKEN.test(stem)) add("uncensoredAi", note, separateCopy);
    if (ltx || ltxLocal) add("ltx", note);
    if (ltxLocal) add("ltxLocal", note);
    // All short markers use the first code. An empty suffix is distinct from
    // a name without a code, where a standalone marker may occur anywhere.
    const code = LOCAL_CODE.exec(stem);
    const suffix = code ? stem.slice(code.index + code[0].length) : null;
    if (UNCENSORED_TOKEN.test(stem) || shortEditionMatch(stem, suffix, SHORT_UNCENSORED) || /^(?:\[[^\]]+\][.\s_-]*)*\[(?:UC|U)\]/i.test(stem)) add("uncensored", note, separateCopy);
    // Preserve glued legacy codes as U-only. Delimited UC is the new combined marker.
    if (SUBTITLE_TOKEN.test(stem) || shortEditionMatch(stem, suffix, SHORT_SUBTITLE)
      || shortEditionMatch(stem, suffix, COMBINED_UC, false) || /^(?:\[[^\]]+\][.\s_-]*)*\[(?:UC|C)\]/i.test(stem)) {
      add("subtitled", note);
      if (!work.missingLocal) embeddedChinese = true;
    }
    if (useResolution && video && measuredVideo(video)) {
      const resolution = resolutionFromSize(video.width, video.height);
      if (resolution) add(resolution, `实测分辨率：${video.width}×${video.height}`);
    } else if (useResolution && (video || useResolutionFallback)) {
      const resolution = resolutionFromName(stem);
      if (resolution) add(resolution, note);
    }
    if (video) {
      const format = FORMATS.get(String(video.ext || MEDIA_EXTENSION.exec(name)?.[0] || "").replace(/^\./, "").toLowerCase());
      if (format) add(format, `文件扩展名：${EDITION_LABELS.get(format)}`);
    }
    if (localNativeCode(stem) || SUPPLIER.test(stem)) add("uncensored", `${source}：${name}（发行规则，未核验本地画面）`, separateCopy);
  }

  for (const code of [work.code, summary.code, metadata.code]) {
    if (nativeCode(code)) add("uncensored", `发行编号：${String(code).trim()}（发行规则，未核验本地画面）`);
  }
  for (const supplier of [summary.maker, summary.studio, summary.label, metadata.maker, metadata.studio, metadata.label, metadata.publisher]) {
    if (typeof supplier === "string" && SUPPLIER.test(supplier)) add("uncensored", `资料片商：${supplier.trim()}（发行规则，未核验本地画面）`);
  }

  const { hasSidecar, chineseSidecar } = indexedSidecars(work, videos);
  if (chineseSidecar) add("subtitled", `外挂中文字幕：${basename(chineseSidecar.name || chineseSidecar.path)}`);
  // A persisted LTX correction supersedes work-level U tags and U on the same
  // copy. A separately marked file still contributes its own U evidence.
  if (independentU && evidence?.get("ltx")?.size) {
    for (const [key, notes] of independentU) evidence.set(key, notes);
  }
  const flags = {
    ...EMPTY_EDITION_FLAGS, localUncensoredMarker, embeddedChinese, hasSidecar, hasChineseSidecar: Boolean(chineseSidecar)
  };
  if (evidence) {
    for (const [key, notes] of evidence) flags[key] = notes.size > 0;
  }
  if (flags.uncensoredAi) flags.uncensored = true;
  return {
    tags: tags ? [...tags.values()] : [],
    ...(jasna ? { jasna } : {}),
    editions: evidence ? EDITIONS.filter(({ key }) => flags[key] && !(key === "uncensored" && flags.uncensoredAi)
      && !(key === "ltx" && flags.ltxLocal))
      .map(({ key, label }) => ({ key, label, evidence: [...evidence.get(key)] })) : [],
    flags
  };
}

export function matchesWorkTraitFilter(traits, filter, matchTags = matchesWorkTagFilter, matchJasna = matchesJasna) {
  if (EDITION_KEYS.has(filter)) return Boolean(traits?.flags?.[filter] || (filter === "uncensored" && traits?.flags?.uncensoredAi));
  if (jasnaFilterLabel(filter)) return matchJasna(traits?.jasna, filter);
  return matchTags(traits?.tags, filter);
}

export function summarizeWorkTraits(works = [], getTraits = deriveWorkTraits) {
  const summary = createWorkTraitSummary(getTraits);
  for (const work of works || []) summary.add(work);
  return summary.result();
}

export function createWorkTraitSummary(getTraits = deriveWorkTraits) {
  const tagCounts = createWorkTagCounter();
  const jasnaCounts = createJasnaCounter();
  const editionCounts = new Map();
  const seen = new Set();

  function add(work, prepared) {
    if (!work || typeof work !== "object") return;
    const identity = work.id === undefined || work.id === null || work.id === "" ? work : `id:${work.id}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    const traits = prepared ?? getTraits(work) ?? {};
    tagCounts.add(traits.tags);
    jasnaCounts.add(traits.jasna);
    // Broad uncensored includes AI copies even though the card shows only the
    // more informative AI badge. Each filter count describes its own result set.
    for (const { key } of EDITIONS) {
      if (matchesWorkTraitFilter(traits, key)) editionCounts.set(key, (editionCounts.get(key) || 0) + 1);
    }
  }

  function result() {
    return {
      tags: tagCounts.result(),
      ...jasnaCounts.result(),
      editions: EDITIONS.filter(({ key }) => editionCounts.has(key)).map(({ key, label }) => ({ key, name: label, count: editionCounts.get(key) })),
      total: seen.size
    };
  }

  return { add, result };
}
