import { createApiClient } from "../../../js/api.js";
import { bindRedownloadLog } from "./redownload-log.js";
import { bindRepairRetry, sourceMissing } from "./repair-retry.js";

const api = createApiClient(), endpoint = "/api/fanhao/frame-order";
const $ = id => document.getElementById(id);
const labels = { scan: "发现", repair: "修复", deleted:"已删除", running: "执行中", pausing: "暂停中", paused: "已暂停", done: "已完成",
  queued: "排队中", failed: "已中断", index: "待识别", pending: "待处理", ok: "抽检正常", skip: "已跳过",
  error: "失败", review: "需复核", saved: "已修复", fixed:"已修复", verified:"待替换", missing:"源文件缺失", damaged:"文件损坏", lost:"副本失效", risk: "PTS 回退" };
const selected = new Map();
let kind = "scan", active = 0, drive = "", page = 0, state, serial = 0, submitting = false, searchTimer, timer;
let connectionError, latestRefresh, refreshIssue;
const title = job => "#" + job.id + " · " + labels[job.kind] + " " + job.folder;
const fmt = n => Number(n || 0).toLocaleString("zh-CN");
const size = n => n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : (n / 1e6).toFixed(1) + " MB";
const activeFirst = jobs => jobs.find(j => ["running","pausing","queued"].includes(j.state)) || jobs[0];
const jobNow = () => state?.driveJob || state?.jobs.find(j => j.id === active);
const diskName = key => /^[a-z]:$/i.test(key) ? key[0].toUpperCase() + " 盘" : key || "本机";
const diskNow = () => state?.drives?.find(d => d.key === drive);
const ready = row => row.eligible && !row.repair && !sourceMissing(row);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

function message(text = "") {
  $("error").textContent = text;
  $("error").hidden = !text;
}

function showLibraryRefresh(receipt, previous = latestRefresh) {
  if (!receipt) return;
  // A poll or a manual refresh may arrive after a newer commit or confirmation.
  if (receipt.state === "unavailable") {
    if (previous !== latestRefresh) return;
  } else {
    if (latestRefresh && (receipt.revision < latestRefresh.revision ||
      (receipt.revision === latestRefresh.revision && latestRefresh.state === "current" && receipt.pending))) return;
    latestRefresh = receipt;
  }
  $("libraryRefresh").hidden = receipt.state === "current";
  if (receipt.state === "current") return;
  const activeBatch = receipt.pending && state?.jobs.some(job =>
    String(job.id) === receipt.reference && ["running", "pausing"].includes(job.state));
  $("retryLibrary").hidden = !receipt.pending || activeBatch;
  $("refreshTitle").textContent = receipt.pending ? "馆藏待刷新" : "暂时无法核对馆藏刷新状态";
  $("refreshNote").textContent = !receipt.pending ? "连接恢复后会自动核对，请勿重复修复或删除文件。" :
    activeBatch ? "本批任务结束后会自动刷新馆藏。" :
    refreshIssue?.revision === receipt.revision ? refreshIssue.note :
    "文件变更已保存。刷新馆藏不会再次修复或删除文件。";
}

// A stalled refresh must not block pause/resume or other queue controls.
$("retryLibrary").onclick = async () => {
  const button = $("retryLibrary");
  if (button.disabled || button.hidden || !latestRefresh?.pending) return;
  const { revision } = latestRefresh;
  button.disabled = true;
  try {
    const signal = AbortSignal.timeout(30_000);
    const { libraryRefresh: receipt } = await api(endpoint + "/refresh", { method:"POST", body:{ revision }, signal });
    signal.throwIfAborted();
    if (!Number.isSafeInteger(receipt?.revision) || receipt.revision < revision ||
      !(receipt.state === "current" && receipt.pending === false || receipt.state === "pending" && receipt.pending === true)) {
      throw new Error("未收到有效的馆藏刷新确认");
    }
    if (receipt.pending && receipt.revision === revision) {
      refreshIssue = { revision, note:"这次刷新未完成，请稍后重试。已保存的文件变更不受影响。" };
    }
    showLibraryRefresh(receipt);
  } catch {
    if (latestRefresh?.pending && latestRefresh.revision === revision) {
      refreshIssue = { revision, note:"未收到馆藏刷新确认，请稍后重试。已保存的文件变更不受影响。" };
      showLibraryRefresh(latestRefresh);
    }
  } finally { button.disabled = false; }
};

