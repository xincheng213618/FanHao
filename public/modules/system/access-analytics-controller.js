import { captureWebAccount } from "../../platform/accounts/session-context.js";
import { readWithTimeout } from "../../js/read-timeout.js";

const AUTH_LABELS = {
  "missing-password": "未输入密码",
  password: "已输入密码",
  account: "账号登录",
  "expired-account": "账号登录已过期",
  "account-required": "需要账号登录",
  "trusted-network": "局域网免密",
  app: "Android 注入",
  "app-cookie": "App Cookie",
  unknown: "未知方式"
};

const ACCESS_LABELS = {
  local: "本机",
  lan: "局域网",
  remote: "远程",
  unknown: "未知网络"
};

const AUTH_ORDER = ["missing-password", "password", "trusted-network", "app", "app-cookie", "unknown"];
const numberFormatter = new Intl.NumberFormat("zh-CN");

function authLabel(reason) {
  return Object.hasOwn(AUTH_LABELS, reason) ? AUTH_LABELS[reason] : reason;
}

function appendOption(select, value, label) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  select.append(option);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validStatsPage(payload, offset, limit) {
  if (!isRecord(payload) || !isRecord(payload.pagination)
      || !isRecord(payload.geo) || !Object.hasOwn(payload.geo, "ready")
      || !isRecord(payload.summary) || !Object.hasOwn(payload.summary, "requests")) return false;
  const { visitors, pagination } = payload;
  // A legacy IP can be null or numeric. Verify the shape, not the storage type.
  const rows = (list, key) => Array.isArray(list) && list.every(item => isRecord(item) && Object.hasOwn(item, key));
  return pagination.offset === offset && pagination.limit === limit
    && Number.isSafeInteger(pagination.total) && pagination.total >= 0
    && rows(visitors, "ip") && visitors.length === Math.min(limit, Math.max(0, pagination.total - offset))
    && rows(payload.auth, "reason") && rows(payload.provinces, "province") && rows(payload.daily, "day")
    && Array.isArray(payload.provinceOptions);
}

function formatNumber(value) {
  return numberFormatter.format(Number(value || 0));
}

function formatDateTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function setText(node, value) {
  if (node) node.textContent = value;
}

