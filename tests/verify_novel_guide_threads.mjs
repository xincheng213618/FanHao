import assert from "node:assert/strict";
import { cleanEvents, guideThreads, nameEvents } from "../src/modules/novels/server/guide-threads.js";

const voyage = [
  { id: "s2", chapter: 1, title: "封港", text: "雾灯熄灭，辛澜下令停航。", people: ["辛澜"],
    status: "confirmed", evidence: "灯灭了。辛澜升起停航旗。", paragraph: 7 },
  { id: "m1", chapter: 1, title: "卖船", text: "金叔卖了旧船。", people: ["金叔"],
    status: "confirmed", evidence: "金叔在栈桥上交了船契。" },
  { id: "s11", chapter: 3, title: "封港", text: "辛澜与余照决定合力修灯。", people: ["余照", "辛澜"],
    status: "confirmed", evidence: "辛澜搭了把手，和余照抬着梯子往塔楼走。" },
  { id: "r", chapter: 4, title: "传闻", text: "传言灯油被人调换。", people: ["辛澜"],
    status: "reported", evidence: "有人说灯油早就被换过。" },
  { id: "i", chapter: 4, title: "怀疑", text: "辛澜怀疑余照知情。", people: ["辛澜", "余照"],
    status: "inferred", evidence: "余照怕是早就知道了吧。" },
  { id: "9", chapter: 5, title: "启航", text: "余照点亮雾灯，辛澜带船队出港。", people: ["余照", "辛澜"],
    status: "confirmed", evidence: "余照举起火种，雾灯重新亮了。辛澜挥手，船队出了港。" }
];

const [first, market, repair, rumour, , last] = voyage;
const noisy = [null, {}, { ...first, id: "" }, { ...first, evidence: "" }, { ...first, chapter: 0 },
  { ...first, status: "unknown" }, { ...first, people: ["辛澜", " 辛澜 ", null] },
  { ...first, text: "重复 id" }, { ...first, id: "copy", chapter: 2 }, market, repair,
  { ...repair, id: "replay", text: "辛澜与余照决定合力修灯", people: ["辛澜", "余照"] },
  { ...repair, id: "again", chapter: 4, evidence: "梯子又倒了，两人只得重新抬来。" },
  { ...rumour, id: "also", text: "传言灯油被人调换。", status: "inferred" }, rumour, last];
const before = structuredClone(noisy);
const cleaned = cleanEvents(noisy);
assert.deepEqual(noisy, before);
assert.deepEqual(cleaned.map(row => row.id), ["s2", "m1", "s11", "again", "also", "r", "9"]);
assert.deepEqual(cleaned[0], first, "keep the first source anchor");
assert.deepEqual(cleanEvents(cleaned), cleaned);
const recovered = { ...market, paragraph: 3 };
assert.deepEqual(cleanEvents([first, recovered, last]).map(row => row.id), ["m1", "s2", "9"]);
assert.deepEqual(cleanEvents([first, market, last]).map(row => row.id), ["s2", "m1", "9"]);

const aliases = [{ ...repair, people: ["阿照", "余照", "金叔", "老余", "余青", "「小辛」", "Ａ"],
  text: "阿照和小辛搭梯子。", evidence: "阿照叫小辛来搭把手。" }];
const named = nameEvents(aliases, [
  { name: "余照", aliases: "阿照、老余、余青" },
  { name: "辛澜", aliases: "小辛,A" },
  { name: "余青", aliases: "老余" }
]);
assert.deepEqual(named, [{ ...aliases[0], people: ["余照", "金叔", "老余", "余青", "辛澜"] }]);
assert.equal(aliases[0].people[0], "阿照");

const thread = { title: "雾灯与渡船", text: "辛澜封港后和余照合力修灯，灯亮时船队终于出航。", eventIds: ["s2", "s11", "9"] };
const inputs = [];
const result = await guideThreads(voyage, {
  async ask(_, input) {
    inputs.push(input);
    return { threads: [
      null, {}, { ...thread, text: 3 }, { ...thread, eventIds: ["s2", "s11", "unknown"] },
      { ...thread, eventIds: ["s2", "s2"] }, { ...thread, eventIds: ["s2", "m1"] },
      { ...thread, eventIds: ["s2", "s11", "r"] }, { ...thread, text: "金叔修好雾灯后领船出航。" },
      { ...thread, eventIds: [9, "s2", "s11", "s2"] },
      { title: "灯塔停摆", text: "船队暂停出港，两人修复灯塔。", eventIds: thread.eventIds },
      { title: "出港", text: thread.text, eventIds: ["s2", "9"] }
    ] };
  }
});
assert.deepEqual(inputs.map(input => input.events.map(row => row.id)), [["s2", "m1", "s11", "9"]]);
assert.equal(inputs[0].events[0].evidence, first.evidence);
assert.deepEqual(result, [thread]);

