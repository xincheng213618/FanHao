import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServerConfig } from "../src/bootstrap/server-config.js";
import { CURRENT_INDEX_SCHEMA, PARSER_VERSION, imageLibraryCacheIdentity } from "../src/modules/content-index/server/image-library-index-contract.js";
import { createImageLibraryIndexService } from "../src/modules/content-index/server/image-library-index-service.js";
import { createPhotoSetService } from "../src/modules/photos/server/photo-set-service.js";
import { createPhotosRuntime } from "../src/modules/photos/server/runtime.js";
import { galleryMediaSources } from "../src/platform/server/root-config.js";
import { removeVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-rescan-fixture-"));
assert.throws(() => removeVerifiedTempDir(os.tmpdir()), /Refusing to recursively delete/, "temporary-root cleanup must fail closed");
try {
  const photoRoot = path.join(tempDir, "photos");
  const movieRoot = path.join(tempDir, "movies");
  const tvRoot = path.join(tempDir, "tv");
  const animeRoot = path.join(tempDir, "anime");
  const dataDir = path.join(tempDir, "data");
  fs.mkdirSync(photoRoot, { recursive: true });
  fs.mkdirSync(movieRoot, { recursive: true });
  fs.mkdirSync(tvRoot, { recursive: true });
  fs.mkdirSync(path.join(animeRoot, "示例动漫"), { recursive: true });
  fs.writeFileSync(path.join(photoRoot, "fixture.zip"), "fixture");
  fs.writeFileSync(path.join(movieRoot, "fixture.mp4"), "fixture");
  fs.writeFileSync(path.join(animeRoot, "示例动漫", "第1话.mp4"), "fixture");
  const env = {
    ...process.env,
    FANHAO_LOAD_ENV: "0",
    FANHAO_PRODUCT: "suite",
    FANHAO_DATA_DIR: dataDir,
    FANHAO_PHOTO_SET_ROOTS: photoRoot,
    FANHAO_MOVIE_ROOTS: movieRoot,
    FANHAO_TV_ROOTS: tvRoot,
    FANHAO_ANIME_ROOTS: animeRoot
  };
  const run = (scope = "all", overrides = {}, preload = null) => spawnSync(process.execPath,
    [...(preload ? ["--import", pathToFileURL(preload).href] : []), "tools/rescan_image_library.mjs", "--scope", scope], {
    cwd: repoRoot, encoding: "utf8", env: { ...env, ...overrides }, windowsHide: true
  });
  const firstRun = run();
  assert.equal(firstRun.status, 0, firstRun.stderr || firstRun.stdout);
  const progressLines = firstRun.stdout.split(/\r?\n/u).filter((line) => line.startsWith("IMAGE_LIBRARY_PROGRESS "));
  assert(progressLines.length >= 4, "rescan must expose machine-readable progress from scan start through index commit");
  const progress = progressLines.map((line) => JSON.parse(line.slice("IMAGE_LIBRARY_PROGRESS ".length)));
  assert.equal(progress[0].phase, "start");
  assert(progress.some((item) => item.phase === "photo-root" && item.rootIndex === 1 && item.rootTotal === 1));
  assert(progress.some((item) => item.phase === "write" && item.percent === 94));
  assert.equal(progress.at(-1).phase, "complete");
  assert.equal(progress.at(-1).percent, 100);
  assert.equal(progress.at(-1).photoSets, 1);
  const indexPath = path.join(dataDir, "image-library-index.json");
  assert.equal(fs.existsSync(indexPath), false, "a fresh scan never writes a JSON index");
  const first = readPublication(dataDir);
  assert.ok(first.photoRevision);
  assert.equal(first.mediaRevision, first.photoRevision, "an all-scope scan publishes both together");
  assert.deepEqual(first.photoSets.map((item) => item.title), ["fixture"]);
  assert.deepEqual(first.mediaItems.map((item) => [item.mediaKind, item.title]), [["anime", "第1话"], ["movie", "fixture"]]);
  assert.equal(first.mediaItems.find((item) => item.mediaKind === "anime")?.seriesName, "示例动漫");
  fs.writeFileSync(indexPath, "stale and invalid JSON");
  const secondRun = run("photo");
  assert.equal(secondRun.status, 0, secondRun.stderr || secondRun.stdout);
  const second = readPublication(dataDir);
  assert.deepEqual(second.photoSets, first.photoSets);
  assert.notEqual(second.photoRevision, first.photoRevision);
  assert.deepEqual(second.mediaItems, first.mediaItems);
  assert.equal(second.mediaRevision, first.mediaRevision, "a photo scan leaves the published media scope intact");
  assert.equal(fs.readFileSync(indexPath, "utf8"), "stale and invalid JSON", "a scan ignores old JSON entirely");
  verifyExplicitImport({ tempDir, env, run, first });
  const detachedRoot = path.join(tempDir, "detached-photos");
  const detachedData = path.join(tempDir, "detached-data");
  fs.mkdirSync(detachedRoot);
  const detachedConfig = { FANHAO_PHOTO_SET_ROOTS: detachedRoot, FANHAO_DATA_DIR: detachedData };
  const connected = run("photo", detachedConfig);
  assert.equal(connected.status, 0, connected.stderr || connected.stdout);
  const prior = readPublication(detachedData);
  fs.rmdirSync(detachedRoot);
  const disconnected = run("photo", detachedConfig);
  assert.notEqual(disconnected.status, 0);
  assert.match(disconnected.stderr, /原图库目录暂不可用/);
  assert.deepEqual(readPublication(detachedData), prior);
  verifyMediaRootAvailability({ tempDir, run });
  verifyOverlappingMediaScopes({ tempDir, run });
  verifyNestedDirectoryReplacement({ tempDir, run });
  verifyRootReconfiguration({ tempDir, run });
  await verifyPhotoSetLookup(photoRoot);
  verifyScanCollation({ photoRoot, movieRoot, dataDir, env, run });
  console.log("rescan-image-library: ok");
} finally {
  removeVerifiedTempDir(tempDir);
}

function readPublication(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, "image-gallery.sqlite"), { readOnly: true });
  try {
    const rows = table => db.prepare(`SELECT data_json FROM ${table} ORDER BY position`).all().map(row => JSON.parse(row.data_json));
    return {
      photoRevision: db.prepare("SELECT revision FROM photo_library_snapshot WHERE id=1").get()?.revision,
      mediaRevision: db.prepare("SELECT revision FROM gallery_media_library_snapshot WHERE id=1").get()?.revision,
      photoRoots: JSON.parse(db.prepare("SELECT roots_json FROM photo_library_snapshot WHERE id=1").get()?.roots_json || "[]"),
      mediaRoots: JSON.parse(db.prepare("SELECT roots_json FROM gallery_media_library_snapshot WHERE id=1").get()?.roots_json || "[]"),
      photoSets: rows("photo_library_archives"), mediaItems: rows("gallery_media_library_items")
    };
  } finally {
    db.close();
  }
}

