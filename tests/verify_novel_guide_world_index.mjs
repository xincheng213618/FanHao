import assert from "node:assert/strict";
import { groupWorld } from "../src/modules/novels/server/guide-world-index.js";

const sample = [
  ["二级引水员", "二级引水员可以在夜间护送船只。"],
  ["一级引水员", "一级引水员只可参加日间护航。"],
  ["三级引水员", "三级引水员负责带队穿过风暴区。"],
  ["东港灯塔", "东港灯塔开放时方准进港。"],
  ["东港航道", "潮水上涨时东港航道封闭。"],
  ["远山学院招生", "远山学院每年公开招生。"],
  ["白岩学院招生", "白岩学院推荐入学，无公开招生。"]
].map(([topic, text], i) => ({ id: "w" + (i + 1), topic, text, category: "制度与规则",
  evidence: text, keywords: [topic] }));
const before = structuredClone(sample);
const progress = [];
let received;
const result = await groupWorld(sample, {
  progress: note => progress.push(note),
  ask: (prompt, input, options) => {
    received = { prompt, input, options };
    return { groups: [
      { title: "制度与规则", entryIds: ["w1", "w2", "w3"] },
      { title: "不存在的王朝", entryIds: ["w1", "w2"] },
      { title: "引水员等级", entryIds: ["w2", "w4"] },
      { title: "引水员等级划分", entryIds: ["w2", "w1", "w3", "w2", "w777"] },
      { title: "东港进出限制", entryIds: ["w3", "w4", "w5"] },
      { title: "远山学院招生制度", entryIds: ["w6", "w7"] },
      { title: "学院招生制度", entryIds: ["w6", "w7"] }, null
    ] };
  }
});
assert.deepEqual(sample, before);
assert.deepEqual(received.input.entries.map(row => row.id), sample.map(row => row.id));
assert(!JSON.stringify(received.input).includes("制度与规则"));
assert.equal(received.options.format.type, "json_schema");
const schema = received.options.format.json_schema;
assert.equal(schema.name, "world_index");
assert.equal(schema.strict, true);
assert.equal(schema.schema.additionalProperties, false);
assert.equal(schema.schema.properties.groups.items.additionalProperties, false);
assert.equal(schema.schema.properties.groups.items.properties.entryIds.items.type, "string");
assert(progress.length);
assert.deepEqual(result, [
  { title: "引水员等级划分", entryIds: ["w2", "w1", "w3"] },
  { title: "东港进出限制", entryIds: ["w4", "w5"] }
]);

let calls = 0;
for (const short of [[], [sample[0]], [sample[0], sample[0]], [null]]) {
  assert.deepEqual(await groupWorld(short, { ask: () => calls++ }), []);
}
assert.equal(calls, 0);
for (const ask of [() => null, () => { throw new Error("服务不可用"); },
  () => ({ groups: "格式错误" }), () => ({ groups: [] }),
  () => ({ groups: [{ title: "引水员", entryIds: ["w1", "w1", "w778", 2] }] })]) {
  assert.deepEqual(await groupWorld(sample, { ask }), []);
}

// A large family can span several model requests. Each ID is retained
// once, without asking the model to summarize or discard any member.
const long = Array.from({ length: 181 }, (_, i) => ({ id: "w" + (i + 1),
  topic: "浮空城第" + (i + 1) + "层", text: "进入这层需要出示本层通行证。" }));
const lengths = [];
const groups = await groupWorld(long, { ask: (_, input) => {
  lengths.push(JSON.stringify(input).length);
  return { groups: [{ title: "浮空城各层准入条件", entryIds: input.entries.map(row => row.id) }] };
} });
assert(lengths.length > 1 && lengths.every(length => length <= 13500));
assert.deepEqual(groups, [{ title: "浮空城各层准入条件", entryIds: long.map(row => row.id) }]);
console.log("PASS work-specific world index, ordered levels, separate institutions and scoped references");
