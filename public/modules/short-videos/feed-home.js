import { canManageWebLibrary } from "../../platform/accounts/session-context.js";
import { createIcon } from "./icons.js?v=20260824-local-file-actions-01";
import { createFeedEntry } from "./feed-entry.js";
import { observeCatalogImports } from "./catalog-updates.js";

const sources = {
  recommended: "star", liked: "heart", history: "timer", all: "images", following: "plusBadge", authors: "person"
};

function element(tag, className, text = "") {
  const el = document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
}

function icon(name) {
  const el = ["person", "timer", "shuffle"].includes(name)
    ? element("span", `short-video-icon feed-icon-${name}`) : createIcon(name);
  el.setAttribute("aria-hidden", "true");
  return el;
}

function action(name, text, symbol, href) {
  const button = element(href ? "a" : "button", `feed-action feed-${name}`);
  if (href) {
    button.href = href;
    button.target = "_blank";
    button.rel = "noopener";
  } else {
    button.type = "button";
  }
  button.append(icon(symbol), element("span", "feed-action-label", text));
  return button;
}

// Retain the original tab, search, collection and filter controls so async
// updates never re-create an active native select or dismiss a search.
export function createFeedHome(view, discovery, options) {
  const { shell, sidebar, toolbar } = view;
  shell.classList.add("is-feed-home");
  const rail = element("aside", "feed-rail");
  const brand = element("div", "feed-brand");
  brand.append(icon("play"), document.createTextNode("短视频"));
  const tabs = toolbar.querySelector(".short-video-source-tabs");
  tabs.setAttribute("role", "navigation");
  tabs.setAttribute("aria-label", "短视频分类");
  for (const button of tabs.querySelectorAll("[data-source]")) {
    button.prepend(icon(sources[button.dataset.source]));
  }
  const tools = element("nav", "feed-tools");
  tools.setAttribute("aria-label", "短视频工具");
  const manage = action("manage", "下载管理", "download", "/short-videos/manage/downloads");
  tools.append(manage, ...discovery.querySelectorAll(".short-video-distribution-toggle"));
  const extra = element("div", "feed-extra");
  extra.id = "short-video-feed-extra";
  const more = action("more", "清单与管理", "more");
  more.setAttribute("aria-controls", extra.id);
  more.setAttribute("aria-expanded", "false");
  more.setAttribute("aria-label", "清单与管理");
  more.addEventListener("click", () => {
    const expanded = rail.classList.toggle("is-expanded");
    more.setAttribute("aria-expanded", String(expanded));
  });
  rail.append(brand, tabs, more, extra);
  sidebar.before(rail);
  extra.append(sidebar, tools);

  const heading = element("div", "feed-heading");
  const title = element("h1", "feed-title", tabs.querySelector(".active")?.textContent || "短视频");
  heading.append(title, toolbar.querySelector(".short-video-home-total"));
  const media = discovery.querySelector(".short-video-media-filter");
  if (media) toolbar.prepend(media, discovery.querySelector(".short-video-quality-filter"));
  toolbar.prepend(heading);

  const add = action("add", "添加下载", "download", "/short-videos/manage/downloads#add");
  const actions = element("div", "feed-actions");
  const top = element("div", "feed-top");
  actions.append(add);
  top.append(discovery.querySelector(".short-video-search"), actions);
  discovery.prepend(top);
  const notice = element("p", "feed-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  discovery.append(notice);
  let entry;
  let imports;
  if (media) {
    const refresh = action("refresh", "有新作品入库，刷新列表", "repeat");
    refresh.hidden = true;
    refresh.addEventListener("click", () => {
      if (options.current(refresh)) options.refresh();
    });
    toolbar.append(refresh);
    imports = observeCatalogImports(refresh);
    const start = action("start", "开始刷", "play");
    const shuffle = action("shuffle", "随机起播", "shuffle");
    start.dataset.feedEntry = "start";
    shuffle.dataset.feedEntry = "shuffle";
    shuffle.title = "从当前筛选结果随机选一条，随后按列表顺序播放";
    actions.append(shuffle, start);
    entry = createFeedEntry({
      ...options, start, shuffle,
      notify(message) { notice.textContent = message; notice.hidden = !message; }
    });
  }
  function update(data, disabled, selecting) {
    const admin = canManageWebLibrary();
    add.hidden = manage.hidden = !admin;
    tools.hidden = !admin && tools.children.length === 1;
    actions.hidden = selecting || (!admin && !entry);
    if (disabled || selecting) notice.hidden = true;
    entry?.update(data, disabled || selecting);
    imports?.update(!disabled && !selecting ? options.readAt() : 0);
  }
  function revealCurrent() {
    const active = tabs.querySelector(".active");
    if (active && tabs.scrollWidth > tabs.clientWidth) {
      tabs.scrollLeft = Math.max(0, active.getBoundingClientRect().left - tabs.getBoundingClientRect().left
        + (active.clientWidth - tabs.clientWidth) / 2);
    }
  }
  return { update, revealCurrent, cancel() { entry?.cancel(); imports?.dispose(); } };
}
