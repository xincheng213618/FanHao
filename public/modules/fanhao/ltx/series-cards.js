import { matchWorkCodePrefix } from "../work-code-prefix.js";

const collator = new Intl.Collator("zh-CN", { numeric: true });
const sideScope = "data-v-e8550fad";

function collectSeries(items, getCover) {
  const grouped = new Map();
  for (const item of items) {
    if (item.unresolved) continue;
    const prefix = matchWorkCodePrefix(item.code)?.prefix;
    if (!prefix) continue;
    const series = grouped.get(prefix) ?? { prefix, count: 0, cover: "" };
    series.count++;
    if (!series.cover) series.cover = getCover(item) || "";
    grouped.set(prefix, series);
  }
  return [...grouped.values()].sort((left, right) => right.count - left.count || collator.compare(left.prefix, right.prefix));
}

function makeSeriesCard({ prefix, count, cover }) {
  const card = document.createElement("a");
  card.className = "actor fanhao-series-card";
  card.setAttribute(sideScope, "");
  card.dataset.prefix = prefix;
  card.href = `/fanhao/codes?${new URLSearchParams({ prefix })}`;
  card.setAttribute("aria-label", `查看 ${prefix} 系列，当前来源 ${count} 部`);

  const thumbnail = document.createElement("span");
  thumbnail.className = "fanhao-series-cover";
  thumbnail.setAttribute("aria-hidden", "true");
  thumbnail.textContent = prefix[0];
  if (cover) {
    const image = document.createElement("img");
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => image.remove(), { once: true });
    image.src = cover;
    thumbnail.append(image);
  }

  const label = document.createElement("span");
  label.className = "name";
  label.setAttribute(sideScope, "");
  label.textContent = prefix;
  const total = document.createElement("i");
  total.setAttribute(sideScope, "");
  total.textContent = String(count);
  card.append(thumbnail, label, total);
  return card;
}

export function installSeriesCards({ getItems, getCover }) {
  const tablist = document.getElementById("catalogSideTabs");
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const seriesTab = document.getElementById("seriesSideTab");
  const search = document.getElementById("seriesSearch");
  const countLabel = document.getElementById("seriesCount");
  const list = document.getElementById("seriesList");
  let activeTab = tabs[0];
  let previousItems;
  let previousQuery;
  let groups = [];

  function render() {
    const items = getItems();
    const query = search.value.trim().toUpperCase();
    if (items === previousItems && query === previousQuery) return;
    if (items !== previousItems) groups = collectSeries(items, getCover);
    const matching = groups.filter(({ prefix }) => prefix.includes(query));
    const previousScroll = query === previousQuery ? list.scrollTop : 0;
    previousItems = items;
    previousQuery = query;
    countLabel.textContent = `${matching.length} 个系列`;
    const cards = document.createDocumentFragment();
    for (const item of matching) cards.append(makeSeriesCard(item));
    if (!matching.length) {
      const empty = document.createElement("p");
      empty.className = "no-match";
      empty.setAttribute(sideScope, "");
      empty.textContent = query ? "没有匹配的番号系列" : "当前来源暂无番号系列";
      cards.append(empty);
    }
    list.replaceChildren(cards);
    list.scrollTop = previousScroll;
  }

  function activate(next) {
    activeTab = next;
    for (const tab of tabs) {
      const selected = tab === next;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
    }
    if (next === seriesTab) render();
  }

  for (const tab of tabs) tab.addEventListener("click", () => activate(tab));
  tablist.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(event.target);
    if (index === -1) return;
    const directions = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
      Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(directions, event.key)) return;
    event.preventDefault();
    const next = tabs[directions[event.key]];
    activate(next);
    next.focus();
  });
  search.addEventListener("input", render);
  return { update() { if (activeTab === seriesTab) render(); } };
}
