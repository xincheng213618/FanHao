import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createShortVideoImportItemMapper } from "../src/modules/short-videos/server/import-item-mapper.js";

const id = "7990000000000000001";
const mapper = createShortVideoImportItemMapper({
  hashText: () => "", optionalInteger: (value) => Number(value) || null,
  parseJsonObject: (value) => JSON.parse(value || "{}"),
  safeStat: () => { throw new Error("Article must be excluded before probing media"); },
});
assert.equal(mapper.downloadManagerRowToItem({media_type: "article", kind: "note"}), null);
assert.equal(mapper.downloadManagerRowToItem({kind: "article"}), null);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-article-boundary-"));
const metadataPath = path.join(temporary, `${id}_data.json`);
const imagePath = path.join(temporary, `${id}_article_1.jpg`);
try {
  fs.writeFileSync(metadataPath, JSON.stringify({
    aweme_id: id, images: [{}], article_info: {article_title: "正文", article_content: "{}"},
  }));
  fs.writeFileSync(imagePath, "fixture-image");
  assert.equal(mapper.parseGalleryDirectory(temporary, temporary), null,
    "An article's companion images must not become a gallery during a folder scan");
} finally {
  for (const file of [metadataPath, imagePath]) if (fs.existsSync(file)) fs.unlinkSync(file);
  fs.rmdirSync(temporary);
}
console.log("Douyin article exclusion and library scan boundaries passed.");
