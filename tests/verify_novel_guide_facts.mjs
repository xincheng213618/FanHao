import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { createNovelStore } from "../src/modules/novels/server/store.js";
import { createNovelGuideService } from "../src/modules/novels/server/guide-service.js";
import { excerptIndex, matchFacts, checkDraft, recallNames, rememberNames } from "../src/modules/novels/server/guide-facts.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const parts = [{ chapter: 7, firstParagraph: 15, text: "第一段有相同的句子。\n\n  \n「灯光」映在海面上，渡船靠岸。\n第三段有相同的句子。" }];
const locate = excerptIndex(parts);
const matchDivider = excerptIndex([{ chapter: 1, text: "\n……\r\n \n＊＊＊\n\nＡ１航线改为夜间发船。", firstParagraph: 23 }]);
assert.deepEqual(matchDivider(1, "A1 航线改为夜间发船"), { chapter: 1, paragraph: 25, evidence: "Ａ１航线改为夜间发船" });
assert.equal(locate(6, "灯光映在海面上"), null);
assert.equal(locate(7, "有相同的句子"), null);
const copiedPage = [
  "夜里涨潮，船停在山下。".repeat(21), "第二天船员在桥上会合。", "第三天，林安看见了灯塔。",
  "后来雾又浓了。", "他们只好沿着岸边慢慢向前。".repeat(20)
].join("\n\n");
const quoted = "林安看见了灯塔";
const copies = suffix => excerptIndex([{ chapter: 3, text: copiedPage + "\n\n" + suffix }])(3, quoted);
assert.deepEqual(copies(copiedPage), { chapter: 3, paragraph: 3, evidence: quoted });
assert.equal(copies(copiedPage.replace("船员在桥上", "船员在岛上")), null);
assert.equal(copies(copiedPage + "\n\n" + quoted), null);

assert.equal(locate(7, "虚构出来的句子"), null);
assert.equal(locate(7, "渡船"), null);
const reference = { chapter: 7, paragraph: 16, evidence: "灯光」映在海面上，渡船靠岸" };
assert.deepEqual(locate(7, "“灯光”映在海面上, 渡船靠岸。"), reference);
const common = { chapter: 7, evidence: "灯光映在海面上，渡船靠岸", title: "渡船", text: "渡船靠岸。", topic: "渡船", status: "confirmed" };
const facts = matchFacts({ events: [common, { ...common, chapter: 3 }, { ...common, evidence: "船没有靠岸" }],
  world: [common, { ...common, status: "inferred" }, { ...common, status: "reported" }] }, parts, locate);
assert.equal(facts.events.length, 1);
assert.equal(facts.world.length, 1);
const draft = { ...facts, story: [{ chapter: 7, text: "小船进港。" }], relationships: [] };
checkDraft(draft, { reject: [2, 10], corrections: [{ id: 1, text: "渡船在灯光中进港。" }],
  story: [{ chapter: 7, text: "船已进港。" }, { chapter: 8, text: "越界" }],
  relationships: [{ ...common, owner: "小安", name: "小安", type: "同事" }] }, locate);
assert.equal(draft.world.length, 0);
assert.deepEqual(draft.relationships, []);
assert.equal(draft.events[0].evidence, reference.evidence);
assert.equal(draft.events[0].text, "渡船在灯光中进港。");
assert.deepEqual(draft.story, [{ chapter: 7, text: "船已进港。" }]);
const names = new Map();
rememberNames(names, [{ name: "周安", aliases: "小安、阿安", role: "船长", ...reference },
  { name: "张叔", aliases: "", role: "无引文" }]);
assert.deepEqual(recallNames(names, [{ text: "小安回到家。张叔走了。" }]), [["周安", "小安、阿安", "船长"]]);
assert.deepEqual(recallNames(names, parts), []);

