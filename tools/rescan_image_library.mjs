import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { galleryMediaSources, parsePhotoSetRoots } from "../src/platform/server/root-config.js";
import { createImageGalleryDbService } from "../src/modules/content-index/server/image-gallery-db-service.js";
import { createImageLibraryService } from "../src/modules/content-index/server/image-library-service.js";
import { createPhotoLibraryStore } from "../src/modules/content-index/server/photo-library-store.js";
import { archiveDiskSignature } from "../src/platform/server/archive-image-service.js";
import { safeChildPath } from "../src/platform/server/request-io.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.resolve(process.env.FANHAO_DATA_DIR || path.join(REPO_ROOT, "data"));
const IMAGE_GALLERY_DB_PATH = path.join(DATA_DIR, "image-gallery.sqlite");

const EXCLUDED_DIRS = new Set(["$RECYCLE.BIN", "System Volume Information", "Recovery"]);
const ARCHIVE_EXTS = new Set([".zip", ".cbz", ".rar", ".7z"]);
const VIDEO_EXTS = new Set([".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".m4v", ".ts", ".m2ts", ".webm", ".iso"]);
const DIRECT_VIDEO_EXTS = new Set([".mp4", ".m4v", ".webm"]);
const PHOTO_COLLECTION_ROOT_VALUE = "__fanhao_photo_collection_root__";
const VALID_SCAN_SCOPES = new Set(["all", "photo", "media", "movie", "tv", "anime"]);
const indexNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function emitProgress(progress = {}) {
  console.log(`IMAGE_LIBRARY_PROGRESS ${JSON.stringify(progress)}`);
}

function normalizeExt(fileName) {
  return path.extname(fileName).toLowerCase();
}

function createId(prefix, value) {
  return `${prefix}_${Buffer.from(value).toString("base64url")}`;
}

function parseArgs(argv) {
  const options = { scope: "all" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--scope") {
      options.scope = String(argv[++index] || "all").trim().toLowerCase();
    } else if (arg === "--photo-only") {
      options.scope = "photo";
    } else if (arg === "--media-only") {
      options.scope = "media";
    } else if (arg === "--western-only") {
      options.scope = "media";
    } else if (arg === "--movie-only") {
      options.scope = "movie";
    } else if (arg === "--tv-only") {
      options.scope = "tv";
    } else if (arg === "--anime-only") {
      options.scope = "anime";
    }
  }
  if (options.scope === "movies") options.scope = "movie";
  if (options.scope === "television") options.scope = "tv";
  if (options.scope === "animation") options.scope = "anime";
  if (options.scope === "western") options.scope = "media";
  if (!VALID_SCAN_SCOPES.has(options.scope)) options.scope = "all";
  return options;
}

function isExcludedDirName(name) {
  const lower = name.toLowerCase();
  return EXCLUDED_DIRS.has(name) || name.startsWith("$") || name.startsWith(".") || lower.startsWith("found.");
}

function isArchiveFile(fileName) {
  return ARCHIVE_EXTS.has(normalizeExt(fileName));
}

function isVideo(fileName) {
  return VIDEO_EXTS.has(normalizeExt(fileName));
}

function imageLibraryRootLabel(rootPath) {
  const parsed = path.parse(rootPath);
  const trimmed = String(rootPath || "").replace(/[\\/]+$/g, "");
  return path.basename(trimmed) || parsed.root || rootPath;
}

function cleanPhotoPersonCandidate(value) {
  let text = String(value || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[【\[][^【】\[\]]*(?:\d+\s*[PpVv]|[KMGT]B|[KMGT])[^\]】]*[】\]]\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s._-]+|[\s._-]+$/g, "");
  const bracketOnly = text.match(/^\[([^\]]+)\]$/);
  if (bracketOnly) text = bracketOnly[1].trim() || text;
  return text;
}

