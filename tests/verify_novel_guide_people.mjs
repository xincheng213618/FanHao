import assert from "node:assert/strict";
import { guidePeople, groupPeople } from "../src/modules/novels/server/guide-people.js";

// All names and chapter snippets below are synthetic, with no service or local
// model involved. Include two people with the same title and a changing bond.
const person = (chapter, name, role, evidence, fields) => ({ chapter, name, role, evidence, ...fields });
const edge = (chapter, from, to, type, evidence, status = "confirmed") =>
  ({ chapter, from, to, type, status, evidence, paragraph: 9 });
const notes = [
  {
    characters: [
      person(1, "北辰", "制图员", "北辰收起了图纸。", { paragraph: 0 }),
      person(1, "乔南川", "车间主任", "乔南川接管了车间。", { aliases: "乔主任、主任" }),
      person(1, "何秋", "译员", "何秋拿起手稿。", { aliases: "秋姐、姐姐" }),
      person(1, "乔安", "学徒", "乔安推开了门。", { aliases: "小乔" })
    ],
    relationships: [
      edge(1, "北辰", "秋姐", "同事", "他们在同一画室共事多年。"),
      edge(1, "乔主任", "秋姐", "同事", "没人确定这位主任是谁。")
    ]
  },
  {
    characters: [
      person(2, "乔北辰", "制图员", "乔北辰把图纸校了四遍。", {
        aliases: "北辰、乔主任、我、乔安", personality: "细心", arc: "校对图纸", paragraph: 30
      }),
      person(2, "秋姐", "译员", "大家都叫她秋姐。"),
      person(2, "主任", "泛称", "主任进了门。"), null
    ],
    events: [
      { chapter: 2, text: "机器停运，乔北辰改画水路。", people: ["北辰", "乔北辰"], status: "confirmed", evidence: "我还是改画水路吧。" },
      { chapter: 2, text: "不可靠的婚讯", people: ["北辰"], status: "inferred", evidence: "他猜或许会结婚。" }
    ],
    relationships: [
      edge(2, "乔北辰", "何秋", "同事", "秋姐是乔北辰的老同事。"),
      edge(2, "乔北辰", "小乔", "徒弟", "乔安曾随乔北辰学画。"),
      edge(2, "乔北辰", "乔北辰", "同窗", "没有这样的同窗关系。"),
      edge(2, "乔北辰", "失踪的陌生人", "兄弟", "没有这个人。"),
      edge(2, "乔北辰", "何秋", "恋人", ""),
      edge(2, "乔北辰", "何秋", "恋人", "听说他们正在交往。", "reported")
    ]
  },
  {
    characters: [person(3, "乔北辰", "测绘处主任", "乔北辰接过任命书。", { arc: "接管测绘处" })],
    relationships: [
      edge(3, "乔北辰", "何秋", "恋人", "何秋承认自己是他的恋人。"),
      edge(3, "乔北辰", "何秋", "恋人", "何秋又点了一次头。"),
      edge(3, "何秋", "乔北辰", "未婚夫", "有人猜他们订婚了。", "inferred")
    ]
  },
  {
    characters: [person(4, "何秋", "译员", "何秋回到画室。", { arc: "回到画室" })],
    relationships: [edge(4, "乔北辰", "何秋", "同事", "分手后两人仍是同事。")]
  }
];
const input = structuredClone(notes), calls = [];
const good = "由制图员升任测绘处主任，做事细致，曾将一张图纸反复核校四次。何秋是他的同事，后来两人相恋，又分手。";
const result = await guidePeople(notes, { ask: async (_system, payload) => {
  calls.push(payload);
  if (payload.identities) {
    return { identities: [
      { names: ["何秋", "秋姐"] }, { names: ["乔北辰", "乔南川", "乔安"] }, { names: ["未知", "北辰"] }
    ] };
  }
  if (payload.pairs) return null;
  return { profiles: [
    { name: "乔北辰", bio: good, sources: [1, 3, 3] },
    { name: "乔南川", bio: "取代何秋接管测绘处。", sources: [1] },
    { name: "乔安", bio: "无效来源", sources: [999] },
    { name: "何秋", bio: ["不符合格式"] },
    { name: "凭空捏造", bio: "不存在的人物" }
  ] };
} });
assert.deepEqual(input, notes, "shared facts must stay intact for the other views");
assert.equal(calls.length, 3);
assert.deepEqual(calls[0].candidates, [["何秋", "秋姐"]]);
assert.equal(result.characters.length, 4);
const [lead] = result.characters;
assert.equal(lead.name, "乔北辰");
assert.equal(lead.chapter, 1);
assert.equal(lead.aliases, "北辰");
assert.equal(lead.bio, good);
assert.equal(lead.personality, "细心");
assert.deepEqual(lead.sources, [
  { chapter: 1, evidence: "北辰收起了图纸。", paragraph: 0 },
  { chapter: 2, evidence: "乔北辰把图纸校了四遍。", paragraph: 30 }
]);
assert.deepEqual(result.characters.slice(1).map(p => p.name).sort(), ["何秋", "乔安", "乔南川"].sort());
assert.equal(result.characters.find(p => p.name === "乔安").aliases, "小乔");
assert.match(result.characters.find(p => p.name === "何秋").bio, /译员。回到画室/);
assert(!JSON.stringify(result.characters).match(/乔主任|取代|无效来源|捏造|不符合/));
assert.deepEqual(result.relationships.map(r => [r.chapter, r.from, r.to, r.type, r.status]), [
  [1, "乔北辰", "何秋", "同事", "confirmed"],
  [2, "乔北辰", "乔安", "徒弟", "confirmed"],
  [2, "乔北辰", "何秋", "恋人", "reported"],
  [3, "乔北辰", "何秋", "恋人", "confirmed"],
  [3, "何秋", "乔北辰", "未婚夫", "inferred"],
  [4, "乔北辰", "何秋", "同事", "confirmed"]
]);
assert(result.relationships.every(r => r.evidence && r.paragraph === 9));
const facts = calls[2].profiles[0].facts;
assert.equal(facts.filter(([, , detail]) => detail.includes("改画水路")).length, 1);
assert(facts.some(([, , detail]) => detail === "乔北辰的徒弟是乔安"));
assert.deepEqual(facts.filter(([, , detail]) => detail === "乔北辰的同事是何秋").map(row => row[0]), [1, 4]);
assert(!JSON.stringify(calls[2]).match(/听说|婚讯|订婚/));

