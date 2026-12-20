import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadModuleEntries } from "../src/fanhao/module-registry.js";
import { staticCacheControl } from "../src/platform/server/static-files.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bootstrapDir = path.join(root, "src", "bootstrap");
const modulesDir = path.join(root, "src", "modules");
const platformDir = path.join(root, "src", "platform");
const webModulesDir = path.join(root, "public", "modules");
const androidClientDir = path.join(root, "android-client", "www");
const androidModulesDir = path.join(androidClientDir, "modules");
const androidPlatformDir = path.join(androidClientDir, "platform");
const definitions = (await loadModuleEntries(modulesDir)).map(entry => entry.definition);
const byId = new Map(definitions.map((definition) => [definition.id, definition]));
const requiredModules = ["fanhao", "photos", "media", "novels", "short-videos", "music"];

for (const id of requiredModules) {
  const definition = byId.get(id);
  assert(definition, `missing FanHao module: ${id}`);
  assert(definition.visible, `user module must be visible: ${id}`);
  assert(definition.client.web, `missing Web surface: ${id}`);
  assert(definition.client.android, `missing Android surface: ${id}`);
  const androidEntry = String(definition.client.android.entry || "").replace(/^\.\//, "");
  const androidEntryPath = path.join(root, "android-client", "www", androidEntry);
  assert(fs.statSync(androidEntryPath, { throwIfNoEntry: false })?.isFile(), `missing Android module entry: ${androidEntry}`);
}

assert.equal(new Set(definitions.map((definition) => definition.id)).size, definitions.length, "module ids must be unique");
assert.deepEqual(
  [...definitions].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id, "en")).map((definition) => definition.id),
  definitions.map((definition) => definition.id),
  "module discovery order must be stable"
);
assert.equal(byId.get("fanhao")?.client.web.href, "/fanhao", "FanHao Web module must use its own top-level path");

const serverSource = fs.readFileSync(path.join(root, "server.js"), "utf8");
assert(!serverSource.includes("spawnSync") && !serverSource.includes("execFileSync"), "server.js must not block the request loop with synchronous subprocesses");
const archiveImageServiceSource = fs.readFileSync(path.join(platformDir, "server", "archive-image-service.js"), "utf8");
assert(!archiveImageServiceSource.includes("spawnSync") && !archiveImageServiceSource.includes("execFileSync"), "archive image service must not restore synchronous subprocesses");
assert.equal(staticCacheControl("/short-video-app.min.js?v=bundle-c16c469a4009", ".js"), "public, max-age=31536000, immutable", "content-hashed assets must be immutable");
assert.equal(staticCacheControl("/app.js?v=20260715-manual-label", ".js"), "private, no-cache", "human-managed cache labels must revalidate before reuse");
assert.equal(staticCacheControl("/index.html?v=bundle-c16c469a4009", ".html"), "no-store", "HTML route shells must never be immutable");

for (const filePath of sourceFiles(bootstrapDir)) {
  for (const target of relativeImportTargets(filePath)) {
    assert(!isWithin(target, modulesDir), `bootstrap must not import a business module: ${relative(filePath)} -> ${relative(target)}`);
  }
}

const webNavigationSource = fs.readFileSync(path.join(root, "public", "js", "module-navigation.js"), "utf8");
assert(
  webNavigationSource.includes('link.target = "_blank"') && webNavigationSource.includes('link.rel = "noopener"'),
  "every generated Web module link must open safely in a new tab or window"
);
const fallbackModuleLinks = [...fs.readFileSync(path.join(root, "public", "index.html"), "utf8").matchAll(/<a\s+class="product-tab[^>]+>/g)];
assert(fallbackModuleLinks.length >= requiredModules.length, "missing fallback Web module links");
for (const [link] of fallbackModuleLinks) {
  assert(link.includes('target="_blank"'), `fallback Web module link must open a new tab or window: ${link}`);
  assert(link.includes('rel="noopener"'), `fallback Web module link must isolate the opener: ${link}`);
}

assert.equal(byId.get("music")?.client.android.bottomKey, "novels", "Android music must share the visible reading destination with novels");

const androidMusicEntry = fs.readFileSync(path.join(androidModulesDir, "music", "android-module.js"), "utf8");
assert(androidMusicEntry.includes("deactivate: () => musicViews.deactivate()"), "music must deactivate before another module renders");
const androidNovelViews = fs.readFileSync(path.join(androidModulesDir, "novels", "novel-views.js"), "utf8");
assert(androidNovelViews.includes("deleteJson(operation.sourceUrl, novelDetailPath(book.id) + suffix)")
  && androidNovelViews.includes("requireRemoteOperation(operation)")
  && androidNovelViews.includes("encodeURIComponent(operation.sourceRealm)"), "novel deletion must use the captured source with its realm precondition");

for (const filePath of sourceFiles(platformDir)) {
  for (const target of relativeImportTargets(filePath)) {
    assert(!isWithin(target, modulesDir), `platform must not import a business module: ${relative(filePath)} -> ${relative(target)}`);
  }
}

for (const definition of definitions) {
  const ownDir = path.join(webModulesDir, definition.id);
  for (const filePath of sourceFiles(ownDir)) {
    for (const target of relativeImportTargets(filePath)) {
      if (!isWithin(target, webModulesDir) || isWithin(target, ownDir)) continue;
      assert.fail(`Web module must not import another module's internals: ${relative(filePath)} -> ${relative(target)}`);
    }
  }
}

for (const filePath of sourceFiles(androidPlatformDir)) {
  for (const target of relativeImportTargets(filePath)) {
    assert(!isWithin(target, androidModulesDir), `Android platform must not import a business module: ${relative(filePath)} -> ${relative(target)}`);
  }
}

for (const definition of definitions) {
  const ownDir = path.join(modulesDir, definition.id);
  for (const filePath of sourceFiles(ownDir)) {
    for (const target of relativeImportTargets(filePath)) {
      if (!isWithin(target, modulesDir) || isWithin(target, ownDir)) continue;
      assert.fail(`module must not import another module's internals: ${relative(filePath)} -> ${relative(target)}`);
    }
  }
}

for (const definition of definitions.filter((item) => item.client.android)) {
  const ownDir = path.join(androidModulesDir, definition.id);
  for (const filePath of sourceFiles(ownDir)) {
    for (const target of relativeImportTargets(filePath)) {
      if (!isWithin(target, androidModulesDir) || isWithin(target, ownDir)) continue;
      assert.fail(`Android module must not import another module's internals: ${relative(filePath)} -> ${relative(target)}`);
    }
  }
}

console.log(`module-structure: ok (${definitions.length} discovered, ${requiredModules.length} required)`);

function sourceFiles(dir) {
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:js|mjs)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

function relativeImportTargets(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const targets = [];
  const importPattern = /(?:from\s*|import\s*\()(["'])(\.\.?\/[^"']+)\1/g;
  for (const match of source.matchAll(importPattern)) {
    targets.push(path.resolve(path.dirname(filePath), match[2].split("?")[0]));
  }
  return targets;
}

function isWithin(candidate, parent) {
  const value = path.relative(parent, candidate);
  return value === "" || (!value.startsWith(`..${path.sep}`) && value !== "..");
}

function relative(filePath) {
  return path.relative(root, filePath).replaceAll(path.sep, "/");
}
