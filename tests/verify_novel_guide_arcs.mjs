import assert from "node:assert/strict";
import { guideArcs } from "../src/modules/novels/server/guide-arcs.js";

const scenes = [
  [1, 2, "接到委托", "许秋接到河口测绘的委托。"],
  [2, 4, "大雾", "许秋和林弋因浓雾被困在渡口。"],
  [2, 8, "测绘完成", "雾散之后，林弋测完最后一处浅滩。"],
  [2, 9, "求救信号", "林弋看见上游传来求救信号。"],
  [3, 5, "转向上游", "许秋与林弋循信号找到搁浅的船。"],
  [5, 7, "平安返航", "许秋带着获救的船员返回渡口。"]
];
const events = scenes.map(([chapter, paragraph, title, text], i) => ({
  id: "p" + i, chapter, paragraph, title, text, evidence: text, status: "confirmed", people: ["许秋", "林弋"]
}));
const story = [{ chapter: 2, text: "测绘完成后，上游传来求救信号。" }, { chapter: 7, text: "不在本次范围内。" }];
const part = (text, ...eventIds) => ({ text, eventIds });
const expected = [
  { title: "河口测绘", paragraphs: [
    part("许秋接下测绘委托，却与林弋一同遇上大雾，滞留渡口。", "p0", "p1"),
    part("雾散后，林弋测完了最后一处浅滩。", "p2")
  ] },
  { title: "上游救援", paragraphs: [
    part("林弋发现求救信号，两人循迹找到搁浅的船。许秋带着获救的船员返回渡口。", "p3", "p4", "p5")
  ] }
];
const ids = arcs => arcs.flatMap(arc => arc.paragraphs.flatMap(p => p.eventIds));
const cleanIds = events.map(e => e.id);
const mixed = [events[0], events[3], events[1], events[2], events[4], events[5], events[4], null,
  { ...events[1], id: "rumour", status: "reported" },
  { ...events[2], id: "guess", status: "inferred" },
  { ...events[3], id: "unverified", evidence: "" }];
const snapshot = structuredClone(mixed);
const calls = [];
const arcs = await guideArcs(story, mixed, {
  ask(system, input, options) {
    calls.push({ system, input, options });
    return { arcs: expected };
  }
});
assert.deepEqual(mixed, snapshot);
assert.deepEqual(arcs, expected, "one chapter can end one arc and begin another spanning multiple chapters");
assert.equal(calls.length, 1);
assert.deepEqual(calls[0].input.events.map(row => row.id), cleanIds);
assert.deepEqual(calls[0].input.story, [story[0]]);
assert.deepEqual(calls[0].input.events[0].people, events[0].people);
const { format, maxTokens, instruction } = calls[0].options;
assert.equal(format.type, "json_schema");
assert(format.json_schema.strict && maxTokens > 0 && instruction);
const root = format.json_schema.schema, section = root.properties.arcs.items;
const paragraph = section.properties.paragraphs.items;
for (const schema of [root, section, paragraph]) {
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, Object.keys(schema.properties));
}
assert.equal(paragraph.properties.eventIds.items.type, "string");

// Single-chapter input is enough for multiple stages. Whole blocks and ids
// may arrive out of order, but the chapter order must never be reversed.
const reordered = structuredClone(expected).reverse();
reordered[0].title = "第二篇：上游救援";
reordered[1].paragraphs.reverse();
reordered[1].paragraphs[1].eventIds = ["p1", "p0", "p0"];
assert.deepEqual(await guideArcs([], events.map((e, i) => ({ ...e, chapter: 1, paragraph: i + 1 })), {
  ask: () => ({ arcs: reordered })
}), expected);

// Omitted turns reappear in their original position. Never silently attribute
// a missing id to the prose around it, or reuse it for a second paragraph.
const partial = await guideArcs([], events, { ask: () => ({ arcs: [{
  title: "河口之行", paragraphs: [
    part("接到测绘委托。", "p0"),
    part("引用中夹带了外部事件。", "p1", "alien"),
    part("中间缺一项。", "p1", "p3"),
    part("重复使用已引用事件。", "p0", "p1"),
    part("两人在上游找到搁浅的船。", "p3", "p4"),
    part("许秋护送船员返回。", "p5")
  ]
}] }) });
assert.deepEqual(ids(partial), cleanIds);
assert.equal(partial.length, 1);
assert.deepEqual(partial[0].paragraphs.slice(1, 3), [part(events[1].text, "p1"), part(events[2].text, "p2")]);
assert.equal(partial[0].paragraphs.at(-1).text, "许秋护送船员返回。");
for (const ask of [undefined, () => null, () => ({ arcs: {} }), () => { throw new Error("offline"); }]) {
  const fallback = await guideArcs(story, mixed, { ask });
  assert.deepEqual(ids(fallback), cleanIds);
  assert.deepEqual(fallback.flatMap(arc => arc.paragraphs.map(p => p.text)), events.map(row => row.text));
}
let asked = false;
const none = { ask() { asked = true; } };
assert.deepEqual(await guideArcs(story, [null, { ...events[0], status: "reported" }], none), []);
assert.deepEqual(await guideArcs(story, [events[0]], none), [
  { title: events[0].title, paragraphs: [part(events[0].text, "p0")] }
]);
assert.equal(asked, false);
await assert.rejects(guideArcs(story, events, { ask() { throw new DOMException("cancel", "AbortError"); } }),
  { name: "AbortError" });