const fallback = await guidePeople(notes, { ask: async () => { throw new Error("model unavailable"); } });
assert.equal(fallback.characters[0].name, "乔北辰");
assert.match(fallback.characters[0].bio, /细心。接管测绘处/);
assert(fallback.relationships.some(row => row.from === "乔北辰" && row.to === "乔安"));
assert.deepEqual(await guidePeople([{}], {}), { characters: [], relationships: [] });

const mentor = [{
  characters: [
    person(1, "李封", "小镇木匠", "李封重新拿起刻刀。", { aliases: "老李" }),
    person(1, "周良", "刚入门的小学徒", "周良跟着老李学艺。"),
    person(1, "梁庭", "镇上剧场的经理", "梁庭来访。")
  ],
  relationships: [
    { ...edge(1, "李封", "周良", "师傅", "师傅，请教我吧。"), context: "周良向老李行礼：师傅，请教我吧。" },
    edge(1, "梁庭", "周良", "经理", "梁庭是剧场的经理。"),
    edge(1, "梁庭", "李封", "好友", "有人说他们是老朋友。", "reported"),
    edge(2, "李封", "梁庭", "拜访", "梁庭来访。"),
    edge(2, "周良", "梁庭", "熟人", "有人说或许认识。", "inferred")
  ]
}];
const checks = [];
const checked = await guidePeople(mentor, { ask: async (_system, data) => {
  if (!data.pairs) return null;
  checks.push(data);
  return { decisions: data.pairs.flatMap(pair => pair.claims.map(({ id, evidence }) => {
    const { type, from, to } = mentor[0].relationships.find(row => row.evidence === evidence);
    if (type === "师傅") return { id, subject: "李封", of: "周良", type: "师傅", status: "confirmed" };
    if (type === "拜访") return { id, status: "reject" };
    if (type === "熟人") return { id, subject: "李封", of: to, type: "徒弟", status: "confirmed" };
    return { id, subject: to, of: from, type, status: "confirmed" };
  })) };
} });
assert.equal(checks.length, 1);
assert.equal(checks[0].pairs.length, 3);
assert.equal(checks[0].pairs[0].people[0].aliases, "老李");
assert.equal(checks[0].pairs[0].claims[0].context, mentor[0].relationships[0].context);
assert.deepEqual(Object.keys(checks[0].pairs[0].claims[0]), ["id", "chapter", "evidence", "context"]);
assert(!JSON.stringify(checked).includes("向老李行礼"));
assert.deepEqual(checked.relationships, [
  edge(1, "周良", "李封", "师傅", "师傅，请教我吧。"),
  edge(1, "梁庭", "李封", "好友", "有人说他们是老朋友。", "reported")
]);

const collisions = await guidePeople([{ characters: [
  person(1, "林长宁", "书记员", "林长宁抄写卷宗。"),
  person(1, "冯长宁", "画家", "冯长宁支起画板。"),
  person(1, "长宁", "掌柜", "长宁在柜台后招呼客人。"),
  person(1, "凌海", "信使", "凌海的化名是归舟。", { aliases: "归舟" }),
  person(2, "归舟", "信使", "归舟拆开最后一封信。")
] }], { ask: async () => null });
assert.deepEqual(collisions.characters.map(p => p.name).sort(), ["林长宁", "冯长宁", "长宁", "凌海"].sort());

const variants = await guidePeople([{ characters: [
  person(1, "钱明辉", "研究员", "钱明辉开门迎客。", { aliases: "钱教授、小钱" }),
  person(2, "钱教授", "研究员", "钱教授在院中讲课。", { aliases: "钱明辉、小钱" }),
  person(3, "小钱", "研究员", "小钱把图纸递了过来。", { aliases: "钱明辉" })
] }], { ask: async () => null });
assert.equal(variants.characters.length, 1);
assert.equal(variants.characters[0].aliases, "钱教授、小钱");

