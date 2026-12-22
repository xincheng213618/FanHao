// Full guides share the reader's single local worker. Persist intent before a
// POST and reconcile receipts afterwards, including across client restarts.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { articleVersion, verifyArticle } from "../src/modules/novels/server/guide-structure.js";
import { matchesShelf, planBatch } from "./novel_catalog_batch.mjs";
import { hasSourceCatalog } from "../public/modules/novels/catalog-layout.js";
import { novelGuideKey } from "../src/modules/novels/server/proof-store.js";

const base = "http://127.0.0.1:29998";
const data = fileURLToPath(new URL("../data/", import.meta.url));
const now = () => new Date().toISOString();
const hash = raw => createHash("sha256").update(raw).digest("hex");
const snapshot = ({ sourceRealm, catalogRevision }) => ({ sourceRealm, catalogRevision });
const text = value => typeof value === "string" && value.trim();
const states = { pending: "排队", waiting: "等待空闲", submitting: "核对提交", running: "生成中", retry: "等待重试",
  checking: "校验中", done: "已校验", failed: "失败", cancelled: "已停止", uncertain: "需核对" };

async function api(route, body) {
  const response = await fetch(base + route, {
    redirect: "error", signal: AbortSignal.timeout(30000),
    ...(body && { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw Object.assign(new Error(payload?.error || "导读服务响应不完整"), {
    status: response.ok ? 502 : response.status
  });
  return payload;
}

function transient(error) {
  if (error.status === 500 && /无法读取已保存的导读/.test(error.message)) return false;
  return [408, 429, 500, 502, 503, 504].includes(error.status) || error.name === "TimeoutError" ||
    ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"].includes(error.cause?.code);
}

function readingChapters(chapters, catalog) {
  if (!catalog || (catalog.origin !== "source" && hasSourceCatalog(chapters))) return chapters;
  assert(catalog.chapters?.length && catalog.sources?.length === chapters.length &&
    catalog.sources.every((s, i) => s.id === chapters[i].id && s.index === chapters[i].index), "阅读目录与原文不一致");
  for (const [i, row] of catalog.chapters.entries()) {
    const part = catalog.sources[row.source];
    assert(row.index === i + 1 && part && part.start <= row.start && row.start < part.end, "阅读目录跳转位置无效");
  }
  return catalog.chapters;
}

export function verifyGuide(guide, previous, chapters) {
  assert(guide?.scope === "full" && [2, articleVersion].includes(guide.analysisVersion) &&
    !(previous?.analysisVersion === articleVersion && guide.analysisVersion === 2) && text(guide.updatedAt) &&
    guide.updatedAt !== previous?.updatedAt, "未生成新版完整导读");
  for (const field of ["catalog", "summary", "summaryModel", "summaryUpdatedAt", "summaryPrevious"]) {
    assert(isDeepStrictEqual(guide[field], previous?.[field]), "原目录或简介已改变");
  }
  const reading = readingChapters(chapters, guide.catalog);
  assert(guide.chapterCount === reading.length && guide.lastChapter === reading.at(-1)?.index &&
    guide.charactersRead > 0, "读取范围与全书不一致");
  for (const field of ["story", "characters", "world", "events", "relationships", "threads"]) {
    assert(Array.isArray(guide[field]), "缺少导读栏目 " + field);
  }
  const positions = new Map(reading.map(row => [row.index, row]));
  // Front matter, notes, missing serial posts and ads can have no recap.
  let last = 0;
  for (const row of guide.story) {
    const chapter = positions.get(row.chapter);
    assert(chapter && row.chapter > last && text(row.text), "回顾为空、重复或章节错位");
    if (reading !== chapters) {
      assert(row.sourceIndex === guide.catalog.sources[chapter.source].index && row.paragraph === chapter.start,
        "回顾与阅读目录的原文章段不一致");
    } else assert(row.sourceIndex == null || row.sourceIndex === row.chapter, "回顾来源章节有误");
    last = row.chapter;
  }
  assert(last, "全书没有可显示的回顾");
  const visible = new Set(guide.story.map(row => row.chapter));
  const evidence = item => visible.has(item?.chapter) && text(item.evidence);
  const names = new Set(), events = new Set();
  for (const person of guide.characters) {
    assert(visible.has(person.chapter) && text(person.name) && !names.has(person.name), "人物重名或章节越界");
    names.add(person.name);
    assert(!person.sources || person.sources.every(evidence), "人物引文错位");
  }
  for (const row of guide.world) {
    assert(text(row.topic) && text(row.text) && evidence(row) && (!row.sources || row.sources.every(evidence)), "世界观依据不完整");
  }
  for (const edge of guide.relationships) {
    assert(evidence(edge) && names.has(edge.from) && names.has(edge.to) && edge.from !== edge.to && text(edge.type), "人物关系引用错误");
  }
  for (const event of guide.events) {
    assert(evidence(event) && text(event.id) && text(event.text) && !events.has(event.id), "事件编号重复或依据缺失");
    events.add(event.id);
  }
  for (const thread of guide.threads) {
    assert(text(thread.title) && text(thread.text) && Array.isArray(thread.eventIds) && thread.eventIds.length &&
      thread.eventIds.every(id => events.has(id)) && new Set(thread.eventIds).size === thread.eventIds.length,
      "故事线引用了不存在或重复的事件");
  }
  const article = verifyArticle(guide);
  return { chapters: reading.length, story: guide.story.length, characters: names.size, world: guide.world.length,
    ...article,
    relationships: guide.relationships.length, events: events.size, threads: guide.threads.length, updatedAt: guide.updatedAt };
}

const cell = value => String(value ?? "").replace(/[\r\n|[\]<>\\*_\x60]/g, " ");
function report(plan) {
  const count = state => plan.items.filter(row => row.state === state).length;
  const lines = ["# " + (plan.tag === "A" ? "A 标签" : cell(plan.category) + " 分类") + " · 全书导读", "",
    `已校验 ${count("done")} / ${plan.items.length} 本，失败 ${count("failed")} 本，需核对 ${count("uncertain")} 本`,
    "", "原导读备份保存在 before 目录，文件名对应 queue.json 的 key。未生成过导读的书记录为 null。", "",
    "| 作品 | 状态 | 回顾 / 章节 | 设定 | 人物 | 关系 | 事件 | 剧情篇章 | 专题线索 | 概述 | 设定分组 | 人物分组 | 校验版本 | 说明 |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|"];
  for (const b of plan.items) {
    const v = b.review;
    lines.push("| [" + cell(b.title) + "](" + base + "/novels/" + encodeURIComponent(b.id) + "?guide=1) | " +
      [states[b.state], v && v.story + " / " + v.chapters, v?.world, v?.characters, v?.relationships, v?.events,
        v?.arcs, v?.threads, v?.overview, v?.worldGroups, v?.characterGroups,
        v && (v.version === articleVersion ? "v3" : "旧版兼容"), cell(b.error || b.progress || v?.updatedAt)].join(" | ") + " |");
  }
  return lines.join("\n") + "\n";
}

async function stored(file, guide) {
  const content = await fs.readFile(file, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  let parsed = null;
  if (content !== null) {
    try { parsed = JSON.parse(content); }
    catch { throw Error("本机导读文件格式错误，已跳过"); }
  }
  assert(isDeepStrictEqual(parsed, guide), "本机导读文件与接口返回不一致");
  return content ?? "null";
}

async function backup(file, raw, b) {
  if (!b.before) {
    await fs.writeFile(file, raw, { flag: "wx", flush: true }).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
    b.before = hash(raw);
  }
  assert(hash(raw) === b.before && hash(await fs.readFile(file)) === b.before, "导读或原备份已变化，跳过该书");
}

async function acquire(lock) {
  try {
    await fs.writeFile(lock, String(process.pid), { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const pid = Number(await fs.readFile(lock, "utf8"));
    assert(Number.isSafeInteger(pid) && pid > 0, "无法识别已有任务锁");
    try { process.kill(pid, 0); }
    catch (cause) {
      if (cause.code !== "ESRCH") throw cause;
      await fs.unlink(lock);
      return fs.writeFile(lock, String(process.pid), { flag: "wx" });
    }
    throw Error("已有进程正在处理该批次");
  }
}

// The original category list is immutable. Never discover new titles on resume.
function identity(plan) {
  return [plan.tag ? { tag: plan.tag } : plan.category, plan.started, plan.items.map(b => [b.id, b.sourceRealm, b.catalogRevision, b.title, b.originalCount, b.chars])];
}

export async function runGuideBatch({ category, tag, resume, limit = Infinity }, {
  dataDir = data, request = api, sleep = delay, signal, log = console.log
} = {}) {
  assert([category, tag, resume].filter(Boolean).length === 1 && (tag === undefined || tag === "A") &&
    (!category || (category === category.trim() && category !== "all")), "请指定完整分类名、--tag=A 或原批次目录");
  assert(limit === Infinity || (Number.isSafeInteger(limit) && limit > 0), "处理本数必须为正整数");
  const wait = ms => sleep(ms, undefined, { signal });
  async function read(route) {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try { return await request(route); }
      catch (error) {
        if (!transient(error) || attempt >= 9) throw error;
        log("导读服务暂不可用，等待恢复 " + (attempt + 1) + " / 9");
        await wait(Math.min(30000, 1000 * 2 ** attempt));
      }
    }
  }
  const logs = path.join(dataDir, "migration-logs");
  let folder, plan;
  if (resume) {
    const target = path.resolve(resume);
    folder = await fs.realpath(path.basename(target) === "queue.json" ? path.dirname(target) : target);
    assert(path.dirname(folder) === await fs.realpath(logs) && path.basename(folder).startsWith("novel-guides-"), "请选择原导读批次目录");
  } else {
    plan = await planBatch(category, read, tag);
    for (const b of plan.items) b.key = novelGuideKey(b);
    await fs.mkdir(logs, { recursive: true });
    folder = await fs.mkdtemp(path.join(logs, "novel-guides-" + now().slice(0, 19).replace(/[-:]/g, "") + "-"));
    await fs.mkdir(path.join(folder, "before"));
    await fs.writeFile(path.join(folder, "books.json"), JSON.stringify(identity(plan)), { flag: "wx", flush: true });
  }
  const lock = path.join(folder, "queue.lock"), file = path.join(folder, "queue.json");
  async function save() {
    plan.updated = now();
    const temp = path.join(folder, randomUUID() + ".tmp");
    await fs.writeFile(temp, JSON.stringify(plan, null, 2), { flag: "wx", flush: true });
    await fs.rename(temp, file);
    // An editor holding the human-readable report must not turn a saved
    // submission into an ambiguous one. The durable queue is authoritative.
    await fs.writeFile(path.join(folder, "导读进度.md"), report(plan)).catch(error => {
      if (!["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      log("进度表正被占用，已保存 queue.json");
    });
  }
  await acquire(lock);
  try {
    if (resume) {
      plan = JSON.parse(await fs.readFile(file, "utf8"));
      assert(JSON.stringify(identity(plan)) === await fs.readFile(path.join(folder, "books.json"), "utf8"), "原批次书目或分类已变更");
    }
    assert(plan.items.every(b => b.key === novelGuideKey(b) && text(b.id) && !/^\.{1,2}$/.test(b.id) && Object.hasOwn(states, b.state)),
      "批次中的书籍标识或状态无效");
    await save();
    log(`本批共 ${plan.items.length} 本，进度和备份保存在 ${folder}`);
    let processed = 0;
    for (const b of plan.items) {
      if (["done", "cancelled", "failed"].includes(b.state)) continue;
      if (processed++ >= limit || signal?.aborted) break;
      const route = "/api/novels/" + encodeURIComponent(b.id);
      const guide = route + "/guide";
      const status = () => read(guide + "?" + new URLSearchParams(snapshot(b)));
      const live = path.join(dataDir, "novel-guides", b.key + ".json");
      const old = path.join(folder, "before", b.key + ".json");
      async function checkBook() {
        const { book, chapters } = await read(route);
        assert(matchesShelf(book, plan) && book.id === b.id && novelGuideKey(book) === b.key &&
          book.title === b.title && chapters.length === b.originalCount, "书目、分类或目录已变化");
        return chapters;
      }
      async function mark(state, progress) {
        if (b.state === state && b.progress === progress) return;
        b.state = state;
        b.progress = progress;
        await save();
        log("《" + b.title + "》" + (progress || b.error || states[state]));
      }
      let blocked = 0;
      async function busy(message = "本机有其他任务，等待空闲") {
        await mark("waiting", message);
        await wait(Math.min(30000, 2000 * 2 ** blocked++));
      }
      try {
        delete b.error;
        for (;;) {
          signal?.throwIfAborted();
          let result = await status();
          const job = result.job;
          const awaiting = ["submitting", "running", "checking", "uncertain"].includes(b.state);
          if (!awaiting) {
            if (job?.running) { await busy(); continue; }
            const chapters = await checkBook();
            readingChapters(chapters, result.guide?.catalog);
            await backup(old, await stored(live, result.guide), b);
            b.previousJob = job?.id;
            b.jobId = undefined;
            b.received = false;
            b.startedAt ??= now();
            await mark("submitting", "已备份，正在提交");
            if (signal?.aborted) { await mark("pending", "尚未提交"); break; }
            try {
              result = await request(guide, { ...snapshot(b), scope: "full" });
            } catch (error) {
              // Only an explicit refusal proves that no worker was started.
              if (error.status === 409 && /其他小说任务/.test(error.message)) {
                await busy();
                continue;
              }
              if ((error.status === 503 && /正在停止/.test(error.message)) ||
                  ["ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"].includes(error.cause?.code)) {
                await busy("服务尚未接收任务，等待恢复");
                continue;
              }
              if (!transient(error)) throw error;
              await wait(1500);
              continue;
            }
            if (result?.job?.scope !== "full" || !result.job.id || result.job.id === b.previousJob) continue;
            b.jobId = result.job.id;
            b.received = true;
            blocked = 0;
            await mark("running", result.job.message || "正在生成");
            continue;
          }
          // A missing POST response can be observed but never cancelled as our own.
          if (!b.jobId && job?.scope === "full" && job.id !== b.previousJob) b.jobId = job.id;
          const matches = job?.id && job.id === b.jobId && job.scope === "full";
          if (matches && job.cancelled) {
            await mark("cancelled", "已明确停止，本批暂停");
            break;
          }
          if (job?.running) {
            await mark(matches ? "running" : "uncertain", matches ? job.message : "等待其他任务结束后核对结果");
            await wait(5000);
            continue;
          }
          const raw = await stored(live, result.guide);
          const original = await fs.readFile(old, "utf8");
          assert(b.before && hash(original) === b.before, "原导读备份已变化");
          const digest = hash(raw);
          if (digest === b.before && matches && job.error) {
            b.failures = (b.failures || 0) + 1;
            if (!b.received || b.failures > 2) throw Error(job.error);
            await mark("retry", job.error + "　稍后重试 " + b.failures + " / 2");
            await wait(b.failures * 10000);
            continue;
          }
          if (digest === b.before && !matches) {
            await mark("uncertain", "任务回执丢失或服务已重启，未重复提交");
            break;
          }
          await mark("checking", "正在核对导读与目录");
          b.review = verifyGuide(result.guide, JSON.parse(original), await checkBook());
          b.after = digest;
          b.finishedAt = now();
          await mark("done");
          break;
        }
      } catch (error) {
        if (signal?.aborted) {
          if (b.state === "running" && b.received && b.jobId) {
            await mark("cancelled", "收到停止信号，已停止本批");
            await request(guide + "/cancel", { jobId: b.jobId }).catch(e => log("停止任务未获确认，" + e.message));
          }
          break;
        }
        if (transient(error) || (error.code?.startsWith("E") && error.code !== "ERR_ASSERTION")) throw error;
        b.error = error.message;
        await mark("failed");
      }
      if (b.state === "cancelled") break;
    }
    return { folder, plan };
  } finally {
    await fs.unlink(lock);
  }
}

const usage = "node tools/novel_guide_batch.mjs --category=完整分类名 --limit=1\nnode tools/novel_guide_batch.mjs --tag=A\nnode tools/novel_guide_batch.mjs --resume=批次目录";
async function main() {
  const { values } = parseArgs({ options: { category: { type: "string" }, tag: { type: "string" }, resume: { type: "string" },
    limit: { type: "string" }, help: { type: "boolean" } } });
  if (values.help) { console.log(usage); return; }
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  const { plan } = await runGuideBatch({ ...values, limit: values.limit == null ? Infinity : Number(values.limit) }, { signal: stop.signal });
  const count = state => plan.items.filter(row => row.state === state).length;
  console.log(`已校验 ${count("done")} / ${plan.items.length} 本，失败 ${count("failed")} 本，需核对 ${count("uncertain")} 本，已停止 ${count("cancelled")} 本`);
  if (stop.signal.aborted) process.exitCode = 130;
  else if (count("failed") || count("uncertain") || count("cancelled")) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
