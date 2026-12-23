import fs from "node:fs";
import path from "node:path";
import { ADMIN_SCRIPT_DEFINITIONS, JAVDB_BATCH_PACING_ARGS } from "./lib/admin-script-registry.js";
import { normalizeWorkCode as parseNormalizedWorkCode, workCodeKey } from "./lib/code-parser.js";
import { hasLocalWorkMarkerPrefix, stripLocalWorkMarkerPrefix } from "./lib/local-work-marker.js";
import { decodeInfoBuffer, isSubtitleLikeInfoText, parseInfoMetadata, renderInfoMetadataText } from "./lib/info-metadata.js";
import { SERVER_CONFIG } from "./src/bootstrap/server-config.js";
import { discoverFanHaoModules } from "./src/fanhao/module-registry.js";
import { createActorAvatarService } from "./src/modules/fanhao/server/people/actor-avatar-service.js";
import { createActorMovieService } from "./src/modules/fanhao/server/people/actor-movie-service.js";
import { createActorProfileService } from "./src/modules/fanhao/server/people/actor-profile-service.js";
import { createActorProfilePublicationLifecycleService } from "./src/modules/fanhao/server/people/actor-profile-publication-lifecycle-service.js";
import { createEmptyPersonCleanupService } from "./src/modules/fanhao/server/people/empty-person-cleanup-service.js";
import { createPersonFolderMutationService } from "./src/modules/fanhao/server/people/person-folder-mutation-service.js";
import { createPersonOrganizationService } from "./src/modules/fanhao/server/people/person-organization-service.js";
import { createAdminActorAvatarService } from "./src/modules/fanhao/server/admin/admin-actor-avatar-service.js";
import { createAdminCoreMutationService } from "./src/modules/fanhao/server/admin/admin-core-mutation-service.js";
import { createAdminMaintenanceTaskService } from "./src/modules/fanhao/server/admin/admin-maintenance-task-service.js";
import { createAdminPersonService } from "./src/modules/fanhao/server/admin/admin-person-service.js";
import { createCoreDbService } from "./src/modules/fanhao/server/library/core-db-service.js";
import { createCrossStoreOutboxService } from "./src/modules/fanhao/server/library/cross-store-outbox-service.js";
import { ACTOR_MOVIE_CACHE_TABLES, ACTOR_MOVIE_INFO_CACHE_TABLES, ACTOR_PROFILE_CACHE_TABLES, STUDIO_CATALOG_CACHE_TABLES, cacheDependencyTables, compositeTableStamp } from "./src/modules/fanhao/server/library/cache-contracts.js";
import { createCoreLibraryService } from "./src/modules/fanhao/server/library/core-library-service.js";
import { createCoreLibrarySyncService } from "./src/modules/fanhao/server/library/core-library-sync-service.js";
import { ensureRealPathWithinRoots } from "./src/platform/server/library-path-safety.js";
import { createFanhaoDependencies } from "./src/modules/fanhao/server/composition.js";
import { createFanhaoProcessAdapter } from "./src/modules/fanhao/server/admin/product-processes.js";
import { createFavoriteStateService } from "./src/modules/fanhao/server/collections/favorite-state-service.js";
import { createLibraryPathServices } from "./src/modules/fanhao/server/library/library-paths.js";
import { createLocalLibraryIndexService } from "./src/modules/fanhao/server/library/local-library-index-service.js";
import { createLocalLibraryScanService } from "./src/modules/fanhao/server/library/local-library-scan-service.js";
import { createManualCoverStateService } from "./src/modules/fanhao/server/works/manual-cover-state-service.js";
import { createMediaFileRelocationService } from "./src/modules/fanhao/server/works/media-file-relocation-service.js";
import { createMissingCodeSearchService } from "./src/modules/fanhao/server/works/missing-code-search-service.js";
import { createPeopleScopeService } from "./src/modules/fanhao/server/people/people-scope-service.js";
import { createPersonLibraryService } from "./src/modules/fanhao/server/people/person-library-service.js";
import { createPersonListService } from "./src/modules/fanhao/server/people/person-list-service.js";
import { createPersonMergeService } from "./src/modules/fanhao/server/people/person-merge-service.js";
import { bindPersonLocation, canonicalPersonId, createCanonicalPersonReader } from "./src/modules/fanhao/server/people/person-identity.js";
import { createPlaybackProgressService } from "./src/modules/fanhao/server/playback/playback-progress-service.js";
import { createCodePrefixService } from "./src/modules/fanhao/server/catalog/code-prefix-service.js";
import { createJavdbPrefixMetadata } from "./src/modules/fanhao/server/catalog/javdb-prefix-metadata.js";
import { createRankingService } from "./src/modules/fanhao/server/catalog/ranking-service.js";
import { createStudioService } from "./src/modules/fanhao/server/catalog/studio-service.js";
import { createUserStateService } from "./src/modules/fanhao/server/collections/user-state-service.js";
import { createAccountUserStateService } from "./src/modules/fanhao/server/collections/account-user-state-service.js";
import { createWorkImageService } from "./src/modules/fanhao/server/works/image-service.js";
import { createWorkPresenterService } from "./src/modules/fanhao/server/works/presenter-service.js";
import { createWorkCodeIndexService } from "./src/modules/fanhao/server/works/work-code-index-service.js";
import { createWorkCoverMutationService } from "./src/modules/fanhao/server/works/work-cover-mutation-service.js";
import { createWorkFilterService } from "./src/modules/fanhao/server/works/work-filter-service.js";
import { createWorkInfoService } from "./src/modules/fanhao/server/works/work-info-service.js";
import { createWorkLocalMutationService } from "./src/modules/fanhao/server/works/work-local-mutation-service.js";
import { createWorkMoveJobService } from "./src/modules/fanhao/server/works/work-move-job-service.js";
import { createWorkSearchIndexService } from "./src/modules/fanhao/server/works/work-search-index-service.js";
import { createWorkSorter } from "./src/modules/fanhao/server/works/work-sorter.js";
import { createWorkSortMetadata } from "./src/modules/fanhao/server/works/work-sort-metadata.js";
import { isAnimeWork } from "./src/modules/fanhao/server/works/work-category.js";
import { createAdminScriptService } from "./src/modules/system/server/admin-script-service.js";
import { createAdminSettingsService } from "./src/modules/system/server/admin-settings-service.js";
import { createAdminTaskOrchestrationService } from "./src/modules/system/server/admin-task-orchestration-service.js";
import { createAdminTaskService } from "./src/modules/system/server/admin-task-service.js";
import { createAccessAnalyticsService } from "./src/modules/system/server/access-analytics-service.js";
import { createAppConfigService } from "./src/modules/system/server/app-config-service.js";
import { createWorkClassificationService } from "./src/modules/fanhao/server/works/work-classification-service.js";
import { createDoubanCookieService } from "./src/modules/system/server/douban-cookie-service.js";
import { createIpRegionService } from "./src/modules/system/server/ip-region-service.js";
import { createAccessLogger } from "./src/platform/server/access-log.js";
import { createArchiveImageService } from "./src/platform/server/archive-image-service.js";
import { createAuthServices } from "./src/platform/server/auth.js";
import { createFileServer } from "./src/platform/server/file-server.js";
import { createRequestHandler } from "./src/platform/server/http-app.js";
import { createImageReaderCacheService } from "./src/platform/server/image-reader-cache-service.js";
import { createMediaBlobWorkerClient } from "./src/platform/server/media-blob-worker-client.js";
import { createMediaResponseService } from "./src/platform/server/media-response-service.js";
import { createMediaStreamService } from "./src/platform/server/media-stream-service.js";
import { readBodyText, readJsonBody, readJsonFile, safeChildPath } from "./src/platform/server/request-io.js";
import { sendJson, sendJsonParts, sendText, sendHtml, redirect, notFound } from "./src/platform/server/responses.js";
import { createServerHost } from "./src/platform/server/server-host.js";
import { createStaticFileServer } from "./src/platform/server/static-files.js";
import { createVideoProbeCacheService } from "./src/platform/server/video-probe-cache-service.js";
import { classifyIntakeAds, fetchIntakeMetadata, fetchIntakeMetadataBatch, probeIntakeVideo } from "./src/modules/fanhao/server/workflows/intake-files.js";
import { createVideoProbeService } from "./src/platform/server/video-probe-service.js";

const product = SERVER_CONFIG.PRODUCT;
if (product.id === "short-videos") throw new Error("Use server-short-videos.js for the standalone short-video product");
const withGallery = product.id === "suite";
const sharedWorkSorter = createWorkSorter({
  displayWorkTitle,
  progressForWork: (work) => playbackProgressService.getWorkProgress(work),
  metadataForWork: createWorkSortMetadata({
    infoForWork: work => workInfoFacetRow(work.id),
    firstNumber: firstPresentNumber,
    releaseDateFor: (row, work) => firstPresentText(row?.release_date, work.infoSummary?.releaseDate)
  })
});
// Disabled products are not imported: a FanHao-only installation does not need
// the photos/media/content-index source trees or their runtime state.
const { createImageGalleryDbService } = withGallery ? await import("./src/modules/content-index/server/image-gallery-db-service.js") : {};
const { createPhotoCategoryCoverStore } = withGallery ? await import("./src/modules/content-index/server/photo-category-cover-store.js") : {};
const { createImageLibraryIndexService } = withGallery ? await import("./src/modules/content-index/server/image-library-index-service.js") : {};
const { createImageLibraryService } = withGallery ? await import("./src/modules/content-index/server/image-library-service.js") : {};
const { createPhotoBrowseCategoryStore } = withGallery ? await import("./src/modules/content-index/server/photo-browse-category-store.js") : {};
const { createPhotoLibraryStore } = withGallery ? await import("./src/modules/content-index/server/photo-library-store.js") : {};
const { createPhotoPublisherStore } = withGallery ? await import("./src/modules/content-index/server/photo-publisher-store.js") : {};
const { createGalleryMediaService } = withGallery ? await import("./src/modules/media/server/gallery-media-service.js") : {};
const { createGalleryMetadataService } = withGallery ? await import("./src/modules/media/server/gallery-metadata-service.js") : {};
const { createMangaService } = withGallery ? await import("./src/modules/photos/server/manga-service.js") : {};
const { createPhotoSetService } = withGallery ? await import("./src/modules/photos/server/photo-set-service.js") : {};

const {
  ACCESS_ANALYTICS_DB_PATH,
  ACCESS_LOG_PATH,
  ACTOR_AVATAR_EXTS,
  ADMIN_TASK_HISTORY_LIMIT,
  ADMIN_TASKS_PATH,
  ANDROID_UPDATE_DIR,
  APP_CONFIG_PATH,
  ARCHIVE_EXTS,
  ARCHIVE_IMAGE_EXTS,
  ARCHIVE_READER_HELPER_PATH,
  AUTH_SECRET_PATH,
  CORE_DB_PATH,
  CORE_IMAGE_DB_PATH,
  COVER_HINTS,
  DATA_DIR,
  DEFAULT_FAVORITE_FOLDER_ID,
  DEFAULT_FAVORITE_FOLDER_NAME,
  DEFAULT_IMAGE_READER_CACHE_MAX_BYTES,
  DEFAULT_VIDEO_CHUNK_BYTES,
  DEFAULT_WORK_LIMIT,
  DIRECT_VIDEO_EXTS,
  DOUBAN_COOKIE_PATH,
  EXCLUDED_DIRS,
  FFMPEG_PATH,
  FFPROBE_PATH,
  GALLERY_MEDIA_COVER_GENERATOR_VERSION,
  GALLERY_MEDIA_SOURCES,
  HAS_NVENC,
  HOST,
  IMAGE_EXTS,
  IMAGE_GALLERY_COVER_BOX_SIZE,
  IMAGE_GALLERY_COVER_MAX_BYTES,
  IMAGE_GALLERY_DB_PATH,
  IMAGE_READER_CACHE_CLEANUP_INTERVAL_MS,
  IMAGE_READER_CACHE_CLEANUP_TARGET_RATIO,
  IMAGE_READER_CACHE_DIR,
  IMAGE_READER_CACHE_TOUCH_THROTTLE_MS,
  IMAGE_READER_LIST_CACHE_TTL_MS,
  INFO_EXTS,
  IP2REGION_XDB_PATH,
  JAVDB_115_COOKIE_PROFILE_DIR,
  LIBRARY_ROOTS,
  LOCAL_ACTOR_AVATAR_SOURCE,
  MANGA_DATABASE_PATH,
  MANGA_LIBRARY_ROOT,
  MAX_ACTOR_AVATAR_BYTES,
  MAX_FAVORITE_FOLDERS,
  MAX_IMAGE_LIBRARY_ITEM_LIMIT,
  MAX_IMAGE_READER_CACHE_MAX_BYTES,
  MAX_INFO_BYTES,
  MAX_REMOTE_IMAGE_BYTES,
  MAX_WORK_LIMIT,
  MIME_TYPES,
  MIN_IMAGE_READER_CACHE_MAX_BYTES,
  MODULES_DIR,
  MUSIC_DB_PATH,
  MUSIC_ROOTS,
  NOVEL_DB_PATH,
  NOVEL_UPLOAD_MAX_BODY_BYTES,
  PHOTO_COLLECTION_ROOT_VALUE,
  PHOTO_SET_COVER_GENERATOR_VERSION,
  PHOTO_SET_ROOTS,
  PLAYABLE_VIDEO_EXTS,
  PORT,
  PROJECT_ROOT,
  PUBLIC_DIR,
  PYTHON_PATH,
  RECENT_WATCHED_DAYS,
  SHORT_VIDEO_ROOTS,
  USER_STATE_PATH,
  VIDEO_EXTS,
  VIDEO_PROBE_CACHE_LIMIT,
  WESTERN_LIBRARY_ROOTS
} = SERVER_CONFIG;

const naturalTextCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const staticFiles = createStaticFileServer({
  publicDir: PUBLIC_DIR,
  mimeTypes: MIME_TYPES,
  normalizeExt,
  notFound
});
const { serveStatic } = staticFiles;
const fileServer = createFileServer({
  defaultChunkBytes: DEFAULT_VIDEO_CHUNK_BYTES,
  mimeTypes: MIME_TYPES,
  normalizeExt,
  notFound
});
const { serveDownloadFile, serveInlineFile, serveRangedFile, serveWholeFile } = fileServer;
const mangaService = withGallery ? createMangaService({
  databasePath: MANGA_DATABASE_PATH,
  projectRoot: PROJECT_ROOT,
  pythonPath: PYTHON_PATH,
  root: MANGA_LIBRARY_ROOT,
  mimeTypes: MIME_TYPES,
  normalizeExt,
  notFound,
  safeStat,
  serveArchiveMemberImage,
  serveWholeFile
}) : null;
const imageGalleryDbService = withGallery ? createImageGalleryDbService({
  dbPath: IMAGE_GALLERY_DB_PATH,
  ensureDataDir
}) : null;
const getImageGalleryDb = () => {
  if (!imageGalleryDbService) throw new Error("Gallery storage is disabled in this product");
  return imageGalleryDbService.getDb();
};
const photoPublisherStore = withGallery ? createPhotoPublisherStore({ getDb: getImageGalleryDb }) : null;
const photoBrowseCategoryStore = withGallery ? createPhotoBrowseCategoryStore({ getDb: getImageGalleryDb }) : null;
const photoLibraryStore = withGallery ? createPhotoLibraryStore({
  getDb: getImageGalleryDb,
  archiveExts: ARCHIVE_EXTS,
  photoSetRoots: PHOTO_SET_ROOTS,
  directVideoExts: DIRECT_VIDEO_EXTS,
  galleryMediaSources: GALLERY_MEDIA_SOURCES,
  videoExts: VIDEO_EXTS,
  project: (index, locales) => createImageLibraryService({
    photoCollectionRootValue: PHOTO_COLLECTION_ROOT_VALUE,
    photoSetService: { coverUrl: photoSetCoverUrl }
  }).projectPhotoIndex(index, locales)
}) : null;
const photoCategoryCoverStore = withGallery ? createPhotoCategoryCoverStore({
  getDb: getImageGalleryDb,
  getPhotoRevision: photoLibraryStore.revision,
  photoSetCoverUrl
}) : null;
const imageLibraryIndexService = withGallery ? createImageLibraryIndexService({
  archiveExts: ARCHIVE_EXTS,
  createId,
  directVideoExts: DIRECT_VIDEO_EXTS,
  galleryMediaSources: GALLERY_MEDIA_SOURCES,
  isExcludedDirName,
  isVideo,
  normalizeExt,
  photoLibraryStore,
  photoSetCoverUrl,
  photoSetRoots: PHOTO_SET_ROOTS,
  safeStat,
  videoExts: VIDEO_EXTS
}) : null;
const photoSetService = withGallery ? createPhotoSetService({
  archiveMarks: photoLibraryStore.archiveMarks,
  archiveImageExts: ARCHIVE_IMAGE_EXTS,
  archiveImageSignature,
  archiveImagesPayload,
  archiveVideosPayload,
  compressImageFileToJpeg,
  coverGeneratorVersion: PHOTO_SET_COVER_GENERATOR_VERSION,
  coverHints: COVER_HINTS,
  coverMaxBytes: IMAGE_GALLERY_COVER_MAX_BYTES,
  extractArchiveMemberToCache,
  extractArchiveVideoCover,
  fileBase,
  getImageGalleryDb,
  getImageLibraryIndex: imageLibraryIndexService.getIndex,
  photoSetById: imageLibraryIndexService.photoSetById,
  publishedPhotoSetById: imageLibraryIndexService.publishedPhotoSetById,
  listArchiveImages,
  mimeTypes: MIME_TYPES,
  normalizeExt,
  notFound,
  safeChildPath,
  safeStat,
  serveArchiveMemberImage,
  serveArchiveMemberVideo,
  setArchiveMarkedA: photoLibraryStore.setArchiveMarkedA
}) : null;
const galleryMetadataService = withGallery ? createGalleryMetadataService({
  createId,
  getImageGalleryDb,
  notFound
}) : null;
const appConfigService = createAppConfigService({
  configPath: APP_CONFIG_PATH,
  defaultImageReaderCacheMaxBytes: DEFAULT_IMAGE_READER_CACHE_MAX_BYTES,
  ensureDataDir,
  maxImageReaderCacheMaxBytes: MAX_IMAGE_READER_CACHE_MAX_BYTES,
  minImageReaderCacheMaxBytes: MIN_IMAGE_READER_CACHE_MAX_BYTES
});
const workClassificationService = createWorkClassificationService({ appConfigService });
const userStateService = createUserStateService({
  defaultFavoriteFolderId: DEFAULT_FAVORITE_FOLDER_ID,
  defaultFavoriteFolderName: DEFAULT_FAVORITE_FOLDER_NAME,
  ensureDataDir,
  statePath: USER_STATE_PATH
});
const accountUserStateService = createAccountUserStateService({
  dbPath: path.join(DATA_DIR, "account-user-state.sqlite"),
  legacyStateService: userStateService
});
const coreDbService = createCoreDbService({
  dbPath: CORE_DB_PATH,
  ensureDataDir,
  imageDbPath: CORE_IMAGE_DB_PATH
});
let actorProfileOutboxService = null;
let library = emptyLibrary();
let lastScanError = null;
let localLibraryIndexService = null;
let libraryPeopleCacheVersion = 0;
let jasnaRevision = 0;
let archiveImageService = null;
const userState = userStateService.state;
const favoriteStateService = createFavoriteStateService({
  createId,
  defaultFavoriteFolderId: DEFAULT_FAVORITE_FOLDER_ID,
  defaultFavoriteFolderName: DEFAULT_FAVORITE_FOLDER_NAME,
  getLibrary: () => library,
  maxFavoriteFolders: MAX_FAVORITE_FOLDERS,
  getUserState: accountUserStateService.state,
  userStateService: accountUserStateService
});
const playbackProgressService = createPlaybackProgressService({
  getLibrary: () => library,
  getLibraryRevision: () => libraryPeopleCacheVersion,
  publicFavoriteSummary: favoriteStateService.publicFavoriteSummary,
  recentWatchedDays: RECENT_WATCHED_DAYS,
  getUserState: accountUserStateService.state,
  userStateService: accountUserStateService
});
const imageReaderCacheService = createImageReaderCacheService({
  cleanupIntervalMs: IMAGE_READER_CACHE_CLEANUP_INTERVAL_MS,
  cleanupTargetRatio: IMAGE_READER_CACHE_CLEANUP_TARGET_RATIO,
  getMaxBytes: () => appConfigService.imageReaderCacheMaxBytes(),
  rootDir: IMAGE_READER_CACHE_DIR,
  safeStat,
  touchThrottleMs: IMAGE_READER_CACHE_TOUCH_THROTTLE_MS
});
archiveImageService = createArchiveImageService({
  archiveImageExts: ARCHIVE_IMAGE_EXTS,
  archiveVideoExts: DIRECT_VIDEO_EXTS,
  archiveVideoMaxBytes: () => Math.floor(appConfigService.imageReaderCacheMaxBytes() * IMAGE_READER_CACHE_CLEANUP_TARGET_RATIO),
  coverBoxSize: IMAGE_GALLERY_COVER_BOX_SIZE,
  coverMaxBytes: IMAGE_GALLERY_COVER_MAX_BYTES,
  ffmpegPath: FFMPEG_PATH,
  ffprobePath: FFPROBE_PATH,
  getImageGalleryDb,
  helperPath: ARCHIVE_READER_HELPER_PATH,
  imageReaderCacheService,
  listCacheTtlMs: IMAGE_READER_LIST_CACHE_TTL_MS,
  mimeTypes: MIME_TYPES,
  normalizeExt,
  notFound,
  projectRoot: PROJECT_ROOT,
  pythonPath: PYTHON_PATH,
  safeStat,
  sendText,
  serveInlineFile,
  serveRangedFile,
  warn: console.warn
});
const imageLibraryService = withGallery ? createImageLibraryService({
  cachePreparedQueries: true,
  clampInteger,
  galleryMediaRootStatuses: imageLibraryIndexService.galleryMediaRootStatuses,
  getImageLibraryIndex: imageLibraryIndexService.getMediaIndex,
  getImageLibraryRevision: imageLibraryIndexService.mediaListRevision,
  imageReaderCacheStatus: imageReaderCacheService.status,
  mangaService,
  maxItemLimit: MAX_IMAGE_LIBRARY_ITEM_LIMIT,
  metadataService: galleryMetadataService,
  photoBrowseCategoryStore,
  photoCategoryCoverStore,
  photoLibraryStore,
  photoPublisherStore,
  photoCollectionRootValue: PHOTO_COLLECTION_ROOT_VALUE,
  photoSetRootStatuses: imageLibraryIndexService.photoSetRootStatuses,
  photoSetService
}) : null;
const videoProbeCacheService = createVideoProbeCacheService({ getDb: getCoreDb });
videoProbeCacheService.start();
const videoProbeService = createVideoProbeService({
  cacheLimit: VIDEO_PROBE_CACHE_LIMIT,
  directVideoExts: DIRECT_VIDEO_EXTS,
  ffprobePath: FFPROBE_PATH,
  hasNvenc: HAS_NVENC,
  persistentCache: videoProbeCacheService
});
const workImageService = createWorkImageService({
  getCoreDb,
  getPersonById: (personId) => library.peopleById.get(String(personId || "")) || null,
  getStamp: workCoverStamp,
  getWorkById: (workId) => library.worksById.get(String(workId || "")) || null,
  hasCoreDb,
  proxiedRemoteImageUrl
});
const prewarmCoreWorkCovers = workImageService.prewarmCoreWorkCovers;
const mediaBlobStore = createMediaBlobWorkerClient({ dbPath: CORE_DB_PATH, imageDbPath: CORE_IMAGE_DB_PATH });
const mediaResponseService = createMediaResponseService({
  coreImageRow,
  corePersonAvatarRow,
  getCoreDb,
  isAllowedRemoteImageUrl,
  mediaBlobStore,
  maxRemoteImageBytes: MAX_REMOTE_IMAGE_BYTES,
  mimeTypes: MIME_TYPES,
  normalizeExt,
  notFound,
  proxiedRemoteImageUrl,
  publicRemoteUrl,
  resolveCurrentLocalImageSource: (file) => library.filesById.get(file.id),
  sendText,
  workCoverRow
});
const mediaStreamService = createMediaStreamService({
  decodeInfoBuffer,
  ffmpegPath: FFMPEG_PATH,
  hasNvenc: HAS_NVENC,
  isSubtitleLikeInfoText,
  maxInfoBytes: MAX_INFO_BYTES,
  notFound,
  parseInfoMetadata,
  sendJson,
  serveFilePreview: fileServer.serveFilePreview,
  serveRangedFile
});
const mediaFileRelocationService = createMediaFileRelocationService();
const galleryMediaService = withGallery ? createGalleryMediaService({
  coverBoxSize: IMAGE_GALLERY_COVER_BOX_SIZE,
  coverGeneratorVersion: GALLERY_MEDIA_COVER_GENERATOR_VERSION,
  coverMaxBytes: IMAGE_GALLERY_COVER_MAX_BYTES,
  directVideoExts: DIRECT_VIDEO_EXTS,
  ffmpegPath: FFMPEG_PATH,
  ffprobePath: FFPROBE_PATH,
  getImageGalleryDb,
  getImageLibraryIndex: imageLibraryIndexService.getMediaIndex,
  publishedMediaById: photoLibraryStore.publishedMediaById,
  getLinkedVideoById: photoPublisherStore.videoById,
  mediaStreamService,
  normalizeExt,
  notFound,
  playbackProgressService,
  publicGalleryMediaItem: imageLibraryService.publicGalleryMediaItem,
  safeChildPath,
  safeStat
}) : { byId: () => null, videoFile: () => null };
const actorProfileService = createActorProfileService({
  actorProfileAliases,
  actorProfileJavdbRefs,
  coreImageUrl,
  getCoreDb,
  getStamp: actorProfileStamp,
  mergedPersonAliasNames,
  normalizePersonGender,
  preferredPersonDisplayName,
  uniquePersonNames
});
const workInfoService = createWorkInfoService({
  displayWorkTitle,
  getCoreDb,
  getStamp: workInfoStamp,
  parseJsonArray,
  parseJsonTextArray,
  proxiedRemoteImageUrl,
  proxiedRemoteImageUrlArray,
  publicRemoteUrl,
  renderInfoMetadataText,
  uniqueTextArray
});
const workCodeIndexService = createWorkCodeIndexService({
  getLibrary: () => library,
  getStamp: () => library.scannedAt || "",
  looseWorkCodeKey,
  storedWorkCodeKey,
  workInfoRow,
  withWorkInfoReadStatus
});
const localLibraryScanService = createLocalLibraryScanService({
  compareNaturalName,
  compareNaturalTitle,
  coverHints: COVER_HINTS,
  createId,
  emptyLibrary,
  excludedDirs: EXCLUDED_DIRS,
  excludedRoots: GALLERY_MEDIA_SOURCES.filter((source) => source.kind === "anime").flatMap((source) => source.roots || []),
  fileBase,
  isExcludedDirName,
  isImage,
  isInfo,
  isPlayableVideo,
  isVideo,
  libraryRoots: LIBRARY_ROOTS,
  linkScannedWork: (personId, work) => localLibraryIndexService?.linkedScannedWork(personId, work) || work,
  normalizeExt,
  relativeFromRoot: (...args) => relativeFromRoot(...args),
  safeStat,
  singleVideoRoots: WESTERN_LIBRARY_ROOTS
});
const coreLibraryService = createCoreLibraryService({
  chooseCover: localLibraryScanService.chooseCover,
  compareNaturalName,
  combinedLocalWorkCodeKeys,
  createId,
  dbBoolOrNull,
  emptyLibrary,
  fileBase,
  getCoreDb,
  hasCoreDb,
  libraryRoots: LIBRARY_ROOTS,
  looseWorkCodeKey,
  normalizeExt,
  normalizePersonSearchValue,
  normalizeWorkCode,
  pathWithinRoot: (...args) => pathWithinRoot(...args),
  parseJsonTextArray,
  personRecordFromWorks,
  proxiedRemoteImageUrl,
  publicRemoteUrl,
  registerFiles: localLibraryScanService.registerFiles,
  relativeFromRoot: (...args) => relativeFromRoot(...args),
  sourcePathToAbsolute: (...args) => sourcePathToAbsolute(...args),
  storedWorkCodeKey,
  uniquePersonNames,
  uniqueTextArray
});
const manualCoverStateService = createManualCoverStateService({
  corePersonFallbackRecord: coreLibraryService.personFallbackRecord,
  coreWorkCoverRow,
  getCoreDb,
  getLibrary: () => library,
  invalidateActorProfiles: () => {
    invalidateTableStamp("actor_profiles");
    actorProfileService.invalidate();
  },
  localImageMime,
  maxActorAvatarBytes: MAX_ACTOR_AVATAR_BYTES,
  mergedPersonRecord,
  publicPerson,
  publicWork,
  publicWorkInfoSummary,
  resolveLibraryPersonByPublicId,
  resolveLibraryWorkByPublicId,
  safeStat,
  userState,
  userStateService,
  userStateSummary: () => playbackProgressService.userStateSummary(),
  workCoverRow,
  workInfoDetailRow,
  workInfoRow
});
const workFilterService = createWorkFilterService({
  primeWorkInfoFacets: workInfoService.primeFacetRows,
  favoriteStateService,
  isVrWork,
  playbackProgressService,
  publicWorkAvailability,
  workHasCoreCover,
  workHasLocalMarker,
  workInfoFacetRow
});
const rankingService = createRankingService({
  workFilterService,
  withWorkInfoReadStatus,
  workInfoReadCacheable,
  clampInteger,
  createId,
  dbBoolOrNull,
  getCoreDb,
  getSearchStamp: workQueryStamp,
  localWorkByCodeKey,
  localWorkCodeKeys,
  looseWorkCodeKey,
  maxWorkLimit: MAX_WORK_LIMIT,
  normalizeWorkCode,
  parseJsonTextArray,
  prewarmCoreWorkCovers,
  prewarmWorkInfoDetails,
  prewarmRemoteImagesForWorks,
  proxiedRemoteImageUrl,
  publicWork,
  storedWorkCodeKey,
  userStateStamp: () => accountUserStateService.revision()
});
const actorMovieService = createActorMovieService({
  withWorkInfoReadStatus,
  workInfoReadCacheable,
  createId,
  dbBoolOrNull,
  getCoreDb,
  getInfoStamp: actorMovieInfoStamp,
  getLibrary: () => library,
  getSearchStamp: searchSourceStamp,
  getStamp: actorMovieStamp,
  localWorkCodeKeys,
  looseWorkCodeKey,
  mergedPersonMembers,
  normalizeWorkCode,
  parseJsonTextArray,
  proxiedRemoteImageUrl,
  publicRemoteUrl,
  storedWorkCodeKey,
  workCodeKeys
});
const studioService = createStudioService({
  withWorkInfoReadStatus,
  workInfoReadCacheable,
  clampInteger,
  filterWorkList: workFilterService.filter,
  getCoreDb,
  getLibrary: () => library,
  getStamp: studioCatalogStamp,
  pagedWorksPayload, prewarmCoreWorkCovers, prewarmWorkInfoDetails,
  publicRemoteUrl,
  sortWorkList,
  userStateStamp: () => accountUserStateService.revision(),
  workClassificationService,
  workFacets,
  workQueryStamp
});
const personMergeService = createPersonMergeService({
  resolveCanonicalId: (id) => hasCoreDb() ? canonicalPersonId(getCoreDb(), id) : id,
  createCanonicalIdReader: () => hasCoreDb() ? createCanonicalPersonReader(getCoreDb()) : null,
  actorMovieRows,
  actorProfileAliases,
  actorProfileRow,
  getLibrary: () => library,
  getStamp: personMergeStamp,
  normalizePersonSearchValue,
  normalizeSourcePath,
  personHasVrMergeContent,
  preferredPersonDisplayName,
  uniquePersonNames
});
const peopleScopeService = createPeopleScopeService({
  getLibrary: () => library,
  getRevision: () => personMergeStamp(),
  isMainExcludedWork: isAnimeWork,
  mainExcludedRoots: GALLERY_MEDIA_SOURCES.filter((source) => source.kind === "anime").flatMap((source) => source.roots || []),
  mergedPersonRecord,
  mergedPersonRecords: personMergeService.records,
  pathWithinRoot: (...args) => pathWithinRoot(...args),
  sourcePathToAbsolute: (...args) => sourcePathToAbsolute(...args),
  westernRoots: WESTERN_LIBRARY_ROOTS
});
const personListService = createPersonListService({
  actorProfileRow,
  actorMovieService,
  localWorkLinksForPeople: coreLibraryService.localWorkLinksForPeople,
  createCatalogueRowReader: actorProfileService.createCatalogueRowReader,
  getStamp: libraryPeopleStamp,
  getLibrary: () => library,
  peopleScopeService,
  personMergeService
});
const workSearchIndexService = createWorkSearchIndexService({
  getCoreDb,
  getLibrary: () => library,
  getSourceStamp: searchSourceStamp,
  getWorkInfoStamp: workInfoStamp,
  normalizeSearchValue,
  parseJsonArray,
  parseJsonTextArray
});
const missingCodeSearchService = createMissingCodeSearchService({
  dbBoolOrNull,
  getCoverStamp: () => tableDataStamp("images"),
  getCoreDb,
  getSourceStamp: searchSourceStamp,
  normalizeWorkCode,
  parseJsonTextArray,
  proxiedRemoteImageUrl,
  publicRemoteUrl,
  storedWorkCodeKey
});
missingCodeSearchService.prewarm();
const javdbPrefixMetadata = createJavdbPrefixMetadata({
  databaseFile: path.join(DATA_DIR, "javdb-prefix-metadata.sqlite"),
  onReadError: (error) => console.warn("[fanhao-javdb-prefix-metadata]", error?.code ?? error?.name)
});
const codePrefixService = createCodePrefixService({
  withWorkInfoReadStatus,
  workInfoReadCacheable,
  withWorkSearchReadStatus,
  workSearchReadCacheable,
  clampInteger,
  dedupeWorksForDisplay,
  defaultWorkLimit: DEFAULT_WORK_LIMIT,
  fastMissingCodeSearch: missingCodeSearchService.search,
  filterWorkList: workFilterService.filter,
  getCoreDb,
  getLibrary: () => library,
  getStamp: studioCatalogStamp,
  hydrateMissingSearchWorks: missingCodeSearchService.hydrate,
  localWorkByCodeKey: () => workCodeIndexService.localWorkByCodeKey(),
  localSearchWorkByCodeKey: () => workCodeIndexService.localSearchWorkByCodeKey(),
  maxWorkLimit: MAX_WORK_LIMIT,
  pagedWorksPayload,
  remotePrefixMetadata: javdbPrefixMetadata,
  remotePrefixCoverUrl: (value) => {
    const cover = value ? URL.parse(value) : null;
    return cover?.protocol === "https:" && isAllowedRemoteImageUrl(cover) ? proxiedRemoteImageUrl(cover.href) : "";
  },
  sortWorkList,
  userStateStamp: () => accountUserStateService.revision(),
  workClassificationService,
  workFacets,
  workQueryStamp
});
const adminCoreMutationService = createAdminCoreMutationService({
  actorIdFromJavdbUrl,
  actorProfileRow,
  canonicalJavdbActorUrl,
  canonicalJavdbActorUrls,
  cleanPersonNamePart,
  coreLocalPathPersonName: coreLibraryService.localPathPersonName,
  coreLocalPersonSourcePath: coreLibraryService.localPersonSourcePath,
  corePersonFallbackRecord: coreLibraryService.personFallbackRecord,
  ensureLibraryDirectoryPath,
  getCoreDb,
  getActorProfileOutboxService: () => actorProfileOutboxService,
  hasCoreDb,
  invalidateActorMovies: () => actorMovieService.invalidate(),
  invalidateActorProfiles: () => actorProfileService.invalidate(),
  invalidatePersonMerge: () => personMergeService.invalidate(),
  invalidateTableStamp,
  libraryOpenRoots: () => libraryOpenRoots(),
  normalizePersonGender,
  normalizePersonSearchValue,
  parseJsonArray,
  publicActorProfile,
  publicMergedPersonById: (personId) => {
    const person = resolveLibraryPersonByPublicId(String(personId)) || coreLibraryService.personFallbackRecord(String(personId));
    return person ? publicPerson(mergedPersonRecord(person) || person) : null;
  },
  publicPerson,
  publicWork,
  reconcileMovedLocalWork: (...args) => personLibraryService.moveLocalWork(...args),
  refreshLibrary,
  relativeFromRoot: (...args) => relativeFromRoot(...args),
  replacePathPrefix,
  resolveLibraryPersonByPublicId,
  resolveLibraryWorkByPublicId,
  safeStat,
  sourcePathToAbsolute: (...args) => sourcePathToAbsolute(...args),
  resetWorkSearch: workSearchIndexService.invalidate,
  uniqueTextArray,
  uniquePersonNames
});
actorProfileOutboxService = createCrossStoreOutboxService({
  handlers: {
    actor_profile_upsert: {
      applyMain: adminCoreMutationService.applyActorProfileMain,
      assertCanPrepare: adminCoreMutationService.assertActorProfileMutationPreparation,
      onCompleted: adminCoreMutationService.publishActorProfileMutation,
      reservationKeys: adminCoreMutationService.actorProfileReservationKeys,
      stageImage: adminCoreMutationService.stageActorProfileImage,
      verifyImageStage: adminCoreMutationService.verifyActorProfileImageStage,
      verifyMain: adminCoreMutationService.verifyActorProfileMainProjection
    }
  },
  imageDbPath: CORE_IMAGE_DB_PATH,
  mainDbPath: CORE_DB_PATH
});
const actorProfilePublicationLifecycleService = createActorProfilePublicationLifecycleService({
  imageDbPath: CORE_IMAGE_DB_PATH,
  mainDbPath: CORE_DB_PATH,
  onChanged: () => {
    invalidateTableStamp("actor_profiles");
    actorProfileService.invalidate();
    workImageService.invalidate();
  }
});
const workLocalMutationService = createWorkLocalMutationService({
  ensureLibraryDirectoryPath: (...args) => ensureLibraryDirectoryPath(...args),
  getCoreDb,
  getWorkById: (workId) => library.worksById.get(String(workId || "")) || null,
  hasCoreDb,
  invalidateLibraryDerivedCaches,
  invalidateTableStamp,
  invalidateWorkCodeIndex: () => workCodeIndexService.invalidate(),
  libraryOpenRoots: () => libraryOpenRoots(),
  localWorkMarkerKey,
  markerDirectoryName,
  pathWithinRoot: (...args) => pathWithinRoot(...args),
  publicWork,
  reconcileDeletedLocalWorks: (...args) => personLibraryService.removeLocalWorks(...args),
  relativeFromRoot: (...args) => relativeFromRoot(...args),
  replacePathPrefix,
  resolveLibraryPersonByPublicId,
  resolveLibraryWorkByPublicId,
  safeStat,
  resetWorkSearch: workSearchIndexService.invalidate,
  uniqueTextArray,
  workHasLocalMarker
});
const workCoverMutationService = createWorkCoverMutationService({
  ffmpegPath: FFMPEG_PATH,
  ffprobePath: FFPROBE_PATH,
  getCoreDb,
  getWorks: () => [...library.worksById.values()],
  resolveWork: resolveLibraryWorkByPublicId,
  manualCoverStamp: (work) => JSON.stringify(manualCoverStateService.manualCoverRecord(work.id)),
  invalidateWorkImageCache: workImageService.invalidate,
  publicCoreWorkCover,
  publicWorkCover,
  resetWorkSearch: workSearchIndexService.invalidate,
  safeStat,
  videoProbeService,
  workCoverRow,
  workInfoService
});
const workPresenterService = createWorkPresenterService({
  withWorkInfoReadStatus,
  workInfoReadCacheable,
  actorProfileRow,
  createActorProfileSnapshotReader,
  dbBoolOrNull,
  displayPersonForWork,
  displayWorkTitle,
  favoriteStateService,
  firstPresentValue,
  getLibrary: () => library,
  getPersonFallbackAvatarStamp: personFallbackAvatarStamp,
  isGPerson,
  isCompilationWork: workClassificationService.isCompilation,
  localWorkMarkers,
  manualCoverStateService,
  playbackProgressService,
  prewarmCoreWorkCovers,
  prewarmWorkInfoDetails,
  preferredPersonDisplayName,
  proxiedRemoteImageUrl,
  publicActorProfile,
  publicActorProfileSnapshot,
  publicCoreWorkCover,
  publicWorkInfoMetadata,
  publicWorkInfoSummary,
  uniqueTextArray,
  workInfoDetailRow,
  workInfoDetailFacetRow,
  workInfoFacetRow
});
const adminScriptService = createAdminScriptService({
  definitions: product.id === "fanhao" ? ADMIN_SCRIPT_DEFINITIONS.filter((script) => script.id === "core-local-scan") : ADMIN_SCRIPT_DEFINITIONS,
  hasPerson: (personId) => library.peopleById.has(String(personId || "")),
  nodeCommand: process.execPath
});
const intakeMetadataProcess = {
  python: PYTHON_PATH, script: path.join(PROJECT_ROOT, "tools", "lookup_intake_metadata.py"),
  profile: JAVDB_115_COOKIE_PROFILE_DIR, cwd: PROJECT_ROOT,
  pacing: JAVDB_BATCH_PACING_ARGS
};
const adminTaskService = createAdminTaskService({
  prepareProcess: product.id === "fanhao" ? createFanhaoProcessAdapter(SERVER_CONFIG) : undefined,
  cwd: PROJECT_ROOT,
  ensureDataDir,
  historyLimit: ADMIN_TASK_HISTORY_LIMIT,
  onTaskDone: applyAdminTaskInvalidations,
  tasksPath: ADMIN_TASKS_PATH
});
const adminTaskOrchestrationService = createAdminTaskOrchestrationService({
  adminScriptService,
  adminTaskService,
  resolveLibraryPersonByPublicId
});
const adminMaintenanceTaskService = createAdminMaintenanceTaskService({
  actorProfileRow,
  adminTaskService,
  clearShortVideoListCache: () => moduleRegistry.get("short-videos")?.clearListCache?.(),
  clearSearchSourceCaches,
  clampInteger,
  coverGenerationStatus: workCoverMutationService.generationStatus,
  cookieProfileDir: JAVDB_115_COOKIE_PROFILE_DIR,
  invalidateTableStamp,
  linkedPersonIds: () => library.people
    .filter((person) => actorProfileRow(person.id)?.javdb_url)
    .map((person) => person.id),
  nodeCommand: process.execPath,
  coreDbPath: CORE_DB_PATH,
  coreImageDbPath: CORE_IMAGE_DB_PATH,
  personOrganizationService: {
    pending: (...args) => personOrganizationService.pending(...args),
    assertScanIdle: (...args) => personOrganizationService.assertScanIdle(...args),
    preview: (...args) => personOrganizationService.preview(...args),
    read: (...args) => personOrganizationService.read(...args),
    planPath: (...args) => personOrganizationService.planPath(...args)
  },
  refreshLibrary,
  resolveLibraryPersonByPublicId,
  setActorMovieCache: (value) => {
    actorMovieService.setRowsCache(value);
    personMergeService.invalidate();
  },
  setLocalWorkCachesDirty: () => {
    workCodeIndexService.invalidate();
  },
  setWorkInfoCache: (value) => {
    workInfoService.setRowsCache(value);
  },
  syncPersonLocal: (personId) => {
    const person = resolveLibraryPersonByPublicId(personId);
    if (person && !person.sourcePaths?.length && !person.relativePath
      && !personLibraryService.sourceCandidates(person).some((candidate) => candidate.exists)) return null;
    return personLibraryService.refreshPerson(personId, { failOnPersistenceError: true });
  }
});
const doubanCookieService = createDoubanCookieService({
  cookiePath: DOUBAN_COOKIE_PATH
});
const adminSettingsService = createAdminSettingsService({
  appConfigService,
  doubanCookieService,
  getModuleRegistry: () => moduleRegistry
});
const ipRegionService = createIpRegionService({ xdbPath: IP2REGION_XDB_PATH });
const accessAnalyticsService = createAccessAnalyticsService({
  dbPath: ACCESS_ANALYTICS_DB_PATH,
  ensureDataDir,
  ipRegionService
});
const accessLogBootstrap = await accessAnalyticsService.bootstrapFromAccessLogs([
  `${ACCESS_LOG_PATH}.1`,
  ACCESS_LOG_PATH
]).catch(error => console.warn("[access-analytics-bootstrap]", error?.message || error));
if (accessLogBootstrap?.imported) {
  console.log(`[access-analytics] imported ${accessLogBootstrap.imported} historical requests`);
}
const actorAvatarService = createActorAvatarService({
  avatarExts: ACTOR_AVATAR_EXTS,
  fileBase,
  getCoreDb,
  getPeople: () => library.people,
  getPersonById: (personId) => library.peopleById.get(personId),
  getProfileRow: actorProfileRow,
  getPublicProfile: (personId) => publicActorProfile(actorProfileRow(personId)),
  getSearchNames: actorProfileSearchNames,
  invalidateProfiles: () => {
    invalidateTableStamp("actor_profiles");
    actorProfileService.invalidate();
    personMergeService.invalidate();
  },
  localAvatarSource: LOCAL_ACTOR_AVATAR_SOURCE,
  maxBytes: MAX_ACTOR_AVATAR_BYTES,
  normalizeExt,
  publicPerson
});
const adminActorAvatarService = createAdminActorAvatarService({
  actorAvatarService,
  appConfigService,
  clampInteger,
  resolveLibraryPersonByPublicId
});
let coreMapCache = null;
const {
  libraryOpenRoots,
  pathWithinRoot,
  relativeFromRoot,
  rootLabel,
  sourcePathToAbsolute
} = createLibraryPathServices({
  libraryRoots: LIBRARY_ROOTS,
  extraOpenRoots: withGallery ? GALLERY_MEDIA_SOURCES.flatMap((source) => source.roots || []) : [],
  getAvailableRoots: () => library.availableRoots
});
const coreLibrarySyncService = createCoreLibrarySyncService({
  fileBase,
  getCoreDb,
  hasCoreDb,
  normalizeExt,
  normalizeWorkCode,
  relativeFromRoot,
  sourcePathToAbsolute,
  storedWorkCodeKey,
  workCodeKeys
});
localLibraryIndexService = createLocalLibraryIndexService({
  coreLibraryService,
  coreLibrarySyncService,
  emptyLibrary,
  getLibrary: () => library,
  invalidateDerivedCaches: () => invalidateLibraryDerivedCaches(),
  localLibraryScanService,
  onLibraryLoaded: () => {
    peopleScopeService.index();
  },
  setLastScanError: (error) => {
    lastScanError = error;
  },
  setLibrary: (nextLibrary) => {
    library = nextLibrary;
  }
});
const personLibraryService = createPersonLibraryService({
  resolvePerson: resolveLibraryPersonByPublicId,
  bindSourcePaths: (personId, sourcePaths) => {
    const db = getCoreDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const sourcePath of sourcePaths) bindPersonLocation(db, personId, sourcePathToAbsolute(sourcePath));
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  },
  actorProfileSearchNames,
  compareNaturalTitle,
  getLibrary: () => library,
  libraryIndexService: localLibraryIndexService,
  libraryOpenRoots,
  libraryRoots: LIBRARY_ROOTS,
  normalizeSourcePath,
  pathWithinRoot,
  relativeFromRoot,
  rootLabel,
  safeStat,
  scanPersonDirectory: localLibraryScanService.scanPersonDirectory,
  sourcePathToAbsolute
});
const personOrganizationService = createPersonOrganizationService({
  getCoreDb,
  resolvePerson: resolveLibraryPersonByPublicId,
  sourcePathToAbsolute,
  roots: LIBRARY_ROOTS,
  stateDir: path.join(DATA_DIR, "person-organization")
});
const emptyPersonCleanupService = createEmptyPersonCleanupService({
  actorMovieRows,
  getCoreDb,
  hasCoreDb,
  invalidateTableStamp,
  refreshLibrary,
  resolveLibraryPersonByPublicId,
  safeStat,
  sourcePathToAbsolute
});
const personFolderMutationService = createPersonFolderMutationService({
  ensureLibraryDirectoryPath,
  getCoreDb,
  hasCoreDb,
  refreshLibrary,
  relativeFromRoot,
  resolveLibraryPersonByPublicId,
  sourcePathToAbsolute
});
try {
  personFolderMutationService.recoverPendingOperations();
} catch (error) {
  console.warn("[person-folder-recovery]", error?.message || error);
}
const workMoveJobService = createWorkMoveJobService({
  adminCoreMutationService,
  getCoreDb,
  schedule: (callback) => accountUserStateService.runAsGuest(() => setImmediate(callback)),
  runInBackground: accountUserStateService.runAsGuest,
  log: (message) => console.info(message)
});
const adminPersonService = createAdminPersonService({
  actorMovieService,
  corePersonFallbackRecord: coreLibraryService.personFallbackRecord,
  enrichLocalWorksWithActorMovieInfo,
  getLibrary: () => library,
  pagedWorksPayload: (...args) => withWorkInfoReadStatus(() => pagedWorksPayload(...args)).value,
  personFolderMutationService,
  personLibraryService,
  publicPerson,
  personOrganizationService,
  resolveLibraryPersonByPublicId,
  sortWorkList
});
const moduleRegistry = await discoverFanHaoModules({
  modulesDir: MODULES_DIR,
  product,
  enabledModules: product.modules,
  context: {
    moduleDeps: {
      system: {
        admin: {
          accessAnalyticsService,
          adminActorAvatarService,
          adminMaintenanceTaskService,
          adminPersonService,
          adminSettingsService,
          adminTaskOrchestrationService,
          getLibrary: () => library,
          readJsonBody,
          requireLocalAdmin,
          sendJson
        },
        androidUpdate: {
          clampInteger,
          normalizeExt,
          notFound,
          port: PORT,
          readJsonFile,
          safeChildPath,
          sendJson,
          serveWholeFile,
          updateDir: ANDROID_UPDATE_DIR
        },
        computerControl: {
          targetsPath: path.join(DATA_DIR, "computer-control.json"),
          isDirectHostRequest: (req) => isDirectHostRequest(req)
        },
        localOpen: {
          readJsonBody,
          requireTrustedNetworkPage,
          resolvePlayableVideoFile,
          sendJson,
          service: {
            libraryOpenRoots,
            pathWithinRoot,
            relativeFromRoot,
            safeStat,
            sourcePathToAbsolute
          }
        },
        mediaResponseService,
        status: {
          getLastScanError: () => lastScanError,
          getLibrary: () => library,
          requestAccess: (req) => requestAccess(req),
          sendJson
        }
      },
      fanhao: createFanhaoDependencies({
        prefixRefresh: {
          metadata: javdbPrefixMetadata,
          profileDir: path.join(DATA_DIR, "selenium-profile-runs", "javdb-prefix"),
          requestAccess: (req) => requestAccess(req),
          requireLocalAdmin,
          requireTrustedNetworkPage
        },
        clmCatalog: {
          databaseFile: path.join(DATA_DIR, "clm-catalog", "clm-catalog.sqlite"),
          profileDir: path.join(DATA_DIR, "selenium-profile-runs", "clm-catalog"),
          requireTrustedNetworkPage
        },
        ltxCatalog: {
          snapshotPath: path.join(DATA_DIR, "ltx-catalog.json"),
          getDb: () => hasCoreDb() ? getCoreDb() : null,
          getLibraryWork: (id) => library.worksById.get(String(id)),
          getLibraryStamp: () => hasCoreDb() ? `${library.scannedAt || ""}:${jasnaRevision}:${compositeTableStamp(tableDataStamp, [
            "works", "local_works", "work_info", "work_people", "people", "person_aliases", "person_redirects"
          ])}` : "",
          hasLibraryWork: (id) => library.worksById.has(id),
          normalizePersonName: normalizePersonSearchValue,
          createPersonLinkCheck: () => {
            const matchesMain = peopleScopeService.personMatcher("main");
            return (id) => {
              const rawPerson = library.peopleById.get(id) || coreLibraryService.personFallbackRecord(id);
              return Boolean(rawPerson && matchesMain(mergedPersonRecord(rawPerson)));
            };
          },
          incomingRoots: SERVER_CONFIG.MEDIA_INTAKE_ROOTS,
          libraryRoots: LIBRARY_ROOTS,
          videoProbeService,
          requireLocalAdmin,
          requestAccess: (req) => requestAccess(req),
          resolveCovers: resolveLtxLibraryCovers,
          coverUrl: (value) => {
            try {
              const cover = new URL(value);
              return cover.protocol === "https:" && isAllowedRemoteImageUrl(cover) ? ltxRemoteCoverUrl(cover.href) : "";
            } catch { return ""; }
          }
        },
        frameOrder: { dbFile: path.join(DATA_DIR, "mp4-frame-order.sqlite"), roots: LIBRARY_ROOTS,
          corePath: CORE_DB_PATH, getCoreDb: () => hasCoreDb() ? getCoreDb() : null, onIndexChanged: refreshLibrary,
          ffprobePath: FFPROBE_PATH, ffmpegPath: FFMPEG_PATH, requireLocalAdmin, readJsonBody, sendJson },
        duplicates: { dbPath: CORE_DB_PATH, roots: [...LIBRARY_ROOTS, ...WESTERN_LIBRARY_ROOTS],
          resolveWork: resolveLibraryWorkByPublicId, resolveVideo: resolveVideoFileByPublicId,
          getCoreDb, onIndexChanged: refreshLibrary,
          videoProbeService, requireLocalAdmin, readJsonBody, sendJson },
        subtitles: { cacheDir: path.join(DATA_DIR, "subtitles"), roots: [...LIBRARY_ROOTS, ...WESTERN_LIBRARY_ROOTS],
          resolveWork: resolveLibraryWorkByPublicId, resolveVideo: resolveSubtitleVideoFile,
          requireLocalAdmin, readJsonBody, sendJson },
        localLtx: {
          getLibrary: () => library, videoProbeService, onMetadataChanged: () => { jasnaRevision++; },
          getDb: () => hasCoreDb() ? getCoreDb() : null,
          roots: LIBRARY_ROOTS, videoExtensions: VIDEO_EXTS, ffprobePath: FFPROBE_PATH,
          relativeFromRoot, onIndexChanged: refreshLibrary
        },
        workflows: {
          requireLocalAdmin, requestAccess: (req) => requestAccess(req), readJsonBody, sendJson,
          intake: {
            getDb: getCoreDb, dbPath: CORE_DB_PATH, sourceRoots: SERVER_CONFIG.MEDIA_INTAKE_ROOTS, libraryRoots: LIBRARY_ROOTS,
            isWesternPath: peopleScopeService.sourcePathInWesternRoots,
            resolveWork: resolveLibraryWorkByPublicId,
            subtitleBackupRoot: path.join(DATA_DIR, "subtitle-backups"),
            relativeFromRoot: (...args) => relativeFromRoot(...args), onIndexChanged: refreshLibrary,
            markFavorite: (id) => workLocalMutationService.setWorkLocalMarker(String(id), "A", true),
            probeVideo: (file) => probeIntakeVideo(FFPROBE_PATH, file),
            classifyAds: (unnumbered, numbered) => classifyIntakeAds(PYTHON_PATH, path.join(PROJECT_ROOT, "tools", "clean.py"), unnumbered, numbered),
            fetchMetadata: (code, detailUrl) => fetchIntakeMetadata(intakeMetadataProcess, code, detailUrl),
            fetchMetadataBatch: (codes, options) => fetchIntakeMetadataBatch(intakeMetadataProcess, codes, options)
          }
        },
        diskUsage: {
          cacheDir: path.join(DATA_DIR, "disk-usage"),
          excludedNames: [...EXCLUDED_DIRS],
          getLibrary: () => library,
          mediaStreamService,
          normalizeExt,
          notFound,
          readJsonBody,
          requireLocalAdmin,
          requireTrustedNetworkPage,
          safeStat,
          sendJson,
          serveRangedFile,
          sources: [
            ...LIBRARY_ROOTS.map((sourcePath) => ({ path: sourcePath, label: "番号" })),
            ...WESTERN_LIBRARY_ROOTS.map((sourcePath) => ({ path: sourcePath, label: "欧美" })),
            ...(withGallery ? [
            ...PHOTO_SET_ROOTS.map((sourcePath) => ({ path: sourcePath, label: "图库" })),
            { path: MANGA_LIBRARY_ROOT, label: "韩漫" },
            ...GALLERY_MEDIA_SOURCES.flatMap((source) =>
              (source.roots || []).map((sourcePath) => ({ path: sourcePath, label: `影视·${source.label}` }))
            ),
            ...MUSIC_ROOTS.map((sourcePath) => ({ path: sourcePath, label: "音乐" })),
            ...SHORT_VIDEO_ROOTS.map((sourcePath) => ({ path: sourcePath, label: "短视频" }))
            ] : [])
          ],
          videoExtensions: VIDEO_EXTS,
          videoProbeService
        },
        adminCoreMutationService,
        actorMovieStamp,
        actorMovieInfoStamp,
        actorProfileMergeCandidates,
        actorProfilePublicationLifecycleService,
        actorProfileRow,
        actorMissingSearchWorks,
        actorMissingSearchWorksForPeople,
        actorMissingSearchResult: actorMovieService.missingSearchResult,
        actorMissingSearchResultForPeople: actorMovieService.missingSearchResultForPeople,
        appConfigService,
        clampInteger,
        codePrefixService,
        coreLocalWorkIdsForPeople: coreLibraryService.localWorkIdsForPeople,
        coreMissingWorksForPerson: coreLibraryService.missingWorksForPerson,
        corePersonFallbackRecord: coreLibraryService.personFallbackRecord,
        defaultWorkLimit: DEFAULT_WORK_LIMIT,
        dedupeWorksForDisplay,
        displayWorkTitle,
        enrichLocalWorksWithActorMovieIndex,
        enrichLocalWorksWithActorMovieIndexResult: actorMovieService.enrichLocalWorksWithIndexResult,
        enrichLocalWorksWithActorMovieInfo,
        emptyPersonCleanupService,
        fastMissingCodeSearch: missingCodeSearchService.search,
        favoriteStateService,
        filterWorkList: workFilterService.filter,
        galleryMediaService,
        generateWorkCover: workCoverMutationService.generateWorkCover,
        cancelCoverGeneration: workCoverMutationService.cancelWork,
        getLastScanError: () => lastScanError,
        getLibrary: () => library,
        hydrateMissingSearchWorks: missingCodeSearchService.hydrate,
        isVrWork,
        createWorkSearchMatcher,
        withWorkSearchReadStatus,
        workSearchReadCacheable,
        localSearchWorkByCodeKey: workCodeIndexService.localSearchWorkByCodeKey,
        localWorksByCodePrefix: workCodeIndexService.localWorksByCodePrefix,
        maxActorAvatarBytes: MAX_ACTOR_AVATAR_BYTES,
        maxWorkLimit: MAX_WORK_LIMIT,
        manualCoverStateService,
        mediaResponseService,
        mediaStreamService,
        mergedActorMovieRows,
        mergedActorMovieRowsResult: actorMovieService.mergedRowsResult,
        mergedPersonMembers,
        mergedPersonRecord,
        missingActorWorksForPerson,
        missingActorWorksResultForPerson: actorMovieService.missingWorksResultForPerson,
        notFound,
        peoplePayloadStamp: libraryPeopleStamp,
        peopleScopeService,
        personListService,
        playbackProgressService,
        prewarmPersonMerge: () => personMergeService.maps(),
        prewarmCoreWorkCovers,
        prewarmLocalWorkCodeKeys: workCodeIndexService.localCodeKeys,
        prewarmWorkSearch,
        prewarmWorkInfoDetails,
        prewarmRemoteImagesForWorks,
        prewarmVideoProbesForWorks,
        publicActorProfile,
        createCatalogueRowReader: actorProfileService.createCatalogueRowReader,
        createPublicPersonPresenter: workPresenterService.createPersonPresenter,
        publicPerson,
        publicWork,
        publicWorkAvailability,
        createWorkPeopleCountPresenter: workPresenterService.createWorkPeopleCountPresenter,
        rankingMissingSearchResult: rankingService.missingSearchResult,
        rankingMissingSearchWorks,
        rankingService,
        readJsonBody,
        recentWatchedDays: RECENT_WATCHED_DAYS,
        refreshLibrary,
        requestAccess: (req) => requestAccess(req),
        requireLocalAdmin,
        requireTrustedFileMutation: requireLocalAdmin,
        resolveLibraryPersonByPublicId,
        resolveLibraryWorkByPublicId,
        resolvePlayableVideoFile,
        resolveMissingVideoSource: mediaFileRelocationService.resolveMissingSource,
        searchPeople,
        sendJson,
        sendJsonParts,
        sortWorkList,
        storedWorkCodeKey,
        studioService,
        userStateSummary: () => playbackProgressService.userStateSummary(),
        userStateStamp: () => accountUserStateService.revision(),
        scheduleBackground: (callback, delay) => accountUserStateService.runAsGuest(() => setTimeout(callback, delay)),
        videoProbeService,
        workCodeKeySetForWorks,
        workHasCoreCover,
        workHasLocalMarker,
        workInfoFacetRow,
        primeWorkInfoFacets: workInfoService.primeFacetRows,
        workInfoRow,
        withWorkInfoReadStatus,
        workInfoReadCacheable,
        workClassificationService,
        workFacets,
        workLocalMutationService,
        workMoveJobService,
        workQueryStamp
      }),
      contentIndex: {
        imageLibraryService,
        mangaListConfig: withGallery ? {
          workerUrl: new URL("./src/apps/manga-list-worker.js", import.meta.url),
          root: MANGA_LIBRARY_ROOT,
          databasePath: MANGA_DATABASE_PATH,
          maxItemLimit: MAX_IMAGE_LIBRARY_ITEM_LIMIT
        } : null,
        photoCategoryCoverStore,
        photoLibraryStore,
        photoSetService,
        requireLocalAdmin,
        sendJson
      },
      photos: {
        appConfigService,
        cleanupImageReaderCache: imageReaderCacheService.cleanup,
        getImageGalleryDb,
        getPhotoCoverWarmPlan: photoLibraryStore?.coverWarmPlan,
        getPhotoSets: () => imageLibraryIndexService.getPhotoSets(),
        imageLibraryService,
        imageReaderCacheStatus: imageReaderCacheService.statusAsync,
        mangaService,
        notFound,
        photoSetService,
        getPhotoIndexScan: () => {
          const scans = adminTaskService.list().filter(task => task.scriptId === "image-library-rescan");
          const latest = scans.find(task => task.status === "running" || task.status === "stopping") || scans[0];
          return latest ? adminTaskService.publicTask(latest) : null;
        },
        startPhotoIndexScan: () => adminTaskOrchestrationService.runScriptPayload({
          scriptId: "image-library-rescan", options: { scope: "photo" }
        }).task,
        releasePhotoSetLookup: imageLibraryIndexService?.clearPhotoSetLookup,
        publicAppConfig: appConfigService.publicConfig,
        readJsonBody,
        requireHostAdministrator: requireTrustedNetworkPage,
        requireLocalAdmin,
        resolvePersonId: (personId) => resolveLibraryPersonByPublicId(personId),
        serveStatic,
        sendJson
      },
      media: {
        doubanCookieService,
        galleryMediaService,
        galleryMetadataService,
        mediaStreamService,
        notFound,
        sendJson
      },
      novels: {
        dbPath: NOVEL_DB_PATH,
        novelUploadMaxBodyBytes: NOVEL_UPLOAD_MAX_BODY_BYTES,
        notFound,
        projectRoot: PROJECT_ROOT,
        pythonPath: PYTHON_PATH,
        readJsonBody,
        requireLocalAdmin,
        sendJson
      },
      shortVideos: {
        config: SERVER_CONFIG,
        requireLocalAdmin,
        requireHostAdministrator: requireTrustedNetworkPage
      },
      music: {
        dbPath: MUSIC_DB_PATH,
        ffprobePath: FFPROBE_PATH,
        mediaResponseService,
        mediaStreamService,
        notFound,
        readJsonBody,
        requireLocalAdmin,
        roots: MUSIC_ROOTS,
        sendJson,
        serveDownloadFile
      }
    }
  },
  sendJson
});