// Even a syntactically valid reviewer can reverse a couple, repeat opposite
// labels, promote a question to a fact, or describe a job as a relationship.
const archive = [{
  characters: [
    person(1, "陶文", "馆长，顾小南的丈夫", "陶文接过值班簿。"),
    person(1, "顾小南", "陶文妻子，画师", "顾小南在院中等他。", { aliases: "小南姐" }),
    person(1, "郑晓", "陶文的下属，郑灵弟弟", "郑晓匆匆赶来。"),
    person(1, "郑灵", "记者", "郑灵走进档案馆。"),
    person(2, "小南", "画师", "小南递给他一张画。")
  ],
  relationships: [
    edge(1, "陶文", "顾小南", "丈夫", "屏风后正是我的妻子。"),
    edge(1, "陶文", "郑晓", "丈夫", "馆长，我来接班。"),
    edge(1, "陶文", "郑晓", "上级", "新来的下属已经报到。"),
    edge(1, "陶文", "郑灵", "委托包装", "请她把资料包装好。"),
    edge(1, "陶文", "郑灵", "院长", "她是院长。"),
    edge(2, "小南", "陶文", "丈夫", "丈夫今天会回来。"),
    edge(2, "郑晓", "陶文", "上司", "上司同意了。"),
    edge(2, "陶文", "郑晓", "下属", "下属们继续商议。"),
    { ...edge(3, "郑灵", "郑晓", "弟弟", "郑晓是郑灵的弟弟"), context: "众人议论。郑晓是郑灵的弟弟？恐怕没有人敢确认。" }
  ]
}];
const inverted = await guidePeople(archive, { ask: async (_system, input) => {
  if (input.pairs) return { decisions: input.pairs.flatMap(pair => pair.claims.map(({ id, evidence }) => {
    const { from, to, type } = archive[0].relationships.find(r => r.evidence === evidence);
    return { id, of: from === "小南" ? "顾小南" : from, subject: to, type, status: "confirmed" };
  })) };
  if (input.profiles) return { profiles: [{ name: "郑晓", sources: [1], bio: "陶文的下属，郑灵的弟弟。" }] };
  return null;
} });
assert.equal(inverted.characters.length, 4);
assert(inverted.characters.find(row => row.name === "顾小南").aliases.split("、").includes("小南"));
assert.deepEqual(inverted.relationships.map(r => [r.from, r.to, r.type, r.status]), [
  ["顾小南", "陶文", "丈夫", "confirmed"],
  ["郑晓", "陶文", "上司", "confirmed"],
  ["郑灵", "郑晓", "弟弟", "inferred"]
]);
const unproven = inverted.characters.find(row => row.name === "郑晓");
assert(!unproven.role.includes("弟弟") && !unproven.bio.includes("弟弟"));

// Both a wholesale rejection and collective labels must preserve independently
// corroborated titles. A question cut off before its punctuation stays uncertain.
const checkedTitles = [{
  characters: [
    person(2, "余舟", "钟平的师傅，孙荷的丈夫", "余舟走上桥。"),
    person(2, "钟平", "余舟的徒弟", "钟平连忙起身。"),
    person(2, "孙荷", "余舟的妻子", "孙荷朝他点头。"),
    person(2, "安梅", "渔民", "安梅撑着船。"),
    person(2, "安吉", "安梅之弟", "安吉向岸上挥手。")
  ],
  relationships: [
    edge(2, "余舟", "钟平", "师傅", "师傅，您坐下吧。"),
    edge(2, "余舟", "孙荷", "妻子", "我的妻子回来了。"),
    edge(2, "钟平", "安梅", "妻子", "他们抬头看了一眼。"),
    { ...edge(2, "安梅", "安吉", "姐姐", "安梅的弟弟"), context: "他竟然就是安梅的弟弟，怎么会这样？" }
  ]
}];
for (const mode of ["reject", "collective", "bad-id"]) {
  const packets = [];
  const cards = await guidePeople(checkedTitles, { ask: async (_system, input) => {
    packets.push(input);
    if (input.pairs) return { decisions: input.pairs.flatMap(({ people, claims }) => claims.map(({ id }) => ({
      id: mode === "bad-id" ? 900 + id : id, status: mode === "reject" ? "reject" : "confirmed",
      of: people[0].name, subject: people[1].name, type: id === 1 ? "师徒" : id === 4 ? "亲属" : "夫妻"
    }))) };
    return null;
  } });
  assert.deepEqual(cards.relationships.map(row => [row.from, row.to, row.type, row.status]), [
    ["钟平", "余舟", "师傅", "confirmed"],
    ["余舟", "孙荷", "妻子", "confirmed"],
    ["安梅", "安吉", "弟弟", "inferred"]
  ], mode);
  assert(!cards.characters.find(p => p.name === "安吉").role.includes("之弟"));
  const packet = packets.find(p => p.profiles).profiles.find(p => p.name === "余舟");
  assert.deepEqual(packet.bonds, ["余舟是钟平的师傅", "孙荷是余舟的妻子"]);
}

