import assert from "node:assert/strict";
import { createShortVideoCommentsView } from "../public/modules/short-videos/comments-view.js";

// Actual comments module with controlled native events, focus, requests and
// timers. No server, downloader, database or user comments are accessed.
class Element extends EventTarget {
  constructor(tag, metrics) {
    super(); this.tagName = tag.toUpperCase(); this.metrics = metrics; this.children = []; this.attributes = new Map();
    this.parentElement = null; this.className = ""; this.ownText = ""; this.value = ""; this.scrollTop = 0;
    this.dataset = new Proxy({}, { set: (object, key, value) => { metrics.writes++; object[key] = value; return true; } });
    this.style = new Proxy({}, { set: (object, key, value) => { metrics.writes++; object[key] = value; return true; } });
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      toggle: (name, force) => {
        metrics.writes++;
        const names = new Set(this.className.split(/\s+/).filter(Boolean)), active = force ?? !names.has(name);
        if (active) names.add(name); else names.delete(name);
        this.className = [...names].join(" "); return active;
      }
    };
  }
  get isConnected() { return this.connected || Boolean(this.parentElement?.isConnected); }
  get textContent() { return this.ownText + this.children.map(node => node.textContent).join(""); }
  set textContent(value) {
    this.metrics.writes++; this.children.forEach(node => { node.parentElement = null; }); this.children = []; this.ownText = String(value);
  }
  set innerHTML(value) { assert.equal(value, ""); this.textContent = value; }
  setAttribute(name, value) { this.metrics.writes++; this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.metrics.writes++; this.attributes.delete(name); }
  append(...nodes) { nodes.forEach(node => { node.remove(); node.parentElement = this; this.children.push(node); this.metrics.writes++; }); }
  remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(node => node !== this); this.parentElement = null; this.metrics.writes++; } }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  querySelectorAll(selector) {
    const matches = node => selector.startsWith(".") ? node.classList.contains(selector.slice(1)) : node.tagName.toLowerCase() === selector;
    return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { if (this.isConnected) { this.metrics.focuses.push(this); document.activeElement = this; } }
  click() { if (!this.disabled) this.dispatchEvent(new Event("click", { cancelable: true })); }
  requestSubmit() { this.dispatchEvent(new Event("submit", { cancelable: true })); }
}
const settle = async () => { for (let turn = 0; turn < 16; turn++) await Promise.resolve(); };
const comment = (id, body = id) => ({ id, body, createdAt: "2026-10-27T00:00:00Z" });

function fixture({ factory = createShortVideoCommentsView, defaultOwner = false, current = true, copy = null } = {}) {
  const metrics = { created: 0, writes: 0, focuses: [] }, requests = [], toasts = [], external = [], timers = new Map();
  let sequence = 0;
  globalThis.document = {
    activeElement: null,
    createElement: tag => { metrics.created++; return new Element(tag, metrics); },
    createTextNode: text => { const node = new Element("#text", metrics); node.textContent = text; return node; }
  };
  globalThis.window = {
    setTimeout(callback, delay) { const id = sequence++; timers.set(id, { callback, delay }); return id; },
    clearTimeout: id => timers.delete(id)
  };
  const root = new Element("root", metrics), panel = new Element("section", metrics); root.connected = true; root.append(panel);
  const owner = { current };
  const render = factory({
    api(path, options = {}) {
      let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      // The request deliberately remains settleable after abort to verify that
      // ownership also protects adapters which do not honor cancellation.
      requests.push({ path, options, resolve, reject, promise }); return promise;
    },
    copyShortVideoValue: copy || (async (...args) => external.push(["copy", ...args])),
    createIcon: () => new Element("i", metrics), formatCompact: String, formatLocalCommentDate: String, formatNumber: String,
    localShortVideoUrl: () => "/fixture/local", openDouyinLink: video => external.push(["open", video.id]),
    originalDouyinUrl: () => "/fixture/original", showBrowserToast: value => toasts.push(value)
  });
  const mount = (id) => {
    const wrap = defaultOwner ? render({ id }) : render({ id }, {
      isCurrent: () => owner.current && panel.isConnected && panel.dataset.closing !== "1"
    });
    panel.append(wrap);
    const textarea = wrap.querySelector("textarea"), form = wrap.querySelector("form");
    const edit = (value) => { textarea.value = value; textarea.dispatchEvent(new Event("input")); };
    const unmount = () => { wrap.shortVideoDisposeComments(); wrap.remove(); };
    return { wrap, textarea, form, submit: form.querySelector("button"), edit, unmount };
  };
  const view = mount("A");
  const { wrap, textarea, form, edit } = view;
  const sync = wrap.querySelector(".short-video-comments-remote-actions").children[0];
  const localIds = () => wrap.querySelectorAll(".short-video-local-comment").filter(node => !node.classList.contains("is-remote")).map(node => node.dataset.commentId);
  const remoteText = () => wrap.querySelector(".short-video-remote-comment-list").textContent;
  const snapshot = () => ({ created: metrics.created, writes: metrics.writes, focuses: metrics.focuses.length,
    toasts: [...toasts], requests: requests.length, value: textarea.value, localIds: localIds(), remote: remoteText() });
  const post = (value = "new draft") => { edit(value); form.requestSubmit(); };
  const close = () => { wrap.shortVideoDisposeComments(); panel.remove(); };
  const externalFocus = () => { const node = new Element("input", metrics); root.append(node); node.focus(); return node; };
  return { ...view, root, panel, owner, mount, sync, metrics, requests, toasts, external, timers,
    localIds, remoteText, snapshot, post, close, externalFocus };
}

