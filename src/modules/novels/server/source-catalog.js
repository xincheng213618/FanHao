import { chapterLabel, chineseOrdinal, formatChapterNumber, forumDate, forumFooter, hasSourceCatalog, seriesHeading, volumeHeading } from "../../../../public/modules/novels/catalog-layout.js";
import { postStamp } from "./catalog-outline.js";
import fs from "node:fs/promises";
import { resolveLocalSource } from "./reimport-service.js";

// Old imports joined some short heading lines to the first sentence. Use
// line breaks only from the registered TXT of the same edition. Neither text
// nor offsets from a different file can enter the reading copy.
async function readOriginal(book, originalFile) {
  if (!book.sourcePath || !book.sourceRoot) return "";
  let original;
  try {
    const backup = originalFile && await fs.lstat(originalFile).catch(() => null);
    const sourcePath = backup?.isFile() ? originalFile : resolveLocalSource(book).sourcePath;
    if ((await fs.stat(sourcePath)).size > 64 * 1024 * 1024) return "";
    const bytes = await fs.readFile(sourcePath);
    const bom = bytes.readUInt16LE(0);
    const encoding = bom === 0xfeff ? "utf-16le" : bom === 0xfffe ? "utf-16be" : "utf-8";
    try { original = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
    catch { original = new TextDecoder("gb18030", { fatal: true }).decode(bytes); }
  } catch { return ""; }
  return original;
}

const compact = s => s.replace(/\s/gu, "");
function importedText(chunks) {
  return compact(chunks.map(c => (c.heading && !c.restoreTitle && !c.divider ? c.chapter.title : "") + c.text).join(""));
}

export async function originalHeadings(book, chunks, originalFile) {
  const headings = new Map();
  const original = await readOriginal(book, originalFile);
  if (!original || compact(original) !== importedText(chunks)) return headings;
  for (const raw of original.split(/\r?\n/u)) {
    const line = raw.trim();
    const offset = line.lastIndexOf(book.title + "——");
    const text = (offset < 0 ? line : line.slice(offset + book.title.length + 2))
      .replace(/\s+时间[：:]\s*\d{4}[./-].*$/u, "").replace(/[“「『]$/u, "").trimEnd();
    const label = /^(第[零〇一二三四五六七八九十百千\d０-９]+[章回])/u.exec(text)?.[1];
    if (!label) continue;
    // A repeated ordinal (e.g. in two volumes) is ambiguous.
    const title = text.replace(/。$/u, "");
    headings.set(label, !headings.has(label) && title.length <= 32 && !/[。！？；，“「『]/u.test(title) ? title : "");
  }
  return headings;
}

// Forum exports sometimes have a final post without a chapter heading.
// Require the original file's declared range, a matching body, a contiguous
// sequence of printed chapters and exactly one unlabelled post at the end.
export async function recoverForumEnding({ book, chunks, originalFile, lines, required, omit }) {
  if (chunks.length < 2 || !lines.some(line => forumFooter.test(line))) return;
  if (chunks.some((c,i) => {
    const [number] = chapterLabel(c.chapter);
    return !c.heading || c.restoreTitle || c.divider || !number.endsWith("章") || localNumber(number) !== i+1;
  })) return;
  const posts = forumPosts(lines, book.title);
  if (!posts.length) return;
  const original = await readOriginal(book, originalFile);
  const first = original.trimStart().split(/\r?\n/u, 1)[0];
  if (!first.startsWith("【" + book.title + "】")) return;
  const range = /^\s*\(\s*1\s*[-—~至]\s*(\d+)\s*(?:章)?(?:完结|完|全)\s*\)$/u.exec(
    first.slice(book.title.length+2).normalize("NFKC"));
  const total = Number(range?.[1]);
  if (total !== chunks.length+1 || posts.length !== total-1 || !compact(original).endsWith(importedText(chunks))) return;
  const starts = [...required.keys()].sort((a,b)=>a-b);
  if (starts.length !== chunks.length || starts.some((start,i) => i && (
    start < posts[i-1].body || start >= posts[i].stop || start - posts[i-1].body > 16))) return;
  const last = posts.at(-1);
  if (last.body <= starts.at(-1) || !last.dated || last.heading || !/^[（(【]全文完[）)】]/u.test(lines.at(-1)) ||
      lines.length <= last.body || lines.slice(last.body-1,-1).join("").length < 300) return;
  const notes = new Map();
  for (const [i, post] of posts.entries()) {
    if (post.stop <= starts[i]) return;
    const next = starts[i+1];
    if (post.heading && post.heading !== required.get(next)) return;
    if (next && post.body < next) {
      const note = lines[post.body-1];
      if (!post.heading || !/^(?:前言[：:]|[＊*]{10,}\S)/u.test(note)) return;
      notes.set(post.body, chapterLabel({ title:post.heading })[0] + "前言");
    }
  }
  for (const [i, post] of posts.entries()) {
    for (let n=post.stop; n<post.body; n++) omit.add(n);
    if (notes.has(post.body) && /^[＊*]{10,}$/u.test(lines[starts[i+1]-2])) omit.add(starts[i+1]-1);
  }
  required.set(last.body, "第" + chineseOrdinal(total) + "章");
  return { notes, ending:last.body };
}

function forumPosts(lines, title) {
  const result = [];
  const banner = "【" + title + "】";
  for (let i=0; i<lines.length-1; i++) {
    if (!/^【(?:未完)?待续】$/u.test(lines[i]) || !forumFooter.test(lines[i+1])) continue;
    let j = i + 2, heading = "";
    if (lines[j] === ".") j++;
    if (lines[j]?.startsWith(banner)) {
      heading = lines[j++].slice(banner.length).replace(/^[（(](.+)[）)]$/u,"$1").trim();
    }
    const dated = forumDate.test(lines[j]);
    if (dated) j++;
    if (/^[＊*]{10,}$/u.test(lines[j])) j++;
    result.push({ stop:i+1, body:j+1, heading, dated });
  }
  return result;
}

function localNumber(label) {
  const value = label.normalize("NFKC").replace(/[第章节回话話節\s]/gu, "");
  if (/^\d+$/.test(value)) return Number(value);
  for (let i = 1; i < 1000; i++) if (chineseOrdinal(i) === value) return i;
  return null;
}

// Some TXT exports lost the newline before a title. Only split on a recurring
// book prefix or a long ascending number sequence spanning most of the text.
export function printedBoundaries(book, chunks) {
  const prefix = book.title + "——";
  const named = [], numeric = [], decorated = [], padded = [];
  let base = 0;
  for (const chunk of chunks) {
    const { text } = chunk;
    for (const match of text.matchAll(/(?<![\d０-９])(\d{3})[ \t　]+(?=[\p{Script=Han}])/gu)) {
      const number = Number(match[1]), last = padded.at(-1), position = base + match.index;
      if (!last ? number !== 1 : position - last.position < 300 || number <= last.number || number > last.number + 2) continue;
      padded.push({chunk,offset:match.index,number,position});
    }
    for (const match of text.matchAll(/第[零〇一二三四五六七八九十百千\d０-９]+章/gu)) {
      const offset = match.index - prefix.length;
      if (offset >= 0 && text.startsWith(prefix, offset)) {
        named.push({ chunk, offset, position: base + offset, number: localNumber(match[0]), label: match[0], prefix });
      }
    }
    if (!chunk.heading || chunk.heading === "序") {
      for (const match of text.matchAll(/[☆★◆][、.．]\s*第[零〇一二三四五六七八九十百千\d０-９]+章/gu)) {
        decorated.push({ chunk, offset:match.index });
      }
      for (const match of text.matchAll(/[（(]([\d０-９]{1,3})[）)]|(?:^|(?<=┅┅))([\d０-９]{2,3})(?![\d０-９])/gmu)) {
        const number = Number((match[1] || match[2]).normalize("NFKC"));
        const last = numeric.at(-1);
        if (!last && number !== 1) continue;
        const position = base + match.index;
        if (last && number === 1 && last.number === 1 && position - last.position < 100 && match[1]) numeric.pop();
        else if (last && (number !== last.number + 1 || position - last.position < 300)) continue;
        if (match[2] && numeric.length < 8) continue;
        numeric.push({ chunk, offset: match.index, position, number, label: match[0] });
      }
    }
    base += text.length;
  }
  if (padded.length >= 10 && padded.at(-1).number <= padded.length * 1.1 &&
      padded.filter(({chunk,offset}) => !offset || chunk.text[offset-1] === "\n").length >= 3) {
    for (const {chunk,offset} of padded) {
      if (offset && chunk.text[offset-1] !== "\n") (chunk.cuts ??= []).push(offset);
    }
    return;
  }
  if (decorated.length >= 3 && decorated.filter(({chunk,offset}) => !offset || chunk.text[offset-1] === "\n").length >= 3) {
    for (const {chunk,offset} of decorated) {
      if (offset && chunk.text[offset-1] !== "\n") (chunk.cuts ??= []).push(offset);
    }
    return;
  }
  const markers = named.length >= 3 ? named : numeric;
  if (markers.length < (markers === named ? 3 : 8) || markers[0].number !== 1 ||
      markers.at(-1).position - markers[0].position < base * .65 ||
      markers.some((m, i) => !m.number || (i && m.number <= markers[i-1].number))) return;
  for (const { chunk, offset, label, prefix } of markers) {
    (chunk.markers ??= []).push({ label, prefix });
    if (offset && chunk.text[offset - 1] !== "\n") (chunk.cuts ??= []).push(offset);
  }
}

// Imported "正文" chunks can contain the original headings. A single date,
// list or a character mentioning a chapter isn't enough evidence. Require
// repeated, widely spaced numbers in the same format, in reading order.
export function printedSeries(book, lines, required, omit) {
  const groups = new Map(), volumes = new Map(), attached = new Map();
  const ranges = new Map();
  let offset = 0;
  for (const [i, line] of lines.entries()) {
    const position = offset;
    offset += line.length;
    if (omit.has(i + 1)) continue;
    // A collected edition may label an entire file as chapters 01–06.
    // Keep one entry for that range, never invent five internal boundaries.
    const prefixAt = book.title?.length >= 2 ? line.indexOf(book.title) : -1;
    if (prefixAt >= 0 && prefixAt < 20) {
      const packet = /^(?:（(第[一二三四五六七八九十百千\d]+部)）)?（(\d+)(?:-(\d+))?）(?:（第[一二三四五六七八九十百千\d]+部完）)?$/u.exec(line.slice(prefixAt + book.title.length));
      if (packet) {
        const key = packet[1] || "";
        if (!ranges.has(key)) ranges.set(key, []);
        ranges.get(key).push({start:i+1, first:Number(packet[2]), last:Number(packet[3] || packet[2]),
          label:"（" + packet[2] + (packet[3] ? "-" + packet[3] : "") + "）"});
      }
    }
    let text = line.replace(/^[☆★◆][、.．\s]*(?=第)/u, ""), group = "", volume;
    const bound = /^【?(第[零〇一二三四五六七八九十百千\d０-９]+[卷集部])[\s:：]*([^\s】]{0,14})(?:】\s*|\s+)(?=第[零〇一二三四五六七八九十百千\d０-９]+章)/u.exec(line);
    const subsection = /^.{0,18}【(第[零〇一二三四五六七八九十百千\d０-９]+章)】?([（(][\d０-９]+[）)])】?\s*$/u.exec(line);
    const collection = /^([\p{Script=Han}]{2,16})\s+(?=第[零〇一二三四五六七八九十百千\d０-９]+章)/u.exec(line);
    if (subsection) {
      volume = {label:subsection[1],title:""};
      group = volume.label;
      text = subsection[2];
    } else if (bound) {
      volume = {label:bound[1], title:bound[2]};
      group = volume.label;
      text = text.slice(bound[0].length);
    } else if (collection) {
      group = collection[1];
      if (group !== book.title && group !== "正文") volume = {label:"",title:group};
      text = text.slice(collection[0].length);
    } else if (/\.(?:com|net|org)[（(]/iu.test(line)) {
      text = line.replace(/^.*\.(?:com|net|org)(?=[（(])/iu, "");
      group = book.title;
    } else if (book.title?.length >= 2 && line.includes(book.title)) {
      const after = line.slice(line.lastIndexOf(book.title) + book.title.length).replace(/^(?:——|\s)*/u, "");
      if (/^(?:[（(]|第|[\d０-９]{1,3}(?![\d０-９]))/u.test(after)) {
        group = book.title;
        text = after;
      }
    }
    const wrapped = /^[（(【\[](第[零〇一二三四五六七八九十百千\d０-９]+[章回])[）)】\]]/u.exec(text);
    if (wrapped) text = wrapped[1] + text.slice(wrapped[0].length);
    const fileNumber = group === book.title && /^[\d０-９]{1,3}(?![\d０-９])/u.exec(text)?.[0];
    const marker = fileNumber || /^(?:第[零〇一二三四五六七八九十百千\d０-９]+[章回]|[（(][零〇一二三四五六七八九十百千\d０-９]+[）)]|[一二三四五六七八九十百千\d０-９]{1,4}(?=\s))/u.exec(text)?.[0];
    if (!marker) continue;
    const n = localNumber(marker.replace(/[（(）)]/gu, ""));
    if (!n) continue;
    const key = group + ":" + (marker.startsWith("第") ? marker.at(-1) : /^[（(]/u.test(marker) ? "括号" : "序号");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ start:i+1, n, position, marker, text, volume, fileNumber });
  }
  for (const [part,group] of ranges) {
    if (group.length < 3 || !group.some(g=>g.last>g.first) ||
        !group.every((g,j)=>g.first <= g.last && (!j || g.first === group[j-1].last+1))) continue;
    const label = part || (ranges.has("第二部") ? "第一部" : "");
    if (label) volumes.set(group[0].start,{label,title:""});
    for (const item of group) required.set(item.start,item.label);
  }
  for (const candidates of groups.values()) {
    const sequence = [];
    for (const item of candidates) {
      const last = sequence.at(-1);
      if (last && item.position - last.position < 300) continue;
      // Verify continuity across the group, not against a running maximum.
      // One mistyped large ordinal must not hide every subsequent chapter.
      sequence.push(item);
    }
    if (sequence.length < 3 || sequence.length < candidates.length * .65 ||
        sequence.filter((s,i) => i && s.n === sequence[i-1].n + 1).length < (sequence.length-1)*.65) continue;
    for (const [j, {start, marker, text, volume, fileNumber}] of sequence.entries()) {
      if (volume && !j) volumes.set(start, volume);
      if (required.has(start) && required.get(start) !== marker) continue;
      if (fileNumber && !/^\s/.test(text.slice(marker.length))) {
        required.set(start, marker);
      } else if (text.length <= 26 && !/[。！？；，].+/u.test(text)) {
        required.set(start, text.replace(/。$/u, ""));
      } else {
        required.set(start, marker);
        if (lines[start-1].includes(text)) attached.set(start, text);
      }
    }
  }
  return { volumes, attached };
}

// A number reset can disambiguate an incorrectly repeated volume prefix.
// Keep the original label and name in sourceTitle, including in missing chapters.
function sourceSeries(entries, outline) {
  let index = 0, previous = 0;
  const unit = entries.map(item => seriesHeading(item.sourceTitle || "")).find(Boolean)?.volume.at(-1) || "集";
  for (const [j, item] of entries.entries()) {
    if (item.extra) continue;
    const parsed = seriesHeading(item.sourceTitle);
    const next = entries[j + 1];
    if (item.missing && parsed && next && parsed.volume === seriesHeading(next.sourceTitle)?.volume &&
        outline.breaks.has(next.start) && !outline.breaks.has(item.start)) {
      item.extra = true;
      item.title = item.sourceTitle;
      item.displayNumber = "";
      continue;
    }
    if (!index || outline.breaks.has(item.start)) {
      const rawNumber = parsed && localNumber(parsed.volume.slice(0, -1));
      const n = rawNumber && rawNumber > previous ? rawNumber : previous + 1;
      item.volumeIndex = ++index;
      item.volumeLabel = "第" + n + unit;
      previous = n;
    }
    const n = localNumber(item.displayNumber);
    if (n) item.displayNumber = "第" + chineseOrdinal(n) + "章";
  }
}

// Some TXT exports place a duplicated section name ahead of the preface,
// even when a chunk boundary falls in the middle of that section.
function frontMatter(lines, stop, omit) {
  const front = [];
  const seen = new Set();
  for (let start = 1; start < stop; start++) {
    if (omit.has(start)) continue;
    const match = /(?:^|[.。！!）)])([\p{Script=Han}]{2,14})\s+\1/u.exec(lines[start - 1]);
    if (!match || seen.has(match[1])) continue;
    seen.add(match[1]);
    front.push({ start: front.length ? start : 1, title: match[1], extra: true, displayNumber: "" });
  }
  if (!front.length) front.push({ start: 1, title: "卷前资料", extra: true, displayNumber: "" });
  front[0].volume = "作品相关";
  return front;
}

export function extractSourceCatalog({ chapters, sources, lines, required, omit, outline, printedVolumes }) {
  const rows = [];
  const starts = [...required.keys()].sort((a, b) => a - b);
  if (!starts.length || !hasSourceCatalog([...required.values()].map(title => ({title})))) return null;
  const volumes = new Map(printedVolumes);
  // Recognize a repeated prefix such as “第一部 远航 第一幕” only when the
  // same part and name occur on multiple headings. A lone volume may have a long name.
  const prefixes = new Map();
  for (const [i, source] of sources.entries()) {
    if (source.restoreTitle) continue;
    const heading = volumeHeading(chapters[i].title);
    if (!heading) continue;
    if (!heading.title && [...(printedVolumes || [])].some(([n,v]) =>
        v.label === heading.label && source.start > n && source.start <= n+4)) {
      required.delete(source.start);
      continue;
    }
    volumes.set(source.start, heading);
    const name = /^(\S+)\s+\S/u.exec(heading.title)?.[1];
    if (!name) continue;
    const key = heading.label + " " + name;
    if (!prefixes.has(key)) prefixes.set(key, []);
    prefixes.get(key).push(source.start);
  }
  const localHeadings = new Map();
  for (const group of prefixes.values()) {
    if (group.length < 2) continue;
    const first = volumes.get(group[0]);
    const name = first.title.split(/\s/u)[0];
    for (const start of group) {
      localHeadings.set(start, volumes.get(start).title.slice(name.length).trim());
      if (start !== group[0]) volumes.delete(start);
    }
    first.title = name;
    for (const [start, volume] of volumes) {
      if (start > group[0] && volume.label === first.label && volume.title === name) volumes.delete(start);
    }
  }
  let volumeCount = 0;
  let previousStart = 0;
  let inFrontMatter = false;
  let sectionGroup = false;
  if (starts[0] > 1 && lines.slice(0, starts[0]-1).some((_, i) => !omit.has(i+1))) {
    rows.push(...frontMatter(lines, starts[0], omit));
    inFrontMatter = true;
  }
  for (const [i, start] of starts.entries()) {
    if (!required.has(start)) continue;
    const heading = localHeadings.get(start) || required.get(start);
    const onlyMarker = lines[start-1] === heading && start+1 === starts[i+1];
    if (onlyMarker && volumeHeading(heading)) continue;
    const [number, name] = chapterLabel({title:heading});
    // In a chapter/section hierarchy an isolated chapter heading is the
    // group label. Keep the actual sections as the clickable entries.
    if (!outline.first && onlyMarker && number.endsWith("章") &&
        /^第\s*[零〇０0]*[一1１]\s*[节節]/u.test(required.get(starts[i+1]) || "")) {
      volumes.set(start,{label:formatChapterNumber(number),title:name});
      omit.add(start);
      sectionGroup = true;
      continue;
    }
    const extra = postStamp.test(heading) || /^(?:【内容简介】|序章|序言|前言|楔子|全[文书]完|后记|作者后话|上架感言|完本感言|番外|外传|附录)/u.test(heading);
    const entry = {
      start, sourceTitle: heading, title: name, displayNumber: extra ? number : formatChapterNumber(number),
      ...(extra && {extra:true}), ...(outline.missing.has(start) && {missing:true})
    };
    if (sectionGroup && !/[节節]$/u.test(number)) {
      entry.volume = "正文卷";
      sectionGroup = false;
    }
    for (const [n, volume] of volumes) {
      if (n <= previousStart || n > start) continue;
      entry.volumeLabel = volume.label;
      entry.volume = volume.title;
      if (!entry.volumeIndex) entry.volumeIndex = ++volumeCount;
    }
    if (!outline.first && inFrontMatter && !extra && !entry.volumeIndex) entry.volume = "正文卷";
    if (extra && /^全[文书]完$/u.test(heading)) {
      const repeated = /^([\p{Script=Han}]{2,12})\s+\1/u.exec(lines[start-1]);
      if (repeated) entry.title = repeated[1];
      entry.volume = "附录";
    }
    if (extra && !rows.length && !entry.volumeIndex) {
      entry.volume = "作品相关";
      inFrontMatter = true;
    }
    if (!extra || entry.volumeIndex) inFrontMatter = false;
    rows.push(entry);
    previousStart = start;
  }
  if (!rows.length) return null;
  rows[0].start = 1;
  if (outline.first) sourceSeries(rows, outline);
  return rows;
}

const chapterPrompt = '为缺少标题的中文小说章节拟题。根据每章按顺序提供的正文片段，选取该章独有的事件、人物、场景或关键物件，标题自然、含蓄、简短，避免剧透。不要写编号、书名、标点、露骨词、身体部位、性暗示或泛泛的“秘密”“转折”。不要用开头的目录或网站信息。只返回 JSON {"chapters":[{"id":1,"names":["首选标题","备选标题"]}]}。每个输入 id 给出两个不同的三至十字中文章名，不要与已有标题重复。';

// The model can fill an empty slot only. Neither the source label nor the
// original paragraph boundaries are taken from the response.
export async function nameEmptyChapters(catalog, lines, ask, progress, unsuitable) {
  const rows = catalog.chapters;
  const missing = rows.filter(row => !row.extra && !row.missing && !row.titlePending && row.displayNumber && !row.title.trim());
  if (!missing.length) return;
  const used = new Set(rows.flatMap(row => [row.title, row.volume]).filter(Boolean));
  const omitted = new Set(catalog.omit);
  function excerpt(row) {
    const text = lines.slice(row.start - 1, row.end - 1).filter((_, i) => !omitted.has(row.start + i)).join("\n");
    if (text.length <= 1400) return text;
    return [0, .22, .46, .71, .94].map(r => {
      const start = Math.floor((text.length - 260) * r);
      return text.slice(start, start + 260);
    }).join("…");
  }
  async function fill(batch) {
    const input = { sourceStart: batch[0].start, existing: [...used].slice(-40),
      chapters: batch.map(row => ({ id: row.index, text: excerpt(row) })) };
    const choose = data => {
      if (!Array.isArray(data.chapters)) throw Error();
      const taken = new Set(used);
      return batch.map(row => {
        const candidates = data.chapters.find(entry => Number(entry.id) === row.index)?.names;
        const title = Array.isArray(candidates) && candidates.find(s => typeof s === "string" &&
          /^[\p{Script=Han}]{2,14}$/u.test(s) && !/^第.+[卷章回集]|^(?:无题|正文|未命名|标题|本章)$/u.test(s) &&
          !unsuitable(s) && !taken.has(s));
        if (!title) throw Error();
        taken.add(title);
        return title;
      });
    };
    const choices = await ask(chapterPrompt, input, choose, () => {
      if (batch.length > 1) return null;
      // Some models echo the wrong chapter ID, or keep suggesting the same
      // title. Isolate this chapter and validate all alternatives as usual.
      const row = batch[0], text = input.chapters[0].text;
      const prompt = '只根据这章的环境、人物、时间与日常物件，给六个不同的简短中文标题。含蓄、非露骨，不要序号、标点或书名。只返回 JSON {"names":["标题甲","标题乙"]}。';
      return ask(prompt, { sourceStart:row.start, text, avoid:input.existing }, data =>
        choose({ chapters:[{ id:row.index, names:data.names }] }));
    });
    if (!choices) {
      const half = Math.ceil(batch.length / 2);
      await fill(batch.slice(0, half));
      await fill(batch.slice(half));
      return;
    }
    batch.forEach((row, i) => {
      row.title = choices[i];
      row.titleOrigin = "ai";
      used.add(row.title);
    });
  }
  for (let i = 0; i < missing.length; i += 8) {
    const batch = missing.slice(i, i + 8);
    progress(`保留原书章号 · 正在补全章名 ${i + 1}–${i + batch.length} / ${missing.length}`);
    await fill(batch);
  }
}

const volumePrompt = '为中文小说已有卷号但缺少卷名的各卷拟名。结合本卷所有章名及正文线索，选择能串联多章的地点或事件，不要只抓某一段的零碎物品。卷名四至八个汉字，像实体书的篇名，简洁自然，含蓄，不剧透。不要写露骨词汇、身体部位、猎奇噱头、书名和卷号。避免套用“风云”“秘录”“之谜”“终局”等后缀。不要与已有卷名或章名重复。只输出 JSON {"volumes":[{"id":1,"names":["首选名","备选名","另一备选名"]}]}。保留每个输入 id，各给出三个不同的备选。';

// Only give the model empty volume slots. No response can move a boundary,
// rename a chapter or replace a printed volume title.
export async function nameEmptyVolumes(rows, lines, ask, progress, unsuitable) {
  const names = new Set(rows.flatMap(x => [x.volume, x.title]).filter(Boolean));
  const groups = [];
  let group;
  for (const row of rows) {
    if (row.volumeIndex || row.volume) {
      group = null;
      if (row.volumeIndex && !row.volume) {
        group = { row, chapters: [] };
        groups.push(group);
      }
    }
    if (group && !row.extra && !row.missing) {
      const context = [0, .5, .85].map(r => lines[row.start - 1 + Math.floor((row.end-row.start)*r)].slice(0, 55)).join("…");
      group.chapters.push([row.title, context]);
    }
  }
  let filled = 0;
  async function nameBatch(batch) {
    if (!batch.length) return;
    const input = { sourceStart: batch[0].row.start, existing: rows.filter(r => r.volumeIndex && r.volume).map(r => r.volume),
      volumes: batch.map(({row, chapters}) => ({
        id: row.volumeIndex, chapters: chapters.filter((_, j) => j % Math.ceil(chapters.length / 16) === 0)
      })) };
    const selected = await ask(volumePrompt, input, value => {
      const used = new Set(names);
      return batch.map(({row}) => {
        const entry = value.volumes.find(v => v.id === row.volumeIndex);
        const title = entry?.names?.find(t => typeof t === "string" && /^[\p{Script=Han}]{3,10}$/u.test(t)
          && !/^第.+[卷集章]/u.test(t) && !unsuitable(t) && !used.has(t));
        if (!title) throw Error();
        used.add(title);
        return title;
      });
    }, () => []);
    if (!selected.length && batch.length > 1) {
      for (const one of batch) await nameBatch([one]);
      return;
    }
    selected.forEach((title, j) => {
      const {row} = batch[j];
      row.volume = title;
      row.volumeOrigin = "ai";
      names.add(title);
      filled++;
    });
  }
  for (let i = 0; i < groups.length; i += 6) {
    progress("保留原书章名 · 正在为无名卷拟名 " + (i+1) + " / " + groups.length);
    await nameBatch(groups.slice(i, i+6).filter(g => g.chapters.length));
  }
  return filled;
}

// Find printed headings still embedded inside the importer's plain-text
// chunks. AI may select a literal span but cannot supply its own wording.
const extractPrompt = '把疑似章首拆为短标题和正文开头。输入中的换行可能丢失，标题和第一句话常紧紧相连。先找叙事句的开头，人物、动作、时间、代词等属于正文。标题通常是2到10字的短语。只照抄原文，不许改名。举例，“第九章 海上日出小林推开窗，看见了海。”应输出 {"line":9,"quote":"第九章 海上日出","body":"小林推开窗"}。quote 为原文中从章号开始到标题末尾的连续文字，保留原标点和空格。body 为紧接着的正文开头几个字。只有章号时只取章号，独立标题行的 body 为空。跳过广告、普通叙述和对白。只返回 JSON {"headings":[{"line":行号,"quote":"原始标题","body":"正文开头"}]}，找不到返回 {"headings":[]}。';
const explicit = /^(?:第[零〇一二三四五六七八九十百千\d０-９]+[章话話回节篇幕]|[（(【\[][一二三四五六七八九十百千零〇\d０-９上下中]+[）)】\]]|[一二三四五六七八九十百千零〇\d０-９]+[、.．])/u;

export async function findPrintedHeadings(lines, indices, required, omit, ask, progress, fragments) {
  const candidates = [];
  for (const line of indices) {
    if (required.has(line) || omit.has(line)) continue;
    const text = fragments?.get(line) || lines[line-1];
    const value = text.replace(/^(?:.{1,24}——(?=第)|[*＊=─—\-]{3,})\s*/u, "");
    if (/^(?:作者[：:]|书名[：:]|[【（(]?(?:未完待续|待续|未完|全[文书]完|本章完|完结|完)[】）)]?[。！!]*$)/u.test(value)) continue;
    const prefix = explicit.exec(value)?.[0] || (fragments?.has(line) ? chapterLabel({title:value})[0] : "");
    if (!prefix && (value.length > 22 || !/^[\p{L}\p{N} ·《》【】（）()—：-]{2,22}$/u.test(value))) continue;
    candidates.push({ line, text:value.slice(0,90), prefix });
  }
  if (candidates.length < (fragments?.size ? 1 : 2)) return 0;
  const confirmed = [];
  const batchSize = fragments?.size ? 12 : 70;
  for (let i=0; i<candidates.length; i+=batchSize) {
    const batch = candidates.slice(i,i+batchSize);
    progress("正在用 AI 提取原文标题 · " + Math.min(i+batchSize,candidates.length) + " / " + candidates.length);
    if (fragments?.size) {
      // Starts have already been located. Ask only where each printed name
      // ends, with small relative IDs. An invalid answer cannot replace a
      // source name with new wording or invalidate other exact quotes.
      const prompt = '每行均已确认是原书章首，但章名和正文第一句间的换行丢失了。请逐项截取从章号到章名结束的原文片段，完整保留序号、标点与空格。不补写、不改字。若章号后直接开始叙述，返回章号即可。仅输出 JSON {"headings":[{"id":1,"quote":"第一章：雨夜"}]}。';
      const matches = await ask(prompt,{ sourceStart:batch[0].line,
        candidates:batch.map((c,j)=>({id:j+1,text:c.text})) },data=>{
        const results = [];
        for (const [j,c] of batch.entries()) {
          const quote = data.headings.find(h=>Number(h.id)===j+1)?.quote;
          if (!c.prefix || typeof quote !== "string" || quote.length > 45 || !quote.startsWith(c.prefix) ||
              !c.text.startsWith(quote) || !lines[c.line-1].includes(quote) || /[。；]|[，,].{4,}$/u.test(quote)) continue;
          results.push({line:c.line,quote,numbered:true});
        }
        if (results.length < batch.length / 2) throw Error();
        return results;
      },()=>[]);
      confirmed.push(...matches);
      continue;
    }
    const found = await ask(extractPrompt, { sourceStart:batch[0].line,
      candidates:batch.map(({line,text}) => ({line,text})) }, data => {
      if (!Array.isArray(data.headings)) throw Error();
      let last = 0;
      return data.headings.map(({line,quote,body}) => {
        const item = batch.find(x=>x.line===line);
        if (!item || line <= last || typeof quote !== "string" || !quote.trim() ||
            quote.length > 64 || !item.text.startsWith(quote) || !lines[line-1].includes(quote) ||
            (item.prefix ? !quote.startsWith(item.prefix) : quote !== item.text) ||
            (quote.length > 13 && /[。；]|[，,].{4,}$/u.test(quote)) ||
            (body && !item.text.slice(quote.length).trimStart().startsWith(body))) throw Error();
        last = line;
        return {line, quote, numbered:!!item.prefix};
      });
    });
    confirmed.push(...found);
  }
  // A lone quoted sentence is not evidence of a table of contents.
  if (!fragments?.size && (confirmed.length < 2 || (!confirmed.some(x=>x.numbered) && confirmed.length < 3))) return 0;
  for (const {line,quote} of confirmed) required.set(line,quote);
  return confirmed.length;
}