const doubtful = await guidePeople([{
  characters: checkedTitles[0].characters,
  relationships: [
    { ...edge(2, "余舟", "孙荷", "妻子", "孙荷是余舟的妻子"), context: "听说，孙荷是余舟的妻子。" },
    edge(2, "安梅", "安吉", "弟弟", "安吉不是安梅的弟弟。"),
    edge(2, "钟平", "余舟", "师傅", "余舟是钟平的师傅。")
  ]
}], { ask: async (_system, input) => input.pairs ? { decisions: [
  { id: 1, subject: "孙荷", of: "余舟", type: "妻子", status: "confirmed" },
  { id: 2, subject: "安吉", of: "安梅", type: "弟弟", status: "confirmed" },
  { id: 3, subject: "余舟", of: "钟平", type: "师傅", status: "inferred" }
] } : null });
assert.deepEqual(doubtful.relationships.map(edge => [edge.type, edge.status]), [
  ["妻子", "reported"], ["师傅", "inferred"]
]);

const comparisons = await guidePeople([{
  characters: [
    person(1, "季兰", "雕刻师", "季兰刻了一只鸟。"),
    person(1, "伍静", "季兰的师姐", "伍静教她刻花。")
  ],
  relationships: [
    edge(1, "季兰", "伍静", "师姐", "伍静是季兰的师姐。"),
    edge(2, "季兰", "伍静", "姐姐", "她把我当妹妹。"),
    edge(2, "季兰", "伍静", "母亲", "她像母亲一样对我好。"),
    edge(2, "季兰", "伍静", "姐妹", "两个人亲如姐妹。"),
    edge(2, "季兰", "伍静", "妻子", "大伙戏称她为老婆。"),
    { ...edge(2, "季兰", "伍静", "姐姐", "姐姐一样"), context: "我一直视她如姐姐一样。" }
  ]
}], { ask: async (_system, input) => input.profiles ? { profiles: [
  { name: "季兰", bio: "雕刻师，擅长刻鸟。一次聚会上提出", sources: [1] },
  { name: "伍静", bio: "教人刻花，称季兰", sources: [1] }
] } : null });
assert.deepEqual(comparisons.relationships.map(edge => edge.type), ["师姐"]);
assert.equal(comparisons.characters.find(p => p.name === "季兰").bio, "雕刻师，擅长刻鸟。");
assert.equal(comparisons.characters.find(p => p.name === "伍静").bio, "教人刻花。");

// Surname shorthand is local to the event, and only when the participant's
// own notes and exactly one counterpart support that interpretation.
const localNames = [{
  characters: [
    person(1, "孟余", "船工", "孟余把船系好。", { arc: "与女友小林分手" }),
    person(2, "林如", "孟余的前女友", "林如走出船舱。"),
    person(2, "林亭", "航运公司职员", "林亭收好船票。")
  ],
  relationships: [edge(1, "孟余", "小林", "前女友", "我和小林分手了。")]
}];
const localized = await guidePeople(localNames, { ask: async () => null });
assert.equal(localized.relationships[0].to, "林如");
assert(!localized.characters.some(card => card.aliases.includes("小林")));
localNames[0].characters[2].role = "孟余的前女友";
assert.equal((await guidePeople(localNames, { ask: async () => null })).relationships.length, 0);

// A first-person narrator can be unnamed. An explicit self-introduction and
// an independently narrated reveal connect two titles without an alias hint.
const journey = [{
  story: [{ chapter: 1, text: "来人自称信使，我认出他是大学时的寄件者。" }],
  characters: [
    person(1, "叙述者", "水手，旅伴的好友", "我一直在海上做工。", { aliases: "我、他、无" }),
    person(1, "旅伴", "叙述者的好友", "我和旅伴是多年的好友。"),
    person(1, "寄件者", "匿名来信的寄件者", "我就是你的信！使！"),
    person(1, "我", "路过的客人", "我看了一眼。"),
    person(1, "他", "路人", "他摇了摇头。"),
    person(1, "无", "无", "无")
  ],
  relationships: [edge(1, "叙述者", "旅伴", "好友", "我和旅伴是多年的好友。")]
}, {
  characters: [
    person(2, "第一人称叙述者", "水手", "", { arc: "在码头避雨" }),
    person(2, "信使", "邮局信使", "信使拿出一把伞。")
  ],
  relationships: [{ ...edge(2, "旅伴", "信使", "同事", "我老公送的"), context: "她说：我老公送的。你什么时候结婚的？她笑着纠正：我还没结婚呢，他只是让我这样叫。" }]
}, {
  characters: [
    person(3, "我", "水手，第一人称叙述者", "我出海寻找那艘小船。", { arc: "再次出海" }),
    person(3, "信使", "邮局信使", "信使在岸边等船。")
  ]
}];
const journeyInput = structuredClone(journey);
const expedition = await guidePeople(journey, { ask: async (_system, input) => {
  if (input.pairs) return { decisions: input.pairs.flatMap(pair => pair.claims.map(({ id, chapter }) =>
    chapter === 1 ? { id, status: "reject" } : { id, of: "旅伴", subject: "信使", type: "丈夫", status: "confirmed" })) };
  if (input.profiles) return { profiles: [{ name: "旅伴", bio: "叙述者的好友，信使的妻子。", sources: [1] }] };
  return null;
} });
assert.deepEqual(journey, journeyInput);
assert.equal(expedition.characters[0].name, "叙述者");
assert.deepEqual(expedition.characters[0].sources.map(s => s.chapter), [1, 3]);
assert.deepEqual(expedition.characters.map(c => [c.name, c.aliases]), [["叙述者", ""], ["信使", "寄件者"], ["旅伴", ""]]);
assert.deepEqual(expedition.relationships.map(r => [r.from, r.type, r.to]), [["叙述者", "好友", "旅伴"]]);
assert.doesNotMatch(expedition.characters.find(c => c.name === "旅伴").bio, /丈夫|妻子/);