function emptyLibrary() {
  return {
    root: LIBRARY_ROOTS.join(";"),
    roots: LIBRARY_ROOTS,
    availableRoots: [],
    missingRoots: [],
    scannedAt: null,
    people: [],
    peopleById: new Map(),
    worksById: new Map(),
    filesById: new Map(),
    fileRefCounts: new Map(),
    totals: {
      people: 0,
      works: 0,
      videos: 0,
      playableVideos: 0,
      images: 0,
      infoFiles: 0
    }
  };
}

const {
  requireAdministrator: checkAdministrator,
  requireHostAdministrator: checkHostAdministrator,
  isDirectHostRequest,
  requestCorsOrigin,
  requestAccess,
  requestAuthState,
  routeAuth,
  sendLoginRequired,
  closeAccounts
} = createAuthServices({
  authSecretPath: AUTH_SECRET_PATH,
  accountsDbPath: path.join(DATA_DIR, "accounts.sqlite"),
  ensureDataDir,
  readBodyText,
  sendJson,
  sendHtml,
  redirect
});
const attachAccessLogger = createAccessLogger({ accessLogPath: ACCESS_LOG_PATH });

function isExcludedDirName(name) {
  const lower = name.toLowerCase();
  return EXCLUDED_DIRS.has(name) || name.startsWith("$") || name.startsWith(".") || lower.startsWith("found.");
}

