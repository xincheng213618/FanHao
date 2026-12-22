import { element, goTo } from "./guide-controls.js";
import { guideContents } from "./guide-contents.js";
import { renderGlossary } from "./guide-glossary.js";

export function heading(text, count) {
  const title = element("h2", "guide-section-heading", text);
  if (count) title.append(element("small", "", count));
  return title;
}

function chapterRanges(numbers) {
  const ranges = [];
  for (let i = 0; i < numbers.length; i++) {
    const start = numbers[i];
    while (numbers[i + 1] === numbers[i] + 1) i++;
    const end = numbers[i];
    ranges.push(start === end ? start : start + (end === start + 1 ? "、" : "–") + end);
  }
  return ranges.join("、");
}

function progression({ guide, events, reference, linkPeople, lines }) {
  const body = element("section", "guide-development");
  const links = [];
  for (const arc of guide.arcs || []) {
    const section = element("section", "guide-arc");
    const label = element("h3", "guide-subheading", arc.title);
    section.append(label);
    for (const part of arc.paragraphs || []) {
      const rows = part.eventIds.map(id => events.get(id));
      if (!rows.length || !part.text || rows.some(row => !row?.evidence)) continue;
      const paragraph = element("p");
      linkPeople(paragraph, part.text);
      const numbers = [...new Set(rows.map(row => row.chapter))];
      const chapters = chapterRanges(numbers);
      const note = reference(arc.title + "第" + section.childElementCount + "段", rows);
      note.classList.add("guide-footnote");
      note.title = "查阅第 " + numbers.join("、") + " 章的 " + rows.length + " 处原文";
      note.textContent = "[" + chapters + "]";
      paragraph.append(note);
      section.append(paragraph);
    }
    if (section.childElementCount < 2) continue;
    body.append(section);
    links.push({ title: arc.title, node: () => section, select: () => goTo(section) });
  }
  const count = links.length;
  if (lines.childElementCount) {
    if (count) {
      const topics = element("details", "guide-by-topic");
      topics.append(element("summary", "", "按线索回看 · " + lines.childElementCount + " 条"), lines);
      body.append(topics);
    } else body.append(lines);
  }
  return { body, links, count };
}

export function renderArticle(options) {
  const { result, main, world, guide, index, recaps, peopleLinks, showRecaps } = options;
  result.className = "guide-result guide-article";
  result.replaceChildren(main);
  const sections = [];
  function add(node, name, short, label, count, links, prepare) {
    main.append(node);
    const key = { 概述: "overview", 人物: "people", 世界观: "world", 剧情发展: "plot", 剧情回顾: "chapters" }[label];
    sections.push({ key, node, name, short, label, count, links, prepare });
  }

  const { intro, links } = renderGlossary({ ...options, heading });
  if (intro.childElementCount) add(intro, "作品概述", "概述", "概述");
  if (guide.characters?.length) {
    add(index, "角色介绍", "人物", "人物", guide.characters.length, peopleLinks);
  }
  if (!world.hidden) {
    world.prepend(heading("世界观与设定", guide.world.length + " 条"));
    add(world, "世界观与设定", "世界观", "世界观", guide.world.length, links);
  }
  const arc = progression(options);
  if (arc.body.childElementCount) {
    arc.body.prepend(heading("剧情发展", arc.count ? arc.count + " 篇" : ""));
    add(arc.body, "剧情发展", "剧情", "剧情发展", arc.count, arc.links);
  }

  const label = "分章回顾";
  showRecaps.append(element("summary", "guide-section-heading", label), recaps);
  add(showRecaps, label, "按章", "剧情回顾", guide.story?.length, [], () => { showRecaps.open = true; });
  guideContents(result, sections);
  main.append(element("small", "guide-note", "本机 AI 整理，含剧透。点击段末章号可核对原文。"));
}