function isPhotoSetNumberBucket(value) {
  const text = cleanPhotoPersonCandidate(value).toLowerCase();
  return !text || /^(?:vol|no)\.?\s*\d*$/.test(text) || /^第?\d+[期辑部卷]?$/.test(text);
}

function isPhotoSetOrganizationPart(value) {
  const text = cleanPhotoPersonCandidate(value).toLowerCase();
  return /(?:写真|专辑|影像|女神|美腿|尤果|尤物|丝社|爱秀|丽柜|秀人|雅拉伊|ugirls|beautyleg|graphis|ssa|ligui|xiuren|yalayi|ishow|mygirl|tukmo)/i.test(text);
}

function photoPersonFromTail(value) {
  const text = cleanPhotoPersonCandidate(value);
  if (!text) return "";
  const appearance = text.match(/(?:出镜(?:妹子|模特|者)?|模特|model|coser|cn)[:：]\s*([^/|,，;；\[\]【】()（）]+)/i);
  if (appearance) return cleanPhotoPersonCandidate(appearance[1]);
  const tokens = text.split(/\s+/).map(cleanPhotoPersonCandidate).filter(Boolean);
  if (tokens.length > 1) {
    for (let index = tokens.length - 1; index >= 0; index -= 1) {
      if (!isPhotoSetNumberBucket(tokens[index])) return tokens[index];
    }
  }
  return isPhotoSetNumberBucket(text) ? "" : text;
}

function inferPhotoSetPersonFromTitle(title) {
  const base = cleanPhotoPersonCandidate(
    String(title || "")
      .replace(/\.(?:zip|cbz|rar|7z)$/i, "")
      .replace(/^\[[^\]]+\]\s*/g, "")
  );
  if (!base) return "";
  const appearance = base.match(/(?:出镜(?:妹子|模特|者)?|模特|model|coser|cn)[:：]\s*([^/|,，;；\[\]【】()（）]+)/i);
  if (appearance) return cleanPhotoPersonCandidate(appearance[1]);
  const numbered =
    base.match(/(?:VOL|NO)\.?\s*\d+[\s._-]+(.+)$/i) ||
    base.match(/\d{4}[._-]\d{2}[._-]\d{2}[\s._-]+(.+)$/);
  if (numbered) return photoPersonFromTail(numbered[1]);
  const codePrefix = base.match(/^[A-Za-z]{1,6}-?\d+\s+(.+)$/);
  if (codePrefix) return photoPersonFromTail(codePrefix[1]);
  const leadingNumber = base.match(/^\d{2,}[\s._-]+(.+)$/);
  if (leadingNumber) return photoPersonFromTail(leadingNumber[1]);
  const nameBeforeNumber = base.match(/^([^\d].*?)\d{2,}\s+.+$/);
  if (nameBeforeNumber) return cleanPhotoPersonCandidate(nameBeforeNumber[1]);
  return "";
}

function inferPhotoSetPersonFromCategory(category) {
  const text = cleanPhotoPersonCandidate(category);
  const numberedName = text.match(/-\s*\d+\s+(.+)$/);
  return numberedName ? cleanPhotoPersonCandidate(numberedName[1]) : "";
}

function inferPhotoSetPerson(parts, title) {
  const cleanedParts = parts.map((part) => String(part || "").trim()).filter(Boolean);
  const category = cleanedParts[0] || "";
  const isXiuren = category.toLowerCase().includes("xiuren") || category.includes("秀人");
  const pathPersonParts = cleanedParts.slice(1).filter((part) => !isPhotoSetNumberBucket(part));
  const titlePerson = inferPhotoSetPersonFromTitle(title);
  if (category.toLowerCase().includes("cos") && pathPersonParts[0]) return cleanPhotoPersonCandidate(pathPersonParts[0]);
  if (!isXiuren && pathPersonParts.length) {
    const pathPerson = cleanPhotoPersonCandidate(pathPersonParts[pathPersonParts.length - 1]);
    const pathLooksLikeOrganization =
      isPhotoSetOrganizationPart(category) || pathPersonParts.some((part) => isPhotoSetOrganizationPart(part));
    if (titlePerson && pathLooksLikeOrganization) return titlePerson;
    return pathPerson;
  }
  if (titlePerson) return titlePerson;
  if (!isXiuren) return inferPhotoSetPersonFromCategory(category);
  return "";
}

