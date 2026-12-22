import assert from "node:assert/strict";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import fs from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";
import { createNovelStore } from "../src/modules/novels/server/store.js";
import { createNovelGuideService, novelGuideKey } from "../src/modules/novels/server/guide-service.js";
import { applyProofs } from "../public/modules/novels/proof-layout.js";
import { readEditionChapter } from "../public/modules/novels/catalog-layout.js";
import { originalTxtPath } from "../src/modules/novels/server/proof-txt.js";

const temp = createVerifiedTempDir("fanhao-proof-");
const dbPath = path.join(temp.tempDir, "books.sqlite");
const store = createNovelStore({ dbPath });
const guide = createNovelGuideService({ dbPath, store });
const port = process.env.FANHAO_NOVEL_MODEL_PORT;
let failure = "", calls = 0, onLines;
const model = createServer(async (req, res) => {
  if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "fixture" }] }));
  let text = "";
  for await (const chunk of req.setEncoding("utf8")) text += chunk;
  const { lines, candidates, parts, opening, cast } = JSON.parse(JSON.parse(text).messages.at(-1).content);
  if (cast) return res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
  if (opening || parts) {
    assert.match(opening || parts[0].text, /立刻出发/);
    if (parts) {
      assert.match(parts[0].text, /撑下去吗？.*[\s\S]*崩溃/);
      assert.doesNotMatch(parts[1].text, /贴主/);
    }
    const content = opening ? "精校版简介" : JSON.stringify({
      story: parts.map(({ chapter }) => ({ chapter, text: "他们按时出发。" })), characters: []
    });
    return res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  }
  if (candidates) {
    const accept = candidates.filter(([, , word]) => word === "奔溃").map(([i]) => i);
    return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ accept }) } }] }));
  }
  calls++;
  if (onLines) await onLines(lines);
  if (failure === "pause") return;
  const id = s => lines.find(([, t]) => t.includes(s))?.[0];
  const reply = {
    fixes: [[id("奔溃"), "奔溃", "崩溃"], [id("喝水"), "喝水", "喝不喝水"], [id("天气"), "晴朗", "明朗"], [9999, "去", "回"]],
    join: [id("也不知道"), id("我来"), id("【到家")],
    noise: [[id("下一页"), "下一页"], [id("我来"), "「我来。」"], [id("本站"), "「本站首发。」"]]
  };
  res.end(JSON.stringify({ choices: [{ message: { content: failure ? "{" : JSON.stringify(reply) } }] }));
});
try {
  await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
  process.env.FANHAO_NOVEL_MODEL_PORT = String(model.address().port);
  const wrapped = ["甲", "乙", "丙"].map(c => c.repeat(32) + "立\n\n刻出发。").join("\n\n");
  const text = wrapped + "\n\n「还能撑下\n\n去吗？」 他说。\n\n「我来。」\n\n我也不知道。\n\n【到家了。】\n\n下一页\n\n他的心情几近奔溃。\n\n「你还喝水？」\n\n「本站首发。」\n\n天气晴朗。";
  const { book, chapters } = store.importCollectedBook({ title: "校对测试", sourceUrl: "https://example.invalid/proof", chapters: [
    { title: "第一章 出发", content: text }, { title: "第二章 回家", content: "在车站等你。\n\n贴主:甲于2026_01_01 7:08:22编辑" }
  ] });
  const { id, sourceRealm, catalogRevision } = book;
  const snapshot = { sourceRealm, catalogRevision };
  const chapterId = chapters[0].id;
  const read = () => store.chapterDetail(id, 1).chapter;
  const status = () => guide.status(id, { ...snapshot, proofChapterId: chapterId });
  const start = () => guide.run(id, { ...snapshot, scope: "proofread", currentChapterId: chapterId });
  async function wait() {
    for (let i = 0; i < 250; i++) {
      const value = await status();
      if (!value.job?.running) return value;
      await sleep(20);
    }
    assert.fail("Worker did not finish");
  }
  assert.throws(() => guide.run(id, { ...snapshot, scope: "proofread" }), { statusCode: 400 });
  await assert.rejects(guide.status(id, { ...snapshot, catalogRevision: "old", proofChapterId: chapterId }), { statusCode: 409 });
  assert.equal((await status()).proof, null);
  const original = read();
  start();
  const { proof, job } = await wait();
  assert.equal(job.error, undefined, job.message);
  assert.deepEqual(read(), original);
  assert.equal((await guide.status(id, snapshot)).guide, null);
  assert.equal(store.bookMeta(id).book.progress, book.progress);
  const result = applyProofs(original, [proof]);
  assert.equal(result[0], "甲".repeat(32) + "立刻出发。");
  assert.deepEqual(result.slice(3), ["「还能撑下去吗？」他说。", "「我来。」", "我也不知道。", "【到家了。】", "他的心情几近崩溃。", "「你还喝水？」", "「本站首发。」", "天气晴朗。"]);
  assert.deepEqual(proof.stats, { spaces: 1, fixes: 1, noise: 1, joined: 4 });
  const originals = path.join(temp.tempDir, "novel-guides", "proofs", novelGuideKey(book), "originals");
  const [filename] = await fs.readdir(originals);
  const backup = await fs.readFile(path.join(originals, filename), "utf8");
  assert.deepEqual(JSON.parse(backup).chapter, original);
  assert.equal((await guide.status(id, snapshot)).proofCount, 1);
  assert.equal(store.searchBookText(id, { query: "撑下去" }).matches.length, 1);
  assert.equal(store.searchBookText(id, { query: "崩溃" }).matches.length, 1);
  assert.equal(store.searchBookText(id, { query: "奔溃" }).matches.length, 0);
  assert.equal(applyProofs(original, [{ ...proof, size: 1 }]), null);
  assert.equal(applyProofs(original, [{ ...proof, chapterId: "other" }]), null);
  const block = { start: 1, end: proof.size + 1, id: chapterId, index: 1 };
  const row = { source: 0, start: 3, end: 9, title: "片段" };
  const chapter = await readEditionChapter({ omit: [], sources: [block] }, row, () => original);
  assert.deepEqual(applyProofs(chapter, [proof]), result.slice(1, 4));
  guide.run(id, { ...snapshot, scope: "proofreadBook" });
  assert.equal((await wait()).job.error, undefined);
  assert.equal((await guide.status(id, snapshot)).proofCount, 2);
  assert.equal(await fs.readFile(path.join(originals, filename), "utf8"), backup);
  const download = store.openDownload(id);
  try {
    assert.match(download.nextChunk(), /撑下去吗？.*[\s\S]*崩溃/);
    assert.equal(download.nextChunk().includes("贴主"), false);
  } finally { download.close(); }
  assert.equal(calls, 2, "whole book resumes from the first unprocessed chapter");
  for (const scope of ["summary", "full"]) {
    guide.run(id, { ...snapshot, scope });
    assert.equal((await wait()).job.error, undefined);
  }
  assert.equal((await guide.status(id, { ...snapshot, proofChapterId: chapters[1].id })).proof.chapterId, chapters[1].id);
  failure = "malformed";
  start();
  const rejected = await wait();
  assert(rejected.job.error);
  assert.deepEqual(rejected.proof, proof);
  failure = "pause";
  const task = start();
  for (let i = 0; i < 200 && calls < 5; i++) await sleep(10);
  assert.equal(calls, 5);
  guide.cancel(id, { jobId: task.job.id });
  const stopped = await wait();
  assert(stopped.job.cancelled);
  assert.deepEqual(stopped.proof, proof);
  assert.deepEqual(read(), original);
  // A local TXT can carry two printed chapters in one block, with the
  // second chapter continuing in the next block. No real library or model.
  const sourceRoot = path.join(temp.tempDir, "library");
  await fs.mkdir(sourceRoot);
  const sourcePath = path.join(sourceRoot, "海岸.txt");
  const prefix = "海岸——第二章风起";
  const intro = "海岸——第一章船票\n\n清晨。";
  const imported = [intro + prefix + "他几乎奔溃。", "灯亮了。"];
  const bytes = Buffer.from("海岸——第一章船票\r\n\r\n清晨。\r\n\r\n" + prefix + "\r\n\r\n他几乎奔溃。\r\n\r\n灯亮了。");
  await fs.writeFile(sourcePath, bytes);
  const local = store.importCollectedBook({ title:"海岸", sourceUrl:"https://example.invalid/local-proof",
    chapters:imported.map((content,i)=>({ title:"正文 " + (i+1), content })) });
  const localId = local.book.id;
  const db = new DatabaseSync(dbPath);
  function register(stat) {
    db.prepare("UPDATE novel_books SET source_root=?,source_path=?,size_bytes=?,mtime_ms=? WHERE id=?")
      .run(sourceRoot,sourcePath,stat.size,Math.trunc(stat.mtimeMs),localId);
    store.invalidate();
  }
  register(await fs.stat(sourcePath));
  const target = store.bookMeta(localId).book;
  const key = novelGuideKey(target);
  const originalFile = originalTxtPath(dbPath, target);
  const bookScope = { sourceRealm:target.sourceRealm, catalogRevision:target.catalogRevision, scope:"proofreadBook", replaceSource:true };
  const [a,b] = local.chapters;
  const layout = { origin:"source", sources:[{ id:a.id,index:1,start:1,end:4,cuts:[intro.length] },{ id:b.id,index:2,start:4,end:5 }],
    omit:[1], chapters:[{index:1,number:1,source:0,start:1,end:3,title:"船票",displayNumber:"第一章"},
      {index:2,number:2,source:0,start:3,end:5,title:"风起",displayNumber:"第二章",headingPrefix:prefix}] };
  await fs.writeFile(path.join(temp.tempDir, "novel-guides", key + ".json"), JSON.stringify({catalog:layout}));
  const waitForJob = async job => {
    for(let i=0;i<250 && job.running;i++) await sleep(20);
    assert(!job.running, job.message);
    return job;
  };
  const runLocal = () => guide.run(localId, bookScope).job;
  let seen = [];
  onLines = lines => { seen.push(lines.map(([,t])=>t).join("")); };
  const pause = runLocal();
  for(let i=0;i<200 && !seen.length;i++) await sleep(10);
  assert.equal(seen.length,1);
  guide.cancel(localId,{jobId:pause.id});
  assert((await waitForJob(pause)).cancelled);
  assert.deepEqual(await fs.readFile(sourcePath),bytes);
  failure = "malformed";
  assert((await waitForJob(runLocal())).error);
  assert.deepEqual(await fs.readFile(sourcePath),bytes);
  failure = "";
  seen = [];
  onLines = async lines => {
    seen.push(lines.map(([,t])=>t).join(""));
    if (seen.length === 1) await fs.appendFile(sourcePath,"外部更新");
  };
  assert((await waitForJob(runLocal())).error);
  assert.deepEqual(seen,["清晨。","他几乎奔溃。","灯亮了。"]);
  assert((await fs.readFile(sourcePath,"utf8")).endsWith("外部更新"));
  await assert.rejects(fs.access(originalFile));
  assert.throws(runLocal, {statusCode:409});
  await fs.writeFile(sourcePath,bytes);
  register(await fs.stat(sourcePath));
  db.close();
  const finished = await waitForJob(runLocal());
  assert.equal(finished.error,undefined,finished.message);
  assert.equal(seen.length,3,"resume publishing without redoing the model calls");
  assert.deepEqual(await fs.readFile(originalFile),bytes);
  assert.equal(await fs.readFile(sourcePath,"utf8"),"\uFEFF第一章 船票\r\n\r\n清晨。\r\n\r\n第二章 风起\r\n\r\n他几乎崩溃。\r\n\r\n灯亮了。\r\n\r\n");
  assert.deepEqual(await fs.readdir(sourceRoot),["海岸.txt"]);
  const saved = await Promise.all([a,b].map(c=>guide.chapterProof(target,c.id)));
  const edited = await readEditionChapter(layout,layout.chapters[1],s=>store.chapterDetail(localId,s.index).chapter);
  assert.deepEqual(applyProofs(edited,saved),["他几乎崩溃。","灯亮了。"]);
  assert.equal(applyProofs(edited,[{...saved[0],cuts:[1]},saved[1]]),null);
  assert.equal(store.chapterDetail(localId,1).chapter.content,imported[0]);
  assert.equal(store.searchBookText(localId,{query:"崩溃"}).matches.length,1);
  assert.throws(runLocal, {statusCode:409});
  assert.deepEqual(await fs.readFile(originalFile),bytes);
  console.log("PASS novel proofreader, precise edits, source identity, edition boundaries, resume, failure and cancellation");
} finally {
  await guide.stop();
  model.closeAllConnections();
  await new Promise(resolve => model.close(resolve));
  if (port === undefined) delete process.env.FANHAO_NOVEL_MODEL_PORT;
  else process.env.FANHAO_NOVEL_MODEL_PORT = port;
  store.invalidate();
  temp.cleanup();
}