// Real service/worker, isolated store and HTTP stub. A missing supplement or
// an extra record with no source must not remove a covered chapter.
const temp = createVerifiedTempDir("fanhao-novel-facts-");
const dbPath = path.join(temp.tempDir, "fixture.sqlite");
const store = createNovelStore({ dbPath });
const service = createNovelGuideService({ dbPath, store });
const previous = process.env.FANHAO_NOVEL_MODEL_PORT;
const first = "林安的师傅是周明";
const second = "林安独自检修了灯塔";
const closing = "林安正式接任守塔人";
const setting = "海岛上的灯塔由守塔人轮班看守";
const event = (chapter, name) => ({ chapter, title: name, text: name + "。", evidence: name, people: ["林安"], status: "confirmed" });
const errors = [], calls = [];
let brokenReview = false;
function respond(payload) {
  const { messages, response_format: format } = payload;
  assert.equal(format.type, "json_schema");
  assert.equal(format.json_schema.strict, true);
  const kind = format.json_schema.name;
  const input = JSON.parse(messages.at(-1).content.split("\n")[0]);
  calls.push(kind);
  switch (kind) {
    case "novel_facts":
      assert.deepEqual(input.parts.map(part => part.chapter), [1, 2]);
      return {
        story: [{ chapter: 1, text: "周明带林安上岛。" }, { chapter: 2, text: "林安接班。" }],
        characters: [
          { chapter: 1, name: "林安", aliases: "小林", role: "周明的徒弟", evidence: first, arc: "跟随周明学艺。" },
          { chapter: 1, name: "周明", aliases: "", role: "林安的师傅", evidence: first, arc: "教授林安。" }
        ],
        events: [event(1, first), event(2, second), event(2, "林安离开了小岛")],
        world: [{ chapter: 1, category: "地点", topic: "灯塔", evidence: setting, text: setting + "。", status: "confirmed" }]
      };
    case "novel_review":
      assert.deepEqual(input.cast, [["林安", "小林"], ["周明", ""]]);
      assert.equal(input.draft.length, 3, "the fabricated quotation must be gone before re-reading");
      if (brokenReview) return "{";
      return { story: [{ chapter: 2, text: "林安独自修好灯塔，正式接班。" }], reject: [], corrections: [],
        relationships: [{ chapter: 1, evidence: first, owner: "周明", type: "师傅", name: "林安", status: "confirmed" }] };
    case "closing_events":
      assert.equal(input.part.chapter, 2);
      assert(!input.part.text.includes(first));
      return { events: [event(2, second), event(2, closing), event(2, "没有发生的事情")] };
    case "chapter_edit":
      assert.equal(input.chapters.length, 2);
      return { story: [], events: [] };
    case "background": return { background: [] };
    case "world_overview":
      assert.equal(input.lore[0].topic, "灯塔");
      return { sections: [{ title: "海岛灯塔", text: "林安在海岛跟随周明学艺，接过守灯的职责。", ids: [1, 2, 3], status: "confirmed" }],
        lookup: [{ id: 1, keywords: ["虚构词", "灯塔"] }] };
    case "identities": return { identities: [] };
    case "relationships":
      return { decisions: [{ id: 1, subject: "周明", of: "林安", type: "师傅", status: "confirmed" }] };
    case "biographies":
      return { profiles: input.profiles.map(p => ({ name: p.name, bio: p.name === "周明" ? "林安的师傅。" : "跟随周明学艺，最终接任守塔人。", sources: [1] })) };
    case "story_arcs": return { arcs: [{ title: "师徒交接", paragraphs: [
      { text: "林安跟师傅上岛，学会了独自维护灯塔，接下守塔的职责。", eventIds: input.events.map(row => row.id) }
    ] }] };
    case "storylines": {
      const ids = input.events.map(row => row.id);
      assert.equal(ids.length, 3);
      return { threads: [{ title: "守塔人的交接", text: "林安拜周明为师，接下守塔的工作。", eventIds: ids },
        { title: "无依据的线索", text: "凭空出现。", eventIds: ["e1", "e2", "missing"] }] };
    }
    case "world": return { world: [{ topic: "灯塔", category: "地点", text: setting + "。", ids: [1] }] };
    default: throw new Error("Unexpected schema " + kind);
  }
}
const server = createServer(async (request, response) => {
  response.setHeader("Content-Type", "application/json");
  if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: "synthetic" }] }));
  let body = "";
  for await (const chunk of request.setEncoding("utf8")) body += chunk;
  try {
    const data = respond(JSON.parse(body));
    const content = typeof data === "string" ? data : JSON.stringify(data);
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  } catch (error) {
    errors.push(error.message);
    response.end("{}");
  }
});
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  process.env.FANHAO_NOVEL_MODEL_PORT = String(server.address().port);
  const { book, chapters } = store.uploadBook({ fileName: "小岛.txt", text: "第一章 海岛\n\n" + first + "。\n\n" + setting +
    "。\n\n第二章 交接\n\n" + second + "。\n\n" + closing + "。" });
  assert.equal(chapters.length, 2);
  async function run() {
    const { job } = service.run(book.id, { ...book, scope: "full" });
    for (let i = 0; i < 300; i++) {
      const status = await service.status(book.id, book);
      assert.equal(status.job.id, job.id);
      if (!status.job.running) {
        assert.deepEqual(errors, []);
        assert.equal(status.job.error, undefined);
        return status.guide;
      }
      await delay(20);
    }
    assert.fail("Novel facts worker did not return");
  }
  const guide = await run();
  assert.equal(guide.analysisVersion, 3);
  assert.equal(guide.story[1].text, "林安独自修好灯塔，正式接班。");
  assert.equal(guide.world[0].sources[0].evidence, setting);
  assert.deepEqual(guide.world[0].keywords, ["灯塔"]);
  assert.deepEqual(guide.worldOverview[0].entryIds, [guide.world[0].id]);
  assert.deepEqual(guide.worldOverview[0].eventIds, guide.events.slice(0, 2).map(e => e.id));
  assert.equal(guide.characters.length, 2);
  assert.equal(guide.relationships.length, 1);
  const [edge] = guide.relationships;
  assert.deepEqual([edge.from, edge.to, edge.type], ["林安", "周明", "师傅"]);
  assert(!Object.hasOwn(edge, "context"));
  assert.equal(guide.events.length, 3);
  assert.equal(guide.events.at(-1).evidence, closing);
  assert.deepEqual(guide.arcs[0].paragraphs[0].eventIds, guide.events.map(e => e.id));
  assert.equal(guide.threads.length, 1);
  assert.deepEqual(guide.threads[0].eventIds, guide.events.map(item => item.id));
  brokenReview = true;
  calls.length = 0;
  const recovered = await run();
  assert.equal(calls.filter(s => s === "novel_review").length, 2);
  assert.equal(recovered.story[1].text, "林安接班。");
  assert.deepEqual(recovered.relationships, []);
  assert.equal(recovered.events.length, 3);
  console.log("PASS verified source excerpts, scoped identities, structured reviews, closure and recovery");
} finally {
  await service.stop();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  if (previous === undefined) delete process.env.FANHAO_NOVEL_MODEL_PORT;
  else process.env.FANHAO_NOVEL_MODEL_PORT = previous;
  store.invalidate();
  temp.cleanup();
}
