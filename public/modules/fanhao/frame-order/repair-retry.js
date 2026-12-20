const $ = id => document.getElementById(id);

function lastFailure(note) {
  const prefix = "重试 1 次仍失败，未替换原片 · ";
  return note?.startsWith(prefix) ? note.slice(prefix.length).split(" · 首次失败原因 ",1)[0] : note;
}

// An already running server may still expose the original worker error.
export function sourceMissing(row) {
  const note = lastFailure(row.state === "error" ? row.note : row.repairError);
  return !row.repair && !row.output && !!note && (
    note === "ENOENT: no such file or directory, lstat '" + row.file + "'" ||
    note === "ENOENT: no such file or directory, open '" + row.file + "'");
}

// Historical workers stored messages, not error codes. Only opt known
// recoverable cases into bulk retry. Never infer eligibility from a file name.
function category(message) {
  const note = lastFailure(message);
  if (note === "帧头不支持或显示序号不连续，无法安全重建") return "帧头";
  if (note === "帧时长变化较大，跳过可变帧率文件") return "帧时长";
  if (/^(副本校验失败(：媒体数据 SHA-256 不一致)?|[A-Z]+: [^\r\n]+, (write|fsync))$/.test(note)) return "副本";
}

function sources(jobs) {
  const parents = new Set(jobs.filter(j => j.kind === "repair").map(j => j.parent));
  return jobs.filter(j => j.kind === "scan" && parents.has(j.id));
}

export async function retryGroups(jobs, loadPage) {
  const groups = [], seen = new Set();
  for (const scan of sources(jobs)) {
    const group = { parent: scan.id, folder: scan.folder, ids: [], bytes: 0, counts: {} };
    for (let page = 0; ; page++) {
      const { rows, total } = await loadPage(scan.id, page);
      for (const row of rows) {
        const key = row.file.toLowerCase();
        if (sourceMissing(row)) seen.add(key);
        const kind = category(row.repairError);
        if (!kind || !row.eligible || row.state !== "risk" || row.repair || seen.has(key)) continue;
        seen.add(key);
        group.ids.push(row.id);
        group.bytes += row.bytes;
        group.counts[kind] = (group.counts[kind] || 0) + 1;
      }
      if (!rows.length || (page + 1) * 50 >= total) break;
    }
    if (group.ids.length) groups.push(group);
  }
  return groups;
}

// A drive letter may contain several separately scheduled mounted volumes.
// Use scan roots for the picker and leave the actual volume check to /create.
export function retryScopes(jobs, groups) {
  const active = new Set(jobs.filter(j => j.kind === "repair" && ["running","pausing","queued"].includes(j.state))
    .map(j => j.parent));
  const byParent = new Map(groups.map(g => [g.parent,g]));
  const byDisk = new Map(jobs.filter(j=>j.kind==="repair" && j.disk).map(j=>[j.parent,j.disk]));
  const drives = new Map(), roots = new Map();
  for (const scan of sources(jobs)) {
    const root = scan.root || scan.folder;
    const key = byDisk.get(scan.id) || byParent.get(scan.id)?.drive || root;
    const drive = /^[a-z]:/i.test(key) ? key[0].toUpperCase() + " 盘" : key;
    for (const [index, name] of [[drives,drive],[roots,root]]) {
      const key = name.toLowerCase();
      if (!index.has(key)) index.set(key, { name, groups:[], count:0, busy:false });
      const scope = index.get(key), group = byParent.get(scan.id);
      if (group) {
        scope.groups.push(group);
        scope.count += group.ids.length;
      }
      if (active.has(scan.id)) scope.busy = true;
    }
  }
  const sorted = index => [...index.values()].sort((a,b) => a.name.localeCompare(b.name,"zh-CN"));
  return { drives:sorted(drives), roots:sorted(roots) };
}

