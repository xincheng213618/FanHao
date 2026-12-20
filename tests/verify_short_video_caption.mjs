import assert from "node:assert/strict";
import { createShortVideoCaptionText, captionTitleWithTags } from "../public/modules/short-videos/caption-text.js";
import { normalizeShortVideoTopic } from "../public/modules/short-videos/state.js";

class Element extends EventTarget {
  constructor(tag) {
    super(); this.tagName = tag.toUpperCase(); this.nodeType = tag === "#text" ? 3 : 1;
    this.parentNode = null; this.children = []; this.attributes = new Map(); this.dataset = {}; this.className = "";
    this.ownText = "";
  }
  get textContent() { return this.ownText + this.children.map(node => node.textContent).join(""); }
  set textContent(value) {
    this.children.slice().forEach(node => node.remove()); this.ownText = String(value);
  }
  set innerHTML(_value) { throw new Error("captions must never write HTML"); }
  append(...nodes) { nodes.forEach(node => this.insertBefore(node, null)); }
  insertBefore(node, anchor) {
    if (node === anchor) return node;
    node.remove();
    const index = anchor ? this.children.indexOf(anchor) : this.children.length;
    assert(index >= 0); this.children.splice(index, 0, node); node.parentNode = this; return node;
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter(node => node !== this);
    }
    this.parentNode = null;
  }
}

const previous = globalThis.document;
try {
  const nodes = [];
  globalThis.document = {
    createElement(tag) { assert(!["video", "audio", "script"].includes(tag)); const node = new Element(tag); nodes.push(node); return node; },
    createTextNode(text) { const node = new Element("#text"); node.textContent = text; return node; }
  };
  const paragraph = new Element("p");
  const video = { title: "<script>alert(1)</script> #安全", tags: ["安全"] };
  const appendCaptionText = createShortVideoCaptionText({ normalizeTopic: normalizeShortVideoTopic });
  appendCaptionText(paragraph, captionTitleWithTags(video), video);
  assert(paragraph.textContent.includes("<script>"));
  assert(!nodes.some(node => node.tagName === "SCRIPT"));
} finally {
  if (previous === undefined) delete globalThis.document; else globalThis.document = previous;
}
