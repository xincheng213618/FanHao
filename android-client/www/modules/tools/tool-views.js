export function createToolViews(context) {
  const {
    els,
    setActiveBottom,
    openSettings = () => {},
    getActiveUrl = () => "",
    getComputerControlStatus = async () => ({ actions: [] }),
    confirmAction = async ({ message }) => window.confirm(message || "确认继续吗？"),
    sleepComputer = async () => { throw new Error("当前版本未连接电脑控制服务。"); }
  } = context;
  let computerControlView = null;
  let computerControlBusy = false;

  function renderTools() {
    setActiveBottom("tools");
    els.viewKicker.textContent = "个人中心";
    els.viewTitle.textContent = "我的";
    els.viewMeta.textContent = "";
    els.viewContent.className = "content-list tools-native-page";
    els.viewContent.replaceChildren(
      createProfileHeader(),
      createSettingsSection(),
      createComputerControlSection()
    );
    void refreshComputerControlAccess();
  }

  function createComputerControlSection() {
    const section = document.createElement("section");
    section.className = "tools-native-section computer-control-section";
    section.hidden = true;
    const head = document.createElement("div");
    head.className = "tools-section-head";
    const title = document.createElement("strong");
    title.textContent = "电脑控制";
    const meta = document.createElement("span");
    meta.textContent = "仅本机或局域网";
    head.append(title, meta);

    const list = document.createElement("div");
    list.className = "tools-native-list";
    computerControlView = { section, list, sourceUrl: getActiveUrl(), accessRequest: 0 };
    section.append(head, list);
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
      // This uncached GET uses the same server-side network/admin gate as POST.
      const status = await getComputerControlStatus(view.sourceUrl);
      if (!isComputerControlViewActive(view, request) || status?.ok !== true
        || !Array.isArray(status.actions) || !status.actions.some(action => action?.id === "sleep")) return;
      const button = createNativeRow({
        icon: "sleep",
        title: "休眠电脑",
        detail: "让运行 FanHao 的电脑进入休眠",
        onOpen: (trigger) => { void requestComputerSleep(view, request, trigger); }
      });
      button.querySelector("small").setAttribute("aria-live", "polite");
      view.list.append(button);
      setComputerControlBusy(computerControlBusy);
      view.section.hidden = false;
    } catch {
      // Unknown, offline and forbidden connections never expose host controls.
    }
  }

  async function requestComputerSleep(view, request, button) {
    if (computerControlBusy || !isComputerControlViewActive(view, request)) return;
    const sourceUrl = view.sourceUrl;
    const detail = button.querySelector("small");
    setComputerControlBusy(true);
    try {
      if (!await confirmAction({
        title: "让电脑休眠？",
        message: "将让当前连接的 FanHao 主机进入休眠。休眠后手机会暂时无法连接，确定继续吗？",
        confirmLabel: "立即休眠",
        danger: false
      })) return;
      if (!isComputerControlViewActive(view, request)) return;
      detail.textContent = "正在发送休眠指令…";
      const result = await sleepComputer(sourceUrl);
      if (isComputerControlViewActive(view, request)) {
        detail.textContent = result?.message || "休眠指令已发送，电脑即将进入休眠";
      }
    } catch (error) {
      if (isComputerControlViewActive(view, request)) {
        detail.textContent = `休眠失败：${error?.message || "请确认手机与电脑在同一局域网"}`;
      }
    } finally {
      setComputerControlBusy(false);
    }
  }

  function isComputerControlViewActive(view, request) {
    return view === computerControlView && view.section.isConnected
      && view.sourceUrl === getActiveUrl() && view.accessRequest === request;
  }

  function setComputerControlBusy(busy) {
    computerControlBusy = busy;
    const view = computerControlView;
    if (!view || !isComputerControlViewActive(view, view.accessRequest)) return;
    for (const button of view.list.children) {
      button.disabled = busy;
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
      sleep: '<svg viewBox="0 0 24 24"><path d="M20 15.2A8 8 0 0 1 8.8 4a8 8 0 1 0 11.2 11.2z"/></svg>'
    };
    return icons[icon] || icons.settings;
  }

  return {
    renderTools,
    refreshComputerControlAccess
  };
}
