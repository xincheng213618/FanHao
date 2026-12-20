import assert from "node:assert/strict";
import { createShortVideoCollectionsController } from "../public/modules/short-videos/collections-controller.js";
import { publishWebAccountChange } from "../public/platform/accounts/session-context.js";

class Element extends EventTarget {
  constructor(tag = "div") {
    super(); this.tagName = tag.toUpperCase(); this.nodeType = tag === "#text" ? 3 : 1;
    this.childNodes = []; this.parentElement = null; this.dataset = {}; this.attributes = new Map();
    this.className = ""; this.ownText = ""; this.scrollTop = 0; this.scrollHeight = 100; this.clientHeight = 40; this.clientWidth = 300;
    const properties = new Map();
    this.style = { setProperty: (name, value) => properties.set(name, String(value)), getPropertyValue: name => properties.get(name) || "", removeProperty: name => properties.delete(name) };
    this.classList = {
      contains: value => this.className.split(/\s+/).includes(value),
      toggle: (value, force) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean)), enabled = force ?? !set.has(value);
        if (enabled) set.add(value); else set.delete(value); this.className = [...set].join(" "); return enabled;
      },
      add: (...values) => values.forEach(value => this.classList.toggle(value, true)),
      remove: (...values) => values.forEach(value => this.classList.toggle(value, false))
    };
  }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get nextSibling() { const siblings = this.parentElement?.childNodes || []; return siblings[siblings.indexOf(this) + 1] || null; }
  get parentNode() { return this.parentElement; }
  get isConnected() { return this.connected || Boolean(this.parentElement?.isConnected); }
  get textContent() { return this.ownText + this.childNodes.map(node => node.textContent).join(""); }
  set textContent(value) { this.childNodes.forEach(node => { node.parentElement = null; }); this.childNodes = []; this.ownText = String(value); }
  get src() { return this.getAttribute("src") || ""; }
  set src(value) { this.setAttribute("src", value); }
  get currentSrc() { return this.src; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  append(...nodes) { nodes.forEach(node => { node.remove(); node.parentElement = this; this.childNodes.push(node); }); }
  appendChild(node) { this.append(node); return node; }
  insertBefore(node, reference) { node.remove(); const index = this.childNodes.indexOf(reference); node.parentElement = this; if (index < 0) this.childNodes.push(node); else this.childNodes.splice(index, 0, node); return node; }
  replaceChildren(...nodes) { this.textContent = ""; this.append(...nodes); }
  replaceWith(node) { if (!this.parentElement) return; const parent = this.parentElement, index = parent.childNodes.indexOf(this); node.remove(); parent.childNodes[index] = node; node.parentElement = parent; this.parentElement = null; }
  remove() { if (this.parentElement) this.parentElement.childNodes = this.parentElement.childNodes.filter(node => node !== this); this.parentElement = null; }
  contains(node) { return node === this || this.childNodes.some(child => child.contains(node)); }
  matches(selector) {
    return selector.split(",").some(part => {
      const value = part.trim();
      if (value.startsWith(".")) return value.slice(1).split(".").every(name => this.classList.contains(name));
      return this.tagName.toLowerCase() === value;
    });
  }
  querySelectorAll(selector) {
    if (selector.startsWith(":scope > ")) return this.children.filter(node => node.matches(selector.slice(9)));
    return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; }
  focus() { document.activeElement = this; }
  click() { if (!this.disabled) this.dispatchEvent(new Event("click", { cancelable: true })); }
}

// Real controller and restoration helpers; independently settle its API
// requests and native events without a service, database or actual media.
const originalGlobals = { document: globalThis.document, window: globalThis.window, CSS: globalThis.CSS };
const settle = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
const video = id => ({ id, title: id });
const page = (id, ids = [], extra = {}) => ({ collection: { id, name: id, itemCount: ids.length }, videos: ids.map(video), total: ids.length, hasMore: false, nextCursor: null, ...extra });
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); promise.catch(() => {}); return { promise, resolve, reject }; }

