// A reading edition is a list of non-overlapping paragraph ranges over an
// immutable source catalogue. Only source identities ever go to the writer.
const volumePattern = /^(第\s*[零〇一二两三四五六七八九十百千万\d０-９]+\s*[卷部]|卷\s*[零〇一二两三四五六七八九十百千万\d０-９]+|作品相关|作品相關)[\s·.、:：-]*(.*)$/u;
const numbered = /^(第\s*[零〇一二两三四五六七八九十百千万\d０-９]+\s*[章节回话話節篇幕部]|正文\s*\d+|[（(][零〇一二两三四五六七八九十百千万\d０-９]+[）)]|[零〇一二两三四五六七八九十百千万\d０-９]+[、.．]|[\d０-９]{1,4}(?=\s|$))[\s·、:：-]*(.*)$/u;

// The importer assigns 正文 / 正文 N to storage chunks. Those labels do not
// establish that a book has a table of contents.
export function hasSourceCatalog(chapters) {
  return chapters.some(({ title }) => {
    const text = title.trim();
    return text && !/^正文(?:\s*\d+|\s+第\d+部分|\s+分节阅读\s*\d+)?$/u.test(text) && !/^第[一二三四五六七八九十\d]+节课/u.test(text)
      && !/^\d{4}[.-]\d{1,2}[.-]\d{1,2}\s*发表于/u.test(text)
      && !/^(?:全[书文]完|后记|上架感言|完本感言)[！!。]*$/u.test(text)
      && !/^(?:[零〇一二三四五六七八九十百千\d０-９]+[、.．]).{6,}[。；！？!?][”」』]?$/u.test(text);
  });
}

export function seriesHeading(title) {
  const match = /^第\s*([\d一二三四五六七八九十百千零〇]+)\s*([集卷部])\s*(?:\d+\s*[集章]\s+)?第?\s*([\d一二三四五六七八九十百千零〇]+)\s*([章节回话話節])[\s·:：-]*(.*)$/u.exec(title.trim());
  return match && { volume: "第" + match[1] + match[2], number: "第" + match[3] + match[4], title: match[5] };
}

export function volumeHeading(title) {
  const match = volumePattern.exec(title.trim());
  if (/^(正文卷|番外卷|相关作品|作品设定)$/u.test(title.trim())) return { label: title.trim(), title: "" };
  return match && !seriesHeading(title)
    ? { label: match[1], title: match[2] } : null;
}

export function isVolumeDivider(chapter) {
  if (!chapter || !volumeHeading(chapter.title)) return false;
  if (chapter.content) return chapter.content.trim() === chapter.title.trim();
  return chapter.divider ?? (chapter.charCount === Array.from(chapter.title).length);
}

export function chapterLabel(row) {
  const series = seriesHeading(row.title);
  if (series) return [series.number, series.title];
  const range = /^([（(][\d０-９]+[-–—至][\d０-９]+[）)])\s*(.*)$/u.exec(row.title.trim());
  if (range) return [range[1],range[2]];
  const part = /^([（(][上中下][）)])\s*(.*)$/u.exec(row.title.trim());
  if (part) return [part[1],part[2]];
  // A repeated book name in “正文 【海岸】03” identifies the file.
  const file = /^正文\s+(?:【[^】]+】|《[^》]+》)\s*([\d０-９]{1,4})$/u.exec(row.title.trim());
  if (file) return [file[1], ""];
  const title = row.title.trim().replace(/^正文\s+(?=第|[零〇一二两三四五六七八九十百千万\d０-９]+[、.．])/u, "");
  const ordinal = /^([零〇一二两三四五六七八九十百千万]+)\s+(.+)$/u.exec(title);
  if (ordinal) return [ordinal[1], ordinal[2]];
  const match = numbered.exec(title);
  return match ? [match[1], match[2]] : ["", title];
}

