import { catalogParagraphs, forumBodyLine } from "./catalog-layout.js";

export function proofSources(chapter) {
  if (!chapter.edition) return [{ id: chapter.id, index: chapter.index }];
  const { row, edition } = chapter;
  const blocks = [];
  for (let i = row.source; i < edition.sources.length && edition.sources[i].start < row.end; i++) {
    blocks.push(edition.sources[i]);
  }
  return blocks;
}

// Proofs are persisted by immutable source id. Equal paragraph counts alone
// do not identify an edition when the cuts moved inside a source paragraph.
export function matchesProofLayout(proof, block) {
  if (!proof) return false;
  if (!block) return !proof.cuts?.length;
  const cuts = block.cuts || [];
  return proof.size === block.end - block.start - Number(Boolean(block.restoreTitle))
    && (proof.cuts?.length || 0) === cuts.length && cuts.every((cut, i) => cut === proof.cuts[i]);
}

// Preserve the numbering used by the catalogue. A paragraph omitted by an
// edited catalogue cannot be joined to its neighbour in the reading edition.
export function applyProofs(chapter, proofs, review = null) {
  const { edition, row } = chapter;
  if (!proofs?.some(Boolean)) return null;
  const raw = !edition && proofs.find(p => p?.chapterId === chapter.id);
  let lines;
  try {
    lines = catalogParagraphs(chapter.content, raw?.cuts?.map(n => n - (raw.cutOffset || 0)));
  } catch { return null; }
  const omitted = new Set(edition?.omit);
  const output = [];
  let cursor = 0;
  for (const block of proofSources(chapter)) {
    const proof = proofs.find(p => p?.chapterId === block.id);
    const first = edition ? block.start + Number(Boolean(block.restoreTitle)) : 0;
    const end = edition ? block.end : lines.length;
    if (!proof || (edition && !matchesProofLayout(proof, block)) || proof.size !== end - first
        || !Array.isArray(proof.joins) || !Array.isArray(proof.changes)
        || proof.changes.some(pair => !Array.isArray(pair) || typeof pair[1] !== "string")) return null;
    const joins = new Set(proof.joins), changes = new Map(proof.changes);
    let previous = null;
    for (let j = edition ? Math.max(row.start, block.start) : 0; j < (edition ? Math.min(row.end, end) : end); j++) {
      if (omitted.has(j)) continue;
      const i = j - first;
      const original = lines[cursor++];
      let text = changes.get(i) ?? original;
      if (row?.forumPost) text = forumBodyLine(text);
      if (row?.headingPrefix && j === row.start && changes.has(i)) {
        if (!text.startsWith(row.headingPrefix)) return null;
        text = text.slice(row.headingPrefix.length).trimStart();
      }
      if (text && previous === i - 1 && joins.has(i)) {
        output[output.length - 1] += text;
        review?.at(-1).before.push(original);
        if (review) review.at(-1).after += text;
      } else {
        review?.push({ before: [original], after: text, number: cursor, index: output.length });
        if (text) output.push(text);
      }
      previous = text ? i : null;
    }
  }
  return cursor === lines.length && output.length ? output : null;
}
