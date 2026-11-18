import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { shouldHandleShortVideoShortcut } from "../public/modules/short-videos/playback-keyboard-policy.js";

// Execute the current page's registered handler, rather than a second copy of
// its dispatch logic. DOM targets and native activation are controlled here;
// no service, media files, database or browser profile is needed.
const source = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const handlerStart = source.indexOf('    window.addEventListener("keydown", (event) => {');
const handlerEnd = source.indexOf('    document.addEventListener("visibilitychange",', handlerStart);
assert(handlerStart >= 0 && handlerEnd > handlerStart, "the page must register its playback keyboard handler");
const handlerSource = source.slice(handlerStart, handlerEnd);
const clearScreenStart = source.indexOf("  function toggleClearScreen(");
const clearScreenEnd = source.indexOf("  function isShortVideoOverlayTarget(", clearScreenStart);
assert(clearScreenStart >= 0 && clearScreenEnd > clearScreenStart, "the page must own clear-screen entry and exit");
const clearScreenSource = source.slice(clearScreenStart, clearScreenEnd);

class Target {
  constructor(tag = "div", attributes = {}, parentElement = null) {
    this.tagName = tag;
    this.attributes = attributes;
    this.parentElement = parentElement;
    this.nodeType = 1;
  }
  closest(selector) {
    for (let item = this; item; item = item.parentElement) {
      if (selector.split(",").some((part) => item.matches(part.trim()))) return item;
    }
    return null;
  }
  matches(selector) {
    if (selector.startsWith(".")) return String(this.attributes.class || "").split(/\s+/).includes(selector.slice(1));
    if (selector.startsWith("[contenteditable]")) {
      return Object.hasOwn(this.attributes, "contenteditable") && this.attributes.contenteditable !== "false";
    }
    const attribute = selector.match(/^\[([^=\]]+)(?:=['"]([^'"]+)['"])?\]$/);
    if (attribute) return Object.hasOwn(this.attributes, attribute[1]) && (attribute[2] === undefined || this.attributes[attribute[1]] === attribute[2]);
    return this.tagName === selector;
  }
}

function fixture({ gallery = false, settings = false, search = false, picker = false, clearScreen = null } = {}) {
  const calls = [];
  const browser = clearScreen?.browser || { shortVideoRevealControls: () => calls.push("reveal") };
  const settingsOverlay = settings ? new Target("div", { class: "short-video-more-overlay" }) : null;
  const searchOverlay = search ? new Target("div", { class: "short-video-search-overlay" }) : null;
  const state = { activeView: "shortVideos", shortVideo: { current: { id: "fixture" } } };
  let handler;
  const overlaySelector = ".short-video-search-overlay, .short-video-author-sheet, .short-video-share-panel, .short-video-more-overlay";
  const script = clearScreen ? `${clearScreenSource}\n${handlerSource}\n({
    toggleClearScreen, revealShortVideoClearScreen, wasClearScreenJustRevealed
  });` : handlerSource;
  const clearActions = vm.runInNewContext(script, {
    window: { addEventListener: (name, callback) => { assert.equal(name, "keydown"); handler = callback; } },
    document: clearScreen?.document || {
      fullscreenElement: false,
      querySelector: selector => picker && selector === ".short-video-collection-picker" ? {} : null
    }, state, shortVideoWheelController: null,
    cancelShortVideoPanelLoading() {},
    shortVideoFullscreenController: null, cancelShortVideoFullscreen() {},
    els: { workGrid: { querySelector: (selector) => ({
      ".short-video-more-overlay": settingsOverlay,
      ".short-video-search-overlay": searchOverlay,
      ".short-video-browser": browser
    })[selector] || null } },
    shouldHandleShortVideoShortcut,
    isShortVideoOverlayTarget: (target) => Boolean(target?.closest?.(overlaySelector)),
    closePlaybackSettings: () => calls.push("close-settings"),
    closeShortVideoSearchOverlay: () => calls.push("close-search"),
    closeAuthorPanel: () => calls.push("close-author-panel"),
    closeOrRevealBrowser: () => calls.push("close-player-or-panel"),
    isGalleryPost: () => gallery,
    stepActiveGallery: (direction) => calls.push(`gallery:${direction}`),
    seekActiveVideo: (seconds) => calls.push(`seek:${seconds}`),
    openAdjacent: async (direction) => { calls.push(`adjacent:${direction}`); },
    toggleActivePlayer: () => calls.push("toggle-play"),
    toggleActiveMute: async () => { calls.push("toggle-mute"); return true; },
    toggleClearScreen: () => calls.push("toggle-clear"),
    toggleShortVideoFullscreen: () => calls.push("toggle-fullscreen"),
    showBrowserToast() {},
    showError: (error) => { throw error; },
    stopShortVideoSoundPreview: () => calls.push("stop-preview"),
    closeTransientPlayerControls: () => calls.push("close-transient-controls"),
    syncActiveControlBar: () => clearScreen?.syncControl(),
    showHome: () => calls.push("home"),
    Date: clearScreen?.clock || Date,
    SHORT_VIDEO_DOUBLE_TAP_WINDOW_MS: 520
  });
  const dispatch = (key, target = new Target(), options = {}) => {
    const event = {
      key, target, defaultPrevented: false, ...options,
      preventDefault() { this.defaultPrevented = true; }
    };
    handler(event);
    if (!event.defaultPrevented && (key === " " || key === "Enter") && target?.closest?.("button, a, summary, [role='button'], [role='switch']")) {
      calls.push("native-activate");
    }
    return event;
  };
  return { calls, dispatch, state, clearActions };
}

