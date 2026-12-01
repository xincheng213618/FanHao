import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalLibraryScanService } from "../src/modules/fanhao/server/library/local-library-scan-service.js";

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-western-video-scan-"));
const westernRoot = path.join(fixtureRoot, "R");
const personDir = path.join(westernRoot, "Anjelica");
const collectionDir = path.join(personDir, "Collection");

try {
  fs.mkdirSync(collectionDir, { recursive: true });
  fs.writeFileSync(path.join(collectionDir, "alpha.mp4"), "video-a");
  fs.writeFileSync(path.join(collectionDir, "alpha.jpg"), "image-a");
  fs.writeFileSync(path.join(collectionDir, "beta.wmv"), "video-b");
  fs.writeFileSync(path.join(collectionDir, "folder.jpg"), "shared-image");
  fs.writeFileSync(path.join(collectionDir, "beta.zh-CN.vtt"), "subtitle-b");

  const createService = (singleVideoRoots, libraryRoots = [westernRoot], excludedRoots = [], overrides = {}) => createLocalLibraryScanService({
    compareNaturalName: (left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }),
    compareNaturalTitle: (left, right) => left.title.localeCompare(right.title, undefined, { numeric: true }),
    coverHints: new Set(["cover", "folder"]),
    createId: (prefix, value) => `${prefix}:${value}`,
    emptyLibrary: () => ({
      availableRoots: [], missingRoots: [], people: [], peopleById: new Map(), worksById: new Map(),
      filesById: new Map(), fileRefCounts: new Map(), totals: {}
    }),
    excludedDirs: new Set(),
    excludedRoots,
    fileBase: (name) => path.parse(name).name,
    isExcludedDirName: () => false,
    isImage: (name) => [".jpg", ".jpeg", ".png"].includes(path.extname(name).toLowerCase()),
    isInfo: (name) => [".nfo", ".txt", ".vtt"].includes(path.extname(name).toLowerCase()),
    isPlayableVideo: (name) => path.extname(name).toLowerCase() === ".mp4",
    isVideo: (name) => [".mp4", ".wmv"].includes(path.extname(name).toLowerCase()),
    libraryRoots,
    normalizeExt: (name) => path.extname(name).toLowerCase(),
    relativeFromRoot: (name) => path.relative(libraryRoots[0], name),
    safeStat: (name) => fs.statSync(name),
    singleVideoRoots,
    ...overrides
  });

  const westernWorks = createService([westernRoot]).scanPersonDirectory("person-1", personDir);
  assert.equal(westernWorks.length, 2, "Western scan must create one work per video");
  assert.deepEqual(westernWorks.map((work) => work.title), ["alpha.mp4", "beta.wmv"]);
  assert.ok(westernWorks.every((work) => work.videoCount === 1));
  assert.ok(westernWorks.every((work) => path.extname(work.relativePath)), "Western work identity must be its video path");
  assert.equal(westernWorks[0].imageCount, 1, "Same-basename image should stay with its video");
  assert.equal(westernWorks[1].imageCount, 0, "Shared folder image must not leak across multiple videos");
  assert.deepEqual(westernWorks[0].infos, []);
  assert.deepEqual(westernWorks[1].infos.map(({ name }) => name), ["beta.zh-CN.vtt"]);

  const groupedWorks = createService([]).scanPersonDirectory("person-1", personDir);
  assert.equal(groupedWorks.length, 1, "Non-Western scanning must retain folder grouping");
  assert.equal(groupedWorks[0].videoCount, 2);

  const scanner = createService([]);
  const coverFile = (name, directory = collectionDir) => ({ name, path: path.join(directory, name), ext: path.extname(name) });
  const regular = coverFile("page.jpg");
  const hinted = coverFile("cover.jpeg", path.join(collectionDir, "pages"));
  const preferred = coverFile("Collection.webp");
  const tied = coverFile("Collection.png");
  const pages = Array.from({ length: 2_000 }, (_, index) => coverFile(`page-${index}.jpg`));
  const candidates = [regular, ...pages, hinted, preferred, tied];
  assert.strictEqual(scanner.chooseCover([regular, hinted], "Collection", collectionDir), hinted);
  assert.strictEqual(scanner.chooseCover([tied, preferred], "Collection", collectionDir), tied);
  assert.equal(scanner.chooseCover([], "Collection", collectionDir), null);
  let depthReads = 0;
  const relative = path.relative;
  path.relative = (...args) => { depthReads += 1; return relative(...args); };
  try {
    assert.strictEqual(scanner.chooseCover(candidates, "Collection", collectionDir), preferred,
      "a shallow exact match outranks a deep hint and keeps the original same-score winner");
  } finally {
    path.relative = relative;
  }
  assert(depthReads <= 4, "cover selection skips depth calculation for candidates that cannot win");

  const mainRoot = path.join(fixtureRoot, "O");
  const animeRoot = path.join(mainRoot, "[动漫]");
  const regularPersonDir = path.join(mainRoot, "Aoi");
  fs.mkdirSync(animeRoot, { recursive: true });
  fs.mkdirSync(regularPersonDir, { recursive: true });
  fs.writeFileSync(path.join(animeRoot, "anime.mp4"), "anime");
  fs.writeFileSync(path.join(regularPersonDir, "regular.mp4"), "regular");
  fs.writeFileSync(path.join(regularPersonDir, "regular.und.vtt"), "subtitle");
  const mainLibrary = createService([], [mainRoot], [animeRoot]).scanLibrary();
  assert.deepEqual(mainLibrary.people.map((person) => person.name), ["Aoi"], "anime media root must be excluded from the FanHao people scan");
  assert.deepEqual([...mainLibrary.worksById.values()][0].infos.map(({ name }) => name), ["regular.und.vtt"]);

  const flatDirectory = path.join(westernRoot, "Synthetic flat directory");
  const stems = Array.from({ length: 140 }, (_, index) => `CASE-${1000 + index}.CD1`);
  const names = stems.flatMap(stem => [`${stem}.mp4`, `${stem}.jpg`, `${stem}.en.vtt`, `${stem}.nfo`]);
  const first = stems[0];
  names.push(`${first.toLowerCase()}.png`, "CASE-1000.CD2.en.vtt", "unowned.jpg");
  const entries = names.map(name => ({ name, isDirectory: () => false, isFile: () => true }));
  const readDirectory = fs.readdirSync;
  fs.readdirSync = (target, options) => target === flatDirectory ? entries : readDirectory(target, options);
  try {
    for (const western of [false, true]) {
      let attachmentChecks = 0;
      const statNames = new Set();
      const scanner = createService(western ? [westernRoot] : [], [westernRoot], [], {
        isImage(name) { attachmentChecks++; return [".jpg", ".png"].includes(path.extname(name).toLowerCase()); },
        isInfo(name) { attachmentChecks++; return [".nfo", ".vtt"].includes(path.extname(name).toLowerCase()); },
        safeStat(name) { statNames.add(path.basename(name)); return { size: 11, mtime: new Date(1000) }; }
      });
      const works = scanner.scanPersonDirectory("flat-person", flatDirectory);
      assert.deepEqual(works.map(work => work.title), stems.map(stem => `${stem}.mp4`));
      works.forEach(({ images, infos, coverId, videos }, index) => {
        const stem = stems[index];
        const expectedImages = index === 0 && western ? [`${stem}.jpg`, `${stem.toLowerCase()}.png`] : [`${stem}.jpg`];
        assert.deepEqual(new Set(images.map(image => image.name)), new Set(expectedImages));
        assert.deepEqual(infos.map(info => info.name), [`${stem}.en.vtt`, `${stem}.nfo`]);
        assert(images.some(image => image.id === coverId));
        assert.deepEqual(videos.map(video => video.name), [`${stem}.mp4`]);
      });
      assert(attachmentChecks <= names.length * 6, "each flat directory must classify attachments once rather than once per video");
      assert.equal(statNames.has("unowned.jpg"), false, "unmatched attachments need no file stat");
      assert.equal(statNames.has("CASE-1000.CD2.en.vtt"), false, "a subtitle for another part is not materialized");
    }
  } finally {
    fs.readdirSync = readDirectory;
  }

  console.log("Western video scan verification passed.");
} finally {
  const resolved = path.resolve(fixtureRoot);
  if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) {
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
