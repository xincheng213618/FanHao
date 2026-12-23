export function createToolViews(context) {
  const {
    els,
    setActiveBottom,
    openSettings = () => {},
    getActiveUrl = () => "",
    getTargetHost,
    captureAccountOwner,
    isAccountOwnerCurrent,
    getComputerControlStatus = async () => ({ actions: [] }),
    confirmAction = async ({ message }) => window.confirm(message || "确认继续吗？"),
    sendSleep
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
    computerControlView = null;
  }

  function createComputerControlSection(isActive) {
    const section = document.createElement("section");
    section.className = "tools-native-section computer-control-section";
    section.hidden = true;
    const head = document.createElement("div");
    head.className = "tools-section-head";
    const title = document.createElement("strong");
    title.textContent = "电脑控制";
    head.append(title);
    const list = document.createElement("div");
    list.className = "tools-native-list";
    const hint = document.createElement("small");
    hint.className = "computer-control-hint";
    hint.textContent = "要休眠多台电脑，请最后操作资料库主机。";
    computerControlView = { section, list, hint, isActive, accessRequest: 0 };
    section.append(head, list, hint);
    return section;
  }

  async function refreshComputerControlAccess() {
    const view = computerControlView;
    if (!view?.section.isConnected) return;
    const request = ++view.accessRequest;
    view.sourceUrl = getActiveUrl();
    view.section.hidden = true;
    view.list.replaceChildren();
    try {
      view.account = captureAccountOwner(view.sourceUrl);
      const host = getTargetHost(view.sourceUrl);
      if (!host || !view.isActive()) return;
      const status = await getComputerControlStatus(view.sourceUrl);
      if (!isComputerControlViewActive(view, request) || status?.ok !== true || !Array.isArray(status.actions)) return;
      const targets = [];
      const ids = new Set(["local"]);
      for (const target of Array.isArray(status.remoteSleepTargets) ? status.remoteSleepTargets : []) {
        if (typeof target?.id !== "string" || !/^[A-Z0-9][A-Z0-9-]{0,62}$/.test(target.id)
          || ids.has(target.id) || typeof target.label !== "string" || !target.label.trim()
          || typeof target.address !== "string" || !target.address.trim()) continue;
        ids.add(target.id);
        targets.push(target);
      }
      const local = status.actions.some(action => action?.id === "sleep");
      view.hint.hidden = !local || !targets.length;
      if (local) targets.push({ id: "local", label: "资料库主机", address: host });
      if (!targets.length) return;
      for (const target of targets) {
        const button = createNativeRow({
          icon: "computer", title: target.label, detail: target.address,
          onOpen: trigger => { void requestSleep(view, request, trigger, target); }
        });
        button.dataset.action = "sleep";
        button.dataset.target = target.id;
        button.setAttribute("aria-label", `休眠${target.label}，${target.address}`);
        const action = button.querySelector(".tool-native-chevron");
        action.className = "computer-sleep-action";
        action.textContent = "休眠";
        const feedback = document.createElement("span");
        feedback.className = "computer-sleep-status";
        feedback.setAttribute("role", "status");
        button.querySelector(".tool-native-copy").append(feedback);
        view.list.append(button);
      }
      syncControlButtons();
      view.section.hidden = false;
    } catch {
      // Unknown, offline and forbidden connections never expose host controls.
    }
  }

  async function requestSleep(view, request, button, target) {
    if (computerControlBusy || button.disabled || !button.isConnected || !isComputerControlViewActive(view, request)) return;
    const local = target.id === "local";
    const feedback = button.querySelector(".computer-sleep-status");
    computerControlBusy = true;
    syncControlButtons();
    try {
      const confirmed = await confirmAction({
        title: `让${target.label}休眠？`,
        message: local
          ? `${target.address} 将进入休眠。手机会暂时无法连接资料库${view.hint.hidden ? "" : "，也无法再控制其他电脑"}。`
          : `${target.address}（${target.id}）将进入休眠，远程桌面会断开。资料库主机仍可使用。`,
        confirmLabel: "立即休眠"
      });
      if (!confirmed || !isComputerControlViewActive(view, request) || !button.isConnected) return;
      feedback.classList.remove("error");
      feedback.textContent = "正在发送休眠指令…";
      const result = await sendSleep(view.sourceUrl, target.id, view.account);
      if (!isComputerControlViewActive(view, request)) return;
      const matches = local ? !result?.targetId && Number.isFinite(Date.parse(result?.queuedAt))
        : result?.targetId === target.id && Number.isFinite(Date.parse(result.sentAt));
      if (!matches || result.ok !== true || result.action !== "sleep") throw new Error("未收到匹配的回执");
      feedback.textContent = local ? "休眠指令已排队" : "已发送休眠指令";
    } catch (error) {
      if (!isComputerControlViewActive(view, request)) return;
      feedback.classList.add("error");
      feedback.textContent = `休眠未确认。${error?.message || "请检查电脑状态"}`;
    } finally {
      computerControlBusy = false;
      syncControlButtons();
    }
  }

  function isComputerControlViewActive(view, request) {
    return view === computerControlView && view.section.isConnected && view.isActive()
      && view.sourceUrl === getActiveUrl() && view.accessRequest === request && isAccountOwnerCurrent(view.account);
  }

  function syncControlButtons() {
    const view = computerControlView;
    if (!view || !isComputerControlViewActive(view, view.accessRequest)) return;
    for (const button of view.list.children) {
      button.disabled = computerControlBusy;
      button.setAttribute("aria-busy", String(computerControlBusy));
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
        onOpen: (trigger) => openSettings({ section: "settings", trigger })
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
      computer: '<svg viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M12 17v4M8 21h8"/></svg>'
    };
    return icons[icon] || icons.settings;
  }

  return {
    renderTools,
    deactivate,
    refreshComputerControlAccess
  };
}