async function assertNewMutationSurvivesOldRead(factory = createShortVideoCommentsView) {
  const f = fixture({ factory }); f.post();
  f.requests[1].resolve({ comment: comment("new"), comments: [comment("new")] }); await settle();
  assert.deepEqual(f.localIds(), ["new"], "a successful post becomes visible before the initial read finishes");
  f.requests[0].resolve({ comments: [comment("old")], remoteComments: [comment("remote")] }); await settle();
  assert.deepEqual(f.localIds(), ["new"], "an older read cannot overwrite a successful local mutation");
  assert.match(f.remoteText(), /remote/, "the read can still initialize independent remote comments");
  f.close();
}
await assertNewMutationSurvivesOldRead();

async function assertConcurrentPostKeepsDeletion(factory = createShortVideoCommentsView) {
  for (const deleteFirst of [true, false]) {
    const f = fixture({ factory }); f.requests[0].resolve({ comments: [comment("A"), comment("B")] }); await settle();
    f.post("C"); const remove = f.wrap.querySelector(".short-video-local-comment-delete"); remove.click(); remove.click();
    const postReply = { comment: comment("C"), comments: [comment("C"), comment("A"), comment("B")] };
    const deleteReply = { deletedId: "A", comments: [comment("C"), comment("B")] };
    if (deleteFirst) {
      f.requests[2].resolve(deleteReply); await settle();
      assert.deepEqual(f.localIds(), ["B"], "a delete patches its own item while the independent post awaits acknowledgement");
      f.requests[1].resolve(postReply);
    } else {
      f.requests[1].resolve(postReply); await settle(); f.requests[2].resolve(deleteReply);
    }
    await settle();
    assert.deepEqual(f.localIds(), ["C", "B"], "a late post cannot resurrect a concurrently deleted comment");
    assert.equal(f.toasts.length, 2, "both successful user operations are acknowledged"); f.close();
  }
}
await assertConcurrentPostKeepsDeletion();

async function assertConcurrentDeletesKeepBothResults(factory = createShortVideoCommentsView) {
  for (const reverse of [true, false]) {
    const f = fixture({ factory }); f.requests[0].resolve({ comments: [comment("A"), comment("B")] }); await settle();
    const [a, b] = f.wrap.querySelectorAll(".short-video-local-comment-delete"); a.click(); a.click(); b.click(); b.click();
    const replies = [{ deletedId: "A", comments: [comment("B")] }, { deletedId: "B", comments: [] }];
    const first = reverse ? 1 : 0, last = 1 - first;
    f.requests[first + 1].resolve(replies[first]); await settle();
    assert.deepEqual(f.localIds(), [reverse ? "A" : "B"], "each response removes only its acknowledged item");
    f.requests[last + 1].resolve(replies[last]); await settle();
    assert.deepEqual(f.localIds(), [], "out-of-order delete snapshots cannot resurrect another deleted comment");
    assert.equal(f.toasts.length, 2); f.close();
  }
}
await assertConcurrentDeletesKeepBothResults();

