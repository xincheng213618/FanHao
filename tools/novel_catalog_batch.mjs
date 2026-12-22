// Single local-model slot. A frozen list and the server's own snapshots keep
// a resumed run from touching books added, moved or replaced after planning.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { hasATag } from "../public/modules/novels/novel-tags.js";
import { catalogParagraphs, chapterLabel, formatChapterNumber, forumBodyLine, forumDate, forumFooter, readEditionChapter } from "../public/modules/novels/catalog-layout.js";

const base = "http://127.0.0.1:29998";
const root = fileURLToPath(new URL("../data/migration-logs/", import.meta.url));
const snapshot = ({ sourceRealm, catalogRevision }) => ({ sourceRealm, catalogRevision });
const url = book => "/api/novels/" + encodeURIComponent(book.id);
const now = () => new Date().toISOString();

async function api(route, body) {
  const response = await fetch(base + route, {
    redirect: "error", signal: AbortSignal.timeout(30000),
    ...(body && { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const data = await response.json().catch(() => {
    throw Object.assign(new Error("目录服务响应不完整"), { status: response.ok ? 502 : response.status });
  });
  if (!response.ok) throw Object.assign(new Error(data.error || "HTTP " + response.status), { status: response.status });
  return data;
}

function transient(error) {
  return [408, 429, 500, 502, 503, 504].includes(error.status) || error.name === "TimeoutError" ||
    ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"].includes(error.cause?.code);
}

export function matchesShelf(book, plan) {
  return plan.tag === "A" ? hasATag(book) : book.category === plan.category;
}

export async function planBatch(category, get = api, tag) {
  assert(tag ? tag === "A" && !category : category?.trim() && category !== "all", "请指定一个分类的完整名称或 A 标签");
  const filter = tag ? { tag } : { category };
  const items = [];
  const ids = new Set();
  let total;
  do {
    const page = await get("/api/novels?" + new URLSearchParams({ ...filter, offset: items.length, limit: 100 }));
    if (filter.tag) assert(page.tag === filter.tag, "当前服务未启用标签筛选，无法创建新的标签批次");
    total ??= page.total;
    assert(total > 0 && page.total === total && page.books.length, "分类为空或清单已变化");
    for (const b of page.books) {
      assert(matchesShelf(b, filter) && !ids.has(b.id) && b.sourceRealm && b.catalogRevision, "分类或书目身份不匹配");
      ids.add(b.id);
      items.push({ id: b.id, ...snapshot(b), title: b.title, originalCount: b.chapterCount, chars: b.charCount, state: "pending" });
    }
  } while (items.length < total);
  assert.equal(items.length, total);
  return { ...filter, started: now(), items: items.sort((a,b) => a.chars - b.chars) };
}

export async function verifyCatalog(b, catalog, get = api) {
  assert(catalog?.chapters?.length && catalog.sources?.length, "没有生成目录");
  const params = new URLSearchParams(snapshot(b));
  const { chapters } = await get(url(b) + "/catalog?all=1&order=asc&" + params);
  assert.equal(chapters.length, catalog.sources.length, "来源章数变化");
  const source = new Map(), paragraphs = [];
  let characters = 0;
  for (const [i, part] of catalog.sources.entries()) {
    assert(chapters[i].id === part.id && chapters[i].index === part.index && part.start === paragraphs.length + 1, "来源不连续");
    params.set("chapterId", part.id);
    const { chapter } = await get(url(b) + "/chapters/" + part.index + "?" + params);
    assert.equal(chapter.id, part.id);
    source.set(part.id, chapter);
    if (part.restoreTitle) {
      assert(chapter.title === chapters[i].title && !chapter.content.trimStart().startsWith(chapter.title), "标题还原重复或与源书不符");
    }
    const text = part.restoreTitle ? chapter.title + "\n\n" + chapter.content : chapter.content;
    const lines = catalogParagraphs(text, part.cuts);
    if (part.cuts) assert(lines.join("").replace(/\s/gu, "") === text.replace(/\s/gu, ""), "行内分章改变了原文");
    for (const line of lines) paragraphs.push(line);
    assert.equal(part.end, paragraphs.length + 1);
    characters += [...chapter.content].length;
  }
  assert.equal(characters, catalog.charactersRead, "未通读全部原始章节");
  const skip = new Set(catalog.omit);
  const serial = catalog.chapters.some(r => r.forumPost && r.inferredNumber);
  const banners = new Set(chapters.flatMap(c => ["",c.title,"("+c.title+")","（"+c.title+"）"].map(label => "【"+b.title+"】"+label)));
  const repeated = new Set();
  for (const { start, end } of catalog.repeats || []) {
    assert(start >= 1 && end > start && end <= paragraphs.length + 1);
    const length = end - start;
    const match = paragraphs.findIndex((line, i) => i + length < start && line === paragraphs[start - 1] &&
      paragraphs.slice(start - 1, end - 1).every((s, k) => paragraphs[i + k] === s));
    assert(match !== -1, "无法证明隐藏部分确实重复");
    for (let i = start; i < end; i++) repeated.add(i);
  }
  for (const n of skip) {
    assert(n >= 1 && n <= paragraphs.length, "隐藏范围越界");
    const i = catalog.sources.findIndex(part => part.start === n);
    const heading = i !== -1 && chapters[i].title === paragraphs[n - 1];
    const marker = /^(?:[（(][一二三四五六七八九十百千〇零\d]+[）)]|\d{4}-\d{1,2}-\d{1,2} \d{4} #\d+|\w+ 该用户已被删除|.*精华\s*积分\s*NA帖子.*注册\s*NA.*)$/u.test(paragraphs[n - 1]);
    const row = catalog.chapters.find(r => r.start === n);
    const printedTitle = row?.sourceTitle && [row.sourceTitle, b.title + "——" + row.sourceTitle].includes(paragraphs[n-1].replace(/。$/u, ""));
    const line = paragraphs[n-1];
    const forum = serial && (forumFooter.test(line) || forumDate.test(line) || banners.has(line) ||
      /^(?:【(?:未完)?待续】|\.|[＊*]{10,})$/u.test(line));
    assert(repeated.has(n) || heading || marker || printedTitle || forum || (n === 1 && paragraphs[0] === b.title), "有未解释的正文省略");
  }
  const names = new Set();
  const printed = new Set(catalog.chapters.filter(r => !r.titleOrigin).map(r => r.title));
  let next = 1, number = 0, volumes = 0, missing = 0, longest = 0;
  for (const [i, row] of catalog.chapters.entries()) {
    assert(row.index === i+1 && row.start === next && row.end > row.start && row.end <= paragraphs.length+1, "新目录缺段或重叠");
    const part = catalog.sources[row.source];
    assert(part && part.start <= row.start && row.start < part.end, "章节跳转位置与原文不一致");
    if (catalog.origin === "source") {
      assert(row.title.trim() || row.displayNumber, "原书条目缺少标题和章号");
      if (row.titleOrigin === "ai") {
        assert(row.sourceTitle && !row.extra && !row.missing && row.title.trim(), "补名对象无效");
        const [label, title] = chapterLabel({ title: row.sourceTitle });
        assert(label && !title && formatChapterNumber(label) === row.displayNumber, "补名覆盖了原书标题或章号");
        assert(!names.has(row.title) && !printed.has(row.title), "补写的章名重复");
      } else if (row.sourceTitle && !row.extra) {
        const stored = row.displayNumber === "" ? chapterLabel(row)[1] : row.title.replace(/^、\s*/u, "");
        assert.equal(stored, chapterLabel({ title: row.sourceTitle })[1], "原书章名已变化");
      }
    } else assert(row.title.trim() && !names.has(row.title.trim()), "未命名或标题重复");
    names.add(row.title.trim());
    if (!row.extra) assert.equal(row.number, ++number);
    if (row.volumeIndex) assert.equal(row.volumeIndex, ++volumes);
    if (row.missing) missing++;
    const { content } = await readEditionChapter(catalog, row, s => source.get(s.id));
    const expected = paragraphs.slice(row.start-1, row.end-1).filter((_, j) => !skip.has(row.start+j));
    if (row.forumPost) {
      assert(serial, "未确认连载结构");
      for (const [j,line] of expected.entries()) expected[j] = forumBodyLine(line);
    }
    if (row.headingPrefix) {
      assert(!skip.has(row.start) && !row.titleOrigin && row.sourceTitle && row.title &&
        [row.sourceTitle, b.title + "——" + row.sourceTitle].includes(row.headingPrefix) && expected[0].startsWith(row.headingPrefix), "行内章名与原文不一致");
      expected[0] = expected[0].slice(row.headingPrefix.length).trimStart();
      assert(expected[0], "行内分章无正文");
    }
    assert(content === expected.join("\n\n"), "章节正文不一致");
    assert.equal([...expected.join("")].length, row.charCount, "正文长度不匹配");
    longest = Math.max(longest, row.charCount);
    next = row.end;
  }
  assert.equal(next, paragraphs.length+1, "尾部未覆盖");
  return { origin: catalog.origin, volumes, numbered: number, entries: catalog.chapters.length, missing, repeatedParagraphs: repeated.size, longest,
    characters, paragraphs: paragraphs.length, updatedAt: catalog.updatedAt,
    examples: catalog.chapters.filter(row => !row.missing && !row.extra).slice(0, 3).map(row => row.title || row.displayNumber) };
}

export async function runBatch(plan, save, request = api, sleep = delay) {
  for (const b of plan.items) {
    if (b.state === "done") continue;
    const guide = url(b) + "/guide";
    // A failed poll or chapter read must not start the model over.
    async function read(route) {
      for (let attempt = 0; ; attempt++) {
        try { return await request(route); }
        catch (error) {
          if (!transient(error) || attempt === 2) throw error;
          b.progress = "读取目录服务失败，自动重试 " + (attempt + 1) + " / 2";
          await save(plan);
          await sleep(attempt ? 3000 : 1000);
        }
      }
    }
    const status = () => read(guide + "?" + new URLSearchParams({ ...snapshot(b), catalogOnly: "1" }));
    async function checkBook() {
      const { book } = await read(url(b) + "?catalog=0");
      assert(matchesShelf(book, plan) && book.id === b.id &&
        book.sourceRealm === b.sourceRealm && book.catalogRevision === b.catalogRevision, "书目已变化，请复核");
    }
    async function start(previous) {
      try {
        return await request(guide, { ...snapshot(b), scope: "catalog" });
      } catch (error) {
        // If the POST receipt was lost, recover the job instead of sending a duplicate.
        if (!transient(error)) throw error;
        const result = await status();
        if (result.job?.scope !== "catalog" || result.job.id === previous) throw error;
        if (result.job.cancelled || result.job.error) throw Error(result.job.message || "任务已停止");
        return result;
      }
    }
    try {
      await checkBook();
      let result = await status();
      if (result.job?.running && result.job.scope !== "catalog") throw Error("本机有其他导读任务");
      if (!result.job?.running && (!result.guide?.catalog ||
          (b.reviseVersion && b.reviseVersion === result.guide.catalog.updatedAt))) {
        result = await start(result.job?.id);
      }
      for (let restarts = 0; result.job?.running; restarts++) {
        b.state = "running";
        b.jobId = result.job.id;
        b.startedAt ??= now();
        b.error = undefined;
        do {
          b.progress = result.job.message;
          await save(plan);
          await sleep(10000);
          result = await status();
          assert.equal(result.job?.id, b.jobId, "任务已切换或主服务重启，请核对进度后恢复");
        } while (result.job.running);
        if (result.job.cancelled) throw Error(result.job.message || "任务已停止");
        if (!result.job.error) break;
        // Inference retries belong to the worker. Only replace a crashed worker.
        const crashed = /^导读(?:进程意外退出|生成中断)，请重试。$/u.test(result.job.error);
        if (!crashed || restarts >= 2) throw Error(result.job.message || result.job.error);
        b.progress = "目录进程意外退出，自动重试 " + (restarts + 1) + " / 2";
        await save(plan);
        await sleep(restarts ? 3000 : 1000);
        await checkBook();
        result = await status();
        assert(result.job?.id === b.jobId && !result.job.running && !result.job.cancelled, "任务已切换，停止重试");
        if (result.guide?.catalog && result.guide.catalog.updatedAt !== b.reviseVersion) break;
        result = await start(b.jobId);
      }
      b.state = "checking";
      delete b.progress;
      await save(plan);
      b.review = await verifyCatalog(b, result.guide?.catalog, read);
      if (b.reviseVersion) assert.notEqual(b.review.updatedAt, b.reviseVersion, "未生成修订目录");
      b.state = "done";
      b.finishedAt = now();
      delete b.progress;
      delete b.error;
      await save(plan);
    } catch (error) {
      b.state = "paused";
      b.error = error.message;
      delete b.progress;
      await save(plan);
      throw error;
    }
  }
}

const cell = s => String(s).replace(/[\r\n|[\]<>\\*_\x60]/g, " ");
export function report(plan) {
  const done = plan.items.filter(i => i.state === "done");
  const state = { pending: "排队", done: "已校验", running: "生成中", paused: "已暂停", checking: "校验中" };
  const lines = ["# " + (plan.tag === "A" ? "A 标签" : cell(plan.category) + " 分类") + " · AI 目录试跑", "",
    "已校验 " + done.length + " / " + plan.items.length + " 本　·　单并发　·　" + new Date(plan.updated).toLocaleString("zh-CN"), "",
    "原条目是书库中已有的分段。新条目包括正文、序言和后记。缺文按原书标注，重复仅在阅读版隐藏。", "",
    "| 书名 | 进度 | 原条目 | 卷 | 正文章号 | 新条目 | 说明或章名示例 |", "|---|---|---:|---:|---:|---:|---|"];
  for (const b of plan.items) {
    const v = b.review, link = base + "/novels/" + encodeURIComponent(b.id) + (plan.tag === "A" ? "?tag=A" : "?category=" + encodeURIComponent(plan.category));
    const comment = b.error || b.progress || (v ? [v.missing && v.missing+" 处缺文", v.repeatedParagraphs && v.repeatedParagraphs+" 段重印", ...v.examples].filter(Boolean).join(" · ") : "");
    lines.push("| [" + cell(b.title) + "](" + link + ") | " + state[b.state] + " | " + b.originalCount + " | " +
      (v?.volumes ?? "") + " | " + (v?.numbered ?? "") + " | " + (v?.entries ?? "") + " | " + cell(comment) + " |");
  }
  return lines.join("\n") + "\n";
}

async function main([action, name, category]) {
  assert(/^[a-z0-9-]{1,80}$/i.test(name || "") && ["plan", "run"].includes(action),
    "node tools/novel_catalog_batch.mjs plan <任务名> <完整分类名> 或 run <任务名>");
  const folder = path.join(root, "novel-catalog-" + name);
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, "queue.json"), lock = path.join(folder, "queue.lock");
  const handle = await fs.open(lock, "wx");
  async function save(plan) {
    plan.updated = now();
    await fs.writeFile(file+".tmp", JSON.stringify(plan, null, 2));
    await fs.rename(file+".tmp", file);
    await fs.writeFile(path.join(folder, "目录整理进度.md"), report(plan));
  }
  try {
    await handle.writeFile(String(process.pid));
    if (action === "plan") {
      const plan = await planBatch(category);
      await fs.writeFile(file, JSON.stringify(plan), { flag: "wx" });
      await save(plan);
      console.log(plan.items.length + " 本已加入待处理清单");
    } else {
      const plan = JSON.parse(await fs.readFile(file,"utf8"));
      await runBatch(plan, save);
      console.log(plan.items.length + " 本已全部校验");
    }
  } finally {
    await handle.close();
    await fs.unlink(lock);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
