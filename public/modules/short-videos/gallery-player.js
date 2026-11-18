import { shortVideoDetailApiPath } from "./router.js";

const GALLERY_MEDIA_LOAD_TIMEOUT_MS = 12000;
const GALLERY_MOTION_STALL_TIMEOUT_MS = 8000;
const GALLERY_MOTION_FRAME_GRACE_MS = 320;
const GALLERY_MOTION_RESTORE_TIMEOUT_MS = 2400;
const GALLERY_PAUSED_FRAME_GRACE_MS = 150;
// At a frame boundary, rounding the seek time down can select the prior frame.
const GALLERY_MOTION_FRAME_SEEK_OFFSET = .001;
const GALLERY_MOTION_COVER_CLEANUP_MS = 150;
const GALLERY_RECOVERY_FRAME_MAX_EDGE = 1280;
const GALLERY_LOAD_ACTION_TAP_RADIUS_PX = 8;
const galleryDragCommitDistance = width => Math.min(120, width * .22);

export function createShortVideoGalleryPlayer(dependencies) {
  const {
    api,
    applyVideoOrientation,
    clearPlayerSoundBlocked,
    createIcon,
    currentShortVideoVolume,
    els,
    galleryImageEntries,
    handleGalleryAutoNext,
    isShortVideoGestureClickBlocked,
    isShortVideoKeyboardControl,
    markPlayerSoundBlocked,
    onGalleryUserPlaybackIntent,
    persistShortVideoWatch,
    setIconButton,
    SHORT_VIDEO_DOUBLE_TAP_WINDOW_MS,
    SHORT_VIDEO_GALLERY_ADVANCE_MS,
    SHORT_VIDEO_GALLERY_GESTURE_HINT_KEY,
    SHORT_VIDEO_GALLERY_GESTURE_HINT_MS,
    showBrowserToast,
    showHeartBurst,
    state,
    toggleShortVideoAction,
    writeMutedPreference
  } = dependencies;

  function renderGalleryPlayer(video, options = {}) {
    const images = galleryImageEntries(video);
    const initialIndex = Number.isInteger(options.initialIndex) && images[options.initialIndex] ? options.initialIndex : 0;
    const livePhoto = video.galleryPresentation === "live-photo";
    const singleLivePhoto = livePhoto && images.length === 1;
    let ghost = Boolean(options.ghost);
    let disposed = false;
    const stage = options.stage;
    const wrap = document.createElement("div");
    wrap.className = `short-video-gallery-player${ghost ? " is-ghost" : ""}`;
    wrap.classList.toggle("is-live-photo", livePhoto);
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", "图文播放器");
    if (images.length > 1) wrap.setAttribute("aria-description", "左右滑动翻图，上下滑动切换作品");
    wrap.dataset.galleryIndex = String(initialIndex);
    wrap.dataset.galleryRequestedIndex = String(initialIndex);
    wrap.dataset.galleryCount = String(images.length);
    wrap.dataset.shortVideoPlaybackIntentGeneration = "0";
    wrap.style.setProperty("--short-video-gallery-advance-duration", `${SHORT_VIDEO_GALLERY_ADVANCE_MS}ms`);
    const recordUserPlaybackIntent = () => {
      cancelGalleryTap();
      wrap.dataset.shortVideoPlaybackIntentGeneration = String(Number(wrap.dataset.shortVideoPlaybackIntentGeneration || 0) + 1);
      if (!ghost && !disposed) onGalleryUserPlaybackIntent?.(wrap);
    };

    const track = document.createElement("div");
    track.className = "short-video-gallery-track";
    const viewport = document.createElement("div");
    viewport.className = "short-video-gallery-viewport";
    viewport.append(track);
    const outgoingLayer = document.createElement("div");
    outgoingLayer.className = "short-video-gallery-outgoing";
    outgoingLayer.setAttribute("aria-hidden", "true");
    const outgoingBackdrop = document.createElement("div");
    outgoingBackdrop.className = "short-video-gallery-outgoing-backdrop";
    outgoingBackdrop.setAttribute("aria-hidden", "true");
    const dragBackdrop = document.createElement("div");
    dragBackdrop.className = "short-video-gallery-drag-backdrop";
    dragBackdrop.setAttribute("aria-hidden", "true");

    const counter = document.createElement("span");
    counter.className = "short-video-gallery-counter";
    counter.setAttribute("role", "status");
    counter.setAttribute("aria-live", "polite");
    counter.setAttribute("aria-atomic", "true");

    const pageSelect = images.length > 1 ? document.createElement("select") : null;
    const pageNumber = pageSelect ? document.createElement("span") : counter;
    if (pageSelect) {
      pageSelect.className = "short-video-gallery-page-select";
      pageSelect.setAttribute("aria-label", "跳到指定图集项");
      const chevron = createIcon("chevronDown");
      chevron.classList.add("short-video-gallery-jump-icon");
      pageNumber.className = "short-video-gallery-jump";
      pageNumber.append(counter, chevron, pageSelect);
    }

    const pager = document.createElement("div");
    pager.className = "short-video-gallery-pager";
    pager.setAttribute("role", "group");
    pager.setAttribute("aria-label", "图集翻页");

    const loadStatus = document.createElement("div");
    loadStatus.className = "short-video-gallery-load-status";
    loadStatus.setAttribute("aria-hidden", "true");
    const loadStatusCopy = document.createElement("span");
    loadStatusCopy.className = "short-video-gallery-load-copy";
    loadStatusCopy.setAttribute("role", "status");
    loadStatusCopy.setAttribute("aria-live", "polite");
    loadStatusCopy.setAttribute("aria-atomic", "true");
    const loadRetry = document.createElement("button");
    loadRetry.type = "button";
    loadRetry.className = "short-video-gallery-load-retry";
    loadRetry.textContent = "重试";
    loadRetry.hidden = true;
    const loadSkip = document.createElement("button");
    loadSkip.type = "button";
    loadSkip.className = "short-video-gallery-load-retry short-video-gallery-load-skip";
    loadSkip.textContent = "跳过";
    loadSkip.hidden = true;
    loadStatus.append(loadStatusCopy, loadRetry, loadSkip);

    const gestureHint = document.createElement("div");
    gestureHint.className = "short-video-gallery-gesture-hint";
    gestureHint.setAttribute("aria-hidden", "true");
    gestureHint.textContent = "左右滑动翻图 · 上下滑动切作品";

    const progress = document.createElement("div");
    progress.className = "short-video-gallery-progress";
    progress.setAttribute("role", "tablist");
    progress.setAttribute("aria-label", "图集内容进度");
    const progressButtons = images.map((item, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.tabIndex = index === 0 ? 0 : -1;
      button.dataset.galleryMediaType = item?.type === "video" ? "video" : "image";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", "false");
      const mediaLabel = item?.type === "video" ? "视频" : "图片";
      button.setAttribute("aria-label", `查看第 ${index + 1} 项，共 ${images.length} 项，${mediaLabel}`);
      if (pageSelect) {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = `第 ${index + 1} 项 · ${mediaLabel}`;
        pageSelect.append(option);
      }
      progress.append(button);
      return button;
    });
    const progressPreview = images.length > 1 ? document.createElement("output") : null;
    if (progressPreview) {
      progressPreview.className = "short-video-seek-preview short-video-gallery-seek-preview";
      progressPreview.setAttribute("aria-hidden", "true");
    }

    const centerPlay = document.createElement("button");
    centerPlay.type = "button";
    centerPlay.className = "short-video-center-play is-gallery-center-play";
    centerPlay.tabIndex = -1;
    centerPlay.setAttribute("aria-hidden", "true");
    setIconButton(centerPlay, "play", "继续播放图集");

    const previous = document.createElement("button");
    previous.type = "button";
    previous.className = "short-video-gallery-nav is-previous";
    previous.append(createIcon("chevronLeft"));
    previous.setAttribute("aria-label", "上一项内容");

    const next = document.createElement("button");
    next.type = "button";
    next.className = "short-video-gallery-nav is-next";
    next.append(createIcon("chevronLeft"));
    next.setAttribute("aria-label", "下一项内容");

    const edgePrevious = document.createElement("button");
    edgePrevious.type = "button";
    edgePrevious.className = "short-video-gallery-edge-nav is-previous";
    edgePrevious.append(createIcon("chevronLeft"));
    edgePrevious.setAttribute("aria-label", "上一项图集内容");
    edgePrevious.title = "上一张（←）";

    const edgeNext = document.createElement("button");
    edgeNext.type = "button";
    edgeNext.className = "short-video-gallery-edge-nav is-next";
    edgeNext.append(createIcon("chevronLeft"));
    edgeNext.setAttribute("aria-label", "下一项图集内容");
    edgeNext.title = "下一张（→）";

    let currentIndex = initialIndex;
    let committedProgressIndex = -1;
    let progressTabStop = 0;
    let requestedIndex = initialIndex;
    let currentReady = false;
    let hasPresentedArtwork = false;
    let image = null;
    let liveCoverEntry = null;
    let liveCoverFadeTimer = 0;
    let recoveryFrame = null;
    let recoveryFrameTimer = 0;
    let retainedEntry = null;
    let committedMediaGeneration = 0;
    let requestToken = 0;
    let cacheClock = 0;
    let animationTimer = 0;
    let boundaryTimer = 0;
    let loadStatusTimer = 0;
    let failedLoadIndex = -1;
    let failedLoadDirection = 0;
    let failedLoadTimedOut = false;
    let dragActive = false;
    let dragDirection = 0;
    let dragVisualX = 0;
    let dragWidth = 1;
    let dragPreviewIsCold = false;
    let dragPreviewAnchor = null;
    let dragAppliedPointerDistance = 0;
    let dragFit = null;
    let dragPreviewEntry = null;
    let dragPreviewElement = null;
    let dragPreviewToken = 0;
    let dragSettleTimer = 0;
    let dragSettleToken = 0;
    let dragSettleIndex = null;
    let queuedSelection = null;
    let deferredDrag = null;
    let dragFrame = 0;
    let dragFrameToken = 0;
    let dragDeltaX = 0;
    let roleToken = 0;
    let advanceTimer = 0;
    let advanceStartedAt = 0;
    let advanceRemainingMs = SHORT_VIDEO_GALLERY_ADVANCE_MS;
    let posterMotionTimer = 0;
    let posterMotionStartedAt = 0;
    let posterMotionRemainingMs = SHORT_VIDEO_GALLERY_ADVANCE_MS;
    let advanceEntry = null;
    let completedAdvanceEntry = null;
    let videoProgressRaf = 0;
    let videoProgressToken = 0;
    let videoPlayToken = 0;
    let stopMotionWatch = null;
    let stopPausedMotionWatch = null;
    let mediaTimingHeld = false;
    const galleryTimingPauseReasons = new Set();
    let galleryUserPaused = options.initialPaused === true;
    let motionTimeToRestore = images[initialIndex]?.type === "video"
      && Number.isFinite(options.initialMotionTime) && options.initialMotionTime > 0 ? options.initialMotionTime : null;
    let stopMotionRestore = null;
    let checkpointIndex = -1, checkpointPaused, checkpointMotionTime;
    let backgroundAudio = null;
    let backgroundSoundAwaitingStart = false;
    let backgroundSoundGeneration = 0;
    let backgroundSoundReload = null;
    let syncGallerySoundState = () => {};
    let galleryClickTimer = 0;
    let galleryTapCompletion = null;
    let lastLoadActionTap = null;
    const cancelGalleryTap = () => {
      const completion = galleryTapCompletion;
      window.clearTimeout(galleryClickTimer);
      galleryClickTimer = 0;
      galleryTapCompletion = null;
      return completion;
    };
    let counterMotionTimer = 0;
    let localSoundPollTimer = 0;
    let localSoundPollAttempts = 0;
    let gestureHintTimer = 0;
    let gestureHintShown = false;
    const imageCache = new Map();

    const dismissGalleryGestureHint = () => {
      window.clearTimeout(gestureHintTimer);
      gestureHintTimer = 0;
      gestureHint.classList.remove("is-visible");
    };
    const maybeShowGalleryGestureHint = () => {
      if (ghost || gestureHintShown || images.length <= 1 || !window.matchMedia?.("(max-width: 680px)")?.matches) return;
      let alreadySeen = false;
      try {
        alreadySeen = window.sessionStorage?.getItem(SHORT_VIDEO_GALLERY_GESTURE_HINT_KEY) === "1";
      } catch {}
      if (alreadySeen) return;
      gestureHintShown = true;
      try {
        window.sessionStorage?.setItem(SHORT_VIDEO_GALLERY_GESTURE_HINT_KEY, "1");
      } catch {}
      window.requestAnimationFrame(() => gestureHint.classList.add("is-visible"));
      gestureHintTimer = window.setTimeout(dismissGalleryGestureHint, SHORT_VIDEO_GALLERY_GESTURE_HINT_MS);
    };

    const createGalleryImage = (index) => {
      const mediaType = images[index]?.type === "video" ? "video" : "image";
      const element = document.createElement(mediaType === "video" ? "video" : "img");
      element.className = "short-video-gallery-image";
      if (mediaType === "video") {
        element.muted = true;
        element.playsInline = true;
        element.preload = ghost ? "metadata" : "auto";
        if (images[index]?.posterUrl) {
          element.poster = images[index].posterUrl;
          element.dataset.galleryPosterUrl = images[index].posterUrl;
        }
        element.setAttribute("aria-label", video.galleryPresentation === "live-photo"
          ? `${video.title || "图文作品"}，实况视频`
          : `${video.title || "图文作品"}，第 ${index + 1} 项视频，共 ${images.length} 项`);
      } else {
        element.alt = `${video.title || "图文作品"}，第 ${index + 1} 张，共 ${images.length} 张`;
        element.decoding = "async";
      }
      element.draggable = false;
      element.dataset.galleryImageIndex = String(index);
      element.dataset.galleryMediaType = mediaType;
      return element;
    };
    const liveCoverReady = (entry) => entry?.coverStatus === "ready";
    const canPresent = (entry) => entry?.status === "ready" || liveCoverReady(entry);
    const hasMotion = (entry) => entry?.mediaType === "video" && (entry.status === "loading" || entry.status === "ready");
    const showLiveCover = (entry) => {
      if (liveCoverEntry !== entry || image !== entry.image || !wrap.isConnected
        || !liveCoverReady(entry)) return;
      if (entry.cover.isConnected && !liveCoverFadeTimer) return;
      window.clearTimeout(liveCoverFadeTimer);
      liveCoverFadeTimer = 0;
      entry.cover.className = "short-video-gallery-image is-gallery-live-cover";
      entry.cover.alt = `${video.title || "图文作品"}，第 ${entry.index + 1} 项封面`;
      entry.cover.removeAttribute("aria-hidden");
      if (!entry.cover.isConnected) track.append(entry.cover);
      entry.image.classList.add("is-covered-by-live-poster");
    };
    const clearLiveCover = () => {
      if (!liveCoverEntry) return;
      window.clearTimeout(liveCoverFadeTimer);
      liveCoverFadeTimer = 0;
      liveCoverEntry.image.classList.remove("is-covered-by-live-poster");
      liveCoverEntry.cover.remove();
      liveCoverEntry = null;
    };
    const fadeLiveCover = (entry) => {
      if (liveCoverEntry !== entry || liveCoverFadeTimer) return;
      if (!entry.cover.isConnected || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
        clearLiveCover();
        return;
      }
      entry.image.classList.remove("is-covered-by-live-poster");
      entry.cover.setAttribute("aria-hidden", "true");
      entry.cover.classList.add("is-live-cover-leaving");
      const timer = window.setTimeout(() => {
        if (liveCoverFadeTimer === timer) clearLiveCover();
      }, GALLERY_MOTION_COVER_CLEANUP_MS);
      liveCoverFadeTimer = timer;
    };
    const clearRecoveryFrame = () => {
      if (!recoveryFrame) return;
      window.clearTimeout(recoveryFrameTimer);
      recoveryFrameTimer = 0;
      recoveryFrame.remove();
      recoveryFrame = null;
    };
    const snapshotMotionFrame = (entry) => {
      const clip = entry.image;
      const { videoWidth, videoHeight } = clip;
      if (!liveCoverReady(entry) || entry.cover.isConnected || clip.readyState < 2 || !videoWidth || !videoHeight
        || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return null;
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, GALLERY_RECOVERY_FRAME_MAX_EDGE / Math.max(videoWidth, videoHeight));
      canvas.width = Math.max(1, Math.round(videoWidth * scale));
      canvas.height = Math.max(1, Math.round(videoHeight * scale));
      try {
        const context = canvas.getContext?.("2d");
        if (!context) return null;
        context.drawImage(clip, 0, 0, canvas.width, canvas.height);
      } catch {
        return null;
      }
      canvas.className = "short-video-gallery-image is-gallery-recovery-frame";
      canvas.setAttribute("aria-hidden", "true");
      return canvas;
    };
    const releaseMediaSource = (entry) => {
      entry.image.pause?.();
      entry.image.removeAttribute("src");
      if (entry.mediaType === "video") entry.image.load?.();
    };
    const loadImage = (index, { deferMotion = false } = {}) => {
      const deferSource = deferMotion && images[index]?.type === "video" && Boolean(images[index].posterUrl);
      const cached = imageCache.get(index);
      if (cached) {
        cached.lastUsed = ++cacheClock;
        if (!deferSource) cached.start();
        return cached;
      }
      const element = createGalleryImage(index);
      const entry = {
        index,
        mediaType: images[index]?.type === "video" ? "video" : "image",
        image: element,
        cover: null,
        coverStatus: "missing",
        status: "loading",
        lastUsed: ++cacheClock,
        promise: null,
        motionPromise: null,
        presentedMotionTime: null,
        cancel: null,
        start: null,
        armDeadline: null,
        expireMotion: null
      };
      imageCache.set(index, entry);
      let started = false;
      let resolvePresentation;
      entry.promise = new Promise((resolve) => { resolvePresentation = resolve; });
      const syncPresentation = () => {
        if (entry.status === "cancelled") return resolvePresentation(null);
        if (canPresent(entry)) return resolvePresentation(entry);
        if (entry.status === "loading" || entry.coverStatus === "loading") return;
        if (imageCache.get(index) === entry) imageCache.delete(index);
        resolvePresentation(null);
      };
      let discardCover = () => {};
      if (entry.mediaType === "video" && images[index]?.posterUrl) {
        const cover = document.createElement("img");
        cover.alt = "";
        cover.decoding = "async";
        cover.draggable = false;
        cover.setAttribute("aria-hidden", "true");
        entry.cover = cover;
        entry.coverStatus = "loading";
        const finishCover = (status) => {
          if (entry.coverStatus !== "loading") return;
          entry.coverStatus = status;
          window.clearTimeout(coverDeadline);
          cover.removeEventListener("load", handleCoverLoad);
          cover.removeEventListener("error", handleCoverError);
          if (status === "ready") showLiveCover(entry);
          else cover.removeAttribute("src");
          if (status !== "ready" && status !== "cancelled" && !started) {
            // A later visit should retry a failed speculative poster.
            releaseEntry(entry);
            return;
          }
          syncPresentation();
        };
        const handleCoverLoad = async () => {
          try {
            await cover.decode?.();
          } catch {
            // As with a still image, load already established a displayable source.
          }
          finishCover("ready");
        };
        const handleCoverError = () => finishCover("error");
        const coverDeadline = window.setTimeout(() => finishCover("timeout"), GALLERY_MEDIA_LOAD_TIMEOUT_MS);
        discardCover = () => {
          if (entry.coverStatus === "loading") finishCover("cancelled");
          else {
            entry.coverStatus = "cancelled";
            cover.removeAttribute("src");
          }
        };
        cover.addEventListener("load", handleCoverLoad, { once: true });
        cover.addEventListener("error", handleCoverError, { once: true });
        cover.src = images[index].posterUrl;
      }
      entry.motionPromise = new Promise((resolve) => {
        const readinessEvent = entry.mediaType === "video" ? "canplay" : "load";
        let processing = false;
        let deadline = 0;
        const finish = (status) => {
          if (entry.status !== "loading") return false;
          entry.status = status;
          window.clearTimeout(deadline);
          element.removeEventListener(readinessEvent, handleLoad);
          element.removeEventListener("error", handleError);
          if (status !== "ready") releaseMediaSource(entry);
          resolve(status === "ready" ? entry : null);
          syncPresentation();
          return true;
        };
        const handleLoad = async () => {
          if (entry.status !== "loading" || processing) return;
          processing = true;
          if (entry.mediaType === "image" && typeof element.decode === "function") {
            try {
              await element.decode();
            } catch {
              // The load event still proves the image can be displayed.
            }
          }
          finish("ready");
        };
        const handleError = () => finish("error");
        entry.cancel = () => {
          if (!finish("cancelled")) releaseMediaSource(entry);
          discardCover();
        };
        entry.armDeadline = () => {
          if (deadline || entry.status !== "loading") return;
          deadline = window.setTimeout(() => finish("timeout"), GALLERY_MEDIA_LOAD_TIMEOUT_MS);
        };
        entry.expireMotion = () => finish("timeout");
        entry.start = () => {
          if (started || entry.status !== "loading") return;
          started = true;
          if (entry.mediaType !== "video" || element.preload === "auto") entry.armDeadline();
          element.addEventListener(readinessEvent, handleLoad, { once: true });
          element.addEventListener("error", handleError, { once: true });
          element.src = images[index].url;
          if (entry.mediaType === "video") {
            element.load?.();
            if (element.readyState >= 3) Promise.resolve().then(handleLoad);
          } else if (element.complete && element.naturalWidth) {
            Promise.resolve().then(handleLoad);
          }
        };
      });
      // Assigning a video source during lookahead can download the entire clip.
      // Its poster is enough to prepare the next visual transition.
      if (!deferSource) entry.start();
      return entry;
    };
    const releaseEntry = (entry) => {
      if (!entry || entry.image === image) return false;
      entry.cancel();
      if (imageCache.get(entry.index) === entry) imageCache.delete(entry.index);
      return true;
    };
    const clearGalleryTransition = (keepEntry) => {
      if (!retainedEntry) return;
      const previous = retainedEntry;
      retainedEntry = null;
      outgoingLayer.classList.remove("is-gallery-leaving");
      outgoingLayer.replaceChildren();
      outgoingBackdrop.classList.remove("is-gallery-leaving");
      outgoingBackdrop.remove();
      if (previous !== keepEntry && previous.mediaType === "video" && !hasMotion(previous)) releaseEntry(previous);
    };
    const trimImageCache = (keepIndexes = new Set()) => {
      const protectedIndexes = new Set([currentIndex, requestedIndex, ...keepIndexes]);
      if (retainedEntry) protectedIndexes.add(retainedEntry.index);
      const candidates = [...imageCache.values()]
        .filter((entry) => !protectedIndexes.has(entry.index) && entry.image !== image)
        .sort((a, b) => a.lastUsed - b.lastUsed);
      while (imageCache.size > 7 && candidates.length) releaseEntry(candidates.shift());
    };
    const resolveGalleryIndex = (index) => {
      if (!images.length) return 0;
      return ((Number(index) % images.length) + images.length) % images.length;
    };
    const preloadAround = (index, direction = 0) => {
      const offsets = direction > 0 ? [1, 2, -1] : (direction < 0 ? [-1, -2, 1] : [-1, 1, -2, 2]);
      const preloadIndexes = [...new Set(offsets
        .map((offset) => resolveGalleryIndex(index + offset))
        .filter((item) => item !== index))];
      preloadIndexes.forEach((item) => loadImage(item, { deferMotion: true }));
      trimImageCache(new Set([index, ...preloadIndexes]));
    };
    const setGalleryLoadBusy = (busy) => {
      const wasBusy = wrap.getAttribute("aria-busy") === "true";
      wrap.setAttribute("aria-busy", String(busy));
      if (busy || !wasBusy || ghost || disposed) return;
      const browser = stage?.closest?.(".short-video-browser");
      if (browser && !browser.classList.contains("is-controls-idle")) browser.shortVideoRevealControls?.();
    };
    const hideLoadStatus = () => {
      window.clearTimeout(loadStatusTimer);
      wrap.classList.remove("is-image-loading");
      setGalleryLoadBusy(false);
      loadStatus.classList.remove("is-visible", "is-error");
      loadStatus.setAttribute("aria-hidden", "true");
      loadStatusCopy.textContent = "";
      loadRetry.hidden = true;
      loadSkip.hidden = true;
      failedLoadIndex = -1;
      failedLoadDirection = 0;
      failedLoadTimedOut = false;
    };
    const showLoadStatus = (index) => {
      window.clearTimeout(loadStatusTimer);
      wrap.classList.add("is-image-loading");
      setGalleryLoadBusy(true);
      loadStatus.classList.remove("is-visible", "is-error");
      loadStatus.setAttribute("aria-hidden", "true");
      loadRetry.hidden = true;
      loadSkip.hidden = true;
      loadStatusCopy.textContent = currentReady && currentIndex !== index
        ? `正在载入 ${index + 1}/${images.length}，当前仍显示 ${currentIndex + 1}/${images.length}`
        : `正在载入 ${index + 1}/${images.length}`;
      loadStatusTimer = window.setTimeout(() => {
        if (requestedIndex === index && (!currentReady || currentIndex !== index)) {
          loadStatus.setAttribute("aria-hidden", "false");
          loadStatus.classList.add("is-visible");
        }
      }, 120);
    };
    const skipFailedLoadIndex = () => resolveGalleryIndex(failedLoadIndex + (failedLoadDirection || 1));
    const showLoadError = (index, direction = 0, timedOut = false) => {
      window.clearTimeout(loadStatusTimer);
      if (dragVisualX) resetDragPosition();
      wrap.classList.remove("is-image-loading");
      setGalleryLoadBusy(false);
      failedLoadIndex = index;
      failedLoadDirection = direction || Math.sign(index - currentIndex);
      failedLoadTimedOut = timedOut;
      requestedIndex = currentIndex;
      syncRequestedUi();
      const problem = `第 ${index + 1} 项${timedOut ? "载入超时" : "暂时无法载入"}`;
      loadStatusCopy.textContent = currentReady ? `${problem}，仍显示 ${currentIndex + 1}/${images.length}` : problem;
      loadRetry.hidden = false;
      loadRetry.setAttribute("aria-label", `重试载入第 ${index + 1} 项`);
      const skipIndex = skipFailedLoadIndex();
      loadSkip.hidden = skipIndex === index || (currentReady && skipIndex === currentIndex);
      loadSkip.setAttribute("aria-label", `跳过第 ${index + 1} 项，查看第 ${skipIndex + 1} 项`);
      loadStatus.setAttribute("aria-hidden", "false");
      loadStatus.classList.add("is-visible", "is-error");
    };
    const showBoundary = (direction) => {
      window.clearTimeout(boundaryTimer);
      wrap.classList.remove("is-boundary-start", "is-boundary-end");
      wrap.classList.add(direction < 0 ? "is-boundary-start" : "is-boundary-end");
      boundaryTimer = window.setTimeout(() => {
        wrap.classList.remove("is-boundary-start", "is-boundary-end");
      }, 280);
    };
    const setProgressTabStop = (index) => {
      const button = progressButtons[index];
      if (!button || index === progressTabStop) return;
      progressButtons[progressTabStop].tabIndex = -1;
      button.tabIndex = 0;
      progressTabStop = index;
    };
    const setGalleryBackdrop = (element, index) => {
      const item = images[index];
      if (!element || !item) return;
      const url = item.posterUrl || (item.type === "video" ? "" : item.url);
      element.style.setProperty("--short-video-cover", url ? `url(${JSON.stringify(url)})` : "none");
    };
    const syncCommittedUi = () => {
      counter.textContent = `${currentIndex + 1}/${images.length}`;
      counter.setAttribute("aria-label", `第 ${currentIndex + 1} 项，共 ${images.length} 项`);
      if (pageSelect) pageSelect.value = String(currentIndex);
      wrap.dataset.galleryIndex = String(currentIndex);
      wrap.classList.toggle("is-gallery-video-item", hasMotion(imageCache.get(currentIndex)));
      if (committedProgressIndex !== currentIndex) {
        const previous = progressButtons[committedProgressIndex], active = progressButtons[currentIndex];
        if (previous) {
          previous.classList.remove("active");
          previous.setAttribute("aria-selected", "false");
          previous.removeAttribute("aria-current");
        }
        for (let index = Math.max(0, Math.min(committedProgressIndex, currentIndex)); index < Math.max(committedProgressIndex, currentIndex); index++) {
          progressButtons[index].classList.toggle("is-past", index < currentIndex);
        }
        if (active) {
          active.classList.add("active");
          active.setAttribute("aria-selected", "true");
          active.setAttribute("aria-current", "true");
        }
        if (!progress.contains?.(document.activeElement)) setProgressTabStop(currentIndex);
        committedProgressIndex = currentIndex;
      }
      setGalleryBackdrop(stage, currentIndex);
    };
    const restartGalleryAnimations = (direction, animateImage, initialProgress) => {
      const animatePage = direction && !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      if (direction != null) {
        window.clearTimeout(counterMotionTimer);
        counter.classList.remove("is-page-next", "is-page-previous");
        if (animateImage) {
          window.clearTimeout(animationTimer);
          image?.classList.remove("is-entering-next", "is-entering-previous");
        }
      }
      const activeButton = progressButtons[currentIndex];
      if (activeButton) {
        activeButton.style.setProperty("--short-video-gallery-media-progress", String(initialProgress));
        activeButton.classList.remove("active");
      }
      // Commit the cleared animation styles together before restarting them.
      if (activeButton || animatePage) (activeButton || counter).getBoundingClientRect();
      activeButton?.classList.add("active");
      if (!animatePage) return;
      counter.classList.add(direction > 0 ? "is-page-next" : "is-page-previous");
      counterMotionTimer = window.setTimeout(() => counter.classList.remove("is-page-next", "is-page-previous"), 220);
      if (!animateImage || !image) return;
      const animated = [image];
      if (liveCoverEntry?.cover.isConnected) animated.push(liveCoverEntry.cover);
      animated.forEach(element => element.classList.add(direction > 0 ? "is-entering-next" : "is-entering-previous"));
      if (retainedEntry) {
        outgoingLayer.classList.add("is-gallery-leaving");
        outgoingBackdrop.classList.add("is-gallery-leaving");
      }
      const generation = committedMediaGeneration;
      animationTimer = window.setTimeout(() => {
        animated.forEach(element => element.classList.remove("is-entering-next", "is-entering-previous"));
        if (generation === committedMediaGeneration) clearGalleryTransition();
      }, 260);
    };
    const syncRequestedUi = () => {
      wrap.dataset.galleryRequestedIndex = String(requestedIndex);
      previous.disabled = images.length <= 1;
      next.disabled = images.length <= 1;
      edgePrevious.disabled = images.length <= 1;
      edgeNext.disabled = images.length <= 1;
    };
    const stopVideoProgress = () => {
      videoProgressToken += 1;
      if (videoProgressRaf) window.cancelAnimationFrame(videoProgressRaf);
      videoProgressRaf = 0;
    };
    const ownsVideoEntry = entry => Boolean(entry?.mediaType === "video" && !ghost && !disposed && wrap.isConnected
      && currentIndex === entry.index && image === entry.image);
    const updateVideoProgress = (entry) => {
      if (!ownsVideoEntry(entry)) return 0;
      const clip = entry.image;
      const duration = Math.max(0, Number(clip.duration || 0));
      const currentTime = Math.max(0, Number(clip.currentTime || 0));
      const ratio = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
      const formatted = ratio.toFixed(4);
      if (wrap.dataset.galleryVideoProgress !== formatted) {
        progressButtons[entry.index]?.style.setProperty("--short-video-gallery-media-progress", String(ratio));
        wrap.dataset.galleryVideoProgress = formatted;
      }
      return ratio;
    };
    const startVideoProgress = (entry, playToken) => {
      if (!ownsVideoEntry(entry) || playToken !== videoPlayToken || mediaTimingPaused()) return;
      stopVideoProgress();
      const token = videoProgressToken, role = roleToken;
      const tick = () => {
        if (token !== videoProgressToken || role !== roleToken || !ownsVideoEntry(entry) || mediaTimingPaused()) return;
        videoProgressRaf = 0;
        updateVideoProgress(entry);
        if (entry.image.paused || entry.image.ended) return;
        videoProgressRaf = window.requestAnimationFrame(tick);
      };
      tick();
    };
    const clearAdvance = (options = {}) => {
      videoPlayToken += 1;
      stopPausedMotionWatch?.();
      stopMotionWatch?.(options.capturePausedFrame === true);
      stopMotionWatch = null;
      window.clearTimeout(advanceTimer);
      advanceTimer = 0;
      advanceStartedAt = 0;
      if (posterMotionTimer && options.reset === false) {
        posterMotionRemainingMs = Math.max(0, posterMotionRemainingMs - (Date.now() - posterMotionStartedAt));
      }
      window.clearTimeout(posterMotionTimer);
      posterMotionTimer = 0;
      stopVideoProgress();
      if (options.detachVideo !== false && image?.tagName === "VIDEO") {
        image.onended = null;
        delete wrap.dataset.galleryVideoProgress;
      }
      if (options.reset !== false) {
        advanceRemainingMs = SHORT_VIDEO_GALLERY_ADVANCE_MS;
        posterMotionRemainingMs = SHORT_VIDEO_GALLERY_ADVANCE_MS;
        advanceEntry = null;
        completedAdvanceEntry = null;
      }
    };
    const galleryTimingPaused = () => ghost || disposed || galleryTimingPauseReasons.size > 0 || galleryUserPaused;
    const mediaTimingPaused = () => !currentReady || failedLoadIndex >= 0 || mediaTimingHeld || galleryTimingPaused();
    const advanceFromEntry = (entry) => {
      if (!entry || advanceEntry !== entry || !wrap.isConnected || mediaTimingPaused() || currentIndex !== entry.index) return;
      completedAdvanceEntry = entry;
      if (galleryClickTimer) {
        galleryTapCompletion = entry;
        return;
      }
      if (currentIndex === images.length - 1 && handleGalleryAutoNext?.(video)) return;
      if (images.length > 1) move(1, { automatic: true });
      else if (hasMotion(entry)) scheduleAdvance(entry, { animateImage: false });
    };
    const syncGalleryPlaybackState = () => {
      wrap.classList.toggle("is-gallery-timing-paused", mediaTimingPaused());
      wrap.dataset.galleryPlaybackPaused = galleryUserPaused ? "1" : "0";
      stage?.classList.toggle("is-paused", galleryUserPaused);
      const centerVisible = Boolean(galleryUserPaused && currentReady && failedLoadIndex < 0 && !ghost);
      centerPlay.classList.toggle("is-visible", centerVisible);
      centerPlay.tabIndex = centerVisible ? 0 : -1;
      centerPlay.setAttribute("aria-hidden", String(!centerVisible));
      els.workGrid?.querySelector?.(".short-video-control-bar.is-gallery")?.shortVideoSync?.();
      if (!options.onCheckpoint || !currentReady || ghost || disposed || !wrap.isConnected) return;
      const entry = imageCache.get(currentIndex);
      let motionTime = null;
      if (galleryUserPaused && hasMotion(entry)) {
        const clip = entry.image;
        const time = entry.presentedMotionTime === null
          ? clip.currentTime : entry.presentedMotionTime + GALLERY_MOTION_FRAME_SEEK_OFFSET;
        // While restoring, keep the previous frame checkpoint even though its
        // clip has yet to be decoded in this document.
        motionTime = motionTimeToRestore;
        if (motionTime === null && clip.readyState >= 2 && !clip.seeking
          && !clip.classList.contains("is-covered-by-live-poster")
          && Number.isFinite(time) && time > 0) motionTime = time;
      }
      if (checkpointIndex === currentIndex && checkpointPaused === galleryUserPaused && checkpointMotionTime === motionTime) return;
      checkpointIndex = currentIndex;
      checkpointPaused = galleryUserPaused;
      checkpointMotionTime = motionTime;
      options.onCheckpoint({
        index: currentIndex, paused: galleryUserPaused, ...(motionTime === null ? {} : { motionTime })
      });
    };
    const discardMotionRestore = () => {
      motionTimeToRestore = null;
      stopMotionRestore?.();
    };
    const restoreMotionCheckpoint = (entry) => {
      if (motionTimeToRestore === null || stopMotionRestore || !ownsVideoEntry(entry)) return;
      const clip = entry.image;
      const source = clip.getAttribute("src");
      let target = null, frameHandle = null, frameReady = false, frameTime = null, frameGrace = null;
      const ownsItem = () => stopMotionRestore === cleanup && ownsVideoEntry(entry) && requestedIndex === entry.index;
      const owns = () => ownsItem() && clip.getAttribute("src") === source;
      const cleanup = () => {
        stopMotionRestore = null;
        window.clearTimeout(deadline);
        window.clearTimeout(frameGrace);
        if (frameHandle !== null) clip.cancelVideoFrameCallback?.(frameHandle);
        clip.removeEventListener("seeked", onSeeked);
        clip.removeEventListener("error", onError);
      };
      const finish = (ready) => {
        if (stopMotionRestore !== cleanup) return;
        const owned = ownsItem();
        const sameSource = clip.getAttribute("src") === source;
        cleanup();
        if (!owned) return;
        motionTimeToRestore = null;
        if (ready && sameSource) {
          entry.presentedMotionTime = frameTime;
          updateVideoProgress(entry);
          fadeLiveCover(entry);
        } else if (sameSource && target !== null && clip.readyState >= 1) {
          try { clip.currentTime = 0; } catch {}
        }
        syncGalleryPlaybackState();
        resumeAdvance();
      };
      const positioned = () => target !== null && !clip.seeking && clip.readyState >= 2
        && Math.abs(clip.currentTime - target) < .05;
      const onSeeked = () => {
        if (!owns() || !positioned()) return;
        if (frameReady || typeof clip.requestVideoFrameCallback !== "function") finish(true);
        else if (frameGrace === null) {
          frameGrace = window.setTimeout(() => finish(positioned()), GALLERY_MOTION_FRAME_GRACE_MS);
        }
      };
      const onError = () => finish(false);
      const watchFrame = () => {
        frameHandle = clip.requestVideoFrameCallback((_, metadata) => {
          frameHandle = null;
          if (!owns()) return;
          const mediaTime = metadata?.mediaTime;
          if (Number.isFinite(mediaTime) && Math.abs(mediaTime - target) > .15) { watchFrame(); return; }
          if (Number.isFinite(mediaTime) && mediaTime >= 0) frameTime = mediaTime;
          frameReady = true;
          if (positioned()) finish(true);
        });
      };
      const deadline = window.setTimeout(() => finish(positioned()), GALLERY_MOTION_RESTORE_TIMEOUT_MS);
      stopMotionRestore = cleanup;
      const onMotionReady = (readyEntry) => {
        if (stopMotionRestore !== cleanup) return;
        if (!owns() || !readyEntry) { finish(false); return; }
        const duration = Number(clip.duration);
        if (!Number.isFinite(duration) || duration <= GALLERY_MOTION_FRAME_SEEK_OFFSET) { finish(false); return; }
        target = Math.min(motionTimeToRestore, duration - GALLERY_MOTION_FRAME_SEEK_OFFSET);
        clip.addEventListener("seeked", onSeeked);
        clip.addEventListener("error", onError);
        if (typeof clip.requestVideoFrameCallback === "function") watchFrame();
        try {
          const alreadyPositioned = positioned();
          clip.currentTime = target;
          if (alreadyPositioned) onSeeked();
        } catch {
          finish(false);
        }
      };
      if (entry.status === "ready") onMotionReady(entry);
      else entry.motionPromise.then(onMotionReady);
    };
    const recoverMotionFailure = (entry, timedOut) => {
      const initialProgress = Number(wrap.dataset.galleryVideoProgress || 0);
      const frame = snapshotMotionFrame(entry);
      clearAdvance();
      const clip = entry.image;
      entry.status = timedOut ? "timeout" : "error";
      wrap.classList.remove("is-gallery-video-item");
      if (liveCoverReady(entry) || clip.readyState >= 2) {
        if (entry.cover) {
          liveCoverEntry = entry;
          showLiveCover(entry);
        }
        if (liveCoverReady(entry)) releaseMediaSource(entry);
        else clip.pause?.();
        if (frame) {
          clearRecoveryFrame();
          recoveryFrame = frame;
          track.append(frame);
          recoveryFrameTimer = window.setTimeout(() => {
            if (recoveryFrame === frame) clearRecoveryFrame();
          }, GALLERY_MOTION_COVER_CLEANUP_MS);
        }
        scheduleAdvance(entry, { animateImage: false, initialProgress });
        return;
      }
      currentReady = false;
      clearLiveCover();
      entry.cancel();
      if (imageCache.get(entry.index) === entry) imageCache.delete(entry.index);
      showLoadError(entry.index, 0, timedOut);
      syncGalleryPlaybackState();
    };
    const startAdvance = (entry, options = {}) => {
      if (!entry || !wrap.isConnected || mediaTimingPaused() || motionTimeToRestore !== null) return;
      if (entry.mediaType === "video" && entry.status === "loading") {
        // A visible poster makes the motion optional for continued playback.
        if (liveCoverReady(entry) && !posterMotionTimer) {
          posterMotionStartedAt = Date.now();
          const timer = window.setTimeout(() => {
            if (posterMotionTimer !== timer || advanceEntry !== entry || !ownsVideoEntry(entry) || mediaTimingPaused()) return;
            posterMotionTimer = 0;
            entry.expireMotion();
          }, posterMotionRemainingMs);
          posterMotionTimer = timer;
        }
        return;
      }
      window.clearTimeout(posterMotionTimer);
      posterMotionTimer = 0;
      completedAdvanceEntry = null;
      if (hasMotion(entry)) {
        stopPausedMotionWatch?.();
        stopMotionWatch?.();
        const clip = entry.image;
        const token = ++videoPlayToken, role = roleToken;
        if (options.restartVideo !== false) {
          entry.presentedMotionTime = null;
          clip.currentTime = 0;
        }
        clip.muted = true;
        const observesVideoFrames = typeof clip.requestVideoFrameCallback === "function";
        let stopped = false, started = false, stallTimer = 0;
        let motionFrameHandle = null;
        let motionFrameRequestedAt = 0;
        let lastTime = Number(clip.currentTime), lastMotionAt = Date.now();
        const ownsPlayback = () => !stopped && token === videoPlayToken && role === roleToken
          && ownsVideoEntry(entry) && !mediaTimingPaused();
        const cancelMotionFrame = () => {
          if (motionFrameHandle !== null) clip.cancelVideoFrameCallback?.(motionFrameHandle);
          motionFrameHandle = null;
        };
        let pausedFrameTimer = null;
        const stopPausedFrame = () => {
          window.clearTimeout(pausedFrameTimer);
          cancelMotionFrame();
          if (stopPausedMotionWatch === stopPausedFrame) stopPausedMotionWatch = null;
        };
        const watchMotionFrame = () => {
          motionFrameHandle = clip.requestVideoFrameCallback((_, metadata) => {
            motionFrameHandle = null;
            const playback = ownsPlayback();
            const finalPausedFrame = stopPausedMotionWatch === stopPausedFrame && role === roleToken
              && ownsVideoEntry(entry) && galleryUserPaused && clip.paused;
            if (!playback && !finalPausedFrame) return;
            if (Number.isFinite(metadata?.mediaTime) && metadata.mediaTime >= 0) entry.presentedMotionTime = metadata.mediaTime;
            if (finalPausedFrame) {
              stopPausedFrame();
              syncGalleryPlaybackState();
              return;
            }
            updateVideoProgress(entry);
            fadeLiveCover(entry);
            watchMotionFrame();
          });
        };
        const motionStarted = () => {
          if (started || !ownsPlayback()) return;
          started = true;
          if (observesVideoFrames) {
            motionFrameRequestedAt = Date.now();
            watchMotionFrame();
          } else {
            startVideoProgress(entry, token);
            if (liveCoverEntry === entry && !liveCoverFadeTimer) clearLiveCover();
          }
        };
        const recordMotion = () => {
          const time = Number(clip.currentTime);
          if (!ownsPlayback() || !Number.isFinite(time) || Math.abs(time - lastTime) < .001) return;
          lastTime = time;
          lastMotionAt = Date.now();
          motionStarted();
          // Some media implementations advance their clock without delivering frame callbacks.
          if (observesVideoFrames) {
            updateVideoProgress(entry);
            if (liveCoverEntry === entry && lastMotionAt - motionFrameRequestedAt >= GALLERY_MOTION_FRAME_GRACE_MS) {
              fadeLiveCover(entry);
            }
          }
        };
        const handleError = () => {
          if (ownsPlayback()) recoverMotionFailure(entry, false);
        };
        const motionEnded = () => {
          if (!ownsPlayback()) return;
          stopMotionWatch?.();
          stopMotionWatch = null;
          stopVideoProgress();
          updateVideoProgress(entry);
          advanceFromEntry(entry);
        };
        const checkMotion = () => {
          if (!ownsPlayback()) return;
          if (clip.ended) {
            motionEnded();
            return;
          }
          recordMotion();
          const remaining = GALLERY_MOTION_STALL_TIMEOUT_MS - (Date.now() - lastMotionAt);
          if (remaining <= 0) recoverMotionFailure(entry, true);
          else stallTimer = window.setTimeout(checkMotion, remaining);
        };
        stopMotionWatch = (capturePausedFrame) => {
          stopped = true;
          if (capturePausedFrame && motionFrameHandle !== null && !clip.classList.contains("is-covered-by-live-poster")) {
            // A frame submitted just before pause can arrive after the media
            // clock stops. Keep only that callback for the saved still frame.
            stopPausedMotionWatch = stopPausedFrame;
            pausedFrameTimer = window.setTimeout(stopPausedFrame, GALLERY_PAUSED_FRAME_GRACE_MS);
          } else cancelMotionFrame();
          window.clearTimeout(stallTimer);
          clip.removeEventListener("timeupdate", recordMotion);
          clip.removeEventListener("playing", motionStarted);
          clip.removeEventListener("error", handleError);
          clip.onended = null;
        };
        clip.addEventListener("timeupdate", recordMotion);
        clip.addEventListener("playing", motionStarted);
        clip.addEventListener("error", handleError);
        clip.onended = motionEnded;
        stallTimer = window.setTimeout(checkMotion, GALLERY_MOTION_STALL_TIMEOUT_MS);
        try {
          Promise.resolve(clip.play?.()).then(motionStarted, handleError);
        } catch {
          handleError();
        }
        return;
      }
      advanceStartedAt = Date.now();
      const timer = window.setTimeout(() => {
        if (timer !== advanceTimer) return;
        advanceTimer = 0;
        advanceStartedAt = 0;
        advanceFromEntry(entry);
      }, Math.max(0, advanceRemainingMs));
      advanceTimer = timer;
    };
    const scheduleAdvance = (entry, { direction, animateImage = true, initialProgress = 0 } = {}) => {
      clearAdvance();
      if (!entry) return;
      advanceEntry = entry;
      syncGalleryPlaybackState();
      restartGalleryAnimations(direction, animateImage, initialProgress);
      startAdvance(entry);
    };
    const suspendAdvance = ({ capturePausedFrame = false } = {}) => {
      if (advanceTimer) {
        advanceRemainingMs = Math.max(0, advanceRemainingMs - (Date.now() - advanceStartedAt));
      }
      clearAdvance({ reset: false, detachVideo: false, capturePausedFrame });
      if (hasMotion(advanceEntry)) {
        advanceEntry.image.pause?.();
        updateVideoProgress(advanceEntry);
      }
    };
    const resumeAdvance = () => {
      if (!currentReady || advanceEntry?.index !== currentIndex) return;
      const completed = completedAdvanceEntry;
      if (completed === advanceEntry) {
        // A queued selection can take over as the drag settles.
        queueMicrotask(() => {
          if (completedAdvanceEntry === completed) advanceFromEntry(completed);
        });
      } else startAdvance(advanceEntry, { restartVideo: false });
    };
    const holdMediaTiming = () => {
      if (mediaTimingHeld) return;
      if (!galleryTimingPaused()) suspendAdvance();
      mediaTimingHeld = true;
      syncGalleryPlaybackState();
    };
    const releaseMediaTiming = () => {
      if (!mediaTimingHeld) return;
      mediaTimingHeld = false;
      syncGalleryPlaybackState();
      resumeAdvance();
    };
    const pauseAutoAdvance = (reason = "visibility", { atFeedBoundary = false, pauseSound = false } = {}) => {
      const wasPaused = mediaTimingPaused();
      if (reason === "user") {
        if (atFeedBoundary) completedAdvanceEntry = null;
        recordUserPlaybackIntent();
        galleryUserPaused = true;
      } else {
        cancelGalleryTap();
        galleryTimingPauseReasons.add(reason);
      }
      if (!wasPaused) suspendAdvance({ capturePausedFrame: reason === "user" });
      if (reason === "user") backgroundAudio?.pause?.();
      else if (pauseSound && backgroundAudio && !backgroundAudio.paused && !backgroundAudio.ended) {
        backgroundSoundAwaitingStart = true;
        backgroundSoundGeneration += 1;
        backgroundAudio.pause?.();
      }
      syncGalleryPlaybackState();
      if (reason === "user") stage?.closest?.(".short-video-browser")?.shortVideoRevealControls?.(1900);
    };
    const resumeAutoAdvance = (reason = "visibility") => {
      const wasPaused = galleryTimingPaused();
      if (reason === "user") recordUserPlaybackIntent();
      if (reason === "user") {
        galleryUserPaused = false;
        if (backgroundAudio && wasPaused) backgroundSoundAwaitingStart = true;
      } else galleryTimingPauseReasons.delete(reason);
      syncGalleryPlaybackState();
      if (!wasPaused || galleryTimingPaused()) return;
      if (backgroundAudio && (reason === "user" || backgroundSoundAwaitingStart)) playGallerySound();
      const completed = completedAdvanceEntry;
      if (completed && reason !== "user") {
        // Modal teardown releases playback before removing its overlay.
        queueMicrotask(() => {
          if (completedAdvanceEntry === completed) advanceFromEntry(completed);
        });
      } else if (completed) advanceFromEntry(completed);
      else resumeAdvance();
      if (reason === "user") stage?.closest?.(".short-video-browser")?.shortVideoRevealControls?.(1900);
    };
    const soundSource = (audio) => String(audio.getAttribute("src") || audio.currentSrc || "");
    const soundSourceGeneration = (audio) => String(audio.dataset.shortVideoSourceGeneration || "0");
    const playGallerySound = async ({ reportStatus = false } = {}) => {
      const result = (status) => reportStatus ? status : status === "playing";
      if (!backgroundAudio || !wrap.isConnected || ghost || disposed) return result("missing");
      if (galleryUserPaused) return result("paused");
      if (!hasPresentedArtwork || galleryTimingPaused()) {
        backgroundSoundAwaitingStart = true;
        return result(galleryTimingPaused() ? "paused" : "waiting");
      }
      backgroundSoundAwaitingStart = false;
      const audio = backgroundAudio;
      if (audio.error) {
        syncGallerySoundState();
        return result("failed");
      }
      const owner = {
        generation: ++backgroundSoundGeneration,
        role: roleToken,
        source: soundSource(audio),
        sourceGeneration: soundSourceGeneration(audio),
        playbackIntent: wrap.dataset.shortVideoPlaybackIntentGeneration,
        soundIntent: String(audio.dataset.shortVideoSoundIntentGeneration || "0"),
        muted: Boolean(audio.muted),
        preferenceMuted: Boolean(state.shortVideo.muted)
      };
      const ownsSound = () => owner.generation === backgroundSoundGeneration && owner.role === roleToken
        && backgroundAudio === audio && !ghost && !disposed && wrap.isConnected && audio.isConnected
        && owner.source === soundSource(audio)
        && owner.sourceGeneration === soundSourceGeneration(audio)
        && owner.playbackIntent === wrap.dataset.shortVideoPlaybackIntentGeneration
        && owner.soundIntent === String(audio.dataset.shortVideoSoundIntentGeneration || "0")
        && owner.muted === Boolean(audio.muted) && owner.preferenceMuted === Boolean(state.shortVideo.muted);
      const settlePausedSound = () => {
        if (!ownsSound()) return true;
        if (!galleryTimingPaused()) return false;
        backgroundSoundAwaitingStart = !galleryUserPaused;
        audio.pause?.();
        return true;
      };
      const interrupted = () => result(ownsSound() && galleryTimingPaused() ? "paused" : "missing");
      try {
        await audio.play?.();
        if (settlePausedSound()) return interrupted();
        delete wrap.dataset.gallerySoundError;
        syncGallerySoundState();
        return result(audio.error || audio.paused ? "failed" : "playing");
      } catch (error) {
        if (settlePausedSound()) return interrupted();
        wrap.dataset.gallerySoundError = `${String(error?.name || "PlaybackError")}: ${String(error?.message || error || "unknown")}`;
        const blocked = !audio.error && error?.name === "NotAllowedError";
        if (!blocked || audio.muted || state.shortVideo.muted) {
          syncGallerySoundState();
          return result(blocked ? "blocked" : "failed");
        }
        markPlayerSoundBlocked(stage);
        audio.muted = true;
        owner.muted = true;
        syncGallerySoundState();
        if (settlePausedSound()) return interrupted();
        let status = "blocked";
        try {
          await audio.play?.();
        } catch (mutedError) {
          if (settlePausedSound()) return interrupted();
          wrap.dataset.gallerySoundError = `${wrap.dataset.gallerySoundError}; muted retry: ${String(mutedError?.name || "PlaybackError")}: ${String(mutedError?.message || mutedError || "unknown")}`;
          if (audio.error || mutedError?.name !== "NotAllowedError") {
            clearPlayerSoundBlocked(stage);
            status = "failed";
          }
        }
        if (settlePausedSound()) return interrupted();
        syncGallerySoundState();
        return result(status);
      }
    };
    const reloadGallerySound = (audio) => {
      if (typeof audio.load !== "function") return false;
      const time = Number(audio.currentTime);
      const reload = {
        audio, role: roleToken, source: soundSource(audio), sourceGeneration: soundSourceGeneration(audio),
        expectEmptied: audio.networkState > 0,
        seekTime: Number.isFinite(time) && time > 0 ? time : 0
      };
      backgroundSoundReload = reload;
      backgroundSoundGeneration += 1;
      try {
        audio.load();
      } catch {
        backgroundSoundReload = null;
        return false;
      }
      if (reload.seekTime) {
        try {
          // With no metadata yet this sets the new resource's default start position.
          audio.currentTime = reload.seekTime;
        } catch {
          reload.seekTime = 0;
        }
      }
      return true;
    };
    const restoreGallerySound = async () => {
      if (!backgroundAudio || ghost || disposed || !wrap.isConnected) return "missing";
      const audio = backgroundAudio;
      state.shortVideo.muted = false;
      writeMutedPreference(false);
      audio.muted = false;
      audio.volume = currentShortVideoVolume();
      clearPlayerSoundBlocked(stage);
      const reloaded = !audio.error || reloadGallerySound(audio);
      syncGallerySoundState();
      if (!reloaded) return "failed";
      if (galleryTimingPaused() || !hasPresentedArtwork) backgroundSoundAwaitingStart = true;
      return playGallerySound({ reportStatus: true });
    };
    const toggleGalleryPlayback = () => {
      if (galleryUserPaused) resumeAutoAdvance("user");
      else pauseAutoAdvance("user");
      return galleryUserPaused;
    };
    centerPlay.addEventListener("pointerdown", (event) => event.stopPropagation());
    centerPlay.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!galleryUserPaused) return;
      resumeAutoAdvance("user");
      stage?.focus?.({ preventScroll: true });
    });
    centerPlay.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    const commitImage = (entry, direction = 0, commitOptions = {}) => {
      const nextImage = entry.image;
      if (entry.index !== initialIndex) discardMotionRestore();
      const outgoingEntry = imageCache.get(currentIndex);
      const retainOutgoing = direction && commitOptions.animate !== false && currentReady && !ghost
        && outgoingEntry && outgoingEntry !== entry && !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      const reversing = retainOutgoing && retainedEntry === entry;
      // Keep the blend at its current level when swapping the two frames back.
      const reversingOpacity = (layer) => reversing ? 1 - (Number(window.getComputedStyle?.(layer)?.opacity) || 0) : 1;
      const frameOpacity = reversingOpacity(outgoingLayer), backdropOpacity = reversingOpacity(outgoingBackdrop);
      const previousFrame = liveCoverEntry?.cover.isConnected && !liveCoverFadeTimer ? liveCoverEntry.cover : image;
      const generation = ++committedMediaGeneration;
      clearGalleryTransition(entry);
      cancelDragFrame();
      window.clearTimeout(dragSettleTimer);
      dragSettleTimer = 0;
      dragSettleToken += 1;
      clearAdvance();
      clearLiveCover();
      clearRecoveryFrame();
      if (image && image !== nextImage) {
        image.onended = null;
        image.pause?.();
      }
      if (retainOutgoing && previousFrame) {
        retainedEntry = outgoingEntry;
        previousFrame.className = "short-video-gallery-outgoing-frame";
        outgoingLayer.style.setProperty("--short-video-gallery-outgoing-x", `${dragVisualX}px`);
        outgoingLayer.style.setProperty("--short-video-gallery-clip-inset", dragFit ? dragClipInset(dragFit.current) : "0%");
        outgoingLayer.style.setProperty("--short-video-gallery-fade-from", String(frameOpacity));
        outgoingBackdrop.style.setProperty("--short-video-gallery-fade-from", String(backdropOpacity));
        outgoingLayer.append(previousFrame);
        setGalleryBackdrop(outgoingBackdrop, currentIndex);
        stage?.append(outgoingBackdrop);
      }
      nextImage.className = "short-video-gallery-image";
      nextImage.removeAttribute("aria-hidden");
      if (entry.mediaType === "image") {
        nextImage.alt = `${video.title || "图文作品"}，第 ${entry.index + 1} 张，共 ${images.length} 张`;
      }
      track.replaceChildren(nextImage);
      image = nextImage;
      if (outgoingEntry !== entry && outgoingEntry !== retainedEntry && outgoingEntry?.mediaType === "video" && !hasMotion(outgoingEntry)) releaseEntry(outgoingEntry);
      dragActive = false;
      dragDirection = 0;
      dragDeltaX = 0;
      dragPreviewEntry = null;
      dragPreviewElement = null;
      dragPreviewToken += 1;
      mediaTimingHeld = false;
      wrap.classList.remove("is-gallery-dragging", "is-gallery-settling");
      resetDragPosition();
      currentIndex = entry.index;
      requestedIndex = entry.index;
      currentReady = true;
      const firstArtwork = !hasPresentedArtwork;
      hasPresentedArtwork = true;
      if (entry.mediaType === "video") {
        entry.presentedMotionTime = null;
        if (galleryTimingPaused() && nextImage.currentTime) nextImage.currentTime = 0;
        if (entry.cover) {
          liveCoverEntry = entry;
          showLiveCover(entry);
        }
      }
      syncCommittedUi();
      clearDragBackdrop();
      syncRequestedUi();
      hideLoadStatus();
      const updateOrientation = () => applyVideoOrientation(
        stage?.closest?.(".short-video-reel-panel"),
        stage,
        nextImage.videoWidth || nextImage.naturalWidth || entry.cover?.naturalWidth,
        nextImage.videoHeight || nextImage.naturalHeight || entry.cover?.naturalHeight
      );
      updateOrientation();
      entry.start();
      if (ghost) trimImageCache(new Set([currentIndex]));
      else preloadAround(currentIndex, direction);
      scheduleAdvance(entry, { direction, animateImage: Boolean(retainedEntry) });
      if (firstArtwork && backgroundSoundAwaitingStart) {
        playGallerySound();
        syncGallerySoundState();
      }
      if (entry.mediaType === "video" && entry.status === "loading") {
        entry.motionPromise.then(() => {
          if (disposed || !wrap.isConnected || generation !== committedMediaGeneration || image !== nextImage) return;
          // A failed motion request leaves the decoded poster as a normal still.
          wrap.classList.toggle("is-gallery-video-item", hasMotion(entry));
          updateOrientation();
          resumeAdvance();
        });
      }
      restoreMotionCheckpoint(entry);
      if (!direction) maybeShowGalleryGestureHint();
    };
    const selectionBaseIndex = () => queuedSelection?.index ?? dragSettleIndex ?? requestedIndex;
    const show = (index, direction = 0) => {
      if (!images.length) return;
      if (dragActive) return false;
      const nextIndex = Math.max(0, Math.min(images.length - 1, Number(index) || 0));
      const resolvedDirection = direction || Math.sign(nextIndex - selectionBaseIndex()) || Math.sign(nextIndex - currentIndex);
      if (dragSettleIndex !== null) {
        queuedSelection = { index: nextIndex, direction: resolvedDirection };
        return true;
      }
      if (nextIndex !== initialIndex) discardMotionRestore();
      requestedIndex = nextIndex;
      syncRequestedUi();
      const token = ++requestToken;
      if (nextIndex === currentIndex && currentReady) {
        const dismissingFailure = failedLoadIndex >= 0;
        if (dragVisualX) resetDragPosition();
        hideLoadStatus();
        if (dismissingFailure) {
          mediaTimingHeld = false;
          scheduleAdvance(imageCache.get(currentIndex));
        } else releaseMediaTiming();
        if (!ghost) preloadAround(currentIndex, resolvedDirection);
        return true;
      }
      const entry = loadImage(nextIndex);
      if (canPresent(entry)) {
        commitImage(entry, resolvedDirection);
        return true;
      }
      holdMediaTiming();
      showLoadStatus(nextIndex);
      if (ghost) trimImageCache(new Set([nextIndex]));
      else preloadAround(nextIndex, resolvedDirection);
      entry.promise.then((readyEntry) => {
        if (token !== requestToken || requestedIndex !== nextIndex || !wrap.isConnected) return;
        if (!readyEntry) {
          showLoadError(nextIndex, resolvedDirection, entry.status === "timeout" || entry.coverStatus === "timeout");
          releaseMediaTiming();
          return;
        }
        commitImage(readyEntry, resolvedDirection);
      });
      return true;
    };
    const consumeRepeatedLoadActionTap = (event) => {
      if (!lastLoadActionTap || !(event.detail > 0)) return false;
      const elapsed = event.timeStamp - lastLoadActionTap.timeStamp;
      const distance = Math.hypot(event.clientX - lastLoadActionTap.x, event.clientY - lastLoadActionTap.y);
      if (!(elapsed >= 0 && elapsed <= SHORT_VIDEO_DOUBLE_TAP_WINDOW_MS && distance <= GALLERY_LOAD_ACTION_TAP_RADIUS_PX)) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    };
    const bindLoadAction = (button, targetIndex) => {
      button.addEventListener("pointerdown", (event) => event.stopPropagation());
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (failedLoadIndex < 0 || button.hidden) return;
        recordUserPlaybackIntent();
        if (show(targetIndex(), failedLoadDirection)) {
          // The next click can hit the canvas once the action hides its button.
          lastLoadActionTap = event.detail > 0 ? { x: event.clientX, y: event.clientY, timeStamp: event.timeStamp } : null;
          stage?.focus?.({ preventScroll: true });
        }
      });
      button.addEventListener("dblclick", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
    };
    bindLoadAction(loadRetry, () => failedLoadIndex);
    bindLoadAction(loadSkip, skipFailedLoadIndex);
    const clearDragBackdrop = () => {
      dragBackdrop.classList.remove("is-gallery-settling");
      dragBackdrop.remove();
    };
    const clearDragFit = () => {
      dragPreviewAnchor = null;
      if (!dragFit) return;
      dragFit = null;
      track.style.removeProperty("--short-video-gallery-page-span");
      viewport.style.removeProperty("--short-video-gallery-clip-inset");
    };
    const resetDragPosition = () => {
      clearDragFit();
      dragVisualX = 0;
      dragAppliedPointerDistance = 0;
      track.style.setProperty("--short-video-gallery-drag-x", "0px");
      wrap.dataset.galleryDragX = "0";
      delete wrap.dataset.galleryDragTarget;
    };
    const measureDragFit = (width, height) => {
      if (!dragDirection || !height) return;
      if (dragFit?.width === width && dragFit.height === height && dragFit.preview === dragPreviewElement) return;
      const currentMedia = liveCoverEntry?.cover.isConnected && !liveCoverFadeTimer ? liveCoverEntry.cover : image;
      const style = window.getComputedStyle?.(currentMedia);
      const padding = (parseFloat(style?.paddingLeft) || 0) + (parseFloat(style?.paddingRight) || 0);
      const artworkWidth = (media) => {
        const naturalWidth = media?.videoWidth || media?.naturalWidth;
        const naturalHeight = media?.videoHeight || media?.naturalHeight;
        if (!naturalWidth || !naturalHeight) return 0;
        return Math.max(0, Math.min(width - padding, height * naturalWidth / naturalHeight));
      };
      const current = artworkWidth(currentMedia);
      if (!current) return;
      const next = artworkWidth(dragPreviewElement) || current;
      // Center each whole image at its endpoint and leave a small seam between them.
      const span = Math.min(width, (current + next) / 2 + 16);
      dragFit = { width, height, current, next, span, preview: dragPreviewElement };
      track.style.setProperty("--short-video-gallery-page-span", `${span}px`);
    };
    const dragClipInset = visibleWidth => `${Math.max(0, (dragFit.width - visibleWidth - 1) / (2 * dragFit.width)) * 100}%`;
    const syncDragProgress = (fraction) => {
      if (dragFit) {
        const { current, next } = dragFit;
        const visibleWidth = current + (next - current) * fraction;
        viewport.style.setProperty("--short-video-gallery-clip-inset", dragClipInset(visibleWidth));
      }
      if (dragBackdrop.isConnected) dragBackdrop.style.setProperty("--short-video-gallery-drag-opacity", String(fraction));
    };
    const clearDragPreview = () => {
      clearDragBackdrop();
      clearDragFit();
      dragPreviewIsCold = false;
      if (dragPreviewElement) {
        dragPreviewElement.classList.remove("is-drag-preview", "is-next", "is-previous");
        dragPreviewElement.remove();
      }
      dragPreviewEntry = null;
      dragPreviewElement = null;
    };
    const prepareDragPreview = (direction) => {
      const token = ++dragPreviewToken;
      clearDragPreview();
      dragDirection = direction;
      const targetIndex = resolveGalleryIndex(currentIndex + direction);
      wrap.dataset.galleryDragTarget = String(targetIndex);
      const entry = loadImage(targetIndex, { deferMotion: true });
      trimImageCache(new Set([currentIndex, targetIndex]));
      const attach = (readyEntry) => {
        if (!readyEntry || ghost || disposed || !wrap.isConnected || !dragActive
          || token !== dragPreviewToken || dragDirection !== direction) return false;
        if (readyEntry.index !== resolveGalleryIndex(currentIndex + direction)) return false;
        const useCover = liveCoverReady(readyEntry);
        const previewImage = useCover ? readyEntry.cover : readyEntry.image;
        previewImage.setAttribute("aria-hidden", "true");
        previewImage.className = `short-video-gallery-image${useCover ? " is-gallery-live-cover" : ""} is-drag-preview ${direction > 0 ? "is-next" : "is-previous"}`;
        dragPreviewEntry = readyEntry;
        dragPreviewElement = previewImage;
        track.append(previewImage);
        setGalleryBackdrop(dragBackdrop, readyEntry.index);
        stage?.append(dragBackdrop);
        syncDragProgress(Math.min(1, Math.abs(dragVisualX) / (dragFit?.span || dragWidth)));
        return true;
      };
      dragPreviewIsCold = !canPresent(entry);
      if (!dragPreviewIsCold) attach(entry);
      else entry.promise.then(readyEntry => {
        if (!attach(readyEntry)) return;
        dragPreviewIsCold = false;
        dragPreviewAnchor = { pointer: dragAppliedPointerDistance, visual: Math.abs(dragVisualX) };
        updateDrag(dragDeltaX);
      });
    };
    const cancelDragFrame = () => {
      if (dragFrame) window.cancelAnimationFrame(dragFrame);
      dragFrame = 0;
      dragFrameToken += 1;
    };
    const resetDragSession = () => {
      cancelDragFrame();
      window.clearTimeout(dragSettleTimer);
      dragSettleTimer = 0;
      dragSettleToken += 1;
      dragSettleIndex = null;
      queuedSelection = null;
      deferredDrag = null;
      dragPreviewToken += 1;
      clearDragPreview();
      dragActive = false;
      dragDirection = 0;
      dragDeltaX = 0;
      wrap.classList.remove("is-gallery-dragging", "is-gallery-settling");
      resetDragPosition();
    };
    const startDrag = () => {
      if (ghost || disposed || !wrap.isConnected || images.length <= 1 || !currentReady || dragActive) return false;
      if (dragSettleIndex !== null) {
        deferredDrag = { deltaX: 0 };
        return true;
      }
      deferredDrag = null;
      clearGalleryTransition();
      recordUserPlaybackIntent();
      window.clearTimeout(dragSettleTimer);
      holdMediaTiming();
      requestToken += 1;
      requestedIndex = currentIndex;
      syncRequestedUi();
      if (failedLoadIndex < 0) hideLoadStatus();
      else if (wrap.classList.contains("is-image-loading")) showLoadError(failedLoadIndex, failedLoadDirection, failedLoadTimedOut);
      clearDragPreview();
      dragActive = true;
      dragDirection = 0;
      dragDeltaX = 0;
      image?.classList.remove("is-entering-next", "is-entering-previous");
      liveCoverEntry?.cover.classList.remove("is-entering-next", "is-entering-previous");
      wrap.classList.add("is-gallery-dragging");
      resetDragPosition();
      return true;
    };
    const applyDrag = (rawDelta, width, releasing = false) => {
      const direction = rawDelta < 0 ? 1 : (rawDelta > 0 ? -1 : 0);
      const height = track.clientHeight;
      const directionChanged = direction && direction !== dragDirection;
      dragWidth = width;
      if (directionChanged) prepareDragPreview(direction);
      measureDragFit(width, height);
      if (releasing && directionChanged && dragFit) {
        // A flick can release before its first update frame; establish the initial crop first.
        syncDragProgress(0);
        viewport.getBoundingClientRect();
      }
      const span = dragFit?.span || width;
      const pointerSpan = dragFit ? Math.max(span, 2 * galleryDragCommitDistance(width)) : width;
      const pointerDistance = Math.abs(rawDelta);
      const pointerScale = span / pointerSpan;
      let visualDistance = pointerDistance * pointerScale;
      if (dragPreviewIsCold) {
        visualDistance = Math.min(pointerDistance * .28, (dragFit?.current || width) * .32);
      } else if (dragPreviewAnchor) {
        // Keep the painted position on decode, then resume normal tracking from that point.
        const { pointer, visual } = dragPreviewAnchor;
        visualDistance = pointerDistance < pointer
          ? visual * (pointerDistance / pointer)
          : visual + (pointerDistance - pointer) * pointerScale;
      }
      const fraction = Math.min(visualDistance / span, dragFit ? 1 : 1.06);
      dragAppliedPointerDistance = pointerDistance;
      dragVisualX = Math.sign(rawDelta) * fraction * span;
      syncDragProgress(Math.min(1, fraction));
      track.style.setProperty("--short-video-gallery-drag-x", `${dragVisualX}px`);
      wrap.dataset.galleryDragX = String(Math.round(dragVisualX));
    };
    const flushDrag = (deltaX = dragDeltaX) => {
      cancelDragFrame();
      if (!dragActive || ghost || disposed || !wrap.isConnected) return 0;
      dragDeltaX = Number(deltaX || 0);
      const width = Math.max(1, wrap.clientWidth || stage?.clientWidth || 1);
      applyDrag(dragDeltaX, width, true);
      return width;
    };
    const updateDrag = (deltaX) => {
      if (deferredDrag) {
        if (dragSettleIndex !== null) {
          deferredDrag.deltaX = Number(deltaX || 0);
          return true;
        }
        if (!startDrag()) return false;
      }
      if (!dragActive || ghost || disposed || !wrap.isConnected) return false;
      dragDeltaX = Number(deltaX || 0);
      if (dragFrame) return true;
      const token = ++dragFrameToken, role = roleToken, currentImage = image;
      const handle = window.requestAnimationFrame(() => {
        if (dragFrame !== handle || token !== dragFrameToken || role !== roleToken || image !== currentImage) return;
        dragFrame = 0;
        if (!dragActive || ghost || disposed || !wrap.isConnected) return;
        const width = Math.max(1, wrap.clientWidth || stage?.clientWidth || 1);
        applyDrag(dragDeltaX, width);
      });
      dragFrame = handle;
      return true;
    };
    const settleDrag = (targetX, callback, durationMs = 230, landingIndex = currentIndex) => {
      cancelDragFrame();
      dragActive = false;
      dragSettleIndex = landingIndex;
      wrap.classList.remove("is-gallery-dragging");
      wrap.classList.add("is-gallery-settling");
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      const settleDuration = reducedMotion ? 20 : Math.max(120, Math.min(280, Math.round(Number(durationMs) || 230)));
      wrap.style.setProperty("--short-video-gallery-settle-duration", `${settleDuration}ms`);
      wrap.dataset.gallerySettleDuration = String(settleDuration);
      if (dragBackdrop.isConnected) {
        dragBackdrop.style.setProperty("--short-video-gallery-settle-duration", `${settleDuration}ms`);
        dragBackdrop.classList.add("is-gallery-settling");
      }
      syncDragProgress(targetX ? 1 : 0);
      dragVisualX = Number(targetX || 0);
      track.style.setProperty("--short-video-gallery-drag-x", `${dragVisualX}px`);
      wrap.dataset.galleryDragX = String(Math.round(dragVisualX));
      window.clearTimeout(dragSettleTimer);
      const token = ++dragSettleToken, role = roleToken, currentImage = image, index = currentIndex;
      dragSettleTimer = window.setTimeout(() => {
        if (token !== dragSettleToken || role !== roleToken || image !== currentImage || currentIndex !== index
          || ghost || disposed || !wrap.isConnected) return;
        dragSettleTimer = 0;
        dragSettleIndex = null;
        const selection = queuedSelection;
        queuedSelection = null;
        wrap.classList.remove("is-gallery-settling");
        callback?.();
        if (role !== roleToken || ghost || disposed || !wrap.isConnected) return;
        if (token === dragSettleToken) resetDragPosition();
        if (selection) show(selection.index, selection.direction);
      }, settleDuration + 10);
    };
    const resolveDragRelease = (rawDelta, velocityX, width, fallbackDirection = 0) => {
      const velocity = Math.max(-2.4, Math.min(2.4, Number(velocityX || 0)));
      const projectedDelta = rawDelta + velocity * 180;
      const direction = -Math.sign(rawDelta || velocity) || fallbackDirection;
      const distanceReady = Math.abs(rawDelta) >= galleryDragCommitDistance(width);
      const projectedReady = Math.abs(projectedDelta) >= Math.min(96, width * .18)
        && Math.sign(projectedDelta) === Math.sign(rawDelta || projectedDelta);
      const velocityReady = Math.abs(velocity) >= .45
        && Math.sign(velocity) === Math.sign(rawDelta)
        && Math.abs(rawDelta) >= 18;
      const shouldCommit = Boolean(direction && images.length > 1 && (distanceReady || projectedReady || velocityReady));
      return { direction, velocity, shouldCommit };
    };
    const endDrag = (deltaX, velocityX = 0) => {
      if (ghost || disposed || !wrap.isConnected || (!dragActive && !deferredDrag)) return false;
      if (deferredDrag) {
        const rawDelta = Number(deltaX ?? deferredDrag.deltaX);
        deferredDrag = null;
        const width = Math.max(1, wrap.clientWidth || stage?.clientWidth || 1);
        const { direction, shouldCommit } = resolveDragRelease(rawDelta, velocityX, width);
        if (shouldCommit) move(direction);
        return true;
      }
      const rawDelta = deltaX == null ? dragDeltaX : Number(deltaX || 0);
      const width = flushDrag(rawDelta);
      const { direction, velocity, shouldCommit } = resolveDragRelease(rawDelta, velocityX, width, dragDirection);
      const targetIndex = resolveGalleryIndex(currentIndex + direction);
      const readyEntry = dragPreviewEntry?.index === targetIndex && canPresent(dragPreviewEntry)
        ? dragPreviewEntry
        : null;
      if (shouldCommit && readyEntry) {
        const span = dragFit?.span || width;
        const settleX = direction > 0 ? -span : span;
        const remainingRatio = Math.min(1, Math.abs(settleX - dragVisualX) / span);
        const settleDuration = 220 + remainingRatio * 42 - Math.min(92, Math.abs(velocity) * 58);
        settleDrag(settleX, () => commitImage(readyEntry, direction, { animate: false }), settleDuration, targetIndex);
        return true;
      }
      if (shouldCommit) {
        dragActive = false;
        wrap.classList.remove("is-gallery-dragging");
        delete wrap.dataset.galleryDragTarget;
        return show(targetIndex, direction);
      }
      const reboundDuration = 148 + Math.min(72, Math.abs(rawDelta) / width * 90) - Math.min(28, Math.abs(velocity) * 18);
      settleDrag(0, () => {
        clearDragPreview();
        dragDirection = 0;
        releaseMediaTiming();
      }, reboundDuration);
      return true;
    };
    const cancelDrag = () => {
      if (deferredDrag) {
        deferredDrag = null;
        return true;
      }
      if (!dragActive || ghost || disposed || !wrap.isConnected) return false;
      flushDrag();
      settleDrag(0, () => {
        clearDragPreview();
        dragDirection = 0;
        releaseMediaTiming();
      });
      return true;
    };
    const move = (delta, options = {}) => {
      const direction = Math.sign(Number(delta) || 0);
      if (!direction) return false;
      if (!options.automatic) recordUserPlaybackIntent();
      const nextIndex = resolveGalleryIndex(selectionBaseIndex() + direction);
      return Boolean(show(nextIndex, direction));
    };
    wrap.shortVideoGalleryMove = move;
    wrap.shortVideoGalleryDragStart = startDrag;
    wrap.shortVideoGalleryDragMove = updateDrag;
    wrap.shortVideoGalleryDragEnd = endDrag;
    wrap.shortVideoGalleryDragCancel = cancelDrag;
    wrap.shortVideoGalleryPause = pauseAutoAdvance;
    wrap.shortVideoGalleryResume = resumeAutoAdvance;
    wrap.shortVideoGalleryTogglePlayback = toggleGalleryPlayback;
    wrap.shortVideoGalleryIsPaused = () => galleryUserPaused;
    wrap.shortVideoGallerySuspendTapForNavigation = () => {
      if (!galleryClickTimer || ghost || disposed || !wrap.isConnected) return null;
      const completion = galleryTapCompletion;
      const role = roleToken;
      const intent = wrap.dataset.shortVideoPlaybackIntentGeneration;
      const reason = {};
      pauseAutoAdvance(reason);
      return () => {
        if (!galleryTimingPauseReasons.has(reason)) return;
        // A failed switch keeps the old gallery usable without auto-opening
        // another work from the completion that the switch superseded.
        if (completion && completion === completedAdvanceEntry && role === roleToken
          && intent === wrap.dataset.shortVideoPlaybackIntentGeneration && !galleryUserPaused) {
          scheduleAdvance(completion, { animateImage: false });
        }
        resumeAutoAdvance(reason);
      };
    };
    wrap.shortVideoGalleryAutoNextChanged = () => advanceFromEntry(completedAdvanceEntry);
    wrap.shortVideoGalleryPlaySound = playGallerySound;
    wrap.shortVideoGalleryRestoreSound = restoreGallerySound;
    const selectProgressItem = (index, direction) => {
      dismissGalleryGestureHint();
      recordUserPlaybackIntent();
      show(index, direction);
    };
    if (pageSelect) {
      pageSelect.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        dismissGalleryGestureHint();
      });
      for (const eventName of ["click", "dblclick"]) {
        pageSelect.addEventListener(eventName, (event) => event.stopPropagation());
      }
      pageSelect.addEventListener("change", () => {
        const index = pageSelect.selectedIndex;
        pageSelect.value = String(currentIndex);
        if (index >= 0 && index < images.length) selectProgressItem(index);
      });
    }
    for (const eventName of ["pointerdown", "click", "dblclick"]) {
      progress.addEventListener(eventName, (event) => event.stopPropagation());
    }
    let previewedProgressButton = null;
    const hideProgressPreview = () => {
      if (!previewedProgressButton) return;
      previewedProgressButton = null;
      progressPreview.classList.remove("is-visible");
    };
    if (progressPreview) {
      const showProgressPreview = (button) => {
        if (button === previewedProgressButton || ghost || disposed) return;
        const index = progressButtons.indexOf(button);
        if (index < 0) return;
        previewedProgressButton = button;
        progressPreview.textContent = `${index + 1} / ${images.length}`;
        progressPreview.style.setProperty("--short-video-gallery-seek-position", `${(index + .5) * 100 / images.length}%`);
        progressPreview.classList.add("is-visible");
      };
      // A layout change can fire pointerover beneath a stationary cursor after keyboard navigation.
      progress.addEventListener("pointermove", (event) => {
        if (event.pointerType === "mouse") showProgressPreview(event.target);
      });
      progress.addEventListener("pointerleave", (event) => {
        if (event.pointerType !== "mouse") return;
        const focused = document.activeElement;
        if (progress.contains(focused) && focused.matches(":focus-visible")) showProgressPreview(focused);
        else hideProgressPreview();
      });
      wrap.addEventListener("pointerdown", (event) => {
        if (event.pointerType === "touch") hideProgressPreview();
      }, { capture: true, passive: true });
      progress.addEventListener("focusin", (event) => {
        if (event.target.matches(":focus-visible")) showProgressPreview(event.target);
      });
    }
    progress.addEventListener("focusout", (event) => {
      if (progress.contains(event.relatedTarget)) return;
      hideProgressPreview();
      setProgressTabStop(currentIndex);
    });
    progressButtons.forEach((button, index) => {
      button.addEventListener("focus", () => setProgressTabStop(index));
      button.addEventListener("keydown", (event) => {
        if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
        const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        let targetIndex;
        if (direction) targetIndex = resolveGalleryIndex(index + direction);
        else if (event.key === "Home") targetIndex = 0;
        else if (event.key === "End") targetIndex = images.length - 1;
        else return;
        event.preventDefault();
        progressButtons[targetIndex]?.focus({ preventScroll: true });
        selectProgressItem(targetIndex, direction);
      });
      button.addEventListener("click", (event) => {
        event.preventDefault();
        selectProgressItem(index);
      });
    });
    const stopAndMove = (delta) => (event) => {
      event.preventDefault();
      event.stopPropagation();
      dismissGalleryGestureHint();
      move(delta);
    };
    previous.addEventListener("click", stopAndMove(-1));
    next.addEventListener("click", stopAndMove(1));
    edgePrevious.addEventListener("click", stopAndMove(-1));
    edgeNext.addEventListener("click", stopAndMove(1));
    previous.addEventListener("pointerdown", (event) => event.stopPropagation());
    next.addEventListener("pointerdown", (event) => event.stopPropagation());
    edgePrevious.addEventListener("pointerdown", (event) => event.stopPropagation());
    edgeNext.addEventListener("pointerdown", (event) => event.stopPropagation());
    {
      wrap.addEventListener("pointerdown", dismissGalleryGestureHint, { passive: true });
      stage?.addEventListener("dblclick", (event) => {
        if (ghost || disposed || isShortVideoKeyboardControl(event.target)) return;
        if (consumeRepeatedLoadActionTap(event)) return;
        const completion = cancelGalleryTap();
        if (isShortVideoGestureClickBlocked(stage)) {
          event.preventDefault();
          event.stopPropagation();
          advanceFromEntry(completion);
          return;
        }
        toggleShortVideoAction(state.shortVideo?.current, "like", options.railGetter?.(), { forceActive: true, silent: true });
        showHeartBurst(stage, event);
        advanceFromEntry(completion);
      });
      wrap.addEventListener("click", (event) => {
        if (ghost || disposed) return;
        if (isShortVideoKeyboardControl(event.target)) return;
        if (consumeRepeatedLoadActionTap(event)) return;
        if (isShortVideoGestureClickBlocked(wrap)) return;
        if (stage?.classList.contains("is-sound-blocked") && backgroundAudio) {
          const completion = cancelGalleryTap();
          const soundRole = roleToken;
          restoreGallerySound().then((result) => {
            if (ghost || disposed || !wrap.isConnected || soundRole !== roleToken) return;
            if (result === "playing") showBrowserToast("图集音乐已开启");
            else if (result === "paused") showBrowserToast("图集音乐已开启，继续播放图集后生效");
            else if (result === "blocked") showBrowserToast("浏览器仍在阻止音乐播放，请再次点击声音按钮");
            else if (result === "failed") showBrowserToast("图集音乐加载失败，请点击声音按钮重试");
          });
          advanceFromEntry(completion);
          return;
        }
        const completion = cancelGalleryTap();
        const tapRole = roleToken;
        const timer = window.setTimeout(() => {
          if (galleryClickTimer !== timer) return;
          cancelGalleryTap();
          if (ghost || disposed || !wrap.isConnected || tapRole !== roleToken) return;
          toggleGalleryPlayback();
        }, SHORT_VIDEO_DOUBLE_TAP_WINDOW_MS);
        galleryClickTimer = timer;
        if (completion) galleryTapCompletion = completion;
        else if (completedAdvanceEntry && requestedIndex === currentIndex) {
          // Pause/like arbitration also owns the boundary while a neighbor is being prepared.
          galleryTapCompletion = completedAdvanceEntry;
          onGalleryUserPlaybackIntent?.(wrap);
        }
      });
    }
    const initialEntry = loadImage(initialIndex);
    image = initialEntry.image;
    track.append(image);
    wrap.append(viewport, outgoingLayer);
    if (!singleLivePhoto) {
      if (pageSelect) pager.append(previous, pageNumber, next);
      else pager.append(counter);
      wrap.append(progress, pager);
      if (progressPreview) wrap.append(progressPreview);
    }
    if (!singleLivePhoto && images.length > 1) wrap.append(edgePrevious, edgeNext);
    wrap.append(centerPlay, loadStatus, gestureHint);
    const attachLocalBackgroundSound = (sound = video.sound) => {
      const localSoundUrl = !ghost && !disposed && sound?.localAvailable ? String(sound.previewUrl || "").trim() : "";
      if (!localSoundUrl || backgroundAudio) return false;
      const audio = document.createElement("audio");
      audio.className = "short-video-player short-video-gallery-audio";
      audio.src = localSoundUrl;
      audio.dataset.streamUrl = localSoundUrl;
      audio.loop = true;
      audio.autoplay = false;
      audio.preload = "auto";
      audio.muted = Boolean(state.shortVideo.muted);
      audio.volume = currentShortVideoVolume();
      backgroundAudio = audio;
      backgroundSoundGeneration += 1;
      backgroundSoundAwaitingStart = true;
      window.clearTimeout(localSoundPollTimer);
      localSoundPollTimer = 0;
      video.sound = sound;
      if (state.shortVideo?.current?.id === video.id) state.shortVideo.current.sound = sound;
      wrap.append(audio);
      syncGallerySoundState = () => {
        if (ghost || disposed || !wrap.isConnected || backgroundAudio !== audio) return;
        const failed = Boolean(audio.error);
        const playing = !failed && !audio.paused && !audio.ended;
        const muted = Boolean(audio.muted || audio.volume <= 0);
        if (failed && stage?.classList.contains("is-sound-blocked")) clearPlayerSoundBlocked(stage);
        const blocked = !failed && Boolean(stage?.classList.contains("is-sound-blocked"));
        const soundState = failed ? "error" : (blocked ? "blocked" : (playing ? "playing" : (hasPresentedArtwork ? "paused" : "waiting")));
        const audible = Boolean(playing && !muted && !blocked);
        wrap.dataset.gallerySoundState = soundState;
        wrap.dataset.gallerySoundMuted = muted ? "1" : "0";
        const railSound = options.railGetter?.()?.querySelector?.(".short-video-rail-button.is-listen");
        railSound?.classList.toggle("is-playing", audible);
        railSound?.classList.toggle("is-muted", muted);
        railSound?.classList.toggle("is-blocked", blocked);
        els.workGrid?.querySelector?.(".short-video-control-bar.is-gallery")?.shortVideoSync?.();
      };
      audio.addEventListener("play", syncGallerySoundState);
      audio.addEventListener("pause", syncGallerySoundState);
      audio.addEventListener("ended", syncGallerySoundState);
      audio.addEventListener("volumechange", syncGallerySoundState);
      const finishSoundReload = () => {
        if (backgroundSoundReload?.audio === audio) backgroundSoundReload = null;
        syncGallerySoundState();
      };
      audio.addEventListener("playing", finishSoundReload);
      audio.addEventListener("error", finishSoundReload);
      const invalidateSoundRequest = (event) => {
        const reload = backgroundSoundReload;
        if (reload?.audio === audio && reload.role === roleToken
          && reload.source === soundSource(audio) && reload.sourceGeneration === soundSourceGeneration(audio)) {
          if (event.type === "emptied" && reload.expectEmptied) {
            reload.expectEmptied = false;
            return;
          }
          if (event.type === "seeking" && reload.seekTime > 0 && Math.abs(audio.currentTime - reload.seekTime) < .05) {
            reload.seekTime = 0;
            return;
          }
        }
        backgroundSoundReload = null;
        backgroundSoundGeneration += 1;
      };
      audio.addEventListener("seeking", invalidateSoundRequest);
      audio.addEventListener("emptied", invalidateSoundRequest);
      els.workGrid?.querySelector?.(".short-video-control-bar.is-gallery")?.shortVideoEnableGallerySound?.(sound);
      const attachmentRole = roleToken, attachmentGeneration = backgroundSoundGeneration;
      window.requestAnimationFrame(() => {
        if (attachmentRole !== roleToken || attachmentGeneration !== backgroundSoundGeneration
          || backgroundAudio !== audio || ghost || disposed || !wrap.isConnected) return;
        if (galleryTimingPaused()) {
          syncGallerySoundState();
          return;
        }
        playGallerySound();
        syncGallerySoundState();
      });
      return true;
    };
    wrap.shortVideoGalleryUpdateMetadata = (next) => {
      if (ghost || disposed || !wrap.isConnected || String(next?.id || "") !== String(video.id || "")) return false;
      if (backgroundAudio) return true;
      return attachLocalBackgroundSound(next.sound);
    };
    const refreshLocalBackgroundSound = async () => {
      if (backgroundAudio) return true;
      if (!video.sound?.previewUrl || localSoundPollAttempts >= 48) return false;
      localSoundPollAttempts += 1;
      const params = new URLSearchParams({
        source: "all",
        neighbors: "1",
        metadata: "1",
        refresh: String(Date.now())
      });
      const data = await api(`${shortVideoDetailApiPath(video.id)}?${params}`);
      const sound = data?.video?.sound;
      return Boolean(sound?.localAvailable && sound.previewUrl && attachLocalBackgroundSound(sound));
    };
    const scheduleLocalSoundPoll = (delayMs = 15000) => {
      window.clearTimeout(localSoundPollTimer);
      if (ghost || disposed || backgroundAudio || !video.sound?.previewUrl || localSoundPollAttempts >= 48) return;
      localSoundPollTimer = window.setTimeout(async () => {
        localSoundPollTimer = 0;
        if (ghost || disposed || !wrap.isConnected || backgroundAudio) return;
        try {
          if (await refreshLocalBackgroundSound()) return;
        } catch {
          // The downloader or local sync may still be replacing its database row.
        }
        scheduleLocalSoundPoll();
      }, Math.max(0, Number(delayMs || 0)));
    };
    wrap.shortVideoGalleryRefreshSound = async () => {
      window.clearTimeout(localSoundPollTimer);
      localSoundPollTimer = 0;
      try {
        if (await refreshLocalBackgroundSound()) return true;
      } catch {
        // Keep the background retry alive when a manual refresh races the downloader.
      }
      scheduleLocalSoundPoll();
      return false;
    };
    const recordWatch = () => window.requestAnimationFrame(() => {
      if (!ghost && !disposed && wrap.isConnected) {
        persistShortVideoWatch(video, null, { force: true, completed: true });
      }
    });
    wrap.shortVideoGalleryPrepare = () => {
      if (disposed) return Promise.resolve(false);
      const entry = imageCache.get(requestedIndex);
      if (entry?.mediaType === "video" && entry.image.preload !== "auto") {
        entry.armDeadline();
        entry.image.preload = "auto";
        entry.image.load?.();
      }
      if (currentReady) return Promise.resolve(true);
      return entry?.promise.then((readyEntry) => Boolean(readyEntry && !disposed)) || Promise.resolve(false);
    };
    wrap.shortVideoGallerySetActive = (active) => {
      if (disposed || ghost === !active) return;
      roleToken += 1;
      lastLoadActionTap = null;
      ghost = !active;
      wrap.classList.toggle("is-ghost", ghost);
      if (ghost) {
        hideProgressPreview();
        stopMotionRestore?.();
        backgroundSoundGeneration += 1;
        backgroundSoundReload = null;
        clearGalleryTransition();
        clearRecoveryFrame();
        resetDragSession();
        mediaTimingHeld = false;
        if (currentReady && requestedIndex !== currentIndex) {
          requestToken += 1;
          requestedIndex = currentIndex;
          syncRequestedUi();
          hideLoadStatus();
        }
        clearAdvance();
        window.clearTimeout(localSoundPollTimer);
        cancelGalleryTap();
        dismissGalleryGestureHint();
        image?.pause?.();
        if (backgroundAudio) {
          backgroundAudio.muted = true;
          backgroundAudio.pause?.();
        }
      } else {
        wrap.shortVideoGalleryPrepare();
        recordWatch();
        if (backgroundAudio) {
          backgroundAudio.muted = Boolean(state.shortVideo.muted);
          backgroundAudio.volume = currentShortVideoVolume();
          els.workGrid?.querySelector?.(".short-video-control-bar.is-gallery")?.shortVideoEnableGallerySound?.(video.sound);
          playGallerySound();
        } else if (!attachLocalBackgroundSound(video.sound)) scheduleLocalSoundPoll(0);
        if (currentReady) {
          preloadAround(currentIndex);
          const entry = imageCache.get(currentIndex);
          scheduleAdvance(entry);
          if (galleryUserPaused && hasMotion(entry)) updateVideoProgress(entry);
          restoreMotionCheckpoint(entry);
          maybeShowGalleryGestureHint();
        }
      }
      syncGalleryPlaybackState();
    };
    wrap.shortVideoGalleryDispose = () => {
      if (disposed) return;
      wrap.shortVideoGallerySetActive(false);
      discardMotionRestore();
      resetDragSession();
      disposed = true;
      galleryTimingPauseReasons.clear();
      requestToken += 1;
      dragPreviewToken += 1;
      [animationTimer, boundaryTimer, loadStatusTimer, dragSettleTimer, counterMotionTimer]
        .forEach((timer) => window.clearTimeout(timer));
      clearLiveCover();
      image = null;
      [...imageCache.values()].forEach(releaseEntry);
    };
    wrap.shortVideoGalleryReady = initialEntry.promise.then((entry) => Boolean(entry && !disposed));
    if (!ghost) {
      recordWatch();
      if (!attachLocalBackgroundSound(video.sound)) scheduleLocalSoundPoll(0);
    }
    syncCommittedUi();
    syncRequestedUi();
    show(initialIndex);
    return wrap;
  }

  return renderGalleryPlayer;
}
