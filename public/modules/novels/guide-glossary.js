import { button, element, goTo, groupRecords, searchField } from "./guide-controls.js";

const array = list => Array.isArray(list) ? list : [];
const keywords = row => [...new Set([row.topic, ...array(row.keywords)])].filter(s => typeof s === "string" && s.trim());
const quotes = row => row.sources?.length ? row.sources : row.evidence ? [row] : [];

// Write only public setting descriptions, never the source snippets, machine
// paths or other fields of the book. Keywords in Chinese are not word-bounded.
// https://docs.sillytavern.app/usage/core-concepts/worldinfo/
export function worldBookJson(rows) {
  const entries = {};
  let uid = 0;
  for (const item of rows) {
    const key = keywords(item).filter(s => !s.startsWith("/") && !/[{}\r\n]/u.test(s));
    if (!key.length || !item.text) continue;
    const comment = item.topic;
    const content = (item.text.includes(comment) ? item.text : "【" + comment + "】" + item.text)
      .replaceAll("{{", "｛｛").replaceAll("}}", "｝｝");
    entries[uid] = { uid, key, keysecondary: [], comment, content, constant: false, selective: true,
      selectiveLogic: 0, order: 100, position: 0, disable: false, addMemo: true, probability: 100,
      useProbability: true, matchWholeWords: false, caseSensitive: false, preventRecursion: true, excludeRecursion: true };
    uid++;
  }
  return { entries };
}

function download(rows, title) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(worldBookJson(rows), null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = (title || "作品").replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").slice(0, 80) + " - 世界书.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function renderGlossary({ guide, world, book, source, reference, linkPeople, events, heading }) {
  const entries = array(guide.world);
  const intro = element("section", "guide-overview");
  const links = [];
  world.replaceChildren();
  world.hidden = !entries.length;
  if (world.hidden) return { intro, links };
  const byId = new Map(entries.filter(row => row.id).map(row => [row.id, row]));
  const records = new Map();
  const categories = new Set(entries.map(item => item.category).filter(Boolean));
  const groups = groupRecords(entries, guide.worldGroups, "id", "entryIds", "其他设定");
  const tools = element("div", "guide-lore-tools");
  const search = searchField("查找设定、关键词或人物");
  const save = button("导出世界书", () => download(entries, book.title), "guide-download");
  save.title = "下载全书设定与关键词，使用 SillyTavern 世界书 JSON 格式";
  tools.append(search, save);
  const tabs = element("div", "guide-filters");
  tabs.setAttribute("aria-label", "按类别查看设定");
  let category = "全部";
  const empty = element("small", "guide-empty", "没有匹配的设定。");
  empty.setAttribute("role", "status");
  world.append(tools, tabs);
  const topics = element("div", "guide-world-topics");
  const nav = [];
  function filter() {
    const term = search.value.trim().toLowerCase();
    for (const control of tabs.children) control.setAttribute("aria-pressed", String(control.textContent === category));
    let count = 0;
    for (const [row, { node, text }] of records) {
      node.hidden = (category !== "全部" && row.category !== category) || !text.includes(term);
      if (!node.hidden) count++;
    }
    for (const { group, rows } of nav) group.hidden = !rows.some(row => !records.get(row).node.hidden);
    empty.hidden = count !== 0;
  }
  function show(node) {
    search.value = "";
    category = "全部";
    filter();
    goTo(node);
  }
  search.addEventListener("input", filter);
  if (categories.size > 1) {
    for (const name of ["全部", ...categories]) tabs.append(button(name, () => {
      category = name;
      filter();
    }));
  } else tabs.hidden = true;
  for (const { title, rows } of groups) {
    const group = element("section", "guide-setting-group");
    if (title) {
      group.append(element("h3", "guide-subheading", title));
      links.push({ title, node: () => group, select: () => show(group) });
    }
    for (const row of rows) {
      const node = element("article", "guide-topic");
      const label = element("header", "guide-topic-heading");
      label.append(element("strong", "", row.topic));
      if (row.category && row.category !== title) label.append(element("small", "guide-kind", row.category));
      label.append(source(row.chapter));
      const body = element("p");
      linkPeople(body, row.text);
      const refs = quotes(row);
      if (refs.length) {
        const anchor = reference(row.topic, refs);
        if (refs.length > 1) anchor.textContent += " · " + refs.length + " 处";
        label.append(anchor);
      }
      node.append(label, body);
      const terms = keywords(row).filter(word => word !== row.topic);
      if (terms.length) node.append(element("small", "guide-terms", "关键词　" + terms.join("、")));
      records.set(row, { node, text: [title, row.topic, row.category, row.text, ...terms].join(" ").toLowerCase() });
      if (!title) links.push({ title: row.topic, node: () => node, select: () => show(node) });
      group.append(node);
    }
    nav.push({ group, rows });
    topics.append(group);
  }
  world.append(topics, empty);
  filter();
  for (const item of array(guide.worldOverview)) {
    const linked = array(item.entryIds).map(id => byId.get(id)).filter(Boolean);
    if (!linked.length || !item.text) continue;
    const facts = array(item.eventIds).map(id => events.get(id)).filter(Boolean);
    const sources = [...linked.flatMap(quotes), ...facts].filter((row, i, all) =>
      all.findIndex(r => r.chapter === row.chapter && r.evidence === row.evidence) === i);
    const part = element("section", "guide-overview-part");
    if (item.title) part.append(element("h3", "guide-subheading", item.title));
    const prose = element("p");
    if (item.status === "inferred" || item.status === "reported") {
      prose.append(element("small", "guide-status-label", item.status === "reported" ? "转述" : "解读"));
    }
    linkPeople(prose, item.text);
    if (sources.length) prose.append(reference(item.title || "故事背景", sources));
    const terms = element("div", "guide-links");
    for (const entry of linked) terms.append(button(entry.topic, () => show(records.get(entry).node)));
    part.append(prose, terms);
    intro.append(part);
  }
  if (intro.childElementCount) intro.prepend(heading("作品概述"));
  return { intro, links };
}