// When the first draft stops at the apparent success, the editor should go
// back to the actual evidence behind the consequences, including late finds.
const rescue = { ...last, id: "s14", paragraph: 36, title: "渡船折返", text: "辛澜折返救下落水人。", evidence: "我回去接他。" };
const verdict = { ...last, id: "s15", paragraph: 48, title: "解除停航令", text: "港务所撤销禁令。", evidence: "今天起，可以正常通航。" };
const ending = [...voyage.slice(0, -1), verdict, { ...last, paragraph: 11 }, rescue];
const story = [{ chapter: 1, text: "渡船因故停航。" }, { chapter: 5, text: "船队出港后救人，港务所解除停航令。" }];
const complete = { title: "渡船复航", text: "雾灯熄灭后辛澜封港，后来带队出港。她折返救人，港务所撤销了禁令。",
  eventIds: ["s2", "9", "s14", "s15"] };
const reviewCalls = [];
const reviewed = await guideThreads(ending, {
  story,
  async ask(_, input) {
    reviewCalls.push(input);
    return input.topics ? { threads: [complete, { ...thread, eventIds: ["s2", "s14", "s15"] }] } : { threads: [thread] };
  }
});
assert.deepEqual(reviewed, [complete]);
assert.equal(reviewCalls[0].ending, story.at(-1).text);
assert.deepEqual(reviewCalls[1].events.slice(-3).map(row => row.id), ["9", "s14", "s15"]);
assert.deepEqual(await guideThreads(ending, {
  story, ask: (_, input) => input.topics ? null : { threads: [thread] }
}), [thread], "an unavailable review should retain the cited draft");

// A quoted name cannot replace the full cast. Verify that the editor gets
// both participants and can correct an unsupported time reference in context.
const implicit = { ...repair, text: "辛澜请她修灯。", evidence: "辛澜向她招手，请她一起去修灯。" };
const dated = { ...thread, text: "三年前，辛澜封港后与余照修好雾灯，船队出港。" };
const checks = [];
assert.deepEqual(await guideThreads([first, implicit, last], {
  ask(_, input) {
    checks.push(input);
    return { threads: [input.topics ? thread : dated] };
  }
}), [thread]);
assert.equal(checks.length, 2);
assert.deepEqual(checks[0].events[1].people, implicit.people);
assert.deepEqual(checks[1].topics, [dated]);
const circular = { ...thread, text: "辛澜和余照合力修好雾灯，辛澜和余照合力修好雾灯，船队出港。" };
assert.deepEqual(await guideThreads(voyage, {
  ask: (_, input) => ({ threads: [input.topics ? thread : circular] })
}), [thread]);
const longTitle = { ...thread, title: "引航雾灯的修复与渡船复航" };
assert.deepEqual(await guideThreads(voyage, {
  ask: (_, input) => ({ threads: [input.topics ? { ...thread, eventIds: ["s2", "s11"] } : longTitle] })
}), [longTitle], "a style edit must not lose the supported ending");

// The leading account can coexist with any number of distinct, independently
// sourced developments. A second look must not split it into smaller parts.
const changes = [
  ["渡船复航", "渡船因浓雾停航", "浓雾散去，渡船恢复通航"],
  ["旧桥修复", "旧桥被洪水冲毁", "工匠重建桥面"],
  ["渔场划界", "两村争执渔场边界", "渔民协商划定水域"],
  ["灯塔移交", "守灯人申请退休", "新学徒接管灯塔"],
  ["货运合同", "商行撤回货运订单", "船行与粮铺另订合约"],
  ["船厂迁址", "船坞因淤积停工", "船厂迁往下游"]
];
const threads = changes.map(([title, a, b], i) => ({
  title, text: a + "，" + b + "。", eventIds: ["start-" + i, "end-" + i]
}));
const episodes = changes.flatMap(([, a, b], i) => [a, b].map((text, j) => ({
  ...first, id: threads[i].eventIds[j], chapter: i ? 2 * i + j : (j ? 12 : 1),
  title: threads[i].title, text, evidence: text + "。", people: []
})));
let requests = 0;
assert.deepEqual(await guideThreads(episodes, {
  ask() { requests++; return { threads }; }
}), threads);
assert.equal(requests, 1, "a fully sourced set needs no extra pass");
const primary = threads.slice(0, 4);
const supplementCalls = [];
assert.deepEqual(await guideThreads(episodes, {
  ask(_, input) {
    supplementCalls.push(input);
    if (!input.supplement) return { threads: primary };
    return { threads: [
      { ...threads[4], title: primary[0].title + "支线", text: "浓雾散去后，渡船又开始通航。" },
      { ...threads[4], eventIds: ["start-4", "unverified"] },
      ...threads.slice(4), ...primary
    ] };
  }
}), threads);
assert.equal(supplementCalls.length, 2);
assert.deepEqual(supplementCalls[1].events.map(row => row.chapter), [8, 9, 10, 11]);
assert.deepEqual(await guideThreads(episodes, {
  ask: (_, input) => input.supplement ? null : { threads: primary }
}), primary, "optional additions cannot block the main account");

