import assert from "node:assert/strict";
import fs from "node:fs";
import { runGalleryReaderFixture } from "./verify_web_gallery_requests.mjs";

// Native image loading in private Chromium, actual queue/CSS and synthetic SVGs.
// A decoded image must occupy visible pixels below the sticky reader toolbar;
// src/complete on a distant or empty image cannot satisfy this fixture.
const source = fs.readFileSync(new URL("../public/modules/content-index/gallery-renderer.js", import.meta.url), "utf8");
assert.equal((await runGalleryReaderFixture({ casePattern: "reader loading reaches visible images" })).checks, 3);
assert.equal((await runGalleryReaderFixture({ casePattern: "reader loading discards queued images" })).checks, 2);
assert.equal((await runGalleryReaderFixture({ casePattern: "reader fallback window" })).checks, 3);
const marker = '    img.loading = "eager";';
assert.equal(source.split(marker).length, 2, "negative must target the application queue's native-loading decision");
await assert.rejects(() => runGalleryReaderFixture({
  casePattern: "reader loading reaches visible images after delayed scroll notifications",
  sourceOverrides: { "/modules/content-index/gallery-renderer.js": source.replace(marker, '    img.loading = "lazy";') }
}), { name: "AssertionError", message: /late preload notifications must not block a visible image/ });
console.log("PASS negative control detects queue slots blocked by native lazy loading");
const retire = "if (pending && !pending.keepQueued) {";
assert.equal(source.split(retire).length, 2, "negative must target queued preload retirement");
await assert.rejects(() => runGalleryReaderFixture({
  casePattern: "reader loading discards queued images after fast jumps observer",
  sourceOverrides: { "/modules/content-index/gallery-renderer.js": source.replace(retire, "if (false) {") }
}), { name: "AssertionError", message: /leaving a preload window must discard its unstarted full-size requests/ });
console.log("PASS negative control detects abandoned queued image requests");
console.log("Gallery visible loading passed (8 browser cases and 2 behavior negative controls)");
