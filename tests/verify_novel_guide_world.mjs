import assert from "node:assert/strict";
import { guideBackground, guideWorld } from "../src/modules/novels/server/guide-world.js";

const gate = { chapter: 2, paragraph: 31, topic: "港湾通行", category: "制度",
  text: "港务署鸣钟后船只方可出港。", evidence: "港务署一日不鸣钟，一日不许出港。" };
const proof = ({ chapter, paragraph, evidence }) => ({ chapter, ...(paragraph == null ? {} : { paragraph }), evidence });
const emergency = { chapter: 7, paragraph: 334, topic: "潮门通行令", category: "制度与规则",
  text: "抢险船可持令牌通行。", evidence: "潮门通行令只发给抢险船，不必候钟。" };
const repeated = { ...gate, chapter: 8, paragraph: 408, text: "港务署鸣钟后船只方可出港", evidence: "所有民船都要等港务署的钟声。" };
const bank = { chapter: 10, topic: "港务署", category: "组织", text: "港务署隶属水司。", evidence: "水司下设港务署。" };
const rumor = { chapter: 10, topic: "禁航传闻", category: "规则", text: "小舟猜测明天又要禁航。", evidence: "小舟猜测，明天大概要禁航了。" };
const scene = { chapter: 11, topic: "这次出港", text: "大志把绳索搭在肩上。", evidence: "大志把绳索搭在肩上。" };
const input = [gate, emergency, repeated, { ...repeated }, bank, rumor, scene, null,
  { ...gate, chapter: 0 }, { ...gate, evidence: "" }, { ...gate, status: "inferred" }];
const before = structuredClone(input);
const progress = [];
const world = await guideWorld(input, {
  progress: value => progress.push(value),
  ask: async (system, { settings }) => {
    assert.match(system, /人物揣测/);
    assert.deepEqual(settings.map(x => x.chapter), [2, 7, 10, 11]);
    assert.equal(settings[0].support, 2);
    assert.deepEqual(settings[0].more, [[repeated.chapter, repeated.evidence]]);
    assert.equal(settings[0].category, "制度与规则");
    assert.equal(settings[0].evidence, gate.evidence);
    return { world: [
      { topic: "港务署", category: "机构", text: bank.text, ids: [3], chapter: 77, evidence: "无从考证" },
      { topic: "潮门通行", category: "制度与规则", text: "普通船只需等港务署鸣钟，持有潮门通行令的抢险船可提前出港。", ids: ["2", 1, 1] },
      { topic: "虚构", text: "虚构", ids: [1, 999] },
      { topic: "虚构", text: "虚构", ids: [] },
      { topic: "虚构", text: "虚构", ids: [true] },
      { topic: "虚构", text: {}, ids: [1] }, null
    ] };
  }
});
assert.deepEqual(input, before);
assert.match(progress[0], /世界观/);
assert.deepEqual(world, [
  { topic: "港务署", category: "组织与势力", text: bank.text, ...proof(bank), sources: [proof(bank)] },
  { topic: "潮门通行", category: "制度与规则", text: "普通船只需等港务署鸣钟，持有潮门通行令的抢险船可提前出港。",
    ...proof(gate), sources: [gate, emergency, repeated].map(proof) }
]);

let calls = 0;
assert.deepEqual(await guideWorld([null, { ...gate, evidence: " " }], { ask: () => calls++ }), []);
assert.equal(calls, 0);
assert.deepEqual(await guideWorld([scene, rumor], { ask: () => ({ world: [] }) }), []);
for (const ask of [async () => null, async () => { throw new Error("模型暂时不可用"); },
  async () => ({ world: [{ topic: "新世界", text: "凭空捏造", ids: [999] }] })]) {
  const fallback = await guideWorld([gate, repeated, rumor, { ...bank, evidence: "仅此一次，明天就归别的衙门管。" }], { ask });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].text, gate.text);
  assert.deepEqual(fallback[0].sources, [proof(gate), proof(repeated)]);
}

const tradition = { chapter: 3, topic: "渡河祭", category: "风俗", text: "民间传说，祭日渡河会失去影子。",
  evidence: "据说，祭日过河的人会丢了影子。" };