// The transport boundary is unrelated to narrative structure. A long phase
// may continue through several batches, all within one catalogue entry.
const serial = Array.from({ length: 460 }, (_, i) => ({
  ...events[1], id: "reading-" + i, paragraph: i + 1, text: "林弋记录第" + (i + 1) + "处航标的方位。",
  evidence: "他在第" + (i + 1) + "处航标旁停下，核对罗盘的读数。"
}));
const longStory = [{ chapter: 2, text: "测量航道，抵达终点。" }];
const inputs = [], messages = [];
const long = await guideArcs(longStory, serial, {
  progress: message => messages.push(message),
  ask(_, input) {
    inputs.push(input);
    const paragraphs = [];
    for (let i = 0; i < input.events.length; i += 5) {
      const group = input.events.slice(i, i + 5).map(row => row.id);
      paragraphs.push(part("航标位置记录 " + group[0], ...group));
    }
    return { arcs: [{ title: input.previous?.title || "航标测量", paragraphs }] };
  }
});
assert(inputs.length > 1 && inputs.length < 8);
assert.equal(messages.length, inputs.length);
assert(inputs.every(input => JSON.stringify(input).length <= 16000));
assert(inputs.every(input => !input.story), "a split chapter cannot disclose a future batch in a synopsis");
assert(!inputs[0].previous);
assert(inputs.slice(1).every(input => input.previous.title === "航标测量" && input.previous.text));
assert.equal(long.length, 1);
assert.deepEqual(ids(long), serial.map(row => row.id));
assert.deepEqual(inputs.flatMap(input => input.events.map(row => row.id)), ids(long));
// Recover from a reply that skipped a turn and treated a returning motif
// as the title of two different periods. Valid replies need no extra call.
let retries = 0;
const revised = await guideArcs(story, events, { ask(_, input, options) {
  assert.deepEqual(input.events.map(event => event.id), cleanIds);
  if (retries++) {
    assert(options.instruction.includes("p4") && options.instruction.includes("测绘"));
    return { arcs: expected };
  }
  return { arcs: [
    { title: "测绘", paragraphs: [expected[0].paragraphs[0]] },
    { title: "抵达", paragraphs: [expected[0].paragraphs[1]] },
    { title: "测绘", paragraphs: [part("听到声音。", "p3"), part("护送返航。", "p5")] }
  ] };
} });
assert.deepEqual(revised, expected);
assert.equal(retries, 2);

// Reorganizing the outline must preserve the exact prose and citations.
// The phase boundary falls inside chapter 2 and both phases cross chapters.
const pieces = events.map(event => ({ title: event.title, paragraphs: [part(event.text, event.id)] }));
for (const headings of [
  [{ id: 1, title: "河口的测绘任务" }, { id: 4, title: "上游的求救信号" }],
  [{ id: 2, title: "遗漏开头" }],
  [{ id: 1, title: "开头" }, { id: 3, title: "结局" }, { id: 2, title: "错序" }],
  [{ id: 1, title: "河口" }, { id: 99, title: "越界" }],
  [{ id: 1, title: "河口" }, { id: 4, title: "河口" }]
]) {
  const arcs = await guideArcs(story, events, { ask(_, input) {
    if (input.events) return { arcs: pieces };
    assert.deepEqual(input.outline.map(row => row.id), [1, 2, 3, 4, 5, 6]);
    return { headings };
  } });
  if (headings[0].title === "河口的测绘任务") {
    assert.deepEqual(arcs.map(a => a.title), headings.map(row => row.title));
    assert.deepEqual(arcs.map(a => a.paragraphs.length), [3, 3]);
  } else assert.deepEqual(arcs, pieces);
  assert.deepEqual(arcs.flatMap(row => row.paragraphs), pieces.flatMap(row => row.paragraphs));
}

// Even two paragraphs per heading can represent a single ongoing task.
// The outline editor must decide from the story without seeing the old
// captions or any catalogue positions.
const pairs = [0, 2, 4].map(i => ({
  title: "临时场景" + i, paragraphs: pieces.slice(i, i + 2).flatMap(a => a.paragraphs)
}));
let outlines = 0;
const stages = await guideArcs(story, events, { ask(_, input) {
  if (input.events) return { arcs: pairs };
  outlines++;
  assert.deepEqual(input.outline, events.map((e, i) => ({ id: i + 1, text: e.text })));
  return { headings: [{ id: 1, title: "河口测绘" }, { id: 4, title: "上游救援" }] };
} });
assert.equal(outlines, 1);
assert.deepEqual(stages.map(a => a.paragraphs.length), [3, 3]);
assert.deepEqual(stages.flatMap(a => a.paragraphs), pairs.flatMap(a => a.paragraphs));
assert.deepEqual(ids(stages), cleanIds);
await assert.rejects(guideArcs(story, events, { ask(_, input) {
  if (input.events) return { arcs: pairs };
  throw new DOMException("cancel", "AbortError");
} }), { name: "AbortError" });

console.log("PASS novel arcs, natural chapter crossings, source order, anchored fallback and bounded continuation");