function walkMatchingFiles(rootPath, predicate, label) {
  const results = [];
  const root = path.resolve(rootPath);
  if (!fs.statSync(root).isDirectory()) throw new Error(`扫描目录不可用 ${root}`);
  const changedDirectory = (directory) => new Error(`扫描期间${label === "photo" ? "图库" : "影视"}子目录已变化 ${directory}`);
  const stack = [{ directory: root, identity: null }];
  let visitedDirs = 0;
  while (stack.length) {
    const { directory: current, identity } = stack.pop();
    visitedDirs += 1;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    if (identity) {
      // A disconnected/replaced child can still enumerate as a valid, empty
      // directory. Check the entry we scheduled before using its contents.
      const stat = fs.lstatSync(current, { bigint: true });
      if (!stat.isDirectory() || stat.dev !== identity.dev || stat.ino !== identity.ino || stat.birthtimeNs !== identity.birthtimeNs) {
        throw changedDirectory(current);
      }
    }

    for (const entry of entries) {
      if (isExcludedDirName(entry.name)) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        const stat = fs.lstatSync(fullPath, { bigint: true });
        if (stat.isSymbolicLink()) continue;
        if (!stat.isDirectory()) throw changedDirectory(fullPath);
        const { dev, ino, birthtimeNs } = stat;
        stack.push({ directory: fullPath, identity: { dev, ino, birthtimeNs } });
        continue;
      }
      if (entry.isFile() && predicate(entry.name)) results.push(fullPath);
    }

    if (visitedDirs % 2000 === 0) {
      console.log(`[${label}] visited ${visitedDirs.toLocaleString()} dirs, found ${results.length.toLocaleString()} files`);
    }
  }
  results.sort(indexNameCollator.compare);
  return results;
}

function photoSetCoverUrl(albumId, updatedAt = "") {
  const suffix = updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : "";
  return `/media/gallery-cover/${encodeURIComponent(albumId)}${suffix}`;
}

function publicPhotoSetArchive(filePath, rootPath) {
  const stat = fs.lstatSync(filePath);
  const signature = archiveDiskSignature(filePath, stat);
  if (!signature) throw new Error(`扫描期间图包已变更 ${filePath}`);
  const relativePath = path.relative(rootPath, filePath);
  const dirParts = path
    .dirname(relativePath)
    .split(/[\\/]+/)
    .filter((part) => part && part !== ".");
  const title = path.basename(filePath, path.extname(filePath));
  const id = createId("ps", path.resolve(filePath));
  const category = dirParts[0] || imageLibraryRootLabel(rootPath);
  const updatedAt = stat ? new Date(stat.mtimeMs).toISOString() : "";
  return {
    id,
    type: "photoSet",
    title,
    category,
    subCategory: dirParts[1] || "",
    personName: inferPhotoSetPerson(dirParts, title),
    rootLabel: imageLibraryRootLabel(rootPath),
    sourceRoot: rootPath,
    relativePath,
    archiveExt: normalizeExt(filePath).slice(1),
    size: stat?.size || 0,
    updatedAt,
    archiveIdentity: signature.archiveIdentity,
    imageCount: null,
    coverUrl: photoSetCoverUrl(id, updatedAt)
  };
}

function mediaKindPrefix(kind) {
  if (kind === "western") return "gw";
  if (kind === "movie") return "gf";
  if (kind === "tv") return "gt";
  if (kind === "anime") return "ga";
  return "gm";
}