const fallback = await guideWorld([gate, { ...emergency, topic: gate.topic }, tradition], { ask: () => null });
assert.equal(fallback.length, 2);
assert.equal(fallback[0].text, gate.text + emergency.text);
assert.equal(fallback[1].text, tradition.text);
assert.equal(fallback[1].category, "文化与术语");

const categories = await guideWorld(["背景", "地理", "组织", "制度", "能力体系", "习俗"].map((category, i) => ({
  ...gate, chapter: i + 1, category, topic: "主题" + i
})), { ask: () => null });
assert.deepEqual(categories.map(row => row.category),
  ["时代与环境", "地点", "组织与势力", "制度与规则", "物品与能力", "文化与术语"]);

// Every observation must reach a batch. Combining across batches must
// preserve the complete set of real sources without another model summary.
const book = Array.from({ length: 450 }, (_, i) => ({
  chapter: i + 1, paragraph: i * 27, topic: "水路调度", category: "制度与规则",
  text: `船闸${i}由水司调度。`, evidence: `第${i}号船闸归水司调度。`
}));
const sizes = [];
const merged = await guideWorld(book, { ask: async (_, { settings }) => {
  sizes.push(settings.length);
  assert.ok(settings.length <= 64);
  assert.ok(JSON.stringify(settings).length <= 14000);
  return { world: [{ topic: "船闸调度", text: "水司负责各船闸的调度。", ids: settings.map(item => item.id) }] };
} });
assert(sizes.length > 1);
assert.equal(merged.length, 1);
assert.deepEqual(merged[0].sources, book.map(proof));

// The catalog can be much longer than the initial screen. One category
// cannot displace the smaller ones, even in a book with many locations.
const places = book.slice(0, 140).map((p, index) => ({
  ...p, category: "地点", topic: "闸门" + index,
  text: `闸门${index}位于河流东岸。`, evidence: `闸门${index}位于河流东岸。`
}));
places.push(...[200, 202, 204, 206].map(chapter => ({ ...bank, chapter })));
const echoes = [];
const all = await guideWorld(places, { ask: (_, { settings }, options) => {
  echoes.push([settings.length, options.maxTokens]);
  return { world: settings.map(item => ({ ...item, ids: [item.id] })) };
} });
assert(echoes.length > 1 && echoes.length < 10);
assert(echoes.every(([length, tokens]) => length <= 32 && tokens <= 4600));
assert.equal(all.length, 141);
assert.equal(all[0].topic, bank.topic);
assert.deepEqual(all[0].sources.map(s => s.chapter), [200, 202, 204, 206]);

// A review omitting several independent constraints must not silently turn
// a world reference into a short summary, or erase an entire category.
const constraints = [
  ["船队赞助", "船队赞助一年一谈，航期结束后另议。"],
  ["领航员签约", "领航员的经纪合同均由行会管理。"],
  ["事故调查", "事故调查先核对出港记录，再询问船员。"],
  ["修船费用", "修船费用统一由港务署支付。"],
  ["潮位记录", "每年潮位记录归属水司档案库。"],
  ["捕捞许可", "捕捞许可只发给正式船员。"],
  ["执勤报酬", "执勤报酬按规定在月末发放。"],
  ["货物验收", "货物验收须经两人签字。"],
  ["值班安排", "值班安排每月由各船队轮换。"],
  ["轮值记录", "轮值记录必须保管十年。"],
  ["水路划分", "水路划分为内河和外河两段。"],
  ["巡航安排", "巡航安排由水司负责。"]
].map(([topic, text], index) => ({ chapter: index + 1, topic, text, category: "制度与规则", evidence: text }));
const index = await guideWorld([...constraints, bank], { ask: (_, { settings }) => ({
  world: settings.slice(0, 3).map(item => ({ ...item, ids: [item.id] }))
}) });
assert.deepEqual(new Set(index.map(item => item.topic)), new Set([...constraints, bank].map(item => item.topic)));
assert.equal(index[1].category, "组织与势力");