async function assertExposedPendingPostCanStayDeleted(factory = createShortVideoCommentsView) {
  const f = fixture({ factory }); f.post("C");
  // The server has inserted C, but the post response is delayed while a read
  // exposes C and the user deletes it. Both server operations still succeed.
  f.requests[0].resolve({ comments: [comment("C"), comment("A")] }); await settle();
  const remove = f.wrap.querySelector(".short-video-local-comment-delete"); remove.click(); remove.click();
  f.requests[2].resolve({ deletedId: "C", comments: [comment("A")] }); await settle();
  f.requests[1].resolve({ comment: comment("C"), comments: [comment("C"), comment("A")] }); await settle();
  assert.deepEqual(f.localIds(), ["A"], "a posted item exposed by a read and then deleted cannot return with its delayed post response");
  assert.equal(f.toasts.length, 2); f.close();
}
await assertExposedPendingPostCanStayDeleted();

{
  const f = fixture();
  const original = "还没发送\n🙂";
  f.edit(original);
  f.unmount();
  const other = f.mount("B");
  assert.equal(other.textarea.value, "", "another work starts with its own draft");
  other.edit("另一个草稿");
  other.unmount();
  const restored = f.mount("A");
  assert.equal(restored.textarea.value, original, "returning to a work restores the exact unsent text");
  assert.deepEqual(f.requests.map(({ options }) => options.method || "GET"), ["GET", "GET", "GET"],
    "restoring drafts never generates a mutation");
  restored.edit("");
  restored.unmount();
  const cleared = f.mount("A");
  assert.equal(cleared.textarea.value, "", "explicitly deleting text removes the saved draft");
  cleared.unmount();
  const otherAgain = f.mount("B");
  assert.equal(otherAgain.textarea.value, "另一个草稿", "a different work's draft is still present");
  otherAgain.unmount();
  f.close();
}

for (const editAfterSubmit of [false, true]) {
  const f = fixture();
  f.post("已提交的内容");
  if (editAfterSubmit) {
    f.edit("更改中");
    f.edit("已提交的内容");
  }
  f.requests[1].resolve({ comment: comment("saved") });
  await settle();
  f.unmount();
  const restored = f.mount("A");
  assert.equal(restored.textarea.value, editAfterSubmit ? "已提交的内容" : "",
    "a successful response clears only the submitted edit, even when newer text looks identical");
  restored.unmount();
  f.close();
}

for (const stale of [false, true]) {
  const f = fixture();
  f.post("没有确认发送");
  if (stale) {
    f.unmount();
    f.edit("已失去所有权的输入");
    f.requests[1].resolve({ comment: comment("late") });
  } else {
    f.requests[1].reject(new Error("missing confirmation"));
  }
  await settle();
  f.unmount();
  const restored = f.mount("A");
  assert.equal(restored.textarea.value, "没有确认发送", "an unowned response or failed post leaves the draft available");
  assert.equal(f.requests.filter(({ options }) => options.method === "POST").length, 1, "reopening never retries a post");
  restored.unmount();
  f.close();
}

for (const action of ["dispose", "rerender", "timeout"]) {
  const f = fixture(); f.requests[0].resolve({ comments: [comment("existing")] }); await settle();
  const remove = f.wrap.querySelector(".short-video-local-comment-delete"); remove.click();
  const callback = f.timers.get(0).callback;
  if (action === "dispose") f.wrap.shortVideoDisposeComments();
  if (action === "rerender") { f.post(); f.requests[1].resolve({ comments: [comment("new")] }); await settle(); }
  if (action === "timeout") { f.timers.delete(0); callback(); }
  assert.equal(f.timers.size, 0, `${action} releases confirmation timers`);
  if (action !== "timeout") {
    const before = f.snapshot(); callback(); assert.deepEqual(f.snapshot(), before, "an already queued canceled timer cannot write stale nodes");
    remove.dispatchEvent(new Event("click")); await settle(); assert.deepEqual(f.snapshot(), before, "old remove buttons cannot issue a mutation");
  }
  f.close();
}
{
  const f = fixture({ current: false }); assert.equal(f.requests.length, 0, "an invalid owner does not start the initial request"); f.close();
}

delete globalThis.document; delete globalThis.window;
console.log("Short-video comment deletion and draft ownership passed.");
