// History rows only locate a receipt. The live queue remains the sole owner of
// retry/cancel controls, including its mutation, ownership and polling guards.
export function createIntakeJobLookup({ api, actionLabel, locate, onToggle }) {
  const byId = id => document.getElementById(id);
  const history = byId("history"), panel = byId("jobLookup"), archive = byId("blockedHistory");
  const input = byId("taskNumber"), status = byId("locateStatus"), summary = byId("blockedSummary");
  const previous = byId("blockedPrev"), next = byId("blockedNext"), records = byId("blockedRecords");
  let search = 0, page = 1, request;
  const visible = () => history.open && !panel.hidden;

  async function findTask(value) {
    const revision = ++search;
    const ids = value.match(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi);
    status.hidden = false;
    if (ids?.length !== 1) {
      status.textContent = "请输入一个完整的任务编号，或粘贴含编号的冲突提示。";
      return;
    }
    status.textContent = "正在核对任务状态…";
    try {
      const current = () => search === revision && visible();
      const task = await locate(ids[0].toLowerCase(), current);
      if (!current()) return;
      if (!task?.isConnected) {
        status.textContent = "没有找到仍需处理的任务。请核对编号，任务可能已经完成或移除。";
        return;
      }
      history.close();
      task.tabIndex = -1;
      task.focus({ preventScroll: true });
      task.scrollIntoView({ block: "center" });
    } catch (error) {
      if (search === revision && visible()) status.textContent = error.message;
    }
  }

  function cancel() {
    search++;
    request?.abort();
    request = null;
    status.hidden = true;
  }

  async function loadPage(number = page) {
    if (!visible() || !archive.open) return;
    cancel();
    const owner = new AbortController();
    request = owner;
    records.replaceChildren();
    previous.disabled = next.disabled = true;
    summary.textContent = "正在读取…";
    try {
      const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(10000)]);
      const result = await api(`jobs/blocked?page=${number}`, undefined, signal);
      if (request !== owner || !visible() || !archive.open) return;
      page = result.page;
      const rows = result.records.map(job => {
        const row = document.createElement("div"), text = document.createElement("span");
        const title = document.createElement("strong"), path = document.createElement("small");
        const reason = document.createElement("small"), receipt = document.createElement("small"), select = document.createElement("button");
        row.className = "job-row";
        title.textContent = `${job.code || "未标番号"} · ${actionLabel(job)}`;
        path.textContent = job.source;
        reason.textContent = job.error;
        receipt.textContent = `${new Date(job.updatedAt).toLocaleString("zh-CN")} · ${job.id}`;
        text.append(title, path, reason, receipt);
        select.type = "button";
        select.textContent = "定位此项";
        select.onclick = () => { if (row.isConnected && archive.open && visible()) void findTask(job.id); };
        row.append(text, select);
        return row;
      });
      records.replaceChildren(...rows);
      summary.textContent = result.total ? `第 ${page} / ${result.pages} 页，共 ${result.total} 项` : "没有历史失败记录";
      previous.disabled = page <= 1;
      next.disabled = page >= result.pages;
    } catch (error) {
      if (request === owner && visible() && archive.open) summary.textContent = error.message;
    } finally {
      if (request === owner) request = null;
    }
  }

  byId("locateJob").onsubmit = event => { event.preventDefault(); void findTask(input.value); };
  input.oninput = () => { search++; status.hidden = true; };
  archive.ontoggle = () => {
    onToggle(archive.open);
    if (archive.open) void loadPage(1);
    else { cancel(); records.replaceChildren(); }
  };
  byId("blockedRefresh").onclick = () => void loadPage();
  previous.onclick = () => void loadPage(page - 1);
  next.onclick = () => void loadPage(page + 1);
  function reset() {
    cancel();
    input.value = "";
    archive.open = false;
  }
  return { reset, cancel, loadPage };
}