function normalizeExt(fileName) {
  return path.extname(fileName).toLowerCase();
}

function isVideo(fileName) {
  return VIDEO_EXTS.has(normalizeExt(fileName));
}

function isPlayableVideo(fileName) {
  return PLAYABLE_VIDEO_EXTS.has(normalizeExt(fileName));
}

function isImage(fileName) {
  return IMAGE_EXTS.has(normalizeExt(fileName));
}

function isInfo(fileName) {
  return INFO_EXTS.has(normalizeExt(fileName));
}

function fileBase(fileName) {
  return path.basename(fileName, path.extname(fileName));
}

function createId(prefix, value) {
  return `${prefix}_${Buffer.from(value).toString("base64url")}`;
}

function safeStat(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function compareNaturalName(a, b) {
  return naturalTextCollator.compare(a.name, b.name);
}

function compareNaturalTitle(a, b) {
  return naturalTextCollator.compare(a.title, b.title);
}

function normalizeSearchValue(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[\s._\-()[\]【】（）]+/g, "");
}

function normalizePersonSearchValue(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, "");
}

function normalizePersonGender(value) {
  const text = String(value || "").trim().toLowerCase();
  if (!text) return "unknown";
  if (["male", "m", "man", "boy"].includes(text) || /男|男優|男优/.test(text)) return "male";
  if (["female", "f", "woman", "girl"].includes(text) || /女|女優|女优/.test(text)) return "female";
  return "unknown";
}

