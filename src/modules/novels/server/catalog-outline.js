import { seriesHeading } from "../../../../public/modules/novels/catalog-layout.js";

const emptyNotice = /^(?:本章节?|原文|正文|.{0,6}(?:文章|小说|内容))?(?:已经|已被|已)?(?:删除|删去|缺失|丢失|屏蔽)[！!。]*$/u;
export const postStamp = /^\d{4}[.-]\d{1,2}[.-]\d{1,2}\s*发表于/u;

// Legacy imports sometimes put a sentence ("第一节课…" or a numbered
// list item) in the title column. Retain the sentence in the reading view.
export function proseHeading(title) {
  return /^第[一二三四五六七八九十\d]+节课/u.test(title) ||
    (/^序[^章节言幕]/u.test(title) && title.length >= 18 && /[。；]/u.test(title)) ||
    /^第[零〇一二三四五六七八九十百千\d]+章.{6,}[。；].+/u.test(title) ||
    (/^第[零〇一二三四五六七八九十百千\d]+[节部]/u.test(title) &&
      (/[。；]/u.test(title) || (title.length >= 18 && /[，,]/u.test(title)))) ||
    (/^(?:[零〇一二三四五六七八九十百千\d０-９]+[、.．]|后记[：:]|外传|正文|序章|番外)/u.test(title) &&
      (/[。；]|[！？!?][”」』]?$/u.test(title) || (title.length >= 18 && /[，,]/u.test(title))));
}

// The reading pass finds scenes. The editing pass should see those scenes
// together when they belong to a single ordinary-length original chapter.
// For longer or untitled spans, keep the model's proposed transitions, avoiding
// very short fragments on either side. No new boundary is created here.
export function chapterCandidates(notes, lines, required, outline) {
  if (outline.first || notes.length < 2) return notes;
  const offsets = [0, 0];
  for (const line of lines) offsets.push(offsets.at(-1) + line.length);
  if (offsets.at(-1) < 6000) return notes;
  const anchors = [...required.keys()].sort((a, b) => a - b);
  anchors.push(lines.length + 1);
  const result = [];
  let i = 0;
  for (const note of notes) {
    while (anchors[i + 1] <= note.start) i++;
    const left = anchors[i], right = anchors[i + 1];
    const previous = result.at(-1);
    const ordinary = required.get(left) !== "开篇" && offsets[right] - offsets[left] <= 12000;
    if (previous && left !== note.start && (ordinary ||
        offsets[note.start] - offsets[previous.start] < 1800 || offsets[right] - offsets[note.start] < 1500)) {
      previous.event = (previous.event + " " + note.event).slice(0, 750);
    } else result.push({ ...note });
  }
  return result;
}

// Only exact, long repetitions are hidden in the reading edition. A source
// export, the original catalogue and even the model input keep both copies.
export function inspectOutline(sources, lines, required, omit) {
  const repeats = [], missing = new Map(), seen = new Map(), breaks = new Set();
  const series = [...required.values()].map(seriesHeading).filter(Boolean);
  const bound = series.length > 0 && series.length >= required.size / 2;
  const reset = /^第(?:0*1|一)[章话話回節节]/u;
  const restarts = series.filter(s => reset.test(s.number)).length > 1;
  let first, previousVolume;
  const skip = (start, end, reason) => {
    for (let n = start; n < end; n++) omit.add(n);
    repeats.push({ start, end, reason });
  };
  for (const [i, source] of sources.entries()) {
    const { start, end } = source;
    const title = required.get(start);
    const rows = lines.slice(start - 1, end - 1);
    const text = rows.join("\n");
    if (text.length >= 1000 && title) {
      const earlier = seen.get(title);
      if (earlier === text) {
        skip(start, end, "重复章节");
        required.delete(start);
        continue;
      }
      seen.set(title, text);
    }
    if (rows.length >= 16 && rows.length % 2 === 0 && text.length >= 4000 &&
        rows.slice(rows.length / 2).every((line, j) => line === rows[j])) {
      skip(start + rows.length / 2, end, "章内整段重印");
    }
    if (!title || omit.has(start)) continue;
    if (start > 1 && text === title && (postStamp.test(title) || /^全[书文]完[！!。]*$/u.test(title))) {
      required.delete(start);
      if (postStamp.test(title) && sources[i - 1].end - sources[i - 1].start > 1) omit.add(start);
      continue;
    }
    const nextTitle = required.get(sources[i + 1]?.start);
    // Some exports repeat an isolated chapter number before the real
    // chapter. A number with no text must never receive an invented title.
    if (text === title && /^第\s*[零〇一二三四五六七八九十百千\d０-９]+\s*[章回节話话]$/u.test(title)) {
      if (nextTitle === title || nextTitle?.startsWith(title + " ")) {
        required.delete(start);
        omit.add(start);
        continue;
      }
      missing.set(start, title);
    }
    const info = seriesHeading(title);
    if (text === title && info && nextTitle === info.number) {
      omit.add(start);
      required.delete(start);
      required.set(end, title);
      continue;
    }
    if (emptyNotice.test(text)) missing.set(start, title);
    if (!bound) continue;
    // Follow chapter-number resets even when the volume number was copied
    // from the preceding volume. Do not count a stray deletion notice as a reset.
    if (info || /^正文\s*第/u.test(title)) {
      first ??= start;
      if (first === start || reset.test(info?.number || "") ||
          (!restarts && info && previousVolume && info.volume !== previousVolume && !missing.has(start))) {
        breaks.add(start);
      }
      if (info && !missing.has(start)) previousVolume = info.volume;
    }
  }
  return { repeats, missing, first, breaks };
}