let called = false;
for (const part of [[], [first], [first, market], [first, rumour]]) {
  assert.deepEqual(await guideThreads(part, { ask() { called = true; } }), []);
}
assert.equal(called, false);
for (const reply of [null, {}, { threads: "invalid" }, new Error("model unavailable")]) {
  assert.deepEqual(await guideThreads(voyage, { ask() { if (reply instanceof Error) throw reply; return reply; } }), []);
}

// Force several levels of reduction. A midpoint discovery and the ending
// must reach the final request as original evidence with original event ids.
const serial = Array.from({ length: 2600 }, (_, i) => ({ ...first, chapter: i + 1, id: "harbor-" + (i + 1),
  text: "渡船第" + (i + 1) + "次靠岸，辛澜记录水位。", evidence: "第" + (i + 1) + "次靠岸，水尺比昨天低了一指。" }));
const milestones = [serial[0], serial[701], serial.at(-1)];
const calls = [];
const arc = await guideThreads(serial, {
  async ask(_, input) {
    calls.push(input);
    const relevant = input.events.filter(row => milestones.some(m => m.id === row.id));
    if (input.select) {
      // The selector ignores bookends. They must survive every pass anyway.
      const picks = [...relevant, ...input.events].filter(row => row.id !== milestones[0].id && row.id !== milestones[2].id);
      return { eventIds: ["missing", ...picks.slice(0, input.select).map(row => row.id)] };
    }
    return { threads: [{ title: "水位变化", text: "辛澜一再靠岸测量，记下水位的变化。", eventIds: relevant.map(row => row.id) }] };
  }
});
assert(calls.every(input => JSON.stringify(input).length <= 16100));
assert.equal(new Set(calls.flatMap(input => input.events.map(row => row.id))).size, serial.length);
assert(calls.filter(input => input.events.some(row => row.id === serial[0].id)).length >= 3);
assert.deepEqual(arc[0].eventIds, milestones.map(row => row.id));
for (const m of milestones) assert.equal(calls.at(-1).events.find(row => row.id === m.id).evidence, m.evidence);

// A regional issue can be absent from every global shortlist. Capture it
// during the stage read, keep the overall account first and retain the ids.
const stages = serial.slice(0, 550);
const middle = episodes.slice(8, 10).map((row, i) => ({ ...row, chapter: 250 + i }));
stages.splice(249, 2, ...middle);
const principal = { ...arc[0], eventIds: [stages[0].id, stages.at(-1).id] };
let phaseSeen = false;
const stageInputs = [];
const combined = await guideThreads(stages, {
  story: [{ text: "开端".repeat(6000) }, { text: "结尾".repeat(6000) }],
  ask(_, input) {
    stageInputs.push(input);
    const ids = input.events.map(row => row.id);
    if (input.stage) {
      const visible = middle.every(row => ids.includes(row.id));
      phaseSeen ||= visible;
      return { eventIds: ids.slice(0, 2), threads: visible ? [
        threads[4], { ...threads[5], eventIds: [middle[0].id, "not-in-stage"] }
      ] : [] };
    }
    return { threads: [principal] };
  }
});
assert(phaseSeen);
assert(stageInputs.every(input => JSON.stringify(input).length <= 16000));
assert(middle.every(row => !stageInputs.at(-1).events.some(item => item.id === row.id)));
assert.deepEqual(combined, [principal, threads[4]]);
for (const ask of [() => null, () => ({ eventIds: ["alien"] }), (_, input) => ({ eventIds: input.events.map(row => row.id) })]) {
  assert.deepEqual(await guideThreads(serial, { ask }), []);
}
console.log("PASS novel event cleanup, cited story threads, time and role review, six independent topics and long-book stage recovery");
