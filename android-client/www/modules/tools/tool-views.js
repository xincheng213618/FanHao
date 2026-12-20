export function createToolViews(context) {
  const cancelHint = "撤销电脑上正在倒计时的关机或重启";
  const shutdownHint = "60 秒后关机，倒计时内可取消";
  const {
    els,
    setActiveBottom,
    openSettings = () => {},
    getActiveUrl = () => "",
    getTargetHost,
    captureAccountOwner,
    isAccountOwnerCurrent,
    now = Date.now,
    timers = window,
    getComputerControlStatus = async () => ({ actions: [] }),
    confirmAction = async ({ message }) => window.confirm(message || "确认继续吗？"),
    sendComputerAction
  } = context;
  let computerControlView = null;
  let computerControlBusy = false;

  function renderTools(isActive = () => true) {
    deactivate();
    setActiveBottom("tools");
    els.viewKicker.textContent = "个人中心";
    els.viewTitle.textContent = "我的";
    els.viewMeta.textContent = "";
    els.viewContent.className = "content-list tools-native-page";
    els.viewContent.replaceChildren(
      createProfileHeader(),
      createSettingsSection(),
      createComputerControlSection(isActive)
    );
    void refreshComputerControlAccess();
  }

  function deactivate() {
    if (!computerControlView) return;
    clearTimers(computerControlView);
    computerControlView = null;
  }

  function clearTimers(view) {
    if (view.tick != null) timers.clearTimeout(view.tick);
    if (view.check != null) timers.clearTimeout(view.check);
    view.tick = view.check = null;
    view.receipt = null;
  }

  function createComputerControlSection(isActive) {
    const section = document.createElement("section");
    section.className = "tools-native-section computer-control-section";
    section.hidden = true;
    const head = document.createElement("div");
    head.className = "tools-section-head";
    const title = document.createElement("strong");
    title.textContent = "电脑控制";
    const meta = document.createElement("span");
    head.append(title, meta);

    const list = document.createElement("div");
    list.className = "tools-native-list";
    computerControlView = { section, list, meta, isActive, accessRequest: 0 };
    section.append(head, list);
    return section;
  }

  async function refreshComputerControlAccess() {
    const view = computerControlView;
    if (!view?.section.isConnected) return;
    clearTimers(view);
    const request = ++view.accessRequest;
    view.sourceUrl = getActiveUrl();
    view.shutdown = null;
    view.cancel = null;
    view.deadline = 0;
    view.section.hidden = true;
    view.list.replaceChildren();
    try {
      view.account = captureAccountOwner(view.sourceUrl);
      const host = getTargetHost(view.sourceUrl);
      if (!host || !view.isActive()) return;
      // This uncached GET uses the same administrator check as POST.
      const status = await getComputerControlStatus(view.sourceUrl);
      if (!isComputerControlViewActive(view, request) || status?.ok !== true || !Array.isArray(status.actions)) return;
      const supported = new Set(status.actions.map(action => action?.id));
      const delayed = ["win32", "linux"].includes(status.platform) && supported.has("cancel");
      view.meta.textContent = host;
      function addAction(id, title, detail, confirmation) {
        if (!supported.has(id)) return;
        const button = createNativeRow({
          icon: id, title, detail,
          onOpen: trigger => { void requestComputerAction(view, request, trigger, id, confirmation); }
        });
        button.dataset.action = id;
        button.removeAttribute("aria-label");
        button.querySelector("small").setAttribute("aria-live", "polite");
        view.list.append(button);
        return button;
      }
      addAction("sleep", "休眠电脑", "保留当前工作，稍后可唤醒电脑", {
        title: "让电脑休眠？",
        message: `将让 ${host} 进入休眠。休眠后手机会暂时无法连接。`,
        confirmLabel: "立即休眠"
      });
      if (delayed || status.platform === "darwin") {
        const delay = delayed ? "60 秒后" : "立即";
        const shutdown = addAction("shutdown", "关闭电脑", delayed ? shutdownHint : "立即关机，无法撤销", {
          title: `${delay}关机？`,
          message: `${host} 将${delay}关机。未保存的工作可能丢失，${delayed ? "倒计时内可在此取消。" : "操作无法撤销。"}`,
          confirmLabel: `${delay}关机`,
          danger: true
        });
        if (delayed && shutdown) view.shutdown = shutdown.querySelector("small");
      }
      view.cancel = addAction("cancel", "取消关机或重启", cancelHint, {
        title: "撤销关机或重启？",
        message: `将取消 ${host} 上正在倒计时的关机或重启，包括从其他设备发起的计划。`,
        confirmLabel: "确认撤销"
      })?.querySelector("small");
      if (!view.list.children.length) return;
      // A fresh entry can recover a recent countdown from the host's last dispatch.
      const last = status.lastDispatch;
      if (view.shutdown && last?.action === "shutdown" && ["queued", "dispatched", "completed"].includes(last.status)) {
        const start = Date.parse(last.queuedAt);
        if (start <= now() && start + 60000 > now()) {
          startCountdown(view, request, start);
          if (last.status !== "completed") checkDispatch(view, request, view.shutdown, last);
        }
      }
      syncControlButtons();
      view.section.hidden = false;
    } catch {
      // Unknown, offline and forbidden connections never expose host controls.
    }
  }

  async function requestComputerAction(view, request, button, action, confirmation) {
    if (computerControlBusy || button.disabled || !button.isConnected || !isComputerControlViewActive(view, request)) return;
    const sourceUrl = view.sourceUrl;
    const detail = button.querySelector("small");
    computerControlBusy = true;
    syncControlButtons();
    try {
      if (!await confirmAction(confirmation)) return;
      if (!isComputerControlViewActive(view, request) || !button.isConnected) return;
      if (view.check != null) timers.clearTimeout(view.check);
      view.receipt = null;
      if (action === "shutdown" && view.cancel) view.cancel.textContent = cancelHint;
      detail.textContent = "正在发送指令…";
      const startedAt = now();
      const result = await sendComputerAction(sourceUrl, action, view.account);
      if (!isComputerControlViewActive(view, request)) return;
      if (result?.ok !== true || result.action !== action || !Number.isFinite(Date.parse(result.queuedAt))) {
        throw new Error("未收到匹配的指令回执");
      }
      if (action === "sleep") detail.textContent = "休眠指令已排队";
      else {
        if (action === "shutdown" && view.shutdown) startCountdown(view, request, startedAt);
        else detail.textContent = action === "cancel" ? "取消指令已排队，等待电脑确认" : "关机指令已排队";
        checkDispatch(view, request, detail, result);
      }
    } catch (error) {
      if (isComputerControlViewActive(view, request)) {
        detail.textContent = `指令未确认，请检查电脑。${error?.message || ""}`;
      }
    } finally {
      computerControlBusy = false;
      syncControlButtons();
    }
  }

  function startCountdown(view, request, start) {
    view.deadline = start + 60000;
    view.shutdown.setAttribute("aria-live", "off");
    function tick() {
      if (!isComputerControlViewActive(view, request) || !view.deadline) return;
      const left = Math.ceil((view.deadline - now()) / 1000);
      if (left <= 0) {
        stopCountdown(view, "预计时间已到，请以电脑实际状态为准");
        return;
      }
      view.shutdown.textContent = `关机指令已接收，预计剩余 ${left} 秒`;
      view.tick = timers.setTimeout(tick, 1000);
    }
    tick();
    syncControlButtons();
  }

  function stopCountdown(view, message) {
    if (!view.shutdown) return;
    if (view.tick != null) timers.clearTimeout(view.tick);
    view.deadline = 0;
    view.shutdown.setAttribute("aria-live", "polite");
    view.shutdown.textContent = message;
    syncControlButtons();
  }

  // A 202 only acknowledges queuing. Read status without ever replaying the POST.
  function checkDispatch(view, request, detail, receipt, attempt = 0) {
    view.receipt = receipt;
    const active = () => isComputerControlViewActive(view, request) && view.receipt === receipt;
    view.check = timers.setTimeout(async () => {
      if (!active()) return;
      let status;
      try { status = await getComputerControlStatus(view.sourceUrl); } catch {}
      if (!active()) return;
      const last = status?.lastDispatch;
      const cancel = receipt.action === "cancel";
      const matched = status?.ok === true && last?.action === receipt.action && last.queuedAt === receipt.queuedAt;
      if (matched && ["queued", "dispatched"].includes(last.status) && attempt < 2) {
        return checkDispatch(view, request, detail, receipt, attempt + 1);
      }
      view.receipt = null;
      if (matched && last.status === "failed") {
        const message = cancel ? "取消失败，请立即检查电脑" : "关机指令执行失败，请检查电脑";
        if (!cancel && view.shutdown) stopCountdown(view, message);
        else detail.textContent = message;
      } else if (cancel && matched && last.status === "completed") {
        stopCountdown(view, shutdownHint);
        detail.textContent = "电脑已确认取消指令";
      } else if (cancel) detail.textContent = "取消结果未确认，请立即检查电脑";
      syncControlButtons();
    }, 1000);
  }

  function isComputerControlViewActive(view, request) {
    return view === computerControlView && view.section.isConnected && view.isActive()
      && view.sourceUrl === getActiveUrl() && view.accessRequest === request && isAccountOwnerCurrent(view.account);
  }

  function syncControlButtons() {
    const view = computerControlView;
    if (!view || !isComputerControlViewActive(view, view.accessRequest)) return;
    const busy = computerControlBusy || view.receipt?.action === "cancel";
    for (const button of view.list.children) {
      button.disabled = busy || (view.deadline > 0 && button.dataset.action !== "cancel");
      button.setAttribute("aria-busy", String(busy));
    }
  }

  function createProfileHeader() {
    const header = document.createElement("header");
    header.className = "tools-profile-header";
    const title = document.createElement("strong");
    title.textContent = "我的";
    header.append(title);
    return header;
  }

  function createSettingsSection() {
    const section = document.createElement("section");
    section.className = "tools-native-section tools-settings-section";
    const list = document.createElement("div");
    list.className = "tools-native-list";
    list.append(
      createNativeRow({
        icon: "account",
        title: "用户中心",
        detail: "登录注册、个人资料与邀请码管理",
        onOpen: (trigger) => openSettings({ section: "account", trigger })
      }),
      createNativeRow({
        icon: "settings",
        title: "设置",
        detail: "服务地址、主题与应用更新",
        onOpen: (trigger) => openSettings({ trigger })
      }),
      createNativeRow({
        icon: "storage",
        title: "存储与缓存",
        detail: "手机缓存、漫画原图与阅读缓存",
        onOpen: (trigger) => openSettings({ section: "storage", trigger })
      })
    );
    section.append(list);
    return section;
  }

  function createNativeRow(item) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tool-native-row";
    button.setAttribute("aria-label", `打开${item.title}`);
    button.addEventListener("click", () => item.onOpen(button));

    const icon = document.createElement("span");
    icon.className = `tool-native-icon is-${item.icon || "tool"}`;
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = nativeRowIcon(item.icon);

    const body = document.createElement("span");
    body.className = "tool-native-copy";
    const title = document.createElement("strong");
    title.textContent = item.title;
    const detail = document.createElement("small");
    detail.textContent = item.detail;
    body.append(title, detail);

    const action = document.createElement("span");
    action.className = "tool-native-chevron";
    action.setAttribute("aria-hidden", "true");
    action.textContent = "›";

    button.append(icon, body, action);
    return button;
  }

  function nativeRowIcon(icon) {
    const icons = {
      account: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/></svg>',
      settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19 13.5v-3l-2-.7-.6-1.4.9-1.9-2.1-2.1-1.9.9-1.4-.6-.7-2h-3l-.7 2-1.4.6-1.9-.9-2.1 2.1.9 1.9-.6 1.4-2 .7v3l2 .7.6 1.4-.9 1.9 2.1 2.1 1.9-.9 1.4.6.7 2h3l.7-2 1.4-.6 1.9.9 2.1-2.1-.9-1.9.6-1.4z"/></svg>',
      storage: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6m-15 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/></svg>',
      sleep: '<svg viewBox="0 0 24 24"><path d="M20 15.2A8 8 0 0 1 8.8 4a8 8 0 1 0 11.2 11.2z"/></svg>',
      shutdown: '<svg viewBox="0 0 24 24"><path d="M12 3v9M6.3 5.9a8.5 8.5 0 1 0 11.4 0"/></svg>',
      cancel: '<svg viewBox="0 0 24 24"><path d="M8 4 3 9l5 5M3 9h12a6 6 0 0 1 0 12h-3"/></svg>'
    };
    return icons[icon] || icons.settings;
  }

  return {
    renderTools,
    deactivate,
    refreshComputerControlAccess
  };
}
