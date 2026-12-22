import { showGuideEvidence } from "./guide-evidence.js";

import { button, element, goTo, groupRecords, searchField } from "./guide-controls.js";
import { heading as articleHeading, renderArticle } from "./guide-article.js";
export { button, element };

// Resolve a mention only when it identifies one person. Match longer names
// first so an alias inside a full name never steals the link.
function characterMentions(people) {
  const names = new Map();
  for (const person of people) {
    for (const label of [person.name, ...(person.aliases || "").split(/[、，,；;]/)]) {
      const name = label.trim();
      if (name.length < 2) continue;
      names.set(name, names.has(name) && names.get(name) !== person ? null : person);
    }
  }
  const labels = [...names.keys()].sort((a, b) => b.length - a.length);
  const pattern = labels.length && new RegExp(labels.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  return function* (text) {
    if (!pattern) return;
    const seen = new Set();
    for (const match of text.matchAll(pattern)) {
      const person = names.get(match[0]);
      if (!person || seen.has(person)) continue;
      seen.add(person);
      yield { person, index: match.index, label: match[0] };
    }
  };
}

// Chapters and profiles can number in the thousands. Render the next page
// on demand, and make search and direct jumps independent of pagination.
function collection(rows, kind, render, searchable) {
  const box = element("div", "guide-collection");
  const story = kind === "story";
  const list = element(story ? "ol" : "div", story ? "guide-story" : "guide-cards");
  const search = searchField(story ? "查找章节、人物或事件" : "查找姓名或别名");
  const more = button("显示更多", append, "guide-more");
  const empty = element("small", "guide-empty", "没有匹配的内容。");
  empty.setAttribute("role", "status");
  let matches = rows, query = "";
  function append() {
    const start = list.childElementCount;
    for (const row of matches.slice(start, start + 24)) list.append(render(row, query));
    more.hidden = list.childElementCount >= matches.length;
    more.textContent = `显示更多（${list.childElementCount} / ${matches.length}）`;
    empty.hidden = Boolean(matches.length);
  }
  function filter(value) {
    search.value = value;
    query = value.trim().toLowerCase();
    matches = query ? rows.filter(row => searchable(row).toLowerCase().includes(query)) : rows;
    list.replaceChildren();
    append();
  }
  search.addEventListener("input", () => filter(search.value));
  if (rows.length > 6 || story) box.append(search);
  box.append(list, empty, more);
  append();
  return {
    box, filter, search,
    find(row) {
      return list.children[matches.indexOf(row)];
    },
    reveal(row) {
      if (query || !matches.includes(row)) filter("");
      const target = matches.indexOf(row);
      if (target < 0) return;
      while (list.childElementCount <= target) append();
      list.querySelector(".is-current")?.classList.remove("is-current");
      const selected = list.children[target];
      selected.classList.add("is-current");
      goTo(selected);
    },
    prioritize(row) {
      query = search.value = "";
      matches = [row, ...rows.filter(item => item !== row)];
      list.replaceChildren();
      append();
      const selected = list.firstElementChild;
      selected.classList.add("is-current");
      selected.tabIndex = -1;
      selected.focus({ preventScroll: true });
    }
  };
}

const attribution = status => ({ reported: "转述", inferred: "推测" })[status] || "";

export function renderBookGuide({ result, world, guide, api, book, bookUrl }) {
  const rows = guide.story || (guide.outline || []).map(row => ({ ...row, text: row.event }));
  const locations = new Map(rows.map(row => [row.chapter, row]));
  const article = guide.analysisVersion >= 2;
  const groups = groupRecords(guide.characters || [], guide.characterGroups, "name", "names", "其他人物");
  const people = groups.flatMap(group => group.rows);
  const firstInGroup = new Map(groups.map(group => [group.rows[0], group.title]));
  const byName = new Map(people.map(person => [person.name, person]));
  const mentions = characterMentions(people);
  const events = new Map(), byChapter = new Map(), edges = new Map();
  for (const event of guide.events || []) {
    if (!locations.has(event.chapter)) continue;
    events.set(event.id, event);
    if (!byChapter.has(event.chapter)) byChapter.set(event.chapter, []);
    byChapter.get(event.chapter).push(event);
  }
  for (const edge of guide.relationships || []) {
    for (const name of [edge.from, edge.to]) {
      if (!edges.has(name)) edges.set(name, []);
      edges.get(name).push(edge);
    }
  }

  function source(chapter, title) {
    const link = element("a", "guide-source", title || "第 " + chapter + " 章");
    const location = locations.get(chapter);
    link.href = bookUrl + "/" + encodeURIComponent(location?.sourceIndex ?? chapter)
      + (location?.paragraph ? "?paragraph=" + encodeURIComponent(location.paragraph) : "");
    return link;
  }

  function reference(title, sources) {
    const anchor = button("查原文", () => showGuideEvidence({ anchor, api, book, guide, title, sources }), "guide-reference");
    anchor.setAttribute("aria-label", title + "，查原文");
    anchor.title = title + (sources.length > 1 ? " · " + sources.length + " 处原文" : "");
    return anchor;
  }

  function linkPeople(paragraph, text, self) {
    let start = 0;
    for (const { person, index, label } of mentions(text)) {
      if (person === self) continue;
      paragraph.append(text.slice(start, index));
      start = index + label.length;
      // A native button is atomic in the line breaker. Keep closing
      // punctuation with the name so it cannot start the next line.
      const link = mention(person, label);
      const marks = /^[、，。；：？！…）》」』”’】]+/u.exec(text.slice(start))?.[0];
      if (marks) {
        const unit = element("span", "guide-name-unit");
        unit.append(link, marks);
        paragraph.append(unit);
        start += marks.length;
      } else paragraph.append(link);
    }
    paragraph.append(text.slice(start));
  }
  function mention(person, label = person.name) {
    const link = button(label, () => {
      if (!index.contains(link)) lastName = link;
      showPerson(person, link);
    }, "guide-mention");
    link.setAttribute("aria-label", "查看" + person.name + "的小传");
    return link;
  }

  const tabs = element("nav", "guide-tabs");
  tabs.setAttribute("aria-label", "导读栏目");
  const main = element("div", "guide-main");
  const index = article ? element("section", "guide-people") : element("aside", "guide-index");
  const showRecaps = element("details", "guide-chapter-list");
  const recaps = element("section", "guide-plot");
  const views = new Map();
  let current, lastName, scrollY;
  const compact = () => window.matchMedia("(max-width: 900px)").matches;

  function section(title, view, count) {
    const tab = button(title, () => choose(view), "guide-tab");
    tab.setAttribute("aria-label", title);
    if (count) tab.append(element("small", "", String(count)));
    if (view === index) tab.classList.add("guide-people-tab");
    views.set(view, tab);
    tabs.append(tab);
    if (view !== index) main.append(view);
  }
  function choose(view) {
    const previous = current;
    const sticky = tabs.getBoundingClientRect().top > result.getBoundingClientRect().top + 2;
    if (view === index) {
      if (!result.classList.contains("show-people")) scrollY = window.scrollY;
      result.classList.add("show-people");
    } else {
      result.classList.remove("show-people");
      current = view;
    }
    for (const [item, tab] of views) {
      tab.setAttribute("aria-pressed", String(item === view));
      if (item !== index) item.hidden = item !== current;
    }
    if (!previous) return;
    if (view !== index && scrollY != null && previous === view && compact()) {
      window.scrollTo({ top: scrollY, behavior: "instant" });
      if (lastName?.isConnected) lastName.focus({ preventScroll: true });
    } else if (sticky || view === index) {
      result.scrollIntoView({ block: "start" });
    }
    if (view !== index) scrollY = null;
  }

  let returnPoint;
  function showPerson(person, trigger) {
    if (directory.open) directory.open = false;
    if (article) {
      // Remember the passage itself. Revealing a name can load additional
      // biographies above the passage, invalidating absolute scroll offsets.
      if (!trigger || !returnPoint?.link.isConnected) returnPoint = null;
      if (trigger && !index.contains(trigger)) {
        const section = trigger.closest(".guide-overview") ? "概述" : trigger.closest(".guide-world") ? "设定"
          : trigger.closest(".guide-chapter-list") ? "分章回顾" : "剧情";
        returnPoint = { link: trigger, top: trigger.getBoundingClientRect().top, section };
      }
      index.querySelector(".guide-return")?.remove();
      cards.reveal(person);
      if (returnPoint) {
        const { link, top, section } = returnPoint;
        const back = button("返回" + section, () => {
          returnPoint = null;
          back.remove();
          if (!link.isConnected || !link.getClientRects().length) return;
          link.focus({ preventScroll: true });
          if (top < 0 || top > innerHeight - 40) link.scrollIntoView({ block: "center", behavior: "instant" });
          else window.scrollBy({ top: link.getBoundingClientRect().top - top, behavior: "instant" });
        }, "guide-return");
        cards.find(person)?.querySelector("header").append(back);
      }
      return;
    }
    if (compact()) choose(index);
    cards.prioritize(person);
    index.scrollTop = 0;
    if (!compact() && index.getBoundingClientRect().top > innerHeight / 2) result.scrollIntoView({ block: "start" });
  }

  function relation(edge, person) {
    const line = element("div", "guide-edge");
    const other = byName.get(edge.from === person.name ? edge.to : edge.from);
    if (!other) return line;
    const label = element("div");
    if (attribution(edge.status)) label.append(element("small", "guide-status-label", attribution(edge.status)));
    if (edge.from === person.name) label.append(mention(other), "是其" + edge.type);
    else label.append("是", mention(other), "的" + edge.type);
    line.append(label);
    if (edge.evidence) {
      const anchor = reference(edge.from + "的" + edge.type + "是" + edge.to, [edge]);
      anchor.textContent = "第 " + edge.chapter + " 章";
      anchor.title = "查看这段关系的原文";
      line.append(anchor);
    }
    return line;
  }

  function card(person, query) {
    const article = element("article");
    const label = firstInGroup.get(person);
    if (label && !query) article.append(element("h3", "guide-subheading", label));
    const header = element("header");
    const name = element("strong", "", person.name);
    const first = source(person.chapter);
    first.title = "前往本书第 " + person.chapter + " 章";
    header.append(name, first);
    article.append(header);
    const aliases = person.aliases;
    if (person.sources && aliases) article.append(element("small", "guide-aliases", "又称 " + aliases));
    const bio = person.bio || [...new Set([person.role, person.relations, person.arc, person.motive]
      .filter(value => typeof value === "string" && value.trim()))].join("。").replace(/([。！？])。/g, "$1");
    for (const part of bio.split(/\n+/u).filter(Boolean)) {
      const paragraph = element("p");
      linkPeople(paragraph, part, person);
      article.append(paragraph);
    }
    const links = edges.get(person.name) || [];
    if (links.length) {
      const group = element("div", "guide-relations");
      group.append(element("b", "", "人物关系"));
      for (const edge of links.slice(0, 3)) group.append(relation(edge, person));
      if (links.length > 3) {
        const more = element("details", "guide-more-edges");
        more.append(element("summary", "", "其余 " + (links.length - 3) + " 条关系"));
        for (const edge of links.slice(3)) more.append(relation(edge, person));
        group.append(more);
      }
      article.append(group);
    }
    if (person.sources?.length) {
      const actions = element("footer");
      const citations = reference(person.name + "的小传", person.sources);
      if (person.sources.length > 1) citations.textContent += " · " + person.sources.length + " 处";
      actions.append(citations);
      const related = button("相关章节", () => {
        chapters.filter(person.name);
        if (guide.analysisVersion >= 2) {
          showRecaps.open = true;
          goTo(showRecaps);
        } else {
          choose(recaps);
          result.scrollIntoView({ block: "start" });
        }
        chapters.search.focus({ preventScroll: true });
      }, "guide-reference");
      actions.append(related);
      article.append(actions);
    }
    return article;
  }

  function timeline(items) {
    const list = element("ol", "guide-timeline");
    for (const event of items) {
      const line = element("li");
      const header = element("div", "guide-event-heading");
      header.append(source(event.chapter));
      if (attribution(event.status)) header.append(element("small", "guide-status-label", attribution(event.status)));
      if (event.title) header.append(element("b", "", event.title));
      if (event.evidence) header.append(reference(event.title || "第 " + event.chapter + " 章", [event]));
      const body = element("p");
      linkPeople(body, event.text);
      line.append(header, body);
      list.append(line);
    }
    return list;
  }

  function onExpand(details, items) {
    details.addEventListener("toggle", () => {
      if (!details.open || details.childElementCount > 1) return;
      details.append(timeline(items));
    });
  }

  // A chapter can be important to a character even if its short recap only
  // mentions someone else. Include the chapters cited by the biography.
  const citedPeople = new Map();
  for (const person of people) {
    for (const { chapter } of [...(person.sources || []), ...(edges.get(person.name) || [])]) {
      if (!citedPeople.has(chapter)) citedPeople.set(chapter, new Set());
      citedPeople.get(chapter).add(person);
    }
  }

  function chapterPeople(item) {
    const list = new Set([...mentions(item.text)].map(({ person }) => person));
    for (const event of byChapter.get(item.chapter) || []) {
      for (const name of event.people || []) if (byName.has(name)) list.add(byName.get(name));
    }
    return [...list].filter(person => person.chapter <= item.chapter);
  }

  function storyText(row) {
    const linked = new Set([...chapterPeople(row), ...(citedPeople.get(row.chapter) || [])]);
    return [row.chapter, row.title, row.text, row.detail, ...[...linked].flatMap(p => [p.name, p.aliases]),
      ...(byChapter.get(row.chapter) || []).flatMap(event => [event.title, event.text])].join(" ");
  }

  function passage(item, query) {
    const line = element("li");
    // Existing books can still contain long recaps. Fold them without rewriting saved data.
    let { text, detail: longVersion } = item;
    if (!longVersion && text.length > 240) {
      const stop = text.slice(0, 160).search(/[。！？]/);
      const end = stop < 0 ? 120 : stop + 1;
      longVersion = text.slice(end);
      text = text.slice(0, end);
    }
    line.append(source(item.chapter, item.title), element("p", "", text));
    if (longVersion) {
      const detail = element("details", "guide-updates");
      detail.append(element("summary", "", item.detail ? "查看旧版长回顾" : "展开本章回顾"));
      const reveal = () => {
        if (detail.open && detail.childElementCount === 1) detail.append(element("p", "", longVersion));
      };
      detail.addEventListener("toggle", reveal);
      if (query && !text.toLowerCase().includes(query) && (item.detail || item.text).toLowerCase().includes(query)) {
        detail.open = true;
        reveal();
      }
      line.append(detail);
    }
    const names = element("div", "guide-names");
    for (const person of chapterPeople(item)) {
      const name = button(person.name, () => {
        lastName?.setAttribute("aria-pressed", "false");
        lastName = name;
        name.setAttribute("aria-pressed", "true");
        showPerson(person, name);
      });
      names.append(name);
    }
    if (names.childElementCount) line.append(names);
    const items = byChapter.get(item.chapter);
    if (items?.length) {
      const details = element("details", "guide-events");
      details.append(element("summary", "", "关键事件 · " + items.length));
      onExpand(details, items);
      if (query && items.some(event => (event.title + event.text).toLowerCase().includes(query))
          && !text.toLowerCase().includes(query)) details.open = true;
      line.append(details);
    }
    return line;
  }

  function renderWorld(entries, legacy) {
    world.replaceChildren();
    world.hidden = !entries?.length;
    if (world.hidden) return;
    if (legacy) world.append(element("h2", "", "世界观"));
    const topics = element("div", "guide-world-topics");
    const categories = new Set(entries.map(row => row.category).filter(Boolean));
    if (!legacy && categories.size > 1) {
      const filters = element("div", "guide-filters");
      filters.setAttribute("aria-label", "按类别查看设定");
      for (const name of ["全部", ...categories]) {
        const chip = button(name, () => {
          for (const control of filters.children) control.setAttribute("aria-pressed", String(control === chip));
          [...topics.children].forEach((topic, i) => { topic.hidden = name !== "全部" && entries[i].category !== name; });
        });
        chip.setAttribute("aria-pressed", String(name === "全部"));
        filters.append(chip);
      }
      world.append(filters);
    }
    for (const entry of entries) {
      const topic = element("div", "guide-topic");
      const heading = element("div", "guide-topic-heading");
      heading.append(element("strong", "", entry.topic));
      if (entry.category) heading.append(element("small", "guide-kind", entry.category));
      if (locations.has(entry.chapter)) heading.append(source(entry.chapter));
      const body = element("p");
      linkPeople(body, entry.text);
      topic.append(heading, body);
      const sources = entry.sources?.length ? entry.sources : entry.evidence ? [entry] : [];
      if (sources.length) topic.append(reference(entry.topic, sources));
      topics.append(topic);
    }
    world.append(topics);
  }

  const lines = element("section", "guide-threads");
  for (const thread of guide.threads || []) {
    const items = thread.eventIds.map(id => events.get(id)).filter(Boolean);
    if (!items.length) continue;
    const details = element("details", "guide-thread");
    const summary = element("summary");
    summary.append(element("span", "guide-number", String(lines.childElementCount + 1).padStart(2, "0")),
      element("strong", "", thread.title), element("span", "guide-synopsis", thread.text),
      element("span", "guide-expand", items.length + " 个关键事件"));
    details.append(summary);
    onExpand(details, items);
    lines.append(details);
  }

  const range = guide.scope === "full" ? "全书" : "开篇至第 " + guide.lastChapter + " 章" + (guide.partial ? "（部分）" : "");
  const length = rows.reduce((sum, row) => sum + row.text.length, 0);
  const stamp = element("small", "guide-stamp",
    [range, (guide.story ? "回顾 " : "大纲 ") + length.toLocaleString() + " 字", new Date(guide.updatedAt).toLocaleDateString("zh-CN")].join(" · "));
  stamp.title = [guide.model, "读取正文 " + (guide.charactersRead || 0).toLocaleString() + " 字"].join(" · ");
  const chapters = collection(rows, "story", passage, storyText);
  recaps.append(chapters.box, stamp);
  const cards = collection(people, "people", card, row => row.name + " " + (row.aliases || ""));
  const heading = article ? articleHeading("角色介绍", people.length + " 人") : element("h2", "", "人物小传");
  if (!article) heading.append(element("small", "", people.length + " 人"));
  const directory = element("details", "guide-directory");
  if (people.length > 6) {
    const trigger = element("summary", "", "人物索引");
    directory.append(trigger);
    directory.addEventListener("toggle", () => {
      if (!directory.open || directory.childElementCount > 1) return;
      const list = element("div");
      for (const person of people) list.append(button(person.name, () => showPerson(person)));
      directory.append(list);
    });
    directory.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      directory.open = false;
      trigger.focus();
    });
    cards.search.addEventListener("focus", () => { directory.open = false; });
    const controls = element("div", "guide-person-tools");
    controls.append(cards.search, directory);
    cards.box.prepend(controls);
  }
  index.append(heading, cards.box);

  if (article) {
    const shortcuts = groups.length > 1 || groups[0].title
      ? groups.map(group => [group.title, group.rows[0]]) : people.map(person => [person.name, person]);
    const peopleLinks = shortcuts.map(([title, person]) => ({
      title, node: () => cards.find(person), select: () => showPerson(person)
    }));
    return renderArticle({ result, main, world, guide, index, recaps, peopleLinks, showRecaps,
      book, source, reference, linkPeople, events, lines });
  }

  result.classList.remove("show-people", "guide-article");
  result.classList.toggle("with-people", Boolean(people.length));
  result.replaceChildren(tabs, main);
  if (lines.childElementCount) section("故事线", lines, lines.childElementCount);
  section(guide.story ? "剧情回顾" : "旧版大纲", recaps, rows.length);
  const legacyWorld = !guide.analysisVersion && !guide.threads?.length;
  renderWorld(guide.world, legacyWorld);
  if (legacyWorld) result.before(world);
  else if (guide.world?.length) section("世界观", world, guide.world.length);
  if (people.length) {
    result.append(index);
    section("人物", index, people.length);
  }
  choose(views.keys().next().value);
  main.append(element("small", "guide-note", "由本机 AI 整理，内容可能有误。点击章节可前往正文。"));
}
