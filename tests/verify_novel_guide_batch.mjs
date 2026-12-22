import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";
import { novelGuideKey } from "../src/modules/novels/server/proof-store.js";
import { runGuideBatch, verifyGuide } from "../tools/novel_guide_batch.mjs";

// All storage and every simulated request are private to this test.
const temp = createVerifiedTempDir("guide-batch-");
const originalFetch = globalThis.fetch;
globalThis.fetch = () => assert.fail("The batch fixture must not contact a live service");
const category = "[测试分类]";
const chapters = [{ id: "one", index: 1, title: "前言" }, { id: "two", index: 2, title: "抵达" }];
const catalog = {
  origin: "source", sources: [{ ...chapters[0], start: 1, end: 6 }, { ...chapters[1], start: 6, end: 13 }],
  chapters: [{ index: 1, source: 0, start: 1, extra: true }, { index: 2, source: 0, start: 3 }, { index: 3, source: 1, start: 9 }]
};
const old = { catalog, summary: "原简介", summaryPrevious: "旧稿", summaryModel: "fixture", updatedAt: "old" };
const ref = { chapter: 2, paragraph: 4, evidence: "天亮了，小船到了码头。" };
function complete(previous) {
  const edited = previous?.catalog;
  return {
    ...previous, scope: "full", analysisVersion: 2, updatedAt: "new", chapterCount: edited ? 3 : 2,
    lastChapter: edited ? 3 : 2, charactersRead: 100,
    story: [{ chapter: 2, text: "小船抵达码头。", ...(edited && { sourceIndex: 1, paragraph: 3 }) }],
    characters: [{ name: "小江", chapter: 2, sources: [ref] }, { name: "小许", chapter: 2 }],
    world: [{ ...ref, topic: "沿江码头", text: "渡船在此靠岸。", sources: [ref] }],
    events: [{ ...ref, id: "e1", text: "船已抵达。" }],
    relationships: [{ ...ref, from: "小许", to: "小江", type: "哥哥" }],
    threads: [{ title: "归乡", text: "小江走下船。", eventIds: ["e1"] }]
  };
}
const error = (status, message = "服务未就绪") => Object.assign(new Error(message), { status });
const read = file => fs.readFile(file, "utf8");

async function fixture(ids = ["a"]) {
  const dataDir = path.join(temp.tempDir, randomUUID());
  await fs.mkdir(path.join(dataDir, "novel-guides"), { recursive: true });
  const books = ids.map((id, index) => ({ id, title: "测试" + id, category, sourceRealm: "fixture",
    catalogRevision: "rev-" + id, chapterCount: 2, charCount: 100 + index }));
  const file = id => path.join(dataDir, "novel-guides", novelGuideKey(books.find(b => b.id === id)) + ".json");
  const saved = new Map(), launched = [], cancelled = [], waits = [], logs = [];
  const put = async (id, content) => {
    await fs.writeFile(file(id), JSON.stringify(content, null, 2) + "\n");
    saved.set(id, structuredClone(content));
  };
  const app = { books, saved, launched, cancelled, waits, put, file, logs, polls: 0, lists: 0 };
  let active;
  const route = async (request, body) => {
    const { pathname, searchParams } = new URL(request, "http://fixture");
    if (pathname === "/api/novels") {
      app.lists++;
      assert.equal(searchParams.get("category"), category);
      const offset = Number(searchParams.get("offset"));
      return { total: books.length, books: books.toReversed().slice(offset, offset + 2) };
    }
    const id = pathname.split("/")[3], book = books.find(b => b.id === id);
    if (pathname.endsWith("/cancel")) {
      assert.equal(body.jobId, active?.id);
      cancelled.push(body.jobId);
      active = null;
      return {};
    }
    if (!pathname.endsWith("/guide")) return { book, chapters };
    if (body) {
      assert.deepEqual(body, { sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision, scope: "full" });
      assert(!active, "The previous worker must have finished");
      launched.push(id);
      active = { id: "job-" + launched.length, scope: "full", running: true, message: "处理中" };
      app.polls = 0;
      return { job: active };
    }
    const guide = saved.get(id) ?? null;
    if (!active) return { job: null, guide };
    if (app.polls++ === 0) return { job: active, guide: null };
    const job = { ...active, running: false };
    active = null;
    if (app.failure?.(id)) return { job: { ...job, error: "模型中止" }, guide };
    if (app.cancel?.(id)) return { job: { ...job, cancelled: true }, guide };
    const result = complete(guide);
    app.change?.(id, result);
    await put(id, result);
    return { job: app.restart ? null : job, guide: result };
  };
  const options = {
    dataDir, request: (request, body) => app.intercept ? app.intercept(route, request, body) : route(request, body),
    log(line) {
      logs.push(line);
      if (line.includes("进度和备份保存在 ")) app.folder = line.split("进度和备份保存在 ")[1];
    },
    async sleep(ms) {
      waits.push(ms);
      assert(waits.length < 100, "unbounded retry");
      await app.onWait?.();
    }
  };
  app.run = (args = { category }, overrides) => runGuideBatch(args, { ...options, ...overrides });
  app.queue = async () => JSON.parse(await read(path.join(app.folder, "queue.json")));
  return app;
}