export function createAccessAnalyticsController({ api, root }) {
  const state = {
    account: null,
    payload: null,
    request: null,
    displayedQuery: "",
    offset: 0,
    limit: 50,
    composing: false,
    searchTimer: null
  };
  const els = {
    geoStatus: root?.querySelector("#accessGeoStatus"),
    refresh: root?.querySelector("#accessRefresh"),
    days: root?.querySelector("#accessDays"),
    network: root?.querySelector("#accessNetwork"),
    auth: root?.querySelector("#accessAuth"),
    province: root?.querySelector("#accessProvince"),
    query: root?.querySelector("#accessQuery"),
    summary: root?.querySelector("#accessSummary"),
    authBreakdown: root?.querySelector("#accessAuthBreakdown"),
    provinceBreakdown: root?.querySelector("#accessProvinceBreakdown"),
    daily: root?.querySelector("#accessDaily"),
    tableSummary: root?.querySelector("#accessTableSummary"),
    rows: root?.querySelector("#accessVisitorRows"),
    status: root?.querySelector("#accessStatus"),
    previous: root?.querySelector("#accessPrev"),
    next: root?.querySelector("#accessNext"),
    pageLabel: root?.querySelector("#accessPageLabel")
  };

  const initialAuthOptions = els.auth?.innerHTML;

  function cancelSearchTimer() {
    if (state.searchTimer !== null) clearTimeout(state.searchTimer);
    state.searchTimer = null;
  }

  function syncAccount() {
    const previous = state.account;
    try { state.account = captureWebAccount(); } catch { state.account = null; }
    if (!previous || (previous.owner === state.account?.owner && previous.revision === state.account?.revision)) return false;

    // A same-page account change may not trigger a storage event. Retire the
    // prior read, its rows and any choices derived from those rows together.
    state.request?.controller.abort();
    state.request = null;
    state.payload = null;
    state.offset = 0;
    state.displayedQuery = "";
    state.composing = false;
    cancelSearchTimer();
    if (els.auth) els.auth.innerHTML = initialAuthOptions;
    if (els.province) els.province.value = "";
    if (els.query) els.query.value = "";
    render();
    updateControls();
    setText(els.status, "账号已切换，请重新读取访问统计。");
    return true;
  }

  function queryString(offset) {
    const params = new URLSearchParams({
      days: els.days?.value || "30",
      limit: String(state.limit),
      offset: String(offset)
    });
    params.set("access", els.network?.value || "remote");
    if (els.auth?.value) params.set("auth", els.auth.value);
    if (els.province?.value) params.set("province", els.province.value);
    if (els.query?.value.trim()) params.set("q", els.query.value.trim());
    return params.toString();
  }

  function updateControls() {
    const loading = Boolean(state.request);
    if (els.refresh) {
      els.refresh.disabled = loading || state.composing;
      els.refresh.textContent = loading ? "刷新中" : "刷新统计";
    }
    const { offset = 0, total = 0 } = state.payload?.pagination || {};
    const canPage = !loading && !state.composing && state.searchTimer === null && state.displayedQuery === queryString(offset);
    if (els.previous) els.previous.disabled = !canPage || offset <= 0;
    if (els.next) els.next.disabled = !canPage || offset + state.limit >= total;
  }

  async function load({ quiet = false, offset = state.offset } = {}) {
    if (!root) return state.payload;
    if (syncAccount()) offset = 0;
    if (!state.account || state.composing) return false;
    cancelSearchTimer();
    const query = queryString(offset);
    if (state.request?.query === query) return state.request.promise;
    const previous = state.request;
    const request = { query, offset, controller: new AbortController() };
    state.request = request;
    state.offset = offset;
    previous?.controller.abort();
    updateControls();
    if (!quiet) setText(els.status, "正在汇总访问记录…");
    request.promise = readStats(request);
    return request.promise;
  }

  async function readVisitorPage(request, signal) {
    // A rolling time range can lose the last page between clicks. Allow one
    // correction within the same read deadline and keep the previous rows.
    for (let attempt = 0; ; attempt++) {
      const payload = await api(`/api/admin/access-stats?${request.query}`, { signal, cache: "no-store" });
      if (signal.aborted || state.request !== request) return;
      if (!validStatsPage(payload, request.offset, state.limit)) throw new Error("访问统计返回的数据不完整，请重试。");
      const { total } = payload.pagination;
      if (!request.offset || request.offset < total) return payload;
      if (syncAccount()) return;
      if (attempt) throw new Error("访问记录数仍在变化，请刷新重试。");
      const params = new URLSearchParams(request.query);
      request.offset = Math.max(0, Math.ceil(total / state.limit) - 1) * state.limit;
      state.offset = request.offset;
      params.set("offset", String(request.offset));
      request.query = params.toString();
    }
  }

  async function readStats(request) {
    try {
      const payload = await readWithTimeout(request.controller,
        signal => readVisitorPage(request, signal),
        { timeoutMessage: "读取访问统计超时，请重试。" });
      if (state.request !== request) return state.payload;
      if (syncAccount()) return false;
      state.payload = payload;
      state.displayedQuery = request.query;
      render();
      setText(els.status, state.payload.summary?.lastSeen
        ? `统计已更新 · 最近访问 ${formatDateTime(state.payload.summary.lastSeen)}`
        : "当前范围内还没有访问记录");
      return state.payload;
    } catch (error) {
      if (state.request !== request) return state.payload;
      if (syncAccount()) return false;
      setText(els.status, error.message || "读取访问统计失败");
      throw error;
    } finally {
      if (state.request === request) {
        state.request = null;
        updateControls();
      }
    }
  }

  function resetAndLoad() {
    load({ offset: 0 }).catch(() => {});
  }

  function scheduleSearch() {
    if (syncAccount() || !state.account) return;
    // Retire the previous page on input, not 320 ms later. A manual refresh
    // or an immediate filter change can consume the pending search early.
    cancelSearchTimer();
    state.request?.controller.abort();
    state.request = null;
    state.offset = 0;
    if (!state.composing) state.searchTimer = setTimeout(resetAndLoad, 320);
    updateControls();
  }

  function render() {
    renderGeoStatus();
    renderProvinceOptions();
    renderSummary();
    renderAuthBreakdown();
    renderProvinceBreakdown();
    renderDaily();
    renderVisitors();
  }

  function renderGeoStatus() {
    const geo = state.payload?.geo || {};
    setText(els.geoStatus, geo.ready ? "ip2region 离线库可用" : "离线库不可用");
    els.geoStatus?.classList.toggle("error", !geo.ready);
    if (els.geoStatus) els.geoStatus.title = geo.error || geo.database || "";
  }

  function renderProvinceOptions() {
    if (!els.province) return;
    const selected = els.province.value;
    els.province.innerHTML = '<option value="">全部省份</option>';
    // A filter with no current matches is still part of the displayed query.
    const provinces = new Set(state.payload?.provinceOptions || []);
    if (selected) provinces.add(selected);
    for (const province of provinces) appendOption(els.province, province, province);
    els.province.value = selected;
  }

  function renderSummary() {
    if (!els.summary) return;
    const summary = state.payload?.summary || {};
    const cards = [
      ["独立 IP", summary.uniqueIps, `${formatNumber(summary.pageViews)} 次页面访问`, "accent"],
      ["全部请求", summary.requests, `${formatNumber(summary.errorRequests)} 次异常响应`, "blue"],
      ["未输入密码", summary.missingPasswordRequests, "远程请求未携带有效身份", "rust"],
      ["已输入密码", summary.passwordRequests, "远程网页密码 Cookie", "slate"],
      ["注入访问", summary.injectedRequests, "Android 注入或 App Cookie", "violet"]
    ];
    els.summary.innerHTML = cards.map(([label, value, detail, tone]) => `
      <article class="access-summary-card ${tone}">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(formatNumber(value))}</strong>
        <small>${escapeHtml(detail)}</small>
      </article>
    `).join("");
  }

  function renderAuthBreakdown() {
    if (!els.authBreakdown) return;
    const rows = new Map((state.payload?.auth || []).map((row) => [row.reason, row]));
    const reasons = [...AUTH_ORDER, ...rows.keys()].filter((reason, index, values) => values.indexOf(reason) === index);
    if (els.auth) {
      const choices = new Set([...els.auth.options].map(option => option.value));
      for (const reason of reasons) {
        if (!choices.has(reason)) appendOption(els.auth, reason, authLabel(reason));
      }
    }
    els.authBreakdown.innerHTML = reasons.map((reason) => {
      const row = rows.get(reason) || {};
      return `
        <div class="access-auth-row">
          <button type="button" data-access-auth-filter="${escapeHtml(reason)}">${escapeHtml(authLabel(reason))}</button>
          <strong>${escapeHtml(formatNumber(row.requests))}</strong>
          <small>${escapeHtml(formatNumber(row.uniqueIps))} 个 IP · ${escapeHtml(formatNumber(row.pageViews))} 次页面访问</small>
        </div>
      `;
    }).join("");
    for (const button of els.authBreakdown.querySelectorAll("[data-access-auth-filter]")) {
      button.addEventListener("click", () => {
        if (els.auth) els.auth.value = button.dataset.accessAuthFilter || "";
        resetAndLoad();
      });
    }
  }

  function renderProvinceBreakdown() {
    if (!els.provinceBreakdown) return;
    const rows = state.payload?.provinces || [];
    const max = Math.max(1, ...rows.map((row) => Number(row.requests || 0)));
    els.provinceBreakdown.innerHTML = rows.length ? rows.map((row) => `
      <div class="access-ranking-row">
        <span class="access-ranking-bar" style="--bar-width:${Math.max(2, Number(row.requests || 0) / max * 100).toFixed(1)}%"></span>
        <strong>${escapeHtml(row.province)}</strong>
        <b>${escapeHtml(formatNumber(row.requests))}</b>
        <small>${escapeHtml(formatNumber(row.uniqueIps))} 个 IP · ${escapeHtml(formatNumber(row.pageViews))} 次页面访问</small>
      </div>
    `).join("") : '<div class="access-empty">暂无省份数据</div>';
  }

  function renderDaily() {
    if (!els.daily) return;
    const rows = (state.payload?.daily || []).slice(-31);
    const max = Math.max(1, ...rows.map((row) => Number(row.requests || 0)));
    els.daily.innerHTML = rows.length ? rows.map((row) => `
      <div class="access-daily-row">
        <span class="access-daily-bar" style="--bar-width:${Math.max(2, Number(row.requests || 0) / max * 100).toFixed(1)}%"></span>
        <strong>${escapeHtml(row.day)}</strong>
        <b>${escapeHtml(formatNumber(row.requests))}</b>
        <small>${escapeHtml(formatNumber(row.uniqueIps))} 个 IP · ${escapeHtml(formatNumber(row.deniedRequests))} 次未授权</small>
      </div>
    `).join("") : '<div class="access-empty">暂无每日数据</div>';
  }

  function renderVisitors() {
    if (!els.rows) return;
    const visitors = state.payload?.visitors || [];
    const pagination = state.payload?.pagination || {};
    const total = Number(pagination.total || 0);
    const page = Math.floor(Number(pagination.offset || 0) / state.limit) + 1;
    const pages = Math.max(1, Math.ceil(total / state.limit));
    setText(els.tableSummary, `${formatNumber(total)} 条 IP / 访问方式组合`);
    setText(els.pageLabel, `${page} / ${pages}`);

    els.rows.innerHTML = visitors.length ? visitors.map((visitor) => `
      <tr>
        <td><span class="access-ip">${escapeHtml(visitor.ip)}</span></td>
        <td>
          <div class="access-cell-stack">
            <strong>${escapeHtml([visitor.province, visitor.city].filter((item, index, values) => item && item !== "未知" && values.indexOf(item) === index).join(" · ") || visitor.country || "未知")}</strong>
            <small>${escapeHtml(visitor.isp || "未知运营商")}</small>
          </div>
        </td>
        <td>
          <div class="access-cell-stack">
            <span><b class="access-auth-badge ${escapeHtml(visitor.authReason)}">${escapeHtml(authLabel(visitor.authReason))}</b></span>
            <small>${escapeHtml(ACCESS_LABELS[visitor.accessMode] || visitor.accessMode)}</small>
          </div>
        </td>
        <td>
          <div class="access-cell-stack">
            <strong>${escapeHtml(formatNumber(visitor.requests))} / ${escapeHtml(formatNumber(visitor.pageViews))}</strong>
            <small>接口 ${escapeHtml(formatNumber(visitor.apiRequests))} · 媒体 ${escapeHtml(formatNumber(visitor.mediaRequests))}</small>
          </div>
        </td>
        <td>
          <div class="access-cell-stack">
            <span>${escapeHtml(formatDateTime(visitor.firstSeen))}</span>
            <small>${escapeHtml(formatDateTime(visitor.lastSeen))}</small>
          </div>
        </td>
        <td><span class="access-path" title="${escapeHtml(visitor.lastPath)}">${escapeHtml(visitor.lastPath || "-")}</span></td>
      </tr>
    `).join("") : '<tr><td class="access-empty" colspan="6">当前筛选范围内没有访问记录</td></tr>';
  }

  function bind() {
    els.refresh?.addEventListener("click", () => load().catch(() => {}));
    for (const control of [els.days, els.network, els.auth, els.province]) control?.addEventListener("change", resetAndLoad);
    els.query?.addEventListener("compositionstart", () => {
      state.composing = true;
      scheduleSearch();
    });
    els.query?.addEventListener("compositionend", () => {
      state.composing = false;
      scheduleSearch();
    });
    els.query?.addEventListener("input", scheduleSearch);
    for (const [button, direction] of [[els.previous, -1], [els.next, 1]]) {
      button?.addEventListener("click", () => {
        if (button.disabled) return;
        const offset = Number(state.payload?.pagination?.offset || 0);
        load({ offset: Math.max(0, offset + direction * state.limit) }).catch(() => {});
      });
    }
  }

  bind();
  updateControls();
  return { load };
}