function verifyOverlappingMediaScopes({ tempDir, run }) {
  const data = path.join(tempDir, "overlapping-media-data");
  const movie = path.join(tempDir, "overlapping-movies");
  const tv = path.join(movie, "episodes");
  const privateTv = path.join(tempDir, "separate-tv");
  const anime = path.join(tempDir, "overlap-unrelated-anime");
  for (const [directory, filename] of [[movie, "film.mp4"], [tv, "shared.mp4"], [privateTv, "episode.mp4"], [anime, "animation.mp4"]]) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, filename), "fixture");
  }
  const config = { FANHAO_DATA_DIR: data, FANHAO_MOVIE_ROOTS: movie, FANHAO_TV_ROOTS: `${tv};${privateTv}`, FANHAO_ANIME_ROOTS: anime };
  function publish(scope, overrides = {}, preload = null) {
    const next = { ...config, ...overrides };
    const result = run(scope, next, preload);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return readPublication(next.FANHAO_DATA_DIR);
  }
  const full = publish("all");
  const sharedRows = index => index.mediaItems.filter(item => item.title === "shared");
  const [movieOwner] = sharedRows(full);
  assert.deepEqual(sharedRows(full).map(item => item.mediaKind), ["movie"], "full scan uses configured source priority");
  const preload = path.join(tempDir, "guard-unselected-overlap-root.mjs");
  fs.writeFileSync(preload, `
    import fs from "node:fs";
    import { spawnSync } from "node:child_process";
    const read = fs.readdirSync;
    let published = false;
    fs.readdirSync = function (directory, options) {
      if (directory === process.env.FANHAO_MOVIE_ROOTS) throw new Error("a TV-only scan traversed the movie root");
      if (directory === process.env.FANHAO_FIXTURE_OVERLAP_PARALLEL_ROOT && !published) {
        published = true;
        const child = spawnSync(process.execPath, ["tools/rescan_image_library.mjs", "--scope", "movie"], {
          encoding: "utf8", windowsHide: true
        });
        if (child.status !== 0) throw new Error(child.stderr || child.stdout);
      }
      return read.call(this, directory, options);
    };
  `);
  const scoped = publish("tv", {}, preload);
  assert.notEqual(scoped.mediaRevision, full.mediaRevision);
  assert.deepEqual({ ...scoped, mediaRevision: full.mediaRevision }, full,
    "a TV-only refresh preserves the published movie owner, and refreshed TV-only rows remain present");

  // Old scoped builds could save both kinds for the shared file.
  const db = new DatabaseSync(path.join(data, "image-gallery.sqlite"));
  try {
    const duplicate = { ...movieOwner, id: "gt_legacy-overlap", mediaKind: "tv", sourceRoot: tv, relativePath: "shared.mp4" };
    db.prepare(`INSERT INTO gallery_media_library_items (id, position, media_kind, data_json)
      VALUES (?, (SELECT max(position) + 1 FROM gallery_media_library_items), 'tv', ?)`).run(duplicate.id, JSON.stringify(duplicate));
  } finally { db.close(); }
  assert.equal(sharedRows(readPublication(data)).length, 2);
  const repaired = publish("tv", {}, preload);
  assert.deepEqual({ ...repaired, mediaRevision: full.mediaRevision }, full, "a scoped refresh removes its legacy duplicate without rewriting other owners");

  const cold = { FANHAO_DATA_DIR: path.join(tempDir, "overlapping-cold-scope-data") };
  const tvFirst = publish("tv", cold, preload);
  assert.deepEqual(sharedRows(tvFirst).map(item => item.mediaKind), ["tv"], "a scope can publish an overlap with no current owner");
  const movieNext = publish("movie", cold);
  assert.deepEqual(sharedRows(movieNext), sharedRows(tvFirst), "a selected higher-priority root may not replace an unselected owner's ID");
  assert(movieNext.mediaItems.some(item => item.mediaKind === "movie" && item.title === "film"));
  const fullAgain = publish("media", cold);
  assert.deepEqual(fullAgain.mediaItems, full.mediaItems, "whole-media refresh still resolves every overlap in full source order");

  const raceData = path.join(tempDir, "overlapping-parallel-scan-data");
  const concurrent = run("tv", { ...config, FANHAO_DATA_DIR: raceData, FANHAO_FIXTURE_OVERLAP_PARALLEL_ROOT: tv }, preload);
  assert.notEqual(concurrent.status, 0, "a scoped refresh may not commit using a stale ownership snapshot");
  assert.match(concurrent.stderr, /图库索引已更新/);
  assert.deepEqual(sharedRows(readPublication(raceData)), [movieOwner]);

  const remaining = publish("tv", { FANHAO_MOVIE_ROOTS: path.join(tempDir, "removed-overlap-owner") });
  assert.deepEqual(sharedRows(remaining), sharedRows(tvFirst), "a removed root cannot claim the file against a still-configured scope");
  assert.deepEqual(remaining.mediaItems.filter(item => item.mediaKind === "anime"), full.mediaItems.filter(item => item.mediaKind === "anime"));
}