// Format the printed ordinal, never the global reading index: numbers can
// restart in each volume, and a source can skip a chapter.
export function formatChapterNumber(label) {
  if (!label) return "";
  if (/^[（(][上中下][）)]$/u.test(label)) return label[1] + "篇";
  const range = /^\((\d+)[-–—至](\d+)\)$/u.exec(String(label).normalize("NFKC"));
  if (range) return "第" + chineseOrdinal(Number(range[1])) + "至" + chineseOrdinal(Number(range[2])) + "章";
  const match = /^(?:第|\()?([零〇一二两三四五六七八九十百千万\d]+)([章节回话話節篇幕部]|[)、.])?$/u.exec(
    String(label).normalize("NFKC").replace(/\s/g, ""));
  if (!match) return label;
  const unit = /^[章节回话話節篇幕部]$/u.test(match[2]) ? match[2] : "章";
  const value = match[1].replace(/两/g, "二");
  const digits = value.replace(/[零〇一二三四五六七八九]/gu, c => String("零一二三四五六七八九".indexOf(c === "〇" ? "零" : c)));
  const n = /^\d+$/u.test(digits) ? chineseOrdinal(Number(digits)) : value;
  return "第" + n + unit;
}

function editionLabel(row) {
  if (row.extra) return [row.displayNumber || "", row.title];
  if (row.displayNumber === "") {
    const [label, name] = chapterLabel(row);
    return [formatChapterNumber(label), name];
  }
  const label = row.displayNumber ?? String(row.number || row.index);
  return [formatChapterNumber(label), (row.title || "").replace(/^、\s*/u, "")];
}

export function chineseOrdinal(n) {
  const digits = "零一二三四五六七八九";
  if (n < 10) return digits[n];
  if (n < 100) return (n < 20 ? "" : digits[Math.floor(n / 10)]) + "十" + (n % 10 ? digits[n % 10] : "");
  if (n < 1000) return digits[Math.floor(n / 100)] + "百" +
    (n % 100 ? (n % 100 < 10 ? "零" : n % 100 < 20 ? "一" : "") + chineseOrdinal(n % 100) : "");
  if (n < 10000) return digits[Math.floor(n / 1000)] + "千" +
    (n % 1000 ? (n % 1000 < 100 ? "零" : "") + (n % 1000 >= 10 && n % 1000 < 20 ? "一" : "") + chineseOrdinal(n % 1000) : "");
  return String(n);
}

export function catalogRows(source, edition) {
  const rows = [];
  const authorNotes = { label:"", title:"作品相关", count:0 };
  const hasSeries = !edition && source.some(row => seriesHeading(row.title));
  let volume;
  for (const chapter of edition?.chapters || source) {
    if (edition) {
      if (chapter.volumeIndex || chapter.volume) volume = {
        label: chapter.volumeLabel ?? (chapter.volumeIndex ? "第" + chineseOrdinal(chapter.volumeIndex) + "卷" : ""),
        title: chapter.volume || "", count: 0
      };
    } else {
      const series = hasSeries && seriesHeading(chapter.title);
      if (series && series.volume !== volume?.label) volume = { label: series.volume, title: "", count: 0 };
      else if (hasSeries && !volume && /^正文\s+第/.test(chapter.title)) volume = { label: "第1集", title: "", count: 0 };
      const heading = volumeHeading(chapter.title);
      if (heading) {
        volume = { ...heading, count: 0 };
        if (isVolumeDivider(chapter) && chapter !== source.at(-1)) continue;
      }
    }
    const group = chapter.forumPost && chapter.extra ? authorNotes : volume;
    if (group) group.count++;
    const row = { ...chapter, volume: group, ordinal: rows.length + 1 };
    const [number, name] = edition ? editionLabel(row) : chapterLabel(row);
    const foreword = !edition && volume && volumeHeading(row.title);
    rows.push({ ...row, number: foreword ? "" : edition ? number : formatChapterNumber(number), name: foreword ? "卷首" : name });
  }
  return rows;
}

// Use the same paragraph numbering for model input and on-demand rendering.
// For a single very long line, offer sentence boundaries, never a byte offset.
export function withCatalogCuts(text, cuts) {
  // A printed chapter marker may follow the preceding paragraph without a
  // newline. These source offsets only add boundaries, never replace text.
  if (cuts?.length) {
    let previous = 0;
    const pieces = [];
    for (const offset of cuts) {
      if (!Number.isInteger(offset) || offset <= previous || offset >= text.length) throw Error("原文章节分界无效。");
      pieces.push(text.slice(previous, offset));
      previous = offset;
    }
    pieces.push(text.slice(previous));
    text = pieces.join("\n");
  }
  return text;
}

