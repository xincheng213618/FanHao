import fs from "node:fs";
import path from "node:path";
import { createNamedSubtitleLookup, isNamedSubtitleForVideo } from "../../../../../lib/subtitles.js";
import { recalculateLibraryTotals } from "./local-library-index-service.js";

const personNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function createLocalLibraryScanService({
  compareNaturalName,
  compareNaturalTitle,
  coverHints,
  createId,
  emptyLibrary,
  excludedDirs,
  excludedRoots = [],
  fileBase,
  isExcludedDirName,
  isImage,
  isInfo,
  isPlayableVideo,
  isVideo,
  libraryRoots,
  linkScannedWork = (personId, work) => work,
  normalizeExt,
  relativeFromRoot,
  safeStat,
  singleVideoRoots = []
}) {
  function pathWithinAnyRoot(targetPath, roots) {
    const target = path.resolve(targetPath);
    return roots.some((rootPath) => {
      const root = path.resolve(rootPath);
      if (path.parse(root).root.toLowerCase() !== path.parse(target).root.toLowerCase()) return false;
      const relative = path.relative(root, target);
      return relative === "" || (!path.isAbsolute(relative) && !relative.startsWith(`..${path.sep}`) && relative !== "..");
    });
  }

  function readDirectory(directory, { requireCompleteScan = false } = {}) {
    try {
      return fs.readdirSync(directory, { withFileTypes: true });
    } catch (cause) {
      if (!requireCompleteScan) return [];
      const error = new Error(`无法读取人物目录 ${directory}，已保留原有作品记录`, { cause });
      error.statusCode = 409;
      error.code = "PERSON_FOLDER_SCAN_INCOMPLETE";
      throw error;
    }
  }

  function walkFiles(rootDir, options) {
    const results = [];
    const stack = [rootDir];

    while (stack.length) {
      const current = stack.pop();
      const entries = readDirectory(current, options);

      for (const entry of entries) {
        if (entry.isDirectory()) {
          const childPath = path.join(current, entry.name);
          if (!isExcludedDirName(entry.name) && !pathWithinAnyRoot(childPath, excludedRoots)) {
            stack.push(childPath);
          }
          continue;
        }

        if (entry.isFile()) {
          results.push(path.join(current, entry.name));
        }
      }
    }

    return results;
  }

  function directChildDirectories(rootDir, entries = readDirectory(rootDir)) {
    return entries.filter((entry) => {
      if (!entry.isDirectory() || isExcludedDirName(entry.name)) return false;
      return !pathWithinAnyRoot(path.join(rootDir, entry.name), excludedRoots);
    }).map((entry) => path.join(rootDir, entry.name));
  }

  function toMediaFile(fullPath, type) {
    const stat = safeStat(fullPath);
    return {
      id: createId(type[0], fullPath),
      type,
      name: path.basename(fullPath),
      title: fileBase(path.basename(fullPath)),
      ext: normalizeExt(fullPath),
      path: fullPath,
      relativePath: relativeFromRoot(fullPath),
      size: stat?.size || 0,
      modifiedAt: stat?.mtime?.toISOString() || null,
      playable: type === "video" ? isPlayableVideo(fullPath) : undefined
    };
  }

  function chooseCover(images, preferredBaseName, workDir) {
    if (!images.length) {
      return null;
    }

    const preferred = preferredBaseName.toLowerCase();
    const shallowBonus = 20;
    let cover = null;
    let bestScore = -1;
    for (const image of images) {
      const base = fileBase(image.name).toLowerCase();
      let score = 0;

      if (coverHints.has(base)) score += 120;
      if (base === preferred) score += 100;
      if (base.includes(preferred) || preferred.includes(base)) score += 30;
      if ([".jpg", ".jpeg", ".webp", ".png"].includes(image.ext)) score += 5;

      // Depth can only add the shallow bonus. Keep the first file on a tie.
      if (score + shallowBonus <= bestScore) continue;
      const depth = path.relative(workDir, image.path).split(path.sep).filter(Boolean).length;
      if (depth <= 1) score += shallowBonus;
      if (score > bestScore) {
        bestScore = score;
        cover = image;
      }
    }
    return cover;
  }

  function collectMediaFiles(files) {
    const videos = [];
    const images = [];
    const infos = [];

    for (const fullPath of files) {
      const name = path.basename(fullPath);
      if (isVideo(name)) {
        videos.push(toMediaFile(fullPath, "video"));
      } else if (isImage(name)) {
        images.push(toMediaFile(fullPath, "image"));
      } else if (isInfo(name)) {
        infos.push(toMediaFile(fullPath, "info"));
      }
    }

    videos.sort(compareNaturalName);
    images.sort(compareNaturalName);
    infos.sort(compareNaturalName);

    return { videos, images, infos };
  }

  function collectVideoFiles(files) {
    const videos = [];
    for (const fullPath of files) {
      if (isVideo(path.basename(fullPath))) videos.push(toMediaFile(fullPath, "video"));
    }
    return videos.sort(compareNaturalName);
  }

  function indexMatchingFiles(files, ignoreCase) {
    const positions = new Map();
    const byBase = new Map();
    const attachments = [];
    const baseKey = (name) => {
      const base = fileBase(name);
      return ignoreCase ? base.toLowerCase() : base;
    };
    for (const [index, fullPath] of files.entries()) {
      positions.set(fullPath, index);
      if (!isImage(fullPath) && !isInfo(fullPath)) continue;
      const entry = { index, name: path.basename(fullPath) };
      const key = baseKey(entry.name);
      if (!byBase.has(key)) byBase.set(key, []);
      byBase.get(key).push(entry);
      attachments.push(entry);
    }
    const namedSubtitles = createNamedSubtitleLookup(attachments);
    return (video) => {
      const indexes = new Set([positions.get(video.path)]);
      for (const entry of byBase.get(baseKey(video.name)) || []) indexes.add(entry.index);
      for (const entry of namedSubtitles(video.name)) indexes.add(entry.index);
      return [...indexes].sort((left, right) => left - right).map(index => files[index]);
    };
  }

  function registerFiles(index, files) {
    if (!(index.fileRefCounts instanceof Map)) index.fileRefCounts = new Map();
    for (const file of files) {
      index.filesById.set(file.id, file);
      index.fileRefCounts.set(file.id, Number(index.fileRefCounts.get(file.id) || 0) + 1);
    }
  }

  function createWork(personId, title, workDir, files, fallbackVideo = null, options = {}) {
    const { videos, images, infos } = collectMediaFiles(files);
    if (!videos.length && fallbackVideo) {
      videos.push(fallbackVideo);
    }

    if (!videos.length) {
      return null;
    }

    const identityPath = options.identityPath || workDir;
    const preferredBaseName = fallbackVideo ? fileBase(fallbackVideo.name) : path.basename(workDir);
    const cover = chooseCover(images, preferredBaseName, workDir);
    const playableCount = videos.filter((video) => video.playable).length;
    const modifiedAt = videos
      .map((video) => video.modifiedAt)
      .filter(Boolean)
      .sort()
      .at(-1) || null;

    return {
      id: createId("w", `${personId}|${identityPath}|${title}`),
      personId,
      title,
      directoryName: path.basename(identityPath),
      relativePath: relativeFromRoot(identityPath),
      coverId: cover?.id || null,
      videoCount: videos.length,
      playableCount,
      imageCount: images.length,
      infoCount: infos.length,
      modifiedAt,
      videos,
      images,
      infos
    };
  }

  function linkWork(personId, work, options) {
    if (options.linkWorks === false) return work;
    try {
      return linkScannedWork(personId, work);
    } catch (error) {
      if (error.code !== "AMBIGUOUS_LOCAL_WORK_BINDING" || !options.onBindingError) throw error;
      options.onBindingError(error, work);
      return null;
    }
  }

  function scanSingleVideoWorks(personId, personDir, options = {}) {
    const files = walkFiles(personDir, options);
    const videos = collectVideoFiles(files);
    const videoCountByDir = new Map();
    const filesByDir = new Map();
    for (const fullPath of files) {
      const dirKey = path.dirname(fullPath).toLowerCase();
      if (!filesByDir.has(dirKey)) filesByDir.set(dirKey, []);
      filesByDir.get(dirKey).push(fullPath);
    }
    for (const video of videos) {
      const dirKey = path.dirname(video.path).toLowerCase();
      videoCountByDir.set(dirKey, Number(videoCountByDir.get(dirKey) || 0) + 1);
    }
    const matchingFilesByDir = new Map();
    for (const [dirKey, count] of videoCountByDir) {
      if (count > 1) matchingFilesByDir.set(dirKey, indexMatchingFiles(filesByDir.get(dirKey), true));
    }

    return videos
      .map((video) => {
        const videoDir = path.dirname(video.path);
        const videoDirKey = videoDir.toLowerCase();
        const findMatches = matchingFilesByDir.get(videoDirKey);
        const matchingFiles = findMatches ? findMatches(video) : (filesByDir.get(videoDirKey) || [])
          .filter((fullPath) => fullPath === video.path || isImage(fullPath) || isInfo(fullPath));
        return createWork(personId, video.name, videoDir, matchingFiles, video, { identityPath: video.path });
      })
      .filter(Boolean)
      .map((work) => linkWork(personId, work, options))
      .filter(Boolean);
  }

  function scanPersonDirectory(personId, personDir, options = {}) {
    if (pathWithinAnyRoot(personDir, singleVideoRoots)) {
      return scanSingleVideoWorks(personId, personDir, options);
    }

    const works = [];

    const entries = readDirectory(personDir, options);
    const childDirs = directChildDirectories(personDir, entries);
    for (const childDir of childDirs) {
      const childFiles = walkFiles(childDir, options);
      const work = createWork(personId, path.basename(childDir), childDir, childFiles);
      if (work) {
        const linked = linkWork(personId, work, options);
        if (linked) works.push(linked);
      }
    }

    const rootFiles = entries.filter((entry) => entry.isFile()).map((entry) => path.join(personDir, entry.name));
    const rootVideos = collectVideoFiles(rootFiles);
    const findMatches = rootVideos.length > 1 ? indexMatchingFiles(rootFiles, false) : null;
    for (const video of rootVideos) {
      const matchingFiles = findMatches ? findMatches(video) : rootFiles.filter((fullPath) => {
        if (fullPath === video.path) return true;
        if (!isImage(fullPath) && !isInfo(fullPath)) return false;
        const name = path.basename(fullPath);
        return fileBase(name) === fileBase(video.name) || isNamedSubtitleForVideo(video.name, name);
      });
      const work = createWork(personId, video.name, personDir, matchingFiles, video);
      if (work) {
        const linked = linkWork(personId, work, options);
        if (linked) works.push(linked);
      }
    }

    return works;
  }

  function scanLibrary() {
    const index = emptyLibrary();
    const personBuckets = new Map();

    for (const rootPath of libraryRoots) {
      if (!fs.existsSync(rootPath)) {
        index.missingRoots.push(rootPath);
        continue;
      }

      index.availableRoots.push(rootPath);
      const personDirs = directChildDirectories(rootPath)
        .filter((dir) => !excludedDirs.has(path.basename(dir)))
        .sort((a, b) => personNameCollator.compare(path.basename(a), path.basename(b)));

      for (const personDir of personDirs) {
        const personName = path.basename(personDir);
        const personId = personName;
        let bucket = personBuckets.get(personName);

        if (!bucket) {
          bucket = {
            id: personId,
            name: personName,
            sourcePaths: [],
            works: []
          };
          personBuckets.set(personName, bucket);
        }

        bucket.sourcePaths.push(relativeFromRoot(personDir));
        bucket.works.push(...scanPersonDirectory(bucket.id, personDir));
      }
    }

    if (!index.availableRoots.length) {
      throw new Error(`资料库路径不存在：${libraryRoots.join("; ")}`);
    }

    const buckets = [...personBuckets.values()].sort((a, b) =>
      personNameCollator.compare(a.name, b.name)
    );

    for (const bucket of buckets) {
      const works = bucket.works.sort(compareNaturalTitle);

      for (const work of works) {
        registerFiles(index, [...work.videos, ...work.images, ...work.infos]);
        index.worksById.set(work.id, work);
      }

      const coverId = works.find((work) => work.coverId)?.coverId || null;
      const videoCount = works.reduce((sum, work) => sum + work.videoCount, 0);
      const playableCount = works.reduce((sum, work) => sum + work.playableCount, 0);
      const infoCount = works.reduce((sum, work) => sum + work.infoCount, 0);
      const imageCount = works.reduce((sum, work) => sum + work.imageCount, 0);
      const modifiedAt = works
        .map((work) => work.modifiedAt)
        .filter(Boolean)
        .sort()
        .at(-1) || null;

      const person = {
        id: bucket.id,
        name: bucket.name,
        relativePath: bucket.sourcePaths[0] || "",
        sourcePaths: bucket.sourcePaths,
        sourceCount: bucket.sourcePaths.length,
        coverId,
        workCount: works.length,
        videoCount,
        playableCount,
        imageCount,
        infoCount,
        modifiedAt,
        works: works.map((work) => work.id)
      };

      index.people.push(person);
      index.peopleById.set(person.id, person);
    }

    recalculateLibraryTotals(index);
    return index;
  }

  return {
    chooseCover,
    collectMediaFiles,
    registerFiles,
    scanLibrary,
    scanPersonDirectory,
    scanSingleVideoWorks
  };
}