function verifyNestedDirectoryReplacement({ tempDir, run }) {
  const photo = path.join(tempDir, "nested-photos");
  const movie = path.join(tempDir, "nested-movies");
  const data = path.join(tempDir, "nested-directory-replacement-data");
  const scopes = [
    { scope: "photo", root: photo, filename: "album.zip", error: /扫描期间图库子目录已变化/ },
    { scope: "movie", root: movie, filename: "film.mp4", error: /扫描期间影视子目录已变化/ }
  ];
  for (const { root, filename } of scopes) {
    const parent = path.join(root, "parent");
    for (const directory of ["nested", ".ignored"]) {
      const location = path.join(parent, directory);
      fs.mkdirSync(location, { recursive: true });
      fs.writeFileSync(path.join(location, filename), "fixture");
    }
  }
  const config = { FANHAO_DATA_DIR: data, FANHAO_PHOTO_SET_ROOTS: photo, FANHAO_MOVIE_ROOTS: movie };
  const preload = path.join(tempDir, "replace-nested-scan-directory.mjs");
  fs.writeFileSync(preload, `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import path from "node:path";
    const read = fs.readdirSync;
    const fixture = path.resolve(process.env.FANHAO_NESTED_SCAN_FIXTURE);
    const target = process.env.FANHAO_NESTED_SCAN_TARGET;
    const parked = path.join(fixture, "parked-scan-directory");
    fs.readdirSync = function (directory, options) {
      assert.notEqual(path.basename(directory), ".ignored", "excluded folders are never scanned");
      if (directory === target) {
        assert(path.resolve(directory).startsWith(fixture + path.sep));
        assert(fs.realpathSync.native(directory).toLowerCase().startsWith(fixture.toLowerCase() + path.sep));
        assert(!fs.existsSync(parked));
        fs.renameSync(directory, parked);
        fs.mkdirSync(directory);
      }
      return read.call(this, directory, options);
    };
  `);
  const fixtureEnv = { ...config, FANHAO_NESTED_SCAN_FIXTURE: tempDir };
  const first = run("all", fixtureEnv, preload);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const before = readPublication(data);
  assert.deepEqual(before.photoSets.map(row => row.title), ["album"]);
  assert(before.mediaItems.some(row => row.mediaKind === "movie" && row.title === "film"));
  const parked = path.join(tempDir, "parked-scan-directory");
  for (const { scope, root, filename, error } of scopes) {
    const child = path.join(root, "parent", "nested");
    const interrupted = run(scope, { ...fixtureEnv, FANHAO_NESTED_SCAN_TARGET: child }, preload);
    assert.notEqual(interrupted.status, 0, "a replaced descendant must not publish a partial index");
    assert.match(interrupted.stderr, error);
    assert.deepEqual(readPublication(data), before);
    assert.equal(fs.readFileSync(path.join(parked, filename), "utf8"), "fixture");
    fs.rmdirSync(child);
    fs.renameSync(parked, child);
  }
  const retry = run("all", fixtureEnv, preload);
  assert.equal(retry.status, 0, retry.stderr || retry.stdout);
  const after = readPublication(data);
  assert.notEqual(after.photoRevision, before.photoRevision);
  assert.deepEqual(after.photoSets, before.photoSets);
  assert.deepEqual(after.mediaItems, before.mediaItems);
}