const voiced = person(1, "叙述者", "水手", "我在船上写日记。");
const namedVoice = person(2, "陆石", "见习水手，第一人称叙述者", "我叫陆石。", { aliases: "我、他、无、叙述者" });
const otherVoice = person(3, "江南", "小说的第一人称叙述者", "我叫江南。");
const named = await guidePeople([{
  characters: [voiced, namedVoice, person(2, "程平", "叙述者的同事", "程平收起日志。")],
  relationships: [edge(2, "叙述者", "程平", "同事", "我们是同事。")]
}], {});
assert.deepEqual(named.characters.map(c => [c.name, c.aliases]), [["陆石", ""], ["程平", ""]]);
assert.equal(named.relationships[0].from, "陆石");
const viewpoints = await guidePeople([{ characters: [voiced, namedVoice, otherVoice] }], {});
assert.equal(viewpoints.characters.length, 3, "an ambiguous perspective must not merge two named protagonists");
const interlocutors = await guidePeople([{
  characters: [voiced, namedVoice], relationships: [edge(2, "叙述者", "陆石", "同事", "我与陆石是同事。")]
}], {});
assert.equal(interlocutors.characters.length, 2);
const relatedVoices = await guidePeople([{ characters: [{ ...voiced, role: "陆石的哥哥" }, namedVoice] }], {});
assert.equal(relatedVoices.characters.length, 2, "explicit family roles override a shared narrative label");
const emptyVoice = await guidePeople([{ characters: [person(1, "叙述者", "无名", ""), person(2, "我", "上班族", "我回来了。")] }], {});
assert.equal(emptyVoice.characters.length, 0);

const identities = {
  story: [{ chapter: 1, text: "来人自称陆石，程平认出他是寄件者。" }],
  characters: [person(1, "寄件者", "寄信人", "我叫陆石。"), person(1, "陆石", "水手", "陆石在码头。")]
};
const properName = await guidePeople([identities], {});
assert.deepEqual(properName.characters.map(c => [c.name, c.aliases]), [["陆石", "寄件者"]]);
const conflicting = await guidePeople([{ ...identities, relationships: [edge(1, "寄件者", "陆石", "同事", "他们是两位同事。")] }], {});
assert.equal(conflicting.characters.length, 2);
for (const text of ["来人自称陆石，实际上在冒充寄件者。", "寄件者在码头等陆石。", "程平认出寄件者，陆石停了下来。"]) {
  const disputed = await guidePeople([{ ...identities, story: [{ chapter: 1, text }] }], {});
  assert.equal(disputed.characters.length, 2);
}

const closingNotes = [
  { characters: [person(1, "孙城", "报社记者", "孙城独自核对了三遍。", { personality: "严谨" })] },
  {
    story: [{ chapter: 8, text: "孙城得知陆飞与姚秋双双遇难。" }],
    characters: [
      person(8, "孙城", "报社记者", "孙城接到了电话。", { arc: "得知陆飞与姚秋遇难" }),
      person(8, "陆飞", "机长", "失事飞机的机长是陆飞。", { arc: "飞机失事遇难" }),
      person(8, "姚秋", "副驾驶", "姚秋坐在副驾驶席上。", { arc: "飞机失事遇难" })
    ]
  },
  {
    story: [{ chapter: 9, text: "孙城向警方自首，被判三年。此后亲属多次到监狱探视。" }],
    characters: [person(9, "孙城", "报社记者", "", { arc: "携证据向警方自首，被判有期徒刑三年" })]
  }
];
let endings;
const closing = await guidePeople(closingNotes, { ask: async (_system, input) => {
  if (!input.profiles) return null;
  endings = Object.fromEntries(input.profiles.map(p => [p.name, p.ending]));
  return { profiles: [{ name: "孙城", bio: "报社记者，核稿严谨。亲属多次到监狱探视。", sources: [1, 99] }] };
} });
assert.deepEqual(endings, { 孙城: "孙城向警方自首，被判三年", 陆飞: "陆飞与姚秋双双遇难", 姚秋: "陆飞与姚秋双双遇难" });
assert.equal(closing.characters[0].bio, "报社记者，核稿严谨。孙城向警方自首，被判三年。亲属多次到监狱探视。");
assert.deepEqual(closing.characters[0].sources, [{ chapter: 1, evidence: "孙城独自核对了三遍。" }]);
let witnesses;
const witness = await guidePeople(closingNotes.slice(0, 2), { ask: async (_system, input) => {
  witnesses = input.profiles;
  return null;
} });
assert(!witnesses.find(p => p.name === "孙城").ending);
assert(!witness.characters[0].bio.includes("双双遇难"));

