import assert from "node:assert/strict";
import { recoverNarrative, editNarrative } from "../src/modules/novels/server/guide-narrative.js";
import { guideOverview } from "../src/modules/novels/server/guide-overview.js";
import { guidePeople } from "../src/modules/novels/server/guide-people.js";
import { synthesisFormat } from "../src/modules/novels/server/guide-facts.js";
import { worldBookJson } from "../public/modules/novels/guide-glossary.js";

const text = "十年后，陆云终于渡海回乡。";
const story = [1, 2, 3, 4].map(chapter => ({ chapter, text: chapter === 1 ? "陆云离开村子。" : "" }));
const source = { 2: text, 3: "下次见，感谢订阅。", 4: "完" };
const event = chapter => ({ chapter, status: "confirmed", evidence: text, title: "返乡", text });
const notes = [{ rich: true, story: structuredClone(story), events: [{ ...event(1), text: story[0].text, evidence: "陆云离开村子" }] }];
const read = async function* (chapter) {
  assert.notEqual(chapter, 1);
  yield { chapter, firstParagraph: 9, text: source[chapter] };
};
await recoverNarrative(story, notes, { read, progress() {}, async ask(_, { part }, { format }) {
  assert.equal(format.json_schema.name, "chapter_review");
  return { story: [{ chapter: part.chapter, text: part.chapter === 4 ? "" : text }], events: [event(part.chapter)] };
} });
assert.deepEqual(story.map(row => row.text), ["陆云离开村子。", text, "", ""]);
assert.deepEqual(notes[0].events.map(row => row.chapter), [1, 2]);
assert.equal(notes[0].events[1].paragraph, 9);

// A catalogue entry may span many distinct turns. A bad optional edit
// cannot erase the original material or move facts from another chapter.
for (const selection of [[1, 2, 3, 4, 5, 6], [2, 5], [2, 7], [4, 300], []]) {
  const chapters = story.slice(0, 2).map(r => ({ ...r }));
  const original = Array.from({ length: 7 }, (_, index) =>
    ({ ...event(index === 6 ? 2 : 1), paragraph: index + 1, text: "发生变化" + index + "。" }));
  const parts = [{ rich: true, story: chapters, events: structuredClone(original) }];
  await editNarrative(chapters, parts, { progress() {}, async ask(_, data) {
    return { story: [{ chapter: 1, ids: selection, text: "多次渡海，最终归来。" }],
      events: data.chapters[0].events.map(e => ({ ...e, text: "渡河经过。" })) };
  } });
  const kept = selection.length === 2 && selection.includes(5) ? [2, 5, 7] : [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(parts[0].events.map(row => row.paragraph), kept);
  assert.deepEqual(parts[0].events.at(-1), original.at(-1));
}

const people = [{ name: "陆云", role: "船长", chapter: 1, arc: "回乡" },
  { name: "江岚", role: "副手", chapter: 1 }];
const input = [{ characters: people, story: [], events: [], relationships: [] }];
const chapter = { chapter: 1, firstParagraph: 10, text: "……\n\n陆云是这艘船的船长。" };
const result = await guidePeople(input, {
  async *read(c) { assert.equal(c, 1); yield chapter; },
  async ask(_, payload) {
    if (payload.uncited) {
      assert.equal(synthesisFormat(payload).json_schema.name, "profile_sources");
      return { sources: [{ id: 12, evidence: chapter.text }, { id: 1, evidence: "陆云是这艘船的船长" },
        { id: 2, evidence: "江岚掌舵三十年" }] };
    }
    return null;
  }
});
assert.deepEqual(result.characters.find(p => p.name === "陆云").sources, [
  { evidence: "陆云是这艘船的船长", paragraph: 11, chapter: 1 }
]);
assert.deepEqual(result.characters.find(p => p.name === "江岚").sources, []);

const settings = Array.from({ length: 21 }, (_, i) => ({
  topic: "渡口" + i, category: "地点", text: "摆渡船在渡口" + i + "停靠。", chapter: i + 1,
  evidence: "只在码头交班，不得写进导出文件。", paragraph: 12
}));
const events = [{ ...event(2), id: "e2", people: ["陆云"] }];
const ids = [1, 22];
const good = { title: "靠船出行的海岛", text: "岛民依靠渡船出行，陆云也乘船返乡。", ids, status: "inferred" };
const { world, worldOverview } = await guideOverview(settings, events, people, {
  async ask(_, payload) {
    assert.equal(synthesisFormat(payload).json_schema.name, "world_overview");
    return { sections: [good, { ...good, text: "重复标题。" },
      { ...good, title: "错误年代", text: "故事发生在1985年。" },
      { ...good, title: "错误地域", text: "小说发生在挪威。" },
      { ...good, title: "虚构角色经历", text: "江岚在这里接任船长。" },
      { ...good, title: "虚构出处", text: "码头很大。", ids: [45] },
      { ...good, title: "没有设定", text: "陆云回乡。", ids: [22] }],
      lookup: [{ id: 1, keywords: ["摆渡船", "摆渡船", "未知别名", "渡口0", "学校"] }] };
  }
});
assert.equal(world.length, 21);
assert.deepEqual(world[0].keywords, ["渡口0", "摆渡船"]);
assert.deepEqual(worldOverview, [{ title: good.title, text: good.text, status: "inferred", entryIds: ["w1"], eventIds: ["e2"] }]);
world[1].text += "{{user}}";
world[1].keywords.push("/unsafe/", "{{name}}");
const file = worldBookJson(world);
assert.equal(Object.keys(file.entries).length, 21);
assert.equal(file.entries[0].matchWholeWords, false);
assert.deepEqual(file.entries[1].key, ["渡口1"]);
assert(!/写进导出文件|\{\{user|\{\{name|\/unsafe\//u.test(JSON.stringify(file)));
console.log("PASS narrative recovery, long chapters, profile source repair, setting scope and world book export");
