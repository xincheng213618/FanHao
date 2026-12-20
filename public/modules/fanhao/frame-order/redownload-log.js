const $ = id => document.getElementById(id);

export function bindRedownloadLog({ api, endpoint, size, el, message }) {
  const log = $("log"), list = $("logRows"), copy = $("copyCodes"), status = $("logStatus");
  const all = $("logAll"), selected = $("logDeleteSelected"), clear = $("logClear");
  const confirm = $("logConfirm"), remove = $("logDelete"), cancel = $("logCancel");
  let entries = [], codes = [], pending = [], loading = false, saving = false;

  function feedback(text = "", error = false) {
    status.textContent = text;
    status.classList.toggle("error",error);
    status.hidden = !text;
  }

  function selection() {
    const n = entries.filter(e => e.box.checked).length;
    all.checked = n > 0 && n === entries.length;
    all.indeterminate = n > 0 && n < entries.length;
    selected.disabled = !n;
    selected.textContent = "删除所选（" + n + " 条）";
  }

  function ask(rows, clearAll = false) {
    if (!rows.length || saving || confirm.open) return;
    // Keep the exact snapshot the user reviewed, including for "clear all".
    pending = rows.map(row => row.id);
    $("logConfirmTitle").textContent = clearAll ? "清空重下清单？" : "删除清单记录？";
    $("logTarget").textContent = clearAll ? "本次只删除当前清单中的 " + rows.length + " 条记录。新增记录会保留。" :
      rows.length === 1 ? rows[0].file : "已选中 " + rows.length + " 条记录。";
    remove.textContent = "确认删除 " + pending.length + " 条";
    confirm.showModal();
  }

  function render(rows) {
    if (!Array.isArray(rows)) throw new Error("未收到完整清单");
    const ids = new Set(rows.map(r => r.id));
    const editable = rows.length && ids.size === rows.length &&
      rows.every(row => Number.isSafeInteger(row.id) && row.id > 0);
    codes = [...new Set(rows.map(r => r.code).filter(Boolean))];
    entries = [];
    $("logSummary").textContent = rows.length ? "共 " + rows.length + " 条记录，" + codes.length + " 个番号。" :
      "还没有损坏视频删除记录。";
    $("logTools").hidden = !editable;
    $("logHint").textContent = !rows.length ? "" : editable ? "仅删除清单记录，视频不受影响。" :
      "当前服务未提供有效的记录 ID，请更新服务后再删除。";
    list.replaceChildren(...rows.map(row => {
      const item = el("article"), detail = el("div"), header = el("div","","row");
      const code = el("strong",row.code);
      const date = new Date(row.deletedAt).toLocaleString("zh-CN",{hour12:false});
      if (editable) {
        const box = el("input"), label = el("label"), button = el("button","删除记录","danger");
        box.type = "checkbox";
        box.id = label.htmlFor = "log-record-" + row.id;
        box.setAttribute("aria-label","选择 " + row.file);
        box.onchange = selection;
        button.title = "从清单删除 " + row.file;
        button.onclick = () => ask([row]);
        label.append(code);
        header.append(label);
        item.append(box,detail,button);
        entries.push({ box, row });
      } else {
        header.append(code);
        item.append(detail);
      }
      header.append(el("small",date));
      detail.append(header,el("div",row.file),el("small",size(row.bytes) + " · " + row.reason));
      return item;
    }));
    selection();
    feedback();
    copy.textContent = "复制全部番号";
    copy.disabled = !codes.length;
  }

  async function read() {
    const {deleted} = await api(endpoint + "?history=1", {signal:AbortSignal.timeout(30000)});
    render(deleted);
  }

  all.onchange = () => {
    for (const {box} of entries) box.checked = all.checked;
    selection();
  };
  selected.onclick = () => ask(entries.filter(e => e.box.checked).map(e => e.row));
  clear.onclick = () => ask(entries.map(e => e.row),true);
  cancel.onclick = () => confirm.close();
  confirm.oncancel = event => { if (saving) event.preventDefault(); };
  remove.onclick = async () => {
    if (saving || !confirm.open || !pending.length) return;
    saving = remove.disabled = cancel.disabled = true;
    remove.textContent = "正在删除 " + pending.length + " 条…";
    try {
      const {removed,deleted} = await api(endpoint + "/remove-history", {
        method:"POST", body:{ids:pending,confirm:true}, signal:AbortSignal.timeout(20000)
      });
      render(deleted);
      feedback((removed === pending.length ? "" : "清单已变化，") + "已删除 " + removed + " 条记录。");
    } catch (error) {
      // A lost response may follow a successful commit. Never replay a write.
      try {
        await read();
        feedback(error.message + "。已重新读取清单。",true);
      } catch {
        log.close();
        message("无法确认删除结果，请重新打开重下清单核对。");
      }
    } finally {
      pending = [];
      saving = remove.disabled = cancel.disabled = false;
      confirm.close();
    }
  };
  copy.onclick = async () => {
    const current = codes;
    copy.disabled = true;
    try {
      await navigator.clipboard.writeText(current.join("\n"));
      if (codes === current) copy.textContent = "已复制 " + current.length + " 个番号";
    } catch {
      if (codes === current) feedback("自动复制失败，请手动复制\n" + current.join("\n"));
    } finally {
      if (codes === current) copy.disabled = false;
    }
  };

  return async function showLog() {
    if (loading || saving || log.open) return;
    loading = true;
    const opener = $("redownload");
    opener.disabled = true;
    opener.textContent = "读取清单中…";
    try {
      await read();
      log.showModal();
      list.scrollTop = 0;
    } catch (error) { message(error.name==="TimeoutError" ? "重下清单读取超时，可稍后重新打开。" : error.message); }
    finally {
      loading = opener.disabled = false;
      opener.textContent = "重下清单";
    }
  };
}
