import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createReaderHarness, localEntry, settle } from "./fixtures/android-novel-reader-harness.mjs";

const ROOT = new URL("../", import.meta.url);
const OWNER = "android-client/www/modules/novels/novel-views.js";
const currentSource = readFileSync(new URL(OWNER, ROOT), "utf8").replace(/\r\n/g, "\n");
const adapterSource = readFileSync(new URL("android-client/www/modules/novels/android-module.js", ROOT), "utf8");

function instrument(source) {
  const marker = "  installReaderProgress();";
  assert.equal(source.split(marker).length, 2);
  source = source.replace(marker, `  window.__catalogProbe = { createCatalogBrowser, catalogState, readerState, detailState,
    update: (shell, rows, state = {}) => catalogBrowserUpdates.get(shell)(rows, state) };
${marker}`);
  return `${source}\nwindow.__catalogFactory = createNovelViews;`;
}

function create() {
  const h = createReaderHarness(instrument(currentSource));
  // Mount through the real module adapter, using the complete real factory
  // exposed only in this test evaluation. No product exports or routes change.
  const createModule = new Function("createNovelViews", "window", "openMobileActionSheet",
    adapterSource.replace(/^import .*;\r?\n/gm, "").replace("export function createAndroidModule", "function createAndroidModule") + "\nreturn createAndroidModule;")(
      h.window.__catalogFactory, h.window, async () => null);
  const host = {
    els: h.els, getActiveUrl: () => h.window.__sourceUrl || "http://synthetic.invalid",
    navigation: { showView: (...args) => h.navigations.push(args), goBack() {}, hasBackStack: () => false },
    ui: { setActiveBottom() {}, renderCurrentView() {}, renderCurrentViewPreservingScroll() {}, setStatus() {}, refreshChrome() {}, scrollToTop() {} }
  };
  h.module = createModule({ host });
  h.probe = h.window.__catalogProbe;
  const createElement = h.document.createElement;
  h.document.createElement = (tag) => {
    const node = createElement(tag);
    if (tag === "select") Object.defineProperty(node, "selectedIndex", {
      get() { return this.children.findIndex(option => option.selected); },
      set(value) { this.children.forEach((option, index) => { option.selected = index === value; }); }
    });
    return node;
  };
  return h;
}

function plain(value) { return JSON.parse(JSON.stringify(value)); }
function controls(h) {
  const shell = h.shell;
  const pagination = shell.querySelector(".novel-mobile-catalog-pagination");
  return { search: shell.querySelector("input"), order: shell.querySelector(".novel-mobile-catalog-order"),
    previous: pagination.children[0], range: pagination.children[1], next: pagination.children[2],
    list: shell.querySelector(".novel-mobile-catalog-list") };
}
function mount(h, rows, { book = { id: "local:catalog", local: true, title: "Synthetic catalog", progress: { chapterIndex: 1 } }, ...options } = {}) {
  h.meta = h.document.createElement("span");
  h.loads = [];
  h.rows = rows;
  h.book = book;
  h.shell?.remove();
  h.shell = h.probe.createCatalogBrowser(book, rows, { meta: h.meta,
    loadPage: async (request) => { h.loads.push(plain(request)); }, ...options });
  h.els.viewContent.append(h.meta, h.shell);
}
function input(h, query) { const c = controls(h); c.search.value = query; c.search.dispatchEvent(h.event("input")); }
function page(h, value) { const c = controls(h); c.range.value = String(value); c.range.dispatchEvent(h.event("change")); }
function update(h, rows = h.rows, state = {}) { h.rows = rows; h.probe.update(h.shell, rows, state); }
function visible(h) { return controls(h).list.querySelectorAll(".novel-mobile-chapter").map((button) => button.querySelector("strong").textContent); }
function expectedLocal(h) {
  const state = h.probe.catalogState;
  const query = String(state.query || "").trim().toLocaleLowerCase("zh-Hans-CN");
  const rows = h.rows.filter((row) => !query || String(row.title || "").toLocaleLowerCase("zh-Hans-CN").includes(query) || String(row.index || "").includes(query));
  if (state.descending) rows.reverse();
  assert.deepEqual(visible(h), rows.slice(state.page * 80, state.page * 80 + 80).map((row) => row.title || `第 ${row.index || ""} 章`.trim()), "visible order follows source order and legacy substring semantics");
}