function mediaTitleFromFile(filePath) {
  return path.basename(filePath, path.extname(filePath)).replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
}

function publicGalleryMediaFile(filePath, rootPath, source) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile()) throw new Error(`扫描期间影视文件已变化 ${filePath}`);
  const relativePath = path.relative(rootPath, filePath);
  const dirParts = path
    .dirname(relativePath)
    .split(/[\\/]+/)
    .filter((part) => part && part !== ".");
  const ext = normalizeExt(filePath);
  const title = mediaTitleFromFile(filePath);
  const id = createId(mediaKindPrefix(source.kind), `${source.kind}|${path.resolve(filePath)}`);
  const parentName = dirParts[dirParts.length - 1] || "";
  const category = dirParts[0] || source.label;
  const episodic = source.kind === "tv" || source.kind === "anime";
  const seriesName = episodic ? parentName || category : source.kind === "movie" ? parentName : "";
  const personName = source.kind === "western" ? category : episodic ? seriesName : "";
  return {
    id,
    type: "media",
    mediaKind: source.kind,
    kindLabel: source.label,
    title,
    category,
    subCategory: dirParts[1] || "",
    personName,
    seriesName,
    rootLabel: source.label,
    sourceRoot: rootPath,
    relativePath,
    ext: ext.slice(1),
    size: stat.size,
    updatedAt: new Date(stat.mtimeMs).toISOString(),
    playable: DIRECT_VIDEO_EXTS.has(ext),
    streamUrl: `/media/gallery-video/${encodeURIComponent(id)}`,
    coverUrl: ""
  };
}

function scanPhotoSetLibrary(photoRoots, previousRoots, checkedRoots) {
  const roots = [];
  const available = new Set(previousRoots.filter(root => root?.exists && typeof root.root === "string")
    .map(root => scanPathKey(root.root)));
  let indexed = null;
  const albums = [];
  const seen = new Set();
  const rootTotal = photoRoots.length;
  for (const [rootIndex, rootPath] of photoRoots.entries()) {
    const label = imageLibraryRootLabel(rootPath);
    const rootPosition = rootIndex + 1;
    const startPercent = 5 + Math.round((rootIndex / rootTotal) * 80);
    emitProgress({
      phase: "photo-root",
      percent: startPercent,
      root: rootPath,
      rootIndex: rootPosition,
      rootTotal,
      itemCount: albums.length,
      message: `正在扫描 ${label}`
    });
    const identity = readScanRoot(rootPath);
    roots.push({ root: rootPath, label, exists: Boolean(identity) });
    if (!identity) {
      const key = scanPathKey(rootPath);
      if (available.has(key)) throw new Error(`原图库目录暂不可用 ${rootPath}`);
      indexed ??= new Set(libraryStore.indexedPhotoRoots().filter(root => typeof root.root === "string")
        .map(root => scanPathKey(root.root)));
      if (indexed.has(key)) throw new Error(`原图库目录暂不可用 ${rootPath}`);
      console.log(`[photo] missing ${rootPath}`);
      emitProgress({
        phase: "photo-root-complete",
        percent: 5 + Math.round((rootPosition / rootTotal) * 80),
        root: rootPath,
        rootIndex: rootPosition,
        rootTotal,
        itemCount: albums.length,
        message: `${label} 不可用，已跳过`
      });
      continue;
    }
    checkedRoots.push({ rootPath, identity, label: "图库" });
    console.log(`[photo] scanning ${rootPath}`);
    const files = walkMatchingFiles(rootPath, isArchiveFile, "photo");
    console.log(`[photo] ${rootPath}: ${files.length.toLocaleString()} archives`);
    for (const filePath of files) {
      const key = path.resolve(filePath).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      albums.push(publicPhotoSetArchive(filePath, rootPath));
    }
    emitProgress({
      phase: "photo-root-complete",
      percent: 5 + Math.round((rootPosition / rootTotal) * 80),
      root: rootPath,
      rootIndex: rootPosition,
      rootTotal,
      itemCount: albums.length,
      message: `已扫描 ${rootPosition}/${rootTotal} 个目录`
    });
  }
  albums.sort((a, b) => {
    const timeDiff = new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
    return timeDiff || indexNameCollator.compare(a.title, b.title);
  });
  return { roots, photoSets: albums };
}

