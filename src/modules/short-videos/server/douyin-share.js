const WORK_ID = /^\d{16,22}$/;
const SHARE_HOSTS = new Set(["douyin.com", "www.douyin.com", "m.douyin.com", "www.iesdouyin.com", "iesdouyin.com"]);
const SHORT_HOST = "v.douyin.com";

function invalid(message = "请粘贴一条抖音作品或作者主页链接") {
  return Object.assign(new Error(message), { statusCode: 400, expose: true });
}

function work(id, kind = "video") {
  if (!WORK_ID.test(id)) throw invalid();
  return { kind, id, url: `https://www.douyin.com/${kind}/${id}` };
}

// Accept copied share text but never submit surrounding text or tracking
// parameters to the download manager. IDs must remain strings end to end.
export function parseDouyinShare(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > 4096) throw invalid();
  if (WORK_ID.test(text)) return work(text);
  const matches = text.match(/https?:\/\/[^\s<>"'，。！？、；【】（）]+/gi);
  if (!matches || matches.length !== 1 || (text.match(/https?:\/\//gi) || []).length !== 1) throw invalid();
  const raw = matches[0].replace(/[.,!;)\]}]+$/, "");
  if (/[\\\u0000-\u001f]/.test(raw)) throw invalid();
  let url;
  try { url = new URL(raw); } catch { throw invalid(); }
  if (url.username || url.password || url.port || /\/(?:\.|\.\.)(?:\/|$)/.test(raw)) throw invalid();
  if (url.hostname === SHORT_HOST) {
    const code = /^\/([a-zA-Z0-9_-]{4,64})\/?$/.exec(url.pathname)?.[1];
    if (!code) throw invalid();
    return { kind: "short", url: `https://v.douyin.com/${code}/` };
  }
  if (!SHARE_HOSTS.has(url.hostname)) throw invalid();
  const item = /^\/(?:share\/)?(video|note|slides|gallery)\/(\d{16,22})\/?$/.exec(url.pathname);
  if (item) return work(item[2], item[1] === "video" ? "video" : "note");
  const modalId = url.searchParams.get("modal_id");
  if (url.searchParams.getAll("modal_id").length > 1) throw invalid();
  if (modalId) return work(modalId);
  const author = /^\/(?:share\/)?user\/([a-zA-Z0-9_-]{4,240})\/?$/.exec(url.pathname);
  if (author && author[1].toLowerCase() !== "self") {
    return { kind: "author", id: author[1], url: `https://www.douyin.com/user/${author[1]}` };
  }
  throw invalid();
}

export async function resolveDouyinShare(value, fetchRedirect = fetch) {
  const target = parseDouyinShare(value);
  if (target.kind !== "short") return target;
  // Only contact the fixed short-link host. Inspect the first Location as
  // data and never follow an arbitrary redirect or use account credentials.
  try {
    const response = await fetchRedirect(target.url, {
      redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(6000)
    });
    await response.body?.cancel();
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location") || "";
      const destination = new URL(location, target.url);
      if (SHARE_HOSTS.has(destination.hostname) && ["https:", "http:"].includes(destination.protocol)
        && !destination.username && !destination.password && !destination.port
        && destination.searchParams.getAll("modal_id").length <= 1) {
        return parseDouyinShare(destination.origin + destination.pathname +
          (destination.searchParams.has("modal_id") ? `?modal_id=${destination.searchParams.get("modal_id")}` : ""));
      }
    }
  } catch {}
  throw invalid("短链接未能解析，请在浏览器打开作品后复制地址栏中的完整链接");
}
