import assert from "node:assert/strict";
import path from "node:path";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { createNovelStore } from "../src/modules/novels/server/store.js";
import { createNovelGuideService } from "../src/modules/novels/server/guide-service.js";
import { createNovelWriteWorkerClient } from "../src/modules/novels/server/write-worker-client.js";
import { catalogRows, editionPosition, readEditionChapter, sourcePosition } from "../public/modules/novels/catalog-layout.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const temp = createVerifiedTempDir("fanhao-novel-guide-");
const dbPath = path.join(temp.tempDir, "books.sqlite");
const store = createNovelStore({ dbPath });
const writer = createNovelWriteWorkerClient({ dbPath, onCommitted: () => store.invalidate() });
const guides = createNovelGuideService({ dbPath, store: { ...store, updateBookMetadata: writer.updateBookMetadata } });
const inputs = [];
const contextRequests = [];
const failures = [];
let invalid = false, pause, truncated = false, beforeSummary;
const model = createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "fixture" }] }));
  assert.equal(req.url, "/v1/chat/completions");
  let raw = "";
  for await (const chunk of req.setEncoding("utf8")) raw += chunk;
  const { messages, chat_template_kwargs } = JSON.parse(raw);
  const text = messages.at(-1).content;
  const input = JSON.parse(text.split("\n")[0]);
  if (input.cast) {
    contextRequests.push(input);
    const content = input.cast[0]?.name === "旅人" ? "{" : JSON.stringify({
      world: [{ chapter: 1, topic: "海岸灯塔", text: "当地由守塔人轮值。" }, { chapter: 999, topic: "错章", text: "不应出现" }],
      characters: [{ names: ["小林", "林师傅"], role: "负责夜班的守塔人",
        bio: "守塔人，成员1的师傅。做事谨慎，交班前亲自检查灯具。" },
        { names: ["成员1"], bio: { unexpected: true } }]
    });
    return res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  }
  inputs.push(text);
  const failure = failures.shift();
  if (typeof failure === "number") {
    res.writeHead(failure);
    return res.end("{}");
  }
  if (failure === "broken") return res.end("{");
  if (failure === "short") return res.end(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "{" } }] }));
  if (failure === "concise") assert.equal(chat_template_kwargs.enable_thinking, false);
  if (pause) { pause(); return; }
  if (input.opening) beforeSummary?.();
  if (input.notes) {
    const content = input.length.includes("70") ? "小林回到海边，发现灯塔已熄灭。" : "多余的细节。".repeat(50);
    return res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  }
  if (input.paragraphs || input.sections) {
    if (input.title === "没有章名" && !invalid) {
      const output = input.paragraphs
        ? { sections: [1, 2, 4].map(start => ({ start, event: "线索" + start })) }
        : { volumes: [{ title: "回乡", chapters: [{ start: 1, title: "夜车" }, { start: 4, title: "车站的钟声" }] }] };
      return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
    }
    const result = input.paragraphs
      ? { sections: [...new Set([input.paragraphs[0][0], ...input.required])].map(start => ({ start, event: "事件" + start })) }
      : { volumes: [{ title: "海岸", chapters: input.sections.map(({ start }, i) =>
        ({ start: invalid ? 999999 : start, title: "灯塔" + i, extra: i === 0 })) }] };
    return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }));
  }
  const parts = input.parts;
  if (input.title === "没有章名" && parts) {
    const story = parts.map(part => ({ chapter: part.chapter, text: "回顾" + part.chapter,
      characters: [{ name: "旅人", arc: "路过" + part.chapter }, { name: "空卡" }, { chapter: 99, name: "错章", role: "路人" }] }));
    const world = [{ chapter: 2, topic: "铁路", text: "列车通往故乡。" }];
    return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ story, world }) } }] }));
  }
  if (truncated && parts?.length > 1) {
    truncated = false;
    return res.end(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "{" } }] }));
  }
  const content = input.opening ? "开篇简介" : JSON.stringify({
    story: parts.map(part => ({ chapter: invalid ? 999 : part.chapter, text: (input.title === "分段回顾" ? "他们回到海边。".repeat(15) : "小林来到海边。") + part.text.slice(-6) })),
    characters: Array.from({ length: 12 }, (_, index) => ({
      chapter: parts[0].chapter, name: index === 0 ? "小林" : "成员" + index, role: "守塔人", arc: "事件" + parts[0].chapter
    })).concat({ chapter: parts[0].chapter, name: "林师傅", role: "守塔人" })
  });
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});
const previousPort = process.env.FANHAO_NOVEL_MODEL_PORT;