function fixture({ mode = "collection", collectionId = "A", ids = ["a", "b", "c"], hasMore = false } = {}) {
  const requests = [], opens = [], renders = [], toasts = [], notifications = [], scopes = [], frames = new Map(), scrolls = [], pickerEvents = [];
  let frameSequence = 0, mounted = false;
  const collectionData = page(collectionId, ids, { hasMore, nextCursor: hasMore ? "cursor-1" : null });
  const state = { activeView: "shortVideos", shortVideo: { mode, collectionId: mode === "collection" ? collectionId : "", current: null,
    collectionData: mode === "collection" ? collectionData : null, data: { videos: ids.map(video), total: ids.length },
    collections: [{ id: "A", name: "A", itemCount: ids.length }, { id: "B", name: "B", itemCount: 2 }], collectionsLoaded: true,
    source: "liked", sort: "published", query: "", author: "all", prevId: "", nextId: "", prevVideo: null, nextVideo: null } };
  const body = new Element("body"); body.connected = true;
  globalThis.document = { body, activeElement: null, createElement: tag => new Element(tag),
    createTextNode: text => { const node = new Element("#text"); node.textContent = text; return node; },
    querySelector: selector => body.querySelector(selector) };
  globalThis.window = { scrollY: 0, history: { length: 1, back() {} }, prompt: () => "Renamed", confirm: () => true,
    requestAnimationFrame(callback) { const handle = frameSequence++; frames.set(handle, callback); return handle; },
    cancelAnimationFrame: handle => frames.delete(handle), scrollTo: value => scrolls.push(value.top) };
  globalThis.CSS = { escape: String };
  let controller;
  const render = () => {
    renders.push({ view: state.activeView, collectionId: state.shortVideo.collectionId, current: state.shortVideo.current?.id || "" });
    if (mounted) body.replaceChildren(controller.renderCollectionPage());
  };
  const cards = { renderVideoCard(item) {
    const card = new Element("article"), thumb = new Element("button"); thumb.className = "short-video-thumb-open"; card.append(thumb); return card;
  } };
  controller = createShortVideoCollectionsController({
    state, render, createIcon: () => new Element("span"), ensureListCards: async () => cards, getListCards: () => cards,
    api(path, options) { const request = { path, options, ...deferred() }; requests.push(request); return request.promise; },
    onOpenVideo(item) { state.shortVideo.current = item; opens.push({ id: item.id, collectionId: state.shortVideo.collectionId, view: state.activeView }); return true; },
    onNavigationChange: () => notifications.push({ prev: state.shortVideo.prevId, next: state.shortVideo.nextId }),
    onScopeChange: () => scopes.push(true), loadFeed: () => {}, pushRoute() {}, replaceRoute() {}, setMainHeader() {}, showToast: value => toasts.push(value)
  });
  return { state, controller, body, requests, opens, renders, toasts, notifications, scopes, frames, scrolls, pickerEvents,
    mount() { mounted = true; render(); },
    removeButton(id) { return body.querySelectorAll(".short-video-collection-remove").find(button => button.dataset.videoId === id); },
    flushFrames() { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()); },
    close() { body.replaceChildren(); for (let i = 0; i < 3; i++) { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()); } }
  };
}