function verifyMediaRootAvailability({ tempDir, run }) {
  const movie = path.join(tempDir, "detachable-movie");
  const tv = path.join(tempDir, "available-tv");
  const missingAnime = path.join(tempDir, "never-indexed-anime");
  const data = path.join(tempDir, "media-availability-data");
  const nested = path.join(movie, "nested");
  fs.mkdirSync(movie);
  fs.mkdirSync(nested);
  fs.mkdirSync(tv);
  const movieFile = path.join(nested, "film.mp4");
  fs.writeFileSync(movieFile, "movie fixture");
  fs.writeFileSync(path.join(tv, "episode-1.mp4"), "TV fixture");
  const config = { FANHAO_DATA_DIR: data, FANHAO_MOVIE_ROOTS: movie, FANHAO_TV_ROOTS: tv, FANHAO_ANIME_ROOTS: missingAnime };
  const publish = run("all", config);
  assert.equal(publish.status, 0, publish.stderr || publish.stdout);
  const prior = readPublication(data);
  assert.equal(prior.mediaRoots.find(root => root.root === missingAnime)?.exists, false, "a never-indexed optional root can be absent");
  const preload = path.join(tempDir, "inject-media-scan-fault.mjs");
  fs.writeFileSync(preload, `
    import fs from "node:fs";
    const fault = process.env.FANHAO_FIXTURE_SCAN_FAULT;
    const target = process.env.FANHAO_FIXTURE_SCAN_PATH;
    const accessError = () => Object.assign(new Error("fixture access failure"), { code: "EACCES" });
    const readdir = fs.readdirSync;
    const lstat = fs.lstatSync;
    const stat = fs.statSync;
    let rootReads = 0;
    fs.readdirSync = function (file, options) {
      if (fault === "directory" && file === target) throw accessError();
      return readdir.call(this, file, options);
    };
    fs.lstatSync = function (file, options) {
      if (fault === "file" && file === target) throw accessError();
      return lstat.call(this, file, options);
    };
    fs.statSync = function (file, options) {
      const result = stat.call(this, file, options);
      if (fault === "root-replaced" && file === target && options?.bigint && ++rootReads === 2) result.ino += 1n;
      return result;
    };
  `);
  for (const [fault, target, error] of [
    ["directory", nested, /fixture access failure/], ["file", movieFile, /fixture access failure/],
    ["root-replaced", movie, /扫描期间影视目录已变化/]
  ]) {
    const interrupted = run("movie", { ...config, FANHAO_FIXTURE_SCAN_FAULT: fault, FANHAO_FIXTURE_SCAN_PATH: target }, preload);
    assert.notEqual(interrupted.status, 0, `a ${fault} fault must not publish`);
    assert.match(interrupted.stderr, error);
    assert.deepEqual(readPublication(data), prior);
  }
  fs.unlinkSync(movieFile);
  fs.rmdirSync(nested);
  fs.rmdirSync(movie);
  for (const scope of ["movie", "media", "all"]) {
    const disconnected = run(scope, config);
    assert.notEqual(disconnected.status, 0, "an unavailable previously published movie root must not commit an incomplete scan");
    assert.match(disconnected.stderr, /原影视目录暂不可用/);
    assert.deepEqual(readPublication(data), prior);
  }
  fs.writeFileSync(path.join(tv, "episode-2.mp4"), "new TV fixture");
  const refreshTv = run("tv", config);
  assert.equal(refreshTv.status, 0, refreshTv.stderr || refreshTv.stdout);
  const afterTv = readPublication(data);
  assert.equal(afterTv.photoRevision, prior.photoRevision);
  assert.deepEqual(afterTv.mediaRoots, prior.mediaRoots, "a TV-only scan cannot rewrite the previous movie root status");
  assert.equal(afterTv.mediaItems.filter(item => item.mediaKind === "movie").length, 1);
  assert.equal(afterTv.mediaItems.filter(item => item.mediaKind === "tv").length, 2);
  const db = new DatabaseSync(path.join(data, "image-gallery.sqlite"));
  try {
    // Old scoped scans sampled availability even for untouched media kinds.
    const legacyRoots = afterTv.mediaRoots.map(root => root.root === movie ? { ...root, exists: false } : root);
    db.prepare("UPDATE gallery_media_library_snapshot SET roots_json=? WHERE id=1").run(JSON.stringify(legacyRoots));
  } finally { db.close(); }
  const legacy = readPublication(data);
  const legacyDisconnected = run("movie", config);
  assert.notEqual(legacyDisconnected.status, 0);
  assert.match(legacyDisconnected.stderr, /原影视目录暂不可用/);
  assert.deepEqual(readPublication(data), legacy, "a legacy unavailable root status cannot discard rows already published from it");
  fs.mkdirSync(movie);
  const deleted = run("movie", config);
  assert.equal(deleted.status, 0, deleted.stderr || deleted.stdout);
  assert.equal(readPublication(data).mediaItems.filter(item => item.mediaKind === "movie").length, 0,
    "a successful scan of a reachable empty root publishes a deliberate removal");
}

