// ==UserScript==
// @name         FanHao · Jasna-LTX 目录同步 (加密站 v2)
// @namespace    fanhao.ltx
// @version      2.3.7
// @match        https://ltxlib.dpdns.org/*
// @run-at       document-start
// @grant        unsafeWindow
// @noframes
// ==/UserScript==
//
// 也可以直接把整个文件粘进官网页面的 DevTools Console 运行。
// 站点从 2026-11 起启用 Turnstile + ECDH/AES-GCM 加密响应，
// 会话密钥只在页面内存里，因此不能把 /api/items 的响应体拷出来离线解密。
// 本脚本在页面内自行协商会话并解密，再把目录转换成 FanHao 需要的格式。

(() => {
  "use strict";

  const w = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const OFFICIAL = "https://ltxlib.dpdns.org";
  const LABEL = "[FanHao LTX]";
  const DOMAIN = "ltx-api-response-v1";
  const SESSION_URL = "/api/crypto/session";
  const ITEMS_URL = "/api/items";
  const QUERY_URL = "/api/items/query";
  const LINK_RE = /^(?:ed2k:\/\/\|file\||magnet:\?)/i;
  const MAX_BYTES = 32 * 1024 * 1024;
  const PAGE_SIZE = 100;
  const MAX_PAGES = 120;
  const CATALOG_POPUP_PROTOCOL = 2;
  const STANDALONE_SESSION_WAIT_MS = 90_000;
  const ITEM_FIELDS = ["code", "title", "title_zh", "actors", "maker", "cover", "url", "subtitle",
    "added_at", "date", "score", "votes", "genres", "pending", "waiting", "missing"];

  const log = (...args) => console.log(LABEL, ...args);
  const warn = (...args) => console.warn(LABEL, ...args);

  function toBytes(value) {
    let text = String(value).replace(/-/g, "+").replace(/_/g, "/");
    text += "=".repeat((4 - text.length % 4) % 4);
    const binary = w.atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function toBase64Url(bytes) {
    let text = "";
    for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
    return w.btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function aad(sid, rid, method, path, status, encoding) {
    return new TextEncoder().encode(JSON.stringify([
      DOMAIN, sid, rid, method.toUpperCase(), path, status, encoding
    ]));
  }

  // 1) ECDH P-256 -> HKDF(SHA-256, salt, info="ltx-api-response-v1:<sid>") -> AES-GCM 256
  async function negotiate() {
    const pair = await w.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const publicKey = toBase64Url(await w.crypto.subtle.exportKey("raw", pair.publicKey));
    const response = await w.fetch(SESSION_URL, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ v: 1, publicKey })
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`会话协商失败 HTTP ${response.status} ${detail.slice(0, 120)}`);
    }
    const info = await response.json();
    if (info.v !== 1 || typeof info.sid !== "string" || !info.sid) throw new Error("会话响应格式异常");
    const serverKey = await w.crypto.subtle.importKey("raw", toBytes(info.publicKey),
      { name: "ECDH", namedCurve: "P-256" }, false, []);
    const bits = await w.crypto.subtle.deriveBits({ name: "ECDH", public: serverKey }, pair.privateKey, 256);
    const hkdf = await w.crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    const key = await w.crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: toBytes(info.salt), info: new TextEncoder().encode(`${DOMAIN}:${info.sid}`) },
      hkdf, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    return { sid: info.sid, key, expiresAt: info.expiresAt };
  }

  async function decryptEnvelope(response, session, rid, method, path) {
    const envelope = await response.clone().json();
    const { sid, rid: echoRid, v, encoding, iv, body } = envelope || {};
    if (v !== 1 || sid !== session.sid || echoRid !== rid
      || (encoding !== "identity" && encoding !== "gzip")) {
      throw new Error("加密响应头不匹配（会话可能已过期）");
    }
    const plain = await w.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBytes(iv), additionalData: aad(sid, rid, method, path, response.status, encoding) },
      session.key, toBytes(body));
    let buffer = plain;
    if (encoding === "gzip") {
      const stream = new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"));
      buffer = await new Response(stream).arrayBuffer();
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
  }

  async function call(state, path, { method = "GET", body, retried = false } = {}) {
    const session = state.session;
    const rid = toBase64Url(w.crypto.getRandomValues(new Uint8Array(16)));
    const headers = { Accept: "application/json", "X-LTX-Session": session.sid, "X-LTX-Request": rid };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await w.fetch(path, {
      method, credentials: "include", headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.status === 428 && !retried) {
      if (state.session === session) {
        state.renewal ??= negotiate().then((replacement) => { state.session = replacement; })
          .finally(() => { state.renewal = null; });
        await state.renewal;
      }
      return call(state, path, { method, body, retried: true });
    }
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`${method} ${path} -> HTTP ${response.status} ${detail.slice(0, 120)}`);
    }
    if (!contentType.includes("vnd.ltx.encrypted+json")) return response.json();
    return decryptEnvelope(response, session, rid, method, path);
  }

  function toFanhaoItem(item) {
    const mapped = {};
    for (const field of ITEM_FIELDS) {
      let value = item[field];
      if (field === "score" && value == null) value = item.rawScore;
      if ((field === "actors" || field === "genres") && !Array.isArray(value)) value = [];
      if ((field === "pending" || field === "waiting" || field === "missing") && value == null) value = false;
      mapped[field] = value ?? (field === "actors" || field === "genres" ? [] : "");
    }
    // 官网的资源列表按默认资源在前排序。旧目录可能只包含 links 或 link。
    const resources = Array.isArray(item.resources) ? item.resources : [];
    const rawLinks = resources.length ? resources.map((resource) => resource?.link)
      : Array.isArray(item.links) ? item.links : [item.link];
    const pending = new Set(Array.isArray(item.pending_links) ? item.pending_links : []);
    if (item.linkPending) pending.add(item.link);
    for (const resource of resources) {
      if (resource?.pending) pending.add(resource.link);
    }
    mapped.links = [...new Set(rawLinks)].filter((link) =>
      typeof link === "string" && LINK_RE.test(link) && !/[\r\n]/.test(link) && !pending.has(link));
    return mapped;
  }

  function readPageTotal(value) {
    if (value == null) return null;
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("官网目录总数异常。");
    return value;
  }

  function pageIsComplete(page, received, total, promisedPage = false) {
    const batchLength = page.items.length;
    const { hasMore } = page;
    const reachedTotal = total !== null && received === total;
    if ((hasMore != null && typeof hasMore !== "boolean") || (!batchLength && promisedPage)
      || (total !== null && received > total)
      || (hasMore === true && (reachedTotal || !batchLength))
      || (total !== null && !reachedTotal && (hasMore === false || !batchLength))) {
      throw new Error("官网目录分页未能完整读取。");
    }
    return reachedTotal || hasMore === false || !batchLength;
  }

  function checkCatalogCodes(items, seen) {
    for (const item of items) {
      const code = typeof item?.code === "string" ? item.code.trim().toUpperCase() : "";
      if (!code || seen.has(code)) throw new Error("官网目录含重复或无效条目，无法导入完整目录。");
      seen.add(code);
    }
  }

  function queryPage(state, { snapshot, offset, sortField, metadata }) {
    return call(state, QUERY_URL, {
      method: "POST",
      body: { snapshot, offset, limit: PAGE_SIZE, q: "", status: "all", genres: [],
        sort: { field: sortField, dir: "desc" }, metadata }
    });
  }

  async function collectRecent(state, cutoff, reportProgress) {
    let first;
    let offset = 0;
    let previousDate = Infinity;
    let total = null;
    let promisedPage = false;
    const items = [];
    const seen = new Set();
    for (let index = 0; index < MAX_PAGES; index += 1) {
      const page = await queryPage(state, {
        snapshot: first?.snapshot, offset, sortField: "added", metadata: !first
      });
      if (!Array.isArray(page?.items) || page.items.length > PAGE_SIZE || typeof page.snapshot !== "string"
        || !page.snapshot || (first && page.snapshot !== first.snapshot) || page.offset !== offset) {
        throw new Error("官网的最近收录分页或快照已变化。");
      }
      first ??= page;
      const pageTotal = readPageTotal(page.total);
      if (total !== null && pageTotal !== null && total !== pageTotal) throw new Error("官网目录总数已变化。");
      total ??= pageTotal;
      offset += page.items.length;
      const complete = pageIsComplete(page, offset, total, promisedPage);
      promisedPage = page.hasMore === true;
      for (const item of page.items) {
        const rawDate = item?.added_at;
        const date = typeof rawDate === "number" || (typeof rawDate === "string" && rawDate.trim()) ? Number(rawDate) : NaN;
        const code = typeof item?.code === "string" ? item.code.trim().toUpperCase() : "";
        if (!Number.isSafeInteger(date) || date < 0 || date > previousDate || !code) throw new Error("官网的最近收录排序异常。");
        if (seen.has(code)) throw new Error("官网最近收录出现重复条目，无法确认分页完整。");
        seen.add(code);
        previousDate = date;
        if (date >= cutoff) items.push(toFanhaoItem(item));
      }
      reportProgress(offset, null);
      if (previousDate < cutoff || complete) {
        return { items, avatars: first.avatars || {}, genres: first.genres || {} };
      }
    }
    throw new Error("官网目录超过分页上限，无法导入最近收录。");
  }

  async function collect(reportProgress, cutoff, opener) {
    const state = { session: null };
    const standaloneDeadline = Date.now() + STANDALONE_SESSION_WAIT_MS;
    // The FanHao page closes the popup when the sync attempt expires.
    while (!state.session && (opener ? !opener.closed : Date.now() < standaloneDeadline)) {
      try { state.session = await negotiate(); }
      catch (error) {
        log("等待官网人机验证/会话…", error.message);
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
    }
    if (!state.session) throw new Error("无法建立加密会话，请先在官网完成人机验证并确认已显示作品列表。");
    log("会话已建立", state.session.sid);
    reportProgress(0, null);
    if (cutoff !== null) return collectRecent(state, cutoff, reportProgress);

    const first = await call(state, ITEMS_URL);
    if (!Array.isArray(first?.items) || typeof first.snapshot !== "string" || !first.snapshot
      || (first.offset != null && first.offset !== 0)) {
      throw new Error("目录响应格式异常，字段：" + Object.keys(first || {}).join(","));
    }
    const items = [...first.items];
    const seen = new Set();
    checkCatalogCodes(items, seen);
    let total = readPageTotal(first.total);
    let complete = pageIsComplete(first, items.length, total);
    let promisedPage = first.hasMore === true;
    reportProgress(items.length, total);
    let pages = 0;
    let canOverlap = false;
    const query = (offset) => queryPage(state, { snapshot: first.snapshot, offset, sortField: "score", metadata: false });

    function appendPage(page, offset) {
      if (!Array.isArray(page?.items) || page.items.length > PAGE_SIZE
        || (page.offset != null && page.offset !== offset)
        || (page.snapshot != null && page.snapshot !== first.snapshot)) {
        throw new Error("官网目录分页或快照已变化。");
      }
      const pageTotal = readPageTotal(page.total);
      if (total !== null && pageTotal !== null && pageTotal !== total) {
        throw new Error("官网目录总数已变化。");
      }
      total ??= pageTotal;
      checkCatalogCodes(page.items, seen);
      items.push(...page.items);
      complete = pageIsComplete(page, items.length, total, promisedPage);
      promisedPage = page.hasMore === true;
      canOverlap = page.items.length === PAGE_SIZE && page.offset === offset && page.snapshot === first.snapshot;
      reportProgress(items.length, total);
    }

    while (!complete && pages < MAX_PAGES) {
      const offset = items.length;
      const nextOffset = offset + PAGE_SIZE;
      pages += 1;
      // Only predict the next offset after a full page confirms the page width and snapshot.
      if (canOverlap && total !== null && nextOffset < total && pages < MAX_PAGES) {
        pages += 1;
        const current = query(offset);
        const pendingNext = Promise.allSettled([query(nextOffset)]);
        appendPage(await current, offset);
        if (!complete) {
          const [next] = await pendingNext;
          if (canOverlap) {
            if (next.status === "rejected") throw next.reason;
            appendPage(next.value, nextOffset);
          }
        }
      } else {
        appendPage(await query(offset), offset);
      }
    }
    if (!complete) throw new Error("官网目录超过分页上限，无法导入完整目录。");

    if (!items.length) throw new Error("未读取到有效的官网条目，无法导入完整目录。");
    const mapped = items.map(toFanhaoItem);
    const catalog = {
      items: mapped,
      avatars: first.avatars || {},
      genres: first.genres || {},
      updated_at: first.updated_at
    };
    const fields = [...new Set(items.flatMap((item) => Object.keys(item || {})))];
    log("原始 item 字段", fields.join(", "));
    log(`共 ${mapped.length} 部（${pages} 页追加），其中有已确认链接 ${mapped.filter((i) => i.links.length).length} 部`);
    log("样例", mapped[0]);
    if (!mapped.some((item) => item.links.length)) warn("没有解析到任何 ed2k/magnet 链接，请检查上面的字段清单。");
    return catalog;
  }

  function download(catalog) {
    const blob = new Blob([JSON.stringify(catalog)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = w.document.createElement("a");
    link.href = url;
    link.download = "ltx-catalog.json";
    w.document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function createPopupStatus() {
    const status = w.document.createElement("p");
    status.lang = "zh-CN";
    status.setAttribute("role", "status");
    Object.assign(status.style, {
      position: "fixed", right: "12px", bottom: "12px", zIndex: "2147483647",
      maxWidth: "calc(100vw - 24px)", boxSizing: "border-box", margin: "0", padding: "8px 12px",
      border: "1px solid #555", borderRadius: "8px", background: "#231f29", color: "#fff",
      font: "14px/1.5 system-ui, sans-serif", pointerEvents: "none"
    });
    status.textContent = "FanHao 同步 · 等待官网验证或会话建立…";
    w.document.body.append(status);
    return status;
  }

  async function main() {
    // 油猴脚本只在「更新目录」打开的小窗里自动工作；粘进 Console 时总是运行。
    const inUserscript = typeof unsafeWindow !== "undefined"
      || typeof GM_info !== "undefined" || typeof GM !== "undefined";
    const params = new URLSearchParams(w.location.hash.slice(1));
    const recentId = params.get("fanhaoRecent");
    const id = recentId ?? params.get("fanhaoCatalog");
    const cutoffParam = params.get("fanhaoSince");
    const cutoff = recentId !== null && cutoffParam ? Number(cutoffParam) : null;
    const origin = params.get("fanhaoOrigin");
    const opener = w.opener;
    const popupMode = !!opener && /^[0-9a-f-]{36}$/i.test(id || "")
      && ["http://127.0.0.1:29998", "http://localhost:29998"].includes(origin);
    if (inUserscript && !popupMode) return;
    if (recentId !== null && (!popupMode || !Number.isSafeInteger(cutoff) || cutoff < 0)) return;
    const status = popupMode ? createPopupStatus() : null;
    if (popupMode) opener.postMessage({ type: "fanhao:ltx:ready", id, catalogProtocol: CATALOG_POPUP_PROTOCOL }, origin);

    let reading = false;
    try {
      const catalog = await collect((loaded, total) => {
        reading = true;
        if (!status) return;
        const count = total === null ? `${loaded.toLocaleString("zh-CN")} 部（总数待官网返回）`
          : `${loaded.toLocaleString("zh-CN")} / ${total.toLocaleString("zh-CN")} 部`;
        const updatedAt = new Date().toLocaleTimeString("zh-CN", { hour12: false });
        status.textContent = loaded === 0 ? "FanHao 同步 · 正在读取官网目录首页…"
          : cutoff !== null ? `FanHao 同步 · 已检查最近收录的 ${loaded.toLocaleString("zh-CN")} 部`
            : `FanHao 同步 · 已拉取 ${count} · 最近收到数据 ${updatedAt}`;
        opener.postMessage({ type: "fanhao:ltx:progress", id, loaded, total }, origin);
      }, cutoff, popupMode ? opener : null);
      const json = JSON.stringify(catalog);
      if (new Blob([json]).size > MAX_BYTES) throw new Error("目录超过 32 MiB 限制。");
      if (popupMode) {
        status.textContent = `FanHao 同步 · 已回传 ${catalog.items.length.toLocaleString("zh-CN")} 部，正在导入…`;
        opener.postMessage({ type: cutoff === null ? "fanhao:ltx:catalog" : "fanhao:ltx:recent", id, json,
          catalogProtocol: CATALOG_POPUP_PROTOCOL }, origin);
        log("已回传给 FanHao，可以关闭本小窗。");
      } else {
        download(catalog);
        log("已下载 ltx-catalog.json，在 FanHao「更新目录」里选「选择文件」导入即可。");
      }
    } catch (error) {
      warn("同步失败：", error);
      if (popupMode) {
        opener.postMessage({ type: "fanhao:ltx:error", id, reading }, origin);
      }
    }
  }

  if (w.location.origin !== OFFICIAL) return;
  if (w.document.readyState === "loading") w.document.addEventListener("DOMContentLoaded", main, { once: true });
  else main();
})();