function clearScreenFixture({ gallery = false } = {}) {
  const body = new Target("body");
  const document = { activeElement: body, fullscreenElement: false };
  const browser = new Target("section", { class: "short-video-browser" }, body);
  const classes = new Set();
  browser.classList = { contains: (name) => classes.has(name), add: (name) => classes.add(name), remove: (name) => classes.delete(name) };
  browser.dataset = {};
  browser.contains = (target) => target?.closest(".short-video-browser") === browser;
  browser.shortVideoRevealControls = () => {};
  const panel = new Target("section", { class: "short-video-reel-panel is-current" }, browser);
  const stage = new Target("div", { class: "short-video-stage" }, panel);
  const trigger = new Target("button", { class: "short-video-control-clear", role: "switch" }, browser);
  const oldPanelTrigger = new Target("button", { class: "short-video-caption-author" }, panel);
  for (const element of [stage, trigger, oldPanelTrigger]) {
    element.isConnected = true;
    element.focus = () => { document.activeElement = element; };
  }
  browser.querySelector = (selector) => selector === ".short-video-reel-panel.is-current > .short-video-stage" ? stage : null;
  let now = 1000;
  const clock = { now: () => now };
  const isCleared = () => classes.has("is-clear-screen");
  const ariaCheckedHistory = [];
  const syncControl = () => {
    trigger.attributes["aria-checked"] = String(isCleared());
    ariaCheckedHistory.push(trigger.attributes["aria-checked"]);
  };
  const f = fixture({ gallery, clearScreen: { browser, document, clock, syncControl } });
  return { ...f, ...f.clearActions, document, panel, stage, trigger, oldPanelTrigger, ariaCheckedHistory, isCleared,
    press: (key) => f.dispatch(key, document.activeElement), advance: (ms) => { now += ms; } };
}

for (const tag of ["button", "a"]) {
  const f = fixture();
  const focusedControl = new Target(tag);
  f.dispatch("ArrowDown", focusedControl);
  f.dispatch("ArrowUp", focusedControl);
  f.dispatch("ArrowRight", focusedControl);
  f.dispatch("ArrowLeft", focusedControl);
  f.dispatch("m", focusedControl);
  f.dispatch("F", focusedControl);
  f.dispatch("j", focusedControl);
  f.dispatch("Escape", focusedControl);
  assert.deepEqual(f.calls.filter((call) => call !== "reveal"), [
    "adjacent:1", "adjacent:-1", "seek:5", "seek:-5", "toggle-mute", "toggle-fullscreen", "toggle-clear", "close-player-or-panel"
  ], `playback shortcuts remain usable after focusing a ${tag}`);
}

for (const target of [new Target("button"), new Target("span", {}, new Target("button")), new Target("a"), new Target("summary"), new Target("div", { role: "button" }), new Target("div", { role: "switch" })]) {
  const f = fixture();
  const event = f.dispatch(" ", target);
  assert.equal(event.defaultPrevented, false, "Space keeps the control's native activation");
  assert.deepEqual(f.calls, ["native-activate"], "Space must not both pause and activate the focused control");
  f.calls.length = 0;
  f.dispatch("Enter", target);
  assert.deepEqual(f.calls, ["native-activate"], "Enter must retain exactly one native activation");
}