function verifyRootReconfiguration({ tempDir, run }) {
  const data = path.join(tempDir, "root-reconfiguration-data");
  const photo = path.join(tempDir, "changing-photo"), movie = path.join(tempDir, "changing-movie");
  const tv = path.join(tempDir, "retained-tv"), parallel = path.join(tempDir, "parallel-photo");
  for (const directory of [photo, movie, tv, parallel]) fs.mkdirSync(directory);
  const archive = path.join(photo, "album.zip"), film = path.join(movie, "film.mp4");
  for (const file of [archive, film, path.join(tv, "episode.mp4"), path.join(parallel, "parallel.zip")]) {
    fs.writeFileSync(file, "synthetic reconfiguration fixture");
  }
  const added = path.join(tempDir, "added-optional-root");
  const config = { FANHAO_DATA_DIR: data, FANHAO_PHOTO_SET_ROOTS: photo, FANHAO_MOVIE_ROOTS: movie,
    FANHAO_TV_ROOTS: tv, FANHAO_ANIME_ROOTS: path.join(tempDir, "never-indexed-for-reconfiguration") };
  const expanded = { ...config, FANHAO_PHOTO_SET_ROOTS: `${photo};${added}`, FANHAO_MOVIE_ROOTS: `${movie};${added}` };
  const first = run("all", config);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const firstPublication = readPublication(data);
  fs.unlinkSync(archive);
  fs.rmdirSync(photo);
  const lostPhoto = run("photo", expanded);
  assert.notEqual(lostPhoto.status, 0, "adding a root must not hide the published history of a still-configured offline photo root");
  assert.match(lostPhoto.stderr, /原图库目录暂不可用/);
  assert.deepEqual(readPublication(data), firstPublication);
  const db = new DatabaseSync(path.join(data, "image-gallery.sqlite"));
  try {
    // Old imported snapshots can own rows without root status metadata.
    db.prepare("UPDATE photo_library_snapshot SET roots_json='[]' WHERE id=1").run();
  } finally { db.close(); }
  const prior = readPublication(data);
  const legacyPhoto = run("photo", expanded);
  assert.notEqual(legacyPhoto.status, 0, "an archive row also proves that its configured root has a published history");
  assert.match(legacyPhoto.stderr, /原图库目录暂不可用/);
  assert.deepEqual(readPublication(data), prior);
  fs.unlinkSync(film);
  fs.rmdirSync(movie);
  const lostMovie = run("movie", expanded);
  assert.notEqual(lostMovie.status, 0, "adding a root must not hide the published history of a still-configured offline media root");
  assert.match(lostMovie.stderr, /原影视目录暂不可用/);
  assert.deepEqual(readPublication(data), prior);
  fs.mkdirSync(movie);
  const changedMovie = run("movie", expanded);
  assert.equal(changedMovie.status, 0, changedMovie.stderr || changedMovie.stdout);
  assert.deepEqual(readPublication(data).mediaItems.map(item => item.title), ["episode"],
    "a scoped scan with updated root configuration preserves rows for the untouched, still-configured TV root");
  const removedPhoto = run("photo", { ...expanded, FANHAO_PHOTO_SET_ROOTS: parallel });
  assert.equal(removedPhoto.status, 0, removedPhoto.stderr || removedPhoto.stdout);
  assert.deepEqual(readPublication(data).photoSets.map(item => item.title), ["parallel"], "explicitly removed photo roots may leave the published index");

  const preload = path.join(tempDir, "inject-photo-scan-fault.mjs");
  fs.writeFileSync(preload, `
    import fs from "node:fs";
    import { spawnSync } from "node:child_process";
    const fault = process.env.FANHAO_FIXTURE_SCAN_FAULT;
    const target = process.env.FANHAO_FIXTURE_SCAN_PATH;
    const stat = fs.statSync, read = fs.readdirSync;
    let rootReads = 0, published = false;
    fs.statSync = function (file, options) {
      if (fault === "root-access" && file === target) throw Object.assign(new Error("fixture root access failure"), { code: "EACCES" });
      const result = stat.call(this, file, options);
      if (fault === "root-replaced" && file === target && options?.bigint && ++rootReads === 2) result.ino += 1n;
      return result;
    };
    fs.readdirSync = function (file, options) {
      if (fault === "parallel-publish" && file === target && !published) {
        published = true;
        const child = spawnSync(process.execPath, ["tools/rescan_image_library.mjs", "--scope", "photo"], {
          env: { ...process.env, FANHAO_PHOTO_SET_ROOTS: process.env.FANHAO_FIXTURE_PARALLEL_ROOT }, encoding: "utf8", windowsHide: true
        });
        if (child.status !== 0) throw new Error(child.stderr || child.stdout);
      }
      return read.call(this, file, options);
    };
  `);
  fs.mkdirSync(photo);
  fs.writeFileSync(archive, "replacement album fixture");
  const current = readPublication(data);
  for (const [fault, target, error] of [
    ["root-replaced", photo, /扫描期间图库目录已变化/], ["root-access", added, /fixture root access failure/]
  ]) {
    const result = run("photo", { ...expanded, FANHAO_FIXTURE_SCAN_FAULT: fault, FANHAO_FIXTURE_SCAN_PATH: target }, preload);
    assert.notEqual(result.status, 0, `${fault} must not publish incomplete photos`);
    assert.match(result.stderr, error);
    assert.deepEqual(readPublication(data), current);
  }
  const alternate = path.join(tempDir, "other-parallel-photo");
  fs.mkdirSync(alternate);
  fs.writeFileSync(path.join(alternate, "concurrent.zip"), "parallel publication fixture");
  const concurrent = run("photo", { ...expanded, FANHAO_FIXTURE_SCAN_FAULT: "parallel-publish", FANHAO_FIXTURE_SCAN_PATH: photo,
    FANHAO_FIXTURE_PARALLEL_ROOT: alternate }, preload);
  assert.notEqual(concurrent.status, 0, "a scan cannot overwrite a newer publication using a different root configuration");
  assert.match(concurrent.stderr, /图库索引已更新/);
  assert.deepEqual(readPublication(data).photoSets.map(item => item.title), ["concurrent"]);
}