function explain() {
  const clean = $("autoDeleteDamaged").checked;
  $("start").textContent = $("automatic").checked ? (clean ? "扫描、修复并清理" : "扫描并修复") : clean ? "扫描并清理" : "只扫描";
  $("tip").textContent = ($("method").value === "quick" ?
    "仅抽检缺少显示偏移表的 AVC / HEVC 候选，跳过已有偏移表等文件。" : "对支持的文件抽检开头、50% 和 90% 附近，可能漏掉局部异常。") +
    " 未变化的文件沿用检查标记，长边 ≥ 3840 或短边 ≥ 2160 归入 4K+。" +
    (clean ? " 仅清理无法读取索引且解码器、浏览器均打不开的视频。检测到下载痕迹、仅修复失败或复核不确定时保留原片。" : "") +
    (clean && $("quality").value === "uhd" ? " 无法确认分辨率的文件也会保留。" : "");
}

function selectJob(mode, id = 0, key = "") {
  kind = mode;
  active = id;
  drive = key;
  const anchor = active ? "#" + mode + "-" + active : mode === "repair" ?
    "#repair" + (/^[a-z]:$/i.test(key) ? "-" + key[0].toUpperCase() : "") : "";
  if (location.hash !== "#redownload" && anchor !== location.hash) {
    window.history.replaceState(null,"",location.pathname + location.search + anchor);
  }
  page = 0;
  selected.clear();
  $("feedback").hidden = true;
  $("search").value = "";
  $("uhd").checked = false;
  const singleFile = mode === "scan" && id && state?.jobs.some(job => job.id === id && job.recheckOf);
  $("filter").value = mode === "scan" && !singleFile ? "issues" : "all";
  $("filter").options[2].hidden = mode !== "scan";
  $("filter").options[3].hidden = mode !== "scan";
  for (const option of [...$("filter").options].slice(4)) option.hidden = true;
  for (const key of ["scan", "repair"]) $(key).setAttribute("aria-pressed", String(key === kind));
  $("newJob").hidden = kind !== "scan";
  $("repairNote").hidden = kind === "scan";
  $("history").textContent = labels[kind] + "任务";
  for (const key of ["copy","choose","timing"]) $(key).hidden = kind !== "scan";
  $("detail").hidden = true;
  $("empty").hidden = true;
  message();
  refresh();
}

