const STORAGE_KEY = "fanhao.ltx.filterViews";
export const filterViewKeys = ["q", "actor", "status", "local", "subtitle", "jasna", "sort", "order"];

export function filterViewUrl(params, keys = filterViewKeys) {
  const url = new URL(location.href);
  for (const key of keys) {
    if (params.has(key)) url.searchParams.set(key, params.get(key));
    else url.searchParams.delete(key);
  }
  return url;
}

export function writeFilterViewUrl(params, mode = "push") {
  const url = filterViewUrl(params);
  if (url.href === location.href) return;
  if (mode === "replace") history.replaceState(history.state, "", url);
  else history.pushState(history.state, "", url);
}

function readSavedViews() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const saved = JSON.parse(raw || "[]");
    const views = Array.isArray(saved) ? saved.filter((item) => typeof item?.name === "string" && typeof item.params === "string") : [];
    return { raw, views };
  } catch {
    return null;
  }
}

export function installFilterViews({ getParams, applyParams, getLinkParams = getParams }) {
  const dialog = document.getElementById("filterViews");
  const form = document.getElementById("saveFilterView");
  const nameInput = document.getElementById("filterViewName");
  const list = document.getElementById("savedFilterViews");
  const empty = document.getElementById("filterViewsEmpty");
  const linkInput = document.getElementById("filterViewLink");
  const status = document.getElementById("filterViewsStatus");
  let { raw: storedValue, views } = readSavedViews() ?? { views: [] };
  let copyVersion = 0;

  function activate(params) {
    applyParams(new URLSearchParams(params));
    dialog.close();
  }

  function persist(message) {
    try {
      const raw = JSON.stringify(views);
      localStorage.setItem(STORAGE_KEY, raw);
      storedValue = raw;
      status.textContent = message;
    } catch {
      status.textContent = "浏览器存储不可用，这次更改仅在当前页面生效。";
    }
  }

  function refreshSavedViews() {
    const saved = readSavedViews();
    // Keep session-only edits when their underlying stored list has not changed.
    if (!saved || saved.raw === storedValue) return false;
    storedValue = saved.raw;
    views = saved.views;
    return true;
  }

  function findCurrentView(name, params) {
    copyVersion++;
    refreshSavedViews();
    const index = views.findIndex((view) => view.name === name && view.params === params);
    if (index < 0) {
      status.textContent = "此视图已更改，请重新选择。";
      render();
      nameInput.focus();
    }
    return index;
  }

  function render() {
    const selected = getParams().toString();
    list.replaceChildren(...views.map(({ name, params }) => {
      const row = document.createElement("li");
      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "fanhao-pill";
      apply.textContent = name;
      if (params === selected) apply.setAttribute("aria-current", "true");
      apply.addEventListener("click", () => {
        if (findCurrentView(name, params) >= 0) activate(params);
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "fanhao-pill";
      remove.textContent = "删除";
      remove.setAttribute("aria-label", `删除 ${name}`);
      remove.addEventListener("click", () => {
        const index = findCurrentView(name, params);
        if (index < 0) return;
        views.splice(index, 1);
        persist(`已删除「${name}」。`);
        render();
        (list.children[Math.min(index, list.children.length - 1)]?.firstElementChild || nameInput).focus();
      });
      row.append(apply, remove);
      return row;
    }));
    empty.hidden = views.length > 0;
  }

  document.getElementById("openFilterViews").addEventListener("click", () => {
    copyVersion++;
    nameInput.value = "";
    status.textContent = "";
    linkInput.hidden = true;
    refreshSavedViews();
    render();
    dialog.showModal();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    const previousViews = views;
    if (!refreshSavedViews() || !dialog.open) return;
    const focused = document.activeElement;
    const rowIndex = Array.from(list.children).indexOf(focused?.parentElement);
    const previousView = previousViews[rowIndex];
    const focusedRemove = list.children[rowIndex]?.lastElementChild === focused;
    render();
    if (!previousView) return;
    const index = views.findIndex(({ name, params }) => name === previousView.name && params === previousView.params);
    const nextControl = index >= 0 ? list.children[index].children[focusedRemove ? 1 : 0]
      : list.children[Math.min(rowIndex, list.children.length - 1)]?.firstElementChild;
    (nextControl || nameInput).focus();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    copyVersion++;
    const name = nameInput.value.trim();
    if (!name) {
      status.textContent = "请填写视图名称。";
      nameInput.focus();
      return;
    }
    refreshSavedViews();
    const existing = views.some((item) => item.name === name);
    views = [{ name, params: getParams().toString() }, ...views.filter((item) => item.name !== name)];
    persist(existing ? `已更新「${name}」。` : `已保存「${name}」。`);
    nameInput.value = "";
    render();
  });
  document.getElementById("resetFilterView").addEventListener("click", () => {
    const defaults = getParams();
    for (const key of filterViewKeys) defaults.delete(key);
    activate(defaults);
  });
  document.getElementById("copyFilterView").addEventListener("click", async () => {
    const version = ++copyVersion;
    const focused = document.activeElement;
    const isCurrent = () => dialog.open && version === copyVersion && document.activeElement === focused;
    const url = new URL(location.pathname, location.origin);
    url.search = getLinkParams().toString();
    try {
      await navigator.clipboard.writeText(url.href);
      if (!isCurrent()) return;
      linkInput.hidden = true;
      status.textContent = "已复制当前筛选链接。";
    } catch {
      if (!isCurrent()) return;
      linkInput.value = url.href;
      linkInput.hidden = false;
      linkInput.focus();
      linkInput.select();
      status.textContent = "链接已选中，可直接复制。";
    }
  });
}
