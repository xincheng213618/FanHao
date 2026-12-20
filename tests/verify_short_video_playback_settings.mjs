import assert from "node:assert/strict";
import { createShortVideoPlaybackSettings } from "../public/modules/short-videos/playback-settings.js";
import { formatPlaybackRate, normalizePlaybackRate } from "../public/modules/short-videos/state.js";

// Render the actual settings module with a small DOM/event double. There is no
// service, real media, browser profile, local storage or database in this test.
class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.dataset = {};
    this.className = "";
    this.ownText = "";
    this.classList = {
      contains: (name) => this.className.split(/\s+/).includes(name),
      toggle: (name, force) => {
        const enabled = force ?? !this.classList.contains(name);
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        if (enabled) classes.add(name);
        else classes.delete(name);
        this.className = [...classes].join(" ");
        return enabled;
      },
      add: (...names) => names.forEach((name) => this.classList.toggle(name, true))
    };
  }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(""); }
  get isConnected() { return this.connected || Boolean(this.parentElement?.isConnected); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      this.parentElement = null;
    }
  }
  querySelectorAll(selector) {
    const matches = (node) => selector.startsWith(".")
      ? node.classList.contains(selector.slice(1))
      : node.tagName.toLowerCase() === selector;
    return this.children.flatMap((child) => [
      ...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { document.activeElement = this; }
  click() { if (!this.disabled) this.dispatchEvent(new Event("click")); }
}

function fixture({ rate = 1.5, gallery = false, speedOnlyDeps = false, requestShare, requestCollection } = {}) {
  globalThis.document = {
    activeElement: null,
    createElement: (tag) => new Element(tag),
    createTextNode: (text) => { const node = new Element("#text"); node.textContent = text; return node; }
  };
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  const browser = new Element("div");
  browser.connected = true;
  const trigger = new Element("button");
  browser.append(trigger);
  const video = { id: "settings-fixture", gallery, actions: {} };
  const state = { shortVideo: { current: video, playbackRate: rate, autoNext: false } };
  const calls = { closed: [], cleared: [], rates: [], isolation: [], fullPlayerReads: 0 };
  const deps = {
    state, playbackRates: [0.5, 0.75, 1, 1.25, 1.5, 2], normalizePlaybackRate, formatPlaybackRate,
    getBrowser: () => browser,
    getWorkGrid: () => browser,
    isGalleryPost: (item) => Boolean(item?.gallery),
    createIcon: () => new Element("span"),
    isolateShortVideoTransientModal: (overlay) => calls.isolation.push(overlay),
    bindShortVideoModalFocusLoop() {},
    focusShortVideoTransientModal: (_sheet, target) => target.focus(),
    closePlaybackSettings: (overlay, options) => {
      const isolated = calls.isolation.at(-1);
      calls.closed.push({ overlay, options, connectedIsolation: isolated?.isConnected ? isolated : null });
      overlay.remove();
    },
    setPlaybackRate: (value) => { state.shortVideo.playbackRate = value; calls.rates.push(value); },
    activePlayer: () => {
      calls.fullPlayerReads += 1;
      assert(!speedOnlyDeps, "the compact picker must not construct unrelated player/file actions");
      return null;
    },
    originalDouyinUrl: () => {
      assert(!speedOnlyDeps, "the compact picker must not resolve sharing/file actions");
      return "";
    },
    syncShortVideoFullscreenControl() {},
    syncActivePlaybackMode() {}, writeAutoNextPreference() {},
    showBrowserToast() {},
    toggleClearScreen: options => calls.cleared.push({ options, overlay: browser.querySelector(".short-video-more-overlay") }),
    toggleShortVideoFullscreen() {},
    isCurrentShortVideo: () => true,
    deleteShortVideo: async () => { throw new Error("unexpected delete"); },
    runShortVideoLocalAction: () => { throw new Error("unexpected local-file action"); },
    openAdjacent: async () => { throw new Error("unexpected navigation"); },
    openDouyinLink: () => { throw new Error("unexpected external navigation"); },
    openPlayerCollectionPicker: requestCollection || (() => { throw new Error("unexpected collection picker"); }),
    shareShortVideo: requestShare || (() => { throw new Error("unexpected sharing"); }),
    toggleShortVideoDislike: async () => { throw new Error("unexpected dislike"); },
    loadVideos: async () => { throw new Error("unexpected loading"); },
    showError: (error) => { throw error; }
  };
  const show = createShortVideoPlaybackSettings(deps);
  const overlay = () => browser.querySelector(".short-video-more-overlay");
  return { browser, trigger, video, state, calls, show, overlay };
}

const previousDocument = globalThis.document;
const previousWindow = globalThis.window;
try {
  {
    const f = fixture({ speedOnlyDeps: true });
    f.show(f.video, { trigger: f.trigger, speedOnly: true });
    const overlay = f.overlay();
    const sheet = overlay.querySelector(".short-video-more-sheet");
    const rates = sheet.querySelector(".short-video-speed-grid").querySelectorAll("button");
    assert.equal(f.calls.fullPlayerReads, 0);
    assert.deepEqual(f.calls.isolation, [overlay]);
    rates[5].click();
    assert.deepEqual(f.calls.rates, [2]);
    assert.equal(f.state.shortVideo.playbackRate, 2);
    assert.equal(f.overlay(), null, "selecting a rate immediately closes compact mode");
  }

  {
    const f = fixture({ speedOnlyDeps: true, rate: 1 });
    f.show(f.video, { trigger: f.trigger, speedOnly: true });
    f.overlay().click();
    assert.equal(f.overlay(), null, "backdrop click dismisses compact mode");
    assert.deepEqual(f.calls.rates, [], "dismissing never changes speed");
  }

  {
    const f = fixture({ speedOnlyDeps: true });
    f.show(f.video, { trigger: f.trigger, speedOnly: true });
    const firstOverlay = f.overlay();
    const secondTrigger = new Element("button");
    f.browser.append(secondTrigger);
    f.show(f.video, { trigger: secondTrigger, speedOnly: true });
    assert.equal(f.calls.closed[0].overlay, firstOverlay);
    assert.equal(f.calls.closed[0].connectedIsolation, f.overlay(), "replacement settings acquires isolation before dismissal of the old sheet");
    assert.equal(firstOverlay.isConnected, false);
  }

  {
    const f = fixture();
    f.show(f.video, { trigger: f.trigger });
    const overlay = f.overlay();
    assert.equal(f.calls.fullPlayerReads, 1);
    const rates = overlay.querySelector(".short-video-speed-grid").querySelectorAll("button");
    rates[2].click();
    assert.equal(f.overlay(), overlay, "the full settings menu remains open after speed selection");
  }

  {
    const requests = [];
    const f = fixture({ requestShare: (...args) => requests.push(args) });
    f.show(f.video, { trigger: f.trigger });
    const settings = f.overlay();
    const share = settings.querySelectorAll(".short-video-more-action").find(button => button.querySelector("b")?.textContent === "分享作品");
    assert(share);
    share.click();
    assert.deepEqual(requests, [[f.video, { trigger: f.trigger }]], "Share uses the original settings trigger for final focus return");
    assert.equal(f.overlay(), settings, "requesting share leaves the old settings mounted while the module loads");
    assert.deepEqual(f.calls.closed, []);
  }

  for (const gallery of [false, true]) {
    const f = fixture({ gallery, requestCollection: (video, options) => {
      assert.equal(video, f.video);
      assert.deepEqual(options, { trigger: f.trigger, playerBrowser: f.browser });
      assert.equal(f.overlay(), overlay, "the picker takes ownership before More releases playback");
      return true;
    } });
    f.show(f.video, { trigger: f.trigger });
    const overlay = f.overlay();
    const collection = overlay.querySelector(".is-collection");
    collection.click();
    assert.equal(f.overlay(), null);
  }

  for (const gallery of [false, true]) {
    const f = fixture({ gallery });
    f.show(f.video, { trigger: f.trigger });
    const overlay = f.overlay();
    const clear = overlay.querySelectorAll(".short-video-more-action").find(button => button.querySelector("b")?.textContent === "清屏播放");
    assert(clear);
    clear.click();
    assert.deepEqual(f.calls.cleared, [{ options: { returnFocus: f.trigger }, overlay: null }],
      "clear screen closes settings first and carries forward the original settings trigger");
  }

  {
    const f = fixture({ gallery: true });
    f.show(f.video, { trigger: f.trigger, speedOnly: true });
    const overlay = f.overlay();
    assert.equal(overlay.querySelector(".short-video-speed-section"), null, "gallery music has no speed control");
    assert.equal(f.state.shortVideo.playbackRate, 1.5);
    assert.deepEqual(f.calls.rates, []);
  }
} finally {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}

console.log("Short-video playback speed, menu dismissal, replacement and collection handoff passed.");
