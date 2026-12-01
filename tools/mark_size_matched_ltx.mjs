import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { workCodeKey } from "../lib/code-parser.js";

const { values } = parseArgs({ options: { actor: { type: "string" }, codes: { type: "string" }, apply: { type: "boolean" } } });
const actor = values.actor?.trim();
const codeKeys = values.codes === undefined ? [] : values.codes.split(",").map((code) => workCodeKey(code.trim()));
if (codeKeys.some((key) => !key)) throw new Error("--codes 请填写有效番号，用逗号分隔");
const codes = new Set(codeKeys);
if (!actor && !codes.size) throw new Error("用法：node tools/mark_size_matched_ltx.mjs --actor <人物> 或 --codes <番号,番号> [--apply]");

const base = "http://127.0.0.1:29998";
async function readJson(route, body) {
  const response = await fetch(`${base}${route}`, {
    cache: "no-store", signal: AbortSignal.timeout(30_000),
    ...(body === undefined ? {} : { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}

async function resolveVideo(code, size) {
  const query = new URLSearchParams({ q: code, filter: "localOnly", limit: "100" });
  const { works, total } = await readJson(`/api/fanhao/search?${query}`);
  if (total > works.length) throw new Error("馆藏搜索结果过多，无法确认唯一归属");
  const exactWorks = works.filter(({ infoSummary }) => workCodeKey(infoSummary?.code) === workCodeKey(code));
  const details = await Promise.all(exactWorks.map(({ id }) => readJson(`/api/works/${encodeURIComponent(id)}`)));
  const candidates = details.flatMap(({ work }) => work.videos.filter((video) => video.size === size)
    .map((video) => ({ workId: work.id, video })));
  if (candidates.length !== 1) throw new Error("无法唯一定位同字节数的馆藏视频");
  const [{ workId, video }] = candidates;
  const endpoint = `/api/works/${encodeURIComponent(workId)}/video-markers`;
  const markerRoute = `${endpoint}?${new URLSearchParams({ videoId: video.id })}`;
  const file = video.sourcePath;
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new Error("馆藏未提供绝对文件路径");
  const marker = await readJson(markerRoute);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size !== size || marker.name !== path.basename(file)) throw new Error("磁盘文件大小或名称已改变");
  return { endpoint, markerRoute, marker };
}

async function markVideo({ endpoint, markerRoute, marker }) {
  const { job } = await readJson(endpoint, { ...marker, tags: { ...marker.tags, ltx: true } });
  if (job) {
    const route = `${endpoint}?${new URLSearchParams({ jobId: job.id })}`;
    let current = job;
    const stopAt = Date.now() + 60_000;
    while (current.active && Date.now() < stopAt) {
      await delay(300);
      ({ job: current } = await readJson(route));
    }
    if (current.state !== "completed") throw new Error(current.error || `订正任务尚未完成（${job.id}）`);
  }
  const { tags } = await readJson(markerRoute);
  if (!tags.ltx || tags.c !== marker.tags.c || tags.u !== marker.tags.u) throw new Error("写入后标签复核不一致");
}

const { items } = await readJson("/api/fanhao/ltx?refresh=1");
let matched = 0, updated = 0, errors = 0;
for (const item of items) {
  if ((actor && !item.actors.includes(actor)) || (codes.size && !codes.has(workCodeKey(item.code)))) continue;
  const remoteSizes = new Set(item.links.filter(({ type }) => type === "ed2k").map(({ size }) => size));
  const localCopies = item.local.copies.filter(({ source }) => source === "library");
  const candidateSizes = new Set(localCopies.filter(({ size, marked }) => !marked && remoteSizes.has(size)).map(({ size }) => size));
  for (const size of candidateSizes) {
    matched += 1;
    try {
      const target = await resolveVideo(item.code, size);
      if (target.marker.tags.ltx) {
        console.log(`${item.code}\t${size}\t已标 LTX`);
        continue;
      }
      if (values.apply) {
        await markVideo(target);
        updated += 1;
      }
      console.log(`${item.code}\t${size}\t${values.apply ? "已补标 LTX" : "待补标 LTX"}`);
    } catch (error) {
      errors += 1;
      console.error(`${item.code}\t${size}\t${error.message}`);
    }
  }
}
console.log(`匹配 ${matched} 项，补标 ${updated} 项，错误 ${errors} 项。`);
if (errors) process.exitCode = 1;