// Equal restrictions at different sites and separate ranks under one
// heading are independently navigable, even after an attempted model merge.
const ranks = ["一级水手不得独自出港。", "二级水手可独自出港。", "三级水手可以带领新手出港。"]
  .map((text, i) => ({ chapter: i + 1, topic: "水手资格", category: "制度与规则", text, evidence: text }));
const ports = ["东港码头", "西港码头"].map((topic, i) => ({ chapter: i + 4,
  category: "地点", topic, text: "只许持证水手进入。", evidence: topic + "只许持证水手进入。" }));
const siblings = await guideWorld([...ranks, ...ports], { ask: () => ({ world: [
  { topic: "水手资格", text: "水手按资格分三级。", ids: [1, 2, 3] },
  { topic: "码头", text: "码头只许持证水手进入。", ids: [4, 5] }
] }) });
assert.deepEqual(siblings.map(row => [row.topic, row.text, row.chapter]),
  [...ranks, ...ports].map(row => [row.topic, row.text, row.chapter]));
const badges = ["铜环：不得跨过外堤。", "银环：允许夜间出港。"]
  .map((text, i) => ({ chapter: i + 1, topic: "船队等级", category: "制度", text, evidence: text }));
const named = await guideWorld(badges, { ask: () => ({ world: [
  { topic: "船队等级", text: "船队分为铜环和银环。", ids: [1, 2] }
] }) });
assert.deepEqual(named.map(row => row.text), badges.map(row => row.text));
const missingLabels = await guideWorld(badges, { ask: () => ({ world: [
  { topic: "船队等级", text: "不得跨过外堤。", ids: [1] },
  { topic: "船队等级", text: "允许夜间出港。", ids: [2] }
] }) });
assert.deepEqual(missingLabels, named);

const noise = [
  scene, rumor,
  { ...gate, topic: "叶子", category: "组织", text: "叶子负责管理货仓。", evidence: "叶子负责管理货仓。" },
  { ...gate, topic: "阿叶", category: "组织", text: "阿叶负责管理货仓。", evidence: "阿叶负责管理货仓。" },
  { ...gate, topic: "叶子和报关员的关系", text: "两人每年见一次。", evidence: "两人每年见一次。" },
  { ...gate, topic: "移交机制", text: "所有人都只能由船长指定接班。", evidence: "他指着岸边，要小郑去接班。" },
  { ...gate, topic: "封港制度", text: "一切船只不得进入港区。", evidence: "今晚一切船只不得进入港区。" },
  { ...gate, topic: "手帕", category: "物品", text: "手帕上绣着一头鲸。", evidence: "这条蓝手帕上绣着一头鲸。" },
  { ...gate, topic: "丢失的灯笼", text: "船长怀疑有黑市交易。", evidence: "这一船的灯笼又不见了。" }
];
const magic = { ...gate, topic: "水纹印", category: "能力", text: "使用水纹印必须消耗一枚铜钱。",
  evidence: "施展水纹印必须消耗一枚铜钱。" };
const busy = { ...bank, text: "港务署隶属水司。幕后掌控着海运业所有人的命运。" };
for (const ask of [() => null, (_, { settings }) => ({ world: settings.map(item => ({ ...item, ids: [item.id] })) })]) {
  const output = await guideWorld([...noise, busy, magic], { ask, characters: [{ name: "叶子", aliases: ["阿叶"] }] });
  assert.deepEqual(output.map(item => item.text), [bank.text, magic.text]);
}
const unsupported = { ...bank, text: "港务署隶属水司。但每季度的头一天例外。" };
assert.deepEqual(await guideWorld([unsupported], { ask: () => null }), []);
assert.deepEqual(await guideWorld([gate, magic, bank], { ask: () => ({ world: [] }) }), []);

// A short, literal piece of evidence need not contain a recurring keyword.
// Nearby prose can disambiguate it without becoming part of the saved quote.
const watch = { chapter: 6, paragraph: 63, topic: "雾岬灯塔", category: "地点",
  evidence: "塔边那座白房子", context: "雾岬灯塔每晚都有人值守。塔边那座白房子是换班人的宿舍。",
  text: "雾岬灯塔旁的白房子是换班人的宿舍。" };
