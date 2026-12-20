import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStaticFileServer } from "../../src/platform/server/static-files.js";
import { notFound, sendJson } from "../../src/platform/server/responses.js";
import { readJsonBody } from "../../src/platform/server/request-io.js";
import { createShortVideoManagement } from "../../src/modules/short-videos/server/management.js";
import { parseDouyinShare } from "../../src/modules/short-videos/server/douyin-share.js";

const captions = [
  ["在山的另一边，遇见黄昏时的湖面", "原野之间"],
  ["给天空留出一点时间 #延时摄影", "日落研究所"],
  ["手机里的四季 · 冬日篇", "风景日记"],
  ["光影实验室，今天试试另一种颜色", "小林的相机"],
  ["一场旅行的开始 #在路上", "走走停停"],
  ["把这一刻的安静存下来", "远方收集者"],
  ["下班路上，抬头看到的一幕", "静物与光"],
  ["从日出到日落，山间的慢时光", "南方周末旅行"],
  ["周末去看海吧 #治愈系风景", "晚风路过"],
  ["第一次用慢门拍水面", "城市观察员"]
];
const count = 144;
const workId = i => String(7601234567890123456n + BigInt(i));
const date = i => new Date(Date.UTC(2026, 10, 30 - i, 4, 15)).toISOString();

function video(i, mixed = false) {
  const [title, author] = captions[i % captions.length];
  const gallery = !mixed || i % 4 === 0;
  return {
    id: workId(i), title, publishedAt: date(i + 6), likedAt: date(i), coverUrl: `/cover/${i}`,
    mediaType: gallery ? "gallery" : "video", durationMs: gallery ? 0 : (18 + i * 7) * 1000,
    galleryItems: gallery ? [0, 1, 2].map(n => ({ type: "image", url: `/cover/${(i + n) % count}` })) : [],
    author: { name: author, secUid: `synthetic-author-${i % 10}` }, actions: { liked: true },
    stats: { likes: (i + 7) * 1689, comments: 57 },
    watch: i === 1 ? { lastWatchedAt: date(0), progressMs: 12000 } : null
  };
}

