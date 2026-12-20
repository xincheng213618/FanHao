const statusLabels = {
  pending: "已在下载队列", downloading: "正在下载", downloaded: "已下载，尚未在本地库找到",
  failed: "已有失败记录，可在列表中单条重试", unknown: "下载器中已有此记录"
};

export function createDownloadIntake({ request, showWork, notify, refresh, isAllowed, playbackUrl }) {
  const dialog = document.querySelector("#intake");
  const input = dialog.querySelector("#share");
  const form = dialog.querySelector("form");
  const confirm = dialog.querySelector("#confirm");
  const preview = dialog.querySelector("#preview");
  const cancel = dialog.querySelector("#cancel");
  const dismiss = dialog.querySelector("#dismiss");
  const hint = dialog.querySelector("#hint");
  let inspection = null;
  let target = null;
  let sending = false;

  function reset() {
    inspection?.abort();
    inspection = null;
    target = null;
    preview.textContent = "";
    preview.hidden = true;
    hint.hidden = false;
    confirm.textContent = "检查链接";
    confirm.disabled = false;
  }

  function show(message, error = false) {
    preview.hidden = false;
    hint.hidden = true;
    preview.classList.toggle("error", error);
    preview.textContent = message;
  }

  function describe(item) {
    if (item.localId) {
      show(`本地库已有作品 ${item.id}，无需重复下载。`);
      confirm.textContent = "直接播放";
    } else if (item.existing) {
      show(`作品 ${item.id}\n${statusLabels[item.existing.status] || "已有记录"}，不会重复添加。`);
      confirm.textContent = "查看记录";
    } else if (item.kind === "author") {
      show(`作者主页 · ${item.id}\n将设为下载器当前主页，快速采集最多 50 条作品。新作品按现有下载策略处理。`);
      confirm.textContent = "确认采集主页";
    } else {
      show(`${item.kind === "note" ? "图文" : "作品"} · ${item.id}\n下载完成并同步后加入本地「我的喜欢」。不会在抖音上点赞。`);
      confirm.textContent = "下载到我的喜欢";
    }
  }

  async function inspect() {
    if (inspection || !input.value.trim()) {
      if (!inspection) show("请粘贴一条抖音链接或作品 ID", true);
      return;
    }
    const controller = inspection = new AbortController();
    confirm.disabled = true;
    confirm.textContent = "检查中…";
    try {
      const item = await request("inspect", { body: { text: input.value.trim() }, signal: controller.signal });
      if (controller !== inspection || !dialog.open) return;
      target = item;
      describe(item);
    } catch (error) {
      if (controller !== inspection || !dialog.open) return;
      show(error.message, true);
      confirm.textContent = "重新检查";
    } finally {
      if (controller === inspection) {
        inspection = null;
        confirm.disabled = false;
      }
    }
  }

  function busy(value) {
    sending = value;
    input.readOnly = value;
    confirm.disabled = cancel.disabled = dismiss.disabled = value;
    form.setAttribute("aria-busy", String(value));
  }

  async function submit(item) {
    if (item.localId) {
      dialog.close();
      location.assign(playbackUrl(item.localId));
      return;
    }
    if (item.existing) {
      dialog.close();
      showWork(item.id);
      return;
    }
    busy(true);
    confirm.textContent = "正在提交…";
    try {
      const result = await request("submit", { body: {
        kind: item.kind, url: item.url, ...(item.kind === "author" ? {} : { destination: "local-likes" })
      } });
      if (!dialog.open || !isAllowed()) return;
      if (result.existing || result.localId) {
        target = result;
        describe(result);
        return;
      }
      dialog.close();
      if (item.kind === "author") {
        const state = result.duplicate ? "已存在" : result.queued ? "已排队" : "已提交";
        notify(`主页采集任务 #${result.jobId} ${state}，可在任务日志查看进度。`);
        refresh();
      } else {
        notify(result.inserted ? "已交给下载器。下载完成并同步后，可在本地播放。" : "下载器已有此记录。");
        showWork(item.id);
      }
    } catch (error) {
      if (!dialog.open) return;
      reset();
      show(error.message, true);
    } finally {
      busy(false);
    }
  }

  function open() {
    if (dialog.open || !isAllowed() || sending) return;
    reset();
    input.value = "";
    dialog.showModal();
    input.focus();
  }

  input.addEventListener("input", reset);
  dialog.addEventListener("cancel", event => { if (sending) event.preventDefault(); });
  for (const button of [dismiss, cancel]) button.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    reset();
    input.value = "";
    if (location.hash === "#add") history.replaceState(null, "", location.pathname + location.search);
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (sending || inspection || !isAllowed()) return;
    if (!target) inspect();
    else submit(target);
  });
  return { open, close: () => dialog.close() };
}