try {
  {
    const f = fixture(); f.mount(); f.removeButton("b").click();
    const open = f.controller.openCollection("B", { skipRoute: true });
    f.requests[1].resolve(page("B", ["b", "d"])); await open;
    const renders = f.renders.length;
    f.requests[0].resolve({ removed: true }); await settle();
    assert.deepEqual(f.state.shortVideo.collectionData.videos.map(item => item.id), ["b", "d"], "an A deletion cannot filter B's current dataset");
    assert.equal(f.state.shortVideo.collectionData.total, 2);
    assert.equal(f.state.shortVideo.collections.find(item => item.id === "A").itemCount, 2);
    assert.equal(f.renders.length, renders); assert.equal(f.toasts.length, 0); f.close();
  }
  {
    const f = fixture(); f.mount(); f.removeButton("b").click();
    f.state.shortVideo.current = video("a"); f.state.shortVideo.nextId = "b"; f.state.shortVideo.nextVideo = video("b");
    const renders = f.renders.length;
    f.requests[0].resolve({ removed: true }); await settle();
    assert.equal(f.state.shortVideo.nextId, "c", "a membership acknowledgement refreshes the surviving video's neighbors");
    assert.equal(f.renders.length, renders, "a late list control never rebuilds the player opened meanwhile");
    assert.equal(f.notifications.at(-1).next, "c"); f.close();
  }
  {
    const f = fixture({ ids: ["a", "b"], hasMore: true }); f.mount();
    const pending = f.controller.loadCollection("A", { append: true }); f.removeButton("b").click();
    f.requests[1].resolve({ removed: true }); await settle();
    f.requests[0].resolve(page("A", ["b", "late"], { total: 3 })); assert.equal(await pending, null);
    assert.deepEqual(f.state.shortVideo.collectionData.videos.map(item => item.id), ["a"], "an old GET cannot resurrect acknowledged membership deletion"); f.close();
  }
  {
    const f = fixture(); f.mount();
    const removeCollection = f.body.querySelectorAll("button").find(button => button.textContent === "删除清单");
    removeCollection.click();
    const next = f.controller.openCollection("B", { skipRoute: true }); f.requests[1].resolve(page("B", ["b"])); await next;
    const renders = f.renders.length;
    f.requests[0].resolve({ ok: true }); await settle();
    assert.equal(f.state.shortVideo.mode, "collection"); assert.equal(f.state.shortVideo.collectionId, "B");
    assert.equal(f.state.shortVideo.collectionData.collection.id, "B");
    assert.equal(f.state.shortVideo.collections.some(item => item.id === "A"), false);
    assert.equal(f.renders.length, renders); assert.equal(f.toasts.length, 0); f.close();
  }

  for (const reopenedReadSettlesFirst of [true, false]) {
    const f = fixture(); f.mount();
    f.body.querySelectorAll("button").find(button => button.textContent === "删除清单").click();
    assert.equal(f.requests[0].options.method, "DELETE");
    const other = f.controller.openCollection("B", { skipRoute: true });
    f.requests[1].resolve(page("B", ["b"])); await other;
    const reopened = f.controller.openCollection("A", { skipRoute: true });
    if (reopenedReadSettlesFirst) {
      f.requests[2].resolve(page("A", ["a"])); await reopened;
      assert.equal(f.state.shortVideo.collectionData.collection.id, "A");
    }
    f.requests[0].resolve({ ok: true }); await settle();
    assert.equal(f.state.shortVideo.mode, "feed", "deleting A exits A even if it was reopened while its deletion was in flight");
    assert.equal(f.state.shortVideo.collectionId, "");
    assert.equal(f.state.shortVideo.collectionData, null);
    assert.equal(f.state.shortVideo.collections.some(item => item.id === "A"), false);
    if (!reopenedReadSettlesFirst) {
      assert.equal(f.requests[2].options.signal.aborted, true);
      f.requests[2].resolve(page("A", ["a"])); await reopened;
      assert.equal(f.state.shortVideo.mode, "feed", "a read for deleted A cannot restore its route after the confirmed deletion");
      assert.equal(f.state.shortVideo.collectionData, null);
    }
    f.close();
  }

  {
    const f = fixture({ mode: "feed" });
    const first = f.controller.openCollection("A"); f.requests[0].resolve(page("A", ["a"])); await first; f.mount();
    f.body.querySelectorAll("button").find(button => button.textContent === "删除清单").click();
    const next = f.controller.openCollection("B", { skipRoute: true }); f.requests[2].resolve(page("B", ["b"])); await next;
    f.requests[1].resolve({ ok: true }); await settle();
    f.controller.returnToFeed();
    assert.equal(f.state.shortVideo.mode, "feed");
    assert.equal(f.state.shortVideo.collections.some(item => item.id === "A"), false, "a retained feed snapshot cannot resurrect an acknowledged deleted collection");
    f.close();
  }
  {
    const f = fixture(); f.mount();
    f.body.querySelectorAll("button").find(button => button.textContent === "重命名").click();
    f.body.querySelectorAll("button").find(button => button.textContent === "删除清单").click();
    assert.deepEqual(f.requests.map(({ options }) => options.method), ["PATCH", "DELETE"]);
    f.requests[1].resolve({ ok: true }); await settle();
    assert.equal(f.state.shortVideo.collections.some(item => item.id === "A"), false);
    f.requests[0].resolve({ collection: { id: "A", name: "Renamed", itemCount: 3 } }); await settle();
    assert.equal(f.state.shortVideo.collections.some(item => item.id === "A"), false, "a late rename receipt cannot return a deleted collection to the sidebar");
    f.close();
  }

  {
    const f = fixture();
    const read = f.controller.loadCollectionVideoDetail("b");
    const append = f.controller.loadCollection("A");
    f.state.shortVideo.current = video("a"); f.controller.forgetVideos(["b"]);
    f.requests[0].resolve({ video: video("b") }); f.requests[1].resolve(page("A", ["a", "b", "c"]));
    assert.equal(await read, null); assert.equal(await append, null);
    assert.deepEqual(f.state.shortVideo.collectionData.videos.map(item => item.id), ["a", "c"]);
    assert.equal(f.state.shortVideo.nextId, "c");
    const later = f.controller.loadCollection("A"); f.requests[2].resolve(page("A", ["a", "b", "c"])); await later;
    assert.deepEqual(f.state.shortVideo.collectionData.videos.map(item => item.id), ["a", "c"], "a deleted video cannot return through another cached response"); f.close();
  }
  {
    const f = fixture(); f.mount();
    const thumb = f.body.querySelector(".short-video-thumb-open"); thumb.click();
    f.requests[0].resolve({ video: video("a") }); await settle();
    f.controller.forgetVideos(["b"]); f.controller.returnFromCollectionVideo();
    assert.deepEqual(f.state.shortVideo.collectionData.videos.map(item => item.id), ["a", "c"], "the collection return window is pruned with its live data");
    f.state.activeView = "people"; f.flushFrames(); f.flushFrames();
    assert.equal(f.scrolls.length, 0, "restoration callbacks retain the controller's module/view owner"); f.close();
  }

  {
    const f = fixture({ mode: "feed" });
    await f.controller.showPicker(null, { createOnly: true });
    const overlay = f.body.querySelector(".short-video-collection-picker");
    const input = overlay.querySelector("input"), form = overlay.querySelector("form");
    const submit = name => { input.value = name; form.dispatchEvent(new Event("submit", { cancelable: true })); };
    submit(" Ａ  名称 ");
    f.requests[0].reject(new TypeError("回执丢失")); await settle();
    assert.equal(f.requests[0].options.body.name, "A 名称");
    assert.match(f.requests[0].options.body.idempotencyKey, /^[0-9a-f]{32}$/u);
    submit("A 名称");
    assert.deepEqual(f.requests[1].options.body, f.requests[0].options.body);
    f.requests[1].resolve({}); await settle();
    assert.equal(input.disabled, false, "a successful HTTP response without a receipt keeps the draft usable");
    submit("另一个名称");
    assert.equal(f.requests[2].options.body.name, "另一个名称");
    assert.notEqual(f.requests[2].options.body.idempotencyKey, f.requests[0].options.body.idempotencyKey);
    f.requests[2].reject(new TypeError("响应中断")); await settle();
    f.close();
  }

  for (const busy of [true, false]) {
    const f = fixture({ mode: "feed" });
    publishWebAccountChange("account:first");
    try {
      await f.controller.showPicker(null, { createOnly: true });
      const overlay = f.body.querySelector(".short-video-collection-picker");
      overlay.querySelector("input").value = "其他账号的草稿";
      overlay.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true }));
      publishWebAccountChange("account:second");
      if (busy) {
        f.requests[0].reject(Object.assign(new Error("busy"), { status: 503, retryable: true }));
        await new Promise(resolve => setTimeout(resolve, 160));
      } else {
        f.requests[0].resolve({ collection: { id: "older-account", name: "旧账号" } }); await settle();
      }
      assert.equal(f.requests.length, 1, "retired account must not reissue the create across a busy retry");
      assert.equal(f.state.shortVideo.collections.some(item => item.id === "older-account"), false);
    } finally {
      publishWebAccountChange("");
      f.close();
    }
  }

  console.log("short-video-collection-lifecycle: deletion, idempotent creation and account isolation passed");
} finally {
  Object.assign(globalThis, originalGlobals);
}