export async function startShortVideoWorkspace({ cover, mixed = false } = {}) {
  const files = createStaticFileServer({
    publicDir: fileURLToPath(new URL("../../public/", import.meta.url)),
    normalizeExt: file => path.extname(file).toLowerCase(), notFound,
    mimeTypes: { ".svg": "image/svg+xml", ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".png": "image/png" }
  });
  const records = Array.from({ length: 46 }, (_, i) => ({
    id: 100 - i, aweme_id: workId(i), kind: i % 4 ? "video" : "note",
    status: ["downloaded", "downloading", "pending", "failed", "downloaded"][i] || "downloaded",
    desc: captions[i % 10][0], author_nickname: captions[i % 10][1],
    discovered_at: date(i), attempts: 2, last_error: "FIXTURE_PRIVATE", profile_url: "FIXTURE_PRIVATE"
  }));
  const local = new Set(records.filter((v, i) => v.status === "downloaded" && i !== 4).map(v => v.aweme_id));
  const state = { online: true, admin: true, user: "guest", records, local, workId, requests: [], writes: [],
    empty: false, syncCount: 0, stale: "", block: null, unexpected: [] };
  const serveManagement = createShortVideoManagement({
    followSyncSummary: () => state.followSync,
    matchLocalVideos: async ids => new Map(ids.filter(id => local.has(id)).map(id => [id, id])),
    readJsonBody, sendJson,
    requireHostAdministrator(req, res) {
      if (state.admin) return true;
      sendJson(res, 403, { error: "fixture access denied" });
      return false;
    },
    resolveShare: async value => parseDouyinShare(value),
    downloadManagerSync: {
      status: () => ({ configured: true, running: false, intervalMs: 300000,
        lastRun: { at: date(0), state: "ok", imported: 3, updated: 6 } }),
      async sync() { state.syncCount++; local.add(workId(4)); return { imported: 1, updated: 0 }; }
    },
    async downloadManagerRequest(endpoint, options) {
      if (!state.online) throw new Error("FIXTURE_PRIVATE");
      const { pathname, searchParams: p } = new URL(endpoint, "http://fixture");
      if (options.method === "POST") state.writes.push({ pathname, ...options.body });
      if (pathname === "/api/status") return {
        extract: { active: true, queued: 2 },
        download: { active: true, inflight: 1, watch_new: true, proxy: "FIXTURE_PRIVATE",
          items: [{ link_id: 99, bytes_downloaded: 35, bytes_total: 100, speed_bytes_per_second: 3488000 }] }
      };
      if (pathname === "/api/links") {
        const q = p.get("q");
        const found = records.filter(v => !q || [v.aweme_id, v.desc, v.author_nickname].some(text => text?.includes(q)));
        const summary = { all: found.length };
        for (const v of found) summary[v.status] = (summary[v.status] || 0) + 1;
        const filtered = found.filter(v => !p.get("status") || p.get("status") === v.status);
        const offset = Number(p.get("cursor") || 0);
        const end = offset + Number(p.get("limit"));
        return { total: filtered.length, links: filtered.slice(offset, end), page_cursor: String(end),
          summary: p.has("include_summary") ? summary : undefined, next_cursor: end < filtered.length ? String(end) : "" };
      }
      if (pathname === "/api/links/retry") {
        const item = records.find(v => v.id === options.body.id);
        if (item.status !== "failed") return { ok: false };
        item.status = "pending";
        return { ok: true, status: "pending", id: item.id };
      }
      if (pathname === "/api/links/import") {
        const work = options.body.works[0];
        records.unshift({ ...work, id: records[0].id + 1, status: "pending", desc: "新添加的作品" });
        return { ok: true, inserted: 1, updated: 0, count: 1 };
      }
      if (pathname === "/api/extract/start") return { ok: true, job_id: 25 };
      state.unexpected.push(endpoint);
      throw new Error("unexpected manager path");
    }
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    const { pathname, searchParams: p } = url;
    try {
      if (pathname.startsWith("/cover/")) {
        const i = Number(pathname.slice(7));
        if (!Number.isSafeInteger(i) || i < 0 || i >= count) return notFound(res);
        if (cover) return cover(res, i);
        res.writeHead(200, { "Content-Type": "image/svg+xml" });
        return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320"><rect width="240" height="320" fill="hsl(${i * 47},30%,40%)"/></svg>`);
      }
      if (pathname === "/favicon.ico") return res.writeHead(204).end();
      if (!pathname.startsWith("/api/")) return await files.serveStatic(req, res, pathname);
      state.requests.push(req.url);
      res.setHeader("X-FanHao-Account-Owner", state.user);
      res.setHeader("X-FanHao-Library-Admin", state.admin ? "1" : "0");
      if (state.block) await state.block(url);
      if (await serveManagement(req, res, url)) return;
      const json = data => sendJson(res, 200, data);
      if (pathname === "/api/modules") return json({ modules: [] });
      if (pathname === "/api/short-videos/summary") return json({ totals: {}, authors: [], sources: [] });
      if (pathname === "/api/short-videos/collections") {
        return json({ collections: ["周末再看", "旅行灵感"].map((name, i) => ({ name, id: `c${i}`, itemCount: 12 + i })) });
      }
      if (pathname === "/api/short-videos/authors") return json({ authors: [], total: 0, hasMore: false });
      if (pathname === "/api/short-videos/authors/resolve") return json({ author: video(0).author });
      if (pathname === "/api/short-videos/suggestions") return json({ suggestions: [] });
      if (pathname === "/api/short-videos") {
        const offset = Number(p.get("offset") || p.get("cursor") || 0);
        const total = state.empty || p.get("q") === "empty" ? 0 : count;
        const end = Math.min(total, offset + Number(p.get("limit") || 48));
        return json({ videos: Array.from({ length: end - offset }, (_, i) => video(offset + i, mixed)),
          total, hasMore: end < total, nextCursor: end < total ? String(end) : null });
      }
      const detail = /^\/api\/short-videos\/(\d+)(\/adjacent|\/watch)?$/.exec(pathname);
      if (detail) {
        const i = Number(BigInt(detail[1]) - BigInt(workId(0)));
        if (detail[2] === "/watch") return json({ videoId: detail[1], watch: { progressMs: 0 } });
        if (i < 0 || i >= count || (p.has("inFeed") && detail[1] === state.stale)) return notFound(res);
        const prevVideo = i ? video(i - 1, mixed) : null, nextVideo = i + 1 < count ? video(i + 1, mixed) : null;
        if (detail[2]) return json({ video: p.get("direction") === "prev" ? prevVideo : nextVideo });
        return json({ video: video(i, mixed), prevVideo, nextVideo, prevId: prevVideo?.id || "", nextId: nextVideo?.id || "" });
      }
      state.unexpected.push(req.url);
      notFound(res);
    } catch (error) {
      state.unexpected.push(error.message);
      if (!res.destroyed && !res.headersSent) sendJson(res, 500, { error: "fixture error" });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return Object.assign(state, {
    origin: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise(resolve => server.close(resolve));
      await files.stop();
    }
  });
}