async function finished(id, snapshot) {
  for (let count = 0; count < 300; count++) {
    const data = await guides.status(id, snapshot);
    if (!data.job?.running) return data;
    await sleep(20);
  }
  assert.fail("Guide worker did not finish");
}

try {
  await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
  process.env.FANHAO_NOVEL_MODEL_PORT = String(model.address().port);
  const { book, chapters } = store.uploadBook({
    fileName: "海上.txt",
    text: "第一章 风\n\n开篇守塔人。\n\n第二章 雾\n\n" + "海。".repeat(10000) +
      "第二章末。\n\n第三章 晴\n\n未读章节。\n\n第四章 雨\n\n结尾线索。"
  });
  assert.equal(chapters.length, 4);
  await writer.start();
  const { id, sourceRealm, catalogRevision } = book;
  const snapshot = { sourceRealm, catalogRevision };
  const currentChapterId = chapters[2].id;
  const progress = store.saveProgress(id, { ...snapshot, chapterId: currentChapterId, chapterIndex: 3, scrollRatio: 0.25 });
  assert.throws(() => guides.run(id, { ...snapshot, scope: "full", sourceRealm: "stale" }), { statusCode: 409 });

  for (const chapterCount of [0, 1.5, 5]) {
    assert.throws(() => guides.run(id, { ...snapshot, scope: "preview", chapterCount }), { statusCode: 400 });
  }
  guides.run(id, { ...snapshot, scope: "summary" });
  const synopsis = await finished(id, snapshot);
  assert.equal(synopsis.guide.summary, "开篇简介");
  assert.equal(synopsis.guide.story, undefined);
  assert.equal(inputs.length, 1);
  inputs.length = 0;

  failures.push(503, "short");
  guides.run(id, { ...snapshot, scope: "summary" });
  const recovered = await finished(id, snapshot);
  assert.equal(recovered.job.error, undefined);
  assert.equal(inputs.length, 3, "retry transient transport errors and incomplete summaries");
  inputs.length = 0;
  failures.push(400);
  guides.run(id, { ...snapshot, scope: "summary" });
  const badRequest = await finished(id, snapshot);
  assert.match(badRequest.job.error, /HTTP 400/);
  assert.equal(inputs.length, 1, "permanent request errors are not retried");
  assert.deepEqual(badRequest.guide, recovered.guide);
  inputs.length = 0;

  failures.push(429);
  const waiting = guides.run(id, { ...snapshot, scope: "summary" }).job;
  for (let i = 0; i < 100 && !waiting.message.includes("秒后重试"); i++) await sleep(10);
  assert.match(waiting.message, /秒后重试/);
  guides.cancel(id, { jobId: waiting.id });
  assert.equal((await finished(id, snapshot)).job.cancelled, true);
  assert.equal(inputs.length, 1, "stopping during backoff must terminate the worker");
  inputs.length = 0;

  failures.push("short", "short", "concise");
  guides.run(id, { ...snapshot, scope: "preview", chapterCount: 1 });
  const repaired = await finished(id, snapshot);
  assert.equal(repaired.job.error, undefined);
  assert.equal(repaired.guide.story[0].chapter, 1);
  assert.equal(inputs.length, 3, "a short, truncated fragment can recover without splitting");
  inputs.length = 0;

  guides.run(id, { ...snapshot, scope: "preview", chapterCount: 2 });
  assert.throws(() => guides.run(id, { ...snapshot, scope: "preview" }), { statusCode: 409 });
  const preview = await finished(id, snapshot);
  assert.equal(preview.guide?.summary, "开篇简介", preview.job.error);
  assert.equal(preview.guide.lastChapter, 2, preview.job.error);
  assert.equal(preview.guide.story.length, 2);
  assert.match(preview.guide.story.at(-1).text, /第二章末/);
  assert(!inputs.join("").includes("未读章节"));
  assert.equal(preview.guide.characters.length, 12);
  assert.equal(preview.guide.characters[0].aliases, "林师傅");
  assert.equal(preview.guide.characters[0].updates, undefined);
  assert.equal(preview.guide.characters[0].role, "负责夜班的守塔人");
  assert.equal(preview.guide.characters[0].bio, "守塔人，成员1的师傅。做事谨慎，交班前亲自检查灯具。");
  assert.match(preview.guide.characters[1].bio, /^守塔人。事件/);
  assert.deepEqual(contextRequests.at(-1).cast[0].moments[0], [1, "事件1"]);
  assert.equal(preview.guide.characters[0].moments, undefined);
  assert.deepEqual(preview.guide.world, [{ chapter: 1, topic: "海岸灯塔", text: "当地由守塔人轮值。" }]);
  assert(!JSON.stringify(contextRequests).includes("未读章节"));
  inputs.length = 0;

  guides.run(id, { ...snapshot, currentChapterId, scope: "read" });
  const read = await finished(id, snapshot);
  assert.equal(read.guide.scope, "read", read.job.error);
  assert.match(read.guide.story.at(-1).text, /第二章末/);
  assert(!inputs.join("").includes("未读章节"));
  assert.equal(read.guide.lastChapter, 2);
  inputs.length = 0;

  guides.run(id, { ...snapshot, scope: "full" });
  const full = await finished(id, snapshot);
  assert.equal(full.guide.lastChapter, 4, full.job.error);
  assert(inputs.join("").includes("结尾线索"));
  assert(!inputs.some(input => input.includes("海。".repeat(8000))), "unchanged long segments should be reused");
  assert.equal(full.guide.characters[0].name, "小林");
  assert.equal(store.bookMeta(id).book.summary, book.summary);
  assert.equal(store.bookMeta(id).book.progress.updatedAt, progress.updatedAt);

  guides.run(id, { ...snapshot, scope: "summary" });
  const afterSummary = await finished(id, snapshot);
  assert.deepEqual(afterSummary.guide.story, full.guide.story);
  assert.deepEqual(afterSummary.guide.characters, full.guide.characters);
  assert.deepEqual(afterSummary.guide.world, full.guide.world);

  invalid = true;
  inputs.length = 0;
  guides.run(id, { ...snapshot, scope: "preview", chapterCount: 1 });
  const failed = await finished(id, snapshot);
  assert.match(failed.job.error, /第 1 章自动重试 2 次/);
  assert.equal(inputs.length, 3);
  assert.deepEqual(failed.guide, afterSummary.guide, "bad citations must preserve the last good version");
  const pending = new Promise(resolve => { pause = resolve; });
  const { job } = guides.run(id, { ...snapshot, scope: "summary" });
  await pending;
  assert.throws(() => guides.cancel(id, { jobId: "stale" }), { statusCode: 409 });
  guides.cancel(id, { jobId: job.id });
  const cancelled = await finished(id, snapshot);
  assert(cancelled.job.cancelled);
  assert.deepEqual(cancelled.guide, afterSummary.guide);
  pause = undefined;
  invalid = false;
  truncated = true;
  const many = store.uploadBook({ fileName: "长篇.txt", text: Array.from({ length: 12 }, (_, i) =>
    `第${i + 1}章 灯塔\n\n小林在第${i + 1}天回到海边。`).join("\n\n") });
  guides.run(many.book.id, { ...many.book, scope: "preview", chapterCount: 11 });
  const expanded = await finished(many.book.id, many.book);
  assert.equal(expanded.guide?.story.length, 11, expanded.job.error);
  assert.equal(expanded.guide.story.at(-1).chapter, 11);
  assert.equal(expanded.guide.characters.length, 12);
  assert.equal(expanded.guide.summary, undefined);
  assert.equal(truncated, false);
  inputs.length = 0;
  guides.run(id, { ...snapshot, scope: "catalog" });
  const organized = await finished(id, snapshot);
  const plan = organized.guide.catalog;
  assert.equal(plan?.chapters.length, 4, organized.job.error);
  assert.equal(plan.origin, "source");
  assert.equal(inputs.length, 0, "printed chapter titles do not need model inference");
  const raw = chapters.map(c => store.chapterDetail(id, c.index).chapter.content).join("").replace(/\s/g, "");
  const rendered = await Promise.all(plan.chapters.map(row => readEditionChapter(plan, row, block => store.chapterDetail(id, block.index).chapter)));
  assert.equal(rendered.map(ch => ch.content).join("").replace(/\s/g, ""), raw);
  assert.equal(rendered[1].title, "第二章 雾");
  assert.deepEqual(organized.guide.story, afterSummary.guide.story);
  assert.equal(store.bookMeta(id).book.progress.updatedAt, progress.updatedAt);
  const position = sourcePosition(rendered[1], .25);
  assert.equal(editionPosition(plan, position.id, position.ratio).row.index, 2);
  assert.deepEqual((await guides.status(id, { ...snapshot, catalogOnly: "1" })).guide, { catalog: plan });
  guides.run(id, { ...snapshot, scope: "preview", chapterCount: 1 });
  assert.deepEqual((await finished(id, snapshot)).guide.catalog, plan);
  const original = catalogRows([
    { index: 1, title: "第一卷 远航", divider: true }, { index: 2, title: "第001章 落潮" },
    { index: 3, title: "上架感言" }, { index: 4, title: "第二卷 归途", divider: false, charCount: 6 }
  ]);
  assert.deepEqual(original.map(row => [row.index, row.number, row.name, row.volume.count]),
    [[2, "第一章", "落潮", 2], [3, "", "上架感言", 2], [4, "", "卷首", 1]]);
  inputs.length = 0;
  const plain = store.uploadBook({ fileName: "没有章名.txt", text: "列车进站。\n\n他上了车。\n\n车厢里空无一人。\n\n第二天清晨，钟声响起。\n\n他回到了故乡。" });
  assert.equal(plain.chapters.length, 1);
  failures.push("broken");
  guides.run(plain.book.id, { ...plain.book, scope: "catalog" });
  const split = await finished(plain.book.id, plain.book);
  assert.equal(split.job.error, undefined);
  assert.equal(JSON.parse(inputs[0]).structured, false);
  assert.equal(inputs[1], inputs[0], "only the failed catalogue request is repeated");
  assert.deepEqual(JSON.parse(inputs.at(-1)).sections.map(s => s.start), [1, 2, 4]);
  const edited = split.guide.catalog;
  assert.equal(edited.origin, "ai");
  assert.deepEqual(edited.chapters.map(row => [row.start, row.end]), [[1, 4], [4, 6]]);
  const merged = await readEditionChapter(edited, edited.chapters[0], () => store.chapterDetail(plain.book.id, 1).chapter);
  assert.equal(merged.content, "列车进站。\n\n他上了车。\n\n车厢里空无一人。");
  invalid = true;
  guides.run(plain.book.id, { ...plain.book, scope: "catalog" });
  const rejected = await finished(plain.book.id, plain.book);
  assert(rejected.job.error);
  assert.deepEqual(rejected.guide, split.guide);
  invalid = false;
  inputs.length = 0;
  guides.run(plain.book.id, { ...plain.book, scope: "full" });
  const busy = await guides.status(plain.book.id, { ...plain.book, overviewOnly: "1" });
  assert.deepEqual(busy.guide.catalog, edited);
  const aligned = await finished(plain.book.id, plain.book);
  assert.equal(aligned.job.error, undefined);
  assert.equal(inputs.length, 1, "chapter-local cards and unusable optional cards should not trigger a retry");
  assert.deepEqual(JSON.parse(inputs[0]).parts.map(part => part.chapter), [1, 2]);
  assert.equal(JSON.parse(inputs[0]).parts[0].text, merged.content);
  assert.equal(aligned.guide.chapterCount, 2);
  assert.deepEqual(aligned.guide.story.map(row => [row.chapter, row.sourceIndex, row.paragraph]), [[1, 1, 1], [2, 1, 4]]);
  assert.deepEqual(aligned.guide.characters.map(p => [p.name, p.chapter, p.role]), [["旅人", 1, "路过1"]]);
  assert.deepEqual(aligned.guide.world, [{ chapter: 2, topic: "铁路", text: "列车通往故乡。" }]);
  const long = store.uploadBook({ fileName: "分段回顾.txt", text: "第一章 风\n\n" + "雾。".repeat(12000) + "灯塔熄灭。" });
  inputs.length = 0;
  guides.run(long.book.id, { ...long.book, scope: "full" });
  const concise = await finished(long.book.id, long.book);
  assert.equal(concise.job.error, undefined);
  assert.equal(concise.guide.story.length, 1);
  assert.equal(concise.guide.story[0].text, "小林回到海边，发现灯塔已熄灭。");
  const compression = inputs.map(text => JSON.parse(text)).filter(input => input.notes);
  assert.equal(compression.length, 2, "a verbose answer should be retried");
  assert.match(compression[0].notes, /灯塔熄灭/);

  guides.run(id, { ...snapshot, scope: "summary", adoptSummary: true });
  const adopted = await finished(id, snapshot);
  assert.equal(adopted.job.error, undefined);
  assert.equal(adopted.guide.summaryPrevious, book.summary);
  assert.equal(adopted.summaryRecord.summary, "开篇简介");
  assert.equal(store.bookMeta(id).book.summary, "开篇简介");
  assert.equal(store.bookMeta(id).book.progress.updatedAt, progress.updatedAt);
  const overview = await guides.status(id, { ...snapshot, overviewOnly: "1" });
  assert.equal(overview.guide.story, undefined);
  assert.equal(overview.guide.characters, undefined);
  assert.equal(overview.guide.summaryPrevious, book.summary);
  assert.equal(overview.guide.updatedAt, adopted.guide.updatedAt);
  assert.deepEqual(overview.summaryRecord, adopted.summaryRecord);
  guides.run(id, { ...snapshot, scope: "full" });
  assert.equal((await finished(id, snapshot)).guide.summaryPrevious, book.summary);
  beforeSummary = () => store.updateBookMetadata(id, { summary: "手工修订" }, snapshot);
  guides.run(id, { ...snapshot, scope: "summary", adoptSummary: true });
  const concurrent = await finished(id, snapshot);
  assert.match(concurrent.job.error, /保留你的修改/);
  assert.equal(concurrent.summaryRecord.summary, "手工修订");
  assert.equal(store.bookMeta(id).book.summary, "手工修订");
  beforeSummary = undefined;
  const replaced = store.reimportBook(id, { text: "第一章 改版\n\n新内容。" });
  await assert.rejects(guides.status(id, snapshot), { statusCode: 409 });
  assert.equal((await guides.status(id, replaced.book)).guide, null);
  console.log("PASS novel guide scopes, coverage, reuse, identity, cancellation and previous result preservation");
} finally {
  await guides.stop();
  await writer.stop();
  model.closeAllConnections();
  await new Promise(resolve => model.close(resolve));
  if (previousPort === undefined) delete process.env.FANHAO_NOVEL_MODEL_PORT;
  else process.env.FANHAO_NOVEL_MODEL_PORT = previousPort;
  store.invalidate();
  temp.cleanup();
}