try {
  const article = complete(old);
  article.events[0].status = "confirmed";
  article.world[0].id = "w1";
  article.worldOverview = [{ title: "沿江居民", text: "小江靠渡船过河。", entryIds: ["w1"], eventIds: ["e1"] }];
  article.arcs = [{ title: "渡江", paragraphs: [{ text: "小船抵达码头。", eventIds: ["e1"] }] }];
  assert.equal(verifyGuide(article, old, chapters).arcs, 1);
  assert.throws(() => verifyGuide({ ...article, arcs: [] }, old, chapters), /剧情篇章/);
  assert.throws(() => verifyGuide({ ...article, worldGroups: [{ title: "交通", entryIds: ["w1", "w1"] }] }, old, chapters), /目录分组/);
  assert.throws(() => verifyGuide({ ...article, worldOverview: [{ ...article.worldOverview[0], eventIds: ["e2"] }] }, old, chapters), /概述/);
  const modern = { ...article, analysisVersion: 3, worldGroups: [], characterGroups: [] };
  assert.equal(verifyGuide(modern, old, chapters).version, 3);
  for (const key of ["worldGroups", "characterGroups", "worldOverview", "arcs"]) {
    for (const invalid of [undefined, null, "", {}, false]) {
      assert.throws(() => verifyGuide({ ...modern, [key]: invalid }, old, chapters), new RegExp(key));
    }
    const absent = { ...modern };
    delete absent[key];
    assert.throws(() => verifyGuide(absent, old, chapters), new RegExp(key));
  }
  for (const key of ["entryIds", "eventIds"]) {
    const dup = structuredClone(modern);
    dup.worldOverview[0][key].push(dup.worldOverview[0][key][0]);
    assert.throws(() => verifyGuide(dup, old, chapters), /概述/);
  }
  for (const bad of [
    { characterGroups: [{ title: "船工", names: ["小江"] }] },
    { worldGroups: [{ title: "航运", entryIds: ["w1"] }] },
    { arcs: [] }, { arcs: [{ title: "抵达", paragraphs: { length: 1 } }] },
    { events: [...modern.events, { ...modern.events[0], id: "e2" }] }
  ]) assert.throws(() => verifyGuide({ ...modern, ...bad }, old, chapters));
  assert.equal(verifyGuide({ ...modern, world: [], worldOverview: [], events: [], threads: [], arcs: [] }, old, chapters).arcs, 0);
  assert.throws(() => verifyGuide(article, { ...old, analysisVersion: 3 }, chapters), /新版完整导读/);
  const tagged = await fixture(["a", "b", "c"]);
  for (const b of tagged.books) Object.assign(b, { category: "都市", tags: ["A"] });
  tagged.intercept = async (next, request, body) => {
    const url = new URL(request, "http://fixture");
    if (url.pathname !== "/api/novels") return next(request, body);
    assert.equal(url.searchParams.get("tag"), "A");
    return { total: tagged.books.length, tag: "A", books: tagged.books };
  };
  tagged.change = (_, result) => Object.assign(result, { analysisVersion: 3, arcs: [], worldOverview: [], worldGroups: [],
    characterGroups: [], world: [], events: [], threads: [] });
  const started = await tagged.run({ tag: "A", limit: 1 });
  tagged.books[2].tags = [];
  await tagged.run({ resume: started.folder });
  assert.deepEqual(tagged.launched, ["a", "b"]);
  assert.deepEqual((await tagged.queue()).items.map(r => r.state), ["done", "done", "failed"]);
  const report = await read(path.join(started.folder, "导读进度.md"));
  assert.match(report, /A 标签/);
  assert.match(report, /概述 .*设定分组 .*人物分组/);
  assert.match(report, /v3/);
  const test = await fixture(["a", "b", "c"]);
  await assert.rejects(test.run({}), /完整分类名/);
  await assert.rejects(test.run({ category, resume: temp.tempDir }), /完整分类名/);
  await assert.rejects(test.run({ category: "all" }), /完整分类名/);
  await assert.rejects(test.run({ category, limit: 0 }), /正整数/);
  await test.put("a", old);
  const before = await read(test.file("a"));
  const pilot = await test.run({ category, limit: 1 });
  assert.deepEqual(test.launched, ["a"]);
  const first = pilot.plan.items[0];
  assert.equal(first.review.chapters, 3);
  assert.equal(first.review.story, 1, "front matter can have no plot");
  const backup = path.join(pilot.folder, "before", first.key + ".json");
  assert.equal(await read(backup), before);
  test.books.push({ ...test.books[0], id: "later" });
  test.books[1].category = "另一类";
  await test.run({ resume: path.join(pilot.folder, "queue.json") });
  assert.deepEqual((await test.queue()).items.map(b => b.state), ["done", "failed", "done"]);
  assert.equal(test.lists, 2, "resuming must not re-plan the category");
  assert.equal(await read(backup), before);
  assert.deepEqual(test.launched, ["a", "c"]);
  assert.match(await read(path.join(pilot.folder, "导读进度.md")), /已校验 2 \/ 3/);
  const edited = await test.queue();
  edited.category = "篡改分类";
  await fs.writeFile(path.join(pilot.folder, "queue.json"), JSON.stringify(edited));
  await assert.rejects(test.run({ resume: pilot.folder }), /已变更/);

  for (const mutate of [
    g => g.analysisVersion--, g => g.story[0].sourceIndex++, g => g.story[0].paragraph++,
    g => g.story[0].chapter = 999, g => g.threads[0].eventIds = ["e404"], g => g.summary = "覆盖",
    g => g.events[0].evidence = "", g => g.world[0].chapter = 999, g => g.relationships[0].to = "未登场"
  ]) {
    const guide = structuredClone(complete(old));
    mutate(guide);
    assert.throws(() => verifyGuide(guide, old, chapters));
  }
  const sparse = { ...complete(null), events: [], threads: [], relationships: [], characters: [], world: [] };
  assert.equal(verifyGuide(sparse, null, chapters).world, 0);

  const mismatch = await fixture();
  await mismatch.put("a", old);
  mismatch.saved.set("a", null);
  assert.equal((await mismatch.run()).plan.items[0].state, "failed");
  assert.equal(mismatch.launched.length, 0);

  const recovery = await fixture();
  let posts = 0, reads = 0, interruptions = 0;
  recovery.intercept = async (next, request, body) => {
    if (body) {
      if (++posts === 1) throw error(409, "本机正在处理其他小说任务");
      if (posts === 2) throw error(503, "小说后台正在停止。");
      if (posts === 3) throw Object.assign(new Error("未连接"), { cause: { code: "ECONNREFUSED" } });
      await next(request, body);
      throw error(502, "已提交但响应断开");
    }
    if (request.includes("/guide?") && !reads++) return { job: { id: "external", scope: "full", running: true } };
    if (posts === 4 && !interruptions++) throw error(503);
    return next(request);
  };
  recovery.restart = true;
  assert.equal((await recovery.run()).plan.items[0].state, "done");
  assert.deepEqual(recovery.launched, ["a"]);

  const failure = await fixture(["a", "b", "c"]);
  await failure.put("a", old);
  failure.failure = id => id === "a" || (id === "b" && failure.launched.length === 4);
  assert.deepEqual((await failure.run()).plan.items.map(i => i.state), ["failed", "done", "done"]);
  assert.deepEqual(failure.launched, ["a", "a", "a", "b", "b", "c"]);

  const badResult = await fixture(["a", "b"]);
  await badResult.put("a", old);
  badResult.change = (id, guide) => { if (id === "a") guide.threads[0].eventIds = ["gone"]; };
  const invalid = await badResult.run();
  assert.deepEqual(invalid.plan.items.map(i => i.state), ["failed", "done"]);
  assert.match(invalid.plan.items[0].error, /故事线/);
  const firstBackup = path.join(invalid.folder, "before", invalid.plan.items[0].key + ".json");
  assert.deepEqual(JSON.parse(await read(firstBackup)), old);
  assert.deepEqual(badResult.launched, ["a", "b"]);

  const storageError = await fixture(["a", "b"]);
  storageError.intercept = (next, url, body) => {
    if (url.includes("/a/guide?")) throw error(500, "无法读取已保存的导读。");
    return next(url, body);
  };
  assert.deepEqual((await storageError.run()).plan.items.map(i => i.state), ["failed", "done"]);
  assert.deepEqual(storageError.launched, ["b"]);

  const drift = await fixture();
  drift.failure = () => true;
  drift.onWait = async () => { if (drift.waits.at(-1) >= 10000) await drift.put("a", old); };
  assert.equal((await drift.run()).plan.items[0].state, "failed");
  assert.equal(drift.launched.length, 1, "manual edits must block retry");

  const crash = await fixture();
  crash.onWait = async () => {
    await assert.rejects(crash.run({ resume: crash.folder }), /已有进程/);
    throw error(502);
  };
  await assert.rejects(crash.run(), /服务未就绪/);
  crash.onWait = null;
  assert.equal((await crash.run({ resume: crash.folder })).plan.items[0].state, "done");
  assert.equal(crash.launched.length, 1);

  const unknown = await fixture();
  let requests = 0;
  unknown.intercept = async (next, request, body) => {
    if (body) { requests++; throw error(502); }
    return next(request);
  };
  assert.equal((await unknown.run()).plan.items[0].state, "uncertain");
  await unknown.run({ resume: unknown.folder });
  assert.equal(requests, 1, "missing receipts cannot cause another generation");

  const user = await fixture(["a", "b"]);
  user.cancel = id => id === "a";
  assert.deepEqual((await user.run()).plan.items.map(i => i.state), ["cancelled", "pending"]);
  await user.run({ resume: user.folder });
  assert.deepEqual(user.launched, ["a", "b"]);
  for (const owner of ["self", "other"]) {
    const interrupt = await fixture(["a", "b"]);
    const stop = new AbortController();
    if (owner === "other") interrupt.intercept = (next, request) => request.includes("/guide?")
      ? { job: { id: "another", scope: "proofread", running: true } } : next(request);
    interrupt.onWait = () => stop.abort();
    await interrupt.run({ category }, { signal: stop.signal });
    assert.deepEqual(interrupt.cancelled, owner === "self" ? ["job-1"] : []);
    assert.deepEqual(interrupt.launched, owner === "self" ? ["a"] : []);
  }
  console.log("PASS frozen full-guide queue, original backups, review, busy/restart/receipt recovery, retries and cancellation");
} finally {
  globalThis.fetch = originalFetch;
  temp.cleanup();
}