function driveHistory(jobs) {
  const drives = state.drives, disk = diskNow();
  const sum = prop => drives.reduce((n,d)=>n+d[prop],0);
  $("history").textContent = "按盘查看";
  $("repairOverview").textContent = drives.length + " 个盘 · " + fmt(sum("fileCount")) + " 个文件 · " + fmt(sum("retryCount")) + " 个可重试";
  $("retryFailures").textContent = "重试全部盘 (" + fmt(sum("retryCount")) + ")";
  $("retryFailures").disabled = submitting || !sum("retryCount");
  $("removeAll").hidden = false;
  $("removeAll").disabled = submitting || !sum("removableFixed") && !sum("removableMissing");
  $("removeAll").onclick = () => clean("所有盘的已完成批次", {kind:"repair",all:true},sum("removableFixed"),sum("removableMissing"));
  $("jobs").replaceChildren(...drives.map(d => {
    const button = el("button","","job disk");
    button.title = diskName(d.key);
    button.setAttribute("aria-current",String(d.key === drive));
    const row = el("div","","row");
    const status = d.state !== "done" ? labels[d.state] : d.retryCount ? "可重试 " + fmt(d.retryCount) : d.fileCount ? fmt(d.fileCount) + " 项" : "已清空";
    row.append(el("b",diskName(d.key)),el("span",status,d.state !== "done" ? d.state : d.retryCount ? "risk" : "done"));
    const c = d.counts;
    const summary = [["pending","待处理"],["verified","待替换"],["error","失败"],["skip","跳过"],["missing","缺失"],["saved","已修复"],["lost","失效"]]
      .filter(([k]) => c[k]).map(([k,label]) => label + " " + fmt(c[k])).join(" · ");
    button.append(row,el("small",summary || "没有待处理的记录"));
    button.onclick = () => { if (d.key !== drive || active) selectJob("repair",0,d.key); };
    return button;
  }));
  const picker = $("batches");
  picker.hidden = !disk;
  if (!disk) return;
  const options = [["0","本盘汇总 · " + disk.batches.length + " 批"]];
  for (const job of jobs.filter(j=>j.disk===disk.key)) {
    const date = new Date(job.created).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});
    options.push([String(job.id),"#" + job.id + " · " + date + " · " + job.folder + " · " + labels[job.state]]);
  }
  const signature = JSON.stringify(options);
  if (picker.dataset.options !== signature) {
    picker.replaceChildren(...options.map(([value,label])=>new Option(label,value)));
    picker.dataset.options = signature;
  }
  picker.value = String(active);
  picker.onchange = () => selectJob("repair",Number(picker.value),disk.key);
  $("retryDrive").hidden = false;
  $("retryDrive").textContent = "重试本盘 (" + fmt(disk.retryCount) + ")";
  $("retryDrive").disabled = submitting || !disk.retryCount;
  for (const option of [...$("filter").options].slice(4)) option.hidden = !!active;
}

