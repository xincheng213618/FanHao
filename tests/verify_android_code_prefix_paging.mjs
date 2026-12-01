import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createCodePrefixViews } from "../android-client/www/modules/fanhao/features/code-prefixes/prefix-views.js";
import { createNavigationFixtureDocument } from "./fixtures/android-gallery-navigation-harness.mjs";

const source = "android-client/www/modules/fanhao/features/code-prefixes/prefix-views.js";
const root = new URL("../", import.meta.url);
const previous = execFileSync("git", ["show", `f110040d02b1eb579461248da9960e97370fa4d2:${source}`], { cwd: root, encoding: "utf8" })
  .replace(/from "(\.\.?\/[^\"]+)"/g, (_, path) => `from ${JSON.stringify(new URL(path, new URL(source, root)).href)}`);
const { createCodePrefixViews: previousViews } = await import(`data:text/javascript;base64,${Buffer.from(previous).toString("base64")}`);
const size = 1200;
const base = "https://synthetic.invalid";

async function fixture(factory) {
  const document = globalThis.document = createNavigationFixtureDocument();
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  const metrics = { created: 0, prefixReads: 0, makerReads: 0 };
  const makeElement = document.createElement;
  document.createElement = tag => {
    const node = makeElement(tag);
    Object.defineProperty(node, "isConnected", { get: () => document.body.contains(node) });
    metrics.created++;
    return node;
  };
  const viewContent = document.createElement("main");
  document.body.append(viewContent);
  const prefixes = Array.from({ length: size }, (_, index) => ({
    get prefix() { metrics.prefixReads++; return `PFX-${(index * 521) % size}`; },
    localCount: (index * 23) % 91,
    get maker() { metrics.makerReads++; return { name: `厂商 ${index % 11}` }; },
    makers: [{ name: index % 4 === 0 ? "共享别名" : "其他别名" }]
  }));
  const navigate = [];
  const warm = [];
  let payload = prefixes;
  let reads = 0;
  const views = factory({
    els: { viewContent, viewKicker: {}, viewTitle: {}, viewMeta: {} },
    getActiveUrl: () => base,
    setActiveBottom: () => {},
    getWorksLimit: () => 48,
    workListState: { getRequestState: () => ({ filter: "all", sort: "updated" }) },
    showView: (...args) => navigate.push(args),
    renderMessage: text => assert.fail(text),
    pageDataService: {
      async load(url, path) {
        assert.equal(url, base);
        assert.equal(path, "/api/code-prefixes?sort=count");
        reads++;
        return { data: { prefixes: payload, mappedCount: payload.length, localWorkCount: 54000 } };
      },
      warm: (...args) => warm.push(args)
    }
  });
  await views.renderIndex();
  const cards = () => viewContent.querySelectorAll(".code-prefix-mobile-card");
  const more = () => viewContent.querySelector(".code-prefix-mobile-more");
  const sort = index => viewContent.querySelector(".code-prefix-mobile-sort").children[index].click();
  function query(value) {
    const input = viewContent.querySelector("input");
    input.value = value;
    input.dispatchEvent({ type: "input" });
  }
  function snapshot() {
    return { cards: cards().map(node => node.textContent), more: more()?.textContent ?? "",
      summary: viewContent.querySelector(".code-prefix-mobile-summary").innerHTML,
      message: viewContent.querySelector(".message-box")?.textContent ?? "" };
  }
  function measure(action) {
    const before = { ...metrics };
    const start = performance.now();
    action();
    const duration = performance.now() - start;
    const cost = Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, value - before[key]]));
    return { duration, cost };
  }
  async function refresh(prefixes) {
    payload = prefixes;
    await views.renderIndex();
  }
  return { cards, more, query, sort, snapshot, measure, navigate, warm, refresh, reads: () => reads };
}

async function compare(factory, isCurrent) {
  const view = await fixture(factory);
  const states = [view.snapshot()];
  for (let page = 1; page < 15; page++) view.more().click();
  assert.equal(view.cards().length, 960);
  const originalCards = view.cards();
  const control = view.more();
  const paging = view.measure(() => control.click());
  const expandedCards = view.cards();
  assert.equal(expandedCards.length, 1024);
  if (isCurrent) {
    assert.equal(view.more(), control);
    assert(originalCards.every((card, index) => card === expandedCards[index]));
  }
  states.push(view.snapshot());
  while (view.more()) view.more().click();
  assert.equal(view.cards().length, size);
  states.push(view.snapshot());
  view.query(" 共享 ");
  const filtered = view.snapshot();
  if (isCurrent) {
    control.click();
    assert.deepEqual(view.snapshot(), filtered, "retired More cannot alter the active query page");
  }
  view.more().click();
  states.push(view.snapshot());
  view.sort(1);
  view.more().click();
  states.push(view.snapshot());
  const card = view.cards()[80];
  const prefix = card.querySelector("strong").textContent;
  card.dispatchEvent({ type: "focus" });
  card.click();
  assert.equal(view.warm[0][1][0].split("?")[0], `/api/code-prefixes/${prefix}`);
  assert.deepEqual(view.navigate, [["codePrefixDetail", { prefix }, { push: true }]]);
  const filter = view.measure(() => view.query("共享别名"));
  states.push(view.snapshot());
  const sort = view.measure(() => view.sort(0));
  states.push(view.snapshot());
  view.query("别名");
  view.sort(1);
  states.push(view.snapshot());
  view.query("厂商 1");
  states.push(view.snapshot());
  view.query("缺失厂商");
  states.push(view.snapshot());
  assert.equal(view.reads(), 1, "local filter and sort do not reload directory data");
  await view.refresh([{ prefix: "PFX-UPDATED", localCount: 1, makers: [{ name: "缺失厂商" }] }]);
  assert.equal(view.reads(), 2);
  assert.equal(view.cards()[0]?.querySelector("strong").textContent, "PFX-UPDATED", "refreshed catalog rebuilds query keys");
  return { states, paging, filter, sort };
}

const before = [];
const after = [];
for (let round = 0; round < 5; round++) {
  const legacy = await compare(previousViews, false);
  const current = await compare(createCodePrefixViews, true);
  assert.deepEqual(current.states, legacy.states);
  assert.equal(current.paging.cost.created, 64 * 4, "More must construct only the new cards and their contents");
  for (const operation of [current.paging, current.filter, current.sort]) {
    assert.equal(operation.cost.prefixReads, 64, "warm paging, filtering and sorting must only read names for the visible cards");
    assert.equal(operation.cost.makerReads, 64, "warm paging, filtering and sorting must only read makers for the visible cards");
  }
  before.push(legacy);
  after.push(current);
}
const median = (runs, operation) => runs.map(run => run[operation].duration).sort((a, b) => a - b)[2].toFixed(2);
console.log(`Android code prefixes (960→1024 of ${size}): elements ${before[0].paging.cost.created}→${after[0].paging.cost.created}; prefix reads ${before[0].paging.cost.prefixReads}→${after[0].paging.cost.prefixReads}; median ${median(before, "paging")}→${median(after, "paging")} ms.`);
console.log(`Android code prefix input (${size}): maker reads ${before[0].filter.cost.makerReads}→${after[0].filter.cost.makerReads}; prefix reads ${before[0].filter.cost.prefixReads}→${after[0].filter.cost.prefixReads}; median ${median(before, "filter")}→${median(after, "filter")} ms.`);