function cleanPersonNamePart(value) {
  return String(value || "").trim();
}

function localWorkMarkerKey(value) {
  const key = String(value || "").trim().toUpperCase();
  return key === "A" ? "A" : "";
}

function localWorkMarkersFromName(value) {
  return hasLocalWorkMarkerPrefix(value) ? ["A"] : [];
}

function localWorkMarkers(work) {
  const names = [work?.directoryName, path.basename(String(work?.relativePath || ""))].filter(Boolean);
  const markers = new Set();
  for (const name of names) {
    for (const marker of localWorkMarkersFromName(name)) markers.add(marker);
  }
  return [...markers];
}

function workHasLocalMarker(work, marker) {
  const key = localWorkMarkerKey(marker);
  return Boolean(key && localWorkMarkers(work).includes(key));
}

function markerDirectoryName(name, marker, enabled) {
  const key = localWorkMarkerKey(marker);
  if (!key) return String(name || "");
  const clean = stripLocalWorkMarkerPrefix(name);
  if (enabled && clean) return `[${key}].${clean}`;
  return clean || String(name || "").trim();
}

function displayWorkTitle(value) {
  return stripLocalWorkMarkerPrefix(value);
}

function preferredPersonDisplayName(rowOrPerson, fallback = "") {
  const aliases = rowOrPerson?.aliases_json ? actorProfileAliases(rowOrPerson) : rowOrPerson?.actorProfile?.aliases || [];
  const candidates = uniquePersonNames([
    rowOrPerson?.display_name,
    rowOrPerson?.displayName,
    rowOrPerson?.person_name,
    rowOrPerson?.personName,
    rowOrPerson?.name,
    ...aliases,
    fallback
  ]);
  return candidates[0] || cleanPersonNamePart(fallback);
}

