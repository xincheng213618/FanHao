import { button, element, goTo } from "./guide-controls.js";

// A single article works with native selection, find-in-page and scrolling.
// Large screens get a contextual index, small screens use the same controls
// as a compact strip and an expandable outline.
export function guideContents(result, sections) {
  const nav = element("nav", "guide-contents");
  nav.setAttribute("aria-label", "导读目录");
  const list = element("div", "guide-contents-list");
  const toggle = button("☰", () => expand(!nav.classList.contains("is-open")), "guide-menu");
  const compact = matchMedia("(max-width: 900px)");
  function expand(open) {
    nav.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "收起目录" : "展开目录");
    if (open) list.scrollTop = 0;
  }
  function close() {
    if (!nav.classList.contains("is-open")) return;
    expand(false);
    toggle.focus({ preventScroll: true });
  }
  expand(false);
  nav.append(element("div", "guide-contents-title", "本页目录"), list, toggle);
  nav.addEventListener("keydown", e => {
    if (e.key === "Escape") close();
  });
  nav.addEventListener("focusout", e => {
    if (e.relatedTarget && !nav.contains(e.relatedTarget)) expand(false);
  });
  const rows = [];
  const anchors = new Map();
  let destination;
  function jump(key) {
    const open = anchors.get(key);
    if (!open) return;
    expand(false);
    open();
    // Short sections near the end can't always align with the top edge.
    // Keep a requested section selected until the reader scrolls away.
    destination = { key, y: window.scrollY };
    update();
  }
  function select(key) {
    history.replaceState(history.state, "", "#" + key);
    jump(key);
  }
  for (const [i, section] of sections.entries()) {
    const { node, name, short, label, count } = section;
    const group = element("div", "guide-contents-group");
    anchors.set(section.key, () => {
      section.prepare?.();
      goTo(node);
    });
    const top = button("", () => select(section.key), "guide-section-link");
    top.setAttribute("aria-label", label);
    top.append(element("span", "guide-section-n", String(i + 1).padStart(2, "0")),
      element("span", "guide-section-title", name), element("span", "guide-short", short));
    if (count) top.append(element("small", "", String(count)));
    if (label === "人物") top.classList.add("guide-people-tab");
    group.append(top);
    const children = [];
    for (const item of section.links || []) {
      const key = section.key + "/" + (children.length + 1);
      anchors.set(key, item.select);
      const link = button(item.title, () => select(key), "guide-section-child");
      link.setAttribute("aria-label", "跳到" + item.title);
      group.append(link);
      children.push({ key, link, item });
    }
    rows.push({ key: section.key, top, node, children });
    list.append(group);
  }
  result.prepend(nav);

  const lifetime = new AbortController();
  let frame = 0;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  function update() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (!nav.isConnected) {
      lifetime.abort();
      observer?.disconnect();
      return;
    }
    const line = nav.getBoundingClientRect().top + (compact.matches ? 68 : 18);
    const last = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    if (destination && Math.abs(window.scrollY - destination.y) > 1) destination = null;
    const requested = destination && rows.find(row => row.key === destination.key.split("/")[0]);
    const active = requested || (last ? rows.at(-1) : rows.findLast(row => row.node.getBoundingClientRect().top <= line)) || rows[0];
    let highlighted;
    for (const row of rows) {
      if (row.top.getAttribute("aria-pressed") !== String(row === active)) {
        row.top.setAttribute("aria-pressed", String(row === active));
        row.top.parentNode.classList.toggle("is-current", row === active);
      }
      if (row !== active) continue;
      const current = requested ? row.children.find(child => child.key === destination.key) : row.children.findLast(({ item }) => {
        const child = item.node();
        return child?.getClientRects().length && child.getBoundingClientRect().top <= line;
      });
      for (const child of row.children) child.link.classList.toggle("is-current", child === current);
      highlighted = current?.link || row.top;
    }
    if (!compact.matches && highlighted && !list.matches(":hover, :focus-within")) {
      const y = highlighted.offsetTop;
      if (y < list.scrollTop || y + highlighted.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = Math.max(0, y - list.clientHeight / 3);
      }
    }
  }
  const { signal } = lifetime;
  window.addEventListener("scroll", schedule, { signal, passive: true });
  window.addEventListener("resize", schedule, { signal, passive: true });
  document.addEventListener("pointerdown", e => {
    if (nav.classList.contains("is-open") && !nav.contains(e.target)) expand(false);
  }, { signal });
  compact.addEventListener("change", () => { expand(false); schedule(); }, { signal });
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
  observer?.observe(nav);
  observer?.observe(result);
  const follow = () => { if (nav.isConnected) jump(location.hash.slice(1)); };
  window.addEventListener("hashchange", follow, { signal });
  if (location.hash) requestAnimationFrame(follow);
  schedule();
}