export function catalogParagraphs(text, cuts) {
  text = withCatalogCuts(text, cuts);
  const result = [];
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value) continue;
    let start = 0;
    if (value.length > 600) {
      for (const match of value.matchAll(/[。！？!?]+[」』”’]*/gu)) {
        const end = match.index + match[0].length;
        if (end - start < 180 || value.length - end < 60) continue;
        result.push(value.slice(start, end));
        start = end;
      }
    }
    result.push(value.slice(start));
  }
  return result;
}

function containing(ranges, point) {
  let lo = 0, hi = ranges.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (ranges[mid].start <= point) lo = mid;
    else hi = mid;
  }
  return ranges[lo];
}

function omittedInChapter(edition, row) {
  return (edition.omit || []).filter(n => n >= row.start && n < row.end).sort((a, b) => a - b);
}

export function editionPosition(edition, chapterId, ratio = 0) {
  const block = edition.sources.find(item => item.id === chapterId);
  if (!block) return null;
  const point = block.start + ratio * (block.end - block.start);
  const row = containing(edition.chapters, point + 1e-8);
  const omitted = omittedInChapter(edition, row);
  const hidden = omitted.reduce((sum, n) => sum + Math.max(0, Math.min(1, point - n)), 0);
  const visible = row.end - row.start - omitted.length;
  return { row, ratio: Math.max(0, Math.min(1, (point - row.start - hidden) / visible)) };
}

export function sourcePosition(chapter, ratio) {
  if (!chapter.edition) return { id: chapter.id, index: chapter.index, ratio };
  const { edition, row } = chapter;
  const omitted = omittedInChapter(edition, row);
  let position = row.start + ratio * (row.end - row.start - omitted.length);
  if (ratio === 1 && (omitted.length || row !== edition.chapters.at(-1))) position -= 0.00001;
  for (const n of omitted) if (position >= n) position++;
  const source = containing(edition.sources, position);
  return { id: source.id, index: source.index, ratio: (position - source.start) / (source.end - source.start) };
}

// Only strip a confirmed forum template attached to the end marker. Preserve
// the author's text when a line of asterisks runs into a chapter preface.
export const forumFooter = /^所有跟帖[：:][（(]主帖帖主有权删除不文明回复[，,]拉黑不受欢迎的用户[）)]$/u;
export const forumDate = /^\d{4}年\d{1,2}月\d{1,2}日发表于\S{1,24}$/u;

export function forumBodyLine(text) {
  const end = /^[（(【]全文完[）)】]/u.exec(text)?.[0];
  if (end && forumFooter.test(text.slice(end.length))) return end;
  return text.replace(/^[＊*]{10,}(?=[^＊*\s])/u, "");
}

export async function readEditionChapter(edition, row, load) {
  const paragraphs = [];
  const omitted = new Set(edition.omit);
  for (let i = row.source; i < edition.sources.length; i++) {
    const block = edition.sources[i];
    if (block.start >= row.end) break;
    const chapter = await load(block);
    const lines = catalogParagraphs(block.restoreTitle ? chapter.title + "\n\n" + chapter.content : chapter.content, block.cuts);
    if (chapter.id !== block.id || lines.length !== block.end - block.start) throw new Error("原文与目录不一致，请重新整理。");
    for (let j = Math.max(row.start, block.start); j < Math.min(row.end, block.end); j++) {
      if (omitted.has(j)) continue;
      let line = lines[j - block.start];
      if (j === row.start && row.headingPrefix) {
        if (!line.startsWith(row.headingPrefix)) throw new Error("章名与原文不一致，请重新提取目录。");
        line = line.slice(row.headingPrefix.length).trimStart();
      }
      paragraphs.push(row.forumPost ? forumBodyLine(line) : line);
    }
  }
  if (!paragraphs.length) throw new Error("该章没有可显示的正文，请核对原书。");
  const first = edition.sources[row.source];
  return { id: first.id, index: first.index, title: editionLabel(row).filter(Boolean).join(" "),
    charCount: row.charCount, content: paragraphs.join("\n\n"), edition, row };
}