export function bindRepairRetry({ api, endpoint, size, el, jobs, jobNow, diskNow, select }) {
  const dialog = $("retryDialog"), list = $("retryGroups"), summary = $("retrySummary");
  const replace = $("retryReplace"), submit = $("retrySubmit"), cancel = $("retryCancel");
  const error = $("retryError");
  const all = $("retryAll"), current = $("retryCurrent");
  const disks = $("retryDrives"), root = $("retryRoot");
  const clean = $("retryClean"), details = $("retryDetails");
  let groups = [], drives = [], roots = [], loading, submitting = false, parent, disksPlan = [], scopeKey, cleanTarget;
  function choose(matches,key) {
    scopeKey = key;
    for (const group of groups) group.box.checked = matches(group);
    update();
  }
  function showScopes(history) {
    ({ drives, roots } = retryScopes(history, groups));
    const label = scope => scope.name + " · " + scope.count + (scope.busy ? "（排队或执行中）" : "");
    for (const drive of drives) {
      const button = drive.button = el("button", label(drive));
      button.disabled = !drive.count;
      button.onclick = () => choose(group => drive.groups.includes(group),drive.groups[0]?.drive);
      disks.append(button);
    }
    root.hidden = roots.length <= drives.length;
    root.add(new Option("仅选挂载目录…", ""));
    for (const scope of roots) {
      const option = new Option(label(scope), scope.name);
      option.disabled = !scope.count;
      root.add(option);
    }
  }
  function update() {
    const selected = groups.filter(g => g.box.checked);
    const exact = scope => scope.count && selected.length === scope.groups.length && scope.groups.every(g => g.box.checked);
    for (const drive of drives) drive.button.setAttribute("aria-pressed",String(!!exact(drive)));
    root.value = roots.find(exact)?.name || "";
    $("retryScope").hidden = !groups.length;
    $("retryTotal").textContent = "全选所有可重试文件";
    details.hidden = !groups.length;
    all.checked = !!groups.length && selected.length === groups.length;
    all.indeterminate = !!selected.length && !all.checked;
    current.hidden = !groups.some(g => g.parent === parent);
    current.textContent = "仅选来源 #" + parent;
    const count = selected.reduce((sum,g) => sum + g.ids.length, 0);
    const bytes = selected.reduce((sum,g) => sum + g.bytes, 0);
    const scope = disksPlan.filter(d=>scopeKey==="*" || d.key===scopeKey);
    const label = scopeKey==="*" ? "全部盘" : scopeKey?.match(/^[a-z]:$/i) ? scopeKey[0] + " 盘" : scopeKey;
    const removable = scope.reduce((sum,d)=>sum+d.removableFixed+d.removableMissing,0);
    cleanTarget = count && removable ? {kind:"repair",confirm:true,...(scopeKey==="*" ? {all:true} : {drive:scopeKey})} : null;
    $("retryTitle").textContent = scope.length ? "重试" + label + "的失败项" : "重试失败项";
    $("retryCleanLine").hidden = !cleanTarget;
    $("retryCleanText").textContent = "先移除" + label + "已修复和缺失的记录（" + removable + " 条），保留视频";
    summary.textContent = groups.length ? `已选 ${count} 个文件，合计 ${size(bytes)}。` : "没有可批量重试的失败项。";
    $("retryMode").textContent = replace.checked ? "复读原片，核对副本 SHA-256、索引和帧序。校验通过后才替换，无法安全重建的文件会保留原片。" :
      "保留原片，修复副本放在原片旁的 .fanhao-frame-order 文件夹中。";
    submit.disabled = !count || submitting || !error.hidden;
    submit.textContent = replace.checked ? "确认原位修复" : "生成修复副本";
  }
  function showError(text) {
    error.hidden = !text;
    error.textContent = text;
  }
  async function showRetry(key) {
    const controller = loading = new AbortController();
    const history = jobs();
    groups = []; drives = []; roots = []; disksPlan = [];
    scopeKey = key;
    details.open = !diskNow();
    disks.replaceChildren();
    root.replaceChildren();
    root.hidden = true;
    list.replaceChildren();
    parent = jobNow()?.parent;
    root.disabled = all.disabled = current.disabled = replace.disabled = clean.disabled = false;
    clean.checked = true;
    replace.checked = $("replace").checked;
    showError("");
    update();
    summary.textContent = "正在核对历史任务…";
    dialog.showModal();
    try {
      const options = () => ({signal:AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])});
      const result = diskNow() ? await api(endpoint + "?retry=1", options()) :
        { groups:await retryGroups(history, (id, page) => api(
          endpoint + "?" + new URLSearchParams({id,page,filter:"ready"}),options())) };
      if (controller.signal.aborted) return;
      groups = result.groups;
      disksPlan = result.drives || [];
      showScopes(history);
      for (const group of groups) {
        const label = el("label", "", "check"), box = group.box = el("input");
        box.type = "checkbox";
        box.checked = key==="*" || group.drive===key;
        box.onchange = () => { scopeKey = undefined; update(); };
        const detail = Object.entries(group.counts).map(([key,n]) => key + " " + n).join(" · ");
        label.append(box, el("b", "#" + group.parent + " · " + group.folder), el("small", group.ids.length + " 个 · " + detail));
        list.append(label);
      }
      update();
    } catch (err) {
      if (!controller.signal.aborted) summary.textContent = "无法读取待重试文件 · " + err.message;
    }
  }
  $("retryFailures").onclick = () => showRetry("*");
  $("retryDrive").onclick = () => showRetry(diskNow()?.key);
  all.onchange = () => {
    scopeKey = "*";
    for (const group of groups) group.box.checked = all.checked;
    update();
  };
  current.onclick = () => choose(group => group.parent === parent);
  root.onchange = () => {
    const scope = roots.find(s => s.name === root.value);
    if (scope) choose(group => scope.groups.includes(group));
    else update();
  };
  replace.onchange = update;
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (submitting) event.preventDefault(); };
  dialog.onclose = () => loading?.abort();
  submit.onclick = async () => {
    if (submitting || submit.disabled) return;
    submitting = submit.disabled = replace.disabled = clean.disabled = cancel.disabled = all.disabled = current.disabled = root.disabled = true;
    for (const drive of drives) drive.button.disabled = true;
    for (const group of groups) group.box.disabled = true;
    const queued = [], failures = [];
    let firstDrive;
    // Each confirmed batch becomes a durable repair job. The existing server
    // rechecks selection and signatures, and schedules work per volume.
    try {
      if (cleanTarget && clean.checked) {
        try {
          await api(endpoint + "/remove-resolved", {method:"POST",body:cleanTarget});
        } catch (err) {
          showError("未能确认清理结果，尚未提交重试。请重新打开清单核对。" + err.message);
          return;
        }
      }
      for (const group of groups.filter(g => g.box.checked)) {
        for (let offset = 0; offset < group.ids.length; offset += 1000) {
          try {
            const { id } = await api(endpoint + "/create", { method:"POST", body: {
              kind:"repair", parent:group.parent, ids:group.ids.slice(offset,offset+1000),
              ...(group.retryOf ? {retryOf:group.retryOf.slice(offset,offset+1000)} : {}),
              confirm:true, replaceSource:replace.checked
            } });
            if (!queued.length) firstDrive = group.drive;
            queued.push(id);
            summary.textContent = "已加入 " + queued.length + " 个修复任务，请等待提交完成…";
          } catch (err) {
            failures.push("#" + group.parent + " · " + err.message);
            break;
          }
        }
      }
      if (queued.length) select(queued[0],firstDrive);
      if (failures.length) {
        summary.textContent = "已加入 " + queued.length + " 个修复任务。请关闭后重新核对剩余文件。";
        showError(failures.join("。"));
      } else dialog.close();
    } finally {
      submitting = cancel.disabled = false;
    }
  };
}