for (const target of [
  new Target("input"), new Target("textarea"), new Target("select"),
  new Target("div", { role: "slider" }), new Target("div", { role: "textbox" }),
  new Target("span", {}, new Target("div", { contenteditable: "" })),
  new Target("span", {}, new Target("div", { contenteditable: "plaintext-only" })),
  new Target("button", {}, new Target("div", { role: "menu" })),
  new Target("button", { role: "tab" }), new Target("div", { role: "listbox" })
]) {
  const f = fixture();
  for (const key of ["ArrowDown", "ArrowLeft", "PageUp", "m", "f", "j", "Escape"]) {
    assert.equal(f.dispatch(key, target).defaultPrevented, false);
  }
  assert.deepEqual(f.calls, [], "inputs, sliders and composite widgets own their keys");
}

for (const options of [{ defaultPrevented: true }, { isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) {
  const f = fixture();
  f.dispatch("ArrowDown", new Target("button"), options);
  assert.deepEqual(f.calls, [], "modified, composing and already handled navigation must not switch videos");
}

{
  const f = fixture({ gallery: true, picker: true });
  for (const key of ["ArrowDown", "ArrowRight", " ", "j", "f", "Escape"]) {
    assert.equal(f.dispatch(key, new Target("body")).defaultPrevented, false,
      "the picker keeps playback shortcuts inoperative even if a focused option becomes disabled");
  }
  assert.deepEqual(f.calls, []);
}

{
  const f = fixture();
  f.dispatch("M", new Target("button"), { shiftKey: true });
  assert.deepEqual(f.calls, ["reveal", "toggle-mute"], "uppercase letter shortcuts stay usable");
  f.calls.length = 0;
  f.dispatch(" ");
  assert.deepEqual(f.calls, ["reveal", "toggle-play"], "Space on the player toggles playback once");
  f.calls.length = 0;
  f.dispatch("ArrowDown", { nodeType: 3, parentElement: new Target("button") });
  assert.deepEqual(f.calls, ["reveal", "adjacent:1"], "text-node targets resolve their containing control");
}

{
  const f = fixture({ gallery: true });
  f.dispatch("ArrowRight", new Target("button"));
  assert.deepEqual(f.calls, ["reveal", "gallery:1"], "gallery arrows move images instead of seeking video");
}

{
  const f = fixture({ gallery: true });
  const progress = new Target("div", { class: "short-video-gallery-progress", role: "tablist" });
  const segment = new Target("button", { role: "tab" }, progress);
  f.dispatch("ArrowRight", segment);
  assert.deepEqual(f.calls, [], "the timeline owns horizontal gallery navigation");
  f.dispatch("j", segment);
  f.dispatch("Escape", segment);
  f.dispatch(" ", segment);
  assert.deepEqual(f.calls.filter(call => call !== "reveal"), ["toggle-clear", "close-player-or-panel", "native-activate"],
    "focusing a gallery segment retains viewing shortcuts and native button activation");
}

for (const gallery of [false, true]) {
  const f = clearScreenFixture({ gallery });
  f.trigger.focus();
  f.toggleClearScreen();
  assert(f.isCleared(), "activating the clear-screen control hides the controls");
  assert.equal(f.document.activeElement, f.stage, "the stage receives focus before the control is hidden");
  assert.equal(f.trigger.attributes["aria-checked"], "true");

  assert(f.press("Escape").defaultPrevented);
  assert.equal(f.isCleared(), false);
  assert.equal(f.document.activeElement, f.trigger, "Escape returns focus to the same connected clear-screen control");
  assert.equal(f.trigger.attributes["aria-checked"], "false");
  assert.equal(f.wasClearScreenJustRevealed(f.stage), false, "keyboard exit leaves the next pointer click available");

  f.oldPanelTrigger.focus();
  f.press("j");
  assert.equal(f.document.activeElement, f.stage);
  f.press("J");
  assert.equal(f.document.activeElement, f.oldPanelTrigger, "J returns focus to the original caption control");
  assert.equal(f.isCleared(), false);
  assert.equal(f.wasClearScreenJustRevealed(f.stage), false);
  assert.deepEqual(f.ariaCheckedHistory, ["true", "false", "true", "false"],
    "both shortcuts use the same control state sync when entering and restoring the player");
  assert.equal(f.calls.filter(call => call === "stop-preview").length, 2,
    "each clear-screen entry closes a preview; revealing the controls does not affect playback again");
  assert(!f.calls.includes("home"), "restoring the controls must not close the player");
}

{
  const f = clearScreenFixture({ gallery: true });
  f.trigger.focus();
  f.toggleClearScreen();
  assert.equal(f.revealShortVideoClearScreen(f.stage), true);
  assert.equal(f.document.activeElement, f.stage, "clicking the stage to reveal controls keeps focus on the media");
  assert.equal(f.wasClearScreenJustRevealed(f.stage), true, "the reveal click protects playback from a following staged tap");
  assert.equal(f.revealShortVideoClearScreen(f.stage), false, "a second click does not reveal already visible controls");
  assert.deepEqual(f.ariaCheckedHistory, ["true", "false"]);
  f.advance(1000);
  assert.equal(f.wasClearScreenJustRevealed(f.stage), false, "a cleared reveal guard cannot consume a later click");
}

for (const removeTrigger of [true, false]) {
  const f = clearScreenFixture({ gallery: true });
  f.oldPanelTrigger.focus();
  f.press("j");
  if (removeTrigger) {
    f.oldPanelTrigger.isConnected = false;
    f.oldPanelTrigger.parentElement = null;
  } else {
    f.panel.attributes.class = "short-video-reel-panel is-ghost-panel";
    f.panel.attributes.inert = "";
  }
  f.press("Escape");
  assert.equal(f.isCleared(), false);
  assert.equal(f.document.activeElement, f.stage, "an obsolete or background trigger must not reclaim focus");
  assert.equal(f.trigger.attributes["aria-checked"], "false");
}

{
  const f = fixture({ settings: true });
  f.dispatch("ArrowDown", new Target("button"));
  f.dispatch("J", new Target("button"));
  assert.deepEqual(f.calls, [], "an open settings/share modal blocks background reel navigation");
  f.dispatch("Escape", new Target("button"));
  assert.deepEqual(f.calls, ["close-settings"], "Escape closes the modal once before the player");
  f.calls.length = 0;
  f.dispatch("Escape", new Target("button"), { isComposing: true });
  assert.deepEqual(f.calls, [], "IME Escape must not close the modal");
}

{
  const f = fixture();
  const authorPanel = new Target("section", { class: "short-video-author-panel", role: "dialog" });
  const sheet = new Target("div", { class: "short-video-author-sheet" }, authorPanel);
  const comments = new Target("section", { class: "short-video-comments" }, sheet);
  const panelButton = new Target("button", {}, comments);
  f.dispatch("ArrowDown", panelButton);
  f.dispatch("m", panelButton);
  f.dispatch("J", panelButton);
  assert.deepEqual(f.calls, [], "author/comment panels own their navigation keys");
  f.dispatch("Escape", panelButton);
  assert.deepEqual(f.calls, ["close-author-panel"], "Escape closes the actual desktop author/comment panel without exiting playback");
}

{
  const f = fixture({ search: true });
  const searchButton = new Target("button");
  f.dispatch("ArrowDown", searchButton);
  assert.deepEqual(f.calls, [], "an open search modal blocks background navigation even before focus moves");
  f.dispatch("Escape", searchButton);
  assert.deepEqual(f.calls, ["close-search"], "a bubbling search Escape must close search rather than return home");
  f.calls.length = 0;
  f.dispatch("Escape", searchButton, { defaultPrevented: true });
  assert.deepEqual(f.calls, [], "locally handled search Escape must not close twice");
}

{
  const f = fixture();
  const shareOverlay = new Target("div", { class: "short-video-more-overlay short-video-share-overlay" });
  const shareButton = new Target("button", {}, shareOverlay);
  f.dispatch("ArrowDown", shareButton);
  assert.deepEqual(f.calls, [], "share controls must not navigate the reel");
  f.dispatch("Escape", shareButton);
  assert.deepEqual(f.calls, ["close-settings"], "a bubbling share Escape uses its actual more-overlay close path");
  f.calls.length = 0;
  const unrelatedOverlayButton = new Target("button", {}, new Target("div", { class: "short-video-share-panel" }));
  f.dispatch("Escape", unrelatedOverlayButton);
  assert.deepEqual(f.calls, [], "unknown/legacy overlay targets must never fall through to return home");
}

{
  const f = fixture();
  f.state.activeView = "home";
  f.dispatch("ArrowDown", new Target("button"));
  assert.deepEqual(f.calls, [], "the inactive player must not handle keys from another view");
}

console.log("short-video keyboard verification passed");
