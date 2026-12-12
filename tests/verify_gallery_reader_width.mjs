import assert from "node:assert/strict";
import fs from "node:fs";
import { runGalleryReaderFixture } from "./verify_web_gallery_requests.mjs";

// Actual photo reader, private Chromium and synthetic image/API responses.
// DOM work and node identity are deterministic; loaded first-image requests,
// in-flight startup gating and later navigation/input ownership are observable.
const source = fs.readFileSync(new URL("../public/modules/content-index/gallery-renderer.js", import.meta.url), "utf8");
assert.equal((await runGalleryReaderFixture({ casePattern: "reader width" })).checks, 11);
for (const control of [
  { name: "pending frame before resize", marker: "if (viewportWidth !== window.innerWidth || viewportHeight !== window.innerHeight) return;", replacement: "", pattern: "reader width pending progress frame before resize", failure: /changing the viewport must retain the current photo|rotation must keep the reading line/ },
  { name: "live viewport correction", marker: "else if (!galleryPagerCleanup && viewportAnchor) restoreGalleryReaderScrollAnchor(viewportAnchor, root);", replacement: "", pattern: "reader width live viewport retains photo, ratio and stored position observer", failure: /changing the viewport must retain the current photo|rotation must keep the reading line/ },
  { name: "in-place width update", marker: '    viewer.classList.toggle("fit-width", fitWidth);', replacement: '    renderGalleryView();\n    viewer.classList.toggle("fit-width", fitWidth);', pattern: "reader width 1000", failure: /width switching must preserve mounted images/ },
  { name: "width anchor ownership", marker: "if (galleryReaderWidthRestore !== owner) return;", replacement: "", pattern: "reader width delayed anchors", failure: /new wheel intent must cancel the old width anchor/ },
  { name: "deep width anchor search", marker: "const target = firstGalleryReaderFigureAtLine(figures, 0, false);", replacement: "const target = figures.find(figure => figure.getBoundingClientRect().bottom > 0);", pattern: "reader width deep anchor", failure: /capturing a deep width anchor must not read the preceding figures/ }
]) {
  assert.equal(source.split(control.marker).length, 2, `${control.name} must target one implementation`);
  await assert.rejects(() => runGalleryReaderFixture({ casePattern: control.pattern, sourceOverrides: { "/modules/content-index/gallery-renderer.js": source.replace(control.marker, control.replacement) } }), { name: "AssertionError", message: control.failure });
  console.log(`PASS negative control detects missing ${control.name}`);
}
console.log("Gallery reader width passed (11 browser cases and 5 behavior negative controls)");