function verifyExplicitImport({ tempDir, env, run, first }) {
  const target = path.join(tempDir, "import-data");
  const overrides = { FANHAO_DATA_DIR: target };
  const scanned = run("photo", overrides);
  assert.equal(scanned.status, 0, scanned.stderr || scanned.stdout);
  const prior = readPublication(target);
  const config = createServerConfig({ env: { ...env, ...overrides } });
  const legacy = {
    schemaVersion: CURRENT_INDEX_SCHEMA, parserVersion: PARSER_VERSION,
    cacheIdentity: imageLibraryCacheIdentity({ archiveExts: config.ARCHIVE_EXTS, photoSetRoots: config.PHOTO_SET_ROOTS,
      directVideoExts: config.DIRECT_VIDEO_EXTS, galleryMediaSources: config.GALLERY_MEDIA_SOURCES, videoExts: config.VIDEO_EXTS }),
    scannedAt: "2026-10-01T00:00:00Z", roots: [], mediaRoots: [],
    photoSets: [{ ...first.photoSets[0], title: "Superseded fixture" }], mediaItems: first.mediaItems
  };
  const source = path.join(tempDir, "explicit-legacy.json");
  const importIndex = () => spawnSync(process.execPath, ["tools/import_gallery_index.mjs", source], {
    cwd: repoRoot, encoding: "utf8", env: { ...env, ...overrides }, windowsHide: true
  });
  fs.writeFileSync(source, JSON.stringify({ ...legacy, schemaVersion: CURRENT_INDEX_SCHEMA - 1 }));
  const wrong = importIndex();
  assert.notEqual(wrong.status, 0, "old schema files cannot be imported");
  assert.deepEqual(readPublication(target), prior);
  const bytes = JSON.stringify(legacy);
  fs.writeFileSync(source, bytes);
  const result = importIndex();
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout), { importedPhotos: false, importedMedia: true, photoSets: 1, mediaItems: 2 });
  const imported = readPublication(target);
  assert.equal(imported.photoRevision, prior.photoRevision);
  assert.deepEqual(imported.photoSets, prior.photoSets);
  assert.deepEqual(imported.mediaItems, legacy.mediaItems);
  assert.equal(fs.readFileSync(source, "utf8"), bytes, "explicit import leaves the source available for operator verification");
  const again = importIndex();
  assert.equal(again.status, 0, again.stderr || again.stdout);
  assert.deepEqual(JSON.parse(again.stdout), { importedPhotos: false, importedMedia: false, photoSets: 1, mediaItems: 2 });
  assert.deepEqual(readPublication(target), imported);
}

