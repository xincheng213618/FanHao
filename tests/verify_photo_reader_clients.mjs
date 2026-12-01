import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

const webReader = read("public", "modules", "content-index", "gallery-renderer.js")
  + read("public", "modules", "content-index", "gallery-page.js");
for (const marker of [
  "GALLERY_READER_IMAGE_CONCURRENCY = 4",
  "galleryReaderStartupFigure",
  "const concurrency = galleryReaderStartupFigure ? 1 : GALLERY_READER_IMAGE_CONCURRENCY",
  "figure.dataset.galleryPreview",
  "previewUrl: album.coverUrl",
  "new IntersectionObserver",
  "imageOffset: currentImages.length",
  "mergePhotoReaderImages",
  "captureGalleryReaderScrollAnchor",
  "gallery-reader-progress",
  "gallery-reader-fit-group",
  "gallery-image-pager-thumbnails",
  "applyZoom",
  "requestFullscreen",
  "event.key.toLowerCase() === \"f\"",
  "gallery-reader-shell",
  "gallery-reader-retry",
  "releaseGalleryReaderFigure",
  "if (viewer.isConnected) activateGalleryReaderImages(viewer)"
]) {
  assert(webReader.includes(marker), `web photo reader is missing: ${marker}`);
}
assert.match(webReader, /dataset\.gallerySrc[\s\S]+?removeAttribute\("src"\)[\s\S]+?classList\.add\("failed"\)/, "web photo reader must preserve failed image URLs for retry");

const webStyles = read("public", "modules", "content-index", "styles.css");
for (const marker of [
  ".gallery-reader-toolbar::after",
  "body.gallery-view .gallery-reader-shell .gallery-reader-toolbar",
  ".gallery-image-pager-top-actions",
  ".gallery-image-pager-thumbnail.active",
  "@media (max-width: 760px)"
]) {
  assert(webStyles.includes(marker), `web photo reader styles are missing: ${marker}`);
}
const shellStyles = read("public", "css", "shell.css");
const galleryMainRule = /body\.gallery-view \.main\s*\{([^{}]*)\}/u.exec(shellStyles)?.[1] || "";
assert.match(galleryMainRule, /(?:^|;)\s*overflow\s*:\s*visible\s*;/u, "gallery main must not create a scroll container that breaks the sticky reader toolbar");

const androidReader = read("android-client", "www", "platform", "content-index", "channel-views.js");
for (const marker of [
  "PHOTO_DETAIL_IMAGE_CONCURRENCY = 4",
  "photoDetailStartupImage",
  "const concurrency = photoDetailStartupImage ? 1 : PHOTO_DETAIL_IMAGE_CONCURRENCY",
  "requestAnimationFrame(() => loadPendingPhotoDetailImage(img))",
  "delete image.dataset.photoQueued",
  "tile.dataset.photoPreview",
  "photoAlbumDataSignature",
  "applyPhotoAlbumHeader(data.album)",
  "retryPhotoDetailImage",
  "photoRetrySrc",
  "const imageOffset = loadedImages.length",
  "mergePhotoDetailImages",
  "releasePhotoDetailImage",
  "options.imageOffset"
]) {
  assert(androidReader.includes(marker), `Android photo reader is missing: ${marker}`);
}
assert.match(
  androidReader,
  /function loadPendingPhotoDetailImage\(image\)[\s\S]*?if \(!imageUrl \|\| !image\?\.isConnected\) return;\s*delete image\.dataset\.photoSrc;/,
  "Android photo reader must preserve the pending URL until the image is mounted"
);
assert.match(androidReader, /function photoViewerItemsFromImages\(album = \{\}, images = \[\]\) \{\s*const title = album\.title \|\| album\.personName/, "Android photo viewer must show the album title instead of an internal archive filename");
assert(!androidReader.includes("createPhotoModeRow"), "photo categories must not duplicate the top navigation with another browsing-mode row");
assert(androidReader.includes("photo-collection-context-copy"), "photo collection pages need a named native context row");

const androidStyles = read("android-client", "www", "css", "lists.css");
assert(androidStyles.includes(".photo-preview-tile.load-failed"), "Android photo reader needs a visible retry state");
assert(!androidReader.includes("createPhotoIndexManager"), "photo browsing must not expose index maintenance or poll admin tasks");
assert(androidStyles.includes(".channel-list.photo-list.photo-catalog-grid"), "photo categories must display actual small collections as a cover grid");
assert(!androidReader.includes('title.textContent = "浏览"'), "photo browsing must not render a fake third segment label");
const photoChrome = read("android-client", "www", "modules", "photos", "android-module.js");
assert(photoChrome.includes('"fanhao-primary-nav photo-chrome-tabs"'), "photo categories must reuse the FanHao top navigation style");
assert(photoChrome.includes('"fanhao-feed-appbar-action photo-sort-action"'), "photo sorting must reuse the FanHao app-bar action");

const photoRoutes = read("src", "modules", "photos", "server", "routes.js");
assert(photoRoutes.includes("imageOffset"), "photo detail API must support incremental image offsets");

const photoService = read("src", "modules", "photos", "server", "photo-set-service.js");
assert(photoService.includes("coverUrl: album.coverUrl || coverUrl"), "photo detail API must keep the list cover available as a first-paint preview");

console.log("photo-reader-clients: ok");