const confirmedEnding = await guidePeople([{
  characters: [person(1, "李茂", "船长", "李茂出海。"), person(1, "叶玉", "领航员", "叶玉走上甲板。")],
  events: [
    { chapter: 8, status: "inferred", people: ["叶玉"], text: "叶玉或许已经遇难。", evidence: "或许已经遇难。" },
    { chapter: 9, status: "confirmed", people: ["李茂", "叶玉"], text: "李茂宣布退休。", evidence: "我今天退休。", paragraph: 18 }
  ]
}], { ask: async () => null });
assert.match(confirmedEnding.characters.find(p => p.name === "李茂").bio, /宣布退休/);
assert.doesNotMatch(confirmedEnding.characters.find(p => p.name === "叶玉").bio, /退休|遇难/);
assert(confirmedEnding.characters.find(p => p.name === "李茂").sources.some(r => r.chapter === 9 && r.paragraph === 18));

// Long-running pairs can cross batch boundaries. IDs refer to the original
// claims, and a repeated mention at the start of a batch is still redundant.
const repeated = Array.from({ length: 78 }, (_, i) => ({
  ...edge(i + 1, "李封", "周良", i + 1 < 64 ? "徒弟" : "同行",
    (i + 1 < 64 ? "这是记录师徒间关系的一段原话。" : "他们如今已是木工行业的同行。").repeat(11)),
  context: "这段话只是核验关系所需的上下文。".repeat(18)
}));
const relationCalls = [];
const stages = await guidePeople([{ characters: mentor[0].characters, relationships: repeated }], {
  ask: async (_system, data) => {
    if (!data.pairs) return null;
    relationCalls.push(data);
    return { decisions: data.pairs.flatMap(pair => pair.claims.map(({ id, chapter }) =>
      ({ id, of: "李封", subject: "周良", type: chapter < 64 ? "徒弟" : "同行", status: "confirmed" }))) };
  }
});
assert(relationCalls.length > 1);
assert(relationCalls.every(payload => JSON.stringify(payload).length <= 16100));
assert(relationCalls.every(payload => payload.pairs[0].claims[0].id === 1));
assert.deepEqual(stages.relationships.map(r => [r.chapter, r.type]), [[1, "徒弟"], [64, "同行"]]);

// A serial with many minor roles should still include late arrivals. Give the
// lead a different choice at every stage and check the request sizes as well.
const serial = Array.from({ length: 160 }, (_, i) => ({
  characters: [
    person(i + 1, "林茵", "领航员", "林茵核对了第" + i + "处航标。" + "继续沿岸行驶。".repeat(6), {
      arc: "找到航标" + i + "号。" + "她检查了船载地图。".repeat(4)
    }),
    person(i + 1, "船员" + i, "船员", "船员" + i + "升起信号旗。")
  ]
}));
const requests = [];
const long = await guidePeople(serial, { ask: async (_system, payload) => { requests.push(payload); return null; } });
assert.equal(long.characters.length, 161);
assert(requests.length <= 11);
assert(requests.every(payload => JSON.stringify(payload).length <= 16100));
const sample = requests[0].profiles[0].facts;
assert(sample.length > 4);
assert.equal(sample[0][0], 1);
assert.equal(sample.at(-1)[0], 160);
assert(requests.at(-1).profiles.some(item => item.name === "船员159"));