function readScanRoot(root) {
  try {
    const stat = fs.statSync(root, { bigint: true });
    return stat.isDirectory() ? { dev: stat.dev, ino: stat.ino, realPath: fs.realpathSync.native(root) } : null;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
    throw error;
  }
}

function scanPathKey(file) {
  return path.resolve(file).toLowerCase();
}

function mediaRootKey(kind, root) {
  return JSON.stringify([kind, scanPathKey(root)]);
}

function scanGalleryMediaLibrary(sources, previousRoots, checkedRoots, seen = new Set()) {
  const available = new Set(previousRoots.filter(root => root?.exists && typeof root.root === "string")
    .map(root => mediaRootKey(root.kind, root.root)));
  let indexed = null;
  const roots = [];
  const items = [];
  for (const source of sources) {
    for (const rootPath of source.roots) {
      const identity = readScanRoot(rootPath);
      roots.push({ kind: source.kind, label: source.label, root: rootPath, rootLabel: imageLibraryRootLabel(rootPath), exists: Boolean(identity) });
      if (!identity) {
        const key = mediaRootKey(source.kind, rootPath);
        if (available.has(key)) throw new Error(`原影视目录暂不可用 ${rootPath}`);
        // Older scoped scans could mark an unscanned root unavailable while
        // leaving its rows in the snapshot. Those rows also prove ownership.
        indexed ??= new Set(libraryStore.indexedMediaRoots().filter(root => typeof root.root === "string")
          .map(root => mediaRootKey(root.kind, root.root)));
        if (indexed.has(key)) throw new Error(`原影视目录暂不可用 ${rootPath}`);
        console.log(`[${source.kind}] missing ${rootPath}`);
        continue;
      }
      checkedRoots.push({ rootPath, identity, label: "影视" });
      console.log(`[${source.kind}] scanning ${rootPath}`);
      const files = walkMatchingFiles(rootPath, isVideo, source.kind);
      console.log(`[${source.kind}] ${rootPath}: ${files.length.toLocaleString()} videos`);
      for (const filePath of files) {
        const key = scanPathKey(filePath);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(publicGalleryMediaFile(filePath, rootPath, source));
      }
    }
  }
  return { mediaRoots: roots, mediaItems: items.sort(compareGalleryMediaItems) };
}

function verifyScannedRoots(checkedRoots) {
  for (const { rootPath, identity, label } of checkedRoots) {
    const current = readScanRoot(rootPath);
    if (!current || current.dev !== identity.dev || current.ino !== identity.ino || current.realPath !== identity.realPath) {
      throw new Error(`扫描期间${label}目录已变化 ${rootPath}`);
    }
  }
}

function compareGalleryMediaItems(a, b) {
  if (a.mediaKind !== b.mediaKind) return a.mediaKind.localeCompare(b.mediaKind);
  const timeDiff = new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
  return timeDiff || indexNameCollator.compare(a.title, b.title);
}

