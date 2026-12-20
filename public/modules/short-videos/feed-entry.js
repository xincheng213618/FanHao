import { captureWebAccount } from "../../platform/accounts/session-context.js";
import { runShortVideoRead } from "./read-request.js?v=20261027-detail-lifecycle-01";
import { shortVideoDetailApiPath } from "./router.js";

const STORAGE_KEY = "fanhao.shortVideo.feedEntries.v1";
const MAX_AGE = 30 * 86400000;

// Keep the query and author out of storage. The account boundary is still
// checked independently before any request and before opening its result.
function scopeKey(params) {
  const { owner, revision } = captureWebAccount();
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < params.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(params.charCodeAt(i))) * 0x100000001b3n);
  }
  return JSON.stringify([owner, revision, hash.toString(36)]);
}

function entries() {
  try {
    const items = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return Array.isArray(items) ? items.slice(0, 32).filter(item => typeof item?.key === "string"
      && typeof item.id === "string" && item.id.length <= 256 && !/^(?:\.{1,2})$|[\/\\]/.test(item.id)
      && Number.isFinite(item.at) && Date.now() - item.at < MAX_AGE) : [];
  } catch {
    return [];
  }
}

function save(key, id) {
  try {
    const items = entries().filter(item => item.key !== key);
    if (id) items.unshift({ id, key, at: Date.now() });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, 32)));
  } catch {
    // Progress still works through the normal per-video watch API.
  }
}

export function rememberFeedEntry(view, params, id) {
  if (id && view.mode === "feed" && !view.authorPage && view.deleted !== "deleted") {
    save(scopeKey(params), id);
  }
}

export function createFeedEntry({ api, start, shuffle, current, open, params, notify }) {
  let pending = null;
  let key = "";
  let lastId = "";
  let available = false;
  let videos = [];
  let total = 0;
  const label = start.querySelector("span:last-child");

  function draw() {
    for (const button of [start, shuffle]) {
      button.disabled = !available || (button === shuffle && total < 2);
      button.setAttribute("aria-disabled", String(button.disabled || Boolean(pending)));
      button.setAttribute("aria-busy", String(pending?.button === button));
    }
    label.textContent = lastId ? "接着刷" : "开始刷";
    start.title = lastId ? "回到上次在此列表观看的作品" : "从当前列表第一条开始播放";
  }

  function cancel() {
    pending?.controller.abort();
    pending = null;
  }

  function update(data, disabled) {
    available = !disabled && Boolean(data?.videos?.length);
    videos = data?.videos || [];
    total = Number(data?.total || videos.length);
    const nextKey = scopeKey(params());
    if (!available || nextKey !== key) cancel();
    key = nextKey;
    lastId = entries().find(item => item.key === key)?.id || "";
    draw();
  }

  async function launch(button) {
    if (pending || !available || !current(button) || scopeKey(params()) !== key) return;
    const request = pending = { button, controller: new AbortController() };
    const owns = () => request === pending && available && current(button) && scopeKey(params()) === key;
    draw();
    const resume = button === start && lastId;
    const read = path => runShortVideoRead(signal => api(path, { signal, cache: "no-store" }), {
      signal: request.controller.signal
    });
    try {
      let video, detailData;
      if (resume) {
        video = videos.find(item => String(item.id) === resume);
        if (!video) {
          // The item may be far beyond the virtual window or no longer
          // match this list. Fetch one scoped detail without appending pages.
          detailData = await read(`${shortVideoDetailApiPath(resume)}?${params()}&inFeed=1&metadata=0`);
          if (!detailData?.video || String(detailData.video.id) !== resume) throw new Error("未找到上次观看的作品");
        }
      } else {
        const index = button === shuffle ? Math.floor(Math.random() * total) : 0;
        video = videos[index];
        if (!video) {
          const query = new URLSearchParams(params());
          for (const [name, value] of Object.entries({ limit: 1, offset: index, facets: 0, stats: 0, users: 0, entry: "random", refresh: 1 })) {
            query.set(name, value);
          }
          video = (await read(`/api/short-videos?${query}`))?.videos?.[0];
          if (!video?.id) throw new Error("当前结果已变化，请刷新后重试");
        }
      }
      if (!owns()) return;
      const opened = await open(video?.id || resume, { video, detailData, trigger: button });
      if (!opened && owns()) throw Object.assign(new Error("作品已不可用"), { status: 404 });
    } catch (error) {
      if (!owns()) return;
      if (resume && error.status === 404) {
        if (entries().find(item => item.key === key)?.id === resume) save(key, "");
        lastId = "";
        notify("上次观看的作品已不在此列表，可从头开始刷");
      } else {
        notify(error.message || "暂时无法播放，请重试");
      }
    } finally {
      if (request === pending) {
        pending = null;
        draw();
      }
    }
  }

  for (const button of [start, shuffle]) button.addEventListener("click", () => launch(button));
  return { update, cancel };
}