function chapterRows(count) {
  return Array.from({ length: count }, (_, offset) => ({ id: `chapter:${offset}`, index: offset + 1,
    title: `Catalog chapter ${offset + 1}`, charCount: offset * 3 }));
}

async function contracts() {
  const h = create();
  const rows = chapterRows(245);
  [rows[0], rows[92]] = [rows[92], rows[0]];
  rows[1].index = 1009;
  rows[2].title = "序章 Ω İ ＡＢＣ 🙂";
  rows[3].title = "双  空白";
  rows[4].title = "双 空白";
  rows[5].title = "";
  rows[6].title = "ΣΣ 𐐀𐐨 I\u0307";
  mount(h, rows);
  expectedLocal(h);
  for (const query of ["Catalog", "  CATALOG  ", "9", "Ω", "İ", "🙂", "ＡＢＣ", "σς", "𐐨𐐨", "i\u0307", "双  空白", "双 空白", "   ", "no matching chapter"]) {
    input(h, query);
    expectedLocal(h);
  }
  input(h, "chapter");
  for (const requested of [1, 999, -5]) {
    page(h, requested);
    expectedLocal(h);
  }
  controls(h).order.click();
  expectedLocal(h);
  page(h, 2);
  expectedLocal(h);
  h.rows[1].title = "Catalog chapter changed";
  h.rows.splice(4, 31);
  h.rows.reverse();
  update(h);
  expectedLocal(h);
  update(h, [{ id: "replacement", index: 713, title: "Catalog chapter replacement", charCount: 7 }]);
  expectedLocal(h);
  h.probe.readerState.chapter = { index: 713 };
  page(h, 0);
  assert(controls(h).list.children[0].classList.contains("active"));
  h.probe.readerState.chapter = { index: 999 };
  page(h, 0);
  assert(!controls(h).list.children[0].classList.contains("active"));
  expectedLocal(h);
  update(h, h.rows, { book: { ...h.book, progress: { chapterIndex: 713 } } });
  expectedLocal(h);
  controls(h).list.children[0].click();
  assert.equal(h.navigations.at(-1)[0], "novelReader");
  assert.equal(h.navigations.at(-1)[1].chapterIndex, "713");
  assert.equal(h.navigations.at(-1)[1].confirmProgress, "1");
  h.probe.catalogState.total = 1200;
  h.probe.catalogState.filteredTotal = 400;
  h.probe.catalogState.offset = 80;
  update(h, [{ id: "remote", index: 901, title: "remote page ignores local filter", charCount: 5 }], { serverPaged: true });
  controls(h).next.click(); controls(h).order.click(); input(h, "remote query"); h.runTimers(260);
  assert.equal(h.loads.length, 3);
  update(h, chapterRows(161)); input(h, "chapter");
  expectedLocal(h);
  mount(h, [{ id: "other", index: 99, title: "Other book" }], { book: { id: "local:other", local: true } });
  expectedLocal(h);
}

async function adapterContracts() {
  const h = create();
  const entry = localEntry("local:a");
  entry.chapters = chapterRows(161);
  entry.book.chapterCount = 161;
  h.books.set(entry.book.id, entry);
  const route = h.module.routes.find((item) => item.view === "novelDetail");
  await route.render({ id: entry.book.id }, () => true);
  await settle();
  h.shell = h.els.viewContent.querySelector(".novel-mobile-catalog-browser");
  assert(h.shell, "actual module detail route mounts the catalog");
  assert(h.storageCalls.some((call) => call.kind === "catalog"), "metadata-only catalog storage boundary used");
  h.rows = entry.chapters;
  page(h, 1);
  expectedLocal(h);
  const old = controls(h);
  h.leave();

  const before = plain(h.probe.catalogState);
  old.order.click(); old.next.click(); old.search.value = "stale"; old.search.dispatchEvent(h.event("input")); old.list.children[0].click();
  assert.deepEqual(plain(h.probe.catalogState), before, "detached owner controls cannot mutate the catalog");
  assert.equal(h.navigations.length, 0);
}

await contracts();
await adapterContracts();
console.log("Catalog filtering, paging, chapter routes and detached controls passed.");