let received;
const tower = await guideWorld([watch], { ask: (_, { settings }) => {
  received = settings[0].context;
  return { world: [{ ...watch, ids: [1] }] };
} });
assert.equal(received, watch.context);
assert.deepEqual(tower, [{ topic: watch.topic, text: watch.text, category: watch.category,
  ...proof(watch), sources: [proof(watch)] }]);
assert(!JSON.stringify(tower).includes("每晚都有人值守"));
await guideWorld([{ ...watch, context: "不相关的句子" }], { ask: (_, { settings }) => {
  received = settings[0].context;
  return { world: [] };
} });
assert.equal(received, undefined);

const permits = { ...gate, topic: "出航许可", text: "出航前至少要经过领航员和港务署两道签字。",
  evidence: "出航前至少要经过领航员和港务署两道签字" };
const label = { ...gate, chapter: 3, topic: "船舶命名", text: "港里很少用人名给船舶命名。",
  evidence: "港里很少用人名给船舶命名" };
const probation = { ...gate, chapter: 4, topic: "水手见习制度", text: "所有见习水手随时可被辞退。",
  evidence: "船长告诉我，见习期间表现不好，随时可能让我下船" };
const order = { ...gate, chapter: 5, topic: "通航管控机制", text: "有外客在场时所有船只均不得出海。",
  evidence: "所有船只不得出海。让各队赶紧通知下去" };
const guessed = { ...gate, chapter: 6, topic: "客运专线", text: "每艘游艇负责接驳两位外客。",
  evidence: "我认为每艘游艇负责接驳两位外客" };
const market = { ...gate, chapter: 7, topic: "港区冰鲜集市", text: "港区有冰鲜集市，所有鱼都由商会包销。",
  evidence: "港区冰鲜集市" };
const recovered = await guideWorld([permits, label, probation, order, guessed, market], { ask: () => ({
  world: [
    { topic: "出航许可与船舶命名", text: permits.text + label.text, ids: [1, 2] },
    { ...probation, ids: [3] }, { ...order, ids: [4] }, { ...guessed, ids: [5] }
  ]
}) });
assert.deepEqual(recovered.map(row => row.topic), [permits.topic, label.topic, "水手见习", market.topic]);
assert.equal(recovered[2].text, "「" + probation.evidence + "」");
assert.equal(recovered[3].text, "港区有冰鲜集市。");
// Background review considers material beyond chapter openings. The same
// fictional rule must have two independently locatable sources.
const setting = { chapter: 3, topic: "海岬学院", evidence: "海岬学院位于北方海岛，学生每年轮流值守灯塔",
  text: "海岬学院位于北方海岛，学生每年轮流值守灯塔。" };
const period = { chapter: 6, topic: "1972年的法国", evidence: "故事发生在1972年的法国，沿海小镇仍靠渡船与外界往来",
  text: "故事发生在1972年的法国，沿海小镇仍靠渡船与外界往来。" };
const rule = { chapter: 3, topic: "【规则】潮汐石", evidence: "每当潮汐石见到月光，海水就会倒流",
  text: "潮汐石一旦见到月光，海水就会倒流。" };
const secondRule = { ...rule, chapter: 6, evidence: "潮汐石一旦见到月光，海水就会倒流" };
const notice = { chapter: 3, topic: "架空世界", text: "本篇人物纯属虚构，故事发生在架空世界。",
  evidence: "本篇人物纯属虚构，如有雷同纯属巧合" };
const bottle = { chapter: 6, topic: "一瓶提神饮料", evidence: "办公室的同事说喝这种饮料就会精神百倍",
  text: "办公室的同事说喝这种饮料就会精神百倍。" };
const outfit = { chapter: 6, topic: "学院师生", evidence: "学院师生在宴会上穿着各自喜欢的衣服",
  text: "学院师生在宴会上穿着各自喜欢的衣服。" };