function history(jobs) {
  $("batches").hidden = $("retryDrive").hidden = $("removeAll").hidden = true;
  if (kind === "repair" && state.drives?.length) return driveHistory(jobs);
  if (kind === "repair") {
    $("repairOverview").textContent = "按盘管理修复队列";
    $("retryFailures").textContent = "批量重试失败项";
  }
  const buttons = jobs.map(job => {
    const node = el("button", "", "job");
    node.title = job.folder;
    node.setAttribute("aria-current", String(job.id === active));
    const row = el("div", "", "row");
    row.append(el("b", "#" + job.id + " · " + (job.recheckOf ? "单文件复查" : job.folder)), el("span", labels[job.state], job.state));
    const date = new Date(job.created).toLocaleString("zh-CN", { month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit" });
    node.append(row, el("small", date + " · " + (job.kind === "repair" ? "来源 #" + job.parent : job.only4k ? "仅 4K+" : "4K 优先")));
    node.onclick = () => { if (job.id !== active) selectJob(kind, job.id); };
    return node;
  });
  $("jobs").replaceChildren(...buttons.length ? buttons : [el("p", "还没有" + labels[kind] + "任务")]);
}

function clean(scope, target, fixed, missing) {
  if (submitting || !fixed && !missing) return;
  const dialog = $("cleanDialog"), submit = $("cleanSubmit");
  $("cleanTitle").textContent = "清理" + scope;
  $("cleanSummary").textContent = "将移除 " + fmt(fixed) + " 条已修复记录和 " + fmt(missing) + " 条源文件缺失记录。范围包括所选批次的所有页面和筛选外的记录。";
  submit.textContent = "移除 " + fmt(fixed + missing) + " 条记录";
  submit.onclick = async () => {
    if (submitting) return;
    submit.disabled = submitting = true;
    message();
    try {
      const result = await api(endpoint + "/remove-resolved",{method:"POST",body:{...target,confirm:true}});
      page = 0;
      $("feedback").textContent = scope + "已移除 " + fmt(result.removed) + " 条记录，其中已修复 " + fmt(result.fixed) + " 条，缺失 " + fmt(result.missing) + " 条。视频文件未改动。";
      $("feedback").hidden = false;
    } catch (error) { message(error.message); }
    finally {
      submitting = submit.disabled = false;
      dialog.close();
      refresh();
    }
  };
  $("cleanCancel").onclick = () => dialog.close();
  dialog.showModal();
}

function formatRate(work) {
  return work.unit === "frames" || work.stage?.endsWith("逐帧复核显示时间")
    ? Math.round(work.rate) + " 帧/秒" : (work.rate / 1024**2).toFixed(1) + " MiB/s";
}

function controls(job) {
  const disk = state.driveJob;
  const remove = $("removeResolved");
  remove.hidden = !state.canRemoveResolved;
  const n = (job.removableFixed || 0) + (job.removableMissing || 0);
  remove.disabled = submitting || !n;
  remove.textContent = (disk ? "清理本盘" : "移除已修复和缺失") + " (" + fmt(n) + ")";
  remove.title = "从队列移除已修复和已确认缺失的记录，保留视频和修复副本";
  remove.onclick = () => clean(disk ? diskName(disk.key) + "的已完成批次" : "任务 #" + job.id,
    disk ? {kind:"repair",drive:disk.key} : {id:job.id},job.removableFixed,job.removableMissing);
  const targets = disk ? state.jobs.filter(j=>disk.batches.includes(j.id) && j.state!=="done") : [job];
  const setup = (button,j) => {
    const running = ["running","queued","pausing"].includes(j.state);
    button.disabled = submitting || j.state === "pausing";
    button.textContent = j.state === "pausing" ? "暂停中…" : running ? "暂停" : "继续";
    button.onclick = () => post(running ? "pause" : "resume", { id: j.id });
  };
  $("control").hidden = targets.length!==1 || job.state==="done";
  if (!$("control").hidden) setup($("control"),targets[0]);
  const list = $("runningBatches");
  list.hidden = targets.length < 2;
  if (list.hidden) return;
  list.replaceChildren(...targets.map(j => {
    const row = el("div","","row"), button = el("button");
    setup(button,j);
    const progress = j.current?.total ? " " + Math.floor(100*j.current.n/j.current.total) + "%" : "";
    const speed = j.current?.rate && j.state==="running" ? " · " + formatRate(j.current) : "";
    const text = el("span","#" + j.id + " · " + j.root + " · " + (j.message || j.current?.stage || labels[j.state]) + progress + speed);
    text.title = j.current?.file || j.folder;
    button.setAttribute("aria-label",button.textContent + "任务 #" + j.id);
    row.append(text,button);
    return row;
  }));
}

function summary(job) {
  const scan = kind === "scan", c = job.counts || {}, disk = state.driveJob;
  const total = job.fileCount ?? Object.values(c).reduce((a,b) => a+b, 0);
  const done = total - (c.index || 0) - (c.pending || 0) - (c.verified || 0) - (job.autoDeleteDamaged ? c.damaged || 0 : 0);
  const data = [[done,"已处理"],[total,"总数"],...(scan ? [[c.risk,"回退"],[c.fixed,"已修复"],[c.damaged,"损坏"],[c.review,"复核"]] : [[c.saved,"已修复"]]),[c.skip,"跳过"],[c.error,"失败"]];
  if (disk) data.splice(0,data.length,[total,"文件"],[total-done,"待处理"],[job.retryCount,"可重试"],[c.skip,"已跳过"],[c.saved,"已修复"]);
  if (disk && c.error > job.retryCount) data.push([c.error-job.retryCount,"其他失败"]);
  if (c.missing) data.push([c.missing,"缺失"]);
  if (c.lost) data.push([c.lost,"副本失效"]);
  if (c.deleted) data.push([c.deleted,"已删除"]);
  $("counts").replaceChildren(...data.map(([n,name]) => {
    const item = el("span");
    item.append(el("b",fmt(n)),name);
    return item;
  }));
  $("heading").textContent = title(job);
  $("scope").textContent = labels[job.state] + " · " + (scan ? (job.only4k ? "仅 4K+" : "4K 优先") +
    (job.quick ? " · 快速筛查" : " · 逐文件抽检") + (job.automatic ? " · 自动修复" : " · 手动修复") : "来源 #" + job.parent) +
    (scan && !job.automatic ? "" : job.replaceSource ? " · 原位替换" : " · 保留原片") +
    (scan && job.autoDeleteDamaged ? " · 自动清理损坏视频" : "");
  if (disk) {
    $("heading").textContent = diskName(disk.key) + " · 修复队列";
    $("scope").textContent = disk.state === "done" ? "按文件合并历史批次" : labels[disk.state] + " · 同一卷依次处理";
  } else if (job.recheckOf) {
    $("heading").textContent = "#" + job.id + " · 单文件复查";
    $("scope").textContent = labels[job.state] + " · 只检查指定文件，修复需手动选择";
  }
  if (job.removedResolved) $("scope").textContent += " · 已移除 " + fmt(job.removedResolved) + " 条记录";
  $("toggle").hidden = !scan || !!job.recheckOf || job.state === "done";
  $("toggle").textContent = job.automatic ? "关闭自动修复" : "开启自动修复";
  $("toggle").onclick = () => post("automatic", {id:job.id,enabled:!job.automatic,replaceSource:$("replace").checked});
  controls(job);
  const work = job.current;
  if (!scan && work?.freeBefore != null && job.state === "running") {
    $("scope").textContent += " · 本片 " + size(work.bytes) + " · 开始前可用 " + size(work.freeBefore);
  }
  const percent = work?.total ? Math.floor(100 * work.n / work.total) + "% · " : "";
  const speed = work?.rate && job.state === "running" ? formatRate(work) + " · 本阶段约余 " +
    Math.ceil((work.total-work.n)/work.rate) + " 秒 · " : "";
  const detail = work ? work.stage + " · " + percent + speed + work.file : "";
  const child = scan && activeFirst(state.jobs.filter(j => j.parent === job.id));
  const result = child ? "修复任务 #" + child.id + " · " + labels[child.state] + "，可在修复队列查看详情。" :
    job.automatic ? "扫描结束，没有新文件需要自动修复。" : "发现结束，检查结果后可手动选择修复。";
  $("current").textContent = job.message || (job.state === "queued" ? "等待同卷任务结束" : detail) ||
    (job.state === "done" ? (scan ? result : "修复结束，点击文件路径可复制。") : "准备中…");
  if (disk && job.state === "done") $("current").textContent = job.retryCount ? "可重试项已排在前面，重试本盘会包含所有挂载目录。" :
    c.skip ? "已跳过的文件保留原片。无法安全重建的文件不会再次入队。" : "本盘没有可重试的文件。";
  $("current").title = $("current").textContent;
  const bar = $("progress");
  // Counts above include earlier skips. Only the active work belongs in the progress bar.
  bar.hidden = !!disk && (job.state==="done" || !$("runningBatches").hidden);
  if (disk && work?.total) bar.value = 100*work.n/work.total;
  else if (job.state === "running" && (disk || !total || work?.stage === "枚举目录")) bar.removeAttribute("value");
  else bar.value = job.state === "done" ? 100 : total ? 100*done/total : 0;
}

function selection() {
  const eligible = state.rows.filter(ready);
  const checked = eligible.filter(r => selected.has(r.id)).length;
  $("all").checked = !!checked && checked === eligible.length;
  $("all").indeterminate = !!checked && checked < eligible.length;
  $("all").disabled = !eligible.length;
  $("copy").textContent = "修复所选 (" + selected.size + ")";
  $("copy").disabled = submitting || !selected.size;
  const bytes = [...selected.values()].reduce((a,b) => a+b,0);
  const detail = "已选 " + selected.size + " 个视频，合计 " + size(bytes) + "。";
  $("selection").hidden = !selected.size;
  $("selection").firstElementChild.textContent = detail;
  $("confirmText").textContent = detail;
}

// Rechecking the folder is an explicit scan. Never silently turn a historical
// skip into an in-place repair or carry over automatic cleanup to this scan.
function prepareRescan(job, folder) {
  if (!state.roots.includes(job.root)) return;
  selectJob("scan", job.parent);
  $("root").value = job.root;
  $("folder").value = folder;
  $("quality").value = "all";
  $("method").value = "quick";
  $("automatic").checked = false;
  $("autoDeleteDamaged").checked = false;
  explain();
  $("folder").focus();
  $("newJob").scrollIntoView({block:"center"});
}

function files() {
  const scan = kind === "scan";
  const rows = state.rows.map(row => {
    const tr = el("tr");
    if (scan) {
      const td = el("td"), box = el("input");
      box.type = "checkbox";
      box.disabled = !ready(row);
      if (box.disabled) selected.delete(row.id);
      box.checked = selected.has(row.id);
      box.setAttribute("aria-label", "选择 " + row.file);
      box.onchange = () => {
        if (box.checked) selected.set(row.id, row.bytes);
        else selected.delete(row.id);
        selection();
      };
      td.append(box);
      tr.append(td);
    }
    const name = el("td","","name");
    const cut = Math.max(row.file.lastIndexOf("/"),row.file.lastIndexOf("\\"));
    name.append(el("strong", row.file.slice(cut+1)), el("small",row.file.slice(0,cut)));
    const retry = row.state === "pending" && row.note?.startsWith("等待队尾重试");
    const sourceJob = row.job ? state.jobs.find(j=>j.id===row.job) : jobNow();
    const work = sourceJob.current;
    const retrying = retry && jobNow().state === "running" && work?.retry && !work.waiting && work.file === row.file;
    const missing = sourceMissing(row);
    const note = missing ? "源文件不存在，已排除重试。文件恢复后请重新发现。" :
      retrying ? row.note.replace("等待队尾重试","首次失败") : row.note;
    if (note || row.reused) name.append(el("small",(row.reused ? "已沿用标记 · " : "") + (note || labels[row.state])));
    if (ready(row) && row.repairError) name.append(el("small","上次修复未通过，原片已保留 · " + row.repairError));
    if (!scan && row.state === "skip" && row.note === "已保留原片 · 帧时长变化较大，无法确认是独立片段的边界" &&
        cut > 0 && state.roots.includes(sourceJob.root)) {
      const previous = state.canRecheck && state.jobs.find(j => j.kind === "scan" && j.recheckOf === row.id);
      const action = el("button",previous ? (previous.state === "done" ? "查看复查结果" : "查看复查任务") :
        state.canRecheck ? "仅复查此文件" : "填入所在目录","rescan");
      action.disabled = submitting;
      if (previous) {
        action.title = "打开已有的单文件复查 #" + previous.id;
        action.onclick = () => selectJob("scan",previous.id);
      } else {
        action.title = state.canRecheck ? "仅核对这部视频的时钟和帧序。需要重建时间表时会先全片解码。复查不会改动原片，修复需另行选择。" : "将所在目录填入发现页，改为只扫描。";
        action.onclick = () => state.canRecheck ? post("create",{kind:"scan",recheck:row.id}) : prepareRescan(sourceJob,row.file.slice(0,cut+1));
      }
      name.append(action);
    } else if (scan && state.canRecheck && sourceJob.recheckOf && sourceJob.state === "done" && row.state === "error") {
      const action = el("button","重新复查此文件","rescan");
      action.disabled = submitting;
      action.onclick = () => post("create",{kind:"scan",recheck:sourceJob.recheckOf});
      name.append(action);
    }
    if (row.state === "damaged" && jobNow().state === "done") {
      const remove = el("button","删除并记录","danger");
      remove.disabled = submitting;
      remove.onclick = () => {
        $("targetFile").textContent = row.file;
        $("deleteFile").onclick = () => {
          $("removeDialog").close();
          post("delete-damaged",{id:row.id,file:row.file,confirm:true});
        };
        $("removeDialog").showModal();
      };
      name.append(remove);
    }
    if (row.output && row.output !== row.file) {
      const output = el("small",row.output,"path");
      output.title = "点击复制文件路径";
      output.onclick = async () => {
        try { await navigator.clipboard.writeText(row.output); output.textContent = "已复制 · " + row.output; }
        catch { message("无法访问剪贴板，请手动复制路径"); }
      };
      name.append(output);
    }
    const res = el("td", row.width ? row.width + " × " + row.height : "—");
    if (row.bytes) res.append(el("small",[row.codec,size(row.bytes)].filter(Boolean).join(" · ")));
    tr.append(name,res);
    if (scan) {
      const timing = el("td",row.backwards ?? "—");
      if (row.maxMs) timing.append(el("small",row.maxMs + " ms"));
      tr.append(timing);
    }
    const status = el("td");
    const effective = missing ? "skip" : row.repair || row.state;
    const label = row.retryable ? "可重试" : retry ? (retrying ? "重试中" : "待重试") : row.repair === "pending" ? "已入队" : labels[effective];
    status.append(el("span", label, "tag " + effective));
    tr.append(status);
    return tr;
  });
  $("files").replaceChildren(...rows);
  $("noRows").hidden = !!rows.length;
  $("noRows").textContent = !jobNow().fileCount && jobNow().removedResolved ? "已清理完毕，队列中没有剩余记录。" : "暂无符合条件的文件";
  $("total").textContent = fmt(state.total) + " 项 · " + (page+1) + " / " + Math.max(1,Math.ceil(state.total/50)) + " 页";
  $("prev").disabled = !page;
  $("next").disabled = (page+1)*50 >= state.total;
  selection();
}

async function refresh() {
  clearTimeout(timer);
  const request = ++serial, previous = latestRefresh;
  const id = active || (kind==="scan" ? activeFirst(state?.jobs.filter(j => j.kind === kind) || [])?.id : 0) || 0;
  const query = new URLSearchParams({ id, page, filter: $("filter").value, q: $("search").value,
    uhd: Number($("uhd").checked) });
  if (kind === "repair") query.set("drive",drive || "*");
  try {
    const result = await api(endpoint + "?" + query, { signal: AbortSignal.timeout(30000) });
    if (request !== serial) return;
    state = result;
    showLibraryRefresh(result.libraryRefresh, previous);
    $("historyPending").hidden = !result.historyPending;
    if (connectionError && $("error").textContent === connectionError) message();
    connectionError = undefined;
    $("connection").textContent = "后台已连接";
    $("connection").className = "";
    if (!$("root").options.length) {
      for (const root of result.roots) $("root").add(new Option(root, root));
      const g = result.roots.find(r => /^g:\\$/i.test(r));
      if (g) $("root").value = g;
      $("start").disabled = !result.roots.length;
    }
    const jobs = result.jobs.filter(j => j.kind === kind);
    $("retryFailures").disabled = !result.jobs.some(j => j.kind === "repair");
    if (active && !jobs.some(j => j.id === active)) {
      active = 0;
      selected.clear();
      return refresh();
    }
    if (kind==="repair" && result.drives?.length) {
      drive = result.driveJob?.key ?? jobs.find(j=>j.id===active)?.disk ?? "";
      if (!active && /^[A-Z]:$/.test(drive) && location.hash==="#repair") {
        window.history.replaceState(null,"","#repair-" + drive[0]);
      }
    } else if (!active && jobs.length) {
      active = activeFirst(jobs).id;
      if (active !== (id || result.jobs[0]?.id)) return refresh();
    }
    history(jobs);
    $("detail").hidden = !jobNow();
    $("empty").hidden = !!jobNow();
    $("emptyTitle").textContent = kind === "scan" ? "选择一个盘开始检查" : "还没有修复任务";
    $("emptyText").textContent = kind === "scan" ? "扫描后可自动修复，未变化的已检文件会跳过。" : "已开启自动修复的扫描结束后，可修复的文件会自动入队。";
    $("goScan").hidden = kind === "scan";
    if (jobNow()) {
      summary(jobNow());
      if (page && page*50 >= state.total) { page = 0; return refresh(); }
      files();
    }
  } catch (error) {
    if (request !== serial) return;
    $("connection").textContent = "连接异常 · 正在重试";
    $("connection").className = "off";
    connectionError = error.name==="TimeoutError" ? "队列读取超时，正在重新连接。后台任务不会因此停止。" : error.message;
    message(connectionError);
  } finally {
    if (request === serial) timer = setTimeout(refresh, state?.jobs.some(j => ["running","pausing"].includes(j.state)) ? 1500 : 6000);
  }
}

async function post(action, body) {
  if (submitting) return;
  submitting = true;
  const previous = latestRefresh;
  message();
  $("submit").disabled = $("start").disabled = $("control").disabled = true;
  try {
    const result = await api(endpoint + "/" + action, { method:"POST", body });
    showLibraryRefresh(result.libraryRefresh, previous);
    if (result.historyPending) $("historyPending").hidden = false;
    if (action === "create") {
      if (body.recheck) {
        $("automatic").checked = $("autoDeleteDamaged").checked = false;
        explain();
      }
      if (body.kind==="repair" && state.canRemoveResolved) {
        const root = jobNow()?.root;
        selectJob("repair",0,root?.match(/^[a-z]:/i)?.[0] || "");
      } else selectJob(body.kind, result.id);
    }
    else refresh();
  } catch (error) { message(error.message); refresh(); }
  finally { submitting = false; $("submit").disabled = $("start").disabled = false; }
}

$("newJob").onsubmit = event => {
  event.preventDefault();
  post("create", { kind:"scan", root:$("root").value, folder:$("folder").value,
    only4k:$("quality").value === "uhd", quick:$("method").value === "quick", automatic:$("automatic").checked,
    replaceSource:$("replace").checked,autoDeleteDamaged:$("autoDeleteDamaged").checked });
};
$("scan").onclick = $("goScan").onclick = () => selectJob("scan");
$("repair").onclick = () => selectJob("repair");
$("method").onchange = $("quality").onchange = explain;
$("automatic").onchange = $("autoDeleteDamaged").onchange = explain;
$("root").onchange = () => { $("folder").value = ""; };
$("all").onchange = () => {
  for (const row of state.rows.filter(ready)) {
    if ($("all").checked) selected.set(row.id, row.bytes);
    else selected.delete(row.id);
  }
  files();
};
$("copy").onclick = () => {
  $("confirmMode").textContent = $("replace").checked ? "媒体数据校验和帧序抽检通过后，替换原路径的文件。旧文件将永久删除，不留备份。" :
    "保留原片，修复副本存放在原片旁的 .fanhao-frame-order 文件夹中。";
  $("waiting").textContent = ["running","queued"].includes(jobNow()?.state) ? "同盘仍在发现。要先修复，可暂停该盘的发现任务。" : "";
  $("confirm").showModal();
};
$("submit").onclick = () => {
  $("confirm").close();
  post("create", {kind:"repair", parent:active, ids:[...selected.keys()], confirm:true,replaceSource:$("replace").checked});
};
$("cancel").onclick = () => $("confirm").close();
$("clear").onclick = () => { selected.clear(); files(); };
$("filter").onchange = $("uhd").onchange = () => { page = 0; refresh(); };
$("search").oninput = () => { clearTimeout(searchTimer); page = 0; searchTimer = setTimeout(refresh,250); };
$("prev").onclick = () => { page--; refresh(); };
$("next").onclick = () => { page++; refresh(); };
$("keepFile").onclick = () => $("removeDialog").close();
$("closeLog").onclick = () => $("log").close();
$("log").onclose = () => {
  if (location.hash === "#redownload") window.history.replaceState(null,"",location.pathname + location.search);
};
const showLog = bindRedownloadLog({ api, endpoint, size, el, message });
$("redownload").onclick = showLog;
bindRepairRetry({ api, endpoint, size, el, jobs: () => state.jobs, jobNow, diskNow,
  select: (id,key) => key ? selectJob("repair",0,key) : selectJob("repair", id) });
function jobLink() {
  const disk = /^#repair(?:-([a-z]))?$/i.exec(location.hash);
  if (disk) { selectJob("repair",0,disk[1] ? disk[1].toUpperCase() + ":" : ""); return true; }
  const m = /^#(scan|repair)-([1-9]\d*)$/.exec(location.hash);
  if (!m || !Number.isSafeInteger(Number(m[2]))) return false;
  selectJob(m[1],Number(m[2]));
  return true;
}
window.addEventListener("hashchange", () => { if (location.hash === "#redownload") showLog(); else jobLink(); });
explain();
if (!jobLink()) selectJob("scan");
if (location.hash === "#redownload") showLog();