function scanScopedMediaLibrary(sources, kind, previous, checkedRoots) {
  if (!kind) return scanGalleryMediaLibrary(sources, previous.mediaRoots, checkedRoots);
  const configured = new Set(sources.flatMap(source => source.roots.map(root => mediaRootKey(source.kind, root))));
  const retained = previous.mediaItems.filter(item => item.mediaKind !== kind
    && (typeof item.sourceRoot !== "string" || configured.has(mediaRootKey(item.mediaKind, item.sourceRoot))));
  const ownedPaths = new Set();
  // A single-kind scan retains published owners from the other kinds. A full
  // scan can reassign an overlap in configured source order.
  for (const { sourceRoot, relativePath } of retained) {
    if (typeof sourceRoot !== "string" || typeof relativePath !== "string" || !relativePath) continue;
    const file = safeChildPath(sourceRoot, relativePath);
    if (file) ownedPaths.add(scanPathKey(file));
  }
  const selectedSources = sources.filter((source) => source.kind === kind);
  const scanned = scanGalleryMediaLibrary(selectedSources, previous.mediaRoots, checkedRoots, ownedPaths);
  const roots = new Map([...previous.mediaRoots.filter(root => root?.kind !== kind && typeof root?.root === "string"), ...scanned.mediaRoots]
    .map(root => [mediaRootKey(root.kind, root.root), root]));
  return {
    mediaRoots: sources.flatMap(source => source.roots.map(root => roots.get(mediaRootKey(source.kind, root)))).filter(Boolean),
    mediaItems: [...retained, ...scanned.mediaItems].sort(compareGalleryMediaItems)
  };
}

const startedAt = Date.now();
const { scope } = parseArgs(process.argv.slice(2));
const scanPhoto = scope === "all" || scope === "photo";
const scanMedia = scope !== "photo";
const mediaKind = ["movie", "tv", "anime"].includes(scope) ? scope : "";
const photoRoots = parsePhotoSetRoots(process.env);
const mediaSources = galleryMediaSources(process.env);
const galleryDb = createImageGalleryDbService({
  dbPath: IMAGE_GALLERY_DB_PATH,
  ensureDataDir: () => fs.mkdirSync(DATA_DIR, { recursive: true })
});
const libraryStore = createPhotoLibraryStore({
  getDb: galleryDb.getDb,
  archiveExts: ARCHIVE_EXTS,
  directVideoExts: DIRECT_VIDEO_EXTS,
  galleryMediaSources: mediaSources,
  photoSetRoots: photoRoots,
  videoExts: VIDEO_EXTS,
  project: createImageLibraryService({ photoCollectionRootValue: PHOTO_COLLECTION_ROOT_VALUE,
    photoSetService: { coverUrl: photoSetCoverUrl } }).projectPhotoIndex
});

console.log(`[image-library] scope=${scope}`);
console.log(`[image-library] sqlite=${IMAGE_GALLERY_DB_PATH}`);
emitProgress({ phase: "start", percent: 1, message: "正在准备图库扫描" });
try {
  const previous = libraryStore.rescanBaseline({ photo: scanPhoto, media: scanMedia, includeMediaItems: Boolean(mediaKind) });
  const checkedRoots = [];
  const photo = scanPhoto ? scanPhotoSetLibrary(photoRoots, previous.photoRoots, checkedRoots) : null;
  const media = scanMedia ? scanScopedMediaLibrary(mediaSources, mediaKind, previous, checkedRoots) : null;
  verifyScannedRoots(checkedRoots);
  const index = { ...photo, ...media, scannedAt: new Date().toISOString() };
  const photoCount = photo?.photoSets.length ?? 0;
  const mediaCount = media?.mediaItems.length ?? 0;
  const itemCount = scanPhoto ? photoCount : mediaCount;

  emitProgress({ phase: "write", percent: 94, itemCount, message: "正在写入图库索引" });
  libraryStore.publish(index, { expectedPublication: previous, photo: scanPhoto, media: scanMedia });
  emitProgress({ phase: "complete", percent: 100, photoSets: photoCount, itemCount, message: "图库索引刷新完成" });
  console.log([
    `[image-library] done in ${Math.round((Date.now() - startedAt) / 1000)}s`,
    ...(scanPhoto ? [`photoSets=${photoCount.toLocaleString()}`] : []),
    ...(scanMedia ? [`mediaItems=${mediaCount.toLocaleString()}`] : []),
    `host=${os.hostname()}`
  ].join(" "));
} finally {
  galleryDb.close();
}