const ambiguous = { chapter: 1, topic: "北方城市", evidence: "北方城市的冬季特别漫长", text: "北方城市的冬季特别漫长。" };
const worldStory = [3, 6].map(chapter => ({ chapter, text: "潮汐石在月光中出现。" }));
const filler = "人走在路上，留下一串脚印。".repeat(110);
async function* read(chapter) {
  if (chapter === 3) {
    yield { chapter, firstParagraph: 1, text: [notice, setting, ambiguous].map(item => item.evidence).join("。\n") + "。" };
    yield { chapter, firstParagraph: 21, text: filler + "\n\n" + rule.evidence + "。" };
  } else {
    yield { chapter, firstParagraph: 1, text: filler + "\n" + [period, secondRule, bottle, outfit, ambiguous]
      .map(item => item.evidence).join("。\n") + "。" };
  }
}
const responses = [{ ...setting, chapter: 1 }, { ...period, chapter: 99 }, { ...rule, chapter: 1 },
  secondRule, bottle, notice, outfit, ambiguous, { ...period, topic: "1965年的德国", text: "故事发生在1965年的德国，沿海小镇仍靠渡船与外界往来。" },
  { ...setting, evidence: "海岬学院位于北方海岛的西侧" }, { ...period, evidence: "1972年" }, null];
const backgroundCalls = [];
const backgroundAsk = (_, payload) => {
  backgroundCalls.push(payload);
  return { background: responses };
};
const settings = await guideBackground(worldStory, { ask: backgroundAsk, read });
assert.deepEqual(settings.map(item => item.topic), [setting.topic, period.topic, "潮汐石"]);
assert.deepEqual(settings.slice(0, 2).map(item => [item.chapter, item.paragraph]), [[3, 2], [6, 2]]);
assert.equal(settings[2].category, "制度与规则");
assert.deepEqual(settings[2].sources, [proof({ ...rule, paragraph: 22 }), proof({ ...secondRule, paragraph: 3 })]);
assert(!JSON.stringify(settings).includes("context"));
assert(backgroundCalls[0].openings[0].passages.some(p => p.includes(rule.evidence)));
assert(backgroundCalls[0].openings[1].passages.some(p => p.includes(period.evidence)));
const existing = structuredClone(settings);
assert.deepEqual(await guideBackground(worldStory, { ask: backgroundAsk, read, existing }), []);
assert.deepEqual(existing, settings);
for (const answer of [null, { background: "not an array" }, { background: [rule, rule, bottle, notice, outfit, ambiguous] },
  { background: [{ ...period, topic: "法国小镇", evidence: "从未出现的法国小镇名称" }] }]) {
  assert.deepEqual(await guideBackground(worldStory, { read, ask: () => answer }), []);
}
assert.deepEqual(await guideBackground(worldStory, { read, ask: () => { throw new Error("服务暂时不可用"); } }), []);
assert.deepEqual(await guideBackground([], { read, ask: backgroundAsk }), []);
assert.deepEqual(await guideBackground(worldStory, { ask: backgroundAsk }), []);

const sourceNote = { chapter: 1, topic: "海难取材", text: "故事取材于真实海难，人物和船名均为虚构。",
  evidence: "故事取材于真实海难，人物和船名均为虚构" };
const farPeriod = { ...period, chapter: 4 };
const longStory = Array.from({ length: 40 }, (_, n) => ({ chapter: n + 1, text: n === 3 ? period.text : "海上起风。" }));
const requests = [];
const additions = await guideBackground(longStory, {
  read: async function* (chapter) {
    yield { chapter, text: (chapter === 1 ? sourceNote.evidence + "。" : "") + filler
      + (chapter === 4 ? farPeriod.evidence + "。" : "") };
  },
  ask: (_, request) => {
    requests.push(request);
    return { background: [sourceNote, farPeriod, { ...sourceNote, topic: "架空时代", text: "本故事取材于真实海难，但发生在架空时代。" }] };
  }
});
assert(requests.some(request => request.openings.some(opening => opening.chapter === 4
  && opening.passages.some(p => p.includes(farPeriod.evidence)))));
assert(requests.every(request => JSON.stringify(request).length < 15000));
assert.deepEqual(additions.map(row => row.topic), [sourceNote.topic, farPeriod.topic]);
await assert.rejects(() => guideBackground(worldStory, {
  read: async function* () { throw new Error("阅读稿版本已改变"); },
  ask: backgroundAsk
}), /阅读稿版本已改变/);
console.log("PASS novel world catalog, category coverage, grounded additions, chapter correction and recurring rules");