function uniquePersonNames(values) {
  const names = [];
  const seen = new Set();
  for (const item of values) {
    const value = cleanPersonNamePart(item);
    const key = normalizePersonSearchValue(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    names.push(value);
  }
  return names;
}

function parseActorAliasesJson(value) {
  try {
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? uniquePersonNames(parsed) : [];
  } catch {
    return [];
  }
}

function actorProfileAliases(personOrRow) {
  return parseActorAliasesJson(personOrRow?.aliases_json);
}

function actorProfileJavdbRefs(personOrRow) {
  try {
    const parsed = personOrRow?.javdb_refs_json ? JSON.parse(personOrRow.javdb_refs_json) : [];
    if (!Array.isArray(parsed)) return [];
    const refs = [];
    const seen = new Set();
    for (const item of parsed) {
      const actorId = cleanJavdbActorId(item?.actorId || actorIdFromJavdbUrl(item?.url || ""));
      const url = canonicalJavdbActorUrl(item?.url || actorId);
      if (!actorId || !url || seen.has(actorId)) continue;
      seen.add(actorId);
      refs.push({ actorId, url });
    }
    return refs;
  } catch {
    return [];
  }
}

function actorProfileSearchNames(person) {
  return personMergeService.searchNames(person);
}

function isBracketedSearch(value) {
  const text = String(value || "").trim();
  return /^(\[[^\]]+\]|【[^】]+】|（[^）]+）|\([^)]+\))$/.test(text);
}

function searchPeople(rawQuery) {
  const query = String(rawQuery || "").trim();
  if (!query) return { exact: [], fuzzy: [], people: [] };
  if (!library.people.length) return { exact: [], fuzzy: [], matchedPersonIds: [], people: [] };

  const exactName = normalizePersonSearchValue(query);
  const normalizedQuery = normalizeSearchValue(query);
  const bracketed = isBracketedSearch(query);
  const exact = [];
  const fuzzy = [];
  const exactSourceIds = new Set();
  const fuzzySourceIds = new Set();
  const exactCanonicalIds = new Set();
  const fuzzyCanonicalIds = new Set();
  const lowerQuery = query.toLowerCase();
  const readProfile = actorProfileService.createCatalogueRowReader();
  const reader = personMergeService.createSearchReader(readProfile, normalizeSearchValue);

  const addPersonMatch = (list, canonicalIds, person) => {
    const merged = reader.record(person);
    if (!merged || canonicalIds.has(merged.id)) return;
    canonicalIds.add(merged.id);
    list.push(merged);
  };

  const matchRawNames = (names) => {
    if (names.some((name) => normalizePersonSearchValue(name) === exactName)) return "exact";
    if (bracketed) return "";
    return names.some((name) => name.toLowerCase().includes(lowerQuery)
      || (normalizedQuery.length >= 2 && normalizeSearchValue(name).includes(normalizedQuery))) ? "fuzzy" : "";
  };
  const matchNameKeys = (keys) => {
    let fuzzy = false;
    for (let index = 0; index < keys.length; index += 3) {
      if (keys[index + 1] === exactName) return "exact";
      if (!bracketed && !fuzzy) {
        fuzzy = keys[index].includes(lowerQuery) || (normalizedQuery.length >= 2 && keys[index + 2].includes(normalizedQuery));
      }
    }
    return fuzzy ? "fuzzy" : "";
  };

  for (const [index, person] of library.people.entries()) {
    const keys = reader.searchNameKeys?.(person, index);
    const match = keys ? matchNameKeys(keys) : matchRawNames(reader.searchNames(person));
    if (match === "exact") {
      exactSourceIds.add(person.id);
      for (const member of reader.members(person.id)) exactSourceIds.add(member.id);
      addPersonMatch(exact, exactCanonicalIds, person);
    } else if (match === "fuzzy") {
      fuzzySourceIds.add(person.id);
      for (const member of reader.members(person.id)) fuzzySourceIds.add(member.id);
      addPersonMatch(fuzzy, fuzzyCanonicalIds, person);
    }
  }

  const displayNames = new Map();
  const displayNameForSort = (person) => {
    if (!displayNames.has(person)) displayNames.set(person, reader.displayName(person));
    return displayNames.get(person);
  };
  const compareDisplayNames = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
  const sortPeople = (people) =>
    people.sort((a, b) => b.workCount - a.workCount || compareDisplayNames(displayNameForSort(a), displayNameForSort(b)));

  sortPeople(exact);
  sortPeople(fuzzy);
  reader.finishSearchNameKeys?.();
  return {
    exact,
    fuzzy,
    matchedPersonIds: [...(exact.length ? exactSourceIds : fuzzySourceIds)],
    people: exact.length ? exact : fuzzy.slice(0, 20),
    readProfile
  };
}

function prewarmWorkSearch(works = []) {
  workSearchIndexService.prewarm(works);
}

function createWorkSearchMatcher(query) {
  return workSearchIndexService.createMatcher(query);
}

function withWorkSearchReadStatus(callback) {
  const result = workSearchIndexService.withReadStatus(() => missingCodeSearchService.withReadStatus(callback));
  return { value: result.value.value, cacheable: result.cacheable !== false && result.value.cacheable !== false };
}

