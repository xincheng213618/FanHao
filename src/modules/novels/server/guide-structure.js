import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

export const articleVersion = 3;
const text = value => typeof value === "string" && value.trim();
const references = (ids, valid) => Array.isArray(ids) && new Set(ids).size === ids.length && ids.every(id => valid.has(id));

// v2 was published incrementally. Do not invent empty sections for an old book
// or confuse an absent property with a deliberately empty v3 result.
export function verifyArticle(guide) {
  const strict = guide.analysisVersion === articleVersion;
  assert(strict || guide.analysisVersion === 2, "未知的导读版本");
  for (const field of ["arcs", "worldOverview", "worldGroups", "characterGroups"]) {
    if (strict || Object.hasOwn(guide, field)) assert(Array.isArray(guide[field]), "缺少导读栏目或格式错误 " + field);
  }

  const confirmed = guide.events.filter(e => e.status === "confirmed").map(e => e.id);
  const events = new Set(confirmed);
  if (guide.arcs) {
    assert(events.size === confirmed.length && confirmed.every(text), "剧情事件编号缺失或重复");
    const sequence = [];
    for (const arc of guide.arcs) {
      assert(text(arc?.title) && Array.isArray(arc.paragraphs) && arc.paragraphs.length, "剧情篇章缺少标题或内容");
      for (const section of arc.paragraphs) {
        assert(text(section?.text) && Array.isArray(section.eventIds) && section.eventIds.length, "剧情段落缺少事件依据");
        for (const id of section.eventIds) sequence.push(id);
      }
    }
    assert(isDeepStrictEqual(sequence, confirmed), "剧情篇章的事件有遗漏、重复或顺序错误");
  }

  const settings = new Set(guide.world.map(row => row.id).filter(text));
  if (guide.worldOverview || guide.worldGroups) {
    assert(guide.world.length === settings.size, "设定编号缺失或重复");
    for (const row of guide.worldOverview || []) {
      assert(text(row?.title) && text(row.text) && references(row.entryIds, settings) && row.entryIds.length &&
        references(row.eventIds, events), "概述的设定或事件依据缺失、重复或引用错误");
    }
  }
  const names = new Set(guide.characters.map(row => row.name));
  for (const [groups, field, labels] of [[guide.worldGroups, "entryIds", settings], [guide.characterGroups, "names", names]]) {
    const seen = new Set();
    for (const group of groups || []) {
      assert(text(group?.title) && Array.isArray(group[field]) && group[field].length >= (strict ? 2 : 1),
        "目录分组缺少标题或成员不足");
      for (const label of group[field]) {
        assert(labels.has(label) && !seen.has(label), "目录分组重复或引用错误");
        seen.add(label);
      }
    }
  }
  return { version: guide.analysisVersion, arcs: guide.arcs?.length, overview: guide.worldOverview?.length,
    worldGroups: guide.worldGroups?.length, characterGroups: guide.characterGroups?.length };
}