function verifyScanCollation({ photoRoot, movieRoot, dataDir, env, run }) {
  const oldCompare = (left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
  assert.equal(oldCompare("第02话", "第2话"), 0);
  assert.equal(oldCompare("Épisode 03", "Episode 3"), 0);
  const stamp = new Date("2020-01-01T00:00:00Z");
  const newer = new Date("2020-02-01T00:00:00Z");
  function expectedTitles(root, extension) {
    for (const title of ["第10话", "第02话", "第2话", "第1话", "Épisode 03", "Episode 3", "第99话"]) {
      const file = path.join(root, title + extension);
      fs.writeFileSync(file, "synthetic sort fixture");
      fs.utimesSync(file, stamp, title === "第99话" ? newer : stamp);
    }
    fs.utimesSync(path.join(root, "fixture" + extension), stamp, stamp);
    return fs.readdirSync(root).sort(oldCompare)
      .map(name => ({ title: path.parse(name).name, updatedAt: fs.statSync(path.join(root, name)).mtimeMs }))
      .sort((a, b) => b.updatedAt - a.updatedAt || oldCompare(a.title, b.title)).map(item => item.title);
  }
  const photos = expectedTitles(photoRoot, ".zip");
  const movies = expectedTitles(movieRoot, ".mp4");
  const service = createImageLibraryIndexService({
    archiveExts: new Set([".zip"]), directVideoExts: new Set([".mp4"]), galleryMediaSources: galleryMediaSources(env),
    photoSetRoots: [photoRoot], videoExts: [".mp4"], createId: (prefix, value) => `${prefix}_${value}`,
    normalizeExt: path.extname, isExcludedDirName: () => false, isVideo: name => name.endsWith(".mp4"),
    photoSetCoverUrl: id => id, safeStat: file => fs.statSync(file, { throwIfNoEntry: false })
  });
  function assertOrder(index) {
    assert.deepEqual(index.photoSets.map(item => item.title), photos);
    assert.deepEqual(index.mediaItems.filter(item => item.mediaKind === "movie").map(item => item.title), movies);
  }
  assertOrder(service.scanImageLibrary());
  const all = run();
  assert.equal(all.status, 0, all.stderr || all.stdout);
  const fullIndex = readPublication(dataDir);
  assertOrder(fullIndex);
  const partial = run("movie");
  assert.equal(partial.status, 0, partial.stderr || partial.stdout);
  const mergedIndex = readPublication(dataDir);
  assert.notEqual(mergedIndex.mediaRevision, fullIndex.mediaRevision);
  assert.deepEqual({ ...mergedIndex, mediaRevision: fullIndex.mediaRevision }, fullIndex, "a scoped movie rescan preserves photos, other media kinds and tied order");
}

async function verifyPhotoSetLookup(photoRoot) {
  const serverSource = fs.readFileSync(path.join(repoRoot, "server.js"), "utf8").replaceAll("\r\n", "\n");
  const serviceAssembly = serverSource.match(/const photoSetService = withGallery \? createPhotoSetService\(\{[\s\S]+?\}\) : null;/u)?.[0];
  const runtimeAssembly = serverSource.match(/\n      photos: \{([\s\S]+?)\n      \},\n      media:/u)?.[1];
  assert(serviceAssembly && runtimeAssembly, "execute the actual server photo service and runtime dependency assembly");
  const imageRows = Array.from({ length: 20 }, (_, index) => ({ path: `page-${index + 1}.jpg`, name: `Page ${index + 1}`, bytes: 10 }));
  const configuration = { archiveExts: new Set([".zip"]), directVideoExts: new Set([".mp4"]), galleryMediaSources: [], photoSetRoots: [photoRoot], videoExts: [".mp4"] };
  function response() {
    const res = new EventEmitter();
    Object.assign(res, { destroyed: false, writableEnded: false, status: null, headers: null, body: null });
    res.writeHead = (status, headers) => { res.status = status; res.headers = headers || null; };
    res.end = body => { res.body = body; res.writableEnded = true; };
    return res;
  }
  function fixture(indexed) {
    const counts = { elements: 0, lookupCalls: 0, signatures: 0, dbReads: 0, coverOverrideReads: 0, officialCoverReads: 0, markReads: 0, imageLists: 0, mediaSends: 0, releases: 0 };
    const raw = Array.from({ length: 12000 }, (_, index) => ({ id: `album-${index}`, title: `Synthetic album ${index}`, sourceRoot: photoRoot, relativePath: `${index}.zip`, updatedAt: "before", imageCount: 20, size: 32, archiveIdentity: "synthetic", coverUrl: "" }));
    raw[0].id = "duplicate"; raw[1].id = "duplicate"; raw[2].id = 123;
    const counted = rows => new Proxy(rows, { get(target, key, receiver) { if (typeof key === "string" && /^\d+$/u.test(key)) counts.elements++; return Reflect.get(target, key, receiver); } });
    const source = { photoSets: counted(raw), mediaItems: [], scannedAt: "synthetic" };
    const rows = new Map();
    for (const row of raw) if (!rows.has(row.id)) rows.set(row.id, row);
    const photoLibraryStore = indexed ? {
      byId(id) { counts.lookupCalls++; return rows.get(id) || null; },
      index: () => assert.fail("point lookups must not materialize the photo index")
    } : undefined;
    const owner = createImageLibraryIndexService({ ...configuration, photoLibraryStore });
    if (!indexed) {
      owner.photoSetById = undefined;
      owner.getIndex = () => source;
    }
    const release = owner.clearPhotoSetLookup;
    owner.clearPhotoSetLookup = () => { counts.releases++; release(); };
    const db = { prepare(sql) { return { get(id) {
      if (sql.includes("FROM photo_set_cover_overrides")) { counts.coverOverrideReads++; return undefined; }
      if (sql.includes("SELECT official_source")) { counts.officialCoverReads++; return undefined; }
      counts.dbReads++; const album = raw.find(value => value.id === id); return {
      album_id: id, archive_path: path.resolve(album.sourceRoot, album.relativePath), archive_size: 32, archive_mtime_ms: 1,
      archive_identity: "synthetic", generator_version: 2, cover_mime: "image/jpeg", cover_blob: Buffer.from("SYNTHETIC_COVER"), status: "ok"
    }; } }; } };
    const context = {
      withGallery: true, createPhotoSetService, createPhotosRuntime, imageLibraryIndexService: owner,
      photoLibraryStore: { archiveMarks() { counts.markReads++; return new Set(); } },
      ARCHIVE_IMAGE_EXTS: new Set([".jpg"]), PHOTO_SET_COVER_GENERATOR_VERSION: 2, COVER_HINTS: new Set(), IMAGE_GALLERY_COVER_MAX_BYTES: 1024,
      archiveImageSignature: async archivePath => { counts.signatures++; return { archivePath, archiveSize: 32, archiveMtimeMs: 1, archiveIdentity: "synthetic" }; },
      archiveImagesPayload: async (_archive, options) => ({ images: options.limit ? imageRows.slice(0, options.limit) : imageRows, imageCount: 20 }),
      archiveVideosPayload: async () => ({ videos: [] }),
      compressImageFileToJpeg: () => assert.fail("cached fixture cover cannot compress media"), extractArchiveMemberToCache: () => assert.fail("cached fixture cover cannot extract media"),
      extractArchiveVideoCover: () => assert.fail("cached fixture cover cannot extract video"),
      fileBase: value => path.parse(value).name, getImageGalleryDb: () => db,
      listArchiveImages: async () => { counts.imageLists++; return imageRows; }, MIME_TYPES: { ".jpg": "image/jpeg" }, normalizeExt: value => path.extname(value).toLowerCase(),
      notFound: res => { res.writeHead(404); res.end("missing"); }, safeStat: () => assert.fail("photo serving cannot stat synchronously"),
      safeChildPath(root, relative) { const target = path.resolve(root, relative); assert(target.startsWith(`${path.resolve(root)}${path.sep}`), "fixture source remains inside its owned photo root"); return target; },
      serveArchiveMemberImage: async (res, options) => { counts.mediaSends++; res.writeHead(200, { "Content-Type": options.contentType }); res.end(JSON.stringify(options)); },
      serveArchiveMemberVideo: () => assert.fail("fixture contains no archive video"),
      appConfigService: {}, imageLibraryService: {}, mangaService: {}, cleanupImageReaderCache() {}, imageReaderCacheService: { statusAsync: async () => ({ synthetic: true }) },
      readJsonBody() {}, requireLocalAdmin() {}, serveStatic() { assert.fail("fixture uses only photo API and media routes"); },
      requireTrustedNetworkPage() { assert.fail("photo lookup fixture must only use read routes"); },
      sendJson(res, status, value) { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); }
    };
    vm.runInNewContext(serviceAssembly.replace("const photoSetService =", "globalThis.photoSetService ="), context);
    vm.runInNewContext(`globalThis.runtime = createPhotosRuntime({${runtimeAssembly}});`, context);
    return { counts, raw, owner, context, service: context.photoSetService, runtime: context.runtime };
  }
  const results = [];
  for (const indexed of [false, true]) {
    const f = fixture(indexed), id = "album-11999", responses = [];
    try {
      const detail = response(); assert.equal(await f.runtime.routeApi({ method: "GET" }, detail, new URL(`http://fixture/api/photo-sets/${id}?imageOffset=3&imageLimit=4`)), true);
      responses.push({ status: detail.status, headers: detail.headers, body: detail.body });
      for (let item = 0; item < 32; item++) {
        const res = response(); assert.equal(await f.runtime.routeMedia({ method: "GET" }, res, new URL(`http://fixture/media/gallery/${id}/${item % 20 + 1}`)), true);
        responses.push({ status: res.status, headers: res.headers, body: res.body });
      }
      for (let item = 0; item < 6; item++) {
        const res = response(); assert.equal(await f.runtime.routeMedia({ method: "GET" }, res, new URL(`http://fixture/media/gallery-cover/${id}`)), true);
        responses.push({ status: res.status, headers: res.headers, body: Buffer.from(res.body).toString("hex") });
      }
      assert.equal(f.counts.elements, indexed ? 0 : 612000, "published detail, image and cover reads do not materialize archive rows");
      assert.equal(f.counts.lookupCalls, indexed ? 39 : 0, "one point lookup serves each indexed detail, image and warm cover request");
      assert.equal(f.counts.imageLists, 32); assert.equal(f.counts.signatures, indexed ? 0 : 12); assert.equal(f.counts.dbReads, indexed ? 6 : 24);
      assert.equal(f.counts.coverOverrideReads, 7); assert.equal(f.counts.markReads, 1);
      assert.equal(f.counts.officialCoverReads, 1, "only photo detail looks up an official cover revision");
      console.log(`photo-set lookup ${indexed ? "indexed" : "fallback"}: ${f.counts.elements} elements, ${f.counts.lookupCalls} owner lookups, 39 actual runtime responses`);
      results.push(responses);
      assert.equal(f.service.byId("duplicate").title, "Synthetic album 0"); assert.equal(f.service.byId("123"), null); assert.equal(f.service.byId(""), null);
      assert.notEqual(f.service.byId(id), f.service.byId(id), "lookup returns a fresh DTO rather than caching serialized metadata");
      f.raw[11999].relativePath = "changed.zip"; f.raw[11999].updatedAt = "changed"; f.raw[11999].title = "Changed title";
      assert.equal(f.service.byId(id).relativePath, "changed.zip"); assert.match(f.service.byId(id).coverUrl, /\?v=changed$/u);
      if (indexed) {
        const disabledContext = { ...f.context, withGallery: false, imageLibraryIndexService: null };
        vm.runInNewContext(serviceAssembly.replace("const photoSetService =", "globalThis.photoSetService ="), disabledContext);
        vm.runInNewContext(`globalThis.photoDeps = {${runtimeAssembly}};`, disabledContext);
        assert.equal(disabledContext.photoSetService, null);
        assert.equal(disabledContext.photoDeps.releasePhotoSetLookup, undefined, "a product without gallery must not dereference its disabled index owner while assembling dependencies");
        await f.runtime.stop(); assert.equal(f.counts.releases, 1);
      } else {
        const snapshot = f.owner.getIndex();
        snapshot.photoSets[0] = { id: "new-id", title: "Same-array replacement" };
        assert.equal(f.service.byId("new-id").title, "Same-array replacement");
        assert.equal(f.service.byId("duplicate").title, "Synthetic album 1", "fallback still returns the current first duplicate after replacing its predecessor");
        snapshot.photoSets[1].id = "renamed"; assert.equal(f.service.byId("duplicate"), null); assert.equal(f.service.byId("renamed").title, "Synthetic album 1");
        snapshot.photoSets.unshift({ id: "renamed", title: "Earlier duplicate" }); assert.equal(f.service.byId("renamed").title, "Earlier duplicate");
      }
    } finally { await f.runtime.stop(); }
  }
  assert.deepEqual(results[1], results[0], "actual server assembly preserves detail/image/cover response bytes and headers");
  let releases = 0;
  const failedRuntime = createPhotosRuntime({ photoSetService: { stop: async () => { throw new Error("held physical cover owner"); } }, releasePhotoSetLookup: () => { releases++; } });
  await assert.rejects(failedRuntime.stop(), /held physical cover owner/u); assert.equal(releases, 0, "failed stop retains the lookup until authority owners drain");
  console.log("photo-set owner lookup: production assembly, point reads, warm covers, stop, duplicate/type/DTO and mutable fallback checks passed");
}