function workSearchReadCacheable() {
  return workSearchIndexService.readCacheable() && missingCodeSearchService.readCacheable();
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function getCoreDb() {
  return coreDbService.getDb();
}

function hasCoreDb() {
  return coreDbService.hasDb();
}

function resolveLibraryPersonByPublicId(personId) {
  const value = hasCoreDb() ? canonicalPersonId(getCoreDb(), personId) : String(personId || "");
  return library.peopleById.get(value) || coreLibraryService.personFallbackRecord(value);
}

function resolveLibraryWorkByPublicId(workId) {
  return library.worksById.get(String(workId || "")) || null;
}

function resolveVideoFileByPublicId(videoId) {
  const value = decodeURIComponent(String(videoId || ""));
  const direct = library.filesById.get(value);
  return direct?.type === "video" ? mediaFileRelocationService.resolve(direct) : null;
}

async function resolveSubtitleVideoFile(videoId, signal) {
  signal.throwIfAborted();
  const direct = library.filesById.get(decodeURIComponent(String(videoId || "")));
  if (direct?.type !== "video") return null;
  const stat = await fs.promises.stat(direct.path).catch(() => null);
  signal.throwIfAborted();
  return stat?.isFile() ? direct : mediaFileRelocationService.resolveMissingSource(direct, signal);
}

function coreImageUrl(row) {
  return workImageService.coreImageUrl(row);
}

function corePersonAvatarRow(personId, options = {}) {
  return workImageService.corePersonAvatarRow(personId, options);
}

function publicPersonAvatar(personId) {
  return workImageService.publicPersonAvatar(personId);
}

function coreWorkCoverRow(workId) {
  return workImageService.coreWorkCoverRow(workId);
}

function publicCoreWorkCover(workId) {
  return workImageService.publicCoreWorkCover(workId);
}

function coreImageRow(imageId) {
  return workImageService.coreImageRow(imageId);
}

function actorProfileRow(personId) {
  return actorProfileService.row(personId);
}

function publicActorProfile(row) {
  return actorProfileService.publicProfile(row);
}

function publicActorProfileSnapshot(row) {
  return actorProfileService.publicSnapshot(row);
}

function createActorProfileSnapshotReader(readRow = actorProfileService.createRowReader()) {
  let readAliases;
  const readAliasNames = (id) => (readAliases ??= personMergeService.createAliasNameReader(readRow))(id);
  return (id) => actorProfileService.publicSnapshot(readRow(id), readAliasNames);
}

function normalizeSourcePath(value) {
  let normalized = String(value || "").trim().replaceAll("\\", "/").toLowerCase();
  normalized = normalized.replace(/\/+$/, "");
  if (/^[a-z]$/.test(normalized)) normalized = `${normalized}:`;
  return normalized;
}

function sourcePathMatchesPrefix(sourcePath, prefix) {
  const normalizedPath = normalizeSourcePath(sourcePath);
  const normalizedPrefix = normalizeSourcePath(prefix);
  if (!normalizedPath || !normalizedPrefix) return false;
  return normalizedPath === normalizedPrefix || normalizedPath.startsWith(`${normalizedPrefix}/`);
}

function isGPerson(person) {
  const paths = [person?.relativePath || "", ...(person?.sourcePaths || [])];
  return paths.some((sourcePath) => sourcePathMatchesPrefix(sourcePath, "G:/"));
}

function normalizeWorkCode(value) {
  return parseNormalizedWorkCode(value);
}

function looseWorkCodeKey(value) {
  return workCodeKey(value);
}

function storedWorkCodeKey(value) {
  return String(value || "").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

function workCoverRow(workId) {
  return workImageService.workCoverRow(workId);
}

function workHasCoreCover(workId) {
  return workImageService.workHasCoreCover(workId);
}

function publicWorkCover(row) {
  return workImageService.publicWorkCover(row);
}

function invalidateTableStamp(...tables) {
  const dependencies = cacheDependencyTables(...tables);
  coreDbService.invalidateTableStamp(...dependencies);
  workInfoService.invalidateDetailRows(dependencies);
  if (!tables.length || dependencies.some((table) => ["people", "work_people", "works", "images", "person_external_refs", "person_aliases", "work_external_refs"].includes(table))) {
    libraryPeopleCacheVersion += 1;
  }
}

function tableDataStamp(table) {
  return coreDbService.tableDataStamp(table);
}

function actorProfileStamp() {
  return compositeTableStamp(tableDataStamp, ACTOR_PROFILE_CACHE_TABLES);
}

function workInfoStamp() {
  return tableDataStamp("work_info");
}

function workCoverStamp() {
  return tableDataStamp("work_covers");
}

function actorMovieStamp() {
  return compositeTableStamp(tableDataStamp, ACTOR_MOVIE_CACHE_TABLES);
}

function actorMovieInfoStamp() {
  return compositeTableStamp(tableDataStamp, ACTOR_MOVIE_INFO_CACHE_TABLES);
}

function rankingStamp() {
  return tableDataStamp("javdb_rankings");
}

function libraryPeopleStamp() {
  return `${library.scannedAt || ""}:${libraryPeopleCacheVersion}:${actorProfileStamp()}:${userStateService.manualCoverRevision()}`;
}

function personFallbackAvatarStamp() {
  return `${library.scannedAt || ""}:${workCoverStamp()}:${workInfoStamp()}:${userStateService.manualCoverRevision()}`;
}

function searchSourceStamp() {
  return `${library.scannedAt || ""}:${workInfoStamp()}:${actorMovieStamp()}:${rankingStamp()}`;
}

function workQueryStamp() {
  return `${searchSourceStamp()}:${workCoverStamp()}:${userStateService.manualCoverRevision()}:${jasnaRevision}`;
}
function clearSearchSourceCaches() {
  rankingService.invalidateSearch();
  actorMovieService.invalidateSearch();
  workSearchIndexService.invalidate();
}

function workInfoRow(workId) {
  return workInfoService.row(workId);
}

function withWorkInfoReadStatus(callback) {
  const { value: info, cacheable: coversCacheable } = workImageService.withCoverStateReadStatus(
    () => workInfoService.withReadStatus(callback)
  );
  return { value: info.value, cacheable: info.cacheable && coversCacheable };
}

function workInfoReadCacheable() {
  return workInfoService.readCacheable() && workImageService.coverStateReadCacheable();
}

function workInfoFacetRow(workId) {
  return workInfoService.facetRow(workId);
}

function workInfoDetailFacetRow(workId) {
  return workInfoService.detailFacetRow(workId);
}

function workInfoDetailRow(workId, options) {
  return workInfoService.detailRow(workId, options);
}

function prewarmWorkInfoDetails(works) {
  workInfoService.primeFacetRows(works);
  return workInfoService.prewarmDetailRows((Array.isArray(works) ? works : []).map((work) => work?.id), { includeMetadata: false });
}

function studioCatalogStamp() {
  return `${library.scannedAt || ""}:${workInfoStamp()}:${compositeTableStamp(tableDataStamp, STUDIO_CATALOG_CACHE_TABLES)}:studio-v2`;
}

function actorMovieRows(personId) {
  return actorMovieService.rows(personId);
}

function looksLikeVrPersonMergeText(value) {
  return /(^|[\\/[\]【】()\s._-])vr($|[\\/[\]【】()\s._-])/i.test(String(value || ""));
}

function personHasVrMergeContent(person) {
  if (!person) return false;
  const paths = [person.relativePath, ...(person.sourcePaths || [])];
  if (paths.some(looksLikeVrPersonMergeText)) return true;
  return (person.works || [])
    .map((workId) => library.worksById.get(workId))
    .filter(Boolean)
    .some((work) => looksLikeVrPersonMergeText(`${work.title || ""}\n${work.directoryName || ""}\n${work.relativePath || ""}`));
}

function personMergeStamp() {
  return `${library.scannedAt || ""}:${actorProfileStamp()}:${actorMovieStamp()}`;
}

function mergedPersonMembers(personId) {
  return personMergeService.members(personId);
}

function mergedPersonAliasNames(personId) {
  return personMergeService.aliasNames(personId);
}

function mergedActorMovieRows(personId) {
  return actorMovieService.mergedRows(personId);
}

function mergedPersonRecord(person) {
  return personMergeService.record(person);
}

function displayPersonForWork(personId) {
  return personMergeService.displayPersonForWork(personId);
}

function enrichLocalWorksWithActorMovieIndex(localWorks) {
  return actorMovieService.enrichLocalWorksWithIndex(localWorks);
}

function localWorkCodeKeys() {
  return workCodeIndexService.localCodeKeys();
}

function localWorkByCodeKey() {
  return workCodeIndexService.localWorkByCodeKey();
}

function rankingMissingSearchWorks() {
  return rankingService.missingSearchWorks();
}

function workCodeKeys(work) {
  return workCodeIndexService.workCodeKeys(work);
}

function workCodeKeySetForWorks(works = []) {
  return workCodeIndexService.keySetForWorks(works);
}

function displayWorkDedupeKey(work) {
  const codeKey = storedWorkCodeKey(work?.infoSummary?.code || work?.directoryName || work?.title);
  if (codeKey) return `code:${codeKey}`;
  return work?.id ? `id:${work.id}` : "";
}

function workHasDisplayCover(work) {
  return Boolean(work?.coverId || work?.remoteCoverUrl || work?.searchHasCover || work?.infoSummary?.imageUrl);
}

function preferredDisplayWork(existing, next) {
  if (!existing) return next;
  if (Boolean(existing.missingLocal) !== Boolean(next?.missingLocal)) {
    return existing.missingLocal ? next : existing;
  }
  if (workHasDisplayCover(existing) !== workHasDisplayCover(next)) {
    return workHasDisplayCover(next) ? next : existing;
  }
  return existing;
}

function dedupeWorksForDisplay(works = []) {
  const byKey = new Map();
  const unkeyed = [];
  for (const work of works || []) {
    const key = displayWorkDedupeKey(work);
    if (!key) {
      unkeyed.push(work);
      continue;
    }
    byKey.set(key, preferredDisplayWork(byKey.get(key), work));
  }
  return [...byKey.values(), ...unkeyed];
}

function combinedLocalWorkCodeKeys(extraKeys = new Set()) {
  return workCodeIndexService.combinedLocalCodeKeys(extraKeys);
}

function enrichLocalWorksWithActorMovieInfo(localWorks, actorRows = []) {
  return actorMovieService.enrichLocalWorks(localWorks, actorRows);
}

function actorMissingSearchWorks(excludedCodeKeys = new Set()) {
  return actorMovieService.missingSearchWorks(excludedCodeKeys);
}

function actorMissingSearchWorksForPeople(personIds = [], excludedCodeKeys = new Set()) {
  return actorMovieService.missingSearchWorksForPeople(personIds, excludedCodeKeys);
}

function missingActorWorksForPerson(person, rows = actorMovieRows(person.id), excludedCodeKeys = new Set()) {
  return actorMovieService.missingWorksForPerson(person, rows, excludedCodeKeys);
}

function parseJsonArray(value) {
  try {
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function uniqueTextArray(values, options = {}) {
  const result = [];
  const seen = new Set();
  const maxLength = options.maxLength || 80;
  for (const value of Array.isArray(values) ? values : []) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > maxLength) continue;
    const key = text.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result.slice(0, options.maxItems || 120);
}

function parseJsonTextArray(value, options = {}) {
  return uniqueTextArray(parseJsonArray(value), options);
}

function publicRemoteUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

function isAllowedRemoteImageUrl(parsed) {
  const hostname = String(parsed.hostname || "").toLowerCase();
  if (parsed.username || parsed.password || parsed.port) return false;
  if (hostname === "pics.dmm.co.jp") {
    return parsed.protocol === "https:" && /^\/(?:digital|mono)\/video\/[a-z\d_-]+\/[a-z\d_-]+\.(?:jpe?g|png|webp)$/i.test(parsed.pathname);
  }
  return (
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    (hostname === "jdbstatic.com" ||
      hostname.endsWith(".jdbstatic.com") ||
      hostname === "javdb.com" ||
      hostname.endsWith(".javdb.com"))
  );
}

function resolveLtxLibraryCovers(ids) {
  const rows = workImageService.prewarmCoreWorkCoverMetadata(ids);
  return new Map(ids.map((id) => {
    const key = String(id);
    const row = rows.get(key);
    const work = library.worksById.get(key);
    const cached = row?.has_image_blob ? workImageService.coreImageUrl(row) : "";
    const local = work?.coverId ? `/media/image/${encodeURIComponent(work.coverId)}` : "";
    const originals = [row?.remote_url, work?.infoSummary?.imageUrl, work?.remoteCoverUrl]
      .map((url) => remoteImageTargetUrl(url)).filter(Boolean).map(ltxRemoteCoverUrl);
    return [key, [cached, local, ...originals].filter(Boolean)];
  }));
}

function ltxRemoteCoverUrl(url) {
  return `${proxiedRemoteImageUrl(url)}&wait=1`;
}

function proxiedRemoteImageUrl(value) {
  const remoteUrl = publicRemoteUrl(value);
  if (!remoteUrl) return "";
  try {
    const parsed = new URL(remoteUrl);
    if (!isAllowedRemoteImageUrl(parsed)) return remoteUrl;
    return `/media/remote-image?url=${encodeURIComponent(remoteUrl)}`;
  } catch {
    return "";
  }
}

function remoteImageTargetUrl(value) {
  return mediaResponseService.remoteImageTargetUrl(value);
}

function prewarmRemoteImagesForWorks(works, limit = 96) {
  return mediaResponseService.prewarmRemoteImagesForWorks(works, limit, { queueLimit: 96, replaceQueued: true });
}

function prewarmVideoProbesForWorks(works, limit = 12) {
  const files = [];
  for (const work of works || []) {
    const video = (work?.videos || []).find((item) => item.playable);
    if (video) files.push(video);
    if (files.length >= limit) break;
  }
  return videoProbeService.prewarm(files, { limit, concurrency: 2, queueLimit: 48, replaceQueued: true });
}

function proxiedRemoteImageUrlArray(values) {
  return mediaResponseService.proxiedRemoteImageUrlArray(values);
}

function firstPresentValue(...values) {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (typeof value === "string" && !value.trim()) continue;
    return value;
  }
  return null;
}

function firstPresentText(...values) {
  const value = firstPresentValue(...values);
  return value === null ? "" : String(value);
}

function firstPresentNumber(...values) {
  const value = firstPresentValue(...values);
  if (value === null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function dbBoolOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  return Boolean(Number(value));
}

function publicWorkInfoSummary(row, fallback = null) {
  return workInfoService.publicSummary(row, fallback);
}

function publicWorkInfoMetadata(row) {
  return workInfoService.publicMetadata(row);
}

function actorIdFromJavdbUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const direct = /^[A-Za-z0-9]{3,24}$/.test(raw) ? raw : "";
  if (direct) return direct;
  try {
    const url = new URL(raw);
    const match = /^\/actors\/([^/?#]+)/.exec(url.pathname);
    return match ? cleanJavdbActorId(decodeURIComponent(match[1])) : "";
  } catch {
    const match = /javdb\.com\/actors\/([^/?#\s]+)/i.exec(raw);
    return match ? cleanJavdbActorId(decodeURIComponent(match[1])) : "";
  }
}

function cleanJavdbActorId(actorId) {
  return /^[A-Za-z0-9]{3,24}$/.test(actorId || "") ? actorId : "";
}

function canonicalJavdbActorUrl(value) {
  const actorId = actorIdFromJavdbUrl(value);
  return actorId ? `https://javdb.com/actors/${actorId}` : "";
}

function canonicalJavdbActorUrls(value) {
  const rawValues = Array.isArray(value)
    ? value
    : String(value || "")
      .split(/\r?\n|[,，、;]/)
      .map((item) => item.trim());
  const urls = [];
  const seen = new Set();
  for (const raw of rawValues) {
    const url = canonicalJavdbActorUrl(raw);
    const actorId = actorIdFromJavdbUrl(url);
    if (!raw || !url || !actorId || seen.has(actorId)) continue;
    seen.add(actorId);
    urls.push(url);
  }
  return urls;
}

function actorProfileMergeCandidates(personId, names = []) {
  const targetId = String(personId || "");
  const keys = new Set(uniquePersonNames(names).map(normalizePersonSearchValue).filter(Boolean));
  if (!targetId || !keys.size || !hasCoreDb()) return [];

  const db = getCoreDb();
  const matches = new Map();
  const addMatch = (person, matchedName) => {
    const id = String(person?.id || "");
    if (!id || id === targetId) return;
    if (canonicalPersonId(db, id) !== id) return;
    if (!matches.has(id)) {
      matches.set(id, {
        id,
        name: person.name || "",
        displayName: person.display_name || person.name || "",
        matchedNames: new Set()
      });
    }
    if (matchedName) matches.get(id).matchedNames.add(matchedName);
  };

  for (const row of db.prepare("SELECT id, name, display_name FROM people WHERE CAST(id AS TEXT) <> ?").all(targetId)) {
    for (const name of [row.name, row.display_name]) {
      const key = normalizePersonSearchValue(name);
      if (key && keys.has(key)) addMatch(row, name);
    }
  }

  for (const row of db
    .prepare(
      `
      SELECT pa.person_id AS id, p.name, p.display_name, pa.alias
      FROM person_aliases pa
      JOIN people p ON p.id = pa.person_id
      WHERE CAST(pa.person_id AS TEXT) <> ?
      `
    )
    .all(targetId)) {
    const key = normalizePersonSearchValue(row.alias);
    if (key && keys.has(key)) addMatch(row, row.alias);
  }

  const workCountStmt = db.prepare("SELECT COUNT(DISTINCT work_id) AS count FROM work_people WHERE person_id = ? AND role = 'actor'");
  return [...matches.values()]
    .map((item) => ({
      ...item,
      matchedNames: [...item.matchedNames],
      workCount: Number(workCountStmt.get(Number(item.id))?.count || 0)
    }))
    .sort((a, b) => b.workCount - a.workCount || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

function replacePathPrefix(value, fromDir, toDir) {
  const text = String(value || "");
  if (!text) return text;
  const from = path.resolve(fromDir);
  const target = path.resolve(text);
  const relative = path.relative(from, target);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    return relative ? path.join(toDir, relative) : toDir;
  }
  return text;
}

function ensureLibraryDirectoryPath(dirPath, label = "文件夹") {
  const fullPath = sourcePathToAbsolute(dirPath);
  if (!fullPath) {
    const error = new Error(`${label}路径无效`);
    error.statusCode = 400;
    throw error;
  }
  return ensureRealPathWithinRoots(fullPath, libraryOpenRoots(), label);
}

function refreshLibrary() {
  return localLibraryIndexService.refreshLibrary();
}

function invalidateLibraryDerivedCaches() {
  workInfoService.invalidate();
  actorProfileService.invalidate();
  coreMapCache = null;
  actorMovieService.invalidate();
  personMergeService.invalidate();
  peopleScopeService.invalidate();
  workCodeIndexService.invalidate();
  invalidateTableStamp();
  clearSearchSourceCaches();
  videoProbeService.clearCache();
}

function personRecordFromWorks(person, sourcePaths, works) {
  const sortedWorks = works.sort(compareNaturalTitle);
  const coverId = sortedWorks.find((work) => work.coverId)?.coverId || null;
  const videoCount = sortedWorks.reduce((sum, work) => sum + work.videoCount, 0);
  const playableCount = sortedWorks.reduce((sum, work) => sum + work.playableCount, 0);
  const infoCount = sortedWorks.reduce((sum, work) => sum + work.infoCount, 0);
  const imageCount = sortedWorks.reduce((sum, work) => sum + work.imageCount, 0);
  const modifiedAt = sortedWorks
    .map((work) => work.modifiedAt)
    .filter(Boolean)
    .sort()
    .at(-1) || null;

  return {
    id: person.id,
    name: person.name,
    relativePath: sourcePaths[0] || person.relativePath || "",
    sourcePaths,
    sourceCount: sourcePaths.length,
    coverId,
    workCount: sortedWorks.length,
    videoCount,
    playableCount,
    imageCount,
    infoCount,
    modifiedAt,
    works: sortedWorks.map((work) => work.id)
  };
}

function applyAdminTaskInvalidations(task) {
  const script = task.scriptId ? adminScriptService.byId(task.scriptId) : null;
  const invalidates = new Set(script?.invalidates || task.invalidates || []);
  if (invalidates.has("actorProfiles")) {
    invalidateTableStamp("actor_profiles");
    actorProfileService.invalidate();
    personMergeService.invalidate();
  }
  if (invalidates.has("actorMovies")) {
    invalidateTableStamp("actor_movies");
    actorMovieService.invalidate();
    personMergeService.invalidate();
    workCodeIndexService.invalidate();
    clearSearchSourceCaches();
  }
  if (invalidates.has("workInfo")) {
    invalidateTableStamp("work_info");
    workInfoService.invalidate();
    clearSearchSourceCaches();
  }
  if (invalidates.has("workCovers")) {
    invalidateTableStamp("work_covers");
    workInfoService.invalidate();
    clearSearchSourceCaches();
  }
  if (invalidates.has("rankings")) {
    invalidateTableStamp("javdb_rankings");
    rankingService.invalidateSearch();
    workCodeIndexService.invalidate();
    clearSearchSourceCaches();
  }
  if (invalidates.has("localImages")) invalidateTableStamp("local_image_cache");
  if (invalidates.has("remoteImages")) invalidateTableStamp("remote_image_cache");
  if (invalidates.has("imageLibrary")) {
    imageLibraryIndexService?.invalidate();
    archiveImageService?.clearListCache();
  }
  if (invalidates.has("tvMetadata") || invalidates.has("movieMetadata") || invalidates.has("galleryMediaCovers")) {
    imageLibraryIndexService?.invalidate();
  }
  if (invalidates.has("novels")) {
    moduleRegistry.get("novels")?.invalidate?.();
  }
  if (invalidates.has("music")) {
    moduleRegistry.get("music")?.invalidate?.();
  }
  if (invalidates.has("shortVideos")) {
    moduleRegistry.get("short-videos")?.clearListCache?.();
  }
  if (invalidates.has("userState")) userStateService.load();
}

async function archiveImagesPayload(archivePath, options = {}) {
  return archiveImageService.archiveImagesPayload(archivePath, options);
}

function archiveVideosPayload(archivePath, options) {
  return archiveImageService.archiveVideosPayload(archivePath, options);
}

function archiveImageSignature(archivePath, request = {}) {
  return archiveImageService.archiveSignature(archivePath, request);
}

async function listArchiveImages(archivePath, options = {}) {
  return archiveImageService.listArchiveImages(archivePath, options);
}

async function extractArchiveMemberToCache(archivePath, memberPath, cachePath, request = {}) {
  return archiveImageService.extractArchiveMemberToCache(archivePath, memberPath, cachePath, request);
}

async function compressImageFileToJpeg(filePath, request = {}) {
  return archiveImageService.compressImageFileToJpeg(filePath, request);
}

async function serveArchiveMemberImage(res, options) {
  return archiveImageService.serveArchiveMemberImage(res, options);
}

function serveArchiveMemberVideo(req, res, options) {
  return archiveImageService.serveArchiveMemberVideo(req, res, options);
}

function extractArchiveVideoCover(options) {
  return archiveImageService.extractArchiveVideoCover(options);
}
function photoSetCoverUrl(albumId, updatedAt = "") {
  if (!albumId) return "";
  const suffix = updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : "";
  return `/media/gallery-cover/${encodeURIComponent(albumId)}${suffix}`;
}

function resolvePlayableVideoFile(videoId) {
  const file = library.filesById.get(String(videoId || ""));
  if (file?.type === "video") return file;
  const galleryFile = galleryMediaService.videoFile(galleryMediaService.byId(videoId), { useIndexedSize: true });
  return galleryFile && { ...galleryFile, galleryMedia: true };
}

function localImageCacheRow(file) {
  return mediaResponseService.localImageCacheRow(file);
}

function localImageMime(file) {
  return mediaResponseService.localImageMime(file);
}

function serveLocalImageCacheRow(res, row) {
  return mediaResponseService.serveLocalImageCacheRow(res, row);
}

function publicPersonFallbackAvatar(person) {
  return workPresenterService.publicPersonFallbackAvatar(person);
}

function publicWorkCoverAvatar(work, personId, source = "work_cover") {
  return workPresenterService.publicWorkCoverAvatar(work, personId, source);
}

function publicPerson(person, options = {}) {
  return workPresenterService.publicPerson(person, options);
}

function publicWorkAvailability(work, infoSummary = null) {
  return workPresenterService.publicWorkAvailability(work, infoSummary);
}

function publicWork(work, includeFiles = false, options = {}) {
  return workPresenterService.publicWork(work, includeFiles, options);
}

function publicMediaFile(file, work = null) {
  return workPresenterService.publicMediaFile(file, work);
}

function clampInteger(value, fallback, min, max) {
  if (value === null || value === undefined || String(value).trim() === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function allWorks() {
  return [...library.worksById.values()];
}

function isVrWork(work) {
  const text = `${work.relativePath || ""}\n${work.title || ""}\n${work.directoryName || ""}`.toLowerCase();
  return text.includes("v:/") || text.includes("[vr]") || /\bvr\b/i.test(text);
}

function sortWorkList(works, sort) {
  return sharedWorkSorter(works, sort);
}

function workFacets(works = allWorks()) {
  return workFilterService.facets(works);
}

function pagedWorksPayload(works, url, extra = {}) {
  const limit = clampInteger(url.searchParams.get("limit"), DEFAULT_WORK_LIMIT, 1, MAX_WORK_LIMIT);
  const offset = clampInteger(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
  const sort = url.searchParams.get("sort") || "releaseDesc";
  const total = works.length;
  const pageSource = works.slice(offset, offset + limit);
  prewarmCoreWorkCovers(pageSource);
  prewarmWorkInfoDetails(pageSource);
  const page = pageSource.map((work) => publicWork(work));
  prewarmRemoteImagesForWorks(page);
  return { ...extra, count: page.length, total, limit, offset, sort, traitFacets: workFilterService.traitFacets(works), works: page };
}

function requireTrustedNetworkPage(req, res, errorMessage) {
  return checkHostAdministrator(req, res, errorMessage);
}

function requireLocalAdmin(req, res) {
  return checkAdministrator(req, res);
}

async function routeApi(req, res, url) {
  return moduleRegistry.routeApi(req, res, url);
}

async function routeMedia(req, res, url) {
  if (["/admin", "/admin/", "/admin.html"].includes(url.pathname) && ["GET", "HEAD"].includes(req.method)
    && !requireLocalAdmin(req, res)) return true;
  return moduleRegistry.routeMedia(req, res, url);
}

userStateService.load();
appConfigService.load();
await imageReaderCacheService.start({ backgroundInventory: true });
actorProfileOutboxService.start();
actorProfilePublicationLifecycleService.start();
workLocalMutationService.recoverLocalDeletes();
localLibraryIndexService.initializeLibrary();
await videoProbeService.start();
await mediaBlobStore.start();
await mediaResponseService.start();
await fileServer.start();
await staticFiles.start();
await mediaStreamService.start();
await archiveImageService.start();
await moduleRegistry.start();

const requestHandler = createRequestHandler({
  attachAccessAnalytics: accessAnalyticsService.attach,
  attachAccessLogger,
  requestCorsOrigin,
  requestAuthState,
  runForUser: accountUserStateService.runForUser,
  routeAuth,
  sendLoginRequired,
  routeApi,
  routeMedia,
  renderAndroidUpdatePage: moduleRegistry.get("system").renderAndroidUpdatePage,
  serveStatic,
  sendHtml,
  sendJson,
  sendText
});

const serverHost = createServerHost({
  requestHandler,
  port: PORT,
  host: HOST,
  getLibraryState: () => library,
  beginStop: () => {
    staticFiles.beginStop();
    fileServer.beginStop();
    videoProbeService.beginStop();
    mediaResponseService.beginStop();
    mediaStreamService.beginStop();
    archiveImageService.beginStop();
    imageReaderCacheService.beginStop();
    mediaBlobStore.beginStop();
    workCoverMutationService.beginStop();
    adminTaskService.beginStop();
    return moduleRegistry.beginStop();
  },
  stop: async () => {
    const resourceStops = await Promise.allSettled([
      () => imageLibraryService?.clearPreparedQueries(),
      () => videoProbeService.stop(), () => mediaResponseService.stop(), () => mediaStreamService.stop(),
      () => archiveImageService.stop(), () => imageReaderCacheService.stop(), () => workCoverMutationService.stop(),
      () => mediaBlobStore.close(), () => fileServer.stop(), () => staticFiles.stop()
    ].map(stopResource => Promise.resolve().then(stopResource)));
    const failures = resourceStops.filter(result => result.status === "rejected").map(result => result.reason);
    // Preserve the shutdown order, while one failed cleanup must not skip the
    // remaining workers, modules or account databases.
    for (const closeResource of [
      () => adminTaskService.stop(), () => accessAnalyticsService.close(), () => workMoveJobService.close(),
      () => actorProfilePublicationLifecycleService.close(), () => actorProfileOutboxService.close(),
      () => moduleRegistry.stop(), () => accountUserStateService.close(), () => closeAccounts()
    ]) {
      try { await closeResource(); } catch (error) { failures.push(error); }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Server resources failed to stop");
  }
});

serverHost.listen();
export { serverHost };
