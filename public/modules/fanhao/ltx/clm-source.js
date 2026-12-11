const statusUrl = "/api/fanhao/clm/status";
const historyUrl = "/api/fanhao/clm/history";
const lastInputKey = "fanhao.clm.capture.last-input";
const progressTime = 1200;
const historyDate = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai"
});

function progressCaption(progress) {
  const { phase, current, total } = progress ?? {};
  if (phase === "search" && current > 0) return `正在抓取搜索结果，已读 ${current}${total >= current ? ` / ${total}` : ""} 页。`;
  if (phase === "detail" && current > 0) return `正在核对磁力链接，已检查 ${current} 条详情。`;
  if (phase === "save") return "正在保存种子库…";
  return "正在打开磁力猫…";
}

async function readClmResponse(url, options) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12_000), ...options });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(typeof body?.error === "string" ? body.error : "种子库请求失败，请稍后重试。");
    error.status = response.status;
    throw error;
  }
  return body;
}

async function readJob(url, options) {
  const body = await readClmResponse(url, options);
  if (!body || !(body.job === null || typeof body.job?.id === "string")) throw new Error("无法读取抓取任务状态。");
  return body.job;
}

export function installClmCapture({ onStored }) {
  const launcher = document.getElementById("openClmCapture");
  const dialog = document.getElementById("clm-capture-dialog");
  const form = document.getElementById("clm-capture-form");
  const input = document.getElementById("clm-capture-query");
  const submit = document.getElementById("clm-capture-submit");
  const showBrowser = document.getElementById("clm-capture-browser");
  const status = document.getElementById("clm-capture-status");
  const history = document.getElementById("clm-capture-history");
  const historyStatus = document.getElementById("clm-capture-history-status");
  let runningId;
  let pollTimer;
  let pollRequest;
  let historyRequest;
  let jobRevision = 0;
  let busy = true;
  let active = true;
  let lastInput;
  try { lastInput = JSON.parse(localStorage.getItem(lastInputKey) || "null"); }
  catch { /* The server history remains usable when browser storage is unavailable. */ }

  function showStatus(message, state = "") {
    if (status.textContent !== message) status.textContent = message;
    status.dataset.state = state;
  }

  function setBusy(value) {
    busy = value;
    submit.disabled = busy;
    input.readOnly = busy;
    showBrowser.disabled = busy;
    const launcherLabel = busy ? "抓取中…" : "磁力抓取";
    if (launcher.textContent !== launcherLabel) launcher.textContent = launcherLabel;
    if (busy) launcher.setAttribute("aria-description", "抓取任务进行中");
    else launcher.removeAttribute("aria-description");
    for (const entry of history.querySelectorAll("button")) entry.disabled = busy;
    const label = busy ? "正在抓取…" : "抓取全部页";
    if (submit.textContent !== label) submit.textContent = label;
  }

  function restoreInput(latest) {
    if (input.value || runningId) return;
    const latestTime = Date.parse(latest?.fetchedAt);
    const useLastInput = typeof lastInput?.query === "string"
      && (!Number.isFinite(latestTime) || lastInput.submittedAt > latestTime);
    input.value = useLastInput ? lastInput.query : latest?.input || latest?.query || "";
  }

  function historyEntry(entry) {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fanhao-clm-history-entry";
    button.setAttribute("aria-label", entry.query);
    button.disabled = busy;
    button.addEventListener("click", () => {
      input.value = entry.input || entry.query;
      input.focus();
    });
    const title = document.createElement("span");
    title.textContent = entry.query;
    const details = document.createElement("span");
    const timestamp = Date.parse(entry.fetchedAt);
    const pages = Number.isSafeInteger(entry.reportedPages) && entry.reportedPages >= entry.pagesFetched
      ? `${entry.pagesFetched}/${entry.reportedPages}` : entry.pagesFetched;
    details.textContent = [
      Number.isFinite(timestamp) && historyDate.format(timestamp),
      Number.isSafeInteger(entry.pagesFetched) && `${pages} 页`,
      Number.isSafeInteger(entry.seedCount) && `${entry.seedCount} 条种子`,
      entry.complete === false && "未完整"
    ].filter(Boolean).join(" · ");
    if (details.textContent) button.setAttribute("aria-description", details.textContent);
    button.append(title, details);
    row.append(button);
    return row;
  }

  async function loadHistory() {
    const request = {};
    historyRequest = request;
    if (!history.childElementCount) historyStatus.textContent = "正在读取抓取历史…";
    try {
      const body = await readClmResponse(historyUrl);
      if (!Array.isArray(body?.history)) throw new Error("无法读取抓取历史。");
      if (!active || historyRequest !== request) return;
      const entries = body.history.filter((entry) => typeof entry?.query === "string" && entry.query);
      history.replaceChildren(...entries.map(historyEntry));
      historyStatus.textContent = entries.length ? "" : "暂无抓取记录";
      restoreInput(entries[0]);
    } catch {
      if (!active || historyRequest !== request) return;
      historyStatus.textContent = "暂时无法读取抓取历史。";
      restoreInput();
    }
  }

  function nextPoll(delay = progressTime) {
    clearTimeout(pollTimer);
    if (active) pollTimer = setTimeout(() => void poll(), delay);
  }

  async function showJob(job, startedHere = false) {
    if (!active) return;
    if (job?.query && !input.value) input.value = job.query;
    if (job?.state === "running") {
      runningId = job.id;
      setBusy(true);
      showStatus(progressCaption(job.progress), "running");
      nextPoll();
      return;
    }

    const wasRunning = Boolean(job?.id && job.id === runningId);
    runningId = undefined;
    if (!job) {
      if (status.dataset.state === "running") showStatus("未找到正在运行的抓取任务，请重新提交。", "failed");
      setBusy(false);
      return;
    }
    const saved = job.state === "succeeded" || job.state === "partial";
    const message = job.message || (saved ? "种子已保存。" : "抓取失败，请重试。");
    if (saved && (wasRunning || startedHere)) {
      if (dialog.open) void loadHistory();
      showStatus(`${message} 正在重读种子库…`, job.state);
      const refreshed = await onStored();
      if (!active) return;
      showStatus(refreshed ? message : `${message} 可手动点「重读本地状态」查看结果。`, job.state);
    } else showStatus(message, job.state);
    setBusy(false);
  }

  function poll() {
    if (pollRequest) return pollRequest;
    const revision = jobRevision;
    pollRequest = readJob(statusUrl).then((job) => {
      if (revision === jobRevision) return showJob(job);
    }).catch((error) => {
      if (!active || revision !== jobRevision) return;
      if (runningId) {
        showStatus("暂时无法读取抓取进度，正在重试…", "running");
        nextPoll(2500);
      } else {
        showStatus(error.message, "failed");
        setBusy(false);
      }
    }).finally(() => { pollRequest = undefined; });
    return pollRequest;
  }

  launcher.addEventListener("click", () => {
    dialog.showModal();
    void loadHistory();
    if (!busy) void poll();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const query = input.value.trim();
    if (!query) {
      showStatus("请输入磁力猫搜索关键词或搜索页地址。", "failed");
      input.focus();
      return;
    }
    lastInput = { query, submittedAt: Date.now() };
    try { localStorage.setItem(lastInputKey, JSON.stringify(lastInput)); }
    catch { /* Submitting does not require browser storage. */ }
    jobRevision++;
    clearTimeout(pollTimer);
    setBusy(true);
    showStatus("正在提交抓取任务…", "running");
    try {
      const job = await readJob(form.action, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, showBrowser: showBrowser.checked }),
      });
      if (!job) throw new Error("未收到抓取任务回执。");
      await showJob(job, true);
    } catch (error) {
      if (!active) return;
      if (error.status === 409 || !error.status) {
        const current = await readJob(statusUrl).catch(() => null);
        if (current?.state === "running") {
          await showJob(current);
          return;
        }
      }
      showStatus(error.message, "failed");
      setBusy(false);
    }
  });
  window.addEventListener("pagehide", () => {
    active = false;
    clearTimeout(pollTimer);
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    active = true;
    if (dialog.open) void loadHistory();
    void poll();
  });
  launcher.hidden = false;
  void poll();
}