// Only a sustained, well-sourced protagonist justifies a long article. Keep
// citations in the original index space, even if the response is incomplete.
const voyage = Array.from({ length: 8 }, (_, i) => ({
  characters: [
    person(i + 1, "宋宁", "港湾领航员", "宋宁在第" + (i + 1) + "处浮标旁停船。", {
      arc: "核实第" + (i + 1) + "处浮标的位置", paragraph: 20 + i
    }),
    ...(i === 0 ? [person(1, "葛明", "码头管理员", "葛明领走钥匙。")] : [])
  ]
}));
const passages = [
  "港湾领航员，习惯出航前自行核查每处浮标。最初，旧海图上标明的泊位一再受到潮水冲刷，他必须在按时抵港和保证航线可靠之间作出选择。尽管同行只打算照旧图进港，他仍坚持放慢船速，一处一处复测航线。",
  "此后，港区扩大，旧航标屡次偏离原位。为了给下一班船留出可靠记录，他重新驶向外港，从第一处浮标开始逐一核对，并把实测位置记在手绘的海图上。沿岸的几个旧标记已经不在原位，返程时还需要再次确认。",
  "最后一段水道的浮标距岸最远。宋宁在第八处浮标旁停船，等待潮水稍退，重新测量水深并核实航道边界。完成当天的航程后，他把记录交给接班人员，提醒他们在涨潮后再做检查。这些实测数据成为港口修订海图的依据。"
];
const article = passages.join("\n\n");
const profileCalls = [];
const rich = await guidePeople(voyage, { ask: async (_system, payload, options) => {
  profileCalls.push({ payload, options });
  return { profiles: [{ name: "宋宁", bio: article, sources: [1, 2, 3, 4, 5, 6, 7, 999] }] };
} });
assert.equal(profileCalls.length, 1);
assert.equal(profileCalls[0].payload.profiles[0].focus, true);
assert(!profileCalls[0].payload.profiles[1].focus);
assert.equal(profileCalls[0].options.maxTokens, 5800);
assert.equal(rich.characters[0].bio, article);
assert.deepEqual(rich.characters[0].sources.map(source => source.paragraph), [20, 21, 22, 23, 24, 25]);
assert.equal(rich.characters[1].bio, "码头管理员。");
assert.equal(rich.characters[1].sources[0].evidence, "葛明领走钥匙。");
const noBreaks = await guidePeople(voyage, { ask: async () => ({ profiles: [
  { name: "宋宁", bio: passages.join(""), sources: [1, 4, 8] }
] }) });
assert(noBreaks.characters[0].bio.includes("\n\n"));
assert.equal(noBreaks.characters[0].bio.replaceAll("\n\n", ""), passages.join(""));
const tooLong = article + passages[1];
assert(tooLong.length > 360);
const longArticle = await guidePeople(voyage, { ask: async () => ({ profiles: [
  { name: "宋宁", bio: tooLong, sources: [1, 4, 8] }
] }) });
assert.equal(longArticle.characters[0].bio, tooLong);
const ungrounded = await guidePeople(voyage, { ask: async () => ({ profiles: [
  { name: "宋宁", bio: tooLong, sources: [999] }
] }) });
assert.deepEqual(ungrounded.characters[0].sources.map(r => r.chapter), [1, 8]);
assert.match(ungrounded.characters[0].bio, /第8处浮标/);

// Story-specific headings must be supported by the cards. Exclude guests,
// unverified relatives, aliases, duplicated names and unsupported inventions.
const cast = [
  { name: "季明", role: "白鹭报社编辑", aliases: "季编" },
  { name: "何泉", role: "南湾港领航员" },
  { name: "叶琴", role: "白鹭报社记者", bio: "早年在南湾港任职，后来进入白鹭报社。" },
  { name: "云舟", role: "南湾港船长" },
  { name: "陶秋", role: "沈青的母亲" },
  { name: "沈青", role: "陶秋的儿子" },
  { name: "沈霜", role: "点心铺的掌柜" },
  { name: "钟华", role: "曾采访白鹭报社的外地记者" },
  { name: "温君", role: "传闻是沈青的妹妹" },
  { name: "劳伦", role: "旅客", bio: "前往南湾港。" }
];
const castBefore = structuredClone(cast), groupingCalls = [];
const groups = await groupPeople(cast, { ask: async (_system, input, options) => {
  groupingCalls.push({ input, options });
  return { groups: [
    { title: "主要人物", names: ["季明", "云舟"] },
    { title: "沈家", names: ["沈霜", "温君", "沈青", "陶秋"] },
    { title: "南湾港", names: ["叶琴", "云舟", "何泉", "劳伦"] },
    { title: "白鹭报社", names: ["叶琴", "季编", "钟华", "虚构角色"] },
    { title: "白鹭报社", names: ["季明", "季明"] },
    { title: "虚构的组织", names: ["钟华", "沈霜"] },
    { title: "其他人物", names: ["钟华", "沈霜"] },
    { title: "白鹭报社<script>", names: ["季明", "叶琴"] },
    null
  ] };
} });
assert.deepEqual(cast, castBefore);
assert.deepEqual(groups, [
  { title: "白鹭报社", names: ["季明", "叶琴"] },
  { title: "南湾港", names: ["何泉", "云舟"] },
  { title: "沈家", names: ["陶秋", "沈青"] }
]);
assert.equal(groupingCalls.length, 1);
const { format, maxTokens } = groupingCalls[0].options;
assert.equal(format.type, "json_schema");
assert.equal(format.json_schema.strict, true);
assert.deepEqual(format.json_schema.schema.required, ["groups"]);
assert.deepEqual(format.json_schema.schema.properties.groups.items.required, ["title", "names"]);
assert.equal(format.json_schema.schema.properties.groups.items.additionalProperties, false);
assert(maxTokens <= 2400);
let sparseCalls = 0;
assert.deepEqual(await groupPeople(cast.slice(0, 3), { ask: async () => { sparseCalls++; } }), []);
assert.equal(sparseCalls, 0);
assert.deepEqual(await groupPeople(cast, { ask: async () => { throw new Error("offline"); } }), []);
assert.deepEqual(await groupPeople(cast, { ask: async () => ({ groups: [{ title: "沈家", names: ["沈青", "沈霜"] }] }) }), []);
const familyAndVisitors = [
  ...cast.slice(4, 7), { name: "徐君", role: "采访沈青母亲的记者" }, { name: "杨华", role: "沈青母亲的同事" }
];
assert.deepEqual(await groupPeople(familyAndVisitors, { ask: async () => ({ groups: [
  { title: "沈家", names: familyAndVisitors.map(p => p.name) }
] }) }), [{ title: "沈家", names: ["陶秋", "沈青"] }]);
assert.deepEqual(await groupPeople(cast, { ask: async () => ({ groups: "invalid" }) }), []);
const joinedGroup = async title => groupPeople(cast, { ask: async () => ({ groups: [
  { title, names: ["云舟", "季明", "叶琴", "何泉"] }
] }) });
assert.deepEqual(await joinedGroup("白鹭报社与南湾港"), [
  { title: "白鹭报社与南湾港", names: ["季明", "何泉", "叶琴", "云舟"] }
]);
assert.deepEqual(await joinedGroup("白鹭报社与虚构港口"), []);
const circleCast = [
  { name: "胡清", role: "书店掌柜" },
  { name: "刘良", role: "胡清的挚友" },
  { name: "田桥", role: "邮递员", bio: "给胡清递送过一封信。" },
  { name: "江蓉", role: "胡清的徒弟" }
];
const circle = await groupPeople(circleCast, { ask: async () => ({ groups: [
  { title: "胡清的朋友圈", names: circleCast.map(c => c.name) }
] }) });
assert.deepEqual(circle, [{ title: "胡清的朋友圈", names: ["胡清", "刘良"] }]);
const groupCalls = [];
await groupPeople(long.characters, { ask: async (_system, input) => { groupCalls.push(input); return null; } });
assert.equal(groupCalls.length, 1);
assert(JSON.stringify(groupCalls[0]).length <= 16000);
assert.equal(groupCalls[0].cast[0].name, "林茵");
const contextCast = [
  { name: "杨珂", role: "摄影师", bio: "走遍各省。".repeat(40) + "后来加入江城报社。" },
  { name: "方君", role: "主编" },
  { name: "张明", role: "记者", bio: "个人经历。".repeat(35) + "后来采访江城报社。" },
  { name: "段风", role: "校长", sources: [{ evidence: "田原在江城报社担任记者。" }] },
  { name: "贺清", role: "撰稿人", sources: [{ evidence: "贺清入职江城报社。" }] }
];
const contextFacts = new Map();
await guidePeople([{ characters: [
  person(1, "方君", "主编", "方君收好文件。", { arc: "方君入职江城报社。" }),
  person(1, "张明", "记者", "张明开始采访。")
], events: [
  { chapter: 1, text: "方君入职江城报社。", people: ["张明", "方君"], status: "confirmed", evidence: "方君入职江城报社。" }
] }], { ask: async () => null, groupFacts: contextFacts });
assert(contextFacts.get("方君").some(detail => detail.includes("江城报社")));
assert(!contextFacts.get("张明").some(detail => detail.includes("江城报社")));
const groupReview = {};
const contextGroups = await groupPeople(contextCast, { review: groupReview, groupFacts: contextFacts, ask: (_, {cast}) => {
  assert(cast[0].description.includes("江城报社"));
  return { groups: [{ title: "江城报社", names: contextCast.map(p => p.name) }] };
} });
assert.deepEqual(contextGroups, [{ title: "江城报社", names: ["杨珂", "方君", "贺清"] }]);
assert.deepEqual(groupReview.proposals[0].unsupported, ["张明", "段风"]);
const employees = [{ name: "黄叶", role: "兰花连锁公司老板" },
  { name: "高峰", role: "黄叶的同事，兰花公司摄影师" }, { name: "陆阳", role: "来访客人" }, { name: "林雪", role: "秘书" }];
const team = { title: "兰花公司", names: ["黄叶", "高峰"] };
const suggest = () => ({ groups: [team] });
assert.deepEqual(await groupPeople(employees, { analysisVersion: 2, ask: suggest }), []);
assert.deepEqual(await groupPeople(employees, { ask: suggest }), [team]);
assert.deepEqual(await groupPeople(employees.map(p => ({ ...p, role: p.role.replace("黄叶的同事，", "") })), { ask: suggest }), []);
const tied = [{ from: "陆阳", to: "林雪", type: "母亲", status: "confirmed", evidence: "林雪是陆阳的母亲。" }];
for (const status of ["inferred", "reported"]) {
  assert.deepEqual(await groupPeople(employees, { relationships: [{ ...tied[0], status }], ask: () => ({ groups: [] }) }), []);
}
const diagnostics = {};
assert.deepEqual(await groupPeople(employees, { relationships: tied, review: diagnostics, ask: () => ({ groups: [] }) }),
  [{ title: "陆阳一家", names: ["陆阳", "林雪"] }]);
assert.equal(diagnostics.fallback, "confirmed-family");
console.log("PASS novel guide people, aliases, relationships, grounded biographies, groups and long books");
